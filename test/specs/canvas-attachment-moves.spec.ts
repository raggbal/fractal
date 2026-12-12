/**
 * canvas-attachment-moves.spec.ts — キャンバスの D&D・クリップボードの道の UI の半分（spec 20261208-1235-canvas-as-attachment D7 / D8）。
 *
 * CAA-AC-4（UI の半分 — host の半分は test/unit/canvas-as-attachment.spec.ts）: D&D・クリップボードの道（ツリー → outliner・md、
 *   ノード → ツリー・md、md → outliner・ツリー、ノードのコピー / 切り取り・ツリーのコピー → ほかの .out・outliner）がページと同じ規則で
 *   動き 1 回の undo。ツリーに無いキャンバスへの In-App リンクが開ける
 *
 * ハーネス（test/utils/caa-harness.ts）: 本物の Notes の webview（standalone-notes.html）⇄ 本物の NotesEditorProvider（mock は vscode だけ）。
 * D&D は本物の受け手に DragEvent を配る（送り手の dragstart が積んだ DataTransfer をそのまま drop へ — ほかの D&D の spec と同じ）。
 * クリップボードは本物のキー（Cmd+C / Cmd+X）で書かせ、OS の clipboard の中身を本物の paste イベントで貼る。
 *
 * 直す前に落ちることの確かめ（2026-12-12 に実施）: webview の変更を外した src（HEAD の webview・shared の .js / .css）で
 * test/build-standalone-notes.js を回した html を別の port で配って回すと 11 件中 9 件が落ちる（ツリーのキャンバスの MIME・ノードのキャンバスの
 * アイコン・md の絵のカード・クリップボードの canvasId・D&D の undo が無い）。残りの 2 件（ツリーの Cmd+C → outliner・ツリーに無いキャンバスの
 * In-App）は host の半分の道なので、CAA_SRC=<HEAD の src>（host を直す前）で回すと落ちる
 */
import { test, expect, Page } from '@playwright/test';
import * as fs from 'fs';
import * as path from 'path';
import { bootNotes, cleanupTmp, MOD, MAIN_MD, SIDE_MD, mdOf, ledger, rootCanvases, outData, stickyCanvasText, NotesEnv } from '../utils/caa-harness';

test.afterAll(() => { cleanupTmp(); });
test.use({ viewport: { width: 1400, height: 900 } });

function n(id: string, text: string, extra: any = {}) {
    return Object.assign({ id, parentId: null, children: [], text, tags: [], isPage: false, pageId: null, collapsed: false, checked: null, subtext: '', images: [], filePath: null }, extra);
}

interface Fx { outPath: string; out2Path: string; mdPath: string; pagePath: string; tcId: string; tcPath: string }

const MD_BODY = '# メモ\n\n最初の段落\n\n[[ボード]](board1.canvas)\n\n終わりの段落\n';

/**
 * note:
 * - ツリー: .out「計画」（a / b / キャンバスのノード cvn = nodecv.canvas / ページのノード pg = page-1.md）・.out「別の計画」（x）・
 *   md「メモ」（`[[ボード]](board1.canvas)` — md のキャンバス）・ツリーのキャンバス「ツリーのボード」
 * - キャンバスはどれも付箋 1 枚（中身で写し・移動を見分ける）
 * pageBody を渡すとページの md の中身（サイドパネルで開く md）
 */
function setupFixture(note: string, NFM: any, pageBody?: string): Fx {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const CM = require('../../src/shared/canvas-model.js');
    const fm = new NFM(note);
    fm.loadStructure();
    const out2Path: string = fm.createFile('別の計画', null, null);
    const outPath: string = fm.createFile('計画', null, null);
    const mdPath: string = fm.createMarkdownFile('メモ', null, null);
    const tcPath: string = fm.createCanvasFile('ツリーのボード', null, null);
    const tcId = path.basename(tcPath, '.canvas');
    fs.writeFileSync(tcPath, stickyCanvasText(CM, tcId, 'ツリーのボード', 'ツリーの付箋'));
    const od = JSON.parse(fs.readFileSync(outPath, 'utf8'));
    od.nodes = {
        a: n('a', 'A'), b: n('b', 'B'),
        cvn: n('cvn', 'ノードのボード', { canvasId: 'nodecv' }),
        pg: n('pg', 'ページ', { isPage: true, pageId: 'page-1' }),
    };
    od.rootIds = ['a', 'b', 'cvn', 'pg'];
    fs.writeFileSync(outPath, JSON.stringify(od, null, 2));
    const od2 = JSON.parse(fs.readFileSync(out2Path, 'utf8'));
    od2.nodes = { x: n('x', 'X') };
    od2.rootIds = ['x'];
    fs.writeFileSync(out2Path, JSON.stringify(od2, null, 2));
    fs.writeFileSync(path.join(note, 'nodecv.canvas'), stickyCanvasText(CM, 'nodecv', 'ノードのボード', 'ノードの付箋'));
    fs.writeFileSync(mdPath, MD_BODY);
    fs.writeFileSync(path.join(note, 'board1.canvas'), stickyCanvasText(CM, 'board1', 'ボード', 'md の付箋'));
    fm.openFile(outPath);
    const pagePath: string = fm.getPageFilePath('page-1');
    fs.writeFileSync(pagePath, pageBody || '# ページ\n\nページの段落\n');
    return { outPath, out2Path, mdPath, pagePath, tcId, tcPath };
}

const nodeEl = (page: Page, id: string) => page.locator('.outliner-node[data-id="' + id + '"]');
const treeRow = (id: string) => '.file-panel-item[data-item-id="' + id + '"]';
const embed = (page: Page, scope: string, hrefEnd?: string) =>
    page.locator(scope + ' a.md-canvas-embed' + (hrefEnd ? '[data-markdown-path$="' + hrefEnd + '"]' : ''));
