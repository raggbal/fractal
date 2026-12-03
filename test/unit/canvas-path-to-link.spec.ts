/**
 * canvas-path-to-link.spec.ts — 貼ったファイルパスを In-App リンクにする host の正典（spec 20261201-1713-canvas D8）
 *
 * AC-11（host 側）: Cmd+V で貼った md / .out のファイルパス（絶対パス・file://・VS Code の「パスのコピー」）は、host が
 * 登録済みの note（全一覧の和集合 — 20261026-1555-fractal-notes-json#D10）から引いて fractal:// にする。
 * note に無いパス・md / .out 以外（画像・canvas など）・note の外へ出る `..` は null（webview が文字の付箋にする）。
 *
 * 呼ぶのは本物の resolveCanvasPastePaths（Notes の 'notesResolveCanvasPastePaths' と VS Code 単体の custom editor の
 * 'resolveCanvasPastePaths' が呼ぶ関数）。webview 側の振る舞い（カード・付箋の置き方）は test/specs/canvas-paste-link.spec.ts。
 */
import { test, expect } from '@playwright/test';
import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { pathToFileURL } from 'url';
import { NotesFileManager } from '../../src/shared/notes-file-manager';
import {
    resolveCanvasPastePaths, canvasPasteLineToAbsPath, CanvasPasteImageTarget, CANVAS_MAX_IMAGE_BYTES, CANVAS_MAX_PASTE_IMAGES,
} from '../../src/shared/notes-canvas-host';

// eslint-disable-next-line @typescript-eslint/no-var-requires
const L = require('../../src/shared/inapp-link-utils.js');

const dirs: string[] = [];
test.afterAll(() => { for (const d of dirs) { try { fs.rmSync(d, { recursive: true, force: true }); } catch { /* noop */ } } });

interface NoteFx { dir: string; name: string; mdId: string; mdPath: string; outId: string; outPath: string; canvasPath: string }

/** note を 1 つ作る（md・.out・canvas を 1 つずつ台帳に登録。画像も 1 枚置く） */
function makeNote(parent: string, name: string): NoteFx {
    const dir = path.join(parent, name);
    fs.mkdirSync(dir, { recursive: true });
    const fm = new NotesFileManager(dir);
    fm.loadStructure();
    const mdPath = fm.createMarkdownFile('メモ', null, null);
    const outPath = fm.createFile('計画', null, null);
    const canvasPath = fm.createCanvasFile('ボード', null, null);
    fs.mkdirSync(path.join(dir, 'images'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'images', 'a.png'), 'png');
    return { dir, name, mdId: path.basename(mdPath, '.md'), mdPath, outId: path.basename(outPath, '.out'), outPath, canvasPath };
}

/** Notes の親フォルダ（中に note を 2 つ。片方は空白と日本語の名前 — file:// で percent-encode される） */
function setup(): { root: string; a: NoteFx; b: NoteFx } {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'canvas-path-link-')));
    dirs.push(root);
    return { root, a: makeNote(root, 'ノート A'), b: makeNote(root, 'note-b') };
}

const linkOf = (folders: string[], p: string): string | null => resolveCanvasPastePaths(folders, [p])[0].link;

