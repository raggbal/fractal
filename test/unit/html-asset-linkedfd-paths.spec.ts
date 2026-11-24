/**
 * spec 20261119-1746-html-asset-import — linkedfd との経路（paths.md の C 節: L1〜L12・D8・D9）
 * AC-6: note → linkedfd は HTML の隣の images/ files/ へ、linkedfd → note は note の images/ files/ へ運ばれる。
 *       境界をまたぐ転送では元が全部残る。linkedfd の中の移動は全部成功したときだけ元を消し、ほかの md・HTML が使う資産は残す。
 *
 * host の本番の関数（notes-message-handler の folderView*）を tmp dir + vscode stub で直接呼ぶ（trashDelete は本番と同じく実際に消す）。
 * 解決の判定は html-asset-refs（正典のトークナイザ）で URL を拾い、HTML の場所から実際に resolve して確かめる
 * （test/unit/html-asset-internal-paths.spec.ts の assertHtmlResolves と同じ判定）。
 */
import { test, expect } from '@playwright/test';
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as url from 'url';

// eslint-disable-next-line @typescript-eslint/no-var-requires
const refsLib = require('../../src/shared/html-asset-refs');

// ─────────────────────────────────────────────────────────────────────────────
// host の土台（vscode stub。HTML の通知 = window.showWarningMessage を数える）
// ─────────────────────────────────────────────────────────────────────────────

const SRC_PREFIX = path.join(__dirname, '..', '..', 'src') + path.sep;
const warnings: string[] = [];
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
                window: {
                    showErrorMessage: () => {}, showInformationMessage: () => {},
                    showWarningMessage: (m: string) => { warnings.push(String(m)); return undefined; },
                },
                env: {}, ViewColumn: {}, EventEmitter: class {},
            };
        }
        // eslint-disable-next-line prefer-rest-params
        return origLoad.apply(this, arguments as any);
    };
    try { return require(modulePath); } finally { Module._load = origLoad; purgeSrcCache(); }
}

const made: string[] = [];
test.afterEach(() => {
    for (const d of made.splice(0).reverse()) {   // 後から作った（chmod した）ものから戻して消す
        try { fs.chmodSync(d, 0o755); } catch { /* ignore */ }
        try { fs.rmSync(d, { recursive: true, force: true }); } catch { /* ignore */ }
    }
});
test.beforeEach(() => { warnings.length = 0; });

function tmpDir(prefix: string): string {
    const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
    made.push(d);
    return d;
}
/** symlink 越しの dir（字面のパス ≠ 実体のパス。後始末の照合が字面どうしで閉じていることを踏む） */
function linkedTmp(prefix: string): string {
    const real = tmpDir(prefix);
    const link = real + '-link';
    fs.symlinkSync(real, link, 'dir');
    made.push(link);
    expect(fs.realpathSync(link)).not.toBe(link);
    return link;
}
function put(p: string, content: string | Buffer): string {
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, content);
    return p;
}
function read(p: string): string { return fs.readFileSync(p, 'utf8'); }
function sha(p: string): string { return crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex'); }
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
/** dir の下の全ファイルの中身（相対パス → sha）。境界をまたぐ転送で元が 1 バイトも変わらないことを見る */
function snapshot(dir: string): Record<string, string> {
    const out: Record<string, string> = {};
    for (const rel of listFiles(dir)) { out[rel] = sha(path.join(dir, rel)); }
    return out;
}

interface ResolvedRef { doc: string; raw: string; abs: string }

/**
 * HTML（とその中からたどれる HTML・CSS）のローカル URL を html-asset-refs で拾い、すべて実在のファイルに解決することを確かめる。
 * - within: 解決先がこのフォルダの中にある（運んだ先で閉じている）
 * - notIn: 解決先がこのどれでもない（元の実体を共有していない）
 * - keep: 外を指すので元のまま残るべき URL（raw）。たどらない（D2）
 * - navOriginal: `<a href>`・`<area href>` は運ばれず、このフォルダの中の元のファイルを指す（同じ linkedfd の中の転送 =
 *   followLinks: 'embedded' — spec 20261119-1746 data-safety F2）。within・notIn は見ず、たどらない
 */
function assertHtmlResolves(htmlAbs: string, opts: { within?: string; notIn?: string[]; keep?: string[]; navOriginal?: string } = {}): ResolvedRef[] {
    expect(fs.existsSync(htmlAbs), `HTML が無い: ${htmlAbs}`).toBe(true);
    const notIn = new Set((opts.notIn || []).filter((p) => fs.existsSync(p)).map((p) => fs.realpathSync(p)));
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
            if (opts.navOriginal && r.kind === 'nav') {
                expect(isUnder(abs, opts.navOriginal), `リンクが元のファイルを指していない ${where}`).toBe(true);
                continue;
            }
            if (opts.within) { expect(isUnder(abs, opts.within), `運び先の外を指す ${where}`).toBe(true); }
            expect(notIn.has(fs.realpathSync(abs)), `元の実体を共有している ${where}`).toBe(false);
            if (/\.(html?|css)$/i.test(abs)) { queue.push(abs); }
        }
    }
    return out;
}

/**
 * 実フォルダ（linkedfd）に HTML を置く（D1: HTML の隣に images/ files/）。dir/<name> が
 *   files/s.css（link stylesheet — 中で ../images/bg.png）・images/a.png（img）・files/doc.pdf#p=2（a href）を参照する。
 * extra: 足す <img src> の URL（外を指すもの・linkedfd の別の場所を指すもの）
 */
function makeSite(dir: string, name = 'page.html', extra: string[] = []): { html: string; assets: string[]; body: string } {
    const assets = [
        put(path.join(dir, 'images', 'a.png'), 'PNG-A'),
        put(path.join(dir, 'images', 'bg.png'), 'PNG-BG'),
        put(path.join(dir, 'files', 's.css'), 'body{background:url(../images/bg.png)}\n'),
        put(path.join(dir, 'files', 'doc.pdf'), 'PDF-DOC'),
    ];
    const body = '<!DOCTYPE html><html><head><meta charset="utf-8"><link rel="stylesheet" href="files/s.css"></head><body>\n'
        + '<img src="images/a.png" alt="a"> <a href="files/doc.pdf#p=2">pdf</a> <a href="https://example.com/">ext</a>\n'
        + extra.map((u) => `<img src="${u}">\n`).join('')
        + '</body></html>\n';
    return { html: put(path.join(dir, name), body), assets, body };
}

/**
 * note（flat: <note>/images・<note>/files）に HTML を置く。<note>/files/<name> が
 *   s.css（中で ../images/bg.png）・../images/a.png・doc.pdf#p=2 を参照する。extra は makeSite と同じ
 */
function makeHtmlInNote(note: string, name = 'page.html', extra: string[] = []): { html: string; assets: string[]; body: string } {
    const assets = [
        put(path.join(note, 'images', 'a.png'), 'PNG-A'),
        put(path.join(note, 'images', 'bg.png'), 'PNG-BG'),
        put(path.join(note, 'files', 's.css'), 'body{background:url(../images/bg.png)}\n'),
        put(path.join(note, 'files', 'doc.pdf'), 'PDF-DOC'),
    ];
    const body = '<!DOCTYPE html><html><head><meta charset="utf-8"><link rel="stylesheet" href="s.css"></head><body>\n'
        + '<img src="../images/a.png" alt="a"> <a href="doc.pdf#p=2">pdf</a> <a href="https://example.com/">ext</a>\n'
        + extra.map((u) => `<img src="${u}">\n`).join('')
        + '</body></html>\n';
    return { html: put(path.join(note, 'files', name), body), assets, body };
}

/** どの root の外でもないファイル（D2 の「外を指す参照」）。URL は絶対パスで書く */
function outsideFile(): string {
    return put(path.join(tmpDir('hal-out-'), 'secret.png'), 'SECRET');
}

interface Env {
    mod: any;
    m: any;
    id: string;
    noteDir: string;
    root: string;
    trashed: string[];
    errors: string[];
    moveDeps: any;
    viewDeps: any;
    sender: any;
    messages: any[];
}

