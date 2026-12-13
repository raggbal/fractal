/**
 * sidepanel-md-links-matrix.spec.ts — サイドパネルの md のリンクの開き方の表（面 × リンクの種類 × 修飾）。
 *
 * 不具合（2026-12-13 ユーザー報告）: Notes のサイドパネルの md で、サブページのリンク `[[aaa]](1797146601071.md)` を Cmd+Shift+クリック
 *（新しいタブ — ADRL-0112）すると「File not found: 1797146601071.md」。ふつうのクリックは開け、メインペインの md の Cmd+Shift+クリックも開けた。
 * 原因: SidePanelHostBridge.openLinkInTab（editor.js）がサイドパネルの md のパスを付けずに _mainHost.openLinkInTab(href) へ渡していた。
 * _mainHost.openLinkInTab はヘッダーの「タブで開く」の絶対パスの口なので、相対の href は host の作業フォルダ（Notes: openFileInWebviewTab /
 * openFileInEditor）・メインの document（VS Code の md エディタ）・Uri.file(href)（VS Code の outliner）から解かれた。キャンバスのリンクだけは
 * 2026-12-13 のレビューで別の口（openCanvasAttachment / openLink）へ逃がしてあったので、md・📎・フォルダ・URL・見出し・In-App のリンクが残っていた。
 *
 * 期待（表 — EXPECT）: どの修飾でも、メインペインの md と同じ先を開く。サイドパネルのリンクはサイドパネルの md から解く。
 *   Notes = メインペインの md の notesMdOpenLink / notesMdOpenLinkInTab と同じ（見出しだけはそれぞれ自分の md の中で動く）
 *   VS Code の md エディタ・outliner（単体）= VS Code の md エディタのリンク（openMdLinkInVscodeTab）と同じ VS Code のタブ。ふつうのクリックの md は
 *   サイドパネルの中で開く（戻る / 進む — Notes のサイドパネルと同じ）
 *   中ボタン = 絵のカードだけ新しいタブ（ほかのリンクは何もしない — VS Code の webview が既定の動きを止める。メインペインも同じ）
 *
 * 面（SURFACES）: 本物の webview（editor.js・SidePanelHostBridge・共有 factory sidepanel-bridge-methods.js）⇄ 本物の host（mock は vscode だけ）。
 * - Notes（test/utils/caa-harness.ts — standalone-notes.html ⇄ 本物の NotesEditorProvider）
 *     notes/main-md            メインペインの md（基準の行）
 *     notes/side-md-of-page    .out のページのノードのアイコンで開いたサイドパネルの md（報告の手順。md は note の直下）
 *     notes/side-md-in-subdir  メインペインの md のリンクで開いた sub/side.md（メインの md・note の直下・作業フォルダのどれから解いても違う先になる）
 * - VS Code 単体（本番の webview の HTML — provider 自身が組む getWebviewContent / getOutlinerWebviewContent と本番の vscode-host-bridge.js /
 *   outliner-host-bridge.js を Chromium で開き、acquireVsCodeApi の代わりに本物の provider の受け口へ渡す）
 *     vscode-md/main-md        VS Code の md エディタのメインの md（基準の行）
 *     vscode-md/side-md        同じ webview のサイドパネルの sub/side.md（本番には開く道が無い — v0.207.23 でリンクは VS Code のタブ固定。
 *                              host の SidePanelManager.handleOpenLink に sidePanelOpenLink を渡して開く）
 *     outliner/side-md-of-page VS Code の outliner のページのアイコンで開いたサイドパネルの md（pageDir = plan/ の下）
 *
 * 観るもの（effects）: host が開いたもの — webview への openInWebviewTab / openSidePanel / openViewerPanel / scrollToAnchor・
 * notesNavigateInAppLink（今のタブ）、vscode.commands（vscode.openWith / vscode.open / fractal.navigateInAppLink）、vscode.env.openExternal。
 * 通知（「File not found」など）は 1 つも出ない。サイドパネルからヘッダーの「タブで開く」の口（openLinkInTab）へは何も送らない。
 *
 * 直す前に落ちることの確かめ（2026-12-13 に実施）: 作業ツリーの src を /tmp/spmd-before/src へ写し、この直しで触った src の 9 ファイルだけ
 * `git show HEAD:<file>` に戻す（node_modules・vendor・media は symlink）。そこで test/build-standalone-notes.js を回した html を 3100 で配り
 *（testDir = このリポジトリの test・baseURL = 3100 の設定）、CAA_SRC=/tmp/spmd-before/src で回すと 334 件のうち 40 件が落ちる =
 * Notes のサイドパネル（ページ 11・サブフォルダ 4）・VS Code の outliner のサイドパネル 11 の Cmd/Ctrl+Shift+クリック（報告の
 * notes/side-md-of-page subpage-md mod-shift-click は「File not found: 1797146601071.md」で何も開かない）と、VS Code の md エディタのサイドパネル 14
 *（Cmd/Ctrl+Shift+クリック 12 — メインの md の dir の同名のファイルを開く・openLinkInTab へ送る／📎 のクリック・Cmd/Ctrl+クリック 2 — ビューアの無い webview
 * へ openViewerPanel を送るだけ）。ほかの 294 件（メインペインの md・ふつうのクリック・キャンバス・画像・中ボタン）は直す前も通る
 */
