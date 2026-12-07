/**
 * spec 20261119-1746-html-asset-import — AC-12（D13 / paths.md X1・X2）:
 * MCP の fractal_attach で HTML を添付すると、HTML が参照する画像は images/、ほかのファイルは files/ に取り込まれ、
 * HTML（とそれがリンクする HTML・CSS）の URL がコピーを指す。HTML のフォルダの外を指す参照は取り込まない。
 * plugin の SKILL.md・references/structure.md・tool の説明・server の instructions に HTML を作る / 取り込むときの決まりがある。
 *
 * bundle（agent-capability/plugin/server/server.mjs = node agent-capability/server-src/build.mjs）を子プロセスで起動し、
 * 改行区切りの JSON-RPC で実際に話す（test/specs/mcp-full-ops.spec.ts と同じ経路）。fixture の note は tmp に都度作る。
 * 運んだ HTML・CSS の URL は html-asset-refs で拾い直し、どれも note の中の実在するファイルを指すことを確かめる。
 */
import { test, expect } from '@playwright/test';
import { spawn, ChildProcessWithoutNullStreams } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as url from 'url';

// eslint-disable-next-line @typescript-eslint/no-var-requires
const refsLib = require('../../src/shared/html-asset-refs');

const ROOT = path.resolve(__dirname, '../..');
const SERVER = path.join(ROOT, 'agent-capability', 'plugin', 'server', 'server.mjs');
const SKILL_DIR = path.join(ROOT, 'agent-capability', 'plugin', 'skills', 'fractal');

let tmpRoot: string;
test.beforeAll(() => {
    tmpRoot = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'html-asset-mcp-')));
});
test.afterAll(() => {
    try { fs.rmSync(tmpRoot, { recursive: true, force: true }); } catch { /* ignore */ }
});

// ─── fixture ─────────────────────────────────────────

type N = Record<string, unknown>;
const node = (id: string, text: string, extra: N = {}): N => ({
    id, parentId: null, children: [], text, tags: [], isPage: false, pageId: null,
    collapsed: false, checked: null, subtext: '', images: [], filePath: null, ...extra,
});

/** note: main.out（nA）+ md item（doc.md） */
function mkNote(name: string): { dir: string; out: string; md: string } {
    const dir = fs.mkdtempSync(path.join(tmpRoot, name + '-'));
    const out = path.join(dir, 'main.out');
    fs.writeFileSync(out, JSON.stringify({
        version: 1, title: 'Main', pageDir: '.', imageDir: './images', fileDir: './files',
        rootIds: ['nA'], nodes: { nA: node('nA', 'りんご') },
    }, null, 2));
    const md = path.join(dir, 'doc.md');
    fs.writeFileSync(md, '# ドキュメント\n\n本文\n');
    fs.writeFileSync(path.join(dir, 'outline.note'), JSON.stringify({
        version: 1, rootIds: ['main', 'doc'],
        items: { main: { type: 'file', id: 'main', title: 'Main' }, doc: { type: 'file', id: 'doc', title: 'ドキュメント', ext: 'md' } },
    }, null, 2));
    return { dir, out, md };
}

function put(p: string, content: string | Buffer): void {
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, content);
}

/**
 * Notes フォルダの外の作業フォルダに、画像・CSS・PDF・フォント・JS・別の HTML を参照する report.html を作る。
 * 外を指す参照（../・絶対パス・file://）と、実体の無い参照も 1 つずつ入れる。
 */
function mkSite(name: string) {
    const outer = fs.mkdtempSync(path.join(tmpRoot, name + '-'));
    const site = path.join(outer, 'site');
    put(path.join(site, 'img', 'chart.png'), 'PNG-CHART');
    put(path.join(site, 'img', 'photo 1.jpg'), 'JPG-PHOTO');
    put(path.join(site, 'img', 'bg.png'), 'PNG-BG');
    put(path.join(site, 'fonts', 'f.woff2'), 'FONT');
    put(path.join(site, 'js', 'app.js'), 'console.log(1);\n');
    put(path.join(site, 'data.pdf'), 'PDF');
    put(path.join(site, 'css', 'style.css'), 'body{background:url(../img/bg.png)}\n@font-face{font-family:f;src:url("../fonts/f.woff2")}\n');
    put(path.join(site, 'sub', 'p2.png'), 'PNG-P2');
    put(path.join(site, 'sub', 'page2.html'), '<img src="p2.png"><a href="../report.html#top">back</a>');
    put(path.join(outer, 'secret1.png'), 'SECRET1');
    put(path.join(outer, 'secret2.png'), 'SECRET2');
    put(path.join(outer, 'secret3.png'), 'SECRET3');
    const outsideUrls = [
        '../secret1.png',
        path.join(outer, 'secret2.png'),
        url.pathToFileURL(path.join(outer, 'secret3.png')).href,
    ];
    const html = [
        '<!DOCTYPE html><html><head><meta charset="utf-8">',
        '<link rel="stylesheet" href="css/style.css?v=2">',
        '<script src="js/app.js"></script></head>',
        '<body id="top">',
        '<img src="img/chart.png" alt="chart">',
        '<img src="img/photo%201.jpg">',
        '<a href="data.pdf#page=2">pdf</a>',
        '<a href="sub/page2.html">p2</a>',
        ...outsideUrls.map((u) => `<img src="${u}">`),
        '<img src="img/nothere.png">',
        '<img src="https://example.com/x.png"><img src="data:image/png;base64,AAAA"><a href="#top">top</a>',
        '</body></html>',
    ].join('\n');
    put(path.join(site, 'report.html'), html);
    return { outer, site, html: path.join(site, 'report.html'), htmlText: html, outsideUrls, missingUrl: 'img/nothere.png' };
}