/** note + linkedfd（root）。trashDelete は本番と同じく実際に消す。link = true なら root を symlink 越しにする */
function setup(opts: { link?: boolean } = {}): Env {
    const { NotesFileManager } = requireWithVscodeStub('../../src/shared/notes-file-manager');
    const mod = requireWithVscodeStub('../../src/shared/notes-message-handler');
    const noteDir = tmpDir('hal-note-');
    const root = opts.link ? linkedTmp('hal-fv-') : tmpDir('hal-fv-');
    const m = new NotesFileManager(noteDir);
    m.loadStructure();
    const id = m.registerFolderLink(root);
    const trashed: string[] = [];
    const errors: string[] = [];
    const trashDelete = async (absPath: string, recursive: boolean) => {
        trashed.push(path.resolve(absPath));
        fs.rmSync(absPath, { recursive: !!recursive, force: true });
    };
    const moveDeps = {
        showErrorMessage: (msg: string) => { errors.push(msg); },
        t: () => undefined,
        trashDelete,
        toDisplayUri: (p: string) => 'vscode-resource://' + p,
        confirmLarge: () => true,
        notifyLimitExceeded: () => {},
        notifyOutcome: () => {},
        showInformationMessage: () => {},
    };
    const viewDeps = {
        showInputBox: async () => undefined, showErrorMessage: moveDeps.showErrorMessage, t: () => undefined,
        trashDelete, openMdInSidePanel: () => {}, openViewerPanel: () => {}, openExternal: () => {}, ensureResourceRoot: () => {},
        renameFs: (a: string, b: string) => fs.renameSync(a, b), revealInOS: () => {}, clipboardWriteText: () => {},
    };
    const messages: any[] = [];
    const sender = { postMessage: (msg: any) => messages.push(msg) };
    return { mod, m, id, noteDir, root, trashed, errors, moveDeps, viewDeps, sender, messages };
}

/** note の tree file item（files/<name>）を登録して id を返す */
function registerNoteFile(env: Env, name: string): string {
    const filesDir = path.join(env.noteDir, 'files');
    const s = env.m.getStructure();
    const id = 'f-' + name.replace(/[^a-z0-9]/gi, '');
    expect(fs.existsSync(path.join(filesDir, name))).toBe(true);
    s.items[id] = { type: 'file', id, title: name, ext: 'file', filename: name };
    s.rootIds.push(id);
    env.m.saveStructure();
    return id;
}

// ═══ L1: note のツリー → linkedfd（folderViewMoveIn / Batch） ═══════════════════════════════

test.describe('AC-6 L1 note tree → linkedfd (folderViewMoveIn)', () => {
    test('AC-6 L1 a tree HTML is copied next to images/ and files/ in the linkedfd; the note side does not change', async () => {
        const env = setup();
        const secret = outsideFile();
        const { html, assets } = makeHtmlInNote(env.noteDir, 'page.html', [secret]);
        const itemId = registerNoteFile(env, 'page.html');
        fs.mkdirSync(path.join(env.root, 'dst'));
        const before = snapshot(env.noteDir);

        expect(await env.mod.folderViewMoveIn(env.m, env.id, 'dst', 'file', itemId, env.moveDeps, env.sender)).toBe(true);

        const dst = path.join(env.root, 'dst');
        expect(listFiles(dst)).toEqual(['files/doc.pdf', 'files/s.css', 'images/a.png', 'images/bg.png', 'page.html']);
        assertHtmlResolves(path.join(dst, 'page.html'), { within: dst, notIn: [html, ...assets], keep: [secret] });
        expect(read(path.join(dst, 'page.html')), '外を指す URL が書き換わった').toContain(`<img src="${secret}">`);
        // 境界をまたぐ = コピー: note の項目・実体・参照先は 1 バイトも変わらない
        expect(snapshot(env.noteDir)).toEqual(before);
        expect(env.m.getStructure().items[itemId], 'ツリーの項目が外れた').toBeTruthy();
        expect(env.trashed).toEqual([]);
        expect(warnings.length, '外を指す参照の通知が 1 回でない').toBe(1);
    });

    test('AC-6 L1 an md with a 📎 HTML carries the HTML and its references next to the md, and reports it', async () => {
        const env = setup();
        const secret = outsideFile();
        makeHtmlInNote(env.noteDir, 'page.html', [secret]);
        const mdPath = env.m.createMarkdownFile('Doc', null);
        fs.writeFileSync(mdPath, '# Doc\n\n[📎 page.html](files/page.html)\n');
        const mdId = path.basename(mdPath, '.md');
        const before = snapshot(env.noteDir);

        expect(await env.mod.folderViewMoveIn(env.m, env.id, '', 'md', mdId, env.moveDeps, env.sender)).toBe(true);

        expect(read(path.join(env.root, 'Doc.md'))).toContain('(files/page.html)');
        assertHtmlResolves(path.join(env.root, 'files', 'page.html'), { within: env.root, keep: [secret] });
        expect(snapshot(env.noteDir), '元の note が変わった').toEqual(before);
        expect(env.trashed).toEqual([]);
        expect(warnings.length, 'md の 📎 の HTML の外を指す参照が知らされない').toBe(1);
    });

    test('AC-6 L1 batch (several tree items) carries each HTML and notifies once', async () => {
        const env = setup();
        const secret = outsideFile();
        makeHtmlInNote(env.noteDir, 'one.html', [secret]);
        makeHtmlInNote(env.noteDir, 'two.html', [secret]);
        const ids = [registerNoteFile(env, 'one.html'), registerNoteFile(env, 'two.html')];
        const before = snapshot(env.noteDir);

        const r = await env.mod.folderViewMoveInBatch(env.m, env.id, '',
            ids.map((srcItemId) => ({ srcKind: 'file', srcItemId })), env.moveDeps, env.sender);
        expect(r.outcome.succeeded).toBe(2);
        assertHtmlResolves(path.join(env.root, 'one.html'), { within: env.root, keep: [secret] });
        assertHtmlResolves(path.join(env.root, 'two.html'), { within: env.root, keep: [secret] });
        expect(snapshot(env.noteDir), '元の note が変わった').toEqual(before);
        expect(warnings.length, 'batch（1 回の操作）で通知が 1 回でない').toBe(1);
    });
});

// ═══ L3: md の 📎 / subpage → linkedfd（folderViewMoveFromMd / Batch） ════════════════════════

test.describe('AC-6 L3 md 📎 / subpage → linkedfd (folderViewMoveFromMd)', () => {
    test('AC-6 L3 a note md 📎 HTML → linkedfd: copied with its references; the md, its link and the HTML stay', async () => {
        const env = setup();
        const { html, assets } = makeHtmlInNote(env.noteDir);
        const mdPath = env.m.createMarkdownFile('Doc', null);
        fs.writeFileSync(mdPath, '# Doc\n\n[📎 page.html](files/page.html)\n');
        fs.mkdirSync(path.join(env.root, 'dst'));
        const before = snapshot(env.noteDir);

        expect(await env.mod.folderViewMoveFromMd(env.m, env.id, 'dst',
            { href: 'files/page.html', sourceMdPath: mdPath }, env.moveDeps, env.sender)).toBe(true);

        const dst = path.join(env.root, 'dst');
        assertHtmlResolves(path.join(dst, 'page.html'), { within: dst, notIn: [html, ...assets] });
        expect(listFiles(path.join(dst, 'images'))).toEqual(['a.png', 'bg.png']);
        expect(snapshot(env.noteDir), '境界をまたいだのに note 側が変わった（リンク・HTML・参照先）').toEqual(before);
        expect(env.trashed).toEqual([]);
    });

    test('AC-6 L3 an md subpage whose 📎 is an HTML → linkedfd: the HTML and its references come along', async () => {
        const env = setup();
        const secret = outsideFile();
        makeHtmlInNote(env.noteDir, 'page.html', [secret]);
        const mainPath = env.m.createMarkdownFile('Main', null);
        put(path.join(env.noteDir, 'Sub.md'), '# Sub\n\n[📎 page.html](files/page.html)\n');
        fs.writeFileSync(mainPath, '# Main\n\n[[Sub]](Sub.md)\n');
        const before = snapshot(env.noteDir);

        const r = await env.mod.folderViewMoveFromMdBatch(env.m, env.id, '',
            { sourceMdPath: mainPath, items: [{ kind: 'subpage', href: 'Sub.md', title: 'Sub' }] }, env.moveDeps, env.sender);
        expect(r.outcome.succeeded).toBe(1);

        expect(read(path.join(env.root, 'Sub.md'))).toContain('(files/page.html)');
        assertHtmlResolves(path.join(env.root, 'files', 'page.html'), { within: env.root, keep: [secret] });
        expect(snapshot(env.noteDir)).toEqual(before);
        expect(warnings.length, 'subpage の 📎 の HTML の外を指す参照が知らされない').toBe(1);
    });

    test('AC-6 L3 an md in the same linkedfd: containment = the linkedfd root, the link is removed and only the HTML body leaves', async () => {
        const env = setup();
        const docs = path.join(env.root, 'docs');
        const logo = put(path.join(env.root, 'shared', 'logo.png'), 'LOGO');   // linkedfd の中・md のフォルダの外
        put(path.join(docs, 'images', 'a.png'), 'PNG-A');
        const html = put(path.join(docs, 'files', 'page.html'), '<img src="../images/a.png"><img src="../../shared/logo.png">');
        const readme = put(path.join(docs, 'readme.md'), '# R\n\n[📎 page.html](files/page.html)\n');
        fs.mkdirSync(path.join(env.root, 'dst'));

        expect(await env.mod.folderViewMoveFromMd(env.m, env.id, 'dst',
            { href: 'files/page.html', sourceMdPath: readme }, env.moveDeps, env.sender)).toBe(true);

        const dst = path.join(env.root, 'dst');
        assertHtmlResolves(path.join(dst, 'page.html'), { within: dst, notIn: [path.join(docs, 'images', 'a.png'), logo] });
        expect(listFiles(path.join(dst, 'images')), 'linkedfd の中を指す参照（logo.png）が運ばれていない').toEqual(['a.png', 'logo.png']);
        // 同じ linkedfd の中 = 今までどおり移動: リンクを外し、HTML 本体だけ trash（参照先の後始末はしない — paths.md L3）
        expect(fs.existsSync(html), '元の HTML が残った').toBe(false);
        expect(read(readme)).not.toContain('files/page.html');
        expect(fs.existsSync(path.join(docs, 'images', 'a.png'))).toBe(true);
        expect(fs.existsSync(logo)).toBe(true);
    });
});

