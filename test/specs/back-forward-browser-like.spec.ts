/**
 * back-forward-browser-like.spec.ts — Notes の Back / Forward をブラウザと同じにする（spec 20261211-0047-back-forward-browser-like）
 *
 * BFB-AC-1: キャンバス → a → Back → b → Back → c → Back の手順で、Back はいつもキャンバスへ戻り、Forward は直前に開いたものへ進む。
 *           Recent の一覧には全部が開いた順に残る（D1）。Back / Forward での移動は Recent に記録しない（D2）。
 *           開く口: キャンバスのリンクカード（In-App リンク）・ツリーのクリック・検索のヒット・キャンバスのファイルのカード・
 *           Recent の一覧・md の中の In-App リンク・ツリーの +md / +out（D3 (c)）・リンクカードの新しいタブとタブの切り替え。
 *           D3 (a) (b): 同期・ほかの画面が足した行（host が openedHere を付けない行）と、外のアプリで開いたもの（externalApp —
 *           Fractal のビューアで見られない file）は道に足さない（Recent の一覧には残る）。
 * BFB-AC-2: 道はタブごと（D4 – D7）。タブ A で x → y、タブ B で p → q と開いたあと、A に切り替えて Back すると x、B に切り替えて Back すると p。
 *           タブの切り替えは Back の 1 歩にならない（切り替えで host が Recent に記録する行 — タブの中身・開き直すサイドパネル — を道に足さない）。
 *           新しいタブ（ツリーの Cmd/Ctrl+Shift+クリック・リンクカードの新しいタブ・file タブ・タブの複製）は開いたものだけから始まり、Back で
 *           前のタブの中身に戻らない。file タブ（添付）も同じ（note 面の viewer はタブの中身 — D7）。サイドパネルで開いたものはそのタブの道（D6）。
 *           Recent の一覧は今までどおりタブに関係なく開いた順に全部。
 *
 * ハーネス: test/html/standalone-notes.html（本番と同じ notes-history-panel.js / notes-file-panel.js / notes-tab-manager.js /
 * notes-canvas-dispatcher.js / canvas.js / viewer-dispatcher.js / outliner.js / editor.js）。Recent の < > と一覧は本番の
 * notesWebviewContent.ts と同じ配線で初期化する（md / .out / canvas の Back / Forward は今のタブで開く = openInActiveTab、
 * host の notesFileListChanged で一覧を描き直す）。host は本物: Node 側の handleNotesMessage + NotesFileManager を一時フォルダの
 * note に対して呼び、In-App リンクは本物の NotesEditorProvider.navigateToLink / tryShowNoteViewer（mock は vscode だけ）。
 * ツリーの添付・検索の添付のヒットの platform は、本番 notesEditorProvider の closure と同じ「Recent に記録（note 面の viewer = main）
 * → 本物の tryShowNoteViewer」（その記録の呼び出しは下の source 契約で守る）。タブの manager は本番と同じく outliner のサイドパネルの
 * 実際の状態を capture し（initTabManager の outlinerSidePanel）、ツリーの添付の新しいタブ（openTreeFileInTab）・webview 内のタブで開く
 *（openFileInWebviewTab）・タブを切り替えたときのサイドパネルの開き直し（restoreSidePanelForTab）も provider の closure の写し（同じく source 契約）。
 */
import { test, expect, Page } from '@playwright/test';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

// ── host（vscode だけ stub。先に src の require cache を捨てて、この stub で読む — 別の spec の stub を使わない） ──
const SRC_PREFIX = path.join(__dirname, '..', '..', 'src') + path.sep;
/** host が OS の既定のアプリに渡したファイル（vscode.env.openExternal — Fractal のビューアで見られないもの） */
const externalOpened: string[] = [];
function loadHost(): any {
    for (const key of Object.keys(require.cache)) { if (key.startsWith(SRC_PREFIX)) { delete require.cache[key]; } }
    const vscodeStub = {
        workspace: {
            getConfiguration: () => ({ get: () => undefined }), fs: { delete: async () => { throw new Error('no trash in test'); } },
            textDocuments: [] as unknown[],   // 同期の後の revertAndReinitNotePanel（開いている TextDocument は無い）
        },
        Uri: { file: (p: string) => ({ fsPath: p, path: p }), joinPath: () => ({}), parse: (s: string) => ({ fsPath: s }) },
        commands: { executeCommand: () => {} },
        window: { showErrorMessage: () => {}, showInformationMessage: () => {}, showWarningMessage: async () => undefined },
        env: { openExternal: async (u: { fsPath?: string }) => { externalOpened.push(String(u && u.fsPath)); return true; } },
        ViewColumn: { One: 1 },
        EventEmitter: class {},
    };
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const Module = require('module'); const o = Module._load;
    Module._load = function (r: string) {
        if (r === 'vscode') { return vscodeStub; }
        // eslint-disable-next-line prefer-rest-params
        return o.apply(this, arguments as any);
    };
    try {
        return {
            NotesFileManager: require('../../src/shared/notes-file-manager').NotesFileManager,
            mh: require('../../src/shared/notes-message-handler'),
            Provider: require('../../src/notesEditorProvider').NotesEditorProvider,
            // webview 内のタブで開くときの kind の唯一の判定点（本番 openFileInWebviewTabImpl が使う純関数）
            resolveWebviewTabKind: require('../../src/notesEditorProvider').resolveWebviewTabKind,
        };
    } finally { Module._load = o; }
}
const H = loadHost();
// eslint-disable-next-line @typescript-eslint/no-var-requires
const L = require('../../src/shared/inapp-link-utils.js');

const dirs: string[] = [];
test.afterAll(() => { for (const d of dirs) { try { fs.rmSync(d, { recursive: true, force: true }); } catch { /* noop */ } } });

const outNode = (id: string, text: string) => ({
    id, parentId: null, children: [], text, tags: [], isPage: false, pageId: null, collapsed: false, checked: null,
    subtext: '', images: [], filePath: null,
});

/**
 * 一時フォルダの note: 始めに出ている .out「Start」（Recent には無い）・md「Alpha」（a）・添付「bravo.txt」（b）・.out「Charlie」（c）・
 * 添付「archive.zip」（Fractal のビューアで見られない — 外のアプリで開く）・キャンバス「Board」（a / b / c / archive.zip のリンクカード +
 * b のファイルのカード）。a・b・c は中身に「zulu」を持つ（検索のヒット）。a の本文には c への In-App リンク。webview ⇄ 本物の host の往復（pump）
 */
