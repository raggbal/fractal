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
 * - 2026-12-16 の見直し A / B（全部の書く tool に効く形 — 書く共通の口 withAtomicWrites の中）:
 *   読んでから書くまでに変わったら書かない — その呼び出しが最後に読んだ・書いた中身（台帳・.out・md・キャンバス・outline.relations・
 *   一覧 .fractal）を覚え、書く直前に disk と比べて違えば CONFLICT（記録から戻す）。正典が握りつぶしても最後に投げる。
 *   秘密の置き場のファイルは、どの道（写す・読んで書く・中身ごとのフォルダの写し）でも note に入れない — 写す前に断る（INVALID）
 * - 2026-12-16 の見直し 2 / 3 / 4 / C: ノートに足す・リンクする先の確かめは 1 つの関数（folderPlaceProblem — 実体のパスで比べる。大文字
 *   小文字・Unicode の書き方を変えても抜けない）
 */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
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
/** 差し替える前の fs の関数（記録・戻す・tmp + rename の中身・見張りの読み直しはこれで — 記録・見張りに二重に載せない） */
const orig = {
    writeFileSync: fsCjs.writeFileSync,
    renameSync: fsCjs.renameSync,
    copyFileSync: fsCjs.copyFileSync,
    mkdirSync: fsCjs.mkdirSync,
    unlinkSync: fsCjs.unlinkSync,
    rmSync: fsCjs.rmSync,
    linkSync: fsCjs.linkSync,
    rmdirSync: fsCjs.rmdirSync,
    readFileSync: fsCjs.readFileSync,
    appendFileSync: fsCjs.appendFileSync,
    cpSync: fsCjs.cpSync,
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

/** p のふつうのファイルの今の中身（無い・ふつうのファイルでないは null。見張りの「読んだ」には載せない — orig で読む） */
function contentOf(p: string): Buffer | null {
    try { return fs.lstatSync(p).isFile() ? orig.readFileSync(p) : null; } catch { return null; }
}

/** p のふつうのファイルの権限（無い・ふつうのファイルでないは null） */
function modeOf(p: string): number | null {
    try {
        const s = fs.lstatSync(p);
        return s.isFile() ? s.mode & 0o7777 : null;
    } catch { return null; }
}

/**
 * target へ tmp に書いてから rename（同じ dir なので原子的に置き換わる。途中で落ちても元ファイルは壊れない）。前からあるファイルの権限は
 * そのまま（正典 writeFileAtomicSync と同じ — 2026-12-16 見直し 10: 0600 の一覧が書く・戻すと 0644 になっていた）。mode を渡せばその権限に
 */
function tmpRename(target: string, data: any, options?: any, mode: number | null = modeOf(target)): void {
    const tmp = tmpPathFor(target);
    try {
        orig.writeFileSync(tmp, data, options);
        if (mode !== null) { try { fs.chmodSync(tmp, mode); } catch { /* 権限はそのまま */ } }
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
    | { k: 'write'; p: string; prev: Buffer | null; mode: number | null; after: Mark }  // prev = 書く前の中身（null = 無かった — この操作が作った）・mode = 書く前の権限・after = 書いた後の印
    | { k: 'rename'; from: string; to: string; toPrev: Buffer | null; toMode: number | null; after: Mark }
    | { k: 'mkdir'; p: string }                                    // この操作が作ったフォルダ
    | { k: 'remove'; p: string; prev: Buffer; mode: number | null }; // 消したふつうのファイルとその中身・権限

/**
 * 1 回の書き込み（runWrite）の記録（2026-12-15 レビュー 1 / 2）: 書いた・動かした・作った・消したものを順に覚え、失敗したら逆の順に戻す —
 * 前からあったファイルは書く前の中身と権限へ・この操作が作ったファイル / フォルダは消す・動かしたものは元の所へ・消したものは書き直す。
 * 戻すのはこの記録にあるもので、この操作が書いたままのものだけ（同じ時にほかの所 — 画面の保存・貼った画像・同期 — が作った・変えたファイルには
 * 触らない。書いた後にほかが書き換えた・消した・同じ名前で作ったものも、そのままにして rollback() の返り値で知らせる）。ゴミ箱へ移すものは
 * runWrite が先に同じフォルダの保留の名前へ rename する（記録に載る — 全部通ってから OS のゴミ箱へ。2026-12-16 見直し 1）
 */
export class WriteJournal {
    private readonly steps: JournalStep[] = [];
    /** p に書いた直後に呼ぶ（prev = 書く前の中身・無かったら null。mode = 書く前の権限） */
    wrote(p: string, prev: Buffer | null, mode: number | null = null): void { this.steps.push({ k: 'write', p, prev, mode, after: markOf(p) }); }
    /** from を to へ動かした直後に呼ぶ（toPrev = 動かす前に to にあったふつうのファイルの中身・toMode = その権限） */
    renamed(from: string, to: string, toPrev: Buffer | null, toMode: number | null = null): void {
        this.steps.push({ k: 'rename', from, to, toPrev, toMode, after: markOf(to) });
    }
    madeDir(p: string): void { this.steps.push({ k: 'mkdir', p }); }
    removed(p: string, prev: Buffer, mode: number | null = null): void { this.steps.push({ k: 'remove', p, prev, mode }); }
    /** 今までの記録の数（followRenames の起点） */
    get length(): number { return this.steps.length; }
    /**
     * from 番目から後の rename をたどった p の今の所（ゴミ箱へ移す保留の名前を、その後でフォルダごと動かした・改名したとき）
     */
    followRenames(p: string, from: number): string {
        let cur = path.resolve(p);
        for (let i = from; i < this.steps.length; i++) {
            const s = this.steps[i];
            if (s.k !== 'rename') { continue; }
            if (cur === s.from) { cur = s.to; } else if (cur.startsWith(s.from + path.sep)) { cur = s.to + cur.slice(s.from.length); }
        }
        return cur;
    }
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
                    if (s.prev === null) { orig.unlinkSync(s.p); } else { tmpRename(s.p, s.prev, undefined, s.mode); }
                    now.set(s.p, markOf(s.p));
                } else if (s.k === 'rename') {
                    if (!sameMark(markOf(s.to), expected(s.to, s.after))) { leave(s.to, '動かした後にほかで変わった・消えたので戻しません'); continue; }
                    if (markOf(s.from) !== null) { leave(s.to, `元の所（${s.from}）にもう別のものがあるので戻しません`); continue; }
                    orig.renameSync(s.to, s.from);
                    now.set(s.from, markOf(s.from));
                    if (s.toPrev !== null) { tmpRename(s.to, s.toPrev, undefined, s.toMode); }
                    now.set(s.to, markOf(s.to));
                } else if (s.k === 'mkdir') {
                    if (markOf(s.p)?.dir && fs.readdirSync(s.p).length === 0) { orig.rmdirSync(s.p); }   // 中に何か（ほかのもの）があれば残す
                } else {
                    const cur = markOf(s.p);
                    if (cur !== null && !sameMark(cur, expected(s.p, null))) { leave(s.p, '消した後に同じ名前でほかが作ったので戻しません'); continue; }
                    tmpRename(s.p, s.prev, undefined, s.mode);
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

// ─── 書き込みの見張り（2026-12-16 見直し A / B — 全部の書く tool に効く形）───────────

/**
 * 中身を見張るファイル（画面の保存・同期も書くもの）: 台帳 outline.note・.out・md・キャンバス・outline.relations・Fractal の一覧 .fractal・.json。
 * 書く直前に「この呼び出しが最後に読んだ・書いた中身」と disk を比べる
 */
const WATCH_EXT = new Set(['.out', '.md', '.markdown', '.note', '.json', '.canvas', REGISTRY_EXT]);
export function isWatchedName(p: string): boolean {
    const base = path.basename(p);
    return WATCH_EXT.has(path.extname(base).toLowerCase()) || base === 'outline.note' || base === 'outline.relations';
}

const FOLD_KEYS = process.platform === 'darwin' || process.platform === 'win32';
/** 比べる形（macOS・Windows は大文字小文字・Unicode の書き方を畳む — 同じファイルを別の書き方で読み書きしても同じ鍵） */
export function pathKey(p: string): string {
    const r = path.resolve(p);
    return FOLD_KEYS ? r.normalize('NFC').toLowerCase() : r;
}
/** key が rootKey と同じか、その中か（どちらも pathKey の形） */
function underKey(rootKey: string, key: string): boolean {
    return key === rootKey || key.startsWith(rootKey.endsWith(path.sep) ? rootKey : rootKey + path.sep);
}

interface WriteGuard {
    /** 書いてよい所（runWrite の roots。書いたままのパスと実体のパスの両方） */
    rootKeys: string[];
    /** そのうち Notes フォルダ（outline.note のある root — 同期・共有に乗る所。秘密の置き場のファイルを入れない） */
    noteRootKeys: string[];
    /** この呼び出しが最後に読んだ・書いた中身の hash（null = 無かった） */
    known: Map<string, string | null>;
    /** この呼び出しが最後に書いた中身の hash */
    own: Map<string, string>;
    /** 最初の走査の hash（読まずに書くファイルの基準。undefined = 知らない） */
    baseline?: (key: string) => string | null | undefined;
    /** リンクしたフォルダの中の秘密の置き場のファイルを読んだ中身（その中身を note へ書けば断る） */
    tainted: Array<{ path: string; secret: string; buf: Buffer }>;
    /** 覚えた失敗（CONFLICT・秘密の置き場）: 正典が catch して握りつぶしても、終わりに投げる。それより後の書き込みも断る */
    sticky: ToolError | null;
    /** 試験の待ち（FRACTAL_TEST_PAUSE_BEFORE_WRITE_MS）を済ませたか — 1 回の呼び出しで 1 回 */
    paused: boolean;
}
let activeGuard: WriteGuard | null = null;

export interface WriteGuardOptions {
    /**
     * 書く前の中身の hash（鍵は pathKey の形。runWrite の最初の走査 — この呼び出しが読まずに書くファイルの基準）。undefined を返せば知らない
     */
    baseline?: (key: string) => string | null | undefined;
}

function rootKeysOf(roots: string[]): string[] {
    const keys = new Set<string>();
    for (const r of roots) {
        keys.add(pathKey(r));
        try { keys.add(pathKey(fs.realpathSync(r))); } catch { /* 無い */ }
    }
    return [...keys];
}
const inAny = (keys: string[], key: string) => keys.some((k) => underKey(k, key));

function makeGuard(roots: string[], opts: WriteGuardOptions): WriteGuard {
    const notes = roots.filter((r) => { try { return fs.statSync(path.join(r, 'outline.note')).isFile(); } catch { return false; } });
    return { rootKeys: rootKeysOf(roots), noteRootKeys: rootKeysOf(notes), known: new Map(), own: new Map(), baseline: opts.baseline, tainted: [], sticky: null, paused: false };
}

/** 見張るファイル（書いてよい所の中の台帳・.out・md など）なら鍵。違えば null */
function watchedKey(g: WriteGuard, p: string): string | null {
    if (!isWatchedName(p)) { return null; }
    const key = pathKey(p);
    return inAny(g.rootKeys, key) ? key : null;
}

function hashNow(p: string): string | null {
    try { return hashOfBuffer(orig.readFileSync(p)); } catch { return null; }
}

function flagged(g: WriteGuard, e: ToolError): ToolError {
    if (!g.sticky) { g.sticky = e; }
    return e;
}

/** 試験だけ: 書く直前の確かめの前に 1 回待つ（その間に試験がファイルを書き換えて CONFLICT を確かめる — FRACTAL_TEST_PAUSE_BEFORE_WRITE_MS） */
function pauseOnce(g: WriteGuard): void {
    if (g.paused) { return; }
    const ms = Number(process.env.FRACTAL_TEST_PAUSE_BEFORE_WRITE_MS);
    if (!(ms > 0)) { return; }
    g.paused = true;
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, Math.min(ms, 60_000));
}

/**
 * 書く直前（paths = 書く所の書き方 — 渡されたパスと symlink の先。最後が実際に書く所）: この呼び出しが最後に読んだ・書いた中身（読んで
 * いなければ最初の走査の中身）と disk が違えば CONFLICT（読んでから書くまでの間に画面の保存・同期・ほかの書き込みが書いた中身を上書きしない）。
 * baseHash = 書く中身の元にした中身（.out の saveOut — 読み込んだときの中身。その後で読み直していても、元から変わっていれば CONFLICT）
 */
function beforeWrite(g: WriteGuard, paths: string[], baseHash?: string): void {
    if (g.sticky) { throw g.sticky; }
    const keys = [...new Set(paths.map((p) => watchedKey(g, p)).filter((k): k is string => !!k))];
    if (!keys.length) { return; }
    let expected: string | null | undefined;
    if (baseHash !== undefined) {
        expected = baseHash;
    } else {
        for (const k of keys) { if (g.known.has(k)) { expected = g.known.get(k); break; } }
        if (expected === undefined && g.baseline) {
            for (const k of keys) { const b = g.baseline(k); if (b !== undefined) { expected = b; break; } }
        }
    }
    if (expected === undefined) { return; }
    pauseOnce(g);
    const target = paths[paths.length - 1];
    const current = hashNow(target);
    if (current === expected) { return; }
    if (baseHash !== undefined && current !== null && keys.some((k) => g.own.get(k) === current)) { return; }   // この呼び出しが書いた中身
    throw flagged(g, new ToolError('CONFLICT',
        `${path.basename(target)} が、この操作が読んでから書くまでの間に変わりました（画面の保存・同期・ほかの書き込み）。上書きしていません（この操作で書いたものは戻します）。fractal_get で読み直してから、新しい contentHash を付けてやり直してください。`,
        { absPath: path.resolve(target), expectedHash: expected, currentHash: current, reason: 'changed-before-write' }));
}

/** 書いた後: 今の中身を、この呼び出しが知っている中身にする */
function afterWrite(g: WriteGuard, p: string): void {
    const key = watchedKey(g, p);
    if (!key) { return; }
    const h = hashNow(p);
    g.known.set(key, h);
    if (h !== null) { g.own.set(key, h); } else { g.own.delete(key); }
}

/** 動かした元・消したもの: 無いことを、この呼び出しが知っている中身にする */
function afterGone(g: WriteGuard, p: string): void {
    const key = watchedKey(g, p);
    if (!key) { return; }
    g.known.set(key, null);
    g.own.delete(key);
}

function secretError(p: string, secret: string, what: string): ToolError {
    return new ToolError('INVALID',
        `${what}（${p}）は秘密の置き場（${secret} — 鍵・クラウドの認証・.env など）のものなので note に入れません（何も書いていません — この操作で書いたものは戻します）。入れると note の同期・共有に乗ります。本当に入れるなら、ユーザーが Fractal の画面から自分で入れてください`,
        { path: path.resolve(p), reason: 'secret-path', secret });
}

/**
 * 読む前: 書いてよい所のどれの外にある秘密の置き場のファイルは読まない（読んだ中身を note へ書けば同期・共有に乗る — どの tool の取り込み・
 * 貼り付けも）。リンクしたフォルダ（Notes フォルダでない root）の中のものは読んでよい（改名・複製は中で済む）— その中身を note へ書けば断る。
 * @returns 読んだ中身を覚えておく秘密の置き場のわけ（null = 覚えない）
 */
function beforeRead(g: WriteGuard, p: string): string | null {
    const key = pathKey(p);
    if (inAny(g.noteRootKeys, key)) { return null; }
    const secret = secretPathReason(p);
    if (!secret) { return null; }
    if (inAny(g.rootKeys, key)) { return secret; }
    throw flagged(g, secretError(p, secret, '読もうとしたファイル'));
}

/**
 * note へ写す前（copy・cp・hard link・rename の先が Notes フォルダの中）: 元がその note の外の秘密の置き場のもの（フォルダは中も — symlink の
 * 先も見る）なら断る。md・HTML・キャンバスが一緒に運ぶ画像・添付・ファイルのカード、フォルダの取り込みの中身も、全部ここを通る
 */
function beforeCopyInto(g: WriteGuard, src: string, dest: string): void {
    if (g.sticky) { throw g.sticky; }
    const note = g.noteRootKeys.find((k) => underKey(k, pathKey(dest)));
    if (!note) { return; }
    const check = (p: string) => {
        if (underKey(note, pathKey(p))) { return; }
        const secret = secretPathReason(p);
        if (secret) { throw flagged(g, secretError(p, secret, 'note に写そうとしたファイル')); }
    };
    check(src);
    let st: fs.Stats | null;
    try { st = fs.lstatSync(src); } catch { st = null; }
    if (!st || !st.isDirectory()) { return; }
    let n = 0;
    const rec = (dir: string) => {
        let ents: fs.Dirent[] = [];
        try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
        for (const e of ents) {
            if (++n > 200_000) { throw flagged(g, new ToolError('INVALID', `note に写そうとしたフォルダ（${src}）の中が多すぎて、秘密の置き場のファイルが無いかを確かめきれません（何も書いていません）`, { path: src })); }
            const p = path.join(dir, e.name);
            check(p);
            if (e.isDirectory()) { rec(p); }
        }
    };
    rec(src);
}

/** note へ書く中身に、リンクしたフォルダから読んだ秘密の置き場のファイルの中身が入っていれば断る */
function beforeWriteData(g: WriteGuard, dest: string, data: unknown, encoding?: BufferEncoding): void {
    if (g.sticky) { throw g.sticky; }
    if (!g.tainted.length || !inAny(g.noteRootKeys, pathKey(dest))) { return; }
    let buf: Buffer | null = null;
    if (Buffer.isBuffer(data)) { buf = data; }
    else if (typeof data === 'string') { buf = Buffer.from(data, encoding && Buffer.isEncoding(encoding) ? encoding : 'utf8'); }
    else if (ArrayBuffer.isView(data)) { buf = Buffer.from(data.buffer, data.byteOffset, data.byteLength); }
    if (!buf) { return; }
    for (const t of g.tainted) {
        if (t.buf.length > 0 && (buf.equals(t.buf) || (t.buf.length >= 32 && buf.includes(t.buf)))) {
            throw flagged(g, secretError(t.path, t.secret, `note（${dest}）に書こうとした中身の元のファイル`));
        }
    }
}

/** cpSync が作る・上書きするもの（記録と見張りのため — 写す前に数える） */
interface CpPlan { dirs: Array<{ dst: string; existed: boolean }>; files: Array<{ dst: string; prev: Buffer | null; mode: number | null; existed: boolean }> }
function cpPlan(src: string, dest: string, recursive: boolean): CpPlan {
    const plan: CpPlan = { dirs: [], files: [] };
    let st: fs.Stats;
    try { st = fs.lstatSync(src); } catch { return plan; }
    const addFile = (dst: string) => { plan.files.push({ dst, prev: contentOf(dst), mode: modeOf(dst), existed: markOf(dst) !== null }); };
    if (!st.isDirectory()) { addFile(dest); return plan; }
    if (!recursive) { return plan; }
    const rec = (s: string, d: string) => {
        plan.dirs.push({ dst: d, existed: markOf(d) !== null });
        let ents: fs.Dirent[] = [];
        try { ents = fs.readdirSync(s, { withFileTypes: true }); } catch { return; }
        for (const e of ents) {
            const sp = path.join(s, e.name), dp = path.join(d, e.name);
            if (e.isDirectory()) { rec(sp, dp); } else { addFile(dp); }
        }
    };
    rec(src, dest);
    return plan;
}

/**
 * tmp に書いてから rename（同じ dir なので原子的に置き換わる。途中で落ちても元ファイルは壊れない）。symlink は先の実体へ書く（writeTarget）。
 * withAtomicWrites の間は記録に載せ（失敗したら書く前の中身へ戻す）、見張る（読んでから変わっていれば CONFLICT — opts.baseHash = 書く中身の
 * 元にした中身の hash。省けば、この呼び出しが最後に読んだ・書いた中身）
 */
export function atomicWriteFile(absPath: string, data: string | Uint8Array, encoding: BufferEncoding = 'utf8', opts: { baseHash?: string } = {}): void {
    const target = writeTarget(absPath);
    const g = activeGuard;
    const enc = typeof data === 'string' ? encoding : undefined;
    if (g) {
        beforeWrite(g, [path.resolve(absPath), target], opts.baseHash);
        beforeWriteData(g, target, data, enc);
    }
    const prev = activeJournal ? contentOf(target) : null;
    const mode = modeOf(target);
    tmpRename(target, data, enc, mode);
    if (activeJournal) { activeJournal.wrote(target, prev, mode); }
    if (g) { afterWrite(g, target); }
}

/**
 * fn の間だけ、プロセス内の fs の書き込み（writeFileSync・appendFileSync・renameSync・copyFileSync・cpSync・mkdirSync・unlinkSync・rmSync・
 * linkSync）と readFileSync を差し替える: writeFileSync は「tmp に書いてから rename」（正典 src/shared の NotesFileManager / notes-ops-core は
 * fs.writeFileSync で直接書いているので、MCP から呼ぶときもここを通せば同じ原子性になる — 正典の関数は変えない = 拡張機能の挙動は不変）・
 * symlink は先の実体へ・'wx' は置き換えずに新しく作るときだけ・'a' はそのまま足す。どれも journal に記録する（runWrite が失敗したら戻す）。
 * 2026-12-16 見直し A / B: 読んだ中身を覚え（readFileSync）、書く直前に disk と比べて違えば CONFLICT・秘密の置き場のファイルを note に入れる
 * 写し・読み込みは断る（INVALID）。どちらも正典が握りつぶしても終わりに投げる（runWrite が記録から戻す）。文字列パスだけを対象にする（fd 等はそのまま）
 * @param roots 書いてよい所（runWrite の roots — Notes フォルダ・リンクしたフォルダ・~/.fractal）
 */
export async function withAtomicWrites<T>(fn: () => Promise<T> | T, journal: WriteJournal = new WriteJournal(), roots?: string[], opts: WriteGuardOptions = {}): Promise<T> {
    const j = journal;
    const g = makeGuard(roots ?? [], opts);
    const flagOf = (options: any): string => (options && typeof options === 'object' && typeof options.flag === 'string' ? options.flag : 'w');
    const encOf = (options: any): BufferEncoding | undefined => (typeof options === 'string' ? options as BufferEncoding
        : options && typeof options === 'object' && typeof options.encoding === 'string' ? options.encoding : undefined);
    const pathOf = (p: unknown): string | null => (typeof p === 'string' ? p : p instanceof URL && p.protocol === 'file:' ? fileURLToPath(p) : null);
    const writeFileSync = function (file: fs.PathOrFileDescriptor, data: any, options?: any): void {
        if (typeof file !== 'string') { return orig.writeFileSync(file, data, options); }
        const flag = flagOf(options);
        if (flag.includes('x')) {
            const target = path.resolve(file);   // あるもの（symlink も）は EEXIST — 先をたどらない
            beforeWriteData(g, target, data, encOf(options));
            exclusiveWrite(target, data, options);
            j.wrote(target, null);
            afterWrite(g, target);
            return;
        }
        const target = writeTarget(file);
        beforeWrite(g, [path.resolve(file), target]);
        beforeWriteData(g, target, data, encOf(options));
        const prev = contentOf(target), mode = modeOf(target);
        if (flag.includes('a')) { orig.writeFileSync(target, data, options); } else { tmpRename(target, data, options, mode); }
        j.wrote(target, prev, mode);
        afterWrite(g, target);
    } as typeof fs.writeFileSync;
    const appendFileSync = function (file: fs.PathOrFileDescriptor, data: any, options?: any): void {
        if (typeof file !== 'string') { return orig.appendFileSync(file, data, options); }
        const target = writeTarget(file);
        beforeWrite(g, [path.resolve(file), target]);
        beforeWriteData(g, target, data, encOf(options));
        const prev = contentOf(target), mode = modeOf(target);
        orig.appendFileSync(target, data, options);
        j.wrote(target, prev, mode);
        afterWrite(g, target);
    } as typeof fs.appendFileSync;
    const renameSync = function (from: fs.PathLike, to: fs.PathLike): void {
        if (typeof from !== 'string' || typeof to !== 'string') { return orig.renameSync(from, to); }
        const a = path.resolve(from), b = path.resolve(to);
        beforeCopyInto(g, a, b);
        if (markOf(b) !== null) { beforeWrite(g, [b]); }
        const toPrev = contentOf(b), toMode = modeOf(b);
        orig.renameSync(a, b);
        j.renamed(a, b, toPrev, toMode);
        afterGone(g, a);
        afterWrite(g, b);
    } as typeof fs.renameSync;
    const copyFileSync = function (src: fs.PathLike, dest: fs.PathLike, mode?: number): void {
        if (typeof dest !== 'string') { return orig.copyFileSync(src, dest, mode); }
        const excl = typeof mode === 'number' && (mode & fs.constants.COPYFILE_EXCL) !== 0;
        const target = excl ? path.resolve(dest) : writeTarget(dest);   // あれば失敗（EXCL）は symlink もそのまま EEXIST
        const s = pathOf(src);
        if (s !== null) { beforeCopyInto(g, s, target); } else if (g.sticky) { throw g.sticky; }
        if (!excl) { beforeWrite(g, [path.resolve(dest), target]); }
        const prev = excl ? null : contentOf(target), fmode = excl ? null : modeOf(target);
        orig.copyFileSync(src, target, mode);
        j.wrote(target, prev, fmode);
        afterWrite(g, target);
    } as typeof fs.copyFileSync;
    const cpSync = function (src: string | URL, dest: string | URL, options?: fs.CopySyncOptions): void {
        const a0 = pathOf(src), b0 = pathOf(dest);
        if (a0 === null || b0 === null) { return orig.cpSync(src, dest, options); }
        const a = path.resolve(a0), b = path.resolve(b0);
        beforeCopyInto(g, a, b);
        const plan = cpPlan(a, b, !!(options && options.recursive));
        for (const f of plan.files) { if (f.existed) { beforeWrite(g, [f.dst]); } }
        orig.cpSync(src, dest, options);
        // 写したものも記録に載せる（失敗したら消す・上書きしたファイルは前の中身へ — 前は cpSync の写しが記録に無く、戻しで残った）
        for (const d of plan.dirs) { if (!d.existed && markOf(d.dst)?.dir) { j.madeDir(d.dst); } }
        for (const f of plan.files) {
            if (!f.existed && markOf(f.dst) === null) { continue; }
            j.wrote(f.dst, f.prev, f.mode);
            afterWrite(g, f.dst);
        }
    } as typeof fs.cpSync;
    const mkdirSync = function (p: fs.PathLike, options?: any): string | undefined {
        if (typeof p !== 'string') { return orig.mkdirSync(p, options); }
        if (g.sticky) { throw g.sticky; }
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
        const a = path.resolve(p);
        beforeWrite(g, [a]);
        const prev = contentOf(a), mode = modeOf(a);
        orig.unlinkSync(p);
        if (prev) { j.removed(a, prev, mode); }
        afterGone(g, a);
    } as typeof fs.unlinkSync;
    const rmSync = function (p: fs.PathLike, options?: fs.RmOptions): void {
        if (typeof p !== 'string') { return orig.rmSync(p, options); }
        const a = path.resolve(p);
        beforeWrite(g, [a]);
        const prev = contentOf(a), mode = modeOf(a);   // フォルダは記録しない（中身ごとは戻さない）
        orig.rmSync(p, options);
        if (prev && !fs.existsSync(a)) { j.removed(a, prev, mode); }
        afterGone(g, a);
    } as typeof fs.rmSync;
    // spec 20261216-0102-mcp-remaining-parity: hard link で新しく作るファイル（正典 notes-registry の createRegistryFile — tmp に書いて link）も
    // 作ったものとして記録する（失敗したら消す。前は記録に無く、作った一覧が戻しで残った）
    const linkSync = function (existingPath: fs.PathLike, newPath: fs.PathLike): void {
        if (typeof existingPath !== 'string' || typeof newPath !== 'string') { return orig.linkSync(existingPath, newPath); }
        beforeCopyInto(g, path.resolve(existingPath), path.resolve(newPath));
        orig.linkSync(existingPath, newPath);
        j.wrote(path.resolve(newPath), null);
        afterWrite(g, newPath);
    } as typeof fs.linkSync;
    // 2026-12-16 見直し A / B: 読んだ中身を覚える（見張るファイル）・書いてよい所の外の秘密の置き場のファイルは読まない
    const readFileSync = function (file: fs.PathOrFileDescriptor, options?: any): string | Buffer {
        const p = pathOf(file);
        if (p === null) { return orig.readFileSync(file, options); }
        const secret = beforeRead(g, p);
        const key = watchedKey(g, p);
        if (!key && !secret) { return orig.readFileSync(file, options); }
        let buf: Buffer;
        try {
            const fl = options && typeof options === 'object' && typeof options.flag === 'string' ? { flag: options.flag } : undefined;
            buf = orig.readFileSync(p, fl) as Buffer;
        } catch (e) {
            if (key && (e as NodeJS.ErrnoException).code === 'ENOENT') { g.known.set(key, null); }
            throw e;
        }
        if (key) { g.known.set(key, hashOfBuffer(buf)); }
        if (secret) { g.tainted.push({ path: path.resolve(p), secret, buf }); }
        const enc = encOf(options);
        return enc && enc !== ('buffer' as BufferEncoding) ? buf.toString(enc) : buf;
    } as typeof fs.readFileSync;
    const put = (o: Partial<Record<keyof typeof orig, unknown>>) => {
        Object.assign(fsCjs, o);
        syncBuiltinESMExports();
    };
    put({ writeFileSync, appendFileSync, renameSync, copyFileSync, cpSync, mkdirSync, unlinkSync, rmSync, linkSync, readFileSync });
    const prevJournal = activeJournal, prevRoots = activeRoots, prevGuard = activeGuard;
    activeJournal = j;
    activeRoots = roots ? roots.map((r) => path.resolve(r)) : null;
    activeGuard = g;
    try {
        let r: T;
        try {
            r = await fn();
        } catch (e) {
            // 見張りの失敗（CONFLICT・秘密の置き場）を正典が catch して別の失敗にしたときも、もとのわけを返す
            if (g.sticky && e !== g.sticky) { throw g.sticky; }
            throw e;
        }
        if (g.sticky) { throw g.sticky; }
        return r;
    } finally {
        activeJournal = prevJournal;
        activeRoots = prevRoots;
        activeGuard = prevGuard;
        put({
            writeFileSync: orig.writeFileSync, appendFileSync: orig.appendFileSync, renameSync: orig.renameSync, copyFileSync: orig.copyFileSync,
            cpSync: orig.cpSync, mkdirSync: orig.mkdirSync, unlinkSync: orig.unlinkSync, rmSync: orig.rmSync, linkSync: orig.linkSync,
            readFileSync: orig.readFileSync,
        });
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

// ─── ノートに足す・リンクする先の確かめ（2026-12-16 見直し 2 / 3 / 4 / C — 1 つの関数）───

/** 実体のパス（realpath.native — macOS・Windows の大文字小文字・Unicode の書き方もディスクの名前にそろう。JS の realpathSync はそろえない）。無ければ null */
export function nativeRealPath(p: string): string | null {
    try { return fs.realpathSync.native(p); } catch { return null; }
}

/** 比べる形: 実体のパス（あれば）を pathKey で畳んだもの（大文字小文字・NFC / NFD を変えた書き方でも同じ鍵） */
export function placeKey(p: string): string {
    return pathKey(nativeRealPath(p) ?? p);
}

/** child が parent と同じか、その中か（どちらも placeKey の形） */
function placeWithin(parent: string, child: string): boolean {
    return underKey(parent, child);
}

/** システムのフォルダ（中・それを含むフォルダは plugin からリンクしない）と、それを含むフォルダだけ断る所（中はよい — 外付けのドライブなど） */
function systemPlaces(): { inside: string[]; containOnly: string[] } {
    if (process.platform === 'darwin') {
        return {
            inside: ['/System', '/Library', '/Applications', '/usr', '/bin', '/sbin', '/etc', '/private', '/var', '/dev', '/cores', '/opt'],
            containOnly: ['/Volumes', '/Network', '/Users'],
        };
    }
    if (process.platform === 'win32') {
        const env = (k: string) => process.env[k];
        const sys = env('SystemRoot') || env('windir') || 'C:\\Windows';
        return {
            inside: [sys, env('ProgramFiles') || 'C:\\Program Files', env('ProgramFiles(x86)') || 'C:\\Program Files (x86)', env('ProgramData') || 'C:\\ProgramData'],
            containOnly: [path.join(path.parse(sys).root, 'Users')],
        };
    }
    return {
        inside: ['/bin', '/boot', '/dev', '/etc', '/lib', '/lib32', '/lib64', '/libx32', '/proc', '/root', '/run', '/sbin', '/snap', '/sys', '/usr', '/var', '/opt'],
        containOnly: ['/home', '/mnt', '/media', '/srv'],
    };
}

/** 一時のフォルダ（os.tmpdir()・/tmp）— システムのフォルダの中でもよい（macOS は /private/var/folders/… ・/private/tmp） */
function tempPlaces(): string[] {
    const out = new Set<string>();
    for (const t of [os.tmpdir(), '/tmp']) { const r = nativeRealPath(t); if (r) { out.add(pathKey(r)); } }
    return [...out];
}

export interface PlaceProblem { code: ErrorCode; reason: string; message: string }

/**
 * ノートに足す（use: 'note' — fractal_notes の add）・リンクしたフォルダにする（use: 'link' — fractal_tree の link-folder / relink-folder と、
 * fractal_folder が中に書く前）先として、広すぎる・危ない所か。比べるのは実体のパス（realpath.native — 大文字小文字・Unicode の書き方を変えても、
 * symlink を通しても抜けない）。どちらも: 無い・フォルダでない・ルート・ホームとそれを含むフォルダ・~/.fractal の中とそれを含むフォルダ・
 * 秘密の置き場（~/.ssh など）の中とそれを含むフォルダ。リンクはさらに（plugin がそこに書けるようになる — 画面からのリンクは今までどおり）:
 * note のフォルダ自身・祖先・子孫（正典 folderLinkPlacementProblem）・~/Library・ホームの直下の隠しフォルダ（設定・道具の置き場）・システムの
 * フォルダ・ほかのノートの中と、登録したノート（registeredNotes — fractal_list_folders と同じ登録簿）を含むフォルダ。返すのはわけ（null = よい）
 */
export async function folderPlaceProblem(
    folder: string,
    opts: { use: 'note' | 'link'; noteDir?: string; registeredNotes?: (() => string[] | Promise<string[]>) | null },
): Promise<PlaceProblem | null> {
    const what = opts.use === 'note' ? 'ノート' : 'リンクしたフォルダ';
    const no = (code: ErrorCode, reason: string, message: string): PlaceProblem => ({ code, reason, message });
    let st: fs.Stats;
    try { st = fs.statSync(folder); } catch { return no('NOT_FOUND', 'missing', `${folder} が見つかりません`); }
    if (!st.isDirectory()) { return no('INVALID', 'not-dir', `${folder} はフォルダではありません`); }
    const real = nativeRealPath(folder) ?? path.resolve(folder);
    const key = pathKey(real);
    const shown = real === path.resolve(folder) ? folder : `${folder} — 実体 ${real}`;
    if (path.parse(real).root === real) { return no('INVALID', 'root', `ルートのフォルダ（${shown}）は${what}にしません`); }
    const homeReal = nativeRealPath(os.homedir()) ?? path.resolve(os.homedir());
    const homeKey = pathKey(homeReal);
    if (placeWithin(key, homeKey)) {
        return no('INVALID', 'home', `ホームのフォルダ・それを含むフォルダ（${shown}）は${what}にしません（中のすべてが${opts.use === 'note' ? '同期・共有に乗る' : ' plugin から書けるようになる'}）`);
    }
    const fh = placeKey(fractalHomeDir());
    if (placeWithin(fh, key) || placeWithin(key, fh)) {
        return no('INVALID', 'fractal-home', `${fractalHomeDir()} の中・それを含むフォルダ（${shown}）は${what}にしません（Fractal の一覧・同期の基準の置き場）`);
    }
    const secret = secretPathReason(real) ?? secretPathReason(folder);
    if (secret) { return no('INVALID', 'secret-path', `${shown} は秘密の置き場（${secret} — 鍵・クラウドの認証など）なので${what}にしません`); }
    const inner = SECRET_HOME_DIRS.find((d) => placeWithin(key, pathKey(path.join(homeReal, d))));
    if (inner) { return no('INVALID', 'secret-path', `${shown} は秘密の置き場（~/${inner}）を含むので${what}にしません`); }
    if (opts.use === 'note') { return null; }

    // ── リンク（plugin が中に書けるようになる所）──
    if (opts.noteDir) {
        const placement = folderLinkPlacementProblem(opts.noteDir, folder);
        if (placement && placement !== 'invalid') {
            const where = placement === 'self' ? 'そのもの' : placement === 'ancestor' ? 'を含むフォルダ' : 'の中';
            return no('INVALID', placement, `${shown} は note のフォルダ${where}なので、リンクしたフォルダにしません（リンクから台帳・.out・md を外から書けてしまう）`);
        }
    }
    const tail = '。リンクするなら、ユーザーが Fractal の画面から（New link folder）自分でしてください';
    if (process.platform === 'darwin') {
        const lib = pathKey(path.join(homeReal, 'Library'));
        // iCloud Drive（~/Library/Mobile Documents）と ~/Library/CloudStorage（Dropbox・OneDrive・Google Drive など）の中は、利用者の文書の
        // 置き場（~/Documents と同じ）なので通す。そのもの・それを含むフォルダ（~/Library など）は今までどおり断る
        const userCloud = [path.join(homeReal, 'Library', 'Mobile Documents'), path.join(homeReal, 'Library', 'CloudStorage')].map((p) => pathKey(p));
        const inUserCloud = userCloud.some((c) => placeWithin(c, key) && c !== key);
        if (!inUserCloud && (placeWithin(lib, key) || placeWithin(key, lib))) { return no('INVALID', 'library', `~/Library（アプリの設定・データの置き場）の中・それを含むフォルダ（${shown}）は plugin からはリンクしません（iCloud Drive・~/Library/CloudStorage の中のフォルダは通す）${tail}`); }
    }
    const relHome = path.relative(homeReal, real);
    if (relHome && !relHome.startsWith('..') && !path.isAbsolute(relHome) && relHome.split(path.sep)[0].startsWith('.')) {
        return no('INVALID', 'home-hidden', `ホームの直下の隠しフォルダ（~/${relHome.split(path.sep)[0]} — 設定・道具の置き場）の中は plugin からはリンクしません${tail}`);
    }
    const temps = tempPlaces();
    const sys = systemPlaces();
    if (!temps.some((t) => placeWithin(t, key))) {
        const hit = sys.inside.find((s) => { const k = placeKey(s); return placeWithin(k, key) || placeWithin(key, k); });
        if (hit) { return no('INVALID', 'system', `システムのフォルダ（${hit}）の中・それを含むフォルダ（${shown}）は plugin からはリンクしません${tail}`); }
    }
    const big = sys.containOnly.find((s) => placeWithin(key, placeKey(s)));
    if (big) { return no('INVALID', 'system', `${big} を含むフォルダ（${shown}）は plugin からはリンクしません${tail}`); }
    // ほかのノートの中（outline.note が上にある）・登録したノート（fractal_list_folders と同じ登録簿）の中と、それを含むフォルダ
    const self = opts.noteDir ? placeKey(opts.noteDir) : null;
    const owner = findNoteRoot(real);
    if (owner && placeKey(owner) !== self) {
        const where = placeKey(owner) === key ? 'のフォルダそのもの' : 'の中';
        return no('INVALID', 'inside-note', `${shown} はほかのノート（${owner}）${where}なので、リンクしたフォルダにしません（リンクから、そのノートの台帳・資産を書けてしまう）`);
    }
    const provider = opts.registeredNotes;
    if (provider) {
        let regs: string[] = [];
        try { regs = Array.from(await provider(), (p) => String(p)); } catch (e) {
            return no('INVALID', 'registry-unreadable', `登録したノートの一覧を読めないので、${shown} がほかのノートを含むかを確かめられません（${String((e as Error)?.message || e)}）`);
        }
        for (const r of regs) {
            const rk = placeKey(r);
            if (rk === self) { continue; }
            if (placeWithin(key, rk) || placeWithin(rk, key)) {
                return no('INVALID', placeWithin(key, rk) ? 'contains-note' : 'inside-note', `${shown} は登録したノート（${r}）${placeWithin(key, rk) ? 'を含む' : 'の中の'}フォルダなので、リンクしたフォルダにしません（リンクから、そのノートの台帳・資産を書けてしまう）`);
            }
        }
    }
    return null;
}

/**
 * note の台帳に登録したリンクしたフォルダの先（folderLink の folderPath）を書ける所にする: 今あるふつうのフォルダ（画面の resolveFolderRoot と
 * 同じ — 壊れたリンクは NOT_FOUND）で、リンクしてよい所（folderPlaceProblem の use: 'link' — note のフォルダ自身・祖先・子孫・ホーム・
 * 秘密の置き場・~/Library・システムのフォルダ・ほかのノートなどは、画面でリンクしてあっても plugin は書かない — 2026-12-16 見直し 3 / C）。
 * 返すのは登録したパス（path.resolve）
 */
export async function requireLinkedFolderRoot(
    noteDir: string, folderPath: unknown, what: string, registeredNotes?: (() => string[] | Promise<string[]>) | null,
): Promise<string> {
    if (typeof folderPath !== 'string' || !folderPath || !path.isAbsolute(folderPath)) {
        throw new ToolError('NOT_FOUND', `${what} のリンク先がありません（台帳の folderPath が無い）`, { noteDir });
    }
    let st: fs.Stats;
    try { st = fs.statSync(folderPath); } catch {
        throw new ToolError('NOT_FOUND', `${what} のリンク先のフォルダが見つかりません（${folderPath} — 壊れたリンク。Fractal の画面で付け直してください）`, { absPath: folderPath });
    }
    if (!st.isDirectory()) { throw new ToolError('NOT_FOUND', `${what} のリンク先がフォルダではありません: ${folderPath}`, { absPath: folderPath }); }
    const problem = await folderPlaceProblem(folderPath, { use: 'link', noteDir, registeredNotes });
    if (problem) {
        throw new ToolError(problem.code === 'NOT_FOUND' ? 'NOT_FOUND' : 'OUTSIDE_NOTES', `${what} のリンク先には書きません: ${problem.message}`,
            { absPath: folderPath, noteDir, reason: problem.reason });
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
