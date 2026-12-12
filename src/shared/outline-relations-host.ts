/**
 * outline-relations-host — DB リンク（双方向）の webview の頼みに答える host 側の正典（spec 20261211-1033-db-relations-two-way）。
 * vscode 非依存。Notes（notes-message-handler — VS Code の Notes・デスクトップ版）と VS Code 単体の .out（outlinerProvider）が同じ関数を呼ぶ。
 *
 * webview → host（どれも requestId を返す）:
 *   outlinerDbRelations       { selfPath, known }                → この .out が片側のつながり（組は [a, b] の配列）。known = 覚えた stamp（同じなら unchanged）
 *   outlinerDbRelationEdit    { selfPath, ops }                  → 組の付け外し（セルの編集は outline.relations だけを書く — D1）
 *   outlinerDbRelationCreate  { selfPath, relId, columnId, reverseColumnId, targetUrl, name } → つながりを作り、相手の .out に逆向きの列（D3）
 *   outlinerDbRelationDelete  { selfPath, relId }                → つながりごと消し、相手の .out の列も消す（D4）
 *   outlinerDbRelationMigrate { selfPath, columns }              → 古い形の列（target・セルの id）を移す（D7 — 相手側の列は隠して足す）
 * host → webview: outlinerDbRelationsChanged（つながりが変わった — 頼み直す）/ outlinerDbRelationColumns（開いている .out の列を足す・消す）
 *
 * 相手の .out の列を書くとき: VS Code 単体のエディタで開いている（保存していない編集があるかもしれない — 外で書くとエディタが中身を
 * 入れ替えて編集が消える）なら、その webview に渡して画面の model に足させる（deliverColumnChange）。開いていなければ .out を
 * tmp + rename で書く（Notes の画面が開いている .out は、外からの変更として 3-way で取り込まれる）。
 * webview から来る path・リンクは信じない: 頼んだ .out は note の直下の .out だけ（selfOutIdOf）・相手は正典 resolveCanvasLinkTargetPath で
 * 同じ note の直下の .out に解けるものだけ（D2）・書けるのは頼んだ .out が片側のつながりだけ（applyOps の allowOut）。
 */
import * as fs from 'fs';
import * as path from 'path';
import { canonicalPath } from './linkedfd-boundary';
import { resolveCanvasLinkTargetPath } from './notes-canvas-host';
import { writeFileAtomicSync } from './atomic-write';
import {
    readRelations, commitRelations, outPathOf, readOutSummary, refreshMissingForNote, peekRelationsStamp, titleOfOut, ledgerItems,
    RelationsSnapshot, RelationsData,
} from './outline-relations';
// eslint-disable-next-line @typescript-eslint/no-var-requires
const Core = require('./outline-relations-core');
// eslint-disable-next-line @typescript-eslint/no-var-requires
const InAppLink = require('./inapp-link-utils');

/** 新しい列の幅（outliner.js の DEFAULT_OTHER_COL_WIDTH と同じ） */
export const RELATION_COLUMN_WIDTH = 200;
/** outline の列（.out に columns が無いときに先頭に足す — outliner.js の ensureColumnsForTable と同じ形） */
const OUTLINE_COLUMN = { id: 'col_outliner', type: 'outliner', name: 'Outline', width: 320 };
/** 1 回の頼みの組の付け外しの上限 */
const MAX_OPS = 20000;
/** 1 回に移す古い形の列の上限（1 つの表の列の数） */
const MAX_MIGRATE_COLUMNS = 64;
const MAX_NAME_CHARS = 200;

/** 同じファイルか（文字のまま → Windows は大文字小文字を区別しない → symlink を解いて — outliner-dblink-host の samePath と同じ） */
function samePath(a: string, b: string): boolean {
    const ra = path.resolve(a);
    const rb = path.resolve(b);
    if (ra === rb) { return true; }
    const key = (p: string) => (process.platform === 'win32' ? p.toLowerCase() : p);
    if (key(ra) === key(rb)) { return true; }
    try { return key(canonicalPath(ra)) === key(canonicalPath(rb)); } catch { return false; }
}

// ────────────────────────────────────────────
// 同じプロセスの画面への知らせ（Notes の panel・VS Code 単体のエディタ）
// ────────────────────────────────────────────

type ChangeListener = (noteFolder: string) => void;
const changeListeners = new Set<ChangeListener>();

