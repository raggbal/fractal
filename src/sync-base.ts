/**
 * sync-base.ts — 同期の基準（前回の同期で手元と相手 — S3・Google Drive — が同じだったときの状態）の置き場
 *
 * spec 20261207-1238-s3-sync-merge D1 / ADR-0017。vscode 非依存（node の fs・crypto だけ）。spec 20261214-0000-gdrive-sync D5 / ADR-0020:
 * S3 と Drive で共通（前は s3-sync-base.ts — s3-sync-base.ts は同じものを出す入口として残る）。相手の場所は bucket・prefix の 2 つで表す
 * （sync-remote.ts の SyncBaseLocation — S3 = バケットと prefix のまま、ほかの相手は bucket を `<scheme>:` で始める）。
 *
 * 置き場: note の外の `~/.fractal/sync-base/<note のパス・バケット・prefix の sha256 の先頭 32 字>/`（note と相手の場所の組ごとに 1 つ —
 * 打ち間違えたパスで同期しても・2 つの prefix へ交互に同期しても、ほかの場所の基準を作り直さない）
 *   - base.json     = BaseManifest（version 1）
 *   - journal.jsonl = 1 ファイル終わるたびに足す 1 行 {"p": relPath, "e": BaseEntry | null}（途中で落ちても終わった分だけ基準が進む）
 *   - objects/<sha256> = md・.out・outline.note・.canvas の中身の写し（同じ中身は 1 つ。画像などはハッシュだけ）
 *   - lock          = 同期中（{pid, at, token, boot}）。同じ note・場所の同時の同期を止める（死んだ pid・このプロセスが持っていない
 *                     token の自分の pid・前の起動の lock・6 時間より古いものは無視）
 * 同期の終わり（失敗しても）に journal を base.json へまとめ、使わなくなった写しを消す。この同期で作った基準に何も記録せず
 * 最後まで終わらなかった（打ち間違えたパス — 一覧が取れなかった）なら、フォルダごと消す。
 *
 * 消すのはこの置き場の中だけ（removeUnderRoot — note のファイル・S3 は触らない）。
 */
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

export const SYNC_BASE_VERSION = 1;

/** 1 ファイルの基準 */
export interface BaseEntry {
    /** 前回の同期の相手の版の印（SyncRemote の RemoteEntry.revision — S3 = ETag を S3 が返した形のまま。欄の名前は前のまま） */
    etag: string;
    /** 中身の sha256（hex） */
    hash: string;
    /** バイト数 */
    size: number;
    /** 同期したあとの手元の mtime（ms）。大きさと mtime が同じなら中身を読み直さない */
    mtimeMs: number;
    /** 中身の写しを objects/<hash> に持つ（md・.out・outline.note・.canvas） */
    copy?: boolean;
    /**
     * 手元で消したので S3 の同期のゴミ箱へ写したが、S3 で消すことは断られた（権限が無い）— その写しの key。
     * 次の同期は写し直さずに消すことだけを試す（同期のたびにゴミ箱の写しが増えない）
     */
    trashedTo?: string;
    /**
     * spec 20261211-1506-s3-auto-sync D5（2026-12-11 のレビュー）: 消す前の確かめ（片側で全部消えた・outline.note が消えた）で「そのまま」に
     * した（自動同期はいつも「そのまま」）— 消すかどうかを決めるまで、次からの同期も消さずに確かめる（その回だけの判定にしない — 止めた同期が
     * ほかの変更を送ると、次の同期では「全部消えた」に当たらなくなる）。消す・戻すと答えた・両方にそろった・両方から消えたら外す
     */
    held?: boolean;
    /**
     * spec 20261214-0000-gdrive-sync D5（2026-12-14 のレビュー）: 書いたあとの確かめが終わらなかった書き込み（Drive — 条件付きの書き込みが無い相手。
     * since = 書く直前に確かめた版・mine = 書いた版・at = 書いた時刻 ms）。次の同期の初めに相手に確かめさせ（SyncRemote.checkWrite）、間に
     * ほかの端末の版が埋もれていれば混ぜ直す。確かめたら外す
     */
    unverified?: { since: string; mine: string; at: number };
}

