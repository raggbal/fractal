/**
 * spec 20261119-1746-html-asset-import — NotesFileManager の HTML を運ぶ経路
 * AC-5: tree の HTML 項目の Move to Other Note（N18）・md の 📎 の HTML の Move to Other Note（B2）・
 *       registerTreeFileFromPath（場所の分かる口の登録）・copyTreeFileEntityTo（C8 = 別の note へのコピー）で、
 *       HTML と参照先がそろって運ばれ、運んだ先の HTML から解決できる。元の後始末は、ほかが使う資産を残す（D5）
 * AC-10: .out の Move to Other Note で node の添付（filePath）・node の画像・添付の HTML の参照先が移動先にそろい、
 *        移動先の .out から解決できる。ほかが使う資産は元に残る（D10）
 *
 * 「解決できる」は html-asset-refs で URL を拾い、HTML（CSS）の場所から解決したファイルがあることで確かめる。
 */
import { test, expect } from '@playwright/test';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { NotesFileManager, HtmlCarryResult } from '../../src/shared/notes-file-manager';

// spec 20261207-1323-cleanup-reference-safety D6: Move to Other Note の元の後始末は OS のゴミ箱へ移す（完全に消す API は使わない）。
// vscode の無いこのプロセスでは、ゴミ箱の代わりにその場で消す実装を差し込む（消したかどうか = ファイルが無いか、で確かめられる）
let prevTrashImpl: typeof NotesFileManager.trashImpl = null;
test.beforeEach(() => {
    prevTrashImpl = NotesFileManager.trashImpl;
    NotesFileManager.trashImpl = async (abs: string, opts: { recursive: boolean }) => { fs.rmSync(abs, { recursive: opts.recursive, force: true }); };
});
test.afterEach(() => { NotesFileManager.trashImpl = prevTrashImpl; });


// eslint-disable-next-line @typescript-eslint/no-var-requires
const refsLib = require('../../src/shared/html-asset-refs');

const dirs: string[] = [];
function tmp(prefix: string): string {
    const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
    dirs.push(d);
    return d;
}
function put(p: string, content: string | Buffer): void {
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, content);
}
function read(p: string): string { return fs.readFileSync(p, 'utf8'); }
function isUnder(p: string, dir: string): boolean {
    const rel = path.relative(dir, p);
    return !!rel && !rel.startsWith('..') && !path.isAbsolute(rel);
}

/** HTML / CSS の中のローカル参照を、そのファイルの場所から解決した絶対パス（`?…` `#…` は外す）。skipRaw の URL は数えない */
function localRefTargets(fileAbs: string, skipRaw: string[] = []): string[] {
    const text = fs.readFileSync(fileAbs).toString('latin1');
    const isCss = /\.css$/i.test(fileAbs);
    const refs = isCss ? refsLib.scanCssRefs(text) : refsLib.scanHtmlRefs(text).refs;
    const out: string[] = [];
    for (const r of refs) {
        const entityDecoded = !isCss && (!(r.kind === 'css-url' || r.kind === 'css-import') || r.attr === 'style');
        const u = entityDecoded ? refsLib.decodeEntities(r.raw) : r.raw;
        if (!refsLib.isLocalRef(u) || skipRaw.includes(r.raw)) { continue; }
        out.push(path.resolve(path.dirname(fileAbs), decodeURIComponent(refsLib.splitRefSuffix(u.trim()).path)));
    }
    return out;
}

/**
 * HTML（とリンク先の CSS・HTML）のローカル参照がすべて root の中の実在ファイルに解決する。解決先を返す。
 * skipRaw = 運ばない決まりの参照（外を指す URL — 元のまま残ることを別に確かめる）
 */
function expectHtmlResolvesUnder(htmlAbs: string, root: string, skipRaw: string[] = []): string[] {
    const all: string[] = [];
    const queue = [htmlAbs];
    const seen = new Set<string>();
    while (queue.length > 0) {
        const f = queue.shift()!;
        if (seen.has(f)) { continue; }
        seen.add(f);
        for (const t of localRefTargets(f, skipRaw)) {
            expect(fs.existsSync(t), `${path.basename(f)} -> ${t}`).toBe(true);
            expect(isUnder(t, root), `${path.basename(f)} -> ${t} is outside ${root}`).toBe(true);
            all.push(t);
            if (/\.(css|html?)$/i.test(t)) { queue.push(t); }
        }
    }
    return all;
}

/** flat .out を作り、node を足す（形は createFile が作る node と同じ） */
function makeOut(fm: NotesFileManager, title: string, nodes: Array<{ id: string; filePath?: string | null; images?: string[]; isPage?: boolean; pageId?: string | null }>): { id: string; outPath: string } {
    const outPath = fm.createFile(title, null);
    const data = JSON.parse(read(outPath));
    for (const n of nodes) {
        data.nodes[n.id] = {
            id: n.id, parentId: null, children: [], text: n.id, tags: [], isPage: !!n.isPage, pageId: n.pageId ?? null,
            collapsed: false, checked: null, subtext: '', images: n.images ?? [], filePath: n.filePath ?? null,
        };
        data.rootIds.push(n.id);
    }
    fs.writeFileSync(outPath, JSON.stringify(data, null, 2), 'utf8');
    return { id: path.basename(outPath, '.out'), outPath };
}

/** 元 note: files/site.html（../images/a.png・../images/shared.png・style.css → ../images/bg.png・doc.pdf）を tree の項目に */
function setupTreeHtml(src: string): { fm: NotesFileManager; id: string; html: string } {
    put(path.join(src, 'images', 'a.png'), 'A');
    put(path.join(src, 'images', 'shared.png'), 'SHARED');
    put(path.join(src, 'images', 'bg.png'), 'BG');
    put(path.join(src, 'files', 'style.css'), 'body{background:url(../images/bg.png)}');
    put(path.join(src, 'files', 'doc.pdf'), 'PDF');
    const html = '<link rel="stylesheet" href="style.css"><img src="../images/a.png"><img src="../images/shared.png">'
        + '<a href="doc.pdf#page=2">d</a><a href="https://example.com/">x</a>';
    const fm = new NotesFileManager(src);
    const id = fm.registerTreeFile('site.html', 'Site', null, 0, Buffer.from(html, 'utf8'));
    return { fm, id, html };
}

