/**
 * outliner-db-link.spec.ts — Database Mode の DB リンク列（spec 20261207-1302-outliner-db-link — 実験）
 *
 * AC-1: 列の種類に「DB リンク」を足せ、作るときに note の中の .out（参照が切れていないもの）を検索して選べる。
 *       各セルで相手のノードを検索していくつでも選べ、セルには id だけが保存される（自分自身の .out も相手にできる）
 * AC-2: 表示する文字はそのつど相手から引く（相手のノードの文字を変えるとセルの表示も変わる）。相手やノードが消えたら
 *       「見つかりません」で id は残る
 *
 * spec 20261211-1033-db-relations-two-way（双方向）で D1 / D4 が替わった: セルの値（つながった node の id）は .out に持たず、note の直下の
 * outline.relations に組として持つ。ここの fixture（columns の target + rowValues のセルの id）は rc.14〜17 の「古い形」で、開いたときに
 * 新しい形へ移る（D7 — boot の pump で移す往復まで流す）。だからセルの値は Outliner.getDbLinkIds（つながりの組から）で見る（cellValue）。
 * 相手のノードが見つからない組は「見つかりません」でなく出さない（D5 — 古い形のまま移せない列は今までどおり「見つかりません」）。
 * 新しい振る舞い（両側に出る・列ごと消す・相手の行へ飛ぶ）は test/specs/outliner-db-relations.spec.ts（DBR-AC-2）。
 *
 * ハーネス: test/build-standalone-notes.js → test/html/standalone-notes.html（本番と同じ outliner.js）。host は本物（Node 側の
 * handleNotesMessage + NotesFileManager を一時フォルダの note に対して呼ぶ — mock は vscode だけ）。webview → host の message は
 * テストの bridge が記録したもの（DB リンクの頼み・syncData）をそのまま host に渡し、host → webview は __testApi.emitHostMessage で
 * 返す（canvas-notes.spec.ts と同じ往復）。相手の .out の外からの書き換えは、本番の notesEditorProvider の *.out の watcher が送る
 * outlinerDbLinkChanged（url は正典 dbLinkUrlOf）を同じ形で送る。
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

// 直す前の webview で落ちることを確かめるとき（counterfactual）だけ、別に組んだハーネスを渡す（既定は本物の standalone-notes.html）
const HARNESS = process.env.DBL_HARNESS || '/standalone-notes.html';
const STANDALONE = process.env.DBL_STANDALONE_HARNESS || '/standalone-outliner.html';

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

const PRODUCTS: Row[] = [
    { id: 'p1', text: 'りんご', children: [{ id: 'p1a', text: '赤いりんご' }, { id: 'p1b', text: '青いりんご' }] },
    { id: 'p2', text: 'みかん' },
    { id: 'p3', text: '**太字**の梨' },
    { id: 'p4', text: 'ぶどう' },
];

/** 一時フォルダの note（注文 = 開いている DB・商品・顧客・壊れた .out）と、webview ⇄ 本物の host の往復 */
async function boot(page: Page, opts?: { columns?: (u: Record<string, string>) => any[]; rowValues?: Record<string, Record<string, unknown>>; viewMode?: string; relations?: (ids: Record<string, string>) => Record<string, unknown> }) {
    const note = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'dblink-notes-')));
    dirs.push(note);
    const fm = new H.NotesFileManager(note);
    fm.loadStructure();
    const ordersPath: string = fm.createFile('注文', null, null);
    const productsPath: string = fm.createFile('商品', null, null);
    const customersPath: string = fm.createFile('顧客', null, null);
    const brokenPath: string = fm.createFile('壊れた', null, null);
    const folder = path.basename(note);
    const idOf = (p: string) => path.basename(p, '.out');
    const urls = {
        orders: L.buildOutLink(folder, idOf(ordersPath)),
        products: L.buildOutLink(folder, idOf(productsPath)),
        customers: L.buildOutLink(folder, idOf(customersPath)),
        broken: L.buildOutLink(folder, idOf(brokenPath)),
    };
    const ids = { orders: idOf(ordersPath), products: idOf(productsPath), customers: idOf(customersPath) };
    // spec 20261211-1033: 新しい形のつながり（outline.relations）を最初から置く fixture
    if (opts && opts.relations) { fs.writeFileSync(path.join(note, 'outline.relations'), JSON.stringify({ version: 1, relations: opts.relations(ids) }, null, 2)); }
    fs.writeFileSync(productsPath, JSON.stringify(outData('商品', PRODUCTS), null, 2));
    fs.writeFileSync(customersPath, JSON.stringify(outData('顧客', [{ id: 'c1', text: '山田' }, { id: 'c2', text: '佐藤' }]), null, 2));
    fs.writeFileSync(brokenPath, '{ "version": 1, "nodes": {');   // 壊れた .out（参照が切れている扱い — 候補に出さない）
    const columns = [{ id: 'col_outliner', type: 'outliner', name: 'Outline', width: 200 } as any].concat(opts && opts.columns ? opts.columns(urls) : []);
    const orders = outData('注文', [{ id: 'r1', text: 'A-001' }, { id: 'r2', text: 'A-002' }, { id: 'r3', text: 'A-003' }], { viewMode: (opts && opts.viewMode) || 'database', columns });
    for (const [rid, cv] of Object.entries((opts && opts.rowValues) || {})) { orders.nodes[rid].columnValues = cv; }
    fs.writeFileSync(ordersPath, JSON.stringify(orders, null, 2));
    fm.openFile(ordersPath);

    const fromHost: any[] = [];
    const sender = { postMessage: (m: unknown) => { fromHost.push(JSON.parse(JSON.stringify(m))); } };
    const platform: any = {
        navigateInAppLink: () => { /* noop */ }, openExternalLink: () => { /* noop */ }, savePanelCollapsed: () => { /* noop */ },
        saveLastOpenedFile: () => { /* noop */ }, mdMainClosed: () => { /* noop */ }, getAllNoteFolders: () => [note],
        showInformationMessage: () => { /* noop */ },
    };
    const sentToHost: any[] = [];

    await page.goto(HARNESS);
    await page.waitForFunction(() => (window as any).__testApi?.ready);
    // 日本語の画面（本番は host が locale の webviewMessages を渡す。outliner.js の i18n は window.__outlinerMessages の同じ object を読む）
    await page.evaluate(({ fileList, cur, structure, folderName, m }) => {
        Object.assign((window as any).__outlinerMessages, m);
        (window as any).__testApi.initNotesPanel(fileList, cur, structure, null, folderName);
    }, { fileList: fm.listFiles(), cur: ordersPath, structure: fm.getStructureForWebview(), folderName: folder, m: JA });
    await page.evaluate(({ outPath, data, id }) => {
        (window as any).__testApi.emitHostMessage({ type: 'updateData', kind: 'out', fileChangeId: id, outFileKey: outPath, data });
    }, { outPath: ordersPath, data: JSON.parse(fs.readFileSync(ordersPath, 'utf8')), id: fm.getFileChangeId() });

    /** webview が送った DB リンクの頼み・syncData を本物の host に渡し、host の返事を webview に返す（返事が無くなるまで） */
    async function pump(): Promise<any[]> {
        const handled: any[] = [];
        for (let round = 0; round < 10; round++) {
            await page.waitForTimeout(20);   // 頼みは次の tick にまとめて出る
            const msgs: any[] = await page.evaluate(() => {
                const api = (window as any).__testApi;
                const syncs: any[] = [];
                for (let i = api.messages.length - 1; i >= 0; i--) {
                    if (api.messages[i] && api.messages[i].type === 'syncData') { syncs.unshift(api.messages.splice(i, 1)[0]); }
                }
                return api.notesMessages.splice(0).concat(syncs);
            });
            if (msgs.length === 0) { break; }
            for (const m of msgs) {
                handled.push(m);
                sentToHost.push(m);
                await H.mh.handleNotesMessage(m, fm, sender, platform);
            }
            const out = fromHost.splice(0);
            for (const r of out) { await page.evaluate((x) => { (window as any).__testApi.emitHostMessage(x); }, r); }
        }
        return handled;
    }
    /** 本番の *.out の watcher と同じ知らせ（相手の .out が外で変わった） */
    async function notifyChanged(outPath: string) {
        const url = H.dbl.dbLinkUrlOf(note, outPath);
        await page.evaluate((u) => { (window as any).__testApi.emitHostMessage({ type: 'outlinerDbLinkChanged', urls: [u] }); }, url);
    }
    /** 画面の編集を host に送って .out に書かせる（本番の保存と同じ syncData → saveCurrentFile → 書き込み） */
    async function flushToDisk(): Promise<any> {
        await page.evaluate(() => { (window as any).Outliner.flushSync(); });
        await pump();
        fm.flushSave();
        return JSON.parse(fs.readFileSync(ordersPath, 'utf8'));
    }
    await pump();
    const relations = (): any => { const p = path.join(note, 'outline.relations'); return fs.existsSync(p) ? JSON.parse(fs.readFileSync(p, 'utf8')) : null; };
    return { note, fm, folder, ids, ordersPath, productsPath, customersPath, brokenPath, urls, pump, notifyChanged, flushToDisk, sentToHost, relations };
}

const header = (colId: string) => `.outliner-col-header[data-col-id="${colId}"]`;
const cell = (rowId: string, colId: string) => `.outliner-tree > .outliner-cell-dblink[data-node-id="${rowId}"][data-col-id="${colId}"]`;
// spec 20261211-1033: chip は軽く描く（ふつうのセルは文字だけの span・アクティブなセルは文字の span と ×）— どちらも文字だけを読む
const chipTexts = (page: Page, rowId: string, colId: string) =>
    page.$$eval(`${cell(rowId, colId)} .outliner-dblink-chip`, (els) => els.map((e) => (e.querySelector('.outliner-dblink-chip-label') || e).textContent));