export interface BaseManifest {
    version: number;
    /** note のフォルダ（path.resolve） */
    note: string;
    /** 相手の場所（SyncBaseLocation — S3 = バケットと prefix） */
    bucket: string;
    prefix: string;
    /** 一度最後まで同期した（前は基準に無いファイルを newer-wins で写す — 初めての同期が途中で落ちたとき） */
    established: boolean;
    updatedAt: string;
    files: Record<string, BaseEntry>;
}

/** 基準の置き場の root（mac / Linux は ~/.fractal/sync-base、Windows は %USERPROFILE%\.fractal\sync-base — 一覧ファイルと同じ ~/.fractal） */
export function defaultSyncBaseRoot(home: string = os.homedir()): string {
    return path.join(home, '.fractal', 'sync-base');
}

/** 基準のフォルダの名前（note のパス・バケット・prefix の sha256 の先頭 32 字 — note と S3 の場所の組ごと） */
export function noteBaseKey(notePath: string, bucket: string, prefix: string): string {
    return crypto.createHash('sha256').update([path.resolve(notePath), bucket, prefix].join('\u0000')).digest('hex').slice(0, 32);
}

export function noteBaseDir(root: string, notePath: string, bucket: string, prefix: string): string {
    return path.join(root, noteBaseKey(notePath, bucket, prefix));
}

/** 中身の sha256（hex） */
export function sha256Hex(buf: Buffer | string): string {
    return crypto.createHash('sha256').update(buf).digest('hex');
}

const MANIFEST = 'base.json';
const JOURNAL = 'journal.jsonl';
const OBJECTS = 'objects';
const LOCK = 'lock';
/** 基準は note の中身の写しを持つので、自分だけが読めるようにする（Windows では効かない — ホームのフォルダの権限のまま） */
const DIR_MODE = 0o700;
const FILE_MODE = 0o600;
/** これより古い lock は無視する（落ちた同期の lock が残っても次の同期を止め続けない） */
const LOCK_STALE_MS = 6 * 60 * 60 * 1000;

/** 同じ note がほかで同期中（lock がある） */
export class SyncBaseBusyError extends Error {
    constructor(public readonly note: string) {
        super(`Another sync of this note is running: ${note}`);
        this.name = 'SyncBaseBusyError';
    }
}

/** root の中のファイル・フォルダだけを消す（note のファイル・root の外は消さない。DOD-24: ユーザーの文書でない Fractal の写し） */
function removeUnderRoot(root: string, target: string): void {
    const rel = path.relative(path.resolve(root), path.resolve(target));
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
        throw new Error(`refusing to remove outside the sync base: ${target}`);
    }
    fs.rmSync(target, { recursive: true, force: true });
}

/** tmp に書いて rename（途中で落ちても元のファイルは壊れない） */
function writeAtomic(target: string, data: string | Buffer, root: string): void {
    const tmp = path.join(path.dirname(target), `.${path.basename(target)}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`);
    fs.writeFileSync(tmp, data, { flag: 'wx', mode: FILE_MODE });
    try {
        fs.renameSync(tmp, target);
    } catch (e) {
        try { removeUnderRoot(root, tmp); } catch { /* 作れなかった */ }
        throw e;
    }
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
    return !!v && typeof v === 'object' && !Array.isArray(v);
}

function validEntry(v: unknown): BaseEntry | null {
    if (!isPlainObject(v)) { return null; }
    if (typeof v.etag !== 'string' || typeof v.hash !== 'string' || !/^[0-9a-f]{64}$/.test(v.hash)) { return null; }
    const size = typeof v.size === 'number' && isFinite(v.size) && v.size >= 0 ? v.size : -1;
    const mtimeMs = typeof v.mtimeMs === 'number' && isFinite(v.mtimeMs) ? v.mtimeMs : -1;
    const e: BaseEntry = { etag: v.etag, hash: v.hash, size, mtimeMs };
    if (v.copy === true) { e.copy = true; }
    if (typeof v.trashedTo === 'string' && v.trashedTo) { e.trashedTo = v.trashedTo; }
    if (v.held === true) { e.held = true; }
    const u = v.unverified;
    if (isPlainObject(u) && typeof u.since === 'string' && u.since && typeof u.mine === 'string' && u.mine) {
        e.unverified = { since: u.since, mine: u.mine, at: typeof u.at === 'number' && isFinite(u.at) ? u.at : 0 };
    }
    return e;
}

