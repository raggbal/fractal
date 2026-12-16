/**
 * icon-library-manager.spec.ts — アイコン集の画面（spec 20261216-0347-icon-library-manager D6 / D5 / D3 — ICL-AC-2）
 *
 * - ICL-AC-2: アイコン集の画面（本物の HTML — src/iconLibraryManagerHtml.ts を本物の Chromium で）と本物の host の中身（src/iconLibraryManager.ts —
 *   置き場は一時の HOME）をつないで操作する: フォルダを足す（host のフォルダを選ぶ画面 — 名前は今の決め方）・名前を直す（Enter・空で今の決め方）・
 *   並べ替え（↑↓）・外す（×）・同じフォルダは断る・各社の行（ページを開く・利用規約 — 画面の言語の URL を host が開く・ダウンロードして取り込む — 偽の
 *   ページと zip・最新です・見つからないときはわけとページ）。どれも置き場 ~/.fractal/icon-libraries.json に書かれ、AI の一覧（MCP の fractal_icon_libraries
 *   の libraries）・キャンバスのアイコンの一覧（本物の host が置き場から読む）が同じ並び・名前になる
 * - ICL-AC-2 D8: 初めて取り込む会社は、落とす前に「利用規約に同意して取り込む」を確かめる（規約のページを開くボタン・やめる / Esc は何も落とさない・
 *   同意は会社ごとに置き場に覚えて次からは聞かない・聞いていない会社の同意は受けない）
 * - ICL-AC-2（キャンバスのアイコンの一覧から開く）: VS Code のキャンバスのエディタの webview（test/html/standalone-canvas.html — 本物の canvas.js）と
 *   Notes（standalone-notes.html + 本物の handleNotesMessage）で、集が無ければ「アイコン集を足す…」・あれば「管理…」→ host にアイコン集の画面を頼む。
 *   画面で足した集が、開いているキャンバスの一覧に入る（canvasIconsChanged → 頼み直し — 本物の host が置き場から返す）
 * - ICL-AC-2（デスクトップ版の設定から）: 設定の画面（electron/src/renderer/settings-page.ts を jsdom で）の「キャンバスのアイコン集」の行は「アイコン集を管理…」
 *   のボタンで、押すとその行のコマンドを頼む（デスクトップ版の本物のバンドルは test/unit/icon-library-desktop.spec.ts）
 * 本物の通信・ユーザーの ~/.fractal には触らない（HOME は一時のフォルダ・偽のページと zip）。
 */
import { test, expect, Page } from '@playwright/test';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { JSDOM } from 'jsdom';
import * as ts from 'typescript';
import { initLocale } from '../../src/i18n/messages';
import { IconLibraryManager, iconLibraryManagerTexts } from '../../src/iconLibraryManager';
import { buildIconLibraryManagerHtml } from '../../src/iconLibraryManagerHtml';
import { iconLibraryStoreFile, importedIconsRoot } from '../../src/shared/icon-library-store';
import { listCanvasIconLibraries, loadCanvasIconLibraries, _clearIconLibraryCache } from '../../src/shared/canvas-icon-libraries';
import { buildSettingsSchema } from '../../electron/src/main/settings-schema';
import { settingsTexts } from '../../electron/src/main/settings-texts';
import { buildZip, svgIcon } from '../utils/icon-zip-builder';
import { fakeIconWeb, AWS_PAGE_URL, AWS_ZIP, awsPage, GOOGLE_PAGE_URL } from '../utils/fake-icon-web';
import { loadIconMcpTools } from '../utils/icon-mcp-tools';

const ROOT = path.resolve(__dirname, '../..');
const dirs: string[] = [];
function tmp(prefix: string): string {
    const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
    dirs.push(d);
    return d;
}
test.afterAll(() => { for (const d of dirs) { try { fs.rmSync(d, { recursive: true, force: true }); } catch { /* noop */ } } });
const REAL_HOME = process.env.HOME;
test.beforeEach(() => { _clearIconLibraryCache(); });
test.afterEach(() => { if (REAL_HOME === undefined) { delete process.env.HOME; } else { process.env.HOME = REAL_HOME; } });

function put(file: string, content: string | Buffer): string {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, content);
    return file;
}
/** 一時の HOME と、そこのアイコンのフォルダ（AWS の配布物の形・Azure） */
function homeWithIcons() {
    const home = tmp('iclp-home-');
    const aws = path.join(home, 'icons', 'Asset-Package_07312025');
    put(path.join(aws, 'Architecture-Service-Icons_07312025', 'Arch_Compute', '64', 'Arch_Amazon-EC2_64.svg'), svgIcon('#ED7100'));
    const azure = path.join(home, 'Downloads', 'Azure_Public_Service_Icons');
    put(path.join(azure, 'Icons', 'compute', '10021-icon-service-Virtual-Machine.svg'), svgIcon('#0078D4'));
    put(path.join(azure, 'Icons', 'storage', '10086-icon-service-Storage-Accounts.svg'), svgIcon('#0078D4'));
    return { home, aws, azure, file: iconLibraryStoreFile(home) };
}
const storeNames = (file: string) => JSON.parse(fs.readFileSync(file, 'utf8')).libraries.map((e: any) => e.name);

/**
 * アイコン集の画面を本物の Chromium で開き、本物の host の中身（IconLibraryManager）とつなぐ。webview の acquireVsCodeApi の代わりに、画面の postMessage を
 * host の receive へ（exposeFunction）・host の post を画面の message へ
 */
