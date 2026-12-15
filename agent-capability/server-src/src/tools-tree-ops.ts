/**
 * tools-tree-ops.ts — ツリー・md の付け替え・daily の op（spec 20261216-0102-mcp-remaining-parity D1 / D2 / D6 / D7 / ADR-0022 / ADR-0012）
 *
 * - fractal_tree: set-color（色）/ set-favorite（お気に入り）/ set-collapsed（フォルダの開閉）/ set-note-title（ノートの名前）/ move-items（まとめて
 *   動かす）/ import（外のファイル・md（画像ごと）・フォルダをツリーへ）/ link-folder・relink-folder（folderLink を足す / 付け替える）
 * - fractal_attach: relink（ツリーの項目 ⇄ ノードの添付 ⇄ md のリンクの付け替え — 添付・md / page / subpage・キャンバス）/ duplicate-link（md のリンクの
 *   Duplicate — 実体ごと）/ drawio（draw.io のひな形）/ canvas-title（md のキャンバスのカードの名前 → キャンバスの題）/ inapp-link（In-App リンクを作る）
 * - fractal_add: daily（日のノート — dailynotes.out の年 → 月 → 日）
 *
 * D1: 書く道は画面と同じ正典の関数だけ（notes-message-handler の D&D の受け口・NotesFileManager・md-link-ops・inapp-link-utils）。ここに残すのは
 * 引数を読んで確かめ、正典の関数を呼ぶ所と、md の editor の代わりに md のファイルへ書く所（md-link-ops.createMdLinkFileSender + md.insertBlock）だけ
 * （関数の中身を写さない — L-20261027-mcp-mirror-drift）。
 * D6: 書き込みは fractal_canvas と同じ決まり — expectedHash → CONFLICT・tmp に書いて rename（runWrite / atomicWriteFile）・失敗したら記録から戻す
 * （正典が false を返した・数が合わない・途中で投げた → ToolError → runWrite が journal から戻す）・一番上の引数も strict（server.mjs）・上限。
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';
import { NotesFileManager, dailyDateParts } from '../../../src/shared/notes-file-manager';
import {
    registerExternalDroppedUris, folderLinkAdd, folderLinkRelink, importTreeItemsIntoOutBatch, importMdLinksIntoOutBatch,
    treeItemToMdEditor, attachOutNodeFileToMd, importOutPageNodeToMd, importOutCanvasNodeToMd, attachMdFileLinkToMd, linkMdSubpageToMd,
    treeNodeAssetsRegister, registerSubpageFromMdCore, treeFileRegisterFromMdLink, syncCanvasLinkTitleCore,
} from '../../../src/shared/notes-message-handler';
import type { NotesSender, FolderLinkDeps, TreeBatchItem, OutNodeAsset } from '../../../src/shared/notes-message-handler';
import type { HtmlAssetOutcome } from '../../../src/shared/paste-asset-handler';
import { duplicateMdLinkEntity, createPlaceholderDrawio, drawioImageMarkdown, createMdLinkFileSender } from '../../../src/shared/md-link-ops';
import { buildCanvasSubpageLink, isCanvasLinkUrl, nodeCanvasIdOf } from '../../../src/shared/canvas-attachment';
import { FOLDER_IMPORT_MAX_FILES } from '../../../src/shared/folder-import';
import { resolveFilesDirForMd } from '../../../src/shared/flat-layout';
import { extractFirstH1, headingTextOf } from '../../../src/shared/md-h1-utils';
import { getRegisteredNotesProvider } from '../../../src/shared/note-references';
// @ts-ignore — CJS（webview と共用）。ツリーの色の名前（画面のパレットと同じ 20 色）
import paletteCjs from '../../../src/shared/notes-color-palette.js';
// @ts-ignore — CJS（webview と共用）。In-App リンク（fractal://）の作り方・md のリンクの形
import inAppLinkCjs from '../../../src/shared/inapp-link-utils.js';
// @ts-ignore — UMD（webview と共用）。ノードの文字の書式の印を外す（outliner の Copy In-App Link と同じ）
import outlinerCellCjs from '../../../src/webview/outliner-cell.js';
import {
    ToolError, assertInside, atomicWriteFile, checkExpectedHash, lockNote, requireAbs, requireDir, requireFile, requireNoteRoot, secretPathReason,
} from './guard';
import { MatchMode, Position, addNodeAt, firstLine, loadOut, pagePathOf, resolveNodeRef, saveOut } from './outdoc';
import { NoteStructureView, TreeItem, buildTree, flattenTree, readStructure, resolveTreeItem } from './notes';
import { MdPosition, insertBlock, resolveHeading } from './md';
import { runWrite } from './runtime';
import { finish, noteRootOfNotesDir, openFm, treePlacement } from './tools-write';

type Json = Record<string, unknown>;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const InAppLink: any = inAppLinkCjs;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const OutlinerCell: any = outlinerCellCjs;
const PALETTE: string[] = ((paletteCjs as { NOTES_COLOR_PALETTE?: Array<{ name: string }> }).NOTES_COLOR_PALETTE || []).map((p) => p.name);

/** 1 回に受ける項目・パスの数の上限（画面のまとめて運ぶ・取り込みの上限と同じ — FOLDER_IMPORT_MAX_FILES 2000） */
export const MAX_TREE_BATCH = FOLDER_IMPORT_MAX_FILES;
/** 名前（ノートの名前・キャンバスの題）の上限（fractal_canvas の title と同じ 1000 字） */
export const MAX_TREE_TITLE = 1000;
/** 日のノートに足す文字の上限（fractal_canvas の文字の欄と同じ 10 万字） */
export const MAX_DAILY_TEXT = 100_000;

/** 画面に知らせる sender の代わり（MCP には画面が無い — ツリーの送り直し・updateData・元の md のリンクを外したエコーは捨てる） */
const QUIET: NotesSender = { postMessage: () => undefined };

// ═══════════════════════════════════════════════════════════════════════════
// fractal_tree の新しい op
// ═══════════════════════════════════════════════════════════════════════════

export type TreeExtOp = 'set-color' | 'set-favorite' | 'set-collapsed' | 'set-note-title' | 'move-items' | 'import' | 'link-folder' | 'relink-folder';
export const TREE_EXT_OPS: ReadonlySet<string> = new Set<TreeExtOp>([
    'set-color', 'set-favorite', 'set-collapsed', 'set-note-title', 'move-items', 'import', 'link-folder', 'relink-folder',
]);

export interface TreeExtArgs {
    noteDir: string; op: TreeExtOp; item?: string; title?: string; parentFolder?: string; after?: string; position?: 'first' | 'last';
    color?: string | null; favorite?: boolean; collapsed?: boolean; items?: string[]; paths?: string[]; folderPath?: string;
    dryRun?: boolean; expectedHash?: string; match?: MatchMode;
}

/**
 * op ごとに使える欄（ほかの欄は INVALID — 黙って捨てない。fractal_attach の ATTACH_OP_KEYS と同じ。一番上の欄の綴りの違いは server.mjs の strictObject。
 * references/tree.md の表と同じ）
 */
const TREE_EXT_OP_KEYS: Record<TreeExtOp, readonly string[]> = {
    'set-color': ['item', 'color', 'match', 'dryRun', 'expectedHash'],
    'set-favorite': ['item', 'favorite', 'match', 'dryRun', 'expectedHash'],
    'set-collapsed': ['item', 'collapsed', 'match', 'dryRun', 'expectedHash'],
    'set-note-title': ['title', 'dryRun', 'expectedHash'],
    'move-items': ['items', 'parentFolder', 'after', 'position', 'match', 'dryRun', 'expectedHash'],
    'import': ['paths', 'parentFolder', 'after', 'position', 'match', 'dryRun', 'expectedHash'],
    'link-folder': ['folderPath', 'parentFolder', 'match', 'dryRun', 'expectedHash'],
    'relink-folder': ['item', 'folderPath', 'match', 'dryRun', 'expectedHash'],
};

function refuseUnknown(it: TreeItem, op: string): void {
    if (it.type !== 'unknown') { return; }
    throw new ToolError('INVALID', `「${it.title}」（${it.id}）はこの版の Fractal が知らない種類の項目です（新しい版の Fractal で作られた）。${op} はその版の Fractal でしてください`, { itemId: it.id, op });
}

function needItem(a: TreeExtArgs): string {
    if (!a.item) { throw new ToolError('INVALID', `${a.op} には item（項目の id / タイトル / 絶対パス）が必要です`); }
    return a.item;
}

