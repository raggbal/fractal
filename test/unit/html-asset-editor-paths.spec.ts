/**
 * spec 20261119-1746-html-asset-import — provider の配線（outlinerProvider / notesEditorProvider / editorProvider の cell）
 *
 * 本番の provider を vscode の stub の上で起動し（OutlinerProvider.resolveCustomTextEditor・
 * AnyMarkdownEditorProvider.resolveCustomTextEditor・NotesEditorProvider.openNotesFolder）、webview から届く message を
 * そのまま handler に渡す。Notes は handleNotesMessage が受け取る platform（provider が組む実体）をそのまま呼ぶ
 * （message → platform の振り分けは notes-message-handler 側の領分）。webview の HTML を組む module だけは stub
 * （拡張機能の media を読むため）。通知は stub の showWarningMessage に届いた文言（en）で数える。
 *
 * AC-3: Import any files...（A6）・エクスプローラーの D&D（A3）・フォルダの D&D / Import folder（A4 / A5 / A7 — 画像は
 *       outliner の images/）・md エディタへのエクスプローラーの D&D（M2）とフォルダ（M3）で、HTML の参照先がそろい、
 *       取り込んだ HTML から解決できる。外を指す参照は運ばず URL も元のまま、案内は 1 回
 * AC-4: Import .md files...（A8）・md エディタへの md の D&D（M2）で、md のフォルダの中の画像と 📎 と subpage が入り、外は入らない
 * AC-8: 中身だけ届く D&D（outliner の A1・md エディタの M1）は本体だけ入れ、ローカル参照のある HTML・md があれば
 *       drop ぶんまとめて件数入りの案内が 1 回。参照の無いものでは出ない
 * AC-5（provider の配線）: md のリンクの Duplicate・md の貼り付け・outliner の node の貼り付け・Move to Other Note で、
 *       運んだ HTML の結果を 1 回知らせる。outliner へ貼った HTML の画像は outliner の images/
 */
import { test, expect } from '@playwright/test';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as url from 'url';

const ROOT = path.resolve(__dirname, '..', '..');
const SRC_PREFIX = path.join(ROOT, 'src') + path.sep;

// eslint-disable-next-line @typescript-eslint/no-var-requires
const refsLib = require('../../src/shared/html-asset-refs');
// eslint-disable-next-line @typescript-eslint/no-var-requires
const mdLinkParser = require('../../src/shared/markdown-link-parser');

type Msg = Record<string, any>;

// ────────────────────────────────────────────
// fixture（html-asset-import-paths.spec.ts と同じ形）
// ────────────────────────────────────────────

/** 一時フォルダ（realpath。macOS の /var → /private/var で比較がずれないように） */
function tmp(prefix: string): string {
    return fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
}
function put(p: string, content: string | Buffer): void {
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, content);
}
function read(p: string): string { return fs.readFileSync(p, 'utf8'); }
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** queueHtmlAssetResults / queueDropWithoutPath（400ms でまとめる）が出し終わるまで */
const QUEUE_WAIT_MS = 650;

/** dir の下のファイルの一覧（'/' 区切りの相対パス・名前順） */
function listFiles(dir: string): string[] {
    const out: string[] = [];
    const walk = (d: string): void => {
        if (!fs.existsSync(d)) { return; }
        for (const e of fs.readdirSync(d, { withFileTypes: true })) {
            const p = path.join(d, e.name);
            if (e.isDirectory()) { walk(p); } else { out.push(path.relative(dir, p).split(path.sep).join('/')); }
        }
    };
    walk(dir);
    return out.sort();
}
function isInside(abs: string, dir: string): boolean {
    const rel = path.relative(dir, abs);
    return !!rel && !rel.startsWith('..') && !path.isAbsolute(rel);
}

/** HTML・CSS の 1 ファイルのローカル参照（書いてある URL と、それを解決した絶対パス） */
function localRefsOf(fileAbs: string): Array<{ raw: string; abs: string }> {
    const text = fs.readFileSync(fileAbs).toString('latin1');
    const refs = /\.css$/i.test(fileAbs) ? refsLib.scanCssRefs(text) : refsLib.scanHtmlRefs(text).refs;
    const out: Array<{ raw: string; abs: string }> = [];
    for (const r of refs) {
        const inAttr = !(r.kind === 'css-url' || r.kind === 'css-import') || r.attr === 'style';
        const u = inAttr ? refsLib.decodeEntities(r.raw) : r.raw;
        if (!refsLib.isLocalRef(u)) { continue; }
        const p = refsLib.splitRefSuffix(String(u).trim().replace(/\\/g, '/')).path;
        let abs: string;
        if (/^file:/i.test(p)) {
            abs = url.fileURLToPath(p);
        } else {
            let dec = p;
            try { dec = decodeURIComponent(p); } catch { /* そのまま */ }
            abs = path.isAbsolute(dec) ? dec : path.resolve(path.dirname(fileAbs), dec);
        }
        out.push({ raw: r.raw, abs });
    }
    return out;
}

/**
 * 運んだ HTML（とそこからたどれる HTML・CSS）のローカル URL が、すべて `within` の中の実在のファイルを指す。
 * keep = 書き換えずに元のまま残るはずの URL（D2 の外を指す参照）。残っていることも確かめる。
 */
function assertHtmlResolves(htmlAbs: string, opts: { within: string; keep?: string[] }): void {
    const keep = new Set(opts.keep || []);
    const keptSeen = new Set<string>();
    const seen = new Set<string>();
    const queue = [htmlAbs];
    let refs = 0;
    while (queue.length > 0) {
        const f = queue.shift()!;
        if (seen.has(f)) { continue; }
        seen.add(f);
        for (const r of localRefsOf(f)) {
            if (keep.has(r.raw)) { keptSeen.add(r.raw); continue; }
            refs++;
            expect(fs.existsSync(r.abs), `${path.basename(f)} の ${r.raw} → ${r.abs} が無い（リンク切れ）`).toBe(true);
            expect(isInside(r.abs, opts.within), `${path.basename(f)} の ${r.raw} が取り込み先の外（${r.abs}）を指している`).toBe(true);
            if (/\.(html?|css)$/i.test(r.abs)) { queue.push(r.abs); }
        }
    }
    expect(refs, `${path.basename(htmlAbs)} にローカル参照が 1 つも無い（書き換えで消えた）`).toBeGreaterThan(0);
    for (const k of keep) { expect(keptSeen.has(k), `外を指す ${k} が元のまま残っていない`).toBe(true); }
}

