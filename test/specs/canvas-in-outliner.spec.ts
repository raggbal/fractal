/**
 * canvas-in-outliner.spec.ts — outliner・mindmap のノードのキャンバス（spec 20261208-1235-canvas-as-attachment D5 / D6 / D7）の UI。
 *
 * CAA-AC-3: outliner の「キャンバスにする」・@canvas でアイコンと題が付く（mindmap も）。クリック・Cmd 単独のクリック = 今のタブ、
 *   Cmd+Shift+クリック・中ボタン・Cmd+/ = 新しいタブ（2026-12-13 の改め — ADRL-0112。メニューの shortcut も Cmd+Shift+Click）。「キャンバスを外す」で
 *   ファイルは残る。ページのあるノードには付けない
 *   2026-12-13 の改めの確かめ: この作業の前の src の写し（/tmp/caa2-before — src・test を写し node_modules を symlink）で
 *   test/build-standalone-notes.js を回した html を別の port（3100）で配り、CAA_SRC=/tmp/caa2-before/src で回すと、開き方の 2 件・メニューの
 *   shortcut の 1 件が落ちる（Cmd 単独が新しいタブ・shortcut が Cmd+/）
 *
 * ハーネス（test/utils/caa-harness.ts）: 本物の Notes の webview（standalone-notes.html）⇄ 本物の NotesEditorProvider（mock は vscode だけ）。
 *
 * 直す前に落ちることの確かめ（2026-12-12 に実施）: webview の変更を外した src（HEAD の webview・shared の .js / .css）で
 * test/build-standalone-notes.js を回した html を別の port で配って回すと 5 件とも落ちる（「キャンバスにする」が無い・@canvas が付かない・
 * アイコンが無い・開く口が無い）
 */
import { test, expect, Page } from '@playwright/test';
import * as fs from 'fs';
import * as path from 'path';
import { bootNotes, cleanupTmp, MOD, ledger, rootCanvases, outData, NotesEnv } from '../utils/caa-harness';

test.afterAll(() => { cleanupTmp(); });
test.use({ viewport: { width: 1400, height: 900 } });

function n(id: string, text: string, extra: any = {}) {
    return Object.assign({ id, parentId: null, children: [], text, tags: [], isPage: false, pageId: null, collapsed: false, checked: null, subtext: '', images: [], filePath: null }, extra);
}

interface Paths { outPath: string; pagePath: string }

/** .out「計画」: ただのノード plain / ページのノード pg（page-1.md）/ もう 1 つのただのノード raw。canvasNode を渡すとキャンバスのノード cv も */
function setupPlan(note: string, NFM: any, canvasNode?: { id: string; title: string }): Paths {
    const fm = new NFM(note);
    fm.loadStructure();
    const outPath: string = fm.createFile('計画', null, null);
    const od = JSON.parse(fs.readFileSync(outPath, 'utf8'));
    const nodes: any = { plain: n('plain', 'ボードの案'), pg: n('pg', 'ページ', { isPage: true, pageId: 'page-1' }), raw: n('raw', 'ラフ') };
    const roots = ['plain', 'pg', 'raw'];
    if (canvasNode) {
        nodes.cv = n('cv', canvasNode.title, { canvasId: canvasNode.id });
        roots.push('cv');
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        const CM = require('../../src/shared/canvas-model.js');
        const c = CM.createCanvas({ id: canvasNode.id, title: canvasNode.title });
        CM.addItem(c, 'sticky', { x: 0, y: 0, text: '中の付箋' });
        fs.writeFileSync(path.join(note, canvasNode.id + '.canvas'), CM.serializeCanvas(c));
    }
    od.nodes = nodes;
    od.rootIds = roots;
    fs.writeFileSync(outPath, JSON.stringify(od, null, 2));
    fm.openFile(outPath);
    const pagePath: string = fm.getPageFilePath('page-1');
    fs.writeFileSync(pagePath, '# ページ\n\n本文\n');
    return { outPath, pagePath };
}