const activeOf = (page: Page) => page.evaluate(() => { const t = (window as any).__testApi.tabManager.getActiveTab(); return [t.kind, t.filePath]; });
const tabsOf = (page: Page) => page.evaluate(() => (window as any).__testApi.tabManager.getTabs().map((t: any) => [t.kind, t.filePath]));
const ofType = (env: NotesEnv, type: string) => env.sent.filter((m) => m.type === type);
/** 付箋の文字（キャンバスの中身の印） */
function stickyOf(file: string): string {
    const c = JSON.parse(fs.readFileSync(file, 'utf8'));
    return ((c.items || []).find((it: any) => it.type === 'sticky') || {}).text || '';
}
/** .out のキャンバスのノード（canvasId → 文字） */
function canvasNodes(outPath: string): Array<[string, string]> {
    const od = outData(outPath);
    return Object.keys(od.nodes).map((k) => od.nodes[k]).filter((x: any) => x.canvasId).map((x: any) => [x.canvasId, x.text]);
}

/**
 * 送り手（src の要素）の dragstart で積まれた DataTransfer を、受け手（dst の要素の中の ratio の位置）の dragover → drop に渡す。
 * drop の後は dropEffect = copy（受け手が受けた）で dragend を送り手に（ツリーの dragend の知らせの判定と同じ）
 */
async function dnd(page: Page, src: string, dst: string, o: { ratio?: number; xRatio?: number } = {}): Promise<{ types: string[]; prevented: boolean; error?: string }> {
    return page.evaluate(({ src, dst, ratio, xRatio }) => {
        const s = document.querySelector(src) as HTMLElement | null;
        const d = document.querySelector(dst) as HTMLElement | null;
        if (!s || !d) { return { types: [], prevented: false, error: 'not found: ' + (!s ? src : dst) }; }
        const dt = new DataTransfer();
        s.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: dt }));
        const types = Array.from(dt.types);
        const r = d.getBoundingClientRect();
        const x = r.left + r.width * xRatio;
        const y = r.top + r.height * ratio;
        d.dispatchEvent(new DragEvent('dragenter', { bubbles: true, cancelable: true, dataTransfer: dt, clientX: x, clientY: y }));
        d.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt, clientX: x, clientY: y }));
        const drop = new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt, clientX: x, clientY: y });
        d.dispatchEvent(drop);
        try { dt.dropEffect = 'copy'; } catch (e) { /* noop */ }
        s.dispatchEvent(new DragEvent('dragend', { bubbles: true, cancelable: true, dataTransfer: dt }));
        return { types, prevented: drop.defaultPrevented };
    }, { src, dst, ratio: o.ratio ?? 0.5, xRatio: o.xRatio ?? 0.5 });
}

/** OS の clipboard（本物のキーで書いたもの）を本物の paste イベントで el に貼る */
async function pasteClipboardTo(page: Page, sel: string): Promise<void> {
    await page.evaluate(async (s) => {
        const data: Record<string, string> = {};
        for (const it of await navigator.clipboard.read()) {
            for (const t of ['text/plain', 'text/html']) {
                if (it.types.includes(t)) { data[t] = await (await it.getType(t)).text(); }
            }
        }
        const el = document.querySelector(s) as HTMLElement;
        el.focus();
        const dt = new DataTransfer();
        for (const k of Object.keys(data)) { dt.setData(k, data[k]); }
        el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
    }, sel);
}

/** 本物の Chromium と同じく、選択の無い paste は document.body に配られる（ツリー・linkedfd の受け口） */
async function pasteClipboardToBody(page: Page): Promise<void> {
    await page.evaluate(async () => {
        const data: Record<string, string> = {};
        for (const it of await navigator.clipboard.read()) {
            for (const t of ['text/plain', 'text/html']) {
                if (it.types.includes(t)) { data[t] = await (await it.getType(t)).text(); }
            }
        }
        const dt = new DataTransfer();
        for (const k of Object.keys(data)) { dt.setData(k, data[k]); }
        document.body.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
    });
}

/** サイドパネルにページのノードの md を開く（ページのアイコン = 本物の道） */
async function openPageInSidePanel(page: Page, env: NotesEnv, text: string): Promise<void> {
    await nodeEl(page, 'pg').locator('.outliner-page-icon').click();
    await env.pump();
    await expect(page.locator('.side-panel.open')).toBeVisible();
    await expect(page.locator(SIDE_MD)).toContainText(text);
    // 開くときの動き（横から出る）が終わって、段落が画面のその位置にある（drop の位置 = caretRangeFromPoint が段落を指す）
    await expect.poll(() => page.evaluate((sel) => {
        const p = document.querySelector(sel + ' p');
        if (!p) { return false; }
        const r = p.getBoundingClientRect();
        const inPanel = (x: number) => { const el = document.elementFromPoint(x, r.top + r.height / 2); return !!(el && el.closest && el.closest('.side-panel')); };
        return inPanel(r.left + 5) && inPanel(r.right - 5);
    }, SIDE_MD)).toBe(true);
}

