/**
 * tools-read.ts — 読むだけの tool（fractal_get / fractal_resolve / fractal_list_notes / fractal_doctor）。
 * どれも書き込まない（outline.note も NotesFileManager を通さず直接読む）。
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { resolveFilesDir, resolveMdFilesDir, resolvePagesDir } from '../../../src/shared/flat-layout';
import { extractFirstH1 } from '../../../src/shared/md-h1-utils';
import { classifyCanvasFileSrc, resolveCanvasLinkTargetPath } from '../../../src/shared/notes-canvas-host';
// spec 20261208-1235-canvas-as-attachment（レビュー F19）: md の中のキャンバス `[[題]](x.canvas)` の読み方・解き方の正典（画面と同じ）
import { extractCanvasLinks, resolveCanvasLinkFromMd, canvasNoteDirForMd } from '../../../src/shared/canvas-attachment';
// spec 20261211-1033-db-relations-two-way D8: .out の DB リンクの値は中間のファイル outline.relations から、画面と同じ正典で引く
// （L-20261027-mcp-mirror-drift — 写さない）
import { dbLinkViewOfOut } from '../../../src/shared/outline-relations';
// @ts-ignore — CJS の素の JS（webview・host と共用。module.exports = api）。canvas の読み方の正典（spec 20261201-1713-canvas）
import canvasModelCjs from '../../../src/shared/canvas-model.js';
// @ts-ignore — CJS の素の JS（webview と共用）。ガントチャートの目盛りの読み方の正典（spec 20261215-2351-mcp-database-gantt D4 — 列の割り当ては outdoc.ts）
import OutlinerGanttReadCjs from '../../../src/webview/outliner-gantt.js';
import { ToolError, findNoteRoot, hashOfBuffer, hashOfFile, requireAbs } from './guard';
import { MatchMode, NodeView, firstLine, ganttColumnsForRead, loadOut, nodeCandidate, nodeView, resolveNodeRef, textMatches, truncate } from './outdoc';
import { TreeItem, buildTree, findMdOwner, flattenTree, readStructure } from './notes';
import { collectMdLinks, headingMatches, scanHeadings } from './md';
import { runDoctor, statusOf } from './doctor';
// spec 20261216-0102-mcp-remaining-parity D7: .out のマインドマップの設定と node.mindmap（fractal_outliner と同じ読み方）
import { attachNodeMindmap, mindmapView } from './tools-outliner';
// spec 20261216-0102-mcp-remaining-parity D7: note の同期先（outline.note の S3 / Google Drive — 読むだけ。正典 note-sync-location）
import { syncLocationOfStructure } from '../../../src/note-sync-location';

type Json = Record<string, unknown>;

export interface FolderEntry { path: string; sources?: unknown[] }
export type Discover = () => Promise<FolderEntry[]>;

const MAX_BODY = 400_000;

/** canvas-model（正典）の使う部分の型。parseCanvas の返り値は canvas-model.js の parseCanvas の JSDoc のとおり */
interface CanvasParse {
    ok: boolean;
    canvas: { version?: unknown; id?: unknown; title?: unknown; items?: unknown; edges?: unknown } | null;
    readOnly: boolean;
    error?: 'invalid-json' | 'invalid-shape' | 'unknown-version';
    isNew?: boolean;
}
const canvasModel = canvasModelCjs as {
    parseCanvas(text: string, opts?: { id?: string; title?: string }): CanvasParse;
    listImageSrcs(canvas: unknown): string[];
    listFileSrcs(canvas: unknown): string[];
    isSafeFileSrc(src: unknown): boolean;
};
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const GanttRead: any = OutlinerGanttReadCjs;

// ═══════════════════════════════════════════════════════════════════════════
// fractal_get
// ═══════════════════════════════════════════════════════════════════════════

export interface GetArgs { path: string; node?: string; match?: MatchMode; depth?: number; maxBodyChars?: number }