test.describe('AC-11 host: 貼ったパス → In-App リンク', () => {
    test('AC-11: note の md の絶対パス → fractal://note/{folder}/md/{id}、.out の絶対パス → fractal://note/{folder}/{outId}', () => {
        const { a, b } = setup();
        const folders = [a.dir, b.dir];
        expect(linkOf(folders, a.mdPath)).toBe(`fractal://note/${encodeURIComponent(a.name)}/md/${a.mdId}`);
        expect(linkOf(folders, a.outPath)).toBe(`fractal://note/${encodeURIComponent(a.name)}/${a.outId}`);
        // 生成は正典 inapp-link-utils と同じ形（解釈し直すと note と id が戻る）
        expect(L.parseFractalLink(linkOf(folders, a.mdPath))).toEqual({ noteFolderName: a.name, mdFileId: a.mdId });
        expect(L.parseFractalLink(linkOf(folders, a.outPath))).toEqual({ noteFolderName: a.name, outFileId: a.outId });
        // 前後の空白（行の貼り付け）は落とす
        expect(linkOf(folders, `  ${b.mdPath}  `)).toBe(L.buildMdLink(b.name, b.mdId));
    });

    test('AC-11: file:// の URL（空白・日本語の percent-encode を含む）も同じリンクになる', () => {
        const { a, b } = setup();
        const folders = [a.dir, b.dir];
        const mdUrl = pathToFileURL(a.mdPath).href;
        const outUrl = pathToFileURL(a.outPath).href;
        expect(mdUrl).toContain('%20');                                   // 'ノート A' の空白
        expect(mdUrl).toContain(encodeURIComponent('ノート'));            // 日本語
        expect(linkOf(folders, mdUrl)).toBe(L.buildMdLink(a.name, a.mdId));
        expect(linkOf(folders, outUrl)).toBe(L.buildOutLink(a.name, a.outId));
        // file://localhost/… も同じ（URL の host が localhost = 手元）
        expect(linkOf(folders, mdUrl.replace('file:///', 'file://localhost/'))).toBe(L.buildMdLink(a.name, a.mdId));
        // 大文字の scheme（FILE://）も受ける
        expect(linkOf(folders, outUrl.replace(/^file:/, 'FILE:'))).toBe(L.buildOutLink(a.name, a.outId));
    });

    test('AC-11: 別の登録済みの note のパスはその note のリンクになる（全一覧の和集合。並びの順に依らない）', () => {
        const { a, b } = setup();
        for (const folders of [[a.dir, b.dir], [b.dir, a.dir]]) {
            expect(linkOf(folders, b.mdPath)).toBe(L.buildMdLink(b.name, b.mdId));
            expect(linkOf(folders, b.outPath)).toBe(L.buildOutLink(b.name, b.outId));
            expect(linkOf(folders, a.mdPath)).toBe(L.buildMdLink(a.name, a.mdId));
        }
        // 登録していない note は引かない（同じ形の note でも）
        expect(linkOf([a.dir], b.mdPath)).toBeNull();
    });

    test('AC-11: どの note にも入っていないパスは null（同じ id のファイルが note の外にあっても）', () => {
        const { root, a, b } = setup();
        const folders = [a.dir, b.dir];
        const outside = path.join(root, '外');
        fs.mkdirSync(outside, { recursive: true });
        const mdOut = path.join(outside, `${a.mdId}.md`);
        const outOut = path.join(outside, `${a.outId}.out`);
        fs.writeFileSync(mdOut, '# 外\n');
        fs.writeFileSync(outOut, '{}');
        expect(linkOf(folders, mdOut)).toBeNull();
        expect(linkOf(folders, outOut)).toBeNull();
        expect(linkOf(folders, pathToFileURL(mdOut).href)).toBeNull();
        expect(linkOf(folders, path.join(os.tmpdir(), 'no-such-dir', 'x.md'))).toBeNull();
        // note の中でも台帳に無い md（.out の page md・置いただけの md）は null
        const stray = path.join(a.dir, 'stray-page.md');
        fs.writeFileSync(stray, '# page\n');
        expect(linkOf(folders, stray)).toBeNull();
        // 相対パス・空・ただの文字は null
        expect(linkOf(folders, `${a.mdId}.md`)).toBeNull();
        expect(linkOf(folders, '')).toBeNull();
        expect(linkOf(folders, 'ただのメモ')).toBeNull();
    });

    test('AC-11: note の中でも md / .out 以外（画像・canvas・添付）は null — カードにするのは md と .out だけ（D8）', () => {
        const { a, b } = setup();
        const folders = [a.dir, b.dir];
        expect(linkOf(folders, path.join(a.dir, 'images', 'a.png'))).toBeNull();
        expect(linkOf(folders, a.canvasPath)).toBeNull();
        expect(linkOf(folders, pathToFileURL(a.canvasPath).href)).toBeNull();
        expect(linkOf(folders, path.join(a.dir, 'outline.note'))).toBeNull();
        expect(linkOf(folders, a.dir)).toBeNull();   // note のフォルダそのもの
    });

    test('AC-11: note の外へ出る `..` を含むパスは null。note の中に戻る `..` は正規化して引く', () => {
        const { root, a, b } = setup();
        const folders = [a.dir, b.dir];
        const outside = path.join(root, '外');
        fs.mkdirSync(outside, { recursive: true });
        fs.writeFileSync(path.join(outside, `${a.mdId}.md`), '# 外\n');
        // note A から出て、note の外の同じ id の md を指す
        const escape = [a.dir, '..', '外', `${a.mdId}.md`].join(path.sep);
        expect(escape).toContain('..');
        expect(linkOf(folders, escape)).toBeNull();
        expect(linkOf(folders, [a.dir, '..', '..', `${a.mdId}.md`].join(path.sep))).toBeNull();
        expect(linkOf(folders, [a.dir, 'images', '..', '..', '外', `${a.outId}.out`].join(path.sep))).toBeNull();
        // note の中に戻る `..`（images/.. = note 直下）は同じファイル
        expect(linkOf(folders, [a.dir, 'images', '..', `${a.mdId}.md`].join(path.sep))).toBe(L.buildMdLink(a.name, a.mdId));
        // note A から出て note B の md を指す — そのファイルは note B のもの（B のリンク）
        expect(linkOf(folders, [a.dir, '..', b.name, `${b.mdId}.md`].join(path.sep))).toBe(L.buildMdLink(b.name, b.mdId));
    });

    test('AC-11: 複数行は 1 行ずつ同じ順で返し、path は受け取った文字のまま（webview はこれで行と結果を突き合わせる）', () => {
        const { root, a, b } = setup();
        const folders = [a.dir, b.dir];
        const lines = [a.mdPath, pathToFileURL(b.outPath).href, path.join(root, 'nowhere.md'), a.canvasPath, b.mdPath];
        const rs = resolveCanvasPastePaths(folders, lines);
        expect(rs.map((r) => r.path)).toEqual(lines);
        expect(rs.map((r) => r.link)).toEqual([
            L.buildMdLink(a.name, a.mdId),
            L.buildOutLink(b.name, b.outId),
            null,
            null,
            L.buildMdLink(b.name, b.mdId),
        ]);
        // 返す link は全部 fractal://（ほかの scheme を作らない）
        for (const r of rs) { if (r.link !== null) { expect(r.link.startsWith('fractal://note/')).toBe(true); } }
    });

    test('AC-11: symlink を通った登録・パスでも同じファイルなら引く（Dropbox の ~/Dropbox → CloudStorage・/tmp → /private/tmp など）', () => {
        const { root, a, b } = setup();
        // 登録が symlink 経由（設定に書いたパス）・貼ったのは実体のパス（Finder の「パス名をコピー」）
        const viaLink = path.join(root, 'link-to-a');
        fs.symlinkSync(a.dir, viaLink, 'dir');
        expect(linkOf([viaLink, b.dir], a.mdPath)).toBe(L.buildMdLink(path.basename(viaLink), a.mdId));
        expect(linkOf([viaLink, b.dir], pathToFileURL(a.outPath).href)).toBe(L.buildOutLink(path.basename(viaLink), a.outId));
        // 逆: 登録は実体・貼ったのは symlink を通ったパス
        expect(linkOf([a.dir, b.dir], path.join(viaLink, `${a.mdId}.md`))).toBe(L.buildMdLink(a.name, a.mdId));
        // symlink でも note の外のファイルは null（同じ id でも別のファイル）
        const outside = path.join(root, '外2');
        fs.mkdirSync(outside, { recursive: true });
        fs.writeFileSync(path.join(outside, `${a.mdId}.md`), '# 外\n');
        fs.symlinkSync(outside, path.join(root, 'link-to-outside'), 'dir');
        expect(linkOf([a.dir, b.dir], path.join(root, 'link-to-outside', `${a.mdId}.md`))).toBeNull();
    });

    test('AC-11: ~/ で始まるパス（webview がパスとして送る形）はホームから引く', () => {
        const { root, a, b } = setup();
        const prevHome = process.env.HOME;
        const prevProfile = process.env.USERPROFILE;
        process.env.HOME = root;
        process.env.USERPROFILE = root;
        try {
            expect(os.homedir()).toBe(root);
            expect(canvasPasteLineToAbsPath(`~/${a.name}/${a.mdId}.md`)).toBe(a.mdPath);
            expect(linkOf([a.dir, b.dir], `~/${a.name}/${a.mdId}.md`)).toBe(L.buildMdLink(a.name, a.mdId));
            expect(linkOf([a.dir, b.dir], `~/${b.name}/${b.outId}.out`)).toBe(L.buildOutLink(b.name, b.outId));
            // ~user/… は展開しない（ほかの人のホームは引かない）
            expect(canvasPasteLineToAbsPath(`~someone/${a.name}/${a.mdId}.md`)).toBeNull();
        } finally {
            if (prevHome === undefined) { delete process.env.HOME; } else { process.env.HOME = prevHome; }
            if (prevProfile === undefined) { delete process.env.USERPROFILE; } else { process.env.USERPROFILE = prevProfile; }
        }
    });
});

