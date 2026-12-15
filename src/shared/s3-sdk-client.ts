/**
 * s3-sdk-client.ts — @aws-sdk/client-s3 v3 wrapper (I/O 層のみ)
 *
 * `aws` CLI (spawn) を置き換える S3 操作の薄いラッパ。編成ロジック
 * (同期の判定・混ぜる・chunk / segment protection / fail-fast) は呼び出し側が持つ。
 * vscode 非依存 (node 標準 + @aws-sdk のみ)。全関数 fail-fast (例外はそのまま throw)。ただし「無い」(404) を null に、
 * 同期の削除 (removeSyncedObject) の「権限が無い・別の場所が変えた」を結果に写すものは関数ごとに書く。
 * S3Client は引数注入で受け取り、unit で send を差し替えられる (test/unit/s3-sync-merge.spec.ts の偽の S3 もこの口)。
 *
 * 根拠: design/system.md §2 (DOM-S3SdkClient) / PoC s3-sdk-spike.ts / ADR-0017（条件付き書き込み・同期の削除）。
 */
import {
    S3Client,
    HeadObjectCommand,
    GetObjectCommand,
    PutObjectCommand,
    CopyObjectCommand,
    GetBucketVersioningCommand,
    AbortMultipartUploadCommand,
    ListObjectsV2Command,
    paginateListObjectsV2,
    type _Object as S3ContentObject,
    type ObjectIdentifier,
} from '@aws-sdk/client-s3';
import { Upload } from '@aws-sdk/lib-storage';
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { Readable, Transform } from 'stream';
import { pipeline } from 'stream/promises';
import { awsClientOptions, type AwsSettings } from './aws-settings';

/** 設定の AWS の認証とリージョン（aws-settings.ts） */
export type S3SdkConfig = AwsSettings;

/**
 * S3 の通信の時間の上限（spec 20261211-1506-s3-auto-sync — 2026-12-11 のレビュー）: つながるまで・何も届かない間（socket の idle）。
 * SDK の既定は 0（上限なし）で、スリープから戻ったあとの半分切れた接続などで同期が止まったままになる（自動同期は二度と走らず、「S3 同期」も
 * 待ち続ける）。全体の時間の上限は付けない（大きなファイルの転送は長くかかってよい — 流れている間は idle にならない）。超えたら SDK の
 * retry（maxAttempts 3）のあと失敗として知らせる
 */
export const S3_CONNECTION_TIMEOUT_MS = 10_000;
export const S3_SOCKET_TIMEOUT_MS = 60_000;

/**
 * S3Client を生成 (maxAttempts 3 = SDK 既定 retry)。キーが無ければ AWS CLI と同じ認証、リージョンは
 * resolveAwsRegion（ADRL-0141）。バケットが別のリージョンでも followRegionRedirects で追いかける
 * （S3 と翻訳でリージョンの設定が 1 つなので）。つながるまで・何も届かない間の時間に上限を付ける（S3_*_TIMEOUT_MS）。
 */
export function createS3(config: S3SdkConfig): S3Client {
    return new S3Client({
        ...awsClientOptions(config),
        followRegionRedirects: true,
        maxAttempts: 3,
        requestHandler: { connectionTimeout: S3_CONNECTION_TIMEOUT_MS, socketTimeout: S3_SOCKET_TIMEOUT_MS },
    });
}

/**
 * prefix 配下の全オブジェクトを列挙 (pagination は paginateListObjectsV2 が追従)。
 * 返り値は buildSyncPlan / decideSyncDirection が消費する形 (lastModified は Date)。
 */
export async function listAllObjects(
    s3: S3Client,
    bucket: string,
    prefix: string,
): Promise<Array<{ key: string; lastModified: Date; size: number }>> {
    const results: Array<{ key: string; lastModified: Date; size: number }> = [];
    const paginator = paginateListObjectsV2({ client: s3, pageSize: 1000 }, { Bucket: bucket, Prefix: prefix });
    for await (const page of paginator) {
        for (const obj of page.Contents ?? []) {
            const mapped = mapContentObject(obj);
            if (mapped) results.push(mapped);
        }
    }
    return results;
}

