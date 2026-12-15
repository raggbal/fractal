/**
 * tools-outliner.ts — fractal_outliner（.out の設定とマインドマップ — spec 20261216-0102-mcp-remaining-parity D1 / D2 / D6 / D7 / ADR-0022）
 *
 * - op: view-mode（表示モード — 正典 normalizeViewMode で書くだけ。画面の後始末は開いた画面がする — L-20261109-view-mode-residue-on-switch）・
 *   task-mode（ON の範囲 top / all・OFF — 正典 enableTaskMode / disableTaskMode）・hide-completed（正典 setTaskFilter）・archive-completed
 *   （正典 collectArchiveTargets / serializeSubtree → host の正典 task-archive.archiveTasksToDailyNotes）・pin-tag / edit-pinned-tag /
 *   unpin-tag / move-pinned-tag（正典 OutlinerModel.PinnedTags）・search-focus（検索のフォーカスモード）・mindmap-layout・node-style（色と形）・
 *   add-group / rename-group / remove-group・add-relation / remove-relation（正典 mindmap-model.js）。どれも画面（outliner.js・
 *   mindmap-interactions.js）から切り出して画面も呼ぶ関数で、ここには引数を確かめて呼ぶ所だけを書く（L-20261027-mcp-mirror-drift）
 * - 書き込みの決まりは fractal_canvas と同じ: ops は順に全部当てるか何も書かない（dailynotes.out・台帳も記録から戻す）・ref・dryRun・
 *   expectedHash → CONFLICT・書く直前に読む・tmp に書いて rename・一番上と op の欄も strict・上限。op の前ごとに保存の書き直し（GanttCore.
 *   applyAutoParents — 画面の undo の snapshot と同じ）を当て、1 回に並べた op も 1 つずつの操作と同じ中身にする
 * - fractal_get の .out が返すマインドマップの設定と node.mindmap（D7）もここ（mindmapView / attachNodeMindmap）
 */
import * as path from 'node:path';
// @ts-ignore — CJS の素の JS（webview と共用）。マインドマップの設定・グループ・関係線・ノードの色と形の正典
import mindmapModelCjs from '../../../src/webview/mindmap-model.js';
import { archiveTasksToDailyNotes } from '../../../src/shared/task-archive';
import { ToolError, assertInside, checkExpectedHash, hashOfFile, lockNote, requireAbs, requireFile, requireNoteRoot } from './guard';
import { LoadedOut, MatchMode, Model, NodeView, filesDirOf, loadOut, pagesDirOf, resolveNodeRef, saveOut } from './outdoc';
import { WriteCtx, runWrite } from './runtime';
import { finish, openFm } from './tools-write';

type Json = Record<string, unknown>;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const MM: any = mindmapModelCjs;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const M: any = Model;

/** 1 回に受ける op の数の上限（fractal_canvas と同じ） */
export const MAX_OUTLINER_OPS = 1000;
/**
 * 1 回の呼び出しの op が指すノードの数の合計の上限（1 op の nodes は 2 万まで — ops 1000 と掛けて 2000 万を読まない。見直し 3 回目 b の 5）。
 * 一番大きい .out のノードの数（fractal_modify の paste の上限 2 万）と同じ
 */
export const MAX_OUTLINER_NODE_REFS = 20_000;
/** 文字の欄（グループの名前・ピン留めのタグ）の上限 */
export const MAX_OUTLINER_TEXT = 1000;
/** ピン留めのタグの数・グループと関係線の数の上限（呼び出しの後 — 前からそれより多い .out は、増やさなければ書ける） */
export const MAX_PINNED_TAGS = 1000;
export const MAX_MINDMAP_GROUPS = 10_000;
export const MAX_MINDMAP_RELATIONS = 10_000;
const REF_RE = /^[A-Za-z0-9_-]{1,64}$/;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type OutlinerOp = { op: string; [k: string]: any };
export interface OutlinerArgs { note: string; ops?: OutlinerOp[]; expectedHash?: string; dryRun?: boolean; match?: MatchMode }

