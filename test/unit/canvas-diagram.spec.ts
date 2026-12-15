/**
 * canvas-diagram.spec.ts — AI がキャンバスに綺麗な図を描く（spec 20261215-2337-canvas-diagram / ADR-0023 — fractal_diagram）
 *
 * - DGM-AC-1: diagram — 7 つの図の種類で 0・1・200 ノード・循環・3 段の入れ子・長い文字・日本語と英語・線のラベルを並べると check の問題 0・格子に乗る・
 *   同じ入力なら同じ出力。今の item があれば重ならない所に置く・ロック / 非表示のレイヤーは fractal_canvas と同じ。出来た中身は fractal_canvas で同じ
 *   ものを作ったのと同じ形（version・欄）。ノードのアイコン（探す語・{ library, path } — 1 つに決まらなければ書かずに候補）。文字の箱の見積もりは本物の
 *   画面（test/html/standalone-canvas.html — canvas-render.js の shapeGeometry・canvas.css の字の大きさ）と同じ値・字の幅は画面より広め
 * - DGM-AC-2: tidy（線でつながっていない item・フレームの中の item も）で並べ直す・揃える。check がわざと崩した図の重なり・はみ出し・線の交差・item を
 *   横切る線・格子からのずれ・小さすぎる文字を全部返す（非表示のレイヤーのものは数えない）
 * - DGM-AC-3: preview の tool の口 — PNG を MCP の image（image/png・base64）で、width・height・scale・rect・warnings を文字で返す（キャンバス全体・frame・
 *   rect・maxSide・空のキャンバス・断る引数）。絵の文字の幅・折り返しは並べる側と同じ正典 canvas-text-metrics（絵の中身の細かい確かめは
 *   canvas-diagram-preview.spec.ts）
 * - DGM-AC-4: icons / place-icon — 設定（VS Code の settings.json・デスクトップ版の設定 — JSONC）のアイコン集から画面と同じ探し方で探して置く（同じ名前は
 *   使い回す）。集が無い・読めない・設定が無いときはわけを返す
 * - DGM-AC-5 TC-PERF-01: 200 ノードの図を 2 秒以内に並べる
 * - DGM-AC-6: ELK のライセンスの写しが plugin にある・ELK は MCP の bundle にだけ入る・skill の手引き（図の種類ごとの作り方・見た目の決まり・手順・悪い例）
 *
 * bundle（agent-capability/plugin/server/server.mjs = npm run compile / node agent-capability/server-src/build.mjs）を子プロセスで起動し、改行区切りの
 * JSON-RPC で話す（canvas-mcp-write.spec.ts と同じ — 本物の bundle を通す）。設定のファイルは HOME を一時フォルダにして置く（本物の設定は読まない）。
 * 落ちることの確かめ方（2026-12-16）: canvas-diagram.js の格子合わせ（planFromElk の snap）を外す → 「格子に乗る」が落ちる。check の各判定を 1 つずつ
 * 外す → DGM-AC-2 の「全部返す」が落ちる。resolveCanvasIcon の 1 つに絞る（iconExactMatch）を外す → アイコンの「1 つに決まる」が落ちる。
 * server.mjs の fractal_diagram の image を返す所を外す → DGM-AC-3 の「preview は図の PNG を MCP の image で」が落ちる。canvas-svg-render.js の
 * 折り返しを main の写し（tokensOf・splitLong — 字の幅だけ正典）に戻す → DGM-AC-3 の「並べる側と同じ見積もり」が落ちる（"API Gateway（REST）→ Lambda"
 * など）。canvas-text-metrics の語の途中のハイフンの後で折る所を外す → DGM-AC-1 の文字の箱の試験（"1.2.3-beta" の行の数 ≥ 画面）が落ちる
 */
import { test, expect, Page } from '@playwright/test';
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as zlib from 'zlib';
import { McpTestClient, MCP_SERVER } from '../utils/mcp-client';
import { listCanvasIconLibraries, searchCanvasIcons } from '../../src/shared/canvas-icon-libraries';

// eslint-disable-next-line @typescript-eslint/no-var-requires
const CM = require('../../src/shared/canvas-model.js');
// eslint-disable-next-line @typescript-eslint/no-var-requires
const TM = require('../../src/shared/canvas-text-metrics.js');
// eslint-disable-next-line @typescript-eslint/no-var-requires
const CHK = require('../../src/shared/canvas-diagram-check.js');
// eslint-disable-next-line @typescript-eslint/no-var-requires
const SR = require('../../src/shared/canvas-svg-render.js');
const ROOT = path.resolve(__dirname, '../..');

let tmpRoot: string;
let trashDir: string;
let home: string;
test.beforeAll(() => {
    tmpRoot = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'canvas-dgm-')));
    trashDir = path.join(tmpRoot, '_trash');
    home = path.join(tmpRoot, 'home');
    fs.mkdirSync(home, { recursive: true });
});
test.afterAll(() => {
    try { fs.rmSync(tmpRoot, { recursive: true, force: true }); } catch { /* ignore */ }
});

let c: McpTestClient;
test.beforeEach(async () => {
    expect(fs.existsSync(MCP_SERVER), 'plugin/server/server.mjs が無い（npm run compile か node agent-capability/server-src/build.mjs）').toBe(true);
    c = new McpTestClient({ FRACTAL_TRASH_DIR: trashDir, HOME: home, APPDATA: path.join(home, 'AppData', 'Roaming'), XDG_CONFIG_HOME: path.join(home, '.config') });
    await c.init();
});
test.afterEach(() => c.close());

async function ok(name: string, args: object): Promise<any> {
    const r = await c.call(name, args);
    expect(r.isError, `${name} ${JSON.stringify(args).slice(0, 300)} → ${r.text.slice(0, 2000)}`).toBe(false);
    return r.json;
}
async function fail(name: string, args: object): Promise<any> {
    const r = await c.call(name, args);
    expect(r.isError, `${name} は失敗するはず → ${r.text.slice(0, 600)}`).toBe(true);
    return r.json?.error ?? { message: r.text };
}
const dgm = (args: object) => ok('fractal_diagram', args);

// ─── fixture ─────────────────────────────────────────

function put(p: string, content: string | Buffer): void {
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, content);
}
const hashOf = (p: string) => crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex').slice(0, 16);
const readDoc = (p: string) => CM.parseCanvas(fs.readFileSync(p, 'utf8'), { id: path.basename(p, '.canvas') }).canvas;

/** note（outline.note）とキャンバス 1 枚（台帳に登録）。raw = キャンバスの中身（省けば空） */
function mkNote(name: string, raw?: object): { dir: string; canvasPath: string } {
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(tmpRoot, name + '-')));
    const id = 'board';
    const canvasPath = path.join(dir, `${id}.canvas`);
    const doc = raw ? CM.fromObject({ version: 1, id, title: 'ボード', items: [], edges: [], ...raw }, { id }).canvas : CM.createCanvas({ id, title: 'ボード' });
    put(canvasPath, CM.serializeCanvas(doc));
    put(path.join(dir, 'outline.note'), JSON.stringify({ version: 1, noteTitle: name, rootIds: [id], items: { [id]: { type: 'file', id, title: 'ボード', ext: 'canvas' } } }, null, 2));
    return { dir, canvasPath };
}

/** 中身の id を出てきた順の名前にそろえる（新しく作ったものの id は乱数 — 形だけを比べる） */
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
    const o = walk(doc);
    delete o.id; delete o.title;
    return o;
}

/** item が格子（8px）に乗っているか（実行中の箱の x は生存線で決まる・画像の大きさは元の縦横比 — check の off-grid と同じ決まり） */
function offGrid(doc: any): string[] {
    const bad: string[] = [];
    const g = (v: number) => Math.abs(v / 8 - Math.round(v / 8)) > 1e-6;
    for (const it of doc.items) {
        const act = CM.isActivation(it) && CM.activationLifeline(doc, it);
        if ((!act && g(it.x)) || g(it.y)) { bad.push(`${it.id} x=${it.x} y=${it.y}`); }
        if (['sticky', 'text', 'shape', 'frame'].includes(it.type) && (g(it.w) || g(it.h))) { bad.push(`${it.id} w=${it.w} h=${it.h}`); }
    }
    return bad;
}

// ─── 図の入力 ─────────────────────────────────────────

const JA = ['注文を受ける', '在庫を確かめる', '決済する', '発送の手配', 'お客様に知らせる', '請求書を作る', 'ログを残す', '承認を待つ'];
const EN = ['Receive order', 'Check stock', 'Charge card', 'Ship', 'Notify customer', 'Create invoice', 'Write log', 'Wait for approval'];
const lab = (i: number) => (i % 2 ? JA[i % JA.length] : EN[i % EN.length]) + ' ' + i;

/**
 * 種類 kind・ノードの数 n の入力（交わらずに描ける形 — 木・鎖）。構成図は 3 段の入れ子のグループのそれぞれに木があり、外のグループの木から中の
 * グループの木の根へ 1 本ずつ（ふつうの構成図の形 — グループをまたぐ線は少ない）
 */
