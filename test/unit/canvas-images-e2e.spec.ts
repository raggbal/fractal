/**
 * canvas-images-e2e.spec.ts — キャンバスに画像を置く（spec 20261201-1713-canvas D5 / AC-7）を、画面から host・保存先・表示まで通す
 *
 * ユーザー報告（2026-12-03）「キャンバスに画像を追加できない」の回帰。台帳から外れた canvas の画像の保存を host が捨てていたのは
 * canvas-tree-compat.spec.ts。ここでは台帳に登録された canvas で、置き方 3 つ（ツールバーの画像ボタン = 隠れた file input・
 * 画像の貼り付け・画像ファイルの D&D）が host の保存（note / .canvas と同じ規則の images/）・item.src（canvas からの相対パス）・
 * 表示（imageBaseUri + src を webview が読める — CSP の img-src・localResourceRoots）までつながることを確かめる。
 *
 * - Notes: test/html/standalone-notes.html（本番と同じ notes-file-panel / notes-canvas-dispatcher / canvas.js）+ 本物の host
 *   （NotesFileManager + handleNotesMessage）。画像の URL は platform.getCanvasImageBaseUri の基点 + src を page.route で note から配る
 * - VS Code 単体（custom editor）: 本物の CanvasProvider が作る本番の webview の HTML（CSP 込み）を開き、vscode だけ stub する
 * - Notes の本番の HTML（getNotesWebviewContent）: CSP の img-src に webview.cspSource、最初に開く canvas に imageBaseUri を渡す
 */
import { test, expect, Page } from '@playwright/test';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { pathToFileURL } from 'url';

// eslint-disable-next-line @typescript-eslint/no-var-requires
const CM = require('../../src/shared/canvas-model.js');
// eslint-disable-next-line @typescript-eslint/no-var-requires
const InAppLink = require('../../src/shared/inapp-link-utils.js');

const PNG_B64 = 'iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAIAAAB7QOjdAAAAD0lEQVR4nGP4z8DAwPAfAAcAAf9+CLHQAAAAAElFTkSuQmCC';   // 2x1
const PNG_BUF = Buffer.from(PNG_B64, 'base64');
const IMG_ORIGIN = 'https://canvas-img.test';

const dirs: string[] = [];
function tmp(prefix: string): string {
    const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
    dirs.push(d);
    return d;
}
test.afterAll(() => { for (const d of dirs) { try { fs.rmSync(d, { recursive: true, force: true }); } catch { /* noop */ } } });

const readCanvas = (p: string): any => JSON.parse(fs.readFileSync(p, 'utf8'));
const imageItems = (p: string): any[] => readCanvas(p).items.filter((it: any) => it.type === 'image');
/** webview の URL（基点 + 相対パス）の基点。パスの区切りは残して各段を encode（asWebviewUri と同じ形） */
const baseUrlOf = (dir: string) => IMG_ORIGIN + dir.split('/').map(encodeURIComponent).join('/');

/** page.route: IMG_ORIGIN の URL を root の中のファイルとして配る（root の外・無いものは 404） */
async function serveImagesFrom(page: Page, root: string): Promise<void> {
    await page.route(IMG_ORIGIN + '/**', async (route) => {
        const p = decodeURIComponent(new URL(route.request().url()).pathname);
        const inside = !path.relative(root, p).startsWith('..') && !path.isAbsolute(path.relative(root, p));
        if (inside && fs.existsSync(p) && fs.statSync(p).isFile()) {
            await route.fulfill({ status: 200, contentType: 'image/png', body: fs.readFileSync(p) });
        } else {
            await route.fulfill({ status: 404, body: '' });
        }
    });
}

/** 画面に出ている canvas の画像（読み込めたか = naturalWidth） */
async function shownImages(page: Page, scope: string): Promise<Array<{ src: string; w: number }>> {
    return page.evaluate((sel) => Array.from(document.querySelectorAll(sel + ' img.canvas-image')).map((i) => ({
        src: (i as HTMLImageElement).getAttribute('src') || '', w: (i as HTMLImageElement).naturalWidth,
    })), scope);
}

