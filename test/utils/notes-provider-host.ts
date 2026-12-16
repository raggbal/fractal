/**
 * notes-provider-host — 本物の NotesEditorProvider を偽の vscode・偽の context で開く unit の harness（spec 20261214-0000-gdrive-sync GDS-AC-3）
 *
 * test/unit/s3-auto-sync.spec.ts・gdrive-sync.spec.ts の harness と同じ形（偽の panel・偽の設定・SecretStorage と同じ口の secrets）に、
 * ダイアログの答え（モーダルの確かめ・quick pick・フォルダの選択・入力欄）を試験が決められる口を足したもの。src の module は読み込む前と
 * 片付けで require.cache から外す（試験ごとに新しい provider）。本物の vscode・Google・AWS には出ない。
 */
import * as fs from 'fs';
import * as path from 'path';
import * as url from 'url';

const ROOT = path.resolve(__dirname, '../..');
const SRC_PREFIX = path.join(ROOT, 'src') + path.sep;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Msg = Record<string, any>;

export function purgeSrc(): void {
    for (const k of Object.keys(require.cache)) { if (k.startsWith(SRC_PREFIX)) { delete require.cache[k]; } }
}

/** 偽の panel（webview の message を送る・受ける） */
export function makeFakePanel() {
    const posted: Msg[] = [];
    const disposers: Array<() => void> = [];
    let onMessage: ((m: Msg) => unknown) | null = null;
    const D = { dispose: () => undefined };
    const webview = {
        html: '', options: {} as Record<string, unknown>, cspSource: 'vscode-resource:',
        asWebviewUri: (u: { fsPath: string }) => ({ fsPath: u.fsPath, toString: () => 'vscode-resource://' + u.fsPath }),
        postMessage: (m: Msg) => {
            posted.push(JSON.parse(JSON.stringify(m)));
            // 本物の webview と同じく、保存待ちの書き出しの頼み（notesFlushPendingSaves）には返事をする（保存待ちは無い — host の分だけ）
            if (m && m.type === 'notesFlushPendingSaves' && onMessage) {
                const reply = { type: 'notesPendingSavesFlushed', requestId: m.requestId };
                setImmediate(() => { if (onMessage) { void onMessage(reply); } });
            }
            return Promise.resolve(true);
        },
        onDidReceiveMessage: (cb: (m: Msg) => unknown) => { onMessage = cb; return D; },
    };
    const panel = {
        webview, active: true, visible: true, viewColumn: 1, title: '',
        onDidDispose: (cb: () => void) => { disposers.push(cb); return D; },
        onDidChangeViewState: () => D, reveal: () => undefined,
        dispose: () => { while (disposers.length > 0) { try { disposers.shift()!(); } catch { /* 後片付けは続ける */ } } },
    };
    return {
        panel, posted,
        send: async (m: Msg) => { if (!onMessage) { throw new Error('webview の message handler が無い'); } await onMessage(m); },
        dispose: () => panel.dispose(),
    };
}
export type FakePanel = ReturnType<typeof makeFakePanel>;

/** ダイアログの答え（無ければ閉じた = undefined） */
export interface DialogAnswers {
    /** showWarningMessage / showInformationMessage / showErrorMessage（items = ボタン） */
    message?: (level: 'warning' | 'info' | 'error', text: string, options: Msg | undefined, items: string[]) => string | undefined;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    quickPick?: (items: any[], options: Msg | undefined) => any;
    openDialog?: (options: Msg | undefined) => string | undefined;
    inputBox?: (options: Msg | undefined) => string | undefined;
    /**
     * spec 20261216-0102-mcp-remaining-parity D9: この PC から初めて送る行き先の確かめ（モーダル・ボタン「送る」1 つ — 手動の同期・すべて同期）に
     * いつも同じに答える（true = 送る / false = 閉じる）。決めなければ message の答え（無ければ閉じる）。確かめそのものを試さない試験が使う
     */
    firstSend?: boolean;
}

export interface ShownMessage {
    level: 'warning' | 'info' | 'error';
    text: string;
    options: Msg | undefined;
    items: string[];
}

/** D9 の確かめのボタン（読み込んだ provider と同じ i18n の文 — h.load が言語をそろえる） */
function firstSendButton(): string | null {
    try {
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        return require('../../src/i18n/messages').t('syncFirstSendButton');
    } catch {
        return null;
    }
}