test.describe('CAA-AC-4 ツリーのキャンバス → outliner・md（D8）', () => {
    test('CAA-AC-4: ツリーのキャンバスを outliner のノードの下へ D&D = そのノードの後ろのキャンバスのノードになり、ツリーから外れる（移動 — ファイルはそのまま・知らせは出ない）', async ({ page }) => {
        let fx = {} as Fx;
        const env = await bootNotes(page, { setup: (note, NFM) => { fx = setupFixture(note, NFM); }, open: () => fx.outPath });
        try {
            await expect(page.locator(treeRow(fx.tcId))).toHaveCount(1);
            const r = await dnd(page, treeRow(fx.tcId), '.outliner-node[data-id="b"] .outliner-text', { ratio: 0.9 });
            expect(r.error).toBeUndefined();
            expect(r.types, 'ツリーのキャンバスの MIME').toContain('application/x-fractal-tree-canvas');
            expect(r.prevented, 'outliner が受けた').toBe(true);
            await env.pump();
            const imp = ofType(env, 'notesImportCanvasIntoOut');
            expect(imp, 'host への頼みは 1 回').toHaveLength(1);
            expect(imp[0]).toMatchObject({ canvasId: fx.tcId, targetNodeId: 'b', position: 'after' });
            // outliner: b の後ろにキャンバスのノード（アイコン + 題）
            await expect.poll(() => page.evaluate(() => Array.from(document.querySelectorAll('.outliner-tree > .outliner-node, .outliner-tree .outliner-node'))
                .filter((el) => !(el.parentElement && el.parentElement.closest('.outliner-node')))
                .map((el) => (el.querySelector('.outliner-text') as HTMLElement).textContent))).toEqual(['A', 'B', 'ツリーのボード', 'ノードのボード', 'ページ']);
            const moved = page.locator('.outliner-node', { has: page.locator('.outliner-text', { hasText: /^ツリーのボード$/ }) });
            await expect(moved.locator('.outliner-canvas-icon')).toHaveCount(1);
            // ツリーから外れる（台帳・行）・ファイルはそのまま（同じ id）
            await expect(page.locator(treeRow(fx.tcId))).toHaveCount(0);
            expect(Object.keys(ledger(env.note).items)).not.toContain(fx.tcId);
            expect(fs.existsSync(fx.tcPath)).toBe(true);
            expect(canvasNodes(fx.outPath)).toEqual(expect.arrayContaining([[fx.tcId, 'ツリーのボード'], ['nodecv', 'ノードのボード']]));
            expect(ofType(env, 'notifyError'), '「キャンバスを外した」の知らせを出さない（受けた）').toEqual([]);
            expect(env.h.notices).toEqual([]);
        } finally { env.dispose(); }
    });

    test('CAA-AC-4: マインドマップでも、ツリーのキャンバスをノードへ D&D = キャンバスのノード（outliner と同じ口 — 移動）', async ({ page }) => {
        let fx = {} as Fx;
        const env = await bootNotes(page, { setup: (note, NFM) => { fx = setupFixture(note, NFM); }, open: () => fx.outPath });
        try {
            await page.evaluate(() => (window as any).Outliner.setViewMode('mindmap'));
            await expect(page.locator('.mindmap-node[data-node-id="b"]')).toBeVisible();
            // 表示の切り替えが .out に保存されてから落とす（前は host の保存の 1 秒の debounce の間の取り込みが古い disk の .out を読み、
            // 切り替えたばかりだと表示が outliner に戻った — CAA-AC-4 flush で直した: test/unit/canvas-as-attachment-flush.spec.ts。
            // ここは切り替えが届いたことの確かめとして待つ）
            await expect.poll(async () => { await env.pump(); return outData(fx.outPath).viewMode; }).toBe('mindmap');
            const r = await dnd(page, treeRow(fx.tcId), '.mindmap-node[data-node-id="b"] .mindmap-node-box', { ratio: 0.5 });
            expect(r.error).toBeUndefined();
            expect(r.prevented, 'mindmap が受けた').toBe(true);
            await env.pump();
            const imp = ofType(env, 'notesImportCanvasIntoOut');
            expect(imp, 'host への頼みは 1 回').toHaveLength(1);
            expect(imp[0]).toMatchObject({ canvasId: fx.tcId, targetNodeId: 'b' });
            await expect(page.locator('.mindmap-node .mindmap-node-canvas-icon')).toHaveCount(2);
            await expect(page.locator(treeRow(fx.tcId))).toHaveCount(0);
            await expect.poll(() => canvasNodes(fx.outPath).map((x) => x[0]).sort()).toEqual(['nodecv', fx.tcId].sort());
        } finally { env.dispose(); }
    });

    test('CAA-AC-4: ツリーのキャンバスを md へ D&D = 落とした所に [[題]](<id>.canvas) の絵が入り、ツリーから外れる（同じ note = 移動）。1 回の undo で md から外れる（サブページの D&D と同じ単位）', async ({ page }) => {
        let fx = {} as Fx;
        const env = await bootNotes(page, { setup: (note, NFM) => { fx = setupFixture(note, NFM); }, open: () => fx.mdPath });
        try {
            await expect(embed(page, MAIN_MD, 'board1.canvas')).toHaveCount(1);
            await page.evaluate((sel) => {
                const p = Array.from(document.querySelectorAll(sel + ' p')).find((x) => (x.textContent || '').indexOf('最初の段落') >= 0) as HTMLElement;
                p.setAttribute('data-test-drop', '1');
            }, MAIN_MD);
            const r = await dnd(page, treeRow(fx.tcId), MAIN_MD + ' p[data-test-drop]', { ratio: 0.5, xRatio: 0.95 });
            expect(r.error).toBeUndefined();
            expect(r.types).toContain('application/x-fractal-tree-canvas');
            await env.pump();
            const att = ofType(env, 'attachTreeItemsToMdBatch');
            expect(att, 'md への頼みは 1 回（結合の口）').toHaveLength(1);
            expect(att[0].items).toEqual([expect.objectContaining({ kind: 'canvas', id: fx.tcId })]);
            const href = fx.tcId + '.canvas';
            await expect(embed(page, MAIN_MD, href)).toHaveCount(1);
            await expect.poll(async () => { await env.pump(); return embed(page, MAIN_MD, href).getAttribute('data-canvas-state'); }).toBe('ok');
            await expect(embed(page, MAIN_MD, href).locator('.md-canvas-embed-title')).toHaveText('ツリーのボード');
            expect(await mdOf(page)).toContain('最初の段落[[ツリーのボード]](' + href + ')');
            await expect(page.locator(treeRow(fx.tcId))).toHaveCount(0);
            expect(Object.keys(ledger(env.note).items)).not.toContain(fx.tcId);
            expect(fs.existsSync(fx.tcPath)).toBe(true);
            await expect.poll(async () => { await env.pump(); return fs.readFileSync(fx.mdPath, 'utf8'); }).toContain('[[ツリーのボード]](' + href + ')');
            expect(env.h.notices).toEqual([]);

            // 1 回の undo で入れる前へ（ファイルは残る — サブページの D&D の undo と同じ）
            await page.locator(MAIN_MD + ' p', { hasText: '終わりの段落' }).click();
            await page.keyboard.press(`${MOD}+z`);
            await expect(embed(page, MAIN_MD, href)).toHaveCount(0);
            expect(await mdOf(page)).toBe(MD_BODY);
            expect(fs.existsSync(fx.tcPath)).toBe(true);
        } finally { env.dispose(); }
    });
});

