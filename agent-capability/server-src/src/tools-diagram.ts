/**
 * tools-diagram.ts — fractal_diagram（AI がキャンバスに綺麗な図を描く — spec 20261215-2337-canvas-diagram / ADR-0023）
 *
 * op:
 *  - diagram: ノード・グループ・線と、図の種類（kind）・見た目の型（style）・向き（direction）を受けて、並べて色を付け、フレーム 1 つにまとめて空いた所に
 *    置く（正典 src/shared/canvas-diagram.js）。node.icon はアイコン集から写して置く（place-icon と同じ正典）。返り値に check（正典 canvas-diagram-check.js）。
 *    グループはアイコンがあればアイコンフレーム（角のアイコン・直角・実線・アイコンのいちばん多い色 — 画面の「フレームにする」と同じ形: ユーザー依頼
 *    2026-12-16）: group.icon を渡せばそれ（node.icon と同じ決め方）、渡していなければ、ノードのどれかが集のアイコンを使う図（図の種類は問わない）で
 *    グループの名前から自動で（正典 matchGroupIcon — 置き場の全部の集から控えめに・見つからなければ今のフレーム）。group.icon: false は付けない
 *  - tidy: 今ある図（frame）・指定した item（ids）を並べ直す・揃える（手で動かした位置は上書き — 正典 planTidy / applyTidy）
 *  - check: 重なり・はみ出し・線の交差・item を横切る線・遠回りの線・格子からのずれ・小さすぎる文字（読むだけ）
 *  - preview: キャンバス全体・フレーム（frame）・範囲（rect）の AI 用の絵（PNG — 正典 canvas-png.ts の renderCanvasPng。読むだけ）。返り値の image を
 *    server.mjs が MCP の image（type: image・image/png・base64）にし、width・height・scale・warnings は文字で一緒に返す
 *  - icons: アイコン集を探す（読むだけ）/ place-icon: アイコンを置く（正典 canvas-icon-libraries の placeCanvasIcon と同じ読み方・写し方・同じ中身は
 *    使い回す）。アイコン集は PC に 1 つの置き場 ~/.fractal/icon-libraries.json（spec 20261216-0347-icon-library-manager D7 — 画面のアイコンの一覧・
 *    アイコン集の画面・fractal_icon_libraries と同じ正典 loadCanvasIconLibraries。置き場がまだ無ければ、前の設定 fractal.canvas.iconLibraries — VS Code の
 *    仲間・profile・Remote の Machine・デスクトップ版の settings.json — から 1 回だけ移す: 読み方は正典 icon-library-legacy-settings）
 *  どの op も、その op で使わない引数を受けない（黙って捨てない — OP_ARGS）
 *
 * 並べる（2026-12-16 の見直し 2 / 3 / 15）: 並べる部品 ELK は別のスレッド（elk-worker.mjs — LayoutWorker）で動かし、時間の上限
 * （LAYOUT_TIMEOUT_MS — 20 秒）を超えたら止めて「図を分けて」と返す（同じスレッドで同期に並べると、その間ほかの tool も止まる）。並べるのは
 * 書き込みの枠（runWrite — 1 本ずつ）の外: diagram は引数だけから並べ（アイコンは読むだけ — 元の大きさを知る）、並べ終わってから枠の中で
 * キャンバスを読み・アイコンを写し・置く。tidy は読んだ中身から並べ、枠の中で読み直して同じ中身のときだけ当てる（違えば CONFLICT）。
 * 書く直前にもう一度読み直し、読んだ中身と違えば CONFLICT（writeCanvasIfUnchanged — 画面の保存・同期を上書きしない。写したアイコンは
 * runWrite が記録から戻す）。
 *
 * 書き込み（diagram・tidy・place-icon）は fractal_canvas と同じ決まり: path（今あるキャンバス）か create（tree / node / md — tools-canvas の
 * createCanvas と同じ関数）・expectedHash → CONFLICT・dryRun・note の中だけ・runWrite（tmp + rename・全部通るか何も書かない）・正典の
 * serializeCanvas。item・線・フレームを作る・変えるのは正典 canvas-model の関数だけ（canvas-diagram.js の中）。非表示・ロックのレイヤーのものも
 * 変えてよい（2026-12-15 ユーザー確認 — レイヤーの表示・ロックは変えない）。新しい item は画面と同じ今のレイヤー（layer を渡せばそのレイヤー）
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';
// @ts-ignore — CJS の素の JS（正典）
import canvasModelCjs from '../../../src/shared/canvas-model.js';
// @ts-ignore — CJS の素の JS（正典）
import diagramCjs from '../../../src/shared/canvas-diagram.js';
// @ts-ignore — CJS の素の JS（正典）
import checkCjs from '../../../src/shared/canvas-diagram-check.js';
import { listCanvasIconLibraries, loadCanvasIconLibraries, matchGroupIcon, readCanvasIcon, resolveCanvasIcon, searchCanvasIcons, writeCanvasIcon } from '../../../src/shared/canvas-icon-libraries';
import type { CanvasIconData, CanvasIconHit, CanvasIconList } from '../../../src/shared/canvas-icon-libraries';
import type { IconLibraryEntry } from '../../../src/shared/icon-library-store';
import { findSameCanvasImageData, imageNaturalSize } from '../../../src/shared/notes-canvas-host';
import { resolveImagesDir } from '../../../src/shared/flat-layout';
import { getRegisteredNotesProvider } from '../../../src/shared/note-references';
import { ToolError, assertInside, checkExpectedHash, findNoteRoot, hashOfBuffer, lockNote, requireAbs, requireFile, requireNoteRoot } from './guard';
import type { ErrorCode } from './guard';
import { WriteCtx, runWrite } from './runtime';
import { finish, noteRootOfNotesDir, openFm } from './tools-write';
import { CanvasArgs, MAX_CANVAS_EDGES, MAX_CANVAS_ITEMS, MAX_CANVAS_NAME, changedIds, createCanvas, writeCanvasIfUnchanged } from './tools-canvas';
// spec 20261216-0347-icon-library-manager D7: 置き場の様子・集が無いわけ・移す元の様子（fractal_icon_libraries と同じ返し方）
import { iconLibrariesReason, iconStoreOut, legacySettingsOut } from './tools-icon-libraries';
import { iconDominantColor, renderCanvasPng } from './canvas-png';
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

/**
 * 1 回の diagram・tidy で並べるのにかける時間の上限（ms）。超えたら ELK を止めて「図を分けて」と返す（2026-12-16 の見直し 3: 200 ノード・線 600 本で
 * 33 秒・300 ノード・線 1000 本で 366 秒かかった）。FRACTAL_DIAGRAM_LAYOUT_TIMEOUT_MS で替えられる（試験が短くする）
 */