export async function toolTreeExt(a: TreeExtArgs): Promise<Json> {
    // その op で使わない欄は断る（set-color に toNoteDir・title を渡しても黙って捨てない — 何も書かない）
    const allowed = TREE_EXT_OP_KEYS[a.op];
    if (!allowed) { throw new ToolError('INVALID', `unknown op: ${String(a.op)}`); }
    const extra = Object.keys(a).filter((k) => k !== 'op' && k !== 'noteDir' && (a as unknown as Record<string, unknown>)[k] !== undefined && !allowed.includes(k));
    if (extra.length) { throw new ToolError('INVALID', `op: "${a.op}" では ${extra.join(' / ')} は使えません（使える欄: noteDir / ${allowed.join(' / ')}）`, { op: a.op, unknownKeys: extra }); }
    const noteDir = noteRootOfNotesDir(requireAbs(a.noteDir, 'noteDir'), 'noteDir');
    // 書き始める前に引数を確かめる（何も書かずに断る）
    switch (a.op) {
        case 'set-color':
            needItem(a);
            if (a.color === undefined) { throw new ToolError('INVALID', `set-color には color（${PALETTE.join(' ')} — 外すなら null か "none"）が必要です`); }
            if (a.color !== null && a.color !== 'none' && PALETTE.indexOf(String(a.color)) < 0) {
                throw new ToolError('INVALID', `color は画面のパレットの名前（${PALETTE.join(' ')}）か null / "none"（色を外す）です: ${JSON.stringify(a.color)}`);
            }
            break;
        case 'set-favorite':
            needItem(a);
            if (typeof a.favorite !== 'boolean') { throw new ToolError('INVALID', 'set-favorite には favorite（true = お気に入りに足す / false = 外す）が必要です'); }
            break;
        case 'set-collapsed':
            needItem(a);
            if (typeof a.collapsed !== 'boolean') { throw new ToolError('INVALID', 'set-collapsed には collapsed（true = 閉じる / false = 開く）が必要です'); }
            break;
        case 'set-note-title':
            if (typeof a.title !== 'string') { throw new ToolError('INVALID', 'set-note-title には title（ノートの名前。"" = 外してフォルダ名に戻す）が必要です'); }
            if (a.title.length > MAX_TREE_TITLE) { throw new ToolError('INVALID', `title は ${MAX_TREE_TITLE} 字までです（${a.title.length} 字）`, { max: MAX_TREE_TITLE }); }
            break;
        case 'move-items':
            if (!Array.isArray(a.items) || a.items.length === 0) { throw new ToolError('INVALID', 'move-items には items（動かす項目の id / タイトル / 絶対パスの並び）が必要です'); }
            if (a.items.length > MAX_TREE_BATCH) { throw new ToolError('INVALID', `items は 1 回に ${MAX_TREE_BATCH} 個までです（${a.items.length} 個）`, { max: MAX_TREE_BATCH }); }
            break;
        case 'import':
            if (!Array.isArray(a.paths) || a.paths.length === 0) { throw new ToolError('INVALID', 'import には paths（取り込むファイル・md・フォルダの絶対パスの並び）が必要です'); }
            if (a.paths.length > MAX_TREE_BATCH) { throw new ToolError('INVALID', `paths は 1 回に ${MAX_TREE_BATCH} 個までです（${a.paths.length} 個）`, { max: MAX_TREE_BATCH }); }
            break;
        case 'link-folder':
        case 'relink-folder':
            if (a.op === 'relink-folder') { needItem(a); }
            if (!a.folderPath) { throw new ToolError('INVALID', `${a.op} には folderPath（リンクする実フォルダの絶対パス）が必要です`); }
            break;
        default:
            throw new ToolError('INVALID', `unknown op: ${String(a.op)}`);
    }
    const sources = a.op === 'import' ? a.paths!.map((p) => checkImportSource(requireAbs(p, 'paths'))) : [];
    const folderPath = a.op === 'link-folder' || a.op === 'relink-folder' ? checkLinkFolder(requireAbs(a.folderPath, 'folderPath')) : undefined;

    const out = await runWrite({ roots: [noteDir], dryRun: a.dryRun }, { noteDir }, async (x) => {
        const lock = checkExpectedHash(path.join(x.noteDir, 'outline.note'), a.expectedHash);
        const st = readStructure(x.noteDir);
        const fm = openFm(x.noteDir);
        const base = { op: a.op, noteDir: x.noteDir, outlineNotePath: path.join(x.noteDir, 'outline.note'), ...lockNote(lock) };
        switch (a.op) {
            case 'set-color': return { ...base, ...setColor(fm, st, a) };
            case 'set-favorite': return { ...base, ...setFavorite(fm, st, a) };
            case 'set-collapsed': return { ...base, ...setCollapsed(fm, st, a) };
            case 'set-note-title': {
                const before = st.noteTitle;
                // 正典 NotesFileManager.setNoteTitle（画面の名前の欄 — notesSetNoteTitle と同じ。"" = 外す）
                fm.setNoteTitle(String(a.title));
                return { ...base, noteTitle: fm.getNoteTitle(), rawNoteTitle: fm.getRawNoteTitle() ?? null, previousNoteTitle: before };
            }
            case 'move-items': return { ...base, ...moveItems(fm, st, a) };
            case 'import': return { ...base, ...importPaths(fm, st, a, sources) };
            case 'link-folder': return { ...base, ...await linkFolder(fm, st, a, folderPath!) };
            case 'relink-folder': return { ...base, ...await relinkFolder(fm, st, a, folderPath!) };
        }
        throw new ToolError('INVALID', `unknown op: ${String(a.op)}`);
    });
    return finish(out);
}

/** set-color — 画面の Set Color（正典 NotesFileManager.setItemColor — notesSetItemColor の case と同じ関数） */
function setColor(fm: NotesFileManager, st: NoteStructureView, a: TreeExtArgs): Json {
    const it = resolveTreeItem(st, needItem(a), { match: a.match, what: 'item' });
    refuseUnknown(it, a.op);
    const color = a.color === null || a.color === 'none' ? null : String(a.color);
    const previousColor = typeof st.items[it.id]?.color === 'string' ? st.items[it.id].color : null;
    const r = fm.setItemColor(it.id, color);
    if (r === 'invalid') { throw new ToolError('INVALID', `color は画面のパレットの名前（${PALETTE.join(' ')}）です: ${JSON.stringify(a.color)}`); }
    if (r === 'not-found') { throw new ToolError('NOT_FOUND', `item「${it.id}」が台帳にありません`, { itemId: it.id }); }
    return { itemId: it.id, type: it.type, title: it.title, color, previousColor };
}

/** set-favorite — 画面の ☆ Add to Favorites / ★ Unfavorite（正典 NotesFileManager.toggleFavorite — 今と違うときだけ） */
function setFavorite(fm: NotesFileManager, st: NoteStructureView, a: TreeExtArgs): Json {
    const it = resolveTreeItem(st, needItem(a), { match: a.match, what: 'item' });
    refuseUnknown(it, a.op);
    if (it.type === 'folder' || it.type === 'folderLink') {
        throw new ToolError('INVALID', `お気に入りにできるのは .out / md / キャンバス / 添付の項目です（画面と同じ — 「${it.title}」は ${it.type}）`, { itemId: it.id, type: it.type });
    }
    const now = fm.isFavorited(it.id);
    const want = !!a.favorite;
    if (now !== want) { fm.toggleFavorite(it.id); }
    return { itemId: it.id, type: it.type, title: it.title, favorite: want, unchanged: now === want, favorites: fm.getFavorites() };
}

/** set-collapsed — 画面のフォルダの ▶ / ▼（正典 NotesFileManager.toggleFolderCollapsed — 今と違うときだけ） */
function setCollapsed(fm: NotesFileManager, st: NoteStructureView, a: TreeExtArgs): Json {
    const it = resolveTreeItem(st, needItem(a), { match: a.match, what: 'item', types: ['folder'] });
    const now = !!st.items[it.id]?.collapsed;
    const want = !!a.collapsed;
    if (now !== want) { fm.toggleFolderCollapsed(it.id); }
    return { itemId: it.id, type: it.type, title: it.title, collapsed: want, unchanged: now === want };
}

/** フォルダ itemId が ancestorId の中（子孫）か */
function isInsideFolder(st: NoteStructureView, ancestorId: string, itemId: string): boolean {
    const stack = [...(st.items[ancestorId]?.childIds || [])];
    while (stack.length) {
        const id = stack.pop()!;
        if (id === itemId) { return true; }
        const it = st.items[id];
        if (it?.type === 'folder') { stack.push(...(it.childIds || [])); }
    }
    return false;
}

/**
 * move-items — 画面のツリーの複数選択の D&D（正典 NotesFileManager.moveItems — 1 回の保存で順を保って差し込む）。選んだフォルダの中のものも
 * 選んであれば外す（画面の webview と同じ — フォルダと一緒に動く）。index は抜く前の兄弟の並びの位置（正典の約束 — anchor で覚える）
 */
