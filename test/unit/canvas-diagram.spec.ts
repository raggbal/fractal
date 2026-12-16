/**
 * canvas-diagram.spec.ts — AI がキャンバスに綺麗な図を描く（spec 20261215-2337-canvas-diagram / ADR-0023 — fractal_diagram）
 *
 * - DGM-AC-1: diagram — 7 つの図の種類で 0・1・200 ノード・循環・3 段の入れ子・長い文字・日本語と英語・線のラベルを並べると check の問題 0・格子に乗る・
 *   同じ入力なら同じ出力。今の item があれば重ならない所に置く・ロック / 非表示のレイヤーは fractal_canvas と同じ。出来た中身は fractal_canvas で同じ
 *   ものを作ったのと同じ形（version・欄）。ノードのアイコン（探す語・{ library, path } — 1 つに決まらなければ書かずに候補）。文字の箱の見積もりは本物の
 *   画面（test/html/standalone-canvas.html — canvas-render.js の shapeGeometry・canvas.css の字の大きさ）と同じ値・字の幅は画面より広め
 * - DGM-AC-2: tidy（線でつながっていない item・フレームの中の item も）で並べ直す・揃える（時間の流れの図は断る）。check がわざと崩した図の重なり・
 *   はみ出し・線の交差・item を横切る線・遠回りの線・格子からのずれ・小さすぎる文字を全部返す（非表示のレイヤーのものは数えない・見たものが無ければ
 *   ok にしない・フレームの中身は正典 itemsInRect）
 * - DGM-AC-3: preview の tool の口 — PNG を MCP の image（image/png・base64）で、width・height・scale・rect・warnings を文字で返す（キャンバス全体・frame・
 *   rect・maxSide・空のキャンバス・断る引数）。絵の文字の幅・折り返しは並べる側と同じ正典 canvas-text-metrics（絵の中身の細かい確かめは
 *   canvas-diagram-preview.spec.ts）
 * - DGM-AC-4: icons / place-icon — アイコン集（spec 20261216-0347-icon-library-manager で置き場 ~/.fractal/icon-libraries.json に。置き場がまだ無ければ
 *   前の設定 — VS Code の settings.json・デスクトップ版の設定 — JSONC — から 1 回だけ移す）から画面と同じ探し方で探して置く（同じ名前は使い回す）。
 *   集が無い・読めない・設定が無いときはわけを返す。ここの試験は設定を書いたら一時の HOME の置き場を消す（writeSettings — 次の呼び出しで移る）
 * - DGM-AC-5 TC-PERF-01: 200 ノードの図を 2 秒以内に並べる。並べる部品（ELK）は別のスレッド（ほかの tool はすぐ返る）・時間の上限で止める
 * - DGM-AC-6: ELK のライセンスの写しが plugin にある・ELK は MCP の bundle にだけ入る・skill の手引き（図の種類ごとの作り方・見た目の決まり・手順・悪い例）
 * - DGM-AC-8（ユーザー依頼 2026-12-16）: グループのアイコンフレーム — ノードが集のアイコンを使う図のグループは、置き場の全部の集から名前で角の
 *   アイコン（正典 matchGroupIcon — 会社の名前・単数と複数・略語・日本語の別名・いくつか当たればノードのアイコンの集が先）・group.icon を渡せば
 *   それ・false は付けない・直角・実線・アイコンのいちばん多い色（画面と同じ数え方 — canvas-model.js）。中身は角のアイコンに重ならない（ELK の
 *   グループ・カードの列・tidy・外枠がアイコンフレームの tidy）。AWS・Azure の集。説明（tool・skill）
 *
 * bundle（agent-capability/plugin/server/server.mjs = npm run compile / node agent-capability/server-src/build.mjs）を子プロセスで起動し、改行区切りの
 * JSON-RPC で話す（canvas-mcp-write.spec.ts と同じ — 本物の bundle を通す）。設定のファイルは HOME を一時フォルダにして置く（本物の設定は読まない）。
 * 落ちることの確かめ方（2026-12-16）: canvas-diagram.js の格子合わせ（planFromElk の snap）を外す → 「格子に乗る」が落ちる。check の各判定を 1 つずつ
 * 外す → DGM-AC-2 の「全部返す」が落ちる。resolveCanvasIcon の 1 つに絞る（iconExactMatch）を外す → アイコンの「1 つに決まる」が落ちる。
 * server.mjs の fractal_diagram の image を返す所を外す → DGM-AC-3 の「preview は図の PNG を MCP の image で」が落ちる。canvas-svg-render.js の
 * 折り返しを main の写し（tokensOf・splitLong — 字の幅だけ正典）に戻す → DGM-AC-3 の「並べる側と同じ見積もり」が落ちる（"API Gateway（REST）→ Lambda"
 * など）。canvas-text-metrics の語の途中のハイフンの後で折る所を外す → DGM-AC-1 の文字の箱の試験（"1.2.3-beta" の行の数 ≥ 画面）が落ちる。
 * 2026-12-16 の見直し（fractal_diagram を足した後の 2 回目）で足した試験も、直しを 1 つずつ外して bundle を作り直すと落ちる: 文字を外に描く形の大きさ（fitShape）・書く直前の
 * 読み直し（writeCanvasIfUnchanged）・tidy の並べ直している間の変更・並べる時間の上限・マインドマップの 1 回の幅優先・tidy の時間の流れの断りと端が点の線・
 * フレームの名前の 1 行（oneLine）・設定の JSONC（行と列だけ・profile・Remote）・グループの線の枠への付け直し・構成図の並べ方の比べ・グループ → 中の
 * ノードの口と縦向きの引き直し・線のラベルとフレームの名前の重なり・生存線の上限の手前の断り・画素の多い画像・check の ok・記号の幅の表・dryRun の
 * アイコンの使い回し・アイコンを並べた後に写す・op ごとの引数・id の頭の __・集の名前と path・いちばん短い名前・増えた id を数だけ・フレームの中身の正典・
 * 辺に沿って分ける口・ひし形の 2 行（語の切れ目の無い短い問いは 1 行）・ER の区画・自分へのメッセージの箱・非同期の矢じり・アイコンの名前の折り返し
 */
import { test, expect, Page } from '@playwright/test';
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as zlib from 'zlib';
import { McpTestClient, MCP_SERVER } from '../utils/mcp-client';
import { listCanvasIconLibraries, matchGroupIcon, searchCanvasIcons } from '../../src/shared/canvas-icon-libraries';

// eslint-disable-next-line @typescript-eslint/no-var-requires
const CM = require('../../src/shared/canvas-model.js');
// eslint-disable-next-line @typescript-eslint/no-var-requires
const TM = require('../../src/shared/canvas-text-metrics.js');
// eslint-disable-next-line @typescript-eslint/no-var-requires
const CHK = require('../../src/shared/canvas-diagram-check.js');
// eslint-disable-next-line @typescript-eslint/no-var-requires
const SR = require('../../src/shared/canvas-svg-render.js');
// eslint-disable-next-line @typescript-eslint/no-var-requires
const ST = require('../../src/shared/canvas-diagram-style.js');
// eslint-disable-next-line @typescript-eslint/no-var-requires
const DGM = require('../../src/shared/canvas-diagram.js');
const ROOT = path.resolve(__dirname, '../..');

let tmpRoot: string;
let trashDir: string;
let home: string;
test.beforeAll(() => {
    tmpRoot = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'canvas-dgm-')));
    trashDir = path.join(tmpRoot, '_trash');
    home = path.join(tmpRoot, 'home');
    fs.mkdirSync(home, { recursive: true });
});
test.afterAll(() => {
    try { fs.rmSync(tmpRoot, { recursive: true, force: true }); } catch { /* ignore */ }
});

let c: McpTestClient;
test.beforeEach(async () => {
    expect(fs.existsSync(MCP_SERVER), 'plugin/server/server.mjs が無い（npm run compile か node agent-capability/server-src/build.mjs）').toBe(true);
    c = new McpTestClient({ FRACTAL_TRASH_DIR: trashDir, HOME: home, APPDATA: path.join(home, 'AppData', 'Roaming'), XDG_CONFIG_HOME: path.join(home, '.config') });
    await c.init();
});
test.afterEach(() => c.close());

async function ok(name: string, args: object): Promise<any> {
    const r = await c.call(name, args);
    expect(r.isError, `${name} ${JSON.stringify(args).slice(0, 300)} → ${r.text.slice(0, 2000)}`).toBe(false);
    return r.json;
}
async function fail(name: string, args: object): Promise<any> {
    const r = await c.call(name, args);
    expect(r.isError, `${name} は失敗するはず → ${r.text.slice(0, 600)}`).toBe(true);
    return r.json?.error ?? { message: r.text };
}
const dgm = (args: object) => ok('fractal_diagram', args);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** 戻る線の多い密な図（並べるのに数秒かかる — 書き込みが重なる・時間の上限の試験） */
function denseSpec(n: number, m: number): any {
    const nodes: any[] = [], edges: any[] = [];
    for (let i = 0; i < n; i++) { nodes.push({ id: 'n' + i, label: 'Node ' + i }); }
    let s = 1;
    while (edges.length < m) { s = (s * 16807) % 2147483647; const a = s % n; s = (s * 16807) % 2147483647; const b = s % n; if (a !== b) { edges.push({ from: 'n' + a, to: 'n' + b }); } }
    return { kind: 'flow', nodes, edges };
}
/** 画面の保存の代わり: キャンバスに付箋を 1 つ足して書く */
function externalEdit(p: string, id: string): void {
    const doc = readDoc(p);
    doc.items.push({ id, type: 'sticky', x: -800, y: -800, w: 160, h: 96, text: '画面で足した付箋', color: 'yellow' });
    fs.writeFileSync(p, CM.serializeCanvas(doc));
}
/** 環境を変えた MCP の bundle（試験の間だけ — 時間の上限・書く直前に待つ） */
async function withClient<T>(env: Record<string, string>, fn: (cl: McpTestClient) => Promise<T>): Promise<T> {
    const cl = new McpTestClient({ FRACTAL_TRASH_DIR: trashDir, HOME: home, APPDATA: path.join(home, 'AppData', 'Roaming'), XDG_CONFIG_HOME: path.join(home, '.config'), ...env });
    await cl.init();
    try { return await fn(cl); } finally { cl.close(); }
}
/** 画素の多い・ファイルの小さな PNG（1bit の灰色・全部 0） */
function bigBlankPng(w: number, h: number): Buffer {
    const crcTable = new Int32Array(256).map((_, n) => { let c = n; for (let k = 0; k < 8; k++) { c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; } return c; });
    const crc = (b: Buffer) => { let c = -1; for (const x of b) { c = crcTable[(c ^ x) & 0xff] ^ (c >>> 8); } return (c ^ -1) >>> 0; };
    const chunk = (t: string, d: Buffer) => { const len = Buffer.alloc(4); len.writeUInt32BE(d.length); const td = Buffer.concat([Buffer.from(t), d]); const cc = Buffer.alloc(4); cc.writeUInt32BE(crc(td)); return Buffer.concat([len, td, cc]); };
    const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 1; ihdr[9] = 0;
    const raw = Buffer.alloc(h * (1 + Math.ceil(w / 8)));
    return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0))]);
}
/** 見直しの見本（2026-12-16）: 入れ子のグループをまたぐ線の多い 18 ノードの構成図 */
const ARCH_BIG: any = {"kind": "architecture", "name": "EC サイトの構成（本番）", "groups": [{"id": "aws", "label": "AWS Cloud（ap-northeast-1）"}, {"id": "vpc", "label": "VPC 10.0.0.0/16", "parent": "aws"}, {"id": "pub", "label": "Public subnet", "parent": "vpc"}, {"id": "app", "label": "Private subnet（アプリ）", "parent": "vpc"}, {"id": "data", "label": "Private subnet（データ）", "parent": "vpc"}, {"id": "ops", "label": "運用・監視", "parent": "aws"}], "nodes": [{"id": "user", "label": "利用者（ブラウザ・スマホアプリ）", "type": "user"}, {"id": "admin", "label": "社内の運用担当", "type": "user"}, {"id": "pay", "label": "外部の決済サービス（Stripe）", "type": "external"}, {"id": "r53", "label": "Route 53", "group": "aws"}, {"id": "cf", "label": "CloudFront（静的ファイルと API のキャッシュ）", "group": "aws"}, {"id": "waf", "label": "AWS WAF", "group": "aws"}, {"id": "s3", "label": "S3（画像・静的ファイル）", "type": "storage", "group": "aws"}, {"id": "alb", "label": "Application Load Balancer", "group": "pub"}, {"id": "nat", "label": "NAT Gateway", "group": "pub"}, {"id": "web", "label": "Web API（ECS Fargate）", "group": "app"}, {"id": "worker", "label": "注文処理ワーカー（ECS Fargate）", "group": "app"}, {"id": "batch", "label": "夜間バッチ（集計・請求書の作成）", "group": "app"}, {"id": "sqs", "label": "注文キュー（SQS）", "type": "queue", "group": "aws"}, {"id": "aurora", "label": "Aurora PostgreSQL（注文・在庫）", "type": "database", "group": "data"}, {"id": "redis", "label": "ElastiCache Redis（セッション）", "type": "database", "group": "data"}, {"id": "os", "label": "OpenSearch（商品検索）", "type": "database", "group": "data"}, {"id": "cw", "label": "CloudWatch（ログ・メトリクス・アラーム）", "group": "ops"}, {"id": "sns", "label": "SNS（障害の通知）", "group": "ops"}], "edges": [{"from": "user", "to": "r53", "label": "DNS"}, {"from": "user", "to": "cf", "label": "HTTPS"}, {"from": "cf", "to": "waf"}, {"from": "waf", "to": "alb"}, {"from": "cf", "to": "s3", "label": "静的"}, {"from": "alb", "to": "web"}, {"from": "web", "to": "aurora", "label": "SQL"}, {"from": "web", "to": "redis"}, {"from": "web", "to": "os", "label": "検索"}, {"from": "web", "to": "sqs", "type": "async", "label": "注文"}, {"from": "sqs", "to": "worker", "type": "async"}, {"from": "worker", "to": "aurora"}, {"from": "worker", "to": "nat"}, {"from": "nat", "to": "pay", "label": "決済 API"}, {"from": "batch", "to": "aurora"}, {"from": "batch", "to": "s3", "label": "請求書 PDF"}, {"from": "web", "to": "cw"}, {"from": "worker", "to": "cw"}, {"from": "cw", "to": "sns", "label": "アラーム"}, {"from": "sns", "to": "admin", "label": "メール"}, {"from": "admin", "to": "cw", "label": "確認"}]};

// ─── fixture ─────────────────────────────────────────

function put(p: string, content: string | Buffer): void {
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, content);
}
const hashOf = (p: string) => crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex').slice(0, 16);
const readDoc = (p: string) => CM.parseCanvas(fs.readFileSync(p, 'utf8'), { id: path.basename(p, '.canvas') }).canvas;

/** note（outline.note）とキャンバス 1 枚（台帳に登録）。raw = キャンバスの中身（省けば空） */
function mkNote(name: string, raw?: object): { dir: string; canvasPath: string } {
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(tmpRoot, name + '-')));
    const id = 'board';
    const canvasPath = path.join(dir, `${id}.canvas`);
    const doc = raw ? CM.fromObject({ version: 1, id, title: 'ボード', items: [], edges: [], ...raw }, { id }).canvas : CM.createCanvas({ id, title: 'ボード' });
    put(canvasPath, CM.serializeCanvas(doc));
    put(path.join(dir, 'outline.note'), JSON.stringify({ version: 1, noteTitle: name, rootIds: [id], items: { [id]: { type: 'file', id, title: 'ボード', ext: 'canvas' } } }, null, 2));
    return { dir, canvasPath };
}

/** 中身の id を出てきた順の名前にそろえる（新しく作ったものの id は乱数 — 形だけを比べる） */
function norm(doc: any): any {
    const map = new Map<string, string>();
    const add = (id: unknown, p: string) => { if (typeof id === 'string' && !map.has(id)) { map.set(id, `${p}${map.size}`); } };
    (Array.isArray(doc.layers) ? doc.layers : []).forEach((l: any) => add(l && l.id, 'L'));
    (doc.items || []).forEach((it: any) => add(it && it.id, 'I'));
    (doc.edges || []).forEach((e: any) => add(e && e.id, 'E'));
    const walk = (v: any): any => {
        if (typeof v === 'string') { return map.get(v) ?? v; }
        if (Array.isArray(v)) { return v.map(walk); }
        if (v && typeof v === 'object') { const o: any = {}; for (const [k, x] of Object.entries(v)) { o[k] = walk(x); } return o; }
        return v;
    };
    const o = walk(doc);
    delete o.id; delete o.title;
    return o;
}

/** item が格子（8px）に乗っているか（実行中の箱の x は生存線で決まる・画像の大きさは元の縦横比 — check の off-grid と同じ決まり） */
function offGrid(doc: any): string[] {
    const bad: string[] = [];
    const g = (v: number) => Math.abs(v / 8 - Math.round(v / 8)) > 1e-6;
    for (const it of doc.items) {
        const act = CM.isActivation(it) && CM.activationLifeline(doc, it);
        if ((!act && g(it.x)) || g(it.y)) { bad.push(`${it.id} x=${it.x} y=${it.y}`); }
        if (['sticky', 'text', 'shape', 'frame'].includes(it.type) && (g(it.w) || g(it.h))) { bad.push(`${it.id} w=${it.w} h=${it.h}`); }
    }
    return bad;
}

// ─── 図の入力 ─────────────────────────────────────────

const JA = ['注文を受ける', '在庫を確かめる', '決済する', '発送の手配', 'お客様に知らせる', '請求書を作る', 'ログを残す', '承認を待つ'];
const EN = ['Receive order', 'Check stock', 'Charge card', 'Ship', 'Notify customer', 'Create invoice', 'Write log', 'Wait for approval'];
const lab = (i: number) => (i % 2 ? JA[i % JA.length] : EN[i % EN.length]) + ' ' + i;

/**
 * 種類 kind・ノードの数 n の入力（交わらずに描ける形 — 木・鎖）。構成図は 3 段の入れ子のグループのそれぞれに木があり、外のグループの木から中の
 * グループの木の根へ 1 本ずつ（ふつうの構成図の形 — グループをまたぐ線は少ない）
 */
function gen(kind: string, n: number): any {
    if (kind === 'architecture') { return genArchitecture(n); }
    const nodes: any[] = [], edges: any[] = [], groups: any[] = [];
    if (kind === 'architecture' && n > 0) {
        groups.push({ id: 'g0', label: 'Cloud' }, { id: 'g1', label: 'VPC', parent: 'g0' }, { id: 'g2', label: 'Private subnet', parent: 'g1' });
    }
    if (kind === 'cards' && n >= 10) { groups.push({ id: 'c0', label: 'To do' }, { id: 'c1', label: 'Doing' }, { id: 'c2', label: 'Done' }); }
    for (let i = 0; i < n; i++) {
        const nd: any = { id: 'n' + i, label: lab(i) };
        if (kind === 'flow' && i % 5 === 3) { nd.type = 'decision'; }
        if (kind === 'flow' && i === 0) { nd.type = 'start'; }
        if (kind === 'architecture' && n > 0) { nd.group = ['g0', 'g1', 'g2'][Math.min(2, Math.floor((i * 3) / Math.max(1, n)))]; if (i % 7 === 6) { nd.type = 'database'; } }
        if (kind === 'class') { nd.attributes = ['+ id: UUID', '- name: string']; nd.operations = i % 2 ? ['+ save(): void'] : []; }
        if (kind === 'er') { nd.attributes = ['PK id', 'name']; }
        if (kind === 'timeline') { nd.date = `2026-${String((i % 12) + 1).padStart(2, '0')}`; }
        if (kind === 'cards' && groups.length) { nd.group = groups[i % 3].id; }
        nodes.push(nd);
        if (i > 0) {
            const parent = kind === 'tree' || kind === 'mindmap' || kind === 'class' ? Math.floor((i - 1) / 3) : Math.floor((i - 1) / 2);
            if (kind === 'tree' || kind === 'mindmap') { nd.parent = 'n' + parent; }
            else if (kind === 'class') { edges.push({ from: 'n' + i, to: 'n' + parent, type: 'inherit' }); }
            else if (kind === 'sequence') { edges.push({ from: 'n' + (i - 1), to: 'n' + i, label: 'call ' + i }); }
            else if (kind === 'flow' || kind === 'architecture' || kind === 'er') { edges.push({ from: 'n' + parent, to: 'n' + i, ...(i % 4 === 0 ? { label: i % 8 ? 'はい' : 'no' } : {}) }); }
        }
    }
    return { kind, name: `${kind} ${n}`, nodes, edges, groups };
}

function genArchitecture(n: number): any {
    const groups = n > 0 ? [{ id: 'g0', label: 'Cloud' }, { id: 'g1', label: 'VPC', parent: 'g0' }, { id: 'g2', label: 'Private subnet', parent: 'g1' }] : [];
    const nodes: any[] = [], edges: any[] = [];
    const per = Math.ceil(n / 3);
    for (let i = 0; i < n; i++) {
        const gi = Math.min(2, Math.floor(i / per)), base = gi * per, local = i - base;
        const nd: any = { id: 'n' + i, label: lab(i), group: 'g' + gi };
        if (i % 7 === 6) { nd.type = 'database'; }
        nodes.push(nd);
        if (local > 0) { edges.push({ from: 'n' + (base + Math.floor((local - 1) / 2)), to: 'n' + i, ...(i % 5 === 0 ? { label: 'HTTPS' } : {}) }); }
        else if (gi > 0) { edges.push({ from: 'n' + (base - per), to: 'n' + i, type: 'async' }); }
    }
    return { kind: 'architecture', name: `architecture ${n}`, nodes, edges, groups };
}

const KINDS = ['flow', 'architecture', 'tree', 'mindmap', 'sequence', 'timeline', 'cards', 'class', 'er'];

