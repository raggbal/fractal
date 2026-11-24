/**
 * spec 20261119-1746-html-asset-import — AC-14: Electron 版の Finder D&D は場所付きの経路で host へ（D4 / paths.md A1 A2 T1 T4 M1 M4）
 *
 * panel の preload（electron/src/renderer/panel-preload.ts）が window.fractalElectron.getPathForFile（webUtils）を出す。
 * ここではそれを stub し、合成の Finder drop（File を積んだ DataTransfer）で各面がエクスプローラーの D&D と同じ message を送るかを見る:
 *   outliner / mindmap → dropVscodeUrisImport（file:// URI・同じ targetNodeId / position。フォルダ・50MB 超も）
 *   note ツリー       → notesRegisterExternalUris（同じ parentId / index。フォルダも）
 *   md エディタ        → readAndInsert*（種類ごと・drop 順）/ フォルダは resolveDroppedPaths（名前に . があっても）
 * stub が無い（VS Code 版）・1 件でも場所が取れない（中身だけの File）ときは今までどおり中身の message
 * （dropFilesImport / dropFolderEntriesImport / streaming・notesRegisterExternalMd・save*）。
 * URI は host の正典 droppedUriToFsPath（= url.fileURLToPath）で元のパスに戻ることも pin し、最後に outliner の message を
 * host の processDropVscodeUrisImport に通して、取り込んだ HTML のローカルの URL が全部解決できる（参照先がそろって入る）ことを見る。
 *
 * 🔴 counterfactual（実装時に 1 回ずつ確認）: outliner.js handleFilesDrop の分岐を外す → outliner / フォルダと 50MB 超 /
 * mindmap / host 連携の 4 本が RED（中身の message が飛ぶ）。notes-file-panel.js の分岐を外す → ツリーの 2 本が RED。
 * editor.js の分岐を外す → md の 2 本が RED（save* が飛ぶ）。finderDropPaths で場所の無い項目を飛ばす（null にしない）→
 * 「1 件でも場所が無ければ中身」の 1 本が RED。fsPathToFileUri を encodeURI にする（# ? を符号化しない）→ URI を作る 7 本が RED。
 */
import { test, expect, Page } from '@playwright/test';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as url from 'url';

// host 側（src から直接。out/ は compile しないと古い）。読み込みの失敗をその test だけに閉じるため使う所で require する
// eslint-disable-next-line @typescript-eslint/no-var-requires
const dropImport = () => require('../../src/shared/drop-import');
// eslint-disable-next-line @typescript-eslint/no-var-requires
const htmlRefs = () => require('../../src/shared/html-asset-refs.js');

/** page に置く道具: Finder から落とした形の DataTransfer・drop の発火・preload の stub */
const PAGE_HELPERS = `
(function () {
    function fileOf(s) {
        var f = new File([s.text || 'x'], s.name, { type: s.type || '' });
        if (s.size) { Object.defineProperty(f, 'size', { value: s.size }); }
        return f;
    }
    function entryOf(s) {
        if (!s.children) { return { isDirectory: false, isFile: true, name: s.name, file: function (ok) { ok(fileOf(s)); } }; }
        var done = false;
        return { isDirectory: true, isFile: false, name: s.name, createReader: function () {
            return { readEntries: function (ok) { if (done) { ok([]); return; } done = true; ok(s.children.map(entryOf)); } };
        } };
    }
    window.__fd = {
        // 本物の DataTransfer（Finder から落としたファイルと同じく types=['Files']・files も連動）
        real: function (specs) {
            var dt = new DataTransfer();
            specs.forEach(function (s) { dt.items.add(fileOf(s)); });
            return dt;
        },
        // フォルダ（DirectoryEntry）・大きいファイル用の合成（本物の DataTransfer には DirectoryEntry を積めない）。
        // Chromium と同じく、フォルダの項目も getAsFile は File（中身なし）を返す
        synthetic: function (specs) {
            var files = specs.map(function (s) { return s.children ? new File([], s.name) : fileOf(s); });
            return {
                types: ['Files'], files: files, getData: function () { return ''; },
                items: specs.map(function (s, i) {
                    return { kind: 'file', type: s.type || '', getAsFile: function () { return files[i]; }, webkitGetAsEntry: function () { return entryOf(s); } };
                })
            };
        },
        drop: function (target, dt, x, y) {
            ['dragover', 'drop'].forEach(function (type) {
                var ev = new DragEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y });
                Object.defineProperty(ev, 'dataTransfer', { value: dt, configurable: true });
                target.dispatchEvent(ev);
            });
        },
        // preload の getPathForFile と同じ約束: 場所のある File はその絶対パス、無い File（中身だけ）は ''
        stub: function (map) {
            window.__gpf = [];
            window.fractalElectron = { getPathForFile: function (f) { window.__gpf.push(f && f.name); return (f && map[f.name]) || ''; } };
        }
    };
})();
`;

