/**
 * spec 20261207-1302-outliner-db-link — DB リンク列の host 側（DBL-AC-2）と、1000 行・相手 10 個の表示にかかる時間（DBL-AC-3）
 *
 * DBL-AC-2: 正典 src/shared/outliner-dblink-host.ts
 *   - resolveDbLinkTargets: 相手（In-App リンク）のノードの一覧（id・文字・深さ = ツリーの順）と中身の stamp。覚えた stamp と同じなら
 *     unchanged（一覧を送らない — D5）。相手が無い・壊れた・形の違うリンク → missing（webview は「見つかりません」、id は残す — D2）。
 *     頼んだ outliner 自身が相手なら self（一覧を送らない — webview が画面の model を引く）
 *   - listDbLinkCandidates: 列を作るときの候補 = その note のツリーの順の .out のうち、リンクが解けて読めるもの（参照が切れていないもの）
 *   - 配線: Notes（handleNotesMessage）と VS Code 単体の .out（OutlinerProvider — vscode の stub の上で起動）が同じ関数で答え、
 *     *.out の watcher が outlinerDbLinkChanged を webview に送る（notesEditorProvider も同じ）
 * spec 20261211-1033-db-relations-two-way で替わったところ: セルの値（組）は outline.relations に持つ（D1）— DBL-AC-3 の表はつながりの列と
 * outline.relations で組む。写した .out の列はつながりの切れた列（D6 — retargetSelfDbLinkColumns はやめて disconnectCopiedDbLinkColumns）。
 * 相手のノードの一覧・候補・watcher の口（resolveDbLinkTargets・listDbLinkCandidates・dbLinkUrlOf）は今までどおり。
 * DBL-AC-3: D3 の計測。10 個の相手の .out と 1000 行の表を組み、host の解決（resolveDbLinkTargets）と webview の描画（本物の outliner.js —
 *   test/html/standalone-outliner.html）の時間を測って記録する（annotation・添付の dbl-ac-3.json・console）。相手を読む回数・頼みの数・
 *   描いた chip の数は毎回確かめる。200ms の判定（D3）は DBL_D3_ENFORCE=1 のときだけ落とす — 今は超えていて（spec の「計測」）、続けるか
 *   どうかをユーザーが決めるまで、ふだんの test/unit を赤いままにしない（超えたことは annotation の D3-over-limit に残す）
 */
import { test, expect } from '@playwright/test';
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
const dbl = () => require('../../src/shared/outliner-dblink-host');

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
interface LedgerItem { id: string; type?: string; ext?: string; title?: string; childIds?: string[] }
function ledger(dir: string, rootIds: string[], items: LedgerItem[]): void {
    const map: Record<string, unknown> = {};
    for (const it of items) {
        map[it.id] = { type: it.type ?? 'file', id: it.id, title: it.title ?? it.id, ...(it.ext !== undefined ? { ext: it.ext } : {}), ...(it.childIds ? { childIds: it.childIds } : {}) };
    }
    put(path.join(dir, 'outline.note'), JSON.stringify({ version: 1, rootIds, items: map }, null, 2));
}

const PRODUCTS: Row[] = [
    { id: 'p1', text: 'りんご', children: [{ id: 'p1a', text: '赤いりんご' }, { id: 'p1b', text: '青いりんご', children: [{ id: 'p1b1', text: '青森産' }] }] },
    { id: 'p2', text: 'みかん' },
    { id: 'p3', text: '**太字**の梨' },
];

/** note（商品.out = products・注文.out = orders）。ツリーは orders → products */
function makeNote(name = 'shop') {
    const root = tmp('dblh-');
    const note = path.join(root, name);
    const products = path.join(note, 'products.out');
    const orders = path.join(note, 'orders.out');
    put(products, JSON.stringify(outData('商品', PRODUCTS), null, 2));
    put(orders, JSON.stringify(outData('注文', [{ id: 'r1', text: 'A-001' }], { viewMode: 'database' }), null, 2));
    ledger(note, ['orders', 'products'], [{ id: 'orders', title: '注文' }, { id: 'products', title: '商品' }]);
    return { root, note, products, orders, url: (id: string) => L.buildOutLink(name, id) };
}

// ────────────────────────────────────────────
// 正典（outliner-dblink-host）
// ────────────────────────────────────────────

