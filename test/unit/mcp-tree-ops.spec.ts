/**
 * mcp-tree-ops.spec.ts — plugin（MCP）で画面のツリー・md の付け替え・daily・Clean Unused Files を使う（spec 20261216-0102-mcp-remaining-parity —
 * 担当 b: D1・D2・D5・D6・D7・D8 / ADR-0022・ADR-0012）
 *
 * - MRP-AC-2: fractal_tree（set-color・set-favorite・set-collapsed・set-note-title・move-items・import・link-folder・relink-folder）・fractal_attach（relink・
 *   duplicate-link・drawio・canvas-title・inapp-link）・fractal_add（daily）が、画面で同じ操作をしたのと同じ中身。比べる相手は (1) 本物の画面
 *   （test/html/standalone-notes.html — notes-file-panel.js・editor.js・outliner.js）で同じ操作をして、そのとき画面が送る message を本物の host
 *   （notes-message-handler.handleNotesMessage・provider と同じ正典の関数）に渡した結果（同じ中身の note を 2 つ作り、片方を画面・片方を MCP で）と
 *   (2) md の editor が「リンクを入れる」の message を直列化した md（md-link-ops が md のファイルへ直接書く書式と同じか）。画面が切り出した正典を
 *   呼ぶこと（ソースの番人）も確かめる
 * - MRP-AC-3: fractal_cleanup の既定は見せるだけ（画面の Clean Unused Files の一覧と同じ候補・既定の選び方）・消すのは渡した id だけを OS のゴミ箱へ・
 *   読めない所があれば消さない・数え直して使われていたものは消さない・DB リンクの見つからない組
 * - MRP-AC-7: 失敗したら何も書かない・古い contentHash は CONFLICT・一番上の引数も strict（中の from / to も）・上限・fractal_get / fractal_list_notes が
 *   色・お気に入り・開閉・ノートの名前・同期先を返す・説明に新しい op と例があり「次回に回した」が残らない
 *
 * bundle（agent-capability/plugin/server/server.mjs = node agent-capability/server-src/build.mjs）を子プロセスで起動して JSON-RPC で話す（本物の bundle）。
 * 落ちることの確かめ方は「変更を戻すと落ちる」の節（ファイルの末尾の注）。
 */
import { test, expect, Page } from '@playwright/test';
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { pathToFileURL } from 'url';
import { McpTestClient, MCP_SERVER } from '../utils/mcp-client';

// eslint-disable-next-line @typescript-eslint/no-var-requires
const CM = require('../../src/shared/canvas-model.js');
// eslint-disable-next-line @typescript-eslint/no-var-requires
const OutlinerModel = require('../../src/webview/outliner-model.js');
const ROOT = path.resolve(__dirname, '../..');

let tmpRoot: string;
let trashDir: string;
test.beforeAll(() => {
    tmpRoot = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'mrp-b-')));
    trashDir = path.join(tmpRoot, '_trash');
});
test.afterAll(() => {
    try { fs.rmSync(tmpRoot, { recursive: true, force: true }); } catch { /* ignore */ }
});

// ─── 小道具 ─────────────────────────────────────────

function put(p: string, content: string | Buffer): void {
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, content);
}
const readJson = (p: string) => JSON.parse(fs.readFileSync(p, 'utf8'));
const hashOf = (p: string) => crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex').slice(0, 16);
const PNG = Buffer.from('89504e470d0a1a0a0000000d4948445200000001000000010806000000' + '1f15c4890000000d49444154789c6360000000000200015e2a2c2a0000000049454e44ae426082', 'hex');

function n(id: string, text: string, extra: any = {}) {
    return { id, parentId: null, children: [], text, tags: [], isPage: false, pageId: null, collapsed: false, checked: null, subtext: '', images: [], filePath: null, ...extra };
}

/** キャンバスの中身（同じ id・題なら同じ中身 — 2 つの note に同じものを置く。item の id は作るたびに乱数なので 1 回だけ作る） */
const canvasTexts = new Map<string, string>();
function canvasText(id: string, title: string, attachment = false): string {
    const key = `${id}\u0000${title}\u0000${attachment}`;
    if (!canvasTexts.has(key)) {
        const c = CM.createCanvas({ id, title });
        CM.addItem(c, 'sticky', { x: 0, y: 0, text: title });
        if (attachment) { c.attachment = true; }
        canvasTexts.set(key, CM.serializeCanvas(c));
    }
    return canvasTexts.get(key)!;
}

/** 偽の HOME（登録した note の一覧 = デスクトップ版の config.json） */
function fakeHome(name: string, notes: string[] = []): string {
    const home = fs.realpathSync(fs.mkdtempSync(path.join(tmpRoot, `home-${name}-`)));
    const cfg = JSON.stringify({ notesFolders: notes });
    for (const p of [
        path.join(home, 'Library', 'Application Support', 'fractal-desktop', 'config.json'),
        path.join(home, '.config', 'fractal-desktop', 'config.json'),
        path.join(home, 'AppData', 'Roaming', 'fractal-desktop', 'config.json'),
    ]) { put(p, cfg); }
    return home;
}
async function clientAt(home: string): Promise<McpTestClient> {
    const x = new McpTestClient({ FRACTAL_TRASH_DIR: trashDir, HOME: home, USERPROFILE: home, APPDATA: path.join(home, 'AppData', 'Roaming') });
    await x.init();
    return x;
}

let c: McpTestClient;
test.beforeEach(async () => {
    expect(fs.existsSync(MCP_SERVER), 'plugin/server/server.mjs が無い（node agent-capability/server-src/build.mjs）').toBe(true);
    c = await clientAt(fakeHome('default'));
});
test.afterEach(() => c.close());

async function ok(name: string, args: object, client: McpTestClient = c): Promise<any> {
    const r = await client.call(name, args);
    expect(r.isError, `${name} ${JSON.stringify(args).slice(0, 400)} → ${r.text.slice(0, 1500)}`).toBe(false);
    return r.json;
}
async function fail(name: string, args: object, client: McpTestClient = c): Promise<any> {
    const r = await client.call(name, args);
    expect(r.isError, `${name} は失敗するはず → ${r.text.slice(0, 600)}`).toBe(true);
    return r.json?.error ?? { message: r.text };
}

/**
 * 1 つの note（同じ中身を何度でも作れる — 画面と MCP の 2 つに同じものを作って比べる）:
 * ツリー = o1（.out）/ m1（md）/ fd（仮想フォルダ — m2）/ t1（添付 tree.txt）/ c1（キャンバス）。o1 のノード: n1 one / n2 📎 doc.pdf / n3 ページ pg1 /
 * n4 キャンバス ncv / n5 parent（子 n6）。m1 の本文に 📎 spec.pdf・subpage sub.md・md のキャンバス mcv
 */
interface Fx { dir: string; out: string; m1: string; m2: string; sub: string }
function mkNote(parent: string, name = 'Note'): Fx {
    const dir = path.join(parent, name);
    fs.mkdirSync(dir, { recursive: true });
    put(path.join(dir, 'images', 'pic.png'), PNG);
    put(path.join(dir, 'files', 'doc.pdf'), 'PDF-doc');
    put(path.join(dir, 'files', 'spec.pdf'), 'PDF-spec');
    put(path.join(dir, 'files', 'tree.txt'), 'TREE');
    put(path.join(dir, 'pg1.md'), '# Page P\n\nbody\n');
    put(path.join(dir, 'sub.md'), '# Sub\n\nsub body\n');
    put(path.join(dir, 'm1.md'), '# M1\n\n## 参考\n\nbody\n\n[📎 spec.pdf](files/spec.pdf)\n\n[[Sub]](sub.md)\n\n[[Board2]](mcv.canvas)\n\n## 終わり\n\nend\n');
    put(path.join(dir, 'm2.md'), '# M2\n\nm2 body\n');
    put(path.join(dir, 'c1.canvas'), canvasText('c1', 'Tree Board'));
    put(path.join(dir, 'ncv.canvas'), canvasText('ncv', 'Board', true));
    put(path.join(dir, 'mcv.canvas'), canvasText('mcv', 'Board2', true));
    put(path.join(dir, 'o1.out'), JSON.stringify({
        version: 1, title: 'O1', pageDir: './', imageDir: './images', fileDir: './files', rootIds: ['n1', 'n2', 'n3', 'n4', 'n5'],
        nodes: {
            n1: n('n1', 'one'), n2: n('n2', 'doc.pdf', { filePath: 'files/doc.pdf' }), n3: n('n3', 'Page P', { isPage: true, pageId: 'pg1' }),
            n4: n('n4', 'Board', { canvasId: 'ncv' }), n5: n('n5', 'parent', { children: ['n6'] }), n6: n('n6', 'child', { parentId: 'n5' }),
        },
    }, null, 2));
    put(path.join(dir, 'outline.note'), JSON.stringify({
        version: 1, rootIds: ['o1', 'm1', 'fd', 't1', 'c1'],
        items: {
            o1: { type: 'file', id: 'o1', title: 'O1' },
            m1: { type: 'file', id: 'm1', title: 'M1', ext: 'md' },
            fd: { type: 'folder', id: 'fd', title: 'Folder', childIds: ['m2'], collapsed: false },
            m2: { type: 'file', id: 'm2', title: 'M2', ext: 'md' },
            t1: { type: 'file', id: 't1', title: 'tree.txt', ext: 'file', filename: 'tree.txt' },
            c1: { type: 'file', id: 'c1', title: 'Tree Board', ext: 'canvas' },
        },
    }, null, 2));
    return { dir, out: path.join(dir, 'o1.out'), m1: path.join(dir, 'm1.md'), m2: path.join(dir, 'm2.md'), sub: path.join(dir, 'sub.md') };
}
/** 同じ中身の note を 2 つ（ui = 画面で操作する方・mcp = MCP で操作する方。フォルダの名前は同じ — In-App リンクの note の名前） */
function twins(name: string): { ui: Fx; mcp: Fx } {
    const base = fs.realpathSync(fs.mkdtempSync(path.join(tmpRoot, `${name}-`)));
    return { ui: mkNote(path.join(base, 'ui')), mcp: mkNote(path.join(base, 'mcp')) };
}

/** 台帳（outline.note）の比べる形（画面を開いた・使った記録 — Recent・パネルの幅 — は除く） */
function ledgerView(dir: string): any {
    const s = readJson(path.join(dir, 'outline.note'));
    for (const k of ['history', 'historyPanelHeight', 'historyPanelCollapsed', 'panelWidth']) { delete s[k]; }
    return s;
}

/** 見本の note の台帳の id（これ以外 — 新しく付いた id は乱数 — は出てきた順の名前にそろえて比べる） */
const KNOWN_IDS = new Set(['o1', 'm1', 'fd', 'm2', 't1', 'c1', 'dailynotes', 'pg1', 'sub', 'ncv', 'mcv']);
function ledgerNorm(dir: string): any {
    const s = ledgerView(dir);
    const order: string[] = [];
    const visit = (ids: string[]) => { for (const id of ids || []) { order.push(id); const it = s.items[id]; if (it && it.type === 'folder') { visit(it.childIds); } } };
    visit(s.rootIds);
    for (const id of Object.keys(s.items).sort()) { if (!order.includes(id)) { order.push(id); } }
    const map = new Map<string, string>();
    for (const id of order) { if (!KNOWN_IDS.has(id) && !map.has(id)) { map.set(id, `NEW${map.size}`); } }
    const walk = (v: any): any => {
        if (typeof v === 'string') { return map.get(v) ?? v; }
        if (Array.isArray(v)) { return v.map(walk); }
        if (v && typeof v === 'object') { const o: any = {}; for (const [k, x] of Object.entries(v)) { o[map.get(k) ?? k] = walk(x); } return o; }
        return v;
    };
    return walk(s);
}

/** 台帳のツリーの形（id を除く — 取り込みで新しく付く id は乱数） */
function treeShape(dir: string): any {
    const s = readJson(path.join(dir, 'outline.note'));
    const walk = (ids: string[]): any[] => (ids || []).map((id) => {
        const it = s.items[id];
        if (!it) { return { missing: id }; }
        if (it.type === 'folder') { return { folder: it.title, collapsed: !!it.collapsed, children: walk(it.childIds) }; }
        return { ext: it.ext || 'out', title: it.title, ...(it.filename ? { filename: it.filename } : {}), ...(it.color ? { color: it.color } : {}) };
    });
    return walk(s.rootIds);
}

/** .out のノードの木の形（id を除く — 付け替えでできるノードの id は時刻と乱数）。ノードの欄の名前の並び（L-20261109-new-out-node-format）も */
function outShape(outPath: string): any {
    const d = readJson(outPath);
    const walk = (ids: string[]): any[] => (ids || []).map((id) => {
        const x = d.nodes[id];
        if (!x) { return { missing: id }; }
        return {
            text: x.text, keys: Object.keys(x).sort().join(','),
            ...(x.isPage ? { pageId: x.pageId } : {}), ...(x.filePath ? { filePath: x.filePath } : {}), ...(x.canvasId ? { canvasId: x.canvasId } : {}),
            ...(x.images && x.images.length ? { images: x.images } : {}), ...(x.collapsed ? { collapsed: true } : {}),
            children: walk(x.children || []),
        };
    });
    return walk(d.rootIds);
}

// ─── 本物の host（vscode の stub だけ — canvas-mcp-write.spec.ts と同じ読み込み方） ─────────

interface Host { NotesFileManager: any; mh: any; linkOps: any; cleanupRun: any }
let hostMods: Host | null = null;
function host(): Host {
    if (hostMods) { return hostMods; }
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const Module = require('module'); const o = Module._load;
    const vs = {
        workspace: { getConfiguration: () => ({ get: () => undefined }), fs: { delete: async () => { throw new Error('use trashImpl'); } }, textDocuments: [] },
        Uri: { file: (p: string) => ({ fsPath: p }), joinPath: () => ({}) }, commands: { executeCommand: () => undefined },
        window: { showErrorMessage: () => undefined, showInformationMessage: () => undefined, showWarningMessage: async () => undefined },
        env: { appName: 'Visual Studio Code' }, ViewColumn: {}, EventEmitter: class { /* stub */ },
    };
    Module._load = function (r: string) {
        if (r === 'vscode') { return vs; }
        // eslint-disable-next-line prefer-rest-params
        return o.apply(this, arguments as any);
    };
    try {
        hostMods = {
            NotesFileManager: require('../../src/shared/notes-file-manager').NotesFileManager,
            mh: require('../../src/shared/notes-message-handler'),
            linkOps: require('../../src/shared/md-link-ops'),
            cleanupRun: require('../../src/shared/notes-cleanup-run'),
        };
        return hostMods;
    } finally { Module._load = o; }
}

/** 画面の host（handleNotesMessage）に、画面が送る message を渡す（1 つの note の NotesFileManager を使い続ける — 画面と同じ） */
function hostFor(dir: string) {
    const H = host();
    const fm = new H.NotesFileManager(dir);
    fm.getStructure();
    const posted: any[] = [];
    const sender = { postMessage: (m: unknown) => { posted.push(JSON.parse(JSON.stringify(m))); } };
    const platform: any = { getAllNoteFolders: () => [dir], showErrorMessage: () => undefined, showInformationMessage: () => undefined, savePanelCollapsed: () => undefined };
    return {
        fm, posted, sender,
        send: async (msg: any) => { await H.mh.handleNotesMessage(msg, fm, sender, platform); },
    };
}

/** テスト用の webview の bridge の名前 → 本番の host の message の type（caa-harness の MOCK_TYPE_TO_HOST と同じ考え — 本番 notes-host-bridge.js の type） */
const BRIDGE_TO_HOST: Record<string, string> = { setItemColor: 'notesSetItemColor', toggleFolder: 'notesToggleFolder', moveItems: 'notesMoveItems', moveItem: 'notesMoveItem', openDailyNotes: 'notesOpenDailyNotes' };

/** standalone-notes.html を開き、ツリーを note の台帳で描く（画面の host が送る形 — listFiles・getStructureForWebview）。currentFile = 開いているファイル */
async function openTree(page: Page, h: ReturnType<typeof hostFor>, dir: string, currentFile: string | null = null): Promise<void> {
    await page.goto('/standalone-notes.html');
    await page.waitForFunction(() => (window as any).__testApi?.ready);
    await page.evaluate(({ fileList, structure, folderName, cur }) => {
        (window as any).__testApi.initNotesPanel(fileList, cur, structure, null, folderName);
    }, { fileList: h.fm.listFiles(), structure: h.fm.getStructureForWebview(), folderName: path.basename(dir), cur: currentFile });
    await page.evaluate(() => { const api = (window as any).__testApi; api.notesMessages.length = 0; api.messages.length = 0; });
}

/** 画面が送った message を本物の host へ（本番の type に直して）・host の返事（ツリーの送り直し）を画面へ。送った message を返す */
async function pumpTree(page: Page, h: ReturnType<typeof hostFor>): Promise<any[]> {
    const msgs: any[] = await page.evaluate(() => {
        const api = (window as any).__testApi;
        return JSON.parse(JSON.stringify(api.notesMessages.splice(0).concat(api.messages.splice(0))));
    });
    const sent: any[] = [];
    for (const m of msgs) {
        const msg = { ...m, type: BRIDGE_TO_HOST[m.type] ?? m.type };
        sent.push(msg);
        await h.send(msg);
    }
    for (const r of h.posted.splice(0)) {
        if (r.type === 'notesFileListChanged') {
            await page.evaluate((x) => { (window as any).__notesFileListHandler(x.fileList, x.currentFile, x.structure, x.noteFolderName); }, r);
        }
    }
    return sent;
}

const row = (id: string) => `#notesFileList .file-panel-item[data-item-id="${id}"]`;
const folderHeader = (id: string) => `#notesFileList .file-panel-folder[data-folder-id="${id}"] > .file-panel-folder-header`;
async function menuPick(page: Page, target: string, label: string | RegExp): Promise<void> {
    await page.locator(target).first().click({ button: 'right' });
    await page.locator('.file-panel-context-menu .file-panel-context-item', { hasText: label }).first().click();
}

// ═══════════════════════════════════════════════════════════════════════════
// MRP-AC-2 ツリー
// ═══════════════════════════════════════════════════════════════════════════

