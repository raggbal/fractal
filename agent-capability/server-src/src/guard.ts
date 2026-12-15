/**
 * guard.ts — MCP の書き込みの安全装置（spec 20261027-1700-mcp-full-ops D3 / D4 / D6）
 *
 * - ToolError: 機械可読な code（CONFLICT / AMBIGUOUS / NOT_FOUND / OUTSIDE_NOTES / INVALID / TRASH_UNAVAILABLE、キャンバスの READ_ONLY）付きの失敗
 * - contentHash: get / resolve が返し、書き込み系が expectedHash で受ける楽観ロックの値
 * - 書き込みは tmp + rename（withAtomicWrites で正典 src/shared の fs.writeFileSync も同じにする）。symlink は先の実体へ書く（symlink を
 *   ふつうのファイルに置き換えない — 画面の保存と同じ。2026-12-15 レビュー 10）。'wx'（あれば失敗）の書き込みは、置き換えずに新しく作る
 *   ときだけ書く（同じ名前を取られていたら上書きしない — レビュー 2）
 * - 書いたものは WriteJournal に記録し、失敗したら戻す（前からあったファイルは書く前の中身へ・この操作が作ったファイル / フォルダは消す・
 *   動かしたものは元の所へ。記録に無いもの — 同じ時に画面・同期が作った・変えたファイル — には触らない。レビュー 1 / 2）
 * - 書き込み先は Notes フォルダ（outline.note のあるフォルダ）の中だけ。spec 20261216-0102-mcp-remaining-parity D3 で 2 つ足した:
 *   リンクしたフォルダ（note の台帳に登録した folderLink の先）の中（requireLinkedFolderRoot・resolveInLinkedFolder — 画面のフォルダビューに
 *   出るものだけ: `..`・symlink・隠し（「隠しファイルを表示」でないとき）は断る）と、~/.fractal の直下の一覧 `<名前>.fractal`
 *   （requireFractalListFile）。それ以外は今どおり断る（OUTSIDE_NOTES）
 * - 書き込みは 1 本ずつ（mutex）
 * - 秘密の置き場（鍵・クラウドの認証・.env）のファイルは note に写さない（fractal_attach・fractal_add の取り込み・fractal_canvas の place の
 *   共通 — secretPathReason。レビュー 11）
 */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as crypto from 'node:crypto';
import { createRequire, syncBuiltinESMExports } from 'node:module';
// spec 20261216-0102-mcp-remaining-parity D3: 足した書ける場所の確かめは画面と同じ正典で（一覧の置き場・フォルダビューに出るもの・実体が中か）
import { defaultRegistryPath, REGISTRY_EXT } from '../../../src/shared/notes-registry';
import { readFolderEntriesAt } from '../../../src/shared/folder-view-entries';
import { safeResolveUnderFolderRoot } from '../../../src/shared/path-safety';
import { folderLinkPlacementProblem } from '../../../src/shared/linkedfd-boundary';

// READ_ONLY = この版より新しい version のキャンバス（Fractal も読み取り専用で開く）
export type ErrorCode = 'CONFLICT' | 'AMBIGUOUS' | 'NOT_FOUND' | 'OUTSIDE_NOTES' | 'INVALID' | 'TRASH_UNAVAILABLE' | 'FAILED' | 'READ_ONLY';

export class ToolError extends Error {
    constructor(public code: ErrorCode, message: string, public details: Record<string, unknown> = {}) {
        super(message);
    }
}

// ─── hash ───────────────────────────────────────────

/** ファイルの内容の hash（sha256 の先頭 16 桁）。無いファイルは null */
export function hashOfFile(absPath: string): string | null {
    try {
        return hashOfBuffer(fs.readFileSync(absPath));
    } catch {
        return null;
    }
}

export function hashOfBuffer(buf: Buffer | string): string {
    return crypto.createHash('sha256').update(buf).digest('hex').slice(0, 16);
}

/**
 * expectedHash があれば今の内容と比べ、違えば書かずに CONFLICT。
 * 無ければ「ロック無し」として通す（返り値の lock に出す）。
 */
export function checkExpectedHash(absPath: string, expectedHash: string | undefined, label = 'expectedHash'): 'checked' | 'none' {
    if (expectedHash === undefined || expectedHash === null || expectedHash === '') { return 'none'; }
    const current = hashOfFile(absPath);
    if (current !== expectedHash) {
        throw new ToolError('CONFLICT',
            `${path.basename(absPath)} は読んだあとに変わっています（${label}=${expectedHash} / 今=${current ?? '(ファイル無し)'}）。書き込んでいません。fractal_get で読み直してから、新しい contentHash を付けてやり直してください。`,
            { absPath, expectedHash, currentHash: current });
    }
    return 'checked';
}

export function lockNote(lock: 'checked' | 'none'): Record<string, unknown> {
    return lock === 'checked'
        ? { lock: 'expectedHash' }
        : { lock: 'none', lockWarning: 'expectedHash 無しで書きました（ロック無し）。読んでから書くまでに Fractal 側で変わっていても検出できません。次からは fractal_get / fractal_resolve の contentHash を expectedHash に付けてください。' };
}