test.describe('DBL-AC-2 正典: 相手のノードの一覧・stamp・見つからない', () => {
    test('DBL-AC-2 resolveDbLinkTargets: ツリーの順・深さで相手のノード（文字はマーカーのまま・木から外れた node は出さない）。同じ中身なら unchanged、変われば新しい stamp と一覧', () => {
        const D = dbl();
        const n = makeNote();
        // 木から外れた node（画面に出ない）と長い文字
        const data = JSON.parse(fs.readFileSync(n.products, 'utf8'));
        data.nodes.orphan = { ...data.nodes.p2, id: 'orphan', text: '外れた' };
        data.nodes.p2.text = 'み'.repeat(500);
        fs.writeFileSync(n.products, JSON.stringify(data, null, 2));
        const [r] = D.resolveDbLinkTargets([n.note], [n.url('products')]);
        expect(r).toMatchObject({ url: n.url('products'), missing: false, title: '商品' });
        expect(r.self).toBeUndefined();
        expect(r.stamp).toMatch(/^[0-9a-f]{40}$/);
        expect(r.nodes.map((x: any) => [x.id, x.depth])).toEqual([['p1', 0], ['p1a', 1], ['p1b', 1], ['p1b1', 2], ['p2', 0], ['p3', 0]]);
        expect(r.nodes.find((x: any) => x.id === 'p3').text).toBe('**太字**の梨');
        expect(r.nodes.find((x: any) => x.id === 'p2').text).toBe('み'.repeat(D.DBLINK_MAX_TEXT_CHARS));
        // 覚えた stamp と同じ → 一覧を送らない（parse もしない — 名前も webview が持っている）
        const [same] = D.resolveDbLinkTargets([n.note], [n.url('products')], { known: { [n.url('products')]: r.stamp } });
        expect(same).toEqual({ url: n.url('products'), missing: false, stamp: r.stamp, unchanged: true });
        // stamp は parse の前に比べる（確かめ直しで大きな相手を parse して host を止めない）: parse できない文字でも、覚えた stamp と
        // 同じなら「同じ」と答える（webview は読めた答えの stamp しか持たないので、実際には読めた中身と同じ文字のとき）
        const raw = 'not json — but its hash is known';
        put(path.join(n.note, 'hashed.out'), raw);
        const sha = require('crypto').createHash('sha1').update(raw).digest('hex');
        expect(D.resolveDbLinkTargets([n.note], [n.url('hashed')], { known: { [n.url('hashed')]: sha } })[0]).toEqual({ url: n.url('hashed'), missing: false, stamp: sha, unchanged: true });
        expect(D.resolveDbLinkTargets([n.note], [n.url('hashed')])[0]).toEqual({ url: n.url('hashed'), missing: true, reason: 'unreadable' });
        // 中身が変わった → 新しい stamp と一覧
        data.nodes.p3.text = '梨';
        fs.writeFileSync(n.products, JSON.stringify(data, null, 2));
        const [changed] = D.resolveDbLinkTargets([n.note], [n.url('products')], { known: { [n.url('products')]: r.stamp } });
        expect(changed.unchanged).toBeUndefined();
        expect(changed.stamp).not.toBe(r.stamp);
        expect(changed.nodes.find((x: any) => x.id === 'p3').text).toBe('梨');
    });

    test('DBL-AC-2 resolveDbLinkTargets: 相手が無い・壊れた・形の違う / note の外へ出るリンク・知らない note・大きすぎる → missing（頼んだ順・数のまま）', () => {
        const D = dbl();
        const n = makeNote();
        put(path.join(n.note, 'broken.out'), '{ "nodes": ');
        put(path.join(n.note, 'array.out'), '[]');
        put(path.join(n.note, 'nonodes.out'), '{"version":1,"rootIds":[]}');
        // 大きすぎる .out（中身は読まない — sparse に伸ばすだけ）
        const big = path.join(n.note, 'big.out');
        fs.writeFileSync(big, '{}');
        fs.truncateSync(big, D.DBLINK_MAX_TARGET_BYTES + 1);
        put(path.join(n.root, 'secret.out'), JSON.stringify(outData('秘密', [{ id: 's1', text: '外のファイル' }])));
        const urls = [
            n.url('gone'),
            n.url('broken'),
            n.url('array'),
            n.url('nonodes'),
            n.url('big'),
            L.buildNodeLink('shop', 'products', 'p1'),     // node のリンクは列の相手にならない
            L.buildMdLink('shop', 'products'),
            'fractal://note/shop/..%2Fsecret',              // note の外へ出る id
            'javascript:alert(1)',
            L.buildOutLink('other-note', 'products'),       // 登録していない note
            n.url('products'),
            n.url('products'),                              // 同じリンクが 2 つでも 1 つずつ答える
        ];
        const res = D.resolveDbLinkTargets([n.note], urls);
        expect(res.map((r: any) => [r.url, r.missing, r.reason ?? null])).toEqual([
            [urls[0], true, 'not-found'],
            [urls[1], true, 'unreadable'],
            [urls[2], true, 'unreadable'],
            [urls[3], true, 'unreadable'],
            [urls[4], true, 'too-large'],
            [urls[5], true, 'invalid-link'],
            [urls[6], true, 'invalid-link'],
            [urls[7], true, 'invalid-link'],
            [urls[8], true, 'invalid-link'],
            [urls[9], true, 'not-found'],
            [urls[10], false, null],
            [urls[11], false, null],
        ]);
        for (const r of res.filter((x: any) => x.missing)) { expect(r.nodes).toBeUndefined(); }
        // 一度に引く数の上限（webview の不具合で host を止めない）
        const many = Array.from({ length: D.DBLINK_MAX_TARGETS + 5 }, () => n.url('products'));
        expect(D.resolveDbLinkTargets([n.note], many)).toHaveLength(D.DBLINK_MAX_TARGETS);
    });

    test('DBL-AC-2 resolveDbLinkTargets: 頼んだ outliner 自身が相手なら self（一覧を送らない）。note を symlink の別名で登録していても同じファイルなら self', () => {
        const D = dbl();
        const n = makeNote();
        const [self, other] = D.resolveDbLinkTargets([n.note], [n.url('orders'), n.url('products')], { selfPath: n.orders });
        expect(self).toEqual({ url: n.url('orders'), missing: false, self: true });
        expect(other.self).toBeUndefined();
        expect(other.nodes.length).toBe(6);
        if (process.platform !== 'win32') {
            const aliasRoot = tmp('dblh-alias-');
            const alias = path.join(aliasRoot, 'shop');
            fs.symlinkSync(n.note, alias);
            const [s2] = D.resolveDbLinkTargets([alias], [n.url('orders')], { selfPath: n.orders });
            expect(s2.self).toBe(true);
        }
    });

    test('DBL-AC-2 listDbLinkCandidates: ツリーの順（フォルダの中も）の .out のうち、リンクが解けて読めるものだけ。自分に印。md・canvas・壊れた・実体の無い項目は出さない', () => {
        const D = dbl();
        const root = tmp('dblh-cand-');
        const note = path.join(root, 'plan');
        put(path.join(note, 'o1.out'), JSON.stringify(outData('一番目', [{ id: 'a', text: 'a' }])));
        put(path.join(note, 'o2.out'), JSON.stringify(outData('', [{ id: 'b', text: 'b' }])));   // title が空 → 台帳の名前
        put(path.join(note, 'broken.out'), 'not json');
        put(path.join(note, 'cut.out'), '{"version":1,"nodes":{"a":');   // 書いている途中で切れた（末尾が '}' でない）
        put(path.join(note, 'odd.out'), '{ "version": 1, garbage }');   // 先頭・末尾は .out の形（中身は parse しない — 列を描くときに「見つかりません」）
        put(path.join(note, 'm1.md'), '# md');
        put(path.join(note, 'cv1.canvas'), '{}');
        ledger(note, ['fold', 'o1', 'm1', 'cv1', 'broken', 'cut', 'odd', 'ghost'], [
            { id: 'fold', type: 'folder', title: 'フォルダ', childIds: ['o2'] },
            { id: 'o1', title: '台帳の一番目' },
            { id: 'o2', ext: 'out', title: '二番目' },
            { id: 'm1', ext: 'md' },
            { id: 'cv1', ext: 'canvas' },
            { id: 'broken' },
            { id: 'cut' },
            { id: 'odd', title: '形だけ' },
            { id: 'ghost' },
        ]);
        // 名前は台帳（ツリー）の名前（.out の title は保存のたびに台帳へ写る — 候補を出すために .out を parse しない）
        const got = D.listDbLinkCandidates(note, [note], { selfPath: path.join(note, 'o1.out') });
        expect(got).toEqual([
            { url: L.buildOutLink('plan', 'o2'), title: '二番目', self: false },
            { url: L.buildOutLink('plan', 'o1'), title: '台帳の一番目', self: true },
            { url: L.buildOutLink('plan', 'odd'), title: '形だけ', self: false },
        ]);
        expect(D.resolveDbLinkTargets([note], [L.buildOutLink('plan', 'odd')])[0]).toEqual({ url: L.buildOutLink('plan', 'odd'), missing: true, reason: 'unreadable' });
        // 大きすぎる .out も候補に出さない（中身は読まない — sparse に伸ばすだけ）
        fs.writeFileSync(path.join(note, 'odd.out'), '{}');
        fs.truncateSync(path.join(note, 'odd.out'), D.DBLINK_MAX_TARGET_BYTES + 1);
        expect(D.listDbLinkCandidates(note, [note]).map((c: any) => c.title)).toEqual(['二番目', '台帳の一番目']);
        // 今の構造（Notes は NotesFileManager の構造）を台帳として使える
        const only = D.listDbLinkCandidates(note, [note], { structure: { version: 1, rootIds: ['o1'], items: { o1: { type: 'file', id: 'o1', title: 'x' } } } });
        expect(only.map((c: any) => c.url)).toEqual([L.buildOutLink('plan', 'o1')]);
        // 同じ名前のほかの note が先に登録されている → このリンクはそちらに解ける = 参照が切れているので出さない
        const other = path.join(tmp('dblh-cand2-'), 'plan');
        put(path.join(other, 'o9.out'), JSON.stringify(outData('別', [])));
        ledger(other, ['o9'], [{ id: 'o9' }]);
        expect(D.listDbLinkCandidates(note, [other, note])).toEqual([]);
        // note の外（登録していない）からは解けない
        expect(D.listDbLinkCandidates(note, [])).toEqual([]);
    });

    test('DBL-AC-2 dbLinkUrlOf: note の直下の .out だけを In-App リンクにする（watcher が変わったファイルを知らせる url）', () => {
        const D = dbl();
        const n = makeNote();
        expect(D.dbLinkUrlOf(n.note, n.products)).toBe(n.url('products'));
        expect(D.dbLinkUrlOf(n.note, path.join(n.note, 'files', 'x.out'))).toBeNull();
        expect(D.dbLinkUrlOf(n.note, path.join(n.note, 'memo.md'))).toBeNull();
        expect(D.noteFolderOfOut([n.note], n.orders)).toBe(n.note);
        expect(D.noteFolderOfOut([n.note], path.join(n.root, 'outside.out'))).toBeNull();
        expect(D.dbLinkNoteFolderOf([n.note], n.url('products'))).toBe(n.note);
        expect(D.dbLinkNoteFolderOf([n.note], L.buildNodeLink('shop', 'products', 'p1'))).toBeNull();
    });
});

