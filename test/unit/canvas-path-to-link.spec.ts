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
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { pathToFileURL } from 'url';
import { NotesFileManager } from '../../src/shared/notes-file-manager';
import { resolveCanvasPastePaths, canvasPasteLineToAbsPath } from '../../src/shared/notes-canvas-host';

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
