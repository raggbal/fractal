/**
 * canvas-mcp-write.spec.ts — MCP でキャンバスを書く（spec 20261215-1541-mcp-canvas-write / ADR-0022 — fractal_canvas）
 *
 * - MCW-AC-1: fractal_canvas の op（item・線・重なり順・レイヤー・フレームの見た目・アイコンをフレームに・写す）が、画面で同じ操作をしたのと同じ中身に
 *   なる。比べる相手は (1) 画面が使う正典に同じ並びで直接かけた結果（canvas.js の change・placeNewItem・moveByKey・deleteSelection・copySelection →
 *   pasteInternal・layerOp・finishIconFrames・resize のドラッグと同じ関数の並び — 下の Screen）と (2) 本物の画面（test/html/standalone-canvas.html —
 *   canvas.js / canvas-model.js そのもの）で同じ操作をして保存された中身。画面が切り出した正典（applyChange・activeLayerIndex・movingItemIds・
 *   movingEdgeIds・pickableIds・isPickable）を通っていることも確かめる。書いたあとの doctor が新しい問題を出さない。ops の 1 つが失敗したら何も書かない・
 *   ref・dryRun・古い contentHash は CONFLICT・LOCKED・読み取り専用 / 壊れた / note の外は断る
 * - MCW-AC-2: キャンバスを作る（ツリー・ノード・md — 画面と同じ関数・同じ登録と印）・画像 / ファイル / リンクカード（画面の貼り付けと同じ写し・50MB・
 *   In-App リンク）・link の scheme・fractal_modify set-text でキャンバスのノードの題も変わる
 * - MCW-AC-5 TC-PERF-01: 2000 item のキャンバスで 10 op の書き込みが 1 秒以内
 * - MCW-AC-6: plugin の説明（SKILL.md・structure.md・server の説明文）に「キャンバスは書かない」が残らず、fractal_canvas の op と例がある
 *
 * bundle（agent-capability/plugin/server/server.mjs = npm run compile / node agent-capability/server-src/build.mjs）を子プロセスで起動し、改行区切りの
 * JSON-RPC で話す（canvas-mcp.spec.ts と同じ — 本物の bundle を通す）。fixture・比べる中身は正典 canvas-model で作る・読む。
 * 落ちることの確かめ方（2026-12-15）: canvas.js の change / movingIds / pickableIds / activeLayerIndex を切り出す前に戻す → 「画面は切り出した正典を
 * 通る」が落ちる。agent-capability/server-src/src/tools-canvas.ts の move を movingItemIds でなく渡した ids だけ動かすように変える → 「画面の矢印キー
 * と同じ」「同じ並びで直接かけた結果と同じ」が落ちる（戻したら作り直す）
 * - MCW-AC-1（2026-12-15 の 2 回目の切り出し — 画面の操作の手順は正典の関数 1 つ）: 置く（placeItem）・矢印キーの押し続け（moveSelection → moveBy）・
 *   ドラッグ（beginDragMove → dragMoveTo）・大きさ（beginResize → resizeTo）・消す（removeSelection）・写す（copyFragment → pasteFragment）・重なり順
 *   （zOrderTargetIds / zOrderChanges / applyZOrder）・レイヤーへ移す（moveSelectionToLayer）・レイヤーの一覧（…OnList・chooseActiveLayer・既定の名前）・
 *   アイコンをフレームに（iconsToFrames）・画像の大きさ（imageItemSize + imageNaturalSize）ごとに、本物の画面で同じ操作をして保存された中身と fractal_canvas の
 *   中身が同じ・画面がその正典の関数を呼ぶ（window.CanvasModel を数える）。画像の元の大きさの読み方は本物の Chromium の naturalWidth と比べる。
 *   落ちることの確かめ方（2026-12-15）: canvas.js を切り出す前に戻す → 画面の 12 本（呼ぶ数）が落ちる・tools-canvas.ts を前に戻す → 画像の大きさの 2 本が
 *   落ちる・MCP の copy を extractFragment だけに / remove を keepEdgeIds なしに（手順の写しがずれた形）→ 写す・消すの 4 本が落ちる・imageNaturalSize の
 *   Exif の向きを外す → 画像の 2 本が落ちる
 */
import { test, expect, Page } from '@playwright/test';
import { execFileSync } from 'child_process';
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { McpTestClient, MCP_SERVER } from '../utils/mcp-client';
import { imageNaturalSize } from '../../src/shared/notes-canvas-host';

// eslint-disable-next-line @typescript-eslint/no-var-requires
const CM = require('../../src/shared/canvas-model.js');
const ROOT = path.resolve(__dirname, '../..');

let tmpRoot: string;
let trashDir: string;
test.beforeAll(() => {
    tmpRoot = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'canvas-mcw-')));
    trashDir = path.join(tmpRoot, '_trash');
});
test.afterAll(() => {
    try { fs.rmSync(tmpRoot, { recursive: true, force: true }); } catch { /* ignore */ }
});

let c: McpTestClient;
test.beforeEach(async () => {
    expect(fs.existsSync(MCP_SERVER), 'plugin/server/server.mjs が無い（npm run compile か node agent-capability/server-src/build.mjs）').toBe(true);
    c = new McpTestClient({ FRACTAL_TRASH_DIR: trashDir });
    await c.init();
});
test.afterEach(() => c.close());

async function ok(name: string, args: object): Promise<any> {
    const r = await c.call(name, args);
    expect(r.isError, `${name} ${JSON.stringify(args).slice(0, 400)} → ${r.text.slice(0, 1500)}`).toBe(false);
    return r.json;
}
/** isError の返り値の error（{ code, message, ... }）。引数の型の検査（zod）で断られたものは { message } */
async function fail(name: string, args: object): Promise<any> {
    const r = await c.call(name, args);
    expect(r.isError, `${name} は失敗するはず → ${r.text.slice(0, 600)}`).toBe(true);
    return r.json?.error ?? { message: r.text };
}

// ─── fixture ─────────────────────────────────────────

function put(p: string, content: string | Buffer): void {
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, content);
}
const hashOf = (p: string) => crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex').slice(0, 16);
const readJson = (p: string) => JSON.parse(fs.readFileSync(p, 'utf8'));
const SVG = '<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"><rect width="8" height="8" fill="#f90"/></svg>';
// 1×1 の PNG（中身が画像の形 — 正典 imageKindOf）
const PNG = Buffer.from('89504e470d0a1a0a0000000d4948445200000001000000010806000000' + '1f15c4890000000d49444154789c6360000000000200015e2a2c2a0000000049454e44ae426082', 'hex');

/**
 * 画面の比べる相手にも使うキャンバス（正典で読んで書いた中身）: レイヤー 3 枚（Base・Top・Locked — Locked はロック）、フレーム fr の中に
 * 付箋 s1（Base）とロックのレイヤーの付箋 s2、外の図形 out、s1 → out の線 e1 とロックのレイヤーの線 eK、e1 に付いた線 eOn（線に付く端）、
 * フレームの中の自由な線 eFree、生存線 ln と付いた実行中の箱 act、アイコン icon
 */
function fixtureText(): string {
    const raw = {
        version: 3, id: 'board', title: 'ボード',
        items: [
            { id: 'fr', type: 'frame', x: 0, y: 0, w: 600, h: 400, text: '枠' },
            { id: 's1', type: 'sticky', x: 40, y: 40, w: 160, h: 120, text: 'S1', color: 'yellow' },
            { id: 's2', type: 'sticky', x: 260, y: 40, w: 160, h: 120, text: 'S2', color: 'yellow', layer: 'Llock' },
            { id: 'out', type: 'shape', shape: 'rect', x: 800, y: 40, w: 160, h: 100, text: '外', color: 'blue' },
            { id: 'ln', type: 'shape', shape: 'uml-lifeline', x: 40, y: 500, w: 120, h: 340, text: 'L', color: 'blue' },
            { id: 'act', type: 'shape', shape: 'uml-activation', x: 92, y: 600, w: 16, h: 100, text: '', color: 'blue' },
            { id: 'icon', type: 'image', x: 800, y: 500, w: 64, h: 64, src: 'images/ec2.svg', label: 'EC2', icon: { library: 'aws', path: 'Arch/ec2.svg' } },
        ],
        edges: [
            { id: 'e1', from: 's1', to: 'out', label: '外へ' },
            { id: 'eK', from: 's1', to: 'out', layer: 'Llock' },
            { id: 'eOn', from: 'out', toOn: { edge: 'e1', t: 0.5 }, toPoint: { x: 500, y: 100 } },
            { id: 'eFree', fromPoint: { x: 100, y: 220 }, toPoint: { x: 300, y: 320 } },
            { id: 'eL', from: 'ln', fromAnchor: { x: 0.5, y: 0.3 }, to: 'out' },
        ],
        layers: [
            { id: 'Lbase', name: 'Base', visible: true, locked: false },
            { id: 'Ltop', name: 'Top', visible: true, locked: false },
            { id: 'Llock', name: 'Locked', visible: true, locked: true },
        ],
    };
    return CM.serializeCanvas(CM.fromObject(raw, { id: 'board' }).canvas);
}

/** note（outline.note）にキャンバス id を 1 枚（台帳に登録）と、md item（doc.md）・アイコンの画像 */
function mkNote(name: string, canvasText = fixtureText(), id = 'board'): { dir: string; canvasPath: string; id: string; md: string } {
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(tmpRoot, name + '-')));
    const canvasPath = path.join(dir, `${id}.canvas`);
    put(canvasPath, canvasText);
    put(path.join(dir, 'images', 'ec2.svg'), SVG);
    const md = path.join(dir, 'doc.md');
    put(md, '# ドキュメント\n\n## 図\n\n本文\n');
    put(path.join(dir, 'outline.note'), JSON.stringify({
        version: 1, noteTitle: name, rootIds: [id, 'doc'],
        items: { [id]: { type: 'file', id, title: 'ボード', ext: 'canvas' }, doc: { type: 'file', id: 'doc', title: 'ドキュメント', ext: 'md' } },
    }, null, 2));
    return { dir, canvasPath, id, md };
}

/** 中身の id（item・線・レイヤー）を出てきた順の名前にそろえる（新しく作ったものの id は乱数 — 形だけを比べる） */
function norm(doc: any): any {
    const map = new Map<string, string>();
    const add = (id: unknown, p: string) => { if (typeof id === 'string' && !map.has(id)) { map.set(id, `${p}${map.size}`); } };
    (Array.isArray(doc.layers) ? doc.layers : []).forEach((l: any) => add(l && l.id, 'L'));
    (doc.items || []).forEach((it: any) => add(it && it.id, 'I'));
    (doc.edges || []).forEach((e: any) => add(e && e.id, 'E'));
    const walk = (v: any): any => {
        if (typeof v === 'string') { return map.get(v) ?? v; }
        if (Array.isArray(v)) { return v.map(walk); }
        if (v && typeof v === 'object') { const o: any = {}; for (const [k, x] of Object.entries(v)) { o[k] = walk(x); } return o; }
        return v;
    };
    return walk(doc);
}
const normText = (t: string) => norm(JSON.parse(t));

/** doctor の ERROR / WARN（書く前と比べる — 新しい問題を出さない） */
async function doctorProblems(dir: string): Promise<string[]> {
    const d = await ok('fractal_doctor', { noteDir: dir });
    return d.findings.filter((x: any) => x.level !== 'INFO').map((x: any) => `${x.level} ${x.check} ${x.message}`).sort();
}

/**
 * 画面が使う正典に、画面の操作と同じ並びで直接かける（MCW-AC-1 の比べる相手）。state = 画面の S.activeLayer / activeLayerChosen
 * - change = canvas.js の change（正典 applyChange — 今のレイヤーへ入れる・線の端の決め直し）
 * - add = placeNewItem（フレームは placeAtBack）・move = moveByKey・remove = deleteSelection（unpickableEdgesOn）・copy = copySelection → pasteInternal・
 *   layerOp = 一覧の操作・iconToFrame = finishIconFrames・resize = 生存線のハンドルのドラッグ
 */
