/**
 * gdrive-api.ts — Google Drive v3 の REST（fetch）を呼ぶ小さな口（spec 20261214-0000-gdrive-sync D3 / ADR-0020）
 *
 * 公式の SDK（@googleapis/drive）は拡張機能の大きさの上限（TC-SDK-32）を大きく超える（googleapis-common と google-auth-library の全体を
 * 連れてくる — 測った数は spec の D3 と report）ので、Drive の操作だけ REST を直接呼ぶ（ログインは公式のライブラリのまま — gdrive-oauth.ts）。
 * 使う所は files（一覧・1 件・作る・中身を置き換える・ゴミ箱へ / 戻す）・revisions（版の並び・ある版の中身）・about（アカウント）だけ。
 * 共有の設定（permissions）を作る口は持たない（D3: Drive に入れたものは本人だけのもの）。vscode 非依存。
 *
 * - 呼び出しの上限（429・403 の rateLimitExceeded / userRateLimitExceeded）と 5xx は、待って取り直す（指数で待つ + ゆらぎ・Retry-After を
 *   守る — MAX_RETRIES 回まで）。続けば DriveApiError（rateLimited）を投げる（同期を止めて知らせる — 自動同期は続く間 1 回）
 * - 401 は access token を捨てて 1 回だけ取り直す（期限切れ）。refresh token が使えない（取り消された・期限切れ）は token の口が投げる
 * - つながらない（オフライン・名前が引けない）は少しだけ待って取り直し、だめなら DriveNetworkError
 * - 1 回の呼び出しに上限の時間（API 60 秒・受け取りは何も届かない間 60 秒・送る 1 かたまり 5 分）
 */
import * as crypto from 'crypto';
import * as fs from 'fs';

export const DRIVE_FOLDER_MIME = 'application/vnd.google-apps.folder';
/** Google のドキュメントなど（中身を Drive が持つ形 — そのまま受け取れない。同期しない） */
export const DRIVE_NATIVE_MIME_PREFIX = 'application/vnd.google-apps.';

const API_BASE = 'https://www.googleapis.com/drive/v3';
const UPLOAD_BASE = 'https://www.googleapis.com/upload/drive/v3';

/** 一覧・1 件で受け取る欄（版の印 headRevisionId・中身の md5Checksum・置き場 parents） */
export const FILE_FIELDS = 'id,name,mimeType,parents,size,md5Checksum,headRevisionId,version,modifiedTime,createdTime,trashed,appProperties';

/** これより大きいファイルは resumable で、かたまりごとに送る（それ以下は multipart / media の 1 回） */
export const SIMPLE_UPLOAD_MAX = 5 * 1024 * 1024;
/** resumable の 1 かたまり（256 KiB の倍数 — Drive の決まり） */
const CHUNK_BYTES = 8 * 1024 * 1024;

/** 呼び出しの上限・5xx で取り直す回数（1・2・4・8・16 秒 + ゆらぎ — 30 秒ほど） */
export const MAX_RETRIES = 5;
/** つながらないときに取り直す回数（オフラインで手動の同期を長く待たせない） */
const MAX_NETWORK_RETRIES = 2;
const API_TIMEOUT_MS = 60_000;
const CHUNK_TIMEOUT_MS = 5 * 60_000;
const IDLE_TIMEOUT_MS = 60_000;
const RETRY_AFTER_MAX_MS = 60_000;

export interface DriveFile {
    id: string;
    name: string;
    mimeType: string;
    parents?: string[];
    /** バイト数（10 進の文字列 — Drive の int64） */
    size?: string;
    md5Checksum?: string;
    headRevisionId?: string;
    version?: string;
    modifiedTime?: string;
    createdTime?: string;
    trashed?: boolean;
    appProperties?: Record<string, string>;
}

export interface DriveAbout {
    user?: { displayName?: string; emailAddress?: string };
}

/** access token の口（gdrive-oauth の GoogleTokenSource — unit は偽物） */
export interface AccessTokenSource {
    token(): Promise<string>;
    /** 持っている access token を捨てる（次の token() で取り直す — 401 のとき） */
    invalidate?(): void;
}

export type FetchLike = (url: string, init: RequestInit) => Promise<Response>;