// spec 20261211-1033-db-relations-two-way D6 で替わった: 写した .out（Duplicate・別の note への移動）の DB リンク列は、自分自身を相手にした
// 列も含めて「つながりの切れた列」になる（組は写さない）。前の retargetSelfDbLinkColumns（写した先を指すように付け替える）はやめた —
// 正典は outline-relations の disconnectCopiedDbLinkColumns（新しい形の詳しい確かめは test/unit/outliner-db-relations.spec.ts の DBR-AC-1 D6）
test.describe('DBL-AC-2 複製・別の note への移動: 写した先の DB リンク列はつながりの切れた列（20261211-1033 D6）', () => {
    test('DBL-AC-2 disconnectCopiedDbLinkColumns: DB リンク列のつながり（relation・side）と古い形の target・セルの id を外す（列そのもの・ほかの列・ほかのセルはそのまま）', () => {
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        const Rl = require('../../src/shared/outline-relations');
        const data: any = {
            columns: [
                { id: 'col_outliner', type: 'outliner', name: 'Outline', width: 200 },
                { id: 'c_self', type: 'dblink', name: '関連', width: 200, target: L.buildOutLink('shop', 'orders') },
                { id: 'c_rel', type: 'dblink', name: '品目', width: 200, relation: 'rel1', side: 'b', hidden: true },
                { id: 'c_text', type: 'text', name: 'メモ', width: 100, target: L.buildOutLink('shop', 'orders') },
            ],
            nodes: { r1: { id: 'r1', columnValues: { c_self: ['r1'], c_text: 'x' } } },
        };
        expect(Rl.disconnectCopiedDbLinkColumns(data)).toBe(true);
        expect(data.columns).toEqual([
            { id: 'col_outliner', type: 'outliner', name: 'Outline', width: 200 },
            { id: 'c_self', type: 'dblink', name: '関連', width: 200 },
            { id: 'c_rel', type: 'dblink', name: '品目', width: 200, hidden: true },
            { id: 'c_text', type: 'text', name: 'メモ', width: 100, target: L.buildOutLink('shop', 'orders') },
        ]);
        expect(data.nodes.r1.columnValues).toEqual({ c_text: 'x' });
        // もう外した / 列が無い → false
        expect(Rl.disconnectCopiedDbLinkColumns(data)).toBe(false);
        expect(Rl.disconnectCopiedDbLinkColumns({ nodes: {} })).toBe(false);
    });

    test('DBL-AC-2 Duplicate（ツリー・MCP の fractal_tree duplicate の正典 duplicateTreeItemEntity）と別の note への移動（moveFileItemToOtherNote）: 写した先の DB リンク列はつながりの切れた列（target・セルの id を写さない）。元はそのまま', async () => {
        const h = makeHost();
        try {
            const ops = h.load('../../src/shared/notes-ops-core');
            const { NotesFileManager } = h.load('../../src/shared/notes-file-manager');
            const n = makeNote();
            const data = JSON.parse(fs.readFileSync(n.orders, 'utf8'));
            data.columns = [
                { id: 'col_outliner', type: 'outliner', name: 'Outline', width: 200 },
                { id: 'c_self', type: 'dblink', name: '関連', width: 200, target: n.url('orders') },
                { id: 'c_prod', type: 'dblink', name: '品目', width: 200, target: n.url('products') },
            ];
            data.nodes.r1.columnValues = { c_self: ['r1'], c_prod: ['p2'] };
            fs.writeFileSync(n.orders, JSON.stringify(data, null, 2));
            const fm = new NotesFileManager(n.note);
            fm.loadStructure();
            const dupId: string = ops.duplicateTreeItemEntity(fm, 'orders');
            expect(dupId).toBeTruthy();
            const dup = JSON.parse(fs.readFileSync(path.join(n.note, `${dupId}.out`), 'utf8'));
            expect(dup.columns.map((c: any) => [c.id, c.target])).toEqual([['col_outliner', undefined], ['c_self', undefined], ['c_prod', undefined]]);
            expect(dup.nodes.r1.columnValues).toEqual({});
            const orig = JSON.parse(fs.readFileSync(n.orders, 'utf8'));
            expect(orig.columns[1].target).toBe(n.url('orders'));   // 元はそのまま
            expect(orig.nodes.r1.columnValues).toEqual({ c_self: ['r1'], c_prod: ['p2'] });
            // 複製を別の note へ移動 → 移した先も切れた列のまま
            const dst = path.join(n.root, 'shop2');
            ledger(dst, [], []);
            const movedId: string = await fm.moveFileItemToOtherNote(dupId, dst);
            expect(movedId).toBeTruthy();
            const moved = JSON.parse(fs.readFileSync(path.join(dst, `${movedId}.out`), 'utf8'));
            expect(moved.columns.map((c: any) => [c.id, c.target])).toEqual([['col_outliner', undefined], ['c_self', undefined], ['c_prod', undefined]]);
            expect(moved.nodes.r1.columnValues).toEqual({});
            // 開いていない元（古い形 — セルがそのつながりの唯一の写し）を別の note へ移動: 古い形の列とセルは残し、自分自身を指す列だけ移した先の
            // .out を指す（前の版の retargetSelfDbLinkColumns と同じ — 移した先で開けば D7 で移る。ほかの相手の列は古い形のまま読むだけ）。
            // レビューで替えた: 前は移動でも target とセルを外していた（元はゴミ箱へ行くので DB リンクが黙って消えた）
            const movedOrig: string = await fm.moveFileItemToOtherNote('orders', dst);
            const mo = JSON.parse(fs.readFileSync(path.join(dst, `${movedOrig}.out`), 'utf8'));
            expect(mo.columns.map((c: any) => [c.id, c.target])).toEqual([['col_outliner', undefined], ['c_self', L.buildOutLink('shop2', movedOrig)], ['c_prod', n.url('products')]]);
            expect(mo.nodes.r1.columnValues).toEqual({ c_self: ['r1'], c_prod: ['p2'] });
        } finally { h.dispose(); }
    });

    test('DBR-AC-1 D6 disconnectCopiedDbLinkColumns の move（DBL-AC-2）: 古い形の列は target とセルを残し、自分自身（元の note の元の .out）を指す列だけ移した先へ。新しい形の列はつながりを外す', () => {
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        const Rl = require('../../src/shared/outline-relations');
        const data: any = {
            columns: [
                { id: 'c_self', type: 'dblink', name: '関連', width: 200, target: L.buildOutLink('shop', 'orders') },
                { id: 'c_other_note', type: 'dblink', name: '別の note の同じ id', width: 200, target: L.buildOutLink('other', 'orders') },
                { id: 'c_node', type: 'dblink', name: 'node のリンク', width: 200, target: L.buildNodeLink('shop', 'orders', 'r1') },
                { id: 'c_prod', type: 'dblink', name: '品目', width: 200, target: L.buildOutLink('shop', 'products') },
                { id: 'c_rel', type: 'dblink', name: '新しい形', width: 200, relation: 'rel1', side: 'a' },
            ],
            nodes: { r1: { id: 'r1', columnValues: { c_self: ['r1'], c_prod: ['p2'] } } },
        };
        const move = { from: { noteFolder: '/x/shop', outId: 'orders' }, to: { noteFolder: '/y/shop2', outId: 'orders-1' } };
        expect(Rl.disconnectCopiedDbLinkColumns(data, { move })).toBe(true);
        expect(data.columns.map((c: any) => [c.id, c.target, c.relation, c.side])).toEqual([
            ['c_self', L.buildOutLink('shop2', 'orders-1'), undefined, undefined],
            ['c_other_note', L.buildOutLink('other', 'orders'), undefined, undefined],
            ['c_node', L.buildNodeLink('shop', 'orders', 'r1'), undefined, undefined],
            ['c_prod', L.buildOutLink('shop', 'products'), undefined, undefined],
            ['c_rel', undefined, undefined, undefined],
        ]);
        expect(data.nodes.r1.columnValues).toEqual({ c_self: ['r1'], c_prod: ['p2'] });
        expect(Rl.disconnectCopiedDbLinkColumns(data, { move })).toBe(false);
    });
});

