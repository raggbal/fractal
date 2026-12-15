/**
 * icon-library-mcp.spec.ts — AI（MCP）からアイコン集を見る・足す・名前・外す・並べ替え・取り込む（spec 20261216-0347-icon-library-manager D7 / ICL-AC-5）
 *
 * - ICL-AC-5: 本物の MCP の bundle（agent-capability/plugin/server/server.mjs — 子プロセス・HOME は一時のフォルダ）の fractal_icon_libraries:
 *   libraries（置き場・集の様子・各社のページと利用規約）・add-library（名前は今の決め方・同じフォルダは断る・秘密の置き場は断る）・rename-library・
 *   reorder-libraries・remove-library（フォルダは消さない）・import-library（zip — 手元の zip の正典の取り込み）。書いた置き場は画面・キャンバスの
 *   アイコンの一覧と同じ（正典 loadCanvasIconLibraries — fractal_diagram の icons もここを読む）。置き場がまだ無いときは VS Code の仲間・デスクトップ版の
 *   settings.json の前の設定から移す（前の icon-settings.ts の読み方は手がかりだけ）
 * - ICL-AC-5（各社から — 同じ決まり）: MCP の op の関数（server-src/src/tools-icon-libraries.ts）を偽のページと zip で（_setIconFetchForTest — 本物の通信を
 *   試験に入れない）: 取り込む・最新です・見つからない（わけとページ）・決まったホストの外へのリダイレクトは断る
 */
import { test, expect } from '@playwright/test';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { McpTestClient, MCP_SERVER } from '../utils/mcp-client';
import { loadCanvasIconLibraries, listCanvasIconLibraries, _clearIconLibraryCache } from '../../src/shared/canvas-icon-libraries';
import { legacyIconSettingsFiles } from '../../src/shared/icon-library-legacy-settings';
import { iconLibraryStoreFile, importedIconsRoot } from '../../src/shared/icon-library-store';
import { _setIconFetchForTest } from '../../src/shared/icon-import';
import { buildZip, svgIcon } from '../utils/icon-zip-builder';
import { fakeIconWeb, AWS_PAGE_URL, AWS_ZIP, awsPage } from '../utils/fake-icon-web';

const dirs: string[] = [];
function tmp(prefix: string): string {
    const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
    dirs.push(d);
    return d;
}
test.afterAll(() => { for (const d of dirs) { try { fs.rmSync(d, { recursive: true, force: true }); } catch { /* noop */ } } });
const REAL_HOME = process.env.HOME;
const REAL_TRASH = process.env.FRACTAL_TRASH_DIR;
test.afterEach(() => {
    _setIconFetchForTest(null);
    if (REAL_HOME === undefined) { delete process.env.HOME; } else { process.env.HOME = REAL_HOME; }
    if (REAL_TRASH === undefined) { delete process.env.FRACTAL_TRASH_DIR; } else { process.env.FRACTAL_TRASH_DIR = REAL_TRASH; }
});

function put(file: string, content: string | Buffer): string {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, content);
    return file;
}
const awsZip = (ver: string) => buildZip([{ name: `Architecture-Service-Icons_${ver}/Arch_Compute/64/Arch_Amazon-EC2_64.svg`, data: svgIcon('#ED7100') }]);