// spec 20261211-1033 D1: セルの値はつながりの組から（.out の columnValues には持たない）。古い形のまま移せない列は columnValues のまま
const cellValue = (page: Page, rowId: string, colId: string) => page.evaluate(({ rowId, colId }) => (window as any).Outliner.getDbLinkIds(rowId, colId), { rowId, colId });
// eslint-disable-next-line @typescript-eslint/no-var-requires
const RelCore = require('../../src/shared/outline-relations-core.js');
/** 古い形の列（rc.14〜17）を移したつながりの id（D7 — .out の id と列の id で決まる） */
const migratedRel = (env: any, colId: string, outKey: 'orders' | 'customers' = 'orders') => RelCore.legacyRelationIdOf(env.ids[outKey], colId);
const MOD = process.platform === 'darwin' ? 'Meta' : 'Control';
const clip = (page: Page) => page.evaluate(() => navigator.clipboard.readText());
const setClip = (page: Page, t: string) => page.evaluate((t) => navigator.clipboard.writeText(t), t);
/** 選択モードで枠の付いたセル（受け口に focus） */
const selectedCell = (page: Page) => page.evaluate(() => {
    const ae = document.activeElement as HTMLElement | null;
    const framed = Array.from(document.querySelectorAll('.outliner-tree > .is-cell-selected')) as HTMLElement[];
    if (!ae || !ae.classList.contains('outliner-table-sel-proxy') || framed.length !== 1) return null;
    const c = framed[0];
    return c.classList.contains('outliner-node') ? `${c.dataset.id}/outline` : `${c.dataset.nodeId}/${c.dataset.colId}`;
});

/** 列ヘッダーのメニュー →「Insert column to the right」で「列を追加」を開く */
async function openAddColumn(page: Page, colId = 'col_outliner') {
    await page.click(`${header(colId)} .outliner-col-menu-btn`);
    await page.locator('.outliner-col-ctx-menu .outliner-col-ctx-item', { hasText: 'Insert column to the right' }).click();
    await expect(page.locator('.outliner-add-col-dialog')).toBeVisible();
}

