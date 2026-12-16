/**
 * tools-canvas.ts — fractal_canvas（キャンバス .canvas の中身を書く — spec 20261215-1541-mcp-canvas-write / ADR-0022）
 *
 * - D1 / D2: 書く道は画面と同じ正典の関数だけ（src/shared/canvas-model.js — 画面の 1 歩 applyChange・選べるか isPickable と、操作の手順の
 *   doc を変える部分: 置く placeItem・動かす moveSelection・大きさ beginResize / resizeTo・消す removeSelection・写す copyFragment → pasteFragment・
 *   重なり順 zOrderTargetIds / zOrderChanges / applyZOrder・レイヤーへ移す moveSelectionToLayer・アイコンをフレームに iconsToFrames・レイヤーの一覧
 *   addLayerOnList…・今のレイヤー chooseActiveLayer・画像の大きさ imageItemSize・揃える alignItems・等間隔 distributeItems。どれも canvas.js から
 *   切り出して画面も呼ぶ）。ここに残すのは引数を読んで確かめ、正典の関数を呼ぶ所だけ（関数の呼び出しの並びを写さない — L-20261027-mcp-mirror-drift）
 * - D2: ops は順に全部通すか何も書かない（どれかが失敗したら、写した画像・ファイル・作ったキャンバスも runWrite が片付ける）。新しい item・
 *   線・レイヤーに ref を付けると、後の op から "$ref" で指せる。dryRun は Notes フォルダの写しの上で同じ処理（runWrite）
 * - D3: expectedHash → CONFLICT・tmp に書いて rename（runWrite の withAtomicWrites / atomicWriteFile）・note の中だけ（requireNoteRoot）・
 *   正典の serializeCanvas（requiredVersion まで上げる・持ち物の印 attachment と知らない欄を残す）。読み取り専用（この版より新しい version）は
 *   READ_ONLY、壊れたキャンバスは INVALID。非表示・ロックのレイヤーの item・線も変えてよい（AI は自由に変えてよい — ユーザー確認 2026-12-15。一緒に動く・消える付き物 — フレームの中身・付いた線 — の決め方は画面の手順のまま）
 * - D6: 画像・ファイルのカードは画面の貼り付けと同じ正典 resolveCanvasPastePaths で note の images/・files/ へ写す。リンクカードは
 *   fractal:// の In-App リンク（note の項目から正典 inapp-link-utils で作る / 渡された fractal:// を正典 parseFractalLink で確かめる）
 * - D7: キャンバスを作るのは画面と同じ関数（ツリー = NotesFileManager.createCanvasFile・ノード = OutlinerModel.makeCanvas +
 *   createAttachedCanvasFileAt・md = createCanvasForMd + `[[題]](x.canvas)`）
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
// @ts-ignore — CJS の素の JS（webview・host と共用。module.exports = api）
import canvasModelCjs from '../../../src/shared/canvas-model.js';
// @ts-ignore — CJS（webview と共用）。キャンバスの色の名前（画面のパレットと同じ 20 色）
import paletteCjs from '../../../src/shared/notes-color-palette.js';
// @ts-ignore — CJS（webview と共用）。In-App リンク（fractal://）の作り方・読み方
import inAppLinkCjs from '../../../src/shared/inapp-link-utils.js';
import { resolveCanvasPastePaths, listCanvasLinkCandidates, imageNaturalSize, noteCanvasPasteTarget, readCanvasExportImages } from '../../../src/shared/notes-canvas-host';
import type { CanvasPathLink, CanvasPasteImageTarget } from '../../../src/shared/notes-canvas-host';
import { buildCanvasSubpageLink, createAttachedCanvasFileAt, createCanvasForMd } from '../../../src/shared/canvas-attachment';
import { resolveFilesDir, resolveImagesDir, resolveMdFilesDir, resolveMdImagesDir } from '../../../src/shared/flat-layout';
import { getRegisteredNotesProvider } from '../../../src/shared/note-references';
import { NotesFileManager } from '../../../src/shared/notes-file-manager';
import { ToolError, assertInside, assertNotSecretPath, atomicWriteFile, checkExpectedHash, hashOfBuffer, lockNote, requireAbs, requireFile, requireNoteRoot } from './guard';
import { MatchMode, loadOut, resolveNodeRef, saveOut } from './outdoc';
import { findMdOwner, readStructure, resolveTreeItem } from './notes';
import { MdPosition, insertBlock } from './md';
import { WriteCtx, runWrite } from './runtime';
import { iconDominantColor } from './canvas-png';
import { finish, noteRootOfNotesDir, openFm, treePlacement } from './tools-write';

type Json = Record<string, unknown>;
// 正典（素の JS）。使う関数の形は src/shared/canvas-model.js の JSDoc のとおり
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const CM: any = canvasModelCjs;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const InAppLink: any = inAppLinkCjs;
const PALETTE: string[] = ((paletteCjs as { NOTES_COLOR_PALETTE?: Array<{ name: string }> }).NOTES_COLOR_PALETTE || []).map((p) => p.name);

/** 1 回に受ける op の数の上限（2000 item のキャンバスで 1000 op でも数秒 — 上限は誤った大量の op で止まらないため） */
export const MAX_CANVAS_OPS = 1000;
/**
 * 1 回の呼び出しの値の上限（2026-12-15 レビュー 7 — 画面で作れる大きさに合わせる。超えたら INVALID とわけを返して何も書かない）:
 * 座標・ずらし（world px）は ±1000 万（倍率 10% の画面でも 1 画面は 2 万 px ほど。1e308 の移動で Infinity → JSON の null → 0 にしない）・
 * 大きさは 100 万・文字（付箋などの text・アイコンの名前・クラスの区画・線のラベル）は 1 つの欄 10 万字・レイヤーの名前は 1000 字・
 * 呼び出しの後の item・線の数は 2 万（copy の繰り返しで増える数 — 前からそれより多いキャンバスは、増やさなければ書ける）
 */
export const MAX_CANVAS_COORD = 10_000_000;
export const MAX_CANVAS_SIZE = 1_000_000;
export const MAX_CANVAS_TEXT = 100_000;
export const MAX_CANVAS_NAME = 1000;
export const MAX_CANVAS_ITEMS = 20_000;
export const MAX_CANVAS_EDGES = 20_000;
/** ref の名前（"$名前" で指す） */
const REF_RE = /^[A-Za-z0-9_-]{1,64}$/;

// ═══════════════════════════════════════════════════════════════════════════
// 引数
// ═══════════════════════════════════════════════════════════════════════════

export type CanvasCreate = 'tree' | 'node' | 'md';
export interface CanvasArgs {
    path?: string;
    create?: CanvasCreate;
    noteDir?: string; parentFolder?: string; after?: string;
    note?: string; target?: string;
    md?: string; heading?: string; mdPosition?: MdPosition;
    title?: string;
    match?: MatchMode;
    expectedHash?: string;
    dryRun?: boolean;
    ops?: CanvasOp[];
}
// op の欄は server.mjs の zod（canvas-schema.ts）が検査した形
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type CanvasOp = { op: string; [k: string]: any };

interface Pt { x: number; y: number }

// ═══════════════════════════════════════════════════════════════════════════
// 入口
// ═══════════════════════════════════════════════════════════════════════════