/** 画像の貼り付け（clipboard に画像ファイル）・画像ファイルの D&D を canvas に起こす */
async function pasteImage(page: Page, rootSel: string, name: string): Promise<void> {
    await page.evaluate(({ b64, name, rootSel }) => {
        const bin = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
        const dt = new DataTransfer();
        dt.items.add(new File([bin], name, { type: 'image/png' }));
        document.querySelector(rootSel)!.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
    }, { b64: PNG_B64, name, rootSel });
}
async function dropImage(page: Page, viewportSel: string, name: string): Promise<void> {
    await page.evaluate(({ b64, name, viewportSel }) => {
        const bin = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
        const dt = new DataTransfer();
        dt.items.add(new File([bin], name, { type: 'image/png' }));
        const vp = document.querySelector(viewportSel) as HTMLElement;
        const r = vp.getBoundingClientRect();
        const at = { clientX: r.left + 120, clientY: r.top + 120 };
        vp.dispatchEvent(new DragEvent('dragenter', { bubbles: true, cancelable: true, dataTransfer: dt, ...at }));
        vp.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt, ...at }));
        vp.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt, ...at }));
    }, { b64: PNG_B64, name, viewportSel });
}

/** 画像のファイルのパスを貼る（text/plain — VS Code の「パスのコピー」・Finder の「パス名をコピー」） */
async function pastePathText(page: Page, rootSel: string, text: string): Promise<void> {
    await page.evaluate(({ text, rootSel }) => {
        const dt = new DataTransfer();
        dt.setData('text/plain', text);
        document.querySelector(rootSel)!.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
    }, { text, rootSel });
}
/** VS Code の Explorer から落とす（Shift）: text/uri-list に file:// の URL（CRLF 区切り）。dataTransfer.files は空 */
async function dropUriList(page: Page, viewportSel: string, urls: string[]): Promise<void> {
    await page.evaluate(({ urls, viewportSel }) => {
        const dt = new DataTransfer();
        dt.setData('text/uri-list', urls.join('\r\n'));
        const vp = document.querySelector(viewportSel) as HTMLElement;
        const r = vp.getBoundingClientRect();
        const at = { clientX: r.left + 200, clientY: r.top + 160 };
        for (const t of ['dragenter', 'dragover', 'drop']) {
            vp.dispatchEvent(new DragEvent(t, { bubbles: true, cancelable: true, dataTransfer: dt, ...at }));
        }
    }, { urls, viewportSel });
}
/** note の外の画像のフォルダ（Desktop・ダウンロードの代わり） */
function picsDir(names: string[]): string {
    const d = tmp('canvas-img-pics-');
    for (const n of names) { fs.writeFileSync(path.join(d, n), PNG_BUF); }
    return d;
}

// ═══════════════════════════════════════════════════════════════════════════
// Notes（ツリーの canvas）
// ═══════════════════════════════════════════════════════════════════════════

function loadNotesHost(): any {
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
            cleanup: require('../../src/shared/cleanup-core'),
        };
    } finally { Module._load = o; }
}
const NH = loadNotesHost();