const nodeEl = (page: Page, id: string) => page.locator('.outliner-node[data-id="' + id + '"]');
const menuLabels = (page: Page): Promise<string[]> => page.locator('.outliner-context-menu .outliner-context-menu-item .context-menu-label').allTextContents();
async function openMenu(page: Page, id: string): Promise<void> {
    await nodeEl(page, id).locator('.outliner-text').first().click({ button: 'right' });
    await expect(page.locator('.outliner-context-menu')).toBeVisible();
}
async function pickMenu(page: Page, label: string): Promise<void> {
    await page.locator('.outliner-context-menu .outliner-context-menu-item', { has: page.locator('.context-menu-label', { hasText: new RegExp('^' + label + '$') }) }).click();
}
/** 末尾に「 @word」を打つ（空白の Space は @page と同じく確定の検査をする — その検査が終わってから語を打つ） */
async function typeAtWord(page: Page, word: string): Promise<void> {
    await page.keyboard.type(' ');
    await page.waitForTimeout(50);
    await page.keyboard.type(word);
    await page.waitForTimeout(50);
}
const tabsOf = (page: Page) => page.evaluate(() => (window as any).__testApi.tabManager.getTabs().map((t: any) => [t.kind, t.filePath]));
const activeOf = (page: Page) => page.evaluate(() => { const t = (window as any).__testApi.tabManager.getActiveTab(); return [t.kind, t.filePath]; });
const opensOf = (env: NotesEnv) => env.sent.filter((m) => m.type === 'notesOpenCanvasAttachment').map((m) => [m.canvasId, m.newTab]);

