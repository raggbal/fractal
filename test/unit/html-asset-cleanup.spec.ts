/**
 * spec 20261119-1746-html-asset-import — AC-7（D5 / paths.md R1〜R4）:
 * 「使っているか」を数える 3 か所 — Clean Notes（cleanup-core scanSingleNoteCore。MCP の fractal_doctor・削除操作の孤児の掃除も
 * 同じ関数）/ Move to Other Note の後始末（notes-asset-mover collectSurvivingAssetRefs・cleanupMovedAssets）/ linkedfd の移動の
 * 後始末（fv-residual-refs collectFvSurvivingAssetRefs）— で、使用中の HTML（とそれがリンクする HTML・CSS）だけが使う画像・
 * ファイルは未使用にならず消されない。どこからも使われていない HTML の参照先は今までどおり未使用に出る。
 *
 * - note・linkedfd は symlink 越しのパスに作る（/tmp・/var と同じく字面 ≠ realpath。realpath と字面を混ぜると落ちる）
 * - HTML は正典 transferHtmlWithAssets で取り込んだ形（files/ の HTML が ../images/ を指す — D1）で置く
 * - HTML の URL は html-asset-refs で拾い直し、どれも実在し、削除の候補にも消された物にも入らないことを確かめる
 * - 移動の後始末は本番の経路（NotesFileManager.moveFileItemToOtherNote・folderViewMove）でも 1 本ずつ踏む
 */
import { test, expect } from '@playwright/test';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

// eslint-disable-next-line @typescript-eslint/no-var-requires
const refsLib = require('../../src/shared/html-asset-refs');
// eslint-disable-next-line @typescript-eslint/no-var-requires
const hat = require('../../src/shared/html-asset-transfer');
// eslint-disable-next-line @typescript-eslint/no-var-requires
const cleanup = require('../../src/shared/cleanup-core');
// eslint-disable-next-line @typescript-eslint/no-var-requires
const mover = require('../../src/shared/notes-asset-mover');
// eslint-disable-next-line @typescript-eslint/no-var-requires
const fvr = require('../../src/shared/fv-residual-refs');

const SRC_PREFIX = path.join(__dirname, '..', '..', 'src') + path.sep;
function purgeSrcCache(): void {
    for (const key of Object.keys(require.cache)) {
        if (key.startsWith(SRC_PREFIX)) { delete require.cache[key]; }
    }
}
function requireWithVscodeStub(modulePath: string): any {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const Module = require('module');
    const origLoad = Module._load;
    purgeSrcCache();
    Module._load = function (request: string) {
        if (request === 'vscode') {
            return {
                workspace: { getConfiguration: () => ({ get: () => undefined }), fs: { delete: async () => {} } },
                Uri: { file: (p: string) => ({ fsPath: p }), joinPath: () => ({}) },
                commands: { executeCommand: () => {} },
                window: { showErrorMessage: () => {}, showInformationMessage: () => {}, showWarningMessage: () => {} },
                env: {}, ViewColumn: {}, EventEmitter: class {},
            };
        }
        // eslint-disable-next-line prefer-rest-params
        return origLoad.apply(this, arguments as any);
    };
    try { return require(modulePath); } finally { Module._load = origLoad; purgeSrcCache(); }
}

// ─── 一時フォルダ（symlink 越し） ─────────────────────────

const made: string[] = [];
test.afterAll(() => {
    for (const p of made.reverse()) { try { fs.rmSync(p, { recursive: true, force: true }); } catch { /* ignore */ } }
});
/** 実体は tmp、返すのは symlink 越しのパス（字面 ≠ realpath を全 OS で作る） */
function linkedTmp(prefix: string): string {
    const real = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
    const link = real + '-link';
    fs.symlinkSync(real, link, 'dir');
    made.push(real, link);
    expect(fs.realpathSync(link)).not.toBe(link);
    return link;
}
function put(p: string, content: string | Buffer): void {
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, content);
}

// ─── HTML の URL を拾い直す（html-asset-refs） ─────────────

/** HTML（と、それがリンクする HTML・CSS）のローカル URL が指すファイルの絶対パス（字面） */
function htmlTargets(entryAbs: string): string[] {
    const first = path.resolve(entryAbs);
    const seen = new Set<string>([first]);
    const queue = [first];
    const out: string[] = [];
    while (queue.length > 0) {
        const doc = queue.shift() as string;
        const text = fs.readFileSync(doc, 'latin1');
        const isCss = /\.css$/i.test(doc);
        const refs = isCss ? refsLib.scanCssRefs(text) : refsLib.scanHtmlRefs(text).refs;
        for (const r of refs) {
            const u = String(r.url).trim();
            if (!refsLib.isLocalRef(u)) { continue; }
            const p = decodeURIComponent(refsLib.splitRefSuffix(u.replace(/\\/g, '/')).path);
            const abs = path.isAbsolute(p) ? path.normalize(p) : path.resolve(path.dirname(doc), p);
            out.push(abs);
            if (/\.(html?|css)$/i.test(abs) && !seen.has(abs) && fs.existsSync(abs)) { seen.add(abs); queue.push(abs); }
        }
    }
    return out;
}

