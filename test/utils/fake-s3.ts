/**
 * fake-s3 — unit 用のメモリの中の偽の S3（spec 20261207-1238-s3-sync-merge）
 *
 * 本物の S3Client を作って send だけ差し替える（s3-sdk-client.spec.ts と同じ方式 — paginateListObjectsV2・lib-storage の Upload が
 * `instanceof S3Client` を求めるため）。ネットワークには出ない。対応するコマンド:
 *   ListObjectsV2（prefix・ページ送り・Delimiter の CommonPrefixes）/ HeadObject / GetObject / PutObject（IfMatch・IfNoneMatch → 412 / 404）/
 *   CopyObject（CopySourceIfMatch・IfNoneMatch）/ DeleteObject（IfMatch）/ DeleteObjects / GetBucketVersioning /
 *   multipart（Create / UploadPart / Complete — Complete に IfMatch・IfNoneMatch）
 * ETag は中身の md5（multipart は md5 の md5 + '-N'）。etagMode = 'kms' なら SSE-KMS のバケットと同じく、32 桁の 16 進だが中身の md5 では
 * ない ETag（書くたびに違う）にし、HeadObject の ServerSideEncryption を 'aws:kms' にする。バージョニングが Enabled なら消した・上書きした版を
 * versions に残す。deny に入れたコマンドは AccessDenied（403）。beforeSend で「別の場所が同時に書いた」を差し込める。
 * ListObjectsV2 は StartAfter に従い、返した key を listedKeys に残す。sizeOverride の key は一覧・HeadObject でその大きさに見せ、
 * 5 GiB を超えるものの CopyObject は本物と同じく InvalidRequest（400）。
 */
import * as crypto from 'crypto';
import { Readable } from 'stream';
import type { S3Client } from '@aws-sdk/client-s3';
import { createS3 } from '../../src/shared/s3-sdk-client';

export interface FakeObject {
    body: Buffer;
    etag: string;
    lastModified: Date;
}

export interface FakeVersion {
    key: string;
    etag: string | null;
    body: Buffer | null;
    deleteMarker: boolean;
}

export interface FakeCall {
    name: string;
    input: any;
}

function s3Error(name: string, status: number, message?: string): Error {
    return Object.assign(new Error(message || name), { name, $metadata: { httpStatusCode: status } });
}

function md5(buf: Buffer): string {
    return crypto.createHash('md5').update(buf).digest('hex');
}