// ─── atomic write・書き込みの記録 ─────────────────────

const fsCjs = createRequire(import.meta.url)('fs') as typeof fs;
/** 差し替える前の fs の関数（記録・戻す・tmp + rename の中身はこれで — 記録に二重に載せない） */
const orig = {
    writeFileSync: fsCjs.writeFileSync,
    renameSync: fsCjs.renameSync,
    copyFileSync: fsCjs.copyFileSync,
    mkdirSync: fsCjs.mkdirSync,
    unlinkSync: fsCjs.unlinkSync,
    rmSync: fsCjs.rmSync,
    linkSync: fsCjs.linkSync,
    rmdirSync: fsCjs.rmdirSync,
};

let tmpSeq = 0;
function tmpPathFor(absPath: string): string {
    return path.join(path.dirname(absPath), `.${path.basename(absPath)}.fractal-tmp-${process.pid}-${Date.now().toString(36)}-${(tmpSeq++).toString(36)}`);
}

/** withAtomicWrites の間の書いてよい所（runWrite の Notes フォルダ — symlink の先がこの外なら書かない）。null = 見ない */
let activeRoots: string[] | null = null;

/**
 * 書く先（2026-12-15 レビュー 10）: symlink なら先の実体（画面の保存の fs.writeFileSync と同じく symlink の先へ書く — tmp + rename で symlink を
 * ふつうのファイルに置き換えない。先が無い symlink はその指す所）。ほかはそのまま。withAtomicWrites の間は、先が Notes フォルダ（roots）の外の
 * symlink には書かない（OUTSIDE_NOTES — 台帳・.out・md が外のファイルを指していても、MCP は Notes フォルダの外へ書かない）
 */
export function writeTarget(p: string): string {
    const abs = path.resolve(p);
    let lst: fs.Stats;
    try { lst = fs.lstatSync(abs); } catch { return abs; }
    if (!lst.isSymbolicLink()) { return abs; }
    let target: string;
    try { target = fs.realpathSync(abs); } catch {
        try { target = path.resolve(path.dirname(abs), fs.readlinkSync(abs)); } catch { return abs; }
    }
    if (activeRoots && !activeRoots.some((r) => isInside(r, target))) {
        throw new ToolError('OUTSIDE_NOTES',
            `${abs} は Notes フォルダの外（${target}）を指す symlink なので書きません（symlink の先へ書くのは Notes フォルダの中を指すときだけ）`,
            { absPath: abs, target });
    }
    return target;
}

/** p のふつうのファイルの今の中身（無い・ふつうのファイルでないは null） */
function contentOf(p: string): Buffer | null {
    try { return fs.lstatSync(p).isFile() ? fs.readFileSync(p) : null; } catch { return null; }
}

/** target へ tmp に書いてから rename（同じ dir なので原子的に置き換わる。途中で落ちても元ファイルは壊れない） */
function tmpRename(target: string, data: any, options?: any): void {
    const tmp = tmpPathFor(target);
    try {
        orig.writeFileSync(tmp, data, options);
        orig.renameSync(tmp, target);
    } catch (e) {
        try { orig.unlinkSync(tmp); } catch { /* 無い */ }
        throw e;
    }
}

/**
 * 'wx'（あれば失敗）の書き込み（2026-12-15 レビュー 2）: 中身を tmp に書き、target が無いときだけ hard link で作る（あれば EEXIST — 同じ名前を
 * 取られていたら置き換えない。作るのは中身を書き終えたファイル — 途中の中身を見せない）。hard link を作れない所（FAT・一部のネットワークの
 * ドライブ）はそのまま 'wx' で書く（あれば EEXIST）
 */
function exclusiveWrite(target: string, data: any, options?: any): void {
    const tmp = tmpPathFor(target);
    try {
        orig.writeFileSync(tmp, data, options);
        try {
            orig.linkSync(tmp, target);
        } catch (e) {
            if ((e as NodeJS.ErrnoException).code === 'EEXIST') { throw e; }
            orig.writeFileSync(target, data, options);
        }
    } finally {
        try { orig.unlinkSync(tmp); } catch { /* 無い */ }
    }
}

/**
 * パスの今の印（無ければ null）: ファイルは inode・大きさ・更新時刻（同じなら、書いた後に誰も書いていない）、フォルダは inode だけ（中に足す・
 * 消すと更新時刻が変わる — 同じ操作が中に書いたぶんで「ほかが変えた」としない）
 */
type Mark = { ino: number; dir: boolean; size: number; mtimeMs: number } | null;
function markOf(p: string): Mark {
    try {
        const s = fs.lstatSync(p);
        return { ino: s.ino, dir: s.isDirectory(), size: s.size, mtimeMs: s.mtimeMs };
    } catch { return null; }
}
function sameMark(a: Mark, b: Mark): boolean {
    if (!a || !b) { return a === b; }
    return a.ino === b.ino && a.dir === b.dir && (a.dir || (a.size === b.size && a.mtimeMs === b.mtimeMs));
}