type Spec = { name: string; text?: string; type?: string; size?: number; children?: Spec[] };

/** 名前 → パス（元の名前に空白・#・?・%・非 ASCII を混ぜ、URI の符号化を踏む） */
const ROOT = '/tmp/fr drop #1/日本語 フォルダ';
const P = (name: string) => `${ROOT}/${name}`;

function decodeUris(uris: string[]): Array<string | null> {
    return uris.map((u) => dropImport().droppedUriToFsPath(u));
}

// ───────────────────────────── outliner / mindmap ─────────────────────────────

function n(id: string, text: string, extra: any = {}) {
    return Object.assign({
        id, parentId: null, children: [], text, collapsed: false, subtext: '',
        images: [], isPage: false, pageId: null, checked: null, filePath: null, tags: [],
    }, extra);
}
const TREE = { version: 1, rootIds: ['a', 'b', 'c'], nodes: { a: n('a', 'alpha'), b: n('b', 'bravo'), c: n('c', 'charlie') } };

const MM_TREE = { version: 1, viewMode: 'mindmap', rootIds: ['r'], nodes: { r: n('r', 'Root', { children: ['a'] }), a: n('a', 'AAA', { parentId: 'r' }) } };

async function bootOutliner(page: Page, tree: any = TREE): Promise<void> {
    await page.goto('/standalone-outliner.html');
    await page.waitForFunction(() => (window as any).__testApi?.ready, undefined, { timeout: 8000 });
    await page.evaluate(() => {
        if (!document.querySelector('.notes-layout')) { const d = document.createElement('div'); d.className = 'notes-layout'; document.body.appendChild(d); }
    });
    await page.evaluate((t) => { (window as any).__testApi.initOutliner(t); }, tree);
    if (tree.viewMode === 'mindmap') {
        await page.evaluate(() => (window as any).Outliner.setViewMode('mindmap'));
        await page.waitForSelector('.mindmap-node[data-node-id="a"] .mindmap-node-box', { timeout: 5000 });
    } else {
        await page.waitForSelector('.outliner-node', { timeout: 5000 });
    }
    await page.evaluate(PAGE_HELPERS);
    await page.evaluate(() => {
        const w = window as any;
        // 50MB 超の中身の経路（streaming）は harness の host に無いので、始まりだけ記録する（Ready は返さない）
        w.outlinerHostBridge.dropStreamBegin = (m: any) => { w.__testApi.messages.push({ type: 'dropStreamBegin', name: m && m.name }); };
        w.__testApi.messages.length = 0;
    });
}

/** outliner の node の真ん中（= child）へ Finder drop。wait は中身の経路の FileReader 待ち */
async function dropOnNode(page: Page, nodeId: string, specs: Spec[], synthetic = false): Promise<any[]> {
    return page.evaluate(async ({ nodeId, specs, synthetic }) => {
        const w = window as any;
        w.__testApi.messages.length = 0;
        const el = document.querySelector('.outliner-node[data-id="' + nodeId + '"]') as HTMLElement;
        const r = el.getBoundingClientRect();
        const dt = synthetic ? w.__fd.synthetic(specs) : w.__fd.real(specs);
        w.__fd.drop(el, dt, r.left + r.width / 2, r.top + r.height / 2);
        await new Promise((res) => setTimeout(res, 400));
        return JSON.parse(JSON.stringify(w.__testApi.messages.filter((m: any) => m.type !== 'syncData')));
    }, { nodeId, specs, synthetic });
}

