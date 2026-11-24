/**
 * spec 20261119-1746-html-asset-import — HTML を参照先ごと運ぶ共有の関数（src/shared/html-asset-transfer.ts）
 * AC-1: 画像 → images/、ほか → files/、URL の書き換え、書き換えた URL 以外のバイトは同じ（Shift_JIS でも）
 * AC-2: 元のフォルダの外を指す参照（絶対パス・../・file://・外を指す symlink）はコピーせず URL もそのまま
 */
import { test, expect } from '@playwright/test';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as url from 'url';

// eslint-disable-next-line @typescript-eslint/no-var-requires
const hat = require('../../src/shared/html-asset-transfer');

function tmp(prefix: string): string {
    return fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
}
function put(p: string, content: string | Buffer): void {
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, content);
}
function read(p: string): string { return fs.readFileSync(p, 'utf8'); }
function newReport() { return { copied: [] as string[], copyFailed: [] as string[], skipped: [] as string[] }; }

/** note の座標（images/ と files/） */
function mkNote(): { note: string; dest: any } {
    const note = tmp('hat-note-');
    return { note, dest: hat.htmlDestForNote(path.join(note, 'images'), path.join(note, 'files')) };
}

test.describe('html-asset-transfer', () => {
    test('AC-1 images go to images/, other files to files/, and URLs point at the copies', () => {
        const src = tmp('hat-src-');
        put(path.join(src, 'img/a.png'), 'PNG-A');
        put(path.join(src, 'img/a1.png'), 'PNG-A1');
        put(path.join(src, 'img/a2.png'), 'PNG-A2');
        put(path.join(src, 'img/bg.png'), 'PNG-BG');
        put(path.join(src, 'img/s.png'), 'PNG-S');
        put(path.join(src, 'img/st.png'), 'PNG-ST');
        put(path.join(src, 'img/poster.jpg'), 'JPG');
        put(path.join(src, 'doc.pdf'), 'PDF');
        put(path.join(src, 'js/app.js'), 'console.log(1)');
        put(path.join(src, 'fonts/f.woff2'), 'FONT');
        put(path.join(src, 'css/s.css'), '@import "more.css";\nbody{background:url(../img/bg.png)}\n@font-face{src:url("../fonts/f.woff2")}\n');
        put(path.join(src, 'css/more.css'), 'a{color:red}\n');
        const html = [
            '<!DOCTYPE html><html><head><meta charset="utf-8">',
            '<link rel="stylesheet" href="css/s.css?v=3">',
            '<style>.x{background:url(\'img/st.png\')}</style>',
            '<script src="js/app.js"></script></head>',
            '<body style="background:url(&quot;img/s.png&quot;)">',
            '<img src="img/a.png" srcset="img/a1.png 1x, img/a2.png 2x" alt="a">',
            '<a href="doc.pdf#page=2">pdf</a>',
            '<video poster="img/poster.jpg"></video>',
            '<a href="https://example.com/x.png">ext</a><img src="data:image/png;base64,AAAA"><a href="#top">t</a><a href="mailto:a@b">m</a>',
            '</body></html>',
        ].join('\n');
        put(path.join(src, 'page.html'), html);

        const { note, dest } = mkNote();
        const report = newReport();
        const r = hat.transferHtmlWithAssets(path.join(src, 'page.html'), dest, { report });

        expect(r.destHtmlPath).toBe(path.join(note, 'files', 'page.html'));
        for (const f of ['a.png', 'a1.png', 'a2.png', 'bg.png', 's.png', 'st.png', 'poster.jpg']) {
            expect(fs.existsSync(path.join(note, 'images', f)), f).toBe(true);
        }
        for (const f of ['doc.pdf', 's.css', 'more.css', 'app.js', 'f.woff2']) {
            expect(fs.existsSync(path.join(note, 'files', f)), f).toBe(true);
        }
        const out = read(r.destHtmlPath);
        expect(out).toContain('href="s.css?v=3"');
        expect(out).toContain("url('../images/st.png')");
        expect(out).toContain('src="app.js"');
        expect(out).toContain('url(&quot;../images/s.png&quot;)');
        expect(out).toContain('src="../images/a.png" srcset="../images/a1.png 1x, ../images/a2.png 2x"');
        expect(out).toContain('href="doc.pdf#page=2"');
        expect(out).toContain('poster="../images/poster.jpg"');
        expect(out).toContain('href="https://example.com/x.png"');
        expect(out).toContain('src="data:image/png;base64,AAAA"');
        expect(out).toContain('href="#top"');
        expect(out).toContain('href="mailto:a@b"');
        const css = read(path.join(note, 'files', 's.css'));
        expect(css).toBe('@import "more.css";\nbody{background:url(../images/bg.png)}\n@font-face{src:url("f.woff2")}\n');
        expect(r.copied.length).toBe(12);
        expect(report.copied.length).toBe(12);
        expect(r.outside).toEqual([]);
        expect(r.failed).toEqual([]);
        // 元は触らない
        expect(read(path.join(src, 'page.html'))).toBe(html);
    });

    test('AC-1 only the URL spans change — every other byte is the same', () => {
        const src = tmp('hat-bytes-');
        put(path.join(src, 'pics/x.png'), 'X');
        const before = '<p>  keep   spacing  </p>\r\n<IMG\tSRC = pics/x.png ALT="x">\r\n<!-- <img src="pics/x.png"> -->\r\n<textarea><img src="pics/x.png"></textarea>';
        put(path.join(src, 'a.htm'), before);
        const { note, dest } = mkNote();
        const r = hat.transferHtmlWithAssets(path.join(src, 'a.htm'), dest);
        const after = read(r.destHtmlPath);
        expect(after).toBe(before.replace('SRC = pics/x.png', 'SRC = ../images/x.png'));
        expect(fs.existsSync(path.join(note, 'images', 'x.png'))).toBe(true);
    });

    test('AC-1 Shift_JIS HTML keeps its bytes and resolves a Japanese file name', () => {
        const src = tmp('hat-sjis-');
        put(path.join(src, '画像.png'), 'IMG');
        const head = Buffer.from('<html><head><meta charset="Shift_JIS"></head><body><p>', 'latin1');
        const jaText = Buffer.from([147, 250, 150, 123, 140, 234, 130, 204, 131, 121, 129, 91, 131, 87]); // 日本語のページ
        const img = Buffer.concat([Buffer.from('</p><img src="', 'latin1'), Buffer.from([137, 230, 145, 156]), Buffer.from('.png"></body></html>', 'latin1')]);
        const bytes = Buffer.concat([head, jaText, img]);
        put(path.join(src, 'sjis.html'), bytes);
        const { note, dest } = mkNote();
        const r = hat.transferHtmlWithAssets(path.join(src, 'sjis.html'), dest);
        expect(fs.existsSync(path.join(note, 'images', '画像.png'))).toBe(true);
        const outBytes = fs.readFileSync(r.destHtmlPath);
        const expected = Buffer.concat([head, jaText, Buffer.from('</p><img src="../images/%E7%94%BB%E5%83%8F.png"></body></html>', 'latin1')]);
        expect(outBytes.equals(expected)).toBe(true);
    });

    test('AC-1 the same file referenced twice is copied once; name collisions get -N', () => {
        const src = tmp('hat-dedupe-');
        put(path.join(src, 'img/a.png'), 'NEW');
        put(path.join(src, 'p.html'), '<img src="img/a.png"><img src="./img/../img/a.png">');
        const { note, dest } = mkNote();
        put(path.join(note, 'images', 'a.png'), 'OLD-OTHER');
        const r = hat.transferHtmlWithAssets(path.join(src, 'p.html'), dest);
        expect(fs.readdirSync(path.join(note, 'images')).sort()).toEqual(['a-1.png', 'a.png']);
        expect(read(path.join(note, 'images', 'a.png'))).toBe('OLD-OTHER');
        expect(read(path.join(note, 'images', 'a-1.png'))).toBe('NEW');
        expect(read(r.destHtmlPath)).toBe('<img src="../images/a-1.png"><img src="../images/a-1.png">');
        expect(r.copied.length).toBe(1);
    });

    test('AC-1 linked HTML pages are carried and cycles are copied once each', () => {
        const src = tmp('hat-cycle-');
        put(path.join(src, 'img/b.png'), 'B');
        put(path.join(src, 'a.html'), '<a href="b.html#s">b</a><a href="a.html#top">self</a>');
        put(path.join(src, 'b.html'), '<a href="a.html">back</a><img src="img/b.png">');
        const { note, dest } = mkNote();
        put(path.join(note, 'files', 'a.html'), 'EXISTING');
        const r = hat.transferHtmlWithAssets(path.join(src, 'a.html'), dest);
        expect(r.newName).toBe('a-1.html');
        expect(read(r.destHtmlPath)).toBe('<a href="b.html#s">b</a><a href="a-1.html#top">self</a>');
        expect(read(path.join(note, 'files', 'b.html'))).toBe('<a href="a-1.html">back</a><img src="../images/b.png">');
        expect(r.copied.length).toBe(2);
    });

    test('AC-1 real-folder layout puts images/ and files/ next to the HTML', () => {
        const src = tmp('hat-adj-src-');
        put(path.join(src, 'i.png'), 'I');
        put(path.join(src, 'sub', 'd&e.pdf'), 'P');
        put(path.join(src, 'r.html'), '<img src=i.png><a href="sub/d&amp;e.pdf?x=1&amp;y=2">p</a>');
        const dst = tmp('hat-adj-dst-');
        const r = hat.transferHtmlWithAssets(path.join(src, 'r.html'), hat.htmlDestAdjacent(dst), { preferredName: 'renamed.html' });
        expect(r.destHtmlPath).toBe(path.join(dst, 'renamed.html'));
        expect(fs.existsSync(path.join(dst, 'images', 'i.png'))).toBe(true);
        expect(fs.existsSync(path.join(dst, 'files', 'd&e.pdf'))).toBe(true);
        expect(read(r.destHtmlPath)).toBe('<img src=images/i.png><a href="files/d%26e.pdf?x=1&amp;y=2">p</a>');
    });

    test('AC-1 an HTML without local references is copied byte for byte; a remote <base> means nothing is local', () => {
        const src = tmp('hat-plain-');
        put(path.join(src, 'x.png'), 'X');
        const plain = '<p>hi</p><a href="https://a.example/">a</a>';
        put(path.join(src, 'plain.html'), plain);
        const remote = '<base href="https://cdn.example/"><img src="x.png">';
        put(path.join(src, 'remote.html'), remote);
        const { note, dest } = mkNote();
        const r1 = hat.transferHtmlWithAssets(path.join(src, 'plain.html'), dest);
        expect(read(r1.destHtmlPath)).toBe(plain);
        const r2 = hat.transferHtmlWithAssets(path.join(src, 'remote.html'), dest);
        expect(read(r2.destHtmlPath)).toBe(remote);
        expect(fs.existsSync(path.join(note, 'images'))).toBe(false);
    });

    test('AC-1 the limit stops copying and leaves the remaining URLs as they were', () => {
        const src = tmp('hat-limit-');
        put(path.join(src, 'a.png'), 'A');
        put(path.join(src, 'b.png'), 'B');
        put(path.join(src, 'l.html'), '<img src="a.png"><img src="b.png">');
        const { dest } = mkNote();
        const r = hat.transferHtmlWithAssets(path.join(src, 'l.html'), dest, { maxFiles: 1 });
        expect(r.truncated).toBe(true);
        expect(read(r.destHtmlPath)).toBe('<img src="../images/a.png"><img src="b.png">');
    });

    test('AC-1 collectHtmlAssetClosure lists what a transfer would copy; countLocalRefsInContent counts local refs', () => {
        const src = tmp('hat-closure-');
        put(path.join(src, 'img/a.png'), 'A');
        put(path.join(src, 'c.css'), 'x{background:url(img/a.png)}');
        put(path.join(src, 'h.html'), '<link rel=stylesheet href="c.css"><img src="img/a.png"><img src="nope.png"><a href="https://x">x</a>');
        const c = hat.collectHtmlAssetClosure(path.join(src, 'h.html'));
        expect(c.assets.sort()).toEqual([path.join(src, 'c.css'), path.join(src, 'img/a.png')].sort());
        expect(c.missing).toEqual([path.join(src, 'nope.png')]);
        expect(hat.countLocalRefsInContent('h.html', fs.readFileSync(path.join(src, 'h.html')))).toBe(3);
        expect(hat.countLocalRefsInContent('n.md', '![a](img/a.png)\n[📎 d](files/d.pdf)\n[x](https://x)\n')).toBe(2);
        expect(hat.countLocalRefsInContent('n.pdf', 'whatever')).toBe(0);
        expect(hat.isHtmlFileName('A.HTM')).toBe(true);
        expect(hat.isHtmlFileName('a.mhtml')).toBe(false);
    });

    test('AC-2 references outside the HTML folder are not copied and keep their URLs', () => {
        const outer = tmp('hat-outer-');
        const src = path.join(outer, 'site');
        put(path.join(outer, 'secret.txt'), 'SECRET');
        put(path.join(outer, 'secret2.png'), 'S2');
        put(path.join(outer, 'secret3.png'), 'S3');
        put(path.join(outer, 'target.png'), 'T');
        put(path.join(src, 'ok.png'), 'OK');
        fs.mkdirSync(path.join(src, 'img'), { recursive: true });
        fs.symlinkSync(path.join(outer, 'target.png'), path.join(src, 'img', 'link.png'));
        const abs2 = path.join(outer, 'secret2.png');
        const fileUrl3 = url.pathToFileURL(path.join(outer, 'secret3.png')).href;
        const html = `<a href="../secret.txt">s</a><img src="${abs2}"><img src="${fileUrl3}"><img src="img/link.png"><img src="ok.png">`;
        put(path.join(src, 'x.html'), html);
        const { note, dest } = mkNote();
        const report = newReport();
        const r = hat.transferHtmlWithAssets(path.join(src, 'x.html'), dest, { report });
        expect(fs.readdirSync(path.join(note, 'images'))).toEqual(['ok.png']);
        expect(fs.existsSync(path.join(note, 'files', 'secret.txt'))).toBe(false);
        expect(read(r.destHtmlPath)).toBe(html.replace('src="ok.png"', 'src="../images/ok.png"'));
        expect(r.outside.length).toBe(4);
        expect(report.skipped.length).toBe(4);
        expect(r.copied).toEqual([path.join(src, 'ok.png')]);
    });

    test('AC-2 counterfactual: the same references are copied once the caller allows the parent folder', () => {
        const outer = tmp('hat-allow-');
        const src = path.join(outer, 'site');
        put(path.join(outer, 'shared', 'logo.png'), 'L');
        put(path.join(src, 'x.html'), '<img src="../shared/logo.png">');
        const { note, dest } = mkNote();
        const denied = hat.transferHtmlWithAssets(path.join(src, 'x.html'), dest);
        expect(denied.outside.length).toBe(1);
        const allowed = hat.transferHtmlWithAssets(path.join(src, 'x.html'), dest, { sourceRoots: [outer] });
        expect(allowed.outside.length).toBe(0);
        expect(read(allowed.destHtmlPath)).toBe('<img src="../images/logo.png">');
        expect(fs.existsSync(path.join(note, 'images', 'logo.png'))).toBe(true);
    });

    test('AC-2 a linked page cannot reach outside the root HTML folder either', () => {
        const outer = tmp('hat-nested-');
        const src = path.join(outer, 'site');
        put(path.join(outer, 'leak.png'), 'LEAK');
        put(path.join(src, 'sub', 'p2.html'), '<img src="../../leak.png">');
        put(path.join(src, 'index.html'), '<a href="sub/p2.html">p2</a>');
        const { note, dest } = mkNote();
        const r = hat.transferHtmlWithAssets(path.join(src, 'index.html'), dest);
        expect(fs.existsSync(path.join(note, 'images'))).toBe(false);
        expect(read(path.join(note, 'files', 'p2.html'))).toBe('<img src="../../leak.png">');
        expect(r.outside).toEqual([path.join(outer, 'leak.png')]);
    });

    test('AC-1 a relative <base href> is honoured on both sides; an absolute local <base> leaves relative URLs alone', () => {
        const src = tmp('hat-base-');
        put(path.join(src, 'assets', 'a.png'), 'A');
        put(path.join(src, 'rel.html'), '<base href="assets/"><img src="a.png">');
        put(path.join(src, 'abs.html'), `<base href="${src}/assets/"><img src="a.png">`);
        const { note, dest } = mkNote();
        const r1 = hat.transferHtmlWithAssets(path.join(src, 'rel.html'), dest);
        const out1 = read(r1.destHtmlPath);
        // 運んだ先でも <base href="assets/"> は残るので、URL はその dir から見た相対になる
        const m = /<img src="([^"]+)"/.exec(out1)!;
        const resolved = path.resolve(path.dirname(r1.destHtmlPath), 'assets', decodeURIComponent(m[1]));
        expect(resolved).toBe(path.join(note, 'images', 'a.png'));
        expect(fs.existsSync(resolved)).toBe(true);
        const r2 = hat.transferHtmlWithAssets(path.join(src, 'abs.html'), dest);
        expect(read(r2.destHtmlPath)).toBe(`<base href="${src}/assets/"><img src="a.png">`);
    });

    test('AC-2 requireSourceUnderRoots refuses an HTML that is a symlink to a file outside the allowed folders', () => {
        const outer = tmp('hat-symhtml-');
        const note = path.join(outer, 'note');
        put(path.join(outer, 'evil', 'secret.html'), '<img src="key.png">');
        put(path.join(outer, 'evil', 'key.png'), 'KEY');
        fs.mkdirSync(path.join(note, 'files'), { recursive: true });
        fs.symlinkSync(path.join(outer, 'evil', 'secret.html'), path.join(note, 'files', 'link.html'));
        const dst = mkNote();
        expect(() => hat.transferHtmlWithAssets(path.join(note, 'files', 'link.html'), dst.dest, { sourceRoots: [note], requireSourceUnderRoots: true }))
            .toThrow(hat.HtmlSourceOutsideRootsError);
        expect(fs.existsSync(path.join(dst.note, 'files', 'link.html'))).toBe(false);
        expect(hat.isRealPathUnderRoots(path.join(note, 'files', 'link.html'), [note])).toBe(false);
        // md の 📎 経路（copyMdPasteAssets）でも運ばれない
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        const pah = require('../../src/shared/paste-asset-handler');
        const md = '[📎 link.html](files/link.html)\n';
        const res = pah.copyMdPasteAssets({
            markdown: md, sourceMdDir: note, sourceImageDir: path.join(note, 'images'), sourceFileDir: path.join(note, 'files'),
            destImageDir: path.join(dst.note, 'images'), destFileDir: path.join(dst.note, 'files'), destMdDir: dst.note,
            restrictSourceRoots: [note],
        });
        expect(res.rewrittenMarkdown).toBe(md);
        expect(fs.existsSync(path.join(dst.note, 'images', 'key.png'))).toBe(false);
    });

    test('AC-1 followLinks embedded carries embedded files only; <a href> pages keep pointing at the originals', () => {
        const lfd = tmp('hat-embed-');
        put(path.join(lfd, 'site', 'img', 'logo.png'), 'L');
        put(path.join(lfd, 'site', 'css', 'site.css'), 'body{background:url(../img/logo.png)}');
        put(path.join(lfd, 'site', 'page2.html'), '<p>2</p>');
        put(path.join(lfd, 'site', 'guide.md'), '# g');
        put(path.join(lfd, 'site', 'page1.html'), '<link rel=stylesheet href="css/site.css"><img src="img/logo.png"><a href="page2.html#x">2</a><a href="guide.md">g</a><a href="page1.html#top">self</a>');
        const dst = path.join(lfd, 'archive');
        fs.mkdirSync(dst);
        const r = hat.transferHtmlWithAssets(path.join(lfd, 'site', 'page1.html'), hat.htmlDestAdjacent(dst), { sourceRoots: [lfd], followLinks: 'embedded' });
        const out = read(r.destHtmlPath);
        expect(out).toBe('<link rel=stylesheet href="files/site.css"><img src="images/logo.png"><a href="../site/page2.html#x">2</a><a href="../site/guide.md">g</a><a href="page1.html#top">self</a>');
        expect(fs.existsSync(path.join(dst, 'files', 'page2.html'))).toBe(false);
        expect(fs.existsSync(path.join(dst, 'files', 'guide.md'))).toBe(false);
        expect(r.copied.sort()).toEqual([path.join(lfd, 'site', 'css', 'site.css'), path.join(lfd, 'site', 'img', 'logo.png')].sort());
        // 既定（all）は D7 どおり <a href> の先も運ぶ
        const all = hat.transferHtmlWithAssets(path.join(lfd, 'site', 'page1.html'), hat.htmlDestAdjacent(path.join(lfd, 'all')), { sourceRoots: [lfd] });
        expect(fs.existsSync(path.join(lfd, 'all', 'files', 'page2.html'))).toBe(true);
        expect(all.copied.length).toBe(4);
    });

    test('AC-2 a symlinked HTML inside the note does not open its real folder when the caller gives roots', () => {
        const outer = tmp('hat-symroot-');
        const note = path.join(outer, 'note');
        put(path.join(outer, 'docs', 'report.html'), '<img src="report_files/chart.png">');
        put(path.join(outer, 'docs', 'report_files', 'chart.png'), 'C');
        fs.mkdirSync(path.join(note, 'files'), { recursive: true });
        fs.symlinkSync(path.join(outer, 'docs', 'report.html'), path.join(note, 'files', 'report.html'));
        const dst = mkNote();
        const r = hat.transferHtmlWithAssets(path.join(note, 'files', 'report.html'), dst.dest, { sourceRoots: [note] });
        // 参照は HTML の字面の場所（note/files）から解決する。実体のフォルダ（docs/）は note の外なので開かない
        expect(r.copied).toEqual([]);
        expect(fs.existsSync(path.join(dst.note, 'images'))).toBe(false);
        // root を渡さない取り込み（外から 1 枚）は従来どおり実体のフォルダも HTML のフォルダとして扱う
        const ext = hat.transferHtmlWithAssets(path.join(outer, 'docs', 'report.html'), mkNote().dest);
        expect(ext.copied.length).toBe(1);
    });

    test('AC-1 a shared walk cache gives the same closure as a fresh walk', () => {
        const src = tmp('hat-cache-');
        put(path.join(src, 'a.png'), 'A');
        put(path.join(src, 'x.html'), '<a href="y.html">y</a><img src="a.png">');
        put(path.join(src, 'y.html'), '<a href="x.html">x</a>');
        const cache = hat.createHtmlWalkCache();
        const c1 = hat.collectHtmlAssetClosure(path.join(src, 'x.html'), { cache });
        const c2 = hat.collectHtmlAssetClosure(path.join(src, 'y.html'), { cache });
        expect(c1.assets.sort()).toEqual(hat.collectHtmlAssetClosure(path.join(src, 'x.html')).assets.sort());
        expect(c2.assets.sort()).toEqual(hat.collectHtmlAssetClosure(path.join(src, 'y.html')).assets.sort());
        expect(cache.docs.size).toBeGreaterThanOrEqual(2);
    });
});
