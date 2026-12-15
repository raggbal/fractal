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
 */
import { test, expect, Page } from '@playwright/test';
import { execFileSync } from 'child_process';
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { McpTestClient, MCP_SERVER } from '../utils/mcp-client';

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

    test('MCW-AC-1: 画面は切り出した正典（applyChange・activeLayerIndex・movingItemIds・movingEdgeIds・pickableIds・isPickable）を通る — 置く・矢印キー・範囲選択', async ({ page }) => {
        await openScreen(page, fixtureText());
        await page.evaluate(() => {
            const M = (window as any).CanvasModel, calls: Record<string, number> = ((window as any).__mcwCalls = {});
            ['applyChange', 'activeLayerIndex', 'movingItemIds', 'movingEdgeIds', 'pickableIds', 'isPickable'].forEach((k) => {
                const fn = M[k];
                M[k] = function (this: unknown, ...args: unknown[]) { calls[k] = (calls[k] || 0) + 1; return fn.apply(this, args); };
            });
        });
        const at = await screenOf(page, { x: 700, y: 300 });
        await page.mouse.dblclick(at.x, at.y);   // 付箋を置く（change → applyChange、今のレイヤー → activeLayerIndex）
        await page.keyboard.press('Escape');
        // 範囲選択（pickableIds — アイコンを囲む。表示位置を動かす focusItem の前に — 後だと押す所がミニマップに重なる）
        const a = await screenOf(page, { x: 650, y: 450 }), b = await screenOf(page, { x: 900, y: 600 });
        await page.mouse.move(a.x, a.y);
        await page.mouse.down();
        await page.mouse.move(b.x, b.y, { steps: 5 });
        await page.mouse.up();
        expect((await page.evaluate(() => (window as any).FractalCanvas.getSelection())).items).toEqual(['icon']);
        await page.evaluate(() => (window as any).FractalCanvas.focusItem('fr'));   // 選ぶ（canPick → isPickable）
        await page.keyboard.press('ArrowRight');   // 矢印キーで動かす（movingIds → movingItemIds / movingEdgeIds）
        const calls = await page.evaluate(() => (window as any).__mcwCalls);
        for (const k of ['applyChange', 'activeLayerIndex', 'movingItemIds', 'movingEdgeIds', 'pickableIds', 'isPickable']) {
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
        expect(it('i1')).toMatchObject({ type: 'image', src: 'images/photo.png', w: 240, h: 180 });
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