function types(msgs: any[]): string[] {
    return msgs.map((m) => m.type);
}

test.describe('AC-14 outliner / mindmap', () => {
    test('AC-14 outliner: Finder drop with paths sends dropVscodeUrisImport (file:// URIs, same node / position as the bytes route)', async ({ page }) => {
        await bootOutliner(page);
        const files: Spec[] = [
            { name: 'page 1.html', text: '<img src="img/a.png">', type: 'text/html' },
            { name: 'pic.png', text: 'PNG', type: 'image/png' },
            { name: 'a%41?#.md', text: '# A' },
        ];
        // 場所なし（VS Code 版）: 今までどおり中身
        const bytes = await dropOnNode(page, 'b', files);
        const viaBytes = bytes.filter((m) => m.type === 'dropFilesImport');
        expect(viaBytes.length, types(bytes).join(',')).toBe(1);
        expect(viaBytes[0].imports.map((x: any) => x.name)).toEqual(files.map((f) => f.name));
        expect(types(bytes)).not.toContain('dropVscodeUrisImport');

        // 場所あり（Electron 版）: エクスプローラーと同じ message。中身は読まない
        await page.evaluate((map) => (window as any).__fd.stub(map), Object.fromEntries(files.map((f) => [f.name, P(f.name)])));
        const msgs = await dropOnNode(page, 'b', files);
        const viaPath = msgs.filter((m) => m.type === 'dropVscodeUrisImport');
        expect(viaPath.length, types(msgs).join(',')).toBe(1);
        expect(types(msgs)).not.toContain('dropFilesImport');
        expect(viaPath[0].uris.every((u: string) => u.startsWith('file:///'))).toBe(true);
        // host の正典で元のパスに戻る（drop 順のまま）
        expect(decodeUris(viaPath[0].uris)).toEqual(files.map((f) => P(f.name)));
        // 入る場所は中身の経路と同じ
        expect([viaPath[0].targetNodeId, viaPath[0].position]).toEqual([viaBytes[0].targetNodeId, viaBytes[0].position]);
        expect([viaPath[0].targetNodeId, viaPath[0].position]).toEqual(['b', 'child']);
        expect(await page.evaluate(() => (window as any).__gpf)).toEqual(files.map((f) => f.name));
    });

    test('AC-14 outliner: one item without a path (a File with no file behind it) keeps the whole drop on the bytes route', async ({ page }) => {
        await bootOutliner(page);
        // clip.png はブラウザから落とした画像のような中身だけの File（getPathForFile = ''）
        await page.evaluate((map) => (window as any).__fd.stub(map), { 'page.html': P('page.html') });
        const msgs = await dropOnNode(page, 'b', [{ name: 'page.html', text: '<p>x</p>' }, { name: 'clip.png', text: 'PNG', type: 'image/png' }]);
        expect(types(msgs)).not.toContain('dropVscodeUrisImport');
        const viaBytes = msgs.filter((m) => m.type === 'dropFilesImport');
        expect(viaBytes.length, types(msgs).join(',')).toBe(1);
        expect(viaBytes[0].imports.map((x: any) => x.name)).toEqual(['page.html', 'clip.png']);
    });

    test('AC-14 outliner: a folder and a >50MB file with paths go the path route too (no folder payload, no streaming)', async ({ page }) => {
        await bootOutliner(page);
        const specs: Spec[] = [
            { name: 'proj', children: [{ name: 'index.html', text: '<img src="p.png">' }, { name: 'p.png', text: 'PNG' }] },
            { name: 'huge.bin', text: 'x', size: 60 * 1024 * 1024 },
        ];
        // 場所なし: フォルダは中身を読んで dropFolderEntriesImport、50MB 超は streaming（今まで）
        const bytes = await dropOnNode(page, 'b', specs, true);
        expect(types(bytes)).toContain('dropFolderEntriesImport');
        expect(types(bytes)).toContain('dropStreamBegin');
        expect(types(bytes)).not.toContain('dropVscodeUrisImport');

        await page.evaluate((map) => (window as any).__fd.stub(map), { proj: P('proj'), 'huge.bin': P('huge.bin') });
        const msgs = await dropOnNode(page, 'b', specs, true);
        expect(types(msgs), types(msgs).join(',')).toEqual(['dropVscodeUrisImport']);
        // フォルダもパスのまま（host の partitionDroppedUris が Import folder の経路へ回す）
        expect(decodeUris(msgs[0].uris)).toEqual([P('proj'), P('huge.bin')]);
        expect([msgs[0].targetNodeId, msgs[0].position]).toEqual(['b', 'child']);
    });

    test('AC-14 mindmap: Finder drop on a mindmap node takes the same path route (outliner handleFilesDrop via ctx)', async ({ page }) => {
        await bootOutliner(page, MM_TREE);
        await page.waitForTimeout(150);
        const box = await page.locator('.mindmap-node[data-node-id="a"] .mindmap-node-box').boundingBox();
        if (!box) { throw new Error('mindmap node box not found'); }
        const dropAt = (withStub: boolean) => page.evaluate(async ({ cx, cy, withStub, p }) => {
            const w = window as any;
            if (withStub) { w.__fd.stub({ 'deck.html': p }); } else { delete w.fractalElectron; }
            w.__testApi.messages.length = 0;
            const target = document.elementFromPoint(cx, cy) as HTMLElement;
            w.__fd.drop(target, w.__fd.real([{ name: 'deck.html', text: '<p>d</p>', type: 'text/html' }]), cx, cy);
            await new Promise((res) => setTimeout(res, 400));
            return JSON.parse(JSON.stringify(w.__testApi.messages.filter((m: any) => m.type !== 'syncData')));
        }, { cx: box.x + box.width / 2, cy: box.y + box.height / 2, withStub, p: P('deck.html') });

        const bytes = await dropAt(false);
        expect(types(bytes)).toContain('dropFilesImport');
        expect(types(bytes)).not.toContain('dropVscodeUrisImport');
        const msgs = await dropAt(true);
        const viaPath = msgs.filter((m: any) => m.type === 'dropVscodeUrisImport');
        expect(viaPath.length, types(msgs).join(',')).toBe(1);
        expect(types(msgs)).not.toContain('dropFilesImport');
        expect(decodeUris(viaPath[0].uris)).toEqual([P('deck.html')]);
        expect([viaPath[0].targetNodeId, viaPath[0].position]).toEqual(['a', 'child']);
    });
});

