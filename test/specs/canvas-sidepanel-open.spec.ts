/**
 * canvas-sidepanel-open.spec.ts — キャンバスのカードをサイドパネル・新しいタブで開く／マインドマップの Cmd+/
 * （spec 20261211-0047-canvas-sidepanel-open）
 *
 * CSP-AC-1: md のリンクカード（page・Fractal のビューアで見られるツリーの添付のリンクカードも）とファイルのカード（ビューアで見られる
 *   もの）の浮くパネル・右クリックに「サイドパネルで開く」、ファイルのカードに「新しいタブで開く」があり、押すとその開き方で開く（canvas は
 *   今のタブに残る）。カードを 1 つ選んで Cmd/Ctrl+/ でサイドパネルに開く（開けないカードでは処理しない — キーは外へ通す）。VS Code 単体の
 *   キャンバス（サイドパネルが無い）ではサイドパネルの操作も Cmd+/ も出さない（新しいタブは VS Code のタブ）
 * CSP-AC-2: マインドマップで md（page）・ファイルのノードを選んで Cmd/Ctrl+/ するとサイドパネルに開く（アウトライナーと同じ）
 *
 * ハーネス:
 * - Notes: test/build-standalone-notes.js → standalone-notes.html（本番と同じ notes-file-panel / notes-canvas-dispatcher / canvas.js /
 *   notes-tab-manager / outliner のサイドパネル）⇄ 本物の host（handleNotesMessage + NotesFileManager — mock は vscode だけ。platform の
 *   サイドパネル・タブの口は provider の代わりに記録し、provider と同じ返事（openSidePanel / openInWebviewTab）を webview に返す）
 * - VS Code 単体: test/build-standalone-canvas.js → standalone-canvas.html（本番 canvas-host-bridge.js と同じ口 — サイドパネルの口は無い）と、
 *   本物の CanvasProvider（vscode の stub）
 * - マインドマップ / アウトライナー: test/build-standalone-outliner.js → standalone-outliner.html
 */
import { test, expect, Page } from '@playwright/test';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

const MOD = process.platform === 'darwin' ? 'Meta' : 'Control';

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
        };
    } finally { Module._load = o; }
}
const H = loadNotesHost();
// eslint-disable-next-line @typescript-eslint/no-var-requires
const L = require('../../src/shared/inapp-link-utils.js');
// eslint-disable-next-line @typescript-eslint/no-var-requires
const CM = require('../../src/shared/canvas-model.js');

const PDF = Buffer.from('%PDF-1.4\n報告書\n%%EOF\n', 'utf8');
const ZIP = Buffer.from('PK\u0003\u0004 zip', 'utf8');

const dirs: string[] = [];
function tmp(prefix: string): string {
    const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
    dirs.push(d);
    return d;
}
test.afterAll(() => { for (const d of dirs) { try { fs.rmSync(d, { recursive: true, force: true }); } catch { /* noop */ } } });

// ── 浮くパネル・右クリックのメニュー・キー（standalone-notes / standalone-canvas の共通の見方）──

const panel = (page: Page) => page.locator('.canvas-float-panel');
const opBtn = (page: Page, op: string) => panel(page).locator(`.canvas-float-btn[data-float-op="${op}"]`);
const panelOps = (page: Page): Promise<string[]> => panel(page).locator('.canvas-float-btn').evaluateAll((bs) => bs.map((b) => b.getAttribute('data-float-op') || ''));
const ctxMenu = (page: Page) => page.locator('.canvas-context-menu');
const menuIds = (page: Page): Promise<string[]> => ctxMenu(page).locator('[data-canvas-menu]').evaluateAll((bs) => bs.map((b) => b.getAttribute('data-canvas-menu') || ''));
const card = (page: Page, id: string) => page.locator(`.canvas-item[data-id="${id}"]`);

/**
 * カードを 1 つだけ選ぶ（クリック = そのカードだけを選び、canvas の root に focus — Esc は使わない: Notes では Esc がサイドパネルを閉じる）
 */
async function selectCard(page: Page, id: string) {
    await card(page, id).click({ position: { x: 12, y: 12 } });
    await expect.poll(() => page.evaluate(() => (window as any).FractalCanvas.getSelection().items)).toEqual([id]);
    await expect(panel(page)).toBeVisible();
}
/** md のアクションパレット（editor.js — サイドパネル・Notes の md の editor）が出ているか */
const paletteShown = (page: Page) => page.locator('.command-palette:visible').count();
/** md のアクションパネル（Cmd+N — editor.js）が出ているか */
const actionPanelShown = (page: Page) => page.locator('.action-panel:visible').count();

/** window の keydown（bubble）を記録する = canvas が止めなかったキー（VS Code の webview の転送・Notes の document の受け口に届く） */
async function recordWindowKeys(page: Page) {
    await page.evaluate(() => {
        const w = window as any;
        w.__cspKeys = [];
        if (w.__cspKeysWired) { return; }
        w.__cspKeysWired = true;
        window.addEventListener('keydown', (e) => {
            if (['Meta', 'Control', 'Shift', 'Alt', 'Escape'].includes(e.key)) { return; }
            w.__cspKeys.push((e.metaKey ? 'Meta+' : '') + (e.ctrlKey ? 'Control+' : '') + e.key + (e.defaultPrevented ? ' (prevented)' : ''));
        });
    });
}
const windowKeys = (page: Page): Promise<string[]> => page.evaluate(() => (window as any).__cspKeys.splice(0));

// ═══════════════════════════════════════════════════════════════════════════
// CSP-AC-1（Notes）: 本物の Notes の webview ⇄ 本物の host
// ═══════════════════════════════════════════════════════════════════════════

/** .out のノード（standalone-outliner と同じ形） */
function n(id: string, text: string, extra: any = {}) {
    return Object.assign({ id, parentId: null, children: [], text, collapsed: false, subtext: '', images: [], isPage: false, pageId: null, checked: null, filePath: null, tags: [] }, extra);
}

/**
 * note: md「メモ」・ツリーの添付「資料.txt」（ビューアで見られる）・.out「計画」（page のノード pg・PDF の添付のノード fl・ただのノード
 * plain）・canvas「ボード」。canvas のカード: lmd = md のリンク / lout = .out のリンク / latt = ツリーの添付のリンク / lgone = 消えた md の
 * リンク / fpdf = ファイルのカード（PDF）/ fzip = ファイルのカード（zip — ビューアの対象外）/ lpage = .out「計画」の page のリンク。
 * opts.openCanvas = false なら canvas を開かない（.out「計画」のタブのまま — CSP-AC-2 の Notes のマインドマップ）
 */
