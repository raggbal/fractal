/**
 * outdoc.ts — .out（Outliner）を正典 OutlinerModel（src/webview/outliner-model.js）で読み書きする。
 *
 * 画面（outliner.js）と同じモデルを通すので、ノードの初期値・tags（parseTags）・taskMode の checkbox・
 * 追加 / 移動の位置の意味が UI と一致する（監査 B-3 / B-4 / B-5 の原因だった mjs の書き直しを廃止）。
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
// @ts-ignore — CJS の素の JS（webview と共用。module.exports = Model）
import OutlinerModelCjs from '../../../src/webview/outliner-model.js';
// @ts-ignore — CJS の素の JS（webview と共用。module.exports = OutlinerGantt）。依存関係の読み方の正典（fractal_get のノードの gantt.deps）
import OutlinerGanttCjs from '../../../src/webview/outliner-gantt.js';
import { resolvePagesDir, resolveImagesDir, resolveFilesDir } from '../../../src/shared/flat-layout';
import { ToolError, atomicWriteFile, hashOfBuffer } from './guard';

export interface OutNode {
    id: string;
    parentId: string | null;
    children: string[];
    text: string;
    tags: string[];
    isPage: boolean;
    pageId: string | null;
    collapsed: boolean;
    checked: boolean | null;
    subtext: string;
    images: string[];
    filePath: string | null;
    [k: string]: unknown;
}

export interface OutlinerModel {
    title: string;
    rootIds: string[];
    nodes: Record<string, OutNode>;
    taskMode: boolean;
    taskScope: 'top' | 'all';
    getNode(id: string): OutNode | null;
    addNode(parentId: string | null, afterId: string | null, text: string): OutNode;
    addNodeAtStart(parentId: string | null, text: string): OutNode;
    addNodeBefore(parentId: string | null, beforeId: string | null, text: string): OutNode;
    removeNode(id: string): void;
    updateText(id: string, text: string): unknown;
    addImage(id: string, rel: string): void;
    moveNode(id: string, newParentId: string | null, afterId: string | null): boolean;
    isDescendant(nodeId: string, potentialAncestorId: string): boolean;
    makePage(id: string): string | null;
    removePage(id: string): string | null;
    getDescendantIds(id: string): string[];
    serialize(): Record<string, unknown>;
}

interface ModelCtor {
    new (data: unknown): OutlinerModel;
    parseTags(text: string): string[];
    generatePageId(): string;
    generateNodeId(): string;
}
export const Model = OutlinerModelCjs as unknown as ModelCtor;

export interface LoadedOut {
    absPath: string;
    noteDir: string;
    original: Record<string, any>;
    model: OutlinerModel;
    contentHash: string | null;
    /**
     * 読み込んだときの中身の hash（saveOut が書く直前に disk と比べる — 違えば CONFLICT。2026-12-16 見直し A: 読んでから書くまでの間に
     * 画面が保存した .out を上書きしない。その間にこの呼び出しが自分で書いた中身なら通す）
     */
    baseHash?: string;
}

export function loadOut(absPath: string): LoadedOut {
    let buf: Buffer;
    try { buf = fs.readFileSync(absPath); } catch { throw new ToolError('NOT_FOUND', `.out が見つかりません: ${absPath}`, { absPath }); }
    const raw = buf.toString('utf8');
    let original: Record<string, any>;
    try { original = JSON.parse(raw); } catch (e: any) {
        throw new ToolError('INVALID', `.out が JSON として読めません（${e?.message}）。手で直すか Fractal で開き直してください: ${absPath}`, { absPath });
    }
    if (!original || typeof original !== 'object') { throw new ToolError('INVALID', `.out の中身が不正です: ${absPath}`); }
    original.nodes = original.nodes || {};
    original.rootIds = original.rootIds || [];
    // Model は渡した data を共有するので、元を残すため複製してから渡す
    const model = new Model(JSON.parse(JSON.stringify(original)));
    const h = hashOfBuffer(buf);
    return { absPath, noteDir: path.dirname(absPath), original, model, contentHash: h, baseHash: h };
}