export async function toolCanvas(a: CanvasArgs): Promise<Json> {
    const ops = Array.isArray(a.ops) ? a.ops : [];
    if ((a.path === undefined) === (a.create === undefined)) {
        throw new ToolError('INVALID', 'path（今あるキャンバス）か create（新しく作る: "tree" / "node" / "md"）のどちらか 1 つを指定してください');
    }
    if (a.path !== undefined && !ops.length) { throw new ToolError('INVALID', 'ops が空です（何を変えるかを ops に並べてください）'); }
    if (typeof a.title === 'string' && a.title.length > MAX_CANVAS_NAME) { throw new ToolError('INVALID', `title は ${MAX_CANVAS_NAME} 字までです（${a.title.length} 字）`, { max: MAX_CANVAS_NAME }); }
    if (ops.length > MAX_CANVAS_OPS) { throw new ToolError('INVALID', `ops は 1 回に ${MAX_CANVAS_OPS} 個までです（${ops.length} 個）`); }
    const refNames = new Set<string>();
    ops.forEach((op, i) => {
        const names = op.op === 'copy' && op.refs && typeof op.refs === 'object' ? Object.values(op.refs) : (op.ref !== undefined ? [op.ref] : []);
        for (const n of names) {
            if (typeof n !== 'string' || !REF_RE.test(n)) { throw opError(i, op, new ToolError('INVALID', `ref は英数字・_・- の 1〜64 文字にしてください（${JSON.stringify(n)}）`)); }
            if (refNames.has(n)) { throw opError(i, op, new ToolError('INVALID', `ref "${n}" が 2 回あります（ref は 1 回の呼び出しの中で 1 つずつ）`)); }
            refNames.add(n);
        }
    });

    let canvasPath: string | undefined;
    let outPath: string | undefined;
    let mdPath: string | undefined;
    let root: string;
    if (a.path !== undefined) {
        canvasPath = requireAbs(a.path, 'path');
        requireFile(canvasPath, 'path', '.canvas');
        root = requireNoteRoot(canvasPath, 'path');
    } else if (a.create === 'tree') {
        if (a.noteDir === undefined) { throw new ToolError('INVALID', 'create: "tree" には noteDir（Notes フォルダ）が必要です'); }
        root = noteRootOfNotesDir(requireAbs(a.noteDir, 'noteDir'), 'noteDir');
    } else if (a.create === 'node') {
        if (a.note === undefined || a.target === undefined || a.target === '') { throw new ToolError('INVALID', 'create: "node" には note（.out）と target（ノードの id か本文）が必要です'); }
        if (a.title !== undefined) { throw new ToolError('INVALID', 'ノードのキャンバスの題はノードの文字です（画面と同じ — 変えるときは fractal_modify set-text）。title は付けないでください'); }
        outPath = requireAbs(a.note, 'note');
        requireFile(outPath, 'note', '.out');
        root = requireNoteRoot(outPath, 'note');
    } else if (a.create === 'md') {
        if (a.md === undefined) { throw new ToolError('INVALID', 'create: "md" には md（キャンバスを持たせる md の絶対パス）が必要です'); }
        mdPath = requireAbs(a.md, 'md');
        requireFile(mdPath, 'md');
        if (!/\.(md|markdown)$/i.test(mdPath)) { throw new ToolError('INVALID', `md は .md ファイルを指定してください（${mdPath}）`); }
        root = requireNoteRoot(mdPath, 'md');
    } else {
        throw new ToolError('INVALID', `create は "tree" / "node" / "md" のどれかです（${String(a.create)}）`);
    }

    const out = await runWrite({ roots: [root], dryRun: a.dryRun }, { canvasPath, outPath, mdPath, root }, async (x, ctx) => {
        // ── 対象のキャンバス（今あるもの / 新しく作る — D7） ──
        let lock: 'checked' | 'none';
        let target: string;
        let createdInfo: Json | null = null;
        if (x.canvasPath) {
            lock = checkExpectedHash(x.canvasPath, a.expectedHash);
            target = x.canvasPath;
        } else {
            const c = createCanvas(a, x.root, x.outPath, x.mdPath);
            lock = c.lock;
            target = c.abs;
            createdInfo = c.info;
        }
        assertInside(x.root, target, 'キャンバス');

        const raw = fs.readFileSync(target, 'utf8');
        const parsed = CM.parseCanvas(raw, { id: path.basename(target, '.canvas') });
        if (!parsed.ok || !parsed.canvas) {
            throw new ToolError('INVALID', `キャンバスが ${parsed.error === 'invalid-json' ? 'JSON として読めません' : 'Fractal のキャンバスの形（version を持つ JSON）ではありません'}（Fractal でも「開けません」と出て、上書きはしません）: ${target}`,
                { absPath: target, parseError: parsed.error ?? 'invalid-shape' });
        }
        if (parsed.readOnly) {
            throw new ToolError('READ_ONLY', `このキャンバスはこの版の Fractal より新しい version（${String(parsed.canvas.version)}）で書かれているので書きません（Fractal も読み取り専用で開きます）: ${target}`,
                { absPath: target, version: parsed.canvas.version });
        }
        const doc = parsed.canvas;
        const beforeDoc = CM.clone(doc);
        const run = new CanvasOps(doc, { canvasPath: target, root: x.root, realRoot: root, ctx });
        // 増やしてよい数（レビュー 7 — 前からそれより多いキャンバスは、増やさなければ書ける）
        const capItems = Math.max(MAX_CANVAS_ITEMS, doc.items.length), capEdges = Math.max(MAX_CANVAS_EDGES, doc.edges.length);
        for (let i = 0; i < ops.length; i++) {
            try {
                await run.apply(ops[i], i);
                if (doc.items.length > capItems || doc.edges.length > capEdges) {
                    throw new ToolError('INVALID', `item は ${capItems} 個・線は ${capEdges} 本までです（この op の後で item ${doc.items.length} 個・線 ${doc.edges.length} 本 — copy の繰り返しなど。キャンバスを分けてください）`,
                        { items: doc.items.length, edges: doc.edges.length, maxItems: capItems, maxEdges: capEdges });
                }
            } catch (e) {
                throw opError(i, ops[i], e);
            }
        }
        const text: string = CM.serializeCanvas(doc);
        await writeCanvasIfUnchanged(target, raw, text);
        return {
            op: 'canvas', absPath: target, noteDir: x.root, canvasId: doc.id, title: doc.title, version: doc.version,
            // dryRun は写しの上の中身 — その hash は本物の expectedHash に使えない（使うと必ず CONFLICT — レビュー 5）ので返さない
            ...(ctx.dryRun ? {} : { contentHash: hashOfBuffer(text) }),
            ...(createdInfo ? { canvasCreated: createdInfo } : {}),
            refs: run.refs,
            ...changedIds(beforeDoc, doc),
            results: run.results,
            ...(run.layerNotices.length ? { layerNotices: run.layerNotices } : {}),
            ...lockNote(lock),
            hint: ctx.dryRun
                ? 'dryRun — 書いていません（contentHash は返しません。新しい id も本番では別の値）。書くときは dryRun を外して同じ ops を送り、expectedHash には今の contentHash（fractal_get）を付ける。'
                : '続けて書くときは contentHash を expectedHash に。中身は fractal_get（absPath）で読める。',
        };
    });
    return finish(out);
}

/** op の失敗を「どの op か」付きにする（ToolError は code のまま。ほかは FAILED） */
function opError(i: number, op: CanvasOp, e: unknown): ToolError {
    const label = `ops[${i}]（${String(op && op.op)}）`;
    if (e instanceof ToolError) {
        if (e.details && e.details.opIndex !== undefined) { return e; }
        return new ToolError(e.code, `${label}: ${e.message}`, { ...e.details, opIndex: i, op: op && op.op });
    }
    return new ToolError('FAILED', `${label}: ${String((e as Error)?.message || e)}`, { opIndex: i, op: op && op.op });
}

// ═══════════════════════════════════════════════════════════════════════════
// 作る（D7 — 画面と同じ関数）
// ═══════════════════════════════════════════════════════════════════════════

/** fractal_diagram（tools-diagram.ts — spec 20261215-2337-canvas-diagram D3）も同じ作り方を使う */
export function createCanvas(a: CanvasArgs, root: string, outPath: string | undefined, mdPath: string | undefined): { abs: string; info: Json; lock: 'checked' | 'none' } {
    if (a.create === 'tree') {
        // 画面のツリーの「新規キャンバス」（notesCreateCanvasFile → NotesFileManager.createCanvasFile）。置き場は fractal_add の createOutliner と同じ
        const lock = checkExpectedHash(path.join(root, 'outline.note'), a.expectedHash);
        const st = readStructure(root);
        const pl = treePlacement(st, { parentFolder: a.parentFolder, after: a.after, position: 'first', match: a.match });
        const title = String(a.title ?? '').trim() || 'Untitled';
        const abs = openFm(root).createCanvasFile(title, pl.parentId, pl.afterId);
        const id = path.basename(abs, '.canvas');
        return { abs, lock, info: { kind: 'tree', canvasId: id, itemId: id, title, parentFolderId: pl.parentId, outlineNotePath: path.join(root, 'outline.note') } };
    }
    if (a.create === 'node') {
        // 画面のノードの「キャンバスにする」（outliner.js makeCanvas = OutlinerModel.makeCanvas → host の createCanvasForNode =
        // createAttachedCanvasFileAt（.out の dir の直下・持ち物の印））。ファイルを作ってから .out を書く（作れなければ .out は変えない）
        const lock = checkExpectedHash(outPath!, a.expectedHash);
        const doc = loadOut(outPath!);
        const tid = resolveNodeRef(doc.model, String(a.target), { match: a.match, what: 'target' });
        const node = doc.model.nodes[tid];
        if (node.isPage || node.pageId) {
            throw new ToolError('INVALID', 'page のノードにはキャンバスを付けられません（1 つのノードにはページかキャンバスのどちらか 1 つ — 画面と同じ）。子ノードを作ってそちらに付けてください', { nodeId: tid });
        }
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const model = doc.model as any;
        const existing = model.getCanvasId(tid);
        if (existing) {
            throw new ToolError('INVALID', `このノードにはもうキャンバス（${existing}）があります。中身を変えるときは path にそのキャンバス（fractal_get の .out のノードの canvasPath）`,
                { nodeId: tid, canvasId: existing, canvasPath: path.join(path.dirname(outPath!), `${existing}.canvas`) });
        }
        const canvasId: string | null = model.makeCanvas(tid);
        if (!canvasId) { throw new ToolError('INVALID', 'このノードにはキャンバスを付けられません', { nodeId: tid }); }
        const title = String(node.text || '').split('\n')[0].trim() || 'Untitled';
        const r = createAttachedCanvasFileAt(path.dirname(outPath!), title, canvasId);
        if (!r) { throw new ToolError('FAILED', `キャンバスを作れませんでした（${path.dirname(outPath!)}）`); }
        saveOut(doc);
        return { abs: r.abs, lock, info: { kind: 'node', canvasId, nodeId: tid, outPath: outPath!, title } };
    }
    // 画面の md の Cmd+/「キャンバスを足す」（createCanvasForMd — md の note の直下・持ち物の印。リンクは `[[題]](x.canvas)` — md のサブページと同じ形）。
    // 入れる所は fractal_add の targetMd（subpage）と同じ heading / mdPosition
    const lock = checkExpectedHash(mdPath!, a.expectedHash);
    const r = createCanvasForMd(new NotesFileManager(root), mdPath!, String(a.title ?? ''));
    if (!r) { throw new ToolError('FAILED', `md のキャンバスを作れませんでした: ${mdPath}`); }
    const link = buildCanvasSubpageLink(r.title, r.relativePath);
    const ins = insertBlock(fs.readFileSync(mdPath!, 'utf8'), link, { heading: a.heading, match: a.match, position: a.mdPosition });
    atomicWriteFile(mdPath!, ins.body);
    return { abs: r.filePath, lock, info: { kind: 'md', canvasId: r.canvasId, md: mdPath!, link, insertedAtLine: ins.insertedAtLine, title: r.title } };
}