/** _Object → {key, lastModified: Date, size} の純変換 (Key 欠落は null)。 */
function mapContentObject(obj: S3ContentObject): { key: string; lastModified: Date; size: number } | null {
    if (!obj || typeof obj.Key !== 'string') return null;
    return {
        key: obj.Key,
        lastModified: obj.LastModified instanceof Date ? obj.LastModified : new Date(0),
        size: typeof obj.Size === 'number' ? obj.Size : 0,
    };
}

/**
 * 単一オブジェクトの head。存在しなければ null (404 / NotFound / NoSuchKey)。
 * それ以外のエラーはそのまま throw (fail-fast)。serverSideEncryption / sseCustomerAlgorithm は ETag が中身の md5 かを見るため
 * （SSE-KMS・SSE-C の 1 回の PUT の ETag は md5 でない — 同期の判定）
 */
export async function headObject(
    s3: S3Client,
    bucket: string,
    key: string,
): Promise<{ lastModified: Date; size: number; etag: string; serverSideEncryption?: string; sseCustomerAlgorithm?: string } | null> {
    try {
        const out = await s3.send(new HeadObjectCommand({ Bucket: bucket, Key: key }));
        return {
            lastModified: out.LastModified instanceof Date ? out.LastModified : new Date(0),
            size: typeof out.ContentLength === 'number' ? out.ContentLength : 0,
            etag: typeof out.ETag === 'string' ? out.ETag : '',
            serverSideEncryption: typeof out.ServerSideEncryption === 'string' ? out.ServerSideEncryption : undefined,
            sseCustomerAlgorithm: typeof out.SSECustomerAlgorithm === 'string' ? out.SSECustomerAlgorithm : undefined,
        };
    } catch (err: unknown) {
        if (isNotFoundError(err)) return null;
        throw err;
    }
}

// ────────────────────────────────────────────────
// 同期の基準で混ぜる同期（spec 20261207-1238-s3-sync-merge / ADR-0017）の I/O
// ────────────────────────────────────────────────

/** SDK のエラーの name と HTTP の status */
function errorInfo(err: unknown): { name: string; status: number | undefined } {
    const e = err as { name?: string; Code?: string; $metadata?: { httpStatusCode?: number } } | null;
    return { name: String(e?.name || e?.Code || ''), status: e?.$metadata?.httpStatusCode };
}

/**
 * そのオブジェクトが無い（404 / NotFound / NoSuchKey）。バケットが無い（NoSuchBucket — 同じ 404）は含めない
 * （「無いファイル」として扱うと、同期が S3 で消えたと判定して手元を消しかねない。そのまま throw させて知らせる）
 */
export function isNotFoundError(err: unknown): boolean {
    const { name, status } = errorInfo(err);
    if (name === 'NoSuchBucket') return false;
    return name === 'NotFound' || name === 'NoSuchKey' || status === 404;
}

/** 条件付きの書き込み・消すことが断られた（412 PreconditionFailed / 409 ConditionalRequestConflict） */
export function isPreconditionFailedError(err: unknown): boolean {
    const { name, status } = errorInfo(err);
    return name === 'PreconditionFailed' || name === 'ConditionalRequestConflict' || status === 412 || status === 409;
}

/** 権限が無い（403 / AccessDenied） */
export function isAccessDeniedError(err: unknown): boolean {
    const { name, status } = errorInfo(err);
    return name === 'AccessDenied' || name === 'AllAccessDisabled' || status === 403;
}

/** その条件（ヘッダー）が使えない S3 互換のストレージ（501 NotImplemented） */
function isNotImplementedError(err: unknown): boolean {
    const { name, status } = errorInfo(err);
    return name === 'NotImplemented' || status === 501;
}