class Screen {
    state: { activeLayer: string | null; activeLayerChosen: boolean } = { activeLayer: null, activeLayerChosen: false };
    constructor(public doc: any) {}
    change<T>(fn: () => T): T { return CM.applyChange(this.doc, fn, this.state).value; }
    add(type: string, props: any): any {
        return this.change(() => { const it = CM.addItem(this.doc, type, props); if (type === 'frame') { CM.placeAtBack(this.doc, [it.id]); } return it; });
    }
    connect(from: string | null, to: string | null, props: any): any { return this.change(() => CM.addEdge(this.doc, from, to, props)); }
    update(id: string, patch: any): void { this.change(() => CM.updateItem(this.doc, id, patch)); }
    frameStyle(id: string, patch: any): void { this.change(() => CM.setFrameStyle(this.doc, [id], patch)); }
    front(ids: string[]): void { if (CM.canBringToFront(this.doc, ids)) { this.change(() => CM.bringToFront(this.doc, ids)); } }
    move(ids: string[], edges: string[], dx: number, dy: number): void {
        const m = CM.movingItemIds(this.doc, ids), me = CM.movingEdgeIds(this.doc, ids, edges);
        const base = CM.captureLineEnds(this.doc);
        CM.moveItems(this.doc, m, dx, dy);
        if (me.length) { CM.moveEdges(this.doc, me, dx, dy); }
        if (base) {
            const slide: any = {};
            me.forEach((id: string) => { slide[id] = { dx, dy }; });
            CM.settleLineEnds(this.doc, base, { restart: true, points: true, slide: me.length ? slide : null });
        }
    }
    layerOp<T>(fn: () => T): T {
        return this.change(() => {
            const implicit = CM.layerInfo(this.doc).list[0].implicit;
            CM.ensureLayers(this.doc, 'Layer 1');
            if (implicit && (this.state.activeLayer === '' || this.state.activeLayer === null)) { this.state.activeLayer = this.doc.layers[0].id; }
            return fn();
        });
    }
    addLayer(name: string): any {
        const info = CM.layerInfo(this.doc);
        const above = info.list[CM.activeLayerIndex(info, this.state)].id;
        return this.layerOp(() => { const l = CM.addLayer(this.doc, { name, above, defaultName: 'Layer 1' }); this.state.activeLayer = l.id; this.state.activeLayerChosen = false; return l; });
    }
    setLocked(id: string, locked: boolean): void {
        if (this.state.activeLayer === id) { this.state.activeLayerChosen = false; }
        this.layerOp(() => CM.setLayerLocked(this.doc, id, locked));
    }
    toLayer(ids: string[], eids: string[], layer: string): void { this.change(() => CM.moveToLayer(this.doc, ids, eids, layer)); }
    iconToFrame(id: string, color: string | null): void { this.change(() => CM.iconToFrame(this.doc, id, color ? { color } : null)); }
    copy(ids: string[], eids: string[], dx: number, dy: number): string[] {
        const frag = CM.extractFragment(this.doc, ids, eids);
        const keep = new Set(CM.pickableIds(this.doc, frag.edges.map((e: any) => e.id), true));
        frag.edges = frag.edges.filter((e: any) => keep.has(e.id));
        return this.change(() => CM.pasteFragment(this.doc, frag, dx, dy, {}));
    }
    bend(id: string, pts: Array<{ x: number; y: number }>): void {
        this.change(() => {
            if (!CM.isManualEdge(CM.findEdge(this.doc, id))) { CM.setEdgesManual(this.doc, [id], true); }
            CM.setEdgePoints(this.doc, id, pts);
        });
    }
    updateEdge(id: string, patch: any): void { this.change(() => CM.updateEdge(this.doc, id, patch)); }
    remove(ids: string[]): void {
        const s = new Set(ids), info = CM.layerInfo(this.doc);
        const at = (e: any, w: string) => (CM.isPointEnd(e, w) || !e[w] ? '' : String(e[w]));
        const kept = this.doc.edges.filter((e: any) => !CM.isPickable(info, e) && (s.has(at(e, 'from')) || s.has(at(e, 'to')))).map((e: any) => e.id);
        this.change(() => CM.removeItems(this.doc, ids, { keepEdgeIds: kept }));
    }
    resizeLifeline(id: string, h: number): void {
        const it = CM.findItem(this.doc, id);
        const base = CM.captureLineEnds(this.doc);
        const ends = CM.lifelineEndOffsets(this.doc, id);
        const acts = CM.pickableIds(this.doc, CM.lifelineActivationIds(this.doc, id), false);
        CM.resizeLifeline(this.doc, id, { x: it.x, y: it.y, w: it.w, h: CM.clampLifelineHeight(h) }, ends, acts);
        if (base) { CM.settleLineEnds(this.doc, base, { restart: true }); }
    }
}

// ═══════════════════════════════════════════════════════════════════════════
// MCW-AC-1
// ═══════════════════════════════════════════════════════════════════════════

test.describe('MCW-AC-1 fractal_canvas の op は画面で同じ操作をしたのと同じ中身', () => {
    test('MCW-AC-1: item・線・重なり順・レイヤー・フレームの見た目・アイコンをフレームに・写す・消す・大きさの op の並びが、画面が使う正典に同じ並びで直接かけた結果と同じ中身（線の端・フレームの中身・version）。doctor は新しい問題を出さない', async () => {
        const f = mkNote('eq');
        const text0 = fs.readFileSync(f.canvasPath, 'utf8');
        const doctorBefore = await doctorProblems(f.dir);
        const ops = [
            { op: 'add', ref: 'n1', type: 'sticky', x: 40, y: 200, text: 'N1' },
            { op: 'add', ref: 'n2', type: 'shape', shape: 'diamond', x: 300, y: 220, color: 'red', text: '判断' },
            { op: 'connect', ref: 'c12', from: '$n1', to: '$n2', label: 'go', toEnd: 'triangle', route: 'elbow' },
            { op: 'add', ref: 'f2', type: 'frame', x: -20, y: 180, w: 520, h: 200, text: '内側', corner: 'square', stroke: 'red' },
            { op: 'update', id: '$n1', text: 'N1 改' },
            { op: 'order', ids: ['$n1'], to: 'front' },
            { op: 'move', ids: ['fr'], dx: 30, dy: 10 },
            { op: 'add-layer', ref: 'L2', name: 'Notes' },
            { op: 'add', ref: 't1', type: 'text', x: 0, y: -80, text: 'タイトル' },
            { op: 'to-layer', layer: 'Lbase', ids: ['$n2'] },
            { op: 'update', id: 'fr', color: 'blue', lineStyle: 'solid' },
            { op: 'icon-to-frame', ids: ['icon'], color: 'green' },
            { op: 'copy', ids: ['$n1', '$n2'], refs: { $n1: 'n1copy' } },
            { op: 'bend', id: 'e1', points: [{ x: 600, y: 0 }] },
            { op: 'update-edge', id: 'e1', style: 'dashed', color: 'gray' },
            { op: 'remove', ids: ['s1'] },
            { op: 'update-layer', id: 'Llock', locked: false },
            { op: 'update', id: 's2', text: 'S2 改' },
            { op: 'resize', id: 'ln', h: 520 },
        ];
        const r = await ok('fractal_canvas', { path: f.canvasPath, expectedHash: hashOf(f.canvasPath), ops });

        // 画面が使う正典に、画面の操作と同じ並びで直接かける
        const s = new Screen(CM.parseCanvas(text0, { id: 'board' }).canvas);
        const n1 = s.add('sticky', { x: 40, y: 200, text: 'N1' });
        const n2 = s.add('shape', { shape: 'diamond', x: 300, y: 220, color: 'red', text: '判断' });
        s.connect(n1.id, n2.id, { label: 'go', toEnd: 'triangle', route: 'elbow' });
        s.add('frame', { x: -20, y: 180, w: 520, h: 200, text: '内側', corner: 'square', stroke: 'red' });
        s.update(n1.id, { text: 'N1 改' });
        s.front([n1.id]);
        s.move(['fr'], [], 30, 10);
        const l2 = s.addLayer('Notes');
        s.add('text', { x: 0, y: -80, text: 'タイトル' });
        s.toLayer([n2.id], [], 'Lbase');
        s.frameStyle('fr', { color: 'blue', lineStyle: 'solid' });
        s.iconToFrame('icon', 'green');
        s.copy([n1.id, n2.id], [], 20, 20);
        s.bend('e1', [{ x: 600, y: 0 }]);
        s.updateEdge('e1', { style: 'dashed', color: 'gray' });
        s.remove(['s1']);
        s.setLocked('Llock', false);
        s.update('s2', { text: 'S2 改' });
        s.resizeLifeline('ln', 520);
        const screenText = CM.serializeCanvas(s.doc);

        const written = fs.readFileSync(f.canvasPath, 'utf8');
        expect(normText(written)).toEqual(normText(screenText));
        expect(r.contentHash).toBe(hashOf(f.canvasPath));

        // 中身の決まり（同じであることに加えて — どちらも決まりどおり）
        const d = JSON.parse(written);
        const item = (id: string) => d.items.find((x: any) => x.id === id);
        expect(d.version).toBe(3);   // 矢じりの三角（rc.9 が知らない値）
        // フレームの中身は一緒に動き、ロックのレイヤーの付箋は動かない（正典 movingItemIds — 動かしたときは s2 はロック）
        expect(item(r.refs.n1)).toMatchObject({ x: 70, y: 210, text: 'N1 改', layer: 'Ltop' });
        expect(item('s2')).toMatchObject({ x: 260, y: 40, text: 'S2 改' });
        // フレームの中の自由な線も動いた
        expect(d.edges.find((e: any) => e.id === 'eFree')).toMatchObject({ fromPoint: { x: 130, y: 230 }, toPoint: { x: 330, y: 330 } });
        // add-layer の後の add は足したレイヤーへ（画面で足したレイヤーを選ぶのと同じ）
        expect(item(r.refs.t1).layer).toBe(r.refs.L2);
        expect(d.layers.map((l: any) => l.name)).toEqual(['Base', 'Top', 'Notes', 'Locked']);
        expect(d.layers.find((l: any) => l.id === 'Llock').locked).toBe(false);
        // アイコンは直角・実線・角のアイコンのフレームに（同じ id）
        expect(item('icon')).toMatchObject({ type: 'frame', corner: 'square', lineStyle: 'solid', color: 'green', icon: { src: 'images/ec2.svg' } });
        // 写し（ref で指せる）
        expect(item(r.refs.n1copy)).toMatchObject({ type: 'sticky', text: 'N1 改', x: 90, y: 230 });
        // s1 を消した: e1 も消え、e1 に付いていた線はその場の点に、ロックのレイヤーの線 eK は点の端にして残る
        expect(d.edges.find((e: any) => e.id === 'e1')).toBeUndefined();
        expect(d.edges.find((e: any) => e.id === 'eOn').toOn).toBeUndefined();
        expect(d.edges.find((e: any) => e.id === 'eK')).toMatchObject({ to: 'out' });
        expect(d.edges.find((e: any) => e.id === 'eK').fromPoint).toBeDefined();
        // 生存線の長さを変えても実行中の箱は付いたまま
        expect(CM.lifelineActivationIds(CM.parseCanvas(written).canvas, 'ln')).toEqual(['act']);
        // 返り値: 変わった id・op ごとの結果
        expect(r.items.added).toEqual(expect.arrayContaining([r.refs.n1, r.refs.n2, r.refs.f2, r.refs.t1, r.refs.n1copy]));
        expect(r.items.removed).toEqual(['s1']);
        expect(r.edges.removed).toEqual(expect.arrayContaining(['e1']));
        expect(r.layers.added).toEqual([r.refs.L2]);
        expect(r.results.map((x: any) => x.op)).toEqual(ops.map((o) => o.op));
        // 書いたあとの doctor は新しい問題を出さない
        expect(await doctorProblems(f.dir)).toEqual(doctorBefore);
        // fractal_get は書いた中身をそのまま読む（正典の読み方）
        const g = await ok('fractal_get', { path: f.canvasPath });
        expect(g.contentHash).toBe(r.contentHash);
        expect(g.canvas).toEqual(CM.parseCanvas(written).canvas);
    });

    test('MCW-AC-1: 新しいもののレイヤーは画面と同じ決め方 — 省くと表示でロックの無いいちばん手前、ロックのレイヤーを選ぶと置くときにロックを外して知らせる（layerNotices）。非表示・ロックのレイヤーの item・線は LOCKED で何も書かない', async () => {
        const f = mkNote('layer');
        const r = await ok('fractal_canvas', { path: f.canvasPath, ops: [{ op: 'add', ref: 'a', type: 'sticky', x: 700, y: 300 }] });
        expect(readJson(f.canvasPath).items.find((x: any) => x.id === r.refs.a).layer).toBe('Ltop');   // Locked はいちばん手前だがロック

        // ロックのレイヤーの item・線は変えない（画面でも選べない）— 何も書かない
        const before = fs.readFileSync(f.canvasPath, 'utf8');
        for (const op of [
            { op: 'update', id: 's2', text: 'x' }, { op: 'move', ids: ['s2'], dx: 5 }, { op: 'remove', ids: ['s2'] },
            { op: 'connect', from: 's2', to: 'out' }, { op: 'update-edge', id: 'eK', label: 'x' }, { op: 'order', ids: ['s2'], to: 'back' },
            { op: 'copy', ids: ['s2'] }, { op: 'to-layer', layer: 'Ltop', ids: ['s2'] },
        ]) {
            const e = await fail('fractal_canvas', { path: f.canvasPath, ops: [{ op: 'add', type: 'sticky', x: 0, y: 900 }, op] });
            expect(e, JSON.stringify(op)).toMatchObject({ code: 'LOCKED', opIndex: 1, layer: { id: 'Llock', locked: true } });
        }
        expect(fs.readFileSync(f.canvasPath, 'utf8')).toBe(before);

        // レイヤーの op で外せば変えられる（同じ呼び出しの中で）
        await ok('fractal_canvas', { path: f.canvasPath, ops: [{ op: 'update-layer', id: 'Llock', locked: false }, { op: 'update', id: 's2', text: '外した' }] });
        expect(readJson(f.canvasPath).items.find((x: any) => x.id === 's2').text).toBe('外した');

        // ロック（非表示も）のレイヤーをわざわざ選んで置く: 画面と同じく表示・ロック解除に戻して知らせる
        const g = mkNote('layer-chosen');
        const r2 = await ok('fractal_canvas', { path: g.canvasPath, ops: [
            { op: 'update-layer', id: 'Llock', visible: false },
            { op: 'add', ref: 'b', type: 'sticky', x: 0, y: 900, layer: 'Llock' },
            { op: 'add', ref: 'c', type: 'sticky', x: 200, y: 900 },
        ] });
        const d2 = readJson(g.canvasPath);
        expect(d2.items.find((x: any) => x.id === r2.refs.b).layer).toBe('Llock');
        expect(d2.items.find((x: any) => x.id === r2.refs.c).layer).toBe('Llock');   // layer を付けた op の後の既定もそれ（画面でレイヤーを選ぶのと同じ）
        expect(d2.layers.find((l: any) => l.id === 'Llock')).toMatchObject({ visible: true, locked: false });
        expect(r2.layerNotices).toEqual([expect.objectContaining({ opIndex: 1, layerId: 'Llock', shown: true, unlocked: true })]);
        // 正典 applyChange に同じ状態で直接かけた結果と同じ
        const s = new Screen(CM.parseCanvas(fixtureText(), { id: 'board' }).canvas);
        s.layerOp(() => CM.setLayerVisible(s.doc, 'Llock', false));
        s.state = { activeLayer: 'Llock', activeLayerChosen: true };
        s.add('sticky', { x: 0, y: 900 });
        s.add('sticky', { x: 200, y: 900 });
        expect(norm(d2)).toEqual(normText(CM.serializeCanvas(s.doc)));
    });

    test('MCW-AC-1: ops の 1 つが失敗したら何も書かない（無い id・範囲外・ref の誤り — 写した画像も残さない）。dryRun は書かずに結果だけ・古い contentHash は CONFLICT・読み取り専用（未知の version）は READ_ONLY・壊れたキャンバスは INVALID・note の外は OUTSIDE_NOTES', async () => {
        const f = mkNote('atomic');
        const before = fs.readFileSync(f.canvasPath, 'utf8');
        const mtime = fs.statSync(f.canvasPath).mtimeMs;
        const img = path.join(tmpRoot, 'pic-atomic.png');
        put(img, PNG);
        const cases: Array<[any[], any]> = [
            [[{ op: 'add', ref: 'a', type: 'sticky', x: 0, y: 0 }, { op: 'update', id: 'nope', text: 'x' }], { code: 'NOT_FOUND', opIndex: 1 }],
            [[{ op: 'place', path: img, x: 0, y: 0 }, { op: 'connect', from: 'out', to: 'gone' }], { code: 'NOT_FOUND', opIndex: 1 }],
            [[{ op: 'add', type: 'sticky', x: 0, y: 0 }, { op: 'update-layer', id: 'Ltop', index: 9 }], { code: 'INVALID', opIndex: 1 }],
            [[{ op: 'connect', from: '$later', to: 'out' }, { op: 'add', ref: 'later', type: 'sticky', x: 0, y: 0 }], { code: 'NOT_FOUND', opIndex: 0 }],
            [[{ op: 'add', ref: 'x', type: 'sticky', x: 0, y: 0 }, { op: 'add', ref: 'x', type: 'sticky', x: 9, y: 9 }], { code: 'INVALID', opIndex: 1 }],
            [[{ op: 'connect', from: 'out', to: 'out' }], { code: 'INVALID', opIndex: 0 }],
            [[{ op: 'add', type: 'sticky', x: 0, y: 0, color: 'chartreuse' }], { code: 'INVALID', opIndex: 0 }],
            [[{ op: 'update', id: 'out', label: 'x' }], { code: 'INVALID', opIndex: 0 }],
            [[{ op: 'remove-layer', id: 'nope' }], { code: 'NOT_FOUND', opIndex: 0 }],
        ];
        for (const [ops, want] of cases) {
            const e = await fail('fractal_canvas', { path: f.canvasPath, ops });
            expect(e, JSON.stringify(ops)).toMatchObject(want);
            expect(fs.readFileSync(f.canvasPath, 'utf8')).toBe(before);
        }
        expect(fs.statSync(f.canvasPath).mtimeMs).toBe(mtime);
        // 失敗した呼び出しで写した画像は残さない（images/ には fixture のアイコンだけ）
        expect(fs.readdirSync(path.join(f.dir, 'images'))).toEqual(['ec2.svg']);
        // 引数の型（知らない欄・形の違う値）は書く前に断る
        expect((await fail('fractal_canvas', { path: f.canvasPath, ops: [{ op: 'add', type: 'sticky', x: 0, y: 0, colour: 'red' }] })).message).toMatch(/colour/);
        expect((await fail('fractal_canvas', { path: f.canvasPath, ops: [{ op: 'resize', id: 'out', w: -5 }] })).message).toMatch(/w/);
        expect((await fail('fractal_canvas', { path: f.canvasPath, ops: [{ op: 'teleport', id: 'out' }] })).message).toMatch(/op/);
        expect(fs.readFileSync(f.canvasPath, 'utf8')).toBe(before);

        // dryRun: 書かずに同じ処理の結果（ref・変わる id）だけ
        const dry = await ok('fractal_canvas', { path: f.canvasPath, dryRun: true, ops: [{ op: 'add', ref: 'a', type: 'sticky', x: 0, y: 900 }, { op: 'place', path: img, x: 300, y: 900 }] });
        expect(dry).toMatchObject({ dryRun: true, items: { added: expect.arrayContaining([dry.refs.a]) } });
        expect(dry.created.map((x: any) => x.absPath)).toEqual([path.join(f.dir, 'images', 'pic-atomic.png')]);
        expect(fs.readFileSync(f.canvasPath, 'utf8')).toBe(before);
        expect(fs.existsSync(path.join(f.dir, 'images', 'pic-atomic.png'))).toBe(false);

        // 古い contentHash は CONFLICT（書かない）。今の contentHash なら書ける
        const stale = hashOf(f.canvasPath);
        await ok('fractal_canvas', { path: f.canvasPath, expectedHash: stale, ops: [{ op: 'update', id: 'out', text: '一回目' }] });
        const cf = await fail('fractal_canvas', { path: f.canvasPath, expectedHash: stale, ops: [{ op: 'update', id: 'out', text: '二回目' }] });
        expect(cf).toMatchObject({ code: 'CONFLICT', expectedHash: stale, currentHash: hashOf(f.canvasPath) });
        expect(readJson(f.canvasPath).items.find((x: any) => x.id === 'out').text).toBe('一回目');

        // 読み取り専用（この版より新しい version）・壊れた JSON・version の無い JSON は書かない
        const future = path.join(f.dir, 'future.canvas');
        put(future, JSON.stringify({ version: 99, id: 'future', items: [{ id: 'x', type: 'hologram' }], edges: [] }));
        expect(await fail('fractal_canvas', { path: future, ops: [{ op: 'add', type: 'sticky', x: 0, y: 0 }] })).toMatchObject({ code: 'READ_ONLY', version: 99 });
        const broken = path.join(f.dir, 'broken.canvas');
        put(broken, '{ "version": 1, "items": [');
        expect(await fail('fractal_canvas', { path: broken, ops: [{ op: 'add', type: 'sticky', x: 0, y: 0 }] })).toMatchObject({ code: 'INVALID', parseError: 'invalid-json' });
        const obsidian = path.join(f.dir, 'obsidian.canvas');
        put(obsidian, JSON.stringify({ nodes: [], edges: [] }));
        expect(await fail('fractal_canvas', { path: obsidian, ops: [{ op: 'add', type: 'sticky', x: 0, y: 0 }] })).toMatchObject({ code: 'INVALID', parseError: 'invalid-shape' });
        expect(fs.readFileSync(future, 'utf8')).toContain('hologram');
        expect(fs.readFileSync(broken, 'utf8')).toBe('{ "version": 1, "items": [');
        // note の外（outline.note の無いフォルダ）は書かない
        const outside = path.join(tmpRoot, 'no-note', 'x.canvas');
        put(outside, fixtureText());
        expect(await fail('fractal_canvas', { path: outside, ops: [{ op: 'add', type: 'sticky', x: 0, y: 0 }] })).toMatchObject({ code: 'OUTSIDE_NOTES' });
        // 空のファイルは画面で開くのと同じく新しい空のキャンバスとして書く（id = ファイル名）
        const empty = path.join(f.dir, 'empty.canvas');
        put(empty, '');
        await ok('fractal_canvas', { path: empty, ops: [{ op: 'add', type: 'sticky', x: 0, y: 0, text: 'はじめ' }] });
        expect(readJson(empty)).toMatchObject({ version: 1, id: 'empty', items: [{ type: 'sticky', text: 'はじめ' }] });
    });

    test('MCW-AC-1: 持ち物の印（attachment）・この版が知らない種類の item・欄は残したまま書く（正典 serialize）。知らない種類の item は動かす・消すだけ（中身の update は INVALID）', async () => {
        const raw = JSON.parse(fixtureText());
        raw.attachment = true;
        raw.futureTop = { keep: 1 };
        raw.items.push({ id: 'holo', type: 'hologram', x: 0, y: 1200, w: 50, h: 50, beam: 'blue' });
        raw.items[1].futureField = 'kept';
        const f = mkNote('keep', JSON.stringify(raw, null, 2));
        await ok('fractal_canvas', { path: f.canvasPath, ops: [{ op: 'add', type: 'sticky', x: 0, y: 900 }, { op: 'move', ids: ['holo'], dx: 10 }] });
        const d = readJson(f.canvasPath);
        expect(d.attachment).toBe(true);
        expect(d.futureTop).toEqual({ keep: 1 });
        expect(d.items.find((x: any) => x.id === 'holo')).toMatchObject({ type: 'hologram', x: 10, beam: 'blue' });
        expect(d.items.find((x: any) => x.futureField === 'kept')).toBeTruthy();
        expect(await fail('fractal_canvas', { path: f.canvasPath, ops: [{ op: 'update', id: 'holo', text: 'x' }] })).toMatchObject({ code: 'INVALID' });
    });
});