/** 一時フォルダの note（.out 1 つ + canvas 1 つ）を本番と同じ Notes の webview で開き、webview ⇄ 本物の host を往復させる */
async function bootNotes(page: Page) {
    const note = tmp('canvas-img-notes-');
    const fm = new NH.NotesFileManager(note);
    fm.loadStructure();
    const outPath: string = fm.createFile('計画', null, null);
    const cv: string = fm.createCanvasFile('ボード', null, path.basename(outPath, '.out'));
    fm.openFile(outPath);
    const fromHost: any[] = [];
    const sender = { postMessage: (m: unknown) => { fromHost.push(JSON.parse(JSON.stringify(m))); } };
    const errors: string[] = [];
    const platform: any = {
        openExternalLink: () => { /* noop */ }, savePanelCollapsed: () => { /* noop */ }, saveLastOpenedFile: () => { /* noop */ },
        mdMainClosed: () => { /* noop */ }, getAllNoteFolders: () => [note],
        // 本番（notesEditorProvider）は panel.webview.asWebviewUri(canvas の dir)。ここは page.route で配る基点
        getCanvasImageBaseUri: (fp: string) => baseUrlOf(path.dirname(fp)),
        showErrorMessage: (t: string) => { errors.push(t); }, showInformationMessage: () => { /* noop */ },
    };
    await serveImagesFrom(page, note);
    await page.goto('/standalone-notes.html');
    await page.waitForFunction(() => (window as any).__testApi?.ready);
    await page.evaluate(({ fileList, cur, structure, folderName }) => {
        const api = (window as any).__testApi;
        api.initNotesPanel(fileList, cur, structure, null, folderName);
        api.initTabManager({ syncFromHost: true });
        api.tabManager.initFirstTab(cur, 'out', '計画');
    }, { fileList: fm.listFiles(), cur: outPath, structure: fm.getStructureForWebview(), folderName: path.basename(note) });
    await page.evaluate(() => { (window as any).__testApi.notesMessages.length = 0; });

    /** webview が送った message を本物の host に渡し、host の返事を webview に返す（返事が無くなるまで） */
    async function pump(): Promise<any[]> {
        const handled: any[] = [];
        for (let round = 0; round < 10; round++) {
            const msgs: any[] = await page.evaluate(() => {
                const api = (window as any).__testApi;
                const tabOpens: any[] = [];
                for (let i = api.messages.length - 1; i >= 0; i--) {
                    if (api.messages[i] && api.messages[i].type === 'notesOpenFile') { tabOpens.unshift(api.messages.splice(i, 1)[0]); }
                }
                return api.notesMessages.splice(0).concat(tabOpens);
            });
            const out0 = fromHost.splice(0);
            if (msgs.length === 0 && out0.length === 0) { break; }
            for (const m of msgs) {
                const msg = m.type === 'openFile' ? { type: 'notesOpenFile', filePath: m.filePath } : m;
                handled.push(msg);
                await NH.mh.handleNotesMessage(msg, fm, sender, platform);
            }
            for (const r of out0.concat(fromHost.splice(0))) {
                await page.evaluate((x) => {
                    const w = window as any;
                    w.__testApi.emitHostMessage(x);
                    if (x && x.type === 'notesFileListChanged' && typeof w.__notesFileListHandler === 'function') {
                        w.__notesFileListHandler(x.fileList, x.currentFile, x.structure, x.noteFolderName);
                    }
                }, r);
            }
        }
        return handled;
    }
    return { note, fm, cv, pump, errors, platform };
}

test.describe('AC-7 画像: Notes のツリーの canvas', () => {
    test('AC-7: ツールバーの画像ボタン（隠れた file input）・画像の貼り付け・画像ファイルの D&D で、host が note の images/ に保存し、canvas に画像が出て（読み込める）、.canvas に保存される', async ({ page }) => {
        const env = await bootNotes(page);
        // ツリーで canvas を開く（host の updateData kind canvas に imageBaseUri = canvas の dir の webview URL）
        await page.locator(`#notesFileList [data-item-id="${path.basename(env.cv, '.canvas')}"]`).click();
        const opened = await env.pump();
        expect(opened.some((m) => m.type === 'notesOpenFile' && m.filePath === env.cv)).toBe(true);
        await expect(page.locator('.canvas-container .canvas-root')).toBeVisible();

        // (1) ツールバーの画像ボタン → OS のファイル選択（webview の input type=file）
        const [chooser] = await Promise.all([
            page.waitForEvent('filechooser'),
            page.locator('.canvas-container [data-canvas-action="add-image"]').click(),
        ]);
        expect(chooser.isMultiple()).toBe(true);
        await chooser.setFiles({ name: 'picked.png', mimeType: 'image/png', buffer: PNG_BUF });
        await expect.poll(async () => { await env.pump(); return imageItems(env.cv).map((it) => it.src); }).toEqual(['images/picked.png']);

        // (2) 画像の貼り付け
        await pasteImage(page, '.canvas-container .canvas-root', 'pasted.png');
        await expect.poll(async () => { await env.pump(); return imageItems(env.cv).map((it) => it.src); }).toEqual(['images/picked.png', 'images/pasted.png']);

        // (3) 画像ファイルの D&D（Finder / エクスプローラーから — dataTransfer.files）
        await dropImage(page, '.canvas-container .canvas-viewport', 'dropped.png');
        await expect.poll(async () => { await env.pump(); return imageItems(env.cv).map((it) => it.src); }).toEqual(['images/picked.png', 'images/pasted.png', 'images/dropped.png']);

        // 保存先: note の images/（canvas と同じ dir からの相対パス）。中身は貼った画像そのもの
        for (const n of ['picked.png', 'pasted.png', 'dropped.png']) {
            expect(fs.readFileSync(path.join(env.note, 'images', n))).toEqual(PNG_BUF);
        }
        // 大きさは画像の縦横比（2:1）
        for (const it of imageItems(env.cv)) { expect(it.w / it.h).toBeCloseTo(2, 1); }
        // 表示: imageBaseUri（canvas の dir）+ src を読み込める
        await expect.poll(() => shownImages(page, '.canvas-container')).toEqual(['picked.png', 'pasted.png', 'dropped.png'].map((n) => ({
            src: baseUrlOf(env.note) + '/images/' + n, w: 2,
        })));
        expect(env.errors).toEqual([]);
        // Clean Unused Files は canvas の画像を使用中と数える
        expect((await NH.cleanup.scanSingleNoteCore(env.note)).filter((c: any) => c.type === 'orphan-image')).toEqual([]);

        // 開き直しても出る（ほかのファイルへ切り替えて戻る）
        await page.locator('#notesFileList .file-panel-item:not(.is-canvas)').first().click();
        await env.pump();
        await page.locator(`#notesFileList [data-item-id="${path.basename(env.cv, '.canvas')}"]`).click();
        await env.pump();
        await expect.poll(async () => (await shownImages(page, '.canvas-container')).map((x) => x.w)).toEqual([2, 2, 2]);
    });
});