import { test, expect, Page } from '@playwright/test';
import * as fs from 'fs';
import * as path from 'path';
import { pathToFileURL } from 'url';
import { bootNotes, cleanupTmp, makeProviderHost, tmp, sleep, stickyCanvasText, SRC, MOD, MAIN_MD, SIDE_MD } from '../utils/caa-harness';

test.afterAll(() => { cleanupTmp(); });
test.use({ viewport: { width: 1400, height: 900 } });
// 1 セル = 本物の webview と host を 1 つずつ起こす（重い。混んだ機械でも落ちないよう待ちを長めに）
test.describe.configure({ timeout: 120_000 });
const WAIT = 20_000;

// ── 表 ──

type Kind = 'subpage-md' | 'md-link' | 'file' | 'canvas-card' | 'canvas-link' | 'image' | 'folder' | 'url' | 'anchor'
    | 'inapp-md' | 'inapp-out' | 'inapp-node' | 'inapp-page' | 'inapp-canvas' | 'inapp-file';
type Mod = 'click' | 'mod-click' | 'mod-shift-click' | 'middle-click' | 'dblclick-open-in-new-tab';
type Family = 'notes' | 'vscode-main' | 'vscode-side' | 'outliner-side';
type Holder = 'main' | 'side';
type Effect = string[];
type SurfaceId = 'notes/main-md' | 'notes/side-md-of-page' | 'notes/side-md-in-subdir' | 'vscode-md/main-md' | 'vscode-md/side-md' | 'outliner/side-md-of-page';

/** 置き場（md の dir）に依る種類 */
const BASE_KINDS: Kind[] = ['subpage-md', 'md-link', 'file', 'canvas-card', 'canvas-link', 'image', 'folder'];
/** 置き場に依らない種類（host が id・URL で解く） */
const OTHER_KINDS: Kind[] = ['url', 'anchor', 'inapp-md', 'inapp-out', 'inapp-node', 'inapp-page', 'inapp-canvas', 'inapp-file'];
const ALL_KINDS: Kind[] = [...BASE_KINDS, ...OTHER_KINDS];
const MODS: Mod[] = ['click', 'mod-click', 'mod-shift-click', 'middle-click'];

const SUBPAGE = '1797146601071.md';
const URL_HREF = 'https://example.com/spmd';
const ANCHOR = 'section-two';

/** 1 つの md（リンクを書いた md）から見た、リンクの先（絶対パス）と In-App リンクの href */
interface Ctx {
    holder: Holder;
    abs: { subpage: string; other: string; file: string; canvas: string; image: string; folder: string; page: string };
    inapp: Record<string, string>;
    viewerTextViewType: string;
}

const none = (): Effect[] => [];
/** 修飾ごとの期待（中ボタンは絵のカード以外は何もしない） */
function byMod(m: Mod, o: { click: Effect[]; modClick?: Effect[]; modShift: Effect[]; middle?: Effect[]; dbl?: Effect[] }): Effect[] {
    switch (m) {
        case 'click': return o.click;
        case 'mod-click': return o.modClick || o.click;   // ADRL-0112 決定 2: Cmd/Ctrl 単独 = ふつうに開く
        case 'mod-shift-click': return o.modShift;
        case 'middle-click': return o.middle || [];
        case 'dblclick-open-in-new-tab': return o.dbl || [];
    }
}

/**
 * 期待の表。notes はメインペインの md（基準）とサイドパネルの md で同じ表（見出しだけはそれぞれ自分の md の中 — c.holder）。
 * VS Code 単体のサイドパネルは md エディタのメインの md と同じ新しいタブ（ふつうのクリックの md はサイドパネルの中で開く）
 */
