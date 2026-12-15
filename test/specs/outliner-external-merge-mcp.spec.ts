/**
 * outliner-external-merge-mcp.spec.ts — 開いている画面（Notes の Outliner・Mindmap・VS Code の .out のエディタ）に AI（MCP の fractal_outliner・
 * fractal_modify）が書いても、画面の編集も AI の書き込みも消えない（spec 20261216-0102-mcp-remaining-parity D6 / MRP-AC-6）
 *
 * - Notes の Outliner: 画面で打った文字（host の保存待ち）と、打った後の文字（画面の未送信）がある間に、AI がタスクモード・ピン留めのタグ・
 *   検索のフォーカス・グループ・ノードの色・サブテキストを同じ .out に書く → host の照合（reconcileExternalOutChange）→ 画面・画面が送る中身・
 *   disk のどれにも両方。AI が変えた検索のフォーカスは画面に出て、画面の次の保存で戻さない
 * - Notes の Mindmap: 画面でレイアウトを変え・グループを作った（未送信）間に、AI がグループ・関係線・ノードの色を足す → どれも残る（マインドマップの
 *   設定はキーごと・groups / relationships は id ごと — external-merge.js）。AI が表示モードを変えると、開いている画面もそのモードに切り替わり、
 *   画面の次の保存で戻さない
 * - VS Code の .out のエディタ: outlinerProvider の外の変更の照合（reconcileOutExternal）が 3-way のとき（spec 20261215-2351 の 2 回目の担当の
 *   直し — このブランチの元には無い）だけ回す。無いときは skip（わけを出す）
 *
 * ハーネス: test/html/standalone-notes.html + 本物の host（handleNotesMessage + NotesFileManager — database-external-merge.spec.ts と同じ組み方）。
 * 落ちることの確かめ方（2026-12-16 に外して回した）: external-merge.js の mindmap / pinnedTags / node.mindmap の合成（mergeMindmapSettings など）を外す →
 * Mindmap の 1 本（AI のグループ・関係線が消える）と Outliner の 1 本（ピン留めのタグ）が落ちる。outliner.js の applyMergedExternalUpdate の
 * 表示モードの取り込み・applyExternalUpdate の searchFocusMode の取り込みを外す → それぞれの 1 本が落ちる
 */
import { test, expect, Page } from '@playwright/test';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { McpTestClient, MCP_SERVER } from '../utils/mcp-client';

function loadHost(): any {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const Module = require('module'); const o = Module._load;
    Module._load = function (r: string) {
        if (r === 'vscode') { return { workspace: { getConfiguration: () => ({ get: () => undefined }), fs: { delete: async () => { throw new Error('no trash in test'); } } }, Uri: { file: (p: string) => ({ fsPath: p }), joinPath: () => ({}) }, commands: { executeCommand: () => {} }, window: { showErrorMessage: () => {}, showInformationMessage: () => {}, showWarningMessage: async () => undefined }, env: {}, ViewColumn: {}, EventEmitter: class {} }; }
        // eslint-disable-next-line prefer-rest-params
        return o.apply(this, arguments as any);
    };
    try {
        return { NotesFileManager: require('../../src/shared/notes-file-manager').NotesFileManager, mh: require('../../src/shared/notes-message-handler') };
    } finally { Module._load = o; }
}
const H = loadHost();

let tmpRoot: string;
test.beforeAll(() => { tmpRoot = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'outliner-merge-mcp-'))); });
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
const model = (page: Page) => page.evaluate(() => JSON.parse(JSON.stringify((window as any).Outliner.getModel().serialize())));
/** 画面が送る中身（serializeForSave — pinnedTags・searchFocusMode も） */
const sent = (page: Page) => page.evaluate(() => { (window as any).Outliner.flushSync(); const s = (window as any).__testApi.lastSyncData; return s ? JSON.parse(s) : null; });

function planData(): any {
    return {
        version: 1, title: 'Plan', rootIds: ['a', 'b', 'c', 'd', 'e'],
        nodes: {
            a: N('a', null, [], 'Alpha'), b: N('b', null, [], 'Bravo'), c: N('c', null, [], 'Charlie'), d: N('d', null, [], 'Delta', { checked: true }),
            e: N('e', null, [], 'tagged #mine'),
        },
    };
}