// ═══ L4: linkedfd → note のツリー（folderViewMoveToTree / Batch・フォルダは registerFolderTreeFromFs） ═══════

test.describe('AC-6 L4 linkedfd → note tree (folderViewMoveToTree)', () => {
    test('AC-6 L4 a linkedfd HTML → tree: the HTML goes to files/, images to images/; the linkedfd does not change', async () => {
        const env = setup();
        const site = path.join(env.root, 'site');
        const secret = outsideFile();
        const { html, assets } = makeSite(site, 'page.html', ['../shared/logo.png', secret]);
        const logo = put(path.join(env.root, 'shared', 'logo.png'), 'LOGO');   // linkedfd の中・HTML のフォルダの外 = 運ぶ（D2）
        const before = snapshot(env.root);

        expect(await env.mod.folderViewMoveToTree(env.m, env.id, 'site/page.html', null, 0, env.moveDeps, env.sender)).toBe(true);

        const items = (Object.values(env.m.getStructure().items) as any[]).filter((it) => it.ext === 'file');
        expect(items.map((it) => it.filename), 'ツリーの項目は HTML 1 件だけ').toEqual(['page.html']);
        expect(items[0].title).toBe('page.html');
        const noteHtml = path.join(env.noteDir, 'files', 'page.html');
        assertHtmlResolves(noteHtml, { within: env.noteDir, notIn: [html, logo, ...assets], keep: [secret] });
        expect(listFiles(path.join(env.noteDir, 'images'))).toEqual(['a.png', 'bg.png', 'logo.png']);
        expect(listFiles(path.join(env.noteDir, 'files'))).toEqual(['doc.pdf', 'page.html', 's.css']);
        expect(snapshot(env.root), '境界をまたいだのに linkedfd 側が変わった').toEqual(before);
        expect(env.trashed).toEqual([]);
        expect(warnings.length).toBe(1);
    });

    test('AC-6 L4 a linkedfd folder → tree: the HTML is one item, its references are neither items nor copied twice', async () => {
        const env = setup();
        const site = path.join(env.root, 'site');
        put(path.join(site, 'index.html'), '<link rel="stylesheet" href="css/s.css"><img src="images/a.png">');
        put(path.join(site, 'css', 's.css'), 'x{background:url(../images/bg.png)}');
        put(path.join(site, 'images', 'a.png'), 'PNG-A');
        put(path.join(site, 'images', 'bg.png'), 'PNG-BG');
        put(path.join(site, 'images', 'keep.png'), 'KEEP');     // HTML は使わない = 今までどおりツリーの項目
        put(path.join(site, 'notes.txt'), 'NOTES');
        const before = snapshot(env.root);

        expect(await env.mod.folderViewMoveToTree(env.m, env.id, 'site', null, 0, env.moveDeps, env.sender)).toBe(true);

        const st = env.m.getStructure();
        const byTitle = (title: string): any[] => (Object.values(st.items) as any[]).filter((it) => it.title === title);
        const siteFolder = byTitle('site').find((it) => it.type === 'folder');
        expect(siteFolder, 'site フォルダが無い').toBeTruthy();
        const titlesIn = (folder: any): string[] => folder.childIds.map((cid: string) => st.items[cid].title).sort();
        // css/ は HTML の参照先だけ = フォルダを作らない。images/ は keep.png があるので作り、a.png・bg.png は項目にしない
        expect(titlesIn(siteFolder)).toEqual(['images', 'index.html', 'notes.txt']);
        const imagesFolder = st.items[siteFolder.childIds.find((cid: string) => st.items[cid].title === 'images')];
        expect(titlesIn(imagesFolder)).toEqual(['keep.png']);
        // 二重にコピーしない（HTML の転送が運んだ 1 回だけ）
        expect(listFiles(path.join(env.noteDir, 'files'))).toEqual(['index.html', 'keep.png', 'notes.txt', 's.css']);
        expect(listFiles(path.join(env.noteDir, 'images'))).toEqual(['a.png', 'bg.png']);
        assertHtmlResolves(path.join(env.noteDir, 'files', 'index.html'), { within: env.noteDir });
        expect(snapshot(env.root)).toEqual(before);
    });

    test('AC-6 L4 a linkedfd md (single and inside a folder) → tree carries its 📎 HTML into the note and reports it', async () => {
        const env = setup();
        const secret = outsideFile();
        const docs = path.join(env.root, 'docs');
        put(path.join(docs, 'images', 'h.png'), 'H');
        put(path.join(docs, 'files', 'guide.html'), `<img src="../images/h.png"><img src="${secret}">`);
        put(path.join(docs, 'readme.md'), '# Readme\n\n[📎 guide.html](files/guide.html)\n');
        // フォルダの中は md だけ（📎 の HTML は linkedfd の中・フォルダの外）= 知らせるのは md の転送が運んだ分だけ
        put(path.join(env.root, 'docs2', 'readme2.md'), '# Readme2\n\n[📎 guide.html](../docs/files/guide.html)\n');
        const before = snapshot(env.root);

        expect(await env.mod.folderViewMoveToTree(env.m, env.id, 'docs/readme.md', null, 0, env.moveDeps, env.sender)).toBe(true);
        expect(warnings.length, 'md 1 件: 📎 の HTML の外を指す参照が知らされない').toBe(1);
        expect(await env.mod.folderViewMoveToTree(env.m, env.id, 'docs2', null, 0, env.moveDeps, env.sender)).toBe(true);
        expect(warnings.length, 'フォルダ: md の 📎 の HTML の外を指す参照が知らされない').toBe(2);

        for (const f of listFiles(path.join(env.noteDir, 'files')).filter((n) => /^guide.*\.html$/.test(n))) {
            assertHtmlResolves(path.join(env.noteDir, 'files', f), { within: env.noteDir, keep: [secret] });
        }
        expect(listFiles(path.join(env.noteDir, 'files')).filter((n) => /^guide.*\.html$/.test(n)).length).toBeGreaterThanOrEqual(2);
        expect(snapshot(env.root)).toEqual(before);
    });

    test('AC-6 L4 batch (several entries) notifies once; a folder without HTML is registered as before', async () => {
        const env = setup();
        const secret = outsideFile();
        makeSite(path.join(env.root, 'a'), 'one.html', [secret]);
        makeSite(path.join(env.root, 'b'), 'two.html', [secret]);
        put(path.join(env.root, 'plain', 'x.txt'), 'X');
        put(path.join(env.root, 'plain', 'sub', 'y.txt'), 'Y');

        const r = await env.mod.folderViewMoveToTreeBatch(env.m, env.id,
            [{ relPath: 'a/one.html' }, { relPath: 'b/two.html' }, { relPath: 'plain' }], null, 0, env.moveDeps, env.sender);
        expect(r.outcome.succeeded).toBe(3);
        expect(warnings.length, 'batch（1 回の操作）で通知が 1 回でない').toBe(1);
        assertHtmlResolves(path.join(env.noteDir, 'files', 'one.html'), { within: env.noteDir, keep: [secret] });
        assertHtmlResolves(path.join(env.noteDir, 'files', 'two.html'), { within: env.noteDir, keep: [secret] });
        const st = env.m.getStructure();
        const titles = (Object.values(st.items) as any[]).map((it) => `${it.type}:${it.title}`).sort();
        expect(titles).toEqual(expect.arrayContaining(['folder:plain', 'folder:sub', 'file:x.txt', 'file:y.txt']));
    });
});

