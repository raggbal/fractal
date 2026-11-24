/**
 * VS Code の Explorer から Shift を押して落とす D&D で、dragenter のすぐあとに drop が来ても受け付ける
 * （src/shared/drag-enter-accept.js）。
 *
 * VS Code は Explorer からのドラッグを、Shift を押したときだけ webview に渡す。Fractal の上でマウスを止めて Shift を押し、
 * そのまま離すと、webview には dragenter と drop だけが来て、間に dragover が来ない（2026-11-24 実機: VS Code 1.147 で記録。
 * 確認用の画面は dragenter で受けていたので届き、Fractal はツリー・outliner とも dragenter のあと dragleave になった）。
 * Chromium は、最後の dragenter / dragover で受け付けていない drop を dragleave に変える（renderer の drag_operation_ が None）。
 * ここでは CDP の Input.dispatchDragEvent（本物の drag の判定を通る）で dragEnter → drop だけを送り、各面の drop が host へ
 * 届くかを見る。受け付けない所（ツリーの見出し）では、今までどおり受け付けないことも見る。
 *
 * 🔴 counterfactual（実装時に確認）: 3 つの harness から drag-enter-accept.js を外す → ツリー・outliner・mindmap の 3 本が RED
 * （md は以前から dragenter で受けているので外しても通る — md の 1 本は経路の番人）。
 */
import { test, expect, Page } from '@playwright/test';

