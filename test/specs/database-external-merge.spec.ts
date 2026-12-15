/**
 * database-external-merge.spec.ts — 画面で入力中の .out に AI（MCP の fractal_database）が書いても、どちらも消えない
 * （spec 20261215-2351-mcp-database-gantt D6 / MDB-AC-5）
 *
 * - Notes: 本物の画面（standalone-notes.html）+ 本物の host（handleNotesMessage + NotesFileManager — 外の変更の照合
 *   reconcileExternalOutChange と、その知らせ updateData { externalBase }）。画面で打った文字・作った選択肢・選んだ選択肢が host の保存待ちと
 *   画面の未送信に残っている間に、MCP の bundle（子プロセス）が列・選択肢・セル・ガントの目盛り・日付・依存関係を同じ .out に書く →
 *   画面・画面が送る内容・disk のどれにも両方（列は列の id ごと・選択肢は選択肢の id ごと・選択肢のセルは集合・ガントの設定はキーごと）。
 *   AI が変えたガントの目盛りは画面に出て、画面の表示の設定で戻さない
 * - Notes の DB リンク: 開いている .out に AI が相手の .out から DB リンク列を作る（逆向きの列 — host の正典が開いている .out に書く）・
 *   組をつなぐ。画面の入力も、画面がつないだ組も、AI の列と組も残る（outline.relations は書く直前に読み直して組の集まりとして混ぜる）
 * - VS Code の .out のエディタ: outlinerProvider の外の変更の照合（reconcileOutExternal — FileSystemWatcher から呼ぶもの）を vscode の stub で
 *   動かし（文書 = 画面が送った保存していない中身・disk = MCP が書いた中身・基準 = disk にあった中身）、知らせを本物の画面
 *   （standalone-outliner.html）に渡す → 文書（保存した disk）と画面の両方に両方
 *
 * 落ちることの確かめ方（2026-12-16）: src/shared/external-merge.js の列の選択肢の id ごとの合成・選択肢のセルの集合の合成を前に戻す →
 * Notes の 1 本が落ちる。outliner.js の applyExternalUpdate の fromMerge（取り込んだガントの設定を残す）を外す → Notes の 1 本が落ちる。
 * outlinerProvider.ts の reconcileOutExternal の 3-way（state の基準）を外す → VS Code の 1 本が落ちる
 */
import { test, expect, Page } from '@playwright/test';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { McpTestClient, MCP_SERVER } from '../utils/mcp-client';
import { webviewMessages as JA } from '../../src/i18n/locales/ja';

const TODAY = new Date('2026-12-09T09:00:00');

/** 本物の host（vscode だけ mock — outliner-db-relations.spec.ts と同じ） */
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
        };
    } finally { Module._load = o; }
}
const H = loadHost();

let tmpRoot: string;
test.beforeAll(() => { tmpRoot = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'db-merge-'))); });
test.afterAll(() => { try { fs.rmSync(tmpRoot, { recursive: true, force: true }); } catch { /* ignore */ } });

let c: McpTestClient;
test.beforeEach(async () => {
    expect(fs.existsSync(MCP_SERVER), 'plugin/server/server.mjs が無い（npm run compile）').toBe(true);
    c = new McpTestClient({ FRACTAL_TRASH_DIR: path.join(tmpRoot, '_trash') });
    await c.init();
});
test.afterEach(() => c.close());

async function ok(name: string, args: object): Promise<any> {
    const r = await c.call(name, args);
    expect(r.isError, `${name} → ${r.text.slice(0, 1500)}`).toBe(false);
    return r.json;
}

type Extra = Record<string, unknown>;
function N(id: string, parentId: string | null, children: string[], text: string, extra: Extra = {}) {
    return { id, parentId, children, text, tags: [], isPage: false, pageId: null, collapsed: false, checked: null, subtext: '', images: [], filePath: null, ...extra };
}
const readJson = (p: string) => JSON.parse(fs.readFileSync(p, 'utf8'));

