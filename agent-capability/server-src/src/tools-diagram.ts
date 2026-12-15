/**
 * tools-diagram.ts — fractal_diagram（AI がキャンバスに綺麗な図を描く — spec 20261215-2337-canvas-diagram / ADR-0023）
 *
 * op:
 *  - diagram: ノード・グループ・線と、図の種類（kind）・見た目の型（style）・向き（direction）を受けて、並べて色を付け、フレーム 1 つにまとめて空いた所に
 *    置く（正典 src/shared/canvas-diagram.js — 並べる部品は ELK: このファイルだけが elkjs を読む = MCP の bundle にだけ入る）。node.icon はアイコン集から
 *    写して置く（place-icon と同じ正典）。返り値に check（正典 canvas-diagram-check.js）の結果も入れる
 *  - tidy: 今ある図（frame）・指定した item（ids）を並べ直す・揃える（手で動かした位置は上書き — 正典 planTidy / applyTidy）
 *  - check: 重なり・はみ出し・線の交差・item を横切る線・格子からのずれ・小さすぎる文字（読むだけ）
 *  - preview: キャンバス全体・フレーム（frame）・範囲（rect）の AI 用の絵（PNG — 正典 canvas-png.ts の renderCanvasPng。読むだけ）。返り値の image を
 *    server.mjs が MCP の image（type: image・image/png・base64）にし、width・height・scale・warnings は文字で一緒に返す
 *  - icons: 設定 fractal.canvas.iconLibraries のアイコン集を探す（読むだけ — 設定は icon-settings.ts が VS Code の仲間・デスクトップ版の
 *    settings.json から読む）/ place-icon: アイコンを置く（正典 canvas-icon-libraries の placeCanvasIcon — 画面と同じ写し方・同じ名前は使い回す）
 *
 * 書き込み（diagram・tidy・place-icon）は fractal_canvas と同じ決まり: path（今あるキャンバス）か create（tree / node / md — tools-canvas の
 * createCanvas と同じ関数）・expectedHash → CONFLICT・dryRun・note の中だけ・runWrite（tmp + rename・全部通るか何も書かない — 失敗したら写した
 * アイコンも記録から戻す）・正典の serializeCanvas。item・線・フレームを作る・変えるのは正典 canvas-model の関数だけ（canvas-diagram.js の中）。
 * 非表示・ロックのレイヤーのものも変えてよい（2026-12-15 ユーザー確認 — レイヤーの表示・ロックは変えない）。新しい item は画面と同じ今のレイヤー
 * （layer を渡せばそのレイヤー — 正典 chooseActiveLayer / applyChange）
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
// @ts-ignore — elkjs の bundle（Web Worker なし — 同じプロセスで並べる）。MCP の bundle にだけ入る（拡張機能・画面は読まない — ADR-0023 D1）
import ELK from 'elkjs/lib/elk.bundled.js';
// @ts-ignore — CJS の素の JS（正典）
import canvasModelCjs from '../../../src/shared/canvas-model.js';
// @ts-ignore — CJS の素の JS（正典）
import diagramCjs from '../../../src/shared/canvas-diagram.js';
// @ts-ignore — CJS の素の JS（正典）
import checkCjs from '../../../src/shared/canvas-diagram-check.js';
import { listCanvasIconLibraries, placeCanvasIcon, resolveCanvasIcon, searchCanvasIcons } from '../../../src/shared/canvas-icon-libraries';
import type { CanvasIconHit } from '../../../src/shared/canvas-icon-libraries';
import { imageNaturalSize } from '../../../src/shared/notes-canvas-host';
import { resolveImagesDir } from '../../../src/shared/flat-layout';
import { getRegisteredNotesProvider } from '../../../src/shared/note-references';
import { ToolError, assertInside, atomicWriteFile, checkExpectedHash, findNoteRoot, hashOfBuffer, lockNote, requireAbs, requireFile, requireNoteRoot } from './guard';
import type { ErrorCode } from './guard';
import { WriteCtx, runWrite } from './runtime';
import { finish, noteRootOfNotesDir, openFm } from './tools-write';
import { CanvasArgs, MAX_CANVAS_EDGES, MAX_CANVAS_ITEMS, MAX_CANVAS_NAME, changedIds, createCanvas } from './tools-canvas';
import { readIconLibrarySettings, settingsReason } from './icon-settings';
import { renderCanvasPng } from './canvas-png';
import type { CanvasPngRect } from './canvas-png';

type Json = Record<string, unknown>;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const CM: any = canvasModelCjs;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const D: any = diagramCjs;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const CHK: any = checkCjs;

/** icons で返すアイコンの数（既定・上限） */
const ICONS_DEFAULT_LIMIT = 50;
const ICONS_MAX_LIMIT = 500;