test.describe('DGM-AC-1: diagram', () => {
    test('DGM-AC-1: 7 つの図の種類（とその別名）で 0・1・200 ノードを並べると、check の問題 0・格子に乗る・同じ入力なら同じ出力', async () => {
        test.setTimeout(240000);
        for (const kind of KINDS) {
            for (const n of [0, 1, 200]) {
                const spec = gen(kind, n);
                const a = mkNote(`k-${kind}-${n}-a`), b = mkNote(`k-${kind}-${n}-b`);
                const ra = await dgm({ op: 'diagram', path: a.canvasPath, expectedHash: hashOf(a.canvasPath), ...spec });
                const rb = await dgm({ op: 'diagram', path: b.canvasPath, expectedHash: hashOf(b.canvasPath), ...spec });
                const da = readDoc(a.canvasPath), db = readDoc(b.canvasPath);
                expect(ra.check.total, `${kind} ${n}: ${JSON.stringify(ra.check.issues.slice(0, 5))}`).toBe(0);
                // 本物の中身を確かめ直す（返り値でなくファイル — 全体の check）
                const whole = CHK.checkCanvas(da, {});
                expect(whole.total, `${kind} ${n} 全体: ${JSON.stringify(whole.issues.slice(0, 5))}`).toBe(0);
                expect(offGrid(da), `${kind} ${n}`).toEqual([]);
                expect(norm(da), `${kind} ${n}: 同じ入力なら同じ出力`).toEqual(norm(db));
                expect(Object.keys(ra.ids).length).toBe(n);
                expect(CM.findItem(da, ra.diagram.frame).type).toBe('frame');
                expect(CM.findItem(da, ra.diagram.frame).text).toBe(spec.name);
                if (n === 200) { expect(da.items.length).toBeGreaterThanOrEqual(201); }
            }
        }
    });

    test('DGM-AC-1: 循環のある流れ図・3 段の入れ子のグループ・長い文字・日本語と英語・線のラベルでも check の問題 0（中身は格子に乗り、グループの入れ子はフレームの入れ子）', async () => {
        test.setTimeout(60000);
        const long = 'これはとても長い説明の文で、ノードの最大の幅を超えるので折り返して高さが増えます。An extraordinarilylongwordwithoutanyspaces must also wrap.';
        const cases: any[] = [
            {
                kind: 'flow', name: '循環', nodes: [{ id: 's', label: 'Start', type: 'start' }, { id: 'a', label: '入力を受け取る' }, { id: 'q', label: '正しい？', type: 'decision' },
                    { id: 'f', label: 'Fix the input' }, { id: 'e', label: '終わり', type: 'end' }],
                edges: [{ from: 's', to: 'a' }, { from: 'a', to: 'q' }, { from: 'q', to: 'e', label: 'はい' }, { from: 'q', to: 'f', label: 'いいえ' }, { from: 'f', to: 'a', label: 'retry' }],
            },
            {
                kind: 'architecture', name: '入れ子', groups: [{ id: 'cloud', label: 'AWS Cloud' }, { id: 'vpc', label: 'VPC', parent: 'cloud' }, { id: 'sub', label: 'Private subnet', parent: 'vpc' }],
                nodes: [{ id: 'u', label: '利用者', type: 'user' }, { id: 'cdn', label: 'CloudFront', group: 'cloud' }, { id: 'alb', label: 'ALB', group: 'vpc' },
                    { id: 'app', label: 'App サーバー', group: 'sub' }, { id: 'db', label: 'Aurora', type: 'database', group: 'sub' }, { id: 'ext', label: '外部 API', type: 'external' }],
                edges: [{ from: 'u', to: 'cdn', label: 'HTTPS' }, { from: 'cdn', to: 'alb' }, { from: 'alb', to: 'app' }, { from: 'app', to: 'db', label: 'SQL' }, { from: 'app', to: 'ext', type: 'async' }],
            },
            { kind: 'flow', name: '長い文字', nodes: [{ id: 'a', label: long }, { id: 'b', label: 'short' }, { id: 'c', label: long + long }], edges: [{ from: 'a', to: 'b', label: '次へ (next step)' }, { from: 'b', to: 'c' }] },
            { kind: 'class', name: 'Mixed 日本語', nodes: [{ id: 'a', label: '注文 Order', attributes: ['+ 合計: Money', '- items: OrderItem[]'], operations: ['+ cancel(): void'] }, { id: 'b', label: 'OrderItem', attributes: ['数量 quantity: int'] }], edges: [{ from: 'a', to: 'b', type: 'compose', label: '1..*' }] },
            { kind: 'sequence', name: 'ラベル', nodes: [{ id: 'a', label: 'Browser' }, { id: 'b', label: 'API サーバー' }, { id: 'c', label: 'DB' }], edges: [{ from: 'a', to: 'b', label: 'POST /orders (JSON)' }, { from: 'b', to: 'c', label: 'INSERT', type: 'call' }, { from: 'c', to: 'b', label: 'ok', type: 'return' }, { from: 'b', to: 'b', label: '在庫を引き当てる', type: 'self' }, { from: 'b', to: 'a', label: '201 Created', type: 'return' }] },
            { kind: 'mindmap', name: 'マインドマップ', nodes: [{ id: 'r', label: '中心のテーマ' }, ...['A', 'B', 'C', 'D', 'E'].map((x, i) => ({ id: x, label: `枝 ${x} — branch`, parent: 'r' })), { id: 'a1', label: long, parent: 'A' }] },
            { kind: 'timeline', name: '時間', direction: 'down', nodes: [{ id: 'a', label: '企画', date: '2026-01' }, { id: 'b', label: long, date: '2026-04', type: 'milestone' }, { id: 'c', label: '公開', date: '2026-12' }] },
        ];
        for (const spec of cases) {
            for (const style of ['standard', 'soft', 'mono']) {
                const n = mkNote(`case-${spec.name}-${style}`);
                const r = await dgm({ op: 'diagram', path: n.canvasPath, style, ...spec });
                expect(r.check.total, `${spec.name} ${style}: ${JSON.stringify(r.check.issues.slice(0, 5))}`).toBe(0);
                const d = readDoc(n.canvasPath);
                expect(offGrid(d), spec.name).toEqual([]);
                if (spec.kind === 'architecture') {
                    // 入れ子: cloud ⊃ vpc ⊃ sub ⊃ app・db（フレームの箱の入れ子 — 画面で中身が一緒に動く）
                    const box = (id: string) => CM.findItem(d, id);
                    const inside = (o: any, i: any) => i.x >= o.x && i.y >= o.y && i.x + i.w <= o.x + o.w && i.y + i.h <= o.y + o.h;
                    expect(inside(box(r.groups.cloud), box(r.groups.vpc))).toBe(true);
                    expect(inside(box(r.groups.vpc), box(r.groups.sub))).toBe(true);
                    expect(inside(box(r.groups.sub), box(r.ids.app))).toBe(true);
                    expect(inside(box(r.groups.sub), box(r.ids.db))).toBe(true);
                    expect(inside(box(r.diagram.frame), box(r.groups.cloud))).toBe(true);
                    expect(CM.movingItemIds(d, [r.groups.vpc])).toEqual(expect.arrayContaining([r.groups.sub, r.ids.app, r.ids.db, r.ids.alb]));
                }
            }
        }
    });

    test('DGM-AC-1: 今の item があるキャンバスに置くと、重ならない空いた所（名前の帯も）に置く。x・y を渡せばそこ。create（ツリー・md）にも描ける・dryRun は書かない・古い contentHash は CONFLICT', async () => {
        const n = mkNote('free', {
            items: [
                { id: 's1', type: 'sticky', x: 0, y: 0, w: 160, h: 120, text: '前からある付箋' },
                { id: 'f1', type: 'frame', x: 600, y: -200, w: 304, h: 200, text: '前からあるフレーム' },
                { id: 's2', type: 'sticky', x: 640, y: -160, w: 160, h: 96, text: 'フレームの中' },
            ],
        });
        const before = fs.readFileSync(n.canvasPath, 'utf8');
        const dry = await dgm({ op: 'diagram', path: n.canvasPath, dryRun: true, ...gen('flow', 5) });
        expect(dry.dryRun).toBe(true);
        expect(dry.contentHash).toBeUndefined();
        expect(fs.readFileSync(n.canvasPath, 'utf8')).toBe(before);
        const r = await dgm({ op: 'diagram', path: n.canvasPath, expectedHash: hashOf(n.canvasPath), ...gen('flow', 5) });
        const d = readDoc(n.canvasPath);
        const fr = CM.findItem(d, r.diagram.frame);
        for (const id of ['s1', 'f1', 's2']) {
            const o = CM.findItem(d, id);
            const hit = fr.x < o.x + o.w && o.x < fr.x + fr.w && fr.y - 24 < o.y + o.h && o.y - 24 < fr.y + fr.h;
            expect(hit, `${id} と重ならない`).toBe(false);
        }
        const whole = CHK.checkCanvas(d, {});
        expect(whole.total, JSON.stringify(whole.issues)).toBe(0);
        // 古い contentHash
        const err = await fail('fractal_diagram', { op: 'diagram', path: n.canvasPath, expectedHash: hashOf(n.canvasPath).replace(/^./, (ch) => (ch === '0' ? '1' : '0')), ...gen('flow', 2) });
        expect(err.code).toBe('CONFLICT');
        // x・y を渡す
        const r2 = await dgm({ op: 'diagram', path: n.canvasPath, x: -2000, y: 1000, ...gen('tree', 3) });
        const f2 = CM.findItem(readDoc(n.canvasPath), r2.diagram.frame);
        expect([f2.x, f2.y]).toEqual([-2000, 1000]);
        // create: tree（新しいキャンバスをツリーに）・md（md に [[題]](x.canvas)）
        const md = path.join(n.dir, 'doc.md');
        put(md, '# ドキュメント\n\n## 図\n');
        const rt = await dgm({ op: 'diagram', create: 'tree', noteDir: n.dir, title: '構成', ...gen('architecture', 6) });
        expect(rt.canvasCreated.kind).toBe('tree');
        expect(rt.check.total).toBe(0);
        const rm = await dgm({ op: 'diagram', create: 'md', md, heading: '図', expectedHash: hashOf(md), ...gen('flow', 3) });
        expect(rm.canvasCreated.kind).toBe('md');
        expect(fs.readFileSync(md, 'utf8')).toContain(rm.canvasCreated.link);
        // 引数の綴りの違い・知らない種類は INVALID（何も書かない）
        const h = hashOf(n.canvasPath);
        expect((await fail('fractal_diagram', { op: 'diagram', path: n.canvasPath, kind: 'flowchart', nodes: [] })).message).toMatch(/kind|flow/);
        expect((await fail('fractal_diagram', { op: 'diagram', path: n.canvasPath, kind: 'flow', nodes: [{ id: 'a', type: 'dicision' }] })).code).toBe('INVALID');
        expect((await fail('fractal_diagram', { op: 'diagram', path: n.canvasPath, kind: 'flow', nodes: [{ id: 'a' }], edges: [{ from: 'a', to: 'zz' }] })).code).toBe('INVALID');
        expect((await fail('fractal_diagram', { op: 'diagram', path: n.canvasPath, kind: 'flow', nodes: [], dryrun: true })).message).toMatch(/dryrun|Unrecognized|unrecognized/);
        expect(hashOf(n.canvasPath)).toBe(h);
    });

    test('DGM-AC-1: 新しい item のレイヤーは fractal_canvas と同じ決め方（今のレイヤー — 表示でロックの無いいちばん手前・layer を渡せばそのレイヤー）', async () => {
        const layers = [
            { id: 'Lb', name: 'Base', visible: true, locked: false },
            { id: 'Lm', name: 'Mid', visible: true, locked: false },
            { id: 'Lt', name: 'Top', visible: true, locked: true },
            { id: 'Lh', name: 'Hidden', visible: false, locked: false },
        ];
        const raw = { version: 2, items: [{ id: 'x1', type: 'sticky', x: 0, y: 0, w: 160, h: 120, text: 'x', layer: 'Lt' }], edges: [], layers };
        for (const layer of [undefined, 'Lb', 'Lt']) {
            const a = mkNote('layer-d', raw), b = mkNote('layer-c', raw);
            const r = await dgm({ op: 'diagram', path: a.canvasPath, ...(layer !== undefined ? { layer } : {}), ...gen('flow', 2) });
            await ok('fractal_canvas', { path: b.canvasPath, ops: [{ op: 'add', type: 'sticky', x: 0, y: 500, text: 'probe', ...(layer !== undefined ? { layer } : {}) }] });
            const da = readDoc(a.canvasPath), db = readDoc(b.canvasPath);
            const want = db.items.find((it: any) => it.text === 'probe').layer;
            const got = da.items.filter((it: any) => it.id !== 'x1').map((it: any) => it.layer);
            expect(new Set(got), `layer ${layer}`).toEqual(new Set([want]));
            expect(da.layers, `layer ${layer}: レイヤーの表示・ロックの変え方も fractal_canvas と同じ`).toEqual(db.layers);
            expect(r.check.total).toBe(0);
        }
    });

    test('DGM-AC-1: 出来た中身は、fractal_canvas で同じもの（フレーム・図形・線の付く位置・直角の手動の曲がり点）を作ったのと同じ形（version・欄）', async () => {
        for (const kind of ['flow', 'architecture', 'class', 'sequence']) {
            const a = mkNote(`parity-${kind}-a`), b = mkNote(`parity-${kind}-b`);
            const spec = kind === 'sequence' ? { kind, nodes: [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }], edges: [{ from: 'a', to: 'b', label: 'call' }, { from: 'b', to: 'a', label: 'ret', type: 'return' }] } : gen(kind, 9);
            await dgm({ op: 'diagram', path: a.canvasPath, ...spec });
            const da = readDoc(a.canvasPath);
            // 同じものを fractal_canvas の op で（並び・欄は中身から読む）
            const ops: any[] = [];
            const refs = new Map<string, string>();
            // 置いた順: フレームは置くたびにそのレイヤーの一番奥へ（画面と同じ）なので、並びの逆の順に置く。ほかは並びの順
            const order = da.items.filter((it: any) => it.type === 'frame').reverse().concat(da.items.filter((it: any) => it.type !== 'frame'));
            order.forEach((it: any) => {
                const op: any = { op: 'add', ref: 'r' + ops.length, type: it.type, x: it.x, y: it.y, w: it.w, h: it.h };
                if (it.text !== undefined) { op.text = it.text; }
                if (it.color !== undefined) { op.color = it.color; }
                if (it.type === 'shape') { op.shape = it.shape; }
                if (it.type === 'shape' && it.shape === 'uml-class') { op.attributes = it.sections[1]; op.operations = it.sections[2]; }
                if (it.type === 'frame') { for (const k of ['corner', 'stroke', 'fill', 'lineStyle']) { if (it[k] !== undefined) { op[k] = it[k]; } } }
                ops.push(op);
                refs.set(it.id, op.ref);
            });
            const refOf = (id: string) => '$' + refs.get(id);
            da.edges.forEach((e: any, i: number) => {
                const op: any = { op: 'connect', ref: 'e' + i, from: refOf(e.from), to: refOf(e.to) };
                for (const k of ['fromAnchor', 'toAnchor']) { if (e[k]) { op[k] = { x: e[k].x, y: e[k].y }; } }
                for (const k of ['label', 'color', 'fromEnd', 'toEnd', 'style', 'width', 'route']) { if (e[k] !== undefined) { op[k] = e[k]; } }
                ops.push(op);
                if (e.manual) { ops.push({ op: 'bend', id: '$e' + i, points: e.points }); }
            });
            await ok('fractal_canvas', { path: b.canvasPath, ops });
            const db = readDoc(b.canvasPath);
            expect(norm(da), kind).toEqual(norm(db));
            expect(da.version).toBe(db.version);
        }
    });

    test('DGM-AC-1: ノードのアイコン — 探す語（略称・名前）か { library, path } で 1 つに決まればアイコンの画像（名前つき — 画面と同じ写し・同じアイコンは使い回す）で並べ、線・グループ・check もほかのノードと同じ。決まらなければ書かずに AMBIGUOUS / NOT_FOUND と候補', async () => {
        const lib = mkIconLib('dgm');
        writeSettings([lib]);
        const n = mkNote('icons-dgm');
        const spec = {
            kind: 'architecture', name: 'アイコンの構成',
            groups: [{ id: 'aws', label: 'AWS Cloud' }, { id: 'vpc', label: 'VPC', parent: 'aws' }],
            nodes: [
                { id: 'u', label: '利用者', type: 'user' },
                { id: 'cf', icon: 'cloudfront', group: 'aws' },
                { id: 'fn', icon: 'lambda', label: 'API 関数', group: 'vpc' },
                { id: 'ec2', icon: { library: lib, path: 'Architecture-Service-Icons_07312025/Arch_Compute/64/Arch_Amazon-EC2_64.svg' }, group: 'vpc' },
                { id: 's3a', icon: 's3', label: 'ログ', group: 'aws' },
                { id: 's3b', icon: 'S3', label: '静的ファイル', group: 'aws' },
            ],
            edges: [{ from: 'u', to: 'cf', label: 'HTTPS' }, { from: 'cf', to: 'fn' }, { from: 'fn', to: 'ec2' }, { from: 'fn', to: 's3a' }, { from: 'cf', to: 's3b' }],
        };
        const r = await dgm({ op: 'diagram', path: n.canvasPath, expectedHash: hashOf(n.canvasPath), ...spec });
        expect(r.check.total, JSON.stringify(r.check.issues.slice(0, 5))).toBe(0);
        const d = readDoc(n.canvasPath);
        const img = (id: string) => CM.findItem(d, r.ids[id]);
        expect(img('cf')).toMatchObject({ type: 'image', label: 'Amazon CloudFront', icon: { library: path.basename(lib) }, w: 64, h: 64 });
        expect(img('fn')).toMatchObject({ type: 'image', label: 'API 関数', icon: { path: 'Architecture-Service-Icons_07312025/Arch_Compute/64/Arch_AWS-Lambda_64.svg' } });
        expect(img('ec2')).toMatchObject({ type: 'image', label: 'Amazon EC2', w: 64, h: 48 });
        expect(CM.isIconImage(img('s3a'))).toBe(true);
        // 同じアイコンは 1 つの写しを使い回す（画面と同じ — placeCanvasIcon の D8）
        expect(img('s3a').src).toBe(img('s3b').src);
        expect(fs.readdirSync(path.join(n.dir, 'images')).filter((f) => /Simple-Storage/.test(f))).toHaveLength(1);
        // 線はアイコンに付く・グループの中に入る
        expect(d.edges.some((e: any) => e.from === r.ids.cf && e.to === r.ids.fn)).toBe(true);
        const inside = (o: any, i: any) => i.x >= o.x && i.y >= o.y && i.x + i.w <= o.x + o.w && i.y + i.h <= o.y + o.h;
        expect(inside(CM.findItem(d, r.groups.vpc), img('ec2'))).toBe(true);
        // 1 つに決まらない: 何も写さない・書かない
        const m = mkNote('icons-amb');
        const h0 = hashOf(m.canvasPath);
        const amb = await fail('fractal_diagram', { op: 'diagram', path: m.canvasPath, kind: 'architecture', nodes: [{ id: 'a', icon: 'simple' }, { id: 'b', icon: 'zzzz-nothing' }] });
        expect(amb.code).toBe('AMBIGUOUS');
        const byNode = Object.fromEntries(amb.nodes.map((x: any) => [x.node, x]));
        expect(byNode.a.error).toBe('ambiguous');
        expect(byNode.a.candidates.map((x: any) => x.name).sort()).toEqual(['Amazon Simple Queue Service', 'Amazon Simple Storage Service']);
        expect(byNode.a.candidates[0]).toEqual(expect.objectContaining({ library: lib, path: expect.any(String) }));
        expect(byNode.b.error).toBe('not-found');
        expect(hashOf(m.canvasPath)).toBe(h0);
        expect(fs.existsSync(path.join(m.dir, 'images'))).toBe(false);
        const nf = await fail('fractal_diagram', { op: 'diagram', path: m.canvasPath, kind: 'architecture', nodes: [{ id: 'b', icon: 'zzzz-nothing' }] });
        expect(nf.code).toBe('NOT_FOUND');
        // 候補の { library, path } を渡し直せば描ける
        const r2 = await dgm({ op: 'diagram', path: m.canvasPath, kind: 'architecture', nodes: [{ id: 'a', icon: { library: byNode.a.candidates[0].library, path: byNode.a.candidates[0].path } }] });
        expect(CM.findItem(readDoc(m.canvasPath), r2.ids.a).type).toBe('image');
        // 設定が無い: わけを返す（何も書かない）
        writeSettings([]);
        const m2 = mkNote('icons-none');
        const none = await fail('fractal_diagram', { op: 'diagram', path: m2.canvasPath, kind: 'architecture', nodes: [{ id: 'a', icon: 's3' }] });
        expect(none.code).toBe('NOT_FOUND');
        expect(none.message).toMatch(/iconLibraries/);
    });

    test('DGM-AC-1: 文字の箱の見積もりは本物の画面と同じ値（図形の形ごとの文字の余白・item の種類ごとの字の大きさ）・字の幅は画面の字と同じか広め（はみ出さない側）・折り返しの行の数も画面以上', async ({ page }) => {
        await page.goto('/standalone-canvas.html');
        await page.waitForFunction(() => (window as any).__testApi?.ready);
        const sizes = [[160, 100], [64, 48], [240, 150], [16, 100], [120, 340]];
        const real = await page.evaluate(({ shapes, sizes: ss }) => {
            const R = (window as any).CanvasRender;
            const out: any = {};
            for (const s of shapes) { out[s] = ss.map(([w, h]: number[]) => { const g = R.shapeGeometry(s, w, h); return { ...g.text, label: g.label }; }); }
            return out;
        }, { shapes: CM.SHAPES.concat(['unknown-shape']), sizes });
        for (const s of Object.keys(real)) {
            sizes.forEach(([w, h], i) => {
                const mine = TM.shapeTextInsets(s, w, h);
                const want = real[s][i];
                for (const k of ['l', 't', 'r', 'b']) {
                    if (want[k] === null || want[k] === undefined) { expect(mine[k], `${s} ${w}x${h} ${k}`).toBeNull(); } else { expect(mine[k], `${s} ${w}x${h} ${k}`).toBeCloseTo(want[k], 6); }
                }
                expect(mine.label, `${s} label`).toBe(want.label);
            });
        }
        // 字の大きさ・太さ（canvas.css）
        await page.evaluate(() => {
            const doc = { version: 3, id: 'm', title: 'm', items: [
                { id: 's', type: 'sticky', x: 0, y: 0, w: 160, h: 120, text: 'S', color: 'yellow' },
                { id: 't', type: 'text', x: 200, y: 0, w: 200, h: 40, text: 'T' },
                { id: 'p', type: 'shape', shape: 'rect', x: 0, y: 200, w: 160, h: 100, text: 'P', color: 'blue' },
                { id: 'f', type: 'frame', x: 400, y: 200, w: 300, h: 200, text: 'F' },
                { id: 'f2', type: 'frame', x: 800, y: 200, w: 120, h: 100, text: 'VPC\n10.0.0.0/16（本番・東京）' },
                { id: 'c', type: 'shape', shape: 'uml-class', x: 0, y: 400, w: 200, h: 150, text: 'C', sections: ['C', 'a', 'o'], color: 'blue' },
            ], edges: [{ id: 'e', from: 's', to: 'p', label: 'L' }] };
            (window as any).__testApi.initCanvas(JSON.stringify(doc));
        });
        const fonts = await page.evaluate(() => {
            const cs = (sel: string) => { const el = document.querySelector(sel) as HTMLElement; const c = getComputedStyle(el); return { px: parseFloat(c.fontSize), weight: c.fontWeight, lh: c.lineHeight }; };
            return {
                sticky: cs('.canvas-item[data-id="s"] .canvas-item-text'), text: cs('.canvas-item[data-id="t"] .canvas-item-text'),
                shape: cs('.canvas-item[data-id="p"] .canvas-item-text'), frameLabel: cs('.canvas-item[data-id="f"] .canvas-frame-label'),
                className: cs('.canvas-item[data-id="c"] .canvas-class-section--0'), classSection: cs('.canvas-item[data-id="c"] .canvas-class-section--1'),
                edgeLabel: cs('.canvas-edge[data-edge-id="e"] .canvas-edge-label'),
                stickyPad: parseFloat(getComputedStyle(document.querySelector('.canvas-item[data-id="s"]') as HTMLElement).paddingTop),
                // 改行のあるフレームの名前: 画面は空白にして 1 行（white-space: nowrap）
                frameLabel2: (() => { const l = document.querySelector('.canvas-item[data-id="f2"] .canvas-frame-label') as HTMLElement; const r = l.getBoundingClientRect(); return { w: r.width, h: r.height }; })(),
            };
        });
        expect(fonts.sticky.px).toBe(TM.FONT.sticky.px);
        expect(fonts.text.px).toBe(TM.FONT.text.px);
        expect(fonts.shape.px).toBe(TM.FONT.shape.px);
        expect(fonts.frameLabel.px).toBe(TM.FONT.frameLabel.px);
        expect(Number(fonts.frameLabel.weight)).toBeGreaterThanOrEqual(600);
        expect(fonts.className.px).toBe(TM.FONT.className.px);
        expect(fonts.classSection.px).toBe(TM.FONT.classSection.px);
        expect(fonts.edgeLabel.px).toBe(TM.FONT.edgeLabel.px);
        expect(parseFloat(fonts.shape.lh) / fonts.shape.px).toBeCloseTo(TM.LINE_HEIGHT, 3);
        expect(fonts.stickyPad).toBe(TM.STICKY_PAD);
        // フレームの名前（改行を含む）: 並べる側・check・AI 用の絵が同じ 1 行（正典 TM.oneLine）— 幅は画面以上・高さは 1 行
        const f2 = TM.itemTextBlocks({ id: 'f2', type: 'frame', x: 800, y: 200, w: 120, h: 100, text: 'VPC\n10.0.0.0/16（本番・東京）' })[0];
        expect(f2.text).toBe('VPC 10.0.0.0/16（本番・東京）');
        expect(f2.box.w, `フレームの名前の見積もり ${f2.box.w} ≥ 画面 ${fonts.frameLabel2.w}`).toBeGreaterThanOrEqual(fonts.frameLabel2.w - 0.5);
        expect(f2.box.w).toBeLessThanOrEqual(fonts.frameLabel2.w * 1.3 + 4);
        expect(fonts.frameLabel2.h, '1 行').toBeLessThan(TM.FONT.frameLabel.px * 2);
        expect(SR.wrapLines(TM.oneLine('VPC\n10.0.0.0/16'), Infinity, 13, 600)).toEqual(['VPC 10.0.0.0/16']);
        // 字の幅: 画面（DOM）で測った幅 ≤ 見積もり ≤ 画面の 1.3 倍。折り返した行の数: 画面 ≤ 見積もり
        // 記号（① ※ → ● ■ ★ ◆ — ℃ ✓ — 前は 26〜45% 狭く見積もっていた）・ラテン文字の補い・ギリシャ文字も
        const samples = ['注文を受け付ける', 'Application Load Balancer', 'Amazon Simple Storage Service (S3) — 静的ファイル', 'iiiiiiiiii', 'WWWWWWWWWW', '0123456789 / %&@#', 'ログイン画面のデザイン', 'Receive order 12',
            '①※→●■★◆—℃✓', '①②③ ★☆ ▲▼ ◎○ ✔✕ ⇒⇔ ∞≠≦', 'Café résumé naïve × ÷ ± ° © ®', 'α β γ Δ Ω μ', '“quoted” ‘single’ … • ·'];
        const dom = await page.evaluate((list) => list.map((t: string) => {
            const el = document.createElement('div');
            el.className = 'canvas-item-text';
            el.style.cssText = 'position:absolute;white-space:pre;display:inline-block;';
            el.textContent = t;
            document.querySelector('.canvas-root')!.appendChild(el);
            const w = el.getBoundingClientRect().width;
            el.remove();
            return w;
        }), samples);
        samples.forEach((t, i) => {
            const est = TM.textWidth(t, 14, false);
            expect(est, `${t}: 見積もり ${est} ≥ 画面 ${dom[i]}`).toBeGreaterThanOrEqual(dom[i] - 0.5);
            expect(est, `${t}: 見積もり ${est} ≤ 画面 ${dom[i]} × 1.3`).toBeLessThanOrEqual(dom[i] * 1.3 + 2);
        });
        const wraps = [[samples[2], 120], ['これはとても長い説明の文で、ノードの最大の幅を超えるので折り返して高さが増えます。', 180], ['The quick brown fox jumps over the lazy dog again and again', 150], ['averyveryverylongwordwithoutanyspacesatall', 100]];
        const domLines = await page.evaluate((list) => list.map(([t, w]: any) => {
            const el = document.createElement('div');
            el.className = 'canvas-item-text';
            el.style.cssText = `position:absolute;width:${w}px;`;
            el.textContent = t;
            document.querySelector('.canvas-root')!.appendChild(el);
            const lines = Math.round(el.getBoundingClientRect().height / parseFloat(getComputedStyle(el).lineHeight));
            el.remove();
            return lines;
        }), wraps);
        wraps.forEach(([t, w], i) => {
            const est = TM.measureText(t, { px: 14, maxWidth: w }).lines;
            expect(est, `${t} @${w}: 見積もり ${est} 行 ≥ 画面 ${domLines[i]} 行`).toBeGreaterThanOrEqual(domLines[i]);
            expect(est, `${t} @${w}`).toBeLessThanOrEqual(domLines[i] + 1);
        });
        // 折れる所の決まり（ハイフンの後・全角の括弧の前後・半角カナ・ハングル・絵文字の並び・禁則）: 見積もりの行の数は画面より少なくならない
        // （少ないと画面ではみ出す — 2026-12-16 に 480 通りを比べた中の、見積もりの方が少なかった形 "1.2.3-beta"・"03-1234-5678" を含む）
        const tricky = ['version 1.2.3-beta (build #45) — released', 'e-mail: someone@example.com, phone: 03-1234-5678', 'ABC（DEF）GHI「JKL」MNO', 'ﾊﾝｶｸｶﾀｶﾅのﾗﾍﾞﾙがﾅｶﾞｲ場合のﾃｽﾄ',
            '한국어 텍스트는 공백으로 단어를 구분합니다 그리고 길어요', '👨‍👩‍👧‍👦 家族の絵文字 👍🏽 と 🇯🇵 の旗', '「かぎ括弧」の中の文、と句読点。そして（括弧）も', 'path/to/some/very/long/file/name.txt'];
        const trickyCases = tricky.flatMap((t) => [72, 104, 136].flatMap((w) => [12, 14, 16].map((px) => ({ t, w, px }))));
        const trickyDom = await page.evaluate((list) => list.map(({ t, w, px }: any) => {
            const el = document.createElement('div');
            el.className = 'canvas-item-text';
            el.style.cssText = `position:absolute;width:${w}px;font-size:${px}px;line-height:1.4;`;
            el.textContent = t;
            document.querySelector('.canvas-root')!.appendChild(el);
            const lines = Math.round(el.getBoundingClientRect().height / parseFloat(getComputedStyle(el).lineHeight));
            el.remove();
            return lines;
        }), trickyCases);
        trickyCases.forEach(({ t, w, px }, i) => {
            const est = TM.measureText(t, { px, maxWidth: w }).lines;
            expect(est, `${t} @${w} ${px}px: 見積もり ${est} 行 ≥ 画面 ${trickyDom[i]} 行`).toBeGreaterThanOrEqual(trickyDom[i]);
        });
    });

    test('DGM-AC-1: 図形の大きさ（fitShape）はどの形・どの文字でも妥当な大きさ — 文字を箱の外に描く形（開始・終了・同期バー・実行中の箱）は既定（tidy は今）の大きさのまま。diagram・tidy でも伸びない', async () => {
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        const D = require('../../src/shared/canvas-diagram.js');
        for (const sh of CM.SHAPES) {
            for (const t of ['', '注文', '注文を受けて在庫を確かめる', '長い説明の文章です。'.repeat(40), 'x'.repeat(2000)]) {
                const r = D.fitShape(sh, t);
                const def = CM.defaultSize('shape', { shape: sh });
                // 文字を箱の外に描く形・どの高さでも文字が入らない形（生存線の名前の箱など — 上限まで伸ばさない）は既定の大きさ
                if (TM.textOutside(sh) || r.fallback) {
                    expect({ w: r.w, h: r.h }, `${sh} ${t.length}`).toEqual({ w: def.w, h: def.h });
                    continue;
                }
                expect(r.w, `${sh} ${t.length}`).toBeGreaterThanOrEqual(128);
                expect(r.w, `${sh} ${t.length}`).toBeLessThanOrEqual(256);
                expect(r.h, `${sh} ${t.length}`).toBeLessThanOrEqual(4096);
                expect(r.h % 16, `${sh} ${t.length}: 高さ ${r.h}`).toBe(0);
            }
        }
        // 文字を箱の外に描く形の一覧は 1 か所（正典 TM.textOutside — check の格子の決まりも同じ）
        expect(CM.SHAPES.filter((s: string) => TM.textOutside(s)).sort()).toEqual(['uml-activation', 'uml-end', 'uml-fork', 'uml-start']);
        // diagram: node.shape で指定した開始・終了は既定の大きさ（前は 128 × 6448 に伸びた）
        const n = mkNote('outside');
        const r = await dgm({ op: 'diagram', path: n.canvasPath, kind: 'flow', nodes: [{ id: 's', label: '開始', shape: 'uml-start' }, { id: 'a', label: '注文を受ける' }, { id: 'e', label: '終了', shape: 'uml-end' }], edges: [{ from: 's', to: 'a' }, { from: 'a', to: 'e' }] });
        const d = readDoc(n.canvasPath);
        expect(CM.findItem(d, r.ids.s)).toMatchObject({ w: 36, h: 36 });
        expect(CM.findItem(d, r.ids.e)).toMatchObject({ w: 36, h: 36 });
        expect(r.diagram.box.h).toBeLessThan(640);
        expect(r.check.total, JSON.stringify(r.check.issues)).toBe(0);
        // tidy: 今の大きさのまま
        const ds = CM.defaultSize('shape', { shape: 'uml-start' }), df = CM.defaultSize('shape', { shape: 'uml-fork' });
        const m = mkNote('outside-tidy', {
            version: 3,
            items: [
                { id: 's', type: 'shape', shape: 'uml-start', x: 0, y: 0, w: ds.w, h: ds.h, text: '' },
                { id: 'a', type: 'shape', shape: 'rounded', x: 0, y: 80, w: 160, h: 48, text: '注文を受ける' },
                { id: 'f', type: 'shape', shape: 'uml-fork', x: 0, y: 160, w: df.w, h: df.h, text: '' },
                { id: 'e', type: 'shape', shape: 'uml-end', x: 0, y: 240, w: 44, h: 44, text: '' },
            ],
            edges: [{ id: 'e1', from: 's', to: 'a' }, { id: 'e2', from: 'a', to: 'f' }, { id: 'e3', from: 'f', to: 'e' }],
        });
        await dgm({ op: 'tidy', path: m.canvasPath, ids: ['s', 'a', 'f', 'e'] });
        const dm = readDoc(m.canvasPath);
        expect(['s', 'f', 'e'].map((id) => [CM.findItem(dm, id).w, CM.findItem(dm, id).h])).toEqual([[ds.w, ds.h], [df.w, df.h], [44, 44]]);
    });

    test('DGM-AC-1: マインドマップ・両側の木で 2 つの枝から届くノードは 1 つだけ（最初に届いた枝の側）・枝をまたぐ線は図の外を回る（ノードを横切らない）', async () => {
        for (const kind of ['mindmap', 'tree']) {
            const n = mkNote('mm-' + kind);
            const r = await dgm({
                op: 'diagram', path: n.canvasPath, kind, direction: 'both', name: 'MM',
                nodes: [{ id: 'r', label: 'root' }, { id: 'a', label: 'A', parent: 'r' }, { id: 'b', label: 'B', parent: 'r' }, { id: 'x', label: 'X shared' }, { id: 'c', label: 'C', parent: 'a' }],
                edges: [{ from: 'a', to: 'x' }, { from: 'b', to: 'x' }, { from: 'c', to: 'r' }],
            });
            const d = readDoc(n.canvasPath);
            const texts = d.items.filter((i: any) => i.type === 'shape').map((i: any) => i.text).sort();
            expect(texts, kind).toEqual(['A', 'B', 'C', 'X shared', 'root']);
            expect(Object.keys(r.ids).sort()).toEqual(['a', 'b', 'c', 'r', 'x']);
            expect(d.edges).toHaveLength(6);
            expect(r.check.total, `${kind}: ${JSON.stringify(r.check.issues.slice(0, 3))}`).toBe(0);
        }
    });

    test('DGM-AC-1: グループに付く線は格子に合わせたフレームの枠に付き、フレームの名前に重ならず、中のノードどうしの線から離れる（右向き・下向き）', async () => {
        for (const direction of ['right', 'down']) {
            const n = mkNote('grp-' + direction);
            const r = await dgm({
                op: 'diagram', path: n.canvasPath, kind: 'architecture', direction, name: 'Groups',
                groups: [{ id: 'g1', label: 'Frontend 群' }, { id: 'g2', label: 'Backend 群' }, { id: 'g3', label: 'Data 群' }],
                nodes: [{ id: 'u', label: 'User', type: 'user' }, { id: 'a', label: 'Web', group: 'g1' }, { id: 'b', label: 'Mobile BFF', group: 'g1' }, { id: 'c', label: 'API', group: 'g2' }, { id: 'd', label: 'Worker', group: 'g2' }, { id: 'e', label: 'DB', type: 'database', group: 'g3' }],
                edges: [{ from: 'u', to: 'g1', label: '使う' }, { from: 'g1', to: 'g2', label: 'REST' }, { from: 'g2', to: 'g3', label: 'SQL' }, { from: 'a', to: 'c' }, { from: 'd', to: 'e' }],
            });
            expect(r.check.total, `${direction}: ${JSON.stringify(r.check.issues.slice(0, 3))}`).toBe(0);
            const d = readDoc(n.canvasPath);
            const geos = CM.edgeGeometries(d);
            const pathOf = (id: string) => CM.edgePathPoints(geos[id], 8);
            const onBorder = (p: any, f: any) => (Math.abs(p.x - f.x) < 1 || Math.abs(p.x - (f.x + f.w)) < 1) && p.y >= f.y - 1 && p.y <= f.y + f.h + 1
                || (Math.abs(p.y - f.y) < 1 || Math.abs(p.y - (f.y + f.h)) < 1) && p.x >= f.x - 1 && p.x <= f.x + f.w + 1;
            for (const k of ['0', '1', '2']) {
                const e = CM.findEdge(d, r.edgeIds[k]);
                const pts = pathOf(e.id);
                for (const [which, p] of [['from', pts[0]], ['to', pts[pts.length - 1]]] as const) {
                    const it = CM.findItem(d, e[which]);
                    if (it.type !== 'frame') { continue; }
                    expect(onBorder(p, it), `${direction} 線 ${k} の ${which} は枠の上（格子に合わせた枠 — 中へずれない）: ${JSON.stringify(p)} ${JSON.stringify({ x: it.x, y: it.y, w: it.w, h: it.h })}`).toBe(true);
                    const lb = TM.itemTextBlocks(it)[0].box;
                    const hitLabel = p.x >= lb.x - 6 && p.x <= lb.x + lb.w + 6 && p.y >= lb.y - 6 && p.y <= lb.y + lb.h + 8;
                    expect(hitLabel, `${direction} 線 ${k} の端がフレームの名前に重ならない`).toBe(false);
                }
                // 中のノードどうしの線（a→c・d→e）と 16px より近くに並んで走らない
                for (const other of ['3', '4']) {
                    const q = pathOf(r.edgeIds[other]);
                    for (let i = 0; i + 1 < pts.length; i++) {
                        for (let j = 0; j + 1 < q.length; j++) {
                            const v1 = Math.abs(pts[i].x - pts[i + 1].x) < 1e-6, v2 = Math.abs(q[j].x - q[j + 1].x) < 1e-6;
                            if (v1 !== v2) { continue; }
                            const c1 = v1 ? pts[i].x : pts[i].y, c2 = v1 ? q[j].x : q[j].y;
                            const lo = Math.max(Math.min(v1 ? pts[i].y : pts[i].x, v1 ? pts[i + 1].y : pts[i + 1].x), Math.min(v1 ? q[j].y : q[j].x, v1 ? q[j + 1].y : q[j + 1].x));
                            const hi = Math.min(Math.max(v1 ? pts[i].y : pts[i].x, v1 ? pts[i + 1].y : pts[i + 1].x), Math.max(v1 ? q[j].y : q[j].x, v1 ? q[j + 1].y : q[j + 1].x));
                            expect(Math.abs(c1 - c2) >= 16 || hi - lo <= 20, `${direction} 線 ${k} と ${other} が二重の線に見える（${Math.abs(c1 - c2)}px・${hi - lo}px 並ぶ）`).toBe(true);
                        }
                    }
                }
            }
        }
        // 入れ子のグループ（見直しの grp-hier）: グループ → 自分の中のノードは流れの入る辺（右向きなら左の枠・下向きなら上の枠）からまっすぐ中へ
        // （出る辺から出して中をぐるっと回らない — check の edge-detour・回った線のラベルがフレームの名前を隠さない）。中のノード → 自分の
        // グループ・グループ → 親のグループも枠に付き、問題 0
        for (const direction of ['right', 'down']) {
            const h = mkNote('grp-hier-' + direction);
            const rh = await dgm({
                op: 'diagram', path: h.canvasPath, kind: 'architecture', direction, name: 'H',
                groups: [{ id: 'outer', label: 'Outer' }, { id: 'inner', label: 'Inner', parent: 'outer' }],
                nodes: [{ id: 'a', label: 'A', group: 'inner' }, { id: 'b', label: 'B', group: 'outer' }, { id: 'c', label: 'C' }],
                edges: [{ from: 'outer', to: 'a', label: 'group→own descendant' }, { from: 'a', to: 'inner', label: 'node→own group' }, { from: 'inner', to: 'outer', label: 'group→parent group' }, { from: 'c', to: 'b' }],
            });
            expect(rh.check.total, `${direction}: ${JSON.stringify(rh.check.issues.slice(0, 3))}`).toBe(0);
            const dh = readDoc(h.canvasPath);
            const gh = CM.edgeGeometries(dh);
            const outer = CM.findItem(dh, rh.groups.outer), inner = CM.findItem(dh, rh.groups.inner), na = CM.findItem(dh, rh.ids.a);
            const p0 = CM.edgePathPoints(gh[rh.edgeIds['0']], 8);
            const p1 = CM.edgePathPoints(gh[rh.edgeIds['1']], 8);
            expect(p0.length, `${direction}: グループ → 中のノードはまっすぐ: ${JSON.stringify(p0)}`).toBe(2);
            if (direction === 'right') {
                expect(Math.abs(p0[0].x - outer.x), '流れの入る辺（左の枠）から').toBeLessThan(1);
                expect(Math.abs(p0[1].x - na.x), 'A の左の辺へ').toBeLessThan(1);
                expect(Math.abs(p1[p1.length - 1].x - (inner.x + inner.w)), '中のノード → 自分のグループは流れの出る辺（右の枠）へ').toBeLessThan(1);
            } else {
                expect(Math.abs(p0[0].y - outer.y), '流れの入る辺（上の枠）から').toBeLessThan(1);
                expect(Math.abs(p0[1].y - na.y), 'A の上の辺へ').toBeLessThan(1);
                expect(Math.abs(p1[p1.length - 1].y - (inner.y + inner.h)), '中のノード → 自分のグループは流れの出る辺（下の枠）へ').toBeLessThan(1);
            }
        }
    });

    test('DGM-AC-1: シーケンス図 — メッセージが生存線の長さの上限に入らなければ書かずに INVALID・入る数までは重ならずに並ぶ。自分へのメッセージの実行中の箱は外の箱より広く（生存線に付いたまま）・非同期は白抜きの矢じり', async () => {
        test.setTimeout(60000);
        const msgs = (k: number) => Array.from({ length: k }, (_, i) => ({ from: i % 2 ? 'b' : 'a', to: i % 2 ? 'a' : 'b', label: 'm' + i }));
        const n = mkNote('seq-limit');
        const before = fs.readFileSync(n.canvasPath);
        const e = await fail('fractal_diagram', { op: 'diagram', path: n.canvasPath, kind: 'sequence', nodes: [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }], edges: msgs(500) });
        expect(e.code).toBe('INVALID');
        expect(e.message).toMatch(/415/);
        expect(fs.readFileSync(n.canvasPath).equals(before)).toBe(true);
        const r = await dgm({ op: 'diagram', path: n.canvasPath, kind: 'sequence', nodes: [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }], edges: msgs(415) });
        expect(r.check.counts.overlap || 0).toBe(0);
        const d = readDoc(n.canvasPath);
        const geos = CM.edgeGeometries(d);
        const ys = new Set(d.edges.map((x: any) => Math.round(geos[x.id].y1)));
        expect(ys.size, 'どのメッセージも別の行').toBe(415);
        // 自分へのメッセージ・非同期
        const s = mkNote('seq-self');
        const q = await dgm({
            op: 'diagram', path: s.canvasPath, kind: 'sequence', nodes: [{ id: 'a', label: 'Browser' }, { id: 'b', label: 'API' }, { id: 'c', label: 'Queue' }],
            edges: [{ from: 'a', to: 'b', label: 'POST' }, { from: 'b', to: 'b', label: '署名を確かめる', type: 'self' }, { from: 'b', to: 'c', label: 'enqueue', type: 'async' }, { from: 'b', to: 'a', label: '200', type: 'return' }],
        });
        expect(q.check.total, JSON.stringify(q.check.issues)).toBe(0);
        const sd = readDoc(s.canvasPath);
        const acts = sd.items.filter((i: any) => CM.isActivation(i));
        expect(acts.map((a: any) => a.w).sort()).toEqual([16, 24]);
        for (const a of acts) { expect(CM.activationLifeline(sd, a), `${a.w} の箱は生存線に付く`).toBeTruthy(); }
        expect(CM.edgeEnds(CM.findEdge(sd, q.edgeIds['2'])).toEnd).toBe('triangle');
        expect(CM.edgeEnds(CM.findEdge(sd, q.edgeIds['0'])).toEnd).toBe('arrow');
    });

    test('DGM-AC-1: 見た目 — 長い問いのひし形は幅を抑えて語の切れ目で 2 行・ER 図の列は上下の区画に半分ずつ・構成図は同じ辺に入る線が辺に沿って分かれ、向きを渡さなければ問題の少ない並び（入れ子のグループをまたぐ線の多い図で交差・遠回りが減る）', async () => {
        test.setTimeout(90000);
        // 判断のひし形
        const n = mkNote('decision');
        const r = await dgm({ op: 'diagram', path: n.canvasPath, kind: 'flow', nodes: [{ id: 'q', label: '購入から30日以内？', type: 'decision' }, { id: 'p', label: '7日以内に届いた？', type: 'decision' }, { id: 'z', label: '終わり' }], edges: [{ from: 'q', to: 'p' }, { from: 'p', to: 'z' }] });
        const d = readDoc(n.canvasPath);
        const q = CM.findItem(d, r.ids.q), p = CM.findItem(d, r.ids.p);
        expect(q.text).toBe('購入から\n30日以内？');
        expect(p.text).toBe('7日以内に\n届いた？');
        for (const it of [q, p]) { expect(it.w, it.text).toBeLessThanOrEqual(176); }
        expect(r.check.total, JSON.stringify(r.check.issues)).toBe(0);
        // 語の切れ目の無い短い問いは語の中で折らない（「決済で|きた？」にしない — 1 行のまま）
        const n2 = mkNote('decision-short');
        const r2 = await dgm({ op: 'diagram', path: n2.canvasPath, kind: 'flow', nodes: [{ id: 'k', label: '決済できた？', type: 'decision' }, { id: 'z', label: '終わり' }], edges: [{ from: 'k', to: 'z' }] });
        expect(CM.findItem(readDoc(n2.canvasPath), r2.ids.k).text).toBe('決済できた？');
        expect(r2.check.total, JSON.stringify(r2.check.issues)).toBe(0);
        // ER 図: 区画の行の数が半分ずつ（空の区画が無い）
        const e = mkNote('er');
        const er = await dgm({ op: 'diagram', path: e.canvasPath, kind: 'er', nodes: [{ id: 'u', label: 'users', type: 'entity', attributes: ['PK id', 'email', 'name', 'created_at'] }, { id: 'o', label: 'orders', type: 'entity', attributes: ['PK id', 'FK user_id', 'status', 'total', 'ordered_at'] }], edges: [{ from: 'u', to: 'o', type: 'one-to-many' }] });
        const ed = readDoc(e.canvasPath);
        const lines = (s: string) => (s ? s.split('\n').length : 0);
        for (const id of [er.ids.u, er.ids.o]) {
            const secs = CM.classSections(CM.findItem(ed, id));
            expect(Math.abs(lines(secs[1]) - lines(secs[2])), JSON.stringify(secs)).toBeLessThanOrEqual(1);
            expect(lines(secs[2])).toBeGreaterThan(0);
        }
        expect(er.check.total).toBe(0);
        // 構成図: 見直しの見本（入れ子のグループをまたぐ線の多い 18 ノード — 前は 4032 × 1144・交差 13・円柱に入る線が 1 本にまとまる）
        const a = mkNote('arch-big');
        const ab = await dgm({ op: 'diagram', path: a.canvasPath, ...ARCH_BIG });
        expect(ab.check.counts['edge-detour'] || 0, '遠回りの線').toBe(0);
        expect(ab.check.counts['edge-through-item'] || 0).toBe(0);
        expect(ab.check.counts['edge-crossing'] || 0, '線の交差').toBeLessThanOrEqual(8);
        const ad = readDoc(a.canvasPath);
        const geos = CM.edgeGeometries(ad);
        const into = ad.edges.filter((x: any) => x.to === ab.ids.aurora).map((x: any) => { const pts = CM.edgePathPoints(geos[x.id], 8); return pts[pts.length - 1]; });
        expect(into.length).toBe(3);
        for (let i = 0; i < into.length; i++) {
            for (let j = i + 1; j < into.length; j++) { expect(Math.hypot(into[i].x - into[j].x, into[i].y - into[j].y), '円柱に入る線が 1 か所にまとまらない（矢じりが重ならない）').toBeGreaterThanOrEqual(12); }
        }
    });

    test('DGM-AC-1: op ごとに使わない引数は受けない（黙って捨てない — INVALID と op の引数）・ノード / グループの id の頭の __ は INVALID・返り値は増えた item・線を数だけ（ids と同じ id を 2 回返さない）', async () => {
        const n = mkNote('args');
        for (const [args, bad] of [
            [{ op: 'tidy', path: n.canvasPath, ids: ['x'], x: 0, style: 'mono' }, ['style', 'x']],
            [{ op: 'preview', path: n.canvasPath, dryRun: true }, ['dryRun']],
            [{ op: 'check', path: n.canvasPath, expectedHash: 'deadbeef' }, ['expectedHash']],
            [{ op: 'diagram', path: n.canvasPath, frame: 'f', kind: 'flow', nodes: [{ id: 'a' }] }, ['frame']],
            [{ op: 'icons', path: n.canvasPath }, ['path']],
        ] as Array<[object, string[]]>) {
            const e = await fail('fractal_diagram', args);
            expect(e.code, JSON.stringify(args)).toBe('INVALID');
            expect(e.unexpected.sort()).toEqual(bad.sort());
        }
        const e2 = await fail('fractal_diagram', { op: 'diagram', path: n.canvasPath, kind: 'timeline', nodes: [{ id: '__dot1', label: '企画' }] });
        expect(e2.code).toBe('INVALID');
        expect(e2.message).toMatch(/__/);
        const g = await dgm({ op: 'diagram', path: n.canvasPath, ...gen('flow', 50) });
        expect(g.items.added).toBe(51);
        expect(g.items.extra).toBeUndefined();
        expect(g.edges.added).toBe(Object.keys(g.edgeIds).length);
        const tl = await dgm({ op: 'diagram', path: n.canvasPath, kind: 'timeline', nodes: [{ id: 'a', label: '企画' }, { id: 'b', label: 'β' }] });
        expect(tl.items.extra.length, '軸の点は ids に無い — extra に').toBe(2);
    });

    test('DGM-AC-1: アイコンは並べ終わってから写す — 並べている間に MCP が止められても images/ に写しを残さない', async () => {
        test.setTimeout(60000);
        const lib = mkIconLib('kill');
        writeSettings([lib]);
        const n = mkNote('kill');
        const spec = denseSpec(100, 300);
        spec.kind = 'architecture';
        spec.nodes.push({ id: 'icon', icon: 'sqs' });
        const cl = new McpTestClient({ FRACTAL_TRASH_DIR: trashDir, HOME: home, APPDATA: path.join(home, 'AppData', 'Roaming'), XDG_CONFIG_HOME: path.join(home, '.config') });
        await cl.init();
        cl.call('fractal_diagram', { op: 'diagram', path: n.canvasPath, ...spec }).catch(() => undefined);
        await sleep(1200);
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        (cl as any).proc.kill('SIGKILL');
        await sleep(300);
        const files = fs.existsSync(path.join(n.dir, 'images')) ? fs.readdirSync(path.join(n.dir, 'images')) : [];
        expect(files, '並べている間に写さない').toEqual([]);
        expect(readDoc(n.canvasPath).items).toEqual([]);
    });

    test('DGM-AC-1: 並べている間・書く直前にキャンバスが変わったら上書きしない（expectedHash を付ければ CONFLICT・付けなければ今の中身に足す）。tidy・place-icon・fractal_canvas も。写したアイコンは残さない', async () => {
        test.setTimeout(120000);
        // 並べるのに数秒かかる図（戻る線の多い 100 ノード・線 300 本）
        const dense = denseSpec(100, 300);
        const a = mkNote('race-a');
        const pa = c.call('fractal_diagram', { op: 'diagram', path: a.canvasPath, expectedHash: hashOf(a.canvasPath), ...dense });
        await sleep(600);
        externalEdit(a.canvasPath, 'user-a');
        const ra = await pa;
        expect(ra.isError, ra.text.slice(0, 300)).toBe(true);
        expect(ra.json.error.code).toBe('CONFLICT');
        const da = readDoc(a.canvasPath);
        expect(da.items.map((i: any) => i.id)).toEqual(['user-a']);
        // expectedHash 無し: 並べ終わってから今の中身を読んで足す（画面で足した付箋は残る）
        const b = mkNote('race-b');
        const pb = c.call('fractal_diagram', { op: 'diagram', path: b.canvasPath, ...dense });
        await sleep(600);
        externalEdit(b.canvasPath, 'user-b');
        const rb = await pb;
        expect(rb.isError, rb.text.slice(0, 300)).toBe(false);
        const db = readDoc(b.canvasPath);
        expect(db.items.some((i: any) => i.id === 'user-b')).toBe(true);
        expect(db.items.length).toBe(1 + 1 + 100);
        // tidy: 並べ直している間に画面で item を動かしたら、古い中身から並べた位置で上書きしない（CONFLICT）
        const pt = c.call('fractal_diagram', { op: 'tidy', path: b.canvasPath, frame: rb.json.diagram.frame });
        await sleep(600);
        const dmv = readDoc(b.canvasPath);
        const mv = dmv.items.find((i: any) => i.id === rb.json.ids.n5);
        mv.x += 160;
        fs.writeFileSync(b.canvasPath, CM.serializeCanvas(dmv));
        const rt = await pt;
        expect(rt.isError, rt.text.slice(0, 300)).toBe(true);
        expect(rt.json.error.code).toBe('CONFLICT');
        expect(CM.findItem(readDoc(b.canvasPath), rb.json.ids.n5).x).toBe(mv.x);
        // 書く直前（読んでから書くまで — FRACTAL_TEST_PAUSE_BEFORE_WRITE_MS の間）に変わったら CONFLICT（写したアイコンも戻す）
        const lib = mkIconLib('race');
        writeSettings([lib]);
        await withClient({ FRACTAL_TEST_PAUSE_BEFORE_WRITE_MS: '1500' }, async (cl) => {
            const call = async (name: string, args: object, p: string) => {
                const pr = cl.call(name, args);
                await sleep(500);
                externalEdit(p, 'user-' + name);
                const r = await pr;
                expect(r.isError, `${name}: ${r.text.slice(0, 200)}`).toBe(true);
                expect(r.json.error.code, name).toBe('CONFLICT');
                expect(readDoc(p).items.some((i: any) => i.id === 'user-' + name), name).toBe(true);
            };
            const c1 = mkNote('race-c1');
            await call('fractal_diagram', { op: 'diagram', path: c1.canvasPath, kind: 'architecture', nodes: [{ id: 'q', icon: 'sqs' }, { id: 'f', icon: 'lambda' }], edges: [{ from: 'q', to: 'f' }] }, c1.canvasPath);
            expect(fs.existsSync(path.join(c1.dir, 'images')) ? fs.readdirSync(path.join(c1.dir, 'images')) : [], '写したアイコンを残さない').toEqual([]);
            const c2 = mkNote('race-c2');
            await call('fractal_diagram', { op: 'place-icon', path: c2.canvasPath, icon: 'ec2' }, c2.canvasPath);
            const c3 = mkNote('race-c3', { version: 3, items: [{ id: 'a', type: 'shape', shape: 'rect', x: 13, y: 7, w: 100, h: 40, text: 'A' }, { id: 'b', type: 'shape', shape: 'rect', x: 300, y: 300, w: 100, h: 40, text: 'B' }], edges: [{ id: 'ab', from: 'a', to: 'b' }] });
            await call('fractal_diagram', { op: 'tidy', path: c3.canvasPath, ids: ['a', 'b'] }, c3.canvasPath);
            const c4 = mkNote('race-c4');
            await call('fractal_canvas', { path: c4.canvasPath, ops: [{ op: 'add', type: 'sticky', x: 0, y: 0, text: 'AI' }] }, c4.canvasPath);
        });
    });
});