// ═══ L6: linkedfd → md（folderViewMoveIntoMd / Batch） ══════════════════════════════════════

test.describe('AC-6 L6 linkedfd → md (folderViewMoveIntoMd)', () => {
    test('AC-6 L6 a linkedfd HTML → note md: HTML in files/, images in images/; a move request across the boundary is a copy', async () => {
        const env = setup();
        const { html, assets } = makeSite(path.join(env.root, 'site'));
        const mdPath = env.m.createMarkdownFile('Doc', null);
        const before = snapshot(env.root);

        // mode を渡さない = D&D の 'move'。境界をまたぐので host がコピーに倒す（spec 20261027-1556 D2）
        expect(await env.mod.folderViewMoveIntoMd(env.m, env.id, 'site/page.html', mdPath, env.moveDeps, env.sender)).toBe(true);

        const link = env.messages.find((x) => x.type === 'insertFileLink');
        expect(link && link.markdownPath).toBe('files/page.html');
        assertHtmlResolves(path.join(env.noteDir, 'files', 'page.html'), { within: env.noteDir, notIn: [html, ...assets] });
        expect(listFiles(path.join(env.noteDir, 'images'))).toEqual(['a.png', 'bg.png']);
        expect(snapshot(env.root), '境界をまたいだのに linkedfd 側が変わった').toEqual(before);
        expect(env.trashed).toEqual([]);
    });

    test('AC-6 L6 a linkedfd HTML → an md in the same linkedfd (move): D8 cleanup removes the source HTML and its unshared references only', async () => {
        const env = setup({ link: true });
        const a = path.join(env.root, 'a');
        put(path.join(a, 'images', 'only.png'), 'ONLY');
        const shared = put(path.join(a, 'images', 'shared.png'), 'SHARED');
        const bg = put(path.join(a, 'images', 'bg.png'), 'BG');
        put(path.join(a, 'files', 's.css'), 'x{background:url(../images/bg.png)}');
        const html = put(path.join(a, 'page.html'), '<link rel="stylesheet" href="files/s.css"><img src="images/only.png"><img src="images/shared.png">');
        const other = put(path.join(a, 'other.html'), '<img src="images/shared.png">');      // ほかの HTML が使う
        const note = put(path.join(a, 'note.md'), '# N\n\n![b](images/bg.png)\n');             // ほかの md が使う
        const target = put(path.join(env.root, 'b', 'target.md'), '# T\n');

        expect(await env.mod.folderViewMoveIntoMd(env.m, env.id, 'a/page.html', target, env.moveDeps, env.sender)).toBe(true);

        const b = path.join(env.root, 'b');
        assertHtmlResolves(path.join(b, 'files', 'page.html'), { within: b });
        expect(env.errors).toEqual([]);
        expect(fs.existsSync(html), '元の HTML が残った').toBe(false);
        expect(fs.existsSync(path.join(a, 'images', 'only.png')), '動かした HTML だけが使う画像が残った').toBe(false);
        expect(fs.existsSync(path.join(a, 'files', 's.css')), '動かした HTML だけが使う CSS が残った').toBe(false);
        expect(fs.existsSync(shared), 'ほかの HTML が使う画像が消えた').toBe(true);
        expect(fs.existsSync(bg), 'ほかの md が使う画像が消えた').toBe(true);
        assertHtmlResolves(other);
        expect(read(note)).toContain('images/bg.png');
    });

    test('AC-6 L6 a linkedfd md with a 📎 HTML → a note md and → an md of the same linkedfd: the HTML comes along and is reported', async () => {
        const env = setup();
        const secret = outsideFile();
        const docs = path.join(env.root, 'docs');
        put(path.join(docs, 'images', 'h.png'), 'H');
        put(path.join(docs, 'files', 'guide.html'), `<img src="../images/h.png"><img src="${secret}">`);
        put(path.join(docs, 'sub.md'), '# Sub\n\n[📎 guide.html](files/guide.html)\n');
        const noteMd = env.m.createMarkdownFile('Doc', null);
        const linkedMd = put(path.join(env.root, 'b', 'target.md'), '# T\n');
        const before = snapshot(docs);

        expect(await env.mod.folderViewMoveIntoMd(env.m, env.id, 'docs/sub.md', noteMd, env.moveDeps, env.sender)).toBe(true);
        expect(warnings.length, 'note の md 宛て: 📎 の HTML の外を指す参照が知らされない').toBe(1);
        assertHtmlResolves(path.join(env.noteDir, 'files', 'guide.html'), { within: env.noteDir, keep: [secret] });
        expect(snapshot(docs), '境界をまたいだのに linkedfd 側が変わった').toEqual(before);

        expect(await env.mod.folderViewMoveIntoMd(env.m, env.id, 'docs/sub.md', linkedMd, env.moveDeps, env.sender, { mode: 'copy' })).toBe(true);
        expect(warnings.length, 'linkedfd の md 宛て: 📎 の HTML の外を指す参照が知らされない').toBe(2);
        const b = path.join(env.root, 'b');
        assertHtmlResolves(path.join(b, 'files', 'guide.html'), { within: b, keep: [secret] });
    });

    test('AC-6 L6 copy mode (cmd+c → cmd+v) into an md of the same linkedfd keeps the source', async () => {
        const env = setup();
        makeSite(path.join(env.root, 'a'));
        const target = put(path.join(env.root, 'b', 'target.md'), '# T\n');
        const before = snapshot(path.join(env.root, 'a'));

        const r = await env.mod.folderViewMoveIntoMdBatch(env.m, env.id, ['a/page.html'], target, env.moveDeps, env.sender, { mode: 'copy' });
        expect(r.outcome.succeeded).toBe(1);
        // 同じ linkedfd の中 = 'embedded': `<a href>` の PDF は複製せず元を指す（spec 20261119-1746 data-safety F2）
        assertHtmlResolves(path.join(env.root, 'b', 'files', 'page.html'), { within: path.join(env.root, 'b'), navOriginal: path.join(env.root, 'a') });
        expect(listFiles(path.join(env.root, 'b'))).toEqual(['files/page.html', 'files/s.css', 'images/a.png', 'images/bg.png', 'target.md']);
        expect(snapshot(path.join(env.root, 'a'))).toEqual(before);
        expect(env.trashed).toEqual([]);
    });
});

// ═══ L7: linkedfd の中の D&D 移動（folderViewMove / Batch — D8） ═══════════════════════════════

