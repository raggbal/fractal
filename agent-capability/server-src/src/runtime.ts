/**
 * runtime.ts — 書き込み系 tool の共通の実行枠。
 *
 * - 1 本ずつ（serialized）・tmp + rename（withAtomicWrites）で実行する。書いたものは記録し（WriteJournal）、途中で失敗したら戻す —
 *   前からあったファイルは書く前の中身へ・この操作が作ったファイル / フォルダは消す（記録に無いもの — 同じ時に画面・同期が作ったファイル —
 *   には触らない。2026-12-15 レビュー 1 / 2: 前は失敗の後に「前に無かったファイル」を全部消し、書き換えた台帳・.out・md は戻さなかった）
 * - 書く共通の口の見張り（guard の withAtomicWrites — 2026-12-16 見直し A / B）: その呼び出しが最後に読んだ・書いた中身（読んでいなければ
 *   この枠の最初の走査の中身）と、書く直前の disk が違えば CONFLICT（記録から戻す）。秘密の置き場のファイルは note に入れない（INVALID）
 * - ゴミ箱は 2 段（2026-12-16 見直し 1）: 呼び出しの間は同じフォルダの保留の名前（.fractal-sync-<16 進>.tmp — 同期・後始末・画面のフォルダ
 *   ビューが見ない名前）へ rename するだけ（記録に載る — 途中で失敗したら元の所へ戻る）。全部通ってから元の名前に戻して OS のゴミ箱へ
 *   （前は途中で OS のゴミ箱へ移し、その後の失敗で戻せなかった。試験のゴミ箱 FRACTAL_TRASH_DIR も、本物と同じく記録の外で移す）
 * - 実行の前後で Notes フォルダを走査し、変わった / できた / ゴミ箱へ移したファイルを返す（JSON の changed / created / trashed）。リンクした
 *   フォルダ（Notes フォルダでない root）は、画面のフォルダビューと同じく隠しのフォルダを数えない（「隠しファイルを表示」でないとき —
 *   .venv などの大きな隠しのフォルダで、ふつうの改名ができなかった。見直し 11）
 * - destructive な操作は、その操作で新たに孤児になった実体（cleanup-core の判定）をゴミ箱へ移す
 *   （UI の Cleanup と MCP の doctor が「孤児 0」で一致する状態を保つ — AC-2）。spec 20261207-1323-cleanup-reference-safety（CU-05 / D7）:
 *   消すのは、操作が書き換える前に ctx.release で申告した「消す・外す項目が持っていた物」のうち、操作の後で孤児になったものだけ
 *   （同じ時にほかの所 — UI の保存・同期 — で増えた孤児は消さない）。前後どちらかの走査が数えきれなければ何も消さず、理由を返す
 *   （autoTrashSkipped）
 * - dryRun は Notes フォルダの写し（md / .out / .canvas / outline.note と HTML・CSS は中身ごと、画像・添付は空の同名ファイル、空のフォルダも）の
 *   上で同じ処理を同じ見張りの下で走らせ、何が変わるかだけを返す（本物には触らない）
 */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as crypto from 'node:crypto';
import { NotesFileManager } from '../../../src/shared/notes-file-manager';
import { scanNoteCleanup } from '../../../src/shared/cleanup-core';
import { collectReferencesFrom, crossNoteCensusOptions, setCrossNotePathView } from '../../../src/shared/note-references';
import type { NoteReferenceCensus, CensusOptions } from '../../../src/shared/note-references';
import { FOLDER_VIEW_STATE_SIDECAR, readFolderViewShowHidden } from '../../../src/shared/folderview-state';

// spec 20261207-1323-cleanup-reference-safety D1 / D3 / D7: 登録した note の一覧の口（server.mjs が fractal_list_folders と同じ登録簿で置く）。
// 後始末（orphanPaths・NotesFileManager の削除・移動 — notes-asset-mover.cleanupSources）と doctor が、ほかの note からの In-App リンク・
// ../<note>/… のパスを UI の Clean Unused Files と同じに数える
export { setRegisteredNotesProvider } from '../../../src/shared/note-references';
import { getRegisteredNotesProvider } from '../../../src/shared/note-references';