test.describe('MRP-AC-2 fractal_tree は画面のツリーの操作と同じ中身', () => {
    test('MRP-AC-2 色・お気に入り・フォルダの開閉・ノートの名前: 本物の画面（右クリックの Set Color / ☆・フォルダの ▶・名前の欄）が送る message を本物の host に渡した outline.note と、fractal_tree の set-color / set-favorite / set-collapsed / set-note-title の outline.note が同じ。外す（None・★ Unfavorite・開く・名前を空に）も同じ', async ({ page }) => {
        const t = twins('props');
        const h = hostFor(t.ui.dir);
        await openTree(page, h, t.ui.dir);

        // ── 付ける（画面） ──
        await menuPick(page, row('o1'), 'Set Color');
        await page.locator('.file-panel-context-menu .file-panel-color-swatch[data-color="red"]').click();
        await menuPick(page, row('m1'), /Add to Favorites/);
        await page.locator(folderHeader('fd')).click();
        await menuPick(page, folderHeader('fd'), 'Set Color');
        await page.locator('.file-panel-context-menu .file-panel-color-swatch[data-color="teal"]').click();
        await page.locator('#notesTitleLabel').click();
        await page.keyboard.press(process.platform === 'darwin' ? 'Meta+A' : 'Control+A');
        await page.keyboard.type('仕事ノート');
        await page.keyboard.press('Enter');
        const sent = (await pumpTree(page, h)).filter((m) => m.type !== 'notesSavePanelWidth');
        expect(sent.map((m) => ({ ...m }))).toEqual([
            { type: 'notesSetItemColor', itemId: 'o1', color: 'red' },
            { type: 'notesToggleFavorite', fileId: 'm1' },
            { type: 'notesToggleFolder', folderId: 'fd' },
            { type: 'notesSetItemColor', itemId: 'fd', color: 'teal' },
            { type: 'notesSetNoteTitle', title: '仕事ノート' },
        ]);
        // ── 付ける（MCP） ──
        await ok('fractal_tree', { noteDir: t.mcp.dir, op: 'set-color', item: 'O1', color: 'red' });
        await ok('fractal_tree', { noteDir: t.mcp.dir, op: 'set-favorite', item: 'm1', favorite: true });
        await ok('fractal_tree', { noteDir: t.mcp.dir, op: 'set-collapsed', item: 'Folder', collapsed: true });
        await ok('fractal_tree', { noteDir: t.mcp.dir, op: 'set-color', item: 'fd', color: 'teal' });
        await ok('fractal_tree', { noteDir: t.mcp.dir, op: 'set-note-title', title: '仕事ノート' });
        expect(ledgerView(t.mcp.dir)).toEqual(ledgerView(t.ui.dir));
        expect(ledgerView(t.mcp.dir)).toMatchObject({ noteTitle: '仕事ノート', favorites: ['m1'], items: { o1: { color: 'red' }, fd: { color: 'teal', collapsed: true } } });

        // ── 外す（画面: None・★ Unfavorite・▼・名前を空に → フォルダ名へ） ──
        await menuPick(page, row('o1'), 'Set Color');
        await page.locator('.file-panel-context-menu .file-panel-color-none').click();
        await menuPick(page, `#notesFileList .file-panel-item[data-item-id="m1"]:not([data-fav-section="1"])`, /Unfavorite/);
        await page.locator(folderHeader('fd')).click();
        await page.locator('#notesTitleLabel').click();
        await page.keyboard.press(process.platform === 'darwin' ? 'Meta+A' : 'Control+A');
        await page.keyboard.press('Backspace');
        await page.keyboard.press('Enter');
        const sent2 = (await pumpTree(page, h)).filter((m) => m.type !== 'notesSavePanelWidth');
        expect(sent2).toEqual([
            { type: 'notesSetItemColor', itemId: 'o1', color: null },
            { type: 'notesToggleFavorite', fileId: 'm1' },
            { type: 'notesToggleFolder', folderId: 'fd' },
            { type: 'notesSetNoteTitle', title: '' },
        ]);
        await ok('fractal_tree', { noteDir: t.mcp.dir, op: 'set-color', item: 'o1', color: null });
        await ok('fractal_tree', { noteDir: t.mcp.dir, op: 'set-favorite', item: 'm1', favorite: false });
        await ok('fractal_tree', { noteDir: t.mcp.dir, op: 'set-collapsed', item: 'fd', collapsed: false });
        await ok('fractal_tree', { noteDir: t.mcp.dir, op: 'set-note-title', title: '' });
        expect(ledgerView(t.mcp.dir)).toEqual(ledgerView(t.ui.dir));
        expect(ledgerView(t.mcp.dir).noteTitle).toBeUndefined();
        expect(ledgerView(t.mcp.dir).items.o1.color).toBeUndefined();

        // 今と同じ値は書かない（toggle を 2 回しない — 画面のボタンを押すのと違い、MCP は「どうしたいか」を受ける）
        const before = hashOf(path.join(t.mcp.dir, 'outline.note'));
        const r = await ok('fractal_tree', { noteDir: t.mcp.dir, op: 'set-favorite', item: 'm1', favorite: false, expectedHash: before });
        expect(r.unchanged).toBe(true);
        expect(hashOf(path.join(t.mcp.dir, 'outline.note'))).toBe(before);
        // パレットに無い色は断る（画面の host も書かない — 同じ正典 NotesFileManager.setItemColor）
        const e = await fail('fractal_tree', { noteDir: t.mcp.dir, op: 'set-color', item: 'o1', color: 'magenta' });
        expect(e.code).toBe('INVALID');
        expect(hashOf(path.join(t.mcp.dir, 'outline.note'))).toBe(before);
        const uiBefore = hashOf(path.join(t.ui.dir, 'outline.note'));
        await h.send({ type: 'notesSetItemColor', itemId: 'o1', color: 'magenta' });
        expect(hashOf(path.join(t.ui.dir, 'outline.note')), '画面の host もパレットに無い色は書かない').toBe(uiBefore);
        expect(h.fm.setItemColor('o1', 'magenta')).toBe('invalid');
        expect(h.fm.setItemColor('nope', 'red')).toBe('not-found');
    });

    test('MRP-AC-2 move-items: ツリーの複数選択の D&D（notesMoveItems → 正典 NotesFileManager.moveItems — index は抜く前の兄弟の位置）と同じ並び。after・フォルダの中・選んだフォルダの中のもの・自分の中へは断る', async () => {
        const t = twins('move-items');
        const h = hostFor(t.ui.dir);
        // 画面: [o1, t1] を fd の中の末尾へ（index = 抜く前の fd の childIds の長さ）
        await h.send({ type: 'notesMoveItems', itemIds: ['o1', 't1'], targetParentId: 'fd', index: 1 });
        await ok('fractal_tree', { noteDir: t.mcp.dir, op: 'move-items', items: ['O1', 'tree.txt'], parentFolder: 'Folder' });
        expect(ledgerView(t.mcp.dir)).toEqual(ledgerView(t.ui.dir));
        // 画面: [c1, m2] をルートの m1 の直後へ（index = 抜く前のルートの並びの m1 の次）
        const rootBefore: string[] = ledgerView(t.ui.dir).rootIds;
        await h.send({ type: 'notesMoveItems', itemIds: ['c1', 'm2'], targetParentId: null, index: rootBefore.indexOf('m1') + 1 });
        await ok('fractal_tree', { noteDir: t.mcp.dir, op: 'move-items', items: ['c1', 'M2'], after: 'M1' });
        expect(ledgerView(t.mcp.dir)).toEqual(ledgerView(t.ui.dir));
        expect(ledgerView(t.mcp.dir).rootIds).toEqual(['m1', 'c1', 'm2', 'fd']);
        // フォルダとその中のものを選んだら中のものはフォルダと動く（画面の webview と同じ — 祖先も選んだ子孫を外す）
        await ok('fractal_tree', { noteDir: t.mcp.dir, op: 'move-items', items: ['fd', 'o1'], position: 'first' });
        expect(ledgerView(t.mcp.dir).rootIds[0]).toBe('fd');
        expect(ledgerView(t.mcp.dir).items.fd.childIds).toEqual(['o1', 't1']);
        // フォルダを自分の中へは動かさない（何も書かない）
        const before = hashOf(path.join(t.mcp.dir, 'outline.note'));
        await ok('fractal_tree', { noteDir: t.mcp.dir, op: 'create-folder', title: 'Inner', parentFolder: 'fd' });
        const h2 = hashOf(path.join(t.mcp.dir, 'outline.note'));
        expect(h2).not.toBe(before);
        const e = await fail('fractal_tree', { noteDir: t.mcp.dir, op: 'move-items', items: ['fd', 'm1'], parentFolder: 'Inner' });
        expect(e.code).toBe('INVALID');
        expect(hashOf(path.join(t.mcp.dir, 'outline.note'))).toBe(h2);
        // after に動かす項目は使えない
        expect((await fail('fractal_tree', { noteDir: t.mcp.dir, op: 'move-items', items: ['m1', 'c1'], after: 'c1' })).code).toBe('INVALID');
    });

    test('MRP-AC-2 import: 外のファイル・md（画像ごと）・フォルダ（中の md・サブフォルダ・.canvas）を、画面のツリーへの D&D（notesRegisterExternalUris → 正典 registerExternalDroppedUris）と同じツリー・同じ実体に。秘密の置き場（中の id_rsa も）は何も書かずに断る', async () => {
        const t = twins('import');
        const ext = fs.realpathSync(fs.mkdtempSync(path.join(tmpRoot, 'ext-')));
        put(path.join(ext, 'a.md'), '# A doc\n\n![](pic.png)\n\n[📎 note.txt](note.txt)\n');
        put(path.join(ext, 'pic.png'), PNG);
        put(path.join(ext, 'note.txt'), 'NOTE');
        put(path.join(ext, 'plain.pdf'), 'PDF-plain');
        put(path.join(ext, 'dir', 'x.txt'), 'X');
        put(path.join(ext, 'dir', 'sub', 'y.md'), '# Y\n\n![](img/q.png)\n');
        put(path.join(ext, 'dir', 'sub', 'img', 'q.png'), PNG);
        put(path.join(ext, 'dir', 'board.canvas'), canvasText('board', 'Ext Board'));
        const paths = [path.join(ext, 'a.md'), path.join(ext, 'plain.pdf'), path.join(ext, 'dir')];
        // 画面: VS Code のエクスプローラーからツリーの fd の先頭へ（provider の notesRegisterExternalUris と同じ — uri の並び・index 0）
        const H = host();
        const h = hostFor(t.ui.dir);
        const r = H.mh.registerExternalDroppedUris(h.fm, paths.map((p) => pathToFileURL(p).href), 'fd', 0, h.sender);
        expect(r.failed).toEqual([]);
        const res = await ok('fractal_tree', { noteDir: t.mcp.dir, op: 'import', paths, parentFolder: 'Folder', position: 'first' });
        expect(res.registered).toBe(3);
        expect(treeShape(t.mcp.dir)).toEqual(treeShape(t.ui.dir));
        // 実体: md は画像・📎 ごと note の直下へ（リンクは写した先）、フォルダの中も同じ
        const mdOf = (dir: string, title: string) => {
            const s = readJson(path.join(dir, 'outline.note'));
            const id = Object.keys(s.items).find((k) => s.items[k].title === title && s.items[k].ext === 'md')!;
            // 同じ名前があったときの写しの名前（copy-<時刻>-…）は時刻で決まる — 形だけを比べる
            return fs.readFileSync(path.join(dir, `${id}.md`), 'utf8').replace(/copy-\d+-/g, 'copy-N-');
        };
        expect(mdOf(t.mcp.dir, 'A doc')).toBe(mdOf(t.ui.dir, 'A doc'));
        expect(mdOf(t.mcp.dir, 'Y')).toBe(mdOf(t.ui.dir, 'Y'));
        expect(mdOf(t.mcp.dir, 'A doc')).toMatch(/!\[\]\(images\/copy-N-pic\.png\)/);   // note に同じ名前の画像があるので空いた名前に（画面と同じ）
        const list = (dir: string) => ['images', 'files'].flatMap((d) => fs.readdirSync(path.join(dir, d)).map((f) => `${d}/${f.replace(/copy-\d+-/g, 'copy-N-')}`)).sort();
        expect(list(t.mcp.dir)).toEqual(list(t.ui.dir));
        expect(res.items.map((x: any) => x.title)).toEqual(expect.arrayContaining(['A doc', 'plain.pdf', 'dir', 'sub', 'Y', 'x.txt', 'Ext Board']));

        // 秘密の置き場: フォルダの中の id_rsa・.env は何も書かずに断る（fractal_attach と同じ関数 — secret-path）
        const sec = fs.realpathSync(fs.mkdtempSync(path.join(tmpRoot, 'secret-')));
        put(path.join(sec, 'keys', 'id_rsa'), 'PRIVATE');
        put(path.join(sec, 'keys', 'readme.md'), '# readme\n');
        const before = { ledger: hashOf(path.join(t.mcp.dir, 'outline.note')), files: list(t.mcp.dir) };
        const e = await fail('fractal_tree', { noteDir: t.mcp.dir, op: 'import', paths: [path.join(sec, 'keys')] });
        expect(e).toMatchObject({ code: 'INVALID', reason: 'secret-path' });
        put(path.join(sec, '.env'), 'TOKEN=1');
        expect((await fail('fractal_tree', { noteDir: t.mcp.dir, op: 'import', paths: [path.join(sec, '.env')] })).reason).toBe('secret-path');
        // md の中から指した .env も（写した後に分かる — 書いたものは戻す）
        put(path.join(sec, 'doc.md'), '# doc\n\n[📎 env](.env)\n');
        expect((await fail('fractal_tree', { noteDir: t.mcp.dir, op: 'import', paths: [path.join(sec, 'doc.md')] })).reason).toBe('secret-path');
        expect(hashOf(path.join(t.mcp.dir, 'outline.note'))).toBe(before.ledger);
        expect(list(t.mcp.dir)).toEqual(before.files);
        expect(fs.readdirSync(t.mcp.dir).filter((f) => f.endsWith('.md')).length).toBe(fs.readdirSync(t.ui.dir).filter((f) => f.endsWith('.md')).length);
        // 1 つでも取り込めなければ何も書かない（無いパス）
        expect((await fail('fractal_tree', { noteDir: t.mcp.dir, op: 'import', paths: [path.join(ext, 'plain.pdf'), path.join(ext, 'nope.pdf')] })).code).toBe('NOT_FOUND');
        expect(hashOf(path.join(t.mcp.dir, 'outline.note'))).toBe(before.ledger);
    });

    test('MRP-AC-2 link-folder / relink-folder: 画面の New link folder・Re-link（正典 folderLinkAdd / folderLinkRelink — フォルダを選ぶ画面の代わりに渡したフォルダ）と同じ台帳。ノートのフォルダ自身・親・中・もうリンクしたもの・秘密の置き場は断る', async () => {
        const t = twins('link');
        const real = fs.realpathSync(fs.mkdtempSync(path.join(tmpRoot, 'linked-')));
        const real2 = fs.realpathSync(fs.mkdtempSync(path.join(tmpRoot, 'linked2-')));
        const H = host();
        const h = hostFor(t.ui.dir);
        const deps = (p: string) => ({
            showOpenDialog: async () => [{ fsPath: p }], showInputBox: async () => undefined, showErrorMessage: () => undefined, showInformationMessage: () => undefined,
            executeCommand: () => undefined, clipboardWriteText: () => undefined, uriFile: (x: string) => ({ fsPath: x }), t: () => undefined,
        });
        const uiId = await H.mh.folderLinkAdd(h.fm, deps(real), h.sender, 'fd');
        expect(uiId).toBeTruthy();
        const r = await ok('fractal_tree', { noteDir: t.mcp.dir, op: 'link-folder', folderPath: real, parentFolder: 'Folder' });
        const strip = (dir: string, id: string) => { const v = ledgerView(dir); const it = v.items[id]; delete v.items[id]; v.items.LINK = { ...it, id: 'LINK' }; v.items.fd.childIds = v.items.fd.childIds.map((x: string) => (x === id ? 'LINK' : x)); return v; };
        expect(strip(t.mcp.dir, r.itemId)).toEqual(strip(t.ui.dir, uiId));
        // Re-link
        expect(await H.mh.folderLinkRelink(h.fm, uiId, deps(real2), h.sender)).toBe(true);
        await ok('fractal_tree', { noteDir: t.mcp.dir, op: 'relink-folder', item: r.itemId, folderPath: real2 });
        expect(strip(t.mcp.dir, r.itemId)).toEqual(strip(t.ui.dir, uiId));
        // 断る（何も書かない）: ノート自身・親・中・もうリンクしたもの（同じ実体）・秘密の置き場
        const before = hashOf(path.join(t.mcp.dir, 'outline.note'));
        fs.mkdirSync(path.join(t.mcp.dir, 'inside'), { recursive: true });
        for (const [p, reason] of [[t.mcp.dir, 'self'], [path.dirname(t.mcp.dir), 'ancestor'], [path.join(t.mcp.dir, 'inside'), 'descendant'], [real2, 'duplicate']] as const) {
            const e = await fail('fractal_tree', { noteDir: t.mcp.dir, op: 'link-folder', folderPath: p });
            expect(e, p).toMatchObject({ code: 'INVALID', reason });
        }
        const home = fakeHome('link-secret');
        fs.mkdirSync(path.join(home, '.ssh'), { recursive: true });
        const x = await clientAt(home);
        try {
            const e = await fail('fractal_tree', { noteDir: t.mcp.dir, op: 'link-folder', folderPath: path.join(home, '.ssh') }, x);
            expect(e).toMatchObject({ code: 'INVALID', reason: 'secret-path' });
        } finally { x.close(); }
        expect(hashOf(path.join(t.mcp.dir, 'outline.note'))).toBe(before);
    });
});

// ═══════════════════════════════════════════════════════════════════════════
// MRP-AC-2 付け替え（relink）
// ═══════════════════════════════════════════════════════════════════════════