/**
 * 古い形の DB リンク列の相手（target の In-App リンク）を解く: まずこの note、解けない列があれば登録した note の全部（画面の
 * resolveDbLinkTargets と同じ — 登録した全一覧の和集合。L-20261027-mcp-mirror-drift）。D7 の後も古い形のまま残るのは相手がほかの note に
 * ある列なので、この note だけで解くと、ちょうどその列の値を MCP だけが返さない。登録簿を読めなければこの note だけ（解けない列は
 * dbLinkViewOfOut が unresolved の印を付ける）。返すのは url → .out のパス
 */
async function legacyTargetResolver(noteDir: string | null, original: any, registeredFolders?: () => Promise<string[]>): Promise<(url: string) => string | null> {
    const cols: any[] = Array.isArray(original && original.columns) ? original.columns : [];
    const urls = cols.filter((c) => c && c.type === 'dblink' && typeof c.target === 'string' && c.target && !c.relation).map((c) => String(c.target));
    const resolved = new Map<string, string | null>();
    const tryIn = (folders: string[], url: string): string | null => {
        try { const t = resolveCanvasLinkTargetPath(folders, url); return t && t.kind === 'out' ? t.filePath : null; } catch { return null; }
    };
    for (const u of urls) { resolved.set(u, noteDir ? tryIn([noteDir], u) : null); }
    const rest = urls.filter((u) => !resolved.get(u));
    if (rest.length && registeredFolders) {
        let folders: string[] = [];
        try { folders = await registeredFolders(); } catch { folders = []; }
        const all = noteDir ? [noteDir, ...folders.filter((f) => path.resolve(f) !== path.resolve(noteDir))] : folders;
        if (all.length) { for (const u of rest) { resolved.set(u, tryIn(all, u)); } }
    }
    return (url: string) => resolved.get(url) ?? null;
}