test.describe('AC-6 L7 move inside a linkedfd (folderViewMove, D8)', () => {
    /** docs/page.html と、ほかの HTML（other.html）・md（note.md）が一部の参照先を共有する linkedfd */
    function mkDocs(env: Env): Record<string, string> {
        const docs = path.join(env.root, 'docs');
        const p = {
            only: put(path.join(docs, 'images', 'only.png'), 'ONLY'),
            byHtml: put(path.join(docs, 'images', 'by-html.png'), 'BY-HTML'),
            byMd: put(path.join(docs, 'images', 'by-md.png'), 'BY-MD'),
            bg: put(path.join(docs, 'images', 'bg.png'), 'BG'),
            css: put(path.join(docs, 'files', 's.css'), 'x{background:url(../images/bg.png)}'),
            pdf: put(path.join(docs, 'files', 'doc.pdf'), 'PDF'),
            html: put(path.join(docs, 'page.html'), '<link rel="stylesheet" href="files/s.css"><img src="images/only.png">'
                + '<img src="images/by-html.png"><img src="images/by-md.png"><a href="files/doc.pdf#p=2">pdf</a>'),
            other: put(path.join(docs, 'other.html'), '<img src="images/by-html.png">'),
            md: put(path.join(docs, 'note.md'), '# N\n\n![m](images/by-md.png)\n'),
        };
        fs.mkdirSync(path.join(env.root, 'dst'), { recursive: true });
        return p;
    }

    test('AC-6 L7 moving an HTML carries images/ files/; the source HTML and its unshared references go, shared ones stay', async () => {
        const env = setup({ link: true });
        const p = mkDocs(env);

        expect(await env.mod.folderViewMove(env.m, env.id, 'docs/page.html', 'dst', env.viewDeps, env.sender, env.moveDeps)).toBe(true);

        const dst = path.join(env.root, 'dst');
        // 同じ linkedfd の中 = 'embedded': 埋め込まれるものだけ運ぶ。`<a href>` の PDF は運ばず元を指し、元に残る
        // （spec 20261119-1746 data-safety F2）
        expect(listFiles(dst)).toEqual(['files/s.css', 'images/bg.png', 'images/by-html.png', 'images/by-md.png', 'images/only.png', 'page.html']);
        assertHtmlResolves(path.join(dst, 'page.html'), { within: dst, navOriginal: path.join(env.root, 'docs') });
        expect(env.errors).toEqual([]);
        for (const k of ['html', 'only', 'bg', 'css']) {
            expect(fs.existsSync(p[k]), `動かした HTML だけが使う ${path.basename(p[k])} が元に残った`).toBe(false);
        }
        expect(fs.existsSync(p.pdf), '`<a href>` の先（運んでいない）が消えた').toBe(true);
        expect(fs.existsSync(p.byHtml), 'ほかの HTML が使う画像が消えた').toBe(true);
        expect(fs.existsSync(p.byMd), 'ほかの md が使う画像が消えた').toBe(true);
        assertHtmlResolves(p.other);
        expect(warnings).toEqual([]);
    });

    test('AC-6 L7 a failed reference copy keeps the whole source (batch counts it as partial)', async () => {
        const env = setup();
        const p = mkDocs(env);
        const dstImages = path.join(env.root, 'dst', 'images');
        fs.mkdirSync(dstImages, { recursive: true });
        fs.chmodSync(dstImages, 0o500);
        made.push(dstImages);
        let writable = true;
        try { fs.writeFileSync(path.join(dstImages, '.probe'), 'x'); } catch { writable = false; }
        expect(writable, 'fixture 前提: chmod 500 で書込不能（root 実行では成立しない）').toBe(false);
        const before = snapshot(path.join(env.root, 'docs'));

        const r = await env.mod.folderViewMoveBatch(env.m, env.id, ['docs/page.html'], 'dst', 'move', env.viewDeps, env.sender, env.moveDeps);
        expect(r.outcome.succeeded).toBe(0);
        expect(r.outcome.reasons.partial_attachment).toBe(1);
        expect(snapshot(path.join(env.root, 'docs')), '途中で失敗したのに元が変わった').toEqual(before);
        expect(env.trashed).toEqual([]);
        expect(fs.existsSync(p.html)).toBe(true);
        expect(warnings.length, 'コピーできなかった参照先の通知が 1 回でない').toBe(1);

        // 単発（D&D 1 件）でも同じ: 元は全部残り、部分失敗を知らせる
        fs.chmodSync(dstImages, 0o755);
        fs.rmSync(path.join(env.root, 'dst'), { recursive: true, force: true });
        fs.mkdirSync(dstImages, { recursive: true });
        fs.chmodSync(dstImages, 0o500);
        expect(await env.mod.folderViewMove(env.m, env.id, 'docs/page.html', 'dst', env.viewDeps, env.sender, env.moveDeps)).toBe(true);
        expect(snapshot(path.join(env.root, 'docs'))).toEqual(before);
        expect(env.errors.length, '部分失敗の通知が出ない').toBe(1);
    });

    test('AC-6 L7 moving an md carries its 📎 HTML; that HTML and its references leave the source unless still used', async () => {
        const env = setup({ link: true });
        const docs = path.join(env.root, 'docs');
        const secret = outsideFile();
        put(path.join(docs, 'images', 'h.png'), 'H');
        const shared = put(path.join(docs, 'images', 'shared.png'), 'S');
        const attached = put(path.join(docs, 'files', 'page.html'), `<img src="../images/h.png"><img src="../images/shared.png"><img src="${secret}">`);
        const md = put(path.join(docs, 'moving.md'), '# M\n\n[📎 page.html](files/page.html)\n');
        put(path.join(docs, 'other.html'), '<img src="images/shared.png">');
        fs.mkdirSync(path.join(env.root, 'dst'));

        expect(await env.mod.folderViewMove(env.m, env.id, 'docs/moving.md', 'dst', env.viewDeps, env.sender, env.moveDeps)).toBe(true);

        const dst = path.join(env.root, 'dst');
        expect(read(path.join(dst, 'moving.md'))).toContain('(files/page.html)');
        assertHtmlResolves(path.join(dst, 'files', 'page.html'), { within: dst, keep: [secret] });
        expect(fs.existsSync(md)).toBe(false);
        expect(fs.existsSync(attached), 'md と一緒に運んだ 📎 の HTML が元に残った').toBe(false);
        expect(fs.existsSync(path.join(docs, 'images', 'h.png')), 'その HTML だけが使う画像が元に残った').toBe(false);
        expect(fs.existsSync(shared), 'ほかの HTML が使う画像が消えた').toBe(true);
        expect(fs.existsSync(secret), '外のファイルに触った').toBe(true);
        expect(warnings.length, '📎 の HTML の外を指す参照が知らされない').toBe(1);
    });

    test('AC-6 L7 a file that is neither md nor HTML still moves by rename (unchanged)', async () => {
        const env = setup();
        const txt = put(path.join(env.root, 'docs', 'a.txt'), 'A');
        fs.mkdirSync(path.join(env.root, 'dst'));
        const renames: string[] = [];
        const viewDeps = Object.assign({}, env.viewDeps, { renameFs: (x: string, y: string) => { renames.push(y); fs.renameSync(x, y); } });
        expect(await env.mod.folderViewMove(env.m, env.id, 'docs/a.txt', 'dst', viewDeps, env.sender, env.moveDeps)).toBe(true);
        expect(renames).toEqual([path.join(env.root, 'dst', 'a.txt')]);
        expect(fs.existsSync(txt)).toBe(false);
        expect(env.trashed).toEqual([]);
    });
});

// ═══ L8 / L11: linkedfd の中の cmd+c / cmd+v・別の linkedfd へ（copyFvEntryInto） ═════════════

test.describe('AC-6 L8 / L11 copy inside a linkedfd and across linkedfds (copyFvEntryInto)', () => {
    test('AC-6 L8 cmd+c → cmd+v in place makes a 1:1 copy that owns its own references', async () => {
        const env = setup();
        const docs = path.join(env.root, 'docs');
        const { html, assets } = makeSite(docs);
        const before = snapshot(docs);

        expect(await env.mod.folderViewMove(env.m, env.id, 'docs/page.html', 'docs', env.viewDeps, env.sender, env.moveDeps, 'copy')).toBe(true);

        const copy = path.join(docs, 'page-1.html');
        // 埋め込まれるものは 1:1 で複製。`<a href>` の PDF は複製せず元を指す（同じ linkedfd の中 — spec 20261119-1746 data-safety F2）
        assertHtmlResolves(copy, { within: docs, notIn: [html, ...assets.filter((a) => !a.endsWith('doc.pdf'))], navOriginal: docs });
        expect(listFiles(path.join(docs, 'files')), 'リンク先の PDF が複製された').toEqual(['doc.pdf', 's-1.css', 's.css']);
        for (const [rel, h] of Object.entries(before)) { expect(sha(path.join(docs, rel)), `元の ${rel} が変わった`).toBe(h); }
        assertHtmlResolves(html, { within: docs });
        expect(env.trashed).toEqual([]);
    });

    test('AC-6 L8 cmd+c → cmd+v into another folder of the same linkedfd (batch copy) keeps the source', async () => {
        const env = setup();
        const { html, assets } = makeSite(path.join(env.root, 'docs'));
        fs.mkdirSync(path.join(env.root, 'dst'));
        const before = snapshot(path.join(env.root, 'docs'));

        const r = await env.mod.folderViewMoveBatch(env.m, env.id, ['docs/page.html'], 'dst', 'copy', env.viewDeps, env.sender, env.moveDeps);
        expect(r.outcome.succeeded).toBe(1);
        const dst = path.join(env.root, 'dst');
        // 同じ linkedfd の中 = 'embedded'（`<a href>` の PDF は元を指す — spec 20261119-1746 data-safety F2）
        assertHtmlResolves(path.join(dst, 'page.html'), {
            within: dst, notIn: [html, ...assets.filter((a) => !a.endsWith('doc.pdf'))], navOriginal: path.join(env.root, 'docs'),
        });
        expect(listFiles(dst)).toEqual(['files/s.css', 'images/a.png', 'images/bg.png', 'page.html']);
        expect(snapshot(path.join(env.root, 'docs'))).toEqual(before);
        expect(env.trashed).toEqual([]);
    });

    test('AC-6 L8 copying an md with a 📎 HTML carries the HTML and reports it once', async () => {
        const env = setup();
        const secret = outsideFile();
        const docs = path.join(env.root, 'docs');
        put(path.join(docs, 'images', 'h.png'), 'H');
        put(path.join(docs, 'files', 'guide.html'), `<img src="../images/h.png"><img src="${secret}">`);
        put(path.join(docs, 'sub.md'), '# Sub\n\n[📎 guide.html](files/guide.html)\n');
        fs.mkdirSync(path.join(env.root, 'dst'));
        const before = snapshot(docs);

        expect(await env.mod.folderViewMove(env.m, env.id, 'docs/sub.md', 'dst', env.viewDeps, env.sender, env.moveDeps, 'copy')).toBe(true);
        const dst = path.join(env.root, 'dst');
        expect(read(path.join(dst, 'sub.md'))).toContain('(files/guide.html)');
        assertHtmlResolves(path.join(dst, 'files', 'guide.html'), { within: dst, keep: [secret] });
        expect(snapshot(docs)).toEqual(before);
        expect(warnings.length).toBe(1);

        // 別の linkedfd へ（copyFvEntryInto の md 分岐）も同じ
        const root2 = tmpDir('hal-fv2-');
        const id2 = env.m.registerFolderLink(root2);
        const r = await env.mod.folderViewCopyAcrossLinks(env.m, env.id, ['docs/sub.md'], id2, '', env.moveDeps, env.sender);
        expect(r.outcome.succeeded).toBe(1);
        assertHtmlResolves(path.join(root2, 'files', 'guide.html'), { within: root2, keep: [secret] });
        expect(warnings.length).toBe(2);
    });

    test('AC-6 L11 copy to another linkedfd: references inside the source linkedfd come along; the source does not change', async () => {
        const env = setup();
        const root2 = tmpDir('hal-fv2-');
        const id2 = env.m.registerFolderLink(root2);
        const secret = outsideFile();
        const { html, assets } = makeSite(path.join(env.root, 'docs'), 'page.html', ['../shared/logo.png', secret]);
        const logo = put(path.join(env.root, 'shared', 'logo.png'), 'LOGO');
        const before = snapshot(env.root);

        const r = await env.mod.folderViewCopyAcrossLinks(env.m, env.id, ['docs/page.html'], id2, '', env.moveDeps, env.sender);
        expect(r.outcome.succeeded).toBe(1);
        assertHtmlResolves(path.join(root2, 'page.html'), { within: root2, notIn: [html, logo, ...assets], keep: [secret] });
        expect(listFiles(path.join(root2, 'images'))).toEqual(['a.png', 'bg.png', 'logo.png']);
        expect(snapshot(env.root), '別の linkedfd へのコピーで元が変わった').toEqual(before);
        expect(env.trashed).toEqual([]);
        expect(warnings.length).toBe(1);
    });
});