function gen(kind: string, n: number): any {
    if (kind === 'architecture') { return genArchitecture(n); }
    const nodes: any[] = [], edges: any[] = [], groups: any[] = [];
    if (kind === 'architecture' && n > 0) {
        groups.push({ id: 'g0', label: 'Cloud' }, { id: 'g1', label: 'VPC', parent: 'g0' }, { id: 'g2', label: 'Private subnet', parent: 'g1' });
    }
    if (kind === 'cards' && n >= 10) { groups.push({ id: 'c0', label: 'To do' }, { id: 'c1', label: 'Doing' }, { id: 'c2', label: 'Done' }); }
    for (let i = 0; i < n; i++) {
        const nd: any = { id: 'n' + i, label: lab(i) };
        if (kind === 'flow' && i % 5 === 3) { nd.type = 'decision'; }
        if (kind === 'flow' && i === 0) { nd.type = 'start'; }
        if (kind === 'architecture' && n > 0) { nd.group = ['g0', 'g1', 'g2'][Math.min(2, Math.floor((i * 3) / Math.max(1, n)))]; if (i % 7 === 6) { nd.type = 'database'; } }
        if (kind === 'class') { nd.attributes = ['+ id: UUID', '- name: string']; nd.operations = i % 2 ? ['+ save(): void'] : []; }
        if (kind === 'er') { nd.attributes = ['PK id', 'name']; }
        if (kind === 'timeline') { nd.date = `2026-${String((i % 12) + 1).padStart(2, '0')}`; }
        if (kind === 'cards' && groups.length) { nd.group = groups[i % 3].id; }
        nodes.push(nd);
        if (i > 0) {
            const parent = kind === 'tree' || kind === 'mindmap' || kind === 'class' ? Math.floor((i - 1) / 3) : Math.floor((i - 1) / 2);
            if (kind === 'tree' || kind === 'mindmap') { nd.parent = 'n' + parent; }
            else if (kind === 'class') { edges.push({ from: 'n' + i, to: 'n' + parent, type: 'inherit' }); }
            else if (kind === 'sequence') { edges.push({ from: 'n' + (i - 1), to: 'n' + i, label: 'call ' + i }); }
            else if (kind === 'flow' || kind === 'architecture' || kind === 'er') { edges.push({ from: 'n' + parent, to: 'n' + i, ...(i % 4 === 0 ? { label: i % 8 ? 'はい' : 'no' } : {}) }); }
        }
    }
    return { kind, name: `${kind} ${n}`, nodes, edges, groups };
}

function genArchitecture(n: number): any {
    const groups = n > 0 ? [{ id: 'g0', label: 'Cloud' }, { id: 'g1', label: 'VPC', parent: 'g0' }, { id: 'g2', label: 'Private subnet', parent: 'g1' }] : [];
    const nodes: any[] = [], edges: any[] = [];
    const per = Math.ceil(n / 3);
    for (let i = 0; i < n; i++) {
        const gi = Math.min(2, Math.floor(i / per)), base = gi * per, local = i - base;
        const nd: any = { id: 'n' + i, label: lab(i), group: 'g' + gi };
        if (i % 7 === 6) { nd.type = 'database'; }
        nodes.push(nd);
        if (local > 0) { edges.push({ from: 'n' + (base + Math.floor((local - 1) / 2)), to: 'n' + i, ...(i % 5 === 0 ? { label: 'HTTPS' } : {}) }); }
        else if (gi > 0) { edges.push({ from: 'n' + (base - per), to: 'n' + i, type: 'async' }); }
    }
    return { kind: 'architecture', name: `architecture ${n}`, nodes, edges, groups };
}

const KINDS = ['flow', 'architecture', 'tree', 'mindmap', 'sequence', 'timeline', 'cards', 'class', 'er'];