type JournalStep =
    | { k: 'write'; p: string; prev: Buffer | null; after: Mark }  // prev = 書く前の中身（null = 無かった — この操作が作った）・after = 書いた後の印
    | { k: 'rename'; from: string; to: string; toPrev: Buffer | null; after: Mark }
    | { k: 'mkdir'; p: string }                                    // この操作が作ったフォルダ
    | { k: 'remove'; p: string; prev: Buffer };                   // 消したふつうのファイルとその中身

/**
 * 1 回の書き込み（runWrite）の記録（2026-12-15 レビュー 1 / 2）: 書いた・動かした・作った・消したものを順に覚え、失敗したら逆の順に戻す —
 * 前からあったファイルは書く前の中身へ・この操作が作ったファイル / フォルダは消す・動かしたものは元の所へ・消したものは書き直す。戻すのは
 * この記録にあるもので、この操作が書いたままのものだけ（同じ時にほかの所 — 画面の保存・貼った画像・同期 — が作った・変えたファイルには
 * 触らない。書いた後にほかが書き換えた・消した・同じ名前で作ったものも、そのままにして rollback() の返り値で知らせる）。OS のゴミ箱へ
 * 移したものは戻せない（ゴミ箱に残る）
 */
export class WriteJournal {
    private readonly steps: JournalStep[] = [];
    /** p に書いた直後に呼ぶ（prev = 書く前の中身・無かったら null） */
    wrote(p: string, prev: Buffer | null): void { this.steps.push({ k: 'write', p, prev, after: markOf(p) }); }
    /** from を to へ動かした直後に呼ぶ（toPrev = 動かす前に to にあったふつうのファイルの中身） */
    renamed(from: string, to: string, toPrev: Buffer | null): void { this.steps.push({ k: 'rename', from, to, toPrev, after: markOf(to) }); }
    madeDir(p: string): void { this.steps.push({ k: 'mkdir', p }); }
    removed(p: string, prev: Buffer): void { this.steps.push({ k: 'remove', p, prev }); }
    /** 逆の順に戻す。戻さなかった・戻せなかったものの説明（パスとわけ）を返す */
    rollback(): string[] {
        const failed: string[] = [];
        // 戻しの間にこちらがしたことの後の印（同じパスのもっと前の記録は、これと比べる）・ほかが変えていたパス（もっと前の記録も戻さない）
        const now = new Map<string, Mark>();
        const foreign = new Set<string>();
        const expected = (p: string, after: Mark): Mark => (now.has(p) ? now.get(p) as Mark : after);
        const leave = (p: string, why: string) => { foreign.add(p); failed.push(`${p}: ${why}`); };
        for (let i = this.steps.length - 1; i >= 0; i--) {
            const s = this.steps[i];
            const p = s.k === 'rename' ? s.to : s.p;
            if (foreign.has(p)) { continue; }
            try {
                if (s.k === 'write') {
                    const cur = markOf(s.p);
                    if (s.prev === null && cur === null) { now.set(s.p, null); continue; }   // 作ったものがもう無い — 戻す物は無い
                    if (!sameMark(cur, expected(s.p, s.after))) { leave(s.p, '書いた後にほかで変わった・消えたので戻しません'); continue; }
                    if (s.prev === null) { orig.unlinkSync(s.p); } else { tmpRename(s.p, s.prev); }
                    now.set(s.p, markOf(s.p));
                } else if (s.k === 'rename') {
                    if (!sameMark(markOf(s.to), expected(s.to, s.after))) { leave(s.to, '動かした後にほかで変わった・消えたので戻しません'); continue; }
                    if (markOf(s.from) !== null) { leave(s.to, `元の所（${s.from}）にもう別のものがあるので戻しません`); continue; }
                    orig.renameSync(s.to, s.from);
                    now.set(s.from, markOf(s.from));
                    if (s.toPrev !== null) { tmpRename(s.to, s.toPrev); }
                    now.set(s.to, markOf(s.to));
                } else if (s.k === 'mkdir') {
                    if (markOf(s.p)?.dir && fs.readdirSync(s.p).length === 0) { orig.rmdirSync(s.p); }   // 中に何か（ほかのもの）があれば残す
                } else {
                    const cur = markOf(s.p);
                    if (cur !== null && !sameMark(cur, expected(s.p, null))) { leave(s.p, '消した後に同じ名前でほかが作ったので戻しません'); continue; }
                    tmpRename(s.p, s.prev);
                    now.set(s.p, markOf(s.p));
                }
            } catch (e) {
                leave(p, String((e as Error)?.message || e));
            }
        }
        this.steps.length = 0;
        return failed;
    }
}

/** withAtomicWrites の間の記録（atomicWriteFile も載せる） */
let activeJournal: WriteJournal | null = null;

