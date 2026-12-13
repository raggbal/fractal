/**
 * s3-sync-remote.ts — 同期の相手としての S3（sync-remote.ts の SyncRemote — spec 20261214-0000-gdrive-sync D5 / ADR-0020）
 *
 * S3 の決まりはここに閉じる: 版の印 = ETag（S3 が返した形のまま基準に入れ、比べるときは引用符・W/ を外す）・条件付きの書き込み = If-Match /
 * If-None-Match '*'・一覧は同期のゴミ箱（`<prefix>.fractal-trash/`）を StartAfter で読み飛ばす・1 回の PUT の形の ETag は中身の md5
 * （SSE-KMS・SSE-C では違う — HeadObject で確かめる）・同期の削除はバージョニングが Enabled なら消すだけ、それ以外は `.fractal-trash/<日付>/`
 * へ写してから（removeSyncedObject）・Remote Delete & Upload の全消しは同期のゴミ箱を残す（deleteAllUnderPrefix）・断られた = 412 / 409 / 404
 * （NoSuchBucket は含めない）。I/O は s3-sdk-client（@aws-sdk/client-s3 v3 のラッパ — Delete API はそこの 2 つの関数だけ: ADR-0017 /
 * TC-SDK-05）。同期の決まり（3-way・基準・削除の止め方・競合の写し）は sync-engine（前はこの決まりと 1 つのファイル — s3-per-file-sync.ts）。
 * 1 つの操作（1 回の同期・Remote Delete & Upload・Local Delete & Download）ごとに 1 つ作る（バケットのバージョニングの状態をその間だけ覚える）。
 */
import type { S3Client } from '@aws-sdk/client-s3';
import {
    createS3,
    listObjectsWithEtag,
    headObject,
    getObjectBuffer,
    downloadObjectToFile,
    putObjectConditional,
    uploadFileConditional,
    getBucketVersioningState,
    removeSyncedObject,
    deleteAllUnderPrefix,
    normalizeEtag,
    isPreconditionFailedError,
    isNotFoundError,
    type VersioningState,
    type WriteCondition,
} from './shared/s3-sdk-client';
import type { AwsSettings } from './shared/aws-settings';
import { SYNC_TRASH_DIR, localDate, insertBeforeExt } from './sync-engine';
import type {
    SyncRemote,
    SyncBaseLocation,
    RemoteEntry,
    RemoteWriteCondition,
    RemoteContent,
    RemoteFileRead,
    RemoteWritten,
    RemoteFileWritten,
    RemoteRemoveResult,
} from './sync-remote';

export interface S3SyncRemoteOptions {
    /** S3 の client（unit は偽の S3 を注入する。無ければ connect で createS3(creds)） */
    s3?: S3Client;
    /** client を作るときの認証とリージョン（設定 fractal.aws* — s3 を渡したときは使わない） */
    creds: AwsSettings;
    bucket: string;
    /** バケットの中の場所（parseBucketPath の prefix — '' か '/' で終わる） */
    prefix: string;
    /** 時計（同期のゴミ箱の日付 — 入口がエンジンの競合の写しと同じ時計を渡す） */
    now?: () => Date;
}

/**
 * S3 の同期のゴミ箱の key（`<prefix>.fractal-trash/<YYYY-MM-DD>/<relPath>` — 同じ日の 2 つ目からは `~N`。バージョニングが無いバケットで同期が
 * 消したものの写し — removeSyncedObject の trashKey）。前は s3-per-file-sync.ts（s3-per-file-sync.ts はここから同じものを出す）
 */
export function syncTrashKey(prefix: string, relPath: string, now: Date, attempt: number): string {
    const rel = attempt > 0 ? insertBeforeExt(relPath, `~${attempt}`) : relPath;
    return `${prefix}${SYNC_TRASH_DIR}/${localDate(now)}/${rel}`;
}

/** 1 回の PUT の形の ETag（32 桁の 16 進）か。SSE-KMS・SSE-C の ETag も同じ形だが中身の md5 ではない（md5IsExact） */
function isPlainMd5Etag(etag: string): boolean {
    return /^[0-9a-f]{32}$/.test(normalizeEtag(etag));
}

/** 相手に共通の書く条件 → S3 の条件（ifRevision = If-Match・ifAbsent = If-None-Match '*'・どちらも無い = 無条件） */
function toWriteCondition(cond: RemoteWriteCondition): WriteCondition {
    if (cond.ifRevision !== undefined) { return { ifMatch: cond.ifRevision }; }
    if (cond.ifAbsent) { return { ifNoneMatch: '*' }; }
    return {};
}

export class S3SyncRemote implements SyncRemote {
    readonly name = 'S3';
    readonly baseLocation: SyncBaseLocation;
    private client: S3Client | null;
    private readonly now: () => Date;
    /** バケットのバージョニングの状態（最初に消すときに 1 回だけ聞く — この操作の間だけ） */
    private versioning: Promise<VersioningState> | null = null;

    constructor(private readonly opts: S3SyncRemoteOptions) {
        this.client = opts.s3 || null;
        this.baseLocation = { bucket: opts.bucket, prefix: opts.prefix };
        this.now = opts.now || (() => new Date());
    }

