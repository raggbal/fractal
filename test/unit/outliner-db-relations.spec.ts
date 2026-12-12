/**
 * outliner-db-relations.spec.ts — DB リンク（双方向）の正典・host・配線・速さ（spec 20261211-1033-db-relations-two-way）
 *
 * DBR-AC-1: outline.relations を読み書きでき、A に DB リンク列を作ると B に逆向きの列ができる（自分自身なら同じ .out に 2 列）。
 *           .out の列はつながりの id と side だけでセルの値を持たない。rc.14〜17 の一方向の列は開いたときに移る（D7）。
 *           写した .out の列はつながりの切れた列（D6）。Notes・VS Code 単体の .out が同じ正典で答え、つながりの変化を知らせる
 * DBR-AC-3: 2 つの画面で同時につないでも両方の組が残る（楽観ロックと組の 3-way）。中間のファイルが壊れていたら書かずに知らせる。
 *           見つからない組は 30 日で消え、Clean Unused Files でもすぐ消せる。MCP の fractal_get が値を返す
 * DBR-AC-4: 1000 行・DB リンク 10 列で、届いた値はセルだけ書き換え（表全体を描き直さない）、時間を記録する
 *
 * 画面の確かめは本物の outliner.js（test/html/standalone-outliner.html — VS Code 単体の .out と同じ webview）に、本物の host の正典
 * （handleRelationsMessage・resolveDbLinkTargets・listDbLinkCandidates）の答えを返して行う。provider の配線は vscode の stub の上で起動する。
 */
import { test, expect, Page } from '@playwright/test';
import { spawn, ChildProcessWithoutNullStreams } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as url from 'url';

const ROOT = path.resolve(__dirname, '..', '..');
const SRC_PREFIX = path.join(ROOT, 'src') + path.sep;
type Msg = Record<string, any>;

// eslint-disable-next-line @typescript-eslint/no-var-requires
const L = require('../../src/shared/inapp-link-utils.js');
// eslint-disable-next-line @typescript-eslint/no-var-requires
const Core = require('../../src/shared/outline-relations-core.js');
// eslint-disable-next-line @typescript-eslint/no-var-requires
const EM = require('../../src/shared/external-merge.js');
// vscode に依存しない正典（require.cache を消す makeHost の外で読むもの）
// eslint-disable-next-line @typescript-eslint/no-var-requires
const R = () => require('../../src/shared/outline-relations');
// eslint-disable-next-line @typescript-eslint/no-var-requires
const RH = () => require('../../src/shared/outline-relations-host');
// eslint-disable-next-line @typescript-eslint/no-var-requires
const DBL = () => require('../../src/shared/outliner-dblink-host');

const tmpDirs: string[] = [];
function tmp(prefix: string): string {
    const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
    tmpDirs.push(d);
    return d;
}
test.afterEach(() => {
    for (const d of tmpDirs.splice(0)) { fs.rmSync(d, { recursive: true, force: true }); }
});
function put(p: string, content: string | Buffer): void {
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, content);
}
const readJson = (p: string) => JSON.parse(fs.readFileSync(p, 'utf8'));

type Row = { id: string; text: string; children?: Row[] };
/** .out の中身（node は正典 addNode と同じ欄 — L-20261109-new-out-node-format） */
function outData(title: string, rows: Row[], extra?: Record<string, unknown>): any {
    const nodes: Record<string, any> = {};
    const add = (r: Row, parentId: string | null): string => {
        nodes[r.id] = {
            id: r.id, parentId, children: [], text: r.text, tags: [], isPage: false, pageId: null,
            collapsed: false, checked: null, subtext: '', images: [], filePath: null,
        };
        nodes[r.id].children = (r.children || []).map((c) => add(c, r.id));
        return r.id;
    };
    const rootIds = rows.map((r) => add(r, null));
    return { version: 1, title, rootIds, nodes, ...(extra || {}) };
}
function ledger(dir: string, items: Array<{ id: string; title: string }>): void {
    const map: Record<string, unknown> = {};
    for (const it of items) { map[it.id] = { type: 'file', id: it.id, title: it.title }; }
    put(path.join(dir, 'outline.note'), JSON.stringify({ version: 1, rootIds: items.map((i) => i.id), items: map }, null, 2));
}

const ORDERS: Row[] = [{ id: 'r1', text: 'A-001' }, { id: 'r2', text: 'A-002' }, { id: 'r3', text: 'A-003' }];
const PRODUCTS: Row[] = [
    { id: 'p1', text: 'りんご', children: [{ id: 'p1a', text: '赤いりんご' }] },
    { id: 'p2', text: 'みかん' },
    { id: 'p4', text: 'ぶどう' },
];
const OUTLINE_COL = { id: 'col_outliner', type: 'outliner', name: 'Outline', width: 200 };

/** note（注文 = orders.out・商品 = products.out）。name = note のフォルダの名前（In-App リンクの note の名前） */
function makeNote(name = 'shop', opts?: { ordersColumns?: any[]; productsColumns?: any[]; relations?: Record<string, unknown> }) {
    const root = tmp('dbrh-');
    const note = path.join(root, name);
    const orders = path.join(note, 'orders.out');
    const products = path.join(note, 'products.out');
    put(orders, JSON.stringify(outData('注文', ORDERS, { viewMode: 'database', columns: [OUTLINE_COL].concat(opts?.ordersColumns || []) }), null, 2));
    put(products, JSON.stringify(outData('商品', PRODUCTS, { viewMode: 'database', columns: [OUTLINE_COL].concat(opts?.productsColumns || []) }), null, 2));
    ledger(note, [{ id: 'orders', title: '注文' }, { id: 'products', title: '商品' }]);
    if (opts?.relations) { put(path.join(note, 'outline.relations'), JSON.stringify({ version: 1, relations: opts.relations }, null, 2)); }
    return {
        root, note, orders, products,
        relPath: path.join(note, 'outline.relations'),
        url: (id: string) => L.buildOutLink(name, id),
        ctx: (selfPath: string, folders?: string[]) => ({ noteFolder: note, selfPath, folders: folders || [note] }),
    };
}
/** 注文の品目（a）⇄ 商品の注文（b）のつながり rel1 */
function linkedNote(pairs: Array<[string, string]>, name = 'shop') {
    return makeNote(name, {
        ordersColumns: [{ id: 'c_link', type: 'dblink', name: '品目', width: 200, relation: 'rel1', side: 'a' }],
        productsColumns: [{ id: 'c_back', type: 'dblink', name: '注文', width: 200, relation: 'rel1', side: 'b' }],
        relations: { rel1: { a: { outId: 'orders', columnId: 'c_link' }, b: { outId: 'products', columnId: 'c_back' }, pairs: pairs.map(([a, b]) => ({ a, b })) } },
    });
}
const tmpLeftovers = (dir: string) => fs.readdirSync(dir).filter((f) => f.includes('.tmp-'));

// ────────────────────────────────────────────
// DBR-AC-1: 正典（outline.relations の形・読み書き・列の形）
// ────────────────────────────────────────────

test.describe('DBR-AC-1 正典: outline.relations を読み書きできる・列はつながりの id と side だけ', () => {
    test('DBR-AC-1 readRelations / commitRelations: 無い = 空（書けば作る — tmp + rename）・同じ組は 1 つ・知らないキーは残す・壊れた / 新しい version は読めない（書かない）', () => {
        const n = makeNote();
        const r = R();
        const none = r.readRelations(n.note);
        expect(none).toMatchObject({ status: 'absent', text: null, stamp: 'absent' });
        expect(none.data).toEqual({ version: 1, relations: {} });
        // 作る（a = 注文の c1・b = 商品の c2）+ 組を足す（同じ組は 1 つ）
        const c = r.commitRelations(n.note, (d: any) => {
            Core.createRelation(d, 'relX', { outId: 'orders', columnId: 'c1' }, { outId: 'products', columnId: 'c2' });
            return Core.applyOps(d, [
                { op: 'add', rel: 'relX', a: 'r1', b: 'p2' }, { op: 'add', rel: 'relX', a: 'r1', b: 'p2' }, { op: 'add', rel: 'relX', a: 'r2', b: 'p1' },
            ]).changed > 0;
        });
        expect(c).toMatchObject({ ok: true, changed: true, merged: false });
        expect(readJson(n.relPath)).toEqual({
            version: 1,
            relations: { relX: { a: { outId: 'orders', columnId: 'c1' }, b: { outId: 'products', columnId: 'c2' }, pairs: [{ a: 'r1', b: 'p2' }, { a: 'r2', b: 'p1' }] } },
        });
        expect(tmpLeftovers(n.note)).toEqual([]);
        // 変えない mutate は書かない（mtime も同じ）
        const before = fs.statSync(n.relPath).mtimeMs;
        expect(r.commitRelations(n.note, () => false)).toMatchObject({ ok: true, changed: false });
        expect(fs.statSync(n.relPath).mtimeMs).toBe(before);
        // 知らないキー（次の版が足したもの）は書き戻しても残る。重なった組は 1 つに
        const raw = readJson(n.relPath);
        raw.future = { x: 1 };
        raw.relations.relX.color = 'blue';
        raw.relations.relX.pairs.push({ a: 'r1', b: 'p2', note: 'dup' });
        raw.relations.relX.pairs[0].weight = 3;
        put(n.relPath, JSON.stringify(raw));
        const again = r.readRelations(n.note);
        expect(again.status).toBe('ok');
        expect(again.data.relations.relX.pairs).toEqual([{ a: 'r1', b: 'p2', weight: 3 }, { a: 'r2', b: 'p1' }]);
        r.commitRelations(n.note, (d: any) => Core.applyOps(d, [{ op: 'remove', rel: 'relX', a: 'r2', b: 'p1' }]).changed > 0);
        expect(readJson(n.relPath)).toMatchObject({ future: { x: 1 }, relations: { relX: { color: 'blue', pairs: [{ a: 'r1', b: 'p2', weight: 3 }] } } });
        // 壊れた JSON・形の違うもの・この版より新しい version → 読めない（broken）。書かない（中身はそのまま）
        for (const bad of ['{ "version": 1, "relations": {', JSON.stringify({ version: 2, relations: {} }), JSON.stringify({ relations: { x: { a: { outId: 'o' } } } }), JSON.stringify({ relations: { x: { a: { outId: 'o', columnId: 'c' }, b: { outId: 'p', columnId: 'd' }, pairs: [{ a: 'r1' }] } } })]) {
            put(n.relPath, bad);
            expect(r.readRelations(n.note).status).toBe('broken');
            const w = r.commitRelations(n.note, () => true);
            expect(w).toMatchObject({ ok: false, reason: 'broken' });
            expect(fs.readFileSync(n.relPath, 'utf8')).toBe(bad);
        }
    });

    test('DBR-AC-1 列の形: { id, type: dblink, name, width, relation, side, hidden? } だけでセルの値を持たない。状態（つながりのある・切れた・古い形）と値は正典で引く（自分自身は行きと帰りの 2 列）', () => {
        const data = {
            relations: {
                rel1: { a: { outId: 'orders', columnId: 'c_link' }, b: { outId: 'products', columnId: 'c_back' }, pairs: [{ a: 'r1', b: 'p2' }, { a: 'r1', b: 'p1a' }, { a: 'r2', b: 'p2' }] },
                rel2: { a: { outId: 'orders', columnId: 'c_self' }, b: { outId: 'orders', columnId: 'c_selfb' }, pairs: [{ a: 'r1', b: 'r3' }] },
            },
        };
        const col = (o: any) => ({ type: 'dblink', name: 'x', width: 200, ...o });
        expect(Core.columnState(col({ id: 'c_link', relation: 'rel1', side: 'a' }), 'orders', data)).toBe('connected');
        expect(Core.columnState(col({ id: 'c_back', relation: 'rel1', side: 'b' }), 'products', data)).toBe('connected');
        // 自分自身: 同じ .out の行きと帰りの 2 列
        expect(Core.columnState(col({ id: 'c_self', relation: 'rel2', side: 'a' }), 'orders', data)).toBe('connected');
        expect(Core.columnState(col({ id: 'c_selfb', relation: 'rel2', side: 'b' }), 'orders', data)).toBe('connected');
        // 写した .out（id が違う）・side が違う・つながりが無い → つながりの切れた列。target の列 = 古い形
        expect(Core.columnState(col({ id: 'c_link', relation: 'rel1', side: 'a' }), 'orders-copy', data)).toBe('disconnected');
        expect(Core.columnState(col({ id: 'c_link', relation: 'rel1', side: 'b' }), 'orders', data)).toBe('disconnected');
        expect(Core.columnState(col({ id: 'c_link', relation: 'gone', side: 'a' }), 'orders', data)).toBe('disconnected');
        expect(Core.columnState(col({ id: 'c_old', target: 'fractal://note/shop/products' }), 'orders', data)).toBe('legacy');
        expect(Core.columnState({ id: 't', type: 'text' }, 'orders', data)).toBe('none');
        // セルの値 = その列の側のノードの組の相手（組の順）。webview が受け取る [a, b] の形でも同じ
        expect(Core.valuesForSide(data.relations.rel1, 'a')).toEqual({ r1: ['p2', 'p1a'], r2: ['p2'] });
        expect(Core.valuesForSide(data.relations.rel1, 'b')).toEqual({ p2: ['r1', 'r2'], p1a: ['r1'] });
        expect(Core.valuesForSide({ pairs: [['r1', 'p2'], ['r2', 'p2']] }, 'b')).toEqual({ p2: ['r1', 'r2'] });
        expect(Core.pairFromCell('b', 'p2', 'r1')).toEqual({ a: 'r1', b: 'p2' });
        // undo の逆（後ろから add ⇄ remove — 列を逆にたどる）。レビューで替えた: 前は並びをそのままにしていたので、同じ組を外して足し直す
        // 1 回の操作（貼り付けで並びが変わる・残す組より前に足す）の undo が「足す（もうある）→ 外す」になり、前からあった組まで消えた
        expect(Core.invertOps([{ op: 'remove', rel: 'r', a: '1', b: '4' }, { op: 'remove', rel: 'r', a: '1', b: '2' }, { op: 'add', rel: 'r', a: '3', b: '5' }]))
            .toEqual([{ op: 'remove', rel: 'r', a: '3', b: '5' }, { op: 'add', rel: 'r', a: '1', b: '2' }, { op: 'add', rel: 'r', a: '1', b: '4' }]);
        // 付けて戻すと組も並びも元どおり（webview の dbRelSetCellIds が作る形 — 外す組は後ろの chip から・足す組は貼った順）
        const roundTrip = (cur: string[], ops: any[]) => {
            const d: any = { relations: { r: { a: { outId: 'o', columnId: 'c' }, b: { outId: 'p', columnId: 'd' }, pairs: cur.map((b) => ({ a: 'n', b })) } } };
            Core.applyOps(d, ops);
            const after = d.relations.r.pairs.map((p: any) => p.b);
            Core.applyOps(d, Core.invertOps(ops));
            return [after, d.relations.r.pairs.map((p: any) => p.b)];
        };
        const op = (o: 'add' | 'remove', b: string) => ({ op: o, rel: 'r', a: 'n', b });
        // [p2] に [p4, p2] を貼る（残す p2 より前に足す = p2 を外して足し直す）→ 戻すと [p2]
        expect(roundTrip(['p2'], [op('remove', 'p2'), op('add', 'p4'), op('add', 'p2')])).toEqual([['p4', 'p2'], ['p2']]);
        // [x, y] に [y, x] を貼る（並べ替え）→ 戻すと [x, y]
        expect(roundTrip(['x', 'y'], [op('remove', 'y'), op('remove', 'x'), op('add', 'y'), op('add', 'x')])).toEqual([['y', 'x'], ['x', 'y']]);
        // Delete（全部外す）・置き換え → 戻すと元の並び
        expect(roundTrip(['x', 'y'], [op('remove', 'y'), op('remove', 'x')])).toEqual([[], ['x', 'y']]);
        expect(roundTrip(['x', 'y'], [op('remove', 'y'), op('remove', 'x'), op('add', 'z')])).toEqual([['z'], ['x', 'y']]);
        // webview から来た付け外しは、頼んだ .out が片側のつながりだけ（allowOut）
        const d2 = JSON.parse(JSON.stringify(data));
        const res = Core.applyOps(d2, [{ op: 'add', rel: 'rel1', a: 'r3', b: 'p4' }], { allowOut: 'customers' });
        expect(res).toMatchObject({ changed: 0, rejected: [{ reason: 'not-a-side' }] });
    });
});