test.afterAll(() => {
    for (const d of dirs) { try { fs.rmSync(d, { recursive: true, force: true }); } catch { /* noop */ } }
});

test.describe('HTML の Move to Other Note・別の note へのコピー（NotesFileManager）', () => {
    test('AC-5 tree HTML item: Move to Other Note carries its images and files, the destination HTML resolves, and unused source assets are removed', async () => {
        const src = tmp('hmo-src-');
        const dst = tmp('hmo-dst-');
        const { fm, id } = setupTreeHtml(src);
        // 元に残る md が shared.png を使う（消さない）
        const keepMd = fm.createMarkdownFile('Keep', null);
        fs.writeFileSync(keepMd, '# Keep\n\n![](images/shared.png)\n', 'utf8');
        // 移動先には同じ名前の別の画像がある（運ぶ側は -N になり、HTML はそれを指す）
        put(path.join(dst, 'images', 'a.png'), 'OTHER');

        const results: HtmlCarryResult[] = [];
        const newId = await fm.moveFileItemToOtherNote(id, dst, { htmlResults: results }) as string;
        expect(newId).toBeTruthy();

        const dstFm = new NotesFileManager(dst);
        const item = dstFm.getStructure().items[newId] as any;
        expect(item.ext).toBe('file');
        const dstHtml = dstFm.getTreeFilePath(newId) as string;
        expect(dstHtml).toBe(path.join(dst, 'files', 'site.html'));
        const targets = expectHtmlResolvesUnder(dstHtml, dst);
        expect(targets).toContain(path.join(dst, 'images', 'a-1.png'));
        expect(targets).toContain(path.join(dst, 'images', 'bg.png'));
        expect(targets).toContain(path.join(dst, 'files', 'doc.pdf'));
        expect(read(path.join(dst, 'images', 'a-1.png'))).toBe('A');
        expect(read(path.join(dst, 'images', 'a.png'))).toBe('OTHER');
        expect(read(dstHtml)).toContain('href="https://example.com/"');
        expect(read(dstHtml)).toContain('href="doc.pdf#page=2"');

        // 元: HTML と、ほかが使わない参照先は消える。md が使う shared.png は残る
        for (const gone of ['files/site.html', 'images/a.png', 'images/bg.png', 'files/style.css', 'files/doc.pdf']) {
            expect(fs.existsSync(path.join(src, gone)), gone).toBe(false);
        }
        expect(read(path.join(src, 'images', 'shared.png'))).toBe('SHARED');
        expect(fm.getStructure().items[id]).toBeUndefined();

        expect(results.length).toBe(1);
        expect(results[0].name).toBe('site.html');
        expect(results[0].result.outside).toEqual([]);
        expect(results[0].result.failed).toEqual([]);
    });

    test('AC-5 tree HTML item: an HTML that something else still links stays in the source with all its assets', async () => {
        const src = tmp('hmo-keep-src-');
        const dst = tmp('hmo-keep-dst-');
        const { fm, id } = setupTreeHtml(src);
        // 元に残る md が HTML そのものを 📎 で使う → HTML も、その HTML が使う参照先も元に残す
        const keepMd = fm.createMarkdownFile('Keep', null);
        fs.writeFileSync(keepMd, '# Keep\n\n[📎 site](files/site.html)\n', 'utf8');

        const newId = await fm.moveFileItemToOtherNote(id, dst) as string;
        expect(newId).toBeTruthy();
        expectHtmlResolvesUnder(new NotesFileManager(dst).getTreeFilePath(newId) as string, dst);

        const srcHtml = path.join(src, 'files', 'site.html');
        expect(fs.existsSync(srcHtml)).toBe(true);
        // 残った元の HTML も解決できる（参照先を消していない）
        expectHtmlResolvesUnder(srcHtml, src);
    });

    test('AC-5 tree HTML item: an image another HTML tree item uses stays in the source', async () => {
        const src = tmp('hmo-html2-src-');
        const dst = tmp('hmo-html2-dst-');
        const { fm, id } = setupTreeHtml(src);
        // 元に残る別の HTML 項目も shared.png を使う（md は使わない）
        fm.registerTreeFile('other.html', 'Other', null, 1, Buffer.from('<img src="../images/shared.png">', 'utf8'));

        const newId = await fm.moveFileItemToOtherNote(id, dst) as string;
        expect(newId).toBeTruthy();
        expectHtmlResolvesUnder(new NotesFileManager(dst).getTreeFilePath(newId) as string, dst);

        expect(fs.existsSync(path.join(src, 'files', 'site.html'))).toBe(false);
        expect(fs.existsSync(path.join(src, 'images', 'a.png'))).toBe(false);
        expect(read(path.join(src, 'images', 'shared.png'))).toBe('SHARED');
        expectHtmlResolvesUnder(path.join(src, 'files', 'other.html'), src);
    });

    test('AC-5 tree HTML item: an asset that is another tree file item is never deleted from the source', async () => {
        const src = tmp('hmo-item-src-');
        const dst = tmp('hmo-item-dst-');
        const { fm, id } = setupTreeHtml(src);
        // doc.pdf はそれ自体が tree の項目（台帳だけ足す — 実体は setupTreeHtml が置いた files/doc.pdf）
        const s = fm.getStructure();
        s.items.docitem = { type: 'file', id: 'docitem', title: 'doc.pdf', ext: 'file', filename: 'doc.pdf' };
        s.rootIds.push('docitem');
        fm.saveStructure();

        const newId = await fm.moveFileItemToOtherNote(id, dst) as string;
        expect(newId).toBeTruthy();
        expect(fs.existsSync(path.join(dst, 'files', 'doc.pdf'))).toBe(true);
        expect(read(path.join(src, 'files', 'doc.pdf'))).toBe('PDF');
        expect(fs.existsSync(fm.getTreeFilePath('docitem') as string)).toBe(true);
    });

    test('AC-5 md Move to Other Note carries an attached HTML and its assets with the same names; the destination HTML resolves', async () => {
        const src = tmp('hmo-md-src-');
        const dst = tmp('hmo-md-dst-');
        put(path.join(src, 'images', 'm.png'), 'M');
        put(path.join(src, 'images', 'm2.png'), 'M2');
        put(path.join(src, 'images', 'mbg.png'), 'MBG');
        put(path.join(src, 'files', 'mstyle.css'), '.x{background:url("../images/mbg.png")}');
        put(path.join(src, 'files', 'page.html'), '<link rel=stylesheet href="mstyle.css"><img src="../images/m.png"><img src="../images/m2.png">');
        const fm = new NotesFileManager(src);
        const mdPath = fm.createMarkdownFile('Doc', null);
        const mdId = path.basename(mdPath, '.md');
        fs.writeFileSync(mdPath, '# Doc\n\n[📎 page](files/page.html)\n', 'utf8');
        // 元に残る md が m2.png を使う
        const keepMd = fm.createMarkdownFile('Keep', null);
        fs.writeFileSync(keepMd, '# Keep\n\n![](images/m2.png)\n', 'utf8');

        const results: HtmlCarryResult[] = [];
        const newId = await fm.moveFileItemToOtherNote(mdId, dst, { htmlResults: results }) as string;
        expect(newId).toBeTruthy();

        // md の 📎 が移動先の HTML に解決し、その HTML（と CSS）の参照も移動先で解決する
        const dstMd = read(path.join(dst, `${newId}.md`));
        const m = dstMd.match(/\[📎 page\]\(([^)]+)\)/);
        expect(m).toBeTruthy();
        const dstHtml = path.resolve(dst, m![1]);
        expect(dstHtml).toBe(path.join(dst, 'files', 'page.html'));
        const targets = expectHtmlResolvesUnder(dstHtml, dst);
        expect(targets).toEqual(expect.arrayContaining([
            path.join(dst, 'files', 'mstyle.css'), path.join(dst, 'images', 'm.png'), path.join(dst, 'images', 'm2.png'), path.join(dst, 'images', 'mbg.png'),
        ]));

        // 元: md・HTML・ほかが使わない参照先は消え、残る md が使う m2.png は残る
        for (const gone of [`${mdId}.md`, 'files/page.html', 'files/mstyle.css', 'images/m.png', 'images/mbg.png']) {
            expect(fs.existsSync(path.join(src, gone)), gone).toBe(false);
        }
        expect(read(path.join(src, 'images', 'm2.png'))).toBe('M2');
        expect(results.map((r) => r.name)).toEqual(['page.html']);
    });

    test('AC-5 registerTreeFileFromPath registers an HTML from outside with its images and files; outside references keep their URL', () => {
        const outer = tmp('hmo-reg-outer-');
        const ext = path.join(outer, 'site');
        put(path.join(outer, 'outside.png'), 'OUT');
        put(path.join(ext, 'img', 'x.png'), 'X');
        put(path.join(ext, 'img', 'bg.png'), 'BG');
        put(path.join(ext, 'css', 's.css'), 'p{background:url(../img/bg.png)}');
        put(path.join(ext, 'doc.pdf'), 'PDF');
        put(path.join(ext, 'pa?ge.html'), '<link rel="stylesheet" href="css/s.css"><img src="img/x.png"><a href="doc.pdf">d</a><img src="../outside.png">');
        const note = tmp('hmo-reg-note-');
        const fm = new NotesFileManager(note);

        const r = fm.registerTreeFileFromPath(path.join(ext, 'pa?ge.html'), 'My page', null, 0);
        expect(r).toBeTruthy();
        const item = fm.getStructure().items[r!.id] as any;
        // 名前は registerTreeFile と同じ §4y sanitize（? → _）
        expect(item).toMatchObject({ type: 'file', ext: 'file', filename: 'pa_ge.html', title: 'My page' });
        expect(fm.getStructure().rootIds[0]).toBe(r!.id);
        const entity = fm.getTreeFilePath(r!.id) as string;
        expect(entity).toBe(path.join(note, 'files', 'pa_ge.html'));
        expect(fs.existsSync(path.join(note, 'images', 'x.png'))).toBe(true);
        expect(fs.existsSync(path.join(note, 'images', 'bg.png'))).toBe(true);
        expect(fs.existsSync(path.join(note, 'files', 's.css'))).toBe(true);
        expect(fs.existsSync(path.join(note, 'files', 'doc.pdf'))).toBe(true);
        // 外を指す参照はコピーせず URL もそのまま（D2）。それ以外は note の中で解決する
        expect(read(entity)).toContain('<img src="../outside.png">');
        expect(fs.existsSync(path.join(note, 'images', 'outside.png'))).toBe(false);
        expect(r!.html!.outside).toEqual([path.join(outer, 'outside.png')]);
        expect(expectHtmlResolvesUnder(entity, note, ['../outside.png']).length).toBe(4);
        // 元は触らない
        expect(fs.existsSync(path.join(ext, 'img', 'x.png'))).toBe(true);

        // 呼ぶ側が許したフォルダの中なら運ぶ（sourceRoots）
        const r2 = fm.registerTreeFileFromPath(path.join(ext, 'pa?ge.html'), 'again', null, 1, { sourceRoots: [outer] });
        expect(r2!.html!.outside).toEqual([]);
        const entity2 = fm.getTreeFilePath(r2!.id) as string;
        expect(path.basename(entity2)).toBe('pa_ge-1.html');
        expectHtmlResolvesUnder(entity2, note);
        expect(read(path.join(note, 'images', 'outside.png'))).toBe('OUT');
    });

    test('AC-5 registerTreeFileFromPath with a non-HTML file behaves like registerTreeFile; a missing file registers nothing', () => {
        const ext = tmp('hmo-reg-bin-');
        const bytes = Buffer.from(Array.from({ length: 256 }, (_, i) => i));
        put(path.join(ext, 'report (1).pdf'), bytes);
        const note = tmp('hmo-reg-bin-note-');
        const fm = new NotesFileManager(note);
        const viaBytes = fm.registerTreeFile('report (1).pdf', '', null, 0, bytes);
        const r = fm.registerTreeFileFromPath(path.join(ext, 'report (1).pdf'), '', null, 0);
        expect(r!.html).toBeNull();
        const a = fm.getStructure().items[viaBytes] as any;
        const b = fm.getStructure().items[r!.id] as any;
        expect(a.filename).toBe('report (1).pdf');
        expect(b).toMatchObject({ type: 'file', ext: 'file', filename: 'report (1)-1.pdf', title: 'report (1)-1.pdf' });
        expect(fs.readFileSync(fm.getTreeFilePath(r!.id) as string).equals(bytes)).toBe(true);
        expect(fs.existsSync(path.join(note, 'images'))).toBe(false);

        const before = Object.keys(fm.getStructure().items).length;
        expect(fm.registerTreeFileFromPath(path.join(ext, 'nope.html'), 'x', null, 0)).toBeNull();
        expect(fm.registerTreeFileFromPath(ext, 'dir', null, 0)).toBeNull();
        expect(Object.keys(fm.getStructure().items).length).toBe(before);
    });

    test('AC-5 copyTreeFileEntityTo copies an HTML to another note with its assets; the source is untouched and outside refs are not copied', () => {
        const root = tmp('hmo-copy-');
        const src = path.join(root, 'note1');
        const dst = path.join(root, 'note2');
        put(path.join(root, 'secret.png'), 'SECRET');
        put(path.join(src, 'images', 'p.png'), 'P');
        put(path.join(src, 'files', 'y.css'), 'i{background:url(../images/p.png)}');
        const html = '<link rel=stylesheet href="y.css"><img src="../images/p.png"><img src="../../secret.png">';
        put(path.join(src, 'files', 'x.html'), html);
        fs.mkdirSync(dst, { recursive: true });

        const results: HtmlCarryResult[] = [];
        const name = NotesFileManager.copyTreeFileEntityTo(path.join(src, 'files', 'x.html'), dst, { htmlResults: results });
        expect(name).toBe('x.html');
        const dstHtml = path.join(dst, 'files', 'x.html');
        expect(fs.readFileSync(path.join(dst, 'images', 'p.png'), 'utf8')).toBe('P');
        expect(fs.existsSync(path.join(dst, 'files', 'y.css'))).toBe(true);
        // note の外（../../secret.png）はコピーせず URL もそのまま
        expect(read(dstHtml)).toContain('<img src="../../secret.png">');
        expect(fs.existsSync(path.join(dst, 'images', 'secret.png'))).toBe(false);
        expect(expectHtmlResolvesUnder(dstHtml, dst, ['../../secret.png']).length).toBe(3);
        expect(results.length).toBe(1);
        expect(results[0].result.copied.length).toBe(2);
        expect(results[0].result.outside).toEqual([path.join(root, 'secret.png')]);
        // 元は触らない（コピー）
        expect(read(path.join(src, 'files', 'x.html'))).toBe(html);
        expect(fs.existsSync(path.join(src, 'images', 'p.png'))).toBe(true);

        // HTML でないものは従来どおり files/ へ uniquify コピー（html の結果は積まない）
        put(path.join(src, 'files', 'x.pdf'), 'X');
        put(path.join(dst, 'files', 'x.pdf'), 'OLD');
        expect(NotesFileManager.copyTreeFileEntityTo(path.join(src, 'files', 'x.pdf'), dst, { htmlResults: results })).toBe('x-1.pdf');
        expect(results.length).toBe(1);
    });

    test('AC-10 .out Move to Other Note carries node attachments, node images and an HTML attachment\'s assets; they resolve from the destination .out', async () => {
        const src = tmp('hmo-out-src-');
        const dst = tmp('hmo-out-dst-');
        put(path.join(src, 'files', 'report.pdf'), 'REPORT');
        put(path.join(src, 'images', 'pic.png'), 'PIC');
        put(path.join(src, 'images', 'shared.png'), 'SHARED');
        put(path.join(src, 'images', 'hero.png'), 'HERO');
        put(path.join(src, 'images', 'obg.png'), 'OBG');
        put(path.join(src, 'files', 'ostyle.css'), 'h1{background:url(../images/obg.png)}');
        put(path.join(src, 'files', 'odoc.pdf'), 'ODOC');
        put(path.join(src, 'files', 'page.html'), '<link rel="stylesheet" href="ostyle.css"><img src="../images/hero.png"><a href="odoc.pdf">d</a>');
        put(path.join(src, 'p1.md'), '# page\n\n![](images/pm.png)\n');
        put(path.join(src, 'images', 'pm.png'), 'PM');
        const fm = new NotesFileManager(src);
        const { id } = makeOut(fm, 'Doc', [
            { id: 'n1', filePath: 'files/report.pdf' },
            { id: 'n2', images: ['images/pic.png', 'images/shared.png'] },
            { id: 'n3', filePath: 'files/page.html' },
            { id: 'n4', isPage: true, pageId: 'p1' },
        ]);
        // 元に残る md が shared.png を使う
        const keepMd = fm.createMarkdownFile('Keep', null);
        fs.writeFileSync(keepMd, '# Keep\n\n![](images/shared.png)\n', 'utf8');

        const results: HtmlCarryResult[] = [];
        const newId = await fm.moveFileItemToOtherNote(id, dst, { htmlResults: results }) as string;
        expect(newId).toBeTruthy();

        // 移動先の .out の node の添付・画像が .out の場所から解決する
        const dstOut = path.join(dst, `${newId}.out`);
        const data = JSON.parse(read(dstOut));
        const refs: string[] = [];
        for (const n of Object.values(data.nodes) as any[]) {
            if (n.filePath) { refs.push(n.filePath); }
            for (const im of n.images || []) { refs.push(im); }
        }
        expect(refs.sort()).toEqual(['files/page.html', 'files/report.pdf', 'images/pic.png', 'images/shared.png']);
        for (const r of refs) {
            expect(fs.existsSync(path.resolve(path.dirname(dstOut), r)), r).toBe(true);
        }
        expect(read(path.join(dst, 'files', 'report.pdf'))).toBe('REPORT');
        // 添付の HTML の参照先もそろって解決する（同じ名前・同じ相対位置）
        const targets = expectHtmlResolvesUnder(path.join(dst, 'files', 'page.html'), dst);
        expect(targets).toEqual(expect.arrayContaining([
            path.join(dst, 'files', 'ostyle.css'), path.join(dst, 'images', 'hero.png'), path.join(dst, 'files', 'odoc.pdf'), path.join(dst, 'images', 'obg.png'),
        ]));
        // page md の画像は今までどおり
        expect(fs.existsSync(path.join(dst, 'images', 'pm.png'))).toBe(true);

        // 元: ほかが使わない資産は消え、残る md が使う shared.png は残る
        for (const gone of ['files/report.pdf', 'images/pic.png', 'files/page.html', 'images/hero.png', 'files/ostyle.css', 'images/obg.png', 'files/odoc.pdf', 'images/pm.png', 'p1.md', `${id}.out`]) {
            expect(fs.existsSync(path.join(src, gone)), gone).toBe(false);
        }
        expect(read(path.join(src, 'images', 'shared.png'))).toBe('SHARED');
        expect(results.map((r) => r.name)).toEqual(['page.html']);
    });

    test('AC-5 AC-10 a file at the note root that an HTML or a node points to is never deleted from the source (only images/ and files/ are cleaned)', async () => {
        // tree の HTML 項目: note の中なので運ぶ（dst の files/ へ）が、元の note の直下のファイルは消さない
        {
            const src = tmp('hmo-root-tree-src-');
            const dst = tmp('hmo-root-tree-dst-');
            put(path.join(src, 'readme.txt'), 'README');
            const fm = new NotesFileManager(src);
            const id = fm.registerTreeFile('r.html', 'R', null, 0, Buffer.from('<a href="../readme.txt">r</a>', 'utf8'));
            const newId = await fm.moveFileItemToOtherNote(id, dst) as string;
            const dstHtml = new NotesFileManager(dst).getTreeFilePath(newId) as string;
            expect(expectHtmlResolvesUnder(dstHtml, dst)).toEqual([path.join(dst, 'files', 'readme.txt')]);
            expect(read(path.join(src, 'readme.txt'))).toBe('README');
            expect(fs.existsSync(path.join(src, 'files', 'r.html'))).toBe(false);
        }
        // md の 📎 の HTML: tree の HTML 項目と同じ正典（copyFileEntity）で運ぶ — note の中なので運ぶ（dst の files/ へ）が、
        // 元の note の直下のファイルは消さない（spec 20261119-1746 data-safety F1 で同じ名前の計画をやめた）
        {
            const src = tmp('hmo-root-md-src-');
            const dst = tmp('hmo-root-md-dst-');
            put(path.join(src, 'readme.txt'), 'README');
            put(path.join(src, 'files', 'p.html'), '<a href="../readme.txt">r</a>');
            const fm = new NotesFileManager(src);
            const mdPath = fm.createMarkdownFile('Doc', null);
            fs.writeFileSync(mdPath, '# Doc\n\n[📎 p](files/p.html)\n', 'utf8');
            const results: HtmlCarryResult[] = [];
            const newMdId = await fm.moveFileItemToOtherNote(path.basename(mdPath, '.md'), dst, { htmlResults: results }) as string;
            expect(newMdId).toBeTruthy();
            const link = read(path.join(dst, `${newMdId}.md`)).match(/\[📎 p\]\(([^)]+)\)/);
            expect(expectHtmlResolvesUnder(path.resolve(dst, link![1]), dst)).toEqual([path.join(dst, 'files', 'readme.txt')]);
            expect(read(path.join(src, 'readme.txt'))).toBe('README');
            expect(fs.existsSync(path.join(dst, 'readme.txt'))).toBe(false);
            expect(results[0].result.outside).toEqual([]);
        }
        // .out の node の添付が note の直下を指す: 運ばず、消さない
        {
            const src = tmp('hmo-root-out-src-');
            const dst = tmp('hmo-root-out-dst-');
            put(path.join(src, 'readme.txt'), 'README');
            const fm = new NotesFileManager(src);
            const { id } = makeOut(fm, 'Doc', [{ id: 'r1', filePath: 'readme.txt' }]);
            expect(await fm.moveFileItemToOtherNote(id, dst)).toBeTruthy();
            expect(read(path.join(src, 'readme.txt'))).toBe('README');
            expect(fs.existsSync(path.join(dst, 'readme.txt'))).toBe(false);
        }
    });

    test('AC-10 .out Move to Other Note keeps node attachments another .out or a tree item still uses', async () => {
        const src = tmp('hmo-out-keep-src-');
        const dst = tmp('hmo-out-keep-dst-');
        put(path.join(src, 'files', 'common.pdf'), 'COMMON');
        put(path.join(src, 'files', 'manual.pdf'), 'MANUAL');
        put(path.join(src, 'images', 'only.png'), 'ONLY');
        const fm = new NotesFileManager(src);
        const { id } = makeOut(fm, 'Moving', [
            { id: 'a1', filePath: 'files/common.pdf' },
            { id: 'a2', filePath: 'files/manual.pdf' },
            { id: 'a3', images: ['images/only.png'] },
        ]);
        // 元に残る別の .out も common.pdf を使う
        makeOut(fm, 'Staying', [{ id: 'b1', filePath: 'files/common.pdf' }]);
        // manual.pdf はそれ自体が tree の項目
        const s = fm.getStructure();
        s.items.manualitem = { type: 'file', id: 'manualitem', title: 'manual.pdf', ext: 'file', filename: 'manual.pdf' };
        s.rootIds.push('manualitem');
        fm.saveStructure();

        const newId = await fm.moveFileItemToOtherNote(id, dst) as string;
        expect(newId).toBeTruthy();
        for (const f of ['files/common.pdf', 'files/manual.pdf', 'images/only.png']) {
            expect(fs.existsSync(path.join(dst, f)), `dst ${f}`).toBe(true);
        }
        expect(read(path.join(src, 'files', 'common.pdf'))).toBe('COMMON');
        expect(read(path.join(src, 'files', 'manual.pdf'))).toBe('MANUAL');
        expect(fs.existsSync(path.join(src, 'images', 'only.png'))).toBe(false);
    });
});