/** note の outline.relations が変わった（このプロセスで書いた）ときに呼ばれる。ほかのプロセスの書き込みは各画面の watcher が拾う */
export function onRelationsChanged(listener: ChangeListener): { dispose(): void } {
    changeListeners.add(listener);
    return { dispose: () => { changeListeners.delete(listener); } };
}

export function emitRelationsChanged(noteFolder: string): void {
    const nf = path.resolve(noteFolder);
    for (const l of Array.from(changeListeners)) {
        try { l(nf); } catch (e) { console.error('[outline-relations] change listener failed:', e); }
    }
}

/** 列を渡せる画面（VS Code 単体の .out のエディタ — 保存していない編集を持つかもしれないので、外で .out を書かずに画面の model に足させる） */
export interface OutPeer {
    getOutPath(): string | null;
    post(msg: unknown): void;
}
const outPeers = new Set<OutPeer>();

export function registerOutPeer(peer: OutPeer): { dispose(): void } {
    outPeers.add(peer);
    return { dispose: () => { outPeers.delete(peer); } };
}

/** 消す列: その id の DB リンク列で、つながり（と side）が合うものだけ（同じ id のほかの種類の列・別のつながりの列は消さない） */
export interface ColumnRemoval { id: string; relation: string; side?: 'a' | 'b' }
export interface ColumnChange { add?: Array<Record<string, unknown>>; remove?: ColumnRemoval[] }

/** その列が消してよい列か（type が dblink・relation と side が合う — webview の dbRelRemoveColumns と同じ決まり） */
function matchesRemoval(c: Record<string, any> | null | undefined, r: ColumnRemoval): boolean {
    return !!c && c.id === r.id && c.type === 'dblink' && c.relation === r.relation && (!r.side || c.side === r.side);
}

/** outPath を開いている画面に列の変更を渡す（outlinerDbRelationColumns）。渡せたら true（.out は書かない） */
export function deliverColumnChange(outPath: string, change: ColumnChange): boolean {
    let sent = false;
    for (const p of Array.from(outPeers)) {
        let cur: string | null = null;
        try { cur = p.getOutPath(); } catch { cur = null; }
        if (!cur || !samePath(cur, outPath)) { continue; }
        try {
            p.post({ type: 'outlinerDbRelationColumns', outPath: cur, add: change.add || [], remove: change.remove || [] });
            sent = true;
        } catch { /* 閉じた画面 */ }
    }
    return sent;
}

export type Deliver = (outPath: string, change: ColumnChange) => boolean;

// ────────────────────────────────────────────
// 見つからない組の印（.out が変わったとき・開いたとき — 少し待ってまとめて）
// ────────────────────────────────────────────

const missingTimers = new Map<string, ReturnType<typeof setTimeout>>();
/** 何度呼んでも delayMs に 1 回（note ごと）。印が変われば知らせる */
export function scheduleMissingRefresh(noteFolder: string, delayMs = 1500): void {
    const nf = path.resolve(noteFolder);
    const prev = missingTimers.get(nf);
    if (prev) { clearTimeout(prev); }
    missingTimers.set(nf, setTimeout(() => {
        missingTimers.delete(nf);
        try {
            const r = refreshMissingForNote(nf);
            if (r.ok && r.changed) { emitRelationsChanged(nf); }
        } catch (e) {
            console.error('[outline-relations] refreshing missing pairs failed:', e);
        }
    }, delayMs));
}

// ────────────────────────────────────────────
// 頼みの文脈
// ────────────────────────────────────────────

export interface RelationsHostCtx {
    /** 頼んだ .out が直下にある note（無い = note の外の .out — つながりは使えない） */
    noteFolder: string | null;
    /** 頼んだ .out（Notes = 開いている .out・VS Code 単体 = document。webview の言う path は確かめてから） */
    selfPath: string;
    /** In-App リンクを解く note（登録した全一覧の和集合 — 開くときと同じ） */
    folders: string[];
}

/** 頼んだ .out の id（note の直下の .out のときだけ。ほかは null — つながりは使えない） */
export function selfOutIdOf(ctx: RelationsHostCtx): string | null {
    if (!ctx.noteFolder || !ctx.selfPath || !/\.out$/i.test(ctx.selfPath)) { return null; }
    if (!samePath(path.dirname(ctx.selfPath), ctx.noteFolder)) { return null; }
    const id = path.basename(ctx.selfPath).replace(/\.out$/i, '');
    return Core.isSafeId(id) ? id : null;
}