test.describe('DGM-AC-1: diagram', () => {
    test('DGM-AC-1: 7 つの図の種類（とその別名）で 0・1・200 ノードを並べると、check の問題 0・格子に乗る・同じ入力なら同じ出力', async () => {
        test.setTimeout(240000);
        for (const kind of KINDS) {
            for (const n of [0, 1, 200]) {
                const spec = gen(kind, n);
                const a = mkNote(`k-${kind}-${n}-a`), b = mkNote(`k-${kind}-${n}-b`);
                const ra = await dgm({ op: 'diagram', path: a.canvasPath, expectedHash: hashOf(a.canvasPath), ...spec });
                const rb = await dgm({ op: 'diagram', path: b.canvasPath, expectedHash: hashOf(b.canvasPath), ...spec });
                const da = readDoc(a.canvasPath), db = readDoc(b.canvasPath);
                expect(ra.check.total, `${kind} ${n}: ${JSON.stringify(ra.check.issues.slice(0, 5))}`).toBe(0);
                // 本物の中身を確かめ直す（返り値でなくファイル — 全体の check）
                const whole = CHK.checkCanvas(da, {});
                expect(whole.total, `${kind} ${n} 全体: ${JSON.stringify(whole.issues.slice(0, 5))}`).toBe(0);
                expect(offGrid(da), `${kind} ${n}`).toEqual([]);
                expect(norm(da), `${kind} ${n}: 同じ入力なら同じ出力`).toEqual(norm(db));
                expect(Object.keys(ra.ids).length).toBe(n);
                expect(CM.findItem(da, ra.diagram.frame).type).toBe('frame');
                expect(CM.findItem(da, ra.diagram.frame).text).toBe(spec.name);
                if (n === 200) { expect(da.items.length).toBeGreaterThanOrEqual(201); }
            }
        }
    });

    test('DGM-AC-1: 循環のある流れ図・3 段の入れ子のグループ・長い文字・日本語と英語・線のラベルでも check の問題 0（中身は格子に乗り、グループの入れ子はフレームの入れ子）', async () => {
        test.setTimeout(60000);
        const long = 'これはとても長い説明の文で、ノードの最大の幅を超えるので折り返して高さが増えます。An extraordinarilylongwordwithoutanyspaces must also wrap.';
        const cases: any[] = [
            {
                kind: 'flow', name: '循環', nodes: [{ id: 's', label: 'Start', type: 'start' }, { id: 'a', label: '入力を受け取る' }, { id: 'q', label: '正しい？', type: 'decision' },
                    { id: 'f', label: 'Fix the input' }, { id: 'e', label: '終わり', type: 'end' }],
                edges: [{ from: 's', to: 'a' }, { from: 'a', to: 'q' }, { from: 'q', to: 'e', label: 'はい' }, { from: 'q', to: 'f', label: 'いいえ' }, { from: 'f', to: 'a', label: 'retry' }],
            },
            {
                kind: 'architecture', name: '入れ子', groups: [{ id: 'cloud', label: 'AWS Cloud' }, { id: 'vpc', label: 'VPC', parent: 'cloud' }, { id: 'sub', label: 'Private subnet', parent: 'vpc' }],
                nodes: [{ id: 'u', label: '利用者', type: 'user' }, { id: 'cdn', label: 'CloudFront', group: 'cloud' }, { id: 'alb', label: 'ALB', group: 'vpc' },
                    { id: 'app', label: 'App サーバー', group: 'sub' }, { id: 'db', label: 'Aurora', type: 'database', group: 'sub' }, { id: 'ext', label: '外部 API', type: 'external' }],
                edges: [{ from: 'u', to: 'cdn', label: 'HTTPS' }, { from: 'cdn', to: 'alb' }, { from: 'alb', to: 'app' }, { from: 'app', to: 'db', label: 'SQL' }, { from: 'app', to: 'ext', type: 'async' }],
            },
            { kind: 'flow', name: '長い文字', nodes: [{ id: 'a', label: long }, { id: 'b', label: 'short' }, { id: 'c', label: long + long }], edges: [{ from: 'a', to: 'b', label: '次へ (next step)' }, { from: 'b', to: 'c' }] },
            { kind: 'class', name: 'Mixed 日本語', nodes: [{ id: 'a', label: '注文 Order', attributes: ['+ 合計: Money', '- items: OrderItem[]'], operations: ['+ cancel(): void'] }, { id: 'b', label: 'OrderItem', attributes: ['数量 quantity: int'] }], edges: [{ from: 'a', to: 'b', type: 'compose', label: '1..*' }] },
            { kind: 'sequence', name: 'ラベル', nodes: [{ id: 'a', label: 'Browser' }, { id: 'b', label: 'API サーバー' }, { id: 'c', label: 'DB' }], edges: [{ from: 'a', to: 'b', label: 'POST /orders (JSON)' }, { from: 'b', to: 'c', label: 'INSERT', type: 'call' }, { from: 'c', to: 'b', label: 'ok', type: 'return' }, { from: 'b', to: 'b', label: '在庫を引き当てる', type: 'self' }, { from: 'b', to: 'a', label: '201 Created', type: 'return' }] },
            { kind: 'mindmap', name: 'マインドマップ', nodes: [{ id: 'r', label: '中心のテーマ' }, ...['A', 'B', 'C', 'D', 'E'].map((x, i) => ({ id: x, label: `枝 ${x} — branch`, parent: 'r' })), { id: 'a1', label: long, parent: 'A' }] },
            { kind: 'timeline', name: '時間', direction: 'down', nodes: [{ id: 'a', label: '企画', date: '2026-01' }, { id: 'b', label: long, date: '2026-04', type: 'milestone' }, { id: 'c', label: '公開', date: '2026-12' }] },
        ];
        for (const spec of cases) {
            for (const style of ['standard', 'soft', 'mono']) {
                const n = mkNote(`case-${spec.name}-${style}`);
                const r = await dgm({ op: 'diagram', path: n.canvasPath, style, ...spec });
                expect(r.check.total, `${spec.name} ${style}: ${JSON.stringify(r.check.issues.slice(0, 5))}`).toBe(0);
                const d = readDoc(n.canvasPath);
                expect(offGrid(d), spec.name).toEqual([]);
                if (spec.kind === 'architecture') {
                    // 入れ子: cloud ⊃ vpc ⊃ sub ⊃ app・db（フレームの箱の入れ子 — 画面で中身が一緒に動く）
                    const box = (id: string) => CM.findItem(d, id);
                    const inside = (o: any, i: any) => i.x >= o.x && i.y >= o.y && i.x + i.w <= o.x + o.w && i.y + i.h <= o.y + o.h;
                    expect(inside(box(r.groups.cloud), box(r.groups.vpc))).toBe(true);
                    expect(inside(box(r.groups.vpc), box(r.groups.sub))).toBe(true);
                    expect(inside(box(r.groups.sub), box(r.ids.app))).toBe(true);
                    expect(inside(box(r.groups.sub), box(r.ids.db))).toBe(true);
                    expect(inside(box(r.diagram.frame), box(r.groups.cloud))).toBe(true);
                    expect(CM.movingItemIds(d, [r.groups.vpc])).toEqual(expect.arrayContaining([r.groups.sub, r.ids.app, r.ids.db, r.ids.alb]));
                }
            }
        }
    });

    test('DGM-AC-1: 今の item があるキャンバスに置くと、重ならない空いた所（名前の帯も）に置く。x・y を渡せばそこ。create（ツリー・md）にも描ける・dryRun は書かない・古い contentHash は CONFLICT', async () => {
        const n = mkNote('free', {
            items: [
                { id: 's1', type: 'sticky', x: 0, y: 0, w: 160, h: 120, text: '前からある付箋' },
                { id: 'f1', type: 'frame', x: 600, y: -200, w: 304, h: 200, text: '前からあるフレーム' },
                { id: 's2', type: 'sticky', x: 640, y: -160, w: 160, h: 96, text: 'フレームの中' },
            ],
        });
        const before = fs.readFileSync(n.canvasPath, 'utf8');
        const dry = await dgm({ op: 'diagram', path: n.canvasPath, dryRun: true, ...gen('flow', 5) });
        expect(dry.dryRun).toBe(true);
        expect(dry.contentHash).toBeUndefined();
        expect(fs.readFileSync(n.canvasPath, 'utf8')).toBe(before);
        const r = await dgm({ op: 'diagram', path: n.canvasPath, expectedHash: hashOf(n.canvasPath), ...gen('flow', 5) });
        const d = readDoc(n.canvasPath);
        const fr = CM.findItem(d, r.diagram.frame);
        for (const id of ['s1', 'f1', 's2']) {
            const o = CM.findItem(d, id);
            const hit = fr.x < o.x + o.w && o.x < fr.x + fr.w && fr.y - 24 < o.y + o.h && o.y - 24 < fr.y + fr.h;
            expect(hit, `${id} と重ならない`).toBe(false);
        }
        const whole = CHK.checkCanvas(d, {});
        expect(whole.total, JSON.stringify(whole.issues)).toBe(0);
        // 古い contentHash
        const err = await fail('fractal_diagram', { op: 'diagram', path: n.canvasPath, expectedHash: hashOf(n.canvasPath).replace(/^./, (ch) => (ch === '0' ? '1' : '0')), ...gen('flow', 2) });
        expect(err.code).toBe('CONFLICT');
        // x・y を渡す
        const r2 = await dgm({ op: 'diagram', path: n.canvasPath, x: -2000, y: 1000, ...gen('tree', 3) });
        const f2 = CM.findItem(readDoc(n.canvasPath), r2.diagram.frame);
        expect([f2.x, f2.y]).toEqual([-2000, 1000]);
        // create: tree（新しいキャンバスをツリーに）・md（md に [[題]](x.canvas)）
        const md = path.join(n.dir, 'doc.md');
        put(md, '# ドキュメント\n\n## 図\n');
        const rt = await dgm({ op: 'diagram', create: 'tree', noteDir: n.dir, title: '構成', ...gen('architecture', 6) });
        expect(rt.canvasCreated.kind).toBe('tree');
        expect(rt.check.total).toBe(0);
        const rm = await dgm({ op: 'diagram', create: 'md', md, heading: '図', expectedHash: hashOf(md), ...gen('flow', 3) });
        expect(rm.canvasCreated.kind).toBe('md');
        expect(fs.readFileSync(md, 'utf8')).toContain(rm.canvasCreated.link);
        // 引数の綴りの違い・知らない種類は INVALID（何も書かない）
        const h = hashOf(n.canvasPath);
        expect((await fail('fractal_diagram', { op: 'diagram', path: n.canvasPath, kind: 'flowchart', nodes: [] })).message).toMatch(/kind|flow/);
        expect((await fail('fractal_diagram', { op: 'diagram', path: n.canvasPath, kind: 'flow', nodes: [{ id: 'a', type: 'dicision' }] })).code).toBe('INVALID');
        expect((await fail('fractal_diagram', { op: 'diagram', path: n.canvasPath, kind: 'flow', nodes: [{ id: 'a' }], edges: [{ from: 'a', to: 'zz' }] })).code).toBe('INVALID');
        expect((await fail('fractal_diagram', { op: 'diagram', path: n.canvasPath, kind: 'flow', nodes: [], dryrun: true })).message).toMatch(/dryrun|Unrecognized|unrecognized/);
        expect(hashOf(n.canvasPath)).toBe(h);
    });

    test('DGM-AC-1: 新しい item のレイヤーは fractal_canvas と同じ決め方（今のレイヤー — 表示でロックの無いいちばん手前・layer を渡せばそのレイヤー）', async () => {
        const layers = [
            { id: 'Lb', name: 'Base', visible: true, locked: false },
            { id: 'Lm', name: 'Mid', visible: true, locked: false },
            { id: 'Lt', name: 'Top', visible: true, locked: true },
            { id: 'Lh', name: 'Hidden', visible: false, locked: false },
        ];
        const raw = { version: 2, items: [{ id: 'x1', type: 'sticky', x: 0, y: 0, w: 160, h: 120, text: 'x', layer: 'Lt' }], edges: [], layers };
        for (const layer of [undefined, 'Lb', 'Lt']) {
            const a = mkNote('layer-d', raw), b = mkNote('layer-c', raw);
            const r = await dgm({ op: 'diagram', path: a.canvasPath, ...(layer !== undefined ? { layer } : {}), ...gen('flow', 2) });
            await ok('fractal_canvas', { path: b.canvasPath, ops: [{ op: 'add', type: 'sticky', x: 0, y: 500, text: 'probe', ...(layer !== undefined ? { layer } : {}) }] });
            const da = readDoc(a.canvasPath), db = readDoc(b.canvasPath);
            const want = db.items.find((it: any) => it.text === 'probe').layer;
            const got = da.items.filter((it: any) => it.id !== 'x1').map((it: any) => it.layer);
            expect(new Set(got), `layer ${layer}`).toEqual(new Set([want]));
            expect(da.layers, `layer ${layer}: レイヤーの表示・ロックの変え方も fractal_canvas と同じ`).toEqual(db.layers);
            expect(r.check.total).toBe(0);
        }
    });

    test('DGM-AC-1: 出来た中身は、fractal_canvas で同じもの（フレーム・図形・線の付く位置・直角の手動の曲がり点）を作ったのと同じ形（version・欄）', async () => {
        for (const kind of ['flow', 'architecture', 'class', 'sequence']) {
            const a = mkNote(`parity-${kind}-a`), b = mkNote(`parity-${kind}-b`);
            const spec = kind === 'sequence' ? { kind, nodes: [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }], edges: [{ from: 'a', to: 'b', label: 'call' }, { from: 'b', to: 'a', label: 'ret', type: 'return' }] } : gen(kind, 9);
            await dgm({ op: 'diagram', path: a.canvasPath, ...spec });
            const da = readDoc(a.canvasPath);
            // 同じものを fractal_canvas の op で（並び・欄は中身から読む）
            const ops: any[] = [];
            const refs = new Map<string, string>();
            // 置いた順: フレームは置くたびにそのレイヤーの一番奥へ（画面と同じ）なので、並びの逆の順に置く。ほかは並びの順
            const order = da.items.filter((it: any) => it.type === 'frame').reverse().concat(da.items.filter((it: any) => it.type !== 'frame'));
            order.forEach((it: any) => {
                const op: any = { op: 'add', ref: 'r' + ops.length, type: it.type, x: it.x, y: it.y, w: it.w, h: it.h };
                if (it.text !== undefined) { op.text = it.text; }
                if (it.color !== undefined) { op.color = it.color; }
                if (it.type === 'shape') { op.shape = it.shape; }
                if (it.type === 'shape' && it.shape === 'uml-class') { op.attributes = it.sections[1]; op.operations = it.sections[2]; }
                if (it.type === 'frame') { for (const k of ['corner', 'stroke', 'fill', 'lineStyle']) { if (it[k] !== undefined) { op[k] = it[k]; } } }
                ops.push(op);
                refs.set(it.id, op.ref);
            });
            const refOf = (id: string) => '$' + refs.get(id);
            da.edges.forEach((e: any, i: number) => {
                const op: any = { op: 'connect', ref: 'e' + i, from: refOf(e.from), to: refOf(e.to) };
                for (const k of ['fromAnchor', 'toAnchor']) { if (e[k]) { op[k] = { x: e[k].x, y: e[k].y }; } }
                for (const k of ['label', 'color', 'fromEnd', 'toEnd', 'style', 'width', 'route']) { if (e[k] !== undefined) { op[k] = e[k]; } }
                ops.push(op);
                if (e.manual) { ops.push({ op: 'bend', id: '$e' + i, points: e.points }); }
            });
            await ok('fractal_canvas', { path: b.canvasPath, ops });
            const db = readDoc(b.canvasPath);
            expect(norm(da), kind).toEqual(norm(db));
            expect(da.version).toBe(db.version);
        }
    });

    test('DGM-AC-1: ノードのアイコン — 探す語（略称・名前）か { library, path } で 1 つに決まればアイコンの画像（名前つき — 画面と同じ写し・同じアイコンは使い回す）で並べ、線・グループ・check もほかのノードと同じ。決まらなければ書かずに AMBIGUOUS / NOT_FOUND と候補', async () => {
        const lib = mkIconLib('dgm');
        writeSettings([lib]);
        const n = mkNote('icons-dgm');
        const spec = {
            kind: 'architecture', name: 'アイコンの構成',
            groups: [{ id: 'aws', label: 'AWS Cloud' }, { id: 'vpc', label: 'VPC', parent: 'aws' }],
            nodes: [
                { id: 'u', label: '利用者', type: 'user' },
                { id: 'cf', icon: 'cloudfront', group: 'aws' },
                { id: 'fn', icon: 'lambda', label: 'API 関数', group: 'vpc' },
                { id: 'ec2', icon: { library: lib, path: 'Architecture-Service-Icons_07312025/Arch_Compute/64/Arch_Amazon-EC2_64.svg' }, group: 'vpc' },
                { id: 's3a', icon: 's3', label: 'ログ', group: 'aws' },
                { id: 's3b', icon: 'S3', label: '静的ファイル', group: 'aws' },
            ],
            edges: [{ from: 'u', to: 'cf', label: 'HTTPS' }, { from: 'cf', to: 'fn' }, { from: 'fn', to: 'ec2' }, { from: 'fn', to: 's3a' }, { from: 'cf', to: 's3b' }],
        };
        const r = await dgm({ op: 'diagram', path: n.canvasPath, expectedHash: hashOf(n.canvasPath), ...spec });
        expect(r.check.total, JSON.stringify(r.check.issues.slice(0, 5))).toBe(0);
        const d = readDoc(n.canvasPath);
        const img = (id: string) => CM.findItem(d, r.ids[id]);
        expect(img('cf')).toMatchObject({ type: 'image', label: 'Amazon CloudFront', icon: { library: path.basename(lib) }, w: 64, h: 64 });
        expect(img('fn')).toMatchObject({ type: 'image', label: 'API 関数', icon: { path: 'Architecture-Service-Icons_07312025/Arch_Compute/64/Arch_AWS-Lambda_64.svg' } });
        expect(img('ec2')).toMatchObject({ type: 'image', label: 'Amazon EC2', w: 64, h: 48 });
        expect(CM.isIconImage(img('s3a'))).toBe(true);
        // 同じアイコンは 1 つの写しを使い回す（画面と同じ — placeCanvasIcon の D8）
        expect(img('s3a').src).toBe(img('s3b').src);
        expect(fs.readdirSync(path.join(n.dir, 'images')).filter((f) => /Simple-Storage/.test(f))).toHaveLength(1);
        // 線はアイコンに付く・グループの中に入る
        expect(d.edges.some((e: any) => e.from === r.ids.cf && e.to === r.ids.fn)).toBe(true);
        const inside = (o: any, i: any) => i.x >= o.x && i.y >= o.y && i.x + i.w <= o.x + o.w && i.y + i.h <= o.y + o.h;
        expect(inside(CM.findItem(d, r.groups.vpc), img('ec2'))).toBe(true);
        // 1 つに決まらない: 何も写さない・書かない
        const m = mkNote('icons-amb');
        const h0 = hashOf(m.canvasPath);
        const amb = await fail('fractal_diagram', { op: 'diagram', path: m.canvasPath, kind: 'architecture', nodes: [{ id: 'a', icon: 'simple' }, { id: 'b', icon: 'zzzz-nothing' }] });
        expect(amb.code).toBe('AMBIGUOUS');
        const byNode = Object.fromEntries(amb.nodes.map((x: any) => [x.node, x]));
        expect(byNode.a.error).toBe('ambiguous');
        expect(byNode.a.candidates.map((x: any) => x.name).sort()).toEqual(['Amazon Simple Queue Service', 'Amazon Simple Storage Service']);
        expect(byNode.a.candidates[0]).toEqual(expect.objectContaining({ library: lib, path: expect.any(String) }));
        expect(byNode.b.error).toBe('not-found');
        expect(hashOf(m.canvasPath)).toBe(h0);
        expect(fs.existsSync(path.join(m.dir, 'images'))).toBe(false);
        const nf = await fail('fractal_diagram', { op: 'diagram', path: m.canvasPath, kind: 'architecture', nodes: [{ id: 'b', icon: 'zzzz-nothing' }] });
        expect(nf.code).toBe('NOT_FOUND');
        // 候補の { library, path } を渡し直せば描ける
        const r2 = await dgm({ op: 'diagram', path: m.canvasPath, kind: 'architecture', nodes: [{ id: 'a', icon: { library: byNode.a.candidates[0].library, path: byNode.a.candidates[0].path } }] });
        expect(CM.findItem(readDoc(m.canvasPath), r2.ids.a).type).toBe('image');
        // 設定が無い: わけを返す（何も書かない）
        writeSettings([]);
        const m2 = mkNote('icons-none');
        const none = await fail('fractal_diagram', { op: 'diagram', path: m2.canvasPath, kind: 'architecture', nodes: [{ id: 'a', icon: 's3' }] });
        expect(none.code).toBe('NOT_FOUND');
        expect(none.message).toMatch(/iconLibraries/);
    });

    test('DGM-AC-1: 文字の箱の見積もりは本物の画面と同じ値（図形の形ごとの文字の余白・item の種類ごとの字の大きさ）・字の幅は画面の字と同じか広め（はみ出さない側）・折り返しの行の数も画面以上', async ({ page }) => {
        await page.goto('/standalone-canvas.html');
        await page.waitForFunction(() => (window as any).__testApi?.ready);
        const sizes = [[160, 100], [64, 48], [240, 150], [16, 100], [120, 340]];
        const real = await page.evaluate(({ shapes, sizes: ss }) => {
            const R = (window as any).CanvasRender;
            const out: any = {};
            for (const s of shapes) { out[s] = ss.map(([w, h]: number[]) => { const g = R.shapeGeometry(s, w, h); return { ...g.text, label: g.label }; }); }
            return out;
        }, { shapes: CM.SHAPES.concat(['unknown-shape']), sizes });
        for (const s of Object.keys(real)) {
            sizes.forEach(([w, h], i) => {
                const mine = TM.shapeTextInsets(s, w, h);
                const want = real[s][i];
                for (const k of ['l', 't', 'r', 'b']) {
                    if (want[k] === null || want[k] === undefined) { expect(mine[k], `${s} ${w}x${h} ${k}`).toBeNull(); } else { expect(mine[k], `${s} ${w}x${h} ${k}`).toBeCloseTo(want[k], 6); }
                }
                expect(mine.label, `${s} label`).toBe(want.label);
            });
        }
        // 字の大きさ・太さ（canvas.css）
        await page.evaluate(() => {
            const doc = { version: 3, id: 'm', title: 'm', items: [
                { id: 's', type: 'sticky', x: 0, y: 0, w: 160, h: 120, text: 'S', color: 'yellow' },
                { id: 't', type: 'text', x: 200, y: 0, w: 200, h: 40, text: 'T' },
                { id: 'p', type: 'shape', shape: 'rect', x: 0, y: 200, w: 160, h: 100, text: 'P', color: 'blue' },
                { id: 'f', type: 'frame', x: 400, y: 200, w: 300, h: 200, text: 'F' },
                { id: 'c', type: 'shape', shape: 'uml-class', x: 0, y: 400, w: 200, h: 150, text: 'C', sections: ['C', 'a', 'o'], color: 'blue' },
            ], edges: [{ id: 'e', from: 's', to: 'p', label: 'L' }] };
            (window as any).__testApi.initCanvas(JSON.stringify(doc));
        });
        const fonts = await page.evaluate(() => {
            const cs = (sel: string) => { const el = document.querySelector(sel) as HTMLElement; const c = getComputedStyle(el); return { px: parseFloat(c.fontSize), weight: c.fontWeight, lh: c.lineHeight }; };
            return {
                sticky: cs('.canvas-item[data-id="s"] .canvas-item-text'), text: cs('.canvas-item[data-id="t"] .canvas-item-text'),
                shape: cs('.canvas-item[data-id="p"] .canvas-item-text'), frameLabel: cs('.canvas-item[data-id="f"] .canvas-frame-label'),
                className: cs('.canvas-item[data-id="c"] .canvas-class-section--0'), classSection: cs('.canvas-item[data-id="c"] .canvas-class-section--1'),
                edgeLabel: cs('.canvas-edge[data-edge-id="e"] .canvas-edge-label'),
                stickyPad: parseFloat(getComputedStyle(document.querySelector('.canvas-item[data-id="s"]') as HTMLElement).paddingTop),
            };
        });
        expect(fonts.sticky.px).toBe(TM.FONT.sticky.px);
        expect(fonts.text.px).toBe(TM.FONT.text.px);
        expect(fonts.shape.px).toBe(TM.FONT.shape.px);
        expect(fonts.frameLabel.px).toBe(TM.FONT.frameLabel.px);
        expect(Number(fonts.frameLabel.weight)).toBeGreaterThanOrEqual(600);
        expect(fonts.className.px).toBe(TM.FONT.className.px);
        expect(fonts.classSection.px).toBe(TM.FONT.classSection.px);
        expect(fonts.edgeLabel.px).toBe(TM.FONT.edgeLabel.px);
        expect(parseFloat(fonts.shape.lh) / fonts.shape.px).toBeCloseTo(TM.LINE_HEIGHT, 3);
        expect(fonts.stickyPad).toBe(TM.STICKY_PAD);
        // 字の幅: 画面（DOM）で測った幅 ≤ 見積もり ≤ 画面の 1.3 倍。折り返した行の数: 画面 ≤ 見積もり
        const samples = ['注文を受け付ける', 'Application Load Balancer', 'Amazon Simple Storage Service (S3) — 静的ファイル', 'iiiiiiiiii', 'WWWWWWWWWW', '0123456789 / %&@#', 'ログイン画面のデザイン', 'Receive order 12'];
        const dom = await page.evaluate((list) => list.map((t: string) => {
            const el = document.createElement('div');
            el.className = 'canvas-item-text';
            el.style.cssText = 'position:absolute;white-space:pre;display:inline-block;';
            el.textContent = t;
            document.querySelector('.canvas-root')!.appendChild(el);
            const w = el.getBoundingClientRect().width;
            el.remove();
            return w;
        }), samples);
        samples.forEach((t, i) => {
            const est = TM.textWidth(t, 14, false);
            expect(est, `${t}: 見積もり ${est} ≥ 画面 ${dom[i]}`).toBeGreaterThanOrEqual(dom[i] - 0.5);
            expect(est, `${t}: 見積もり ${est} ≤ 画面 ${dom[i]} × 1.3`).toBeLessThanOrEqual(dom[i] * 1.3 + 2);
        });
        const wraps = [[samples[2], 120], ['これはとても長い説明の文で、ノードの最大の幅を超えるので折り返して高さが増えます。', 180], ['The quick brown fox jumps over the lazy dog again and again', 150], ['averyveryverylongwordwithoutanyspacesatall', 100]];
        const domLines = await page.evaluate((list) => list.map(([t, w]: any) => {
            const el = document.createElement('div');
            el.className = 'canvas-item-text';
            el.style.cssText = `position:absolute;width:${w}px;`;
            el.textContent = t;
            document.querySelector('.canvas-root')!.appendChild(el);
            const lines = Math.round(el.getBoundingClientRect().height / parseFloat(getComputedStyle(el).lineHeight));
            el.remove();
            return lines;
        }), wraps);
        wraps.forEach(([t, w], i) => {
            const est = TM.measureText(t, { px: 14, maxWidth: w }).lines;
            expect(est, `${t} @${w}: 見積もり ${est} 行 ≥ 画面 ${domLines[i]} 行`).toBeGreaterThanOrEqual(domLines[i]);
            expect(est, `${t} @${w}`).toBeLessThanOrEqual(domLines[i] + 1);
        });
        // 折れる所の決まり（ハイフンの後・全角の括弧の前後・半角カナ・ハングル・絵文字の並び・禁則）: 見積もりの行の数は画面より少なくならない
        // （少ないと画面ではみ出す — 2026-12-16 に 480 通りを比べた中の、見積もりの方が少なかった形 "1.2.3-beta"・"03-1234-5678" を含む）
        const tricky = ['version 1.2.3-beta (build #45) — released', 'e-mail: someone@example.com, phone: 03-1234-5678', 'ABC（DEF）GHI「JKL」MNO', 'ﾊﾝｶｸｶﾀｶﾅのﾗﾍﾞﾙがﾅｶﾞｲ場合のﾃｽﾄ',
            '한국어 텍스트는 공백으로 단어를 구분합니다 그리고 길어요', '👨‍👩‍👧‍👦 家族の絵文字 👍🏽 と 🇯🇵 の旗', '「かぎ括弧」の中の文、と句読点。そして（括弧）も', 'path/to/some/very/long/file/name.txt'];
        const trickyCases = tricky.flatMap((t) => [72, 104, 136].flatMap((w) => [12, 14, 16].map((px) => ({ t, w, px }))));
        const trickyDom = await page.evaluate((list) => list.map(({ t, w, px }: any) => {
            const el = document.createElement('div');
            el.className = 'canvas-item-text';
            el.style.cssText = `position:absolute;width:${w}px;font-size:${px}px;line-height:1.4;`;
            el.textContent = t;
            document.querySelector('.canvas-root')!.appendChild(el);
            const lines = Math.round(el.getBoundingClientRect().height / parseFloat(getComputedStyle(el).lineHeight));
            el.remove();
            return lines;
        }), trickyCases);
        trickyCases.forEach(({ t, w, px }, i) => {
            const est = TM.measureText(t, { px, maxWidth: w }).lines;
            expect(est, `${t} @${w} ${px}px: 見積もり ${est} 行 ≥ 画面 ${trickyDom[i]} 行`).toBeGreaterThanOrEqual(trickyDom[i]);
        });
    });
});