test.describe('CAA-AC-3 outliner のノードのキャンバス', () => {
    test('CAA-AC-3: 右クリックの「キャンバスにする」（Make Page の隣）= キャンバスが付き、アイコンと題が出る（note の直下・ツリーに出ない・題 = ノードの文字）。1 回の undo で外れる（ファイルは残る）', async ({ page }) => {
        let p: Paths = { outPath: '', pagePath: '' };
        const env = await bootNotes(page, { setup: (note, NFM) => { p = setupPlan(note, NFM); }, open: () => p.outPath });
        try {
            await expect(nodeEl(page, 'plain')).toBeVisible();
            await openMenu(page, 'plain');
            const labels = await menuLabels(page);
            const iPage = labels.indexOf('Make Page');
            expect(iPage, 'Make Page がある').toBeGreaterThanOrEqual(0);
            expect(labels[iPage + 1], '「キャンバスにする」は Make Page の隣').toBe('Make Canvas');
            const before = rootCanvases(env.note);
            await pickMenu(page, 'Make Canvas');
            const sent = await env.pump();
            const make = sent.filter((m) => m.type === 'makeCanvas');
            expect(make, 'host への頼みは 1 回').toHaveLength(1);
            expect(make[0]).toMatchObject({ nodeId: 'plain', title: 'ボードの案' });
            const id: string = make[0].canvasId;
            expect(rootCanvases(env.note).filter((x) => before.indexOf(x) < 0)).toEqual([id]);
            const file = JSON.parse(fs.readFileSync(path.join(env.note, id + '.canvas'), 'utf8'));
            expect(file.title, 'キャンバスの題 = ノードの文字').toBe('ボードの案');
            await expect(nodeEl(page, 'plain').locator('.outliner-canvas-icon')).toHaveCount(1);
            await expect(nodeEl(page, 'plain').locator('.outliner-page-icon')).toHaveCount(0);
            await expect(nodeEl(page, 'plain').locator('.outliner-text')).toHaveText('ボードの案');
            await expect.poll(async () => { await env.pump(); return outData(p.outPath).nodes.plain.canvasId; }, { message: '.out のノードの欄 canvasId（保存は 1 秒の debounce の後）' }).toBe(id);
            expect(outData(p.outPath).nodes.plain.isPage).toBeFalsy();
            expect(Object.keys(ledger(env.note).items || {}), 'ツリーに出ない（ノードのキャンバス — D1）').not.toContain(id);

            // 1 回の undo で外れる（ファイルは残る — ページの Make Page の undo と同じ単位）
            await nodeEl(page, 'raw').locator('.outliner-text').click();
            await page.keyboard.press(`${MOD}+z`);
            await expect(nodeEl(page, 'plain').locator('.outliner-canvas-icon')).toHaveCount(0);
            await env.pump();
            await expect.poll(async () => { await env.pump(); return outData(p.outPath).nodes.plain.canvasId; }).toBeUndefined();
            expect(fs.existsSync(path.join(env.note, id + '.canvas'))).toBe(true);
        } finally { env.dispose(); }
    });

    test('CAA-AC-3: @canvas（Enter で確定 — @page と同じ打ち方）でキャンバスが付き、文字から @canvas が外れる。ページのノードには付けない（メニューにも出さない・@canvas は文字のまま）', async ({ page }) => {
        let p: Paths = { outPath: '', pagePath: '' };
        const env = await bootNotes(page, { setup: (note, NFM) => { p = setupPlan(note, NFM); }, open: () => p.outPath });
        try {
            const t = nodeEl(page, 'raw').locator('.outliner-text');
            await t.click();
            await page.keyboard.press('End');
            await typeAtWord(page, '@canvas');
            await page.keyboard.press('Enter');
            let sent = await env.pump();
            const make = sent.filter((m) => m.type === 'makeCanvas');
            expect(make).toHaveLength(1);
            expect(make[0]).toMatchObject({ nodeId: 'raw', title: 'ラフ' });
            await expect(nodeEl(page, 'raw').locator('.outliner-canvas-icon')).toHaveCount(1);
            await expect(nodeEl(page, 'raw').locator('.outliner-text')).toHaveText('ラフ');
            expect(fs.existsSync(path.join(env.note, make[0].canvasId + '.canvas'))).toBe(true);
            await expect.poll(async () => { await env.pump(); return outData(p.outPath).nodes.raw.canvasId; }, { message: '.out に保存される（1 秒の debounce の後）' }).toBe(make[0].canvasId);
            expect(outData(p.outPath).nodes.raw.text.trim()).toBe('ラフ');
            expect(Object.keys(outData(p.outPath).nodes), 'Enter で新しいノードは作らない（@page と同じ）').toHaveLength(3);

            // ページのノード: メニューに「キャンバスにする」を出さない・@canvas は付けない（文字のまま）
            await openMenu(page, 'pg');
            const labels = await menuLabels(page);
            expect(labels).not.toContain('Make Canvas');
            expect(labels).toContain('Delete Page');
            await page.evaluate(() => document.body.click());   // メニューの外のクリックで閉じる
            await expect(page.locator('.outliner-context-menu')).toHaveCount(0);
            const t3 = nodeEl(page, 'pg').locator('.outliner-text');
            await t3.click();
            await page.keyboard.press('End');
            await typeAtWord(page, '@canvas');
            await page.keyboard.press('Enter');
            sent = await env.pump();
            expect(sent.filter((m) => m.type === 'makeCanvas'), 'ページのノードにはキャンバスを付けない').toEqual([]);
            await expect(nodeEl(page, 'pg').locator('.outliner-canvas-icon')).toHaveCount(0);
            await expect.poll(async () => { await env.pump(); return outData(p.outPath).nodes.pg.text; }).toContain('@canvas');
            expect(outData(p.outPath).nodes.pg.canvasId).toBeUndefined();
            expect(outData(p.outPath).nodes.pg.pageId).toBe('page-1');
        } finally { env.dispose(); }
    });

    test('CAA-AC-3: キャンバスのノードのメニュー = 開く / 新しいタブで開く / キャンバスを外す（Make Page は出さない）。「キャンバスを外す」はノードから外すだけ（ファイルは残る・1 回の undo で戻る）', async ({ page }) => {
        let p: Paths = { outPath: '', pagePath: '' };
        const env = await bootNotes(page, { setup: (note, NFM) => { p = setupPlan(note, NFM, { id: 'cvboard', title: '既にあるボード' }); }, open: () => p.outPath });
        try {
            await expect(nodeEl(page, 'cv').locator('.outliner-canvas-icon')).toHaveCount(1);
            await expect(nodeEl(page, 'cv').locator('.outliner-text')).toHaveText('既にあるボード');
            await openMenu(page, 'cv');
            const labels = await menuLabels(page);
            expect(labels).toEqual(expect.arrayContaining(['Open Canvas', 'Open canvas in new tab', 'Remove Canvas']));
            expect(labels).not.toContain('Make Page');
            expect(labels).not.toContain('Make Canvas');
            await pickMenu(page, 'Remove Canvas');
            const sent = await env.pump();
            expect(sent.filter((m) => m.type === 'removeCanvas')).toEqual([expect.objectContaining({ nodeId: 'cv', canvasId: 'cvboard' })]);
            await expect(nodeEl(page, 'cv').locator('.outliner-canvas-icon')).toHaveCount(0);
            await expect(nodeEl(page, 'cv').locator('.outliner-text'), 'ノードと文字は残る').toHaveText('既にあるボード');
            await expect.poll(async () => { await env.pump(); return outData(p.outPath).nodes.cv.canvasId; }).toBeUndefined();
            expect(fs.existsSync(path.join(env.note, 'cvboard.canvas')), 'ファイルは残る（掃除の候補 — D9）').toBe(true);
            // 1 回の undo で戻る
            await nodeEl(page, 'raw').locator('.outliner-text').click();
            await page.keyboard.press(`${MOD}+z`);
            await expect(nodeEl(page, 'cv').locator('.outliner-canvas-icon')).toHaveCount(1);
            await env.pump();
            await expect.poll(async () => { await env.pump(); return outData(p.outPath).nodes.cv.canvasId; }).toBe('cvboard');
        } finally { env.dispose(); }
    });

    // 2026-12-13 の改め（spec D7 — ADRL-0112 と同じ修飾）: 新しいタブは Cmd(Ctrl)+Shift+クリック・Cmd(Ctrl) 単独のクリックはふつうに開く（今のタブ）。
    // 前のこの test は Cmd(Ctrl)+クリック = 新しいタブを確かめていた（修飾を改めた — 単独の Cmd を今のタブの確かめに足した）
    test('CAA-AC-3: 開く — アイコンのクリック・Cmd(Ctrl) 単独のクリック・Cmd+Enter = 今のタブ（戻るで outliner へ）/ Cmd(Ctrl)+Shift+クリック・中ボタン・Cmd+/ = 新しいタブ', async ({ page }) => {
        let p: Paths = { outPath: '', pagePath: '' };
        const env = await bootNotes(page, { setup: (note, NFM) => { p = setupPlan(note, NFM, { id: 'cvboard', title: 'ボード' }); }, open: () => p.outPath });
        const canvasPath = () => path.join(env.note, 'cvboard.canvas');
        try {
            const icon = nodeEl(page, 'cv').locator('.outliner-canvas-icon');
            await expect(icon).toHaveCount(1);
            // Cmd(Ctrl)+Shift+クリック = 新しいタブ（outliner のタブは残る）
            await icon.click({ modifiers: [MOD as 'Meta' | 'Control', 'Shift'] });
            await env.pump();
            expect(opensOf(env)).toEqual([['cvboard', true]]);
            await expect.poll(async () => { await env.pump(); return tabsOf(page); }).toEqual([['out', p.outPath], ['canvas', canvasPath()]]);
            // outliner のタブへ戻って中ボタン = 新しいタブ
            await page.evaluate(() => { const tm = (window as any).__testApi.tabManager; tm.activateTab(tm.getTabs()[0].id); });
            await env.pump();
            await expect(icon).toBeVisible();
            await icon.click({ button: 'middle' });
            await env.pump();
            expect(opensOf(env)[1]).toEqual(['cvboard', true]);
            await expect.poll(async () => { await env.pump(); return (await tabsOf(page)).length; }).toBe(3);
            // Cmd+/（ノードを選んで）= 新しいタブ
            await page.evaluate(() => { const tm = (window as any).__testApi.tabManager; tm.activateTab(tm.getTabs()[0].id); });
            await env.pump();
            await nodeEl(page, 'cv').locator('.outliner-text').click();
            await page.keyboard.press(`${MOD}+/`);
            await env.pump();
            expect(opensOf(env)[2]).toEqual(['cvboard', true]);
            await expect.poll(async () => { await env.pump(); return (await tabsOf(page)).length; }).toBe(4);

            // クリック = 今のタブ（タブは増えない）→ 戻るで outliner へ
            await page.evaluate(() => { const tm = (window as any).__testApi.tabManager; tm.activateTab(tm.getTabs()[0].id); });
            await env.pump();
            await icon.click();
            await env.pump();
            expect(opensOf(env)[3]).toEqual(['cvboard', false]);
            await expect.poll(async () => { await env.pump(); return activeOf(page); }).toEqual(['canvas', canvasPath()]);
            expect((await tabsOf(page)).length).toBe(4);
            await expect(page.locator('#notesHistoryBack')).toBeEnabled();
            await page.locator('#notesHistoryBack').click();
            await expect.poll(async () => { await env.pump(); return activeOf(page); }).toEqual(['out', p.outPath]);
            await expect(nodeEl(page, 'cv').locator('.outliner-canvas-icon')).toHaveCount(1);

            // Cmd(Ctrl) 単独のクリック = ふつうに開く（今のタブ — 📄 のアイコンの Cmd 単独と同じ。タブは増えない）→ 戻るで outliner へ
            await icon.click({ modifiers: [MOD as 'Meta' | 'Control'] });
            await env.pump();
            expect(opensOf(env)[4]).toEqual(['cvboard', false]);
            await expect.poll(async () => { await env.pump(); return activeOf(page); }).toEqual(['canvas', canvasPath()]);
            expect((await tabsOf(page)).length).toBe(4);
            await page.locator('#notesHistoryBack').click();
            await expect.poll(async () => { await env.pump(); return activeOf(page); }).toEqual(['out', p.outPath]);

            // Cmd+Enter = 今のタブ（キャンバスのノードはページを作らない）
            await nodeEl(page, 'cv').locator('.outliner-text').click();
            await page.keyboard.press(`${MOD}+Enter`);
            await env.pump();
            expect(opensOf(env)[5]).toEqual(['cvboard', false]);
            await expect.poll(async () => { await env.pump(); return activeOf(page); }).toEqual(['canvas', canvasPath()]);
            expect(env.sent.filter((m) => m.type === 'makePage'), 'ページを作らない').toEqual([]);
        } finally { env.dispose(); }
    });

    test('CAA-AC-3: キャンバスのノードのメニューの「新しいタブで開く」の shortcut は Cmd(Ctrl)+Shift+Click（📄・📎 の「新しいタブで開く」と同じ — ADRL-0112 D3）', async ({ page }) => {
        let p: Paths = { outPath: '', pagePath: '' };
        const env = await bootNotes(page, { setup: (note, NFM) => { p = setupPlan(note, NFM, { id: 'cvboard', title: 'ボード' }); }, open: () => p.outPath });
        try {
            await expect(nodeEl(page, 'cv').locator('.outliner-canvas-icon')).toHaveCount(1);
            await openMenu(page, 'cv');
            const shortcut = await page.locator('.outliner-context-menu .outliner-context-menu-item', { has: page.locator('.context-menu-label', { hasText: /^Open canvas in new tab$/ }) })
                .locator('.context-menu-shortcut').textContent();
            expect((shortcut || '').trim()).toMatch(/^(⌘|Cmd|Ctrl)\+Shift\+Click$/);
            // 新しいタブで開く（メニュー）
            await pickMenu(page, 'Open canvas in new tab');
            await env.pump();
            expect(opensOf(env)).toEqual([['cvboard', true]]);
        } finally { env.dispose(); }
    });

    // 2026-12-13 の改め（spec D7）: 新しいタブは Cmd(Ctrl)+Shift+クリック・Cmd(Ctrl) 単独はふつうに開く（前は Cmd(Ctrl)+クリック = 新しいタブを確かめていた）
    test('CAA-AC-3: マインドマップもキャンバスのアイコンと題（中身の絵は出さない）。アイコンのクリック・Cmd(Ctrl) 単独のクリック・ダブルクリック = 今のタブ / Cmd(Ctrl)+Shift+クリック・Cmd+/ = 新しいタブ', async ({ page }) => {
        let p: Paths = { outPath: '', pagePath: '' };
        const env = await bootNotes(page, { setup: (note, NFM) => { p = setupPlan(note, NFM, { id: 'cvboard', title: 'ボード' }); }, open: () => p.outPath });
        const canvasPath = () => path.join(env.note, 'cvboard.canvas');
        try {
            await page.evaluate(() => (window as any).Outliner.setViewMode('mindmap'));
            const mm = page.locator('.mindmap-node[data-node-id="cv"]');
            await expect(mm).toBeVisible();
            await expect(mm.locator('.mindmap-node-canvas-icon')).toHaveCount(1);
            await expect(mm.locator('.mindmap-node-text')).toHaveText('ボード');
            await expect(page.locator('.mindmap-node[data-node-id="pg"] .mindmap-node-canvas-icon'), 'ページのノードはページのアイコン').toHaveCount(0);
            // Cmd(Ctrl)+Shift+クリック（アイコン）= 新しいタブ
            await mm.locator('.mindmap-node-canvas-icon').click({ modifiers: [MOD as 'Meta' | 'Control', 'Shift'] });
            await env.pump();
            expect(opensOf(env)).toEqual([['cvboard', true]]);
            await expect.poll(async () => { await env.pump(); return (await tabsOf(page)).length; }).toBe(2);
            // ノードを選んで Cmd+/ = 新しいタブ
            await page.evaluate(() => { const tm = (window as any).__testApi.tabManager; tm.activateTab(tm.getTabs()[0].id); });
            await env.pump();
            await expect(mm).toBeVisible();
            await mm.click();
            await page.keyboard.press(`${MOD}+/`);
            await env.pump();
            expect(opensOf(env)[1]).toEqual(['cvboard', true]);
            await expect.poll(async () => { await env.pump(); return (await tabsOf(page)).length; }).toBe(3);
            // アイコンのクリック = 今のタブ
            await page.evaluate(() => { const tm = (window as any).__testApi.tabManager; tm.activateTab(tm.getTabs()[0].id); });
            await env.pump();
            await expect(mm).toBeVisible();
            await mm.locator('.mindmap-node-canvas-icon').click();
            await env.pump();
            expect(opensOf(env)[2]).toEqual(['cvboard', false]);
            await expect.poll(async () => { await env.pump(); return activeOf(page); }).toEqual(['canvas', canvasPath()]);
            // 戻ってダブルクリック = 今のタブ
            await page.locator('#notesHistoryBack').click();
            await expect.poll(async () => { await env.pump(); return activeOf(page); }).toEqual(['out', p.outPath]);
            await expect(mm).toBeVisible();
            await mm.locator('.mindmap-node-text').dblclick();
            await env.pump();
            expect(opensOf(env)[3]).toEqual(['cvboard', false]);
            await expect.poll(async () => { await env.pump(); return activeOf(page); }).toEqual(['canvas', canvasPath()]);
            // 戻って Cmd(Ctrl) 単独のクリック（アイコン）= ふつうに開く（今のタブ — タブは増えない）
            await page.locator('#notesHistoryBack').click();
            await expect.poll(async () => { await env.pump(); return activeOf(page); }).toEqual(['out', p.outPath]);
            await expect(mm).toBeVisible();
            const nTabs = (await tabsOf(page)).length;
            await mm.locator('.mindmap-node-canvas-icon').click({ modifiers: [MOD as 'Meta' | 'Control'] });
            await env.pump();
            expect(opensOf(env)[4]).toEqual(['cvboard', false]);
            await expect.poll(async () => { await env.pump(); return activeOf(page); }).toEqual(['canvas', canvasPath()]);
            expect((await tabsOf(page)).length).toBe(nTabs);
        } finally { env.dispose(); }
    });
});