export interface DriveApiOptions {
    auth: AccessTokenSource;
    /** 既定は globalThis.fetch（unit は偽の Drive を渡す — 本物の Google には出ない） */
    fetch?: FetchLike;
    /** 待つ（unit は待たない時計を渡す） */
    sleep?: (ms: number) => Promise<void>;
    random?: () => number;
    maxRetries?: number;
    apiBase?: string;
    uploadBase?: string;
}

/** Drive が断った（status・reason は Drive の error.errors[0].reason） */
export class DriveApiError extends Error {
    constructor(readonly status: number, readonly reason: string, message: string) {
        super(message);
        this.name = 'DriveApiError';
    }

    /** 呼び出しの上限に当たった */
    get rateLimited(): boolean {
        return this.status === 429 || (this.status === 403 && (this.reason === 'rateLimitExceeded' || this.reason === 'userRateLimitExceeded'));
    }

    /** 待って取り直してよい（上限・Drive の側の一時的な失敗） */
    get retryable(): boolean {
        return this.rateLimited || this.status === 408 || this.status >= 500;
    }
}

/** Drive につながらない（オフライン・名前が引けない・時間切れ） */
export class DriveNetworkError extends Error {
    constructor(readonly cause: unknown) {
        super(`Could not reach Google Drive: ${cause instanceof Error ? cause.message : String(cause)}`);
        this.name = 'DriveNetworkError';
    }
}

