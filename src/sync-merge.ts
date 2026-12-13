/**
 * sync-merge.ts — 同期（S3・Google Drive）で両方が変えたファイルを、同期の基準・手元・相手の 3 つで混ぜる
 *
 * spec 20261207-1238-s3-sync-merge D2 / ADR-0017。vscode 非依存。spec 20261214-0000-gdrive-sync D5 / ADR-0020: S3 と Drive で共通（前は
 * s3-sync-merge.ts — s3-sync-merge.ts は同じものを出す入口として残る）。下の「S3」は相手（S3・Drive）の側のこと。
 *   - md: src/shared/external-merge.js の mergeText（行の diff3。同じ所の衝突は手元の行のあとに S3 の行 — 両方残す）
 *   - .out: mergeOutJson（同じノードの本文の衝突は S3 の内容を直後の兄弟ノードに残す）
 *   - outline.note: mergeNoteStructure（同じ値の衝突は手元。ただしページ・note の題（title・noteTitle）の衝突は「手元 / S3」とつないで両方残す）
 *   - outline.relations（DB リンクのつながり — spec 20261211-1033-db-relations-two-way D8）: mergeRelationsData（つながりは id ごと、組は
 *     (a, b) の集まり — 両方でつないだ組は両方残る。片方がつながりを消した（列を消した）なら消す）。形を確かめるのは正典 outline-relations-core
 *   - .canvas: item・線・レイヤーの id ごと（mergeCanvasText。読み書きは canvas-model の正典 — parseCanvas / fromObject / serializeCanvas。
 *     id の無い canvas はファイル名を id にする — エディタと同じ）。同じ item の文字・名前・リンクの先・画像（text・sections・label・link・
 *     name・src）の衝突は S3 の item を少しずらした写し（id = 元の id + '-ext' + 中身の hash）に残し、同じ線のラベルの衝突は 2 つを
 *     改行で、canvas の題の衝突は「手元 / S3」でつなぐ。位置・色などの衝突は手元。片方が消し、もう片方が変えた item・線は残す。
 *     同じ id の item の種類が違う（片方がアイコンをフレームにした）ときは欄ごとに混ぜず、種類を変えた側を丸ごと取り、もう片方が変えて
 *     いればそれを写しに残す（spec 20261211-1911-canvas-frame-style-icon-frame）。
 *     線の両端（from / fromAnchor / fromPoint / fromOn と to の側の 8 欄）は 1 つのまとまりとして混ぜ、線に付いた端の点と割合（相手の線から
 *     求め直すだけの値）は変えたことに数えない（spec 20261211-1333-canvas-line-to-line — sameEdgeEnds）。曲がり点（points）は変えた側の点を
 *     その側の両端と一緒に渡し、正典が混ぜた両端に合わせて直す。両端の動きに付いていっただけの点は変えたことに数えない（spec
 *     20261211-1925-canvas-line-bend-points — sameEdge）
 * 手元 = ours（外からの変更の 3-way の UI の側）、S3 = theirs。基準の中身が無い（両方で新しく作った・ゴミ箱から戻した・写しが壊れた）
 * ときは、両方が同じ所だけを基準にする（agreement — 違う所は両方が変えたとみなし、衝突は両方残す。空の基準で混ぜると、両方にある同じ
 * id の S3 の側の変更が黙って消える）。
 * 混ぜられない（UTF-8 でない・読めない JSON・この版より新しい canvas・大きすぎる）ときは null — 呼ぶ側が「競合」の写しで両方残す。
 */
import * as path from 'path';
import { serializeRelations, RelationsData } from './shared/outline-relations';

// eslint-disable-next-line @typescript-eslint/no-var-requires
const externalMerge = require('./shared/external-merge');
// eslint-disable-next-line @typescript-eslint/no-var-requires
const canvasModel = require('./shared/canvas-model');

// eslint-disable-next-line @typescript-eslint/no-var-requires
const relationsCore = require('./shared/outline-relations-core');

export type MergeKind = 'md' | 'out' | 'note' | 'relations' | 'canvas' | 'binary';

/**
 * これより大きいファイルは混ぜない（中身を 3 つメモリに読む・行の LCS — 競合の写しで両方残す）。outline.relations は Fractal がこれより
 * 大きく書かない（outline-relations の RELATIONS_MAX_WRITE_BYTES と同じ — 同時の変更が混ぜられずに読まれない写しにならない）
 */