// ── レビュー（2026-12-12）の直し: ノードの文字 → キャンバスの題（F5）・ノードのメニューの Reveal / Copy Path（F7）・作れなかったときの知らせ（F8） ──
// 直す前に落ちることの確かめ: 直す前の src（/tmp/caa-r-before-repo/src）で test/build-standalone-notes.js を回した html を別の port で配り、
// CAA_SRC=/tmp/caa-r-before-repo/src で回すと 2 件とも落ちる（題が変わらない / 作れなくても知らせない）
test.describe('CAA-AC-3 ノードのキャンバスの題・メニュー・作れなかったとき（レビュー F5 / F7 / F8）', () => {
    test('CAA-AC-3: キャンバスのノードの文字を変えて確定すると、キャンバスの題も同じになる（page の H1 と同じ — 先頭の行）。メニューに Reveal in Finder・Copy Path（page のノードと同じ — キャンバスのファイル）', async ({ page }) => {
        let p: Paths = { outPath: '', pagePath: '' };
        const env = await bootNotes(page, { setup: (note, NFM) => { p = setupPlan(note, NFM, { id: 'cvboard', title: '既にあるボード' }); }, open: () => p.outPath });
        const copied: string[] = [];
        env.h.vscode.env.clipboard.writeText = async (s: string) => { copied.push(s); };
        const canvasFile = () => path.join(env.note, 'cvboard.canvas');
        try {
            await expect(nodeEl(page, 'cv').locator('.outliner-canvas-icon')).toHaveCount(1);
            // 文字を変えて確定（ほかのノードへ移る = blur）
            await nodeEl(page, 'cv').locator('.outliner-text').click();
            await page.keyboard.press('End');
            await page.keyboard.type(' 第2版');
            await nodeEl(page, 'raw').locator('.outliner-text').click();
            await expect.poll(async () => { await env.pump(); return JSON.parse(fs.readFileSync(canvasFile(), 'utf8')).title; }).toBe('既にあるボード 第2版');
            expect(env.sent.filter((m) => m.type === 'syncNodeTextToCanvasTitle').length, '確定のときだけ（打つたびには送らない）').toBe(1);
            expect(Object.keys(ledger(env.note).items || {}), 'ツリーには出さない').not.toContain('cvboard');

            // メニュー: Reveal in Finder・Copy Path
            await openMenu(page, 'cv');
            const labels = await menuLabels(page);
            expect(labels).toEqual(expect.arrayContaining(['Reveal in Finder', 'Copy Path']));
            await pickMenu(page, 'Copy Path');
            await expect.poll(async () => { await env.pump(); return copied; }).toEqual([canvasFile()]);
            await openMenu(page, 'cv');
            await pickMenu(page, 'Reveal in Finder');
            await expect.poll(async () => { await env.pump(); return env.h.opened.filter((o: any) => o.cmd === 'revealFileInOS').map((o: any) => o.args[0].fsPath); }).toEqual([canvasFile()]);
        } finally { env.dispose(); }
    });

    test('CAA-AC-3: キャンバスを作れなかったとき（note に書けない）は、md の「キャンバスを足す」と同じ文言で知らせてノードから外す（アイコンが黙って消えない）', async ({ page }) => {
        let p: Paths = { outPath: '', pagePath: '' };
        const env = await bootNotes(page, { setup: (note, NFM) => { p = setupPlan(note, NFM); }, open: () => p.outPath });
        const orig = env.NotesFileManager.prototype.createAttachedCanvasFile;
        env.NotesFileManager.prototype.createAttachedCanvasFile = function () { return null; };   // 書けない（I/O の失敗）
        try {
            await expect(nodeEl(page, 'plain')).toBeVisible();
            const before = rootCanvases(env.note);
            await openMenu(page, 'plain');
            await pickMenu(page, 'Make Canvas');
            await env.pump();
            await expect.poll(async () => { await env.pump(); return env.h.notices; }).toContain('Could not create the canvas.');
            await expect(nodeEl(page, 'plain').locator('.outliner-canvas-icon')).toHaveCount(0);
            await expect.poll(async () => { await env.pump(); return outData(p.outPath).nodes.plain.canvasId; }).toBeUndefined();
            expect(rootCanvases(env.note)).toEqual(before);
        } finally {
            env.NotesFileManager.prototype.createAttachedCanvasFile = orig;
            env.dispose();
        }
    });
});