// ────────────────────────────────────────────
// DBR-AC-1: host（列を作る・消す — 正典 outline-relations-host）
// ────────────────────────────────────────────

test.describe('DBR-AC-1 host: A に列を作ると B に逆向きの列（D3）・自分自身は 2 列・同じ note の外は作らない（D2）・消すとつながりごと（D4）', () => {
    test('DBR-AC-1 createRelationReply: B の .out に逆向きの列（名前 = A の列の名前・最初から表示）を書いてからつながりを書く。消す（deleteRelationReply）と組も B の列も消える', () => {
        const n = makeNote();
        const H = RH();
        const res = H.createRelationReply(n.ctx(n.orders), { relId: 'relN', columnId: 'c_a', reverseColumnId: 'c_b', targetUrl: n.url('products'), name: '品目' });
        expect(res).toMatchObject({ ok: true, relId: 'relN', self: false, status: 'ok', outId: 'orders' });
        expect(readJson(n.products).columns).toEqual([OUTLINE_COL, { id: 'c_b', type: 'dblink', name: '品目', width: 200, relation: 'relN', side: 'b' }]);
        // A の .out は host が書かない（webview が画面の model に足して、その保存の道で書く）
        expect(readJson(n.orders).columns).toEqual([OUTLINE_COL]);
        expect(readJson(n.relPath).relations.relN).toEqual({ a: { outId: 'orders', columnId: 'c_a' }, b: { outId: 'products', columnId: 'c_b' }, pairs: [] });
        // 返事は webview が読む形（両側の In-App リンク・パス・列の名前）
        expect(res.relations.relN.b).toMatchObject({ outId: 'products', columnId: 'c_b', url: n.url('products'), path: n.products, name: '品目', exists: true });
        expect(tmpLeftovers(n.note)).toEqual([]);
        // 同じ id でもう一度 → 作らない
        expect(H.createRelationReply(n.ctx(n.orders), { relId: 'relN', columnId: 'c_x', reverseColumnId: 'c_y', targetUrl: n.url('products'), name: '品目' })).toMatchObject({ ok: false, error: 'exists' });
        // 組を足してから消す → つながりごと（組の全部・B の列）
        H.editRelationsReply(n.ctx(n.orders), [{ op: 'add', rel: 'relN', a: 'r1', b: 'p2' }]);
        const del = H.deleteRelationReply(n.ctx(n.orders), 'relN');
        expect(del).toMatchObject({ ok: true, relId: 'relN', removedColumnIds: ['c_a'] });
        expect(readJson(n.relPath).relations).toEqual({});
        expect(readJson(n.products).columns).toEqual([OUTLINE_COL]);
    });

    test('DBR-AC-1 自分自身とつなぐ: 書くのはつながりだけ（A に行きと帰りの 2 列 — webview が足す）。同じ note の外・読めない .out は作らない（D2）。壊れた中間のファイルなら何も書かない', () => {
        const n = makeNote();
        const H = RH();
        const self = H.createRelationReply(n.ctx(n.orders), { relId: 'relS', columnId: 'c_go', reverseColumnId: 'c_back', targetUrl: n.url('orders'), name: '関連' });
        expect(self).toMatchObject({ ok: true, self: true });
        expect(readJson(n.relPath).relations.relS).toEqual({ a: { outId: 'orders', columnId: 'c_go' }, b: { outId: 'orders', columnId: 'c_back' }, pairs: [] });
        expect(readJson(n.orders).columns).toEqual([OUTLINE_COL]);
        // ほかの note の .out（登録した note でも）→ target-not-in-note。何も書かない
        const other = makeNote('shop2');
        const before = fs.readFileSync(n.relPath, 'utf8');
        expect(H.createRelationReply(n.ctx(n.orders, [n.note, other.note]), { relId: 'relO', columnId: 'c1', reverseColumnId: 'c2', targetUrl: other.url('products'), name: 'x' }))
            .toMatchObject({ ok: false, error: 'target-not-in-note' });
        expect(readJson(other.products).columns).toEqual([OUTLINE_COL]);
        // 無い .out・壊れた .out・知らない note
        put(path.join(n.note, 'broken.out'), '{ "nodes": {');
        expect(H.createRelationReply(n.ctx(n.orders), { relId: 'relB', columnId: 'c1', reverseColumnId: 'c2', targetUrl: n.url('broken'), name: 'x' })).toMatchObject({ ok: false, error: 'target-unreadable' });
        expect(H.createRelationReply(n.ctx(n.orders), { relId: 'relB', columnId: 'c1', reverseColumnId: 'c2', targetUrl: n.url('nothing'), name: 'x' })).toMatchObject({ ok: false, error: 'target-not-found' });
        expect(fs.readFileSync(n.relPath, 'utf8')).toBe(before);
        // note の外の .out（頼んだ .out が note の直下でない）は使えない
        const loose = path.join(n.root, 'loose.out');
        put(loose, JSON.stringify(outData('外', [])));
        expect(H.createRelationReply({ noteFolder: n.note, selfPath: loose, folders: [n.note] }, { relId: 'r', columnId: 'c1', reverseColumnId: 'c2', targetUrl: n.url('products'), name: 'x' }))
            .toMatchObject({ ok: false, status: 'unavailable', error: 'not-in-note' });
        // 中間のファイルが壊れている → B にも列を書かない
        put(n.relPath, '{ broken');
        expect(H.createRelationReply(n.ctx(n.orders), { relId: 'relZ', columnId: 'c1', reverseColumnId: 'c2', targetUrl: n.url('products'), name: 'x' })).toMatchObject({ ok: false, status: 'broken', error: 'broken' });
        expect(readJson(n.products).columns).toEqual([OUTLINE_COL]);
        expect(fs.readFileSync(n.relPath, 'utf8')).toBe('{ broken');
    });

    test('DBR-AC-1 B を VS Code 単体のエディタで開いている（保存していない編集があるかもしれない）: B の .out は書かず、そのエディタの webview に列を渡す（outlinerDbRelationColumns）。消すときも', () => {
        const n = makeNote();
        const H = RH();
        const posted: Msg[] = [];
        const peer = H.registerOutPeer({ getOutPath: () => n.products, post: (m: Msg) => { posted.push(m); } });
        try {
            const res = H.createRelationReply(n.ctx(n.orders), { relId: 'relP', columnId: 'c_a', reverseColumnId: 'c_b', targetUrl: n.url('products'), name: '品目' }, H.deliverColumnChange);
            expect(res.ok).toBe(true);
            expect(readJson(n.products).columns).toEqual([OUTLINE_COL]);
            expect(posted).toEqual([{ type: 'outlinerDbRelationColumns', outPath: n.products, add: [{ id: 'c_b', type: 'dblink', name: '品目', width: 200, relation: 'relP', side: 'b' }], remove: [] }]);
            H.deleteRelationReply(n.ctx(n.orders), 'relP', H.deliverColumnChange);
            // 消す列はつながりと side 付き（そのつながりの DB リンク列だけを消す — 同じ id のほかの列は残す。レビューで替えた: 前は id だけ）
            expect(posted[1]).toEqual({ type: 'outlinerDbRelationColumns', outPath: n.products, add: [], remove: [{ id: 'c_b', relation: 'relP', side: 'b' }] });
        } finally { peer.dispose(); }
        // 閉じた（登録を外した）あとは .out を書く
        H.createRelationReply(n.ctx(n.orders), { relId: 'relQ', columnId: 'c_a', reverseColumnId: 'c_b', targetUrl: n.url('products'), name: '品目' }, H.deliverColumnChange);
        expect(readJson(n.products).columns.map((c: any) => c.id)).toEqual(['col_outliner', 'c_b']);
    });
});

// ────────────────────────────────────────────
// 画面（VS Code 単体の .out と同じ webview — standalone-outliner.html）+ 本物の host の正典
// ────────────────────────────────────────────

interface StandaloneEnv {
    selfPath: string;
    ctx: { noteFolder: string | null; selfPath: string; folders: string[] };
    synced: string[];
    sent: Msg[];
    pump(): Promise<Msg[]>;
    flush(): Promise<any>;
}

/** outPath の .out を webview で開き、webview の頼みを本物の host の正典に渡して返事を返す（OutlinerProvider と同じ関数・同じ文脈） */
async function openStandalone(page: Page, outPath: string, folders: string[], data?: any): Promise<StandaloneEnv> {
    await page.goto('/standalone-outliner.html');
    await page.waitForFunction(() => (window as any).__testApi?.ready);
    const noteFolder = DBL().noteFolderOfOut(folders, outPath);
    const ctx = { noteFolder, selfPath: outPath, folders };
    const synced: string[] = [];
    const sent: Msg[] = [];
    await page.evaluate(({ d, key }) => {
        (window as any).__testApi.messages.length = 0;
        (window as any).__testApi.initOutliner(d, key);
    }, { d: data || readJson(outPath), key: outPath });
    async function pump(): Promise<Msg[]> {
        const handled: Msg[] = [];
        for (let round = 0; round < 12; round++) {
            await page.waitForTimeout(25);
            const msgs: Msg[] = await page.evaluate(() => (window as any).__testApi.messages.splice(0));
            if (msgs.length === 0) { break; }
            const replies: Msg[] = [];
            for (const m of msgs) {
                handled.push(m);
                sent.push(m);
                if (RH().isRelationMessage(m.type)) {
                    replies.push(RH().handleRelationsMessage(m, ctx, RH().deliverColumnChange));
                } else if (m.type === 'outlinerDbLinkResolve') {
                    replies.push({ type: 'outlinerDbLinkResolved', requestId: m.requestId, results: DBL().resolveDbLinkTargets(folders, m.urls, { known: m.known, selfPath: outPath }) });
                } else if (m.type === 'outlinerDbLinkCandidates') {
                    replies.push({ type: 'outlinerDbLinkCandidatesResult', requestId: m.requestId, candidates: noteFolder ? DBL().listDbLinkCandidates(noteFolder, folders, { selfPath: outPath }) : [], inNote: !!noteFolder });
                } else if (m.type === 'syncData') {
                    synced.push(m.content);   // VS Code 単体: document に当てて保存する（ここでは .out に書く）
                    fs.writeFileSync(outPath, m.content);
                }
            }
            for (const r of replies) { await page.evaluate((x) => (window as any).__hostMessageHandler(x), r); }
        }
        return handled;
    }
    async function flush(): Promise<any> {
        await page.evaluate(() => (window as any).Outliner.flushSync());
        await pump();
        return readJson(outPath);
    }
    await pump();
    return { selfPath: outPath, ctx, synced, sent, pump, flush };
}

const sCell = (rowId: string, colId: string) => `.outliner-tree > .outliner-cell-dblink[data-node-id="${rowId}"][data-col-id="${colId}"]`;
const sChips = (page: Page, rowId: string, colId: string) =>
    page.$$eval(`${sCell(rowId, colId)} .outliner-dblink-chip`, (els) => els.map((e) => (e.querySelector('.outliner-dblink-chip-label') || e).textContent || ''));
const sColumns = (page: Page) => page.evaluate(() => JSON.parse(JSON.stringify((window as any).Outliner.getModel().columns)));

async function addDbLinkColumnStandalone(page: Page, env: StandaloneEnv, targetLabel: string, name: string) {
    await page.click('.outliner-col-header[data-col-id="col_outliner"] .outliner-col-menu-btn');
    await page.locator('.outliner-col-ctx-menu .outliner-col-ctx-item', { hasText: 'Insert column to the right' }).click();
    const dlg = page.locator('.outliner-add-col-dialog');
    await dlg.locator('.outliner-add-col-type').selectOption('dblink');
    await env.pump();
    await dlg.locator('.outliner-add-col-dblink-item', { hasText: targetLabel }).first().click();
    await dlg.locator('.outliner-add-col-name').fill(name);
    await dlg.locator('.outliner-add-col-submit').click();
    await env.pump();
    await expect(dlg).toHaveCount(0);
}

test.describe('DBR-AC-1 画面: 列を作る（相手に逆向きの列・自分自身は 2 列）・セルの値は .out に持たない', () => {
    test('DBR-AC-1 「列を追加」の DB リンク: A に { relation, side: a } の列・B に逆向きの列（表示）。セルで選んだ組は outline.relations だけに書き、.out の列とセルには持たない。自分自身なら行きと帰りの 2 列', async ({ page }) => {
        const n = makeNote();
        const env = await openStandalone(page, n.orders, [n.note]);
        await addDbLinkColumnStandalone(page, env, '商品', '品目');
        let cols = await sColumns(page);
        expect(cols.map((c: any) => [c.type, c.name, c.side])).toEqual([['outliner', 'Outline', undefined], ['dblink', '品目', 'a']]);
        expect(Object.keys(cols[1]).sort()).toEqual(['id', 'name', 'relation', 'side', 'type', 'width']);
        const back = readJson(n.products).columns.find((c: any) => c.type === 'dblink');
        expect(back).toEqual({ id: back.id, type: 'dblink', name: '品目', width: 200, relation: cols[1].relation, side: 'b' });
        // セルで選ぶ → 組だけを書く（A の .out・B の .out は変えない）
        const prodBefore = fs.readFileSync(n.products, 'utf8');
        await page.dblclick(sCell('r1', cols[1].id));
        await page.keyboard.type('みかん');
        await env.pump();
        await page.locator('.outliner-dblink-dropdown .outliner-dblink-item', { hasText: 'みかん' }).click();
        await page.keyboard.press('Escape');
        await env.pump();
        expect(await sChips(page, 'r1', cols[1].id)).toEqual(['みかん']);
        expect(readJson(n.relPath).relations[cols[1].relation].pairs).toEqual([{ a: 'r1', b: 'p2' }]);
        expect(fs.readFileSync(n.products, 'utf8')).toBe(prodBefore);
        const disk = await env.flush();
        expect(disk.columns[1]).toEqual(cols[1]);
        expect(disk.nodes.r1.columnValues?.[cols[1].id]).toBeUndefined();
        // 自分自身 → 同じ .out に行きと帰りの 2 列（どちらも表示）
        await addDbLinkColumnStandalone(page, env, '注文', '関連');
        cols = await sColumns(page);
        const self = cols.filter((c: any) => c.name === '関連');
        expect(self.map((c: any) => c.side)).toEqual(['a', 'b']);
        expect(self[0].relation).toBe(self[1].relation);
        expect(self.some((c: any) => c.hidden)).toBe(false);
        expect(readJson(n.relPath).relations[self[0].relation]).toEqual({ a: { outId: 'orders', columnId: self[0].id }, b: { outId: 'orders', columnId: self[1].id }, pairs: [] });
        await expect(page.locator(`.outliner-col-header[data-col-id="${self[1].id}"]`)).toHaveCount(1);
    });

    test('DBR-AC-1 D7: rc.14〜17 の一方向の列（target とセルの id）は開いたときに移る（組は中間のファイルへ・相手側の逆向きの列は隠して足す・.out のセルの id は外す）。2 つ目の画面が古い中身のまま開いても 1 つ。同じ note に無い相手の列は古い形のまま（読むだけ）', async ({ page }) => {
        const n = makeNote();
        const other = makeNote('elsewhere');
        const data = readJson(n.orders);
        data.columns = [
            OUTLINE_COL,
            { id: 'c_prod', type: 'dblink', name: '品目', width: 220, target: n.url('products') },
            { id: 'c_self', type: 'dblink', name: '関連', width: 160, target: n.url('orders') },
            { id: 'c_other', type: 'dblink', name: '別の note', width: 160, target: other.url('products') },
        ];
        data.nodes.r1.columnValues = { c_prod: ['p2', 'p1a'], c_self: ['r3'], c_other: ['p4'] };
        data.nodes.r2.columnValues = { c_prod: ['p4', 'gone'] };
        put(n.orders, JSON.stringify(data, null, 2));
        const legacyText = fs.readFileSync(n.orders, 'utf8');
        const env = await openStandalone(page, n.orders, [n.note, other.note]);
        const relProd = Core.legacyRelationIdOf('orders', 'c_prod');
        const relSelf = Core.legacyRelationIdOf('orders', 'c_self');
        const revProd = Core.legacyReverseColumnIdOf('orders', 'c_prod');
        const revSelf = Core.legacyReverseColumnIdOf('orders', 'c_self');
        // 組は中間のファイルへ（見つからない id の組も — 出さないだけ）
        const rels = readJson(n.relPath).relations;
        expect(rels[relProd]).toEqual({ a: { outId: 'orders', columnId: 'c_prod' }, b: { outId: 'products', columnId: revProd }, pairs: [{ a: 'r1', b: 'p2' }, { a: 'r1', b: 'p1a' }, { a: 'r2', b: 'p4' }, { a: 'r2', b: 'gone' }] });
        expect(rels[relSelf]).toEqual({ a: { outId: 'orders', columnId: 'c_self' }, b: { outId: 'orders', columnId: revSelf }, pairs: [{ a: 'r1', b: 'r3' }] });
        expect(Object.keys(rels)).toHaveLength(2);
        // 相手側の逆向きの列は隠して足す（D7）
        expect(readJson(n.products).columns).toEqual([OUTLINE_COL, { id: revProd, type: 'dblink', name: '品目', width: 200, relation: relProd, side: 'b', hidden: true }]);
        // この .out: 列は同じ id で side a・セルの id は外す。自分自身の相手の逆向きの列はすぐ後ろに隠して
        const cols = await sColumns(page);
        expect(cols.map((c: any) => [c.id, c.relation || null, c.side || null, !!c.hidden, c.target || null])).toEqual([
            ['col_outliner', null, null, false, null],
            ['c_prod', relProd, 'a', false, null],
            ['c_self', relSelf, 'a', false, null],
            [revSelf, relSelf, 'b', true, null],
            ['c_other', null, null, false, other.url('products')],
        ]);
        const model = await page.evaluate(() => JSON.parse(JSON.stringify((window as any).Outliner.getModel().nodes)));
        expect(model.r1.columnValues).toEqual({ c_other: ['p4'] });
        expect(model.r2.columnValues).toEqual({});
        // 表示: 移した列は組から（見つからない組は出さない）。隠した列は描かない。移せない列は古い形のまま読むだけ（印と説明）
        await expect.poll(() => sChips(page, 'r1', 'c_prod')).toEqual(['みかん', '赤いりんご']);
        expect(await sChips(page, 'r2', 'c_prod')).toEqual(['ぶどう']);
        expect(await sChips(page, 'r1', 'c_self')).toEqual(['A-003']);
        await expect(page.locator(`.outliner-col-header[data-col-id="${revSelf}"]`)).toHaveCount(0);
        await expect(page.locator('.outliner-col-header[data-col-id="c_other"]')).toHaveClass(/is-dblink-legacy/);
        await expect(page.locator('.outliner-col-header[data-col-id="c_other"] .outliner-col-header-label')).toHaveAttribute('title', /Older DB link column|前の形/);
        // 保存（webview の保存の道）で .out も新しい形に
        const disk = await env.flush();
        expect(disk.columns.find((c: any) => c.id === 'c_prod')).toEqual({ id: 'c_prod', type: 'dblink', name: '品目', width: 220, relation: relProd, side: 'a' });
        expect(disk.nodes.r1.columnValues).toEqual({ c_other: ['p4'] });
        // 2 つ目の画面が古い中身のまま開く（同時に移す）→ 同じ id のつながり・列なので 1 つのまま（組も重ならない）
        const relsBefore = fs.readFileSync(n.relPath, 'utf8');
        await openStandalone(page, n.orders, [n.note, other.note], JSON.parse(legacyText));
        expect(fs.readFileSync(n.relPath, 'utf8')).toBe(relsBefore);
        expect(readJson(n.products).columns.filter((c: any) => c.type === 'dblink')).toHaveLength(1);
    });
});