// ═══ spec 20261119-1746 data-safety F1・F3c・F4: 移動先の同じ名前のファイルを上書きしない・失敗しても前からあるものを消さない ═══

/** dir の下の全部（相対パス → '<dir>' か中身）。移動先・移動元が変わっていないことを確かめる */
function snapshotTree(dir: string): Map<string, string> {
    const out = new Map<string, string>();
    const walk = (d: string): void => {
        for (const e of fs.readdirSync(d, { withFileTypes: true })) {
            const abs = path.join(d, e.name);
            const rel = path.relative(dir, abs);
            if (e.isDirectory()) { out.set(rel, '<dir>'); walk(abs); } else { out.set(rel, fs.readFileSync(abs).toString('latin1')); }
        }
    };
    walk(dir);
    return out;
}

/** 移動先 note: 運ぶものと同じ名前の自分のファイルを、自分の項目（tree の HTML・CSS 項目と .out の node）から使う。中身を返す */
function setupDstOwnFiles(dst: string): Map<string, string> {
    const own = new Map<string, string>([
        ['files/report.pdf', 'DST-REPORT'],
        ['files/report.html', '<p>DST own page</p>'],
        ['files/style.css', 'p{color:blue} /* DST */'],
        ['images/logo.png', 'DST-LOGO'],
        ['images/pic.png', 'DST-PIC'],
    ]);
    for (const [rel, bytes] of own) { put(path.join(dst, rel), bytes); }
    const dstFm = new NotesFileManager(dst);
    makeOut(dstFm, 'Theirs', [{ id: 'd1', images: ['images/logo.png', 'images/pic.png'], filePath: 'files/report.pdf' }]);
    const s = dstFm.getStructure();
    s.items.theirReport = { type: 'file', id: 'theirReport', title: 'Their report', ext: 'file', filename: 'report.html' };
    s.items.theirCss = { type: 'file', id: 'theirCss', title: 'Their css', ext: 'file', filename: 'style.css' };
    s.rootIds.push('theirReport', 'theirCss');
    dstFm.saveStructure();
    return own;
}

