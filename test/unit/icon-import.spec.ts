/**
 * icon-import.spec.ts — 各社のアイコンを落として取り込む・zip から取り込む（src/shared/icon-import.ts・icon-vendors.ts — spec 20261216-0347-icon-library-manager
 * D3 / D5 / ICL-AC-3）
 *
 * - ICL-AC-3: 3 社のリンクの探し方（AWS = Icon-package_<版>（PowerPoint 用は除く・新しい版）・Azure = いちばん大きい V<番号>・Google Cloud = <…>-icons.zip
 *   （legacy は除く）— JSON の \/・HTML の &amp; も読む）・取り込む（~/.fractal/icons/<vendor>-<版>/ に SVG / PNG・置き場に AWS / Azure / Google Cloud と版）・
 *   同じ版 / 古い版は「最新です」（zip を落とさない）・新しい版は取り込み直し（同じ集・前の版のフォルダはゴミ箱へ）・見つからないときはわけとページ（画面の言語）・
 *   決まったホストの外へのリダイレクト・https でない行き先・100MB を超える zip（Content-Length でも読んだ量でも）・壊れた zip・時間切れを断る（一時の
 *   フォルダを残さない・置き場を変えない）・置き場が壊れていたら取りに行かない・同じ取り込みは同時に 1 本・zip のファイルから取り込む（各社の名前の zip は
 *   その会社の版として・ほかは zip の名前の集）
 * 偽のページと zip（test/utils/fake-icon-web.ts）だけで回す — 本物の通信を試験に入れない。HOME は一時のフォルダ（home を渡す）。
 */
import { test, expect } from '@playwright/test';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { importVendorIcons, importIconZipFile, ICON_PAGE_MAX_BYTES } from '../../src/shared/icon-import';
import { findIconVendorZips, iconVendorPageUrl, iconVendorTermsUrl, compareIconVendorVersions, iconVendorOfZipName, isIconVendorLink } from '../../src/shared/icon-vendors';
import { loadIconLibraries, importedIconsRoot, iconLibraryStoreFile, addIconLibrary } from '../../src/shared/icon-library-store';
import { listCanvasIconLibraries, _clearIconLibraryCache } from '../../src/shared/canvas-icon-libraries';
import { ICON_ZIP_MAX_BYTES } from '../../src/shared/icon-zip';
import { buildZip, svgIcon, TINY_PNG } from '../utils/icon-zip-builder';
import {
    fakeIconWeb, AWS_PAGE_URL, AZURE_PAGE_URL, GOOGLE_PAGE_URL, AWS_ZIP, AWS_PPTX, AZURE_ZIP, GOOGLE_ZIP, awsPage, azurePage, googlePage,
} from '../utils/fake-icon-web';

const dirs: string[] = [];
function tmp(prefix: string): string {
    const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
    dirs.push(d);
    return d;
}
test.afterAll(() => { for (const d of dirs) { try { fs.rmSync(d, { recursive: true, force: true }); } catch { /* noop */ } } });
test.beforeEach(() => { _clearIconLibraryCache(); });