function moveItems(fm: NotesFileManager, st: NoteStructureView, a: TreeExtArgs): Json {
    const resolved: TreeItem[] = [];
    for (const ref of a.items!) {
        const it = resolveTreeItem(st, ref, { match: a.match, what: 'items' });
        if (!resolved.some((r) => r.id === it.id)) { resolved.push(it); }
    }
    // 選んだフォルダの中のもの（祖先も選んである）は外す（フォルダと一緒に動く — 画面と同じ）
    const ids = resolved.filter((it) => !resolved.some((o) => o.id !== it.id && o.type === 'folder' && isInsideFolder(st, o.id, it.id))).map((it) => it.id);
    // 置き場（parentFolder / after / position — 既定 last）。after は動かすものの外の項目
    let parentId: string | null = null;
    if (a.parentFolder !== undefined && a.parentFolder !== '' && a.parentFolder !== 'root') {
        parentId = resolveTreeItem(st, a.parentFolder, { match: a.match, what: 'parentFolder', types: ['folder'] }).id;
    }
    let afterId: string | null = null;
    if (a.after) {
        afterId = resolveTreeItem(st, a.after, { match: a.match, what: 'after' }).id;
        if (ids.includes(afterId)) { throw new ToolError('INVALID', 'after に動かす項目は指定できません（動かさない項目の直後に置く）'); }
        const pl = treePlacement(st, { after: a.after, parentFolder: a.parentFolder, match: a.match });
        parentId = pl.parentId;
    }
    for (const id of ids) {
        if (parentId && (parentId === id || isInsideFolder(st, id, parentId))) {
            throw new ToolError('INVALID', `フォルダ「${st.items[id]?.title ?? id}」を自分自身・自分の中のフォルダへは動かせません（何も動かしていません）`, { itemId: id });
        }
    }
    const sibs: string[] = (parentId ? st.items[parentId]?.childIds : st.rootIds) || [];
    const index = afterId ? sibs.indexOf(afterId) + 1 : (a.position === 'first' ? 0 : sibs.length);
    fm.moveItems(ids, parentId, index);
    const after = readStructure(fm.getMainFolderPath());
    const list: string[] = (parentId ? after.items[parentId]?.childIds : after.rootIds) || [];
    const missing = ids.filter((id) => !list.includes(id));
    if (missing.length) { throw new ToolError('FAILED', `動かせない項目がありました（何も動かしていません）: ${missing.join(', ')}`, { itemIds: missing }); }
    return { itemIds: ids, parentFolderId: parentId, index: list.indexOf(ids[0]) };
}

/**
 * import の 1 つの元を確かめる（書き始める前）: あるか・秘密の置き場（~/.ssh・.env など — symlink の先も）のものでないか。フォルダは中身も
 * （画面のフォルダの取り込みと同じ上限 — 2000 ファイル・深さ 20 — の中で、隠しファイル・symlink の先も見る）。取り込みで md・HTML が写した
 * 参照の元は、写した後に確かめる（assertNoSecretSources）
 */
function checkImportSource(abs: string): string {
    let st: fs.Stats;
    try { st = fs.statSync(abs); } catch { throw new ToolError('NOT_FOUND', `paths: 見つかりません: ${abs}`, { path: abs }); }
    if (!st.isFile() && !st.isDirectory()) { throw new ToolError('INVALID', `paths: ふつうのファイルかフォルダにしてください: ${abs}`, { path: abs }); }
    const secret = (p: string) => {
        const r = secretPathReason(p);
        if (r) {
            throw new ToolError('INVALID', `paths（${p}）は秘密の置き場（${r} — 鍵・クラウドの認証・.env など）のファイルなので note に写しません。写すと note の同期・共有に乗ります。本当に入れるなら、ユーザーが Fractal の画面から自分で入れてください`,
                { path: p, reason: 'secret-path', secret: r });
        }
    };
    secret(abs);
    if (st.isDirectory()) {
        let count = 0;
        const walk = (dir: string, depth: number) => {
            if (depth > 21) { return; }   // 正典の上限（深さ 20）を越えた所は取り込まれない（registerFolderIntoTree が断る）
            let ents: fs.Dirent[] = [];
            try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
            for (const e of ents) {
                if (++count > MAX_TREE_BATCH * 5) { return; }   // 数えるのは上限の内だけ（それより多いフォルダは正典が too many で断る）
                const p = path.join(dir, e.name);
                secret(p);
                if (e.isDirectory()) { walk(p, depth + 1); }
            }
        };
        walk(abs, 1);
    }
    return abs;
}

/** 正典が md・HTML の中の参照から写した元（copied）に秘密の置き場のファイルがあれば断る（写したものは runWrite が記録から消す） */
function assertNoSecretSources(copied: readonly string[], html: HtmlAssetOutcome[]): void {
    const all = [...copied, ...html.flatMap((h) => (h.result && Array.isArray(h.result.copied) ? h.result.copied : []))];
    for (const p of all) {
        const r = secretPathReason(p);
        if (r) {
            throw new ToolError('INVALID', `取り込んだ md・HTML の中から参照したファイル（${p}）は秘密の置き場（${r}）のものなので note に写しません（何も取り込んでいません）`,
                { path: p, reason: 'secret-path', secret: r });
        }
    }
}

/** 運んだ HTML の結果（fractal_attach と同じ形） */
function htmlField(html: HtmlAssetOutcome[]): Json {
    if (!html.length) { return {}; }
    const list = html.map((h) => ({ name: h.name, copied: h.result.copied.length, outside: h.result.outside, missing: h.result.missing, failed: h.result.failed, truncated: h.result.truncated }));
    const warn: string[] = [];
    for (const h of html) {
        if (h.result.outside.length) { warn.push(`${h.name} が参照している ${h.result.outside.length} 件はフォルダの外にあるため取り込んでいません（リンク・URL はそのまま）。`); }
        if (h.result.missing.length) { warn.push(`${h.name} が参照している ${h.result.missing.length} 件はファイルが見つからないため取り込んでいません。`); }
        if (h.result.failed.length) { warn.push(`${h.name} が参照している ${h.result.failed.length} 件をコピーできませんでした。`); }
        if (h.result.truncated) { warn.push(`${h.name} が参照しているファイルが多すぎるため、一部を取り込んでいません。`); }
    }
    return { html: list, ...(warn.length ? { htmlWarning: warn.join('\n') } : {}) };
}

/**
 * import — 画面のツリーへの D&D（エクスプローラー・Finder から — 正典 registerExternalDroppedUris: md = 画像・📎・subpage ごと note の直下へ・
 * フォルダ = ツリーのフォルダと中身（正典 folder-import の上限と HTML の扱い）・ほか = 添付の項目（HTML は参照先ごと）・.canvas = キャンバス）。
 * 置き場は parentFolder / after / position（既定 = ルートの先頭 — +file と同じ）。1 つでも取り込めなければ何も書かない
 */
function importPaths(fm: NotesFileManager, st: NoteStructureView, a: TreeExtArgs, sources: string[]): Json {
    const pl = treePlacement(st, { parentFolder: a.parentFolder, after: a.after, position: a.position ?? 'first', match: a.match });
    const before = new Set(Object.keys(fm.getStructure().items));
    const html: HtmlAssetOutcome[] = [];
    const mdCopied: string[] = [];
    const r = registerExternalDroppedUris(fm, sources.map((p) => pathToFileURL(p).href), pl.parentId, pl.index, QUIET, { htmlResults: html, mdCopied });
    assertNoSecretSources(mdCopied, html);
    if (r.failed.length > 0 || r.registered !== sources.length) {
        throw new ToolError('INVALID', `取り込めないものがありました（何も取り込んでいません）: ${r.failed.join(' / ') || '(理由不明)'}`, { failed: r.failed });
    }
    const st2 = readStructure(fm.getMainFolderPath());
    const tops = ((pl.parentId ? st2.items[pl.parentId]?.childIds : st2.rootIds) || []).filter((id: string) => !before.has(id));
    const added = flattenTree(buildTree(st2)).filter((it) => !before.has(it.id)).map((it) => ({ itemId: it.id, type: it.type, title: it.title, ...(it.absPath ? { absPath: it.absPath } : {}) }));
    return { registered: r.registered, itemIds: tops, items: added, parentFolderId: pl.parentId, ...htmlField(html) };
}

/** link-folder / relink-folder の実フォルダを確かめる（書き始める前）: フォルダか・秘密の置き場でないか（fractal_folder が中に書けるようになる） */
function checkLinkFolder(abs: string): string {
    requireDir(abs, 'folderPath');
    const r = secretPathReason(abs);
    if (r) {
        throw new ToolError('INVALID', `folderPath（${abs}）は秘密の置き場（${r} — 鍵・クラウドの認証など）なのでリンクしません（リンクすると中のファイルを Fractal から読み書きできるようになります）。本当にリンクするなら、ユーザーが Fractal の画面から自分でしてください`,
            { path: abs, reason: 'secret-path', secret: r });
    }
    return abs;
}

/** guardFolderSelection の断り（ADRL-0072 — 画面の知らせと同じわけ） */
const GUARD_REASON: Record<string, string> = {
    invalid: 'このフォルダはリンクできません（フォルダでない・読めない）',
    self: 'ノートのフォルダ自身はリンクできません',
    ancestor: 'ノートのフォルダを含む親のフォルダはリンクできません',
    descendant: 'ノートのフォルダの中のフォルダはリンクできません',
    duplicate: 'このフォルダはもうリンクしてあります',
};

/** 画面の folderLink の deps（フォルダを選ぶ画面の代わりに、渡したフォルダを選ぶ。知らせは集める） */
function folderLinkDepsFor(folderPath: string, notices: string[]): FolderLinkDeps {
    return {
        showOpenDialog: async () => [{ fsPath: folderPath }],
        showInputBox: async () => undefined,
        showErrorMessage: (m: string) => { notices.push(m); },
        showInformationMessage: (m: string) => { notices.push(m); },
        executeCommand: () => undefined,
        clipboardWriteText: () => undefined,
        uriFile: (p: string) => ({ fsPath: p }),
        t: () => undefined,
    };
}