async function boot(page: Page) {
    const note = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'bfb-')));
    dirs.push(note);
    const fm = new H.NotesFileManager(note);
    fm.loadStructure();
    const folderName = path.basename(note);
    const startPath: string = fm.createFile('Start', null, null);
    const aPath: string = fm.createMarkdownFile('Alpha', null, null);
    const cPath: string = fm.createFile('Charlie', null, null);
    const cId = path.basename(cPath, '.out');
    const c = JSON.parse(fs.readFileSync(cPath, 'utf8'));
    c.rootIds = ['n1'];
    c.nodes = { n1: outNode('n1', 'charlie zulu') };
    fs.writeFileSync(cPath, JSON.stringify(c, null, 2));
    const cLink = L.buildOutLink(folderName, cId);
    fs.writeFileSync(aPath, '# Alpha\n\nalpha zulu\n\n[to Charlie](' + cLink + ')\n');
    const bId: string = fm.registerTreeFile('bravo.txt', 'bravo.txt', null, 0, Buffer.from('bravo zulu\n'));
    const bPath: string = fm.getTreeFilePath(bId);
    const zipId: string = fm.registerTreeFile('archive.zip', 'archive.zip', null, 0, Buffer.from('PK\u0003\u0004'));
    const zipPath: string = fm.getTreeFilePath(zipId);
    const canvasPath: string = fm.createCanvasFile('Board', null, null);
    const cv = JSON.parse(fs.readFileSync(canvasPath, 'utf8'));
    cv.items = [
        { id: 'la', type: 'link', x: 40, y: 40, w: 260, h: 104, link: L.buildMdLink(folderName, path.basename(aPath, '.md')) },
        { id: 'lb', type: 'link', x: 40, y: 180, w: 260, h: 104, link: L.buildFileLink(folderName, bId) },
        { id: 'lc', type: 'link', x: 40, y: 320, w: 260, h: 104, link: cLink },
        { id: 'fb', type: 'file', x: 340, y: 180, w: 240, h: 64, src: 'files/' + path.basename(bPath), name: 'bravo.txt', size: 11 },
        { id: 'lz', type: 'link', x: 340, y: 40, w: 260, h: 104, link: L.buildFileLink(folderName, zipId) },
    ];
    fs.writeFileSync(canvasPath, JSON.stringify(cv));
    fm.openFile(startPath);
    fm.getStructure().history = [];   // 作った副作用を除く（Recent は空から）
    const ids = {
        start: path.basename(startPath, '.out'), a: path.basename(aPath, '.md'), b: bId, c: cId,
        canvas: path.basename(canvasPath, '.canvas'),
    };

    const fromHost: any[] = [];
    const sender = { postMessage: (m: unknown) => { fromHost.push(JSON.parse(JSON.stringify(m))); } };
    // 本物の provider の method を、開いている note の panel 1 つだけ持つ this で呼ぶ（openPanels / tryShowNoteViewer）
    const panel = {
        reveal: () => { /* noop */ },
        webview: {
            asWebviewUri: (u: any) => ({ toString: () => (/\.txt$/i.test(u.fsPath) ? './viewer-fixtures/dummy.txt' : 'about:blank') }),
            postMessage: (m: unknown) => { sender.postMessage(m); return Promise.resolve(true); },   // revertAndReinitNotePanel
        },
    };
    const provider: any = { openPanels: new Map([[note, { panel, postMessage: (m: unknown) => sender.postMessage(m), fileManager: fm }]]) };
    provider.tryShowNoteViewer = H.Provider.prototype.tryShowNoteViewer;
    const errors: string[] = [];
    // 本番 notesEditorProvider の postHistoryRefresh と同じ（記録した Recent を画面へ）
    const postHistoryRefresh = () => sender.postMessage({
        type: 'notesFileListChanged', fileList: fm.listFiles(), structure: fm.getStructureForWebview(),
        currentFile: fm.getCurrentFilePath(), noteFolderName: folderName,
    });
    const platform: any = {
        saveLastOpenedFile: () => { /* noop */ },
        mdMainClosed: () => { /* noop */ },
        getAllNoteFolders: () => [note],
        showErrorMessage: (m: string) => { errors.push(m); },
        showInformationMessage: () => { /* noop */ },
        openExternalLink: () => { /* noop */ },
        // extension.ts の fractal.navigateInAppLink と同じ: 解析して page 以外は NotesEditorProvider.navigateToLink（本物）
        navigateInAppLink: async (href: string) => {
            const parsed = L.parseFractalLink(href);
            if (!parsed || parsed.pageId) { return; }
            await H.Provider.prototype.navigateToLink.call(provider, note, parsed);
        },
        // 本番 notesEditorProvider の notesMdOpenLink（メインペインの md のリンクのクリック — テスト bridge も本番と同じく notesMdOpenLink を送る）の
        // fractal:// の枝と同じ: fractal.navigateInAppLink（extension.ts の糊 = 上の navigateInAppLink）
        notesMdOpenLink: async (_mdPath: string, href: string) => {
            if (/^fractal:\/\//i.test(String(href || ''))) { await platform.navigateInAppLink(href); }
        },
        // 本番 notesEditorProvider の openTreeFileExternal / openNoteFilesExternal と同じ: Recent に記録（main）→ 画面へ送る → note 面の viewer
        //（この並びは下の source 契約で守る）
        openTreeFileExternal: async (id: string, senderRef: any) => {
            const p = fm.getTreeFilePath(id);
            if (!p || !fs.existsSync(p)) { return; }
            fm.recordViewerFileHistory(p, 'main');
            postHistoryRefresh();
            provider.tryShowNoteViewer(panel, senderRef, p);
        },
        openNoteFilesExternal: async (relPath: string, senderRef: any) => {
            const p = path.join(fm.getMdFilesDirPath(), String(relPath || ''));
            if (!fs.existsSync(p)) { return; }
            fm.recordViewerFileHistory(p, 'main');
            postHistoryRefresh();
            provider.tryShowNoteViewer(panel, senderRef, p);
        },
        // Recent の file の entry（一覧のクリック・Back / Forward）= note 面の viewer（記録は handler — notes-message-handler）
        historyOpenFile: async (absPath: string, senderRef: any) => { provider.tryShowNoteViewer(panel, senderRef, absPath); },
        // 本番 notesEditorProvider の openFileInWebviewTabImpl と同じ: kind は resolveWebviewTabKind（唯一の判定点）。file タブは viewer の
        // 素材（viewerKind・viewerFileUri）を extra に載せる。見られないもの（対象外・50MB 超）はタブを作らない（false）
        openFileInWebviewTab: (filePath: string, kindHint?: 'file') => {
            if (!filePath || !fs.existsSync(filePath)) { return false; }
            const res = H.resolveWebviewTabKind(filePath, kindHint, kindHint === 'file' ? fs.statSync(filePath).size : null);
            if ('degrade' in res) { return false; }
            const msg: any = { type: 'openInWebviewTab', filePath, kind: res.kind };
            if (res.kind === 'file') {
                msg.title = path.basename(filePath);
                msg.extra = { viewerKind: res.viewerKind, viewerFileUri: panel.webview.asWebviewUri({ fsPath: filePath }).toString() };
            }
            sender.postMessage(msg);
            return true;
        },
        // 本番 notesEditorProvider の openTreeFileInTab と同じ: Recent に記録（file タブ = main）→ タブを開く → 画面へ送る
        //（spec 20261211-0047 D4 — 先に送ると前のタブの道に入る。この並びは下の source 契約で守る）
        openTreeFileInTab: async (id: string) => {
            const p = fm.getTreeFilePath(id);
            if (!p || !fs.existsSync(p)) { return; }
            fm.recordViewerFileHistory(p, 'main');
            const inTab = platform.openFileInWebviewTab(p, 'file');
            postHistoryRefresh();
            if (inTab) { return; }
            externalOpened.push(p);   // 本番: openLocalFileSmart（OS の既定のアプリ）
        },
        // 本番 notesEditorProvider の restoreSidePanelForTab と同じ: タブを切り替えたらサイドパネルを開き直す（SidePanelManager.openFile の
        // restoreForTab — noHistory ではないので onFileOpened が Recent に side で記録して画面へ送る）
        restoreSidePanelForTab: (fp: string) => { sidePanelOpen(fp, { restoreForTab: true }); },
        // 本番の historyOpenInSidePanel と同じ: Back / Forward で side の entry をサイドパネルに開き直す（noHistory — 記録しない）
        historyOpenInSidePanel: async (absPath: string) => { sidePanelOpen(absPath, { noHistory: true }); },
    };
    /**
     * 本番の SidePanelManager.openFile（サイドパネルに md を開く — openSidePanel を webview へ）と、provider の onFileOpened（Recent に side で
     * 記録して画面へ送る — noHistory のときは呼ばない）の写し。リンクのクリックなど、サイドパネルで開く口はみなここを通る
     */
    function sidePanelOpen(fp: string, opts: { restoreForTab?: boolean; noHistory?: boolean } = {}): void {
        sender.postMessage({
            type: 'openSidePanel', markdown: fs.readFileSync(fp, 'utf8'), filePath: fp, fileName: path.basename(fp), toc: [],
            documentBaseUri: '', restoreForTab: opts.restoreForTab || undefined,
        });
        if (opts.noHistory) { return; }
        fm.recordFileHistory(fp, 'side');
        postHistoryRefresh();
    }

    await page.goto('/standalone-notes.html');
    await page.waitForFunction(() => (window as any).__testApi?.ready && (window as any).__viewerDispatcher && (window as any).__notesCanvasDispatcher);
    await page.evaluate(({ fileList, cur, structure, folderName, history }) => {
        const w = window as any;
        const api = w.__testApi;
        api.initNotesPanel(fileList, cur, structure, null, folderName);
        // 本番（notesWebviewContent.ts）と同じく、タブのサイドパネルの状態は outliner の実際のサイドパネルから capture する
        api.initTabManager({ syncFromHost: true, outlinerSidePanel: true });
        api.tabManager.initFirstTab(cur, 'out', 'Start');
        // 本番（notesWebviewContent.ts の FR-HP）と同じ Recent の < > と一覧の配線
        w.__notesHistoryPanel = w.__initNotesHistoryPanel({
            panelEl: document.getElementById('sidePanelHistory'),
            listEl: document.getElementById('sidePanelHistoryList'),
            toggleEl: document.getElementById('sidePanelHistoryToggle'),
            resizeHandleEl: document.getElementById('sidePanelHistoryResizeHandle'),
            backEl: document.getElementById('notesHistoryBack'),
            forwardEl: document.getElementById('notesHistoryForward'),
            bridge: {
                openFile: function (id: string, opts: any) {
                    const kind = /\.out$/i.test(id) ? 'out' : (/\.canvas$/i.test(id) ? 'canvas' : 'md');
                    w.__notesTabManager.openInActiveTab(id, kind, opts);
                },
                historyOpenFile: function (absPath: string, opts: any) {
                    api.notesMessages.push({ type: 'historyOpenFile', filePath: absPath, noHistory: (opts && opts.noHistory) ? true : undefined });
                },
                historyOpenInSidePanel: function (absPath: string) { api.notesMessages.push({ type: 'historyOpenInSidePanel', filePath: absPath }); },
                saveHistoryPanelCollapsed: function () { /* noop */ },
                saveHistoryPanelHeight: function () { /* noop */ },
            },
            initialHistory: history,
            initialHeight: null,
            initialCollapsed: false,
        });
        window.addEventListener('message', function (e) {
            const m = e.data;
            if (m && m.type === 'notesFileListChanged' && m.structure && w.__notesHistoryPanel) {
                w.__notesHistoryPanel.render(m.structure.history || []);
            }
        });
        // 本番 notes-host-bridge.js と同じ message（このハーネスの bridge は no-op か、持っていない）
        w.notesHostBridge.openTreeFileExternal = function (id: string) { api.notesMessages.push({ type: 'openTreeFileExternal', id }); };
        w.notesHostBridge.openNoteFilesExternal = function (relPath: string, findQuery: string, locHint: string) {
            api.notesMessages.push({ type: 'openNoteFilesExternal', relPath, findQuery: findQuery || '', locHint: locHint || '' });
        };
        w.notesHostBridge.jumpToNode = function (fileId: string, nodeId: string) { api.notesMessages.push({ type: 'notesJumpToNode', fileId, nodeId }); };
        // ツリーの +out / +md（本番 notes-host-bridge.js の createFile / createMarkdownFile と同じ message）
        w.notesHostBridge.createFile = function (title: string, parentId: string, afterId: string) {
            api.notesMessages.push({ type: 'notesCreateFile', title, parentId: parentId || null, afterId: afterId || null });
        };
        w.notesHostBridge.createMarkdownFile = function (title: string, parentId: string, afterId: string) {
            api.notesMessages.push({ type: 'notesCreateMarkdownFile', title, parentId: parentId || null, afterId: afterId || null });
        };
        // ツリーの Cmd/Ctrl+Shift+クリック = 新しいタブ（本番 notes-host-bridge.js の openFileInTab / openTreeFileInTab と同じ message）
        w.notesHostBridge.openFileInTab = function (filePath: string) { api.notesMessages.push({ type: 'notesOpenFileInTab', filePath }); };
        w.notesHostBridge.openTreeFileInTab = function (id: string) { api.notesMessages.push({ type: 'notesOpenTreeFileInTab', id }); };
    }, { fileList: fm.listFiles(), cur: startPath, structure: fm.getStructureForWebview(), folderName, history: fm.getHistoryWithFreshTitles() });
    await page.evaluate(({ p, data, id }) => {
        (window as any).__testApi.emitHostMessage({ type: 'updateData', kind: 'out', fileChangeId: id, outFileKey: p, data });
    }, { p: startPath, data: JSON.parse(fs.readFileSync(startPath, 'utf8')), id: fm.getFileChangeId() });
    await page.evaluate(() => { (window as any).__testApi.notesMessages.length = 0; (window as any).__testApi.messages.length = 0; });

    /** host の返事を webview へ（本番の window の message。notesFileListChanged はテスト bridge が覚えたツリーの handler にも） */
    async function deliver(): Promise<void> {
        for (const r of fromHost.splice(0)) {
            await page.evaluate((x) => {
                const w = window as any;
                w.__testApi.emitHostMessage(x);
                if (x && x.type === 'notesFileListChanged' && typeof w.__notesFileListHandler === 'function') {
                    w.__notesFileListHandler(x.fileList, x.currentFile, x.structure, x.noteFolderName);
                }
            }, r);
        }
    }
    /** host へ 1 通（検索など webview の bridge が no-op のもの）→ 返事を webview へ */
    async function host(msg: any): Promise<void> {
        await H.mh.handleNotesMessage(msg, fm, sender, platform);
        await deliver();
    }
    /** webview が送った message を本物の host に渡し、返事を webview に返す（返事が無くなるまで）。渡したものを返す */
    async function pump(): Promise<any[]> {
        const handled: any[] = [];
        for (let round = 0; round < 12; round++) {
            const msgs: any[] = await page.evaluate(() => {
                const api = (window as any).__testApi;
                // タブの open（tab manager の bridge.openFile）と md の本文のリンク（メインペインの md = 本番と同じ notesMdOpenLink・ほかは openLink）・
                // タブを切り替えたときのサイドパネルの開き直し（tab manager の bridge.restoreSidePanel）は __testApi.messages に積まれる
                const take = (m: any) => !!m && (m.type === 'notesOpenFile' || m.type === 'openLink' || m.type === 'notesMdOpenLink' || m.type === 'notesRestoreSidePanel');
                const fromMain = api.messages.filter(take);
                api.messages = api.messages.filter((m: any) => !take(m));
                return api.notesMessages.splice(0).concat(fromMain);
            });
            if (msgs.length === 0) { break; }
            for (const m of msgs) {
                // テスト bridge の openFile は {type:'openFile'} で積む（本番 notes-host-bridge.js は notesOpenFile）
                const msg = m.type === 'openFile' ? { type: 'notesOpenFile', filePath: m.filePath } : m;
                handled.push(msg);
                await H.mh.handleNotesMessage(msg, fm, sender, platform);
            }
            await deliver();
            await page.waitForTimeout(30);
        }
        return handled;
    }
    /**
     * 外（S3 の同期・同じ note を開いたほかの画面）が outline.note の Recent を書き換えた → 本番の同期の後の読み直し
     *（NotesEditorProvider.revertAndReinitNotePanel — 台帳を読み直して notesFileListChanged を送る）→ 返事を webview へ
     */
    async function syncFromOutside(history: any[]): Promise<void> {
        const notePath = path.join(note, 'outline.note');
        const s = JSON.parse(fs.readFileSync(notePath, 'utf8'));
        s.history = history;
        fs.writeFileSync(notePath, JSON.stringify(s, null, 2));
        await H.Provider.prototype.revertAndReinitNotePanel.call(provider, note, fm, panel);
        await deliver();
        await page.waitForTimeout(30);
    }
    /** host がサイドパネルに md を開いた（リンクのクリックなど — SidePanelManager.openFile + onFileOpened の写し）→ 返事を webview へ */
    async function openInSidePanel(fp: string): Promise<void> {
        sidePanelOpen(fp);
        await deliver();
        await page.waitForTimeout(30);
    }
    return { note, fm, folderName, ids, startPath, aPath, bPath, cPath, canvasPath, zipPath, pump, host, syncFromOutside, openInSidePanel, errors };
}
type Env = Awaited<ReturnType<typeof boot>>;