test.describe('AC-11 画像のファイルのパス: Notes のツリーの canvas', () => {
    test('AC-11: 画像のファイルのパスの貼り付け（絶対パス）・VS Code の Explorer の D&D（text/uri-list の file://）で、本物の host が note の images/ に写し、canvas に画像が出て（読み込める）、.canvas に保存される。md のパスはリンクカードのまま', async ({ page }) => {
        const env = await bootNotes(page);
        const pics = picsDir(['スクショ 1.png', 'drop.png']);
        const mdPath: string = env.fm.createMarkdownFile('メモ', null, null);
        await page.locator(`#notesFileList [data-item-id="${path.basename(env.cv, '.canvas')}"]`).click();
        await env.pump();
        await expect(page.locator('.canvas-container .canvas-root')).toBeVisible();

        // (1) パスの貼り付け → 写した画像（名前は元のファイル名）
        await pastePathText(page, '.canvas-container .canvas-root', path.join(pics, 'スクショ 1.png'));
        await expect.poll(async () => { await env.pump(); return imageItems(env.cv).map((it) => it.src); }).toEqual(['images/スクショ 1.png']);
        // (2) Explorer の D&D: 画像 + note の md（リンクカード）
        await dropUriList(page, '.canvas-container .canvas-viewport', [pathToFileURL(path.join(pics, 'drop.png')).href, pathToFileURL(mdPath).href]);
        await expect.poll(async () => { await env.pump(); return readCanvas(env.cv).items.map((it: any) => [it.type, it.src || it.link]); }).toEqual([
            ['image', 'images/スクショ 1.png'],
            ['link', InAppLink.buildMdLink(path.basename(env.note), path.basename(mdPath, '.md'))],
            ['image', 'images/drop.png'],
        ]);
        // 写した中身は元のまま（元も残る）。大きさは画像の縦横比（2:1）
        for (const n of ['スクショ 1.png', 'drop.png']) {
            expect(fs.readFileSync(path.join(env.note, 'images', n))).toEqual(PNG_BUF);
            expect(fs.existsSync(path.join(pics, n))).toBe(true);
        }
        for (const it of imageItems(env.cv)) { expect(it.w / it.h).toBeCloseTo(2, 1); }
        // 表示: imageBaseUri（canvas の dir）+ src を読み込める（名前の空白・日本語は URL で encode）
        await expect.poll(async () => (await shownImages(page, '.canvas-container')).map((x) => x.w)).toEqual([2, 2]);
        expect((await shownImages(page, '.canvas-container')).map((x) => decodeURIComponent(x.src))).toEqual(
            ['スクショ 1.png', 'drop.png'].map((n) => decodeURIComponent(baseUrlOf(env.note)) + '/images/' + n));
        expect(env.errors).toEqual([]);
        // Clean Unused Files は写した画像を使用中と数える
        expect((await NH.cleanup.scanSingleNoteCore(env.note)).filter((c: any) => c.type === 'orphan-image')).toEqual([]);
    });

    test('AC-11: host — 台帳から外れた canvas（古い版の Fractal が外した）でも画像のファイルのパスは写して canvas を元の場所に戻す。canvas が無くなっていれば写さずに知らせる（webview へは imageError）。画像の行が無ければ台帳を触らない', async () => {
        const note = tmp('canvas-img-ledger-');
        const fm = new NH.NotesFileManager(note);
        fm.loadStructure();
        const o0 = path.basename(fm.createFile('最初', null, null), '.out');
        const cv: string = fm.createCanvasFile('ボード', null, o0);
        const cvId = path.basename(cv, '.canvas');
        const pics = picsDir(['a.png', 'b.png']);
        const posted: any[] = [];
        const errors: string[] = [];
        const sender = { postMessage: (m: unknown) => { posted.push(JSON.parse(JSON.stringify(m))); } };
        const platform: any = { getAllNoteFolders: () => [note], showErrorMessage: (t: string) => { errors.push(t); }, showInformationMessage: () => { /* noop */ } };
        const send = (paths: string[], requestId: string) => NH.mh.handleNotesMessage({ type: 'notesResolveCanvasPastePaths', filePath: cv, requestId, paths }, fm, sender, platform);
        const reply = (requestId: string) => posted.find((m) => m.type === 'canvasPastePathsResolved' && m.requestId === requestId);
        const ledger = () => JSON.parse(fs.readFileSync(path.join(note, 'outline.note'), 'utf8'));

        // 古い版が台帳から外した（実体はある。同期の途中で読み直しでは戻せなかった — canvas-tree-compat.spec.ts と同じ形）
        fs.renameSync(cv, cv + '.tmp');
        const s0 = ledger();
        s0.rootIds = s0.rootIds.filter((id: string) => id !== cvId);
        delete s0.items[cvId];
        fs.writeFileSync(path.join(note, 'outline.note'), JSON.stringify(s0, null, 2));
        fm.invalidateStructureCache();
        expect(fm.getStructure().items[cvId]).toBeUndefined();
        fs.renameSync(cv + '.tmp', cv);
        expect(fm.isRegisteredCanvasPath(cv)).toBe(false);

        // md・.out・画像でないパスだけなら台帳を触らない（戻すのは画像を写すときだけ）
        const before = fs.readFileSync(path.join(note, 'outline.note'), 'utf8');
        await send([path.join(pics, 'none.png')], 'r0');
        expect(reply('r0').results).toEqual([{ path: path.join(pics, 'none.png'), link: null }]);
        expect(fs.readFileSync(path.join(note, 'outline.note'), 'utf8')).toBe(before);

        // 画像のファイル: canvas を元の場所（.out の後）へ戻して写す。ツリーを描き直させる
        posted.length = 0;
        await send([path.join(pics, 'a.png')], 'r1');
        expect(reply('r1')).toMatchObject({ filePath: cv, results: [{ path: path.join(pics, 'a.png'), link: null, imageSrc: 'images/a.png' }] });
        expect(fs.readFileSync(path.join(note, 'images', 'a.png'))).toEqual(PNG_BUF);
        expect(ledger().rootIds).toEqual([o0, cvId]);
        expect(ledger().items[cvId]).toMatchObject({ type: 'file', ext: 'canvas', title: 'ボード' });
        expect(posted.some((m) => m.type === 'notesFileListChanged' && m.fileList.some((f: any) => f.id === cvId))).toBe(true);
        expect(errors).toEqual([]);

        // canvas が本当に無くなった（消した・移した）: 写さない。webview へは imageError、host は理由を知らせる。台帳に戻さない
        const prevTrash = NH.NotesFileManager.trashImpl;
        NH.NotesFileManager.trashImpl = async (abs: string, opts: { recursive: boolean }) => { fs.rmSync(abs, { recursive: opts.recursive, force: true }); };
        try { await fm.deleteFile(cv); } finally { NH.NotesFileManager.trashImpl = prevTrash; }
        expect(fs.existsSync(cv)).toBe(false);
        await send([path.join(pics, 'b.png')], 'r2');
        expect(reply('r2').results).toEqual([{ path: path.join(pics, 'b.png'), link: null, imageError: 'not-registered' }]);
        expect(fs.existsSync(path.join(note, 'images', 'b.png'))).toBe(false);
        expect(fm.getStructure().items[cvId]).toBeUndefined();
        expect(errors.length).toBe(1);
        expect(errors[0]).toContain(path.basename(cv));
    });
});