export const MAX_MERGE_BYTES = 16 * 1024 * 1024;

/** ファイルの種類（混ぜ方）。基準に中身の写しを持つのは binary 以外 */
export function mergeKindOf(relPath: string): MergeKind {
    const base = path.posix.basename(relPath.replace(/\\/g, '/'));
    const lower = base.toLowerCase();
    if (base === 'outline.note') { return 'note'; }
    if (base === 'outline.relations') { return 'relations'; }
    if (lower.endsWith('.md')) { return 'md'; }
    if (lower.endsWith('.out')) { return 'out'; }
    if (lower.endsWith('.canvas')) { return 'canvas'; }
    return 'binary';
}

export interface MergedContent {
    content: Buffer;
    /** 同じ所を両方が変えて、両方の内容を残した数（0 = きれいに混ざった） */
    conflicts: number;
}

/** UTF-8 として読めなければ null（混ぜない） */
function decodeUtf8(buf: Buffer): string | null {
    try {
        return new TextDecoder('utf-8', { fatal: true }).decode(buf);
    } catch {
        return null;
    }
}

function parseObject(s: string | null): Record<string, unknown> | null {
    if (s === null) { return null; }
    try {
        const v = JSON.parse(s);
        return v && typeof v === 'object' && !Array.isArray(v) ? v : null;
    } catch {
        return null;
    }
}

/**
 * 3 つの中身を混ぜる。base = null は基準の中身が無い（md は空の基準 — 呼ぶ側が行の共通部分を渡す。.out・outline.note・.canvas は
 * 両方が同じ所だけを基準にする）。relPath は canvas の id の既定値（ファイル名）に使う。混ぜられなければ null
 */
export function mergeFileContents(kind: MergeKind, base: Buffer | null, ours: Buffer, theirs: Buffer, relPath?: string): MergedContent | null {
    if (kind === 'binary') { return null; }
    if (ours.length > MAX_MERGE_BYTES || theirs.length > MAX_MERGE_BYTES || (base && base.length > MAX_MERGE_BYTES)) { return null; }
    const o = decodeUtf8(ours);
    const t = decodeUtf8(theirs);
    if (o === null || t === null) { return null; }
    const b = base ? decodeUtf8(base) : null;
    if (kind === 'md') {
        const r = externalMerge.mergeText(b ?? '', o, t) as { text: string; conflicts: number };
        return { content: Buffer.from(r.text, 'utf8'), conflicts: r.conflicts };
    }
    if (kind === 'out') {
        const oo = parseObject(o);
        const tt = parseObject(t);
        if (!oo || !tt) { return null; }
        const bb = parseObject(b) ?? (agreement({ ...oo, nodes: outNodeMap(oo.nodes) }, { ...tt, nodes: outNodeMap(tt.nodes) }) as Obj);
        const r = externalMerge.mergeOutData(bb, oo, tt) as { data: Obj; conflicts: string[] };
        return { content: Buffer.from(JSON.stringify(r.data, null, 2), 'utf8'), conflicts: r.conflicts.length };
    }
    if (kind === 'relations') {
        // 形の違う・この版より新しいものは混ぜない（競合の写しで両方残す — 中間のファイルは壊れて読めないものを書かない）。
        // 基準の中身が無い（両方で作った・写しが無い）ときは空の基準 = どちらかにあるつながり・組は全部残す（消さない側）
        const oo = relationsCore.normalizeData(parseObject(o));
        const tt = relationsCore.normalizeData(parseObject(t));
        if (!oo.ok || !tt.ok) { return null; }
        const bn = b !== null ? relationsCore.normalizeData(parseObject(b)) : null;
        const bb = bn && bn.ok ? bn.data : { version: 1, relations: {} };
        const m = relationsCore.normalizeData(externalMerge.mergeRelationsData(bb, oo.data, tt.data));
        if (!m.ok) { return null; }
        // 書く形は Fractal と同じ正典（serializeRelations — 字下げなし）
        return { content: Buffer.from(serializeRelations(m.data as RelationsData), 'utf8'), conflicts: 0 };
    }
    if (kind === 'note') {
        const oo = parseObject(o);
        const tt = parseObject(t);
        if (!oo || !tt) { return null; }
        const bb = parseObject(b) ?? (agreement(oo, tt) as Obj);
        const m = externalMerge.mergeNoteStructure(bb, oo, tt) as Obj;
        const conflicts = keepBothNoteTitles(bb, oo, tt, m);
        return { content: Buffer.from(JSON.stringify(m, null, 2), 'utf8'), conflicts };
    }
    const stem = relPath ? path.posix.basename(relPath.replace(/\\/g, '/')).replace(/\.canvas$/i, '') : '';
    const r = mergeCanvasText(b, o, t, stem ? { id: stem } : undefined);
    return r ? { content: Buffer.from(r.text, 'utf8'), conflicts: r.conflicts } : null;
}

