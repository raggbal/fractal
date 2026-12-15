/**
 * icon-library-store.spec.ts — アイコン集の置き場 ~/.fractal/icon-libraries.json（spec 20261216-0347-icon-library-manager D1 / D2 — ICL-AC-1）
 *
 * - ICL-AC-1: 置き場が無い（空・前の設定が無ければ作らない）/ 壊れている・読めない（一覧は空・わけ・書かない・移さない）・知らない欄を残す（一番上・行・
 *   source の中・形の分からない行 — 足す・名前・外す・並べ替え・取り込んだ集の後も）・同じフォルダを 2 回足さない（パス・~・実体が同じ symlink）・
 *   名前を重ねない・50 まで・tmp に書いて rename（mode を変えない・読み取り専用は断る・symlink の置き場は先へ）・新しい version は読むが書かない・
 *   前の設定から 1 回だけ移す（VS Code の今の設定の値と、VS Code の仲間（profile も）・Remote の Machine・デスクトップ版の settings.json — 誤りの
 *   ある JSONC も読める所は読む。名前は今の決め方。読み方は拡張機能・デスクトップ版・MCP で同じ正典）。
 *   正典 canvas-icon-libraries・本物の CanvasProvider（VS Code のキャンバスのエディタ）・Notes の host が置き場から集を読む
 * 試験はどれも一時の HOME（home を渡す / process.env.HOME を一時のフォルダに — ユーザーの ~/.fractal・settings.json を読み書きしない）。
 */
import { test, expect } from '@playwright/test';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {
    loadIconLibraries, readIconLibraryStore, addIconLibrary, renameIconLibrary, removeIconLibrary, reorderIconLibraries, moveIconLibrary,
    upsertImportedIconLibrary, iconLibraryStoreFile, onIconLibrariesChanged, findIconLibrary, ICON_LIBRARY_STORE_MAX_LIBRARIES,
} from '../../src/shared/icon-library-store';
import { legacyIconSettingsFiles, parseJsonc, readLegacyIconLibrarySettings } from '../../src/shared/icon-library-legacy-settings';
import { iconLibraryNameOf, uniqueIconLibraryName, cleanIconLibraryName } from '../../src/shared/icon-library-names';
import { listCanvasIconLibraries, loadCanvasIconLibraries, placeCanvasIcon, readCanvasIconThumbs, _clearIconLibraryCache } from '../../src/shared/canvas-icon-libraries';
import { svgIcon } from '../utils/icon-zip-builder';

const CAN_CHMOD = process.platform !== 'win32' && typeof process.getuid === 'function' && process.getuid() !== 0;
const dirs: string[] = [];
function tmp(prefix: string): string {
    const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
    dirs.push(d);
    return d;
}
test.afterAll(() => {
    for (const d of dirs) {
        try { fs.chmodSync(d, 0o755); } catch { /* noop */ }
        try { fs.rmSync(d, { recursive: true, force: true }); } catch { /* noop */ }
    }
});
const REAL_HOME = process.env.HOME;
test.beforeEach(() => { _clearIconLibraryCache(); });
test.afterEach(() => { if (REAL_HOME === undefined) { delete process.env.HOME; } else { process.env.HOME = REAL_HOME; } });

function put(file: string, content: string | Buffer): string {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, content);
    return file;
}
/** 一時の HOME と、そこに作るアイコンのフォルダ（AWS の配布物の形・Azure・自分のフォルダ） */
function homeWithIcons() {
    const home = tmp('icl-home-');
    const aws = path.join(home, 'icons', 'Asset-Package_07312025');
    put(path.join(aws, 'Architecture-Service-Icons_07312025', 'Arch_Compute', '64', 'Arch_Amazon-EC2_64.svg'), svgIcon('#ED7100'));
    const azure = path.join(home, 'Downloads', 'Azure_Public_Service_Icons');
    put(path.join(azure, 'Icons', 'compute', '10021-icon-service-Virtual-Machine.svg'), svgIcon('#0078D4'));
    const mine = path.join(home, 'Pictures', 'my-diagram-icons');
    put(path.join(mine, 'router.svg'), svgIcon('#333'));
    return { home, aws, azure, mine, file: iconLibraryStoreFile(home) };
}
const raw = (file: string) => JSON.parse(fs.readFileSync(file, 'utf8'));
const opts = (home: string, extra: Record<string, unknown> = {}) => ({ home, legacyFiles: false, env: {} as NodeJS.ProcessEnv, ...extra });
const tmpLeftovers = (file: string) => fs.readdirSync(path.dirname(file)).filter((n) => n.endsWith('.tmp'));