/** 運んだ参照先（chart / photo / style.css / app.js / data.pdf / page2.html / bg.png / f.woff2 / p2.png） */
const COPIED_COUNT = 9;

/**
 * 移動元の note（入れ物 outer の中の note/。outer/secret.png は note の外）: ツリーの HTML 2 つと、HTML を添付したノード・
 * 画像のノードを持つ main.out。report.html（CSS 経由の画像・外を指す 1 件つき）と other.html は shared.png を共有する
 */
function mkHtmlNote(name: string) {
    const outer = fs.mkdtempSync(path.join(tmpRoot, name + '-'));
    const dir = path.join(outer, 'note');
    put(path.join(outer, 'secret.png'), 'SECRET-MV');
    for (const n of ['chart', 'shared', 'bg', 'card', 'pic']) { put(path.join(dir, 'images', `${n}.png`), `PNG-${n}`); }
    put(path.join(dir, 'files', 'style.css'), 'body{background:url(../images/bg.png)}');
    put(path.join(dir, 'files', 'report.html'),
        '<link rel="stylesheet" href="style.css"><img src="../images/chart.png"><img src="../images/shared.png"><img src="../../secret.png">');
    put(path.join(dir, 'files', 'other.html'), '<img src="../images/shared.png">');
    put(path.join(dir, 'files', 'card.html'), '<img src="../images/card.png"><img src="../../secret.png">');
    put(path.join(dir, 'main.out'), JSON.stringify({
        version: 1, title: 'Main', pageDir: '.', imageDir: './images', fileDir: './files', rootIds: ['nC', 'nP'],
        nodes: { nC: node('nC', 'card.html', { filePath: 'files/card.html' }), nP: node('nP', '画像', { images: ['images/pic.png'] }) },
    }, null, 2));
    put(path.join(dir, 'outline.note'), JSON.stringify({
        version: 1, rootIds: ['main', 'f1', 'f2'],
        items: {
            main: { type: 'file', id: 'main', title: 'Main' },
            f1: { type: 'file', id: 'f1', title: 'report.html', ext: 'file', filename: 'report.html' },
            f2: { type: 'file', id: 'f2', title: 'other.html', ext: 'file', filename: 'other.html' },
        },
    }, null, 2));
    return { dir, secret: path.join(outer, 'secret.png') };
}

/** HTML・CSS の中のローカルを指す URL（文字参照・%xx を戻す前の raw と、ファイルとして解決した絶対パス） */
function localRefs(docAbs: string): { raw: string; abs: string }[] {
    const text = fs.readFileSync(docAbs).toString('latin1');
    const refs = /\.css$/i.test(docAbs) ? refsLib.scanCssRefs(text) : refsLib.scanHtmlRefs(text).refs;
    const out: { raw: string; abs: string }[] = [];
    for (const r of refs) {
        const u = refsLib.decodeEntities(r.raw);
        if (!refsLib.isLocalRef(u)) { continue; }
        const p = refsLib.splitRefSuffix(u.trim()).path;
        const abs = /^file:/i.test(p) ? url.fileURLToPath(p) : path.isAbsolute(p) ? p : path.resolve(path.dirname(docAbs), decodeURIComponent(p));
        out.push({ raw: r.raw, abs });
    }
    return out;
}

/**
 * 運んだ HTML の URL を確かめる: 外を指す・無い参照は元の URL のまま残り、それ以外はどれも note の中の実在するファイルを指す。
 * リンク先の HTML・CSS も同じく確かめる。返り値 = たどった（note の中の）参照先の数
 */
function expectRefsResolve(noteDir: string, htmlAbs: string, kept: string[]): number {
    const seen = new Set<string>();
    const visit = (doc: string) => {
        for (const r of localRefs(doc)) {
            if (kept.includes(r.raw)) { continue; }
            expect(fs.existsSync(r.abs), `${path.relative(noteDir, doc)}: ${r.raw} → ${r.abs}`).toBe(true);
            expect(r.abs.startsWith(noteDir + path.sep), `${r.raw} が note の外を指す`).toBe(true);
            if (r.abs === htmlAbs || seen.has(r.abs)) { continue; }
            seen.add(r.abs);
            if (/\.(html?|css)$/i.test(r.abs)) { visit(r.abs); }
        }
    };
    visit(htmlAbs);
    return seen.size;
}

/** note の中に外の秘密のファイルが 1 つもコピーされていない */
function expectNoSecrets(noteDir: string) {
    const all: string[] = [];
    const walk = (d: string) => {
        for (const e of fs.readdirSync(d, { withFileTypes: true })) {
            const p = path.join(d, e.name);
            if (e.isDirectory()) { walk(p); } else { all.push(fs.readFileSync(p, 'latin1')); }
        }
    };
    walk(noteDir);
    expect(all.filter((c) => c.startsWith('SECRET'))).toEqual([]);
}

// ─── client ──────────────────────────────────────────