export async function toolOutliner(a: OutlinerArgs): Promise<Json> {
    const ops = Array.isArray(a.ops) ? a.ops : [];
    if (!ops.length) { throw new ToolError('INVALID', 'ops が空です（何を変えるかを ops に並べてください）'); }
    if (ops.length > MAX_OUTLINER_OPS) { throw new ToolError('INVALID', `ops は 1 回に ${MAX_OUTLINER_OPS} 個までです（${ops.length} 個）`); }
    const nodeRefs = ops.reduce((n, op) => n + (Array.isArray(op.nodes) ? op.nodes.length : 0), 0);
    if (nodeRefs > MAX_OUTLINER_NODE_REFS) {
        throw new ToolError('INVALID', `1 回の ops が指すノード（nodes）は合わせて ${MAX_OUTLINER_NODE_REFS} 個までです（${nodeRefs} 個 — ops を分けて呼んでください）`, { max: MAX_OUTLINER_NODE_REFS });
    }
    const refNames = new Set<string>();
    ops.forEach((op, i) => {
        if (op.ref === undefined) { return; }
        if (typeof op.ref !== 'string' || !REF_RE.test(op.ref)) { throw opError(i, op, new ToolError('INVALID', `ref は英数字・_・- の 1〜64 文字にしてください（${JSON.stringify(op.ref)}）`)); }
        if (refNames.has(op.ref)) { throw opError(i, op, new ToolError('INVALID', `ref "${op.ref}" が 2 回あります（ref は 1 回の呼び出しの中で 1 つずつ）`)); }
        refNames.add(op.ref);
    });
    const outPath = requireAbs(a.note, 'note');
    requireFile(outPath, 'note', '.out');
    const root = requireNoteRoot(outPath, 'note');
    // archive-completed は運んだノードを元の .out から外す（page md・画像・添付は dailynotes.out が持つ — 置き場が違う古い形で写したものは、
    // 元が孤児になればゴミ箱へ: 別の .out への移動と同じ）
    const destructive = ops.some((op) => op.op === 'archive-completed');

    const out = await runWrite({ roots: [root], dryRun: a.dryRun, destructive }, { outPath, root }, async (x, ctx) => {
        const lock = checkExpectedHash(x.outPath, a.expectedHash);
        const doc = loadOut(x.outPath);
        const run = new OutlinerOps(doc, x.root, ctx, a.match);
        const before = JSON.stringify(snapshotOf(doc));
        for (let i = 0; i < ops.length; i++) {
            try {
                // 画面の 1 操作ごとの保存の書き直し（自動の親の日付 — undo の snapshot が serialize を通る）を op の前ごとに
                M.GanttCore.applyAutoParents(doc.model);
                run.apply(ops[i], i);
            } catch (e) {
                throw opError(i, ops[i], e);
            }
        }
        const changed = JSON.stringify(snapshotOf(doc)) !== before;
        if (changed) { saveOut(doc); }
        return {
            op: 'outliner', absPath: x.outPath, noteDir: x.root,
            ...(ctx.dryRun ? {} : { contentHash: hashOfFile(x.outPath) }),
            ...(changed ? {} : { unchanged: true }),
            refs: run.refs,
            results: run.results,
            ...settingsView(doc),
            ...lockNote(lock),
            hint: ctx.dryRun
                ? 'dryRun — 書いていません（contentHash は返しません。新しい id も本番では別の値）。書くときは dryRun を外して同じ ops を送り、expectedHash には今の contentHash（fractal_get）を付ける。'
                : '続けて書くときは contentHash を expectedHash に。中身は fractal_get（absPath）で読める。',
        };
    });
    return finish(out, destructive);
}

/** op の失敗を「どの op か」付きにする（ToolError は code のまま。ほかは FAILED） */
function opError(i: number, op: OutlinerOp, e: unknown): ToolError {
    const label = `ops[${i}]（${String(op && op.op)}）`;
    if (e instanceof ToolError) {
        if (e.details && e.details.opIndex !== undefined) { return e; }
        return new ToolError(e.code, `${label}: ${e.message}`, { ...e.details, opIndex: i, op: op && op.op });
    }
    return new ToolError('FAILED', `${label}: ${String((e as Error)?.message || e)}`, { opIndex: i, op: op && op.op });
}