/** 計画（欄を出している Database）: 文字の列 メモ・選択肢の列 状態（todo / doing）・開始日・終了日。p = 親（子 a・b）、c・d = 根 */
function planData(): any {
    const cv = (s: string, e: string) => ({ columnValues: { c_s: s, c_e: e } });
    return {
        version: 1, title: 'Plan', rootIds: ['p', 'c', 'd'], viewMode: 'database',
        gantt: { show: true, start: 'c_s', end: 'c_e', assignee: null },
        columns: [
            { id: 'col_outliner', type: 'outliner', name: 'Outline', width: 220 },
            { id: 'c_t', type: 'text', name: 'メモ', width: 160 },
            { id: 'c_m', type: 'multiselect', name: '状態', width: 160, options: [{ id: 'o_todo', label: '#todo', color: 'red' }, { id: 'o_doing', label: '#doing', color: 'orange' }] },
            { id: 'c_s', type: 'date', name: '開始日', width: 130 },
            { id: 'c_e', type: 'date', name: '終了日', width: 130 },
        ],
        nodes: {
            p: N('p', null, ['a', 'b'], 'Phase 1'),
            a: N('a', 'p', [], 'Design', cv('2026-12-07', '2026-12-09')),
            b: N('b', 'p', [], 'Build', { ...cv('2026-12-10', '2026-12-14'), gantt: { deps: ['a'] } }),
            c: N('c', null, [], 'Test', cv('2026-12-15', '2026-12-17')),
            d: N('d', null, [], 'Release', cv('2026-12-18', '2026-12-19')),
        },
    };
}

const tableCell = (page: Page, nodeId: string, colId: string) => page.locator(`.outliner-tree > [data-node-id="${nodeId}"][data-col-id="${colId}"]`);
/** 文字のセルをダブルクリックで編集にして、末尾に打つ（Esc で選択モードへ） */
async function typeInTextCell(page: Page, nodeId: string, colId: string, text: string): Promise<void> {
    await tableCell(page, nodeId, colId).dblclick();
    await page.evaluate(() => {
        const el = document.activeElement as HTMLElement;
        const r = document.createRange();
        r.selectNodeContents(el);
        r.collapse(false);
        const s = window.getSelection()!;
        s.removeAllRanges();
        s.addRange(r);
    });
    await page.keyboard.type(text);
    await page.keyboard.press('Escape');
}
/** 選択肢のセルで、名前を打って一覧の「+ Create」（create）か、今ある選択肢を押す */
async function pickOption(page: Page, nodeId: string, colId: string, typed: string, label: string | null): Promise<void> {
    await tableCell(page, nodeId, colId).dblclick();
    await page.keyboard.type(typed);
    if (label === null) {
        await page.locator('.outliner-multiselect-dropdown .outliner-multiselect-create').click();
    } else {
        await page.locator('.outliner-multiselect-dropdown .outliner-multiselect-item', { hasText: label }).dispatchEvent('mousedown');
    }
    await page.keyboard.press('Escape');
}
const model = (page: Page) => page.evaluate(() => JSON.parse(JSON.stringify((window as any).Outliner.getModel().serialize())));
const labelsOf = (data: any, nodeId: string, colId: string) => {
    const col = data.columns.find((x: any) => x.id === colId);
    return ((data.nodes[nodeId].columnValues || {})[colId] || []).map((id: string) => (col.options.find((o: any) => o.id === id) || { label: `?${id}` }).label).sort();
};

