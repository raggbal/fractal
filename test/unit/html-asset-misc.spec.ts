/**
 * spec 20261119-1746-html-asset-import — host の通知の配線（export 系）とテストハーネスの登録
 *
 * AC-5（paths.md E1 / E2 / E3）・AC-6（L2）: Export folder・linkedfd に送る・export bundle（md / outliner node）は
 *   HTML を参照先ごと書き出し（書き出した HTML の URL は書き出し先の実在するファイルを指す・元はそのまま = コピー）、
 *   運ばなかった参照（外を指すもの — D2）は 1 回の操作で 1 回だけ知らせる（folder-export-host / export-bundle-host →
 *   notifyHtmlAssetResults）。外を指す参照の無い HTML では何も出さない。
 *   host は vscode を stub して直接呼ぶ（folder-export-host.spec.ts と同じ方法）。文言は本番の t()（en）。
 * AC-11（V1）: note 面（standalone-notes.html）と sidepanel 面（standalone-outliner.html）のハーネスも本番と同じく
 *   viewerModuleUris.html を登録している = そこで開いた files/ の HTML に、隣の images/ の画像と CSS（の中の画像）が
 *   data: で埋め込まれ、HTML のフォルダの外の画像は埋め込まれない（観測は iframe に渡した Blob の中身）。
 * AC-14: note 面のハーネスの bridge に本番 notes-host-bridge.js の notesRegisterExternalUris がある
 *   = 場所の取れた Finder の D&D（Electron 版）が実行時の差し込み無しで場所付きの message として記録される。
 *
 * 実行前に: node test/build-standalone-notes.js && node test/build-standalone-outliner.js
 * （viewer-html の実体は node scripts/build-viewer-modules.js && node test/build-standalone-viewer.js が test/html/viewer-modules/ へ）
 */
import { test, expect, Page } from '@playwright/test';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

// eslint-disable-next-line @typescript-eslint/no-var-requires
const refsLib = require('../../src/shared/html-asset-refs');

const ROOT = path.resolve(__dirname, '..', '..');
const SRC_PREFIX = path.join(ROOT, 'src') + path.sep;

// ─── host を vscode の stub で読む ─────────────────────────────

interface Shown { info: string[]; warn: string[]; error: string[]; dialogs: number }

function purgeSrcCache(): void {
    for (const key of Object.keys(require.cache)) {
        if (key.startsWith(SRC_PREFIX)) { delete require.cache[key]; }
    }
}

/**
 * host の module を vscode の stub で読む。通知は shown に記録し、出力先の dialog は dest を返す。
 * 同じ読み込みの中で i18n も読み、host が使う t() を英語にする（initLocale は module の中の状態）
 */
function loadHost(rel: string, dest: string | null): { host: any; shown: Shown } {
    const shown: Shown = { info: [], warn: [], error: [], dialogs: 0 };
    const stub = {
        window: {
            showOpenDialog: async () => { shown.dialogs++; return dest ? [{ fsPath: dest }] : undefined; },
            showInformationMessage: (m: string) => { shown.info.push(m); return Promise.resolve(undefined); },
            showWarningMessage: (m: string) => { shown.warn.push(m); return Promise.resolve(undefined); },
            showErrorMessage: (m: string) => { shown.error.push(m); return Promise.resolve(undefined); },
        },
        workspace: { getConfiguration: () => ({ get: () => undefined }) },
        env: { appName: 'Visual Studio Code', language: 'en' },
        Uri: { file: (p: string) => ({ fsPath: p }) },
    };
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const Module = require('module');
    const origLoad = Module._load;
    purgeSrcCache();
    Module._load = function (request: string) {
        if (request === 'vscode') { return stub; }
        // eslint-disable-next-line prefer-rest-params
        return origLoad.apply(this, arguments as any);
    };
    try {
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        const host = require(rel);
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        require('../../src/i18n/messages').initLocale('en', 'en');
        return { host, shown };
    } finally {
        Module._load = origLoad;
        purgeSrcCache();
    }
}