/** md の比べる形（空の行を除く — 入れたブロックの前後の空行は入れ方で変わる） */
const mdLines = (p: string) => fs.readFileSync(p, 'utf8').split('\n').filter((l) => l.trim() !== '');
/** MCP の md から入れた 1 行を除いた形（画面は editor が caret の所に入れる — 入れる所は違ってよい。入れたリンクの md は別に比べる） */
function mdWithout(p: string, inserted: string): string[] {
    const lines = mdLines(p);
    const i = lines.indexOf(inserted);
    expect(i, `md に入れたリンク ${inserted} が無い:\n${lines.join('\n')}`).toBeGreaterThan(-1);
    return lines.filter((_, k) => k !== i);
}
const batchDeps = { confirmLarge: () => true, notifyLimitExceeded: () => undefined, notifyOutcome: () => undefined };
const filesOf = (dir: string) => (fs.readdirSync(dir, { recursive: true } as any) as unknown[]).map(String).filter((f) => !f.startsWith('.') && !f.includes(`${path.sep}.`)).sort();

interface RelinkCase {
    name: string;
    /** 画面の道（provider・host と同じ正典の関数に、画面の D&D が渡すのと同じ引数）。.out は閉じている（開いていないノートの .out へ書く道） */
    ui: (h: ReturnType<typeof hostFor>, f: Fx) => Promise<unknown> | unknown;
    mcp: (f: Fx) => object;
    /** md の先（画面は md の editor へ「リンクを入れる」を送る — その md を比べる） */
    toMd?: (f: Fx) => string;
}
const RELINK_CASES: RelinkCase[] = [
    // ── ツリーの項目 → ノード（開いている outliner への D&D と同じ 1 本の dropFilesResult — 閉じた .out は host が同じ並べ方で書く） ──
    { name: 'ツリーの添付 → ノードの後ろ', ui: (h, f) => host().mh.importTreeItemsIntoOutBatch(h.fm, h.sender, [{ kind: 'file', id: 't1' }], 'o1', 'n1', 'after', batchDeps),
        mcp: (f) => ({ from: { noteDir: f.dir, item: 'tree.txt' }, to: { note: f.out, parent: 'one', position: 'after' } }) },
    { name: 'ツリーの md → ノードの子の先頭（ページ）', ui: (h, f) => host().mh.importTreeItemsIntoOutBatch(h.fm, h.sender, [{ kind: 'md', id: 'm2' }], 'o1', 'n5', 'child', batchDeps),
        mcp: (f) => ({ from: { noteDir: f.dir, item: 'M2' }, to: { note: f.out, parent: 'n5', position: 'first' } }) },
    { name: 'ツリーのキャンバス → ルートの末尾（キャンバスのノード）', ui: (h, f) => host().mh.importTreeItemsIntoOutBatch(h.fm, h.sender, [{ kind: 'canvas', id: 'c1' }], 'o1', null, null, batchDeps),
        mcp: (f) => ({ from: { noteDir: f.dir, item: 'c1' }, to: { note: f.out } }) },
    // ── ツリーの項目 → md（md の editor へ — 画面は caret の所に入れる） ──
    { name: 'ツリーの添付 → md の 📎', ui: (h, f) => host().mh.treeItemToMdEditor(h.fm, h.sender, { kind: 'file', id: 't1' }, f.m1, false, false, h.sender),
        mcp: (f) => ({ from: { noteDir: f.dir, item: 't1' }, to: { md: f.m1, heading: '参考' } }), toMd: (f) => f.m1 },
    { name: 'ツリーの md → md の subpage', ui: (h, f) => host().mh.treeItemToMdEditor(h.fm, h.sender, { kind: 'md', id: 'm2' }, f.m1, false, false, h.sender),
        mcp: (f) => ({ from: { noteDir: f.dir, item: 'm2' }, to: { md: f.m1 } }), toMd: (f) => f.m1 },
    { name: 'ツリーのキャンバス → md のキャンバス', ui: (h, f) => host().mh.treeItemToMdEditor(h.fm, h.sender, { kind: 'canvas', id: 'c1' }, f.m1, false, false, h.sender),
        mcp: (f) => ({ from: { noteDir: f.dir, item: 'Tree Board' }, to: { md: f.m1, heading: '終わり', mdPosition: 'start' } }), toMd: (f) => f.m1 },
    // ── ノードの添付 → ツリー（バレットの D&D — 正典 treeNodeAssetsRegister） ──
    { name: 'ノードの 📎 → ツリーのフォルダの先頭', ui: (h, f) => host().mh.treeNodeAssetsRegister(h.fm, h.sender, { outFileKey: f.out, nodeId: 'n2', assets: [{ kind: 'file', filePath: 'files/doc.pdf' }] }, 'fd', 0),
        mcp: (f) => ({ from: { note: f.out, node: 'n2' }, to: { tree: f.dir, parentFolder: 'Folder', position: 'first' } }) },
    { name: 'ノードのページ → ツリーの md', ui: (h, f) => host().mh.treeNodeAssetsRegister(h.fm, h.sender, { outFileKey: f.out, nodeId: 'n3', assets: [{ kind: 'page', pageId: 'pg1' }] }, null, 0),
        mcp: (f) => ({ from: { note: f.out, node: 'Page P', asset: 'page' }, to: { tree: f.dir } }) },
    { name: 'ノードのキャンバス → ツリーのキャンバス', ui: (h, f) => host().mh.treeNodeAssetsRegister(h.fm, h.sender, { outFileKey: f.out, nodeId: 'n4', assets: [{ kind: 'canvas', canvasId: 'ncv' }] }, null, 0),
        mcp: (f) => ({ from: { note: f.out, node: 'n4' }, to: { tree: f.dir } }) },
    // ── ノードの添付 → md（md の editor へ — 正典 attachOutNodeFileToMd / importOutPageNodeToMd / importOutCanvasNodeToMd） ──
    { name: 'ノードの 📎 → md', ui: (h, f) => host().mh.attachOutNodeFileToMd(h.fm, h.sender, { outFileKey: f.out, nodeId: 'n2' }, f.m1),
        mcp: (f) => ({ from: { note: f.out, node: 'n2' }, to: { md: f.m1 } }), toMd: (f) => f.m1 },
    { name: 'ノードのページ → md の subpage', ui: (h, f) => host().mh.importOutPageNodeToMd(h.fm, h.sender, { outFileKey: f.out, nodeId: 'n3', pageId: 'pg1', title: 'Page P' }, f.m1),
        mcp: (f) => ({ from: { note: f.out, node: 'n3' }, to: { md: f.m1, heading: '参考' } }), toMd: (f) => f.m1 },
    { name: 'ノードのキャンバス → md のキャンバス', ui: (h, f) => host().mh.importOutCanvasNodeToMd(h.fm, h.sender, { outFileKey: f.out, nodeId: 'n4' }, f.m1),
        mcp: (f) => ({ from: { note: f.out, node: 'Board' }, to: { md: f.m1 } }), toMd: (f) => f.m1 },
    // ── md のリンク → ツリー（元の md からリンクを外す） ──
    { name: 'md の 📎 → ツリー', ui: (h, f) => host().mh.treeFileRegisterFromMdLink(h.fm, h.sender, { href: 'files/spec.pdf', sourceMdPath: f.m1 }, null, 0),
        mcp: (f) => ({ from: { md: f.m1, href: 'files/spec.pdf' }, to: { tree: f.dir } }) },
    { name: 'md の subpage → ツリーの md', ui: (h, f) => host().mh.registerSubpageFromMdCore(h.fm, { href: 'sub.md', sourceMdPath: f.m1, title: 'Sub' }, 'fd', 1, h.sender),
        mcp: (f) => ({ from: { md: f.m1, href: 'sub.md' }, to: { tree: f.dir, parentFolder: 'fd', position: 'last' } }) },
    { name: 'md のキャンバス → ツリーのキャンバス', ui: (h, f) => host().mh.registerSubpageFromMdCore(h.fm, { href: 'mcv.canvas', sourceMdPath: f.m1, title: 'Board2' }, null, 0, h.sender),
        mcp: (f) => ({ from: { md: f.m1, href: 'mcv.canvas' }, to: { tree: f.dir } }) },
    // ── md のリンク → ノード（md のリンクの D&D — 1 本の dropFilesResult） ──
    { name: 'md の 📎 → ノード', ui: (h, f) => host().mh.importMdLinksIntoOutBatch(h.fm, h.sender, { sourceMdPath: f.m1, items: [{ kind: 'file', href: 'files/spec.pdf' }] }, 'o1', 'n1', 'after', batchDeps),
        mcp: (f) => ({ from: { md: f.m1, href: 'files/spec.pdf' }, to: { note: f.out, parent: 'n1', position: 'after' } }) },
    { name: 'md の subpage → ノード（ページ）', ui: (h, f) => host().mh.importMdLinksIntoOutBatch(h.fm, h.sender, { sourceMdPath: f.m1, items: [{ kind: 'subpage', href: 'sub.md', title: 'Sub' }] }, 'o1', null, null, batchDeps),
        mcp: (f) => ({ from: { md: f.m1, href: 'sub.md' }, to: { note: f.out } }) },
    { name: 'md のキャンバス → ノード', ui: (h, f) => host().mh.importMdLinksIntoOutBatch(h.fm, h.sender, { sourceMdPath: f.m1, items: [{ kind: 'subpage', href: 'mcv.canvas', title: 'Board2' }] }, 'o1', 'n6', 'before', batchDeps),
        mcp: (f) => ({ from: { md: f.m1, href: 'mcv.canvas' }, to: { note: f.out, parent: 'child', position: 'before' } }) },
    // ── md のリンク → 別の md（md の editor へ） ──
    { name: 'md の 📎 → 別の md', ui: (h, f) => host().mh.attachMdFileLinkToMd(h.fm, h.sender, { href: 'files/spec.pdf', sourceMdPath: f.m1 }, f.m2),
        mcp: (f) => ({ from: { md: f.m1, href: 'files/spec.pdf' }, to: { md: f.m2 } }), toMd: (f) => f.m2 },
    { name: 'md の subpage → 別の md', ui: (h, f) => host().mh.linkMdSubpageToMd(h.fm, h.sender, { href: 'sub.md', sourceMdPath: f.m1, title: 'Sub' }, f.m2),
        mcp: (f) => ({ from: { md: f.m1, href: 'sub.md' }, to: { md: f.m2 } }), toMd: (f) => f.m2 },
    { name: 'md のキャンバス → 別の md', ui: (h, f) => host().mh.linkMdSubpageToMd(h.fm, h.sender, { href: 'mcv.canvas', sourceMdPath: f.m1, title: 'Board2' }, f.m2),
        mcp: (f) => ({ from: { md: f.m1, href: 'mcv.canvas' }, to: { md: f.m2 } }), toMd: (f) => f.m2 },
];

/** md の editor（standalone-notes.html の本物の editor.js）に md を読み込ませる。返すのはその editor の今の md を返す関数を呼べるようにしたもの */
async function loadEditor(page: Page): Promise<void> {
    await page.goto('/standalone-notes.html');
    await page.waitForFunction(() => (window as any).__testApi?.ready);
}
/** md の editor に text を読み込み、host の message を送り、直列化した md を返す */
async function editorAfter(page: Page, text: string, msg: object): Promise<string> {
    return page.evaluate(({ text: tx, msg: m }) => {
        const w = window as any;
        w.__testApi.loadMarkdownPane(tx);
        w.__testApi.emitHostMessage(m);
        const insts = w.EditorInstance ? w.EditorInstance.instances : [];
        const el = document.querySelector('.markdown-container .editor');
        const inst = insts.filter((i: any) => i.container && el && i.container.contains(el)).pop();
        return inst ? inst._getMarkdown() : '';
    }, { text, msg });
}

test.describe('MRP-AC-2 relink は画面の D&D の付け替えと同じ中身', () => {
    for (const k of RELINK_CASES) {
        test(`MRP-AC-2 relink: ${k.name} — 画面の D&D と同じ正典の関数・同じ引数（provider と同じ）の結果と、fractal_attach relink の台帳・.out・md・実体が同じ（md へは editor へ送る「リンクを入れる」と同じ md を md のファイルへ）`, async () => {
            const t = twins('relink');
            const h = hostFor(t.ui.dir);
            const r = await k.ui(h, t.ui);
            const uiFailed = r === false || r === 0 || (!!r && typeof r === 'object' && !!(r as any).outcome && (r as any).outcome.succeeded !== 1)
                || (!!r && typeof r === 'object' && (r as any).ok === false);
            expect(uiFailed, `画面の道が失敗した: ${JSON.stringify(r)}`).toBe(false);
            const res = await ok('fractal_attach', { op: 'relink', ...k.mcp(t.mcp) });
            expect(ledgerNorm(t.mcp.dir)).toEqual(ledgerNorm(t.ui.dir));
            expect(outShape(t.mcp.out)).toEqual(outShape(t.ui.out));
            expect(filesOf(t.mcp.dir)).toEqual(filesOf(t.ui.dir));
            for (const md of ['m1.md', 'm2.md', 'sub.md', 'pg1.md']) {
                const a = path.join(t.ui.dir, md), b = path.join(t.mcp.dir, md);
                if (!fs.existsSync(a)) { expect(fs.existsSync(b), md).toBe(false); continue; }
                if (k.toMd && path.basename(k.toMd(t.ui)) === md) {
                    // 画面: editor へ送った「リンクを入れる」は 1 つ — それを md にしたもの（md-link-ops — editor が直列化するのと同じ形。
                    // 下の editor の試験で本物の editor と比べる）が、MCP が md のファイルへ書いた 1 行
                    const msgs = h.posted.filter((m) => m.type === 'insertFileLink' || m.type === 'insertSubpageLink');
                    expect(msgs.length, JSON.stringify(h.posted.map((m) => m.type))).toBe(1);
                    const line = host().linkOps.insertLinkMessageMarkdown(msgs[0]);
                    expect(res.inserted.map((x: any) => x.markdown)).toEqual([line]);
                    expect(mdWithout(b, line)).toEqual(mdLines(a));
                } else {
                    expect(fs.readFileSync(b, 'utf8'), md).toBe(fs.readFileSync(a, 'utf8'));
                }
            }
            // ノードの形は outliner-model の addNode と同じ欄（L-20261109-new-out-node-format）— 読み直して旧形式の印が出ない
            const errs: string[] = [];
            const orig = console.error;
            console.error = (...a: unknown[]) => { errs.push(a.map(String).join(' ')); };
            try { new OutlinerModel(readJson(t.mcp.out)); } finally { console.error = orig; }
            expect(errs.filter((e) => /旧形式/.test(e))).toEqual([]);
        });
    }

    test('MRP-AC-2 relink: 開いている outliner への D&D（画面の webview が dropFilesResult でノードを入れて保存）と、閉じた .out へ書く relink のノードが同じ形（並べ方・欄）', async ({ page }) => {
        const t = twins('relink-open');
        const h = hostFor(t.ui.dir);
        // 画面: o1 を開いている（current file）— host は dropFilesResult を webview へ送り、webview（outliner.js）がノードを入れて保存する
        h.fm.openFile(t.ui.out);
        await host().mh.importTreeItemsIntoOutBatch(h.fm, h.sender, [{ kind: 'file', id: 't1' }, { kind: 'md', id: 'm2' }], 'o1', 'n5', 'child', batchDeps);
        const drop = h.posted.find((m) => m.type === 'dropFilesResult');
        expect(drop, JSON.stringify(h.posted.map((m) => m.type))).toBeTruthy();
        await loadEditor(page);
        const saved = await page.evaluate(({ data, msg }) => {
            const api = (window as any).__testApi;
            api.initOutliner(data);
            const w = window as any;
            // Notes の harness は init ごとに handler を積む（本番の webview は 1 回）→ いまの outliner の 1 本にだけ渡す（outliner-image-drop.spec.ts と同じ）
            const hs = w.__hostMessageHandlers || [];
            if (hs.length > 0) { hs[hs.length - 1](msg); } else { w.__hostMessageHandler(msg); }
            if (w.Outliner && w.Outliner.flushSync) { w.Outliner.flushSync(); }
            return api.getSerializedData();
        }, { data: readJson(t.ui.out), msg: drop });
        expect(saved).toBeTruthy();
        fs.writeFileSync(t.ui.out, JSON.stringify(saved, null, 2));
        // MCP（閉じた .out）: 同じ 2 つを同じ所へ（1 つずつ — 2 つ目は 1 つ目の後ろ = 画面の 1 本の dropFilesResult と同じ並び）
        const a1 = await ok('fractal_attach', { op: 'relink', from: { noteDir: t.mcp.dir, item: 't1' }, to: { note: t.mcp.out, parent: 'n5', position: 'first' } });
        await ok('fractal_attach', { op: 'relink', from: { noteDir: t.mcp.dir, item: 'm2' }, to: { note: t.mcp.out, parent: a1.nodeId, position: 'after' } });
        expect(outShape(t.mcp.out)).toEqual(outShape(t.ui.out));
        expect(ledgerNorm(t.mcp.dir)).toEqual(ledgerNorm(t.ui.dir));
    });

    test('MRP-AC-2 md のファイルへ直接書く書式（md-link-ops）は、本物の md の editor が「リンクを入れる」（insertFileLink・insertSubpageLink — subpage・キャンバス）を入れて直列化した md と同じ', async ({ page }) => {
        await loadEditor(page);
        const msgs = [
            { type: 'insertFileLink', markdownPath: 'files/spec sheet.pdf', fileName: 'spec sheet.pdf' },
            { type: 'insertFileLink', markdownPath: 'files/doc.pdf', fileName: 'doc.pdf' },
            { type: 'insertSubpageLink', markdownPath: 'sub.md', title: 'Sub page' },
            { type: 'insertSubpageLink', markdownPath: 'board.canvas', title: 'Board', canvas: true },
        ];
        for (const m of msgs) {
            await loadEditor(page);   // 1 つずつ新しい画面で（editor を作り直すと前の editor も message を受ける）
            const md = await editorAfter(page, '# T\n\nbody\n', m);
            const expected = host().linkOps.insertLinkMessageMarkdown(m);
            if (m.type === 'insertFileLink') {
                // 📎 は段落に包んで入れる（1 行 1 リンク）
                expect(md.split('\n').map((l) => l.trim()), `${JSON.stringify(m)} → editor:\n${md}`).toContain(expected);
            } else {
                // subpage・キャンバスは caret の所に inline で入れる（入れる所は editor の caret — md の書き方が同じか）
                expect(md, `${JSON.stringify(m)} → editor:\n${md}`).toContain(expected);
            }
        }
    });
});