async function openManager(page: Page, home: string, lang: string, o: { folders?: string[]; zips?: string[]; fetch?: any } = {}) {
    initLocale(lang, lang);
    const opened: string[] = [];
    const folders = (o.folders || []).slice();
    const zips = (o.zips || []).slice();
    let pending: Promise<unknown> = Promise.resolve();
    const closed: number[] = [];
    const core = new IconLibraryManager({
        storeOptions: () => ({ home, env: {}, legacyFiles: false }),
        pickFolder: async () => folders.shift(),
        pickZip: async () => zips.shift(),
        openExternal: async (url) => { opened.push(url); },
        post: (m) => { pending = pending.then(() => page.evaluate((x) => window.postMessage(x, '*'), m as any)).catch(() => undefined); },
        fetch: o.fetch,
        lang: () => lang,
        close: () => { closed.push(Date.now()); },
    });
    const received: any[] = [];
    await page.exposeFunction('__iconLibrariesToHost', async (m: any) => { received.push(m); await core.receive(m); });
    const html = buildIconLibraryManagerHtml({ nonce: 'n0nce', lang, theme: 'light', designCss: '', texts: iconLibraryManagerTexts() });
    const fakeApi = `<script nonce="n0nce">window.acquireVsCodeApi = function () { return { postMessage: function (m) { window.__iconLibrariesToHost(m); }, getState: function () { return null; }, setState: function () {} }; };</script>`;
    await page.setContent(html.replace('<script type="application/json"', `${fakeApi}<script type="application/json"`));
    await expect(page.locator('.il-vendor')).toHaveCount(3);   // host の様子が届いて描いた
    return { core, opened, received, closed, flush: () => pending };
}
const rowNames = (page: Page) => page.locator('#ilList .il-name').evaluateAll((xs) => xs.map((x) => (x as HTMLInputElement).value));
const row = (page: Page, i: number) => page.locator('#ilList .il-row').nth(i);

