/**
 * outliner-db-relations.spec.ts — DB リンク（双方向）の画面（spec 20261211-1033-db-relations-two-way — DBR-AC-2）
 *
 * AC-2: A のセルで B のノードを選ぶと B の逆向きの列に A のノードが出る（逆も）。開いていない側も開けば出る。相手のノードが消えると
 *       出なくなり、戻すとまた出る。列を消すとつながりごと消える。選んだセルのリンクで相手の行へ飛ぶ
 *
 * ハーネス: test/build-standalone-notes.js → test/html/standalone-notes.html（本番と同じ outliner.js・outline-relations-core.js）。
 * host は本物（Node 側の handleNotesMessage + NotesFileManager を一時フォルダの note に対して呼ぶ — mock は vscode だけ）。webview → host
 * の message は bridge が記録したもの（つながりの頼み・ノードの一覧の頼み・syncData・ファイルを開く）をそのまま host に渡し、host → webview は
 * __testApi.emitHostMessage で返す（outliner-db-link.spec.ts と同じ往復）。ファイルを替えるのは本番と同じ notesOpenFile。
 */
import { test, expect, Page } from '@playwright/test';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { webviewMessages as JA } from '../../src/i18n/locales/ja';

test.use({ locale: 'ja-JP' });

function loadHost(): any {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const Module = require('module'); const o = Module._load;
    Module._load = function (r: string) {
        if (r === 'vscode') { return { workspace: { getConfiguration: () => ({ get: () => undefined }), fs: { delete: async () => { throw new Error('no trash in test'); } } }, Uri: { file: (p: string) => ({ fsPath: p }), joinPath: () => ({}) }, commands: { executeCommand: () => {} }, window: { showErrorMessage: () => {}, showInformationMessage: () => {}, showWarningMessage: async () => undefined }, env: {}, ViewColumn: {}, EventEmitter: class {} }; }
        // eslint-disable-next-line prefer-rest-params
        return o.apply(this, arguments as any);
    };
    try {
        return {
            NotesFileManager: require('../../src/shared/notes-file-manager').NotesFileManager,
            mh: require('../../src/shared/notes-message-handler'),
            dbl: require('../../src/shared/outliner-dblink-host'),
            rel: require('../../src/shared/outline-relations'),
        };
    } finally { Module._load = o; }
}
const H = loadHost();
// eslint-disable-next-line @typescript-eslint/no-var-requires
const L = require('../../src/shared/inapp-link-utils.js');

const dirs: string[] = [];
test.afterAll(() => { for (const d of dirs) { try { fs.rmSync(d, { recursive: true, force: true }); } catch { /* noop */ } } });

type Row = { id: string; text: string; children?: Row[] };
/** .out の中身（node は正典 addNode と同じ欄 — L-20261109-new-out-node-format） */
function outData(title: string, rows: Row[], extra?: Record<string, unknown>): any {
    const nodes: Record<string, any> = {};
    const put = (r: Row, parentId: string | null): string => {
        nodes[r.id] = {
            id: r.id, parentId, children: [], text: r.text, tags: [], isPage: false, pageId: null,
            collapsed: false, checked: null, subtext: '', images: [], filePath: null,
        };
        nodes[r.id].children = (r.children || []).map((c) => put(c, r.id));
        return r.id;
    };
    const rootIds = rows.map((r) => put(r, null));
    return { version: 1, title, rootIds, nodes, ...(extra || {}) };
}

const ORDERS: Row[] = [{ id: 'r1', text: 'A-001' }, { id: 'r2', text: 'A-002' }, { id: 'r3', text: 'A-003' }];
const PRODUCTS: Row[] = [
    { id: 'p1', text: 'りんご', children: [{ id: 'p1a', text: '赤いりんご' }, { id: 'p1b', text: '青いりんご' }] },
    { id: 'p2', text: 'みかん' },
    { id: 'p3', text: '**太字**の梨' },
    { id: 'p4', text: 'ぶどう' },
];
const OUTLINE_COL = { id: 'col_outliner', type: 'outliner', name: 'Outline', width: 200 };

interface BootOpts {
    /** 注文.out の DB リンク列（outline の列の後ろ） */
    ordersColumns?: any[];
    /** 商品.out の DB リンク列 */
    productsColumns?: any[];
    /** outline.relations の relations（outId は 'orders' / 'products' / 'customers' を実際の id に替える） */
    relations?: (ids: Record<string, string>) => Record<string, unknown>;
    /** 最初に開く .out */
    open?: 'orders' | 'products';
}