// ───────────────────────────── note ツリー ─────────────────────────────

const NOTES_FILES = [
    { filePath: '/test/note.md', title: 'Doc', id: 'mdDoc' },
    { filePath: '/test/plan.out', title: 'Plan', id: 'outPlan' },
    { filePath: '/test/child.md', title: 'Child', id: 'mdChild' },
];
const NOTES_STRUCTURE = {
    version: 1,
    rootIds: ['mdDoc', 'outPlan', 'fold1'],
    items: {
        mdDoc: { type: 'file', id: 'mdDoc', title: 'Doc', ext: 'md' },
        outPlan: { type: 'file', id: 'outPlan', title: 'Plan', ext: 'out' },
        fold1: { type: 'folder', id: 'fold1', title: 'Folder One', childIds: ['mdChild'] },
        mdChild: { type: 'file', id: 'mdChild', title: 'Child', ext: 'md' },
    },
};

async function bootNotes(page: Page): Promise<void> {
    await page.goto('/standalone-notes.html');
    await page.waitForFunction(() => (window as any).__testApi?.ready);
    await page.evaluate(({ fileList, structure }) => {
        (window as any).__testApi.initNotesPanel(fileList, '/test/plan.out', structure);
    }, { fileList: NOTES_FILES, structure: NOTES_STRUCTURE });
    await page.waitForTimeout(150);
    await page.evaluate(PAGE_HELPERS);
    await page.evaluate(() => {
        const w = window as any;
        // 本番の notes-host-bridge.js にある 2 本（harness の bridge には無い）を記録用に足す。
        // file panel は init で受けたこの同じ object を drop のたびに見る
        w.notesHostBridge.notesRegisterExternalUris = (uris: string[], parentId: string | null, index: number) => {
            w.__testApi.notesMessages.push({ type: 'notesRegisterExternalUris', uris, parentId, index });
        };
        w.notesHostBridge.notesRegisterExternalFolder = (payload: any, parentId: string | null, index: number) => {
            w.__testApi.notesMessages.push({ type: 'notesRegisterExternalFolder', name: payload && payload.name, parentId, index });
        };
        w.__testApi.notesMessages.length = 0;
    });
}