/**
 * OutlinerModel.serialize が持たない top-level のキー（pageDir 等）を UI の serializeForSave と同じ順で引き継ぐ。model が持つキー（ここに並べる）は
 * model の値だけ（model が落としたもの — 例 gantt の { show: false }・既定の値 — を元の中身から戻さない。画面の保存と同じ — 2026-12-15 の
 * 洗い出し §5 / spec 20261215-2351-mcp-database-gantt）
 */
const MODEL_OWNED = new Set(['version', 'rootIds', 'nodes', 'title', 'columns', 'taskMode', 'taskScope', 'taskFilter', 'viewMode', 'mindmap', 'gantt']);
const UI_ORDER = ['searchFocusMode', 'pageDir', 'imageDir', 'fileDir', 'sidePanelWidth', 'sidePanelOutlineWidth', 'pinnedTags'];

export function serializeOut(model: OutlinerModel, original: Record<string, any>): string {
    const data: Record<string, unknown> = model.serialize();
    for (const k of UI_ORDER) {
        if (k in original && !(k in data)) { data[k] = original[k]; }
    }
    for (const k of Object.keys(original)) {
        if (!MODEL_OWNED.has(k) && !(k in data)) { data[k] = original[k]; }
    }
    return JSON.stringify(data, null, 2);
}

export function saveOut(doc: LoadedOut): void {
    atomicWriteFile(doc.absPath, serializeOut(doc.model, doc.original), 'utf8', { baseHash: doc.baseHash });
}

// ─── dir 解決（正典 flat-layout） ──────────────────────

export function hintsOf(original: Record<string, any>) {
    return { pageDir: original.pageDir, imageDir: original.imageDir, fileDir: original.fileDir };
}
export function pagesDirOf(doc: LoadedOut): string { return resolvePagesDir(doc.absPath, doc.noteDir, hintsOf(doc.original)); }
export function imagesDirOf(doc: LoadedOut): string { return resolveImagesDir(doc.absPath, doc.noteDir, hintsOf(doc.original)); }
export function filesDirOf(doc: LoadedOut): string { return resolveFilesDir(doc.absPath, doc.noteDir, hintsOf(doc.original)); }
export function pagePathOf(doc: LoadedOut, pageId: string): string { return path.join(pagesDirOf(doc), `${pageId}.md`); }

// ─── ノードの特定（D4: 既定 exact・曖昧なら候補を返してエラー） ─────

export type MatchMode = 'exact' | 'prefix' | 'contains';

export function firstLine(text: string): string {
    return String(text || '').split('\n')[0];
}

export function breadcrumbOf(model: OutlinerModel, id: string): string {
    const parts: string[] = [];
    let cur = model.nodes[id];
    let guard = 0;
    while (cur && cur.parentId && guard++ < 200) {
        const p = model.nodes[cur.parentId];
        if (!p) { break; }
        parts.unshift(truncate(firstLine(p.text) || '(空)', 40));
        cur = p;
    }
    return parts.join(' > ');
}

export function truncate(s: string, n: number): string {
    return s.length > n ? s.slice(0, n - 1) + '…' : s;
}

export function nodeCandidate(model: OutlinerModel, id: string) {
    const n = model.nodes[id];
    return {
        id,
        text: truncate(firstLine(n?.text || ''), 80),
        breadcrumb: breadcrumbOf(model, id),
        ...(n?.isPage ? { isPage: true } : {}),
    };
}

export function textMatches(text: string, ref: string, match: MatchMode): boolean {
    const full = String(text || '').trim();
    const head = firstLine(text).trim();
    const r = String(ref).trim();
    if (match === 'exact') { return full === r || head === r; }
    const lf = full.toLowerCase();
    const lr = r.toLowerCase();
    if (match === 'prefix') { return lf.startsWith(lr); }
    return lf.includes(lr);
}