test.describe('DB リンク列（実験）', () => {
    test('DBL-AC-1: 列の種類に「DB リンク」があり、作るときに note の中の .out（参照が切れていないもの）を名前で絞って選べる。相手を選ばないと作らない', async ({ page }) => {
        const env = await boot(page);
        await openAddColumn(page);
        const dlg = page.locator('.outliner-add-col-dialog');
        const typeSel = dlg.locator('.outliner-add-col-type');
        await expect(typeSel.locator('option[value="dblink"]')).toHaveText('DB リンク（試験中）');
        await expect(dlg.locator('.outliner-add-col-dblink')).toBeHidden();
        await typeSel.selectOption('dblink');
        await expect(dlg.locator('.outliner-add-col-dblink')).toBeVisible();
        await expect(dlg.locator('.outliner-add-col-dblink-search')).toHaveAttribute('placeholder', 'アウトラインを名前で探す');
        await expect(dlg.locator('.outliner-add-col-dblink-status')).toHaveText('読み込んでいます…');
        const handled = await env.pump();
        expect(handled.filter((m) => m.type === 'outlinerDbLinkCandidates')).toHaveLength(1);
        // 候補 = ツリーの順（台帳の rootIds）の .out のうち、リンクが解けて読めるもの（壊れた .out は出さない）。開いている .out 自身にも印
        const s = env.fm.getStructure();
        const inTree = s.rootIds.map((id: string) => s.items[id].title);
        expect(inTree).toContain('壊れた');
        const titles = dlg.locator('.outliner-add-col-dblink-title');
        await expect(titles).toHaveText(inTree.filter((t: string) => t !== '壊れた'));
        await expect(titles).toHaveCount(3);
        await expect(dlg.locator('.outliner-add-col-dblink-item', { hasText: '注文' }).locator('.outliner-add-col-dblink-self')).toHaveText('（このアウトライン）');
        await expect(dlg.locator('.outliner-add-col-dblink-self')).toHaveCount(1);
        // 相手を選ばずに「追加」→ 作らない（知らせて検索欄へ）
        await dlg.locator('.outliner-add-col-name').fill('品目');
        await dlg.locator('.outliner-add-col-submit').click();
        await expect(dlg.locator('.outliner-add-col-dblink-status')).toHaveText('リンクするアウトラインを選んでください');
        await expect(dlg.locator('.outliner-add-col-dblink-search')).toBeFocused();
        expect(await page.evaluate(() => (window as any).Outliner.getModel().columns.length)).toBe(1);
        // 名前で絞る（全角・半角・大文字小文字はそろえる）→ ↓ Enter で選ぶ
        await dlg.locator('.outliner-add-col-dblink-search').fill('商');
        await expect(titles).toHaveText(['商品']);
        await dlg.locator('.outliner-add-col-dblink-search').fill('');
        // ↑↓ で光らせ Enter で選ぶ（列は作らない — 「追加」で作る）
        const idx = inTree.filter((t: string) => t !== '壊れた').indexOf('商品');
        for (let i = 0; i < idx; i++) { await page.keyboard.press('ArrowDown'); }
        await page.keyboard.press('Enter');
        await expect(dlg.locator('.outliner-add-col-dblink-item[aria-selected="true"] .outliner-add-col-dblink-title')).toHaveText('商品');
        await expect(dlg).toBeVisible();
        await dlg.locator('.outliner-add-col-submit').click();
        await env.pump();   // spec 20261211-1033 D3: 列は host がつながりと相手の逆向きの列を書いた答えで足す
        await expect(dlg).toHaveCount(0);
        const cols = await page.evaluate(() => JSON.parse(JSON.stringify((window as any).Outliner.getModel().columns)));
        expect(cols).toHaveLength(2);
        // 列の設定（20261211-1033 D1 — 20261207-1302 D4 の target は替わった）: つながりの id と side。相手（商品）はつながりの b 側。名前は入れたもの
        expect(cols[1]).toMatchObject({ type: 'dblink', name: '品目', side: 'a' });
        expect(cols[1].target).toBeUndefined();
        expect(env.relations().relations[cols[1].relation].b.outId).toBe(env.ids.products);
        await expect(page.locator(`.outliner-tree > .outliner-cell-dblink[data-col-id="${cols[1].id}"]`)).toHaveCount(3);
    });

    test('DBL-AC-1: 相手を選ぶと、列の名前が空なら相手の名前が入る。選び直すと（名前を書き換えていなければ）新しい相手の名前に替わる', async ({ page }) => {
        const env = await boot(page);
        await openAddColumn(page);
        const dlg = page.locator('.outliner-add-col-dialog');
        // 「列を追加」の文字は画面の言葉（英語と日本語を混ぜない）
        await expect(dlg.locator('.outliner-add-col-label')).toHaveText('列を追加');
        await expect(dlg.locator('.outliner-add-col-name')).toHaveAttribute('placeholder', '列名');
        await expect(dlg.locator('.outliner-add-col-type option')).toHaveText(['テキスト', 'マルチセレクト', '日付', '日付と時刻', 'DB リンク（試験中）']);
        await expect(dlg.locator('.outliner-add-col-cancel')).toHaveText('キャンセル');
        await expect(dlg.locator('.outliner-add-col-submit')).toHaveText('追加');
        await dlg.locator('.outliner-add-col-type').selectOption('dblink');
        await env.pump();
        const name = dlg.locator('.outliner-add-col-name');
        await dlg.locator('.outliner-add-col-dblink-item', { hasText: '顧客' }).click();
        await expect(name).toHaveValue('顧客');
        // 選び直す: 入れた名前のままなら新しい相手の名前に（「顧客」のまま商品へのリンクの列を作らない）
        await dlg.locator('.outliner-add-col-dblink-item', { hasText: '商品' }).click();
        await expect(name).toHaveValue('商品');
        await dlg.locator('.outliner-add-col-dblink-item', { hasText: '顧客' }).click();
        await expect(name).toHaveValue('顧客');
        await dlg.locator('.outliner-add-col-submit').click();
        await env.pump();   // 20261211-1033 D3: host の答えで列を足す
        let cols = await page.evaluate(() => JSON.parse(JSON.stringify((window as any).Outliner.getModel().columns)));
        // 20261211-1033 D1: 相手は列の target でなく、つながりの b 側
        expect(cols[1]).toMatchObject({ type: 'dblink', name: '顧客', side: 'a' });
        expect(env.relations().relations[cols[1].relation].b.outId).toBe(env.ids.customers);
        // 名前を書き換えたあとは、選び直しても名前はそのまま
        await openAddColumn(page);
        await dlg.locator('.outliner-add-col-type').selectOption('dblink');
        await env.pump();
        await dlg.locator('.outliner-add-col-dblink-item', { hasText: '商品' }).click();
        await expect(name).toHaveValue('商品');
        await name.fill('買った品');
        await dlg.locator('.outliner-add-col-dblink-item', { hasText: '顧客' }).click();
        await expect(name).toHaveValue('買った品');
        await dlg.locator('.outliner-add-col-submit').click();
        await env.pump();
        cols = await page.evaluate(() => JSON.parse(JSON.stringify((window as any).Outliner.getModel().columns)));
        expect(cols[1]).toMatchObject({ type: 'dblink', name: '買った品', side: 'a' });
        expect(env.relations().relations[cols[1].relation].b.outId).toBe(env.ids.customers);
    });

    test('DBL-AC-1: 一覧で付け外ししても、スクロールの位置と ↑↓ で光らせた項目はそのまま（続けて選べる）。host の答え・自分自身の保存の送信でも崩れず、文字が変わっていないセルは描き直さない', async ({ page }) => {
        const env = await boot(page, {
            columns: (u) => [
                { id: 'c_link', type: 'dblink', name: '品目', width: 260, target: u.products },
                { id: 'c_self', type: 'dblink', name: '関連', width: 200, target: u.orders },
            ],
            rowValues: { r2: { c_self: ['r1'] }, r3: { c_self: ['r2'] } },
        });
        const many = Array.from({ length: 60 }, (_, i) => ({ id: `m${i}`, text: `品目 ${String(i).padStart(2, '0')}` }));
        fs.writeFileSync(env.productsPath, JSON.stringify(outData('商品', many), null, 2));
        await env.notifyChanged(env.productsPath);
        await env.pump();
        const dd = page.locator('.outliner-dblink-dropdown');
        const state = () => dd.evaluate((el) => ({ top: el.scrollTop, hl: (el.querySelector('.outliner-dblink-item.is-highlighted') as HTMLElement | null)?.dataset.dblinkId || null }));
        // 編集モード → ▾（何も打たずに全部）→ ↓ で 40 番目へ（一覧はスクロールする）
        await page.dblclick(cell('r1', 'c_link'));
        await page.locator(`${cell('r1', 'c_link')} .outliner-cell-dblink-btn`).click();
        await env.pump();
        await expect(dd.locator('.outliner-dblink-item')).toHaveCount(60);
        for (let i = 0; i < 40; i++) { await page.keyboard.press('ArrowDown'); }
        const before = await state();
        expect(before.hl).toBe('m39');
        expect(before.top).toBeGreaterThan(100);
        // 隣の項目を押して付ける → 一覧は作り直すが、スクロールも光らせた項目もそのまま
        await dd.locator('.outliner-dblink-item[data-dblink-id="m38"]').click();
        expect(await cellValue(page, 'r1', 'c_link')).toEqual(['m38']);
        expect(await state()).toEqual(before);
        // host の答え（相手の文字が変わった）でも崩れない
        many[5].text = '品目 05（改）';
        fs.writeFileSync(env.productsPath, JSON.stringify(outData('商品', many), null, 2));
        await env.notifyChanged(env.productsPath);
        await env.pump();
        await expect(dd.locator('.outliner-dblink-item[data-dblink-id="m5"] .outliner-dblink-item-label')).toHaveText('品目 05（改）');
        expect(await state()).toEqual(before);
        // そのまま Enter = 光らせた項目（m39）を付けて閉じる
        await page.keyboard.press('Enter');
        expect(await cellValue(page, 'r1', 'c_link')).toEqual(['m38', 'm39']);
        await expect(dd).toHaveCount(0);
        // 自分自身が相手の列: ↓ で光らせて別の項目を付ける → 保存の送信（文字は変わらない）→ 光りはそのまま・ほかのセルは描き直さない
        await page.dblclick(cell('r1', 'c_self'));
        await page.locator(`${cell('r1', 'c_self')} .outliner-cell-dblink-btn`).click();
        await env.pump();
        await expect(dd.locator('.outliner-dblink-item-label')).toHaveText(['A-001', 'A-002', 'A-003']);
        await page.keyboard.press('ArrowDown');
        await page.keyboard.press('ArrowDown');
        await page.evaluate(() => {
            (window as any).__chipR2 = document.querySelector('.outliner-tree > .outliner-cell-dblink[data-node-id="r2"][data-col-id="c_self"] .outliner-dblink-chip');
            (window as any).__chipR3 = document.querySelector('.outliner-tree > .outliner-cell-dblink[data-node-id="r3"][data-col-id="c_self"] .outliner-dblink-chip');
        });
        await dd.locator('.outliner-dblink-item[data-dblink-id="r3"]').click();
        await page.evaluate(() => (window as any).Outliner.flushSync());
        await page.waitForTimeout(50);
        expect((await state()).hl).toBe('r2');
        expect(await page.evaluate(() => [(window as any).__chipR2.isConnected, (window as any).__chipR3.isConnected])).toEqual([true, true]);
        // 行の文字が変わった（r2）→ その id を持つセル（r3 の「関連」）だけ描き直し、一覧の光りもそのまま
        await page.evaluate(() => { (window as any).Outliner.getModel().updateText('r2', 'A-002（変更）'); (window as any).Outliner.flushSync(); });
        await expect.poll(() => chipTexts(page, 'r3', 'c_self')).toEqual(['A-002（変更）']);
        expect(await page.evaluate(() => [(window as any).__chipR2.isConnected, (window as any).__chipR3.isConnected])).toEqual([true, false]);
        await expect(dd.locator('.outliner-dblink-item[data-dblink-id="r2"] .outliner-dblink-item-label')).toHaveText('A-002（変更）');
        expect((await state()).hl).toBe('r2');
        await page.keyboard.press('Enter');
        expect(await cellValue(page, 'r1', 'c_self')).toEqual(['r3', 'r2']);
    });

    test('DBL-AC-1: セルで相手のノードを検索していくつでも選べ、.out のセルには node の id だけが保存される', async ({ page }) => {
        const env = await boot(page, { columns: (u) => [{ id: 'c_link', type: 'dblink', name: '品目', width: 260, target: u.products }] });
        // ダブルクリック = 編集（セルの中のカーソル）。打つと相手のノードで絞った一覧
        await page.dblclick(cell('r1', 'c_link'));
        await expect(page.locator(`${cell('r1', 'c_link')} .outliner-dblink-input`)).toBeFocused();
        await page.keyboard.type('りんご');
        await env.pump();
        await expect(page.locator('.outliner-dblink-dropdown')).toBeVisible();
        await expect(page.locator('.outliner-dblink-dropdown .outliner-dblink-item-label')).toHaveText(['りんご', '赤いりんご', '青いりんご']);
        // 絞ったときは祖先の名前を添える（階層の手がかり）
        await expect(page.locator('.outliner-dblink-dropdown .outliner-dblink-item').nth(1).locator('.outliner-dblink-item-path')).toHaveText('りんご');
        await page.locator('.outliner-dblink-dropdown .outliner-dblink-item', { hasText: '赤いりんご' }).click();
        await page.locator('.outliner-dblink-dropdown .outliner-dblink-item').nth(0).click();
        expect(await chipTexts(page, 'r1', 'c_link')).toEqual(['赤いりんご', 'りんご']);
        // 打ち直して 3 つ目（マーカーは外した文字で出る・探せる）
        await page.locator(`${cell('r1', 'c_link')} .outliner-dblink-input`).fill('太字');
        await expect(page.locator('.outliner-dblink-dropdown .outliner-dblink-item-label')).toHaveText(['太字の梨']);
        await page.keyboard.press('ArrowDown');
        await page.keyboard.press('Enter');   // 光らせた項目を付けて閉じる（選択モードの同じセルへ）
        await expect(page.locator('.outliner-dblink-dropdown')).toHaveCount(0);
        expect(await chipTexts(page, 'r1', 'c_link')).toEqual(['赤いりんご', 'りんご', '太字の梨']);
        await expect(page.locator(cell('r1', 'c_link'))).toHaveClass(/is-cell-selected/);
        // 選択モードの ▾ = 何も打たなくても全部（深さで字下げ）。選ぶと付けて閉じる
        await page.locator(`${cell('r1', 'c_link')} .outliner-cell-dblink-btn`).click();
        await expect(page.locator('.outliner-dblink-dropdown .outliner-dblink-item-label')).toHaveText(['りんご', '赤いりんご', '青いりんご', 'みかん', '太字の梨', 'ぶどう']);
        await expect(page.locator('.outliner-dblink-dropdown .outliner-dblink-item[aria-selected="true"] .outliner-dblink-item-label')).toHaveText(['りんご', '赤いりんご', '太字の梨']);
        await page.locator('.outliner-dblink-dropdown .outliner-dblink-item', { hasText: 'みかん' }).click();
        await expect(page.locator('.outliner-dblink-dropdown')).toHaveCount(0);
        expect(await chipTexts(page, 'r1', 'c_link')).toEqual(['赤いりんご', 'りんご', '太字の梨', 'みかん']);
        // chip の × で外す（undo で戻る）
        await page.locator(`${cell('r1', 'c_link')} .outliner-dblink-chip[data-dblink-id="p1"] .outliner-dblink-chip-remove`).click();
        expect(await chipTexts(page, 'r1', 'c_link')).toEqual(['赤いりんご', '太字の梨', 'みかん']);
        // 保存される値（20261211-1033 D1 — 20261207-1302 D1 の「セルに id」は替わった）: 組（node の id どうし）を outline.relations にだけ。
        // .out の列はつながりの id と side、セルには何も持たない（相手の文字も写さない）
        expect(await cellValue(page, 'r1', 'c_link')).toEqual(['p1a', 'p3', 'p2']);
        await env.pump();
        expect(env.relations().relations[migratedRel(env, 'c_link')].pairs).toEqual([{ a: 'r1', b: 'p1a' }, { a: 'r1', b: 'p3' }, { a: 'r1', b: 'p2' }]);
        const disk = await env.flushToDisk();
        expect(disk.nodes.r1.columnValues?.c_link).toBeUndefined();
        const text = fs.readFileSync(env.ordersPath, 'utf8');
        for (const w of ['赤いりんご', 'みかん', '梨']) { expect(text).not.toContain(w); }
        expect(disk.columns.find((c: any) => c.id === 'c_link')).toEqual({ id: 'c_link', type: 'dblink', name: '品目', width: 260, relation: migratedRel(env, 'c_link'), side: 'a' });
        // セルは id・列は相手の .out のリンクだけ = ファイルを指さない: 掃除の数え方（正典 note-references）は変わらない —
        // 使っていない画像は今までどおり候補、ほかは何も候補にならず、数えきれない理由も出ない（壊れた .out は掃除を止めるので外す）
        fs.rmSync(env.brokenPath);
        fs.mkdirSync(path.join(env.note, 'images'), { recursive: true });
        fs.writeFileSync(path.join(env.note, 'images', 'zz-orphan.png'), Buffer.from('89504e470d0a1a0a', 'hex'));
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        const core = require('../../src/shared/cleanup-core');
        const cands = (await core.scanSingleNoteCore(env.note)).map((c: any) => String(c.relPath).split(path.sep).join('/'));
        expect(cands).toEqual(['images/zz-orphan.png']);
        expect((await core.scanNoteCleanup(env.note)).skipped).toEqual([]);
        // 検索も変わらない: セルの id では当たらない（行の文字では今までどおり当たる）
        const search = page.locator('.outliner-search-input');
        await search.fill('p1a');
        await expect(page.locator('.outliner-tree > .outliner-node')).toHaveCount(0);
        await search.fill('A-001');
        await expect(page.locator('.outliner-tree > .outliner-node')).toHaveCount(1);
    });

    test('DBL-AC-1: 自分自身の .out を相手にでき、同じファイルの別のノードを選べる（文字は画面の model から — 保存を待たない）', async ({ page }) => {
        const env = await boot(page);
        await openAddColumn(page);
        const dlg = page.locator('.outliner-add-col-dialog');
        await dlg.locator('.outliner-add-col-type').selectOption('dblink');
        await env.pump();
        await dlg.locator('.outliner-add-col-dblink-item', { hasText: '注文' }).click();
        await dlg.locator('.outliner-add-col-name').fill('関連');
        await dlg.locator('.outliner-add-col-submit').click();
        await env.pump();   // 20261211-1033 D3: 自分自身とつなぐと行き（[1]）と帰り（[2]）の 2 列
        const colId = await page.evaluate(() => (window as any).Outliner.getModel().columns[1].id);
        await page.dblclick(cell('r1', colId));
        await env.pump();
        await page.keyboard.type('A-00');
        await expect(page.locator('.outliner-dblink-dropdown .outliner-dblink-item-label')).toHaveText(['A-001', 'A-002', 'A-003']);
        await page.locator('.outliner-dblink-dropdown .outliner-dblink-item', { hasText: 'A-003' }).click();
        await page.keyboard.press('Escape');
        expect(await chipTexts(page, 'r1', colId)).toEqual(['A-003']);
        // 自分自身の答えは host が self と返す（一覧は送らない）
        const resolves = env.sentToHost.filter((m) => m.type === 'outlinerDbLinkResolve');
        expect(resolves.length).toBeGreaterThan(0);
        expect(resolves[resolves.length - 1].selfPath).toBe(env.ordersPath);
        // 同じファイルのノードの文字を変える → 保存の送信のあとで表示も変わる（AC-2 の「そのつど」— 自分自身の場合）
        await page.evaluate(() => {
            const m = (window as any).Outliner.getModel();
            m.updateText('r3', 'A-003（至急）');
            (window as any).Outliner.flushSync();
        });
        await expect.poll(() => chipTexts(page, 'r1', colId)).toEqual(['A-003（至急）']);
        expect(await cellValue(page, 'r1', colId)).toEqual(['r3']);
    });
});