/** 新しい note に .out を置いて Notes の画面と本物の host を起こす（host の外の変更の知らせは updateData { externalBase } — notesEditorProvider と同じ形） */
async function bootNotes(page: Page, data: any) {
    const note = fs.realpathSync(fs.mkdtempSync(path.join(tmpRoot, 'notes-')));
    const fm = new H.NotesFileManager(note);
    fm.loadStructure();
    const outPath: string = fm.createFile('Plan', null, null);
    fs.writeFileSync(outPath, JSON.stringify(data, null, 2));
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
    await page.goto('/standalone-notes.html');
    await page.waitForFunction(() => (window as any).__testApi?.ready);
    await page.evaluate(({ fileList, cur, structure, folderName }) => {
        (window as any).__testApi.initNotesPanel(fileList, cur, structure, null, folderName);
    }, { fileList: fm.listFiles(), cur: outPath, structure: fm.getStructureForWebview(), folderName: path.basename(note) });
    await page.evaluate(({ p, d, id }) => {
        (window as any).__testApi.emitHostMessage({ type: 'updateData', kind: 'out', fileChangeId: id, outFileKey: p, data: d });
    }, { p: outPath, d: readJson(outPath), id: fm.getFileChangeId() });
    await page.waitForTimeout(200);
    async function pump(): Promise<void> {
        for (let round = 0; round < 12; round++) {
            await page.waitForTimeout(30);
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
    async function flushToDisk(): Promise<any> {
        await page.evaluate(() => { (window as any).Outliner.flushSync(); });
        await pump();
        fm.flushSave();
        return readJson(outPath);
    }
    async function sendPendingSync(): Promise<void> {
        await expect.poll(() => page.evaluate(() => (window as any).__testApi.messages.filter((m: any) => m.type === 'syncData').length), { timeout: 5000 }).toBeGreaterThan(0);
        await pump();
    }
    /** AI が書いた .out を host の watcher が見つけた（照合 → 画面へ知らせる） */
    async function hostSeesExternal(): Promise<void> {
        expect(fm.reconcileExternalOutChange()).toBeTruthy();
        await pump();
    }
    await pump();
    return { fm, outPath, pump, flushToDisk, sendPendingSync, hostSeesExternal };
}
async function typeAtEnd(page: Page, id: string, text: string): Promise<void> {
    await page.locator(`.outliner-node[data-id="${id}"] .outliner-text`).first().click();
    await page.keyboard.press('End');
    await page.keyboard.type(text);
}

test.describe('MRP-AC-6 開いている画面に AI が fractal_outliner / fractal_modify で書いても、どちらも消えない', () => {
    test.use({ viewport: { width: 1300, height: 800 } });
    let saveDelay: number;
    // host の保存待ち（1 秒）を試験の間は書かせない（保存待ちの間に AI が書いた形を作る）
    test.beforeEach(() => { saveDelay = (H.NotesFileManager as any).SAVE_DEBOUNCE_MS; (H.NotesFileManager as any).SAVE_DEBOUNCE_MS = 600000; });
    test.afterEach(() => { (H.NotesFileManager as any).SAVE_DEBOUNCE_MS = saveDelay; });

    test('MRP-AC-6 Notes の Outliner: 打った文字（host の保存待ち・画面の未送信）と、AI のタスクモード・ピン留めのタグ・検索のフォーカス・グループ・色・サブテキストが、画面・送る中身・disk のどれにも残る', async ({ page }) => {
        const ui = await bootNotes(page, { ...planData(), pinnedTags: ['#screen'] });
        const g0 = await ok('fractal_get', { path: ui.outPath });
        // 画面: a に打つ・タグの右クリックで #mine をピン留め → host へ（host の保存待ち）。続けて b に打つ（まだ送らない）
        await typeAtEnd(page, 'a', ' typed');
        await page.locator('.outliner-node[data-id="e"] .outliner-tag', { hasText: '#mine' }).click({ button: 'right' });
        await page.locator('.outliner-context-menu .outliner-context-menu-item', { hasText: /Add to Pinned Tags/ }).click();
        await ui.sendPendingSync();
        await typeAtEnd(page, 'b', ' more');
        // AI: 同じ .out（disk は画面の編集の前 — 読んだときの contentHash のまま）
        const r1 = await ok('fractal_outliner', { note: ui.outPath, expectedHash: g0.contentHash, ops: [
            { op: 'task-mode', on: true, scope: 'top' }, { op: 'pin-tag', tag: 'ai' }, { op: 'search-focus', on: true },
            { op: 'add-group', ref: 'g', nodes: ['Charlie'], label: 'AI group' }, { op: 'node-style', nodes: ['Charlie'], fill: '#fff7b2' },
        ] });
        await ok('fractal_modify', { note: ui.outPath, target: 'Delta', op: 'set-subtext', text: 'from AI', expectedHash: r1.contentHash });
        await ui.hostSeesExternal();
        const check = (d: any, where: string) => {
            expect(d.nodes.a.text, `${where}: 画面で打った文字（host の保存待ち）`).toBe('Alpha typed');
            expect(d.nodes.b.text, `${where}: 画面で打った文字（未送信）`).toBe('Bravo more');
            expect(d.taskMode, `${where}: AI のタスクモード`).toBe(true);
            expect([d.nodes.a.checked, d.nodes.b.checked, d.nodes.c.checked, d.nodes.d.checked], `${where}: checkbox`).toEqual([false, false, false, true]);
            expect(d.mindmap.groups.map((x: any) => x.label), `${where}: AI のグループ`).toEqual(['AI group']);
            expect(d.nodes.c.mindmap.fill, `${where}: AI の色`).toBe('#fff7b2');
            expect(d.nodes.d.subtext, `${where}: AI のサブテキスト`).toBe('from AI');
        };
        await expect.poll(async () => (await model(page)).nodes.d.subtext, { timeout: 8000 }).toBe('from AI');
        check(await model(page), '画面');
        await expect(page.locator('.outliner-node[data-id="a"] .outliner-text')).toContainText('Alpha typed');
        const s = await sent(page);
        check(s, '画面が送る中身');
        expect(s.pinnedTags, 'ピン留めのタグは両方（画面の #mine・AI の #ai）').toEqual(['#screen', '#mine', '#ai']);
        expect(s.searchFocusMode, 'AI の検索のフォーカス').toBe(true);
        // 画面でもう一度打っても（次の保存）AI の検索のフォーカス・タグを戻さない
        await typeAtEnd(page, 'c', '!');
        const disk = await ui.flushToDisk();
        check(disk, 'disk');
        expect(disk.nodes.c.text).toBe('Charlie!');
        expect(disk.pinnedTags).toEqual(['#screen', '#mine', '#ai']);
        expect(disk.searchFocusMode).toBe(true);
    });

    test('MRP-AC-6 Notes の Mindmap: 画面のレイアウト・グループ（未送信）と、AI のグループ・関係線・色がどれも残る。AI が表示モードを変えると画面も切り替わり、画面の次の保存で戻さない', async ({ page }) => {
        const ui = await bootNotes(page, { ...planData(), viewMode: 'mindmap' });
        await expect.poll(() => page.evaluate(() => (window as any).Outliner.getViewMode())).toBe('mindmap');
        await page.waitForTimeout(300);
        const g0 = await ok('fractal_get', { path: ui.outPath });
        // 画面: レイアウトを変え、Alpha でグループを作る（まだ送らない — 1 秒の保存待ちの前）
        await page.locator('.mindmap-toolbar .mindmap-tb-layout').selectOption('left');
        await page.locator('.mindmap-node[data-node-id="a"] .mindmap-node-box').first().click({ button: 'right' });
        await page.locator('.mindmap-context-menu .mindmap-ctx-item', { hasText: /^Create Group/ }).first().click();
        // AI: グループ・関係線・色
        const r = await ok('fractal_outliner', { note: ui.outPath, expectedHash: g0.contentHash, ops: [
            { op: 'add-group', ref: 'g', nodes: ['Charlie', 'Delta'], label: 'AI' },
            { op: 'add-relation', ref: 'r', from: 'Bravo', to: 'Delta' },
            { op: 'node-style', nodes: ['Bravo'], shape: 'capsule' },
        ] });
        await ui.hostSeesExternal();
        const check = (d: any, where: string) => {
            expect(d.mindmap.layout, `${where}: 画面のレイアウト`).toBe('left');
            const groups = d.mindmap.groups.map((x: any) => `${x.label}:${x.nodeIds.join(',')}`).sort();
            expect(groups, `${where}: 画面のグループと AI のグループ`).toEqual([':a', 'AI:c,d']);
            expect(d.mindmap.relationships.map((x: any) => `${x.fromNodeId}>${x.toNodeId}`), `${where}: AI の関係線`).toEqual(['b>d']);
            expect(d.nodes.b.mindmap.shape, `${where}: AI の形`).toBe('capsule');
        };
        await expect.poll(async () => (await model(page)).mindmap.relationships.length, { timeout: 8000 }).toBe(1);
        check(await model(page), '画面');
        check(await sent(page), '画面が送る中身');
        const disk = await ui.flushToDisk();
        check(disk, 'disk');
        expect(disk.mindmap.groups.find((x: any) => x.label === 'AI').id).toBe(r.refs.g);
        // AI が表示モードを Outliner に（画面は今 Mindmap）→ 画面も切り替わる。画面で打った次の保存でも Outliner のまま
        const g1 = await ok('fractal_get', { path: ui.outPath });
        await ok('fractal_outliner', { note: ui.outPath, expectedHash: g1.contentHash, ops: [{ op: 'view-mode', mode: 'outliner' }] });
        await ui.hostSeesExternal();
        await expect.poll(() => page.evaluate(() => (window as any).Outliner.getViewMode()), { timeout: 8000 }).toBe('outliner');
        await expect(page.locator('.outliner-node[data-id="a"] .outliner-text')).toHaveCount(1);
        await typeAtEnd(page, 'a', '?');
        const disk2 = await ui.flushToDisk();
        expect(disk2.nodes.a.text).toBe('Alpha?');
        expect(disk2.viewMode, 'AI の表示モードを画面の保存で戻さない').toBeUndefined();   // outliner は書かない
        expect(disk2.mindmap.layout).toBe('left');
    });

    test('MRP-AC-6 VS Code の .out のエディタ: 外の変更の照合が 3-way なら、画面の未送信の編集と AI の fractal_outliner の書き込みが両方残る', async ({ page }) => {
        // outlinerProvider の reconcileOutExternal が基準（state）を受ける 3-way の形か・VS Code の画面に external-merge.js が入っているか
        // （spec 20261215-2351 の 2 回目の担当の直し — commit 570d602。このブランチの元 97663d5 には無い）
        await page.goto('/standalone-outliner.html');
        await page.waitForFunction(() => (window as any).__testApi?.ready);
        const harnessMerges = await page.evaluate(() => !!(window as any).ExternalMerge);
        const providerSrc = fs.readFileSync(path.resolve(__dirname, '../../src/outlinerProvider.ts'), 'utf8');
        const providerMerges = /reconcileOutExternal\([^)]*state/.test(providerSrc) || /externalBase/.test(providerSrc);
        test.skip(!harnessMerges || !providerMerges, 'VS Code の .out のエディタの外の変更の 3-way（spec 20261215-2351 の commit 570d602）がこのブランチにまだ無い');
        const note = fs.realpathSync(fs.mkdtempSync(path.join(tmpRoot, 'vsc-')));
        const outPath = path.join(note, 'plan.out');
        const original = JSON.stringify(planData(), null, 2);
        fs.writeFileSync(outPath, original);
        fs.writeFileSync(path.join(note, 'outline.note'), JSON.stringify({ version: 1, noteTitle: 'vsc', rootIds: ['plan'], items: { plan: { type: 'file', id: 'plan', title: 'Plan' } } }, null, 2));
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
        await page.evaluate(({ d, k }) => { (window as any).__testApi.initOutliner(d, k); }, { d: planData(), k: outPath });
        await page.waitForTimeout(150);
        const lastSync = () => page.evaluate(() => { const ms = (window as any).__testApi.messages.filter((x: any) => x.type === 'syncData'); return ms.length ? ms[ms.length - 1].content : null; });
        const g0 = await ok('fractal_get', { path: outPath });
        // 画面: a に打つ → 送る（provider は文書に書く — 保存はまだ）。続けて b に打つ（まだ送らない）
        await typeAtEnd(page, 'a', ' typed');
        await expect.poll(lastSync, { timeout: 5000 }).not.toBeNull();
        state.docContent = (await lastSync())!;
        await typeAtEnd(page, 'b', ' more');
        // AI: 同じ .out（disk）に書く
        await ok('fractal_outliner', { note: outPath, expectedHash: g0.contentHash, ops: [
            { op: 'task-mode', on: true }, { op: 'pin-tag', tag: 'ai' }, { op: 'add-group', nodes: ['Charlie'], label: 'AI' },
        ] });
        const posted: any[] = [];
        await inst.reconcileOutExternal(doc, { webview: { postMessage: (m: any) => { posted.push(m); return Promise.resolve(true); } } }, () => { /* noop */ }, reconcileState);
        const saved = readJson(outPath);
        expect(saved.nodes.a.text, '文書（画面が送った文字）を外の中身で置き換えない').toBe('Alpha typed');
        expect(saved.taskMode).toBe(true);
        const up = posted.find((m) => m.type === 'updateData');
        expect(up.externalBase).toBeTruthy();
        await page.evaluate((m) => (window as any).__hostMessageHandler(m), up);
        await expect.poll(async () => (await model(page)).taskMode, { timeout: 8000 }).toBe(true);
        const d = await sent(page);
        expect(d.nodes.a.text).toBe('Alpha typed');
        expect(d.nodes.b.text).toBe('Bravo more');
        expect(d.pinnedTags).toEqual(['#ai']);
        expect(d.mindmap.groups.map((x: any) => x.label)).toEqual(['AI']);
    });
});