// ─── アイコン集の fixture（AWS の配布物と同じ形のフォルダ）・設定のファイル ─────────────

const SVG = (w: number, h: number, color: string) => `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}"><rect width="${w}" height="${h}" rx="6" fill="${color}"/></svg>`;

/** アイコン集のフォルダ（絶対パス — 設定の値） */
function mkIconLib(name: string): string {
    const lib = path.join(tmpRoot, 'icons-' + name, 'Asset-Package_07312025');
    const arch = 'Architecture-Service-Icons_07312025';
    const files: Array<[string, string]> = [
        [`${arch}/Arch_Storage/64/Arch_Amazon-Simple-Storage-Service_64.svg`, SVG(64, 64, '#7AA116')],
        [`${arch}/Arch_App-Integration/64/Arch_Amazon-Simple-Queue-Service_64.svg`, SVG(64, 64, '#E7157B')],
        [`${arch}/Arch_Compute/64/Arch_AWS-Lambda_64.svg`, SVG(64, 64, '#ED7100')],
        [`${arch}/Arch_Compute/64/Arch_Amazon-EC2_64.svg`, SVG(64, 48, '#ED7100')],
        [`${arch}/Arch_Networking-Content-Delivery/64/Arch_Amazon-CloudFront_64.svg`, SVG(64, 64, '#8C4FFF')],
        [`${arch}/Arch_Database/64/Arch_Amazon-Aurora_64.svg`, SVG(64, 64, '#C925D1')],
        ['Resource-Icons_07312025/Res_Compute/Res_AWS-Lambda_Lambda-Function_48.svg', SVG(48, 48, '#ED7100')],
    ];
    for (const [rel, body] of files) { put(path.join(lib, rel), body); }
    return lib;
}