export async function toolGet(a: GetArgs, opts?: { registeredFolders?: () => Promise<string[]> }): Promise<Json> {
    const abs = requireAbs(a.path, 'path');
    let st: fs.Stats;
    try { st = fs.statSync(abs); } catch { throw new ToolError('NOT_FOUND', `見つかりません: ${abs}`, { absPath: abs }); }

    // ── note フォルダ（または outline.note）→ ツリー ──
    if (st.isDirectory() || path.basename(abs) === 'outline.note') {
        const noteDir = st.isDirectory() ? abs : path.dirname(abs);
        const s = readStructure(noteDir);
        return {
            ok: true, kind: 'note', noteDir, noteTitle: s.noteTitle, absPath: s.outlineNotePath, contentHash: s.contentHash,
            ...noteExtras(s),
            tree: buildTree(s),
            hint: '項目の absPath を fractal_get に渡すと中身を読めます。ツリーを変えるのは fractal_tree（expectedHash に contentHash — 色・お気に入り・開閉・ノートの名前も）。sync は同期先（読むだけ）。',
        };
    }

    // ── .out → ノード木 ──
    if (abs.endsWith('.out')) {
        const doc = loadOut(abs);
        const maxDepth = typeof a.depth === 'number' && a.depth >= 0 ? a.depth : null;
        const noteDir = findNoteRoot(abs);
        let rootIds = doc.model.rootIds.filter((id) => doc.model.nodes[id]);
        let focus: Json | undefined;
        if (a.node !== undefined) {
            const id = resolveNodeRef(doc.model, a.node, { match: a.match, what: 'node' });
            rootIds = [id];
            focus = nodeCandidate(doc.model, id);
        }
        const nodes = rootIds.map((id) => nodeView(doc, id, 0, maxDepth));
        attachNodeMindmap(nodes, doc);   // spec 20261216-0102 D7: マインドマップのノードの色・形（node.mindmap）
        // DB リンク（双方向 — spec 20261211-1033）: 列（つながり・相手の .out・状態）と、各ノードの相手のノード（見つからない組は出さない —
        // 画面と同じ）。古い形の列（target とセルの id）はセルの id を相手から引く（Fractal で開くと新しい形へ移る。相手は登録した note の
        // 全部で解く — 画面と同じ。解けない列は unresolved）
        const dbl = dbLinkViewOfOut(noteDir, abs, doc.original, {
            resolveLegacyTarget: await legacyTargetResolver(noteDir, doc.original, opts?.registeredFolders),
        });
        if (dbl) { attachDbLinks(nodes, dbl.values); }
        // spec 20261215-2351-mcp-database-gantt D4: 画面に出るものを全部（表示の設定・Database の列・ガントチャートの設定。値は正典 OutlinerModel が
        // 読んだ形 — 画面が開いたときと同じ）
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const m: any = doc.model;
        const columns = Array.isArray(m.columns) ? m.columns.filter((c: unknown) => c && typeof c === 'object').map((c: unknown) => JSON.parse(JSON.stringify(c))) : [];
        return {
            ok: true, kind: 'out', absPath: abs, noteDir, contentHash: doc.contentHash,
            title: doc.original.title ?? '', taskMode: !!doc.original.taskMode,
            viewMode: m.viewMode, taskScope: m.taskScope, taskFilter: m.taskFilter,
            pinnedTags: Array.isArray(doc.original.pinnedTags) ? doc.original.pinnedTags.filter((t: unknown) => typeof t === 'string') : [],
            searchFocusMode: !!doc.original.searchFocusMode,
            pagesDir: resolvePagesDir(abs, doc.noteDir, { pageDir: doc.original.pageDir, imageDir: doc.original.imageDir, fileDir: doc.original.fileDir }),
            nodeCount: Object.keys(doc.model.nodes).length,
            mindmap: mindmapView(doc),   // spec 20261216-0102 D7: マインドマップの設定（レイアウト・線・groups・relationships — 書くのは fractal_outliner）
            ...(focus ? { focus } : {}),
            ...(columns.length ? { columns } : {}),
            gantt: ganttSettingsView(m),
            ...(dbl ? { dbLinkColumns: dbl.columns, ...(dbl.relationsStatus === 'broken' ? { dbLinkRelationsUnreadable: true } : {}) } : {}),
            nodes,
            hint: 'ノードは id で指定すると確実です。書き込み（fractal_modify / fractal_add / fractal_attach / fractal_database）には expectedHash に contentHash を付けてください。'
                + ' Database の列（columns — 選択肢の名前は columns[].options）・セル（各ノードの columnValues）・ガントチャート（gantt と各ノードの gantt）・DB リンクを書くのは fractal_database。'
                + (dbl ? ' DB リンクの値（各ノードの dbLinks = 列の id → 相手のノード）は outline.relations から引いたもの（付け外しは fractal_database の link / unlink — outline.relations は直接書かない）。' : ''),
        };
    }

    // ── md → 本文・H1・見出し・subpage・添付 ──
    if (/\.(md|markdown)$/i.test(abs)) {
        const body = fs.readFileSync(abs, 'utf8');
        const noteDir = findNoteRoot(abs);
        const links = collectMdLinks(abs, body);
        // spec 20261208-1235-canvas-as-attachment D4 / D11（レビュー F19）: md の中のキャンバス（`[[題]](x.canvas)` = その md が持つ
        // キャンバス・isSubpage false = ふつうのリンク）。先は md の note の直下（正典 resolveCanvasLinkFromMd — 画面の絵・開くと同じ解き方）
        const canvasNote = canvasNoteDirForMd(abs, noteDir);
        const canvases = extractCanvasLinks(body).map((l) => {
            const p = resolveCanvasLinkFromMd(abs, l.url, canvasNote);
            return { title: l.title, href: l.url, isSubpage: l.isSubpage, ...(p ? { absPath: p, exists: true } : { exists: false }) };
        });
        const max = typeof a.maxBodyChars === 'number' && a.maxBodyChars > 0 ? a.maxBodyChars : MAX_BODY;
        return {
            ok: true, kind: 'md', absPath: abs, noteDir, contentHash: hashOfFile(abs),
            h1: extractFirstH1(body),
            owner: noteDir ? findMdOwner(noteDir, abs) : { kind: 'none' },
            headings: scanHeadings(body).map((h) => ({ level: h.level, text: h.text, line: h.line + 1, path: h.path })),
            subpages: links.subpages, images: links.images, files: links.files,
            ...(canvases.length ? { canvases } : {}),
            length: body.length,
            body: body.length > max ? body.slice(0, max) : body,
            ...(body.length > max ? { truncated: true } : {}),
            hint: '本文は直接編集してよい。H1 を変えるときは fractal_tree rename（md item）/ fractal_modify set-text（page）。添付・画像・subpage は fractal_attach / fractal_add（expectedHash に contentHash）。'
                + (canvases.length ? ' canvases は md のキャンバス（isSubpage: true の `[[題]](x.canvas)` = この md が持つキャンバス — ツリーの項目ではないので fractal_tree では扱えない。中身は absPath を fractal_get で読み、fractal_canvas で書く。.canvas は直接書かない）。' : ''),
        };
    }

    // ── .canvas → キャンバスの中身（spec 20261201-1713-canvas D1 / AC-9。書くのは fractal_canvas — spec 20261215-1541-mcp-canvas-write） ──
    if (abs.endsWith('.canvas')) {
        return getCanvas(abs);
    }
    throw new ToolError('INVALID', `fractal_get は Notes フォルダ / outline.note / .out / .md / .canvas を読みます: ${abs}`);
}