// ═══════════════════════════════════════════════════════════════════════════
// VS Code 単体（custom editor — src/canvasProvider.ts）
// ═══════════════════════════════════════════════════════════════════════════

type Listener = (e: any) => void;

/** vscode の stub（canvas-provider.spec.ts と同じ形。webview の URL / cspSource は page.route で配る IMG_ORIGIN） */
function makeEditorEnv(canvasPath: string) {
    const state = { text: fs.readFileSync(canvasPath, 'utf8'), dirty: false, posted: [] as any[], changeListeners: [] as Listener[], receive: null as null | ((m: any) => Promise<void> | void), warnings: [] as string[], errors: [] as string[] };
    const uriOf = (p: string) => ({ fsPath: p, scheme: 'file', toString: () => 'file://' + p });
    const document = {
        uri: uriOf(canvasPath),
        getText: () => state.text,
        get lineCount() { return state.text.split('\n').length; },
        positionAt: (n: number) => ({ offset: n }),
        get isDirty() { return state.dirty; },
        save: async () => { state.dirty = false; fs.writeFileSync(canvasPath, state.text); return true; },
    };
    const vscodeNs: any = {
        Uri: { file: (p: string) => uriOf(p), joinPath: (base: any, ...parts: string[]) => uriOf(path.join(base.fsPath, ...parts)), parse: (s: string) => ({ toString: () => s }) },
        Range: class { constructor(..._a: unknown[]) { /* noop */ } },
        WorkspaceEdit: class { content: string | null = null; replace(_u: unknown, _r: unknown, content: string) { this.content = content; } },
        RelativePattern: class { constructor(..._a: unknown[]) { /* noop */ } },
        TextDocumentChangeReason: { Undo: 1, Redo: 2 },
        workspace: {
            getConfiguration: () => ({ get: (_k: string, d: unknown) => d }),
            applyEdit: async (edit: any) => {
                if (edit.content !== null && edit.content !== state.text) {
                    state.text = edit.content; state.dirty = true;
                    for (const l of state.changeListeners.slice()) { l({ document, contentChanges: [{ text: '' }], reason: undefined }); }
                }
                return true;
            },
            onDidChangeTextDocument: (l: Listener) => { state.changeListeners.push(l); return { dispose: () => { /* noop */ } }; },
            onDidChangeConfiguration: () => ({ dispose: () => { /* noop */ } }),
            createFileSystemWatcher: () => ({ onDidChange: () => ({ dispose: () => { /* noop */ } }), dispose: () => { /* noop */ } }),
            fs: { readFile: async () => new TextEncoder().encode(state.text) },
        },
        window: {
            showErrorMessage: (m: string) => { state.errors.push(m); return undefined; },
            showWarningMessage: (m: string) => { state.warnings.push(m); return undefined; },
            showInformationMessage: () => undefined,
        },
        commands: { executeCommand: async () => undefined },
        env: { language: 'en', openExternal: async () => true },
        ViewColumn: {},
        EventEmitter: class { event = () => ({ dispose: () => { /* noop */ } }); fire() { /* noop */ } },
    };
    const webview: any = {
        html: '',
        options: {},
        cspSource: IMG_ORIGIN,
        asWebviewUri: (u: any) => ({ toString: () => baseUrlOf(u.fsPath) }),
        postMessage: (m: any) => { state.posted.push(JSON.parse(JSON.stringify(m))); return Promise.resolve(true); },
        onDidReceiveMessage: (h: any) => { state.receive = h; return { dispose: () => { /* noop */ } }; },
    };
    const panel: any = { webview, active: true, visible: true, onDidChangeViewState: () => ({ dispose: () => { /* noop */ } }), onDidDispose: () => ({ dispose: () => { /* noop */ } }) };
    return { state, document, panel, vscodeNs };
}

