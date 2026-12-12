/**
 * spec 20261211-1109-gantt-parent-frame — MCP（agent-capability/server-src/src/outdoc.ts）も、自動の親の日付を画面と同じ正典
 * （src/webview/outliner-model.js の OutlinerModel.serialize → GanttCore.applyAutoParents）で書き直す（L-20261027-mcp-mirror-drift）。
 *
 * GPF-AC-5 MCP で子の日付を変えて保存すると自動の親の日付も直り、MCP で読んだ .out に自動の親の日付がある:
 *   - outdoc.ts の loadOut / saveOut（MCP の書き込みが通る道）で子の日付を変えて保存 → 自動の親の印と子の最初〜最後が .out に入る。
 *     独立の親は変わらない。読み直した model（MCP が読む .out）にも親の日付がある
 *   - 本物の MCP サーバー（bundle — agent-capability/plugin/server/server.mjs = npm run compile）の fractal_modify で子を消す・
 *     日付のあるノードを日付の無いノードの下へ移す → 保存した .out の自動の親の日付が子に合う。ガントを使わない .out は変わらない
 *   - fractal_get の返り値（agent が受け取るもの）の各ノードに gantt（開始日・終了日、親は parent: auto / independent — 自動の親は
 *     子から計算した値。表のセルと同じ正典 GanttCore.parentDates）
 */
import { test, expect } from '@playwright/test';
import { spawn, ChildProcessWithoutNullStreams } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

const ROOT = path.resolve(__dirname, '../..');
const SERVER = path.join(ROOT, 'agent-capability', 'plugin', 'server', 'server.mjs');
const OUTDOC = path.join(ROOT, 'agent-capability', 'server-src', 'src', 'outdoc.ts');

let tmpRoot: string;
/** outdoc.ts そのもの（server-src は ESM の package なので、MCP の build と同じ esbuild で CommonJS に束ねて読む） */
let outdoc: { loadOut: (p: string) => any; saveOut: (doc: any) => void };
test.beforeAll(() => {
    tmpRoot = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'gantt-mcp-')));
    const file = path.join(tmpRoot, 'outdoc.cjs');
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    require('esbuild').buildSync({
        entryPoints: [OUTDOC], bundle: true, platform: 'node', format: 'cjs', target: 'node18', outfile: file, logLevel: 'silent',
        // guard.ts の createRequire(import.meta.url) を CommonJS でも動かす
        define: { 'import.meta.url': '__outdocUrl' }, banner: { js: 'var __outdocUrl = require("url").pathToFileURL(__filename).href;' },
    });
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    outdoc = require(file);
});
test.afterAll(() => { try { fs.rmSync(tmpRoot, { recursive: true, force: true }); } catch { /* ignore */ } });

type Extra = Record<string, unknown>;
function N(id: string, parentId: string | null, children: string[], text: string, extra: Extra = {}) {
    return { id, parentId, children, text, tags: [], isPage: false, pageId: null, collapsed: false, checked: null, subtext: '', images: [], filePath: null, ...extra };
}
const day = (a: string, b: string) => ({ c_s: a, c_e: b });
const COLUMNS = [
    { id: 'col_outliner', type: 'outliner', name: 'Outline', width: 300 },
    { id: 'c_s', type: 'date', name: '開始日', width: 140 },
    { id: 'c_e', type: 'date', name: '終了日', width: 140 },
];

/**
 * note（outline.note）に .out を 1 つ。p = 自動の親（印なし・日付なし — この版で初めて保存すると印と日付が入る）、q = 独立の親
 * （自分の日付 12/01–12/31）、r = 日付も子も無いノード、x = 日付のある根のノード
 */