const DIR = '/tmp/fr dd #1';
const P = (name: string) => `${DIR}/${name}`;
const U = (name: string) => 'file://' + encodeURI(P(name)).replace(/#/g, '%23');

/** VS Code の Explorer から 1 件をドラッグしたときの中身（2026-11-24 実機の types と同じ 5 種。chromium/x-drag-id・codeeditors は省く） */
function explorerDrag(name: string) {
    return {
        items: [
            { mimeType: 'text/plain', data: P(name) },
            { mimeType: 'text/uri-list', data: U(name) },
            { mimeType: 'resourceurls', data: JSON.stringify([U(name)]) },
            { mimeType: 'codefiles', data: JSON.stringify([P(name)]) },
            { mimeType: 'application/vnd.code.uri-list', data: U(name) },
        ],
        dragOperationsMask: 1 | 2 | 16,
    };
}

/** マウスを止めて Shift → 離す、と同じ並び: dragEnter → drop（dragOver なし）。各 dragenter が受け付けられたかも返す */
async function enterThenDrop(page: Page, x: number, y: number, name: string): Promise<boolean[]> {
    await page.evaluate(() => {
        const w = window as any;
        w.__enterPrevented = [];
        if (!w.__enterProbe) {
            w.__enterProbe = true;
            // dragenter が受け付けられたかを、ページの処理が全部終わってから記録する（md は伝播を止めるので bubble では見えない）
            window.addEventListener('dragenter', (e) => { setTimeout(() => { w.__enterPrevented.push(e.defaultPrevented); }, 0); }, true);
        }
    });
    const cdp = await page.context().newCDPSession(page);
    const data = explorerDrag(name);
    await cdp.send('Input.dispatchDragEvent', { type: 'dragEnter', x, y, data, modifiers: 8 });
    await cdp.send('Input.dispatchDragEvent', { type: 'drop', x, y, data, modifiers: 8 });
    await cdp.detach();
    await page.waitForTimeout(300);
    return page.evaluate(() => (window as any).__enterPrevented.slice());
}

async function centerOf(page: Page, selector: string, ratioY = 0.5): Promise<{ x: number; y: number }> {
    const box = await page.locator(selector).first().boundingBox();
    if (!box) { throw new Error('no box: ' + selector); }
    return { x: box.x + box.width / 2, y: box.y + box.height * ratioY };
}

function n(id: string, text: string, extra: any = {}) {
    return Object.assign({
        id, parentId: null, children: [], text, collapsed: false, subtext: '',
        images: [], isPage: false, pageId: null, checked: null, filePath: null, tags: [],
    }, extra);
}

async function bootOutliner(page: Page, mindmap = false): Promise<void> {
    await page.goto('/standalone-outliner.html');
    await page.waitForFunction(() => (window as any).__testApi?.ready, undefined, { timeout: 8000 });
    const tree = mindmap
        ? { version: 1, viewMode: 'mindmap', rootIds: ['r'], nodes: { r: n('r', 'Root', { children: ['a'] }), a: n('a', 'AAA', { parentId: 'r' }) } }
        : { version: 1, rootIds: ['a', 'b'], nodes: { a: n('a', 'alpha'), b: n('b', 'bravo') } };
    await page.evaluate((t) => { (window as any).__testApi.initOutliner(t); }, tree);
    if (mindmap) {
        await page.evaluate(() => (window as any).Outliner.setViewMode('mindmap'));
        await page.waitForSelector('.mindmap-node[data-node-id="a"] .mindmap-node-box', { timeout: 5000 });
    } else {
        await page.waitForSelector('.outliner-node', { timeout: 5000 });
    }
    await page.evaluate(() => { (window as any).__testApi.messages.length = 0; });
}

const NOTES_FILES = [
    { filePath: '/test/note.md', title: 'Doc', id: 'mdDoc' },
    { filePath: '/test/plan.out', title: 'Plan', id: 'outPlan' },
];
const NOTES_STRUCTURE = {
    version: 1,
    rootIds: ['mdDoc', 'outPlan'],
    items: {
        mdDoc: { type: 'file', id: 'mdDoc', title: 'Doc', ext: 'md' },
        outPlan: { type: 'file', id: 'outPlan', title: 'Plan', ext: 'out' },
    },
};

async function bootNotes(page: Page): Promise<void> {
    await page.goto('/standalone-notes.html');
    await page.waitForFunction(() => (window as any).__testApi?.ready);
    await page.evaluate(({ fileList, structure }) => {
        (window as any).__testApi.initNotesPanel(fileList, '/test/plan.out', structure);
    }, { fileList: NOTES_FILES, structure: NOTES_STRUCTURE });
    await page.waitForTimeout(150);
    await page.evaluate(() => {
        const w = window as any;
        // 本番の notes-host-bridge.js にある 1 本（harness の bridge には無い）を記録用に足す
        w.notesHostBridge.notesRegisterExternalUris = (uris: string[], parentId: string | null, index: number) => {
            w.__testApi.notesMessages.push({ type: 'notesRegisterExternalUris', uris, parentId, index });
        };
        w.__testApi.notesMessages.length = 0;
    });
}

test.describe('Explorer + Shift: dragenter then drop, with no dragover between', () => {
    test('note tree: the drop on an item reaches the host (notesRegisterExternalUris)', async ({ page }) => {
        await bootNotes(page);
        const at = await centerOf(page, '[data-item-id="mdDoc"]', 0.8);
        const entered = await enterThenDrop(page, at.x, at.y, 'memo.md');
        const msgs = await page.evaluate(() => JSON.parse(JSON.stringify((window as any).__testApi.notesMessages)));
        expect(entered, 'the dragenter on the tree item is accepted').toEqual([true]);
        expect(msgs.filter((m: any) => m.type === 'notesRegisterExternalUris').map((m: any) => m.uris)).toEqual([[U('memo.md')]]);
    });

    test('note tree: the title of the panel still does not accept the drag', async ({ page }) => {
        await bootNotes(page);
        const at = await centerOf(page, '#notesTitleLabel');
        const entered = await enterThenDrop(page, at.x, at.y, 'memo.md');
        const msgs = await page.evaluate(() => JSON.parse(JSON.stringify((window as any).__testApi.notesMessages)));
        expect(entered).toEqual([false]);
        expect(msgs).toEqual([]);
    });

    test('outliner: the drop on a node reaches the host (dropVscodeUrisImport)', async ({ page }) => {
        await bootOutliner(page);
        const at = await centerOf(page, '.outliner-node[data-id="b"]');
        const entered = await enterThenDrop(page, at.x, at.y, 'page.html');
        const msgs = await page.evaluate(() => JSON.parse(JSON.stringify((window as any).__testApi.messages)));
        expect(entered, 'the dragenter on the node is accepted').toEqual([true]);
        expect(msgs.filter((m: any) => m.type === 'dropVscodeUrisImport').map((m: any) => m.uris)).toEqual([[U('page.html')]]);
    });

    test('mindmap: the drop on a node reaches the host (dropVscodeUrisImport)', async ({ page }) => {
        await bootOutliner(page, true);
        const at = await centerOf(page, '.mindmap-node[data-node-id="a"] .mindmap-node-box');
        const entered = await enterThenDrop(page, at.x, at.y, 'page.html');
        const msgs = await page.evaluate(() => JSON.parse(JSON.stringify((window as any).__testApi.messages)));
        expect(entered, 'the dragenter on the node is accepted').toEqual([true]);
        expect(msgs.filter((m: any) => m.type === 'dropVscodeUrisImport').map((m: any) => m.uris)).toEqual([[U('page.html')]]);
    });

    test('md editor: the drop reaches the host (readAndInsertFile)', async ({ page }) => {
        await page.goto('/standalone-editor.html');
        await page.waitForFunction(() => (window as any).__testApi?.ready);
        await page.locator('#editor').click();
        await page.evaluate(() => { (window as any).__testApi.messages.length = 0; });
        const at = await centerOf(page, '#editor', 0.3);
        const entered = await enterThenDrop(page, at.x, at.y, 'page.html');
        const msgs = await page.evaluate(() => JSON.parse(JSON.stringify((window as any).__testApi.messages)));
        expect(entered, 'the dragenter on the editor is accepted').toEqual([true]);
        expect(msgs.filter((m: any) => m.type === 'readAndInsertFile').map((m: any) => m.filePath)).toEqual([P('page.html')]);
    });
});