/** 変わったかを見る中身（model.serialize と、画面の保存が model の外から書く欄 — pinnedTags・searchFocusMode） */
function snapshotOf(doc: LoadedOut): Json {
    return { m: doc.model.serialize(), pinnedTags: doc.original.pinnedTags, searchFocusMode: doc.original.searchFocusMode };
}

// ═══════════════════════════════════════════════════════════════════════════
// fractal_get の .out（D7）— 画面に出る設定とマインドマップ
// ═══════════════════════════════════════════════════════════════════════════

/** マインドマップの設定（正典 normalizeMindmapSettings で読んだ値 — 既定も埋めて返す） */
export function mindmapView(doc: LoadedOut): Json {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const s = (doc.model as any).mindmap || {};
    return JSON.parse(JSON.stringify(s));
}

/** fractal_outliner の返り値の設定（書いた後の値） */
function settingsView(doc: LoadedOut): Json {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const m = doc.model as any;
    return {
        settings: {
            viewMode: m.viewMode, taskMode: !!m.taskMode, taskScope: m.taskScope, taskFilter: m.taskFilter,
            pinnedTags: Array.isArray(doc.original.pinnedTags) ? doc.original.pinnedTags.slice() : [],
            searchFocusMode: !!doc.original.searchFocusMode,
            mindmap: mindmapView(doc),
        },
    };
}

/** ノード木（nodeView の結果）の各ノードに node.mindmap（色・形・浮かせた位置 — null の欄は出さない）を付ける */
export function attachNodeMindmap(views: NodeView[], doc: LoadedOut): void {
    const walk = (v: NodeView & { mindmap?: Json }) => {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const n = (doc.model.nodes as any)[v.id];
        const mm = n && n.mindmap && typeof n.mindmap === 'object' ? n.mindmap : null;
        if (mm) {
            const o: Json = {};
            for (const k of Object.keys(mm)) { if (mm[k] !== null && mm[k] !== undefined) { o[k] = JSON.parse(JSON.stringify(mm[k])); } }
            if (Object.keys(o).length) { v.mindmap = o; }
        }
        for (const c of (Array.isArray(v.children) ? v.children : [])) { walk(c); }
    };
    for (const v of views) { walk(v); }
}

// ═══════════════════════════════════════════════════════════════════════════
// op を当てる
// ═══════════════════════════════════════════════════════════════════════════

const VIEW_MODES = ['outliner', 'database', 'mindmap'];

class OutlinerOps {
    readonly refs: Record<string, string> = Object.create(null);
    private readonly refKinds: Record<string, 'group' | 'relation'> = Object.create(null);
    readonly results: Json[] = [];
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    private readonly model: any;
    constructor(private readonly doc: LoadedOut, private readonly root: string, private readonly ctx: WriteCtx, private readonly match: MatchMode | undefined) {
        this.model = doc.model;
    }

    apply(op: OutlinerOp, i: number): void {
        switch (op.op) {
            case 'view-mode': return this.viewMode(op, i);
            case 'task-mode': return this.taskMode(op, i);
            case 'hide-completed': return this.hideCompleted(op, i);
            case 'archive-completed': return this.archive(op, i);
            case 'pin-tag': return this.pinTag(op, i);
            case 'edit-pinned-tag': return this.editPinnedTag(op, i);
            case 'unpin-tag': return this.unpinTag(op, i);
            case 'move-pinned-tag': return this.movePinnedTag(op, i);
            case 'search-focus': return this.searchFocus(op, i);
            case 'mindmap-layout': return this.layout(op, i);
            case 'node-style': return this.nodeStyle(op, i);
            case 'add-group': return this.addGroup(op, i);
            case 'rename-group': return this.renameGroup(op, i);
            case 'remove-group': return this.removeGroup(op, i);
            case 'add-relation': return this.addRelation(op, i);
            case 'remove-relation': return this.removeRelation(op, i);
        }
        throw new ToolError('INVALID', `知らない op です: ${String(op.op)}`);
    }