/** 登録した note の一覧の口（fractal_list_folders と同じ登録簿 — server.mjs が置く。無ければ null — unit の試験など） */
export function registeredNotesProvider(): (() => string[] | Promise<string[]>) | null {
    return getRegisteredNotesProvider();
}
import { isCssFileName, isHtmlFileName } from '../../../src/shared/html-asset-transfer';
import { VIEWER_SIZE_LIMIT } from '../../../src/shared/viewer-target';
import { ToolError, WriteJournal, hashOfFile, pathKey, serialized, withAtomicWrites } from './guard';
import { moveToOsTrash, requireTrash, trashBackend } from './trash';

// .canvas（spec 20261201-1713-canvas）も中身を持つ台帳の 1 つ: changed に中身の変化（rename の title など）を出し、
// dryRun の写しにも中身ごと入れる（空にすると複製・移動が画像を運ばない別の結果になる）
const META_EXT = new Set(['.out', '.md', '.markdown', '.note', '.json', '.canvas']);
const SKIP_DIRS = new Set(['.git', 'node_modules']);
const MAX_ENTRIES = 50_000;

interface Snapshot { meta: Map<string, string | null>; other: Set<string> }

/**
 * 1 つの root の走り方（Notes フォルダは隠しのフォルダも見る — 後始末も見る。リンクしたフォルダは画面のフォルダビューと同じく、「隠しファイルを
 * 表示」でなければ隠しのフォルダを見ない — ops もそこには書けない）
 */
interface WalkOpts { skipHidden: boolean; label: string }
function walkOptsOf(root: string): WalkOpts {
    const isNote = fs.existsSync(path.join(root, 'outline.note'));
    if (isNote) { return { skipHidden: false, label: 'Notes フォルダ' }; }
    return { skipHidden: !readFolderViewShowHidden(root), label: 'リンクしたフォルダ' };
}

function walk(root: string, o: WalkOpts, onFile: (abs: string) => void, onDir?: (abs: string) => void): void {
    let count = 0;
    const rec = (dir: string) => {
        let ents: fs.Dirent[];
        try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
        for (const e of ents) {
            // 隠しのフォルダ（.venv など — 中が多い）は数えない。隠しのファイル（.env など — md・キャンバスが指すことがある）は数えて写す
            if (o.skipHidden && e.name.startsWith('.') && e.isDirectory()) { continue; }
            if (++count > MAX_ENTRIES) {
                throw new ToolError('INVALID',
                    `${o.label}のファイルが多すぎます（${MAX_ENTRIES} 件超 — .git・node_modules${o.skipHidden ? '・隠しのフォルダ' : ''}は数えません）: ${root}。書く前と後を比べられないので書きません（中を分けるか、Fractal の画面で操作してください）`,
                    { root, max: MAX_ENTRIES, kind: o.label });
            }
            const abs = path.join(dir, e.name);
            if (e.isDirectory()) {
                if (!SKIP_DIRS.has(e.name)) {
                    if (onDir) { onDir(abs); }
                    rec(abs);
                }
            } else if (e.isFile()) { onFile(abs); }
        }
    };
    rec(root);
}

/**
 * 中身を持つ台帳か（changed に中身の変化を出し、dryRun の写しにも中身ごと入れる）。outline.relations（DB リンクのつながり — spec
 * 20261215-2351-mcp-database-gantt）も: 空にすると dryRun の写しで「壊れて読めない」になり、本番と違う結果になる
 */
function isMeta(abs: string): boolean {
    const base = path.basename(abs);
    return META_EXT.has(path.extname(abs).toLowerCase()) || base === 'outline.note' || base === 'outline.relations';
}

function snapshot(roots: string[]): Snapshot {
    const meta = new Map<string, string | null>();
    const other = new Set<string>();
    for (const r of roots) {
        walk(r, walkOptsOf(r), (abs) => {
            if (path.basename(abs).includes('.fractal-tmp-')) { return; }
            if (isMeta(abs)) { meta.set(abs, hashOfFile(abs)); } else { other.add(abs); }
        });
    }
    return { meta, other };
}

export interface FileChange { absPath: string; contentHash: string | null }
export interface Changes { changed: FileChange[]; created: FileChange[]; removed: string[] }