function mkNote(name: string, withGantt = true): { dir: string; out: string } {
    const dir = fs.mkdtempSync(path.join(tmpRoot, name + '-'));
    const out = path.join(dir, 'plan.out');
    fs.writeFileSync(out, JSON.stringify({
        version: 1, title: 'Plan', rootIds: ['p', 'q', 'r', 'x'], columns: COLUMNS, viewMode: 'database',
        ...(withGantt ? { gantt: { start: 'c_s', end: 'c_e', show: true } } : {}),
        nodes: {
            p: N('p', null, ['a', 'b'], 'Phase 1'),
            a: N('a', 'p', [], 'Design', { columnValues: day('2026-12-07', '2026-12-09') }),
            b: N('b', 'p', [], 'Build', { columnValues: day('2026-12-10', '2026-12-14') }),
            q: N('q', null, ['c'], 'Phase 2 (its own dates)', { columnValues: day('2026-12-01', '2026-12-31') }),
            c: N('c', 'q', [], 'Test', { columnValues: day('2026-12-15', '2026-12-17') }),
            r: N('r', null, [], 'Empty'),
            x: N('x', null, [], 'Release', { columnValues: day('2026-12-20', '2026-12-21') }),
        },
    }, null, 2));
    fs.writeFileSync(path.join(dir, 'outline.note'), JSON.stringify({
        version: 1, rootIds: ['plan'], items: { plan: { type: 'file', id: 'plan', title: 'Plan' } },
    }, null, 2));
    return { dir, out };
}
const readJson = (p: string) => JSON.parse(fs.readFileSync(p, 'utf8'));

test('GPF-AC-5 outdoc (the path every MCP write takes): changing a child\'s dates and saving rewrites the auto parent\'s mark and dates from its children; an independent parent stays; the .out MCP reads back has the parent\'s dates', () => {
    const f = mkNote('outdoc');
    const doc = outdoc.loadOut(f.out);
    (doc.model.nodes.b as any).columnValues = day('2026-12-10', '2026-12-18');   // 子 b を 4 日延ばす
    (doc.model.nodes.c as any).columnValues = day('2027-01-05', '2027-01-08');   // 独立の親 q の子を枠の外へ
    outdoc.saveOut(doc);
    const saved = readJson(f.out);
    expect(saved.nodes.p.gantt).toEqual({ auto: true });
    expect(saved.nodes.p.columnValues).toEqual(day('2026-12-07', '2026-12-18'));
    expect(saved.nodes.q).not.toHaveProperty('gantt');
    expect(saved.nodes.q.columnValues).toEqual(day('2026-12-01', '2026-12-31'));   // 独立: 子では変わらない
    expect(saved.nodes.r).not.toHaveProperty('gantt');
    expect(saved.nodes.r).not.toHaveProperty('columnValues');
    // MCP が読む .out（読み直した model）にも自動の親の日付がある。もう一度保存しても同じ（何度回しても同じ）
    const again = outdoc.loadOut(f.out);
    expect((again.model.nodes.p as any).columnValues).toEqual(day('2026-12-07', '2026-12-18'));
    const bytes = fs.readFileSync(f.out, 'utf8');
    outdoc.saveOut(again);
    expect(fs.readFileSync(f.out, 'utf8')).toBe(bytes);
});

// ─── 本物の MCP サーバー（bundle を子プロセスで — JSON-RPC） ─────────────────────────────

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
    async init(): Promise<void> {
        await this.request('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '0' } });
        this.proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
    }
    async ok(name: string, args: object): Promise<any> {
        const r = await this.request('tools/call', { name, arguments: args });
        const text = r.error ? String(r.error.message) : (r.result.content || []).map((x: any) => x.text).join('\n');
        expect(!r.error && !r.result.isError, `${name} ${JSON.stringify(args)} → ${text}`).toBe(true);
        return JSON.parse(text);
    }
    close() { this.proc.stdin.end(); this.proc.kill(); }
}