/** いまメインペインに出ているもの（viewer は上に重なるので先に見る） */
async function surface(page: Page): Promise<string> {
    return page.evaluate(() => {
        const vis = (el: Element | null) => !!el && getComputedStyle(el as HTMLElement).display !== 'none' && (el as HTMLElement).getBoundingClientRect().width > 0;
        if (vis(document.getElementById('viewerContainer'))) { return 'viewer'; }
        if (vis(document.querySelector('.canvas-container')) && document.querySelector('.canvas-container .canvas-root')) { return 'canvas'; }
        const md = document.querySelector('.markdown-container');
        if (vis(md)) { return 'md:' + ((md!.querySelector('.editor h1') || md)!.textContent || '').trim(); }
        if (vis(document.querySelector('.outliner-container'))) {
            return 'out:' + ((document.querySelector('.outliner-page-title-input') as HTMLInputElement | null)?.value || '');
        }
        return 'none';
    });
}
const CANVAS = 'canvas';
const A = 'md:Alpha';
const B = 'viewer';
const C = 'out:Charlie';

async function nav(page: Page) {
    return page.evaluate(() => ({
        back: !(document.getElementById('notesHistoryBack') as HTMLButtonElement).disabled,
        fwd: !(document.getElementById('notesHistoryForward') as HTMLButtonElement).disabled,
    }));
}
/** Recent の一覧（最新が先頭）の id と、強調表示の行 */
async function recent(page: Page) {
    return page.evaluate(() => {
        const rows = Array.from(document.querySelectorAll('#sidePanelHistoryList .side-panel-history-item')) as HTMLElement[];
        return { ids: rows.map((r) => r.dataset.id), current: rows.findIndex((r) => r.classList.contains('is-current')) };
    });
}
async function expectShown(page: Page, want: string) {
    await expect.poll(() => surface(page), { timeout: 5000 }).toBe(want);
}
async function back(page: Page, env: Env) {
    await expect(page.locator('#notesHistoryBack'), 'Back を押せる').toBeEnabled({ timeout: 3000 });
    await page.locator('#notesHistoryBack').click();
    await env.pump();
}
async function forward(page: Page, env: Env) {
    await expect(page.locator('#notesHistoryForward'), 'Forward を押せる').toBeEnabled({ timeout: 3000 });
    await page.locator('#notesHistoryForward').click();
    await env.pump();
}
async function treeClick(page: Page, env: Env, itemId: string) {
    await page.locator(`#notesFileList .file-panel-item[data-item-id="${itemId}"] .file-panel-item-title`).click();
    await env.pump();
}
async function cardDblclick(page: Page, env: Env, id: string) {
    const card = page.locator(`.canvas-container .canvas-item[data-id="${id}"]`);
    await expect(card).toBeVisible();
    await card.dblclick();
    await env.pump();
}
/** ツリーからキャンバスを開く（始まりの位置） */
async function openCanvasFromTree(page: Page, env: Env) {
    await treeClick(page, env, env.ids.canvas);
    await expectShown(page, CANVAS);
}
/** host の Recent（最新が先頭）の id */
const hostRecent = (env: Env) => (env.fm.getHistory() as any[]).map((e) => e.id);
/** 強調表示の行（今の位置）の id（無ければ null） */
async function currentRowId(page: Page): Promise<string | null> {
    return page.evaluate(() => {
        const el = document.querySelector('#sidePanelHistoryList .side-panel-history-item.is-current') as HTMLElement | null;
        return el ? (el.dataset.id || null) : null;
    });
}
/** ツリーの +md / +out で新しく作る（題を打って Enter） */
async function createFromTree(page: Page, env: Env, button: '#filePanelAddMarkdown' | '#filePanelAdd', title: string) {
    await page.locator(button).click();
    const input = page.locator('#notesFileList .file-panel-rename-input');
    await expect(input).toBeVisible();
    await input.fill(title);
    await input.press('Enter');
    await env.pump();
}