test.describe('ICL-AC-1 置き場 ~/.fractal/icon-libraries.json', () => {
    test('ICL-AC-1 無い: 空（missing）。前の設定も無ければ何も作らない。足すと作る（version 1・id・名前・path）', async () => {
        const h = homeWithIcons();
        const r = loadIconLibraries({ home: h.home, env: {} });
        expect(r).toMatchObject({ status: 'missing', libraries: [], readOnly: false, file: path.join(h.home, '.fractal', 'icon-libraries.json') });
        expect(fs.existsSync(h.file)).toBe(false);
        const a = addIconLibrary(h.aws, { home: h.home, env: {} });
        expect(a.ok).toBe(true);
        const doc = raw(h.file);
        expect(doc).toEqual({ version: 1, libraries: [{ id: expect.stringMatching(/^lib-[0-9a-f]{8}$/), name: 'AWS', path: h.aws }] });
        expect(tmpLeftovers(h.file)).toEqual([]);
    });

    test('ICL-AC-1 前の設定から 1 回だけ移す: VS Code の今の設定の値 → VS Code の仲間・デスクトップ版の settings.json（JSONC・入れ子の鍵）の順。名前は今の決め方（AWS・Azure の公式・ほかはフォルダの名前・同じ名前は (2)）。~ を展開・同じフォルダは 1 回・絶対パスでないものもそのまま移す。移した後は設定を変えても移さない', async () => {
        const h = homeWithIcons();
        const aws2 = path.join(h.home, 'old', 'Icon-package_01302026.31b40d126ed27079ab'); fs.mkdirSync(aws2, { recursive: true });
        const files = legacyIconSettingsFiles(h.home, {});
        const REMOTE = ['.vscode-server', '.vscode-server-insiders', '.cursor-server', '.kiro-server', '.vscodium-server', '.antigravity-server'].map((d) => `Remote（${d}・Machine）`);
        expect(files.map((f) => f.app)).toEqual(['Code', 'Code - Insiders', 'Cursor', 'Kiro', 'VSCodium', 'Antigravity', ...REMOTE, 'Fractal (desktop)']);
        const code = files.find((f) => f.app === 'Code')!.path;
        const cursor = files.find((f) => f.app === 'Cursor')!.path;
        const desktop = files.find((f) => f.app === 'Fractal (desktop)')!.path;
        expect(desktop).toBe(path.join(h.home, 'Library', 'Application Support', 'Fractal', 'User', 'settings.json'));
        put(code, `// VS Code の設定（JSONC）\n{\n  "editor.fontSize": 13, /* block */\n  "fractal.canvas.iconLibraries": [\n    "~/icons/Asset-Package_07312025",\n    "${h.azure}/", // 末尾の / も同じフォルダ\n  ],\n}\n`);
        put(cursor, JSON.stringify({ fractal: { canvas: { iconLibraries: [h.mine, aws2] } } }));
        put(desktop, `{ "fractal.canvas.iconLibraries": ["${h.aws}", "relative/icons"], }`);
        let changes = 0;
        const sub = onIconLibrariesChanged(() => { changes++; });
        const r = loadIconLibraries({ home: h.home, env: {}, legacy: () => [`~/Pictures/my-diagram-icons`, 42, ''] });
        sub.dispose();
        expect(r.status).toBe('ok');
        expect(r.migrated).toBe(5);
        expect(changes).toBe(1);
        // 移そうとした呼び出しは、読んだ settings.json ごとの様子も返す（AI・画面がわけを出す — 中身は入れない）
        expect(r.legacySources!.filter((s) => s.status !== 'missing').map((s) => [s.app, s.status, s.count])).toEqual([['Code', 'ok', 2], ['Cursor', 'ok', 2], ['Fractal (desktop)', 'ok', 2]]);
        expect(r.libraries.map((e) => [e.name, e.path])).toEqual([
            ['my diagram icons', h.mine],            // 呼ぶ側の今の設定が先（文字でない値・空の行は数えない）
            ['AWS', h.aws],                           // Code の settings.json（~ を展開）
            ['Azure', h.azure],                       // 末尾の / は同じフォルダ
            ['AWS (2)', aws2],                        // Cursor（入れ子の鍵 — 同じフォルダの h.mine は 1 回）。今の AWS の配布物の形 — 同じ名前は (2)
            ['relative/icons', 'relative/icons'],     // デスクトップ版（同じ h.aws は 1 回・絶対パスでない — 画面で「絶対パスではありません」と出る）
        ]);
        expect(raw(h.file).libraries.map((e: any) => e.name)).toEqual(['my diagram icons', 'AWS', 'Azure', 'AWS (2)', 'relative/icons']);
        // 2 回目: 置き場があるので移さない（設定を変えても）
        put(desktop, `{ "fractal.canvas.iconLibraries": ["${h.azure}", "/somewhere/else"] }`);
        const again = loadIconLibraries({ home: h.home, env: {}, legacy: () => ['/another/folder'] });
        expect(again.migrated).toBeUndefined();
        expect(again.legacySources, '置き場があれば settings.json を読まない').toBeUndefined();
        expect(again.libraries.map((e) => e.path)).toEqual([h.mine, h.aws, h.azure, aws2, 'relative/icons']);
        // 移す元の読み方（ファイルごとの様子 — 中身は書き出さない）
        const legacy = readLegacyIconLibrarySettings(h.home, {});
        expect(legacy.sources.map((s) => [s.app, s.status, s.count ?? null])).toEqual([
            ['Code', 'ok', 2], ['Code - Insiders', 'missing', null], ['Cursor', 'ok', 2], ['Kiro', 'missing', null], ['VSCodium', 'missing', null],
            ['Antigravity', 'missing', null], ...REMOTE.map((app) => [app, 'missing', null]), ['Fractal (desktop)', 'ok', 2],
        ]);
        expect(parseJsonc('{ "a": "// not a comment", "b": [1, 2,], /* x */ }')).toEqual({ value: { a: '// not a comment', b: [1, 2] }, errors: [] });
    });

    test('ICL-AC-1 移す元の読み方は拡張機能・デスクトップ版・MCP で同じ正典（icon-library-legacy-settings — 前に fractal_diagram が読んでいた icon-settings.ts から移した）: profile ごとの設定・Remote の Machine の設定も読み、誤りのある JSONC も VS Code と同じく読める所は読む（わけは行と列だけ — 中身は返さない）', async () => {
        const h = homeWithIcons();
        const base = path.join(h.home, 'Library', 'Application Support');
        const appBase = process.platform === 'darwin' ? base : process.platform === 'win32' ? path.join(h.home, 'AppData', 'Roaming') : path.join(h.home, '.config');
        // カンマの抜け（VS Code は読む）の後に秘密の値・profile（名前は globalStorage/storage.json）・Remote の Machine
        put(path.join(appBase, 'Code', 'User', 'settings.json'), `{\n  "editor.fontSize": 14\n  "fractal.awsSecretAccessKey": "AKIAFAKESECRET1234567890abcdefXYZ",\n  "fractal.canvas.iconLibraries": [${JSON.stringify(h.aws)}]\n}\n`);
        put(path.join(appBase, 'Code', 'User', 'profiles', '-3f2a9c', 'settings.json'), JSON.stringify({ 'fractal.canvas.iconLibraries': [h.azure] }));
        put(path.join(appBase, 'Code', 'User', 'globalStorage', 'storage.json'), JSON.stringify({ userDataProfiles: [{ location: '-3f2a9c', name: 'Work' }] }));
        put(path.join(h.home, '.vscode-server', 'data', 'Machine', 'settings.json'), JSON.stringify({ 'fractal.canvas.iconLibraries': [h.mine] }));
        put(path.join(appBase, 'Cursor', 'User', 'settings.json'), '{ "cursor.apiKey": sk-live-THIS-IS-A-FAKE-KEY-123456 }');
        const r = loadIconLibraries({ home: h.home, env: {} });
        expect(r.migrated).toBe(3);
        expect(r.libraries.map((e) => [e.name, e.path])).toEqual([['AWS', h.aws], ['Azure', h.azure], ['my diagram icons', h.mine]]);
        const found = r.legacySources!.filter((s) => s.status !== 'missing');
        expect(found.map((s) => [s.app, s.status])).toEqual([['Code', 'ok'], ['Code（profile: Work）', 'ok'], ['Cursor', 'invalid'], ['Remote（.vscode-server・Machine）', 'ok']]);
        expect(found[0].jsonErrors![0]).toMatchObject({ line: 3, column: 3 });
        expect(found[2].error).toMatch(/行 1・列/);
        expect(JSON.stringify(r), '中身（秘密の値）を返さない').not.toMatch(/AKIAFAKE|sk-live/);
    });

    test('ICL-AC-1 壊れている（JSON でない・形が違う）・読めない（権限・大きすぎる・フォルダ）: 一覧は空でわけを返し、書かない（足す・名前・外す・並べ替えも断る）・前の設定から移さない', async () => {
        const h = homeWithIcons();
        const legacy = () => [h.aws];
        const cases: Array<[string, () => void, string, string]> = [
            ['JSON でない', () => put(h.file, '{ "version": 1, "libraries": [ '), 'invalid', 'not-json'],
            ['形が違う（配列）', () => put(h.file, '[]'), 'invalid', 'not-object'],
            ['version が無い', () => put(h.file, '{ "libraries": [] }'), 'invalid', 'no-version'],
            ['libraries が無い', () => put(h.file, '{ "version": 1, "libs": [] }'), 'invalid', 'no-libraries'],
            ['大きすぎる', () => put(h.file, JSON.stringify({ version: 1, libraries: [], pad: 'x'.repeat(1024 * 1024 + 10) })), 'unreadable', 'too-large'],
            ['フォルダ', () => { fs.rmSync(h.file, { force: true, recursive: true }); fs.mkdirSync(h.file, { recursive: true }); }, 'unreadable', 'not-a-file'],
        ];
        for (const [what, make, status, problem] of cases) {
            fs.rmSync(h.file, { force: true, recursive: true });
            make();
            const before = fs.statSync(h.file).isFile() ? fs.readFileSync(h.file) : null;
            const r = loadIconLibraries({ home: h.home, env: {}, legacy });
            expect(r, what).toMatchObject({ status, problem, libraries: [] });
            expect(addIconLibrary(h.azure, { home: h.home, env: {}, legacy }), what).toMatchObject({ ok: false, error: status === 'invalid' ? 'store-invalid' : 'store-unreadable' });
            expect(renameIconLibrary('x', 'y', { home: h.home, env: {}, legacy }), what).toMatchObject({ ok: false });
            expect(removeIconLibrary('x', { home: h.home, env: {}, legacy }), what).toMatchObject({ ok: false });
            expect(reorderIconLibraries(['x'], { home: h.home, env: {}, legacy }), what).toMatchObject({ ok: false });
            if (before) { expect(fs.readFileSync(h.file), `${what}: 書いていない`).toEqual(before); }
            // 一覧（画面のアイコンの一覧と同じ正典）も空
            expect(loadCanvasIconLibraries({ home: h.home, env: {}, legacy }).libraries, what).toEqual([]);
        }
        fs.rmSync(h.file, { force: true, recursive: true });
        if (CAN_CHMOD) {
            put(h.file, JSON.stringify({ version: 1, libraries: [] }));
            fs.chmodSync(h.file, 0o000);
            const r = loadIconLibraries({ home: h.home, env: {}, legacy });
            expect(r).toMatchObject({ status: 'unreadable', problem: 'read-failed', libraries: [] });
            expect(addIconLibrary(h.azure, { home: h.home, env: {}, legacy })).toMatchObject({ ok: false, error: 'store-unreadable' });
            fs.chmodSync(h.file, 0o644);
            expect(raw(h.file)).toEqual({ version: 1, libraries: [] });   // 移していない
        }
    });

    test('ICL-AC-1 知らない欄を残す（一番上・行・source の中・形の分からない行）— 足す・名前・↑↓・外す・取り込んだ集を書いた後も', async () => {
        const h = homeWithIcons();
        put(h.file, JSON.stringify({
            version: 1,
            libraries: [
                { id: 'lib-aaaa', name: 'AWS', path: h.aws, pinned: true, source: { vendor: 'aws', version: '07312025', url: 'https://d1.awsstatic.com/x.zip', importedAt: '2026-01-01T00:00:00.000Z', checksum: 'abc' } },
                { id: 42, kind: 'remote', url: 'https://example.invalid/icons' },     // 形の分からない行（新しい版の行かもしれない）
                { id: 'lib-bbbb', name: 'Mine', path: h.mine, color: '#f00' },
            ],
            sync: { future: true },
            note: 'from a newer Fractal',
        }));
        const o = opts(h.home);
        expect(loadIconLibraries(o).libraries.map((e) => e.id)).toEqual(['lib-aaaa', 'lib-bbbb']);
        expect(addIconLibrary(h.azure, o)).toMatchObject({ ok: true, entry: { name: 'Azure' } });
        expect(renameIconLibrary('Mine', 'My Network Icons', o)).toMatchObject({ ok: true });
        expect(moveIconLibrary('lib-bbbb', -1, o)).toMatchObject({ ok: true });
        const up = upsertImportedIconLibrary({ vendor: 'aws', version: '07312026', url: 'https://d1.awsstatic.com/y.zip', path: h.aws, name: 'AWS', importedAt: '2026-12-16T00:00:00.000Z' }, o);
        expect(up).toMatchObject({ ok: true, created: false, previousPath: h.aws });
        const doc = raw(h.file);
        expect(doc.sync).toEqual({ future: true });
        expect(doc.note).toBe('from a newer Fractal');
        expect(doc.libraries[0]).toEqual({ id: 'lib-bbbb', name: 'My Network Icons', path: h.mine, color: '#f00' });
        expect(doc.libraries[1]).toEqual({ id: 'lib-aaaa', name: 'AWS', path: h.aws, pinned: true, source: { vendor: 'aws', version: '07312026', url: 'https://d1.awsstatic.com/y.zip', importedAt: '2026-12-16T00:00:00.000Z', checksum: 'abc' } });
        expect(doc.libraries[2]).toMatchObject({ name: 'Azure', path: h.azure });
        expect(doc.libraries[3]).toEqual({ id: 42, kind: 'remote', url: 'https://example.invalid/icons' });   // 並べ替えでは後ろへ（消さない）
        expect(removeIconLibrary('Azure', o)).toMatchObject({ ok: true });
        expect(raw(h.file).libraries.map((e: any) => e.id)).toEqual(['lib-bbbb', 'lib-aaaa', 42]);
    });

    test('ICL-AC-1 同じフォルダを 2 回足さない（同じパス・末尾の /・~/…・実体が同じ symlink）。名前は重ねない（足すときは (2)・名前を直すときは断る — 大文字小文字・全角半角を問わない）。空の名前は今の決め方に戻す。50 まで・無い / フォルダでない / 絶対パスでないフォルダは断る', async () => {
        const h = homeWithIcons();
        const o = opts(h.home);
        const first = addIconLibrary(h.aws, o);
        expect(first.ok).toBe(true);
        const link = path.join(h.home, 'aws-link');
        fs.symlinkSync(h.aws, link);
        for (const again of [h.aws, h.aws + '/', '~/icons/Asset-Package_07312025', link]) {
            const r = addIconLibrary(again, o);
            expect(r, again).toMatchObject({ ok: false, error: 'duplicate', existing: { name: 'AWS', path: h.aws } });
        }
        expect(loadIconLibraries(o).libraries).toHaveLength(1);
        // 名前: 自動の名前が重なれば (2)・渡した名前が重なれば断る
        const aws2 = path.join(h.home, 'other', 'Asset-Package_01012026'); fs.mkdirSync(aws2, { recursive: true });
        expect(addIconLibrary(aws2, o)).toMatchObject({ ok: true, entry: { name: 'AWS (2)' } });
        expect(addIconLibrary(h.mine, { ...o, name: 'ａｗｓ' })).toMatchObject({ ok: false, error: 'duplicate-name', existing: { name: 'AWS' } });
        expect(addIconLibrary(h.mine, { ...o, name: '  Network\n icons  ' })).toMatchObject({ ok: true, entry: { name: 'Network icons' } });
        expect(renameIconLibrary('AWS (2)', 'network ICONS', o)).toMatchObject({ ok: false, error: 'duplicate-name' });
        expect(renameIconLibrary('AWS (2)', '', o)).toMatchObject({ ok: true, entry: { name: 'AWS (2)' } });   // 空 = 今の決め方（重ならない形）
        expect(renameIconLibrary(first.ok ? first.entry.id : '', 'AWS 2025', o)).toMatchObject({ ok: true });
        expect(renameIconLibrary('nope', 'x', o)).toMatchObject({ ok: false, error: 'not-found' });
        // 指し方: id・名前（大文字小文字を問わない）・フォルダのパス
        const libs = loadIconLibraries(o).libraries;
        expect(findIconLibrary(libs, 'aws 2025', h.home)).toMatchObject({ entry: { path: h.aws } });
        expect(findIconLibrary(libs, aws2, h.home)).toMatchObject({ entry: { name: 'AWS (2)' } });
        // 断るフォルダ
        expect(addIconLibrary(path.join(h.home, 'nope'), o)).toMatchObject({ ok: false, error: 'missing' });
        expect(addIconLibrary(path.join(h.mine, 'router.svg'), o)).toMatchObject({ ok: false, error: 'not-folder' });
        expect(addIconLibrary('relative/icons', o)).toMatchObject({ ok: false, error: 'not-absolute' });
        // 50 まで
        for (let i = loadIconLibraries(o).libraries.length; i < ICON_LIBRARY_STORE_MAX_LIBRARIES; i++) {
            const d = path.join(h.home, 'many', `set-${i}`); fs.mkdirSync(d, { recursive: true });
            expect(addIconLibrary(d, o).ok).toBe(true);
        }
        const extra = path.join(h.home, 'many', 'one-more'); fs.mkdirSync(extra, { recursive: true });
        expect(addIconLibrary(extra, o)).toMatchObject({ ok: false, error: 'too-many' });
        expect(loadIconLibraries(o).libraries).toHaveLength(ICON_LIBRARY_STORE_MAX_LIBRARIES);
        // 名前の決め方の正典
        expect(iconLibraryNameOf('/x/Icon-package_07312026.5846e92413caa21490223536cc97f1269e44fa92')).toBe('AWS');
        expect(iconLibraryNameOf('/x/Azure_Public_Service_Icons_V25')).toBe('Azure');
        expect(uniqueIconLibraryName('AWS', ['aws', 'AWS (2)'])).toBe('AWS (3)');
        expect(cleanIconLibraryName('a b\tc')).toBe('a b c');
    });

    test('ICL-AC-1 並べ替え: 渡した集をその順で先頭に・ほかは今の順で後ろ。当たらない値・同じ集を 2 回は断る。↑↓ は端で止まる', async () => {
        const h = homeWithIcons();
        const o = opts(h.home);
        addIconLibrary(h.aws, o); addIconLibrary(h.azure, o); addIconLibrary(h.mine, o);
        expect(reorderIconLibraries(['my diagram icons', h.azure], o)).toMatchObject({ ok: true });
        expect(loadIconLibraries(o).libraries.map((e) => e.name)).toEqual(['my diagram icons', 'Azure', 'AWS']);
        expect(reorderIconLibraries(['Azure', 'nope'], o)).toMatchObject({ ok: false, error: 'not-found', detail: 'nope' });
        expect(reorderIconLibraries(['Azure', 'azure'], o)).toMatchObject({ ok: false, error: 'duplicate' });
        expect(moveIconLibrary('AWS', 1, o)).toMatchObject({ ok: true });     // 一番下 — 動かない
        expect(moveIconLibrary('my diagram icons', -1, o)).toMatchObject({ ok: true });   // 一番上 — 動かない
        expect(moveIconLibrary('AWS', -1, o)).toMatchObject({ ok: true });
        expect(loadIconLibraries(o).libraries.map((e) => e.name)).toEqual(['my diagram icons', 'AWS', 'Azure']);
    });

    test('ICL-AC-1 tmp に書いて rename（tmp を残さない・mode を変えない）。読み取り専用の置き場は書かずに断る。symlink の置き場は先の実体へ書く（symlink のまま）。この版より新しい version は読んで使うが書かない', async () => {
        const h = homeWithIcons();
        const o = opts(h.home);
        addIconLibrary(h.aws, o);
        if (CAN_CHMOD) {
            fs.chmodSync(h.file, 0o600);
            addIconLibrary(h.azure, o);
            expect(fs.statSync(h.file).mode & 0o777).toBe(0o600);
            fs.chmodSync(h.file, 0o444);
            const before = fs.readFileSync(h.file);
            expect(addIconLibrary(h.mine, o)).toMatchObject({ ok: false, error: 'store-read-only' });
            expect(fs.readFileSync(h.file)).toEqual(before);
            expect(fs.statSync(h.file).mode & 0o777).toBe(0o444);
            fs.chmodSync(h.file, 0o644);
        }
        expect(tmpLeftovers(h.file)).toEqual([]);
        // symlink の置き場（dotfiles で ~/.fractal/icon-libraries.json を別の所に置いている）
        const real = put(path.join(h.home, 'dotfiles', 'icon-libraries.json'), fs.readFileSync(h.file));
        fs.rmSync(h.file);
        fs.symlinkSync(real, h.file);
        expect(addIconLibrary(h.mine, o)).toMatchObject({ ok: true });
        expect(fs.lstatSync(h.file).isSymbolicLink()).toBe(true);
        expect(raw(real).libraries.map((e: any) => e.path)).toContain(h.mine);
        // 新しい version
        fs.rmSync(h.file);
        put(h.file, JSON.stringify({ version: 2, libraries: [{ id: 'lib-1', name: 'Next', path: h.aws, layout: 'grid' }], extra: {} }));
        const r = loadIconLibraries(o);
        expect(r).toMatchObject({ status: 'ok', readOnly: true, libraries: [{ id: 'lib-1', name: 'Next' }] });
        expect(addIconLibrary(h.azure, o)).toMatchObject({ ok: false, error: 'store-read-only' });
        expect(raw(h.file).version).toBe(2);
    });

    test('ICL-AC-1 正典 canvas-icon-libraries は置き場から集を読む: 名前は置き場の名前（画面のアイコンの一覧・AI の一覧が同じ）・置いたアイコンの icon.library はフォルダの名前のまま（名前を変えても前のアイコンとの対応は崩れない）', async () => {
        const h = homeWithIcons();
        const o = opts(h.home);
        addIconLibrary(h.aws, { ...o, name: 'AWS Architecture' });
        addIconLibrary(h.azure, o);
        const { libraries } = loadCanvasIconLibraries(o);
        const list = await listCanvasIconLibraries(libraries, { homeDir: h.home });
        expect(list.libraries.map((l) => [l.name, l.key, l.status, l.count, typeof l.id])).toEqual([
            ['AWS Architecture', h.aws, 'ok', 1, 'string'], ['Azure', h.azure, 'ok', 1, 'string'],
        ]);
        const EC2 = 'Architecture-Service-Icons_07312025/Arch_Compute/64/Arch_Amazon-EC2_64.svg';
        const note = tmp('icl-note-');
        const target = { canvasPath: path.join(note, 'c.canvas'), imageDir: path.join(note, 'images') };
        expect(await placeCanvasIcon(libraries, { library: h.aws, path: EC2 }, target, { homeDir: h.home })).toMatchObject({ label: 'Amazon EC2', icon: { library: 'Asset-Package_07312025', path: EC2 } });
        renameIconLibrary('AWS Architecture', 'Cloud', o);
        const after = await listCanvasIconLibraries(loadCanvasIconLibraries(o).libraries, { homeDir: h.home });
        expect(after.libraries[0].name).toBe('Cloud');
        expect(await placeCanvasIcon(loadCanvasIconLibraries(o).libraries, { library: h.aws, path: EC2 }, target, { homeDir: h.home })).toMatchObject({ icon: { library: 'Asset-Package_07312025' } });
        // 見本の画像も置き場の集だけ（外した集は読まない）
        removeIconLibrary('Azure', o);
        const thumbs = await readCanvasIconThumbs(loadCanvasIconLibraries(o).libraries, [{ library: h.azure, path: 'Icons/compute/10021-icon-service-Virtual-Machine.svg' }], { homeDir: h.home });
        expect(thumbs[0].url).toBe('');
    });

    test('ICL-AC-1 本物の host が置き場から読む: VS Code のキャンバスのエディタ（本物の CanvasProvider）のアイコンの一覧は置き場の集（設定の値ではない — 置き場が無ければ設定から 1 回だけ移す）・Notes の host（同じ hostIconLibraries）も同じ', async () => {
        const h = homeWithIcons();
        process.env.HOME = h.home;
        // 置き場が無い: 設定の値から移す（1 回）
        let config: unknown = [h.azure];
        const posted: any[] = [];
        let receive: ((m: any) => Promise<void>) | null = null;
        const uriOf = (p: string) => ({ fsPath: p, scheme: 'file', toString: () => 'file://' + p });
        const D = { dispose: () => undefined };
        const vscodeNs: any = {
            Uri: { file: uriOf, joinPath: (b: any, ...parts: string[]) => uriOf(path.join(b.fsPath, ...parts)), parse: (s: string) => ({ toString: () => s }) },
            Range: class { }, WorkspaceEdit: class { replace() { /* noop */ } }, RelativePattern: class { constructor(..._a: unknown[]) { /* noop */ } },
            workspace: {
                getConfiguration: () => ({ get: (k: string, d: unknown) => (k === 'canvas.iconLibraries' ? config : d) }),
                applyEdit: async () => true, onDidChangeTextDocument: () => D, onDidChangeConfiguration: () => D,
                createFileSystemWatcher: () => ({ onDidChange: () => D, onDidCreate: () => D, onDidDelete: () => D, dispose: () => undefined }),
                fs: { readFile: async () => new TextEncoder().encode('{}') },
            },
            window: { showErrorMessage: () => undefined, showWarningMessage: () => undefined, showInformationMessage: () => undefined },
            commands: { executeCommand: async () => undefined }, env: { language: 'en', openExternal: async () => true }, ViewColumn: {},
            EventEmitter: class { event = () => D; fire() { /* noop */ } },
        };
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        const CM = require('../../src/shared/canvas-model.js');
        const dir = tmp('icl-canvas-');
        const canvasPath = path.join(dir, 'board.canvas');
        const v0 = CM.serializeCanvas(CM.createCanvas({ id: 'board', title: 'board' }));
        fs.writeFileSync(canvasPath, v0);
        const webview: any = {
            html: '', options: {}, cspSource: 'vscode-resource:', asWebviewUri: (u: any) => ({ toString: () => 'vscode-resource:' + u.fsPath }),
            postMessage: (m: any) => { posted.push(JSON.parse(JSON.stringify(m))); return Promise.resolve(true); },
            onDidReceiveMessage: (cb: any) => { receive = cb; return D; },
        };
        const panel: any = { webview, active: true, visible: true, onDidChangeViewState: () => D, onDidDispose: () => D };
        const document: any = { uri: uriOf(canvasPath), getText: () => v0, lineCount: 1, positionAt: (n: number) => ({ offset: n }), isDirty: false, save: async () => true };
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        const Module = require('module'); const orig = Module._load;
        Module._load = function (request: string) {
            if (request === 'vscode') { return vscodeNs; }
            // eslint-disable-next-line prefer-rest-params
            return orig.apply(this, arguments as any);
        };
        let mod: any, panelMod: any;
        try {
            Object.keys(require.cache).filter((k) => k.includes(`${path.sep}src${path.sep}`)).forEach((k) => { delete require.cache[k]; });
            mod = require('../../src/canvasProvider');
            panelMod = require('../../src/iconLibraryPanel');
        } finally {
            Module._load = orig;
        }
        try {
            const provider = new mod.CanvasProvider({ extensionUri: { fsPath: '/ext' }, globalState: { get: () => true } } as any, { getNoteFolders: () => [] });
            await provider.resolveCustomTextEditor(document, panel, {} as any);
            await receive!({ type: 'requestCanvasIcons', requestId: 'r1' });
            let list = posted.filter((m) => m.type === 'canvasIcons').pop();
            expect(list.libraries.map((l: any) => [l.name, l.key])).toEqual([['Azure', h.azure]]);
            expect(raw(iconLibraryStoreFile(h.home)).libraries.map((e: any) => e.path)).toEqual([h.azure]);
            // 置き場を変える（アイコン集の画面・AI — provider と同じ正典の module）: 設定の値は使わない — 置き場の並び・名前。開いているキャンバスには
            // canvasIconsChanged
            const n0 = posted.length;
            // eslint-disable-next-line @typescript-eslint/no-var-requires
            const sameStore: any = require('../../src/shared/icon-library-store');
            expect(sameStore.addIconLibrary(h.aws, { home: h.home, env: {}, name: 'AWS 2025' }).ok).toBe(true);
            expect(posted.slice(n0).map((m) => m.type)).toEqual(['canvasIconsChanged']);
            config = [h.mine];
            await receive!({ type: 'requestCanvasIcons', requestId: 'r2' });
            list = posted.filter((m) => m.type === 'canvasIcons').pop();
            expect(list.libraries.map((l: any) => l.name)).toEqual(['Azure', 'AWS 2025']);
            // Notes の host（notesEditorProvider の platform.getCanvasIconLibraries）と同じ関数
            expect(panelMod.hostIconLibraries().map((e: any) => e.name)).toEqual(['Azure', 'AWS 2025']);
        } finally {
            Object.keys(require.cache).filter((k) => k.includes(`${path.sep}src${path.sep}`)).forEach((k) => { delete require.cache[k]; });
        }
    });
});