test.describe('ICL-AC-2 アイコン集の画面', () => {
    test('ICL-AC-2 閉じる: 見出しの横の「閉じる」（画面の言語）で host が画面を閉じる（VS Code はタブ・デスクトップ版は窓の中の画面 — 開く前のキャンバスなどに戻る）。置き場が壊れていても押せる', async ({ page }) => {
        const { home, file } = homeWithIcons();
        const m = await openManager(page, home, 'ja');
        const close = page.locator('#ilClose');
        await expect(close).toHaveText('閉じる');
        await expect(close).toBeEnabled();
        await close.click();
        await expect.poll(() => m.closed.length).toBe(1);
        expect(m.received.filter((x) => x.type === 'iconLibrariesClose')).toEqual([{ type: 'iconLibrariesClose' }]);
        // 置き場が壊れていても閉じられる（変える部品は押せない）
        put(file, '{ broken');
        await m.core.post();
        await expect(page.locator('#ilStore')).toBeVisible();
        await expect(page.locator('#ilAddFolder')).toBeDisabled();
        await expect(close).toBeEnabled();
        await close.click();
        await expect.poll(() => m.closed.length).toBe(2);
    });

    test('ICL-AC-2 足す・名前・並べ替え・外すが置き場に書かれ、画面の一覧・AI（MCP）の一覧・キャンバスのアイコンの一覧が同じ並び・名前になる。同じフォルダは断る（知らせ）', async ({ page }) => {
        const h = homeWithIcons();
        process.env.HOME = h.home;
        const m = await openManager(page, h.home, 'ja', { folders: [h.aws, h.azure, h.aws] });
        await expect(page.locator('#ilEmpty')).toBeVisible();
        await expect(page.locator('#ilIntro')).toContainText('~/.fractal/icon-libraries.json');
        // 足す（host のフォルダを選ぶ画面 — 名前は今の決め方）
        await page.locator('#ilAddFolder').click();
        await expect.poll(() => rowNames(page)).toEqual(['AWS']);
        await expect(page.locator('#ilNotice')).toHaveText('「AWS」を足しました。');
        await expect(row(page, 0).locator('.il-path')).toHaveText(['~', 'icons', 'Asset-Package_07312025'].join(path.sep));
        await expect(row(page, 0).locator('.il-status')).toHaveText('アイコン 1 個');
        await page.locator('#ilAddFolder').click();
        await expect.poll(() => rowNames(page)).toEqual(['AWS', 'Azure']);
        expect(storeNames(h.file)).toEqual(['AWS', 'Azure']);
        // 同じフォルダ: 断って知らせる（置き場は変わらない）
        await page.locator('#ilAddFolder').click();
        await expect(page.locator('#ilNotice')).toHaveText('そのフォルダはもう「AWS」として入っています。');
        expect(storeNames(h.file)).toEqual(['AWS', 'Azure']);
        // 名前を直す（Enter で書く）
        const name0 = row(page, 0).locator('.il-name');
        await name0.fill('AWS アーキテクチャ');
        await name0.press('Enter');
        await expect.poll(() => storeNames(h.file)).toEqual(['AWS アーキテクチャ', 'Azure']);
        // 同じ名前は断る（欄は置き場の名前に戻る）
        const name1 = row(page, 1).locator('.il-name');
        await name1.fill('aws アーキテクチャ');
        await name1.press('Enter');
        await expect(page.locator('#ilNotice')).toHaveText('「AWS アーキテクチャ」という名前のアイコン集がもうあります。');
        await expect.poll(() => rowNames(page)).toEqual(['AWS アーキテクチャ', 'Azure']);
        // 空にすると今の決め方の名前（欄を離れたときに書く）
        await name0.fill('');
        await name0.blur();
        await expect.poll(() => storeNames(h.file)).toEqual(['AWS', 'Azure']);
        // Esc で戻す（書かない）
        await name1.fill('書きかけ');
        await name1.press('Escape');
        await expect(name1).toHaveValue('Azure');
        // 並べ替え（↓ / ↑ — 端のボタンは押せない）
        await expect(row(page, 0).locator('.il-up')).toBeDisabled();
        await expect(row(page, 1).locator('.il-down')).toBeDisabled();
        await row(page, 0).locator('.il-down').click();
        await expect.poll(() => storeNames(h.file)).toEqual(['Azure', 'AWS']);
        await expect.poll(() => rowNames(page)).toEqual(['Azure', 'AWS']);
        // AI の一覧（MCP の fractal_icon_libraries — 同じ置き場）・キャンバスのアイコンの一覧（本物の host が読む正典）と同じ
        const mcp = await loadIconMcpTools();
        const ai = await mcp.toolIconLibraries({ op: 'libraries' });
        expect(ai.libraries.map((x: any) => x.name)).toEqual(['Azure', 'AWS']);
        const palette = await listCanvasIconLibraries(loadCanvasIconLibraries({ home: h.home, env: {} }).libraries, { homeDir: h.home });
        expect(palette.libraries.map((l) => l.name)).toEqual(['Azure', 'AWS']);
        // 外す（×）— フォルダは残す・focus は同じ所の行へ
        await row(page, 0).locator('.il-remove').click();
        await expect.poll(() => storeNames(h.file)).toEqual(['AWS']);
        await expect(page.locator('#ilNotice')).toHaveText('「Azure」を一覧から外しました。フォルダとアイコンは残っています。');
        await expect(row(page, 0).locator('.il-remove')).toBeFocused();
        expect(fs.existsSync(h.azure)).toBe(true);
        expect((await mcp.toolIconLibraries({ op: 'libraries' })).libraries.map((x: any) => x.name)).toEqual(['AWS']);
        // 文字は textContent（名前・パスに HTML を入れても要素にならない）
        await name0.fill('<img src=x onerror=alert(1)>');
        await name0.press('Enter');
        await expect.poll(() => storeNames(h.file)).toEqual(['<img src=x onerror=alert(1)>']);
        expect(await page.locator('#ilList img').count()).toBe(0);
    });

    test('ICL-AC-2 各社の行: ページ・利用規約は画面の言語の URL を host が開く（画面は URL を送らない — 会社と種類だけ）。ダウンロードして取り込む（偽のページと zip）→ 一覧に AWS（版・日付）・もう一度で最新です。見つからないときはわけを出してページを開く', async ({ page }) => {
        const h = homeWithIcons();
        process.env.HOME = h.home;
        const z = buildZip([{ name: 'Architecture-Service-Icons_07312026/Arch_Compute/64/Arch_AWS-Lambda_64.svg', data: svgIcon('#FF9900') }]);
        const web = fakeIconWeb({ [AWS_PAGE_URL]: { body: awsPage([AWS_ZIP('07312026')]) }, [AWS_ZIP('07312026')]: { body: z }, [GOOGLE_PAGE_URL]: { body: '<html>moved</html>' } });
        const m = await openManager(page, h.home, 'ja', { fetch: web.fetch });
        const vendor = (id: string) => page.locator(`.il-vendor[data-vendor="${id}"]`);
        await expect(page.locator('.il-vendor .il-vendor-name')).toHaveText(['AWS', 'Azure', 'Google Cloud']);
        await expect(vendor('aws').locator('[data-action="page"]')).toHaveAttribute('title', 'https://aws.amazon.com/jp/architecture/icons/');
        await expect(vendor('azure').locator('[data-action="terms"]')).toHaveAttribute('title', 'https://learn.microsoft.com/ja-jp/azure/architecture/icons/#icon-terms');
        await vendor('aws').locator('[data-action="page"]').click();
        await vendor('azure').locator('[data-action="terms"]').click();
        await vendor('google-cloud').locator('[data-action="page"]').click();
        await vendor('google-cloud').locator('[data-action="terms"]').click();
        await expect.poll(() => m.opened).toEqual([
            'https://aws.amazon.com/jp/architecture/icons/', 'https://learn.microsoft.com/ja-jp/azure/architecture/icons/#icon-terms',
            'https://cloud.google.com/icons?hl=ja', 'https://policies.google.com/terms?hl=ja',
        ]);
        expect(m.received.filter((x) => x.type === 'iconLibrariesVendor')).toEqual([
            { type: 'iconLibrariesVendor', vendor: 'aws', action: 'page' }, { type: 'iconLibrariesVendor', vendor: 'azure', action: 'terms' },
            { type: 'iconLibrariesVendor', vendor: 'google-cloud', action: 'page' }, { type: 'iconLibrariesVendor', vendor: 'google-cloud', action: 'terms' },
        ]);
        await expect(vendor('aws').locator('.il-vendor-status')).toHaveText('まだ取り込んでいません');
        // ダウンロードして取り込む（spec 20261216-0347-icon-library-manager D8: 初めての会社は利用規約に同意してから — 下の D8 の試験）
        await vendor('aws').locator('[data-action="import"]').click();
        await vendor('aws').locator('[data-action="accept"]').click();
        await expect(page.locator('#ilNotice')).toHaveText('AWS（版 07312026）を取り込みました — アイコンのファイル 1 個。', { timeout: 15_000 });
        const today = new Date().toISOString().slice(0, 10);
        await expect(vendor('aws').locator('.il-vendor-status')).toHaveText(`版 07312026・${today} に取り込み · ${today} に利用規約に同意`);
        await expect.poll(() => rowNames(page)).toEqual(['AWS']);
        await expect(row(page, 0).locator('.il-path')).toHaveText(['~', '.fractal', 'icons', 'aws-07312026'].join(path.sep));
        expect(fs.existsSync(path.join(importedIconsRoot(h.home), 'aws-07312026', 'Architecture-Service-Icons_07312026', 'Arch_Compute', '64', 'Arch_AWS-Lambda_64.svg'))).toBe(true);
        await vendor('aws').locator('[data-action="import"]').click();
        await expect(page.locator('#ilNotice')).toHaveText('AWS は最新です（版 07312026）。');
        expect(web.calls.filter((u) => u === AWS_ZIP('07312026'))).toHaveLength(1);
        // 見つからない: わけを出してページ（画面の言語）を開く
        await vendor('google-cloud').locator('[data-action="import"]').click();
        await vendor('google-cloud').locator('[data-action="accept"]').click();
        await expect(page.locator('#ilNotice')).toHaveText('Google Cloud のページにアイコンの zip が見つかりません（ページの形が変わったかもしれません）。 Google Cloud のページを開きました — そこで zip をダウンロードし、「zip から取り込む…」で取り込んでください。');
        expect(m.opened[m.opened.length - 1]).toBe('https://cloud.google.com/icons?hl=ja');
        expect(storeNames(h.file)).toEqual(['AWS']);
    });

    test('ICL-AC-2 D8: 初めて取り込む会社は、落とす前に画面で「利用規約に同意して取り込む」を確かめる（規約のページを開くボタンつき — 画面の言語の URL を host が開く・focus は同意のボタンに置かない）。やめる（ボタン・Esc）と何も落とさない・覚えない。同意は会社ごとに置き場に覚え、画面を開き直しても次からは聞かない。聞いていない会社の同意は受けない', async ({ page }) => {
        const h = homeWithIcons();
        process.env.HOME = h.home;
        const z = buildZip([{ name: 'Architecture-Service-Icons_07312026/Arch_Compute/64/Arch_AWS-Lambda_64.svg', data: svgIcon('#FF9900') }]);
        const web = fakeIconWeb({ [AWS_PAGE_URL]: { body: awsPage([AWS_ZIP('07312026')]) }, [AWS_ZIP('07312026')]: { body: z } });
        const m = await openManager(page, h.home, 'ja', { fetch: web.fetch });
        const vendor = (id: string) => page.locator(`.il-vendor[data-vendor="${id}"]`);
        const confirm = (id: string) => vendor(id).locator('.il-terms-confirm');
        const consent = () => (fs.existsSync(h.file) ? JSON.parse(fs.readFileSync(h.file, 'utf8')).termsAccepted : undefined);
        await expect(confirm('aws')).toBeHidden();
        // 押す → 落とさずに聞く（文・規約のリンク・同意して取り込む・やめる）
        await vendor('aws').locator('[data-action="import"]').click();
        await expect(confirm('aws')).toBeVisible();
        await expect(confirm('aws').locator('.il-terms-text')).toHaveText('AWS のアイコンを取り込む前に、AWS の利用規約を読んで同意してください。同意はこの PC に覚え、次からは聞きません。');
        await expect(confirm('aws').locator('button')).toHaveText(['利用規約を読む', '利用規約に同意して取り込む', 'やめる']);
        await expect(confirm('aws').locator('[data-action="read-terms"]')).toBeFocused();
        await expect(confirm('aws').locator('[data-action="read-terms"]')).toHaveAttribute('title', 'https://aws.amazon.com/jp/trademark-guidelines/');
        expect(web.calls, '同意する前は何も取りに行かない').toEqual([]);
        await confirm('aws').locator('[data-action="read-terms"]').click();
        await expect.poll(() => m.opened).toEqual(['https://aws.amazon.com/jp/trademark-guidelines/']);
        // やめる → 何も落とさない・覚えない
        await confirm('aws').locator('[data-action="decline"]').click();
        await expect(confirm('aws')).toBeHidden();
        await expect(page.locator('#ilNotice')).toHaveText('取り込みませんでした（AWS の利用規約に同意していません）。');
        await expect(vendor('aws').locator('[data-action="import"]')).toBeFocused();
        // Esc でもやめる
        await vendor('aws').locator('[data-action="import"]').click();
        await expect(confirm('aws')).toBeVisible();
        await page.keyboard.press('Escape');
        await expect(confirm('aws')).toBeHidden();
        expect(web.calls).toEqual([]);
        expect(consent()).toBeUndefined();
        // 聞いていない会社の同意（画面から来ても）は受けない
        await m.core.receive({ type: 'iconLibrariesVendor', vendor: 'azure', action: 'accept' });
        expect(consent()).toBeUndefined();
        expect(web.calls).toEqual([]);
        // 同意して取り込む → 会社ごとに覚える（日時・そのとき添えた規約のページ）
        await vendor('aws').locator('[data-action="import"]').click();
        await vendor('aws').locator('[data-action="accept"]').click();
        await expect(page.locator('#ilNotice')).toHaveText('AWS（版 07312026）を取り込みました — アイコンのファイル 1 個。', { timeout: 15_000 });
        expect(consent()).toEqual({ aws: { acceptedAt: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/), url: 'https://aws.amazon.com/jp/trademark-guidelines/' } });
        const today = new Date().toISOString().slice(0, 10);
        await expect(vendor('aws').locator('.il-vendor-status')).toHaveText(`版 07312026・${today} に取り込み · ${today} に利用規約に同意`);
        // ほかの会社は別に聞く
        await vendor('azure').locator('[data-action="import"]').click();
        await expect(confirm('azure')).toBeVisible();
        await expect(confirm('azure').locator('.il-terms-text')).toContainText('Azure の利用規約');
        await confirm('azure').locator('[data-action="decline"]').click();
        expect(Object.keys(consent())).toEqual(['aws']);
        // 画面を開き直しても（新しい host の中身）、同意した会社は聞かない（最新です）
        const page2 = await page.context().newPage();
        const m2 = await openManager(page2, h.home, 'ja', { fetch: web.fetch });
        await page2.locator('.il-vendor[data-vendor="aws"] [data-action="import"]').click();
        await expect(page2.locator('#ilNotice')).toHaveText('AWS は最新です（版 07312026）。');
        await expect(page2.locator('.il-vendor[data-vendor="aws"] .il-terms-confirm')).toBeHidden();
        expect(m2.received.filter((x) => x.type === 'iconLibrariesVendor').map((x) => x.action)).toEqual(['import']);
        expect(web.calls.filter((u) => u === AWS_ZIP('07312026'))).toHaveLength(1);
        await page2.close();
    });

    test('ICL-AC-2 D5: リンクは画面の言語に合わせる（7 言語 — 英語のページ・各言語のページ・利用規約）。画面の文はその言語', async ({ page }) => {
        const h = homeWithIcons();
        const want: Record<string, [string, string, string, string, string, string]> = {
            en: ['https://aws.amazon.com/architecture/icons/', 'https://aws.amazon.com/trademark-guidelines/', 'https://learn.microsoft.com/en-us/azure/architecture/icons/', 'https://learn.microsoft.com/en-us/azure/architecture/icons/#icon-terms', 'https://cloud.google.com/icons', 'https://policies.google.com/terms'],
            ja: ['https://aws.amazon.com/jp/architecture/icons/', 'https://aws.amazon.com/jp/trademark-guidelines/', 'https://learn.microsoft.com/ja-jp/azure/architecture/icons/', 'https://learn.microsoft.com/ja-jp/azure/architecture/icons/#icon-terms', 'https://cloud.google.com/icons?hl=ja', 'https://policies.google.com/terms?hl=ja'],
            'zh-cn': ['https://aws.amazon.com/cn/architecture/icons/', 'https://aws.amazon.com/cn/trademark-guidelines/', 'https://learn.microsoft.com/zh-cn/azure/architecture/icons/', 'https://learn.microsoft.com/zh-cn/azure/architecture/icons/#icon-terms', 'https://cloud.google.com/icons?hl=zh-cn', 'https://policies.google.com/terms?hl=zh-cn'],
            'zh-tw': ['https://aws.amazon.com/tw/architecture/icons/', 'https://aws.amazon.com/tw/trademark-guidelines/', 'https://learn.microsoft.com/zh-tw/azure/architecture/icons/', 'https://learn.microsoft.com/zh-tw/azure/architecture/icons/#icon-terms', 'https://cloud.google.com/icons?hl=zh-tw', 'https://policies.google.com/terms?hl=zh-tw'],
            ko: ['https://aws.amazon.com/ko/architecture/icons/', 'https://aws.amazon.com/ko/trademark-guidelines/', 'https://learn.microsoft.com/ko-kr/azure/architecture/icons/', 'https://learn.microsoft.com/ko-kr/azure/architecture/icons/#icon-terms', 'https://cloud.google.com/icons?hl=ko', 'https://policies.google.com/terms?hl=ko'],
            es: ['https://aws.amazon.com/es/architecture/icons/', 'https://aws.amazon.com/es/trademark-guidelines/', 'https://learn.microsoft.com/es-es/azure/architecture/icons/', 'https://learn.microsoft.com/es-es/azure/architecture/icons/#icon-terms', 'https://cloud.google.com/icons?hl=es', 'https://policies.google.com/terms?hl=es'],
            fr: ['https://aws.amazon.com/fr/architecture/icons/', 'https://aws.amazon.com/fr/trademark-guidelines/', 'https://learn.microsoft.com/fr-fr/azure/architecture/icons/', 'https://learn.microsoft.com/fr-fr/azure/architecture/icons/#icon-terms', 'https://cloud.google.com/icons?hl=fr', 'https://policies.google.com/terms?hl=fr'],
        };
        for (const [lang, urls] of Object.entries(want)) {
            const s = await new IconLibraryManager({
                storeOptions: () => ({ home: h.home, env: {}, legacyFiles: false }), pickFolder: async () => undefined, pickZip: async () => undefined,
                openExternal: async () => undefined, post: () => undefined, lang: () => lang,
            }).state();
            expect(s.vendors.flatMap((v) => [v.page, v.terms]), lang).toEqual(urls);
        }
        // 本物の画面で英語と日本語（見出し・ボタンの文・リンク）
        for (const [lang, title, button, addFolder] of [['en', 'Icon Libraries', 'Download and Import', 'Add Folder…'], ['ja', 'アイコン集', 'ダウンロードして取り込む', 'フォルダを足す…']]) {
            const p = await page.context().newPage();
            await openManager(p, h.home, lang);
            await expect(p.locator('#ilTitle')).toHaveText(title);
            await expect(p.locator('#ilAddFolder')).toHaveText(addFolder);
            await expect(p.locator('.il-vendor[data-vendor="aws"] [data-action="import"]')).toHaveText(button);
            await expect(p.locator('.il-vendor[data-vendor="azure"] [data-action="page"]')).toHaveAttribute('title', want[lang][2]);
            await expect(p.locator('html')).toHaveAttribute('lang', lang);
            await p.close();
        }
    });

    test('ICL-AC-2 置き場が壊れているときは、わけと場所を出し、変える部品を押せない（ページ・利用規約は開ける）', async ({ page }) => {
        const h = homeWithIcons();
        put(h.file, '{ "version": 1, "libraries": [ broken');
        await openManager(page, h.home, 'ja', { folders: [h.aws] });
        await expect(page.locator('#ilStore')).toHaveText('アイコン集の一覧を読めないので（JSON として読めません）、ここでは変えられません。' + ['~', '.fractal', 'icon-libraries.json'].join(path.sep) + ' を直すか消してください。');
        await expect(page.locator('#ilAddFolder')).toBeDisabled();
        await expect(page.locator('#ilImportZip')).toBeDisabled();
        await expect(page.locator('.il-vendor[data-vendor="aws"] [data-action="import"]')).toBeDisabled();
        await expect(page.locator('.il-vendor[data-vendor="aws"] [data-action="page"]')).toBeEnabled();
        expect(fs.readFileSync(h.file, 'utf8')).toBe('{ "version": 1, "libraries": [ broken');
    });
});