test.describe('MCW-AC-1 本物の画面（standalone-canvas）で同じ操作をしたのと同じ中身', () => {
    async function openScreen(page: Page, text: string) {
        await page.goto('/standalone-canvas.html');
        await page.waitForFunction(() => (window as any).__testApi?.ready);
        await page.evaluate((t) => { (window as any).__testApi.initCanvas(t); }, text);
    }
    const savedText = (page: Page): Promise<string | null> => page.evaluate(() => (window as any).__testApi.getSavedText());
    async function screenOf(page: Page, p: { x: number; y: number }) {
        const vp = (await page.locator('.canvas-viewport').boundingBox())!;
        const v = await page.evaluate(() => (window as any).FractalCanvas.getView());
        return { x: vp.x + v.x + p.x * v.scale, y: vp.y + v.y + p.y * v.scale };
    }

    test('MCW-AC-1: 画面は切り出した正典（applyChange・activeLayerIndex・placeItem・moveSelection・pickableIds・isPickable）を通る — 置く・矢印キー・範囲選択', async ({ page }) => {
        await openScreen(page, fixtureText());
        await page.evaluate(() => {
            const M = (window as any).CanvasModel, calls: Record<string, number> = ((window as any).__mcwCalls = {});
            ['applyChange', 'activeLayerIndex', 'placeItem', 'moveSelection', 'pickableIds', 'isPickable'].forEach((k) => {
                const fn = M[k];
                M[k] = function (this: unknown, ...args: unknown[]) { calls[k] = (calls[k] || 0) + 1; return fn.apply(this, args); };
            });
        });
        const at = await screenOf(page, { x: 700, y: 300 });
        await page.mouse.dblclick(at.x, at.y);   // 付箋を置く（change → applyChange・placeItem、今のレイヤー → activeLayerIndex）
        await page.keyboard.press('Escape');
        // 範囲選択（pickableIds — アイコンを囲む。表示位置を動かす focusItem の前に — 後だと押す所がミニマップに重なる）
        const a = await screenOf(page, { x: 650, y: 450 }), b = await screenOf(page, { x: 900, y: 600 });
        await page.mouse.move(a.x, a.y);
        await page.mouse.down();
        await page.mouse.move(b.x, b.y, { steps: 5 });
        await page.mouse.up();
        expect((await page.evaluate(() => (window as any).FractalCanvas.getSelection())).items).toEqual(['icon']);
        await page.evaluate(() => (window as any).FractalCanvas.focusItem('fr'));   // 選ぶ（canPick → isPickable）
        await page.keyboard.press('ArrowRight');   // 矢印キーで動かす（moveSelection → movingItemIds / movingEdgeIds — 正典の中で）
        const calls = await page.evaluate(() => (window as any).__mcwCalls);
        for (const k of ['applyChange', 'activeLayerIndex', 'placeItem', 'moveSelection', 'pickableIds', 'isPickable']) {
            expect(calls[k] || 0, `${k} を画面が呼んでいない`).toBeGreaterThan(0);
        }
    });

    test('MCW-AC-1: 画面で置く（ダブルクリックの付箋 — 今のレイヤー）= fractal_canvas の add', async ({ page }) => {
        await openScreen(page, fixtureText());
        const at = await screenOf(page, { x: 700, y: 300 });
        await page.mouse.dblclick(at.x, at.y);
        await expect.poll(() => savedText(page)).not.toBeNull();
        const ui = JSON.parse((await savedText(page))!);
        const placed = ui.items.find((x: any) => !JSON.parse(fixtureText()).items.some((y: any) => y.id === x.id));
        expect(placed).toMatchObject({ type: 'sticky', layer: 'Ltop' });
        const f = mkNote('ui-add');
        await ok('fractal_canvas', { path: f.canvasPath, ops: [{ op: 'add', type: 'sticky', x: placed.x, y: placed.y }] });
        expect(norm(readJson(f.canvasPath))).toEqual(norm(ui));
    });

    test('MCW-AC-1: 画面の矢印キーでフレームを動かす（中に収まった item・自由な線・線に付いた端が一緒に — ロックのレイヤーのものは動かない）= fractal_canvas の move', async ({ page }) => {
        await openScreen(page, fixtureText());
        await page.evaluate(() => (window as any).FractalCanvas.focusItem('fr'));
        await page.keyboard.press('ArrowRight');
        await expect.poll(() => savedText(page)).not.toBeNull();
        const ui = JSON.parse((await savedText(page))!);
        expect(ui.items.find((x: any) => x.id === 's1').x).toBe(50);
        expect(ui.items.find((x: any) => x.id === 's2').x).toBe(260);
        const f = mkNote('ui-move');
        await ok('fractal_canvas', { path: f.canvasPath, ops: [{ op: 'move', ids: ['fr'], dx: 10, dy: 0 }] });
        expect(norm(readJson(f.canvasPath))).toEqual(norm(ui));
    });

    test('MCW-AC-1: 画面の Delete で消す（付いた線は消え、ロックのレイヤーの線は点の端にして残り、消した線に付いた端は点になる）= fractal_canvas の remove', async ({ page }) => {
        await openScreen(page, fixtureText());
        await page.evaluate(() => (window as any).FractalCanvas.focusItem('s1'));
        await page.keyboard.press('Delete');
        await expect.poll(() => savedText(page)).not.toBeNull();
        const ui = JSON.parse((await savedText(page))!);
        expect(ui.items.some((x: any) => x.id === 's1')).toBe(false);
        expect(ui.edges.find((e: any) => e.id === 'eK').fromPoint).toBeDefined();
        const f = mkNote('ui-remove');
        await ok('fractal_canvas', { path: f.canvasPath, ops: [{ op: 'remove', ids: ['s1'] }] });
        expect(norm(readJson(f.canvasPath))).toEqual(norm(ui));
    });
});