// ─── アイコン集の fixture（AWS の配布物と同じ形のフォルダ）・設定のファイル ─────────────

const SVG = (w: number, h: number, color: string) => `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}"><rect width="${w}" height="${h}" rx="6" fill="${color}"/></svg>`;

/** アイコン集のフォルダ（絶対パス — 設定の値） */
function mkIconLib(name: string): string {
    const lib = path.join(tmpRoot, 'icons-' + name, 'Asset-Package_07312025');
    const arch = 'Architecture-Service-Icons_07312025';
    const files: Array<[string, string]> = [
        [`${arch}/Arch_Storage/64/Arch_Amazon-Simple-Storage-Service_64.svg`, SVG(64, 64, '#7AA116')],
        [`${arch}/Arch_App-Integration/64/Arch_Amazon-Simple-Queue-Service_64.svg`, SVG(64, 64, '#E7157B')],
        [`${arch}/Arch_Compute/64/Arch_AWS-Lambda_64.svg`, SVG(64, 64, '#ED7100')],
        [`${arch}/Arch_Compute/64/Arch_Amazon-EC2_64.svg`, SVG(64, 48, '#ED7100')],
        [`${arch}/Arch_Networking-Content-Delivery/64/Arch_Amazon-CloudFront_64.svg`, SVG(64, 64, '#8C4FFF')],
        [`${arch}/Arch_Database/64/Arch_Amazon-Aurora_64.svg`, SVG(64, 64, '#C925D1')],
        ['Resource-Icons_07312025/Res_Compute/Res_AWS-Lambda_Lambda-Function_48.svg', SVG(48, 48, '#ED7100')],
    ];
    for (const [rel, body] of files) { put(path.join(lib, rel), body); }
    return lib;
}