test.describe('DB リンク列: 表示はそのつど相手から・消えたら「見つかりません」', () => {
    test('DBL-AC-2: 相手のノードの文字を外で変えると（watcher の知らせ）セルの表示も変わる。中身が同じなら一覧は送られない（stamp）', async ({ page }) => {
        const env = await boot(page, {
            columns: (u) => [{ id: 'c_link', type: 'dblink', name: '品目', width: 260, target: u.products }],
            rowValues: { r1: { c_link: ['p2', 'p1a'] }, r2: { c_link: ['p4'] } },
        });
        expect(await chipTexts(page, 'r1', 'c_link')).toEqual(['みかん', '赤いりんご']);
        expect(await chipTexts(page, 'r2', 'c_link')).toEqual(['ぶどう']);
        // 相手の .out を外で書き換える（node の文字を変える）
        const data = JSON.parse(fs.readFileSync(env.productsPath, 'utf8'));
        data.nodes.p2.text = 'みかん（愛媛）';
        fs.writeFileSync(env.productsPath, JSON.stringify(data, null, 2));
        env.sentToHost.length = 0;
        await env.notifyChanged(env.productsPath);
        await env.pump();
        expect(await chipTexts(page, 'r1', 'c_link')).toEqual(['みかん（愛媛）', '赤いりんご']);
        // 頼み直しは覚えた stamp を付けている（host が中身の hash と比べる）
        const req = env.sentToHost.find((m) => m.type === 'outlinerDbLinkResolve');
        expect(Object.keys(req.known)).toEqual([env.urls.products]);
        // 中身が同じままの知らせ → host は「同じ」とだけ答え（一覧を送らない）、表示はそのまま
        const answers: any[] = [];
        const orig = H.mh.handleNotesMessage;
        env.sentToHost.length = 0;
        await env.notifyChanged(env.productsPath);
        await page.waitForTimeout(20);
        const msgs: any[] = await page.evaluate(() => (window as any).__testApi.notesMessages.splice(0));
        for (const m of msgs) { await orig(m, env.fm, { postMessage: (x: unknown) => { answers.push(JSON.parse(JSON.stringify(x))); } }, { getAllNoteFolders: () => [env.note] }); }
        expect(answers).toHaveLength(1);
        expect(answers[0].results).toEqual([expect.objectContaining({ url: env.urls.products, unchanged: true, missing: false })]);
        expect(answers[0].results[0].nodes).toBeUndefined();
        for (const a of answers) { await page.evaluate((x) => { (window as any).__testApi.emitHostMessage(x); }, a); }
        expect(await chipTexts(page, 'r1', 'c_link')).toEqual(['みかん（愛媛）', '赤いりんご']);
    });

    // 20261211-1033 D5 で替わった: 見つからない組は「見つかりません」でなく出さない（組は残し、戻せばまた出る — missingSince は host が付ける）
    test('DBL-AC-2: 相手のノードが消えた・相手の .out が消えた・壊れた → その組は出さない（20261211-1033 D5）。組（id）は残す（戻せば出る）', async ({ page }) => {
        const env = await boot(page, {
            columns: (u) => [{ id: 'c_link', type: 'dblink', name: '品目', width: 260, target: u.products }],
            rowValues: { r1: { c_link: ['p2', 'p1a'] } },
        });
        expect(await chipTexts(page, 'r1', 'c_link')).toEqual(['みかん', '赤いりんご']);
        const original = fs.readFileSync(env.productsPath, 'utf8');
        // ノードが消えた
        const data = JSON.parse(original);
        delete data.nodes.p2;
        data.rootIds = data.rootIds.filter((x: string) => x !== 'p2');
        fs.writeFileSync(env.productsPath, JSON.stringify(data, null, 2));
        await env.notifyChanged(env.productsPath);
        await env.pump();
        expect(await chipTexts(page, 'r1', 'c_link')).toEqual(['赤いりんご']);
        await expect(page.locator(`${cell('r1', 'c_link')} .outliner-dblink-chip[data-dblink-id="p2"]`)).toHaveCount(0);
        expect(await cellValue(page, 'r1', 'c_link')).toEqual(['p2', 'p1a']);
        // 相手の .out が消えた。20261211-1033 のレビューで替えた: 列は「相手が無い」列（ヘッダーに印と説明・編集も一覧も開かない — 前は
        // 一覧に「見つかりません」を出して付け外しもできた。組は残す — 戻せば出る）
        fs.rmSync(env.productsPath);
        await env.notifyChanged(env.productsPath);
        await env.pump();
        expect(await chipTexts(page, 'r1', 'c_link')).toEqual([]);
        expect(await cellValue(page, 'r1', 'c_link')).toEqual(['p2', 'p1a']);
        await expect(page.locator(header('c_link'))).toHaveClass(/is-dblink-target-missing/);
        await page.dblclick(cell('r1', 'c_link'));
        await page.keyboard.type('x');
        await env.pump();
        await expect(page.locator('.outliner-dblink-dropdown')).toHaveCount(0);
        await page.keyboard.press('Escape');
        // 壊れた
        fs.writeFileSync(env.productsPath, '{ "nodes": ');
        await env.notifyChanged(env.productsPath);
        await env.pump();
        expect(await chipTexts(page, 'r1', 'c_link')).toEqual([]);
        // 戻すと出る（組を残したので）
        fs.writeFileSync(env.productsPath, original);
        await env.notifyChanged(env.productsPath);
        await env.pump();
        expect(await chipTexts(page, 'r1', 'c_link')).toEqual(['みかん', '赤いりんご']);
        await env.flushToDisk();
        expect(env.relations().relations[migratedRel(env, 'c_link')].pairs).toEqual([{ a: 'r1', b: 'p2' }, { a: 'r1', b: 'p1a' }]);
    });
});