test.describe('BFB-AC-1 Back / Forward はブラウザと同じ', () => {
    test('BFB-AC-1 キャンバスのリンクカード（In-App リンク）から a.md → Back → b ファイル → Back → c → Back: Back はいつもキャンバス、Forward は直前に開いたもの、Recent は全部', async ({ page }) => {
        const env = await boot(page);
        await openCanvasFromTree(page, env);
        expect(await nav(page)).toEqual({ back: false, fwd: false });

        await cardDblclick(page, env, 'la');
        await expectShown(page, A);
        await back(page, env);
        await expectShown(page, CANVAS);
        expect(await nav(page)).toEqual({ back: false, fwd: true });
        await forward(page, env);                      // Forward は直前に開いたもの（a）
        await expectShown(page, A);
        await back(page, env);
        await expectShown(page, CANVAS);

        await cardDblclick(page, env, 'lb');           // In-App の file リンク（navigateToLink の fileId）
        await expectShown(page, B);
        expect(await nav(page), 'b を開いたら Forward の側（a）は道から外れる').toEqual({ back: true, fwd: false });
        await back(page, env);
        await expectShown(page, CANVAS);
        await forward(page, env);                      // Forward は a ではなく b
        await expectShown(page, B);
        await back(page, env);
        await expectShown(page, CANVAS);

        await cardDblclick(page, env, 'lc');           // In-App の .out リンク
        await expectShown(page, C);
        await back(page, env);
        await expectShown(page, CANVAS);
        expect(await nav(page)).toEqual({ back: false, fwd: true });

        // Forward は直前に開いたもの（c）へ。もう先は無い
        await forward(page, env);
        await expectShown(page, C);
        expect(await nav(page)).toEqual({ back: true, fwd: false });
        await back(page, env);
        await expectShown(page, CANVAS);

        // Recent の一覧には全部が開いた順に残る。Back / Forward の移動は記録しない
        const want = [env.cPath, env.bPath, env.aPath, env.canvasPath];
        expect(hostRecent(env)).toEqual(want);
        expect(await recent(page)).toEqual({ ids: want, current: 3 });
        expect(env.errors).toEqual([]);
    });

    test('BFB-AC-1 ツリーのクリックから a.md・b の添付・c を開いても Back はキャンバスへ戻る', async ({ page }) => {
        const env = await boot(page);
        await openCanvasFromTree(page, env);

        await treeClick(page, env, env.ids.a);
        await expectShown(page, A);
        await back(page, env);
        await expectShown(page, CANVAS);

        await treeClick(page, env, env.ids.b);           // ツリーの添付（openTreeFileExternal）
        await expectShown(page, B);
        expect(await nav(page)).toEqual({ back: true, fwd: false });
        await back(page, env);
        await expectShown(page, CANVAS);

        await treeClick(page, env, env.ids.c);
        await expectShown(page, C);
        await back(page, env);
        await expectShown(page, CANVAS);
        await forward(page, env);
        await expectShown(page, C);

        const want = [env.cPath, env.bPath, env.aPath, env.canvasPath];
        expect(hostRecent(env)).toEqual(want);
        expect((await recent(page)).ids).toEqual(want);
    });

    test('BFB-AC-1 検索のヒット（md・添付・.out）から開いても Back はキャンバスへ戻る', async ({ page }) => {
        const env = await boot(page);
        await openCanvasFromTree(page, env);
        await page.locator('#notesSearchInput').fill('zulu');
        await page.locator('#notesSearchInput').press('Enter');
        await env.host({ type: 'notesSearch', query: 'zulu', caseSensitive: false, wholeWord: false, useRegex: false, exts: null });
        const hit = (text: string) => page.locator('#notesSearchResults .file-panel-search-match', { hasText: text });
        await expect(hit('alpha zulu')).toHaveCount(1);
        await expect(hit('bravo zulu')).toHaveCount(1);
        await expect(hit('charlie zulu')).toHaveCount(1);

        await hit('alpha zulu').click();
        await env.pump();
        await expectShown(page, A);
        await back(page, env);
        await expectShown(page, CANVAS);

        await hit('bravo zulu').click();                // 添付のヒット（openNoteFilesExternal）
        await env.pump();
        await expectShown(page, B);
        await back(page, env);
        await expectShown(page, CANVAS);

        await hit('charlie zulu').click();              // .out のヒット（notesJumpToNode）
        await env.pump();
        await expectShown(page, C);
        await back(page, env);
        await expectShown(page, CANVAS);
        await forward(page, env);
        await expectShown(page, C);

        const want = [env.cPath, env.bPath, env.aPath, env.canvasPath];
        expect(hostRecent(env)).toEqual(want);
        expect((await recent(page)).ids).toEqual(want);
    });

    test('BFB-AC-1 キャンバスのファイルのカード・Recent の一覧から開いても同じ。戻った位置と同じものを開き直しても道は変わらない', async ({ page }) => {
        const env = await boot(page);
        await openCanvasFromTree(page, env);
        await cardDblclick(page, env, 'la');
        await expectShown(page, A);
        await back(page, env);
        await expectShown(page, CANVAS);

        await cardDblclick(page, env, 'fb');            // ファイルのカード（notesOpenCanvasFile → openNoteFilesExternal）
        await expectShown(page, B);
        await back(page, env);
        await expectShown(page, CANVAS);
        expect(await nav(page)).toEqual({ back: false, fwd: true });

        // 戻った位置（キャンバス）を Recent の一覧から開き直す: Recent には積むが、道は変わらない（Forward はまだ b）
        await page.locator(`#sidePanelHistoryList .side-panel-history-item[data-id="${env.canvasPath}"]`).first().click();
        await env.pump();
        await expectShown(page, CANVAS);
        expect(hostRecent(env)).toEqual([env.canvasPath, env.bPath, env.aPath, env.canvasPath]);
        expect(await nav(page)).toEqual({ back: false, fwd: true });
        expect((await recent(page)).current, '今の位置はいま開き直したキャンバスの行').toBe(0);
        await forward(page, env);
        await expectShown(page, B);
        await back(page, env);
        await expectShown(page, CANVAS);

        // Recent の一覧から別のもの（a）を開く = 新しく開いた: Forward の側（b）は道から外れ、Back はキャンバス
        await page.locator(`#sidePanelHistoryList .side-panel-history-item[data-id="${env.aPath}"]`).click();
        await env.pump();
        await expectShown(page, A);
        expect(await nav(page)).toEqual({ back: true, fwd: false });
        await back(page, env);
        await expectShown(page, CANVAS);
        expect(hostRecent(env)).toEqual([env.aPath, env.canvasPath, env.bPath, env.aPath, env.canvasPath]);
    });

    test('BFB-AC-1 md の中の In-App リンクで先へ進んでも Back は来た道を戻り、途中から開くと先の道は外れる', async ({ page }) => {
        const env = await boot(page);
        await openCanvasFromTree(page, env);
        await cardDblclick(page, env, 'la');
        await expectShown(page, A);
        // a の本文の In-App リンク（.out c）
        const link = page.locator('.markdown-container .editor a', { hasText: 'to Charlie' });
        await expect(link).toBeVisible();
        await link.click();
        await env.pump();
        await expectShown(page, C);

        await back(page, env);
        await expectShown(page, A);
        await back(page, env);
        await expectShown(page, CANVAS);
        await forward(page, env);
        await expectShown(page, A);
        await forward(page, env);
        await expectShown(page, C);
        expect(await nav(page)).toEqual({ back: true, fwd: false });

        // a まで戻ってから b を開く: c は道から外れる（Forward なし）。Back は a → キャンバス
        await back(page, env);
        await expectShown(page, A);
        await treeClick(page, env, env.ids.b);
        await expectShown(page, B);
        expect(await nav(page)).toEqual({ back: true, fwd: false });
        await back(page, env);
        await expectShown(page, A);
        await back(page, env);
        await expectShown(page, CANVAS);
        expect(await nav(page)).toEqual({ back: false, fwd: true });

        // Recent は開いた順に全部（Back / Forward の移動は記録しない）
        expect(hostRecent(env)).toEqual([env.bPath, env.cPath, env.aPath, env.canvasPath]);
    });

    test('BFB-AC-1 同期で Recent の先頭の上に行が足されても（ほかの端末で開いたもの）、Back / Forward と強調表示の行は変わらない', async ({ page }) => {
        const env = await boot(page);
        await openCanvasFromTree(page, env);
        await cardDblclick(page, env, 'la');
        await expectShown(page, A);
        await back(page, env);
        await expectShown(page, CANVAS);
        expect(await nav(page)).toEqual({ back: false, fwd: true });
        expect(await currentRowId(page)).toBe(env.canvasPath);

        // ほかの端末で c・b を開いた一覧が S3 の同期で届く（手元が前回の同期から変わっていなければ S3 の側をそのまま使う — merge3Value）
        const now = Date.now();
        await env.syncFromOutside([
            { kind: 'file', id: env.bPath, title: 'bravo.txt', ts: now + 2, pane: 'main' },
            { kind: 'out', id: env.cPath, title: 'Charlie', ts: now + 1, pane: 'main' },
            ...env.fm.getHistory(),
        ]);
        expect((await recent(page)).ids, 'Recent の一覧には届いた行も出る').toEqual([env.bPath, env.cPath, env.aPath, env.canvasPath]);
        expect(await nav(page), 'この画面で開いていない行は道に足さない').toEqual({ back: false, fwd: true });
        expect(await currentRowId(page), '強調表示はキャンバスの行のまま').toBe(env.canvasPath);
        await expectShown(page, CANVAS);

        // Forward は a（この画面で開いたもの）。届いた c・b は道に無い
        await forward(page, env);
        await expectShown(page, A);
        expect(await nav(page)).toEqual({ back: true, fwd: false });
        await back(page, env);
        await expectShown(page, CANVAS);
        expect(env.errors).toEqual([]);
    });

    test('BFB-AC-1 外が Recent の一覧を入れ替えても（前の先頭が無い）、Back / Forward と強調表示の行は変わらない', async ({ page }) => {
        const env = await boot(page);
        await openCanvasFromTree(page, env);
        await cardDblclick(page, env, 'la');
        await expectShown(page, A);
        await treeClick(page, env, env.ids.c);
        await expectShown(page, C);
        await back(page, env);
        await expectShown(page, A);
        await back(page, env);
        await expectShown(page, CANVAS);
        expect(await nav(page)).toEqual({ back: false, fwd: true });

        // 同じ note を開いたほかの画面が、c を記録する前の台帳を書き戻した（前の先頭 c が一覧に無い。a・キャンバスの行はこの画面で記録したもの）
        await env.syncFromOutside(env.fm.getHistory().filter((e: any) => e.id !== env.cPath));
        expect((await recent(page)).ids).toEqual([env.aPath, env.canvasPath]);
        expect(await nav(page), '入れ替わった一覧の行を道に積み直さない').toEqual({ back: false, fwd: true });
        expect(await currentRowId(page)).toBe(env.canvasPath);

        // 道は前のまま: Forward は a → c（c は Recent の一覧から外れても、ファイルがあるので開ける）
        await forward(page, env);
        await expectShown(page, A);
        await forward(page, env);
        await expectShown(page, C);
        expect(await nav(page)).toEqual({ back: true, fwd: false });
    });

    test('BFB-AC-1 戻った後に Recent の先頭と同じもの（a）をもう一度開くと、道は キャンバス → a（host が 1 件にまとめた行も新しく開いたもの）', async ({ page }) => {
        const env = await boot(page);
        await openCanvasFromTree(page, env);
        await cardDblclick(page, env, 'la');
        await expectShown(page, A);
        await back(page, env);
        await expectShown(page, CANVAS);

        // Recent の先頭（a）と同じものを開く → host は先頭の行を新しい行に置き換える（直前と同じは 1 件 — 20261027-1142 D1）
        await treeClick(page, env, env.ids.a);
        await expectShown(page, A);
        expect(hostRecent(env)).toEqual([env.aPath, env.canvasPath]);
        expect(await nav(page)).toEqual({ back: true, fwd: false });
        expect(await currentRowId(page)).toBe(env.aPath);
        await back(page, env);
        await expectShown(page, CANVAS);
        expect(await nav(page)).toEqual({ back: false, fwd: true });
    });

    // 「道はパネルに 1 本（切り替えた先も道に足す）」は superseded by D4（道はタブごと）。ここはリンクカードの新しいタブ・タブの切り替えの口でも
    // AC-1 の手順（キャンバス → a → Back → キャンバス、Forward は a）が元のタブの中で崩れないこと（タブごとの細かい振る舞いは BFB-AC-2）
    test('BFB-AC-1 リンクカードの新しいタブで開いても元のタブの道（キャンバス → a）は変わらない: 新しいタブの道は開いたものだけ、タブの切り替えは道の 1 歩にならない', async ({ page }) => {
        const env = await boot(page);
        await openCanvasFromTree(page, env);              // タブ 1 = キャンバス
        await cardDblclick(page, env, 'la');
        await expectShown(page, A);
        await back(page, env);
        await expectShown(page, CANVAS);                   // Forward で a へ行ける

        // リンクカードの Cmd/Ctrl+クリック = webview 内の新しいタブ（タブ 2）で c（notesOpenCanvasLinkInNewTab）
        await page.locator('.canvas-container .canvas-item[data-id="lc"]').click({ modifiers: ['Meta'] });
        await env.pump();
        await expectShown(page, C);
        await expect(page.locator('#notesTabBar .notes-tab')).toHaveCount(2);
        expect(await nav(page), '新しいタブの道は開いたもの（c）だけ — Back でキャンバスに戻らない').toEqual({ back: false, fwd: false });

        // タブ 1（キャンバス）に切り替える: Recent には記録するが、道の 1 歩にならない（Forward の a は外れない）
        await page.locator('#notesTabBar .notes-tab .notes-tab-title').first().click();
        await env.pump();
        await expectShown(page, CANVAS);
        expect(await nav(page)).toEqual({ back: false, fwd: true });

        // Forward は直前にこのタブで開いたもの（a）、Back はいつもキャンバス
        await forward(page, env);
        await expectShown(page, A);
        await back(page, env);
        await expectShown(page, CANVAS);
        expect(await nav(page)).toEqual({ back: false, fwd: true });
        await expect(page.locator('#notesTabBar .notes-tab')).toHaveCount(2);
        expect(hostRecent(env), 'Recent はタブに関係なく開いた順に全部（タブの切り替えも記録）').toEqual([env.canvasPath, env.cPath, env.aPath, env.canvasPath]);
    });

    test('BFB-AC-1 Fractal で見られないファイル（.zip）へのリンクカードは外のアプリで開き、Recent には載るが道には載らない（Back 1 回でキャンバス・Forward の側も消えない）', async ({ page }) => {
        const env = await boot(page);
        await openCanvasFromTree(page, env);
        await cardDblclick(page, env, 'la');
        await expectShown(page, A);
        await back(page, env);
        await expectShown(page, CANVAS);

        externalOpened.length = 0;
        await cardDblclick(page, env, 'lz');               // In-App の file リンク → OS の既定のアプリ。画面はキャンバスのまま
        expect(externalOpened).toEqual([env.zipPath]);
        await expectShown(page, CANVAS);
        expect(hostRecent(env)[0], 'Recent には載る（FR-RCT-03）').toBe(env.zipPath);
        expect((await recent(page)).ids[0]).toBe(env.zipPath);
        expect(await nav(page), '道は変わらない（Forward はまだ a）').toEqual({ back: false, fwd: true });
        expect(await currentRowId(page)).toBe(env.canvasPath);

        await cardDblclick(page, env, 'lc');
        await expectShown(page, C);
        externalOpened.length = 0;
        await back(page, env);                             // .zip の「画面の変わらない 1 歩」は無い
        await expectShown(page, CANVAS);
        expect(externalOpened, 'Back で外のアプリをもう一度起こさない').toEqual([]);
        expect(await nav(page)).toEqual({ back: false, fwd: true });
        expect(hostRecent(env)).toEqual([env.cPath, env.zipPath, env.aPath, env.canvasPath]);
    });

    test('BFB-AC-1 キャンバスでツリーの +md・+out から新しく作って Back するとキャンバスに戻る（作ったものも Recent に記録する）', async ({ page }) => {
        const env = await boot(page);
        await treeClick(page, env, env.ids.c);
        await expectShown(page, C);
        await openCanvasFromTree(page, env);

        await createFromTree(page, env, '#filePanelAddMarkdown', 'Delta');
        await expectShown(page, 'md:Delta');
        await back(page, env);
        await expectShown(page, CANVAS);
        await forward(page, env);
        await expectShown(page, 'md:Delta');
        await back(page, env);
        await expectShown(page, CANVAS);

        await createFromTree(page, env, '#filePanelAdd', 'Echo');
        await expectShown(page, 'out:Echo');
        expect(await nav(page)).toEqual({ back: true, fwd: false });
        await back(page, env);
        await expectShown(page, CANVAS);
        await back(page, env);
        await expectShown(page, C);

        const r = env.fm.getHistory() as any[];
        expect(r.map((e) => e.kind + ':' + path.basename(e.id).replace(/^.*\./, '.'))).toEqual(['out:.out', 'note-md:.md', 'canvas:.canvas', 'out:.out']);
        expect(r[3].id).toBe(env.cPath);
        expect(r[2].id).toBe(env.canvasPath);
        expect(r.every((e) => e.pane === 'main')).toBe(true);
    });
});

