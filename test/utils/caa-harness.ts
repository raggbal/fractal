/**
 * caa-harness.ts — spec 20261208-1235-canvas-as-attachment の UI のテスト（canvas-in-md / canvas-in-outliner / canvas-attachment-moves）
 * が使う「本物の Notes の webview ⇄ 本物の host」の組み立て。
 *
 * - webview: test/html/standalone-notes.html（本番と同じ editor.js・outliner.js・mindmap・notes-file-panel.js・notes-md-dispatcher.js・
 *   canvas の script・notes-tab-manager。host bridge だけがテスト用 — 本番 notes-host-bridge.js と同じ type を __testApi に積む）
 * - host: 本物の NotesEditorProvider（openNotesFolder — provider の platform の口・handleNotesMessage・NotesFileManager・正典の関数を
 *   そのまま通す）。mock は vscode の API と webview の HTML を組む module だけ（cleanup-delete-paths.spec.ts の makeProviderHost と
 *   同じ組み方）。watcher は動かない（外の変更の知らせは、テストが host と同じ形の canvasFileChanged を送る）
 * - pump(): webview が積んだ message を provider の受け口へ・provider が webview へ送った message を webview へ（無くなるまで）
 *
 * CAA_SRC = 直す前の src で落ちることを確かめる（webview の html は test:build:all が作ったもの — 直す前の webview で確かめるときは
 * その src で test/build-standalone-notes.js を回す）
 */
import { Page, expect } from '@playwright/test';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { pathToFileURL, fileURLToPath } from 'url';

export const REPO = path.resolve(__dirname, '../..');
// realpath: require.cache の key は実パス（macOS の /tmp → /private/tmp）。SRC が symlink を含むと makeProviderHost の cache の掃除
//（key.startsWith(SRC)）が効かず、前のテストの module（前の vscode の stub に結び付いたもの）を使い回していた
export const SRC = process.env.CAA_SRC ? fs.realpathSync(path.resolve(process.env.CAA_SRC)) : path.join(REPO, 'src');
export const MOD = process.platform === 'darwin' ? 'Meta' : 'Control';

const dirs: string[] = [];
export function tmp(prefix: string): string {
    const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
    dirs.push(d);
    return d;
}
export function cleanupTmp(): void {
    for (const d of dirs.splice(0)) { try { fs.rmSync(d, { recursive: true, force: true }); } catch { /* noop */ } }
}
export function sleep(ms: number): Promise<void> { return new Promise((r) => setTimeout(r, ms)); }

/**
 * 本物の NotesEditorProvider を vscode の stub の上で起動する。
 * opts.webviewUri = webview の asWebviewUri の形（省略 = 'vscode-resource://' + fsPath。本番と同じ形 — https://file%2B.vscode-resource.vscode-cdn.net… —
 * にすると、editor.js の cleanImageSrc が画像の絶対パスへ戻せる。sidepanel-md-links-matrix.spec.ts）
 */