// ═══ L9: linkedfd の Duplicate（folderViewDuplicate） ═══════════════════════════════════════

test.describe('AC-6 L9 Duplicate in a linkedfd (folderViewDuplicate)', () => {
    test('AC-6 L9 duplicating an HTML duplicates its references too (1:1)', async () => {
        const env = setup();
        const docs = path.join(env.root, 'docs');
        const { html, assets } = makeSite(docs, 'page.html', ['../shared/logo.png']);
        const logo = put(path.join(env.root, 'shared', 'logo.png'), 'LOGO');
        const before = snapshot(env.root);

        expect(await env.mod.folderViewDuplicate(env.m, env.id, 'docs/page.html', env.viewDeps, env.sender)).toBe(true);

        // 埋め込まれるものは 1:1 で複製。`<a href>` の PDF は複製せず元を指す（同じ linkedfd の中 — spec 20261119-1746 data-safety F2）
        assertHtmlResolves(path.join(docs, 'page-1.html'), {
            within: docs, notIn: [html, logo, ...assets.filter((a) => !a.endsWith('doc.pdf'))], navOriginal: docs,
        });
        expect(listFiles(path.join(docs, 'files')), 'リンク先の PDF が複製された').toEqual(['doc.pdf', 's-1.css', 's.css']);
        for (const [rel, h] of Object.entries(before)) { expect(sha(path.join(env.root, rel)), `元の ${rel} が変わった`).toBe(h); }
    });

    test('AC-6 L9 duplicating an md duplicates its 📎 HTML with its references and notifies once', async () => {
        const env = setup();
        const docs = path.join(env.root, 'docs');
        const secret = outsideFile();
        put(path.join(docs, 'images', 'h.png'), 'H');
        const attached = put(path.join(docs, 'files', 'page.html'), `<img src="../images/h.png"><img src="${secret}">`);
        put(path.join(docs, 'doc.md'), '# D\n\n[📎 page.html](files/page.html)\n');

        expect(await env.mod.folderViewDuplicate(env.m, env.id, 'docs/doc.md', env.viewDeps, env.sender)).toBe(true);

        const dup = read(path.join(docs, 'doc-1.md'));
        expect(dup).toContain('(files/page-1.html)');
        assertHtmlResolves(path.join(docs, 'files', 'page-1.html'), { within: docs, notIn: [attached, path.join(docs, 'images', 'h.png')], keep: [secret] });
        expect(warnings.length).toBe(1);
    });
});

// ═══ L10 / L12: フォルダのコピー・移動・リネーム（変更なし — 相対の並びが保たれる） ═════════════

test.describe('AC-6 L10 / L12 folder copy, folder move and rename (unchanged)', () => {
    test('AC-6 L10 moving and duplicating a folder keeps its HTML resolvable inside the folder; L12 rename keeps the HTML resolvable', async () => {
        const env = setup();
        makeSite(path.join(env.root, 'site'));
        fs.mkdirSync(path.join(env.root, 'dst'));

        expect(await env.mod.folderViewDuplicate(env.m, env.id, 'site', env.viewDeps, env.sender)).toBe(true);
        assertHtmlResolves(path.join(env.root, 'site-1', 'page.html'), { within: path.join(env.root, 'site-1') });

        expect(await env.mod.folderViewMove(env.m, env.id, 'site', 'dst', env.viewDeps, env.sender, env.moveDeps)).toBe(true);
        const moved = path.join(env.root, 'dst', 'site');
        assertHtmlResolves(path.join(moved, 'page.html'), { within: moved });
        expect(fs.existsSync(path.join(env.root, 'site'))).toBe(false);

        expect(await env.mod.folderViewRename(env.m, env.id, 'dst/site/page.html', 'renamed.html', env.viewDeps, env.sender)).toBe(true);
        assertHtmlResolves(path.join(moved, 'renamed.html'), { within: moved });
        expect(env.trashed).toEqual([]);
    });
});

// ═══ 同じ linkedfd の中の転送は `<a href>` の先を運ばない（spec 20261119-1746 data-safety F2 / regressions F4） ═══════

/**
 * 互いにリンクするページのサイト（レビューの再現と同じ形）: site/index.html・page1.html・sub/page2.html が `<a href>` で
 * 互いにリンクし、css/site.css（中で ../img/bg.png）と img/logo.png を共有する。img/photo.png は page1.html だけが使う
 */
function mkInterlinkedSite(root: string): Record<string, string> {
    const site = path.join(root, 'site');
    const p = {
        site,
        index: put(path.join(site, 'index.html'), '<link rel="stylesheet" href="css/site.css"><img src="img/logo.png">'
            + '<a href="page1.html">1</a> <a href="sub/page2.html">2</a>'),
        page1: put(path.join(site, 'page1.html'), '<link rel="stylesheet" href="css/site.css"><img src="img/logo.png">'
            + '<img src="img/photo.png"><a href="index.html">home</a> <a href="sub/page2.html#top">2</a>'),
        page2: put(path.join(site, 'sub', 'page2.html'), '<link rel="stylesheet" href="../css/site.css"><img src="../img/logo.png">'
            + '<a href="../index.html">home</a> <a href="../page1.html">1</a>'),
        css: put(path.join(site, 'css', 'site.css'), 'body{background:url(../img/bg.png)}'),
        logo: put(path.join(site, 'img', 'logo.png'), 'LOGO'),
        bg: put(path.join(site, 'img', 'bg.png'), 'BG'),
        photo: put(path.join(site, 'img', 'photo.png'), 'PHOTO'),
    };
    fs.mkdirSync(path.join(root, 'archive'), { recursive: true });
    return p;
}
/** snapshot から rel を除く（消えるはずのもの） */
function without(snap: Record<string, string>, rels: string[]): Record<string, string> {
    const out = Object.assign({}, snap);
    for (const r of rels) { delete out[r]; }
    return out;
}
const sorted = (xs: string[]): string[] => xs.map((x) => path.resolve(x)).sort();