/** OS の設定の置き場（icon-settings.ts と同じ決め方 — HOME / APPDATA / XDG_CONFIG_HOME は一時フォルダ） */
function appBase(): string {
    if (process.platform === 'darwin') { return path.join(home, 'Library', 'Application Support'); }
    if (process.platform === 'win32') { return path.join(home, 'AppData', 'Roaming'); }
    return path.join(home, '.config');
}

/**
 * spec 20261216-0347-icon-library-manager: アイコン集は置き場 ~/.fractal/icon-libraries.json（一時の HOME の下）。前の設定は置き場がまだ無いときに
 * 1 回だけ移るので、設定を書き直して試すときは置き場を消す（次の MCP の呼び出しで、書いた設定から移る）
 */
function resetIconStore(): void {
    fs.rmSync(path.join(home, '.fractal', 'icon-libraries.json'), { force: true });
}

/** VS Code（Code）の settings.json（JSONC — コメント・最後のカンマ）と、デスクトップ版の設定（入れ子の形）を書く。空なら消す。置き場も消す（resetIconStore） */
function writeSettings(vscodeLibs: string[], desktopLibs?: string[], opts?: { brokenVscode?: boolean }): void {
    resetIconStore();
    const vs = path.join(appBase(), 'Code', 'User', 'settings.json');
    const dt = path.join(appBase(), 'Fractal', 'User', 'settings.json');
    for (const f of [vs, dt]) { try { fs.rmSync(f, { force: true }); } catch { /* ignore */ } }
    if (opts?.brokenVscode) { put(vs, '{ "fractal.canvas.iconLibraries": [ "/x", '); }
    else if (vscodeLibs.length) {
        put(vs, `{\n  // Fractal のアイコン集\n  "editor.fontSize": 13,\n  /* 集 */ "fractal.canvas.iconLibraries": [\n${vscodeLibs.map((l) => `    ${JSON.stringify(l)},`).join('\n')}\n  ],\n}\n`);
    }
    if (desktopLibs && desktopLibs.length) { put(dt, JSON.stringify({ fractal: { canvas: { iconLibraries: desktopLibs } } }, null, 2)); }
}

test.describe('DGM-AC-4: icons / place-icon', () => {
    test('DGM-AC-4: icons — VS Code の settings.json（JSONC）とデスクトップ版の設定のアイコン集を、画面のアイコンの一覧と同じ探し方（名前・分類・集の名前・頭文字・略称）で探す', async () => {
        const lib = mkIconLib('list'), lib2 = path.join(tmpRoot, 'icons-list2', 'MyIcons');
        put(path.join(lib2, 'Server.svg'), SVG(32, 32, '#333'));
        writeSettings([lib], [lib2, lib]);
        const all = await dgm({ op: 'icons', limit: 500 });
        expect(all.configured).toBe(true);
        expect(all.libraries.map((l: any) => [l.library, l.status])).toEqual([[lib, 'ok'], [lib2, 'ok']]);
        expect(all.settings.map((s: any) => s.status).sort()).toEqual(['ok', 'ok']);
        // 頭文字（Simple Queue Service → sqs）・略称（Simple Storage Service → s3）・名前・集の名前
        const sqs = await dgm({ op: 'icons', query: 'sqs' });
        expect(sqs.icons.map((x: any) => x.name)).toEqual(['Amazon Simple Queue Service']);
        const s3 = await dgm({ op: 'icons', query: 'S3' });
        expect(s3.icons.map((x: any) => x.name)).toEqual(['Amazon Simple Storage Service']);
        // 画面と同じ探し方（正典 — 画面の canvas.js も CanvasModel.iconSearchText / iconMatches を使う）
        const raw = [lib, lib2, lib];
        const list = await listCanvasIconLibraries(raw);
        for (const q of ['lambda', 'compute', 'aws', 'myicons', 'amazon simple', 'ｓｑｓ']) {
            const got = await dgm({ op: 'icons', query: q, limit: 500 });
            const want = searchCanvasIcons(list, q).map((h) => h.path);
            expect(got.icons.map((x: any) => x.path), q).toEqual(want);
            const screen = list.icons.filter((ic) => CM.iconMatches(CM.iconSearchText(ic.name, ic.category, list.libraries[ic.lib].name), CM.iconSearchTerms(q))).map((ic) => ic.path);
            expect(want, `${q}: 画面の一覧と同じ`).toEqual(screen);
        }
        const one = await dgm({ op: 'icons', library: path.basename(lib2) });
        expect(one.icons.map((x: any) => x.name)).toEqual(['Server']);
        const lim = await dgm({ op: 'icons', limit: 2 });
        expect(lim.icons).toHaveLength(2);
        expect(lim.more).toBeGreaterThan(0);
    });

    test('DGM-AC-4: place-icon — 探す語か library + path でアイコンを置く（画面と同じ大きさ・名前・どの集のどのファイルか。同じアイコンは写しを使い回す）', async () => {
        const lib = mkIconLib('place');
        writeSettings([lib]);
        const n = mkNote('place');
        const r = await dgm({ op: 'place-icon', path: n.canvasPath, expectedHash: hashOf(n.canvasPath), icon: 'ec2', x: 40, y: 80 });
        expect(r.item).toMatchObject({ x: 40, y: 80, w: 64, h: 48, label: 'Amazon EC2', icon: { library: path.basename(lib), path: 'Architecture-Service-Icons_07312025/Arch_Compute/64/Arch_Amazon-EC2_64.svg' } });
        expect(CM.iconItemSize(64, 48)).toEqual({ w: 64, h: 48 });
        const r2 = await dgm({ op: 'place-icon', path: n.canvasPath, library: lib, icon: 'Architecture-Service-Icons_07312025/Arch_Compute/64/Arch_Amazon-EC2_64.svg', x: 200, y: 80, label: 'Web' });
        expect(r2.item.src).toBe(r.item.src);
        expect(r2.item.label).toBe('Web');
        expect(fs.readdirSync(path.join(n.dir, 'images'))).toHaveLength(1);
        const d = readDoc(n.canvasPath);
        expect(CM.isIconImage(CM.findItem(d, r.item.id))).toBe(true);
        expect(d.version).toBeGreaterThanOrEqual(2);
        const amb = await fail('fractal_diagram', { op: 'place-icon', path: n.canvasPath, icon: 'amazon', x: 0, y: 0 });
        expect(amb.code).toBe('AMBIGUOUS');
        expect(amb.candidates.length).toBeGreaterThan(1);
    });

    test('DGM-AC-4: 設定が無い・読めない・集のフォルダが無いときは、わけを返す', async () => {
        writeSettings([]);
        const none = await dgm({ op: 'icons' });
        expect(none.configured).toBe(false);
        expect(none.reason).toMatch(/settings\.json|iconLibraries/);
        const n = mkNote('noset');
        const e1 = await fail('fractal_diagram', { op: 'place-icon', path: n.canvasPath, icon: 's3' });
        expect(e1.code).toBe('NOT_FOUND');
        // 閉じていない JSONC も、VS Code と同じく読める所は読む（"/x" は無いフォルダ — わけを返す）。誤りの所は行と列だけ
        writeSettings([], undefined, { brokenVscode: true });
        const broken = await dgm({ op: 'icons' });
        expect(broken.configured).toBe(true);
        expect(broken.libraries[0]).toMatchObject({ library: '/x', status: 'missing' });
        const bs = broken.settings.find((s: any) => s.app === 'Code');
        expect(bs).toMatchObject({ status: 'ok', count: 1 });
        expect(bs.jsonErrors.length).toBeGreaterThan(0);
        expect(bs.error).toMatch(/行 1・列/);
        writeSettings([path.join(tmpRoot, 'no-such-folder')]);
        const missing = await dgm({ op: 'icons' });
        expect(missing.libraries[0]).toMatchObject({ status: 'missing', reason: expect.stringMatching(/フォルダがありません/) });
    });
    test('DGM-AC-4: アイコンの指定 — library に集の名前（libraryName — AWS など）と path・path だけ（1 つの集にしか無ければ）でも当たる。探す語に 2 つ以上当たれば、語そのものと同じ名前のうちいちばん短い名前（s3 → Amazon Simple Storage Service — Bucket より短い）', async () => {
        const lib = mkIconLib('names');
        put(path.join(lib, 'Resource-Icons_07312025', 'Res_Storage', 'Res_Amazon-Simple-Storage-Service_Bucket_48.svg'), SVG(48, 48, '#7AA116'));
        writeSettings([lib]);
        const ic = await dgm({ op: 'icons', query: 's3' });
        expect(ic.icons.map((x: any) => x.name).sort()).toEqual(['Amazon Simple Storage Service', 'Amazon Simple Storage Service Bucket']);
        const hit = ic.icons.find((x: any) => x.name === 'Amazon Simple Storage Service');
        const n = mkNote('names');
        const byName = await dgm({ op: 'place-icon', path: n.canvasPath, icon: hit.path, library: hit.libraryName });
        expect(byName.item.icon.path).toBe(hit.path);
        const byPath = await dgm({ op: 'place-icon', path: n.canvasPath, icon: hit.path });
        expect(byPath.item.icon.path).toBe(hit.path);
        const d = await dgm({ op: 'diagram', path: n.canvasPath, kind: 'architecture', nodes: [{ id: 'a', icon: { library: hit.libraryName, path: hit.path } }, { id: 'b', icon: 's3' }] });
        const doc = readDoc(n.canvasPath);
        expect(CM.findItem(doc, d.ids.a).icon.path).toBe(hit.path);
        expect(CM.findItem(doc, d.ids.b).icon.path, 's3 は名前のいちばん短い Amazon Simple Storage Service').toBe(hit.path);
        // 長い名前は 2 行まで（語の切れ目で長さがそろう所に改行を入れる — 画面は改行のまま描く）
        expect(CM.findItem(doc, d.ids.b).label).toBe('Amazon Simple\nStorage Service');
    });

    test('DGM-AC-4: 設定 — 誤りのある JSONC も VS Code と同じく読める所は読む（行と列だけを返す — 中身は返さない: 鍵・パスワードを AI に渡さない）。profile ごとの設定・Remote の Machine の設定も探す・見つからなければわけ', async () => {
        writeSettings([]);
        const lib = mkIconLib('jsonc');
        const code = path.join(appBase(), 'Code', 'User', 'settings.json');
        const cursor = path.join(appBase(), 'Cursor', 'User', 'settings.json');
        // カンマの抜け（VS Code は読む）の後に秘密の値
        put(code, `{\n  "editor.fontSize": 14\n  "fractal.awsSecretAccessKey": "AKIAFAKESECRET1234567890abcdefXYZ",\n  "http.proxy": "http://user:p4ssw0rd@proxy.example:8080",\n  "fractal.canvas.iconLibraries": [${JSON.stringify(lib)}]\n}\n`);
        // 引用符の無い値（読めない所）だけで鍵の無いファイル
        put(cursor, '{ "cursor.apiKey": sk-live-THIS-IS-A-FAKE-KEY-123456 }');
        try {
            const r = await c.call('fractal_diagram', { op: 'icons', query: 'sqs' });
            expect(r.isError).toBe(false);
            expect(r.text, '中身（秘密の値）を返さない').not.toMatch(/AKIAFAKE|p4ssw0rd|sk-live/);
            expect(r.json.configured).toBe(true);
            expect(r.json.icons.map((x: any) => x.name)).toEqual(['Amazon Simple Queue Service']);
            const sc = r.json.settings.find((s: any) => s.app === 'Code');
            expect(sc).toMatchObject({ status: 'ok', count: 1 });
            expect(sc.jsonErrors[0]).toMatchObject({ line: 3, column: 3 });
            const cu = r.json.settings.find((s: any) => s.app === 'Cursor');
            expect(cu.status).toBe('invalid');
            expect(cu.error).toMatch(/行 1・列/);
        } finally {
            fs.rmSync(cursor, { force: true });
            fs.rmSync(code, { force: true });
        }
        // profile ごとの設定（名前は globalStorage/storage.json）・Remote の Machine の設定（spec 20261216-0347-icon-library-manager: 前の設定は置き場が
        // まだ無いときに移る — 上で移った置き場を消してから）
        resetIconStore();
        const prof = path.join(appBase(), 'Code', 'User', 'profiles', '-3f2a9c', 'settings.json');
        const storage = path.join(appBase(), 'Code', 'User', 'globalStorage', 'storage.json');
        const machine = path.join(home, '.vscode-server', 'data', 'Machine', 'settings.json');
        const lib2 = path.join(tmpRoot, 'icons-remote', 'Remote');
        put(path.join(lib2, 'Server.svg'), SVG(32, 32, '#333'));
        put(prof, JSON.stringify({ 'fractal.canvas.iconLibraries': [lib] }));
        put(storage, JSON.stringify({ userDataProfiles: [{ location: '-3f2a9c', name: 'Work' }] }));
        put(machine, JSON.stringify({ 'fractal.canvas.iconLibraries': [lib2] }));
        try {
            const r = await dgm({ op: 'icons', limit: 500 });
            expect(r.configured).toBe(true);
            expect(r.libraries.map((l: any) => l.library).sort()).toEqual([lib, lib2].sort());
            expect(r.settings.find((s: any) => s.app === 'Code（profile: Work）')).toMatchObject({ status: 'ok', count: 1 });
            expect(r.settings.find((s: any) => /Remote（\.vscode-server/.test(s.app))).toMatchObject({ status: 'ok', count: 1 });
        } finally {
            for (const f of [prof, storage, machine]) { fs.rmSync(f, { force: true }); }
        }
        resetIconStore();
        const none = await dgm({ op: 'icons' });
        expect(none.configured).toBe(false);
        expect(none.reason).toMatch(/profile/);
        expect(none.reason).toMatch(/Remote/);
    });

    test('DGM-AC-4: dryRun と本番で同じアイコンの写しの扱いが同じ（同じ中身の写しがあれば、dryRun も新しく作ると言わずに使い回す）', async () => {
        const lib = mkIconLib('dry');
        writeSettings([lib]);
        const n = mkNote('dry-icon');
        const real = await dgm({ op: 'place-icon', path: n.canvasPath, icon: 'ec2' });
        const dry = await dgm({ op: 'place-icon', path: n.canvasPath, icon: 'ec2', dryRun: true });
        expect(dry.item.src).toBe(real.item.src);
        expect(dry.created || []).toEqual([]);
        const dd = await dgm({ op: 'diagram', path: n.canvasPath, kind: 'architecture', nodes: [{ id: 'a', icon: 'ec2' }], dryRun: true });
        expect(dd.created || [], 'diagram の dryRun も同じ').toEqual([]);
        const real2 = await dgm({ op: 'place-icon', path: n.canvasPath, icon: 'ec2' });
        expect(real2.item.src).toBe(real.item.src);
        expect(fs.readdirSync(path.join(n.dir, 'images'))).toHaveLength(1);
    });
});

// ─── check・tidy ─────────────────────────────────────────