export interface RelationSideView {
    outId: string;
    columnId: string;
    /** その .out の In-App リンク（webview が相手のノードの一覧を引く鍵 — outliner-dblink-host の resolveDbLinkTargets） */
    url: string;
    /** その .out の絶対パス（Cmd+クリックの新しいタブ・知らせ） */
    path: string;
    /** その .out の列の名前（逆向きの列を足し直すときの名前 — D3） */
    name?: string;
    /** その .out の名前（台帳の題 → .out の title → id — D4 のダイアログの相手の名前・足し直す列の名前） */
    title: string;
    /** その .out がある（無い = 別の note へ移した・ゴミ箱へ移した・まだ同期されていない — 組は見つからない。webview は「相手が無い」列にする） */
    exists: boolean;
}
export interface RelationView { a: RelationSideView; b: RelationSideView; pairs: Array<[string, string]> }
export interface RelationsReply {
    /** ok = 読めた / broken = 中間のファイルが壊れて読めない（DB リンクの列は「読めません」— 書かない）/ unavailable = note の外の .out */
    status: 'ok' | 'broken' | 'unavailable';
    stamp?: string;
    unchanged?: true;
    outId?: string;
    relations?: Record<string, RelationView>;
    error?: string;
}

function sideView(noteFolder: string, s: { outId: string; columnId: string }, ledger: Record<string, any> | null): RelationSideView {
    const p = outPathOf(noteFolder, s.outId) || '';
    const sum = p ? readOutSummary(p) : undefined;
    const col = sum ? sum.columns.find((c) => c && c.id === s.columnId) : undefined;
    return {
        outId: s.outId, columnId: s.columnId,
        url: InAppLink.buildOutLink(path.basename(path.resolve(noteFolder)), s.outId),
        path: p,
        ...(col && typeof col.name === 'string' ? { name: col.name } : {}),
        title: titleOfOut(noteFolder, s.outId, sum, ledger),
        exists: sum !== null,
    };
}

/** snap の中で outId が片側のつながりを webview へ送る形に（台帳は 1 回だけ読む） */
function replyFromSnapshot(noteFolder: string, outId: string, snap: RelationsSnapshot, known?: unknown): RelationsReply {
    if (snap.status === 'broken') { return { status: 'broken', stamp: snap.stamp, outId, error: snap.error }; }
    if (typeof known === 'string' && known === snap.stamp) { return { status: 'ok', stamp: snap.stamp, outId, unchanged: true }; }
    const relations: Record<string, RelationView> = {};
    const ids = Core.relationsTouching(snap.data, outId) as string[];
    const ledger = ids.length ? ledgerItems(noteFolder) : null;
    for (const id of ids) {
        const r = snap.data.relations[id];
        relations[id] = { a: sideView(noteFolder, r.a, ledger), b: sideView(noteFolder, r.b, ledger), pairs: r.pairs.map((p) => [p.a, p.b] as [string, string]) };
    }
    return { status: 'ok', stamp: snap.stamp, outId, relations };
}

/**
 * outlinerDbRelations: この .out が片側のつながり。known（webview が「読めた」ときに覚えた stamp）が今の中身の印と同じなら、parse せずに
 * unchanged（付け外しのたびに来る知らせ → 頼み直しで、組の多い中身を読み直さない）
 */
export function relationsReply(ctx: RelationsHostCtx, known?: unknown): RelationsReply {
    const outId = selfOutIdOf(ctx);
    if (!outId || !ctx.noteFolder) { return { status: 'unavailable' }; }
    if (typeof known === 'string' && known && !known.startsWith('broken:') && peekRelationsStamp(ctx.noteFolder) === known) {
        return { status: 'ok', stamp: known, outId, unchanged: true };
    }
    return replyFromSnapshot(ctx.noteFolder, outId, readRelations(ctx.noteFolder), known);
}

// ────────────────────────────────────────────
// 組の付け外し
// ────────────────────────────────────────────

interface Op { op: 'add' | 'remove'; rel: string; a: string; b: string }