/** ETag の比べる形（前後の引用符・弱い ETag の W/ を外す）。S3 に渡すときは S3 が返した形のまま使う */
export function normalizeEtag(etag: string | null | undefined): string {
    return String(etag || '').trim().replace(/^W\//, '').replace(/^"+|"+$/g, '');
}

/** 一覧の 1 件（ETag 付き — 同期の判定で、S3 の側が前回の同期から変わったかを見る） */
export interface S3ObjectEntry {
    key: string;
    lastModified: Date;
    size: number;
    etag: string;
}

/**
 * prefix 配下の全オブジェクトを ETag 付きで列挙（listAllObjects と同じ pagination）。
 * skipPrefix（同期のゴミ箱 `<prefix>.fractal-trash/`）の key に来たら、その範囲を飛ばして続きから読む（StartAfter）— ゴミ箱が
 * たまっても同期の一覧の回数が増えない。範囲の後ろの key（`.fractal-trash0` など）は読む
 */
export async function listObjectsWithEtag(
    s3: S3Client,
    bucket: string,
    prefix: string,
    opts: { skipPrefix?: string } = {},
): Promise<S3ObjectEntry[]> {
    const results: S3ObjectEntry[] = [];
    const skip = opts.skipPrefix || '';
    let startAfter: string | undefined;
    for (;;) {
        let hitSkip = false;
        const paginator = paginateListObjectsV2(
            { client: s3, pageSize: 1000 },
            { Bucket: bucket, Prefix: prefix, ...(startAfter !== undefined ? { StartAfter: startAfter } : {}) },
        );
        pages: for await (const page of paginator) {
            for (const obj of page.Contents ?? []) {
                if (skip && startAfter === undefined && typeof obj.Key === 'string' && obj.Key.startsWith(skip)) {
                    hitSkip = true;
                    break pages;
                }
                const mapped = mapContentObject(obj);
                if (mapped) results.push({ ...mapped, etag: typeof obj.ETag === 'string' ? obj.ETag : '' });
            }
        }
        if (!hitSkip) return results;
        // ゴミ箱の key は `<skip><YYYY-MM-DD>/…`（日付の数字で始まる）。U+FFFD（UTF-8 で EF BF BD）はそれより後ろ、`<skip の最後の / の次の文字>` より前
        startAfter = skip + '\uFFFD';
    }
}

/**
 * prefix の直下の「フォルダ」（ListObjectsV2 の Delimiter '/' の CommonPrefixes — `<prefix><名前>/`。ページをたどる）。spec 20261214-0000-gdrive-sync
 * D7: S3 の置き場所の `Fractal/` の下のノートの一覧（S3 にあるノートを開く・同じ名前のノート）
 */
export async function listCommonPrefixes(s3: S3Client, bucket: string, prefix: string): Promise<string[]> {
    const out: string[] = [];
    const paginator = paginateListObjectsV2({ client: s3, pageSize: 1000 }, { Bucket: bucket, Prefix: prefix, Delimiter: '/' });
    for await (const page of paginator) {
        for (const cp of page.CommonPrefixes ?? []) {
            if (cp && typeof cp.Prefix === 'string' && cp.Prefix.startsWith(prefix)) out.push(cp.Prefix);
        }
    }
    return out;
}

/** prefix の下にオブジェクトが 1 つでもあるか（1 件だけ聞く — D7: 同期をはじめる同期先に、同じ名前のノートがもうあるか） */
export async function prefixHasObjects(s3: S3Client, bucket: string, prefix: string): Promise<boolean> {
    const out = await s3.send(new ListObjectsV2Command({ Bucket: bucket, Prefix: prefix, MaxKeys: 1 }));
    return (out.Contents ?? []).some((o) => typeof o.Key === 'string' && o.Key.startsWith(prefix));
}

/** GetObject の Body を Buffer に読む（maxBytes を超えたら止めて throw — 混ぜるために読む中身の上限） */
async function readBody(body: unknown, maxBytes: number): Promise<Buffer> {
    if (!body) return Buffer.alloc(0);
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of body as AsyncIterable<Uint8Array | string>) {
        const b = typeof chunk === 'string' ? Buffer.from(chunk) : Buffer.from(chunk);
        size += b.length;
        if (size > maxBytes) throw new Error(`S3 object is larger than ${maxBytes} bytes`);
        chunks.push(b);
    }
    return Buffer.concat(chunks);
}