test.describe('ICL-AC-5 AI（MCP）のアイコン集', () => {
    test('ICL-AC-5 本物の MCP: libraries・add-library・rename-library・reorder-libraries・remove-library・import-library（zip）。置き場は画面・キャンバスのアイコンの一覧と同じ（正典 loadCanvasIconLibraries）。同じフォルダ・秘密の置き場・同じ名前は断る', async () => {
        expect(fs.existsSync(MCP_SERVER), 'plugin/server/server.mjs が無い（npm run compile か node agent-capability/server-src/build.mjs）').toBe(true);
        const home = tmp('iclm-home-');
        const trash = tmp('iclm-trash-');
        const aws = path.join(home, 'icons', 'Asset-Package_07312025');
        put(path.join(aws, 'Architecture-Service-Icons_07312025', 'Arch_Compute', '64', 'Arch_Amazon-EC2_64.svg'), svgIcon('#ED7100'));
        const azure = path.join(home, 'Downloads', 'Azure_Public_Service_Icons');
        put(path.join(azure, 'Icons', 'compute', '10021-icon-service-Virtual-Machine.svg'), svgIcon('#0078D4'));
        fs.mkdirSync(path.join(home, '.ssh', 'icons'), { recursive: true });
        const c = new McpTestClient({ HOME: home, FRACTAL_TRASH_DIR: trash, APPDATA: '', XDG_CONFIG_HOME: '', FRACTAL_USER_DATA: '' });
        await c.init();
        try {
            const tools = await c.request('tools/list', {});
            const tool = tools.result.tools.find((t: any) => t.name === 'fractal_icon_libraries');
            expect(tool, 'fractal_icon_libraries が無い').toBeTruthy();
            expect(tool.description).toContain('~/.fractal/icon-libraries.json');
            const ok = async (args: object) => {
                const r = await c.call('fractal_icon_libraries', args);
                expect(r.isError, `${JSON.stringify(args)} → ${r.text.slice(0, 800)}`).toBe(false);
                return r.json;
            };
            const fail = async (args: object) => {
                const r = await c.call('fractal_icon_libraries', args);
                expect(r.isError, `${JSON.stringify(args)} は断るはず → ${r.text.slice(0, 400)}`).toBe(true);
                return r.json?.error ?? { message: r.text };
            };
            // 見る: まだ無い（空）・各社のページと利用規約（lang の言語）
            const l0 = await ok({ op: 'libraries', lang: 'ja' });
            expect(l0.store).toMatchObject({ file: iconLibraryStoreFile(home), status: 'missing' });
            expect(l0.libraries).toEqual([]);
            expect(l0.vendors.map((v: any) => [v.vendor, v.name, v.page, v.terms])).toEqual([
                ['aws', 'AWS', 'https://aws.amazon.com/jp/architecture/icons/', 'https://aws.amazon.com/jp/trademark-guidelines/'],
                ['azure', 'Azure', 'https://learn.microsoft.com/ja-jp/azure/architecture/icons/', 'https://learn.microsoft.com/ja-jp/azure/architecture/icons/#icon-terms'],
                ['google-cloud', 'Google Cloud', 'https://cloud.google.com/icons?hl=ja', 'https://policies.google.com/terms?hl=ja'],
            ]);
            // 足す（名前は今の決め方 / 渡した名前）
            const a1 = await ok({ op: 'add-library', path: aws });
            expect(a1.library).toMatchObject({ name: 'AWS', path: aws, iconLibrary: 'Asset-Package_07312025' });
            const a2 = await ok({ op: 'add-library', path: '~/Downloads/Azure_Public_Service_Icons', name: 'Microsoft Azure' });
            expect(a2.libraries.map((x: any) => [x.name, x.status, x.count])).toEqual([['AWS', 'ok', 1], ['Microsoft Azure', 'ok', 1]]);
            // 断る: 同じフォルダ・秘密の置き場・同じ名前・無いフォルダ・相対パス・知らない op
            expect(await fail({ op: 'add-library', path: aws + '/' })).toMatchObject({ code: 'INVALID', reason: 'duplicate', existing: { name: 'AWS' } });
            expect(await fail({ op: 'add-library', path: path.join(home, '.ssh', 'icons') })).toMatchObject({ code: 'INVALID', reason: 'secret-path' });
            expect(await fail({ op: 'rename-library', library: 'Microsoft Azure', name: 'aws' })).toMatchObject({ code: 'INVALID', reason: 'duplicate-name' });
            expect(await fail({ op: 'add-library', path: path.join(home, 'nope') })).toMatchObject({ code: 'NOT_FOUND', reason: 'missing' });
            expect(await fail({ op: 'add-library', path: 'relative/icons' })).toMatchObject({ code: 'INVALID' });
            expect((await fail({ op: 'drop-everything' })).message).toBeTruthy();
            expect((await fail({ op: 'libraries', extraField: 1 })).message).toBeTruthy();   // 綴りの違う欄は断る（strict）
            // 名前・並べ替え
            await ok({ op: 'rename-library', library: 'AWS', name: 'AWS Architecture' });
            const r = await ok({ op: 'reorder-libraries', order: ['Microsoft Azure'] });
            expect(r.libraries.map((x: any) => x.name)).toEqual(['Microsoft Azure', 'AWS Architecture']);
            // zip から取り込む（各社の名前の zip — AWS の版として）
            const zipFile = put(path.join(home, 'Downloads', 'Icon-package_07312026.5846e92413caa21490223536cc97f1269e44fa92.zip'), awsZip('07312026'));
            const imp = await ok({ op: 'import-library', zip: zipFile });
            expect(imp).toMatchObject({ status: 'imported', vendor: 'aws', version: '07312026', library: { name: 'AWS', path: path.join(importedIconsRoot(home), 'aws-07312026') } });
            expect((await ok({ op: 'import-library', zip: zipFile })).status).toBe('up-to-date');
            expect(await fail({ op: 'import-library', zip: path.join(home, 'Downloads', 'missing.zip') })).toMatchObject({ code: 'NOT_FOUND', reason: 'zip-missing' });
            expect(await fail({ op: 'import-library', vendor: 'aws', zip: zipFile })).toMatchObject({ code: 'INVALID' });
            // 外す（フォルダは消さない）
            const rm = await ok({ op: 'remove-library', library: 'Microsoft Azure' });
            expect(rm.removed).toMatchObject({ name: 'Microsoft Azure', path: azure });
            expect(fs.existsSync(path.join(azure, 'Icons', 'compute', '10021-icon-service-Virtual-Machine.svg'))).toBe(true);
            const last = await ok({ op: 'libraries' });
            expect(last.libraries.map((x: any) => [x.name, x.path])).toEqual([['AWS Architecture', aws], ['AWS', path.join(importedIconsRoot(home), 'aws-07312026')]]);
            expect(last.vendors[0].imported).toMatchObject({ version: '07312026' });
            // 同じ置き場: 画面・キャンバスのアイコンの一覧が読むもの（正典）と同じ並び・名前
            const fromCanon = loadCanvasIconLibraries({ home, env: {} }).libraries;
            expect(fromCanon.map((e) => [e.id, e.name, e.path])).toEqual(last.libraries.map((x: any) => [x.id, x.name, x.path]));
            const palette = await listCanvasIconLibraries(fromCanon, { homeDir: home });
            expect(palette.libraries.map((l) => l.name)).toEqual(last.libraries.map((x: any) => x.name));
        } finally {
            c.close();
        }
    });

    test('ICL-AC-5 置き場がまだ無いとき、MCP は VS Code の仲間・デスクトップ版の settings.json の前の設定 fractal.canvas.iconLibraries から 1 回だけ移す（前の icon-settings.ts の読み方は手がかりだけ）', async () => {
        const home = tmp('iclm-legacy-');
        const lib = path.join(home, 'icons', 'Azure_Public_Service_Icons_V25');
        put(path.join(lib, 'Icons', 'compute', 'x.svg'), svgIcon('#0078D4'));
        const files = legacyIconSettingsFiles(home, {});
        put(files.find((f) => f.app === 'Kiro')!.path, `// Kiro\n{ "fractal.canvas.iconLibraries": ["~/icons/Azure_Public_Service_Icons_V25"], }`);
        const c = new McpTestClient({ HOME: home, APPDATA: '', XDG_CONFIG_HOME: '', FRACTAL_USER_DATA: '' });
        await c.init();
        try {
            const r = await c.call('fractal_icon_libraries', { op: 'libraries' });
            expect(r.isError, r.text).toBe(false);
            expect(r.json.store).toMatchObject({ status: 'ok', migrated: 1 });
            expect(r.json.libraries.map((x: any) => [x.name, x.path, x.status])).toEqual([['Azure', lib, 'ok']]);
            const again = await c.call('fractal_icon_libraries', { op: 'libraries' });
            expect(again.json.store.migrated).toBeUndefined();
        } finally {
            c.close();
        }
        expect(JSON.parse(fs.readFileSync(iconLibraryStoreFile(home), 'utf8')).libraries.map((e: any) => e.name)).toEqual(['Azure']);
    });

    test('ICL-AC-5 各社から取り込む（MCP の op の関数 — 偽のページと zip）: 取り込む・最新です・見つからないときはわけとページ（error.page）・決まったホストの外へのリダイレクトは断る（同じ決まり）', async () => {
        const home = tmp('iclm-vendor-');
        process.env.HOME = home;
        process.env.FRACTAL_TRASH_DIR = tmp('iclm-vendor-trash-');
        _clearIconLibraryCache();
        // MCP の op の関数を MCP の bundle と同じ形（bundle-options.mjs）で 1 つにして読む（server-src は ESM — 偽の fetch を同じ module に入れる）
        const ROOT = path.resolve(__dirname, '../..');
        const out = path.join(tmp('iclm-bundle-'), 'tools.mjs');
        const entry = path.join(path.dirname(out), 'entry.mjs');
        fs.writeFileSync(entry, [
            `export { toolIconLibraries } from ${JSON.stringify(path.join(ROOT, 'agent-capability/server-src/src/tools-icon-libraries.ts'))};`,
            `export { _setIconFetchForTest } from ${JSON.stringify(path.join(ROOT, 'src/shared/icon-import.ts'))};`,
        ].join('\n'));
        const { mcpBundleOptions } = await import(/* webpackIgnore: true */ path.join(ROOT, 'agent-capability/server-src/bundle-options.mjs'));
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        await require('esbuild').build(mcpBundleOptions(entry, out));
        const mod = await import(/* webpackIgnore: true */ out);
        const toolIconLibraries = mod.toolIconLibraries as (a: Record<string, unknown>) => Promise<any>;
        const setFetch = mod._setIconFetchForTest as typeof _setIconFetchForTest;
        const z = awsZip('07312026');
        let web = fakeIconWeb({ [AWS_PAGE_URL]: { body: awsPage([AWS_ZIP('07312026')]) }, [AWS_ZIP('07312026')]: { body: z } });
        setFetch(web.fetch);
        const r1 = await toolIconLibraries({ op: 'import-library', vendor: 'aws' });
        expect(r1).toMatchObject({ ok: true, status: 'imported', version: '07312026', library: { name: 'AWS' } });
        expect(r1.libraries.map((x: any) => x.name)).toEqual(['AWS']);
        const r2 = await toolIconLibraries({ op: 'import-library', vendor: 'aws' });
        expect(r2).toMatchObject({ status: 'up-to-date' });
        expect(web.calls).toEqual([AWS_PAGE_URL, AWS_ZIP('07312026'), AWS_PAGE_URL]);
        // 見つからない（ページにリンクが無い）: わけとページ（lang の言語）
        web = fakeIconWeb({ [AWS_PAGE_URL]: { body: '<html>moved</html>' } });
        setFetch(web.fetch);
        const err = await toolIconLibraries({ op: 'import-library', vendor: 'azure', lang: 'fr' }).catch((e: any) => e);
        expect(err).toMatchObject({ code: 'FAILED' });   // azure のページは偽の web に無い（404）
        expect(err.details).toMatchObject({ reason: 'http-error', vendor: 'azure', page: 'https://learn.microsoft.com/fr-fr/azure/architecture/icons/' });
        const nf = await toolIconLibraries({ op: 'import-library', vendor: 'aws', lang: 'ja' }).catch((e: any) => e);
        expect(nf).toMatchObject({ code: 'NOT_FOUND' });
        expect(nf.details).toMatchObject({ reason: 'not-found', page: 'https://aws.amazon.com/jp/architecture/icons/' });
        expect(nf.message).toContain('https://aws.amazon.com/jp/architecture/icons/');
        // 決まったホストの外へのリダイレクト（新しい版の zip が外へ送る）
        web = fakeIconWeb({
            [AWS_PAGE_URL]: { body: awsPage([AWS_ZIP('12312026')]) },
            [AWS_ZIP('12312026')]: { status: 302, headers: { location: 'https://attacker.example.net/icons.zip' } },
        });
        setFetch(web.fetch);
        const outside = await toolIconLibraries({ op: 'import-library', vendor: 'aws' }).catch((e: any) => e);
        expect(outside).toMatchObject({ code: 'INVALID' });
        expect(outside.details).toMatchObject({ reason: 'redirect-outside' });
        expect(web.calls).not.toContain('https://attacker.example.net/icons.zip');
        expect(loadCanvasIconLibraries({ home, env: {} }).libraries.map((e) => e.source?.version)).toEqual(['07312026']);
        expect(await toolIconLibraries({ op: 'import-library', vendor: 'oracle' }).catch((e: any) => e.code)).toBe('INVALID');
        setFetch(null);
    });
});
