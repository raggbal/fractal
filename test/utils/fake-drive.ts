/**
 * fake-drive — unit 用のメモリの中の Google Drive v3（REST）。spec 20261214-0000-gdrive-sync（本物の Google には出ない）
 *
 * src/gdrive-api.ts の DriveApi に fetch として渡す（ネットワークに出ない）。Drive の決まりに似せる: ファイル・フォルダは id で持ち、同じ名前を
 * いくつでも作れる・中身を書くたびに新しい版（headRevisionId）・md5Checksum は中身の md5・消すと trashed（ゴミ箱 — 消えない）・検索（q）は
 * '<id>' in parents / name = / mimeType = / trashed = / appProperties has { key= and value= } と and / or / not / ( )・ページ（pageSize）・
 * multipart と media と resumable の upload・版の一覧と版の中身・about・access token（Bearer — 違えば 401）。
 * onRequest で「ほかの端末が同時に書いた」「呼び出しの上限」を差し込める。permissions の口は 403（呼ばれたら requests に残る — 試験が確かめる）。
 */
import * as crypto from 'crypto';

export interface FakeRevision {
    id: string;
    body: Buffer;
    modifiedTime: string;
}

export interface FakeFile {
    id: string;
    name: string;
    mimeType: string;
    parents: string[];
    trashed: boolean;
    createdTime: string;
    modifiedTime: string;
    version: number;
    appProperties?: Record<string, string>;
    /** 中身のファイルの版（古い順 — 最後が先頭の版） */
    revisions: FakeRevision[];
}

export interface FakeRequest {
    method: string;
    url: string;
    path: string;
    query: URLSearchParams;
    headers: Record<string, string>;
    body: Buffer;
}

const FOLDER = 'application/vnd.google-apps.folder';
export const MY_DRIVE_ROOT = 'my-drive-root';

const md5 = (b: Buffer): string => crypto.createHash('md5').update(b).digest('hex');

function json(status: number, obj: unknown, headers: Record<string, string> = {}): Response {
    return new Response(JSON.stringify(obj), { status, headers: { 'content-type': 'application/json', ...headers } });
}

export function driveError(status: number, reason: string, message = reason): Response {
    return json(status, { error: { code: status, message, errors: [{ reason, message }] } });
}

// ── q（Drive の検索）の小さな読み手 ──

type Tok = { t: 'str'; v: string } | { t: 'id'; v: string } | { t: 'op'; v: string };

function lex(q: string): Tok[] {
    const out: Tok[] = [];
    let i = 0;
    while (i < q.length) {
        const c = q[i];
        if (/\s/.test(c)) { i++; continue; }
        if (c === "'") {
            let s = '';
            i++;
            while (i < q.length && q[i] !== "'") {
                if (q[i] === '\\' && i + 1 < q.length) { s += q[i + 1]; i += 2; continue; }
                s += q[i++];
            }
            if (q[i] !== "'") { throw new Error(`fake drive: unterminated string in q: ${q}`); }
            i++;
            out.push({ t: 'str', v: s });
            continue;
        }
        if (c === '!' && q[i + 1] === '=') { out.push({ t: 'op', v: '!=' }); i += 2; continue; }
        if ('=(){}'.includes(c)) { out.push({ t: 'op', v: c }); i++; continue; }
        const m = /^[A-Za-z_][A-Za-z0-9_]*/.exec(q.slice(i));
        if (!m) { throw new Error(`fake drive: cannot read q at ${i}: ${q}`); }
        out.push({ t: 'id', v: m[0] });
        i += m[0].length;
    }
    return out;
}

type Pred = (f: FakeFile) => boolean;