// ─── キャンバスのアイコンの一覧から開く（VS Code のキャンバスのエディタ・Notes）──────────────

test.describe('ICL-AC-2 キャンバスのアイコンの一覧から', () => {
    async function openCanvasIcons(page: Page, icons: unknown) {
        await page.goto('/standalone-canvas.html');
        await page.waitForFunction(() => (window as any).__testApi?.ready);
        await page.evaluate((ic) => {
            const api = (window as any).__testApi;
            api.setIconStubs(ic);
            api.initCanvas({ version: 2, id: 'c', title: '', items: [], edges: [] });
        }, icons as any);
        await page.locator('[data-canvas-action="shapes"]').click();
        await page.locator('.canvas-shapes .canvas-palette-tab[data-palette-tab="icons"]').click();
    }
    const hostMessages = (page: Page, type: string) => page.evaluate((t) => (window as any).__testApi.messages.filter((m: any) => m.type === t), type);

    test('ICL-AC-2 VS Code のキャンバスのエディタ（本物の canvas.js）: 集が無ければ案内と「アイコン集を足す…」、あれば一覧の上に「管理…」— どちらも host にアイコン集の画面を頼む（openCanvasIconManager）。画面で足した集は、置き場から読んだ一覧が届くと入る（canvasIconsChanged）', async ({ page }) => {
        await openCanvasIcons(page, { libraries: [], icons: [] });
        const palette = page.locator('.canvas-shapes');
        await expect(palette.locator('.canvas-icons-note')).toHaveText(['まだアイコン集がありません。SVG・PNG のアイコンのフォルダを足すか、AWS・Azure・Google Cloud のアイコンをダウンロードしてください。']);
        const add = palette.locator('[data-icons-action="manage"]');
        await expect(add).toHaveText('アイコン集を足す…');
        await add.click();
        expect(await hostMessages(page, 'openCanvasIconManager')).toEqual([{ type: 'openCanvasIconManager' }]);
        // 画面（host）で集を足した: 置き場から読んだ一覧（本物の正典で作る）が届く
        const h = homeWithIcons();
        initLocale('ja', 'ja');
        const m = new IconLibraryManager({
            storeOptions: () => ({ home: h.home, env: {}, legacyFiles: false }), pickFolder: async () => h.azure, pickZip: async () => undefined,
            openExternal: async () => undefined, post: () => undefined,
        });
        await m.receive({ type: 'iconLibrariesAddFolder' });
        const list = await listCanvasIconLibraries(loadCanvasIconLibraries({ home: h.home, env: {} }).libraries, { homeDir: h.home });
        await page.evaluate((ic) => {
            const api = (window as any).__testApi;
            api.setIconStubs(ic);
            api.sendHostMessage({ type: 'canvasIconsChanged' });
        }, list as any);
        await expect(palette.locator('.canvas-icon-tile')).toHaveCount(2);
        const manage = palette.locator('[data-icons-action="manage"]');
        await expect(manage).toHaveText('管理…');
        await manage.click();
        expect(await hostMessages(page, 'openCanvasIconManager')).toHaveLength(2);
        await expect(palette.locator('.canvas-icons-note')).toHaveCount(0);
    });

    test('ICL-AC-2 Notes（本物の handleNotesMessage・置き場は一時の HOME）: キャンバスの「アイコン集を足す…」→ host の platform がアイコン集の画面を開く。画面で足した・名前を変えた集が、Notes のキャンバスの一覧に置き場の名前で出て、AI の一覧と同じ', async ({ page }) => {
        const h = homeWithIcons();
        process.env.HOME = h.home;
        const env = await bootNotes(page);
        let managerOpened = 0;
        env.platform.getCanvasIconLibraries = () => env.hostIconLibraries();
        env.platform.openCanvasIconManager = () => { managerOpened++; };
        await createCanvasViaTree(page, env, 'Diagram');
        const cv = page.locator('.canvas-container');
        await cv.locator('[data-canvas-action="shapes"]').click();
        await cv.locator('.canvas-palette-tab[data-palette-tab="icons"]').click();
        await env.pump();
        // （Notes の試験の画面は英語の既定の文 — standalone-notes.html は文の表を渡さない）
        await expect(cv.locator('[data-icons-action="manage"]')).toHaveText('Add Icon Library…');
        await cv.locator('[data-icons-action="manage"]').click();
        const handled = await env.pump();
        expect(handled.filter((x: any) => x.type === 'notesOpenCanvasIconManager')).toEqual([{ type: 'notesOpenCanvasIconManager' }]);
        expect(managerOpened).toBe(1);
        // アイコン集の画面（同じ置き場）で 2 つ足して名前を変える
        initLocale('ja', 'ja');
        const folders = [h.aws, h.azure];
        const m = new IconLibraryManager({
            storeOptions: () => ({ home: h.home, env: {}, legacyFiles: false }), pickFolder: async () => folders.shift(), pickZip: async () => undefined,
            openExternal: async () => undefined, post: () => undefined,
        });
        await m.receive({ type: 'iconLibrariesAddFolder' });
        await m.receive({ type: 'iconLibrariesAddFolder' });
        const s = await m.state();
        await m.receive({ type: 'iconLibrariesRename', id: s.libraries[1].id, name: 'Microsoft Azure' });
        // 置き場が変わった知らせ（host の onIconLibrariesChanged → canvasIconsChanged）→ キャンバスが頼み直し、本物の host が置き場から返す
        await page.evaluate(() => (window as any).__testApi.emitHostMessage({ type: 'canvasIconsChanged' }));
        await env.pump();
        await expect(cv.locator('.canvas-icon-tile')).toHaveCount(3);
        const options = await cv.locator('.canvas-icons-library option').evaluateAll((os) => os.map((o) => o.textContent));
        expect(options).toEqual(['All icon libraries', 'AWS (1)', 'Microsoft Azure (2)']);
        const mcp = await loadIconMcpTools();
        const ai = await mcp.toolIconLibraries({ op: 'libraries' });
        expect(ai.libraries.map((x: any) => `${x.name} (${x.count})`)).toEqual(options.slice(1));
        await expect(cv.locator('[data-icons-action="manage"]')).toHaveText('Manage…');
    });
});