export type DiagramOp = 'diagram' | 'tidy' | 'check' | 'preview' | 'icons' | 'place-icon';
export interface DiagramArgs extends Omit<CanvasArgs, 'ops'> {
    op: DiagramOp;
    layer?: string;
    kind?: string; style?: string; direction?: string; name?: string;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    nodes?: any[]; groups?: any[]; edges?: any[];
    x?: number; y?: number;
    frame?: string; ids?: string[];
    query?: string; library?: string; limit?: number;
    icon?: string; w?: number; h?: number; label?: string;
    maxIssues?: number;
    rect?: CanvasPngRect; maxSide?: number;
}

// ELK（同じプロセスの中で並べる — 初めて使うときに作る）
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let elk: any = null;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function layout(graph: unknown): Promise<any> {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    if (!elk) { elk = new (ELK as any)(); }
    return elk.layout(graph);
}

/** 正典の DiagramError（code・message・details）を ToolError に */
function asToolError(e: unknown): unknown {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const x = e as any;
    if (x && x.name === 'DiagramError' && typeof x.code === 'string') { return new ToolError(x.code as ErrorCode, String(x.message), x.details || {}); }
    return e;
}

export async function toolDiagram(a: DiagramArgs): Promise<Json> {
    try {
        switch (a.op) {
            case 'check': return await toolCheck(a);
            case 'preview': return await toolPreview(a);
            case 'icons': return await toolIcons(a);
            case 'diagram': return await writeCanvas(a, opDiagram);
            case 'tidy': return await writeCanvas(a, opTidy);
            case 'place-icon': return await writeCanvas(a, opPlaceIcon);
        }
    } catch (e) {
        throw asToolError(e);
    }
    throw new ToolError('INVALID', `op は diagram / tidy / check / preview / icons / place-icon のどれかです: ${JSON.stringify(a.op)}`);
}

// ═══════════════════════════════════════════════════════════════════════════
// 書く（diagram・tidy・place-icon — fractal_canvas と同じ決まり）
// ═══════════════════════════════════════════════════════════════════════════

interface WriteEnv {
    target: string;
    root: string;
    realRoot: string;
    ctx: WriteCtx;
    state: { activeLayer: string | null; activeLayerChosen: boolean };
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    doc: any;
}
type OpFn = (a: DiagramArgs, env: WriteEnv) => Promise<Json>;