function sanitizeOps(raw: unknown): Op[] {
    const out: Op[] = [];
    if (!Array.isArray(raw)) { return out; }
    for (const o of raw.slice(0, MAX_OPS)) {
        if (!o || typeof o !== 'object') { continue; }
        const x = o as Record<string, unknown>;
        if ((x.op !== 'add' && x.op !== 'remove') || typeof x.rel !== 'string' || !Core.isSafeId(x.a) || !Core.isSafeId(x.b)) { continue; }
        out.push({ op: x.op, rel: x.rel, a: String(x.a), b: String(x.b) });
    }
    return out;
}

export interface EditReply extends RelationsReply {
    ok: boolean;
    rejected?: number;
    /**
     * 差分だけの返事（relations を送らない）: 書いた中身 = 読んだ中身（baseStamp）+ この付け外しだけ（ほかの書き込みを重ねていない）。
     * webview は覚えた stamp が baseStamp と同じなら、送った付け外しを自分の答えに同じ正典（applyOps）で重ねて stamp を進める。違えば頼み直す
     */
    delta?: true;
    baseStamp?: string;
}

/**
 * outlinerDbRelationEdit: 組の付け外し（頼んだ .out が片側のつながりだけ）。書けなければ ok: false（壊れた中間のファイルは書かない）。
 * 書けたときの返事は差分だけ（delta — 1 回の付け外しで、この .out が片側の組を全部送らない）。ほかの書き込みを重ねた（merged）ときは全部
 */
export function editRelationsReply(ctx: RelationsHostCtx, rawOps: unknown): EditReply {
    const outId = selfOutIdOf(ctx);
    if (!outId || !ctx.noteFolder) { return { ok: false, status: 'unavailable', error: 'unavailable' }; }
    const nf = ctx.noteFolder;
    const ops = sanitizeOps(rawOps);
    let rejected = 0;
    const r = commitRelations(nf, (d: RelationsData) => {
        const res = Core.applyOps(d, ops, { allowOut: outId });
        rejected = res.rejected.length;
        return res.changed > 0;
    });
    if (!r.ok) {
        return { ok: false, ...replyFromSnapshot(nf, outId, r.snapshot), error: r.reason || 'io' };
    }
    if (r.changed) { emitRelationsChanged(nf); }
    if (!r.merged && r.baseStamp && r.snapshot.status === 'ok') {
        return { ok: true, status: 'ok', outId, stamp: r.snapshot.stamp, baseStamp: r.baseStamp, delta: true, ...(rejected ? { rejected } : {}) };
    }
    return { ok: true, ...(rejected ? { rejected } : {}), ...replyFromSnapshot(nf, outId, r.snapshot) };
}

// ────────────────────────────────────────────
// 相手の .out の列
// ────────────────────────────────────────────

/** .out の columns を change(columns) で変えて書く（読んだときから書く直前までに変わっていたら読み直す — 楽観ロック。書くのは正典
 *  writeFileAtomicSync — tmp + fsync + rename・symlink はリンク先へそのまま）。'written' / 'same' / 'failed' */
function rewriteOutColumns(outPath: string, change: (columns: Array<Record<string, any>>) => boolean): 'written' | 'same' | 'failed' {
    for (let attempt = 0; attempt < 4; attempt++) {
        let text: string;
        try { text = fs.readFileSync(outPath, 'utf8'); } catch { return 'failed'; }
        let data: any;
        try { data = JSON.parse(text); } catch { return 'failed'; }
        if (!data || typeof data !== 'object' || Array.isArray(data)) { return 'failed'; }
        const cols: Array<Record<string, any>> = Array.isArray(data.columns) ? data.columns.slice() : [];
        if (!change(cols)) { return 'same'; }
        data.columns = cols;
        const out = JSON.stringify(data, null, 2);
        let now: string;
        try { now = fs.readFileSync(outPath, 'utf8'); } catch { return 'failed'; }
        if (now !== text) { continue; }
        try { writeFileAtomicSync(outPath, out, { fsync: true }); } catch { return 'failed'; }
        return 'written';
    }
    return 'failed';
}

/** 相手の .out に列を足す（開いている VS Code 単体のエディタがあればそこへ渡す）。'delivered' / 'written' / 'exists' / 'failed' */
export function addColumnToOut(outPath: string, col: Record<string, unknown>, deliver?: Deliver): 'delivered' | 'written' | 'exists' | 'failed' {
    if (deliver && deliver(outPath, { add: [col] })) { return 'delivered'; }
    const r = rewriteOutColumns(outPath, (cols) => {
        if (cols.some((c) => c && c.id === col.id)) { return false; }
        if (!cols.some((c) => c && c.type === 'outliner')) { cols.unshift({ ...OUTLINE_COLUMN }); }
        cols.push(JSON.parse(JSON.stringify(col)));
        return true;
    });
    return r === 'same' ? 'exists' : r;
}