/** Drive の検索の文字列（'…' — \ と ' を逃がす） */
export function driveQ(s: string): string {
    return `'${s.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;
}

/** バイト数（Drive の size は文字列。無ければ 0） */
export function driveSize(f: DriveFile): number {
    const n = Number(f.size);
    return Number.isFinite(n) && n >= 0 ? n : 0;
}

/** 送るときの Content-Type（Drive の画面で見分けやすいように。決まらなければ octet-stream — 変換はしない） */
const MIME_BY_EXT: Record<string, string> = {
    md: 'text/markdown', txt: 'text/plain', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif',
    webp: 'image/webp', svg: 'image/svg+xml', pdf: 'application/pdf', json: 'application/json',
};
export function mimeTypeFor(name: string): string {
    const dot = name.lastIndexOf('.');
    return (dot > 0 && MIME_BY_EXT[name.slice(dot + 1).toLowerCase()]) || 'application/octet-stream';
}

/** 送る中身（中身そのもの・手元のファイル） */
export type UploadSource = { kind: 'buffer'; body: Buffer } | { kind: 'file'; path: string };

/** 送ったもの（ファイル・送った中身の sha256 と大きさ — 送っている間に手元が変わっても、Drive に置いた中身のもの） */
export interface UploadResult {
    file: DriveFile;
    sha256: string;
    size: number;
}

/** 受け取ったもの（大きさ・sha256・md5 — md5 は Drive の md5Checksum と比べる） */
export interface DownloadResult {
    size: number;
    sha256: string;
    md5: string;
}

/** 送っている間に手元のファイルの大きさが変わった（送った分を Drive の中身にしない — 呼ぶ側が取り直す） */
export class UploadSourceChangedError extends Error {
    constructor(readonly path: string) {
        super(`The file changed while it was being sent: ${path}`);
        this.name = 'UploadSourceChangedError';
    }
}

function realSleep(ms: number): Promise<void> {
    return new Promise((r) => setTimeout(r, ms));
}

/** Retry-After（秒・HTTP の日時）→ ms（無ければ null） */
function retryAfterMs(res: Response): number | null {
    const v = res.headers.get('retry-after');
    if (!v) { return null; }
    const s = Number(v);
    const ms = Number.isFinite(s) ? s * 1000 : Date.parse(v) - Date.now();
    return Number.isFinite(ms) && ms >= 0 ? Math.min(ms, RETRY_AFTER_MAX_MS) : null;
}

async function errorOf(res: Response): Promise<DriveApiError> {
    let reason = '';
    let message = `Google Drive returned ${res.status}`;
    try {
        const j = await res.json() as { error?: { message?: string; errors?: Array<{ reason?: string }>; status?: string } | string; error_description?: string };
        if (j && typeof j.error === 'object') {
            reason = String(j.error.errors?.[0]?.reason || j.error.status || '');
            if (j.error.message) { message = String(j.error.message); }
        } else if (j && typeof j.error === 'string') {
            reason = j.error;
            if (j.error_description) { message = String(j.error_description); }
        }
    } catch { /* 本文が JSON でない */ }
    return new DriveApiError(res.status, reason, message);
}

interface SendOptions {
    method: string;
    headers?: Record<string, string>;
    body?: Buffer | string;
    timeoutMs?: number;
    /** 取り直さない（resumable のかたまり — 途中まで届いたかもしれないものを送り直さない） */
    noRetry?: boolean;
    /** 中身を流して受け取る（時間の上限は返事が来るまで — そのあとは何も届かない間で数える） */
    stream?: boolean;
}

/** multipart/related（metadata の JSON と中身）の本文 */
function multipartBody(metadata: object, media: Buffer, mime: string): { body: Buffer; contentType: string } {
    const boundary = `fractal-${crypto.randomBytes(12).toString('hex')}`;
    const head = Buffer.from(`--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(metadata)}\r\n`
        + `--${boundary}\r\nContent-Type: ${mime}\r\n\r\n`, 'utf8');
    const tail = Buffer.from(`\r\n--${boundary}--\r\n`, 'utf8');
    return { body: Buffer.concat([head, media, tail]), contentType: `multipart/related; boundary=${boundary}` };
}

export class DriveApi {
    private readonly fetchImpl: FetchLike;
    private readonly sleep: (ms: number) => Promise<void>;
    private readonly random: () => number;
    private readonly maxRetries: number;
    private readonly apiBase: string;
    private readonly uploadBase: string;

    constructor(private readonly o: DriveApiOptions) {
        this.fetchImpl = o.fetch || ((url, init) => fetch(url, init));
        this.sleep = o.sleep || realSleep;
        this.random = o.random || Math.random;
        this.maxRetries = o.maxRetries ?? MAX_RETRIES;
        this.apiBase = o.apiBase || API_BASE;
        this.uploadBase = o.uploadBase || UPLOAD_BASE;
    }

    /** 1 回の呼び出し（上限・5xx・つながらないは待って取り直す。401 は token を取り直して 1 回だけ） */
    private async send(url: string, so: SendOptions): Promise<Response> {
        let refreshed = false;
        let networkTries = 0;
        let retries = 0;
        for (;;) {
            const token = await this.o.auth.token();
            const ac = new AbortController();
            // 本文を読み終わるまでの上限（読み終わったあとに切れても何もしない。プロセスを待たせない — unref）
            const timer = setTimeout(() => ac.abort(), so.timeoutMs ?? API_TIMEOUT_MS);
            timer.unref?.();
            let res: Response;
            try {
                res = await this.fetchImpl(url, {
                    method: so.method,
                    headers: { ...(so.headers || {}), authorization: `Bearer ${token}` },
                    body: so.body,
                    signal: ac.signal,
                });
            } catch (e) {
                clearTimeout(timer);
                if (!so.noRetry && networkTries < MAX_NETWORK_RETRIES) {
                    networkTries++;
                    await this.sleep(1000 * networkTries + Math.floor(this.random() * 500));
                    continue;
                }
                throw new DriveNetworkError(e);
            }
            if (so.stream || !res.ok) { clearTimeout(timer); }
            if (res.status === 401 && !refreshed) {
                refreshed = true;
                await res.body?.cancel().catch(() => undefined);
                this.o.auth.invalidate?.();
                continue;
            }
            if (res.ok || res.status === 308) { return res; }
            const err = await errorOf(res);
            if (!so.noRetry && err.retryable && retries < this.maxRetries) {
                const wait = retryAfterMs(res) ?? (1000 * 2 ** retries + Math.floor(this.random() * 1000));
                retries++;
                await this.sleep(wait);
                continue;
            }
            throw err;
        }
    }

    private async json<T>(url: string, so: SendOptions): Promise<T> {
        const res = await this.send(url, so);
        return await res.json() as T;
    }

    private apiUrl(path: string, params: Record<string, string | undefined>): string {
        const u = new URL(this.apiBase + path);
        for (const [k, v] of Object.entries(params)) { if (v !== undefined) { u.searchParams.set(k, v); } }
        return u.toString();
    }

    private uploadUrl(path: string, params: Record<string, string>): string {
        const u = new URL(this.uploadBase + path);
        for (const [k, v] of Object.entries(params)) { u.searchParams.set(k, v); }
        return u.toString();
    }

    /** 検索に合うもの全部（ページをたどる。ゴミ箱の中は q で外す） */
    async listAll(q: string, fields: string = FILE_FIELDS): Promise<DriveFile[]> {
        const out: DriveFile[] = [];
        let pageToken: string | undefined;
        do {
            const page = await this.json<{ files?: DriveFile[]; nextPageToken?: string }>(this.apiUrl('/files', {
                q, fields: `nextPageToken,files(${fields})`, pageSize: '1000', spaces: 'drive', pageToken,
            }), { method: 'GET' });
            out.push(...(page.files || []));
            pageToken = page.nextPageToken || undefined;
        } while (pageToken);
        return out;
    }

    /** 検索に合うものが 1 つでもあるか（1 ページ・1 件だけ見る — 中身のあるフォルダかを確かめる） */
    async hasAny(q: string): Promise<boolean> {
        const page = await this.json<{ files?: Array<{ id: string }> }>(this.apiUrl('/files', {
            q, fields: 'files(id)', pageSize: '1', spaces: 'drive',
        }), { method: 'GET' });
        return (page.files || []).length > 0;
    }

    /** 1 件（無い = null。ゴミ箱の中も返す — trashed を見る） */
    async get(id: string, fields: string = FILE_FIELDS): Promise<DriveFile | null> {
        try {
            return await this.json<DriveFile>(this.apiUrl(`/files/${encodeURIComponent(id)}`, { fields }), { method: 'GET' });
        } catch (e) {
            if (e instanceof DriveApiError && e.status === 404) { return null; }
            throw e;
        }
    }

    /** フォルダを作る（appProperties = Fractal の印） */
    async createFolder(name: string, parentId: string, appProperties?: Record<string, string>): Promise<DriveFile> {
        const meta: Record<string, unknown> = { name, mimeType: DRIVE_FOLDER_MIME, parents: [parentId] };
        if (appProperties) { meta.appProperties = appProperties; }
        return this.json<DriveFile>(this.apiUrl('/files', { fields: FILE_FIELDS }), {
            method: 'POST',
            headers: { 'content-type': 'application/json; charset=UTF-8' },
            body: JSON.stringify(meta),
        });
    }

    /** 名前・ゴミ箱の出し入れなど（中身は変えない） */
    async updateMetadata(id: string, meta: { trashed?: boolean; name?: string }, fields: string = FILE_FIELDS): Promise<DriveFile> {
        return this.json<DriveFile>(this.apiUrl(`/files/${encodeURIComponent(id)}`, { fields }), {
            method: 'PATCH',
            headers: { 'content-type': 'application/json; charset=UTF-8' },
            body: JSON.stringify(meta),
        });
    }

    /** そのファイルの版の id（古い順 — ページをたどる） */
    async revisionIds(id: string): Promise<string[]> {
        const out: string[] = [];
        let pageToken: string | undefined;
        do {
            const page = await this.json<{ revisions?: Array<{ id: string }>; nextPageToken?: string }>(
                this.apiUrl(`/files/${encodeURIComponent(id)}/revisions`, { fields: 'nextPageToken,revisions(id)', pageSize: '1000', pageToken }),
                { method: 'GET' },
            );
            for (const r of page.revisions || []) { out.push(r.id); }
            pageToken = page.nextPageToken || undefined;
        } while (pageToken);
        return out;
    }

    /** アカウント（ログインしている人の名前とメール — drive.file の範囲で読める） */
    async about(): Promise<DriveAbout> {
        return this.json<DriveAbout>(this.apiUrl('/about', { fields: 'user(displayName,emailAddress)' }), { method: 'GET' });
    }

    /** 新しいファイルを置く（名前・置き場・中身） */
    async createFile(name: string, parentId: string, source: UploadSource): Promise<UploadResult> {
        return this.upload({ name, parents: [parentId] }, null, source, mimeTypeFor(name));
    }

    /** ファイルの中身を置き換える（新しい版になる） */
    async updateContent(id: string, name: string, source: UploadSource): Promise<UploadResult> {
        return this.upload({}, id, source, mimeTypeFor(name));
    }

    private async upload(meta: Record<string, unknown>, id: string | null, source: UploadSource, mime: string): Promise<UploadResult> {
        const path = id ? `/files/${encodeURIComponent(id)}` : '/files';
        const method = id ? 'PATCH' : 'POST';
        let small: Buffer | null = source.kind === 'buffer' ? source.body : null;
        let fd: number | null = null;
        try {
            let total = small ? small.length : 0;
            if (!small) {
                fd = fs.openSync((source as { path: string }).path, 'r');
                total = fs.fstatSync(fd).size;
                if (total <= SIMPLE_UPLOAD_MAX) {
                    small = readExactly(fd, total, (source as { path: string }).path);
                }
            }
            if (small) {
                const hashes = { sha256: sha256(small), size: small.length };
                const sendMeta = id ? null : { ...meta, mimeType: mime };
                let res: Response;
                if (sendMeta) {
                    const mp = multipartBody(sendMeta, small, mime);
                    res = await this.send(this.uploadUrl(path, { uploadType: 'multipart', fields: FILE_FIELDS }), {
                        method, headers: { 'content-type': mp.contentType }, body: mp.body, timeoutMs: CHUNK_TIMEOUT_MS,
                    });
                } else {
                    res = await this.send(this.uploadUrl(path, { uploadType: 'media', fields: FILE_FIELDS }), {
                        method, headers: { 'content-type': mime }, body: small, timeoutMs: CHUNK_TIMEOUT_MS,
                    });
                }
                return { file: await res.json() as DriveFile, ...hashes };
            }
            // 大きいファイル: resumable（かたまりごとに読んで送る — 送った分で sha256 を数える）
            const start = await this.send(this.uploadUrl(path, { uploadType: 'resumable', fields: FILE_FIELDS }), {
                method,
                headers: { 'content-type': 'application/json; charset=UTF-8', 'x-upload-content-type': mime, 'x-upload-content-length': String(total) },
                body: JSON.stringify(id ? {} : { ...meta, mimeType: mime }),
            });
            const session = start.headers.get('location');
            if (!session) { throw new DriveApiError(start.status, 'noUploadSession', 'Google Drive did not start the upload'); }
            // sha256 は Drive が受け取ったと返したバイトだけ数える（308 の Range — Drive は送ったかたまりの一部だけを受け取ることがある。
            // 2026-12-14 のレビュー: 前は送ったかたまりを全部受け取ったものとして次へ進み、次のかたまりの Content-Range が合わずに断られた）
            const hash = crypto.createHash('sha256');
            let offset = 0;
            let stalls = 0;
            for (;;) {
                const len = Math.min(CHUNK_BYTES, total - offset);
                const chunk = readExactly(fd!, len, (source as { path: string }).path, offset);
                const res = await this.send(session, {
                    method: 'PUT',
                    headers: { 'content-range': len > 0 ? `bytes ${offset}-${offset + len - 1}/${total}` : `bytes */${total}` },
                    body: chunk,
                    timeoutMs: CHUNK_TIMEOUT_MS,
                    noRetry: true,
                });
                if (res.status !== 308) {
                    if (offset + len !== total) { throw new UploadSourceChangedError((source as { path: string }).path); }
                    hash.update(chunk);
                    return { file: await res.json() as DriveFile, sha256: hash.digest('hex'), size: total };
                }
                // 受け取ったバイト（Range: bytes=0-N — 無ければまだ何も受け取っていない）。そこから続ける
                const stored = storedUpTo(res.headers.get('range'));
                await res.body?.cancel().catch(() => undefined);
                if (stored < offset || stored > offset + len) {
                    // 前に受け取ったと返した所より前・送った所より先 — 続けられない（取り直さずに止める）
                    throw new DriveApiError(308, 'uploadRangeMismatch', 'Google Drive reported an unexpected upload range');
                }
                if (stored === offset) {
                    // 何も受け取らなかった — 同じかたまりを送り直す（続けば止める）
                    if (++stalls > 3) { throw new DriveApiError(308, 'uploadIncomplete', 'Google Drive did not finish the upload'); }
                    continue;
                }
                stalls = 0;
                hash.update(chunk.subarray(0, stored - offset));
                offset = stored;
                if (offset >= total) { throw new DriveApiError(308, 'uploadIncomplete', 'Google Drive did not finish the upload'); }
            }
        } finally {
            if (fd !== null) { try { fs.closeSync(fd); } catch { /* もう閉じた */ } }
        }
    }

    /** 中身を受け取る（revisionId を渡すとその版。maxBytes を超えたら投げる） */
    async downloadBuffer(id: string, maxBytes: number, revisionId?: string): Promise<{ body: Buffer; md5: string }> {
        const chunks: Buffer[] = [];
        let size = 0;
        const md5 = crypto.createHash('md5');
        await this.download(id, revisionId, (chunk) => {
            size += chunk.length;
            if (size > maxBytes) { throw new Error(`larger than ${maxBytes} bytes`); }
            md5.update(chunk);
            chunks.push(chunk);
        });
        return { body: Buffer.concat(chunks), md5: md5.digest('hex') };
    }

    /** 中身を destPath（まだ無いこと）へ流して受け取る。失敗したら投げる（受け取りかけた destPath は呼ぶ側が消す — 自分で決めた一時ファイル） */
    async downloadToFile(id: string, destPath: string, revisionId?: string): Promise<DownloadResult> {
        const fd = fs.openSync(destPath, 'wx', 0o600);
        const sha = crypto.createHash('sha256');
        const md5 = crypto.createHash('md5');
        let size = 0;
        try {
            await this.download(id, revisionId, (chunk) => {
                fs.writeSync(fd, chunk);
                sha.update(chunk);
                md5.update(chunk);
                size += chunk.length;
            });
        } finally {
            try { fs.closeSync(fd); } catch { /* もう閉じた */ }
        }
        return { size, sha256: sha.digest('hex'), md5: md5.digest('hex') };
    }

    private async download(id: string, revisionId: string | undefined, onChunk: (b: Buffer) => void): Promise<void> {
        const path = revisionId ? `/files/${encodeURIComponent(id)}/revisions/${encodeURIComponent(revisionId)}` : `/files/${encodeURIComponent(id)}`;
        const res = await this.send(this.apiUrl(path, { alt: 'media' }), { method: 'GET', stream: true });
        if (!res.body) { return; }
        const reader = res.body.getReader();
        // 何も届かない間が IDLE_TIMEOUT_MS を超えたら止める（大きいファイルでも、届いている間は待つ）。止めた読みは done で返るので、
        // 終わりまで届いたことにしない（stalled）
        let idle: ReturnType<typeof setTimeout> | null = null;
        let stalled = false;
        let finished = false;
        const arm = () => {
            if (idle) { clearTimeout(idle); }
            idle = setTimeout(() => {
                stalled = true;
                void reader.cancel(new Error('Google Drive stopped sending')).catch(() => undefined);
            }, IDLE_TIMEOUT_MS);
            idle.unref?.();
        };
        try {
            arm();
            for (;;) {
                let got: { done: boolean; value?: Uint8Array };
                try {
                    got = await reader.read();
                } catch (e) {
                    throw new DriveNetworkError(e);   // 受け取る途中で切れた
                }
                if (stalled) { throw new DriveNetworkError(new Error('Google Drive stopped sending')); }
                if (got.done) { finished = true; break; }
                arm();
                // 受け取ったものを置く側の失敗（大きすぎる・ディスクがいっぱい）はそのまま
                if (got.value && got.value.length > 0) { onChunk(Buffer.from(got.value)); }
            }
        } finally {
            if (idle) { clearTimeout(idle); }
            if (!finished) { await reader.cancel().catch(() => undefined); }   // 途中でやめた — 残りを受け取らない
            try { reader.releaseLock(); } catch { /* 読み終わった */ }
        }
    }
}

function sha256(b: Buffer): string {
    return crypto.createHash('sha256').update(b).digest('hex');
}

/** resumable の 308 の Range（`bytes=0-N` — Drive が受け取ったバイト）→ 次に送る所（N + 1）。無ければ 0（まだ何も受け取っていない） */
export function storedUpTo(range: string | null): number {
    const m = /^bytes=0-(\d+)$/.exec(String(range || '').trim());
    return m ? Number(m[1]) + 1 : 0;
}

/** fd から len バイト（足りなければ送る中身が変わった — UploadSourceChangedError） */
function readExactly(fd: number, len: number, p: string, position = 0): Buffer {
    const buf = Buffer.alloc(len);
    let got = 0;
    while (got < len) {
        const n = fs.readSync(fd, buf, got, len - got, position + got);
        if (n <= 0) { throw new UploadSourceChangedError(p); }
        got += n;
    }
    return buf;
}