test.describe('DGM-AC-2: check / tidy', () => {
    test('DGM-AC-2: check はわざと崩した図の重なり・はみ出し・線の交差・item を横切る線・格子からのずれ・小さすぎる文字を全部返す（非表示のレイヤーのものは数えない・範囲を frame / ids で絞れる）', async () => {
        const shape = (id: string, x: number, y: number, w: number, h: number, text = id, extra: object = {}) => ({ id, type: 'shape', shape: 'rect', x, y, w, h, text, color: 'blue', ...extra });
        const n = mkNote('broken', {
            version: 3,
            layers: [{ id: 'Lb', name: 'Base', visible: true, locked: false }, { id: 'Lh', name: 'Hidden', visible: false, locked: false }],
            items: [
                shape('a', 0, 0, 160, 64), shape('b', 80, 32, 160, 64),
                shape('c', 400, 0, 128, 48, 'これはとても長い文字なので箱に入らずにはみ出してしまう文字です。もっと長くします。'),
                shape('p1', 0, 400, 64, 48), shape('p2', 400, 600, 64, 48), shape('p3', 0, 600, 64, 48), shape('p4', 400, 400, 64, 48),
                shape('q1', 800, 0, 64, 48), shape('m', 1000, -8, 64, 64), shape('q2', 1200, 0, 64, 48),
                shape('g', 803, 401, 160, 64),
                shape('big', 0, 1000, 640, 480, 'A'),
                { id: 'fr', type: 'frame', x: 1600, y: 0, w: 200, h: 200, text: 'とても長いフレームの名前なので枠からはみ出します' },
                shape('cross', 1760, 40, 160, 64),
                shape('hid', 10, 10, 100, 40, 'hidden', { layer: 'Lh' }),
                shape('d1', 2400, 0, 64, 48), shape('d2', 2560, 0, 64, 48),
                // 線のラベルがフレームの名前（枠の上の 1 行）を隠す
                { id: 'fl', type: 'frame', x: 3000, y: 200, w: 400, h: 200, text: 'Inner frame name' }, shape('l1', 3008, 200, 32, 16, ''), shape('l2', 3200, 200, 32, 16, ''),
            ],
            edges: [
                { id: 'x1', from: 'p1', to: 'p2' }, { id: 'x2', from: 'p3', to: 'p4' },
                { id: 't1', from: 'q1', to: 'q2' },
                // 遠回り: すぐ横の箱へ、下へ 800px 回り込む直角の手動の線
                { id: 'dt', from: 'd1', to: 'd2', route: 'elbow', manual: true, points: [{ x: 2432, y: 800 }, { x: 2592, y: 800 }] },
                { id: 'lb', from: 'l1', to: 'l2', label: '名前に重なるラベル' },
            ],
        });
        const r = await dgm({ op: 'check', path: n.canvasPath });
        expect(r.ok).toBe(false);
        const of = (kind: string) => r.issues.filter((i: any) => i.kind === kind);
        expect(of('overlap').some((i: any) => i.ids.includes('a') && i.ids.includes('b'))).toBe(true);
        expect(of('overflow').some((i: any) => i.ids.includes('c'))).toBe(true);
        expect(of('overflow').some((i: any) => i.ids.includes('fr') && i.ids.length === 1)).toBe(true);   // 名前が枠より長い
        expect(of('overflow').some((i: any) => i.ids.includes('cross') && i.ids.includes('fr'))).toBe(true);   // 枠をまたぐ
        expect(of('edge-crossing').some((i: any) => i.edges.includes('x1') && i.edges.includes('x2'))).toBe(true);
        expect(of('edge-through-item').some((i: any) => i.ids.includes('m') && i.edges.includes('t1'))).toBe(true);
        expect(of('off-grid').some((i: any) => i.ids.includes('g'))).toBe(true);
        expect(of('text-too-small').some((i: any) => i.ids.includes('big'))).toBe(true);
        expect(of('edge-detour').some((i: any) => i.edges.includes('dt'))).toBe(true);
        expect(of('overlap').some((i: any) => i.ids.includes('fl') && i.edges.includes('lb')), '線のラベルがフレームの名前に重なる').toBe(true);
        expect(of('edge-detour').some((i: any) => i.edges.includes('t1') || i.edges.includes('x1')), 'ふつうの線は遠回りでない').toBe(false);
        for (const k of CHK.KINDS) { expect(r.counts[k], k).toBeGreaterThan(0); }
        expect(r.issues.some((i: any) => i.ids.includes('hid')), '非表示のレイヤーの item は数えない').toBe(false);
        // 範囲を絞る
        const only = await dgm({ op: 'check', path: n.canvasPath, ids: ['g'] });
        expect(only.issues.map((i: any) => i.kind)).toEqual(['off-grid']);
        const inFrame = await dgm({ op: 'check', path: n.canvasPath, frame: 'fr' });
        expect(inFrame.issues.every((i: any) => i.ids.includes('fr') || i.ids.includes('cross'))).toBe(true);
        // 直した図は 0（同じ判定 — 生成した図）
        const g = mkNote('clean');
        const made = await dgm({ op: 'diagram', path: g.canvasPath, ...gen('flow', 12) });
        expect((await dgm({ op: 'check', path: g.canvasPath, frame: made.diagram.frame })).total).toBe(0);
    });

    test('DGM-AC-2: tidy は崩した図（動かした・大きさを変えた・格子から外れた・線でつながっていない item・入れ子のフレームの中の item）を並べ直して揃え、check の問題を 0 にする（frame・ids）', async () => {
        test.setTimeout(60000);
        const n = mkNote('tidy');
        const made = await dgm({ op: 'diagram', path: n.canvasPath, ...gen('architecture', 12) });
        const frame = made.diagram.frame;
        // 崩す: 動かす（重ねる・格子から外す）・大きさを変える・フレームの中に線でつながっていない付箋
        const ids = Object.values(made.ids) as string[];
        const fb = CM.findItem(readDoc(n.canvasPath), frame);
        const ops: any[] = ids.slice(0, 6).map((id, i) => ({ op: 'move', ids: [id], dx: (i % 2 ? 37 : -29) + i * 3, dy: (i % 3) * 21 + 5 }));
        ops.push({ op: 'resize', id: ids[6], w: 333, h: 77 });
        ops.push({ op: 'add', type: 'sticky', x: fb.x + 40, y: fb.y + 40, text: 'メモ（つながっていない）', ref: 'memo' });
        const w1 = await ok('fractal_canvas', { path: n.canvasPath, ops });
        const broken = await dgm({ op: 'check', path: n.canvasPath, frame });
        expect(broken.total).toBeGreaterThan(0);
        // 崩した後の入れ子（キャンバスではフレームに収まっているものがフレームの中身 — tidy はそれを保つ）
        const db0 = readDoc(n.canvasPath);
        const within = (o: any, i: any) => i.x >= o.x && i.y >= o.y && i.x + i.w <= o.x + o.w && i.y + i.h <= o.y + o.h;
        const groupFrames = Object.values(made.groups) as string[];
        const containedBefore = groupFrames.flatMap((fid) => ids.filter((id) => within(CM.findItem(db0, fid), CM.findItem(db0, id))).map((id) => [fid, id]));
        expect(containedBefore.length).toBeGreaterThan(0);
        const t = await dgm({ op: 'tidy', path: n.canvasPath, expectedHash: w1.contentHash, frame });
        expect(t.tidy.kind).toBe('architecture');
        expect(t.check.total, JSON.stringify(t.check.issues.slice(0, 5))).toBe(0);
        const d = readDoc(n.canvasPath);
        expect(offGrid(d)).toEqual([]);
        const f2 = CM.findItem(d, frame);
        const inside = (o: any, i: any) => i.x >= o.x && i.y >= o.y && i.x + i.w <= o.x + o.w && i.y + i.h <= o.y + o.h;
        const memo = CM.findItem(d, w1.refs.memo);
        expect(inside(f2, memo), 'つながっていない item もフレームの中に並ぶ').toBe(true);
        // 入れ子: 崩した後にグループのフレームに収まっていたノードは、並べ直した後もそのフレームの中
        for (const [fid, id] of containedBefore) { expect(inside(CM.findItem(d, fid), CM.findItem(d, id)), `${fid} の ${id}`).toBe(true); }
        expect(CHK.checkCanvas(d, {}).total).toBe(0);
        // 同じ図をもう一度 tidy しても同じ（揃った図はそのまま）
        const t2 = await dgm({ op: 'tidy', path: n.canvasPath, frame });
        expect(t2.contentHash).toBe(t.contentHash);
        // ids: フレームの無い item をその場で並べ直す
        const m = mkNote('tidy-ids', {
            version: 3,
            items: [
                { id: 'a', type: 'shape', shape: 'rect', x: 13, y: 7, w: 100, h: 40, text: 'Alpha', color: 'blue' },
                { id: 'b', type: 'shape', shape: 'rect', x: 50, y: 20, w: 300, h: 300, text: 'Beta', color: 'blue' },
                { id: 'c', type: 'shape', shape: 'rect', x: 31, y: 400, w: 90, h: 30, text: 'Gamma', color: 'blue' },
                { id: 'z', type: 'sticky', x: 2000, y: 2000, w: 160, h: 120, text: 'そのまま' },
            ],
            edges: [{ id: 'ab', from: 'a', to: 'b' }, { id: 'bc', from: 'b', to: 'c' }],
        });
        const tm = await dgm({ op: 'tidy', path: m.canvasPath, ids: ['a', 'b', 'c'] });
        expect(tm.check.total, JSON.stringify(tm.check.issues)).toBe(0);
        const dm = readDoc(m.canvasPath);
        expect(CM.findItem(dm, 'z')).toMatchObject({ x: 2000, y: 2000 });
        expect(CM.findEdge(dm, 'ab').route).toBe('elbow');
        // シーケンス図は作り直す（tidy は断る）
        const s = mkNote('tidy-seq');
        const ms = await dgm({ op: 'diagram', path: s.canvasPath, kind: 'sequence', nodes: [{ id: 'a' }, { id: 'b' }], edges: [{ from: 'a', to: 'b' }] });
        expect((await fail('fractal_diagram', { op: 'tidy', path: s.canvasPath, frame: ms.diagram.frame })).message).toMatch(/sequence/);
    });
    test('DGM-AC-2: check は見たものを返し、見ていなければ ok にしない（フレームが非表示のレイヤー・無い id・何も無いキャンバス）', async () => {
        const n = mkNote('check-hidden', {
            version: 3,
            layers: [{ id: 'L1', name: 'base', visible: true, locked: false }, { id: 'L2', name: 'hid', visible: false, locked: false }],
            items: [
                { id: 'F', type: 'frame', x: 0, y: 0, w: 320, h: 200, text: 'F', layer: 'L2' },
                { id: 'a', type: 'shape', shape: 'rect', x: 16, y: 16, w: 128, h: 48, text: 'A', layer: 'L2' },
                { id: 'b', type: 'shape', shape: 'rect', x: 32, y: 32, w: 128, h: 48, text: 'B', layer: 'L2' },
                { id: 'v', type: 'shape', shape: 'rect', x: 400, y: 0, w: 128, h: 48, text: 'V', layer: 'L1' },
            ],
            edges: [],
        });
        const hidden = await dgm({ op: 'check', path: n.canvasPath, frame: 'F' });
        expect(hidden).toMatchObject({ ok: false, total: 0, notChecked: { hidden: ['F'], missing: [] } });
        expect(hidden.scope.items).toBe(0);
        expect(hidden.reason).toMatch(/非表示のレイヤー/);
        const missing = await dgm({ op: 'check', path: n.canvasPath, ids: ['v', 'nope'] });
        expect(missing).toMatchObject({ ok: false, notChecked: { hidden: [], missing: ['nope'] } });
        expect(missing.scope.items).toBe(1);
        const good = await dgm({ op: 'check', path: n.canvasPath, ids: ['v'] });
        expect(good.ok).toBe(true);
        const e = mkNote('check-empty');
        const empty = await dgm({ op: 'check', path: e.canvasPath });
        expect(empty.ok).toBe(false);
        expect(empty.reason).toMatch(/0 個/);
        // tidy の返り値の check も同じ（非表示のフレームを並べ直しても、見ていないので ok にしない）
        const t = await dgm({ op: 'tidy', path: n.canvasPath, frame: 'F' });
        expect(t.check.ok).toBe(false);
    });

    test('DGM-AC-2: tidy は時間の流れの図を断る（diagram で作り直す — 書かない）・端が点の線は付いた item と一緒に動く（元の所へ伸びない）', async () => {
        const n = mkNote('tidy-tl');
        const r = await dgm({ op: 'diagram', path: n.canvasPath, kind: 'timeline', name: 'ロードマップ', nodes: [{ id: 'a', label: '企画', date: '2026-01' }, { id: 'b', label: 'β 版', date: '2026-06', type: 'milestone' }, { id: 'c', label: '1.0', date: '2026-12' }] });
        const before = fs.readFileSync(n.canvasPath);
        const e = await fail('fractal_diagram', { op: 'tidy', path: n.canvasPath, frame: r.diagram.frame });
        expect(e.code).toBe('INVALID');
        expect(e.message).toMatch(/timeline/);
        expect(fs.readFileSync(n.canvasPath).equals(before)).toBe(true);
        // 端が点の線: 並べ直して item が動いたら、点の端も同じだけ動く
        const m = mkNote('tidy-point', {
            version: 3,
            items: [
                { id: 'a', type: 'shape', shape: 'rect', x: 1000, y: 1000, w: 128, h: 48, text: 'A' },
                { id: 'b', type: 'shape', shape: 'rect', x: 1400, y: 1300, w: 128, h: 48, text: 'B' },
            ],
            edges: [{ id: 'ab', from: 'a', to: 'b' }, { id: 'free', from: 'b', toPoint: { x: 1700, y: 1324 } }],
        });
        const d0 = readDoc(m.canvasPath);
        const b0 = CM.findItem(d0, 'b'), p0 = CM.findEdge(d0, 'free').toPoint;
        await dgm({ op: 'tidy', path: m.canvasPath, ids: ['a', 'b'] });
        const d1 = readDoc(m.canvasPath);
        const b1 = CM.findItem(d1, 'b'), p1 = CM.findEdge(d1, 'free').toPoint;
        expect(b1.x !== b0.x || b1.y !== b0.y, 'b が動いた').toBe(true);
        expect({ dx: p1.x - p0.x, dy: p1.y - p0.y }).toEqual({ dx: b1.x - b0.x, dy: b1.y - b0.y });
    });

    test('DGM-AC-2: フレームの中身は正典 canvas-model の itemsInRect（画面がフレームと一緒に動かす中身と同じ）— 枠から少しでも出た item は中に数えない（check の範囲・はみ出し・tidy）', async () => {
        const n = mkNote('frame-contents', {
            version: 3,
            items: [
                { id: 'F', type: 'frame', x: 0, y: 0, w: 400, h: 304, text: 'F' },
                { id: 'in', type: 'shape', shape: 'rect', x: 16, y: 40, w: 128, h: 48, text: 'in' },
                { id: 'out', type: 'shape', shape: 'rect', x: 272.25, y: 40, w: 128, h: 48, text: 'out' },
            ],
            edges: [],
        });
        const d = readDoc(n.canvasPath);
        const canonical = CM.itemsInRect(d, { x: 0, y: 0, w: 400, h: 304 }, true);
        expect(canonical).toContain('in');
        expect(canonical).not.toContain('out');
        const r = await dgm({ op: 'check', path: n.canvasPath, frame: 'F' });
        expect(r.scope.items, 'F と in だけ').toBe(2);
        expect(r.issues.some((i: any) => i.kind === 'overflow' && i.ids.includes('out') && i.ids.includes('F')), '枠をまたぐ').toBe(true);
        await dgm({ op: 'tidy', path: n.canvasPath, frame: 'F' });
        const d2 = readDoc(n.canvasPath);
        expect(CM.findItem(d2, 'out')).toMatchObject({ x: 272.25, y: 40 });
    });
});

// ─── DGM-AC-3: preview（tool の口 — 絵の中身の細かい確かめは canvas-diagram-preview.spec.ts）─────────

/** PNG（8bit・RGB / RGBA・インターレース無し — resvg の出す形）を画素に戻す */
function decodePng(buf: Buffer): { w: number; h: number; px: (x: number, y: number) => number[] } {
    expect(buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])), 'PNG の頭').toBe(true);
    expect(buf.toString('ascii', 12, 16)).toBe('IHDR');
    const w = buf.readUInt32BE(16), h = buf.readUInt32BE(20), depth = buf[24], ctype = buf[25], interlace = buf[28];
    expect({ depth, interlace }).toEqual({ depth: 8, interlace: 0 });
    const bpp = ctype === 6 ? 4 : ctype === 2 ? 3 : 0;
    expect(bpp, `色の形 ${ctype}`).toBeGreaterThan(0);
    const idat: Buffer[] = [];
    for (let o = 8; o + 8 <= buf.length;) {
        const len = buf.readUInt32BE(o), type = buf.toString('ascii', o + 4, o + 8);
        if (type === 'IDAT') { idat.push(buf.subarray(o + 8, o + 8 + len)); }
        o += 12 + len;
    }
    const raw = zlib.inflateSync(Buffer.concat(idat));
    const stride = w * bpp, out = Buffer.alloc(h * stride);
    for (let y = 0; y < h; y++) {
        const f = raw[y * (stride + 1)], base = y * (stride + 1) + 1;
        for (let i = 0; i < stride; i++) {
            const a = i >= bpp ? out[y * stride + i - bpp] : 0, b = y ? out[(y - 1) * stride + i] : 0, cc = y && i >= bpp ? out[(y - 1) * stride + i - bpp] : 0;
            let v = raw[base + i];
            if (f === 1) { v += a; } else if (f === 2) { v += b; } else if (f === 3) { v += (a + b) >> 1; } else if (f === 4) {
                const p = a + b - cc, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - cc);
                v += pa <= pb && pa <= pc ? a : pb <= pc ? b : cc;
            }
            out[y * stride + i] = v & 255;
        }
    }
    return { w, h, px: (x, y) => { const o = y * stride + x * bpp; return [out[o], out[o + 1], out[o + 2]]; } };
}
const sameColor = (p: number[], q: number[]) => p.every((v, i) => Math.abs(v - q[i]) <= 3);

test.describe('DGM-AC-3: preview（tool）', () => {
    test('DGM-AC-3: preview は図の PNG を MCP の image（image/png・base64）で返し、width・height・scale・rect・warnings を文字で一緒に返す（キャンバス全体・frame・rect・maxSide — 読むだけ）', async () => {
        test.setTimeout(60000);
        const n = mkNote('preview');
        const made = await dgm({
            op: 'diagram', path: n.canvasPath, kind: 'architecture', name: '注文の構成',
            nodes: [{ id: 'u', label: 'お客様', type: 'user' }, { id: 'api', label: 'API Gateway', group: 'aws' }, { id: 'fn', label: '注文を受ける関数', group: 'aws' }, { id: 'db', label: '注文の表', type: 'database', group: 'aws' }],
            groups: [{ id: 'aws', label: 'AWS（東京）' }],
            edges: [{ from: 'u', to: 'api', label: 'HTTPS' }, { from: 'api', to: 'fn' }, { from: 'fn', to: 'db' }],
        });
        const before = fs.readFileSync(n.canvasPath);
        const call = (args: object) => c.call('fractal_diagram', { op: 'preview', path: n.canvasPath, ...args });
        const image = (r: any) => {
            expect(r.isError, r.text.slice(0, 600)).toBe(false);
            expect(r.content.map((x: any) => x.type), '文字（大きさ・倍率・警告）と絵').toEqual(['text', 'image']);
            const img = r.content[1] as any;
            expect(img.mimeType).toBe('image/png');
            expect(typeof img.data).toBe('string');
            const png = decodePng(Buffer.from(img.data, 'base64'));
            expect({ w: png.w, h: png.h }).toEqual({ w: r.json.width, h: r.json.height });
            return png;
        };
        // キャンバス全体（倍率 1 — 小さい図は縮めない・拡大しない）
        const all = await call({});
        const pa = image(all);
        expect(all.json).toMatchObject({ ok: true, op: 'preview', absPath: n.canvasPath, contentHash: hashOf(n.canvasPath), scale: 1, scope: 'canvas', items: Object.keys(made.ids).length + 2 });
        expect(Array.isArray(all.json.warnings)).toBe(true);
        expect(all.json.warnings.filter((w: any) => !/font/.test(w.code))).toEqual([]);
        expect(all.json.image, '絵は image の中だけ（文字に base64 を入れない）').toBeUndefined();
        // 描いた中身: ノードの箱の中は、ノードのすぐ外（グループの中の地）と違う色
        const doc = readDoc(n.canvasPath);
        const at = (p: ReturnType<typeof decodePng>, r: any, wx: number, wy: number) => p.px(Math.floor((wx - r.x) * all.json.scale), Math.floor((wy - r.y) * all.json.scale));
        for (const k of ['api', 'fn']) {
            const it = CM.findItem(doc, made.ids[k]);
            expect(sameColor(at(pa, all.json.rect, it.x + 6, it.y + 6), at(pa, all.json.rect, it.x - 6, it.y + 6)), `${k} の箱が描かれている`).toBe(false);
        }
        // frame: そのフレームと上の名前の範囲だけ
        const box = made.diagram.box;
        const fr = await call({ frame: made.diagram.frame });
        image(fr);
        expect(fr.json).toMatchObject({ scope: 'frame', frame: made.diagram.frame, scale: 1 });
        expect(fr.json.rect.x).toBeLessThanOrEqual(box.x);
        expect(fr.json.rect.y).toBeLessThanOrEqual(box.y - 13);
        expect(fr.json.rect.x + fr.json.rect.w).toBeGreaterThanOrEqual(box.x + box.w);
        expect(fr.json.rect.y + fr.json.rect.h).toBeGreaterThanOrEqual(box.y + box.h);
        // rect + maxSide: 範囲だけ・長い辺を縮めて scale と warnings（読めないほど縮めたら範囲を絞る hint）
        const sm = await call({ rect: { x: box.x, y: box.y, w: box.w, h: box.h }, maxSide: 64 });
        const ps = image(sm);
        expect(sm.json.scope).toBe('rect');
        expect(sm.json.rect).toEqual({ x: box.x, y: box.y, w: box.w, h: box.h });
        expect(Math.max(ps.w, ps.h)).toBeLessThanOrEqual(64);
        expect(sm.json.scale).toBeCloseTo(64 / Math.max(box.w, box.h), 5);
        expect(sm.json.warnings.map((w: any) => w.code)).toContain('scaled-down');
        expect(sm.json.hint).toMatch(/frame か rect/);
        // 何も無い所の rect は地の色だけ
        const empty = await call({ rect: { x: box.x + box.w + 4000, y: box.y, w: 200, h: 100 } });
        const pe = image(empty);
        const bg = pe.px(0, 0);
        for (const [x, y] of [[10, 10], [100, 50], [199, 99]]) { expect(sameColor(pe.px(x, y), bg)).toBe(true); }
        // 読むだけ: キャンバスは変わらない
        expect(fs.readFileSync(n.canvasPath).equals(before)).toBe(true);
        // 空のキャンバス: 絵は返し、warnings に empty
        const e = mkNote('preview-empty');
        const er = await c.call('fractal_diagram', { op: 'preview', path: e.canvasPath });
        image(er);
        expect(er.json.warnings.map((w: any) => w.code)).toContain('empty');
        // 断る: path 無し・無いフレーム・フレームでない id・形の違う rect・範囲の外の maxSide・知らない欄（綴りの違い）
        expect((await fail('fractal_diagram', { op: 'preview' })).code).toBe('INVALID');
        expect((await fail('fractal_diagram', { op: 'preview', path: n.canvasPath, frame: 'nope' })).code).toBe('NOT_FOUND');
        expect((await fail('fractal_diagram', { op: 'preview', path: n.canvasPath, frame: made.ids.api })).code).toBe('INVALID');
        for (const bad of [{ rect: { x: 0, y: 0, w: 0, h: 10 } }, { rect: { x: 0, y: 0, w: 10 } }, { maxSide: 32 }, { maxSide: 4096 }, { maxside: 512 }]) {
            const r = await call(bad);
            expect(r.isError, JSON.stringify(bad)).toBe(true);
        }
    });

    test('DGM-AC-3: 絵の文字の幅・折り返しは並べる側と同じ見積もり（正典 canvas-text-metrics — canvas-svg-render の estimateTextWidth・wrapLines）', () => {
        // 写しの折り返し（別の禁則・括弧・半角カナ・絵文字の並び・ハイフンの扱い）だと、ここの字の並びで行が変わる（2026-12-16 に確かめた）
        const samples = ['注文を受けて在庫を確かめ、決済して発送の手配をする', 'Receive order and check the stock level before charging the card', 'API Gateway（REST）→ Lambda',
            'Amazon Simple Storage Service (S3)', 'ユーザー認証（Cognito）・ﾊﾝｶｸ・한국어・😀', 'W'.repeat(40) + ' iiii lll', 'ABC（DEF）GHI「JKL」MNO',
            '👨‍👩‍👧‍👦 家族の絵文字 👍🏽 と 🇯🇵 の旗', 'version 1.2.3-beta (build #45) — released', 'e-mail: someone@example.com, phone: 03-1234-5678', '  先頭の空白\n\n改行のあと'];
        for (const px of [12, 13, 14, 16]) {
            for (const bold of [false, true]) {
                for (const s of samples) {
                    expect(SR.estimateTextWidth(s, px, bold ? 700 : 400), `${s} ${px} ${bold}`).toBe(TM.textWidth(s, px, bold));
                    for (const w of [72, 104, 136, 232]) {
                        expect(SR.wrapLines(s, w, px, bold ? 700 : 400), `${s} ${px} ${bold} ${w}`).toEqual(TM.wrapLines(s, w, px, bold).map((l: any) => l.text.replace(/\s+$/, '')));
                    }
                }
            }
        }
    });
    test('DGM-AC-3: preview — 画素の多すぎる画像（16000 × 16000 の小さな PNG）は読まずに枠だけ描いて warnings（image-too-large）・すぐ返り、そのあともふつうに描ける', async () => {
        test.setTimeout(60000);
        const n = mkNote('huge-img', { items: [{ id: 'img', type: 'image', x: 0, y: 0, w: 400, h: 400, src: 'images/big.png' }, { id: 's', type: 'sticky', x: 450, y: 0, w: 160, h: 100, text: 'hello' }] });
        put(path.join(n.dir, 'images', 'big.png'), bigBlankPng(16000, 16000));
        expect(fs.statSync(path.join(n.dir, 'images', 'big.png')).size).toBeLessThan(200 * 1024);
        const t0 = Date.now();
        const r = await c.call('fractal_diagram', { op: 'preview', path: n.canvasPath });
        expect(r.isError, r.text.slice(0, 300)).toBe(false);
        expect(Date.now() - t0).toBeLessThan(10000);
        expect(r.json.warnings.map((w: any) => w.code)).toContain('image-too-large');
        const again = await c.call('fractal_diagram', { op: 'preview', path: n.canvasPath, rect: { x: 440, y: -10, w: 200, h: 120 } });
        expect(again.isError).toBe(false);
    });
});