// ─── fixture ─────────────────────────────────────────

let tmpRoot: string;
test.beforeAll(() => {
    tmpRoot = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'html-asset-misc-')));
});
test.afterAll(() => {
    try { fs.rmSync(tmpRoot, { recursive: true, force: true }); } catch { /* ignore */ }
});

function put(p: string, content: string): void {
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, content);
}

/**
 * 入れ物 outer の中の note/（outer/secret.png は note の外）:
 * files/report.html = images/a.png + files/style.css（→ images/bg.png）+ note の外の 1 件、files/plain.html = images/a.png だけ、
 * doc.md = report.html の 📎。返り値の src = 元のファイルの中身（書き出しの後も同じこと = コピー）
 */
function mkSrcNote(name: string) {
    const outer = fs.mkdtempSync(path.join(tmpRoot, name + '-'));
    const note = path.join(outer, 'note');
    const files: Record<string, string> = {
        'images/a.png': 'PNG-A',
        'images/bg.png': 'PNG-BG',
        'files/style.css': 'body{background:url(../images/bg.png)}',
        'files/report.html': '<link rel="stylesheet" href="style.css"><img src="../images/a.png"><img src="../../secret.png">',
        'files/plain.html': '<img src="../images/a.png">',
        'doc.md': '# Doc\n\n[📎 report.html](files/report.html)\n',
    };
    for (const [rel, body] of Object.entries(files)) { put(path.join(note, rel), body); }
    put(path.join(outer, 'secret.png'), 'SECRET');
    return { note, files, secret: path.join(outer, 'secret.png') };
}

const OUTSIDE_URL = '../../secret.png';

/** HTML・CSS の中のローカルを指す URL（raw と、その文書の場所から解決した絶対パス） */
function localRefs(docAbs: string): { raw: string; abs: string }[] {
    const text = fs.readFileSync(docAbs).toString('latin1');
    const refs = /\.css$/i.test(docAbs) ? refsLib.scanCssRefs(text) : refsLib.scanHtmlRefs(text).refs;
    const out: { raw: string; abs: string }[] = [];
    for (const r of refs) {
        const u = refsLib.decodeEntities(r.raw);
        if (!refsLib.isLocalRef(u)) { continue; }
        const p = refsLib.splitRefSuffix(u.trim()).path;
        out.push({ raw: r.raw, abs: path.resolve(path.dirname(docAbs), decodeURIComponent(p)) });
    }
    return out;
}

/**
 * 書き出した HTML（とリンク先の CSS）の URL は、外を指す 1 件のほかはどれも root の中の実在するファイルを指す。
 * 返り値 = たどった参照先（root からの相対・並べ替え済み）
 */
function expectRefsResolve(root: string, htmlAbs: string): string[] {
    const seen = new Set<string>();
    const visit = (doc: string) => {
        for (const r of localRefs(doc)) {
            if (r.raw === OUTSIDE_URL) { continue; }
            expect(fs.existsSync(r.abs), `${path.relative(root, doc)}: ${r.raw} → ${r.abs}`).toBe(true);
            expect(r.abs.startsWith(root + path.sep), `${r.raw} が書き出し先の外を指す`).toBe(true);
            if (seen.has(r.abs)) { continue; }
            seen.add(r.abs);
            if (/\.(html?|css)$/i.test(r.abs)) { visit(r.abs); }
        }
    };
    visit(htmlAbs);
    expect(fs.readFileSync(htmlAbs, 'utf8'), '外を指す URL が元のまま残っていない').toContain(`src="${OUTSIDE_URL}"`);
    return Array.from(seen).map((p) => path.relative(root, p).split(path.sep).join('/')).sort();
}

/** 元は 1 バイトも変わらない（書き出しはコピー） */
function expectSourceIntact(src: ReturnType<typeof mkSrcNote>): void {
    for (const [rel, body] of Object.entries(src.files)) {
        expect(fs.readFileSync(path.join(src.note, rel), 'utf8'), `元の ${rel} が変わった`).toBe(body);
    }
}