/**
 * tmp に書いてから rename（同じ dir なので原子的に置き換わる。途中で落ちても元ファイルは壊れない）。symlink は先の実体へ書く（writeTarget）。
 * withAtomicWrites の間は記録に載せる（失敗したら書く前の中身へ戻す）
 */
export function atomicWriteFile(absPath: string, data: string | Uint8Array, encoding: BufferEncoding = 'utf8'): void {
    const target = writeTarget(absPath);
    const prev = activeJournal ? contentOf(target) : null;
    tmpRename(target, data, typeof data === 'string' ? encoding : undefined);
    if (activeJournal) { activeJournal.wrote(target, prev); }
}

/**
 * fn の間だけ、プロセス内の fs の書き込み（writeFileSync・renameSync・copyFileSync・mkdirSync・unlinkSync・rmSync）を差し替える:
 * writeFileSync は「tmp に書いてから rename」（正典 src/shared の NotesFileManager / notes-ops-core は fs.writeFileSync で直接書いているので、
 * MCP から呼ぶときもここを通せば同じ原子性になる — 正典の関数は変えない = 拡張機能の挙動は不変）・symlink は先の実体へ・'wx' は置き換えずに
 * 新しく作るときだけ・'a' はそのまま足す。どれも journal に記録する（runWrite が失敗したら戻す）。文字列パスへの書き込みだけを対象にする
 * （fd 等はそのまま）
 */
export async function withAtomicWrites<T>(fn: () => Promise<T> | T, journal: WriteJournal = new WriteJournal(), roots?: string[]): Promise<T> {
    const j = journal;
    const flagOf = (options: any): string => (options && typeof options === 'object' && typeof options.flag === 'string' ? options.flag : 'w');
    const writeFileSync = function (file: fs.PathOrFileDescriptor, data: any, options?: any): void {
        if (typeof file !== 'string') { return orig.writeFileSync(file, data, options); }
        const flag = flagOf(options);
        if (flag.includes('x')) {
            const target = path.resolve(file);   // あるもの（symlink も）は EEXIST — 先をたどらない
            exclusiveWrite(target, data, options);
            j.wrote(target, null);
            return;
        }
        const target = writeTarget(file);
        const prev = contentOf(target);
        if (flag.includes('a')) { orig.writeFileSync(target, data, options); } else { tmpRename(target, data, options); }
        j.wrote(target, prev);
    } as typeof fs.writeFileSync;
    const renameSync = function (from: fs.PathLike, to: fs.PathLike): void {
        if (typeof from !== 'string' || typeof to !== 'string') { return orig.renameSync(from, to); }
        const a = path.resolve(from), b = path.resolve(to);
        const toPrev = contentOf(b);
        orig.renameSync(a, b);
        j.renamed(a, b, toPrev);
    } as typeof fs.renameSync;
    const copyFileSync = function (src: fs.PathLike, dest: fs.PathLike, mode?: number): void {
        if (typeof dest !== 'string') { return orig.copyFileSync(src, dest, mode); }
        const excl = typeof mode === 'number' && (mode & fs.constants.COPYFILE_EXCL) !== 0;
        const target = excl ? path.resolve(dest) : writeTarget(dest);   // あれば失敗（EXCL）は symlink もそのまま EEXIST
        const prev = excl ? null : contentOf(target);
        orig.copyFileSync(src, target, mode);
        j.wrote(target, prev);
    } as typeof fs.copyFileSync;
    const mkdirSync = function (p: fs.PathLike, options?: any): string | undefined {
        if (typeof p !== 'string') { return orig.mkdirSync(p, options); }
        const missing: string[] = [];
        for (let d = path.resolve(p); !fs.existsSync(d); d = path.dirname(d)) {
            missing.push(d);
            if (path.dirname(d) === d) { break; }
        }
        const r = orig.mkdirSync(p, options);
        for (const d of missing.reverse()) { if (fs.existsSync(d)) { j.madeDir(d); } }
        return r;
    } as typeof fs.mkdirSync;
    const unlinkSync = function (p: fs.PathLike): void {
        if (typeof p !== 'string') { return orig.unlinkSync(p); }
        const a = path.resolve(p), prev = contentOf(a);
        orig.unlinkSync(p);
        if (prev) { j.removed(a, prev); }
    } as typeof fs.unlinkSync;
    const rmSync = function (p: fs.PathLike, options?: fs.RmOptions): void {
        if (typeof p !== 'string') { return orig.rmSync(p, options); }
        const a = path.resolve(p), prev = contentOf(a);   // フォルダは記録しない（中身ごとは戻さない）
        orig.rmSync(p, options);
        if (prev && !fs.existsSync(a)) { j.removed(a, prev); }
    } as typeof fs.rmSync;
    // spec 20261216-0102-mcp-remaining-parity: hard link で新しく作るファイル（正典 notes-registry の createRegistryFile — tmp に書いて link）も
    // 作ったものとして記録する（失敗したら消す。前は記録に無く、作った一覧が戻しで残った）
    const linkSync = function (existingPath: fs.PathLike, newPath: fs.PathLike): void {
        if (typeof existingPath !== 'string' || typeof newPath !== 'string') { return orig.linkSync(existingPath, newPath); }
        orig.linkSync(existingPath, newPath);
        j.wrote(path.resolve(newPath), null);
    } as typeof fs.linkSync;
    const put = (o: Partial<Record<keyof typeof orig, unknown>>) => {
        Object.assign(fsCjs, o);
        syncBuiltinESMExports();
    };
    put({ writeFileSync, renameSync, copyFileSync, mkdirSync, unlinkSync, rmSync, linkSync });
    const prevJournal = activeJournal, prevRoots = activeRoots;
    activeJournal = j;
    activeRoots = roots ? roots.map((r) => path.resolve(r)) : null;
    try {
        return await fn();
    } finally {
        activeJournal = prevJournal;
        activeRoots = prevRoots;
        put({ writeFileSync: orig.writeFileSync, renameSync: orig.renameSync, copyFileSync: orig.copyFileSync, mkdirSync: orig.mkdirSync, unlinkSync: orig.unlinkSync, rmSync: orig.rmSync, linkSync: orig.linkSync });
    }
}