/** 引数の対象（path / create）を確かめて、runWrite の中でキャンバスを読み・op を当て・書く */
async function writeCanvas(a: DiagramArgs, fn: OpFn): Promise<Json> {
    if ((a.path === undefined) === (a.create === undefined)) {
        throw new ToolError('INVALID', 'path（今あるキャンバス）か create（新しく作る: "tree" / "node" / "md"）のどちらか 1 つを指定してください');
    }
    if (a.op === 'tidy' && a.create !== undefined) { throw new ToolError('INVALID', 'tidy は今あるキャンバス（path）だけです'); }
    if (typeof a.title === 'string' && a.title.length > MAX_CANVAS_NAME) { throw new ToolError('INVALID', `title は ${MAX_CANVAS_NAME} 字までです`); }
    let canvasPath: string | undefined, outPath: string | undefined, mdPath: string | undefined, root: string;
    if (a.path !== undefined) {
        canvasPath = requireAbs(a.path, 'path');
        requireFile(canvasPath, 'path', '.canvas');
        root = requireNoteRoot(canvasPath, 'path');
    } else if (a.create === 'tree') {
        if (a.noteDir === undefined) { throw new ToolError('INVALID', 'create: "tree" には noteDir（Notes フォルダ）が必要です'); }
        root = noteRootOfNotesDir(requireAbs(a.noteDir, 'noteDir'), 'noteDir');
    } else if (a.create === 'node') {
        if (a.note === undefined || a.target === undefined || a.target === '') { throw new ToolError('INVALID', 'create: "node" には note（.out）と target（ノードの id か本文）が必要です'); }
        if (a.title !== undefined) { throw new ToolError('INVALID', 'ノードのキャンバスの題はノードの文字です（title は付けない — 図の題は name）'); }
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
    const realRoot = root;
    const out = await runWrite({ roots: [root], dryRun: a.dryRun }, { canvasPath, outPath, mdPath, root }, async (x, ctx) => {
        let lock: 'checked' | 'none';
        let target: string;
        let createdInfo: Json | null = null;
        if (x.canvasPath) {
            lock = checkExpectedHash(x.canvasPath, a.expectedHash);
            target = x.canvasPath;
        } else {
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            const c = createCanvas(a as any, x.root, x.outPath, x.mdPath);
            lock = c.lock;
            target = c.abs;
            createdInfo = c.info;
        }
        assertInside(x.root, target, 'キャンバス');
        const raw = fs.readFileSync(target, 'utf8');
        const parsed = CM.parseCanvas(raw, { id: path.basename(target, '.canvas') });
        if (!parsed.ok || !parsed.canvas) {
            throw new ToolError('INVALID', `キャンバスが ${parsed.error === 'invalid-json' ? 'JSON として読めません' : 'Fractal のキャンバスの形ではありません'}（上書きしません）: ${target}`, { absPath: target, parseError: parsed.error ?? 'invalid-shape' });
        }
        if (parsed.readOnly) {
            throw new ToolError('READ_ONLY', `このキャンバスはこの版の Fractal より新しい version（${String(parsed.canvas.version)}）で書かれているので書きません: ${target}`, { absPath: target, version: parsed.canvas.version });
        }
        const doc = parsed.canvas;
        const before = CM.clone(doc);
        const state = { activeLayer: null as string | null, activeLayerChosen: false };
        if (a.layer !== undefined) {
            const info = CM.layerInfo(doc);
            if (!CM.chooseActiveLayer(info, state, String(a.layer))) {
                throw new ToolError('NOT_FOUND', `layer「${a.layer}」がありません（fractal_get の canvas.layers の id。"" = 一番奥のレイヤー）`, { layer: a.layer });
            }
        }
        const capItems = Math.max(MAX_CANVAS_ITEMS, doc.items.length), capEdges = Math.max(MAX_CANVAS_EDGES, doc.edges.length);
        const r = await fn(a, { target, root: x.root, realRoot, ctx, state, doc });
        if (doc.items.length > capItems || doc.edges.length > capEdges) {
            throw new ToolError('INVALID', `item は ${capItems} 個・線は ${capEdges} 本までです（この後で item ${doc.items.length} 個・線 ${doc.edges.length} 本 — キャンバスを分けてください）`);
        }
        const text: string = CM.serializeCanvas(doc);
        if (text !== raw) { atomicWriteFile(target, text); }
        return {
            op: a.op, absPath: target, noteDir: x.root, canvasId: doc.id, title: doc.title, version: doc.version,
            ...(ctx.dryRun ? {} : { contentHash: hashOfBuffer(text) }),
            ...(createdInfo ? { canvasCreated: createdInfo } : {}),
            ...r,
            ...changedIds(before, doc),
            ...lockNote(lock),
            hint: ctx.dryRun
                ? 'dryRun — 書いていません（contentHash は返しません）。書くときは dryRun を外して同じ引数で。'
                : '次は check の結果を見て、preview（op: "preview"・path・frame に diagram.frame / tidy.frame — AI 用の絵）で見た目を確かめる。直すときは tidy・fractal_canvas。続けて書くときは contentHash を expectedHash に。',
        };
    });
    return finish(out);
}

/** キャンバスの画像の置き場（画面と同じ: note の直下のキャンバス = note の images/ — 台帳から外れていれば戻す・ほか = .out 単体と同じ規則） */
function iconTarget(env: WriteEnv): { canvasPath: string; imageDir: string } {
    const inRoot = path.resolve(path.dirname(env.target)) === path.resolve(env.root);
    if (inRoot) {
        const fm = openFm(env.root);
        if (!fm.ensureCanvasRegistered(env.target)) {
            throw new ToolError('INVALID', 'このキャンバスは note の台帳に無く、戻せないのでアイコンを写しません（画面と同じ — 台帳を直してから）', { absPath: env.target });
        }
        const dir = fm.getMdImagesDirPath();
        assertInside(env.root, dir, '画像の置き場');
        return { canvasPath: env.target, imageDir: dir };
    }
    const dir = resolveImagesDir(env.target);
    assertInside(env.root, dir, '画像の置き場');
    return { canvasPath: env.target, imageDir: dir };
}

/** placeCanvasIcon の失敗のわけ → ToolError */
function iconError(err: string, detail: string | undefined, req: { library?: string; path?: string }): ToolError {
    const what = `アイコン（library: ${JSON.stringify(req.library)}, icon: ${JSON.stringify(req.path)}）`;
    if (err === 'not-found') { return new ToolError('NOT_FOUND', `${what} が今の設定のアイコン集にありません（icons で探した library と path を渡す）`, { error: err }); }
    if (err === 'too-large') { return new ToolError('INVALID', `${what} が大きすぎます（2MB まで）`, { error: err }); }
    if (err === 'not-image') { return new ToolError('INVALID', `${what} は SVG / PNG の中身ではありません`, { error: err }); }
    return new ToolError('FAILED', `${what} を${err === 'read-failed' ? '読めません' : '写せません'}でした${detail ? `: ${detail}` : ''}`, { error: err, detail });
}

/** アイコンを写す（置く前 — 同じアイコンは 1 回）。{ src, label, icon, w, h }（w・h = 画面と同じ置く大きさ — 正典 iconItemSize） */
async function copyIcon(env: WriteEnv, raw: string[], library: string, iconPath: string, memo: Map<string, Json>): Promise<{ src: string; label: string; icon: { library: string; path: string }; w: number; h: number }> {
    const key = library + '\n' + iconPath;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const got = memo.get(key) as any;
    if (got) { return got; }
    const t = iconTarget(env);
    const r = await placeCanvasIcon(raw, { library, path: iconPath }, t);
    if ('error' in r) { throw iconError(r.error, r.detail, { library, path: iconPath }); }
    let nat: { w: number; h: number } | null = null;
    try { nat = imageNaturalSize(fs.readFileSync(path.resolve(path.dirname(env.target), r.src))); } catch { nat = null; }
    const size = CM.iconItemSize(nat ? nat.w : 0, nat ? nat.h : 0);
    const v = { src: r.src, label: r.label, icon: r.icon, w: size.w, h: size.h };
    memo.set(key, v);
    return v;
}

/** 返すアイコンの形（icons の結果・候補 — { library, path } をそのまま node.icon・place-icon に渡せる） */
function iconOut(h: CanvasIconHit): Json {
    return { library: h.library, path: h.path, name: h.name, category: h.category, libraryName: h.libraryName };
}

/** 設定のアイコン集（無ければわけ付きで断る — place-icon・ノードの icon） */
function iconSettingsOrFail(): string[] {
    const s = readIconLibrarySettings();
    if (!s.raw.length) { throw new ToolError('NOT_FOUND', settingsReason(s.sources), { settings: s.sources }); }
    return s.raw;
}

/** check の返り値を短く（返り値に入れる形） */
function checkSummary(res: Json): Json {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const r = res as any;
    return { ok: r.ok, total: r.total, counts: r.counts, issues: r.issues, ...(r.truncated ? { truncated: true } : {}), preview: r.preview };
}

// ── diagram ──

async function opDiagram(a: DiagramArgs, env: WriteEnv): Promise<Json> {
    const spec = D.normalizeDiagram({ kind: a.kind, style: a.style, direction: a.direction, name: a.name, nodes: a.nodes, groups: a.groups, edges: a.edges });
    spec.__normalized = true;
    // アイコンのノード: 集から写して、画面と同じ大きさ（名前が無ければアイコンの名前 — 並べる前に決める）
    const icons: Record<string, { w: number; h: number }> = {};
    const iconItems: Record<string, Json> = {};
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const withIcon = spec.nodes.filter((n: any) => !!n.icon);
    if (withIcon.length) {
        const raw = iconSettingsOrFail();
        const list = await listCanvasIconLibraries(raw);
        // 先に全部を 1 つに決める（決まらなければ何も写さず・書かずに候補を返す — 画面のアイコンの一覧と同じ探し方: 正典 resolveCanvasIcon）
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const failed: any[] = [];
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const picked: Array<{ n: any; hit: CanvasIconHit }> = [];
        for (const n of withIcon) {
            const r = resolveCanvasIcon(list, n.icon.query !== undefined ? n.icon.query : { library: n.icon.library, path: n.icon.path });
            if ('error' in r) {
                failed.push({ node: n.id, icon: n.icon.query !== undefined ? n.icon.query : { library: n.icon.library, path: n.icon.path }, error: r.error, candidates: r.candidates.map(iconOut) });
            } else { picked.push({ n, hit: r.icon }); }
        }
        if (failed.length) {
            const amb = failed.some((f) => f.error === 'ambiguous');
            throw new ToolError(amb ? 'AMBIGUOUS' : 'NOT_FOUND',
                `ノードのアイコンが 1 つに決まりません（${failed.map((f) => `${f.node}: ${JSON.stringify(f.icon)} → ${f.error === 'ambiguous' ? '候補 ' + f.candidates.length + ' 個' : '見つかりません'}`).join(' / ')}）。書いていません。候補（error.nodes[].candidates）の { library, path } をそのまま node.icon に渡すか、語を足して絞ってください`,
                { nodes: failed });
        }
        const memo = new Map<string, Json>();
        for (const { n, hit } of picked) {
            const ic = await copyIcon(env, raw, hit.library, hit.path, memo);
            if (!n.label) { n.label = ic.label; }
            icons[n.id] = { w: ic.w, h: ic.h };
            iconItems[n.id] = { src: ic.src, label: ic.label, icon: ic.icon };
        }
    }
    const plan = await D.planDiagram(spec, { layout, icons });
    const at = a.x !== undefined || a.y !== undefined ? { x: Number(a.x ?? 0), y: Number(a.y ?? 0) } : D.freeSpot(env.doc);
    const res = D.applyPlan(env.doc, plan, { x: at.x, y: at.y, state: env.state, iconItems });
    const ids: Record<string, string> = {};
    Object.keys(res.nodes).forEach((k) => { if (!k.startsWith('__')) { ids[k] = res.nodes[k]; } });
    const edgeIds: Record<string, string> = {};
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    res.edges.forEach((e: any) => { if (/^e\d+$/.test(e.key)) { edgeIds[e.key.slice(1)] = e.id; } else if (/^p\d+$/.test(e.key)) { edgeIds['parent:' + spec.nodes[Number(e.key.slice(1))].id] = e.id; } });
    const frame = CM.findItem(env.doc, res.frame);
    const check = CHK.checkCanvas(env.doc, { frame: res.frame, maxIssues: a.maxIssues });
    return {
        diagram: { kind: spec.kind, style: spec.style, direction: spec.direction, frame: res.frame, box: { x: frame.x, y: frame.y, w: frame.w, h: frame.h }, nodes: spec.nodes.length, edges: spec.edges.length, groups: spec.groups.length },
        ids, groups: res.groups, edgeIds,
        ...(res.skipped.length ? { skipped: res.skipped } : {}),
        ...(res.adopted && (res.adopted.shown || res.adopted.unlocked) ? { layerNotice: { layerId: res.adopted.layer.id, shown: res.adopted.shown, unlocked: res.adopted.unlocked } } : {}),
        check: checkSummary(check),
    };
}

// ── tidy ──

async function opTidy(a: DiagramArgs, env: WriteEnv): Promise<Json> {
    const t = await D.planTidy(env.doc, { frame: a.frame, ids: a.ids, kind: a.kind, direction: a.direction, layout });
    const r = D.applyTidy(env.doc, t, env.state);
    const check = CHK.checkCanvas(env.doc, t.outer ? { frame: t.outer, maxIssues: a.maxIssues } : { ids: t.members, maxIssues: a.maxIssues });
    return { tidy: { kind: t.kind, direction: t.direction, frame: t.outer, moved: r.moved, edges: r.edges }, check: checkSummary(check) };
}

// ── place-icon ──

async function opPlaceIcon(a: DiagramArgs, env: WriteEnv): Promise<Json> {
    if (!a.icon) { throw new ToolError('INVALID', 'place-icon には icon（icons が返した path と library、または探す語 — "s3" など）が要ります'); }
    const raw = iconSettingsOrFail();
    const list = await listCanvasIconLibraries(raw);
    // library + path（icons が返した一意の指定）がそのまま一覧にあればそれ、無ければ icon を探す語として（library で集を絞る）1 つに決める
    let r = a.library ? resolveCanvasIcon(list, { library: a.library, path: a.icon }) : null;
    if (!r || 'error' in r) { r = resolveCanvasIcon(list, a.icon, { library: a.library }); }
    if ('error' in r) {
        throw new ToolError(r.error === 'ambiguous' ? 'AMBIGUOUS' : 'NOT_FOUND',
            r.error === 'ambiguous' ? `icon ${JSON.stringify(a.icon)} に当たるアイコンが ${r.candidates.length} 個あります（candidates の library と path を渡す・語を足して絞る）。書いていません`
                : `icon ${JSON.stringify(a.icon)} に当たるアイコンが今の設定のアイコン集にありません（icons で探す）。書いていません`,
            { candidates: r.candidates.map(iconOut) });
    }
    const ic = await copyIcon(env, raw, r.icon.library, r.icon.path, new Map());
    const w = a.w !== undefined ? Number(a.w) : ic.w, h = a.h !== undefined ? Number(a.h) : ic.h;
    if (!(w > 0) || !(h > 0)) { throw new ToolError('INVALID', 'w・h は 0 より大きい数にしてください'); }
    const at = a.x !== undefined || a.y !== undefined ? { x: Number(a.x ?? 0), y: Number(a.y ?? 0) } : D.freeSpot(env.doc);
    const label = a.label !== undefined ? String(a.label) : ic.label;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const step = CM.applyChange(env.doc, () => CM.placeItem(env.doc, 'image', { x: at.x, y: at.y, w, h, src: ic.src, label, icon: ic.icon }), env.state) as any;
    const it = step.value;
    return {
        item: { id: it.id, x: it.x, y: it.y, w: it.w, h: it.h, src: it.src, label: it.label, icon: it.icon, ...(it.layer ? { layer: it.layer } : {}) },
        ...(step.adopted && (step.adopted.shown || step.adopted.unlocked) ? { layerNotice: { layerId: step.adopted.layer.id, shown: step.adopted.shown, unlocked: step.adopted.unlocked } } : {}),
    };
}

// ═══════════════════════════════════════════════════════════════════════════
// 読むだけ（check・icons）
// ═══════════════════════════════════════════════════════════════════════════

/** 読むだけの op（check・preview）のキャンバス: path の .canvas を正典 parseCanvas で読む（この版より新しい version は断る — 見立てが違う） */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function readCanvasFile(a: DiagramArgs, what: string): { target: string; raw: string; doc: any } {
    if (a.path === undefined) { throw new ToolError('INVALID', `${a.op} には path（キャンバスの絶対パス）が要ります`); }
    const target = requireAbs(a.path, 'path');
    requireFile(target, 'path', '.canvas');
    const raw = fs.readFileSync(target, 'utf8');
    const parsed = CM.parseCanvas(raw, { id: path.basename(target, '.canvas') });
    if (!parsed.ok || !parsed.canvas) { throw new ToolError('INVALID', `キャンバスが読めません: ${target}`, { absPath: target, parseError: parsed.error ?? 'invalid-shape' }); }
    if (parsed.readOnly) { throw new ToolError('READ_ONLY', `このキャンバスはこの版より新しい version（${String(parsed.canvas.version)}）なので${what}: ${target}`, { absPath: target }); }
    return { target, raw, doc: parsed.canvas };
}

async function toolCheck(a: DiagramArgs): Promise<Json> {
    const { target, raw, doc } = readCanvasFile(a, '確かめません');
    if (a.frame !== undefined && !CM.findItem(doc, a.frame)) { throw new ToolError('NOT_FOUND', `frame「${a.frame}」がこのキャンバスにありません`, { frame: a.frame }); }
    const res = CHK.checkCanvas(doc, { frame: a.frame, ids: a.ids, maxIssues: a.maxIssues });
    return {
        ok: true, op: 'check', absPath: target, contentHash: hashOfBuffer(raw), ...checkSummary(res), scope: res.scope,
        hint: res.ok ? '問題はありません。preview（AI 用の絵 — 同じ path・frame）で見た目も確かめる。' : '問題の ids・edges を直す（並べ直すなら tidy・個別には fractal_canvas の move / resize / update）。直したらもう一度 check。',
    };
}

/**
 * preview: AI 用の絵（正典 renderCanvasPng — 画像・アイコンは note の中のファイルだけ・リンクカードの題は登録した note から）。
 * note の外のキャンバス（VS Code 単体の .out の隣など）は、キャンバスのフォルダを note の代わりにする（その中の画像だけを読む）
 */
async function toolPreview(a: DiagramArgs): Promise<Json> {
    const { target, raw, doc } = readCanvasFile(a, '描きません');
    const noteDir = findNoteRoot(target) || path.dirname(target);
    // リンクカードの題を引く note: この note と登録した note（fractal_canvas の place と同じ — 読めなければこの note だけ。リンクカードが
    // 無ければ登録簿を読まない）
    const provider = getRegisteredNotesProvider();
    let reg: string[] = [];
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    if (provider && doc.items.some((it: any) => it && it.type === 'link')) {
        try { reg = Array.from(await provider()); } catch { reg = []; }
    }
    const folders: string[] = [];
    for (const f of [noteDir, ...reg]) {
        if (typeof f === 'string' && path.isAbsolute(f) && !folders.some((x) => path.resolve(x) === path.resolve(f))) { folders.push(f); }
    }
    const r = await renderCanvasPng(doc, { noteDir, canvasPath: target, frameId: a.frame, rect: a.rect, maxSide: a.maxSide, folders });
    const narrow = r.warnings.some((w) => w.code === 'scaled-down');
    return {
        ok: true, op: 'preview', absPath: target, contentHash: hashOfBuffer(raw),
        width: r.width, height: r.height, scale: r.scale, rect: r.rect, items: r.items, edges: r.edges, warnings: r.warnings,
        ...(a.rect ? { scope: 'rect' } : a.frame !== undefined ? { scope: 'frame', frame: a.frame } : { scope: 'canvas' }),
        hint: (narrow ? '縮めて描いたので細かい所が読めません — frame か rect で範囲を絞ってもう一度。' : '')
            + '絵で重なり・はみ出し・読みにくい所・線の通り道を見る。直すときは tidy・fractal_canvas（contentHash を expectedHash に）、直したら check と preview をもう一度。',
        image: { mimeType: 'image/png', data: r.png.toString('base64') },
    };
}

async function toolIcons(a: DiagramArgs): Promise<Json> {
    const s = readIconLibrarySettings();
    if (!s.raw.length) {
        return { ok: true, op: 'icons', configured: false, reason: settingsReason(s.sources), libraries: [], icons: [], settings: s.sources };
    }
    const list = await listCanvasIconLibraries(s.raw);
    const limit = Math.max(1, Math.min(ICONS_MAX_LIMIT, Math.floor(Number(a.limit) || ICONS_DEFAULT_LIMIT)));
    const libs = list.libraries;
    // 画面のアイコンの一覧の検索欄と同じ探し方（名前・分類・集の名前・頭文字と略称 — 正典 searchCanvasIcons）
    const hits = searchCanvasIcons(list, String(a.query || ''), { library: a.library });
    const reasons: Record<string, string> = { missing: 'フォルダがありません', 'not-folder': 'フォルダではありません', unreadable: '読めません（権限・応答しない）', invalid: '絶対パスではありません' };
    return {
        ok: true, op: 'icons', configured: true,
        libraries: libs.map((L) => ({ library: L.key || L.configured, name: L.name, status: L.status, count: L.count, ...(L.status !== 'ok' ? { reason: reasons[L.status] || L.status } : {}), ...(L.truncated ? { truncated: true } : {}), ...(L.capped ? { capped: true } : {}) })),
        total: hits.length,
        icons: hits.slice(0, limit).map(iconOut),
        ...(hits.length > limit ? { more: hits.length - limit, hint: `ほかに ${hits.length - limit} 個 — query で絞る（語は空白で区切る・全部を含むもの）` } : {}),
        ...(list.omittedLibraries ? { omittedLibraries: list.omittedLibraries } : {}),
        settings: s.sources.filter((x) => x.status !== 'missing'),
    };
}