function stripEtag(e: string | undefined): string {
    return String(e || '').replace(/^W\//, '').replace(/^"+|"+$/g, '');
}

async function toBuffer(body: unknown): Promise<Buffer> {
    if (body === undefined || body === null) return Buffer.alloc(0);
    if (Buffer.isBuffer(body)) return body;
    if (typeof body === 'string') return Buffer.from(body);
    if (body instanceof Uint8Array) return Buffer.from(body);
    const chunks: Buffer[] = [];
    for await (const c of body as AsyncIterable<Buffer | string>) chunks.push(typeof c === 'string' ? Buffer.from(c) : Buffer.from(c));
    return Buffer.concat(chunks);
}

export class FakeS3 {
    readonly objects = new Map<string, FakeObject>();
    readonly versions: FakeVersion[] = [];
    versioning: 'Enabled' | 'Suspended' | undefined = undefined;
    /** このコマンド名は AccessDenied（403） */
    readonly deny = new Set<string>();
    readonly calls: FakeCall[] = [];
    /** コマンドを処理する前に呼ぶ（別の場所が同時に書いたことにする・落ちたことにする） */
    beforeSend: ((name: string, input: any, fake: FakeS3) => void | Promise<void>) | null = null;
    /** 'kms' = ETag が中身の md5 でない（SSE-KMS のバケット） */
    etagMode: 'md5' | 'kms' = 'md5';
    /** ListObjectsV2 が返した key（順に） */
    readonly listedKeys: string[] = [];
    /** 一覧・HeadObject で見せる大きさ（5 GiB を超えるファイルを本当に置かずに試す） */
    readonly sizeOverride = new Map<string, number>();
    readonly client: S3Client;
    private clock = Date.UTC(2026, 11, 9, 1, 0, 0);
    private uploads = new Map<string, { key: string; parts: Map<number, Buffer> }>();
    private uploadSeq = 0;

    constructor(readonly bucket = 'test-bucket') {
        this.client = createS3({ accessKeyId: 'AKIAFAKE', secretAccessKey: 'fake-secret', region: 'us-east-1' });
        (this.client as any).send = (cmd: any) => this.send(cmd);
    }

    /** 別の場所が書いた（テストから直接） */
    putText(key: string, body: string | Buffer): FakeObject {
        return this.store(key, typeof body === 'string' ? Buffer.from(body) : body);
    }

    text(key: string): string | undefined {
        const o = this.objects.get(key);
        return o ? o.body.toString('utf8') : undefined;
    }

    keys(): string[] {
        return Array.from(this.objects.keys()).sort();
    }

    callsOf(name: string): FakeCall[] {
        return this.calls.filter((c) => c.name === name);
    }

    /** 終わっていない multipart upload の数（中止されずに残ったもの） */
    pendingUploads(): number {
        return this.uploads.size;
    }

    private sizeOf(key: string, o: FakeObject): number {
        return this.sizeOverride.has(key) ? this.sizeOverride.get(key)! : o.body.length;
    }

    private nextTime(): Date {
        this.clock += 1000;
        return new Date(this.clock);
    }

    private store(key: string, body: Buffer, etag?: string): FakeObject {
        const prev = this.objects.get(key);
        if (prev && this.versioning === 'Enabled') this.versions.push({ key, etag: prev.etag, body: prev.body, deleteMarker: false });
        const fresh = this.etagMode === 'kms' ? `"${md5(Buffer.concat([body, crypto.randomBytes(16)]))}"` : `"${md5(body)}"`;
        const obj: FakeObject = { body: Buffer.from(body), etag: etag || fresh, lastModified: this.nextTime() };
        this.objects.set(key, obj);
        return obj;
    }

    private checkWrite(key: string, ifMatch: string | undefined, ifNoneMatch: string | undefined): void {
        const cur = this.objects.get(key);
        if (ifNoneMatch === '*' && cur) throw s3Error('PreconditionFailed', 412, 'At least one of the pre-conditions you specified did not hold');
        if (ifMatch !== undefined) {
            if (!cur) throw s3Error('NoSuchKey', 404, 'The specified key does not exist.');
            if (ifMatch !== '*' && stripEtag(ifMatch) !== stripEtag(cur.etag)) {
                throw s3Error('PreconditionFailed', 412, 'At least one of the pre-conditions you specified did not hold');
            }
        }
    }

    async send(cmd: any): Promise<any> {
        const name: string = cmd.constructor.name;
        const input = cmd.input || {};
        this.calls.push({ name, input: { ...input, Body: undefined } });
        if (this.beforeSend) await this.beforeSend(name, input, this);
        if (this.deny.has(name)) throw s3Error('AccessDenied', 403, 'Access Denied');
        if (input.Bucket !== undefined && input.Bucket !== this.bucket) throw s3Error('NoSuchBucket', 404);
        switch (name) {
            case 'ListObjectsV2Command': {
                const prefix = input.Prefix || '';
                const after: string | undefined = input.StartAfter;
                // S3 と同じ UTF-8 のバイト順（StartAfter より後ろだけ）
                const all = this.keys().filter((k) => k.startsWith(prefix) && (after === undefined || Buffer.compare(Buffer.from(k), Buffer.from(after)) > 0))
                    .sort((x, y) => Buffer.compare(Buffer.from(x), Buffer.from(y)));
                const start = input.ContinuationToken ? Number(input.ContinuationToken) : 0;
                const max = input.MaxKeys || 1000;
                if (input.Delimiter) {
                    // spec 20261214-0000-gdrive-sync D7: Delimiter — prefix のあとに区切りがある key は CommonPrefixes（`<prefix><名前><区切り>`）に
                    // まとめる（本物の S3 と同じく、まとめたものも 1 件に数えてページを分ける）
                    const delim: string = input.Delimiter;
                    const rows: Array<{ key?: string; cp?: string }> = [];
                    const seen = new Set<string>();
                    for (const k of all) {
                        const i = k.slice(prefix.length).indexOf(delim);
                        if (i < 0) { rows.push({ key: k }); continue; }
                        const cp = k.slice(0, prefix.length + i + delim.length);
                        if (!seen.has(cp)) { seen.add(cp); rows.push({ cp }); }
                    }
                    const page = rows.slice(start, start + max);
                    const truncated = start + max < rows.length;
                    const keys = page.filter((r) => r.key).map((r) => r.key!);
                    this.listedKeys.push(...keys);
                    return {
                        Contents: keys.map((k) => {
                            const o = this.objects.get(k)!;
                            return { Key: k, LastModified: o.lastModified, Size: this.sizeOf(k, o), ETag: o.etag };
                        }),
                        CommonPrefixes: page.filter((r) => r.cp).map((r) => ({ Prefix: r.cp })),
                        KeyCount: page.length,
                        IsTruncated: truncated,
                        NextContinuationToken: truncated ? String(start + max) : undefined,
                    };
                }
                const page = all.slice(start, start + max);
                const truncated = start + max < all.length;
                this.listedKeys.push(...page);
                return {
                    Contents: page.map((k) => {
                        const o = this.objects.get(k)!;
                        return { Key: k, LastModified: o.lastModified, Size: this.sizeOf(k, o), ETag: o.etag };
                    }),
                    KeyCount: page.length,
                    IsTruncated: truncated,
                    NextContinuationToken: truncated ? String(start + max) : undefined,
                };
            }
            case 'HeadObjectCommand': {
                const o = this.objects.get(input.Key);
                if (!o) throw s3Error('NotFound', 404);
                return {
                    ETag: o.etag, LastModified: o.lastModified, ContentLength: this.sizeOf(input.Key, o),
                    ServerSideEncryption: this.etagMode === 'kms' ? 'aws:kms' : 'AES256',
                };
            }
            case 'GetObjectCommand': {
                const o = this.objects.get(input.Key);
                if (!o) throw s3Error('NoSuchKey', 404, 'The specified key does not exist.');
                return { Body: Readable.from([o.body]), ETag: o.etag, LastModified: o.lastModified, ContentLength: o.body.length };
            }
            case 'PutObjectCommand': {
                const body = await toBuffer(input.Body);
                this.checkWrite(input.Key, input.IfMatch, input.IfNoneMatch);
                const o = this.store(input.Key, body);
                return { ETag: o.etag };
            }
            case 'CopyObjectCommand': {
                const src = decodeURIComponent(String(input.CopySource));
                const slash = src.indexOf('/');
                const srcBucket = src.slice(0, slash);
                const srcKey = src.slice(slash + 1);
                if (srcBucket !== this.bucket) throw s3Error('NoSuchBucket', 404);
                const so = this.objects.get(srcKey);
                if (!so) throw s3Error('NoSuchKey', 404);
                if (input.CopySourceIfMatch !== undefined && stripEtag(input.CopySourceIfMatch) !== stripEtag(so.etag)) {
                    throw s3Error('PreconditionFailed', 412);
                }
                if (this.sizeOf(srcKey, so) > 5 * 1024 * 1024 * 1024) {
                    throw s3Error('InvalidRequest', 400, 'The specified copy source is larger than the maximum allowable size for a copy source: 5368709120');
                }
                this.checkWrite(input.Key, input.IfMatch, input.IfNoneMatch);
                const o = this.store(input.Key, so.body);
                return { CopyObjectResult: { ETag: o.etag, LastModified: o.lastModified } };
            }
            case 'DeleteObjectCommand': {
                const cur = this.objects.get(input.Key);
                if (input.IfMatch !== undefined) {
                    if (!cur) throw s3Error('NoSuchKey', 404);
                    if (input.IfMatch !== '*' && stripEtag(input.IfMatch) !== stripEtag(cur.etag)) throw s3Error('PreconditionFailed', 412);
                }
                if (cur) {
                    if (this.versioning === 'Enabled') {
                        this.versions.push({ key: input.Key, etag: cur.etag, body: cur.body, deleteMarker: false });
                        this.versions.push({ key: input.Key, etag: null, body: null, deleteMarker: true });
                    }
                    this.objects.delete(input.Key);
                }
                return {};
            }
            case 'DeleteObjectsCommand': {
                const deleted: Array<{ Key: string }> = [];
                for (const o of input.Delete?.Objects || []) {
                    if (this.objects.delete(o.Key)) deleted.push({ Key: o.Key });
                }
                return { Deleted: deleted };
            }
            case 'GetBucketVersioningCommand':
                return this.versioning ? { Status: this.versioning } : {};
            case 'CreateMultipartUploadCommand': {
                const id = `upload-${++this.uploadSeq}`;
                this.uploads.set(id, { key: input.Key, parts: new Map() });
                return { UploadId: id, Bucket: this.bucket, Key: input.Key };
            }
            case 'UploadPartCommand': {
                const u = this.uploads.get(input.UploadId);
                if (!u) throw s3Error('NoSuchUpload', 404);
                const body = await toBuffer(input.Body);
                u.parts.set(input.PartNumber, body);
                return { ETag: `"${md5(body)}"` };
            }
            case 'CompleteMultipartUploadCommand': {
                const u = this.uploads.get(input.UploadId);
                if (!u) throw s3Error('NoSuchUpload', 404);
                this.checkWrite(input.Key, input.IfMatch, input.IfNoneMatch);
                const nums = Array.from(u.parts.keys()).sort((a, b) => a - b);
                const body = Buffer.concat(nums.map((n) => u.parts.get(n)!));
                const etag = `"${md5(Buffer.concat(nums.map((n) => Buffer.from(md5(u.parts.get(n)!), 'hex'))))}-${nums.length}"`;
                this.uploads.delete(input.UploadId);
                const o = this.store(input.Key, body, etag);
                return { ETag: o.etag, Bucket: this.bucket, Key: input.Key, Location: 'fake' };
            }
            case 'AbortMultipartUploadCommand':
                this.uploads.delete(input.UploadId);
                return {};
            default:
                throw new Error(`FakeS3: unsupported command ${name}`);
        }
    }
}
