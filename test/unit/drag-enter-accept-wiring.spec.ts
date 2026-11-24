/**
 * 外から来た D&D を dragenter でも受け付ける共有ヘルパ（src/shared/drag-enter-accept.js）の単体検証と、
 * 6 点登録（本番 inline 3 + ハーネス build 3）の番人。面ごとの drop は test/specs/drag-enter-accept.spec.ts が見る。
 *
 * 🔴 counterfactual（実装時に確認）: document で送った dragover を止める処理を外す → 「window で全部の dragover を
 * 受け付けても、受け口でない所の dragenter は受け付けない」が RED。6 点登録のどれか 1 点を外す → 登録の 2 本のどちらかが RED。
 */
import { test, expect, Page } from '@playwright/test';
import * as fs from 'fs';
import * as path from 'path';

const ROOT = path.resolve(__dirname, '..', '..');
const MODULE_PATH = path.join(ROOT, 'src', 'shared', 'drag-enter-accept.js');

/** 受け口（#accept: dragover で受け付け dropEffect=copy）と受け口でない所（#plain）だけの素の DOM にヘルパを載せる */
async function loadHarness(page: Page): Promise<void> {
    await page.setContent(`<!DOCTYPE html><html><body>
      <div id="accept" style="width:200px;height:50px"><span id="inner">in</span></div>
      <div id="plain" style="width:200px;height:50px">plain</div>
    </body></html>`);
    await page.addScriptTag({ content: fs.readFileSync(MODULE_PATH, 'utf8') });
    await page.evaluate(() => {
        const w = window as any;
        w.__overs = [];
        document.getElementById('accept')!.addEventListener('dragover', (e) => {
            w.__overs.push({ x: e.clientX, y: e.clientY, shift: e.shiftKey, target: (e.target as HTMLElement).id });
            e.preventDefault();
            e.dataTransfer!.dropEffect = 'copy';
        });
    });
}

/**
 * dragenter を送り、ページの処理が全部終わったあとに受け付けられたかを返す。script で作る DataTransfer は D&D 用でないので
 * dropEffect は書けない（本物の drag での dropEffect と drop の届き方は test/specs/drag-enter-accept.spec.ts が CDP で見る）
 */
async function enter(page: Page, id: string, types: Record<string, string>): Promise<{ prevented: boolean }> {
    return page.evaluate(({ id, types }) => {
        const dt = new DataTransfer();
        for (const [k, v] of Object.entries(types)) { dt.setData(k, v); }
        const ev = new DragEvent('dragenter', { bubbles: true, cancelable: true, clientX: 11, clientY: 22, shiftKey: true, dataTransfer: dt });
        document.getElementById(id)!.dispatchEvent(ev);
        return { prevented: ev.defaultPrevented };
    }, { id, types });
}

const EXPLORER = { 'application/vnd.code.uri-list': 'file:///tmp/a.md', 'text/plain': '/tmp/a.md' };

test.describe('drag-enter-accept — dragenter を dragover と同じに受け付ける', () => {
    test('Explorer のドラッグ: 受け口の dragover の処理が走り、dragenter も受け付ける（同じ位置・同じ中身）', async ({ page }) => {
        await loadHarness(page);
        const r = await enter(page, 'inner', EXPLORER);
        expect(r).toEqual({ prevented: true });
        expect(await page.evaluate(() => (window as any).__overs)).toEqual([{ x: 11, y: 22, shift: true, target: 'inner' }]);
    });

    test('受け口でない所の dragenter は受け付けない', async ({ page }) => {
        await loadHarness(page);
        expect((await enter(page, 'plain', EXPLORER)).prevented).toBe(false);
    });

    test('window で全部の dragover を受け付けても（VS Code の webview）、受け口でない所の dragenter は受け付けない', async ({ page }) => {
        await loadHarness(page);
        // VS Code の webview の host は、中の window で dragover を全部受け付ける（pre/index.html handleInnerDragEvent）
        await page.evaluate(() => { window.addEventListener('dragover', (e) => e.preventDefault()); });
        expect((await enter(page, 'plain', EXPLORER)).prevented).toBe(false);
        expect((await enter(page, 'inner', EXPLORER)).prevented).toBe(true);
    });

    test('Finder のファイル（Files）も対象。Fractal の中のドラッグ（独自の型だけ）は触らない', async ({ page }) => {
        await loadHarness(page);
        const files = await page.evaluate(() => {
            const dt = new DataTransfer();
            dt.items.add(new File(['x'], 'a.png', { type: 'image/png' }));
            const ev = new DragEvent('dragenter', { bubbles: true, cancelable: true, dataTransfer: dt });
            document.getElementById('inner')!.dispatchEvent(ev);
            return ev.defaultPrevented;
        });
        expect(files).toBe(true);
        expect((await enter(page, 'inner', { 'application/x-fractal-tree-md': '{"id":"a"}' })).prevented).toBe(false);
        expect(await page.evaluate(() => (window as any).__overs.length)).toBe(1);
    });
});