/** OS の設定の置き場（icon-settings.ts と同じ決め方 — HOME / APPDATA / XDG_CONFIG_HOME は一時フォルダ） */
function appBase(): string {
    if (process.platform === 'darwin') { return path.join(home, 'Library', 'Application Support'); }
    if (process.platform === 'win32') { return path.join(home, 'AppData', 'Roaming'); }
    return path.join(home, '.config');
}

/** VS Code（Code）の settings.json（JSONC — コメント・最後のカンマ）と、デスクトップ版の設定（入れ子の形）を書く。空なら消す */
function writeSettings(vscodeLibs: string[], desktopLibs?: string[], opts?: { brokenVscode?: boolean }): void {
    const vs = path.join(appBase(), 'Code', 'User', 'settings.json');
    const dt = path.join(appBase(), 'Fractal', 'User', 'settings.json');
    for (const f of [vs, dt]) { try { fs.rmSync(f, { force: true }); } catch { /* ignore */ } }
    if (opts?.brokenVscode) { put(vs, '{ "fractal.canvas.iconLibraries": [ "/x", '); }
    else if (vscodeLibs.length) {
        put(vs, `{\n  // Fractal のアイコン集\n  "editor.fontSize": 13,\n  /* 集 */ "fractal.canvas.iconLibraries": [\n${vscodeLibs.map((l) => `    ${JSON.stringify(l)},`).join('\n')}\n  ],\n}\n`);
    }
    if (desktopLibs && desktopLibs.length) { put(dt, JSON.stringify({ fractal: { canvas: { iconLibraries: desktopLibs } } }, null, 2)); }
}