test.describe('DB リンク列: 自分自身が相手の列と、行の切り取り・貼り付け', () => {
    const lastClip = (page: Page) => page.evaluate(() => (window as any).__testApi.messages.filter((m: any) => m.type === 'saveOutlinerClipboard').pop());
    /** Outliner Mode: そのノードの本文の末尾に focus して、text/plain を貼り付ける（同じ webview の内部の clipboard と同じ文字 = 内部の貼り付け） */
    async function pasteText(page: Page, nodeId: string, text: string): Promise<void> {
        await page.locator(`.outliner-node[data-id="${nodeId}"] .outliner-text`).click();
        await page.keyboard.press('End');
        await page.evaluate(({ id, t }) => {
            const el = document.querySelector(`.outliner-node[data-id="${id}"] .outliner-text`) as HTMLElement;
            el.focus();
            const ev = new ClipboardEvent('paste', { clipboardData: new DataTransfer(), bubbles: true, cancelable: true });
            ev.clipboardData!.setData('text/plain', t);
            el.dispatchEvent(ev);
        }, { id: nodeId, t: text });
    }
    const idOfText = (page: Page, text: string) => page.evaluate((t) => {
        const m = (window as any).Outliner.getModel();
        return Object.keys(m.nodes).filter((id) => m.nodes[id].text === t);
    }, text);

    // 20261211-1033 で替わった（レビューの指摘 — rc.17 からの後退を直した）: 組は .out に無いが、同じファイルの中の貼り付けでは貼ったノードの
    // つながりを新しい id へ付け替える（dbRelRemapPasted — 貼り付けと同じ 1 回の undo）。切り取り（移動）= 前の id の組を外して新しい id の
    // 組 / 写し = 新しい id の組を足す（rc.17 の「同じファイルの貼り付けはセルの値が付いてくる・自分自身が相手の列は新しい id へ」と同じ。
    // 双方向なので、貼った行を指していた行の側にも出る）。ほかのファイルへの貼り付け・消して打ち直した行は見つからない組（DBR-AC-2）
    test('DBL-AC-2: 同じファイルの中で行を切り取って貼ると、そのつながりは新しい id へ付け替わる（自分自身が相手の列も・ほかの相手の列も）。写して貼った行にもつながりが写る。1 回の Cmd+Z で戻る', async ({ page }) => {
        const env = await boot(page, {
            viewMode: 'outliner',
            columns: (u) => [
                { id: 'c_self', type: 'dblink', name: '関連', width: 200, target: u.orders },
                { id: 'c_prod', type: 'dblink', name: '品目', width: 200, target: u.products },
            ],
            rowValues: { r1: { c_self: ['r2', 'r3'], c_prod: ['p2', 'r2'] }, r3: { c_self: ['r2'] }, r2: { c_prod: ['p4'] } },
        });
        await expect(page.locator('.outliner-tree')).toHaveAttribute('data-view-mode', 'outliner');
        // 開いたときに移した（D7 — Outliner Mode でも）
        expect(await cellValue(page, 'r1', 'c_self')).toEqual(['r2', 'r3']);
        const selfRel = migratedRel(env, 'c_self');
        const prodRel = migratedRel(env, 'c_prod');
        const pairsOf = (rel: string) => (env.relations().relations[rel].pairs as any[]).map((p) => [p.a, p.b]);
        // r2・r3 を切り取って r1 の後ろへ（移動 — 2 行なので行として貼る）
        await page.locator('.outliner-node[data-id="r2"] .outliner-text').click();
        await page.keyboard.press('Shift+ArrowDown');   // 1 回目は今の行だけ
        await page.keyboard.press('Shift+ArrowDown');
        await page.keyboard.press(`${MOD}+x`);
        const clipX = await lastClip(page);
        expect(clipX.isCut).toBe(true);
        expect(clipX.nodes.map((n: any) => n.id)).toEqual(['r2', 'r3']);
        await pasteText(page, 'r1', clipX.plainText);
        const [r2b] = await idOfText(page, 'A-002');
        const [r3b] = await idOfText(page, 'A-003');
        expect(r2b && r3b).toBeTruthy();
        expect([r2b, r3b]).not.toContain('r2');
        // つながりは新しい id へ（自分自身が相手の列は両側・商品の列は行の側だけ）。貼った行にも付いてくる
        expect(await cellValue(page, 'r1', 'c_self')).toEqual([r2b, r3b]);
        expect(await cellValue(page, r3b, 'c_self')).toEqual([r2b]);
        expect(await cellValue(page, r2b, 'c_prod')).toEqual(['p4']);
        expect(await cellValue(page, 'r1', 'c_prod')).toEqual(['p2', 'r2']);   // 'r2' は商品に無い id（前から見つからない — 商品の側は付け替えない）
        await env.pump();
        expect(pairsOf(selfRel)).toEqual([['r1', r2b], ['r1', r3b], [r3b, r2b]]);
        expect(pairsOf(prodRel)).toEqual([['r1', 'p2'], ['r1', 'r2'], [r2b, 'p4']]);
        await page.evaluate(() => (window as any).Outliner.setViewMode('database'));
        await env.pump();
        expect(await chipTexts(page, 'r1', 'c_self')).toEqual(['A-002', 'A-003']);
        expect(await chipTexts(page, r3b, 'c_self')).toEqual(['A-002']);
        expect(await chipTexts(page, r2b, 'c_prod')).toEqual(['ぶどう']);
        await env.flushToDisk();
        expect(H.rel.findDanglingPairs(env.note).relations.find((d: any) => d.relId === selfRel)).toBeUndefined();
        // 1 回の Cmd+Z で貼り付けごと戻る（つながりも前の id へ — 切り取った後の形: 行は無いので見つからない組）。Cmd+Shift+Z でもう一度
        await page.evaluate(() => (window as any).Outliner.setViewMode('outliner'));
        await page.locator('.outliner-node[data-id="r1"] .outliner-text').click();
        await page.keyboard.press(`${MOD}+z`);
        await env.pump();
        expect(await idOfText(page, 'A-002')).toEqual([]);
        expect(pairsOf(selfRel)).toEqual([['r1', 'r2'], ['r1', 'r3'], ['r3', 'r2']]);
        expect(pairsOf(prodRel)).toEqual([['r1', 'p2'], ['r1', 'r2'], ['r2', 'p4']]);
        await page.keyboard.press(`${MOD}+Shift+z`);
        await env.pump();
        expect(pairsOf(selfRel)).toEqual([['r1', r2b], ['r1', r3b], [r3b, r2b]]);
        // 写して貼る: 貼った行（r1 と A-002 の写し）にもつながりが写る（元はそのまま。写した行どうしは写した行へ — rc.17 と同じ）
        await page.locator('.outliner-node[data-id="r1"] .outliner-text').click();
        await page.keyboard.press('Shift+ArrowDown');
        await page.keyboard.press('Shift+ArrowDown');   // r1・A-002（2 行なので行として貼る）
        await page.keyboard.press(`${MOD}+c`);
        const clipC = await lastClip(page);
        expect(clipC.isCut).toBe(false);
        expect(clipC.nodes.map((n: any) => n.text)).toEqual(['A-001', 'A-002']);
        await pasteText(page, r3b, clipC.plainText);
        const [, r1c] = await idOfText(page, 'A-001');
        const r2c = (await idOfText(page, 'A-002')).find((id: string) => id !== r2b);
        expect(r1c && r2c).toBeTruthy();
        expect(await cellValue(page, r1c, 'c_prod')).toEqual(['p2', 'r2']);
        expect(await cellValue(page, r1c, 'c_self')).toEqual([r2c, r3b]);
        expect(await cellValue(page, r2c, 'c_prod')).toEqual(['p4']);
        expect(await cellValue(page, 'r1', 'c_prod')).toEqual(['p2', 'r2']);
        expect(await cellValue(page, 'r1', 'c_self')).toEqual([r2b, r3b]);
    });
});