// ────────────────────────────────────────────
// vscode の stub の上の provider（outliner-db-link-host.spec.ts の makeHost と同じ組み方 + Clean Unused Files の QuickPick）
// ────────────────────────────────────────────

interface FakePanel { panel: any; posted: Msg[]; send(m: Msg): Promise<void>; dispose(): void }
function makeFakePanel(): FakePanel {
    const posted: Msg[] = [];
    const disposers: Array<() => void> = [];
    let onMessage: ((m: Msg) => unknown) | null = null;
    const D = { dispose: () => undefined };
    const webview = {
        html: '', options: {} as Record<string, unknown>, cspSource: 'vscode-resource:',
        asWebviewUri: (u: { fsPath: string }) => ({ fsPath: u.fsPath, toString: () => 'vscode-resource://' + u.fsPath }),
        postMessage: (m: Msg) => { posted.push(JSON.parse(JSON.stringify(m))); return Promise.resolve(true); },
        onDidReceiveMessage: (cb: (m: Msg) => unknown) => { onMessage = cb; return D; },
    };
    const panel = {
        webview, active: true, visible: true, viewColumn: 1, title: '',
        onDidDispose: (cb: () => void) => { disposers.push(cb); return D; },
        onDidChangeViewState: () => D, reveal: () => undefined,
        dispose: () => { while (disposers.length > 0) { try { disposers.shift()!(); } catch { /* 後片付けは続ける */ } } },
    };
    return {
        panel, posted,
        send: async (m: Msg) => { if (!onMessage) { throw new Error('webview の message handler が無い'); } await onMessage(m); },
        dispose: () => panel.dispose(),
    };
}
function purgeSrc(): void {
    for (const k of Object.keys(require.cache)) { if (k.startsWith(SRC_PREFIX)) { delete require.cache[k]; } }
}
interface WatcherRec { base: string; pattern: string; change: Array<(u: any) => void>; create: Array<(u: any) => void>; del: Array<(u: any) => void> }