/** AWS の配布物の形の zip（版の印つきのフォルダ — 2026 年の形: 上のフォルダ無し・__MACOSX の写しつき） */
function awsZip(ver: string, color = '#ED7100'): Buffer {
    return buildZip([
        { name: `Architecture-Service-Icons_${ver}/Arch_Compute/64/Arch_Amazon-EC2_64.svg`, data: svgIcon(color) },
        { name: `Architecture-Service-Icons_${ver}/Arch_Compute/48/Arch_Amazon-EC2_48.svg`, data: svgIcon(color, 48) },
        { name: `Architecture-Service-Icons_${ver}/Arch_Storage/64/Arch_Amazon-Simple-Storage-Service_64.svg`, data: svgIcon('#7AA116') },
        { name: `Resource-Icons_${ver}/Res_General-Icons/Res_48_Light/Res_Users_48_Light.png`, data: TINY_PNG },
        { name: `__MACOSX/Architecture-Service-Icons_${ver}/._Arch_Compute`, data: 'x' },
        { name: `Architecture-Service-Icons_${ver}/.DS_Store`, data: 'x' },
    ]);
}
const azureZip = (n: number) => buildZip([
    { name: 'Azure_Public_Service_Icons/Icons/compute/10021-icon-service-Virtual-Machine.svg', data: svgIcon(`#00${n}0D4`) },
    { name: 'Azure_Public_Service_Icons/Azure_Icons_FAQ.pdf', data: '%PDF' },
]);
const googleZips = (tag: string) => ({
    core: buildZip([{ name: 'Unique Icons/GKE/SVG/GKE-512-color.svg', data: svgIcon('#4285F4' + tag) }, { name: 'Unique Icons/GKE/PNG/GKE-512-color.png', data: TINY_PNG }]),
    category: buildZip([{ name: 'Category Icons/Compute/SVG/Compute-512-color.svg', data: svgIcon('#34A853') }]),
});
const zipHeaders = (b: Buffer) => ({ 'content-type': 'application/zip', 'content-length': String(b.length) });

/** 偽の HOME・偽のゴミ箱（前の版のフォルダ — 消さずに記録して退避） */
function env() {
    const home = tmp('icx-home-');
    const trashDir = tmp('icx-trash-');
    const trashed: string[] = [];
    const trash = async (p: string) => { trashed.push(p); fs.renameSync(p, path.join(trashDir, `${trashed.length}-${path.basename(p)}`)); };
    return { home, trashed, trash, root: importedIconsRoot(home), file: iconLibraryStoreFile(home) };
}
const leftovers = (root: string) => (fs.existsSync(root) ? fs.readdirSync(root).filter((n) => n.startsWith('.import-')) : []);