/** link-folder — 画面の New link folder（正典 folderLinkAdd — 自己参照・重複の確かめ guardFolderSelection → registerFolderLink。置き場は parentFolder の末尾） */
async function linkFolder(fm: NotesFileManager, st: NoteStructureView, a: TreeExtArgs, folderPath: string): Promise<Json> {
    let parentId: string | null = null;
    if (a.parentFolder !== undefined && a.parentFolder !== '' && a.parentFolder !== 'root') {
        parentId = resolveTreeItem(st, a.parentFolder, { match: a.match, what: 'parentFolder', types: ['folder'] }).id;
    }
    const g = fm.guardFolderSelection(folderPath);
    if (!g.ok) { throw new ToolError('INVALID', `${GUARD_REASON[g.reason || 'invalid']}: ${folderPath}`, { reason: g.reason, folderPath }); }
    const notices: string[] = [];
    const id = await folderLinkAdd(fm, folderLinkDepsFor(folderPath, notices), QUIET, parentId);
    if (!id) { throw new ToolError('FAILED', `リンクできませんでした: ${notices.join(' / ') || folderPath}`, { folderPath }); }
    return { itemId: id, type: 'folderLink', title: path.basename(folderPath) || folderPath, folderPath, parentFolderId: parentId };
}

/** relink-folder — 画面の Re-link（正典 folderLinkRelink — 自分を除いて重複を確かめる） */
async function relinkFolder(fm: NotesFileManager, st: NoteStructureView, a: TreeExtArgs, folderPath: string): Promise<Json> {
    const it = resolveTreeItem(st, needItem(a), { match: a.match, what: 'item', types: ['folderLink'] });
    const g = fm.guardFolderSelection(folderPath, it.id);
    if (!g.ok) { throw new ToolError('INVALID', `${GUARD_REASON[g.reason || 'invalid']}: ${folderPath}`, { reason: g.reason, folderPath }); }
    const notices: string[] = [];
    const ok = await folderLinkRelink(fm, it.id, folderLinkDepsFor(folderPath, notices), QUIET);
    if (!ok) { throw new ToolError('FAILED', `付け替えられませんでした: ${notices.join(' / ') || folderPath}`, { folderPath }); }
    return { itemId: it.id, type: 'folderLink', title: it.title, folderPath, previousFolderPath: st.items[it.id]?.folderPath ?? null };
}

// ═══════════════════════════════════════════════════════════════════════════
// fractal_attach の新しい op
// ═══════════════════════════════════════════════════════════════════════════

export type AttachOp = 'relink' | 'duplicate-link' | 'drawio' | 'canvas-title' | 'inapp-link';
export const ATTACH_OPS: ReadonlySet<string> = new Set<AttachOp>(['relink', 'duplicate-link', 'drawio', 'canvas-title', 'inapp-link']);

/** 付け替えの元: ツリーの項目 / ノードの添付 / md のリンク */
export interface RelinkFrom { noteDir?: string; item?: string; note?: string; node?: string; asset?: 'file' | 'page' | 'canvas'; md?: string; href?: string }
/** 付け替えの先: ツリー / .out のノード / md */
export interface RelinkTo { tree?: string; parentFolder?: string; after?: string; position?: string; note?: string; parent?: string; md?: string; heading?: string; mdPosition?: MdPosition }

export interface AttachOpArgs {
    op: AttachOp;
    from?: RelinkFrom; to?: RelinkTo;
    targetMd?: string; href?: string; title?: string; heading?: string; mdPosition?: MdPosition;
    match?: MatchMode; dryRun?: boolean; expectedHash?: string; targetExpectedHash?: string;
}

/** op ごとに使える欄（ほかの欄は INVALID — 黙って捨てない。一番上の欄の綴りの違いは server.mjs の strictObject） */
const ATTACH_OP_KEYS: Record<AttachOp, readonly string[]> = {
    'relink': ['from', 'to', 'match', 'dryRun', 'expectedHash', 'targetExpectedHash'],
    'duplicate-link': ['targetMd', 'href', 'match', 'dryRun', 'expectedHash'],
    'drawio': ['targetMd', 'heading', 'mdPosition', 'match', 'dryRun', 'expectedHash'],
    'canvas-title': ['targetMd', 'href', 'title', 'match', 'dryRun', 'expectedHash'],
    'inapp-link': ['from', 'targetMd', 'heading', 'mdPosition', 'match', 'dryRun', 'expectedHash'],
};

export async function toolAttachOp(a: AttachOpArgs): Promise<Json> {
    const allowed = ATTACH_OP_KEYS[a.op];
    if (!allowed) { throw new ToolError('INVALID', `unknown op: ${String(a.op)}`); }
    const extra = Object.keys(a).filter((k) => k !== 'op' && (a as unknown as Record<string, unknown>)[k] !== undefined && !allowed.includes(k));
    if (extra.length) { throw new ToolError('INVALID', `op: "${a.op}" では ${extra.join(' / ')} は使えません（使える欄: ${allowed.join(' / ')}）`); }
    switch (a.op) {
        case 'relink': return relink(a);
        case 'duplicate-link': return duplicateLink(a);
        case 'drawio': return drawio(a);
        case 'canvas-title': return canvasTitle(a);
        case 'inapp-link': return inAppLink(a);
    }
    throw new ToolError('INVALID', `unknown op: ${String(a.op)}`);
}

/** md のファイルへ直接書く（md の editor の代わり）: heading / mdPosition の所にブロックとして入れる（fractal_attach の targetMd と同じ） */
function mdWriter(mdPath: string, opts: { heading?: string; match?: MatchMode; mdPosition?: MdPosition }, inserted: Json[]): (markdown: string) => void {
    return (markdown: string) => {
        const body = fs.readFileSync(mdPath, 'utf8');
        const ins = insertBlock(body, markdown, { heading: opts.heading, match: opts.match, position: opts.mdPosition });
        atomicWriteFile(mdPath, ins.body);
        inserted.push({ markdown, insertedAtLine: ins.insertedAtLine });
    };
}

/** 付け替えの元の種類（ツリーの項目 / ノード / md のリンク） */
type FromKind = 'tree' | 'node' | 'md';
type ToKind = 'tree' | 'node' | 'md';

function fromKindOf(f: RelinkFrom | undefined): FromKind {
    if (!f || typeof f !== 'object') { throw new ToolError('INVALID', 'relink には from（{ noteDir, item } = ツリーの項目 / { note, node, asset? } = ノードの添付 / { md, href } = md のリンク）が必要です'); }
    const kinds: FromKind[] = [];
    if (f.item !== undefined) { kinds.push('tree'); }
    if (f.note !== undefined || f.node !== undefined) { kinds.push('node'); }
    if (f.md !== undefined || f.href !== undefined) { kinds.push('md'); }
    if (kinds.length !== 1) { throw new ToolError('INVALID', 'from は { noteDir, item }（ツリーの項目）・{ note, node, asset? }（ノードの添付）・{ md, href }（md のリンク）のどれか 1 つです'); }
    if (kinds[0] === 'tree' && !f.noteDir) { throw new ToolError('INVALID', 'from: { item } には noteDir（その項目のツリーの Notes フォルダ）も要ります'); }
    if (kinds[0] === 'node' && (!f.note || !f.node)) { throw new ToolError('INVALID', 'from: ノードの添付は { note: .out の絶対パス, node: ノードの id か本文, asset?: file | page | canvas } です'); }
    if (kinds[0] === 'md' && (!f.md || !f.href)) { throw new ToolError('INVALID', 'from: md のリンクは { md: md の絶対パス, href: リンクの href（fractal_get の subpages / files / canvases の href） } です'); }
    if (kinds[0] !== 'node' && f.asset !== undefined) { throw new ToolError('INVALID', 'from.asset はノードの添付（{ note, node }）のときだけです'); }
    if (kinds[0] !== 'tree' && f.noteDir !== undefined) { throw new ToolError('INVALID', 'from.noteDir はツリーの項目（{ noteDir, item }）のときだけです'); }
    return kinds[0];
}

function toKindOf(t: RelinkTo | undefined): ToKind {
    if (!t || typeof t !== 'object') { throw new ToolError('INVALID', 'relink には to（{ tree: Notes フォルダ } / { note: .out } / { md: md }）が必要です'); }
    const kinds: ToKind[] = [];
    if (t.tree !== undefined) { kinds.push('tree'); }
    if (t.note !== undefined) { kinds.push('node'); }
    if (t.md !== undefined) { kinds.push('md'); }
    if (kinds.length !== 1) { throw new ToolError('INVALID', 'to は { tree, parentFolder?, after?, position? }・{ note, parent?, position? }・{ md, heading?, mdPosition? } のどれか 1 つです'); }
    const k = kinds[0];
    const bad = (keys: string[]) => keys.filter((key) => (t as Record<string, unknown>)[key] !== undefined);
    const extra = k === 'tree' ? bad(['parent', 'heading', 'mdPosition']) : k === 'node' ? bad(['parentFolder', 'after', 'heading', 'mdPosition']) : bad(['parentFolder', 'after', 'parent', 'position']);
    if (extra.length) { throw new ToolError('INVALID', `to の ${extra.join(' / ')} は ${k === 'tree' ? 'ツリー' : k === 'node' ? 'ノード' : 'md'} の先では使えません`); }
    if (k === 'tree' && t.position !== undefined && t.position !== 'first' && t.position !== 'last') { throw new ToolError('INVALID', 'to.position（ツリー）は first / last です'); }
    if (k === 'node' && t.position !== undefined && !['child', 'first', 'after', 'before'].includes(t.position)) { throw new ToolError('INVALID', 'to.position（ノード）は child / first / after / before です'); }
    return k;
}