// ─── 秘密の置き場（2026-12-15 レビュー 11）───────────

/** ホームの下の秘密の置き場のフォルダ（鍵・クラウドの認証・パスワードの保管） */
const SECRET_HOME_DIRS = ['.ssh', '.aws', '.gnupg', '.config/gcloud', '.kube', 'Library/Keychains', '.azure', '.docker', '.password-store', '.config/gh'];
/** ホームの直下の認証のファイル */
const SECRET_HOME_FILES = ['.netrc', '.git-credentials', '.npmrc', '.pypirc', '.pgpass', '.vault-token'];
/** どこにあっても秘密のファイルの名前（.env・.env.local など・direnv の .envrc・SSH の鍵の既定の名前） */
const SECRET_NAME_RE = /^(?:\.env(?:\..*)?|\.envrc|id_(?:rsa|dsa|ecdsa|ed25519)(?:_sk)?)$/i;

/** 名前の比べ方（macOS・Windows は大文字小文字を区別しない） */
function foldSecret(p: string): string {
    return process.platform === 'darwin' || process.platform === 'win32' ? p.normalize('NFC').toLowerCase() : p;
}

/**
 * abs（note に写すファイル — fractal_attach の images / files・fractal_add の md の取り込み・fractal_canvas の place）が秘密の置き場のものなら、
 * そのわけ（`~/.ssh` / `.env` など）。パスそのものと symlink の先の両方を見る（avatar.png → ~/.ssh/id_rsa も）。違えば null。AI への
 * 頼みに紛れた指示（prompt injection）で秘密のファイルを note に写させ、ノートの同期・共有に乗せないため
 */
export function secretPathReason(abs: string): string | null {
    const cands = new Set<string>([path.resolve(abs)]);
    try { cands.add(fs.realpathSync(abs)); } catch { /* 無い */ }
    const homes = new Set<string>([path.resolve(os.homedir())]);
    try { homes.add(fs.realpathSync(os.homedir())); } catch { /* 無い */ }
    for (const c of cands) {
        const base = path.basename(c);
        if (SECRET_NAME_RE.test(base)) { return base.toLowerCase().startsWith('id_') ? 'SSH の鍵（id_*）' : base; }
        for (const h of homes) {
            const rel = path.relative(foldSecret(h), foldSecret(c)).split(path.sep).join('/');
            if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) { continue; }
            const dir = SECRET_HOME_DIRS.find((d) => rel === foldSecret(d) || rel.startsWith(`${foldSecret(d)}/`));
            if (dir) { return `~/${dir}`; }
            const file = SECRET_HOME_FILES.find((f) => rel === foldSecret(f));
            if (file) { return `~/${file}`; }
        }
    }
    return null;
}

/** secretPathReason に当たれば INVALID（わけ付き — 書く前に断る） */
export function assertNotSecretPath(abs: string, what: string): void {
    const reason = secretPathReason(abs);
    if (!reason) { return; }
    throw new ToolError('INVALID',
        `${what}（${abs}）は秘密の置き場（${reason} — 鍵・クラウドの認証・.env など）のファイルなので note に写しません。写すと note の同期・共有に乗ります。本当に入れるなら、ユーザーが Fractal の画面から自分で添付してください`,
        { path: abs, reason: 'secret-path', secret: reason });
}

// ─── 書き込みの直列化 ────────────────────────────────

let chain: Promise<unknown> = Promise.resolve();
/** 書き込み系の tool は 1 本ずつ実行する（同じファイルへの並行書き込みと fs 差し替えの重なりを防ぐ） */
export function serialized<T>(fn: () => Promise<T>): Promise<T> {
    const run = chain.then(fn, fn);
    chain = run.catch(() => undefined);
    return run;
}

// ─── Notes フォルダの境界 ────────────────────────────