/** HTML の参照先がすべて実在し、どれも消す候補・消された物に入っていない（参照が minRefs 件以上あること — 空振りしない） */
function expectHtmlIntact(htmlAbs: string, removed: string[], minRefs: number): void {
    const targets = htmlTargets(htmlAbs);
    expect(targets.length, `${path.basename(htmlAbs)} の参照の数`).toBeGreaterThanOrEqual(minRefs);
    const gone = new Set(removed.map((p) => path.resolve(p)));
    for (const t of targets) {
        expect(fs.existsSync(t), `${path.basename(htmlAbs)} の参照先が無い: ${t}`).toBe(true);
        expect(gone.has(t), `使用中の HTML の参照先が未使用・削除に回った: ${t}`).toBe(false);
    }
}

// ─── note・取り込む元 ─────────────────────────────────

function mkNote(): string {
    const note = linkedTmp('hac-note-');
    fs.mkdirSync(path.join(note, 'images'), { recursive: true });
    fs.mkdirSync(path.join(note, 'files'), { recursive: true });
    writeStructure(note, {});
    return note;
}
function writeStructure(note: string, items: Record<string, unknown>): void {
    fs.writeFileSync(path.join(note, 'outline.note'), JSON.stringify({ version: 1, rootIds: Object.keys(items), items }, null, 2));
}
const treeFile = (id: string, filename: string) => ({ [id]: { type: 'file', id, title: filename, ext: 'file', filename } });
/** どこからも使われていない画像・添付（候補に出るべきもの） */
function putOrphans(note: string): void {
    put(path.join(note, 'images', 'stale.png'), 'STALE');
    put(path.join(note, 'files', 'stale.pdf'), 'STALE');
}
/** 正典で note に取り込む（HTML → files/、画像 → images/、ほか → files/） */
function importInto(note: string, srcHtml: string): { destHtmlPath: string; newName: string; copied: string[] } {
    return hat.transferHtmlWithAssets(srcHtml, hat.htmlDestForNote(path.join(note, 'images'), path.join(note, 'files')));
}

/** 取り込む元のサイト: page.html → 画像（srcset・%20・<style>・CSS の url()）・CSS（@import）・PDF・font・リンク先の HTML（戻りリンク付き） */
function mkSite(): string {
    const src = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'hac-site-')));
    made.push(src);
    for (const f of ['a.png', 'a2.png', 'sp ace.png', 'st.png', 'bg.png', 'b.png']) { put(path.join(src, 'img', f), f); }
    put(path.join(src, 'doc.pdf'), 'PDF');
    put(path.join(src, 'fonts', 'f.woff2'), 'FONT');
    put(path.join(src, 'css', 's.css'), '@import "more.css";\nbody{background:url(../img/bg.png)}\n@font-face{src:url("../fonts/f.woff2")}\n');
    put(path.join(src, 'css', 'more.css'), 'a{color:red}\n');
    put(path.join(src, 'sub', 'b.html'), '<img src="../img/b.png"><a href="../page.html">back</a>');
    put(path.join(src, 'page.html'), [
        '<!DOCTYPE html><html><head><meta charset="utf-8">',
        '<link rel="stylesheet" href="css/s.css">',
        '<style>.x{background:url(\'img/st.png\')}</style></head>',
        '<body><img src="img/a.png" srcset="img/a2.png 2x"><img src="img/sp%20ace.png">',
        '<a href="doc.pdf#p=2">pdf</a><a href="sub/b.html">b</a></body></html>',
    ].join('\n'));
    return src;
}
/** mkSite の page.html を取り込んだときの参照先の数（page 7 + s.css 3 + b.html 2） */
const SITE_REFS = 12;
const SITE_ASSETS = [
    'files/b.html', 'files/doc.pdf', 'files/f.woff2', 'files/more.css', 'files/s.css',
    'images/a.png', 'images/a2.png', 'images/b.png', 'images/bg.png', 'images/sp ace.png', 'images/st.png',
];

const rels = (cands: Array<{ relPath: string }>): string[] => cands.map((c) => c.relPath.split(path.sep).join('/')).sort();
const absOf = (cands: Array<{ absPath: string }>): string[] => cands.map((c) => c.absPath);

// ═══ R1 / R4: Clean Notes（scanSingleNoteCore） ═══════════════════════════════

