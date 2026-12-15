/**
 * canvas-icon-libraries.spec.ts — キャンバスのアイコン集の host（spec 20261207-1143-canvas-icon-libraries D1〜D5 / IC-AC-1・IC-AC-2）
 *
 * - IC-AC-1: 設定 fractal.canvas.iconLibraries のフォルダの下までたどって .svg / .png を拾い、中のフォルダを分類、ファイル名から名前を作り、
 *   同じ名前の大きさ違いを 1 つにまとめていちばん大きい SVG を使う。拾った一覧は覚えておき、フォルダ（中のフォルダも）の更新時刻が
 *   変わったら作り直す。無い・ファイル・読めないフォルダは見つからない扱い（ほかの集は使える）
 * - IC-AC-2（host の側）: 選んだアイコンを note の images/ に写し（同じ名前は空いた名前・lstat + 'wx'）、label・icon を返す（Notes の
 *   本物の handleNotesMessage・VS Code 単体の本物の CanvasProvider — mock は vscode だけ）。webview から来た値で集の外・一覧に無いものを
 *   読まない。写した画像は Clean Unused Files で使用中に数える（正典 note-references — label・icon つきの image の item）。
 *   モデルの形（label・icon の欄・version 2・検索）もここで確かめる
 * - IC-AC-4（D8）: 同じアイコンを 2 回置くと images/ の写しは 1 つで、2 つの item が同じ src を指す（続けて・同時に置いても）。同じ名前
 *   （とその空いた名前）で中身が違う写し・symlink・フォルダは使い回さず空いた名前で写す。片方の item・canvas を消しても、ほかが使って
 *   いれば画像は残る（Clean Unused Files・canvas の削除の後始末 — 正典 census）
 * webview の側（パレットの「アイコン」・置く・つなぐ・名前）は test/specs/canvas-icons.spec.ts、rc.9 との互換は
 * test/unit/canvas-compat-rc9.spec.ts の IC-AC-2。
 */
import { test, expect } from '@playwright/test';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {
    listCanvasIconLibraries, placeCanvasIcon, resolveIconLibrarySetting, iconNameFromFileName, readCanvasIconThumbs,
    _iconLibraryScanCount, _clearIconLibraryCache, _setIconFsForTest, _iconFsStats, ICON_MAX_BYTES, ICON_SCAN_MAX_DEPTH, ICON_THUMB_MAX_BYTES,
    ICON_THUMBS_MAX_ITEMS, ICON_THUMBS_MAX_TOTAL, ICON_MAX_TOTAL, ICON_MAX_PER_LIBRARY, ICON_MAX_LIBRARIES, ICON_FS_CONCURRENCY,
} from '../../src/shared/canvas-icon-libraries';
import { writeCanvasImageData } from '../../src/shared/notes-canvas-host';

// eslint-disable-next-line @typescript-eslint/no-var-requires
const CM = require('../../src/shared/canvas-model.js');
// eslint-disable-next-line @typescript-eslint/no-var-requires
const core = require('../../src/shared/cleanup-core');