function expected(family: Family, kind: Kind, m: Mod, c: Ctx): Effect[] {
    const self = c.holder;
    const inapp = (href: string, modShift?: Effect[]) => byMod(m, { click: [['command', href]], modShift: modShift || [['command', href]] });
    if (family === 'notes') {
        switch (kind) {
            case 'subpage-md': return byMod(m, { click: [['sidepanel', c.abs.subpage]], modShift: [['tab', 'md', c.abs.subpage]] });
            case 'md-link': return byMod(m, { click: [['sidepanel', c.abs.other]], modShift: [['tab', 'md', c.abs.other]] });
            case 'file': return byMod(m, { click: [['viewer', c.abs.file]], modShift: [['external', c.abs.file]] });
            case 'canvas-card': return byMod(m, { click: [], modClick: [['current', c.abs.canvas]], modShift: [['tab', 'canvas', c.abs.canvas]], middle: [['tab', 'canvas', c.abs.canvas]] });
            case 'canvas-link': return byMod(m, { click: [['current', c.abs.canvas]], modShift: [['tab', 'canvas', c.abs.canvas]] });
            case 'image': return byMod(m, { click: [], modShift: [], dbl: [['open', c.abs.image]] });
            case 'folder': return byMod(m, { click: [['external', c.abs.folder]], modShift: [['external', c.abs.folder]] });
            case 'url': return byMod(m, { click: [['external', URL_HREF]], modShift: [['external', URL_HREF]] });
            case 'anchor': return byMod(m, { click: [['scroll', self, ANCHOR]], modShift: [['scroll', self, ANCHOR]] });
            case 'inapp-page': return inapp(c.inapp[kind], [['tab', 'md', c.abs.page]]);
            case 'inapp-canvas': return inapp(c.inapp[kind], [['tab', 'canvas', c.abs.canvas]]);
            default: return inapp(c.inapp[kind]);
        }
    }
    const editorTab = (p: string): Effect[] => [['openWith', p, 'fractal.editor']];
    const canvasTab: Effect[] = [['openWith', c.abs.canvas, 'fractal.canvas']];
    const fileTab: Effect[] = [['openWith', c.abs.file, c.viewerTextViewType]];
    const side = family !== 'vscode-main';
    switch (kind) {
        case 'subpage-md': return byMod(m, { click: side ? [['sidepanel', c.abs.subpage]] : editorTab(c.abs.subpage), modShift: editorTab(c.abs.subpage) });
        case 'md-link': return byMod(m, { click: side ? [['sidepanel', c.abs.other]] : editorTab(c.abs.other), modShift: editorTab(c.abs.other) });
        // outliner の webview にはビューアのサイドパネルがある（ADRL-0138 — サイドパネルの md の上に重ねる）。md エディタの webview には無い → タブ
        case 'file': return byMod(m, { click: family === 'outliner-side' ? [['viewer', c.abs.file]] : fileTab, modShift: fileTab });
        case 'canvas-card': return byMod(m, { click: [], modClick: canvasTab, modShift: canvasTab, middle: canvasTab });
        case 'canvas-link': return byMod(m, { click: canvasTab, modShift: canvasTab });
        case 'image': return byMod(m, { click: [], modShift: [], dbl: [['open', c.abs.image]] });
        case 'folder': return byMod(m, { click: [['external', c.abs.folder]], modShift: [['external', c.abs.folder]] });
        case 'url': return byMod(m, { click: [['external', URL_HREF]], modShift: [['external', URL_HREF]] });
        case 'anchor': return byMod(m, { click: [['scroll', self, ANCHOR]], modShift: [['scroll', self, ANCHOR]] });
        default: return inapp(c.inapp[kind]);
    }
}

// ── 中身（リンクを書いた md と、その先） ──

const SVG = '<svg xmlns="http://www.w3.org/2000/svg" width="160" height="80"><rect width="160" height="80" fill="#4a90d9"/></svg>';

/** md の dir に、その md のリンクの先を置く（サブページ・ふつうの md・📎・画像・フォルダ） */
function writeTargets(dir: string): void {
    fs.mkdirSync(path.join(dir, 'files'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'images'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'docs'), { recursive: true });
    fs.writeFileSync(path.join(dir, SUBPAGE), '# aaa\n\nサブページ\n');
    fs.writeFileSync(path.join(dir, 'other.md'), '# other\n\nふつうの md\n');
    fs.writeFileSync(path.join(dir, 'files', 'report.txt'), '報告\n');
    fs.writeFileSync(path.join(dir, 'images', 'pic.svg'), SVG);
    fs.writeFileSync(path.join(dir, 'docs', 'readme.txt'), '資料\n');
}