// ═══════════════════════════════════════════════════════════════════════════
// MCW-AC-1（2026-12-15 の 2 回目の切り出し）: 画面の操作の手順は正典の関数 1 つ — 本物の画面がそれを呼び、fractal_canvas と同じ中身
// ═══════════════════════════════════════════════════════════════════════════

const MOD = process.platform === 'darwin' ? 'Meta' : 'Control';
type P = { x: number; y: number };

/** standalone-canvas を fixture で開く（opts.messages = {} なら英語の既定の文 — レイヤーの既定の名前 Layer n） */
async function openUi(page: Page, text = fixtureText(), opts?: Record<string, unknown>) {
    await page.goto('/standalone-canvas.html');
    await page.waitForFunction(() => (window as any).__testApi?.ready);
    await page.evaluate(([t, o]) => { (window as any).__testApi.initCanvas(t, o || undefined); }, [text, opts || null] as const);
}

/** 正典の関数（window.CanvasModel — canvas.js の M と同じもの）を呼んだ数を数える */
async function spyModel(page: Page, names: string[]) {
    await page.evaluate((ks) => {
        const M = (window as any).CanvasModel, calls: Record<string, number> = ((window as any).__mcwCalls = {});
        ks.forEach((k) => {
            const fn = M[k];
            if (typeof fn !== 'function') { throw new Error(`CanvasModel.${k} が無い`); }
            M[k] = function (this: unknown, ...args: unknown[]) { calls[k] = (calls[k] || 0) + 1; return fn.apply(this, args); };
        });
    }, names);
}

async function expectUiCalled(page: Page, names: string[]) {
    const calls = await page.evaluate(() => (window as any).__mcwCalls || {});
    for (const k of names) { expect(calls[k] || 0, `画面が正典 ${k} を呼んでいない`).toBeGreaterThan(0); }
}

/** 画面が保存した中身（保存待ちを今すぐ送ってから — 正典の serializeCanvas の文字） */
async function uiDoc(page: Page): Promise<any> {
    await page.evaluate(() => (window as any).__testApi.flushSave());
    const t = await page.evaluate(() => (window as any).__testApi.getSavedText());
    return t ? JSON.parse(t) : null;
}
const uiNow = (page: Page): Promise<any> => page.evaluate(() => (window as any).FractalCanvas.getDoc());
const uiItem = async (page: Page, id: string) => (await uiNow(page)).items.find((x: any) => x.id === id) || null;

/** fixture の新しい note に fractal_canvas の ops を当てた中身 */
async function mcpDoc(ops: any[], text = fixtureText(), name = 'ui-cmp'): Promise<any> {
    const f = mkNote(name, text);
    await ok('fractal_canvas', { path: f.canvasPath, ops });
    return readJson(f.canvasPath);
}

async function worldToScreen(page: Page, p: P) {
    const vp = (await page.locator('.canvas-viewport').boundingBox())!;
    const v = await page.evaluate(() => (window as any).FractalCanvas.getView());
    return { x: vp.x + v.x + p.x * v.scale, y: vp.y + v.y + p.y * v.scale };
}

/** 表示を倍率 scale（既定 1 — ポインタの動き = world の動き）・world の左上を viewport の (ox, oy) に */
async function setUiView(page: Page, ox: number, oy: number, scale = 1) {
    await page.evaluate(([x, y, s]) => (window as any).FractalCanvas.setView({ x, y, scale: s }), [ox, oy, scale] as const);
}

async function dragScreen(page: Page, a: P, b: P, steps = 8) {
    await page.mouse.move(a.x, a.y);
    await page.mouse.down();
    await page.mouse.move(b.x, b.y, { steps });
    await page.mouse.up();
}

/** 要素の真ん中から dx, dy（画面の px）だけドラッグする */
async function dragElementBy(page: Page, sel: ReturnType<Page['locator']>, dx: number, dy: number) {
    const bb = (await sel.boundingBox())!;
    const a = { x: bb.x + bb.width / 2, y: bb.y + bb.height / 2 };
    await dragScreen(page, a, { x: a.x + dx, y: a.y + dy });
}

// ─── 画像の fixture（PNG・GIF は Node で作る・JPEG・WebP は本物の Chromium の encoder で作る — 画素の中身は大きさに関係しない） ───

const CRC_TABLE = (() => {
    const t = new Uint32Array(256);
    for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) { c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; } t[n] = c >>> 0; }
    return t;
})();
function crc32(b: Buffer): number { let c = 0xffffffff; for (const x of b) { c = CRC_TABLE[(c ^ x) & 255] ^ (c >>> 8); } return (c ^ 0xffffffff) >>> 0; }
const u16be = (n: number) => Buffer.from([(n >> 8) & 255, n & 255]);
const u16le = (n: number) => Buffer.from([n & 255, (n >> 8) & 255]);
const u32be = (n: number) => { const b = Buffer.alloc(4); b.writeUInt32BE(n >>> 0); return b; };
function pngChunk(type: string, data: Buffer): Buffer { const td = Buffer.concat([Buffer.from(type, 'latin1'), data]); return Buffer.concat([u32be(data.length), td, u32be(crc32(td))]); }
/** w × h の PNG（RGB・灰色）。afterIhdr = IHDR の後に入れる chunk（eXIf など）、afterIdat = IDAT の後 */
function pngOf(w: number, h: number, afterIhdr: Buffer[] = [], afterIdat: Buffer[] = []): Buffer {
    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
    const row = Buffer.alloc(1 + w * 3, 0x80); row[0] = 0;
    const raw = Buffer.concat(Array.from({ length: h }, () => row));
    return Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), pngChunk('IHDR', ihdr), ...afterIhdr,
        pngChunk('IDAT', require('zlib').deflateSync(raw)), ...afterIdat, pngChunk('IEND', Buffer.alloc(0))]);
}
/** TIFF（Exif の中身 — 向き 0x0112 SHORT 1 つ。tag を変えると向きの無い Exif） */
function tiffOf(orientation: number, le = false, tag = 0x0112): Buffer {
    const w16 = (n: number) => (le ? u16le(n) : u16be(n));
    const w32 = (n: number) => { const b = Buffer.alloc(4); if (le) { b.writeUInt32LE(n); } else { b.writeUInt32BE(n); } return b; };
    return Buffer.concat([Buffer.from(le ? 'II' : 'MM', 'latin1'), w16(42), w32(8), w16(1), w16(tag), w16(3), w32(1), w16(orientation), w16(0), w32(0)]);
}
function exifApp1(t: Buffer): Buffer { const body = Buffer.concat([Buffer.from('Exif\0\0', 'latin1'), t]); return Buffer.concat([Buffer.from([0xff, 0xe1]), u16be(body.length + 2), body]); }
/** JPEG の SOI の直後に segs を入れる（Exif の APP1） */
function jpegWith(jpeg: Buffer, ...segs: Buffer[]): Buffer { return Buffer.concat([jpeg.subarray(0, 2), ...segs, jpeg.subarray(2)]); }
/** JPEG の SOS の前に seg を入れる（SOF の後の Exif） */
function jpegBeforeSos(jpeg: Buffer, seg: Buffer): Buffer {
    for (let p = 2; p + 4 <= jpeg.length;) {
        if (jpeg[p + 1] === 0xda) { return Buffer.concat([jpeg.subarray(0, p), seg, jpeg.subarray(p)]); }
        p += 2 + jpeg.readUInt16BE(p + 2);
    }
    throw new Error('SOS が無い');
}
/** 論理画面 sw × sh・最初の画像 fw × fh（左上 fx, fy）の GIF（2 色・LZW は 2 画素ごとに clear — 3 bit のまま） */
function gifOf(sw: number, sh: number, fw: number, fh: number, fx = 0, fy = 0): Buffer {
    const head = Buffer.concat([Buffer.from('GIF89a', 'latin1'), u16le(sw), u16le(sh), Buffer.from([0x80, 0, 0, 255, 0, 0, 0, 0, 255])]);
    const desc = Buffer.concat([Buffer.from([0x2c]), u16le(fx), u16le(fy), u16le(fw), u16le(fh), Buffer.from([0])]);
    const codes: number[] = [];
    for (let i = 0; i < fw * fh; i++) { if (i % 2 === 0) { codes.push(4); } codes.push(0); }
    codes.push(5);
    const bytes: number[] = [];
    let acc = 0, bits = 0;
    for (const c of codes) { acc |= c << bits; bits += 3; while (bits >= 8) { bytes.push(acc & 255); acc >>= 8; bits -= 8; } }
    if (bits) { bytes.push(acc & 255); }
    const blocks: Buffer[] = [];
    for (let i = 0; i < bytes.length; i += 255) { const s = bytes.slice(i, i + 255); blocks.push(Buffer.from([s.length]), Buffer.from(s)); }
    return Buffer.concat([head, desc, Buffer.from([2]), ...blocks, Buffer.from([0, 0x3b])]);
}
/** WebP の chunk の並び（RIFF の中身）を読み直す / 作り直す — Chromium の VP8X から VP8・VP8L だけの単純な形を作る */
function webpChunks(b: Buffer): Array<{ t: string; data: Buffer }> {
    const out: Array<{ t: string; data: Buffer }> = [];
    for (let p = 12; p + 8 <= b.length;) { const t = b.toString('latin1', p, p + 4), n = b.readUInt32LE(p + 4); out.push({ t, data: b.subarray(p + 8, p + 8 + n) }); p += 8 + n + (n & 1); }
    return out;
}
function webpOf(list: Array<{ t: string; data: Buffer }>): Buffer {
    const parts: Buffer[] = [];
    for (const c of list) { const h = Buffer.alloc(8); h.write(c.t, 0, 'latin1'); h.writeUInt32LE(c.data.length, 4); parts.push(h, c.data); if (c.data.length & 1) { parts.push(Buffer.from([0])); } }
    const body = Buffer.concat(parts), head = Buffer.alloc(12);
    head.write('RIFF', 0, 'latin1'); head.writeUInt32LE(body.length + 4, 4); head.write('WEBP', 8, 'latin1');
    return Buffer.concat([head, body]);
}
/** 本物の Chromium の canvas で w × h の画像を作る（type = image/jpeg・image/webp。quality 1 の WebP は VP8L） */
async function encodeInPage(page: Page, w: number, h: number, type: string, quality?: number): Promise<Buffer> {
    const b64: string = await page.evaluate(([w0, h0, t, q]) => new Promise<string>((res) => {
        const c = document.createElement('canvas'); c.width = w0 as number; c.height = h0 as number;
        const g = c.getContext('2d')!; g.fillStyle = '#3a7'; g.fillRect(0, 0, w0 as number, h0 as number);
        c.toBlob((bl) => { const r = new FileReader(); r.onload = () => res(String(r.result).split(',')[1]); r.readAsDataURL(bl!); }, t as string, q as number | undefined);
    }), [w, h, type, quality] as const);
    return Buffer.from(b64, 'base64');
}
const svgOf = (attrs: string, body = '') => Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" ${attrs}${body ? `>${body}</svg>` : '/>'}`, 'utf8');
const mimeOf = (name: string) => (/\.png$/.test(name) ? 'image/png' : /\.jpe?g$/.test(name) ? 'image/jpeg' : /\.gif$/.test(name) ? 'image/gif' : /\.webp$/.test(name) ? 'image/webp' : 'image/svg+xml');

/** 本物の Chromium が読んだ元の大きさ（<img> の naturalWidth / naturalHeight — 画面が貼った画像を測るのと同じ。読めなければ 'error'） */
async function chromiumNaturalSizes(page: Page, list: Array<[string, Buffer]>): Promise<Record<string, [number, number] | 'error'>> {
    return page.evaluate(async (xs) => {
        const out: Record<string, [number, number] | 'error'> = {};
        for (const [k, url] of xs) {
            out[k] = await new Promise((res) => {
                const img = new Image();
                img.onload = () => res([img.naturalWidth, img.naturalHeight]);
                img.onerror = () => res('error');
                img.src = url;
            });
        }
        return out;
    }, list.map(([k, b]) => [k, `data:${mimeOf(k)};base64,${b.toString('base64')}`] as [string, string]));
}