test.describe('AC-7 Clean Notes counts HTML references (scanSingleNoteCore)', () => {

    test('AC-7 Clean Notes keeps the images/ and files/ assets of an HTML registered as a tree file item', async () => {
        const note = mkNote();
        const r = importInto(note, path.join(mkSite(), 'page.html'));
        expect(r.copied.length).toBe(SITE_ASSETS.length);
        writeStructure(note, treeFile('h1', r.newName));
        putOrphans(note);
        const cands = await cleanup.scanSingleNoteCore(note);
        expect(rels(cands)).toEqual(['files/stale.pdf', 'images/stale.png']);
        expectHtmlIntact(r.destHtmlPath, absOf(cands), SITE_REFS);
    });

    test('AC-7 Clean Notes keeps the assets of an HTML attached to an outliner node (node.filePath)', async () => {
        const note = mkNote();
        const r = importInto(note, path.join(mkSite(), 'page.html'));
        fs.writeFileSync(path.join(note, 'main.out'), JSON.stringify({
            version: 1, title: 'Main', pageDir: '.', imageDir: './images', fileDir: './files', rootIds: ['n1'],
            nodes: { n1: { id: 'n1', parentId: null, children: [], text: 'page', isPage: false, pageId: null, images: [], filePath: `files/${r.newName}` } },
        }, null, 2));
        writeStructure(note, { main: { type: 'file', id: 'main', title: 'Main' } });
        putOrphans(note);
        const cands = await cleanup.scanSingleNoteCore(note);
        expect(rels(cands)).toEqual(['files/stale.pdf', 'images/stale.png']);
        expectHtmlIntact(r.destHtmlPath, absOf(cands), SITE_REFS);
    });

    test('AC-7 Clean Notes keeps the assets of an HTML attached by 📎 in a live md', async () => {
        const note = mkNote();
        const r = importInto(note, path.join(mkSite(), 'page.html'));
        fs.writeFileSync(path.join(note, 'doc.md'), `# Doc\n\n[📎 page](files/${r.newName})\n`);
        writeStructure(note, { doc: { type: 'file', id: 'doc', title: 'Doc', ext: 'md' } });
        putOrphans(note);
        const cands = await cleanup.scanSingleNoteCore(note);
        expect(rels(cands)).toEqual(['files/stale.pdf', 'images/stale.png']);
        expectHtmlIntact(r.destHtmlPath, absOf(cands), SITE_REFS);
    });

    test('AC-7 Clean Notes keeps an HTML linked from a live HTML with its assets; once nothing uses them they are listed again', async () => {
        const src = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'hac-chain-')));
        made.push(src);
        put(path.join(src, 'index.html'), '<a href="p/b.html">b</a>');
        put(path.join(src, 'p', 'b.html'), '<img src="../i/b.png"><a href="c.html">c</a><link rel=stylesheet href="../c/b.css">');
        put(path.join(src, 'p', 'c.html'), '<img src="../i/c.png">');
        put(path.join(src, 'c', 'b.css'), 'x{background:url("../i/bcss.png")}');
        for (const f of ['b.png', 'c.png', 'bcss.png']) { put(path.join(src, 'i', f), f); }
        const note = mkNote();
        const r = importInto(note, path.join(src, 'index.html'));
        writeStructure(note, treeFile('idx', r.newName));
        putOrphans(note);
        // index だけが tree の項目。b.html・c.html・b.css と画像は index からたどれるだけ
        const cands = await cleanup.scanSingleNoteCore(note);
        expect(rels(cands)).toEqual(['files/stale.pdf', 'images/stale.png']);
        expectHtmlIntact(r.destHtmlPath, absOf(cands), 6);
        // index を tree から外す = どこからも使われない HTML → HTML もリンク先もその参照先も候補に出る（今までどおり）
        writeStructure(note, {});
        const after = await cleanup.scanSingleNoteCore(note);
        expect(rels(after)).toEqual([
            'files/b.css', 'files/b.html', 'files/c.html', 'files/index.html', 'files/stale.pdf',
            'images/b.png', 'images/bcss.png', 'images/c.png', 'images/stale.png',
        ]);
    });

    test('AC-7 Clean Notes still lists an orphan HTML and its assets, except the ones another live item uses', async () => {
        const note = mkNote();
        const r = importInto(note, path.join(mkSite(), 'page.html'));
        // page.html はどこからも使われない。a.png だけは使用中の md も使う
        fs.writeFileSync(path.join(note, 'doc.md'), '# Doc\n\n![a](images/a.png)\n');
        writeStructure(note, { doc: { type: 'file', id: 'doc', title: 'Doc', ext: 'md' } });
        putOrphans(note);
        const cands = await cleanup.scanSingleNoteCore(note);
        const expected = [...SITE_ASSETS.filter((p) => p !== 'images/a.png'), `files/${r.newName}`, 'files/stale.pdf', 'images/stale.png'].sort();
        expect(rels(cands)).toEqual(expected);
        expect(cands.find((c: any) => c.relPath.endsWith(r.newName)).type).toBe('orphan-file');
    });

    test('AC-7 Clean Notes keeps an md a live HTML links to, with that md\'s 📎 HTML (and its image)', async () => {
        const note = mkNote();
        // HTML がリンクする md は files/ にただのファイルとして入る（その md の資産は運ばない — spec のスコープ外）。
        // md 自体は使用中（orphan-md にも orphan-file にも出ない）。その md の 📎 の HTML は md の規則（Pass2）で使用中になり、
        // その HTML の参照先も使用中（HTML → md → HTML のくり返し）
        put(path.join(note, 'files', 'page.html'), '<img src="../images/p.png"><a href="guide.md">guide</a>');
        put(path.join(note, 'files', 'guide.md'), '# Guide\n\n[📎 more](more.html)\n');
        put(path.join(note, 'files', 'more.html'), '<img src="../images/m.png">');
        for (const f of ['p.png', 'm.png']) { put(path.join(note, 'images', f), f); }
        writeStructure(note, treeFile('pg', 'page.html'));
        putOrphans(note);
        const cands = await cleanup.scanSingleNoteCore(note);
        expect(rels(cands)).toEqual(['files/stale.pdf', 'images/stale.png']);
        expectHtmlIntact(path.join(note, 'files', 'page.html'), absOf(cands), 2);
        expectHtmlIntact(path.join(note, 'files', 'more.html'), absOf(cands), 1);
    });

    test('AC-7 Clean Notes keeps files an HTML reaches by the note\'s real path or through a symlink inside the note', async () => {
        const note = mkNote();
        const noteReal = fs.realpathSync(note);
        put(path.join(note, 'images', 'abs.png'), 'ABS');
        put(path.join(note, 'images', 'target.png'), 'TARGET');
        fs.symlinkSync(path.join('..', 'images', 'target.png'), path.join(note, 'files', 'link.png'));
        // 絶対パスは note の realpath で書く（= note の字面とは違う文字列）
        put(path.join(note, 'files', 'page.html'), `<img src="${path.join(noteReal, 'images', 'abs.png')}"><img src="link.png">`);
        writeStructure(note, treeFile('pg', 'page.html'));
        putOrphans(note);
        const cands = await cleanup.scanSingleNoteCore(note);
        expect(rels(cands)).toEqual(['files/stale.pdf', 'images/stale.png']);
        expectHtmlIntact(path.join(note, 'files', 'page.html'), absOf(cands), 2);
    });
});