test.describe('CAA-AC-4 ノードのキャンバス → ツリー・md（D8）', () => {
    test('CAA-AC-4: ノードのキャンバスのアイコンをツリーへ D&D = ツリーのキャンバスになり、ノードから外れる（page のアイコン → ツリーと同じ — 同じ id・ファイルはそのまま）', async ({ page }) => {
        let fx = {} as Fx;
        const env = await bootNotes(page, { setup: (note, NFM) => { fx = setupFixture(note, NFM); }, open: () => fx.outPath });
        try {
            // md の行の下の端（行の上 / 下の帯 = 兄弟として登録 — 自分の .out の行は no-op なので md の行で）
            const mdId = Object.keys(ledger(env.note).items).find((k) => ledger(env.note).items[k].title === 'メモ')!;
            const r = await dnd(page, '.outliner-node[data-id="cvn"] .outliner-canvas-icon', treeRow(mdId), { ratio: 0.95 });
            expect(r.error).toBeUndefined();
            expect(r.types).toEqual(expect.arrayContaining(['application/x-fractal-out-node-canvas', 'application/x-fractal-out-node-assets']));
            await env.pump();
            const reg = ofType(env, 'notesRegisterNodeAssets');
            expect(reg, 'ツリーへの頼みは 1 回（添付の道 — page と同じ）').toHaveLength(1);
            expect(reg[0].payload.assets).toEqual([expect.objectContaining({ kind: 'canvas', canvasId: 'nodecv' })]);
            await expect(page.locator(treeRow('nodecv'))).toHaveCount(1);
            expect(ledger(env.note).items.nodecv).toMatchObject({ ext: 'canvas', title: 'ノードのボード' });
            // 添付を全部ツリーへ移したノードは消える（子が無ければ — page のアイコン → ツリーと同じ detachOutNodeAssetsOwnership）
            await expect(nodeEl(page, 'cvn')).toHaveCount(0);
            expect(outData(fx.outPath).nodes.cvn).toBeUndefined();
            expect(stickyOf(path.join(env.note, 'nodecv.canvas')), '同じファイル（写していない）').toBe('ノードの付箋');
            expect(rootCanvases(env.note)).toEqual(['board1', 'nodecv', fx.tcId].sort());
        } finally { env.dispose(); }
    });

    test('CAA-AC-4: ノードのキャンバスのアイコンをサイドパネルの md へ D&D = その md のキャンバス（絵）になり、ノードから外れる。1 回の undo で md から外れる', async ({ page }) => {
        let fx = {} as Fx;
        const env = await bootNotes(page, { setup: (note, NFM) => { fx = setupFixture(note, NFM); }, open: () => fx.outPath });
        try {
            await openPageInSidePanel(page, env, 'ページの段落');
            await page.evaluate((sel) => {
                const p = Array.from(document.querySelectorAll(sel + ' p')).find((x) => (x.textContent || '').indexOf('ページの段落') >= 0) as HTMLElement;
                p.setAttribute('data-test-drop', '1');
            }, SIDE_MD);
            const r = await dnd(page, '.outliner-node[data-id="cvn"] .outliner-canvas-icon', SIDE_MD + ' p[data-test-drop]', { ratio: 0.5, xRatio: 0.95 });
            expect(r.error).toBeUndefined();
            await env.pump();
            const imp = ofType(env, 'importOutCanvasNodeToMd');
            expect(imp, 'md への頼みは 1 回').toHaveLength(1);
            expect(imp[0]).toMatchObject({ payload: { nodeId: 'cvn', canvasId: 'nodecv' }, sidePanelFilePath: fx.pagePath });
            await expect(embed(page, SIDE_MD, 'nodecv.canvas')).toHaveCount(1);
            await expect(embed(page, MAIN_MD, 'nodecv.canvas'), 'メインペインには入れない').toHaveCount(0);
            await expect.poll(async () => { await env.pump(); return embed(page, SIDE_MD, 'nodecv.canvas').getAttribute('data-canvas-state'); }).toBe('ok');
            expect(await mdOf(page, 'side')).toContain('ページの段落[[ノードのボード]](nodecv.canvas)');
            await expect(nodeEl(page, 'cvn').locator('.outliner-canvas-icon')).toHaveCount(0);
            expect(outData(fx.outPath).nodes.cvn.canvasId).toBeUndefined();
            expect(stickyOf(path.join(env.note, 'nodecv.canvas'))).toBe('ノードの付箋');
            // 1 回の undo で入れる前へ
            await page.locator(SIDE_MD + ' p', { hasText: 'ページの段落' }).click({ position: { x: 3, y: 3 } });
            await page.keyboard.press(`${MOD}+z`);
            await expect(embed(page, SIDE_MD, 'nodecv.canvas')).toHaveCount(0);
            expect(await mdOf(page, 'side')).not.toContain('nodecv.canvas');
        } finally { env.dispose(); }
    });
});

