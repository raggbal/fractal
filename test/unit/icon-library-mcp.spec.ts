/**
 * icon-library-mcp.spec.ts — AI（MCP）からアイコン集を見る・足す・名前・外す・並べ替え・取り込む（spec 20261216-0347-icon-library-manager D7 / ICL-AC-5）
 *
 * - ICL-AC-5: 本物の MCP の bundle（agent-capability/plugin/server/server.mjs — 子プロセス・HOME は一時のフォルダ）の fractal_icon_libraries:
 *   libraries（置き場・集の様子・各社のページと利用規約）・add-library（名前は今の決め方・同じフォルダは断る・秘密の置き場は断る）・rename-library・
 *   reorder-libraries・remove-library（フォルダは消さない）・import-library（zip — 手元の zip の正典の取り込み）。書いた置き場は画面・キャンバスの
 *   アイコンの一覧と同じ（正典 loadCanvasIconLibraries）。置き場がまだ無いときは VS Code の仲間・デスクトップ版の settings.json の前の設定から移す
 *   （移す元の読み方は正典 icon-library-legacy-settings — 前に fractal_diagram が設定を読んでいた icon-settings.ts から移した）
 * - ICL-AC-5 D8: まだ利用規約に同意していない会社の import-library は断る（何も落とさない・わけ = 画面で同意してから）。AI は同意を書けない（同意の欄は
 *   strict で断る・同意を書く関数は MCP の bundle に入っていない）。手元の zip は同意なしで取り込める
 * - ICL-AC-5（fractal_diagram — 同じ置き場）: fractal_diagram の icons・place-icon も同じ置き場を読む（足す・名前・並べ替え・外すがすぐ効く・置き場が
 *   できた後は前の設定を読まない・壊れた置き場はわけを返して置かない）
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
import { iconLibraryStoreFile, importedIconsRoot, acceptIconVendorTerms } from '../../src/shared/icon-library-store';
import { iconVendorTermsUrl } from '../../src/shared/icon-vendors';
import { _setIconFetchForTest } from '../../src/shared/icon-import';
import { buildZip, svgIcon } from '../utils/icon-zip-builder';
import { fakeIconWeb, AWS_PAGE_URL, AWS_ZIP, awsPage } from '../utils/fake-icon-web';

// eslint-disable-next-line @typescript-eslint/no-var-requires
const CM = require('../../src/shared/canvas-model.js');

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

    test('ICL-AC-5 置き場がまだ無いとき、MCP は VS Code の仲間・デスクトップ版の settings.json の前の設定 fractal.canvas.iconLibraries から 1 回だけ移す（移す元の読み方は拡張機能・デスクトップ版と同じ正典 icon-library-legacy-settings）', async () => {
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
            // 移した呼び出しだけ、読んだ settings.json の様子（見つかったもの — 中身は返さない）
            expect(r.json.settings.map((s: any) => [s.app, s.status, s.count])).toEqual([['Kiro', 'ok', 1]]);
            const again = await c.call('fractal_icon_libraries', { op: 'libraries' });
            expect(again.json.store.migrated).toBeUndefined();
            expect(again.json.settings).toBeUndefined();
        } finally {
            c.close();
        }
        expect(JSON.parse(fs.readFileSync(iconLibraryStoreFile(home), 'utf8')).libraries.map((e: any) => e.name)).toEqual(['Azure']);
    });

    test('ICL-AC-5 fractal_diagram の icons・place-icon も同じ置き場を読む: fractal_icon_libraries で足す・名前・並べ替え・外すと、すぐ icons の集（id・名前・並び）と探す語（集の名前）が同じになる。置いたアイコンの icon.library はフォルダの名前のまま。置き場ができた後は前の設定を書いても読まない。壊れた置き場はわけを返して置かない', async () => {
        expect(fs.existsSync(MCP_SERVER), 'plugin/server/server.mjs が無い（npm run compile か node agent-capability/server-src/build.mjs）').toBe(true);
        const home = tmp('iclm-dgm-');
        const aws = path.join(home, 'icons', 'Asset-Package_07312025');
        const ec2 = 'Architecture-Service-Icons_07312025/Arch_Compute/64/Arch_Amazon-EC2_64.svg';
        put(path.join(aws, ...ec2.split('/')), svgIcon('#ED7100'));
        const mine = path.join(home, 'icons', 'my-icons');
        put(path.join(mine, 'router.svg'), svgIcon('#333'));
        const other = path.join(home, 'icons', 'Other');
        put(path.join(other, 'server.svg'), svgIcon('#555'));
        // place-icon の置き先（note の台帳に載ったキャンバス）
        const note = path.join(home, 'notes', 'n');
        const canvasPath = put(path.join(note, 'board.canvas'), CM.serializeCanvas(CM.createCanvas({ id: 'board', title: 'ボード' })));
        put(path.join(note, 'outline.note'), JSON.stringify({ version: 1, noteTitle: 'n', rootIds: ['board'], items: { board: { type: 'file', id: 'board', title: 'ボード', ext: 'canvas' } } }));
        const c = new McpTestClient({ HOME: home, FRACTAL_TRASH_DIR: tmp('iclm-dgm-trash-'), APPDATA: '', XDG_CONFIG_HOME: '', FRACTAL_USER_DATA: '' });
        await c.init();
        try {
            const call = async (name: string, args: object) => {
                const r = await c.call(name, args);
                expect(r.isError, `${name} ${JSON.stringify(args)} → ${r.text.slice(0, 800)}`).toBe(false);
                return r.json;
            };
            const icons = (args: object = {}) => call('fractal_diagram', { op: 'icons', limit: 500, ...args });
            const lib = (args: object) => call('fractal_icon_libraries', args);
            // まだ無い: configured false・わけ（足し方）
            const none = await icons();
            expect(none).toMatchObject({ configured: false, store: { status: 'missing' } });
            expect(none.reason).toContain('fractal_icon_libraries');
            // 足す → icons に同じ集（id・名前・並び・フォルダ）
            await lib({ op: 'add-library', path: aws });
            const added = await lib({ op: 'add-library', path: mine, name: 'Network' });
            const i1 = await icons();
            expect(i1.configured).toBe(true);
            expect(i1.store).toMatchObject({ status: 'ok' });
            expect(i1.libraries.map((l: any) => [l.id, l.name, l.library])).toEqual(added.libraries.map((l: any) => [l.id, l.name, l.path]));
            expect(i1.icons.map((x: any) => [x.name, x.libraryName])).toEqual([['Amazon EC2', 'AWS'], ['router', 'Network']]);
            // 名前を変える → icons の名前・探す語（集の名前でだけ当たる語）も
            await lib({ op: 'rename-library', library: 'AWS', name: 'Zebra Pack' });
            const i2 = await icons({ query: 'zebra' });
            expect(i2.icons.map((x: any) => [x.name, x.libraryName, x.path])).toEqual([['Amazon EC2', 'Zebra Pack', ec2]]);
            // place-icon: library に新しい名前と path — 置いたアイコンの icon.library はフォルダの名前（名前を変えても前のアイコンとの対応は崩れない）
            const placed = await call('fractal_diagram', { op: 'place-icon', path: canvasPath, library: 'Zebra Pack', icon: ec2, x: 0, y: 0 });
            expect(placed.item).toMatchObject({ label: 'Amazon EC2', icon: { library: 'Asset-Package_07312025', path: ec2 } });
            // 並べ替え → icons の並び
            await lib({ op: 'reorder-libraries', order: ['Network'] });
            expect((await icons()).libraries.map((l: any) => l.name)).toEqual(['Network', 'Zebra Pack']);
            // 置き場ができた後は前の設定を書いても読まない（移すのは置き場が無いときの 1 回だけ）
            put(legacyIconSettingsFiles(home, {}).find((f) => f.app === 'Code')!.path, JSON.stringify({ 'fractal.canvas.iconLibraries': [other] }));
            const i3 = await icons();
            expect(i3.libraries.map((l: any) => l.library)).toEqual([mine, aws]);
            expect(i3.settings, '置き場があれば settings.json を読まない').toBeUndefined();
            // 外す → icons から消える・その集のアイコンは置かない（フォルダは残る）
            await lib({ op: 'remove-library', library: 'Network' });
            const i4 = await icons({ query: 'router' });
            expect(i4.libraries.map((l: any) => l.name)).toEqual(['Zebra Pack']);
            expect(i4.icons).toEqual([]);
            const gone = await c.call('fractal_diagram', { op: 'place-icon', path: canvasPath, icon: 'router' });
            expect(gone.isError).toBe(true);
            expect(gone.json.error.code).toBe('NOT_FOUND');
            expect(fs.existsSync(path.join(mine, 'router.svg'))).toBe(true);
            // 壊れた置き場: わけ（置き場のファイル）を返し、置かない・ノードのアイコンでも描かない
            fs.writeFileSync(iconLibraryStoreFile(home), '{ broken');
            const broken = await icons();
            expect(broken).toMatchObject({ configured: false, store: { status: 'invalid', problem: 'not-json' } });
            expect(broken.reason).toContain(iconLibraryStoreFile(home));
            const before = fs.readFileSync(canvasPath, 'utf8');
            const nb = await c.call('fractal_diagram', { op: 'place-icon', path: canvasPath, icon: 'ec2' });
            expect(nb.json.error).toMatchObject({ code: 'NOT_FOUND', store: { status: 'invalid' } });
            expect(nb.json.error.message).toContain('壊れている');
            const nd = await c.call('fractal_diagram', { op: 'diagram', path: canvasPath, kind: 'architecture', nodes: [{ id: 'a', icon: 'ec2' }] });
            expect(nd.json.error.code).toBe('NOT_FOUND');
            expect(fs.readFileSync(canvasPath, 'utf8')).toBe(before);
            expect(fs.readFileSync(iconLibraryStoreFile(home), 'utf8'), '壊れた置き場は書き換えない').toBe('{ broken');
        } finally {
            c.close();
        }
    });

    test('ICL-AC-5 D8 本物の MCP: まだ利用規約に同意していない会社の import-library は断る（何も落とさない・わけ = 画面で同意してから・規約のページ）。AI は同意を書けない（同意の欄を渡しても断る・同意を書く関数は MCP の bundle に入っていない）。画面で同意した会社は vendors[].termsAccepted に出る。手元の zip は同意なしで取り込める', async () => {
        expect(fs.existsSync(MCP_SERVER), 'plugin/server/server.mjs が無い（npm run compile か node agent-capability/server-src/build.mjs）').toBe(true);
        const home = tmp('iclm-terms-');
        const c = new McpTestClient({ HOME: home, FRACTAL_TRASH_DIR: tmp('iclm-terms-trash-'), APPDATA: '', XDG_CONFIG_HOME: '', FRACTAL_USER_DATA: '' });
        await c.init();
        try {
            const call = (args: object) => c.call('fractal_icon_libraries', args);
            const l0 = (await call({ op: 'libraries', lang: 'ja' })).json;
            expect(l0.vendors.map((v: any) => [v.vendor, v.termsAccepted])).toEqual([['aws', false], ['azure', false], ['google-cloud', false]]);
            for (const vendor of ['aws', 'azure', 'google-cloud']) {
                const r = await call({ op: 'import-library', vendor, lang: 'ja' });
                expect(r.isError, `${vendor} は断るはず → ${r.text.slice(0, 300)}`).toBe(true);
                expect(r.json.error).toMatchObject({ code: 'INVALID', reason: 'terms-not-accepted', vendor, terms: iconVendorTermsUrl(vendor as any, 'ja') });
                expect(r.json.error.message).toMatch(/利用規約に同意/);
                expect(r.json.error.message).toMatch(/画面/);
            }
            // AI が同意を一緒に渡しても断る（一番上の引数は strict — 黙って捨てて取り込まない）
            for (const extra of [{ acceptTerms: true }, { termsAccepted: true }, { agree: true }]) {
                const r = await call({ op: 'import-library', vendor: 'aws', ...extra });
                expect(r.isError, JSON.stringify(extra)).toBe(true);
            }
            expect(fs.existsSync(iconLibraryStoreFile(home)), 'AI の道は同意も置き場も書かない').toBe(false);
            // 手元の zip（ユーザーが落としたもの）は同意なしで取り込める — 同意は書かない
            const zipFile = put(path.join(home, 'Downloads', 'Icon-package_07312026.5846e92413caa21490223536cc97f1269e44fa92.zip'), awsZip('07312026'));
            const zr = await call({ op: 'import-library', zip: zipFile });
            expect(zr.isError, zr.text.slice(0, 300)).toBe(false);
            expect(zr.json).toMatchObject({ status: 'imported', vendor: 'aws' });
            expect(JSON.parse(fs.readFileSync(iconLibraryStoreFile(home), 'utf8')).termsAccepted).toBeUndefined();
            // 画面で同意した（画面の「利用規約に同意して取り込む」と同じ正典）会社は termsAccepted に出る
            expect(acceptIconVendorTerms('azure', iconVendorTermsUrl('azure', 'ja'), { home, env: {}, now: () => new Date('2026-12-16T06:00:00.000Z') }).ok).toBe(true);
            const l1 = (await call({ op: 'libraries' })).json;
            expect(l1.vendors.map((v: any) => [v.vendor, v.termsAccepted, v.termsAcceptedAt ?? null])).toEqual([['aws', false, null], ['azure', true, '2026-12-16T06:00:00.000Z'], ['google-cloud', false, null]]);
            // 同意したままほかの op で書いても同意は残る
            await call({ op: 'rename-library', library: 'AWS', name: 'AWS Icons' });
            expect(JSON.parse(fs.readFileSync(iconLibraryStoreFile(home), 'utf8')).termsAccepted.azure).toMatchObject({ acceptedAt: '2026-12-16T06:00:00.000Z' });
        } finally {
            c.close();
        }
        // AI の道（MCP の bundle・op の関数）には同意を書く関数が無い（使わない — 入っていない）
        expect(fs.readFileSync(MCP_SERVER, 'utf8')).not.toContain('acceptIconVendorTerms');
        const toolSrc = fs.readFileSync(path.resolve(__dirname, '../../agent-capability/server-src/src/tools-icon-libraries.ts'), 'utf8');
        expect(toolSrc).not.toMatch(/acceptIconVendorTerms|termsAccepted\s*[=:]\s*\{/);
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
        // D8: まだ利用規約に同意していない会社は断る（何も取りに行かない・同意を書かない）
        const refused = await toolIconLibraries({ op: 'import-library', vendor: 'aws', lang: 'ja' }).catch((e: any) => e);
        expect(refused).toMatchObject({ code: 'INVALID', details: { reason: 'terms-not-accepted', vendor: 'aws', terms: 'https://aws.amazon.com/jp/trademark-guidelines/' } });
        expect(web.calls).toEqual([]);
        expect(fs.existsSync(iconLibraryStoreFile(home)), 'AI は同意を書かない').toBe(false);
        // ユーザーが画面で同意した（画面の「利用規約に同意して取り込む」と同じ正典）→ その会社だけ取り込める
        for (const v of ['aws', 'azure'] as const) { expect(acceptIconVendorTerms(v, iconVendorTermsUrl(v, 'ja'), { home, env: {} }).ok).toBe(true); }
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
