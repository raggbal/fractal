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
 * - VS Code の .out のエディタ（2026-12-16 の見直し）: outlinerProvider の画面の syncData の当て方（applyOutSyncData）・文書の変化
 *   （handleOutDocumentChange）・保存（handleOutDocumentSaved）・外の変更の照合（reconcileOutExternal）を、本物の VS Code と同じ保存の決まりの
 *   stub（保存していない文書は読み直さない・disk が新しいと保存を断る）で動かし、本物の画面（standalone-outliner.html）とやり取りする →
 *   2 回の AI の書き込み・保存の直後の読み直しと行き違った syncData・照合の知らせと行き違った syncData・AI が画面と同じ値を書いた、のどれでも
 *   文書・disk・画面に両方（本文の衝突の写しを作らない）。本物の bridge（src/shared/outliner-host-bridge.js）が番号 extSeq を syncData に付ける
 * - ガントの欄を出すか・目盛り（spec D8）: 基準のある知らせ（VS Code）・S3 同期の結果のどちらも 3-way（外だけ・画面・両方・ガントを知らない書き手）
 *
 * 落ちることの確かめ方（2026-12-16）: src/shared/external-merge.js の列の選択肢の id ごとの合成・選択肢のセルの集合の合成を前に戻す →
 * Notes の 1 本が落ちる。outliner.js の keepViewSettings を前の形（外の変更・同期は今の値）に戻す → Notes の 1 本と D8 の 2 本が落ちる。
 * 見直しの直し（混ぜた中身を先に disk へ・古い番号の syncData を当てない・bridge の番号・syncDataStale と送り直し・D8 の 3-way とガントを
 * 知らない書き手の守り）を 1 つずつ外す → それぞれ VS Code / D8 / bridge の 1〜2 本が落ちる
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
});

// ─── VS Code の .out のエディタ（outlinerProvider.ts）を、本物の VS Code と同じ文書・保存の決まりの stub で動かす ───
//
// - 文書（TextDocument）: applyEdit で中身が変わると dirty になり onDidChangeTextDocument（provider の handleOutDocumentChange — 自分の編集の印は
//   provider が渡す setApplying のとおり）
// - disk が変わった: 保存していない編集が無ければ VS Code が読み直す（文書 = disk・onDidChangeTextDocument — vscodeReloads）。FileSystemWatcher →
//   照合（reconcileOutExternal — 本番は 100ms 後）
// - 保存: dirty でなければ false。最後に読んだ・保存した中身から disk が変わっていて、書く中身が disk と違えば FILE_MODIFIED_SINCE — 保存せず false
//   （投げない。VS Code の workbench の validateWriteFile — 中身が disk と同じなら書いて成功。本物は大きさの違いで変わったかを見る — ここは中身で見る）。
//   書いたら onDidSaveTextDocument（handleOutDocumentSaved）
// - 画面は standalone-outliner.html（outliner.js そのもの。bridge が見た知らせの番号 extSeq を syncData に付ける — src/shared/outliner-host-bridge.js
//   と同じ形）。画面 → host は applyOutSyncData（本番の onDidReceiveMessage の syncData と同じ関数 — 当てなかったら syncDataStale を画面へ）、
//   host → 画面は __hostMessageHandler

interface VsEditor {
    vs: { text: string; dirty: boolean; resolved: string; conflicts: number };
    state: any;
    /** 画面が送った syncData のうち、まだ host へ渡していないもの（送った順に取り出す） */
    takeSyncs(): Promise<any[]>;
    /** syncData を host へ（applyOutSyncData — 当てたか） */
    deliverSyncs(msgs?: any[]): Promise<boolean[]>;
    /** host が画面へ送ったもの（updateData）を画面へ */
    deliverToScreen(): Promise<void>;
    /** VS Code が disk の変化に気づく: 保存していない編集が無ければ読み直す */
    vscodeReloads(): void;
    /** FileSystemWatcher の照合 */
    reconcile(): Promise<void>;
    save(): Promise<boolean>;
    syncCount(): Promise<number>;
}