test('GPF-AC-5 MCP server: deleting a child (fractal_modify delete) and moving a dated node under an empty one (fractal_modify move) save the auto parents\' dates from their children; an outline without Gantt columns is written as before (no marks)', async () => {
    expect(fs.existsSync(SERVER), 'plugin/server/server.mjs が無い（npm run compile か node agent-capability/server-src/build.mjs）').toBe(true);
    const c = new Client();
    try {
        await c.init();
        const f = mkNote('server');
        let got = await c.ok('fractal_get', { path: f.out });
        // fractal_get（agent が受け取るもの）にガントの日付: 自動の親 p は子から計算した値（ファイルにはまだ無い — 保存の前でも）、独立の
        // 親 q は自分の日付、葉は自分の値。日付も状態も無いノードには付けない（レビュー 2026-12-11 — 前は列の値を返していなかった）
        const view = (nodes: any[], id: string): any => {
            for (const v of nodes) { if (v.id === id) { return v; } const r = view(v.children || [], id); if (r) { return r; } }
            return null;
        };
        expect(view(got.nodes, 'p').gantt).toEqual({ start: '2026-12-07', end: '2026-12-14', parent: 'auto' });
        expect(view(got.nodes, 'q').gantt).toEqual({ start: '2026-12-01', end: '2026-12-31', parent: 'independent' });
        expect(view(got.nodes, 'a').gantt).toEqual({ start: '2026-12-07', end: '2026-12-09' });
        expect(view(got.nodes, 'r')).not.toHaveProperty('gantt');
        // b（12/10–12/14）を消す → p は a だけ（12/07–12/09）
        await c.ok('fractal_modify', { note: f.out, target: 'b', op: 'delete', expectedHash: got.contentHash });
        let saved = readJson(f.out);
        expect(saved.nodes.p.gantt).toEqual({ auto: true });
        expect(saved.nodes.p.columnValues).toEqual(day('2026-12-07', '2026-12-09'));
        expect(saved.nodes.q.columnValues).toEqual(day('2026-12-01', '2026-12-31'));
        // 日付のある x を日付の無い r の下へ → r は自動の親になり、x の日付が入る（MCP で読んだ .out に親の日付がある）
        got = await c.ok('fractal_get', { path: f.out });
        await c.ok('fractal_modify', { note: f.out, target: 'x', op: 'move', moveTo: 'r', expectedHash: got.contentHash });
        saved = readJson(f.out);
        expect(saved.nodes.r.gantt).toEqual({ auto: true });
        expect(saved.nodes.r.columnValues).toEqual(day('2026-12-20', '2026-12-21'));
        // 自動の親 p の最後の子 a を消す → p は子がいなくなり、印を外して最後の日付を自分の日付にする
        got = await c.ok('fractal_get', { path: f.out });
        await c.ok('fractal_modify', { note: f.out, target: 'a', op: 'delete', expectedHash: got.contentHash });
        saved = readJson(f.out);
        expect(saved.nodes.p).not.toHaveProperty('gantt');
        expect(saved.nodes.p.columnValues).toEqual(day('2026-12-07', '2026-12-09'));
        // ガントの列を割り当てていない .out: 親があっても印・日付を書かない（今までと同じ形）
        const plain = mkNote('plain', false);
        got = await c.ok('fractal_get', { path: plain.out });
        expect(view(got.nodes, 'p')).not.toHaveProperty('gantt');   // ガントの列を割り当てていない .out には付けない
        expect(view(got.nodes, 'a')).not.toHaveProperty('gantt');
        await c.ok('fractal_modify', { note: plain.out, target: 'x', op: 'move', moveTo: 'r', expectedHash: got.contentHash });
        const ps = readJson(plain.out);
        expect(ps.nodes.p).not.toHaveProperty('gantt');
        expect(ps.nodes.p).not.toHaveProperty('columnValues');
        expect(ps.nodes.r).not.toHaveProperty('gantt');
        expect(ps).not.toHaveProperty('gantt');
    } finally {
        c.close();
    }
});