/**
 * ガントチャートの設定（画面と同じ読み方 — spec 20261215-2351 D4）: show = データベースモードの表の右に欄を出すか・scale = 目盛り（正典 scaleOf —
 * 知らない目盛りは画面と同じく日）・start / end / assignee = 欄が使っている今ある列の id（割り当てた列 — 正典 GanttCore.resolveColumns。欄を
 * 出しているのにまだ割り当てていなければ画面と同じ決め方 — 正典 planColumns・同じ名前の列 — の今ある列。列が無い・担当者が「なし」は null —
 * 欄を出すと足す）
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function ganttSettingsView(m: any): Json {
    const g = m.gantt && typeof m.gantt === 'object' && !Array.isArray(m.gantt) ? m.gantt : {};
    const cols = ganttColumnsForRead(m);
    return { show: g.show === true, scale: GanttRead.ops.scaleOf(m), start: cols.start, end: cols.end, assignee: cols.assignee };
}

/** ノード木（nodeView の結果）の各ノードに DB リンクの値を付ける（values = 列の id → ノードの id → 相手のノード） */
function attachDbLinks(views: NodeView[], values: Record<string, Record<string, Array<{ id: string; text: string }>>>): void {
    const walk = (v: NodeView) => {
        const links: Record<string, Array<{ id: string; text: string }>> = {};
        for (const colId of Object.keys(values)) {
            const list = values[colId][v.id];
            if (list && list.length) { links[colId] = list; }
        }
        if (Object.keys(links).length) { v.dbLinks = links; }
        for (const c of (Array.isArray(v.children) ? v.children : [])) { walk(c); }
    };
    for (const v of views) { walk(v); }
}

/**
 * canvas を正典 canvas-model.parseCanvas で読む（拡張機能・webview と同じ読み方 — L-20261027-mcp-mirror-drift）。
 * 返す canvas は正典が整えた D1 の形（欠けた欄の既定値・id の重複の振り直し・宙に浮いた矢印の除去は正典の規則）。
 * contentHash は読んだバイト列そのものの hash（読んでから hash を取るまでの間の変更を混ぜない）。
 * - 空のファイル: 新しい空のキャンバスとして読む（id = ファイル名。Fractal で開くのと同じ — empty: true）
 * - 未知の version（D9）: 中身をそのまま返し readOnly: true（Fractal も読み取り専用で開き、上書きしない）
 * - 壊れた JSON・version の無い JSON（Obsidian の JSON Canvas など）: INVALID（Fractal でも「開けません」。上書きもしない）
 */