// ─── デスクトップ版の設定の画面から ──────────────

test('ICL-AC-2 デスクトップ版の設定の画面: 「キャンバスのアイコン集」の行は前の設定の欄ではなく「アイコン集を管理…」のボタン（説明つき・settings.json が壊れていても押せる）。押すとその行のコマンドを頼む（main が決まったコマンドだけ動かす）', async () => {
    const readJson = (f: string) => JSON.parse(fs.readFileSync(path.join(ROOT, f), 'utf8'));
    const sections = buildSettingsSchema(readJson('package.json'), readJson('package.nls.ja.json'), readJson('package.nls.json'));
    const files = sections.find((s) => s.fields.some((f) => f.key === 'canvas.iconLibraries'))!;
    const field = files.fields.find((f) => f.key === 'canvas.iconLibraries')!;
    expect(field).toMatchObject({ kind: 'action', command: 'fractal.manageIconLibraries', button: 'アイコン集を管理…', title: 'キャンバスのアイコン集' });
    const src = fs.readFileSync(path.join(ROOT, 'electron/src/renderer/settings-page.ts'), 'utf8');
    const js = ts.transpileModule(src, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None } }).outputText;
    const dom = new JSDOM('<!DOCTYPE html><html><body><div id="root"></div></body></html>', { runScripts: 'outside-only' });
    const calls: unknown[][] = [];
    const values: Record<string, unknown> = {};
    for (const s of sections) { for (const f of s.fields) { values[f.key] = f.defaultValue; } }
    let push: (s: unknown) => void = () => undefined;
    (dom.window as any).fractalSettings = {
        getState: async () => ({ dark: false, texts: settingsTexts('ja'), sections, values, modified: [] }),
        set: async (...a: unknown[]) => { calls.push(['set', ...a]); return { ok: true }; },
        reset: async (...a: unknown[]) => { calls.push(['reset', ...a]); return { ok: true }; },
        pick: async (...a: unknown[]) => { calls.push(['pick', ...a]); return null; },
        openFile: () => calls.push(['openFile']),
        run: async (...a: unknown[]) => { calls.push(['run', ...a]); return { ok: true }; },
        onState: (l: (s: unknown) => void) => { push = l; },
        onFocus: () => undefined,
    };
    dom.window.eval(js);
    await new Promise((r) => setTimeout(r, 20));
    const doc = dom.window.document;
    const rowEl = doc.querySelector('.row[data-key="canvas.iconLibraries"]') as HTMLElement;
    expect(rowEl.querySelector('.title')!.textContent).toBe('キャンバスのアイコン集');
    expect(rowEl.querySelector('.description')!.textContent).toContain('AWS・Azure・Google Cloud');
    expect(rowEl.querySelectorAll('input, select').length).toBe(0);   // 前の欄（パスの一覧）は出さない
    const b = Array.from(rowEl.querySelectorAll('button')).find((x) => x.textContent === 'アイコン集を管理…') as HTMLButtonElement;
    b.click();
    await new Promise((r) => setTimeout(r, 10));
    expect(calls).toEqual([['run', 'canvas.iconLibraries']]);
    // settings.json が壊れていても押せる（settings.json を書かない）
    push({ dark: false, texts: settingsTexts('ja'), sections, values, modified: [], error: 'line 1: broken' });
    expect(b.disabled).toBe(false);
    expect((rowEl.querySelector('.reset') as HTMLElement).style.visibility).toBe('hidden');
});

