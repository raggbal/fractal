/**
 * spec 20261207-0012-search-result-links SRL-AC-3 / spec 20261207-0011-canvas-round2 R2-AC-7（ツリーのコピー → キャンバス）— host 側
 *
 * SRL-AC-3: 検索結果の「ファイルをコピー」を md・アウトライナーに貼るとツリーからの貼り付けと同じ結果、キャンバスに貼るとリンクカード
 * R2-AC-7:  ツリーのコピー（検索結果の「ファイルをコピー」も同じ — D11）をキャンバスに Cmd+V するとリンクカード（md・.out・canvas・添付）
 *
 * 1) 正典 pasteTreeClipIntoCanvas（src/shared/notes-message-handler.ts）: 1 件ずつ台帳から引き直して In-App リンクにし、
 *    canvasInsertLinks 1 通で返す。フォルダ・台帳に無いもの・種類の合わないものは理由付きで飛ばす（集計 1 回）。実体は動かさない
 * 2) 本物の provider（NotesEditorProvider を vscode の stub の上で起動 — outliner-image-drop-host.spec.ts と同じ組み方）:
 *    pasteTreeClip の target kind 'canvas' が正典へ届く / md・アウトライナーはツリーの貼り付けのまま。貼る clipboard は本物の
 *    webview（standalone-notes.html）の検索結果の右クリック「ファイルをコピー」と、ツリーの行の Cmd+C から取る
 * 3) webview: キャンバスで Cmd+V（ツリーの clipboard）→ dispatcher が pasteTreeClip {kind:'canvas', filePath} を送り、host の
 *    canvasInsertLinks がリンクカードになって保存される（standalone-notes.html + 本物の handleNotesMessage）
 */
import { test, expect, Page } from '@playwright/test';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as url from 'url';

const ROOT = path.resolve(__dirname, '..', '..');
const SRC_PREFIX = path.join(ROOT, 'src') + path.sep;

type Msg = Record<string, any>;

function loadHost(): any {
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
        };
    } finally { Module._load = o; }
}
const H = loadHost();
// eslint-disable-next-line @typescript-eslint/no-var-requires
const L = require('../../src/shared/inapp-link-utils.js');

const tmpDirs: string[] = [];
function tmp(prefix: string): string {
    const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
    tmpDirs.push(d);
    return d;
}
test.afterEach(() => {
    for (const d of tmpDirs.splice(0)) { fs.rmSync(d, { recursive: true, force: true }); }
});

function listing(root: string): string[] {
    const out: string[] = [];
    const walk = (d: string) => {
        for (const e of fs.readdirSync(d, { withFileTypes: true })) {
            const p = path.join(d, e.name);
            if (e.isDirectory()) { walk(p); } else { out.push(path.relative(root, p)); }
        }
    };
    walk(root);
    return out.sort();
}
const ledgerOf = (note: string) => {
    const s = JSON.parse(fs.readFileSync(path.join(note, 'outline.note'), 'utf8'));
    return { items: s.items, rootIds: s.rootIds };
};

const node = (id: string, text: string) => ({
    id, parentId: null, children: [], text, tags: [], isPage: false, pageId: null, collapsed: false, checked: null,
    subtext: '', images: [], filePath: null,
});

/**
 * note: .out「ペンギン計画」（n1 / n2）・md「ペンギンメモ」（貼るもの）・md「書き場」（貼る先）・キャンバス「ペンギンボード」・
 * 添付「ペンギン資料.txt」・仮想フォルダ「箱」・folder link「外の箱」
 */