function parseQ(q: string, rootId: string): Pred {
    const toks = lex(q);
    let p = 0;
    const peek = () => toks[p];
    const take = (t?: string, v?: string): Tok => {
        const k = toks[p++];
        if (!k || (t && k.t !== t) || (v !== undefined && k.v !== v)) { throw new Error(`fake drive: unexpected ${JSON.stringify(k)} in q: ${q}`); }
        return k;
    };
    const isKw = (v: string) => peek() && peek().t === 'id' && peek().v === v;
    const orExpr = (): Pred => {
        let a = andExpr();
        while (isKw('or')) { take(); const b = andExpr(); const x = a; a = (f) => x(f) || b(f); }
        return a;
    };
    const andExpr = (): Pred => {
        let a = unary();
        while (isKw('and')) { take(); const b = unary(); const x = a; a = (f) => x(f) && b(f); }
        return a;
    };
    const unary = (): Pred => {
        if (isKw('not')) { take(); const a = unary(); return (f) => !a(f); }
        if (peek() && peek().t === 'op' && peek().v === '(') { take(); const a = orExpr(); take('op', ')'); return a; }
        return term();
    };
    const term = (): Pred => {
        const k = peek();
        if (k.t === 'str') {
            take();
            take('id', 'in');
            take('id', 'parents');
            const id = k.v === 'root' ? rootId : k.v;
            return (f) => f.parents.includes(id);
        }
        const field = take('id').v;
        if (field === 'appProperties') {
            take('id', 'has');
            take('op', '{');
            take('id', 'key'); take('op', '='); const key = take('str').v;
            take('id', 'and');
            take('id', 'value'); take('op', '='); const value = take('str').v;
            take('op', '}');
            return (f) => !!f.appProperties && f.appProperties[key] === value;
        }
        const op = take('op').v;
        if (field === 'trashed') {
            const v = take('id').v === 'true';
            return op === '=' ? (f) => f.trashed === v : (f) => f.trashed !== v;
        }
        const s = take('str').v;
        if (field === 'name') { return op === '=' ? (f) => f.name === s : (f) => f.name !== s; }
        if (field === 'mimeType') { return op === '=' ? (f) => f.mimeType === s : (f) => f.mimeType !== s; }
        throw new Error(`fake drive: unknown field ${field} in q: ${q}`);
    };
    const pred = orExpr();
    if (p !== toks.length) { throw new Error(`fake drive: trailing tokens in q: ${q}`); }
    return pred;
}

/** multipart/related を metadata（JSON）と中身に分ける */
function parseMultipart(body: Buffer, contentType: string): { meta: Record<string, unknown>; media: Buffer } {
    const m = /boundary=([^;]+)/.exec(contentType);
    if (!m) { throw new Error('fake drive: multipart without a boundary'); }
    const delim = Buffer.from(`--${m[1]}`);
    const parts: Buffer[] = [];
    let at = body.indexOf(delim);
    while (at >= 0) {
        const start = at + delim.length;
        if (body.slice(start, start + 2).toString() === '--') { break; }
        const next = body.indexOf(delim, start);
        parts.push(body.slice(start + 2, next - 2));   // \r\n … \r\n
        at = next;
    }
    const split = (p: Buffer) => {
        const i = p.indexOf('\r\n\r\n');
        return p.slice(i + 4);
    };
    return { meta: JSON.parse(split(parts[0]).toString('utf8')), media: split(parts[1]) };
}

export class FakeDrive {
    readonly files = new Map<string, FakeFile>();
    readonly requests: FakeRequest[] = [];
    /** Bearer の access token（違えば 401） */
    token = 'fake-access-token';
    user = { emailAddress: 'person@example.com', displayName: 'Person' };
    /** 1 ページの件数（小さくすると、ページをたどることを確かめられる） */
    maxPageSize = 1000;
    /** 受けた request の前に呼ぶ。Response を返すとそれを返す（上限・失敗を差し込む）。状態を変えてもよい（ほかの端末が書いた） */
    onRequest: ((req: FakeRequest, drive: FakeDrive) => Response | void | Promise<Response | void>) | null = null;
    /**
     * resumable の 1 かたまりのうち受け取るバイト数（offset = そのかたまりの頭・len = 送られた長さ）。Drive は送られたかたまりの一部だけを
     * 受け取ることがある — 308 の Range でそれを返す。null = 全部受け取る
     */
    resumableAccept: ((offset: number, len: number) => number) | null = null;
    private seq = 0;
    private clock = Date.UTC(2026, 11, 14, 1, 0, 0);
    private readonly sessions = new Map<string, { fileId: string | null; meta: Record<string, unknown>; total: number; got: Buffer[] }>();

    constructor() {
        this.files.set(MY_DRIVE_ROOT, {
            id: MY_DRIVE_ROOT, name: 'My Drive', mimeType: FOLDER, parents: [], trashed: false,
            createdTime: this.time(), modifiedTime: this.time(), version: 1, revisions: [],
        });
    }

    /** DriveApi に渡す fetch */
    readonly fetch = (url: string, init: RequestInit): Promise<Response> => this.handle(url, init);