/**
 * キャンバスを書く（fractal_canvas・fractal_diagram の書き込みの最後 — 2026-12-16 の見直し 2）: 書く直前に読み直し、読んだときの中身 raw と違えば
 * CONFLICT（読んでから書くまでの間に画面の保存・同期・ほかの書き込みが書いた中身を上書きしない — expectedHash は読む前の確かめだけ）。
 * 投げた CONFLICT は runWrite が受けて、この操作が書いたもの（作ったキャンバス・写した画像）を記録から戻す。中身が同じなら書かない
 */
export async function writeCanvasIfUnchanged(target: string, raw: string, text: string): Promise<void> {
    // 試験だけ: 読み直す前に待つ（その間に試験がファイルを書き換えて CONFLICT を確かめる — FRACTAL_TEST_PAUSE_BEFORE_WRITE_MS）
    const pause = Number(process.env.FRACTAL_TEST_PAUSE_BEFORE_WRITE_MS);
    if (pause > 0) { await new Promise((r) => setTimeout(r, pause)); }
    let now: string | null;
    try { now = fs.readFileSync(target, 'utf8'); } catch { now = null; }
    if (now !== raw) {
        throw new ToolError('CONFLICT',
            `${path.basename(target)} が、読んでから書くまでの間に変わりました（画面の保存・同期・ほかの書き込み）。書き込んでいません。fractal_get で読み直してから、新しい contentHash を付けてやり直してください。`,
            { absPath: target, currentHash: now === null ? null : hashOfBuffer(now) });
    }
    if (text !== raw) { atomicWriteFile(target, text); }
}

// ═══════════════════════════════════════════════════════════════════════════
// 変わった id
// ═══════════════════════════════════════════════════════════════════════════

/** 前と後の中身の item・線・レイヤーの id（added / changed / removed）と、item の並び（重なり順）が変わったか（fractal_diagram も同じ形で返す） */
export function changedIds(before: Json, after: Json): Json {
    const by = (list: unknown) => {
        const m = new Map<string, string>();
        for (const o of Array.isArray(list) ? list : []) { if (o && typeof o === 'object' && (o as Json).id !== undefined) { m.set(String((o as Json).id), JSON.stringify(o)); } }
        return m;
    };
    const one = (a: unknown, b: unknown) => {
        const x = by(a), y = by(b);
        return {
            added: [...y.keys()].filter((k) => !x.has(k)),
            changed: [...y.keys()].filter((k) => x.has(k) && x.get(k) !== y.get(k)),
            removed: [...x.keys()].filter((k) => !y.has(k)),
        };
    };
    const items = one(before.items, after.items);
    const kept = (list: unknown, gone: Set<string>) => (Array.isArray(list) ? list : []).map((o) => String((o as Json).id)).filter((id) => !gone.has(id));
    const bOrder = kept(before.items, new Set(items.removed));
    const aOrder = kept(after.items, new Set(items.added));
    return {
        items: { ...items, ...(bOrder.join('\u0000') !== aOrder.join('\u0000') ? { reordered: true } : {}) },
        edges: one(before.edges, after.edges),
        layers: one(before.layers, after.layers),
    };
}

// ═══════════════════════════════════════════════════════════════════════════
// op を当てる
// ═══════════════════════════════════════════════════════════════════════════

const TEXT_TYPES = ['sticky', 'text', 'shape', 'frame'];
const ADD_TYPES = ['sticky', 'text', 'shape', 'frame', 'link'];
const FRAME_STYLE_KEYS = ['corner', 'stroke', 'fill', 'lineStyle'];

class CanvasOps {
    // ref の名前 → id・種類（prototype の無い表 — "__proto__" などの名前も黙って消さない: 2026-12-15 レビュー 8）
    readonly refs: Record<string, string> = Object.create(null);
    private readonly refKinds: Record<string, 'item' | 'edge' | 'layer'> = Object.create(null);
    readonly results: Json[] = [];
    readonly layerNotices: Json[] = [];
    /** 今選んでいるレイヤー（画面の S.activeLayer / activeLayerChosen — 1 回の呼び出しの間だけ。正典 activeLayerIndex が書き換える） */
    private readonly layerState: { activeLayer: string | null; activeLayerChosen: boolean } = { activeLayer: null, activeLayerChosen: false };
    /** note の直下のキャンバスか（Notes の画面と同じ写し先・台帳の戻し — noteCanvasPasteTarget）。ほかは VS Code のキャンバスのエディタと同じ */
    private readonly inRoot: boolean;
    private readonly imageDir: string;
    private readonly fileDir: string;

    /**
     * env.root = 書く note（dryRun では写し）・env.realRoot = 本物の note（place で登録した note の canvas・添付を見分けるとき、dryRun でも本物の
     * 台帳を数える）
     */
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    constructor(private readonly doc: any, private readonly env: { canvasPath: string; root: string; realRoot: string; ctx: WriteCtx }) {
        // 画像・ファイルの置き場: note の直下のキャンバス = note の images/・files/（Notes の notesResolveCanvasPastePaths）、ほか = .out 単体の
        // 添付と同じ規則（VS Code のキャンバスのエディタ — canvasProvider の getImageDirPath / getFileDirPath）
        this.inRoot = path.resolve(path.dirname(env.canvasPath)) === path.resolve(env.root);
        this.imageDir = this.inRoot ? resolveMdImagesDir(env.root) : resolveImagesDir(env.canvasPath);
        this.fileDir = this.inRoot ? resolveMdFilesDir(env.root) : resolveFilesDir(env.canvasPath);
    }

    async apply(op: CanvasOp, i: number): Promise<void> {
        switch (op.op) {
            case 'add': return this.add(op, i);
            case 'place': return this.place(op, i);
            case 'update': return this.update(op, i);
            case 'move': return this.move(op, i);
            case 'resize': return this.resize(op, i);
            case 'remove': return this.remove(op, i);
            case 'order': return this.order(op, i);
            case 'copy': return this.copy(op, i);
            case 'connect': return this.connect(op, i);
            case 'update-edge': return this.updateEdge(op, i);
            case 'set-end': return this.setEnd(op, i);
            case 'bend': return this.bend(op, i);
            case 'reverse': return this.reverse(op, i);
            case 'add-layer': return this.addLayer(op, i);
            case 'update-layer': return this.updateLayer(op, i);
            case 'remove-layer': return this.removeLayer(op, i);
            case 'to-layer': return this.toLayer(op, i);
            case 'icon-to-frame': return this.iconToFrame(op, i);
            case 'align': return this.align(op, i);
            case 'distribute': return this.distribute(op, i);
        }
        throw new ToolError('INVALID', `知らない op です: ${String(op.op)}`);
    }

    // ── 画面の 1 歩（正典 applyChange — 今のレイヤーへ入れる・線の端の決め直し） ──

    private step<T>(fn: () => T, i: number): T {
        const r = CM.applyChange(this.doc, fn, this.layerState);
        const ad = r.adopted;
        if (ad && (ad.shown || ad.unlocked)) {
            const name: string = CM.layerDisplayName(ad.layer, ad.index);   // 画面の知らせと同じ名前の決め方（言語は英語の既定 — Layer n）
            this.layerNotices.push({
                opIndex: i, layerId: ad.layer.id, name, shown: ad.shown, unlocked: ad.unlocked,
                message: `レイヤー「${name}」を${ad.shown && ad.unlocked ? '表示に戻してロックを外しました' : ad.shown ? '表示に戻しました' : 'ロックを外しました'}（置いたものが見えて選べるように — 画面で選んだレイヤーに置くのと同じ）`,
            });
        }
        return r.value as T;
    }

    // ── id・ref ──

    private resolveRef(v: unknown, kind: 'item' | 'edge' | 'layer', what: string): string {
        if (typeof v !== 'string') { throw new ToolError('INVALID', `${what} は文字の id か "$ref" です`); }
        if (v.startsWith('$') && v.length > 1) {
            const name = v.slice(1);
            if (Object.prototype.hasOwnProperty.call(this.refs, name)) {
                if (this.refKinds[name] !== kind) { throw new ToolError('INVALID', `${what}「${v}」は ${this.refKinds[name]} の ref です（${kind} を指してください）`); }
                return this.refs[name];
            }
            // 前の op の ref でなければ、"$" で始まる id そのもの（外の道具が付けた id）として探す
            const lit = kind === 'item' ? CM.findItem(this.doc, v) : kind === 'edge' ? CM.findEdge(this.doc, v) : this.findLayer(v);
            if (!lit) { throw new ToolError('NOT_FOUND', `${what}「${v}」: その ref はまだありません（ref はその op より前の op で付けたものだけ指せる）`, { ref: v }); }
        }
        return v;
    }

    private setRef(name: unknown, kind: 'item' | 'edge' | 'layer', id: string): void {
        if (typeof name !== 'string' || !name) { return; }
        this.refs[name] = id;
        this.refKinds[name] = kind;
    }

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    private findLayer(id: string): any {
        return Array.isArray(this.doc.layers) ? this.doc.layers.find((l: Json) => l && l.id === id) || null : null;
    }

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    private item(v: unknown, what = 'id'): any {
        const id = this.resolveRef(v, 'item', what);
        const it = CM.findItem(this.doc, id);
        if (!it) { throw new ToolError('NOT_FOUND', `${what}: item「${id}」がこのキャンバスにありません（fractal_get の canvas.items の id）`, { id }); }
        return it;
    }

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    private edge(v: unknown, what = 'id'): any {
        const id = this.resolveRef(v, 'edge', what);
        const e = CM.findEdge(this.doc, id);
        if (!e) { throw new ToolError('NOT_FOUND', `${what}: 線「${id}」がこのキャンバスにありません（fractal_get の canvas.edges の id）`, { id }); }
        return e;
    }

    private itemIds(list: unknown, what: string): string[] {
        return this.uniq((Array.isArray(list) ? list : []).map((v) => this.item(v, what).id));
    }