/** 中身（Buffer）と ETag を取る。無ければ null */
export async function getObjectBuffer(
    s3: S3Client,
    bucket: string,
    key: string,
    maxBytes: number = 64 * 1024 * 1024,
): Promise<{ body: Buffer; etag: string; lastModified: Date } | null> {
    try {
        const out = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
        const body = await readBody(out.Body, maxBytes);
        return {
            body,
            etag: typeof out.ETag === 'string' ? out.ETag : '',
            lastModified: out.LastModified instanceof Date ? out.LastModified : new Date(0),
        };
    } catch (err: unknown) {
        if (isNotFoundError(err)) return null;
        throw err;
    }
}

/**
 * key の中身を destPath（呼ぶ側が決めた一時ファイル。無いこと — 'wx' で作る）へ流し込み、sha256 を数える。無ければ null（destPath は作らない）
 */
export async function downloadObjectToFile(
    s3: S3Client,
    bucket: string,
    key: string,
    destPath: string,
): Promise<{ etag: string; lastModified: Date; size: number; sha256: string } | null> {
    let out;
    try {
        out = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
    } catch (err: unknown) {
        if (isNotFoundError(err)) return null;
        throw err;
    }
    fs.mkdirSync(path.dirname(destPath), { recursive: true });
    const hash = crypto.createHash('sha256');
    let size = 0;
    const counter = new Transform({
        transform(chunk: Buffer, _enc, cb) {
            hash.update(chunk);
            size += chunk.length;
            cb(null, chunk);
        },
    });
    const body = (out.Body as unknown as Readable) || Readable.from([]);
    await pipeline(body, counter, fs.createWriteStream(destPath, { flags: 'wx' }));
    return {
        etag: typeof out.ETag === 'string' ? out.ETag : '',
        lastModified: out.LastModified instanceof Date ? out.LastModified : new Date(0),
        size,
        sha256: hash.digest('hex'),
    };
}

/** 条件付きの書き込み: ifMatch = 今の S3 の ETag（これと同じときだけ書く）/ ifNoneMatch = '*'（まだ無いときだけ書く） */
export interface WriteCondition {
    ifMatch?: string;
    ifNoneMatch?: '*';
}

function conditionParams(cond: WriteCondition): { IfMatch?: string; IfNoneMatch?: string } {
    const p: { IfMatch?: string; IfNoneMatch?: string } = {};
    if (cond.ifMatch) p.IfMatch = cond.ifMatch;
    else if (cond.ifNoneMatch) p.IfNoneMatch = cond.ifNoneMatch;
    return p;
}

/** 中身（Buffer）を条件付きで書く。断られたら（412 / 409）そのまま throw（isPreconditionFailedError） */
export async function putObjectConditional(
    s3: S3Client,
    bucket: string,
    key: string,
    body: Buffer,
    cond: WriteCondition,
): Promise<{ etag: string }> {
    const out = await s3.send(new PutObjectCommand({ Bucket: bucket, Key: key, Body: body, ...conditionParams(cond) }));
    return { etag: typeof out.ETag === 'string' ? out.ETag : '' };
}

/**
 * ファイルを条件付きで送る（lib-storage の Upload — 大きいファイルは multipart。条件は CompleteMultipartUpload にも付く）。
 * 送った中身の sha256・大きさを返す（送りながら数える — 送っている間に手元が変わっても、S3 に置いた中身のもの）
 */
