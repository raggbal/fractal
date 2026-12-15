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
 *   - .canvas: item・線・レイヤーの id ごと（mergeCanvasText — 中身は正典 src/shared/canvas-merge.js。host の保存の衝突・画面の外の変更の
 *     取り込み・undo / redo も同じ関数: spec 20261215-1541-mcp-canvas-write D4 / D5。読み書きは canvas-model の正典 — parseCanvas / fromObject / serializeCanvas。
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
const canvasMerge = require('./shared/canvas-merge');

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
// 基準の中身が無いとき（両方が同じ所だけを基準にする — 正典 canvas-merge の agreement）
// ────────────────────────────────────────────────

type Obj = Record<string, any>;

function isObj(v: unknown): v is Obj {
    return !!v && typeof v === 'object' && !Array.isArray(v);
}

/**
 * 両方が同じ値の所（基準の中身が無いときの仮の基準）。.out・outline.note・.canvas で同じ関数（正典 src/shared/canvas-merge.js —
 * spec 20261215-1541-mcp-canvas-write D4 で画面・host と共通にするために移した。写さない）
 */
function agreement(o: unknown, t: unknown): unknown {
    return canvasMerge.agreement(o, t);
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

/** 2 つの題の衝突（両方が基準から別の題に変えた）なら「手元 / S3」、そうでなければ null（正典 canvas-merge の joinedTitle — canvas の題と同じ） */
function joinedTitle(b: unknown, o: unknown, t: unknown): string | null {
    return canvasMerge.joinedTitle(b, o, t) as string | null;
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
// canvas（item・線・レイヤーの id ごと — 正典 src/shared/canvas-merge.js）
// ────────────────────────────────────────────────

/**
 * .canvas の中身（文字列）の 3-way。baseText = null・読めない基準は、両方が同じ所だけを基準にする。opts = parseCanvas の既定値
 * （id = ファイル名 — id の無い canvas を混ぜても id が変わらない）。手元・S3 が読めない / この版より新しい version なら null。
 * 中身は正典 src/shared/canvas-merge.js（spec 20261215-1541-mcp-canvas-write D4 — 同期・host の保存の衝突・画面の取り込みが同じ関数を呼ぶ）
 */
export function mergeCanvasText(
    baseText: string | null, oursText: string, theirsText: string, opts?: { id: string },
): { text: string; conflicts: number } | null {
    return canvasMerge.mergeCanvasText(baseText, oursText, theirsText, opts) as { text: string; conflicts: number } | null;
}