async function dropOnTree(page: Page, selector: string, ratio: number, specs: Spec[], synthetic = false): Promise<any[]> {
    return page.evaluate(async ({ selector, ratio, specs, synthetic }) => {
        const w = window as any;
        w.__testApi.notesMessages.length = 0;
        const el = document.querySelector(selector) as HTMLElement;
        const r = el.getBoundingClientRect();
        const dt = synthetic ? w.__fd.synthetic(specs) : w.__fd.real(specs);
        w.__fd.drop(el, dt, r.left + r.width / 2, r.top + r.height * ratio);
        await new Promise((res) => setTimeout(res, 400));
        return JSON.parse(JSON.stringify(w.__testApi.notesMessages));
    }, { selector, ratio, specs, synthetic });
}

test.describe('AC-14 note tree', () => {
    test('AC-14 note tree: Finder drop with paths sends notesRegisterExternalUris with the same parentId / index as the bytes route', async ({ page }) => {
        await bootNotes(page);
        const files: Spec[] = [{ name: 'report.html', text: '<img src="r.png">', type: 'text/html' }, { name: 'memo.md', text: '# Memo\n' }];
        // item の下半分（= その item の後）/ ツリーの余白（= root の末尾）
        for (const [selector, ratio, where] of [['[data-item-id="mdDoc"]', 0.8, [null, 1]], ['#notesFileList', 0.98, [null, 3]]] as const) {
            await page.evaluate(() => { delete (window as any).fractalElectron; });
            const bytes = await dropOnTree(page, selector, ratio, files);
            const viaBytes = bytes.filter((m) => m.type === 'notesRegisterExternalMd');
            expect(viaBytes.length, `${selector}: ${types(bytes).join(',')}`).toBe(1);
            expect(types(bytes)).not.toContain('notesRegisterExternalUris');

            await page.evaluate((map) => (window as any).__fd.stub(map), { 'report.html': P('report.html'), 'memo.md': P('memo.md') });
            const msgs = await dropOnTree(page, selector, ratio, files);
            const viaPath = msgs.filter((m) => m.type === 'notesRegisterExternalUris');
            expect(viaPath.length, `${selector}: ${types(msgs).join(',')}`).toBe(1);
            expect(types(msgs)).not.toContain('notesRegisterExternalMd');
            expect(decodeUris(viaPath[0].uris)).toEqual([P('report.html'), P('memo.md')]);
            expect([viaPath[0].parentId, viaPath[0].index]).toEqual([viaBytes[0].parentId, viaBytes[0].index]);
            expect([viaPath[0].parentId, viaPath[0].index]).toEqual(where);
        }
    });

    test('AC-14 note tree: a folder with a path goes as a URI in drop order (no folder payload read in the webview)', async ({ page }) => {
        await bootNotes(page);
        const specs: Spec[] = [
            { name: 'site.v2', children: [{ name: 'index.html', text: '<img src="i.png">' }, { name: 'i.png', text: 'PNG' }] },
            { name: 'solo.pdf', text: '%PDF', type: 'application/pdf' },
        ];
        // 場所なし: フォルダは中身を読んで notesRegisterExternalFolder、ファイルは notesRegisterExternalMd（今まで）
        const bytes = await dropOnTree(page, '#notesFileList', 0.98, specs, true);
        expect(types(bytes)).toContain('notesRegisterExternalFolder');
        expect(types(bytes)).toContain('notesRegisterExternalMd');

        await page.evaluate((map) => (window as any).__fd.stub(map), { 'site.v2': P('site.v2'), 'solo.pdf': P('solo.pdf') });
        const msgs = await dropOnTree(page, '#notesFileList', 0.98, specs, true);
        expect(types(msgs), types(msgs).join(',')).toEqual(['notesRegisterExternalUris']);
        expect(decodeUris(msgs[0].uris)).toEqual([P('site.v2'), P('solo.pdf')]);
        expect([msgs[0].parentId, msgs[0].index]).toEqual([null, 3]);
    });
});