/** リンクを書いた md の本文（canvasHref = その md からキャンバスへの相対 URL） */
function holderMd(title: string, canvasHref: string, inapp: Record<string, string>, extra?: string): string {
    return [
        `# ${title}`, '',
        `[[aaa]](${SUBPAGE})`, '',
        '[other](other.md)', '',
        '[📎 report.txt](files/report.txt)', '',
        `[[ボード]](${canvasHref})`, '',
        `[ボードへ](${canvasHref})`, '',
        '![pic](images/pic.svg)', '',
        '[資料](docs/)', '',
        `[web](${URL_HREF})`, '',
        `[節へ](#${ANCHOR})`, '',
        `[In-App md](${inapp['inapp-md']})`, '',
        `[In-App out](${inapp['inapp-out']})`, '',
        `[In-App node](${inapp['inapp-node']})`, '',
        `[In-App page](${inapp['inapp-page']})`, '',
        `[In-App canvas](${inapp['inapp-canvas']})`, '',
        `[In-App file](${inapp['inapp-file']})`, '',
        ...(extra ? [extra, ''] : []),
        '## Section two', '',
        'end', '',
    ].join('\n');
}

/** リンクの要素（その md の editor の中） */
function linkLocator(page: Page, scope: string, kind: Kind, c: { canvasHref: string; inapp: Record<string, string> }) {
    const a = (href: string) => page.locator(`${scope} a[href="${href}"]`).first();
    switch (kind) {
        case 'subpage-md': return a(SUBPAGE);
        case 'md-link': return a('other.md');
        case 'file': return a('files/report.txt');
        // 絵のカードは絵の所を押す（「開く」の所は今のタブ — 別の口）
        case 'canvas-card': return page.locator(`${scope} a.md-canvas-embed[data-markdown-path="${c.canvasHref}"] .md-canvas-pic`).first();
        case 'canvas-link': return page.locator(`${scope} a.link-canvas[href="${c.canvasHref}"]`).first();
        case 'image': return page.locator(`${scope} img[data-markdown-path="images/pic.svg"]`).first();
        case 'folder': return a('docs/');
        case 'url': return a(URL_HREF);
        case 'anchor': return a('#' + ANCHOR);
        default: return a(c.inapp[kind]);
    }
}

// ── 本番と同じ形の webview の URI（editor.js の cleanImageSrc が画像の絶対パスへ戻せる形）と、その中身を disk から配る ──

const WEBVIEW_ORIGIN = 'https://file+.vscode-resource.vscode-cdn.net';
const webviewUri = (fsPath: string): string => WEBVIEW_ORIGIN + pathToFileURL(fsPath).pathname;
const WEBVIEW_RESOURCE = /^https:\/\/file(\+|%2B)\.vscode-resource\.vscode-cdn\.net\//i;