test.describe('MCW-AC-1 画面の操作の手順は正典の関数 1 つ — 画面（本物の canvas.js）がそれを呼び、fractal_canvas と同じ中身', () => {
    test('MCW-AC-1: 置く — ツールバーのフレーム（そのレイヤーの一番奥）・図形の一覧の実行中の箱（生存線の点線に吸い付く）: 画面は正典 placeItem を呼び、fractal_canvas の add と同じ中身', async ({ page }) => {
        await openUi(page);
        await spyModel(page, ['placeItem']);
        await page.locator('[data-canvas-action="add-frame"]').click();
        await expect.poll(async () => (await uiNow(page)).items.length).toBe(8);
        await page.keyboard.press('Escape');
        // 実行中の箱を生存線 ln（点線 x = 100）の近くへ落とす（倍率 1 — 吸い付く近さは画面の 20px = world 20px）
        await setUiView(page, 300, -300);
        await page.locator('[data-canvas-action="shapes"]').click();
        await expect(page.locator('.canvas-shapes')).toBeVisible();
        const tileEl = page.locator('.canvas-shapes .canvas-shape-tile[data-shape="uml-activation"]');
        await tileEl.scrollIntoViewIfNeeded();
        const tb = (await tileEl.boundingBox())!;
        await dragScreen(page, { x: tb.x + tb.width / 2, y: tb.y + tb.height / 2 }, await worldToScreen(page, { x: 107, y: 760 }), 10);
        await expect.poll(async () => (await uiNow(page)).items.length).toBe(9);
        const ui = await uiDoc(page);
        const fixtureIds = JSON.parse(fixtureText()).items.map((x: any) => x.id);
        const [frame, act] = ui.items.filter((x: any) => !fixtureIds.includes(x.id)).sort((a: any, b: any) => (a.type === 'frame' ? -1 : 1) - (b.type === 'frame' ? -1 : 1));
        expect(frame).toMatchObject({ type: 'frame', layer: 'Ltop' });
        expect(act).toMatchObject({ type: 'shape', shape: 'uml-activation', x: 92, layer: 'Ltop' });   // 真ん中が点線（100）
        // fractal_canvas: 同じ所に add（実行中の箱は吸い付く前の x — 点線から 15px — を渡しても同じ所に吸い付く）
        const mcp = await mcpDoc([
            { op: 'add', type: 'frame', x: frame.x, y: frame.y, text: frame.text },
            { op: 'add', type: 'shape', shape: 'uml-activation', x: 107, y: act.y },
        ]);
        expect(norm(mcp)).toEqual(norm(ui));
        await expectUiCalled(page, ['placeItem']);
    });

    test('MCW-AC-1: 矢印キーの押し続け（1 回目 = 正典 moveSelection・押し続け = moveBy — 最初の keydown から決め直す 1 回の undo）= fractal_canvas の move（足した分）', async ({ page }) => {
        await openUi(page);
        await spyModel(page, ['moveSelection', 'moveBy']);
        await page.evaluate(() => (window as any).FractalCanvas.focusItem('fr'));
        await page.keyboard.down('ArrowRight');   // repeat なし → moveSelection
        await page.keyboard.down('ArrowRight');   // repeat → moveBy（同じ 1 歩）
        await page.keyboard.down('ArrowRight');
        await page.keyboard.up('ArrowRight');
        await expect.poll(async () => (await uiItem(page, 'fr'))?.x).toBe(30);
        const ui = await uiDoc(page);
        expect(ui.items.find((x: any) => x.id === 's2').x).toBe(260);   // ロックのレイヤーの付箋は動かない
        expect(norm(await mcpDoc([{ op: 'move', ids: ['fr'], dx: 30, dy: 0 }]))).toEqual(norm(ui));
        await expectUiCalled(page, ['moveSelection', 'moveBy']);
        // 押し続けは 1 回の undo
        await page.keyboard.press(`${MOD}+z`);
        await expect.poll(async () => (await uiItem(page, 'fr'))?.x).toBe(0);
    });

    test('MCW-AC-1: ドラッグで動かす（正典 beginDragMove → dragMoveTo — フレームの中身・自由な線・線に付いた端も一緒）= fractal_canvas の move', async ({ page }) => {
        await openUi(page);
        await setUiView(page, 120, 80);
        await spyModel(page, ['beginDragMove', 'dragMoveTo']);
        // フレームの中の何も無い所を押して動かす（押したのはフレーム）
        const a = await worldToScreen(page, { x: 520, y: 360 });
        await dragScreen(page, a, { x: a.x + 30, y: a.y + 10 });
        await expect.poll(async () => (await uiItem(page, 'fr'))?.x).toBe(30);
        const ui = await uiDoc(page);
        expect(ui.items.find((x: any) => x.id === 'fr')).toMatchObject({ x: 30, y: 10 });
        expect(ui.items.find((x: any) => x.id === 's1')).toMatchObject({ x: 70, y: 50 });
        expect(ui.edges.find((e: any) => e.id === 'eFree')).toMatchObject({ fromPoint: { x: 130, y: 230 } });
        expect(norm(await mcpDoc([{ op: 'move', ids: ['fr'], dx: 30, dy: 10 }]))).toEqual(norm(ui));
        await expectUiCalled(page, ['beginDragMove', 'dragMoveTo']);
    });

    test('MCW-AC-1: 大きさを変える（正典 beginResize → resizeTo — 四隅のハンドル・生存線の下の端（付いた線の端は同じ高さ・実行中の箱は付いたまま）・点線の上の実行中の箱（真ん中は点線））= fractal_canvas の resize', async ({ page }) => {
        await openUi(page);
        await spyModel(page, ['beginResize', 'resizeTo']);
        // 図形 out の右下のハンドル
        await page.evaluate(() => (window as any).FractalCanvas.focusItem('out'));
        await setUiView(page, -500, 100);
        await dragElementBy(page, page.locator('.canvas-resize-handle--se'), 40, 30);
        await expect.poll(async () => (await uiItem(page, 'out'))?.w).toBe(200);
        // 生存線 ln の下の端のハンドル
        await page.evaluate(() => (window as any).FractalCanvas.focusItem('ln'));
        await setUiView(page, 300, -420);
        await dragElementBy(page, page.locator('.canvas-lifeline-handle'), 0, 100);
        await expect.poll(async () => (await uiItem(page, 'ln'))?.h).toBe(440);
        // 点線の上の実行中の箱 act の右下のハンドル（幅を 10 広げる — 真ん中は点線のまま）
        await page.evaluate(() => (window as any).FractalCanvas.focusItem('act'));
        await setUiView(page, 300, -420);
        await dragElementBy(page, page.locator('.canvas-resize-handle--se'), 10, 20);
        await expect.poll(async () => (await uiItem(page, 'act'))?.w).toBe(26);
        const ui = await uiDoc(page);
        const it = (id: string) => ui.items.find((x: any) => x.id === id);
        expect(it('out')).toMatchObject({ x: 800, y: 40, w: 200, h: 130 });
        expect(it('act')).toMatchObject({ x: 87, w: 26, h: 120 });
        expect(CM.lifelineActivationIds(CM.parseCanvas(JSON.stringify(ui)).canvas, 'ln')).toEqual(['act']);
        const mcp = await mcpDoc([
            { op: 'resize', id: 'out', w: 200, h: 130 },
            { op: 'resize', id: 'ln', h: 440 },
            { op: 'resize', id: 'act', w: 26, h: 120 },
        ]);
        expect(norm(mcp)).toEqual(norm(ui));
        await expectUiCalled(page, ['beginResize', 'resizeTo']);
    });

    test('MCW-AC-1: 消す（Delete — 正典 removeSelection: 付いた線は消え、ロックのレイヤーの線は点の端にして残す）・線だけを消す = fractal_canvas の remove', async ({ page }) => {
        await openUi(page);
        await spyModel(page, ['removeSelection']);
        await page.evaluate(() => (window as any).FractalCanvas.focusItem('s1'));
        await page.keyboard.press('Delete');
        await expect.poll(async () => (await uiNow(page)).items.some((x: any) => x.id === 's1')).toBe(false);
        await page.evaluate(() => (window as any).FractalCanvas.focusItem('eFree'));   // 線を選ぶ
        expect((await page.evaluate(() => (window as any).FractalCanvas.getSelection())).edges).toEqual(['eFree']);
        await page.keyboard.press('Delete');
        await expect.poll(async () => (await uiNow(page)).edges.some((e: any) => e.id === 'eFree')).toBe(false);
        const ui = await uiDoc(page);
        expect(ui.edges.find((e: any) => e.id === 'eK').fromPoint).toBeDefined();
        expect(norm(await mcpDoc([{ op: 'remove', ids: ['s1'] }, { op: 'remove', edges: ['eFree'] }]))).toEqual(norm(ui));
        await expectUiCalled(page, ['removeSelection']);
    });

    test('MCW-AC-1: 写す・貼る（範囲選択 → Cmd+C → Cmd+V — 正典 copyFragment（ロックのレイヤーの線は写さない）→ pasteFragment・20 ずらす）= fractal_canvas の copy', async ({ page }) => {
        await openUi(page);
        await setUiView(page, 80, 120, 0.8);
        await spyModel(page, ['copyFragment', 'pasteFragment']);
        // フレームの外から範囲選択（fr・s1・out と、全体が入る点の端の線 — ロックのレイヤーの s2 / eK は選ばない）
        await dragScreen(page, await worldToScreen(page, { x: -60, y: -60 }), await worldToScreen(page, { x: 990, y: 185 }), 6);
        const sel = await page.evaluate(() => (window as any).FractalCanvas.getSelection());
        expect(sel.items.slice().sort()).toEqual(['fr', 'out', 's1']);
        await page.keyboard.press(`${MOD}+c`);
        const n0 = (await uiNow(page)).items.length;
        await page.keyboard.press(`${MOD}+v`);
        await expect.poll(async () => (await uiNow(page)).items.length).toBe(n0 + 3);
        const ui = await uiDoc(page);
        expect(norm(await mcpDoc([{ op: 'copy', ids: sel.items, edges: sel.edges }]))).toEqual(norm(ui));
        await expectUiCalled(page, ['copyFragment', 'pasteFragment']);
    });

    test('MCW-AC-1: 重なり順（Cmd+Shift+[ — 正典 zOrderTargetIds / zOrderChanges / applyZOrder）= fractal_canvas の order', async ({ page }) => {
        await openUi(page);
        await spyModel(page, ['zOrderTargetIds', 'zOrderChanges', 'applyZOrder']);
        await page.evaluate(() => (window as any).FractalCanvas.focusItem('act'));
        await page.keyboard.press(`${MOD}+Shift+BracketLeft`);   // 最背面へ（生存線 ln の奥へ — 見た目が変わる）
        await expect.poll(async () => { const d = await uiNow(page); return d.items.findIndex((x: any) => x.id === 'act') < d.items.findIndex((x: any) => x.id === 'ln'); }).toBe(true);
        const ui = await uiDoc(page);
        expect(norm(await mcpDoc([{ op: 'order', ids: ['act'], to: 'back' }]))).toEqual(norm(ui));
        await expectUiCalled(page, ['zOrderTargetIds', 'zOrderChanges', 'applyZOrder']);
    });

    test('MCW-AC-1: レイヤーへ移す（浮くパネル — 正典 moveSelectionToLayer: 両端とも移す item に付いた線も一緒に・ロックのレイヤーの線は動かさない）= fractal_canvas の to-layer', async ({ page }) => {
        await openUi(page);
        await spyModel(page, ['moveSelectionToLayer']);
        await page.locator('.canvas-item[data-id="s1"]').click();
        await page.locator('.canvas-item[data-id="out"]').click({ modifiers: ['Shift'] });
        expect((await page.evaluate(() => (window as any).FractalCanvas.getSelection())).items.slice().sort()).toEqual(['out', 's1']);
        await page.locator('.canvas-float-panel .canvas-float-btn[data-float-op="layer"]').click();
        await page.locator('.canvas-float-pop .canvas-float-option', { hasText: /^Top$/ }).click();
        await expect.poll(async () => (await uiItem(page, 's1'))?.layer).toBe('Ltop');
        const ui = await uiDoc(page);
        expect(ui.edges.find((e: any) => e.id === 'e1').layer).toBe('Ltop');
        expect(ui.edges.find((e: any) => e.id === 'eK').layer).toBe('Llock');
        expect(norm(await mcpDoc([{ op: 'to-layer', layer: 'Ltop', ids: ['s1', 'out'] }]))).toEqual(norm(ui));
        await expectUiCalled(page, ['moveSelectionToLayer']);
    });

    test('MCW-AC-1: レイヤーの一覧（+・置く・目・鍵・名前を押して選ぶ・名前の変更・並べ替え・消す — 正典 …OnList・chooseActiveLayer）= fractal_canvas の add-layer / add（layer）/ update-layer / remove-layer。既定の名前は同じ関数（表示が英語なら name を省いても同じ Layer n）', async ({ page }) => {
        await openUi(page, fixtureText(), { messages: {} });   // 英語の既定の文（レイヤーの既定の名前 Layer {n}）
        await spyModel(page, ['addLayerOnList', 'setLayerVisibleOnList', 'setLayerLockedOnList', 'renameLayerOnList', 'moveLayerOnList', 'removeLayerOnList', 'releaseChosenLayer', 'chooseActiveLayer', 'layerDisplayName']);
        const panel = page.locator('.canvas-layers');
        await expect(panel).toBeVisible();   // ロックのレイヤーがあるので一覧を開いて始まる
        const row = (name: string) => panel.locator('.canvas-layer-row').filter({ has: page.locator('.canvas-layer-name', { hasText: new RegExp(`^${name}$`) }) });
        const names = () => panel.locator('.canvas-layer-name').allTextContents();
        // 1. +（今のレイヤー Top のすぐ手前に Layer 4 — 足したレイヤーを選ぶ）→ 置いた付箋はそこへ
        await panel.locator('[data-layer-action="add"]').click();
        await expect.poll(names).toEqual(['Locked', 'Layer 4', 'Top', 'Base']);
        await setUiView(page, 0, 0);
        const p1 = await worldToScreen(page, { x: 700, y: 300 });
        await page.mouse.dblclick(p1.x, p1.y);
        await page.keyboard.press('Escape');
        // 2. Top を隠す・Base をロック・Base の名前を押して選ぶ（ロックのレイヤーをわざわざ選ぶ）→ 置くと Base のロックを外す
        await row('Top').locator('[data-layer-action="visible"]').click();
        await row('Base').locator('[data-layer-action="lock"]').click();
        await row('Base').locator('[data-layer-action="select"]').click();
        const p2 = await worldToScreen(page, { x: 720, y: 460 });
        await page.mouse.dblclick(p2.x, p2.y);
        await page.keyboard.press('Escape');
        // 3. Layer 4 の名前を Notes に・1 つ奥へ（Alt+↓）・Top を消す（中身は 1 つ奥の Base へ）
        await row('Layer 4').locator('[data-layer-action="select"]').dblclick();
        await page.keyboard.press(`${MOD}+a`);
        await page.keyboard.type('Notes');
        await page.keyboard.press('Enter');
        await expect.poll(names).toEqual(['Locked', 'Notes', 'Top', 'Base']);
        await row('Notes').locator('[data-layer-action="select"]').focus();
        await page.keyboard.press('Alt+ArrowDown');
        await expect.poll(names).toEqual(['Locked', 'Top', 'Notes', 'Base']);
        await row('Top').locator('[data-layer-action="delete"]').click();
        await expect.poll(names).toEqual(['Locked', 'Notes', 'Base']);
        const ui = await uiDoc(page);
        const added = ui.items.filter((x: any) => !JSON.parse(fixtureText()).items.some((y: any) => y.id === x.id));
        expect(added.map((x: any) => x.type)).toEqual(['sticky', 'sticky']);
        const newLayer = ui.layers.find((l: any) => l.name === 'Notes').id;
        const mcp = await mcpDoc([
            { op: 'add-layer', ref: 'L4' },   // name を省く = 画面と同じ既定の名前（英語の表示 — Layer 4）
            { op: 'add', type: 'sticky', x: added.find((x: any) => x.layer === newLayer).x, y: added.find((x: any) => x.layer === newLayer).y },
            { op: 'update-layer', id: 'Ltop', visible: false },
            { op: 'update-layer', id: 'Lbase', locked: true },
            { op: 'add', type: 'sticky', x: added.find((x: any) => x.layer !== newLayer).x, y: added.find((x: any) => x.layer !== newLayer).y, layer: 'Lbase' },
            { op: 'update-layer', id: '$L4', name: 'Notes' },
            { op: 'update-layer', id: '$L4', index: 1 },
            { op: 'remove-layer', id: 'Ltop' },
        ]);
        expect(norm(mcp)).toEqual(norm(ui));
        expect(mcp.layers.map((l: any) => l.name)).toEqual(['Base', 'Notes', 'Locked']);
        await expectUiCalled(page, ['addLayerOnList', 'setLayerVisibleOnList', 'setLayerLockedOnList', 'renameLayerOnList', 'moveLayerOnList', 'removeLayerOnList', 'releaseChosenLayer', 'chooseActiveLayer', 'layerDisplayName']);
    });

    test('MCW-AC-1: レイヤーの既定の名前 — 画面（日本語の表示）は「レイヤー n」、fractal_canvas は言語が分からないので英語の Layer n（同じ決め方 — name を渡せば同じ中身）', async ({ page }) => {
        await openUi(page);   // 本物の ja の表
        await page.locator('.canvas-layers [data-layer-action="add"]').click();
        await expect.poll(async () => ((await uiNow(page)).layers || []).length).toBe(4);
        const ui = await uiDoc(page);
        const made = ui.layers.find((l: any) => !['Lbase', 'Ltop', 'Llock'].includes(l.id));
        expect(made.name).toBe('レイヤー 4');
        expect(CM.nextLayerName(CM.layerInfo(CM.parseCanvas(fixtureText()).canvas), 'レイヤー {n}')).toBe('レイヤー 4');
        const plain = await mcpDoc([{ op: 'add-layer' }]);
        expect(plain.layers.find((l: any) => !['Lbase', 'Ltop', 'Llock'].includes(l.id)).name).toBe('Layer 4');
        expect(norm(await mcpDoc([{ op: 'add-layer', name: 'レイヤー 4' }]))).toEqual(norm(ui));
        // レイヤーの無いキャンバスに足すと、一番奥の既定のレイヤーも同じ決め方の 1 枚目（画面は「レイヤー 1」・MCP は Layer 1）
        const bare = CM.serializeCanvas(CM.fromObject({ version: 1, id: 'board', title: '', items: [{ id: 'a', type: 'sticky', x: 0, y: 0, w: 160, h: 120, text: 'A' }], edges: [] }, { id: 'board' }).canvas);
        await openUi(page, bare);
        await page.locator('[data-canvas-action="layers"]').click();
        await page.locator('.canvas-layers [data-layer-action="add"]').click();
        await expect.poll(async () => ((await uiNow(page)).layers || []).map((l: any) => l.name)).toEqual(['レイヤー 1', 'レイヤー 2']);
        expect((await mcpDoc([{ op: 'add-layer' }], bare)).layers.map((l: any) => l.name)).toEqual(['Layer 1', 'Layer 2']);
    });

    test('MCW-AC-1: アイコンをフレームに（浮くパネル — 正典 iconsToFrames。画面はアイコンの画像のいちばん多い色）= fractal_canvas の icon-to-frame（その色を color に渡す・色が取れないときは渡さない — MCP は画像を描けないので色は求めない）', async ({ page }) => {
        const GREEN = 'data:image/svg+xml;base64,' + Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><rect width="64" height="64" fill="#2e7d32"/></svg>').toString('base64');
        for (const stub of [GREEN, null]) {
            await openUi(page);
            await page.evaluate((u) => (window as any).__testApi.setExportImageStubs(u ? { 'images/ec2.svg': u } : {}), stub);
            await spyModel(page, ['iconsToFrames']);
            await page.evaluate(() => (window as any).FractalCanvas.focusItem('icon'));
            await page.locator('.canvas-float-panel .canvas-float-btn[data-float-op="to-frame"]').click();
            await expect.poll(async () => (await uiItem(page, 'icon'))?.type).toBe('frame');
            const ui = await uiDoc(page);
            const fr = ui.items.find((x: any) => x.id === 'icon');
            if (stub) { expect(fr.color).toBe('#2e7d32'); } else { expect(fr.color).toBeUndefined(); }
            expect(norm(await mcpDoc([{ op: 'icon-to-frame', ids: ['icon'], ...(fr.color ? { color: fr.color } : {}) }]))).toEqual(norm(ui));
            await expectUiCalled(page, ['iconsToFrames']);
        }
    });

    test('MCW-AC-1: 画像の大きさ — 画面が画像のファイルのパスを貼って元の大きさから決める（正典 imageItemSize）のと、fractal_canvas の place がファイルの頭から読む大きさ（imageNaturalSize）が同じ中身（PNG・JPEG の Exif の向き・GIF・WebP・SVG）', async ({ page }) => {
        await openUi(page);
        const jpeg = await encodeInPage(page, 300, 200, 'image/jpeg', 0.9);
        const webp = await encodeInPage(page, 123, 45, 'image/webp', 0.8);
        const files: Array<[string, Buffer]> = [
            ['wide.png', pngOf(1000, 500)],                                  // 長い辺 480 へ縮める
            ['small.png', pngOf(20, 10)],                                    // 長い辺 64 へ広げる
            ['turned.jpg', jpegWith(jpeg, exifApp1(tiffOf(6)))],             // Exif の向き 6 → 縦横を入れ替えた 200 × 300
            ['anim.gif', gifOf(50, 40, 10, 10)],                             // 論理画面 50 × 40
            ['photo.webp', webp],                                            // VP8X の canvas
            ['icon8.svg', svgOf('width="8" height="8"')],                    // 8 × 8 → 64 × 64
            ['ratio.svg', svgOf('viewBox="0 0 64 32"')],                     // 大きさが無い → 既定の 300 × 150 に収まる 2:1
        ];
        const dir = fs.mkdtempSync(path.join(tmpRoot, 'img-src-'));
        for (const [n, b] of files) { put(path.join(dir, n), b); }
        // 画面: host の代わり（パス → images/ へ写した src）と、imageBaseUri（https://canvas.test/base）の images/ を配る
        await page.evaluate((list) => (window as any).__testApi.setPathStubs(Object.fromEntries(list.map((n: string) => [`/pick/${n}`, { imageSrc: `images/${n}` }]))), files.map(([n]) => n));
        const byName = new Map(files);
        await page.route('https://canvas.test/base/images/**', (route) => {
            const n = decodeURIComponent(route.request().url().split('/').pop() || '');
            const b = byName.get(n);
            return b ? route.fulfill({ status: 200, contentType: mimeOf(n), body: b }) : route.fulfill({ status: 404, body: '' });
        });
        await spyModel(page, ['imageItemSize']);
        await page.locator('.canvas-root').focus();
        await page.evaluate((t) => {
            const dt = new DataTransfer();
            dt.setData('text/plain', t);
            document.querySelector('.canvas-root')!.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
        }, files.map(([n]) => `/pick/${n}`).join('\n'));
        await expect.poll(async () => (await uiNow(page)).items.filter((x: any) => x.type === 'image' && x.id !== 'icon').length).toBe(files.length);
        const ui = await uiDoc(page);
        const imgs = ui.items.filter((x: any) => x.type === 'image' && x.id !== 'icon');
        expect(imgs.map((x: any) => [x.src, x.w, x.h])).toEqual([
            ['images/wide.png', 480, 240], ['images/small.png', 64, 32], ['images/turned.jpg', 200, 300], ['images/anim.gif', 64, 51],
            ['images/photo.webp', 123, 45], ['images/icon8.svg', 64, 64], ['images/ratio.svg', 300, 150],
        ]);
        // fractal_canvas: 同じファイルを同じ所に place（w・h を渡さない — 画面と同じ決め方）
        const mcp = await mcpDoc(imgs.map((x: any) => ({ op: 'place', path: path.join(dir, x.src.slice('images/'.length)), x: x.x, y: x.y })));
        expect(norm(mcp)).toEqual(norm(ui));
        await expectUiCalled(page, ['imageItemSize']);
    });

    test('MCW-AC-1: 画像の元の大きさの読み方（imageNaturalSize）は Chromium の naturalWidth / naturalHeight と同じ — SVG の長さ・単位・viewBox・preserveAspectRatio・名前空間・整形式でない XML、PNG / JPEG の Exif の向き（最初の Exif だけ・SHORT だけ・SOS より前）、GIF の論理画面と最初の画像、WebP の VP8 / VP8L / VP8X。文字の形で決まる単位などは読まない（null — 既定の大きさ）', async ({ page }) => {
        await page.goto('/standalone-canvas.html');
        const jpeg = await encodeInPage(page, 123, 45, 'image/jpeg', 0.9);
        const vp8x = await encodeInPage(page, 123, 45, 'image/webp', 0.8);
        const lossless = await encodeInPage(page, 77, 33, 'image/webp', 1);
        const vp8 = webpChunks(vp8x).find((c) => c.t === 'VP8 ')!, vp8l = webpChunks(lossless).find((c) => c.t === 'VP8L')!;
        expect(vp8 && vp8l, 'Chromium の WebP の encoder が VP8 / VP8L を出していない').toBeTruthy();
        const svg = (s: string) => Buffer.from(s, 'utf8');
        const NS = 'xmlns="http://www.w3.org/2000/svg"';
        const cases: Array<[string, Buffer]> = [
            ['p.png', pngOf(123, 45)], ['pO6.png', pngOf(123, 45, [pngChunk('eXIf', tiffOf(6))])], ['pO6late.png', pngOf(123, 45, [], [pngChunk('eXIf', tiffOf(6))])],
            ['j.jpg', jpeg], ['jO6.jpg', jpegWith(jpeg, exifApp1(tiffOf(6)))], ['jO8le.jpg', jpegWith(jpeg, exifApp1(tiffOf(8, true)))], ['jO3.jpg', jpegWith(jpeg, exifApp1(tiffOf(3)))],
            ['jO9.jpg', jpegWith(jpeg, exifApp1(tiffOf(9)))], ['jAfterSof.jpg', jpegBeforeSos(jpeg, exifApp1(tiffOf(6)))],
            ['jFirstNoTag.jpg', jpegWith(jpeg, exifApp1(tiffOf(5, false, 0x0100)), exifApp1(tiffOf(6)))],
            ['g.gif', gifOf(30, 20, 30, 20)], ['gBig.gif', gifOf(50, 40, 3, 2, 1, 1)], ['gZero.gif', gifOf(0, 0, 7, 5)], ['gOff.gif', gifOf(4, 4, 9, 6, 2, 3)],
            ['wx.webp', vp8x], ['w8.webp', webpOf([vp8])], ['wl.webp', webpOf([vp8l])],
            ['s-wh.svg', svg(`<svg ${NS} width="8" height="8"/>`)], ['s-units.svg', svg(`<svg ${NS} width="10mm" height="72pt"/>`)],
            ['s-in.svg', svg(`<svg ${NS} width="1in" height="2pc"/>`)], ['s-em.svg', svg(`<svg ${NS} width="2em" height="1rem"/>`)],
            ['s-emfont.svg', svg(`<svg ${NS} font-size="20" width="2em" height="1em"/>`)], ['s-frac.svg', svg(`<svg ${NS} width="10.5" height="0.4"/>`)],
            ['s-vb.svg', svg(`<svg ${NS} viewBox="0 0 10.5 20.25"/>`)], ['s-vbwide.svg', svg(`<svg ${NS} viewBox="0,0,1000,10"/>`)],
            ['s-wvb.svg', svg(`<svg ${NS} width="33" viewBox="0 0 10 3"/>`)], ['s-hvb.svg', svg(`<svg ${NS} height="33" viewBox="0 0 10 3"/>`)],
            ['s-w.svg', svg(`<svg ${NS} width="64"/>`)], ['s-pct.svg', svg(`<svg ${NS} width="50%" height="80" viewBox="0 0 64 32"/>`)],
            ['s-none.svg', svg(`<svg ${NS} width="64" viewBox="0 0 64 32" preserveAspectRatio="none"/>`)],
            ['s-nonewh.svg', svg(`<svg ${NS} width="64" height="10" preserveAspectRatio="none slice"/>`)],
            ['s-bad.svg', svg(`<svg ${NS} width="40." height="0x40"/>`)], ['s-neg.svg', svg(`<svg ${NS} width="-5" height="10"/>`)],
            ['s-big.svg', svg(`<svg ${NS} width="1e9" height="30"/>`)], ['s-vw.svg', svg(`<svg ${NS} width="10vw" height="30"/>`)],
            ['s-vbbad.svg', svg(`<svg ${NS} viewBox="0,,0,64,32" width="32"/>`)], ['s-vbadj.svg', svg(`<svg ${NS} viewBox="0-10 64 32" width="32"/>`)],
            ['s-prolog.svg', svg(`\uFEFF<?xml version="1.0"?>\n<!-- <svg width="9" height="9"/> -->\n<!DOCTYPE svg>\n<svg ${NS} width = "40" height= '30'><![CDATA[ </svg> ]]><title>日本語 &amp; &#169;</title></svg>`)],
            ['s-nons.svg', svg('<svg width="40" height="30"/>')], ['s-otherns.svg', svg('<svg xmlns="http://example.com/x" width="40" height="30"/>')],
            ['s-open.svg', svg(`<svg ${NS} width="40" height="30">`)], ['s-mismatch.svg', svg(`<svg ${NS} width="40" height="30"><g></svg>`)],
            ['s-junk.svg', svg(`<svg ${NS} width="40" height="30"/>junk`)], ['s-amp.svg', svg(`<svg ${NS} width="40" height="30" data-x="a & b"/>`)],
            ['s-dup.svg', svg(`<svg ${NS} width="40" width="50" height="30"/>`)], ['s-noquote.svg', svg(`<svg ${NS} width=40 height="30"/>`)],
            ['s-upper.svg', svg(`<svg ${NS} WIDTH="40" HEIGHT="30"/>`)], ['s-entity.svg', svg(`<svg ${NS} width="&#52;0" height="30"/>`)],
        ];
        const browser = await chromiumNaturalSizes(page, cases);
        for (const [name, b] of cases) {
            const mine = imageNaturalSize(b);
            const want = browser[name];
            expect(mine ? [mine.w, mine.h] : 'error', `${name}: Chromium ${JSON.stringify(want)}`).toEqual(want);
        }
        // 読まないもの（Chromium は描く文字の形・DTD の実体で決める — MCP は既定の大きさ）: null
        const unread: Array<[string, Buffer]> = [
            ['u-ex.svg', svg(`<svg ${NS} width="2ex" height="30"/>`)], ['u-calc.svg', svg(`<svg ${NS} width="calc(10px + 20px)" height="30"/>`)],
            ['u-dtd.svg', svg(`<!DOCTYPE svg [<!ENTITY w "40">]><svg ${NS} width="&w;" height="30"/>`)],
        ];
        const ub = await chromiumNaturalSizes(page, unread);
        for (const [name, b] of unread) {
            expect(ub[name], `${name}: Chromium は読める`).not.toBe('error');
            expect(imageNaturalSize(b), name).toBeNull();
        }
        // 読めない大きさは既定の大きさ（画面も読めない画像は 240 × 180）
        expect(CM.imageItemSize(0, 0)).toEqual({ w: 240, h: 180 });
    });
});