// ───────────────────────────── md エディタ ─────────────────────────────

const SAVE = new Set(['saveFileAndInsert', 'saveImageAndInsert', 'saveMdAsSubpage', 'saveDrawioAndInsert']);
const READ = new Set(['readAndInsertFile', 'readAndInsertImage', 'readAndInsertMdAsSubpage', 'readAndInsertDrawio']);

async function bootEditor(page: Page): Promise<void> {
    await page.goto('/standalone-editor.html');
    await page.waitForFunction(() => (window as any).__testApi?.ready);
    await page.locator('#editor').click();
    await page.evaluate(PAGE_HELPERS);
}

async function dropOnEditor(page: Page, specs: Spec[], synthetic = false): Promise<any[]> {
    return page.evaluate(async ({ specs, synthetic }) => {
        const w = window as any;
        w.__testApi.messages.length = 0;
        const editor = document.getElementById('editor') as HTMLElement;
        const r = editor.getBoundingClientRect();
        const dt = synthetic ? w.__fd.synthetic(specs) : w.__fd.real(specs);
        w.__fd.drop(editor, dt, r.left + 10, r.top + 10);
        await new Promise((res) => setTimeout(res, 600));
        // host に読む・保存するを頼む message だけ（edit などの同期は見ない）
        return JSON.parse(JSON.stringify(w.__testApi.messages.filter((m: any) => /^(save|readAndInsert|resolveDroppedPaths)/.test(m.type))));
    }, { specs, synthetic });
}

test.describe('AC-14 md editor', () => {
    test('AC-14 md editor: Finder drop with paths reads from the paths (readAndInsert* by kind, in drop order), not the bytes', async ({ page }) => {
        await bootEditor(page);
        const files: Spec[] = [
            { name: 'page.html', text: '<img src="img/a.png">', type: 'text/html' },
            { name: 'pic.png', text: 'PNG', type: 'image/png' },
            { name: 'memo.md', text: '# Memo' },
            { name: 'flow.drawio.svg', text: '<svg/>', type: 'image/svg+xml' },
            { name: 'Makefile', text: 'all:' },
        ];
        // 場所なし: 今までどおり中身（save*）
        const bytes = await dropOnEditor(page, files);
        expect(bytes.filter((m) => SAVE.has(m.type)).map((m) => m.fileName || m.name)).toEqual(files.map((f) => f.name));
        expect(bytes.filter((m) => READ.has(m.type))).toEqual([]);

        await page.evaluate((map) => (window as any).__fd.stub(map), Object.fromEntries(files.map((f) => [f.name, P(f.name)])));
        const msgs = await dropOnEditor(page, files);
        expect(msgs.filter((m) => SAVE.has(m.type)), types(msgs).join(',')).toEqual([]);
        // 拡張子の無い Makefile もファイルと分かっているので展開を頼まずに読む（uri-list の推測とは違う）
        expect(msgs.map((m) => [m.type, m.filePath])).toEqual([
            ['readAndInsertFile', P('page.html')],
            ['readAndInsertImage', P('pic.png')],
            ['readAndInsertMdAsSubpage', P('memo.md')],
            ['readAndInsertDrawio', P('flow.drawio.svg')],
            ['readAndInsertFile', P('Makefile')],
        ]);
    });

    test('AC-14 md editor: a folder (even with a dot in its name) goes to resolveDroppedPaths and the returned files are read in order', async ({ page }) => {
        await bootEditor(page);
        const specs: Spec[] = [
            { name: 'solo.pdf', text: '%PDF', type: 'application/pdf' },
            { name: 'site.v2', children: [{ name: 'index.html', text: '<img src="i.png">' }, { name: 'i.png', text: 'PNG' }] },
        ];
        // 場所なし: フォルダは webview が中身を読んで save*（今まで）
        const bytes = await dropOnEditor(page, specs, true);
        expect(bytes.filter((m) => SAVE.has(m.type)).map((m) => m.fileName || m.name)).toEqual(['solo.pdf', 'index.html', 'i.png']);

        await page.evaluate((map) => (window as any).__fd.stub(map), { 'solo.pdf': P('solo.pdf'), 'site.v2': P('site.v2') });
        const first = await dropOnEditor(page, specs, true);
        expect(first.filter((m) => SAVE.has(m.type)), types(first).join(',')).toEqual([]);
        const req = first.filter((m) => m.type === 'resolveDroppedPaths');
        expect(req.length, types(first).join(',')).toBe(1);
        expect(req[0].paths).toEqual([P('site.v2')]);
        expect(first.filter((m) => READ.has(m.type)).map((m) => [m.type, m.filePath])).toEqual([['readAndInsertFile', P('solo.pdf')]]);
        // host の展開結果（resolveDroppedPaths の返事）→ 1 件ずつ読む
        const after = await page.evaluate(({ requestId, files }) => {
            const w = window as any;
            w.__testApi.messages.length = 0;
            w.__hostMessageHandler({ type: 'droppedPathsResolved', requestId, files });
            return JSON.parse(JSON.stringify(w.__testApi.messages));
        }, { requestId: req[0].requestId, files: [P('site.v2/index.html'), P('site.v2/i.png')] });
        expect(after.filter((m: any) => READ.has(m.type)).map((m: any) => [m.type, m.filePath])).toEqual([
            ['readAndInsertFile', P('site.v2/index.html')],
            ['readAndInsertImage', P('site.v2/i.png')],
        ]);
    });
});