test.describe('DGM-AC-4: icons / place-icon', () => {
    test('DGM-AC-4: icons — VS Code の settings.json（JSONC）とデスクトップ版の設定のアイコン集を、画面のアイコンの一覧と同じ探し方（名前・分類・集の名前・頭文字・略称）で探す', async () => {
        const lib = mkIconLib('list'), lib2 = path.join(tmpRoot, 'icons-list2', 'MyIcons');
        put(path.join(lib2, 'Server.svg'), SVG(32, 32, '#333'));
        writeSettings([lib], [lib2, lib]);
        const all = await dgm({ op: 'icons', limit: 500 });
        expect(all.configured).toBe(true);
        expect(all.libraries.map((l: any) => [l.library, l.status])).toEqual([[lib, 'ok'], [lib2, 'ok']]);
        expect(all.settings.map((s: any) => s.status).sort()).toEqual(['ok', 'ok']);
        // 頭文字（Simple Queue Service → sqs）・略称（Simple Storage Service → s3）・名前・集の名前
        const sqs = await dgm({ op: 'icons', query: 'sqs' });
        expect(sqs.icons.map((x: any) => x.name)).toEqual(['Amazon Simple Queue Service']);
        const s3 = await dgm({ op: 'icons', query: 'S3' });
        expect(s3.icons.map((x: any) => x.name)).toEqual(['Amazon Simple Storage Service']);
        // 画面と同じ探し方（正典 — 画面の canvas.js も CanvasModel.iconSearchText / iconMatches を使う）
        const raw = [lib, lib2, lib];
        const list = await listCanvasIconLibraries(raw);
        for (const q of ['lambda', 'compute', 'aws', 'myicons', 'amazon simple', 'ｓｑｓ']) {
            const got = await dgm({ op: 'icons', query: q, limit: 500 });
            const want = searchCanvasIcons(list, q).map((h) => h.path);
            expect(got.icons.map((x: any) => x.path), q).toEqual(want);
            const screen = list.icons.filter((ic) => CM.iconMatches(CM.iconSearchText(ic.name, ic.category, list.libraries[ic.lib].name), CM.iconSearchTerms(q))).map((ic) => ic.path);
            expect(want, `${q}: 画面の一覧と同じ`).toEqual(screen);
        }
        const one = await dgm({ op: 'icons', library: path.basename(lib2) });
        expect(one.icons.map((x: any) => x.name)).toEqual(['Server']);
        const lim = await dgm({ op: 'icons', limit: 2 });
        expect(lim.icons).toHaveLength(2);
        expect(lim.more).toBeGreaterThan(0);
    });

    test('DGM-AC-4: place-icon — 探す語か library + path でアイコンを置く（画面と同じ大きさ・名前・どの集のどのファイルか。同じアイコンは写しを使い回す）', async () => {
        const lib = mkIconLib('place');
        writeSettings([lib]);
        const n = mkNote('place');
        const r = await dgm({ op: 'place-icon', path: n.canvasPath, expectedHash: hashOf(n.canvasPath), icon: 'ec2', x: 40, y: 80 });
        expect(r.item).toMatchObject({ x: 40, y: 80, w: 64, h: 48, label: 'Amazon EC2', icon: { library: path.basename(lib), path: 'Architecture-Service-Icons_07312025/Arch_Compute/64/Arch_Amazon-EC2_64.svg' } });
        expect(CM.iconItemSize(64, 48)).toEqual({ w: 64, h: 48 });
        const r2 = await dgm({ op: 'place-icon', path: n.canvasPath, library: lib, icon: 'Architecture-Service-Icons_07312025/Arch_Compute/64/Arch_Amazon-EC2_64.svg', x: 200, y: 80, label: 'Web' });
        expect(r2.item.src).toBe(r.item.src);
        expect(r2.item.label).toBe('Web');
        expect(fs.readdirSync(path.join(n.dir, 'images'))).toHaveLength(1);
        const d = readDoc(n.canvasPath);
        expect(CM.isIconImage(CM.findItem(d, r.item.id))).toBe(true);
        expect(d.version).toBeGreaterThanOrEqual(2);
        const amb = await fail('fractal_diagram', { op: 'place-icon', path: n.canvasPath, icon: 'amazon', x: 0, y: 0 });
        expect(amb.code).toBe('AMBIGUOUS');
        expect(amb.candidates.length).toBeGreaterThan(1);
    });

    test('DGM-AC-4: 設定が無い・読めない・集のフォルダが無いときは、わけを返す', async () => {
        writeSettings([]);
        const none = await dgm({ op: 'icons' });
        expect(none.configured).toBe(false);
        expect(none.reason).toMatch(/settings\.json|iconLibraries/);
        const n = mkNote('noset');
        const e1 = await fail('fractal_diagram', { op: 'place-icon', path: n.canvasPath, icon: 's3' });
        expect(e1.code).toBe('NOT_FOUND');
        writeSettings([], undefined, { brokenVscode: true });
        const broken = await dgm({ op: 'icons' });
        expect(broken.configured).toBe(false);
        expect(broken.reason).toMatch(/読めません/);
        expect(broken.settings.find((s: any) => s.app === 'Code').status).toBe('invalid');
        writeSettings([path.join(tmpRoot, 'no-such-folder')]);
        const missing = await dgm({ op: 'icons' });
        expect(missing.libraries[0]).toMatchObject({ status: 'missing', reason: expect.stringMatching(/フォルダがありません/) });
    });
});

// ─── check・tidy ─────────────────────────────────────────

test.describe('DGM-AC-2: check / tidy', () => {
    test('DGM-AC-2: check はわざと崩した図の重なり・はみ出し・線の交差・item を横切る線・格子からのずれ・小さすぎる文字を全部返す（非表示のレイヤーのものは数えない・範囲を frame / ids で絞れる）', async () => {
        const shape = (id: string, x: number, y: number, w: number, h: number, text = id, extra: object = {}) => ({ id, type: 'shape', shape: 'rect', x, y, w, h, text, color: 'blue', ...extra });
        const n = mkNote('broken', {
            version: 3,
            layers: [{ id: 'Lb', name: 'Base', visible: true, locked: false }, { id: 'Lh', name: 'Hidden', visible: false, locked: false }],
            items: [
                shape('a', 0, 0, 160, 64), shape('b', 80, 32, 160, 64),
                shape('c', 400, 0, 128, 48, 'これはとても長い文字なので箱に入らずにはみ出してしまう文字です。もっと長くします。'),
                shape('p1', 0, 400, 64, 48), shape('p2', 400, 600, 64, 48), shape('p3', 0, 600, 64, 48), shape('p4', 400, 400, 64, 48),
                shape('q1', 800, 0, 64, 48), shape('m', 1000, -8, 64, 64), shape('q2', 1200, 0, 64, 48),
                shape('g', 803, 401, 160, 64),
                shape('big', 0, 1000, 640, 480, 'A'),
                { id: 'fr', type: 'frame', x: 1600, y: 0, w: 200, h: 200, text: 'とても長いフレームの名前なので枠からはみ出します' },
                shape('cross', 1760, 40, 160, 64),
                shape('hid', 10, 10, 100, 40, 'hidden', { layer: 'Lh' }),
            ],
            edges: [
                { id: 'x1', from: 'p1', to: 'p2' }, { id: 'x2', from: 'p3', to: 'p4' },
                { id: 't1', from: 'q1', to: 'q2' },
            ],
        });
        const r = await dgm({ op: 'check', path: n.canvasPath });
        expect(r.ok).toBe(false);
        const of = (kind: string) => r.issues.filter((i: any) => i.kind === kind);
        expect(of('overlap').some((i: any) => i.ids.includes('a') && i.ids.includes('b'))).toBe(true);
        expect(of('overflow').some((i: any) => i.ids.includes('c'))).toBe(true);
        expect(of('overflow').some((i: any) => i.ids.includes('fr') && i.ids.length === 1)).toBe(true);   // 名前が枠より長い
        expect(of('overflow').some((i: any) => i.ids.includes('cross') && i.ids.includes('fr'))).toBe(true);   // 枠をまたぐ
        expect(of('edge-crossing').some((i: any) => i.edges.includes('x1') && i.edges.includes('x2'))).toBe(true);
        expect(of('edge-through-item').some((i: any) => i.ids.includes('m') && i.edges.includes('t1'))).toBe(true);
        expect(of('off-grid').some((i: any) => i.ids.includes('g'))).toBe(true);
        expect(of('text-too-small').some((i: any) => i.ids.includes('big'))).toBe(true);
        for (const k of CHK.KINDS) { expect(r.counts[k], k).toBeGreaterThan(0); }
        expect(r.issues.some((i: any) => i.ids.includes('hid')), '非表示のレイヤーの item は数えない').toBe(false);
        // 範囲を絞る
        const only = await dgm({ op: 'check', path: n.canvasPath, ids: ['g'] });
        expect(only.issues.map((i: any) => i.kind)).toEqual(['off-grid']);
        const inFrame = await dgm({ op: 'check', path: n.canvasPath, frame: 'fr' });
        expect(inFrame.issues.every((i: any) => i.ids.includes('fr') || i.ids.includes('cross'))).toBe(true);
        // 直した図は 0（同じ判定 — 生成した図）
        const g = mkNote('clean');
        const made = await dgm({ op: 'diagram', path: g.canvasPath, ...gen('flow', 12) });
        expect((await dgm({ op: 'check', path: g.canvasPath, frame: made.diagram.frame })).total).toBe(0);
    });

    test('DGM-AC-2: tidy は崩した図（動かした・大きさを変えた・格子から外れた・線でつながっていない item・入れ子のフレームの中の item）を並べ直して揃え、check の問題を 0 にする（frame・ids）', async () => {
        test.setTimeout(60000);
        const n = mkNote('tidy');
        const made = await dgm({ op: 'diagram', path: n.canvasPath, ...gen('architecture', 12) });
        const frame = made.diagram.frame;
        // 崩す: 動かす（重ねる・格子から外す）・大きさを変える・フレームの中に線でつながっていない付箋
        const ids = Object.values(made.ids) as string[];
        const fb = CM.findItem(readDoc(n.canvasPath), frame);
        const ops: any[] = ids.slice(0, 6).map((id, i) => ({ op: 'move', ids: [id], dx: (i % 2 ? 37 : -29) + i * 3, dy: (i % 3) * 21 + 5 }));
        ops.push({ op: 'resize', id: ids[6], w: 333, h: 77 });
        ops.push({ op: 'add', type: 'sticky', x: fb.x + 40, y: fb.y + 40, text: 'メモ（つながっていない）', ref: 'memo' });
        const w1 = await ok('fractal_canvas', { path: n.canvasPath, ops });
        const broken = await dgm({ op: 'check', path: n.canvasPath, frame });
        expect(broken.total).toBeGreaterThan(0);
        // 崩した後の入れ子（キャンバスではフレームに収まっているものがフレームの中身 — tidy はそれを保つ）
        const db0 = readDoc(n.canvasPath);
        const within = (o: any, i: any) => i.x >= o.x && i.y >= o.y && i.x + i.w <= o.x + o.w && i.y + i.h <= o.y + o.h;
        const groupFrames = Object.values(made.groups) as string[];
        const containedBefore = groupFrames.flatMap((fid) => ids.filter((id) => within(CM.findItem(db0, fid), CM.findItem(db0, id))).map((id) => [fid, id]));
        expect(containedBefore.length).toBeGreaterThan(0);
        const t = await dgm({ op: 'tidy', path: n.canvasPath, expectedHash: w1.contentHash, frame });
        expect(t.tidy.kind).toBe('architecture');
        expect(t.check.total, JSON.stringify(t.check.issues.slice(0, 5))).toBe(0);
        const d = readDoc(n.canvasPath);
        expect(offGrid(d)).toEqual([]);
        const f2 = CM.findItem(d, frame);
        const inside = (o: any, i: any) => i.x >= o.x && i.y >= o.y && i.x + i.w <= o.x + o.w && i.y + i.h <= o.y + o.h;
        const memo = CM.findItem(d, w1.refs.memo);
        expect(inside(f2, memo), 'つながっていない item もフレームの中に並ぶ').toBe(true);
        // 入れ子: 崩した後にグループのフレームに収まっていたノードは、並べ直した後もそのフレームの中
        for (const [fid, id] of containedBefore) { expect(inside(CM.findItem(d, fid), CM.findItem(d, id)), `${fid} の ${id}`).toBe(true); }
        expect(CHK.checkCanvas(d, {}).total).toBe(0);
        // 同じ図をもう一度 tidy しても同じ（揃った図はそのまま）
        const t2 = await dgm({ op: 'tidy', path: n.canvasPath, frame });
        expect(t2.contentHash).toBe(t.contentHash);
        // ids: フレームの無い item をその場で並べ直す
        const m = mkNote('tidy-ids', {
            version: 3,
            items: [
                { id: 'a', type: 'shape', shape: 'rect', x: 13, y: 7, w: 100, h: 40, text: 'Alpha', color: 'blue' },
                { id: 'b', type: 'shape', shape: 'rect', x: 50, y: 20, w: 300, h: 300, text: 'Beta', color: 'blue' },
                { id: 'c', type: 'shape', shape: 'rect', x: 31, y: 400, w: 90, h: 30, text: 'Gamma', color: 'blue' },
                { id: 'z', type: 'sticky', x: 2000, y: 2000, w: 160, h: 120, text: 'そのまま' },
            ],
            edges: [{ id: 'ab', from: 'a', to: 'b' }, { id: 'bc', from: 'b', to: 'c' }],
        });
        const tm = await dgm({ op: 'tidy', path: m.canvasPath, ids: ['a', 'b', 'c'] });
        expect(tm.check.total, JSON.stringify(tm.check.issues)).toBe(0);
        const dm = readDoc(m.canvasPath);
        expect(CM.findItem(dm, 'z')).toMatchObject({ x: 2000, y: 2000 });
        expect(CM.findEdge(dm, 'ab').route).toBe('elbow');
        // シーケンス図は作り直す（tidy は断る）
        const s = mkNote('tidy-seq');
        const ms = await dgm({ op: 'diagram', path: s.canvasPath, kind: 'sequence', nodes: [{ id: 'a' }, { id: 'b' }], edges: [{ from: 'a', to: 'b' }] });
        expect((await fail('fractal_diagram', { op: 'tidy', path: s.canvasPath, frame: ms.diagram.frame })).message).toMatch(/sequence/);
    });
});