// ── host: 開いたら Recent を画面に送り直す（webview の道は Recent に積まれたもので伸びる） ──
function hostOnly() {
    const note = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'bfb-host-')));
    dirs.push(note);
    const fm = new H.NotesFileManager(note);
    fm.loadStructure();
    const fileId: string = fm.registerTreeFile('doc.txt', 'doc.txt', null, 0, Buffer.from('doc\n'));
    const filePath: string = fm.getTreeFilePath(fileId);
    fm.getStructure().history = [];
    const posted: any[] = [];
    const sender = { postMessage: (m: unknown) => { posted.push(JSON.parse(JSON.stringify(m))); } };
    return { note, fm, fileId, filePath, posted, sender };
}
/** 送った notesFileListChanged の Recent の先頭（無ければ null） */
const refreshedTop = (posted: any[]) => {
    const r = posted.filter((m) => m.type === 'notesFileListChanged');
    return r.length ? (r[r.length - 1].structure.history || [])[0] || null : null;
};
/** provider の platform の 1 つの口の本文（marker から、同じ字下げ（12）で閉じる `},` まで。無ければ ''） */
function bodyOf(src: string, marker: string): string {
    const at = src.indexOf(marker);
    if (at < 0) { return ''; }
    const end = src.indexOf('\n            },\n', at);
    return end < 0 ? '' : src.slice(at, end);
}