// ───────────────────────────── URI の形 ─────────────────────────────

test('AC-14 file:// URIs built in the webview decode back to the exact paths with the host decoder (droppedUriToFsPath / fileURLToPath)', async ({ page }) => {
    await bootEditor(page);
    const posix = [
        '/Users/me/My Docs/a#1?.html',
        '/tmp/100%41 & co/(x) [y] {z} \'q\' "dq".png',
        '/tmp/日本語/ﾃｽﾄ 写真.jpg',
        '/tmp/nfd/' + 'が'.normalize('NFD') + '.md',
        '/tmp/emoji/🎉 party.pdf',
        '/tmp/back\\slash/semi;colon=eq+plus,comma.html',
    ];
    const win = ['C:\\Users\\me\\a b#.html', '\\\\server\\share\\dir x\\y%z.png'];
    const uris: Record<string, string> = await page.evaluate((all) => {
        const w = window as any;
        const map: Record<string, string> = {};
        all.forEach((p, i) => { map['f' + i] = p; });
        w.__fd.stub(map);
        const out = w.__fractalFinderDrop.uris(w.__fd.real(all.map((_p, i) => ({ name: 'f' + i }))));
        const res: Record<string, string> = {};
        all.forEach((p, i) => { res[p] = out[i]; });
        return res;
    }, [...posix, ...win]);
    for (const p of posix) {
        const u = uris[p];
        expect(u.startsWith('file:///'), u).toBe(true);
        expect(/^[\x21-\x7e]+$/.test(u), `ASCII のみ: ${u}`).toBe(true);
        expect(dropImport().droppedUriToFsPath(u), u).toBe(p);
    }
    // Windows のパスは host（Windows）の fileURLToPath と同じ規則で戻る
    expect(uris[win[0]]).toBe('file:///C:/Users/me/a%20b%23.html');
    expect(url.fileURLToPath(uris[win[0]], { windows: true })).toBe(win[0]);
    expect(uris[win[1]]).toBe('file://server/share/dir%20x/y%25z.png');
    expect(url.fileURLToPath(uris[win[1]], { windows: true })).toBe(win[1]);
});

// ───────────────────────────── host まで通す ─────────────────────────────