    /** client を作る（設定のまちがい — キーが片方だけ — はここで投げる: AwsSettingsError） */
    connect(): void {
        if (!this.client) { this.client = createS3(this.opts.creds); }
    }

    private get s3(): S3Client {
        this.connect();
        return this.client!;
    }

    private key(relPath: string): string {
        return this.opts.prefix + relPath;
    }

    private entry(relPath: string, etag: string, size: number, lastModified: Date): RemoteEntry {
        const e: RemoteEntry = { relPath, revision: etag, size, lastModified };
        if (isPlainMd5Etag(etag)) { e.md5 = normalizeEtag(etag); }
        return e;
    }

    async list(): Promise<RemoteEntry[]> {
        const prefix = this.opts.prefix;
        // 同期のゴミ箱（<prefix>.fractal-trash/）は読み飛ばす（たまっても同期の一覧が増えない）
        const objects = await listObjectsWithEtag(this.s3, this.opts.bucket, prefix, { skipPrefix: prefix + SYNC_TRASH_DIR + '/' });
        const out: RemoteEntry[] = [];
        for (const obj of objects) {
            if (!obj.key.startsWith(prefix)) { continue; }
            out.push(this.entry(obj.key.substring(prefix.length), obj.etag, obj.size, obj.lastModified));
        }
        return out;
    }

    async stat(relPath: string): Promise<RemoteEntry | null> {
        const h = await headObject(this.s3, this.opts.bucket, this.key(relPath));
        return h ? this.entry(relPath, h.etag, h.size, h.lastModified) : null;
    }

    async readBuffer(relPath: string, maxBytes: number): Promise<RemoteContent | null> {
        const r = await getObjectBuffer(this.s3, this.opts.bucket, this.key(relPath), maxBytes);
        return r ? { body: r.body, revision: r.etag, lastModified: r.lastModified } : null;
    }

    async readToFile(relPath: string, destPath: string): Promise<RemoteFileRead | null> {
        const r = await downloadObjectToFile(this.s3, this.opts.bucket, this.key(relPath), destPath);
        return r ? { revision: r.etag, lastModified: r.lastModified, size: r.size, sha256: r.sha256 } : null;
    }

    async writeBuffer(relPath: string, body: Buffer, cond: RemoteWriteCondition): Promise<RemoteWritten> {
        const out = await putObjectConditional(this.s3, this.opts.bucket, this.key(relPath), body, toWriteCondition(cond));
        return { revision: out.etag };
    }

    async writeFile(relPath: string, srcPath: string, cond: RemoteWriteCondition): Promise<RemoteFileWritten> {
        const out = await uploadFileConditional(this.s3, this.opts.bucket, this.key(relPath), srcPath, toWriteCondition(cond));
        return { revision: out.etag, sha256: out.sha256, size: out.size };
    }

    /** 手元で消した: バージョニングが Enabled なら消すだけ、それ以外は同期のゴミ箱へ写してから消す（removeSyncedObject — ADR-0017） */
    async remove(relPath: string, opts: { revision: string; size?: number; trashedTo?: string }): Promise<RemoteRemoveResult> {
        if (!this.versioning) { this.versioning = getBucketVersioningState(this.s3, this.opts.bucket); }
        const versioning = await this.versioning;
        const when = this.now();
        return removeSyncedObject(this.s3, this.opts.bucket, this.key(relPath), {
            etag: opts.revision,
            versioning,
            trashKey: (attempt) => syncTrashKey(this.opts.prefix, relPath, when, attempt),
            size: opts.size,
            trashedTo: opts.trashedTo,
        });
    }

    /** Remote Delete & Upload: prefix の下を全部消す（同期のゴミ箱 `.fractal-trash/` は残す — ADR-0017） */
    removeAll(): Promise<number> {
        const trashPrefix = this.opts.prefix + SYNC_TRASH_DIR + '/';
        return deleteAllUnderPrefix(this.s3, this.opts.bucket, this.opts.prefix, (key) => key.startsWith(trashPrefix));
    }

    sameRevision(a: string, b: string): boolean {
        return normalizeEtag(a) === normalizeEtag(b);
    }

    /**
     * ETag がその版の中身の md5 か（32 桁の 16 進で、SSE-S3 か暗号化なし — HeadObject で確かめる）。SSE-KMS・SSE-C・multipart・
     * 確かめられない（判定のあとに変わった・HeadObject が断られた）は false（md5 が違っても中身が違うとは言えない）
     */
    async md5IsExact(entry: RemoteEntry): Promise<boolean> {
        if (!isPlainMd5Etag(entry.revision)) { return false; }
        let h;
        try {
            h = await headObject(this.s3, this.opts.bucket, this.key(entry.relPath));
        } catch {
            return false;
        }
        if (!h || normalizeEtag(h.etag) !== normalizeEtag(entry.revision) || h.sseCustomerAlgorithm) { return false; }
        return !h.serverSideEncryption || h.serverSideEncryption === 'AES256';
    }

    /** 条件付きの書き込み・消すことが断られた（412 / 409）・オブジェクトが無い（404 — NoSuchBucket は含めない。そのまま知らせる） */
    isChangedError(err: unknown): boolean {
        return isPreconditionFailedError(err) || isNotFoundError(err);
    }
}