    private edgeIds(list: unknown, what: string): string[] {
        return this.uniq((Array.isArray(list) ? list : []).map((v) => this.edge(v, what).id));
    }

    private uniq(ids: string[]): string[] { return [...new Set(ids)]; }

    /** レイヤーの id（'' = 一番奥の既定のレイヤー・"$ref"）。無ければ NOT_FOUND */
    private layerId(v: unknown, what: string): string {
        if (v === '') { return ''; }
        const id = this.resolveRef(v, 'layer', what);
        if (CM.layerInfo(this.doc).index[id] === undefined) {
            throw new ToolError('NOT_FOUND', `${what}: レイヤー「${id}」がありません（fractal_get の canvas.layers の id。"" = 一番奥のレイヤー）`, { id });
        }
        return id;
    }

    /**
     * layer を付けた op: 画面で一覧のそのレイヤーを選ぶのと同じ（正典 chooseActiveLayer — 画面の setActiveLayer も同じ関数。非表示・ロックなら
     * 置くときに戻す。その後の op の既定もそれ）
     */
    private chooseLayer(v: unknown): void {
        if (v === undefined) { return; }
        CM.chooseActiveLayer(CM.layerInfo(this.doc), this.layerState, this.layerId(v, 'layer'));
    }

    // ── 値の検査 ──