export function makeProviderHost(root: string, opts?: { webviewUri?: (fsPath: string) => string }): any {
    const D = { dispose: () => undefined };
    const uri = (p: string): any => ({
        fsPath: p, path: p, scheme: 'file', toString: () => pathToFileURL(p).href,
        with: (o: { path?: string }) => uri(o && typeof o.path === 'string' ? o.path : p),
    });
    // watcher は自分では動かない（ファイルを見張らない）。受け口だけ覚えておき、テストが h.fireWatcher で「VS Code がファイルの変更を知らせた」を起こせる
    // （spec 20261216-0102-mcp-remaining-parity MRP-AC-6 — 開いている画面に AI が書いたときの watcher の道）
    const watchers: Array<{ glob: string; on: Record<'change' | 'create' | 'delete', Array<(u: unknown) => unknown>> }> = [];
    const watcher = (pattern?: unknown) => {
        const w = { glob: typeof pattern === 'string' ? pattern : String((pattern as { pattern?: string } | undefined)?.pattern ?? ''), on: { change: [], create: [], delete: [] } as Record<'change' | 'create' | 'delete', Array<(u: unknown) => unknown>> };
        watchers.push(w);
        const add = (k: 'change' | 'create' | 'delete') => (cb: (u: unknown) => unknown) => { w.on[k].push(cb); return D; };
        return { onDidChange: add('change'), onDidCreate: add('create'), onDidDelete: add('delete'), dispose: () => undefined };
    };
    const commands = new Map<string, (...a: any[]) => any>();
    const h: any = { onMessage: null, out: [] as any[], notices: [] as string[], opened: [] as Array<{ cmd: string; args: unknown[] }> };
    /** glob（RelativePattern の pattern — 例 'outline.note'・'*.out'）の watcher に知らせる。知らせた受け口の数を返す */
    h.fireWatcher = (glob: string, kind: 'change' | 'create' | 'delete', fsPath: string): number => {
        let n = 0;
        for (const w of watchers) {
            if (w.glob !== glob) { continue; }
            for (const cb of w.on[kind]) { cb(uri(fsPath)); n++; }
        }
        return n;
    };
    const docs = new Map<string, any>();
    const webview = {
        html: '', options: {}, cspSource: 'vscode-resource:',
        asWebviewUri: (u: { fsPath: string }) => ({ fsPath: u.fsPath, toString: () => (opts && opts.webviewUri ? opts.webviewUri(u.fsPath) : 'vscode-resource://' + u.fsPath) }),
        postMessage: (m: any) => {
            if (m && m.type === 'notesFlushPendingSaves') {
                setTimeout(() => { void h.onMessage?.({ type: 'notesPendingSavesFlushed', requestId: m.requestId }); }, 10);
                return Promise.resolve(true);
            }
            h.out.push(JSON.parse(JSON.stringify(m)));
            return Promise.resolve(true);
        },
        onDidReceiveMessage: (cb: (m: any) => Promise<void>) => { h.onMessage = cb; return D; },
    };
    const panel = {
        webview, active: true, visible: true, viewColumn: 1, title: '',
        onDidDispose: () => D, onDidChangeViewState: () => D, reveal: () => undefined, dispose: () => undefined,
    };
    h.panel = panel;   // VS Code 単体の provider（resolveCustomTextEditor）に渡す panel（Notes は createWebviewPanel が同じものを返す）
    h.vscode = {
        Uri: {
            file: uri,
            joinPath: (b: { fsPath: string }, ...parts: string[]) => uri(path.join(b.fsPath, ...parts)),
            parse: (s: string) => uri(/^file:/i.test(s) ? fileURLToPath(s) : s),
        },
        workspace: {
            getConfiguration: () => ({ get: (_k: string, d?: unknown) => d, update: async () => undefined, has: () => false, inspect: () => undefined }),
            onDidChangeTextDocument: () => D, onDidChangeConfiguration: () => D, onDidSaveTextDocument: () => D,
            onDidOpenTextDocument: () => D, onDidCloseTextDocument: () => D,
            createFileSystemWatcher: watcher, getWorkspaceFolder: () => undefined, workspaceFolders: undefined, textDocuments: [],
            // TextDocument は中身をメモリに持つ（本番と同じく WorkspaceEdit → save で disk へ — NotesMdMainManager・SidePanelManager の保存の道）
            openTextDocument: async (u: { fsPath: string }) => {
                let d = docs.get(u.fsPath);
                if (!d) {
                    d = {
                        uri: u, fileName: u.fsPath, isClosed: false, isDirty: false,
                        _text: fs.existsSync(u.fsPath) ? fs.readFileSync(u.fsPath, 'utf8') : '',
                        get lineCount() { return String(this._text).split('\n').length; },
                        getText() { return this._text; },
                        positionAt: (n: number) => ({ line: 0, character: n }),
                        save: async () => { fs.writeFileSync(u.fsPath, d._text); return true; },
                    };
                    docs.set(u.fsPath, d);
                }
                return d;
            },
            applyEdit: async (edit: { edits?: Array<{ uri: { fsPath: string }; text: string }> }) => {
                for (const e of (edit && edit.edits) || []) {
                    const d = docs.get(e.uri.fsPath);
                    if (d) { d._text = e.text; } else { fs.writeFileSync(e.uri.fsPath, e.text); }
                }
                return true;
            },
            fs: {
                readFile: async (u: { fsPath: string }) => fs.readFileSync(u.fsPath),
                writeFile: async (u: { fsPath: string }, b: Uint8Array) => { fs.writeFileSync(u.fsPath, b); },
                delete: async () => { throw new Error('no trash in this test'); },
                stat: async (u: { fsPath: string }) => {
                    const st = fs.statSync(u.fsPath);
                    return { size: st.size, type: st.isDirectory() ? 2 : 1, mtime: st.mtimeMs, ctime: st.ctimeMs };
                },
            },
        },
        window: {
            showWarningMessage: (m: unknown) => { h.notices.push(String(m)); return Promise.resolve(undefined); },
            showErrorMessage: (m: unknown) => { h.notices.push(String(m)); return Promise.resolve(undefined); },
            showInformationMessage: (m: unknown) => { h.notices.push(String(m)); return Promise.resolve(undefined); },
            showOpenDialog: async () => undefined, showQuickPick: async () => undefined, showInputBox: async () => undefined,
            createWebviewPanel: () => panel,
            withProgress: async (_o: unknown, task: (p: unknown, t: unknown) => unknown) =>
                task({ report: () => undefined }, { isCancellationRequested: false, onCancellationRequested: () => D }),
            createOutputChannel: () => ({ appendLine: () => undefined, show: () => undefined, dispose: () => undefined }),
            registerCustomEditorProvider: () => D, activeTextEditor: undefined, tabGroups: { all: [] },
        },
        commands: {
            executeCommand: async (id: string, ...a: unknown[]) => {
                h.opened.push({ cmd: id, args: a });
                const f = commands.get(id);
                return f ? f(...a) : undefined;
            },
            registerCommand: (id: string, f: (...a: any[]) => any) => { commands.set(id, f); return D; },
        },
        env: {
            appName: 'Visual Studio Code', language: 'en', remoteName: undefined,
            clipboard: { writeText: async () => undefined, readText: async () => '' }, openExternal: async () => true,
        },
        RelativePattern: class { base: unknown; pattern: string; constructor(b: unknown, p: string) { this.base = b; this.pattern = p; } },
        Range: class { constructor(..._a: unknown[]) { /* stub */ } },
        Position: class { constructor(..._a: unknown[]) { /* stub */ } },
        WorkspaceEdit: class { edits: Array<{ uri: unknown; text: string }> = []; replace(u: unknown, _r: unknown, text: string): void { this.edits.push({ uri: u, text }); } insert(): void { /* stub */ } },
        EndOfLine: { LF: 1, CRLF: 2 },
        ViewColumn: { Active: -1, Beside: -2, One: 1, Two: 2 },
        EventEmitter: class { event = () => D; fire(): void { /* stub */ } dispose(): void { /* stub */ } },
        ProgressLocation: { Notification: 15 },
        ConfigurationTarget: { Global: 1, Workspace: 2 },
        Disposable: class { static from() { return D; } dispose(): void { /* stub */ } },
        ThemeIcon: class { id: string; constructor(id: string) { this.id = id; } },
        ThemeColor: class { /* stub */ }, TreeItem: class { /* stub */ },
        TreeItemCollapsibleState: { None: 0, Collapsed: 1, Expanded: 2 },
        QuickPickItemKind: { Separator: -1, Default: 0 },
        extensions: { getExtension: () => undefined },
    };
    const storage = path.join(root, '.storage');
    fs.mkdirSync(storage, { recursive: true });
    h.context = {
        extensionUri: uri(REPO), extensionPath: REPO, globalStorageUri: uri(storage),
        globalState: { get: (_k: string, d?: unknown) => d, update: async () => undefined, keys: () => [] },
        workspaceState: { get: (_k: string, d?: unknown) => d, update: async () => undefined },
        subscriptions: [],
    };
    // webview の HTML を組む module（拡張機能の media / out を読む）だけ stub（webview はテストの standalone-notes.html）
    const stubs: Record<string, unknown> = {
        './outlinerWebviewContent': {
            getOutlinerWebviewContent: () => '<html></html>', getBrokenOutlinerHtml: () => '<html></html>',
            classifyOutlinerContent: () => ({ kind: 'ok' }),
        },
        './webviewContent': { getWebviewContent: () => '<html></html>', getNonce: () => 'nonce' },
        './notesWebviewContent': { getNotesWebviewContent: () => '<html></html>' },
    };
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const Module = require('module');
    const origLoad = Module._load;
    const srcPrefix = path.resolve(SRC) + path.sep;
    const saved = new Map<string, unknown>();
    for (const k of Object.keys(require.cache)) { if (k.startsWith(srcPrefix)) { saved.set(k, require.cache[k]); delete require.cache[k]; } }
    Module._load = function (request: string, ...rest: unknown[]) {
        if (request === 'vscode') { return h.vscode; }
        if (Object.prototype.hasOwnProperty.call(stubs, request)) { return stubs[request]; }
        return origLoad.call(this, request, ...rest);
    };
    h.load = (abs: string) => {
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        const m = require(abs);
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        require(path.join(SRC, 'i18n', 'messages')).initLocale('en', 'en');
        return m;
    };
    h.dispose = () => {
        Module._load = origLoad;
        for (const k of Object.keys(require.cache)) { if (k.startsWith(srcPrefix)) { delete require.cache[k]; } }
        for (const [k, v] of saved) { require.cache[k] = v as any; }
    };
    return h;
}

