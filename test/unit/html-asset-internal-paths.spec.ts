/**
 * spec 20261119-1746-html-asset-import — Fractal の中の経路（paths.md の B 節: C1〜C7・E1〜E3）
 * AC-5: 別の note へのコピー・同じ note の中の複製・export は HTML と参照先をそろえて運び、運んだ先で解決できる。
 *       同じ note の中の移動は実体を動かさない。HTML でないファイルの扱いは今までどおり。
 *
 * 先頭の道具（assertHtmlResolves / makeHtmlInNote ほか）は、後から足す経路（NMH の cell）でもそのまま使う。
 * 解決の判定は html-asset-refs（正典のトークナイザ）で URL を拾い、HTML の場所から実際に resolve して確かめる。
 */
import { test, expect } from '@playwright/test';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as url from 'url';

// eslint-disable-next-line @typescript-eslint/no-var-requires
const pah = require('../../src/shared/paste-asset-handler');
// eslint-disable-next-line @typescript-eslint/no-var-requires
const mdExport = require('../../src/shared/md-export-core');
// eslint-disable-next-line @typescript-eslint/no-var-requires
const folderExport = require('../../src/shared/folder-export');
// eslint-disable-next-line @typescript-eslint/no-var-requires
const hat = require('../../src/shared/html-asset-transfer');
// eslint-disable-next-line @typescript-eslint/no-var-requires
const refsLib = require('../../src/shared/html-asset-refs');

// ─────────────────────────────────────────────────────────────────────────────
// 共通の道具
// ─────────────────────────────────────────────────────────────────────────────