/** 一時フォルダの note（注文・商品・顧客 — どれも Database Mode）と、webview ⇄ 本物の host の往復 */
async function boot(page: Page, opts: BootOpts = {}) {
    const note = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'dbrel-notes-')));
    dirs.push(note);
    const fm = new H.NotesFileManager(note);
    fm.loadStructure();
    const ordersPath: string = fm.createFile('注文', null, null);
    const productsPath: string = fm.createFile('商品', null, null);
    const customersPath: string = fm.createFile('顧客', null, null);
    const folder = path.basename(note);
    const idOf = (p: string) => path.basename(p, '.out');
    const ids = { orders: idOf(ordersPath), products: idOf(productsPath), customers: idOf(customersPath) };
    const urls = { orders: L.buildOutLink(folder, ids.orders), products: L.buildOutLink(folder, ids.products), customers: L.buildOutLink(folder, ids.customers) };
    fs.writeFileSync(ordersPath, JSON.stringify(outData('注文', ORDERS, { viewMode: 'database', columns: [OUTLINE_COL].concat(opts.ordersColumns || []) }), null, 2));
    fs.writeFileSync(productsPath, JSON.stringify(outData('商品', PRODUCTS, { viewMode: 'database', columns: [OUTLINE_COL].concat(opts.productsColumns || []) }), null, 2));
    fs.writeFileSync(customersPath, JSON.stringify(outData('顧客', [{ id: 'c1', text: '山田' }, { id: 'c2', text: '佐藤' }], { viewMode: 'database' }), null, 2));
    if (opts.relations) {
        fs.writeFileSync(path.join(note, 'outline.relations'), JSON.stringify({ version: 1, relations: opts.relations(ids) }, null, 2));
    }
    const firstPath = opts.open === 'products' ? productsPath : ordersPath;
    fm.openFile(firstPath);

    const fromHost: any[] = [];
    const sender = { postMessage: (m: unknown) => { fromHost.push(JSON.parse(JSON.stringify(m))); } };
    const navigated: string[] = [];
    const errors: string[] = [];
    const infos: string[] = [];
    const platform: any = {
        navigateInAppLink: (href: string) => { navigated.push(href); }, openExternalLink: () => { /* noop */ }, savePanelCollapsed: () => { /* noop */ },
        saveLastOpenedFile: () => { /* noop */ }, mdMainClosed: () => { /* noop */ }, getAllNoteFolders: () => [note],
        showInformationMessage: (t: string) => { infos.push(t); }, showErrorMessage: (t: string) => { errors.push(t); },
    };
    const sentToHost: any[] = [];
    const receivedFromHost: any[] = [];

    await page.goto('/standalone-notes.html');
    await page.waitForFunction(() => (window as any).__testApi?.ready);
    await page.evaluate(({ fileList, cur, structure, folderName, m }) => {
        Object.assign((window as any).__outlinerMessages, m);
        (window as any).__testApi.initNotesPanel(fileList, cur, structure, null, folderName);
    }, { fileList: fm.listFiles(), cur: firstPath, structure: fm.getStructureForWebview(), folderName: folder, m: JA });
    await page.evaluate(({ outPath, data, id }) => {
        (window as any).__testApi.emitHostMessage({ type: 'updateData', kind: 'out', fileChangeId: id, outFileKey: outPath, data });
    }, { outPath: firstPath, data: JSON.parse(fs.readFileSync(firstPath, 'utf8')), id: fm.getFileChangeId() });

    /** webview が送った頼み（つながり・ノードの一覧・syncData・ファイルを開く）を本物の host に渡し、host の返事を webview に返す */
    async function pump(): Promise<any[]> {
        const handled: any[] = [];
        for (let round = 0; round < 12; round++) {
            await page.waitForTimeout(25);   // 頼みは次の tick にまとめて出る
            const msgs: any[] = await page.evaluate(() => {
                const api = (window as any).__testApi;
                const picked: any[] = [];
                for (let i = api.messages.length - 1; i >= 0; i--) {
                    const m = api.messages[i];
                    if (m && (m.type === 'syncData' || m.type === 'notesOpenFile')) { picked.unshift(api.messages.splice(i, 1)[0]); }
                }
                return api.notesMessages.splice(0).concat(picked);
            });
            if (msgs.length === 0) { break; }
            for (const m of msgs) {
                handled.push(m);
                sentToHost.push(m);
                await H.mh.handleNotesMessage(m, fm, sender, platform);
            }
            const out = fromHost.splice(0);
            for (const r of out) {
                receivedFromHost.push(r);
                await page.evaluate((x) => { (window as any).__testApi.emitHostMessage(x); }, r);
            }
        }
        return handled;
    }
    /** 本番の *.out の watcher と同じ知らせ（相手の .out が外で変わった — ノードの一覧を頼み直す） */
    async function notifyChanged(outPath: string) {
        const url = H.dbl.dbLinkUrlOf(note, outPath);
        await page.evaluate((u) => { (window as any).__testApi.emitHostMessage({ type: 'outlinerDbLinkChanged', urls: [u] }); }, url);
    }
    /** 本番の outline.relations の watcher と同じ知らせ（つながりが外で変わった — 頼み直す） */
    async function notifyRelationsChanged() {
        await page.evaluate(() => { (window as any).__testApi.emitHostMessage({ type: 'outlinerDbRelationsChanged' }); });
    }
    /** 画面の編集を host に送って .out に書かせる（本番の保存と同じ syncData → saveCurrentFile → 書き込み） */
    async function flushToDisk(outPath = ordersPath): Promise<any> {
        await page.evaluate(() => { (window as any).Outliner.flushSync(); });
        await pump();
        fm.flushSave();
        return JSON.parse(fs.readFileSync(outPath, 'utf8'));
    }
    /** ほかのファイルを開く（本番のツリーのクリック・タブと同じ notesOpenFile） */
    async function openFile(outPath: string) {
        await page.evaluate(() => { (window as any).Outliner.flushSync(); });
        await pump();
        await H.mh.handleNotesMessage({ type: 'notesOpenFile', filePath: outPath }, fm, sender, platform);
        const out = fromHost.splice(0);
        for (const r of out) { receivedFromHost.push(r); await page.evaluate((x) => { (window as any).__testApi.emitHostMessage(x); }, r); }
        await pump();
    }
    const relationsOnDisk = (): any => {
        const p = path.join(note, 'outline.relations');
        return fs.existsSync(p) ? JSON.parse(fs.readFileSync(p, 'utf8')) : null;
    };
    const outOnDisk = (p: string): any => JSON.parse(fs.readFileSync(p, 'utf8'));
    await pump();
    /** host に渡さずにほかのファイルを開く（つながりの答えがまだ — 'pending' の間を作る。あとで pump で答える） */
    async function openFileNoPump(outPath: string) {
        await H.mh.handleNotesMessage({ type: 'notesOpenFile', filePath: outPath }, fm, sender, platform);
        const out = fromHost.splice(0);
        for (const r of out) { receivedFromHost.push(r); await page.evaluate((x) => { (window as any).__testApi.emitHostMessage(x); }, r); }
    }
    return { note, fm, folder, ids, urls, ordersPath, productsPath, customersPath, pump, notifyChanged, notifyRelationsChanged, flushToDisk, openFile, openFileNoPump, relationsOnDisk, outOnDisk, sentToHost, receivedFromHost, navigated, errors, infos };
}

const header = (colId: string) => `.outliner-col-header[data-col-id="${colId}"]`;
const cell = (rowId: string, colId: string) => `.outliner-tree > .outliner-cell-dblink[data-node-id="${rowId}"][data-col-id="${colId}"]`;
/** セルの chip の文字（ふつうのセルは chip の文字そのもの・アクティブなセルは文字の span — × は入れない） */
const chipTexts = (page: Page, rowId: string, colId: string) =>
    page.$$eval(`${cell(rowId, colId)} .outliner-dblink-chip`, (els) => els.map((e) => {
        const lab = e.querySelector('.outliner-dblink-chip-label');
        return (lab ? lab.textContent : e.textContent) || '';
    }));
/** 画面に出ている相手のノード（つながりの組から — .out には持たない） */
const linkIds = (page: Page, rowId: string, colId: string) => page.evaluate(({ rowId, colId }) => (window as any).Outliner.getDbLinkIds(rowId, colId), { rowId, colId });
const modelColumns = (page: Page) => page.evaluate(() => JSON.parse(JSON.stringify((window as any).Outliner.getModel().columns)));
const nodeText = (page: Page, id: string) => page.evaluate((i) => (window as any).Outliner.getModel().getNode(i).text, id);
/** outline の列の文字を編集して打つ（undo できる編集 — snapshot の debounce 500ms を待つ） */
async function typeInOutline(page: Page, rowId: string, text: string) {
    await page.dblclick(`.outliner-tree > .outliner-node[data-id="${rowId}"] .outliner-text`);
    await page.keyboard.press('End');
    await page.keyboard.type(text);
    await page.waitForTimeout(700);
}
const MOD = process.platform === 'darwin' ? 'Meta' : 'Control';

/** 列ヘッダーのメニュー →「Insert column to the right」で「列を追加」を開く */
async function openAddColumn(page: Page, colId = 'col_outliner') {
    await page.click(`${header(colId)} .outliner-col-menu-btn`);
    await page.locator('.outliner-col-ctx-menu .outliner-col-ctx-item', { hasText: 'Insert column to the right' }).click();
    await expect(page.locator('.outliner-add-col-dialog')).toBeVisible();
}

/** 「列を追加」で DB リンク列を作る（相手 = title の .out・名前 = name） */
async function addDbLinkColumn(page: Page, env: any, targetTitle: string, name: string) {
    await openAddColumn(page);
    const dlg = page.locator('.outliner-add-col-dialog');
    await dlg.locator('.outliner-add-col-type').selectOption('dblink');
    await env.pump();
    await dlg.locator('.outliner-add-col-dblink-item', { hasText: targetTitle }).click();
    await dlg.locator('.outliner-add-col-name').fill(name);
    await dlg.locator('.outliner-add-col-submit').click();
    await env.pump();
    await expect(dlg).toHaveCount(0);
}

/** セルを編集モードにして text で絞り、label の項目を選ぶ（一覧は開いたまま — Esc で閉じる） */
async function pickInCell(page: Page, env: any, rowId: string, colId: string, text: string, label: string) {
    await page.dblclick(cell(rowId, colId));
    await page.keyboard.type(text);
    await env.pump();
    await page.locator('.outliner-dblink-dropdown .outliner-dblink-item', { hasText: label }).first().click();
    await page.keyboard.press('Escape');
}