// ═══════════════════════════════════════════════════════════════════════════
// MCW-AC-2
// ═══════════════════════════════════════════════════════════════════════════

/** ノード 2 つ（page のノード p1 と ふつうのノード n1）の .out と page md を note に足す */
function addOut(dir: string): { out: string; pageMd: string } {
    const out = path.join(dir, 'plan.out');
    put(out, JSON.stringify({
        version: 1, title: '計画', rootIds: ['p1', 'n1'],
        nodes: {
            p1: { id: 'p1', parentId: null, children: [], text: 'ページ', tags: [], isPage: true, pageId: 'pg1', collapsed: false, checked: null, subtext: '', images: [], filePath: null },
            n1: { id: 'n1', parentId: null, children: [], text: 'キャンバスのノード', tags: [], isPage: false, pageId: null, collapsed: false, checked: null, subtext: '', images: [], filePath: null },
        },
    }, null, 2));
    const pageMd = path.join(dir, 'pg1.md');
    put(pageMd, '# ページ\n');
    const st = readJson(path.join(dir, 'outline.note'));
    st.rootIds.push('plan');
    st.items.plan = { type: 'file', id: 'plan', title: '計画' };
    put(path.join(dir, 'outline.note'), JSON.stringify(st, null, 2));
    return { out, pageMd };
}