/** テスト用 bridge の名前 → 本番の type（本番 notes-host-bridge.js と名前が違うものだけ） */
const MOCK_TYPE_TO_HOST: Record<string, string | null> = {
    openFile: 'notesOpenFile',
    openFileInTab: 'notesOpenFileInTab',
    moveItem: 'notesMoveItem',
    moveItems: 'notesMoveItems',
    notesMdLinkMdAsSubpageBatch: 'linkMdAsSubpageBatch',
    // 記録だけの message（host の受け口が無い）
    postDailyNotes: null,
    flushActiveWebview: null,
    closeSidePanelInWebview: null,
    editingStateChanged: null,
};

export interface NotesEnv {
    note: string;
    root: string;
    h: any;
    provider: any;
    /** provider と同じ module の NotesFileManager / 正典 */
    NotesFileManager: any;
    CM: any;
    /** pump が host に渡した message（type ごとに見る） */
    sent: any[];
    pump: (rounds?: number) => Promise<any[]>;
    /** host と同じ形のキャンバスのファイルが変わった知らせ（watcher の代わり） */
    canvasChanged: (filePath: string, deleted?: boolean) => Promise<void>;
    dispose: () => void;
}

/**
 * note を作り（setup が中身を書く — 台帳は NotesFileManager で）、provider で開き、webview を初期化する。open = 最初に開くファイル
 */