type ReadManifest = { kind: 'none' } | { kind: 'ok'; manifest: BaseManifest } | { kind: 'unreadable' } | { kind: 'newer'; version: number };

function readManifest(dir: string): ReadManifest {
    let text: string;
    try {
        text = fs.readFileSync(path.join(dir, MANIFEST), 'utf8');
    } catch {
        return { kind: 'none' };
    }
    let raw: unknown;
    try { raw = JSON.parse(text); } catch { return { kind: 'unreadable' }; }
    if (!isPlainObject(raw) || typeof raw.version !== 'number') { return { kind: 'unreadable' }; }
    if (raw.version > SYNC_BASE_VERSION) { return { kind: 'newer', version: raw.version }; }
    if (raw.version !== SYNC_BASE_VERSION || typeof raw.note !== 'string' || typeof raw.bucket !== 'string'
        || typeof raw.prefix !== 'string' || !isPlainObject(raw.files)) {
        return { kind: 'unreadable' };
    }
    const files: Record<string, BaseEntry> = {};
    for (const [k, v] of Object.entries(raw.files)) {
        const e = validEntry(v);
        if (e) { files[k] = e; }
    }
    return {
        kind: 'ok',
        manifest: {
            version: SYNC_BASE_VERSION,
            note: raw.note,
            bucket: raw.bucket,
            prefix: raw.prefix,
            established: raw.established === true,
            updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : '',
            files,
        },
    };
}

/**
 * note・バケット・prefix の組の基準が、一度最後まで同期したもの（established）か。読むだけ（lock を取らない・書かない）。
 * spec 20261211-1506-s3-auto-sync（2026-12-11 のレビュー）: 自動同期は基準ができるまで走らない — 基準が無い同期は newer-wins で写すので、
 * 新しいコンピューターで作ったばかりの骨組み（outline.note・default.out — mtime が新しい）が S3 の中身を上書きする。最初の同期はボタンで
 */
export function isSyncBaseEstablished(root: string, notePath: string, bucket: string, prefix: string): boolean {
    const note = path.resolve(notePath);
    const read = readManifest(noteBaseDir(root, note, bucket, prefix));
    return read.kind === 'ok' && read.manifest.established
        && read.manifest.note === note && read.manifest.bucket === bucket && read.manifest.prefix === prefix;
}

/** このプロセスが取った lock の token（自分の pid の lock でも、ここに無い token は前のプロセスが残したもの） */
const OWN_LOCK_TOKENS = new Set<string>();

/** この OS の起動の時刻（分）。lock を書いたあとに再起動していれば、その pid は別のプロセス */
function bootMinute(): number {
    return Math.round((Date.now() - os.uptime() * 1000) / 60000);
}

function isPidAlive(pid: number): boolean {
    if (!Number.isInteger(pid) || pid <= 0) { return false; }
    try {
        process.kill(pid, 0);
        return true;
    } catch (e: unknown) {
        return (e as { code?: string })?.code === 'EPERM';
    }
}

/**
 * lock が生きているか（同期中か）。無い・古い・死んだ pid の lock は生きていない。自分の pid の lock は、このプロセスが持つ token の
 * ときだけ生きている（落ちた拡張機能のあとに同じ pid で起動した — コンテナ・devcontainer で起こりやすい）。前の起動のときの lock
 * （boot が 2 分以上違う）も生きていない。読めない lock は作った直後（1 分以内）だけ生きている
 */
function lockIsLive(dir: string, now: number): boolean {
    const lockPath = path.join(dir, LOCK);
    let text: string;
    let mtimeMs: number;
    try {
        mtimeMs = fs.statSync(lockPath).mtimeMs;
        text = fs.readFileSync(lockPath, 'utf8');
    } catch {
        return false;
    }
    let raw: unknown;
    try { raw = JSON.parse(text); } catch { raw = null; }
    if (!isPlainObject(raw) || typeof raw.pid !== 'number' || typeof raw.at !== 'number') {
        return now - mtimeMs < 60 * 1000;
    }
    if (now - raw.at > LOCK_STALE_MS) { return false; }
    if (raw.pid === process.pid) { return typeof raw.token === 'string' && OWN_LOCK_TOKENS.has(raw.token); }
    if (typeof raw.boot === 'number' && Math.abs(raw.boot - bootMinute()) > 2) { return false; }
    return isPidAlive(raw.pid);
}