// ─── Notes の試験の道具（test/specs/canvas-notes.spec.ts と同じ形 — 本物の host・mock は vscode だけ）──────────────

function loadNotesHost(): any {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const Module = require('module'); const o = Module._load;
    Module._load = function (r: string) {
        if (r === 'vscode') {
            return {
                workspace: { getConfiguration: () => ({ get: () => undefined }), fs: { delete: async () => { throw new Error('no trash in test'); } } },
                Uri: { file: (p: string) => ({ fsPath: p }), joinPath: () => ({}) }, commands: { executeCommand: () => undefined },
                window: { showErrorMessage: () => undefined, showInformationMessage: () => undefined, showWarningMessage: async () => undefined }, env: {}, ViewColumn: {},
                EventEmitter: class { event = () => ({ dispose: () => undefined }); fire() { /* noop */ } }, RelativePattern: class { },
            };
        }
        // eslint-disable-next-line prefer-rest-params
        return o.apply(this, arguments as any);
    };
    try {
        return {
            NotesFileManager: require('../../src/shared/notes-file-manager').NotesFileManager,
            mh: require('../../src/shared/notes-message-handler'),
            // notesEditorProvider の platform.getCanvasIconLibraries と同じ関数（置き場 — 今の HOME）
            hostIconLibraries: require('../../src/iconLibraryPanel').hostIconLibraries,
        };
    } finally { Module._load = o; }
}