export async function uploadFileConditional(
    s3: S3Client,
    bucket: string,
    key: string,
    srcPath: string,
    cond: WriteCondition,
): Promise<{ etag: string; sha256: string; size: number }> {
    const hash = crypto.createHash('sha256');
    let size = 0;
    const counter = new Transform({
        transform(chunk: Buffer, _enc, cb) {
            hash.update(chunk);
            size += chunk.length;
            cb(null, chunk);
        },
    });
    const src = fs.createReadStream(srcPath);
    src.on('error', (e) => counter.destroy(e));
    const upload = new Upload({
        client: s3,
        params: { Bucket: bucket, Key: key, Body: src.pipe(counter), ...conditionParams(cond) },
    });
    let out;
    try {
        out = await upload.done();
    } catch (err) {
        // CompleteMultipartUpload が断られても（412 / 409 — 条件付き）lib-storage は upload を中止しない（part が失敗したときだけ）。
        // 途中の part が S3 に残って料金がかかり続けないように中止する（もう中止されていれば NoSuchUpload — 気にしない）
        const uploadId = (upload as unknown as { uploadId?: string }).uploadId;
        if (uploadId) {
            try {
                await s3.send(new AbortMultipartUploadCommand({ Bucket: bucket, Key: key, UploadId: uploadId }));
            } catch { /* 中止できなくても元のエラーを返す（S3 のライフサイクルの規則が後始末する） */ }
        }
        throw err;
    }
    return { etag: typeof out?.ETag === 'string' ? out.ETag : '', sha256: hash.digest('hex'), size };
}

/** バケットのバージョニング: enabled（消してもバージョンが残る）/ suspended / off / unknown（権限が無くて分からない） */
export type VersioningState = 'enabled' | 'suspended' | 'off' | 'unknown';

export async function getBucketVersioningState(s3: S3Client, bucket: string): Promise<VersioningState> {
    try {
        const out = await s3.send(new GetBucketVersioningCommand({ Bucket: bucket }));
        if (out.Status === 'Enabled') return 'enabled';
        if (out.Status === 'Suspended') return 'suspended';
        return 'off';
    } catch (err: unknown) {
        if (isAccessDeniedError(err) || isNotImplementedError(err)) return 'unknown';
        throw err;
    }
}

/** 同じバケットの中で写す（CopySource は URL エンコードした bucket/key） */
function copySourceOf(bucket: string, key: string): string {
    return `${bucket}/${key.split('/').map(encodeURIComponent).join('/')}`;
}

/**
 * key の内容を destPath に保存。親 dir を mkdir -p し、GetObject の Body stream を
 * pipeline でファイルへ流し込む。
 */
export async function downloadToFile(
    s3: S3Client,
    bucket: string,
    key: string,
    destPath: string,
): Promise<void> {
    const parentDir = path.dirname(destPath);
    fs.mkdirSync(parentDir, { recursive: true });
    const out = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
    const body = out.Body as unknown as Readable;
    await pipeline(body, fs.createWriteStream(destPath));
}

/**
 * srcPath を key へアップロード。lib-storage の Upload を使い、>5MB は自動で
 * multipart に分割される (argv 上限を意識した chunk hack は不要)。
 */
export async function uploadFile(
    s3: S3Client,
    bucket: string,
    key: string,
    srcPath: string,
): Promise<void> {
    const upload = new Upload({
        client: s3,
        params: {
            Bucket: bucket,
            Key: key,
            Body: fs.createReadStream(srcPath),
        },
    });
    await upload.done();
}

/**
 * items を最大 limit 並列で fn に流す逐次プール（fail-fast）。S3 と Google Drive の同期で共通なので run-with-concurrency.ts に移した
 * （spec 20261214-0000-gdrive-sync D5）— 今までの import のために同じものをここからも出す
 */
export { runWithConcurrency } from './run-with-concurrency';

/**
 * prefix 配下を全削除して削除件数を返す (rm -r 相当・ユーザー起動経路のみ)。
 * 列挙結果を batch 1000 件ずつまとめて一括削除する。keep が true を返す key は消さない
 * （Remote Delete & Upload は同期のゴミ箱 `.fractal-trash/` を残す — ADR-0017: ゴミ箱は自動では空にしない）。
 * ★このラッパ内で削除 API を呼ぶのはこの関数と removeSyncedObject のみ (同期のエンジンは削除 API を直接参照しない — ADR-0017)。
 */