    private time(): string {
        this.clock += 1000;
        return new Date(this.clock).toISOString();
    }

    private nextId(prefix: string): string {
        return `${prefix}${++this.seq}`;
    }

    // ── 試験から（ほかの端末・使う人の操作） ──

    /** フォルダを作る（appProperties = Fractal の印） */
    mkdir(name: string, parentId: string, appProperties?: Record<string, string>, createdTime?: string): FakeFile {
        const f: FakeFile = {
            id: this.nextId('d'), name, mimeType: FOLDER, parents: [parentId], trashed: false,
            createdTime: createdTime || this.time(), modifiedTime: this.time(), version: 1, revisions: [], appProperties,
        };
        this.files.set(f.id, f);
        return f;
    }

    /** ファイルを置く（ほかの端末が作った） */
    putFile(name: string, parentId: string, body: string | Buffer, opts: { mimeType?: string; createdTime?: string } = {}): FakeFile {
        const now = this.time();
        const f: FakeFile = {
            id: this.nextId('f'), name, mimeType: opts.mimeType || 'application/octet-stream', parents: [parentId], trashed: false,
            createdTime: opts.createdTime || now, modifiedTime: now, version: 1, revisions: [],
        };
        if (!(opts.mimeType || '').startsWith('application/vnd.google-apps.')) {
            f.revisions.push({ id: this.nextId('r'), body: Buffer.from(body), modifiedTime: now });
        }
        this.files.set(f.id, f);
        return f;
    }

    /** 中身を書き換える（ほかの端末が書いた — 新しい版） */
    write(id: string, body: string | Buffer): FakeRevision {
        const f = this.mustGet(id);
        const rev: FakeRevision = { id: this.nextId('r'), body: Buffer.from(body), modifiedTime: this.time() };
        f.revisions.push(rev);
        f.modifiedTime = rev.modifiedTime;
        f.version++;
        return rev;
    }

    trash(id: string, trashed = true): void {
        const f = this.mustGet(id);
        f.trashed = trashed;
        f.version++;
    }

    /** 中から消す（ゴミ箱を空にした） */
    purge(id: string): void {
        this.files.delete(id);
    }

    mustGet(id: string): FakeFile {
        const f = this.files.get(id);
        if (!f) { throw new Error(`fake drive: no file ${id}`); }
        return f;
    }

    children(parentId: string, opts: { trashed?: boolean } = {}): FakeFile[] {
        return Array.from(this.files.values()).filter((f) => f.parents.includes(parentId) && (opts.trashed === undefined || f.trashed === opts.trashed));
    }

    /** フォルダの中の relPath（ゴミ箱の外・同じ名前が 2 つ以上なら古いほう）。無ければ null */
    find(folderId: string, relPath: string): FakeFile | null {
        let cur = folderId;
        const parts = relPath.split('/');
        for (let i = 0; i < parts.length; i++) {
            const kids = this.children(cur, { trashed: false }).filter((f) => f.name === parts[i] && (i < parts.length - 1 ? f.mimeType === FOLDER : f.mimeType !== FOLDER))
                .sort((a, b) => (a.createdTime < b.createdTime ? -1 : a.createdTime > b.createdTime ? 1 : a.id < b.id ? -1 : 1));
            if (kids.length === 0) { return null; }
            if (i === parts.length - 1) { return kids[0]; }
            cur = kids[0].id;
        }
        return null;
    }

    /** 先頭の版の中身（文字） */
    text(id: string): string {
        const f = this.mustGet(id);
        return f.revisions[f.revisions.length - 1].body.toString('utf8');
    }

    /** フォルダの中のファイル（ゴミ箱の外）の relPath → 中身（文字） */
    tree(folderId: string, pre = ''): Record<string, string> {
        const out: Record<string, string> = {};
        for (const f of this.children(folderId, { trashed: false })) {
            const rel = pre + f.name;
            if (f.mimeType === FOLDER) { Object.assign(out, this.tree(f.id, rel + '/')); }
            else if (f.revisions.length > 0) { out[rel] = f.revisions[f.revisions.length - 1].body.toString('utf8'); }
        }
        return out;
    }

    // ── REST ──