function getCanvas(abs: string): Json {
    const buf = fs.readFileSync(abs);
    const contentHash = hashOfBuffer(buf);
    const parsed = canvasModel.parseCanvas(buf.toString('utf8'), { id: path.basename(abs, '.canvas') });
    if (!parsed.ok || !parsed.canvas) {
        const why = parsed.error === 'invalid-json' ? 'JSON として読めません' : 'Fractal のキャンバスの形（version を持つ JSON）ではありません';
        throw new ToolError('INVALID', `キャンバスが ${why}（Fractal でも「開けません」と出て、上書きはしません）: ${abs}`,
            { absPath: abs, contentHash, parseError: parsed.error ?? 'invalid-shape' });
    }
    const canvas = parsed.canvas;
    const items = Array.isArray(canvas.items) ? canvas.items : [];
    const edges = Array.isArray(canvas.edges) ? canvas.edges : [];
    const dir = path.dirname(abs);
    // 画像の src は canvas のフォルダからの相対パス（D5）。URL 形（data: 等）は解決しない
    const images = canvasModel.listImageSrcs(canvas).map((src) => {
        if (/^[a-z][a-z0-9+.-]*:/i.test(src)) { return { src }; }
        const p = path.resolve(dir, src);
        let exists = false;
        try { exists = fs.statSync(p).isFile(); } catch { /* 無い */ }
        return { src, absPath: p, exists };
    });
    // spec 20261207-0011-canvas-round2 D1: ファイルのカード（実体は note の files/）。`..`・絶対パス・スキームの src は Fractal が開かない
    // （正典 canvas-model.isSafeFileSrc）ので absPath を出さず unsafe: true
    // 開くかどうかは Fractal と同じ正典 classifyCanvasFileSrc（files/ の中の普通のファイルだけ — L-20261027-mcp-mirror-drift）。
    // files/ は note の直下の canvas なら note の files/（Notes）、ほかは .out 単体の添付と同じ規則（VS Code 単体の canvas）
    const noteRoot = findNoteRoot(abs);
    const fileDir = noteRoot && path.resolve(noteRoot) === path.resolve(dir) ? resolveMdFilesDir(noteRoot) : resolveFilesDir(abs);
    const fileItems = items.filter((it): it is Json => !!it && typeof it === 'object' && (it as Json).type === 'file');
    const files = canvasModel.listFileSrcs(canvas).map((src) => {
        const card = fileItems.find((it) => it.src === src);
        const meta = { src, name: typeof card?.name === 'string' ? card.name : '', ...(typeof card?.size === 'number' ? { size: card.size } : {}) };
        const r = classifyCanvasFileSrc(abs, [fileDir], src);
        if (r.status === 'unsafe') { return { ...meta, unsafe: true }; }
        // files/ の外（画像の置き場・note の直下の md など）は Fractal も「見つかりません」— 実体として返さない
        if (r.status === 'outside') { return { ...meta, exists: false, outside: true }; }
        return { ...meta, absPath: r.abs, exists: r.status === 'ok' };
    });
    return {
        ok: true, kind: 'canvas', absPath: abs, noteDir: findNoteRoot(abs), contentHash,
        title: typeof canvas.title === 'string' ? canvas.title : '',
        readOnly: parsed.readOnly,
        ...(parsed.error ? { parseError: parsed.error } : {}),
        ...(parsed.isNew ? { empty: true } : {}),
        itemCount: items.length, edgeCount: edges.length,
        canvas,
        images,
        files,
        hint: '中身（付箋・図形・線・フレーム・レイヤー・画像）を書くのは fractal_canvas（path にこの absPath・expectedHash にこの contentHash。.canvas を直接書かない）。名前の変更・削除・複製・別の note への移動は fractal_tree（item にこの absPath か id）。'
            + 'ただしツリーに無いキャンバス（md の `[[題]](x.canvas)`・ノードの欄 canvasId のもの — spec 20261208-1235）は fractal_tree の item ではない（NOT_FOUND）。md の本文・ノードの欄で指す（md と一緒に動く・写る）。'
            + 'type "file" の item はファイルのカード（src = note の files/ の実体・name・size。files に一覧 — exists:false・outside・unsafe のカードは Fractal でも開かない）。'
            + 'items の link（リンクカード）は In-App リンク: fractal://note/{note のフォルダ名}/md/{mdId}・/{outId}・/{outId}/{nodeId}・/{outId}/page/{pageId}・/canvas/{canvasId}・/file/{fileId}。'
            + 'カードに出すタイトル・冒頭はファイルに持たず、Fractal が開くたびにリンク先から引きます。',
    };
}