test.describe('DB リンク列: 選択モード・表示の切り替え', () => {
    test('DBL-AC-1: 選択モード: ←→ で DB リンクのセルに移れ、Delete で空に（Cmd+Z で戻る）、Cmd+C は相手の文字・Cmd+V は同じ文字のノードに合わせる', async ({ page }) => {
        const env = await boot(page, {
            columns: (u) => [
                { id: 'c_link', type: 'dblink', name: '品目', width: 260, target: u.products },
                { id: 'c_txt', type: 'text', name: 'メモ', width: 120 },
            ],
            rowValues: { r1: { c_link: ['p2', 'p1a'], c_txt: 'x' }, r2: { c_link: [], c_txt: 'y' } },
        });
        await page.locator(cell('r1', 'c_link')).click();
        expect(await selectedCell(page)).toBe('r1/c_link');
        // 選んだセルの右端に ▾（ほかのセルには出ない）
        await expect(page.locator('.outliner-cell-dblink-btn')).toHaveCount(1);
        await expect(page.locator(`${cell('r1', 'c_link')} .outliner-cell-dblink-btn`)).toHaveAttribute('title', 'ノードをすべて表示');
        await page.keyboard.press('ArrowRight');
        expect(await selectedCell(page)).toBe('r1/c_txt');
        await page.keyboard.press('ArrowLeft');
        await page.keyboard.press('ArrowLeft');
        expect(await selectedCell(page)).toBe('r1/outline');
        await page.keyboard.press('ArrowRight');
        await page.keyboard.press('ArrowDown');
        expect(await selectedCell(page)).toBe('r2/c_link');
        await page.keyboard.press('ArrowUp');
        // Cmd+C = 相手の今の文字を「, 」でつなぐ
        await page.keyboard.press(`${MOD}+c`);
        expect(await clip(page)).toBe('みかん, 赤いりんご');
        // Delete = 空に（Cmd+Z で戻る）
        await page.keyboard.press('Delete');
        expect(await cellValue(page, 'r1', 'c_link')).toEqual([]);
        expect(await chipTexts(page, 'r1', 'c_link')).toEqual([]);
        await page.keyboard.press(`${MOD}+z`);
        expect(await cellValue(page, 'r1', 'c_link')).toEqual(['p2', 'p1a']);
        expect(await chipTexts(page, 'r1', 'c_link')).toEqual(['みかん', '赤いりんご']);
        // Cmd+V = 貼った文字（全体・「, 」・行）と同じ文字のノードに合わせて置き換える。合うものが無ければ何もしない
        await page.locator(cell('r2', 'c_link')).click();
        await setClip(page, 'ぶどう, みかん');
        await page.keyboard.press(`${MOD}+v`);
        expect(await cellValue(page, 'r2', 'c_link')).toEqual(['p4', 'p2']);
        expect(await chipTexts(page, 'r2', 'c_link')).toEqual(['ぶどう', 'みかん']);
        await setClip(page, '無い品目');
        await page.keyboard.press(`${MOD}+v`);
        expect(await cellValue(page, 'r2', 'c_link')).toEqual(['p4', 'p2']);
        // 文字を打つ = 編集を始めて、打った文字で絞った一覧
        await page.keyboard.type('ぶ');
        await expect(page.locator(`${cell('r2', 'c_link')} .outliner-dblink-input`)).toBeFocused();
        await expect(page.locator('.outliner-dblink-dropdown .outliner-dblink-item-label')).toHaveText(['ぶどう']);
        await page.keyboard.press('Escape');
        expect(await selectedCell(page)).toBe('r2/c_link');
        await expect(page.locator('.outliner-dblink-dropdown')).toHaveCount(0);
        void env;
    });

    test('DBL-AC-1: 選択モードの Cmd+C → Cmd+V は id で写す（「、」「, 」を含む文字・同じ文字のノード・見つからない id も落とさない）。外から来た文字は長い文字から当て、同じ文字が 2 つあるものは合わせない', async ({ page }) => {
        const env = await boot(page, {
            columns: (u) => [
                { id: 'c_link', type: 'dblink', name: '品目', width: 260, target: u.products },
                { id: 'c_cust', type: 'dblink', name: '顧客', width: 160, target: u.customers },
            ],
            rowValues: { r1: { c_link: ['q1', 'q2', 'q3'] }, r3: { c_link: ['q5', 'gone'], c_cust: ['c1'] } },
        });
        // 相手のノード: 区切りを含む文字・同じ文字のノード（q4 と q5）・ほかの文字の頭になる文字（「設計」）
        fs.writeFileSync(env.productsPath, JSON.stringify(outData('商品', [
            { id: 'q1', text: '設計、実装' }, { id: 'q2', text: 'Tokyo, Japan' }, { id: 'q3', text: '緑' },
            { id: 'q4', text: 'メモ' }, { id: 'q5', text: 'メモ' }, { id: 'q6', text: '設計' },
        ]), null, 2));
        await env.notifyChanged(env.productsPath);
        await env.pump();
        expect(await chipTexts(page, 'r1', 'c_link')).toEqual(['設計、実装', 'Tokyo, Japan', '緑']);
        // 見つからない id の組（gone）は出さない（20261211-1033 D5 — 前は「見つかりません」）。組は残る（下の copy で写る）
        expect(await chipTexts(page, 'r3', 'c_link')).toEqual(['メモ']);
        // 3 つの chip のセル → 空のセル: 同じ id（文字から合わせ直すと「緑」だけになっていた）
        await page.evaluate(() => {
            document.addEventListener('copy', (e) => { (window as any).__dblCopied = e.clipboardData!.getData('application/x-fractal-dblink'); });
        });
        await page.locator(cell('r1', 'c_link')).click();
        await page.keyboard.press(`${MOD}+c`);
        expect(await clip(page)).toBe('設計、実装, Tokyo, Japan, 緑');
        // clipboard には文字と一緒に相手と id（ほかの webview へ貼っても id で写る）
        expect(JSON.parse(await page.evaluate(() => (window as any).__dblCopied))).toEqual({ v: 1, target: env.urls.products, ids: ['q1', 'q2', 'q3'], text: '設計、実装, Tokyo, Japan, 緑' });
        await page.locator(cell('r2', 'c_link')).click();
        await page.keyboard.press(`${MOD}+v`);
        expect(await cellValue(page, 'r2', 'c_link')).toEqual(['q1', 'q2', 'q3']);
        expect(await chipTexts(page, 'r2', 'c_link')).toEqual(['設計、実装', 'Tokyo, Japan', '緑']);
        // 同じ文字のノード（2 つ目の「メモ」）と見つからない id: そのまま写る。copy する文字に「見つかりません」は入れない
        await page.locator(cell('r3', 'c_link')).click();
        await page.keyboard.press(`${MOD}+c`);
        expect(await clip(page)).toBe('メモ');
        await page.locator(cell('r2', 'c_link')).click();
        await page.keyboard.press(`${MOD}+v`);
        expect(await cellValue(page, 'r2', 'c_link')).toEqual(['q5', 'gone']);
        // Cmd+Z で戻る（1 回の貼り付け = 1 回の undo）
        await page.keyboard.press(`${MOD}+z`);
        expect(await cellValue(page, 'r2', 'c_link')).toEqual(['q1', 'q2', 'q3']);
        // 独自の形が clipboard を通らない環境（文字だけが届く）: この webview で最後に copy したもの（文字が同じとき）の id
        const pasteData = (data: Record<string, string>) => page.evaluate((d) => {
            const dt = new DataTransfer();
            for (const [k, v] of Object.entries(d)) { dt.setData(k, v); }
            document.activeElement!.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
        }, data);
        await pasteData({ 'text/plain': 'メモ' });
        expect(await cellValue(page, 'r2', 'c_link')).toEqual(['q5', 'gone']);
        // ほかの webview（別のパネル）で copy したもの: 独自の形の id（この webview の覚えより先）。20261211-1033 のレビューで替えた: 貼り付けは
        // 画面に出ている組だけを置き換える（相手のノードが見つからない組 'gone' — 出していない — は黙って外さない。Delete・切り取りは全部外す）
        await pasteData({ 'text/plain': 'メモ', 'application/x-fractal-dblink': JSON.stringify({ v: 1, target: env.urls.products, ids: ['q4'], text: 'メモ' }) });
        expect(await cellValue(page, 'r2', 'c_link')).toEqual(['gone', 'q4']);
        expect(await chipTexts(page, 'r2', 'c_link')).toEqual(['メモ']);
        // 文字が copy したときと違う（あとで別のものを copy した）独自の形は使わない
        await pasteData({ 'text/plain': '緑', 'application/x-fractal-dblink': JSON.stringify({ v: 1, target: env.urls.products, ids: ['q1'], text: 'メモ' }) });
        expect(await cellValue(page, 'r2', 'c_link')).toEqual(['gone', 'q3']);
        await page.keyboard.press(`${MOD}+z`);
        await page.keyboard.press(`${MOD}+z`);
        await page.keyboard.press(`${MOD}+z`);
        expect(await cellValue(page, 'r2', 'c_link')).toEqual(['q1', 'q2', 'q3']);
        // 相手の違う列へ: id は写さない（顧客の列に商品の id を入れない）— 文字で合わせて、合わなければ何もしない
        await page.locator(cell('r1', 'c_link')).click();
        await page.keyboard.press(`${MOD}+c`);
        await page.locator(cell('r3', 'c_cust')).click();
        await page.keyboard.press(`${MOD}+v`);
        expect(await cellValue(page, 'r3', 'c_cust')).toEqual(['c1']);
        // 外から来た文字（id なし）: 長い文字から当てる（「設計、実装」は「設計」より先）。同じ文字が 2 つある「メモ」は合わせない
        await page.locator(cell('r2', 'c_link')).click();
        await setClip(page, '緑、設計、実装, メモ\nTokyo, Japan');
        await page.keyboard.press(`${MOD}+v`);
        expect(await cellValue(page, 'r2', 'c_link')).toEqual(['q3', 'q1', 'q2']);
        await setClip(page, '設計');
        await page.keyboard.press(`${MOD}+v`);
        expect(await cellValue(page, 'r2', 'c_link')).toEqual(['q6']);
        await setClip(page, 'メモ');
        await page.keyboard.press(`${MOD}+v`);
        expect(await cellValue(page, 'r2', 'c_link')).toEqual(['q6']);
        // Cmd+X も同じ形で写る（切り取ったセルは空に）
        await page.locator(cell('r1', 'c_link')).click();
        await page.keyboard.press(`${MOD}+x`);
        expect(await cellValue(page, 'r1', 'c_link')).toEqual([]);
        await page.locator(cell('r2', 'c_link')).click();
        await page.keyboard.press(`${MOD}+v`);
        expect(await cellValue(page, 'r2', 'c_link')).toEqual(['q1', 'q2', 'q3']);
    });

    test('DBL-AC-1: 一覧・「列を追加」は、表示を切り替える・ファイルを切り替えると残らない（L-20261109-view-mode-residue-on-switch）', async ({ page }) => {
        const env = await boot(page, {
            columns: (u) => [{ id: 'c_link', type: 'dblink', name: '品目', width: 260, target: u.products }],
            rowValues: { r1: { c_link: ['p2'] } },
        });
        // ▾ の一覧（選択モード）→ Outliner Mode へ
        await page.locator(cell('r1', 'c_link')).click();
        await page.locator(`${cell('r1', 'c_link')} .outliner-cell-dblink-btn`).click();
        await env.pump();
        await expect(page.locator('.outliner-dblink-dropdown')).toBeVisible();
        await page.evaluate(() => (window as any).Outliner.setViewMode('outliner'));
        await expect(page.locator('.outliner-dblink-dropdown')).toHaveCount(0);
        await expect(page.locator('.outliner-cell-dblink')).toHaveCount(0);
        // 編集中の一覧 → Mindmap Mode へ
        await page.evaluate(() => (window as any).Outliner.setViewMode('database'));
        await page.dblclick(cell('r1', 'c_link'));
        await page.keyboard.type('り');
        await expect(page.locator('.outliner-dblink-dropdown')).toBeVisible();
        await page.evaluate(() => (window as any).Outliner.setViewMode('mindmap'));
        await expect(page.locator('.outliner-dblink-dropdown')).toHaveCount(0);
        await expect(page.locator('.outliner-dblink-input')).toHaveCount(0);
        // 「列を追加」（相手の候補を host に頼んでいる）→ Outliner Mode へ。返事が後から来ても何も出さない
        await page.evaluate(() => (window as any).Outliner.setViewMode('database'));
        await openAddColumn(page);
        await page.locator('.outliner-add-col-dialog .outliner-add-col-type').selectOption('dblink');
        await page.evaluate(() => (window as any).Outliner.setViewMode('outliner'));
        await expect(page.locator('.outliner-add-col-dialog')).toHaveCount(0);
        await env.pump();
        await expect(page.locator('.outliner-add-col-dialog')).toHaveCount(0);
        // 一覧を開いたまま別の .out へ切り替える（updateData のファイル切替）→ 一覧は残らない
        await page.evaluate(() => (window as any).Outliner.setViewMode('database'));
        await page.dblclick(cell('r1', 'c_link'));
        await page.keyboard.type('み');
        await expect(page.locator('.outliner-dblink-dropdown')).toBeVisible();
        env.fm.openFile(env.customersPath);
        await page.evaluate(({ outPath, data, id }) => {
            (window as any).__testApi.emitHostMessage({ type: 'updateData', kind: 'out', fileChangeId: id, outFileKey: outPath, data });
        }, { outPath: env.customersPath, data: JSON.parse(fs.readFileSync(env.customersPath, 'utf8')), id: env.fm.getFileChangeId() });
        await expect(page.locator('.outliner-dblink-dropdown')).toHaveCount(0);
    });

    test('DBL-AC-1: 「列を追加」・一覧を開いたまま別の Database の .out・md に切り替えると閉じる（前のファイルの候補・「このアウトライン」の印で、切り替え先に列を作らない）', async ({ page }) => {
        const env = await boot(page, {
            columns: (u) => [{ id: 'c_link', type: 'dblink', name: '品目', width: 260, target: u.products }],
            rowValues: { r1: { c_link: ['p2'] } },
        });
        // 顧客の .out も Database Mode にしておく（Database → Database の切り替え）
        const cust = JSON.parse(fs.readFileSync(env.customersPath, 'utf8'));
        cust.viewMode = 'database';
        cust.columns = [{ id: 'col_outliner', type: 'outliner', name: 'Outline', width: 200 }];
        fs.writeFileSync(env.customersPath, JSON.stringify(cust, null, 2));
        const switchTo = async (outPath: string) => {
            env.fm.openFile(outPath);
            await page.evaluate(({ p, data, id }) => {
                (window as any).__testApi.emitHostMessage({ type: 'updateData', kind: 'out', fileChangeId: id, outFileKey: p, data });
            }, { p: outPath, data: JSON.parse(fs.readFileSync(outPath, 'utf8')), id: env.fm.getFileChangeId() });
        };
        const mdPath = path.join(env.note, 'memo.md');
        fs.writeFileSync(mdPath, '# メモ\n');
        const switchToMd = () => page.evaluate((p) => {
            (window as any).__testApi.emitHostMessage({ type: 'updateData', kind: 'md', markdown: '# メモ\n', filePath: p });
        }, mdPath);
        const colsOf = () => page.evaluate(() => (window as any).Outliner.getModel().columns.map((c: any) => c.id + ':' + c.type));
        await openAddColumn(page);
        const dlg = page.locator('.outliner-add-col-dialog');
        await dlg.locator('.outliner-add-col-type').selectOption('dblink');
        await env.pump();
        await expect(dlg.locator('.outliner-add-col-dblink-item', { hasText: '注文' }).locator('.outliner-add-col-dblink-self')).toHaveCount(1);
        await dlg.locator('.outliner-add-col-dblink-item', { hasText: '注文' }).click();
        // Database の注文 → Database の顧客: 閉じる（残すと「追加」で顧客の model に、注文を相手にした列ができていた）
        await switchTo(env.customersPath);
        await expect(page.locator('.outliner-tree > .outliner-node[data-id="c1"]')).toBeVisible();
        await expect(dlg).toHaveCount(0);
        expect(await colsOf()).toEqual(['col_outliner:outliner']);
        // 顧客で開き直すと、印は顧客に付く（候補は頼み直す）
        await openAddColumn(page);
        await dlg.locator('.outliner-add-col-type').selectOption('dblink');
        await env.pump();
        await expect(dlg.locator('.outliner-add-col-dblink-item', { hasText: '顧客' }).locator('.outliner-add-col-dblink-self')).toHaveCount(1);
        await expect(dlg.locator('.outliner-add-col-dblink-self')).toHaveCount(1);
        // Database の顧客 → md（Notes は outliner の画面を隠すだけで、outliner を描き直さない）: 閉じる
        await switchToMd();
        await expect(page.locator('.outliner-container')).toBeHidden();
        await expect(dlg).toHaveCount(0);
        expect(await colsOf()).toEqual(['col_outliner:outliner']);
        // 注文に戻る: 列はできていない。選択モードの ▾ で一覧を開いたまま md へ → 一覧は残らない（受け口は outliner と一緒に
        // 隠れるが、一覧は document.body 直下なので md の上に残っていた）
        await switchTo(env.ordersPath);
        await env.pump();   // 20261211-1033: 開いたら つながりを読み・古い形の列を移す（このハーネスの切り替えは保存を流さないので、開くたびに移す — D7）
        await expect(page.locator('.outliner-container')).toBeVisible();
        expect(await colsOf()).toEqual(['col_outliner:outliner', 'c_link:dblink']);
        await page.locator(cell('r1', 'c_link')).click();
        await page.locator(`${cell('r1', 'c_link')} .outliner-cell-dblink-btn`).click();
        await env.pump();
        await expect(page.locator('.outliner-dblink-dropdown')).toBeVisible();
        await switchToMd();
        await expect(page.locator('.outliner-container')).toBeHidden();
        await expect(page.locator('.outliner-dblink-dropdown')).toHaveCount(0);
    });

    test('DBL-AC-2: ファイルを切り替えたら、前のファイルで「自分自身」だった相手は host から引き直す（画面の model を使い回さない）', async ({ page }) => {
        const env = await boot(page, {
            columns: (u) => [{ id: 'c_self', type: 'dblink', name: '関連', width: 200, target: u.orders }],
            rowValues: { r1: { c_self: ['r2'] } },
        });
        expect(await chipTexts(page, 'r1', 'c_self')).toEqual(['A-002']);
        // 画面だけで r2 の文字を変える（保存しない）→ 自分自身なので表示は画面の文字
        await page.evaluate(() => { (window as any).Outliner.getModel().updateText('r2', 'A-002（画面だけ）'); (window as any).Outliner.flushSync(); });
        await expect.poll(() => chipTexts(page, 'r1', 'c_self')).toEqual(['A-002（画面だけ）']);
        // 顧客の .out へ切り替える。顧客にも「注文」を相手にした列がある → 注文はもう自分自身でない = ディスクの文字（保存していない画面の文字は使わない）
        const cust = JSON.parse(fs.readFileSync(env.customersPath, 'utf8'));
        cust.viewMode = 'database';
        cust.columns = [{ id: 'col_outliner', type: 'outliner', name: 'Outline', width: 200 }, { id: 'c_ord', type: 'dblink', name: '注文', width: 200, target: env.urls.orders }];
        cust.nodes.c1.columnValues = { c_ord: ['r2'] };
        fs.writeFileSync(env.customersPath, JSON.stringify(cust, null, 2));
        await page.evaluate(() => { (window as any).__testApi.messages.length = 0; });   // 注文の保存は流さない（ディスクは元のまま）
        env.fm.openFile(env.customersPath);
        env.sentToHost.length = 0;
        await page.evaluate(({ outPath, data, id }) => {
            (window as any).__testApi.emitHostMessage({ type: 'updateData', kind: 'out', fileChangeId: id, outFileKey: outPath, data });
        }, { outPath: env.customersPath, data: JSON.parse(fs.readFileSync(env.customersPath, 'utf8')), id: env.fm.getFileChangeId() });
        await env.pump();
        expect(await chipTexts(page, 'c1', 'c_ord')).toEqual(['A-002']);
        const req = env.sentToHost.find((m) => m.type === 'outlinerDbLinkResolve');
        expect(req).toBeTruthy();
        expect(req.selfPath).toBe(env.customersPath);
        expect(req.urls).toEqual([env.urls.orders]);
    });
});