export async function bootNotes(page: Page, opts: { noteName?: string; setup: (note: string, NFM: any) => void; open?: (note: string) => string; viewport?: { width: number; height: number }; webviewUri?: (fsPath: string) => string }): Promise<NotesEnv> {
    const root = tmp('caa-ui-');
    const note = path.join(root, opts.noteName || 'Note');
    fs.mkdirSync(note, { recursive: true });
    const h = makeProviderHost(root, { webviewUri: opts.webviewUri });
    const { NotesFileManager } = h.load(path.join(SRC, 'shared', 'notes-file-manager'));
    const CM = h.load(path.join(SRC, 'shared', 'canvas-model.js'));
    opts.setup(note, NotesFileManager);
    const { NotesEditorProvider } = h.load(path.join(SRC, 'notesEditorProvider'));
    const provider = new NotesEditorProvider(h.context);
    // In-App リンクのコマンド（extension.ts の fractal.navigateInAppLink と同じ糊 — 正典 parseFractalLink で読み、開いている note なら
    // provider.navigateToLink へ。ほかの note はこのテストには無い）
    const { parseFractalLink } = h.load(path.join(SRC, 'shared', 'inapp-link-utils'));
    h.vscode.commands.registerCommand('fractal.navigateInAppLink', async (url: string) => {
        const parsed = parseFractalLink(url);
        if (!parsed || parsed.noteFolderName !== path.basename(note)) { h.notices.push('In-App link: not found ' + url); return; }
        await provider.navigateToLink(note, parsed);
    });
    await provider.openNotesFolder(note);
    expect(h.onMessage, 'the provider listens to its webview').toBeTruthy();

    const fm = new NotesFileManager(note);
    fm.loadStructure();
    await page.goto('/standalone-notes.html');
    await page.waitForFunction(() => (window as any).__testApi?.ready);
    const first = opts.open ? opts.open(note) : null;
    await page.evaluate(({ fileList, structure, folderName, history, first }) => {
        const w = window as any;
        const api = w.__testApi;
        api.initNotesPanel(fileList, first, structure, null, folderName);
        api.initTabManager({ syncFromHost: true, outlinerSidePanel: true });
        if (first) { api.tabManager.initFirstTab(first, /\.out$/i.test(first) ? 'out' : (/\.canvas$/i.test(first) ? 'canvas' : 'md'), ''); }
        // 本番 notesWebviewContent.ts と同じ Recent の < > と一覧（Back / Forward = 今のタブで開く — openInActiveTab）
        w.__notesHistoryPanel = w.__initNotesHistoryPanel({
            panelEl: document.getElementById('sidePanelHistory'),
            listEl: document.getElementById('sidePanelHistoryList'),
            toggleEl: document.getElementById('sidePanelHistoryToggle'),
            resizeHandleEl: document.getElementById('sidePanelHistoryResizeHandle'),
            backEl: document.getElementById('notesHistoryBack'),
            forwardEl: document.getElementById('notesHistoryForward'),
            bridge: {
                openFile: function (id: string, o: any) {
                    const kind = /\.out$/i.test(id) ? 'out' : (/\.canvas$/i.test(id) ? 'canvas' : 'md');
                    w.__notesTabManager.openInActiveTab(id, kind, o);
                },
                historyOpenFile: function (absPath: string, o: any) {
                    api.notesMessages.push({ type: 'historyOpenFile', filePath: absPath, noHistory: (o && o.noHistory) ? true : undefined });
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
            if (m && m.type === 'notesFileListChanged' && m.structure && w.__notesHistoryPanel) { w.__notesHistoryPanel.render(m.structure.history || []); }
        });
    }, { fileList: fm.listFiles(), structure: fm.getStructureForWebview(), folderName: path.basename(note), history: fm.getHistoryWithFreshTitles(), first });
    h.out.length = 0;   // 開いたときの message（HTML に埋め込む分）は使わない — webview は今ここで初期化した
    // テスト用の bridge は 2 つの列（notesMessages / messages）に積むが、本番はどれも 1 本の postMessage（積んだ順に host へ届く —
    // 例: notesImportCanvasIntoOut は outliner の保存 syncData を先に送る）。積んだ順の番号を付けて、pump がその順に host へ渡す
    await page.evaluate(() => {
        const api = (window as any).__testApi;
        let seq = 0;
        for (const arr of [api.notesMessages, api.messages]) {
            const orig = arr.push;
            arr.push = function (...items: any[]) {
                for (const it of items) { if (it && typeof it === 'object') { try { it.__seq = ++seq; } catch (e) { /* noop */ } } }
                return orig.apply(this, items);
            };
        }
    });

    const sent: any[] = [];
    let lastFileChangeId: number | null = null;
    async function deliver(r: any): Promise<void> {
        await page.evaluate((x) => {
            const w = window as any;
            w.__testApi.emitHostMessage(x);
            if (x && x.type === 'notesFileListChanged' && typeof w.__notesFileListHandler === 'function') {
                w.__notesFileListHandler(x.fileList, x.currentFile, x.structure, x.noteFolderName);
            }
        }, r);
    }
    async function pump(rounds = 16): Promise<any[]> {
        const handled: any[] = [];
        for (let round = 0; round < rounds; round++) {
            // outliner / md の保存待ち（debounce）を先に送らせる（本番は時間が経てば送る — テストは待たずに送らせる）
            const msgs: any[] = await page.evaluate(() => {
                const w = window as any;
                try { if (w.Outliner && w.Outliner.flushSync) { w.Outliner.flushSync(); } } catch (e) { /* noop */ }
                try {
                    const inst = w.__testApi.mdDispatcher && w.__testApi.mdDispatcher.getMdInstance ? w.__testApi.mdDispatcher.getMdInstance() : null;
                    if (inst && typeof inst.flushPendingSync === 'function') { inst.flushPendingSync(); }
                } catch (e) { /* noop */ }
                const api = w.__testApi;
                const all = api.notesMessages.splice(0).concat(api.messages.splice(0));
                all.sort((a: any, b: any) => ((a && a.__seq) || 0) - ((b && b.__seq) || 0));   // 積んだ順（本番の postMessage の順）
                return JSON.parse(JSON.stringify(all));
            });
            let didAny = false;
            for (const m of msgs) {
                if (!m || typeof m.type !== 'string') { continue; }
                const mapped = Object.prototype.hasOwnProperty.call(MOCK_TYPE_TO_HOST, m.type) ? MOCK_TYPE_TO_HOST[m.type] : m.type;
                if (!mapped) { continue; }
                const msg = Object.assign({}, m, { type: mapped });
                delete msg.__seq;
                // テスト用の md の bridge は fileChangeId を 0 で送る（本番 notesMarkdownHostBridge は updateData の fileChangeId を覚えて送る）
                if (mapped === 'notesSaveCurrentMd' && lastFileChangeId !== null) { msg.fileChangeId = lastFileChangeId; }
                handled.push(msg);
                sent.push(msg);
                didAny = true;
                await h.onMessage(msg);
            }
            // host の非同期の返事（setTimeout・await）を少し待つ
            await sleep(msgs.length ? 30 : 10);
            const out = h.out.splice(0);
            for (const r of out) {
                if (r && r.type === 'updateData' && r.fileChangeId !== undefined) { lastFileChangeId = r.fileChangeId; }
                await deliver(r);
            }
            if (!didAny && out.length === 0) { break; }
            await sleep(10);
        }
        return handled;
    }
    async function canvasChanged(filePath: string, deleted?: boolean): Promise<void> {
        await deliver(deleted ? { type: 'canvasFileChanged', filePath, deleted: true } : { type: 'canvasFileChanged', filePath });
        await pump();
    }
    const env: NotesEnv = {
        note, root, h, provider, NotesFileManager, CM, sent, pump, canvasChanged,
        dispose: () => { h.dispose(); },
    };
    if (first) {
        await page.evaluate((fp) => { (window as any).__testApi.notesMessages.push({ type: 'notesOpenFile', filePath: fp }); }, first);
        await pump();
    }
    return env;
}

/** 開いている md の editor（main）の要素 */
export const MAIN_MD = '.markdown-container .editor';
/** サイドパネルの md の editor */
export const SIDE_MD = '.side-panel .editor';

/** md の editor の今の md（本物の直列化） */
export async function mdOf(page: Page, which: 'main' | 'side' = 'main'): Promise<string> {
    return page.evaluate((w) => {
        const win = window as any;
        const insts = win.EditorInstance ? win.EditorInstance.instances : [];
        const el = document.querySelector(w === 'main' ? '.markdown-container .editor' : '.side-panel .editor');
        // 中の入れ物（サイドパネルの editor は main の container の中にもある — いちばん深い container の instance）
        const owners = insts.filter((i: any) => i.container && el && i.container.contains(el));
        const inst = owners.sort((a: any, b: any) => (a.container.contains(b.container) ? 1 : -1))[0];
        return inst && typeof inst._getMarkdown === 'function' ? inst._getMarkdown() : '';
    }, which);
}

/** ノートの台帳（disk） */
export function ledger(note: string): any {
    return JSON.parse(fs.readFileSync(path.join(note, 'outline.note'), 'utf8'));
}

/** note の直下のキャンバスの id（ファイル名） */
export function rootCanvases(note: string): string[] {
    return fs.readdirSync(note).filter((f) => /\.canvas$/i.test(f)).map((f) => f.replace(/\.canvas$/i, '')).sort();
}

/** .out の中身（disk） */
export function outData(p: string): any { return JSON.parse(fs.readFileSync(p, 'utf8')); }

/** 付箋 1 枚のキャンバスの中身（正典 canvas-model で作る） */
export function stickyCanvasText(CM: any, id: string, title: string, text: string): string {
    const c = CM.createCanvas({ id, title });
    CM.addItem(c, 'sticky', { x: 0, y: 0, text });
    return CM.serializeCanvas(c);
}