// ═══ R2: Move to Other Note の後始末（notes-asset-mover） ═════════════════════

test.describe('AC-7 Move to Other Note cleanup counts HTML references (notes-asset-mover)', () => {

    test('AC-7 collectSurvivingAssetRefs counts the names an HTML in files/ references (decoded), next to the md / .out ones', () => {
        const note = mkNote();
        fs.writeFileSync(path.join(note, 'm1.md'), '# M\n![m](images/m.png)\n');
        fs.writeFileSync(path.join(note, 'work.out'), JSON.stringify({ nodes: { n1: { id: 'n1', images: ['images/n.png'], filePath: 'files/f.txt' } } }));
        // HTML が無いときは md / .out の分だけ（今までどおり）
        expect(Array.from(mover.collectSurvivingAssetRefs(note, new Set())).sort()).toEqual(['f.txt', 'm.png', 'n.png']);
        const r = importInto(note, path.join(mkSite(), 'page.html'));
        const refs: Set<string> = mover.collectSurvivingAssetRefs(note, new Set());
        for (const n of ['f.txt', 'm.png', 'n.png', r.newName, ...SITE_ASSETS.map((p) => path.basename(p))]) {
            expect(refs.has(n), `残っている参照に ${n} が無い`).toBe(true);
        }
        expect(refs.has('sp%20ace.png'), 'URL のまま（percent-encode のまま）数えた').toBe(false);
        // 除外 id の md・.out は今までどおり数えない
        const noMd: Set<string> = mover.collectSurvivingAssetRefs(note, new Set(['m1', 'work']));
        expect(noMd.has('m.png')).toBe(false);
        expect(noMd.has('n.png')).toBe(false);
        expect(noMd.has('a.png')).toBe(true);
    });

    test('AC-7 collectSurvivingAssetRefs honours excludeHtmlFiles, but keeps a leaving HTML that a remaining HTML links to', () => {
        const note = mkNote();
        put(path.join(note, 'files', 'leave.html'), '<img src="../images/only-leave.png"><link rel="stylesheet" href="leave.css">');
        put(path.join(note, 'files', 'leave.css'), 'b{background:url(../images/leave-bg.png)}');
        put(path.join(note, 'files', 'stay.html'), '<img src="../images/only-stay.png">');
        for (const f of ['only-leave.png', 'leave-bg.png', 'only-stay.png']) { put(path.join(note, 'images', f), f); }
        const leave = path.join(note, 'files', 'leave.html');

        const all: Set<string> = mover.collectSurvivingAssetRefs(note, new Set());
        expect(all.has('only-leave.png') && all.has('leave-bg.png') && all.has('leave.html')).toBe(true);

        const ex: Set<string> = mover.collectSurvivingAssetRefs(note, new Set(), { excludeHtmlFiles: new Set([leave]) });
        expect(ex.has('only-stay.png') && ex.has('stay.html')).toBe(true);
        for (const n of ['only-leave.png', 'leave-bg.png', 'leave.css', 'leave.html']) { expect(ex.has(n), n).toBe(false); }
        // 同じ HTML を realpath で渡しても同じ
        const exReal: Set<string> = mover.collectSurvivingAssetRefs(note, new Set(), { excludeHtmlFiles: new Set([fs.realpathSync(leave)]) });
        expect(exReal.has('only-leave.png')).toBe(false);

        // 残る HTML が出ていく HTML にリンクしている → リンク先として HTML も参照先も数える（リンク切れを作らない）
        put(path.join(note, 'files', 'stay.html'), '<img src="../images/only-stay.png"><a href="leave.html">l</a>');
        const linked: Set<string> = mover.collectSurvivingAssetRefs(note, new Set(), { excludeHtmlFiles: new Set([leave]) });
        for (const n of ['leave.html', 'only-leave.png', 'leave.css', 'leave-bg.png']) { expect(linked.has(n), n).toBe(true); }
    });

    // spec 20261207-1323-cleanup-reference-safety D1 / D6: 後始末は正典 census で決め（notes-asset-mover.planSourceCleanup）、OS のゴミ箱へ
    // 移す（cleanupSources — 完全に消す cleanupMovedAssets は無くした）。files/ の HTML は台帳に無くても残るものとして参照を数える
    test('AC-7 cleanupSources deletes (to the trash) what only the moved item used and keeps what a remaining HTML uses', async () => {
        const note = mkNote();
        put(path.join(note, 'outline.note'), JSON.stringify({ version: 1, rootIds: ['moving'], items: { moving: { type: 'file', id: 'moving', title: 'Moving', ext: 'md' } } }));
        put(path.join(note, 'moving.md'), '# Moving\n![s](images/shared.png)\n![o](images/only-moving.png)\n');
        put(path.join(note, 'images', 'shared.png'), 'S');
        put(path.join(note, 'images', 'only-moving.png'), 'O');
        put(path.join(note, 'files', 'stay.html'), '<img src="../images/shared.png">');
        const trashed: string[] = [];
        const report = await mover.cleanupSources(
            { root: note, kind: 'note', subjects: [path.join(note, 'moving.md')], subjectTreeIds: ['moving'], candidates: [
                { absPath: path.join(note, 'images', 'shared.png') },
                { absPath: path.join(note, 'images', 'only-moving.png') },
            ] },
            async (p: string) => { trashed.push(p); fs.rmSync(p, { force: true }); },
        );
        expect(trashed.map((p) => path.basename(p)).sort()).toEqual(['moving.md', 'only-moving.png']);
        expect(report.trashed.map((p: string) => path.basename(p)).sort()).toEqual(['moving.md', 'only-moving.png']);
        expect(report.kept.map((k: { absPath: string }) => path.basename(k.absPath))).toEqual(['shared.png']);
        expectHtmlIntact(path.join(note, 'files', 'stay.html'), trashed, 1);
    });

    test('AC-7 Move to Other Note of an md keeps the source image a remaining HTML still uses (moveFileItemToOtherNote)', async () => {
        const { NotesFileManager } = requireWithVscodeStub('../../src/shared/notes-file-manager');
        // spec 20261207-1323 D6: 元の後始末は OS のゴミ箱へ（この module instance のゴミ箱の代わり — その場で消す）
        NotesFileManager.trashImpl = async (abs: string, o: { recursive: boolean }) => { fs.rmSync(abs, { recursive: o.recursive, force: true }); };
        const srcNote = mkNote();
        const dstNote = mkNote();
        const src = new NotesFileManager(srcNote);
        const mdPath = src.createMarkdownFile('Moving', null);
        const mdId = path.basename(mdPath, '.md');
        fs.writeFileSync(mdPath, '# Moving\n\n![s](images/shared.png)\n\n![o](images/only-moving.png)\n');
        put(path.join(srcNote, 'images', 'shared.png'), 'SHARED');
        put(path.join(srcNote, 'images', 'only-moving.png'), 'ONLY');
        // 残る HTML（tree の項目）が shared.png を使う
        put(path.join(srcNote, 'files', 'stay.html'), '<img src="../images/shared.png">');
        const s = src.getStructure();
        s.items.stay = { type: 'file', id: 'stay', title: 'stay', ext: 'file', filename: 'stay.html' };
        s.rootIds.push('stay');
        src.saveStructure();

        const newId = await src.moveFileItemToOtherNote(mdId, dstNote);
        expect(newId).toBeTruthy();
        expect(fs.existsSync(path.join(dstNote, 'images', 'shared.png')), '移動先に画像が無い').toBe(true);
        expect(fs.existsSync(path.join(srcNote, 'images', 'only-moving.png')), '動かした md だけが使う画像は元から消える').toBe(false);
        expect(fs.existsSync(mdPath)).toBe(false);
        expectHtmlIntact(path.join(srcNote, 'files', 'stay.html'), [], 1);
    });
});

