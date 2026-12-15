/**
 * canvas-mcp.spec.ts — MCP のキャンバスを読む・ツリー操作（spec 20261201-1713-canvas。中身を書く fractal_canvas は canvas-mcp-write.spec.ts —
 * spec 20261215-1541-mcp-canvas-write が「MCP は読む（fractal_get）とツリー操作だけ」のスコープを改めた）
 *
 * AC-9: MCP の fractal_get で canvas の中身と contentHash が返る。
 * あわせて: ツリー・一覧・resolve・検索に canvas が出る / fractal_tree の rename・duplicate・move-to-note・delete が
 *       正典（NotesFileManager / notes-ops-core）の canvas の経路を通る（画像も運ぶ — D5）/ doctor が canvas を .out と取り違えない。
 *
 * bundle（agent-capability/plugin/server/server.mjs = node agent-capability/server-src/build.mjs / npm run compile）を
 * 子プロセスで起動し、改行区切りの JSON-RPC で実際に話す（test/specs/mcp-full-ops.spec.ts と同じ経路）。
 * fixture の canvas は正典 canvas-model で作る（L-20261109-new-out-node-format）。中身の期待値も正典の parseCanvas で出す
 * （MCP の返り値が正典の読み方と同じであること = L-20261027-mcp-mirror-drift）。削除は FRACTAL_TRASH_DIR（tmp）へ退避する。
 */
import { test, expect } from '@playwright/test';
import { spawn, ChildProcessWithoutNullStreams } from 'child_process';
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

// eslint-disable-next-line @typescript-eslint/no-var-requires
const CM = require('../../src/shared/canvas-model.js');

const ROOT = path.resolve(__dirname, '../..');
const SERVER = path.join(ROOT, 'agent-capability', 'plugin', 'server', 'server.mjs');

let tmpRoot: string;
let trashDir: string;
test.beforeAll(() => {
    tmpRoot = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'canvas-mcp-')));
    trashDir = path.join(tmpRoot, '_trash');
});
test.afterAll(() => {
    try { fs.rmSync(tmpRoot, { recursive: true, force: true }); } catch { /* ignore */ }
});

// ─── fixture ─────────────────────────────────────────

const PNG_A = Buffer.from('89504e470d0a1a0a-A', 'utf8');
const PNG_OTHER = Buffer.from('89504e470d0a1a0a-OTHER', 'utf8');

function put(p: string, content: string | Buffer): void {
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, content);
}
/** guard.ts の hashOfBuffer と同じ（sha256 の先頭 16 桁）— 返り値の contentHash が読んだバイト列のものかを確かめる */
const hashOf = (p: string) => crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex').slice(0, 16);
const readJson = (p: string) => JSON.parse(fs.readFileSync(p, 'utf8'));

/**
 * note（outline.note）に canvas を 1 枚: frame・付箋・図形・テキスト・画像（images/a.png）・リンクカード・矢印。
 * md item（doc.md）も 1 つ（ツリーの種類が混ざっていても canvas を取り違えないこと）
 */
function mkNote(name: string): { dir: string; id: string; canvasPath: string; md: string } {
    const dir = fs.mkdtempSync(path.join(tmpRoot, name + '-'));
    const id = 'cv' + name.replace(/[^a-z0-9]/gi, '');
    const c = CM.createCanvas({ id, title: 'ボード' });
    CM.addItem(c, 'frame', { x: -40, y: -40, w: 600, h: 400, text: '案のフレーム' });
    const s1 = CM.addItem(c, 'sticky', { x: 0, y: 0, text: '付箋の文字 りんご' });
    const s2 = CM.addItem(c, 'shape', { x: 240, y: 0, shape: 'diamond', text: '図形の文字' });
    CM.addItem(c, 'text', { x: 0, y: 160, text: 'テキスト' });
    CM.addItem(c, 'image', { x: 400, y: 0, src: 'images/a.png' });
    CM.addItem(c, 'link', { x: 0, y: 240, link: `fractal://note/${path.basename(dir)}/md/doc` });
    CM.addEdge(c, s1.id, s2.id, { label: '矢印のラベル' });
    const canvasPath = path.join(dir, `${id}.canvas`);
    put(canvasPath, CM.serializeCanvas(c));
    put(path.join(dir, 'images', 'a.png'), PNG_A);
    const md = path.join(dir, 'doc.md');
    put(md, '# ドキュメント\n\n本文\n');
    put(path.join(dir, 'outline.note'), JSON.stringify({
        version: 1, noteTitle: name, rootIds: [id, 'doc'],
        items: { [id]: { type: 'file', id, title: 'ボード', ext: 'canvas' }, doc: { type: 'file', id: 'doc', title: 'ドキュメント', ext: 'md' } },
    }, null, 2));
    return { dir, id, canvasPath, md };
}