// ─── DGM-AC-3: preview（tool の口 — 絵の中身の細かい確かめは canvas-diagram-preview.spec.ts）─────────

/** PNG（8bit・RGB / RGBA・インターレース無し — resvg の出す形）を画素に戻す */
function decodePng(buf: Buffer): { w: number; h: number; px: (x: number, y: number) => number[] } {
    expect(buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])), 'PNG の頭').toBe(true);
    expect(buf.toString('ascii', 12, 16)).toBe('IHDR');
    const w = buf.readUInt32BE(16), h = buf.readUInt32BE(20), depth = buf[24], ctype = buf[25], interlace = buf[28];
    expect({ depth, interlace }).toEqual({ depth: 8, interlace: 0 });
    const bpp = ctype === 6 ? 4 : ctype === 2 ? 3 : 0;
    expect(bpp, `色の形 ${ctype}`).toBeGreaterThan(0);
    const idat: Buffer[] = [];
    for (let o = 8; o + 8 <= buf.length;) {
        const len = buf.readUInt32BE(o), type = buf.toString('ascii', o + 4, o + 8);
        if (type === 'IDAT') { idat.push(buf.subarray(o + 8, o + 8 + len)); }
        o += 12 + len;
    }
    const raw = zlib.inflateSync(Buffer.concat(idat));
    const stride = w * bpp, out = Buffer.alloc(h * stride);
    for (let y = 0; y < h; y++) {
        const f = raw[y * (stride + 1)], base = y * (stride + 1) + 1;
        for (let i = 0; i < stride; i++) {
            const a = i >= bpp ? out[y * stride + i - bpp] : 0, b = y ? out[(y - 1) * stride + i] : 0, cc = y && i >= bpp ? out[(y - 1) * stride + i - bpp] : 0;
            let v = raw[base + i];
            if (f === 1) { v += a; } else if (f === 2) { v += b; } else if (f === 3) { v += (a + b) >> 1; } else if (f === 4) {
                const p = a + b - cc, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - cc);
                v += pa <= pb && pa <= pc ? a : pb <= pc ? b : cc;
            }
            out[y * stride + i] = v & 255;
        }
    }
    return { w, h, px: (x, y) => { const o = y * stride + x * bpp; return [out[o], out[o + 1], out[o + 2]]; } };
}
const sameColor = (p: number[], q: number[]) => p.every((v, i) => Math.abs(v - q[i]) <= 3);