function makeNote(dir?: string) {
    const note = dir || tmp('srlh-note-');
    const fm = new H.NotesFileManager(note);
    fm.loadStructure();
    const mdPath: string = fm.createMarkdownFile('ペンギンメモ', null, null);
    fs.writeFileSync(mdPath, '# ペンギンメモ\n\nペンギンの観察\n');
    const targetMdPath: string = fm.createMarkdownFile('書き場', null, null);
    fs.writeFileSync(targetMdPath, '# 書き場\n\n最初の段落\n');
    const canvasPath: string = fm.createCanvasFile('ペンギンボード', null, null);
    const fileId: string = fm.registerTreeFile('ペンギン資料.txt', 'ペンギン資料.txt', null, 0, Buffer.from('ペンギンの資料\n'));
    const structure = fm.createFolder('箱', null, null);
    const folderId = Object.keys(structure.items).find((k) => structure.items[k].type === 'folder' && structure.items[k].title === '箱')!;
    const outside = tmp('srlh-outside-');
    const folderLinkId: string = fm.registerFolderLink(outside, null);
    // .out は最後に作る（ツリーの先頭 = provider が最初に開くファイル）
    const outPath: string = fm.createFile('ペンギン計画', null, null);
    const out = JSON.parse(fs.readFileSync(outPath, 'utf8'));
    out.rootIds = ['n1', 'n2'];
    out.nodes = { n1: node('n1', 'ペンギンの話'), n2: node('n2', 'おわり') };
    fs.writeFileSync(outPath, JSON.stringify(out, null, 2));
    fm.openFile(outPath);
    return {
        note, fm, outPath, mdPath, targetMdPath, canvasPath, folderName: path.basename(note),
        ids: {
            out: path.basename(outPath, '.out'), md: path.basename(mdPath, '.md'), target: path.basename(targetMdPath, '.md'),
            canvas: path.basename(canvasPath, '.canvas'), file: fileId, folder: folderId, folderLink: folderLinkId,
        },
    };
}
type Note = ReturnType<typeof makeNote>;

const batchDeps = (notified: Msg[]) => ({
    confirmLarge: async () => true, notifyLimitExceeded: () => { /* noop */ }, notifyOutcome: (o: Msg) => { notified.push(o); },
});

// ────────────────────────────────────────────
// 1) 正典 pasteTreeClipIntoCanvas
// ────────────────────────────────────────────

test('R2-AC-7 SRL-AC-3 canon: a tree clipboard pasted into a canvas becomes link cards (md / .out / canvas / attachment); folders and stale items are skipped with one summary; nothing moves or is copied', async () => {
    const n = makeNote();
    const before = { files: listing(n.note), ledger: ledgerOf(n.note) };
    for (const isCut of [false, true]) {   // cut でもリンクだけ（移さない — キャンバスが持つのはリンク）
        const posted: Msg[] = [];
        const notified: Msg[] = [];
        const items = H.mh.normalizeTreeClipItems([
            { kind: 'md', id: n.ids.md, filePath: n.mdPath, seq: 0 },
            { kind: 'out', id: n.ids.out, seq: 1 },
            { kind: 'folder', id: n.ids.folder, seq: 2 },          // 仮想フォルダ
            { kind: 'canvas', id: n.ids.canvas, seq: 3 },
            { kind: 'file', id: n.ids.file, seq: 4 },
            { kind: 'folder', id: n.ids.folderLink, seq: 5 },      // folder link
            { kind: 'md', id: 'gone', seq: 6 },                    // 台帳に無い（別の操作で消えた）
            { kind: 'canvas', id: n.ids.md, seq: 7 },              // 種類が台帳と合わない（clipboard は外から作れる）
            { kind: 'md', id: n.ids.md, filePath: '/elsewhere/x.md', seq: 8 },   // 同じリンクは 1 枚（filePath は信じない）
        ]);
        const r = await H.mh.pasteTreeClipIntoCanvas(n.fm, { postMessage: (m: Msg) => posted.push(m) }, items, n.canvasPath, batchDeps(notified));
        const f = n.folderName;
        const urls = [L.buildMdLink(f, n.ids.md), L.buildOutLink(f, n.ids.out), L.buildCanvasLink(f, n.ids.canvas), L.buildFileLink(f, n.ids.file)];
        expect(posted, 'isCut=' + isCut).toEqual([{ type: 'canvasInsertLinks', filePath: n.canvasPath, urls }]);
        expect(r.urls).toEqual(urls);
        // 集計は 1 回（フォルダ 2 件 = kind_unsupported / 台帳に無い・種類違い 2 件 = not_found）
        expect(notified.length).toBe(1);
        expect(notified[0]).toEqual({ succeeded: 5, failed: 0, skipped: 4, reasons: { kind_unsupported: 2, not_found: 2 } });
        // ファイル・台帳は 1 バイトも変わらない（複製しない・移さない — cut でも）
        expect(listing(n.note)).toEqual(before.files);
        expect(ledgerOf(n.note)).toEqual(before.ledger);
        // 作ったリンクは canvas の正典が開ける（parseFractalLink で元に戻る）
        expect(urls.map((u: string) => L.parseFractalLink(u))).toEqual([
            { noteFolderName: f, mdFileId: n.ids.md }, { noteFolderName: f, outFileId: n.ids.out },
            { noteFolderName: f, canvasId: n.ids.canvas }, { noteFolderName: f, fileId: n.ids.file },
        ]);
    }
    // リンクにできるものが 1 つも無ければ何も送らない（フォルダだけ）
    const posted: Msg[] = [];
    const notified: Msg[] = [];
    await H.mh.pasteTreeClipIntoCanvas(n.fm, { postMessage: (m: Msg) => posted.push(m) },
        H.mh.normalizeTreeClipItems([{ kind: 'folder', id: n.ids.folder }]), n.canvasPath, batchDeps(notified));
    expect(posted).toEqual([]);
    expect(notified).toEqual([{ succeeded: 0, failed: 0, skipped: 1, reasons: { kind_unsupported: 1 } }]);
});