/** dir の中のファイルの大きさの合計（symlink はたどらない） */
function dirSize(dir: string): { bytes: number; files: number } {
    let bytes = 0;
    let files = 0;
    const walk = (d: string): void => {
        let entries: fs.Dirent[];
        try { entries = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
        for (const ent of entries) {
            const p = path.join(d, ent.name);
            if (ent.isDirectory()) { walk(p); }
            else if (ent.isFile()) {
                try { bytes += fs.statSync(p).size; files++; } catch { /* 消えた */ }
            }
        }
    };
    walk(dir);
    return { bytes, files };
}

export interface OpenSyncBaseOptions {
    now?: () => Date;
}

/**
 * 1 回の同期の間だけ開く基準（lock を取り、base.json と journal を読む）。終わったら close()（失敗しても — finally で）
 *
 * - 無い・壊れている基準なら、空の基準（established = false）から始める（base.json を書き直し、journal を消す）。基準は note・バケット・
 *   prefix の組ごとなので、別の場所へ同期してもこの場所の基準は変わらない
 * - この版より新しい形（version が上）の基準は読まず書かない（disabled — 同期は基準なしで進め、記録しない）
 */
export class SyncBaseSession {
    readonly dir: string;
    /** 読んだ基準を使える（同じ bucket / prefix の基準があった） */
    readonly hadBase: boolean;
    private manifest: BaseManifest;
    private readonly disabled: boolean;
    private closed = false;
    private readonly now: () => Date;
    /** この同期で基準のフォルダを作った（何も記録せず最後まで終わらなければ close でフォルダごと消す） */
    private readonly createdHere: boolean;
    private recorded = false;

    private constructor(
        readonly root: string,
        readonly note: string,
        dir: string,
        manifest: BaseManifest,
        hadBase: boolean,
        disabled: boolean,
        now: () => Date,
        private readonly lockToken: string,
        createdHere = false,
    ) {
        this.dir = dir;
        this.manifest = manifest;
        this.hadBase = hadBase;
        this.disabled = disabled;
        this.now = now;
        this.createdHere = createdHere;
    }

    /**
     * 開く。同じ note の同期がほかで動いていれば SyncBaseBusyError。
     * @param notePath note のフォルダ
     */
    static open(root: string, notePath: string, bucket: string, prefix: string, opts: OpenSyncBaseOptions = {}): SyncBaseSession {
        const now = opts.now || (() => new Date());
        const note = path.resolve(notePath);
        const dir = noteBaseDir(root, note, bucket, prefix);
        const existed = fs.existsSync(dir);
        fs.mkdirSync(dir, { recursive: true, mode: DIR_MODE });
        const token = acquireLock(root, dir, note, now().getTime());
        try {
            const read = readManifest(dir);
            if (read.kind === 'newer') {
                const empty = freshManifest(note, bucket, prefix, now());
                return new SyncBaseSession(root, note, dir, empty, false, true, now, token);
            }
            if (read.kind === 'ok' && read.manifest.note === note && read.manifest.bucket === bucket && read.manifest.prefix === prefix) {
                const m = read.manifest;
                applyJournal(dir, m.files);
                return new SyncBaseSession(root, note, dir, m, true, false, now, token);
            }
            // 無い・壊れている → 空から（journal はその基準のものなので捨てる）
            const fresh = freshManifest(note, bucket, prefix, now());
            const journal = path.join(dir, JOURNAL);
            if (fs.existsSync(journal)) { removeUnderRoot(root, journal); }
            writeAtomic(path.join(dir, MANIFEST), serializeManifest(fresh), root);
            return new SyncBaseSession(root, note, dir, fresh, false, false, now, token, !existed || read.kind === 'none');
        } catch (e) {
            releaseLock(root, dir, token);
            throw e;
        }
    }

    /** 一度最後まで同期した基準か（前は、基準に無いファイルを newer-wins で写す） */
    get established(): boolean {
        return this.hadBase && this.manifest.established;
    }

    get(relPath: string): BaseEntry | undefined {
        return Object.prototype.hasOwnProperty.call(this.manifest.files, relPath) ? this.manifest.files[relPath] : undefined;
    }

    relPaths(): string[] {
        return Object.keys(this.manifest.files);
    }

    get size(): number {
        return Object.keys(this.manifest.files).length;
    }

    /** 基準の中身の写し（無い・壊れている — sha256 が合わない — なら null） */
    readCopy(entry: BaseEntry | undefined): Buffer | null {
        if (!entry || !entry.copy) { return null; }
        try {
            const buf = fs.readFileSync(path.join(this.dir, OBJECTS, entry.hash));
            return sha256Hex(buf) === entry.hash ? buf : null;
        } catch {
            return null;
        }
    }

    /**
     * 1 ファイルの同期が終わった: 基準を進める（entry = null は基準から外す — 両方から消えた）。
     * copyContent があれば中身の写しを objects/ に置いてから journal に書く（journal の行が指す写しは必ずある）
     */
    record(relPath: string, entry: BaseEntry | null, copyContent?: Buffer): void {
        if (this.closed) { throw new Error('sync base is closed'); }
        let e = entry;
        if (e && copyContent) {
            const obj = path.join(this.dir, OBJECTS, e.hash);
            // 写しがもうあっても壊れていれば（sha256 が合わない）書き直す
            if (!this.disabled && !this.objectIsIntact(obj, e.hash)) {
                fs.mkdirSync(path.dirname(obj), { recursive: true, mode: DIR_MODE });
                writeAtomic(obj, copyContent, this.root);
            }
            e = { ...e, copy: true };
        } else if (e) {
            e = { ...e };
            delete e.copy;
        }
        this.writeEntry(relPath, e);
    }

    /** 手元で消したものをゴミ箱へ写したが S3 で消せなかった — 写した先を覚える（中身の写しなどほかの欄はそのまま） */
    markTrashed(relPath: string, trashedTo: string): void {
        if (this.closed) { throw new Error('sync base is closed'); }
        const cur = this.get(relPath);
        if (!cur || cur.trashedTo === trashedTo) { return; }
        this.writeEntry(relPath, { ...cur, trashedTo });
    }

    /**
     * 消す前の確かめで「そのまま」にした（held = true）・決めた（false）を覚える（spec 20261211-1506-s3-auto-sync D5 — ほかの欄はそのまま。
     * 基準に無い名前・同じ値なら何もしない）
     */
    markHeld(relPath: string, held: boolean): void {
        if (this.closed) { throw new Error('sync base is closed'); }
        const cur = this.get(relPath);
        if (!cur || !!cur.held === held) { return; }
        const e: BaseEntry = { ...cur };
        if (held) { e.held = true; } else { delete e.held; }
        this.writeEntry(relPath, e);
    }

    /**
     * 書いたあとの確かめが終わらなかった（unverified = 確かめた版・書いた版・時刻）・確かめた（null）を覚える（BaseEntry.unverified — ほかの欄は
     * そのまま。基準に無い名前・同じ値なら何もしない）
     */
    markUnverified(relPath: string, unverified: { since: string; mine: string; at: number } | null): void {
        if (this.closed) { throw new Error('sync base is closed'); }
        const cur = this.get(relPath);
        if (!cur) { return; }
        const same = unverified ? !!cur.unverified && cur.unverified.since === unverified.since && cur.unverified.mine === unverified.mine
            : !cur.unverified;
        if (same) { return; }
        const e: BaseEntry = { ...cur };
        if (unverified) { e.unverified = { ...unverified }; } else { delete e.unverified; }
        this.writeEntry(relPath, e);
    }

    private writeEntry(relPath: string, e: BaseEntry | null): void {
        if (e) { this.manifest.files[relPath] = e; }
        else { delete this.manifest.files[relPath]; }
        this.recorded = true;
        if (this.disabled) { return; }
        fs.appendFileSync(path.join(this.dir, JOURNAL), JSON.stringify({ p: relPath, e }) + '\n', { encoding: 'utf8', mode: FILE_MODE });
    }

    private objectIsIntact(obj: string, hash: string): boolean {
        try {
            return sha256Hex(fs.readFileSync(obj)) === hash;
        } catch {
            return false;
        }
    }

    /** 最後まで同期した（次の同期から、基準に無いファイルは「両方で新しく作った」とみなす） */
    markEstablished(): void {
        this.manifest.established = true;
        this.recorded = true;
    }

    /** 基準を空にする（Remote Delete & Upload / Local Delete & Download の前 — その結果で作り直す） */
    reset(): void {
        if (this.closed) { throw new Error('sync base is closed'); }
        this.manifest = freshManifest(this.note, this.manifest.bucket, this.manifest.prefix, this.now());
        this.recorded = true;
        if (this.disabled) { return; }
        const journal = path.join(this.dir, JOURNAL);
        if (fs.existsSync(journal)) { removeUnderRoot(this.root, journal); }
        writeAtomic(path.join(this.dir, MANIFEST), serializeManifest(this.manifest), this.root);
    }

    /** journal を base.json にまとめ、使わなくなった写しを消し、lock を外す（何度呼んでもよい） */
    close(): void {
        if (this.closed) { return; }
        this.closed = true;
        if (!this.disabled && this.createdHere && !this.recorded) {
            // この同期で作った基準に何も無い（打ち間違えたバケット・prefix — 一覧が取れなかった）: 空の基準を残さない
            try {
                removeUnderRoot(this.root, this.dir);
                OWN_LOCK_TOKENS.delete(this.lockToken);
                return;
            } catch { /* 消せなければ下で lock だけ外す */ }
        }
        try {
            if (this.disabled) { return; }
            this.manifest.updatedAt = this.now().toISOString();
            writeAtomic(path.join(this.dir, MANIFEST), serializeManifest(this.manifest), this.root);
            const journal = path.join(this.dir, JOURNAL);
            if (fs.existsSync(journal)) { removeUnderRoot(this.root, journal); }
            this.collectGarbage();
        } finally {
            releaseLock(this.root, this.dir, this.lockToken);
        }
    }

    /** objects/ の中で、どの基準も写しとして指していないもの（と書きかけの tmp）を消す */
    private collectGarbage(): void {
        const objDir = path.join(this.dir, OBJECTS);
        let names: string[];
        try { names = fs.readdirSync(objDir); } catch { return; }
        const used = new Set<string>();
        for (const e of Object.values(this.manifest.files)) { if (e.copy) { used.add(e.hash); } }
        for (const name of names) {
            if (!used.has(name)) { removeUnderRoot(this.root, path.join(objDir, name)); }
        }
    }
}

function freshManifest(note: string, bucket: string, prefix: string, now: Date): BaseManifest {
    return { version: SYNC_BASE_VERSION, note, bucket, prefix, established: false, updatedAt: now.toISOString(), files: {} };
}

function serializeManifest(m: BaseManifest): string {
    const files: Record<string, BaseEntry> = {};
    for (const k of Object.keys(m.files).sort()) { files[k] = m.files[k]; }
    return JSON.stringify({ version: m.version, note: m.note, bucket: m.bucket, prefix: m.prefix, established: m.established, updatedAt: m.updatedAt, files }, null, 1) + '\n';
}

/** journal の行を順に当てる（最後の行が書きかけなら捨てる） */
function applyJournal(dir: string, files: Record<string, BaseEntry>): void {
    let text: string;
    try { text = fs.readFileSync(path.join(dir, JOURNAL), 'utf8'); } catch { return; }
    for (const line of text.split('\n')) {
        if (!line.trim()) { continue; }
        let rec: unknown;
        try { rec = JSON.parse(line); } catch { continue; }
        if (!isPlainObject(rec) || typeof rec.p !== 'string') { continue; }
        if (rec.e === null) { delete files[rec.p]; continue; }
        const e = validEntry(rec.e);
        if (e) { files[rec.p] = e; }
    }
}

/** lock を取る（返り値 = この lock の token）。ほかで同期中なら SyncBaseBusyError */
function acquireLock(root: string, dir: string, note: string, now: number): string {
    const lockPath = path.join(dir, LOCK);
    const token = crypto.randomBytes(12).toString('hex');
    const body = JSON.stringify({ pid: process.pid, at: now, token, boot: bootMinute() });
    for (let attempt = 0; attempt < 2; attempt++) {
        try {
            fs.writeFileSync(lockPath, body, { flag: 'wx', mode: FILE_MODE });
            OWN_LOCK_TOKENS.add(token);
            return token;
        } catch (e: unknown) {
            if ((e as { code?: string })?.code !== 'EEXIST') { throw e; }
            if (lockIsLive(dir, now)) { throw new SyncBaseBusyError(note); }
            removeUnderRoot(root, lockPath);   // 落ちた同期の lock
        }
    }
    throw new SyncBaseBusyError(note);
}

/** 自分の lock（token が同じ）だけを外す */
function releaseLock(root: string, dir: string, token: string): void {
    OWN_LOCK_TOKENS.delete(token);
    try {
        const lockPath = path.join(dir, LOCK);
        const raw = JSON.parse(fs.readFileSync(lockPath, 'utf8'));
        if (isPlainObject(raw) && raw.pid === process.pid && raw.token === token) { removeUnderRoot(root, lockPath); }
    } catch { /* もう無い */ }
}

// ────────────────────────────────────────────────
// 一覧・掃除（コマンド「同期の基準を掃除」・同期の終わりの自動の掃除 — AC-4）
// ────────────────────────────────────────────────

export interface SyncBaseInfo {
    /** フォルダの名前（noteBaseKey） */
    key: string;
    dir: string;
    /** note のフォルダ（読めなければ null） */
    note: string | null;
    /** note のフォルダがある（外付けのディスク・NAS を外していると false — 自動では消さない） */
    noteExists: boolean;
    bucket: string;
    prefix: string;
    updatedAt: string;
    /** 基準を持つファイルの数 */
    fileCount: number;
    /** 置き場の大きさ（写し・journal を含む） */
    sizeBytes: number;
    /** 同期中（消さない） */
    locked: boolean;
    /** この版が読めない形（新しい版が書いた — 消さない） */
    newer: boolean;
}

/** 基準の頭（base.json と lock だけ — 大きさ・journal は読まない。自動の掃除が同期のたびに写しを全部 stat しないように） */
interface SyncBaseHead {
    key: string;
    dir: string;
    read: ReadManifest;
    locked: boolean;
}

function listSyncBaseHeads(root: string, now: Date): SyncBaseHead[] {
    let names: fs.Dirent[];
    try { names = fs.readdirSync(root, { withFileTypes: true }); } catch { return []; }
    const out: SyncBaseHead[] = [];
    for (const ent of names) {
        if (!ent.isDirectory() || !/^[0-9a-f]{32}$/.test(ent.name)) { continue; }
        const dir = path.join(root, ent.name);
        out.push({ key: ent.name, dir, read: readManifest(dir), locked: lockIsLive(dir, now.getTime()) });
    }
    return out;
}

/** root の中の基準を並べる（新しい順。大きさ・ファイルの数も数える — コマンド「同期の基準を掃除」の一覧） */
export function listSyncBases(root: string, now: Date = new Date()): SyncBaseInfo[] {
    const out: SyncBaseInfo[] = [];
    for (const h of listSyncBaseHeads(root, now)) {
        const size = dirSize(h.dir);
        const m = h.read.kind === 'ok' ? h.read.manifest : null;
        let fileCount = 0;
        if (m) {
            const files = { ...m.files };
            applyJournal(h.dir, files);
            fileCount = Object.keys(files).length;
        }
        out.push({
            key: h.key,
            dir: h.dir,
            note: m ? m.note : null,
            noteExists: !!m && fs.existsSync(m.note),
            bucket: m ? m.bucket : '',
            prefix: m ? m.prefix : '',
            updatedAt: m ? m.updatedAt : '',
            fileCount,
            sizeBytes: size.bytes,
            locked: h.locked,
            newer: h.read.kind === 'newer',
        });
    }
    out.sort((a, b) => (b.updatedAt || '').localeCompare(a.updatedAt || ''));
    return out;
}

/** 基準を 1 つ消す（同期中・この版が読めない形なら消さずに false） */
export function deleteSyncBase(root: string, key: string, now: Date = new Date()): boolean {
    if (!/^[0-9a-f]{32}$/.test(key)) { return false; }
    const dir = path.join(root, key);
    if (!fs.existsSync(dir)) { return false; }
    if (lockIsLive(dir, now.getTime())) { return false; }
    if (readManifest(dir).kind === 'newer') { return false; }
    removeUnderRoot(root, dir);
    return true;
}

export interface PruneOptions {
    /** 登録した全 note（すべての一覧 — getAllFolders）。空・省略なら「登録から外した」では消さない */
    registeredNotes?: string[];
    /**
     * すべての一覧ファイルを error なく読めた（getRegistryStates に error が無い）。false・省略なら「登録から外した」では消さない
     * （読めなかった一覧の note は getAllFolders に出てこない）
     */
    registryComplete?: boolean;
    /**
     * note に保存した同期先（はっきり空にした = ''、分からない = null — S3 = s3-sync-base の readNoteS3BucketPath）。'' の note の基準は
     * 消す（reason 's3-unset' — 名前は前のまま）。省略なら同期先では消さない（S3 の入口 s3-sync-base の pruneSyncBases は省略すると
     * readNoteS3BucketPath — 前と同じ）
     */
    readBucketPath?: (notePath: string) => string | null;
    /** これは消さない（いま同期している note — その note のどの場所の基準も） */
    keepNotes?: string[];
    now?: Date;
}

export interface PrunedBase {
    key: string;
    note: string | null;
    sizeBytes: number;
    reason: 'unregistered' | 's3-unset' | 'unreadable';
}

/**
 * 使われなくなった基準を消す（spec D1: 登録から外した note・S3 の設定を外した note の基準は自動で消す）。
 * 消すのは、はっきり分かるときだけ: 登録した note に無い（すべての一覧を読めたとき）/ outline.note に保存した同期先（S3 = s3BucketPath —
 * readBucketPath）をはっきり空にした /
 * base.json が壊れて読めない。
 * 消さない: 同期中・この版が読めない形・note のフォルダが見つからない（外付けのディスクを外しただけかもしれない — コマンドで見て消す）・
 * outline.note が読めない・s3BucketPath のキーが無い（保存せずに入力欄のパスで同期した）・保存したパスと違う場所の基準（同じ理由）。
 * 大きさは消すものだけ数える（同期のたびに全部の写しを stat しない）
 */
export function pruneSyncBases(root: string, opts: PruneOptions = {}): PrunedBase[] {
    const now = opts.now || new Date();
    const registered = new Set((opts.registeredNotes || []).map((p) => path.resolve(p)));
    const keep = new Set((opts.keepNotes || []).map((p) => path.resolve(p)));
    const readBucketPath = opts.readBucketPath || ((): string | null => null);
    const canJudgeRegistration = opts.registryComplete === true && registered.size > 0;
    const removed: PrunedBase[] = [];
    for (const h of listSyncBaseHeads(root, now)) {
        if (h.locked || h.read.kind === 'newer') { continue; }
        const note = h.read.kind === 'ok' ? h.read.manifest.note : null;
        if (note && keep.has(note)) { continue; }
        let reason: PrunedBase['reason'] | null = null;
        if (!note) {
            // base.json が無い・壊れている。作ったばかり（ほかのウィンドウが開いている途中 — lock を書く前）は残す
            let young = false;
            try { young = now.getTime() - fs.statSync(h.dir).mtimeMs < 10 * 60 * 1000; } catch { /* もう無い */ }
            if (young && h.read.kind === 'none') { continue; }
            reason = 'unreadable';
        }
        else if (canJudgeRegistration && !registered.has(note)) { reason = 'unregistered'; }
        else if (fs.existsSync(note) && readBucketPath(note) === '') { reason = 's3-unset'; }
        if (!reason) { continue; }
        const sizeBytes = dirSize(h.dir).bytes;
        if (deleteSyncBase(root, h.key, now)) { removed.push({ key: h.key, note, sizeBytes, reason }); }
    }
    return removed;
}