function makeHost() {
    const D = { dispose: () => undefined };
    const uri = (p: string) => ({ fsPath: p, path: p, scheme: 'file', toString: () => url.pathToFileURL(p).href });
    const h: any = { messages: [] as string[], commands: [] as any[], quickPicks: [] as any[], pickAll: true, beforeAccept: null as null | (() => void), nextPanel: null as FakePanel | null, cleanups: [] as Array<() => void>, watchers: [] as WatcherRec[] };
    const watcher = (pat: any) => {
        const rec: WatcherRec = { base: pat && pat.base ? String(pat.base.fsPath || pat.base) : '', pattern: pat && pat.pattern ? String(pat.pattern) : String(pat), change: [], create: [], del: [] };
        h.watchers.push(rec);
        return {
            onDidChange: (cb: (u: any) => void) => { rec.change.push(cb); return D; },
            onDidCreate: (cb: (u: any) => void) => { rec.create.push(cb); return D; },
            onDidDelete: (cb: (u: any) => void) => { rec.del.push(cb); return D; },
            dispose: () => undefined,
        };
    };
    h.vscode = {
        Uri: {
            file: uri,
            joinPath: (b: { fsPath: string }, ...parts: string[]) => uri(path.join(b.fsPath, ...parts)),
            parse: (s: string) => uri(/^file:/i.test(s) ? url.fileURLToPath(s) : s),
        },
        workspace: {
            getConfiguration: () => ({ get: (_k: string, d?: unknown) => d, update: async () => undefined, has: () => false, inspect: () => undefined }),
            onDidChangeTextDocument: () => D, onDidChangeConfiguration: () => D, onDidSaveTextDocument: () => D,
            onDidOpenTextDocument: () => D, onDidCloseTextDocument: () => D,
            createFileSystemWatcher: watcher, getWorkspaceFolder: () => undefined, workspaceFolders: undefined, textDocuments: [],
            openTextDocument: async (u: { fsPath: string }) => ({ uri: u, fileName: u.fsPath, isClosed: false, isDirty: false, lineCount: 1, getText: () => fs.readFileSync(u.fsPath, 'utf8'), save: async () => true }),
            applyEdit: async () => true,
            fs: {
                readFile: async (u: { fsPath: string }) => fs.readFileSync(u.fsPath),
                writeFile: async (u: { fsPath: string }, b: Uint8Array) => { fs.writeFileSync(u.fsPath, b); },
                delete: async (u: { fsPath: string }) => { fs.rmSync(u.fsPath, { force: true }); },
                stat: async (u: { fsPath: string }) => { const st = fs.statSync(u.fsPath); return { size: st.size, type: st.isDirectory() ? 2 : 1, mtime: st.mtimeMs, ctime: st.ctimeMs }; },
            },
        },
        window: {
            showWarningMessage: (m: unknown) => { h.messages.push(String(m)); return Promise.resolve(undefined); },
            showErrorMessage: (m: unknown) => { h.messages.push(String(m)); return Promise.resolve(undefined); },
            showInformationMessage: (m: unknown) => { h.messages.push(String(m)); return Promise.resolve(undefined); },
            showOpenDialog: async () => undefined, showQuickPick: async () => undefined, showInputBox: async () => undefined,
            createWebviewPanel: () => { if (!h.nextPanel) { throw new Error('nextPanel が無い'); } return h.nextPanel.panel; },
            withProgress: async (_o: unknown, task: (p: unknown, t: unknown) => unknown) => task({ report: () => undefined }, { isCancellationRequested: false, onCancellationRequested: () => D }),
            // Clean Unused Files の一覧: 出た項目を覚え、選んだ状態のまま（pickAll = 全部）「OK」を押す
            createQuickPick: () => {
                const accept: Array<() => void> = [];
                const hide: Array<() => void> = [];
                const qp: any = {
                    items: [], selectedItems: [], buttons: [],
                    onDidTriggerButton: () => D, onDidChangeSelection: () => D,
                    onDidAccept: (f: () => void) => { accept.push(f); return D; },
                    onDidHide: (f: () => void) => { hide.push(f); return D; },
                    show: () => {
                        h.quickPicks.push(JSON.parse(JSON.stringify(qp.items)));
                        setTimeout(() => {
                            if (h.beforeAccept) { h.beforeAccept(); }
                            if (h.pickAll) { qp.selectedItems = qp.items.filter((i: any) => i.candidate || i.danglingRelId); }
                            for (const f of accept) { f(); }
                        }, 0);
                    },
                    hide: () => { setTimeout(() => { for (const f of hide) { f(); } }, 0); },
                    dispose: () => undefined,
                };
                return qp;
            },
            createOutputChannel: () => ({ appendLine: () => undefined, show: () => undefined, dispose: () => undefined }),
            registerCustomEditorProvider: () => D, activeTextEditor: undefined, tabGroups: { all: [] },
        },
        commands: { executeCommand: async (...a: unknown[]) => { h.commands.push(a); return undefined; }, registerCommand: () => D },
        env: { appName: 'Visual Studio Code', language: 'en', remoteName: undefined, clipboard: { writeText: async () => undefined, readText: async () => '' }, openExternal: async () => true },
        RelativePattern: class { base: unknown; pattern: string; constructor(b: unknown, p: string) { this.base = b; this.pattern = p; } },
        Range: class { constructor(..._a: unknown[]) { /* stub */ } },
        Position: class { constructor(..._a: unknown[]) { /* stub */ } },
        WorkspaceEdit: class { replace(): void { /* stub */ } insert(): void { /* stub */ } },
        EndOfLine: { LF: 1, CRLF: 2 },
        ViewColumn: { Active: -1, Beside: -2, One: 1, Two: 2 },
        EventEmitter: class { event = () => D; fire(): void { /* stub */ } dispose(): void { /* stub */ } },
        ProgressLocation: { Notification: 15 },
        ConfigurationTarget: { Global: 1, Workspace: 2 },
        Disposable: class { static from() { return D; } dispose(): void { /* stub */ } },
        ThemeIcon: class { id: string; constructor(id: string) { this.id = id; } }, ThemeColor: class { /* stub */ }, TreeItem: class { /* stub */ },
        TreeItemCollapsibleState: { None: 0, Collapsed: 1, Expanded: 2 },
        QuickPickItemKind: { Separator: -1, Default: 0 },
        extensions: { getExtension: () => undefined },
    };
    h.context = {
        extensionUri: uri(ROOT), extensionPath: ROOT, globalStorageUri: uri(tmp('dbrh-storage-')),
        globalState: { get: (_k: string, d?: unknown) => d, update: async () => undefined, keys: () => [] },
        workspaceState: { get: (_k: string, d?: unknown) => d, update: async () => undefined },
        subscriptions: [],
    };
    const stubs: Record<string, unknown> = {
        './outlinerWebviewContent': { getOutlinerWebviewContent: () => '<html></html>', getBrokenOutlinerHtml: () => '<html></html>', classifyOutlinerContent: () => ({ kind: 'ok' }) },
        './webviewContent': { getWebviewContent: () => '<html></html>', getNonce: () => 'nonce' },
        './notesWebviewContent': { getNotesWebviewContent: () => '<html></html>' },
    };
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const Module = require('module');
    const origLoad = Module._load;
    purgeSrc();
    Module._load = function (request: string, ...rest: unknown[]) {
        if (request === 'vscode') { return h.vscode; }
        if (Object.prototype.hasOwnProperty.call(stubs, request)) { return stubs[request]; }
        return origLoad.call(this, request, ...rest);
    };
    h.load = (rel: string) => {
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        const m = require(rel);
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        require('../../src/i18n/messages').initLocale('en', 'en');
        return m;
    };
    h.dispose = () => {
        for (const f of h.cleanups.splice(0)) { try { f(); } catch { /* 後片付けは続ける */ } }
        Module._load = origLoad;
        purgeSrc();
    };
    return h;
}
function makeDoc(h: any, p: string) {
    return {
        uri: h.vscode.Uri.file(p), fileName: p, isClosed: false, isDirty: false, eol: 1, version: 1,
        getText: () => { try { return fs.readFileSync(p, 'utf8'); } catch { return ''; } },
        lineCount: 1, positionAt: () => ({ line: 0, character: 0 }), save: async () => true,
    };
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const watchersOf = (h: any, dir: string, pattern: string): WatcherRec[] =>
    (h.watchers as WatcherRec[]).filter((w) => w.pattern === pattern && path.resolve(w.base) === path.resolve(dir));

test.describe('DBR-AC-1 写す（D6）・配線（Notes・VS Code 単体が同じ正典で答え、つながりの変化を知らせる）', () => {
    test('DBR-AC-1 D6: .out の Duplicate（ツリー・MCP の正典 duplicateTreeItemEntity）・別の note への移動（moveFileItemToOtherNote）では、写した先の DB リンク列はつながりの切れた列（組は写さない）。元はそのまま', async () => {
        const h = makeHost();
        try {
            const ops = h.load('../../src/shared/notes-ops-core');
            const { NotesFileManager } = h.load('../../src/shared/notes-file-manager');
            const Rl = h.load('../../src/shared/outline-relations');
            const n = linkedNote([['r1', 'p2']]);
            // 古い形の列も混ぜる（写した先で開いても組ができない — D6 / D7）
            const data = readJson(n.orders);
            data.columns.push({ id: 'c_old', type: 'dblink', name: '古い', width: 160, target: n.url('products') }, { id: 'c_txt', type: 'text', name: 'メモ', width: 120 });
            data.nodes.r1.columnValues = { c_old: ['p4'], c_txt: 'メモの文字' };
            put(n.orders, JSON.stringify(data, null, 2));
            const relBefore = fs.readFileSync(n.relPath, 'utf8');
            const fm = new NotesFileManager(n.note);
            fm.loadStructure();
            const dupId: string = ops.duplicateTreeItemEntity(fm, 'orders');
            const dup = readJson(path.join(n.note, `${dupId}.out`));
            expect(dup.columns).toEqual([OUTLINE_COL, { id: 'c_link', type: 'dblink', name: '品目', width: 200 }, { id: 'c_old', type: 'dblink', name: '古い', width: 160 }, { id: 'c_txt', type: 'text', name: 'メモ', width: 120 }]);
            expect(dup.nodes.r1.columnValues).toEqual({ c_txt: 'メモの文字' });
            expect(Core.columnState(dup.columns[1], dupId, readJson(n.relPath))).toBe('disconnected');
            expect(fs.readFileSync(n.relPath, 'utf8')).toBe(relBefore);   // 組は写さない
            expect(readJson(n.orders).columns[1]).toEqual({ id: 'c_link', type: 'dblink', name: '品目', width: 200, relation: 'rel1', side: 'a' });
            // 別の note へ移す → 移した先でもつながりの切れた列（つながりは note ごと — D2）
            const dst = path.join(n.root, 'shop2');
            ledger(dst, []);
            const movedId: string = await fm.moveFileItemToOtherNote(dupId, dst);
            expect(movedId).toBeTruthy();
            const moved = readJson(path.join(dst, `${movedId}.out`));
            expect(moved.columns.filter((c: any) => c.type === 'dblink').map((c: any) => Object.keys(c).sort())).toEqual([['id', 'name', 'type', 'width'], ['id', 'name', 'type', 'width']]);
            expect(Rl.readRelations(dst).status).toBe('absent');
            // 元の注文（rel1 を持つ）を移す: 移した先の新しい形の列は切れ、元の note のつながりはそのまま（相手の .out が無くなった組は見つからない組 —
            // 残った商品の列は「相手が無い」列）。古い形の列（rc.14〜17 — 開いていないのでセルがそのつながりの唯一の写し）は target もセルも残す
            // （レビューで替えた: 前は移動でも外していた — 元はゴミ箱へ行くので DB リンクが黙って消えた）
            const movedOrders: string = await fm.moveFileItemToOtherNote('orders', dst);
            const mo = readJson(path.join(dst, `${movedOrders}.out`));
            expect(mo.columns[1]).toEqual({ id: 'c_link', type: 'dblink', name: '品目', width: 200 });
            expect(mo.columns[2]).toEqual({ id: 'c_old', type: 'dblink', name: '古い', width: 160, target: n.url('products') });
            expect(mo.nodes.r1.columnValues).toEqual({ c_old: ['p4'], c_txt: 'メモの文字' });
            expect(fs.readFileSync(n.relPath, 'utf8')).toBe(relBefore);
        } finally { h.dispose(); }
    });

    test('DBR-AC-1 配線 Notes（handleNotesMessage）: つながりの頼みを正典で答え（webview の言う path は note の直下の .out か確かめる）、壊れた中間のファイルは書かずに知らせる。notesEditorProvider は outline.relations の watcher・このプロセスの書き込みで outlinerDbRelationsChanged を送り、.out の変化で見つからない組の印を確かめる', async () => {
        const h = makeHost();
        try {
            const { NotesFileManager } = h.load('../../src/shared/notes-file-manager');
            const mh = h.load('../../src/shared/notes-message-handler');
            const H = h.load('../../src/shared/outline-relations-host');
            const n = linkedNote([['r1', 'p2']]);
            const fm = new NotesFileManager(n.note);
            fm.loadStructure();
            fm.openFile(n.orders);
            const sent: Msg[] = [];
            const errors: string[] = [];
            const sender = { postMessage: (m: unknown) => { sent.push(JSON.parse(JSON.stringify(m))); } };
            const platform = { getAllNoteFolders: () => [n.note], showErrorMessage: (t: string) => { errors.push(t); } };
            await mh.handleNotesMessage({ type: 'outlinerDbRelations', requestId: 'q1', selfPath: n.orders, known: null }, fm, sender, platform);
            expect(sent[0]).toMatchObject({ type: 'outlinerDbRelationsResult', requestId: 'q1', selfPath: n.orders, status: 'ok', outId: 'orders' });
            expect(sent[0].relations.rel1.pairs).toEqual([['r1', 'p2']]);
            expect(sent[0]).toEqual({ type: 'outlinerDbRelationsResult', requestId: 'q1', selfPath: n.orders, ...H.relationsReply(n.ctx(n.orders)) });
            // 覚えた stamp と同じ → 組を送らない
            await mh.handleNotesMessage({ type: 'outlinerDbRelations', requestId: 'q2', selfPath: n.orders, known: sent[0].stamp }, fm, sender, platform);
            expect(sent[1]).toEqual({ type: 'outlinerDbRelationsResult', requestId: 'q2', selfPath: n.orders, status: 'ok', stamp: sent[0].stamp, outId: 'orders', unchanged: true });
            // 付け外し → outline.relations だけ
            await mh.handleNotesMessage({ type: 'outlinerDbRelationEdit', requestId: 'e1', selfPath: n.orders, ops: [{ op: 'add', rel: 'rel1', a: 'r2', b: 'p4' }] }, fm, sender, platform);
            expect(sent[2]).toMatchObject({ type: 'outlinerDbRelationEditResult', requestId: 'e1', ok: true });
            expect(readJson(n.relPath).relations.rel1.pairs).toEqual([{ a: 'r1', b: 'p2' }, { a: 'r2', b: 'p4' }]);
            // note の外の .out を言われても使わない（unavailable）
            await mh.handleNotesMessage({ type: 'outlinerDbRelations', requestId: 'q3', selfPath: path.join(n.root, 'x.out') }, fm, sender, platform);
            expect(sent[3]).toMatchObject({ requestId: 'q3', status: 'unavailable' });
            // 壊れた中間のファイル → 書かずに知らせる
            put(n.relPath, '{ broken');
            await mh.handleNotesMessage({ type: 'outlinerDbRelationEdit', requestId: 'e2', selfPath: n.orders, ops: [{ op: 'add', rel: 'rel1', a: 'r3', b: 'p1' }] }, fm, sender, platform);
            expect(sent[4]).toMatchObject({ type: 'outlinerDbRelationEditResult', requestId: 'e2', ok: false, status: 'broken', error: 'broken' });
            expect(fs.readFileSync(n.relPath, 'utf8')).toBe('{ broken');
            // レビューで文を替えた: 取り除くとこの note の DB リンクが全部消える（S3 の同期でほかの機械でも）ことと、直す・写しから戻す道を示す
            expect(errors).toEqual(['The DB link file (outline.relations) cannot be read, so the DB link was not saved. Fix the file, or restore it from a backup or an S3 conflict copy. Removing it deletes every DB link in this note (with S3 sync, on your other machines too).']);
            put(n.relPath, JSON.stringify({ version: 1, relations: { rel1: { a: { outId: 'orders', columnId: 'c_link' }, b: { outId: 'products', columnId: 'c_back' }, pairs: [{ a: 'r1', b: 'p2' }] } } }));

            // provider: outline.relations の watcher（変わった・できた・消えた）・このプロセスの書き込み（onRelationsChanged）→ outlinerDbRelationsChanged
            const { NotesEditorProvider } = h.load('../../src/notesEditorProvider');
            h.load('../../src/shared/flat-migrate');
            const fp = makeFakePanel();
            h.nextPanel = fp;
            await new NotesEditorProvider(h.context).openNotesFolder(n.note);
            h.cleanups.push(() => fp.dispose());
            const rw = watchersOf(h, n.note, 'outline.relations');
            expect(rw).toHaveLength(1);
            fp.posted.length = 0;
            rw[0].change.forEach((cb) => cb(h.vscode.Uri.file(n.relPath)));
            rw[0].create.forEach((cb) => cb(h.vscode.Uri.file(n.relPath)));
            await sleep(250);
            expect(fp.posted.filter((m) => m.type === 'outlinerDbRelationsChanged')).toEqual([{ type: 'outlinerDbRelationsChanged' }]);   // まとめて 1 回
            fp.posted.length = 0;
            H.emitRelationsChanged(n.note);
            H.emitRelationsChanged(path.join(n.root, 'other-note'));   // ほかの note は送らない
            await sleep(250);
            expect(fp.posted.filter((m) => m.type === 'outlinerDbRelationsChanged')).toHaveLength(1);
            // .out が変わった → 少し待って見つからない組の印（p2 を消すと r1 → p2 に missingSince）
            const prod = readJson(n.products);
            delete prod.nodes.p2;
            prod.rootIds = prod.rootIds.filter((x: string) => x !== 'p2');
            put(n.products, JSON.stringify(prod, null, 2));
            fp.posted.length = 0;
            watchersOf(h, n.note, '*.out')[0].change.forEach((cb) => cb(h.vscode.Uri.file(n.products)));
            await expect.poll(() => readJson(n.relPath).relations.rel1.pairs[0].missingSince, { timeout: 5000 }).toMatch(/^\d{4}-/);
            await expect.poll(() => fp.posted.filter((m) => m.type === 'outlinerDbRelationsChanged').length, { timeout: 3000 }).toBeGreaterThan(0);
        } finally { h.dispose(); }
    });

    test('DBR-AC-1 配線 VS Code 単体の .out（OutlinerProvider）: 頼んだ .out は document（webview の言う path は使わない）・note の外は「使えない」。ほかの画面の列の追加はこのエディタへ渡し（.out を書かない）、outline.relations の watcher・このプロセスの書き込みで知らせる。chip の Cmd+クリックは .out を新しいタブで開き、開いたらその行へ', async () => {
        const h = makeHost();
        try {
            const { OutlinerProvider } = h.load('../../src/outlinerProvider');
            const H = h.load('../../src/shared/outline-relations-host');
            const n = linkedNote([['r1', 'p2']]);
            const fp = makeFakePanel();
            await new OutlinerProvider(h.context, { getNoteFolders: () => [n.note] }).resolveCustomTextEditor(makeDoc(h, n.products), fp.panel, {});
            h.cleanups.push(() => fp.dispose());
            await fp.send({ type: 'outlinerDbRelations', requestId: 'q1', selfPath: '/somewhere/else.out', known: null });
            const res = fp.posted.find((m) => m.type === 'outlinerDbRelationsResult');
            expect(res).toMatchObject({ requestId: 'q1', selfPath: n.products, status: 'ok', outId: 'products' });
            expect(res!.relations.rel1.a).toMatchObject({ outId: 'orders', columnId: 'c_link', url: n.url('orders'), name: '品目' });
            // つながりを初めて頼んだら、その note の outline.relations と *.out を見張る
            expect(watchersOf(h, n.note, 'outline.relations')).toHaveLength(1);
            expect(watchersOf(h, n.note, '*.out')).toHaveLength(1);
            // ほかの画面（Notes）が「商品」に逆向きの列を足す → このエディタへ渡す（.out は書かない）
            const before = fs.readFileSync(n.products, 'utf8');
            const cr = H.createRelationReply(n.ctx(n.orders), { relId: 'relN', columnId: 'c_n', reverseColumnId: 'c_nb', targetUrl: n.url('products'), name: '新しい' }, H.deliverColumnChange);
            expect(cr.ok).toBe(true);
            expect(fs.readFileSync(n.products, 'utf8')).toBe(before);
            expect(fp.posted.find((m) => m.type === 'outlinerDbRelationColumns')).toEqual({ type: 'outlinerDbRelationColumns', outPath: n.products, add: [{ id: 'c_nb', type: 'dblink', name: '新しい', width: 200, relation: 'relN', side: 'b' }], remove: [] });
            await sleep(250);
            expect(fp.posted.filter((m) => m.type === 'outlinerDbRelationsChanged').length).toBeGreaterThan(0);
            fp.posted.length = 0;
            watchersOf(h, n.note, 'outline.relations')[0].change.forEach((cb) => cb(h.vscode.Uri.file(n.relPath)));
            await sleep(250);
            expect(fp.posted.filter((m) => m.type === 'outlinerDbRelationsChanged')).toHaveLength(1);
            // note の外の .out
            const loose = path.join(n.root, 'loose.out');
            put(loose, JSON.stringify(outData('外', [])));
            const fp2 = makeFakePanel();
            await new OutlinerProvider(h.context, { getNoteFolders: () => [n.note] }).resolveCustomTextEditor(makeDoc(h, loose), fp2.panel, {});
            h.cleanups.push(() => fp2.dispose());
            await fp2.send({ type: 'outlinerDbRelations', requestId: 'q2' });
            expect(fp2.posted.find((m) => m.type === 'outlinerDbRelationsResult')).toMatchObject({ requestId: 'q2', status: 'unavailable' });
            // chip: ふつう = In-App リンク / Cmd+クリック = 新しいタブで開き、その .out の webview が読み終えたら（最初のつながりの頼み）その行へ
            const fpo = makeFakePanel();
            const prov = new OutlinerProvider(h.context, { getNoteFolders: () => [n.note] });
            await prov.resolveCustomTextEditor(makeDoc(h, n.products), fpo.panel, {});
            h.cleanups.push(() => fpo.dispose());
            fpo.dispose();   // 「商品」は閉じた（開いているのは fp だけ）
            const href = L.buildNodeLink('shop', 'orders', 'r1');
            await fp.send({ type: 'outlinerDbLinkOpen', href, newTab: false });
            expect(h.commands.pop()).toEqual(['fractal.navigateInAppLink', href]);
            await fp.send({ type: 'outlinerDbLinkOpen', href, newTab: true });
            const open = h.commands.pop();
            expect(open[0]).toBe('vscode.openWith');
            expect(open[1].fsPath).toBe(n.orders);
            expect(open[2]).toBe('fractal.outliner');
            const fpOrders = makeFakePanel();
            await prov.resolveCustomTextEditor(makeDoc(h, n.orders), fpOrders.panel, {});
            h.cleanups.push(() => fpOrders.dispose());
            await fpOrders.send({ type: 'outlinerDbRelations', requestId: 'q3', known: null });
            expect(fpOrders.posted.filter((m) => m.type === 'outlinerJumpToNode')).toEqual([{ type: 'outlinerJumpToNode', nodeId: 'r1' }]);
            // fractal:// でないものは開かない
            const nCmd = h.commands.length;
            await fp.send({ type: 'outlinerDbLinkOpen', href: 'file:///etc/passwd', newTab: true });
            expect(h.commands.length).toBe(nCmd);
        } finally { h.dispose(); }
    });
});

// ────────────────────────────────────────────
// DBR-AC-3: 同時の書き込み・3-way・壊れたファイル・見つからない組
// ────────────────────────────────────────────

test.describe('DBR-AC-3 2 つの画面・同期・壊れたファイル・見つからない組', () => {
    test('DBR-AC-3 2 つの画面で同時につないでも両方の組が残る（書く直前に読み直して、読んだときから変わっていれば組の 3-way で重ねる — 楽観ロック）', () => {
        const n = linkedNote([['r1', 'p2']]);
        const H = RH();
        const r = R();
        // 画面 1 が読んで変える間に、画面 2（VS Code とデスクトップ版・別の panel）が書く
        const res = r.commitRelations(n.note, (d: any) => Core.applyOps(d, [{ op: 'add', rel: 'rel1', a: 'r2', b: 'p4' }]).changed > 0, {
            beforeWrite: (attempt: number) => {
                if (attempt === 0) { H.editRelationsReply(n.ctx(n.products), [{ op: 'add', rel: 'rel1', a: 'r3', b: 'p1' }, { op: 'remove', rel: 'rel1', a: 'r1', b: 'p2' }]); }
            },
        });
        expect(res).toMatchObject({ ok: true, changed: true, merged: true });
        // 画面 2 の付けた組・外した組も、画面 1 の付けた組も残る（後から書いたほうが丸ごと上書きしない）。並びは画面 1 の順に画面 2 が足した組を後ろへ
        expect(readJson(n.relPath).relations.rel1.pairs).toEqual([{ a: 'r2', b: 'p4' }, { a: 'r3', b: 'p1' }]);
        // host の口どうしでも（webview の付け外しの頼み 2 つが交互に）
        const a = H.editRelationsReply(n.ctx(n.orders), [{ op: 'add', rel: 'rel1', a: 'r1', b: 'p1a' }]);
        const b = H.editRelationsReply(n.ctx(n.products), [{ op: 'add', rel: 'rel1', a: 'r2', b: 'p2' }]);
        expect(a.ok && b.ok).toBe(true);
        expect(readJson(n.relPath).relations.rel1.pairs.map((p: any) => p.a + '-' + p.b)).toEqual(['r2-p4', 'r3-p1', 'r1-p1a', 'r2-p2']);
        expect(tmpLeftovers(n.note)).toEqual([]);
    });

    test('DBR-AC-3 3-way（S3 の同期・外からの変更 — 正典 mergeRelationsData）: 組は (a, b) の集まり・つながりは id ごと・消したつながりは消える・missingSince は戻った側 / 遅い側・知らないキーは残す。S3 の同期も outline.relations をこの決まりで混ぜる', () => {
        const rel = (pairs: any[], extra?: any) => ({ a: { outId: 'o', columnId: 'c1' }, b: { outId: 'p', columnId: 'c2' }, pairs, ...(extra || {}) });
        const base = { version: 1, relations: { r1: rel([{ a: '1', b: 'x' }, { a: '2', b: 'y', missingSince: '2026-12-01T00:00:00.000Z' }, { a: '3', b: 'z' }]), r2: rel([{ a: '9', b: 'q' }]) } };
        const ours = { version: 1, relations: { r1: rel([{ a: '1', b: 'x' }, { a: '2', b: 'y' }, { a: '4', b: 'w' }]), r2: rel([{ a: '9', b: 'q' }, { a: '8', b: 'k' }]), r3: rel([{ a: '5', b: 'v' }]) }, future: 1 };
        const theirs = { version: 1, relations: { r1: rel([{ a: '1', b: 'x', missingSince: '2026-12-05T00:00:00.000Z' }, { a: '2', b: 'y', missingSince: '2026-12-01T00:00:00.000Z' }, { a: '3', b: 'z' }, { a: '6', b: 'u' }], { color: 'red' }) } };
        const m = EM.mergeRelationsData(base, ours, theirs);
        // r1: ours が 3 を外し 4 を足した・theirs が 6 を足した（両方残る）。2 の印は ours が外した（戻った）= 外す。1 の印は theirs だけが付けた = 付ける
        expect(m.relations.r1.pairs).toEqual([{ a: '1', b: 'x', missingSince: '2026-12-05T00:00:00.000Z' }, { a: '2', b: 'y' }, { a: '4', b: 'w' }, { a: '6', b: 'u' }]);
        expect(m.relations.r1.color).toBe('red');
        // r2: theirs が消した（列を消した — 確かめたうえ）→ ours が組を足していても消す（列の無いつながりを残さない）
        expect(m.relations.r2).toBeUndefined();
        // r3: ours が作った → 残る。知らないキーも
        expect(m.relations.r3.pairs).toEqual([{ a: '5', b: 'v' }]);
        expect(m.future).toBe(1);
        // 両方が別の時刻の印を付けた → 遅いほう（消すまでの 30 日を短くしない）
        const mm = EM.mergeRelationsData({ relations: { r: rel([{ a: '1', b: 'x' }]) } }, { relations: { r: rel([{ a: '1', b: 'x', missingSince: '2026-12-02T00:00:00.000Z' }]) } }, { relations: { r: rel([{ a: '1', b: 'x', missingSince: '2026-12-03T00:00:00.000Z' }]) } });
        expect(mm.relations.r.pairs[0].missingSince).toBe('2026-12-03T00:00:00.000Z');
        // 基準が無い（両方で作った）→ 両方の組を合わせる（どちらも消さない）
        expect(EM.mergeRelationsData({}, { relations: { r: rel([{ a: '1', b: 'x' }]) } }, { relations: { r: rel([{ a: '2', b: 'y' }]) } }).relations.r.pairs).toEqual([{ a: '1', b: 'x' }, { a: '2', b: 'y' }]);
        // S3 の同期（s3-sync-merge）: outline.relations は 'relations' として基準を写し、この決まりで混ぜる。形の違うものは混ぜない（競合の写し）
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        const S3 = require('../../src/s3-sync-merge');
        expect(S3.mergeKindOf('outline.relations')).toBe('relations');
        expect(S3.mergeKindOf('sub/outline.relations')).toBe('relations');
        const buf = (o: unknown) => Buffer.from(JSON.stringify(o), 'utf8');
        const s3 = S3.mergeFileContents('relations', buf(base), buf(ours), buf(theirs), 'outline.relations');
        expect(JSON.parse(s3.content.toString('utf8')).relations.r1.pairs.map((p: any) => p.a)).toEqual(['1', '2', '4', '6']);
        expect(S3.mergeFileContents('relations', null, buf(ours), buf({ version: 7, relations: {} }), 'outline.relations')).toBeNull();
        expect(S3.mergeFileContents('relations', null, buf(ours), Buffer.from('{ broken'), 'outline.relations')).toBeNull();
        // 基準の無い同期（両方で新しく作った）→ どちらのつながりも残る
        const both = JSON.parse(S3.mergeFileContents('relations', null, buf({ relations: { a1: rel([{ a: '1', b: 'x' }]) } }), buf({ relations: { b1: rel([{ a: '2', b: 'y' }]) } }), 'outline.relations').content.toString('utf8'));
        expect(Object.keys(both.relations).sort()).toEqual(['a1', 'b1']);
    });

    test('DBR-AC-3 .out の列は id ごとに混ぜる（外で逆向きの列を足した間に画面で列の幅を変えても、片方が黙って消えない）— 外からの変更・S3 の同期の mergeOutData', () => {
        const cols = (list: any[]) => ({ rootIds: [], nodes: {}, columns: list });
        const base = cols([OUTLINE_COL, { id: 'c1', type: 'text', name: 'メモ', width: 200 }]);
        const ours = cols([{ ...OUTLINE_COL, width: 260 }, { id: 'c1', type: 'text', name: 'メモ', width: 200 }]);
        const theirs = cols([OUTLINE_COL, { id: 'c1', type: 'text', name: 'メモ', width: 200 }, { id: 'c_back', type: 'dblink', name: '品目', width: 200, relation: 'rel1', side: 'b' }]);
        const m = EM.mergeOutData(base, ours, theirs).data;
        expect(m.columns).toEqual([{ ...OUTLINE_COL, width: 260 }, { id: 'c1', type: 'text', name: 'メモ', width: 200 }, { id: 'c_back', type: 'dblink', name: '品目', width: 200, relation: 'rel1', side: 'b' }]);
        // 片方だけが変えた → 今までどおり丸ごと（ours が変えていなければ theirs）
        expect(EM.mergeOutData(base, base, theirs).data.columns).toEqual(theirs.columns);
        // 同じ列の同じ欄を両方が別に → ours。片方が消し、もう片方が変えた列は残す
        const o2 = cols([OUTLINE_COL, { id: 'c1', type: 'text', name: 'うち', width: 200 }]);
        const t2 = cols([OUTLINE_COL, { id: 'c1', type: 'text', name: 'そと', width: 300 }]);
        expect(EM.mergeOutData(base, o2, t2).data.columns[1]).toEqual({ id: 'c1', type: 'text', name: 'うち', width: 300 });
        const t3 = cols([OUTLINE_COL]);
        expect(EM.mergeOutData(base, o2, t3).data.columns.map((c: any) => c.id)).toEqual(['col_outliner', 'c1']);
    });

    test('DBR-AC-3 見つからない組: どちらかのノードが無い組に missingSince を付け、戻れば外し、30 日たって戻らなければ消す。.out が無い = 全部見つからない・読めない .out の組は触らない', () => {
        const n = linkedNote([['r1', 'p2'], ['r2', 'p4'], ['r3', 'gone']]);
        const r = R();
        const DAY = 24 * 60 * 60 * 1000;
        const t0 = Date.parse('2026-12-01T00:00:00.000Z');
        expect(r.refreshMissingForNote(n.note, { now: t0 })).toMatchObject({ ok: true, changed: true });
        let pairs = readJson(n.relPath).relations.rel1.pairs;
        expect(pairs).toEqual([{ a: 'r1', b: 'p2' }, { a: 'r2', b: 'p4' }, { a: 'r3', b: 'gone', missingSince: '2026-12-01T00:00:00.000Z' }]);
        // もう一度（変わらない）→ 書かない
        const st = fs.statSync(n.relPath).mtimeMs;
        expect(r.refreshMissingForNote(n.note, { now: t0 + DAY }).changed).toBe(false);
        expect(fs.statSync(n.relPath).mtimeMs).toBe(st);
        // p4 を消す（5 日目）→ 印。29 日目はまだ残す。p4 を戻す → 外す
        const prod = readJson(n.products);
        const p4 = prod.nodes.p4;
        delete prod.nodes.p4;
        prod.rootIds = prod.rootIds.filter((x: string) => x !== 'p4');
        put(n.products, JSON.stringify(prod, null, 2));
        r.refreshMissingForNote(n.note, { now: t0 + 5 * DAY });
        expect(readJson(n.relPath).relations.rel1.pairs[1].missingSince).toBe(new Date(t0 + 5 * DAY).toISOString());
        r.refreshMissingForNote(n.note, { now: t0 + 29 * DAY });
        expect(readJson(n.relPath).relations.rel1.pairs).toHaveLength(3);
        prod.nodes.p4 = p4;
        prod.rootIds.push('p4');
        put(n.products, JSON.stringify(prod, null, 2));
        r.refreshMissingForNote(n.note, { now: t0 + 29 * DAY });
        expect(readJson(n.relPath).relations.rel1.pairs[1]).toEqual({ a: 'r2', b: 'p4' });
        // 30 日たって戻らない組は消す（r3 → gone）
        r.refreshMissingForNote(n.note, { now: t0 + 30 * DAY });
        pairs = readJson(n.relPath).relations.rel1.pairs;
        expect(pairs).toEqual([{ a: 'r1', b: 'p2' }, { a: 'r2', b: 'p4' }]);
        // 商品の .out が壊れて読めない → 組は触らない（無いとは言わない）
        const good = fs.readFileSync(n.products, 'utf8');
        put(n.products, '{ "nodes": {');
        expect(r.refreshMissingForNote(n.note, { now: t0 + 31 * DAY }).changed).toBe(false);
        expect(r.findDanglingPairs(n.note).relations).toEqual([]);
        // .out の実体が無いが台帳（outline.note）にはある（iCloud の「Mac のストレージを最適化」で置き換えられた・同期の途中・外したディスク）
        // → 分からない = 組は触らない（レビューで替えた: 前は「全部見つからない」にして 30 日で消していた）。台帳が読めないときも触らない
        fs.rmSync(n.products);
        expect(r.refreshMissingForNote(n.note, { now: t0 + 32 * DAY }).changed).toBe(false);
        expect(r.findDanglingPairs(n.note).relations).toEqual([]);
        const ledgerText = fs.readFileSync(path.join(n.note, 'outline.note'), 'utf8');
        put(path.join(n.note, 'outline.note'), '{ broken');
        expect(r.refreshMissingForNote(n.note, { now: t0 + 32 * DAY }).changed).toBe(false);
        // .out が無く台帳にも無い（ゴミ箱へ移した・別の note へ移した）→ 全部見つからない（戻せば外れる）
        ledger(n.note, [{ id: 'orders', title: '注文' }]);
        r.refreshMissingForNote(n.note, { now: t0 + 32 * DAY });
        expect(readJson(n.relPath).relations.rel1.pairs.every((p: any) => p.missingSince === new Date(t0 + 32 * DAY).toISOString())).toBe(true);
        put(n.products, good);
        put(path.join(n.note, 'outline.note'), ledgerText);
        r.refreshMissingForNote(n.note, { now: t0 + 33 * DAY });
        expect(readJson(n.relPath).relations.rel1.pairs).toEqual([{ a: 'r1', b: 'p2' }, { a: 'r2', b: 'p4' }]);
    });

    test('DBR-AC-3 見つからない組の判定は「ノードが .out に無い」だけ: ツリーの深さの上限（200）より深いノード・rootIds からたどれないが nodes にあるノードの組は消さない（30 日たっても）', () => {
        // 205 段のツリー（d0 → d1 → … → d204）と、たどれないノード（orphan — nodes にだけある）
        const deep: any = { version: 1, title: '深い', rootIds: ['d0'], nodes: {} };
        for (let i = 0; i < 205; i++) {
            deep.nodes[`d${i}`] = { id: `d${i}`, parentId: i ? `d${i - 1}` : null, children: i < 204 ? [`d${i + 1}`] : [], text: `段 ${i}` };
        }
        deep.nodes.orphan = { id: 'orphan', parentId: null, children: [], text: 'たどれない' };
        const n = makeNote('shop', {
            ordersColumns: [{ id: 'c_link', type: 'dblink', name: '品目', width: 200, relation: 'rel1', side: 'a' }],
            relations: { rel1: { a: { outId: 'orders', columnId: 'c_link' }, b: { outId: 'deep', columnId: 'c_back' }, pairs: [{ a: 'r1', b: 'd0' }, { a: 'r1', b: 'd204' }, { a: 'r2', b: 'orphan' }, { a: 'r3', b: 'gone' }] } },
        });
        put(path.join(n.note, 'deep.out'), JSON.stringify(deep));
        ledger(n.note, [{ id: 'orders', title: '注文' }, { id: 'products', title: '商品' }, { id: 'deep', title: '深い' }]);
        const r = R();
        const DAY = 24 * 60 * 60 * 1000;
        const t0 = Date.parse('2026-12-01T00:00:00.000Z');
        r.refreshMissingForNote(n.note, { now: t0 });
        r.refreshMissingForNote(n.note, { now: t0 + 31 * DAY });
        // 消えたのは本当に無いノード（gone）の組だけ
        expect(readJson(n.relPath).relations.rel1.pairs).toEqual([{ a: 'r1', b: 'd0' }, { a: 'r1', b: 'd204' }, { a: 'r2', b: 'orphan' }]);
        expect(r.findDanglingPairs(n.note).relations).toEqual([]);
    });

    test('DBR-AC-3 中間のファイルが壊れて読めないとき: 書かずに知らせ（host）、DB リンクの列は「読めません」と出す（ほかの列はそのまま・編集できない）', async ({ page }) => {
        const n = linkedNote([['r1', 'p2']]);
        const data = readJson(n.orders);
        data.columns.push({ id: 'c_txt', type: 'text', name: 'メモ', width: 160 });
        data.nodes.r1.columnValues = { c_txt: 'メモの文字' };
        put(n.orders, JSON.stringify(data, null, 2));
        put(n.relPath, '{ "version": 1, "relations": {');
        const env = await openStandalone(page, n.orders, [n.note]);
        await expect(page.locator(`${sCell('r1', 'c_link')} .outliner-dblink-unreadable`)).toHaveText('Cannot read');
        await expect(page.locator(`${sCell('r2', 'c_link')} .outliner-dblink-unreadable`)).toHaveCount(1);
        await expect(page.locator('.outliner-tree > .outliner-cell-text[data-node-id="r1"][data-col-id="c_txt"]')).toHaveText('メモの文字');
        await expect(page.locator('.outliner-col-header[data-col-id="c_link"]')).toHaveClass(/is-dblink-broken/);
        // 編集できない（一覧を開かない・付け外しを送らない）
        await page.dblclick(sCell('r1', 'c_link'));
        await env.pump();
        await expect(page.locator('.outliner-dblink-dropdown')).toHaveCount(0);
        expect(env.sent.filter((m) => m.type === 'outlinerDbRelationEdit')).toHaveLength(0);
        expect(fs.readFileSync(n.relPath, 'utf8')).toBe('{ "version": 1, "relations": {');
        // 直したら（外の知らせ）読み直して出る
        put(n.relPath, JSON.stringify({ version: 1, relations: { rel1: { a: { outId: 'orders', columnId: 'c_link' }, b: { outId: 'products', columnId: 'c_back' }, pairs: [{ a: 'r1', b: 'p2' }] } } }));
        await page.evaluate(() => (window as any).__hostMessageHandler({ type: 'outlinerDbRelationsChanged' }));
        await env.pump();
        await expect.poll(() => sChips(page, 'r1', 'c_link')).toEqual(['みかん']);
        await expect(page.locator('.outliner-col-header[data-col-id="c_link"]')).not.toHaveClass(/is-dblink-broken/);
    });
});

// ────────────────────────────────────────────
// DBR-AC-3: Clean Unused Files（見つからない組）・MCP（fractal_get / fractal_doctor）
// ────────────────────────────────────────────

test('DBR-AC-3 Clean Unused Files: 見つからない組（見つからなくなってからの長さに関わらず）をつながりごとに出し（画像・添付と同じく選んだ状態で）、そのまま消せる。消すのは一覧に出した組で、消す直前にも見つからない組だけ（その間に戻った組・その間に見つからなくなった組は消さない）', async () => {
    const h = makeHost();
    try {
        const { runNotesCleanup } = h.load('../../src/notesCleanupCommand');
        const n = linkedNote([['r1', 'p2'], ['r2', 'gone1'], ['r3', 'gone2']]);
        // 一覧を出してから「OK」を押すまでの間に gone2 が戻り（ほかの画面・同期）、p2 が見つからなくなる（ほかの画面で行を消した直後 —
        // まだ undo できる。一覧には出していない — レビューで替えた: 前は受け入れるとこの組も消えた）
        h.beforeAccept = () => {
            const prod = readJson(n.products);
            prod.nodes.gone2 = { ...prod.nodes.p4, id: 'gone2', text: '戻った' };
            prod.rootIds.push('gone2');
            delete prod.nodes.p2;
            prod.rootIds = prod.rootIds.filter((x: string) => x !== 'p2');
            put(n.products, JSON.stringify(prod, null, 2));
        };
        await runNotesCleanup({ mainFolderPaths: [n.note], allNoteFolders: [n.note] });
        expect(h.quickPicks).toHaveLength(1);
        const dangling = h.quickPicks[0].filter((i: any) => i.danglingRelId);
        // 画像・添付と同じく選んだ状態で出す（ユーザー確認 2026-12-11 — レビューで一度 picked: false にしたのを戻した）
        expect(dangling).toEqual([{
            label: '$(link) DB links to missing rows: 注文.品目 ⇄ 商品.注文 (2)',
            detail: 'Links to rows that were deleted or cut. They come back if the row returns within 30 days; removing them here forgets them now.',
            picked: true, danglingRelId: 'rel1', danglingPairs: [{ a: 'r2', b: 'gone1' }, { a: 'r3', b: 'gone2' }], noteDir: n.note,
        }]);
        expect(readJson(n.relPath).relations.rel1.pairs).toEqual([{ a: 'r1', b: 'p2' }, { a: 'r3', b: 'gone2' }]);
        expect(h.messages.some((m: string) => m.includes('Removed 1 DB link(s) to missing rows.'))).toBe(true);
        h.beforeAccept = null;
        // 中間のファイルが壊れている note は組を出さない（理由を出す — 消さない）
        put(n.relPath, '{ broken');
        h.quickPicks.length = 0;
        h.messages.length = 0;
        await runNotesCleanup({ mainFolderPaths: [n.note], allNoteFolders: [n.note] });
        expect(h.quickPicks.flat().filter((i: any) => i.danglingRelId)).toEqual([]);
        expect(h.messages.some((m: string) => m.includes('the DB link file (outline.relations) cannot be read'))).toBe(true);
        expect(fs.readFileSync(n.relPath, 'utf8')).toBe('{ broken');
    } finally { h.dispose(); }
});

const SERVER = path.join(ROOT, 'agent-capability', 'plugin', 'server', 'server.mjs');
class McpClient {
    private proc: ChildProcessWithoutNullStreams;
    private buf = '';
    private nextId = 1;
    private waiting = new Map<number, (msg: any) => void>();
    constructor(trashDir: string, extraEnv?: Record<string, string>) {
        this.proc = spawn(process.execPath, [SERVER], { stdio: ['pipe', 'pipe', 'pipe'], env: { ...process.env, FRACTAL_TRASH_DIR: trashDir, ...(extraEnv || {}) } });
        this.proc.stdout.setEncoding('utf-8');
        this.proc.stdout.on('data', (chunk: string) => {
            this.buf += chunk;
            let nl: number;
            while ((nl = this.buf.indexOf('\n')) >= 0) {
                const line = this.buf.slice(0, nl);
                this.buf = this.buf.slice(nl + 1);
                const msg = JSON.parse(line);
                const cb = this.waiting.get(msg.id);
                if (cb) { this.waiting.delete(msg.id); cb(msg); }
            }
        });
    }
    request(method: string, params?: object): Promise<any> {
        const id = this.nextId++;
        return new Promise((resolve) => { this.waiting.set(id, resolve); this.proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n'); });
    }
    async init() {
        await this.request('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '0' } });
        this.proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
    }
    async ok(name: string, args: object = {}): Promise<any> {
        const r = await this.request('tools/call', { name, arguments: args });
        const text = (r.result?.content || []).map((x: any) => x.text).join('\n');
        expect(!!r.result?.isError || !!r.error, `${name} → ${text || r.error?.message}`).toBe(false);
        return JSON.parse(text);
    }
    close() { this.proc.stdin.end(); this.proc.kill(); }
}

test('DBR-AC-3 MCP: fractal_get が .out の DB リンクの値を中間のファイルから返す（画面と同じ正典 — 見つからない組は出さない・古い形の列はセルの id から）。fractal_doctor が見つからない組を出す。読むだけ', async () => {
    expect(fs.existsSync(SERVER), 'plugin/server/server.mjs が無い（npm run compile か node agent-capability/server-src/build.mjs）').toBe(true);
    const n = linkedNote([['r1', 'p2'], ['r1', 'gone'], ['r2', 'p4']]);
    const data = readJson(n.orders);
    data.columns.push({ id: 'c_old', type: 'dblink', name: '古い', width: 160, target: n.url('products'), hidden: true });
    data.nodes.r3.columnValues = { c_old: ['p1a', 'nothing'] };
    put(n.orders, JSON.stringify(data, null, 2));
    const relBefore = fs.readFileSync(n.relPath, 'utf8');
    const c = new McpClient(tmp('dbrh-trash-'));
    try {
        await c.init();
        const got = await c.ok('fractal_get', { path: n.orders });
        expect(got.dbLinkColumns).toEqual([
            { id: 'c_link', name: '品目', state: 'connected', relation: 'rel1', side: 'a', other: { outId: 'products', absPath: n.products, title: '商品', exists: true } },
            { id: 'c_old', name: '古い', hidden: true, state: 'legacy', other: { outId: 'products', absPath: n.products, title: '商品', exists: true } },
        ]);
        const byId = Object.fromEntries(got.nodes.map((v: any) => [v.id, v]));
        expect(byId.r1.dbLinks).toEqual({ c_link: [{ id: 'p2', text: 'みかん' }] });
        expect(byId.r2.dbLinks).toEqual({ c_link: [{ id: 'p4', text: 'ぶどう' }] });
        expect(byId.r3.dbLinks).toEqual({ c_old: [{ id: 'p1a', text: '赤いりんご' }] });
        // 画面と同じ正典の値（MCP 側で写した別の読み方をしない — L-20261027-mcp-mirror-drift）
        const view = R().dbLinkViewOfOut(n.note, n.orders, readJson(n.orders), { resolveLegacyTarget: (u: string) => (u === n.url('products') ? n.products : null) });
        expect(view.values).toEqual({ c_link: { r1: [{ id: 'p2', text: 'みかん' }], r2: [{ id: 'p4', text: 'ぶどう' }] }, c_old: { r3: [{ id: 'p1a', text: '赤いりんご' }] } });
        // 逆側（商品）からも
        const prod = await c.ok('fractal_get', { path: n.products });
        const pById: Record<string, any> = {};
        const walk = (vs: any[]) => { for (const v of vs) { pById[v.id] = v; walk(v.children || []); } };
        walk(prod.nodes);
        expect(pById.p2.dbLinks).toEqual({ c_back: [{ id: 'r1', text: 'A-001' }] });
        expect(pById.p4.dbLinks).toEqual({ c_back: [{ id: 'r2', text: 'A-002' }] });
        // doctor: 見つからない組（INFO）と一覧
        const doc = await c.ok('fractal_doctor', { noteDir: n.note });
        expect(doc.cleanup.danglingPairs).toEqual([{ relId: 'rel1', a: '注文.品目', b: '商品.注文', count: 1 }]);
        expect(doc.findings.filter((f: any) => f.check === 'relations').map((f: any) => [f.level, f.message])).toEqual([
            ['INFO', "DB link rel1 (注文.品目 ⇄ 商品.注文): 1 pair(s) point to missing nodes — removed after 30 days, or now with Fractal's Clean Unused Files"],
        ]);
        expect(fs.readFileSync(n.relPath, 'utf8')).toBe(relBefore);   // 読むだけ
        // 壊れた中間のファイル: 値は出さず unreadable（doctor は ERROR）
        put(n.relPath, '{ broken');
        const g2 = await c.ok('fractal_get', { path: n.orders });
        expect(g2.dbLinkRelationsUnreadable).toBe(true);
        expect(g2.dbLinkColumns[0]).toMatchObject({ id: 'c_link', state: 'unreadable' });
        const d2 = await c.ok('fractal_doctor', { noteDir: n.note });
        expect(d2.findings.filter((f: any) => f.check === 'relations').map((f: any) => f.level)).toEqual(['ERROR']);
    } finally { c.close(); }
});

// ────────────────────────────────────────────
// DBR-AC-4: 1000 行・DB リンク 10 列（届いた値でセルだけ書き換える — 表全体は描き直さない。時間を記録する）
// ────────────────────────────────────────────

const PERF_ROWS = 1000;
const PERF_COLS = 10;
const PERF_NODES = 1000;   // 相手 1 つあたり（200 の親 × 子 4 つ）
const median = (xs: number[]) => { const s = xs.slice().sort((a, b) => a - b); return s[Math.floor(s.length / 2)]; };
const round1 = (x: number) => Math.round(x * 10) / 10;

/** bench note: 相手 10 個（各 1000 ノード）と、1000 行 × つながりの列 linkCols 本の注文（組は 1 行 1 つ・10 行に 1 行は 2 つ） */
function buildPerfNote(linkCols: number) {
    const root = tmp('dbrh-perf-');
    const note = path.join(root, 'bench');
    const idsOf: string[][] = [];
    const items: Array<{ id: string; title: string }> = [{ id: 'orders', title: '注文' }];
    for (let k = 0; k < PERF_COLS; k++) {
        const rows: Row[] = [];
        const ids: string[] = [];
        for (let p = 0; p < PERF_NODES / 5; p++) {
            const kids: Row[] = [];
            for (let c = 0; c < 4; c++) { kids.push({ id: `t${k}n${p}c${c}`, text: `品目 ${k}-${p}-${c} の名前` }); ids.push(`t${k}n${p}c${c}`); }
            rows.push({ id: `t${k}n${p}`, text: `分類 ${k}-${p}`, children: kids });
            ids.push(`t${k}n${p}`);
        }
        put(path.join(note, `target${k}.out`), JSON.stringify(outData(`相手 ${k}`, rows), null, 2));
        idsOf.push(ids);
        items.push({ id: `target${k}`, title: `相手 ${k}` });
    }
    ledger(note, items);
    const columns: any[] = [{ id: 'col_outliner', type: 'outliner', name: 'Outline', width: 200 }];
    const relations: Record<string, any> = {};
    let chips = 0;
    for (let k = 0; k < linkCols; k++) {
        columns.push({ id: `d${k}`, type: 'dblink', name: `リンク ${k}`, width: 160, relation: `rel${k}`, side: 'a' });
        relations[`rel${k}`] = { a: { outId: 'orders', columnId: `d${k}` }, b: { outId: `target${k}`, columnId: `d${k}_back` }, pairs: [] as any[] };
    }
    const rows: Row[] = [];
    for (let i = 0; i < PERF_ROWS; i++) { rows.push({ id: `r${i}`, text: `注文 ${i}` }); }
    for (let i = 0; i < PERF_ROWS; i++) {
        for (let k = 0; k < linkCols; k++) {
            const ai = (i * 7 + k) % idsOf[k].length;
            let bi = (i * 13 + 1) % idsOf[k].length;
            if (bi === ai) { bi = (bi + 1) % idsOf[k].length; }
            relations[`rel${k}`].pairs.push({ a: `r${i}`, b: idsOf[k][ai] });
            chips++;
            if (i % 10 === 0) { relations[`rel${k}`].pairs.push({ a: `r${i}`, b: idsOf[k][bi] }); chips++; }
        }
    }
    const ordersPath = path.join(note, 'orders.out');
    const orders = outData('注文', rows, { columns });
    put(ordersPath, JSON.stringify(orders));
    put(path.join(note, 'outline.relations'), JSON.stringify({ version: 1, relations }));
    return { note, ordersPath, orders, chips, idsOf };
}

/**
 * 3 回測る: Outliner Mode で開いて Database Mode へ（つながりの答えはまだ — DB リンクのセルは空）→ つながりの答え（セルだけ）→
 * 相手のノードの一覧の答え（セルだけ）→ 覚えた答えでの描き直し。表の直下の要素（セル）の付け外しを数え、届いた値で 0 のこと
 * （表全体を描き直さない）・outline の列のセルが同じ要素のままのことを確かめる。物差し = 同じ表を text の列にしたもの
 */
async function measureRelations(page: Page, env: ReturnType<typeof buildPerfNote>, linkCols: number, opts?: { measureEdit?: boolean }) {
    const ctx = { noteFolder: env.note, selfPath: env.ordersPath, folders: [env.note] };
    const runs: any[] = [];
    let edit: any = null;
    for (let run = 0; run < 3; run++) {
        await page.goto('/standalone-outliner.html');
        await page.waitForFunction(() => (window as any).__testApi?.ready);
        await page.evaluate(({ d, key }: any) => {
            const data = JSON.parse(JSON.stringify(d));
            data.viewMode = 'outliner';
            (window as any).__testApi.messages.length = 0;
            (window as any).__testApi.initOutliner(data, key);
        }, { d: env.orders, key: env.ordersPath });
        await page.waitForTimeout(100);
        const relReqs: Msg[] = await page.evaluate(() => (window as any).__testApi.messages.filter((m: any) => m.type === 'outlinerDbRelations'));
        expect(relReqs).toHaveLength(1);
        const renderCold: number = await page.evaluate(() => {
            const tree = document.querySelector('.outliner-tree') as HTMLElement;
            const t0 = performance.now();
            (window as any).Outliner.setViewMode('database');
            void tree.offsetHeight;
            return performance.now() - t0;
        });
        // 表の直下（セル）の付け外しを数える + outline の列のセルを覚える
        await page.evaluate(() => {
            const tree = document.querySelector('.outliner-tree') as HTMLElement;
            (window as any).__cellMutations = 0;
            (window as any).__mo = new MutationObserver((recs) => { for (const r of recs) { (window as any).__cellMutations += r.addedNodes.length + r.removedNodes.length; } });
            (window as any).__mo.observe(tree, { childList: true });
            (window as any).__keepCells = Array.from(tree.querySelectorAll(':scope > .outliner-node, :scope > .outliner-col-header'));
        });
        const relReply = RH().handleRelationsMessage(relReqs[0], ctx);
        const relKB = Math.round(JSON.stringify(relReply).length / 1024);
        const applyRelations: number = await page.evaluate((r: any) => {
            const tree = document.querySelector('.outliner-tree') as HTMLElement;
            const t0 = performance.now();
            (window as any).__hostMessageHandler(r);
            void tree.offsetHeight;
            return performance.now() - t0;
        }, relReply);
        await page.waitForFunction(() => (window as any).__testApi.messages.some((m: any) => m.type === 'outlinerDbLinkResolve'));
        const resolves: Msg[] = await page.evaluate(() => (window as any).__testApi.messages.filter((m: any) => m.type === 'outlinerDbLinkResolve'));
        expect(resolves).toHaveLength(1);   // 相手 10 個を次の tick に 1 回にまとめて
        expect(resolves[0].urls).toHaveLength(linkCols);
        const reply = { type: 'outlinerDbLinkResolved', requestId: resolves[0].requestId, results: DBL().resolveDbLinkTargets([env.note], resolves[0].urls, { known: resolves[0].known, selfPath: env.ordersPath }) };
        const applyTargets: number = await page.evaluate((r: any) => {
            const tree = document.querySelector('.outliner-tree') as HTMLElement;
            const t0 = performance.now();
            (window as any).__hostMessageHandler(r);
            void tree.offsetHeight;
            return performance.now() - t0;
        }, reply);
        const after = await page.evaluate(() => {
            (window as any).__mo.disconnect();
            const keep = (window as any).__keepCells as Element[];
            return {
                cellMutations: (window as any).__cellMutations,
                keptConnected: keep.every((e) => e.isConnected),
                kept: keep.length,
                chips: document.querySelectorAll('.outliner-tree > .outliner-cell-dblink .outliner-dblink-chip').length,
                pending: document.querySelectorAll('.outliner-dblink-chip.is-loading, .outliner-dblink-chip.is-missing, .outliner-dblink-chip.is-error').length,
                removeButtons: document.querySelectorAll('.outliner-dblink-chip-remove').length,
                first: ((document.querySelector('.outliner-tree > .outliner-cell-dblink[data-node-id="r1"][data-col-id="d0"] .outliner-dblink-chip') as HTMLElement) || { textContent: '' }).textContent,
            };
        });
        // 届いた値はセルだけ書き換える（表の直下の要素 = セル・ヘッダーは付け外ししない）。chip は軽く（× はアクティブなセルだけ）
        expect(after.cellMutations).toBe(0);
        expect(after.keptConnected).toBe(true);
        expect(after.kept).toBe(PERF_ROWS + linkCols + 1);
        expect(after.chips).toBe(env.chips);
        expect(after.pending).toBe(0);
        expect(after.removeButtons).toBeLessThanOrEqual(4);
        expect(after.first).toMatch(/^(分類|品目) 0-/);
        const renderWarm: number = await page.evaluate(() => {
            const tree = document.querySelector('.outliner-tree') as HTMLElement;
            (window as any).Outliner.setViewMode('outliner');
            const t0 = performance.now();
            (window as any).Outliner.setViewMode('database');
            void tree.offsetHeight;
            return performance.now() - t0;
        });
        await page.waitForTimeout(50);
        const requestsAfterWarm = await page.evaluate(() => (window as any).__testApi.messages.filter((m: any) => m.type === 'outlinerDbLinkResolve' || m.type === 'outlinerDbRelations').length);
        runs.push({ renderCold, applyRelations, applyTargets, renderWarm, relKB, requestsAfterWarm });
        // 1 回の付け外しの往復（レビューで足した: 選んだセルの chip の × — host は outline.relations を書き、返事は差分だけ（delta）。最後の回だけ
        // — 組が 1 つ減るので、測ったあと host で足し戻す）
        if (opts?.measureEdit && run === 2) {
            const c1 = '.outliner-tree > .outliner-cell-dblink[data-node-id="r1"][data-col-id="d0"]';
            await page.click(c1);
            await page.locator(`${c1} .outliner-dblink-chip-remove`).first().click();
            const editReq: Msg = await page.evaluate(() => (window as any).__testApi.messages.filter((m: any) => m.type === 'outlinerDbRelationEdit').pop());
            expect(editReq.ops).toHaveLength(1);
            const th = performance.now();
            const editReply = RH().handleRelationsMessage(editReq, ctx) as Msg;
            const editHostMs = performance.now() - th;
            expect(editReply).toMatchObject({ ok: true, delta: true });
            const editApplyMs: number = await page.evaluate((r: any) => {
                const tree = document.querySelector('.outliner-tree') as HTMLElement;
                const t0 = performance.now();
                (window as any).__hostMessageHandler(r);
                void tree.offsetHeight;
                return performance.now() - t0;
            }, editReply);
            const st = await page.evaluate(() => (window as any).Outliner.getDbRelationState());
            expect(st.pending).toBe(0);
            expect(st.stamp).toBe(editReply.stamp);
            edit = { hostMs: round1(editHostMs), applyMs: round1(editApplyMs), roundTripMs: round1(editHostMs + editApplyMs), replyBytes: JSON.stringify(editReply).length };
            const back = RH().editRelationsReply(ctx, editReq.ops.map((o: any) => ({ ...o, op: 'add' })));
            expect(back.ok).toBe(true);
        }
    }
    const baseline: number[] = [];
    for (let run = 0; run < 3; run++) {
        await page.goto('/standalone-outliner.html');
        await page.waitForFunction(() => (window as any).__testApi?.ready);
        baseline.push(await page.evaluate(({ d, linkCols }: any) => {
            const data = JSON.parse(JSON.stringify(d));
            data.viewMode = 'outliner';
            data.columns = data.columns.map((c: any) => (c.type === 'dblink' ? { id: c.id, type: 'text', name: c.name, width: c.width } : c));
            for (const id of Object.keys(data.nodes)) {
                const cv: Record<string, string> = {};
                for (let k = 0; k < linkCols; k++) { cv[`d${k}`] = `品目 ${k} の名前`; }
                data.nodes[id].columnValues = cv;
            }
            (window as any).__testApi.initOutliner(data, 'base.out');
            const tree = document.querySelector('.outliner-tree') as HTMLElement;
            const t0 = performance.now();
            (window as any).Outliner.setViewMode('database');
            void tree.offsetHeight;
            return performance.now() - t0;
        }, { d: env.orders, linkCols }));
    }
    return {
        renderColdMs: round1(median(runs.map((r) => r.renderCold))),
        applyRelationsMs: round1(median(runs.map((r) => r.applyRelations))),
        applyTargetsMs: round1(median(runs.map((r) => r.applyTargets))),
        renderWarmMs: round1(median(runs.map((r) => r.renderWarm))),
        baselineTextColumnsMs: round1(median(baseline)),
        relationsReplyKB: runs[0].relKB,
        requestsAfterWarm: runs[0].requestsAfterWarm,
        runs: runs.map((r) => ({ renderCold: round1(r.renderCold), applyRelations: round1(r.applyRelations), applyTargets: round1(r.applyTargets), renderWarm: round1(r.renderWarm) })),
        baseline: baseline.map(round1),
        edit,
    };
}

test('DBR-AC-4 1000 行・DB リンク 10 列: 届いた値（つながり・相手のノードの一覧）はセルだけ書き換え（表全体を描き直さない）、時間を記録する', async ({ page }, testInfo) => {
    test.setTimeout(300000);
    const main = buildPerfNote(PERF_COLS);
    // host: つながりの答え（中間のファイル → この .out が片側のつながり 10 本・組 11,000）
    const hostRel: number[] = [];
    for (let i = 0; i < 5; i++) {
        const t0 = performance.now();
        const r = RH().relationsReply({ noteFolder: main.note, selfPath: main.ordersPath, folders: [main.note] });
        hostRel.push(performance.now() - t0);
        expect(Object.keys(r.relations)).toHaveLength(PERF_COLS);
    }
    const w = await measureRelations(page, main, PERF_COLS, { measureEdit: true });
    const one = buildPerfNote(1);
    const w1 = await measureRelations(page, one, 1);
    const firstDisplayMs = round1(w.renderColdMs + w.applyRelationsMs + w.applyTargetsMs);   // 開いて全部の文字が出るまで（host ⇄ webview の転送は含まない）
    const record = {
        rows: PERF_ROWS, linkColumns: PERF_COLS, nodesPerTarget: PERF_NODES, chips: main.chips,
        hostRelationsMs: round1(median(hostRel)), relationsReplyKB: w.relationsReplyKB,
        renderColdMs: w.renderColdMs, applyRelationsMs: w.applyRelationsMs, applyTargetsMs: w.applyTargetsMs, firstDisplayMs,
        renderWarmMs: w.renderWarmMs, baselineTextColumnsMs: w.baselineTextColumnsMs,
        warmVsBaseline: round1(w.renderWarmMs / Math.max(1, w.baselineTextColumnsMs)),
        oneLinkColumn: { chips: one.chips, renderColdMs: w1.renderColdMs, applyRelationsMs: w1.applyRelationsMs, applyTargetsMs: w1.applyTargetsMs, renderWarmMs: w1.renderWarmMs, baselineTextColumnMs: w1.baselineTextColumnsMs },
        // 1 回の付け外しの往復（host の書き込み + 差分の返事を webview が重ねる。転送は含まない）
        editHostMs: w.edit.hostMs, editApplyMs: w.edit.applyMs, editRoundTripMs: w.edit.roundTripMs, editReplyBytes: w.edit.replyBytes,
        detail: { runs: w.runs, baseline: w.baseline, hostRelations: hostRel.map(round1), oneLinkColumnRuns: w1.runs },
    };
    console.log('[DBR-AC-4]', JSON.stringify(record));
    testInfo.annotations.push({ type: 'DBR-AC-4', description: JSON.stringify(record) });
    await testInfo.attach('dbr-ac-4.json', { body: JSON.stringify(record, null, 2), contentType: 'application/json' });
    // 覚えた答えで描き直すときは host に頼み直さない（つながりも相手のノードの一覧も）
    expect(w.requestsAfterWarm).toBe(2);
    // 速さの判定（物差しの 2 倍まで）は DBR_AC4_ENFORCE=1 のときだけ（機械の速さで変わる — 数字は毎回記録する）
    if (process.env.DBR_AC4_ENFORCE === '1') {
        expect(record.renderWarmMs, JSON.stringify(record)).toBeLessThanOrEqual(record.baselineTextColumnsMs * 2);
    }
});

test.describe('DBR-AC-1 画面: 列の足し直し・ほかの画面から渡された列（undo の外）', () => {
    test('DBR-AC-1 つながりにあるのに .out に列が無い側（保存しないで閉じた・外で消えた）は、開いたときに足し直す（名前 = 相手側の列の名前・表示）。Cmd+Z で消えない', async ({ page }) => {
        // 注文の列が無い（rel1 の a 側 = 注文.c_link）。商品の c_back は「品目」
        const n = makeNote('shop', {
            productsColumns: [{ id: 'c_back', type: 'dblink', name: '品目', width: 200, relation: 'rel1', side: 'b' }],
            relations: { rel1: { a: { outId: 'orders', columnId: 'c_link' }, b: { outId: 'products', columnId: 'c_back' }, pairs: [{ a: 'r1', b: 'p2' }] } },
        });
        const env = await openStandalone(page, n.orders, [n.note]);
        await page.waitForTimeout(1700);   // 作っている途中の列と重ねないように少し待ってから（DBREL_HEAL_DELAY_MS）
        await env.pump();
        const cols = await sColumns(page);
        expect(cols[1]).toEqual({ id: 'c_link', type: 'dblink', name: '品目', width: 200, relation: 'rel1', side: 'a' });
        await expect.poll(() => sChips(page, 'r1', 'c_link')).toEqual(['みかん']);
        const disk = await env.flush();
        expect(disk.columns.map((c: any) => c.id)).toEqual(['col_outliner', 'c_link']);
        // undo の外（ほかの操作の Cmd+Z で消えない）
        await page.evaluate(() => { const m = (window as any).Outliner.getModel(); m.updateText('r2', 'A-002（変更）'); });
        await page.click('.outliner-tree > .outliner-node[data-id="r2"] .outliner-text');
        await page.keyboard.type('x');
        await page.waitForTimeout(600);
        await page.keyboard.press(process.platform === 'darwin' ? 'Meta+z' : 'Control+z');
        await page.keyboard.press(process.platform === 'darwin' ? 'Meta+z' : 'Control+z');
        expect((await sColumns(page)).map((c: any) => c.id)).toEqual(['col_outliner', 'c_link']);
    });

    test('DBR-AC-1 ほかの画面が作った・消した列（outlinerDbRelationColumns — VS Code 単体のエディタへ渡す口）: 開いている .out の画面の model に足す・消す（保存の道で書く）。ほかのファイルあての列は足さない', async ({ page }) => {
        const n = linkedNote([['r1', 'p2']]);
        const env = await openStandalone(page, n.products, [n.note]);
        await expect.poll(() => sChips(page, 'p2', 'c_back')).toEqual(['A-001']);
        const col = { id: 'c_new', type: 'dblink', name: '新しい', width: 200, relation: 'relN', side: 'b' };
        await page.evaluate(({ c, p }) => (window as any).__hostMessageHandler({ type: 'outlinerDbRelationColumns', outPath: p, add: [c], remove: [] }), { c: col, p: '/other/file.out' });
        expect((await sColumns(page)).map((c: any) => c.id)).toEqual(['col_outliner', 'c_back']);
        await page.evaluate(({ c, p }) => (window as any).__hostMessageHandler({ type: 'outlinerDbRelationColumns', outPath: p, add: [c], remove: [] }), { c: col, p: n.products });
        expect((await sColumns(page)).map((c: any) => c.id)).toEqual(['col_outliner', 'c_back', 'c_new']);
        await expect(page.locator('.outliner-col-header[data-col-id="c_new"]')).toHaveCount(1);
        let disk = await env.flush();
        expect(disk.columns.find((c: any) => c.id === 'c_new')).toEqual(col);
        // 消す（つながりごと消した — 相手側から）。消す列は { id, relation, side }: つながりの違う同じ id の列・DB リンクでない列は消さない
        // （レビューで替えた: 前は id だけで消していた — 前の版で種類を替えて値を入れた列も消えた）
        await page.evaluate((p) => (window as any).__hostMessageHandler({ type: 'outlinerDbRelationColumns', outPath: p, add: [], remove: [{ id: 'c_back', relation: 'relOther', side: 'b' }, { id: 'col_outliner', relation: 'rel1' }] }), n.products);
        expect((await sColumns(page)).map((c: any) => c.id)).toEqual(['col_outliner', 'c_back', 'c_new']);
        await page.evaluate((p) => (window as any).__hostMessageHandler({ type: 'outlinerDbRelationColumns', outPath: p, add: [], remove: [{ id: 'c_back', relation: 'rel1', side: 'b' }] }), n.products);
        expect((await sColumns(page)).map((c: any) => c.id)).toEqual(['col_outliner', 'c_new']);
        disk = await env.flush();
        expect(disk.columns.map((c: any) => c.id)).toEqual(['col_outliner', 'c_new']);
    });
});

// ────────────────────────────────────────────
// レビューの指摘（20261211-1033 — 書き方・host の答え・移し直し・MCP）
// ────────────────────────────────────────────

test.describe('DBR-AC-3 書き方: 正典 writeFileAtomicSync・空のファイル・大きさ・一時ファイル', () => {
    test('DBR-AC-3 outline.relations・相手の .out が symlink なら、リンクを置き換えずにリンク先へ書く（正典 writeFileAtomicSync — 前は tmp + rename でリンクそのものを普通のファイルにしていた）', () => {
        const n = linkedNote([['r1', 'p2']]);
        const r = R();
        const H = RH();
        // outline.relations をほかの場所の実体への symlink にする
        const real = path.join(n.root, 'real-relations.json');
        fs.renameSync(n.relPath, real);
        fs.symlinkSync(real, n.relPath);
        expect(r.commitRelations(n.note, (d: any) => Core.applyOps(d, [{ op: 'add', rel: 'rel1', a: 'r2', b: 'p4' }]).changed > 0)).toMatchObject({ ok: true, changed: true });
        expect(fs.lstatSync(n.relPath).isSymbolicLink()).toBe(true);
        expect(readJson(real).relations.rel1.pairs).toEqual([{ a: 'r1', b: 'p2' }, { a: 'r2', b: 'p4' }]);
        // 相手の .out（列を足す・消す — rewriteOutColumns）も
        const realOut = path.join(n.root, 'real-products.out');
        fs.renameSync(n.products, realOut);
        fs.symlinkSync(realOut, n.products);
        expect(H.addColumnToOut(n.products, { id: 'c_new', type: 'dblink', name: '新', width: 200, relation: 'relN', side: 'b' })).toBe('written');
        expect(fs.lstatSync(n.products).isSymbolicLink()).toBe(true);
        expect(readJson(realOut).columns.map((c: any) => c.id)).toEqual(['col_outliner', 'c_back', 'c_new']);
        expect(tmpLeftovers(n.note)).toEqual([]);
    });

    test('DBR-AC-3 中身の無い outline.relations（0 バイト・空白だけ — 落ちたときに切り詰められた・同期の書きかけ）は読めない（broken — 書かない・「読めません」）。無いファイルだけが空', () => {
        const n = linkedNote([['r1', 'p2']]);
        const r = R();
        for (const empty of ['', '   \n']) {
            put(n.relPath, empty);
            const snap = r.readRelations(n.note);
            expect(snap).toMatchObject({ status: 'broken', error: 'empty' });
            expect(r.commitRelations(n.note, (d: any) => Core.createRelation(d, 'relX', { outId: 'orders', columnId: 'c1' }, { outId: 'products', columnId: 'c2' }) === 'created')).toMatchObject({ ok: false, reason: 'broken' });
            expect(fs.readFileSync(n.relPath, 'utf8')).toBe(empty);
            expect(RH().relationsReply(n.ctx(n.orders))).toMatchObject({ status: 'broken', error: 'empty' });
        }
        fs.rmSync(n.relPath);
        expect(r.readRelations(n.note).status).toBe('absent');
    });

    test('DBR-AC-3 書く中身が大きすぎる（RELATIONS_MAX_WRITE_BYTES = S3 の同期が混ぜられる大きさ）なら書かない（too-large — 書いた直後から読めない・同期で混ぜられないファイルを作らない）。書くのは字下げなしの JSON', () => {
        const n = linkedNote([['r1', 'p2']]);
        const r = R();
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        const S3 = require('../../src/s3-sync-merge');
        expect(r.RELATIONS_MAX_WRITE_BYTES).toBe(S3.MAX_MERGE_BYTES);
        const before = fs.readFileSync(n.relPath, 'utf8');
        const big = 'x'.repeat(200);
        const res = r.commitRelations(n.note, (d: any) => {
            const ops: any[] = [];
            const count = Math.ceil(r.RELATIONS_MAX_WRITE_BYTES / 200) + 10;
            for (let i = 0; i < count; i++) { ops.push({ op: 'add', rel: 'rel1', a: `r${i}`, b: big.slice(0, 200 - String(i).length) + i }); }
            return Core.applyOps(d, ops).changed > 0;
        });
        expect(res).toMatchObject({ ok: false, reason: 'too-large' });
        expect(fs.readFileSync(n.relPath, 'utf8')).toBe(before);
        expect(RH().relationFailureNeedsNotice('too-large')).toBe(true);
        // ふつうの書き込みは字下げなし（組が多くても小さく）
        r.commitRelations(n.note, (d: any) => Core.applyOps(d, [{ op: 'add', rel: 'rel1', a: 'r2', b: 'p4' }]).changed > 0);
        expect(fs.readFileSync(n.relPath, 'utf8')).not.toContain('\n');
        // S3 の同期で混ぜた中身も同じ形（正典 serializeRelations）
        const rel = { a: { outId: 'o', columnId: 'c1' }, b: { outId: 'p', columnId: 'c2' }, pairs: [{ a: '1', b: 'x' }] };
        const buf = (o: unknown) => Buffer.from(JSON.stringify(o), 'utf8');
        const m = S3.mergeFileContents('relations', buf({ version: 1, relations: {} }), buf({ version: 1, relations: { r: rel } }), buf({ version: 1, relations: {} }), 'outline.relations');
        expect(m.content.toString('utf8')).toBe(r.serializeRelations({ version: 1, relations: { r: rel } }));
    });

    test('DBR-AC-3 書きかけの一時ファイル（正典 writeFileAtomicSync の .<名前>.tmp-<pid>-…）は S3 の同期に載せない（rename の前に落ちて残ったものをほかの機械へ広げない）', () => {
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        const Sync = require('../../src/s3-per-file-sync');
        expect(Sync.isSyncExcluded('.outline.relations.tmp-12345-lx3k9z1abc12')).toBe(true);
        expect(Sync.isSyncExcluded('sub/.outline.note.tmp-1-a0')).toBe(true);
        expect(Sync.isSyncExcluded('.orders.out.tmp-99-zz9')).toBe(true);
        expect(Sync.isSyncExcluded('outline.relations')).toBe(false);
        expect(Sync.isSyncExcluded('notes/tmp-1-a.md')).toBe(false);
        expect(Sync.isSyncExcluded('.hidden.md')).toBe(false);
    });
});

test.describe('DBR-AC-1 host の答え: 相手の名前・付け外しの差分の返事・消す列の確かめ・移し直し', () => {
    test('DBR-AC-1 つながりの答えの両側に .out の名前（台帳の題 — D4 のダイアログ・足し直す列の名前）。付け外しの返事は差分だけ（delta — 組を全部送らない）、ほかの書き込みを重ねたときは全部', () => {
        const n = linkedNote([['r1', 'p2']]);
        const H = RH();
        const rep = H.relationsReply(n.ctx(n.orders));
        expect(rep.relations.rel1.a).toMatchObject({ outId: 'orders', title: '注文', exists: true });
        expect(rep.relations.rel1.b).toMatchObject({ outId: 'products', title: '商品', exists: true });
        // 差分だけの返事: baseStamp = 読んだ中身・stamp = 書いた中身。relations は送らない
        const e1 = H.editRelationsReply(n.ctx(n.orders), [{ op: 'add', rel: 'rel1', a: 'r2', b: 'p4' }]);
        expect(e1).toMatchObject({ ok: true, delta: true, status: 'ok', outId: 'orders', baseStamp: rep.stamp });
        expect(e1.relations).toBeUndefined();
        expect(e1.stamp).toBe(R().readRelations(n.note).stamp);
        // 覚えた stamp と同じ → parse せずに unchanged
        expect(H.relationsReply(n.ctx(n.orders), e1.stamp)).toEqual({ status: 'ok', stamp: e1.stamp, outId: 'orders', unchanged: true });
        // ほかの書き込みを重ねた（merged）→ 全部（webview の覚えた中身にほかの変更を重ねられない）
        const r = R();
        const merged = r.commitRelations(n.note, (d: any) => Core.applyOps(d, [{ op: 'add', rel: 'rel1', a: 'r3', b: 'p1' }]).changed > 0, {
            beforeWrite: (attempt: number) => { if (attempt === 0) { H.editRelationsReply(n.ctx(n.products), [{ op: 'add', rel: 'rel1', a: 'r1', b: 'p1a' }]); } },
        });
        expect(merged).toMatchObject({ ok: true, merged: true });
        // 外された付け外し（つながりが無い）は rejected（webview が知らせて頼み直す）
        const e2 = H.editRelationsReply(n.ctx(n.orders), [{ op: 'add', rel: 'gone', a: 'r1', b: 'p4' }]);
        expect(e2).toMatchObject({ ok: true, delta: true, rejected: 1 });
    });

    test('DBR-AC-1 つながりごと消すとき、相手の .out から消すのはそのつながりのその側の DB リンク列だけ（同じ id のほかの種類の列・別のつながりの列は残す — 値も）', () => {
        const n = makeNote('shop', {
            ordersColumns: [{ id: 'c_link', type: 'dblink', name: '品目', width: 200, relation: 'rel1', side: 'a' }],
            // 商品の c_back は前の版で文字の列に替えて値を入れたもの（id がつながりの b 側と同じ）
            productsColumns: [{ id: 'c_back', type: 'text', name: 'メモ', width: 200 }],
            relations: { rel1: { a: { outId: 'orders', columnId: 'c_link' }, b: { outId: 'products', columnId: 'c_back' }, pairs: [{ a: 'r1', b: 'p2' }] } },
        });
        const prod = readJson(n.products);
        prod.nodes.p2.columnValues = { c_back: 'メモの文字' };
        put(n.products, JSON.stringify(prod, null, 2));
        const H = RH();
        expect(H.deleteRelationReply(n.ctx(n.orders), 'rel1')).toMatchObject({ ok: true, removedColumnIds: ['c_link'] });
        expect(readJson(n.relPath).relations).toEqual({});
        expect(readJson(n.products).columns).toEqual([OUTLINE_COL, { id: 'c_back', type: 'text', name: 'メモ', width: 200 }]);
        expect(readJson(n.products).nodes.p2.columnValues).toEqual({ c_back: 'メモの文字' });
        // 合う列だけ消す（removeColumnFromOut — つながりと side を確かめる）
        expect(H.addColumnToOut(n.products, { id: 'c_x', type: 'dblink', name: 'x', width: 200, relation: 'relX', side: 'b' })).toBe('written');
        expect(H.removeColumnFromOut(n.products, { id: 'c_x', relation: 'relY', side: 'b' })).toBe('absent');
        expect(H.removeColumnFromOut(n.products, { id: 'c_x', relation: 'relX', side: 'a' })).toBe('absent');
        expect(H.removeColumnFromOut(n.products, { id: 'c_x', relation: 'relX', side: 'b' })).toBe('written');
        expect(readJson(n.products).columns.map((c: any) => c.id)).toEqual(['col_outliner', 'c_back']);
    });

    test('DBR-AC-1 D7: 前に移したつながりは、保存されなかった古い形の .out を開き直して移し直しても、その間に外した組を戻さない（正典 createRelation の exists は組を足さない）。列の形は直させる', () => {
        const n = makeNote();
        const data = readJson(n.orders);
        data.columns = [OUTLINE_COL, { id: 'c_prod', type: 'dblink', name: '品目', width: 220, target: n.url('products') }];
        data.nodes.r1.columnValues = { c_prod: ['p2', 'p1a'] };
        put(n.orders, JSON.stringify(data, null, 2));
        const H = RH();
        const legacyCols = [{ id: 'c_prod', target: n.url('products'), name: '品目', width: 220, cells: { r1: ['p2', 'p1a'] } }];
        const m1 = H.migrateLegacyColumnsReply(n.ctx(n.orders), legacyCols);
        const relId = Core.legacyRelationIdOf('orders', 'c_prod');
        expect(m1.results).toEqual([{ id: 'c_prod', relId }]);
        expect(readJson(n.relPath).relations[relId].pairs).toEqual([{ a: 'r1', b: 'p2' }, { a: 'r1', b: 'p1a' }]);
        // 移したあとに r1 → p2 を外す（.out は古い形のまま — 保存しないで閉じた等）
        H.editRelationsReply(n.ctx(n.orders), [{ op: 'remove', rel: relId, a: 'r1', b: 'p2' }]);
        // 古い形のまま開き直す → 移し直す: 外した組は戻らない（前は戻り、missingSince も外れていた）。列の形は直させる（relId を返す）
        const before = fs.readFileSync(n.relPath, 'utf8');
        const m2 = H.migrateLegacyColumnsReply(n.ctx(n.orders), legacyCols);
        expect(m2.results).toEqual([{ id: 'c_prod', relId }]);
        expect(readJson(n.relPath).relations[relId].pairs).toEqual([{ a: 'r1', b: 'p1a' }]);
        expect(fs.readFileSync(n.relPath, 'utf8')).toBe(before);
        expect(Core.createRelation({ relations: { x: { a: { outId: 'o', columnId: 'c' }, b: { outId: 'p', columnId: 'd' }, pairs: [] } } }, 'x', { outId: 'o', columnId: 'c' }, { outId: 'p', columnId: 'd' }, [{ a: '1', b: '2' }])).toBe('exists');
    });
});

test('DBR-AC-3 MCP: fractal_get は古い形の列の相手を登録した note の全部で解く（画面と同じ — 相手がほかの note の列は D7 で移らないので古い形のまま残る）。解けない列は unresolved', async () => {
    expect(fs.existsSync(SERVER), 'plugin/server/server.mjs が無い（npm run compile か node agent-capability/server-src/build.mjs）').toBe(true);
    const n = makeNote('shop');
    const other = makeNote('elsewhere');
    const data = readJson(n.orders);
    data.columns.push(
        { id: 'c_other', type: 'dblink', name: '別の note', width: 160, target: other.url('products') },
        { id: 'c_lost', type: 'dblink', name: '無い', width: 160, target: L.buildOutLink('nowhere', 'products') },
    );
    data.nodes.r1.columnValues = { c_other: ['p4', 'nothing'], c_lost: ['p2'] };
    put(n.orders, JSON.stringify(data, null, 2));
    // 登録した note の一覧（デスクトップ版の設定 — HOME を一時フォルダに）
    const home = tmp('dbrh-home-');
    for (const cfg of [path.join(home, 'Library/Application Support/fractal-desktop/config.json'), path.join(home, '.config/fractal-desktop/config.json')]) {
        put(cfg, JSON.stringify({ notesFolders: [n.note, other.note] }));
    }
    const c = new McpClient(tmp('dbrh-trash-'), { HOME: home, APPDATA: home, XDG_CONFIG_HOME: path.join(home, '.config') });
    try {
        await c.init();
        const got = await c.ok('fractal_get', { path: n.orders });
        expect(got.dbLinkColumns).toEqual([
            { id: 'c_other', name: '別の note', state: 'legacy', other: { outId: 'products', absPath: other.products, title: '商品', exists: true } },
            { id: 'c_lost', name: '無い', state: 'legacy', unresolved: true },
        ]);
        const r1 = got.nodes.find((v: any) => v.id === 'r1');
        expect(r1.dbLinks).toEqual({ c_other: [{ id: 'p4', text: 'ぶどう' }] });
    } finally { c.close(); }
});

test.describe('DBR-AC-1 画面: 待っている間の印・移せなかった列の説明', () => {
    /** standalone の画面で .out を開くだけ（host にはまだ答えない — 答えは呼ぶ側が answer で） */
    async function openWithoutAnswer(page: Page, outPath: string, folders: string[]) {
        await page.goto('/standalone-outliner.html');
        await page.waitForFunction(() => (window as any).__testApi?.ready);
        await page.evaluate(({ d, key }) => {
            (window as any).__testApi.messages.length = 0;
            (window as any).__testApi.initOutliner(d, key);
        }, { d: readJson(outPath), key: outPath });
        const ctx = { noteFolder: DBL().noteFolderOfOut(folders, outPath), selfPath: outPath, folders };
        /** 今たまっている頼みのうち、filter に合うものだけ本物の host の正典で答える */
        const answer = async (filter: (m: Msg) => boolean) => {
            await page.waitForTimeout(30);
            const msgs: Msg[] = await page.evaluate(() => (window as any).__testApi.messages.slice());
            const picked = msgs.filter(filter);
            await page.evaluate((ids: string[]) => {
                const api = (window as any).__testApi;
                api.messages = api.messages.filter((m: any) => !ids.includes(m.requestId));
            }, picked.map((m) => m.requestId));
            for (const m of picked) {
                const r = RH().isRelationMessage(m.type) ? RH().handleRelationsMessage(m, ctx)
                    : { type: 'outlinerDbLinkResolved', requestId: m.requestId, results: DBL().resolveDbLinkTargets(folders, m.urls, { known: m.known, selfPath: outPath }) };
                await page.evaluate((x) => (window as any).__hostMessageHandler(x), r);
            }
            return picked.length;
        };
        return { answer };
    }

    test('DBR-AC-1 つながりの答え・相手のノードの一覧を待っている間は、セルに「…」の印（is-dblink-loading — CSS の ::after。chip は作らない — レビューで足した: 前は印の CSS が無く、つながりが無いのと同じ空に見えた）', async ({ page }) => {
        const n = linkedNote([['r1', 'p2']]);
        const s = await openWithoutAnswer(page, n.orders, [n.note]);
        const c = sCell('r1', 'c_link');
        // つながりの答えの前（pending）
        await expect(page.locator(c)).toHaveClass(/is-dblink-loading/);
        expect(await page.evaluate((sel) => getComputedStyle(document.querySelector(sel)!, '::after').content, c)).toBe('"…"');
        expect(await page.locator(`${c} .outliner-dblink-chip`).count()).toBe(0);
        // つながりの答え → 相手のノードの一覧を待つ間も印
        expect(await s.answer((m) => m.type === 'outlinerDbRelations')).toBe(1);
        await expect(page.locator(c)).toHaveClass(/is-dblink-loading/);
        await expect(page.locator(sCell('r2', 'c_link'))).not.toHaveClass(/is-dblink-loading/);   // 組の無いセルは空
        expect(await s.answer((m) => m.type === 'outlinerDbLinkResolve')).toBe(1);
        await expect(page.locator(c)).not.toHaveClass(/is-dblink-loading/);
        expect(await sChips(page, 'r1', 'c_link')).toEqual(['みかん']);
        expect(await page.evaluate((sel) => getComputedStyle(document.querySelector(sel)!, '::after').content, c)).toBe('none');
    });

    test('DBR-AC-1 D7: 移せなかった古い形の列のヘッダーの説明は、移す頼みの答えが来てから、理由に合った文で出す（答えの前は出さない — レビューで替えた: 前は頼んだ時点から「リンク先がこの note の中に無い」と出した）', async ({ page }) => {
        const n = makeNote();
        const other = makeNote('elsewhere');
        const data = readJson(n.orders);
        data.columns = [
            OUTLINE_COL,
            { id: 'c_nf', type: 'dblink', name: '無い', width: 160, target: n.url('nothing') },
            { id: 'c_other', type: 'dblink', name: '別の note', width: 160, target: other.url('products') },
        ];
        data.nodes.r1.columnValues = { c_nf: ['x'], c_other: ['p4'] };
        put(n.orders, JSON.stringify(data, null, 2));
        const s = await openWithoutAnswer(page, n.orders, [n.note, other.note]);
        const title = (colId: string) => page.locator(`.outliner-col-header[data-col-id="${colId}"] .outliner-col-header-label`).getAttribute('title');
        await expect(page.locator('.outliner-col-header[data-col-id="c_nf"]')).toHaveClass(/is-dblink-legacy/);
        expect(await title('c_nf')).toBeNull();
        expect(await title('c_other')).toBeNull();
        expect(await s.answer((m) => m.type === 'outlinerDbRelationMigrate')).toBe(1);
        await s.answer((m) => m.type === 'outlinerDbRelations');
        expect(await title('c_nf')).toMatch(/was not found or cannot be read|見つからない/);
        expect(await title('c_other')).toMatch(/is not in this note|この note の中に無い/);
    });
});