// ────────────────────────────────────────────
// 2) 本物の provider（vscode の stub）
// ────────────────────────────────────────────

interface FakePanel { panel: any; posted: Msg[]; send(m: Msg): Promise<void>; dispose(): void }

function makeFakePanel(): FakePanel {
    const posted: Msg[] = [];
    const disposers: Array<() => void> = [];
    let onMessage: ((m: Msg) => unknown) | null = null;
    const D = { dispose: () => undefined };
    const webview = {
        html: '', options: {} as Record<string, unknown>, cspSource: 'vscode-resource:',
        asWebviewUri: (u: { fsPath: string }) => ({ fsPath: u.fsPath, toString: () => 'vscode-resource://' + u.fsPath }),
        postMessage: (m: Msg) => { posted.push(JSON.parse(JSON.stringify(m))); return Promise.resolve(true); },
        onDidReceiveMessage: (cb: (m: Msg) => unknown) => { onMessage = cb; return D; },
    };
    const panel = {
        webview, active: true, visible: true, viewColumn: 1, title: '',
        onDidDispose: (cb: () => void) => { disposers.push(cb); return D; },
        onDidChangeViewState: () => D,
        reveal: () => undefined,
        dispose: () => { while (disposers.length > 0) { try { disposers.shift()!(); } catch { /* 後片付けは続ける */ } } },
    };
    return {
        panel, posted,
        send: async (m: Msg) => {
            if (!onMessage) { throw new Error('webview の message handler が登録されていない'); }
            await onMessage(m);
        },
        dispose: () => panel.dispose(),
    };
}

function purgeSrc(): void {
    for (const k of Object.keys(require.cache)) { if (k.startsWith(SRC_PREFIX)) { delete require.cache[k]; } }
}