function tmp(prefix: string): string {
    return fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
}
function put(p: string, content: string): void {
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, content);
}
/** HTML / CSS の中のローカルの URL のうち、その文書の場所から解決できないもの */
function unresolvedRefs(docAbs: string): string[] {
    const r = htmlRefs();
    const text = fs.readFileSync(docAbs, 'latin1');   // 書き換えた URL は ASCII（D12）
    const refs = /\.css$/i.test(docAbs) ? r.scanCssRefs(text) : r.scanHtmlRefs(text).refs;
    const bad: string[] = [];
    for (const ref of refs) {
        if (!r.isLocalRef(ref.url)) { continue; }
        const rel = decodeURIComponent(r.splitRefSuffix(ref.url).path);
        if (!fs.existsSync(path.resolve(path.dirname(docAbs), rel))) { bad.push(ref.url); }
    }
    return bad;
}

test('AC-14 outliner → host: the URIs of a Finder drop let the host carry the HTML\'s images and files (the copied HTML\'s local URLs resolve)', async ({ page }) => {
    // Finder の元のフォルダ（名前に空白・# ・非 ASCII）
    const src = tmp('fr finder #日本-');
    put(path.join(src, 'img', '写真 1.png'), 'PNG-1');
    put(path.join(src, 'img', 'a2.png'), 'PNG-2');
    put(path.join(src, 'img', 'bg.png'), 'PNG-BG');
    put(path.join(src, 'doc.pdf'), '%PDF');
    put(path.join(src, 'js', 'app.js'), 'console.log(1)');
    put(path.join(src, 'css', 's.css'), 'body{background:url(../img/bg.png)}\n');
    const html = [
        '<!DOCTYPE html><html><head><meta charset="utf-8"><link rel="stylesheet" href="css/s.css"><script src="js/app.js"></script></head>',
        '<body><img src="img/写真 1.png" srcset="img/a2.png 2x"><a href="doc.pdf#page=2">pdf</a><a href="https://example.com/">ext</a></body></html>',
    ].join('\n');
    put(path.join(src, 'page.html'), html);
    const note = tmp('fr-note-');
    const ctx = { fileDir: path.join(note, 'files'), pageDir: path.join(note, 'pages'), imageDir: path.join(note, 'images'), outDir: note };

    await bootOutliner(page);
    await page.evaluate((map) => (window as any).__fd.stub(map), { 'page.html': path.join(src, 'page.html') });
    const msgs = await dropOnNode(page, 'b', [{ name: 'page.html', text: html, type: 'text/html' }]);
    const viaPath = msgs.filter((m) => m.type === 'dropVscodeUrisImport');
    expect(viaPath.length, types(msgs).join(',')).toBe(1);

    // host が dropVscodeUrisImport で回す正典（partitionDroppedUris → processDropVscodeUrisImport）
    const di = dropImport();
    const { dirs, others } = di.partitionDroppedUris(viaPath[0].uris);
    expect(dirs).toEqual([]);
    const results = await di.processDropVscodeUrisImport(others, ctx);
    expect(results.length).toBe(1);
    expect(results[0], JSON.stringify(results[0])).toMatchObject({ ok: true, kind: 'file' });
    const copied = path.join(note, results[0].filePath);
    expect(copied).toBe(path.join(note, 'files', 'page.html'));
    // D1: 画像は images/、ほかは files/
    for (const f of ['写真 1.png', 'a2.png', 'bg.png']) { expect(fs.existsSync(path.join(note, 'images', f)), f).toBe(true); }
    for (const f of ['doc.pdf', 'app.js', 's.css']) { expect(fs.existsSync(path.join(note, 'files', f)), f).toBe(true); }
    // 取り込んだ HTML（とリンク先の CSS）のローカルの URL が全部解決できる
    const htmlRefsFound = htmlRefs().scanHtmlRefs(fs.readFileSync(copied, 'latin1')).refs.filter((x: any) => htmlRefs().isLocalRef(x.url));
    expect(htmlRefsFound.length).toBe(5);
    expect(unresolvedRefs(copied)).toEqual([]);
    expect(unresolvedRefs(path.join(note, 'files', 's.css'))).toEqual([]);
    // 元は残る（コピー）
    expect(fs.existsSync(path.join(src, 'img', '写真 1.png'))).toBe(true);
});