// ═══ R3: linkedfd の移動の後始末（fv-residual-refs） ══════════════════════════

test.describe('AC-7 linkedfd move cleanup counts HTML references (fv-residual-refs)', () => {

    /** linkedfd（実フォルダ）: HTML の隣に images/ files/（D1） */
    function mkLinked(): string {
        const root = linkedTmp('hac-fv-');
        put(path.join(root, 'docs', 'other.html'), '<img src="images/pic.png"><link rel="stylesheet" href="files/s.css">');
        put(path.join(root, 'docs', 'files', 's.css'), 'x{background:url(../images/bg.png)}');
        put(path.join(root, 'docs', 'images', 'pic.png'), 'PIC');
        put(path.join(root, 'docs', 'images', 'bg.png'), 'BG');
        put(path.join(root, 'docs', 'images', 'only-md.png'), 'ONLY');
        put(path.join(root, 'docs', 'moving.md'), '# M\n![p](images/pic.png)\n![o](images/only-md.png)\n');
        return root;
    }

    test('AC-7 fv residual refs keep an image another HTML in the linkedfd uses (md moves too)', () => {
        const root = mkLinked();
        const docs = path.join(root, 'docs');
        const { refs, aborted } = fvr.collectFvSurvivingAssetRefs(root, new Set([path.join(docs, 'moving.md')]));
        expect(aborted).toBe(false);
        for (const rel of ['images/pic.png', 'images/bg.png', 'files/s.css', 'other.html']) {
            expect(refs.has(path.join(docs, rel)), `残っている参照に ${rel} が無い`).toBe(true);
        }
        expect(refs.has(path.join(docs, 'images', 'only-md.png')), '動かす md だけが使う画像が残る側に数えられた').toBe(false);
    });

    test('AC-7 fv residual refs leave out the moving HTML (excludeHtmlAbs or excludeMdAbs), but count an HTML a remaining md 📎-links', () => {
        const root = mkLinked();
        const docs = path.join(root, 'docs');
        put(path.join(docs, 'moving.html'), '<img src="images/only-html.png"><a href="files/linked.html">l</a>');
        put(path.join(docs, 'images', 'only-html.png'), 'H');
        put(path.join(docs, 'files', 'linked.html'), '<img src="../images/linked.png">');
        put(path.join(docs, 'images', 'linked.png'), 'L');
        const moving = path.join(docs, 'moving.html');
        const linked = path.join(docs, 'files', 'linked.html');

        const all = fvr.collectFvSurvivingAssetRefs(root, new Set()).refs;
        expect(all.has(path.join(docs, 'images', 'only-html.png'))).toBe(true);

        // 動かす HTML と、一緒に動くリンク先の HTML（report.copied の HTML）を起点から外す
        for (const r of [
            fvr.collectFvSurvivingAssetRefs(root, new Set(), { excludeHtmlAbs: new Set([moving, linked]) }),
            fvr.collectFvSurvivingAssetRefs(root, new Set([moving, linked])),
        ]) {
            expect(r.aborted).toBe(false);
            for (const p of [moving, linked, path.join(docs, 'images', 'only-html.png'), path.join(docs, 'images', 'linked.png')]) {
                expect(r.refs.has(p), `外した HTML の参照が残る側に数えられた: ${p}`).toBe(false);
            }
            expect(r.refs.has(path.join(docs, 'images', 'pic.png')), 'ほかの HTML の参照が落ちた').toBe(true);
        }

        // 残る md が 📎 でリンク先の HTML をつないでいる → その HTML は残り、参照先も数える
        put(path.join(docs, 'keep.md'), '# K\n[📎 linked](files/linked.html)\n');
        const kept = fvr.collectFvSurvivingAssetRefs(root, new Set(), { excludeHtmlAbs: new Set([moving, linked]) }).refs;
        expect(kept.has(linked)).toBe(true);
        expect(kept.has(path.join(docs, 'images', 'linked.png')), '残る md がつなぐ HTML の画像が消える側に入った').toBe(true);
        expect(kept.has(path.join(docs, 'images', 'only-html.png'))).toBe(false);
    });

    test('AC-7 fv residual refs do not abort on a long HTML link chain or on many HTML files; only the md count limit aborts', () => {
        // spec 20261119-1746（regressions F6）: HTML の closure は上限なし（linkedfd の中に閉じる）。上限で aborted にすると、
        // その linkedfd の md の移動はいつも資産を残して孤児が溜まる
        const root = linkedTmp('hac-fv-limit-');
        // FOLDER_IMPORT_MAX_DEPTH（20）段を超える prev/next だけの鎖。起点にしない p0 から鎖の先まで、どの画像も数える
        for (let i = 0; i <= 24; i++) { put(path.join(root, `p${i}.html`), `<a href="p${i + 1}.html">next</a><img src="i${i}.png">`); }
        for (let i = 0; i <= 24; i++) { put(path.join(root, `i${i}.png`), 'I'); }
        const chain = fvr.collectFvSurvivingAssetRefs(root, new Set());
        expect(chain.aborted, '長い鎖で aborted になった（md の移動が資産を残し続ける）').toBe(false);
        for (let i = 0; i <= 24; i++) { expect(chain.refs.has(path.join(root, `i${i}.png`)), `i${i}.png`).toBe(true); }
        // HTML の数では打ち切らない（maxFiles は md の数）
        const two = linkedTmp('hac-fv-count-');
        put(path.join(two, 'a.html'), '<img src="x.png">');
        put(path.join(two, 'b.html'), '<img src="y.png">');
        put(path.join(two, 'x.png'), 'X');
        put(path.join(two, 'y.png'), 'Y');
        const many = fvr.collectFvSurvivingAssetRefs(two, new Set(), { maxFiles: 1 });
        expect(many.aborted, 'HTML の数で aborted になった').toBe(false);
        expect(many.refs.has(path.join(two, 'x.png')) && many.refs.has(path.join(two, 'y.png'))).toBe(true);
        // md の数の上限は今までどおり（安全側 = aborted）
        put(path.join(two, 'm1.md'), '# 1\n');
        put(path.join(two, 'm2.md'), '# 2\n');
        expect(fvr.collectFvSurvivingAssetRefs(two, new Set(), { maxFiles: 1 }).aborted).toBe(true);
        expect(fvr.collectFvSurvivingAssetRefs(two, new Set(), { maxFiles: 2 }).aborted).toBe(false);
    });

    test('AC-7 moving an md inside a linkedfd keeps the image a remaining HTML uses (folderViewMove → cleanupFvMoveSource)', async () => {
        const { NotesFileManager } = requireWithVscodeStub('../../src/shared/notes-file-manager');
        const mod = requireWithVscodeStub('../../src/shared/notes-message-handler');
        const noteDir = mkNote();
        const root = mkLinked();
        fs.mkdirSync(path.join(root, 'dst'), { recursive: true });
        const m = new NotesFileManager(noteDir);
        m.loadStructure();
        const id = m.registerFolderLink(root);
        const trashed: string[] = [];
        const errors: string[] = [];
        const trashDelete = async (absPath: string) => { trashed.push(path.resolve(absPath)); fs.rmSync(absPath, { force: true }); };
        const deps = {
            showInputBox: async () => undefined, showErrorMessage: (msg: string) => { errors.push(msg); }, t: () => undefined,
            trashDelete, openMdInSidePanel: () => {}, openViewerPanel: () => {}, openExternal: () => {}, ensureResourceRoot: () => {},
            renameFs: (a: string, b: string) => fs.renameSync(a, b), revealInOS: () => {}, clipboardWriteText: () => {},
        };
        const moveDeps = { showErrorMessage: deps.showErrorMessage, t: deps.t, trashDelete, toDisplayUri: (p: string) => p };
        const sender = { postMessage: () => {} };

        expect(await mod.folderViewMove(m, id, 'docs/moving.md', 'dst', deps as any, sender as any, moveDeps as any)).toBe(true);
        expect(errors).toEqual([]);
        expect(fs.existsSync(path.join(root, 'dst', 'moving.md')), '移動先に md が無い').toBe(true);
        expect(fs.existsSync(path.join(root, 'docs', 'moving.md')), '元の md が残った').toBe(false);
        expect(fs.existsSync(path.join(root, 'docs', 'images', 'only-md.png')), '動かした md だけが使う画像は元から消える').toBe(false);
        expect(trashed).not.toContain(path.join(root, 'docs', 'images', 'pic.png'));
        expectHtmlIntact(path.join(root, 'docs', 'other.html'), trashed, 3);
    });
});