class Client {
    private proc: ChildProcessWithoutNullStreams;
    private buf = '';
    private nextId = 1;
    private waiting = new Map<number, (msg: any) => void>();
    constructor() {
        this.proc = spawn(process.execPath, [SERVER], { stdio: ['pipe', 'pipe', 'pipe'], env: { ...process.env, FRACTAL_TRASH_DIR: path.join(tmpRoot, '_trash') } });
        this.proc.stdout.setEncoding('utf-8');
        this.proc.stdout.on('data', (chunk: string) => {
            this.buf += chunk;
            let nl: number;
            while ((nl = this.buf.indexOf('\n')) >= 0) {
                const line = this.buf.slice(0, nl);
                this.buf = this.buf.slice(nl + 1);
                const msg = JSON.parse(line);
                const cb = this.waiting.get(msg.id);
                if (cb) { this.waiting.delete(msg.id); cb(msg); }
            }
        });
    }
    request(method: string, params?: object): Promise<any> {
        const id = this.nextId++;
        return new Promise((resolve) => {
            this.waiting.set(id, resolve);
            this.proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
        });
    }
    async init(): Promise<any> {
        const r = await this.request('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '0' } });
        this.proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
        return r;
    }
    /** 成功を期待する tools/call（失敗なら中身を出して落とす）→ JSON */
    async ok(name: string, args: object): Promise<any> {
        const r = await this.request('tools/call', { name, arguments: args });
        const text = r.error ? String(r.error.message) : (r.result.content || []).map((c: any) => c.text).join('\n');
        expect(!r.error && !r.result.isError, `${name} ${JSON.stringify(args)} → ${text}`).toBe(true);
        return JSON.parse(text);
    }
    close() { this.proc.stdin.end(); this.proc.kill(); }
}

/**
 * 添付した HTML が参照する画像・ファイルは使用中（D5）: fractal_doctor（孤児は UI の Cleanup と同じ cleanup-core の判定）が
 * 参照切れ・孤児 0（test/specs/mcp-full-ops.spec.ts の expectClean と同じ見方）
 */
async function expectNoOrphans(client: Client, dir: string) {
    const doc = await client.ok('fractal_doctor', { noteDir: dir });
    expect(doc.findings.filter((x: any) => x.level !== 'INFO' || x.check === 'orphans'), JSON.stringify(doc.findings, null, 1)).toEqual([]);
}

let c: Client;
let initResult: any;
test.beforeEach(async () => {
    expect(fs.existsSync(SERVER), 'plugin/server/server.mjs が無い（node agent-capability/server-src/build.mjs）').toBe(true);
    c = new Client();
    initResult = await c.init();
});
test.afterEach(() => c.close());

// ═══════════════════════════════════════════════════════════════════════════

test.describe('AC-12 fractal_attach の HTML（X1 md・X2 .out）', () => {
    test('AC-12 md に HTML を添付すると、画像は images/・ほかは files/ に入り、HTML の URL がコピーを指す（外を指す参照は運ばない）', async () => {
        const f = mkNote('md');
        const s = mkSite('md-site');
        const r = await c.ok('fractal_attach', { targetMd: f.md, files: [s.html] });

        // 📎 のリンクは今までと同じ書式（名前は共有の関数が付けた名前）
        expect(r.links).toEqual(['[📎 report.html](files/report.html)']);
        expect(fs.readFileSync(f.md, 'utf8')).toContain('[📎 report.html](files/report.html)');
        const dest = path.join(f.dir, 'files', 'report.html');
        expect(r.assets[0]).toMatchObject({ kind: 'file', source: s.html, absPath: dest, rel: 'files/report.html' });

        // 置き場: HTML と CSS・PDF・フォント・JS・別の HTML は files/、画像は images/（D1）
        expect(fs.readdirSync(path.join(f.dir, 'images')).sort()).toEqual(['bg.png', 'chart.png', 'p2.png', 'photo 1.jpg']);
        expect(fs.readdirSync(path.join(f.dir, 'files')).sort()).toEqual(['app.js', 'data.pdf', 'f.woff2', 'page2.html', 'report.html', 'style.css']);

        // 運んだ HTML（とリンク先の HTML・CSS）の URL は note の中の実在するファイルを指す
        const kept = [...s.outsideUrls, s.missingUrl];
        expect(expectRefsResolve(f.dir, dest, kept)).toBe(COPIED_COUNT);
        const out = fs.readFileSync(dest, 'utf8');
        expect(out).toContain('src="../images/chart.png"');
        expect(out).toContain('src="../images/photo%201.jpg"');
        expect(out).toContain('href="style.css?v=2"');
        expect(out).toContain('href="data.pdf#page=2"');
        // 外を指す参照（../・絶対パス・file://）と無い参照は URL がそのまま・中身はコピーしない（D2）
        for (const u of kept) { expect(out).toContain(`src="${u}"`); }
        expectNoSecrets(f.dir);
        // http(s)・data:・#… はそのまま
        expect(out).toContain('src="https://example.com/x.png"');
        expect(out).toContain('src="data:image/png;base64,AAAA"');
        expect(out).toContain('href="#top"');

        // 返り値でエージェントがユーザーに伝えられる
        expect(r.assets[0].html).toEqual({
            copied: COPIED_COUNT,
            outside: [path.join(s.outer, 'secret1.png'), path.join(s.outer, 'secret2.png'), path.join(s.outer, 'secret3.png')],
            missing: [path.join(s.site, 'img', 'nothere.png')],
            failed: [],
            truncated: false,
        });
        expect(r.htmlWarning).toContain('report.html が参照している 3 件は HTML のフォルダの外');
        expect(r.htmlWarning).toContain('1 件はファイルが見つからない');
        // 元は触らない
        expect(fs.readFileSync(s.html, 'utf8')).toBe(s.htmlText);

        // 2 回目: 名前は衝突して -1 になり、2 つ目の HTML は自分のコピーを指す（D11）
        const r2 = await c.ok('fractal_attach', { targetMd: f.md, files: [s.html] });
        expect(r2.links).toEqual(['[📎 report-1.html](files/report-1.html)']);
        const dest2 = path.join(f.dir, 'files', 'report-1.html');
        expect(expectRefsResolve(f.dir, dest2, kept)).toBe(COPIED_COUNT);
        expect(fs.readFileSync(dest2, 'utf8')).toContain('src="../images/chart-1.png"');
        expect(fs.readFileSync(path.join(f.dir, 'images', 'chart-1.png'), 'utf8')).toBe('PNG-CHART');

        // ほかの添付は今までどおり（HTML の結果は付かない）・md のリンクは壊れていない
        const pdf = path.join(s.outer, 'plain.pdf');
        put(pdf, 'PDF2');
        const r3 = await c.ok('fractal_attach', { targetMd: f.md, files: [pdf] });
        expect(r3.assets[0].rel).toBe('files/plain.pdf');
        expect(r3.assets[0].html).toBeUndefined();
        expect(r3.htmlWarning).toBeUndefined();
        await expectNoOrphans(c, f.dir);
    });

    test('AC-12 .out に HTML を添付すると、ノードの filePath が files/ の HTML を指し、参照先も images/ files/ に入る（append も）', async () => {
        const f = mkNote('out');
        const s = mkSite('out-site');
        const pdf = path.join(s.outer, 'other.pdf');
        put(pdf, 'PDF-OTHER');
        const r = await c.ok('fractal_attach', { note: f.out, files: [s.html, pdf], parent: 'nA' });
        expect(r.op).toBe('attach-new-node');
        expect(r.files.length).toBe(2);
        const data = JSON.parse(fs.readFileSync(f.out, 'utf8'));
        expect(data.nodes[r.files[0].nodeId]).toMatchObject({ text: 'report.html', filePath: 'files/report.html', parentId: 'nA' });
        expect(data.nodes[r.files[1].nodeId]).toMatchObject({ text: 'other.pdf', filePath: 'files/other.pdf' });
        const dest = path.join(f.dir, 'files', 'report.html');
        expect(r.files[0].fileAbsPath).toBe(dest);
        expect(fs.readdirSync(path.join(f.dir, 'images')).sort()).toEqual(['bg.png', 'chart.png', 'p2.png', 'photo 1.jpg']);
        expect(expectRefsResolve(f.dir, dest, [...s.outsideUrls, s.missingUrl])).toBe(COPIED_COUNT);
        expectNoSecrets(f.dir);
        expect(r.files[0].html).toMatchObject({ copied: COPIED_COUNT, failed: [], truncated: false });
        expect(r.files[0].html.outside.length).toBe(3);
        expect(r.files[1].html).toBeUndefined();
        expect(r.htmlWarning).toContain('report.html が参照している 3 件は HTML のフォルダの外');

        // 既存のノードに後付け（append）: 参照先の無い 1 ファイルの HTML（data: の画像）も、画像入りの HTML も同じ口
        const single = path.join(s.outer, 'single', 'one.html');
        put(single, '<img src="data:image/png;base64,AAAA"><p>one</p>');
        const ra = await c.ok('fractal_attach', { note: f.out, files: [single], target: 'nA', append: true });
        expect(ra.filePath).toBe('files/one.html');
        expect(fs.readFileSync(path.join(f.dir, 'files', 'one.html'), 'utf8')).toBe('<img src="data:image/png;base64,AAAA"><p>one</p>');
        expect(ra.html).toEqual({ copied: 0, outside: [], missing: [], failed: [], truncated: false });
        expect(ra.htmlWarning).toBeUndefined();
        const withImg = path.join(s.outer, 'card', 'card.html');
        put(path.join(s.outer, 'card', 'pics', 'card.png'), 'PNG-CARD');
        put(withImg, '<img src="pics/card.png">');
        const child = await c.ok('fractal_add', { note: f.out, text: '子', parent: 'nA' });
        const rb = await c.ok('fractal_attach', { note: f.out, files: [withImg], target: child.nodeId, append: true });
        expect(JSON.parse(fs.readFileSync(f.out, 'utf8')).nodes[child.nodeId].filePath).toBe('files/card.html');
        expect(fs.readFileSync(path.join(f.dir, 'files', 'card.html'), 'utf8')).toBe('<img src="../images/card.png">');
        expect(expectRefsResolve(f.dir, path.join(f.dir, 'files', 'card.html'), [])).toBe(1);
        expect(rb.html.copied).toBe(1);
        await expectNoOrphans(c, f.dir);
    });

    // X2 は UI の Import any files と同じ正典 importFiles を呼ぶ。.out の imageDir を渡していることを、fileDir の隣でない
    // imageDir で確かめる（渡さないと importFiles の既定 = fileDir の隣の images/ に入り、ノードの .out の置き場とずれる）
    test('AC-12 .out の imageDir が fileDir の隣でなくても、HTML の画像はその .out の imageDir に入り URL がそこを指す', async () => {
        const f = mkNote('outdirs');
        const data = JSON.parse(fs.readFileSync(f.out, 'utf8'));
        fs.writeFileSync(f.out, JSON.stringify({ ...data, imageDir: './assets/pics', fileDir: './attach' }, null, 2));
        const s = mkSite('outdirs-site');
        const r = await c.ok('fractal_attach', { note: f.out, files: [s.html], parent: 'nA' });
        expect(r.files[0].filePath).toBe('attach/report.html');
        const dest = path.join(f.dir, 'attach', 'report.html');
        expect(fs.readdirSync(path.join(f.dir, 'assets', 'pics')).sort()).toEqual(['bg.png', 'chart.png', 'p2.png', 'photo 1.jpg']);
        expect(fs.existsSync(path.join(f.dir, 'images')), 'fileDir の隣の images/ に入った（.out の imageDir を渡していない）').toBe(false);
        expect(fs.readFileSync(dest, 'utf8')).toContain('src="../assets/pics/chart.png"');
        expect(expectRefsResolve(f.dir, dest, [...s.outsideUrls, s.missingUrl])).toBe(COPIED_COUNT);
        expectNoSecrets(f.dir);
        expect(r.files[0].html).toMatchObject({ copied: COPIED_COUNT, failed: [], truncated: false });
    });

    // X3: fractal_add の md 取り込みは正典 importMdFilesCore → copyMdPasteAssets を呼ぶだけ（server-src に HTML の処理は無い）。
    // tool の説明（📎 の HTML は参照する画像・ファイルごと）のとおりに、bundle を通しても参照先が入る
    test('AC-12 fractal_add の md 取り込みでも 📎 の HTML は参照する画像・ファイルごと入る', async () => {
        const f = mkNote('add');
        const s = mkSite('add-site');
        const md = path.join(s.site, 'notes.md');
        put(md, '# 取り込み\n\n[📎 report.html](report.html)\n');
        const r = await c.ok('fractal_add', { note: f.out, md: [md] });
        const body = fs.readFileSync(r.pages[0].pageMdPath, 'utf8');
        expect(body).toContain('[📎 report.html](files/report.html)');
        const dest = path.join(f.dir, 'files', 'report.html');
        expect(expectRefsResolve(f.dir, dest, [...s.outsideUrls, s.missingUrl])).toBe(COPIED_COUNT);
        expectNoSecrets(f.dir);
    });

    // dryRun は Notes フォルダの写しで走る。HTML・CSS を空にすると、使われている HTML の参照先（D5）が写しでは
    // 最初から孤児に見え、HTML を持つノードの削除の trashed から抜ける → 写しには HTML・CSS の中身も入れる
    test('AC-12 HTML を持つノードの削除の dryRun は本番と同じ trashed を返す（写しに HTML・CSS の中身が入る）', async () => {
        const f = mkNote('dry');
        const s = mkSite('dry-site');
        const r = await c.ok('fractal_attach', { note: f.out, files: [s.html], parent: 'nA' });
        const nodeId = r.files[0].nodeId;
        const before = fs.readdirSync(path.join(f.dir, 'images')).length + fs.readdirSync(path.join(f.dir, 'files')).length;
        const dry = await c.ok('fractal_modify', { note: f.out, target: nodeId, op: 'delete', dryRun: true });
        expect(dry.dryRun).toBe(true);
        expect(fs.readdirSync(path.join(f.dir, 'images')).length + fs.readdirSync(path.join(f.dir, 'files')).length).toBe(before);
        const real = await c.ok('fractal_modify', { note: f.out, target: nodeId, op: 'delete' });
        expect(real.trashed).toContain(path.join(f.dir, 'files', 'report.html'));
        expect(dry.trashed).toEqual(real.trashed);
    });
});

// fractal_tree move-to-note は UI の Move to Other Note と同じ正典 moveFileItemToOtherNote を呼ぶ（N18 / D10）。
// 運べる範囲は移動元の note の中（D2）。運んだ HTML ごとの結果を返り値の html に、運ばなかった分を htmlWarning に出す
test.describe('fractal_tree move-to-note の HTML（N18 / D10）', () => {
    test('AC-5 fractal_tree move-to-note: ツリーの HTML は参照先ごと移動先の images/・files/ へ移り、運ばなかった件数が返る（元はほかの HTML が使う画像だけ残る）', async () => {
        const src = mkHtmlNote('mv-tree');
        const dst = mkNote('mv-tree-dst');
        const r = await c.ok('fractal_tree', { noteDir: src.dir, op: 'move-to-note', item: 'report.html', toNoteDir: dst.dir });
        const dest = path.join(dst.dir, 'files', 'report.html');
        expect(r).toMatchObject({ type: 'file', absPath: dest, previousItemId: 'f1' });
        // 画像は images/、CSS は files/。URL は移動先のコピーを指す（note の外を指す 1 件は元のまま・中身は運ばない）
        expect(fs.readdirSync(path.join(dst.dir, 'images')).sort()).toEqual(['bg.png', 'chart.png', 'shared.png']);
        expect(expectRefsResolve(dst.dir, dest, ['../../secret.png'])).toBe(4);
        expectNoSecrets(dst.dir);
        expect(r.html).toEqual([{ name: 'report.html', copied: 4, outside: [src.secret], missing: [], failed: [], truncated: false }]);
        expect(r.htmlWarning).toBe('report.html が参照している 1 件は移動元の note の images/・files/ の外にあるため運んでいません（URL はそのまま）。');
        // 元: 動かした HTML と、それだけが使っていた画像・CSS は消える（移動先へのコピーを確かめてから消す move の正典）。
        // spec 20261207-1323-cleanup-reference-safety D6 / D7: 元の後始末も OS のゴミ箱へ移すので trashed に出る（完全には消さない —
        // 今までは removed に出ていた）。other.html も使う shared.png は残る（D5）
        for (const p of ['files/report.html', 'images/chart.png', 'images/bg.png', 'files/style.css']) {
            expect(fs.existsSync(path.join(src.dir, p)), `${p} が元に残った`).toBe(false);
            expect(r.trashed).toContain(path.join(src.dir, p));
        }
        expect(r.removed ?? [], '元の後始末で完全に消したものがある').toEqual([]);
        expect(fs.readFileSync(path.join(src.dir, 'images', 'shared.png'), 'utf8')).toBe('PNG-shared');
        expect(fs.readFileSync(src.secret, 'utf8')).toBe('SECRET-MV');
        await expectNoOrphans(c, src.dir);
        await expectNoOrphans(c, dst.dir);
    });

    test('AC-10 fractal_tree move-to-note: .out の node の添付の HTML（と参照先）と node の画像が移動先にそろい、運ばなかった件数が返る', async () => {
        const src = mkHtmlNote('mv-out');
        const dst = mkNote('mv-out-dst');
        const r = await c.ok('fractal_tree', { noteDir: src.dir, op: 'move-to-note', item: 'Main', toNoteDir: dst.dir });
        // 移動先にも main があるので id は採番し直される。node の相対パスはそのまま効く（同じ名前・同じ位置へ運ぶ）
        expect(path.dirname(r.absPath)).toBe(dst.dir);
        const data = JSON.parse(fs.readFileSync(r.absPath, 'utf8'));
        expect(data.nodes.nC.filePath).toBe('files/card.html');
        const card = path.join(dst.dir, 'files', 'card.html');
        expect(expectRefsResolve(dst.dir, card, ['../../secret.png'])).toBe(1);
        expect(fs.readFileSync(path.join(dst.dir, 'images', 'card.png'), 'utf8')).toBe('PNG-card');
        expect(data.nodes.nP.images).toEqual(['images/pic.png']);
        expect(fs.readFileSync(path.join(dst.dir, 'images', 'pic.png'), 'utf8')).toBe('PNG-pic');
        expectNoSecrets(dst.dir);
        expect(r.html).toEqual([{ name: 'card.html', copied: 1, outside: [src.secret], missing: [], failed: [], truncated: false }]);
        expect(r.htmlWarning).toContain('card.html が参照している 1 件は移動元の note の images/・files/ の外');
        // 元: .out と、それだけが使っていた添付・画像は消える。ツリーの HTML とその画像は残る
        for (const p of ['main.out', 'files/card.html', 'images/card.png', 'images/pic.png']) {
            expect(fs.existsSync(path.join(src.dir, p)), `${p} が元に残った`).toBe(false);
        }
        for (const p of ['files/report.html', 'files/other.html', 'images/chart.png', 'images/shared.png', 'files/style.css']) {
            expect(fs.existsSync(path.join(src.dir, p)), `${p} が消えた`).toBe(true);
        }
        await expectNoOrphans(c, src.dir);
        await expectNoOrphans(c, dst.dir);
    });
});

test.describe('AC-12 HTML を作る / 取り込むときの決まり（SKILL.md・structure.md・tool の説明）', () => {
    test('AC-12 SKILL.md・structure.md・fractal_attach / fractal_add の説明・server の instructions に HTML の決まりがある', async () => {
        const skill = fs.readFileSync(path.join(SKILL_DIR, 'SKILL.md'), 'utf8');
        const structure = fs.readFileSync(path.join(SKILL_DIR, 'references', 'structure.md'), 'utf8');
        const section = (body: string, heading: string): string => {
            const i = body.indexOf(heading);
            expect(i, `${heading} が無い`).toBeGreaterThanOrEqual(0);
            const rest = body.slice(i + heading.length);
            const next = rest.search(/\n#{2,3} /);
            return next < 0 ? rest : rest.slice(0, next);
        };
        // 作り方（画像は HTML のフォルダの中・相対パス・data: でもよい）/ 入れ方（fractal_attach）/ 外は運ばない /
        // note の中の置き場（files/ と ../images/）/ files/ に直接書かない / Cleanup が数える / linkedfd は隣
        const rules: [string, RegExp][] = [
            ['画像は HTML と同じフォルダかその下', /HTML と同じフォルダかその下/],
            ['相対パスで参照', /相対パス/],
            ['fractal_attach で添付', /`fractal_attach`/],
            ['images/ と files/ へコピーして URL を書き換え', /`images\/`[^\n]*`files\/`[^\n]*(URL を書き換え|URL をコピー先に書き換え)/],
            ['外を指す参照（../・絶対パス・file://）は運ばない', /`\.\.\/`・絶対パス・`file:\/\/`/],
            ['data: URL の 1 ファイルの HTML でもよい', /`data:` URL で埋め込んだ 1 ファイルの HTML でもよい/],
            ['note の中の HTML は ../images/<名前> で画像を参照', /`\.\.\/images\/<名前>`/],
            ['note の files/ に HTML を直接書かない', /`files\/` に HTML を(自分で|直接)書かない/],
            ['Cleanup は HTML の参照も使用中に数える', /Cleanup[^\n]*HTML[^\n]*使用中に数える/],
            ['linkedfd では HTML の隣', /linkedfd[^\n]*HTML の隣/],
        ];
        for (const [what, re] of rules) {
            expect(section(skill, '## HTML を作って添付する'), `SKILL.md: ${what}`).toMatch(re);
            expect(section(structure, '### HTML の添付'), `structure.md: ${what}`).toMatch(re);
        }
        // fractal_structure（structure.md を bundle に埋め込んだもの）にも出る
        const st = await c.request('tools/call', { name: 'fractal_structure', arguments: {} });
        expect(st.result.content[0].text).toContain(section(structure, '### HTML の添付'));

        const list = await c.request('tools/list');
        const tool = (name: string) => list.result.tools.find((t: any) => t.name === name);
        const attach = tool('fractal_attach');
        expect(attach.description).toContain('HTML（.html / .htm）は files で渡す');
        expect(attach.description).toMatch(/画像を images\/、ほかのファイル[^\n]*files\/ へコピーし、HTML の URL をコピー先に書き換える/);
        expect(attach.description).toContain('../images/名前');
        expect(attach.description).toContain('コピーするのは HTML と同じフォルダかその下を指す参照だけ（../・絶対パス・file:// はコピーせず URL もそのまま）');
        expect(attach.description).toContain('data: URL で埋め込んだ 1 ファイルの HTML でもよい');
        expect(attach.description).toContain('html（HTML のとき）= { copied（運んだ参照先の数）, outside, missing, failed, truncated }');
        expect(attach.description).toContain('htmlWarning があればユーザーに伝える');
        expect(attach.inputSchema.properties.files.description).toContain('HTML は参照する画像・ファイルごと取り込む');
        expect(tool('fractal_add').description).toContain('📎 の HTML は参照する画像・ファイルごと');
        const instructions: string = initResult.result.instructions;
        expect(instructions).toContain('HTML を note に入れるときは、画像・ファイルを HTML と同じフォルダかその下に置いて相対パスで参照し、fractal_attach の files で添付する');
        expect(instructions).toContain('note の files/ に HTML を直接書かない');
    });
});

// review coverage F9（spec 20261119-1746 X3）: fractal_add の md 取り込みも、正典 importMdFilesCore が 📎 の HTML を
// 参照先ごと運んだ結果を attach と同じ html 欄・htmlWarning（attach の文言）で返す。name は note の中にできた HTML の名前
test.describe('AC-12 fractal_add の md 取り込みの HTML の結果（X3）', () => {
    test('AC-12 fractal_add の md 取り込みで 📎 の HTML を運ぶと html に結果が返り、運ばなかった参照は htmlWarning に出る（page・subpage）', async () => {
        const f = mkNote('add-res');
        const s = mkSite('add-res-site');
        const md = path.join(s.site, 'notes.md');
        put(md, '# 取り込み\n\n[📎 report.html](report.html)\n');
        // 参照先が全部 md のフォルダの中にある HTML（警告は出ない）と、HTML の無い md
        const clean = fs.mkdtempSync(path.join(tmpRoot, 'add-res-clean-'));
        put(path.join(clean, 'pics', 'a.png'), 'PNG-A');
        put(path.join(clean, 'clean.html'), '<img src="pics/a.png">');
        const md2 = path.join(clean, 'clean.md');
        put(md2, '# きれい\n\n[📎 clean.html](clean.html)\n');
        const plain = path.join(clean, 'plain.md');
        put(plain, '# ふつう\n\n本文\n');
        const outside = [path.join(s.outer, 'secret1.png'), path.join(s.outer, 'secret2.png'), path.join(s.outer, 'secret3.png')];
        const missing = [path.join(s.site, 'img', 'nothere.png')];

        // .out へ 2 本（groupName の下）: 運んだ HTML ごとに 1 つ。警告は運ばなかった参照のある HTML だけ（attach の文言）
        const r = await c.ok('fractal_add', { note: f.out, md: [md, md2], groupName: '取り込み' });
        expect(r.op).toBe('add-pages');
        expect(r.html).toEqual([
            { name: 'report.html', copied: COPIED_COUNT, outside, missing, failed: [], truncated: false },
            { name: 'clean.html', copied: 1, outside: [], missing: [], failed: [], truncated: false },
        ]);
        expect(r.htmlWarning).toBe([
            'report.html が参照している 3 件は HTML のフォルダの外にあるため取り込んでいません（URL はそのまま。HTML と同じフォルダかその下に置けば取り込めます）。',
            'report.html が参照している 1 件はファイルが見つからないため取り込んでいません（URL はそのまま）。',
        ].join('\n'));
        expect(expectRefsResolve(f.dir, path.join(f.dir, 'files', 'report.html'), [...s.outsideUrls, s.missingUrl])).toBe(COPIED_COUNT);
        expect(fs.readFileSync(path.join(f.dir, 'files', 'clean.html'), 'utf8')).toBe('<img src="../images/a.png">');
        expectNoSecrets(f.dir);

        // targetMd の subpage でも同じ。name は note の中にできた HTML の名前（report.html はもうあるので -1）
        const r2 = await c.ok('fractal_add', { targetMd: f.md, md: [md] });
        expect(r2.op).toBe('add-subpage');
        expect(fs.readFileSync(r2.subpages[0].absPath, 'utf8')).toContain('[📎 report.html](files/report-1.html)');
        expect(r2.html).toEqual([{ name: 'report-1.html', copied: COPIED_COUNT, outside, missing, failed: [], truncated: false }]);
        expect(r2.htmlWarning).toContain('report-1.html が参照している 3 件は HTML のフォルダの外にあるため取り込んでいません');

        // HTML の無い md: html も htmlWarning も付かない（今までと同じ返り値）
        const r3 = await c.ok('fractal_add', { note: f.out, md: [plain] });
        expect(r3.html).toBeUndefined();
        expect(r3.htmlWarning).toBeUndefined();
        await expectNoOrphans(c, f.dir);
    });

    // 正典の受け皿には md 自身が外を指して運ばなかった参照も md の名前で入る（mdOutsideOutcome — D2 の件数）。
    // それは HTML の結果ではないので html 欄に入れず、取り込んだ page / subpage の outside と、md の文言の htmlWarning に出す
    test('AC-12 fractal_add: md 自身が外を指して運ばなかった参照は html に入れず、page・subpage の outside と md の文言の htmlWarning に出る', async () => {
        const f = mkNote('add-mdout');
        const outer = fs.mkdtempSync(path.join(tmpRoot, 'add-mdout-src-'));
        const dir = path.join(outer, 'md');
        put(path.join(outer, 'out-md.png'), 'SECRET-MD');
        put(path.join(outer, 'out-html.png'), 'SECRET-HTML');
        put(path.join(dir, 'in.png'), 'PNG-IN');
        put(path.join(dir, 'page.html'), '<img src="../out-html.png">');
        const md = path.join(dir, 'doc.md');
        put(md, '# 外を指す md\n\n![](in.png)\n\n![](../out-md.png)\n\n[📎 page.html](page.html)\n');
        const outMd = path.join(outer, 'out-md.png');
        const htmlLine = 'page.html が参照している 1 件は HTML のフォルダの外にあるため取り込んでいません（URL はそのまま。HTML と同じフォルダかその下に置けば取り込めます）。';
        const mdLine = 'doc.md が参照している 1 件は md のフォルダの外にあるため取り込んでいません（リンクはそのまま。md と同じフォルダかその下に置けば取り込めます）。';

        const r = await c.ok('fractal_add', { note: f.out, md: [md] });
        expect(r.html).toEqual([{ name: 'page.html', copied: 0, outside: [path.join(outer, 'out-html.png')], missing: [], failed: [], truncated: false }]);
        expect(r.pages[0].outside).toEqual([outMd]);
        expect(r.htmlWarning).toBe([mdLine, htmlLine].join('\n'));
        // md のフォルダの中の画像は入り、外を指すリンクはそのまま（中身はコピーしない）
        const body = fs.readFileSync(r.pages[0].pageMdPath, 'utf8');
        expect(body).toContain('![](../out-md.png)');
        expect(body).toMatch(/!\[\]\(images\/copy-\d+-in\.png\)/);
        expectNoSecrets(f.dir);

        // targetMd の subpage でも同じ
        const r2 = await c.ok('fractal_add', { targetMd: f.md, md: [md] });
        expect(r2.html.map((h: any) => h.name)).toEqual(['page-1.html']);
        expect(r2.subpages[0].outside).toEqual([outMd]);
        expect(r2.htmlWarning.split('\n')[0]).toBe(mdLine);
        expectNoSecrets(f.dir);
    });
});

// review coverage F9（spec 20261119-1746 N20）: fractal_tree duplicate も、正典 duplicateTreeItemEntity が HTML を参照先ごと
// 複製した結果を html 欄・htmlWarning（duplicate の文言）で返す。name は複製の名前（-N）
test.describe('AC-5 fractal_tree duplicate の HTML の結果（N20）', () => {
    test('AC-5 fractal_tree duplicate: ツリーの HTML・.out の node の添付・md の 📎 の HTML は参照先ごと複製され、html に結果、note の外を指す参照は htmlWarning に出る', async () => {
        const src = mkHtmlNote('dup');
        // ツリーの HTML: 参照先（CSS 経由の画像も）は -1 で複製され、複製の URL はそれを指す（1:1）
        const r = await c.ok('fractal_tree', { noteDir: src.dir, op: 'duplicate', item: 'report.html' });
        const dup = path.join(src.dir, 'files', 'report-1.html');
        expect(r).toMatchObject({ op: 'duplicate', type: 'file', absPath: dup, sourceItemId: 'f1' });
        expect(r.html).toEqual([{ name: 'report-1.html', copied: 4, outside: [src.secret], missing: [], failed: [], truncated: false }]);
        expect(r.htmlWarning).toBe('report-1.html が参照している 1 件は note の外にあるため複製していません（URL はそのまま。複製も元と同じファイルを指します）。');
        expect(expectRefsResolve(src.dir, dup, ['../../secret.png'])).toBe(4);
        const text = fs.readFileSync(dup, 'utf8');
        expect(text).toContain('href="style-1.css"');
        expect(text).toContain('src="../images/chart-1.png"');
        // 複製しなかった参照は URL がそのままで、元と同じファイルを指す（htmlWarning の文言のとおり）
        expect(text).toContain('src="../../secret.png"');
        expect(path.resolve(path.dirname(dup), '../../secret.png')).toBe(src.secret);
        expectNoSecrets(src.dir);

        // .out: node の添付の HTML も参照先ごと複製され、結果が返る
        const ro = await c.ok('fractal_tree', { noteDir: src.dir, op: 'duplicate', item: 'Main' });
        expect(ro.type).toBe('out');
        expect(JSON.parse(fs.readFileSync(ro.absPath, 'utf8')).nodes.nC.filePath).toBe('files/card-1.html');
        expect(expectRefsResolve(src.dir, path.join(src.dir, 'files', 'card-1.html'), ['../../secret.png'])).toBe(1);
        expect(ro.html).toEqual([{ name: 'card-1.html', copied: 1, outside: [src.secret], missing: [], failed: [], truncated: false }]);
        expect(ro.htmlWarning).toBe('card-1.html が参照している 1 件は note の外にあるため複製していません（URL はそのまま。複製も元と同じファイルを指します）。');

        // md: HTML の無い md は html も htmlWarning も無し。📎 の HTML は参照先ごと複製（参照先が全部 note の中なら警告は無し）
        const made = await c.ok('fractal_add', { notesDir: src.dir, createMd: '文書' });
        const r0 = await c.ok('fractal_tree', { noteDir: src.dir, op: 'duplicate', item: made.itemId });
        expect(r0.html).toBeUndefined();
        expect(r0.htmlWarning).toBeUndefined();
        fs.appendFileSync(made.absPath, '\n[📎 other.html](files/other.html)\n');
        const rm = await c.ok('fractal_tree', { noteDir: src.dir, op: 'duplicate', item: made.itemId });
        expect(fs.readFileSync(rm.absPath, 'utf8')).toContain('[📎 other.html](files/other-1.html)');
        expect(rm.html).toEqual([{ name: 'other-1.html', copied: 1, outside: [], missing: [], failed: [], truncated: false }]);
        expect(rm.htmlWarning).toBeUndefined();
        // shared.png は report-1.html の複製で shared-1.png があるので -2（複製どうしで共有しない）
        expect(fs.readFileSync(path.join(src.dir, 'files', 'other-1.html'), 'utf8')).toBe('<img src="../images/shared-2.png">');
        await expectNoOrphans(c, src.dir);
    });
});