// ────────────────────────────────────────────
// 配線: Notes（handleNotesMessage）・VS Code 単体（OutlinerProvider）・watcher（両方の provider）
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
        onDidChangeViewState: () => D,
        reveal: () => undefined,
        dispose: () => { while (disposers.length > 0) { try { disposers.shift()!(); } catch { /* 後片付けは続ける */ } } },
    };
    return {
        panel, posted,
        send: async (m: Msg) => {
            if (!onMessage) { throw new Error('webview の message handler が登録されていない'); }
            await onMessage(m);
        },
        dispose: () => panel.dispose(),
    };
}

function purgeSrc(): void {
    for (const k of Object.keys(require.cache)) { if (k.startsWith(SRC_PREFIX)) { delete require.cache[k]; } }
}

interface WatcherRec { base: string; pattern: string; change: Array<(u: any) => void>; create: Array<(u: any) => void>; del: Array<(u: any) => void> }

/** provider を vscode の stub で起動する（outliner-image-drop-host.spec.ts の makeHost と同じ組み方。watcher は張られた listener を覚える） */
function makeHost() {
    const D = { dispose: () => undefined };
    const uri = (p: string) => ({ fsPath: p, path: p, scheme: 'file', toString: () => url.pathToFileURL(p).href });
    const h: any = { warnings: [] as string[], nextPanel: null as FakePanel | null, cleanups: [] as Array<() => void>, watchers: [] as WatcherRec[] };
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
            createFileSystemWatcher: watcher,
            getWorkspaceFolder: () => undefined, workspaceFolders: undefined,
            openTextDocument: async (u: { fsPath: string }) => ({
                uri: u, fileName: u.fsPath, isClosed: false, isDirty: false, lineCount: 1,
                getText: () => fs.readFileSync(u.fsPath, 'utf8'), save: async () => true,
            }),
            applyEdit: async () => true,
            fs: {
                readFile: async (u: { fsPath: string }) => fs.readFileSync(u.fsPath),
                writeFile: async (u: { fsPath: string }, b: Uint8Array) => { fs.writeFileSync(u.fsPath, b); },
                delete: async (u: { fsPath: string }, o?: { recursive?: boolean }) => { fs.rmSync(u.fsPath, { recursive: !!o?.recursive, force: true }); },
                stat: async (u: { fsPath: string }) => {
                    const st = fs.statSync(u.fsPath);
                    return { size: st.size, type: st.isDirectory() ? 2 : 1, mtime: st.mtimeMs, ctime: st.ctimeMs };
                },
            },
        },
        window: {
            showWarningMessage: (m: unknown) => { h.warnings.push(String(m)); return Promise.resolve(undefined); },
            showErrorMessage: () => Promise.resolve(undefined),
            showInformationMessage: () => Promise.resolve(undefined),
            showOpenDialog: async () => undefined,
            showQuickPick: async () => undefined,
            showInputBox: async () => undefined,
            createWebviewPanel: () => {
                if (!h.nextPanel) { throw new Error('nextPanel が無い'); }
                return h.nextPanel.panel;
            },
            withProgress: async (_o: unknown, task: (p: unknown, t: unknown) => unknown) =>
                task({ report: () => undefined }, { isCancellationRequested: false, onCancellationRequested: () => D }),
            createOutputChannel: () => ({ appendLine: () => undefined, show: () => undefined, dispose: () => undefined }),
            registerCustomEditorProvider: () => D,
            activeTextEditor: undefined,
            tabGroups: { all: [] },
        },
        commands: { executeCommand: async () => undefined, registerCommand: () => D },
        env: {
            appName: 'Visual Studio Code', language: 'en', remoteName: undefined,
            clipboard: { writeText: async () => undefined, readText: async () => '' }, openExternal: async () => true,
        },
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
        ThemeIcon: class { /* stub */ }, ThemeColor: class { /* stub */ }, TreeItem: class { /* stub */ },
        TreeItemCollapsibleState: { None: 0, Collapsed: 1, Expanded: 2 },
        extensions: { getExtension: () => undefined },
    };
    h.context = {
        extensionUri: uri(ROOT), extensionPath: ROOT,
        globalStorageUri: uri(tmp('dblh-storage-')),
        globalState: { get: (_k: string, d?: unknown) => d, update: async () => undefined, keys: () => [] },
        workspaceState: { get: (_k: string, d?: unknown) => d, update: async () => undefined },
        subscriptions: [],
    };
    const stubs: Record<string, unknown> = {
        './outlinerWebviewContent': {
            getOutlinerWebviewContent: () => '<html></html>', getBrokenOutlinerHtml: () => '<html></html>',
            classifyOutlinerContent: () => ({ kind: 'ok' }),
        },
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
        lineCount: 1,
        positionAt: () => ({ line: 0, character: 0 }),
        save: async () => true,
    };
}