const LAYOUT_TIMEOUT_MS = Number(process.env.FRACTAL_DIAGRAM_LAYOUT_TIMEOUT_MS) > 0 ? Number(process.env.FRACTAL_DIAGRAM_LAYOUT_TIMEOUT_MS) : 20000;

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

/** 書く op の対象の引数（fractal_canvas と同じ） */
const TARGET_ARGS = ['path', 'create', 'noteDir', 'parentFolder', 'after', 'note', 'target', 'md', 'heading', 'mdPosition', 'title', 'match', 'expectedHash', 'dryRun', 'layer'];
/** op ごとに使う引数（ほかの引数は INVALID — 黙って捨てない: 2026-12-16 の見直し 16） */
const OP_ARGS: Record<DiagramOp, string[]> = {
    diagram: [...TARGET_ARGS, 'kind', 'style', 'direction', 'name', 'nodes', 'groups', 'edges', 'x', 'y', 'maxIssues'],
    tidy: ['path', 'expectedHash', 'dryRun', 'frame', 'ids', 'kind', 'direction', 'maxIssues'],
    check: ['path', 'frame', 'ids', 'maxIssues'],
    preview: ['path', 'frame', 'rect', 'maxSide'],
    icons: ['query', 'library', 'limit'],
    'place-icon': [...TARGET_ARGS, 'icon', 'library', 'x', 'y', 'w', 'h', 'label'],
};

function checkOpArgs(a: DiagramArgs): void {
    const allowed = OP_ARGS[a.op];
    if (!allowed) { throw new ToolError('INVALID', `op は ${Object.keys(OP_ARGS).join(' / ')} のどれかです: ${JSON.stringify(a.op)}`); }
    const extra = Object.keys(a).filter((k) => k !== 'op' && (a as unknown as Json)[k] !== undefined && allowed.indexOf(k) < 0);
    if (extra.length) {
        throw new ToolError('INVALID', `op: "${a.op}" では ${extra.join('・')} を使いません（受けた引数を黙って捨てない）。${a.op} の引数: ${allowed.join(' ')}`,
            { op: a.op, unexpected: extra, allowed });
    }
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
        checkOpArgs(a);
        switch (a.op) {
            case 'check': return await toolCheck(a);
            case 'preview': return await toolPreview(a);
            case 'icons': return await toolIcons(a);
            case 'diagram': return await opDiagram(a);
            case 'tidy': return await opTidy(a);
            case 'place-icon': return await writeCanvas(a, opPlaceIcon);
        }
    } catch (e) {
        throw asToolError(e);
    }
    throw new ToolError('INVALID', `op は ${Object.keys(OP_ARGS).join(' / ')} のどれかです: ${JSON.stringify(a.op)}`);
}

// ═══════════════════════════════════════════════════════════════════════════
// 並べる部品（ELK — 別のスレッド・時間の上限）
// ═══════════════════════════════════════════════════════════════════════════

/** worker の bundle（build.mjs が server.mjs の隣に作る — bundle-options.mjs の ELK_WORKER_FILE） */
const ELK_WORKER_FILE = 'elk-worker.mjs';

interface Pending { resolve: (v: unknown) => void; reject: (e: unknown) => void; timer: NodeJS.Timeout }

/**
 * ELK を動かす worker（1 つを使い回す — 初めて並べるときに作る）。頼んだ並べは順に 1 つずつ。時間の上限を超えたら worker ごと止め（ELK は
 * 途中で止められない）、次に頼まれたら新しい worker を作る
 */
class LayoutWorker {
    private w: Worker | null = null;
    private seq = 0;
    private pending = new Map<number, Pending>();

    private ensure(): Worker {
        if (this.w) { return this.w; }
        const file = path.join(path.dirname(fileURLToPath(import.meta.url)), ELK_WORKER_FILE);
        if (!fs.existsSync(file)) {
            throw new ToolError('FAILED', `図を並べる部品（${file}）が見つかりません。plugin を入れ直してください（npm run build:mcp）`);
        }
        const w = new Worker(file);
        w.unref();   // 並べる部品が残っていても MCP は終われる
        w.on('message', (m: { id: number; ok: boolean; result?: unknown; error?: string }) => {
            const p = this.pending.get(m.id);
            if (!p) { return; }
            this.pending.delete(m.id);
            clearTimeout(p.timer);
            if (m.ok) { p.resolve(m.result); } else { p.reject(new ToolError('FAILED', `図を並べる部品（ELK）が失敗しました: ${m.error}`)); }
        });
        const gone = (why: string) => {
            if (this.w !== w) { return; }
            this.w = null;
            this.failAll(new ToolError('FAILED', `図を並べる部品（ELK）が止まりました（${why}）。もう一度呼んでください`));
        };
        w.on('error', (e) => gone(e.message));
        w.on('exit', (code) => gone(`exit ${code}`));
        this.w = w;
        return w;
    }