/** md のローカルのリンク・画像が、すべて `within` の中の実在のファイルを指す。keep = 元のまま残る URL。@returns 確かめた数 */
function assertMdResolves(mdAbs: string, opts: { within: string; keep?: string[] }): number {
    const body = read(mdAbs);
    const keep = new Set(opts.keep || []);
    let n = 0;
    for (const t of mdLinkParser.parseMarkdownLinks(body) as Array<{ url: string }>) {
        const u = String(t.url || '').trim();
        if (!u || /^(https?:|data:|mailto:|fractal:|#)/i.test(u) || keep.has(u)) { continue; }
        let dec = u.split(/[?#]/)[0];
        try { dec = decodeURIComponent(dec); } catch { /* そのまま */ }
        const abs = path.resolve(path.dirname(mdAbs), dec);
        expect(fs.existsSync(abs), `${path.basename(mdAbs)} の ${u} → ${abs} が無い（リンク切れ）`).toBe(true);
        expect(isInside(abs, opts.within), `${path.basename(mdAbs)} の ${u} が取り込み先の外を指している`).toBe(true);
        n++;
    }
    for (const k of keep) { expect(body.includes(`](${k})`), `外を指す ${k} が元のまま残っていない`).toBe(true); }
    return n;
}

/**
 * 典型的な HTML のフォルダ: 画像・srcset・CSS（とその中の画像・フォント）・PDF・リンク先の HTML・外部 URL・
 * フォルダの外を指す参照（root/outside-secret.png — D2 で運ばれてはいけない）。tag は中身の区別用。
 * backLink: sub/other.html が page.html へ戻るリンクを持つ（フォルダ取り込みの循環。既定 true）
 */
function makeSite(tag = 'A', opts?: { backLink?: boolean }) {
    const root = tmp(`hep-site-${tag}-`);
    const site = path.join(root, 'site');
    put(path.join(root, 'outside-secret.png'), `SECRET-${tag}`);
    put(path.join(site, 'img', 'photo.png'), `PNG-photo-${tag}`);
    put(path.join(site, 'img', 'photo@2x.png'), `PNG-photo2x-${tag}`);
    put(path.join(site, 'img', 'bg.png'), `PNG-bg-${tag}`);
    put(path.join(site, 'fonts', 'f.woff2'), `FONT-${tag}`);
    put(path.join(site, 'docs', 'manual.pdf'), `PDF-${tag}`);
    put(path.join(site, 'css', 'style.css'), 'body{background:url(../img/bg.png)}\n@font-face{src:url("../fonts/f.woff2")}\n');
    put(path.join(site, 'sub', 'other.html'), opts?.backLink === false
        ? '<img src="../img/photo.png">'
        : '<img src="../img/photo.png"><a href="../page.html">back</a>');
    const html = path.join(site, 'page.html');
    const body = [
        '<!DOCTYPE html><html><head><meta charset="utf-8">',
        '<link rel="stylesheet" href="css/style.css"></head><body>',
        '<img src="img/photo.png" srcset="img/photo@2x.png 2x">',
        '<a href="docs/manual.pdf#page=2">manual</a> <a href="sub/other.html">other</a>',
        '<img src="../outside-secret.png"> <a href="https://example.com/x.png">ext</a>',
        '</body></html>',
    ].join('\n');
    put(html, body);
    return {
        root, site, html, body,
        outsideUrl: '../outside-secret.png',
        /** note（htmlDestForNote）に入ったときのファイル（HTML は files/、画像は images/、ほかは files/） */
        noteFiles: [
            'files/f.woff2', 'files/manual.pdf', 'files/other.html', 'files/page.html', 'files/style.css',
            'images/bg.png', 'images/photo.png', 'images/photo@2x.png',
        ],
    };
}

/** md のフォルダ（中の画像・📎・subpage と、外を指す画像・📎） */
function makeMdFolder() {
    const root = tmp('hep-md-');
    const dir = path.join(root, 'notes');
    put(path.join(root, 'outside.png'), 'PNG-outside');
    put(path.join(root, 'outside.pdf'), 'PDF-outside');
    put(path.join(dir, 'images', 'a.png'), 'PNG-a');
    put(path.join(dir, 'images', 's.png'), 'PNG-s');
    put(path.join(dir, 'files', 'spec.pdf'), 'PDF-spec');
    put(path.join(dir, 'sub.md'), '# Sub\n\n![s](images/s.png)\n');
    const md = path.join(dir, 'doc.md');
    put(md, '# Doc\n\n![a](images/a.png)\n\n[📎 spec](files/spec.pdf)\n\n[[Sub]](sub.md)\n\n![up](../outside.png)\n\n[📎 up](../outside.pdf)\n');
    return { root, dir, md, keep: ['../outside.png', '../outside.pdf'] };
}

/**
 * md の取り込み結果: 中の画像・📎・subpage は dest に入り（md と subpage から解決でき）、外は入らず URL も元のまま。
 * imageDirRel = 画像の置き場（dest からの相対。outliner の .out に imageDir のヒントがあればそこ）
 */
function assertMdImported(dest: string, mdAbs: string, keep: string[], subAbs = path.join(dest, 'sub.md'), imageDirRel = 'images'): void {
    const files = listFiles(dest);
    expect(files.some((f) => f.startsWith(`${imageDirRel}/`) && /a\.png$/.test(f)), `画像が ${imageDirRel}/ に入っていない: ${files}`).toBe(true);
    expect(files, '📎 が入っていない').toContain('files/spec.pdf');
    expect(fs.existsSync(subAbs), 'subpage が入っていない').toBe(true);
    expect(files.some((f) => f.includes('outside')), `外を指すものが入った: ${files}`).toBe(false);
    expect(assertMdResolves(mdAbs, { within: dest, keep })).toBe(3);
    expect(assertMdResolves(subAbs, { within: dest })).toBe(1);
}

/** 📎 が HTML の md（HTML は md のフォルダの中の画像と、フォルダの外の画像を参照する） */
function makeMdWithHtml() {
    const root = tmp('hep-mdh-');
    const dir = path.join(root, 'notes');
    put(path.join(root, 'outside.png'), 'PNG-outside');
    put(path.join(dir, 'images', 'a.png'), 'PNG-a');
    put(path.join(dir, 'files', 'page.html'), '<img src="../images/a.png"><img src="../../outside.png">');
    const md = path.join(dir, 'doc.md');
    put(md, '# Doc\n\n[📎 page](files/page.html)\n');
    return { root, dir, md, outsideUrl: '../../outside.png' };
}

/**
 * md の隣の files/page.html（隣の images/a.png と、外の絶対パスの画像を参照する）。md のリンクの Duplicate・貼り付けの元。
 * @returns 外の画像の URL（絶対パス — 運ばれず、案内に出る）
 */
function seedHtmlNextToMd(dir: string): string {
    const outside = path.join(tmp('hep-outside-'), 'secret.png');
    put(outside, 'SECRET');
    put(path.join(dir, 'images', 'a.png'), 'PNG-a');
    put(path.join(dir, 'files', 'page.html'), `<img src="../images/a.png"><img src="${outside}">`);
    return outside;
}

function dataUrlOf(content: string | Buffer, mime = 'application/octet-stream'): string {
    return `data:${mime};base64,` + Buffer.from(content).toString('base64');
}

/** .out（JSON）を作る。extra = pageDir / imageDir / fileDir のヒント */
function makeOut(dir: string, extra?: Record<string, unknown>): string {
    const out = path.join(dir, 'a.out');
    put(out, JSON.stringify({ version: 1, rootIds: [], nodes: {}, ...(extra || {}) }));
    return out;
}

// 文言は en（initLocale('en')）。D2 の「外の参照を運ばなかった」と D4 の「Finder からの D&D は場所が分からない」
const OUTSIDE = /outside its folder/;
const NO_PATH = /Dropped from Finder/;

// ────────────────────────────────────────────
// provider を vscode の stub で起動する
// ────────────────────────────────────────────

interface FakePanel {
    panel: any;
    posted: Msg[];
    send(m: Msg): Promise<void>;
    dispose(): void;
}

function makeFakePanel(): FakePanel {
    const posted: Msg[] = [];
    const disposers: Array<() => void> = [];
    let onMessage: ((m: Msg) => unknown) | null = null;
    const D = { dispose: () => undefined };
    const webview = {
        html: '', options: {} as Record<string, unknown>, cspSource: 'vscode-resource:',
        asWebviewUri: (u: { fsPath: string }) => ({ fsPath: u.fsPath, toString: () => 'vscode-resource://' + u.fsPath }),
        postMessage: (m: Msg) => { posted.push(m); return Promise.resolve(true); },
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

interface Host {
    warnings: string[];
    errors: string[];
    /** showOpenDialog が返すパス（null = キャンセル） */
    openDialog: string[] | null;
    /** showQuickPick の選び方 */
    pick: ((items: any[]) => any) | null;
    /** createWebviewPanel が返す panel（Notes） */
    nextPanel: FakePanel | null;
    /** handleNotesMessage が受け取った platform・fileManager・sender */
    captured: { platform?: any; fm?: any; sender?: any };
    context: any;
    vscode: any;
    cleanups: Array<() => void>;
    /** stub の下で src を読む（読み込みの間だけでなく test の間ずっと stub — handler の中の遅い require も同じ世代） */
    load(rel: string): any;
    dispose(): void;
}

function purgeSrc(): void {
    for (const k of Object.keys(require.cache)) { if (k.startsWith(SRC_PREFIX)) { delete require.cache[k]; } }
}

function makeHost(): Host {
    const D = { dispose: () => undefined };
    const uri = (p: string) => ({ fsPath: p, path: p, scheme: 'file', toString: () => url.pathToFileURL(p).href });
    const watcher = () => ({ onDidChange: () => D, onDidCreate: () => D, onDidDelete: () => D, dispose: () => undefined });
    const h = {
        warnings: [] as string[], errors: [] as string[], openDialog: null, pick: null, nextPanel: null,
        captured: {}, cleanups: [] as Array<() => void>,
    } as unknown as Host;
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
            showErrorMessage: (m: unknown) => { h.errors.push(String(m)); return Promise.resolve(undefined); },
            showInformationMessage: () => Promise.resolve(undefined),
            showOpenDialog: async () => (h.openDialog ? h.openDialog.map(uri) : undefined),
            showQuickPick: async (items: any[]) => (h.pick ? h.pick(items) : undefined),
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
        globalStorageUri: uri(tmp('hep-storage-')),
        globalState: { get: (_k: string, d?: unknown) => d, update: async () => undefined, keys: () => [] },
        workspaceState: { get: (_k: string, d?: unknown) => d, update: async () => undefined },
        subscriptions: [],
    };

    // webview の HTML を組む module（拡張機能の media / out を読む）だけ stub
    const stubs: Record<string, unknown> = {
        './outlinerWebviewContent': {
            getOutlinerWebviewContent: () => '<html></html>', getBrokenOutlinerHtml: () => '<html></html>',
            classifyOutlinerContent: () => ({ kind: 'ok' }),
        },
        './webviewContent': { getWebviewContent: () => '<html></html>', getNonce: () => 'nonce' },
        './notesWebviewContent': { getNotesWebviewContent: () => '<html></html>' },
    };
    // Notes: handleNotesMessage を包んで、provider が組んだ platform を受け取る（中身はそのまま本物へ渡す）
    let nmhReal: any = null;
    let nmhWrapped: any = null;
    const wrapNmh = (real: any) => {
        if (nmhReal !== real) {
            nmhReal = real;
            nmhWrapped = {
                ...real,
                handleNotesMessage: async (msg: Msg, fm: unknown, sender: unknown, platform: unknown) => {
                    h.captured = { platform, fm, sender };
                    if (msg && msg.type === '__capturePlatform') { return; }
                    return real.handleNotesMessage(msg, fm, sender, platform);
                },
            };
        }
        return nmhWrapped;
    };

    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const Module = require('module');
    const origLoad = Module._load;
    purgeSrc();
    Module._load = function (request: string, ...rest: unknown[]) {
        if (request === 'vscode') { return h.vscode; }
        if (Object.prototype.hasOwnProperty.call(stubs, request)) { return stubs[request]; }
        const real = origLoad.call(this, request, ...rest);
        if (request === './shared/notes-message-handler') { return wrapNmh(real); }
        return real;
    };
    h.load = (rel: string) => {
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        const m = require(rel);
        // 通知の文言を en に（t() は initLocale 前は key を返すため件数・名前が入らない）
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        require('../../src/i18n/messages').initLocale('en', 'en');
        return m;
    };
    h.dispose = () => {
        for (const f of h.cleanups.splice(0)) { try { f(); } catch { /* 後片付けは続ける */ } }
        Module._load = origLoad;
        purgeSrc();
    };
    return h;
}

function makeDoc(h: Host, p: string) {
    return {
        uri: h.vscode.Uri.file(p), fileName: p, isClosed: false, isDirty: false, eol: 1, version: 1,
        getText: () => { try { return fs.readFileSync(p, 'utf8'); } catch { return ''; } },
        lineCount: 1,
        positionAt: () => ({ line: 0, character: 0 }),
        save: async () => true,
    };
}

/** standalone outliner（.out の custom editor）を開く */
async function openOutliner(h: Host, outPath: string): Promise<FakePanel> {
    const { OutlinerProvider } = h.load('../../src/outlinerProvider');
    const fp = makeFakePanel();
    await new OutlinerProvider(h.context).resolveCustomTextEditor(makeDoc(h, outPath), fp.panel, {});
    h.cleanups.push(() => fp.dispose());
    return fp;
}

/** standalone md（md の custom editor）を開く */
async function openMdEditor(h: Host, mdPath: string): Promise<FakePanel> {
    const { AnyMarkdownEditorProvider } = h.load('../../src/editorProvider');
    const fp = makeFakePanel();
    await new AnyMarkdownEditorProvider(h.context).resolveCustomTextEditor(makeDoc(h, mdPath), fp.panel, {});
    h.cleanups.push(() => fp.dispose());
    return fp;
}

/** Notes を開き、provider が組んだ platform（webview の message が届く先）を返す */
async function openNotes(h: Host, noteDir: string) {
    const { NotesEditorProvider } = h.load('../../src/notesEditorProvider');
    // openNotesFolder は移行の判定を `await import('./shared/flat-migrate')` で読む。test の実行環境は TS の
    // dynamic import を ESM として読めないので、先に require して CJS の cache に載せておく（新しい note は移行しない）
    h.load('../../src/shared/flat-migrate');
    const prov = new NotesEditorProvider(h.context);
    const fp = makeFakePanel();
    h.nextPanel = fp;
    await prov.openNotesFolder(noteDir);
    h.cleanups.push(() => fp.dispose());
    await fp.send({ type: '__capturePlatform' });
    const posted: Msg[] = [];
    return { prov, fp, platform: h.captured.platform, fm: h.captured.fm, sender: { postMessage: (m: Msg) => { posted.push(m); } }, posted };
}

const outsideNotices = (h: Host) => h.warnings.filter((m) => OUTSIDE.test(m));
const noPathNotices = (h: Host) => h.warnings.filter((m) => NO_PATH.test(m));

// ────────────────────────────────────────────
// standalone outliner（outlinerProvider）
// ────────────────────────────────────────────

test.describe('outlinerProvider: outliner と sidepanel の md への取り込み', () => {
    test('AC-3 OP Import any files (A6) carries an HTML with its images and files; the webview gets no html field; the outside notice shows once', async () => {
        const h = makeHost();
        try {
            const s = makeSite();
            const pdf = path.join(s.root, 'report.pdf');
            put(pdf, 'PDF-report');
            const note = tmp('hep-op-');
            // .out の imageDir のヒント = media: HTML の画像は outliner の画像の置き場（media/）へ（files/ の隣の既定ではない）
            const fp = await openOutliner(h, makeOut(note, { imageDir: 'media' }));
            h.openDialog = [s.html, pdf];
            await fp.send({ type: 'importFilesDialog', targetNodeId: 'n1' });

            const res = fp.posted.find((m) => m.type === 'importFilesResult');
            expect(res, 'importFilesResult が無い').toBeTruthy();
            expect([...res!.results].sort((a: Msg, b: Msg) => a.title.localeCompare(b.title))).toEqual([
                { title: 'page.html', filePath: 'files/page.html' },
                { title: 'report.pdf', filePath: 'files/report.pdf' },
            ]);
            expect(res!.results.some((r: Msg) => 'html' in r), 'webview に絶対パス入りの html を送った').toBe(false);
            expect(listFiles(note)).toEqual([...s.noteFiles.map((f) => f.replace(/^images\//, 'media/')), 'a.out', 'files/report.pdf'].sort());
            assertHtmlResolves(path.join(note, 'files', 'page.html'), { within: note, keep: [s.outsideUrl] });
            expect(read(s.html), '元は触らない').toBe(s.body);
            const notices = outsideNotices(h);
            expect(notices, `外の参照の案内が 1 回でない: ${h.warnings.join(' / ')}`).toHaveLength(1);
            expect(notices[0]).toContain('page.html');
        } finally { h.dispose(); }
    });

    test('AC-3 OP Explorer drop (A3) of an HTML carries its assets and shows the outside notice once (onHtmlAssets)', async () => {
        const h = makeHost();
        try {
            const s = makeSite();
            const note = tmp('hep-op-');
            const fp = await openOutliner(h, makeOut(note));
            await fp.send({ type: 'dropVscodeUrisImport', uris: [url.pathToFileURL(s.html).href], targetNodeId: 'n1', position: 'after' });

            const res = fp.posted.find((m) => m.type === 'dropFilesResult');
            expect(res!.results[0]).toMatchObject({ kind: 'file', ok: true, title: 'page.html', filePath: 'files/page.html' });
            expect(listFiles(note)).toEqual([...s.noteFiles, 'a.out'].sort());
            assertHtmlResolves(path.join(note, 'files', 'page.html'), { within: note, keep: [s.outsideUrl] });
            await sleep(QUEUE_WAIT_MS);   // onHtmlAssets は待ち行列（F7: フォルダ側と合わせて 1 回）
            expect(outsideNotices(h), h.warnings.join(' / ')).toHaveLength(1);
        } finally { h.dispose(); }
    });

    test('AC-3 OP folder imports (A4 Explorer folder drop / A7 Import folder / A5 Finder folder drop) put the HTML images in the outliner images dir', async () => {
        // .out の pageDir ヒント = pages: 以前は pageDir/images（pages/images）に入り、files/ の HTML の隣の images/ に無かった
        const h = makeHost();
        try {
            const s = makeSite('F', { backLink: false });
            const check = (note: string) => {
                const files = listFiles(note);
                expect(files, `画像が outliner の images/ に無い: ${files}`).toEqual(expect.arrayContaining(['images/photo.png', 'images/photo@2x.png', 'images/bg.png']));
                expect(files.some((f) => f.startsWith('pages/images/')), `画像が pageDir/images に入った: ${files}`).toBe(false);
                assertHtmlResolves(path.join(note, 'files', 'page.html'), { within: note, keep: [s.outsideUrl] });
            };

            // A4: エクスプローラーからフォルダの D&D
            const n4 = tmp('hep-op4-');
            const fp4 = await openOutliner(h, makeOut(n4, { pageDir: 'pages' }));
            await fp4.send({ type: 'dropVscodeUrisImport', uris: [url.pathToFileURL(s.site).href], targetNodeId: null, position: 'root-end' });
            expect(fp4.posted.some((m) => m.type === 'importFolderResult'), 'importFolderResult が無い').toBe(true);
            check(n4);

            // A7: Import folder...
            const n7 = tmp('hep-op7-');
            const fp7 = await openOutliner(h, makeOut(n7, { pageDir: 'pages' }));
            h.openDialog = [s.site];
            await fp7.send({ type: 'importFolderDialog', targetNodeId: null });
            expect(fp7.posted.some((m) => m.type === 'importFolderResult'), 'importFolderResult が無い').toBe(true);
            check(n7);

            // A5: Finder からフォルダの D&D（webview が中身を読んで送る → 一時フォルダに戻して A4 と同じ経路）
            const n5 = tmp('hep-op5-');
            const fp5 = await openOutliner(h, makeOut(n5, { pageDir: 'pages' }));
            const b64 = (rel: string) => fs.readFileSync(path.join(s.site, rel)).toString('base64');
            await fp5.send({
                type: 'dropFolderEntriesImport', targetNodeId: null, position: 'root-end',
                payload: {
                    name: 'site',
                    files: [
                        { relPath: 'page.html', kind: 'file', bytesBase64: b64('page.html') },
                        { relPath: 'css/style.css', kind: 'file', bytesBase64: b64('css/style.css') },
                        { relPath: 'fonts/f.woff2', kind: 'file', bytesBase64: b64('fonts/f.woff2') },
                        { relPath: 'docs/manual.pdf', kind: 'file', bytesBase64: b64('docs/manual.pdf') },
                        { relPath: 'sub/other.html', kind: 'file', bytesBase64: b64('sub/other.html') },
                        ...['img/photo.png', 'img/photo@2x.png', 'img/bg.png'].map((rel) => ({ relPath: rel, kind: 'image', dataUrl: 'data:image/png;base64,' + b64(rel) })),
                    ],
                },
            });
            expect(fp5.posted.some((m) => m.type === 'importFolderResult'), 'importFolderResult が無い').toBe(true);
            const files5 = listFiles(n5);
            expect(files5).toEqual(expect.arrayContaining(['images/photo.png', 'images/bg.png', 'files/page.html']));
            expect(files5.some((f) => f.startsWith('pages/images/')), `画像が pageDir/images に入った: ${files5}`).toBe(false);
            // 一時フォルダの中を指す参照は運ばれて解決できる（外を指す ../outside-secret.png は元のまま）
            assertHtmlResolves(path.join(n5, 'files', 'page.html'), { within: n5, keep: [s.outsideUrl] });
        } finally { h.dispose(); }
    });

    test('AC-4 OP Import .md files (A8) carries the md images, 📎 files and subpages from its folder, not the ones outside', async () => {
        const h = makeHost();
        try {
            const m = makeMdFolder();
            const note = tmp('hep-op-');
            // 画像は outliner の画像の置き場（.out の imageDir のヒント = media/。以前は pageDir/images）
            const fp = await openOutliner(h, makeOut(note, { imageDir: 'media' }));
            h.openDialog = [m.md];
            await fp.send({ type: 'importMdFilesDialog', targetNodeId: 'n1' });
            const res = fp.posted.find((x) => x.type === 'importMdFilesResult');
            expect(res!.results).toHaveLength(1);
            expect(res!.results[0].title).toBe('Doc');
            assertMdImported(note, path.join(note, `${res!.results[0].pageId}.md`), m.keep, path.join(note, 'sub.md'), 'media');
            expect(read(m.md)).toContain('](images/a.png)');   // 元は触らない
        } finally { h.dispose(); }
    });

    test('AC-4 OP Import .md files (A8): a 📎 HTML of the md is carried with its references and the outside notice shows once', async () => {
        const h = makeHost();
        try {
            const m = makeMdWithHtml();
            const note = tmp('hep-op-');
            const fp = await openOutliner(h, makeOut(note));
            h.openDialog = [m.md];
            await fp.send({ type: 'importMdFilesDialog', targetNodeId: 'n1' });
            const res = fp.posted.find((x) => x.type === 'importMdFilesResult');
            const page = path.join(note, `${res!.results[0].pageId}.md`);
            expect(read(page)).toContain('](files/page.html)');
            assertHtmlResolves(path.join(note, 'files', 'page.html'), { within: note, keep: [m.outsideUrl] });
            expect(outsideNotices(h), h.warnings.join(' / ')).toHaveLength(1);
        } finally { h.dispose(); }
    });

    test('AC-3 OP sidepanel md: an HTML dropped with its path (M2) is carried with its assets; a drop of two HTML files shows one notice', async () => {
        const h = makeHost();
        try {
            const s = makeSite('A');
            const s2 = makeSite('B');
            const pdf = path.join(s.root, 'report.pdf');
            put(pdf, 'PDF-report');
            const note = tmp('hep-op-');
            const sp = path.join(note, 'page.md');
            put(sp, '# Page\n');
            const fp = await openOutliner(h, makeOut(note));
            await fp.send({ type: 'readAndInsertFile', filePath: s.html, sidePanelFilePath: sp });
            await fp.send({ type: 'readAndInsertFile', filePath: s2.html, sidePanelFilePath: sp });
            await fp.send({ type: 'readAndInsertFile', filePath: pdf, sidePanelFilePath: sp });

            const links = fp.posted.filter((m) => m.type === 'insertFileLink');
            expect(links).toEqual([
                { type: 'insertFileLink', markdownPath: 'files/page.html', fileName: 'page.html', sidePanelFilePath: sp },
                { type: 'insertFileLink', markdownPath: 'files/page-1.html', fileName: 'page-1.html', sidePanelFilePath: sp },
                // HTML 以外は今のまま（files/ へ元の名前でコピー）
                { type: 'insertFileLink', markdownPath: 'files/report.pdf', fileName: 'report.pdf', sidePanelFilePath: sp },
            ]);
            assertHtmlResolves(path.join(note, 'files', 'page.html'), { within: note, keep: [s.outsideUrl] });
            assertHtmlResolves(path.join(note, 'files', 'page-1.html'), { within: note, keep: [s2.outsideUrl] });
            // 2 つの HTML はそれぞれ自分の画像を指す（1:1）
            const img1 = localRefsOf(path.join(note, 'files', 'page.html')).find((r) => /photo(-\d+)?\.png$/.test(r.abs))!;
            const img2 = localRefsOf(path.join(note, 'files', 'page-1.html')).find((r) => /photo(-\d+)?\.png$/.test(r.abs))!;
            expect(read(img1.abs)).toBe('PNG-photo-A');
            expect(read(img2.abs)).toBe('PNG-photo-B');
            expect(read(path.join(note, 'files', 'report.pdf'))).toBe('PDF-report');
            // md エディタは 1 ファイル 1 message — まとめて 1 回（2 件）
            await sleep(QUEUE_WAIT_MS);
            const notices = outsideNotices(h);
            expect(notices, h.warnings.join(' / ')).toHaveLength(1);
            expect(notices[0]).toMatch(/^2 file\(s\) referenced by page\.html/);
        } finally { h.dispose(); }
    });

    test('AC-3 OP sidepanel md: a folder dropped with its path (M3) is expanded by the host and sent back to the sidepanel', async () => {
        const h = makeHost();
        try {
            const s = makeSite();
            const note = tmp('hep-op-');
            const sp = path.join(note, 'page.md');
            put(sp, '# Page\n');
            const fp = await openOutliner(h, makeOut(note));
            await fp.send({ type: 'resolveDroppedPaths', paths: [s.site], requestId: 'rq1', sidePanelFilePath: sp });

            // standalone outliner の md の EditorInstance は sidepanel だけ — sidePanelMessage で届ける
            const res = fp.posted.find((m) => m.type === 'sidePanelMessage' && m.data && m.data.type === 'droppedPathsResolved');
            expect(res, `droppedPathsResolved が sidepanel に返らない: ${fp.posted.map((m) => m.type).join(',')}`).toBeTruthy();
            expect(res!.data.requestId).toBe('rq1');
            expect(res!.data.files).toEqual(expect.arrayContaining([s.html, path.join(s.site, 'img', 'photo.png')]));
            // webview は返ってきたファイルを 1 件ずつ M2 の経路へ（HTML は参照先ごと）
            await fp.send({ type: 'readAndInsertFile', filePath: res!.data.files.find((f: string) => f === s.html), sidePanelFilePath: sp });
            assertHtmlResolves(path.join(note, 'files', 'page.html'), { within: note, keep: [s.outsideUrl] });
        } finally { h.dispose(); }
    });

    test('AC-3 Notes sidepanel md: a folder drop (M3) is answered to the sidepanel instance; the main md keeps the plain reply', async () => {
        const h = makeHost();
        try {
            const s = makeSite();
            const note = tmp('hep-notes-m3-');
            const { fp } = await openNotes(h, note);
            const sp = path.join(note, 'page.md');
            put(sp, '# Page\n');
            await fp.send({ type: 'resolveDroppedPaths', paths: [s.site], requestId: 'rqS', sidePanelFilePath: sp });
            // main が .out のとき sidepanel の EditorInstance へは outliner.js が sidePanelMessage しか回さない
            const res = fp.posted.find((m) => m.type === 'sidePanelMessage' && m.data && m.data.type === 'droppedPathsResolved');
            expect(res, `droppedPathsResolved が sidepanel に返らない: ${fp.posted.map((m) => m.type).join(',')}`).toBeTruthy();
            expect(res!.data.requestId).toBe('rqS');
            expect(res!.data.files).toEqual(expect.arrayContaining([s.html]));
            await fp.send({ type: 'resolveDroppedPaths', paths: [s.site], requestId: 'rqM' });
            expect(fp.posted.find((m) => m.type === 'droppedPathsResolved' && m.requestId === 'rqM')).toBeTruthy();
        } finally { h.dispose(); }
    });

    test('AC-4 OP sidepanel md: an md dropped with its path (M2) carries its images, 📎 files and subpages next to the sidepanel md', async () => {
        const h = makeHost();
        try {
            const m = makeMdFolder();
            const note = tmp('hep-op-');
            const sp = path.join(note, 'page.md');
            put(sp, '# Page\n');
            const fp = await openOutliner(h, makeOut(note));
            await fp.send({ type: 'readAndInsertMdAsSubpage', filePath: m.md, sidePanelFilePath: sp });
            const link = fp.posted.find((x) => x.type === 'insertSubpageLink');
            expect(link).toMatchObject({ markdownPath: 'doc.md', title: 'Doc', sidePanelFilePath: sp });
            assertMdImported(note, path.join(note, 'doc.md'), m.keep);
        } finally { h.dispose(); }
    });

    test('AC-8 OP sidepanel md: HTML / md dropped from Finder (M1, bytes only) go in as they are and one notice counts the local references', async () => {
        const h = makeHost();
        try {
            const note = tmp('hep-op-');
            const sp = path.join(note, 'page.md');
            put(sp, '# Page\n');
            const fp = await openOutliner(h, makeOut(note));
            const a = '<img src="img/a.png"><link rel=stylesheet href="s.css">';   // 2
            await fp.send({ type: 'saveFileAndInsert', dataUrl: dataUrlOf(a), fileName: 'a.html', sidePanelFilePath: sp });
            await fp.send({ type: 'saveFileAndInsert', dataUrl: dataUrlOf('<img src="b.png">'), fileName: 'b.html', sidePanelFilePath: sp });   // 1
            await fp.send({ type: 'saveFileAndInsert', dataUrl: dataUrlOf('<p>no refs</p><a href="https://x.example/">x</a>'), fileName: 'plain.html', sidePanelFilePath: sp });
            await fp.send({ type: 'saveFileAndInsert', dataUrl: dataUrlOf('PDF'), fileName: 'r.pdf', sidePanelFilePath: sp });
            await fp.send({ type: 'saveMdAsSubpage', dataUrl: dataUrlOf('# Doc\n\n![a](images/a.png)\n'), fileName: 'doc.md', sidePanelFilePath: sp });   // 1

            expect(read(path.join(note, 'files', 'a.html')), '本体は 1 バイトも変えない').toBe(a);
            expect(fs.existsSync(path.join(note, 'images')), '場所が分からないので参照先は入らない').toBe(false);
            expect(fp.posted.filter((m) => m.type === 'insertFileLink').map((m) => m.fileName)).toEqual(['a.html', 'b.html', 'plain.html', 'r.pdf']);
            await sleep(QUEUE_WAIT_MS);
            const notices = noPathNotices(h);
            expect(notices, h.warnings.join(' / ')).toHaveLength(1);
            expect(notices[0]).toContain('a.html (+2)');
            expect(notices[0]).toContain('(4)');
        } finally { h.dispose(); }
    });

    test('AC-8 OP sidepanel md: a Finder drop without local references shows no notice', async () => {
        const h = makeHost();
        try {
            const note = tmp('hep-op-');
            const sp = path.join(note, 'page.md');
            put(sp, '# Page\n');
            const fp = await openOutliner(h, makeOut(note));
            await fp.send({ type: 'saveFileAndInsert', dataUrl: dataUrlOf('<p>hi</p>'), fileName: 'plain.html', sidePanelFilePath: sp });
            await fp.send({ type: 'saveMdAsSubpage', dataUrl: dataUrlOf('# Plain\n\ntext\n'), fileName: 'plain.md', sidePanelFilePath: sp });
            await sleep(QUEUE_WAIT_MS);
            expect(h.warnings).toEqual([]);
        } finally { h.dispose(); }
    });

    test('AC-8 OP outliner Finder drop (A1, bytes only) shows one notice for the HTML with local references (onDropWithoutPath)', async () => {
        const h = makeHost();
        try {
            const note = tmp('hep-op-');
            const fp = await openOutliner(h, makeOut(note));
            const a = Buffer.from('<img src="img/a.png"><img src="img/b.png">');
            await fp.send({
                type: 'dropFilesImport', targetNodeId: null, position: 'after',
                items: [
                    { kind: 'file', name: 'a.html', bytes: new Uint8Array(a) },
                    { kind: 'file', name: 'plain.html', bytes: new Uint8Array(Buffer.from('<p>hi</p>')) },
                ],
            });
            expect(fs.readFileSync(path.join(note, 'files', 'a.html')).equals(a)).toBe(true);
            const notices = noPathNotices(h);
            expect(notices, h.warnings.join(' / ')).toHaveLength(1);
            expect(notices[0]).toContain('a.html');
            expect(notices[0]).toContain('(2)');
        } finally { h.dispose(); }
    });
});

// ────────────────────────────────────────────
// Notes（notesEditorProvider）
// ────────────────────────────────────────────

test.describe('notesEditorProvider: Notes の outliner・main の md・sidepanel の md への取り込み', () => {
    test('AC-3 NEP Import any files (A6) and Explorer drop (A3) carry an HTML with its assets; each shows the outside notice once', async () => {
        const h = makeHost();
        try {
            const s = makeSite('A');
            const s2 = makeSite('B');
            const note = tmp('hep-nep-');
            const { platform, fm, sender, posted } = await openNotes(h, note);
            // 開いている .out の imageDir のヒント = media: HTML の画像は outliner の画像の置き場へ
            const outPath: string = fm.getCurrentFilePath();
            fs.writeFileSync(outPath, JSON.stringify({ ...JSON.parse(read(outPath)), imageDir: 'media' }));

            h.openDialog = [s.html];
            await platform.importFilesDialog('n1', sender);
            const res = posted.find((m) => m.type === 'importFilesResult');
            expect(res!.results).toEqual([{ title: 'page.html', filePath: 'files/page.html' }]);
            const files = listFiles(note);
            expect(files, `画像が outliner の画像の置き場に無い: ${files}`).toEqual(expect.arrayContaining(['media/photo.png', 'media/bg.png']));
            assertHtmlResolves(path.join(note, 'files', 'page.html'), { within: note, keep: [s.outsideUrl] });
            expect(outsideNotices(h), h.warnings.join(' / ')).toHaveLength(1);

            await platform.dropVscodeUrisImport([url.pathToFileURL(s2.html).href], 'n1', 'after', sender);
            const drop = posted.find((m) => m.type === 'dropFilesResult');
            expect(drop!.results[0]).toMatchObject({ kind: 'file', ok: true, filePath: 'files/page-1.html' });
            assertHtmlResolves(path.join(note, 'files', 'page-1.html'), { within: note, keep: [s2.outsideUrl] });
            await sleep(QUEUE_WAIT_MS);   // onHtmlAssets は待ち行列（F7: フォルダ側と合わせて 1 回）
            expect(outsideNotices(h), h.warnings.join(' / ')).toHaveLength(2);
        } finally { h.dispose(); }
    });

    test('AC-4 NEP Import .md files (A8) carries the md images, 📎 files and subpages; a 📎 HTML notice shows once', async () => {
        const h = makeHost();
        try {
            const m = makeMdFolder();
            const note = tmp('hep-nep-');
            const { platform, sender, posted } = await openNotes(h, note);
            h.openDialog = [m.md];
            await platform.importMdFilesDialog('n1', sender);
            const res = posted.find((x) => x.type === 'importMdFilesResult');
            assertMdImported(note, path.join(note, `${res!.results[0].pageId}.md`), m.keep);
            // md 自身の外を指す参照（../outside.png・../outside.pdf）も 1 回の取り込みで 1 回知らせる（D2 / D3 — coverage F2）
            expect(outsideNotices(h), h.warnings.join(' / ')).toHaveLength(1);
            expect(outsideNotices(h)[0]).toMatch(/^2 file\(s\) referenced by doc\.md /);

            const mh = makeMdWithHtml();
            h.openDialog = [mh.md];
            await platform.importMdFilesDialog('n1', sender);
            const res2 = posted.filter((x) => x.type === 'importMdFilesResult')[1];
            expect(read(path.join(note, `${res2.results[0].pageId}.md`))).toContain('](files/page.html)');
            assertHtmlResolves(path.join(note, 'files', 'page.html'), { within: note, keep: [mh.outsideUrl] });
            // 📎 の HTML の外の参照は、その取り込みで 1 回（md には外の参照が無い）
            expect(outsideNotices(h), h.warnings.join(' / ')).toHaveLength(2);
            expect(outsideNotices(h)[1]).toMatch(/^1 file\(s\) referenced by page\.html /);
        } finally { h.dispose(); }
    });

    test('AC-3 NEP md editors: an HTML dropped with its path (M2) into the sidepanel md and the main md is carried with its assets', async () => {
        const h = makeHost();
        try {
            const s = makeSite('A');
            const s2 = makeSite('B');
            const note = tmp('hep-nep-');
            const { platform, fm, fp } = await openNotes(h, note);
            const sp = fm.createMarkdownFile('Side');

            platform.readAndInsertFile(s.html, sp);
            const spLink = fp.posted.find((m) => m.type === 'insertFileLink' && m.sidePanelFilePath === sp);
            expect(spLink).toEqual({ type: 'insertFileLink', markdownPath: 'files/page.html', fileName: 'page.html', sidePanelFilePath: sp });
            assertHtmlResolves(path.join(note, 'files', 'page.html'), { within: note, keep: [s.outsideUrl] });

            const main = fm.createMarkdownFile('Main');
            fm.openFile(main);
            platform.readAndInsertMdFile(s2.html);
            const mainLink = fp.posted.filter((m) => m.type === 'insertFileLink').find((m) => !m.sidePanelFilePath);
            expect(mainLink).toEqual({ type: 'insertFileLink', markdownPath: 'files/page-1.html', fileName: 'page-1.html' });
            assertHtmlResolves(path.join(note, 'files', 'page-1.html'), { within: note, keep: [s2.outsideUrl] });

            await sleep(QUEUE_WAIT_MS);
            expect(outsideNotices(h), h.warnings.join(' / ')).toHaveLength(1);
        } finally { h.dispose(); }
    });

    test('AC-4 NEP md editors: an md dropped with its path (M2) carries its assets next to the sidepanel md and the main md', async () => {
        const h = makeHost();
        try {
            const m = makeMdFolder();
            const note1 = tmp('hep-nep-');
            const n1 = await openNotes(h, note1);
            const sp = n1.fm.createMarkdownFile('Side');
            n1.platform.readMdAsSubpageForSidePanel(m.md, sp);
            expect(n1.fp.posted.find((x) => x.type === 'insertSubpageLink')).toMatchObject({ markdownPath: 'doc.md', title: 'Doc', sidePanelFilePath: sp });
            assertMdImported(note1, path.join(note1, 'doc.md'), m.keep);

            const note2 = tmp('hep-nep-');
            const n2 = await openNotes(h, note2);
            const main = n2.fm.createMarkdownFile('Main');
            n2.fm.openFile(main);
            n2.platform.readMdAsSubpageForNotesMd(m.md);
            expect(n2.fp.posted.find((x) => x.type === 'insertSubpageLink')).toMatchObject({ markdownPath: 'doc.md', title: 'Doc' });
            assertMdImported(note2, path.join(note2, 'doc.md'), m.keep);
        } finally { h.dispose(); }
    });

    test('AC-8 NEP md editors: HTML / md dropped from Finder (M1) into the sidepanel and the main md show one notice per drop', async () => {
        const h = makeHost();
        try {
            const note = tmp('hep-nep-');
            const { platform, fm } = await openNotes(h, note);
            const sp = fm.createMarkdownFile('Side');
            const main = fm.createMarkdownFile('Main');
            fm.openFile(main);
            const a = '<img src="img/a.png"><img src="img/b.png">';   // 2
            platform.saveFileToDir(dataUrlOf(a), 'a.html', sp);
            platform.saveFileToDir(dataUrlOf('<p>hi</p>'), 'plain.html', sp);
            platform.saveMdAsSubpageForSidePanel(dataUrlOf('# S\n\n![x](images/x.png)\n'), 's.md', sp);   // 1
            platform.saveMdFileToDir(dataUrlOf('<img src="c.png">'), 'c.html');   // 1
            platform.saveMdAsSubpageForNotesMd(dataUrlOf('# M\n\n[📎 f](files/f.pdf)\n'), 'm.md');   // 1
            expect(read(path.join(note, 'files', 'a.html')), '本体は 1 バイトも変えない').toBe(a);
            expect(fs.existsSync(path.join(note, 'images')) && fs.readdirSync(path.join(note, 'images')).length > 0,
                '場所が分からないので参照先は入らない').toBe(false);
            await sleep(QUEUE_WAIT_MS);
            const notices = noPathNotices(h);
            expect(notices, h.warnings.join(' / ')).toHaveLength(1);
            expect(notices[0]).toContain('a.html (+3)');
            expect(notices[0]).toContain('(5)');

            // 参照の無いものだけなら出ない
            h.warnings.length = 0;
            platform.saveFileToDir(dataUrlOf('<p>hi</p>'), 'plain2.html', sp);
            platform.saveMdAsSubpageForNotesMd(dataUrlOf('# P\n'), 'p.md');
            await sleep(QUEUE_WAIT_MS);
            expect(h.warnings).toEqual([]);
        } finally { h.dispose(); }
    });

    test('AC-8 NEP outliner Finder drop (A1, bytes only) shows one notice for the HTML with local references (onDropWithoutPath)', async () => {
        const h = makeHost();
        try {
            const note = tmp('hep-nep-');
            const { platform, sender } = await openNotes(h, note);
            await platform.dropFilesImport([
                { kind: 'file', name: 'a.html', bytes: new Uint8Array(Buffer.from('<img src="img/a.png">')) },
                { kind: 'file', name: 'plain.html', bytes: new Uint8Array(Buffer.from('<p>hi</p>')) },
            ], null, 'after', sender);
            const notices = noPathNotices(h);
            expect(notices, h.warnings.join(' / ')).toHaveLength(1);
            expect(notices[0]).toContain('a.html');
        } finally { h.dispose(); }
    });
});

// ────────────────────────────────────────────
// standalone md（editorProvider）
// ────────────────────────────────────────────

test.describe('editorProvider: standalone md への取り込み（保存先は .fractal.json の指定）', () => {
    function makeStandaloneMd() {
        const dir = tmp('hep-ep-');
        const md = path.join(dir, 'main.md');
        put(md, '# Main\n');
        put(path.join(dir, '.fractal.json'), JSON.stringify({ imageDir: 'assets/img', fileDir: 'assets/att' }));
        return { dir, md };
    }

    test('AC-3 EP an HTML dropped with its path (M2) goes to the md attachment dir with its images in the md image dir', async () => {
        const h = makeHost();
        try {
            const s = makeSite();
            const { dir, md } = makeStandaloneMd();
            const fp = await openMdEditor(h, md);
            await fp.send({ type: 'readAndInsertFile', filePath: s.html });

            const link = fp.posted.find((m) => m.type === 'insertFileLink');
            expect(link).toMatchObject({ markdownPath: 'assets/att/page.html', fileName: 'page.html' });
            expect(listFiles(dir)).toEqual([
                '.fractal.json', 'assets/att/f.woff2', 'assets/att/manual.pdf', 'assets/att/other.html', 'assets/att/page.html',
                'assets/att/style.css', 'assets/img/bg.png', 'assets/img/photo.png', 'assets/img/photo@2x.png', 'main.md',
            ]);
            assertHtmlResolves(path.join(dir, 'assets', 'att', 'page.html'), { within: dir, keep: [s.outsideUrl] });
            await sleep(QUEUE_WAIT_MS);
            expect(outsideNotices(h), h.warnings.join(' / ')).toHaveLength(1);
        } finally { h.dispose(); }
    });

    test('AC-4 EP an md dropped with its path (M2) carries its images and 📎 files into the md save dirs', async () => {
        const h = makeHost();
        try {
            const m = makeMdFolder();
            const { dir, md } = makeStandaloneMd();
            const fp = await openMdEditor(h, md);
            await fp.send({ type: 'readAndInsertMdAsSubpage', filePath: m.md });
            expect(fp.posted.find((x) => x.type === 'insertSubpageLink')).toMatchObject({ markdownPath: 'doc.md', title: 'Doc' });
            const files = listFiles(dir);
            expect(files.some((f) => /^assets\/img\/.*a\.png$/.test(f)), `画像が md の画像の保存先に無い: ${files}`).toBe(true);
            expect(files).toContain('assets/att/spec.pdf');
            expect(files.some((f) => f.includes('outside')), `外を指すものが入った: ${files}`).toBe(false);
            expect(assertMdResolves(path.join(dir, 'doc.md'), { within: dir, keep: m.keep })).toBe(3);
            expect(assertMdResolves(path.join(dir, 'sub.md'), { within: dir })).toBe(1);
        } finally { h.dispose(); }
    });

    test('AC-8 EP HTML / md dropped from Finder (M1, bytes only) go in as they are and one notice counts the local references', async () => {
        const h = makeHost();
        try {
            const { dir, md } = makeStandaloneMd();
            const fp = await openMdEditor(h, md);
            const a = '<img src="img/a.png">';
            await fp.send({ type: 'saveFileAndInsert', dataUrl: dataUrlOf(a), fileName: 'a.html' });
            await fp.send({ type: 'saveFileAndInsert', dataUrl: dataUrlOf('<p>hi</p>'), fileName: 'plain.html' });
            await fp.send({ type: 'saveMdAsSubpage', dataUrl: dataUrlOf('# D\n\n![x](images/x.png)\n\n[📎 f](files/f.pdf)\n'), fileName: 'd.md' });
            expect(read(path.join(dir, 'assets', 'att', 'a.html'))).toBe(a);
            await sleep(QUEUE_WAIT_MS);
            const notices = noPathNotices(h);
            expect(notices, h.warnings.join(' / ')).toHaveLength(1);
            expect(notices[0]).toContain('a.html (+1)');
            expect(notices[0]).toContain('(3)');
        } finally { h.dispose(); }
    });
});

// ────────────────────────────────────────────
// AC-5 — provider の中のコピーの通知の配線
// ────────────────────────────────────────────

test.describe('AC-5 provider のコピーは運んだ HTML の結果を 1 回知らせる', () => {
    test('AC-5 duplicateLinkEntity (N24) in the three md editors copies the 📎 HTML with its own image and shows the outside notice once', async () => {
        const h = makeHost();
        try {
            // standalone md
            const d1 = tmp('hep-dup-ep-');
            const md1 = path.join(d1, 'main.md');
            put(md1, '# M\n\n[📎 page](files/page.html)\n');
            seedHtmlNextToMd(d1);
            const ep = await openMdEditor(h, md1);
            await ep.send({ type: 'duplicateLinkEntity', href: 'files/page.html', kind: 'file', destination: 'main-md' });
            expect(ep.posted.find((m) => m.type === 'duplicateLinkEntityResult')).toMatchObject({ newFileName: 'page-1.html', newHref: 'files/page-1.html' });

            // standalone outliner の sidepanel
            const d2 = tmp('hep-dup-op-');
            const sp2 = path.join(d2, 'page.md');
            put(sp2, '# P\n\n[📎 page](files/page.html)\n');
            seedHtmlNextToMd(d2);
            const op = await openOutliner(h, makeOut(d2));
            await op.send({ type: 'duplicateLinkEntity', href: 'files/page.html', kind: 'file', sidePanelFilePath: sp2, destination: 'sidepanel' });
            expect(op.posted.find((m) => m.type === 'duplicateLinkEntityResult')).toMatchObject({ newFileName: 'page-1.html' });

            // Notes の md
            const d3 = tmp('hep-dup-nep-');
            const n = await openNotes(h, d3);
            const sp3 = n.fm.createMarkdownFile('Side');
            fs.appendFileSync(sp3, '\n[📎 page](files/page.html)\n');
            seedHtmlNextToMd(d3);
            await n.platform.duplicateLinkEntity('files/page.html', 'file', sp3, 'sidepanel', n.sender);
            expect(n.fp.posted.find((m) => m.type === 'duplicateLinkEntityResult')).toMatchObject({ newFileName: 'page-1.html' });

            for (const d of [d1, d2, d3]) {
                const refs = localRefsOf(path.join(d, 'files', 'page-1.html'));
                const img = refs.find((r) => /a(-\d+)?\.png$/.test(r.abs))!;
                expect(path.basename(img.abs), '複製は自分の画像を持つ（1:1）').toBe('a-1.png');
                expect(fs.existsSync(img.abs)).toBe(true);
            }
            expect(outsideNotices(h), h.warnings.join(' / ')).toHaveLength(3);
        } finally { h.dispose(); }
    });

    test('AC-5 pasteWithAssetCopy (N21) and pasteMdIntoOutliner (N9) carry a 📎 HTML of the pasted md and show the outside notice once per paste', async () => {
        const h = makeHost();
        try {
            const src = tmp('hep-src-');
            seedHtmlNextToMd(src);
            const ctx = { mdDir: src, imageDir: path.join(src, 'images'), fileDir: path.join(src, 'files') };
            const markdown = '[📎 page](files/page.html)\n';

            const d1 = tmp('hep-paste-ep-');
            const md1 = path.join(d1, 'main.md');
            put(md1, '# M\n');
            const ep = await openMdEditor(h, md1);
            await ep.send({ type: 'pasteWithAssetCopy', markdown, sourceContext: ctx, destination: 'main-md' });
            expect(ep.posted.find((m) => m.type === 'pasteWithAssetCopyResult')!.markdown).toContain('](files/page.html)');
            expect(outsideNotices(h)).toHaveLength(1);

            const d2 = tmp('hep-paste-op-');
            const sp2 = path.join(d2, 'page.md');
            put(sp2, '# P\n');
            const op = await openOutliner(h, makeOut(d2));
            await op.send({ type: 'pasteWithAssetCopy', markdown, sourceContext: ctx, sidePanelFilePath: sp2, destination: 'sidepanel' });
            expect(outsideNotices(h)).toHaveLength(2);
            await op.send({ type: 'pasteMdIntoOutliner', mdText: markdown, sourceContext: ctx, targetNodeId: 'n1', isCut: false });
            const xp = op.posted.find((m) => m.type === 'pasteMdIntoOutlinerResult');
            expect(xp!.nodes[0]).toMatchObject({ filePath: 'files/page-1.html' });
            expect(outsideNotices(h)).toHaveLength(3);

            const d3 = tmp('hep-paste-nep-');
            const n = await openNotes(h, d3);
            const sp3 = n.fm.createMarkdownFile('Side');
            n.platform.pasteWithAssetCopy(markdown, ctx, sp3, 'sidepanel');
            expect(outsideNotices(h)).toHaveLength(4);

            for (const f of [path.join(d1, 'files', 'page.html'), path.join(d2, 'files', 'page.html'), path.join(d2, 'files', 'page-1.html'), path.join(d3, 'files', 'page.html')]) {
                const img = localRefsOf(f).find((r) => /a(-\d+)?\.png$/.test(r.abs))!;
                expect(fs.existsSync(img.abs), `${f} の画像が無い`).toBe(true);
                expect(isInside(img.abs, path.dirname(path.dirname(f)))).toBe(true);
            }
        } finally { h.dispose(); }
    });

    test('AC-5 OP handleFileAssetCross (N1) puts the HTML images in the outliner images dir and shows one notice for a multi-node paste', async () => {
        const h = makeHost();
        try {
            const srcNote = tmp('hep-cross-src-');
            seedHtmlNextToMd(srcNote);
            const srcOp = await openOutliner(h, makeOut(srcNote));
            await srcOp.send({ type: 'saveOutlinerClipboard', plainText: 'P', isCut: false, nodes: [{ text: 'page.html', level: 0, filePath: 'files/page.html' }] });

            // 貼り付け先の .out は imageDir のヒント（media）を持つ = outliner の画像の置き場は media/
            const dest = tmp('hep-cross-dst-');
            const op = await openOutliner(h, makeOut(dest, { imageDir: 'media' }));
            await op.send({ type: 'handleFileAssetCross', clipboardPlainText: 'P', filePath: 'files/page.html', nodeId: 'n1', isCut: false });
            await op.send({ type: 'handleFileAssetCross', clipboardPlainText: 'P', filePath: 'files/page.html', nodeId: 'n2', isCut: false });
            const ups = op.posted.filter((m) => m.type === 'updateNodeFilePath');
            expect(ups.map((m) => m.newFilePath)).toEqual(['files/page.html', 'files/page-1.html']);
            const files = listFiles(dest);
            expect(files, `画像が outliner の画像の置き場に無い: ${files}`).toEqual(expect.arrayContaining(['media/a.png', 'media/a-1.png']));
            expect(files.some((f) => f.startsWith('images/')), `画像が files/ の隣の images/ に入った: ${files}`).toBe(false);
            for (const f of ['page.html', 'page-1.html']) {
                const img = localRefsOf(path.join(dest, 'files', f)).find((r) => /a(-\d+)?\.png$/.test(r.abs))!;
                expect(fs.existsSync(img.abs)).toBe(true);
            }
            expect(outsideNotices(h), '貼り付けは node ごとに届く — まとめるまで出さない').toHaveLength(0);
            await sleep(QUEUE_WAIT_MS);
            const notices = outsideNotices(h);
            expect(notices, h.warnings.join(' / ')).toHaveLength(1);
            expect(notices[0]).toMatch(/^2 file\(s\) referenced by page\.html/);
        } finally { h.dispose(); }
    });

    test('AC-5 NEP Move to Other Note (N18) carries a tree HTML item with its image and shows the outside notice once', async () => {
        const h = makeHost();
        try {
            const srcNote = tmp('hep-mv-src-');
            const dstNote = tmp('hep-mv-dst-');
            const n = await openNotes(h, srcNote);
            const outside = path.join(tmp('hep-outside-'), 'secret.png');
            put(outside, 'SECRET');
            put(path.join(srcNote, 'images', 'a.png'), 'PNG-a');
            const itemId = n.fm.registerTreeFile('page.html', 'page', null, 0,
                Buffer.from(`<img src="../images/a.png"><img src="${outside}">`));
            n.prov.setFolderProvider({ refresh: () => undefined, getFolders: () => [srcNote, dstNote], getAllFolders: () => [srcNote, dstNote] });
            h.pick = (items: any[]) => items.find((i) => i.folderPath === dstNote);
            await n.platform.moveItemToOtherNote(itemId, n.fm, n.sender);

            expect(h.errors, 'Move が失敗した').toEqual([]);
            const moved = path.join(dstNote, 'files', 'page.html');
            expect(fs.existsSync(moved), `移動先に HTML が無い: ${listFiles(dstNote)}`).toBe(true);
            assertHtmlResolves(moved, { within: dstNote, keep: [outside] });
            const notices = outsideNotices(h);
            expect(notices, h.warnings.join(' / ')).toHaveLength(1);
            expect(notices[0]).toContain('page.html');
        } finally { h.dispose(); }
    });

    test('AC-5 OP handlePageAssetsCross (N25) carries the 📎 HTML of a pasted page md and shows the outside notice once', async () => {
        const h = makeHost();
        try {
            const srcNote = tmp('hep-pg-src-');
            seedHtmlNextToMd(srcNote);
            put(path.join(srcNote, 'pg1.md'), '# P\n\n[📎 page](files/page.html)\n');
            const srcOp = await openOutliner(h, makeOut(srcNote));
            await srcOp.send({ type: 'saveOutlinerClipboard', plainText: 'G', isCut: false, nodes: [{ text: 'P', level: 0, isPage: true, pageId: 'pg1' }] });

            const dest = tmp('hep-pg-dst-');
            const op = await openOutliner(h, makeOut(dest));
            await op.send({ type: 'handlePageAssetsCross', clipboardPlainText: 'G', pageId: 'pg1', newPageId: 'pg2', nodeImages: [], targetNodeId: 'n1', isCut: false });
            expect(read(path.join(dest, 'pg2.md'))).toContain('](files/page.html)');
            const img = localRefsOf(path.join(dest, 'files', 'page.html')).find((r) => /a(-\d+)?\.png$/.test(r.abs))!;
            expect(fs.existsSync(img.abs) && isInside(img.abs, dest), `${img && img.abs} が貼り付け先に無い`).toBe(true);
            await sleep(QUEUE_WAIT_MS);
            expect(outsideNotices(h), h.warnings.join(' / ')).toHaveLength(1);
        } finally { h.dispose(); }
    });

    test('AC-5 pasteOutlinerNodesWithAssets (N7) in the three md editors carries an HTML node attachment and shows the outside notice once per paste', async () => {
        const h = makeHost();
        try {
            const srcNote = tmp('hep-n7-src-');
            seedHtmlNextToMd(srcNote);
            const srcOp = await openOutliner(h, makeOut(srcNote));
            const nodes = [{ text: 'page.html', level: 0, filePath: 'files/page.html' }];
            await srcOp.send({ type: 'saveOutlinerClipboard', plainText: 'N', isCut: false, nodes });

            const d1 = tmp('hep-n7-op-');
            const sp1 = path.join(d1, 'page.md');
            put(sp1, '# P\n');
            const op = await openOutliner(h, makeOut(d1));
            await op.send({ type: 'pasteOutlinerNodesWithAssets', plainText: 'N', nodes, sidePanelFilePath: sp1, destination: 'sidepanel', isCut: false });
            expect(op.posted.find((m) => m.type === 'pasteWithAssetCopyResult')!.markdown).toContain('files/page.html');
            expect(outsideNotices(h)).toHaveLength(1);

            const d2 = tmp('hep-n7-ep-');
            const md2 = path.join(d2, 'main.md');
            put(md2, '# M\n');
            const ep = await openMdEditor(h, md2);
            await ep.send({ type: 'pasteOutlinerNodesWithAssets', plainText: 'N', nodes, destination: 'main-md', isCut: false });
            expect(ep.posted.find((m) => m.type === 'pasteWithAssetCopyResult')!.markdown).toContain('files/page.html');
            expect(outsideNotices(h)).toHaveLength(2);

            const d3 = tmp('hep-n7-nep-');
            const n = await openNotes(h, d3);
            const sp3 = n.fm.createMarkdownFile('Side');
            n.platform.pasteOutlinerNodesWithAssets('N', nodes, sp3, 'sidepanel', false);
            expect(n.fp.posted.find((m) => m.type === 'pasteWithAssetCopyResult')!.markdown).toContain('files/page.html');
            expect(outsideNotices(h)).toHaveLength(3);

            for (const d of [d1, d2, d3]) {
                const img = localRefsOf(path.join(d, 'files', 'page.html')).find((r) => /a(-\d+)?\.png$/.test(r.abs))!;
                expect(fs.existsSync(img.abs) && isInside(img.abs, d), `${d} に画像が無い`).toBe(true);
            }
        } finally { h.dispose(); }
    });

    test('AC-5 NEP md subpage transfers (N23: md → md outside the note, md link → tree) carry a 📎 HTML and show the outside notice once', async () => {
        const h = makeHost();
        try {
            const note = tmp('hep-n23-');
            const n = await openNotes(h, note);
            const nep = h.load('../../src/notesEditorProvider');

            // ツリーの md（📎 が HTML）→ note の外の md（Recent で開いた）へ = 随伴転送（linkMdAsSubpageForNotesMdCore）
            seedHtmlNextToMd(note);
            const srcMd = n.fm.createMarkdownFile('Src');
            fs.appendFileSync(srcMd, '\n[📎 page](files/page.html)\n');
            const ext = tmp('hep-n23-ext-');
            const extMd = path.join(ext, 'main.md');
            put(extMd, '# Ext\n');
            n.fm.openFile(extMd);
            nep.linkMdAsSubpageForNotesMdCore(n.fm, n.sender, srcMd, null);
            const carried = listFiles(ext);
            expect(carried, `外の md の隣に HTML が無い: ${carried}`).toContain('files/page.html');
            assertHtmlResolves(path.join(ext, 'files', 'page.html'), { within: ext, keep: localRefsOf(path.join(note, 'files', 'page.html')).filter((r) => !isInside(r.abs, note)).map((r) => r.raw) });
            await sleep(QUEUE_WAIT_MS);
            expect(outsideNotices(h), h.warnings.join(' / ')).toHaveLength(1);

            // 別の note の md の subpage リンク → このツリー = note へ随伴転送（registerSubpageFromMdCore）
            const other = tmp('hep-n23-other-');
            const outside = seedHtmlNextToMd(other);
            put(path.join(other, 'src.md'), '# Src\n\n[[Sub]](sub.md)\n');
            put(path.join(other, 'sub.md'), '# Sub\n\n[📎 page](files/page.html)\n');
            n.fm.openFile(n.fm.getFilePathById(n.fm.findFirstFileId()));
            expect(nep.registerSubpageFromMdCore(n.fm, { href: 'sub.md', sourceMdPath: path.join(other, 'src.md') }, null, 0, n.sender)).toBe(true);
            expect(fs.existsSync(path.join(note, 'files', 'page-1.html')), `note に HTML が無い: ${listFiles(note)}`).toBe(true);
            assertHtmlResolves(path.join(note, 'files', 'page-1.html'), { within: note, keep: [outside] });
            await sleep(QUEUE_WAIT_MS);
            expect(outsideNotices(h), h.warnings.join(' / ')).toHaveLength(2);
        } finally { h.dispose(); }
    });
});

// ────────────────────────────────────────────
// spec 20261119-1746 F7 / F5 / SEC-1: drop の通知・viewer の Export・viewer を開く message（3 provider）
// ────────────────────────────────────────────

test.describe('provider の配線: drop の通知・viewer の Export・viewer を開く message', () => {
    /** x.html（隣の ok.png と、フォルダの外の outside.png を参照）と、同じ形の site/index.html を持つフォルダ */
    function makeDropSet() {
        const root = tmp('hep-f7-');
        put(path.join(root, 'outside.png'), 'PNG-outside');
        const dir = path.join(root, 'drop');
        put(path.join(dir, 'ok.png'), 'PNG-ok');
        put(path.join(dir, 'x.html'), '<img src="ok.png"><img src="../outside.png">');
        put(path.join(dir, 'site', 'in.png'), 'PNG-in');
        put(path.join(dir, 'site', 'index.html'), '<img src="in.png"><img src="../../outside.png">');
        return { html: path.join(dir, 'x.html'), site: path.join(dir, 'site') };
    }

    test('AC-3 OP / NEP: ファイルとフォルダを一緒にエクスプローラーから落とすと、外の参照の案内は drop ごとに 1 回（drop の結果は待ち行列 — F7）', async () => {
        const h = makeHost();
        try {
            const d = makeDropSet();
            const uris = [url.pathToFileURL(d.html).href, url.pathToFileURL(d.site).href];
            // standalone outliner
            const fp = await openOutliner(h, makeOut(tmp('hep-f7-op-')));
            await fp.send({ type: 'dropVscodeUrisImport', uris: [uris[0]], targetNodeId: null, position: 'root-end' });
            // ファイルの側の案内はすぐには出ない（待ち行列 — 同じ drop のフォルダ側の結果を待つ）
            expect(outsideNotices(h), h.warnings.join(' / ')).toHaveLength(0);
            await sleep(QUEUE_WAIT_MS);
            expect(outsideNotices(h), h.warnings.join(' / ')).toHaveLength(1);

            h.warnings.length = 0;
            await fp.send({ type: 'dropVscodeUrisImport', uris, targetNodeId: null, position: 'root-end' });
            await sleep(QUEUE_WAIT_MS);
            const op = outsideNotices(h);
            expect(op, `OP: 1 回の drop で案内が 1 回でない: ${h.warnings.join(' / ')}`).toHaveLength(1);
            expect(op[0]).toContain('x.html (+1)');
            expect(op[0]).toMatch(/^2 file\(s\)/);

            // Notes の outliner
            h.warnings.length = 0;
            const { platform, sender } = await openNotes(h, tmp('hep-f7-nep-'));
            await platform.dropVscodeUrisImport(uris, null, 'root-end', sender);
            await sleep(QUEUE_WAIT_MS);
            const nep = outsideNotices(h);
            expect(nep, `NEP: 1 回の drop で案内が 1 回でない: ${h.warnings.join(' / ')}`).toHaveLength(1);
            expect(nep[0]).toContain('x.html (+1)');
        } finally { h.dispose(); }
    });

    /** files/report.html（../images/chart.png・style.css の中の画像・<a href> の PDF・note の外の絶対パス）を持つ note */
    function makeExportNote() {
        const note = tmp('hep-exp-');
        const outside = path.join(tmp('hep-exp-out-'), 'secret.png');
        put(outside, 'SECRET');
        put(path.join(note, 'images', 'chart.png'), 'PNG-chart');
        put(path.join(note, 'images', 'bg.png'), 'PNG-bg');
        put(path.join(note, 'files', 'style.css'), 'body{background:url(../images/bg.png)}');
        put(path.join(note, 'files', 'doc.pdf'), 'PDF-doc');
        const html = path.join(note, 'files', 'report.html');
        const body = `<link rel="stylesheet" href="style.css"><img src="../images/chart.png"><a href="doc.pdf">pdf</a><img src="${outside}">`;
        put(html, body);
        return { note, html, body, outside };
    }

    test('AC-5 viewer の Export（standalone viewer・Notes・standalone outliner の 3 面）は HTML を参照先ごと保存先の隣の images/ files/ へ書き出し、外の参照の案内は 1 回（F5）', async () => {
        const h = makeHost();
        try {
            const x = makeExportNote();
            const { FileViewerProvider } = h.load('../../src/fileViewerProvider');
            const viewer = makeFakePanel();
            h.cleanups.push(() => viewer.dispose());
            await new FileViewerProvider(h.context).resolveCustomEditor({ uri: h.vscode.Uri.file(x.html) }, viewer.panel);
            const notes = await openNotes(h, tmp('hep-exp-nep-'));
            const outliner = await openOutliner(h, makeOut(tmp('hep-exp-op-')));
            const faces: Array<[string, () => Promise<unknown>]> = [
                ['standalone', () => viewer.send({ type: 'viewerExportFile' })],
                ['notes', () => notes.platform.viewerExportFile(x.html)],
                ['outliner', () => outliner.send({ type: 'viewerExportFile', filePath: x.html })],
            ];
            for (const [face, exportIt] of faces) {
                const dest = tmp(`hep-exp-${face}-`);
                const target = path.join(dest, 'report.html');
                h.vscode.window.showSaveDialog = async () => h.vscode.Uri.file(target);
                const before = outsideNotices(h).length;
                await exportIt();
                expect(listFiles(dest), `${face}: 参照先がそろっていない`).toEqual(
                    ['files/doc.pdf', 'files/style.css', 'images/bg.png', 'images/chart.png', 'report.html']);
                assertHtmlResolves(target, { within: dest, keep: [x.outside] });
                expect(outsideNotices(h).length - before, `${face}: 外の参照の案内が 1 回でない: ${h.warnings.join(' / ')}`).toBe(1);
                expect(read(x.html), `${face}: 元の HTML は触らない`).toBe(x.body);
            }
        } finally { h.dispose(); }
    });

    test('AC-5 viewer の Export: 上書きを選んだ保存先は先にゴミ箱へ移し、ゴミ箱が使えなければ残して -N の名前で書く。保存先が元の HTML なら何もしない。HTML でなければ今までどおり 1 ファイル（F5）', async () => {
        const h = makeHost();
        try {
            const note = tmp('hep-exp2-');
            put(path.join(note, 'images', 'a.png'), 'PNG-a');
            const html = path.join(note, 'files', 'page.html');
            const body = '<img src="../images/a.png">';
            put(html, body);
            const fp = await openOutliner(h, makeOut(tmp('hep-exp2-op-')));
            const trash = tmp('hep-exp2-trash-');
            let trashWorks = true;
            const deletes: Array<{ p: string; useTrash: boolean }> = [];
            h.vscode.workspace.fs.delete = async (u: { fsPath: string }, o?: { useTrash?: boolean }) => {
                deletes.push({ p: u.fsPath, useTrash: !!o?.useTrash });
                if (!o?.useTrash) { throw new Error('ゴミ箱を使わない削除はしない'); }
                if (!trashWorks) { throw new Error('trash unavailable'); }
                fs.renameSync(u.fsPath, path.join(trash, path.basename(u.fsPath)));
            };
            const exportTo = async (target: string, src = html) => {
                h.vscode.window.showSaveDialog = async () => h.vscode.Uri.file(target);
                await fp.send({ type: 'viewerExportFile', filePath: src });
            };

            // 上書き: 既存はゴミ箱へ（消えない）、同じ名前で書く
            const d1 = tmp('hep-exp2-d1-');
            put(path.join(d1, 'page.html'), 'OLD');
            await exportTo(path.join(d1, 'page.html'));
            expect(read(path.join(trash, 'page.html'))).toBe('OLD');
            expect(listFiles(d1)).toEqual(['images/a.png', 'page.html']);
            assertHtmlResolves(path.join(d1, 'page.html'), { within: d1 });

            // ゴミ箱が使えない: 既存は残し、-N の名前で書く（上書きで消さない）
            trashWorks = false;
            const d2 = tmp('hep-exp2-d2-');
            put(path.join(d2, 'page.html'), 'OLD-2');
            await exportTo(path.join(d2, 'page.html'));
            expect(read(path.join(d2, 'page.html'))).toBe('OLD-2');
            expect(listFiles(d2)).toEqual(['images/a.png', 'page-1.html', 'page.html']);
            assertHtmlResolves(path.join(d2, 'page-1.html'), { within: d2 });

            // 保存先 = 元の HTML: ゴミ箱へ移さず・何も書かない
            trashWorks = true;
            const nDeletes = deletes.length;
            await exportTo(html);
            expect(deletes.length, '元の HTML をゴミ箱へ移そうとした').toBe(nDeletes);
            expect(read(html)).toBe(body);
            expect(listFiles(note)).toEqual(['files/page.html', 'images/a.png']);

            // 元が読めない（消えた）: 保存先の既存はゴミ箱へ移さず、失敗の案内だけ
            const d4 = tmp('hep-exp2-d4-');
            put(path.join(d4, 'gone.html'), 'KEEP');
            const n4 = deletes.length;
            const w4 = h.warnings.length;
            await exportTo(path.join(d4, 'gone.html'), path.join(note, 'files', 'gone.html'));
            expect(deletes.length, '元が無いのに保存先をゴミ箱へ移した').toBe(n4);
            expect(read(path.join(d4, 'gone.html'))).toBe('KEEP');
            expect(h.warnings.length).toBe(w4 + 1);

            // HTML でないファイル: 今までどおり 1 ファイルのコピー
            const pdf = path.join(note, 'files', 'doc.pdf');
            put(pdf, 'PDF');
            const d3 = tmp('hep-exp2-d3-');
            await exportTo(path.join(d3, 'doc.pdf'), pdf);
            expect(listFiles(d3)).toEqual(['doc.pdf']);
            expect(deletes.every((x) => x.useTrash)).toBe(true);
        } finally { h.dispose(); }
    });

    test('AC-11 NEP / OP: viewer を開く message（note 面・sidepanel・file タブ・outliner の 📎）は html のとき host が実体で確かめた一覧を載せる（SEC-1）', async () => {
        const h = makeHost();
        try {
            const note = tmp('hep-v-');
            const secret = path.join(tmp('hep-v-secret-'), 'key.png');
            put(secret, 'SECRET');
            put(path.join(note, 'images', 'a.png'), 'PNG-a');
            const html = path.join(note, 'files', 'page.html');
            put(html, '<img src="../images/a.png"><img src="logo.png">');
            fs.symlinkSync(secret, path.join(note, 'files', 'logo.png'));   // note の中の symlink が外を指す
            const res = (p: string) => 'vscode-resource://' + p;            // makeFakePanel の asWebviewUri
            const expected = [res(path.join(note, 'images', 'a.png'))];

            const n = await openNotes(h, note);
            // note 面（Recent → tryShowNoteViewer）
            await n.platform.historyOpenFile(html, n.sender);
            expect(n.posted.find((m) => m.type === 'showNoteViewer')!.embedAllow).toEqual(expected);
            // sidepanel（Recent の Back / Forward → sidePanelManager.tryOpenViewerPanel）
            await n.platform.historyOpenInSidePanel(html, n.sender);
            expect(n.fp.posted.find((m) => m.type === 'openViewerPanel')!.embedAllow).toEqual(expected);
            // file タブ（node の 📎 を新しいタブで → openFileInWebviewTabImpl）: タブの state（extra）に載る
            const outPath: string = n.fm.getCurrentFilePath();
            const data = JSON.parse(read(outPath));
            data.rootIds = ['n1'];
            data.nodes = { ...(data.nodes || {}), n1: { id: 'n1', parentId: null, children: [], text: 'page', filePath: path.relative(path.dirname(outPath), html) } };
            fs.writeFileSync(outPath, JSON.stringify(data));
            await n.platform.openNodeFileInTab('n1', outPath, n.sender);
            const tab = n.fp.posted.find((m) => m.type === 'openInWebviewTab');
            expect(tab, 'openInWebviewTab が無い').toBeTruthy();
            expect(tab!.extra).toEqual({ viewerKind: 'html', viewerFileUri: res(html), viewerEmbedAllow: expected });

            // standalone outliner の node の 📎（openAttachedFile → tryOpenViewerPanel）
            const opDir = tmp('hep-v-op-');
            put(path.join(opDir, 'images', 'b.png'), 'PNG-b');
            const opHtml = path.join(opDir, 'files', 'p.html');
            put(opHtml, '<img src="../images/b.png">');
            const op = await openOutliner(h, makeOut(opDir, {
                rootIds: ['n1'], nodes: { n1: { id: 'n1', parentId: null, children: [], text: 'p', filePath: 'files/p.html' } },
            }));
            await op.send({ type: 'openAttachedFile', nodeId: 'n1' });
            expect(op.posted.find((m) => m.type === 'openViewerPanel')!.embedAllow).toEqual([res(path.join(opDir, 'images', 'b.png'))]);
        } finally { h.dispose(); }
    });
});