    // ── 表示モード・タスク・検索 ──

    /** view-mode — 画面の表示モードの切り替え（Outliner → Database → Mindmap）。書くのは正典 normalizeViewMode の値だけ */
    private viewMode(op: OutlinerOp, i: number): void {
        if (VIEW_MODES.indexOf(op.mode) < 0) { throw new ToolError('INVALID', `mode は ${VIEW_MODES.join(' / ')} です: ${JSON.stringify(op.mode)}`); }
        const before = this.model.viewMode;
        this.model.viewMode = M.normalizeViewMode(op.mode);
        this.results.push({ op: 'view-mode', index: i, mode: this.model.viewMode, changed: before !== this.model.viewMode });
    }

    /**
     * task-mode — 画面のタスクモードのボタン（ON = 範囲のポップアップで決める: scope を省くと前の範囲 — ポップアップの既定と同じ。OFF = 範囲の
     * checkbox を外す — 完了の印も）。もう ON のときに違う範囲は INVALID（見直し 2 — 前は中で OFF → ON をまとめてしていて、OFF が今の範囲の
     * checkbox を外すので完了の印が黙って消えた: top → all で完了だったルートが未完了に・all → top で全部の完了が消えた）。範囲を変えるなら
     * 先に on:false（画面も ON のまま範囲は変えられない — OFF にしてから ON）
     */
    private taskMode(op: OutlinerOp, i: number): void {
        if (typeof op.on !== 'boolean') { throw new ToolError('INVALID', 'on（true = ON / false = OFF）が要ります'); }
        if (op.scope !== undefined && op.scope !== 'top' && op.scope !== 'all') { throw new ToolError('INVALID', `scope は "top"（ルートのノードだけ）か "all"（全部）です: ${JSON.stringify(op.scope)}`); }
        if (!op.on && op.scope !== undefined) { throw new ToolError('INVALID', 'scope は ON（on: true）のときだけです（OFF は覚えている範囲の checkbox を外す）'); }
        const res: Json = { op: 'task-mode', index: i };
        if (op.on) {
            const cur = this.model.taskScope === 'all' ? 'all' : 'top';
            const scope = op.scope ?? cur;
            if (this.model.taskMode && scope !== cur) {
                throw new ToolError('INVALID', `もうタスクモードです（範囲 ${cur}）。ON のまま範囲は変えません — ${scope} に変えるなら先に on:false で OFF にしてから on:true, scope:"${scope}"（OFF は今の範囲の checkbox を完了の印ごと外す — 画面でも同じ）`, { taskScope: cur, scope });
            }
            if (this.model.taskMode) {
                res.note = 'もうタスクモードです（同じ範囲）';
            } else {
                res.checkedNodeIds = this.model.enableTaskMode(scope);
            }
        } else if (!this.model.taskMode) {
            res.note = 'もうタスクモードではありません';
        } else {
            res.uncheckedNodeIds = this.model.disableTaskMode();
        }
        res.taskMode = !!this.model.taskMode;
        res.taskScope = this.model.taskScope;
        res.taskFilter = this.model.taskFilter;
        this.results.push(res);
    }

    /** hide-completed — 画面のフィルタのボタン（完了を隠す = taskFilter 'active'） */
    private hideCompleted(op: OutlinerOp, i: number): void {
        if (typeof op.on !== 'boolean') { throw new ToolError('INVALID', 'on（true = 完了を隠す / false = 全部出す）が要ります'); }
        const changed = this.model.setTaskFilter(op.on ? 'active' : 'all');
        this.results.push({ op: 'hide-completed', index: i, taskFilter: this.model.taskFilter, changed });
    }