/** Notes の画面と本物の host（外の変更の照合の知らせは updateData { externalBase } として画面へ — notesEditorProvider と同じ形） */
async function bootNotes(page: Page, note: string, fm: any, outPath: string) {
    fm.openFile(outPath);
    const fromHost: any[] = [];
    fm.setExternalOutChangeListener((ev: any) => {
        fromHost.push({ type: 'updateData', kind: 'out', data: ev.data, fileChangeId: ev.fileChangeId, outFileKey: fm.getCurrentFilePath(), externalBase: ev.base, externalContent: ev.content });
    });
    const sender = { postMessage: (m: unknown) => { fromHost.push(JSON.parse(JSON.stringify(m))); } };
    const platform: any = {
        navigateInAppLink: () => { /* noop */ }, openExternalLink: () => { /* noop */ }, savePanelCollapsed: () => { /* noop */ },
        saveLastOpenedFile: () => { /* noop */ }, mdMainClosed: () => { /* noop */ }, getAllNoteFolders: () => [note],
        showInformationMessage: () => { /* noop */ }, showErrorMessage: () => { /* noop */ },
    };
    await page.clock.setFixedTime(TODAY);
    await page.goto('/standalone-notes.html');
    await page.waitForFunction(() => (window as any).__testApi?.ready);
    await page.evaluate(({ fileList, cur, structure, folderName, m }) => {
        Object.assign((window as any).__outlinerMessages, m);
        (window as any).__testApi.initNotesPanel(fileList, cur, structure, null, folderName);
    }, { fileList: fm.listFiles(), cur: outPath, structure: fm.getStructureForWebview(), folderName: path.basename(note), m: JA });
    await page.evaluate(({ p, data, id }) => {
        (window as any).__testApi.emitHostMessage({ type: 'updateData', kind: 'out', fileChangeId: id, outFileKey: p, data });
    }, { p: outPath, data: readJson(outPath), id: fm.getFileChangeId() });
    /** 画面の頼み・syncData を host へ、host の返事・知らせを画面へ */
    async function pump(): Promise<void> {
        for (let round = 0; round < 12; round++) {
            await page.waitForTimeout(25);
            const msgs: any[] = await page.evaluate(() => {
                const api = (window as any).__testApi;
                const picked: any[] = [];
                for (let i = api.messages.length - 1; i >= 0; i--) {
                    const m = api.messages[i];
                    if (m && (m.type === 'syncData' || m.type === 'notesOpenFile')) { picked.unshift(api.messages.splice(i, 1)[0]); }
                }
                return api.notesMessages.splice(0).concat(picked);
            });
            for (const m of msgs) { await H.mh.handleNotesMessage(m, fm, sender, platform); }
            const out = fromHost.splice(0);
            for (const r of out) { await page.evaluate((x) => { (window as any).__testApi.emitHostMessage(x); }, r); }
            if (msgs.length === 0 && out.length === 0) { break; }
        }
    }
    /** 画面の今の中身を host へ送らせて（syncData）、host の保存待ちを disk に書く */
    async function flushToDisk(): Promise<any> {
        await page.evaluate(() => { (window as any).Outliner.flushSync(); });
        await pump();
        fm.flushSave();
        return readJson(outPath);
    }
    /** 画面が送った syncData を host へ渡す（host は 1 秒の保存待ちに入る — この試験では書かせない） */
    async function sendPendingSync(): Promise<void> {
        await expect.poll(() => page.evaluate(() => (window as any).__testApi.messages.filter((m: any) => m.type === 'syncData').length), { timeout: 5000 }).toBeGreaterThan(0);
        await pump();
    }
    await pump();
    return { pump, flushToDisk, sendPendingSync };
}