/**
 * ノードを id か本文で特定する。
 * - id が一致すればそれ
 * - 本文は match（既定 exact = 本文全体か先頭行が完全一致）。0 件なら NOT_FOUND（部分一致の候補付き）、
 *   2 件以上なら AMBIGUOUS（候補 = id / 本文 / パンくず）。黙って先頭を選ばない（監査 B-8）
 */
export function resolveNodeRef(model: OutlinerModel, ref: string, opts: { match?: MatchMode; what: string }): string {
    const match = opts.match ?? 'exact';
    // id は自分の鍵だけ（本文が "constructor" / "toString" / "__proto__" のノードを、Object.prototype に当たって id として扱わない —
    // 2026-12-16 の見直し）
    if (Object.prototype.hasOwnProperty.call(model.nodes, ref) && model.nodes[ref]) { return ref; }
    const hits = Object.keys(model.nodes).filter((id) => textMatches(model.nodes[id].text, ref, match));
    if (hits.length === 1) { return hits[0]; }
    if (hits.length === 0) {
        const suggestions = match === 'contains' ? [] : Object.keys(model.nodes)
            .filter((id) => textMatches(model.nodes[id].text, ref, 'contains')).slice(0, 10)
            .map((id) => nodeCandidate(model, id));
        throw new ToolError('NOT_FOUND',
            `${opts.what}「${ref}」に${match === 'exact' ? '完全一致する' : '一致する'}ノードがありません。${suggestions.length ? 'suggestions の id で指定するか、match: "contains" を使ってください。' : 'fractal_get でノード木を確かめてください。'}`,
            { ref, match, suggestions });
    }
    const candidates = hits.slice(0, 30).map((id) => nodeCandidate(model, id));
    throw new ToolError('AMBIGUOUS',
        `${opts.what}「${ref}」に一致するノードが ${hits.length} 件あります。candidates の id で指定してください（黙って選びません）。`,
        { ref, match, count: hits.length, candidates });
}

// ─── 位置（UI の addNode / moveNode と同じ意味） ─────────────

export type Position = 'child' | 'first' | 'after' | 'before';

/**
 * 新しいノードを UI と同じ規則で足す（outliner-model.js）。
 * - child（既定）: ref の子の末尾（ref 無し = ルートの末尾）= UI の addNode(parentId, null)
 * - first: ref の子の先頭（ref 無し = ルートの先頭）= addNodeAtStart
 * - after: ref の直後の兄弟 = addNode(ref.parentId, ref.id)
 * - before: ref の直前の兄弟 = addNodeBefore(ref.parentId, ref.id)
 */
export function addNodeAt(model: OutlinerModel, refId: string | null, position: Position, text: string): OutNode {
    if (position === 'after' || position === 'before') {
        if (!refId) { throw new ToolError('INVALID', `position: "${position}" には基準ノード（parent）が必要です`); }
        const ref = model.nodes[refId];
        return position === 'after' ? model.addNode(ref.parentId || null, refId, text) : model.addNodeBefore(ref.parentId || null, refId, text);
    }
    if (position === 'first') { return model.addNodeAtStart(refId, text); }
    return model.addNode(refId, null, text);
}

/** 既存ノードを UI の moveNode で動かす（位置の意味は addNodeAt と同じ）。自分・子孫の中へは動かさない */
export function moveNodeTo(model: OutlinerModel, nodeId: string, refId: string | null, position: Position): void {
    let newParent: string | null;
    let afterId: string | null;
    if (position === 'after' || position === 'before') {
        if (!refId) { throw new ToolError('INVALID', `position: "${position}" には基準ノード（moveTo）が必要です`); }
        if (refId === nodeId) { throw new ToolError('INVALID', '自分自身を基準に移動できません'); }
        const ref = model.nodes[refId];
        newParent = ref.parentId || null;
        if (position === 'after') {
            afterId = refId;
        } else {
            const sibs = (newParent ? model.nodes[newParent].children : model.rootIds).filter((x) => x !== nodeId);
            const i = sibs.indexOf(refId);
            afterId = i > 0 ? sibs[i - 1] : null;
        }
    } else {
        newParent = refId;
        if (position === 'first') { afterId = null; } else {
            const sibs = (newParent ? model.nodes[newParent].children : model.rootIds).filter((x) => x !== nodeId);
            afterId = sibs.length ? sibs[sibs.length - 1] : null;
        }
    }
    if (newParent && (newParent === nodeId || model.isDescendant(newParent, nodeId))) {
        throw new ToolError('INVALID', 'ノードを自分自身・自分の子孫の中へは移動できません');
    }
    model.moveNode(nodeId, newParent, afterId);
}