// ═══════════════════════════════════════════════════════════════════════════
// MRP-AC-2 md（リンクの複製・draw.io・キャンバスのカードの名前・In-App リンク）
// ═══════════════════════════════════════════════════════════════════════════

test.describe('MRP-AC-2 md の操作は画面と同じ中身', () => {
    test('MRP-AC-2 duplicate-link: md のリンクの Duplicate（provider の duplicateLinkEntity → 正典 md-link-ops.duplicateMdLinkEntity）と同じ実体の写し。複製のリンクは本物の editor が元のリンクの段落の直後に入れるのと同じ所', async ({ page }) => {
        const t = twins('dup');
        const H = host();
        await loadEditor(page);
        let uiMd = fs.readFileSync(t.ui.m1, 'utf8');
        for (const cs of [{ href: 'files/spec.pdf', kind: 'file' }, { href: 'sub.md', kind: 'md' }, { href: 'mcv.canvas', kind: 'canvas' }]) {
            const r = H.linkOps.duplicateMdLinkEntity(t.ui.dir, t.ui.m1, cs.href, cs.kind, {});
            expect(r, cs.href).toBeTruthy();
            // 画面: editor の右クリックの Duplicate（host.duplicateLinkEntity）→ 返事 duplicateLinkEntityResult で元のリンクの段落の直後に入れる
            uiMd = await page.evaluate(({ text, href, msg }) => {
                const w = window as any;
                w.__testApi.loadMarkdownPane(text);
                const insts = w.EditorInstance ? w.EditorInstance.instances : [];
                const el = document.querySelector('.markdown-container .editor') as HTMLElement;
                const inst = insts.filter((i: any) => i.container && el && i.container.contains(el)).pop();
                const a = Array.from(el.querySelectorAll('a')).find((x: any) => (x.dataset.markdownPath || x.getAttribute('href')) === href) as HTMLElement;
                if (!a) { return 'NO-LINK'; }
                const host = inst.host || w.outlinerHostBridge;
                host.duplicateLinkEntity = () => undefined;   // host への頼みは test 側が正典を呼んで返事を作る
                a.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 10, clientY: 10 }));
                const item = Array.from(document.querySelectorAll('div, button')).find((x) => (x.children.length === 0 || x.querySelector('span')) && (x.textContent || '').trim() === 'Duplicate') as HTMLElement;
                if (!item) { return 'NO-MENU'; }
                item.click();
                w.__testApi.emitHostMessage(msg);
                return inst._getMarkdown();
            }, { text: uiMd, href: cs.href, msg: { type: 'duplicateLinkEntityResult', newHref: r.newHref, kind: cs.kind, ...(r.newFileName ? { newFileName: r.newFileName } : {}), ...(r.newStem ? { newStem: r.newStem } : {}), destination: 'main-md' } });
            expect(uiMd, cs.href).not.toMatch(/^NO-/);
            await ok('fractal_attach', { op: 'duplicate-link', targetMd: t.mcp.m1, href: cs.href });
        }
        fs.writeFileSync(t.ui.m1, uiMd);
        // 写したキャンバスは新しい id（乱数）— 名前をそろえて比べる
        const nc = (xs: string[]) => xs.map((l) => l.replace(/\b(?!mcv\b|ncv\b|c1\b)[a-z0-9]{8,}\.canvas\b/g, 'NEW.canvas'));
        expect(nc(mdLines(t.mcp.m1))).toEqual(nc(mdLines(t.ui.m1)));
        expect(nc(filesOf(t.mcp.dir))).toEqual(nc(filesOf(t.ui.dir)));
    });

    test('MRP-AC-2 drawio: Cmd+/ の draw.io（provider の requestCreateDrawio → 正典 createPlaceholderDrawio）と同じひな形を md の files/ に、本物の editor が入れる `![…](files/…)` と同じリンク', async ({ page }) => {
        const t = twins('drawio');
        const H = host();
        const ui = H.linkOps.createPlaceholderDrawio(path.join(t.ui.dir, 'files'));
        const rel = path.relative(t.ui.dir, ui).split(path.sep).join('/');
        await loadEditor(page);
        const md = await editorAfter(page, '# T\n\nbody\n', { type: 'insertImageHtml', markdownPath: rel, displayUri: rel });
        const r = await ok('fractal_attach', { op: 'drawio', targetMd: t.mcp.m1, heading: '参考' });
        expect(r.rel).toBe(rel);
        expect(md).toContain(r.link);
        expect(fs.readFileSync(r.drawioPath, 'utf8')).toBe(fs.readFileSync(ui, 'utf8'));
        expect(mdLines(t.mcp.m1)).toContain(r.link);
        // 2 つ目は空いた名前（diagram-1.drawio.svg — 画面と同じ）
        const r2 = await ok('fractal_attach', { op: 'drawio', targetMd: t.mcp.m1 });
        expect(path.basename(r2.drawioPath)).toBe(path.basename(H.linkOps.createPlaceholderDrawio(path.join(t.ui.dir, 'files'))));
    });

    test('MRP-AC-2 canvas-title: md のキャンバスのカードの名前の変更（editor が名前を書き換え、host の syncCanvasLinkTitle → 正典 syncCanvasLinkTitleCore）と同じキャンバスの題・md', async () => {
        const t = twins('ctitle');
        const h = hostFor(t.ui.dir);
        fs.writeFileSync(t.ui.m1, fs.readFileSync(t.ui.m1, 'utf8').replace('[[Board2]](mcv.canvas)', '[[新しい名前]](mcv.canvas)'));
        await h.send({ type: 'syncCanvasLinkTitle', mdFilePath: t.ui.m1, href: 'mcv.canvas', title: '新しい名前' });
        const r = await ok('fractal_attach', { op: 'canvas-title', targetMd: t.mcp.m1, href: 'mcv.canvas', title: '新しい名前' });
        expect(r.previousLabel).toBe('Board2');
        expect(fs.readFileSync(t.mcp.m1, 'utf8')).toBe(fs.readFileSync(t.ui.m1, 'utf8'));
        expect(fs.readFileSync(path.join(t.mcp.dir, 'mcv.canvas'), 'utf8')).toBe(fs.readFileSync(path.join(t.ui.dir, 'mcv.canvas'), 'utf8'));
        expect(readJson(path.join(t.mcp.dir, 'mcv.canvas')).title).toBe('新しい名前');
        expect(ledgerView(t.mcp.dir)).toEqual(ledgerView(t.ui.dir));
        // キャンバスのリンクでない href・無いカードは断る（何も書かない）
        const before = hashOf(t.mcp.m1);
        expect((await fail('fractal_attach', { op: 'canvas-title', targetMd: t.mcp.m1, href: 'sub.md', title: 'x' })).code).toBe('INVALID');
        expect((await fail('fractal_attach', { op: 'canvas-title', targetMd: t.mcp.m1, href: 'nope.canvas', title: 'x' })).code).toBe('NOT_FOUND');
        expect(hashOf(t.mcp.m1)).toBe(before);
    });

    test('MRP-AC-2 inapp-link: ツリーの Copy In-App Link（本物の画面の右クリック → clipboard）・outliner のノード / ページの Copy In-App Link と同じ `[題](fractal://…)`。targetMd があればその md に入れる', async ({ page }) => {
        const t = twins('inapp');
        const h = hostFor(t.ui.dir);
        await openTree(page, h, t.ui.dir);
        const copied: string[] = [];
        for (const id of ['o1', 'm1', 'c1']) {
            await page.evaluate(() => navigator.clipboard.writeText(''));
            await menuPick(page, row(id), 'Copy In-App Link');
            copied.push(await page.evaluate(() => navigator.clipboard.readText()));
        }
        const mine: string[] = [];
        for (const id of ['o1', 'M1', 'Tree Board']) {
            mine.push((await ok('fractal_attach', { op: 'inapp-link', from: { noteDir: t.mcp.dir, item: id } })).markdown);
        }
        expect(mine).toEqual(copied);
        expect(copied[0]).toBe('[O1](fractal://note/Note/o1)');
        // ノード: outliner の右クリックの Copy In-App Link と同じ正典（書式の印・#tag を除いた文字）
        const data = readJson(t.mcp.out);
        data.nodes.n1.text = '**太字** の #tag ノード';
        fs.writeFileSync(t.mcp.out, JSON.stringify(data, null, 2));
        const nodeLink = await ok('fractal_attach', { op: 'inapp-link', from: { note: t.mcp.out, node: 'n1' } });
        expect(nodeLink.markdown).toBe('[太字 の ノード](fractal://note/Note/o1/n1)');
        const pageLink = await ok('fractal_attach', { op: 'inapp-link', from: { note: t.mcp.out, node: 'n3', asset: 'page' } });
        expect(pageLink.markdown).toBe('[Page P](fractal://note/Note/o1/page/pg1)');
        // md に入れる（本文の末尾）
        const r = await ok('fractal_attach', { op: 'inapp-link', from: { noteDir: t.mcp.dir, item: 'c1' }, targetMd: t.mcp.m2 });
        expect(mdLines(t.mcp.m2)).toContain(r.markdown);
    });

    test('MRP-AC-2 inapp-link（ノード）: 本物の outliner の右クリックの Copy In-App Link が clipboard に書くのと同じ', async ({ page }) => {
        const t = twins('inapp-node');
        const data = readJson(t.mcp.out);
        data.nodes.n1.text = '**太字** の #tag ノード';
        fs.writeFileSync(t.mcp.out, JSON.stringify(data, null, 2));
        const h = hostFor(t.ui.dir);
        await openTree(page, h, t.ui.dir, t.ui.out);
        await page.evaluate((d) => { (window as any).__testApi.initOutliner(d); }, data);
        await page.evaluate(() => navigator.clipboard.writeText(''));
        await page.locator('.outliner-node[data-id="n1"] .outliner-text').first().click({ button: 'right' });
        await page.locator('.outliner-context-menu .outliner-context-menu-item, .context-menu-item', { hasText: 'Copy In-App Link' }).first().click();
        const copied = await page.evaluate(() => navigator.clipboard.readText());
        const mine = await ok('fractal_attach', { op: 'inapp-link', from: { note: t.mcp.out, node: 'n1' } });
        expect(mine.markdown).toBe(copied);
    });
});

// ═══════════════════════════════════════════════════════════════════════════
// MRP-AC-2 daily
// ═══════════════════════════════════════════════════════════════════════════

test.describe('MRP-AC-2 fractal_add daily は画面の Daily Notes と同じ中身', () => {
    test('MRP-AC-2 daily: 画面の日付へ（notesNavigateToDate → 正典 ensureDailyNotesFile・ensureDailyNode・dailyDateParts）と同じ dailynotes.out（年 → 月 → 日）と台帳。日のノードは outliner-model の addNode と同じ欄（images・filePath も — L-20261109）。同じ日は足さない・text は日のノードの子', async () => {
        const t = twins('daily');
        const h = hostFor(t.ui.dir);
        await h.send({ type: 'notesNavigateToDate', targetDate: new Date(2026, 11, 16).toISOString() });   // その機械の時刻の 2026-12-16
        const r = await ok('fractal_add', { daily: true, notesDir: t.mcp.dir, date: '2026-12-16' });
        expect(r).toMatchObject({ date: '2026-12-16', fileCreated: true, dayCreated: true });
        const daily = (dir: string) => outShape(path.join(dir, 'dailynotes.out'));
        expect(daily(t.mcp.dir)).toEqual(daily(t.ui.dir));
        expect(daily(t.mcp.dir)).toEqual([{ text: '2026', keys: expect.any(String), children: [{ text: '12', keys: expect.any(String), children: [{ text: '16', keys: expect.any(String), children: [] }] }] }]);
        expect(ledgerView(t.mcp.dir)).toEqual(ledgerView(t.ui.dir));
        expect(ledgerView(t.mcp.dir).rootIds[0]).toBe('dailynotes');
        // ノードの欄 = addNode と同じ（画面の host が作る日のノードも）
        const model = new OutlinerModel({ version: 1, rootIds: [], nodes: {} });
        const addNodeKeys = Object.keys(model.addNode(null, null, 'x')).sort().join(',');
        for (const x of Object.values<any>(readJson(path.join(t.mcp.dir, 'dailynotes.out')).nodes)) { expect(Object.keys(x).sort().join(','), x.text).toBe(addNodeKeys); }
        for (const x of Object.values<any>(readJson(path.join(t.ui.dir, 'dailynotes.out')).nodes)) { expect(Object.keys(x).sort().join(','), `画面 ${x.text}`).toBe(addNodeKeys); }
        // 同じ日をもう一度: 何も足さない（画面と同じ — 既にあれば使う）
        const h1 = hashOf(path.join(t.mcp.dir, 'dailynotes.out'));
        const again = await ok('fractal_add', { daily: true, notesDir: t.mcp.dir, date: '2026-12-16', expectedHash: h1 });
        expect(again).toMatchObject({ dayCreated: false, fileCreated: false, dayNodeId: r.dayNodeId });
        expect(hashOf(path.join(t.mcp.dir, 'dailynotes.out'))).toBe(h1);
        // 別の日（同じ月）は月のノードの子の先頭に
        await h.send({ type: 'notesNavigateToDate', targetDate: new Date(2026, 11, 17).toISOString() });
        await ok('fractal_add', { daily: true, notesDir: t.mcp.dir, date: '2026-12-17' });
        expect(daily(t.mcp.dir)).toEqual(daily(t.ui.dir));
        // text: 日のノードの子（OutlinerModel — 画面で日のノードの下に書くのと同じ。#tag は tags に）
        const w = await ok('fractal_add', { daily: true, notesDir: t.mcp.dir, date: '2026-12-17', text: '今日のメモ #todo' });
        const nd = readJson(path.join(t.mcp.dir, 'dailynotes.out')).nodes;
        expect(nd[w.nodeId]).toMatchObject({ text: '今日のメモ #todo', tags: ['#todo'], parentId: w.dayNodeId });
        // 暦に無い日・形の違う日付は断る（何も書かない）
        const h2 = hashOf(path.join(t.mcp.dir, 'dailynotes.out'));
        expect((await fail('fractal_add', { daily: true, notesDir: t.mcp.dir, date: '2026-02-30' })).code).toBe('INVALID');
        expect((await fail('fractal_add', { daily: true, notesDir: t.mcp.dir, date: '12/16' })).code).toBe('INVALID');
        expect(hashOf(path.join(t.mcp.dir, 'dailynotes.out'))).toBe(h2);
    });
});

// ═══════════════════════════════════════════════════════════════════════════
// MRP-AC-3 fractal_cleanup（Clean Unused Files）
// ═══════════════════════════════════════════════════════════════════════════