/** md のリンクの href の種類（📎 の添付 / subpage・md / キャンバス）— 画面の md のリンクの D&D の payload と同じ見分け */
function mdLinkKindOf(href: string): 'file' | 'subpage' | 'canvas' {
    if (isCanvasLinkUrl(href)) { return 'canvas'; }
    let decoded = href;
    try { decoded = decodeURIComponent(href); } catch { /* そのまま */ }
    return /\.(md|markdown)$/i.test(decoded.split(/[?#]/)[0]) ? 'subpage' : 'file';
}

/** md の本文にその href のリンクがあるか（正典 markdown-link-parser で読む — 画面の editor のリンク） */
// eslint-disable-next-line @typescript-eslint/no-var-requires
const linkParser = require('../../../src/shared/markdown-link-parser');
type LinkToken = { kind: 'image' | 'link'; alt: string; url: string; isSubpage?: boolean; start: number; end: number };
function findMdLink(body: string, href: string): LinkToken | null {
    const toks = linkParser.parseMarkdownLinks(body) as LinkToken[];
    return toks.find((t) => t.kind === 'link' && t.url.trim() === href.trim()) || null;
}

/** ノードの添付の種類（disk のノードから — 画面の payload を信じないのと同じ） */
function nodeAssetOf(node: Record<string, unknown>, want: RelinkFrom['asset']): 'file' | 'page' | 'canvas' {
    const has: Array<'file' | 'page' | 'canvas'> = [];
    if (node.isPage && node.pageId) { has.push('page'); }
    if (nodeCanvasIdOf(node)) { has.push('canvas'); }
    if (typeof node.filePath === 'string' && node.filePath) { has.push('file'); }
    if (want) {
        if (!has.includes(want)) { throw new ToolError('INVALID', `このノードには ${want} の添付がありません（あるのは ${has.join(' / ') || 'なし'}）`); }
        return want;
    }
    if (has.length === 0) { throw new ToolError('INVALID', 'このノードには付け替えられる添付（ページ・キャンバス・📎 の添付）がありません'); }
    if (has.length > 1) { throw new ToolError('INVALID', `このノードには添付が ${has.length} つあります（${has.join(' / ')}）。asset で選んでください`); }
    return has[0];
}

/**
 * ノードの先の位置（MCP の position — child = 子の末尾・first = 子の先頭・after / before = 兄弟。基準ノードが無ければルートの末尾 / first = 先頭）を、
 * 画面の D&D の落とし所（正典 insertDropResultsIntoOutData — 'child' = そのノードの子の先頭・'after' / 'before'・無し = ルートの末尾）に直す
 */
function dropPlace(outPath: string, parent: string | undefined, position: string | undefined, match: MatchMode | undefined): { targetNodeId: string | null; position: string | null } {
    const doc = loadOut(outPath);
    const model = doc.model;
    const pos = (position ?? 'child') as Position;
    if (parent === undefined || parent === '' || parent === 'root') {
        if (pos === 'after' || pos === 'before') { throw new ToolError('INVALID', `position: "${pos}" には基準ノード（to.parent）が必要です`); }
        const roots = model.rootIds.filter((id) => model.nodes[id]);
        if (pos === 'first' && roots.length) { return { targetNodeId: roots[0], position: 'before' }; }
        return { targetNodeId: null, position: null };
    }
    const refId = resolveNodeRef(model, parent, { match, what: 'to.parent' });
    if (pos === 'after' || pos === 'before') { return { targetNodeId: refId, position: pos }; }
    if (pos === 'first') { return { targetNodeId: refId, position: 'child' }; }
    const kids = (model.nodes[refId].children || []).filter((id) => model.nodes[id]);
    return kids.length ? { targetNodeId: kids[kids.length - 1], position: 'after' } : { targetNodeId: refId, position: 'child' };
}

/**
 * 画面が D&D の先の .out として渡す値（webview の notesFilePanel.getCurrentOutFileId = ツリーの項目の id）。ツリーに無い .out（別の場所）は絶対パス
 * （正典の resolveOutPathRef は両方を受けるが、md → page の importMdItemAsPageCore はツリーの id だけを受ける — 画面と同じ値を渡す）
 */
function outRefOf(fm: NotesFileManager, outPath: string): string {
    const id = path.basename(outPath, '.out');
    try {
        const p = fm.getFilePathById(id);
        if (p && path.resolve(p) === path.resolve(outPath)) { return id; }
    } catch { /* ツリーに無い */ }
    return outPath;
}

/** 画面のまとめて運ぶ道の deps（件数の確かめ — AI の頼みが確かめの代わり。上限 2000 を越えたら断る — 画面と同じ） */
function batchDeps(sink: { limit?: string; outcome?: unknown }) {
    return {
        confirmLarge: () => true,
        notifyLimitExceeded: (e: 'too_many' | 'too_deep') => { sink.limit = e; },
        notifyOutcome: (o: unknown) => { sink.outcome = o; },
    };
}

function batchOk(r: { verdict: string; outcome: { succeeded: number; failed: number; skipped: number; reasons: Record<string, number> } }, sink: { limit?: string }, what: string): void {
    if (r.verdict !== 'ok') { throw new ToolError('INVALID', `${what}: ${sink.limit === 'too_many' ? `多すぎます（${MAX_TREE_BATCH} まで）` : '断られました'}`, { verdict: r.verdict }); }
    if (r.outcome.succeeded !== 1) {
        throw new ToolError('INVALID', `${what}できませんでした（何も変えていません）: ${Object.keys(r.outcome.reasons).join(', ') || '理由不明'}`, { reasons: r.outcome.reasons });
    }
}

/**
 * relink — 画面の D&D の付け替え（所有を移す）と同じ正典の受け口:
 * - ツリーの項目（md / 添付 / キャンバス）→ ノード: importTreeItemsIntoOutBatch（md = page のノード・添付 = 📎 のノード・キャンバス = キャンバスのノード）
 * - ツリーの項目 → md: treeItemToMdEditor（md = `[[題]](x.md)`・添付 = `[📎 名前](files/…)`・キャンバス = `[[題]](x.canvas)` — ツリーから外す）
 * - ノードの添付 → ツリー: treeNodeAssetsRegister（バレットの D&D — 添付が全部外れた子の無いノードは消える）
 * - ノードの添付 → md: attachOutNodeFileToMd（📎）/ importOutPageNodeToMd（page → subpage）/ importOutCanvasNodeToMd（キャンバス）
 * - md のリンク → ツリー: treeFileRegisterFromMdLink（📎）/ registerSubpageFromMdCore（subpage・キャンバス）— 元の md からリンクを外す
 * - md のリンク → ノード: importMdLinksIntoOutBatch（📎 = 📎 のノード・subpage = page のノード・キャンバス = キャンバスのノード）
 * - md のリンク → md: attachMdFileLinkToMd（📎）/ linkMdSubpageToMd（subpage・キャンバス）
 * 別の note の間は正典が写す（画面と同じ）。md の先は md のファイルへ直接書く（md-link-ops.createMdLinkFileSender — 位置は heading / mdPosition）
 */
async function relink(a: AttachOpArgs): Promise<Json> {
    const fk = fromKindOf(a.from);
    const tk = toKindOf(a.to);
    const f = a.from!, t = a.to!;
    if (fk === tk && fk !== 'md') {
        throw new ToolError('INVALID', fk === 'tree' ? 'ツリーの中の移動は fractal_tree の move / move-items です' : 'ノードの移動は fractal_modify の move です');
    }
    // 引数のパス（dryRun では写しへ — runWrite の mapDeep）と、書く note
    const p: { fromNoteDir?: string; fromOut?: string; fromMd?: string; toTree?: string; toOut?: string; toMd?: string } = {};
    const roots: string[] = [];
    if (fk === 'tree') { p.fromNoteDir = noteRootOfNotesDir(requireAbs(f.noteDir, 'from.noteDir'), 'from.noteDir'); roots.push(p.fromNoteDir); }
    if (fk === 'node') { p.fromOut = requireAbs(f.note, 'from.note'); requireFile(p.fromOut, 'from.note', '.out'); roots.push(requireNoteRoot(p.fromOut, 'from.note')); }
    if (fk === 'md') { p.fromMd = requireAbs(f.md, 'from.md'); requireFile(p.fromMd, 'from.md'); roots.push(requireNoteRoot(p.fromMd, 'from.md')); }
    if (tk === 'tree') { p.toTree = noteRootOfNotesDir(requireAbs(t.tree, 'to.tree'), 'to.tree'); roots.push(p.toTree); }
    if (tk === 'node') { p.toOut = requireAbs(t.note, 'to.note'); requireFile(p.toOut, 'to.note', '.out'); roots.push(requireNoteRoot(p.toOut, 'to.note')); }
    if (tk === 'md') { p.toMd = requireAbs(t.md, 'to.md'); requireFile(p.toMd, 'to.md'); roots.push(requireNoteRoot(p.toMd, 'to.md')); }
    for (const m of [p.fromMd, p.toMd]) { if (m && !/\.(md|markdown)$/i.test(m)) { throw new ToolError('INVALID', `md は .md ファイルを指定してください（${m}）`); } }
    if (fk === 'md' && tk === 'md' && path.resolve(p.fromMd!) === path.resolve(p.toMd!)) { throw new ToolError('INVALID', '同じ md の中のリンクは付け替えられません（本文を直接編集してください）'); }

    const out = await runWrite({ roots, dryRun: a.dryRun }, p, async (x) => {
        // ── 書く直前の読み直し: 元と先の入れ物（台帳 / .out / md）の contentHash ──
        const fromHolder = fk === 'tree' ? path.join(x.fromNoteDir!, 'outline.note') : fk === 'node' ? x.fromOut! : x.fromMd!;
        const toHolder = tk === 'tree' ? path.join(x.toTree!, 'outline.note') : tk === 'node' ? x.toOut! : x.toMd!;
        const lock = checkExpectedHash(fromHolder, a.expectedHash);
        checkExpectedHash(toHolder, a.targetExpectedHash, 'targetExpectedHash');
        const html: HtmlAssetOutcome[] = [];
        const inserted: Json[] = [];
        const base = { op: 'relink', from: fk, to: tk, ...lockNote(lock) };
        // md の先: md の editor の代わりに md のファイルへ書く sender（入れる前に見出しを確かめる — 無ければ何も書かない）
        if (tk === 'md' && t.heading) { resolveHeading(fs.readFileSync(x.toMd!, 'utf8'), t.heading, a.match); }
        const sink = tk === 'md' ? createMdLinkFileSender(x.toMd!, mdWriter(x.toMd!, { heading: t.heading, match: a.match, mdPosition: t.mdPosition }, inserted), QUIET) : null;
        const needOneInsert = () => {
            if (sink && sink.delivered.length !== 1) { throw new ToolError('FAILED', `md へリンクを入れられませんでした（何も変えていません — 入れたリンク ${sink.delivered.length} 件）`); }
        };

        if (fk === 'tree') {
            const fm = openFm(x.fromNoteDir!);
            const st = readStructure(x.fromNoteDir!);
            const it = resolveTreeItem(st, String(f.item), { match: a.match, what: 'from.item' });
            refuseUnknown(it, 'relink');
            if (it.type !== 'md' && it.type !== 'file' && it.type !== 'canvas') {
                throw new ToolError('INVALID', `付け替えられるのはツリーの md / 添付 / キャンバスです（「${it.title}」は ${it.type} — .out はノード・md に入れない。画面と同じ）`, { itemId: it.id, type: it.type });
            }
            const item = { kind: it.type, id: it.id } as TreeBatchItem;
            if (tk === 'node') {
                const place = dropPlace(x.toOut!, t.parent, t.position, a.match);
                const s: { limit?: string } = {};
                const before = nodeIdsOf(x.toOut!);
                const r = await importTreeItemsIntoOutBatch(fm, QUIET, [item], outRefOf(fm, x.toOut!), place.targetNodeId, place.position, batchDeps(s));
                batchOk(r, s, 'ノードへ付け替え');
                return { ...base, itemId: it.id, type: it.type, title: it.title, toNote: x.toOut, ...newNodesOf(x.toOut!, before) };
            }
            const r = treeItemToMdEditor(fm, sink!, item, x.toMd!, false, false, sink!);
            if (r !== true) { throw new ToolError('INVALID', `md へ付け替えられませんでした（何も変えていません）${typeof r === 'object' && r && r.reason ? `: ${r.reason}` : ''}`); }
            needOneInsert();
            return { ...base, itemId: it.id, type: it.type, title: it.title, toMd: x.toMd, inserted, itemRemovedFromTree: !readStructure(x.fromNoteDir!).items[it.id] };
        }

        if (fk === 'node') {
            const doc = loadOut(x.fromOut!);
            const nodeId = resolveNodeRef(doc.model, String(f.node), { match: a.match, what: 'from.node' });
            const node = doc.model.nodes[nodeId] as unknown as Record<string, unknown>;
            const asset = nodeAssetOf(node, f.asset);
            if (tk === 'tree') {
                const st = readStructure(x.toTree!);
                const pl = treePlacement(st, { parentFolder: t.parentFolder, after: t.after, position: (t.position as 'first' | 'last') ?? 'first', match: a.match });
                const fm = openFm(x.toTree!);
                const a1: OutNodeAsset = asset === 'page' ? { kind: 'page', pageId: String(node.pageId) }
                    : asset === 'canvas' ? { kind: 'canvas', canvasId: String(nodeCanvasIdOf(node)) } : { kind: 'file', filePath: String(node.filePath) };
                const before = new Set(Object.keys(readStructure(x.toTree!).items));
                const moved = treeNodeAssetsRegister(fm, QUIET, { outFileKey: x.fromOut!, nodeId, assets: [a1] }, pl.parentId, pl.index, { htmlResults: html });
                if (moved !== 1) { throw new ToolError('INVALID', `ツリーへ付け替えられませんでした（何も変えていません — ${asset}）`); }
                const added = Object.keys(readStructure(x.toTree!).items).filter((k) => !before.has(k));
                return { ...base, nodeId, asset, fromNote: x.fromOut, itemIds: added, nodeRemoved: !loadOut(x.fromOut!).model.nodes[nodeId], ...htmlField(html) };
            }
            const fm = openFm(requireNoteRoot(x.fromOut!, 'from.note'));
            let ok: boolean;
            if (asset === 'file') { ok = attachOutNodeFileToMd(fm, sink!, { outFileKey: x.fromOut!, nodeId }, x.toMd!, { htmlResults: html }); }
            else if (asset === 'page') { ok = importOutPageNodeToMd(fm, sink!, { outFileKey: x.fromOut!, nodeId, pageId: String(node.pageId), title: firstLine(String(node.text || '')) }, x.toMd!, { htmlResults: html }); }
            else { ok = importOutCanvasNodeToMd(fm, sink!, { outFileKey: x.fromOut!, nodeId }, x.toMd!); }
            if (!ok) { throw new ToolError('INVALID', `md へ付け替えられませんでした（何も変えていません — ${asset}）`); }
            needOneInsert();
            return { ...base, nodeId, asset, fromNote: x.fromOut, toMd: x.toMd, inserted, ...htmlField(html) };
        }

        // fk === 'md'
        const body = fs.readFileSync(x.fromMd!, 'utf8');
        const href = String(f.href);
        const tok = findMdLink(body, href);
        if (!tok) { throw new ToolError('NOT_FOUND', `from.md にリンク「${href}」がありません（fractal_get の subpages / files / canvases の href）`, { href }); }
        const kind = mdLinkKindOf(href);
        const payload = { href, sourceMdPath: x.fromMd!, ...(tok.alt ? { title: tok.alt.replace(/^📎\s*/, '') } : {}) };
        if (tk === 'tree') {
            const st = readStructure(x.toTree!);
            const pl = treePlacement(st, { parentFolder: t.parentFolder, after: t.after, position: (t.position as 'first' | 'last') ?? 'first', match: a.match });
            const fm = openFm(x.toTree!);
            const before = new Set(Object.keys(readStructure(x.toTree!).items));
            const ok = kind === 'file'
                ? treeFileRegisterFromMdLink(fm, QUIET, { href, sourceMdPath: x.fromMd! }, pl.parentId, pl.index, { htmlResults: html })
                : registerSubpageFromMdCore(fm, payload, pl.parentId, pl.index, QUIET);
            if (!ok) { throw new ToolError('INVALID', `ツリーへ付け替えられませんでした（何も変えていません — ${kind}）`); }
            const added = Object.keys(readStructure(x.toTree!).items).filter((k) => !before.has(k));
            return { ...base, kind, href, fromMd: x.fromMd, itemIds: added, ...htmlField(html) };
        }
        if (tk === 'node') {
            const fm = openFm(requireNoteRoot(x.toOut!, 'to.note'));
            const place = dropPlace(x.toOut!, t.parent, t.position, a.match);
            const s: { limit?: string } = {};
            const before = nodeIdsOf(x.toOut!);
            const r = await importMdLinksIntoOutBatch(fm, QUIET, { sourceMdPath: x.fromMd!, items: [{ kind: kind === 'file' ? 'file' : 'subpage', href, ...(payload.title ? { title: payload.title } : {}) }] },
                outRefOf(fm, x.toOut!), place.targetNodeId, place.position, batchDeps(s));
            batchOk(r, s, 'ノードへ付け替え');
            return { ...base, kind, href, fromMd: x.fromMd, toNote: x.toOut, ...newNodesOf(x.toOut!, before) };
        }
        const fm = openFm(requireNoteRoot(x.toMd!, 'to.md'));
        const ok = kind === 'file'
            ? attachMdFileLinkToMd(fm, sink!, { href, sourceMdPath: x.fromMd! }, x.toMd!, { htmlResults: html })
            : linkMdSubpageToMd(fm, sink!, payload, x.toMd!, { htmlResults: html });
        if (!ok) { throw new ToolError('INVALID', `md へ付け替えられませんでした（何も変えていません — ${kind}）`); }
        needOneInsert();
        return { ...base, kind, href, fromMd: x.fromMd, toMd: x.toMd, inserted, ...htmlField(html) };
    });
    return finish(out);
}

/** .out のノードの id（付け替えの前後で比べて、できたノードを返す） */
function nodeIdsOf(outPath: string): Set<string> {
    return new Set(Object.keys(loadOut(outPath).model.nodes));
}
function newNodesOf(outPath: string, before: Set<string>): Json {
    const ids = [...nodeIdsOf(outPath)].filter((id) => !before.has(id));
    return { nodeIds: ids, ...(ids.length === 1 ? { nodeId: ids[0] } : {}) };
}

/**
 * duplicate-link — md の editor のリンクの右クリックの Duplicate（正典 md-link-ops.duplicateMdLinkEntity — 実体ごと写す。キャンバスは新しい id で
 * 画像・ファイルのカードも）。複製のリンクは元のリンクの段落 / 項目の直後（画面の editor と同じ置き方）
 */
async function duplicateLink(a: AttachOpArgs): Promise<Json> {
    if (!a.targetMd || !a.href) { throw new ToolError('INVALID', 'duplicate-link には targetMd（md の絶対パス）と href（複製するリンクの href）が必要です'); }
    const md = requireAbs(a.targetMd, 'targetMd');
    requireFile(md, 'targetMd');
    if (!/\.(md|markdown)$/i.test(md)) { throw new ToolError('INVALID', `targetMd は .md ファイルを指定してください（${md}）`); }
    const root = requireNoteRoot(md, 'targetMd');
    const out = await runWrite({ roots: [root], dryRun: a.dryRun }, { md, root }, async (x) => {
        const lock = checkExpectedHash(x.md, a.expectedHash);
        const body = fs.readFileSync(x.md, 'utf8');
        const href = String(a.href);
        // editor がリンクに描くもの（コードの中を除く）の最初の 1 つ — 画面は右クリックしたリンク
        const tok = linkParser.findVisibleLink(body, href, 0) as (LinkToken & { line: number }) | null;
        if (!tok) { throw new ToolError('NOT_FOUND', `targetMd にリンク「${href}」がありません（fractal_get の subpages / files / canvases の href）`, { href }); }
        const isFile = /^\s*📎/.test(tok.alt);
        const kind = isCanvasLinkUrl(href) ? 'canvas' : mdLinkKindOf(href) === 'subpage' ? 'md' : isFile ? 'file' : null;
        if (!kind) { throw new ToolError('INVALID', 'Duplicate できるのは subpage / md のリンク・📎 の添付・キャンバスのリンクです（画面の右クリックと同じ）', { href }); }
        const html: HtmlAssetOutcome[] = [];
        const r = duplicateMdLinkEntity(x.root, x.md, href, kind, { htmlResults: html });
        if (!r) { throw new ToolError('NOT_FOUND', `リンクの先が見つからない・note の外なので複製できません: ${href}`, { href }); }
        // 複製のリンクの名前は画面と同じ（editor の右クリックの Duplicate — リンクの文字 / 📎 の名前 / キャンバスの題）
        const label = kind === 'file' ? (r.newFileName || path.basename(r.newHref))
            : kind === 'canvas' && tok.isSubpage ? (tok.alt.trim() || 'Canvas')
                : String(linkParser.inlineMarkdownToText(tok.alt)).trim();
        const linkMd: string = linkParser.duplicateLinkMarkdown(kind, r.newHref, label, !!tok.isSubpage);
        // 入れる所は editor と同じ正典（MarkdownLinkParser.insertDuplicateLink — 項目の次・行の直後・引用 / 表の中は末尾）
        const ins = linkParser.insertDuplicateLink(body, href, 0, linkMd) as { body: string; insertedAtLine: number; placement: string };
        atomicWriteFile(x.md, ins.body);
        return { op: 'duplicate-link', absPath: x.md, kind, href, newHref: r.newHref, newAbsPath: r.abs, link: linkMd, insertedAtLine: ins.insertedAtLine, placement: ins.placement, ...htmlField(html), ...lockNote(lock) };
    });
    return finish(out);
}

/** drawio — md の Cmd+/ の draw.io（正典 md-link-ops.createPlaceholderDrawio — md の files/ に diagram.drawio.svg を空いた名前で）+ `![…](files/…)` を入れる */
async function drawio(a: AttachOpArgs): Promise<Json> {
    if (!a.targetMd) { throw new ToolError('INVALID', 'drawio には targetMd（図を入れる md の絶対パス）が必要です'); }
    const md = requireAbs(a.targetMd, 'targetMd');
    requireFile(md, 'targetMd');
    if (!/\.(md|markdown)$/i.test(md)) { throw new ToolError('INVALID', `targetMd は .md ファイルを指定してください（${md}）`); }
    const root = requireNoteRoot(md, 'targetMd');
    const out = await runWrite({ roots: [root], dryRun: a.dryRun }, { md, root }, async (x) => {
        const lock = checkExpectedHash(x.md, a.expectedHash);
        const body = fs.readFileSync(x.md, 'utf8');
        if (a.heading) { resolveHeading(body, a.heading, a.match); }
        const filesDir = resolveFilesDirForMd(x.md);
        assertInside(x.root, filesDir, 'draw.io の置き場（md の files/）');
        const dest = createPlaceholderDrawio(filesDir);
        const rel = path.relative(path.dirname(x.md), dest).replace(/\\/g, '/');
        const link = drawioImageMarkdown(rel);
        const ins = insertBlock(body, link, { heading: a.heading, match: a.match, position: a.mdPosition });
        atomicWriteFile(x.md, ins.body);
        return { op: 'drawio', absPath: x.md, drawioPath: dest, rel, link, insertedAtLine: ins.insertedAtLine, ...lockNote(lock) };
    });
    return finish(out);
}

/** 登録した note（キャンバスのリンクを引く — 画面の canvasNoteFolders と同じく、この note を先に） */
async function canvasFolders(root: string, realRoot: string): Promise<string[]> {
    const provider = getRegisteredNotesProvider();
    let reg: string[] = [];
    try { reg = provider ? Array.from(await provider()) : []; } catch { reg = []; }
    const out: string[] = [];
    for (const f of [root, ...reg.filter((r) => path.resolve(r) !== path.resolve(realRoot))]) {
        if (!out.some((o) => path.resolve(o) === path.resolve(f))) { out.push(f); }
    }
    return out;
}

/**
 * canvas-title — md のキャンバスのカードの名前の変更（画面: editor がリンクの名前を書き換え、host が正典 syncCanvasLinkTitleCore でキャンバスの題に）。
 * md の `[[今の名前]](x.canvas)` を `[[title]](x.canvas)` にし、キャンバスの題も title に
 */
async function canvasTitle(a: AttachOpArgs): Promise<Json> {
    if (!a.targetMd || !a.href || typeof a.title !== 'string') { throw new ToolError('INVALID', 'canvas-title には targetMd（md）・href（キャンバスのリンクの href）・title（新しい名前）が必要です'); }
    if (!a.title.trim()) { throw new ToolError('INVALID', 'title が空です'); }
    if (a.title.length > MAX_TREE_TITLE) { throw new ToolError('INVALID', `title は ${MAX_TREE_TITLE} 字までです（${a.title.length} 字）`, { max: MAX_TREE_TITLE }); }
    if (!isCanvasLinkUrl(a.href)) { throw new ToolError('INVALID', `href はキャンバスのリンク（x.canvas）です: ${a.href}`); }
    const md = requireAbs(a.targetMd, 'targetMd');
    requireFile(md, 'targetMd');
    const root = requireNoteRoot(md, 'targetMd');
    const out = await runWrite({ roots: [root], dryRun: a.dryRun }, { md, root }, async (x) => {
        const lock = checkExpectedHash(x.md, a.expectedHash);
        const body = fs.readFileSync(x.md, 'utf8');
        const href = String(a.href);
        const tok = findMdLink(body, href);
        if (!tok || !tok.isSubpage) { throw new ToolError('NOT_FOUND', `targetMd にキャンバスのカード「[[…]](${href})」がありません（fractal_get の canvases の href）`, { href }); }
        const fm = openFm(x.root);
        const folders = await canvasFolders(x.root, root);
        const link = buildCanvasSubpageLink(a.title, href);
        // md の名前（画面では editor が書き換える）→ キャンバスの題（正典 — 画面の syncCanvasLinkTitle と同じ関数）
        atomicWriteFile(x.md, body.slice(0, tok.start) + link + body.slice(tok.end));
        if (!syncCanvasLinkTitleCore(fm, QUIET, folders, x.md, href, String(a.title))) {
            throw new ToolError('NOT_FOUND', `キャンバスが見つかりません（md の note の直下・登録した note）: ${href}`, { href });
        }
        return { op: 'canvas-title', absPath: x.md, href, title: String(a.title), previousLabel: tok.alt, link, ...lockNote(lock) };
    });
    return finish(out);
}

/**
 * inapp-link — Copy In-App Link と同じ In-App リンク（正典 inapp-link-utils: ツリーの md / .out / キャンバス / 添付・.out のノード・ページ）と md のリンク
 * `[題](fractal://…)`（buildInAppLinkMarkdown）。targetMd があればその md に入れる（heading / mdPosition — 検索の結果を md に落とすのと同じ 1 行）
 */
async function inAppLink(a: AttachOpArgs): Promise<Json> {
    const f = a.from;
    if (!f || typeof f !== 'object') { throw new ToolError('INVALID', 'inapp-link には from（{ noteDir, item } = ツリーの項目 / { note, node, asset?: "page" } = ノード・ページ）が必要です'); }
    let url: string, title: string, target: Json;
    if (f.item !== undefined) {
        if (!f.noteDir || f.note !== undefined || f.node !== undefined || f.md !== undefined) { throw new ToolError('INVALID', 'from: ツリーの項目は { noteDir, item } です'); }
        const noteDir = noteRootOfNotesDir(requireAbs(f.noteDir, 'from.noteDir'), 'from.noteDir');
        const st = readStructure(noteDir);
        const it = resolveTreeItem(st, String(f.item), { match: a.match, what: 'from.item', types: ['md', 'out', 'canvas', 'file'] });
        const folder = path.basename(noteDir);
        url = it.type === 'md' ? InAppLink.buildMdLink(folder, it.id) : it.type === 'out' ? InAppLink.buildOutLink(folder, it.id)
            : it.type === 'canvas' ? InAppLink.buildCanvasLink(folder, it.id) : InAppLink.buildFileLink(folder, it.id);
        title = it.title;
        target = { kind: 'item', itemId: it.id, type: it.type };
    } else if (f.note !== undefined) {
        if (!f.node || (f.asset !== undefined && f.asset !== 'page') || f.md !== undefined) { throw new ToolError('INVALID', 'from: ノード・ページは { note, node, asset?: "page" } です'); }
        const outPath = requireAbs(f.note, 'from.note');
        requireFile(outPath, 'from.note', '.out');
        const noteDir = requireNoteRoot(outPath, 'from.note');
        const doc = loadOut(outPath);
        const nodeId = resolveNodeRef(doc.model, String(f.node), { match: a.match, what: 'from.node' });
        const node = doc.model.nodes[nodeId];
        const folder = path.basename(noteDir);
        const outId = path.basename(outPath, '.out');
        const plain = OutlinerCell.stripInlineMarkers(node.text || '');
        if (f.asset === 'page') {
            if (!node.isPage || !node.pageId) { throw new ToolError('INVALID', 'このノードはページではありません'); }
            url = InAppLink.buildPageLink(folder, outId, node.pageId);
            // 画面のサイドパネルの Copy In-App Link と同じ: page の md の H1（の文字）、無ければノードの文字
            let h1 = '';
            try {
                const raw = extractFirstH1(fs.readFileSync(pagePathOf(doc, node.pageId), 'utf8'));
                h1 = raw ? headingTextOf(raw).trim() : '';
            } catch { h1 = ''; }
            title = h1 || plain || 'Untitled';
            target = { kind: 'page', nodeId, pageId: node.pageId };
        } else {
            url = InAppLink.buildNodeLink(folder, outId, nodeId);
            title = InAppLink.nodeLinkDisplayText(plain);
            target = { kind: 'node', nodeId };
        }
    } else {
        throw new ToolError('INVALID', 'from は { noteDir, item }（ツリーの項目）か { note, node, asset?: "page" }（ノード・ページ）です');
    }
    const markdown: string = InAppLink.buildInAppLinkMarkdown(title, url);
    if (!a.targetMd) {
        return { ok: true, op: 'inapp-link', url, markdown, title, target, hint: 'md に入れるなら targetMd（heading / mdPosition）を付けるか、本文を直接編集して markdown を貼る' };
    }
    const md = requireAbs(a.targetMd, 'targetMd');
    requireFile(md, 'targetMd');
    const root = requireNoteRoot(md, 'targetMd');
    const out = await runWrite({ roots: [root], dryRun: a.dryRun }, { md }, async (x) => {
        const lock = checkExpectedHash(x.md, a.expectedHash);
        const ins = insertBlock(fs.readFileSync(x.md, 'utf8'), markdown, { heading: a.heading, match: a.match, position: a.mdPosition });
        atomicWriteFile(x.md, ins.body);
        return { op: 'inapp-link', absPath: x.md, url, markdown, title, target, insertedAtLine: ins.insertedAtLine, ...lockNote(lock) };
    });
    return finish(out);
}

// ═══════════════════════════════════════════════════════════════════════════
// fractal_add の daily
// ═══════════════════════════════════════════════════════════════════════════

export interface DailyArgs {
    notesDir?: string; date?: string; text?: string; position?: Position; expectedHash?: string; match?: MatchMode;
}

/** 'YYYY-MM-DD'（省略 = 今日 — その機械の時刻。画面の Daily Notes と同じ）→ その日の Date（その機械の時刻の 0 時） */
function dailyDate(s: string | undefined): Date {
    if (s === undefined) { return new Date(); }
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s));
    if (!m) { throw new ToolError('INVALID', `date は YYYY-MM-DD です: ${JSON.stringify(s)}`); }
    const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
    if (d.getFullYear() !== Number(m[1]) || d.getMonth() !== Number(m[2]) - 1 || d.getDate() !== Number(m[3])) {
        throw new ToolError('INVALID', `date が暦にありません: ${s}`);
    }
    return d;
}

/**
 * daily — 画面の Daily Notes（今日 / 前後の日 / 日付へ）: 正典 NotesFileManager.ensureDailyNotesFile（無ければ dailynotes.out を作って台帳の先頭に）→
 * ensureDailyNode（年 → 月 → 日のノード — 無いものだけ先頭に足す）。日のノードの文字は正典 dailyDateParts。text があれば日のノードの子に足す
 * （OutlinerModel — 画面で日のノードの下に書くのと同じ）
 */
export async function toolAddDaily(a: DailyArgs): Promise<Json> {
    if (a.notesDir === undefined) { throw new ToolError('INVALID', 'daily には notesDir（Notes フォルダ）が必要です'); }
    if (a.position !== undefined) {
        if (typeof a.text !== 'string') { throw new ToolError('INVALID', 'daily の position は text と使います（text を足す所 — 日のノートの子のどこか）'); }
        if (a.position !== 'child' && a.position !== 'first') {
            throw new ToolError('INVALID', `daily の position は child（日のノートの子の末尾 — 既定）か first（子の先頭）です（${JSON.stringify(a.position)} — after / before は日のノートの兄弟になる）`);
        }
    }
    if (typeof a.text === 'string' && a.text.length > MAX_DAILY_TEXT) { throw new ToolError('INVALID', `text は ${MAX_DAILY_TEXT} 字までです（${a.text.length} 字）`, { max: MAX_DAILY_TEXT }); }
    const notesDir = noteRootOfNotesDir(requireAbs(a.notesDir, 'notesDir'), 'notesDir');
    const date = dailyDate(a.date);
    const out = await runWrite({ roots: [notesDir] }, { notesDir }, async (x) => {
        const dailyPath = path.join(x.notesDir, 'dailynotes.out');
        const existed = fs.existsSync(dailyPath);
        const lock = checkExpectedHash(existed ? dailyPath : path.join(x.notesDir, 'outline.note'), a.expectedHash);
        const fm = openFm(x.notesDir);
        const filePath = fm.ensureDailyNotesFile();
        let data: Record<string, unknown>;
        try { data = JSON.parse(fs.readFileSync(filePath, 'utf8')); } catch (e) {
            throw new ToolError('INVALID', `dailynotes.out が JSON として読めません（${(e as Error)?.message}）: ${filePath}`, { absPath: filePath });
        }
        if (!data || typeof data !== 'object') { throw new ToolError('INVALID', `dailynotes.out の中身が不正です: ${filePath}`); }
        data.nodes = data.nodes || {};
        data.rootIds = data.rootIds || [];
        const { year, month, day } = dailyDateParts(date);
        const r = fm.ensureDailyNode(data, year, month, day);
        if (r.modified) { atomicWriteFile(filePath, JSON.stringify(data, null, 2)); }
        let nodeId: string | undefined;
        if (typeof a.text === 'string') {
            const doc = loadOut(filePath);
            const node = addNodeAt(doc.model, r.dayNodeId, a.position ?? 'child', a.text);
            saveOut(doc);
            nodeId = node.id;
        }
        return {
            op: 'daily', absPath: filePath, noteDir: x.notesDir, date: `${year}-${month}-${day}`, dayNodeId: r.dayNodeId,
            fileCreated: !existed, dayCreated: r.modified, ...(nodeId ? { nodeId } : {}), ...lockNote(lock),
        };
    });
    return finish(out);
}