/** 移動先の空の note（outline.note だけ） */
function mkEmptyNote(name: string): string {
    const dir = fs.mkdtempSync(path.join(tmpRoot, name + '-'));
    put(path.join(dir, 'outline.note'), JSON.stringify({ version: 1, rootIds: [], items: {} }, null, 2));
    return dir;
}

function imageSrcs(canvas: any): string[] {
    return canvas.items.filter((it: any) => it.type === 'image').map((it: any) => it.src);
}

// ─── client ──────────────────────────────────────────

class Client {
    private proc: ChildProcessWithoutNullStreams;
    private buf = '';
    private nextId = 1;
    private waiting = new Map<number, (msg: any) => void>();
    constructor() {
        this.proc = spawn(process.execPath, [SERVER], { stdio: ['pipe', 'pipe', 'pipe'], env: { ...process.env, FRACTAL_TRASH_DIR: trashDir } });
        this.proc.stdout.setEncoding('utf-8');
        this.proc.stdout.on('data', (chunk: string) => {
            this.buf += chunk;
            let nl: number;
            while ((nl = this.buf.indexOf('\n')) >= 0) {
                const line = this.buf.slice(0, nl);
                this.buf = this.buf.slice(nl + 1);
                const msg = JSON.parse(line);   // JSON-RPC 以外が stdout に出たらここで落ちる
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
    async init() {
        await this.request('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '0' } });
        this.proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
    }
    async call(name: string, args: object = {}): Promise<{ isError: boolean; json: any; text: string }> {
        const r = await this.request('tools/call', { name, arguments: args });
        if (r.error) { return { isError: true, json: null, text: String(r.error.message) }; }
        const text = (r.result.content || []).map((x: any) => x.text).join('\n');
        let json: any = null;
        try { json = JSON.parse(text); } catch { /* text */ }
        return { isError: !!r.result.isError, json, text };
    }
    async ok(name: string, args: object = {}): Promise<any> {
        const r = await this.call(name, args);
        expect(r.isError, `${name} ${JSON.stringify(args)} → ${r.text}`).toBe(false);
        return r.json;
    }
    close() { this.proc.stdin.end(); this.proc.kill(); }
}

let c: Client;
test.beforeEach(async () => {
    expect(fs.existsSync(SERVER), 'plugin/server/server.mjs が無い（npm run compile か node agent-capability/server-src/build.mjs）').toBe(true);
    c = new Client();
    await c.init();
});
test.afterEach(() => c.close());

/** doctor の ERROR / WARN（canvas を .out と取り違えると「has no <id>.out on disk」の ERROR が出る） */
async function doctorProblems(dir: string): Promise<any[]> {
    const doc = await c.ok('fractal_doctor', { noteDir: dir });
    return doc.findings.filter((f: any) => f.level !== 'INFO');
}

// ═══════════════════════════════════════════════════════════════════════════

test.describe('AC-9 MCP: キャンバスを読む', () => {
    test('AC-9: fractal_get で canvas の中身（D1 の形・正典 parseCanvas と同じ）と contentHash が返り、ファイルは書き換えない', async () => {
        const f = mkNote('get');
        const before = fs.readFileSync(f.canvasPath, 'utf8');
        const mtime = fs.statSync(f.canvasPath).mtimeMs;

        const r = await c.ok('fractal_get', { path: f.canvasPath });
        expect(r).toMatchObject({ ok: true, kind: 'canvas', absPath: f.canvasPath, noteDir: f.dir, title: 'ボード', readOnly: false, itemCount: 6, edgeCount: 1 });
        // contentHash = 読んだバイト列の hash（書き込み系の expectedHash と同じ値の取り方）
        expect(r.contentHash).toBe(hashOf(f.canvasPath));
        // 中身は正典 canvas-model の読み方そのもの（MCP 側で写した別の解釈をしない）
        expect(r.canvas).toEqual(CM.parseCanvas(before).canvas);
        expect(r.canvas.version).toBe(1);
        expect(r.canvas.id).toBe(f.id);
        expect(r.canvas.items.map((it: any) => it.type)).toEqual(['frame', 'sticky', 'shape', 'text', 'image', 'link']);
        expect(r.canvas.items[1]).toMatchObject({ type: 'sticky', text: '付箋の文字 りんご', color: 'yellow' });
        expect(r.canvas.items[2]).toMatchObject({ type: 'shape', shape: 'diamond' });
        expect(r.canvas.items[5].link).toBe(`fractal://note/${path.basename(f.dir)}/md/doc`);
        expect(r.canvas.edges[0]).toMatchObject({ from: r.canvas.items[1].id, to: r.canvas.items[2].id, label: '矢印のラベル' });
        // 画像は canvas からの相対パス → 絶対パスと有無
        expect(r.images).toEqual([{ src: 'images/a.png', absPath: path.join(f.dir, 'images', 'a.png'), exists: true }]);
        expect(r.hint).toContain('fractal_tree');

        // 読むだけ: 中身も mtime も変わらない（outline.note も書き戻さない）
        expect(fs.readFileSync(f.canvasPath, 'utf8')).toBe(before);
        expect(fs.statSync(f.canvasPath).mtimeMs).toBe(mtime);

        // resolve（item）と同じ contentHash（resolve → get → tree の expectedHash の流れがつながる）
        const res = await c.ok('fractal_resolve', { query: 'ボード', kind: 'item', folders: [f.dir] });
        expect(res.result).toMatchObject({ kind: 'item', type: 'canvas', itemId: f.id, absPath: f.canvasPath, contentHash: r.contentHash });
    });

    test('AC-9: 未知の version は readOnly、空のファイルは空のキャンバス、壊れた JSON・version の無い JSON は INVALID（どれも書かない）', async () => {
        const dir = mkEmptyNote('edge');
        // 未知の version（D9）: 中身はそのまま・readOnly
        const future = path.join(dir, 'future.canvas');
        put(future, JSON.stringify({ version: 99, id: 'future', title: '未来', items: [{ id: 'x', type: 'hologram' }], edges: [] }));
        const r1 = await c.ok('fractal_get', { path: future });
        expect(r1).toMatchObject({ kind: 'canvas', readOnly: true, parseError: 'unknown-version', title: '未来', contentHash: hashOf(future) });
        expect(r1.canvas.items).toEqual([{ id: 'x', type: 'hologram' }]);
        // 空のファイル: Fractal で開くのと同じく新しい空のキャンバス（id = ファイル名）
        const empty = path.join(dir, 'empty.canvas');
        put(empty, '');
        const r2 = await c.ok('fractal_get', { path: empty });
        expect(r2).toMatchObject({ kind: 'canvas', empty: true, readOnly: false, itemCount: 0, edgeCount: 0 });
        expect(r2.canvas).toMatchObject({ version: 1, id: 'empty', items: [], edges: [] });
        expect(fs.readFileSync(empty, 'utf8')).toBe('');
        // 壊れた JSON（D6）・version の無い JSON（Obsidian の JSON Canvas — ADR-0016）
        const broken = path.join(dir, 'broken.canvas');
        put(broken, '{ "version": 1, "items": [');
        const r3 = await c.call('fractal_get', { path: broken });
        expect(r3.isError).toBe(true);
        expect(r3.json.error).toMatchObject({ code: 'INVALID', parseError: 'invalid-json', contentHash: hashOf(broken) });
        const obsidian = path.join(dir, 'obsidian.canvas');
        put(obsidian, JSON.stringify({ nodes: [{ id: 'a', type: 'text', text: 'x', x: 0, y: 0, width: 10, height: 10 }], edges: [] }));
        const r4 = await c.call('fractal_get', { path: obsidian });
        expect(r4.isError).toBe(true);
        expect(r4.json.error).toMatchObject({ code: 'INVALID', parseError: 'invalid-shape' });
        expect(fs.readFileSync(broken, 'utf8')).toBe('{ "version": 1, "items": [');
    });

    test('AC-9: note のツリー・fractal_list_notes・fractal_search に canvas が出る（検索は正典 listSearchEntries の文字）', async () => {
        const f = mkNote('list');
        const tree = await c.ok('fractal_get', { path: f.dir });
        expect(tree.tree.find((x: any) => x.id === f.id)).toMatchObject({ type: 'canvas', title: 'ボード', absPath: f.canvasPath, exists: true });

        const list = await c.ok('fractal_list_notes', { folders: [f.dir] });
        expect(list.notes[0].counts).toMatchObject({ canvas: 1, md: 1, out: 0 });
        expect(list.notes[0].items.find((x: any) => x.id === f.id)).toMatchObject({ type: 'canvas', absPath: f.canvasPath, exists: true });

        // 付箋・図形・フレームの名前・矢印のラベルに当たる（リンクカードのタイトルはファイルに無いので当たらない — D2）
        for (const q of ['りんご', '図形の文字', '案のフレーム', '矢印のラベル']) {
            const s = await c.ok('fractal_search', { query: q, folders: [f.dir], noCache: true });
            const hits = s.results.filter((x: any) => x.kind === 'canvas');
            expect(hits.length, q).toBe(1);
            expect(hits[0]).toMatchObject({ canvasId: f.id, canvasTitle: 'ボード', canvasPath: f.canvasPath });
        }
        // ext:canvas / scope で絞れる（md の「本文」には当たらない）
        const onlyCanvas = await c.ok('fractal_search', { query: 'ext:canvas 文字', folders: [f.dir], noCache: true });
        expect(onlyCanvas.results.length).toBeGreaterThan(0);
        expect(onlyCanvas.results.every((x: any) => x.kind === 'canvas')).toBe(true);
        const noCanvas = await c.ok('fractal_search', { query: 'りんご', folders: [f.dir], scope: ['md', 'node'], noCache: true });
        expect(noCanvas.results.some((x: any) => x.kind === 'canvas')).toBe(false);

        // doctor は canvas を .out と取り違えない（「has no <id>.out」の ERROR を出さない）
        expect(await doctorProblems(f.dir)).toEqual([]);
    });
});

test.describe('AC-9 MCP: キャンバスのツリー操作（正典の経路）', () => {
    test('AC-9: fractal_tree rename は中身の title と台帳の title を一緒に変え、changed に新しい contentHash が出る', async () => {
        const f = mkNote('rename');
        const st = await c.ok('fractal_get', { path: f.dir });
        const r = await c.ok('fractal_tree', { noteDir: f.dir, op: 'rename', item: f.canvasPath, title: '新しい名前', expectedHash: st.contentHash });
        expect(r).toMatchObject({ op: 'rename', itemId: f.id, type: 'canvas', title: '新しい名前', previousTitle: 'ボード', lock: 'expectedHash' });
        expect(readJson(f.canvasPath).title).toBe('新しい名前');
        expect(readJson(path.join(f.dir, 'outline.note')).items[f.id].title).toBe('新しい名前');
        expect(r.changed).toContainEqual({ absPath: f.canvasPath, contentHash: hashOf(f.canvasPath) });
        // 書き換えた中身も正典の形のまま（ほかの欄は変わらない）
        expect(CM.parseCanvas(fs.readFileSync(f.canvasPath, 'utf8')).ok).toBe(true);
        expect(readJson(f.canvasPath).items.length).toBe(6);
    });

    test('AC-9: fractal_tree duplicate は画像も複製して 1:1 で持つ（src は新しい名前）', async () => {
        const f = mkNote('dup');
        const r = await c.ok('fractal_tree', { noteDir: f.dir, op: 'duplicate', item: f.id });
        expect(r).toMatchObject({ op: 'duplicate', sourceItemId: f.id, itemId: `${f.id}-1`, type: 'canvas' });
        const dup = readJson(r.absPath);
        expect(dup.id).toBe(`${f.id}-1`);
        expect(imageSrcs(dup)).toEqual(['images/a-1.png']);
        expect(fs.readFileSync(path.join(f.dir, 'images', 'a-1.png'))).toEqual(PNG_A);
        expect(imageSrcs(readJson(f.canvasPath))).toEqual(['images/a.png']);   // 元はそのまま
        expect(r.created.map((x: any) => x.absPath)).toEqual(expect.arrayContaining([r.absPath, path.join(f.dir, 'images', 'a-1.png')]));
        expect(await doctorProblems(f.dir)).toEqual([]);
    });

    test('AC-9: fractal_tree move-to-note は画像を運び（同じ名前は空いた名前 + src の書き換え）、dryRun は何も書かない', async () => {
        const f = mkNote('mv');
        const dst = mkEmptyNote('mv-dst');
        put(path.join(dst, 'images', 'a.png'), PNG_OTHER);   // 移動先に同じ名前の別の画像 — 上書きしない
        const before = fs.readFileSync(f.canvasPath, 'utf8');

        // dryRun: 写しの上で同じ処理（canvas の中身ごと写すので、画像を運ぶ結果まで出る）
        const dry = await c.ok('fractal_tree', { noteDir: f.dir, op: 'move-to-note', item: 'ボード', toNoteDir: dst, dryRun: true });
        expect(dry.dryRun).toBe(true);
        expect(dry.created.map((x: any) => x.absPath)).toEqual(expect.arrayContaining([path.join(dst, `${f.id}.canvas`), path.join(dst, 'images', 'a-1.png')]));
        expect(fs.readFileSync(f.canvasPath, 'utf8')).toBe(before);
        expect(fs.existsSync(path.join(dst, `${f.id}.canvas`))).toBe(false);
        expect(fs.existsSync(path.join(dst, 'images', 'a-1.png'))).toBe(false);

        const r = await c.ok('fractal_tree', { noteDir: f.dir, op: 'move-to-note', item: 'ボード', toNoteDir: dst });
        expect(r).toMatchObject({ op: 'move-to-note', previousItemId: f.id, toNoteDir: dst, type: 'canvas', title: 'ボード' });
        const moved = readJson(r.absPath);
        expect(path.dirname(r.absPath)).toBe(dst);
        expect(imageSrcs(moved)).toEqual(['images/a-1.png']);
        expect(fs.readFileSync(path.join(dst, 'images', 'a.png'))).toEqual(PNG_OTHER);
        expect(fs.readFileSync(path.join(dst, 'images', 'a-1.png'))).toEqual(PNG_A);
        // リンクカードの先は運ばない（L-20261124-nav-links-are-not-assets）
        expect(moved.items.find((it: any) => it.type === 'link').link).toBe(`fractal://note/${path.basename(f.dir)}/md/doc`);
        expect(fs.existsSync(path.join(dst, 'doc.md'))).toBe(false);
        expect(readJson(path.join(dst, 'outline.note')).items[r.itemId]).toMatchObject({ type: 'file', ext: 'canvas', title: 'ボード' });
        // 元: canvas と（ほかの項目が使っていない）画像・台帳の項目が消える
        expect(fs.existsSync(f.canvasPath)).toBe(false);
        expect(fs.existsSync(path.join(f.dir, 'images', 'a.png'))).toBe(false);
        expect(readJson(path.join(f.dir, 'outline.note')).items[f.id]).toBeUndefined();
        expect(await doctorProblems(f.dir)).toEqual([]);
        expect(await doctorProblems(dst)).toEqual([]);
    });

    test('AC-9: fractal_tree delete は canvas とほかの項目が使っていない画像を OS のゴミ箱へ移す', async () => {
        const f = mkNote('del');
        const r = await c.ok('fractal_tree', { noteDir: f.dir, op: 'delete', item: f.id });
        expect(r).toMatchObject({ op: 'delete', itemId: f.id, type: 'canvas', absPath: f.canvasPath });
        expect(fs.existsSync(f.canvasPath)).toBe(false);
        expect(fs.existsSync(path.join(f.dir, 'images', 'a.png'))).toBe(false);
        expect(r.trashed).toEqual(expect.arrayContaining([f.canvasPath, path.join(f.dir, 'images', 'a.png')]));
        // 完全削除しない（FRACTAL_TRASH_DIR へ退避されている）
        expect(fs.readdirSync(trashDir).some((n) => n.endsWith(`-${f.id}.canvas`))).toBe(true);
        expect(readJson(path.join(f.dir, 'outline.note')).items[f.id]).toBeUndefined();
        expect(fs.existsSync(f.md)).toBe(true);
        expect(await doctorProblems(f.dir)).toEqual([]);
    });
});

// spec 20261207-0011-canvas-round2 D1 / D10: ファイルのカード（type 'file' — 実体は note の files/）を MCP の外の口も正典で扱う
// （L-20261027-mcp-mirror-drift / L-20261202-new-file-kind-sites）
test.describe('R2-AC-7 MCP: ファイルのカード', () => {
    test('R2-AC-7: fractal_get の files にファイルのカード（src / name / size / absPath / exists。外を指す src は unsafe）、doctor は無い実体・外を指す src を知らせる、検索の文字は変わらない、move-to-note は実体も運ぶ', async () => {
        const f = mkNote('r2file');
        const c0 = CM.parseCanvas(fs.readFileSync(f.canvasPath, 'utf8')).canvas;
        CM.addItem(c0, 'file', { x: 0, y: 400, src: 'files/報告書.pdf', name: '報告書.pdf', size: 12 });
        CM.addItem(c0, 'file', { x: 0, y: 500, src: 'files/gone.pdf', name: 'gone.pdf' });
        CM.addItem(c0, 'file', { x: 0, y: 600, src: '../outside.pdf', name: 'outside.pdf' });
        put(f.canvasPath, CM.serializeCanvas(c0));
        put(path.join(f.dir, 'files', '報告書.pdf'), Buffer.from('%PDF-1.4 x'));

        const r = await c.ok('fractal_get', { path: f.canvasPath });
        expect(r.canvas.version).toBe(2);
        expect(r.canvas).toEqual(CM.parseCanvas(fs.readFileSync(f.canvasPath, 'utf8')).canvas);
        expect(r.files).toEqual([
            { src: 'files/報告書.pdf', name: '報告書.pdf', size: 12, absPath: path.join(f.dir, 'files', '報告書.pdf'), exists: true },
            { src: 'files/gone.pdf', name: 'gone.pdf', absPath: path.join(f.dir, 'files', 'gone.pdf'), exists: false },
            { src: '../outside.pdf', name: 'outside.pdf', unsafe: true },
        ]);
        expect(r.images).toEqual([{ src: 'images/a.png', absPath: path.join(f.dir, 'images', 'a.png'), exists: true }]);
        expect(r.hint).toContain('file');

        const problems = await doctorProblems(f.dir);
        expect(problems.filter((p: any) => /gone\.pdf/.test(p.message))).toEqual([expect.objectContaining({ level: 'ERROR', check: 'refs' })]);
        expect(problems.filter((p: any) => /outside\.pdf/.test(p.message))).toEqual([expect.objectContaining({ level: 'WARN', check: 'refs' })]);
        expect(problems.some((p: any) => /報告書\.pdf/.test(p.message))).toBe(false);
        // 検索の文字は変わらない（ファイルの名前は当たらない — 付箋などの文字だけ）
        const s = await c.ok('fractal_search', { query: '報告書', folders: [f.dir], noCache: true });
        expect(s.results.filter((x: any) => x.kind === 'canvas')).toEqual([]);

        // move-to-note（正典 moveFileItemToOtherNote）: ファイルのカードの実体も運び、src を書き換える
        const dst = mkEmptyNote('r2file-dst');
        put(path.join(dst, 'files', '報告書.pdf'), Buffer.from('%PDF-1.4 OTHER'));
        const mv = await c.ok('fractal_tree', { noteDir: f.dir, op: 'move-to-note', item: f.id, toNoteDir: dst });
        const moved = readJson(mv.absPath);
        expect(moved.items.filter((it: any) => it.type === 'file').map((it: any) => it.src)).toEqual(['files/報告書-1.pdf', 'files/gone.pdf', '../outside.pdf']);
        expect(fs.readFileSync(path.join(dst, 'files', '報告書-1.pdf'), 'utf8')).toBe('%PDF-1.4 x');
        expect(fs.readFileSync(path.join(dst, 'files', '報告書.pdf'), 'utf8')).toBe('%PDF-1.4 OTHER');
        expect(fs.existsSync(path.join(f.dir, 'files', '報告書.pdf'))).toBe(false);
    });

    test('R2-AC-7: fractal_get の files は Fractal が開くかどうかと同じ判定（正典 — files/ の外を指す src は exists:false・outside）。.md のファイルのカードは孤児に出ず、move-to-note の後も移動先に残る（孤児としてゴミ箱へ移さない）', async () => {
        // files/ の外（画像の置き場・note の直下の md・outline.note）を指すカードは Fractal では「見つかりません」— MCP も実体として返さない
        const f = mkNote('r2out');
        const c0 = CM.parseCanvas(fs.readFileSync(f.canvasPath, 'utf8')).canvas;
        CM.addItem(c0, 'file', { x: 0, y: 400, src: 'files/notes.md', name: 'notes.md' });
        CM.addItem(c0, 'file', { x: 0, y: 500, src: 'images/a.png', name: 'a.png' });
        CM.addItem(c0, 'file', { x: 0, y: 600, src: 'doc.md', name: 'doc.md' });
        CM.addItem(c0, 'file', { x: 0, y: 700, src: 'outline.note', name: 'outline.note' });
        put(f.canvasPath, CM.serializeCanvas(c0));
        put(path.join(f.dir, 'files', 'notes.md'), '# 置いた md\n');
        const g = await c.ok('fractal_get', { path: f.canvasPath });
        expect(g.files).toEqual([
            { src: 'files/notes.md', name: 'notes.md', absPath: path.join(f.dir, 'files', 'notes.md'), exists: true },
            { src: 'images/a.png', name: 'a.png', exists: false, outside: true },
            { src: 'doc.md', name: 'doc.md', exists: false, outside: true },
            { src: 'outline.note', name: 'outline.note', exists: false, outside: true },
        ]);
        const outsideWarn = (await doctorProblems(f.dir)).filter((p: any) => /outside the note's files/.test(p.message));
        expect(outsideWarn.length).toBe(3);

        // .md のファイルのカード: Clean Unused Files（doctor の orphans と同じ判定）に出ず、別の note へ移しても移動先に残る
        const m = mkNote('r2mdmv');
        const c1 = CM.parseCanvas(fs.readFileSync(m.canvasPath, 'utf8')).canvas;
        CM.addItem(c1, 'file', { x: 0, y: 400, src: 'files/notes.md', name: 'notes.md' });
        put(m.canvasPath, CM.serializeCanvas(c1));
        put(path.join(m.dir, 'files', 'notes.md'), '# 置いた md\n');
        expect((await c.ok('fractal_doctor', { noteDir: m.dir })).cleanup.orphans).toEqual([]);
        const dst = mkEmptyNote('r2mdmv-dst');
        const mv = await c.ok('fractal_tree', { noteDir: m.dir, op: 'move-to-note', item: m.id, toNoteDir: dst });
        expect(readJson(mv.absPath).items.find((it: any) => it.type === 'file').src).toBe('files/notes.md');
        expect(fs.readFileSync(path.join(dst, 'files', 'notes.md'), 'utf8')).toBe('# 置いた md\n');
        // 移動先の notes.md を孤児としてゴミ箱へ移さない（元の notes.md は移動先へ写したあと元の後始末でゴミ箱へ — spec 20261207-1323 D6）
        expect(mv.trashed || []).not.toContain(path.join(dst, 'files', 'notes.md'));
        expect(mv.trashed || []).toContain(path.join(m.dir, 'files', 'notes.md'));
        expect((await c.ok('fractal_doctor', { noteDir: dst })).cleanup.orphans).toEqual([]);
    });
});

test.describe('CLL MCP: 線に付いた端を読む（spec 20261211-1333-canvas-line-to-line — 読むのは正典 canvas-model。fractal_get は書かない）', () => {
    test('CLL-AC-1: fractal_get で線に付いた端のつながり（fromOn / toOn）と今の位置の点が返る（正典 parseCanvas と同じ — 古い点はつながりの位置に読み直す）。ファイルは書き換えない', async () => {
        const dir = mkEmptyNote('cll');
        const p = path.join(dir, 'seq.canvas');
        put(p, JSON.stringify({ version: 3, id: 'seq', title: 'シーケンス', items: [], edges: [
            { id: 'l1', fromPoint: { x: 100, y: 100 }, toPoint: { x: 100, y: 500 }, toEnd: 'none' },
            { id: 'l2', fromPoint: { x: 400, y: 100 }, toPoint: { x: 400, y: 500 }, toEnd: 'none' },
            { id: 'm', fromPoint: { x: 1, y: 1 }, toPoint: { x: 2, y: 2 }, fromOn: { edge: 'l1', t: 0.25 }, toOn: { edge: 'l2', t: 0.25 }, label: '呼ぶ' },
        ] }, null, 2) + '\n');
        const before = fs.readFileSync(p, 'utf8');
        const r = await c.ok('fractal_get', { path: p });
        expect(r).toMatchObject({ ok: true, kind: 'canvas', readOnly: false, edgeCount: 3 });
        expect(r.canvas).toEqual(CM.parseCanvas(before).canvas);
        expect(r.canvas.edges[2]).toEqual({ id: 'm', fromPoint: { x: 100, y: 200 }, toPoint: { x: 400, y: 200 }, label: '呼ぶ', fromOn: { edge: 'l1', t: 0.25 }, toOn: { edge: 'l2', t: 0.25 } });
        expect(fs.readFileSync(p, 'utf8')).toBe(before);
    });
});

test.describe('CBP MCP: 線の曲がり点を読む（spec 20261211-1925-canvas-line-bend-points D5 — 読むのは正典 canvas-model。fractal_get は書かない）', () => {
    test('CBP-AC-1: fractal_get で線の曲がり点（points）・手動（manual）・線の端に付けた端の印（end）がそのまま返り、ファイルの中だけの値（pointsEnds・つながりの x / y）は出ない。ファイルは書き換えない', async () => {
        const dir = mkEmptyNote('cbp');
        const p = path.join(dir, 'bend.canvas');
        const doc = CM.fromObject({ version: 3, id: 'bend', title: '曲がり点', items: [], edges: [
            { id: 'L', fromPoint: { x: 0, y: 0 }, toPoint: { x: 300, y: 0 }, route: 'curve', manual: true, points: [{ x: 150, y: 120 }] },
            { id: 'F', fromPoint: { x: 300, y: 0 }, fromOn: { edge: 'L', t: 1, end: true }, toPoint: { x: 300, y: 200 } },
            { id: 'A', fromPoint: { x: 0, y: 400 }, toPoint: { x: 300, y: 400 }, points: [{ x: 150, y: 500 }] },
        ] }).canvas;
        put(p, CM.serializeCanvas(doc));
        const before = fs.readFileSync(p, 'utf8');
        expect(JSON.parse(before).edges[0].pointsEnds).toBeDefined();   // ファイルには書いたときの両端
        const r = await c.ok('fractal_get', { path: p });
        expect(r).toMatchObject({ ok: true, kind: 'canvas', readOnly: false, edgeCount: 3 });
        expect(r.canvas).toEqual(CM.parseCanvas(before).canvas);
        expect(r.canvas.edges[0]).toEqual({ id: 'L', fromPoint: { x: 0, y: 0 }, toPoint: { x: 300, y: 0 }, route: 'curve', points: [{ x: 150, y: 120 }], manual: true });
        expect(r.canvas.edges[1]).toEqual({ id: 'F', fromPoint: { x: 300, y: 0 }, fromOn: { edge: 'L', t: 1, end: true }, toPoint: { x: 300, y: 200 } });
        expect(r.canvas.edges[2]).toEqual({ id: 'A', fromPoint: { x: 0, y: 400 }, toPoint: { x: 300, y: 400 }, points: [{ x: 150, y: 500 }] });
        expect(fs.readFileSync(p, 'utf8')).toBe(before);
    });
});

// spec 20261208-1235-canvas-as-attachment（2026-12-13 の改め — D1 案 B）: md・ノードが持つキャンバスのファイルの持ち物の印（top-level の
// attachment: true）。印のあるキャンバスは台帳に無いのが正しい（Fractal はツリーへ自動で足さない）— doctor も「台帳に無い」と言わない。
// 落ちることの確かめ方（2026-12-13）: agent-capability/server-src/src/doctor.ts をこの変更の前（git の HEAD）に戻して
// node agent-capability/server-src/build.mjs で作り直すと、印のあるキャンバスにも WARN が出て落ちる（戻したら作り直す）
test.describe('CAA-AC-1 MCP: キャンバスの持ち物の印', () => {
    test('CAA-AC-1: fractal_doctor は持ち物の印（attachment: true）のある台帳に無いキャンバスを「台帳に無い」と言わない（印の無いものは今までどおり WARN）。fractal_get の canvas に印がそのまま出て、読むだけ（書き換えない）', async () => {
        const m = mkNote('mark');
        const owned = path.join(m.dir, 'owned.canvas');
        // 印はテストの側で足す（Fractal が書くのと同じ形 — edges の後ろ）
        put(owned, JSON.stringify({ ...JSON.parse(CM.serializeCanvas(CM.createCanvas({ id: 'owned', title: 'md の図' }))), attachment: true }, null, 2) + '\n');
        put(path.join(m.dir, 'stray.canvas'), CM.serializeCanvas(CM.createCanvas({ id: 'stray', title: '外で作った' })));
        const unregistered = (await doctorProblems(m.dir)).filter((f: any) => /is not registered in outline\.note/.test(f.message)).map((f: any) => f.message);
        expect(unregistered).toEqual(['stray.canvas exists on disk but is not registered in outline.note']);
        const before = fs.readFileSync(owned, 'utf8');
        const r = await c.ok('fractal_get', { path: owned });
        expect(r).toMatchObject({ ok: true, kind: 'canvas', readOnly: false });
        expect(r.canvas.attachment).toBe(true);
        expect(fs.readFileSync(owned, 'utf8')).toBe(before);
    });
});