// ═══════════════════════════════════════════════════════════════════════════
// fractal_resolve
// ═══════════════════════════════════════════════════════════════════════════

export type ResolveKind = 'any' | 'note' | 'item' | 'node' | 'page' | 'heading';
export interface ResolveArgs { query: string; kind?: ResolveKind; match?: MatchMode; folders?: string[]; within?: string; limit?: number }

interface Cand extends Json { kind: string; title: string }

async function noteDirsOf(a: { folders?: string[] }, discover: Discover): Promise<string[]> {
    if (a.folders?.length) { return a.folders.map((f) => requireAbs(f, 'folders')); }
    return (await discover()).map((e) => e.path);
}

function safeStructure(dir: string) {
    try { return readStructure(dir); } catch { return null; }
}

export async function toolResolve(a: ResolveArgs, discover: Discover): Promise<Json> {
    if (!a.query || !String(a.query).trim()) { throw new ToolError('INVALID', 'query が必要です'); }
    const kind: ResolveKind = a.kind ?? 'any';
    const match: MatchMode = a.match ?? 'exact';
    const q = String(a.query);
    const cands: Cand[] = [];

    // within: .out の中のノード / md の中の見出し
    if (a.within) {
        const w = requireAbs(a.within, 'within');
        if (w.endsWith('.out')) {
            const doc = loadOut(w);
            for (const [id, n] of Object.entries(doc.model.nodes)) {
                if (!textMatches(n.text, q, match) && id !== q) { continue; }
                if (kind !== 'any' && kind !== 'node' && !(kind === 'page' && n.isPage)) { continue; }
                cands.push({ kind: n.isPage ? 'page' : 'node', title: truncate(firstLine(n.text), 80), ...nodeCandidate(doc.model, id), nodeId: id, outPath: w,
                    ...(n.isPage && n.pageId ? { pageMdPath: path.join(resolvePagesDir(w, doc.noteDir, doc.original), `${n.pageId}.md`) } : {}), contentHash: doc.contentHash });
            }
        } else if (/\.(md|markdown)$/i.test(w)) {
            const body = fs.readFileSync(w, 'utf8');
            for (const h of scanHeadings(body)) {
                if (headingMatches(h, q, match) || (match === 'exact' && h.path === q.trim())) {
                    cands.push({ kind: 'heading', title: h.text, level: h.level, line: h.line + 1, path: h.path, mdPath: w, contentHash: hashOfFile(w) });
                }
            }
        } else {
            throw new ToolError('INVALID', 'within は .out か .md の絶対パスです');
        }
    } else {
        if (kind === 'heading') { throw new ToolError('INVALID', 'kind: "heading" には within（md の絶対パス）が必要です'); }
        const dirs = await noteDirsOf(a, discover);
        for (const dir of dirs) {
            const s = safeStructure(dir);
            if (!s) { continue; }
            if (kind === 'any' || kind === 'note') {
                if (textMatches(s.noteTitle, q, match) || textMatches(path.basename(dir), q, match) || path.resolve(q) === dir) {
                    cands.push({ kind: 'note', title: s.noteTitle, noteDir: dir, dirName: path.basename(dir), absPath: dir, contentHash: s.contentHash });
                }
            }
            if (kind === 'any' || kind === 'item') {
                for (const it of flattenTree(buildTree(s))) {
                    if (textMatches(it.title, q, match) || it.id === q) {
                        cands.push({ kind: 'item', type: it.type, title: it.title, itemId: it.id, noteDir: dir, noteTitle: s.noteTitle,
                            folderPath: it.folderPath.join(' > '), ...(it.absPath ? { absPath: it.absPath, contentHash: hashOfFile(it.absPath) } : {}) });
                    }
                }
            }
            if (kind === 'any' || kind === 'page' || kind === 'node') {
                for (const it of flattenTree(buildTree(s)).filter((x: TreeItem) => x.type === 'out' && x.exists)) {
                    let doc;
                    try { doc = loadOut(it.absPath!); } catch { continue; }
                    for (const [id, n] of Object.entries(doc.model.nodes)) {
                        const isPage = !!(n.isPage && n.pageId);
                        if (kind === 'page' || kind === 'any') { if (!isPage) { continue; } }
                        let hit = textMatches(n.text, q, match);
                        let pageMdPath: string | undefined;
                        if (isPage) {
                            pageMdPath = path.join(resolvePagesDir(it.absPath!, dir, doc.original), `${n.pageId}.md`);
                            if (!hit) { try { const h1 = extractFirstH1(fs.readFileSync(pageMdPath, 'utf8')); hit = !!h1 && textMatches(h1, q, match); } catch { /* 無し */ } }
                        }
                        if (!hit) { continue; }
                        cands.push({ kind: isPage ? 'page' : 'node', title: truncate(firstLine(n.text), 80), nodeId: id, outPath: it.absPath, outTitle: it.title,
                            noteDir: dir, noteTitle: s.noteTitle, breadcrumb: nodeCandidate(doc.model, id).breadcrumb,
                            ...(pageMdPath ? { pageMdPath, contentHash: hashOfFile(pageMdPath) } : { contentHash: doc.contentHash }) });
                    }
                }
            }
        }
    }

    if (cands.length === 1) { return { ok: true, query: q, match, result: cands[0] }; }
    if (cands.length === 0) {
        throw new ToolError('NOT_FOUND', `「${q}」に${match === 'exact' ? '完全一致する' : '一致する'}ものが見つかりません。${match === 'exact' ? 'match: "contains" で探すか、' : ''}kind / folders / within を確かめてください。`, { query: q, match, kind });
    }
    const limit = a.limit && a.limit > 0 ? a.limit : 50;
    throw new ToolError('AMBIGUOUS', `「${q}」に一致するものが ${cands.length} 件あります。candidates から 1 つ選び、その id / absPath で指定してください（または kind / within / folders で絞る）。`,
        { query: q, match, kind, count: cands.length, candidates: cands.slice(0, limit) });
}