test.describe('CAA-AC-4 md のキャンバス → outliner・ツリー（D8）', () => {
    test('CAA-AC-4: サイドパネルの md の絵のカードを outliner へ D&D = キャンバスのノード（同じ id）になり、md から外れる（サブページのリンクの D&D と同じ — 移動）', async ({ page }) => {
        let fx = {} as Fx;
        const env = await bootNotes(page, {
            setup: (note, NFM) => { fx = setupFixture(note, NFM, '# ページ\n\nページの段落\n\n[[ボード]](board1.canvas)\n\n末尾\n'); fs.writeFileSync(fx.mdPath, '# メモ\n\n最初の段落\n'); },
            open: () => fx.outPath,
        });
        try {
            await openPageInSidePanel(page, env, 'ページの段落');
            await expect(embed(page, SIDE_MD, 'board1.canvas')).toHaveCount(1);
            const r = await dnd(page, SIDE_MD + ' a.md-canvas-embed[data-markdown-path="board1.canvas"]', '.outliner-node[data-id="a"] .outliner-text', { ratio: 0.9 });
            expect(r.error).toBeUndefined();
            expect(r.types, 'md のサブページの MIME（絵のカードも同じ）').toContain('application/x-fractal-md-subpage');
            await env.pump();
            const imp = ofType(env, 'importMdSubpageIntoOut');
            expect(imp, 'outliner への頼みは 1 回').toHaveLength(1);
            expect(imp[0]).toMatchObject({ payload: { href: 'board1.canvas', sourceMdPath: fx.pagePath, title: 'ボード' }, targetNodeId: 'a', position: 'after' });
            const moved = page.locator('.outliner-node', { has: page.locator('.outliner-text', { hasText: /^ボード$/ }) });
            await expect(moved.locator('.outliner-canvas-icon')).toHaveCount(1);
            await expect.poll(() => canvasNodes(fx.outPath)).toEqual(expect.arrayContaining([['board1', 'ボード']]));
            await expect.poll(async () => { await env.pump(); return fs.readFileSync(fx.pagePath, 'utf8'); }, { message: 'md から外れる（移動）' }).not.toContain('board1.canvas');
            await expect(embed(page, SIDE_MD, 'board1.canvas')).toHaveCount(0);
            expect(stickyOf(path.join(env.note, 'board1.canvas'))).toBe('md の付箋');
            expect(Object.keys(ledger(env.note).items)).not.toContain('board1');
        } finally { env.dispose(); }
    });

    test('CAA-AC-4: md の絵のカードをツリーへ D&D = ツリーのキャンバス（同じ id）になり、md から外れる（サブページのリンク → ツリーと同じ — 移動）', async ({ page }) => {
        let fx = {} as Fx;
        const env = await bootNotes(page, { setup: (note, NFM) => { fx = setupFixture(note, NFM); }, open: () => fx.mdPath });
        try {
            await expect(embed(page, MAIN_MD, 'board1.canvas')).toHaveCount(1);
            const outId = Object.keys(ledger(env.note).items).find((k) => ledger(env.note).items[k].title === '計画')!;
            const r = await dnd(page, MAIN_MD + ' a.md-canvas-embed[data-markdown-path="board1.canvas"]', treeRow(outId), { ratio: 0.95 });
            expect(r.error).toBeUndefined();
            await env.pump();
            const reg = ofType(env, 'notesRegisterSubpageFromMd');
            expect(reg, 'ツリーへの頼みは 1 回').toHaveLength(1);
            expect(reg[0].payload).toMatchObject({ href: 'board1.canvas', sourceMdPath: fx.mdPath });
            await expect(page.locator(treeRow('board1'))).toHaveCount(1);
            expect(ledger(env.note).items.board1).toMatchObject({ ext: 'canvas', title: 'ボード' });
            await expect(embed(page, MAIN_MD, 'board1.canvas'), 'md から外れる').toHaveCount(0);
            await expect.poll(async () => { await env.pump(); return fs.readFileSync(fx.mdPath, 'utf8'); }).not.toContain('board1.canvas');
            expect(stickyOf(path.join(env.note, 'board1.canvas'))).toBe('md の付箋');
        } finally { env.dispose(); }
    });
});