function diff(a: Snapshot, b: Snapshot, trashed: Set<string>): Changes {
    const changed: FileChange[] = [];
    const created: FileChange[] = [];
    const removed: string[] = [];
    for (const [p, h] of b.meta) {
        if (!a.meta.has(p)) { created.push({ absPath: p, contentHash: h }); } else if (a.meta.get(p) !== h) { changed.push({ absPath: p, contentHash: h }); }
    }
    for (const p of b.other) { if (!a.other.has(p)) { created.push({ absPath: p, contentHash: null }); } }
    for (const p of a.meta.keys()) { if (!b.meta.has(p) && !trashed.has(p)) { removed.push(p); } }
    for (const p of a.other) { if (!b.other.has(p) && !trashed.has(p)) { removed.push(p); } }
    const byPath = (x: FileChange, y: FileChange) => x.absPath.localeCompare(y.absPath);
    return { changed: changed.sort(byPath), created: created.sort(byPath), removed: removed.sort() };
}

/**
 * 孤児（cleanup-core の正典 scanNoteCleanup。ほかの登録した note からの参照も数える — UI の Clean Unused Files と同じ）。数えきれない note
 * （読めない台帳・.out・canvas・md、古い置き方、ほかの note を読めない など — spec 20261207-1323-cleanup-reference-safety D4）と、
 * 走査そのものの失敗は null（呼ぶ側は自動のゴミ箱移動をやめる = fail closed。空の Set を返すと、操作の後の孤児が全部「新しい孤児」に
 * 見えて消える — CEN-02 / CU-01 / CU-05）
 */
async function orphanPaths(root: string): Promise<{ set: Set<string> | null; reasons: string[] }> {
    try {
        // ほかの登録した note からの参照（UI の Clean Unused Files と同じ — D1 / D3）。集められなければ数えきれない（fail closed）
        let cross: Pick<CensusOptions, 'externalInAppLinks' | 'extraRefs'>;
        try {
            cross = await crossNoteCensusOptions(root);
        } catch (e) {
            return { set: null, reasons: [`other-notes-unreadable: ${String((e as Error)?.message || e)}`] };
        }
        const scan = await scanNoteCleanup(root, cross);
        if (scan.skipped.length > 0) {
            return { set: null, reasons: scan.skipped.map((p) => `${p.kind}: ${path.relative(root, p.path) || '.'}${p.detail ? ` (${p.detail})` : ''}`) };
        }
        return { set: new Set(scan.candidates.map((c) => path.resolve(c.absPath))), reasons: [] };
    } catch (e) {
        return { set: null, reasons: [`scan-failed: ${String((e as Error)?.message || e)}`] };
    }
}

/** ctx.release で申告された「消す・外す項目が持っていた物」（note の work パスごと。exact は畳んだ絶対パス） */
interface Claims { censuses: NoteReferenceCensus[]; exact: Set<string> }

/** macOS・Windows は名前の大文字小文字・NFC / NFD を区別しない（正典 note-references の referenceKey と同じ畳み方） */
const FOLD_NAMES = process.platform === 'darwin' || process.platform === 'win32';
function foldPath(p: string): string {
    const r = path.resolve(p);
    return FOLD_NAMES ? r.normalize('NFC').toLowerCase() : r;
}

export interface WriteCtx {
    dryRun: boolean;
    /** ゴミ箱へ移す（呼び出しの間は保留の名前へ — 全部通ってから OS のゴミ箱へ。dryRun では写しの上で消して記録だけ） */
    trash(absPath: string): Promise<void>;
    /** 引数のパス（本物）→ 実際に操作するパス（dryRun では写し） */
    p(absPath: string): string;
    /**
     * spec 20261207-1323 CU-05: この操作で消す・外す項目が持っている物を、書き換える前に申告する（noteDir は操作するパス）。
     * sources = 項目のファイル（md・.out・canvas・HTML）・outNodes = 消す .out の node・refs = 項目が直に指すファイル。transitive（既定）は
     * そこからたどれるもの（page md の画像・サブページ・HTML の参照先 — 正典 collectReferencesFrom。リンクの先は入れない）も。
     * transitive: false は refs だけ（別の note へ運んだもの — 運ばなかった物は消さない）。destructive の後始末は、申告した物のうち
     * 操作の後で孤児になったものだけをゴミ箱へ移す（申告の無い note では何も消さない）
     */
    release(noteDir: string, what: { sources?: string[]; refs?: string[]; outNodes?: Array<{ outPath: string; node: unknown }>; transitive?: boolean }): void;
}