/** 偽の vscode（設定は config・SecretStorage は secrets）と偽の context */
export function makeProviderHost(config: Record<string, unknown>, trashDir: string, storageDir: string) {
    const D = { dispose: () => undefined };
    const uri = (p: string) => ({ fsPath: p, path: p, scheme: 'file', toString: () => url.pathToFileURL(p).href });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const h: any = {
        messages: [] as ShownMessage[],
        quickPicks: [] as Msg[],
        commands: [] as unknown[][],
        nextPanels: [] as FakePanel[],
        opened: [] as string[],
        cleanups: [] as Array<() => void>,
        answers: {} as DialogAnswers,
    };
    const say = (level: 'warning' | 'info' | 'error') => (m: unknown, ...rest: unknown[]) => {
        const options = rest.length > 0 && rest[0] && typeof rest[0] === 'object' && !Array.isArray(rest[0]) ? rest[0] as Msg : undefined;
        const items = (options ? rest.slice(1) : rest).map((x) => String(x));
        const shown: ShownMessage = { level, text: String(m), options, items };
        h.messages.push(shown);
        if (h.answers.firstSend !== undefined && options && options.modal && items.length === 1 && items[0] === firstSendButton()) {
            return Promise.resolve(h.answers.firstSend ? items[0] : undefined);
        }
        return Promise.resolve(h.answers.message ? h.answers.message(level, shown.text, options, items) : undefined);
    };
    class Emitter<T> {
        private readonly ls: Array<(e: T) => void> = [];
        event = (l: (e: T) => void) => { this.ls.push(l); return D; };
        fire(e: T): void { for (const l of this.ls.slice()) l(e); }
        dispose(): void { this.ls.length = 0; }
    }
    h.vscode = {
        Uri: { file: uri, joinPath: (b: { fsPath: string }, ...parts: string[]) => uri(path.join(b.fsPath, ...parts)), parse: (s: string) => ({ toString: () => s }) },
        workspace: {
            getConfiguration: () => ({ get: (k: string, d?: unknown) => (Object.prototype.hasOwnProperty.call(config, k) ? config[k] : d), update: async () => undefined, has: () => false, inspect: () => undefined }),
            onDidChangeTextDocument: () => D, onDidChangeConfiguration: () => D, onDidSaveTextDocument: () => D, onDidOpenTextDocument: () => D, onDidCloseTextDocument: () => D,
            createFileSystemWatcher: () => ({ onDidChange: () => D, onDidCreate: () => D, onDidDelete: () => D, dispose: () => undefined }),
            getWorkspaceFolder: () => undefined, workspaceFolders: undefined, textDocuments: [] as unknown[],
            openTextDocument: async (u: { fsPath: string }) => ({ uri: u, fileName: u.fsPath, isClosed: false, isDirty: false, lineCount: 1, getText: () => fs.readFileSync(u.fsPath, 'utf8'), save: async () => true }),
            applyEdit: async () => true,
            fs: {
                readFile: async (u: { fsPath: string }) => fs.readFileSync(u.fsPath),
                writeFile: async (u: { fsPath: string }, b: Uint8Array) => { fs.writeFileSync(u.fsPath, b); },
                delete: async (u: { fsPath: string }) => { fs.renameSync(u.fsPath, path.join(trashDir, `${Date.now()}-${Math.random().toString(36).slice(2)}-${path.basename(u.fsPath)}`)); },
                stat: async (u: { fsPath: string }) => { const st = fs.statSync(u.fsPath); return { size: st.size, type: st.isDirectory() ? 2 : 1, mtime: st.mtimeMs, ctime: st.ctimeMs }; },
            },
        },
        window: {
            showWarningMessage: say('warning'), showErrorMessage: say('error'), showInformationMessage: say('info'),
            showOpenDialog: async (o?: Msg) => {
                const p = h.answers.openDialog ? h.answers.openDialog(o) : undefined;
                return p === undefined ? undefined : [uri(p)];
            },
            showQuickPick: async (items: unknown, o?: Msg) => {
                const list = await Promise.resolve(items) as unknown[];
                h.quickPicks.push({ items: list, options: o });
                return h.answers.quickPick ? h.answers.quickPick(list, o) : undefined;
            },
            showInputBox: async (o?: Msg) => {
                const v = h.answers.inputBox ? h.answers.inputBox(o) : undefined;
                if (v !== undefined && o && typeof o.validateInput === 'function' && o.validateInput(v)) { return undefined; }
                return v;
            },
            createWebviewPanel: () => {
                const p = h.nextPanels.shift();
                if (!p) { throw new Error('nextPanels が空'); }
                return p.panel;
            },
            withProgress: async (_o: unknown, task: (p: unknown, tk: unknown) => unknown) => task({ report: () => undefined }, { isCancellationRequested: false, onCancellationRequested: () => D }),
            createOutputChannel: () => ({ appendLine: () => undefined, show: () => undefined, dispose: () => undefined }),
            registerCustomEditorProvider: () => D, activeTextEditor: undefined, tabGroups: { all: [] },
        },
        commands: { executeCommand: async (...a: unknown[]) => { h.commands.push(a); return undefined; }, registerCommand: () => D },
        env: { appName: 'Visual Studio Code', language: 'en', remoteName: undefined, clipboard: { writeText: async () => undefined, readText: async () => '' }, openExternal: async (u: { toString(): string }) => { h.opened.push(u.toString()); return true; } },
        RelativePattern: class { constructor(public base: unknown, public pattern: string) { /* stub */ } },
        Range: class { constructor(..._a: unknown[]) { /* stub */ } },
        Position: class { constructor(..._a: unknown[]) { /* stub */ } },
        WorkspaceEdit: class { replace(): void { /* stub */ } insert(): void { /* stub */ } },
        EndOfLine: { LF: 1, CRLF: 2 },
        ViewColumn: { Active: -1, Beside: -2, One: 1, Two: 2 },
        EventEmitter: Emitter,
        ProgressLocation: { Notification: 15 },
        ConfigurationTarget: { Global: 1, Workspace: 2 },
        Disposable: class { static from() { return D; } dispose(): void { /* stub */ } },
        ThemeIcon: class { constructor(public id: string) { /* stub */ } }, ThemeColor: class { /* stub */ }, TreeItem: class { /* stub */ },
        TreeItemCollapsibleState: { None: 0, Collapsed: 1, Expanded: 2 },
        QuickPickItemKind: { Separator: -1, Default: 0 },
        extensions: { getExtension: () => undefined },
    };
    const secretMap = new Map<string, string>();
    h.secretMap = secretMap;
    h.context = {
        extensionUri: uri(ROOT), extensionPath: ROOT, globalStorageUri: uri(storageDir),
        globalState: { get: (_k: string, d?: unknown) => d, update: async () => undefined, keys: () => [] },
        workspaceState: { get: (_k: string, d?: unknown) => d, update: async () => undefined },
        secrets: { get: async (k: string) => secretMap.get(k), store: async (k: string, v: string) => { secretMap.set(k, v); }, delete: async (k: string) => { secretMap.delete(k); }, onDidChange: () => D },
        subscriptions: [] as Array<{ dispose(): void }>,
    };
    const stubs: Record<string, unknown> = {
        './outlinerWebviewContent': { getOutlinerWebviewContent: () => '<html></html>', getBrokenOutlinerHtml: () => '<html></html>', classifyOutlinerContent: () => ({ kind: 'ok' }) },
        './webviewContent': { getWebviewContent: () => '<html></html>', getNonce: () => 'nonce' },
        './notesWebviewContent': { getNotesWebviewContent: () => '<html></html>' },
    };
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const Module = require('module');
    const origLoad = Module._load;
    purgeSrc();
    Module._load = function (request: string, ...rest: unknown[]) {
        if (request === 'vscode') { return h.vscode; }
        if (Object.prototype.hasOwnProperty.call(stubs, request)) { return stubs[request]; }
        return origLoad.call(this, request, ...rest);
    };
    h.load = (rel: string) => {
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        const m = require(rel);
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        require('../../src/i18n/messages').initLocale('en', 'en');
        return m;
    };
    /** 次に開く note の panel（openNotesFolder が使う） */
    h.queuePanel = (): FakePanel => {
        const p = makeFakePanel();
        h.nextPanels.push(p);
        h.cleanups.push(() => p.dispose());
        return p;
    };
    h.dispose = () => {
        for (const f of h.cleanups.splice(0)) { try { f(); } catch { /* 後片付けは続ける */ } }
        for (const d of h.context.subscriptions.splice(0)) { try { d.dispose(); } catch { /* 後片付けは続ける */ } }
        Module._load = origLoad;
        purgeSrc();
    };
    return h;
}