function findFiles(dir: string, re: RegExp): string[] {
    const out: string[] = [];
    const walk = (d: string) => {
        for (const e of fs.readdirSync(d, { withFileTypes: true })) {
            const p = path.join(d, e.name);
            if (e.isDirectory()) { walk(p); } else if (re.test(e.name)) { out.push(p); }
        }
    };
    walk(dir);
    return out;
}

const OUTSIDE_WARNING = '1 file(s) referenced by report.html are outside its folder and were not imported (the links were left as they were).';

const fileNode = (id: string, text: string, filePath: string) => ({ id, text, subtext: '', pageId: null, filePath, images: [], children: [] });

function exportTarget(src: ReturnType<typeof mkSrcNote>, tree: unknown[]) {
    return {
        tree, srcOutDir: src.note, srcPagesDir: src.note,
        srcFileDir: path.join(src.note, 'files'), srcImageDir: path.join(src.note, 'images'),
    };
}

// ═══════════════════════════════════════════════════════════════════════════

test.describe('export 系の host: HTML を参照先ごと書き出し、運ばなかった分を 1 回だけ知らせる', () => {
    test('AC-5 Export folder（E2）: file node の HTML は隣の images/・files/ ごと書き出され、外を指す参照の通知は 1 回（外の無い HTML では出ない）', async () => {
        const src = mkSrcNote('e2');
        const dest = fs.mkdtempSync(path.join(tmpRoot, 'e2-dest-'));
        const { host, shown } = loadHost('../../src/shared/folder-export-host', dest);
        const outcome = await host.runFolderExportWithDialog(exportTarget(src, [fileNode('n1', 'Report', 'files/report.html')]));
        expect(outcome.status).toBe('exported');
        expect(shown.dialogs).toBe(1);
        const [html] = findFiles(dest, /\.html$/i);
        expect(path.dirname(html)).toBe(dest);
        // 実フォルダの並び（D1）: HTML の隣に images/ と files/
        expect(expectRefsResolve(dest, html)).toEqual(['files/style.css', 'images/a.png', 'images/bg.png']);
        expect(fs.existsSync(path.join(dest, 'secret.png'))).toBe(false);
        expect(shown.warn).toEqual([OUTSIDE_WARNING]);
        expect(shown.info.length, '完了の通知').toBe(1);
        expectSourceIntact(src);

        // 外を指す参照の無い HTML: 書き出すだけで警告は出ない
        const dest2 = fs.mkdtempSync(path.join(tmpRoot, 'e2-dest2-'));
        const again = loadHost('../../src/shared/folder-export-host', dest2);
        const o2 = await again.host.runFolderExportWithDialog(exportTarget(src, [fileNode('n2', 'Plain', 'files/plain.html')]));
        expect(o2.status).toBe('exported');
        expect(fs.readFileSync(path.join(dest2, 'images', 'a.png'), 'utf8')).toBe('PNG-A');
        expect(again.shown.warn).toEqual([]);
    });

    test('AC-6 linkedfd に送る（L2 = runSendNodesToFolderLink）: dialog を出さずに HTML を参照先ごと送り、通知は 1 回だけ（二重にならない）', async () => {
        const src = mkSrcNote('l2');
        const fd = fs.mkdtempSync(path.join(tmpRoot, 'l2-fd-'));
        const { host, shown } = loadHost('../../src/shared/folder-export-host', null);
        const outcome = await host.runSendNodesToFolderLink({
            ...exportTarget(src, [{ ...fileNode('p', 'Pack', ''), filePath: null, children: [fileNode('c', 'Report', 'files/report.html')] }]),
            destRoot: fd,
        });
        expect(outcome.status).toBe('exported');
        expect(shown.dialogs, '宛先は linkedfd の root に決まっている').toBe(0);
        const [html] = findFiles(fd, /\.html$/i);
        // 子のある node はフォルダ。HTML はその中、参照先は HTML の隣の images/・files/
        expect(path.dirname(html)).toBe(path.join(fd, 'Pack'));
        expect(expectRefsResolve(fd, html)).toEqual(['Pack/files/style.css', 'Pack/images/a.png', 'Pack/images/bg.png']);
        expect(shown.warn).toEqual([OUTSIDE_WARNING]);
        // 境界をまたぐ転送は常にコピー（元は全部残る — 20261027-1556-linkedfd-copy-only#D1）
        expectSourceIntact(src);
    });

    test('AC-5 md の export bundle（E3 = runExportBundle）: 📎 の HTML は bundle の files/・images/ へ参照先ごと入り、通知は 1 回', async () => {
        const src = mkSrcNote('e3');
        const dest = fs.mkdtempSync(path.join(tmpRoot, 'e3-dest-'));
        const { host, shown } = loadHost('../../src/shared/export-bundle-host', dest);
        await host.runExportBundle(path.join(src.note, 'doc.md'), { includeChildren: false, recurseChildren: false, includeLinks: false, recurseLinks: false });
        const bundle = path.join(dest, 'doc');
        expect(fs.readFileSync(path.join(bundle, 'doc.md'), 'utf8')).toContain('[📎 report.html](files/report.html)');
        const html = path.join(bundle, 'files', 'report.html');
        expect(expectRefsResolve(bundle, html)).toEqual(['files/style.css', 'images/a.png', 'images/bg.png']);
        expect(shown.error).toEqual([]);
        expect(shown.info.length, '完了の通知').toBe(1);
        expect(shown.warn).toEqual([OUTSIDE_WARNING]);
        expectSourceIntact(src);
    });

    test('AC-5 outliner node の export bundle（E1 = runExportOutlinerNodesBundle）: file node の HTML は bundle の中で参照先ごと閉じ、通知は 1 回', async () => {
        const src = mkSrcNote('e1');
        const dest = fs.mkdtempSync(path.join(tmpRoot, 'e1-dest-'));
        const { host, shown } = loadHost('../../src/shared/export-bundle-host', dest);
        await host.runExportOutlinerNodesBundle({
            nodeId: 'n1',
            nodes: [{ text: 'Report', level: 0, filePath: 'files/report.html' }, { text: 'Plain', level: 0, filePath: 'files/plain.html' }],
            srcOutDir: src.note, srcPagesDir: src.note, srcFileDir: path.join(src.note, 'files'),
        });
        const bundle = path.join(dest, 'n1');
        const md = fs.readFileSync(path.join(bundle, 'n1.md'), 'utf8');
        expect(md).toContain('[📎 Report](files/report.html)');
        expect(md).toContain('[📎 Plain](files/plain.html)');
        expect(expectRefsResolve(bundle, path.join(bundle, 'files', 'report.html'))).toEqual(['files/style.css', 'images/a.png', 'images/bg.png']);
        expect(fs.readFileSync(path.join(bundle, 'files', 'plain.html'), 'utf8')).toMatch(/^<img src="\.\.\/images\/a(-1)?\.png">$/);
        expect(shown.error).toEqual([]);
        // 2 つの HTML を運んでも、外を指す参照があったのは report.html だけ → 1 回
        expect(shown.warn).toEqual([OUTSIDE_WARNING]);
        expectSourceIntact(src);
    });
});