/** provider を vscode の stub で起動する（outliner-image-drop-host.spec.ts の makeHost と同じ組み方を、この test に要る分だけ） */
function makeHost() {
    const D = { dispose: () => undefined };
    const uri = (p: string) => ({ fsPath: p, path: p, scheme: 'file', toString: () => url.pathToFileURL(p).href });
    const watcher = () => ({ onDidChange: () => D, onDidCreate: () => D, onDidDelete: () => D, dispose: () => undefined });
    const h: any = { warnings: [] as string[], nextPanel: null as FakePanel | null, cleanups: [] as Array<() => void> };
    h.vscode = {
        Uri: {
            file: uri,
            joinPath: (b: { fsPath: string }, ...parts: string[]) => uri(path.join(b.fsPath, ...parts)),
            parse: (s: string) => uri(/^file:/i.test(s) ? url.fileURLToPath(s) : s),
        },
        workspace: {
            getConfiguration: () => ({ get: (_k: string, d?: unknown) => d, update: async () => undefined, has: () => false, inspect: () => undefined }),
            onDidChangeTextDocument: () => D, onDidChangeConfiguration: () => D, onDidSaveTextDocument: () => D,
            onDidOpenTextDocument: () => D, onDidCloseTextDocument: () => D,
            createFileSystemWatcher: watcher,
            getWorkspaceFolder: () => undefined, workspaceFolders: undefined,
            openTextDocument: async (u: { fsPath: string }) => ({
                uri: u, fileName: u.fsPath, isClosed: false, isDirty: false, lineCount: 1,
                getText: () => fs.readFileSync(u.fsPath, 'utf8'), save: async () => true,
            }),
            applyEdit: async () => true,
            fs: {
                readFile: async (u: { fsPath: string }) => fs.readFileSync(u.fsPath),
                writeFile: async (u: { fsPath: string }, b: Uint8Array) => { fs.writeFileSync(u.fsPath, b); },
                delete: async (u: { fsPath: string }, o?: { recursive?: boolean }) => { fs.rmSync(u.fsPath, { recursive: !!o?.recursive, force: true }); },
                stat: async (u: { fsPath: string }) => {
                    const st = fs.statSync(u.fsPath);
                    return { size: st.size, type: st.isDirectory() ? 2 : 1, mtime: st.mtimeMs, ctime: st.ctimeMs };
                },
            },
        },
        window: {
            showWarningMessage: (m: unknown) => { h.warnings.push(String(m)); return Promise.resolve(undefined); },
            showErrorMessage: () => Promise.resolve(undefined),
            showInformationMessage: () => Promise.resolve(undefined),
            showOpenDialog: async () => undefined,
            showQuickPick: async () => undefined,
            showInputBox: async () => undefined,
            createWebviewPanel: () => {
                if (!h.nextPanel) { throw new Error('nextPanel が無い'); }
                return h.nextPanel.panel;
            },
            withProgress: async (_o: unknown, task: (p: unknown, t: unknown) => unknown) =>
                task({ report: () => undefined }, { isCancellationRequested: false, onCancellationRequested: () => D }),
            createOutputChannel: () => ({ appendLine: () => undefined, show: () => undefined, dispose: () => undefined }),
            registerCustomEditorProvider: () => D,
            activeTextEditor: undefined,
            tabGroups: { all: [] },
        },
        commands: { executeCommand: async () => undefined, registerCommand: () => D },
        env: {
            appName: 'Visual Studio Code', language: 'en', remoteName: undefined,
            clipboard: { writeText: async () => undefined, readText: async () => '' }, openExternal: async () => true,
        },
        RelativePattern: class { base: unknown; pattern: string; constructor(b: unknown, p: string) { this.base = b; this.pattern = p; } },
        Range: class { constructor(..._a: unknown[]) { /* stub */ } },
        Position: class { constructor(..._a: unknown[]) { /* stub */ } },
        WorkspaceEdit: class { replace(): void { /* stub */ } insert(): void { /* stub */ } },
        EndOfLine: { LF: 1, CRLF: 2 },
        ViewColumn: { Active: -1, Beside: -2, One: 1, Two: 2 },
        EventEmitter: class { event = () => D; fire(): void { /* stub */ } dispose(): void { /* stub */ } },
        ProgressLocation: { Notification: 15 },
        ConfigurationTarget: { Global: 1, Workspace: 2 },
        Disposable: class { static from() { return D; } dispose(): void { /* stub */ } },
        ThemeIcon: class { /* stub */ }, ThemeColor: class { /* stub */ }, TreeItem: class { /* stub */ },
        TreeItemCollapsibleState: { None: 0, Collapsed: 1, Expanded: 2 },
        extensions: { getExtension: () => undefined },
    };
    h.context = {
        extensionUri: uri(ROOT), extensionPath: ROOT,
        globalStorageUri: uri(tmp('srlh-storage-')),
        globalState: { get: (_k: string, d?: unknown) => d, update: async () => undefined, keys: () => [] },
        workspaceState: { get: (_k: string, d?: unknown) => d, update: async () => undefined },
        subscriptions: [],
    };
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
    /** 本物の NotesEditorProvider でこの note を開く（webview の message はそのまま provider → handleNotesMessage → platform へ） */
    h.openNotes = async (note: string): Promise<FakePanel> => {
        const { NotesEditorProvider } = h.load('../../src/notesEditorProvider');
        // openNotesFolder は移行の判定を dynamic import で読む → 先に CJS の cache に載せておく（この note は新しい形 = 移行しない）
        h.load('../../src/shared/flat-migrate');
        const fp = makeFakePanel();
        h.nextPanel = fp;
        await new NotesEditorProvider(h.context).openNotesFolder(note);
        h.cleanups.push(() => fp.dispose());
        return fp;
    };
    h.dispose = () => {
        for (const f of h.cleanups.splice(0)) { try { f(); } catch { /* 後片付けは続ける */ } }
        Module._load = origLoad;
        purgeSrc();
    };
    return h;
}