test.describe('MCW-AC-2 キャンバスを作る・画像 / ファイル / リンクカード・link の scheme・set-text の題', () => {
    test('MCW-AC-2: 作る — ツリー（NotesFileManager.createCanvasFile — 台帳の先頭・印なし）・ノード（canvasId + createAttachedCanvasFileAt — 台帳に入れない・持ち物の印）・md（createCanvasForMd + `[[題]](x.canvas)` を見出しの所へ）。作ったあとに ops を続けて書け、doctor は問題を出さない', async () => {
        const f = mkNote('create');
        const { out } = addOut(f.dir);
        const before = await doctorProblems(f.dir);

        // dryRun: 作らずに、作ったら何ができるかだけ（台帳・md・.out も書かない）
        const ledger0 = fs.readFileSync(path.join(f.dir, 'outline.note'), 'utf8');
        const md0 = fs.readFileSync(f.md, 'utf8');
        const out0 = fs.readFileSync(out, 'utf8');
        for (const args of [{ create: 'tree', noteDir: f.dir, title: '試し' }, { create: 'node', note: out, target: 'n1' }, { create: 'md', md: f.md, title: '試し' }]) {
            const dry = await ok('fractal_canvas', { ...args, dryRun: true, ops: [{ op: 'add', type: 'sticky', x: 0, y: 0 }] });
            expect(dry.dryRun).toBe(true);
            expect(dry.created.map((x: any) => x.absPath)).toEqual([dry.absPath]);
            expect(fs.existsSync(dry.absPath), JSON.stringify(args)).toBe(false);
        }
        expect(fs.readFileSync(path.join(f.dir, 'outline.note'), 'utf8')).toBe(ledger0);
        expect(fs.readFileSync(f.md, 'utf8')).toBe(md0);
        expect(fs.readFileSync(out, 'utf8')).toBe(out0);

        // ツリー
        const st0 = await ok('fractal_get', { path: f.dir });
        const t = await ok('fractal_canvas', { create: 'tree', noteDir: f.dir, title: '新しいボード', expectedHash: st0.contentHash, ops: [{ op: 'add', type: 'sticky', x: 0, y: 0, text: 'A' }] });
        expect(t.canvasCreated).toMatchObject({ kind: 'tree', title: '新しいボード', parentFolderId: null });
        const tid = t.canvasCreated.canvasId;
        const ledger = readJson(path.join(f.dir, 'outline.note'));
        expect(ledger.rootIds[0]).toBe(tid);
        expect(ledger.items[tid]).toEqual({ type: 'file', id: tid, title: '新しいボード', ext: 'canvas' });
        const td = readJson(t.absPath);
        expect(td).toMatchObject({ id: tid, title: '新しいボード', items: [{ type: 'sticky', text: 'A' }] });
        expect(td.attachment).toBeUndefined();
        expect(t.absPath).toBe(path.join(f.dir, `${tid}.canvas`));

        // ノード
        const o0 = await ok('fractal_get', { path: out });
        const n = await ok('fractal_canvas', { create: 'node', note: out, target: 'n1', expectedHash: o0.contentHash, ops: [{ op: 'add', type: 'shape', shape: 'ellipse', x: 0, y: 0 }] });
        expect(n.canvasCreated).toMatchObject({ kind: 'node', nodeId: 'n1', title: 'キャンバスのノード' });
        expect(readJson(out).nodes.n1.canvasId).toBe(n.canvasCreated.canvasId);
        expect(path.dirname(n.absPath)).toBe(f.dir);
        expect(readJson(n.absPath)).toMatchObject({ title: 'キャンバスのノード', attachment: true, items: [{ type: 'shape', shape: 'ellipse' }] });
        expect(readJson(path.join(f.dir, 'outline.note')).items[n.canvasCreated.canvasId]).toBeUndefined();
        // page のノード・もうキャンバスのあるノードには付けない（画面と同じ）
        expect(await fail('fractal_canvas', { create: 'node', note: out, target: 'p1' })).toMatchObject({ code: 'INVALID' });
        expect(await fail('fractal_canvas', { create: 'node', note: out, target: 'n1' })).toMatchObject({ code: 'INVALID', canvasId: n.canvasCreated.canvasId });

        // md（見出しの節の末尾に `[[題]](x.canvas)`）
        const m0 = await ok('fractal_get', { path: f.md });
        const m = await ok('fractal_canvas', { create: 'md', md: f.md, title: '構成図', heading: '図', expectedHash: m0.contentHash, ops: [{ op: 'add', type: 'text', x: 0, y: 0, text: 'T' }] });
        const mid = m.canvasCreated.canvasId;
        expect(m.canvasCreated.link).toBe(`[[構成図]](${mid}.canvas)`);
        expect(fs.readFileSync(f.md, 'utf8')).toBe(`# ドキュメント\n\n## 図\n\n本文\n\n[[構成図]](${mid}.canvas)\n`);
        expect(readJson(m.absPath)).toMatchObject({ title: '構成図', attachment: true });
        const mg = await ok('fractal_get', { path: f.md });
        expect(mg.canvases).toEqual([{ title: '構成図', href: `${mid}.canvas`, isSubpage: true, absPath: m.absPath, exists: true }]);
        // 作った中身は画面と同じ関数の形（正典 createCanvas + 足した item）
        expect(readJson(m.absPath).id).toBe(mid);

        expect(await doctorProblems(f.dir)).toEqual(before);
    });

    test('MCW-AC-2: 画像・ファイルのカードは画面の貼り付けと同じ写し（images/・files/・同じ名前は空いた名前・50MB / 20MB・フォルダ / FIFO / 名前と違う種類の symlink は置かない）、note の md はリンクカード', async () => {
        const f = mkNote('place');
        const src = fs.mkdtempSync(path.join(tmpRoot, 'place-src-'));
        put(path.join(src, 'ec2.svg'), SVG);   // note に同じ名前の別の中身 → ec2-1.svg
        put(path.join(src, 'photo.png'), PNG);
        put(path.join(src, '報告書.pdf'), '%PDF-1.4 x');
        const r = await ok('fractal_canvas', { path: f.canvasPath, ops: [
            { op: 'place', ref: 'i1', path: path.join(src, 'photo.png'), x: 0, y: 900 },
            { op: 'place', ref: 'i2', path: path.join(src, 'ec2.svg'), x: 300, y: 900, w: 64, h: 64 },
            { op: 'place', ref: 'p1', path: path.join(src, '報告書.pdf'), x: 600, y: 900 },
            { op: 'place', ref: 'l1', path: f.md, x: 900, y: 900 },
        ] });
        const d = readJson(f.canvasPath);
        const it = (ref: string) => d.items.find((x: any) => x.id === r.refs[ref]);
        // 大きさは画面と同じ決め方（元の 1 × 1 → 長い辺を 64 に — 正典 imageItemSize。画面との比べは MCW-AC-1 の画像の大きさ）
        expect(it('i1')).toMatchObject({ type: 'image', src: 'images/photo.png', w: 64, h: 64 });
        expect(it('i2')).toMatchObject({ type: 'image', src: 'images/ec2-1.svg', w: 64, h: 64 });
        expect(fs.readFileSync(path.join(f.dir, 'images', 'ec2.svg'), 'utf8')).toBe(SVG);
        expect(it('p1')).toMatchObject({ type: 'file', src: 'files/報告書.pdf', name: '報告書.pdf', size: 10 });
        expect(fs.readFileSync(path.join(f.dir, 'files', '報告書.pdf'), 'utf8')).toBe('%PDF-1.4 x');
        expect(it('l1')).toMatchObject({ type: 'link', link: `fractal://note/${encodeURIComponent(path.basename(f.dir))}/md/doc` });
        expect(d.version).toBeGreaterThanOrEqual(2);   // ファイルのカード（fixture は点の端の線で 3）
        expect(r.created.map((x: any) => x.absPath).sort()).toEqual([path.join(f.dir, 'files', '報告書.pdf'), path.join(f.dir, 'images', 'ec2-1.svg'), path.join(f.dir, 'images', 'photo.png')].sort());
        // 写さないもの（何も書かない）
        const before = fs.readFileSync(f.canvasPath, 'utf8');
        const big = path.join(src, 'big.bin');
        fs.writeFileSync(big, '');
        fs.truncateSync(big, 50 * 1024 * 1024 + 1);
        const bigPng = path.join(src, 'big.png');
        fs.writeFileSync(bigPng, PNG);
        fs.truncateSync(bigPng, 20 * 1024 * 1024 + 1);
        fs.writeFileSync(path.join(src, 'secret.txt'), 'secret');
        fs.symlinkSync(path.join(src, 'secret.txt'), path.join(src, 'avatar.png'));
        fs.mkdirSync(path.join(src, 'folder'));
        const refused: Array<[string, string]> = [[big, 'INVALID'], [bigPng, 'INVALID'], [path.join(src, 'avatar.png'), 'INVALID'], [path.join(src, 'folder'), 'INVALID'], [path.join(src, 'none.pdf'), 'NOT_FOUND']];
        if (process.platform !== 'win32') {
            execFileSync('mkfifo', [path.join(src, 'pipe.bin')]);
            refused.push([path.join(src, 'pipe.bin'), 'INVALID']);
        }
        for (const [p, code] of refused) {
            const e = await fail('fractal_canvas', { path: f.canvasPath, ops: [{ op: 'place', path: p, x: 0, y: 0 }] });
            expect(e, p).toMatchObject({ code, opIndex: 0 });
        }
        expect(fs.readFileSync(f.canvasPath, 'utf8')).toBe(before);
        expect(fs.readdirSync(path.join(f.dir, 'files')).sort()).toEqual(['報告書.pdf']);
        expect(fs.readdirSync(path.join(f.dir, 'images')).sort()).toEqual(['ec2-1.svg', 'ec2.svg', 'photo.png']);
        // 消しても画像・ファイルの実体は消さない（画面と同じく Clean Unused Files に任せる）
        await ok('fractal_canvas', { path: f.canvasPath, ops: [{ op: 'remove', ids: [r.refs.i1, r.refs.p1] }] });
        expect(fs.existsSync(path.join(f.dir, 'images', 'photo.png'))).toBe(true);
        expect(fs.existsSync(path.join(f.dir, 'files', '報告書.pdf'))).toBe(true);
    });

    test('MCW-AC-2: リンクカードの link は fractal:// の In-App リンクだけ（http / https・file:// などは INVALID — 画面も fractal:// だけを開く）。target はこの note の項目（id / 題 / 絶対パス・page md）から正典で In-App リンクを作る', async () => {
        const f = mkNote('link');
        const { pageMd } = addOut(f.dir);
        const folder = encodeURIComponent(path.basename(f.dir));
        const r = await ok('fractal_canvas', { path: f.canvasPath, ops: [
            { op: 'add', ref: 'a', type: 'link', x: 0, y: 900, link: `fractal://note/${folder}/md/doc` },
            { op: 'add', ref: 'b', type: 'link', x: 300, y: 900, target: 'ドキュメント' },
            { op: 'add', ref: 'c', type: 'link', x: 600, y: 900, target: path.join(f.dir, 'plan.out') },
            { op: 'add', ref: 'd', type: 'link', x: 900, y: 900, target: pageMd },
        ] });
        const d = readJson(f.canvasPath);
        const link = (ref: string) => d.items.find((x: any) => x.id === r.refs[ref]).link;
        expect(link('a')).toBe(`fractal://note/${folder}/md/doc`);
        expect(link('b')).toBe(`fractal://note/${folder}/md/doc`);
        expect(link('c')).toBe(`fractal://note/${folder}/plan`);
        expect(link('d')).toBe(`fractal://note/${folder}/plan/page/pg1`);
        const before = fs.readFileSync(f.canvasPath, 'utf8');
        for (const bad of ['https://example.com/', 'http://example.com/', 'file:///etc/passwd', 'javascript:alert(1)', 'vscode://file/etc/hosts', 'doc.md', 'fractal://']) {
            const e = await fail('fractal_canvas', { path: f.canvasPath, ops: [{ op: 'add', type: 'link', x: 0, y: 0, link: bad }] });
            expect(e, bad).toMatchObject({ code: 'INVALID', opIndex: 0 });
            const u = await fail('fractal_canvas', { path: f.canvasPath, ops: [{ op: 'update', id: r.refs.a, link: bad }] });
            expect(u, bad).toMatchObject({ code: 'INVALID' });
        }
        // 自分自身へのリンクカード・note に無い項目は置かない
        expect(await fail('fractal_canvas', { path: f.canvasPath, ops: [{ op: 'add', type: 'link', x: 0, y: 0, target: 'board' }] })).toMatchObject({ code: 'INVALID' });
        expect(await fail('fractal_canvas', { path: f.canvasPath, ops: [{ op: 'add', type: 'link', x: 0, y: 0, target: '無い項目' }] })).toMatchObject({ code: 'NOT_FOUND' });
        expect(fs.readFileSync(f.canvasPath, 'utf8')).toBe(before);
    });

    test('MCW-AC-2: fractal_modify set-text でキャンバスのノードの文字を変えると、そのキャンバスの題も先頭の行に変わる（画面の syncNodeTextToCanvasTitle と同じ正典）。page のノードは今までどおり H1', async () => {
        const f = mkNote('title');
        const { out, pageMd } = addOut(f.dir);
        const n = await ok('fractal_canvas', { create: 'node', note: out, target: 'n1' });
        const r = await ok('fractal_modify', { note: out, target: 'n1', op: 'set-text', text: '新しい題\n二行目' });
        expect(r.canvasTitleSynced).toBe(n.absPath);
        expect(readJson(n.absPath).title).toBe('新しい題');
        expect(readJson(n.absPath).attachment).toBe(true);
        expect(r.changed.map((x: any) => x.absPath)).toEqual(expect.arrayContaining([out, n.absPath]));
        // page のノードは page md の H1（キャンバスには触らない）
        const p = await ok('fractal_modify', { note: out, target: 'p1', op: 'set-text', text: 'ページ改' });
        expect(p.pageMdSynced).toBe(pageMd);
        expect(p.canvasTitleSynced).toBeUndefined();
        expect(fs.readFileSync(pageMd, 'utf8')).toBe('# ページ改\n');
        // 空の先頭行では題を変えない
        const e = await ok('fractal_modify', { note: out, target: 'n1', op: 'set-text', text: '' });
        expect(e.canvasTitleSynced).toBeUndefined();
        expect(readJson(n.absPath).title).toBe('新しい題');
    });
});