function loadProviderWith(vscodeNs: any): any {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const Module = require('module'); const o = Module._load;
    Module._load = function (r: string) {
        if (r === 'vscode') { return vscodeNs; }
        // eslint-disable-next-line prefer-rest-params
        return o.apply(this, arguments as any);
    };
    const own = (k: string) => k.includes(`${path.sep}src${path.sep}`) && !k.includes('notes-file-manager') && !k.includes('notes-message-handler');
    try {
        Object.keys(require.cache).filter(own).forEach((k) => { delete require.cache[k]; });
        return require('../../src/outlinerProvider');
    } finally {
        Module._load = o;
        Object.keys(require.cache).filter(own).forEach((k) => { delete require.cache[k]; });
    }
}

/** note（outline.note — MCP が書ける所）に .out を 1 枚 */
function vsNote(prefix: string): string {
    const note = fs.realpathSync(fs.mkdtempSync(path.join(tmpRoot, prefix + '-')));
    fs.writeFileSync(path.join(note, 'outline.note'), JSON.stringify({ version: 1, noteTitle: prefix, rootIds: ['plan'], items: { plan: { type: 'file', id: 'plan', title: 'Plan' } } }, null, 2));
    return path.join(note, 'plan.out');
}

async function bootVscode(page: Page, outPath: string, data: any): Promise<VsEditor> {
    const initial = JSON.stringify(data, null, 2);
    fs.writeFileSync(outPath, initial);
    const vs = { text: initial, dirty: false, resolved: initial, conflicts: 0 };
    let applying = false;
    const setApplying = (b: boolean) => { applying = b; };
    const toScreen: any[] = [];
    const panel = { webview: { postMessage: (m: any) => { toScreen.push(JSON.parse(JSON.stringify(m))); return Promise.resolve(true); } } };
    // eslint-disable-next-line prefer-const
    let inst: any;
    // eslint-disable-next-line prefer-const
    let state: any;
    const doc: any = {
        uri: { fsPath: outPath, toString: () => `file://${outPath}` },
        getText: () => vs.text,
        get isDirty() { return vs.dirty; },
        positionAt: () => ({ line: 0, character: 0 }),
        get lineCount() { return vs.text.split('\n').length; },
        save: async () => {
            if (!vs.dirty) { return false; }
            const disk = fs.readFileSync(outPath, 'utf8');
            if (disk !== vs.resolved && disk !== vs.text) { vs.conflicts++; return false; }   // FILE_MODIFIED_SINCE
            fs.writeFileSync(outPath, vs.text);
            vs.resolved = vs.text;
            vs.dirty = false;
            inst.handleOutDocumentSaved(state, vs.text);   // onDidSaveTextDocument
            return true;
        },
    };
    const vscodeNs: any = {
        workspace: {
            getConfiguration: () => ({ get: (_k: string, d: any) => d }),
            fs: { readFile: async (uri: any) => fs.readFileSync(uri.fsPath) },
            applyEdit: async (edit: any) => {
                if (edit._content !== null && edit._content !== vs.text) {
                    vs.text = edit._content;
                    vs.dirty = true;
                    inst.handleOutDocumentChange(doc, panel, state, applying);   // onDidChangeTextDocument
                }
                return true;
            },
            onDidChangeTextDocument: () => ({ dispose: () => {} }),
            createFileSystemWatcher: () => ({ onDidChange: () => ({ dispose: () => {} }), dispose: () => {} }),
        },
        Uri: { file: (p: string) => ({ fsPath: p }), joinPath: () => ({}) },
        Range: class { constructor(..._a: any[]) { /* noop */ } },
        WorkspaceEdit: class { _content: string | null = null; replace(_u: any, _r: any, t: string) { this._content = t; } },
        RelativePattern: class { constructor(_b: any, _p: string) { /* noop */ } },
        commands: { executeCommand: () => {} }, window: { showErrorMessage: () => {}, showInformationMessage: () => {} },
        env: {}, ViewColumn: {}, EventEmitter: class {},
    };
    const provider = loadProviderWith(vscodeNs);
    inst = new provider.OutlinerProvider({} as any);
    state = { docShadow: initial, diskBase: initial, seq: 0, initSeq: 0 };   // resolveCustomTextEditor の extState と同じ形

    await page.clock.setFixedTime(TODAY);
    await page.goto('/standalone-outliner.html');
    await page.waitForFunction(() => (window as any).__testApi?.ready);
    await page.evaluate(({ d, m, k }) => {
        Object.assign((window as any).__outlinerMessages, m);
        (window as any).__testApi.initOutliner(d, k);
    }, { d: data, m: JA, k: outPath });
    await page.waitForTimeout(150);
    let taken = 0;
    const allSyncs = (): Promise<any[]> => page.evaluate(() => (window as any).__testApi.messages.filter((x: any) => x.type === 'syncData'));
    return {
        vs, state,
        async takeSyncs() { const all = await allSyncs(); const out = all.slice(taken); taken = all.length; return out; },
        async deliverSyncs(msgs?: any[]) {
            const list = msgs || await this.takeSyncs();
            const out: boolean[] = [];
            for (const m of list) { out.push(await inst.applyOutSyncData(doc, panel, m, setApplying, state)); }
            return out;
        },
        async deliverToScreen() {
            for (const m of toScreen.splice(0)) { await page.evaluate((x) => (window as any).__hostMessageHandler(x), m); }
        },
        vscodeReloads() {
            const disk = fs.readFileSync(outPath, 'utf8');
            if (!vs.dirty && disk !== vs.text) {
                vs.text = disk;
                vs.resolved = disk;
                inst.handleOutDocumentChange(doc, panel, state, false);
            }
        },
        async reconcile() { await inst.reconcileOutExternal(doc, panel, setApplying, state); },
        save: () => doc.save(),
        async syncCount() { return (await allSyncs()).length; },
    };
}
/** outline の列の本文の末尾に打つ（編集のまま） */
async function typeInOutlineText(page: Page, nodeId: string, text: string): Promise<void> {
    await page.locator(`.outliner-tree > .outliner-node[data-id="${nodeId}"] .outliner-text`).click();
    await page.keyboard.press('End');
    await page.keyboard.type(text);
}
/** 衝突の写し（本文を両方が変えたときの -ext の兄弟）が無いか */
const extCopies = (d: any) => Object.keys(d.nodes).filter((id) => /-ext/.test(id));