/** note のフォルダの中身（相対パス → sha256。フォルダは '/' 付き）— 「何も書かない」を 1 バイトまで見る */
function dirSnapshot(dir: string): Record<string, string> {
    const out: Record<string, string> = {};
    const walk = (d: string) => {
        for (const e of fs.readdirSync(d, { withFileTypes: true })) {
            const p = path.join(d, e.name);
            const r = path.relative(dir, p).split(path.sep).join('/');
            if (e.isDirectory()) { out[r + '/'] = 'dir'; walk(p); } else { out[r] = crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex'); }
        }
    };
    walk(dir);
    return out;
}
const relOf = (dir: string, p: string) => path.relative(dir, p).split(path.sep).join('/');

/**
 * 掃除の見本の note: ツリー = 注文（orders.out — DB リンクの列）/ 商品（products.out）/ m1（md — images/used.png・📎 files/used.pdf を使う）。
 * 使われていないもの: images/orphan.png・files/orphan.pdf・orphan-page.md（どこからも指されていない md — その中の images/in-orphan-page.png）・
 * loose.canvas（ツリーに無いキャンバス）。DB リンク rel1 の組 r2 ⇄ gone1 は相手が無い（見つからない組）
 */
function mkCleanNote(parent: string, name: string): string {
    const dir = path.join(parent, name);
    fs.mkdirSync(dir, { recursive: true });
    const OUTLINE_COL = { id: 'col_outliner', type: 'outliner', name: 'Outline', width: 200 };
    const outOf = (title: string, rows: Array<[string, string]>, col: any) => JSON.stringify({
        version: 1, title, pageDir: './', imageDir: './images', fileDir: './files', viewMode: 'database', columns: [OUTLINE_COL, col],
        rootIds: rows.map((r) => r[0]), nodes: Object.fromEntries(rows.map(([id, text]) => [id, n(id, text)])),
    }, null, 2);
    put(path.join(dir, 'orders.out'), outOf('注文', [['r1', 'A-001'], ['r2', 'A-002']], { id: 'c_link', type: 'dblink', name: '品目', width: 200, relation: 'rel1', side: 'a' }));
    put(path.join(dir, 'products.out'), outOf('商品', [['p1', 'りんご'], ['p2', 'みかん']], { id: 'c_back', type: 'dblink', name: '注文', width: 200, relation: 'rel1', side: 'b' }));
    put(path.join(dir, 'outline.relations'), JSON.stringify({ version: 1, relations: { rel1: {
        a: { outId: 'orders', columnId: 'c_link' }, b: { outId: 'products', columnId: 'c_back' }, pairs: [{ a: 'r1', b: 'p2' }, { a: 'r2', b: 'gone1' }],
    } } }, null, 2));
    put(path.join(dir, 'm1.md'), '# M1\n\n![](images/used.png)\n\n[📎 used.pdf](files/used.pdf)\n');
    put(path.join(dir, 'images', 'used.png'), PNG);
    put(path.join(dir, 'images', 'orphan.png'), Buffer.concat([PNG, Buffer.from('orphan')]));
    put(path.join(dir, 'files', 'used.pdf'), 'PDF-used');
    put(path.join(dir, 'files', 'orphan.pdf'), 'PDF-orphan-0123456789');
    put(path.join(dir, 'orphan-page.md'), '# lost page\n\n![](images/in-orphan-page.png)\n');
    put(path.join(dir, 'images', 'in-orphan-page.png'), Buffer.concat([PNG, Buffer.from('in-page')]));
    put(path.join(dir, 'loose.canvas'), canvasText('loose', 'Loose Board'));
    put(path.join(dir, 'outline.note'), JSON.stringify({
        version: 1, rootIds: ['orders', 'products', 'm1'],
        items: {
            orders: { type: 'file', id: 'orders', title: '注文' },
            products: { type: 'file', id: 'products', title: '商品' },
            m1: { type: 'file', id: 'm1', title: 'M1', ext: 'md' },
        },
    }, null, 2));
    return dir;
}

/** 画面の Clean Unused Files（本物の notesCleanupCommand.runNotesCleanup — VS Code の QuickPick・知らせ・ゴミ箱だけ差し替える） */
interface CleanUi { picks: any[]; trashed: string[]; info: string[]; warn: string[]; accept: boolean; trashDir: string }
let cleanUi: CleanUi | null = null;
function startCleanUi(accept: boolean): CleanUi {
    cleanUi = { picks: [], trashed: [], info: [], warn: [], accept, trashDir: fs.mkdtempSync(path.join(tmpRoot, 'ui-trash-')) };
    return cleanUi;
}
let cleanupCmd: { runNotesCleanup: (ctx: any) => Promise<void> } | null = null;
function cleanupCommand(): { runNotesCleanup: (ctx: any) => Promise<void> } {
    if (cleanupCmd) { return cleanupCmd; }
    host();   // 正典（notes-cleanup-run など）は host() と同じ module を使う
    class ThemeIcon { constructor(public id: string) { } }
    const vs = {
        window: {
            withProgress: async (_o: unknown, task: (p: unknown, t: unknown) => Promise<unknown>) => task({ report: () => undefined }, { isCancellationRequested: false }),
            showInformationMessage: (m: string) => { cleanUi?.info.push(m); return Promise.resolve(undefined); },
            showWarningMessage: (m: string) => { cleanUi?.warn.push(m); return Promise.resolve(undefined); },
            showErrorMessage: () => Promise.resolve(undefined),
            createQuickPick: () => {
                const ls: Record<string, Array<(...a: any[]) => void>> = { accept: [], hide: [], button: [], sel: [] };
                const on = (k: string) => (f: (...a: any[]) => void) => { ls[k].push(f); return { dispose() { /* */ } }; };
                const qp: any = {
                    items: [], selectedItems: [], buttons: [], canSelectMany: false,
                    onDidAccept: on('accept'), onDidHide: on('hide'), onDidTriggerButton: on('button'), onDidChangeSelection: on('sel'),
                    // 出したら Enter（既定の選択のまま）か Esc
                    show: () => { cleanUi?.picks.push(qp); setTimeout(() => { for (const f of (cleanUi?.accept ? ls.accept : ls.hide)) { f(); } }, 0); },
                    hide: () => { setTimeout(() => { for (const f of ls.hide) { f(); } }, 0); },
                    dispose: () => undefined,
                };
                return qp;
            },
        },
        workspace: {
            textDocuments: [],
            fs: {
                delete: async (uri: { fsPath: string }, opts: { useTrash?: boolean }) => {
                    expect(opts && opts.useTrash, '画面の Clean Unused Files はいつもゴミ箱へ').toBe(true);
                    cleanUi!.trashed.push(uri.fsPath);
                    fs.renameSync(uri.fsPath, path.join(cleanUi!.trashDir, `${cleanUi!.trashed.length}-${path.basename(uri.fsPath)}`));
                },
            },
            getConfiguration: () => ({ get: () => undefined }),
        },
        Uri: { file: (p: string) => ({ fsPath: p, scheme: 'file' }) },
        QuickPickItemKind: { Separator: -1, Default: 0 },
        ProgressLocation: { Notification: 15 },
        ThemeIcon,
        env: { language: 'en' },
    };
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const Module = require('module'); const o = Module._load;
    Module._load = function (r: string) {
        if (r === 'vscode') { return vs; }
        // eslint-disable-next-line prefer-rest-params
        return o.apply(this, arguments as any);
    };
    try {
        const resolved = require.resolve('../../src/notesCleanupCommand');
        delete require.cache[resolved];
        cleanupCmd = require(resolved);
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        require('../../src/i18n/messages').initLocale('en', 'en');
        return cleanupCmd!;
    } finally { Module._load = o; }
}
/** 画面の一覧（QuickPick）の候補の行（ファイル・DB リンクの組）と既定の選び方 */
function uiListOf(qp: any, noteDir: string) {
    const picked = new Set(qp.selectedItems);
    const files = qp.items.filter((i: any) => i.candidate && i.noteDir === noteDir)
        .map((i: any) => ({ relPath: i.candidate.relPath, type: i.candidate.type, sizeBytes: i.candidate.sizeBytes, picked: picked.has(i) }))
        .sort((a: any, b: any) => a.relPath.localeCompare(b.relPath));
    const pairs = qp.items.filter((i: any) => i.danglingRelId && i.noteDir === noteDir)
        .map((i: any) => ({ relId: i.danglingRelId, count: i.danglingPairs.length, picked: picked.has(i) }));
    return { files, pairs };
}
function mcpListOf(v: any) {
    return {
        files: v.candidates.map((c: any) => ({ relPath: c.relPath, type: c.type, sizeBytes: c.sizeBytes, picked: c.selectedByDefault }))
            .sort((a: any, b: any) => a.relPath.localeCompare(b.relPath)),
        pairs: v.danglingPairs.map((d: any) => ({ relId: d.relId, count: d.count, picked: d.selectedByDefault })),
    };
}

test.describe('MRP-AC-3 fractal_cleanup は画面の Clean Unused Files と同じ候補・消すのは渡した id だけをゴミ箱へ', () => {
    test('MRP-AC-3 既定は見せるだけ（何も消さない）: 候補・既定の選び方・DB リンクの見つからない組が画面の一覧（本物の runNotesCleanup の QuickPick）と同じ。既定で選ぶ id を渡すと、画面の一覧で既定のまま Enter したのと同じものがゴミ箱へ移り、同じものが残る（選ばなかった md が使う画像は残す）', async () => {
        const base = fs.realpathSync(fs.mkdtempSync(path.join(tmpRoot, 'clean-')));
        const ui = mkCleanNote(path.join(base, 'ui'), 'Shop');
        const mcp = mkCleanNote(path.join(base, 'mcp'), 'Shop');
        // 画面: 一覧を出して、既定の選択のまま Enter
        const u = startCleanUi(true);
        await cleanupCommand().runNotesCleanup({ mainFolderPaths: [ui], allNoteFolders: [ui] });
        expect(u.picks.length).toBe(1);
        const uiList = uiListOf(u.picks[0], ui);
        // MCP: 見せるだけ
        const before = dirSnapshot(mcp);
        const pv = await ok('fractal_cleanup', { notes: [mcp] });
        expect(pv.mode).toBe('preview');
        expect(dirSnapshot(mcp), '見せるだけでは何も変えない').toEqual(before);
        expect(pv.notes.length).toBe(1);
        const v = pv.notes[0];
        expect(mcpListOf(v)).toEqual(uiList);
        // 見本の確かめ（候補の中身 — 使っているものは出ない）
        expect(uiList.files.map((f: any) => f.relPath)).toEqual(['files/orphan.pdf', 'images/in-orphan-page.png', 'images/orphan.png', 'loose.canvas', 'orphan-page.md']);
        expect(uiList.files.filter((f: any) => !f.picked).map((f: any) => f.relPath)).toEqual(['loose.canvas', 'orphan-page.md']);
        expect(uiList.pairs).toEqual([{ relId: 'rel1', count: 1, picked: true }]);
        expect(v.danglingPairs[0]).toMatchObject({ a: { outId: 'orders', title: '注文', columnName: '品目', exists: true }, b: { outId: 'products', title: '商品', columnName: '注文', exists: true } });
        expect(v.noteTitle).toBe('Shop');

        // 既定で選ぶもの（selectedByDefault）を消す = 画面の Enter
        const ids = [...v.candidates.filter((c: any) => c.selectedByDefault).map((c: any) => c.id), ...v.danglingPairs.filter((d: any) => d.selectedByDefault).map((d: any) => d.id)];
        const r = await ok('fractal_cleanup', { notes: [mcp], trash: ids });
        expect(r.mode).toBe('trash');
        expect(r.trashed.map((x: any) => x.relPath).sort()).toEqual(u.trashed.map((p) => relOf(ui, p)).sort());
        expect(r.trashed.map((x: any) => x.relPath).sort()).toEqual(['files/orphan.pdf', 'images/orphan.png']);
        // 選ばなかった md（orphan-page.md）が使う画像は、選んでいても数え直しで使用中 → 残す（画面と同じ）
        expect(r.kept).toEqual([expect.objectContaining({ absPath: path.join(mcp, 'images', 'in-orphan-page.png'), reason: 'in-use' })]);
        expect(r.pairsRemoved).toBe(1);
        // 同じものが残る（ファイル・DB リンクの組）
        const names = (d: string) => Object.keys(dirSnapshot(d)).sort();
        expect(names(mcp)).toEqual(names(ui));
        expect(readJson(path.join(mcp, 'outline.relations')).relations.rel1.pairs).toEqual(readJson(path.join(ui, 'outline.relations')).relations.rel1.pairs);
        expect(readJson(path.join(mcp, 'outline.relations')).relations.rel1.pairs).toEqual([{ a: 'r1', b: 'p2' }]);
        // 完全には消さない — OS のゴミ箱（テストは FRACTAL_TRASH_DIR）へ移した
        const inTrash = fs.readdirSync(trashDir, { recursive: true } as any).map(String);
        for (const x of r.trashed) { expect(inTrash.some((f: string) => f.endsWith(path.basename(x.absPath))), x.relPath).toBe(true); }
    });

    test('MRP-AC-3 読めない所がある note は候補を出さず理由を返す（画面の一覧も候補を出さない）。見せた後に読めなくなったら、渡した id でも何も消さない（INVALID）', async () => {
        const base = fs.realpathSync(fs.mkdtempSync(path.join(tmpRoot, 'clean-broken-')));
        const a = mkCleanNote(base, 'Broken');
        const pv = await ok('fractal_cleanup', { notes: [a] });
        const id = pv.notes[0].candidates.find((x: any) => x.relPath === 'images/orphan.png').id;
        // 見せた後に .out が読めなくなった（同期の途中・ほかのアプリが書きかけ）
        fs.writeFileSync(path.join(a, 'orders.out'), '{ "nodes": { "r1": { "pageId": "p1", ');
        const snap = dirSnapshot(a);
        const pv2 = await ok('fractal_cleanup', { notes: [a] });
        expect(pv2.notes[0].candidates).toEqual([]);
        expect(pv2.notes[0].danglingPairs).toEqual([]);
        expect(pv2.notes[0].skipped.length).toBeGreaterThan(0);
        expect(pv2.count.skippedNotes).toBe(1);
        // 画面も候補を出さない（一覧を出さず、確かめられなかった note を知らせる）
        const u = startCleanUi(true);
        await cleanupCommand().runNotesCleanup({ mainFolderPaths: [a], allNoteFolders: [a] });
        expect(u.picks).toEqual([]);
        expect(u.warn.join('\n')).toContain('Broken');
        expect(u.trashed).toEqual([]);
        // 前の一覧の id を渡しても何も消さない
        const e = await fail('fractal_cleanup', { notes: [a], trash: [id] });
        expect(e.code).toBe('INVALID');
        expect(e.unknownIds).toEqual([id]);
        expect(dirSnapshot(a)).toEqual(snap);
    });

    test('MRP-AC-3 消す直前に数え直す: 見せた後に使われ始めたものの id は何も消さずに INVALID（もう一度見せる）。dryRun は消さずに消すはずのものだけ。知らない id・形の違う id・空も何も消さない', async () => {
        const base = fs.realpathSync(fs.mkdtempSync(path.join(tmpRoot, 'clean-recount-')));
        const a = mkCleanNote(base, 'Recount');
        const pv = await ok('fractal_cleanup', { notes: [a] });
        const idOf = (rel: string) => pv.notes[0].candidates.find((x: any) => x.relPath === rel).id;
        const snap = dirSnapshot(a);
        const d = await ok('fractal_cleanup', { notes: [a], trash: [idOf('images/orphan.png'), idOf('files/orphan.pdf')], dryRun: true });
        expect(d.mode).toBe('dryRun');
        expect(d.trashed.map((x: any) => x.relPath).sort()).toEqual(['files/orphan.pdf', 'images/orphan.png']);
        expect(dirSnapshot(a), 'dryRun は何も消さない').toEqual(snap);
        expect((await fail('fractal_cleanup', { notes: [a], dryRun: true })).code, 'dryRun は trash と').toBe('INVALID');
        // 見せた後に m1.md が orphan.png を使い始めた（ユーザーの編集・同期）
        fs.writeFileSync(path.join(a, 'm1.md'), '# M1\n\n![](images/used.png)\n\n[📎 used.pdf](files/used.pdf)\n\n![](images/orphan.png)\n');
        const snap2 = dirSnapshot(a);
        const e = await fail('fractal_cleanup', { notes: [a], trash: [idOf('images/orphan.png'), idOf('files/orphan.pdf')] });
        expect(e.code).toBe('INVALID');
        expect(e.unknownIds).toEqual([idOf('images/orphan.png')]);
        expect(dirSnapshot(a), '1 つでも今の候補に無ければ何も消さない').toEqual(snap2);
        for (const bad of [['file-0123456789abcdef'], ['../../etc/passwd'], [], [123]]) {
            expect((await fail('fractal_cleanup', { notes: [a], trash: bad })).code ?? 'INVALID', JSON.stringify(bad)).toBe('INVALID');
        }
        expect(dirSnapshot(a)).toEqual(snap2);
        // 見せ直すと orphan.png は出ない。残りの id は使える
        const pv2 = await ok('fractal_cleanup', { notes: [a] });
        expect(pv2.notes[0].candidates.map((x: any) => x.relPath)).not.toContain('images/orphan.png');
        const r = await ok('fractal_cleanup', { notes: [a], trash: [idOf('files/orphan.pdf')] });
        expect(r.trashed.map((x: any) => x.relPath)).toEqual(['files/orphan.pdf']);
        expect(fs.existsSync(path.join(a, 'images', 'orphan.png'))).toBe(true);
        expect(fs.existsSync(path.join(a, 'files', 'orphan.pdf'))).toBe(false);
    });

    test('MRP-AC-3 notes を省くと登録した note の全部（画面の All Notes と同じ候補）。ほかの note の md が ../ のパス・In-App リンクで使うものは候補に出さない', async () => {
        const base = fs.realpathSync(fs.mkdtempSync(path.join(tmpRoot, 'clean-all-')));
        const a = mkCleanNote(base, 'A');
        const b = mkCleanNote(base, 'B');
        // B の md が A の画像（../ のパス）と A の orphan-page.md（In-App リンク — 台帳に無い md は fractal://note/A/md/<id> では引けないので path で）を使う
        fs.writeFileSync(path.join(b, 'm1.md'), '# M1\n\n![](images/used.png)\n\n[📎 used.pdf](files/used.pdf)\n\n![](../A/images/orphan.png)\n\n[lost](../A/orphan-page.md)\n');
        const home = fakeHome('clean-all', [a, b]);
        const x = await clientAt(home);
        try {
            const pv = await ok('fractal_cleanup', {}, x);
            expect(pv.notes.map((v: any) => v.noteDir).sort()).toEqual([a, b].sort());
            // 画面: All Notes（一覧を出して Esc — 消さない）
            const u = startCleanUi(false);
            await cleanupCommand().runNotesCleanup({ mainFolderPaths: [a, b], allNoteFolders: [a, b] });
            expect(u.trashed).toEqual([]);
            for (const dir of [a, b]) {
                const v = pv.notes.find((y: any) => y.noteDir === dir);
                expect(mcpListOf(v), dir).toEqual(uiListOf(u.picks[0], dir));
            }
            const aFiles = pv.notes.find((y: any) => y.noteDir === a).candidates.map((c: any) => c.relPath);
            expect(aFiles).not.toContain('images/orphan.png');
            expect(aFiles).not.toContain('orphan-page.md');
            expect(aFiles).toContain('files/orphan.pdf');
        } finally { x.close(); }
    });
});

// ═══════════════════════════════════════════════════════════════════════════
// MRP-AC-7 失敗したら何も書かない・CONFLICT・strict・上限・読む側・説明
// ═══════════════════════════════════════════════════════════════════════════

test.describe('MRP-AC-7 新しい op の書き込みの決まり（fractal_canvas と同じ）', () => {
    test('MRP-AC-7 どの新しい op も、失敗したら何も書かない（note のフォルダが 1 バイトも変わらない — 途中まで書いてから分かった失敗も戻す）', async () => {
        const f = twins('fail').mcp;
        const ext = fs.realpathSync(fs.mkdtempSync(path.join(tmpRoot, 'fail-ext-')));
        put(path.join(ext, 'a.png'), PNG);
        // md のキャンバスのカードだが、キャンバスが無い（canvas-title は md を書いてからキャンバスの題を書く — 見つからなければ md も戻す）
        fs.writeFileSync(f.m2, '# M2\n\nm2 body\n\n[[Ghost]](ghost.canvas)\n');
        // md の中から秘密の置き場を指す（import は写してから分かる — 写したもの・台帳も戻す）
        const sec = fs.realpathSync(fs.mkdtempSync(path.join(tmpRoot, 'fail-sec-')));
        put(path.join(sec, '.env'), 'TOKEN=1');
        put(path.join(sec, 'doc.md'), '# doc\n\n![](pic.png)\n\n[📎 env](.env)\n');
        put(path.join(sec, 'pic.png'), PNG);
        const snap = dirSnapshot(f.dir);
        const cases: Array<[string, object, string]> = [
            ['fractal_tree', { noteDir: f.dir, op: 'set-color', item: 'o1', color: 'neon' }, 'INVALID'],
            ['fractal_tree', { noteDir: f.dir, op: 'set-color', item: 'nope', color: 'red' }, 'NOT_FOUND'],
            ['fractal_tree', { noteDir: f.dir, op: 'set-favorite', item: 'fd', favorite: true }, 'INVALID'],
            ['fractal_tree', { noteDir: f.dir, op: 'set-collapsed', item: 'm1', collapsed: true }, 'NOT_FOUND'],
            ['fractal_tree', { noteDir: f.dir, op: 'move-items', items: ['m1', 'nope'], parentFolder: 'fd' }, 'NOT_FOUND'],
            ['fractal_tree', { noteDir: f.dir, op: 'move-items', items: ['fd'], parentFolder: 'fd' }, 'INVALID'],
            ['fractal_tree', { noteDir: f.dir, op: 'import', paths: [path.join(ext, 'a.png'), path.join(ext, 'nope.png')] }, 'NOT_FOUND'],
            ['fractal_tree', { noteDir: f.dir, op: 'import', paths: [path.join(sec, 'doc.md')] }, 'INVALID'],
            ['fractal_tree', { noteDir: f.dir, op: 'link-folder', folderPath: f.dir }, 'INVALID'],
            ['fractal_tree', { noteDir: f.dir, op: 'relink-folder', item: 'm1', folderPath: ext }, 'NOT_FOUND'],
            ['fractal_attach', { op: 'relink', from: { noteDir: f.dir, item: 'o1' }, to: { md: f.m2 } }, 'INVALID'],
            ['fractal_attach', { op: 'relink', from: { noteDir: f.dir, item: 'm2' }, to: { note: f.out, parent: 'nope' } }, 'NOT_FOUND'],
            ['fractal_attach', { op: 'relink', from: { note: f.out, node: 'n1' }, to: { tree: f.dir } }, 'INVALID'],
            ['fractal_attach', { op: 'relink', from: { md: f.m1, href: 'files/none.pdf' }, to: { tree: f.dir } }, 'NOT_FOUND'],
            ['fractal_attach', { op: 'relink', from: { md: f.m1, href: 'sub.md' }, to: { md: f.m2, heading: '無い見出し' } }, 'NOT_FOUND'],
            ['fractal_attach', { op: 'duplicate-link', targetMd: f.m1, href: 'files/none.pdf' }, 'NOT_FOUND'],
            ['fractal_attach', { op: 'drawio', targetMd: f.m1, heading: '無い見出し' }, 'NOT_FOUND'],
            ['fractal_attach', { op: 'canvas-title', targetMd: f.m1, href: 'mcv.canvas', title: '  ' }, 'INVALID'],
            ['fractal_attach', { op: 'canvas-title', targetMd: f.m2, href: 'ghost.canvas', title: 'X' }, 'NOT_FOUND'],
            ['fractal_attach', { op: 'inapp-link', from: { noteDir: f.dir, item: 'nope' }, targetMd: f.m1 }, 'NOT_FOUND'],
            ['fractal_attach', { op: 'inapp-link', from: { noteDir: f.dir, item: 'm2' }, targetMd: f.m1, heading: '無い見出し' }, 'NOT_FOUND'],
            ['fractal_add', { daily: true, notesDir: f.dir, date: '2026-13-01' }, 'INVALID'],
            ['fractal_cleanup', { notes: [f.dir], trash: ['file-0123456789abcdef'] }, 'INVALID'],
        ];
        for (const [tool, args, code] of cases) {
            const e = await fail(tool, args);
            expect(e.code, `${tool} ${JSON.stringify(args)} → ${e.message}`).toBe(code);
            expect(dirSnapshot(f.dir), `${tool} ${JSON.stringify(args)} は何も書かない`).toEqual(snap);
        }
    });

    test('MRP-AC-7 古い contentHash は CONFLICT（何も書かない）: ツリーの op は outline.note・relink は元（expectedHash）と先（targetExpectedHash）・md の op は targetMd・daily は dailynotes.out。今の contentHash なら書ける', async () => {
        const f = twins('conflict').mcp;
        await ok('fractal_add', { daily: true, notesDir: f.dir, date: '2026-12-15' });
        const stale = '0123456789abcdef';
        const snap = dirSnapshot(f.dir);
        const cases: object[][] = [
            ['fractal_tree', { noteDir: f.dir, op: 'set-color', item: 'o1', color: 'red', expectedHash: stale }],
            ['fractal_tree', { noteDir: f.dir, op: 'move-items', items: ['m1'], parentFolder: 'fd', expectedHash: stale }],
            ['fractal_tree', { noteDir: f.dir, op: 'set-note-title', title: 'X', expectedHash: stale }],
            ['fractal_attach', { op: 'relink', from: { noteDir: f.dir, item: 'm2' }, to: { note: f.out }, expectedHash: stale }],
            ['fractal_attach', { op: 'relink', from: { noteDir: f.dir, item: 'm2' }, to: { note: f.out }, targetExpectedHash: stale }],
            ['fractal_attach', { op: 'relink', from: { md: f.m1, href: 'files/spec.pdf' }, to: { md: f.m2 }, targetExpectedHash: stale }],
            ['fractal_attach', { op: 'duplicate-link', targetMd: f.m1, href: 'sub.md', expectedHash: stale }],
            ['fractal_attach', { op: 'drawio', targetMd: f.m1, expectedHash: stale }],
            ['fractal_attach', { op: 'canvas-title', targetMd: f.m1, href: 'mcv.canvas', title: 'X', expectedHash: stale }],
            ['fractal_attach', { op: 'inapp-link', from: { noteDir: f.dir, item: 'm2' }, targetMd: f.m1, expectedHash: stale }],
            ['fractal_add', { daily: true, notesDir: f.dir, date: '2026-12-16', expectedHash: stale }],
        ];
        for (const [tool, args] of cases) {
            const e = await fail(tool as string, args as object);
            expect(e.code, `${tool} ${JSON.stringify(args)}`).toBe('CONFLICT');
            expect(dirSnapshot(f.dir), `${tool} ${JSON.stringify(args)} は何も書かない`).toEqual(snap);
        }
        // 今の contentHash（fractal_get）なら書ける
        const g = await ok('fractal_get', { path: f.dir });
        await ok('fractal_tree', { noteDir: f.dir, op: 'set-color', item: 'o1', color: 'red', expectedHash: g.contentHash });
        const m1 = await ok('fractal_get', { path: f.m1 });
        const m2 = await ok('fractal_get', { path: f.m2 });
        await ok('fractal_attach', { op: 'relink', from: { md: f.m1, href: 'files/spec.pdf' }, to: { md: f.m2 }, expectedHash: m1.contentHash, targetExpectedHash: m2.contentHash });
        const dl = await ok('fractal_get', { path: path.join(f.dir, 'dailynotes.out') });
        await ok('fractal_add', { daily: true, notesDir: f.dir, date: '2026-12-16', expectedHash: dl.contentHash });
    });

    test('MRP-AC-7 一番上の引数も strict（綴りの違う欄は断る）・relink の from / to の中も strict・op に合わない欄も断る（どれも何も書かない）', async () => {
        const f = twins('strict').mcp;
        const snap = dirSnapshot(f.dir);
        const cases: Array<[string, object, RegExp]> = [
            ['fractal_tree', { noteDir: f.dir, op: 'set-color', item: 'o1', color: 'red', expectedhash: 'x' }, /expectedhash/],
            ['fractal_tree', { noteDir: f.dir, op: 'set-favorite', item: 'm1', favourite: true }, /favourite/],
            ['fractal_tree', { noteDir: f.dir, op: 'set-favorite', item: 'm1', favorite: 'yes' }, /favorite/],
            ['fractal_tree', { noteDir: f.dir, op: 'move-items', item: ['m1'], parentFolder: 'fd' }, /item/],
            ['fractal_attach', { op: 'relink', from: { noteDir: f.dir, item: 'm2', extra: 1 }, to: { tree: f.dir } }, /extra/],
            ['fractal_attach', { op: 'relink', from: { noteDir: f.dir, item: 'm2' }, to: { note: f.out, parnt: 'n1' } }, /parnt/],
            ['fractal_attach', { op: 'relink', from: { noteDir: f.dir, item: 'm2' }, to: { note: f.out, heading: '参考' } }, /heading/],
            ['fractal_attach', { op: 'drawio', targetMd: f.m1, href: 'x' }, /href/],
            ['fractal_attach', { images: [path.join(f.dir, 'images', 'pic.png')], targetMd: f.m1, from: { noteDir: f.dir, item: 'm2' } }, /from/],
            ['fractal_attach', { op: 'relink', from: { noteDir: f.dir, item: 'm2' }, to: { tree: f.dir }, images: [path.join(f.dir, 'images', 'pic.png')] }, /images/],
            ['fractal_add', { daily: true, notesDir: f.dir, date: '2026-12-16', parent: 'n1' }, /parent/],
            ['fractal_add', { daily: true, notesDir: f.dir, dates: '2026-12-16' }, /dates/],
            ['fractal_cleanup', { notes: [f.dir], trsh: ['file-0123456789abcdef'] }, /trsh/],
        ];
        for (const [tool, args, re] of cases) {
            const e = await fail(tool, args);
            expect(String(e.message || ''), `${tool} ${JSON.stringify(args)}`).toMatch(re);
            expect(dirSnapshot(f.dir), `${tool} ${JSON.stringify(args)} は何も書かない`).toEqual(snap);
        }
    });

    test('MRP-AC-7 上限: items・paths は 2000 個・名前（ノートの名前・キャンバスの題）は 1000 字・daily の text は 10 万字・cleanup の trash は 2000 個（越えたら INVALID で何も書かない。上限ちょうどは通る）', async () => {
        const f = twins('limits').mcp;
        const snap = dirSnapshot(f.dir);
        const many = (k: number, fn: (i: number) => string) => Array.from({ length: k }, (_, i) => fn(i));
        const cases: Array<[string, object]> = [
            ['fractal_tree', { noteDir: f.dir, op: 'move-items', items: many(2001, () => 'm1'), parentFolder: 'fd' }],
            ['fractal_tree', { noteDir: f.dir, op: 'import', paths: many(2001, (i) => path.join(tmpRoot, `nope-${i}.png`)) }],
            ['fractal_tree', { noteDir: f.dir, op: 'set-note-title', title: 'あ'.repeat(1001) }],
            ['fractal_attach', { op: 'canvas-title', targetMd: f.m1, href: 'mcv.canvas', title: 'あ'.repeat(1001) }],
            ['fractal_add', { daily: true, notesDir: f.dir, date: '2026-12-16', text: 'x'.repeat(100_001) }],
            ['fractal_cleanup', { notes: [f.dir], trash: many(2001, (i) => `file-${i.toString(16).padStart(16, '0')}`) }],
        ];
        for (const [tool, args] of cases) {
            const e = await fail(tool, args);
            expect(e.code, `${tool} ${JSON.stringify(args).slice(0, 120)} → ${e.message}`).toBe('INVALID');
            expect(e.max, tool).toBeGreaterThan(0);
            expect(dirSnapshot(f.dir)).toEqual(snap);
        }
        await ok('fractal_tree', { noteDir: f.dir, op: 'set-note-title', title: 'あ'.repeat(1000) });
        await ok('fractal_attach', { op: 'canvas-title', targetMd: f.m1, href: 'mcv.canvas', title: 'い'.repeat(1000) });
    });

    test('MRP-AC-7 fractal_get / fractal_list_notes は画面のツリーに出るもの（色・お気に入り・フォルダの開閉・ノートの名前）と同期先を返す — 本物の画面に描いたツリーと同じ', async ({ page }) => {
        const f = twins('read').mcp;
        await ok('fractal_tree', { noteDir: f.dir, op: 'set-color', item: 'o1', color: 'red' });
        await ok('fractal_tree', { noteDir: f.dir, op: 'set-color', item: 'fd', color: 'teal' });
        await ok('fractal_tree', { noteDir: f.dir, op: 'set-color', item: 'm2', color: 'blue' });
        await ok('fractal_tree', { noteDir: f.dir, op: 'set-favorite', item: 'c1', favorite: true });
        await ok('fractal_tree', { noteDir: f.dir, op: 'set-favorite', item: 'm1', favorite: true });
        await ok('fractal_tree', { noteDir: f.dir, op: 'set-collapsed', item: 'fd', collapsed: true });
        await ok('fractal_tree', { noteDir: f.dir, op: 'set-note-title', title: '仕事ノート' });
        // 同期先（画面の Tools タブで入れた S3 のパス）と、消えた項目の id が残ったお気に入り（画面は出さない）
        const s = readJson(path.join(f.dir, 'outline.note'));
        s.s3BucketPath = 'my-bucket/notes';
        s.favorites = ['c1', 'ghost', 'm1'];
        fs.writeFileSync(path.join(f.dir, 'outline.note'), JSON.stringify(s, null, 2));

        const h = hostFor(f.dir);
        await openTree(page, h, f.dir);
        const screen = await page.evaluate(() => {
            const colorOf = (el: Element | null) => { const m = el ? /notes-item-color-(\w+)/.exec(el.className) : null; return m ? m[1] : null; };
            const rows: Record<string, string | null> = {};
            document.querySelectorAll('#notesFileList .file-panel-item[data-item-id]').forEach((el) => {
                if ((el as HTMLElement).dataset.favSection === '1') { return; }
                rows[(el as HTMLElement).dataset.itemId!] = colorOf(el);
            });
            const folders: Record<string, { color: string | null; collapsed: boolean }> = {};
            document.querySelectorAll('#notesFileList .file-panel-folder[data-folder-id]').forEach((el) => {
                folders[(el as HTMLElement).dataset.folderId!] = { color: colorOf(el.querySelector(':scope > .file-panel-folder-header')), collapsed: el.classList.contains('collapsed') };
            });
            const favs = Array.from(document.querySelectorAll('.file-panel-item[data-fav-section="1"]')).map((el) => (el as HTMLElement).dataset.itemId);
            return { rows, folders, favs, title: (document.getElementById('notesTitleLabel')?.textContent || '').trim() };
        });
        expect(screen.favs).toEqual(['c1', 'm1']);
        expect(screen.title).toBe('仕事ノート');

        const g = await ok('fractal_get', { path: f.dir });
        const flat: any[] = [];
        const walk = (xs: any[]) => { for (const x of xs || []) { flat.push(x); walk(x.children); } };
        walk(g.tree);
        const gRows: Record<string, string | null> = {};
        const gFolders: Record<string, { color: string | null; collapsed: boolean }> = {};
        for (const x of flat) {
            if (x.type === 'folder') { gFolders[x.id] = { color: x.color ?? null, collapsed: !!x.collapsed }; } else { gRows[x.id] = x.color ?? null; }
        }
        expect(gRows).toEqual(screen.rows);
        expect(gFolders).toEqual(screen.folders);
        expect(flat.filter((x) => x.favorite).map((x) => x.id).sort()).toEqual([...screen.favs].sort());
        expect(g.favorites).toEqual(screen.favs);
        expect(g.noteTitle).toBe(screen.title);
        expect(g.noteTitleSet).toBe(true);
        // 2026-12-16 見直し 8: fractal_get の sync.location は fractal_list_notes と同じ形（S3 は uri も — 同じ関数 syncLocationView）
        expect(g.sync).toEqual({ location: { kind: 's3', bucketPath: 'my-bucket/notes', uri: 's3://my-bucket/notes/' } });

        const ln = await ok('fractal_list_notes', { folders: [f.dir] });
        const note = ln.notes[0];
        expect(note).toMatchObject({ noteTitle: '仕事ノート', noteTitleSet: true, favorites: ['c1', 'm1'], sync: { location: { kind: 's3', bucketPath: 'my-bucket/notes', uri: 's3://my-bucket/notes/' } } });
        expect(note.sync.location, 'fractal_get と fractal_list_notes の同期先は同じ形').toEqual(g.sync.location);
        const lRows: Record<string, string | null> = {};
        const lFolders: Record<string, { color: string | null; collapsed: boolean }> = {};
        for (const it of note.items) {
            if (it.type === 'folder') { lFolders[it.id] = { color: it.color ?? null, collapsed: it.collapsed }; } else { lRows[it.id] = it.color ?? null; }
        }
        expect(lRows).toEqual(screen.rows);
        expect(lFolders).toEqual(screen.folders);
        expect(note.items.filter((it: any) => it.favorite).map((it: any) => it.id).sort()).toEqual([...screen.favs].sort());

        // Google Drive の同期先・名前を付けていない note（フォルダ名で出す）
        s.googleDriveFolder = { id: 'drive-folder-1', name: 'Fractal 同期' };
        delete s.noteTitle;
        fs.writeFileSync(path.join(f.dir, 'outline.note'), JSON.stringify(s, null, 2));
        const g2 = await ok('fractal_get', { path: f.dir });
        expect(g2.sync).toEqual({ location: { kind: 'gdrive', folder: { id: 'drive-folder-1', name: 'Fractal 同期' } } });
        expect(g2.noteTitleSet).toBe(false);
        expect(g2.noteTitle).toBe(path.basename(f.dir));
    });

    test('MRP-AC-7 説明: 新しい op（ツリー・付け替え・md・daily・cleanup）がそれぞれの tool の説明と引数にあり、例があり、「次回に回した」などの言い回しが残らない（server の説明・SKILL.md・references）', async () => {
        const list = await c.request('tools/list', {});
        const tools: Record<string, any> = Object.fromEntries(list.result.tools.map((t: any) => [t.name, t]));
        const desc = (name: string) => String(tools[name]?.description || '');
        for (const op of ['set-color', 'set-favorite', 'set-collapsed', 'set-note-title', 'move-items', 'import', 'link-folder', 'relink-folder']) {
            expect(desc('fractal_tree'), op).toContain(op);
            expect(tools.fractal_tree.inputSchema.properties.op.enum, op).toContain(op);
        }
        for (const op of ['relink', 'duplicate-link', 'drawio', 'canvas-title', 'inapp-link']) {
            expect(desc('fractal_attach'), op).toContain(op);
            expect(tools.fractal_attach.inputSchema.properties.op.enum, op).toContain(op);
        }
        expect(desc('fractal_add')).toContain('daily');
        expect(Object.keys(tools.fractal_add.inputSchema.properties)).toEqual(expect.arrayContaining(['daily', 'date']));
        expect(tools.fractal_cleanup, 'fractal_cleanup がある').toBeTruthy();
        expect(Object.keys(tools.fractal_cleanup.inputSchema.properties).sort()).toEqual(['dryRun', 'notes', 'trash']);
        for (const name of ['fractal_tree', 'fractal_attach', 'fractal_add', 'fractal_cleanup']) {
            expect(desc(name), `${name} に例`).toMatch(/例/);
        }
        expect(desc('fractal_attach')).toMatch(/op: "relink"/);
        expect(desc('fractal_tree')).toMatch(/op: "set-color"/);
        expect(desc('fractal_cleanup')).toMatch(/trash: \[/);
        const init = await c.request('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test2', version: '0' } });
        const instructions = String(init.result?.instructions || '');
        for (const w of ['fractal_cleanup', 'daily', 'relink', 'set-color']) { expect(instructions, w).toContain(w); }
        const docs = [path.join(ROOT, 'agent-capability/plugin/skills/fractal/SKILL.md'), ...fs.readdirSync(path.join(ROOT, 'agent-capability/plugin/skills/fractal/references')).map((x) => path.join(ROOT, 'agent-capability/plugin/skills/fractal/references', x))];
        expect(docs.map((p) => path.basename(p))).toContain('tree.md');
        const all = [JSON.stringify(list.result.tools), instructions, ...docs.map((p) => fs.readFileSync(p, 'utf8'))].join('\n');
        for (const w of ['次回に回した', '次回に回す', '画面でしかできない', 'まだできない']) { expect(all, w).not.toContain(w); }
        // references/tree.md に新しい op の名前（AI が読む手引き）
        const tree = fs.readFileSync(path.join(ROOT, 'agent-capability/plugin/skills/fractal/references/tree.md'), 'utf8');
        for (const op of ['set-color', 'set-favorite', 'set-collapsed', 'set-note-title', 'move-items', 'import', 'link-folder', 'relink-folder', 'relink', 'duplicate-link', 'drawio', 'canvas-title', 'inapp-link', 'daily', 'fractal_cleanup']) {
            expect(tree, op).toContain(op);
        }
        expect(fs.readFileSync(path.join(ROOT, 'agent-capability/plugin/skills/fractal/SKILL.md'), 'utf8')).toContain('references/tree.md');
    });
});