// ─── fractal_get のノード木 ─────────────────────────

export interface NodeView {
    id: string;
    text: string;
    children?: NodeView[];
    childCount?: number;
    checked?: boolean;
    isPage?: true;
    pageId?: string;
    pageMdPath?: string;
    images?: string[];
    filePath?: string;
    fileAbsPath?: string;
    /** spec 20261208-1235-canvas-as-attachment D5 / D11: ノードのキャンバス（欄 canvasId のまま — 実体は note の直下の `<canvasId>.canvas`） */
    canvasId?: string;
    canvasPath?: string;
    subtext?: string;
    tags?: string[];
    collapsed?: true;
    /** DB リンクの値（列の id → 相手のノード — spec 20261211-1033。tools-read の fractal_get が付ける） */
    dbLinks?: Record<string, Array<{ id: string; text: string }>>;
    /**
     * Database Mode のセルの値（列の id → 表に出ている値 — spec 20261215-2351-mcp-database-gantt D4）: 文字・日付（YYYY-MM-DD / YYYY-MM-DDTHH:MM —
     * ガントの開始日・終了日の列の親は表と同じ親の日付）・選択肢の id の並び（今ある選択肢だけ — 名前は .out の columns[].options）。空のセル・
     * outline の列（ノードの text）・DB リンク列（dbLinks）は入れない
     */
    columnValues?: Record<string, unknown>;
    /** ガントチャートの開始日・終了日（spec 20261211-1109。ガントの列を割り当てた .out だけ。親は状態も）と依存関係・自動の印 */
    gantt?: NodeGanttView;
}

/**
 * ノードのガントチャートの日付（fractal_get）。値は画面の表と同じ正典（OutlinerModel.GanttCore.parentDates）: 自動の親
 * （parent: 'auto'）は子の最初〜最後（保存のときに子から書き直す値 — 古い版が残した古い値でなく、今の子から計算した値）、
 * 独立の親（parent: 'independent'）は自分の日付（子を足す・動かす・消すでは変わらない）、葉は自分の値。
 * deps・unusedDeps・auto は画面のガントチャートに出るもの（spec 20261215-2351 D4 — 正典 OutlinerGantt.depsOf / analyzeLinks・GanttCore.isAutoMarked）
 */
export interface NodeGanttView {
    start?: string;
    end?: string;
    parent?: 'auto' | 'independent';
    /** 前のタスク（node.gantt.deps のうち今あるノード — 「このタスクが終わったら始める」の前。画面の矢印） */
    deps?: string[];
    /** 予定の計算に使っていない前のタスク（親と子のあいだ — family・輪の上 — cycle。画面では赤い破線） */
    unusedDeps?: Array<{ id: string; reason: 'family' | 'cycle' }>;
    /** 自動の親の印（node.gantt.auto — 保存のたびに子の最初〜最後に書き直す） */
    auto?: true;
}
interface GanttCoreApi {
    viewOf(model: OutlinerModel): { cols: { start: { id: string }; end: { id: string } } | null };
    parentDates(model: OutlinerModel, view: unknown, id: string): { start: string; end: string; mode: 'auto' | 'independent' } | null;
    isAutoMarked(node: unknown): boolean;
}
const GanttCore = (OutlinerModelCjs as unknown as { GanttCore: GanttCoreApi }).GanttCore;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const DatabaseCore = (OutlinerModelCjs as unknown as { DatabaseCore: any }).DatabaseCore;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const Gantt: any = OutlinerGanttCjs;
/** doc ごとに 1 回だけ計算する（nodeView はノードごとに呼ばれる）: ガントの表の view・依存関係（使っていないつながり — to → [from, reason]） */
interface DocViews { gantt: ReturnType<GanttCoreApi['viewOf']>; unused: Record<string, Array<{ id: string; reason: 'family' | 'cycle' }>> | null }
const docViews = new WeakMap<LoadedOut, DocViews>();