test.describe('DB リンク列: 読み込めない（大きすぎる・時間切れ）と見つからないを分ける・覚え方', () => {
    const resolvesFor = (page: Page, url: string) => page.evaluate((u) =>
        (window as any).__testApi.notesMessages.filter((m: any) => m.type === 'outlinerDbLinkResolve' && m.urls.includes(u)).length, url);
    const switchTo = async (page: Page, env: any, outPath: string) => {
        env.fm.openFile(outPath);
        await page.evaluate(({ p, data, id }) => {
            (window as any).__testApi.emitHostMessage({ type: 'updateData', kind: 'out', fileChangeId: id, outFileKey: p, data });
        }, { p: outPath, data: JSON.parse(fs.readFileSync(outPath, 'utf8')), id: env.fm.getFileChangeId() });
    };

    // 20261211-1033 で替えた: 列はつながりの列（fixture は outline.relations）。相手が無い組は「見つかりません」でなく出さない（D5）。
    // 相手のノードの一覧を待っている間は「…」の chip を作らない（セルの印だけ — 届いた値で 1 回で描く — DBR-AC-4）。
    // 「読み込めませんでした」（大きすぎる・時間切れ・多すぎて送られなかった所）は今までどおり
    test('DBL-AC-2: 相手が大きすぎる・拡張機能が答えない → 「読み込めませんでした」（理由は title・一覧にも。見つからない組と分け、組は残す）。覚えた答えは使い続け、間を空けて頼み直し、遅れて来た答えも受ける。多すぎて送られなかった所のノードは見つからないことにしない', async ({ page }) => {
        await page.clock.install();
        const env = await boot(page, {
            columns: () => [
                { id: 'c_big', type: 'dblink', name: '大きい', width: 200, relation: 'relBig', side: 'a' },
                { id: 'c_cust', type: 'dblink', name: '顧客', width: 200, relation: 'relCust', side: 'a' },
            ],
            relations: (ids) => ({
                relBig: { a: { outId: ids.orders, columnId: 'c_big' }, b: { outId: 'big', columnId: 'c_big_back' }, pairs: [{ a: 'r1', b: 'x1' }] },
                relCust: { a: { outId: ids.orders, columnId: 'c_cust' }, b: { outId: ids.customers, columnId: 'c_cust_back' }, pairs: [{ a: 'r2', b: 'c1' }, { a: 'r2', b: 'c2' }] },
            }),
        });
        // つながりの頼みだけを host に渡す（ノードの一覧の頼みは渡さない — 時間切れを作る）
        const answerRelations = async () => {
            await page.waitForTimeout(30);
            const msgs: any[] = await page.evaluate(() => {
                const api = (window as any).__testApi;
                const out: any[] = [];
                for (let i = api.notesMessages.length - 1; i >= 0; i--) { if (/^outlinerDbRelation/.test(api.notesMessages[i].type)) { out.unshift(api.notesMessages.splice(i, 1)[0]); } }
                return out;
            });
            for (const m of msgs) {
                const sent: any[] = [];
                await H.mh.handleNotesMessage(m, env.fm, { postMessage: (x: unknown) => { sent.push(JSON.parse(JSON.stringify(x))); } }, { getAllNoteFolders: () => [env.note] });
                for (const r of sent) { await page.evaluate((x) => { (window as any).__testApi.emitHostMessage(x); }, r); }
            }
        };
        expect(await chipTexts(page, 'r1', 'c_big')).toEqual([]);   // 相手の .out がまだ無い → 出さない（D5）
        expect(await chipTexts(page, 'r2', 'c_cust')).toEqual(['山田', '佐藤']);
        // 大きすぎる .out ができた（中身は読まない — sparse に伸ばすだけ）
        const bigPath = path.join(env.note, 'big.out');
        fs.writeFileSync(bigPath, '{}');
        fs.truncateSync(bigPath, H.dbl.DBLINK_MAX_TARGET_BYTES + 1);
        await env.notifyChanged(bigPath);
        await env.pump();
        const bigChip = page.locator(`${cell('r1', 'c_big')} .outliner-dblink-chip`);
        expect(await chipTexts(page, 'r1', 'c_big')).toEqual(['読み込めませんでした']);
        await expect(bigChip).toHaveClass(/is-error/);
        await expect(bigChip).not.toHaveClass(/is-missing/);
        await expect(bigChip).toHaveAttribute('title', 'リンク先のアウトラインが大きすぎて読み込めません (x1)');
        // 拡張機能が答えない（host に渡さない）: 覚えた答えのある顧客は見つからないことにしない
        await env.notifyChanged(env.customersPath);
        await page.waitForTimeout(30);
        expect(await resolvesFor(page, env.urls.customers)).toBe(1);
        await page.clock.fastForward(10500);
        expect(await chipTexts(page, 'r2', 'c_cust')).toEqual(['山田', '佐藤']);
        // 読み込み中の相手（商品へのつながりの列を足す）が時間切れ → 「読み込めませんでした」。描き直しのたびには頼み直さない
        const rels = env.relations();
        rels.relations.relNew = { a: { outId: env.ids.orders, columnId: 'c_new' }, b: { outId: env.ids.products, columnId: 'c_new_back' }, pairs: [{ a: 'r3', b: 'p2' }, { a: 'r3', b: 'zz' }] };
        fs.writeFileSync(path.join(env.note, 'outline.relations'), JSON.stringify(rels, null, 2));
        await page.evaluate(() => {
            const m = (window as any).Outliner.getModel();
            m.columns.push({ id: 'c_new', type: 'dblink', name: '品目', width: 160, relation: 'relNew', side: 'a' });
            (window as any).Outliner.setViewMode('outliner');
            (window as any).Outliner.setViewMode('database');
            (window as any).__testApi.emitHostMessage({ type: 'outlinerDbRelationsChanged' });
        });
        await answerRelations();
        await page.waitForTimeout(30);
        expect(await chipTexts(page, 'r3', 'c_new')).toEqual([]);   // 待っている間は chip を作らない（セルの印だけ）
        await expect(page.locator(cell('r3', 'c_new'))).toHaveClass(/is-dblink-loading/);
        expect(await resolvesFor(page, env.urls.products)).toBe(1);
        await page.clock.fastForward(10500);
        expect(await chipTexts(page, 'r3', 'c_new')).toEqual(['読み込めませんでした', '読み込めませんでした']);
        await expect(page.locator(`${cell('r3', 'c_new')} .outliner-dblink-chip`).first()).toHaveAttribute('title', /^拡張機能から返事がありませんでした/);
        await page.evaluate(() => { (window as any).Outliner.setViewMode('outliner'); (window as any).Outliner.setViewMode('database'); });
        await page.waitForTimeout(50);
        expect(await resolvesFor(page, env.urls.products)).toBe(1);
        // 間を空けて頼み直す
        await page.clock.fastForward(10500);
        await page.waitForTimeout(30);
        expect(await resolvesFor(page, env.urls.products)).toBe(2);
        // 遅れて来た答え（最初の頼みへの答え）も受ける。host が多すぎて送らなかった所（truncated）の id は見つからないことにしない
        const first = (await page.evaluate(() => (window as any).__testApi.notesMessages
            .filter((m: any) => m.type === 'outlinerDbLinkResolve'))).find((m: any) => m.urls.includes(env.urls.products));
        await page.evaluate(({ id, u }) => (window as any).__testApi.emitHostMessage({
            type: 'outlinerDbLinkResolved', requestId: id,
            results: [{ url: u, missing: false, stamp: 's1', title: '商品', nodes: [{ id: 'p2', text: 'みかん', depth: 0 }], truncated: true }],
        }), { id: first.requestId, u: env.urls.products });
        expect(await chipTexts(page, 'r3', 'c_new')).toEqual(['みかん', '読み込めませんでした']);
        await expect(page.locator(`${cell('r3', 'c_new')} .outliner-dblink-chip[data-dblink-id="zz"]`)).toHaveAttribute('title', 'リンク先のノードが多すぎるため、このノードは読み込めませんでした (zz)');
        // 一覧にも理由（大きすぎる相手）
        await page.dblclick(cell('r1', 'c_big'));
        await page.keyboard.type('x');
        await expect(page.locator('.outliner-dblink-dropdown .outliner-dblink-note')).toHaveText('リンク先のアウトラインが大きすぎて読み込めません');
        await page.keyboard.press('Escape');
        // 組は残す
        expect(await cellValue(page, 'r1', 'c_big')).toEqual(['x1']);
        expect(await cellValue(page, 'r3', 'c_new')).toEqual(['p2', 'zz']);
    });

    test('DBL-AC-2: ファイルを切り替えたら、今の列が指していない相手の答えは捨てる（相手ごとのノードの一覧を溜めない）。戻ると頼み直す', async ({ page }) => {
        const env = await boot(page, {
            columns: (u) => [{ id: 'c_link', type: 'dblink', name: '品目', width: 200, target: u.products }],
            rowValues: { r1: { c_link: ['p2'] } },
        });
        expect(await chipTexts(page, 'r1', 'c_link')).toEqual(['みかん']);
        const cust = JSON.parse(fs.readFileSync(env.customersPath, 'utf8'));
        cust.viewMode = 'database';
        cust.columns = [{ id: 'col_outliner', type: 'outliner', name: 'Outline', width: 200 }, { id: 'c_ord', type: 'dblink', name: '注文', width: 200, target: env.urls.orders }];
        fs.writeFileSync(env.customersPath, JSON.stringify(cust, null, 2));
        await page.evaluate(() => { (window as any).__testApi.messages.length = 0; });
        await switchTo(page, env, env.customersPath);
        await env.pump();
        // 注文へ戻る: 商品の答えは捨ててある = 覚えた stamp を付けずに頼み直す（覚えたままなら、同じファイルの答えとして頼み直さなかった）
        env.sentToHost.length = 0;
        await switchTo(page, env, env.ordersPath);
        await env.pump();
        const req = env.sentToHost.find((m) => m.type === 'outlinerDbLinkResolve' && m.urls.includes(env.urls.products));
        expect(req).toBeTruthy();
        expect(req.known).toEqual({});
        expect(await chipTexts(page, 'r1', 'c_link')).toEqual(['みかん']);
        // 同じファイルのまま頼み直すとき（相手が変わった知らせ）は、覚えた stamp を付ける（D5）
        env.sentToHost.length = 0;
        await env.notifyChanged(env.productsPath);
        await env.pump();
        const again = env.sentToHost.find((m) => m.type === 'outlinerDbLinkResolve' && m.urls.includes(env.urls.products));
        expect(Object.keys(again.known)).toEqual([env.urls.products]);
    });

    test('DBL-AC-1: 一覧の絞り込みは、打つたびに相手の全ノードの文字を作り直さない（候補と絞り込みの文字は答えごとに 1 回）', async ({ page }) => {
        const env = await boot(page, {
            columns: (u) => [{ id: 'c_link', type: 'dblink', name: '品目', width: 200, target: u.products }],
        });
        const N = 30000;
        const rows = Array.from({ length: N / 3 }, (_, i) => ({
            id: `g${i}`, text: `**分類** ${i}`,
            children: [{ id: `g${i}a`, text: `品目 ${i} の *名前*` }, { id: `g${i}b`, text: `部品 ${i} ~~旧~~` }],
        }));
        fs.writeFileSync(env.productsPath, JSON.stringify(outData('商品', rows)));
        await page.dblclick(cell('r1', 'c_link'));
        await env.pump();   // 開いたときに相手を引く
        const times: number[] = await page.evaluate(() => {
            const input = document.querySelector('.outliner-dblink-input') as HTMLInputElement;
            const out: number[] = [];
            for (const v of ['品', '品目', '品目 1', '品目 12', '品目 123']) {
                input.value = v;
                const t0 = performance.now();
                input.dispatchEvent(new Event('input'));
                out.push(performance.now() - t0);
            }
            return out;
        });
        await expect(page.locator('.outliner-dblink-dropdown .outliner-dblink-item-label').first()).toHaveText('品目 123 の 名前');
        // 1 回目は候補（マーカーを外した文字・祖先の名前）と絞り込みの文字を作る。2 回目からは絞るだけ
        // （作り直していた頃は、毎回 1 回目と同じだけかかった）
        const later = times.slice(2).sort((a, b) => a - b)[1];
        expect(later, JSON.stringify(times)).toBeLessThan(times[0] * 0.5);
    });
});