test.describe('DGM-AC-5', () => {
    test('DGM-AC-5 TC-PERF-01: 200 ノードの図（流れ図・入れ子のグループの構成図）を 2 秒以内に並べる（MCP の呼び出し — 読む・並べる・置く・書く・check まで）', async () => {
        for (const kind of ['flow', 'architecture', 'class']) {
            const n = mkNote('perf-' + kind);
            const t0 = Date.now();
            const r = await dgm({ op: 'diagram', path: n.canvasPath, ...gen(kind, 200) });
            const ms = Date.now() - t0;
            expect(Object.keys(r.ids)).toHaveLength(200);
            expect(ms, `${kind}: ${ms}ms`).toBeLessThan(2000);
        }
    });
    test('DGM-AC-5: 並べる部品は別のスレッド — 線の多い図を並べている間もほかの tool はすぐ返る。時間の上限（FRACTAL_DIAGRAM_LAYOUT_TIMEOUT_MS）を超えたら止めて INVALID（layout-timeout — 図を分ける）・次の図はふつうに並ぶ', async () => {
        test.setTimeout(120000);
        await withClient({ FRACTAL_DIAGRAM_LAYOUT_TIMEOUT_MS: '1500' }, async (cl) => {
            const n = mkNote('timeout');
            const before = fs.readFileSync(n.canvasPath);
            const t0 = Date.now();
            const big = cl.call('fractal_diagram', { op: 'diagram', path: n.canvasPath, ...denseSpec(100, 300) });
            await sleep(400);
            const t1 = Date.now();
            const s = await cl.call('fractal_structure', {});
            expect(s.isError).toBe(false);
            expect(Date.now() - t1, '並べている間もほかの tool はすぐ返る').toBeLessThan(800);
            const r = await big;
            expect(r.isError).toBe(true);
            expect(r.json.error).toMatchObject({ code: 'INVALID', reason: 'layout-timeout', timeoutMs: 1500 });
            expect(Date.now() - t0).toBeLessThan(6000);
            expect(fs.readFileSync(n.canvasPath).equals(before), '書かない').toBe(true);
            const next = await cl.call('fractal_diagram', { op: 'diagram', path: n.canvasPath, ...gen('flow', 12) });
            expect(next.isError, next.text.slice(0, 300)).toBe(false);
        });
    });
});