/**
 * ガントチャートの欄が使う列（{ start, end, assignee } — 今ある列の id か null）。割り当てた列（model.gantt — 正典 GanttCore.resolveColumns）。
 * 欄を出している（gantt.show）のにまだ割り当てていない役は、画面と同じ決め方（正典 OutlinerGantt.planColumns — 前に足した列・7 つの表示の
 * 言語の同じ名前の列）で使う今ある列（画面は欄を描く前に割り当てる。足すことになる — まだ無い — 列は null）。spec 20261215-2351 D4
 * （2026-12-16 の見直し）
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function ganttColumnsForRead(model: any): { start: string | null; end: string | null; assignee: string | null } {
    const cols = Array.isArray(model && model.columns) ? model.columns : [];
    const exists = (c: { id?: unknown } | null | undefined): string | null => (c && typeof c.id === 'string' && cols.some((x: { id?: unknown }) => x && x.id === c.id) ? c.id : null);
    const g = model && model.gantt && typeof model.gantt === 'object' && !Array.isArray(model.gantt) ? model.gantt : {};
    const r = (GanttCore as unknown as { resolveColumns(m: unknown): Record<string, { id: string } | null> }).resolveColumns(model);
    if (g.show !== true) { return { start: exists(r.start), end: exists(r.end), assignee: exists(r.assignee) }; }
    const plan = Gantt.planColumns(model);
    return { start: exists(plan.start), end: exists(plan.end), assignee: exists(plan.assignee) };
}
/**
 * 画面が欄を描くときと同じに読む model（欄を出していて開始日・終了日をまだ割り当てていなければ、ganttColumnsForRead の列を割り当てたものと
 * して — 表の親の日付・バーの日付）。model は書き換えない（割り当てるのは読む写しの gantt だけ）
 */