async function serveWebviewResources(page: Page): Promise<void> {
    await page.route(WEBVIEW_RESOURCE, async (route) => {
        const u = new URL(route.request().url());
        const p = decodeURIComponent(u.pathname);
        try {
            if (fs.statSync(p).isFile()) { await route.fulfill({ path: p }); return; }
        } catch { /* 無い */ }
        await route.fulfill({ status: 404, body: '' });
    });
    // 外へは出ない（Google Fonts・万一の新しいタブ）
    await page.context().route(/^https?:\/\/(example\.com|fonts\.googleapis\.com|fonts\.gstatic\.com)\//, (route) => route.fulfill({ status: 204, body: '' }));
    page.context().on('page', (p) => { if (p !== page) { void p.close().catch(() => undefined); } });
}

/**
 * VS Code の webview の外枠（index.html の handleAuxClick）と同じく、リンクの中ボタンのクリックの既定の動き（ブラウザの新しいタブ）を止める。
 * 本番の webview では md のふつうのリンクの中ボタンは何もしない（editor.js が受けるのは絵のカードだけ — 先に stopPropagation）
 */
async function likeVscodeWebview(page: Page): Promise<void> {
    await page.addInitScript(() => {
        window.addEventListener('auxclick', (e) => {
            if (e.button !== 1) { return; }
            for (const n of e.composedPath()) {
                const el = n as HTMLAnchorElement;
                if (el && el.tagName && String(el.tagName).toLowerCase() === 'a' && el.href) { e.preventDefault(); return; }
            }
        });
    });
}

// ── 観る口（effects） ──

interface Recorder {
    hostOut: any[];
    externals: string[];
    opened: () => Array<{ cmd: string; args: any[] }>;
    notices: () => string[];
    sentTypes: () => string[];
}
interface Mark { out: number; ext: number; opened: number; notices: number; sent: number }

const fsOf = (u: any): string => String(u && (u.fsPath || (typeof u.toString === 'function' ? u.toString() : u)));

/** host が webview へ送ったもの・vscode.env.openExternal を記録する（In-App リンクのコマンドは記録だけ — 中身は extension.ts の糊） */
function record(h: any, sentTypes: () => string[]): Recorder {
    const hostOut: any[] = [];
    const push = h.out.push.bind(h.out);
    h.out.push = (...items: any[]) => { hostOut.push(...items); return push(...items); };
    const externals: string[] = [];
    h.vscode.env.openExternal = async (u: any) => { externals.push(fsOf(u)); return true; };
    h.vscode.commands.registerCommand('fractal.navigateInAppLink', async () => undefined);
    return { hostOut, externals, opened: () => h.opened, notices: () => h.notices, sentTypes };
}
function mark(r: Recorder): Mark {
    return { out: r.hostOut.length, ext: r.externals.length, opened: r.opened().length, notices: r.notices().length, sent: r.sentTypes().length };
}
function effectsSince(r: Recorder, k: Mark): Effect[] {
    const eff: Effect[] = [];
    for (const m of r.hostOut.slice(k.out)) {
        if (!m || typeof m.type !== 'string') { continue; }
        if (m.type === 'openInWebviewTab') { eff.push(['tab', String(m.kind || 'md'), String(m.filePath)]); }
        else if (m.type === 'openSidePanel') { eff.push(['sidepanel', String(m.filePath)]); }
        else if (m.type === 'openViewerPanel') { eff.push(['viewer', String(m.filePath)]); }
        else if (m.type === 'scrollToAnchor') { eff.push(['scroll', 'main', String(m.anchor)]); }
        else if (m.type === 'sidePanelMessage' && m.data && m.data.type === 'scrollToAnchor') { eff.push(['scroll', 'side', String(m.data.anchor)]); }
        else if (m.type === 'notesNavigateInAppLink' && m.mdFilePath) { eff.push(['current', String(m.mdFilePath)]); }
    }
    for (const o of r.opened().slice(k.opened)) {
        if (o.cmd === 'vscode.openWith') { eff.push(['openWith', fsOf(o.args[0]), String(o.args[1])]); }
        else if (o.cmd === 'vscode.open') { eff.push(['open', fsOf(o.args[0])]); }
        else if (o.cmd === 'fractal.navigateInAppLink') { eff.push(['command', String(o.args[0])]); }
    }
    for (const x of r.externals.slice(k.ext)) { eff.push(['external', x]); }
    return eff;
}

// ── 面 ──

interface Surface {
    page: Page;
    rec: Recorder;
    pump: () => Promise<void>;
    holder: Holder;
    scope: string;
    ctx: Ctx;
    canvasHref: string;
    dispose: () => void;
}

const SURFACES: Array<{ id: SurfaceId; family: Family; kinds: Kind[] }> = [
    { id: 'notes/main-md', family: 'notes', kinds: ALL_KINDS },
    { id: 'notes/side-md-of-page', family: 'notes', kinds: ALL_KINDS },
    { id: 'notes/side-md-in-subdir', family: 'notes', kinds: BASE_KINDS },
    { id: 'vscode-md/main-md', family: 'vscode-main', kinds: ALL_KINDS },
    { id: 'vscode-md/side-md', family: 'vscode-side', kinds: ALL_KINDS },
    { id: 'outliner/side-md-of-page', family: 'outliner-side', kinds: ALL_KINDS },
];

const nodeOf = (id: string, text: string, extra: Record<string, unknown> = {}) => Object.assign({
    id, parentId: null, children: [], text, tags: [], isPage: false, pageId: null, collapsed: false, checked: null, subtext: '', images: [], filePath: null,
}, extra);

/** Notes（caa-harness — 本物の NotesEditorProvider）。.out「計画」（ページのノード pg / ふつうのノード n2）・md「メイン」「リンク先」・ツリーのファイル・キャンバス */
async function bootNotesSurface(page: Page, id: SurfaceId): Promise<Surface> {
    let fx: { outPath: string; pagePath: string; mainMd: string; sideMd: string; inapp: Record<string, string> } = null as any;
    await likeVscodeWebview(page);
    await serveWebviewResources(page);
    const env = await bootNotes(page, {
        webviewUri,
        setup: (note, NFM) => {
            const CM = require(path.join(SRC, 'shared', 'canvas-model.js'));
            const fm = new NFM(note);
            fm.loadStructure();
            const outPath: string = fm.createFile('計画', null, null);
            const od = JSON.parse(fs.readFileSync(outPath, 'utf8'));
            od.nodes = { pg: nodeOf('pg', 'ページ', { isPage: true, pageId: 'page-1' }), n2: nodeOf('n2', 'ふつうのノード') };
            od.rootIds = ['pg', 'n2'];
            fs.writeFileSync(outPath, JSON.stringify(od, null, 2));
            fm.openFile(outPath);
            const pagePath: string = fm.getPageFilePath('page-1');
            const mainMd: string = fm.createMarkdownFile('メイン', null, null);
            const linkMd: string = fm.createMarkdownFile('リンク先', null, null);
            const srcTxt = path.join(path.dirname(note), 'spec.txt');
            fs.writeFileSync(srcTxt, 'spec\n');
            const fileItem = fm.registerTreeFileFromPath(srcTxt, 'spec.txt', null, 0);
            fs.writeFileSync(path.join(note, 'board1.canvas'), stickyCanvasText(CM, 'board1', 'ボード', '付箋のことば'));
            const outId = path.basename(outPath, '.out');
            const inapp = {
                'inapp-md': `fractal://note/Note/md/${path.basename(linkMd, '.md')}`,
                'inapp-out': `fractal://note/Note/${outId}`,
                'inapp-node': `fractal://note/Note/${outId}/n2`,
                'inapp-page': `fractal://note/Note/${outId}/page/page-1`,
                'inapp-canvas': 'fractal://note/Note/canvas/board1',
                'inapp-file': `fractal://note/Note/file/${fileItem.id}`,
            };
            writeTargets(note);
            writeTargets(path.join(note, 'sub'));
            const sideMd = path.join(note, 'sub', 'side.md');
            fs.writeFileSync(pagePath, holderMd('ページ', 'board1.canvas', inapp));
            fs.writeFileSync(mainMd, holderMd('メイン', 'board1.canvas', inapp, '[サイド](sub/side.md)'));
            fs.writeFileSync(sideMd, holderMd('サイド', '../board1.canvas', inapp));
            fx = { outPath, pagePath, mainMd, sideMd, inapp };
        },
        open: () => (id === 'notes/side-md-of-page' ? fx.outPath : fx.mainMd),
    });
    // 本番と同じく登録した note の一覧を持つ（In-App のページのリンクの新しいタブ — resolveFractalPageToAbsPath）
    env.provider.setFolderProvider({ refresh: () => undefined, getFolders: () => [env.note], getAllFolders: () => [env.note] });
    const rec = record(env.h, () => env.sent.map((m: any) => String(m.type)));
    let holder: Holder = 'main';
    let holderPath = fx.mainMd;
    let canvasHref = 'board1.canvas';
    if (id === 'notes/main-md') {
        await expect(page.locator(MAIN_MD + ' a[href="other.md"]')).toHaveCount(1, { timeout: WAIT });
    } else if (id === 'notes/side-md-of-page') {
        holder = 'side';
        holderPath = fx.pagePath;
        await page.locator('.outliner-node[data-id="pg"] .outliner-page-icon').click();
        await expect.poll(async () => { await env.pump(); return page.locator('.side-panel.open').count(); }, { timeout: WAIT }).toBe(1);
    } else {
        holder = 'side';
        holderPath = fx.sideMd;
        canvasHref = '../board1.canvas';
        await page.locator(MAIN_MD + ' a[href="sub/side.md"]').click();
        await expect.poll(async () => { await env.pump(); return page.locator('.side-panel.open').count(); }, { timeout: WAIT }).toBe(1);
    }
    const scope = holder === 'main' ? MAIN_MD : SIDE_MD;
    await expect(page.locator(scope + ' h1')).toHaveText(holder === 'main' ? 'メイン' : (id === 'notes/side-md-of-page' ? 'ページ' : 'サイド'), { timeout: WAIT });
    await expect(page.locator(scope + ' a[href="other.md"]')).toHaveCount(1, { timeout: WAIT });
    await env.pump();
    const dir = path.dirname(holderPath);
    return {
        page, rec, holder, scope, canvasHref,
        pump: async () => { await env.pump(); },
        ctx: {
            holder,
            abs: {
                subpage: path.join(dir, SUBPAGE), other: path.join(dir, 'other.md'), file: path.join(dir, 'files', 'report.txt'),
                canvas: path.join(env.note, 'board1.canvas'), image: path.join(dir, 'images', 'pic.svg'), folder: path.join(dir, 'docs/'),
                page: fx.pagePath,
            },
            inapp: fx.inapp,
            viewerTextViewType: '',
        },
        dispose: () => env.dispose(),
    };
}

/**
 * VS Code 単体（md エディタ / outliner）: 本物の provider（vscode の stub — caa-harness の makeProviderHost）が組んだ本番の webview の HTML を
 * Chromium で開く。acquireVsCodeApi の代わりに webview の postMessage を本物の provider の受け口へ、provider の postMessage を window の message へ
 */
async function bootStandaloneSurface(page: Page, id: SurfaceId): Promise<Surface> {
    const root = tmp('spmd-');
    const inapp = {
        'inapp-md': 'fractal://note/Note/md/mdid1', 'inapp-out': 'fractal://note/Note/outid1', 'inapp-node': 'fractal://note/Note/outid1/n2',
        'inapp-page': 'fractal://note/Note/outid1/page/page-1', 'inapp-canvas': 'fractal://note/Note/canvas/board1', 'inapp-file': 'fractal://note/Note/file/fileid1',
    };
    const CM = require(path.join(SRC, 'shared', 'canvas-model.js'));
    fs.writeFileSync(path.join(root, 'board1.canvas'), stickyCanvasText(CM, 'board1', 'ボード', '付箋のことば'));
    let docPath: string;
    let holderPath: string;
    let canvasHref: string;
    const isMd = id.startsWith('vscode-md/');
    if (isMd) {
        docPath = path.join(root, 'main.md');
        holderPath = id === 'vscode-md/main-md' ? docPath : path.join(root, 'sub', 'side.md');
        canvasHref = id === 'vscode-md/main-md' ? 'board1.canvas' : '../board1.canvas';
        writeTargets(root);
        writeTargets(path.join(root, 'sub'));
        fs.writeFileSync(docPath, holderMd('メイン', 'board1.canvas', inapp));
        fs.writeFileSync(path.join(root, 'sub', 'side.md'), holderMd('サイド', '../board1.canvas', inapp));
    } else {
        docPath = path.join(root, 'plan.out');
        holderPath = path.join(root, 'plan', 'page-1.md');
        canvasHref = '../board1.canvas';
        fs.writeFileSync(docPath, JSON.stringify({
            version: 1, title: 'plan', pageDir: 'plan', imageDir: 'plan/images', fileDir: 'plan/files',
            rootIds: ['pg'], nodes: { pg: nodeOf('pg', 'ページ', { isPage: true, pageId: 'page-1' }) },
        }, null, 2));
        writeTargets(path.join(root, 'plan'));
        fs.writeFileSync(holderPath, holderMd('ページ', '../board1.canvas', inapp));
    }

    const h = makeProviderHost(root, { webviewUri });
    h.panel.webview.cspSource = 'https://*.vscode-cdn.net';
    // makeProviderHost は webview の HTML を組む module を stub にする（Notes の webview はテストの html）。ここは本番の HTML を使う
    const realHtml: Record<string, unknown> = {
        './webviewContent': h.load(path.join(SRC, 'webviewContent')),
        './outlinerWebviewContent': h.load(path.join(SRC, 'outlinerWebviewContent')),
    };
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const Module = require('module');
    const prevLoad = Module._load;
    Module._load = function (request: string, ...rest: unknown[]) {
        if (Object.prototype.hasOwnProperty.call(realHtml, request)) { return realHtml[request]; }
        return prevLoad.call(this, request, ...rest);
    };
    const viewerTextViewType = h.load(path.join(SRC, 'shared', 'viewer-target')).viewerViewType('text');
    const doc = {
        uri: h.vscode.Uri.file(docPath), fileName: docPath, isClosed: false, isDirty: false, isUntitled: false, eol: 1, version: 1,
        languageId: isMd ? 'markdown' : 'json',
        getText: () => { try { return fs.readFileSync(docPath, 'utf8'); } catch { return ''; } },
        get lineCount() { return this.getText().split('\n').length; },
        positionAt: () => ({ line: 0, character: 0 }), lineAt: () => ({ text: '', range: {} }),
        save: async () => true,
    };
    const token = { isCancellationRequested: false, onCancellationRequested: () => ({ dispose: () => undefined }) };
    const mod = h.load(path.join(SRC, isMd ? 'editorProvider' : 'outlinerProvider'));
    const Provider = isMd ? mod.AnyMarkdownEditorProvider : mod.OutlinerProvider;
    await new Provider(h.context).resolveCustomTextEditor(doc, h.panel, token);
    const html: string = h.panel.webview.html;
    expect(html, 'provider が本番の webview の HTML を組む').toContain('acquireVsCodeApi');

    const sent: string[] = [];
    const rec = record(h, () => sent);
    await likeVscodeWebview(page);
    await serveWebviewResources(page);
    await page.addInitScript(() => {
        const w = window as any;
        w.__spmdOut = [];
        w.acquireVsCodeApi = () => ({
            postMessage: (m: unknown) => { w.__spmdOut.push(JSON.parse(JSON.stringify(m))); },
            getState: () => undefined, setState: () => undefined,
        });
    });
    const url = `http://localhost:3000/__spmd__/${isMd ? 'md' : 'outliner'}.html`;
    await page.route(url, (route) => route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: html }));
    await page.goto(url);
    const pump = async (): Promise<void> => {
        for (let round = 0; round < 16; round++) {
            const msgs: any[] = await page.evaluate(() => (window as any).__spmdOut.splice(0));
            for (const m of msgs) {
                if (m && typeof m.type === 'string') { sent.push(m.type); }
                await h.onMessage(m);
            }
            await sleep(msgs.length ? 30 : 10);
            const out = h.out.splice(0);
            if (out.length) {
                await page.evaluate((list) => { for (const m of list) { window.postMessage(m, '*'); } }, out);
                await sleep(30);
            }
            if (!msgs.length && !out.length) { break; }
        }
    };
    await pump();

    let holder: Holder = 'side';
    if (id === 'vscode-md/main-md') {
        holder = 'main';
    } else if (id === 'vscode-md/side-md') {
        // 本番の VS Code の md エディタにはサイドパネルを開く道が無い — host の SidePanelManager（provider の受け口）に、メインの md から
        // sub/side.md へのリンクのクリックと同じ sidePanelOpenLink を渡して開く（openSidePanel の中身は本番の SidePanelManager.openFile が組む）
        await h.onMessage({ type: 'sidePanelOpenLink', href: 'sub/side.md', sidePanelFilePath: docPath });
        await pump();
    } else {
        await page.locator('.outliner-node[data-id="pg"] .outliner-page-icon').click({ timeout: WAIT });
        await pump();
    }
    const scope = holder === 'main' ? '#editor' : SIDE_MD;
    if (holder === 'side') { await expect.poll(async () => { await pump(); return page.locator('.side-panel.open').count(); }, { timeout: WAIT }).toBe(1); }
    await expect(page.locator(scope + ' h1')).toHaveText(holder === 'main' ? 'メイン' : (isMd ? 'サイド' : 'ページ'), { timeout: WAIT });
    await expect(page.locator(scope + ' a[href="other.md"]')).toHaveCount(1, { timeout: WAIT });
    await pump();
    const dir = path.dirname(holderPath);
    return {
        page, rec, holder, scope, canvasHref, pump,
        ctx: {
            holder,
            abs: {
                subpage: path.join(dir, SUBPAGE), other: path.join(dir, 'other.md'), file: path.join(dir, 'files', 'report.txt'),
                canvas: path.join(root, 'board1.canvas'), image: path.join(dir, 'images', 'pic.svg'), folder: path.join(dir, 'docs/'),
                page: '',
            },
            inapp,
            viewerTextViewType,
        },
        dispose: () => { Module._load = prevLoad; h.dispose(); },
    };
}