test('R2-AC-7 SRL-AC-3 provider: pasteTreeClip with target kind canvas reaches the canon (link cards for md / .out / canvas / attachment, folders skipped once, nothing moves) — real NotesEditorProvider', async () => {
    const n = makeNote();
    const before = { files: listing(n.note), ledger: ledgerOf(n.note) };
    const h = makeHost();
    try {
        const fp = await h.openNotes(n.note);
        fp.posted.length = 0;
        await fp.send({
            type: 'pasteTreeClip',
            clip: {
                items: [
                    { kind: 'md', id: n.ids.md, filePath: n.mdPath, seq: 0 }, { kind: 'out', id: n.ids.out, filePath: null, seq: 1 },
                    { kind: 'canvas', id: n.ids.canvas, filePath: null, seq: 2 }, { kind: 'file', id: n.ids.file, filePath: null, seq: 3 },
                    { kind: 'folder', id: n.ids.folder, filePath: null, seq: 4 },
                ],
                isCut: false,
            },
            target: { kind: 'canvas', filePath: n.canvasPath },
        });
        const f = n.folderName;
        expect(fp.posted.filter((m) => m.type === 'canvasInsertLinks')).toEqual([{
            type: 'canvasInsertLinks', filePath: n.canvasPath,
            urls: [L.buildMdLink(f, n.ids.md), L.buildOutLink(f, n.ids.out), L.buildCanvasLink(f, n.ids.canvas), L.buildFileLink(f, n.ids.file)],
        }]);
        // md・outliner の経路（取り込み・複製・ツリーの描き直し）は通らない
        expect(fp.posted.map((m) => m.type).filter((t) => t !== 'canvasInsertLinks')).toEqual([]);
        // フォルダは集計の通知 1 回（batchDndSummary）
        expect(h.warnings.length).toBe(1);
        expect(h.warnings[0]).toMatch(/4/);
        expect(listing(n.note)).toEqual(before.files);
        expect(ledgerOf(n.note)).toEqual(before.ledger);
    } finally { h.dispose(); }
});

// ────────────────────────────────────────────
// 2') 検索結果の「ファイルをコピー」の clipboard（本物の webview）を、本物の provider で md・アウトライナーへ
// ────────────────────────────────────────────

/** standalone-notes.html にこの note のツリーを出し、本物の host の検索の結果を流す（検索 BOX → Enter → notesSearch） */
async function bootPanel(page: Page, n: Note): Promise<void> {
    await page.goto('/standalone-notes.html');
    await page.waitForFunction(() => (window as any).__testApi?.ready);
    await page.evaluate(({ fileList, cur, structure, folderName }) => {
        (window as any).__testApi.initNotesPanel(fileList, cur, structure, null, folderName);
    }, { fileList: n.fm.listFiles(), cur: n.outPath, structure: n.fm.getStructureForWebview(), folderName: n.folderName });
    await page.locator('#notesSearchInput').fill('ペンギン');
    await page.locator('#notesSearchInput').press('Enter');
    const fromHost: Msg[] = [];
    await H.mh.handleNotesMessage({ type: 'notesSearch', query: 'ペンギン', caseSensitive: false, wholeWord: false, useRegex: false, exts: null },
        n.fm, { postMessage: (m: unknown) => fromHost.push(JSON.parse(JSON.stringify(m))) }, { getAllNoteFolders: () => [n.note] });
    for (const m of fromHost) { await page.evaluate((x) => (window as any).__testApi.emitHostMessage(x), m); }
}

async function readClip(page: Page): Promise<{ meta: any; plain: string }> {
    await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).not.toBe('SENTINEL');
    const c: Record<string, string> = await page.evaluate(async () => {
        const out: Record<string, string> = {};
        for (const it of await navigator.clipboard.read()) {
            for (const t of ['text/plain', 'text/html']) { if (it.types.includes(t)) { out[t] = await (await it.getType(t)).text(); } }
        }
        return out;
    });
    const m = (c['text/html'] || '').match(/data-fractal-tree-clip="([^"]*)"/);
    return { meta: m ? JSON.parse(decodeURIComponent(m[1])) : null, plain: c['text/plain'] || '' };
}