export async function deleteAllUnderPrefix(
    s3: S3Client,
    bucket: string,
    prefix: string,
    keep?: (key: string) => boolean,
): Promise<number> {
    // 削除コマンドは削除関数の中でだけ参照する (混入防止 gate 対応)
    const { DeleteObjectsCommand } = require('@aws-sdk/client-s3');
    let deleted = 0;
    let batch: ObjectIdentifier[] = [];
    const flush = async (): Promise<void> => {
        if (batch.length === 0) return;
        await s3.send(new DeleteObjectsCommand({
            Bucket: bucket,
            Delete: { Objects: batch, Quiet: true },
        }));
        deleted += batch.length;
        batch = [];
    };
    const paginator = paginateListObjectsV2({ client: s3, pageSize: 1000 }, { Bucket: bucket, Prefix: prefix });
    for await (const page of paginator) {
        for (const obj of page.Contents ?? []) {
            if (typeof obj.Key === 'string' && !(keep && keep(obj.Key))) {
                batch.push({ Key: obj.Key });
                if (batch.length === 1000) await flush();
            }
        }
    }
    await flush();
    return deleted;
}

/**
 * removeSyncedObject の結果: removed = S3 から消えた（trashedTo = 写した先）。消さなかったときは理由:
 * access-denied（権限が無い — 写したあとに消すことだけ断られたら trashedTo に写した先）・changed（別の場所が変えた）・
 * trash-full（同じ日の同じ名前の写しが TRASH_NAME_ATTEMPTS 個ある）・too-large（CopyObject で写せない 5 GiB 超）・
 * copy-failed（写すことがほかの理由で断られた — InvalidRequest など）
 */
export type RemoveSyncedObjectResult =
    | { removed: true; trashedTo?: string }
    | { removed: false; reason: 'access-denied' | 'changed' | 'trash-full' | 'too-large' | 'copy-failed'; trashedTo?: string };

/** 同期のゴミ箱で試す名前の数（`<name>`・`<name>~1`…`<name>~19`） */
export const TRASH_NAME_ATTEMPTS = 20;
/** CopyObject 1 回で写せる大きさの上限（S3 — これより大きいものは multipart の UploadPartCopy が要る） */
export const MAX_COPY_OBJECT_BYTES = 5 * 1024 * 1024 * 1024;

/**
 * 写すことがこの key では断られた（400 の InvalidRequest — 5 GiB を超える元 / InvalidArgument / KeyTooLongError — 写す先の名前が長すぎる）。
 * 認証の期限切れ（400 の ExpiredToken など）は含めない（そのまま throw して同期を止める）
 */
function isInvalidRequestError(err: unknown): boolean {
    const { name } = errorInfo(err);
    return name === 'InvalidRequest' || name === 'InvalidArgument' || name === 'KeyTooLongError';
}

/**
 * 同期で「手元で消した」ファイルを S3 からも消す（spec 20261207-1238-s3-sync-merge D4 / ADR-0017）。
 * - etag = 前回の同期の ETag。S3 の版がそれと違えば（別の場所が変えた）消さない（'changed' — 呼ぶ側は手元へ戻す）
 * - バージョニングが enabled なら消すだけ（IfMatch）— 前の版がバケットに残る
 * - それ以外（suspended・off・unknown）は trashKey(n) へ CopyObject（CopySourceIfMatch・IfNoneMatch '*' — 同じ日に同じ名前を
 *   消したら n を進めて別の名前）してから消す（IfMatch）。写せなければ消さない。
 *   - trashedTo = 前の同期で写したが消すことだけ断られた先。まだあれば写し直さない（同期のたびに写しが増えない）
 *   - 写す先にもう同じ版（同じ ETag・大きさ）の写しがあればそれを使う（写したあとに落ちた・2 台が同時に消した）
 *   - size（一覧の大きさ）が CopyObject の上限を超えるときは写さない（'too-large'）。名前が尽きたら 'trash-full'
 * - 権限が無い（403）ときは消さない（'access-denied' — 呼ぶ側が知らせる。写したあとなら trashedTo）。もう無ければ消えたことにする
 * - S3 互換のストレージで消すときの If-Match が無い（501）ときは、HeadObject で ETag を確かめてから消す
 */