/**
 * 相手の .out から列を消す（開いている VS Code 単体のエディタがあればそこへ渡す）。消すのは removal の id の DB リンク列で、つながり
 * （と side）が合うものだけ（同じ id のほかの種類の列 — 前の版で種類を替えて値を入れた列等 — は残す）。'delivered' / 'written' / 'absent' / 'failed'
 */
export function removeColumnFromOut(outPath: string, removal: ColumnRemoval, deliver?: Deliver): 'delivered' | 'written' | 'absent' | 'failed' {
    if (deliver && deliver(outPath, { remove: [removal] })) { return 'delivered'; }
    const r = rewriteOutColumns(outPath, (cols) => {
        const i = cols.findIndex((c) => matchesRemoval(c, removal));
        if (i < 0) { return false; }
        cols.splice(i, 1);
        return true;
    });
    return r === 'same' ? 'absent' : r;
}

/** 相手（In-App リンク）を同じ note の直下の .out に解く（D2 — 正典 resolveCanvasLinkTargetPath）。違えば理由 */
function resolveTargetOut(ctx: RelationsHostCtx, url: unknown): { path: string; outId: string } | { error: string } {
    let t: { filePath: string; kind: string } | null = null;
    try { t = resolveCanvasLinkTargetPath(ctx.folders, String(url || '')); } catch { t = null; }
    if (!t || t.kind !== 'out') { return { error: 'target-not-found' }; }
    if (!ctx.noteFolder || !samePath(path.dirname(t.filePath), ctx.noteFolder)) { return { error: 'target-not-in-note' }; }
    const outId = path.basename(t.filePath).replace(/\.out$/i, '');
    if (!Core.isSafeId(outId)) { return { error: 'target-not-found' }; }
    if (!readOutSummary(t.filePath)) { return { error: 'target-unreadable' }; }
    return { path: t.filePath, outId };
}

// ────────────────────────────────────────────
// 列を作る・消す
// ────────────────────────────────────────────

export interface CreateReply extends RelationsReply {
    ok: boolean;
    relId?: string;
    /** 自分自身とつないだ（webview が同じ .out に行きと帰りの 2 列を足す — D3） */
    self?: boolean;
}

/**
 * outlinerDbRelationCreate（D3）: A（頼んだ .out）の列から B（同じ note の .out — D2）へのつながりを作る。B が A と違えば B に逆向きの列
 * （名前 = A の列の名前・最初から表示）を先に足し、それからつながりを書く（逆の順だと、ほかの画面が列の無いつながりを見る）。
 * つながりを書けなければ足した列を消す。A の列（自分自身なら A の 2 本）は webview が画面の model に足す
 */
export function createRelationReply(ctx: RelationsHostCtx, msg: Record<string, unknown>, deliver?: Deliver): CreateReply {
    const outId = selfOutIdOf(ctx);
    if (!outId || !ctx.noteFolder) { return { ok: false, status: 'unavailable', error: 'not-in-note' }; }
    const nf = ctx.noteFolder;
    const relId = msg.relId, columnId = msg.columnId, reverseId = msg.reverseColumnId;
    const name = typeof msg.name === 'string' ? msg.name.trim().slice(0, MAX_NAME_CHARS) : '';
    if (!Core.isSafeId(relId) || !Core.isSafeId(columnId) || !Core.isSafeId(reverseId) || columnId === reverseId || !name) {
        return { ok: false, status: 'ok', error: 'invalid' };
    }
    const target = resolveTargetOut(ctx, msg.targetUrl);
    if ('error' in target) { return { ok: false, status: 'ok', error: target.error }; }
    const pre = readRelations(nf);
    if (pre.status === 'broken') { return { ok: false, ...replyFromSnapshot(nf, outId, pre), error: 'broken' }; }
    if (Object.prototype.hasOwnProperty.call(pre.data.relations, String(relId))) { return { ok: false, ...replyFromSnapshot(nf, outId, pre), error: 'exists' }; }
    const self = target.outId === outId;
    let wrote: 'delivered' | 'written' | 'exists' | 'failed' | null = null;
    if (!self) {
        const col = { id: reverseId, type: 'dblink', name, width: RELATION_COLUMN_WIDTH, relation: relId, side: 'b' };
        wrote = addColumnToOut(target.path, col, deliver);
        if (wrote === 'failed') { return { ok: false, ...replyFromSnapshot(nf, outId, pre), error: 'target-unwritable' }; }
    }
    const r = commitRelations(nf, (d: RelationsData) =>
        Core.createRelation(d, relId, { outId, columnId }, { outId: target.outId, columnId: reverseId }) === 'created');
    if (!r.ok || !r.changed) {
        if (wrote === 'delivered' || wrote === 'written') { removeColumnFromOut(target.path, { id: String(reverseId), relation: String(relId), side: 'b' }, deliver); }
        return { ok: false, ...replyFromSnapshot(nf, outId, r.snapshot), error: r.ok ? 'exists' : (r.reason || 'io') };
    }
    emitRelationsChanged(nf);
    return { ok: true, relId: String(relId), self, ...replyFromSnapshot(nf, outId, r.snapshot) };
}