test.describe('MDB-AC-5 the VS Code .out editor keeps the screen\'s and the AI\'s edits (2026-12-16 review)', () => {
    test.use({ viewport: { width: 1600, height: 800 } });

    test('MDB-AC-5 VS Code: with the screen\'s edit unsaved in the document the AI writes twice — the watcher writes the merged document to the file before saving, so VS Code\'s save goes through (no "the content of the file is newer" conflict) and the base is what is on disk; the screen\'s edit is kept in the document, the file and the screen after both writes', async ({ page }) => {
        const outPath = vsNote('vsc-save');
        const ed = await bootVscode(page, outPath, planData());
        await typeInTextCell(page, 'a', 'c_t', 'USER');
        await expect.poll(() => ed.syncCount(), { timeout: 5000 }).toBeGreaterThan(0);
        expect(await ed.deliverSyncs()).toEqual([true]);
        expect(ed.vs.dirty, '画面の編集は文書に（保存していない）').toBe(true);
        // AI 1 回目（disk には画面の編集がまだ無い）
        let g = await ok('fractal_get', { path: outPath });
        await ok('fractal_database', { path: outPath, expectedHash: g.contentHash, ops: [{ op: 'set-cell', node: 'Build', column: 'メモ', value: 'AI-1' }] });
        ed.vscodeReloads();   // dirty の文書は読み直さない
        await ed.reconcile();
        expect(ed.vs.conflicts, '保存が衝突しない').toBe(0);
        expect(ed.vs.dirty, '混ぜた中身を保存した').toBe(false);
        let disk = readJson(outPath);
        expect([disk.nodes.a.columnValues.c_t, disk.nodes.b.columnValues.c_t]).toEqual(['USER', 'AI-1']);
        expect(ed.state.diskBase, '基準 = disk にある中身').toBe(fs.readFileSync(outPath, 'utf8'));
        await ed.deliverToScreen();
        // AI 2 回目（読み直してから — disk には画面の編集もある）
        g = await ok('fractal_get', { path: outPath });
        await ok('fractal_database', { path: outPath, expectedHash: g.contentHash, ops: [{ op: 'set-cell', node: 'Build', column: 'メモ', value: 'AI-2' }] });
        ed.vscodeReloads();   // 保存した文書 → VS Code が読み直す
        await ed.reconcile();
        await ed.deliverToScreen();
        await expect.poll(async () => ((await model(page)).nodes.b.columnValues || {}).c_t, { timeout: 8000 }).toBe('AI-2');
        const check = (d: any, where: string) => {
            expect(d.nodes.a.columnValues.c_t, `${where}: 画面の編集`).toBe('USER');
            expect(d.nodes.b.columnValues.c_t, `${where}: AI の書き込み`).toBe('AI-2');
        };
        check(JSON.parse(ed.vs.text), '文書');
        check(readJson(outPath), 'disk');
        check(await model(page), '画面');
        expect(ed.vs.conflicts).toBe(0);
        // そのあとの画面の編集もそのまま文書へ（見た番号の syncData は当てる）
        await page.waitForTimeout(1700);
        const before = await ed.syncCount();
        await typeInTextCell(page, 'c', 'c_t', 'more');
        await expect.poll(() => ed.syncCount(), { timeout: 5000 }).toBeGreaterThan(before);
        const later = await ed.takeSyncs();
        expect((await ed.deliverSyncs(later)).pop()).toBe(true);
        check(JSON.parse(ed.vs.text), '文書（あとの編集）');
        expect(JSON.parse(ed.vs.text).nodes.c.columnValues.c_t).toBe('more');
    });

    test('MDB-AC-5 VS Code: right after a save (the document is not dirty) the AI writes and VS Code reloads the document; a syncData the screen sent before it saw the reload is not applied (it would put back the old content and the watcher would then drop the AI\'s write) — the screen merges the reload with its typing and sends again; the document, the file and the screen keep both, with no conflict copy of the node text', async ({ page }) => {
        const outPath = vsNote('vsc-reload');
        const ed = await bootVscode(page, outPath, planData());
        await typeInTextCell(page, 'a', 'c_t', 'X');
        await expect.poll(() => ed.syncCount(), { timeout: 5000 }).toBeGreaterThan(0);
        expect(await ed.deliverSyncs()).toEqual([true]);
        expect(await ed.save()).toBe(true);   // 保存した直後（自動保存も同じ）
        // 画面: node a の本文に打つ → syncData（まだ host に届いていない）
        await typeInOutlineText(page, 'a', 'USER');
        await expect.poll(() => ed.syncCount(), { timeout: 5000 }).toBeGreaterThan(1);
        const inflight = await ed.takeSyncs();
        expect(inflight.length).toBeGreaterThan(0);
        // AI: b のメモ → VS Code が読み直す（画面へ知らせ — 番号が進む）→ 行き違いの syncData が届く → 100ms 後に照合
        const g = await ok('fractal_get', { path: outPath });
        await ok('fractal_database', { path: outPath, expectedHash: g.contentHash, ops: [{ op: 'set-cell', node: 'Build', column: 'メモ', value: 'AI' }] });
        ed.vscodeReloads();
        expect(await ed.deliverSyncs(inflight), '読み直しの前の画面の中身は当てない').toEqual(inflight.map(() => false));
        await ed.reconcile();
        expect(JSON.parse(ed.vs.text).nodes.b.columnValues.c_t).toBe('AI');
        expect(readJson(outPath).nodes.b.columnValues.c_t, 'disk の AI の書き込みを消さない').toBe('AI');
        // 画面はまだ入力中 → 知らせを受ける → 入力が止まると取り込み、混ぜた中身を新しい番号で送り直す
        await page.keyboard.type('!');
        await ed.deliverToScreen();
        await page.keyboard.press('Escape');
        await page.waitForTimeout(1800);
        await page.evaluate(() => { (window as any).Outliner.flushSync(); });
        const resent = await ed.takeSyncs();
        expect(resent.length).toBeGreaterThan(0);
        expect(resent.every((m) => m.extSeq === ed.state.seq), '送り直しには見た番号').toBe(true);
        expect(await ed.deliverSyncs(resent)).toEqual(resent.map(() => true));
        expect(await ed.save()).toBe(true);
        const check = (d: any, where: string) => {
            expect(d.nodes.a.text, `${where}: 画面で打った本文`).toBe('DesignUSER!');
            expect(d.nodes.a.columnValues.c_t, `${where}: 画面のメモ`).toBe('X');
            expect(d.nodes.b.columnValues.c_t, `${where}: AI の書き込み`).toBe('AI');
            expect(extCopies(d), `${where}: 衝突の写しを作らない`).toEqual([]);
        };
        check(JSON.parse(ed.vs.text), '文書');
        check(readJson(outPath), 'disk');
        check(await model(page), '画面');
        expect(ed.vs.conflicts).toBe(0);
    });

    test('MDB-AC-5 VS Code: the AI wrote the same value the screen had typed (so the reload brings nothing new to the screen) while the screen\'s syncData with that and another edit was on its way — that syncData is not applied, and the screen sends its content again because the document lacks its other edit', async ({ page }) => {
        const outPath = vsNote('vsc-same');
        const ed = await bootVscode(page, outPath, planData());
        await typeInTextCell(page, 'b', 'c_t', 'same');
        await typeInTextCell(page, 'c', 'c_t', 'mine');
        await expect.poll(() => ed.syncCount(), { timeout: 5000 }).toBeGreaterThan(0);
        await page.waitForTimeout(1200);   // 最後の syncData まで
        const inflight = await ed.takeSyncs();
        const g = await ok('fractal_get', { path: outPath });
        await ok('fractal_database', { path: outPath, expectedHash: g.contentHash, ops: [{ op: 'set-cell', node: 'Build', column: 'メモ', value: 'same' }] });
        ed.vscodeReloads();
        expect(await ed.deliverSyncs(inflight)).toEqual(inflight.map(() => false));
        await ed.reconcile();
        await ed.deliverToScreen();
        // 画面は知らせ（syncDataStale）を受けて、自分から送り直す（flushSync は呼ばない — 閉じる・離れるまで待たない）
        await page.waitForTimeout(1800);
        const resent = await ed.takeSyncs();
        expect(resent.length, '画面は自分の中身を送り直す').toBeGreaterThan(0);
        expect((await ed.deliverSyncs(resent)).pop()).toBe(true);
        expect(ed.vs.dirty).toBe(true);
        expect(await ed.save()).toBe(true);
        for (const [where, d] of [['文書', JSON.parse(ed.vs.text)], ['disk', readJson(outPath)], ['画面', await model(page)]] as const) {
            expect([d.nodes.b.columnValues.c_t, d.nodes.c.columnValues.c_t], where).toEqual(['same', 'mine']);
        }
    });

    test('MDB-AC-5 VS Code: the screen\'s next syncData crosses the watcher\'s merge notice (an unsaved edit was in the document, the AI wrote, the watcher merged and saved): the crossing content is not applied over the merged document — the screen merges the notice with what it sent and sends again; all three edits are kept', async ({ page }) => {
        const outPath = vsNote('vsc-cross');
        const ed = await bootVscode(page, outPath, planData());
        await typeInTextCell(page, 'a', 'c_t', 'X');
        await expect.poll(() => ed.syncCount(), { timeout: 5000 }).toBeGreaterThan(0);
        expect(await ed.deliverSyncs()).toEqual([true]);   // 文書（保存していない）
        await typeInTextCell(page, 'c', 'c_t', 'Y');
        await expect.poll(() => ed.syncCount(), { timeout: 5000 }).toBeGreaterThan(1);
        const inflight = await ed.takeSyncs();
        const g = await ok('fractal_get', { path: outPath });
        await ok('fractal_database', { path: outPath, expectedHash: g.contentHash, ops: [{ op: 'set-cell', node: 'Build', column: 'メモ', value: 'AI' }] });
        ed.vscodeReloads();
        await ed.reconcile();   // 文書（X）と disk（AI）を混ぜて保存・画面へ知らせ
        expect(ed.vs.conflicts).toBe(0);
        expect(await ed.deliverSyncs(inflight)).toEqual(inflight.map(() => false));
        await ed.deliverToScreen();
        await page.waitForTimeout(1800);
        await page.evaluate(() => { (window as any).Outliner.flushSync(); });
        expect((await ed.deliverSyncs()).every(Boolean)).toBe(true);
        expect(await ed.save()).toBe(true);
        const check = (d: any, where: string) => {
            expect([d.nodes.a.columnValues.c_t, d.nodes.c.columnValues.c_t, d.nodes.b.columnValues.c_t], where).toEqual(['X', 'Y', 'AI']);
            expect(extCopies(d), where).toEqual([]);
        };
        check(JSON.parse(ed.vs.text), '文書');
        check(readJson(outPath), 'disk');
        check(await model(page), '画面');
    });

    test('MDB-AC-5 VS Code: text typed on the screen (in the unsaved document) and an option picked afterwards (not sent yet), and the AI\'s column, option, cells and chart scale written to the file are all kept — the watcher merges the document with the file (writing it, then saving) and the screen merges what it had not sent', async ({ page }) => {
        const outPath = vsNote('vsc-db');
        const ed = await bootVscode(page, outPath, planData());
        const g0 = await ok('fractal_get', { path: outPath });
        await typeInTextCell(page, 'a', 'c_t', 'first');
        await expect.poll(() => ed.syncCount(), { timeout: 5000 }).toBeGreaterThan(0);
        expect(await ed.deliverSyncs()).toEqual([true]);
        await pickOption(page, 'a', 'c_m', 'tod', '#todo');
        const r = await ok('fractal_database', { path: outPath, expectedHash: g0.contentHash, ops: [
            { op: 'add-option', column: '状態', label: 'done' },
            { op: 'set-cell', node: 'Design', column: '状態', value: ['doing'] },
            { op: 'add-column', ref: 'm', type: 'text', name: 'AI メモ' },
            { op: 'set-cell', node: 'Test', column: '$m', value: 'from AI' },
            { op: 'gantt', scale: 'week' },
        ] });
        const aiCol = r.refs.m;
        ed.vscodeReloads();
        await ed.reconcile();
        expect(ed.vs.conflicts).toBe(0);
        const saved = readJson(outPath);
        expect(saved.nodes.a.columnValues.c_t, '文書（画面が送った文字）を外の中身で置き換えない').toBe('first');
        expect(saved.nodes.c.columnValues[aiCol]).toBe('from AI');
        expect(saved.gantt.scale).toBe('week');
        await ed.deliverToScreen();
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
        await page.evaluate(() => { (window as any).Outliner.flushSync(); });
        await expect.poll(async () => { const all = await ed.takeSyncs(); if (all.length) { await ed.deliverSyncs(all); } return labelsOf(JSON.parse(ed.vs.text), 'a', 'c_m'); }, { timeout: 5000 }).toEqual(['#doing', '#todo']);
        check(JSON.parse(ed.vs.text), '文書（画面が送った内容）');
    });
});