test.describe('MDB-AC-5 the screen and the AI both keep their edits', () => {
    test.use({ viewport: { width: 1600, height: 800 } });
    // host の保存待ち（1 秒）を試験の間は書かせない（保存待ちの間に AI が書いた形を作る）
    let saveDelay: number;
    test.beforeEach(() => { saveDelay = (H.NotesFileManager as any).SAVE_DEBOUNCE_MS; (H.NotesFileManager as any).SAVE_DEBOUNCE_MS = 600000; });
    test.afterEach(() => { (H.NotesFileManager as any).SAVE_DEBOUNCE_MS = saveDelay; });

    test('MDB-AC-5 Notes: text typed in a cell (waiting in the host to be saved), an option created and one picked on the screen (not sent yet) and the AI\'s new column, new option, cells, chart scale, moved task and dependency (fractal_database on the same .out) are all on the screen, in what it sends and on disk; the AI\'s week scale is shown and not put back', async ({ page }) => {
        const note = fs.realpathSync(fs.mkdtempSync(path.join(tmpRoot, 'notes-')));
        const fm = new H.NotesFileManager(note);
        fm.loadStructure();
        const outPath: string = fm.createFile('Plan', null, null);
        fs.writeFileSync(outPath, JSON.stringify(planData(), null, 2));
        const ui = await bootNotes(page, note, fm, outPath);
        await expect(page.locator('.outliner-gantt')).toHaveCount(1);
        const g0 = await ok('fractal_get', { path: outPath });

        // 画面: メモに打つ → host へ送る（host の保存待ち）。続けて選択肢を作る・選ぶ（まだ送らない）
        await typeInTextCell(page, 'a', 'c_t', 'first');
        await ui.sendPendingSync();
        await pickOption(page, 'b', 'c_m', 'later', null);
        await pickOption(page, 'a', 'c_m', 'tod', '#todo');

        // AI: 同じ .out に書く（disk はまだ画面の編集の前 — 読んだときの contentHash のまま）
        const r = await ok('fractal_database', { path: outPath, expectedHash: g0.contentHash, ops: [
            { op: 'add-option', column: '状態', label: 'done' },
            { op: 'set-cell', node: 'Design', column: '状態', value: ['doing'] },
            { op: 'add-column', ref: 'm', type: 'text', name: 'AI メモ' },
            { op: 'set-cell', node: 'Test', column: '$m', value: 'from AI' },
            { op: 'gantt', scale: 'week' },
            { op: 'set-dates', node: 'Test', days: 2 },
            { op: 'add-dep', from: 'Test', to: 'Release' },
        ] });
        const aiCol = r.refs.m;
        // host の watcher（外の変更の照合）→ 画面へ知らせる
        expect(fm.reconcileExternalOutChange()).toBeTruthy();
        await ui.pump();
        await expect.poll(async () => (await model(page)).columns.map((x: any) => x.id), { timeout: 8000 }).toContain(aiCol);
        await expect(page.locator('.outliner-gantt')).toHaveAttribute('data-scale', 'week', { timeout: 8000 });

        const check = (d: any, where: string) => {
            expect(d.nodes.a.columnValues.c_t, `${where}: 画面で打った文字`).toBe('first');
            expect(labelsOf(d, 'a', 'c_m'), `${where}: 画面で選んだ todo と AI の doing`).toEqual(['#doing', '#todo']);
            expect(labelsOf(d, 'b', 'c_m'), `${where}: 画面で作った later`).toEqual(['#later']);
            expect(d.columns.find((x: any) => x.id === 'c_m').options.map((o: any) => o.label).sort(), `${where}: 選択肢は両方`).toEqual(['#doing', '#done', '#later', '#todo']);
            expect(d.nodes.c.columnValues[aiCol], `${where}: AI の列のセル`).toBe('from AI');
            expect(d.gantt.scale, `${where}: AI の目盛り`).toBe('week');
            expect([d.nodes.c.columnValues.c_s, d.nodes.c.columnValues.c_e], `${where}: AI が動かした Test`).toEqual(['2026-12-17', '2026-12-19']);
            expect(d.nodes.d.gantt, `${where}: AI の依存関係`).toEqual({ deps: ['c'] });
            expect([d.nodes.d.columnValues.c_s, d.nodes.d.columnValues.c_e], `${where}: 後ろへ押した Release`).toEqual(['2026-12-20', '2026-12-21']);
        };
        await expect.poll(async () => labelsOf(await model(page), 'b', 'c_m'), { timeout: 8000 }).toEqual(['#later']);
        check(await model(page), '画面');
        await expect(tableCell(page, 'a', 'c_t')).toHaveText('first');
        await expect(tableCell(page, 'c', aiCol)).toHaveText('from AI');
        await expect(page.locator('.outliner-gantt-bar[data-gantt-id="d"]')).toHaveAttribute('data-start', '2026-12-20');
        const disk = await ui.flushToDisk();
        check(disk, 'disk');
        // 表示の設定で戻さない（もう一度描いても week のまま）
        await page.evaluate(() => { (window as any).Outliner.setViewMode('outliner'); (window as any).Outliner.setViewMode('database'); });
        await expect(page.locator('.outliner-gantt')).toHaveAttribute('data-scale', 'week');
    });
});