async function act(s: Surface, kind: Kind, m: Mod): Promise<void> {
    const el = linkLocator(s.page, s.scope, kind, { canvasHref: s.canvasHref, inapp: s.ctx.inapp });
    await expect(el, 'リンクの要素').toHaveCount(1, { timeout: WAIT });
    await el.scrollIntoViewIfNeeded();
    switch (m) {
        case 'click': await el.click(); break;
        case 'mod-click': await el.click({ modifiers: [MOD as 'Meta' | 'Control'] }); break;
        case 'mod-shift-click': await el.click({ modifiers: [MOD as 'Meta' | 'Control', 'Shift'] }); break;
        case 'middle-click': await el.click({ button: 'middle' }); break;
        case 'dblclick-open-in-new-tab':
            await el.dblclick();
            await s.page.locator('.image-overlay-toolbar button', { hasText: 'Open in New Tab' }).click();
            break;
    }
}

for (const sf of SURFACES) {
    test.describe(`SPMD-LINKS ${sf.id}`, () => {
        for (const kind of sf.kinds) {
            const mods: Mod[] = kind === 'image' ? [...MODS, 'dblclick-open-in-new-tab'] : MODS;
            for (const m of mods) {
                test(`SPMD-LINKS: ${sf.id} ${kind} ${m}`, async ({ page }) => {
                    const s = sf.id.startsWith('notes/') ? await bootNotesSurface(page, sf.id) : await bootStandaloneSurface(page, sf.id);
                    try {
                        const want = { effects: expected(sf.family, kind, m, s.ctx), notices: [] as string[] };
                        const k = mark(s.rec);
                        // 開いたものと通知（「File not found」など）を一緒に見る（違ったときに両方が diff に出る）
                        const observed = () => ({ effects: effectsSince(s.rec, k), notices: s.rec.notices().slice(k.notices) });
                        await act(s, kind, m);
                        if (want.effects.length) {
                            await expect.poll(async () => { await s.pump(); return observed(); }, { message: 'host が開いたもの・通知', timeout: WAIT }).toEqual(want);
                        }
                        // 遅れて届くもの（ほかの先を開く・通知）が無いことを見てから確かめる
                        await s.pump();
                        await sleep(150);
                        await s.pump();
                        expect(observed(), 'host が開いたもの（ほかの先を開かない）・通知（File not found などを出さない）').toEqual(want);
                        if (s.holder === 'side') {
                            expect(s.rec.sentTypes().slice(k.sent).filter((t) => t === 'openLinkInTab'),
                                'サイドパネルの md のリンクをヘッダーの「タブで開く」の絶対パスの口（openLinkInTab）へ送らない').toEqual([]);
                        }
                    } finally { s.dispose(); }
                });
            }
        }
    });
}