test.describe('drag-enter-accept — 6 点登録', () => {
    test('生成済みハーネス HTML 3 本に定義マーカーが含まれる', () => {
        for (const html of ['standalone-notes.html', 'standalone-outliner.html', 'standalone-editor.html']) {
            const p = path.join(ROOT, 'test', 'html', html);
            expect(fs.existsSync(p), `${html} が無い（npm run test:build:all）`).toBe(true);
            expect(fs.readFileSync(p, 'utf8').includes('window.__dragEnterAccept'),
                `${html} に drag-enter-accept が埋め込まれていない`).toBe(true);
        }
    });

    test('本番 webview 3 面の生成 HTML に定義マーカーが含まれる', () => {
        // Module._load stub + require の spec は「require 前 purge」と「finally purge」を対で書く
        const Module = require('module');
        const SRC_PREFIX = path.join(ROOT, 'src') + path.sep;
        const origLoad = (Module as any)._load;
        const purge = () => {
            for (const k of Object.keys(require.cache)) {
                if (k.startsWith(SRC_PREFIX)) { delete require.cache[k]; }
            }
        };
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
        purge();
        (Module as any)._load = function (request: string, parent: any, isMain: boolean) {
            if (request === 'vscode') { return vscodeStub; }
            return origLoad.apply(this, [request, parent, isMain]);
        };
        try {
            const notes = require(path.join(ROOT, 'src', 'notesWebviewContent'));
            const outliner = require(path.join(ROOT, 'src', 'outlinerWebviewContent'));
            const editor = require(path.join(ROOT, 'src', 'webviewContent'));
            const webviewStub = {
                cspSource: 'vscode-webview://test',
                asWebviewUri: (u: any) => ({ toString: () => 'vscode-webview://res' + (u?.fsPath || '') }),
            } as any;
            const extUri = { fsPath: ROOT, scheme: 'file', path: ROOT, toString: () => 'file://' + ROOT } as any;
            const config = { theme: 'light', fontSize: 14, webviewMessages: {} };

            const notesHtml: string = notes.getNotesWebviewContent(webviewStub, extUri, config, {
                jsonContent: '{"rootIds":[],"nodes":{}}', fileList: [], currentFilePath: null, panelCollapsed: false,
            });
            const outlinerHtml: string = outliner.getOutlinerWebviewContent(
                webviewStub, extUri, '{"rootIds":[],"nodes":{}}', config);
            const editorHtml: string = editor.getWebviewContent(webviewStub, extUri, '# md\n', config);

            expect(notesHtml, 'notesWebviewContent に drag-enter-accept が inline されていない').toContain('window.__dragEnterAccept');
            expect(outlinerHtml, 'outlinerWebviewContent に drag-enter-accept が inline されていない').toContain('window.__dragEnterAccept');
            expect(editorHtml, 'webviewContent（standalone md editor）に drag-enter-accept が inline されていない').toContain('window.__dragEnterAccept');
        } finally {
            (Module as any)._load = origLoad;
            purge();
        }
    });
});