    /**
     * archive-completed — 画面の「完了を Daily Notes へ」（運ぶノード = 祖先がどれも完了でない完了のノード・子孫ごと。dailynotes.out の今日の
     * 年 → 月 → 日 のノードの子へ・根に #TASK #DONE。無ければ dailynotes.out を作ってツリーの先頭に載せる）。完了のノードが無ければ何もしない
     */
    private archive(_op: OutlinerOp, i: number): void {
        const targets: string[] = this.model.collectArchiveTargets();
        if (!targets.length) {
            this.results.push({ op: 'archive-completed', index: i, archived: 0, note: '完了のタスクがありません（画面と同じく何もしません）' });
            return;
        }
        const fm = openFm(this.root);
        const daily = path.join(this.root, 'dailynotes.out');
        if (path.resolve(this.doc.absPath) === path.resolve(daily)) {
            throw new ToolError('INVALID', 'Daily Notes（dailynotes.out）そのものの完了タスクはアーカイブしません（運び先と同じ .out）');
        }
        const pagesDir = pagesDirOf(this.doc), filesDir = filesDirOf(this.doc);
        for (const d of [pagesDir, filesDir]) { assertInside(this.root, d, 'page / 添付の置き場（.out の pageDir / fileDir）'); }
        const subtrees = targets.map((id) => this.model.serializeSubtree(id));
        // 外すノードが持つ物（同じ置き場なら dailynotes.out がそのまま持つ — 孤児にならないので消えない）
        this.ctx.release(this.root, { outNodes: subtrees.flatMap((st: { nodes: Record<string, unknown> }) => Object.values(st.nodes).map((node) => ({ outPath: this.doc.absPath, node }))) });
        const archiveFilePath = fm.ensureDailyNotesFile();
        assertInside(this.root, archiveFilePath, 'Daily Notes（dailynotes.out）');
        const r = archiveTasksToDailyNotes(fm, { archiveFilePath, sourceFilePath: this.doc.absPath, srcPagesDir: pagesDir, srcFileDir: filesDir, subtrees });
        if (!r) { throw new ToolError('FAILED', 'Daily Notes の今日のノードを作れませんでした（何も変えていません）'); }
        for (const id of targets) { this.model.removeNode(id); }
        this.results.push({ op: 'archive-completed', index: i, archived: r.archivedCount, nodeIds: targets, dailyNotesPath: archiveFilePath, dayNodeId: r.dayNodeId });
    }

    /** search-focus — 画面の検索の Tree / Focus の切り替え（.out の searchFocusMode — 画面の保存と同じく true / false を書く） */
    private searchFocus(op: OutlinerOp, i: number): void {
        if (typeof op.on !== 'boolean') { throw new ToolError('INVALID', 'on（true = Focus — 当たったノードと子だけ / false = Tree — ルートまで）が要ります'); }
        const before = !!this.doc.original.searchFocusMode;
        this.doc.original.searchFocusMode = op.on;
        this.results.push({ op: 'search-focus', index: i, searchFocusMode: op.on, changed: before !== op.on });
    }

    // ── ピン留めのタグ（正典 OutlinerModel.PinnedTags — 画面のダイアログ・タグの右クリックと同じ） ──

    private pinned(): string[] {
        if (!Array.isArray(this.doc.original.pinnedTags)) { this.doc.original.pinnedTags = []; }
        return this.doc.original.pinnedTags as string[];
    }

    /** 画面の保存と同じく、空の並びは書かない */
    private settlePinned(): void {
        if (Array.isArray(this.doc.original.pinnedTags) && this.doc.original.pinnedTags.length === 0) { delete this.doc.original.pinnedTags; }
    }

    private tagText(v: unknown, what: string): string {
        if (typeof v !== 'string') { throw new ToolError('INVALID', `${what} は文字です`); }
        if (v.length > MAX_OUTLINER_TEXT) { throw new ToolError('INVALID', `${what} は ${MAX_OUTLINER_TEXT} 字までです（${v.length} 字）`, { max: MAX_OUTLINER_TEXT }); }
        return v;
    }