// ────────────────────────────────────────────────
// 基準の中身が無いとき（両方が同じ所だけを基準にする）
// ────────────────────────────────────────────────

function isObj(v: unknown): v is Obj {
    return !!v && typeof v === 'object' && !Array.isArray(v);
}

/**
 * 両方が同じ値の所（基準の中身が無いときの仮の基準）。オブジェクトは欄ごとに、ほかの値は同じときだけ（違う所は基準に入れない —
 * 3-way では「両方が変えた」になり、衝突の決まりで両方残す）。両方に無い・違えば undefined
 */
function agreement(o: unknown, t: unknown): unknown {
    if (eq(o, t)) { return clone(o); }
    if (isObj(o) && isObj(t)) {
        const out: Obj = {};
        for (const k of unionKeys([o, t])) {
            const a = agreement(o[k], t[k]);
            if (a !== undefined) { out[k] = a; }
        }
        return out;
    }
    return undefined;
}

/** .out の nodes（id → ノード。古い形の配列も） */
function outNodeMap(nodes: unknown): Obj {
    if (Array.isArray(nodes)) {
        const m: Obj = {};
        for (const n of nodes) { if (isObj(n) && n.id) { m[String(n.id)] = n; } }
        return m;
    }
    return isObj(nodes) ? nodes : {};
}

/** canvas の仮の基準: 上の欄と、両方にある id の item・線・レイヤーの同じ所（並びは手元） */
function canvasAgreement(o: Obj, t: Obj): Obj {
    const base: Obj = {};
    for (const k of unionKeys([o, t])) {
        if (k === 'items' || k === 'edges' || k === 'layers') { continue; }
        const a = agreement(o[k], t[k]);
        if (a !== undefined) { base[k] = a; }
    }
    for (const list of ['items', 'edges', 'layers']) {
        if (!Array.isArray(o[list]) && !Array.isArray(t[list])) { continue; }
        const tm = byId(t[list]);
        const arr: Obj[] = [];
        for (const [id, ov] of byId(o[list])) {
            const tv = tm.get(id);
            if (!tv) { continue; }
            const a = agreement(ov, tv);
            if (isObj(a)) { a.id = ov.id; arr.push(a); }
        }
        base[list] = arr;
    }
    return base;
}

/** 2 つの題の衝突（両方が基準から別の題に変えた）なら「手元 / S3」、そうでなければ null */
function joinedTitle(b: unknown, o: unknown, t: unknown): string | null {
    if (typeof o !== 'string' || typeof t !== 'string' || o === t || eq(o, b) || eq(t, b)) { return null; }
    return `${o} / ${t}`;
}

/** outline.note の題の衝突を両方残す（mergeNoteStructure は手元を取る — S3 の側の題を黙って消さない）。衝突の数 */
function keepBothNoteTitles(b: Obj, o: Obj, t: Obj, out: Obj): number {
    let n = 0;
    const top = joinedTitle(b.noteTitle, o.noteTitle, t.noteTitle);
    if (top !== null) { out.noteTitle = top; n++; }
    const bi = isObj(b.items) ? b.items : {};
    const oi = isObj(o.items) ? o.items : {};
    const ti = isObj(t.items) ? t.items : {};
    const items = isObj(out.items) ? out.items : {};
    for (const id of Object.keys(items)) {
        const ov = oi[id], tv = ti[id];
        if (!isObj(ov) || !isObj(tv) || !isObj(items[id])) { continue; }
        const j = joinedTitle(isObj(bi[id]) ? bi[id].title : undefined, ov.title, tv.title);
        if (j !== null) { items[id].title = j; n++; }
    }
    return n;
}