/** src/ を vscode の stub で読む（require cache は読み直す — stub を混ぜない） */
function requireWithVscode(vscodeNs: any, mod: string): any {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const Module = require('module');
    const orig = Module._load;
    const purge = () => Object.keys(require.cache).filter((k) => k.includes(`${path.sep}src${path.sep}`)).forEach((k) => { delete require.cache[k]; });
    Module._load = function (request: string) {
        if (request === 'vscode') { return vscodeNs; }
        // eslint-disable-next-line prefer-rest-params
        return orig.apply(this, arguments as any);
    };
    try { purge(); return require(mod); } finally { Module._load = orig; purge(); }
}

/**
 * 一時フォルダの board.canvas を本物の CanvasProvider で開き、その本番の webview の HTML（CSP 込み）を page に出す（vscode だけ stub）。
 * relay = webview → host（本物の onDidReceiveMessage）→ webview（window.postMessage — 本番の webview と同じ受け口）を返事が無くなるまで
 */
async function bootEditor(page: Page, deps?: { getNoteFolders?: () => string[] }) {
    const dir = tmp('canvas-img-editor-');
    const canvasPath = path.join(dir, 'board.canvas');
    fs.writeFileSync(canvasPath, CM.serializeCanvas(CM.createCanvas({ id: 'board', title: 'board' })));
    const env = makeEditorEnv(canvasPath);
    const mod = requireWithVscode(env.vscodeNs, '../../src/canvasProvider');
    const provider = new mod.CanvasProvider({ extensionUri: { fsPath: '/ext' }, globalState: { get: () => true } } as any, { getNoteFolders: deps?.getNoteFolders || (() => []) });
    await provider.resolveCustomTextEditor(env.document as any, env.panel, {} as any);
    const html: string = env.panel.webview.html;

    await serveImagesFrom(page, dir);
    await page.route('https://canvas-editor.test/**', (route) => route.fulfill({ status: 200, contentType: 'text/html', body: html }));
    await page.addInitScript(() => {
        const w = window as any;
        w.__posted = [];
        w.acquireVsCodeApi = () => ({ postMessage: (m: unknown) => { w.__posted.push(m); }, getState: () => null, setState: () => { /* noop */ } });
    });
    await page.goto('https://canvas-editor.test/board.html');
    await expect(page.locator('#canvasHost.canvas-root .canvas-viewport')).toBeVisible();   // FractalCanvas.init の container = #canvasHost

    async function relay(): Promise<void> {
        for (let round = 0; round < 10; round++) {
            const msgs: any[] = await page.evaluate(() => (window as any).__posted.splice(0));
            for (const m of msgs) { await env.state.receive!(m); }
            const back = env.state.posted.splice(0);
            if (msgs.length === 0 && back.length === 0) { break; }
            for (const m of back) { await page.evaluate((x) => window.postMessage(x, '*'), m); }
        }
    }
    return { dir, canvasPath, env, html, relay };
}