test.describe('DB リンク列: VS Code 単体の .out（note の外）', () => {
    /** test/html/standalone-outliner.html（VS Code 単体の .out の webview と同じ outliner.js。host の返事はテストが返す） */
    async function bootStandalone(page: Page) {
        await page.goto(STANDALONE);
        await page.waitForFunction(() => (window as any).__testApi?.ready);
        await page.evaluate(({ m }) => {
            Object.assign((window as any).__outlinerMessages, m);
            (window as any).__testApi.initOutliner({
                version: 1, title: 't', rootIds: ['n1'], viewMode: 'database',
                columns: [{ id: 'col_outliner', type: 'outliner', name: 'Outline', width: 200 }],
                nodes: { n1: { id: 'n1', parentId: null, children: [], text: 'row', tags: [], isPage: false, pageId: null, collapsed: false, checked: null, subtext: '', images: [], filePath: null } },
            }, '/tmp/loose.out');
            (window as any).__testApi.messages.length = 0;
        }, { m: JA });
        await page.waitForTimeout(150);
    }
    const reply = (page: Page, extra: Record<string, unknown>) => page.evaluate((x) => {
        const req = (window as any).__testApi.messages.find((m: any) => m.type === 'outlinerDbLinkCandidates');
        (window as any).__hostMessageHandler({ type: 'outlinerDbLinkCandidatesResult', requestId: req.requestId, ...x });
        return req;
    }, extra);

    test('DBL-AC-1: note の外の .out では相手を選べないと知らせ、列は作らない。note に選べる .out が無いときもそう知らせる', async ({ page }) => {
        await bootStandalone(page);
        await openAddColumn(page);
        const dlg = page.locator('.outliner-add-col-dialog');
        await dlg.locator('.outliner-add-col-type').selectOption('dblink');
        const req = await reply(page, { candidates: [], inNote: false });
        expect(req.selfPath).toBe('/tmp/loose.out');
        await expect(dlg.locator('.outliner-add-col-dblink-status')).toHaveText('note の中のアウトラインでだけ使えます');
        await expect(dlg.locator('.outliner-add-col-dblink-item')).toHaveCount(0);
        await dlg.locator('.outliner-add-col-name').fill('x');
        await dlg.locator('.outliner-add-col-submit').click();
        // 選べるものが無いのに「選んでください」とは言わない: 理由の文を警告として出し直す
        await expect(dlg.locator('.outliner-add-col-dblink-status')).toHaveText('note の中のアウトラインでだけ使えます');
        await expect(dlg.locator('.outliner-add-col-dblink-status')).toHaveClass(/is-warning/);
        expect(await page.evaluate(() => (window as any).Outliner.getModel().columns.length)).toBe(1);
        // 開き直す: note の中だが選べる .out が無い。fractal:// でない候補（host の不具合・外から来た値）は出さない
        await page.keyboard.press('Escape');
        await expect(dlg).toHaveCount(0);
        await page.evaluate(() => { (window as any).__testApi.messages.length = 0; });
        await openAddColumn(page);
        await page.locator('.outliner-add-col-dialog .outliner-add-col-type').selectOption('dblink');
        await reply(page, { candidates: [{ url: 'javascript:alert(1)', title: '危ない', self: false }], inNote: true });
        await expect(page.locator('.outliner-add-col-dialog .outliner-add-col-dblink-status')).toHaveText('この note に選べるアウトラインがありません');
        await expect(page.locator('.outliner-add-col-dialog .outliner-add-col-dblink-item')).toHaveCount(0);
        await page.locator('.outliner-add-col-dialog .outliner-add-col-name').fill('y');
        await page.locator('.outliner-add-col-dialog .outliner-add-col-submit').click();
        await expect(page.locator('.outliner-add-col-dialog .outliner-add-col-dblink-status')).toHaveText('この note に選べるアウトラインがありません');
        await expect(page.locator('.outliner-add-col-dialog .outliner-add-col-dblink-status')).toHaveClass(/is-warning/);
        expect(await page.evaluate(() => (window as any).Outliner.getModel().columns.length)).toBe(1);
    });
});