test.describe('MDB-AC-5 DB links and the VS Code editor', () => {
    test.use({ viewport: { width: 1600, height: 800 } });
    let saveDelay: number;
    test.beforeEach(() => { saveDelay = (H.NotesFileManager as any).SAVE_DEBOUNCE_MS; (H.NotesFileManager as any).SAVE_DEBOUNCE_MS = 600000; });
    test.afterEach(() => { (H.NotesFileManager as any).SAVE_DEBOUNCE_MS = saveDelay; });

    test('MDB-AC-5 Notes DB links: while orders.out is open with text typed (waiting to be saved), the AI makes a DB link column from products.out to orders.out (the host function writes the reverse column into the open orders.out) and links pairs, and the screen links another pair — the text, the reverse column and every pair are kept on the screen, on disk and in outline.relations', async ({ page }) => {
        const note = fs.realpathSync(fs.mkdtempSync(path.join(tmpRoot, 'rel-')));
        const fm = new H.NotesFileManager(note);
        fm.loadStructure();
        const ordersPath: string = fm.createFile('注文', null, null);
        const productsPath: string = fm.createFile('商品', null, null);
        const oid = path.basename(ordersPath, '.out'), pid = path.basename(productsPath, '.out');
        const rows = (ids: [string, string][]) => Object.fromEntries(ids.map(([id, t]) => [id, N(id, null, [], t)]));
        fs.writeFileSync(ordersPath, JSON.stringify({
            version: 1, title: '注文', rootIds: ['r1', 'r2', 'r3'], viewMode: 'database',
            columns: [{ id: 'col_outliner', type: 'outliner', name: 'Outline', width: 200 }, { id: 'c_t', type: 'text', name: 'メモ', width: 160 },
                { id: 'c_link', type: 'dblink', name: '品目', width: 220, relation: 'rel1', side: 'a' }],
            nodes: rows([['r1', 'A-001'], ['r2', 'A-002'], ['r3', 'A-003']]),
        }, null, 2));
        fs.writeFileSync(productsPath, JSON.stringify({
            version: 1, title: '商品', rootIds: ['p1', 'p2', 'p4'], viewMode: 'database',
            columns: [{ id: 'col_outliner', type: 'outliner', name: 'Outline', width: 200 }, { id: 'c_back', type: 'dblink', name: '注文', width: 220, relation: 'rel1', side: 'b' }],
            nodes: rows([['p1', 'りんご'], ['p2', 'みかん'], ['p4', 'ぶどう']]),
        }, null, 2));
        const relPath = path.join(note, 'outline.relations');
        fs.writeFileSync(relPath, JSON.stringify({ version: 1, relations: {
            rel1: { a: { outId: oid, columnId: 'c_link' }, b: { outId: pid, columnId: 'c_back' }, pairs: [{ a: 'r1', b: 'p2' }] },
        } }, null, 2));
        const doctor = async () => (await ok('fractal_doctor', { noteDir: note })).findings.filter((f: any) => f.level !== 'INFO');
        const before = await doctor();
        const ui = await bootNotes(page, note, fm, ordersPath);
        const chips = (rowId: string, colId: string) => page.$$eval(`.outliner-tree > .outliner-cell-dblink[data-node-id="${rowId}"][data-col-id="${colId}"] .outliner-dblink-chip`,
            (els) => els.map((e) => ((e.querySelector('.outliner-dblink-chip-label') || e).textContent || '')));
        await expect.poll(() => chips('r1', 'c_link')).toEqual(['みかん']);

        // 画面: メモに打つ → host の保存待ち
        await typeInTextCell(page, 'r1', 'c_t', 'typed');
        await ui.sendPendingSync();
        // AI: 商品 → 注文 の DB リンク列（注文.out に逆向きの列）とつながり・注文の品目にも組
        const r1 = await ok('fractal_database', { path: productsPath, ops: [
            { op: 'link-column', ref: 'o', name: '注文 2', target: '注文' },
            { op: 'link', column: '$o', node: 'りんご', targets: ['A-003'] },
        ] });
        const rel2 = r1.results[0].relation;
        await ok('fractal_database', { path: ordersPath, ops: [{ op: 'link', column: '品目', node: 'A-002', targets: ['ぶどう'] }] });
        const reverse = readJson(ordersPath).columns.find((x: any) => x.relation === rel2);
        expect(reverse).toMatchObject({ type: 'dblink', side: 'b', name: '注文 2' });
        // host の watcher（.out の照合・outline.relations の知らせ）
        expect(fm.reconcileExternalOutChange()).toBeTruthy();
        await ui.pump();
        await page.evaluate(() => { (window as any).__testApi.emitHostMessage({ type: 'outlinerDbRelationsChanged' }); });
        await ui.pump();
        await expect.poll(async () => (await model(page)).columns.map((x: any) => x.id), { timeout: 8000 }).toContain(reverse.id);
        await expect.poll(() => chips('r2', 'c_link'), { timeout: 8000 }).toEqual(['ぶどう']);
        await expect.poll(() => chips('r3', reverse.id), { timeout: 8000 }).toEqual(['りんご']);
        // 画面: A-003 の品目に「みかん」（host の正典 editRelationsReply — 書く直前に読み直す）
        await page.dblclick(`.outliner-tree > .outliner-cell-dblink[data-node-id="r3"][data-col-id="c_link"]`);
        await page.keyboard.type('み');
        await ui.pump();
        await page.locator('.outliner-dblink-dropdown .outliner-dblink-item', { hasText: 'みかん' }).first().click();
        await page.keyboard.press('Escape');
        await ui.pump();
        await expect.poll(() => chips('r3', 'c_link')).toEqual(['みかん']);
        await expect(tableCell(page, 'r1', 'c_t')).toHaveText('typed');

        const disk = await ui.flushToDisk();
        expect(disk.nodes.r1.columnValues.c_t).toBe('typed');
        expect(disk.columns.map((x: any) => x.id)).toEqual(['col_outliner', 'c_t', 'c_link', reverse.id]);
        const rel = readJson(relPath).relations;
        expect(rel.rel1.pairs.map((p: any) => `${p.a}-${p.b}`)).toEqual(['r1-p2', 'r2-p4', 'r3-p2']);
        expect(rel[rel2]).toMatchObject({ a: { outId: pid }, b: { outId: oid, columnId: reverse.id } });
        expect(rel[rel2].pairs.map((p: any) => `${p.a}-${p.b}`)).toEqual(['p1-r3']);
        expect(await doctor()).toEqual(before);
    });

    test('MDB-AC-5 VS Code .out editor: text typed on the screen (in the unsaved document) and typed afterwards (not sent yet), and the AI\'s column, option, cells and chart scale written to the file are all kept — reconcileOutExternal merges the document with the file (saving it) and the screen merges what it had not sent', async ({ page }) => {
        const note = fs.realpathSync(fs.mkdtempSync(path.join(tmpRoot, 'vsc-')));
        const outPath = path.join(note, 'plan.out');
        const original = JSON.stringify(planData(), null, 2);
        fs.writeFileSync(outPath, original);
        fs.writeFileSync(path.join(note, 'outline.note'), JSON.stringify({ version: 1, noteTitle: 'vsc', rootIds: ['plan'], items: { plan: { type: 'file', id: 'plan', title: 'Plan' } } }, null, 2));
        // vscode の stub（文書 = 画面が送った中身・保存すると disk へ）と outlinerProvider（selfwrite-reconcile-outliner.spec.ts と同じ読み方）
        const state = { docContent: original, saveCount: 0 };
        const vscodeNs: any = {
            workspace: {
                getConfiguration: () => ({ get: (_k: string, d: any) => d }),
                fs: { readFile: async (uri: any) => fs.readFileSync(uri.fsPath) },
                applyEdit: async (edit: any) => { if (edit._content !== null) { state.docContent = edit._content; } return true; },
                onDidChangeTextDocument: () => ({ dispose: () => {} }),
                createFileSystemWatcher: () => ({ onDidChange: () => ({ dispose: () => {} }), dispose: () => {} }),
            },
            Uri: { file: (p: string) => ({ fsPath: p }), joinPath: () => ({}) },
            Range: class { constructor(..._a: any[]) { /* noop */ } },
            WorkspaceEdit: class { _content: string | null = null; replace(_u: any, _r: any, s: string) { this._content = s; } },
            RelativePattern: class { constructor(_b: any, _p: string) { /* noop */ } },
            commands: { executeCommand: () => {} }, window: { showErrorMessage: () => {}, showInformationMessage: () => {} },
            env: {}, ViewColumn: {}, EventEmitter: class {},
        };
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        const Module = require('module'); const o = Module._load;
        Module._load = function (r: string) {
            if (r === 'vscode') { return vscodeNs; }
            // eslint-disable-next-line prefer-rest-params
            return o.apply(this, arguments as any);
        };
        let provider: any;
        try {
            Object.keys(require.cache).filter((k) => k.includes(`${path.sep}src${path.sep}`) && !k.includes('notes-file-manager') && !k.includes('notes-message-handler')).forEach((k) => { delete require.cache[k]; });
            provider = require('../../src/outlinerProvider');
        } finally {
            Module._load = o;
            Object.keys(require.cache).filter((k) => k.includes(`${path.sep}src${path.sep}`) && !k.includes('notes-file-manager') && !k.includes('notes-message-handler')).forEach((k) => { delete require.cache[k]; });
        }
        const inst = new provider.OutlinerProvider({} as any);
        const doc = {
            uri: { fsPath: outPath, toString: () => `file://${outPath}` },
            getText: () => state.docContent,
            positionAt: () => ({ line: 0, character: 0 }),
            lineCount: 1,
            save: async () => { state.saveCount++; fs.writeFileSync(outPath, state.docContent); return true; },
        };
        const reconcileState = { diskBase: original as string | undefined, setDiskBase(s: string) { this.diskBase = s; } };

        await page.clock.setFixedTime(TODAY);
        await page.goto('/standalone-outliner.html');
        await page.waitForFunction(() => (window as any).__testApi?.ready);
        await page.evaluate(({ d, m, k }) => {
            Object.assign((window as any).__outlinerMessages, m);
            (window as any).__testApi.initOutliner(d, k);
        }, { d: planData(), m: JA, k: outPath });
        await page.waitForTimeout(150);
        const lastSync = () => page.evaluate(() => { const ms = (window as any).__testApi.messages.filter((x: any) => x.type === 'syncData'); return ms.length ? ms[ms.length - 1].content : null; });
        const g0 = await ok('fractal_get', { path: outPath });

        // 画面: メモに打つ → 送る（provider は文書に書く — 保存はまだ）。続けて選択肢を選ぶ（まだ送らない）
        await typeInTextCell(page, 'a', 'c_t', 'first');
        await expect.poll(lastSync, { timeout: 5000 }).not.toBeNull();
        state.docContent = (await lastSync())!;
        await pickOption(page, 'a', 'c_m', 'tod', '#todo');
        // AI: 同じ .out（disk）に書く
        const r = await ok('fractal_database', { path: outPath, expectedHash: g0.contentHash, ops: [
            { op: 'add-option', column: '状態', label: 'done' },
            { op: 'set-cell', node: 'Design', column: '状態', value: ['doing'] },
            { op: 'add-column', ref: 'm', type: 'text', name: 'AI メモ' },
            { op: 'set-cell', node: 'Test', column: '$m', value: 'from AI' },
            { op: 'gantt', scale: 'week' },
        ] });
        const aiCol = r.refs.m;
        // FileSystemWatcher の照合（文書と disk を 3-way で混ぜて保存し、画面へ知らせる）
        const posted: any[] = [];
        await inst.reconcileOutExternal(doc, { webview: { postMessage: (m: any) => { posted.push(m); return Promise.resolve(true); } } }, () => { /* noop */ }, reconcileState);
        expect(state.saveCount).toBe(1);
        const saved = readJson(outPath);
        expect(saved.nodes.a.columnValues.c_t, '文書（画面が送った文字）を外の中身で置き換えない').toBe('first');
        expect(saved.nodes.c.columnValues[aiCol]).toBe('from AI');
        expect(saved.gantt.scale).toBe('week');
        const up = posted.find((m) => m.type === 'updateData');
        expect(up.externalBase).toBeTruthy();
        await page.evaluate((m) => (window as any).__hostMessageHandler(m), up);
        await expect.poll(async () => (await model(page)).columns.map((x: any) => x.id), { timeout: 8000 }).toContain(aiCol);
        const check = (d: any, where: string) => {
            expect(d.nodes.a.columnValues.c_t, where).toBe('first');
            expect(labelsOf(d, 'a', 'c_m'), where).toEqual(['#doing', '#todo']);
            expect(d.columns.find((x: any) => x.id === 'c_m').options.map((o2: any) => o2.label).sort(), where).toEqual(['#doing', '#done', '#todo']);
            expect(d.nodes.c.columnValues[aiCol], where).toBe('from AI');
            expect(d.gantt.scale, where).toBe('week');
        };
        await expect.poll(async () => labelsOf(await model(page), 'a', 'c_m'), { timeout: 8000 }).toEqual(['#doing', '#todo']);
        check(await model(page), '画面');
        await expect(page.locator('.outliner-gantt')).toHaveAttribute('data-scale', 'week');
        // 画面が混ぜた中身を送る（VS Code は文書に書く）
        await page.evaluate(() => { (window as any).Outliner.flushSync(); });
        await expect.poll(async () => { const s = await lastSync(); return s ? labelsOf(JSON.parse(s), 'a', 'c_m') : []; }, { timeout: 5000 }).toEqual(['#doing', '#todo']);
        check(JSON.parse((await lastSync())!), '画面が送る内容');
    });
});