/** 全部通ったのに OS のゴミ箱へ移せなかったもの（元の所 — 埋まっていれば空いた名前 — に戻した。keptAt = 今ある所） */
export interface TrashFailure { absPath: string; keptAt: string | null; error: string }

export interface WriteOutcome<T> {
    result: T;
    changes: Changes;
    trashed: string[];
    dryRun: boolean;
    /** 数えきれなかったので、新しい孤児をゴミ箱へ移さなかった note と理由（spec 20261207-1323 D4 — 黙って省かない） */
    autoTrashSkipped: Array<{ noteDir: string; reasons: string[] }>;
    /** 全部通ったのに OS のゴミ箱へ移せなかったもの（ゴミ箱の 2 段目 — 見える所に戻して知らせる） */
    trashFailed: TrashFailure[];
}

/**
 * 写しに中身ごと入れるか。md / .out / .canvas / outline.note / .json と、HTML・CSS（spec 20261119-1746 D5: 使われている HTML が
 * 参照する画像・ファイルは使用中 = cleanup-core が中を読む。空にすると dryRun の trashed / created が本番とずれる）。
 * HTML・CSS は共有の関数が中を読む大きさ（VIEWER_SIZE_LIMIT）まで（それより大きいものは本番でも読まれない）
 */
function keepsBody(abs: string): boolean {
    if (isMeta(abs)) { return true; }
    if (!isHtmlFileName(abs) && !isCssFileName(abs)) { return false; }
    try { return fs.statSync(abs).size <= VIEWER_SIZE_LIMIT; } catch { return false; }
}

/** 写しを作る: keepsBody は中身ごと、それ以外は空の同名ファイル。フォルダは空でも作る（空のフォルダへの複製・移動が本番と同じに通る — 見直し 12） */
function makeSandbox(roots: string[]): Map<string, string> {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'fractal-dryrun-'));
    const map = new Map<string, string>();
    roots.forEach((r, i) => {
        const dst = path.join(base, String(i), path.basename(r));
        fs.mkdirSync(dst, { recursive: true });
        walk(r, walkOptsOf(r), (abs) => {
            const rel = path.relative(r, abs);
            const to = path.join(dst, rel);
            fs.mkdirSync(path.dirname(to), { recursive: true });
            if (keepsBody(abs)) { fs.copyFileSync(abs, to); } else { fs.writeFileSync(to, ''); }
        }, (abs) => { fs.mkdirSync(path.join(dst, path.relative(r, abs)), { recursive: true }); });
        // リンクしたフォルダの「隠しファイルを表示」の印（隠しのファイル — 走査は飛ばす）も写す（写しの上の操作が本物と同じ見え方になる）
        const sidecar = path.join(r, FOLDER_VIEW_STATE_SIDECAR);
        if (!fs.existsSync(path.join(r, 'outline.note')) && fs.existsSync(sidecar)) { try { fs.copyFileSync(sidecar, path.join(dst, FOLDER_VIEW_STATE_SIDECAR)); } catch { /* 無くても既定（隠さない）で写る */ } }
        map.set(path.resolve(r), dst);
    });
    return map;
}

function mapper(map: Map<string, string>, reverse: boolean): (p: string) => string {
    const pairs = [...map.entries()].map(([a, b]) => (reverse ? [b, a] : [a, b]) as [string, string])
        .sort((x, y) => y[0].length - x[0].length);
    return (p: string) => {
        const abs = path.resolve(p);
        for (const [from, to] of pairs) {
            if (abs === from || abs.startsWith(from + path.sep)) { return to + abs.slice(from.length); }
        }
        return p;
    };
}

function mapDeep(v: unknown, f: (s: string) => string): unknown {
    if (typeof v === 'string') { return path.isAbsolute(v) ? f(v) : v; }
    if (Array.isArray(v)) { return v.map((x) => mapDeep(x, f)); }
    if (v && typeof v === 'object') {
        // 鍵はそのまま写す（`o[k] = …` だと "__proto__" の鍵が prototype の setter に消える — fractal_canvas の ref の名前など。レビュー 8）
        return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, mapDeep(x, f)]));
    }
    return v;
}

// ─── ゴミ箱の 2 段（2026-12-16 見直し 1）──────────────────