/** 検索結果のファイル名の見出しを右クリック →「ファイルをコピー」 */
async function searchCopyFile(page: Page, title: string): Promise<{ meta: any; plain: string }> {
    await page.evaluate(() => navigator.clipboard.writeText('SENTINEL'));
    const esc = title.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    await page.locator('#notesSearchResults .file-panel-search-file-header').filter({ hasText: new RegExp('^M?' + esc + ' \\(\\d+\\)$') })
        .click({ button: 'right' });
    await page.locator('.file-panel-context-menu .file-panel-context-item', { hasText: /^Copy File$/ }).click();
    return readClip(page);
}

/** ツリーの行を選んで Cmd+C（W10 の clipboard） */
async function treeCopy(page: Page, id: string): Promise<{ meta: any; plain: string }> {
    await page.evaluate(() => navigator.clipboard.writeText('SENTINEL'));
    await page.locator('.file-panel-tab[data-tab="notes"]').click();
    await page.locator(`#notesFileList [data-item-id="${id}"]`).click();
    await page.keyboard.press('ControlOrMeta+c');
    const c = await readClip(page);
    await page.locator('.file-panel-tab[data-tab="results"]').click();
    return c;
}

/** 本物の provider で: 書き場（md）に md を・.out の n1 の後ろに添付を、clipboard の中身で貼る（ツリーからの貼り付けと同じ message） */
async function pasteIntoEditors(h: any, n: Note, mdClip: any, fileClip: any) {
    const fp: FakePanel = await h.openNotes(n.note);
    await fp.send({ type: 'notesOpenFile', filePath: n.targetMdPath });
    fp.posted.length = 0;
    await fp.send({ type: 'pasteTreeClip', clip: { items: mdClip.items, isCut: !!mdClip.isCut }, target: { kind: 'md', sidePanelFilePath: null } });
    const md = fp.posted.filter((m) => /^insert/.test(m.type));
    await fp.send({ type: 'notesOpenFile', filePath: n.outPath });
    fp.posted.length = 0;
    await fp.send({
        type: 'pasteTreeClip', clip: { items: fileClip.items, isCut: !!fileClip.isCut },
        target: { kind: 'outliner', outFileId: n.ids.out, targetNodeId: 'n1', position: 'after' },
    });
    const outliner = fp.posted.filter((m) => m.type === 'dropFilesResult');
    // 絶対パス（貼った md の宛先など）は note の場所を伏せて比べる（双子は場所だけが違う）
    return JSON.parse(JSON.stringify({ md, outliner, ledger: ledgerOf(n.note), files: listing(n.note) }).split(n.note).join('<note>'));
}