// ═══ 同じ形どうしで比べる（spec 20261119-1746 data-safety F3 / F5・regressions F6） ═════════════════════

/** 大文字小文字を区別しないファイルシステムか（macOS の既定・Windows。Linux の CI は区別する = その test は飛ばす） */
function caseInsensitiveFs(): boolean {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'hac-case-'));
    made.push(d);
    fs.writeFileSync(path.join(d, 'CaseProbe.txt'), 'x');
    return fs.existsSync(path.join(d, 'caseprobe.txt'));
}

/** linkedfd（root）の中で folderViewMove を本番の経路で 1 回呼ぶ（trashDelete は実際に消す） */
async function fvMove(root: string, srcRel: string, dstRel: string): Promise<{ ok: boolean; trashed: string[]; errors: string[] }> {
    const { NotesFileManager } = requireWithVscodeStub('../../src/shared/notes-file-manager');
    const mod = requireWithVscodeStub('../../src/shared/notes-message-handler');
    const m = new NotesFileManager(mkNote());
    m.loadStructure();
    const id = m.registerFolderLink(root);
    const trashed: string[] = [];
    const errors: string[] = [];
    const trashDelete = async (absPath: string) => { trashed.push(path.resolve(absPath)); fs.rmSync(absPath, { force: true }); };
    const deps = {
        showInputBox: async () => undefined, showErrorMessage: (msg: string) => { errors.push(msg); }, t: () => undefined,
        trashDelete, openMdInSidePanel: () => {}, openViewerPanel: () => {}, openExternal: () => {}, ensureResourceRoot: () => {},
        renameFs: (a: string, b: string) => fs.renameSync(a, b), revealInOS: () => {}, clipboardWriteText: () => {},
    };
    const moveDeps = { showErrorMessage: deps.showErrorMessage, t: deps.t, trashDelete, toDisplayUri: (p: string) => p };
    fs.mkdirSync(path.join(root, dstRel), { recursive: true });
    const ok = await mod.folderViewMove(m, id, srcRel, dstRel, deps as any, { postMessage: () => {} } as any, moveDeps as any);
    return { ok, trashed, errors };
}