/** 注文の品目（a）⇄ 商品の注文（b）のつながり（組は relations の pairs） */
function linked(pairs: Array<[string, string]>) {
    return {
        ordersColumns: [{ id: 'c_link', type: 'dblink', name: '品目', width: 260, relation: 'rel1', side: 'a' }],
        productsColumns: [{ id: 'c_back', type: 'dblink', name: '注文', width: 260, relation: 'rel1', side: 'b' }],
        relations: (ids: Record<string, string>) => ({
            rel1: { a: { outId: ids.orders, columnId: 'c_link' }, b: { outId: ids.products, columnId: 'c_back' }, pairs: pairs.map(([a, b]) => ({ a, b })) },
        }),
    };
}

test.describe('DB リンク（双方向）: 両側に出る・開いていない側も・消えると出ない・列ごと消す・相手の行へ', () => {
    test('DBR-AC-2: 列を作ると相手の .out に逆向きの列ができ、A のセルで B のノードを選ぶと outline.relations だけに組が書かれ、B を開くと逆向きの列に A のノードが出る（逆も）', async ({ page }) => {
        const env = await boot(page);
        await addDbLinkColumn(page, env, '商品', '品目');
        const cols = await modelColumns(page);
        expect(cols).toHaveLength(2);
        const relId = cols[1].relation;
        expect(cols[1]).toEqual({ id: cols[1].id, type: 'dblink', name: '品目', width: 200, relation: relId, side: 'a' });
        // B（開いていない .out）に逆向きの列（名前 = A の列の名前・最初から表示 — D3）。つながりは中間のファイルに（D1）
        const prodDisk = env.outOnDisk(env.productsPath);
        const back = prodDisk.columns.find((c: any) => c.type === 'dblink');
        expect(back).toEqual({ id: back.id, type: 'dblink', name: '品目', width: 200, relation: relId, side: 'b' });
        expect(env.relationsOnDisk()).toEqual({
            version: 1,
            relations: { [relId]: { a: { outId: env.ids.orders, columnId: cols[1].id }, b: { outId: env.ids.products, columnId: back.id }, pairs: [] } },
        });
        // A のセルで B のノードを選ぶ → すぐ chip（送った付け外しを重ねて出す）→ host が組を書く
        await page.dblclick(cell('r1', cols[1].id));
        await page.keyboard.type('みかん');
        await env.pump();
        await page.locator('.outliner-dblink-dropdown .outliner-dblink-item', { hasText: 'みかん' }).click();
        expect(await chipTexts(page, 'r1', cols[1].id)).toEqual(['みかん']);
        await page.keyboard.press('Escape');
        await env.pump();
        expect(env.relationsOnDisk().relations[relId].pairs).toEqual([{ a: 'r1', b: 'p2' }]);
        expect(await linkIds(page, 'r1', cols[1].id)).toEqual(['p2']);
        // .out のセルには値を持たない（列はつながりの id と side だけ — D1）
        const ordersDisk = await env.flushToDisk();
        expect(ordersDisk.columns[1]).toEqual(cols[1]);
        expect(ordersDisk.nodes.r1.columnValues?.[cols[1].id]).toBeUndefined();
        // ノードの id "p2" が値として無い（つながり・列の id は乱数なので文字の並び 'p2' を含むことがある — 前は部分文字列で見ていて時々落ちた）
        expect(fs.readFileSync(env.ordersPath, 'utf8')).not.toContain('"p2"');
        // B を開く → 逆向きの列の p2 の行に A のノード（A-001）
        await env.openFile(env.productsPath);
        await expect.poll(() => chipTexts(page, 'p2', back.id)).toEqual(['A-001']);
        expect(await chipTexts(page, 'p1', back.id)).toEqual([]);
        // 逆から: B の p1 の行で A の r2 を選ぶ → 組（a = A のノード・b = B のノード）
        await pickInCell(page, env, 'p1', back.id, 'A-00', 'A-002');
        await env.pump();
        expect(env.relationsOnDisk().relations[relId].pairs).toEqual([{ a: 'r1', b: 'p2' }, { a: 'r2', b: 'p1' }]);
        // A を開き直す → r2 にりんご（B で付けたつながり）
        await env.openFile(env.ordersPath);
        await expect.poll(() => chipTexts(page, 'r2', cols[1].id)).toEqual(['りんご']);
        expect(await chipTexts(page, 'r1', cols[1].id)).toEqual(['みかん']);
    });

    test('DBR-AC-2: 自分自身とつなぐと同じ .out に行きと帰りの 2 列ができ、片方で選ぶともう片方にも出る（保存を待たない）', async ({ page }) => {
        const env = await boot(page);
        await addDbLinkColumn(page, env, '注文', '関連');
        const cols = await modelColumns(page);
        expect(cols.map((c: any) => [c.type, c.name, c.side])).toEqual([['outliner', 'Outline', undefined], ['dblink', '関連', 'a'], ['dblink', '関連', 'b']]);
        expect(cols[1].relation).toBe(cols[2].relation);
        expect(cols[2].hidden).toBeUndefined();   // 最初から表示（D3）
        const rel = env.relationsOnDisk().relations[cols[1].relation];
        expect(rel.a).toEqual({ outId: env.ids.orders, columnId: cols[1].id });
        expect(rel.b).toEqual({ outId: env.ids.orders, columnId: cols[2].id });
        // r1 の「関連」（行き）で r3 を選ぶ → r3 の帰りの列に r1
        await pickInCell(page, env, 'r1', cols[1].id, 'A-003', 'A-003');
        await env.pump();
        expect(await chipTexts(page, 'r1', cols[1].id)).toEqual(['A-003']);
        await expect.poll(() => chipTexts(page, 'r3', cols[2].id)).toEqual(['A-001']);
        expect(env.relationsOnDisk().relations[cols[1].relation].pairs).toEqual([{ a: 'r1', b: 'r3' }]);
        // 相手の文字は画面の model から（保存を待たない）
        await page.evaluate(() => { const m = (window as any).Outliner.getModel(); m.updateText('r1', 'A-001（至急）'); (window as any).Outliner.flushSync(); });
        await expect.poll(() => chipTexts(page, 'r3', cols[2].id)).toEqual(['A-001（至急）']);
    });

    test('DBR-AC-2: 開いていない側で付けた・外したつながりも、開いたときに出る / 出ない。開いている間に外（ほかの画面）で付けたものも知らせで出る', async ({ page }) => {
        const env = await boot(page, linked([['r1', 'p2']]));
        await expect.poll(() => chipTexts(page, 'r1', 'c_link')).toEqual(['みかん']);
        // ほかの画面（外）で組を足す → outline.relations の watcher の知らせ → 頼み直して出る（表全体は描き直さない）
        const before = await page.evaluate(() => (window as any).__keepRow = document.querySelector('.outliner-tree > .outliner-node[data-id="r2"]'));
        expect(before).toBeTruthy();
        const data = env.relationsOnDisk();
        data.relations.rel1.pairs.push({ a: 'r2', b: 'p4' });
        fs.writeFileSync(path.join(env.note, 'outline.relations'), JSON.stringify(data, null, 2));
        await env.notifyRelationsChanged();
        await env.pump();
        await expect.poll(() => chipTexts(page, 'r2', 'c_link')).toEqual(['ぶどう']);
        expect(await page.evaluate(() => ((window as any).__keepRow as Element).isConnected)).toBe(true);
        // 商品（開いていない）側で外す（ほかの画面が書いた形）→ 注文を開き直すと出ない
        await env.openFile(env.productsPath);
        await expect.poll(() => chipTexts(page, 'p2', 'c_back')).toEqual(['A-001']);
        await expect.poll(() => chipTexts(page, 'p4', 'c_back')).toEqual(['A-002']);
        await page.click(cell('p2', 'c_back'));
        await page.keyboard.press('Delete');
        await env.pump();
        expect(env.relationsOnDisk().relations.rel1.pairs).toEqual([{ a: 'r2', b: 'p4' }]);
        await env.openFile(env.ordersPath);
        await expect.poll(() => chipTexts(page, 'r2', 'c_link')).toEqual(['ぶどう']);
        expect(await chipTexts(page, 'r1', 'c_link')).toEqual([]);
    });

    test('DBR-AC-2: 相手のノードが消えると出なくなり（見つからない組に missingSince）、戻すとまた出る（記録を外す）', async ({ page }) => {
        const env = await boot(page, linked([['r1', 'p2'], ['r1', 'p1a'], ['r2', 'p4']]));
        await expect.poll(() => chipTexts(page, 'r1', 'c_link')).toEqual(['みかん', '赤いりんご']);
        expect(await chipTexts(page, 'r2', 'c_link')).toEqual(['ぶどう']);
        // 商品の p2 を外で消す（MCP・ほかの画面）→ *.out の watcher → p2 の chip は出ない（「見つかりません」も出さない — D5）
        const prod = env.outOnDisk(env.productsPath);
        const p2 = prod.nodes.p2;
        delete prod.nodes.p2;
        prod.rootIds = prod.rootIds.filter((x: string) => x !== 'p2');
        fs.writeFileSync(env.productsPath, JSON.stringify(prod, null, 2));
        await env.notifyChanged(env.productsPath);
        await env.pump();
        await expect.poll(() => chipTexts(page, 'r1', 'c_link')).toEqual(['赤いりんご']);
        await expect(page.locator(`${cell('r1', 'c_link')} .outliner-dblink-chip.is-missing`)).toHaveCount(0);
        // 組は残る（id はつながりの中）。host が見つからない組に印を付ける（本番は .out の watcher のあと少し待って）
        expect(await linkIds(page, 'r1', 'c_link')).toEqual(['p2', 'p1a']);
        expect(H.rel.refreshMissingForNote(env.note).changed).toBe(true);
        const marked = env.relationsOnDisk().relations.rel1.pairs;
        expect(marked.find((p: any) => p.b === 'p2').missingSince).toMatch(/^\d{4}-\d\d-\d\dT/);
        expect(marked.filter((p: any) => p.missingSince)).toHaveLength(1);
        // 戻す → また出る・印を外す
        prod.nodes.p2 = p2;
        prod.rootIds.splice(1, 0, 'p2');
        fs.writeFileSync(env.productsPath, JSON.stringify(prod, null, 2));
        await env.notifyChanged(env.productsPath);
        await env.pump();
        await expect.poll(() => chipTexts(page, 'r1', 'c_link')).toEqual(['みかん', '赤いりんご']);
        expect(H.rel.refreshMissingForNote(env.note).changed).toBe(true);
        expect(env.relationsOnDisk().relations.rel1.pairs).toEqual([{ a: 'r1', b: 'p2' }, { a: 'r1', b: 'p1a' }, { a: 'r2', b: 'p4' }]);
    });

    test('DBR-AC-2: 列を消すと、確かめたうえでつながりごと消える（相手の .out の逆向きの列・組の全部）。やめれば消さない。Cmd+Z で戻らない', async ({ page }) => {
        const env = await boot(page, linked([['r1', 'p2'], ['r2', 'p4']]));
        await expect.poll(() => chipTexts(page, 'r1', 'c_link')).toEqual(['みかん']);
        const openRemove = async () => {
            await page.click(`${header('c_link')} .outliner-col-menu-btn`);
            await page.locator('.outliner-col-ctx-menu .outliner-col-ctx-item', { hasText: 'Remove column' }).click();
        };
        // やめる → 何も消さない
        await openRemove();
        const dlg = page.locator('.outliner-dbrel-delete-dialog');
        await expect(dlg).toBeVisible();
        await expect(dlg.locator('.outliner-add-col-label')).toHaveText('この DB リンク列を消しますか？');
        await expect(dlg.locator('.outliner-dbrel-delete-body')).toHaveText('つながっている「商品」の列と、つながり（2 件）もすべて消えます。');
        await dlg.locator('.outliner-add-col-cancel').click();
        await env.pump();
        expect((await modelColumns(page)).map((c: any) => c.id)).toEqual(['col_outliner', 'c_link']);
        expect(env.relationsOnDisk().relations.rel1).toBeTruthy();
        // undo できる編集を先にしておく（r1 の文字に x — snapshot の debounce を待つ）。レビューで替えた: 前は undo のスタックが空のまま
        // Cmd+Z を押していたので、列を戻してしまっても落ちなかった
        await typeInOutline(page, 'r1', 'x');
        expect(await nodeText(page, 'r1')).toBe('A-001x');
        // 消す → この .out の列・相手の .out の列・つながり（組も）が消える
        await openRemove();
        await dlg.locator('.outliner-dbrel-delete-confirm').click();
        await env.pump();
        expect((await modelColumns(page)).map((c: any) => c.id)).toEqual(['col_outliner']);
        await expect(page.locator('.outliner-tree > .outliner-cell-dblink')).toHaveCount(0);
        expect(env.relationsOnDisk().relations).toEqual({});
        expect(env.outOnDisk(env.productsPath).columns.map((c: any) => c.id)).toEqual(['col_outliner']);
        const disk = await env.flushToDisk();
        expect(disk.columns.map((c: any) => c.id)).toEqual(['col_outliner']);
        // undo の外（相手の .out も変わる操作）— 1 回目の Cmd+Z で打った文字が戻り（列を消しただけの snapshot で 1 回むだにしない）、列は戻らない
        await page.click('.outliner-tree > .outliner-node[data-id="r2"] .outliner-text');
        await page.keyboard.press(`${MOD}+z`);
        await env.pump();
        expect(await nodeText(page, 'r1')).toBe('A-001');
        expect((await modelColumns(page)).map((c: any) => c.id)).toEqual(['col_outliner']);
        expect(env.relationsOnDisk().relations).toEqual({});
    });

    test('DBR-AC-2: 列を作る（undo の外）前に打った文字は、1 回目の Cmd+Z で戻る（列を作っただけの snapshot で 1 回むだにしない）。列は残る', async ({ page }) => {
        const env = await boot(page);
        await typeInOutline(page, 'r1', 'x');
        expect(await nodeText(page, 'r1')).toBe('A-001x');
        await addDbLinkColumn(page, env, '商品', '品目');
        const cols = await modelColumns(page);
        expect(cols.map((c: any) => c.type)).toEqual(['outliner', 'dblink']);
        await page.click('.outliner-tree > .outliner-node[data-id="r2"] .outliner-text');
        await page.keyboard.press(`${MOD}+z`);
        await env.pump();
        expect(await nodeText(page, 'r1')).toBe('A-001');
        expect((await modelColumns(page)).map((c: any) => c.id)).toEqual(cols.map((c: any) => c.id));
        // Cmd+Shift+Z で打った文字に戻る（列はそのまま）
        await page.keyboard.press(`${MOD}+Shift+z`);
        await env.pump();
        expect(await nodeText(page, 'r1')).toBe('A-001x');
        expect((await modelColumns(page)).map((c: any) => c.id)).toEqual(cols.map((c: any) => c.id));
    });

    test('DBR-AC-2: つながりの中間のファイルが読めない間の「Remove column」は消さずに知らせる（この .out の列だけ消すと、読めるようになったとき足し直される）。まだ読んでいなければ答えを待ってから確かめる', async ({ page }) => {
        const env = await boot(page, linked([['r1', 'p2']]));
        await expect.poll(() => chipTexts(page, 'r1', 'c_link')).toEqual(['みかん']);
        const openRemove = async (colId: string) => {
            await page.click(`${header(colId)} .outliner-col-menu-btn`);
            await page.locator('.outliner-col-ctx-menu .outliner-col-ctx-item', { hasText: 'Remove column' }).click();
        };
        const relPath = path.join(env.note, 'outline.relations');
        const good = fs.readFileSync(relPath, 'utf8');
        fs.writeFileSync(relPath, '{ "version": 1, "relations": {');
        await env.notifyRelationsChanged();
        await env.pump();
        await expect(page.locator(header('c_link'))).toHaveClass(/is-dblink-broken/);
        await openRemove('c_link');
        await env.pump();
        await expect(page.locator('.outliner-dbrel-delete-dialog')).toHaveCount(0);
        expect((await modelColumns(page)).map((c: any) => c.id)).toEqual(['col_outliner', 'c_link']);
        expect(env.infos).toEqual(['DB リンクのつながりのファイル（outline.relations）が読めないため、この DB リンク列は消せません。ファイルを直してから、もう一度試してください。']);
        expect(fs.readFileSync(relPath, 'utf8')).toBe('{ "version": 1, "relations": {');
        // 直したら確かめて消せる
        fs.writeFileSync(relPath, good);
        await env.notifyRelationsChanged();
        await env.pump();
        await openRemove('c_link');
        await expect(page.locator('.outliner-dbrel-delete-dialog')).toBeVisible();
        await page.locator('.outliner-dbrel-delete-dialog .outliner-add-col-cancel').click();
        // まだ読んでいない（商品を開いた直後 — つながりの答えの前）: 答えを待ってから確かめるダイアログ（この .out の列だけを黙って消さない）
        await env.openFileNoPump(env.productsPath);
        await expect.poll(() => page.locator(header('c_back')).count()).toBe(1);
        await expect(page.locator(header('c_back'))).not.toHaveClass(/is-dblink-broken/);
        await openRemove('c_back');
        await expect(page.locator('.outliner-dbrel-delete-dialog')).toHaveCount(0);
        expect((await modelColumns(page)).map((c: any) => c.id)).toEqual(['col_outliner', 'c_back']);
        await env.pump();
        await expect(page.locator('.outliner-dbrel-delete-dialog')).toBeVisible();
        await expect(page.locator('.outliner-dbrel-delete-body')).toHaveText('つながっている「注文」の列と、つながり（1 件）もすべて消えます。');
        // 確かめるダイアログは、ほかのファイルへ切り替えたら閉じる（残すと切り替えた先で浮いたまま — L-20261109-view-mode-residue-on-switch）
        await env.openFile(env.ordersPath);
        await expect(page.locator('.outliner-dbrel-delete-dialog')).toHaveCount(0);
        expect(env.relationsOnDisk().relations.rel1).toBeTruthy();
    });

    test('DBR-AC-2: 相手の .out が note から無くなった（別の note へ移した・ゴミ箱へ入れた）つながりの列は「相手が無い」列（印と説明・編集も ▾ も無し）。Remove column でつながりごと消せる。戻ればまたつながる', async ({ page }) => {
        const env = await boot(page, linked([['r1', 'p2']]));
        await expect.poll(() => chipTexts(page, 'r1', 'c_link')).toEqual(['みかん']);
        // 商品を note から外す（ゴミ箱へ移したのと同じ — 実体も台帳の項目も無い）
        const prodText = fs.readFileSync(env.productsPath, 'utf8');
        const ledgerPath = path.join(env.note, 'outline.note');
        const ledgerText = fs.readFileSync(ledgerPath, 'utf8');
        const ledger = JSON.parse(ledgerText);
        delete ledger.items[env.ids.products];
        ledger.rootIds = ledger.rootIds.filter((x: string) => x !== env.ids.products);
        fs.writeFileSync(ledgerPath, JSON.stringify(ledger, null, 2));
        fs.rmSync(env.productsPath);
        await env.notifyChanged(env.productsPath);
        await env.pump();
        await expect(page.locator(header('c_link'))).toHaveClass(/is-dblink-target-missing/);
        await expect(page.locator(`${header('c_link')} .outliner-col-header-label`)).toHaveAttribute('title', /つながっているアウトラインがこの note にありません/);
        expect(await chipTexts(page, 'r1', 'c_link')).toEqual([]);
        // 編集できない（一覧を開かない・付け外しを送らない）
        await page.dblclick(cell('r1', 'c_link'));
        await env.pump();
        await expect(page.locator('.outliner-dblink-dropdown')).toHaveCount(0);
        await expect(page.locator('.outliner-cell-dblink-btn')).toHaveCount(0);
        expect(env.sentToHost.filter((m) => m.type === 'outlinerDbRelationEdit')).toEqual([]);
        // 戻すと（同期で戻った・ゴミ箱から戻した）またつながる
        fs.writeFileSync(ledgerPath, ledgerText);
        fs.writeFileSync(env.productsPath, prodText);
        await env.notifyChanged(env.productsPath);
        await env.pump();
        await expect(page.locator(header('c_link'))).not.toHaveClass(/is-dblink-target-missing/);
        await expect.poll(() => chipTexts(page, 'r1', 'c_link')).toEqual(['みかん']);
        // もう一度外して、Remove column → 確かめて、つながりごと消す
        fs.writeFileSync(ledgerPath, JSON.stringify(ledger, null, 2));
        fs.rmSync(env.productsPath);
        await env.notifyChanged(env.productsPath);
        await env.pump();
        await expect(page.locator(header('c_link'))).toHaveClass(/is-dblink-target-missing/);
        await page.click(`${header('c_link')} .outliner-col-menu-btn`);
        await page.locator('.outliner-col-ctx-menu .outliner-col-ctx-item', { hasText: 'Remove column' }).click();
        await page.locator('.outliner-dbrel-delete-dialog .outliner-dbrel-delete-confirm').click();
        await env.pump();
        expect((await modelColumns(page)).map((c: any) => c.id)).toEqual(['col_outliner']);
        expect(env.relationsOnDisk().relations).toEqual({});
    });

    test('DBR-AC-2: ファイルを切り替えても、新しいファイルの列が指す相手の答えは捨てない（覚えた stamp を付けて頼み直す — 一覧を丸ごと送らせない）', async ({ page }) => {
        // 注文 ⇄ 商品（rel1）と、顧客 ⇄ 商品（rel2）。注文で商品の一覧を覚えてから顧客へ
        const env = await boot(page, {
            ordersColumns: [{ id: 'c_link', type: 'dblink', name: '品目', width: 220, relation: 'rel1', side: 'a' }],
            productsColumns: [{ id: 'c_back', type: 'dblink', name: '注文', width: 220, relation: 'rel1', side: 'b' }, { id: 'c_cback', type: 'dblink', name: '顧客', width: 220, relation: 'rel2', side: 'b' }],
            relations: (ids) => ({
                rel1: { a: { outId: ids.orders, columnId: 'c_link' }, b: { outId: ids.products, columnId: 'c_back' }, pairs: [{ a: 'r1', b: 'p2' }] },
                rel2: { a: { outId: ids.customers, columnId: 'c_prod' }, b: { outId: ids.products, columnId: 'c_cback' }, pairs: [{ a: 'c1', b: 'p4' }] },
            }),
        });
        await expect.poll(() => chipTexts(page, 'r1', 'c_link')).toEqual(['みかん']);
        const cust = env.outOnDisk(env.customersPath);
        cust.columns = [{ id: 'col_outliner', type: 'outliner', name: 'Outline', width: 200 }, { id: 'c_prod', type: 'dblink', name: '品目', width: 220, relation: 'rel2', side: 'a' }];
        fs.writeFileSync(env.customersPath, JSON.stringify(cust, null, 2));
        env.sentToHost.length = 0;
        await env.openFile(env.customersPath);
        await expect.poll(() => chipTexts(page, 'c1', 'c_prod')).toEqual(['ぶどう']);
        const req = env.sentToHost.find((m) => m.type === 'outlinerDbLinkResolve' && m.urls.includes(env.urls.products));
        expect(req).toBeTruthy();
        expect(Object.keys(req.known)).toEqual([env.urls.products]);   // レビューで替えた: 前は捨てていた（known が空 = 一覧を丸ごと）
        const ans = env.receivedFromHost.filter((m) => m.type === 'outlinerDbLinkResolved' && m.requestId === req.requestId);
        expect(ans[0].results[0]).toMatchObject({ url: env.urls.products, unchanged: true });
    });

    test('DBR-AC-2: 付け外しがほかの画面の変更とぶつかって外された（つながりを消した直後等 — rejected）ら、黙って chip を消さずに知らせる', async ({ page }) => {
        const env = await boot(page, linked([['r1', 'p2']]));
        await expect.poll(() => chipTexts(page, 'r1', 'c_link')).toEqual(['みかん']);
        // ほかの画面がつながりを消した（知らせの前）
        const relPath = path.join(env.note, 'outline.relations');
        fs.writeFileSync(relPath, JSON.stringify({ version: 1, relations: {} }));
        await pickInCell(page, env, 'r2', 'c_link', 'ぶどう', 'ぶどう');
        await env.pump();
        const res = env.receivedFromHost.filter((m) => m.type === 'outlinerDbRelationEditResult').pop();
        expect(res).toMatchObject({ ok: true, rejected: 1 });
        expect(env.infos).toEqual(['DB リンクを保存できませんでした。変更は元に戻しました。']);
        expect(JSON.parse(fs.readFileSync(relPath, 'utf8')).relations).toEqual({});
    });

    test('DBR-AC-2: 選んだセルの chip を押すと相手の行へ（ほかの .out = In-App のノードのリンク・Cmd/Ctrl+クリック = 新しいタブで開いてその行へ・自分自身 = この画面で）。選んでいないセルの chip はセルを選ぶだけ', async ({ page }) => {
        const env = await boot(page, {
            ordersColumns: [
                { id: 'c_link', type: 'dblink', name: '品目', width: 220, relation: 'rel1', side: 'a' },
                { id: 'c_self', type: 'dblink', name: '関連', width: 160, relation: 'rel2', side: 'a' },
                { id: 'c_selfb', type: 'dblink', name: '関連', width: 160, relation: 'rel2', side: 'b' },
            ],
            productsColumns: [{ id: 'c_back', type: 'dblink', name: '注文', width: 220, relation: 'rel1', side: 'b' }],
            relations: (ids) => ({
                rel1: { a: { outId: ids.orders, columnId: 'c_link' }, b: { outId: ids.products, columnId: 'c_back' }, pairs: [{ a: 'r1', b: 'p2' }] },
                rel2: { a: { outId: ids.orders, columnId: 'c_self' }, b: { outId: ids.orders, columnId: 'c_selfb' }, pairs: [{ a: 'r1', b: 'r3' }] },
            }),
        });
        await expect.poll(() => chipTexts(page, 'r1', 'c_link')).toEqual(['みかん']);
        await expect.poll(() => chipTexts(page, 'r1', 'c_self')).toEqual(['A-003']);
        // 選んでいないセルの chip: 1 回目はセルを選ぶだけ（飛ばない）。ふつうのセルの chip は文字だけ（× はアクティブなセルだけ）
        await expect(page.locator(`${cell('r2', 'c_link')} .outliner-dblink-chip-remove`)).toHaveCount(0);
        await page.locator(`${cell('r1', 'c_link')} .outliner-dblink-chip`).click();
        await env.pump();
        expect(env.sentToHost.filter((m) => m.type === 'outlinerDbLinkOpen')).toHaveLength(0);
        await expect(page.locator(cell('r1', 'c_link'))).toHaveClass(/is-cell-selected/);
        await expect(page.locator(`${cell('r1', 'c_link')} .outliner-dblink-chip-remove`)).toHaveCount(1);
        await expect(page.locator(`${cell('r1', 'c_link')} .outliner-dblink-chip`)).toHaveAttribute('title', 'クリック: 相手の行へ ／ Cmd か Ctrl を押してクリック: 新しいタブで開く');
        // 選んだセルの chip を押す → 相手（商品）の行の In-App のノードのリンク（host が開いて飛ぶ — 本番は fractal.navigateInAppLink）。
        // レビューで替えた: 修飾なしのクリックは少し待ってから飛ぶ（DBLINK_JUMP_DELAY_MS — その間の 2 回目のクリック = ダブルクリックは編集）
        await page.locator(`${cell('r1', 'c_link')} .outliner-dblink-chip-label`).click();
        await page.waitForTimeout(400);
        await env.pump();
        const nodeHref = L.buildNodeLink(env.folder, env.ids.products, 'p2');
        expect(env.sentToHost.filter((m) => m.type === 'outlinerDbLinkOpen').map((m) => [m.href, m.newTab])).toEqual([[nodeHref, false]]);
        expect(env.navigated).toEqual([nodeHref]);
        // Cmd/Ctrl+クリック → 新しいタブ（host は飛ぶ先を先に送り、webview 内のタブで .out を開く）。開いたらその行へ
        await page.locator(`${cell('r1', 'c_link')} .outliner-dblink-chip-label`).click({ modifiers: [MOD as 'Meta' | 'Control'] });
        await env.pump();
        expect(env.sentToHost.filter((m) => m.type === 'outlinerDbLinkOpen').map((m) => m.newTab)).toEqual([false, true]);
        expect(env.receivedFromHost.filter((m) => m.type === 'outlinerDbLinkPendingJump')).toEqual([{ type: 'outlinerDbLinkPendingJump', outFileKey: env.productsPath, nodeId: 'p2' }]);
        expect(env.receivedFromHost.filter((m) => m.type === 'openInWebviewTab')).toEqual([{ type: 'openInWebviewTab', filePath: env.productsPath, kind: 'out' }]);
        expect(env.navigated).toHaveLength(1);
        // （タブが開く = notesOpenFile）→ p2 の行へ
        await env.openFile(env.productsPath);
        await expect.poll(() => page.evaluate(() => (window as any).Outliner.getFocusedNodeId())).toBe('p2');
        // 自分自身が相手: この画面のその行へ（host に頼まない）
        await env.openFile(env.ordersPath);
        await expect.poll(() => chipTexts(page, 'r1', 'c_self')).toEqual(['A-003']);
        await page.click(cell('r1', 'c_self'));
        await page.locator(`${cell('r1', 'c_self')} .outliner-dblink-chip-label`).click();
        await expect.poll(() => page.evaluate(() => (window as any).Outliner.getFocusedNodeId())).toBe('r3');
        expect(env.sentToHost.filter((m) => m.type === 'outlinerDbLinkOpen')).toHaveLength(2);
    });

    test('DBR-AC-2: 選んだセルの chip をダブルクリックすると編集になり、相手の行へは飛ばない（1 回目のクリックで飛ばない — 編集を始める決まりの操作）', async ({ page }) => {
        const env = await boot(page, linked([['r1', 'p2']]));
        await expect.poll(() => chipTexts(page, 'r1', 'c_link')).toEqual(['みかん']);
        await page.click(cell('r1', 'c_link'));
        await expect(page.locator(cell('r1', 'c_link'))).toHaveClass(/is-cell-selected/);
        await page.locator(`${cell('r1', 'c_link')} .outliner-dblink-chip-label`).dblclick();
        await page.waitForTimeout(400);
        await env.pump();
        expect(env.sentToHost.filter((m) => m.type === 'outlinerDbLinkOpen')).toEqual([]);
        expect(env.navigated).toEqual([]);
        await expect(page.locator(`${cell('r1', 'c_link')} .outliner-dblink-input`)).toBeFocused();
        await expect(page.locator(cell('r1', 'c_link'))).toHaveClass(/is-editing/);
    });

    test('DBR-AC-2: 貼り付けで並びが変わる・残す組より前に足すとき、Cmd+Z で元の組と並びに戻る（前からあったつながりを消さない）', async ({ page }) => {
        // r1 = [みかん]・r2 = [ぶどう, みかん]・r3 = [みかん, ぶどう]
        const env = await boot(page, linked([['r1', 'p2'], ['r2', 'p4'], ['r2', 'p2'], ['r3', 'p2'], ['r3', 'p4']]));
        await expect.poll(() => chipTexts(page, 'r2', 'c_link')).toEqual(['ぶどう', 'みかん']);
        const pairsOfRow = (row: string) => (env.relationsOnDisk().relations.rel1.pairs as any[]).filter((p) => p.a === row).map((p) => p.b);
        // [みかん] のセルに [ぶどう, みかん] を貼る → [ぶどう, みかん] → Cmd+Z → [みかん]（元の r1–p2 は残る）
        await page.click(cell('r2', 'c_link'));
        await page.keyboard.press(`${MOD}+c`);
        await page.click(cell('r1', 'c_link'));
        await page.keyboard.press(`${MOD}+v`);
        await env.pump();
        expect(await linkIds(page, 'r1', 'c_link')).toEqual(['p4', 'p2']);
        expect(pairsOfRow('r1')).toEqual(['p4', 'p2']);
        await page.keyboard.press(`${MOD}+z`);
        await env.pump();
        expect(await linkIds(page, 'r1', 'c_link')).toEqual(['p2']);
        expect(pairsOfRow('r1')).toEqual(['p2']);
        await expect.poll(() => chipTexts(page, 'r1', 'c_link')).toEqual(['みかん']);
        // 逆向きの列（商品の p2 の行）からも消えていない
        expect((env.relationsOnDisk().relations.rel1.pairs as any[]).filter((p) => p.b === 'p2').map((p) => p.a).sort()).toEqual(['r1', 'r2', 'r3']);
        // [ぶどう, みかん] のセルに [みかん, ぶどう] を貼る（並べ替え）→ Cmd+Z → [ぶどう, みかん]
        await page.click(cell('r3', 'c_link'));
        await page.keyboard.press(`${MOD}+c`);
        await page.click(cell('r2', 'c_link'));
        await page.keyboard.press(`${MOD}+v`);
        await env.pump();
        expect(await linkIds(page, 'r2', 'c_link')).toEqual(['p2', 'p4']);
        await page.keyboard.press(`${MOD}+z`);
        await env.pump();
        expect(await linkIds(page, 'r2', 'c_link')).toEqual(['p4', 'p2']);
        expect(pairsOfRow('r2')).toEqual(['p4', 'p2']);
        // Cmd+Shift+Z でもう一度並べ替える
        await page.keyboard.press(`${MOD}+Shift+z`);
        await env.pump();
        expect(pairsOfRow('r2')).toEqual(['p2', 'p4']);
    });

    test('DBR-AC-2: 列のメニューの「表示しない」で隠し（.out に hidden）、どの列のメニューからでも「表示する」で戻せる（どちらも Cmd+Z で戻る）', async ({ page }) => {
        const env = await boot(page, linked([['r1', 'p2']]));
        await expect.poll(() => chipTexts(page, 'r1', 'c_link')).toEqual(['みかん']);
        await page.click(`${header('c_link')} .outliner-col-menu-btn`);
        await page.locator('.outliner-col-ctx-menu .outliner-col-ctx-item', { hasText: '表示しない' }).click();
        await expect(page.locator(header('c_link'))).toHaveCount(0);
        await expect(page.locator('.outliner-tree > .outliner-cell-dblink')).toHaveCount(0);
        expect((await modelColumns(page)).find((c: any) => c.id === 'c_link').hidden).toBe(true);
        // ←→ のセルの隣は描いた列で数える（隠した列へ動かない）
        const disk = await env.flushToDisk();
        expect(disk.columns.find((c: any) => c.id === 'c_link')).toMatchObject({ relation: 'rel1', side: 'a', hidden: true });
        // outline の列のメニューから「表示する」
        await page.click(`${header('col_outliner')} .outliner-col-menu-btn`);
        await page.locator('.outliner-col-ctx-menu .outliner-col-ctx-item', { hasText: '「品目」を表示する' }).click();
        await expect(page.locator(header('c_link'))).toHaveCount(1);
        await expect.poll(() => chipTexts(page, 'r1', 'c_link')).toEqual(['みかん']);
        expect((await modelColumns(page)).find((c: any) => c.id === 'c_link').hidden).toBeUndefined();
        // Cmd+Z で隠した形へ戻る（列の欄 — undo の対象）
        await page.click('.outliner-tree > .outliner-node[data-id="r2"] .outliner-text');
        await page.keyboard.press(`${MOD}+z`);
        await expect(page.locator(header('c_link'))).toHaveCount(0);
    });

    test('DBR-AC-2: セルの付け外しは Cmd+Z で戻り（outline.relations からも外れる）、Cmd+Shift+Z でやり直せる。ほかの画面が付けた組は undo で消さない', async ({ page }) => {
        const env = await boot(page, linked([['r1', 'p2']]));
        await expect.poll(() => chipTexts(page, 'r1', 'c_link')).toEqual(['みかん']);
        await pickInCell(page, env, 'r1', 'c_link', 'ぶどう', 'ぶどう');
        await env.pump();
        expect(env.relationsOnDisk().relations.rel1.pairs).toEqual([{ a: 'r1', b: 'p2' }, { a: 'r1', b: 'p4' }]);
        // ほかの画面が r3 に組を足す（知らせで出る）
        const data = env.relationsOnDisk();
        data.relations.rel1.pairs.push({ a: 'r3', b: 'p1' });
        fs.writeFileSync(path.join(env.note, 'outline.relations'), JSON.stringify(data, null, 2));
        await env.notifyRelationsChanged();
        await env.pump();
        await expect.poll(() => chipTexts(page, 'r3', 'c_link')).toEqual(['りんご']);
        // Cmd+Z: 自分の付けた r1 → p4 だけ外す（ほかの画面の r3 → p1 は残す）
        await page.click(cell('r2', 'c_link'));
        await page.keyboard.press(`${MOD}+z`);
        await env.pump();
        await expect.poll(() => chipTexts(page, 'r1', 'c_link')).toEqual(['みかん']);
        expect(env.relationsOnDisk().relations.rel1.pairs).toEqual([{ a: 'r1', b: 'p2' }, { a: 'r3', b: 'p1' }]);
        // Cmd+Shift+Z でやり直す
        await page.keyboard.press(`${MOD}+Shift+z`);
        await env.pump();
        await expect.poll(() => chipTexts(page, 'r1', 'c_link')).toEqual(['みかん', 'ぶどう']);
        expect(env.relationsOnDisk().relations.rel1.pairs).toEqual([{ a: 'r1', b: 'p2' }, { a: 'r3', b: 'p1' }, { a: 'r1', b: 'p4' }]);
        expect(await chipTexts(page, 'r3', 'c_link')).toEqual(['りんご']);
    });

    // レビューで替えた（spec のエッジケース）: 同じファイルの中の切り取り・貼り付けはつながりを新しい id へ付け替える（下のテスト・rc.17 と同じ）。
    // 見つからない組になるのは、消して足し直した（id の変わる）ノード・ほかのファイルへの移動
    test('DBR-AC-2: ノードを消して足し直す（id が変わる — 切り取り・貼り付けでない）と、そのつながりは見つからない組になる（出ない — 30 日で消える / Clean Unused Files で消せる）', async ({ page }) => {
        const env = await boot(page, linked([['r1', 'p2']]), );
        await expect.poll(() => chipTexts(page, 'r1', 'c_link')).toEqual(['みかん']);
        // 商品を開いて、p2 の行を消して同じ文字の行を末尾に足す（新しい id）
        await env.openFile(env.productsPath);
        await expect.poll(() => chipTexts(page, 'p2', 'c_back')).toEqual(['A-001']);
        await page.evaluate(() => {
            const m = (window as any).Outliner.getModel();
            m.removeNode('p2');
            const n = m.addNode(null, 'p4', 'みかん');
            (window as any).__newId = n.id;
            (window as any).Outliner.flushSync();
        });
        await env.flushToDisk(env.productsPath);
        await env.openFile(env.ordersPath);
        await env.notifyChanged(env.productsPath);
        await env.pump();
        await expect.poll(() => chipTexts(page, 'r1', 'c_link')).toEqual([]);
        expect(H.rel.findDanglingPairs(env.note).relations.map((d: any) => [d.relId, d.pairs.map((p: any) => [p.a, p.b])])).toEqual([['rel1', [['r1', 'p2']]]]);
    });

    test('DBR-AC-2: 同じファイルの中で行を切り取って貼ると、そのつながりは新しい id へ付け替わり（相手の逆向きの列にも出る）、1 回の Cmd+Z で戻る（rc.17 の「セルの値が付いてくる」と同じ — 前は見つからない組になった）', async ({ page }) => {
        const env = await boot(page, linked([['r1', 'p2'], ['r2', 'p4']]));
        await expect.poll(() => chipTexts(page, 'r2', 'c_link')).toEqual(['ぶどう']);
        // Outliner Mode で r2・r3 を切り取り、r1 の後ろへ貼る（2 行なので行として貼る — id が変わる）
        await page.evaluate(() => (window as any).Outliner.setViewMode('outliner'));
        await page.locator('.outliner-node[data-id="r2"] .outliner-text').click();
        await page.keyboard.press('Shift+ArrowDown');   // 1 回目は今の行だけ
        await page.keyboard.press('Shift+ArrowDown');
        await page.keyboard.press(`${MOD}+x`);
        const clip = await page.evaluate(() => (window as any).__testApi.messages.filter((m: any) => m.type === 'saveOutlinerClipboard').pop());
        expect(clip.isCut).toBe(true);
        expect(clip.nodes.map((n: any) => n.id)).toEqual(['r2', 'r3']);
        await page.locator('.outliner-node[data-id="r1"] .outliner-text').click();
        await page.keyboard.press('End');
        await page.evaluate((t) => {
            const el = document.querySelector('.outliner-node[data-id="r1"] .outliner-text') as HTMLElement;
            el.focus();
            const ev = new ClipboardEvent('paste', { clipboardData: new DataTransfer(), bubbles: true, cancelable: true });
            ev.clipboardData!.setData('text/plain', t);
            el.dispatchEvent(ev);
        }, clip.plainText);
        const r2b = await page.evaluate(() => { const m = (window as any).Outliner.getModel(); return Object.keys(m.nodes).find((id) => m.nodes[id].text === 'A-002'); });
        expect(r2b && r2b !== 'r2').toBeTruthy();
        await env.pump();
        expect(env.relationsOnDisk().relations.rel1.pairs).toEqual([{ a: 'r1', b: 'p2' }, { a: r2b, b: 'p4' }]);
        expect(await linkIds(page, r2b, 'c_link')).toEqual(['p4']);
        // 1 回の Cmd+Z で貼り付けごと戻る（つながりも前の id へ）
        await page.keyboard.press(`${MOD}+z`);
        await env.pump();
        expect(env.relationsOnDisk().relations.rel1.pairs).toEqual([{ a: 'r1', b: 'p2' }, { a: 'r2', b: 'p4' }]);
        await page.keyboard.press(`${MOD}+Shift+z`);
        await env.pump();
        expect(env.relationsOnDisk().relations.rel1.pairs).toEqual([{ a: 'r1', b: 'p2' }, { a: r2b, b: 'p4' }]);
        // 商品を開くと、逆向きの列の p4 の行に貼った行（A-002）が出る
        await env.openFile(env.productsPath);
        await expect.poll(() => chipTexts(page, 'p4', 'c_back')).toEqual(['A-002']);
    });

    test('DBR-AC-2: 貼り付けは画面に出ている組だけを置き換え、相手のノードが見つからない組（出していない — ほかの画面の undo で戻るかもしれない）は外さない。Delete は全部外す', async ({ page }) => {
        // r1 = [みかん, (消えた p9)]
        const env = await boot(page, linked([['r1', 'p2'], ['r1', 'p9'], ['r2', 'p4']]));
        await expect.poll(() => chipTexts(page, 'r1', 'c_link')).toEqual(['みかん']);
        expect(await linkIds(page, 'r1', 'c_link')).toEqual(['p2', 'p9']);
        // r2（[ぶどう]）を copy して r1 に貼る → 見えている みかん だけを置き換える（p9 は残す — 前は黙って外した）
        await page.click(cell('r2', 'c_link'));
        await page.keyboard.press(`${MOD}+c`);
        await page.click(cell('r1', 'c_link'));
        await page.keyboard.press(`${MOD}+v`);
        await env.pump();
        expect(await chipTexts(page, 'r1', 'c_link')).toEqual(['ぶどう']);
        expect((env.relationsOnDisk().relations.rel1.pairs as any[]).filter((p) => p.a === 'r1').map((p) => p.b)).toEqual(['p9', 'p4']);
        // Delete は全部外す（空にしたセルに後から戻ってこない）
        await page.keyboard.press('Delete');
        await env.pump();
        expect((env.relationsOnDisk().relations.rel1.pairs as any[]).filter((p) => p.a === 'r1')).toEqual([]);
    });

    test('DBR-AC-2: 中間のファイルが読めない間の Cmd+Z（DB リンクの付け外しを戻す）は送れないので組はそのまま、通し番号も進めない — 読めるようになってからの次の Cmd+Z でまとめて戻す', async ({ page }) => {
        const env = await boot(page, linked([['r1', 'p2']]));
        await expect.poll(() => chipTexts(page, 'r1', 'c_link')).toEqual(['みかん']);
        // 文字を打つ（undo 1）→ r2 に ぶどう を付ける（undo 2）
        await typeInOutline(page, 'r3', 'x');
        await pickInCell(page, env, 'r2', 'c_link', 'ぶどう', 'ぶどう');
        await env.pump();
        expect(env.relationsOnDisk().relations.rel1.pairs).toEqual([{ a: 'r1', b: 'p2' }, { a: 'r2', b: 'p4' }]);
        // 中間のファイルが読めなくなる → Cmd+Z: 付け外しを戻せない（送らない）
        const relPath = path.join(env.note, 'outline.relations');
        const good = fs.readFileSync(relPath, 'utf8');
        fs.writeFileSync(relPath, '{ broken');
        await env.notifyRelationsChanged();
        await env.pump();
        await page.click(cell('r1', 'c_link'));
        await page.keyboard.press(`${MOD}+z`);
        await env.pump();
        expect(env.sentToHost.filter((m) => m.type === 'outlinerDbRelationEdit')).toHaveLength(1);
        // 直す → 次の Cmd+Z で文字（undo 1）と一緒に、戻せなかった付け外し（undo 2）も戻す（前は通し番号だけ進んで戻らなかった）
        fs.writeFileSync(relPath, good);
        await env.notifyRelationsChanged();
        await env.pump();
        await page.click(cell('r1', 'c_link'));
        await page.keyboard.press(`${MOD}+z`);
        await env.pump();
        expect(await nodeText(page, 'r3')).toBe('A-003');
        expect(env.relationsOnDisk().relations.rel1.pairs).toEqual([{ a: 'r1', b: 'p2' }]);
    });
});