test.describe('AC-6 a transfer inside one linkedfd does not carry the pages an HTML links to (data-safety F2)', () => {
    test('AC-6 L7 moving one page of an interlinked site keeps the other pages and the shared assets; only its own embedded assets leave and its links point back', async () => {
        const env = setup({ link: true });
        const p = mkInterlinkedSite(env.root);
        const before = snapshot(p.site);

        expect(await env.mod.folderViewMove(env.m, env.id, 'site/page1.html', 'archive', env.viewDeps, env.sender, env.moveDeps)).toBe(true);

        expect(env.errors).toEqual([]);
        const archive = path.join(env.root, 'archive');
        // 運ぶのは埋め込まれるもの（CSS とその画像・画像）だけ。リンク先のページ（index.html・page2.html）は運ばない
        expect(listFiles(archive)).toEqual(['files/site.css', 'images/bg.png', 'images/logo.png', 'images/photo.png', 'page1.html']);
        const body = read(path.join(archive, 'page1.html'));
        expect(body, '`<a href>` が元のページを指していない').toContain('href="../site/index.html"');
        expect(body).toContain('href="../site/sub/page2.html#top"');
        assertHtmlResolves(path.join(archive, 'page1.html'), { within: archive, navOriginal: p.site });
        // 元: page1.html と、page1 だけが使う photo.png だけが trash。ほかのページ・CSS・共有の画像は 1 バイトも変わらない
        expect(sorted(env.trashed)).toEqual(sorted([p.page1, p.photo]));
        expect(snapshot(p.site)).toEqual(without(before, ['page1.html', 'img/photo.png']));
        // 残るページは自分の資産をそのまま使える（page1.html へのリンクだけは移動で切れる — L12 と同じく書き換えない）
        assertHtmlResolves(p.index, { keep: ['page1.html', '../page1.html'] });
        expect(warnings).toEqual([]);
    });

    test('AC-6 L7 moving an md whose 📎 is a page of an interlinked site does not trash the pages and the md that page links to', async () => {
        const env = setup({ link: true });
        const site = path.join(env.root, 'site');
        const p: Record<string, string> = {
            todo: put(path.join(env.root, 'todo.md'), '# Todo\n\n[📎 index.html](site/index.html)\n'),
            index: put(path.join(site, 'index.html'), '<img src="img/a.png"><a href="guide.html">g</a> <a href="page2.html">2</a> <a href="guide.md">md</a>'),
            guide: put(path.join(site, 'guide.html'), '<img src="img/g.png">'),
            page2: put(path.join(site, 'page2.html'), '<img src="img/p2.png">'),
            guideMd: put(path.join(site, 'guide.md'), '# Guide\n\n![g](img/gm.png)\n'),
            a: put(path.join(site, 'img', 'a.png'), 'A'),
            g: put(path.join(site, 'img', 'g.png'), 'G'),
            p2: put(path.join(site, 'img', 'p2.png'), 'P2'),
            gm: put(path.join(site, 'img', 'gm.png'), 'GM'),
        };
        fs.mkdirSync(path.join(env.root, 'archive'));
        const before = snapshot(site);

        expect(await env.mod.folderViewMove(env.m, env.id, 'todo.md', 'archive', env.viewDeps, env.sender, env.moveDeps)).toBe(true);

        expect(env.errors).toEqual([]);
        const archive = path.join(env.root, 'archive');
        expect(read(path.join(archive, 'todo.md'))).toContain('(files/index.html)');
        // 📎 の HTML は埋め込まれるものだけ運ぶ（guide.html・page2.html・guide.md は運ばず元を指す）
        expect(listFiles(archive)).toEqual(['files/index.html', 'images/a.png', 'todo.md']);
        assertHtmlResolves(path.join(archive, 'files', 'index.html'), { within: archive, navOriginal: site });
        // 元から消えるのは md と、ほかから使われない 📎 の HTML とその画像だけ。リンク先のページ・md とその画像は残る
        expect(sorted(env.trashed)).toEqual(sorted([p.todo, p.index, p.a]));
        expect(snapshot(site)).toEqual(without(before, ['index.html', 'img/a.png']));
    });

    test('AC-6 L7 a move whose HTML closure is cut at the depth limit (truncated) keeps the whole source', async () => {
        const env = setup();
        const docs = path.join(env.root, 'docs');
        // FOLDER_IMPORT_MAX_DEPTH（20）段を超える @import の鎖 = 埋め込みの closure が上限で切れる（運べない参照が残る）
        for (let i = 0; i <= 22; i++) { put(path.join(docs, 'css', `c${i}.css`), `@import "c${i + 1}.css";\nb{background:url(../img/i${i}.png)}\n`); }
        for (let i = 0; i <= 22; i++) { put(path.join(docs, 'img', `i${i}.png`), `I${i}`); }
        put(path.join(docs, 'page.html'), '<link rel="stylesheet" href="css/c0.css"><img src="img/i0.png">');
        fs.mkdirSync(path.join(env.root, 'dst'));
        const before = snapshot(docs);

        expect(await env.mod.folderViewMove(env.m, env.id, 'docs/page.html', 'dst', env.viewDeps, env.sender, env.moveDeps)).toBe(true);
        expect(snapshot(docs), '上限で切れたのに元が変わった').toEqual(before);
        expect(env.trashed).toEqual([]);
        expect(env.errors.length, '部分失敗の通知が出ない').toBe(1);
        expect(warnings.length, '上限の通知が 1 回でない').toBe(1);

        // batch では部分失敗として数える（成功に入れない）
        fs.rmSync(path.join(env.root, 'dst'), { recursive: true, force: true });
        fs.mkdirSync(path.join(env.root, 'dst'));
        const r = await env.mod.folderViewMoveBatch(env.m, env.id, ['docs/page.html'], 'dst', 'move', env.viewDeps, env.sender, env.moveDeps);
        expect(r.outcome.succeeded).toBe(0);
        expect(r.outcome.reasons.partial_attachment).toBe(1);
        expect(snapshot(docs)).toEqual(before);
        expect(env.trashed).toEqual([]);
    });

    test('AC-6 L8 a copy of a page inside one linkedfd carries only its embedded assets and links to the original pages; to another linkedfd the linked pages come along (D7)', async () => {
        const env = setup();
        const p = mkInterlinkedSite(env.root);
        const before = snapshot(p.site);

        expect(await env.mod.folderViewMove(env.m, env.id, 'site/page1.html', 'archive', env.viewDeps, env.sender, env.moveDeps, 'copy')).toBe(true);
        const archive = path.join(env.root, 'archive');
        expect(listFiles(archive)).toEqual(['files/site.css', 'images/bg.png', 'images/logo.png', 'images/photo.png', 'page1.html']);
        assertHtmlResolves(path.join(archive, 'page1.html'), { within: archive, navOriginal: p.site });
        expect(snapshot(p.site), '複製で元が変わった').toEqual(before);

        // 別の linkedfd へ = 境界をまたぐ: リンク先のページも運ぶ（D7）。運んだ先で閉じる
        const root2 = tmpDir('hal-fv2-');
        const id2 = env.m.registerFolderLink(root2);
        const r = await env.mod.folderViewCopyAcrossLinks(env.m, env.id, ['site/page1.html'], id2, '', env.moveDeps, env.sender);
        expect(r.outcome.succeeded).toBe(1);
        expect(listFiles(root2)).toEqual(expect.arrayContaining(['files/index.html', 'files/page2.html', 'page1.html']));
        assertHtmlResolves(path.join(root2, 'page1.html'), { within: root2 });
        expect(snapshot(p.site)).toEqual(before);
        expect(env.trashed).toEqual([]);
    });

    test('AC-6 L9 duplicating a page of an interlinked site duplicates its embedded assets only; its links point at the original pages', async () => {
        const env = setup();
        const p = mkInterlinkedSite(env.root);
        const before = snapshot(p.site);

        expect(await env.mod.folderViewDuplicate(env.m, env.id, 'site/page1.html', env.viewDeps, env.sender)).toBe(true);

        const dup = path.join(p.site, 'page1-1.html');
        assertHtmlResolves(dup, { within: p.site, notIn: [p.page1, p.css, p.logo, p.bg, p.photo], navOriginal: p.site });
        // 増えるのは複製の HTML とその埋め込みの複製だけ（リンク先のページの複製は作らない）
        expect(listFiles(p.site).filter((f) => !(f in before))).toEqual(
            ['files/site.css', 'images/bg.png', 'images/logo.png', 'images/photo.png', 'page1-1.html']);
        for (const [rel, h] of Object.entries(before)) { expect(sha(path.join(p.site, rel)), `元の ${rel} が変わった`).toBe(h); }
    });

    test('AC-6 L6 a page of an interlinked site moved into an md of the same linkedfd leaves the linked pages in place and links back to them', async () => {
        const env = setup({ link: true });
        const p = mkInterlinkedSite(env.root);
        const target = put(path.join(env.root, 'b', 'target.md'), '# T\n');
        const before = snapshot(p.site);

        expect(await env.mod.folderViewMoveIntoMd(env.m, env.id, 'site/page1.html', target, env.moveDeps, env.sender)).toBe(true);

        expect(env.errors).toEqual([]);
        const b = path.join(env.root, 'b');
        expect(listFiles(b)).toEqual(['files/page1.html', 'files/site.css', 'images/bg.png', 'images/logo.png', 'images/photo.png', 'target.md']);
        assertHtmlResolves(path.join(b, 'files', 'page1.html'), { within: b, navOriginal: p.site });
        expect(sorted(env.trashed)).toEqual(sorted([p.page1, p.photo]));
        expect(snapshot(p.site)).toEqual(without(before, ['page1.html', 'img/photo.png']));
    });

    test('AC-6 L3 an md 📎 HTML moved inside one linkedfd does not carry the page it links to; the link points back at it', async () => {
        const env = setup();
        const docs = path.join(env.root, 'docs');
        put(path.join(docs, 'images', 'a.png'), 'A');
        put(path.join(docs, 'images', 'o.png'), 'O');
        const html = put(path.join(docs, 'files', 'page.html'), '<img src="../images/a.png"><a href="other.html">other</a>');
        const other = put(path.join(docs, 'files', 'other.html'), '<img src="../images/o.png">');
        const readme = put(path.join(docs, 'readme.md'), '# R\n\n[📎 page.html](files/page.html)\n');
        fs.mkdirSync(path.join(env.root, 'dst'));

        expect(await env.mod.folderViewMoveFromMd(env.m, env.id, 'dst',
            { href: 'files/page.html', sourceMdPath: readme }, env.moveDeps, env.sender)).toBe(true);

        const dst = path.join(env.root, 'dst');
        expect(listFiles(dst), 'リンク先のページが運ばれた').toEqual(['images/a.png', 'page.html']);
        assertHtmlResolves(path.join(dst, 'page.html'), { within: dst, navOriginal: docs });
        expect(read(path.join(dst, 'page.html'))).toContain('href="../docs/files/other.html"');
        // 同じ linkedfd の中 = 移動（リンクを外し、HTML 本体だけ trash）。リンク先のページとその画像は残る
        expect(fs.existsSync(html)).toBe(false);
        expect(read(readme)).not.toContain('files/page.html');
        expect(sorted(env.trashed)).toEqual(sorted([html]));
        assertHtmlResolves(other);
    });

    test('AC-6 L3 an md 📎 HTML move inside one linkedfd that cannot copy a reference keeps the md link and the source HTML', async () => {
        const env = setup();
        const docs = path.join(env.root, 'docs');
        put(path.join(docs, 'images', 'a.png'), 'A');
        const html = put(path.join(docs, 'files', 'page.html'), '<img src="../images/a.png">');
        const readme = put(path.join(docs, 'readme.md'), '# R\n\n[📎 page.html](files/page.html)\n');
        const dstImages = path.join(env.root, 'dst', 'images');
        fs.mkdirSync(dstImages, { recursive: true });
        fs.chmodSync(dstImages, 0o500);
        made.push(dstImages);
        let writable = true;
        try { fs.writeFileSync(path.join(dstImages, '.probe'), 'x'); } catch { writable = false; }
        expect(writable, 'fixture 前提: chmod 500 で書込不能（root 実行では成立しない）').toBe(false);
        const before = snapshot(docs);

        expect(await env.mod.folderViewMoveFromMd(env.m, env.id, 'dst',
            { href: 'files/page.html', sourceMdPath: readme }, env.moveDeps, env.sender)).toBe(true);

        // 移動にしない: md のリンクも元の HTML も残る。部分失敗を知らせる（HTML の通知も 1 回）
        expect(snapshot(docs), '参照先を運べなかったのに元が変わった').toEqual(before);
        expect(fs.existsSync(html)).toBe(true);
        expect(env.trashed).toEqual([]);
        expect(env.errors.length, '部分失敗の通知が出ない').toBe(1);
        expect(warnings.length).toBe(1);
    });
});