// ─── ハーネス（note 面・sidepanel 面）────────────────────────────

const FIX = path.join(ROOT, 'test', 'html', 'viewer-fixtures', 'html-misc');
const FIX_URL = './viewer-fixtures/html-misc/';
const BYTES = { a: 'PNG-MISC-A', bg: 'PNG-MISC-BG', out: 'PNG-MISC-OUT' };

/** fixture を書く（同じ中身なら書かない。書くときは rename で差し替え、別の worker の読みかけを壊さない） */
function writeFixture(rel: string, data: string): void {
    const p = path.join(FIX, rel);
    try { if (fs.readFileSync(p, 'utf8') === data) { return; } } catch { /* まだ無い */ }
    fs.mkdirSync(path.dirname(p), { recursive: true });
    const tmp = `${p}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, data);
    fs.renameSync(tmp, p);
}

/** note の並び（D1）: HTML は files/、画像は images/。outside.png は note の外 */
function writeViewerFixtures(): void {
    writeFixture('outside.png', BYTES.out);
    writeFixture('note/images/a.png', BYTES.a);
    writeFixture('note/files/bg.png', BYTES.bg);
    writeFixture('note/files/style.css', '.bg { background-image: url(bg.png); }');
    writeFixture('note/files/page.html', [
        '<!DOCTYPE html><html><head><meta charset="utf-8"><link rel="stylesheet" href="style.css"></head><body>',
        '<img id="img-a" src="../images/a.png"><img id="img-out" src="../../outside.png"><div class="bg">bg</div>',
        '</body></html>',
    ].join('\n'));
}

/** iframe に渡る HTML（Blob）を記録する */
async function recordHtmlBlobs(page: Page): Promise<void> {
    await page.evaluate(() => {
        const w = window as any;
        w.__fvBlobs = [];
        const orig = URL.createObjectURL.bind(URL);
        URL.createObjectURL = (b: Blob) => { if (b instanceof Blob && /text\/html/.test(b.type)) { w.__fvBlobs.push(b); } return orig(b); };
    });
}

async function producedHtml(page: Page, frameSelector: string): Promise<string> {
    await page.waitForSelector(frameSelector, { timeout: 10000 });
    await expect.poll(() => page.evaluate(() => ((window as any).__fvBlobs || []).length), { timeout: 10000 }).toBeGreaterThan(0);
    return page.evaluate(async () => {
        const blobs = (window as any).__fvBlobs as Blob[];
        return blobs[blobs.length - 1].text();
    });
}

/**
 * host が message に載せる埋め込みの一覧（spec 20261119-1746 SEC-1）: 本番と同じ htmlEmbedAllowList を fixture のディスクに当て、
 * ハーネスの URL（test/html を配る）にしたもの（本番は htmlEmbedAllowUris が asWebviewUri で URL にする）
 */
function hostEmbedAllow(page: Page, rel: string): string[] {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { htmlEmbedAllowList } = require('../../src/shared/html-asset-transfer');
    const served = path.join(ROOT, 'test', 'html');
    return (htmlEmbedAllowList(path.join(FIX, rel)) as string[]).map((abs) =>
        new URL('/' + path.relative(served, abs).split(path.sep).map(encodeURIComponent).join('/'), page.url()).href);
}

/** 埋め込まれた data: の中身の一覧と、残ったローカル参照 */
function inspectProduced(html: string): { inlined: string[]; local: string[] } {
    const inlined: string[] = [];
    const local: string[] = [];
    for (const r of refsLib.scanHtmlRefs(html).refs) {
        const u = String(r.url).trim();
        const m = /^data:[^,]*;base64,(.*)$/i.exec(u);
        if (m) { inlined.push(Buffer.from(m[1], 'base64').toString('latin1')); continue; }
        if (refsLib.isLocalRef(u)) { local.push(u); }
    }
    return { inlined: inlined.sort(), local };
}

test.describe('ハーネスの登録（本番の webview と同じ口）', () => {
    test.beforeAll(() => writeViewerFixtures());

    test('AC-11 note 面のハーネス（standalone-notes.html）で開いた files/ の HTML に、隣の images/ の画像と CSS の画像が埋め込まれる（外の画像は埋め込まない）', async ({ page }) => {
        await page.goto('/standalone-notes.html');
        await page.waitForFunction(() => (window as any).__viewerDispatcher);
        await recordHtmlBlobs(page);
        // host（tryShowNoteViewer）と同じく、実体で確かめた埋め込みの一覧を載せる（無い message は埋め込まない — SEC-1）
        const allow = hostEmbedAllow(page, 'note/files/page.html');
        await page.evaluate(({ u, a }) => {
            window.postMessage({ type: 'showNoteViewer', kind: 'html', fileUri: u, fileName: 'page.html', filePath: '/x/note/files/page.html', embedAllow: a }, '*');
        }, { u: FIX_URL + 'note/files/page.html', a: allow });
        const r = inspectProduced(await producedHtml(page, '#viewerContainer .viewer-html-frame'));
        expect(r.inlined, 'images/a.png と CSS の bg.png が data: で入る').toEqual([BYTES.a, BYTES.bg]);
        expect(r.local).toEqual(['../../outside.png']);
        expect(await page.locator('#viewerContainer iframe.viewer-html-frame').getAttribute('sandbox')).toBe('allow-scripts');
    });

    test('AC-11 sidepanel 面のハーネス（standalone-outliner.html）で開いた files/ の HTML にも、隣の images/ の画像と CSS の画像が埋め込まれる', async ({ page }) => {
        await page.goto('/standalone-outliner.html');
        await page.waitForFunction(() => (window as any).__viewerSidePanel);
        await recordHtmlBlobs(page);
        // host（sidePanelManager.tryOpenViewerPanel）と同じく、実体で確かめた埋め込みの一覧を載せる（SEC-1）
        const allow = hostEmbedAllow(page, 'note/files/page.html');
        await page.evaluate(({ u, a }) => {
            window.postMessage({ type: 'openViewerPanel', kind: 'html', fileUri: u, filePath: '/x/note/files/page.html', embedAllow: a }, '*');
        }, { u: FIX_URL + 'note/files/page.html', a: allow });
        const r = inspectProduced(await producedHtml(page, '.viewer-side-panel .viewer-html-frame'));
        expect(r.inlined).toEqual([BYTES.a, BYTES.bg]);
        expect(r.local).toEqual(['../../outside.png']);
        expect(await page.locator('.viewer-side-panel iframe.viewer-html-frame').getAttribute('sandbox')).toBe('allow-scripts');
    });

    test('AC-14 note 面のハーネスの bridge に notesRegisterExternalUris がある: 場所の取れた Finder の D&D が差し込み無しで場所付きの message になる', async ({ page }) => {
        await page.goto('/standalone-notes.html');
        await page.waitForFunction(() => (window as any).__testApi?.ready);
        await page.evaluate(() => {
            (window as any).__testApi.initNotesPanel(
                [{ filePath: '/test/note.md', title: 'Doc', id: 'mdDoc' }], '/test/note.md',
                { version: 1, rootIds: ['mdDoc'], items: { mdDoc: { type: 'file', id: 'mdDoc', title: 'Doc', ext: 'md' } } });
        });
        await page.waitForTimeout(150);
        const msgs = await page.evaluate(async () => {
            const w = window as any;
            // Electron 版の panel の preload が出すもの（electron/src/renderer/panel-preload.ts）の stub
            w.fractalElectron = { getPathForFile: (f: File) => '/tmp/fr misc/' + f.name };
            w.__testApi.notesMessages.length = 0;
            const dt = new DataTransfer();
            dt.items.add(new File(['<img src="a.png">'], 'report.html', { type: 'text/html' }));
            const el = document.getElementById('notesFileList') as HTMLElement;
            const rect = el.getBoundingClientRect();
            for (const type of ['dragover', 'drop']) {
                const ev = new DragEvent(type, { bubbles: true, cancelable: true, clientX: rect.left + rect.width / 2, clientY: rect.top + rect.height * 0.98 });
                Object.defineProperty(ev, 'dataTransfer', { value: dt, configurable: true });
                el.dispatchEvent(ev);
            }
            await new Promise((res) => setTimeout(res, 300));
            return JSON.parse(JSON.stringify(w.__testApi.notesMessages));
        });
        expect(msgs.map((m: any) => m.type), JSON.stringify(msgs)).toEqual(['notesRegisterExternalUris']);
        expect(msgs[0]).toMatchObject({ uris: ['file:///tmp/fr%20misc/report.html'], parentId: null, index: 1 });
    });
});