    private view(f: FakeFile): Record<string, unknown> {
        const head = f.revisions[f.revisions.length - 1];
        const v: Record<string, unknown> = {
            id: f.id, name: f.name, mimeType: f.mimeType, parents: f.parents.slice(), trashed: f.trashed,
            createdTime: f.createdTime, modifiedTime: f.modifiedTime, version: String(f.version),
        };
        if (f.appProperties) { v.appProperties = { ...f.appProperties }; }
        if (head) {
            v.headRevisionId = head.id;
            v.md5Checksum = md5(head.body);
            v.size = String(head.body.length);
        }
        return v;
    }

    private async handle(url: string, init: RequestInit): Promise<Response> {
        const u = new URL(url);
        const headers: Record<string, string> = {};
        for (const [k, v] of Object.entries((init.headers || {}) as Record<string, string>)) { headers[k.toLowerCase()] = String(v); }
        const body = init.body === undefined || init.body === null ? Buffer.alloc(0)
            : Buffer.isBuffer(init.body) ? init.body : Buffer.from(init.body as string);
        const req: FakeRequest = { method: String(init.method || 'GET').toUpperCase(), url, path: u.pathname, query: u.searchParams, headers, body };
        this.requests.push(req);
        if (u.hostname !== 'www.googleapis.com') { return json(404, { error: 'unknown host' }); }
        if (/permissions/i.test(u.pathname)) { return driveError(403, 'forbidden', 'permissions are not used by Fractal'); }
        if (this.onRequest) {
            const r = await this.onRequest(req, this);
            if (r) { return r; }
        }
        if (headers.authorization !== `Bearer ${this.token}`) { return driveError(401, 'authError', 'Invalid Credentials'); }
        const p = u.pathname;
        let m: RegExpExecArray | null;
        if (p === '/drive/v3/about') { return json(200, { user: { ...this.user } }); }
        if (p === '/drive/v3/files' && req.method === 'GET') { return this.list(u.searchParams); }
        if (p === '/drive/v3/files' && req.method === 'POST') { return this.createMeta(JSON.parse(body.toString('utf8') || '{}')); }
        if ((m = /^\/drive\/v3\/files\/([^/]+)\/revisions$/.exec(p))) { return this.revisions(decodeURIComponent(m[1]), u.searchParams); }
        if ((m = /^\/drive\/v3\/files\/([^/]+)\/revisions\/([^/]+)$/.exec(p))) {
            const f = this.files.get(decodeURIComponent(m[1]));
            const rev = f && f.revisions.find((r) => r.id === decodeURIComponent(m![2]));
            return rev ? new Response(rev.body, { status: 200 }) : driveError(404, 'notFound');
        }
        if ((m = /^\/drive\/v3\/files\/([^/]+)$/.exec(p))) {
            const f = this.files.get(decodeURIComponent(m[1]));
            if (!f) { return driveError(404, 'notFound', 'File not found'); }
            if (req.method === 'GET') {
                if (u.searchParams.get('alt') === 'media') {
                    const head = f.revisions[f.revisions.length - 1];
                    return head ? new Response(head.body, { status: 200 }) : driveError(403, 'fileNotDownloadable');
                }
                return json(200, this.view(f));
            }
            if (req.method === 'PATCH') {
                const meta = JSON.parse(body.toString('utf8') || '{}') as { trashed?: boolean; name?: string };
                if (typeof meta.trashed === 'boolean') { f.trashed = meta.trashed; }
                if (typeof meta.name === 'string') { f.name = meta.name; }
                f.version++;
                return json(200, this.view(f));
            }
        }
        if (p === '/upload/drive/v3/files' || /^\/upload\/drive\/v3\/files\/[^/]+$/.test(p)) {
            const fileId = p === '/upload/drive/v3/files' ? null : decodeURIComponent(p.slice('/upload/drive/v3/files/'.length));
            if (req.method === 'PUT') { return this.resumablePut(u.searchParams.get('upload_id') || '', req); }
            const type = u.searchParams.get('uploadType');
            if (fileId && !this.files.has(fileId)) { return driveError(404, 'notFound', 'File not found'); }
            if (type === 'multipart') {
                const { meta, media } = parseMultipart(body, headers['content-type'] || '');
                return fileId ? json(200, this.view(this.addRevision(fileId, media))) : json(200, this.view(this.createWithContent(meta, media)));
            }
            if (type === 'media') {
                if (!fileId) { return driveError(400, 'badRequest'); }
                return json(200, this.view(this.addRevision(fileId, body)));
            }
            if (type === 'resumable') {
                const sid = this.nextId('s');
                this.sessions.set(sid, { fileId, meta: JSON.parse(body.toString('utf8') || '{}'), total: Number(headers['x-upload-content-length'] || 0), got: [] });
                const loc = `https://www.googleapis.com${p}?uploadType=resumable&upload_id=${sid}`;
                return new Response(null, { status: 200, headers: { location: loc } });
            }
        }
        return driveError(400, 'badRequest', `fake drive: no route for ${req.method} ${p}`);
    }