function tmpDir(prefix: string): string {
    return fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
}
function put(p: string, content: string | Buffer): string {
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, content);
    return p;
}
function read(p: string): string { return fs.readFileSync(p, 'utf8'); }
function isUnder(p: string, root: string): boolean {
    const r = path.resolve(root);
    const t = path.resolve(p);
    return t === r || t.startsWith(r + path.sep);
}
/** dir の下の全ファイル（相対・'/' 区切り・並べ替え済み）。無ければ [] */
function listFiles(dir: string): string[] {
    const out: string[] = [];
    const walk = (d: string, rel: string): void => {
        if (!fs.existsSync(d)) { return; }
        for (const e of fs.readdirSync(d, { withFileTypes: true })) {
            const r = rel ? `${rel}/${e.name}` : e.name;
            if (e.isDirectory()) { walk(path.join(d, e.name), r); } else { out.push(r); }
        }
    };
    walk(dir, '');
    return out.sort();
}
/** md 本文のリンク先（![]() / []()）のうち、ローカルのものを md の場所から resolve した絶対パス */
function mdLinkTargets(mdAbs: string): string[] {
    const body = read(mdAbs);
    return Array.from(body.matchAll(/\]\(([^)\s]+)\)/g)).map((m) => m[1])
        .filter((u) => !/^[a-z][a-z0-9+.-]*:/i.test(u) && !u.startsWith('#'))
        .map((u) => path.resolve(path.dirname(mdAbs), decodeURIComponent(u.split(/[?#]/)[0])));
}

interface ResolvedRef { doc: string; raw: string; abs: string }

/**
 * HTML（とその中からたどれる HTML・CSS）のローカル URL を html-asset-refs で拾い、
 * すべて実在のファイルに解決することを確かめる（ファイルがあるだけでなく、URL がそれを指していること）。
 * - within: 解決先がこのフォルダの中にある（運んだ先で閉じている）
 * - notIn: 解決先がこのどれでもない（元の実体を共有していない = 1:1 の複製）
 * - keep: 外を指すので元のまま残るべき URL（raw）。実在・within・notIn を見ず、たどらない
 *   （URL を変えないので、運んだ先からは解決しないことがある — D2）
 * @returns 拾った参照（doc = その URL が書かれたファイル、abs = 解決先）。文書順・たどった順
 */
function assertHtmlResolves(htmlAbs: string, opts: { within?: string; notIn?: string[]; keep?: string[] } = {}): ResolvedRef[] {
    expect(fs.existsSync(htmlAbs), `HTML が無い: ${htmlAbs}`).toBe(true);
    const notIn = new Set((opts.notIn || []).map((p) => fs.realpathSync(p)));
    const out: ResolvedRef[] = [];
    const seen = new Set<string>();
    const queue = [path.resolve(htmlAbs)];
    while (queue.length > 0) {
        const doc = queue.shift()!;
        if (seen.has(doc)) { continue; }
        seen.add(doc);
        const text = fs.readFileSync(doc).toString('latin1');
        const refs = /\.css$/i.test(doc) ? refsLib.scanCssRefs(text) : refsLib.scanHtmlRefs(text).refs;
        for (const r of refs) {
            // 文字参照は HTML の属性（style 属性の中の CSS を含む）だけ戻す（エンジンと同じ）
            const entity = !(r.kind === 'css-url' || r.kind === 'css-import') || r.attr === 'style';
            const utf8 = Buffer.from(r.raw, 'latin1').toString('utf8');
            const u = (entity ? refsLib.decodeEntities(utf8) : utf8).trim();
            if (!refsLib.isLocalRef(u)) { continue; }
            const p = refsLib.splitRefSuffix(u.replace(/\\/g, '/')).path;
            let abs: string;
            if (/^file:/i.test(p)) {
                abs = url.fileURLToPath(p);
            } else {
                let dec = p;
                try { dec = decodeURIComponent(p); } catch { /* そのまま */ }
                abs = path.isAbsolute(dec) ? path.normalize(dec) : path.resolve(path.dirname(doc), dec);
            }
            out.push({ doc, raw: r.raw, abs });
            if ((opts.keep || []).includes(r.raw)) { continue; }
            const where = `${path.basename(doc)}: "${r.raw}" → ${abs}`;
            expect(fs.existsSync(abs) && fs.statSync(abs).isFile(), `解決しない ${where}`).toBe(true);
            if (opts.within) { expect(isUnder(abs, opts.within), `運び先の外を指す ${where}`).toBe(true); }
            expect(notIn.has(fs.realpathSync(abs)), `元の実体を共有している ${where}`).toBe(false);
            if (/\.(html?|css)$/i.test(abs)) { queue.push(abs); }
        }
    }
    return out;
}

/**
 * note（flat: <note>/images・<note>/files）に HTML を置く。<note>/files/<name> が
 *   s.css（link stylesheet — 中で ../images/bg.png）・../images/a.png（img）・doc.pdf#p=2（a href）を参照する。
 * outside を渡すと、その URL の <img> も足す（D2 の外を指すもの。コピーされず URL も残るべき）。
 */
function makeHtmlInNote(note: string, name = 'page.html', outside?: string): { html: string; assets: string[]; body: string } {
    const assets = [
        put(path.join(note, 'images', 'a.png'), 'PNG-A'),
        put(path.join(note, 'images', 'bg.png'), 'PNG-BG'),
        put(path.join(note, 'files', 's.css'), 'body{background:url(../images/bg.png)}\n'),
        put(path.join(note, 'files', 'doc.pdf'), 'PDF-DOC'),
    ];
    const body = '<!DOCTYPE html><html><head><meta charset="utf-8"><link rel="stylesheet" href="s.css"></head><body>\n'
        + '<img src="../images/a.png" alt="a"> <a href="doc.pdf#p=2">pdf</a> <a href="https://example.com/">ext</a>\n'
        + (outside ? `<img src="${outside}">\n` : '')
        + '</body></html>\n';
    const html = put(path.join(note, 'files', name), body);
    return { html, assets, body };
}

/** note の座標（TransferCoords の半分）: md は note 直下、images/・files/ */
function noteHalf(note: string) {
    return { mdDir: note, imageDir: path.join(note, 'images'), fileDir: path.join(note, 'files') };
}
function newReport() { return { copied: [] as string[], copyFailed: [] as string[], skipped: [] as string[] }; }

// ─────────────────────────────────────────────────────────────────────────────
// C1 handleFileAsset（outliner node の filePath: cmd+c / cmd+x → cmd+v・Duplicate・MCP の転送）
// ─────────────────────────────────────────────────────────────────────────────

test.describe('C1 handleFileAsset', () => {
    test('AC-5 C1 copying an HTML node attachment to another note carries its images and files (N1 / N3 / N5)', () => {
        const parent = tmpDir('hip-c1-');
        const A = path.join(parent, 'noteA');
        const B = path.join(parent, 'noteB');
        put(path.join(parent, 'secret.png'), 'SECRET');               // note A の外
        const { html, body } = makeHtmlInNote(A, 'page.html', '../../secret.png');
        put(path.join(A, 'files', 'report.pdf'), 'PDF-REPORT');
        put(path.join(B, 'images', 'a.png'), 'OTHER-A');               // 運び先の同名の別物 → -1 になるべき

        const r = pah.handleFileAsset({
            srcOutDir: A, srcFileDir: path.join(A, 'files'),
            destOutDir: B, destFileDir: path.join(B, 'files'),
            filePath: 'files/page.html', useCollisionSuffix: true, sameDirSkip: false,
        });
        expect(r.newFilePath).toBe('files/page.html');
        const dest = path.join(B, 'files', 'page.html');
        const refs = assertHtmlResolves(dest, { within: B, keep: ['../../secret.png'] });
        expect(refs.map((x) => x.raw)).toEqual(['s.css', '../images/a-1.png', 'doc.pdf#p=2', '../../secret.png', '../images/bg.png']);
        expect(read(path.join(B, 'images', 'a-1.png'))).toBe('PNG-A');
        expect(read(path.join(B, 'images', 'a.png'))).toBe('OTHER-A');
        expect(fs.existsSync(path.join(B, 'images', 'secret.png'))).toBe(false); // D2: 外はコピーしない
        expect(r.html.outside).toEqual([path.join(parent, 'secret.png')]);
        expect(r.html.copied.length).toBe(4);
        expect(read(html)).toBe(body);                                  // 元は触らない

        // HTML でないファイルは今までどおり（参照先を探さない・名前を保つ・html は無い）
        const p = pah.handleFileAsset({
            srcOutDir: A, srcFileDir: path.join(A, 'files'),
            destOutDir: B, destFileDir: path.join(B, 'files'),
            filePath: 'files/report.pdf', useCollisionSuffix: true, sameDirSkip: false,
        });
        expect(p).toEqual({ newFilePath: 'files/report.pdf' });
        expect(read(path.join(B, 'files', 'report.pdf'))).toBe('PDF-REPORT');
    });

    test('AC-5 C1 cut: the same files/ is a no-op; across notes the HTML is a new copy, never the existing same-name file (N2)', () => {
        const parent = tmpDir('hip-c1cut-');
        const A = path.join(parent, 'noteA');
        const B = path.join(parent, 'noteB');
        makeHtmlInNote(A);
        put(path.join(A, 'files', 'report.pdf'), 'PDF-REPORT');

        // 同じ note の中の移動（同じ files/）: 実体を動かさない
        const before = listFiles(A);
        const same = pah.handleFileAsset({
            srcOutDir: A, srcFileDir: path.join(A, 'files'), destOutDir: A, destFileDir: path.join(A, 'files'),
            filePath: 'files/page.html', useCollisionSuffix: false, sameDirSkip: true,
        });
        expect(same).toEqual({ newFilePath: 'files/page.html' });
        expect(listFiles(A)).toEqual(before);
        // dir の書き方が違っても（末尾の /）同じ場所への cut なら、HTML の実体はそのまま（新しい複製を作らない）
        const sameish = pah.handleFileAsset({
            srcOutDir: A, srcFileDir: path.join(A, 'files'), destOutDir: A, destFileDir: path.join(A, 'files') + path.sep,
            filePath: 'files/page.html', useCollisionSuffix: false, sameDirSkip: true,
        });
        expect(sameish).toEqual({ newFilePath: 'files/page.html' });
        expect(listFiles(A)).toEqual(before);

        // 別の note への cut: 運び先に同名の別の HTML があっても、それを指さず新しい名前で参照先ごと運ぶ
        put(path.join(B, 'files', 'page.html'), '<p>another page</p>');
        const cut = pah.handleFileAsset({
            srcOutDir: A, srcFileDir: path.join(A, 'files'), destOutDir: B, destFileDir: path.join(B, 'files'),
            filePath: 'files/page.html', useCollisionSuffix: false, sameDirSkip: true,
        });
        expect(cut.newFilePath).toBe('files/page-1.html');
        expect(read(path.join(B, 'files', 'page.html'))).toBe('<p>another page</p>');
        assertHtmlResolves(path.join(B, 'files', 'page-1.html'), { within: B });

        // HTML でないファイルの cut は今までどおり（同名があればそれを指す）
        put(path.join(B, 'files', 'report.pdf'), 'OTHER-PDF');
        const pdf = pah.handleFileAsset({
            srcOutDir: A, srcFileDir: path.join(A, 'files'), destOutDir: B, destFileDir: path.join(B, 'files'),
            filePath: 'files/report.pdf', useCollisionSuffix: false, sameDirSkip: true,
        });
        expect(pdf).toEqual({ newFilePath: 'files/report.pdf' });
        expect(read(path.join(B, 'files', 'report.pdf'))).toBe('OTHER-PDF');
    });

    test('AC-5 C1 the legacy copyFileAsset wrapper (MCP transferOutNodesToOtherNoteCore — N5) carries the HTML too', () => {
        const parent = tmpDir('hip-n5-');
        const A = path.join(parent, 'noteA');
        const B = path.join(parent, 'noteB');
        makeHtmlInNote(A);
        const r = pah.copyFileAsset({
            srcOutDir: A, srcFileDir: path.join(A, 'files'), destOutDir: B, destFileDir: path.join(B, 'files'),
            filePath: 'files/page.html',
        });
        expect(r.newFilePath).toBe('files/page.html');
        assertHtmlResolves(path.resolve(B, r.newFilePath), { within: B });
        expect(r.html.copied.length).toBe(4);
    });

    test('AC-5 C1 outliner node → md paste (runOutlinerNodesPaste) carries an HTML attachment; a same-note move keeps it in place (N7)', () => {
        const parent = tmpDir('hip-n7-');
        const A = path.join(parent, 'noteA');
        const B = path.join(parent, 'noteB');
        makeHtmlInNote(A);
        const destMd = put(path.join(B, 'target.md'), '# T\n');
        const store = {
            nodes: [{ text: 'page', level: 0, filePath: 'files/page.html' }],
            sourcePagesDirPath: A, sourceFileDirPath: path.join(A, 'files'), sourceOutDir: A,
            sourceOutFilePath: path.join(A, 'o.out'), isCut: false,
        };
        const r = pah.runOutlinerNodesPaste({
            plainText: 'page', fallbackNodes: [], destMdPath: destMd, getClipboard: () => store,
            destFilesDir: path.join(B, 'files'), destImagesDir: path.join(B, 'images'),
        });
        expect(r.markdown).toBe('- [📎 page](files/page.html)\n');
        expect(r.html.length).toBe(1);
        expect(r.html[0].name).toBe('page.html');
        put(destMd, r.markdown);
        const [htmlAbs] = mdLinkTargets(destMd);
        assertHtmlResolves(htmlAbs, { within: B });

        // 貼り付け先の画像の置き場が files/ の隣でなくても、HTML の画像は貼り付け先 md の images dir へ
        const C = path.join(parent, 'noteC');
        const destMdC = put(path.join(C, 'target.md'), '# T\n');
        const rc = pah.runOutlinerNodesPaste({
            plainText: 'page', fallbackNodes: [], destMdPath: destMdC, getClipboard: () => store,
            destFilesDir: path.join(C, 'attach'), destImagesDir: path.join(C, 'media'),
        });
        expect(rc.markdown).toBe('- [📎 page](attach/page.html)\n');
        expect(listFiles(path.join(C, 'media'))).toEqual(['a.png', 'bg.png']);
        put(destMdC, rc.markdown);
        assertHtmlResolves(mdLinkTargets(destMdC)[0], { within: C });

        // 同じ note の中の cut（W9 の移動）: 実体を動かさない
        const destMdA = put(path.join(A, 'here.md'), '# H\n');
        const before = listFiles(A);
        const moved = pah.runOutlinerNodesPaste({
            plainText: 'page', fallbackNodes: [], destMdPath: destMdA,
            getClipboard: () => ({ ...store, isCut: true }), isCut: true, canMove: () => true,
            destFilesDir: path.join(A, 'files'), destImagesDir: path.join(A, 'images'),
        });
        expect(moved.moved).toBe(true);
        expect(moved.markdown).toBe('- [📎 page](files/page.html)\n');
        expect(moved.html).toEqual([]);
        expect(listFiles(A)).toEqual(before);
    });
});

// ─────────────────────────────────────────────────────────────────────────────
// C2 / C3 copyMdPasteAssets（md の 📎・subpage closure の 📎）と transferMdWithAssets
// ─────────────────────────────────────────────────────────────────────────────

test.describe('C2 / C3 md の 📎 の HTML', () => {
    test('AC-5 C2 md paste with a 📎 HTML copies its references; outside ones keep their URL even without restrictSourceRoots (N21)', () => {
        const parent = tmpDir('hip-c2-');
        const A = path.join(parent, 'noteA');
        const B = path.join(parent, 'noteB');
        put(path.join(parent, 'secret.png'), 'SECRET');
        const { html, body } = makeHtmlInNote(A, 'page.html', '../../secret.png');
        put(path.join(A, 'files', 'report.pdf'), 'PDF-REPORT');
        put(path.join(B, 'files', 'page.html'), 'EXISTING');
        const md = '# Copied\n\n[📎 page.html](files/page.html)\n\n[📎 report.pdf](files/report.pdf)\n';
        const htmlResults: any[] = [];
        // clipboard の paste 経路: restrictSourceRoots なし（md の資産は今までどおり制限なし）
        const r = pah.copyMdPasteAssets({
            markdown: md, sourceMdDir: A, sourceImageDir: path.join(A, 'images'), sourceFileDir: path.join(A, 'files'),
            destImageDir: path.join(B, 'images'), destFileDir: path.join(B, 'files'), destMdDir: B, htmlResults,
        });
        expect(r.rewrittenMarkdown).toBe('# Copied\n\n[📎 page.html](files/page-1.html)\n\n[📎 report.pdf](files/report.pdf)\n');
        const destMd = put(path.join(B, 'pasted.md'), r.rewrittenMarkdown);
        const [htmlAbs, pdfAbs] = mdLinkTargets(destMd);
        expect(htmlAbs).toBe(path.join(B, 'files', 'page-1.html'));
        assertHtmlResolves(htmlAbs, { within: B, keep: ['../../secret.png'] });
        expect(read(path.join(B, 'files', 'page.html'))).toBe('EXISTING');
        expect(fs.existsSync(path.join(B, 'images', 'secret.png'))).toBe(false); // HTML の本文は非信頼 — paste でも外は運ばない
        expect(htmlResults.map((x) => x.name)).toEqual(['page.html']);
        expect(htmlResults[0].result.outside).toEqual([path.join(parent, 'secret.png')]);
        // HTML でない 📎 は今までどおり
        expect(read(pdfAbs)).toBe('PDF-REPORT');
        expect(read(html)).toBe(body);
    });

    test('AC-5 C2 transferMdWithAssets carries a 📎 HTML to another note and reports every copy (N23 / N18)', () => {
        const parent = tmpDir('hip-c2t-');
        const A = path.join(parent, 'noteA');
        const B = path.join(parent, 'noteB');
        const { html, assets } = makeHtmlInNote(A);
        const srcMd = put(path.join(A, 'x.md'), '# X\n\n[📎 page.html](files/page.html)\n');
        const report = newReport();
        const htmlResults: any[] = [];
        const r = pah.transferMdWithAssets(srcMd, pah.makeTransferCoords(noteHalf(A), noteHalf(B)), undefined, { report, htmlResults });
        expect(Object.keys(r).sort()).toEqual(['destMdPath', 'newName']); // 返り値の shape は変えない
        const [htmlAbs] = mdLinkTargets(r.destMdPath);
        assertHtmlResolves(htmlAbs, { within: B });
        // linkedfd の移動の後始末が使う report: HTML 本体と参照先の全部が copied に出る
        expect(report.copied.slice().sort()).toEqual([html, ...assets].sort());
        expect(report.copyFailed).toEqual([]);
        expect(htmlResults.length).toBe(1);
    });

    test('AC-5 C3 a subpage closure whose md attaches an HTML carries the HTML too (paste and transfer)', () => {
        const parent = tmpDir('hip-c3-');
        const A = path.join(parent, 'noteA');
        const B = path.join(parent, 'noteB');
        const C = path.join(parent, 'noteC');
        makeHtmlInNote(A);
        put(path.join(A, 'sub.md'), '# Sub\n\n[📎 page.html](files/page.html)\n');
        const rootMd = '# Root\n\n[[Sub]](sub.md)\n';
        // clipboard の paste（restrictSourceRoots なし）
        const htmlResults: any[] = [];
        const r = pah.copyMdPasteAssets({
            markdown: rootMd, sourceMdDir: A, sourceImageDir: path.join(A, 'images'), sourceFileDir: path.join(A, 'files'),
            destImageDir: path.join(B, 'images'), destFileDir: path.join(B, 'files'), destMdDir: B, htmlResults,
        });
        expect(r.rewrittenMarkdown).toBe(rootMd);
        expect(read(path.join(B, 'sub.md'))).toBe('# Sub\n\n[📎 page.html](files/page.html)\n');
        const [htmlAbs] = mdLinkTargets(path.join(B, 'sub.md'));
        assertHtmlResolves(htmlAbs, { within: B });
        expect(htmlResults.length).toBe(1);
        // ディスクの md の転送（restrictSourceRoots あり）でも同じ
        const srcRoot = put(path.join(A, 'root.md'), rootMd);
        const report = newReport();
        pah.transferMdWithAssets(srcRoot, pah.makeTransferCoords(noteHalf(A), noteHalf(C)), undefined, { report });
        assertHtmlResolves(mdLinkTargets(path.join(C, 'sub.md'))[0], { within: C });
        expect(report.copied).toContain(path.join(A, 'files', 'page.html'));
    });

    test('AC-5 C3 legacy pages/ layout: the closure md’s HTML may use the note’s images/ (source coordinates, not just the md dir)', () => {
        const parent = tmpDir('hip-c3l-');
        const A = path.join(parent, 'noteA');
        const B = path.join(parent, 'noteB');
        put(path.join(parent, 'secret.png'), 'SECRET');
        makeHtmlInNote(A, 'page.html', '../../secret.png');            // <A>/files/page.html → ../images/a.png
        put(path.join(A, 'pages', 'sub.md'), '# Sub\n\n[📎 page.html](../files/page.html)\n');
        const r = pah.copyMdPasteAssets({
            markdown: '# Root\n\n[[Sub]](sub.md)\n',
            sourceMdDir: path.join(A, 'pages'), sourceImageDir: path.join(A, 'images'), sourceFileDir: path.join(A, 'files'),
            destImageDir: path.join(B, 'images'), destFileDir: path.join(B, 'files'), destMdDir: B,
        });
        expect(r.rewrittenMarkdown).toBe('# Root\n\n[[Sub]](sub.md)\n');
        expect(read(path.join(B, 'sub.md'))).toBe('# Sub\n\n[📎 page.html](files/page.html)\n');
        assertHtmlResolves(path.join(B, 'files', 'page.html'), { within: B, keep: ['../../secret.png'] });
        expect(fs.existsSync(path.join(B, 'images', 'secret.png'))).toBe(false);
    });

    test('AC-5 C2 md → outliner paste (runMdIntoOutlinerPaste) gives the node the carried HTML (N9)', () => {
        const parent = tmpDir('hip-n9-');
        const A = path.join(parent, 'noteA');
        const B = path.join(parent, 'noteB');
        makeHtmlInNote(A);
        const htmlResults: any[] = [];
        const r = pah.runMdIntoOutlinerPaste({
            mdText: '- [📎 page.html](files/page.html)\n',
            sourceContext: { imageDir: path.join(A, 'images'), fileDir: path.join(A, 'files'), mdDir: A },
            isCut: false, destOutDir: B, destPagesDir: B,
            destImagesDir: path.join(B, 'images'), destFilesDir: path.join(B, 'files'), htmlResults,
        });
        expect(r.nodes).toEqual([{ text: 'page.html', level: 0, filePath: 'files/page.html' }]);
        assertHtmlResolves(path.resolve(B, r.nodes[0].filePath), { within: B });
        expect(htmlResults.length).toBe(1);
    });
});

// ─────────────────────────────────────────────────────────────────────────────
// C4 handlePageAssets（page node のコピー・cut・Export folder の md node）
// ─────────────────────────────────────────────────────────────────────────────

test.describe('C4 handlePageAssets', () => {
    test('AC-5 C4 copying a page node carries the page md’s 📎 HTML; a cross-note cut renames it instead of reusing a same-name file (N25)', () => {
        const parent = tmpDir('hip-c4-');
        const A = path.join(parent, 'noteA');
        const B = path.join(parent, 'noteB');
        const C = path.join(parent, 'noteC');
        makeHtmlInNote(A);
        put(path.join(A, 'files', 'report.pdf'), 'PDF-REPORT');
        put(path.join(A, 'p1.md'), '# P\n\n[📎 page.html](files/page.html)\n\n[📎 report.pdf](files/report.pdf)\n');
        const htmlResults: any[] = [];

        // copy（新しい pageId）
        pah.handlePageAssets({
            srcOutDir: A, srcPagesDir: A, destOutDir: B, destPagesDir: B,
            pageId: 'p1', newPageId: 'p2', nodeImages: [], htmlResults,
        });
        const [htmlB, pdfB] = mdLinkTargets(path.join(B, 'p2.md'));
        expect(htmlB).toBe(path.join(B, 'files', 'page.html'));
        assertHtmlResolves(htmlB, { within: B });
        expect(read(pdfB)).toBe('PDF-REPORT');
        expect(htmlResults.length).toBe(1);

        // cut で別の note へ: 同名の別の HTML があれば新しい名前で運び、md のリンクも書き換える
        put(path.join(C, 'files', 'page.html'), '<p>another</p>');
        put(path.join(C, 'files', 'report.pdf'), 'OTHER-PDF');
        pah.handlePageAssets({
            srcOutDir: A, srcPagesDir: A, destOutDir: C, destPagesDir: C,
            pageId: 'p1', newPageId: null, nodeImages: [], sameDirSkip: true,
        });
        expect(read(path.join(C, 'p1.md'))).toBe('# P\n\n[📎 page.html](files/page-1.html)\n\n[📎 report.pdf](files/report.pdf)\n');
        assertHtmlResolves(path.join(C, 'files', 'page-1.html'), { within: C });
        expect(read(path.join(C, 'files', 'page.html'))).toBe('<p>another</p>');
        // HTML でない 📎 の cut は今までどおり（同名の既存を上書きしない・リンクも変えない）
        expect(read(path.join(C, 'files', 'report.pdf'))).toBe('OTHER-PDF');

        // 同じ note の中の cut（同じ pages dir）は何もしない。dir の書き方が違っても（末尾の /）同じ場所なら HTML は動かさない
        const before = listFiles(A);
        pah.handlePageAssets({
            srcOutDir: A, srcPagesDir: A, destOutDir: A, destPagesDir: A,
            pageId: 'p1', newPageId: null, nodeImages: [], sameDirSkip: true,
        });
        expect(listFiles(A)).toEqual(before);
        pah.handlePageAssets({
            srcOutDir: A, srcPagesDir: A, destOutDir: A, destPagesDir: A + path.sep,
            pageId: 'p1', newPageId: null, nodeImages: [], sameDirSkip: true,
        });
        expect(listFiles(A)).toEqual(before);
        expect(read(path.join(A, 'p1.md'))).toContain('(files/page.html)');
    });
});

// ─────────────────────────────────────────────────────────────────────────────
// C5 / C6 / C7 DuplicationCore（同じ note の中の複製 = 参照先も複製 1:1）
// ─────────────────────────────────────────────────────────────────────────────

test.describe('C5〜C7 Duplicate', () => {
    test('AC-5 C5 duplicateFileEntity duplicates an HTML with its own copies of every reference (N20 / N24)', () => {
        const A = tmpDir('hip-c5-');
        const { html, assets, body } = makeHtmlInNote(A);
        put(path.join(A, 'files', 'report.pdf'), 'PDF-REPORT');
        const htmlResults: any[] = [];
        const newName = pah.duplicateFileEntity(path.join(A, 'files'), 'page.html', { htmlResults });
        expect(newName).toBe('page-1.html');
        const refs = assertHtmlResolves(path.join(A, 'files', newName), { within: A, notIn: [html, ...assets] });
        expect(refs.map((r) => r.raw)).toEqual(['s-1.css', '../images/a-1.png', 'doc-1.pdf#p=2', '../images/bg-1.png']);
        expect(read(html)).toBe(body);
        expect(htmlResults.length).toBe(1);
        // HTML でないファイルは今までどおり（同じ dir に -N の 1 つだけ）
        const before = listFiles(A);
        expect(pah.duplicateFileEntity(path.join(A, 'files'), 'report.pdf')).toBe('report-1.pdf');
        expect(listFiles(A)).toEqual([...before, 'files/report-1.pdf'].sort());
    });

    test('AC-5 C6 duplicateMdEntity duplicates a 📎 HTML 1:1 and relinks the copy (N20 / N24 / L9)', () => {
        const A = tmpDir('hip-c6-');
        const { html, assets } = makeHtmlInNote(A);
        put(path.join(A, 'files', 'report.pdf'), 'PDF-REPORT');
        put(path.join(A, 'images', 'pic.png'), 'PIC');
        put(path.join(A, 'x.md'), '# X\n\n![](images/pic.png)\n\n[📎 page.html](files/page.html)\n\n[📎 report.pdf](files/report.pdf)\n');
        const r = pah.duplicateMdEntity(path.join(A, 'x.md'), A);
        expect(read(r.newMdPath)).toBe('# X\n\n![](images/pic-1.png)\n\n[📎 page.html](files/page-1.html)\n\n[📎 report.pdf](files/report-1.pdf)\n');
        const [, htmlCopy] = mdLinkTargets(r.newMdPath);
        assertHtmlResolves(htmlCopy, { within: A, notIn: [html, ...assets] });
        expect(read(path.join(A, 'x.md'))).toContain('(files/page.html)');
    });

    test('AC-5 C7 duplicateOutEntity duplicates an HTML node attachment 1:1 (N20)', () => {
        const A = tmpDir('hip-c7-');
        const { html, assets } = makeHtmlInNote(A);
        put(path.join(A, 'files', 'report.pdf'), 'PDF-REPORT');
        put(path.join(A, 'o.out'), JSON.stringify({
            title: 'O', rootIds: ['n1', 'n2'],
            nodes: {
                n1: { id: 'n1', text: 'page', parentId: null, children: [], filePath: 'files/page.html' },
                n2: { id: 'n2', text: 'r', parentId: null, children: [], filePath: 'files/report.pdf' },
            },
        }, null, 2));
        const r = pah.duplicateOutEntity(path.join(A, 'o.out'), A);
        const dup = JSON.parse(read(r.newOutPath));
        expect(dup.nodes.n1.filePath).toBe('files/page-1.html');
        expect(dup.nodes.n2.filePath).toBe('files/report-1.pdf');
        assertHtmlResolves(path.resolve(A, dup.nodes.n1.filePath), { within: A, notIn: [html, ...assets] });
        expect(JSON.parse(read(path.join(A, 'o.out'))).nodes.n1.filePath).toBe('files/page.html');
    });
});

// ─────────────────────────────────────────────────────────────────────────────
// E1 / E2 / E3 export（bundle の中・Export folder の実フォルダで閉じる）
// ─────────────────────────────────────────────────────────────────────────────

test.describe('E1〜E3 export', () => {
    test('AC-5 E1 export bundle with an HTML file node keeps the HTML and its references inside the bundle', () => {
        const parent = tmpDir('hip-e1-');
        const A = path.join(parent, 'noteA');
        const D = path.join(parent, 'out');
        fs.mkdirSync(D);
        makeHtmlInNote(A);
        put(path.join(A, 'files', 'report.pdf'), 'PDF-REPORT');
        put(path.join(A, 'p1.md'), '# P\n\n[📎 page.html](files/page.html)\n');
        const r = pah.runOutlinerNodesExportBundle({
            nodeId: 'n1',
            nodes: [
                { text: 'page', level: 0, filePath: 'files/page.html' },
                { text: 'r', level: 0, filePath: 'files/report.pdf' },
                { text: 'P', level: 0, isPage: true, pageId: 'p1' },
            ],
            srcOutDir: A, srcPagesDir: A, srcFileDir: path.join(A, 'files'), dest: D,
            generatePageId: () => 'p-new',
        });
        expect(r.ok).toBe(true);
        const bundle = r.bundleDir;
        const md = path.join(bundle, 'n1.md');
        expect(read(md)).toBe('- [📎 page](files/page.html)\n- [📎 r](files/report.pdf)\n- [[P]](p-new.md)\n');
        const [htmlAbs, pdfAbs] = mdLinkTargets(md);
        assertHtmlResolves(htmlAbs, { within: bundle });
        expect(read(pdfAbs)).toBe('PDF-REPORT');
        // page md の 📎 の HTML も bundle の中（files/ + images/）で閉じる
        const [pageHtml] = mdLinkTargets(path.join(bundle, 'p-new.md'));
        expect(pageHtml).toBe(path.join(bundle, 'files', 'page-1.html'));
        assertHtmlResolves(pageHtml, { within: bundle });
        expect(r.html.map((x: any) => x.name)).toEqual(['page.html', 'page.html']);
    });

    test('AC-5 E3 md export bundle carries a 📎 HTML with its references and does not overwrite them with later attachments', () => {
        const parent = tmpDir('hip-e3-');
        const A = path.join(parent, 'noteA');
        const D = path.join(parent, 'out');
        fs.mkdirSync(D);
        makeHtmlInNote(A);
        put(path.join(A, 'images', 'pic.png'), 'PIC');
        put(path.join(A, 'files', 'sub', 's.css'), 'OTHER-CSS');       // HTML の s.css と同名の別物
        put(path.join(A, 'x.md'), '# X\n\n![](images/pic.png)\n\n[📎 page.html](files/page.html)\n\n[📎 s.css](files/sub/s.css)\n');
        const r = mdExport.exportBundle({
            rootMdAbs: path.join(A, 'x.md'), dest: D,
            options: { includeChildren: false, recurseChildren: false, includeLinks: false, recurseLinks: false },
        });
        expect(r.ok).toBe(true);
        const bundle = r.bundleDir;
        const md = path.join(bundle, 'x.md');
        expect(read(md)).toBe('# X\n\n![](images/pic.png)\n\n[📎 page.html](files/page.html)\n\n[📎 s.css](files/s-1.css)\n');
        const [, htmlAbs, cssAbs] = mdLinkTargets(md);
        const refs = assertHtmlResolves(htmlAbs, { within: bundle });
        expect(read(refs.find((x) => x.raw === 's.css')!.abs)).toContain('url(../images/bg.png)');
        expect(read(cssAbs)).toBe('OTHER-CSS');
        expect(listFiles(bundle)).toEqual(['files/doc.pdf', 'files/page.html', 'files/s-1.css', 'files/s.css',
            'images/a.png', 'images/bg.png', 'images/pic.png', 'x.md']);
        expect(r.imageCount).toBe(3);
        expect(r.fileCount).toBe(4);
        expect(r.html.length).toBe(1);
    });

    test('AC-5 E2 Export folder writes an HTML node with images/ and files/ next to it (and Send to linkedfd = L2)', async () => {
        const parent = tmpDir('hip-e2-');
        const A = path.join(parent, 'noteA');
        const D = path.join(parent, 'out');
        fs.mkdirSync(D);
        makeHtmlInNote(A);
        put(path.join(A, 'files', 'report.pdf'), 'PDF-REPORT');
        put(path.join(A, 'p1.md'), '# P\n\n[📎 page.html](files/page.html)\n');
        const tree = [
            { text: 'Report', filePath: 'files/page.html' },
            { text: 'Doc', filePath: 'files/report.pdf' },
            { text: 'Page', pageId: 'p1' },
        ];
        const res = await folderExport.runFolderExport(tree, {
            pickDestination: () => D, confirmLarge: () => true, notifyDone: () => { /* 件数は見ない */ },
            srcOutDir: A, srcPagesDir: A, srcFileDir: path.join(A, 'files'), srcImageDir: path.join(A, 'images'),
        });
        expect(res.status).toBe('exported');
        expect(res.files).toBe(3);
        expect(res.skipped).toBe(0);
        // 実フォルダ: HTML は node の場所（node text の名前）、参照先は隣の images/ と files/
        const refs = assertHtmlResolves(path.join(D, 'Report.html'), { within: D });
        expect(refs.map((x) => x.raw)).toEqual(['files/s.css', 'images/a.png', 'files/doc.pdf#p=2', '../images/bg.png']);
        // HTML でないファイル node は今までどおり（node text の名前で 1 つ）
        expect(read(path.join(D, 'Doc.pdf'))).toBe('PDF-REPORT');
        // md node の 📎 の HTML は md の決まり（files/ に HTML、images/ に画像）
        const [pageHtml] = mdLinkTargets(path.join(D, 'Page.md'));
        expect(isUnder(pageHtml, path.join(D, 'files'))).toBe(true);
        assertHtmlResolves(pageHtml, { within: D });
        expect(res.html.map((x: any) => x.name)).toEqual(['page.html', 'page.html']);
    });

    test('AC-5 E2 Export folder from an md selection (empty src dirs) carries a files/ HTML without widening containment to the cwd', async () => {
        const T = tmpDir('hip-e2sel-');
        const A = path.join(T, 'noteA');
        const D = path.join(T, 'out');
        fs.mkdirSync(D);
        put(path.join(T, 'secret.png'), 'SECRET');                    // cwd の中・note の外
        makeHtmlInNote(A, 'page.html', '../../secret.png');
        const E = path.join(T, 'engine');
        const cwd = process.cwd();
        process.chdir(T); // 空の root が realpath で cwd になると secret まで「中」になる
        try {
            const res = await folderExport.runFolderExport([{ text: 'Sel', filePath: path.join(A, 'files', 'page.html') }], {
                pickDestination: () => D, confirmLarge: () => true, notifyDone: () => { /* 件数は見ない */ },
                srcOutDir: '', srcPagesDir: '', srcFileDir: '', srcImageDir: '',
            });
            expect(res.status).toBe('exported');
            // エンジンに空の root を直接渡しても同じ（呼ぶ側が落とし忘れても cwd まで広がらない。
            // 許されるのは HTML のフォルダだけなので ../images/ も外 — D2）
            const er = hat.transferHtmlWithAssets(path.join(A, 'files', 'page.html'), hat.htmlDestAdjacent(E), { sourceRoots: [''] });
            expect(er.outside).toContain(path.join(T, 'secret.png'));
            expect(er.copied.map((p: string) => path.basename(p)).sort()).toEqual(['doc.pdf', 's.css']);
        } finally {
            process.chdir(cwd);
        }
        assertHtmlResolves(path.join(D, 'Sel.html'), { within: D, keep: ['../../secret.png'] });
        expect(listFiles(D)).toEqual(['Sel.html', 'files/doc.pdf', 'files/s.css', 'images/a.png', 'images/bg.png']);
        expect(listFiles(E).filter((f) => f.includes('secret'))).toEqual([]);
    });
});

// ─────────────────────────────────────────────────────────────────────────────
// NMH の経路（paths.md の N8・N10〜N13・N15（B1）・N16・N19・N20・N22・outliner の貼り付け N1〜N3 / N9 / N25）
// host（notes-message-handler）を NotesFileManager・OutlinerClipboardStore・i18n と同じ module のまとまりで読み、
// 通知（showWarningMessage）は英語の文言で記録する。
// ─────────────────────────────────────────────────────────────────────────────

const SRC_PREFIX_N = path.join(__dirname, '..', '..', 'src') + path.sep;
function purgeSrcCacheN(): void {
    for (const k of Object.keys(require.cache)) { if (k.startsWith(SRC_PREFIX_N)) { delete require.cache[k]; } }
}
function loadNoteHost(shown: string[]): { mh: any; NotesFileManager: any; store: any } {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const Module = require('module');
    const origLoad = Module._load;
    purgeSrcCacheN();
    Module._load = function (request: string) {
        if (request === 'vscode') {
            return {
                workspace: { getConfiguration: () => ({ get: () => undefined }), fs: { delete: async () => {} } },
                Uri: { file: (p: string) => ({ fsPath: p }), joinPath: () => ({}) },
                commands: { executeCommand: () => {} },
                window: {
                    showErrorMessage: () => undefined,
                    showInformationMessage: () => undefined,
                    showWarningMessage: (m: string) => { shown.push(m); return Promise.resolve(undefined); },
                },
                env: { appName: 'Visual Studio Code' }, ViewColumn: {}, EventEmitter: class {},
            };
        }
        // eslint-disable-next-line prefer-rest-params
        return origLoad.apply(this, arguments as any);
    };
    try {
        const mh = require('../../src/shared/notes-message-handler');
        const { NotesFileManager } = require('../../src/shared/notes-file-manager');
        const { OutlinerClipboardStore } = require('../../src/shared/outliner-clipboard-store');
        require('../../src/i18n/messages').initLocale('en', 'en');
        return { mh, NotesFileManager, store: OutlinerClipboardStore };
    } finally { Module._load = origLoad; purgeSrcCacheN(); }
}

/** queueHtmlAssetResults（400ms でまとめる）の後まで待つ */
const afterQueue = (): Promise<void> => new Promise((r) => setTimeout(r, 450));
/** D2 の「外の参照を運ばなかった」通知 */
const OUTSIDE_NOTICE_N = /outside its folder/;
const recorder = () => { const posted: any[] = []; return { posted, sender: { postMessage: (m: any) => posted.push(m) } }; };
/**
 * 同じ先へ何回も運ぶ経路の確かめ: 運んだ HTML の URL が先の中で解決し、元（notIn）と、それまでに運んだ複製が
 * 使うファイルのどれも指さない（複製ごとに自分の参照先を持つ = 1:1。同名の別物を偶然指して「解決した」を見逃さない）
 */
function ownCopyChecker(within: string, keep: string[], notIn: string[]): (htmlAbs: string) => ResolvedRef[] {
    const seen = notIn.slice();
    return (htmlAbs: string) => {
        const refs = assertHtmlResolves(htmlAbs, { within, keep, notIn: seen });
        seen.push(htmlAbs, ...refs.filter((r) => !keep.includes(r.raw)).map((r) => r.abs));
        return refs;
    };
}
const batchDeps = { confirmLarge: () => true };

/**
 * 同じ親の下の 2 つの note（A = 元・B = 先）。A の files/page.html は makeHtmlInNote の HTML に、note の外を指す
 * ../../secret.png を足したもの（D2: 運ばれず URL も残る）。
 */
function twoNotes(prefix: string) {
    const parent = tmpDir(prefix);
    const A = path.join(parent, 'noteA');
    const B = path.join(parent, 'noteB');
    put(path.join(parent, 'secret.png'), 'SECRET');
    const h = makeHtmlInNote(A, 'page.html', '../../secret.png');
    fs.mkdirSync(B, { recursive: true });
    return { parent, A, B, ...h, keep: ['../../secret.png'] };
}
/** .out を書く（node は { id: filePath } の平らな並び） */
function writeOut(p: string, nodes: Record<string, string>, extra: Record<string, unknown> = {}): string {
    const all: Record<string, unknown> = {};
    for (const id of Object.keys(nodes)) {
        all[id] = { id, text: id, parentId: null, children: [], isPage: false, pageId: null, images: [], filePath: nodes[id] };
    }
    return put(p, JSON.stringify({ title: 'O', rootIds: Object.keys(nodes), nodes: all, ...extra }, null, 2));
}
/** 既にある files/<name> を指すツリーの file 項目を足す（台帳だけ） */
function addTreeFileItem(fm: any, filename: string, id = `tf-${filename}`): string {
    const st = fm.getStructure();
    st.items[id] = { type: 'file', id, title: filename, ext: 'file', filename };
    st.rootIds.push(id);
    fm.saveStructure();
    return id;
}
function treeFiles(fm: any): string[] {
    const st = fm.getStructure();
    return st.rootIds.map((id: string) => st.items[id]).filter((it: any) => it && it.ext === 'file').map((it: any) => it.filename);
}
const noteFiles = (dir: string): string[] => listFiles(dir).filter((f) => f !== 'outline.note' && !f.endsWith('.out'));

test.describe('NMH の経路（N8・N10〜N13・N15・N16・N19・N20・N22）', () => {
    test('AC-5 B1 an outliner HTML node dropped on another note tree is copied with its references; in the same note it is registered in place (N15)', async () => {
        const shown: string[] = [];
        const { mh, NotesFileManager } = loadNoteHost(shown);
        const n = twoNotes('hip-b1-');
        const outA = writeOut(path.join(n.A, 'o.out'), { n1: 'files/page.html', n2: 'files/page.html', n3: 'files/page.html' });
        const fmB = new NotesFileManager(n.B);
        fmB.getStructure();

        // treeFileRegisterFromOutNode（FR-TF-05b）
        mh.treeFileRegisterFromOutNode(fmB, recorder().sender, { outFileKey: outA, nodeId: 'n1' }, null, 0);
        expect(treeFiles(fmB)).toEqual(['page.html']);
        const own = ownCopyChecker(n.B, n.keep, [n.html, ...n.assets]);
        own(path.join(n.B, 'files', 'page.html'));
        expect(noteFiles(n.B)).toEqual(['files/doc.pdf', 'files/page.html', 'files/s.css', 'images/a.png', 'images/bg.png']);
        // 元: node の添付は外れ（子なし → node ごと消える = 所有の移し替え）、元の実体はそのまま（orphan 契約）
        expect(JSON.parse(read(outA)).nodes.n1).toBeUndefined();
        expect(read(n.html)).toBe(n.body);
        await afterQueue();
        expect(shown.length, `通知: ${JSON.stringify(shown)}`).toBe(1);
        expect(shown[0]).toMatch(OUTSIDE_NOTICE_N);

        // treeNodeAssetsRegister（FR-NDA）: 2 つ目は同名を -N で持ち、自分の参照先を指す（1:1）
        shown.length = 0;
        mh.treeNodeAssetsRegister(fmB, recorder().sender, {
            outFileKey: outA, nodeId: 'n2', assets: [{ kind: 'file', filePath: 'files/page.html' }],
        }, null, 1);
        expect(treeFiles(fmB)).toEqual(['page.html', 'page-1.html']);
        own(path.join(n.B, 'files', 'page-1.html'));
        expect(JSON.parse(read(outA)).nodes.n2).toBeUndefined();
        expect(shown.length, '1 回の D&D で 1 回').toBe(1);

        // 同じ note: この note の files/ の実体をそのまま登録（コピーしない）
        const fmA = new NotesFileManager(n.A);
        fmA.getStructure();
        const before = noteFiles(n.A);
        mh.treeFileRegisterFromOutNode(fmA, recorder().sender, { outFileKey: outA, nodeId: 'n3' }, null, 0);
        expect(treeFiles(fmA)).toEqual(['page.html']);
        expect(noteFiles(n.A)).toEqual(before);
    });

    test('AC-5 N8 an outliner HTML attachment dropped on an md of another note is copied with its references; one notice per drop', async () => {
        const shown: string[] = [];
        const { mh, NotesFileManager } = loadNoteHost(shown);
        const n = twoNotes('hip-n8-');
        put(path.join(n.A, 'files', 'report.pdf'), 'PDF-REPORT');
        const outA = writeOut(path.join(n.A, 'o.out'), { n1: 'files/page.html', n2: 'files/page.html', n3: 'files/report.pdf', n4: 'files/page.html' });
        const target = put(path.join(n.B, 't.md'), '# T\n');
        const fmA = new NotesFileManager(n.A);
        fmA.getStructure();
        const { posted, sender } = recorder();

        // 単一（attachOutNodeFileToMd）
        mh.attachOutNodeFileToMd(fmA, sender, { outFileKey: outA, nodeId: 'n1' }, target);
        const ins = posted.filter((m) => m.type === 'insertFileLink');
        expect(ins.map((m) => m.markdownPath)).toEqual(['files/page.html']);
        put(target, `# T\n\n[📎 page](${ins[0].markdownPath})\n`);
        const own = ownCopyChecker(n.B, n.keep, [n.html, ...n.assets]);
        own(mdLinkTargets(target)[0]);
        expect(JSON.parse(read(outA)).nodes.n1, '元 node の添付は外れる').toBeUndefined();
        expect(read(n.html)).toBe(n.body);
        await afterQueue();
        expect(shown.length).toBe(1);

        // 複数（attachOutNodeAssetsToMd）: HTML 2 つ + PDF → 通知はまとめて 1 回。HTML でないものは今までどおり
        shown.length = 0;
        posted.length = 0;
        await mh.attachOutNodeAssetsToMd(fmA, sender, {
            outFileKey: outA, nodeId: 'n2', assets: [],
            items: [{ nodeId: 'n2', assets: [] }, { nodeId: 'n3', assets: [] }, { nodeId: 'n4', assets: [] }],
        }, target, batchDeps);
        expect(posted.filter((m) => m.type === 'insertFileLink').map((m) => m.markdownPath))
            .toEqual(['files/page-1.html', 'files/report.pdf', 'files/page-2.html']);
        for (const name of ['page-1.html', 'page-2.html']) { own(path.join(n.B, 'files', name)); }
        expect(read(path.join(n.B, 'files', 'report.pdf'))).toBe('PDF-REPORT');
        expect(shown.length, `通知: ${JSON.stringify(shown)}`).toBe(1);
        expect(shown[0], '2 つの HTML の外の参照（1 件ずつ）が 1 回にまとまる').toContain('2 file(s) referenced by page.html');

        // page node（page md の 📎 の HTML）→ 別 note の md editor
        shown.length = 0;
        posted.length = 0;
        put(path.join(n.A, 'p1.md'), '# P1\n\n[📎 page.html](files/page.html)\n');
        const outP = writeOut(path.join(n.A, 'p.out'), {});
        const pdata = JSON.parse(read(outP));
        pdata.nodes.pg = { id: 'pg', text: 'P1', parentId: null, children: [], isPage: true, pageId: 'p1', images: [], filePath: null };
        pdata.rootIds = ['pg'];
        put(outP, JSON.stringify(pdata));
        mh.importOutPageNodeToMd(fmA, sender, { outFileKey: outP, nodeId: 'pg', pageId: 'p1' }, target);
        const sub = posted.find((m) => m.type === 'insertSubpageLink');
        own(mdLinkTargets(path.join(n.B, sub.markdownPath))[0]);
        await afterQueue();
        expect(shown.length, 'page の HTML も 1 回知らせる').toBe(1);

        // 同じ note の md へ: コピーせず相対リンクだけ（所有の移し替え）
        const outA2 = writeOut(path.join(n.A, 'o2.out'), { n5: 'files/page.html' });
        const here = put(path.join(n.A, 'here.md'), '# H\n');
        const before = noteFiles(n.A);
        posted.length = 0;
        mh.attachOutNodeFileToMd(fmA, sender, { outFileKey: outA2, nodeId: 'n5' }, here);
        expect(posted.find((m) => m.type === 'insertFileLink').markdownPath).toBe('files/page.html');
        expect(noteFiles(n.A)).toEqual(before);
    });

    test('AC-5 N13 a tree HTML attached to an md of another note is copied with its references; the same note only links (and the item leaves the tree)', async () => {
        const shown: string[] = [];
        const { mh, NotesFileManager } = loadNoteHost(shown);
        const n = twoNotes('hip-n13-');
        const fmA = new NotesFileManager(n.A);
        fmA.getStructure();
        const id = addTreeFileItem(fmA, 'page.html');
        const target = put(path.join(n.B, 't.md'), '# T\n');
        const { posted, sender } = recorder();

        expect(mh.treeFileAttachToMdEditor(fmA, sender, id, target)).toBe(true);
        const ins = posted.find((m) => m.type === 'insertFileLink');
        expect(ins.markdownPath).toBe('files/page.html');
        assertHtmlResolves(path.join(n.B, ins.markdownPath), { within: n.B, keep: n.keep, notIn: [n.html, ...n.assets] });
        expect(treeFiles(fmA), '台帳から外れる（元の実体は orphan で残る）').toEqual([]);
        expect(read(n.html)).toBe(n.body);
        await afterQueue();
        expect(shown.length).toBe(1);

        // 同じ note: コピーしない
        const id2 = addTreeFileItem(fmA, 'page.html', 'tf-again');
        const here = put(path.join(n.A, 'here.md'), '# H\n');
        const before = noteFiles(n.A);
        posted.length = 0;
        expect(mh.treeFileAttachToMdEditor(fmA, sender, id2, here)).toBe(true);
        expect(posted.find((m) => m.type === 'insertFileLink').markdownPath).toBe('files/page.html');
        expect(noteFiles(n.A)).toEqual(before);
    });

    test('AC-5 N10 / N11 / N12 an md 📎 HTML moved to another note (outliner, .out item, tree, md editor, md item) is copied with its references', async () => {
        const shown: string[] = [];
        const { mh, NotesFileManager } = loadNoteHost(shown);
        const n = twoNotes('hip-n10-');
        const link = '[📎 page.html](files/page.html)';
        const srcMd = (name: string): string => put(path.join(n.A, name), `# ${name}\n\n${link}\n`);
        const fmB = new NotesFileManager(n.B);
        fmB.getStructure();
        const outB = writeOut(path.join(n.B, 'o.out'), {});
        const { posted, sender } = recorder();
        const html = (rel: string) => path.join(n.B, rel);
        const check = ownCopyChecker(n.B, n.keep, [n.html, ...n.assets]);

        // N10 md → 開いている outliner（dropFilesResult）
        const m1 = srcMd('m1.md');
        expect(mh.importMdFileLinkIntoOut(fmB, sender, { href: 'files/page.html', sourceMdPath: m1 }, outB, null, null)).toBe(true);
        const dr = posted.find((m) => m.type === 'dropFilesResult');
        expect(dr.results[0].filePath).toBe('files/page.html');
        check(html(dr.results[0].filePath));
        expect(read(m1), '元 md のリンクは外れる（移動）').not.toContain(link);
        const noticed = async (k: number): Promise<void> => { await afterQueue(); expect(shown.length, `${k} 件目の操作の通知`).toBe(k); };
        await noticed(1);
        // N10 md → ツリーの .out 行（開いていない .out）
        const m2 = srcMd('m2.md');
        expect(mh.importMdFileLinkIntoOutFile(fmB, sender, { href: 'files/page.html', sourceMdPath: m2 }, outB)).toBe(true);
        const outData = JSON.parse(read(outB));
        check(path.resolve(n.B, outData.nodes[outData.rootIds[0]].filePath));
        await noticed(2);
        // N11 md → ツリー
        const m3 = srcMd('m3.md');
        expect(mh.treeFileRegisterFromMdLink(fmB, sender, { href: 'files/page.html', sourceMdPath: m3 }, null, 0)).toBe(true);
        check(html(path.join('files', treeFiles(fmB)[0])));
        await noticed(3);
        // N12 md → 別の md editor
        const m4 = srcMd('m4.md');
        const target = put(path.join(n.B, 't.md'), '# T\n');
        posted.length = 0;
        expect(mh.attachMdFileLinkToMd(fmB, sender, { href: 'files/page.html', sourceMdPath: m4 }, target)).toBe(true);
        check(html(posted.find((m) => m.type === 'insertFileLink').markdownPath));
        await noticed(4);
        // N12 md → ツリーの md 行（開いていない md の末尾へ）
        const m5 = srcMd('m5.md');
        const mdId = fmB.registerMarkdownFile('# Target\n', 'Target', null, 0);
        expect(mh.linkMdLinkIntoMdItem(fmB, sender, { href: 'files/page.html', sourceMdPath: m5 }, 'file', mdId)).toBe(true);
        const appended = mdLinkTargets(fmB.getFilePathById(mdId));
        expect(appended.length).toBe(1);
        check(appended[0]);
        await noticed(5);

        // 5 回とも別の複製（-N）。元の実体は触らない
        expect(noteFiles(n.B).filter((f) => /^files\/page(-\d)?\.html$/.test(f)).length).toBe(5);
        expect(read(n.html)).toBe(n.body);
    });

    test('AC-5 N12 / N10 the W3 md-link batches carry each 📎 HTML and notify once after the loop', async () => {
        const shown: string[] = [];
        const { mh, NotesFileManager } = loadNoteHost(shown);
        const n = twoNotes('hip-n12b-');
        const src = put(path.join(n.A, 'x.md'), '# X\n\n[📎 a](files/page.html)\n');
        const target = put(path.join(n.B, 't.md'), '# T\n');
        const fmB = new NotesFileManager(n.B);
        fmB.getStructure();
        const { posted, sender } = recorder();
        await mh.attachMdLinksToMdBatch(fmB, sender, { sourceMdPath: src, items: [{ kind: 'file', href: 'files/page.html' }] }, target, batchDeps);
        assertHtmlResolves(path.join(n.B, posted.find((m) => m.type === 'insertFileLink').markdownPath), { within: n.B, keep: n.keep });
        expect(shown.length, 'batch は待たずにループの後で 1 回').toBe(1);
    });

    test('AC-5 N16 / N22 outliner and md clipboards pasted on another note tree copy the HTML with its references; a same-note cut stays in place', async () => {
        const shown: string[] = [];
        const { mh, NotesFileManager, store } = loadNoteHost(shown);
        const n = twoNotes('hip-n16-');
        const fmB = new NotesFileManager(n.B);
        fmB.getStructure();
        const clip = (isCut: boolean) => store.save({
            plainText: 'page', isCut,
            nodes: [{ text: 'page', level: 0, isPage: false, pageId: null, images: [], filePath: 'files/page.html' }],
            sourcePagesDirPath: n.A, sourceImagesDirPath: path.join(n.A, 'images'), sourceFileDirPath: path.join(n.A, 'files'),
            sourceOutDir: n.A, sourceOutFilePath: path.join(n.A, 'o.out'),
        });

        // N16 outliner の clipboard → 別の note のツリー（複製）
        clip(false);
        await mh.pasteOutlinerClipToTree(fmB, recorder().sender, 'page', false, null, 0, batchDeps);
        expect(treeFiles(fmB)).toEqual(['page.html']);
        const own = ownCopyChecker(n.B, n.keep, [n.html, ...n.assets]);
        own(path.join(n.B, 'files', 'page.html'));
        expect(shown.length).toBe(1);

        // N22 md の clipboard → 別の note のツリー（複製）
        shown.length = 0;
        await mh.pasteMdClipToTree(fmB, recorder().sender, '[📎 page.html](files/page.html)',
            { imageDir: path.join(n.A, 'images'), fileDir: path.join(n.A, 'files'), mdDir: n.A }, false, null, 1, batchDeps);
        expect(treeFiles(fmB)).toEqual(['page.html', 'page-1.html']);
        own(path.join(n.B, 'files', 'page-1.html'));
        expect(shown.length).toBe(1);

        // 同じ note の cut = 移動: 実体を動かさない
        const fmA = new NotesFileManager(n.A);
        fmA.getStructure();
        const before = noteFiles(n.A);
        clip(true);
        await mh.pasteOutlinerClipToTree(fmA, recorder().sender, 'page', true, null, 0, batchDeps);
        expect(treeFiles(fmA)).toEqual(['page.html']);
        expect(noteFiles(n.A)).toEqual(before);
    });

    test('AC-5 N19 / N20 duplicating a tree HTML / md / .out (Duplicate, cmd+c → cmd+v) copies every reference 1:1', async () => {
        const shown: string[] = [];
        const { mh, NotesFileManager } = loadNoteHost(shown);
        const n = twoNotes('hip-n20-');
        const fmA = new NotesFileManager(n.A);
        fmA.getStructure();
        const fileId = addTreeFileItem(fmA, 'page.html');
        const orig = [n.html, ...n.assets];
        const own = ownCopyChecker(n.A, n.keep, orig);   // 複製どうしも参照先を共有しない

        // N20 file item の Duplicate
        expect(mh.duplicateTreeItemCore(fmA, fileId, recorder().sender)).toBe(true);
        expect(treeFiles(fmA)).toEqual(['page.html', 'page-1.html']);
        own(path.join(n.A, 'files', 'page-1.html'));
        expect(shown.length, 'Duplicate 1 回で 1 回').toBe(1);

        // N20 md item（📎 の HTML）・.out item（node の添付の HTML）の Duplicate
        const mdId = fmA.registerMarkdownFile('# X\n\n[📎 page.html](files/page.html)\n', 'X', null, 0);
        expect(mh.duplicateTreeItemCore(fmA, mdId, recorder().sender)).toBe(true);
        const st = fmA.getStructure();
        const mdDup = st.rootIds.map((i: string) => st.items[i]).find((it: any) => it.ext === 'md' && it.id !== mdId);
        const [mdHtml] = mdLinkTargets(fmA.getMdFilePath(mdDup.id));
        own(mdHtml);
        expect(shown.length, 'md の Duplicate でも 1 回').toBe(2);
        writeOut(path.join(n.A, 'o.out'), { n1: 'files/page.html' });
        st.items.o = { type: 'file', id: 'o', title: 'O' };
        st.rootIds.push('o');
        fmA.saveStructure();
        expect(mh.duplicateTreeItemCore(fmA, 'o', recorder().sender)).toBe(true);
        const dupOut = JSON.parse(read(path.join(n.A, 'o-1.out')));
        own(path.resolve(n.A, dupOut.nodes.n1.filePath));
        expect(shown.length, '.out の Duplicate でも 1 回').toBe(3);

        // N19 ツリーの cmd+c → cmd+v（同じ note の中 = 複製）。prepareTreeClipCopy も同じ複製
        shown.length = 0;
        const idsBefore = new Set(Object.keys(fmA.getStructure().items));
        await mh.pasteTreeClipIntoTree(fmA, recorder().sender, [{ kind: 'file', id: fileId }], true, null, 0, batchDeps);
        const pasted: any = Object.values(fmA.getStructure().items).find((it: any) => !idsBefore.has(it.id));
        expect(fmA.getStructure().rootIds[0], '貼った位置（index 0）に入る').toBe(pasted.id);
        own(path.join(n.A, 'files', pasted.filename));
        expect(shown.length).toBe(1);
        const htmlResults: any[] = [];
        const prep = mh.prepareTreeClipCopy(fmA, { kind: 'file', id: fileId }, null, { htmlResults });
        expect(prep.keepSource).toBe(false);
        expect(htmlResults.map((h) => h.name)).toEqual(['page.html']);
        own(path.join(n.A, 'files', fmA.getStructure().items[prep.item.id].filename));
        // cut（cmd+x → cmd+v）は台帳の並べ替えだけ
        const before = noteFiles(n.A);
        await mh.pasteTreeClipIntoTree(fmA, recorder().sender, [{ kind: 'file', id: fileId }], false, null, 0, batchDeps);
        expect(noteFiles(n.A)).toEqual(before);
    });

    test('AC-5 N1 / N25 / N9 outliner cross pastes: images of an HTML go to the outliner images dir; notices are batched per paste', async () => {
        const shown: string[] = [];
        const { mh, NotesFileManager, store } = loadNoteHost(shown);
        const n = twoNotes('hip-n1-');
        put(path.join(n.A, 'p1.md'), '# P\n\n[📎 page.html](files/page.html)\n');
        // 貼り付け先の .out は images dir を ./media にしている（files/ の隣の images/ ではない）
        const outB = writeOut(path.join(n.B, 'o.out'), {}, { pageDir: '.', imageDir: './media', fileDir: './files' });
        const fmB = new NotesFileManager(n.B);
        fmB.getStructure();
        expect(fmB.openFile(outB)).not.toBeNull();
        store.save({
            plainText: 'page', isCut: false, nodes: [],
            sourcePagesDirPath: n.A, sourceImagesDirPath: path.join(n.A, 'images'), sourceFileDirPath: path.join(n.A, 'files'),
            sourceOutDir: n.A, sourceOutFilePath: path.join(n.A, 'o.out'),
        });
        const { posted, sender } = recorder();

        // N1: 2 node の貼り付け = message 2 本 → 通知はまとめて 1 回
        for (const nodeId of ['x1', 'x2']) {
            await mh.handleNotesMessage({ type: 'handleFileAssetCross', clipboardPlainText: 'page', filePath: 'files/page.html', isCut: false, nodeId }, fmB, sender, {});
        }
        const paths = posted.filter((m) => m.type === 'updateNodeFilePath').map((m) => m.newFilePath);
        expect(paths).toEqual(['files/page.html', 'files/page-1.html']);
        const own = ownCopyChecker(n.B, n.keep, [n.html, ...n.assets]);
        for (const p of paths) { own(path.join(n.B, p)); }
        expect(listFiles(path.join(n.B, 'media'))).toEqual(['a-1.png', 'a.png', 'bg-1.png', 'bg.png']);
        expect(fs.existsSync(path.join(n.B, 'images')), '.out の images dir（media）に入る').toBe(false);
        expect(shown.length, '待つ前は出さない').toBe(0);
        await afterQueue();
        expect(shown.length, `通知: ${JSON.stringify(shown)}`).toBe(1);

        // N25: page node（page md の 📎 の HTML）
        shown.length = 0;
        await mh.handleNotesMessage({ type: 'handlePageAssetsCross', clipboardPlainText: 'page', pageId: 'p1', newPageId: 'p2', isCut: false, targetNodeId: 'x3', nodeImages: [] }, fmB, sender, {});
        const [pageHtml] = mdLinkTargets(path.join(n.B, 'p2.md'));
        own(pageHtml);
        await afterQueue();
        expect(shown.length).toBe(1);

        // N9: md → outliner の貼り付け（message 1 本 = すぐ 1 回）
        shown.length = 0;
        posted.length = 0;
        await mh.handleNotesMessage({
            type: 'pasteMdIntoOutliner', mdText: '- [📎 page.html](files/page.html)\n',
            sourceContext: { imageDir: path.join(n.A, 'images'), fileDir: path.join(n.A, 'files'), mdDir: n.A },
            isCut: false, targetNodeId: 'x4',
        }, fmB, sender, {});
        const res = posted.find((m) => m.type === 'pasteMdIntoOutlinerResult');
        own(path.resolve(n.B, res.nodes[0].filePath));
        expect(shown.length).toBe(1);
    });

    test('AC-5 N10 / N11 / N12 / N22 a 📎 HTML of an md inside a linkedfd may carry files from anywhere in that linkedfd (D2), never from outside it', async () => {
        const shown: string[] = [];
        const { mh, NotesFileManager } = loadNoteHost(shown);
        const parent = tmpDir('hip-lfd-');
        const L = path.join(parent, 'linked');
        const B = path.join(parent, 'noteB');
        put(path.join(parent, 'outside.png'), 'OUTSIDE');
        put(path.join(L, 'shared', 'logo.png'), 'PNG-logo');
        const html = put(path.join(L, 'docs', 'files', 'page.html'), '<img src="../../shared/logo.png"><img src="../../../outside.png">');
        const body = read(html);
        const srcMd = put(path.join(L, 'docs', 'x.md'), '# X\n\n[📎 page.html](files/page.html)\n');
        const mdBody = read(srcMd);
        fs.mkdirSync(B, { recursive: true });
        const fmB = new NotesFileManager(B);
        fmB.getStructure();
        fmB.registerFolderLink(L);
        const keep = ['../../../outside.png'];
        const payload = { href: 'files/page.html', sourceMdPath: srcMd };
        const { posted, sender } = recorder();

        expect(mh.treeFileRegisterFromMdLink(fmB, sender, payload, null, 0)).toBe(true);                 // N11（境界をまたぐ = 複製）
        expect(mh.importMdFileLinkIntoOut(fmB, sender, payload, writeOut(path.join(B, 'o.out'), {}), null, null)).toBe(true); // N10
        const target = put(path.join(B, 't.md'), '# T\n');
        expect(mh.attachMdFileLinkToMd(fmB, sender, payload, target)).toBe(true);                          // N12
        await mh.pasteMdClipToTree(fmB, sender, '[📎 page.html](files/page.html)',
            { imageDir: path.join(L, 'docs', 'images'), fileDir: path.join(L, 'docs', 'files'), mdDir: path.join(L, 'docs') }, false, null, 1, batchDeps); // N22

        const copies = listFiles(path.join(B, 'files')).filter((f) => /^page(-\d)?\.html$/.test(f));
        expect(copies.length).toBe(4);
        const own = ownCopyChecker(B, keep, [html, path.join(L, 'shared', 'logo.png')]);
        for (const c of copies) { own(path.join(B, 'files', c)); }
        expect(listFiles(path.join(B, 'images')).filter((f) => f.startsWith('logo')).length, 'linkedfd の中の参照先は運ぶ').toBe(4);
        expect(listFiles(B).some((f) => f.includes('outside')), 'linkedfd の外は運ばない').toBe(false);
        // 境界をまたぐ転送では元が全部残る（リンクも実体も）
        expect(read(srcMd)).toBe(mdBody);
        expect(read(html)).toBe(body);
        expect(posted.some((m) => m.type === 'removeFileLink')).toBe(false);
        await afterQueue();
        expect(shown.some((m) => OUTSIDE_NOTICE_N.test(m))).toBe(true);
    });

    test('AC-5 N23 a subpage moved to another note (md editor, outliner) carries the subpage md’s 📎 HTML with its references', async () => {
        const shown: string[] = [];
        const { mh, NotesFileManager } = loadNoteHost(shown);
        const n = twoNotes('hip-n23-');
        put(path.join(n.A, 'sub.md'), '# Sub\n\n[📎 page.html](files/page.html)\n');
        const srcMd = put(path.join(n.A, 'x.md'), '# X\n\n[[Sub]](sub.md)\n');
        const fmB = new NotesFileManager(n.B);
        fmB.getStructure();
        const own = ownCopyChecker(n.B, n.keep, [n.html, ...n.assets]);
        const { posted, sender } = recorder();

        // md editor（linkMdSubpageToMd）
        const target = put(path.join(n.B, 't.md'), '# T\n');
        expect(mh.linkMdSubpageToMd(fmB, sender, { href: 'sub.md', sourceMdPath: srcMd }, target)).toBe(true);
        const ins = posted.find((m) => m.type === 'insertSubpageLink');
        const [h1] = mdLinkTargets(path.join(n.B, ins.markdownPath));
        own(h1);
        await afterQueue();
        expect(shown.length).toBe(1);
        // outliner（importMdSubpageIntoOut）
        put(srcMd, '# X\n\n[[Sub]](sub.md)\n');
        const outB = writeOut(path.join(n.B, 'o.out'), {});
        expect(mh.importMdSubpageIntoOut(fmB, sender, { href: 'sub.md', sourceMdPath: srcMd }, outB, null, null)).toBe(true);
        const outData = JSON.parse(read(outB));
        const pageId = outData.nodes[outData.rootIds[0]].pageId;
        const [h2] = mdLinkTargets(path.join(n.B, `${pageId}.md`));
        own(h2);
        await afterQueue();
        expect(shown.length, `通知: ${JSON.stringify(shown)}`).toBe(2);
        // ツリーの md → 別 note の md editor（linkMdAsSubpageForSidePanelCore）
        const fmA = new NotesFileManager(n.A);
        fmA.getStructure();
        const target2 = put(path.join(n.B, 't2.md'), '# T2\n');
        posted.length = 0;
        expect(mh.linkMdAsSubpageForSidePanelCore(fmA, sender, path.join(n.A, 'sub.md'), null, target2)).toBe(true);
        const ins2 = posted.find((m) => m.type === 'insertSubpageLink');
        own(mdLinkTargets(path.join(n.B, ins2.markdownPath))[0]);
        expect(read(n.html)).toBe(n.body);
        await afterQueue();
        expect(shown.length).toBe(3);
    });

    test('AC-5 N6 archiving a task with an HTML attachment in the same note keeps the attachment in place (unchanged)', async () => {
        const { mh, NotesFileManager } = loadNoteHost([]);
        const n = twoNotes('hip-n6-');
        const out = writeOut(path.join(n.A, 'o.out'), { t1: 'files/page.html' }, { pageDir: '.', imageDir: './images', fileDir: './files' });
        const fmA = new NotesFileManager(n.A);
        fmA.getStructure();
        expect(fmA.openFile(out)).not.toBeNull();
        const before = noteFiles(n.A);
        const node = JSON.parse(read(out)).nodes.t1;
        await mh.handleNotesMessage({ type: 'notesArchiveTasks', subtrees: [{ rootId: 't1', nodes: { t1: node } }] }, fmA, recorder().sender, {});
        const daily = JSON.parse(read(path.join(n.A, 'dailynotes.out')));
        expect(daily.nodes.t1.filePath).toBe('files/page.html');
        expect(noteFiles(n.A), '実体はコピーも移動もしない').toEqual(before);
        assertHtmlResolves(path.resolve(n.A, daily.nodes.t1.filePath), { within: n.A, keep: n.keep });
    });

    test('AC-5 N4 moving nodes to another .out of the same note keeps the HTML attachment as it is (unchanged)', () => {
        const n = twoNotes('hip-n4-');
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        const core = require('../../src/shared/notes-ops-core');
        const src = writeOut(path.join(n.A, 'a.out'), { n1: 'files/page.html' });
        const dst = writeOut(path.join(n.A, 'b.out'), {});
        const before = noteFiles(n.A);
        const r = core.moveOutNodesIntoOtherOutCore(src, dst, ['n1'], 'seed');
        expect(r.status).toBe('moved');
        const moved = r.targetData.nodes[r.newRootIds[0]];
        expect(moved.filePath).toBe('files/page.html');
        expect(noteFiles(n.A)).toEqual(before);
        assertHtmlResolves(path.resolve(n.A, moved.filePath), { within: n.A, keep: n.keep });
    });
});

// ─────────────────────────────────────────────────────────────────────────────
// C6 duplicateMdEntity の追加（spec 20261119-1746 レビュー coverage F6 / SEC-2）
// ─────────────────────────────────────────────────────────────────────────────

test.describe('C6 duplicateMdEntity（置き場・symlink・<a href>）', () => {
    test('AC-5 C6 a 📎 HTML outside the md’s files/ gets its references next to it, so the viewer can embed them (L9 / N24)', () => {
        const L = tmpDir('hip-c6f6-');
        const docs = path.join(L, 'docs');
        const chart = put(path.join(docs, 'reports', 'img', 'chart.png'), 'PNG-CHART');
        const html = put(path.join(docs, 'reports', 'report.html'), '<img src="img/chart.png">');
        put(path.join(docs, 'readme.md'), '# Readme\n\n[📎 report.html](reports/report.html)\n');
        const htmlResults: any[] = [];
        const r = pah.duplicateMdEntity(path.join(docs, 'readme.md'), L, { htmlResults });

        expect(read(r.newMdPath)).toBe('# Readme\n\n[📎 report.html](reports/report-1.html)\n');
        const copy = path.join(docs, 'reports', 'report-1.html');
        // HTML の隣の images/（md の images/ = HTML のフォルダの外 には入れない）
        expect(read(copy)).toBe('<img src="images/chart.png">');
        assertHtmlResolves(copy, { within: path.join(docs, 'reports'), notIn: [html, chart] });
        expect(fs.existsSync(path.join(docs, 'images')), 'md の images/ に入れた').toBe(false);
        // viewer が埋め込める = host の許可リスト（HTML のフォルダの中・実体で確認）に入る
        expect(hat.htmlEmbedAllowList(copy)).toEqual([path.join(docs, 'reports', 'images', 'chart.png')]);
        expect(htmlResults.map((h) => h.name)).toEqual(['report.html']);
        // md の files/ の HTML は今までどおり md の座標（files/ の隣の images/）
        const { html: inFiles } = makeHtmlInNote(docs, 'p.html');
        put(path.join(docs, 'x.md'), '# X\n\n[📎 p](files/p.html)\n');
        const r2 = pah.duplicateMdEntity(path.join(docs, 'x.md'), L);
        const [copy2] = mdLinkTargets(r2.newMdPath);
        expect(read(copy2)).toContain('src="../images/a-1.png"');
        assertHtmlResolves(copy2, { within: docs, notIn: [inFiles] });
    });

    test('AC-5 C6 an image, 📎 file or subpage that is a symlink pointing outside the note is not duplicated (SEC-2: judged by the real file)', () => {
        const base = tmpDir('hip-c6sym-');
        const outside = path.join(base, 'outside');
        put(path.join(outside, 'secret.txt'), 'SECRET');
        put(path.join(outside, 'diary.md'), '# Diary\n\nSECRET\n');
        const A = path.join(base, 'note');
        put(path.join(A, 'images', 'ok.png'), 'PNG-OK');
        fs.mkdirSync(path.join(A, 'files'), { recursive: true });
        fs.symlinkSync(path.join(outside, 'secret.txt'), path.join(A, 'images', 'pic.png'));
        fs.symlinkSync(path.join(outside, 'secret.txt'), path.join(A, 'files', 'n.txt'));
        fs.symlinkSync(path.join(outside, 'diary.md'), path.join(A, 'sub.md'));
        const body = '# X\n\n![p](images/pic.png)\n\n[📎 n](files/n.txt)\n\n[[Sub]](sub.md)\n\n![ok](images/ok.png)\n';
        put(path.join(A, 'x.md'), body);
        const before = new Set(listFiles(A));
        const r = pah.duplicateMdEntity(path.join(A, 'x.md'), A);

        // 外を指す symlink は複製せず元を共有する（リンクはそのまま）。中の本物は 1:1 で複製
        expect(read(r.newMdPath)).toBe('# X\n\n![p](images/pic.png)\n\n[📎 n](files/n.txt)\n\n[[Sub]](sub.md)\n\n![ok](images/ok-1.png)\n');
        const added = listFiles(A).filter((f) => !before.has(f)).sort();
        expect(added).toEqual(['images/ok-1.png', path.basename(r.newMdPath)].sort());
        for (const f of added) { expect(read(path.join(A, f)).includes('SECRET'), `外の中身が ${f} に入った`).toBe(false); }
    });

    test('AC-5 C6 htmlFollowLinks "embedded" keeps the pages a 📎 HTML links pointing at the originals (D7 same-linkedfd); the default duplicates them 1:1', () => {
        const A = tmpDir('hip-c6emb-');
        put(path.join(A, 'images', 'a.png'), 'PNG-A');
        put(path.join(A, 'files', 'other.html'), '<p>other</p>');
        put(path.join(A, 'files', 'page.html'), '<img src="../images/a.png"><a href="other.html">o</a>');
        put(path.join(A, 'x.md'), '# X\n\n[📎 page](files/page.html)\n');

        pah.duplicateMdEntity(path.join(A, 'x.md'), A, { htmlFollowLinks: 'embedded' });
        expect(read(path.join(A, 'files', 'page-1.html'))).toBe('<img src="../images/a-1.png"><a href="other.html">o</a>');
        expect(fs.existsSync(path.join(A, 'files', 'other-1.html')), 'リンク先のページを複製した').toBe(false);

        pah.duplicateMdEntity(path.join(A, 'x.md'), A);
        expect(read(path.join(A, 'files', 'page-2.html'))).toBe('<img src="../images/a-2.png"><a href="other-1.html">o</a>');
        expect(read(path.join(A, 'files', 'other-1.html'))).toBe('<p>other</p>');
    });
});