// ─── ガントの欄を出すか・目盛り（spec 20261215-2351 D8 — 外の変更は 3-way） ───

test.describe('MDB-AC-5 the chart settings from outside are taken in by 3-way (spec D8)', () => {
    test.use({ viewport: { width: 1600, height: 800 } });

    test('MDB-AC-5 D8 VS Code (a change with its base): the AI hides the chart and changes the scale while the screen did not → the screen follows; the screen changed the scale (unsaved) and the AI changed it too → the screen\'s value; a writer that does not know Gantt (no gantt in the file) → the chart and the scale stay', async ({ page }) => {
        const outPath = vsNote('vsc-d8');
        const data = { ...planData(), gantt: { show: true, start: 'c_s', end: 'c_e', assignee: null } };
        const ed = await bootVscode(page, outPath, data);
        await expect(page.locator('.outliner-gantt')).toHaveCount(1);
        // 画面だけが目盛りを変えた（文書・保存していない）→ AI も変えた → 画面の値
        await page.locator('.outliner-gantt-scale-btn[data-scale="week"]').click();
        await expect.poll(() => ed.syncCount(), { timeout: 5000 }).toBeGreaterThan(0);
        expect((await ed.deliverSyncs()).every(Boolean)).toBe(true);
        let g = await ok('fractal_get', { path: outPath });
        await ok('fractal_database', { path: outPath, expectedHash: g.contentHash, ops: [{ op: 'gantt', scale: 'month' }] });
        ed.vscodeReloads();
        await ed.reconcile();
        await ed.deliverToScreen();
        await page.waitForTimeout(300);
        await expect(page.locator('.outliner-gantt')).toHaveAttribute('data-scale', 'week');
        expect((await model(page)).gantt.scale).toBe('week');
        expect(JSON.parse(ed.vs.text).gantt.scale).toBe('week');
        // 外だけが変えた: 欄を隠す・目盛り month → 画面も
        g = await ok('fractal_get', { path: outPath });
        await ok('fractal_database', { path: outPath, expectedHash: g.contentHash, ops: [{ op: 'gantt', scale: 'month', show: false }] });
        ed.vscodeReloads();
        await ed.reconcile();
        await ed.deliverToScreen();
        await expect(page.locator('.outliner-gantt')).toHaveCount(0, { timeout: 5000 });
        await expect(page.locator('.outliner-gantt-toggle-btn')).toHaveAttribute('aria-pressed', 'false');
        let m = await model(page);
        expect([m.gantt.show, m.gantt.scale]).toEqual([undefined, 'month']);
        // AI が出し直す → 画面も
        g = await ok('fractal_get', { path: outPath });
        await ok('fractal_database', { path: outPath, expectedHash: g.contentHash, ops: [{ op: 'gantt', show: true }] });
        ed.vscodeReloads();
        await ed.reconcile();
        await ed.deliverToScreen();
        await expect(page.locator('.outliner-gantt')).toHaveCount(1, { timeout: 5000 });
        await expect(page.locator('.outliner-gantt-toggle-btn')).toHaveAttribute('aria-pressed', 'true');
        // ガントを知らない書き手（gantt ごと無い）→ 欄も目盛りもそのまま
        const older = readJson(outPath);
        delete older.gantt;
        older.nodes.d.text = 'Release (older)';
        fs.writeFileSync(outPath, JSON.stringify(older, null, 2));
        ed.vscodeReloads();
        await ed.reconcile();
        await ed.deliverToScreen();
        await expect(page.locator('.outliner-tree > .outliner-node[data-id="d"] .outliner-text')).toHaveText('Release (older)', { timeout: 5000 });
        await expect(page.locator('.outliner-gantt')).toHaveCount(1);
        await expect(page.locator('.outliner-gantt')).toHaveAttribute('data-scale', 'month');
        m = await model(page);
        expect([m.gantt.show, m.gantt.scale]).toEqual([true, 'month']);
    });

    test('MDB-AC-5 D8 S3 sync result (no base — the last content the screen synced is the base): another machine changed the scale → the screen follows; it hid the chart → hidden; the screen changed the scale after its last sync → the screen\'s value; data from a version that does not know Gantt → the chart and the scale stay', async ({ page }) => {
        const data = { ...planData(), gantt: { show: true, start: 'c_s', end: 'c_e', assignee: null } };
        await page.clock.setFixedTime(TODAY);
        await page.goto('/standalone-outliner.html');
        await page.waitForFunction(() => (window as any).__testApi?.ready);
        await page.evaluate(({ d, m }) => {
            Object.assign((window as any).__outlinerMessages, m);
            (window as any).__testApi.initOutliner(d, 'plan.out');
        }, { d: data, m: JA });
        await page.waitForTimeout(150);
        await expect(page.locator('.outliner-gantt')).toHaveCount(1);
        const synced = async (patch: (d: any) => void) => {
            const d = JSON.parse(JSON.stringify(await model(page)));
            patch(d);
            await page.evaluate((x) => (window as any).__hostMessageHandler({ type: 'sync-applied', data: x }), d);
            await page.waitForTimeout(200);
        };
        // ほかの機械が目盛りを week に（画面は変えていない）
        await synced((d) => { d.gantt.scale = 'week'; d.title = 'S1'; });
        await expect(page.locator('.outliner-gantt')).toHaveAttribute('data-scale', 'week');
        expect((await model(page)).gantt.scale).toBe('week');
        // 画面が month に（まだ送っていない）→ 同期は今の基準のまま（week）→ 画面の値
        const s2 = JSON.parse(JSON.stringify(await model(page)));
        s2.title = 'S2';
        await page.locator('.outliner-gantt-scale-btn[data-scale="month"]').click();
        await page.evaluate((x) => (window as any).__hostMessageHandler({ type: 'sync-applied', data: x }), s2);
        await page.waitForTimeout(200);
        await expect(page.locator('.outliner-gantt')).toHaveAttribute('data-scale', 'month');
        // ガントを知らない版（gantt ごと無い）→ そのまま
        await synced((d) => { delete d.gantt; d.title = 'S3'; });
        await expect(page.locator('.outliner-gantt')).toHaveCount(1);
        await expect(page.locator('.outliner-gantt')).toHaveAttribute('data-scale', 'month');
        // ほかの機械が欄を隠した（gantt はある — 列の割り当てはそのまま）→ 隠す
        await page.evaluate(() => { (window as any).Outliner.flushSync(); });
        await synced((d) => { delete d.gantt.show; d.title = 'S4'; });
        await expect(page.locator('.outliner-gantt')).toHaveCount(0);
        await expect(page.locator('.outliner-gantt-toggle-btn')).toHaveAttribute('aria-pressed', 'false');
        const m = await model(page);
        expect([m.title, m.gantt.show, m.gantt.scale, m.viewMode]).toEqual(['S4', undefined, 'month', 'database']);
    });
});