function ganttReadModel(model: OutlinerModel): OutlinerModel {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const m: any = model;
    const g = m.gantt && typeof m.gantt === 'object' && !Array.isArray(m.gantt) ? m.gantt : null;
    if (!g || g.show !== true) { return model; }
    const r = (GanttCore as unknown as { resolveColumns(x: unknown): Record<string, { id: string } | null> }).resolveColumns(model);
    if (r.start && r.end) { return model; }
    const planned = ganttColumnsForRead(model);
    if (!planned.start || !planned.end) { return model; }
    const view = Object.create(model);   // nodes / columns / rootIds は同じもの
    view.gantt = { ...g, start: planned.start, end: planned.end };
    return view;
}
function viewsOf(doc: LoadedOut): DocViews {
    let v = docViews.get(doc);
    if (!v) {
        v = { gantt: GanttCore.viewOf(ganttReadModel(doc.model)), unused: null };
        // 依存関係のある .out だけ、使っていないつながりを正典 analyzeLinks で数える（画面の赤い破線と同じ）
        const anyDeps = Object.keys(doc.model.nodes).some((id) => Gantt.depsOf(doc.model, id).length > 0);
        if (anyDeps) {
            const unused: DocViews['unused'] = Object.create(null);
            for (const L of Gantt.analyzeLinks(doc.model).links as Array<{ from: string; to: string; invalid: 'family' | 'cycle' | null }>) {
                if (L.invalid) { (unused![L.to] || (unused![L.to] = [])).push({ id: L.from, reason: L.invalid }); }
            }
            v.unused = unused;
        }
        docViews.set(doc, v);
    }
    return v;
}
function ganttOfNode(doc: LoadedOut, id: string): NodeGanttView | null {
    const views = viewsOf(doc);
    const view = views.gantt;
    const out: NodeGanttView = {};
    if (view.cols) {
        const pd = GanttCore.parentDates(doc.model, view, id);
        if (pd) {
            if (pd.start) { out.start = pd.start; }
            if (pd.end) { out.end = pd.end; }
            out.parent = pd.mode;
        } else {
            const cv = (doc.model.nodes[id] as { columnValues?: Record<string, unknown> }).columnValues || {};
            const s = cv[view.cols.start.id], e = cv[view.cols.end.id];
            if (typeof s === 'string' && s) { out.start = s; }
            if (typeof e === 'string' && e) { out.end = e; }
        }
    }
    const deps: string[] = Gantt.depsOf(doc.model, id);
    if (deps.length) { out.deps = deps.slice(); }
    const unused = views.unused && views.unused[id];
    if (unused && unused.length) { out.unusedDeps = unused.map((u) => ({ ...u })); }
    if (GanttCore.isAutoMarked(doc.model.nodes[id])) { out.auto = true; }
    return Object.keys(out).length ? out : null;
}
/** 表に出ているセルの値（正典 DatabaseCore.shownCellValue — 画面の表と同じ。選択肢は今ある選択肢だけ） */
function cellsOfNode(doc: LoadedOut, id: string): Record<string, unknown> | null {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const model: any = doc.model;
    const cols: Array<Record<string, unknown>> = Array.isArray(model.columns) ? model.columns : [];
    if (!cols.length) { return null; }
    const view = viewsOf(doc).gantt;
    const out: Record<string, unknown> = {};
    for (const c of cols) {
        if (!c || typeof c.id !== 'string' || c.type === 'outliner' || c.type === 'dblink') { continue; }
        let v = DatabaseCore.shownCellValue(model, view, id, c);
        if (c.type === 'multiselect') {
            v = Array.isArray(v) ? v.filter((oid: unknown) => typeof oid === 'string' && DatabaseCore.findOptionById(c, oid)) : [];
            if (!(v as unknown[]).length) { continue; }
        } else if (v === null || v === undefined || v === '' || (Array.isArray(v) && !v.length)) {
            continue;
        }
        out[c.id] = JSON.parse(JSON.stringify(v));
    }
    return Object.keys(out).length ? out : null;
}

export function nodeView(doc: LoadedOut, id: string, depth: number, maxDepth: number | null): NodeView {
    const n = doc.model.nodes[id];
    const v: NodeView = { id, text: n.text || '' };
    const cells = cellsOfNode(doc, id);
    if (cells) { v.columnValues = cells; }
    const g = ganttOfNode(doc, id);
    if (g) { v.gantt = g; }
    if (n.checked === true || n.checked === false) { v.checked = n.checked; }
    if (n.isPage && n.pageId) { v.isPage = true; v.pageId = n.pageId; v.pageMdPath = pagePathOf(doc, n.pageId); }
    if (n.images && n.images.length) { v.images = n.images.slice(); }
    if (n.filePath) { v.filePath = n.filePath; v.fileAbsPath = path.resolve(doc.noteDir, n.filePath); }
    // spec 20261208-1235 D11: ノードの欄 canvasId はそのまま出す（1 段の名前だけ — note の直下の実体のパスも）
    const canvasId = (n as { canvasId?: unknown }).canvasId;
    if (typeof canvasId === 'string' && canvasId && !/[/\\]/.test(canvasId)) {
        v.canvasId = canvasId;
        v.canvasPath = path.join(doc.noteDir, `${canvasId}.canvas`);
    }
    if (n.subtext) { v.subtext = n.subtext; }
    if (n.tags && n.tags.length) { v.tags = n.tags.slice(); }
    if (n.collapsed) { v.collapsed = true; }
    const kids = (n.children || []).filter((c) => doc.model.nodes[c]);
    if (kids.length) {
        if (maxDepth !== null && depth >= maxDepth) { v.childCount = kids.length; } else {
            v.children = kids.map((c) => nodeView(doc, c, depth + 1, maxDepth));
        }
    }
    return v;
}