export async function removeSyncedObject(
    s3: S3Client,
    bucket: string,
    key: string,
    opts: { etag: string; versioning: VersioningState; trashKey: (attempt: number) => string; size?: number; trashedTo?: string },
): Promise<RemoveSyncedObjectResult> {
    // 削除コマンドは削除関数の中でだけ参照する (混入防止 gate 対応)
    const { DeleteObjectCommand } = require('@aws-sdk/client-s3');
    const sameEtag = async (): Promise<boolean | null> => {
        const h = await headObject(s3, bucket, key);
        return h ? normalizeEtag(h.etag) === normalizeEtag(opts.etag) : null;
    };
    /** dest がこの版の写しか（ETag と大きさ。KMS・multipart の元は写しの ETag が違う — そのときは別の名前へ写す） */
    const isCopyOfThisVersion = async (dest: string): Promise<boolean> => {
        const h = await headObject(s3, bucket, dest);
        return !!h && normalizeEtag(h.etag) === normalizeEtag(opts.etag) && (opts.size === undefined || h.size === opts.size);
    };
    let trashedTo: string | undefined;
    if (opts.versioning !== 'enabled') {
        if (opts.trashedTo && (await headObject(s3, bucket, opts.trashedTo))) {
            trashedTo = opts.trashedTo;   // 前の同期で写した（消すことだけ断られた）
        } else {
            if (opts.size !== undefined && opts.size > MAX_COPY_OBJECT_BYTES) return { removed: false, reason: 'too-large' };
            for (let attempt = 0; attempt < TRASH_NAME_ATTEMPTS && !trashedTo; attempt++) {
                const dest = opts.trashKey(attempt);
                try {
                    await s3.send(new CopyObjectCommand({
                        Bucket: bucket,
                        Key: dest,
                        CopySource: copySourceOf(bucket, key),
                        CopySourceIfMatch: opts.etag,
                        IfNoneMatch: '*',
                    }));
                    trashedTo = dest;
                } catch (err: unknown) {
                    if (isAccessDeniedError(err)) return { removed: false, reason: 'access-denied' };
                    if (isNotFoundError(err)) return { removed: true };   // もう無い
                    if (isInvalidRequestError(err)) return { removed: false, reason: 'copy-failed' };
                    if (!isPreconditionFailedError(err)) throw err;
                    // 412: 元が変わった（CopySourceIfMatch）か、写す先がもうある（IfNoneMatch）
                    const same = await sameEtag();
                    if (same === null) return { removed: true };
                    if (!same) return { removed: false, reason: 'changed' };
                    if (await isCopyOfThisVersion(dest)) { trashedTo = dest; }   // もうこの版の写しがある
                    // 別の写しがある → 次の名前
                }
            }
            if (!trashedTo) return { removed: false, reason: 'trash-full' };
        }
    }
    try {
        await s3.send(new DeleteObjectCommand({ Bucket: bucket, Key: key, IfMatch: opts.etag }));
        return { removed: true, trashedTo };
    } catch (err: unknown) {
        if (isNotFoundError(err)) return { removed: true, trashedTo };
        if (isAccessDeniedError(err)) return { removed: false, reason: 'access-denied', trashedTo };
        if (isPreconditionFailedError(err)) return { removed: false, reason: 'changed' };
        if (!isNotImplementedError(err)) throw err;
    }
    // If-Match の無い S3 互換のストレージ: ETag を確かめてから消す
    const same = await sameEtag();
    if (same === null) return { removed: true, trashedTo };
    if (!same) return { removed: false, reason: 'changed' };
    try {
        await s3.send(new DeleteObjectCommand({ Bucket: bucket, Key: key }));
    } catch (err: unknown) {
        if (isAccessDeniedError(err)) return { removed: false, reason: 'access-denied', trashedTo };
        throw err;
    }
    return { removed: true, trashedTo };
}