// ────────────────────────────────────────────────
// canvas（item・線・レイヤーの id ごと）
// ────────────────────────────────────────────────

type Obj = Record<string, any>;

const eq = (a: unknown, b: unknown): boolean => externalMerge.deepEqual(a, b);

function clone<T>(v: T): T {
    return v === undefined ? v : JSON.parse(JSON.stringify(v));
}

/** 1 つの値の 3-way（external-merge の merge3Value と同じ決まり）。conflict = 両方が別の値に変えた */
function merge3(b: unknown, o: unknown, t: unknown): { v: unknown; conflict: boolean } {
    if (eq(o, b)) { return { v: t, conflict: false }; }
    if (eq(t, b)) { return { v: o, conflict: false }; }
    if (eq(o, t)) { return { v: o, conflict: false }; }
    return { v: o, conflict: true };
}

function byId(list: unknown): Map<string, Obj> {
    const m = new Map<string, Obj>();
    if (!Array.isArray(list)) { return m; }
    for (const x of list) {
        if (x && typeof x === 'object' && x.id !== undefined && x.id !== null && !m.has(String(x.id))) { m.set(String(x.id), x); }
    }
    return m;
}

function idsOf(list: unknown): string[] {
    return Array.from(byId(list).keys());
}

function unionKeys(objs: Array<Obj | undefined>): string[] {
    const seen = new Set<string>();
    const out: string[] = [];
    for (const o of objs) {
        if (!o) { continue; }
        for (const k of Object.keys(o)) { if (!seen.has(k)) { seen.add(k); out.push(k); } }
    }
    return out;
}

/**
 * id の並び（items の重なり順・edges・layers）の 3-way。external-merge の mergeIdList（手元の並びを土台に、S3 が消したものを消し、
 * S3 が足したものを S3 での直前の要素の後ろに入れる）の後、keep に無いものを外し、keep の残りを後ろに足す
 */
function mergeOrder(base: unknown, ours: unknown, theirs: unknown, keep: Map<string, Obj>): string[] {
    const order = (externalMerge.mergeIdList(idsOf(base), idsOf(ours), idsOf(theirs)) as string[]).filter((id) => keep.has(id));
    const seen = new Set(order);
    for (const id of keep.keys()) { if (!seen.has(id)) { seen.add(id); order.push(id); } }
    return order;
}

interface EntryMergeResult {
    merged: Map<string, Obj>;
    /** 混ぜた結果で消えたもの（id → 最後に見た版） */
    removed: Map<string, Obj>;
}

/**
 * id → 項目の 3-way（external-merge の mergeEntries と同じ決まり）。両方にあれば mergeOne で中身を混ぜる。
 * 片方だけにあれば: 基準に無い（足した）か、基準から変えていれば残す。変えていなければ（もう片方が消した）消す。
 * same = 「変えていない」の比べ方（既定は欄がすべて同じ — 線は求め直すだけの値を除いて比べる: sameEdge）
 */
function mergeEntriesById(
    b: Map<string, Obj>, o: Map<string, Obj>, t: Map<string, Obj>,
    mergeOne: (bv: Obj, ov: Obj, tv: Obj, id: string) => Obj,
    same: (a: Obj, b: Obj) => boolean = eq,
): EntryMergeResult {
    const merged = new Map<string, Obj>();
    const removed = new Map<string, Obj>();
    const ids = new Set<string>([...b.keys(), ...o.keys(), ...t.keys()]);
    for (const id of ids) {
        const bv = b.get(id), ov = o.get(id), tv = t.get(id);
        if (ov && tv) {
            merged.set(id, bv ? mergeOne(bv, ov, tv, id) : clone(ov));
        } else if (ov) {
            if (!bv || !same(ov, bv)) { merged.set(id, clone(ov)); } else { removed.set(id, ov); }
        } else if (tv) {
            if (!bv || !same(tv, bv)) { merged.set(id, clone(tv)); } else { removed.set(id, tv); }
        } else if (bv) {
            removed.set(id, bv);
        }
    }
    return { merged, removed };
}