// ═══════════════════════════════════════════════════════════════════════════
// fractal_list_notes
// ═══════════════════════════════════════════════════════════════════════════

export interface ListNotesArgs { folders?: string[]; noteName?: string[]; includeItems?: boolean }

export async function toolListNotes(a: ListNotesArgs, discover: Discover, syncResolver?: (entries: FolderEntry[]) => (noteDir: string) => Json): Promise<Json> {
    // 監査 B-9: folders を渡したら自動検出しない（旧実装は常に全登録フォルダを返していた）
    const explicit = !!a.folders?.length;
    const entries: FolderEntry[] = explicit ? a.folders!.map((f) => ({ path: requireAbs(f, 'folders') })) : await discover();
    // spec 20261216-0102-mcp-remaining-parity D4 / D7: 各ノートの同期先・Fractal の同期の設定（tools-notes の noteSyncResolver）
    const syncOf = syncResolver ? syncResolver(entries) : null;
    const names = (a.noteName || []).map((n) => String(n).toLowerCase());
    const includeItems = a.includeItems ?? (explicit || names.length > 0);
    const notes: Json[] = [];
    const skipped: Json[] = [];
    for (const e of entries) {
        const s = safeStructure(e.path);
        if (!s) { skipped.push({ path: e.path, reason: fs.existsSync(e.path) ? 'outline.note が無いか壊れています' : 'フォルダがありません' }); continue; }
        if (names.length && !names.some((n) => s.noteTitle.toLowerCase().includes(n) || path.basename(e.path).toLowerCase().includes(n))) { continue; }
        const flat = flattenTree(buildTree(s));
        const counts: Record<string, number> = { out: 0, md: 0, canvas: 0, file: 0, folder: 0, folderLink: 0 };
        for (const it of flat) { counts[it.type] = (counts[it.type] || 0) + 1; }
        notes.push({
            noteDir: e.path, noteTitle: s.noteTitle, dirName: path.basename(e.path), outlineNotePath: s.outlineNotePath, contentHash: s.contentHash,
            ...(e.sources ? { sources: e.sources } : {}), counts, ...noteExtras(s),
            ...(syncOf ? { sync: syncOf(e.path) } : {}),
            ...(includeItems ? { items: flat.map((it) => ({
                id: it.id, type: it.type, title: it.title, folderPath: it.folderPath.join(' > '), ...(it.absPath ? { absPath: it.absPath, exists: it.exists } : {}),
                ...(it.color ? { color: it.color } : {}), ...(it.favorite ? { favorite: true } : {}), ...(it.type === 'folder' ? { collapsed: !!it.collapsed } : {}),
            })) } : {}),
        });
    }
    return { ok: true, autoDiscovered: !explicit, count: notes.length, notes, ...(skipped.length ? { skipped } : {}),
        ...(!includeItems ? { hint: 'items（.out / md / キャンバス / 添付 / フォルダ）は folders か noteName で絞るか includeItems: true で出ます' } : {}) };
}