export interface DeleteReply extends RelationsReply {
    ok: boolean;
    relId?: string;
    /** 頼んだ .out から消す列（自分自身とのつながりなら 2 本）— webview が画面の model から消す */
    removedColumnIds?: string[];
}

/** outlinerDbRelationDelete（D4）: つながりごと消す（組の全部・相手の .out の列も）。頼んだ .out が片側のつながりだけ */
export function deleteRelationReply(ctx: RelationsHostCtx, relIdRaw: unknown, deliver?: Deliver): DeleteReply {
    const outId = selfOutIdOf(ctx);
    if (!outId || !ctx.noteFolder) { return { ok: false, status: 'unavailable', error: 'not-in-note' }; }
    const nf = ctx.noteFolder;
    const relId = String(relIdRaw || '');
    const pre = readRelations(nf);
    if (pre.status === 'broken') { return { ok: false, ...replyFromSnapshot(nf, outId, pre), error: 'broken' }; }
    const rel = Object.prototype.hasOwnProperty.call(pre.data.relations, relId) ? pre.data.relations[relId] : null;
    if (!rel) { return { ok: true, relId, removedColumnIds: [], ...replyFromSnapshot(nf, outId, pre) }; }
    if (rel.a.outId !== outId && rel.b.outId !== outId) { return { ok: false, ...replyFromSnapshot(nf, outId, pre), error: 'not-a-side' }; }
    const r = commitRelations(nf, (d: RelationsData) => Core.deleteRelation(d, relId));
    if (!r.ok) { return { ok: false, ...replyFromSnapshot(nf, outId, r.snapshot), error: r.reason || 'io' }; }
    const removed: string[] = [];
    for (const side of ['a', 'b'] as const) {
        const s = rel[side];
        if (s.outId === outId) { removed.push(s.columnId); continue; }
        const p = outPathOf(nf, s.outId);
        // 相手の .out の列: そのつながりのその側の DB リンク列だけ（同じ id のほかの列は残す）
        if (p) { removeColumnFromOut(p, { id: s.columnId, relation: relId, side }, deliver); }
    }
    emitRelationsChanged(nf);
    return { ok: true, relId, removedColumnIds: removed, ...replyFromSnapshot(nf, outId, r.snapshot) };
}

// ────────────────────────────────────────────
// D7: 古い形の列を移す
// ────────────────────────────────────────────

export interface MigrateResult {
    /** 古い形の列の id（移したあとも同じ id — side 'a' の列になる） */
    id: string;
    relId?: string;
    /** 自分自身が相手の列: webview が足す逆向きの列（隠す — D7） */
    reverseColumn?: Record<string, unknown>;
    /** 移さなかった理由（target-not-in-note・target-not-found・target-unreadable・target-unwritable・conflict）— 列は古い形のまま残す */
    skipped?: string;
}
export interface MigrateReply extends RelationsReply { ok: boolean; results: MigrateResult[] }