test('SRL-AC-3 search "Copy File" pasted into md / outliner gives the same result as the tree paste (clipboard from the real webview, paste through the real NotesEditorProvider)', async ({ page }) => {
    const a = makeNote();
    const bDir = tmp('srlh-twin-');
    fs.cpSync(a.note, bDir, { recursive: true });   // 同じ id の双子（片方に検索結果の clipboard・もう片方にツリーの clipboard を貼る）
    const b = { ...a, note: bDir, fm: new H.NotesFileManager(bDir), outPath: path.join(bDir, path.basename(a.outPath)),
        mdPath: path.join(bDir, path.basename(a.mdPath)), targetMdPath: path.join(bDir, path.basename(a.targetMdPath)),
        canvasPath: path.join(bDir, path.basename(a.canvasPath)), folderName: path.basename(bDir) };
    b.fm.loadStructure();

    await bootPanel(page, a);
    const sMd = await searchCopyFile(page, 'ペンギンメモ');
    const sFile = await searchCopyFile(page, 'ペンギン資料.txt');
    const tMd = await treeCopy(page, a.ids.md);
    const tFile = await treeCopy(page, a.ids.file);
    // 検索結果の「ファイルをコピー」= ツリーの行の Cmd+C（1 回のコピーの印 copyId だけが違う）
    expect({ ...sMd.meta, copyId: '' }).toEqual({ ...tMd.meta, copyId: '' });
    expect({ ...sFile.meta, copyId: '' }).toEqual({ ...tFile.meta, copyId: '' });
    expect(sMd.meta.items.map((it: Msg) => [it.kind, it.id])).toEqual([['md', a.ids.md]]);
    expect(sFile.meta.items.map((it: Msg) => [it.kind, it.id])).toEqual([['file', a.ids.file]]);

    const h = makeHost();
    try {
        const ra = await pasteIntoEditors(h, a, sMd.meta, sFile.meta);
        const rb = await pasteIntoEditors(h, b, tMd.meta, tFile.meta);
        // ツリーからの貼り付けと同じ結果（同じ id の双子なので、貼った結果も 1 文字まで同じ）
        expect(ra).toEqual(rb);
        // その結果はツリーの貼り付けの意味（cmd+c = 複製）: md には複製した md の subpage リンク・アウトライナーには複製した添付の 📎。
        // 元の md・添付はツリーに残る
        expect(ra.md.map((m: Msg) => [m.type, m.title, m.markdownPath])).toEqual([['insertSubpageLink', 'ペンギンメモ', a.ids.md + '-1.md']]);
        expect(ra.outliner.map((m: Msg) => [m.targetNodeId, m.position, m.results])).toEqual([
            // 題は右クリックの Duplicate と同じ付け方（今までどおり）
            ['n1', 'after', [{ kind: 'file', ok: true, title: 'ペンギン資料.txt-1', filePath: 'files/ペンギン資料-1.txt' }]],
        ]);
        expect(Object.keys(ra.ledger.items)).toEqual(expect.arrayContaining([a.ids.md, a.ids.file]));
        expect(ra.files).toEqual(expect.arrayContaining([path.basename(a.mdPath), 'files/ペンギン資料.txt', 'files/ペンギン資料-1.txt']));

        // キャンバスへ = リンクカード（同じ clipboard。複製しない）
        const fp: FakePanel = await h.openNotes(a.note);
        const filesBefore = listing(a.note);
        fp.posted.length = 0;
        await fp.send({ type: 'pasteTreeClip', clip: { items: sMd.meta.items.concat(sFile.meta.items), isCut: false }, target: { kind: 'canvas', filePath: a.canvasPath } });
        expect(fp.posted).toEqual([{
            type: 'canvasInsertLinks', filePath: a.canvasPath,
            urls: [L.buildMdLink(a.folderName, a.ids.md), L.buildFileLink(a.folderName, a.ids.file)],
        }]);
        expect(listing(a.note)).toEqual(filesBefore);
    } finally { h.dispose(); }
});

// ────────────────────────────────────────────
// 3) webview: キャンバスの Cmd+V（ツリーの clipboard）
// ────────────────────────────────────────────