// ═══════════════════════════════════════════════════════════════════════════
// 画像のファイルのパス → canvas の images/ へ写す（D8 の 2026-12-03 追加）
// ═══════════════════════════════════════════════════════════════════════════

const PNG_2x1 = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAIAAAB7QOjdAAAAD0lEQVR4nGP4z8DAwPAfAAcAAf9+CLHQAAAAAElFTkSuQmCC', 'base64');
/** 形式ごとの先頭のバイト（host は中身が画像の形かを見る — 拡張子だけ画像の別のファイルは写さない） */
function bmp(): Buffer { const b = Buffer.alloc(54); b.write('BM', 0, 'latin1'); b.writeUInt32LE(54, 2); b.writeUInt32LE(40, 14); return b; }
const IMAGE_BYTES: Record<string, Buffer> = {
    'shot.png': PNG_2x1,
    'PHOTO.JPG': Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00]),
    'anim.gif': Buffer.from('GIF89a\x02\x00\x01\x00\x00\x00\x00;', 'latin1'),
    'pic.webp': Buffer.concat([Buffer.from('RIFF'), Buffer.from([4, 0, 0, 0]), Buffer.from('WEBPVP8 ')]),
    'pic.bmp': bmp(),
    'pic.avif': Buffer.concat([Buffer.from([0, 0, 0, 0x1c]), Buffer.from('ftypavif'), Buffer.alloc(4), Buffer.from('avifmif1miaf')]),
    'logo.svg': Buffer.from('\uFEFF<?xml version="1.0"?>\n<!-- logo -->\n<svg xmlns="http://www.w3.org/2000/svg" width="2" height="1"></svg>\n', 'utf8'),
    'スクリーンショット 2026-12-03 10.00.00.png': PNG_2x1,
};