/**
 * outlinerDbRelationMigrate（D7）: rc.14〜17 の一方向の DB リンク列（target とセルの id）を、つながり（組は中間のファイルへ）と逆向きの
 * 列（相手の .out に隠して足す）にする。つながりと逆向きの列の id は .out の id と列の id で決める（2 つの画面・2 台で同時に移しても 1 つ）。
 * 相手が同じ note の .out でない・読めない列は移さない（古い形のまま — 開き直したときにまた試す）。A の .out の列とセルは webview が
 * 画面の model で直す（その webview の保存の道で書く）
 */
export function migrateLegacyColumnsReply(ctx: RelationsHostCtx, rawColumns: unknown, deliver?: Deliver): MigrateReply {
    const outId = selfOutIdOf(ctx);
    const cols = Array.isArray(rawColumns) ? rawColumns.slice(0, MAX_MIGRATE_COLUMNS) : [];
    if (!outId || !ctx.noteFolder) {
        return { ok: false, status: 'unavailable', error: 'not-in-note', results: cols.filter((c: any) => c && Core.isSafeId(c.id)).map((c: any) => ({ id: String(c.id), skipped: 'target-not-in-note' })) };
    }
    const nf = ctx.noteFolder;
    const pre = readRelations(nf);
    if (pre.status === 'broken') { return { ok: false, ...replyFromSnapshot(nf, outId, pre), error: 'broken', results: [] }; }
    interface Plan { id: string; relId: string; revId: string; targetOutId: string; targetPath: string; self: boolean; pairs: Array<{ a: string; b: string }>; reverse: Record<string, unknown>; wrote: string | null }
    const plans: Plan[] = [];
    const results: MigrateResult[] = [];
    for (const raw of cols) {
        if (!raw || typeof raw !== 'object' || !Core.isSafeId((raw as any).id)) { continue; }
        const c = raw as Record<string, any>;
        const id = String(c.id);
        const target = resolveTargetOut(ctx, c.target);
        if ('error' in target) { results.push({ id, skipped: target.error }); continue; }
        const name = (typeof c.name === 'string' && c.name.trim()) ? c.name.trim().slice(0, MAX_NAME_CHARS) : id;
        const relId = Core.legacyRelationIdOf(outId, id) as string;
        const revId = Core.legacyReverseColumnIdOf(outId, id) as string;
        // セル（node の id → 相手の node の id の並び）→ 組（正典 legacyPairsOf と同じ形の入力に）
        const nodes: Record<string, unknown> = {};
        const cells = c.cells && typeof c.cells === 'object' ? c.cells : {};
        for (const nid of Object.keys(cells)) { nodes[nid] = { columnValues: { [id]: cells[nid] } }; }
        const pairs = Core.legacyPairsOf({ nodes }, id) as Array<{ a: string; b: string }>;
        const self = target.outId === outId;
        const reverse = { id: revId, type: 'dblink', name, width: RELATION_COLUMN_WIDTH, relation: relId, side: 'b', hidden: true };
        let wrote: string | null = null;
        if (!self) {
            wrote = addColumnToOut(target.path, reverse, deliver);
            if (wrote === 'failed') { results.push({ id, skipped: 'target-unwritable' }); continue; }
        }
        plans.push({ id, relId, revId, targetOutId: target.outId, targetPath: target.path, self, pairs, reverse, wrote });
    }
    const conflicts = new Set<string>();
    const r = commitRelations(nf, (d: RelationsData) => {
        conflicts.clear();
        const before = JSON.stringify(d.relations);
        for (const p of plans) {
            const res = Core.createRelation(d, p.relId, { outId, columnId: p.id }, { outId: p.targetOutId, columnId: p.revId }, p.pairs);
            if (res === 'conflict') { conflicts.add(p.id); }
        }
        return JSON.stringify(d.relations) !== before;
    });
    if (!r.ok) {
        for (const p of plans) {
            if (p.wrote === 'delivered' || p.wrote === 'written') { removeColumnFromOut(p.targetPath, { id: p.revId, relation: p.relId, side: 'b' }, deliver); }
        }
        return { ok: false, ...replyFromSnapshot(nf, outId, r.snapshot), error: r.reason || 'io', results: results.concat(plans.map((p) => ({ id: p.id, skipped: r.reason || 'io' }))) };
    }
    for (const p of plans) {
        if (conflicts.has(p.id)) {
            if (p.wrote === 'delivered' || p.wrote === 'written') { removeColumnFromOut(p.targetPath, { id: p.revId, relation: p.relId, side: 'b' }, deliver); }
            results.push({ id: p.id, skipped: 'conflict' });
            continue;
        }
        // 前に移したつながり（'exists' — 正典 createRelation は組を足さない）も列の形は直させる（保存されなかった古い形の .out を開き直した等）
        results.push({ id: p.id, relId: p.relId, ...(p.self ? { reverseColumn: p.reverse } : {}) });
    }
    if (r.changed) { emitRelationsChanged(nf); }
    return { ok: true, results, ...replyFromSnapshot(nf, outId, r.snapshot) };
}