/** note の直下の *.out の watcher（RelativePattern(note, '*.out')） */
function outWatchers(h: any, note: string): WatcherRec[] {
    return (h.watchers as WatcherRec[]).filter((w) => w.pattern === '*.out' && path.resolve(w.base) === path.resolve(note));
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

test.describe('DBL-AC-2 配線: Notes・VS Code 単体の .out・watcher', () => {
    test('DBL-AC-2 Notes の handleNotesMessage: 候補（outlinerDbLinkCandidates）と一覧（outlinerDbLinkResolve）を正典で返す（requestId・selfPath を渡す）', async () => {
        const h = makeHost();
        try {
            const { NotesFileManager } = h.load('../../src/shared/notes-file-manager');
            const mh = h.load('../../src/shared/notes-message-handler');
            const D = h.load('../../src/shared/outliner-dblink-host');
            const note = path.join(tmp('dblh-notes-'), 'shop');
            fs.mkdirSync(note, { recursive: true });
            const fm = new NotesFileManager(note);
            fm.loadStructure();
            const ordersPath: string = fm.createFile('注文', null, null);
            const productsPath: string = fm.createFile('商品', null, null);
            fs.writeFileSync(productsPath, JSON.stringify(outData('商品', PRODUCTS), null, 2));
            fm.openFile(ordersPath);
            const sent: Msg[] = [];
            const sender = { postMessage: (m: unknown) => { sent.push(JSON.parse(JSON.stringify(m))); } };
            const platform = { getAllNoteFolders: () => [note] };
            await mh.handleNotesMessage({ type: 'outlinerDbLinkCandidates', requestId: 'c1', selfPath: ordersPath }, fm, sender, platform);
            expect(sent).toHaveLength(1);
            expect(sent[0]).toMatchObject({ type: 'outlinerDbLinkCandidatesResult', requestId: 'c1', inNote: true });
            expect(sent[0].candidates).toEqual(D.listDbLinkCandidates(note, [note], { structure: fm.getStructure(), selfPath: ordersPath }));
            expect(sent[0].candidates.map((c: any) => [c.title, c.self]).sort()).toEqual([['商品', false], ['注文', true]]);
            const pUrl = D.dbLinkUrlOf(note, productsPath);
            const oUrl = D.dbLinkUrlOf(note, ordersPath);
            await mh.handleNotesMessage({ type: 'outlinerDbLinkResolve', requestId: 'r1', urls: [pUrl, oUrl], known: {}, selfPath: ordersPath }, fm, sender, platform);
            expect(sent[1]).toMatchObject({ type: 'outlinerDbLinkResolved', requestId: 'r1' });
            expect(sent[1].results).toEqual(D.resolveDbLinkTargets([note], [pUrl, oUrl], { selfPath: ordersPath }));
            expect(sent[1].results[1]).toEqual({ url: oUrl, missing: false, self: true });
        } finally { h.dispose(); }
    });

    test('DBL-AC-2 VS Code 単体の .out（OutlinerProvider）: 同じ関数で答え（自分自身は document）、相手の note の *.out が変わると outlinerDbLinkChanged を送る。note の外の .out は候補なし', async () => {
        const h = makeHost();
        try {
            const n = makeNote();
            const D = h.load('../../src/shared/outliner-dblink-host');
            const { OutlinerProvider } = h.load('../../src/outlinerProvider');
            const fp = makeFakePanel();
            await new OutlinerProvider(h.context, { getNoteFolders: () => [n.note] }).resolveCustomTextEditor(makeDoc(h, n.orders), fp.panel, {});
            h.cleanups.push(() => fp.dispose());
            expect(outWatchers(h, n.note)).toHaveLength(0);   // 相手を引くまでは張らない
            await fp.send({ type: 'outlinerDbLinkCandidates', requestId: 'c1', selfPath: '/somewhere/else.out' });
            const cand = fp.posted.find((m) => m.type === 'outlinerDbLinkCandidatesResult');
            expect(cand).toMatchObject({ requestId: 'c1', inNote: true });
            // 自分自身は webview が言う path でなく document で決める
            expect(cand!.candidates).toEqual([
                { url: n.url('orders'), title: '注文', self: true },
                { url: n.url('products'), title: '商品', self: false },
            ]);
            await fp.send({ type: 'outlinerDbLinkResolve', requestId: 'r1', urls: [n.url('products'), n.url('orders')], known: {}, selfPath: null });
            const res = fp.posted.find((m) => m.type === 'outlinerDbLinkResolved');
            expect(res!.requestId).toBe('r1');
            expect(res!.results).toEqual(D.resolveDbLinkTargets([n.note], [n.url('products'), n.url('orders')], { selfPath: n.orders }));
            // 相手を引いた note の *.out を見張る（1 つだけ）。変わった・できた・消えた → outlinerDbLinkChanged（url は正典 dbLinkUrlOf）
            const ws = outWatchers(h, n.note);
            expect(ws).toHaveLength(1);
            await fp.send({ type: 'outlinerDbLinkResolve', requestId: 'r2', urls: [n.url('products')], known: {} });
            expect(outWatchers(h, n.note)).toHaveLength(1);
            for (const fire of [ws[0].change, ws[0].create, ws[0].del]) {
                expect(fire.length).toBeGreaterThan(0);
                fire.forEach((cb) => cb(h.vscode.Uri.file(n.products)));
            }
            ws[0].change.forEach((cb) => cb(h.vscode.Uri.file(path.join(n.note, 'notes.md'))));   // .out でない
            await sleep(300);
            const changed = fp.posted.filter((m) => m.type === 'outlinerDbLinkChanged');
            expect(changed).toEqual([1, 2, 3].map(() => ({ type: 'outlinerDbLinkChanged', urls: [n.url('products')] })));
            // note の外の .out: 候補なし（inNote false）
            const outside = path.join(n.root, 'loose.out');
            put(outside, JSON.stringify(outData('外', [])));
            const fp2 = makeFakePanel();
            await new OutlinerProvider(h.context, { getNoteFolders: () => [n.note] }).resolveCustomTextEditor(makeDoc(h, outside), fp2.panel, {});
            h.cleanups.push(() => fp2.dispose());
            await fp2.send({ type: 'outlinerDbLinkCandidates', requestId: 'c2' });
            expect(fp2.posted.find((m) => m.type === 'outlinerDbLinkCandidatesResult')).toEqual({ type: 'outlinerDbLinkCandidatesResult', requestId: 'c2', candidates: [], inNote: false });
            // 登録した note が無い（getNoteFolders を渡さない旧い呼び方）でも落ちない
            const fp3 = makeFakePanel();
            await new OutlinerProvider(h.context).resolveCustomTextEditor(makeDoc(h, n.orders), fp3.panel, {});
            h.cleanups.push(() => fp3.dispose());
            await fp3.send({ type: 'outlinerDbLinkResolve', requestId: 'r3', urls: [n.url('products')], known: {} });
            expect(fp3.posted.find((m) => m.type === 'outlinerDbLinkResolved')!.results).toEqual([{ url: n.url('products'), missing: true, reason: 'not-found' }]);
        } finally { h.dispose(); }
    });

    test('DBL-AC-2 VS Code 単体の .out の webview にも In-App リンクの正典（window.InAppLinkUtils）を載せる（自分自身が相手の列を決める — 切り取り・貼り付けの付け替え）', () => {
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        const Module = require('module');
        const origLoad = Module._load;
        const vscodeStub: any = {
            Uri: {
                file: (p: string) => ({ fsPath: p, scheme: 'file', path: p, toString: () => 'file://' + p }),
                joinPath: (base: any, ...parts: string[]) => ({ fsPath: path.join(base.fsPath, ...parts) }),
            },
            env: { openExternal: () => Promise.resolve(true), language: 'en' },
            workspace: { getConfiguration: () => ({ get: () => undefined }) },
            window: {},
            ExtensionMode: { Production: 1, Development: 2, Test: 3 },
        };
        purgeSrc();
        Module._load = function (request: string, ...rest: unknown[]) {
            if (request === 'vscode') { return vscodeStub; }
            return origLoad.call(this, request, ...rest);
        };
        try {
            // eslint-disable-next-line @typescript-eslint/no-var-requires
            const outliner = require(path.join(ROOT, 'src', 'outlinerWebviewContent'));
            const webviewStub = { cspSource: 'vscode-webview://test', asWebviewUri: (u: any) => ({ toString: () => 'vscode-webview://res' + (u?.fsPath || '') }) } as any;
            const extUri = { fsPath: ROOT, scheme: 'file', path: ROOT, toString: () => 'file://' + ROOT } as any;
            const html: string = outliner.getOutlinerWebviewContent(webviewStub, extUri, '{"rootIds":[],"nodes":{}}', { theme: 'light', fontSize: 14, webviewMessages: {} });
            // 定義マーカー（counterfactual: outlinerWebviewContent.ts の inline 登録を外すと RED）。outliner.js より前に載る
            const at = html.indexOf('window.InAppLinkUtils = _api');
            expect(at, 'outlinerWebviewContent に inapp-link-utils.js が inline されていない').toBeGreaterThan(0);
            expect(at).toBeLessThan(html.indexOf('function dbLinkOwnUrl()'));
        } finally {
            Module._load = origLoad;
            purgeSrc();
        }
    });

    test('DBL-AC-2 Notes の provider（notesEditorProvider）: note の *.out の watcher が、変わった・できた・消えた .out の In-App リンクを outlinerDbLinkChanged で送る', async () => {
        const h = makeHost();
        try {
            const note = path.join(tmp('dblh-nep-'), 'shop');
            fs.mkdirSync(note, { recursive: true });
            const { NotesEditorProvider } = h.load('../../src/notesEditorProvider');
            h.load('../../src/shared/flat-migrate');   // openNotesFolder は移行の判定を dynamic import で読む → 先に CJS の cache に
            const D = h.load('../../src/shared/outliner-dblink-host');
            const fp = makeFakePanel();
            h.nextPanel = fp;
            await new NotesEditorProvider(h.context).openNotesFolder(note);
            h.cleanups.push(() => fp.dispose());
            const ws = outWatchers(h, note);
            expect(ws).toHaveLength(1);
            const target = path.join(note, 'target.out');
            put(target, JSON.stringify(outData('相手', [])));
            fp.posted.length = 0;
            ws[0].change.forEach((cb) => cb(h.vscode.Uri.file(target)));
            ws[0].create.forEach((cb) => cb(h.vscode.Uri.file(target)));
            ws[0].del.forEach((cb) => cb(h.vscode.Uri.file(target)));
            await sleep(300);
            const changed = fp.posted.filter((m) => m.type === 'outlinerDbLinkChanged');
            expect(changed).toEqual([1, 2, 3].map(() => ({ type: 'outlinerDbLinkChanged', urls: [D.dbLinkUrlOf(note, target)] })));
        } finally { h.dispose(); }
    });
});

// ────────────────────────────────────────────
// DBL-AC-3: 1000 行・相手 10 個の表示にかかる時間（D3 — 200ms を超えたら報告して止める）
// ────────────────────────────────────────────

const TARGETS = 10;
const ROWS = 1000;
const NODES_PER_TARGET = 1000;   // 200 の親 × 子 4 つ（深さ 0 / 1）
const LIMIT_MS = 200;

/** 10 個の相手の .out（それぞれ 1000 ノード）を作り、その In-App リンクと node の id を返す */
function buildTargets(note: string, folderName: string) {
    const urls: string[] = [];
    const idsOf: string[][] = [];
    for (let k = 0; k < TARGETS; k++) {
        const rows: Row[] = [];
        const ids: string[] = [];
        for (let p = 0; p < NODES_PER_TARGET / 5; p++) {
            const kids: Row[] = [];
            for (let c = 0; c < 4; c++) { kids.push({ id: `t${k}n${p}c${c}`, text: `品目 ${k}-${p}-${c} の名前` }); ids.push(`t${k}n${p}c${c}`); }
            rows.push({ id: `t${k}n${p}`, text: `分類 ${k}-${p}`, children: kids });
            ids.push(`t${k}n${p}`);
        }
        put(path.join(note, `target${k}.out`), JSON.stringify(outData(`相手 ${k}`, rows), null, 2));
        urls.push(L.buildOutLink(folderName, `target${k}`));
        idsOf.push(ids);
    }
    return { urls, idsOf };
}

/**
 * 1000 行の注文の .out。linkCols 本の DB リンク列（列 k の相手は target k）。各セルに 1 つ（10 行に 1 行は 2 つ）の相手のノード。
 * spec 20261211-1033-db-relations-two-way（D1）で替えた: 列はつながりの列（relation・side）で、組は outline.relations（relations を返す —
 * 呼ぶ側が note に書く）。.out のセルには持たない
 */
function buildOrders(urls: string[], idsOf: string[][], linkCols: number) {
    void urls;
    const columns: any[] = [{ id: 'col_outliner', type: 'outliner', name: 'Outline', width: 200 }];
    const relations: Record<string, any> = {};
    for (let k = 0; k < linkCols; k++) {
        columns.push({ id: `d${k}`, type: 'dblink', name: `リンク ${k}`, width: 160, relation: `rel${k}`, side: 'a' });
        relations[`rel${k}`] = { a: { outId: 'orders', columnId: `d${k}` }, b: { outId: `target${k}`, columnId: `d${k}_back` }, pairs: [] as any[] };
    }
    const rows: Row[] = [];
    for (let i = 0; i < ROWS; i++) { rows.push({ id: `r${i}`, text: `注文 ${i}` }); }
    const orders = outData('注文', rows, { columns });
    let chips = 0;
    for (let i = 0; i < ROWS; i++) {
        for (let k = 0; k < linkCols; k++) {
            const ai = (i * 7 + k) % idsOf[k].length;
            let bi = (i * 13 + 1) % idsOf[k].length;
            if (bi === ai) { bi = (bi + 1) % idsOf[k].length; }
            const ids = (i % 10 === 0) ? [idsOf[k][ai], idsOf[k][bi]] : [idsOf[k][ai]];
            for (const id of ids) { relations[`rel${k}`].pairs.push({ a: `r${i}`, b: id }); }
            chips += ids.length;
        }
    }
    return { orders, chips, relations };
}

const median = (xs: number[]) => { const s = xs.slice().sort((a, b) => a - b); return s[Math.floor(s.length / 2)]; };
const round1 = (x: number) => Math.round(x * 10) / 10;

/**
 * webview（本物の outliner.js — standalone-outliner.html）で 3 回測る: Outliner Mode で開いて Database Mode に切り替えた描画
 * （相手の答えはまだ無い = 「…」）→ host の答えを受けて DB リンクのセルを描き直す → 覚えた答えでの描き直し。比べる物差しとして、
 * DB リンクの列を同じ文字の text の列にした表の描画も測る。host の解決は本物の resolveDbLinkTargets（webview の頼みをそのまま渡す）
 */
async function measureWebview(page: any, D: any, note: string, ordersPath: string, orders: any, chips: number, urlsWanted: string[]) {
    const runs: Array<{ renderCold: number; apply: number; renderWarm: number; requests: number; urlsAsked: number }> = [];
    for (let run = 0; run < 3; run++) {
        await page.goto('/standalone-outliner.html');
        await page.waitForFunction(() => (window as any).__testApi?.ready);
        await page.evaluate(({ d, key }: any) => {
            const data = JSON.parse(JSON.stringify(d));
            data.viewMode = 'outliner';
            (window as any).__testApi.messages.length = 0;
            (window as any).__testApi.initOutliner(data, key);
        }, { d: orders, key: ordersPath });
        await page.waitForTimeout(150);
        // spec 20261211-1033: セルの値（組）は outline.relations から — 開いたときの頼みに本物の host の正典で答える（相手のノードの一覧はまだ）
        const relReq = await page.evaluate(() => (window as any).__testApi.messages.find((m: any) => m.type === 'outlinerDbRelations'));
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        const relReply = require('../../src/shared/outline-relations-host').handleRelationsMessage(relReq, { noteFolder: note, selfPath: ordersPath, folders: [note] });
        await page.evaluate((r: any) => { (window as any).__hostMessageHandler(r); (window as any).__testApi.messages.length = 0; }, relReply);
        const renderCold: number = await page.evaluate(() => {
            const tree = document.querySelector('.outliner-tree') as HTMLElement;
            const t0 = performance.now();
            (window as any).Outliner.setViewMode('database');
            void tree.offsetHeight;   // style / layout まで
            return performance.now() - t0;
        });
        await page.waitForFunction(() => (window as any).__testApi.messages.some((m: any) => m.type === 'outlinerDbLinkResolve'));
        const reqs: any[] = await page.evaluate(() => (window as any).__testApi.messages.filter((m: any) => m.type === 'outlinerDbLinkResolve'));
        expect(reqs).toHaveLength(1);   // 頼みは次の tick に 1 回にまとまる
        expect(reqs[0].urls.slice().sort()).toEqual(urlsWanted.slice().sort());
        const reply = { type: 'outlinerDbLinkResolved', requestId: reqs[0].requestId, results: D.resolveDbLinkTargets([note], reqs[0].urls, { known: reqs[0].known, selfPath: reqs[0].selfPath }) };
        const apply: number = await page.evaluate((r: any) => {
            const tree = document.querySelector('.outliner-tree') as HTMLElement;
            const t0 = performance.now();
            (window as any).__hostMessageHandler(r);
            void tree.offsetHeight;
            return performance.now() - t0;
        }, reply);
        const shown = await page.evaluate(() => ({
            chips: document.querySelectorAll('.outliner-tree > .outliner-cell-dblink .outliner-dblink-chip').length,
            pending: document.querySelectorAll('.outliner-dblink-chip.is-loading, .outliner-dblink-chip.is-missing').length,
            // 20261211-1033: ふつうのセルの chip は文字だけの span（× と文字の span はアクティブなセルだけ）
            first: (document.querySelector('.outliner-tree > .outliner-cell-dblink[data-node-id="r1"][data-col-id="d0"] .outliner-dblink-chip') as HTMLElement)?.textContent,
        }));
        expect(shown.chips).toBe(chips);
        expect(shown.pending).toBe(0);
        expect(shown.first).toMatch(/^(分類|品目) 0-/);
        const renderWarm: number = await page.evaluate(() => {
            const tree = document.querySelector('.outliner-tree') as HTMLElement;
            (window as any).Outliner.setViewMode('outliner');
            const t0 = performance.now();
            (window as any).Outliner.setViewMode('database');
            void tree.offsetHeight;
            return performance.now() - t0;
        });
        await page.waitForTimeout(50);
        const requests = await page.evaluate(() => (window as any).__testApi.messages.filter((m: any) => m.type === 'outlinerDbLinkResolve').length);
        runs.push({ renderCold, apply, renderWarm, requests, urlsAsked: reqs[0].urls.length });
    }
    const baseline: number[] = [];
    for (let run = 0; run < 3; run++) {
        await page.goto('/standalone-outliner.html');
        await page.waitForFunction(() => (window as any).__testApi?.ready);
        baseline.push(await page.evaluate(({ d }: any) => {
            const data = JSON.parse(JSON.stringify(d));
            data.viewMode = 'outliner';
            data.columns = data.columns.map((c: any) => (c.type === 'dblink' ? { id: c.id, type: 'text', name: c.name, width: c.width } : c));
            for (const id of Object.keys(data.nodes)) {
                const cv: Record<string, string> = {};
                for (const c of data.columns) { if (c.type === 'text') { cv[c.id] = `品目 ${c.id} の名前`; } }
                data.nodes[id].columnValues = cv;
            }
            (window as any).__testApi.initOutliner(data, 'base.out');
            const tree = document.querySelector('.outliner-tree') as HTMLElement;
            const t0 = performance.now();
            (window as any).Outliner.setViewMode('database');
            void tree.offsetHeight;
            return performance.now() - t0;
        }, { d: orders }));
    }
    return {
        renderColdMs: round1(median(runs.map((r) => r.renderCold))),
        applyMs: round1(median(runs.map((r) => r.apply))),
        renderWarmMs: round1(median(runs.map((r) => r.renderWarm))),
        baselineTextColumnsMs: round1(median(baseline)),
        requestsPerDisplay: runs[0].requests,
        targetsAskedPerDisplay: runs[0].urlsAsked,
        runs: runs.map((r) => ({ renderCold: round1(r.renderCold), apply: round1(r.apply), renderWarm: round1(r.renderWarm) })),
        baseline: baseline.map(round1),
    };
}

test('DBL-AC-3 1000 行・相手 10 個: host の解決と表示（webview の描画）の時間・相手を読む回数を測って記録する（200ms の判定は DBL_D3_ENFORCE=1 のとき — D3）', async ({ page }, testInfo) => {
    test.setTimeout(240000);
    const D = dbl();
    const root = tmp('dblh-d3-');
    const note = path.join(root, 'bench');
    fs.mkdirSync(note, { recursive: true });
    const { urls, idsOf } = buildTargets(note, 'bench');
    const ordersPath = path.join(note, 'orders.out');

    // host: 冷えた解決（覚えた stamp なし = 10 個を読んで平らにする）と、確かめ直し（覚えた stamp あり = 読んで hash だけ・一覧は送らない）
    const hostCold: number[] = [];
    const hostRevalidate: number[] = [];
    let cold: any[] = [];
    for (let i = 0; i < 5; i++) {
        const t0 = performance.now();
        cold = D.resolveDbLinkTargets([note], urls, { selfPath: ordersPath });
        hostCold.push(performance.now() - t0);
        const known: Record<string, string> = {};
        cold.forEach((r: any) => { known[r.url] = r.stamp; });
        const t1 = performance.now();
        const again = D.resolveDbLinkTargets([note], urls, { selfPath: ordersPath, known });
        hostRevalidate.push(performance.now() - t1);
        expect(again.every((r: any) => r.unchanged === true && r.nodes === undefined)).toBe(true);
    }
    expect(cold.every((r: any) => !r.missing && r.nodes.length === NODES_PER_TARGET)).toBe(true);
    const replyKB = Math.round(JSON.stringify({ type: 'outlinerDbLinkResolved', requestId: 'x', results: cold }).length / 1024);

    // D3 の条件: 1000 行 × DB リンク 10 列（相手 10 個）。組は outline.relations（20261211-1033 D1）
    const main = buildOrders(urls, idsOf, TARGETS);
    put(ordersPath, JSON.stringify(main.orders));
    put(path.join(note, 'outline.relations'), JSON.stringify({ version: 1, relations: main.relations }));
    const w = await measureWebview(page, D, note, ordersPath, main.orders, main.chips, urls);
    // 参考: 1000 行 × DB リンク 1 列（相手 1 個）— 列 1 本あたりの重さ
    const one = buildOrders(urls, idsOf, 1);
    put(path.join(note, 'outline.relations'), JSON.stringify({ version: 1, relations: one.relations }));
    const w1 = await measureWebview(page, D, note, ordersPath, one.orders, one.chips, [urls[0]]);

    const hostColdMs = round1(median(hostCold));
    const firstDisplayMs = round1(w.renderColdMs + hostColdMs + w.applyMs);   // 開いて全部の文字が出るまで（host ⇄ webview の転送は含まない）
    const record = {
        rows: ROWS, targets: TARGETS, nodesPerTarget: NODES_PER_TARGET, chips: main.chips, limitMs: LIMIT_MS,
        targetReadsPerDisplay: w.targetsAskedPerDisplay, requestsPerDisplay: w.requestsPerDisplay, replyKB,
        hostColdMs, hostRevalidateMs: round1(median(hostRevalidate)),
        renderColdMs: w.renderColdMs, applyMs: w.applyMs, firstDisplayMs, renderWarmMs: w.renderWarmMs,
        baselineTextColumnsMs: w.baselineTextColumnsMs,
        oneLinkColumn: { chips: one.chips, renderColdMs: w1.renderColdMs, applyMs: w1.applyMs, renderWarmMs: w1.renderWarmMs, baselineTextColumnMs: w1.baselineTextColumnsMs },
        detail: { runs: w.runs, baseline: w.baseline, hostCold: hostCold.map(round1), hostRevalidate: hostRevalidate.map(round1), oneLinkColumnRuns: w1.runs },
    };
    console.log('[DBL-AC-3]', JSON.stringify(record));
    testInfo.annotations.push({ type: 'DBL-AC-3', description: JSON.stringify(record) });
    await testInfo.attach('dbl-ac-3.json', { body: JSON.stringify(record, null, 2), contentType: 'application/json' });
    // 相手を読むのは表示 1 回につき相手ごとに 1 回（10 個を 1 回の頼みで）。覚えた答えでの描き直しは host に頼まない
    expect(record.targetReadsPerDisplay).toBe(TARGETS);
    expect(record.requestsPerDisplay).toBe(1);
    // D3: 200ms を超えたら（実装を足さずに）この数字を報告して止める。判定はユーザーが決めるまで DBL_D3_ENFORCE=1 のときだけ
    const over = firstDisplayMs > LIMIT_MS || record.renderWarmMs > LIMIT_MS;
    if (over) {
        testInfo.annotations.push({ type: 'D3-over-limit', description: `first display ${firstDisplayMs}ms / re-render with the cache ${record.renderWarmMs}ms > ${LIMIT_MS}ms` });
    }
    if (process.env.DBL_D3_ENFORCE === '1') {
        expect(firstDisplayMs, `first display (render + host + apply) ${JSON.stringify(record)}`).toBeLessThanOrEqual(LIMIT_MS);
        expect(record.renderWarmMs, `re-render with the cache ${JSON.stringify(record)}`).toBeLessThanOrEqual(LIMIT_MS);
    }
});