async function bootNotes(page: Page, opts: { openCanvas?: boolean } = {}) {
    const note = tmp('csp-notes-');
    const fm = new H.NotesFileManager(note);
    fm.loadStructure();
    const mdPath: string = fm.createMarkdownFile('メモ', null, null);
    fs.writeFileSync(mdPath, '# メモ\n\n本文の最初の行\n');
    const attId: string = fm.registerTreeFile('資料.txt', '資料.txt', null, 0, Buffer.from('資料の中身\n'));
    const canvasPath: string = fm.createCanvasFile('ボード', null, null);
    const outPath: string = fm.createFile('計画', null, null);
    const filesDir: string = fm.getMdFilesDirPath();
    fs.mkdirSync(filesDir, { recursive: true });
    fs.writeFileSync(path.join(filesDir, '報告書.pdf'), PDF);
    fs.writeFileSync(path.join(filesDir, 'backup.zip'), ZIP);
    // .out「計画」に page のノード（md つき）・添付のノード・ただのノードを足す
    const pageId = 'page-plan';
    const od = JSON.parse(fs.readFileSync(outPath, 'utf8'));
    od.nodes = Object.assign(od.nodes || {}, {
        pg: n('pg', '計画のページ', { isPage: true, pageId }),
        fl: n('fl', '報告書', { filePath: 'files/報告書.pdf' }),
        plain: n('plain', 'ただのノード'),
    });
    od.rootIds = (od.rootIds || []).concat(['pg', 'fl', 'plain']);
    fs.writeFileSync(outPath, JSON.stringify(od, null, 2));
    fm.openFile(outPath);
    const pagePath: string = fm.getPageFilePath(pageId);
    fs.writeFileSync(pagePath, '# 計画のページ\n\nページの本文\n');
    const folder = path.basename(note);
    const links = {
        md: L.buildMdLink(folder, path.basename(mdPath, '.md')),
        out: L.buildOutLink(folder, path.basename(outPath, '.out')),
        att: L.buildFileLink(folder, attId),
        gone: L.buildMdLink(folder, 'no-such-md'),
        page: L.buildPageLink(folder, path.basename(outPath, '.out'), pageId),
    };
    const c = JSON.parse(fs.readFileSync(canvasPath, 'utf8'));
    c.items = [
        // 左の 2 列（右はサイドパネルを開くと隠れる — test.use の画面の幅でキャンバスの左の 2 列は見える）
        { id: 'lmd', type: 'link', x: 20, y: 100, w: 220, h: 104, link: links.md },
        { id: 'lout', type: 'link', x: 280, y: 100, w: 220, h: 104, link: links.out },
        { id: 'latt', type: 'link', x: 20, y: 260, w: 220, h: 104, link: links.att },
        { id: 'lgone', type: 'link', x: 280, y: 260, w: 220, h: 104, link: links.gone },
        { id: 'fpdf', type: 'file', x: 20, y: 440, w: 220, h: 64, src: 'files/報告書.pdf', name: '報告書.pdf', size: PDF.length },
        { id: 'fzip', type: 'file', x: 280, y: 440, w: 220, h: 64, src: 'files/backup.zip', name: 'backup.zip', size: ZIP.length },
        { id: 'lpage', type: 'link', x: 20, y: 560, w: 220, h: 104, link: links.page },
    ];
    fs.writeFileSync(canvasPath, CM.serializeCanvas(CM.parseCanvas(JSON.stringify(c)).canvas));

    const fromHost: any[] = [];
    const sender = { postMessage: (m: unknown) => { fromHost.push(JSON.parse(JSON.stringify(m))); } };
    const rec = {
        sidePanelMd: [] as string[], sidePanelFile: [] as string[], tabs: [] as Array<[string, string | undefined]>, external: [] as string[],
        navigated: [] as string[], errors: [] as string[], attached: [] as Array<[string, string]>,
    };
    const platform: any = {
        openExternalLink: () => { /* noop */ }, savePanelCollapsed: () => { /* noop */ }, saveLastOpenedFile: () => { /* noop */ },
        mdMainClosed: () => { /* noop */ }, getAllNoteFolders: () => [note], showInformationMessage: () => { /* noop */ },
        showErrorMessage: (t: string) => { rec.errors.push(t); },
        navigateInAppLink: (href: string) => { rec.navigated.push(href); },
        // provider の sidePanel.openFile と同じ返事（outliner のサイドパネルが md を開く）
        openPageInSidePanel: (fp: string) => {
            rec.sidePanelMd.push(fp);
            sender.postMessage({ type: 'openSidePanel', markdown: fs.readFileSync(fp, 'utf8'), filePath: fp, fileName: path.basename(fp), toc: [], documentBaseUri: '' });
        },
        // provider: sidePanel.tryOpenViewerPanel（サイドパネルのビューア）。ここは記録だけ
        openFileInSidePanel: async (abs: string) => { rec.sidePanelFile.push(abs); },
        // provider の openFileInWebviewTabImpl と同じ: ビューアで見られるものは kind 'file' のタブ（true）・ほかは false（縮退）
        openFileInWebviewTab: (abs: string, kind?: string) => {
            rec.tabs.push([abs, kind]);
            if (!/\.(pdf|txt)$/i.test(abs)) { return false; }
            sender.postMessage({ type: 'openInWebviewTab', filePath: abs, kind: 'file', title: path.basename(abs), extra: { viewerKind: 'html', viewerFileUri: './viewer-fixtures/sample.html' } });
            return true;
        },
        // 「開く」と同じ開き方（note の files/ からの相対パス）— タブで見られないものの縮退先
        openNoteFilesExternal: async (rel: string) => { rec.external.push(rel); },
        // provider: outliner の 📎（node の filePath を host が .out の場所から解いてサイドパネルのビューアへ）。ここは記録だけ
        openAttachedFile: (nodeId: string, outFilePath: string) => { rec.attached.push([nodeId, outFilePath]); },
    };

    await page.goto('/standalone-notes.html');
    await page.waitForFunction(() => (window as any).__testApi?.ready);
    await page.evaluate(({ fileList, cur, structure, folderName }) => {
        const api = (window as any).__testApi;
        api.initNotesPanel(fileList, cur, structure, null, folderName);
        api.initTabManager({ syncFromHost: true });
        api.tabManager.initFirstTab(cur, 'out', '計画');
    }, { fileList: fm.listFiles(), cur: outPath, structure: fm.getStructureForWebview(), folderName: folder });
    await page.evaluate(({ outPath, data, id }) => {
        (window as any).__testApi.emitHostMessage({ type: 'updateData', kind: 'out', fileChangeId: id, outFileKey: outPath, data });
    }, { outPath, data: JSON.parse(fs.readFileSync(outPath, 'utf8')), id: fm.getFileChangeId() });
    await page.evaluate(() => { (window as any).__testApi.notesMessages.length = 0; });

    /**
     * webview が送った message を本物の host に渡し、host の返事を webview に返す（返事が無くなるまで）。outliner（マインドマップ）の
     * サイドパネルで開く口（openPageInSidePanel・openAttachedFile — 本番の notes-host-bridge.js と同じ type）もこのハーネスでは messages に
     * 積まれるので、それも host に渡す
     */
    async function pump(): Promise<any[]> {
        const handled: any[] = [];
        for (let round = 0; round < 10; round++) {
            const msgs: any[] = await page.evaluate(() => {
                const api = (window as any).__testApi;
                const tabOpens: any[] = [];
                for (let i = api.messages.length - 1; i >= 0; i--) {
                    const t = api.messages[i] && api.messages[i].type;
                    if (t === 'notesOpenFile' || t === 'openPageInSidePanel' || t === 'openAttachedFile') { tabOpens.unshift(api.messages.splice(i, 1)[0]); }
                }
                return api.notesMessages.splice(0).concat(tabOpens);
            });
            const out0 = fromHost.splice(0);
            if (msgs.length === 0 && out0.length === 0) { break; }
            for (const m of msgs) {
                const msg = m.type === 'openFile' ? { type: 'notesOpenFile', filePath: m.filePath } : m;
                handled.push(msg);
                await H.mh.handleNotesMessage(msg, fm, sender, platform);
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

    const env = { note, fm, mdPath, canvasPath, outPath, pagePath, filesDir, links, rec, pump, att: path.join(filesDir, '資料.txt'), pdf: path.join(filesDir, '報告書.pdf') };
    if (opts.openCanvas === false) { return env; }
    // canvas をツリーから開き、リンク・ファイルのカードの解決（kind・viewer）が届くまで往復する
    await page.locator(`#notesFileList [data-item-id="${path.basename(canvasPath, '.canvas')}"]`).click();
    await expect.poll(async () => { await pump(); return page.locator('.canvas-container .canvas-link-title').allTextContents(); }).toEqual(CARD_TITLES);
    await expect(page.locator('.canvas-container .canvas-item--file')).toHaveCount(2);
    // 表示位置を左上に（開いたときは中身を真ん中に出す — 右寄りのカードはサイドパネルを開くと隠れる）
    await page.evaluate(() => (window as any).FractalCanvas.setView({ x: 0, y: 0, scale: 1 }));
    await pump();
    return env;
}
/** bootNotes の canvas のリンクカードの名前（並び = items の順） */
const CARD_TITLES = ['メモ', '計画', '資料.txt', 'Not found', '計画のページ'];

const tabKinds = (page: Page): Promise<string[]> => page.evaluate(() => (window as any).__testApi.tabManager.getTabs().map((t: any) => t.kind));
const activeTabKind = (page: Page): Promise<string> => page.evaluate(() => {
    const tm = (window as any).__testApi.tabManager;
    return (tm.getTabs().find((t: any) => t.id === tm.getActiveId()) || {}).kind;
});

test.describe('CSP-AC-1 キャンバスのカードをサイドパネル・新しいタブで開く', () => {
    // サイドパネル（目次つき）を開いてもキャンバスの左のカードが隠れない幅
    test.use({ viewport: { width: 1600, height: 900 } });

    test('CSP-AC-1: Notes — md・ツリーの添付のリンクカードとビューアで見られるファイルのカードの浮くパネルに「サイドパネルで開く」、ファイルのカードに「新しいタブで開く」。.out のリンク・ビューアの対象外のファイルにはサイドパネルを出さない', async ({ page }) => {
        await bootNotes(page);
        // spec 20261212-1730-canvas-zorder-step-frame-fill D3: カードにも重なり順（最前面へ・1 つ前へ・1 つ後ろへ・最背面へ）
        const Z = ['front', 'forward', 'backward', 'back'];
        const cases: Array<[string, string[]]> = [
            ['lmd', ['open', 'open-tab', 'open-side', ...Z, 'delete', 'more']],
            ['lout', ['open', 'open-tab', ...Z, 'delete', 'more']],
            ['latt', ['open', 'open-tab', 'open-side', ...Z, 'delete', 'more']],
            // 見つからない md のリンクも開く操作は出す（押せば host が知らせる — 次の test の Cmd+/）
            ['lgone', ['open', 'open-tab', 'open-side', ...Z, 'delete', 'more']],
            ['fpdf', ['open', 'open-tab', 'open-side', ...Z, 'delete', 'more']],
            ['fzip', ['open', 'open-tab', ...Z, 'delete', 'more']],
            ['lpage', ['open', 'open-tab', 'open-side', ...Z, 'delete', 'more']],
        ];
        for (const [id, ops] of cases) {
            await selectCard(page, id);
            expect(await panelOps(page), id).toEqual(ops);
        }
        // 名前（aria-label = tooltip）と icon（Notes のこの画面は i18n の表を渡さない — 英語の既定）
        await selectCard(page, 'lmd');
        await expect(opBtn(page, 'open-side')).toHaveAttribute('aria-label', 'Open in side panel');
        await expect(opBtn(page, 'open-side')).toHaveAttribute('title', 'Open in side panel');
        await expect(opBtn(page, 'open-side').locator('svg.canvas-icon--openSide')).toHaveCount(1);
    });

    test('CSP-AC-1: Notes — 「サイドパネルで開く」（浮くパネル・右クリック）と Cmd/Ctrl+/ で md はサイドパネルの md、ツリーの添付・ファイルのカードはサイドパネルのビューアに開き、キャンバスは今のタブに残る。開けないカードの Cmd+/ はキーを外へ通す', async ({ page }) => {
        const env = await bootNotes(page);
        await recordWindowKeys(page);

        // 浮くパネル: md のリンクカード → host（notesOpenCanvasLinkInSidePanel）→ サイドパネルの md（アウトライナーの page と同じ口）
        await selectCard(page, 'lmd');
        await opBtn(page, 'open-side').click();
        const h1 = await env.pump();
        expect(h1.filter((m) => /SidePanel|InNewTab|openLink/.test(m.type))).toEqual([{ type: 'notesOpenCanvasLinkInSidePanel', href: env.links.md }]);
        expect(env.rec.sidePanelMd).toEqual([env.mdPath]);
        await expect(page.locator('.side-panel.open')).toBeVisible();
        await expect(page.locator('.side-panel .side-panel-filename')).toHaveText(path.basename(env.mdPath));
        // キャンバスは今のタブのメインペインに残る（タブは増えない・切り替わらない）
        await expect(page.locator('.canvas-container .canvas-root')).toBeVisible();
        expect(await tabKinds(page)).toEqual(['canvas']);
        expect(await page.evaluate(() => (window as any).__notesCanvasDispatcher.getFilePath())).toBe(env.canvasPath);

        // 右クリック（選んでいないカードでも、そのカードを選んで縦のメニュー — 先頭に浮くパネルと同じ開く操作）
        await card(page, 'latt').click({ button: 'right', position: { x: 12, y: 12 } });
        await expect(ctxMenu(page)).toBeVisible();
        expect(await menuIds(page)).toEqual(['open', 'open-tab', 'open-side', 'place-link', 'copy-image', 'save-image', 'front', 'forward', 'backward', 'back']);   // 重なり順は spec 20261212-1730 D3
        expect(await page.evaluate(() => (window as any).FractalCanvas.getSelection())).toEqual({ items: ['latt'], edges: [] });
        await ctxMenu(page).locator('[data-canvas-menu="open-side"]').click();
        await expect(ctxMenu(page)).toHaveCount(0);
        // ツリーの添付 = note の files/ の中の実体（host が台帳から引く）。host の返事が来るまで pump する（1 回だけだと重い機械で間に合わない）
        await expect.poll(async () => { await env.pump(); return env.rec.sidePanelFile; }).toEqual([env.att]);

        // Cmd/Ctrl+/: ファイルのカード（PDF）→ サイドパネルのビューア。canvas が処理したキーは外へ流さない
        await selectCard(page, 'fpdf');
        await page.keyboard.press(`${MOD}+/`);
        const h2 = await env.pump();
        expect(h2.filter((m) => /SidePanel/.test(m.type))).toEqual([{ type: 'notesOpenCanvasFileInSidePanel', filePath: env.canvasPath, src: 'files/報告書.pdf' }]);
        expect(env.rec.sidePanelFile).toEqual([env.att, env.pdf]);
        // md のリンクカードも Cmd+/（浮くパネルと同じ）
        await selectCard(page, 'lmd');
        await page.keyboard.press(`${MOD}+/`);
        await expect.poll(async () => { await env.pump(); return env.rec.sidePanelMd; }).toEqual([env.mdPath, env.mdPath]);
        expect(await windowKeys(page), 'canvas が処理した Cmd+/ は外へ流さない').toEqual([]);

        // 開けないカード（.out のリンク・ビューアの対象外のファイル）・2 つ選んでいる: 何もしない（キーは外へ通す）
        await selectCard(page, 'lout');
        await page.keyboard.press(`${MOD}+/`);
        await selectCard(page, 'fzip');
        await page.keyboard.press(`${MOD}+/`);
        await card(page, 'fpdf').click({ modifiers: ['Shift'], position: { x: 12, y: 12 } });   // fzip + fpdf
        expect((await page.evaluate(() => (window as any).FractalCanvas.getSelection())).items.sort()).toEqual(['fpdf', 'fzip']);
        await page.keyboard.press(`${MOD}+/`);
        const h3 = await env.pump();
        expect(h3.filter((m) => /SidePanel|InNewTab/.test(m.type))).toEqual([]);
        expect(await windowKeys(page)).toEqual([`${MOD}+/`, `${MOD}+/`, `${MOD}+/`]);
        // 外へ通したキーを、開いているサイドパネルの md の editor が拾ってアクションパレットを出さない（focus はキャンバスのまま）
        await expect(page.locator('.side-panel.open')).toBeVisible();
        expect(await paletteShown(page)).toBe(0);
        expect(await page.evaluate(() => document.activeElement === document.querySelector('.canvas-container .canvas-root'))).toBe(true);

        // page のリンクカード: host が page の md を引いて、この panel のサイドパネルに開く（host の navigateInAppLink — 見えている最初の
        // panel に開く — には回さない）
        await selectCard(page, 'lpage');
        await opBtn(page, 'open-side').click();
        const h4 = await env.pump();
        expect(h4.filter((m) => /SidePanel/.test(m.type))).toEqual([{ type: 'notesOpenCanvasLinkInSidePanel', href: env.links.page }]);
        expect(env.rec.sidePanelMd).toEqual([env.mdPath, env.mdPath, env.pagePath]);
        await expect(page.locator('.side-panel .side-panel-filename')).toHaveText(path.basename(env.pagePath));
        expect(env.rec.navigated).toEqual([]);

        // 見つからない md のリンク: host は知らせるだけ（通常の開き方 = navigateInAppLink に回すと、本番は知らせる前にサイドパネルを閉じて
        // メインペインで開こうとしていた）。サイドパネルは開いたまま
        expect(env.rec.errors).toEqual([]);
        await selectCard(page, 'lgone');
        await page.keyboard.press(`${MOD}+/`);
        // 知らせは host が md を探し終えてから（重い機械では 1 回の pump の後になる — 2026-12-14 の gate で 0 件のまま落ちた）。来るまで pump する
        await expect.poll(async () => { await env.pump(); return env.rec.errors.length; }).toBe(1);
        expect(env.rec.navigated).toEqual([]);
        expect(env.rec.sidePanelMd).toHaveLength(3);
        await expect(page.locator('.side-panel.open')).toBeVisible();
        await expect(page.locator('.side-panel .side-panel-filename')).toHaveText(path.basename(env.pagePath));

        // ここまで、どれもキャンバスは今のタブのまま
        await expect(page.locator('.canvas-container .canvas-root')).toBeVisible();
        expect(await tabKinds(page)).toEqual(['canvas']);
    });

    // 2026-12-14: サイドパネルの md は開いて 400ms 後に自分の editor へ focus を移す（ビューアは読み終わったとき）。その前に使う人が外を押したら
    // 奪わない（前は重い機械で、あとから選んだキャンバスの focus を奪い、打った Cmd+/ がサイドパネルの md のパレットを開いた — outliner.js・
    // editor.js の openSidePanel・file-viewer.js の mayAutoFocus）
    test('CSP-AC-1: Notes — サイドパネルの md を開いてすぐ（自動の focus の前に）キャンバスのカードを押したら、focus はキャンバスのまま（あとから奪わない）。押さなければ今までどおりサイドパネルの md へ', async ({ page }) => {
        const env = await bootNotes(page);
        const focusInSidePanel = () => page.evaluate(() => !!(document.activeElement && document.activeElement.closest('.side-panel')));
        const focusOnCanvas = () => page.evaluate(() => document.activeElement === document.querySelector('.canvas-container .canvas-root'));
        await selectCard(page, 'lmd');
        await page.keyboard.press(`${MOD}+/`);
        await env.pump();
        await expect(page.locator('.side-panel.open')).toBeVisible();
        await card(page, 'lpage').click({ position: { x: 12, y: 12 } });   // 400ms の自動の focus より前に押す
        await page.waitForTimeout(900);   // 自動の focus が来ないことを見る（来るなら 400ms + 1 フレーム）
        expect(await focusOnCanvas(), '開いたあとにキャンバスを押したら、サイドパネルの md は focus を奪わない').toBe(true);
        expect(await focusInSidePanel()).toBe(false);
        // 押さなければ今までどおり（開いて 400ms でサイドパネルの md の editor へ）
        await selectCard(page, 'lmd');
        await page.keyboard.press(`${MOD}+/`);
        await env.pump();
        await expect.poll(focusInSidePanel, { timeout: 5000 }).toBe(true);
    });

    test('CSP-AC-1: Notes — サイドパネルの md を開いたまま、キャンバスに focus があるときの修飾キー（Cmd/Ctrl+N・+B・+1 など）は md の editor に効かない。サイドパネルの枠（ヘッダー）に focus があるときの Cmd/Ctrl+/ はそのサイドパネルの md のパレット', async ({ page }) => {
        const env = await bootNotes(page);
        await selectCard(page, 'lmd');
        await opBtn(page, 'open-side').click();
        await env.pump();
        await expect(page.locator('.side-panel.open')).toBeVisible();
        const spText = () => page.locator('.side-panel .editor').first().innerText();
        await expect.poll(spText).toContain('本文の最初の行');
        const before = await spText();

        // キャンバスのカードを選んで（focus はキャンバスの root）、キャンバスが処理しない修飾キー: md の editor の document の受け口が
        // サイドパネルの md に効かせない（Cmd+N = アクションパネルを出さない・Cmd+1 = 見出しにしない・Cmd+B = 太字にしない）
        await selectCard(page, 'lout');
        for (const k of ['n', '1', 'b', 'Shift+u']) {
            await page.keyboard.press(`${MOD}+${k}`);
        }
        await page.waitForTimeout(100);
        expect(await actionPanelShown(page), 'Cmd+N でサイドパネルの md のアクションパネルを出さない').toBe(0);
        expect(await paletteShown(page)).toBe(0);
        expect(await spText()).toBe(before);
        expect(await page.evaluate(() => document.activeElement === document.querySelector('.canvas-container .canvas-root'))).toBe(true);

        // サイドパネルの枠（ヘッダーのボタン — md の editor の container の外）に focus: Cmd+/ はそのサイドパネルの md のパレット（今までどおり）
        await page.evaluate(() => (document.querySelector('.side-panel .side-panel-header [data-action="source"]') as HTMLElement).focus());
        await page.keyboard.press(`${MOD}+/`);
        await expect.poll(() => paletteShown(page)).toBe(1);
    });

    test('CSP-AC-1: Notes — Cmd/Ctrl+/ を押し続けても（keydown の repeat）開くのは 1 回（キーは止めたまま — 外へ流さない）。開けないカードの repeat は外へ通す', async ({ page }) => {
        const env = await bootNotes(page);
        await recordWindowKeys(page);
        await selectCard(page, 'lmd');
        await page.keyboard.down(MOD);
        for (let i = 0; i < 4; i++) { await page.keyboard.down('/'); }   // 2 回目からは repeat（Playwright は押したままの down を repeat にする）
        await page.keyboard.up('/');
        await page.keyboard.up(MOD);
        const h = await env.pump();
        expect(h.filter((m) => /SidePanel/.test(m.type)), '押し続けても開くのは 1 回').toEqual([{ type: 'notesOpenCanvasLinkInSidePanel', href: env.links.md }]);
        expect(env.rec.sidePanelMd).toEqual([env.mdPath]);
        expect(await windowKeys(page)).toEqual([]);
        // 開けないカード（.out のリンク）: repeat も外へ通す（止めない）
        await selectCard(page, 'lout');
        await page.keyboard.down(MOD);
        for (let i = 0; i < 2; i++) { await page.keyboard.down('/'); }
        await page.keyboard.up('/');
        await page.keyboard.up(MOD);
        expect(await windowKeys(page)).toEqual([`${MOD}+/`, `${MOD}+/`]);
        expect((await env.pump()).filter((m) => /SidePanel/.test(m.type))).toEqual([]);
    });

    test('CSP-AC-1: Notes — ファイルのカード・ツリーの添付のリンクカードの「新しいタブで開く」は webview の中の新しいタブ（キャンバスのタブは残り、戻ると出る）。ビューアで見られないファイルは「開く」と同じ開き方', async ({ page }) => {
        const env = await bootNotes(page);

        // ビューアで見られないファイル（zip）: タブにできない（openFileInWebviewTab が false）→ 「開く」と同じ（note の files/ からの相対パス）
        await selectCard(page, 'fzip');
        await opBtn(page, 'open-tab').click();
        const h0 = await env.pump();
        expect(h0.filter((m) => /InNewTab/.test(m.type))).toEqual([{ type: 'notesOpenCanvasFileInNewTab', filePath: env.canvasPath, src: 'files/backup.zip' }]);
        expect(env.rec.tabs).toEqual([[path.join(env.filesDir, 'backup.zip'), 'file']]);
        expect(env.rec.external).toEqual(['backup.zip']);
        expect(await tabKinds(page)).toEqual(['canvas']);

        // PDF のカード（右クリックの「新しいタブで開く」）→ kind 'file' の新しいタブ。Recent に記録（ツリーの添付の新しいタブと同じ main）
        await card(page, 'fpdf').click({ button: 'right', position: { x: 12, y: 12 } });
        expect(await menuIds(page)).toEqual(['open', 'open-tab', 'open-side', 'place-link', 'copy-image', 'save-image', 'front', 'forward', 'backward', 'back']);   // 重なり順は spec 20261212-1730 D3
        await ctxMenu(page).locator('[data-canvas-menu="open-tab"]').click();
        await env.pump();
        expect(env.rec.tabs.slice(1)).toEqual([[env.pdf, 'file']]);
        await expect.poll(() => tabKinds(page)).toEqual(['canvas', 'file']);
        expect(await activeTabKind(page)).toBe('file');
        expect(env.fm.getHistory().filter((e: any) => e.id === env.pdf).map((e: any) => [e.kind, e.pane])).toEqual([['file', 'main']]);
        expect(env.rec.external).toEqual(['backup.zip']);   // 縮退はしていない

        // キャンバスのタブへ戻ると、キャンバスが出る
        await page.evaluate(() => { const tm = (window as any).__testApi.tabManager; tm.activateTab(tm.getTabs()[0].id); });
        await env.pump();
        await expect(page.locator('.canvas-container .canvas-root')).toBeVisible();
        await expect(card(page, 'latt')).toBeVisible();

        // ツリーの添付のリンクカードの「新しいタブで開く」も kind 'file' のタブ（今までは通常の開き方 = キャンバスの今のタブに出していた）
        await expect.poll(async () => { await env.pump(); return page.locator('.canvas-container .canvas-link-title').allTextContents(); }).toEqual(CARD_TITLES);
        await selectCard(page, 'latt');
        await opBtn(page, 'open-tab').click();
        const h2 = await env.pump();
        expect(h2.filter((m) => /InNewTab/.test(m.type))).toEqual([{ type: 'notesOpenCanvasLinkInNewTab', href: env.links.att }]);
        expect(env.rec.tabs.slice(2)).toEqual([[env.att, 'file']]);
        expect(env.rec.navigated).toEqual([]);
        await expect.poll(() => tabKinds(page)).toEqual(['canvas', 'file', 'file']);
        expect(env.rec.errors).toEqual([]);
    });

    test('CSP-AC-1: 読み取り専用のキャンバス（新しい版）でも開く操作（サイドパネル・新しいタブ）は浮くパネルと右クリック（開く操作だけ）に出し、Cmd+/ も効く（中身を変えない）', async ({ page }) => {
        const env = await bootNotes(page);
        // 同じ canvas をこの版より新しい version で読み直す（外の変更と同じ口）
        const c = JSON.parse(fs.readFileSync(env.canvasPath, 'utf8'));
        c.version = 99;
        await page.evaluate(({ fp, content }) => {
            (window as any).__testApi.emitHostMessage({ type: 'updateData', kind: 'canvas', externalUpdate: true, filePath: fp, content });
        }, { fp: env.canvasPath, content: JSON.stringify(c) });
        await expect.poll(() => page.evaluate(() => (window as any).FractalCanvas.isReadOnly())).toBe(true);
        await expect.poll(async () => { await env.pump(); return page.locator('.canvas-container .canvas-link-title').allTextContents(); }).toEqual(CARD_TITLES);
        await selectCard(page, 'lmd');
        expect(await panelOps(page)).toEqual(['open', 'open-tab', 'open-side']);
        await selectCard(page, 'fpdf');
        expect(await panelOps(page)).toEqual(['open', 'open-tab', 'open-side']);
        await page.keyboard.press(`${MOD}+/`);
        await expect.poll(async () => { await env.pump(); return env.rec.sidePanelFile; }).toEqual([env.pdf]);

        // 右クリック: カード（選んでいないものも）はそのカードだけを選んで開く操作だけの縦のメニュー（リンクを置く・画像・レイヤーは出さない）
        await card(page, 'latt').click({ button: 'right', position: { x: 12, y: 12 } });
        await expect(ctxMenu(page)).toBeVisible();
        expect(await menuIds(page)).toEqual(['open', 'open-tab', 'open-side']);
        expect(await page.evaluate(() => (window as any).FractalCanvas.getSelection())).toEqual({ items: ['latt'], edges: [] });
        await ctxMenu(page).locator('[data-canvas-menu="open-side"]').click();
        await expect(ctxMenu(page)).toHaveCount(0);
        await expect.poll(async () => { await env.pump(); return env.rec.sidePanelFile; }).toEqual([env.pdf, env.att]);
        await card(page, 'fzip').click({ button: 'right', position: { x: 12, y: 12 } });
        expect(await menuIds(page)).toEqual(['open', 'open-tab']);
        await page.keyboard.press('Escape');
        await expect(ctxMenu(page)).toHaveCount(0);
        // 何も無い所の右クリックは今までどおり（置くもののメニューは出さない — 読み取り専用）
        const root = (await page.locator('.canvas-container .canvas-root').boundingBox())!;
        await page.mouse.click(root.x + 700, root.y + 700, { button: 'right' });
        await expect(ctxMenu(page)).toHaveCount(0);
        expect(env.rec.errors).toEqual([]);
    });

    // ═══════════════════════════════════════════════════════════════════════
    // CSP-AC-1（VS Code 単体のキャンバス — サイドパネルが無い）
    // ═══════════════════════════════════════════════════════════════════════

    test('CSP-AC-1: VS Code 単体のキャンバス — 「サイドパネルで開く」は出さず、Cmd/Ctrl+/ は処理しない（キーは外へ通す）。ファイルのカードの「新しいタブで開く」は VS Code のタブの口（openCanvasFileInNewTab）', async ({ page }) => {
        await page.goto('/standalone-canvas.html');
        await page.waitForFunction(() => (window as any).__testApi?.ready);
        await page.evaluate(() => {
            const api = (window as any).__testApi;
            api.setLinkStubs({ 'fractal://note/notes/md/m1': { title: 'メモ', kind: 'md' }, 'fractal://note/notes/file/f1': { title: '資料.txt', kind: 'file' } });
            api.setFileStubs({ 'files/a.pdf': { missing: false, size: 1200, viewer: true } });
            api.initCanvas({
                version: 2, id: 'c', title: '',
                items: [
                    { id: 'lmd', type: 'link', x: 40, y: 140, w: 240, h: 104, link: 'fractal://note/notes/md/m1' },
                    { id: 'latt', type: 'link', x: 320, y: 140, w: 240, h: 104, link: 'fractal://note/notes/file/f1' },
                    { id: 'fpdf', type: 'file', x: 600, y: 160, w: 240, h: 64, src: 'files/a.pdf', name: 'a.pdf', size: 1200 },
                ],
                edges: [],
            });
        });
        await expect(page.locator('.canvas-link-title')).toHaveText(['メモ', '資料.txt']);
        await recordWindowKeys(page);
        for (const id of ['lmd', 'latt', 'fpdf']) {
            await selectCard(page, id);
            expect(await panelOps(page), id).toEqual(['open', 'open-tab', 'front', 'forward', 'backward', 'back', 'delete', 'more']);   // 重なり順は spec 20261212-1730 D3
            await page.keyboard.press(`${MOD}+/`);
        }
        expect(await windowKeys(page), 'サイドパネルの無い面ではキーを外へ通す').toEqual([`${MOD}+/`, `${MOD}+/`, `${MOD}+/`]);
        // 右クリック: 開く・新しいタブで開く（サイドパネルは無い）
        await card(page, 'lmd').click({ button: 'right', position: { x: 12, y: 12 } });
        expect(await menuIds(page)).toEqual(['open', 'open-tab', 'place-link', 'copy-image', 'save-image', 'front', 'forward', 'backward', 'back']);
        await page.keyboard.press('Escape');
        // ファイルのカードの「新しいタブで開く」= VS Code のタブ（host が「開く」と同じ開き方で — 仮のタブにしない）
        await selectCard(page, 'fpdf');
        await opBtn(page, 'open-tab').click();
        const sent = await page.evaluate(() => (window as any).__testApi.messages.filter((m: any) => /^open/.test(m.type)));
        expect(sent).toEqual([{ type: 'openCanvasFileInNewTab', src: 'files/a.pdf' }]);
    });

    // ═══════════════════════════════════════════════════════════════════════
    // CSP-AC-1（host）: 開く口の検査（中身から来る値 — L-20261202-content-links-open-external）
    // ═══════════════════════════════════════════════════════════════════════

    test('CSP-AC-1: host — 新しいタブ・サイドパネルの口はこの note の files/ の中の実体だけ開き（`..`・外・無いものは知らせる）、リンクは fractal:// だけ。md・page・添付は登録したほかの note のものも送ってきた panel のサイドパネルに、見つからないものは知らせるだけ（通常の開き方に回さない）', async () => {
        const note = tmp('csp-host-');
        const other = tmp('csp-host-other-');
        const fm = new H.NotesFileManager(note);
        fm.loadStructure();
        const cv: string = fm.createCanvasFile('ボード', null, null);
        fs.mkdirSync(fm.getMdFilesDirPath(), { recursive: true });
        fs.writeFileSync(path.join(fm.getMdFilesDirPath(), '報告書.pdf'), PDF);
        const ofm = new H.NotesFileManager(other);
        ofm.loadStructure();
        const otherMd: string = ofm.createMarkdownFile('よそのメモ', null, null);
        const otherAtt: string = ofm.registerTreeFile('よその資料.txt', 'よその資料.txt', null, 0, Buffer.from('x'));
        const secret = path.basename(note) + '-secret.pdf';
        fs.writeFileSync(path.join(path.dirname(note), secret), PDF);
        dirs.push(path.join(path.dirname(note), secret));

        const rec = { md: [] as string[], file: [] as string[], tabs: [] as string[], external: [] as string[], navigated: [] as string[], errors: [] as string[], linkExternal: [] as string[] };
        const platform: any = {
            getAllNoteFolders: () => [note, other],
            showErrorMessage: (t: string) => { rec.errors.push(t); }, showInformationMessage: () => { /* noop */ },
            openExternalLink: (h: string) => { rec.linkExternal.push(h); },
            navigateInAppLink: (h: string) => { rec.navigated.push(h); },
            openPageInSidePanel: (fp: string) => { rec.md.push(fp); },
            openFileInSidePanel: async (abs: string) => { rec.file.push(abs); },
            openFileInWebviewTab: (abs: string) => { rec.tabs.push(abs); return true; },
            openNoteFilesExternal: async (rel: string) => { rec.external.push(rel); },
        };
        const posted: any[] = [];
        const sender = { postMessage: (m: unknown) => { posted.push(JSON.parse(JSON.stringify(m))); } };
        const send = (msg: any) => H.mh.handleNotesMessage(msg, fm, sender, platform);

        await send({ type: 'notesOpenCanvasFileInSidePanel', filePath: cv, src: 'files/報告書.pdf' });
        await send({ type: 'notesOpenCanvasFileInNewTab', filePath: cv, src: 'files/報告書.pdf' });
        expect(rec.file).toEqual([path.join(fm.getMdFilesDirPath(), '報告書.pdf')]);
        expect(rec.tabs).toEqual([path.join(fm.getMdFilesDirPath(), '報告書.pdf')]);
        const refused = ['files/../outline.note', `../${secret}`, `files/../../${secret}`, path.join(fm.getMdFilesDirPath(), '報告書.pdf'), '/etc/passwd',
            'file:///etc/passwd', 'https://example.com/a.pdf', 'files/none.pdf', 'files', '', 42];
        for (const src of refused) {
            await send({ type: 'notesOpenCanvasFileInSidePanel', filePath: cv, src });
            await send({ type: 'notesOpenCanvasFileInNewTab', filePath: cv, src });
        }
        // note の外の canvas の src は解かない
        await send({ type: 'notesOpenCanvasFileInSidePanel', filePath: path.join(other, 'x.canvas'), src: 'files/報告書.pdf' });
        expect(rec.file.length).toBe(1);
        expect(rec.tabs.length).toBe(1);
        expect(rec.external).toEqual([]);
        expect(rec.errors.length).toBe(refused.length * 2 + 1);

        // リンク: fractal:// だけ（ほかの scheme は OS にも渡さない）
        for (const href of ['file:///Applications/Calculator.app', 'vscode://settings', 'https://example.com/x', '']) {
            await send({ type: 'notesOpenCanvasLinkInSidePanel', href });
        }
        expect(rec.linkExternal).toEqual([]);
        expect(rec.navigated).toEqual([]);
        // 登録したほかの note の md・page・添付もこの panel のサイドパネルへ（送ってきた panel の platform の口。host の navigateInAppLink —
        // 見えている最初の panel に開く — には回さない）
        const of = path.basename(other);
        const otherOut: string = ofm.createFile('よその計画', null, null);
        const ood = JSON.parse(fs.readFileSync(otherOut, 'utf8'));
        ood.nodes = Object.assign(ood.nodes || {}, { opg: n('opg', 'よそのページ', { isPage: true, pageId: 'page-other' }) });
        ood.rootIds = (ood.rootIds || []).concat(['opg']);
        fs.writeFileSync(otherOut, JSON.stringify(ood));
        ofm.openFile(otherOut);
        const otherPage: string = ofm.getPageFilePath('page-other');
        fs.writeFileSync(otherPage, '# よそのページ\n');
        const oo = path.basename(otherOut, '.out');
        await send({ type: 'notesOpenCanvasLinkInSidePanel', href: L.buildMdLink(of, path.basename(otherMd, '.md')) });
        await send({ type: 'notesOpenCanvasLinkInSidePanel', href: L.buildPageLink(of, oo, 'page-other') });
        await send({ type: 'notesOpenCanvasLinkInSidePanel', href: L.buildFileLink(of, otherAtt) });
        expect(rec.md).toEqual([otherMd, otherPage]);
        expect(rec.file.slice(1)).toEqual([path.join(ofm.getMdFilesDirPath(), 'よその資料.txt')]);
        expect(rec.navigated).toEqual([]);
        // 見つからないもの（消えた md・添付・page の md・.out、page の置き場・note の外へ出る id、登録していない note）: 知らせるだけ（通常の
        // 開き方 = navigateInAppLink に回すと、本番は知らせる前にサイドパネルを閉じてメインペインで開こうとし、別の note なら画面を切り替えていた）
        const errors0 = rec.errors.length;
        const missing = [L.buildMdLink(of, 'gone'), L.buildFileLink(of, 'gone'), L.buildPageLink(of, oo, 'no-such-page'), L.buildPageLink(of, 'o1', 'p1'),
            L.buildPageLink(of, oo, '../../outline'), L.buildPageLink(of, '../' + oo, 'page-other'), L.buildMdLink(of, '../../x'),
            L.buildMdLink('not-registered', 'm1'), L.buildPageLink('not-registered', oo, 'page-other'), L.buildFileLink('not-registered', 'f1')];
        for (const href of missing) { await send({ type: 'notesOpenCanvasLinkInSidePanel', href }); }
        expect(rec.errors.length - errors0).toBe(missing.length);
        // サイドパネルに出せない種類（.out・node・canvas — webview は出さない）: 何もしない
        for (const href of [L.buildOutLink(of, oo), L.buildNodeLink(of, oo, 'opg'), L.buildCanvasLink(of, 'c1')]) {
            await send({ type: 'notesOpenCanvasLinkInSidePanel', href });
        }
        expect(rec.errors.length - errors0).toBe(missing.length);
        expect(rec.navigated).toEqual([]);
        expect(rec.md).toEqual([otherMd, otherPage]);
        expect(rec.file.length).toBe(2);
        // 新しいタブ: この note のツリーの添付だけ kind 'file' のタブ。ほかの note の添付は通常の開き方（今までどおり）
        await send({ type: 'notesOpenCanvasLinkInNewTab', href: L.buildFileLink(of, otherAtt) });
        expect(rec.tabs.length).toBe(1);
        expect(rec.navigated).toEqual([L.buildFileLink(of, otherAtt)]);
        expect(posted.filter((m) => m.type === 'openInWebviewTab')).toEqual([]);
    });

    test('CSP-AC-1: 口の写しの番人 — 本番の bridge（Notes の notes-host-bridge.js・VS Code 単体の canvas-host-bridge.js）が host の受ける type で送り、テストのハーネスも同じ type（drift しない）。VS Code 単体の bridge にサイドパネルの口は無い', () => {
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        const vm = require('vm');
        const read = (rel: string) => fs.readFileSync(path.join(__dirname, '../..', rel), 'utf8');
        // VS Code 単体
        const win: any = {};
        vm.runInNewContext(read('src/shared/canvas-host-bridge.js'), { window: win });
        const sent: any[] = [];
        const sb = win.__createCanvasHostBridge((m: unknown) => { sent.push(m); });
        sb.openCanvasFileInNewTab('files/a.pdf');
        expect(sent).toEqual([{ type: 'openCanvasFileInNewTab', src: 'files/a.pdf' }]);
        expect(typeof sb.openLinkInSidePanel).toBe('undefined');
        expect(typeof sb.openCanvasFileInSidePanel).toBe('undefined');
        expect(read('src/canvasProvider.ts')).toContain("case 'openCanvasFileInNewTab':");
        expect(read('test/build-standalone-canvas.js')).toContain("type: 'openCanvasFileInNewTab'");
        // Notes（sidepanel-bridge-methods.js → notes-host-bridge.js を webview と同じ順に読む）
        const posted: any[] = [];
        const nwin: any = { addEventListener: () => { /* noop */ } };
        const ctx = vm.createContext({ window: nwin, console, acquireVsCodeApi: () => ({ postMessage: (m: unknown) => { posted.push(m); }, getState: () => null, setState: () => { /* noop */ } }) });
        vm.runInContext(read('src/shared/sidepanel-bridge-methods.js'), ctx);
        vm.runInContext(read('src/shared/notes-host-bridge.js'), ctx);
        const nb = nwin.notesHostBridge;
        nb.openCanvasLinkInSidePanel('https://example.com/x');   // fractal:// だけ
        nb.openCanvasLinkInSidePanel('fractal://note/n/md/m1');
        nb.openCanvasFileInNewTab('/n/b.canvas', 'files/a.pdf');
        nb.openCanvasFileInSidePanel('/n/b.canvas', 'files/a.pdf');
        expect(posted).toEqual([
            { type: 'notesOpenCanvasLinkInSidePanel', href: 'fractal://note/n/md/m1' },
            { type: 'notesOpenCanvasFileInNewTab', filePath: '/n/b.canvas', src: 'files/a.pdf' },
            { type: 'notesOpenCanvasFileInSidePanel', filePath: '/n/b.canvas', src: 'files/a.pdf' },
        ]);
        const handler = read('src/shared/notes-message-handler.ts');
        const harness = read('test/build-standalone-notes.js');
        for (const t of ['notesOpenCanvasLinkInSidePanel', 'notesOpenCanvasFileInNewTab', 'notesOpenCanvasFileInSidePanel']) {
            expect(handler, t).toContain(`case '${t}':`);
            expect(harness, t).toContain(`type: '${t}'`);
        }
    });

    test('CSP-AC-1: host — VS Code 単体の「新しいタブで開く」は仮のタブにしない VS Code のタブ（canvas のタブを置き換えない）・ビューアの対象外は OS の既定', async () => {
        const dir = tmp('csp-standalone-');
        const canvasPath = path.join(dir, 'board.canvas');
        const v0 = CM.serializeCanvas(CM.createCanvas({ id: 'board', title: 'board' }));
        fs.writeFileSync(canvasPath, v0);
        fs.mkdirSync(path.join(dir, 'files'), { recursive: true });
        fs.writeFileSync(path.join(dir, 'files', 'a.pdf'), PDF);
        fs.writeFileSync(path.join(dir, 'files', 'b.zip'), ZIP);
        const state = { commands: [] as any[][], external: [] as string[], errors: [] as string[], receive: null as null | ((m: any) => Promise<void> | void) };
        const uriOf = (p: string) => ({ fsPath: p, scheme: 'file', toString: () => 'file://' + p });
        const noop = { dispose: () => { /* noop */ } };
        const document = { uri: uriOf(canvasPath), getText: () => v0, get lineCount() { return v0.split('\n').length; }, positionAt: (n: number) => ({ offset: n }), isDirty: false, save: async () => true };
        const vscodeNs: any = {
            Uri: { file: (p: string) => uriOf(p), joinPath: (b: any, ...parts: string[]) => uriOf(path.join(b.fsPath, ...parts)), parse: (s: string) => ({ toString: () => s }) },
            Range: class { constructor(..._a: unknown[]) { /* noop */ } },
            WorkspaceEdit: class { replace() { /* noop */ } },
            RelativePattern: class { constructor(..._a: unknown[]) { /* noop */ } },
            TextDocumentChangeReason: { Undo: 1, Redo: 2 },
            workspace: {
                getConfiguration: () => ({ get: (_k: string, d: unknown) => d }),
                applyEdit: async () => true,
                onDidChangeTextDocument: () => noop,
                onDidChangeConfiguration: () => noop,
                createFileSystemWatcher: () => ({ onDidChange: () => noop, dispose: () => { /* noop */ } }),
                fs: { readFile: async () => new TextEncoder().encode(v0) },
            },
            window: { showErrorMessage: (m: string) => { state.errors.push(m); return undefined; }, showWarningMessage: () => undefined, showInformationMessage: () => undefined },
            commands: { executeCommand: async (...a: any[]) => { state.commands.push(a); } },
            env: { language: 'en', openExternal: async (u: any) => { state.external.push(u.fsPath); return true; } },
            ViewColumn: {},
            EventEmitter: class { event = () => noop; fire() { /* noop */ } },
        };
        const webview: any = {
            html: '', options: {}, cspSource: 'vscode-resource:',
            asWebviewUri: (u: any) => ({ toString: () => 'vscode-resource:' + u.fsPath }),
            postMessage: () => Promise.resolve(true),
            onDidReceiveMessage: (h: any) => { state.receive = h; return noop; },
        };
        const panelObj: any = { webview, active: true, visible: true, onDidChangeViewState: () => noop, onDidDispose: () => noop };
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        const Module = require('module');
        const orig = Module._load;
        Module._load = function (request: string) {
            if (request === 'vscode') { return vscodeNs; }
            // eslint-disable-next-line prefer-rest-params
            return orig.apply(this, arguments as any);
        };
        let mod: any;
        try {
            Object.keys(require.cache).filter((k) => k.includes(`${path.sep}src${path.sep}`)).forEach((k) => { delete require.cache[k]; });
            mod = require('../../src/canvasProvider');
        } finally {
            Module._load = orig;
            Object.keys(require.cache).filter((k) => k.includes(`${path.sep}src${path.sep}`)).forEach((k) => { delete require.cache[k]; });
        }
        const provider = new mod.CanvasProvider({ extensionUri: { fsPath: '/ext' }, globalState: { get: () => true } } as any, { getNoteFolders: () => [] });
        await provider.resolveCustomTextEditor(document as any, panelObj, {} as any);

        await state.receive!({ type: 'openCanvasFileInNewTab', src: 'files/a.pdf' });
        await state.receive!({ type: 'openCanvasFile', src: 'files/a.pdf' });
        await state.receive!({ type: 'openCanvasFileInNewTab', src: 'files/b.zip' });
        await state.receive!({ type: 'openCanvasFileInNewTab', src: '../board.canvas' });
        expect(state.commands).toEqual([
            ['vscode.openWith', expect.objectContaining({ fsPath: path.join(dir, 'files', 'a.pdf') }), 'fractal.fileViewer', { preview: false }],
            ['vscode.openWith', expect.objectContaining({ fsPath: path.join(dir, 'files', 'a.pdf') }), 'fractal.fileViewer'],   // 「開く」は今までどおり
        ]);
        expect(state.external).toEqual([path.join(dir, 'files', 'b.zip')]);
        expect(state.errors.length).toBe(1);
    });
});

// ═══════════════════════════════════════════════════════════════════════════
// CSP-AC-2: マインドマップ（とアウトライナー）の Cmd/Ctrl+/
// ═══════════════════════════════════════════════════════════════════════════

const OUT = () => ({
    version: 1, rootIds: ['r'],
    nodes: {
        r: n('r', 'Root', { children: ['pg', 'fl', 'plain'] }),
        pg: n('pg', 'Page node', { parentId: 'r', isPage: true, pageId: 'page-aaa' }),
        fl: n('fl', 'PDF attached', { parentId: 'r', filePath: 'files/test.pdf' }),
        plain: n('plain', 'Plain node', { parentId: 'r' }),
    },
});
const opens = (page: Page) => page.evaluate(() => (window as any).__testApi.messages
    .filter((m: any) => ['openPageInSidePanel', 'openAttachedFile', 'makePage', 'openPage', 'openPageInTab', 'openNodeFileInTab'].includes(m.type))
    .map((m: any) => [m.type, m.nodeId, m.pageId || null]));
const clearMessages = (page: Page) => page.evaluate(() => { (window as any).__testApi.messages.length = 0; });

test.describe('CSP-AC-2 マインドマップの Cmd/Ctrl+/', () => {
    test('CSP-AC-2: マインドマップで md（page）・ファイルのノードを選んで Cmd/Ctrl+/ するとサイドパネルに開く（page を作らない）。どちらも無いノード・中心では何もしない（キーは外へ通す）', async ({ page }) => {
        await page.goto('/standalone-outliner.html');
        await page.waitForFunction(() => (window as any).__testApi?.ready);
        await page.evaluate((d) => { (window as any).__testApi.initOutliner(d); }, OUT());
        await page.evaluate(() => (window as any).Outliner.setViewMode('mindmap'));
        await expect(page.locator('.mindmap-node[data-node-id="pg"]')).toBeVisible();
        await recordWindowKeys(page);
        await clearMessages(page);

        // page のノード → サイドパネルの md（アウトライナーの page と同じ host の口 openPageInSidePanel）
        await page.locator('.mindmap-node[data-node-id="pg"]').click();
        // キーは e.key の '/' で見る（md のアクションパレットと同じ）。位置が同じ別の字（ドイツ語の配列の Cmd+- = 縮小 — e.code 'Slash'）は取らない
        await page.evaluate((mac) => {
            const t = document.activeElement || document.body;
            t.dispatchEvent(new KeyboardEvent('keydown', { key: '-', code: 'Slash', metaKey: mac, ctrlKey: !mac, bubbles: true, cancelable: true }));
        }, MOD === 'Meta');
        await page.waitForTimeout(50);
        expect(await opens(page)).toEqual([]);
        expect(await windowKeys(page), '取らなかったキーは外へ通す').toEqual([`${MOD}+-`]);
        await page.keyboard.press(`${MOD}+/`);
        await expect.poll(() => opens(page)).toEqual([['openPageInSidePanel', 'pg', 'page-aaa']]);
        // ファイルのノード → 📎 と同じ口（host が Fractal のビューアで見られるものをサイドパネルのビューアに開く）
        await clearMessages(page);
        await page.locator('.mindmap-node[data-node-id="fl"]').click();
        await page.keyboard.press(`${MOD}+/`);
        await expect.poll(() => opens(page)).toEqual([['openAttachedFile', 'fl', null]]);
        expect(await windowKeys(page), '処理した Cmd+/ は外へ流さない').toEqual([]);

        // page も添付も無いノード・中心（タイトル）: 何もしない（page を作らない — Cmd+Enter と違う）。キーは外へ通す
        await clearMessages(page);
        await page.locator('.mindmap-node[data-node-id="plain"]').click();
        await page.keyboard.press(`${MOD}+/`);
        await page.locator('.mindmap-node[data-node-id="r"]').click();
        await page.keyboard.press(`${MOD}+/`);
        await page.waitForTimeout(100);
        expect(await opens(page)).toEqual([]);
        expect(await windowKeys(page)).toEqual([`${MOD}+/`, `${MOD}+/`]);
        // 中身は変えない（page を作っていない）
        const data = await page.evaluate(() => JSON.parse((window as any).__testApi.lastSyncData || 'null'));
        if (data) { expect(data.nodes.plain.isPage).toBeFalsy(); }

        // host の返事（サイドパネルを開く）で、マインドマップのままサイドパネルが出る
        await page.evaluate(() => {
            (window as any).__hostMessageHandler({ type: 'openSidePanel', markdown: '# Page node\n\n本文\n', filePath: '/x/page-aaa.md', fileName: 'page-aaa.md', toc: [], documentBaseUri: '' });
        });
        await expect(page.locator('.side-panel.open')).toBeVisible();
        await expect(page.locator('.mindmap-node[data-node-id="pg"]')).toBeVisible();
    });

    test('CSP-AC-2: アウトライナーでも同じ Cmd/Ctrl+/（page = サイドパネルの md・添付 = 📎 と同じ口・どちらも無い node はキーを外へ通す）', async ({ page }) => {
        await page.goto('/standalone-outliner.html');
        await page.waitForFunction(() => (window as any).__testApi?.ready);
        await page.evaluate((d) => { (window as any).__testApi.initOutliner(d); }, OUT());
        await page.waitForFunction(() => (document.activeElement as HTMLElement)?.classList?.contains('outliner-text'));
        await recordWindowKeys(page);
        await clearMessages(page);
        const text = (id: string) => page.locator(`.outliner-node[data-id="${id}"] .outliner-text`).first();

        await text('pg').click();
        await page.keyboard.press(`${MOD}+/`);
        await expect.poll(() => opens(page)).toEqual([['openPageInSidePanel', 'pg', 'page-aaa']]);
        await clearMessages(page);
        await text('fl').click();
        await page.keyboard.press(`${MOD}+/`);
        await expect.poll(() => opens(page)).toEqual([['openAttachedFile', 'fl', null]]);
        expect(await windowKeys(page)).toEqual([]);

        await clearMessages(page);
        await text('plain').click();
        await page.keyboard.press(`${MOD}+/`);
        await page.waitForTimeout(100);
        expect(await opens(page)).toEqual([]);
        expect(await windowKeys(page)).toEqual([`${MOD}+/`]);
        // 書いている文字は変わらない（'/' を入れない）
        await expect(text('plain')).toHaveText('Plain node');
    });

    test('CSP-AC-2: マインドマップ・アウトライナーの Cmd/Ctrl+/ を押し続けても（repeat）開くのは 1 回（キーは止めたまま）', async ({ page }) => {
        await page.goto('/standalone-outliner.html');
        await page.waitForFunction(() => (window as any).__testApi?.ready);
        await page.evaluate((d) => { (window as any).__testApi.initOutliner(d); }, OUT());
        await page.waitForFunction(() => (document.activeElement as HTMLElement)?.classList?.contains('outliner-text'));
        await recordWindowKeys(page);
        const holdSlash = async (times: number) => {
            await page.keyboard.down(MOD);
            for (let i = 0; i < times; i++) { await page.keyboard.down('/'); }
            await page.keyboard.up('/');
            await page.keyboard.up(MOD);
        };
        // アウトライナー: page の node・添付の node
        await clearMessages(page);
        await page.locator('.outliner-node[data-id="pg"] .outliner-text').first().click();
        await holdSlash(4);
        await page.locator('.outliner-node[data-id="fl"] .outliner-text').first().click();
        await holdSlash(3);
        await page.waitForTimeout(100);
        expect(await opens(page)).toEqual([['openPageInSidePanel', 'pg', 'page-aaa'], ['openAttachedFile', 'fl', null]]);
        // マインドマップ: 同じ
        await page.evaluate(() => (window as any).Outliner.setViewMode('mindmap'));
        await expect(page.locator('.mindmap-node[data-node-id="pg"]')).toBeVisible();
        await clearMessages(page);
        await page.locator('.mindmap-node[data-node-id="pg"]').click();
        await holdSlash(4);
        await page.locator('.mindmap-node[data-node-id="fl"]').click();
        await holdSlash(3);
        await page.waitForTimeout(100);
        expect(await opens(page)).toEqual([['openPageInSidePanel', 'pg', 'page-aaa'], ['openAttachedFile', 'fl', null]]);
        expect(await windowKeys(page), '開けるノードの repeat も外へ流さない').toEqual([]);
    });

    test('CSP-AC-2: マインドマップで Cmd/Ctrl+/・📎 で開いたサイドパネルのビューアを閉じると、元のノードに focus が戻り矢印が効く（開いている間に描き直されても — アウトライナーの 📎 と同じ）', async ({ page }) => {
        await page.goto('/standalone-outliner.html');
        await page.waitForFunction(() => (window as any).__testApi?.ready && (window as any).__viewerSidePanel);
        await page.evaluate((d) => { (window as any).__testApi.initOutliner(d); }, OUT());
        await page.evaluate(() => (window as any).Outliner.setViewMode('mindmap'));
        await expect(page.locator('.mindmap-node[data-node-id="fl"]')).toBeVisible();
        const activeNode = () => page.evaluate(() => {
            const ae = document.activeElement as HTMLElement | null;
            return ae && ae.classList.contains('mindmap-node-text') ? ae.getAttribute('data-node-id') : null;
        });
        /** host の返事（sidePanel.tryOpenViewerPanel が送る openViewerPanel）と同じ message でビューアを開く */
        const hostOpensViewer = async () => {
            await page.evaluate(() => { window.postMessage({ type: 'openViewerPanel', kind: 'html', fileUri: './viewer-fixtures/sample.html', filePath: '/x/test.pdf' }, '*'); });
            await page.waitForSelector('.viewer-side-panel.open');
        };
        const opens: Array<() => Promise<void>> = [
            async () => { await page.keyboard.press(`${MOD}+/`); },
            async () => { await page.locator('.mindmap-node[data-node-id="fl"] .mindmap-node-icon').click(); },
        ];
        for (const [i, open] of opens.entries()) {
            await page.locator('.mindmap-node[data-node-id="fl"]').click();
            await clearMessages(page);
            await open();
            await expect.poll(() => page.evaluate(() => (window as any).__testApi.messages.filter((m: any) => m.type === 'openAttachedFile').length)).toBe(1);
            await hostOpensViewer();
            // 開いている間に描き直す（外の変更の取り込み・スコープの戻しと同じ renderTree）— 開いた時の要素は DOM から外れる
            await page.evaluate(() => (window as any).Outliner.resetSearchAndScope());
            await page.keyboard.press('Escape');
            await expect(page.locator('.viewer-side-panel.open')).toHaveCount(0);
            await expect.poll(activeNode, `#${i}: 閉じたら元のノード（fl）に focus`).toBe('fl');
            await page.keyboard.press('ArrowDown');
            await expect.poll(activeNode, `#${i}: 続けて矢印が効く`).toBe('plain');
        }
    });

    test('CSP-AC-2: Notes — .out をマインドマップにして page・添付のノードで Cmd/Ctrl+/ すると、本物の host（handleNotesMessage）に届いてサイドパネルに開く。サイドパネルの md が開いていても、開けないノードの Cmd+/ でパレットを出さない', async ({ page }) => {
        test.setTimeout(60000);
        const env = await bootNotes(page, { openCanvas: false });
        await page.evaluate(() => (window as any).Outliner.setViewMode('mindmap'));
        await expect(page.locator('.mindmap-node[data-node-id="pg"]')).toBeVisible();
        await recordWindowKeys(page);

        // 添付のノード → host の openAttachedFile（今開いている .out から node の filePath を引く — getCurrentFilePath）
        await page.locator('.mindmap-node[data-node-id="fl"]').click();
        await page.keyboard.press(`${MOD}+/`);
        const h1 = await env.pump();
        expect(h1.filter((m) => /openPageInSidePanel|openAttachedFile|makePage/.test(m.type))).toEqual([{ type: 'openAttachedFile', nodeId: 'fl' }]);
        expect(env.rec.attached).toEqual([['fl', env.outPath]]);

        // page のノード → host の openPageInSidePanel（.out の page の md を引く）→ サイドパネルの md（page は作らない）
        await page.locator('.mindmap-node[data-node-id="pg"]').click();
        await page.keyboard.press(`${MOD}+/`);
        const h2 = await env.pump();
        expect(h2.filter((m) => /openPageInSidePanel|openAttachedFile|makePage/.test(m.type))).toEqual([{ type: 'openPageInSidePanel', nodeId: 'pg', pageId: 'page-plan' }]);
        expect(env.rec.sidePanelMd).toEqual([env.pagePath]);
        await expect(page.locator('.side-panel.open')).toBeVisible();
        await expect(page.locator('.side-panel .side-panel-filename')).toHaveText(path.basename(env.pagePath));
        await expect(page.locator('.mindmap-node[data-node-id="pg"]')).toBeVisible();   // マインドマップのまま
        expect(await windowKeys(page), '処理した Cmd+/ は外へ流さない').toEqual([]);

        // 開けないノード（page も添付も無い）: キーは外へ通し、サイドパネルの md の editor（document の受け口）もパレットを出さない
        //（サイドパネルを細くしてノードを見せる — 押すのはノード）
        await page.evaluate(() => { (document.querySelector('#sidePanel') as HTMLElement).style.width = '300px'; });
        await page.locator('.mindmap-node[data-node-id="plain"]').click();
        await page.keyboard.press(`${MOD}+/`);
        await page.waitForTimeout(100);
        expect(await windowKeys(page)).toEqual([`${MOD}+/`]);
        expect(await paletteShown(page)).toBe(0);
        expect(await page.evaluate(() => (document.activeElement as HTMLElement).getAttribute('data-node-id'))).toBe('plain');
        await expect(page.locator('.side-panel.open')).toBeVisible();
        expect(env.rec.errors).toEqual([]);
    });
});