test.describe('ICL-AC-3 ダウンロードして取り込む（偽のページと zip）', () => {
    test('ICL-AC-3 リンクの探し方（3 社 — 2026-12-16 の形）: AWS は Icon-package_<版>（PowerPoint 用は除く・新しい版）・Azure はいちばん大きい V<番号>・Google Cloud は <…>-icons.zip（legacy は除く・名前の順）。JSON の \\/ と HTML の &amp; も読む。無ければ null', async () => {
        const aws = findIconVendorZips('aws', awsPage([AWS_PPTX('07312026'), AWS_ZIP('01302026', 'aaaa1111bbbb2222'), AWS_ZIP('07312026')]));
        expect(aws).toEqual({ version: '07312026', urls: [AWS_ZIP('07312026')] });
        expect(findIconVendorZips('aws', awsPage([AWS_PPTX('07312026')]))).toBeNull();
        expect(findIconVendorZips('aws', JSON.stringify({ href: AWS_ZIP('12312026') }).replace(/\//g, '\\/'))).toEqual({ version: '12312026', urls: [AWS_ZIP('12312026')] });
        expect(findIconVendorZips('azure', azurePage([AZURE_ZIP(24), AZURE_ZIP(25), AZURE_ZIP(9)]))).toEqual({ version: 'V25', urls: [AZURE_ZIP(25)] });
        expect(findIconVendorZips('google-cloud', googlePage([GOOGLE_ZIP('core-products-icons'), GOOGLE_ZIP('category-icons'), GOOGLE_ZIP('google-cloud-legacy-icons')])))
            .toEqual({ version: '', urls: [GOOGLE_ZIP('category-icons'), GOOGLE_ZIP('core-products-icons')] });
        // ほかのホスト・http・形の違うリンクは拾わない
        expect(findIconVendorZips('aws', '<a href="https://evil.example.com/architecture-icon-release/Icon-package_07312026.ab12.zip">x</a><a href="http://d1.awsstatic.com/x/architecture-icon-release/Icon-package_07312026.ab12.zip">y</a>')).toBeNull();
        expect(findIconVendorZips('azure', '<a href="https://arch-center.azureedge.net/icons/Other_Icons_V30.zip">')).toBeNull();
        expect(findIconVendorZips('google-cloud', '<a href="https://services.google.com/fh/files/misc/google-cloud-legacy-icons.zip">')).toBeNull();
        // 版の比べ方（AWS = 日付 MMDDYYYY・Azure = 番号）・zip の名前から（「zip から取り込む…」）
        expect(compareIconVendorVersions('aws', '01302027', '12312026')).toBeGreaterThan(0);
        expect(compareIconVendorVersions('aws', '07312026', '07312026')).toBe(0);
        expect(compareIconVendorVersions('azure', 'V9', 'V25')).toBeLessThan(0);
        expect(iconVendorOfZipName('Icon-package_07312026.5846e92413caa21490223536cc97f1269e44fa92.zip')).toEqual({ vendor: 'aws', version: '07312026' });
        expect(iconVendorOfZipName('Azure_Public_Service_Icons_V25.zip')).toEqual({ vendor: 'azure', version: 'V25' });
        expect(iconVendorOfZipName('core-products-icons.zip')).toBeNull();
    });

    test('ICL-AC-3 D5: 各社のページ・利用規約のリンクは画面の言語に合わせる（7 言語）。host が開いてよいのはこの URL だけ', async () => {
        const L = ['en', 'ja', 'zh-cn', 'zh-tw', 'ko', 'es', 'fr'];
        expect(L.map((l) => iconVendorPageUrl('aws', l))).toEqual([
            'https://aws.amazon.com/architecture/icons/', 'https://aws.amazon.com/jp/architecture/icons/', 'https://aws.amazon.com/cn/architecture/icons/',
            'https://aws.amazon.com/tw/architecture/icons/', 'https://aws.amazon.com/ko/architecture/icons/', 'https://aws.amazon.com/es/architecture/icons/',
            'https://aws.amazon.com/fr/architecture/icons/',
        ]);
        expect(L.map((l) => iconVendorPageUrl('azure', l))).toEqual(['en-us', 'ja-jp', 'zh-cn', 'zh-tw', 'ko-kr', 'es-es', 'fr-fr'].map((c) => `https://learn.microsoft.com/${c}/azure/architecture/icons/`));
        expect(L.map((l) => iconVendorPageUrl('google-cloud', l))).toEqual(['', '?hl=ja', '?hl=zh-cn', '?hl=zh-tw', '?hl=ko', '?hl=es', '?hl=fr'].map((q) => `https://cloud.google.com/icons${q}`));
        expect(L.map((l) => iconVendorTermsUrl('aws', l))).toEqual(['', 'jp/', 'cn/', 'tw/', 'ko/', 'es/', 'fr/'].map((s) => `https://aws.amazon.com/${s}trademark-guidelines/`));
        expect(L.map((l) => iconVendorTermsUrl('azure', l))).toEqual(['en-us', 'ja-jp', 'zh-cn', 'zh-tw', 'ko-kr', 'es-es', 'fr-fr'].map((c) => `https://learn.microsoft.com/${c}/azure/architecture/icons/#icon-terms`));
        expect(L.map((l) => iconVendorTermsUrl('google-cloud', l))).toEqual(['', '?hl=ja', '?hl=zh-cn', '?hl=zh-tw', '?hl=ko', '?hl=es', '?hl=fr'].map((q) => `https://policies.google.com/terms${q}`));
        expect(iconVendorPageUrl('aws', 'ja-JP')).toBe('https://aws.amazon.com/jp/architecture/icons/');
        expect(iconVendorPageUrl('azure', 'de')).toBe('https://learn.microsoft.com/en-us/azure/architecture/icons/');
        for (const l of L) { expect(isIconVendorLink(iconVendorTermsUrl('google-cloud', l))).toBe(true); }
        expect(isIconVendorLink('file:///Applications/Calculator.app')).toBe(false);
        expect(isIconVendorLink('https://aws.amazon.com/jp/architecture/icons/?x=1')).toBe(false);
    });

    test('ICL-AC-3 AWS: ページから zip を探して落とし、~/.fractal/icons/aws-<版>/ に SVG・PNG だけ取り出して置き場に AWS（版・URL・日時）を足す。同じ版をもう一度押すと「最新です」（zip を落とさない）。新しい版が出たら同じ集を取り込み直し、前の版のフォルダはゴミ箱へ。古い版には戻さない', async () => {
        const e = env();
        const z1 = awsZip('07312026');
        let web = fakeIconWeb({
            [AWS_PAGE_URL]: { body: awsPage([AWS_PPTX('07312026'), AWS_ZIP('07312026')]), headers: { 'content-type': 'text/html' } },
            [AWS_ZIP('07312026')]: { body: z1, headers: zipHeaders(z1) },
        });
        const now = () => new Date('2026-12-16T03:47:00.000Z');
        const r1 = await importVendorIcons('aws', { home: e.home, env: {}, fetch: web.fetch, now, trash: e.trash, lang: 'ja' });
        expect(r1).toMatchObject({ ok: true, status: 'imported', vendor: 'aws', version: '07312026', files: 4, skipped: { 'not-icon': 2 } });
        expect(web.calls).toEqual([AWS_PAGE_URL, AWS_ZIP('07312026')]);   // PowerPoint 用は落とさない
        const folder = path.join(e.root, 'aws-07312026');
        expect(fs.existsSync(path.join(folder, 'Architecture-Service-Icons_07312026/Arch_Compute/64/Arch_Amazon-EC2_64.svg'))).toBe(true);
        expect(fs.existsSync(path.join(folder, '__MACOSX'))).toBe(false);
        const doc = JSON.parse(fs.readFileSync(e.file, 'utf8'));
        expect(doc.libraries).toEqual([{ id: expect.any(String), name: 'AWS', path: folder, source: { vendor: 'aws', version: '07312026', url: AWS_ZIP('07312026'), importedAt: '2026-12-16T03:47:00.000Z' } }]);
        const list = await listCanvasIconLibraries(loadIconLibraries({ home: e.home, env: {} }).libraries, { homeDir: e.home });
        expect(list.libraries.map((l) => [l.name, l.status, l.count])).toEqual([['AWS', 'ok', 3]]);   // EC2 の大きさ違いは 1 つ
        expect(leftovers(e.root)).toEqual([]);
        // 同じ版: 最新です（ページは見るが zip は落とさない・何も変えない）
        web.calls.length = 0;
        const r2 = await importVendorIcons('aws', { home: e.home, env: {}, fetch: web.fetch, trash: e.trash });
        expect(r2).toMatchObject({ ok: true, status: 'up-to-date', version: '07312026' });
        expect(web.calls).toEqual([AWS_PAGE_URL]);
        // 名前を直しておく（取り込み直しても名前・並び・id はそのまま）
        const mine = path.join(e.home, 'my-icons'); fs.mkdirSync(mine);
        addIconLibrary(mine, { home: e.home, env: {} });
        const before = loadIconLibraries({ home: e.home, env: {} }).libraries;
        // 新しい版
        const z2 = awsZip('12312026', '#FF0000');
        web = fakeIconWeb({
            [AWS_PAGE_URL]: { body: awsPage([AWS_ZIP('12312026', 'cccc3333dddd4444')]) },
            [AWS_ZIP('12312026', 'cccc3333dddd4444')]: { body: z2, headers: zipHeaders(z2) },
        });
        const r3 = await importVendorIcons('aws', { home: e.home, env: {}, fetch: web.fetch, trash: e.trash });
        expect(r3).toMatchObject({ ok: true, status: 'updated', version: '12312026', previousVersion: '07312026' });
        const after = loadIconLibraries({ home: e.home, env: {} }).libraries;
        expect(after.map((x) => [x.id, x.name])).toEqual(before.map((x) => [x.id, x.name]));
        expect(after[0].path).toBe(path.join(e.root, 'aws-12312026'));
        expect(after[0].source).toMatchObject({ vendor: 'aws', version: '12312026', url: AWS_ZIP('12312026', 'cccc3333dddd4444') });
        expect(e.trashed).toEqual([folder]);
        expect(fs.existsSync(folder)).toBe(false);
        // 古い版のページ: 戻さない（最新です）
        const r4 = await importVendorIcons('aws', { home: e.home, env: {}, fetch: fakeIconWeb({ [AWS_PAGE_URL]: { body: awsPage([AWS_ZIP('07312026')]) } }).fetch });
        expect(r4).toMatchObject({ ok: true, status: 'up-to-date', version: '12312026' });
    });

    test('ICL-AC-3 Azure（いちばん大きい V<番号>）・Google Cloud（core-products と category の 2 つの zip を 1 つの集に — 版は中身の sha256 の頭・legacy は落とさない。同じ中身なら最新です・中身が変われば取り込み直し）', async () => {
        const e = env();
        const az = azureZip(25);
        const webA = fakeIconWeb({
            [AZURE_PAGE_URL]: { body: azurePage([AZURE_ZIP(24), AZURE_ZIP(25)]) },
            [AZURE_ZIP(25)]: { body: az, headers: zipHeaders(az) },
        });
        expect(await importVendorIcons('azure', { home: e.home, env: {}, fetch: webA.fetch })).toMatchObject({ ok: true, status: 'imported', version: 'V25', files: 1 });
        expect(webA.calls).toEqual([AZURE_PAGE_URL, AZURE_ZIP(25)]);
        const g = googleZips('');
        const page = googlePage([GOOGLE_ZIP('core-products-icons'), GOOGLE_ZIP('category-icons'), GOOGLE_ZIP('google-cloud-legacy-icons')]);
        const routes = (gz: ReturnType<typeof googleZips>) => ({
            [GOOGLE_PAGE_URL]: { body: page },
            [GOOGLE_ZIP('core-products-icons')]: { body: gz.core },
            [GOOGLE_ZIP('category-icons')]: { body: gz.category },
        });
        let webG = fakeIconWeb(routes(g));
        const r = await importVendorIcons('google-cloud', { home: e.home, env: {}, fetch: webG.fetch });
        expect(r).toMatchObject({ ok: true, status: 'imported', vendor: 'google-cloud', version: expect.stringMatching(/^[0-9a-f]{12}$/), files: 3 });
        expect(webG.calls).toEqual([GOOGLE_PAGE_URL, GOOGLE_ZIP('category-icons'), GOOGLE_ZIP('core-products-icons')]);
        const libs = loadIconLibraries({ home: e.home, env: {} }).libraries;
        expect(libs.map((x) => x.name)).toEqual(['Azure', 'Google Cloud']);
        expect(libs[1].source).toMatchObject({ vendor: 'google-cloud', urls: [GOOGLE_ZIP('category-icons'), GOOGLE_ZIP('core-products-icons')] });
        const list = await listCanvasIconLibraries(libs, { homeDir: e.home });
        expect(list.icons.filter((i) => i.lib === 1).map((i) => [i.category, i.name])).toEqual([['Category Icons / Compute', 'Compute'], ['Unique Icons / GKE', 'GKE']]);
        // 同じ中身: 最新です（フォルダはそのまま）
        const gFolder = libs[1].path;
        webG = fakeIconWeb(routes(g));
        expect(await importVendorIcons('google-cloud', { home: e.home, env: {}, fetch: webG.fetch })).toMatchObject({ ok: true, status: 'up-to-date', version: (r as any).version });
        expect(loadIconLibraries({ home: e.home, env: {} }).libraries[1].path).toBe(gFolder);
        // 中身が変わった: 取り込み直す
        webG = fakeIconWeb(routes(googleZips('X')));
        const r2 = await importVendorIcons('google-cloud', { home: e.home, env: {}, fetch: webG.fetch });
        expect(r2).toMatchObject({ ok: true, status: 'updated' });
        expect((r2 as any).version).not.toBe((r as any).version);
    });

    test('ICL-AC-3 見つからない・落とせないときはわけとページ（画面の言語）を返し、何も書かない: リンクが無い・ページが 404・zip が 500・ページが大きすぎる・時間切れ', async () => {
        const e = env();
        const cases: Array<[string, Parameters<typeof fakeIconWeb>[0], string, { pageMs?: number; zipMs?: number; idleMs?: number }?]> = [
            ['リンクが無い', { [AWS_PAGE_URL]: { body: awsPage([AWS_PPTX('07312026')]) } }, 'not-found'],
            ['ページが 404', {}, 'http-error'],
            ['zip が 500', { [AWS_PAGE_URL]: { body: awsPage([AWS_ZIP('07312026')]) }, [AWS_ZIP('07312026')]: { status: 500, body: 'oops' } }, 'http-error'],
            ['ページが大きすぎる', { [AWS_PAGE_URL]: { chunks: Array.from({ length: 6 }, () => Buffer.alloc(1024 * 1024, 0x61)) } }, 'too-large'],
            ['時間切れ', { [AWS_PAGE_URL]: { stallMs: 5000, body: 'late' } }, 'timeout', { pageMs: 200, idleMs: 200 }],
        ];
        for (const [what, routes, reason, timeouts] of cases) {
            const web = fakeIconWeb(routes);
            const r = await importVendorIcons('aws', { home: e.home, env: {}, fetch: web.fetch, lang: 'ja', timeouts });
            expect(r, what).toMatchObject({ ok: false, reason, vendor: 'aws', page: 'https://aws.amazon.com/jp/architecture/icons/' });
            expect(fs.existsSync(e.file), what).toBe(false);
            expect(leftovers(e.root), what).toEqual([]);
        }
        expect(ICON_PAGE_MAX_BYTES).toBe(5 * 1024 * 1024);
    });

    test('ICL-AC-3 決まったホストだけ（リダイレクトの先も）: その会社のホストの中のリダイレクトは追う。外のホスト・http・名前とパスワードつき・違うポート・6 回を超えるリダイレクトは断る（外のホストへは頼まない）', async () => {
        const e = env();
        const z = awsZip('07312026');
        const moved = 'https://d1.awsstatic.com/moved/Icon-package_07312026.zip';
        const web = fakeIconWeb({
            [AWS_PAGE_URL]: { status: 301, headers: { location: '/en/architecture/icons/' } },
            'https://aws.amazon.com/en/architecture/icons/': { body: awsPage([AWS_ZIP('07312026')]) },
            [AWS_ZIP('07312026')]: { status: 302, headers: { location: moved } },
            [moved]: { body: z, headers: zipHeaders(z) },
        });
        expect(await importVendorIcons('aws', { home: e.home, env: {}, fetch: web.fetch })).toMatchObject({ ok: true, status: 'imported' });
        expect(web.calls).toEqual([AWS_PAGE_URL, 'https://aws.amazon.com/en/architecture/icons/', AWS_ZIP('07312026'), moved]);
        const bad: Array<[string, string, string]> = [
            ['外のホスト', 'https://evil.example.com/icons.zip', 'redirect-outside'],
            ['ほかの会社のホスト', 'https://services.google.com/fh/files/misc/core-products-icons.zip', 'redirect-outside'],
            ['http', 'http://d1.awsstatic.com/x.zip', 'not-https'],
            ['名前とパスワード', 'https://user:pw@d1.awsstatic.com/x.zip', 'redirect-outside'],
            ['違うポート', 'https://d1.awsstatic.com:8443/x.zip', 'redirect-outside'],
            ['file:', 'file:///etc/passwd', 'not-https'],
        ];
        for (const [what, location, reason] of bad) {
            const e2 = env();
            const w = fakeIconWeb({
                [AWS_PAGE_URL]: { body: awsPage([AWS_ZIP('01012027')]) },
                [AWS_ZIP('01012027')]: { status: 307, headers: { location } },
                [location]: { body: z, headers: zipHeaders(z) },
            });
            const r = await importVendorIcons('aws', { home: e2.home, env: {}, fetch: w.fetch });
            expect(r, what).toMatchObject({ ok: false, reason });
            expect(w.calls, what).toEqual([AWS_PAGE_URL, AWS_ZIP('01012027')]);   // 外へは頼まない
            expect(fs.existsSync(e2.file), what).toBe(false);
        }
        // リダイレクトが続きすぎる
        const loop: Record<string, any> = { [AWS_PAGE_URL]: { status: 302, headers: { location: 'https://aws.amazon.com/r0' } } };
        for (let i = 0; i < 8; i++) { loop[`https://aws.amazon.com/r${i}`] = { status: 302, headers: { location: `https://aws.amazon.com/r${i + 1}` } }; }
        const e3 = env();
        expect(await importVendorIcons('aws', { home: e3.home, env: {}, fetch: fakeIconWeb(loop).fetch })).toMatchObject({ ok: false, reason: 'http-error', detail: 'too many redirects' });
    });

    test('ICL-AC-3 100MB を超える zip は落とさない（Content-Length で — 読まずに・Content-Length が無ければ読んだ量で止める）。壊れた zip・アイコンの無い zip は断る。どれも一時のフォルダを残さず、置き場を変えない', async () => {
        const e = env();
        const page = { [AWS_PAGE_URL]: { body: awsPage([AWS_ZIP('07312026')]) } };
        const big = fakeIconWeb({ ...page, [AWS_ZIP('07312026')]: { body: 'x', headers: { 'content-length': String(ICON_ZIP_MAX_BYTES + 1) } } });
        expect(await importVendorIcons('aws', { home: e.home, env: {}, fetch: big.fetch })).toMatchObject({ ok: false, reason: 'too-large' });
        const chunk = Buffer.alloc(4 * 1024 * 1024, 0x50);
        const streamed = fakeIconWeb({ ...page, [AWS_ZIP('07312026')]: { chunks: Array.from({ length: 26 }, () => chunk) } });
        expect(await importVendorIcons('aws', { home: e.home, env: {}, fetch: streamed.fetch })).toMatchObject({ ok: false, reason: 'too-large' });
        const broken = awsZip('07312026');
        broken.writeUInt32LE(0xdeadbeef, broken.length - 22 - 1);   // 目次の最後の行の名前の後ろを壊す（CRC は目次の中 — 目次を壊す）
        const cases: Array<[string, Buffer, string[]]> = [
            ['zip でない', Buffer.from('<html>sorry</html>'), ['not-zip']],
            ['CRC が違う', buildZip([{ name: 'a/b.svg', data: svgIcon('#000'), crc: 1 }]), ['corrupt']],
            ['アイコンが無い', buildZip([{ name: 'readme.txt', data: 'hi' }]), ['no-icons']],
            ['目次が壊れた', broken, ['corrupt', 'not-zip']],
        ];
        for (const [what, body, reasons] of cases) {
            const w = fakeIconWeb({ ...page, [AWS_ZIP('07312026')]: { body, headers: zipHeaders(body) } });
            const r = await importVendorIcons('aws', { home: e.home, env: {}, fetch: w.fetch });
            expect(r.ok, what).toBe(false);
            expect(reasons, what).toContain((r as any).reason);
            expect(leftovers(e.root), what).toEqual([]);
            expect(fs.existsSync(e.file), what).toBe(false);
            expect(fs.existsSync(path.join(e.root, 'aws-07312026')), what).toBe(false);
        }
    });

    test('ICL-AC-3 置き場が壊れていたら取りに行かない（ページも頼まない）。同じ取り込みは同時に 1 本（2 本目は busy）', async () => {
        const e = env();
        fs.mkdirSync(path.dirname(e.file), { recursive: true });
        fs.writeFileSync(e.file, '{ broken');
        const w = fakeIconWeb({});
        expect(await importVendorIcons('aws', { home: e.home, env: {}, fetch: w.fetch })).toMatchObject({ ok: false, reason: 'store-invalid' });
        expect(w.calls).toEqual([]);
        expect(fs.readFileSync(e.file, 'utf8')).toBe('{ broken');
        const e2 = env();
        const z = awsZip('07312026');
        const slow = fakeIconWeb({ [AWS_PAGE_URL]: { stallMs: 300, body: awsPage([AWS_ZIP('07312026')]) }, [AWS_ZIP('07312026')]: { body: z } });
        const [a, b] = await Promise.all([
            importVendorIcons('aws', { home: e2.home, env: {}, fetch: slow.fetch }),
            importVendorIcons('aws', { home: e2.home, env: {}, fetch: slow.fetch }),
        ]);
        expect([a.ok ? a.status : (a as any).reason, b.ok ? b.status : (b as any).reason].sort()).toEqual(['busy', 'imported']);
    });

    test('ICL-AC-3 zip のファイルから取り込む: 各社の名前の zip（Icon-package_<版>…・Azure_Public_Service_Icons_V<番号>）はその会社の集として版を比べる。ほかの zip は zip の名前の集（同じ名前の zip で中身も同じなら最新です・違えば同じ集を新しくする）。無い・フォルダは断る', async () => {
        const e = env();
        const files = tmp('icx-files-');
        const awsFile = path.join(files, 'Icon-package_07312026.5846e92413caa21490223536cc97f1269e44fa92.zip');
        fs.writeFileSync(awsFile, awsZip('07312026'));
        expect(await importIconZipFile(awsFile, { home: e.home, env: {}, trash: e.trash })).toMatchObject({ ok: true, status: 'imported', vendor: 'aws', version: '07312026' });
        expect(await importIconZipFile(awsFile, { home: e.home, env: {}, trash: e.trash })).toMatchObject({ ok: true, status: 'up-to-date' });
        const lib = loadIconLibraries({ home: e.home, env: {} }).libraries[0];
        expect(lib).toMatchObject({ name: 'AWS', path: path.join(e.root, 'aws-07312026'), source: { vendor: 'aws', version: '07312026', url: '', file: path.basename(awsFile) } });
        // ほかの zip
        const mineFile = path.join(files, 'my-network-icons.zip');
        fs.writeFileSync(mineFile, buildZip([{ name: 'net/router.svg', data: svgIcon('#123') }]));
        const r1 = await importIconZipFile(mineFile, { home: e.home, env: {}, trash: e.trash });
        expect(r1).toMatchObject({ ok: true, status: 'imported', vendor: 'zip', library: { name: 'my network icons' } });
        expect(await importIconZipFile(mineFile, { home: e.home, env: {}, trash: e.trash })).toMatchObject({ ok: true, status: 'up-to-date' });
        fs.writeFileSync(mineFile, buildZip([{ name: 'net/router.svg', data: svgIcon('#456') }, { name: 'net/switch.svg', data: svgIcon('#789') }]));
        const r2 = await importIconZipFile(mineFile, { home: e.home, env: {}, trash: e.trash });
        expect(r2).toMatchObject({ ok: true, status: 'updated', files: 2 });
        const libs = loadIconLibraries({ home: e.home, env: {} }).libraries;
        expect(libs.map((x) => x.name)).toEqual(['AWS', 'my network icons']);
        expect(e.trashed).toHaveLength(1);
        expect(await importIconZipFile(path.join(files, 'nope.zip'), { home: e.home, env: {} })).toMatchObject({ ok: false, reason: 'zip-missing' });
        expect(await importIconZipFile(files, { home: e.home, env: {} })).toMatchObject({ ok: false, reason: 'zip-not-file' });
        expect(await importIconZipFile('relative.zip', { home: e.home, env: {} })).toMatchObject({ ok: false, reason: 'zip-missing' });
    });
});