const CAN_CHMOD = process.platform !== 'win32' && typeof process.getuid === 'function' && process.getuid() !== 0;
const svg = (color: string, size = 64) => `<?xml version="1.0" encoding="UTF-8"?>\n<svg width="${size}px" height="${size}px" viewBox="0 0 ${size} ${size}" xmlns="http://www.w3.org/2000/svg"><rect width="${size}" height="${size}" fill="${color}"/></svg>\n`;
const PNG = Buffer.concat([Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex'), Buffer.alloc(16, 1)]);
/** note の外の大事なファイルの見本（中身は画像でない文字 — EXAMPLE のダミー） */
const NOT_AN_IMAGE = 'EXAMPLE dummy secret file (not an image)\n';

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
test.beforeEach(() => { _clearIconLibraryCache(); });
// spec 20261216-0347-icon-library-manager: 本物の CanvasProvider は置き場 ~/.fractal/icon-libraries.json を読む（無ければ設定から移して作る）—
// openStandaloneCanvas は HOME を一時のフォルダにする（ユーザーの ~/.fractal に書かない）。ここで元に戻す
const REAL_HOME = process.env.HOME;
test.afterEach(() => {
    _setIconFsForTest(null);
    if (REAL_HOME === undefined) { delete process.env.HOME; } else { process.env.HOME = REAL_HOME; }
});

/**
 * 集を読む fs の代わり（_setIconFsForTest — ディスクに書かずに大きな集・応答しないドライブを作る）: 絶対パス → 中身。フォルダはパスから作る。
 * calls = 呼ばれた [操作, パス]、hang(op, p) が true の呼び出しは返らない（スリープした NAS・切れた SMB の代わり）
 */
function fakeIconFs(files: Map<string, Buffer>, opts: { hang?: (op: string, p: string) => boolean; calls?: Array<[string, string]> } = {}) {
    const dirs = new Map<string, Set<string>>();
    const addDir = (d: string) => {
        if (dirs.has(d)) { return; }
        dirs.set(d, new Set());
        const parent = path.dirname(d);
        if (parent !== d) { addDir(parent); dirs.get(parent)!.add(path.basename(d)); }
    };
    for (const p of files.keys()) { addDir(path.dirname(p)); dirs.get(path.dirname(p))!.add(path.basename(p)); }
    const T = 1767225600000;
    const statOf = (p: string): fs.Stats => {
        const isDir = dirs.has(p);
        const b = files.get(p);
        if (!isDir && !b) { throw Object.assign(new Error('ENOENT: no such file or directory, ' + p), { code: 'ENOENT' }); }
        return { isDirectory: () => isDir, isFile: () => !isDir, isSymbolicLink: () => false, size: b ? b.length : 0, mtimeMs: T } as unknown as fs.Stats;
    };
    const call = <R>(op: string, p: string, run: () => R): Promise<R> => {
        if (opts.calls) { opts.calls.push([op, p]); }
        if (opts.hang && opts.hang(op, p)) { return new Promise<R>(() => { /* 返らない */ }); }
        try { return Promise.resolve(run()); } catch (e) { return Promise.reject(e); }
    };
    return {
        lstat: (p: string) => call('lstat', p, () => statOf(p)),
        stat: (p: string) => call('stat', p, () => statOf(p)),
        realpath: (p: string) => call('realpath', p, () => { statOf(p); return p; }),
        readdir: (p: string) => call('readdir', p, () => {
            const names = dirs.get(p);
            if (!names) { throw Object.assign(new Error('ENOTDIR: ' + p), { code: 'ENOTDIR' }); }
            return Array.from(names).map((name) => {
                const isDir = dirs.has(path.join(p, name));
                return { name, isDirectory: () => isDir, isFile: () => !isDir, isSymbolicLink: () => false } as unknown as fs.Dirent;
            });
        }),
        open: (p: string) => call('open', p, () => {
            const b = files.get(p);
            if (!b) { throw Object.assign(new Error('ENOENT: ' + p), { code: 'ENOENT' }); }
            return { stat: async () => statOf(p), readFile: async () => b, close: async () => undefined } as unknown as fs.promises.FileHandle;
        }),
    };
}

/** 偽の集: root の下に n 個の SVG（Arch_Icon-<i>_64.svg — 中身は同じ Buffer） */
function fakeLibraryFiles(files: Map<string, Buffer>, root: string, n: number, content: Buffer = Buffer.from(svg('#123456'))): string {
    for (let i = 0; i < n; i++) { files.set(path.join(root, `Arch_Icon-${i}_64.svg`), content); }
    return root;
}

function put(root: string, rel: string, content: string | Buffer): string {
    const abs = path.join(root, ...rel.split('/'));
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content);
    return abs;
}

/** AWS Architecture Icons の asset package と同じ形の集（大きさのフォルダ・SVG と PNG・分類・リソース・明るい / 暗い・拾わないもの） */
function awsLibrary(): string {
    const root = path.join(tmp('icon-lib-aws-'), 'Asset-Package_07312025');
    for (const s of [16, 32, 64]) {
        put(root, `Architecture-Service-Icons_07312025/Arch_Compute/${s}/Arch_Amazon-EC2_${s}.svg`, svg('#ED7100', s));
        put(root, `Architecture-Service-Icons_07312025/Arch_Compute/${s}/Arch_Amazon-EC2_${s}.png`, PNG);
        put(root, `Category-Icons_07312025/Arch-Category_${s}/Arch-Category_Compute_${s}.svg`, svg('#ED7100', s));
    }
    // 以前の asset package の高解像度の PNG（@5x — 名前の印を外して同じアイコンにまとまる。SVG があるので SVG を使う）
    put(root, 'Architecture-Service-Icons_07312025/Arch_Compute/64/Arch_Amazon-EC2_64@5x.png', PNG);
    put(root, 'Architecture-Service-Icons_07312025/Arch_Compute/16/Arch_AWS-Lambda_16.png', PNG);
    put(root, 'Architecture-Service-Icons_07312025/Arch_Compute/48/Arch_AWS-Lambda_48.png', Buffer.concat([PNG, Buffer.alloc(64, 2)]));
    put(root, 'Architecture-Service-Icons_07312025/Arch_Storage/64/Arch_Amazon-Simple-Storage-Service_64.svg', svg('#7AA116'));
    put(root, 'Architecture-Group-Icons_07312025/Virtual-private-cloud-VPC_32.svg', svg('#8C4FFF', 32));
    put(root, 'Resource-Icons_07312025/Res_Compute/Res_Amazon-EC2_Instance_48.svg', svg('#ED7100', 48));
    put(root, 'Resource-Icons_07312025/Res_General-Icons/Res_48_Light/Res_Users_48_Light.svg', svg('#232F3E', 48));
    put(root, 'Resource-Icons_07312025/Res_General-Icons/Res_48_Dark/Res_Users_48_Dark.svg', svg('#FFFFFF', 48));
    // 拾わない: 隠しファイル・__MACOSX・ほかの形式・空のファイル・2MB を超える・symlink（ファイル・フォルダ）
    put(root, '__MACOSX/Architecture-Service-Icons_07312025/._Arch_Amazon-EC2_64.svg', svg('#000'));
    put(root, '.hidden/Secret_64.svg', svg('#000'));
    put(root, '.DS_Store', 'x');
    put(root, 'readme.txt', 'Architecture icons');
    put(root, 'Architecture-Service-Icons_07312025/Arch_Compute/64/preview.jpg', Buffer.from([0xff, 0xd8, 0xff, 0x00]));
    put(root, 'Architecture-Service-Icons_07312025/Arch_Compute/64/Empty_64.svg', '');
    put(root, 'Architecture-Service-Icons_07312025/Arch_Compute/64/Huge_64.svg', '<svg>' + ' '.repeat(ICON_MAX_BYTES) + '</svg>');
    const outside = tmp('icon-lib-outside-');
    put(outside, 'private.txt', NOT_AN_IMAGE);
    put(outside, 'more/Outside-Icon_64.svg', svg('#000'));
    fs.symlinkSync(path.join(outside, 'private.txt'), path.join(root, 'Architecture-Service-Icons_07312025/Arch_Compute/64/Arch_Link_64.svg'));
    fs.symlinkSync(path.join(outside, 'more'), path.join(root, 'Linked-Folder'));
    return root;
}

/** Azure Architecture Icons と同じ形（Icons/<分類>/<番号>-icon-service-<名前>.svg） */
function azureLibrary(): string {
    const root = path.join(tmp('icon-lib-azure-'), 'Azure_Public_Service_Icons');
    put(root, 'Icons/compute/10021-icon-service-Virtual-Machine.svg', svg('#0078D4'));
    put(root, 'Icons/networking/10061-icon-service-Virtual-Networks.svg', svg('#0078D4'));
    return root;
}

/** Google Cloud の形（<製品>/SVG/<名前>-512-color.svg と <製品>/PNG/<名前>-512-color-rgb.png） */
function gcpLibrary(): string {
    const root = path.join(tmp('icon-lib-gcp-'), 'gcp');
    put(root, 'Compute Engine/SVG/ComputeEngine-512-color.svg', svg('#4285F4', 512));
    put(root, 'Compute Engine/PNG/ComputeEngine-512-color-rgb.png', PNG);
    put(root, 'BigQuery/SVG/BigQuery-512-color.svg', svg('#4285F4', 512));
    return root;
}

const pick = (icons: any[]) => icons.map((i) => [i.lib, i.category, i.name, i.path, i.ext]);

test.describe('IC-AC-1 アイコン集を拾う・名前・まとめ・覚えた一覧', () => {
    test('IC-AC-1: フォルダの下までたどって .svg / .png を拾い、中のフォルダを分類にし（大きさ・形式だけのフォルダとすべてに共通の上のフォルダは除く）、名前をファイル名から作って（_・- は空白・末尾の大きさ・Arch_ / Res_ / Azure の番号と icon-service- を外す）同じ名前の大きさ違いを 1 つにまとめ、いちばん大きい SVG を使う。隠しファイル・__MACOSX・ほかの形式・空・2MB を超える・symlink は拾わない', async () => {
        const aws = awsLibrary(), azure = azureLibrary(), gcp = gcpLibrary();
        const r = await listCanvasIconLibraries([aws, azure, gcp]);
        expect(r.libraries).toEqual([
            // 画面の名前: よく知られた配布物のフォルダは AWS・Azure（集の見出し・検索に当たる — 置いたアイコンの icon.library はフォルダの名前のまま）
            { configured: aws, key: aws, name: 'AWS', status: 'ok', count: 8, truncated: false, capped: false },
            { configured: azure, key: azure, name: 'Azure', status: 'ok', count: 2, truncated: false, capped: false },
            { configured: gcp, key: gcp, name: 'gcp', status: 'ok', count: 2, truncated: false, capped: false },
        ]);
        expect(pick(r.icons)).toEqual([
            [0, 'Architecture Group Icons', 'Virtual private cloud VPC', 'Architecture-Group-Icons_07312025/Virtual-private-cloud-VPC_32.svg', 'svg'],
            [0, 'Architecture Service Icons / Compute', 'Amazon EC2', 'Architecture-Service-Icons_07312025/Arch_Compute/64/Arch_Amazon-EC2_64.svg', 'svg'],
            // SVG が無い名前は大きい方の PNG
            [0, 'Architecture Service Icons / Compute', 'AWS Lambda', 'Architecture-Service-Icons_07312025/Arch_Compute/48/Arch_AWS-Lambda_48.png', 'png'],
            [0, 'Architecture Service Icons / Storage', 'Amazon Simple Storage Service', 'Architecture-Service-Icons_07312025/Arch_Storage/64/Arch_Amazon-Simple-Storage-Service_64.svg', 'svg'],
            // 分類のアイコンの大きさのフォルダ（Arch-Category_16 — 大きさを外すと接頭辞だけ）は分類にしない
            [0, 'Category Icons', 'Compute', 'Category-Icons_07312025/Arch-Category_64/Arch-Category_Compute_64.svg', 'svg'],
            [0, 'Resource Icons / Compute', 'Amazon EC2 Instance', 'Resource-Icons_07312025/Res_Compute/Res_Amazon-EC2_Instance_48.svg', 'svg'],
            // 明るい / 暗いは大きさ違いではない（別のアイコン）
            [0, 'Resource Icons / General Icons / Dark', 'Users Dark', 'Resource-Icons_07312025/Res_General-Icons/Res_48_Dark/Res_Users_48_Dark.svg', 'svg'],
            [0, 'Resource Icons / General Icons / Light', 'Users Light', 'Resource-Icons_07312025/Res_General-Icons/Res_48_Light/Res_Users_48_Light.svg', 'svg'],
            // Azure: すべてに共通の Icons/ は分類にしない
            [1, 'compute', 'Virtual Machine', 'Icons/compute/10021-icon-service-Virtual-Machine.svg', 'svg'],
            [1, 'networking', 'Virtual Networks', 'Icons/networking/10061-icon-service-Virtual-Networks.svg', 'svg'],
            // Google Cloud: SVG / PNG のフォルダは分類にせず、大きさ違いと同じくまとめる（SVG を使う）
            [2, 'BigQuery', 'BigQuery', 'BigQuery/SVG/BigQuery-512-color.svg', 'svg'],
            [2, 'Compute Engine', 'ComputeEngine', 'Compute Engine/SVG/ComputeEngine-512-color.svg', 'svg'],
        ]);
        // 名前の作り方（D3）
        expect(iconNameFromFileName('Arch_Amazon-EC2_64.svg')).toEqual({ name: 'Amazon EC2', size: 64 });
        expect(iconNameFromFileName('Res_Amazon-EC2_Instance_48.svg')).toEqual({ name: 'Amazon EC2 Instance', size: 48 });
        expect(iconNameFromFileName('Arch_Amazon-Route-53_64.svg')).toEqual({ name: 'Amazon Route 53', size: 64 });   // 53 は大きさでない
        expect(iconNameFromFileName('10021-icon-service-Virtual-Machine.svg')).toEqual({ name: 'Virtual Machine', size: 0 });
        expect(iconNameFromFileName('BigQuery-512-color-rgb.png')).toEqual({ name: 'BigQuery', size: 512 });
        expect(iconNameFromFileName('icon_32@2x.png')).toEqual({ name: 'icon', size: 64 });
        // 以前の AWS の asset package の PNG（@5x）・@1.5x も大きさの印（名前に残さない — SVG・ほかの大きさとまとまる）
        expect(iconNameFromFileName('Arch_Amazon-EC2_64@5x.png')).toEqual({ name: 'Amazon EC2', size: 320 });
        expect(iconNameFromFileName('Res_Amazon-EC2_Instance_48@1.5x.png')).toEqual({ name: 'Amazon EC2 Instance', size: 72 });
        expect(iconNameFromFileName('Archive-Storage.svg')).toEqual({ name: 'Archive Storage', size: 0 });   // Arch_ の接頭辞ではない
        expect(iconNameFromFileName('64.svg')).toEqual({ name: '64', size: 64 });   // 外すと空になる名前はそのまま
        // 集のフォルダは読むだけ（何も書かない — symlink の先にも）
        expect(fs.readdirSync(aws).sort()).toEqual(['.DS_Store', '.hidden', 'Architecture-Group-Icons_07312025', 'Architecture-Service-Icons_07312025',
            'Category-Icons_07312025', 'Linked-Folder', 'Resource-Icons_07312025', '__MACOSX', 'readme.txt']);
    });

    test('IC-AC-1: 拾った一覧は覚えておき、フォルダが変わらなければ読み直さない（数千件でも 2 回目は 100ms 以内）。中のフォルダの更新時刻が変わったら作り直し、足したアイコンが出て消したものは消える。設定から外した集の覚えた一覧は捨てる', async () => {
        const root = path.join(tmp('icon-lib-many-'), 'Many');
        for (let c = 0; c < 40; c++) {
            for (let i = 0; i < 75; i++) { put(root, `Arch_Cat${c}/64/Arch_Service-${c}-${i}_64.svg`, svg('#123456')); }
        }
        const n0 = _iconLibraryScanCount();
        const first = await listCanvasIconLibraries([root]);
        expect(first.libraries[0]).toMatchObject({ status: 'ok', count: 3000, truncated: false });
        expect(_iconLibraryScanCount()).toBe(n0 + 1);
        const t0 = Date.now();
        const second = await listCanvasIconLibraries([root]);
        const took = Date.now() - t0;
        expect(_iconLibraryScanCount(), '変わっていないフォルダは読み直さない').toBe(n0 + 1);
        expect(took).toBeLessThan(100);
        expect(second.icons).toEqual(first.icons);
        // 中のフォルダにアイコンを足す（そのフォルダの更新時刻が変わる）→ 作り直す
        const dir = path.join(root, 'Arch_Cat7', '64');
        put(root, 'Arch_Cat7/64/Arch_Amazon-EKS_64.svg', svg('#ED7100'));
        fs.utimesSync(dir, new Date(), new Date(Date.now() + 5000));
        const third = await listCanvasIconLibraries([root]);
        expect(_iconLibraryScanCount()).toBe(n0 + 2);
        expect(third.icons.find((i) => i.name === 'Amazon EKS')).toMatchObject({ category: 'Cat7', path: 'Arch_Cat7/64/Arch_Amazon-EKS_64.svg' });
        // 消す → 作り直す（消したものは出ない）
        fs.rmSync(path.join(dir, 'Arch_Amazon-EKS_64.svg'));
        fs.utimesSync(dir, new Date(), new Date(Date.now() + 10000));
        const fourth = await listCanvasIconLibraries([root]);
        expect(_iconLibraryScanCount()).toBe(n0 + 3);
        expect(fourth.icons.some((i) => i.name === 'Amazon EKS')).toBe(false);
        expect(fourth.icons).toHaveLength(3000);
        // 集のフォルダそのものの更新時刻（直下に分類を足した）でも作り直す
        put(root, 'Arch_New/Arch_Brand-New_64.svg', svg('#ED7100'));
        fs.utimesSync(root, new Date(), new Date(Date.now() + 15000));
        expect((await listCanvasIconLibraries([root])).icons.some((i) => i.name === 'Brand New')).toBe(true);
        expect(_iconLibraryScanCount()).toBe(n0 + 4);
        // 設定から外した集は捨てる（戻したら読み直す）
        await listCanvasIconLibraries([]);
        await listCanvasIconLibraries([root]);
        expect(_iconLibraryScanCount()).toBe(n0 + 5);
    });

    test('IC-AC-1: 無い・ファイル・読めないフォルダ・絶対パスでない設定の集は見つからない扱い（status — ほかの集は使える）。~ はホームに展開し、同じフォルダは 1 回、文字でない値は数えない。深すぎるフォルダは途中まで（truncated）', async () => {
        const aws = awsLibrary();
        const base = tmp('icon-lib-bad-');
        const file = put(base, 'not-a-folder.svg', svg('#000'));
        const locked = path.join(base, 'locked');
        put(locked, 'Arch_Secret_64.svg', svg('#000'));
        if (CAN_CHMOD) { fs.chmodSync(locked, 0o000); }
        const home = path.dirname(aws);
        const deep = path.join(base, 'deep');
        put(deep, Array.from({ length: ICON_SCAN_MAX_DEPTH + 2 }, (_, i) => `d${i}`).join('/') + '/Arch_Deep_64.svg', svg('#000'));
        put(deep, 'd0/Arch_Shallow_64.svg', svg('#000'));
        const setting = [path.join(base, 'missing'), file, locked, 'relative/icons', `~/${path.basename(aws)}`, aws, `${aws}/`, 42, '', deep];
        expect(resolveIconLibrarySetting(setting, home).map((r) => r.key)).toEqual([path.join(base, 'missing'), file, locked, '', aws, deep]);
        const r = await listCanvasIconLibraries(setting, { homeDir: home });
        try {
            expect(r.libraries.map((l) => [l.configured, l.status])).toEqual([
                [path.join(base, 'missing'), 'missing'],
                [file, 'not-folder'],
                [locked, CAN_CHMOD ? 'unreadable' : 'ok'],
                ['relative/icons', 'invalid'],
                [`~/${path.basename(aws)}`, 'ok'],
                [deep, 'ok'],
            ]);
            // ほかの集は使える
            expect(r.icons.filter((i) => i.lib === 4)).toHaveLength(8);
            // 深すぎる所のアイコンは拾わない（拾った分だけ出す）
            expect(r.libraries[5]).toMatchObject({ count: 1, truncated: true });
            expect(r.icons.filter((i) => i.lib === 5).map((i) => i.name)).toEqual(['Shallow']);
            // 見本の画像も見つかる集のものだけ（見つからない集・絶対パスでない設定の集は url ''）
            const thumbs = await readCanvasIconThumbs(setting, [
                { library: aws, path: 'Architecture-Group-Icons_07312025/Virtual-private-cloud-VPC_32.svg' },
                { library: path.join(base, 'missing'), path: 'Arch_Secret_64.svg' },
                { library: locked, path: 'Arch_Secret_64.svg' },
                { library: '', path: 'x.svg' },
            ], { homeDir: home });
            expect(thumbs.map((t) => t.url.slice(0, 26))).toEqual(['data:image/svg+xml;base64,', '', CAN_CHMOD ? '' : 'data:image/svg+xml;base64,', '']);
        } finally {
            if (CAN_CHMOD) { fs.chmodSync(locked, 0o755); }
        }
    });

    test('IC-AC-1: placeCanvasIcon は今の設定の集だけを読む（設定から外した集の key は not-found — 覚えた一覧があっても）', async () => {
        const aws = awsLibrary();
        const note = tmp('icon-unset-');
        const images = path.join(note, 'images');
        const target = { canvasPath: path.join(note, 'c.canvas'), imageDir: images };
        expect(await placeCanvasIcon([aws], { library: aws, path: EC2 }, target)).toMatchObject({ src: 'images/Arch_Amazon-EC2_64.svg' });
        expect(await placeCanvasIcon([], { library: aws, path: EC2 }, target)).toEqual({ error: 'not-found' });
        expect(fs.readdirSync(images)).toEqual(['Arch_Amazon-EC2_64.svg']);
    });

    test('IC-AC-1: 深さの上限を超えるフォルダは、そこだけ拾わずに続ける — 同じ深さのほかのフォルダ・後に読むフォルダのアイコンも出し、読んだフォルダの更新時刻で作り直す（truncated は付ける）', async () => {
        const root = path.join(tmp('icon-lib-depth-'), 'Deep');
        // 深さ ICON_SCAN_MAX_DEPTH のフォルダが 2 つ（名前の順で先の A はさらに深いフォルダを持つ）と、浅いフォルダ
        const mid = Array.from({ length: ICON_SCAN_MAX_DEPTH - 1 }, (_, i) => `l${i + 1}`).join('/');
        put(root, `${mid}/A/tooDeep/Arch_Hidden_64.svg`, svg('#000'));
        put(root, `${mid}/A/Arch_At-Limit-A_64.svg`, svg('#000'));
        put(root, `${mid}/B/Arch_At-Limit-B_64.svg`, svg('#000'));
        put(root, 'z-last/Arch_Shallow-After_64.svg', svg('#000'));
        const r = await listCanvasIconLibraries([root]);
        expect(r.libraries[0]).toMatchObject({ status: 'ok', truncated: true });
        expect(r.icons.map((i) => i.name).sort()).toEqual(['At Limit A', 'At Limit B', 'Shallow After']);
        // 上限の深さのフォルダ（B）も読んだフォルダに入る — 足したアイコンを拾い直す
        const b = path.join(root, ...mid.split('/'), 'B');
        put(root, `${mid}/B/Arch_Added-Later_64.svg`, svg('#000'));
        fs.utimesSync(b, new Date(), new Date(Date.now() + 5000));
        expect((await listCanvasIconLibraries([root])).icons.some((i) => i.name === 'Added Later')).toBe(true);
    });

    test('IC-AC-1: 送るアイコンの合計の上限（ICON_MAX_TOTAL）に達した集は capped（一部だけ・1 つも送らない — 空の集・その集の上限の truncated と分ける）。ICON_MAX_LIBRARIES を超えた設定の集は読まずに omittedLibraries で数を返す', async () => {
        const files = new Map<string, Buffer>();
        const libA = fakeLibraryFiles(files, '/fake-icons/libA', ICON_MAX_PER_LIBRARY + 500);   // その集の上限で一部だけ（truncated）
        const libB = fakeLibraryFiles(files, '/fake-icons/libB', ICON_MAX_TOTAL - ICON_MAX_PER_LIBRARY - 10);
        const libC = fakeLibraryFiles(files, '/fake-icons/libC', 50);   // 合計の上限で 10 だけ
        const libD = fakeLibraryFiles(files, '/fake-icons/libD', 5);    // 合計の上限で 1 つも送らない（空の集ではない）
        const empty = '/fake-icons/libEmpty';
        files.set(path.join(empty, 'readme.txt'), Buffer.from('no icons'));
        _setIconFsForTest({ fs: fakeIconFs(files) });
        const extra = Array.from({ length: ICON_MAX_LIBRARIES - 2 }, (_, i) => `/fake-icons/none-${i}`);   // 無い集（数に入る）
        const r = await listCanvasIconLibraries([libA, libB, libC, libD, empty, ...extra]);
        expect(r.icons).toHaveLength(ICON_MAX_TOTAL);
        expect(r.libraries).toHaveLength(ICON_MAX_LIBRARIES);
        expect(r.omittedLibraries).toBe(3);
        expect(r.libraries.slice(0, 5).map((l) => [l.key, l.status, l.count, l.truncated, l.capped])).toEqual([
            [libA, 'ok', ICON_MAX_PER_LIBRARY, true, false],
            [libB, 'ok', ICON_MAX_TOTAL - ICON_MAX_PER_LIBRARY - 10, false, false],
            [libC, 'ok', 10, false, true],
            [libD, 'ok', 0, false, true],
            [empty, 'ok', 0, false, false],
        ]);
        expect(r.libraries[5]).toMatchObject({ status: 'missing', capped: false });
        // 同じフォルダ・空の行・文字でない値は数に入れない
        expect((await listCanvasIconLibraries([libA, libA, '', 42, libB])).omittedLibraries).toBe(0);
    });

    test('IC-AC-1: 集を読む fs の呼び出しは同時に ICON_FS_CONCURRENCY 件まで。同じ集の確かめ（realpath・更新時刻・拾い直し）は重なっても 1 本にまとめる', async () => {
        const files = new Map<string, Buffer>();
        const lib = '/fake-icons/many';
        for (let d = 0; d < 10; d++) { fakeLibraryFiles(files, path.join(lib, `Arch_Cat${d}`), 40); }
        const calls: Array<[string, string]> = [];
        _setIconFsForTest({ fs: fakeIconFs(files, { calls }) });
        _iconFsStats(true);
        const first = path.join('Arch_Cat3', 'Arch_Icon-7_64.svg');
        const results = await Promise.all([
            listCanvasIconLibraries([lib]),
            listCanvasIconLibraries([lib]),
            readCanvasIconThumbs([lib], [{ library: lib, path: first }]),
            placeCanvasIcon([lib], { library: lib, path: 'no/such.svg' }, { canvasPath: '/fake-note/c.canvas', imageDir: '/fake-note/images' }),
        ]);
        expect((results[0] as any).icons).toHaveLength(400);
        expect((results[1] as any).icons).toHaveLength(400);
        expect((results[2] as any)[0].url.slice(0, 26)).toBe('data:image/svg+xml;base64,');
        const stats = _iconFsStats();
        expect(stats.maxActive, '同時に出した fs の呼び出し').toBeLessThanOrEqual(ICON_FS_CONCURRENCY);
        expect(stats.calls).toBeGreaterThan(400);
        expect(calls.filter(([op, p]) => op === 'realpath' && p === lib), '集の確かめは 1 本').toHaveLength(1);
        expect(calls.filter(([op, p]) => op === 'readdir' && p === lib), 'たどるのも 1 回').toHaveLength(1);
    });

    test('IC-AC-1: 応答しない集（スリープした NAS・切れた SMB）は待ち時間の上限で unreadable にし（ほかの集は使える）、しばらく確かめ直さない（待たせない・新しい呼び出しを積まない）。間が過ぎたら確かめ直す', async () => {
        const files = new Map<string, Buffer>();
        const hung = fakeLibraryFiles(files, '/fake-icons/nas', 3);
        const ok = fakeLibraryFiles(files, '/fake-icons/local', 2);
        const calls: Array<[string, string]> = [];
        const state = { hang: true };
        const fake = fakeIconFs(files, { calls, hang: (op, p) => state.hang && op === 'lstat' && p.startsWith(hung) });
        _setIconFsForTest({ fs: fake, timeoutMs: 150, backoffMs: 60000 });
        const t0 = Date.now();
        const r = await listCanvasIconLibraries([hung, ok]);
        expect(Date.now() - t0).toBeLessThan(2000);
        expect(r.libraries.map((l) => [l.key, l.status, l.count])).toEqual([[hung, 'unreadable', 0], [ok, 'ok', 2]]);
        // 確かめ直さない間: すぐ unreadable（応答しない集へは呼び出しを出さない）。見本・置くも待たない
        const before = calls.filter(([, p]) => p.startsWith(hung)).length;
        const t1 = Date.now();
        const again = await listCanvasIconLibraries([hung, ok]);
        const thumbs = await readCanvasIconThumbs([hung], [{ library: hung, path: 'Arch_Icon-0_64.svg' }]);
        const placed = await placeCanvasIcon([hung], { library: hung, path: 'Arch_Icon-0_64.svg' }, { canvasPath: '/fake-note/c.canvas', imageDir: '/fake-note/images' });
        expect(Date.now() - t1).toBeLessThan(100);
        expect(again.libraries[0].status).toBe('unreadable');
        expect(thumbs[0].url).toBe('');
        expect(placed).toEqual({ error: 'not-found' });
        expect(calls.filter(([, p]) => p.startsWith(hung)).length).toBe(before);
        // 間が過ぎた（ここでは印を捨てる）・応答するようになった: 確かめ直して使える
        state.hang = false;
        _setIconFsForTest({ fs: fake, timeoutMs: 150, backoffMs: 60000 });
        expect((await listCanvasIconLibraries([hung, ok])).libraries.map((l) => l.status)).toEqual(['ok', 'ok']);
    });
});

// ── IC-AC-2: Notes の host（本物の NotesFileManager + handleNotesMessage — mock は vscode だけ）──

function loadNotesHost(): any {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const Module = require('module'); const o = Module._load;
    Module._load = function (r: string) {
        if (r === 'vscode') { return { workspace: { getConfiguration: () => ({ get: () => undefined }), fs: { delete: async () => { throw new Error('use trashImpl'); } } }, Uri: { file: (p: string) => ({ fsPath: p }), joinPath: () => ({}) }, commands: { executeCommand: () => {} }, window: { showErrorMessage: () => {}, showInformationMessage: () => {}, showWarningMessage: async () => undefined }, env: {}, ViewColumn: {}, EventEmitter: class {} }; }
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
const NH = loadNotesHost();

/** note に canvas を 1 枚。設定のアイコン集・webview の URL の基点（足したフォルダを記録）・本物の handleNotesMessage に送る口 */
function setupNote(prefix: string, libraries: unknown) {
    const note = tmp(prefix);
    const fm = new NH.NotesFileManager(note);
    fm.loadStructure();
    const cv: string = fm.createCanvasFile('構成図', null, null);
    const posted: any[] = [];
    const errors: string[] = [];
    let settingsOpened = 0;
    const state = { libraries };
    const sender = { postMessage: (m: unknown) => { posted.push(JSON.parse(JSON.stringify(m))); } };
    const platform: any = {
        getAllNoteFolders: () => [note],
        showErrorMessage: (t: string) => { errors.push(t); },
        showInformationMessage: () => { /* noop */ },
        getCanvasIconLibraries: () => state.libraries,
        // spec 20261216-0347-icon-library-manager D6: 「アイコン集を足す…」「管理…」（前は openCanvasIconSettings — 設定を開く）
        openCanvasIconManager: () => { settingsOpened++; },
    };
    const send = (msg: any) => NH.mh.handleNotesMessage(msg, fm, sender, platform);
    const reply = (type: string, requestId?: string) => posted.filter((m) => m.type === type && (requestId === undefined || m.requestId === requestId)).pop();
    return { note, fm, cv, posted, errors, state, send, reply, settingsOpened: () => settingsOpened };
}

/**
 * VS Code 単体の canvas を本物の CanvasProvider で 1 枚開く（mock は vscode だけ — 設定 fractal.canvas.iconLibraries = libraries）。
 * receive = webview → host の message・posted = host → webview の message・configChanged = 設定が変わった知らせ
 */
async function openStandaloneCanvas(prefix: string, libraries: string[]) {
    // spec 20261216-0347-icon-library-manager: 集の並びは置き場（HOME の下 — 無ければ設定 libraries から 1 回だけ移す）。試験ごとに新しい一時の HOME
    // （afterEach が元に戻す — ユーザーの ~/.fractal・settings.json を読み書きしない）
    process.env.HOME = tmp('icon-home-');
    const dir = tmp(prefix);
    const canvasPath = path.join(dir, 'board.canvas');
    const v0 = CM.serializeCanvas(CM.createCanvas({ id: 'board', title: 'board' }));
    fs.writeFileSync(canvasPath, v0);
    const posted: any[] = [];
    const commands: any[][] = [];
    const shownErrors: string[] = [];
    let receive: ((m: any) => Promise<void> | void) | null = null;
    let configChanged: ((e: { affectsConfiguration(s: string): boolean }) => void) | null = null;
    const uriOf = (p: string) => ({ fsPath: p, scheme: 'file', toString: () => 'file://' + p });
    const vscodeNs: any = {
        Uri: { file: (p: string) => uriOf(p), joinPath: (b: any, ...parts: string[]) => uriOf(path.join(b.fsPath, ...parts)), parse: (s: string) => ({ toString: () => s }) },
        Range: class { constructor(..._a: unknown[]) { /* noop */ } },
        WorkspaceEdit: class { replace() { /* noop */ } },
        RelativePattern: class { constructor(..._a: unknown[]) { /* noop */ } },
        workspace: {
            getConfiguration: () => ({ get: (k: string, d: unknown) => (k === 'canvas.iconLibraries' ? libraries : d) }),
            applyEdit: async () => true,
            onDidChangeTextDocument: () => ({ dispose: () => { /* noop */ } }),
            onDidChangeConfiguration: (h: any) => { configChanged = h; return { dispose: () => { /* noop */ } }; },
            createFileSystemWatcher: () => ({ onDidChange: () => ({ dispose: () => { /* noop */ } }), dispose: () => { /* noop */ } }),
            fs: { readFile: async () => new TextEncoder().encode(v0) },
        },
        window: { showErrorMessage: (m: string) => { shownErrors.push(m); return undefined; }, showWarningMessage: () => undefined, showInformationMessage: () => undefined },
        commands: { executeCommand: async (...a: any[]) => { commands.push(a); } },
        env: { language: 'en', openExternal: async () => true },
        ViewColumn: {},
        EventEmitter: class { event = () => ({ dispose: () => { /* noop */ } }); fire() { /* noop */ } },
    };
    const webview: any = {
        html: '', options: {}, cspSource: 'vscode-resource:',
        asWebviewUri: (u: any) => ({ toString: () => 'vscode-resource:' + u.fsPath }),
        postMessage: (m: any) => { posted.push(JSON.parse(JSON.stringify(m))); return Promise.resolve(true); },
        onDidReceiveMessage: (h: any) => { receive = h; return { dispose: () => { /* noop */ } }; },
    };
    const panel: any = { webview, active: true, visible: true, onDidChangeViewState: () => ({ dispose: () => { /* noop */ } }), onDidDispose: () => ({ dispose: () => { /* noop */ } }) };
    const document: any = { uri: uriOf(canvasPath), getText: () => v0, lineCount: 1, positionAt: (n: number) => ({ offset: n }), isDirty: false, save: async () => true };
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const Module = require('module'); const orig = Module._load;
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
    await provider.resolveCustomTextEditor(document, panel, {} as any);
    return {
        dir, canvasPath, posted, commands, shownErrors, webview,
        receive: (m: any) => receive!(m),
        configChanged: (e: { affectsConfiguration(s: string): boolean }) => configChanged!(e),
    };
}

/** 集のフォルダの中身（相対パス → 中身の 16 進の先頭と大きさ・symlink の先 — 写しても変わらないことを見る） */
function snapshot(root: string): Record<string, string> {
    const out: Record<string, string> = {};
    const walk = (d: string) => {
        for (const e of fs.readdirSync(d, { withFileTypes: true })) {
            const abs = path.join(d, e.name);
            const rel = path.relative(root, abs);
            if (e.isSymbolicLink()) { out[rel] = 'link:' + fs.readlinkSync(abs); }
            else if (e.isDirectory()) { walk(abs); }
            else { out[rel] = fs.readFileSync(abs).toString('hex').slice(0, 64) + ':' + fs.statSync(abs).size; }
        }
    };
    walk(root);
    return out;
}

const EC2 = 'Architecture-Service-Icons_07312025/Arch_Compute/64/Arch_Amazon-EC2_64.svg';
const S3 = 'Architecture-Service-Icons_07312025/Arch_Storage/64/Arch_Amazon-Simple-Storage-Service_64.svg';

test.describe('IC-AC-2 host: 選んだアイコンを images/ に写す', () => {
    test('IC-AC-2: Notes の host — アイコンの一覧と見本の画像（host が読んだ data URL — 一覧にあるものだけ）を返し、選んだアイコンを note の images/ に写して label・icon を返す（同じ名前で中身が違う写し・壊れた symlink の名前は避けて空いた名前 — 上書きしない。中身が同じ写しの使い回しは D8）。集のフォルダは変えない', async () => {
        const aws = awsLibrary();
        const e = setupNote('icon-note-', [aws]);
        await e.send({ type: 'notesCanvasIcons', filePath: e.cv, requestId: 'r1' });
        const list = e.reply('canvasIcons', 'r1');
        expect(list.filePath).toBe(e.cv);
        expect(list.libraries).toEqual([{ configured: aws, key: aws, name: 'AWS', status: 'ok', count: 8, truncated: false, capped: false }]);
        expect(list.omittedLibraries).toBe(0);
        const ec2 = list.icons.find((i: any) => i.name === 'Amazon EC2');
        expect(ec2).toEqual({ lib: 0, path: EC2, name: 'Amazon EC2', category: 'Architecture Service Icons / Compute', ext: 'svg' });
        // 見本の画像: host が読んで data URL で返す（集のフォルダを webview に読ませない — 頼んだ並びのまま。一覧に無いもの・集の外・
        // symlink は ''）
        const LAMBDA = 'Architecture-Service-Icons_07312025/Arch_Compute/48/Arch_AWS-Lambda_48.png';
        await e.send({ type: 'notesCanvasIconThumbs', filePath: e.cv, requestId: 't1', items: [
            { library: aws, path: EC2 }, { library: aws, path: LAMBDA }, { library: aws, path: 'readme.txt' }, { library: aws, path: '../../etc/hosts' },
            { library: aws, path: 'Architecture-Service-Icons_07312025/Arch_Compute/64/Arch_Link_64.svg' }, { library: '/elsewhere', path: EC2 }, 'junk',
        ] });
        const thumbs = e.reply('canvasIconThumbs', 't1');
        expect(thumbs.filePath).toBe(e.cv);
        expect(thumbs.thumbs).toEqual([
            { library: aws, path: EC2, url: 'data:image/svg+xml;base64,' + fs.readFileSync(path.join(aws, ...EC2.split('/'))).toString('base64') },
            { library: aws, path: LAMBDA, url: 'data:image/png;base64,' + fs.readFileSync(path.join(aws, ...LAMBDA.split('/'))).toString('base64') },
            { library: aws, path: 'readme.txt', url: '' },
            { library: aws, path: '../../etc/hosts', url: '' },
            { library: aws, path: 'Architecture-Service-Icons_07312025/Arch_Compute/64/Arch_Link_64.svg', url: '' },
            { library: '/elsewhere', path: EC2, url: '' },
            { library: '', path: '', url: '' },
        ]);
        const before = snapshot(aws);
        // 置く: note の images/ へ元の名前で写す
        await e.send({ type: 'notesPlaceCanvasIcon', filePath: e.cv, requestId: 'p1', library: aws, path: EC2 });
        expect(e.reply('canvasIconPlaced', 'p1')).toEqual({
            type: 'canvasIconPlaced', filePath: e.cv, requestId: 'p1',
            src: 'images/Arch_Amazon-EC2_64.svg', label: 'Amazon EC2', icon: { library: 'Asset-Package_07312025', path: EC2 },
        });
        const copied = path.join(e.note, 'images', 'Arch_Amazon-EC2_64.svg');
        expect(fs.readFileSync(copied, 'utf8')).toBe(fs.readFileSync(path.join(aws, ...EC2.split('/')), 'utf8'));
        // 同じ名前で中身が違う写し（書き換えた写し — 色を変えたなど）があれば、もう 1 つは空いた名前（前のものはそのまま — 上書きしない。
        // 中身が同じなら使い回す — D8 / IC-AC-4）
        const edited = Buffer.from(svg('#000000'));
        fs.writeFileSync(copied, edited);
        await e.send({ type: 'notesPlaceCanvasIcon', filePath: e.cv, requestId: 'p2', library: aws, path: EC2 });
        expect(e.reply('canvasIconPlaced', 'p2')).toMatchObject({ src: 'images/Arch_Amazon-EC2_64-1.svg', label: 'Amazon EC2' });
        expect(fs.readFileSync(copied)).toEqual(edited);
        // 壊れた symlink の名前も使われている（先をたどって書かない — lstat + 'wx'）。-1 も書き換えておく（使い回さずに次の空いた名前を探す）
        fs.writeFileSync(path.join(e.note, 'images', 'Arch_Amazon-EC2_64-1.svg'), edited);
        fs.symlinkSync(path.join(e.note, 'no-such-target.svg'), path.join(e.note, 'images', 'Arch_Amazon-EC2_64-2.svg'));
        await e.send({ type: 'notesPlaceCanvasIcon', filePath: e.cv, requestId: 'p3', library: aws, path: EC2 });
        expect(e.reply('canvasIconPlaced', 'p3')).toMatchObject({ src: 'images/Arch_Amazon-EC2_64-3.svg' });
        expect(fs.existsSync(path.join(e.note, 'no-such-target.svg'))).toBe(false);
        // PNG のアイコンも
        await e.send({ type: 'notesPlaceCanvasIcon', filePath: e.cv, requestId: 'p4', library: aws, path: 'Architecture-Service-Icons_07312025/Arch_Compute/48/Arch_AWS-Lambda_48.png' });
        expect(e.reply('canvasIconPlaced', 'p4')).toMatchObject({ src: 'images/Arch_AWS-Lambda_48.png', label: 'AWS Lambda' });
        expect(fs.readdirSync(path.join(e.note, 'images')).sort()).toEqual(['Arch_AWS-Lambda_48.png', 'Arch_Amazon-EC2_64-1.svg', 'Arch_Amazon-EC2_64-2.svg', 'Arch_Amazon-EC2_64-3.svg', 'Arch_Amazon-EC2_64.svg']);
        // 集のフォルダは読むだけ
        expect(snapshot(aws)).toEqual(before);
        expect(e.errors).toEqual([]);
        // 「アイコン集を足す…」「管理…」は platform へ（spec 20261216-0347-icon-library-manager D6 — 前は notesOpenCanvasIconSettings の「設定を開く」）
        await e.send({ type: 'notesOpenCanvasIconManager' });
        expect(e.settingsOpened()).toBe(1);
    });

    test('IC-AC-2: webview から来た値で読まない — 今の設定に無い集・集の外（`..`・絶対パス）・一覧に無いファイル・拾った後に symlink に差し替えたもの・2MB を超えたもの・中身が SVG / PNG でないもの・note に無い canvas は写さない', async () => {
        const aws = awsLibrary();
        const other = azureLibrary();
        const e = setupNote('icon-note-refuse-', [aws]);
        // 下で symlink に差し替えたフォルダの更新時刻を元へ戻せるよう、拾う前に切りのよい時刻にしておく
        const s3abs = path.join(aws, ...S3.split('/'));
        const s3dir = path.dirname(s3abs);
        const T = new Date('2026-01-02T03:04:05Z');
        fs.utimesSync(s3dir, T, T);
        await e.send({ type: 'notesCanvasIcons', filePath: e.cv, requestId: 'r1' });
        const tries: Array<[string, unknown, unknown, string]> = [
            ['設定に無い集', other, 'Icons/compute/10021-icon-service-Virtual-Machine.svg', 'not-found'],
            ['集の外（..）', aws, '../../../etc/hosts', 'not-found'],
            ['絶対パス', aws, '/etc/hosts', 'not-found'],
            ['一覧に無い（拾わない形式）', aws, 'readme.txt', 'not-found'],
            ['一覧に無い（まとめた小さい方）', aws, 'Architecture-Service-Icons_07312025/Arch_Compute/16/Arch_Amazon-EC2_16.svg', 'not-found'],
            ['一覧に無い（symlink）', aws, 'Architecture-Service-Icons_07312025/Arch_Compute/64/Arch_Link_64.svg', 'not-found'],
            ['一覧に無い（__MACOSX）', aws, '__MACOSX/Architecture-Service-Icons_07312025/._Arch_Amazon-EC2_64.svg', 'not-found'],
            ['文字でない path', aws, 42, 'not-found'],
            ['文字でない集', 42, EC2, 'not-found'],
        ];
        for (const [i, [what, library, p, err]] of tries.entries()) {
            await e.send({ type: 'notesPlaceCanvasIcon', filePath: e.cv, requestId: 'x' + i, library, path: p });
            expect(e.reply('canvasIconPlaced', 'x' + i), what).toMatchObject({ error: err });
        }
        // 拾った後にその場で書き換えた（フォルダの更新時刻は変わらない — 覚えた一覧のまま）: 2MB を超えた・中身が SVG でない
        const scans = _iconLibraryScanCount();
        const s3copy = fs.readFileSync(s3abs);
        fs.writeFileSync(s3abs, Buffer.concat([s3copy, Buffer.alloc(ICON_MAX_BYTES, 0x20)]));
        await e.send({ type: 'notesPlaceCanvasIcon', filePath: e.cv, requestId: 'y1', library: aws, path: S3 });
        expect(e.reply('canvasIconPlaced', 'y1')).toMatchObject({ error: 'too-large' });
        fs.writeFileSync(s3abs, 'not an svg at all');
        await e.send({ type: 'notesPlaceCanvasIcon', filePath: e.cv, requestId: 'y2', library: aws, path: S3 });
        expect(e.reply('canvasIconPlaced', 'y2')).toMatchObject({ error: 'not-image' });
        // 確かめた後に symlink（先は note の外の大事なファイル）へ差し替えた: フォルダの更新時刻を元に戻しても（覚えた一覧のまま — 拾い直して
        // いない）写さない（写す直前の lstat・O_NOFOLLOW）
        const privateFile = put(tmp('icon-private-'), 'private.txt', NOT_AN_IMAGE);
        fs.rmSync(s3abs);
        fs.symlinkSync(privateFile, s3abs);
        fs.utimesSync(s3dir, T, T);
        await e.send({ type: 'notesPlaceCanvasIcon', filePath: e.cv, requestId: 'y3', library: aws, path: S3 });
        expect(e.reply('canvasIconPlaced', 'y3')).toMatchObject({ error: 'not-found' });
        expect(_iconLibraryScanCount(), '覚えた一覧のまま（拾い直していない）').toBe(scans);
        // 更新時刻が変われば拾い直す（symlink は一覧に入らない）
        fs.utimesSync(s3dir, new Date(), new Date(Date.now() + 5000));
        await e.send({ type: 'notesPlaceCanvasIcon', filePath: e.cv, requestId: 'y4', library: aws, path: S3 });
        expect(e.reply('canvasIconPlaced', 'y4')).toMatchObject({ error: 'not-found' });
        await e.send({ type: 'notesCanvasIcons', filePath: e.cv, requestId: 'r2' });
        expect(e.reply('canvasIcons', 'r2').icons.some((i: any) => i.path === S3)).toBe(false);
        // note に無い canvas（台帳にも直下にも無い）: 写さずに知らせる
        await e.send({ type: 'notesPlaceCanvasIcon', filePath: path.join(e.note, 'nope.canvas'), requestId: 'z1', library: aws, path: EC2 });
        expect(e.reply('canvasIconPlaced', 'z1')).toMatchObject({ error: 'not-registered' });
        expect(e.errors.length).toBe(1);
        // どれも images/ に何も書いていない
        expect(fs.existsSync(path.join(e.note, 'images')) ? fs.readdirSync(path.join(e.note, 'images')) : []).toEqual([]);
    });

    test('IC-AC-2: 見本の画像の上限 — ICON_THUMB_MAX_BYTES を超えるアイコンは見本を出さない（url が空・置くことはできる）、中身が拡張子と違う形のものも出さない、一度に読むのは ICON_THUMBS_MAX_ITEMS まで（並びは頼んだまま）', async () => {
        const root = path.join(tmp('icon-lib-thumbs-'), 'Big');
        const bigSvg = '<svg xmlns="http://www.w3.org/2000/svg">' + '<!-- pad -->'.repeat(Math.ceil(ICON_THUMB_MAX_BYTES / 10)) + '</svg>';
        put(root, 'Arch_Big_64.svg', bigSvg);
        put(root, 'Arch_Fake_64.png', svg('#000'));   // 拡張子は PNG・中身は SVG
        put(root, 'Arch_Small_64.svg', svg('#ED7100'));
        expect(Buffer.byteLength(bigSvg)).toBeGreaterThan(ICON_THUMB_MAX_BYTES);
        const thumbs = await readCanvasIconThumbs([root], [
            { library: root, path: 'Arch_Big_64.svg' }, { library: root, path: 'Arch_Fake_64.png' }, { library: root, path: 'Arch_Small_64.svg' },
        ]);
        expect(thumbs.map((t) => [t.path, t.url.slice(0, 26)])).toEqual([['Arch_Big_64.svg', ''], ['Arch_Fake_64.png', ''], ['Arch_Small_64.svg', 'data:image/svg+xml;base64,']]);
        // 大きい（見本の上限を超える・2MB 以下の）アイコンも置ける。中身が違う形のものは置かない
        const note = tmp('icon-thumbs-note-');
        const target = { canvasPath: path.join(note, 'c.canvas'), imageDir: path.join(note, 'images') };
        expect(await placeCanvasIcon([root], { library: root, path: 'Arch_Big_64.svg' }, target)).toMatchObject({ src: 'images/Arch_Big_64.svg', label: 'Big' });
        expect(await placeCanvasIcon([root], { library: root, path: 'Arch_Fake_64.png' }, target)).toEqual({ error: 'not-image' });
        // 一度に読むのは上限まで
        const many = Array.from({ length: ICON_THUMBS_MAX_ITEMS + 5 }, () => ({ library: root, path: 'Arch_Small_64.svg' }));
        const got = await readCanvasIconThumbs([root], many);
        expect(got).toHaveLength(ICON_THUMBS_MAX_ITEMS);
        expect(got.every((t) => t.url.startsWith('data:image/svg+xml;base64,'))).toBe(true);
    });

    test('IC-AC-2: 置いたアイコンの画像は Clean Unused Files で使用中に数える（label・icon つきの image の item — 正典 note-references）。アイコンを消すと未使用になる', async () => {
        const aws = awsLibrary();
        const e = setupNote('icon-note-census-', [aws]);
        await e.send({ type: 'notesPlaceCanvasIcon', filePath: e.cv, requestId: 'p1', library: aws, path: EC2 });
        const placed = e.reply('canvasIconPlaced', 'p1');
        fs.writeFileSync(path.join(e.note, 'images', 'zz-orphan.png'), PNG);
        // webview が置くのと同じ形（正典 addItem — label・icon つきの image）を本物の保存の口で書く
        const cur = fs.readFileSync(e.cv, 'utf8');
        const c = CM.parseCanvas(cur, { id: path.basename(e.cv, '.canvas') }).canvas;
        const it = CM.addItem(c, 'image', { src: placed.src, label: placed.label, icon: placed.icon, w: 64, h: 64 });
        await e.send({ type: 'notesSaveCanvas', filePath: e.cv, content: CM.serializeCanvas(c), baseHash: CM.hashText(cur) });
        const onDisk = JSON.parse(fs.readFileSync(e.cv, 'utf8'));
        expect(onDisk.version).toBe(2);
        expect(onDisk.items[0]).toMatchObject({ type: 'image', src: 'images/Arch_Amazon-EC2_64.svg', label: 'Amazon EC2', icon: { library: 'Asset-Package_07312025', path: EC2 } });
        const candidates = async () => new Set(((await core.scanSingleNoteCore(e.note)) as Array<{ relPath: string }>).map((x) => x.relPath.split(path.sep).join('/')));
        let cand = await candidates();
        expect(cand.has('images/Arch_Amazon-EC2_64.svg'), '置いたアイコンの画像は使用中').toBe(false);
        expect(cand.has('images/zz-orphan.png'), '対照（どこからも使っていない画像）は候補 — 数えている').toBe(true);
        // アイコンを消す → 写した画像は未使用
        const cur2 = fs.readFileSync(e.cv, 'utf8');
        const c2 = CM.parseCanvas(cur2).canvas;
        CM.removeItems(c2, [it.id]);
        await e.send({ type: 'notesSaveCanvas', filePath: e.cv, content: CM.serializeCanvas(c2), baseHash: CM.hashText(cur2) });
        cand = await candidates();
        expect(cand.has('images/Arch_Amazon-EC2_64.svg')).toBe(true);
    });

    test('IC-AC-2: VS Code 単体の canvas（本物の CanvasProvider）も同じ正典 — 一覧・見本の画像（data URL — webview の localResourceRoots は変えない）・.out 単体と同じ規則の images/ への写し・設定を開く。写せなかった理由（write-failed の detail）を画像の保存と同じ文で知らせ、設定 fractal.canvas.iconLibraries が変わったら webview に canvasIconsChanged', async () => {
        const aws = awsLibrary();
        const { dir, posted, commands, shownErrors, webview, receive, configChanged } = await openStandaloneCanvas('icon-standalone-', [aws]);
        const rootsBefore = webview.options.localResourceRoots.map((u: any) => u.fsPath);
        await receive({ type: 'requestCanvasIcons', requestId: 'r1' });
        const list = posted.filter((m) => m.type === 'canvasIcons').pop();
        expect(list).toMatchObject({ requestId: 'r1', libraries: [{ key: aws, name: 'AWS', status: 'ok', count: 8 }] });
        expect(list.icons.find((i: any) => i.name === 'Amazon EC2')).toEqual({ lib: 0, path: EC2, name: 'Amazon EC2', category: 'Architecture Service Icons / Compute', ext: 'svg' });
        await receive({ type: 'requestCanvasIconThumbs', requestId: 't1', items: [{ library: aws, path: EC2 }] });
        expect(posted.filter((m) => m.type === 'canvasIconThumbs').pop()).toEqual({ type: 'canvasIconThumbs', requestId: 't1', thumbs: [
            { library: aws, path: EC2, url: 'data:image/svg+xml;base64,' + fs.readFileSync(path.join(aws, ...EC2.split('/'))).toString('base64') },
        ] });
        // 集のフォルダを webview の読める所に足さない（options を変えると VS Code は webview を読み込み直す — 埋め込んだ古い中身で開き直す）
        expect(webview.options.localResourceRoots.map((u: any) => u.fsPath)).toEqual(rootsBefore);
        expect(rootsBefore).not.toContain(aws);
        await receive({ type: 'placeCanvasIcon', requestId: 'p1', library: aws, path: EC2 });
        const placed = posted.filter((m) => m.type === 'canvasIconPlaced').pop();
        expect(placed).toMatchObject({ requestId: 'p1', label: 'Amazon EC2', icon: { library: 'Asset-Package_07312025', path: EC2 } });
        expect(fs.readFileSync(path.join(dir, ...String(placed.src).split('/')), 'utf8')).toBe(fs.readFileSync(path.join(aws, ...EC2.split('/')), 'utf8'));
        await receive({ type: 'placeCanvasIcon', requestId: 'p2', library: aws, path: '../outside.svg' });
        expect(posted.filter((m) => m.type === 'canvasIconPlaced').pop()).toEqual({ type: 'canvasIconPlaced', requestId: 'p2', error: 'not-found' });
        // spec 20261216-0347-icon-library-manager D6（前の期待: openCanvasIconSettings → 設定 fractal.canvas.iconLibraries を開く）: アイコン集の画面
        await receive({ type: 'openCanvasIconManager' });
        expect(commands).toContainEqual(['fractal.manageIconLibraries']);
        expect(shownErrors).toEqual([]);
        // 書けない（images/ がファイル — 権限・空き容量と同じ write-failed）: 置かずに、理由（detail）を画像の保存と同じ文で知らせる
        const imagesDir = path.join(dir, ...String(placed.src).split('/').slice(0, -1));
        fs.rmSync(imagesDir, { recursive: true, force: true });
        fs.writeFileSync(imagesDir, 'not a folder');
        await receive({ type: 'placeCanvasIcon', requestId: 'p3', library: aws, path: EC2 });
        const failed = posted.filter((m) => m.type === 'canvasIconPlaced').pop();
        expect(failed).toMatchObject({ requestId: 'p3', error: 'write-failed', detail: expect.stringContaining('EEXIST') });
        expect(shownErrors).toHaveLength(1);
        expect(shownErrors[0]).toContain(failed.detail);
        // 設定が変わった: アイコン集だけ canvasIconsChanged（webview はアイコンの一覧を出していれば頼み直す）。ほかの設定では送らない
        const n0 = posted.length;
        configChanged({ affectsConfiguration: (s: string) => s === 'fractal.canvas.iconLibraries' });
        expect(posted.slice(n0)).toEqual([{ type: 'canvasIconsChanged' }]);
        configChanged({ affectsConfiguration: (s: string) => s === 'fractal.fontSize' });
        expect(posted.slice(n0)).toEqual([{ type: 'canvasIconsChanged' }]);
    });

    test('IC-AC-2: モデル — アイコンは image の item の label（名前）・icon（どの集のどのファイルから来たか）。label・icon を持つ canvas は version 2、名前は検索に当たり、名前を変えても icon はそのまま。知らない形の label・icon は残す', async () => {
        const c = CM.createCanvas({ id: 'c' });
        const it = CM.addItem(c, 'image', { src: 'images/a.svg', label: 'Amazon EC2', icon: { library: 'AWS', path: 'x/a.svg', extra: 1 }, w: 64, h: 64 });
        expect(it).toEqual({ id: it.id, type: 'image', x: 0, y: 0, w: 64, h: 64, src: 'images/a.svg', label: 'Amazon EC2', icon: { library: 'AWS', path: 'x/a.svg', extra: 1 } });
        expect(c.version).toBe(2);
        expect(CM.isIconImage(it)).toBe(true);
        expect(CM.isIconImage(CM.createItem('image', { src: 'images/photo.png' }))).toBe(false);
        CM.updateItem(c, it.id, { label: 'Web' });
        expect(CM.findItem(c, it.id)).toMatchObject({ label: 'Web', icon: { library: 'AWS', path: 'x/a.svg' } });
        expect(CM.listSearchEntries(c)).toEqual([{ id: it.id, kind: 'item', text: 'Web' }]);
        expect(CM.listImageSrcs(c)).toEqual(['images/a.svg']);
        // 読んで書いても同じ（キーの並び — label・icon は src の後）
        const text = CM.serializeCanvas(c);
        expect(Object.keys(JSON.parse(text).items[0])).toEqual(['id', 'type', 'x', 'y', 'w', 'h', 'src', 'label', 'icon']);
        expect(CM.serializeCanvas(CM.parseCanvas(text).canvas)).toBe(text);
        // 今までの画像だけの canvas は version 1 のまま
        const plain = CM.createCanvas({ id: 'p' });
        CM.addItem(plain, 'image', { src: 'images/photo.png' });
        expect(JSON.parse(CM.serializeCanvas(plain)).version).toBe(1);
        // 新しい版の形の label・icon（文字でない・オブジェクトでない）は捨てずに残す（描くときは今までの画像）
        const odd = CM.parseCanvas(JSON.stringify({ version: 2, id: 'o', items: [{ id: 'i', type: 'image', x: 0, y: 0, w: 10, h: 10, src: 'images/a.svg', label: { ja: '名前' }, icon: 'aws:ec2' }], edges: [] })).canvas;
        expect(odd.items[0]).toMatchObject({ label: { ja: '名前' }, icon: 'aws:ec2' });
        expect(CM.isIconImage(odd.items[0])).toBe(false);
        // 貼り付けでも残る
        const dst = CM.createCanvas({ id: 'd' });
        const ids = CM.pasteFragment(dst, CM.extractFragment(c, [it.id]), 10, 10);
        expect(CM.findItem(dst, ids[0])).toMatchObject({ label: 'Web', icon: { library: 'AWS', path: 'x/a.svg', extra: 1 } });
        expect(JSON.parse(CM.serializeCanvas(dst)).version).toBe(2);
    });

    test('IC-AC-2: 見本の画像の 1 回の返事の合計の上限（ICON_THUMBS_MAX_TOTAL）を超えたところからは読まずに deferred（url ""）。頼み直すと残りの見本も入る（大きい PNG だけの集でも、全部の見本が何回かに分けて届く）', async () => {
        const files = new Map<string, Buffer>();
        const lib = '/fake-icons/png-only';
        const big = Buffer.concat([Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex'), Buffer.alloc(480 * 1024 - 16, 7)]);
        expect(big.length).toBeLessThanOrEqual(ICON_THUMB_MAX_BYTES);
        const names = Array.from({ length: 20 }, (_, i) => `Arch_Big-${i}_64.png`);
        for (const n of names) { files.set(path.join(lib, n), big); }
        _setIconFsForTest({ fs: fakeIconFs(files) });
        const items = names.map((n) => ({ library: lib, path: n }));
        const first = await readCanvasIconThumbs([lib], items);
        const perUrl = 'data:image/png;base64,'.length + Math.ceil(big.length / 3) * 4;
        const fit = Math.floor(ICON_THUMBS_MAX_TOTAL / perUrl);
        expect(fit).toBeGreaterThan(0);
        expect(fit).toBeLessThan(names.length);
        expect(first.slice(0, fit).every((x) => x.url.startsWith('data:image/png;base64,') && !x.deferred)).toBe(true);
        expect(first.slice(fit)).toEqual(names.slice(fit).map((n) => ({ library: lib, path: n, url: '', deferred: true })));
        // 読めない（一覧に無い）ものは deferred ではない（webview は「出せない」と覚える）
        const bad = await readCanvasIconThumbs([lib], [{ library: lib, path: 'no/such.png' }]);
        expect(bad).toEqual([{ library: lib, path: 'no/such.png', url: '' }]);
        // 残りを頼み直す: 入る（何回かに分けて全部）
        let rest = items.slice(fit);
        for (let round = 0; rest.length && round < 5; round++) {
            const got = await readCanvasIconThumbs([lib], rest);
            expect(got.some((x) => !!x.url), '毎回 1 つ以上進む').toBe(true);
            rest = rest.filter((_, i) => got[i].deferred);
        }
        expect(rest).toEqual([]);
    });

    test('IC-AC-1: 今の AWS の配布物のフォルダ（Icon-package_01302026.<16 進> — https://aws.amazon.com/jp/architecture/icons/ から落として展開したもの）は AWS と出る。分類・名前は今までどおり', async () => {
        const root = path.join(tmp('icon-lib-iconpkg-'), 'Icon-package_01302026.31b40d126ed27079b708594940ad577a86150582');
        for (const s of [16, 32, 48, 64]) {
            put(root, `Architecture-Service-Icons_01302026/Arch_Networking-Content-Delivery/${s}/Arch_Amazon-Virtual-Private-Cloud_${s}.svg`, svg('#8C4FFF', s));
        }
        put(root, 'Architecture-Group-Icons_01302026/Virtual-private-cloud-VPC_32.svg', svg('#8C4FFF', 32));
        const list = await listCanvasIconLibraries([root]);
        expect(list.libraries.map((l) => l.name)).toEqual(['AWS']);
        const names = list.icons.map((i: any) => i.name).sort();
        expect(names).toEqual(['Amazon Virtual Private Cloud', 'Virtual private cloud VPC']);
        const vpc = list.icons.find((i: any) => i.name === 'Amazon Virtual Private Cloud');
        expect(vpc.path).toMatch(/_64\.svg$/);   // 大きさ違いは 1 つにまとめ、いちばん大きい SVG
    });

    test('IC-AC-2: 置いたアイコンの icon.library は集のフォルダの名前（日付も残す）— 同じ名前の集が 2 つ（AWS の asset package の 2 版）でも、設定の並びを変えても同じ値。画面の名前（AWS・AWS (2)）は表示だけ', async () => {
        const older = path.join(tmp('icon-lib-v1-'), 'Asset-Package_01312025');
        const newer = path.join(tmp('icon-lib-v2-'), 'Asset-Package_07312025');
        put(older, 'Architecture-Service-Icons_01312025/Arch_Compute/64/Arch_Amazon-EC2_64.svg', svg('#ED7100'));
        put(newer, EC2, svg('#ED7100'));
        const note = tmp('icon-lib-version-note-');
        const target = { canvasPath: path.join(note, 'c.canvas'), imageDir: path.join(note, 'images') };
        expect((await listCanvasIconLibraries([older, newer])).libraries.map((l) => l.name)).toEqual(['AWS', 'AWS (2)']);
        expect(await placeCanvasIcon([older, newer], { library: newer, path: EC2 }, target)).toMatchObject({ icon: { library: 'Asset-Package_07312025', path: EC2 } });
        // 並びを変えると画面の名前は入れ替わるが、記録する値は変わらない
        expect((await listCanvasIconLibraries([newer, older])).libraries.map((l) => l.name)).toEqual(['AWS', 'AWS (2)']);
        expect(await placeCanvasIcon([newer, older], { library: newer, path: EC2 }, target)).toMatchObject({ icon: { library: 'Asset-Package_07312025', path: EC2 } });
        expect(await placeCanvasIcon([newer, older], { library: older, path: 'Architecture-Service-Icons_01312025/Arch_Compute/64/Arch_Amazon-EC2_64.svg' }, target))
            .toMatchObject({ icon: { library: 'Asset-Package_01312025' } });
        // 自分で付けたフォルダの名前（~/Icons/AWS）はそのまま
        const named = path.join(tmp('icon-lib-named-'), 'AWS');
        put(named, 'Arch_Amazon-S3_64.svg', svg('#7AA116'));
        expect((await listCanvasIconLibraries([named])).libraries[0].name).toBe('AWS');
        expect(await placeCanvasIcon([named], { library: named, path: 'Arch_Amazon-S3_64.svg' }, target)).toMatchObject({ icon: { library: 'AWS', path: 'Arch_Amazon-S3_64.svg' } });
    });

    test('IC-AC-2: Notes の host — 写せなかった（images/ に書けない — 権限・空き容量・空いた名前が無い）ときは置かずに、理由（detail）を画像の保存（notesSaveCanvasImage）と同じ文で知らせる', async () => {
        const aws = awsLibrary();
        const e = setupNote('icon-note-write-failed-', [aws]);
        fs.writeFileSync(path.join(e.note, 'images'), 'not a folder');
        await e.send({ type: 'notesPlaceCanvasIcon', filePath: e.cv, requestId: 'w1', library: aws, path: EC2 });
        const r = e.reply('canvasIconPlaced', 'w1');
        expect(r).toMatchObject({ filePath: e.cv, requestId: 'w1', error: 'write-failed', detail: expect.stringContaining('EEXIST') });
        expect(e.errors).toHaveLength(1);
        expect(e.errors[0]).toContain(r.detail);
        // 見つからない（一覧に無い）は知らせの文を出さない（webview が「置けませんでした」）
        await e.send({ type: 'notesPlaceCanvasIcon', filePath: e.cv, requestId: 'w2', library: aws, path: 'no/such.svg' });
        expect(e.reply('canvasIconPlaced', 'w2')).toMatchObject({ error: 'not-found' });
        expect(e.errors).toHaveLength(1);
    });

    test('IC-AC-2: Notes の画面も設定 fractal.canvas.iconLibraries の変更で canvasIconsChanged を送り、Notes の canvas の振り分け（notes-canvas-dispatcher）が開いている canvas へ渡す（本番の口の写しの drift の番人）', () => {
        const root = path.join(__dirname, '../..');
        const provider = fs.readFileSync(path.join(root, 'src/notesEditorProvider.ts'), 'utf8');
        expect(provider).toMatch(/affectsConfiguration\('fractal\.canvas\.iconLibraries'\)\) \{ panel\.webview\.postMessage\(\{ type: 'canvasIconsChanged' \}\)/);
        expect(fs.readFileSync(path.join(root, 'src/shared/notes-canvas-dispatcher.js'), 'utf8')).toContain("msg.type === 'canvasIconsChanged'");
        expect(fs.readFileSync(path.join(root, 'src/webview/canvas.js'), 'utf8')).toContain("case 'canvasIconsChanged':");
    });
});

// ── IC-AC-4: 同じアイコンの写しは使い回す（D8 — 本物の handleNotesMessage・CanvasProvider・NotesFileManager の削除・Clean Unused Files）──

/** images/ の中身（名前 → 中身の全部・symlink の先・フォルダ）— 前からあるものが 1 バイトも変わらないことを見る */
function imagesState(dir: string): Record<string, string> {
    const out: Record<string, string> = {};
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
        const abs = path.join(dir, ent.name);
        if (ent.isSymbolicLink()) { out[ent.name] = 'link:' + fs.readlinkSync(abs); }
        else if (ent.isDirectory()) { out[ent.name] = 'dir:' + fs.readdirSync(abs).join(','); }
        else { out[ent.name] = 'file:' + fs.readFileSync(abs).toString('base64'); }
    }
    return out;
}

/** webview が置くのと同じ形（正典 canvas-model）で canvas を書き換え、本物の保存の口（notesSaveCanvas）で書く */
async function saveCanvasVia(e: ReturnType<typeof setupNote>, cv: string, edit: (c: any) => void): Promise<void> {
    const cur = fs.readFileSync(cv, 'utf8');
    const c = CM.parseCanvas(cur).canvas;
    edit(c);
    await e.send({ type: 'notesSaveCanvas', filePath: cv, content: CM.serializeCanvas(c), baseHash: CM.hashText(cur) });
}

test.describe('IC-AC-4 host: 同じアイコンの写しは使い回す（D8）', () => {
    test('IC-AC-4: Notes の host — 同じアイコンを 2 回置くと images/ の写しは 1 つで、2 つの返事が同じ src（label・icon も同じ）。返事を待たずに続けて頼んでも（同時に 3 つ）写しは 1 つ。ほかのアイコンは別の写し', async () => {
        const aws = awsLibrary();
        const e = setupNote('icon-reuse-note-', [aws]);
        const images = path.join(e.note, 'images');
        await e.send({ type: 'notesPlaceCanvasIcon', filePath: e.cv, requestId: 'p1', library: aws, path: EC2 });
        await e.send({ type: 'notesPlaceCanvasIcon', filePath: e.cv, requestId: 'p2', library: aws, path: EC2 });
        const want = { type: 'canvasIconPlaced', filePath: e.cv, src: 'images/Arch_Amazon-EC2_64.svg', label: 'Amazon EC2', icon: { library: 'Asset-Package_07312025', path: EC2 } };
        expect(e.reply('canvasIconPlaced', 'p1')).toEqual({ ...want, requestId: 'p1' });
        expect(e.reply('canvasIconPlaced', 'p2')).toEqual({ ...want, requestId: 'p2' });
        expect(fs.readdirSync(images)).toEqual(['Arch_Amazon-EC2_64.svg']);
        expect(fs.readFileSync(path.join(images, 'Arch_Amazon-EC2_64.svg'))).toEqual(fs.readFileSync(path.join(aws, ...EC2.split('/'))));
        // 返事を待たずに続けて頼む（host は前の message を待たずに次を受ける — 押し続け・ダブルクリック）: 写しは 1 つ
        await Promise.all(['p3', 'p4', 'p5'].map((id) => e.send({ type: 'notesPlaceCanvasIcon', filePath: e.cv, requestId: id, library: aws, path: S3 })));
        expect(['p3', 'p4', 'p5'].map((id) => e.reply('canvasIconPlaced', id).src)).toEqual(Array(3).fill('images/Arch_Amazon-Simple-Storage-Service_64.svg'));
        expect(fs.readdirSync(images).sort()).toEqual(['Arch_Amazon-EC2_64.svg', 'Arch_Amazon-Simple-Storage-Service_64.svg']);
        expect(e.errors).toEqual([]);
    });

    test('IC-AC-4: 同じ名前で中身が違う写し（大きさが同じで 1 バイト違うものも）・中身が同じでも symlink・フォルダは使い回さず、空いた名前で新しく写す（前からあるもの・symlink の先は 1 バイトも変えない）。空いた名前の写し（間が空いていても）で中身が同じものは使い回す（番号の小さい方）。空いた名前の形でない名前（-copy・-01）は数えない。探すのが間に合わなければ今までどおり新しく写す', async () => {
        const aws = awsLibrary();
        const note = tmp('icon-reuse-differ-');
        const images = path.join(note, 'images');
        const target = { canvasPath: path.join(note, 'c.canvas'), imageDir: images };
        const ec2 = fs.readFileSync(path.join(aws, ...EC2.split('/')));
        // 大きさが同じで 1 バイトだけ違う SVG（別の版の集・色を変えた写し — 大きさだけでは見分けられない）
        const ec2Other = Buffer.from(ec2.toString('utf8').replace('#ED7100', '#ED7101'));
        expect(ec2Other.length).toBe(ec2.length);
        expect(ec2Other.equals(ec2)).toBe(false);
        put(images, 'Arch_Amazon-EC2_64.svg', ec2Other);
        put(images, 'Arch_Amazon-EC2_64-copy.svg', ec2);   // 空いた名前の形でない
        put(images, 'Arch_Amazon-EC2_64-01.svg', ec2);     // 頭に 0（host が付ける名前でない）
        const outside = put(tmp('icon-reuse-outside-'), 'same.svg', ec2);
        fs.symlinkSync(outside, path.join(images, 'Arch_Amazon-EC2_64-1.svg'));   // 先の中身は同じ — でも symlink は使い回さない・先に書かない
        fs.mkdirSync(path.join(images, 'Arch_Amazon-EC2_64-2.svg'));             // フォルダ
        const before = imagesState(images);
        expect(await placeCanvasIcon([aws], { library: aws, path: EC2 }, target)).toEqual({
            src: 'images/Arch_Amazon-EC2_64-3.svg', label: 'Amazon EC2', icon: { library: 'Asset-Package_07312025', path: EC2 },
        });
        expect(fs.readFileSync(path.join(images, 'Arch_Amazon-EC2_64-3.svg'))).toEqual(ec2);
        const after = imagesState(images);
        delete after['Arch_Amazon-EC2_64-3.svg'];
        expect(after).toEqual(before);
        expect(fs.readFileSync(outside)).toEqual(ec2);
        // もう 1 回: いま写した -3（普通のファイル・同じ中身）を使い回す — 書かない
        expect(await placeCanvasIcon([aws], { library: aws, path: EC2 }, target)).toMatchObject({ src: 'images/Arch_Amazon-EC2_64-3.svg' });
        expect(fs.readdirSync(images).sort()).toEqual([...Object.keys(before), 'Arch_Amazon-EC2_64-3.svg'].sort());
        // PNG: 元の名前は別の中身（大きさも違う）・-1 は無い・-9 と -10 が同じ中身（この変更の前に置いた写し）→ 番号の小さい -9（名前の文字の順なら -10）
        const LAMBDA = 'Architecture-Service-Icons_07312025/Arch_Compute/48/Arch_AWS-Lambda_48.png';
        const lambda = fs.readFileSync(path.join(aws, ...LAMBDA.split('/')));
        put(images, 'Arch_AWS-Lambda_48.png', PNG);
        put(images, 'Arch_AWS-Lambda_48-10.png', lambda);
        put(images, 'Arch_AWS-Lambda_48-9.png', lambda);
        expect(await placeCanvasIcon([aws], { library: aws, path: LAMBDA }, target)).toMatchObject({ src: 'images/Arch_AWS-Lambda_48-9.png', label: 'AWS Lambda' });
        expect(fs.readdirSync(images).filter((n) => n.startsWith('Arch_AWS-Lambda')).sort()).toEqual(['Arch_AWS-Lambda_48-10.png', 'Arch_AWS-Lambda_48-9.png', 'Arch_AWS-Lambda_48.png']);
        // 探すのが間に合わない（応答しないドライブ・iCloud の取り寄せ — ここでは待ち時間 0）: 今までどおり空いた名前で新しく写す
        expect(await writeCanvasImageData(target.canvasPath, images, ec2, { kinds: ['svg'], fileName: 'Arch_Amazon-EC2_64.svg', reuseSame: true, reuseDeadlineMs: 0 }))
            .toEqual({ src: 'images/Arch_Amazon-EC2_64-4.svg' });
    });

    test('IC-AC-4: 同じ写しを指す 2 つの item は、片方を消しても Clean Unused Files で使用中のまま（正典 census）。最後の 1 つを消すと未使用になる', async () => {
        const aws = awsLibrary();
        const e = setupNote('icon-reuse-census-', [aws]);
        await e.send({ type: 'notesPlaceCanvasIcon', filePath: e.cv, requestId: 'p1', library: aws, path: EC2 });
        await e.send({ type: 'notesPlaceCanvasIcon', filePath: e.cv, requestId: 'p2', library: aws, path: EC2 });
        const a = e.reply('canvasIconPlaced', 'p1');
        const b = e.reply('canvasIconPlaced', 'p2');
        expect(b.src).toBe(a.src);
        let ids: string[] = [];
        await saveCanvasVia(e, e.cv, (c) => {
            ids = [a, b].map((p, i) => CM.addItem(c, 'image', { src: p.src, label: p.label, icon: p.icon, x: i * 120, w: 64, h: 64 }).id);
        });
        expect(JSON.parse(fs.readFileSync(e.cv, 'utf8')).items.map((it: any) => it.src)).toEqual([a.src, a.src]);
        fs.writeFileSync(path.join(e.note, 'images', 'zz-orphan.png'), PNG);
        const candidates = async () => new Set(((await core.scanSingleNoteCore(e.note)) as Array<{ relPath: string }>).map((x) => x.relPath.split(path.sep).join('/')));
        let cand = await candidates();
        expect(cand.has(a.src), '2 つの item が使っている').toBe(false);
        expect(cand.has('images/zz-orphan.png'), '対照（どこからも使っていない画像）は候補 — 数えている').toBe(true);
        await saveCanvasVia(e, e.cv, (c) => { CM.removeItems(c, [ids[0]]); });
        cand = await candidates();
        expect(cand.has(a.src), '片方を消しても、もう 1 つの item が使っている').toBe(false);
        await saveCanvasVia(e, e.cv, (c) => { CM.removeItems(c, [ids[1]]); });
        cand = await candidates();
        expect(cand.has(a.src), '最後の 1 つを消すと未使用').toBe(true);
    });

    test('IC-AC-4: 2 つの canvas が同じ写しを使っているとき、片方の canvas を消しても（ゴミ箱へ — 正典 census の後始末）その画像は残り、ゴミ箱へ行くのはその canvas だけが使っていた画像だけ。残った canvas を消すと画像もゴミ箱へ', async () => {
        const aws = awsLibrary();
        const e = setupNote('icon-reuse-delete-', [aws]);
        const cvB: string = e.fm.createCanvasFile('配置図', null, null);
        const place = async (cv: string, id: string, p: string) => {
            await e.send({ type: 'notesPlaceCanvasIcon', filePath: cv, requestId: id, library: aws, path: p });
            return e.reply('canvasIconPlaced', id);
        };
        const a1 = await place(e.cv, 'a1', EC2);
        const a2 = await place(e.cv, 'a2', S3);
        const b1 = await place(cvB, 'b1', EC2);
        expect(b1.src, 'B の EC2 は A の写しを使い回す').toBe(a1.src);
        const addAll = (placed: any[]) => (c: any) => { for (const p of placed) { CM.addItem(c, 'image', { src: p.src, label: p.label, icon: p.icon, w: 64, h: 64 }); } };
        await saveCanvasVia(e, e.cv, addAll([a1, a2]));
        await saveCanvasVia(e, cvB, addAll([b1]));
        const abs = (src: string) => path.join(e.note, ...src.split('/'));
        const trashed: string[] = [];
        const prev = NH.NotesFileManager.trashImpl;
        NH.NotesFileManager.trashImpl = async (p: string, opts: { recursive: boolean }) => { trashed.push(p); fs.rmSync(p, { recursive: opts.recursive, force: true }); };
        try {
            const rA = await e.fm.deleteFile(e.cv);
            expect(rA.problems).toEqual([]);
            expect(trashed.slice().sort()).toEqual([e.cv, abs(a2.src)].sort());
            expect(rA.kept).toEqual([{ absPath: abs(a1.src), reason: 'referenced' }]);
            expect(fs.existsSync(abs(a1.src)), 'B が使っている').toBe(true);
            trashed.length = 0;
            const rB = await e.fm.deleteFile(cvB);
            expect(rB.problems).toEqual([]);
            expect(trashed.slice().sort()).toEqual([cvB, abs(a1.src)].sort());
            expect(fs.existsSync(abs(a1.src))).toBe(false);
        } finally {
            NH.NotesFileManager.trashImpl = prev;
        }
    });

    test('IC-AC-4: VS Code 単体の canvas（本物の CanvasProvider）も同じ正典 — 同じアイコンを 2 回置くと、.out 単体と同じ規則の images/ の写しは 1 つで同じ src', async () => {
        const aws = awsLibrary();
        const sa = await openStandaloneCanvas('icon-reuse-standalone-', [aws]);
        await sa.receive({ type: 'placeCanvasIcon', requestId: 'p1', library: aws, path: EC2 });
        await sa.receive({ type: 'placeCanvasIcon', requestId: 'p2', library: aws, path: EC2 });
        const replies = sa.posted.filter((m) => m.type === 'canvasIconPlaced');
        expect(replies.map((m) => m.requestId)).toEqual(['p1', 'p2']);
        expect(replies[0]).toMatchObject({ label: 'Amazon EC2', icon: { library: 'Asset-Package_07312025', path: EC2 } });
        expect(replies[0].src).toMatch(/(^|\/)images\/Arch_Amazon-EC2_64\.svg$/);
        expect(replies[1].src).toBe(replies[0].src);
        const imagesDir = path.dirname(path.join(sa.dir, ...String(replies[0].src).split('/')));
        expect(fs.readdirSync(imagesDir)).toEqual(['Arch_Amazon-EC2_64.svg']);
        expect(sa.shownErrors).toEqual([]);
    });
});