/**
 * spec 20261216-0102-mcp-remaining-parity D7: note の画面に出るもの — ノートの名前の生の値（noteTitleSet: false = フォルダ名で出している）・
 * お気に入りの並び・同期先（outline.note の S3 / Google Drive — 正典 syncLocationOfStructure。読むだけ — 変えるのは fractal_notes）
 */
function noteExtras(s: ReturnType<typeof readStructure>): Json {
    const raw = s.raw || {};
    const loc = syncLocationOfStructure(raw);
    // お気に入りは画面の Favorites と同じく、ツリーにあって実体のある項目だけ（消えた項目の id は画面も出さない）
    const shown = new Set(flattenTree(buildTree(s))
        .filter((it) => it.type === 'folderLink' || (it.type !== 'folder' && it.type !== 'unknown' && it.exists !== false))
        .map((it) => it.id));
    return {
        noteTitleSet: typeof raw.noteTitle === 'string' && !!raw.noteTitle.trim(),
        favorites: s.favorites.filter((id) => shown.has(id)),
        // 同期先は fractal_list_notes と同じ形（sync.location — list_notes は established・fractals・effective も足す — tools-notes の noteSyncResolver）
        sync: { location: loc ? (loc.kind === 'gdrive' ? { kind: 'gdrive', folder: { id: loc.folder.id, name: loc.folder.name } } : { kind: 's3', bucketPath: loc.bucketPath })
            : (raw.googleDriveFolder === null ? { kind: 'none', googleDriveFolderCleared: true } : null) },
    };
}

// ═══════════════════════════════════════════════════════════════════════════
// fractal_doctor
// ═══════════════════════════════════════════════════════════════════════════

export async function toolDoctor(a: { noteDir: string }): Promise<Json> {
    const noteDir = requireAbs(a.noteDir, 'noteDir');
    const r = await runDoctor(noteDir);
    const counts = { ERROR: 0, WARN: 0, INFO: 0 } as Record<string, number>;
    for (const f of r.findings) { counts[f.level]++; }
    return {
        ok: true, noteDir: r.noteDir, status: statusOf(r.findings), counts, findings: r.findings,
        // 孤児は UI の Cleanup（cleanup-core.scanSingleNoteCore）と同じ判定
        cleanup: {
            orphanCount: r.orphans.length, orphans: r.orphans,
            // DB リンクの見つからない組（spec 20261211-1033 D5 — Clean Unused Files と同じ判定）
            ...(r.danglingPairs ? { danglingPairs: r.danglingPairs } : {}),
        },
        hint: 'doctor は読むだけです。修復するかはユーザーと相談してください（孤児・DB リンクの見つからない組は Fractal の Clean Unused Files で消せます）。',
    };
}

// ═══════════════════════════════════════════════════════════════════════════
// fractal_summary の node 指定（曖昧なら候補を返してエラー）
// ═══════════════════════════════════════════════════════════════════════════

export function resolveSummaryNode(notePath: string, node: string, match?: MatchMode): string {
    const doc = loadOut(requireAbs(notePath, 'note'));
    return resolveNodeRef(doc.model, node, { match, what: 'node' });
}