test.describe('DGM-AC-3: preview（tool）', () => {
    test('DGM-AC-3: preview は図の PNG を MCP の image（image/png・base64）で返し、width・height・scale・rect・warnings を文字で一緒に返す（キャンバス全体・frame・rect・maxSide — 読むだけ）', async () => {
        test.setTimeout(60000);
        const n = mkNote('preview');
        const made = await dgm({
            op: 'diagram', path: n.canvasPath, kind: 'architecture', name: '注文の構成',
            nodes: [{ id: 'u', label: 'お客様', type: 'user' }, { id: 'api', label: 'API Gateway', group: 'aws' }, { id: 'fn', label: '注文を受ける関数', group: 'aws' }, { id: 'db', label: '注文の表', type: 'database', group: 'aws' }],
            groups: [{ id: 'aws', label: 'AWS（東京）' }],
            edges: [{ from: 'u', to: 'api', label: 'HTTPS' }, { from: 'api', to: 'fn' }, { from: 'fn', to: 'db' }],
        });
        const before = fs.readFileSync(n.canvasPath);
        const call = (args: object) => c.call('fractal_diagram', { op: 'preview', path: n.canvasPath, ...args });
        const image = (r: any) => {
            expect(r.isError, r.text.slice(0, 600)).toBe(false);
            expect(r.content.map((x: any) => x.type), '文字（大きさ・倍率・警告）と絵').toEqual(['text', 'image']);
            const img = r.content[1] as any;
            expect(img.mimeType).toBe('image/png');
            expect(typeof img.data).toBe('string');
            const png = decodePng(Buffer.from(img.data, 'base64'));
            expect({ w: png.w, h: png.h }).toEqual({ w: r.json.width, h: r.json.height });
            return png;
        };
        // キャンバス全体（倍率 1 — 小さい図は縮めない・拡大しない）
        const all = await call({});
        const pa = image(all);
        expect(all.json).toMatchObject({ ok: true, op: 'preview', absPath: n.canvasPath, contentHash: hashOf(n.canvasPath), scale: 1, scope: 'canvas', items: Object.keys(made.ids).length + 2 });
        expect(Array.isArray(all.json.warnings)).toBe(true);
        expect(all.json.warnings.filter((w: any) => !/font/.test(w.code))).toEqual([]);
        expect(all.json.image, '絵は image の中だけ（文字に base64 を入れない）').toBeUndefined();
        // 描いた中身: ノードの箱の中は、ノードのすぐ外（グループの中の地）と違う色
        const doc = readDoc(n.canvasPath);
        const at = (p: ReturnType<typeof decodePng>, r: any, wx: number, wy: number) => p.px(Math.floor((wx - r.x) * all.json.scale), Math.floor((wy - r.y) * all.json.scale));
        for (const k of ['api', 'fn']) {
            const it = CM.findItem(doc, made.ids[k]);
            expect(sameColor(at(pa, all.json.rect, it.x + 6, it.y + 6), at(pa, all.json.rect, it.x - 6, it.y + 6)), `${k} の箱が描かれている`).toBe(false);
        }
        // frame: そのフレームと上の名前の範囲だけ
        const box = made.diagram.box;
        const fr = await call({ frame: made.diagram.frame });
        image(fr);
        expect(fr.json).toMatchObject({ scope: 'frame', frame: made.diagram.frame, scale: 1 });
        expect(fr.json.rect.x).toBeLessThanOrEqual(box.x);
        expect(fr.json.rect.y).toBeLessThanOrEqual(box.y - 13);
        expect(fr.json.rect.x + fr.json.rect.w).toBeGreaterThanOrEqual(box.x + box.w);
        expect(fr.json.rect.y + fr.json.rect.h).toBeGreaterThanOrEqual(box.y + box.h);
        // rect + maxSide: 範囲だけ・長い辺を縮めて scale と warnings（読めないほど縮めたら範囲を絞る hint）
        const sm = await call({ rect: { x: box.x, y: box.y, w: box.w, h: box.h }, maxSide: 64 });
        const ps = image(sm);
        expect(sm.json.scope).toBe('rect');
        expect(sm.json.rect).toEqual({ x: box.x, y: box.y, w: box.w, h: box.h });
        expect(Math.max(ps.w, ps.h)).toBeLessThanOrEqual(64);
        expect(sm.json.scale).toBeCloseTo(64 / Math.max(box.w, box.h), 5);
        expect(sm.json.warnings.map((w: any) => w.code)).toContain('scaled-down');
        expect(sm.json.hint).toMatch(/frame か rect/);
        // 何も無い所の rect は地の色だけ
        const empty = await call({ rect: { x: box.x + box.w + 4000, y: box.y, w: 200, h: 100 } });
        const pe = image(empty);
        const bg = pe.px(0, 0);
        for (const [x, y] of [[10, 10], [100, 50], [199, 99]]) { expect(sameColor(pe.px(x, y), bg)).toBe(true); }
        // 読むだけ: キャンバスは変わらない
        expect(fs.readFileSync(n.canvasPath).equals(before)).toBe(true);
        // 空のキャンバス: 絵は返し、warnings に empty
        const e = mkNote('preview-empty');
        const er = await c.call('fractal_diagram', { op: 'preview', path: e.canvasPath });
        image(er);
        expect(er.json.warnings.map((w: any) => w.code)).toContain('empty');
        // 断る: path 無し・無いフレーム・フレームでない id・形の違う rect・範囲の外の maxSide・知らない欄（綴りの違い）
        expect((await fail('fractal_diagram', { op: 'preview' })).code).toBe('INVALID');
        expect((await fail('fractal_diagram', { op: 'preview', path: n.canvasPath, frame: 'nope' })).code).toBe('NOT_FOUND');
        expect((await fail('fractal_diagram', { op: 'preview', path: n.canvasPath, frame: made.ids.api })).code).toBe('INVALID');
        for (const bad of [{ rect: { x: 0, y: 0, w: 0, h: 10 } }, { rect: { x: 0, y: 0, w: 10 } }, { maxSide: 32 }, { maxSide: 4096 }, { maxside: 512 }]) {
            const r = await call(bad);
            expect(r.isError, JSON.stringify(bad)).toBe(true);
        }
    });

    test('DGM-AC-3: 絵の文字の幅・折り返しは並べる側と同じ見積もり（正典 canvas-text-metrics — canvas-svg-render の estimateTextWidth・wrapLines）', () => {
        // 写しの折り返し（別の禁則・括弧・半角カナ・絵文字の並び・ハイフンの扱い）だと、ここの字の並びで行が変わる（2026-12-16 に確かめた）
        const samples = ['注文を受けて在庫を確かめ、決済して発送の手配をする', 'Receive order and check the stock level before charging the card', 'API Gateway（REST）→ Lambda',
            'Amazon Simple Storage Service (S3)', 'ユーザー認証（Cognito）・ﾊﾝｶｸ・한국어・😀', 'W'.repeat(40) + ' iiii lll', 'ABC（DEF）GHI「JKL」MNO',
            '👨‍👩‍👧‍👦 家族の絵文字 👍🏽 と 🇯🇵 の旗', 'version 1.2.3-beta (build #45) — released', 'e-mail: someone@example.com, phone: 03-1234-5678', '  先頭の空白\n\n改行のあと'];
        for (const px of [12, 13, 14, 16]) {
            for (const bold of [false, true]) {
                for (const s of samples) {
                    expect(SR.estimateTextWidth(s, px, bold ? 700 : 400), `${s} ${px} ${bold}`).toBe(TM.textWidth(s, px, bold));
                    for (const w of [72, 104, 136, 232]) {
                        expect(SR.wrapLines(s, w, px, bold ? 700 : 400), `${s} ${px} ${bold} ${w}`).toEqual(TM.wrapLines(s, w, px, bold).map((l: any) => l.text.replace(/\s+$/, '')));
                    }
                }
            }
        }
    });
});

test.describe('DGM-AC-5', () => {
    test('DGM-AC-5 TC-PERF-01: 200 ノードの図（流れ図・入れ子のグループの構成図）を 2 秒以内に並べる（MCP の呼び出し — 読む・並べる・置く・書く・check まで）', async () => {
        for (const kind of ['flow', 'architecture', 'class']) {
            const n = mkNote('perf-' + kind);
            const t0 = Date.now();
            const r = await dgm({ op: 'diagram', path: n.canvasPath, ...gen(kind, 200) });
            const ms = Date.now() - t0;
            expect(Object.keys(r.ids)).toHaveLength(200);
            expect(ms, `${kind}: ${ms}ms`).toBeLessThan(2000);
        }
    });
});

test.describe('DGM-AC-6', () => {
    test('DGM-AC-6: ELK のライセンスの写しが plugin にあり、ELK は MCP の bundle にだけ入る（拡張機能の src・bundle は読まない）。skill に図の種類ごとの作り方・見た目の決まり・手順・悪い例がある', () => {
        const lic = path.join(ROOT, 'agent-capability/plugin/licenses/elkjs-EPL-2.0.txt');
        expect(fs.existsSync(lic)).toBe(true);
        const text = fs.readFileSync(lic, 'utf8');
        expect(text).toMatch(/elkjs/);
        expect(text).toMatch(/Eclipse Public License - v 2\.0/);
        expect(text).toMatch(/DEFINITIONS/);
        // ELK は MCP の bundle に入り、拡張機能の src は elkjs を読まない（bundle も — あれば）
        const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'agent-capability/server-src/package.json'), 'utf8'));
        expect(pkg.dependencies.elkjs).toMatch(/^\d+\.\d+\.\d+$/);
        expect(fs.readFileSync(MCP_SERVER, 'utf8')).toMatch(/org\.eclipse\.elk/);
        const srcFiles: string[] = [];
        const walk = (d: string) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) { walk(p); } else if (/\.(ts|js|mjs)$/.test(e.name)) { srcFiles.push(p); } } };
        walk(path.join(ROOT, 'src'));
        const users = srcFiles.filter((f) => /from ['"]elkjs|require\(['"]elkjs/.test(fs.readFileSync(f, 'utf8')));
        expect(users, '拡張機能・画面のコードは elkjs を読まない（正典は layout を受け取る）').toEqual([]);
        for (const out of ['out/extension.js', 'out/shared/canvas-diagram.js']) {
            const p = path.join(ROOT, out);
            if (fs.existsSync(p)) { expect(fs.readFileSync(p, 'utf8'), out).not.toMatch(/org\.eclipse\.elk/); }
        }
        // skill の手引き
        const skill = fs.readFileSync(path.join(ROOT, 'agent-capability/plugin/skills/fractal/SKILL.md'), 'utf8');
        expect(skill).toMatch(/\[references\/diagram\.md\]\(references\/diagram\.md\)/);
        const guide = fs.readFileSync(path.join(ROOT, 'agent-capability/plugin/skills/fractal/references/diagram.md'), 'utf8');
        for (const h of ['流れ図', '構成図', '木・マインドマップ', 'シーケンス図', '時間の流れ', 'カードの並び', 'クラス図・ER 図']) { expect(guide, h).toMatch(new RegExp('### ' + h)); }
        expect(guide).toMatch(/## 見た目の決まり/);
        expect(guide).toMatch(/## 手順（diagram → check → preview → 直す）/);
        expect(guide).toMatch(/## 悪い例/);
        expect(guide).toMatch(/op:"icons"/);
        // preview の引数と返り値（tool の preview と同じ名前）
        for (const k of ['op:"preview"', 'maxSide', 'rect: {x, y, w, h}', 'scale', 'warnings', 'scaled-down', 'diagram.frame']) { expect(guide, k).toContain(k); }
        for (const k of ['standard', 'soft', 'mono', 'primary', 'attention', '8px']) { expect(guide).toContain(k); }
        // tool の説明も手引きへ
        expect(fs.readFileSync(path.join(ROOT, 'agent-capability/server-src/src/server.mjs'), 'utf8')).toMatch(/reg\('fractal_diagram'/);
    });
});