    private failAll(err: unknown): void {
        for (const p of this.pending.values()) { clearTimeout(p.timer); p.reject(err); }
        this.pending.clear();
    }

    /** graph を並べる（until = この時刻までに終わらなければ worker ごと止めて onTimeout() の失敗） */
    layout(graph: unknown, until: number, onTimeout: () => unknown): Promise<unknown> {
        const ms = until - Date.now();
        if (ms <= 0) { return Promise.reject(onTimeout()); }
        const w = this.ensure();
        const id = ++this.seq;
        return new Promise((resolve, reject) => {
            const timer = setTimeout(() => {
                this.pending.delete(id);
                const old = this.w;
                this.w = null;
                this.failAll(new ToolError('FAILED', 'ほかの図を並べるのが時間の上限で止まったので、この図も止めました。もう一度呼んでください'));
                if (old) { old.terminate().catch(() => undefined); }
                reject(onTimeout());
            }, ms);
            this.pending.set(id, { resolve, reject, timer });
            w.postMessage({ id, graph });
        });
    }
}

const layoutWorker = new LayoutWorker();

/**
 * 1 回の diagram・tidy の並べる関数（正典 planDiagram / planTidy に渡す layout）。合計で LAYOUT_TIMEOUT_MS まで。opt.optional（向き・判断の
 * 枝の出口を比べるための試し）は、1 回目にかかった時間の 3 倍 + 2 秒まで — 間に合わなければ { optional: true } の失敗で、正典はその試しを
 * 飛ばす（前の並びを使う）
 */
function makeLayout(what: { nodes: number; edges: number }): (graph: unknown, opt?: { optional?: boolean }) => Promise<unknown> {
    const deadline = Date.now() + LAYOUT_TIMEOUT_MS;
    let firstMs = 0;
    const tooSlow = () => new ToolError('INVALID',
        `図を並べるのに ${Math.round(LAYOUT_TIMEOUT_MS / 1000)} 秒を超えたので止めました（ノード ${what.nodes} 個・線 ${what.edges} 本）。線の多い図・大きな図は分けて描いてください（グループごと・段ごとの図に）`,
        { reason: 'layout-timeout', timeoutMs: LAYOUT_TIMEOUT_MS, nodes: what.nodes, edges: what.edges });
    return (graph, opt) => {
        const t0 = Date.now();
        const optional = !!(opt && opt.optional);
        const until = optional ? Math.min(deadline, t0 + firstMs * 3 + 2000) : deadline;
        return layoutWorker.layout(graph, until, () => (optional ? Object.assign(new Error('optional layout skipped'), { optional: true }) : tooSlow()))
            .then((r) => { if (!firstMs) { firstMs = Date.now() - t0; } return r; });
    };
}

// ═══════════════════════════════════════════════════════════════════════════
// 書く（diagram・tidy・place-icon — fractal_canvas と同じ決まり）
// ═══════════════════════════════════════════════════════════════════════════

interface WriteEnv {
    target: string;
    /** この枠の中で読んだキャンバスの中身（書く直前に読み直して比べる） */
    raw: string;
    root: string;
    realRoot: string;
    ctx: WriteCtx;
    state: { activeLayer: string | null; activeLayerChosen: boolean };
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    doc: any;
}
type OpFn = (a: DiagramArgs, env: WriteEnv) => Promise<Json>;

/** 引数の対象（path / create）を確かめる（並べる前 — 違えば何も読まない・並べない） */
function targetOf(a: DiagramArgs): { canvasPath?: string; outPath?: string; mdPath?: string; root: string } {
    if ((a.path === undefined) === (a.create === undefined)) {
        throw new ToolError('INVALID', 'path（今あるキャンバス）か create（新しく作る: "tree" / "node" / "md"）のどちらか 1 つを指定してください');
    }
    if (typeof a.title === 'string' && a.title.length > MAX_CANVAS_NAME) { throw new ToolError('INVALID', `title は ${MAX_CANVAS_NAME} 字までです`); }
    if (a.path !== undefined) {
        const canvasPath = requireAbs(a.path, 'path');
        requireFile(canvasPath, 'path', '.canvas');
        return { canvasPath, root: requireNoteRoot(canvasPath, 'path') };
    }
    if (a.create === 'tree') {
        if (a.noteDir === undefined) { throw new ToolError('INVALID', 'create: "tree" には noteDir（Notes フォルダ）が要ります'); }
        return { root: noteRootOfNotesDir(requireAbs(a.noteDir, 'noteDir'), 'noteDir') };
    }
    if (a.create === 'node') {
        if (a.note === undefined || a.target === undefined || a.target === '') { throw new ToolError('INVALID', 'create: "node" には note（.out）と target（ノードの id か本文）が要ります'); }
        if (a.title !== undefined) { throw new ToolError('INVALID', 'ノードのキャンバスの題はノードの文字です（title は付けない — 図の題は name）'); }
        const outPath = requireAbs(a.note, 'note');
        requireFile(outPath, 'note', '.out');
        return { outPath, root: requireNoteRoot(outPath, 'note') };
    }
    if (a.create === 'md') {
        if (a.md === undefined) { throw new ToolError('INVALID', 'create: "md" には md（キャンバスを持たせる md の絶対パス）が要ります'); }
        const mdPath = requireAbs(a.md, 'md');
        requireFile(mdPath, 'md');
        if (!/\.(md|markdown)$/i.test(mdPath)) { throw new ToolError('INVALID', `md は .md ファイルを指定してください（${mdPath}）`); }
        return { mdPath, root: requireNoteRoot(mdPath, 'md') };
    }
    throw new ToolError('INVALID', `create は "tree" / "node" / "md" のどれかです（${String(a.create)}）`);
}