test.describe('CAA-AC-4 クリップボード（D8）', () => {
    test('CAA-AC-4: outliner のキャンバスのノードの Cmd+C → Cmd+V = 新しい id でキャンバスを写したノード（中身も同じ）。1 回の undo で貼ったノードが消える', async ({ page }) => {
        let fx = {} as Fx;
        const env = await bootNotes(page, { setup: (note, NFM) => { fx = setupFixture(note, NFM); }, open: () => fx.outPath });
        try {
            // カーソルを置いただけの 1 つのノードの copy（ページのノードと同じく添付ごと写す）
            await nodeEl(page, 'cvn').locator('.outliner-text').click();
            await page.keyboard.press(`${MOD}+c`);
            await env.pump();
            const save = ofType(env, 'saveOutlinerClipboard');
            expect(save.length).toBeGreaterThanOrEqual(1);
            expect(save[save.length - 1].nodes[0]).toMatchObject({ text: 'ノードのボード', canvasId: 'nodecv' });
            await nodeEl(page, 'b').locator('.outliner-text').click();
            await pasteClipboardTo(page, '.outliner-node[data-id="b"] .outliner-text');
            await env.pump();
            const cross = ofType(env, 'handleCanvasAssetCross');
            expect(cross, 'host への頼みは 1 回').toHaveLength(1);
            expect(cross[0]).toMatchObject({ canvasId: 'nodecv', isCut: false });
            const newId: string = cross[0].newCanvasId;
            expect(newId).toBeTruthy();
            expect(newId).not.toBe('nodecv');
            await expect(page.locator('.outliner-node .outliner-canvas-icon')).toHaveCount(2);
            await expect.poll(() => fs.existsSync(path.join(env.note, newId + '.canvas'))).toBe(true);
            expect(stickyOf(path.join(env.note, newId + '.canvas')), '中身も写す').toBe('ノードの付箋');
            expect(JSON.parse(fs.readFileSync(path.join(env.note, newId + '.canvas'), 'utf8')).id).toBe(newId);
            await expect.poll(async () => { await env.pump(); return canvasNodes(fx.outPath).map((x) => x[0]).sort(); }).toEqual(['nodecv', newId].sort());
            expect(Object.keys(ledger(env.note).items), 'ツリーに出ない').not.toContain(newId);
            // 1 回の undo で貼ったノードが消える（写したファイルは残る — ページのノードの写しと同じ）
            await nodeEl(page, 'a').locator('.outliner-text').click();
            await page.keyboard.press(`${MOD}+z`);
            await expect(page.locator('.outliner-node .outliner-canvas-icon')).toHaveCount(1);
            await expect.poll(async () => { await env.pump(); return canvasNodes(fx.outPath).map((x) => x[0]); }).toEqual(['nodecv']);
            expect(fs.existsSync(path.join(env.note, newId + '.canvas'))).toBe(true);
        } finally { env.dispose(); }
    });

    test('CAA-AC-4: outliner のキャンバスのノードの Cmd+X → ほかの .out へ Cmd+V = 同じ id のまま運ぶ（同じ note — 写さない）。元のノードからは外れる', async ({ page }) => {
        let fx = {} as Fx;
        const env = await bootNotes(page, { setup: (note, NFM) => { fx = setupFixture(note, NFM); }, open: () => fx.outPath });
        try {
            await nodeEl(page, 'cvn').locator('.outliner-text').click();
            await page.keyboard.press(`${MOD}+x`);
            await env.pump();
            await expect(nodeEl(page, 'cvn').locator('.outliner-canvas-icon'), '切り取ったノードからキャンバスを外す（ページと同じ）').toHaveCount(0);
            await expect.poll(async () => { await env.pump(); return outData(fx.outPath).nodes.cvn.canvasId; }).toBeUndefined();
            // ほかの .out を開いて貼る
            const out2Id = Object.keys(ledger(env.note).items).find((k) => ledger(env.note).items[k].title === '別の計画')!;
            await page.locator(treeRow(out2Id)).click();
            await env.pump();
            await expect(nodeEl(page, 'x')).toBeVisible();
            await nodeEl(page, 'x').locator('.outliner-text').click();
            await pasteClipboardTo(page, '.outliner-node[data-id="x"] .outliner-text');
            await env.pump();
            const cross = ofType(env, 'handleCanvasAssetCross');
            expect(cross, '別のファイルへの cut は host が運ぶ（1 回）').toHaveLength(1);
            expect(cross[0]).toMatchObject({ canvasId: 'nodecv', isCut: true });
            await expect(page.locator('.outliner-node .outliner-canvas-icon')).toHaveCount(1);
            await expect.poll(async () => { await env.pump(); return canvasNodes(fx.out2Path); }).toEqual([['nodecv', 'ノードのボード']]);
            expect(ofType(env, 'updateNodeCanvasId'), '同じ id のまま').toEqual([]);
            expect(rootCanvases(env.note), '写していない').toEqual(['board1', 'nodecv', fx.tcId].sort());
            expect(stickyOf(path.join(env.note, 'nodecv.canvas'))).toBe('ノードの付箋');
        } finally { env.dispose(); }
    });

    test('CAA-AC-4: ツリーのキャンバスの Cmd+C → outliner の Cmd+V = 写したキャンバスのノード（ツリーは残る）/ Cmd+X → Cmd+V = 移動（ツリーから外れる）', async ({ page }) => {
        let fx = {} as Fx;
        const env = await bootNotes(page, { setup: (note, NFM) => { fx = setupFixture(note, NFM); }, open: () => fx.outPath });
        const selectTreeRow = async (id: string) => {
            // Cmd(Ctrl)+クリック = 選ぶだけ（開かない — もう選んであれば押さない: 押すと選択から外れる）
            if (await page.locator(treeRow(id) + '.file-panel-selected').count() === 0) {
                await page.locator(treeRow(id)).click({ modifiers: [MOD as 'Meta' | 'Control'] });
            }
            await expect(page.locator(treeRow(id) + '.file-panel-selected')).toHaveCount(1);
            await page.evaluate(() => (document.getElementById('notesFileList') as HTMLElement).focus());
        };
        try {
            await selectTreeRow(fx.tcId);
            await page.keyboard.press(`${MOD}+c`);
            await page.waitForTimeout(200);
            await nodeEl(page, 'b').locator('.outliner-text').click();
            await pasteClipboardTo(page, '.outliner-node[data-id="b"] .outliner-text');
            await env.pump();
            const p1 = ofType(env, 'pasteTreeClip');
            expect(p1, 'host への頼みは 1 回').toHaveLength(1);
            expect(p1[0].clip).toMatchObject({ isCut: false, items: [expect.objectContaining({ kind: 'canvas', id: fx.tcId })] });
            await expect.poll(async () => { await env.pump(); return canvasNodes(fx.outPath).length; }).toBe(2);
            const copied = canvasNodes(fx.outPath).find((x) => x[0] !== 'nodecv')!;
            expect(copied[0], '写し = 新しい id').not.toBe(fx.tcId);
            expect(stickyOf(path.join(env.note, copied[0] + '.canvas'))).toBe('ツリーの付箋');
            await expect(page.locator(treeRow(fx.tcId)), 'copy はツリーを残す').toHaveCount(1);
            expect(Object.keys(ledger(env.note).items)).not.toContain(copied[0]);

            // Cmd+X → Cmd+V = 移動
            await selectTreeRow(fx.tcId);
            await page.keyboard.press(`${MOD}+x`);
            await page.waitForTimeout(200);
            await nodeEl(page, 'a').locator('.outliner-text').click();
            await pasteClipboardTo(page, '.outliner-node[data-id="a"] .outliner-text');
            await env.pump();
            const p2 = ofType(env, 'pasteTreeClip');
            expect(p2).toHaveLength(2);
            expect(p2[1].clip).toMatchObject({ isCut: true });
            await expect.poll(async () => { await env.pump(); return canvasNodes(fx.outPath).map((x) => x[0]); }).toContain(fx.tcId);
            await expect(page.locator(treeRow(fx.tcId)), 'cut はツリーから外す').toHaveCount(0);
            expect(fs.existsSync(fx.tcPath)).toBe(true);
            expect(env.h.notices).toEqual([]);
        } finally { env.dispose(); }
    });
});