    /** tag（今のタグそのもの — # なしでも可）か index（0 = 先頭）→ 並びの位置 */
    private pinnedIndex(op: OutlinerOp): number {
        const list = this.pinned();
        if ((op.tag === undefined) === (op.index === undefined)) { throw new ToolError('INVALID', 'tag（今のタグ）か index（0 = 先頭）のどちらか 1 つで指してください'); }
        if (op.index !== undefined) {
            if (!Number.isInteger(op.index) || op.index < 0 || op.index >= list.length) {
                throw new ToolError('INVALID', `index は 0〜${list.length - 1} です（ピン留めのタグは ${list.length} 個）: ${JSON.stringify(op.index)}`);
            }
            return op.index;
        }
        const t = this.tagText(op.tag, 'tag').trim();
        let idx = list.indexOf(t);
        if (idx < 0) { idx = list.indexOf(M.PinnedTags.normalizeInput(t)); }
        if (idx < 0) { throw new ToolError('NOT_FOUND', `ピン留めのタグに「${t}」がありません（今: ${list.join(' ') || 'なし'}）`, { pinnedTags: list.slice() }); }
        return idx;
    }

    /**
     * pin-tag — ピン留めのタグを足す: # か @ で始まるタグはその形のまま（タグの右クリックの「Add to Pinned Tags」）、ほかは前後の空白を取って
     * # を付ける（ダイアログの Add）。もうあれば足さない
     */
    private pinTag(op: OutlinerOp, i: number): void {
        const raw = this.tagText(op.tag, 'tag');
        if (!M.PinnedTags.normalizeInput(raw)) { throw new ToolError('INVALID', 'tag が空です'); }
        const list = this.pinned();
        const added = /^[#@]\S/.test(raw) ? M.PinnedTags.addTag(list, raw) : M.PinnedTags.add(list, raw);
        if (added && list.length > MAX_PINNED_TAGS) { throw new ToolError('INVALID', `ピン留めのタグは ${MAX_PINNED_TAGS} 個までです`, { max: MAX_PINNED_TAGS }); }
        this.settlePinned();
        this.results.push({ op: 'pin-tag', index: i, tag: added ?? raw, added: !!added, pinnedTags: (this.doc.original.pinnedTags as string[] | undefined)?.slice() ?? [], ...(added ? {} : { note: 'もうピン留めしています' }) });
    }

    /** edit-pinned-tag — ダイアログの欄を書き換える（text: 前後の空白を取り # を付ける — 空 "" にすると外す。画面と同じく重なっても書く） */
    private editPinnedTag(op: OutlinerOp, i: number): void {
        const idx = this.pinnedIndex(op);
        const text = this.tagText(op.text, 'text');
        const before = this.pinned()[idx];
        const r = M.PinnedTags.edit(this.pinned(), idx, text);
        this.settlePinned();
        this.results.push({ op: 'edit-pinned-tag', index: i, before, ...(r && r.removed ? { removed: true } : { tag: r && r.tag }), pinnedTags: (this.doc.original.pinnedTags as string[] | undefined)?.slice() ?? [] });
    }

    /** unpin-tag — ダイアログの × */
    private unpinTag(op: OutlinerOp, i: number): void {
        const idx = this.pinnedIndex(op);
        const removed = M.PinnedTags.remove(this.pinned(), idx);
        this.settlePinned();
        this.results.push({ op: 'unpin-tag', index: i, removed, pinnedTags: (this.doc.original.pinnedTags as string[] | undefined)?.slice() ?? [] });
    }

    /** move-pinned-tag — ダイアログの D&D（to = 動かした後の位置 — 0 = 先頭） */
    private movePinnedTag(op: OutlinerOp, i: number): void {
        const idx = this.pinnedIndex(op);
        const list = this.pinned();
        if (!Number.isInteger(op.to) || op.to < 0 || op.to >= list.length) { throw new ToolError('INVALID', `to は 0〜${list.length - 1} です: ${JSON.stringify(op.to)}`); }
        // 正典は「落とした所」（その行の前 — 後ろへ動かすときは動かした後の位置 + 1）
        const moved = op.to === idx ? false : M.PinnedTags.move(list, idx, op.to > idx ? op.to + 1 : op.to);
        this.results.push({ op: 'move-pinned-tag', index: i, changed: !!moved, pinnedTags: list.slice() });
    }

    // ── マインドマップ（正典 mindmap-model.js — 画面のツールバー・右クリックのメニュー・Cmd+Shift+L と同じ） ──

    private settings(): Json { return this.model.mindmap; }

    /** mindmap-layout — ツールバーのレイアウト（radial / right / left / balanced） */
    private layout(op: OutlinerOp, i: number): void {
        if (MM.LAYOUTS.indexOf(op.layout) < 0) { throw new ToolError('INVALID', `layout は ${MM.LAYOUTS.join(' / ')} です: ${JSON.stringify(op.layout)}`); }
        const changed = MM.setLayout(this.settings(), op.layout);
        this.results.push({ op: 'mindmap-layout', index: i, layout: op.layout, changed });
    }

    /** ノードを id か本文で（fractal_modify の target と同じ — 既定は完全一致・曖昧なら AMBIGUOUS） */
    private nodeId(v: unknown, what: string): string {
        if (typeof v !== 'string' || !v) { throw new ToolError('INVALID', `${what} はノードの id か本文です`); }
        return resolveNodeRef(this.model, v, { match: this.match, what });
    }

    private nodeIds(list: unknown, what: string): string[] {
        if (!Array.isArray(list) || !list.length) { throw new ToolError('INVALID', `${what} にノード（id か本文）を 1 つ以上並べてください`); }
        const out: string[] = [];
        for (const v of list) { const id = this.nodeId(v, what); if (out.indexOf(id) < 0) { out.push(id); } }
        return out;
    }

    /**
     * node-style — 右クリックの色（fill: 7 色のどれか・null = 消す）と枠の形（shape: rounded / rectangle / capsule / none）。nodes のノード
     * 全部に（画面で複数を選んで右クリックしたのと同じ）。色と形を一緒に渡すと、色 → 形の順に 2 回の操作
     */
    private nodeStyle(op: OutlinerOp, i: number): void {
        const ids = this.nodeIds(op.nodes, 'nodes');
        if (op.fill === undefined && op.shape === undefined) { throw new ToolError('INVALID', 'node-style には fill（色）か shape（枠の形）が要ります'); }
        if (op.fill !== undefined && op.fill !== null && MM.NODE_FILLS.indexOf(String(op.fill).toLowerCase()) < 0) {
            throw new ToolError('INVALID', `fill は ${MM.NODE_FILLS.join(' ')} のどれか（画面の 7 色）か null（消す）です: ${JSON.stringify(op.fill)}`);
        }
        if (op.shape !== undefined && MM.NODE_SHAPES.indexOf(op.shape) < 0) { throw new ToolError('INVALID', `shape は ${MM.NODE_SHAPES.join(' / ')} です: ${JSON.stringify(op.shape)}`); }
        if (op.fill !== undefined) { MM.setNodeFill(this.model, ids, op.fill === null ? null : String(op.fill).toLowerCase()); }
        if (op.shape !== undefined) { MM.setNodeShape(this.model, ids, op.shape); }
        this.results.push({ op: 'node-style', index: i, nodes: ids, ...(op.fill !== undefined ? { fill: op.fill } : {}), ...(op.shape !== undefined ? { shape: op.shape } : {}) });
    }

    private label(v: unknown): string {
        if (v === undefined) { return ''; }
        if (typeof v !== 'string') { throw new ToolError('INVALID', 'label は文字です'); }
        if (v.length > MAX_OUTLINER_TEXT) { throw new ToolError('INVALID', `label は ${MAX_OUTLINER_TEXT} 字までです（${v.length} 字）`, { max: MAX_OUTLINER_TEXT }); }
        return v;
    }

    /** グループ・関係線の id（"$ref" — 前の op の ref も） */
    private itemId(v: unknown, kind: 'group' | 'relation'): string {
        if (typeof v !== 'string' || !v) { throw new ToolError('INVALID', `id は${kind === 'group' ? 'グループ' : '関係線'}の id か "$ref" です`); }
        let id = v;
        if (v.startsWith('$') && v.length > 1 && Object.prototype.hasOwnProperty.call(this.refs, v.slice(1))) {
            if (this.refKinds[v.slice(1)] !== kind) { throw new ToolError('INVALID', `「${v}」は ${this.refKinds[v.slice(1)]} の ref です`); }
            id = this.refs[v.slice(1)];
        }
        const list = (this.settings()[kind === 'group' ? 'groups' : 'relationships'] || []) as Array<{ id: string }>;
        if (!list.some((x) => x && x.id === id)) {
            throw new ToolError('NOT_FOUND', `${kind === 'group' ? 'グループ' : '関係線'}「${v}」がありません（fractal_get の .out の mindmap.${kind === 'group' ? 'groups' : 'relationships'} の id）`, { id: v });
        }
        return id;
    }

    private setRef(name: unknown, kind: 'group' | 'relation', id: string): void {
        if (typeof name !== 'string' || !name) { return; }
        this.refs[name] = id;
        this.refKinds[name] = kind;
    }

    /** add-group — 右クリックの Create Group（nodes のノードを囲む境界。label を付けると Rename Group… と同じ名前） */
    private addGroup(op: OutlinerOp, i: number): void {
        const ids = this.nodeIds(op.nodes, 'nodes');
        const label = this.label(op.label);
        const s = this.settings() as { groups?: unknown[] };
        const cap = Math.max(MAX_MINDMAP_GROUPS, (s.groups || []).length);
        const g = MM.createGroup(s, ids, '', null);
        if (label) { MM.updateGroup(s, g.id, { label }); }
        if ((s.groups || []).length > cap) { throw new ToolError('INVALID', `グループは ${cap} 個までです`, { max: cap }); }
        this.setRef(op.ref, 'group', g.id);
        this.results.push({ op: 'add-group', index: i, id: g.id, nodes: ids, label });
    }

    /** rename-group — グループの右クリックの Rename Group…（空 "" = 名前を消す — 枠は残る） */
    private renameGroup(op: OutlinerOp, i: number): void {
        const id = this.itemId(op.id, 'group');
        if (op.label === undefined) { throw new ToolError('INVALID', 'rename-group には label（新しい名前。空 "" で名前を消す）が要ります'); }
        const label = this.label(op.label);
        MM.updateGroup(this.settings(), id, { label });
        this.results.push({ op: 'rename-group', index: i, id, label });
    }

    /** remove-group — グループの右クリックの Delete Group（枠を消すだけ — ノードは消さない） */
    private removeGroup(op: OutlinerOp, i: number): void {
        const id = this.itemId(op.id, 'group');
        MM.removeGroup(this.settings(), id);
        this.results.push({ op: 'remove-group', index: i, id });
    }

    /** add-relation — 右クリックの「Link A → B」（from のノードから to のノードへの関係線） */
    private addRelation(op: OutlinerOp, i: number): void {
        const from = this.nodeId(op.from, 'from');
        const to = this.nodeId(op.to, 'to');
        if (from === to) { throw new ToolError('INVALID', '関係線の両端が同じノードです（画面も別のノードどうしだけ）'); }
        const s = this.settings() as { relationships?: unknown[] };
        const cap = Math.max(MAX_MINDMAP_RELATIONS, (s.relationships || []).length);
        const r = MM.createRelationship(s, from, to, '', null);
        if ((s.relationships || []).length > cap) { throw new ToolError('INVALID', `関係線は ${cap} 本までです`, { max: cap }); }
        this.setRef(op.ref, 'relation', r.id);
        this.results.push({ op: 'add-relation', index: i, id: r.id, from, to });
    }

    /** remove-relation — 関係線を消す（正典 removeRelationship — 画面ではノードを消したときに消える） */
    private removeRelation(op: OutlinerOp, i: number): void {
        const id = this.itemId(op.id, 'relation');
        MM.removeRelationship(this.settings(), id);
        this.results.push({ op: 'remove-relation', index: i, id });
    }
}