/** p から上へたどって outline.note のあるフォルダを返す（無ければ null） */
export function findNoteRoot(p: string): string | null {
    let dir = path.resolve(p);
    try { if (!fs.statSync(dir).isDirectory()) { dir = path.dirname(dir); } } catch { dir = path.dirname(dir); }
    for (let i = 0; i < 64; i++) {
        if (fs.existsSync(path.join(dir, 'outline.note'))) { return dir; }
        const up = path.dirname(dir);
        if (up === dir) { break; }
        dir = up;
    }
    return null;
}

/** 書き込み対象のファイル / フォルダから Notes フォルダを決める。outline.note が無ければ拒否 */
export function requireNoteRoot(p: string, what = '対象'): string {
    const abs = path.resolve(p);
    const root = findNoteRoot(abs);
    if (!root) {
        throw new ToolError('OUTSIDE_NOTES',
            `${what}（${abs}）は Fractal の Notes フォルダ（outline.note のあるフォルダ）の中にありません。書き込みは Notes フォルダの中だけです。fractal_list_folders で Notes フォルダを確かめてください。`,
            { absPath: abs });
    }
    return root;
}

function realOrResolved(p: string): string {
    // 既存の部分までは realpath（symlink で外へ出るのを防ぐ）、まだ無い末尾はそのまま足す
    let cur = path.resolve(p);
    const rest: string[] = [];
    for (let i = 0; i < 256; i++) {
        try {
            const real = fs.realpathSync(cur);
            return rest.length ? path.join(real, ...rest.reverse()) : real;
        } catch {
            const up = path.dirname(cur);
            if (up === cur) { return path.resolve(p); }
            rest.push(path.basename(cur));
            cur = up;
        }
    }
    return path.resolve(p);
}