/**
 * 線の両端の欄（spec 20261211-1333-canvas-line-to-line — 2026-12-11 レビュー）。8 欄を 1 つのまとまりとして混ぜる: 欄ごとに混ぜると、片方の
 * 端の付け替え・向きの反対と、もう片方が変えた（相手の線を動かして書き直した）点が混ざり、線が壊れる（長さ 0・元の位置へ向かう線）
 */
const EDGE_END_FIELDS = ['from', 'fromAnchor', 'fromPoint', 'fromOn', 'to', 'toAnchor', 'toPoint', 'toOn'];

/**
 * 線の両端のまとまりが基準 b から変わっていないか（s = 手元か S3 の線）: 8 欄が同じ。ただし線に付いた端（知っている形の fromOn / toOn を持ち item に
 * 付かない端 — 正典 isOnEnd）は、相手の線と t のほかの欄（端に付けた印など）が同じで、割合 t か点（fromPoint / toPoint）のどちらかが同じなら
 * 変えていない（どちらも操作が書き直すだけの値 — 相手の線が動いて付いていった点・相手の線の片方の端が動いて決め直した t: spec
 * 20261211-1333-canvas-line-to-line D3。2026-12-11 レビュー（spec 20261211-1925-canvas-line-bend-points）: t を決め直しただけの線を「変えた」と
 * 数えて、片方が消した線が戻っていた）
 */
function sameEdgeEnds(s: Obj, b: Obj): boolean {
    const key = (e: Obj): Obj => {
        const out: Obj = {};
        for (const f of EDGE_END_FIELDS) { if (e[f] !== undefined) { out[f] = e[f]; } }
        for (const w of ['from', 'to']) { if (canvasModel.isOnEnd(e, w)) { delete out[w + 'Point']; delete out[w + 'On']; } }
        return out;
    };
    if (!eq(key(s), key(b))) { return false; }
    for (const w of ['from', 'to']) {
        const so = !!canvasModel.isOnEnd(s, w);
        if (so !== !!canvasModel.isOnEnd(b, w)) { return false; }
        if (!so) { continue; }
        const sOn: Obj = { ...s[w + 'On'] }, bOn: Obj = { ...b[w + 'On'] };
        const sameT = eq(sOn.t, bOn.t);
        delete sOn.t;
        delete bOn.t;
        if (!eq(sOn, bOn) || (!sameT && !samePoint(s[w + 'Point'], b[w + 'Point']))) { return false; }
    }
    return true;
}

/** 2 つの点（{ x, y }）が同じ所か（小数の端数 — 正典は点を小数 6 桁で書く — は同じ） */
function samePoint(p: unknown, q: unknown): boolean {
    if (!isObj(p) || !isObj(q) || typeof p.x !== 'number' || typeof p.y !== 'number' || typeof q.x !== 'number' || typeof q.y !== 'number') { return false; }
    return Math.abs(p.x - q.x) <= 1e-3 && Math.abs(p.y - q.y) <= 1e-3;
}

/**
 * 線が基準 b から変わっていないか（a = 手元か S3 の線、aDoc = その側の中身・bDoc = 基準の中身 — 片方が消した線を、もう片方が書き直すだけの値で
 * 残さない）: 両端（sameEdgeEnds）・曲がり点（両端の動きに付いていっただけの点は変えていない — 正典 bendPointsFollowed: spec
 * 20261211-1925-canvas-line-bend-points D4）・ほかの欄（同じ）
 */
function sameEdge(a: Obj, b: Obj, bDoc: Obj, aDoc: Obj): boolean {
    const rest = (e: Obj): Obj => {
        const o: Obj = { ...e };
        for (const f of EDGE_END_FIELDS) { delete o[f]; }
        delete o.points;
        return o;
    };
    return eq(rest(a), rest(b)) && sameEdgeEnds(a, b) && !!canvasModel.bendPointsFollowed(bDoc, b, aDoc, a);
}

/** item の中身の欄（衝突したら S3 の item を写しにして両方残す — 文字・クラスの区画・アイコンの名前・リンクの先・ファイルの名前・画像） */
const ITEM_TEXT_FIELDS = ['text', 'sections', 'label', 'link', 'name', 'src'];
/** 写しを置く位置のずれ（world px） */
const COPY_OFFSET = 24;