test.describe('Move to Other Note never overwrites what the destination already has (spec 20261119-1746 data-safety F1・F3c・F4)', () => {
    test('AC-10 .out Move to Other Note gives node attachments, node images and the HTML attachment\'s references names the destination does not use; the destination\'s own files stay byte-identical and the moved .out resolves to the copies', async () => {
        const src = tmp('hmo-ow-out-src-');
        const dst = tmp('hmo-ow-out-dst-');
        put(path.join(src, 'files', 'report.pdf'), 'SRC-REPORT');
        put(path.join(src, 'images', 'pic.png'), 'SRC-PIC');
        put(path.join(src, 'images', 'logo.png'), 'SRC-LOGO');
        put(path.join(src, 'files', 'style.css'), 'p{color:red} /* SRC */');
        put(path.join(src, 'files', 'report.html'), '<link rel="stylesheet" href="style.css"><img src="../images/logo.png">');
        const fm = new NotesFileManager(src);
        const { id } = makeOut(fm, 'Doc', [
            { id: 'n1', filePath: 'files/report.pdf' },
            { id: 'n2', images: ['images/pic.png'] },
            { id: 'n3', filePath: 'files/report.html' },
            { id: 'n4', images: ['images/pic.png'] }, // 同じ実体は 1 回だけ運ぶ（D11）
        ]);
        const own = setupDstOwnFiles(dst);

        const results: HtmlCarryResult[] = [];
        const newId = await fm.moveFileItemToOtherNote(id, dst, { htmlResults: results }) as string;
        expect(newId).toBeTruthy();

        // 移動先の自分のファイルは 1 バイトも変わらず、自分の項目もそのまま
        for (const [rel, bytes] of own) { expect(read(path.join(dst, rel)), rel).toBe(bytes); }
        const dstFm = new NotesFileManager(dst);
        expect(dstFm.getTreeFilePath('theirReport')).toBe(path.join(dst, 'files', 'report.html'));
        expect(dstFm.getTreeFilePath('theirCss')).toBe(path.join(dst, 'files', 'style.css'));

        // 動かした .out は重ならない名前のコピーを指し、そこに元の中身がある
        const dstOut = path.join(dst, `${newId}.out`);
        const nodes = JSON.parse(read(dstOut)).nodes;
        expect(nodes.n1.filePath).toBe('files/report-1.pdf');
        expect(nodes.n2.images).toEqual(['images/pic-1.png']);
        expect(nodes.n4.images).toEqual(['images/pic-1.png']);
        expect(nodes.n3.filePath).toBe('files/report-1.html');
        expect(read(path.resolve(path.dirname(dstOut), nodes.n1.filePath))).toBe('SRC-REPORT');
        expect(read(path.resolve(path.dirname(dstOut), nodes.n2.images[0]))).toBe('SRC-PIC');
        expect(fs.existsSync(path.join(dst, 'images', 'pic-2.png'))).toBe(false);
        // 添付の HTML の参照先も重ならない名前で運ばれ、移動先の HTML から解決する
        const targets = expectHtmlResolvesUnder(path.resolve(path.dirname(dstOut), nodes.n3.filePath), dst);
        expect(targets.sort()).toEqual([path.join(dst, 'files', 'style-1.css'), path.join(dst, 'images', 'logo-1.png')].sort());
        expect(read(path.join(dst, 'images', 'logo-1.png'))).toBe('SRC-LOGO');
        expect(read(path.join(dst, 'files', 'style-1.css'))).toBe('p{color:red} /* SRC */');

        // 元: ほかが使わない資産は消える（運んだ先が -N でも後始末は効く）
        for (const gone of ['files/report.pdf', 'images/pic.png', 'files/report.html', 'files/style.css', 'images/logo.png', `${id}.out`]) {
            expect(fs.existsSync(path.join(src, gone)), gone).toBe(false);
        }
        expect(results.map((r) => r.name)).toEqual(['report.html']);
        expect(results[0].result.failed).toEqual([]);
    });

    test('AC-5 md Move to Other Note gives an attached HTML and its references names the destination does not use; the moved md links the copies and the destination\'s own files stay byte-identical', async () => {
        const src = tmp('hmo-ow-md-src-');
        const dst = tmp('hmo-ow-md-dst-');
        put(path.join(src, 'images', 'logo.png'), 'SRC-LOGO');
        put(path.join(src, 'files', 'style.css'), 'p{color:red} /* SRC */');
        put(path.join(src, 'files', 'report.html'), '<link rel="stylesheet" href="style.css"><img src="../images/logo.png">');
        put(path.join(src, 'files', 'my page.html'), '<p>SRC my page</p>');
        const fm = new NotesFileManager(src);
        const mdPath = fm.createMarkdownFile('Doc', null);
        // 📎・<…> の 📎・percent-encode の普通のリンクで同じ HTML を指す
        fs.writeFileSync(mdPath, '# Doc\n\n[📎 report](files/report.html)\n\n[📎 my page](<files/my page.html>)\n\n[again](files/my%20page.html#top)\n', 'utf8');
        const own = setupDstOwnFiles(dst);
        put(path.join(dst, 'files', 'my page.html'), '<p>DST my page</p>');
        own.set('files/my page.html', '<p>DST my page</p>');

        const results: HtmlCarryResult[] = [];
        const newId = await fm.moveFileItemToOtherNote(path.basename(mdPath, '.md'), dst, { htmlResults: results }) as string;
        expect(newId).toBeTruthy();

        for (const [rel, bytes] of own) { expect(read(path.join(dst, rel)), rel).toBe(bytes); }
        const body = read(path.join(dst, `${newId}.md`));
        expect(body).toContain('[📎 report](files/report-1.html)');
        expect(body).toContain('[📎 my page](<files/my page-1.html>)');
        expect(body).toContain('[again](files/my%20page-1.html#top)');
        const targets = expectHtmlResolvesUnder(path.join(dst, 'files', 'report-1.html'), dst);
        expect(targets.sort()).toEqual([path.join(dst, 'files', 'style-1.css'), path.join(dst, 'images', 'logo-1.png')].sort());
        expect(read(path.join(dst, 'images', 'logo-1.png'))).toBe('SRC-LOGO');
        expect(read(path.join(dst, 'files', 'my page-1.html'))).toBe('<p>SRC my page</p>');
        expect(results.map((r) => r.name).sort()).toEqual(['my page.html', 'report.html']);
        // 元: md と、ほかが使わない HTML・参照先は消える
        for (const gone of [path.basename(mdPath), 'files/report.html', 'files/my page.html', 'files/style.css', 'images/logo.png']) {
            expect(fs.existsSync(path.join(src, gone)), gone).toBe(false);
        }
    });

    test('AC-10 a copy failure in Move to Other Note keeps every file the destination already had and removes only what the move created', async () => {
        const src = tmp('hmo-fail-src-');
        const dst = tmp('hmo-fail-dst-');
        put(path.join(src, 'images', 'pic.png'), 'SRC-PIC');
        put(path.join(src, 'files', 'report.pdf'), 'SRC-REPORT');
        put(path.join(src, 'images', 'logo.png'), 'SRC-LOGO');
        put(path.join(src, 'p1.md'), '# page\n\n![](images/logo.png)\n');
        const fm = new NotesFileManager(src);
        const { id } = makeOut(fm, 'Doc', [
            { id: 'n1', images: ['images/pic.png'] },
            { id: 'n2', filePath: 'files/report.pdf' },
            { id: 'n3', isPage: true, pageId: 'p1' },
        ]);
        put(path.join(dst, 'images', 'logo.png'), 'DST-LOGO');
        put(path.join(dst, 'images', 'pic.png'), 'DST-PIC');
        // 移動先の files がファイル = フォルダを作れない → node の添付のコピーで失敗する（権限に頼らない）。
        // その前に page md と、page md の画像（同じ名前で images/logo.png を上書き — md の資産は範囲外）と node の画像（pic-1.png）を書いている
        put(path.join(dst, 'files'), 'BLOCK');
        const dfm = new NotesFileManager(dst);
        dfm.getStructure();
        dfm.saveStructure();
        const before = snapshotTree(dst);
        const srcBefore = snapshotTree(src);

        expect(await fm.moveFileItemToOtherNote(id, dst)).toBeNull();

        // 前からあったものは消えない（上書きされた images/logo.png も）。この移動で作ったもの（.out・page md・pic-1.png）は残らない
        expect(Array.from(snapshotTree(dst).keys()).sort()).toEqual(Array.from(before.keys()).sort());
        expect(fs.existsSync(path.join(dst, 'images', 'logo.png'))).toBe(true);
        expect(read(path.join(dst, 'images', 'pic.png'))).toBe('DST-PIC');
        expect(read(path.join(dst, 'files'))).toBe('BLOCK');
        expect(read(path.join(dst, 'outline.note'))).toBe(before.get('outline.note'));
        // 元は何も変わらない
        expect(snapshotTree(src)).toEqual(srcBefore);
        expect(new NotesFileManager(src).getStructure().items[id]).toBeTruthy();
    });

    test('AC-5 tree HTML item: when a reference cannot be copied, Move to Other Note keeps the source HTML, its assets and its tree item (a copy) and reports the failure', async () => {
        const src = tmp('hmo-part-tree-src-');
        const dst = tmp('hmo-part-tree-dst-');
        put(path.join(src, 'images', 'photo.png'), 'PHOTO');
        const fm = new NotesFileManager(src);
        const id = fm.registerTreeFile('page.html', 'Page', null, 0, Buffer.from('<img src="../images/photo.png">', 'utf8'));
        // 移動先の images がファイル → 画像のコピーだけ失敗する（HTML 本体は files/ へ入る）
        put(path.join(dst, 'images'), 'BLOCK');

        const results: HtmlCarryResult[] = [];
        const newId = await fm.moveFileItemToOtherNote(id, dst, { htmlResults: results }) as string;
        expect(newId).toBeTruthy();
        expect(results.length).toBe(1);
        expect(results[0].result.failed).toEqual([path.join(src, 'images', 'photo.png')]);
        // 移動先には入る（コピー）
        const dstFm = new NotesFileManager(dst);
        expect(dstFm.getTreeFilePath(newId)).toBe(path.join(dst, 'files', 'page.html'));
        // 元の HTML・画像・ツリーの項目は残り、元の HTML は今までどおり解決する
        expect(new NotesFileManager(src).getStructure().items[id]).toMatchObject({ type: 'file', ext: 'file', filename: 'page.html' });
        expect(read(path.join(src, 'images', 'photo.png'))).toBe('PHOTO');
        expectHtmlResolvesUnder(path.join(src, 'files', 'page.html'), src);
    });

    test('AC-5 md Move to Other Note moves the md but keeps an attached HTML and its assets in the source when one of its references cannot be copied', async () => {
        const src = tmp('hmo-part-md-src-');
        const dst = tmp('hmo-part-md-dst-');
        put(path.join(src, 'images', 'photo.png'), 'PHOTO');
        put(path.join(src, 'files', 'page.html'), '<img src="../images/photo.png">');
        const fm = new NotesFileManager(src);
        const mdPath = fm.createMarkdownFile('Doc', null);
        fs.writeFileSync(mdPath, '# Doc\n\n[📎 page](files/page.html)\n', 'utf8');
        put(path.join(dst, 'images'), 'BLOCK');

        const results: HtmlCarryResult[] = [];
        const newId = await fm.moveFileItemToOtherNote(path.basename(mdPath, '.md'), dst, { htmlResults: results }) as string;
        expect(newId).toBeTruthy();
        expect(results.map((r) => r.name)).toEqual(['page.html']);
        expect(results[0].result.failed).toEqual([path.join(src, 'images', 'photo.png')]);
        // md は動き、移動先の HTML のコピーを指す
        expect(fs.existsSync(mdPath)).toBe(false);
        const link = read(path.join(dst, `${newId}.md`)).match(/\[📎 page\]\(([^)]+)\)/);
        expect(fs.existsSync(path.resolve(dst, link![1]))).toBe(true);
        // 元の HTML と画像は残る（コピー扱い）
        expect(read(path.join(src, 'files', 'page.html'))).toBe('<img src="../images/photo.png">');
        expect(read(path.join(src, 'images', 'photo.png'))).toBe('PHOTO');
    });

    test('AC-5 an HTML whose links go deeper than the transfer limit (truncated) stays in the source with everything it links: tree HTML item and md 📎 HTML', async () => {
        // FOLDER_IMPORT_MAX_DEPTH（20）段を超える <a href> の鎖（p0 → p1 → … → p22）
        const chain = (note: string): void => {
            for (let i = 1; i <= 22; i++) { put(path.join(note, 'files', `p${i}.html`), `<a href="p${i + 1}.html">next</a>`); }
        };
        const allKept = (note: string): void => {
            for (let i = 0; i <= 22; i++) { expect(fs.existsSync(path.join(note, 'files', `p${i}.html`)), `p${i}.html`).toBe(true); }
        };
        {
            const src = tmp('hmo-trunc-tree-src-');
            const dst = tmp('hmo-trunc-tree-dst-');
            chain(src);
            const fm = new NotesFileManager(src);
            const id = fm.registerTreeFile('p0.html', 'P0', null, 0, Buffer.from('<a href="p1.html">next</a>', 'utf8'));
            const results: HtmlCarryResult[] = [];
            expect(await fm.moveFileItemToOtherNote(id, dst, { htmlResults: results })).toBeTruthy();
            expect(results[0].result.truncated).toBe(true);
            expect(new NotesFileManager(src).getStructure().items[id]).toBeTruthy();
            allKept(src);
        }
        {
            const src = tmp('hmo-trunc-md-src-');
            const dst = tmp('hmo-trunc-md-dst-');
            chain(src);
            put(path.join(src, 'files', 'p0.html'), '<a href="p1.html">next</a>');
            const fm = new NotesFileManager(src);
            const mdPath = fm.createMarkdownFile('Doc', null);
            fs.writeFileSync(mdPath, '# Doc\n\n[📎 p0](files/p0.html)\n', 'utf8');
            const results: HtmlCarryResult[] = [];
            expect(await fm.moveFileItemToOtherNote(path.basename(mdPath, '.md'), dst, { htmlResults: results })).toBeTruthy();
            expect(results.map((r) => r.name)).toEqual(['p0.html']);
            expect(results[0].result.truncated).toBe(true);
            expect(fs.existsSync(mdPath)).toBe(false);
            allKept(src);
        }
    });

    test('AC-10 .out Move to Other Note keeps a node image that a remaining md links as images/my%20pic.png, <images/my pic.png> or with a title (macOS / Windows: also in another letter case)', async () => {
        const folds = process.platform === 'darwin' || process.platform === 'win32';
        const cases: Array<{ md: string | null; kept: boolean }> = [
            { md: null, kept: false }, // 対照: 残る md が無ければ消える
            { md: '![](images/my%20pic.png)', kept: true },
            { md: '![](<images/my pic.png>)', kept: true },
            { md: '[📎 pic](images/my%20pic.png "the pic")', kept: true },
            { md: '![](<Images/My Pic.png>)', kept: folds },
        ];
        for (const c of cases) {
            const src = tmp('hmo-keep-enc-src-');
            const dst = tmp('hmo-keep-enc-dst-');
            put(path.join(src, 'images', 'my pic.png'), 'PIC');
            const fm = new NotesFileManager(src);
            const { id } = makeOut(fm, 'Doc', [{ id: 'n1', images: ['images/my pic.png'] }]);
            if (c.md) { fs.writeFileSync(fm.createMarkdownFile('Keep', null), `# Keep\n\n${c.md}\n`, 'utf8'); }
            const newId = await fm.moveFileItemToOtherNote(id, dst) as string;
            expect(newId, String(c.md)).toBeTruthy();
            expect(read(path.join(dst, 'images', 'my pic.png')), String(c.md)).toBe('PIC');
            expect(fs.existsSync(path.join(src, 'images', 'my pic.png')), String(c.md)).toBe(c.kept);
        }
    });
});