test.describe('CAA-AC-4 開く（D7）', () => {
    test('CAA-AC-4: ツリーに無いキャンバス（md・ノードのもの）への In-App リンクが開ける（今のタブ・戻るで元へ）', async ({ page }) => {
        let fx = {} as Fx;
        const env = await bootNotes(page, {
            setup: (note, NFM) => {
                fx = setupFixture(note, NFM);
                fs.writeFileSync(fx.mdPath, MD_BODY + '\n[md のボードへ](fractal://note/Note/canvas/board1)\n\n[ノードのボードへ](fractal://note/Note/canvas/nodecv)\n');
            },
            open: () => fx.mdPath,
        });
        try {
            expect(Object.keys(ledger(env.note).items)).not.toContain('board1');
            expect(Object.keys(ledger(env.note).items)).not.toContain('nodecv');
            await page.locator(MAIN_MD + ' a', { hasText: 'md のボードへ' }).click();
            await expect.poll(async () => { await env.pump(); return activeOf(page); }).toEqual(['canvas', path.join(env.note, 'board1.canvas')]);
            expect((await tabsOf(page)).length, '今のタブ').toBe(1);
            await expect(page.locator('.canvas-container .canvas-root')).toBeVisible();
            await page.locator('#notesHistoryBack').click();
            await expect.poll(async () => { await env.pump(); return activeOf(page); }).toEqual(['md', fx.mdPath]);
            await page.locator(MAIN_MD + ' a', { hasText: 'ノードのボードへ' }).click();
            await expect.poll(async () => { await env.pump(); return activeOf(page); }).toEqual(['canvas', path.join(env.note, 'nodecv.canvas')]);
            expect(env.h.notices, '「見つからない」を出さない').toEqual([]);
        } finally { env.dispose(); }
    });
});