test.describe('AC-6 an md with a 📎 page of an interlinked site, inside one linkedfd (data-safety F2 / regressions F4)', () => {
    /** root/todo.md の 📎 = site/index.html。index.html は guide.html へリンクする（guide.html は戻りリンクなし） */
    function mkTodo(root: string): Record<string, string> {
        const site = path.join(root, 'site');
        return {
            site,
            todo: put(path.join(root, 'todo.md'), '# Todo\n\n[📎 index.html](site/index.html)\n'),
            index: put(path.join(site, 'index.html'), '<img src="img/a.png"><a href="guide.html">guide</a>'),
            guide: put(path.join(site, 'guide.html'), '<img src="img/g.png">'),
            a: put(path.join(site, 'img', 'a.png'), 'A'),
            g: put(path.join(site, 'img', 'g.png'), 'G'),
        };
    }

    test('AC-6 L6 an md whose 📎 is a page of an interlinked site moved into an md of the same linkedfd keeps the linked page', async () => {
        const env = setup({ link: true });
        const p = mkTodo(env.root);
        const target = put(path.join(env.root, 'b', 'target.md'), '# T\n');

        expect(await env.mod.folderViewMoveIntoMd(env.m, env.id, 'todo.md', target, env.moveDeps, env.sender)).toBe(true);

        expect(env.errors).toEqual([]);
        const b = path.join(env.root, 'b');
        expect(listFiles(b), 'リンク先のページが運ばれた').toEqual(['files/index.html', 'images/a.png', 'target.md', 'todo.md']);
        assertHtmlResolves(path.join(b, 'files', 'index.html'), { within: b, navOriginal: p.site });
        expect(sorted(env.trashed)).toEqual(sorted([p.todo, p.index, p.a]));
        expect(fs.existsSync(p.guide) && fs.existsSync(p.g), 'リンク先のページとその画像が消えた').toBe(true);
    });

    test('AC-6 L8 copying such an md inside one linkedfd does not copy the linked page; to another linkedfd it does (D7)', async () => {
        const env = setup();
        const p = mkTodo(env.root);
        fs.mkdirSync(path.join(env.root, 'dst'));
        const before = snapshot(env.root);

        expect(await env.mod.folderViewMove(env.m, env.id, 'todo.md', 'dst', env.viewDeps, env.sender, env.moveDeps, 'copy')).toBe(true);
        const dst = path.join(env.root, 'dst');
        expect(listFiles(dst)).toEqual(['files/index.html', 'images/a.png', 'todo.md']);
        assertHtmlResolves(path.join(dst, 'files', 'index.html'), { within: dst, navOriginal: p.site });
        for (const [rel, h] of Object.entries(before)) { expect(sha(path.join(env.root, rel)), `元の ${rel} が変わった`).toBe(h); }

        const root2 = tmpDir('hal-fv2-');
        const id2 = env.m.registerFolderLink(root2);
        const r = await env.mod.folderViewCopyAcrossLinks(env.m, env.id, ['todo.md'], id2, '', env.moveDeps, env.sender);
        expect(r.outcome.succeeded).toBe(1);
        expect(listFiles(root2)).toEqual(['files/guide.html', 'files/index.html', 'images/a.png', 'images/g.png', 'todo.md']);
        assertHtmlResolves(path.join(root2, 'files', 'index.html'), { within: root2 });
        expect(env.trashed).toEqual([]);
    });

    test('AC-6 L3 a subpage whose 📎 is a page of an interlinked site moved inside one linkedfd does not carry the linked page', async () => {
        const env = setup();
        const docs = path.join(env.root, 'docs');
        put(path.join(docs, 'images', 'a.png'), 'A');
        put(path.join(docs, 'images', 'o.png'), 'O');
        put(path.join(docs, 'files', 'page.html'), '<img src="../images/a.png"><a href="other.html">other</a>');
        const other = put(path.join(docs, 'files', 'other.html'), '<img src="../images/o.png">');
        const sub = put(path.join(docs, 'sub.md'), '# Sub\n\n[📎 page.html](files/page.html)\n');
        const readme = put(path.join(docs, 'readme.md'), '# R\n\n[[Sub]](sub.md)\n');
        fs.mkdirSync(path.join(env.root, 'dst'));

        expect(await env.mod.folderViewMoveFromMd(env.m, env.id, 'dst',
            { href: 'sub.md', sourceMdPath: readme, isSubpage: true }, env.moveDeps, env.sender)).toBe(true);

        const dst = path.join(env.root, 'dst');
        expect(listFiles(dst), 'リンク先のページが運ばれた').toEqual(['files/page.html', 'images/a.png', 'sub.md']);
        assertHtmlResolves(path.join(dst, 'files', 'page.html'), { within: dst, navOriginal: docs });
        expect(fs.existsSync(sub)).toBe(false);
        expect(read(readme)).not.toContain('(sub.md)');
        assertHtmlResolves(other);
    });
});