interface ImgFx { root: string; a: NoteFx; pics: string; images: string; target: CanvasPasteImageTarget }

/** note（canvas 1 枚）と、note の外の画像のフォルダ（Desktop・ダウンロードの代わり） */
function setupImages(): ImgFx {
    const { root, a } = setup();
    const pics = path.join(root, 'pics');
    fs.mkdirSync(pics, { recursive: true });
    for (const [n, b] of Object.entries(IMAGE_BYTES)) { fs.writeFileSync(path.join(pics, n), b); }
    const images = path.join(a.dir, 'images');
    return { root, a, pics, images, target: { canvasPath: a.canvasPath, imageDir: images } };
}

test.describe('AC-11 host: 画像のファイルのパス → canvas の images/ へ写す', () => {
    test('AC-11: 画像のファイルのパス（絶対パス・file://・~/）は images/ へ写して imageSrc（canvas からの相対パス）を返す。中身はそのまま・名前は元のファイル名・元は残る。png・jpg・gif・webp・bmp・avif・svg', () => {
        const e = setupImages();
        const names = Object.keys(IMAGE_BYTES);
        const lines = names.map((n, i) => {
            const p = path.join(e.pics, n);
            return i % 2 === 0 ? p : pathToFileURL(p).href;   // 絶対パスと file://（空白・日本語は percent-encode）を混ぜる
        });
        const rs = resolveCanvasPastePaths([e.a.dir], lines, e.target);
        expect(rs.map((r) => r.path)).toEqual(lines);
        const expected = names.map((n) => 'images/' + n.replace(/\.JPG$/, '.jpg'));   // 拡張子は小文字にそろえる
        expect(rs.map((r) => r.imageSrc)).toEqual(expected);
        for (const r of rs) { expect(r.link).toBeNull(); expect(r.imageError).toBeUndefined(); }
        names.forEach((n, i) => {
            expect(fs.readFileSync(path.join(e.a.dir, expected[i]))).toEqual(IMAGE_BYTES[n]);
            expect(fs.readFileSync(path.join(e.pics, n))).toEqual(IMAGE_BYTES[n]);   // 元は残る（写すだけ）
        });
        // ~/ で始まるパス（webview がパスとして送る形）も
        const prevHome = process.env.HOME;
        process.env.HOME = e.root;
        try {
            const [r] = resolveCanvasPastePaths([e.a.dir], ['~/pics/shot.png'], e.target);
            expect(r.imageSrc).toBe('images/shot-1.png');
        } finally {
            if (prevHome === undefined) { delete process.env.HOME; } else { process.env.HOME = prevHome; }
        }
    });

    test('AC-11: 同じ名前があれば空いた名前にする（上書きしない — 前からある画像・壊れた symlink の名前も避ける）。同じパスを 2 行貼れば 2 枚写す', () => {
        const e = setupImages();
        fs.mkdirSync(e.images, { recursive: true });
        fs.writeFileSync(path.join(e.images, 'shot.png'), 'もとからある画像');
        fs.symlinkSync(path.join(e.root, 'no-such-file.png'), path.join(e.images, 'shot-1.png'));
        const src = path.join(e.pics, 'shot.png');
        const rs = resolveCanvasPastePaths([e.a.dir], [src, src], e.target);
        expect(rs.map((r) => r.imageSrc)).toEqual(['images/shot-2.png', 'images/shot-3.png']);
        expect(fs.readFileSync(path.join(e.images, 'shot.png'), 'utf8')).toBe('もとからある画像');
        expect(fs.lstatSync(path.join(e.images, 'shot-1.png')).isSymbolicLink()).toBe(true);
        expect(fs.existsSync(path.join(e.root, 'no-such-file.png'))).toBe(false);   // 壊れた symlink の先にも書かない
        for (const n of ['shot-2.png', 'shot-3.png']) { expect(fs.readFileSync(path.join(e.images, n))).toEqual(PNG_2x1); }
    });

    test('AC-11: 写すのは普通のファイルで中身が画像の形のものだけ（symlink は先をたどる）。フォルダ・FIFO・中身が画像でない・無いファイル・画像以外の拡張子は文字の付箋（link も imageSrc も無し）。20MB を超えるものは imageError too-large', () => {
        const e = setupImages();
        const p = (n: string) => path.join(e.pics, n);
        fs.mkdirSync(p('folder.png'));
        fs.writeFileSync(p('fake.png'), 'これは画像ではない');
        fs.writeFileSync(path.join(e.root, 'secret.txt'), 'BEGIN PRIVATE KEY');
        fs.symlinkSync(path.join(e.root, 'secret.txt'), p('secret-link.png'));
        fs.symlinkSync(p('shot.png'), p('shot-link.png'));
        fs.symlinkSync(p('folder.png'), p('folder-link.png'));
        fs.writeFileSync(p('notes.txt'), 'テキスト');
        fs.writeFileSync(p('big.png'), PNG_2x1);
        fs.truncateSync(p('big.png'), CANVAS_MAX_IMAGE_BYTES + 1);   // 疎なファイル（読まずに断る）
        let fifo: string | null = p('pipe.png');
        try { execFileSync('mkfifo', [fifo]); } catch { fifo = null; }   // mkfifo の無い OS では FIFO を飛ばす
        const lines = [p('folder.png'), p('fake.png'), p('secret-link.png'), p('folder-link.png'), p('notes.txt'), p('missing.png'), p('big.png'), ...(fifo ? [fifo] : []), p('shot-link.png')];
        const t0 = Date.now();
        const rs = resolveCanvasPastePaths([e.a.dir], lines, e.target);
        expect(Date.now() - t0).toBeLessThan(5000);   // FIFO を開いて止まらない
        const byName = (n: string) => rs[lines.indexOf(p(n))];
        for (const n of ['folder.png', 'fake.png', 'secret-link.png', 'folder-link.png', 'notes.txt', 'missing.png', ...(fifo ? ['pipe.png'] : [])]) {
            expect(byName(n), n).toEqual({ path: p(n), link: null });
        }
        expect(byName('big.png')).toEqual({ path: p('big.png'), link: null, imageError: 'too-large' });
        // symlink の先の画像は中身を写す（images/ に作るのは普通のファイル。symlink を写さない）
        expect(byName('shot-link.png').imageSrc).toBe('images/shot-link.png');
        expect(fs.lstatSync(path.join(e.images, 'shot-link.png')).isFile()).toBe(true);
        expect(fs.readFileSync(path.join(e.images, 'shot-link.png'))).toEqual(PNG_2x1);
        // 写したのはその 1 枚だけ（中身が画像でないもの・秘密の鍵を note に写さない。a.png は note に前からある画像）
        expect(fs.readdirSync(e.images).sort()).toEqual(['a.png', 'shot-link.png']);
    });

    test('AC-11: images を渡さなければ画像のパスも null（写さない）。prepare は画像を写す前に 1 回だけ呼び（画像の行が無ければ呼ばない）、false なら写さずに imageError not-registered', () => {
        const e = setupImages();
        const img = path.join(e.pics, 'shot.png');
        expect(resolveCanvasPastePaths([e.a.dir], [img])).toEqual([{ path: img, link: null }]);
        expect(resolveCanvasPastePaths([e.a.dir], [img], null)).toEqual([{ path: img, link: null }]);
        expect(fs.readdirSync(e.images)).toEqual(['a.png']);   // note に前からある画像だけ

        let calls = 0;
        const counting = { ...e.target, prepare: () => { calls++; return true; } };
        // md・.out・画像でないパスだけ: 呼ばない（台帳を触らない）
        expect(resolveCanvasPastePaths([e.a.dir], [e.a.mdPath, e.a.outPath, path.join(e.pics, 'fake-none.png')], counting).map((r) => r.link)).toEqual([
            L.buildMdLink(e.a.name, e.a.mdId), L.buildOutLink(e.a.name, e.a.outId), null,
        ]);
        expect(calls).toBe(0);
        // 画像が 2 枚 + md: 1 回だけ。md はリンクのまま、画像は写す（並びはそのまま）
        const rs = resolveCanvasPastePaths([e.a.dir], [img, e.a.mdPath, path.join(e.pics, 'anim.gif')], counting);
        expect(calls).toBe(1);
        expect(rs.map((r) => [r.link, r.imageSrc])).toEqual([[null, 'images/shot.png'], [L.buildMdLink(e.a.name, e.a.mdId), undefined], [null, 'images/anim.gif']]);

        // prepare が false（canvas がもう note に無い）: 写さない
        const before = fs.readdirSync(e.images).sort();
        const blocked = resolveCanvasPastePaths([e.a.dir], [img, path.join(e.pics, 'pic.bmp'), e.a.mdPath], { ...e.target, prepare: () => false });
        expect(blocked).toEqual([
            { path: img, link: null, imageError: 'not-registered' },
            { path: path.join(e.pics, 'pic.bmp'), link: null, imageError: 'not-registered' },
            { path: e.a.mdPath, link: L.buildMdLink(e.a.name, e.a.mdId) },
        ]);
        expect(fs.readdirSync(e.images).sort()).toEqual(before);
    });

    test(`AC-11: 1 回に写す画像は ${CANVAS_MAX_PASTE_IMAGES} 枚まで（host を止めない）。超えた行は文字の付箋`, () => {
        const e = setupImages();
        const img = path.join(e.pics, 'shot.png');
        const rs = resolveCanvasPastePaths([e.a.dir], Array.from({ length: CANVAS_MAX_PASTE_IMAGES + 2 }, () => img), e.target);
        expect(rs.filter((r) => r.imageSrc).length).toBe(CANVAS_MAX_PASTE_IMAGES);
        expect(rs.slice(CANVAS_MAX_PASTE_IMAGES)).toEqual([{ path: img, link: null }, { path: img, link: null }]);
        expect(fs.readdirSync(e.images).filter((n) => n !== 'a.png').length).toBe(CANVAS_MAX_PASTE_IMAGES);
    });
});