// ═══════════════════════════════════════════════════════════════════════════
// 画面が切り出した正典を使う（ソースの番人 — L-20261027-mcp-mirror-drift: 写しを作らない）
// ═══════════════════════════════════════════════════════════════════════════

test.describe('MRP-AC-2 画面と MCP が同じ正典の関数を通る（ソースの番人）', () => {
    const src = (p: string) => fs.readFileSync(path.join(ROOT, p), 'utf8');
    test('MRP-AC-2 画面の受け口が切り出した正典を呼ぶ（色・日のノートの日付・Clean Unused Files・リンクの複製・draw.io・ツリー → md・キャンバスの題・In-App リンク）。MCP の側も同じ関数を import する', async () => {
        const mh = src('src/shared/notes-message-handler.ts');
        const caseOf = (type: string) => { const i = mh.indexOf(`case '${type}':`); expect(i, type).toBeGreaterThan(0); return mh.slice(i, mh.indexOf('case \'', i + 10)); };
        expect(caseOf('notesSetItemColor')).toContain('fileManager.setItemColor(');
        for (const t of ['notesOpenDailyNotes', 'notesNavigateDailyNotes', 'notesNavigateToDate']) { expect(caseOf(t), t).toContain('dailyDateParts('); }
        expect(caseOf('syncCanvasLinkTitle')).toContain('syncCanvasLinkTitleCore(');
        const cmd = src('src/notesCleanupCommand.ts');
        expect(cmd).toContain("from './shared/notes-cleanup-run'");
        expect(cmd).toMatch(/scanNotesForCleanup\(/);
        expect(cmd).toMatch(/applyCleanupPicks\(/);
        expect(cmd, '数え方を写していない').not.toMatch(/scanNoteCleanup\(|findDanglingPairs\(|removeDanglingPairs\(/);
        const prov = src('src/notesEditorProvider.ts');
        expect(prov).toContain('duplicateMdLinkEntity(');
        expect(prov).toContain('createPlaceholderDrawio(');
        expect(prov).toContain('treeItemToMdEditorCore(');
        expect(prov, 'registerSubpageFromMdCore は正典から').toMatch(/export \{ registerSubpageFromMdCore, registerMdLinksToTreeBatch \} from '\.\/shared\/notes-message-handler'/);
        for (const [file, fn] of [['src/shared/notes-file-panel.js', 'buildInAppLinkMarkdown'], ['src/webview/outliner.js', 'buildInAppLinkMarkdown'], ['src/webview/outliner.js', 'nodeLinkDisplayText'], ['src/webview/editor.js', 'buildInAppLinkMarkdown']]) {
            expect(src(file), `${file} ${fn}`).toContain(fn);
        }
        const ops = src('agent-capability/server-src/src/tools-tree-ops.ts');
        for (const fn of ['registerExternalDroppedUris', 'folderLinkAdd', 'folderLinkRelink', 'importTreeItemsIntoOutBatch', 'importMdLinksIntoOutBatch', 'treeItemToMdEditor',
            'attachOutNodeFileToMd', 'importOutPageNodeToMd', 'importOutCanvasNodeToMd', 'attachMdFileLinkToMd', 'linkMdSubpageToMd', 'treeNodeAssetsRegister',
            'registerSubpageFromMdCore', 'treeFileRegisterFromMdLink', 'syncCanvasLinkTitleCore', 'duplicateMdLinkEntity', 'createPlaceholderDrawio', 'dailyDateParts',
            'setItemColor', 'moveItems', 'ensureDailyNotesFile', 'ensureDailyNode', 'buildInAppLinkMarkdown']) {
            expect(ops, fn).toContain(fn);
        }
        const clean = src('agent-capability/server-src/src/tools-cleanup.ts');
        expect(clean).toContain("from '../../../src/shared/notes-cleanup-run'");
        expect(clean, 'MCP も数え方を写していない').not.toMatch(/scanNoteCleanup\(|findDanglingPairs\(|removeDanglingPairs\(/);
        expect(clean, '完全に消す API を使わない').not.toMatch(/rmSync|unlinkSync|rmdirSync|fs\.rm\(/);
    });
});

// ═══════════════════════════════════════════════════════════════════════════
// 見直し 3 回目 b（2026-12-16）— 掃除と切り取り中のノード・tree の op の欄・daily の position・duplicate-link の入れる所・cleanup の id・上限の組み合わせ
// ═══════════════════════════════════════════════════════════════════════════

// eslint-disable-next-line @typescript-eslint/no-var-requires
const InUse = require('../../src/shared/in-use-refs');
// eslint-disable-next-line @typescript-eslint/no-var-requires
const LinkParserUmd = require('../../src/shared/markdown-link-parser.js');

/** 掃除の見本: o1.out（ノード a — 画像のノード x は Cmd+X で .out から外れた）・images/cut.png（x の画像 — 貼るまでどこからも指されない）・m1.md */
function mkCutNote(parent: string, name: string): { dir: string; out: string } {
    const dir = path.join(parent, name);
    fs.mkdirSync(dir, { recursive: true });
    const out = path.join(dir, 'o1.out');
    put(out, JSON.stringify({ version: 1, title: 'O1', pageDir: './', imageDir: './images', fileDir: './files', rootIds: ['a'], nodes: { a: n('a', 'A') } }, null, 2));
    put(path.join(dir, 'images', 'cut.png'), Buffer.concat([PNG, Buffer.from('cut')]));
    put(path.join(dir, 'm1.md'), '# M1\n\nbody\n');
    put(path.join(dir, 'outline.note'), JSON.stringify({
        version: 1, rootIds: ['o1', 'm1'],
        items: { o1: { type: 'file', id: 'o1', title: 'O1' }, m1: { type: 'file', id: 'm1', title: 'M1', ext: 'md' } },
    }, null, 2));
    return { dir, out };
}

test.describe('MRP-AC-3 見直し 3 回目 b: 開いている画面のメモリの中の「使っているもの」（~/.fractal/in-use）・候補の id', () => {
    test('MRP-AC-3 開いている画面で切り取り中のノードの画像はゴミ箱へ移さない: 画面が書く印（正典 in-use-refs — 拡張機能の activate と同じ組み立て: OutlinerClipboardStore.onChange → createInUsePublisher）を MCP の fractal_cleanup が数える。貼り付けが済む（clipboard が変わる）と印も変わる。別のウィンドウの Clean Unused Files（otherInUse）も数える', async () => {
        const home = fakeHome('inuse-cut');
        const base = fs.realpathSync(fs.mkdtempSync(path.join(tmpRoot, 'inuse-')));
        const { dir, out } = mkCutNote(base, 'Cut');
        const x = await clientAt(home);
        const H = host();
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        const { OutlinerClipboardStore } = require('../../src/shared/outliner-clipboard-store');
        const markDir = InUse.inUseRefsDir(home);
        const pub = InUse.createInUsePublisher(() => ({ clipboard: H.cleanupRun.outlinerClipboardRefs(), unsaved: [] }), { dir: markDir, debounceMs: 0 });
        const sub = OutlinerClipboardStore.onChange(() => pub.publish());
        try {
            // 切り取る前: cut.png は候補（どこからも指されていない）
            const pv0 = await ok('fractal_cleanup', { notes: [dir] }, x);
            const cut0 = pv0.notes[0].candidates.find((c: any) => c.relPath === 'images/cut.png');
            expect(cut0, 'fixture: 切り取る前は候補').toBeTruthy();
            // 画面: ノード x を Cmd+X（webview → host の saveOutlinerClipboard — 本物の受け口）
            const h = hostFor(dir);
            h.fm.openFile(out);
            await h.send({ type: 'saveOutlinerClipboard', plainText: 'x', isCut: true, nodes: [{ text: 'x', level: 0, isPage: false, pageId: null, images: ['images/cut.png'] }] });
            // 印は clipboard が変わった知らせ（OutlinerClipboardStore.onChange）で書く — 呼ばなくても書かれる
            await new Promise((r) => setTimeout(r, 50));
            const mark = path.join(markDir, `${process.pid}.json`);
            expect(fs.existsSync(mark), '画面が印を書いた').toBe(true);
            if (process.platform !== 'win32') { expect(fs.statSync(mark).mode & 0o777, '自分だけが読める（中身は note のパス）').toBe(0o600); }
            expect(readJson(mark)).toMatchObject({ version: 1, pid: process.pid, clipboard: [{ absPath: path.join(dir, 'images', 'cut.png') }], unsaved: [] });
            // MCP: 候補に出さない・前の一覧の id でも消さない
            const pv = await ok('fractal_cleanup', { notes: [dir] }, x);
            expect(pv.notes[0].candidates.map((c: any) => c.relPath)).not.toContain('images/cut.png');
            expect(pv.inUse).toMatchObject({ windows: 1, clipboardRefs: 1, unsavedDocs: 0 });
            const e = await fail('fractal_cleanup', { notes: [dir], trash: [cut0.id] }, x);
            expect(e.code).toBe('INVALID');
            expect(e.unknownIds).toEqual([cut0.id]);
            expect(fs.existsSync(path.join(dir, 'images', 'cut.png'))).toBe(true);
            // 別のウィンドウの Clean Unused Files も数える: この process のメモリと印は空にして、切り取り中のノードは「ほかの process（ppid）の印」に置き直す
            const other = { dir: markDir, excludePid: -1 };
            const u = startCleanUi(false);
            OutlinerClipboardStore.save(null);
            pub.dispose();   // この process の印は消える
            expect(fs.existsSync(mark)).toBe(false);
            fs.writeFileSync(path.join(markDir, `${process.ppid}.json`), JSON.stringify({ version: 1, pid: process.ppid, updatedAt: new Date().toISOString(), clipboard: [{ absPath: path.join(dir, 'images', 'cut.png'), from: 'outliner clipboard (cut)' }], unsaved: [] }));
            await cleanupCommand().runNotesCleanup({ mainFolderPaths: [dir], allNoteFolders: [dir], otherInUse: () => InUse.readInUseRefs(other) });
            const uiCands = u.picks.flatMap((q) => q.items.filter((i: any) => i.candidate).map((i: any) => i.candidate.relPath));
            expect(uiCands, '別のウィンドウで切り取り中のノードの画像は画面の一覧にも出さない').not.toContain('images/cut.png');
            // 印が無い（ほかのウィンドウが貼り付けを済ませた）→ また候補
            fs.unlinkSync(path.join(markDir, `${process.ppid}.json`));
            const u2 = startCleanUi(false);
            await cleanupCommand().runNotesCleanup({ mainFolderPaths: [dir], allNoteFolders: [dir], otherInUse: () => InUse.readInUseRefs(other) });
            expect(u2.picks.flatMap((q) => q.items.filter((i: any) => i.candidate).map((i: any) => i.candidate.relPath))).toContain('images/cut.png');
            const pv2 = await ok('fractal_cleanup', { notes: [dir] }, x);
            expect(pv2.notes[0].candidates.map((c: any) => c.relPath)).toContain('images/cut.png');
        } finally {
            sub.dispose();
            pub.dispose();
            OutlinerClipboardStore.save(null);
            x.close();
        }
    });

    test('MRP-AC-3 画面で保存していない文書がある note は数えない（印の unsaved — 画面の Clean Unused Files と同じ）。読めない印があればどの note も数えない（消さない）。落ちた process の印（その pid が無い）は数えない', async () => {
        const home = fakeHome('inuse-unsaved');
        const base = fs.realpathSync(fs.mkdtempSync(path.join(tmpRoot, 'inuse2-')));
        const { dir } = mkCutNote(base, 'Unsaved');
        const x = await clientAt(home);
        const markDir = InUse.inUseRefsDir(home);
        try {
            const pv0 = await ok('fractal_cleanup', { notes: [dir] }, x);
            const id = pv0.notes[0].candidates.find((c: any) => c.relPath === 'images/cut.png').id;
            // 画面の VS Code のエディタで m1.md を打っている途中（保存していない）
            InUse.writeInUseRefs({ clipboard: [], unsaved: [path.join(dir, 'm1.md')] }, { dir: markDir });
            const pv = await ok('fractal_cleanup', { notes: [dir] }, x);
            expect(pv.notes[0].candidates).toEqual([]);
            expect(pv.notes[0].unsaved).toEqual([path.join(dir, 'm1.md')]);
            expect(pv.count.skippedNotes).toBe(1);
            expect((await fail('fractal_cleanup', { notes: [dir], trash: [id] }, x)).code).toBe('INVALID');
            // 保存した（印から外れた）→ また数える
            InUse.writeInUseRefs({ clipboard: [], unsaved: [] }, { dir: markDir });
            expect(fs.existsSync(path.join(markDir, `${process.pid}.json`)), '空になったら印を消す').toBe(false);
            expect((await ok('fractal_cleanup', { notes: [dir] }, x)).notes[0].candidates.map((c: any) => c.relPath)).toContain('images/cut.png');
            // 読めない印（生きている process の壊れた JSON）→ どの note も数えない
            const broken = path.join(markDir, `${process.ppid}.json`);
            fs.mkdirSync(markDir, { recursive: true });
            fs.writeFileSync(broken, '{ "version": 1, "pid": ');
            const pvb = await ok('fractal_cleanup', { notes: [dir] }, x);
            expect(pvb.notes[0].candidates).toEqual([]);
            expect(pvb.inUse.unreadable).toEqual([broken]);
            expect((await fail('fractal_cleanup', { notes: [dir], trash: [id] }, x)).code).toBe('INVALID');
            fs.unlinkSync(broken);
            // 落ちた process の印（pid が無い）は数えない
            const dead = 2 ** 22 + 12345;
            expect(InUse.processAlive(dead), 'fixture: その pid の process は無い').toBe(false);
            fs.writeFileSync(path.join(markDir, `${dead}.json`), JSON.stringify({ version: 1, pid: dead, updatedAt: new Date().toISOString(), clipboard: [{ absPath: path.join(dir, 'images', 'cut.png'), from: 'x' }], unsaved: [path.join(dir, 'm1.md')] }));
            const pvd = await ok('fractal_cleanup', { notes: [dir] }, x);
            expect(pvd.notes[0].candidates.map((c: any) => c.relPath)).toContain('images/cut.png');
            expect(pvd.inUse).toMatchObject({ windows: 0, clipboardRefs: 0, unsavedDocs: 0 });
            const r = await ok('fractal_cleanup', { notes: [dir], trash: [pvd.notes[0].candidates.find((c: any) => c.relPath === 'images/cut.png').id] }, x);
            expect(r.trashed.map((t: any) => t.relPath)).toEqual(['images/cut.png']);
            // 次に書く process が落ちた印を片付ける
            InUse.writeInUseRefs({ clipboard: [{ absPath: path.join(dir, 'm1.md'), from: 'x' }], unsaved: [] }, { dir: markDir });
            expect(fs.existsSync(path.join(markDir, `${dead}.json`))).toBe(false);
            InUse.removeInUseRefs({ dir: markDir });
        } finally { x.close(); }
    });

    test('MRP-AC-3 候補の id はファイルの大きさと更新時刻も見る: 一覧を見せた後に同じ名前の別のファイルができた・書き換わったら、その id では何も消さない（INVALID）。見せ直した id なら消せる', async () => {
        const base = fs.realpathSync(fs.mkdtempSync(path.join(tmpRoot, 'clean-stamp-')));
        const a = mkCleanNote(base, 'Stamp');
        const pv = await ok('fractal_cleanup', { notes: [a] });
        const idOf = (v: any, rel: string) => v.notes[0].candidates.find((c: any) => c.relPath === rel).id;
        const idPng = idOf(pv, 'images/orphan.png');
        const idPdf = idOf(pv, 'files/orphan.pdf');
        // 同じ名前の別のファイル（ユーザーが新しく置いた — 大きさが違う）
        const newPng = Buffer.concat([PNG, Buffer.from('a new picture the user just saved with the same name')]);
        fs.writeFileSync(path.join(a, 'images', 'orphan.png'), newPng);
        // 大きさは同じで書き換わった（更新時刻だけ違う）
        const pdf = path.join(a, 'files', 'orphan.pdf');
        const st = fs.statSync(pdf);
        fs.utimesSync(pdf, st.atime, new Date(st.mtimeMs + 60_000));
        for (const id of [idPng, idPdf]) {
            const e = await fail('fractal_cleanup', { notes: [a], trash: [id] });
            expect(e.code, id).toBe('INVALID');
            expect(e.unknownIds).toEqual([id]);
        }
        expect(fs.readFileSync(path.join(a, 'images', 'orphan.png'))).toEqual(newPng);
        expect(fs.existsSync(pdf)).toBe(true);
        // 見せ直した id（今の中身）なら消せる
        const pv2 = await ok('fractal_cleanup', { notes: [a] });
        expect(idOf(pv2, 'images/orphan.png')).not.toBe(idPng);
        const r = await ok('fractal_cleanup', { notes: [a], trash: [idOf(pv2, 'images/orphan.png'), idOf(pv2, 'files/orphan.pdf')] });
        expect(r.trashed.map((t: any) => t.relPath).sort()).toEqual(['files/orphan.pdf', 'images/orphan.png']);
    });
});

test.describe('MRP-AC-2 / MRP-AC-7 見直し 3 回目 b: tree の op の欄・daily の position・duplicate-link の入れる所・上限の組み合わせ', () => {
    test('MRP-AC-7 fractal_tree の新しい op は、その op で使わない欄を断る（set-color に toNoteDir・title・targetExpectedHash を渡しても黙って捨てない — 何も書かない）。使える欄は references/tree.md の表と同じ', async () => {
        const f = twins('tree-keys').mcp;
        const real = fs.realpathSync(fs.mkdtempSync(path.join(tmpRoot, 'tree-keys-link-')));
        const ext = path.join(tmpRoot, 'tree-keys-ext.png');
        put(ext, PNG);
        const snap = dirSnapshot(f.dir);
        const cases: Array<[object, string[]]> = [
            [{ op: 'set-color', item: 'o1', color: 'red', toNoteDir: tmpRoot, title: 'X', targetExpectedHash: '0123456789abcdef' }, ['title', 'toNoteDir', 'targetExpectedHash']],
            [{ op: 'set-favorite', item: 'm1', favorite: true, parentFolder: 'fd' }, ['parentFolder']],
            [{ op: 'set-collapsed', item: 'fd', collapsed: true, color: 'red' }, ['color']],
            [{ op: 'set-note-title', title: 'X', item: 'm1', match: 'prefix' }, ['item', 'match']],
            [{ op: 'move-items', items: ['m1'], parentFolder: 'fd', color: 'red' }, ['color']],
            [{ op: 'import', paths: [ext], title: 'X' }, ['title']],
            [{ op: 'link-folder', folderPath: real, after: 'm1', position: 'first' }, ['after', 'position']],
            [{ op: 'relink-folder', item: 'x', folderPath: real, paths: [ext] }, ['paths']],
        ];
        for (const [args, keys] of cases) {
            const e = await fail('fractal_tree', { noteDir: f.dir, ...args });
            expect(e.code, JSON.stringify(args)).toBe('INVALID');
            expect([...e.unknownKeys].sort(), JSON.stringify(args)).toEqual([...keys].sort());
            expect(dirSnapshot(f.dir), `${JSON.stringify(args)} は何も書かない`).toEqual(snap);
        }
        // references/tree.md の fractal_tree の表の各行に、その op の欄が書いてある（同じ表）
        const doc = fs.readFileSync(path.join(ROOT, 'agent-capability/plugin/skills/fractal/references/tree.md'), 'utf8');
        const rows = Object.fromEntries(doc.split('\n').filter((l) => /^\| `[a-z-]+` \|/.test(l)).map((l) => [/^\| `([a-z-]+)`/.exec(l)![1], l]));
        const allowed: Record<string, string[]> = {
            'set-color': ['item', 'color'], 'set-favorite': ['item', 'favorite'], 'set-collapsed': ['item', 'collapsed'], 'set-note-title': ['title'],
            'move-items': ['items', 'parentFolder', 'after', 'position'], 'import': ['paths', 'parentFolder', 'after', 'position'],
            'link-folder': ['folderPath', 'parentFolder'], 'relink-folder': ['item', 'folderPath'],
        };
        for (const [op, keys] of Object.entries(allowed)) {
            expect(rows[op], `tree.md に ${op} の行`).toBeTruthy();
            for (const k of keys) { expect(rows[op], `${op} の行に ${k}`).toContain('`' + k + '`'); }
        }
    });

    test('MRP-AC-2 daily の position は child（日のノートの子の末尾 — 既定）か first（子の先頭）。after / before は日のノートの兄弟（月の下）になるので断る・position だけ（text 無し）も断る（何も書かない）', async () => {
        const f = twins('daily-pos').mcp;
        const r1 = await ok('fractal_add', { daily: true, notesDir: f.dir, date: '2026-12-16', text: 'a' });
        const r2 = await ok('fractal_add', { daily: true, notesDir: f.dir, date: '2026-12-16', text: 'b', position: 'first' });
        const r3 = await ok('fractal_add', { daily: true, notesDir: f.dir, date: '2026-12-16', text: 'c', position: 'child' });
        const daily = () => readJson(path.join(f.dir, 'dailynotes.out'));
        const d = daily();
        expect(d.nodes[r1.dayNodeId].children.map((id: string) => d.nodes[id].text)).toEqual(['b', 'a', 'c']);
        expect([r1.nodeId, r2.nodeId, r3.nodeId].every((id: string) => d.nodes[id].parentId === r1.dayNodeId)).toBe(true);
        const snap = dirSnapshot(f.dir);
        for (const args of [{ text: 'x', position: 'after' }, { text: 'x', position: 'before' }, { position: 'first' }]) {
            const e = await fail('fractal_add', { daily: true, notesDir: f.dir, date: '2026-12-16', ...args });
            expect(e.code, JSON.stringify(args)).toBe('INVALID');
            expect(dirSnapshot(f.dir), JSON.stringify(args)).toEqual(snap);
        }
        const month = Object.values<any>(daily().nodes).find((x) => x.text === '12');
        expect(month.children.map((id: string) => daily().nodes[id].text), '月の下は日のノードだけ').toEqual(['16']);
    });

    test('MRP-AC-2 duplicate-link の複製を入れる所は、本物の md の editor の右クリックの Duplicate と同じ md（同じ正典 MarkdownLinkParser.insertDuplicateLink — 箇条書き・入れ子・番号付き・チェックボックス・段落の行・見出し・引用・引用の中の箇条書き・表・📎・キャンバス・同じ href が 2 つ・コードの中のリンク）', async ({ page }) => {
        const CASES: Array<{ name: string; md: string; href: string; kind: 'md' | 'file' | 'canvas'; placement: string }> = [
            { name: 'para', md: '# T\n\nbefore [a](a.md) after\nline2\n\nnext\n', href: 'a.md', kind: 'md', placement: 'line' },
            { name: 'subpage', md: '# T\n\n[[A]](a.md)\n\nnext\n', href: 'a.md', kind: 'md', placement: 'line' },
            { name: 'heading', md: '# T\n\n## H [a](a.md)\n\nnext\n', href: 'a.md', kind: 'md', placement: 'line' },
            { name: 'bullet', md: '# T\n\n- one [a](a.md)\n- two\n\nnext\n', href: 'a.md', kind: 'md', placement: 'item' },
            { name: 'bullet-nested', md: '# T\n\n- one [a](a.md)\n  - child\n- two\n', href: 'a.md', kind: 'md', placement: 'item' },
            { name: 'bullet-child', md: '# T\n\n- one\n  - child [a](a.md)\n  - c2\n- two\n', href: 'a.md', kind: 'md', placement: 'item' },
            { name: 'ordered', md: '# T\n\n1. one [a](a.md)\n2. two\n3. three\n', href: 'a.md', kind: 'md', placement: 'item' },
            { name: 'task', md: '# T\n\n- [ ] task [a](a.md)\n- [x] done\n', href: 'a.md', kind: 'md', placement: 'item' },
            { name: 'quote', md: '# T\n\n> quoted [a](a.md)\n> more\n\nnext\n', href: 'a.md', kind: 'md', placement: 'end' },
            { name: 'quote-list', md: '# T\n\n> - item [a](a.md)\n> - item2\n\nnext\n', href: 'a.md', kind: 'md', placement: 'end' },
            { name: 'table', md: '# T\n\n| x | y |\n| --- | --- |\n| [a](a.md) | 2 |\n\nnext\n', href: 'a.md', kind: 'md', placement: 'end' },
            { name: 'file', md: '# T\n\ntext\n\n[📎 r.pdf](files/r.pdf)\n\nnext\n', href: 'files/r.pdf', kind: 'file', placement: 'line' },
            { name: 'file-in-list', md: '# T\n\n- [📎 r.pdf](files/r.pdf)\n- two\n', href: 'files/r.pdf', kind: 'file', placement: 'item' },
            { name: 'canvas', md: '# T\n\n[[Board]](b.canvas)\n\nnext\n', href: 'b.canvas', kind: 'canvas', placement: 'line' },
            { name: 'two-same', md: '# T\n\n[x](a.md)\n\nmid\n\n[y](a.md)\n', href: 'a.md', kind: 'md', placement: 'line' },
            { name: 'code-first', md: '# T\n\nsee `[a](a.md)` here\n\n- real [a](a.md)\n- two\n', href: 'a.md', kind: 'md', placement: 'item' },
        ];
        const base = fs.realpathSync(fs.mkdtempSync(path.join(tmpRoot, 'dup-place-')));
        for (const c of CASES) {
            // MCP: その md の note（リンクの先の実体 — a.md・files/r.pdf・b.canvas）
            const dir = path.join(base, c.name);
            put(path.join(dir, 'outline.note'), JSON.stringify({ version: 1, rootIds: ['doc'], items: { doc: { type: 'file', id: 'doc', title: 'T', ext: 'md' } } }, null, 2));
            put(path.join(dir, 'doc.md'), c.md);
            put(path.join(dir, 'a.md'), '# A\n\nbody\n');
            put(path.join(dir, 'files', 'r.pdf'), 'PDF');
            put(path.join(dir, 'b.canvas'), canvasText('b', 'Board', true));
            const r = await ok('fractal_attach', { op: 'duplicate-link', targetMd: path.join(dir, 'doc.md'), href: c.href });
            const mcpMd = fs.readFileSync(path.join(dir, 'doc.md'), 'utf8');
            expect(r.placement, c.name).toBe(c.placement);
            // 画面: 本物の md の editor で同じリンク（最初の 1 つ — 画面に出ているリンク）を右クリック → Duplicate → host の返事（MCP と同じ新しい href）
            await page.goto('/standalone-editor.html');
            await page.waitForSelector('#editor');
            await page.evaluate((md) => { (window as any).__testApi.setMarkdown(md); }, c.md);
            await page.waitForTimeout(100);
            const res = await page.evaluate(({ href, kind, newHref, newFileName }) => {
                const w = window as any;
                const a = Array.from(document.querySelectorAll('#editor a')).find((x: any) => (x.getAttribute('href') || x.getAttribute('data-markdown-path')) === href) as HTMLElement;
                if (!a) { return 'NO-LINK'; }
                a.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 50, clientY: 50 }));
                const menu = document.querySelector('.editor-context-menu');
                const item = menu ? Array.from(menu.querySelectorAll('*')).find((it) => ((it as HTMLElement).textContent || '').trim().startsWith('Duplicate')) as HTMLElement : null;
                if (!item) { return 'NO-MENU'; }
                item.click();
                w.__hostMessageHandler({ type: 'duplicateLinkEntityResult', newHref, kind, ...(newFileName ? { newFileName } : {}) });
                return 'ok';
            }, { href: c.href, kind: c.kind, newHref: r.newHref, newFileName: c.kind === 'file' ? path.basename(r.newAbsPath) : null });
            expect(res, c.name).toBe('ok');
            await page.waitForTimeout(80);
            const uiMd = await page.evaluate(() => (window as any).__testApi.getMarkdown());
            expect(mcpMd, `${c.name}: MCP の md が画面の editor の md と同じ`).toBe(uiMd);
        }
        // 正典そのもの（webview と host で同じ関数 — 番号付きは後ろを送る・CRLF は CRLF のまま）
        expect(LinkParserUmd.insertDuplicateLink('1. a [x](x.md)\r\n2. b\r\n', 'x.md', 0, '[x](y.md)').body).toBe('1. a [x](x.md)\r\n2. [x](y.md)\r\n3. b\r\n');
        expect(LinkParserUmd.insertDuplicateLink('# T\n', 'nope.md', 0, '[x](y.md)')).toMatchObject({ body: '# T\n\n[x](y.md)\n', placement: 'end' });
    });

    test('MRP-AC-7 fractal_outliner の ops が指すノード（nodes）は合わせて 2 万まで（1 op の 2 万 × ops 1000 = 2000 万を読まない — 越えたら INVALID で何も書かない。ちょうどは通る）', async () => {
        const f = twins('outliner-cap').mcp;
        const before = hashOf(f.out);
        const e = await fail('fractal_outliner', { note: f.out, ops: [
            { op: 'node-style', nodes: Array(10001).fill('n1'), fill: '#ffd1d1' },
            { op: 'node-style', nodes: Array(10000).fill('n2'), fill: '#c2e8ff' },
        ] });
        expect(e.code).toBe('INVALID');
        expect(e.max).toBe(20000);
        expect(hashOf(f.out)).toBe(before);
        await ok('fractal_outliner', { note: f.out, ops: [
            { op: 'node-style', nodes: Array(10000).fill('n1'), fill: '#ffd1d1' },
            { op: 'node-style', nodes: Array(10000).fill('n2'), fill: '#c2e8ff' },
        ] });
    });

    test('MRP-AC-2 見直し 3 回目 b のソースの番人: 拡張機能が印を書く（OutlinerClipboardStore.onChange → createInUsePublisher・Clean Unused Files は otherInUse）・md の editor の Duplicate は正典 insertDuplicateLink を使い DOM の写しを持たない・MCP も同じ正典・buildFileLinkMarkdown は fileLinkMarkdown', async () => {
        const src = (p: string) => fs.readFileSync(path.join(ROOT, p), 'utf8');
        const ext = src('src/extension.ts');
        expect(ext).toContain('OutlinerClipboardStore.onChange(() => inUse.publish())');
        expect(ext).toMatch(/createInUsePublisher\(\(\) => \(\{\s*clipboard: outlinerClipboardRefs\(\),/);
        expect((ext.match(/otherInUse: \(\) => readInUseRefs\(\{ excludePid: process\.pid \}\)/g) || []).length, 'Clean Unused Files の 2 つの命令').toBe(2);
        expect(src('src/shared/outliner-clipboard-store.ts')).toMatch(/static save\(data: ClipboardData\): void \{\s*this\.data = data;\s*this\.notifyChanged\(\);/);
        const ed = src('src/webview/editor.js');
        const at = ed.indexOf("if (message.type === 'duplicateLinkEntityResult') {");
        const body = ed.slice(at, ed.indexOf('\n        }\n', at));
        expect(body).toContain('MarkdownLinkParser.insertDuplicateLink(');
        expect(body).toContain('MarkdownLinkParser.duplicateLinkMarkdown(');
        expect(body, 'DOM で入れる所を決める写しを持たない').not.toMatch(/closest\('li, p, h1/);
        const ops = src('agent-capability/server-src/src/tools-tree-ops.ts');
        expect(ops).toContain('linkParser.insertDuplicateLink(');
        expect(ops).not.toContain('insertAfterLinkBlock');
        expect(src('src/shared/notes-ops-core.ts')).toMatch(/fileLinkMarkdown\(String\(title \|\| ''\), relPath\)/);
        const cl = src('agent-capability/server-src/src/tools-cleanup.ts');
        expect(cl).toContain('clipboardRefs: inUse.clipboardRefs');
        expect(cl).toContain('unsavedDocsUnder: inUse.unsavedDocsUnder');
    });
});

// ═══════════════════════════════════════════════════════════════════════════
// 変更を戻すと落ちる（2026-12-16 に 1 つずつ戻して確かめた — 戻したあとは bundle を作り直す: node agent-capability/server-src/build.mjs）
//   - addNodeToData の images / filePath を外す → 「MRP-AC-2 daily」（画面の日のノードの欄が addNode と違う）
//   - md-link-ops.insertLinkMessageMarkdown の subpage を [[…]] でなく […] にする → 「md のファイルへ直接書く書式」（editor の直列化と違う）
//   - notesSetItemColor の case が NotesFileManager.setItemColor を呼ばない → 「ソースの番人」
//   - setItemColor のパレットの確かめを外す → 「MRP-AC-2 色・お気に入り」（画面の host がパレットに無い色を書く）
//   - tools-tree-ops の outRefOf を外す（.out の絶対パスを渡す）→ 「relink: ツリーの md → ノード」（transfer_failed）
//   - tools-cleanup の selectedByDefault をいつも true → 「MRP-AC-3 既定は見せるだけ」（画面の一覧の既定の選び方と違う）
//   - tools-cleanup の今の候補に無い id の確かめを外す → 「MRP-AC-3 消す直前に数え直す」
//   - tools-read のお気に入りの絞り込みを外す → 「MRP-AC-7 fractal_get / fractal_list_notes」（画面に出ない id が入る）
//   - runtime の journal.rollback を止める → 「MRP-AC-7 どの新しい op も、失敗したら何も書かない」（import の写したものが残る）
//   - NotesFileManager.saveStructure の 3-way の合成を止める → test/specs/mcp-tree-open-notes.spec.ts「MRP-AC-6」（AI の色が画面の書き込みで消える）
//   見直し 3 回目 b（2026-12-16）:
//   - toolTreeExt の使わない欄の断りを外す → 「その op で使わない欄を断る」
//   - daily の position の確かめを外す → 「daily の position は child」
//   - MCP の duplicate-link をいつも末尾に入れる / editor の Duplicate をいつも末尾に入れる（どちらか片方）→ 「duplicate-link の複製を入れる所」
//   - cleanup の id から大きさ・更新時刻を外す → 「候補の id はファイルの大きさと更新時刻も見る」
//   - fractal_outliner の nodes の合計の上限を外す → 「fractal_outliner の ops が指すノード」
//   - fractal_cleanup の deps から印（clipboardRefs・unsavedDocsUnder）を外す / OutlinerClipboardStore.save の知らせを外す → 「切り取り中のノードの画像はゴミ箱へ移さない」
//   - notes-file-panel の入力中に描き直しを待たせるのを外す → test/specs/mcp-tree-open-notes.spec.ts「ツリーで名前を打っている途中」（入力欄が消える）
// ═══════════════════════════════════════════════════════════════════════════