test.describe('BFB-AC-1 host', () => {
    test('BFB-AC-1 host: Recent の一覧の file を開くと、記録した Recent を画面に送り直す（Back / Forward の移動は記録も送り直しもしない）', async () => {
        const { fm, filePath, posted, sender } = hostOnly();
        const platform: any = { historyOpenFile: async () => { /* note 面の viewer */ } };
        fm.recordFileHistory(path.join(fm.getMainFolderPath(), 'x.md'), 'main');   // 別のものを開いた後に
        await H.mh.handleNotesMessage({ type: 'historyOpenFile', filePath }, fm, sender, platform);
        expect(refreshedTop(posted)).toMatchObject({ kind: 'file', id: filePath, pane: 'main' });

        posted.length = 0;
        const before = JSON.stringify(fm.getHistory());
        await H.mh.handleNotesMessage({ type: 'historyOpenFile', filePath, noHistory: true }, fm, sender, platform);
        expect(JSON.stringify(fm.getHistory())).toBe(before);
        expect(posted.filter((m) => m.type === 'notesFileListChanged')).toEqual([]);
    });

    test('BFB-AC-1 host: In-App の file リンク（navigateToLink）は Recent に main で記録して画面に送り直し、note 面の viewer で開く', async () => {
        const { note, fm, fileId, filePath, posted, sender } = hostOnly();
        const panel = { reveal: () => { /* noop */ }, webview: { asWebviewUri: () => ({ toString: () => 'about:blank' }) } };
        const provider: any = { openPanels: new Map([[note, { panel, postMessage: (m: unknown) => sender.postMessage(m), fileManager: fm }]]) };
        provider.tryShowNoteViewer = H.Provider.prototype.tryShowNoteViewer;
        await H.Provider.prototype.navigateToLink.call(provider, note, { noteFolderName: path.basename(note), fileId });
        expect(fm.getHistory()[0]).toMatchObject({ kind: 'file', id: filePath, pane: 'main' });
        expect(posted.map((m) => m.type)).toEqual(['showNoteViewer', 'notesFileListChanged']);
        expect(refreshedTop(posted)).toMatchObject({ kind: 'file', id: filePath, pane: 'main' });
    });

    test('BFB-AC-1 host: 送る Recent の行に、この画面で記録した行は openedHere・Fractal で見られないファイル（対象外・50MB 超）は externalApp を付け、outline.note には保存しない', async () => {
        const { note, fm, filePath } = hostOnly();
        const filesDir = fm.getMdFilesDirPath();
        const zip = path.join(filesDir, 'a.zip');
        fs.writeFileSync(zip, 'PK');
        const big = path.join(filesDir, 'big.txt');    // 見られる拡張子でも 50MB を超えれば外のアプリ（tryShowNoteViewer と同じ）
        fs.writeFileSync(big, '');
        fs.truncateSync(big, 50 * 1024 * 1024 + 1);
        fm.recordViewerFileHistory(filePath, 'main');
        fm.recordViewerFileHistory(zip, 'main');
        fm.recordViewerFileHistory(big, 'side');
        // 同じ note を開いたほかの画面（別の NotesFileManager）が md を開いて台帳を書いた → この画面が読み直す
        const other = new H.NotesFileManager(note);
        other.loadStructure();
        const md = path.join(note, 'x.md');
        fs.writeFileSync(md, '# X\n');
        other.recordFileHistory(md, 'main');
        fm.invalidateStructureCache();

        const flags = (list: any[]) => list.map((e) => [path.basename(e.id), !!e.openedHere, !!e.externalApp]);
        expect(flags(fm.getStructureForWebview().history)).toEqual([
            ['x.md', false, false], ['big.txt', true, true], ['a.zip', true, true], ['doc.txt', true, false],
        ]);
        expect(flags(other.getHistoryWithFreshTitles())).toEqual([
            ['x.md', true, false], ['big.txt', false, true], ['a.zip', false, true], ['doc.txt', false, false],
        ]);
        // 派生値は送るときだけ（保存値・outline.note には無い）
        const saved = fs.readFileSync(path.join(note, 'outline.note'), 'utf8');
        expect(saved).not.toContain('openedHere');
        expect(saved).not.toContain('externalApp');
        expect(JSON.stringify(fm.getHistory())).not.toMatch(/openedHere|externalApp/);
    });

    test('BFB-AC-1 本番の配線: provider は添付・検索のヒット（canvas のファイルのカードも）・file タブ・外のアプリで開いたものを記録したら画面へ送り直し、bridge はこの spec と同じ message を送る（source 契約）', () => {
        const provider = fs.readFileSync(path.join(__dirname, '../../src/notesEditorProvider.ts'), 'utf8');
        // 記録 → 画面へ送る（postHistoryRefresh）→ 開く。上の E2E の platform はこの並びの写し
        const recordThenRefresh = "recordViewerFileHistory\\(p, 'main'\\);[^\\n]*\\n\\s*postHistoryRefresh\\(\\);";
        expect(provider).toMatch(new RegExp("openTreeFileExternal: async \\(id: string, senderRef: NotesSender\\) => \\{[\\s\\S]{0,300}" + recordThenRefresh + "[^\\n]*\\n\\s*if \\(this\\.tryShowNoteViewer\\(panel, senderRef, p\\)\\)"));
        expect(provider).toMatch(new RegExp("openNoteFilesExternal: async \\([^)]*\\) => \\{[\\s\\S]{0,400}" + recordThenRefresh + "[^\\n]*\\n\\s*if \\(this\\.tryShowNoteViewer\\(panel, senderRef, p, "));
        // file タブ（ツリーの添付の新しいタブ）は 記録 → タブを開く → 画面へ送る（spec 20261211-0047 D4 で並びを改めた: 送るのはタブを開いた後 —
        // webview は届いた Recent の新しい行をアクティブタブの道に足すので、先に送ると前のタブの道に入る。上の E2E の platform.openTreeFileInTab は
        // この並びの写し）。見られないもの（タブを作らない）は送ってから外のアプリ
        const recordTabRefresh = (v: string) => "recordViewerFileHistory\\(" + v + ", 'main'\\);[^\\n]*\\n(?:\\s*//[^\\n]*\\n)*"
            + "\\s*const inTab = openFileInWebviewTabImpl\\(" + v + ", 'file'\\);\\s*postHistoryRefresh\\(\\);\\s*if \\(inTab\\) \\{ return; \\}";
        expect(provider).toMatch(new RegExp("openTreeFileInTab: async \\(id: string, _senderRef: NotesSender\\) => \\{[\\s\\S]{0,300}" + recordTabRefresh('p')));
        // outliner の 📎 を新しいタブで開く（Cmd/Ctrl+Shift+クリック・右クリックの Open file in new tab）も openTreeFileInTab と同じ:
        // 確かめた後に記録して、タブ（見られないものは外のアプリ）で開いてから送り直す
        const nodeTab = bodyOf(provider, 'openNodeFileInTab: async (nodeId: string, outFilePath: string, _senderRef: NotesSender) => {');
        expect(nodeTab).toMatch(new RegExp("if \\(!fs\\.existsSync\\(safeFilePath\\)\\) \\{[\\s\\S]*?return;\\s*\\}\\s*fileManager\\." + recordTabRefresh('safeFilePath')));
        // md の 📎・linkedfd の file を外のアプリで開いたとき（viewer で開けば onViewerOpened が送る）
        expect(provider).toContain('openExternal: (abs) => { void openLocalFileSmart(abs); postHistoryRefresh(); },');
        expect(provider).toMatch(/openExternal: async \(absPath\) => \{\s*await openLocalFileSmart\(absPath\);\s*postHistoryRefresh\(\);/);
        // 記録して送る onFileOpened / onViewerOpened は今までどおり
        expect(provider).toMatch(/onViewerOpened: \(fp: string\) => \{[\s\S]{0,80}recordViewerFileHistory\(fp, 'side'\);\s*postHistoryRefresh\(\);/);
        const bridge = fs.readFileSync(path.join(__dirname, '../../src/shared/notes-host-bridge.js'), 'utf8');
        expect(bridge).toContain("api.postMessage({ type: 'openTreeFileExternal', id: id });");
        expect(bridge).toContain("api.postMessage({ type: 'openNoteFilesExternal', relPath: relPath, findQuery: findQuery || '', locHint: locHint || '' });");
        expect(bridge).toContain("api.postMessage({ type: 'notesJumpToNode', fileId: fileId, nodeId: nodeId });");
        // 本番の Recent の < > は今のタブで開く（openInActiveTab に noHistory を渡す）・tab manager の bridge は opts を host まで通す
        const content = fs.readFileSync(path.join(__dirname, '../../src/notesWebviewContent.ts'), 'utf8');
        expect(content).toContain('window.__notesTabManager.openInActiveTab(id, kind, opts)');
        expect(content).toContain('openFile: function(fp, opts) { window.notesHostBridge.openFile(fp, null, null, opts); }');
        expect(content).toContain('window.__notesHistoryPanel.render(m.structure.history || [])');
    });
});

// ── BFB-AC-2: Back / Forward の道はタブごと（spec 20261211-0047 D4 – D7） ──
/** i 番目のタブ（タブバーの並び）に切り替える。host に渡した message を返す */
async function switchTab(page: Page, env: Env, index: number): Promise<any[]> {
    await page.locator('#notesTabBar .notes-tab .notes-tab-title').nth(index).click();
    return env.pump();
}
/** ツリーの行の Cmd/Ctrl+Shift+クリック = 新しいタブで開く（md / .out / canvas = notesOpenFileInTab・添付 = notesOpenTreeFileInTab） */
async function treeNewTab(page: Page, env: Env, itemId: string) {
    await page.locator(`#notesFileList .file-panel-item[data-item-id="${itemId}"] .file-panel-item-title`).click({ modifiers: ['Meta', 'Shift'] });
    await env.pump();
}
/** タブの数（tab manager の state — タブが 1 つのときはタブバーが隠れて古い DOM が残る） */
const tabs = (page: Page): Promise<number> => page.evaluate(() => (window as any).__testApi.tabManager.getTabs().length);
/** アクティブタブの state の kind と filePath */
const activeTab = (page: Page): Promise<{ kind: string; filePath: string }> => page.evaluate(() => {
    const tm = (window as any).__testApi.tabManager;
    const t = tm.getTabs().find((x: any) => x.id === tm.getActiveId());
    return { kind: t.kind, filePath: t.filePath };
});

test.describe('BFB-AC-2 Back / Forward の道はタブごと', () => {
    test('BFB-AC-2 タブ A で x → y、タブ B で p → q と開いたあと、A に切り替えて Back すると x、B に切り替えて Back すると p（タブの切り替えは Back の 1 歩にならない・Recent は全部）', async ({ page }) => {
        const env = await boot(page);
        // タブ A（最初のタブ）: x = a → y = c
        await treeClick(page, env, env.ids.a);
        await expectShown(page, A);
        await treeClick(page, env, env.ids.c);
        await expectShown(page, C);
        expect(await nav(page)).toEqual({ back: true, fwd: false });

        // タブ B: ツリーの Cmd/Ctrl+Shift+クリックでキャンバスを新しいタブに（p）。新しいタブの道は開いたものだけ
        await treeNewTab(page, env, env.ids.canvas);
        await expectShown(page, CANVAS);
        expect(await tabs(page)).toBe(2);
        expect(await nav(page), '新しいタブで開いたものは Back で前のタブの中身（c）に戻らない').toEqual({ back: false, fwd: false });
        // q = キャンバスの添付のリンクカード（In-App の file リンク → note 面の viewer）
        await cardDblclick(page, env, 'lb');
        await expectShown(page, B);
        expect(await nav(page)).toEqual({ back: true, fwd: false });

        // A に切り替えて Back → x（切り替えは道の 1 歩にならない — Back 1 回で a、Forward の側も残る）
        await switchTab(page, env, 0);
        await expectShown(page, C);
        expect(await nav(page)).toEqual({ back: true, fwd: false });
        await back(page, env);
        await expectShown(page, A);
        expect(await nav(page)).toEqual({ back: false, fwd: true });
        await forward(page, env);
        await expectShown(page, C);

        // B に切り替える: B は q（note 面の viewer はタブの中身 — D7）を出し、Back → p、Forward → q
        await switchTab(page, env, 1);
        await expectShown(page, B);
        expect(await nav(page)).toEqual({ back: true, fwd: false });
        await back(page, env);
        await expectShown(page, CANVAS);
        expect(await nav(page)).toEqual({ back: false, fwd: true });
        await forward(page, env);
        await expectShown(page, B);

        // Recent の一覧はタブに関係なく開いた順に全部（A への切り替え — c — も記録する。Back / Forward の移動と、webview の中だけで出す
        // file タブ（B）への切り替えは記録しない — 今までと同じ）
        const want = [env.cPath, env.bPath, env.canvasPath, env.cPath, env.aPath];
        expect(hostRecent(env)).toEqual(want);
        expect((await recent(page)).ids).toEqual(want);
        expect(env.errors).toEqual([]);
    });

    test('BFB-AC-2 添付ファイルのタブ（file タブ）でも同じ: 新しい file タブは開いたものだけから始まり、その中で開いたものから Back でそのファイルへ戻る。前のタブの道は変わらず、閉じて開き直したタブは新しく始まる', async ({ page }) => {
        const env = await boot(page);
        await treeClick(page, env, env.ids.a);
        await expectShown(page, A);
        await treeClick(page, env, env.ids.c);
        await expectShown(page, C);

        // ツリーの添付 b の Cmd/Ctrl+Shift+クリック = file タブ（host: Recent に記録 → タブを開く → 画面へ送る）
        await treeNewTab(page, env, env.ids.b);
        await expectShown(page, B);
        expect(await tabs(page)).toBe(2);
        expect(await activeTab(page)).toEqual({ kind: 'file', filePath: env.bPath });
        expect(await nav(page), 'file タブの道は b だけ（Back で A の c に戻らない）').toEqual({ back: false, fwd: false });

        // file タブの中でキャンバスを開く → Back で b（note 面の viewer — タブの state も b の file タブ）、Forward でキャンバス
        await openCanvasFromTree(page, env);
        expect(await nav(page)).toEqual({ back: true, fwd: false });
        await back(page, env);
        await expectShown(page, B);
        expect(await activeTab(page)).toEqual({ kind: 'file', filePath: env.bPath });
        expect(await nav(page)).toEqual({ back: false, fwd: true });

        // A に切り替えて Back → a（file タブを開いたこと・その中の移動は A の道に入らない）
        await switchTab(page, env, 0);
        await expectShown(page, C);
        expect(await nav(page)).toEqual({ back: true, fwd: false });
        await back(page, env);
        await expectShown(page, A);
        await forward(page, env);
        await expectShown(page, C);

        // file タブに戻ると道の今の位置（b）が出て、Forward でキャンバス・Back で b
        await switchTab(page, env, 1);
        await expectShown(page, B);
        expect(await nav(page)).toEqual({ back: false, fwd: true });
        await forward(page, env);
        await expectShown(page, CANVAS);
        await back(page, env);
        await expectShown(page, B);

        // file タブを閉じる → A に戻る（A の道のまま）。閉じたタブの道は消え、b を新しいタブで開き直すと b だけから始まる
        await page.locator('#notesTabBar .notes-tab').nth(1).locator('.notes-tab-close').click();
        await env.pump();
        await expectShown(page, C);
        expect(await tabs(page)).toBe(1);
        expect(await nav(page)).toEqual({ back: true, fwd: false });
        await treeNewTab(page, env, env.ids.b);
        await expectShown(page, B);
        expect(await nav(page)).toEqual({ back: false, fwd: false });
        await switchTab(page, env, 0);
        await expectShown(page, C);
        await back(page, env);
        await expectShown(page, A);

        // Recent: a・c・b（file タブ）・キャンバス（file タブの中）・c（A への切り替え。閉じて A に戻った c は直前と同じで 1 件）・b（開き直し）・c
        expect(hostRecent(env)).toEqual([env.cPath, env.bPath, env.cPath, env.canvasPath, env.bPath, env.cPath, env.aPath]);
        expect(env.errors).toEqual([]);
    });

    test('BFB-AC-2 サイドパネルで開いたものはそのタブの道に入り、そのタブへ切り替えたときに host がサイドパネルを開き直して記録しても道の 1 歩にならない', async ({ page }) => {
        const env = await boot(page);
        await treeClick(page, env, env.ids.c);
        await expectShown(page, C);
        // c を出したまま a をサイドパネルで開く（リンクのクリックなど — host が Recent に side で記録する）→ このタブの道（D6）
        await env.openInSidePanel(env.aPath);
        await expect(page.locator('.side-panel.open')).toHaveCount(1);
        expect(await nav(page)).toEqual({ back: true, fwd: false });

        // 新しいタブでキャンバス（サイドパネルは A のタブのもの — B では閉じる）
        await treeNewTab(page, env, env.ids.canvas);
        await expectShown(page, CANVAS);
        await expect(page.locator('.side-panel.open')).toHaveCount(0);
        expect(await nav(page)).toEqual({ back: false, fwd: false });

        // A に切り替える: host は c を開き直し、サイドパネルの a も開き直して（restoreForTab）、どちらも Recent に記録する — 道は変わらない
        const handled = await switchTab(page, env, 0);
        expect(handled.filter((m) => m.type === 'notesRestoreSidePanel').map((m) => m.filePath), 'A のサイドパネル（a）を開き直した').toEqual([env.aPath]);
        await expectShown(page, C);
        await expect(page.locator('.side-panel.open')).toHaveCount(1);
        expect(await nav(page), 'タブの切り替え（c とサイドパネルの a の記録）は道の 1 歩にならない').toEqual({ back: true, fwd: false });

        // Back → c、Forward → a（サイドパネルに開き直す — 記録しない）
        await back(page, env);
        await expectShown(page, C);
        expect(await nav(page)).toEqual({ back: false, fwd: true });
        await expect(page.locator('#notesHistoryForward')).toBeEnabled();
        await page.locator('#notesHistoryForward').click();
        const fwd = await env.pump();
        expect(fwd.filter((m) => m.type === 'historyOpenInSidePanel').map((m) => m.filePath)).toEqual([env.aPath]);
        expect(await nav(page)).toEqual({ back: true, fwd: false });

        // Recent: c・a（side）・キャンバス（B）・a（side — 開き直し）・c（A への切り替え）
        expect((env.fm.getHistory() as any[]).map((e) => [e.id, e.pane])).toEqual([
            [env.cPath, 'main'], [env.aPath, 'side'], [env.canvasPath, 'main'], [env.aPath, 'side'], [env.cPath, 'main'],
        ]);
        expect(env.errors).toEqual([]);
    });

    test('BFB-AC-2 viewer の「新しいタブで開く」・タブの複製（＋）の新しいタブも開いたものだけから始まる（host が Recent に記録しない file タブでも、そのタブで次に開いたものから Back で戻れる）', async ({ page }) => {
        const env = await boot(page);
        await treeClick(page, env, env.ids.a);
        await expectShown(page, A);
        await treeClick(page, env, env.ids.b);              // note 面の viewer（タブの中身 = b の file タブ — D7）
        await expectShown(page, B);
        expect(await activeTab(page)).toEqual({ kind: 'file', filePath: env.bPath });

        // viewer のツールバーの「新しいタブで開く」= webview の中だけで file タブを作る（host は Recent に記録しない）
        await page.locator('#viewerContainer .viewer-open-in-new-tab').click();
        await env.pump();
        await expectShown(page, B);
        expect(await tabs(page)).toBe(2);
        expect(await nav(page)).toEqual({ back: false, fwd: false });
        await treeClick(page, env, env.ids.c);
        await expectShown(page, C);
        await back(page, env);
        await expectShown(page, B);                          // 道は b から始まっている
        expect(await nav(page)).toEqual({ back: false, fwd: true });

        // ＋（今のタブを複製）: 同じ b の新しいタブ。道は b だけ
        await page.locator('#notesTabBar .notes-tab-add').click();
        await env.pump();
        await expectShown(page, B);
        expect(await tabs(page)).toBe(3);
        expect(await nav(page)).toEqual({ back: false, fwd: false });

        // 最初のタブは a → b のまま（Back で a）
        await switchTab(page, env, 0);
        await expectShown(page, B);
        expect(await nav(page)).toEqual({ back: true, fwd: false });
        await back(page, env);
        await expectShown(page, A);
        expect(hostRecent(env)).toEqual([env.cPath, env.bPath, env.aPath]);
        expect(env.errors).toEqual([]);
    });
});

test.describe('BFB-AC-2 host', () => {
    test('BFB-AC-2 本番の配線: タブを切り替えたときのサイドパネルの開き直しは Recent に side で記録し、webview 内のタブ・ツリーの新しいタブ・タブのサイドパネルの capture はこの spec の写しと同じ（source 契約）', () => {
        const provider = fs.readFileSync(path.join(__dirname, '../../src/notesEditorProvider.ts'), 'utf8');
        // restoreSidePanelForTab = SidePanelManager.openFile の restoreForTab（noHistory ではない — onFileOpened が side で記録して送る。
        // 上の E2E の platform.restoreSidePanelForTab / sidePanelOpen はこの写し。webview はこの記録を expect に覚えて道に足さない — D4）
        expect(bodyOf(provider, 'restoreSidePanelForTab: (filePath: string) => {')).toContain('void sidePanel.openFile(filePath, false, true);');
        expect(provider).toMatch(/onFileOpened: \(fp: string\) => \{[\s\S]{0,900}?fileManager\.recordFileHistory\(fp, 'side'\);\s*postHistoryRefresh\(\);/);
        const spm = fs.readFileSync(path.join(__dirname, '../../src/shared/sidePanelManager.ts'), 'utf8');
        expect(spm).toContain('if (!(opts && opts.noHistory)) { this.config.onFileOpened?.(filePath); }');
        // webview 内のタブで開く（openFileInWebviewTabImpl）: kind は resolveWebviewTabKind、file タブは viewer の素材を extra に（E2E の写し）
        expect(provider).toMatch(/const res = resolveWebviewTabKind\(filePath, kindHint, statSize\);\s*if \('degrade' in res\) \{ return false; \}/);
        expect(provider).toContain("const msg: Record<string, unknown> = { type: 'openInWebviewTab', filePath, kind: res.kind };");
        // bridge: ツリーの Cmd/Ctrl+Shift+クリック（この spec の boot と同じ message）
        const bridge = fs.readFileSync(path.join(__dirname, '../../src/shared/notes-host-bridge.js'), 'utf8');
        expect(bridge).toContain("api.postMessage({ type: 'notesOpenFileInTab', filePath: filePath });");
        expect(bridge).toContain("api.postMessage({ type: 'notesOpenTreeFileInTab', id: id });");
        // 本番の webview: タブのサイドパネルは outliner の実際のサイドパネルから capture して閉じる（initTabManager の outlinerSidePanel と同じ）。
        // history panel は最初のタブを登録した後に作る（最初の描画で最初のタブの道を Recent の一覧から作る）
        const content = fs.readFileSync(path.join(__dirname, '../../src/notesWebviewContent.ts'), 'utf8');
        expect(content).toContain('? window.Outliner.captureSidePanelState() : { open: false, filePath: null, scrollTop: 0 };');
        expect(content).toContain('if (window.Outliner && window.Outliner.closeSidePanelForTab) window.Outliner.closeSidePanelForTab();');
        expect(content.indexOf('window.__notesTabManager.initFirstTab(')).toBeGreaterThan(0);
        expect(content.indexOf('window.__notesTabManager.initFirstTab(')).toBeLessThan(content.indexOf('window.__notesHistoryPanel = window.__initNotesHistoryPanel('));
    });
});