test('R2-AC-7 SRL-AC-3 webview: Cmd+V of the tree clipboard (and of the search result "Copy File") on a canvas asks the host and places link cards; the text/plain paths are not turned into stickies or file cards', async ({ page }) => {
    const n = makeNote();
    const fromHost: Msg[] = [];
    const sender = { postMessage: (m: unknown) => { fromHost.push(JSON.parse(JSON.stringify(m))); } };
    const platform: any = {
        openExternalLink: () => { /* noop */ }, savePanelCollapsed: () => { /* noop */ }, saveLastOpenedFile: () => { /* noop */ },
        mdMainClosed: () => { /* noop */ }, getAllNoteFolders: () => [n.note], showInformationMessage: () => { /* noop */ },
        // 本番 notesEditorProvider の pasteTreeClip の canvas の枝と同じ呼び方（その配線は上の provider の test が見る）
        pasteTreeClip: async (clip: any, target: any, senderRef: any) => {
            const items = H.mh.normalizeTreeClipItems((clip || {}).items);
            if (!items.length || !target || target.kind !== 'canvas') { return; }
            await H.mh.pasteTreeClipIntoCanvas(n.fm, senderRef, items, String(target.filePath || ''), batchDeps([]));
        },
    };
    await bootPanel(page, n);
    await page.evaluate(() => { const a = (window as any).__testApi; a.notesMessages.length = 0; a.messages.length = 0; });
    async function pump(): Promise<Msg[]> {
        const handled: Msg[] = [];
        for (let round = 0; round < 10; round++) {
            const msgs: Msg[] = await page.evaluate(() => {
                const api = (window as any).__testApi;
                const opens: any[] = [];
                for (let i = api.messages.length - 1; i >= 0; i--) {
                    if (api.messages[i] && api.messages[i].type === 'notesOpenFile') { opens.unshift(api.messages.splice(i, 1)[0]); }
                }
                return api.notesMessages.splice(0).concat(opens);
            });
            if (msgs.length === 0) { break; }
            for (const m of msgs) {
                const msg = m.type === 'openFile' ? { type: 'notesOpenFile', filePath: m.filePath } : m;
                handled.push(msg);
                await H.mh.handleNotesMessage(msg, n.fm, sender, platform);
            }
            for (const r of fromHost.splice(0)) { await page.evaluate((x) => (window as any).__testApi.emitHostMessage(x), r); }
        }
        return handled;
    }
    // ツリーの行から開く（clipboard を取るのはその後 — 開く click でツリーの選択が変わるため）
    await page.locator('.file-panel-tab[data-tab="notes"]').click();
    await page.locator(`#notesFileList [data-item-id="${n.ids.canvas}"]`).click();
    await pump();
    await expect(page.locator('.canvas-container .canvas-root')).toBeVisible();
    await page.locator('.file-panel-tab[data-tab="results"]').click();

    /** canvas の root に、今の clipboard（text/plain + text/html）の paste を送る（canvas-paste-link.spec.ts と同じ — 本番は Cmd+V） */
    async function pasteClipboardOnCanvas(): Promise<void> {
        await page.evaluate(async () => {
            const dt = new DataTransfer();
            for (const it of await navigator.clipboard.read()) {
                for (const t of ['text/plain', 'text/html']) { if (it.types.includes(t)) { dt.setData(t, await (await it.getType(t)).text()); } }
            }
            const root = document.querySelector('.canvas-container .canvas-root') as HTMLElement;
            root.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
        });
    }
    const f = n.folderName;
    // 1) ツリーの行の Cmd+C（.out）→ canvas で Cmd+V
    await treeCopy(page, n.ids.out);
    await page.evaluate(() => { const a = (window as any).__testApi; a.notesMessages.length = 0; });
    await pasteClipboardOnCanvas();
    let handled = await pump();
    expect(handled.filter((m) => m.type === 'pasteTreeClip').map((m) => [m.target, m.clip.items.map((it: Msg) => [it.kind, it.id])])).toEqual([
        [{ kind: 'canvas', filePath: n.canvasPath }, [['out', n.ids.out]]],
    ]);
    // text/plain（ツリーの clipboard のパス）を host のパスの解決に回さない（付箋・ファイルのカードにしない）
    expect(handled.some((m) => m.type === 'notesResolveCanvasPastePaths')).toBe(false);
    // 2) 検索結果の「ファイルをコピー」（添付）→ canvas で Cmd+V
    await searchCopyFile(page, 'ペンギン資料.txt');
    await pasteClipboardOnCanvas();
    handled = await pump();
    expect(handled.filter((m) => m.type === 'pasteTreeClip').map((m) => m.target)).toEqual([{ kind: 'canvas', filePath: n.canvasPath }]);
    const cards = page.locator('.canvas-container .canvas-item').filter({ has: page.locator('.canvas-link-title') });
    await expect(cards).toHaveCount(2);
    await expect(cards.filter({ has: page.locator('.canvas-link-title', { hasText: 'ペンギン計画' }) })).toHaveCount(1);
    await expect(cards.filter({ has: page.locator('.canvas-link-title', { hasText: 'ペンギン資料.txt' }) })).toHaveCount(1);
    await expect(page.locator('.canvas-container .canvas-item--sticky')).toHaveCount(0);
    // 保存された canvas はリンクだけ（ファイルのカード・files/ への写しは無い）
    await expect.poll(async () => {
        await pump();
        const c = JSON.parse(fs.readFileSync(n.canvasPath, 'utf8'));
        return c.items.map((it: Msg) => [it.type, it.link]);
    }).toEqual([['link', L.buildOutLink(f, n.ids.out)], ['link', L.buildFileLink(f, n.ids.file)]]);
    expect(fs.readdirSync(path.join(n.note, 'files')).sort()).toEqual(['ペンギン資料.txt']);
});