    private color(v: unknown, what: string, allowNone = false): string {
        const s = String(v);
        if (allowNone && s === 'none') { return s; }
        if (/^#[0-9a-f]{6}$/i.test(s) || PALETTE.indexOf(s) >= 0) { return s; }
        throw new ToolError('INVALID', `${what} は色の名前（${PALETTE.join(' ')}）か #rrggbb にしてください${allowNone ? '（"none" = 線なし / 透明）' : ''}: ${JSON.stringify(v)}`);
    }

    private size(v: unknown, what: string): number {
        const n = Number(v);
        if (!Number.isFinite(n) || n <= 0) { throw new ToolError('INVALID', `${what} は 0 より大きい数にしてください（${JSON.stringify(v)}）`); }
        if (n > MAX_CANVAS_SIZE) { throw new ToolError('INVALID', `${what} は ${MAX_CANVAS_SIZE} world px までです（${JSON.stringify(v)} — 画面で作れる大きさ）`, { max: MAX_CANVAS_SIZE }); }
        return n;
    }

    /** 座標・ずらし（world px — ±MAX_CANVAS_COORD。画面で作れる範囲 — レビュー 7） */
    private coord(v: unknown, what: string): number {
        const n = Number(v);
        if (!Number.isFinite(n) || Math.abs(n) > MAX_CANVAS_COORD) {
            throw new ToolError('INVALID', `${what} は -${MAX_CANVAS_COORD}〜${MAX_CANVAS_COORD} の数（world px）にしてください（${JSON.stringify(v)} — 画面で作れる範囲）`, { max: MAX_CANVAS_COORD });
        }
        return n;
    }

    /** 点 {x, y}（座標 — coord） */
    private point(v: unknown, what: string): Pt {
        const p = v as Pt;
        return { x: this.coord(p && p.x, `${what}.x`), y: this.coord(p && p.y, `${what}.y`) };
    }

    /** 文字の欄（max 字まで — 付箋などの文字は MAX_CANVAS_TEXT・レイヤーの名前は MAX_CANVAS_NAME。レビュー 7） */
    private text(v: unknown, what: string, max = MAX_CANVAS_TEXT): string {
        const s = String(v);
        if (s.length > max) { throw new ToolError('INVALID', `${what} は ${max} 字までです（${s.length} 字）`, { max, length: s.length }); }
        return s;
    }

    /** リンクカードの link: In-App リンク（fractal://）だけ（正典 parseFractalLink で読めるもの。画面も fractal:// だけを開く — D6 / L-20261202-content-links-open-external） */
    private fractalLink(v: unknown): string {
        const s = String(v ?? '').trim();
        let parsed: unknown = null;
        if (/^fractal:\/\//i.test(s)) { try { parsed = InAppLink.parseFractalLink(s); } catch { parsed = null; } }
        if (!parsed) {
            throw new ToolError('INVALID', `リンクカードの link は Fractal の In-App リンク（fractal://note/…）だけです（画面も fractal:// だけを開く — web の URL・file:// などのカードは「見つかりません」になり開けない）。web の URL は付箋の text に書くか、note の項目なら target で指してください: ${JSON.stringify(v)}`);
        }
        return s;
    }

    /**
     * リンクカードの先（note の項目）→ In-App リンク（画面の「リンクを置く」の候補 — 正典 listCanvasLinkCandidates — にあるもの）。
     * target = ツリーの項目（md・.out・キャンバス・添付）の id / 題 / 絶対パス、または page md・md のサブページの絶対パス
     */
    private linkForTarget(target: unknown, match: MatchMode | undefined): string {
        const t = String(target ?? '');
        if (!t) { throw new ToolError('INVALID', 'target が空です'); }
        const root = this.env.root;
        const folder = path.basename(root);
        const candidates = new Set(listCanvasLinkCandidates(root, { excludePath: this.env.canvasPath }).map((c) => c.url));
        const pick = (url: string | null): string | null => (url && candidates.has(url) ? url : null);
        const ref = path.isAbsolute(t) ? this.env.ctx.p(t) : t;
        let treeErr: unknown = null;
        try {
            const it = resolveTreeItem(readStructure(root), ref, { match, what: 'target', types: ['md', 'out', 'canvas', 'file'] });
            const url = it.type === 'md' ? InAppLink.buildMdLink(folder, it.id) : it.type === 'out' ? InAppLink.buildOutLink(folder, it.id)
                : it.type === 'canvas' ? InAppLink.buildCanvasLink(folder, it.id) : InAppLink.buildFileLink(folder, it.id);
            const ok = pick(url);
            if (ok) { return ok; }
            if (it.type === 'canvas') { throw new ToolError('INVALID', 'リンクカードの先にこのキャンバス自身は置けません（画面の「リンクを置く」と同じ）'); }
        } catch (e) {
            if (e instanceof ToolError && e.code === 'INVALID') { throw e; }
            treeErr = e;
        }
        if (path.isAbsolute(ref) && /\.(md|markdown)$/i.test(ref)) {
            // page md（.out のノードのページ）・md のサブページ（ツリーの md の [[ ]] の先）
            const owner = findMdOwner(root, ref);
            if (owner.kind === 'page' && owner.outPath) {
                const ok = pick(InAppLink.buildPageLink(folder, path.basename(owner.outPath, '.out'), path.basename(ref).replace(/\.(md|markdown)$/i, '')));
                if (ok) { return ok; }
            }
            const rel = path.relative(root, ref).split(path.sep).join('/').replace(/\.md$/i, '');
            const ok = pick(InAppLink.buildMdLink(folder, rel));
            if (ok) { return ok; }
        }
        if (treeErr) { throw treeErr; }
        throw new ToolError('NOT_FOUND', `target「${t}」は、この note のリンクを置ける項目（ツリーの md・.out・キャンバス・添付と、.out の page・md のサブページ）にありません`, { target: t });
    }

    private shape(v: unknown): string {
        if (CM.SHAPES.indexOf(v) < 0) { throw new ToolError('INVALID', `shape は ${CM.SHAPES.join(' / ')} のどれかです: ${JSON.stringify(v)}`); }
        return String(v);
    }

    /** item の種類が持つ欄か（画面でその種類に出す操作 — 持たない欄は INVALID。黙って捨てない） */
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    private needType(op: CanvasOp, key: string, it: any, types: string[], extra = ''): void {
        if (op[key] === undefined) { return; }
        if (types.indexOf(it.type) < 0) {
            throw new ToolError('INVALID', `${key} は ${types.join(' / ')} の item の欄です（「${it.id}」は ${it.type}）${extra}`);
        }
    }

    // ── item ──

    /**
     * add — 画面の placeNewItem と同じ正典 placeItem（フレームは並びの一番奥・実行中の箱は近くの生存線の点線に吸い付く — 倍率 100% の
     * ACTIVATION_SNAP_PX。1 回の 1 歩 — 今のレイヤーへは applyChange）
     */
    private async add(op: CanvasOp, i: number): Promise<void> {
        const type = String(op.type);
        if (ADD_TYPES.indexOf(type) < 0) {
            throw new ToolError('INVALID', `add の type は ${ADD_TYPES.join(' / ')} です（画像・ファイルのカードは place で置く）: ${JSON.stringify(op.type)}`);
        }
        const fake = { id: '(new)', type };
        this.needType(op, 'text', fake, TEXT_TYPES);
        this.needType(op, 'color', fake, ['sticky', 'shape', 'frame']);
        this.needType(op, 'shape', fake, ['shape']);
        this.needType(op, 'link', fake, ['link']);
        this.needType(op, 'target', fake, ['link']);
        for (const k of FRAME_STYLE_KEYS) { this.needType(op, k, fake, ['frame']); }
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const props: any = { x: this.coord(op.x, 'x'), y: this.coord(op.y, 'y') };
        if (op.w !== undefined) { props.w = this.size(op.w, 'w'); }
        if (op.h !== undefined) { props.h = this.size(op.h, 'h'); }
        if (op.text !== undefined) { props.text = this.text(op.text, 'text'); }
        if (op.shape !== undefined) { props.shape = this.shape(op.shape); }
        if (op.attributes !== undefined || op.operations !== undefined) {
            if (type !== 'shape' || props.shape !== 'uml-class') { throw new ToolError('INVALID', 'attributes / operations は shape: "uml-class"（クラス）の区画です'); }
            props.sections = [String(op.text ?? ''), this.text(op.attributes ?? '', 'attributes'), this.text(op.operations ?? '', 'operations')];
        }
        if (op.color !== undefined) { props.color = this.color(op.color, 'color'); }
        if (type === 'frame') {
            for (const k of FRAME_STYLE_KEYS) {
                if (op[k] === undefined) { continue; }
                props[k] = k === 'corner' || k === 'lineStyle' ? String(op[k]) : this.color(op[k], k, true);
            }
        }
        if (type === 'link') {
            if ((op.link === undefined) === (op.target === undefined)) { throw new ToolError('INVALID', 'リンクカードには link（fractal://…）か target（note の項目）のどちらか 1 つが要ります'); }
            props.link = op.link !== undefined ? this.fractalLink(op.link) : this.linkForTarget(op.target, op.match);
        }
        this.chooseLayer(op.layer);
        const it = this.step(() => CM.placeItem(this.doc, type, props), i);
        this.setRef(op.ref, 'item', it.id);
        this.results.push({ op: 'add', index: i, id: it.id, type: it.type, x: it.x, y: it.y, w: it.w, h: it.h, ...(it.layer ? { layer: it.layer } : {}) });
    }

    /**
     * place — 画面にファイルのパスを貼る・落とすのと同じ（正典 resolveCanvasPastePaths: 画像 → images/（20MB まで・中身が画像のもの）、ほかの
     * ファイル → files/（50MB まで）、登録した note の md・.out → リンクカード。フォルダ・FIFO・名前と違う種類の実体の symlink・登録した note の
     * キャンバス / ツリーの添付は置かない）→ その item を足す（画面の addImageItems / addFileCards / addLinkCards と同じ 1 歩 — 正典 placeItem）。
     * 引数も画面の host と同じ（2026-12-15 レビュー 9）: 引く note はどのファイルでも「この note + 登録した note」（Notes の canvasNoteFolders —
     * 別の note の canvas・添付を写さない）、note の直下のキャンバスの写し先と台帳の戻しは Notes と同じ正典 noteCanvasPasteTarget（台帳から外れた
     * キャンバスは戻してから写す・戻せなければ写さない）。秘密の置き場（~/.ssh・.env など）のファイルは写さない（レビュー 11 — fractal_attach と同じ
     * 関数）。画像の大きさは画面と同じ正典 imageItemSize（元の大きさ — 写した画像の頭から読む: imageNaturalSize）
     */
    private async place(op: CanvasOp, i: number): Promise<void> {
        const src = requireAbs(op.path, 'path');
        let st: fs.Stats;
        try { st = fs.statSync(src); } catch { throw new ToolError('NOT_FOUND', `ファイルが見つかりません: ${src}`, { path: src }); }
        if (!st.isFile()) { throw new ToolError('INVALID', `普通のファイルではないので置きません（フォルダ・FIFO など）: ${src}`, { path: src }); }
        assertNotSecretPath(src, 'path');
        const ext = path.extname(src).toLowerCase();
        const linkish = ext === '.md' || ext === '.out';
        // 引く note: この note（dryRun では写し — md・.out はそのパスで引く）と、本物のこの note・登録した note（ほかのファイルは本物のパスの
        // まま — 写しの画像・添付は中身の無いファイル）
        const provider = getRegisteredNotesProvider();
        let reg: string[] = [];
        try { reg = provider ? Array.from(await provider()) : []; } catch { reg = []; }
        const folders: string[] = [];
        for (const f of [this.env.root, this.env.realRoot, ...reg]) {
            if (!folders.some((x) => path.resolve(x) === path.resolve(f))) { folders.push(f); }
        }
        assertInside(this.env.root, this.imageDir, '画像の置き場');
        assertInside(this.env.root, this.fileDir, 'ファイルの置き場');
        const target: CanvasPasteImageTarget = this.inRoot
            ? noteCanvasPasteTarget(openFm(this.env.root), this.env.canvasPath)
            : { canvasPath: this.env.canvasPath, imageDir: this.imageDir, fileDir: this.fileDir };
        const [r]: CanvasPathLink[] = resolveCanvasPastePaths(folders, [linkish ? this.env.ctx.p(src) : src], target);
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const props: any = { x: this.coord(op.x, 'x'), y: this.coord(op.y, 'y') };
        if (op.w !== undefined) { props.w = this.size(op.w, 'w'); }
        if (op.h !== undefined) { props.h = this.size(op.h, 'h'); }
        let type: string;
        if (r && typeof r.link === 'string' && r.link) {
            type = 'link'; props.link = r.link;
        } else if (r && r.imageSrc) {
            type = 'image'; props.src = r.imageSrc;
            // 大きさ: 画面と同じ正典 imageItemSize（画面は読み込んだ画像の naturalWidth / naturalHeight、ここは写した画像の頭から同じ値を読む —
            // imageNaturalSize。読めない形は既定の 240 × 180）。渡した w・h はそのまま
            if (props.w === undefined || props.h === undefined) {
                const s = CM.imageItemSize(...naturalSizeOf(path.resolve(path.dirname(this.env.canvasPath), r.imageSrc)));
                if (props.w === undefined) { props.w = s.w; }
                if (props.h === undefined) { props.h = s.h; }
            }
        } else if (r && r.fileSrc) {
            type = 'file'; props.src = r.fileSrc; props.name = r.fileName ?? path.basename(src); props.size = r.fileSize;
        } else if (r && (r.imageError || r.fileError)) {
            const err = r.imageError || r.fileError;
            const why = r.imageError === 'too-large' ? '画像が大きすぎます（20MB まで）' : r.fileError === 'too-large' ? 'ファイルが大きすぎます（50MB まで）'
                : err === 'not-registered' ? 'このキャンバスは note の台帳に無く、戻せないので写しません（画面の貼り付けと同じ — 台帳を直してから）'
                    : err === 'read-failed' ? '読めませんでした' : '書けませんでした';
            const code = r.imageError === 'too-large' || r.fileError === 'too-large' || err === 'not-registered' ? 'INVALID' : 'FAILED';
            throw new ToolError(code, `${why}: ${src}`, { path: src, error: err });
        } else {
            throw new ToolError('INVALID', `このファイルはキャンバスに置けません（名前と違う種類の実体を指す symlink・登録した note のキャンバス / ツリーの添付など — 画面の貼り付けでも文字になる）。キャンバス・添付へのリンクは add の type: "link" と target で: ${src}`, { path: src });
        }
        this.chooseLayer(op.layer);
        const it = this.step(() => CM.placeItem(this.doc, type, props), i);
        this.setRef(op.ref, 'item', it.id);
        this.results.push({ op: 'place', index: i, id: it.id, type, ...(props.src ? { src: props.src } : {}), ...(props.link ? { link: props.link } : {}), x: it.x, y: it.y, w: it.w, h: it.h });
    }

    /**
     * update — 中身の欄（画面の文字の編集・色・形・クラスの区画・アイコンの名前・リンク・フレームの見た目）。位置・大きさは move / resize。
     * 知らない種類の item は中身を変えない（画面と同じ — 動かす・消す・重なり順・レイヤーだけ）。その種類が持たない欄は INVALID
     */
    private async update(op: CanvasOp, i: number): Promise<void> {
        const it = this.item(op.id);
        if (!CM.isKnownItemType(it.type)) {
            throw new ToolError('INVALID', `「${it.id}」はこの版が知らない種類の item（${String(it.type)}）なので中身は変えません（move・remove・order・to-layer はできる）`);
        }
        this.needType(op, 'text', it, TEXT_TYPES);
        this.needType(op, 'color', it, ['sticky', 'shape', 'frame']);
        this.needType(op, 'shape', it, ['shape']);
        this.needType(op, 'label', it, ['image']);
        this.needType(op, 'link', it, ['link']);
        this.needType(op, 'target', it, ['link']);
        for (const k of [...FRAME_STYLE_KEYS, 'icon']) { this.needType(op, k, it, ['frame']); }
        if (op.label !== undefined && !CM.isIconImage(it)) { throw new ToolError('INVALID', `label はアイコン（アイコン集から置いた・名前つきの画像）の名前です（「${it.id}」はふつうの画像）`); }
        if (op.link !== undefined && op.target !== undefined) { throw new ToolError('INVALID', 'link と target はどちらか 1 つ'); }
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const patch: any = {};
        if (op.shape !== undefined) { patch.shape = this.shape(op.shape); }
        if (op.text !== undefined) { patch.text = this.text(op.text, 'text'); }
        if (op.color !== undefined && it.type !== 'frame') { patch.color = this.color(op.color, 'color'); }
        if (op.label !== undefined) { patch.label = this.text(op.label, 'label'); }
        for (const k of ['attributes', 'operations']) { if (op[k] !== undefined) { this.text(op[k], k); } }
        if (op.link !== undefined) { patch.link = this.fractalLink(op.link); }
        if (op.target !== undefined) { patch.link = this.linkForTarget(op.target, op.match); }
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const frame: any = {};
        if (it.type === 'frame') {
            if (op.color !== undefined) { frame.color = op.color === null ? null : this.color(op.color, 'color'); }
            for (const k of FRAME_STYLE_KEYS) {
                if (op[k] === undefined) { continue; }
                frame[k] = op[k] === null ? null : (k === 'corner' || k === 'lineStyle' ? String(op[k]) : this.color(op[k], k, true));
            }
            if (op.icon !== undefined) { frame.icon = null; }   // 角のアイコンを外す（画像のファイルは消さない — 画面と同じ）
        }
        const sectionsOf = (k: 'attributes' | 'operations') => op[k] !== undefined;
        if (sectionsOf('attributes') || sectionsOf('operations')) {
            const shapeAfter = patch.shape ?? it.shape;
            if (it.type !== 'shape' || shapeAfter !== 'uml-class') { throw new ToolError('INVALID', 'attributes / operations は shape: "uml-class"（クラス）の区画です'); }
        }
        if (!Object.keys(patch).length && !Object.keys(frame).length && !sectionsOf('attributes') && !sectionsOf('operations')) {
            throw new ToolError('INVALID', 'update に変える欄がありません');
        }
        this.step(() => {
            if (Object.keys(patch).length) { CM.updateItem(this.doc, it.id, patch); }
            // 画面のクラスの区画の編集（setClassSection — 名前は text）
            for (const [k, idx] of [['attributes', 1], ['operations', 2]] as const) {
                if (op[k] === undefined) { continue; }
                if (!CM.isEditableClassSection(CM.findItem(this.doc, it.id), idx)) {
                    throw new ToolError('INVALID', `このクラスの ${k} の区画はこの版が書けない形です（新しい版の形 — 中身は残す）`);
                }
                CM.setClassSection(this.doc, it.id, idx, String(op[k]));
            }
            // 画面の浮くパネルのフレームの見た目（setFrameStyle）
            if (Object.keys(frame).length) { CM.setFrameStyle(this.doc, [it.id], frame); }
        }, i);
        this.results.push({ op: 'update', index: i, id: it.id });
    }

    /**
     * move — 画面の矢印キーで動かすのと同じ正典 moveSelection（canvas.js moveByKey も同じ関数）: 動かすもの（movingItemIds — フレームの中身・
     * 生存線の実行中の箱・movingEdgeIds — 点の端を持つ線・フレームの中の自由な線。非表示・ロックのレイヤーのものは入れない）を動かし、線に付いた
     * 端を動かす前から決め直す
     */
    private async move(op: CanvasOp, i: number): Promise<void> {
        const ids = this.itemIds(op.ids, 'ids');
        const eids = this.edgeIds(op.edges, 'edges');
        if (!ids.length && !eids.length) { throw new ToolError('INVALID', 'move には ids（item）か edges（点の端を持つ線）が要ります'); }
        let dx: number, dy: number;
        if (op.x !== undefined || op.y !== undefined) {
            if (op.dx !== undefined || op.dy !== undefined) { throw new ToolError('INVALID', 'move は dx・dy か x・y のどちらか（x・y は ids の 1 つめの左上の行き先）'); }
            if (ids.length < 1) { throw new ToolError('INVALID', 'x・y で動かすときは ids を 1 つ以上（1 つめの左上をそこへ — ほかは同じだけ動く）'); }
            const first = CM.findItem(this.doc, ids[0]);
            dx = op.x !== undefined ? this.coord(this.coord(op.x, 'x') - first.x, 'x までの動き') : 0;
            dy = op.y !== undefined ? this.coord(this.coord(op.y, 'y') - first.y, 'y までの動き') : 0;
        } else {
            dx = this.coord(op.dx ?? 0, 'dx');
            dy = this.coord(op.dy ?? 0, 'dy');
        }
        const mv = CM.moveSelection(this.doc, ids, eids, dx, dy);
        this.results.push({ op: 'move', index: i, dx, dy, items: mv.items, edges: mv.edges });
    }

    /**
     * resize — 画面の四隅のハンドル（canvas.js の resize のドラッグ）と同じ正典 beginResize / resizeTo: 生存線は付いた線の端を world の同じ高さ・
     * 付いている実行中の箱を点線の上に、点線に付いた実行中の箱は真ん中を点線の上に、ほかは updateItem。線に付いた端は変える前から決め直す
     */
    private async resize(op: CanvasOp, i: number): Promise<void> {
        const it = this.item(op.id);
        if (!CM.isKnownItemType(it.type)) { throw new ToolError('INVALID', `「${it.id}」はこの版が知らない種類の item なので大きさは変えません（move はできる）`); }
        if (op.x === undefined && op.y === undefined && op.w === undefined && op.h === undefined) { throw new ToolError('INVALID', 'resize には x・y・w・h のどれかが要ります'); }
        const box = {
            x: op.x !== undefined ? this.coord(op.x, 'x') : it.x, y: op.y !== undefined ? this.coord(op.y, 'y') : it.y,
            w: op.w !== undefined ? this.size(op.w, 'w') : it.w, h: op.h !== undefined ? this.size(op.h, 'h') : it.h,
        };
        // 画面のハンドルで作れる箱に（正典 fitResizeBox — 最小の大きさ 20（元がもっと小さければ元の大きさ）・整数に丸める — 2026-12-15 レビュー 6）
        const rs = CM.beginResize(this.doc, it.id);
        CM.resizeTo(this.doc, rs, CM.fitResizeBox(rs.orig, box));
        const now = CM.findItem(this.doc, it.id);
        this.results.push({ op: 'resize', index: i, id: it.id, x: now.x, y: now.y, w: now.w, h: now.h });
    }

    /**
     * remove — 画面の Delete（canvas.js deleteSelection）と同じ正典 removeSelection: 線を消し、item を消す（付いていた線も消える。片方が点の線と、
     * 消す item に付いた非表示・ロックのレイヤーの線は点の端にして残す）。画像・ファイルの実体は消さない
     */
    private async remove(op: CanvasOp, i: number): Promise<void> {
        const ids = this.itemIds(op.ids, 'ids');
        const eids = this.edgeIds(op.edges, 'edges');
        if (!ids.length && !eids.length) { throw new ToolError('INVALID', 'remove には ids（item）か edges（線）が要ります'); }
        const beforeEdges = new Set<string>(this.doc.edges.map((e: Json) => String(e.id)));
        const r: { kept: string[] } = this.step(() => CM.removeSelection(this.doc, ids, eids), i);
        const left = new Set<string>(this.doc.edges.map((e: Json) => String(e.id)));
        this.results.push({ op: 'remove', index: i, items: ids, edges: [...beforeEdges].filter((id) => !left.has(id)), ...(r.kept.length ? { keptEdges: r.kept } : {}) });
    }

    /**
     * order — 画面の重なり順（canvas.js runZOrder）と同じ正典 zOrderTargetIds / zOrderChanges / applyZOrder: フレームは動かさない（フレームの上下は
     * いつも自動）。見た目が変わらないときは何もしない
     */
    private async order(op: CanvasOp, i: number): Promise<void> {
        const ids = this.itemIds(op.ids, 'ids');
        if (!ids.length) { throw new ToolError('INVALID', 'order には ids が要ります'); }
        const to = String(op.to);
        if (CM.Z_ORDER_OPS.indexOf(to) < 0) { throw new ToolError('INVALID', `to は ${CM.Z_ORDER_OPS.join(' / ')} です: ${JSON.stringify(op.to)}`); }
        const targets: string[] = CM.zOrderTargetIds(this.doc, ids);
        const changes = CM.zOrderChanges(this.doc, to, targets);
        if (changes) { this.step(() => CM.applyZOrder(this.doc, to, targets), i); }
        this.results.push({
            op: 'order', index: i, to, items: targets, changed: !!changes,
            ...(targets.length < ids.length ? { note: 'フレームの上下はいつも自動（入れ子は外が下・一部だけ重なるのは小さい方が上）なので動かしません' } : {}),
            ...(!changes && targets.length ? { note: 'もうその並びです（見た目は変わりません）' } : {}),
        });
    }

    /**
     * copy — 画面のコピー・貼り付け（canvas.js copySelection → pasteInternal）と同じ正典 copyFragment（選んだ線の、写さない item に付いた端は
     * その場の点に・非表示・ロックのレイヤーの線は写さない）→ pasteFragment で dx・dy（既定 = 画面の 1 回目の貼り付けと同じ PASTE_OFFSET）ずらして
     * 貼る（1 回の 1 歩 — 貼ったものは今のレイヤーへ）
     */
    private async copy(op: CanvasOp, i: number): Promise<void> {
        const ids = this.itemIds(op.ids, 'ids');
        const eids = this.edgeIds(op.edges, 'edges');
        if (!ids.length && !eids.length) { throw new ToolError('INVALID', 'copy には ids（item）か edges（線）が要ります'); }
        const frag = CM.copyFragment(this.doc, ids, eids);
        const dx = op.dx !== undefined ? this.coord(op.dx, 'dx') : CM.PASTE_OFFSET;
        const dy = op.dy !== undefined ? this.coord(op.dy, 'dy') : CM.PASTE_OFFSET;
        this.chooseLayer(op.layer);
        const pasted: { edges?: string[] } = {};
        const newIds: string[] = this.step(() => CM.pasteFragment(this.doc, frag, dx, dy, pasted), i) || [];
        const map: Record<string, string> = {};
        frag.items.forEach((it: Json, k: number) => { if (newIds[k] !== undefined) { map[String(it.id)] = newIds[k]; } });
        if (op.refs && typeof op.refs === 'object') {
            for (const [from, name] of Object.entries(op.refs)) {
                const src = this.resolveRef(from, 'item', 'refs の鍵');
                if (!map[src]) { throw new ToolError('INVALID', `refs の鍵「${from}」は写した item ではありません（ids に入れたもの）`); }
                this.setRef(name, 'item', map[src]);
            }
        }
        this.results.push({ op: 'copy', index: i, items: map, edges: (pasted.edges || []).filter((id) => !!CM.findEdge(this.doc, id)) });
    }

    // ── 線 ──

    /** 線の端の指定（item の id か点か線に付く所）→ addEdge / setEdgeEnd の形。item・相手の線は選べるものだけ */
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    private end(op: CanvasOp, w: 'from' | 'to'): { item: string | null; point?: Pt; on?: any; anchor?: Pt } {
        const item = op[w], point = op[w + 'Point'], on = op[w + 'On'], anchor = op[w + 'Anchor'];
        const n = [item, point, on].filter((v) => v !== undefined).length;
        if (n !== 1) { throw new ToolError('INVALID', `線の${w === 'from' ? '始点' : '終点'}は ${w}（item の id）・${w}Point（{x, y}）・${w}On（{edge, t} — 線に付く）のどれか 1 つです`); }
        if (anchor !== undefined && item === undefined) { throw new ToolError('INVALID', `${w}Anchor は item に付く端（${w}）の付く位置です`); }
        if (item !== undefined) { return { item: this.item(item, w).id, ...(anchor ? { anchor: { x: Number(anchor.x), y: Number(anchor.y) } } : {}) }; }
        if (point !== undefined) { return { item: null, point: this.point(point, `${w}Point`) }; }
        const tg = this.edge(on.edge, `${w}On.edge`);
        return { item: null, on: { edge: tg.id, t: Number(on.t), ...(on.end ? { end: true } : {}) } };
    }

    /** 線の欄（label・color・矢じり・線の種類・太さ・形）。null は既定に戻す（update-edge だけ） */
    private edgeFields(op: CanvasOp, allowNull: boolean): Json {
        const out: Json = {};
        for (const k of ['label', 'color', 'fromEnd', 'toEnd', 'style', 'width', 'route']) {
            if (op[k] === undefined) { continue; }
            if (op[k] === null) {
                if (!allowNull) { throw new ToolError('INVALID', `${k}: null は update-edge で既定に戻すときだけ`); }
                out[k] = null;
                continue;
            }
            out[k] = k === 'color' ? this.color(op[k], 'color') : k === 'label' ? this.text(op[k], 'label') : String(op[k]);
        }
        return out;
    }

    /** connect — 画面の線を引く・青丸でつなぐ（addEdge — 1 回の 1 歩。新しい線は今のレイヤーへ） */
    private async connect(op: CanvasOp, i: number): Promise<void> {
        const f = this.end(op, 'from'), t = this.end(op, 'to');
        if (f.item && t.item && f.item === t.item) { throw new ToolError('INVALID', '線の両端が同じ item です（自分へのループは作らない — 画面と同じ）'); }
        const props: Json = {
            ...this.edgeFields(op, false),
            ...(f.anchor ? { fromAnchor: f.anchor } : {}), ...(t.anchor ? { toAnchor: t.anchor } : {}),
            ...(f.point ? { fromPoint: f.point } : {}), ...(t.point ? { toPoint: t.point } : {}),
            ...(f.on ? { fromOn: f.on } : {}), ...(t.on ? { toOn: t.on } : {}),
        };
        this.chooseLayer(op.layer);
        const e = this.step(() => CM.addEdge(this.doc, f.item, t.item, props), i);
        if (!e) { throw new ToolError('INVALID', '線を引けませんでした（端の item・線が無い・線に付く所の形が求められない など）'); }
        this.setRef(op.ref, 'edge', e.id);
        this.results.push({ op: 'connect', index: i, id: e.id, from: e.from ?? null, to: e.to ?? null });
    }

    /** update-edge — 画面の線の浮くパネル・右クリック（updateEdge — ラベル・色・矢じり・線の種類・太さ・形） */
    private async updateEdge(op: CanvasOp, i: number): Promise<void> {
        const e = this.edge(op.id);
        const patch = this.edgeFields(op, true);
        if (!Object.keys(patch).length) { throw new ToolError('INVALID', 'update-edge に変える欄がありません'); }
        this.step(() => CM.updateEdge(this.doc, e.id, patch), i);
        this.results.push({ op: 'update-edge', index: i, id: e.id });
    }

    /** set-end — 画面の線の端の丸のドラッグ（setEdgeEnd — item に付け直す・点にする・線に付ける） */
    private async setEnd(op: CanvasOp, i: number): Promise<void> {
        const e = this.edge(op.id);
        const which = op.which === 'from' || op.which === 'to' ? op.which : null;
        if (!which) { throw new ToolError('INVALID', 'which は "from"（始点）か "to"（終点）です'); }
        const n = [op.item, op.point, op.on].filter((v) => v !== undefined).length;
        if (n !== 1) { throw new ToolError('INVALID', 'set-end は item（+ anchor）・point・on のどれか 1 つです'); }
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        let end: any;
        if (op.item !== undefined) { end = { item: this.item(op.item, 'item').id, ...(op.anchor ? { anchor: { x: Number(op.anchor.x), y: Number(op.anchor.y) } } : {}) }; }
        else if (op.point !== undefined) { end = { point: this.point(op.point, 'point') }; }
        else { end = { on: { edge: this.edge(op.on.edge, 'on.edge').id, t: Number(op.on.t), ...(op.on.end ? { end: true } : {}) } }; }
        const r = this.step(() => CM.setEdgeEnd(this.doc, e.id, which, end), i);
        if (!r) { throw new ToolError('INVALID', '線の端を付け替えられませんでした（もう片方の端と同じ item・自分の線・輪になる線・形の求められない線）'); }
        this.results.push({ op: 'set-end', index: i, id: e.id, which });
    }

    /**
     * bend — 画面の線の形（手動 / 自動 — setEdgesManual）と曲がり点（setEdgePoints — 手動の線だけ。点を渡すと手動にしてから）。点は画面で
     * ポインタで置くのと同じく整数に丸める（正典 roundPoint — 2026-12-15 レビュー 6）
     */
    private async bend(op: CanvasOp, i: number): Promise<void> {
        const e = this.edge(op.id);
        if (op.manual === undefined && op.points === undefined) { throw new ToolError('INVALID', 'bend には manual か points が要ります'); }
        if (op.manual === false && op.points !== undefined) { throw new ToolError('INVALID', '曲がり点（points）は手動の線だけです（manual: false と一緒には使えない）'); }
        if (Array.isArray(op.points) && op.points.length > CM.MAX_BEND_POINTS) { throw new ToolError('INVALID', `曲がり点は ${CM.MAX_BEND_POINTS} 個までです`); }
        const pts: Pt[] | undefined = Array.isArray(op.points) ? (op.points as Pt[]).map((p, k) => CM.roundPoint(this.point(p, `points[${k}]`))) : undefined;
        this.step(() => {
            if (op.manual === false) {
                if (CM.isManualEdge(CM.findEdge(this.doc, e.id))) { CM.setEdgesManual(this.doc, [e.id], false); }
                return;
            }
            if (!CM.isManualEdge(CM.findEdge(this.doc, e.id))) {
                const r = CM.setEdgesManual(this.doc, [e.id], true);
                if (!r[0]) { throw new ToolError('INVALID', 'この線は手動にできません（曲がり点の欄がこの版の知らない形）'); }
            }
            if (pts !== undefined && !CM.setEdgePoints(this.doc, e.id, pts)) {
                throw new ToolError('INVALID', '曲がり点を書けませんでした（{x, y} の並び）');
            }
        }, i);
        this.results.push({ op: 'bend', index: i, id: e.id, manual: CM.isManualEdge(CM.findEdge(this.doc, e.id)) });
    }

    /** reverse — 画面の「向きを反対に」（reverseEdges） */
    private async reverse(op: CanvasOp, i: number): Promise<void> {
        const eids = this.edgeIds(op.edges, 'edges');
        if (!eids.length) { throw new ToolError('INVALID', 'reverse には edges が要ります'); }
        this.step(() => CM.reverseEdges(this.doc, eids), i);
        this.results.push({ op: 'reverse', index: i, edges: eids });
    }

    // ── レイヤー（画面の右の一覧と同じ正典 addLayerOnList・…OnList — 暗黙の既定のレイヤーを先に 1 枚にしてから: layerListChange。1 回の 1 歩）。
    //    既定の名前は画面と同じ決め方（nextLayerName）だが、言語は分からないので英語の形（LAYER_NAME_TEMPLATE — Layer n。合わせるなら name を渡す）

    /** add-layer — 画面の一覧の「+」（今選んでいるレイヤーのすぐ手前に「Layer n」— 足したレイヤーを選ぶ = その後の op の既定のレイヤー） */
    private async addLayer(op: CanvasOp, i: number): Promise<void> {
        const name = op.name !== undefined ? this.text(op.name, 'name', MAX_CANVAS_NAME).trim() : '';
        const above = op.above !== undefined ? this.layerId(op.above, 'above') : undefined;
        const l = this.step(() => CM.addLayerOnList(this.doc, this.layerState, { name, above }), i);
        this.setRef(op.ref, 'layer', l.id);
        this.results.push({ op: 'add-layer', index: i, id: l.id, name: l.name });
    }

    /** update-layer — 画面の一覧の名前の変更・目（表示 / 非表示）・鍵（ロック）・並べ替え（index — 0 = 一番奥）を 1 回の 1 歩で */
    private async updateLayer(op: CanvasOp, i: number): Promise<void> {
        const id = this.layerId(op.id, 'id');
        if (op.name === undefined && op.visible === undefined && op.locked === undefined && op.index === undefined) { throw new ToolError('INVALID', 'update-layer に変える欄がありません（name・visible・locked・index）'); }
        const n = CM.layerInfo(this.doc).list.length;
        if (op.index !== undefined && (!Number.isInteger(op.index) || op.index < 0 || op.index >= n)) {
            throw new ToolError('INVALID', `index は 0（一番奥）〜 ${n - 1}（一番手前）の整数です: ${JSON.stringify(op.index)}`);
        }
        const name = op.name !== undefined ? this.text(op.name, 'name', MAX_CANVAS_NAME).trim() : undefined;
        if (name !== undefined && !name) { throw new ToolError('INVALID', 'name が空です'); }
        // 目・鍵: 今選んでいるレイヤーのわざわざ選んだ印は先に外す（画面の toggleLayerVisible / Locked と同じ順 — 正典 releaseChosenLayer）
        if (op.visible !== undefined || op.locked !== undefined) { CM.releaseChosenLayer(this.doc, this.layerState, id); }
        this.step(() => {
            if (name !== undefined) { CM.renameLayerOnList(this.doc, this.layerState, id, name); }
            if (op.visible !== undefined) { CM.setLayerVisibleOnList(this.doc, this.layerState, id, !!op.visible); }
            if (op.locked !== undefined) { CM.setLayerLockedOnList(this.doc, this.layerState, id, !!op.locked); }
            if (op.index !== undefined) { CM.moveLayerOnList(this.doc, this.layerState, id, op.index); }
        }, i);
        this.results.push({ op: 'update-layer', index: i, id: id === '' ? this.doc.layers[0].id : id });
    }

    /** remove-layer — 画面の一覧の「レイヤーを消す」（正典 removeLayerOnList — 中身は 1 つ奥のレイヤーへ。1 枚だけなら消せない） */
    private async removeLayer(op: CanvasOp, i: number): Promise<void> {
        const id = this.layerId(op.id, 'id');
        if (CM.layerInfo(this.doc).list.length < 2) { throw new ToolError('INVALID', 'レイヤーが 1 枚だけなので消せません（画面と同じ）'); }
        const t = this.step(() => CM.removeLayerOnList(this.doc, this.layerState, id), i);
        this.results.push({ op: 'remove-layer', index: i, id, movedTo: t ? t.id : null });
    }

    /**
     * to-layer — 画面の右クリック・浮くパネルの「レイヤーへ移す」と同じ正典 moveSelectionToLayer（canvas.js moveSelectionToLayer も同じ関数）:
     * 両端とも移す item に付いた線（選べるもの）も一緒に移す（item は移した先の一番手前へ・フレームは一番奥へ・もうそのレイヤーにあるものはそのまま）
     */
    private async toLayer(op: CanvasOp, i: number): Promise<void> {
        const layer = this.layerId(op.layer, 'layer');
        const ids = this.itemIds(op.ids, 'ids');
        const eids = this.edgeIds(op.edges, 'edges');
        if (!ids.length && !eids.length) { throw new ToolError('INVALID', 'to-layer には ids（item）か edges（線）が要ります'); }
        const r: { count: number; edgeIds: string[] } = this.step(() => CM.moveSelectionToLayer(this.doc, ids, eids, layer), i);
        this.results.push({ op: 'to-layer', index: i, layer, items: ids, edges: r.edgeIds, changed: r.count });
    }

    // ── フレーム ──

    /**
     * icon-to-frame — 画面のアイコンの「フレームにする」（canvas.js finishIconFrames）と同じ正典 iconsToFrames: 手前のアイコンから順に iconToFrame
     * （直角・実線・400 × 300・角のアイコン・同じ id・そのレイヤーの一番奥）。色は color を渡せばそれ、渡さなければ画面と同じくアイコンの画像の
     * いちばん多い色（2026-12-17: 前は MCP では求めず既定の色だった — fractal_diagram のアイコンフレームと同じ、正典 readCanvasExportImages で note の中の
     * 画像だけを読み、resvg で画素にして正典 dominantColorOfPixels で数える: canvas-png の iconDominantColor）。読めない・色が取れなければ既定の色
     * （画面で色が取れなかったときと同じ）
     */
    private async iconToFrame(op: CanvasOp, i: number): Promise<void> {
        const ids = this.itemIds(op.ids, 'ids');
        if (!ids.length) { throw new ToolError('INVALID', 'icon-to-frame には ids が要ります'); }
        for (const id of ids) {
            if (!CM.isIconImage(CM.findItem(this.doc, id))) { throw new ToolError('INVALID', `「${id}」はアイコン（アイコン集から置いた・名前つきの画像）ではありません`); }
        }
        const color = op.color !== undefined ? this.color(op.color, 'color') : null;
        const colors = color ? null : await this.iconColors(ids);
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const done: string[] = this.step(() => CM.iconsToFrames(this.doc, ids, (it: any) => color || (colors && colors.get(String(it.src))) || null), i);
        this.results.push({ op: 'icon-to-frame', index: i, items: done });
    }

    /**
     * アイコンの画像（item.src）ごとのいちばん多い色（画面の「フレームにする」と同じ数え方）。読むのは本物の note の中の画像だけ（dryRun でも — 読むだけ。
     * 正典 readCanvasExportImages: `..`・絶対パス・symlink で外へ出る src は読まない・大きさの上限つき）
     */
    private async iconColors(ids: string[]): Promise<Map<string, string>> {
        const out = new Map<string, string>();
        const srcs = Array.from(new Set(ids.map((id) => CM.findItem(this.doc, id)).filter((it) => it && typeof it.src === 'string').map((it) => String(it.src))));
        if (!srcs.length) { return out; }
        const real = (p: string) => path.join(this.env.realRoot, path.relative(this.env.root, p));
        const noteDir = this.env.realRoot;
        const read = await readCanvasExportImages(real(this.env.canvasPath), [noteDir, resolveMdImagesDir(noteDir)], srcs);
        for (const r of read) {
            const m = r.dataUrl ? /^data:image\/(svg\+xml|png);base64,(.*)$/i.exec(r.dataUrl) : null;
            if (!m) { continue; }
            const hex = await iconDominantColor(Buffer.from(m[2], 'base64'), m[1].toLowerCase() === 'png' ? 'png' : 'svg');
            if (hex) { out.set(r.src, hex); }
        }
        return out;
    }

    // ── 揃える・等間隔（2026-12-15 — 画面の複数を選んだときの浮くパネルと同じ正典 alignItems / distributeItems。1 回の 1 歩 — 画面の change と同じ
    //    applyChange）。基準は渡した ids 全体の範囲。フレームは中に収まっているものごと・フレームとその中身を一緒に渡したらフレームごと 1 つ（正典
    //    arrangeUnits）・線は付いていく。非表示・ロックのレイヤーのものも渡せば揃える（ユーザー確認 2026-12-15 — 一緒に動く中身は画面の手順のまま）

    /**
     * align — 画面の左揃え・左右中央揃え・右揃え・上揃え・上下中央揃え・下揃え（canvas.js alignSelection）と同じ正典 alignItems: ids（2 つから —
     * 画面も 2 つから出す）を edge（left / hcenter / right / top / vcenter / bottom）にそろえる。揃えるまとまりが 1 つ（フレームとその中身だけ）なら
     * 何も変えない（note）
     */
    private async align(op: CanvasOp, i: number): Promise<void> {
        const ids = this.itemIds(op.ids, 'ids');
        const edge = String(op.edge);
        if (CM.ALIGN_EDGES.indexOf(edge) < 0) { throw new ToolError('INVALID', `edge は ${CM.ALIGN_EDGES.join(' / ')} です: ${JSON.stringify(op.edge)}`); }
        if (ids.length < CM.ALIGN_MIN_UNITS) { throw new ToolError('INVALID', `align には ids を ${CM.ALIGN_MIN_UNITS} つ以上（選んだもの全体の範囲に揃える — 画面も ${CM.ALIGN_MIN_UNITS} つから）`); }
        const r: ArrangeResult = this.step(() => CM.alignItems(this.doc, ids, edge), i);
        this.results.push({ op: 'align', index: i, edge, ...arrangeResult(r, CM.ALIGN_MIN_UNITS) });
    }

    /**
     * distribute — 画面の左右に等間隔・上下に等間隔（canvas.js distributeSelection）と同じ正典 distributeItems: ids（3 つから）を axis（horizontal /
     * vertical）の位置の順に並べ、両端の 2 つは動かさず、間の隙間（箱と箱のあいだ）を同じにする。まとまりが 3 つに満たなければ何も変えない（note）
     */
    private async distribute(op: CanvasOp, i: number): Promise<void> {
        const ids = this.itemIds(op.ids, 'ids');
        const axis = String(op.axis);
        if (CM.DISTRIBUTE_AXES.indexOf(axis) < 0) { throw new ToolError('INVALID', `axis は ${CM.DISTRIBUTE_AXES.join(' / ')} です: ${JSON.stringify(op.axis)}`); }
        if (ids.length < CM.DISTRIBUTE_MIN_UNITS) { throw new ToolError('INVALID', `distribute には ids を ${CM.DISTRIBUTE_MIN_UNITS} つ以上（両端の 2 つは動かさない — 画面も ${CM.DISTRIBUTE_MIN_UNITS} つから）`); }
        const r: ArrangeResult = this.step(() => CM.distributeItems(this.doc, ids, axis), i);
        this.results.push({ op: 'distribute', index: i, axis, ...arrangeResult(r, CM.DISTRIBUTE_MIN_UNITS) });
    }
}

/** 正典 alignItems / distributeItems の返り値 */
interface ArrangeResult { units: number; changed: boolean; moved: Array<{ id: string; dx: number; dy: number; items: string[]; edges: string[] }> }

/** align / distribute の結果（揃えたまとまりの数・動いた item・線・まとまりの動き。まとまりが足りなければ何も変えないわけ） */
function arrangeResult(r: ArrangeResult, min: number): Json {
    const items: string[] = [], edges: string[] = [];
    for (const m of r.moved) { items.push(...m.items); edges.push(...m.edges); }
    return {
        units: r.units, changed: r.changed, items, edges,
        moved: r.moved.map((m) => ({ id: m.id, dx: m.dx, dy: m.dy })),
        ...(r.units < min ? { note: `揃えるまとまりが ${r.units} つなので何も変えません（${min} つから。フレームとその中に収まった item は 1 つとして揃える）` } : {}),
        ...(r.units >= min && !r.changed ? { note: 'もう揃っています（何も変えません）' } : {}),
    };
}

/** 画像のファイルの元の大きさ [幅, 高さ]（正典 imageNaturalSize — 読めない形・読めないファイルは [0, 0] = imageItemSize の既定の大きさ） */
function naturalSizeOf(abs: string): [number, number] {
    let n: { w: number; h: number } | null = null;
    try { n = imageNaturalSize(fs.readFileSync(abs)); } catch { n = null; }
    return n ? [n.w, n.h] : [0, 0];
}