test.describe('DGM-AC-6', () => {
    test('DGM-AC-6: ELK のライセンスの写しが plugin にあり、ELK は MCP の bundle にだけ入る（拡張機能の src・bundle は読まない）。skill に図の種類ごとの作り方・見た目の決まり・手順・悪い例がある', () => {
        const lic = path.join(ROOT, 'agent-capability/plugin/licenses/elkjs-EPL-2.0.txt');
        expect(fs.existsSync(lic)).toBe(true);
        const text = fs.readFileSync(lic, 'utf8');
        expect(text).toMatch(/elkjs/);
        expect(text).toMatch(/Eclipse Public License - v 2\.0/);
        expect(text).toMatch(/DEFINITIONS/);
        // ELK は MCP の bundle に入り、拡張機能の src は elkjs を読まない（bundle も — あれば）
        const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'agent-capability/server-src/package.json'), 'utf8'));
        expect(pkg.dependencies.elkjs).toMatch(/^\d+\.\d+\.\d+$/);
        // ELK は別のスレッドで動かす worker の bundle（plugin/server/elk-worker.mjs）にだけ入る（server.mjs には入らない）
        const worker = path.join(path.dirname(MCP_SERVER), 'elk-worker.mjs');
        expect(fs.existsSync(worker), 'plugin/server/elk-worker.mjs').toBe(true);
        expect(fs.readFileSync(worker, 'utf8')).toMatch(/org\.eclipse\.elk/);
        expect(fs.readFileSync(MCP_SERVER, 'utf8')).not.toMatch(/org\.eclipse\.elk/);
        const srcFiles: string[] = [];
        const walk = (d: string) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) { walk(p); } else if (/\.(ts|js|mjs)$/.test(e.name)) { srcFiles.push(p); } } };
        walk(path.join(ROOT, 'src'));
        const users = srcFiles.filter((f) => /from ['"]elkjs|require\(['"]elkjs/.test(fs.readFileSync(f, 'utf8')));
        expect(users, '拡張機能・画面のコードは elkjs を読まない（正典は layout を受け取る）').toEqual([]);
        for (const out of ['out/extension.js', 'out/shared/canvas-diagram.js']) {
            const p = path.join(ROOT, out);
            if (fs.existsSync(p)) { expect(fs.readFileSync(p, 'utf8'), out).not.toMatch(/org\.eclipse\.elk/); }
        }
        // skill の手引き
        const skill = fs.readFileSync(path.join(ROOT, 'agent-capability/plugin/skills/fractal/SKILL.md'), 'utf8');
        expect(skill).toMatch(/\[references\/diagram\.md\]\(references\/diagram\.md\)/);
        const guide = fs.readFileSync(path.join(ROOT, 'agent-capability/plugin/skills/fractal/references/diagram.md'), 'utf8');
        for (const h of ['流れ図', '構成図', '木・マインドマップ', 'シーケンス図', '時間の流れ', 'カードの並び', 'クラス図・ER 図']) { expect(guide, h).toMatch(new RegExp('### ' + h)); }
        expect(guide).toMatch(/## 見た目の決まり/);
        expect(guide).toMatch(/## 手順（diagram → check → preview → 直す）/);
        expect(guide).toMatch(/## 悪い例/);
        expect(guide).toMatch(/op:"icons"/);
        // preview の引数と返り値（tool の preview と同じ名前）
        for (const k of ['op:"preview"', 'maxSide', 'rect: {x, y, w, h}', 'scale', 'warnings', 'scaled-down', 'diagram.frame']) { expect(guide, k).toContain(k); }
        for (const k of ['standard', 'soft', 'mono', 'primary', 'attention', '8px']) { expect(guide).toContain(k); }
        // tool の説明も手引きへ
        const serverSrc = fs.readFileSync(path.join(ROOT, 'agent-capability/server-src/src/server.mjs'), 'utf8');
        expect(serverSrc).toMatch(/reg\('fractal_diagram'/);
        // MCP の instructions（最初に読む案内）にも fractal_diagram（書き込みの tool の並び・図は fractal_diagram で描く）
        expect(serverSrc).toMatch(/書き込み（[^）]*fractal_canvas \/ fractal_diagram[^）]*）は expectedHash/);
        expect(serverSrc).toMatch(/図（構成図・流れ図など — 座標を計算しない）は fractal_diagram/);
    });
});

// ─── DGM-AC-8: グループのアイコンフレーム（ユーザー依頼 2026-12-16）─────────────
//
// 図のグループ（フレーム）は、アイコンがあればアイコンフレーム（角のアイコン・直角・実線・アイコンのいちばん多い色 — 画面の「フレームにする」と
// 同じ形: 正典 iconToFrame / setFrameStyle）。group.icon（探す語・{ library, path }）を渡せばそれ、ノードのどれかが集のアイコンを使う図（種類は
// 問わない）で渡していなければ、置き場の全部の集から名前で自動で（正典 matchGroupIcon — 控えめに・見つからなければ今のフレーム）。並べるときは
// 中身を角のアイコンの下から（ELK のグループ・カードの列・tidy・外枠がアイコンフレームの tidy）。色の数え方は画面と同じ正典（canvas-model.js の
// dominantColorOfPixels — MCP は resvg で画素にする: canvas-png の iconDominantColor）

/** AWS のグループのアイコンと同じ形の SVG（Architecture-Group-Icons の 40 × 40 — 1 色の地 + 白の絵） */
const GROUP_SVG = (bg: string, fg = '#FFFFFF') => `<?xml version="1.0" encoding="UTF-8"?>\n<svg width="40px" height="40px" viewBox="0 0 40 40" version="1.1" xmlns="http://www.w3.org/2000/svg"><g stroke="none" stroke-width="1" fill="none" fill-rule="evenodd"><rect fill="${bg}" x="0" y="0" width="40" height="40"></rect><path d="M10,10 L30,10 L30,30 L10,30 Z M13,13 L13,27 L27,27 L27,13 Z" fill="${fg}"></path></g></svg>`;
/** Azure のアイコンと同じ形の SVG（18 × 18・色つき — 大きな地の色 bg と、数の多い小さな点 dot: 書かれた回数は dot が多く、画素は bg が多い） */
const AZURE_SVG = (bg: string, dot: string) => `<svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 18 18"><rect x="0.5" y="0.5" width="17" height="17" rx="1" fill="${bg}"/><circle cx="4" cy="4" r="1.2" fill="${dot}"/><circle cx="9" cy="4" r="1.2" fill="${dot}"/><circle cx="14" cy="4" r="1.2" fill="${dot}"/><path d="M4 9h10v5H4z" fill="#ffffff"/></svg>`;

/** AWS の Architecture Group Icons のうち Dark でない 13 個（ファイル名の頭 → 地の色 — 2026-12-16 にユーザーの集で見た色）。ほかに Dark が 2 個 */
const AWS_GROUP_ICONS: Record<string, string> = {
    'AWS-Account': '#E7157B', 'AWS-Cloud': '#242F3E', 'AWS-Cloud-logo': '#242F3E', 'AWS-IoT-Greengrass-Deployment': '#7AA116',
    'Auto-Scaling-group': '#ED7100', 'Corporate-data-center': '#7D8998', 'EC2-instance-contents': '#ED7100', 'Private-subnet': '#00A4A6',
    'Public-subnet': '#7AA116', 'Region': '#00A4A6', 'Server-contents': '#7D8998', 'Spot-Fleet': '#ED7100', 'Virtual-private-cloud-VPC': '#8C4FFF',
};
/** 灰色に近い地の色（いちばん多い色が取れない — 型のグループの色） */
const GRAYISH = ['#242F3E', '#7D8998'];
const GROUP_DIR = 'Architecture-Group-Icons_x';
/** Azure の配布物と同じ形（Azure_Public_Service_Icons/Icons/<分類>/<番号>-icon-service-<名前>.svg）のアイコン（path → 地の色・点の色） */
const AZURE_ICONS: Record<string, [string, string]> = {
    'networking/10061-icon-service-Virtual-Networks.svg': ['#1490DF', '#86D633'],
    'networking/02742-icon-service-Subnet.svg': ['#0078D4', '#50E6FF'],
    'networking/10067-icon-service-Network-Security-Groups.svg': ['#1F56A3', '#9CEBFF'],
    'general/10007-icon-service-Resource-Groups.svg': ['#32BEDD', '#949494'],
    'general/10002-icon-service-Subscriptions.svg': ['#FEA11B', '#FFD70F'],
    'general/10011-icon-service-Management-Groups.svg': ['#42A3E9', '#37C2B1'],
    'general/10786-icon-service-Cache.svg': ['#E62323', '#FFFFFF'],
    'identity/10223-icon-service-Groups.svg': ['#0078D4', '#FFFFFF'],
    'other/99001-icon-service-Azure-A.svg': ['#773ADC', '#FFFFFF'],
    'compute/10021-icon-service-Virtual-Machine.svg': ['#0078D4', '#FFFFFF'],
    'containers/10023-icon-service-Kubernetes-Services.svg': ['#326CE5', '#FFFFFF'],
    'databases/10130-icon-service-SQL-Database.svg': ['#0078D4', '#FFFFFF'],
};
const AZURE_DIR = 'Azure_Public_Service_Icons/Icons';

/** AWS の配布物と同じ形のアイコン集（グループのアイコン 15 個 + PNG の写し・サービスのアイコン）の絶対パス */
function mkGroupIconLib(name: string): string {
    const lib = path.join(tmpRoot, 'icons-grp-' + name, 'aws-x');
    for (const [n, color] of Object.entries(AWS_GROUP_ICONS)) { put(path.join(lib, GROUP_DIR, `${n}_32.svg`), GROUP_SVG(color)); }
    put(path.join(lib, GROUP_DIR, 'AWS-Cloud_32_Dark.svg'), GROUP_SVG('#FFFFFF', '#242F3E'));
    put(path.join(lib, GROUP_DIR, 'AWS-Cloud-logo_32_Dark.svg'), GROUP_SVG('#FFFFFF', '#242F3E'));
    // 本物の集は SVG と PNG の両方（大きさ違いと同じくまとめ、SVG を使う）
    put(path.join(lib, GROUP_DIR, 'Private-subnet_32.png'), bigBlankPng(40, 40));
    const svc = 'Architecture-Service-Icons_x';
    put(path.join(lib, svc, 'Arch_Containers/64/Arch_AWS-Fargate_64.svg'), SVG(64, 64, '#ED7100'));
    put(path.join(lib, svc, 'Arch_Database/64/Arch_Amazon-Aurora_64.svg'), SVG(64, 64, '#C925D1'));
    put(path.join(lib, svc, 'Arch_Networking-Content-Delivery/64/Arch_Elastic-Load-Balancing_64.svg'), SVG(64, 64, '#8C4FFF'));
    put(path.join(lib, svc, 'Arch_Networking-Content-Delivery/64/Arch_Amazon-Virtual-Private-Cloud_64.svg'), SVG(64, 64, '#8C4FFF'));
    put(path.join(lib, svc, 'Arch_Storage/64/Arch_Amazon-Simple-Storage-Service_64.svg'), SVG(64, 64, '#7AA116'));
    return lib;
}

/** Azure の配布物と同じ形のアイコン集の絶対パス */
function mkAzureIconLib(name: string): string {
    const lib = path.join(tmpRoot, 'icons-az-' + name, 'azure-x');
    for (const [rel, [bg, dot]] of Object.entries(AZURE_ICONS)) { put(path.join(lib, AZURE_DIR, rel), AZURE_SVG(bg, dot)); }
    return lib;
}

/** 置き場 ~/.fractal/icon-libraries.json（一時の HOME）にアイコン集を登録する（[名前, パス]。空 = 集が無い — 前の設定からも移さない） */
function writeIconStore(libs: Array<[string, string]>): void {
    put(path.join(home, '.fractal', 'icon-libraries.json'), JSON.stringify({ version: 1, libraries: libs.map(([name, p], i) => ({ id: `lib-grp-${i}`, name, path: p })) }, null, 2));
}

/** 角のアイコンの箱（画面の .canvas-frame-badge・AI 用の絵 — 縁 1.5px の内側の 32 × 32。左上から 33.5 × 33.5） */
const cornerBox = (f: any) => ({ x: f.x, y: f.y, w: 1.5 + Math.min(32, f.w - 3), h: 1.5 + Math.min(32, f.h - 3) });
const boxHit = (a: any, b: any) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
/**
 * 2 つの色（#rrggbb | null）がほぼ同じか（成分ごとに tol まで — 画面の canvas と MCP の resvg は縁のなめらかにした画素が少し違い、まとまりの平均が
 * 1〜2 ずれる。null どうしは同じ）
 */
function nearColor(a: string | null, b: string | null, tol = 4): boolean {
    if (a === null || b === null) { return a === b; }
    const rgb = (h: string) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
    const x = rgb(a), y = rgb(b);
    return x.every((v, i) => Math.abs(v - y[i]) <= tol);
}
/** check の読めなくする問題（error — 重なり・はみ出し・item を横切る線）の数（線の交差・遠回りは warning — 見直しの見本の図は交差が残る） */
const errorsOf = (chk: any) => (chk.counts.overlap || 0) + (chk.counts.overflow || 0) + (chk.counts['edge-through-item'] || 0);

/**
 * アイコンフレームの角のアイコンに重なるもの: 中の item の箱と文字（アイコンの名前・入れ子のフレームの名前も — 正典 itemTextBlocks）と、角のアイコンの
 * 中を通る線（正典 edgeGeometries の形）。空 = 重ならない
 */
function cornerIconHits(doc: any): string[] {
    const bad: string[] = [];
    const geos = CM.edgeGeometries(doc);
    for (const f of doc.items.filter((it: any) => it.type === 'frame' && CM.frameStyle(it).icon)) {
        const box = cornerBox(f);
        for (const id of CM.itemsInRect(doc, { x: f.x, y: f.y, w: f.w, h: f.h }, true)) {
            if (id === f.id) { continue; }
            const it = CM.findItem(doc, id);
            const parts = [{ x: it.x, y: it.y, w: it.w, h: it.h }].concat(TM.itemTextBlocks(it).filter((t: any) => t.text && t.box.w > 0).map((t: any) => ({ x: t.box.x, y: t.box.y, w: t.box.w, h: t.box.h || 0 })));
            if (parts.some((b: any) => boxHit(b, box))) { bad.push(`「${f.text}」の角のアイコン ← ${it.type}「${it.text || it.label || it.id}」${JSON.stringify({ x: it.x, y: it.y, w: it.w, h: it.h })}`); }
        }
        const inner = { x: box.x + 1, y: box.y + 1, w: box.w - 2, h: box.h - 2 };
        for (const e of doc.edges) {
            const pts = geos[e.id] ? CM.edgePathPoints(geos[e.id], 8) : [];
            for (let i = 0; i + 1 < pts.length; i++) {
                const seg = { x: Math.min(pts[i].x, pts[i + 1].x), y: Math.min(pts[i].y, pts[i + 1].y), w: Math.abs(pts[i + 1].x - pts[i].x) || 0.01, h: Math.abs(pts[i + 1].y - pts[i].y) || 0.01 };
                if (boxHit(seg, inner)) { bad.push(`「${f.text}」の角のアイコンを線 ${e.id} が通る`); break; }
            }
        }
    }
    return bad;
}

/** ユーザーの groups（2026-12-16 — 別の会話で AI が渡した値）とノード（探す語のアイコン） */
const USER_ARCH: any = {
    kind: 'architecture', name: '社内システムの構成',
    groups: [{ id: 'onp', label: 'オンプレミス（社内ネットワーク）' }, { id: 'aws', label: 'AWS Cloud' }, { id: 'vpc', label: 'VPC（IGW・NAT なし）', parent: 'aws' },
        { id: 'app', label: 'Private subnet（アプリ）', parent: 'vpc' }, { id: 'data', label: 'Private subnet（データ）', parent: 'vpc' }, { id: 'ep', label: 'VPC エンドポイント', parent: 'vpc' }],
    nodes: [
        { id: 'user', label: '社内の利用者', type: 'user', group: 'onp' },
        { id: 'alb', label: '内部 ALB', icon: 'elastic load balancing', group: 'app' },
        { id: 'svc', label: '業務アプリ', icon: 'fargate', group: 'app' },
        { id: 'db', label: 'Aurora', icon: 'aurora', group: 'data' },
        { id: 's3ep', label: 'S3 ゲートウェイ', group: 'ep' },
        { id: 's3', label: 'S3', icon: 's3', group: 'aws' },
    ],
    edges: [{ from: 'user', to: 'alb', label: 'VPN' }, { from: 'alb', to: 'svc' }, { from: 'svc', to: 'db', label: 'SQL' }, { from: 'svc', to: 's3ep' }, { from: 's3ep', to: 's3' }],
};

/** 図の入力の写しに、ノードのアイコンを足す（{ ノードの id: 探す語 } — 名前から自動で付けるのはノードが集のアイコンを使う図だけ） */
function withNodeIcons(spec: any, icons: Record<string, string>): any {
    const s = JSON.parse(JSON.stringify(spec));
    for (const n of s.nodes) { if (icons[n.id]) { n.icon = icons[n.id]; } }
    return s;
}

/** 別の会話で AI が渡した構成図（Direct Connect 経由の完全閉域 — 2026-12-16。direction は渡していなかった） */
const DC_DIAGRAM: any = {"kind": "architecture", "name": "Direct Connect 経由の完全閉域 Web アプリケーションの構成", "groups": [{"id": "onp", "label": "オンプレミス（社内ネットワーク）"}, {"id": "aws", "label": "AWS Cloud"}, {"id": "vpc", "label": "VPC（IGW・NAT なし）", "parent": "aws"}, {"id": "app", "label": "Private subnet（アプリ）", "parent": "vpc"}, {"id": "data", "label": "Private subnet（データ）", "parent": "vpc"}, {"id": "ep", "label": "VPC エンドポイント", "parent": "vpc"}], "nodes": [{"id": "u", "label": "社内の利用者", "type": "user", "group": "onp"}, {"id": "dns", "label": "社内 DNS", "group": "onp", "role": "neutral"}, {"id": "rt", "label": "カスタマールーター", "group": "onp", "role": "neutral"}, {"id": "dx", "icon": "direct connect", "label": "Direct Connect", "group": "aws"}, {"id": "dxgw", "icon": "direct connect", "label": "Direct Connect Gateway", "group": "aws"}, {"id": "tgw", "icon": "transit gateway", "label": "Transit Gateway", "group": "aws"}, {"id": "res", "icon": "route 53 resolver", "label": "Route 53 Resolver（Inbound）", "group": "vpc"}, {"id": "phz", "icon": "route 53", "label": "プライベートホストゾーン", "group": "aws"}, {"id": "alb", "icon": "elastic load balancing", "label": "内部 ALB", "group": "app"}, {"id": "ecs", "icon": "fargate", "label": "ECS on Fargate", "group": "app"}, {"id": "db", "icon": "aurora", "label": "Aurora", "group": "data"}, {"id": "vpce_s3", "icon": "s3", "label": "S3（Gateway エンドポイント）", "group": "ep"}, {"id": "vpce_ecr", "icon": "ecr", "label": "ECR（Interface）", "group": "ep"}, {"id": "vpce_cw", "icon": "cloudwatch", "label": "CloudWatch Logs（Interface）", "group": "ep"}], "edges": [{"from": "u", "to": "rt", "label": "HTTPS"}, {"from": "u", "to": "dns", "label": "名前解決", "style": "dashed"}, {"from": "dns", "to": "rt", "style": "dashed"}, {"from": "rt", "to": "dx", "label": "専用線"}, {"from": "dx", "to": "dxgw", "label": "Transit VIF"}, {"from": "dxgw", "to": "tgw"}, {"from": "tgw", "to": "res", "label": "DNS 転送", "style": "dashed"}, {"from": "res", "to": "phz", "style": "dashed"}, {"from": "tgw", "to": "alb", "label": "HTTPS"}, {"from": "alb", "to": "ecs"}, {"from": "ecs", "to": "db", "label": "SQL"}, {"from": "ecs", "to": "ep", "label": "AWS API"}]};

test.describe('DGM-AC-1（2026-12-17）: 縦に並べた構成図のグループの名前', () => {
    test('DGM-AC-1: 下向き・上向きの構成図 — グループの枠は名前より狭くならず（縦では ELK が最小の大きさの縦横を入れ替えて使う）、線はフレームの名前を横切らない（名前の右を回る）。アイコンあり・なしの両方で check の overflow・edge-through-item が 0', async () => {
        test.setTimeout(180_000);
        writeIconStore([['AWS', mkGroupIconLib('vert')]]);
        // アイコンあり: 集にあるアイコン（Fargate・Aurora・Elastic Load Balancing・S3）だけ残す（ほかは名前だけのノード）
        const HAVE = ['fargate', 'aurora', 'elastic load balancing', 's3'];
        const specOf = (withIcons: boolean) => {
            const s = JSON.parse(JSON.stringify(DC_DIAGRAM));
            for (const n of s.nodes) { if (!withIcons || !HAVE.includes(String(n.icon))) { delete n.icon; } }
            return s;
        };
        for (const withIcons of [false, true]) {
            for (const direction of ['down', 'up']) {
                const what = `${direction}・${withIcons ? 'アイコンあり' : 'アイコンなし'}`;
                const n = mkNote(`vert-${direction}-${withIcons ? 'i' : 'p'}`);
                const r = await dgm({ op: 'diagram', path: n.canvasPath, ...specOf(withIcons), direction });
                expect(r.diagram.direction, what).toBe(direction);
                const doc = JSON.parse(fs.readFileSync(n.canvasPath, 'utf8'));
                const groups = Object.values(r.groups as Record<string, string>).map((id) => doc.items.find((it: any) => it.id === id));
                expect(groups.length, what).toBe(DC_DIAGRAM.groups.length);
                for (const f of groups) {
                    const lw = TM.textWidth(TM.oneLine(f.text), TM.FONT.frameLabel.px, true) + 2 * TM.FRAME_LABEL_PAD_X;
                    expect(f.w, `${what}: ${f.text} の枠の幅 ${f.w} が名前 ${Math.round(lw)} より狭い`).toBeGreaterThanOrEqual(lw);
                }
                if (withIcons) { expect(groups.filter((f: any) => f.icon).length, what).toBeGreaterThanOrEqual(4); }
                const bad = (r.check.issues || []).filter((i: any) => i.kind === 'overflow' || i.kind === 'edge-through-item');
                expect(bad.map((i: any) => i.message), what).toEqual([]);
            }
        }
    });
});

test.describe('DGM-AC-8: グループのアイコンフレーム', () => {
    // この試験の置き場（グループのアイコンのある集）を残さない — ほかの試験の構成図のグループ（VPC・Private subnet）に角のアイコンを付けない
    test.afterEach(() => resetIconStore());

    test('DGM-AC-8: ノードがアイコンを使う図のグループは名前から角のアイコン（アイコンフレーム）に — ユーザーの groups で AWS Cloud・VPC・Private subnet ×2・オンプレミスに角のアイコン（写した src・library・path）・直角・実線・アイコンの色（VPC #8C4FFF・Private subnet #00A4A6。AWS Cloud・Corporate data center は灰色に近いので型のグループの色）。「VPC エンドポイント」には付けない', async () => {
        test.setTimeout(60000);
        const lib = mkGroupIconLib('user');
        writeIconStore([['AWS', lib]]);
        const n = mkNote('grp-user');
        // dryRun: 同じ返り値で、何も書かない・写さない
        const dry = await dgm({ op: 'diagram', path: n.canvasPath, dryRun: true, ...USER_ARCH });
        expect(Object.keys(dry.groupIcons).sort()).toEqual(['app', 'aws', 'data', 'onp', 'vpc']);
        expect(fs.existsSync(path.join(n.dir, 'images'))).toBe(false);
        const r = await dgm({ op: 'diagram', path: n.canvasPath, expectedHash: hashOf(n.canvasPath), ...USER_ARCH });
        expect(r.check.total, JSON.stringify(r.check.issues.slice(0, 5))).toBe(0);
        const d = readDoc(n.canvasPath);
        const fr = (g: string) => CM.findItem(d, r.groups[g]);
        const th = ST.theme('standard');
        const depth: Record<string, number> = { onp: 0, aws: 0, vpc: 1, app: 2, data: 2, ep: 2 };
        const want: Record<string, { file: string; name: string }> = {
            onp: { file: 'Corporate-data-center', name: 'Corporate data center' }, aws: { file: 'AWS-Cloud', name: 'AWS Cloud' },
            vpc: { file: 'Virtual-private-cloud-VPC', name: 'Virtual private cloud VPC' }, app: { file: 'Private-subnet', name: 'Private subnet' }, data: { file: 'Private-subnet', name: 'Private subnet' },
        };
        for (const [g, w] of Object.entries(want)) {
            const f = fr(g);
            const rel = `${GROUP_DIR}/${w.file}_32.svg`;
            expect(f, g).toMatchObject({ type: 'frame', corner: 'square', lineStyle: 'solid', icon: { library: path.basename(lib), path: rel } });
            expect(Object.keys(f.icon), `${g}: 角のアイコンは画面の「フレームにする」と同じ形`).toEqual(['src', 'library', 'path']);
            // 写した画像（note の images/ — 中身は集のファイルと同じ）
            expect(f.icon.src).toMatch(/^images\//);
            expect(fs.readFileSync(path.join(n.dir, f.icon.src)).equals(fs.readFileSync(path.join(lib, rel))), `${g} の写し`).toBe(true);
            // 色: アイコンのいちばん多い色。灰色に近いアイコン（AWS Cloud・Corporate data center）は型のグループの色（入れ子の深さ）
            const bg = AWS_GROUP_ICONS[w.file];
            const iconColor = GRAYISH.includes(bg) ? null : bg.toLowerCase();
            expect(f.color, g).toBe(iconColor || ST.groupColor(th, { depth: depth[g] }));
            expect(r.groupIcons[g], g).toEqual({ name: w.name, library: lib, libraryName: 'AWS', path: rel, auto: true, iconColor });
        }
        expect(fr('vpc').color.toUpperCase()).toBe('#8C4FFF');
        expect(fr('app').color.toUpperCase()).toBe('#00A4A6');
        // 同じアイコンは 1 つの写しを使い回す（2 つの Private subnet）・Dark のアイコンは使わない
        expect(fr('app').icon.src).toBe(fr('data').icon.src);
        const images = fs.readdirSync(path.join(n.dir, 'images'));
        expect(images.filter((x) => /Private-subnet/.test(x))).toEqual(['Private-subnet_32.svg']);
        expect(images.filter((x) => /Dark/.test(x))).toEqual([]);
        // 「VPC エンドポイント」は付けない（ふつうのグループのフレーム — 型のグループの色）
        expect(fr('ep').icon).toBeUndefined();
        expect(fr('ep')).toMatchObject({ corner: 'square', lineStyle: 'solid', color: ST.groupColor(th, { depth: depth.ep }) });
        expect(Object.keys(r.groupIcons).sort()).toEqual(['app', 'aws', 'data', 'onp', 'vpc']);
        // ノードのアイコン（探す語）は今までどおり
        expect(CM.findItem(d, r.ids.svc)).toMatchObject({ type: 'image', label: '業務アプリ', icon: { path: 'Architecture-Service-Icons_x/Arch_Containers/64/Arch_AWS-Fargate_64.svg' } });
        // 中身は角のアイコンに重ならない（tidy の後も — 見た目は変えない）
        expect(cornerIconHits(d)).toEqual([]);
        const t = await dgm({ op: 'tidy', path: n.canvasPath, frame: r.diagram.frame });
        expect(t.check.total, JSON.stringify(t.check.issues.slice(0, 5))).toBe(0);
        const d2 = readDoc(n.canvasPath);
        expect(cornerIconHits(d2)).toEqual([]);
        for (const g of Object.keys(want)) { expect(CM.findItem(d2, r.groups[g]).icon, g).toEqual(fr(g).icon); }
        // ノードにアイコンの無い図（図形だけ）は自動で付けない（同じグループでも）
        const plain = mkNote('grp-plain');
        const rp = await dgm({ op: 'diagram', path: plain.canvasPath, ...withNodeIcons({ ...USER_ARCH, nodes: USER_ARCH.nodes.map((x: any) => ({ ...x, icon: undefined })) }, {}) });
        expect(rp.groupIcons).toBeUndefined();
        expect(readDoc(plain.canvasPath).items.filter((it: any) => it.type === 'frame' && it.icon)).toEqual([]);
    });

    test('DGM-AC-8: グループの名前の決まり（正典 matchGroupIcon — 純粋な関数）: 付く例・付かない例・会社の名前・単数と複数・名前の後ろの略語・日本語の別名・Dark を選ばない・いくつか当たったときの順（ノードのアイコンの集 → グループの分類 → 名前がぴったり → 置き場の順）', async () => {
        const aws = mkGroupIconLib('match'), az = mkAzureIconLib('match');
        const list = await listCanvasIconLibraries([{ id: 'a', name: 'AWS', path: aws }, { id: 'z', name: 'Azure', path: az }]);
        const use = (k: string, n = 3) => ({ usage: { [k]: n } });
        const nameOf = (label: string, opts?: any) => { const h = matchGroupIcon(list, label, opts); return h ? `${h.libraryName}: ${h.name}` : null; };
        // AWS の図（ノードのアイコンは AWS の集）
        const awsYes: Array<[string, string]> = [
            ['Private subnet A', 'Private subnet'], ['本番 VPC', 'Virtual private cloud VPC'], ['東京リージョン', 'Region'], ['Public subnet (AZ-a)', 'Public subnet'],
            ['VPC（IGW・NAT なし）', 'Virtual private cloud VPC'], ['オンプレミス（社内ネットワーク）', 'Corporate data center'], ['Private subnet（データ）', 'Private subnet'],
            ['AWS Cloud', 'AWS Cloud'], ['ＡＷＳ Ｃｌｏｕｄ', 'AWS Cloud'], ['Cloud', 'AWS Cloud'], ['AWSアカウント', 'AWS Account'], ['Public subnet 1a', 'Public subnet'],
            ['Public subnet AZ-a', 'Public subnet'], ['VPC 10.0.0.0/16', 'Virtual private cloud VPC'], ['本番VPC', 'Virtual private cloud VPC'], ['Tokyo Region', 'Region'],
            ['AWS Region', 'Region'], ['On-premises', 'Corporate data center'], ['データセンター', 'Corporate data center'], ['Auto Scaling', 'Auto Scaling group'],
            ['プライベートサブネット', 'Private subnet'], ['パブリック サブネット', 'Public subnet'], ['Spot Fleet', 'Spot Fleet'], ['AWS Cloud logo', 'AWS Cloud logo'],
            ['virtual-private-cloud', 'Virtual private cloud VPC'], ['Amazon VPC', 'Virtual private cloud VPC'], ['Private subnet', 'Private subnet'],
        ];
        for (const [label, want] of awsYes) { expect(nameOf(label, use(aws)), label).toBe('AWS: ' + want); }
        // 付けない: 後ろにほかの語が続く・別名でない・違うアイコンが 2 つ当たる（region と vpc）・会社の名前だけ・ほかの会社の名前・空。使っていない集
        // （Azure）のアイコンは名前がぴったり同じときだけ（印・前の語の付いた "Subnet A" に Azure の Subnet を付けない）
        const awsNo = ['VPC エンドポイント', 'VPC Lattice', 'VPC endpoint', 'フロントエンド', 'AWS', 'Google Cloud', 'Region VPC', 'オンプレミス環境', 'Azure Cloud', 'AWS Subnet', 'Subnet A', 'Group A', 'Redis cache', '', '   '];
        for (const label of awsNo) { expect(nameOf(label, use(aws)), label).toBeNull(); }
        // Azure の図（ノードのアイコンは Azure の集）: 会社の名前は無くても同じ・単数と複数・日本語の別名・短い印
        const azYes: Array<[string, string]> = [
            ['Resource group（本番）', 'Resource Groups'], ['Virtual network', 'Virtual Networks'], ['Subnet A', 'Subnet'], ['サブスクリプション', 'Subscriptions'],
            ['Subscription', 'Subscriptions'], ['管理グループ', 'Management Groups'], ['仮想ネットワーク', 'Virtual Networks'], ['リソースグループ', 'Resource Groups'],
            ['ネットワークセキュリティグループ', 'Network Security Groups'], ['Azure Virtual Network', 'Virtual Networks'], ['Virtual networks', 'Virtual Networks'],
            ['Spoke VNet', 'Virtual Networks'], ['サブネット', 'Subnet'], ['Prod resource group', 'Resource Groups'],
            // (a) ノードのアイコンにいちばん多く使った集: Azure の図の Private subnet は Azure の Subnet（AWS の Private subnet より先）
            ['Private subnet', 'Subnet'],
        ];
        for (const [label, want] of azYes) { expect(nameOf(label, use(az)), label).toBe('Azure: ' + want); }
        // 1 語のふつうの名前（Cache・Groups）は名前がぴったり同じときだけ・短い名前（Azure A の "a"）は印の付いた名前に当てない・会社の名前の違い
        for (const label of ['Redis cache', 'Group A', 'A', 'AWS Subnet', 'Azure A', 'VPC エンドポイント']) { expect(nameOf(label, use(az)), label).toBe(label === 'Azure A' ? 'Azure: Azure A' : null); }
        expect(nameOf('Cache', use(az))).toBe('Azure: Cache');
        // 使っていない集（AWS）でも名前・別名がぴったり同じならそれ（Azure の図の VPC は AWS のグループのアイコン — Azure に VPC は無い）
        expect(nameOf('VPC', use(az))).toBe('AWS: Virtual private cloud VPC');
        expect(nameOf('本番 VPC', use(az)), '使っていない集は印・前の語の付いた名前に当てない').toBeNull();
        // ノードのアイコンの集が決まらない（usage なし）: (b) グループの分類のアイコン（AWS の Private subnet）が先
        expect(nameOf('Private subnet')).toBe('AWS: Private subnet');
        // (b) グループの分類が先: サービスのアイコン Amazon Virtual Private Cloud（名前がぴったり）よりグループのアイコン
        expect(matchGroupIcon(list, 'Amazon Virtual Private Cloud', use(aws))!.path).toBe(`${GROUP_DIR}/Virtual-private-cloud-VPC_32.svg`);
        expect(matchGroupIcon(list, 'VPC', use(aws))!.path).toBe(`${GROUP_DIR}/Virtual-private-cloud-VPC_32.svg`);
        // (c) 名前がぴったり同じものが別名より先（同じ集・同じ分類）
        const own = path.join(tmpRoot, 'icons-grp-own', 'MyIcons');
        put(path.join(own, 'Network', 'VPC.svg'), SVG(32, 32, '#123456'));
        put(path.join(own, 'Network', 'Virtual-Private-Cloud.svg'), SVG(32, 32, '#654321'));
        const ownList = await listCanvasIconLibraries([{ id: 'o', name: 'Mine', path: own }]);
        expect(matchGroupIcon(ownList, 'VPC')!.name).toBe('VPC');
        expect(matchGroupIcon(ownList, 'Virtual private cloud')!.name).toBe('Virtual Private Cloud');
        // (d) 同じアイコンが 2 つの集に（ノードのアイコンの数が同じ）: 置き場の並びで先の集。ノードのアイコンが多い集があればそちら
        const aws2 = mkGroupIconLib('match2');
        const two = await listCanvasIconLibraries([{ id: 'b', name: 'AWS 2', path: aws2 }, { id: 'a', name: 'AWS', path: aws }]);
        expect(matchGroupIcon(two, 'VPC')!.library).toBe(aws2);
        expect(matchGroupIcon(two, 'VPC', use(aws))!.library).toBe(aws);
        // Dark のアイコンは選ばない（同じ名前の Dark でない方）
        expect(list.icons.filter((ic) => /Dark/.test(ic.name)).map((ic) => ic.name).sort()).toEqual(['AWS Cloud Dark', 'AWS Cloud logo Dark']);
        for (const label of ['AWS Cloud', 'AWS Cloud Dark', 'AWS Cloud logo Dark', 'AWS Cloud（Dark）']) {
            expect(matchGroupIcon(list, label, use(aws))!.path, label).toMatch(/^Architecture-Group-Icons_x\/AWS-Cloud(-logo)?_32\.svg$/);
        }
        // グループのアイコンの無い集（サービスのアイコンだけ）では VPC に付けない
        const svcOnly = await listCanvasIconLibraries([mkIconLib('match-svc')]);
        expect(matchGroupIcon(svcOnly, 'VPC')).toBeNull();
    });

    test('DGM-AC-8: group.icon を渡す（探す語・{ library, path } — 流れ図・カードの並びでも）・1 つに決まらなければ何も書かずに AMBIGUOUS / NOT_FOUND と候補（error.groups）・icon: false は付けない・ノードにアイコンの無い図は自動で付けない・型と色の決まり・読めないアイコン', async () => {
        test.setTimeout(60000);
        const lib = mkGroupIconLib('pin');
        writeIconStore([['AWS', lib]]);
        // 探す語・{ library, path }（流れ図のグループでも）。ノードがアイコンを使う流れ図は、渡していないグループも名前から（VPC）
        const n = mkNote('grp-pin');
        const r = await dgm({
            op: 'diagram', path: n.canvasPath, kind: 'flow', name: '流れ',
            groups: [{ id: 'g1', label: '受付', icon: 'private subnet' }, { id: 'g2', label: '処理', icon: { library: 'AWS', path: `${GROUP_DIR}/Region_32.svg` } }, { id: 'g3', label: 'VPC' }, { id: 'g4', label: '記録' }],
            nodes: [{ id: 'a', label: '受け付ける', group: 'g1' }, { id: 'b', label: '処理する', group: 'g2' }, { id: 'c', label: '記録する', icon: 'fargate', group: 'g3' }, { id: 'd', label: '残す', group: 'g4' }],
            edges: [{ from: 'a', to: 'b' }, { from: 'b', to: 'c' }, { from: 'c', to: 'd' }],
        });
        expect(r.check.total, JSON.stringify(r.check.issues.slice(0, 5))).toBe(0);
        const d = readDoc(n.canvasPath);
        expect(CM.findItem(d, r.groups.g1)).toMatchObject({ corner: 'square', lineStyle: 'solid', color: '#00a4a6', icon: { path: `${GROUP_DIR}/Private-subnet_32.svg` } });
        expect(CM.findItem(d, r.groups.g2).icon).toMatchObject({ path: `${GROUP_DIR}/Region_32.svg` });
        expect(CM.findItem(d, r.groups.g3).icon).toMatchObject({ path: `${GROUP_DIR}/Virtual-private-cloud-VPC_32.svg` });
        expect(CM.findItem(d, r.groups.g4).icon, '名前に合うアイコンが無い').toBeUndefined();
        expect(r.groupIcons).toEqual({
            g1: expect.objectContaining({ name: 'Private subnet', auto: false }), g2: expect.objectContaining({ name: 'Region', auto: false, iconColor: '#00a4a6' }),
            g3: expect.objectContaining({ name: 'Virtual private cloud VPC', auto: true }),
        });
        expect(cornerIconHits(d)).toEqual([]);
        // ノードにアイコンの無い図は自動で付けない（構成図の VPC でも）
        const p0 = mkNote('grp-noicon');
        const rp = await dgm({ op: 'diagram', path: p0.canvasPath, kind: 'architecture', groups: [{ id: 'v', label: 'VPC' }], nodes: [{ id: 'a', group: 'v' }] });
        expect(rp.groupIcons).toBeUndefined();
        expect(CM.findItem(readDoc(p0.canvasPath), rp.groups.v).icon).toBeUndefined();
        // 1 つに決まらない・見つからない: 何も書かない・写さない（error.groups の候補）
        const m = mkNote('grp-amb');
        const h0 = hashOf(m.canvasPath);
        const amb = await fail('fractal_diagram', { op: 'diagram', path: m.canvasPath, kind: 'architecture', groups: [{ id: 'g', label: 'A', icon: 'subnet' }, { id: 'h', label: 'B', icon: 'zzzz-nothing' }], nodes: [{ id: 'a', group: 'g' }] });
        expect(amb.code).toBe('AMBIGUOUS');
        expect(amb.nodes).toBeUndefined();
        const byGroup = Object.fromEntries(amb.groups.map((x: any) => [x.group, x]));
        expect(byGroup.g.error).toBe('ambiguous');
        expect(byGroup.g.candidates.map((x: any) => x.name).sort()).toEqual(['Private subnet', 'Public subnet']);
        expect(byGroup.g.candidates[0]).toEqual(expect.objectContaining({ library: lib, path: expect.any(String) }));
        expect(byGroup.h.error).toBe('not-found');
        const nf = await fail('fractal_diagram', { op: 'diagram', path: m.canvasPath, kind: 'architecture', groups: [{ id: 'h', label: 'B', icon: 'zzzz-nothing' }] });
        expect(nf.code).toBe('NOT_FOUND');
        expect(nf.message).toMatch(/group\.icon: false/);
        expect(hashOf(m.canvasPath)).toBe(h0);
        expect(fs.existsSync(path.join(m.dir, 'images'))).toBe(false);
        // 候補の { library, path } を渡し直せば描ける
        const r2 = await dgm({ op: 'diagram', path: m.canvasPath, kind: 'architecture', groups: [{ id: 'g', label: 'A', icon: { library: byGroup.g.candidates[0].library, path: byGroup.g.candidates[0].path } }], nodes: [{ id: 'a', group: 'g' }] });
        expect(CM.findItem(readDoc(m.canvasPath), r2.groups.g).icon.path).toBe(byGroup.g.candidates[0].path);
        // icon: false は付けない（名前が当たっても）。形の違う icon は INVALID（何も書かない — 引数の形・正典 normalizeDiagram の両方）
        const f = mkNote('grp-false');
        const rf = await dgm({ op: 'diagram', path: f.canvasPath, kind: 'architecture', groups: [{ id: 'v', label: 'VPC', icon: false }, { id: 's', label: 'Private subnet', parent: 'v' }], nodes: [{ id: 'a', icon: 'fargate', group: 's' }] });
        const df = readDoc(f.canvasPath);
        expect(CM.findItem(df, rf.groups.v).icon).toBeUndefined();
        expect(CM.findItem(df, rf.groups.s).icon).toMatchObject({ path: `${GROUP_DIR}/Private-subnet_32.svg` });
        expect(Object.keys(rf.groupIcons)).toEqual(['s']);
        const hf = hashOf(f.canvasPath);
        for (const bad of [true, 0, { library: lib }, '']) {
            const e = await c.call('fractal_diagram', { op: 'diagram', path: f.canvasPath, kind: 'architecture', groups: [{ id: 'v', label: 'VPC', icon: bad }] });
            expect(e.isError, JSON.stringify(bad)).toBe(true);
            expect(() => DGM.normalizeDiagram({ kind: 'architecture', groups: [{ id: 'v', label: 'VPC', icon: bad }] }), JSON.stringify(bad)).toThrow(/icon/);
        }
        expect(hashOf(f.canvasPath)).toBe(hf);
        // カードの並び: ノードにアイコンが無ければ自動で付けない・渡せば付く（列の中のカードは角のアイコンの下から）
        const cd = mkNote('grp-cards');
        const rc = await dgm({ op: 'diagram', path: cd.canvasPath, kind: 'cards', groups: [{ id: 'todo', label: 'VPC' }, { id: 'done', label: '完了', icon: 'spot fleet' }], nodes: [{ id: 'a', label: 'A', group: 'todo' }, { id: 'b', label: 'B', group: 'done' }, { id: 'c', label: 'C', group: 'done' }] });
        expect(rc.check.total, JSON.stringify(rc.check.issues.slice(0, 5))).toBe(0);
        const dc = readDoc(cd.canvasPath);
        expect(CM.findItem(dc, rc.groups.todo).icon).toBeUndefined();
        expect(CM.findItem(dc, rc.groups.done).icon).toMatchObject({ path: `${GROUP_DIR}/Spot-Fleet_32.svg` });
        expect(offGrid(dc)).toEqual([]);
        expect(cornerIconHits(dc)).toEqual([]);
        // 型: やわらか（角丸・破線のグループ）でもアイコンフレームは直角・実線。モノクロは灰色のまま（角のアイコンだけ色つき）
        for (const style of ['soft', 'mono']) {
            const s = mkNote('grp-' + style);
            const rs = await dgm({ op: 'diagram', path: s.canvasPath, kind: 'architecture', style, groups: [{ id: 'v', label: 'VPC' }, { id: 'x', label: '運用', parent: 'v' }], nodes: [{ id: 'a', icon: 'fargate', group: 'x' }] });
            const ds = readDoc(s.canvasPath);
            const v = CM.findItem(ds, rs.groups.v), x = CM.findItem(ds, rs.groups.x);
            expect(v, style).toMatchObject({ corner: 'square', lineStyle: 'solid', icon: { path: `${GROUP_DIR}/Virtual-private-cloud-VPC_32.svg` } });
            expect(v.color, style).toBe(style === 'mono' ? ST.groupColor(ST.theme('mono'), { depth: 0 }) : '#8c4fff');
            if (style === 'soft') { expect([x.corner, x.lineStyle], 'アイコンの無いグループは型のまま（角丸・破線）').toEqual([undefined, undefined]); }
            expect(cornerIconHits(ds), style).toEqual([]);
        }
        // AI が渡した color・role はアイコンの色より先
        const c2 = mkNote('grp-color');
        const rcol = await dgm({ op: 'diagram', path: c2.canvasPath, kind: 'architecture', groups: [{ id: 'v', label: 'VPC', color: 'red' }, { id: 'p', label: 'Private subnet', parent: 'v', role: 'attention' }], nodes: [{ id: 'a', icon: 'fargate', group: 'p' }] });
        const dcol = readDoc(c2.canvasPath);
        expect(CM.findItem(dcol, rcol.groups.v)).toMatchObject({ color: 'red', icon: { path: `${GROUP_DIR}/Virtual-private-cloud-VPC_32.svg` } });
        expect(CM.findItem(dcol, rcol.groups.p).color).toBe(ST.roleColor(ST.theme('standard'), 'attention'));
        // 名前から自動で決めたアイコンが読めない（権限）: 付けずに描く（断らない）。渡した group.icon が読めなければ断る（ノードの icon と同じ）
        const lockedLib = mkGroupIconLib('locked');
        const locked = path.join(lockedLib, GROUP_DIR, 'Private-subnet_32.svg');
        writeIconStore([['AWS', lockedLib]]);
        fs.chmodSync(locked, 0o000);
        try {
            const u = mkNote('grp-unreadable');
            const ru = await dgm({ op: 'diagram', path: u.canvasPath, kind: 'architecture', groups: [{ id: 'v', label: 'VPC' }, { id: 's', label: 'Private subnet', parent: 'v' }], nodes: [{ id: 'a', icon: 'fargate', group: 's' }] });
            expect(Object.keys(ru.groupIcons)).toEqual(['v']);
            expect(CM.findItem(readDoc(u.canvasPath), ru.groups.s).icon).toBeUndefined();
            expect((await fail('fractal_diagram', { op: 'diagram', path: u.canvasPath, kind: 'architecture', groups: [{ id: 's', label: 'x', icon: 'private subnet' }] })).code).toBe('FAILED');
        } finally {
            fs.chmodSync(locked, 0o644);
        }
        // アイコン集が無い: ノードにアイコンの無い図はそのまま描ける。渡した group.icon は集が無ければ断る（ノードの icon と同じ — わけ付き）
        writeIconStore([]);
        const e0 = mkNote('grp-none');
        const rn = await dgm({ op: 'diagram', path: e0.canvasPath, kind: 'architecture', groups: [{ id: 'v', label: 'VPC' }], nodes: [{ id: 'a', group: 'v' }] });
        expect(rn.groupIcons).toBeUndefined();
        expect((await fail('fractal_diagram', { op: 'diagram', path: e0.canvasPath, kind: 'architecture', groups: [{ id: 'v', label: 'VPC', icon: 'vpc' }] })).code).toBe('NOT_FOUND');
    });

    test('DGM-AC-8: どのノードの箱も、そのグループの角のアイコン（左上の 32 × 32）に重ならない — 右向き・下向き・向きを試す構成図・崩してから tidy・外枠がアイコンフレームの tidy（段に並べる・カードの並び・マインドマップ）・中のフレームがアイコンフレームの tidy', async () => {
        test.setTimeout(120000);
        const lib = mkGroupIconLib('overlap');
        writeIconStore([['AWS', lib]]);
        // 見直しの見本（AWS Cloud ⊃ VPC 10.0.0.0/16 ⊃ Public subnet・Private subnet ×2 と、運用・監視 — 線の交差の warning は残る）と、3 段の入れ子の
        // 30 ノード（Cloud ⊃ VPC ⊃ Private subnet）。どちらもノードにアイコンを足す（名前から自動で付けるのはノードが集のアイコンを使う図）
        const big = withNodeIcons(ARCH_BIG, { s3: 's3', aurora: 'aurora' });
        const nested = withNodeIcons(genArchitecture(30), { n0: 'fargate', n12: 'aurora' });
        const cases: Array<[string, any, string[]]> = [
            ['見本・右向き', { ...big, direction: 'right' }, ['app', 'aws', 'data', 'pub', 'vpc']],
            ['見本・向きを試す', big, ['app', 'aws', 'data', 'pub', 'vpc']],
            ['入れ子・下向き', { ...nested, direction: 'down' }, ['g0', 'g1', 'g2']],
            ['入れ子・右向き', { ...nested, direction: 'right' }, ['g0', 'g1', 'g2']],
        ];
        for (const [direction, spec, withIcon] of cases) {
            const n = mkNote('grp-ov');
            const r = await dgm({ op: 'diagram', path: n.canvasPath, ...spec });
            expect(errorsOf(r.check), `${direction}: ${JSON.stringify(r.check.issues.filter((i: any) => i.severity === 'error').slice(0, 5))}`).toBe(0);
            expect(Object.keys(r.groupIcons).sort(), direction).toEqual(withIcon);
            const d = readDoc(n.canvasPath);
            expect(cornerIconHits(d), direction).toEqual([]);
            expect(offGrid(d)).toEqual([]);
            // 崩す: ノードをいちばん小さい囲むフレームの左上の角（角のアイコンの上）へ動かしてから tidy
            const frames = Object.values(r.groups).map((id: any) => CM.findItem(d, id));
            const within = (o: any, i: any) => i.x >= o.x && i.y >= o.y && i.x + i.w <= o.x + o.w && i.y + i.h <= o.y + o.h;
            const ops: any[] = [];
            for (const id of Object.values(r.ids) as string[]) {
                const it = CM.findItem(d, id);
                const fr = frames.filter((x: any) => within(x, it)).sort((a: any, b: any) => a.w * a.h - b.w * b.h)[0];
                if (fr) { ops.push({ op: 'move', ids: [id], dx: fr.x + 4 - it.x, dy: fr.y + 4 - it.y }); }
            }
            const w = await ok('fractal_canvas', { path: n.canvasPath, ops });
            expect(cornerIconHits(readDoc(n.canvasPath)).length, '崩した図は角のアイコンに重なる').toBeGreaterThan(0);
            const t = await dgm({ op: 'tidy', path: n.canvasPath, expectedHash: w.contentHash, frame: r.diagram.frame });
            expect(errorsOf(t.check), `${direction} tidy: ${JSON.stringify(t.check.issues.filter((i: any) => i.severity === 'error').slice(0, 5))}`).toBe(0);
            expect(cornerIconHits(readDoc(n.canvasPath)), `${direction} tidy`).toEqual([]);
        }
        // 外枠がアイコンフレーム（画面の「フレームにする」で作ったフレームに図形を入れたもの）: tidy は中身をアイコンの下から（段に並べる — 縦の鎖は
        // 左上の角から並ぶ・カードの並び・マインドマップ — 左右に広げて外枠に合わせる道）
        const iconOf = (file: string) => ({ src: `images/${file}_32.svg`, library: 'aws-x', path: `${GROUP_DIR}/${file}_32.svg` });
        const shape = (id: string, x: number, text: string) => ({ id, type: 'shape', shape: 'rect', x, y: 8, w: 128, h: 48, text });
        const outerCases: Array<[string, any[]]> = [
            ['auto', [{ id: 'ab', from: 'a', to: 'b' }, { id: 'ac', from: 'a', to: 'c' }]],
            ['flow', [{ id: 'ab', from: 'a', to: 'b' }, { id: 'bc', from: 'b', to: 'c' }]],
            ['cards', []],
            ['mindmap', [{ id: 'ab', from: 'a', to: 'b' }, { id: 'ac', from: 'a', to: 'c' }]],
        ];
        for (const [kind, edges] of outerCases) {
            const o = mkNote('grp-outer-' + kind, {
                version: 2,
                items: [
                    { id: 'F', type: 'frame', x: 0, y: 0, w: 480, h: 300, text: 'AWS Cloud', corner: 'square', lineStyle: 'solid', icon: iconOf('AWS-Cloud') },
                    shape('a', 8, 'API'), shape('b', 160, 'DB'), shape('c', 320, 'Cache'),
                ],
                edges,
            });
            expect(cornerIconHits(readDoc(o.canvasPath)).length, '崩した図は重なる').toBeGreaterThan(0);
            const to = await dgm({ op: 'tidy', path: o.canvasPath, frame: 'F', ...(kind === 'flow' ? { kind: 'flow', direction: 'down' } : { kind }) });
            expect(to.check.total, `${kind}: ${JSON.stringify(to.check.issues)}`).toBe(0);
            const dout = readDoc(o.canvasPath);
            expect(cornerIconHits(dout), kind).toEqual([]);
            expect(CM.findItem(dout, 'F').icon, 'tidy は見た目を変えない').toEqual(iconOf('AWS-Cloud'));
        }
        // 中のフレームがアイコンフレーム（ふつうのフレームの図を tidy）
        const q = mkNote('grp-inner', {
            version: 2,
            items: [
                { id: 'G', type: 'frame', x: 0, y: 0, w: 640, h: 400, text: '図' },
                { id: 'V', type: 'frame', x: 40, y: 40, w: 400, h: 300, text: 'VPC', corner: 'square', lineStyle: 'solid', color: '#8c4fff', icon: iconOf('Virtual-private-cloud-VPC') },
                { id: 'a', type: 'shape', shape: 'rect', x: 44, y: 44, w: 128, h: 48, text: 'App' },
                { id: 'b', type: 'shape', shape: 'rect', x: 240, y: 44, w: 128, h: 48, text: 'Worker' },
                { id: 'u', type: 'shape', shape: 'rect', x: 480, y: 60, w: 128, h: 48, text: 'User' },
            ],
            edges: [{ id: 'ua', from: 'u', to: 'a' }, { id: 'ab', from: 'a', to: 'b' }],
        });
        expect(cornerIconHits(readDoc(q.canvasPath)).length).toBeGreaterThan(0);
        const tq = await dgm({ op: 'tidy', path: q.canvasPath, frame: 'G' });
        expect(tq.check.total, JSON.stringify(tq.check.issues)).toBe(0);
        expect(cornerIconHits(readDoc(q.canvasPath))).toEqual([]);
    });

    test('DGM-AC-8: アイコンのいちばん多い色は画面と同じ — 正典 canvas-model.js（画面の canvas-render は呼ぶだけ）・MCP も画素にして数える（AWS のグループのアイコンの形・Azure の色の多いアイコンで、画面の「フレームにする」の色と同じ）', async ({ page }) => {
        test.setTimeout(60000);
        await page.goto('/standalone-canvas.html');
        await page.waitForFunction(() => (window as any).__testApi?.ready);
        // 確かめるアイコン: AWS のグループのアイコン 13 個（1 色の地 + 白の絵）・Dark・Azure の形（地の色の画素が多く、点の色が多く書かれている —
        // 中の色を数えるだけだと点の色になる）
        const lib = path.join(tmpRoot, 'icons-grp-color', 'mixed');
        const icons: Array<{ rel: string; text: string }> = [];
        for (const [n, bg] of Object.entries(AWS_GROUP_ICONS)) { icons.push({ rel: `Groups/${n}.svg`, text: GROUP_SVG(bg) }); }
        icons.push({ rel: 'Groups/Cloud-Dark-Variant.svg', text: GROUP_SVG('#FFFFFF', '#242F3E') });
        icons.push({ rel: 'Azure/Virtual-Networks.svg', text: AZURE_SVG('#1490DF', '#86D633') }, { rel: 'Azure/Management-Groups.svg', text: AZURE_SVG('#42A3E9', '#37C2B1') });
        // 半ば透明な地（画面の getImageData は透明度を掛けていない色 — MCP の resvg の画素は掛けた形なので戻してから数える）
        icons.push({ rel: 'Groups/Translucent.svg', text: '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40"><rect width="40" height="40" fill="#E7157B" fill-opacity="0.85"/></svg>' });
        for (const ic of icons) { put(path.join(lib, ic.rel), ic.text); }
        put(path.join(lib, 'Services', 'Arch_AWS-Fargate_64.svg'), SVG(64, 64, '#ED7100'));
        writeIconStore([['Mixed', lib]]);
        const screen: Record<string, string | null> = await page.evaluate(async (list) => {
            const R = (window as any).CanvasRender;
            const out: Record<string, string | null> = {};
            for (const s of list) { out[s.rel] = await R.imageDominantColor('data:image/svg+xml;base64,' + btoa(s.text)); }
            return out;
        }, icons);
        // 画面の色: AWS のアイコンは地の色（灰色に近い地は null）・Azure の形は地の色（点の色でない）
        for (const [n, bg] of Object.entries(AWS_GROUP_ICONS)) { expect(screen[`Groups/${n}.svg`], n).toBe(GRAYISH.includes(bg) ? null : bg.toLowerCase()); }
        expect(nearColor(screen['Azure/Virtual-Networks.svg'], '#1490df'), String(screen['Azure/Virtual-Networks.svg'])).toBe(true);
        expect(nearColor(screen['Groups/Translucent.svg'], '#e7157b'), String(screen['Groups/Translucent.svg'])).toBe(true);
        expect(CM.svgDominantColor(AZURE_SVG('#1490DF', '#86D633')), '中の色を数えるだけだと点の色（画面と違う）').toBe('#86d633');
        // MCP: 渡した group.icon のアイコンフレームの色 = 画面の色（取れなければ型のグループの色）
        const n = mkNote('grp-color-mcp');
        const r = await dgm({
            op: 'diagram', path: n.canvasPath, kind: 'cards',
            groups: icons.map((ic, i) => ({ id: 'g' + i, label: 'G' + i, icon: { library: 'Mixed', path: ic.rel } })),
            nodes: icons.map((_ic, i) => ({ id: 'n' + i, label: 'N' + i, group: 'g' + i })),
        });
        const d = readDoc(n.canvasPath);
        icons.forEach((ic, i) => {
            const f = CM.findItem(d, r.groups['g' + i]);
            const got = r.groupIcons['g' + i].iconColor;
            expect(nearColor(got, screen[ic.rel]), `${ic.rel}: MCP ${got} / 画面 ${screen[ic.rel]}`).toBe(true);
            expect(f.color, ic.rel).toBe(got || ST.groupColor(ST.theme('standard'), { depth: 0 }));
        });
        // AWS のグループのアイコンの形は画面とぴったり同じ（1 色の地）
        Object.keys(AWS_GROUP_ICONS).forEach((nm) => {
            const i = icons.findIndex((ic) => ic.rel === `Groups/${nm}.svg`);
            expect(r.groupIcons['g' + i].iconColor, nm).toBe(screen[`Groups/${nm}.svg`]);
        });
        // 画面の口（R.dominantColorOfPixels / R.svgDominantColor）は正典 CanvasModel の関数を呼ぶ（写しを持たない）
        const delegated = await page.evaluate(() => {
            const M = (window as any).CanvasModel, R = (window as any).CanvasRender;
            const keep = { px: M.dominantColorOfPixels, svg: M.svgDominantColor };
            M.dominantColorOfPixels = () => '#010203';
            M.svgDominantColor = () => '#040506';
            try { return { px: R.dominantColorOfPixels(new Uint8ClampedArray(4)), svg: R.svgDominantColor('<svg/>') }; } finally { M.dominantColorOfPixels = keep.px; M.svgDominantColor = keep.svg; }
        });
        expect(delegated).toEqual({ px: '#010203', svg: '#040506' });
        // 中の色の読み方（画素を読めないときの戻り — DOM に頼らない: MCP でも同じ）: #rgb・rgb() の数と %・透明に近い色は数えない・灰色に近い色だけなら取れない
        expect(CM.svgDominantColor('<svg><rect fill="rgb(100%, 0%, 0%)"/></svg>')).toBe('#ff0000');
        expect(CM.svgDominantColor('<svg><rect fill="rgb(0 164 166)"/><rect fill="#FFF"/></svg>')).toBe('#00a4a6');
        expect(CM.svgDominantColor('<svg><rect fill="rgba(255, 0, 0, 0.4)"/><path style="fill:#7AA116"/></svg>')).toBe('#7aa116');
        expect(CM.svgDominantColor('<svg><rect fill="#242F3E"/><path fill="#FFFFFF"/></svg>')).toBeNull();
    });

    test('DGM-AC-8: Azure の集のアイコンを使う図 — "Resource group（本番）"・"Virtual network"・"Subnet A"・"サブスクリプション" に Azure のアイコン。AWS と Azure の両方の集があるときは、ノードのアイコンに多く使った集のもの（AWS の図の VPC・Private subnet は AWS のグループのアイコン、Azure の図の Private subnet は Azure の Subnet）。ノードにアイコンの無い図には付けない', async () => {
        test.setTimeout(60000);
        const aws = mkGroupIconLib('az-aws'), az = mkAzureIconLib('az');
        writeIconStore([['AWS', aws], ['Azure', az]]);
        const azRel = (rel: string) => `${AZURE_DIR}/${rel}`;
        // Azure の図
        const n = mkNote('grp-azure');
        const r = await dgm({
            op: 'diagram', path: n.canvasPath, kind: 'architecture', name: 'Azure の構成',
            groups: [{ id: 'sub', label: 'サブスクリプション' }, { id: 'rg', label: 'Resource group（本番）', parent: 'sub' }, { id: 'vnet', label: 'Virtual network', parent: 'rg' },
                { id: 'sa', label: 'Subnet A', parent: 'vnet' }, { id: 'sp', label: 'Private subnet', parent: 'vnet' }, { id: 'ep', label: 'VPC エンドポイント', parent: 'vnet' },
                { id: 'ga', label: 'Group A', parent: 'rg' }, { id: 'rc', label: 'Redis cache', parent: 'rg' }],
            nodes: [{ id: 'vm', label: 'Web VM', icon: 'virtual machine', group: 'sa' }, { id: 'aks', label: 'AKS', icon: 'kubernetes services', group: 'sp' },
                { id: 'sql', label: 'SQL', icon: 'sql database', group: 'rg' }, { id: 'pe', label: 'Private Endpoint', group: 'ep' }, { id: 'm', label: 'メンバー', group: 'ga' }, { id: 'k', label: 'Redis', group: 'rc' }],
            edges: [{ from: 'vm', to: 'aks' }, { from: 'aks', to: 'sql' }, { from: 'vm', to: 'pe' }],
        });
        expect(errorsOf(r.check), JSON.stringify(r.check.issues.slice(0, 5))).toBe(0);
        const d = readDoc(n.canvasPath);
        const want: Record<string, string> = {
            sub: 'general/10002-icon-service-Subscriptions.svg', rg: 'general/10007-icon-service-Resource-Groups.svg', vnet: 'networking/10061-icon-service-Virtual-Networks.svg',
            sa: 'networking/02742-icon-service-Subnet.svg', sp: 'networking/02742-icon-service-Subnet.svg',
        };
        for (const [g, rel] of Object.entries(want)) {
            expect(CM.findItem(d, r.groups[g]), g).toMatchObject({ corner: 'square', lineStyle: 'solid', icon: { library: path.basename(az), path: azRel(rel) } });
            expect(r.groupIcons[g], g).toMatchObject({ libraryName: 'Azure', path: azRel(rel), auto: true });
            // 色: 画素のいちばん多い色（地の色 — 書かれた回数の多い点の色でない）
            const col = CM.findItem(d, r.groups[g]).color;
            expect(nearColor(col, AZURE_ICONS[rel][0].toLowerCase()), `${g}: ${col}`).toBe(true);
        }
        expect(Object.keys(r.groupIcons).sort(), '"VPC エンドポイント"・"Group A"・"Redis cache" には付けない').toEqual(['rg', 'sa', 'sp', 'sub', 'vnet']);
        expect(cornerIconHits(d)).toEqual([]);
        // AWS の図（同じ 2 つの集）: VPC・Private subnet は AWS のグループのアイコン
        const m = mkNote('grp-aws-both');
        const ra = await dgm({
            op: 'diagram', path: m.canvasPath, kind: 'architecture',
            groups: [{ id: 'vpc', label: 'VPC' }, { id: 'sp', label: 'Private subnet', parent: 'vpc' }, { id: 'sa', label: 'Subnet A', parent: 'vpc' }],
            nodes: [{ id: 'app', icon: 'fargate', group: 'sp' }, { id: 'db', icon: 'aurora', group: 'sp' }, { id: 'x', label: 'x', group: 'sa' }],
            edges: [{ from: 'app', to: 'db' }],
        });
        const dm = readDoc(m.canvasPath);
        expect(CM.findItem(dm, ra.groups.vpc).icon).toMatchObject({ library: path.basename(aws), path: `${GROUP_DIR}/Virtual-private-cloud-VPC_32.svg` });
        expect(CM.findItem(dm, ra.groups.sp).icon).toMatchObject({ library: path.basename(aws), path: `${GROUP_DIR}/Private-subnet_32.svg` });
        // 使っていない集（Azure）のアイコンは名前・別名がぴったり同じときだけ（"Subnet A" に Azure の Subnet を付けない）
        expect(CM.findItem(dm, ra.groups.sa).icon).toBeUndefined();
        expect(Object.keys(ra.groupIcons).sort()).toEqual(['sp', 'vpc']);
        // Azure の図の VPC: Azure に合うアイコンが無ければ、ほかの集の名前がぴったり同じもの（AWS のグループのアイコン）
        const v = mkNote('grp-az-vpc');
        const rv = await dgm({ op: 'diagram', path: v.canvasPath, kind: 'architecture', groups: [{ id: 'vpc', label: 'VPC' }], nodes: [{ id: 'vm', icon: 'virtual machine', group: 'vpc' }] });
        expect(rv.groupIcons.vpc).toMatchObject({ libraryName: 'AWS', name: 'Virtual private cloud VPC' });
        // ノードにアイコンの無い図には付けない（2 つの集があっても）
        const p = mkNote('grp-az-plain');
        const rp = await dgm({ op: 'diagram', path: p.canvasPath, kind: 'architecture', groups: [{ id: 'rg', label: 'Resource group' }, { id: 'vpc', label: 'VPC' }], nodes: [{ id: 'a', group: 'rg' }, { id: 'b', group: 'vpc' }] });
        expect(rp.groupIcons).toBeUndefined();
        expect(readDoc(p.canvasPath).items.filter((it: any) => it.icon)).toEqual([]);
    });

    test('DGM-AC-8: 説明 — tool の説明・引数の形・skill の手引き（グループの節）に group.icon の渡し方・ノードがアイコンを使う図は名前から自動で付くこと・icon: false で付けないこと・返り値の groupIcons', async () => {
        const list = await c.request('tools/list');
        const t = list.result.tools.find((x: any) => x.name === 'fractal_diagram');
        for (const k of ['icon（角のアイコン = アイコンフレーム', 'ノードのどれかが icon を使う図では、渡さなくても置き場のどの集にでも名前に合うアイコンがあれば自動で付く', 'false = 付けない', 'groupIcons']) { expect(t.description, k).toContain(k); }
        expect(JSON.stringify(t.inputSchema.properties.groups), 'groups[].icon（文字・{ library, path }・false）').toMatch(/"icon"/);
        const guide = fs.readFileSync(path.join(ROOT, 'agent-capability/plugin/skills/fractal/references/diagram.md'), 'utf8');
        for (const k of ['**アイコンフレーム**', '`group.icon: false`', '`icon` を渡さなくても、グループの名前に合うアイコンが置き場のどの集', '頭の会社の名前', '英語の単数と複数は同じ', '名前の後ろの略語も別名', 'ノードのアイコンにいちばん多く使った集', '`VPC エンドポイント`', '`groupIcons`', '`error.groups[].candidates`']) { expect(guide, k).toContain(k); }
    });
});