/**
 * .canvas の中身（文字列）の 3-way。baseText = null・読めない基準は、両方が同じ所だけを基準にする。opts = parseCanvas の既定値
 * （id = ファイル名 — id の無い canvas を混ぜても id が変わらない）。手元・S3 が読めない / この版より新しい version なら null
 */
export function mergeCanvasText(
    baseText: string | null, oursText: string, theirsText: string, opts?: { id: string },
): { text: string; conflicts: number } | null {
    const CM = canvasModel;
    const po = CM.parseCanvas(oursText, opts);
    const pt = CM.parseCanvas(theirsText, opts);
    if (!po.ok || po.readOnly || !pt.ok || pt.readOnly) { return null; }
    const ours: Obj = po.canvas;
    const theirs: Obj = pt.canvas;
    const pb = baseText !== null ? CM.parseCanvas(baseText, opts) : null;
    const base: Obj = pb && pb.ok && !pb.readOnly ? pb.canvas : canvasAgreement(ours, theirs);
    let conflicts = 0;

    // top-level（id・title・知らない欄。version は大きいほう — 書くときに要る version へ上がる）。題の衝突は両方つなぐ
    const out: Obj = {};
    for (const k of unionKeys([base, ours, theirs])) {
        if (k === 'items' || k === 'edges' || k === 'layers' || k === 'version') { continue; }
        const title = k === 'title' ? joinedTitle(base[k], ours[k], theirs[k]) : null;
        if (title !== null) { out[k] = title; conflicts++; continue; }
        const r = merge3(base[k], ours[k], theirs[k]);
        if (r.v !== undefined) { out[k] = clone(r.v); }
    }
    out.version = Math.max(Number(ours.version) || 1, Number(theirs.version) || 1);

    // item
    const copies: Array<{ afterId: string; item: Obj }> = [];
    const items = mergeEntriesById(byId(base.items), byId(ours.items), byId(theirs.items), (bv, ov, tv, id) => {
        // 種類が違う（片方が同じ id のまま type を変えた — アイコンの「フレームにする」: spec 20261211-1911-canvas-frame-style-icon-frame D4）:
        // 欄ごとに混ぜない（画像とフレームの欄が混ざった item になる）。type を変えた側（基準の type と違う側。基準の type が分からない — 基準の
        // 中身が無く両方が同じ所だけを基準にした — ときは手元）の item を丸ごと取り、もう片方が基準から何か変えていれば（基準が無いときも）
        // その item を写し（id + '-ext' + 中身の hash・少しずらす — 文字の衝突の写しと同じ）に残す（衝突に数える。消すより残す）
        if (ov.type !== tv.type) {
            const oursWins = bv.type !== ov.type;
            const keep = oursWins ? ov : tv, other = oursWins ? tv : ov;
            if (!eq(other, bv)) {
                const copy = clone(other);
                copy.id = `${id}-ext${CM.hashText(JSON.stringify(other))}`;
                if (typeof copy.x === 'number') { copy.x += COPY_OFFSET; }
                if (typeof copy.y === 'number') { copy.y += COPY_OFFSET; }
                copies.push({ afterId: id, item: copy });
            }
            return clone(keep);
        }
        const it: Obj = {};
        let textConflict = false;
        for (const f of unionKeys([bv, ov, tv])) {
            const r = merge3(bv[f], ov[f], tv[f]);
            if (r.conflict && ITEM_TEXT_FIELDS.includes(f)) { textConflict = true; }
            if (r.v !== undefined) { it[f] = clone(r.v); }
        }
        it.id = ov.id;
        if (textConflict) {
            const copy = clone(tv);
            copy.id = `${id}-ext${CM.hashText(ITEM_TEXT_FIELDS.map((f) => JSON.stringify(tv[f] ?? null)).join('\u0000'))}`;
            if (typeof copy.x === 'number') { copy.x += COPY_OFFSET; }
            if (typeof copy.y === 'number') { copy.y += COPY_OFFSET; }
            copies.push({ afterId: id, item: copy });
        }
        return it;
    });

    // 線（両端の 8 欄はまとめて — 変えた側のまとまりを取り、両方が変えたら手元: 位置の衝突と同じ。ほかの欄は欄ごと）。曲がり点（points — 始点の側
    // からの並び・位置は両端に結びつく: spec 20261211-1925-canvas-line-bend-points D4 / D5）は変えた側（両端の動きに付いていっただけの点は変えて
    // いない — 正典 bendPointsFollowed。両方が変えたら手元）の点を、その側の両端（pointsEnds — 正典 edgeBendEnds）と一緒に渡し、正典が読むときに
    // 混ぜた両端に合わせて直す（反対にした・同じだけ動いた — 2026-12-11 レビュー: 片方が向きを反対にし、もう片方が点・両端を動かすと、反対の
    // 端と元の並びの点の線になって衝突も 0 だった）
    const baseEdges = byId(base.edges), oursEdges = byId(ours.edges), theirsEdges = byId(theirs.edges);
    const sideDoc = (e: Obj): Obj => (oursEdges.get(String(e.id)) === e ? ours : theirs);
    const edges = mergeEntriesById(baseEdges, oursEdges, theirsEdges, (bv, ov, tv) => {
        const e: Obj = {};
        for (const f of unionKeys([bv, ov, tv])) {
            if (EDGE_END_FIELDS.includes(f) || f === 'points') { continue; }
            const r = merge3(bv[f], ov[f], tv[f]);
            if (r.conflict && f === 'label') {
                e.label = `${String(ov.label ?? '')}\n${String(tv.label ?? '')}`;
                conflicts++;
                continue;
            }
            if (r.v !== undefined) { e[f] = clone(r.v); }
        }
        const endsFrom = sameEdgeEnds(ov, bv) ? tv : ov;
        for (const f of EDGE_END_FIELDS) { if (endsFrom[f] !== undefined) { e[f] = clone(endsFrom[f]); } }
        const pointsFrom = !CM.bendPointsFollowed(base, bv, ours, ov) || CM.bendPointsFollowed(base, bv, theirs, tv) ? ov : tv;
        if (pointsFrom.points !== undefined) {
            e.points = clone(pointsFrom.points);
            const pe = CM.edgeBendEnds(pointsFrom === ov ? ours : theirs, pointsFrom);
            if (pe) { e.pointsEnds = pe; }
        }
        e.id = ov.id;
        return e;
    }, (a, b) => sameEdge(a, b, base, sideDoc(a)));

    // 残った線が指す item を片方が消していたら、その item も残す（片方が消し、もう片方がそれに線を足した・変えた — 消さない側に倒す）
    for (const e of edges.merged.values()) {
        for (const end of ['from', 'to']) {
            const ref = e[end] === undefined || e[end] === null ? '' : String(e[end]);
            if (ref && !items.merged.has(ref) && items.removed.has(ref)) {
                items.merged.set(ref, clone(items.removed.get(ref)!));
                items.removed.delete(ref);
            }
        }
    }

    // 重なり順（items の並び）。文字の衝突の写しは元の直後
    const order = mergeOrder(base.items, ours.items, theirs.items, items.merged);
    for (const c of copies) {
        if (items.merged.has(c.item.id) || !items.merged.has(c.afterId)) { continue; }
        items.merged.set(c.item.id, c.item);
        order.splice(order.indexOf(c.afterId) + 1, 0, c.item.id);
        conflicts++;
    }
    out.items = order.map((id) => items.merged.get(id));
    out.edges = mergeOrder(base.edges, ours.edges, theirs.edges, edges.merged).map((id) => edges.merged.get(id));

    // レイヤー（どれかの版が持っていれば）
    if ([base, ours, theirs].some((c) => Array.isArray(c.layers))) {
        const layers = mergeEntriesById(byId(base.layers), byId(ours.layers), byId(theirs.layers), (bv, ov, tv) => {
            const l: Obj = {};
            for (const f of unionKeys([bv, ov, tv])) {
                const r = merge3(bv[f], ov[f], tv[f]);
                if (r.v !== undefined) { l[f] = clone(r.v); }
            }
            l.id = ov.id;
            return l;
        });
        out.layers = mergeOrder(base.layers, ours.layers, theirs.layers, layers.merged).map((id) => layers.merged.get(id));
    }

    // 正典で整える（線の端が無い item を指す線・重なった id）→ 書き出す
    const normalized = CM.fromObject(out, opts);
    if (!normalized.ok || normalized.readOnly) { return null; }
    return { text: CM.serializeCanvas(normalized.canvas), conflicts };
}