// ═══════════════════════════════════════════════════════════════════════════
// MCW-AC-5 TC-PERF-01
// ═══════════════════════════════════════════════════════════════════════════

test.describe('MCW-AC-5 2000 item のキャンバスの書き込み', () => {
    test('MCW-AC-5 TC-PERF-01: 2000 item（線 1000 本・フレーム 40 枚・レイヤー 2 枚）のキャンバスで 10 op の書き込みが 1 秒以内', async () => {
        const doc = CM.createCanvas({ id: 'big', title: '大きい' });
        CM.addLayer(doc, { name: '前', defaultName: '奥' });
        const ids: string[] = [];
        for (let i = 0; i < 1960; i++) { ids.push(CM.addItem(doc, 'sticky', { x: (i % 50) * 200, y: Math.floor(i / 50) * 160, text: `付箋 ${i}` }).id); }
        for (let i = 0; i < 40; i++) { CM.addItem(doc, 'frame', { x: (i % 10) * 1000 - 20, y: Math.floor(i / 10) * 1600 - 20, w: 960, h: 1560, text: `枠 ${i}` }); }
        for (let i = 0; i + 1 < ids.length && doc.edges.length < 1000; i += 2) { CM.addEdge(doc, ids[i], ids[i + 1], {}); }
        const f = mkNote('perf', CM.serializeCanvas(doc), 'big');
        expect(readJson(f.canvasPath).items.length).toBe(2000);
        // 1 回目の呼び出しの立ち上がり（bundle の読み込み・JIT）は数えない
        const warm = mkNote('perf-warm');
        await ok('fractal_canvas', { path: warm.canvasPath, ops: [{ op: 'add', type: 'sticky', x: 0, y: 0 }] });
        const frameId = readJson(f.canvasPath).items.find((x: any) => x.type === 'frame').id;
        const ops = [
            { op: 'add', ref: 'a', type: 'sticky', x: -400, y: 0, text: 'A' },
            { op: 'add', ref: 'b', type: 'sticky', x: -400, y: 300, text: 'B' },
            { op: 'connect', from: '$a', to: '$b', label: 'つなぐ' },
            { op: 'add', type: 'frame', x: -440, y: -40, w: 280, h: 500, text: '囲む' },
            { op: 'move', ids: [frameId], dx: 10, dy: 10 },
            { op: 'update', id: ids[100], text: '変えた', color: 'red' },
            { op: 'order', ids: [ids[200]], to: 'front' },
            { op: 'remove', ids: [ids[300]] },
            { op: 'copy', ids: [ids[400], ids[401]] },
            { op: 'update-edge', id: readJson(f.canvasPath).edges[0].id, style: 'dashed' },
        ];
        const t0 = Date.now();
        const r = await ok('fractal_canvas', { path: f.canvasPath, expectedHash: hashOf(f.canvasPath), ops });
        const ms = Date.now() - t0;
        console.log(`[MCW-AC-5 TC-PERF-01] 2000 items / 1000 edges / 40 frames, 10 ops: ${ms} ms (budget 1000 ms)`);
        expect(r.results.length).toBe(10);
        expect(readJson(f.canvasPath).items.length).toBe(2000 + 3 - 1 + 2);
        expect(ms, `10 op に ${ms}ms`).toBeLessThan(1000);
    });
});

// ═══════════════════════════════════════════════════════════════════════════
// MCW-AC-6
// ═══════════════════════════════════════════════════════════════════════════

test.describe('MCW-AC-6 plugin の説明', () => {
    test('MCW-AC-6: SKILL.md・structure.md・server の説明文（instructions・tool の説明）に「キャンバスは書かない」が残らず、fractal_canvas の op と例（付箋を並べて線でつなぐ・フレームで囲む）がある。fractal_structure も同じ文書を返す', async () => {
        const skill = fs.readFileSync(path.join(ROOT, 'agent-capability/plugin/skills/fractal/SKILL.md'), 'utf8');
        const structure = fs.readFileSync(path.join(ROOT, 'agent-capability/plugin/skills/fractal/references/structure.md'), 'utf8');
        const init = await new Promise<any>((resolve) => {
            const c2 = new McpTestClient({ FRACTAL_TRASH_DIR: trashDir });
            c2.init().then(async (r) => { const list = await c2.request('tools/list'); c2.close(); resolve({ init: r, list }); });
        });
        const instructions: string = init.init.result.instructions;
        const tools: any[] = init.list.result.tools;
        const desc = (name: string) => tools.find((t) => t.name === name).description as string;
        const canvasTool = tools.find((t) => t.name === 'fractal_canvas');
        expect(canvasTool, 'fractal_canvas が tools/list に無い').toBeTruthy();
        const texts: Array<[string, string]> = [
            ['SKILL.md', skill], ['structure.md', structure], ['instructions', instructions],
            ...tools.map((t) => [`tool ${t.name}`, t.description] as [string, string]),
        ];
        const stale = [
            /キャンバスは読むだけ/, /MCP からは(キャンバスを)?読む・探す・ツリー操作/, /付箋・矢印・カードを足す・変える tool は無い/, /カード・矢印を足す・変える tool は無い/,
            /カード・矢印の追加や変更はしない/, /カードの追加・変更の tool は無い/, /キャンバスは fractal_get で読むのと fractal_tree の改名・削除・複製・移動だけ/,
            /MCP からアイコンを置く口は無い（キャンバスは読むだけ）/, /\.canvas` を外で書/, /ユーザーに Fractal の画面で操作してもらう/,
        ];
        for (const [where, t] of texts) {
            for (const re of stale) { expect(t, `${where} に古い言い回し ${re}`).not.toMatch(re); }
        }
        // 使い方: op・座標・色と形の名前・例
        const ops = ['add', 'place', 'update', 'move', 'resize', 'remove', 'order', 'copy', 'connect', 'update-edge', 'set-end', 'bend', 'reverse', 'add-layer', 'update-layer', 'remove-layer', 'to-layer', 'icon-to-frame'];
        for (const op of ops) {
            expect(desc('fractal_canvas'), `tool の説明に op ${op}`).toContain(op);
            expect(structure, `structure.md に op ${op}`).toContain('`' + op + '`');
        }
        for (const [where, t] of [['tool', desc('fractal_canvas')], ['structure.md', structure], ['SKILL.md', skill]] as Array<[string, string]>) {
            expect(t, `${where}: 付箋を並べて線でつなぐ例`).toMatch(/付箋を 3 つ並べて線でつな/);
            expect(t, `${where}: 付箋の例の ops`).toMatch(/op:"connect",from:"\$a",to:"\$b"/);
            expect(t, `${where}: フレームで囲む例`).toMatch(/フレームで囲/);
            expect(t, `${where}: フレームの例の ops`).toMatch(/op:"add",type:"frame"/);
        }
        expect(desc('fractal_canvas')).toMatch(/world px/);
        expect(desc('fractal_canvas')).toContain('red orange amber yellow');
        expect(desc('fractal_canvas')).toContain('uml-lifeline');
        expect(structure).toMatch(/world px/);
        expect(skill).toMatch(/`fractal_canvas`/);
        expect(instructions).toContain('fractal_canvas');
        expect(desc('fractal_get')).toContain('fractal_canvas');
        // fractal_structure は structure.md をそのまま返す（bundle に埋め込んだもの）
        const st = await c.request('tools/call', { name: 'fractal_structure', arguments: {} });
        expect(st.result.content[0].text).toBe(structure);
    });
});