/** ゴミ箱へ移す前に置いた保留（original = 元の所・staged = 保留の名前・at = その rename の記録の番号） */
interface StagedTrash { original: string; staged: string; at: number }

function lexists(p: string): boolean {
    try { fs.lstatSync(p); return true; } catch { return false; }
}

/** 同じフォルダの、まだ無い保留の名前（.fractal-sync-<16 進>.tmp — 同期は中身ごと送らず、後始末・画面のフォルダビューも見ない） */
function stageNameIn(dir: string): string {
    for (;;) {
        const p = path.join(dir, `.fractal-sync-${crypto.randomBytes(8).toString('hex')}.tmp`);
        if (!lexists(p)) { return p; }
    }
}

/** 1 段目: 保留の名前へ rename（withAtomicWrites の中 — 差し替えた renameSync が記録に載せる。失敗したら記録から元の所へ戻る） */
function stageForTrash(abs: string, journal: WriteJournal): StagedTrash {
    const original = path.resolve(abs);
    const staged = stageNameIn(path.dirname(original));
    const at = journal.length;
    fs.renameSync(original, staged);
    return { original, staged, at };
}

/** from を to へ（to が無いときだけ — ファイルは hard link で取られていないことを確かめて作る。作れない所は無いのを確かめて rename） */
function renameNoClobber(from: string, to: string): void {
    let isDir = false;
    try { isDir = fs.lstatSync(from).isDirectory(); } catch { /* 下で rename が失敗する */ }
    if (!isDir) {
        try {
            fs.linkSync(from, to);
            fs.unlinkSync(from);
            return;
        } catch (e) {
            if ((e as NodeJS.ErrnoException).code === 'EEXIST') { throw e; }
        }
    }
    if (lexists(to)) { throw Object.assign(new Error(`${to} はもうあります`), { code: 'EEXIST' }); }
    fs.renameSync(from, to);
}

/** ゴミ箱へ移せなかったものを見える所へ戻す（元の所 — 埋まっていれば「名前 (2)」など）。戻した所（戻せなければ null） */
function restoreVisible(cur: string, original: string): string | null {
    if (!lexists(cur)) { return lexists(original) ? original : null; }
    const dir = path.dirname(original);
    const ext = path.extname(original);
    const stem = path.basename(original, ext);
    for (let i = 1; i < 1000; i++) {
        const to = i === 1 ? original : path.join(dir, `${stem} (${i})${ext}`);
        try { renameNoClobber(cur, to); return to; } catch { /* 次の名前 */ }
    }
    return cur;
}

/**
 * 2 段目（全部通ってから — 記録の外。本物の OS のゴミ箱と同じく、試験の FRACTAL_TRASH_DIR も記録に載らない）: 保留を元の名前・元の所に戻して
 * OS のゴミ箱へ（Finder の「戻す」で元の所へ）。元の所がもう埋まっている（同じ呼び出しで同じ名前を作った）・元のフォルダごと保留にしたなどは、
 * 保留の隣の入れ物に元の名前で置いてから移す。移せなければ見える所に戻して知らせる（隠したままにしない）
 */
async function finalizeTrash(staged: StagedTrash[], journal: WriteJournal): Promise<TrashFailure[]> {
    const failed: TrashFailure[] = [];
    for (const s of staged) {
        const cur = journal.followRenames(s.staged, s.at + 1);
        if (!lexists(cur)) { failed.push({ absPath: s.original, keptAt: null, error: `ゴミ箱へ移す前の保留（${cur}）が見つかりません` }); continue; }
        let target = cur;
        let holder: string | null = null;
        try {
            if (!lexists(s.original) && fs.existsSync(path.dirname(s.original))) {
                renameNoClobber(cur, s.original);
                target = s.original;
            } else {
                holder = stageNameIn(path.dirname(cur));
                fs.mkdirSync(holder);
                target = path.join(holder, path.basename(s.original));
                fs.renameSync(cur, target);
            }
            await moveToOsTrash(target);
            if (holder) { try { fs.rmdirSync(holder); } catch { /* 中に何か残った — そのまま */ } }
        } catch (e) {
            const keptAt = restoreVisible(target, s.original);
            if (holder) { try { fs.rmdirSync(holder); } catch { /* 空でない */ } }
            failed.push({ absPath: s.original, keptAt, error: String((e as Error)?.message || e) });
        }
    }
    return failed;
}