    private list(q: URLSearchParams): Response {
        const pred = parseQ(q.get('q') || 'trashed = false', MY_DRIVE_ROOT);
        const all = Array.from(this.files.values()).filter((f) => f.id !== MY_DRIVE_ROOT && pred(f));
        const size = Math.min(Number(q.get('pageSize') || 100), this.maxPageSize);
        const start = Number(q.get('pageToken') || 0);
        const page = all.slice(start, start + size);
        const out: Record<string, unknown> = { files: page.map((f) => this.view(f)) };
        if (start + size < all.length) { out.nextPageToken = String(start + size); }
        return json(200, out);
    }

    private revisions(id: string, q: URLSearchParams): Response {
        const f = this.files.get(id);
        if (!f) { return driveError(404, 'notFound'); }
        const size = Math.min(Number(q.get('pageSize') || 200), this.maxPageSize);
        const start = Number(q.get('pageToken') || 0);
        const out: Record<string, unknown> = { revisions: f.revisions.slice(start, start + size).map((r) => ({ id: r.id })) };
        if (start + size < f.revisions.length) { out.nextPageToken = String(start + size); }
        return json(200, out);
    }

    private createMeta(meta: Record<string, unknown>): Response {
        const parents = Array.isArray(meta.parents) ? (meta.parents as string[]).map((p) => (p === 'root' ? MY_DRIVE_ROOT : p)) : [MY_DRIVE_ROOT];
        const now = this.time();
        const f: FakeFile = {
            id: this.nextId(meta.mimeType === FOLDER ? 'd' : 'f'), name: String(meta.name || 'Untitled'), mimeType: String(meta.mimeType || 'application/octet-stream'),
            parents, trashed: false, createdTime: now, modifiedTime: now, version: 1, revisions: [],
            appProperties: meta.appProperties as Record<string, string> | undefined,
        };
        this.files.set(f.id, f);
        return json(200, this.view(f));
    }

    private createWithContent(meta: Record<string, unknown>, media: Buffer): FakeFile {
        const parents = Array.isArray(meta.parents) ? (meta.parents as string[]).map((p) => (p === 'root' ? MY_DRIVE_ROOT : p)) : [MY_DRIVE_ROOT];
        const now = this.time();
        const f: FakeFile = {
            id: this.nextId('f'), name: String(meta.name || 'Untitled'), mimeType: String(meta.mimeType || 'application/octet-stream'),
            parents, trashed: false, createdTime: now, modifiedTime: now, version: 1,
            revisions: [{ id: this.nextId('r'), body: Buffer.from(media), modifiedTime: now }],
            appProperties: meta.appProperties as Record<string, string> | undefined,
        };
        this.files.set(f.id, f);
        return f;
    }

    private addRevision(id: string, media: Buffer): FakeFile {
        this.write(id, media);
        return this.mustGet(id);
    }

    private resumablePut(sid: string, req: FakeRequest): Response {
        const s = this.sessions.get(sid);
        if (!s) { return driveError(404, 'notFound', 'upload session'); }
        const range = /bytes (\d+)-(\d+)\/(\d+)/.exec(req.headers['content-range'] || '');
        if (range) {
            const have = s.got.reduce((n, b) => n + b.length, 0);
            if (Number(range[1]) !== have) { return driveError(400, 'badContentRange'); }
            const keep = this.resumableAccept ? Math.max(0, Math.min(req.body.length, this.resumableAccept(have, req.body.length))) : req.body.length;
            s.got.push(req.body.subarray(0, keep));
        }
        const have = s.got.reduce((n, b) => n + b.length, 0);
        // 受け取ったバイト（無ければ Range を付けない — Drive の決まり）
        if (have < s.total) { return new Response(null, { status: 308, headers: have > 0 ? { range: `bytes=0-${have - 1}` } : {} }); }
        this.sessions.delete(sid);
        const media = Buffer.concat(s.got);
        const f = s.fileId ? this.addRevision(s.fileId, media) : this.createWithContent(s.meta, media);
        return json(200, this.view(f));
    }
}