test.describe('AC-7 the residual refs compare like with like (fv-residual-refs / cleanup-core)', () => {

    test('AC-7 fv residual refs match an md URL written with %20 to the decoded file (images/my%20pic.png keeps images/my pic.png)', async () => {
        const root = linkedTmp('hac-fv-enc-');
        const pic = path.join(root, 'images', 'my pic.png');
        put(pic, 'PIC');
        put(path.join(root, 'note.md'), '# N\n\n![pic](images/my%20pic.png)\n');
        put(path.join(root, 'page.html'), '<img src="images/my%20pic.png">');
        // 残る md の %20 の URL が、decode した実体名と当たる
        const { refs } = fvr.collectFvSurvivingAssetRefs(root, new Set([path.join(root, 'page.html')]));
        expect(fvr.fvRefsHas(refs, pic), '残る md の %20 の参照が実体と当たらない').toBe(true);
        // 本番の経路: page.html を動かしても、残る md が使う画像は消えない
        const r = await fvMove(root, 'page.html', 'dst');
        expect(r.ok).toBe(true);
        expect(r.errors).toEqual([]);
        expect(fs.existsSync(path.join(root, 'dst', 'images', 'my pic.png')), '移動先に画像が無い').toBe(true);
        expect(r.trashed).toEqual([path.join(root, 'page.html')]);
        expect(fs.existsSync(pic), '残る md の画像が消えた').toBe(true);
    });

    test('AC-7 fv residual refs match a URL in another letter case on a case-insensitive file system (Images/Logo.png and images/logo.png are one file)', async () => {
        test.skip(!caseInsensitiveFs(), '大文字小文字を区別するファイルシステム（同じ実体にならない）');
        // 動かす HTML が Images/Logo.png と書き、残る HTML・md は images/logo.png と書く（report.copied の字面 ≠ 残る参照の字面）
        const root = linkedTmp('hac-fv-case-');
        const logo = path.join(root, 'docs', 'images', 'logo.png');
        put(logo, 'LOGO');
        put(path.join(root, 'docs', 'page.html'), '<img src="Images/Logo.png">');
        put(path.join(root, 'docs', 'other.html'), '<img src="images/logo.png">');
        const r = await fvMove(root, 'docs/page.html', 'dst');
        expect(r.ok).toBe(true);
        expect(r.trashed, '残る HTML が使う画像を消した').toEqual([path.join(root, 'docs', 'page.html')]);
        expect(fs.existsSync(logo)).toBe(true);
        expectHtmlIntact(path.join(root, 'docs', 'other.html'), r.trashed, 1);

        // md でも同じ（動かす md が Images/Logo.png、残る md が images/logo.png）
        const root2 = linkedTmp('hac-fv-case-md-');
        const logo2 = path.join(root2, 'images', 'logo.png');
        put(logo2, 'LOGO');
        put(path.join(root2, 'moving.md'), '# M\n\n![l](Images/Logo.png)\n');
        put(path.join(root2, 'keep.md'), '# K\n\n![l](images/logo.png)\n');
        const r2 = await fvMove(root2, 'moving.md', 'dst');
        expect(r2.ok).toBe(true);
        expect(r2.trashed, '残る md が使う画像を消した').toEqual([path.join(root2, 'moving.md')]);
        expect(fs.existsSync(logo2)).toBe(true);

        // 一緒に動く文書（report.copied の 📎 の HTML）も実体で外す: 動かす md が files/Page.HTML と書いても、
        // readdir の files/page.html を残る HTML と数えない（ほかから使われない HTML と画像は md と一緒に元から消える）
        const root3 = linkedTmp('hac-fv-case-doc-');
        put(path.join(root3, 'files', 'page.html'), '<img src="../images/only.png">');
        put(path.join(root3, 'images', 'only.png'), 'ONLY');
        put(path.join(root3, 'moving.md'), '# M\n\n[📎 page](files/Page.HTML)\n');
        const r3 = await fvMove(root3, 'moving.md', 'dst');
        expect(r3.ok).toBe(true);
        expect(r3.errors).toEqual([]);
        expect(fs.existsSync(path.join(root3, 'files', 'page.html')), '一緒に動いた HTML が残る HTML と数えられた').toBe(false);
        expect(fs.existsSync(path.join(root3, 'images', 'only.png'))).toBe(false);
        expect(fs.existsSync(path.join(root3, 'dst', 'files', 'Page.HTML')) || fs.existsSync(path.join(root3, 'dst', 'files', 'page.html'))).toBe(true);
    });

    test('AC-7 fv residual refs match an md reference through a symlink alias inside the linkedfd to the same file', async () => {
        // 残る md は images/alias.png（images/photo.png への symlink）と書き、動かす HTML は images/photo.png と書く
        const root = linkedTmp('hac-fv-alias-');
        const photo = path.join(root, 'images', 'photo.png');
        put(photo, 'PHOTO');
        fs.symlinkSync('photo.png', path.join(root, 'images', 'alias.png'));
        put(path.join(root, 'keep.md'), '# K\n\n![p](images/alias.png)\n');
        put(path.join(root, 'page.html'), '<img src="images/photo.png">');
        const r = await fvMove(root, 'page.html', 'dst');
        expect(r.ok).toBe(true);
        expect(r.trashed, '残る md が別名で使う画像を消した').toEqual([path.join(root, 'page.html')]);
        expect(fs.existsSync(photo)).toBe(true);
    });

    test('AC-7 Clean Notes keeps images/logo.png that a live HTML writes as ../Images/Logo.png (case-insensitive file system, also when the note path is written in another case)', async () => {
        test.skip(!caseInsensitiveFs(), '大文字小文字を区別するファイルシステム（同じ実体にならない）');
        const note = mkNote();
        put(path.join(note, 'images', 'logo.png'), 'LOGO');
        put(path.join(note, 'files', 'a.html'), '<img src="../Images/Logo.png">');
        writeStructure(note, treeFile('a', 'a.html'));
        putOrphans(note);
        expect(rels(await cleanup.scanSingleNoteCore(note))).toEqual(['files/stale.pdf', 'images/stale.png']);
        // note のパスを別の大文字小文字で渡しても（実体は同じフォルダ）候補に出ない
        const real = fs.realpathSync(note);
        const otherCase = path.join(path.dirname(real), path.basename(real).toUpperCase());
        expect(otherCase).not.toBe(real);
        expect(rels(await cleanup.scanSingleNoteCore(otherCase))).toEqual(['files/stale.pdf', 'images/stale.png']);
    });

    test('AC-7 collectHtmlRefsUnion reads through the shared walk cache and returns the real (native case) form too', () => {
        const root = linkedTmp('hac-cache-');
        put(path.join(root, 'a.html'), '<link rel="stylesheet" href="s.css"><img src="x.png">');
        put(path.join(root, 'b.html'), '<link rel="stylesheet" href="s.css">');
        put(path.join(root, 's.css'), 'b{background:url(bg.png)}');
        put(path.join(root, 'x.png'), 'X');
        put(path.join(root, 'bg.png'), 'BG');
        const cache = hat.createHtmlWalkCache();
        const r = cleanup.collectHtmlRefsUnion([path.join(root, 'a.html'), path.join(root, 'b.html')], root,
            { maxFiles: Infinity, maxDepth: Infinity, cache });
        expect(r.truncated).toBe(false);
        expect(cache.docs.size, 'cache を使っていない').toBeGreaterThanOrEqual(3);
        expect(cache.stats.size).toBeGreaterThan(0);
        // 字面（root の symlink 越し）と実体の両方
        const real = fs.realpathSync.native(root);
        for (const n of ['x.png', 's.css', 'bg.png', 'a.html', 'b.html']) {
            expect(r.paths.has(path.join(root, n)), `字面の ${n}`).toBe(true);
            expect(r.paths.has(path.join(real, n)), `実体の ${n}`).toBe(true);
        }
        // 同じ cache でもう 1 回たどっても同じ結果
        const again = cleanup.collectHtmlRefsUnion([path.join(root, 'a.html'), path.join(root, 'b.html')], root,
            { maxFiles: Infinity, maxDepth: Infinity, cache });
        expect(Array.from(again.paths).sort()).toEqual(Array.from(r.paths).sort());
    });
});