test('MDB-AC-5 VS Code bridge (src/shared/outliner-host-bridge.js — the real one, not the harness copy): it keeps the number of the last notice from the host (extSeq on updateData / syncDataStale) and puts it on every syncData; before the first notice syncData has no number (the host reads it as the number the screen was opened with)', async ({ page }) => {
    const bridge = fs.readFileSync(path.resolve(__dirname, '../../src/shared/outliner-host-bridge.js'), 'utf8');
    await page.setContent('<!DOCTYPE html><html><body></body></html>');
    await page.evaluate(() => {
        (window as any).__posted = [];
        (window as any).acquireVsCodeApi = () => ({ postMessage: (m: unknown) => (window as any).__posted.push(m) });
        (window as any).__createSidePanelBridgeMethods = () => ({});
    });
    await page.addScriptTag({ content: bridge });
    const send = (t: string) => page.evaluate((x) => (window as any).outlinerHostBridge.syncData(x), t);
    const hostSays = (m: unknown) => page.evaluate((x) => { window.dispatchEvent(new MessageEvent('message', { data: x })); }, m);
    await send('a');
    await hostSays({ type: 'updateData', data: {}, externalBase: '', extSeq: 3 });
    await send('b');
    await hostSays({ type: 'updateData', data: {} });   // 番号の無い知らせは今の番号のまま
    await send('c');
    await hostSays({ type: 'syncDataStale', extSeq: 4 });
    await send('d');
    const posted = await page.evaluate(() => (window as any).__posted.filter((m: any) => m.type === 'syncData'));
    expect(posted.map((m: any) => [m.content, m.extSeq])).toEqual([['a', undefined], ['b', 3], ['c', 3], ['d', 4]]);
});