/** キャンバスの中身を読む（書く対象 — 読めない・新しい version は断る） */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function parseForWrite(target: string, raw: string): any {
    const parsed = CM.parseCanvas(raw, { id: path.basename(target, '.canvas') });
    if (!parsed.ok || !parsed.canvas) {
        throw new ToolError('INVALID', `キャンバスが ${parsed.error === 'invalid-json' ? 'JSON として読めません' : 'Fractal のキャンバスの形ではありません'}（上書きしません）: ${target}`, { absPath: target, parseError: parsed.error ?? 'invalid-shape' });
    }
    if (parsed.readOnly) {
        throw new ToolError('READ_ONLY', `このキャンバスはこの版の Fractal より新しい version（${String(parsed.canvas.version)}）で書かれているので書きません: ${target}`, { absPath: target, version: parsed.canvas.version });
    }
    return parsed.canvas;
}

/** runWrite の中でキャンバスを読み（create なら作り）・op を当て・書く直前に読み直して比べてから書く */
async function writeCanvas(a: DiagramArgs, fn: OpFn): Promise<Json> {
    const t = targetOf(a);
    const realRoot = t.root;
    const out = await runWrite({ roots: [t.root], dryRun: a.dryRun }, { canvasPath: t.canvasPath, outPath: t.outPath, mdPath: t.mdPath, root: t.root }, async (x, ctx) => {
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
        const doc = parseForWrite(target, raw);
        const before = CM.clone(doc);
        const state = { activeLayer: null as string | null, activeLayerChosen: false };
        if (a.layer !== undefined) {
            const info = CM.layerInfo(doc);
            if (!CM.chooseActiveLayer(info, state, String(a.layer))) {
                throw new ToolError('NOT_FOUND', `layer「${a.layer}」がありません（fractal_get の canvas.layers の id。"" = 一番奥のレイヤー）`, { layer: a.layer });
            }
        }
        const capItems = Math.max(MAX_CANVAS_ITEMS, doc.items.length), capEdges = Math.max(MAX_CANVAS_EDGES, doc.edges.length);
        const r = await fn(a, { target, raw, root: x.root, realRoot, ctx, state, doc });
        if (doc.items.length > capItems || doc.edges.length > capEdges) {
            throw new ToolError('INVALID', `item は ${capItems} 個・線は ${capEdges} 本までです（この後で item ${doc.items.length} 個・線 ${doc.edges.length} 本 — キャンバスを分けてください）`);
        }
        const text: string = CM.serializeCanvas(doc);
        await writeCanvasIfUnchanged(target, raw, text);
        const known = r.__known as Set<string> | undefined;
        delete r.__known;
        return {
            op: a.op, absPath: target, noteDir: x.root, canvasId: doc.id, title: doc.title, version: doc.version,
            ...(ctx.dryRun ? {} : { contentHash: hashOfBuffer(text) }),
            ...(createdInfo ? { canvasCreated: createdInfo } : {}),
            ...r,
            ...compactChanges(changedIds(before, doc), known),
            ...lockNote(lock),
            hint: ctx.dryRun
                ? 'dryRun — 書いていません（contentHash は返しません）。書くときは dryRun を外して同じ引数で。'
                : '次は check の結果を見て、preview（op: "preview"・path・frame に diagram.frame / tidy.frame — AI 用の絵）で見た目を確かめる。直すときは tidy・fractal_canvas。続けて書くときは contentHash を expectedHash に。',
        };
    });
    return finish(out);
}

/**
 * 変わった item・線（changedIds）の返す形: 増えた item・線は数だけ（id は返り値の ids・groups・edgeIds・diagram.frame にある — 同じ id を 2 回
 * 返さない: 2026-12-16 の見直し 17）。known に無い増えた item（時間の流れの軸の点・実行中の箱など）だけ extra に id を
 */