/** absPath が root の中か（正規化 + realpath。`..` で外へ出るものは false） */
export function isInside(root: string, absPath: string): boolean {
    const r = realOrResolved(root);
    const t = realOrResolved(absPath);
    const rel = path.relative(r, t);
    return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

export function assertInside(root: string, absPath: string, what = '書き込み先'): void {
    if (!isInside(root, absPath)) {
        throw new ToolError('OUTSIDE_NOTES',
            `${what}（${path.resolve(absPath)}）が Notes フォルダ（${root}）の外です。Notes フォルダの外へは書き込みません。`,
            { absPath: path.resolve(absPath), noteDir: root });
    }
}

/** 絶対パスを要求する（相対パスは cwd 依存で別の場所に書くので拒否） */
export function requireAbs(p: unknown, what: string): string {
    if (typeof p !== 'string' || !p) { throw new ToolError('INVALID', `${what} が必要です`); }
    if (!path.isAbsolute(p)) { throw new ToolError('INVALID', `${what} は絶対パスで指定してください（${p}）`); }
    return path.resolve(p);
}

export function requireFile(p: string, what: string, ext?: string): void {
    if (ext && !p.endsWith(ext)) { throw new ToolError('INVALID', `${what} は ${ext} ファイルを指定してください（${p}）`); }
    let st: fs.Stats;
    try { st = fs.statSync(p); } catch { throw new ToolError('NOT_FOUND', `${what} が見つかりません: ${p}`, { absPath: p }); }
    if (!st.isFile()) { throw new ToolError('INVALID', `${what} はファイルではありません: ${p}`); }
}

export function requireDir(p: string, what: string): void {
    let st: fs.Stats;
    try { st = fs.statSync(p); } catch { throw new ToolError('NOT_FOUND', `${what} が見つかりません: ${p}`, { absPath: p }); }
    if (!st.isDirectory()) { throw new ToolError('INVALID', `${what} はフォルダではありません: ${p}`); }
}

// ─── 書ける場所を足す（spec 20261216-0102-mcp-remaining-parity D3）: ~/.fractal の一覧・リンクしたフォルダの中 ───

/** Fractal の一覧（.fractal）の書ける置き場 = ~/.fractal（Windows は %USERPROFILE%\.fractal — 正典 defaultRegistryPath のフォルダ） */
export function fractalHomeDir(): string {
    return path.dirname(defaultRegistryPath());
}

/**
 * 書ける Fractal の一覧（.fractal）か: ~/.fractal の直下の `<名前>.fractal`（~/.fractal が symlink ならその先 — 一覧の置き場として使っている所）で、
 * ふつうのファイル（symlink・フォルダは断る — 書くと symlink をふつうのファイルに置き換える・外へ書く）。ほかの場所の .fractal は読むだけ
 * （画面の Fractal List に登録してあっても — D3）。mustExist なら無いと NOT_FOUND。返すのは path.resolve したパス
 */
export function requireFractalListFile(p: unknown, what: string, opts: { mustExist: boolean }): string {
    const abs = requireAbs(p, what);
    if (path.extname(abs).toLowerCase() !== REGISTRY_EXT) {
        throw new ToolError('INVALID', `${what} は Fractal の一覧（<名前>${REGISTRY_EXT}）の絶対パスにしてください（${abs}）`, { absPath: abs });
    }
    const home = fractalHomeDir();
    if (realOrResolved(path.dirname(abs)) !== realOrResolved(home)) {
        throw new ToolError('OUTSIDE_NOTES',
            `${what}（${abs}）は ${home} の直下の一覧ではないので書きません（plugin が書ける Fractal の一覧は ${home} の中のものだけ。ほかの場所の一覧は Fractal の画面で変えてください）`,
            { absPath: abs, fractalHome: home });
    }
    let st: fs.Stats | null;
    try { st = fs.lstatSync(abs); } catch { st = null; }
    if (st && st.isSymbolicLink()) {
        throw new ToolError('OUTSIDE_NOTES', `${what}（${abs}）は symlink なので書きません（書くと symlink がふつうのファイルに置き換わる・先が外かもしれない）`, { absPath: abs });
    }
    if (st && !st.isFile()) { throw new ToolError('INVALID', `${what} はファイルではありません: ${abs}`, { absPath: abs }); }
    if (!st && opts.mustExist) { throw new ToolError('NOT_FOUND', `${what} が見つかりません: ${abs}（fractal_list_folders の fractals で確かめてください）`, { absPath: abs }); }
    return abs;
}

/**
 * note の台帳に登録したリンクしたフォルダの先（folderLink の folderPath）を書ける所にする: 今あるふつうのフォルダ（画面の resolveFolderRoot と
 * 同じ — 壊れたリンクは NOT_FOUND）で、note のフォルダ自身・祖先・子孫でない（正典 folderLinkPlacementProblem — 画面もリンクに選ばせない
 * 所。リンクから台帳・.out・md を外から書けてしまう）。返すのは登録したパス（path.resolve）
 */
export function requireLinkedFolderRoot(noteDir: string, folderPath: unknown, what: string): string {
    if (typeof folderPath !== 'string' || !folderPath || !path.isAbsolute(folderPath)) {
        throw new ToolError('NOT_FOUND', `${what} のリンク先がありません（台帳の folderPath が無い）`, { noteDir });
    }
    let st: fs.Stats;
    try { st = fs.statSync(folderPath); } catch {
        throw new ToolError('NOT_FOUND', `${what} のリンク先のフォルダが見つかりません（${folderPath} — 壊れたリンク。Fractal の画面で付け直してください）`, { absPath: folderPath });
    }
    if (!st.isDirectory()) { throw new ToolError('NOT_FOUND', `${what} のリンク先がフォルダではありません: ${folderPath}`, { absPath: folderPath }); }
    const problem = folderLinkPlacementProblem(noteDir, folderPath);
    if (problem) {
        throw new ToolError('OUTSIDE_NOTES', `${what} のリンク先（${folderPath}）は note のフォルダ${problem === 'self' ? 'そのもの' : problem === 'ancestor' ? 'を含むフォルダ' : problem === 'descendant' ? 'の中' : ''}なので、リンクしたフォルダとしては書きません（${problem}）`,
            { absPath: folderPath, noteDir, reason: problem });
    }
    return path.resolve(folderPath);
}

/** リンクしたフォルダの中の 1 つの名前（新しく作る・付け直す名前）の確かめ: 1 つの部分・`.` / `..`・区切り・制御文字は不可・255 字まで */
export function assertEntryName(name: unknown, what: string, opts: { showHidden: boolean }): string {
    if (typeof name !== 'string' || name.trim() === '') { throw new ToolError('INVALID', `${what} が空です`); }
    const n = name.trim();
    if (n.length > 255) { throw new ToolError('INVALID', `${what} は 255 字までです（${n.length} 字）`, { max: 255 }); }
    // eslint-disable-next-line no-control-regex
    if (n === '.' || n === '..' || /[/\\\u0000-\u001f\u007f]/.test(n)) {
        throw new ToolError('INVALID', `${what}（${JSON.stringify(n)}）は 1 つの名前にしてください（/ \\ ・. ・.. ・制御文字は使えません。場所は to / parent で指定）`);
    }
    if (n.startsWith('.') && !opts.showHidden) {
        throw new ToolError('INVALID', `${what}（${n}）は「.」で始まる隠しの名前です。画面のフォルダビューで「隠しファイルを表示」にしていないリンクしたフォルダには作りません（画面に出ないため）`, { name: n });
    }
    return n;
}

/**
 * リンクしたフォルダ（root）の中の場所を確かめて絶対パスにする（D3 / AC-5）: rel は root からの相対（'/' 区切り。'' = root そのもの）か、
 * root の中の絶対パス。`..`・`.`・空の部分・\ は断る（root の外は OUTSIDE_NOTES）。途中の部分も含め、画面のフォルダビューに出るもの
 * （正典 readFolderEntriesAt — symlink はたどらない・隠しは「隠しファイルを表示」のときだけ）でなければ断る（symlink は OUTSIDE_NOTES・隠しは
 * INVALID・無いものは NOT_FOUND — leafMayBeMissing なら最後の部分は無くてよい）。最後に正典 safeResolveUnderFolderRoot（実体が root の中か）
 * @returns abs（絶対パス）・rel（'/' 区切り）・kind（'dir' | 'file' | null = まだ無い）
 */
export function resolveInLinkedFolder(
    root: string, ref: unknown, opts: { what: string; showHidden: boolean; allowRoot?: boolean; leafMayBeMissing?: boolean },
): { abs: string; rel: string; kind: 'dir' | 'file' | null } {
    if (typeof ref !== 'string') { throw new ToolError('INVALID', `${opts.what} が必要です（リンクしたフォルダからの相対パス — "" はフォルダそのもの）`); }
    let rel = ref.trim();
    if (path.isAbsolute(rel)) {
        const a = path.resolve(rel);
        const candidates = [path.resolve(root), realOrResolved(root)];
        const base = candidates.find((r) => a === r || a.startsWith(r + path.sep));
        if (!base) {
            throw new ToolError('OUTSIDE_NOTES', `${opts.what}（${a}）はリンクしたフォルダ（${root}）の外です。リンクしたフォルダの中だけを書きます`, { absPath: a, root });
        }
        rel = path.relative(base, a).split(path.sep).join('/');
    }
    const parts = rel === '' ? [] : rel.split('/');
    if (parts.some((p) => p === '..')) {
        throw new ToolError('OUTSIDE_NOTES', `${opts.what}（${ref}）に .. は使えません（リンクしたフォルダの中だけを書きます）`, { ref, root });
    }
    if (parts.some((p) => p === '' || p === '.' || p.includes('\\'))) {
        throw new ToolError('INVALID', `${opts.what}（${ref}）は "a/b.md" の形の相対パスにしてください（空の部分・. ・\\ は使えません）`, { ref });
    }
    if (parts.length === 0 && !opts.allowRoot) {
        throw new ToolError('INVALID', `${opts.what} にリンクしたフォルダそのもの（""）は使えません。中の項目を指定してください`, { ref });
    }
    // 画面のフォルダビューに出るものだけ（1 つずつ、親の一覧 = 正典 readFolderEntriesAt にあるか）
    let curAbs = path.resolve(root);
    let curRel = '';
    let kind: 'dir' | 'file' | null = 'dir';
    for (let i = 0; i < parts.length; i++) {
        const name = parts[i];
        const last = i === parts.length - 1;
        let entries: ReturnType<typeof readFolderEntriesAt>;
        try { entries = readFolderEntriesAt(curAbs, curRel, opts.showHidden); } catch {
            throw new ToolError('NOT_FOUND', `${opts.what}: ${curRel || '(リンクしたフォルダ)'} を読めません`, { ref });
        }
        const hit = entries.find((e) => e.name === name);
        const childAbs = path.join(curAbs, name);
        const childRel = curRel ? `${curRel}/${name}` : name;
        if (!hit) {
            let lst: fs.Stats | null;
            try { lst = fs.lstatSync(childAbs); } catch { lst = null; }
            if (lst && lst.isSymbolicLink()) {
                throw new ToolError('OUTSIDE_NOTES', `${opts.what}（${childRel}）は symlink です。リンクしたフォルダの中の symlink はたどらず、扱いません（画面のフォルダビューにも出ません）`, { ref, symlink: childRel });
            }
            if (lst && name.startsWith('.') && !opts.showHidden) {
                throw new ToolError('INVALID', `${opts.what}（${childRel}）は隠しファイルです。画面のフォルダビューで「隠しファイルを表示」にしていないので扱いません`, { ref, hidden: childRel });
            }
            if (lst) {
                throw new ToolError('INVALID', `${opts.what}（${childRel}）はふつうのファイル・フォルダではないので扱いません`, { ref });
            }
            if (last && opts.leafMayBeMissing) { kind = null; curAbs = childAbs; curRel = childRel; break; }
            throw new ToolError('NOT_FOUND', `${opts.what}（${childRel}）がリンクしたフォルダの中にありません`, { ref, root });
        }
        if (!last && !hit.isDir) {
            throw new ToolError('INVALID', `${opts.what}: ${childRel} はフォルダではありません`, { ref });
        }
        kind = hit.isDir ? 'dir' : 'file';
        curAbs = childAbs;
        curRel = childRel;
    }
    const abs = safeResolveUnderFolderRoot(root, curRel);
    if (!abs) {
        throw new ToolError('OUTSIDE_NOTES', `${opts.what}（${ref}）の実体がリンクしたフォルダ（${root}）の外です`, { ref, root });
    }
    return { abs, rel: curRel, kind };
}

/** 変更したファイルの { absPath, contentHash } を返す（無くなったファイルは contentHash: null） */
export function fileRefs(paths: Iterable<string>): { absPath: string; contentHash: string | null }[] {
    const seen = new Set<string>();
    const out: { absPath: string; contentHash: string | null }[] = [];
    for (const p of paths) {
        const abs = path.resolve(p);
        if (seen.has(abs)) { continue; }
        seen.add(abs);
        out.push({ absPath: abs, contentHash: hashOfFile(abs) });
    }
    return out;
}