async function bootNotes(page: Page) {
    const H = loadNotesHost();
    const note = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'iclp-note-')));
    dirs.push(note);
    const fm = new H.NotesFileManager(note);
    fm.loadStructure();
    const outPath: string = fm.createFile('計画', null, null);
    fm.openFile(outPath);
    const folderName = path.basename(note);
    const fromHost: any[] = [];
    const sender = { postMessage: (m: unknown) => { fromHost.push(JSON.parse(JSON.stringify(m))); } };
    const platform: any = {
        navigateInAppLink: () => undefined, openExternalLink: () => undefined, savePanelCollapsed: () => undefined, saveLastOpenedFile: () => undefined,
        mdMainClosed: () => undefined, getAllNoteFolders: () => [note], showInformationMessage: () => undefined,
    };
    await page.goto('/standalone-notes.html');
    await page.waitForFunction(() => (window as any).__testApi?.ready);
    await page.evaluate(({ fileList, cur, structure, folderName: fn }) => {
        const api = (window as any).__testApi;
        api.initNotesPanel(fileList, cur, structure, null, fn);
        api.initTabManager({ syncFromHost: true });
        api.tabManager.initFirstTab(cur, 'out', '計画');
    }, { fileList: fm.listFiles(), cur: outPath, structure: fm.getStructureForWebview(), folderName });
    await page.evaluate(({ outPath: op, data, id }) => {
        (window as any).__testApi.emitHostMessage({ type: 'updateData', kind: 'out', fileChangeId: id, outFileKey: op, data });
    }, { outPath, data: JSON.parse(fs.readFileSync(outPath, 'utf8')), id: fm.getFileChangeId() });
    await page.evaluate(() => { (window as any).__testApi.notesMessages.length = 0; });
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
            if (msgs.length === 0) { break; }
            for (const mm of msgs) {
                const msg = mm.type === 'openFile' ? { type: 'notesOpenFile', filePath: mm.filePath } : mm;
                handled.push(msg);
                await H.mh.handleNotesMessage(msg, fm, sender, platform);
            }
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
        return handled;
    }
    return { note, fm, pump, platform, folderName, hostIconLibraries: H.hostIconLibraries as () => unknown[] };
}

async function createCanvasViaTree(page: Page, env: any, title: string): Promise<any> {
    await page.locator('#filePanelAddCanvas').click();
    const input = page.locator('#notesFileList .file-panel-item.is-canvas input.file-panel-rename-input');
    await input.fill(title);
    await input.press('Enter');
    await env.pump();
    await expect(page.locator('.canvas-container .canvas-root')).toBeVisible();
    return env.fm.listFiles().find((f: any) => f.kind === 'canvas' && f.title === title);
}