function compactChanges(ch: Json, known?: Set<string>): Json {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const c = ch as any;
    const shrink = (o: { added: string[]; changed: string[]; removed: string[] } & Json) => {
        const extra = known ? o.added.filter((id) => !known.has(id)) : [];
        const rest: Json = { ...o, added: o.added.length };
        if (extra.length) { rest.extra = extra; }
        return rest;
    };
    return { items: shrink(c.items), edges: shrink(c.edges), layers: c.layers };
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

/** placeCanvasIcon と同じ失敗のわけ → ToolError */
function iconError(err: string, detail: string | undefined, req: { library?: string; path?: string }): ToolError {
    const what = `アイコン（library: ${JSON.stringify(req.library)}, icon: ${JSON.stringify(req.path)}）`;
    if (err === 'not-found') { return new ToolError('NOT_FOUND', `${what} が今のアイコン集（置き場 ~/.fractal/icon-libraries.json）にありません（icons で探した library と path を渡す）`, { error: err }); }
    if (err === 'too-large') { return new ToolError('INVALID', `${what} が大きすぎます（2MB まで）`, { error: err }); }
    if (err === 'not-image') { return new ToolError('INVALID', `${what} は SVG / PNG の中身ではありません`, { error: err }); }
    return new ToolError('FAILED', `${what} を${err === 'read-failed' ? '読めません' : '写せません'}でした${detail ? `: ${detail}` : ''}`, { error: err, detail });
}

/** 読んだアイコン（写す前）と、画面と同じ置く大きさ（正典 iconItemSize — 元の大きさから） */
interface ReadIcon { data: CanvasIconData; w: number; h: number }

/** アイコンを引き当てて読む（書かない — 並べる前に元の大きさを知る）。libs = 置き場の集の並び。memo = 同じアイコンは 1 回だけ読む */
async function readIcon(libs: IconLibraryEntry[], hit: CanvasIconHit, memo: Map<string, ReadIcon>): Promise<ReadIcon> {
    const key = hit.library + '\n' + hit.path;
    const got = memo.get(key);
    if (got) { return got; }
    const d = await readCanvasIcon(libs, { library: hit.library, path: hit.path });
    if ('error' in d) { throw iconError(d.error, d.detail, { library: hit.library, path: hit.path }); }
    const nat = imageNaturalSize(d.buffer);
    const size = CM.iconItemSize(nat ? nat.w : 0, nat ? nat.h : 0);
    const v = { data: d, w: size.w, h: size.h };
    memo.set(key, v);
    return v;
}

/**
 * 読んだアイコンを写す（書き込みの枠の中 — runWrite が記録する）。同じ中身の写しがあれば使い回す（正典 writeCanvasIcon）。dryRun は本物の images/ に
 * 同じ中身の写しがあるかを見る（写しの images/ は中身の無いファイル — 本番と同じ src を返す: 2026-12-16 の見直し 14）
 */
async function copyIcon(env: WriteEnv, ic: ReadIcon, memo: Map<CanvasIconData, { src: string; label: string; icon: { library: string; path: string } }>): Promise<{ src: string; label: string; icon: { library: string; path: string } }> {
    const got = memo.get(ic.data);
    if (got) { return got; }
    const t = iconTarget(env);
    let placed: { src: string; label: string; icon: { library: string; path: string } } | null = null;
    if (env.ctx.dryRun) {
        const real = (p: string) => path.join(env.realRoot, path.relative(env.root, p));
        const same = await findSameCanvasImageData(real(t.canvasPath), real(t.imageDir), ic.data.buffer, ic.data.fileName);
        if (same) { placed = { src: same.src, label: ic.data.label, icon: { library: ic.data.icon.library, path: ic.data.icon.path } }; }
    }
    if (!placed) {
        const r = await writeCanvasIcon(ic.data, t);
        if ('error' in r) { throw iconError(r.error, r.detail, { library: ic.data.icon.library, path: ic.data.icon.path }); }
        placed = r;
    }
    memo.set(ic.data, placed);
    return placed;
}

/** 返すアイコンの形（icons の結果・候補 — { library, path } をそのまま node.icon・place-icon に渡せる） */
function iconOut(h: CanvasIconHit): Json {
    return { library: h.library, path: h.path, name: h.name, category: h.category, libraryName: h.libraryName };
}

/**
 * 置き場のアイコン集（spec 20261216-0347-icon-library-manager D7 — 画面と同じ正典 loadCanvasIconLibraries。置き場がまだ無ければ前の設定から 1 回だけ
 * 移す）。1 つも無ければわけ付きで断る（place-icon・ノードの icon）
 */
function iconLibrariesOrFail(): IconLibraryEntry[] {
    const { libraries, store } = loadCanvasIconLibraries();
    if (!libraries.length) { throw new ToolError('NOT_FOUND', iconLibrariesReason(store), { store: iconStoreOut(store), ...legacySettingsOut(store) }); }
    return libraries;
}

/** check の返り値を短く（返り値に入れる形） */
function checkSummary(res: Json): Json {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const r = res as any;
    return { ok: r.ok, total: r.total, counts: r.counts, issues: r.issues, ...(r.truncated ? { truncated: true } : {}), preview: r.preview, ...(r.reason ? { reason: r.reason } : {}), ...(r.scope && r.scope.notChecked ? { notChecked: r.scope.notChecked } : {}) };
}

// ── diagram ──

/** 角のアイコンを付けるグループ（アイコンフレーム — ユーザー依頼 2026-12-16）: 集のアイコン・読んだ中身・いちばん多い色・名前から自動で決めたか */
interface GroupIcon { hit: CanvasIconHit; ic: ReadIcon; color: string | null; auto: boolean }

/**
 * アイコンフレームの色にするアイコンのいちばん多い色（画面の「フレームにする」と同じ数え方 — 画素にして正典 CanvasModel.dominantColorOfPixels:
 * canvas-png の iconDominantColor。取れなければ null — 型のグループの色）
 */
function iconColorOf(ic: ReadIcon): Promise<string | null> {
    return iconDominantColor(ic.data.buffer, ic.data.ext);
}

/**
 * ノードの icon・グループの icon（角のアイコン）を 1 つに決めて読む（並べる前 — 書かない）。渡した icon（探す語・{ library, path }）は画面の
 * アイコンの一覧と同じ探し方（正典 resolveCanvasIcon）— 決まらなければ何も書かずに AMBIGUOUS / NOT_FOUND と候補（error.nodes / error.groups）。
 * ノードのどれかが集のアイコンを使う図（図の種類は問わない — ユーザー依頼 2026-12-16）では、icon を渡していない（false でない）グループを名前から
 * 自動で探す（正典 matchGroupIcon — 置き場の全部の集から控えめに。いくつか当たれば、ノードのアイコンにいちばん多く使った集のものを先に。決まらない・
 * 読めないときは付けない — 断らない）。ノードにアイコンの無い図（図形だけ）は自動で付けない
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function resolveIcons(spec: any): Promise<{ sizes: Record<string, { w: number; h: number }>; read: Record<string, ReadIcon>; groups: Record<string, GroupIcon> }> {
    const sizes: Record<string, { w: number; h: number }> = {};
    const read: Record<string, ReadIcon> = {};
    const groups: Record<string, GroupIcon> = {};
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const withIcon = spec.nodes.filter((n: any) => !!n.icon);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const pinned = spec.groups.filter((g: any) => !!g.icon);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const auto = withIcon.length ? spec.groups.filter((g: any) => g.icon === null && !!g.label) : [];
    if (!withIcon.length && !pinned.length) { return { sizes, read, groups }; }
    // 渡した icon があればアイコン集が要る（無ければわけ付きで断る）
    const libs: IconLibraryEntry[] = iconLibrariesOrFail();
    const list: CanvasIconList = await listCanvasIconLibraries(libs);
    // 先に渡したものを全部 1 つに決める（画面のアイコンの一覧と同じ探し方: 正典 resolveCanvasIcon）
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const failedNodes: any[] = [], failedGroups: any[] = [];
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const picked: Array<{ n: any; hit: CanvasIconHit }> = [];
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const pickedGroups: Array<{ g: any; hit: CanvasIconHit; auto: boolean }> = [];
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const requestOf = (icon: any) => (icon.query !== undefined ? icon.query : { library: icon.library, path: icon.path });
    for (const n of withIcon) {
        const req = requestOf(n.icon);
        const r = resolveCanvasIcon(list, req);
        if ('error' in r) { failedNodes.push({ node: n.id, icon: req, error: r.error, candidates: r.candidates.map(iconOut) }); } else { picked.push({ n, hit: r.icon }); }
    }
    for (const g of pinned) {
        const req = requestOf(g.icon);
        const r = resolveCanvasIcon(list, req);
        if ('error' in r) { failedGroups.push({ group: g.id, icon: req, error: r.error, candidates: r.candidates.map(iconOut) }); } else { pickedGroups.push({ g, hit: r.icon, auto: false }); }
    }
    if (failedNodes.length || failedGroups.length) {
        const amb = failedNodes.concat(failedGroups).some((f) => f.error === 'ambiguous');
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const why = (f: any, who: string) => `${who}: ${JSON.stringify(f.icon)} → ${f.error === 'ambiguous' ? '候補 ' + f.candidates.length + ' 個' : '見つかりません'}`;
        const parts = failedNodes.map((f) => why(f, f.node)).concat(failedGroups.map((f) => why(f, 'グループ ' + f.group)));
        const what = failedNodes.length && failedGroups.length ? 'ノード・グループのアイコン' : (failedNodes.length ? 'ノードのアイコン' : 'グループのアイコン');
        const where = [failedNodes.length ? 'error.nodes[].candidates' : '', failedGroups.length ? 'error.groups[].candidates' : ''].filter(Boolean).join('・');
        const into = [failedNodes.length ? 'node.icon' : '', failedGroups.length ? 'group.icon' : ''].filter(Boolean).join('・');
        throw new ToolError(amb ? 'AMBIGUOUS' : 'NOT_FOUND',
            `${what}が 1 つに決まりません（${parts.join(' / ')}）。書いていません。候補（${where}）の { library, path } をそのまま ${into} に渡すか、語を足して絞ってください`
            + (failedGroups.length ? '（グループに角のアイコンを付けないなら group.icon: false）' : ''),
            { ...(failedNodes.length ? { nodes: failedNodes } : {}), ...(failedGroups.length ? { groups: failedGroups } : {}) });
    }
    // 名前から自動で（決まらなければ付けない）。いくつか当たれば、ノードのアイコンにいちばん多く使った集のもの
    const usage: Record<string, number> = {};
    for (const { hit } of picked) { usage[hit.library] = (usage[hit.library] || 0) + 1; }
    for (const g of auto) {
        const hit = matchGroupIcon(list, g.label, { usage });
        if (hit) { pickedGroups.push({ g, hit, auto: true }); }
    }
    const memo = new Map<string, ReadIcon>();
    for (const { n, hit } of picked) {
        const ic = await readIcon(libs, hit, memo);
        if (!n.label) { n.label = ic.data.label; }
        sizes[n.id] = { w: ic.w, h: ic.h };
        read[n.id] = ic;
    }
    for (const { g, hit, auto: byName } of pickedGroups) {
        let ic: ReadIcon;
        try {
            ic = await readIcon(libs, hit, memo);
        } catch (e) {
            if (byName) { continue; }   // 自動で決めたアイコンが読めない: 付けない（今のフレーム — 断らない）
            throw e;
        }
        groups[g.id] = { hit, ic, color: await iconColorOf(ic), auto: byName };
    }
    return { sizes, read, groups };
}

/** 返り値の groupIcons（アイコンフレームにしたグループ: どの集のどのアイコンか・名前から自動で決めたか・アイコンの色 — null = 型のグループの色） */
function groupIconsOut(groups: Record<string, GroupIcon>): Json {
    const out: Json = {};
    for (const id of Object.keys(groups)) {
        const g = groups[id];
        out[id] = { name: g.hit.name, library: g.hit.library, libraryName: g.hit.libraryName, path: g.hit.path, auto: g.auto, iconColor: g.color };
    }
    return out;
}

async function opDiagram(a: DiagramArgs): Promise<Json> {
    targetOf(a);   // 対象の引数を先に確かめる（違えば並べない）
    const spec = D.normalizeDiagram({ kind: a.kind, style: a.style, direction: a.direction, name: a.name, nodes: a.nodes, groups: a.groups, edges: a.edges });
    spec.__normalized = true;
    // 並べる（書き込みの枠の外 — キャンバスは読まない。アイコンは読むだけ）。角のアイコンを付けるグループは、並べるときに内側の上の余白を広げ
    // （中身がアイコンに重ならない）、色をアイコンのいちばん多い色に（AI が渡した color・role が先 — 正典 groupColor）
    const icons = await resolveIcons(spec);
    const groupIcons: Record<string, { color: string | null }> = {};
    for (const id of Object.keys(icons.groups)) { groupIcons[id] = { color: icons.groups[id].color }; }
    const plan = await D.planDiagram(spec, { layout: makeLayout({ nodes: spec.nodes.length, edges: spec.edges.length }), icons: icons.sizes, groupIcons });
    return writeCanvas(a, async (_a, env) => {
        // 並べ終わってから写す（並べている間に止められても images/ に写しを残さない）。同じ中身は 1 つの写しを使い回す（ノードとグループでも）
        const iconItems: Record<string, Json> = {};
        const groupIconItems: Record<string, Json> = {};
        const copied = new Map<CanvasIconData, { src: string; label: string; icon: { library: string; path: string } }>();
        for (const id of Object.keys(icons.read)) {
            const c = await copyIcon(env, icons.read[id], copied);
            iconItems[id] = { src: c.src, label: c.label, icon: c.icon };
        }
        for (const id of Object.keys(icons.groups)) {
            const c = await copyIcon(env, icons.groups[id].ic, copied);
            groupIconItems[id] = { src: c.src, icon: c.icon };
        }
        const at = a.x !== undefined || a.y !== undefined ? { x: Number(a.x ?? 0), y: Number(a.y ?? 0) } : D.freeSpot(env.doc);
        const res = D.applyPlan(env.doc, plan, { x: at.x, y: at.y, state: env.state, iconItems, groupIcons: groupIconItems });
        const ids: Record<string, string> = {};
        Object.keys(res.nodes).forEach((k) => { if (!k.startsWith('__')) { ids[k] = res.nodes[k]; } });
        const edgeIds: Record<string, string> = {};
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        res.edges.forEach((e: any) => { if (/^e\d+$/.test(e.key)) { edgeIds[e.key.slice(1)] = e.id; } else if (/^p\d+$/.test(e.key)) { edgeIds['parent:' + spec.nodes[Number(e.key.slice(1))].id] = e.id; } });
        const known = new Set<string>([res.frame, ...Object.values(ids), ...Object.values(res.groups as Record<string, string>), ...Object.values(edgeIds)]);
        const frame = CM.findItem(env.doc, res.frame);
        const check = CHK.checkCanvas(env.doc, { frame: res.frame, maxIssues: a.maxIssues });
        return {
            diagram: { kind: spec.kind, style: spec.style, direction: plan.direction || spec.direction, frame: res.frame, box: { x: frame.x, y: frame.y, w: frame.w, h: frame.h }, nodes: spec.nodes.length, edges: spec.edges.length, groups: spec.groups.length },
            ids, groups: res.groups, edgeIds,
            ...(Object.keys(icons.groups).length ? { groupIcons: groupIconsOut(icons.groups) } : {}),
            ...(res.skipped.length ? { skipped: res.skipped } : {}),
            ...(res.adopted && (res.adopted.shown || res.adopted.unlocked) ? { layerNotice: { layerId: res.adopted.layer.id, shown: res.adopted.shown, unlocked: res.adopted.unlocked } } : {}),
            check: checkSummary(check),
            __known: known,
        };
    });
}

// ── tidy ──

async function opTidy(a: DiagramArgs): Promise<Json> {
    if (a.path === undefined) { throw new ToolError('INVALID', 'tidy は今あるキャンバス（path）だけです'); }
    const t0 = targetOf(a);
    // 読んだ中身から並べる（書き込みの枠の外）。枠の中で読み直して同じ中身のときだけ当てる
    const raw0 = fs.readFileSync(t0.canvasPath as string, 'utf8');
    checkExpectedHash(t0.canvasPath as string, a.expectedHash);
    const doc0 = parseForWrite(t0.canvasPath as string, raw0);
    const nodes = Array.isArray(doc0.items) ? doc0.items.length : 0, edges = Array.isArray(doc0.edges) ? doc0.edges.length : 0;
    const t = await D.planTidy(doc0, { frame: a.frame, ids: a.ids, kind: a.kind, direction: a.direction, layout: makeLayout({ nodes, edges }) });
    return writeCanvas(a, async (_a, env) => {
        if (env.raw !== raw0) {
            throw new ToolError('CONFLICT', `${path.basename(env.target)} が、並べ直している間に変わりました（画面の保存・同期・ほかの書き込み）。書き込んでいません。もう一度 tidy してください。`,
                { absPath: env.target, currentHash: hashOfBuffer(env.raw) });
        }
        const r = D.applyTidy(env.doc, t, env.state);
        const check = CHK.checkCanvas(env.doc, t.outer ? { frame: t.outer, maxIssues: a.maxIssues } : { ids: t.members, maxIssues: a.maxIssues });
        return { tidy: { kind: t.kind, direction: t.direction, frame: t.outer, moved: r.moved.length, edges: r.edges.length }, check: checkSummary(check) };
    });
}

// ── place-icon ──

async function opPlaceIcon(a: DiagramArgs, env: WriteEnv): Promise<Json> {
    if (!a.icon) { throw new ToolError('INVALID', 'place-icon には icon（icons が返した path と library、または探す語 — "s3" など）が要ります'); }
    const libs = iconLibrariesOrFail();
    const list = await listCanvasIconLibraries(libs);
    // library + path（icons が返した一意の指定 — library は集の key・画面の名前・フォルダの名前のどれでも）・path だけ（どの集でも 1 つ）が一覧に
    // あればそれ、無ければ icon を探す語として（library で集を絞る）1 つに決める
    let r = resolveCanvasIcon(list, { library: a.library, path: a.icon });
    if ('error' in r && r.error === 'not-found') { r = resolveCanvasIcon(list, a.icon, { library: a.library }); }
    if ('error' in r) {
        throw new ToolError(r.error === 'ambiguous' ? 'AMBIGUOUS' : 'NOT_FOUND',
            r.error === 'ambiguous' ? `icon ${JSON.stringify(a.icon)} に当たるアイコンが ${r.candidates.length} 個あります（candidates の library と path を渡す・語を足して絞る）。書いていません`
                : `icon ${JSON.stringify(a.icon)} に当たるアイコンが今のアイコン集にありません（icons で探す）。書いていません`,
            { candidates: r.candidates.map(iconOut) });
    }
    const ic = await readIcon(libs, r.icon, new Map());
    const w = a.w !== undefined ? Number(a.w) : ic.w, h = a.h !== undefined ? Number(a.h) : ic.h;
    if (!(w > 0) || !(h > 0)) { throw new ToolError('INVALID', 'w・h は 0 より大きい数にしてください'); }
    const placed = await copyIcon(env, ic, new Map());
    const at = a.x !== undefined || a.y !== undefined ? { x: Number(a.x ?? 0), y: Number(a.y ?? 0) } : D.freeSpot(env.doc);
    const label = a.label !== undefined ? String(a.label) : placed.label;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const step = CM.applyChange(env.doc, () => CM.placeItem(env.doc, 'image', { x: at.x, y: at.y, w, h, src: placed.src, label, icon: placed.icon }), env.state) as any;
    const it = step.value;
    return {
        item: { id: it.id, x: it.x, y: it.y, w: it.w, h: it.h, src: it.src, label: it.label, icon: it.icon, ...(it.layer ? { layer: it.layer } : {}) },
        ...(step.adopted && (step.adopted.shown || step.adopted.unlocked) ? { layerNotice: { layerId: step.adopted.layer.id, shown: step.adopted.shown, unlocked: step.adopted.unlocked } } : {}),
        __known: new Set<string>([String(it.id)]),
    };
}

// ═══════════════════════════════════════════════════════════════════════════
// 読むだけ（check・preview・icons）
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
        op: 'check', absPath: target, contentHash: hashOfBuffer(raw), ...checkSummary(res), scope: res.scope,
        hint: res.ok ? '問題はありません。preview（AI 用の絵 — 同じ path・frame）で見た目も確かめる。'
            : res.total ? '問題の ids・edges を直す（並べ直すなら tidy・個別には fractal_canvas の move / resize / update）。直したらもう一度 check。'
                : `${res.reason || '確かめられませんでした'}（非表示のレイヤーのものは画面に描かれないので見ません — レイヤーを表示するか、ほかの frame・ids で）`,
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
    // spec 20261216-0347-icon-library-manager D7: 置き場の集（画面のアイコンの一覧・fractal_icon_libraries と同じ並び・名前）。置き場の様子は store、
    // 置き場が無くて前の設定から移そうとした呼び出しだけ settings（読んだ settings.json ごとの様子 — 中身は返さない）
    const { libraries: entries, store } = loadCanvasIconLibraries();
    const where = { store: iconStoreOut(store), ...legacySettingsOut(store) };
    if (!entries.length) {
        return { ok: true, op: 'icons', configured: false, reason: iconLibrariesReason(store), libraries: [], icons: [], ...where };
    }
    const list = await listCanvasIconLibraries(entries);
    const limit = Math.max(1, Math.min(ICONS_MAX_LIMIT, Math.floor(Number(a.limit) || ICONS_DEFAULT_LIMIT)));
    const libs = list.libraries;
    // 画面のアイコンの一覧の検索欄と同じ探し方（名前・分類・集の名前・頭文字と略称 — 正典 searchCanvasIcons）
    const hits = searchCanvasIcons(list, String(a.query || ''), { library: a.library });
    const reasons: Record<string, string> = { missing: 'フォルダがありません', 'not-folder': 'フォルダではありません', unreadable: '読めません（権限・応答しない）', invalid: '絶対パスではありません' };
    return {
        ok: true, op: 'icons', configured: true,
        // id = 置き場の集の id（fractal_icon_libraries の library に渡せる）
        libraries: libs.map((L) => ({ library: L.key || L.configured, name: L.name, ...(L.id ? { id: L.id } : {}), status: L.status, count: L.count, ...(L.status !== 'ok' ? { reason: reasons[L.status] || L.status } : {}), ...(L.truncated ? { truncated: true } : {}), ...(L.capped ? { capped: true } : {}) })),
        total: hits.length,
        icons: hits.slice(0, limit).map(iconOut),
        ...(hits.length > limit ? { more: hits.length - limit, hint: `ほかに ${hits.length - limit} 個 — query で絞る（語は空白で区切る・全部を含むもの）` } : {}),
        ...(list.omittedLibraries ? { omittedLibraries: list.omittedLibraries } : {}),
        ...where,
    };
}