test.describe('AC-7 画像: VS Code 単体の canvas（custom editor）', () => {
    test('AC-7: 本番の webview の HTML（CSP 込み）で画像を貼る・落とす・ツールバーで選ぶと、本物の CanvasProvider が .canvas と同じ dir の images/ に保存し、画像が出て（img-src で読める）、.canvas に保存される', async ({ page }) => {
        const { dir, canvasPath, env, html, relay } = await bootEditor(page);
        // CSP: 画像は webview の resource（cspSource）から読める。imageBaseUri は .canvas の dir。localResourceRoots にその dir
        const csp = /Content-Security-Policy" content="([^"]+)"/.exec(html)![1];
        expect(/img-src [^;]*https:\/\/canvas-img\.test/.test(csp)).toBe(true);
        expect(html).toContain('imageBaseUri: ' + JSON.stringify(baseUrlOf(dir)));
        expect(env.panel.webview.options.localResourceRoots.map((u: any) => u.fsPath)).toContain(dir);

        await pasteImage(page, '#canvasHost.canvas-root', 'shot.png');
        await expect.poll(async () => { await relay(); return imageItems(canvasPath).map((it) => it.src); }).toEqual(['images/shot.png']);
        await dropImage(page, '#canvasHost .canvas-viewport', 'drop.png');
        await expect.poll(async () => { await relay(); return imageItems(canvasPath).map((it) => it.src); }).toEqual(['images/shot.png', 'images/drop.png']);
        // ツールバーの画像ボタン（隠れた file input → OS のファイル選択）
        const [chooser] = await Promise.all([
            page.waitForEvent('filechooser'),
            page.locator('#canvasHost [data-canvas-action="add-image"]').click(),
        ]);
        await chooser.setFiles({ name: 'picked.png', mimeType: 'image/png', buffer: PNG_BUF });
        await expect.poll(async () => { await relay(); return imageItems(canvasPath).map((it) => it.src); }).toEqual(['images/shot.png', 'images/drop.png', 'images/picked.png']);
        for (const n of ['shot.png', 'drop.png', 'picked.png']) { expect(fs.readFileSync(path.join(dir, 'images', n))).toEqual(PNG_BUF); }
        await expect.poll(() => shownImages(page, '#canvasHost')).toEqual(['shot.png', 'drop.png', 'picked.png'].map((n) => ({
            src: baseUrlOf(dir) + '/images/' + n, w: 2,
        })));
        expect(env.state.errors).toEqual([]);
        expect(env.state.warnings).toEqual([]);
    });
});

test.describe('AC-11 画像のファイルのパス: VS Code 単体の canvas（custom editor）', () => {
    test('AC-11: 本番の webview の HTML で画像のファイルのパスを貼る・Explorer から落とすと、本物の CanvasProvider が .canvas と同じ dir の images/ に写し（同じ名前は空いた名前）、画像が出て、.canvas に保存される', async ({ page }) => {
        const pics = picsDir(['shot.png', 'two.png']);
        const { dir, canvasPath, env, relay } = await bootEditor(page);
        fs.mkdirSync(path.join(dir, 'images'), { recursive: true });
        fs.writeFileSync(path.join(dir, 'images', 'shot.png'), 'もとからある画像');   // 上書きしない
        await pastePathText(page, '#canvasHost.canvas-root', path.join(pics, 'shot.png'));
        await expect.poll(async () => { await relay(); return imageItems(canvasPath).map((it) => it.src); }).toEqual(['images/shot-1.png']);
        await dropUriList(page, '#canvasHost .canvas-viewport', [pathToFileURL(path.join(pics, 'two.png')).href]);
        await expect.poll(async () => { await relay(); return imageItems(canvasPath).map((it) => it.src); }).toEqual(['images/shot-1.png', 'images/two.png']);
        expect(fs.readFileSync(path.join(dir, 'images', 'shot.png'), 'utf8')).toBe('もとからある画像');
        for (const n of ['shot-1.png', 'two.png']) { expect(fs.readFileSync(path.join(dir, 'images', n))).toEqual(PNG_BUF); }
        for (const it of imageItems(canvasPath)) { expect(it.w / it.h).toBeCloseTo(2, 1); }
        await expect.poll(() => shownImages(page, '#canvasHost')).toEqual(['shot-1.png', 'two.png'].map((n) => ({ src: baseUrlOf(dir) + '/images/' + n, w: 2 })));
        expect(env.state.errors).toEqual([]);
        expect(env.state.warnings).toEqual([]);
    });
});

// ═══════════════════════════════════════════════════════════════════════════
// Notes の本番の webview の HTML（getNotesWebviewContent）
// ═══════════════════════════════════════════════════════════════════════════

test.describe('AC-7 画像: Notes の本番の webview の HTML', () => {
    test('AC-7: CSP の img-src に webview.cspSource があり、最初に開く canvas（前回開いていた canvas）に imageBaseUri を渡す', () => {
        const stub: any = {
            Uri: { file: (p: string) => ({ fsPath: p, toString: () => 'file://' + p }), joinPath: (b: any, ...parts: string[]) => ({ fsPath: path.join(b.fsPath, ...parts), toString: () => 'file://' + path.join(b.fsPath, ...parts) }) },
            workspace: { getConfiguration: () => ({ get: (_k: string, d: unknown) => d }) }, window: {}, env: {}, EventEmitter: class { },
        };
        const { getNotesWebviewContent } = requireWithVscode(stub, '../../src/notesWebviewContent');
        const webviewStub = { asWebviewUri: (u: any) => 'vscode-resource://' + ((u && u.fsPath) || String(u)), cspSource: 'vscode-webview:' };
        const canvasText = CM.serializeCanvas(CM.createCanvas({ id: 'c1', title: 'ボード' }));
        const html: string = getNotesWebviewContent(webviewStub, { fsPath: path.join(__dirname, '..', '..') }, {
            webviewMessages: {}, fontSize: 14, theme: 'light', toolbarMode: 'full', showTranslateButtons: false, showOpenInTextEditor: false,
            enableDebugLogging: false, documentBaseUri: '', folderName: 'note',
        } as any, {
            jsonContent: JSON.stringify({ version: 1, rootIds: [], nodes: {} }), currentFilePath: '/n/c1.canvas', currentFileTitle: 'ボード',
            fileChangeId: 0, fileList: [], structure: { version: 1, rootIds: [], items: {} }, history: [], historyPanelCollapsed: true,
            historyPanelHeight: 120, initialMd: null, noteFolderName: 'note', initialCanvas: { content: canvasText, imageBaseUri: 'vscode-resource:///n' },
        } as any);
        const csp = /Content-Security-Policy" content="([^"]+)"/.exec(html)![1];
        expect(/img-src vscode-webview:/.test(csp)).toBe(true);
        expect(html).toMatch(/showCanvas\(\{[\s\S]*?imageBaseUri: "vscode-resource:\/\/\/n"/);
    });
});