// ────────────────────────────────────────────
// 頼みの入口（Notes・VS Code 単体が同じ関数で答える — 同型の経路を 1 つに）
// ────────────────────────────────────────────

export const RELATION_MESSAGE_TYPES = [
    'outlinerDbRelations', 'outlinerDbRelationEdit', 'outlinerDbRelationCreate', 'outlinerDbRelationDelete', 'outlinerDbRelationMigrate',
] as const;

export function isRelationMessage(type: unknown): boolean {
    return typeof type === 'string' && (RELATION_MESSAGE_TYPES as readonly string[]).includes(type);
}

/** 書けなかった理由を人に知らせるか（中間のファイルが壊れた・書けない・書き込みが続いた・大きすぎる — 画面の操作は元に戻る） */
export function relationFailureNeedsNotice(error: unknown): boolean {
    return error === 'broken' || error === 'io' || error === 'conflict' || error === 'invalid' || error === 'too-large';
}

/**
 * webview の頼み（RELATION_MESSAGE_TYPES）に答える。返事は `<type>Result`（requestId と selfPath を付ける — webview は今のファイルの
 * 返事だけを受ける）。deliver = 開いている VS Code 単体のエディタへ列を渡す口（deliverColumnChange）。
 * つながりを初めて読んだ（known が無い = 開いた）ときは、見つからない組の印をあとで確かめる（scheduleMissingRefresh — D5）
 */
export function handleRelationsMessage(message: Record<string, any>, ctx: RelationsHostCtx, deliver?: Deliver): Record<string, unknown> {
    const base = { type: `${String(message.type)}Result`, requestId: message.requestId ?? null, selfPath: ctx.selfPath };
    try {
        switch (message.type) {
            case 'outlinerDbRelations': {
                const r = relationsReply(ctx, message.known);
                if (ctx.noteFolder && (message.known === undefined || message.known === null) && r.status === 'ok') {
                    scheduleMissingRefresh(ctx.noteFolder);
                }
                return { ...base, ...r };
            }
            case 'outlinerDbRelationEdit':
                return { ...base, ...editRelationsReply(ctx, message.ops) };
            case 'outlinerDbRelationCreate':
                return { ...base, ...createRelationReply(ctx, message, deliver) };
            case 'outlinerDbRelationDelete':
                return { ...base, ...deleteRelationReply(ctx, message.relId, deliver) };
            case 'outlinerDbRelationMigrate':
                return { ...base, ...migrateLegacyColumnsReply(ctx, message.columns, deliver) };
            default:
                return { ...base, ok: false, status: 'unavailable', error: 'unknown' };
        }
    } catch (e) {
        console.error(`[outline-relations] ${String(message.type)} failed:`, e);
        return { ...base, ok: false, status: 'ok', error: 'io' };
    }
}

/** D8 の Cmd+クリック: node の In-App リンクを同じ note の直下の .out とノードに解く（新しいタブで開いて飛ぶ）。違えば null */
export function resolveNodeLinkInNote(folders: string[], noteFolder: string | null, href: unknown): { outPath: string; outId: string; nodeId: string } | null {
    let p: any = null;
    try { p = InAppLink.parseFractalLink(String(href || '')); } catch { p = null; }
    if (!p || !p.outFileId || !p.nodeId || p.pageId || !Core.isSafeId(p.nodeId)) { return null; }
    const outUrl = InAppLink.buildOutLink(p.noteFolderName, p.outFileId);
    let t: { filePath: string; kind: string } | null = null;
    try { t = resolveCanvasLinkTargetPath(folders, outUrl); } catch { t = null; }
    if (!t || t.kind !== 'out') { return null; }
    if (noteFolder && !samePath(path.dirname(t.filePath), noteFolder)) { return null; }
    return { outPath: t.filePath, outId: String(p.outFileId), nodeId: String(p.nodeId) };
}