// ── レビュー（2026-12-12）の直し: 絵のカードの上に落とす（F1）・カードの上へカードを動かす（F2）・ツリーの中の 1 つのキャンバスの移動（F4） ──
// 直す前に落ちることの確かめ: 直す前の src（/tmp/caa-r-before-repo/src）で test/build-standalone-notes.js を回した html を別の port で配り、
// CAA_SRC=/tmp/caa-r-before-repo/src で回すと 3 件とも落ちる（H1 の中へ入る / a の中に a / 「キャンバスを外した」の誤った知らせ）
test.describe('CAA-AC-4 絵のカードの上の D&D・ツリーの中の移動（レビュー F1 / F2 / F4）', () => {
    test('CAA-AC-4: md の絵のカードの上にツリーの md・キャンバスやノードのキャンバスのアイコンを落とすと、カードの前（上半分）/ 後ろ（下半分）に入る（H1 の中に入らない — H1・md の題・台帳はそのまま）', async ({ page }) => {
        let fx = {} as Fx;
        let subId = '';
        const env = await bootNotes(page, {
            setup: (note, NFM) => {
                fx = setupFixture(note, NFM, '# ページ\n\nページの段落\n\n[[ページのボード]](board2.canvas)\n\nおわり\n');
                const fm = new NFM(note);
                fm.loadStructure();
                const sub: string = fm.createMarkdownFile('サブ', null, null);
                fs.writeFileSync(sub, '# サブ\n\nサブの本文\n');
                subId = path.basename(sub, '.md');
                // eslint-disable-next-line @typescript-eslint/no-var-requires
                fs.writeFileSync(path.join(note, 'board2.canvas'), stickyCanvasText(require('../../src/shared/canvas-model.js'), 'board2', 'ページのボード', 'ページの付箋'));
            },
            open: () => fx.mdPath,
        });
        const mdId = () => path.basename(fx.mdPath, '.md');
        const pic = (scope: string, href: string) => scope + ' a.md-canvas-embed[data-markdown-path="' + href + '"] .md-canvas-pic';
        try {
            await expect.poll(async () => { await env.pump(); return embed(page, MAIN_MD, 'board1.canvas').getAttribute('data-canvas-state'); }).toBe('ok');
            // ツリーのキャンバス → カードの絵の下半分 = カードの後ろ
            expect((await dnd(page, treeRow(fx.tcId), pic(MAIN_MD, 'board1.canvas'), { ratio: 0.85 })).error).toBeUndefined();
            await env.pump();
            await expect(embed(page, MAIN_MD, fx.tcId + '.canvas')).toHaveCount(1);
            let md = await mdOf(page);
            expect(md.startsWith('# メモ\n'), 'H1 はそのまま').toBe(true);
            expect(md).toContain('[[ボード]](board1.canvas)[[ツリーのボード]](' + fx.tcId + '.canvas)');
            await expect(page.locator(MAIN_MD + ' h1 a')).toHaveCount(0);
            // ツリーの md → カードの絵の上半分 = カードの前
            expect((await dnd(page, treeRow(subId), pic(MAIN_MD, 'board1.canvas'), { ratio: 0.15 })).error).toBeUndefined();
            await env.pump();
            md = await mdOf(page);
            expect(md.startsWith('# メモ\n')).toBe(true);
            expect(md).toContain('[[サブ]](' + subId + '.md)[[ボード]](board1.canvas)');
            await expect(page.locator(MAIN_MD + ' h1 a')).toHaveCount(0);
            // 保存された md・台帳（md の題は変わらない・運んだものはツリーから外れて md の中にある）
            await expect.poll(async () => { await env.pump(); return fs.readFileSync(fx.mdPath, 'utf8'); }).toContain('[[サブ]](' + subId + '.md)');
            expect(fs.readFileSync(fx.mdPath, 'utf8').startsWith('# メモ\n')).toBe(true);
            const items = ledger(env.note).items;
            expect(items[mdId()].title, 'md の題はそのまま').toBe('メモ');
            expect(Object.keys(items)).not.toContain(fx.tcId);
            expect(Object.keys(items)).not.toContain(subId);

            // ノードのキャンバスのアイコン → サイドパネルの md のカードの絵（下半分 = 後ろ）
            await page.locator(treeRow(path.basename(fx.outPath, '.out'))).click();
            await env.pump();
            await expect(nodeEl(page, 'cvn').locator('.outliner-canvas-icon')).toHaveCount(1);
            await openPageInSidePanel(page, env, 'ページの段落');
            await expect.poll(async () => { await env.pump(); return embed(page, SIDE_MD, 'board2.canvas').getAttribute('data-canvas-state'); }).toBe('ok');
            expect((await dnd(page, '.outliner-node[data-id="cvn"] .outliner-canvas-icon', pic(SIDE_MD, 'board2.canvas'), { ratio: 0.85 })).error).toBeUndefined();
            await env.pump();
            await expect(embed(page, SIDE_MD, 'nodecv.canvas')).toHaveCount(1);
            const side = await mdOf(page, 'side');
            expect(side.startsWith('# ページ\n'), 'サイドパネルの md の H1 もそのまま').toBe(true);
            expect(side).toContain('[[ページのボード]](board2.canvas)[[ノードのボード]](nodecv.canvas)');
            expect(outData(fx.outPath).nodes.cvn.canvasId, 'ノードからは外れる（移動）').toBeUndefined();
            expect(env.h.notices).toEqual([]);
        } finally { env.dispose(); }
    });

    test('CAA-AC-4: 同じ md の中で絵のカード A を カード B の絵の上へ動かすと、B の行の前（上半分）/ 後ろ（下半分）の行に並ぶ（a の中に a を入れない — 両方のリンクと題が残る）。1 回の undo で戻る', async ({ page }) => {
        let mdPath = '';
        const BODY = '# メモ\n\n最初の段落\n\n[[ボードA]](a1.canvas)\n\n[[ボードB]](b1.canvas)\n\n終わりの段落\n';
        const env = await bootNotes(page, {
            setup: (note, NFM) => {
                // eslint-disable-next-line @typescript-eslint/no-var-requires
                const CM = require('../../src/shared/canvas-model.js');
                const fm = new NFM(note);
                fm.loadStructure();
                mdPath = fm.createMarkdownFile('メモ', null, null);
                fs.writeFileSync(mdPath, BODY);
                fs.writeFileSync(path.join(note, 'a1.canvas'), stickyCanvasText(CM, 'a1', 'ボードA', 'A の付箋'));
                fs.writeFileSync(path.join(note, 'b1.canvas'), stickyCanvasText(CM, 'b1', 'ボードB', 'B の付箋'));
            },
            open: () => mdPath,
        });
        const card = (href: string) => MAIN_MD + ' a.md-canvas-embed[data-markdown-path="' + href + '"]';
        try {
            await expect.poll(async () => { await env.pump(); return page.locator(MAIN_MD + ' a.md-canvas-embed[data-canvas-state="ok"]').count(); }).toBe(2);
            // A → B の下半分 = B の後ろの行
            expect((await dnd(page, card('a1.canvas') + ' .md-canvas-embed-title', card('b1.canvas') + ' .md-canvas-pic', { ratio: 0.85 })).error).toBeUndefined();
            await env.pump();
            await expect(page.locator(MAIN_MD + ' a.md-canvas-embed a'), 'カードの中にアンカーを入れない').toHaveCount(0);
            let md = await mdOf(page);
            expect(md).toContain('[[ボードA]](a1.canvas)');
            expect(md).toContain('[[ボードB]](b1.canvas)');
            expect(md.indexOf('b1.canvas')).toBeLessThan(md.indexOf('a1.canvas'));
            expect(md, 'B の行の後ろの行（同じ行に詰めない）').toMatch(/\[\[ボードB\]\]\(b1\.canvas\)\n+\[\[ボードA\]\]\(a1\.canvas\)/);
            // B → A の上半分 = A の前の行
            expect((await dnd(page, card('b1.canvas') + ' .md-canvas-embed-title', card('a1.canvas') + ' .md-canvas-pic', { ratio: 0.15 })).error).toBeUndefined();
            await env.pump();
            await expect(page.locator(MAIN_MD + ' a.md-canvas-embed a')).toHaveCount(0);
            md = await mdOf(page);
            expect(md).toMatch(/\[\[ボードB\]\]\(b1\.canvas\)\n+\[\[ボードA\]\]\(a1\.canvas\)/);
            expect(md).toContain('最初の段落');
            expect(md).toContain('終わりの段落');
            // 1 回の undo で 1 回目の動かしの後へ（ほかの所はそのまま）
            await page.locator(MAIN_MD + ' p', { hasText: '終わりの段落' }).click();
            await page.keyboard.press(`${MOD}+z`);
            await env.pump();
            md = await mdOf(page);
            expect(md).toContain('[[ボードA]](a1.canvas)');
            expect(md).toContain('[[ボードB]](b1.canvas)');
        } finally { env.dispose(); }
    });

    test('CAA-AC-4: ツリーの中で 1 つのキャンバスを並べ替える・フォルダへ入れる（本物のマウスの D&D）と、移動だけして「キャンバスを外した」とは知らせない', async ({ page }) => {
        let fx = {} as Fx;
        let folderId = '';
        const env = await bootNotes(page, {
            setup: (note, NFM) => {
                fx = setupFixture(note, NFM);
                const fm = new NFM(note);
                fm.loadStructure();
                const st = fm.createFolder('フォルダ', null, null);
                folderId = Object.keys(st.items).find((k) => st.items[k].type === 'folder' && st.items[k].title === 'フォルダ') as string;
            },
            open: () => fx.mdPath,
        });
        try {
            const rootsBefore: string[] = ledger(env.note).rootIds;
            expect(rootsBefore).toContain(fx.tcId);
            const src = page.locator(treeRow(fx.tcId));
            const dst = page.locator(treeRow(path.basename(fx.out2Path, '.out')));
            const box = await dst.boundingBox();
            await src.dragTo(dst, { targetPosition: { x: box!.width / 2, y: box!.height * 0.9 } });
            await env.pump();
            const roots: string[] = ledger(env.note).rootIds;
            expect(roots.indexOf(fx.tcId), '並べ替えた').not.toBe(rootsBefore.indexOf(fx.tcId));
            // フォルダへ入れる
            const fol = page.locator('.file-panel-folder[data-folder-id="' + folderId + '"] > .file-panel-folder-header');
            const fbox = await fol.boundingBox();
            await page.locator(treeRow(fx.tcId)).dragTo(fol, { targetPosition: { x: fbox!.width / 2, y: fbox!.height * 0.4 } });
            await env.pump();
            expect(ledger(env.note).items[folderId].childIds, 'フォルダの中へ').toContain(fx.tcId);
            expect(env.sent.filter((m) => m.type === 'notifyError'), '「キャンバスを外した」の知らせは出さない').toEqual([]);
            expect(env.h.notices).toEqual([]);
        } finally { env.dispose(); }
    });
});