/**
 * 書き込み系 tool の実行枠。
 * @param roots      触る Notes フォルダ（別 note への移動なら 2 つ）
 * @param destructive true なら、その操作で新たに孤児になった実体をゴミ箱へ移す（ゴミ箱が無ければ書く前に拒否）
 * @param args       実処理に渡す引数。中の絶対パス（Notes フォルダの中のもの）は dryRun では写しのパスに置き換えて渡す
 * @param fn         実処理。args 以外から作るパスは ctx.p() を通す（dryRun で写しに向けるため）
 */
export function runWrite<A, T>(
    opts: { roots: string[]; dryRun?: boolean; destructive?: boolean },
    args: A,
    fn: (a: A, ctx: WriteCtx) => Promise<T> | T,
): Promise<WriteOutcome<T>> {
    return serialized(async () => {
        const roots = [...new Set(opts.roots.map((r) => path.resolve(r)))];
        const dryRun = !!opts.dryRun;
        const trashedReal = new Set<string>();
        const staged: StagedTrash[] = [];
        const claims = new Map<string, Claims>();
        const autoTrashSkipped: Array<{ noteDir: string; reasons: string[] }> = [];
        let toReal: (p: string) => string = (p) => p;
        let toWork: (p: string) => string = (p) => p;
        let workRoots = roots;
        let sandboxBase: string | null = null;
        if (dryRun) {
            const map = makeSandbox(roots);
            sandboxBase = path.dirname(path.dirname([...map.values()][0]));
            toWork = mapper(map, false);
            toReal = mapper(map, true);
            workRoots = roots.map((r) => map.get(r)!);
        } else if (opts.destructive) {
            requireTrash(); // 書き始める前に、消すための手段があるかを確かめる（無ければ何も書かない）
        }
        const journal = new WriteJournal();
        const ctx: WriteCtx = {
            dryRun,
            p: toWork,
            trash: async (absPath: string) => {
                if (!fs.existsSync(absPath)) { return; }
                if (dryRun) {
                    fs.rmSync(absPath, { recursive: true, force: true });
                } else {
                    requireTrash();   // 移す手段が無ければ、ここで断る（前と同じ — 呼び出しは失敗して記録から戻る）
                    staged.push(stageForTrash(absPath, journal));
                }
                trashedReal.add(path.resolve(toReal(absPath)));
            },
            release: (noteDir, what) => {
                const root = path.resolve(noteDir);
                const c = claims.get(root) ?? { censuses: [], exact: new Set<string>() };
                claims.set(root, c);
                for (const r of what.refs ?? []) { c.exact.add(foldPath(r)); }
                if (what.transitive === false) { return; }
                c.censuses.push(collectReferencesFrom(root, { sources: what.sources, refs: what.refs, outNodes: what.outNodes }));
            },
        };
        const prevTrash = NotesFileManager.trashImpl;
        NotesFileManager.trashImpl = async (absPath) => { await ctx.trash(absPath); };
        // dryRun: ほかの note からの参照は本物の登録簿・本物の note から集め、写しのパスに直して数える（写しの note は登録簿に無い）
        const prevView = dryRun ? setCrossNotePathView({ toReal, toWork }) : null;
        try {
            const before = snapshot(workRoots);
            // 見張りの基準（この呼び出しが読まずに書くファイルは、最初の走査の中身と比べる — 2026-12-16 見直し A）
            const baseline = new Map<string, string | null>();
            for (const [p, h] of before.meta) { baseline.set(pathKey(p), h); }
            const orphansBefore = opts.destructive ? await Promise.all(workRoots.map(orphanPaths)) : [];
            const run = async () => {
                const r = await fn(mapDeep(args, toWork) as A, ctx);
                if (opts.destructive) {
                    // この操作で新たに孤児になった実体（page md / 画像 / 添付 / subpage）のうち、消した・外した項目が持っていた物だけを
                    // ゴミ箱へ（既存の孤児・ほかの所で増えた孤児は触らない — CU-05）。前後どちらかの走査が数えきれなかった note では
                    // 何も消さず、理由を返す（fail closed — spec 20261207-1323 D4）
                    for (let i = 0; i < workRoots.length; i++) {
                        const c = claims.get(workRoots[i]);
                        if (!c) { continue; }
                        const before = orphansBefore[i];
                        const after = before.set ? await orphanPaths(workRoots[i]) : before;
                        if (!before.set || !after.set) {
                            autoTrashSkipped.push({ noteDir: toReal(workRoots[i]), reasons: after.reasons.length ? after.reasons : before.reasons });
                            continue;
                        }
                        for (const p of after.set) {
                            if (before.set.has(p)) { continue; }
                            if (c.exact.has(foldPath(p)) || c.censuses.some((x) => x.isReferencedSameFile(p))) { await ctx.trash(p); }
                        }
                    }
                }
                return r;
            };
            let result: T;
            try {
                // workRoots: symlink の先へ書くのは Notes フォルダの中を指すときだけ（外を指す台帳・.out・md には書かない — OUTSIDE_NOTES）。
                // dryRun も同じ見張りの下で（秘密の置き場・上限で本番が断るものは dryRun でも断る — 写しの記録は捨てる）
                result = await withAtomicWrites(run, dryRun ? new WriteJournal() : journal, workRoots, { baseline: (k) => baseline.get(k) });
            } catch (e) {
                // 途中で失敗したら、この操作が書いたものを記録から戻す（監査 B-12・2026-12-15 レビュー 1 / 2）: 前からあったファイル（台帳・.out・
                // md・キャンバス）は書く前の中身へ、この操作が作ったファイル（作ったキャンバス・page md・写した画像・添付）とフォルダは消す。ゴミ箱へ
                // 移す保留も元の所へ（OS のゴミ箱へはまだ移していない — trashed: []）。記録に無いもの（同じ時に画面が貼った画像など）には
                // 触らない。戻せなかったものはわけを返す（rollbackFailed — 黙って残さない）
                if (!dryRun) {
                    const failed = journal.rollback();
                    const undone = staged.map((s) => s.original);
                    const extra: Record<string, unknown> = {
                        ...(undone.length ? { trashed: [], trashUndone: undone } : {}),
                        ...(failed.length ? { rollbackFailed: failed } : {}),
                    };
                    if (failed.length) { console.error('[fractal-mcp] rollback failed:', failed); }
                    if (e instanceof ToolError) { e.details = { ...e.details, ...extra }; }
                    else if (Object.keys(extra).length) {
                        console.error('[fractal-mcp]', e);
                        throw new ToolError('FAILED', String((e as Error)?.message || e), extra);
                    }
                }
                throw e;
            }
            // 全部通った — 保留を OS のゴミ箱へ（2 段目。移せなかったものは見える所に戻して trashFailed で知らせる）
            const trashFailed = dryRun ? [] : await finalizeTrash(staged, journal);
            for (const f of trashFailed) { trashedReal.delete(f.absPath); }
            const after = snapshot(workRoots);
            const ch = diff(before, after, new Set([...trashedReal].map(toWork)));
            const changes: Changes = {
                changed: ch.changed.map((c) => ({ absPath: toReal(c.absPath), contentHash: c.contentHash })),
                created: ch.created.map((c) => ({ absPath: toReal(c.absPath), contentHash: c.contentHash })),
                removed: ch.removed.map(toReal),
            };
            return {
                result: (dryRun ? mapDeep(result, toReal) : result) as T,
                changes,
                trashed: [...trashedReal].sort(),
                dryRun,
                autoTrashSkipped,
                trashFailed,
            };
        } finally {
            NotesFileManager.trashImpl = prevTrash;
            if (dryRun) { setCrossNotePathView(prevView); }
            if (sandboxBase) { try { fs.rmSync(sandboxBase, { recursive: true, force: true }); } catch { /* 片付け失敗は無視 */ } }
        }
    });
}

/** dryRun の返り値に付ける注意（本物で消すにはゴミ箱が要る） */
export function dryRunNote(destructive: boolean): Record<string, unknown> {
    const note: Record<string, unknown> = { dryRunNote: '書き込んでいません。Notes フォルダの写しで同じ処理を走らせた結果です（画像・添付は中身なしの同名ファイルで代用。HTML・CSS は中身ごと。新しく採番される nodeId / pageId / itemId は本番では別の値になります）。' };
    if (destructive && !trashBackend()) { note.trashWarning = 'この環境では OS のゴミ箱が使えないため、本番では TRASH_UNAVAILABLE で拒否されます。'; }
    return note;
}
