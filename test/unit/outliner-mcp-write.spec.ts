/**
 * outliner-mcp-write.spec.ts — MCP でノードの細かい操作・.out の設定・マインドマップを書く（spec 20261216-0102-mcp-remaining-parity / ADR-0022 —
 * fractal_modify の新しい op・fractal_outliner）
 *
 * - MRP-AC-1: fractal_modify の op（set-subtext・collapse / expand・indent / outdent・remove-image / move-image・remove-file・duplicate・split /
 *   merge・remove-canvas・paste）と fractal_outliner の op（view-mode・task-mode・hide-completed・search-focus・ピン留めのタグ・マインドマップの
 *   レイアウト / 色と形 / グループ / 関係線）が、本物の画面（test/html/standalone-outliner.html — outliner.js・outliner-model.js・mindmap-*.js
 *   そのもの）で同じ操作（サブテキストの欄・▶・Tab / Shift+Tab・画像の Delete / D&D・右クリックのメニュー・文中の Enter・行頭の Backspace・
 *   貼り付け・ヘッダーのボタン・ピン留めのダイアログ・マインドマップのツールバー / 右クリック）をして保存された中身と同じ。画面がその正典
 *   （OutlinerModel の setCollapsed・splitNode・mergeWithPrevious・pasteNodes・takePasteTarget・removeFile・enableTaskMode・disableTaskMode・
 *   setTaskFilter・PinnedTags、MindmapModel の setLayout・setNodeFill・setNodeShape・createGroup・updateGroup・removeGroup・createRelationship）を
 *   呼ぶことを数える。実体を写す op（duplicate の page md・画像・添付・キャンバス・archive-completed・md の paste）は本物の host と比べる
 *   — outliner-mcp-host.spec.ts
 * - MRP-AC-7: ops の 1 つが失敗したら何も書かない（dailynotes.out・台帳も）・古い contentHash は CONFLICT・一番上と op の欄も strict・上限・
 *   dryRun は contentHash を返さない・ref・fractal_get がマインドマップの設定と node.mindmap を返す・説明に op と例がある
 *
 * bundle（agent-capability/plugin/server/server.mjs = npm run compile / node agent-capability/server-src/build.mjs）を子プロセスで起動し、
 * 改行区切りの JSON-RPC で話す（canvas-mcp-write.spec.ts と同じ — 本物の bundle を通す）。画面と比べるときは、同じ中身の .out を MCP で書いた
 * 結果と、画面で操作して保存された中身（syncData — serializeForSave）を、新しい id（ノード・グループ・関係線）だけ出てきた順の名前に置き換えて比べる。
 * 落ちることの確かめ方は各 describe の頭に書く（2026-12-16 に外して回した結果）。
 */
import { test, expect, Page } from '@playwright/test';
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { McpTestClient, MCP_SERVER } from '../utils/mcp-client';

const ROOT = path.resolve(__dirname, '../..');
const MOD = process.platform === 'darwin' ? 'Meta' : 'Control';

let tmpRoot: string;
let trashDir: string;
test.beforeAll(() => {
    tmpRoot = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'outliner-mrp-')));
    trashDir = path.join(tmpRoot, '_trash');
});
test.afterAll(() => {
    try { fs.rmSync(tmpRoot, { recursive: true, force: true }); } catch { /* ignore */ }
});

let c: McpTestClient;
test.beforeEach(async () => {
    expect(fs.existsSync(MCP_SERVER), 'plugin/server/server.mjs が無い（npm run compile か node agent-capability/server-src/build.mjs）').toBe(true);
    c = new McpTestClient({ FRACTAL_TRASH_DIR: trashDir });
    await c.init();
});
test.afterEach(() => c.close());

async function ok(name: string, args: object): Promise<any> {
    const r = await c.call(name, args);
    expect(r.isError, `${name} ${JSON.stringify(args).slice(0, 400)} → ${r.text.slice(0, 1500)}`).toBe(false);
    return r.json;
}
/** isError の返り値の error（{ code, message, ... }）。引数の型の検査（zod）で断られたものは { message } */
async function fail(name: string, args: object): Promise<any> {
    const r = await c.call(name, args);
    expect(r.isError, `${name} は失敗するはず → ${r.text.slice(0, 600)}`).toBe(true);
    return r.json?.error ?? { message: r.text };
}

// ─── fixture ─────────────────────────────────────────

type Extra = Record<string, unknown>;
function N(id: string, parentId: string | null, children: string[], text: string, extra: Extra = {}) {
    return { id, parentId, children, text, tags: [], isPage: false, pageId: null, collapsed: false, checked: null, subtext: '', images: [], filePath: null, ...extra };
}
function put(p: string, content: string | Buffer): void {
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, content);
}
const readJson = (p: string) => JSON.parse(fs.readFileSync(p, 'utf8'));
const hashOf = (p: string) => (fs.existsSync(p) ? crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex').slice(0, 16) : null);
/** 画面が作る .out と同じフラットの置き場のヒント（NotesFileManager.createFile — 無いと Clean Unused Files の数え方が古い形として飛ばす） */
const FLAT = { pageDir: '.', imageDir: './images', fileDir: './files' };

/** note（outline.note）に 1 つの .out（plan）と、渡したファイル（note からの相対パス → 中身）を置く */
function mkNote(name: string, data: any, files: Record<string, string | Buffer> = {}): { dir: string; out: string } {
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(tmpRoot, name + '-')));
    const out = path.join(dir, 'plan.out');
    put(out, JSON.stringify(data, null, 2));
    for (const [rel, body] of Object.entries(files)) { put(path.join(dir, rel), body); }
    put(path.join(dir, 'outline.note'), JSON.stringify({ version: 1, noteTitle: name, rootIds: ['plan'], items: { plan: { type: 'file', id: 'plan', title: data.title || 'Plan' } } }, null, 2));
    return { dir, out };
}

/** 同じ中身の .out を新しい note に置いて fractal_modify（1 つの op）を当てる。書いた .out と返り値 */
async function viaModify(data: any, args: Record<string, unknown>, files: Record<string, string | Buffer> = {}): Promise<{ saved: any; res: any; out: string; dir: string }> {
    const { dir, out } = mkNote('mod', data, files);
    const g = await ok('fractal_get', { path: out });
    const res = await ok('fractal_modify', { note: out, expectedHash: g.contentHash, ...args });
    return { saved: readJson(out), res, out, dir };
}
/** 同じ中身の .out を新しい note に置いて fractal_outliner の ops を当てる */
async function viaOutliner(data: any, ops: any[], files: Record<string, string | Buffer> = {}): Promise<{ saved: any; res: any; out: string; dir: string }> {
    const { dir, out } = mkNote('ol', data, files);
    const g = await ok('fractal_get', { path: out });
    const res = await ok('fractal_outliner', { note: out, expectedHash: g.contentHash, ops });
    return { saved: readJson(out), res, out, dir };
}

/**
 * 比べる形: 前からある id はそのまま、新しいノード・グループ・関係線の id を出てきた順の名前（N1・G1・R1 …）に置き換える（ノードは rootIds から
 * 子へたどる順。文字の中に入った id — 画像の名前 copy-<id>-… など — も置き換える）。画面がいつも書く searchFocusMode: false は無いのと同じ
 */
function norm(data: any, known: string[]): any {
    const map = new Map<string, string>();
    const keep = new Set(known);
    const add = (id: unknown, p: string) => { if (typeof id === 'string' && id && !keep.has(id) && !map.has(id)) { map.set(id, `${p}${map.size + 1}`); } };
    const nodes = data.nodes || {};
    const walk = (ids: string[]) => { for (const id of ids || []) { add(id, 'N'); walk((nodes[id] && nodes[id].children) || []); } };
    walk(data.rootIds || []);
    for (const id of Object.keys(nodes)) { add(id, 'N'); }
    for (const g of (data.mindmap && data.mindmap.groups) || []) { add(g && g.id, 'G'); }
    for (const r of (data.mindmap && data.mindmap.relationships) || []) { add(r && r.id, 'R'); }
    const keys = [...map.keys()].sort((a, b) => b.length - a.length);
    const swap = (s: string) => { let o = s; for (const k of keys) { o = o.split(k).join(map.get(k)!); } return o; };
    const deep = (v: any): any => {
        if (typeof v === 'string') { return swap(v); }
        if (Array.isArray(v)) { return v.map(deep); }
        if (v && typeof v === 'object') { const o: any = {}; for (const [k, x] of Object.entries(v)) { o[swap(k)] = deep(x); } return o; }
        return v;
    };
    const out = deep(data);
    if (out.searchFocusMode === false) { delete out.searchFocusMode; }
    return out;
}

// ─── 本物の画面（standalone-outliner.html — 本番と同じ outliner.js・outliner-model.js・mindmap-*.js） ─────

async function bootScreen(page: Page, data: unknown, key = '/notes/plan.out'): Promise<void> {
    await page.goto('/standalone-outliner.html');
    await page.waitForFunction(() => (window as any).__testApi?.ready);
    await page.evaluate(({ d, k }) => { (window as any).__testApi.initOutliner(JSON.parse(JSON.stringify(d)), k); }, { d: data, k: key });
    await page.waitForTimeout(160); // 初期化の「最初のノードに focus」（100ms 後）が済んでから
    await page.evaluate(() => { (window as any).__testApi.lastSyncData = null; });   // 前の init の保存を比べない
}
/**
 * 画面を 1 回だけ init して中身を渡す（ハーネスは読み込みで init するので、initOutliner をもう一度呼ぶと addEventListener の口 — 検索の Tree / Focus・
 * ピン留めの設定のボタン — が 2 つ付き、1 回押すと 2 回動く。本番の init は 1 回）: Notes と同じファイルの切り替え（updateData + fileChangeId）で渡す
 */
async function bootScreenOnce(page: Page, data: unknown, key = '/notes/plan.out'): Promise<void> {
    await page.goto('/standalone-outliner.html');
    await page.waitForFunction(() => (window as any).__testApi?.ready);
    await page.evaluate(({ d, k }) => {
        (window as any).__hostMessageHandler({ type: 'updateData', data: JSON.parse(JSON.stringify(d)), fileChangeId: 1, outFileKey: k });
    }, { d: data, k: key });
    await page.waitForTimeout(160);
    await page.evaluate(() => { (window as any).__testApi.lastSyncData = null; });
}
/** 画面の model の中身（serialize — 保存の model の分） */
const screenModel = (page: Page): Promise<any> => page.evaluate(() => JSON.parse(JSON.stringify((window as any).Outliner.getModel().serialize())));
/** 画面が保存する中身（host へ送る syncData — serializeForSave。保存待ちはすぐ送らせる） */
async function screenSaved(page: Page): Promise<any> {
    return page.evaluate(() => {
        (window as any).Outliner.flushSync();
        const s = (window as any).__testApi.lastSyncData;
        return s ? JSON.parse(s) : null;
    });
}
const nodeText = (page: Page, id: string) => page.locator(`.outliner-node[data-id="${id}"] .outliner-text`).first();
async function focusAt(page: Page, id: string, offset: number | 'end' | 'start'): Promise<void> {
    await nodeText(page, id).click();
    await page.evaluate(({ id, offset }) => {
        const el = document.querySelector(`.outliner-node[data-id="${id}"] .outliner-text`) as HTMLElement;
        el.focus();
        const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
        const texts: Text[] = [];
        for (let n = walker.nextNode(); n; n = walker.nextNode()) { texts.push(n as Text); }
        const r = document.createRange();
        if (offset === 'start' || !texts.length) { r.setStart(el, 0); }
        else if (offset === 'end') { const t = texts[texts.length - 1]; r.setStart(t, t.length); }
        else {
            let rest = offset as number;
            let placed = false;
            for (const t of texts) { if (rest <= t.length) { r.setStart(t, rest); placed = true; break; } rest -= t.length; }
            if (!placed) { const t = texts[texts.length - 1]; r.setStart(t, t.length); }
        }
        r.collapse(true);
        const s = window.getSelection()!;
        s.removeAllRanges();
        s.addRange(r);
    }, { id, offset });
}
async function contextMenu(page: Page, id: string, label: string | RegExp): Promise<void> {
    await nodeText(page, id).click({ button: 'right' });
    await page.locator('.outliner-context-menu .outliner-context-menu-item', { hasText: label }).first().click();
    await page.waitForTimeout(80);
}

/**
 * 画面の正典の関数を数える（OutlinerModel.prototype の名前・OutlinerModel.PinnedTags の名前・MindmapModel の名前）。画面は呼ぶたびに引くので、
 * 包んだあとの呼び出しが数に入る
 */
async function countCalls(page: Page, spec: { proto?: string[]; pinned?: string[]; mindmap?: string[]; relations?: string[] }): Promise<void> {
    await page.evaluate((sp) => {
        const w = window as any;
        const seen: Record<string, number> = (w.__calls = w.__calls || {});
        const wrap = (obj: any, k: string, label: string) => {
            const f = obj[k];
            if (typeof f !== 'function' || f.__counted) { return; }
            const g = function (this: unknown, ...args: unknown[]) { seen[label] = (seen[label] || 0) + 1; return f.apply(this, args); };
            (g as any).__counted = true;
            obj[k] = g;
        };
        for (const k of sp.proto || []) { wrap(w.OutlinerModel.prototype, k, `model.${k}`); }
        for (const k of sp.pinned || []) { wrap(w.OutlinerModel.PinnedTags, k, `pinned.${k}`); }
        for (const k of sp.mindmap || []) { wrap(w.MindmapModel, k, `mindmap.${k}`); }
        for (const k of sp.relations || []) { wrap(w.OutlineRelationsCore, k, `relations.${k}`); }
    }, spec);
}
const calls = (page: Page): Promise<Record<string, number>> => page.evaluate(() => ({ ...((window as any).__calls || {}) }));

// ═══════════════════════════════ MRP-AC-1 ノードの細かい操作（fractal_modify） ═══════════════════════════════

/** a（子 a1・a2・a3 — 折りたたみ）・b・c・d（添付）・e（画像 3 つ — data: URL）・f（キャンバス）・g（checkbox） */
function nodeData(): any {
    const img = (fill: string) => `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="40" height="30"><rect width="40" height="30" fill="${fill}"/></svg>`)}`;
    return {
        version: 1, title: 'Plan', rootIds: ['a', 'b', 'c', 'd', 'e', 'f', 'g'], ...FLAT,
        nodes: {
            a: N('a', null, ['a1', 'a2', 'a3'], 'Alpha', { collapsed: true }),
            a1: N('a1', 'a', [], 'one'), a2: N('a2', 'a', [], 'two'), a3: N('a3', 'a', [], 'three'),
            b: N('b', null, [], 'Bravo beta'),
            c: N('c', null, [], 'Charlie'),
            d: N('d', null, [], 'doc.pdf', { filePath: 'files/doc.pdf' }),
            e: N('e', null, [], 'pictures', { images: [img('#f00'), img('#0f0'), img('#00f')] }),
            f: N('f', null, [], 'board', { canvasId: 'cv1' }),
            g: N('g', null, [], 'task one', { checked: false }),
        },
    };
}
const NODE_IDS = ['a', 'a1', 'a2', 'a3', 'b', 'c', 'd', 'e', 'f', 'g'];
// ノードのキャンバスは持ち物の印（attachment: true — 画面が作るノードのキャンバスと同じ。ツリーには載らない）
const nodeFiles = () => ({ 'files/doc.pdf': '%PDF-1.4 x', 'cv1.canvas': JSON.stringify({ version: 1, id: 'cv1', title: 'board', attachment: true, items: [], edges: [] }) });

test.describe('MRP-AC-1 fractal_modify のノードの操作は、本物の画面で同じ操作をしたのと同じ中身', () => {
    // 落ちることの確かめ方（2026-12-16 に外して回した）: outliner.js の toggleCollapse・Remove File を切り出す前の形に戻す、文中の Enter・
    // 行頭の Backspace・貼り付け（model.pasteNodes）を正典の写し（読み込み時に取っておいた関数 — 中身は同じ）を呼ぶ形にする → 「画面がその
    // 正典を呼ぶ」の数が 0 で落ちる（貼り付けの写しでは duplicate も）。tools-modify-ops.ts の outdent の正典を model.moveNode に、split の正典を
    // updateText + addNode に差し替える → 中身の比べが落ちる

    test('MRP-AC-1 set-subtext = 右クリックの Add Subtext で書いて閉じる（正典 updateSubtext）', async ({ page }) => {
        const mcp = await viaModify(nodeData(), { op: 'set-subtext', target: 'Charlie', text: 'note 1\nline 2' });
        expect(mcp.res).toMatchObject({ op: 'set-subtext', nodeId: 'c', before: '', after: 'note 1\nline 2' });
        await bootScreen(page, nodeData());
        await countCalls(page, { proto: ['updateSubtext'] });
        await contextMenu(page, 'c', 'Add Subtext');
        await expect(page.locator('.outliner-node[data-id="c"] .outliner-subtext.is-editing')).toHaveCount(1);
        await page.keyboard.type('note 1');
        await page.keyboard.press('Enter');
        await page.keyboard.type('line 2');
        await page.keyboard.press(`Shift+${MOD}+Enter`);
        const screen = await screenSaved(page);
        expect(norm(mcp.saved, NODE_IDS)).toEqual(norm(screen, NODE_IDS));
        expect((await calls(page))['model.updateSubtext']).toBeGreaterThan(0);
    });

    test('MRP-AC-1 collapse / expand = バレットの ▶ / ▼（正典 setCollapsed）。子の無いノードは INVALID', async ({ page }) => {
        const opened = await viaModify(nodeData(), { op: 'expand', target: 'a' });
        expect(opened.res.collapsed).toBe(false);
        await bootScreen(page, nodeData());
        await countCalls(page, { proto: ['setCollapsed'] });
        await page.locator('.outliner-node[data-id="a"] .outliner-bullet').click();
        const screenOpened = await screenSaved(page);
        expect(norm(opened.saved, NODE_IDS)).toEqual(norm(screenOpened, NODE_IDS));
        expect((await calls(page))['model.setCollapsed']).toBe(1);
        // もう一度押す = 折りたたむ（MCP は開いた .out に collapse）
        const g = await ok('fractal_get', { path: opened.out });
        const closed = await ok('fractal_modify', { note: opened.out, target: 'a', op: 'collapse', expectedHash: g.contentHash });
        expect(closed.collapsed).toBe(true);
        await page.locator('.outliner-node[data-id="a"] .outliner-bullet').click();
        expect(norm(readJson(opened.out), NODE_IDS)).toEqual(norm(await screenSaved(page), NODE_IDS));
        // 子の無いノード（画面にも ▶ が出ない）
        const g2 = await ok('fractal_get', { path: opened.out });
        const e = await fail('fractal_modify', { note: opened.out, target: 'b', op: 'collapse', expectedHash: g2.contentHash });
        expect(e.code).toBe('INVALID');
        expect(hashOf(opened.out)).toBe(g2.contentHash);
    });

    test('MRP-AC-1 indent = Tab（前の兄弟の子の末尾へ・前の兄弟を開く）/ outdent = Shift+Tab（後ろの兄弟を自分の子に）', async ({ page }) => {
        // indent: b を a の子の末尾へ — 折りたたんでいた a が開く
        const ind = await viaModify(nodeData(), { op: 'indent', target: 'b' });
        expect(ind.res).toMatchObject({ parentId: 'a', index: 3 });
        await bootScreen(page, nodeData());
        await focusAt(page, 'b', 'end');
        await page.keyboard.press('Tab');
        expect(norm(ind.saved, NODE_IDS)).toEqual(norm(await screenSaved(page), NODE_IDS));
        expect(ind.saved.nodes.a.collapsed).toBe(false);
        // outdent: a1 を a の直後へ — 後ろの兄弟 a2・a3 が a1 の子に（a は開いておく）
        const data = nodeData();
        data.nodes.a.collapsed = false;
        const out = await viaModify(data, { op: 'outdent', target: 'one' });
        expect(out.res).toMatchObject({ parentId: null, index: 1, adoptedChildren: ['a2', 'a3'] });
        await bootScreen(page, data);
        await focusAt(page, 'a1', 'end');
        await page.keyboard.press('Shift+Tab');
        expect(norm(out.saved, NODE_IDS)).toEqual(norm(await screenSaved(page), NODE_IDS));
        expect(out.saved.nodes.a1.children).toEqual(['a2', 'a3']);
        // ルートのノード・前の兄弟の無いノードは INVALID（画面でも動かない）
        const g = await ok('fractal_get', { path: out.out });
        expect((await fail('fractal_modify', { note: out.out, target: 'a', op: 'outdent', expectedHash: g.contentHash })).code).toBe('INVALID');
        expect((await fail('fractal_modify', { note: out.out, target: 'a', op: 'indent', expectedHash: g.contentHash })).code).toBe('INVALID');
    });

    test('MRP-AC-1 remove-image = 画像を選んで Delete / move-image = 画像の D&D（正典 removeImage / moveImage）', async ({ page }) => {
        const rm = await viaModify(nodeData(), { op: 'remove-image', target: 'pictures', index: 1 });
        expect(rm.res.images).toHaveLength(2);
        await bootScreen(page, nodeData());
        await page.locator('.outliner-images[data-node-id="e"] .outliner-image-thumb').nth(1).click();
        await page.keyboard.press('Delete');
        expect(norm(rm.saved, NODE_IDS)).toEqual(norm(await screenSaved(page), NODE_IDS));
        // 先頭の画像を末尾へ（画面は最後の画像の右に落とす）
        const mv = await viaModify(nodeData(), { op: 'move-image', target: 'e', index: 0, to: 2 });
        await bootScreen(page, nodeData());
        await countCalls(page, { proto: ['moveImage'] });
        await page.evaluate(() => {
            const box = document.querySelector('.outliner-images[data-node-id="e"]') as HTMLElement;
            const imgs = box.querySelectorAll('.outliner-image-thumb');
            const last = (imgs[imgs.length - 1] as HTMLElement).getBoundingClientRect();
            const dt = new DataTransfer();
            imgs[0].dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: dt }));
            const at = { clientX: last.right + 4, clientY: last.top + last.height / 2 };
            box.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt, ...at }));
            box.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt, ...at }));
        });
        expect(norm(mv.saved, NODE_IDS)).toEqual(norm(await screenSaved(page), NODE_IDS));
        expect((await calls(page))['model.moveImage']).toBe(1);
        expect(mv.saved.nodes.e.images[2]).toBe(nodeData().nodes.e.images[0]);
    });

    test('MRP-AC-1 remove-file = 右クリックの Remove File（正典 removeFile — 文字は残る）。孤児になった添付は MCP がゴミ箱へ', async ({ page }) => {
        const mcp = await viaModify(nodeData(), { op: 'remove-file', target: 'd' }, nodeFiles());
        expect(mcp.res.removedFilePath).toBe('files/doc.pdf');
        expect(mcp.res.trashed).toEqual([path.join(mcp.dir, 'files', 'doc.pdf')]);
        expect(fs.existsSync(path.join(mcp.dir, 'files', 'doc.pdf'))).toBe(false);
        await bootScreen(page, nodeData());
        await countCalls(page, { proto: ['removeFile'] });
        await contextMenu(page, 'd', 'Remove File');
        expect(norm(mcp.saved, NODE_IDS)).toEqual(norm(await screenSaved(page), NODE_IDS));
        expect((await calls(page))['model.removeFile']).toBe(1);
    });

    test('MRP-AC-1 remove-canvas = 右クリックの Remove Canvas（正典 removeCanvas — ノードから外す）。孤児になったキャンバスは MCP がゴミ箱へ', async ({ page }) => {
        const mcp = await viaModify(nodeData(), { op: 'remove-canvas', target: 'board' }, nodeFiles());
        expect(mcp.res.canvasId).toBe('cv1');
        expect(mcp.res.trashed).toEqual([path.join(mcp.dir, 'cv1.canvas')]);
        await bootScreen(page, nodeData());
        await contextMenu(page, 'f', 'Remove Canvas');
        expect(norm(mcp.saved, NODE_IDS)).toEqual(norm(await screenSaved(page), NODE_IDS));
        expect('canvasId' in mcp.saved.nodes.f).toBe(false);
    });

    test('MRP-AC-1 split = 文中の Enter（正典 splitNode — 後半で直後の兄弟・開いている子は新しい兄弟へ・タスクの続き・「- [ ] 」はタスクに）', async ({ page }) => {
        const cases: Array<{ data: () => any; target: string; offset: number; kind: string }> = [
            { data: nodeData, target: 'b', offset: 5, kind: 'split' },          // 「Bravo」|「 beta」
            { data: nodeData, target: 'b', offset: 0, kind: 'before' },         // 先頭 = 前に空のノード
            { data: () => { const d = nodeData(); d.nodes.a.collapsed = false; return d; }, target: 'a', offset: 2, kind: 'split' },   // 開いている子は新しい兄弟へ
            { data: nodeData, target: 'g', offset: 4, kind: 'split' },          // checkbox のあるノード → 新しいノードも未完了の checkbox
            { data: () => { const d = nodeData(); d.nodes.c.text = '- [x] done item'; return d; }, target: 'c', offset: 8, kind: 'task' },
        ];
        for (const cs of cases) {
            const mcp = await viaModify(cs.data(), { op: 'split', target: cs.target, offset: cs.offset });
            expect(mcp.res.kind, `${cs.target}@${cs.offset}`).toBe(cs.kind);
            await bootScreen(page, cs.data());
            await countCalls(page, { proto: ['splitNode'] });
            await focusAt(page, cs.target, cs.offset);
            await page.keyboard.press('Enter');
            expect(norm(mcp.saved, NODE_IDS), `${cs.target}@${cs.offset}`).toEqual(norm(await screenSaved(page), NODE_IDS));
            expect((await calls(page))['model.splitNode'], `${cs.target}@${cs.offset}`).toBe(1);
        }
        // 文字の範囲の外・絵文字の途中は INVALID（何も書かない）
        const { out } = mkNote('split-bad', (() => { const d = nodeData(); d.nodes.b.text = 'a😀b'; return d; })());
        const g = await ok('fractal_get', { path: out });
        expect((await fail('fractal_modify', { note: out, target: 'b', op: 'split', offset: 99, expectedHash: g.contentHash })).code).toBe('INVALID');
        expect((await fail('fractal_modify', { note: out, target: 'b', op: 'split', offset: 2, expectedHash: g.contentHash })).code).toBe('INVALID');
        expect(hashOf(out)).toBe(g.contentHash);
    });

    test('MRP-AC-1 merge = 行頭の Backspace（正典 mergeWithPrevious — 前のノードの後ろへ文字・子を移す / 空なら消す / 空で子があれば子を上げる）', async ({ page }) => {
        const cases: Array<{ data: () => any; target: string; kind: string; backspaces: number }> = [
            { data: nodeData, target: 'c', kind: 'merged', backspaces: 1 },     // Bravo beta + Charlie
            { data: () => { const d = nodeData(); d.nodes.c.text = ''; return d; }, target: 'c', kind: 'removed', backspaces: 1 },
            { data: () => { const d = nodeData(); d.nodes.a.text = ''; d.nodes.a.collapsed = false; d.rootIds = ['b', 'a', 'c', 'd', 'e', 'f', 'g']; return d; }, target: 'a', kind: 'promoted', backspaces: 1 },
            { data: () => { const d = nodeData(); d.nodes.a.collapsed = false; d.nodes.c.children = ['c1']; d.nodes.c1 = N('c1', 'c', [], 'c child'); return d; }, target: 'c', kind: 'merged', backspaces: 1 },
            // checkbox のあるノード: 画面は 1 回目の Backspace で checkbox を外し、2 回目で結合 — MCP の merge は結合まで
            { data: nodeData, target: 'g', kind: 'merged', backspaces: 2 },
        ];
        for (const cs of cases) {
            const mcp = await viaModify(cs.data(), { op: 'merge', target: cs.target });
            expect(mcp.res.kind, cs.target).toBe(cs.kind);
            await bootScreen(page, cs.data());
            await countCalls(page, { proto: ['mergeWithPrevious'] });
            await focusAt(page, cs.target, 'start');
            for (let i = 0; i < cs.backspaces; i++) {
                await page.keyboard.press('Backspace');
                if (i + 1 < cs.backspaces) { await focusAt(page, cs.target, 'start'); }
            }
            const known = [...NODE_IDS, 'c1'];
            expect(norm(mcp.saved, known), cs.target).toEqual(norm(await screenSaved(page), known));
            expect((await calls(page))['model.mergeWithPrevious'], cs.target).toBe(1);
        }
        // 先頭のノードは前が無い（画面の Backspace はそこでは消すだけ — merge は断る）
        const { out } = mkNote('merge-first', nodeData());
        const g = await ok('fractal_get', { path: out });
        expect((await fail('fractal_modify', { note: out, target: 'a', op: 'merge', expectedHash: g.contentHash })).code).toBe('INVALID');
    });

    test('MRP-AC-1 duplicate = 右クリックの Duplicate（正典 subtreePasteNodes → pasteNodes — 子孫ごと直後に・Gantt の依存関係も新しい id へ）', async ({ page }) => {
        const data = nodeData();
        data.nodes.a.collapsed = false;
        data.nodes.a2.gantt = { deps: ['a1'] };   // 写した中どうしの依存関係は写しの id へ
        data.nodes.a1.subtext = '写らない';
        const mcp = await viaModify(data, { op: 'duplicate', target: 'a' });
        expect(mcp.res.nodeIds).toHaveLength(4);
        await bootScreen(page, data);
        await countCalls(page, { proto: ['subtreePasteNodes', 'pasteNodes'] });
        await contextMenu(page, 'a', /^Duplicate/);
        expect(norm(mcp.saved, NODE_IDS)).toEqual(norm(await screenSaved(page), NODE_IDS));
        const cs = await calls(page);
        expect(cs['model.subtreePasteNodes']).toBe(1);
        expect(cs['model.pasteNodes']).toBe(1);
        const copyA2 = mcp.saved.nodes[mcp.res.idMap.a2];
        expect(copyA2.gantt).toEqual({ deps: [mcp.res.idMap.a1] });
        expect(mcp.saved.nodes[mcp.res.idMap.a1].subtext).toBe('');
        expect(mcp.saved.rootIds.indexOf(mcp.res.nodeId)).toBe(1);   // 元の直後
    });

    test('MRP-AC-1 paste = 外のアプリの文字の貼り付け（正典 takePasteTarget → pasteNodes — 行ごと・段・バレットを外す・URL はリンク・空のノードは置き換え）', async ({ page }) => {
        const text = '- 予算\n  - 来期 https://example.com/plan\n\n- 人員\n\t- 採用';
        const data = nodeData();
        data.nodes.c.text = '';   // 空のノードに貼る = 置き換え
        const mcp = await viaModify(data, { op: 'paste', target: 'c', text });
        expect(mcp.res.replacedNodeId).toBe('c');
        expect(mcp.res.nodeIds).toHaveLength(4);
        await bootScreen(page, data);
        await countCalls(page, { proto: ['takePasteTarget', 'pasteNodes'] });
        await focusAt(page, 'c', 'start');
        await page.evaluate((t) => {
            const el = document.querySelector('.outliner-node[data-id="c"] .outliner-text') as HTMLElement;
            const dt = new DataTransfer();
            dt.setData('text/plain', t);
            const ev = new ClipboardEvent('paste', { bubbles: true, cancelable: true });
            Object.defineProperty(ev, 'clipboardData', { value: dt });
            el.dispatchEvent(ev);
        }, text);
        expect(norm(mcp.saved, NODE_IDS)).toEqual(norm(await screenSaved(page), NODE_IDS));
        const cs = await calls(page);
        expect(cs['model.takePasteTarget']).toBe(1);
        expect(cs['model.pasteNodes']).toBe(1);
        const child = mcp.saved.nodes[mcp.saved.nodes[mcp.res.nodeIds[0]].children[0]];
        expect(child.text).toBe('来期 [https://example.com/plan](https://example.com/plan)');
        // 文字のあるノードへは直後の兄弟として（置き換えない）
        const after = await viaModify(nodeData(), { op: 'paste', target: 'b', text: 'x\ny' });
        expect(after.res.replacedNodeId).toBeUndefined();
        expect(after.saved.rootIds.slice(0, 4)).toEqual(['a', 'b', after.res.nodeIds[0], after.res.nodeIds[1]]);
    });
});

// ═══════════════════════════════ MRP-AC-1 .out の設定（fractal_outliner） ═══════════════════════════════

function taskData(): any {
    return {
        version: 1, title: 'Tasks', rootIds: ['t1', 't2', 't3'],
        nodes: {
            t1: N('t1', null, ['t1a'], 'Write report #work'), t1a: N('t1a', 't1', [], 'outline', { checked: true }),
            t2: N('t2', null, [], 'Review @alice', { checked: true }),
            t3: N('t3', null, [], 'Plan trip #home'),
        },
    };
}
const TASK_IDS = ['t1', 't1a', 't2', 't3'];

test.describe('MRP-AC-1 fractal_outliner の設定は、本物の画面で同じ操作をしたのと同じ中身', () => {
    // 落ちることの確かめ方（2026-12-16 に外して回した）: outliner.js の toggleTaskFilter・ピン留めのダイアログの Add を切り出す前の形に戻す、
    // enableTaskModeWithScope を正典の写しを呼ぶ形にする → 「画面がその正典を呼ぶ」の数が 0 で落ちる。tools-outliner.ts の task-mode を
    // model.taskMode = true だけにする → checkbox が付かず中身の比べが落ちる

    test('MRP-AC-1 task-mode ON（top / all）・OFF = タスクモードのボタン → 範囲のポップアップ（正典 enableTaskMode / disableTaskMode）', async ({ page }) => {
        for (const scope of ['top', 'all'] as const) {
            const on = await viaOutliner(taskData(), [{ op: 'task-mode', on: true, scope }]);
            expect(on.res.results[0]).toMatchObject({ taskMode: true, taskScope: scope, taskFilter: 'active' });
            await bootScreen(page, taskData());
            await countCalls(page, { proto: ['enableTaskMode', 'disableTaskMode'] });
            await page.locator('.outliner-task-mode-toggle-btn').click();
            await page.locator(`.outliner-task-scope-dialog .outliner-task-scope-${scope}`).click();
            await page.waitForTimeout(80);
            expect(norm(on.saved, TASK_IDS), scope).toEqual(norm(await screenSaved(page), TASK_IDS));
            expect((await calls(page))['model.enableTaskMode']).toBe(1);
            // OFF（範囲の checkbox を外す — top は手で付けた子の checkbox を残す）
            const g = await ok('fractal_get', { path: on.out });
            await ok('fractal_outliner', { note: on.out, expectedHash: g.contentHash, ops: [{ op: 'task-mode', on: false }] });
            await page.locator('.outliner-task-mode-toggle-btn').click();
            await page.waitForTimeout(80);
            expect(norm(readJson(on.out), TASK_IDS), `${scope} OFF`).toEqual(norm(await screenSaved(page), TASK_IDS));
            expect((await calls(page))['model.disableTaskMode']).toBe(1);
        }
        // 範囲を変えるのは OFF → ON（画面も ON のままでは範囲を変えられない — もう ON で別の範囲は INVALID: MRP-AC-7 の task-mode の 1 本）。
        // scope を省くと前の範囲（ポップアップの既定）
        const two = await viaOutliner(taskData(), [{ op: 'task-mode', on: true, scope: 'top' }, { op: 'task-mode', on: false }, { op: 'task-mode', on: true, scope: 'all' }]);
        expect(two.res.results[2]).toMatchObject({ taskMode: true, taskScope: 'all' });
        const def = await viaOutliner({ ...taskData(), taskScope: 'all' }, [{ op: 'task-mode', on: true }]);
        expect(def.res.results[0].taskScope).toBe('all');
    });

    test('MRP-AC-1 hide-completed = フィルタのボタン（正典 setTaskFilter）・search-focus = 検索の Tree / Focus・view-mode = 表示モードのボタン', async ({ page }) => {
        const hide = await viaOutliner(taskData(), [{ op: 'hide-completed', on: true }]);
        await bootScreen(page, taskData());
        await countCalls(page, { proto: ['setTaskFilter'] });
        await page.locator('.outliner-task-filter-toggle-btn').click();
        expect(norm(hide.saved, TASK_IDS)).toEqual(norm(await screenSaved(page), TASK_IDS));
        expect((await calls(page))['model.setTaskFilter']).toBe(1);
        // 検索のフォーカスモード（画面の保存はいつも true / false を書く）
        const focus = await viaOutliner(taskData(), [{ op: 'search-focus', on: true }]);
        expect(focus.saved.searchFocusMode).toBe(true);
        await bootScreenOnce(page, taskData());
        await page.locator('.outliner-search-mode-toggle').click();
        expect(norm(focus.saved, TASK_IDS)).toEqual(norm(await screenSaved(page), TASK_IDS));
        // 表示モード: MCP は viewMode を書くだけ（画面の後始末 — Database の Outline の列 — は開いた画面がする）。MCP が書いた .out を画面で
        // 開いて保存した中身 = 画面でボタンを押して切り替えて保存した中身
        // （ボタンは Outliner → Database → Mindmap と回るので、Mindmap は表示モードの切り替えの正典 setViewMode をじかに — ボタンで回すと途中の
        // Database の後始末で Outline の列が足される）
        for (const mode of ['database', 'mindmap'] as const) {
            const vm = await viaOutliner(taskData(), [{ op: 'view-mode', mode }]);
            expect(vm.saved.viewMode).toBe(mode);
            expect(vm.saved.columns, '後始末（Database の Outline の列）は MCP では足さない').toBeUndefined();
            await bootScreen(page, taskData());
            if (mode === 'database') { await page.locator('.outliner-view-toggle-btn').click(); }
            else { await page.evaluate((m) => { (window as any).Outliner.setViewMode(m); }, mode); }
            await page.waitForTimeout(150);
            const switched = await screenModel(page);
            await bootScreen(page, vm.saved);
            await page.waitForTimeout(150);
            expect(await page.evaluate(() => (window as any).Outliner.getViewMode()), mode).toBe(mode);
            expect(norm(await screenModel(page), TASK_IDS), mode).toEqual(norm(switched, TASK_IDS));
        }
    });

    test('MRP-AC-1 pin-tag / edit-pinned-tag / unpin-tag / move-pinned-tag = ピン留めのダイアログ・タグの右クリック（正典 PinnedTags）', async ({ page }) => {
        const ops = [
            { op: 'pin-tag', tag: 'urgent' },          // ダイアログの Add（# を付ける）
            { op: 'pin-tag', tag: '@alice' },          // タグの右クリック（@ のまま）
            { op: 'pin-tag', tag: '#later' },
            { op: 'edit-pinned-tag', tag: '#later', text: 'someday' },
            { op: 'move-pinned-tag', tag: '#someday', to: 0 },
            { op: 'unpin-tag', index: 1 },             // #urgent
        ];
        const mcp = await viaOutliner(taskData(), ops);
        expect(mcp.saved.pinnedTags).toEqual(['#someday', '@alice']);
        await bootScreenOnce(page, taskData());
        await countCalls(page, { pinned: ['add', 'addTag', 'edit', 'remove', 'move'] });
        const openDialog = async () => { await page.locator('.outliner-pinned-settings-btn').click(); await expect(page.locator('.pinned-tags-dialog')).toHaveCount(1); };
        const closeDialog = async () => { await page.locator('.pinned-tags-close').click(); await expect(page.locator('.pinned-tags-dialog')).toHaveCount(0); };
        await openDialog();
        await page.locator('.pinned-tag-add-input').fill('urgent');
        await page.locator('.pinned-tag-add-btn').click();
        await closeDialog();
        await page.locator('.outliner-node[data-id="t2"] .outliner-tag', { hasText: '@alice' }).click({ button: 'right' });
        await page.locator('.outliner-context-menu .outliner-context-menu-item', { hasText: /Add to Pinned Tags/ }).click();
        await openDialog();
        await page.locator('.pinned-tag-add-input').fill('#later');
        await page.locator('.pinned-tag-add-input').press('Enter');
        await page.locator('.pinned-tag-input').nth(2).fill('someday');
        await page.locator('.pinned-tag-input').nth(2).press('Enter');   // 欄の確定（change — 1 回だけ）
        // 3 行目（#someday）を 1 行目の上へ D&D
        await page.evaluate(() => {
            const rows = document.querySelectorAll('.pinned-tag-row');
            const dt = new DataTransfer();
            const r0 = (rows[0] as HTMLElement).getBoundingClientRect();
            rows[2].dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: dt }));
            rows[0].dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt, clientX: r0.left + 4, clientY: r0.top + 1 }));
        });
        await page.locator('.pinned-tag-delete').nth(1).click();
        await closeDialog();
        expect(norm(mcp.saved, TASK_IDS)).toEqual(norm(await screenSaved(page), TASK_IDS));
        const cs = await calls(page);
        for (const k of ['pinned.add', 'pinned.addTag', 'pinned.edit', 'pinned.remove', 'pinned.move']) { expect(cs[k], k).toBeGreaterThan(0); }
        // もうあるタグは足さない（画面の Add と同じ）・空の text は外す
        const again = await viaOutliner({ ...taskData(), pinnedTags: ['#x'] }, [{ op: 'pin-tag', tag: 'x' }, { op: 'edit-pinned-tag', index: 0, text: ' ' }]);
        expect(again.res.results[0]).toMatchObject({ added: false });
        expect('pinnedTags' in again.saved).toBe(false);   // 空の並びは書かない（画面の保存と同じ）
    });
});

// ═══════════════════════════════ MRP-AC-1 マインドマップ（fractal_outliner） ═══════════════════════════════

function mmData(): any {
    return {
        version: 1, title: 'Map', viewMode: 'mindmap', rootIds: ['m1', 'm2', 'm3'], ...FLAT,
        nodes: { m1: N('m1', null, ['m1a'], 'Idea A'), m1a: N('m1a', 'm1', [], 'detail'), m2: N('m2', null, [], 'Idea B'), m3: N('m3', null, [], 'Result') },
    };
}
const MM_IDS = ['m1', 'm1a', 'm2', 'm3'];
async function bootMindmap(page: Page, data: unknown): Promise<void> {
    await page.setViewportSize({ width: 1100, height: 760 });
    await bootScreen(page, data);
    await page.evaluate(() => { (window as any).Outliner.setViewMode('mindmap'); });
    await page.waitForTimeout(300);
}
const mmNode = (page: Page, id: string) => page.locator(`.mindmap-node[data-node-id="${id}"] .mindmap-node-box`).first();
async function mmMenu(page: Page, id: string, label: string | RegExp): Promise<void> {
    await mmNode(page, id).click({ button: 'right' });
    await page.locator('.mindmap-context-menu .mindmap-ctx-item', { hasText: label }).first().click();
    await page.waitForTimeout(150);
}

test.describe('MRP-AC-1 マインドマップは、本物の画面（Mindmap Mode）で同じ操作をしたのと同じ中身', () => {
    // 落ちることの確かめ方（2026-12-16 に外して回した）: mindmap-interactions.js の右クリックの色を切り出す前の形に戻す、Create Group を正典の
    // 写しを呼ぶ形にする → 「画面がその正典を呼ぶ」の数が 0 で落ちる。tools-outliner.ts の色の確かめを正典 NODE_FILLS でなく写した一覧（1 色
    // ずれたもの）にする → 画面の色を MCP が断って落ちる（NODE_FILLS そのものの順を替えても画面と MCP に同じく効くので落ちない — それで正しい）

    test('MRP-AC-1 mindmap-layout・node-style（色と形）= ツールバーのレイアウト・右クリックの色 / Shape（正典 setLayout / setNodeFill / setNodeShape）', async ({ page }) => {
        const mcp = await viaOutliner(mmData(), [
            { op: 'mindmap-layout', layout: 'balanced' },
            { op: 'node-style', nodes: ['Idea A'], fill: '#c2e8ff' },
            { op: 'node-style', nodes: ['m2'], shape: 'capsule' },
            { op: 'node-style', nodes: ['m3'], fill: '#d7f5c2' },
            { op: 'node-style', nodes: ['m3'], fill: null },
        ]);
        expect(mcp.saved.mindmap.layout).toBe('balanced');
        await bootMindmap(page, mmData());
        await countCalls(page, { mindmap: ['setLayout', 'setNodeFill', 'setNodeShape'] });
        await page.locator('.mindmap-toolbar .mindmap-tb-layout').selectOption('balanced');
        await page.waitForTimeout(200);
        const swatch = async (id: string, idx: number) => {
            await mmNode(page, id).click({ button: 'right' });
            await page.locator('.mindmap-context-menu .mindmap-ctx-swatch').nth(idx).click();
            await page.waitForTimeout(150);
        };
        await swatch('m1', 4);   // #c2e8ff
        await mmMenu(page, 'm2', 'Shape: capsule');
        await swatch('m3', 3);   // #d7f5c2
        await swatch('m3', 7);   // ×（消す）
        expect(norm(mcp.saved, MM_IDS)).toEqual(norm(await screenSaved(page), MM_IDS));
        const cs = await calls(page);
        expect(cs['mindmap.setLayout']).toBe(1);
        expect(cs['mindmap.setNodeFill']).toBe(3);
        expect(cs['mindmap.setNodeShape']).toBe(1);
        expect('mindmap' in mcp.saved.nodes.m3).toBe(false);   // 色を消して全部空 → 欄ごと消える（画面と同じ）
        // 画面の 7 色・4 つの形のほかは INVALID
        const { out } = mkNote('mm-bad', mmData());
        const g = await ok('fractal_get', { path: out });
        expect((await fail('fractal_outliner', { note: out, expectedHash: g.contentHash, ops: [{ op: 'node-style', nodes: ['m1'], fill: '#123456' }] })).code).toBe('INVALID');
    });

    test('MRP-AC-1 add-group / rename-group / remove-group・add-relation = 右クリックの Create Group・Rename Group…・Delete Group・Link A → B', async ({ page }) => {
        const mcp = await viaOutliner(mmData(), [
            { op: 'add-group', ref: 'g', nodes: ['Idea A'] },
            { op: 'rename-group', id: '$g', label: '候補' },
            { op: 'add-group', ref: 'h', nodes: ['m3'] },
            { op: 'remove-group', id: '$h' },
            { op: 'add-relation', ref: 'r', from: 'Idea B', to: 'Result' },
        ]);
        expect(mcp.res.refs.g).toMatch(/^g/);
        expect(mcp.saved.mindmap.groups).toEqual([{ id: mcp.res.refs.g, nodeIds: ['m1'], label: '候補', color: null }]);
        expect(mcp.saved.mindmap.relationships).toEqual([{ id: mcp.res.refs.r, fromNodeId: 'm2', toNodeId: 'm3', label: '', color: null }]);
        await bootMindmap(page, mmData());
        await countCalls(page, { mindmap: ['createGroup', 'updateGroup', 'removeGroup', 'createRelationship'] });
        await mmMenu(page, 'm1', /^Create Group/);
        // グループの枠を右クリック → Rename Group…（ダイアログ）
        const rightClickGroup = async () => {
            const pt = await page.evaluate(() => {
                const rect = document.querySelector('.mindmap-group-rect') as SVGRectElement;
                const r = rect.getBoundingClientRect();
                return { x: r.left + r.width / 2, y: r.top + 4 };
            });
            await page.mouse.click(pt.x, pt.y, { button: 'right' });
            await page.waitForTimeout(120);
        };
        await rightClickGroup();
        await page.locator('.mindmap-context-menu .mindmap-ctx-item', { hasText: 'Rename Group' }).click();
        await page.locator('.outliner-add-col-dialog .outliner-add-col-name').fill('候補');
        await page.locator('.outliner-add-col-dialog .outliner-add-col-name').press('Enter');
        await page.waitForTimeout(150);
        await mmMenu(page, 'm3', /^Create Group/);
        // 2 つ目のグループ（m3）を消す: 枠を右クリック → Delete Group
        const pt2 = await page.evaluate(() => {
            const rects = document.querySelectorAll('.mindmap-group-rect');
            const r = (rects[rects.length - 1] as SVGRectElement).getBoundingClientRect();
            return { x: r.left + r.width / 2, y: r.top + 4 };
        });
        await page.mouse.click(pt2.x, pt2.y, { button: 'right' });
        await page.locator('.mindmap-context-menu .mindmap-ctx-item', { hasText: 'Delete Group' }).click();
        await page.waitForTimeout(150);
        // 関係線: Idea B を選んで、Result を右クリック → Link m2 → m3
        await mmNode(page, 'm2').click();
        await page.waitForTimeout(100);
        await mmMenu(page, 'm3', /^Link /);
        expect(norm(mcp.saved, MM_IDS)).toEqual(norm(await screenSaved(page), MM_IDS));
        const cs = await calls(page);
        expect(cs['mindmap.createGroup']).toBe(2);
        expect(cs['mindmap.updateGroup']).toBe(1);
        expect(cs['mindmap.removeGroup']).toBe(1);
        expect(cs['mindmap.createRelationship']).toBe(1);
        // 関係線を消す（正典 removeRelationship）・同じノードどうしの線は断る
        const g = await ok('fractal_get', { path: mcp.out });
        const rm = await ok('fractal_outliner', { note: mcp.out, expectedHash: g.contentHash, ops: [{ op: 'remove-relation', id: mcp.res.refs.r }] });
        expect(rm.settings.mindmap.relationships).toEqual([]);
        expect((await fail('fractal_outliner', { note: mcp.out, expectedHash: rm.contentHash, ops: [{ op: 'add-relation', from: 'm1', to: 'm1' }] })).code).toBe('INVALID');
    });
});

// ═══════════════════════════════ MRP-AC-7 失敗・CONFLICT・strict・上限・fractal_get・説明 ═══════════════════════════════

test.describe('MRP-AC-7 書き込みの決まり（fractal_canvas と同じ）・fractal_get・説明', () => {
    // 落ちることの確かめ方（2026-12-16 に外して回した）: server.mjs の WRITE_TOOLS.add('fractal_outliner') を外す → strict の 1 本が落ちる。
    // ops の数の上限を outliner-schema.ts の .max と tools-outliner.ts の比べの両方から外す（片方だけなら残りが断る）→ 上限の 1 本が落ちる。
    // tools-read.ts の mindmapView / attachNodeMindmap を外す → fractal_get の 1 本が落ちる。SKILL.md を前に戻す → 説明の 1 本が落ちる

    test('MRP-AC-7 ops の 1 つが失敗したら何も書かない（.out・dailynotes.out・台帳も）・error.opIndex', async () => {
        const { dir, out } = mkNote('rollback', taskData());
        const g = await ok('fractal_get', { path: out });
        const noteHash = hashOf(path.join(dir, 'outline.note'));
        const e = await fail('fractal_outliner', { note: out, expectedHash: g.contentHash, ops: [
            { op: 'task-mode', on: true, scope: 'all' }, { op: 'pin-tag', tag: 'x' }, { op: 'archive-completed' },
            { op: 'add-group', nodes: ['無いノード'] },
        ] });
        expect(e.code).toBe('NOT_FOUND');
        expect(e.opIndex).toBe(3);
        expect(hashOf(out)).toBe(g.contentHash);
        expect(fs.existsSync(path.join(dir, 'dailynotes.out'))).toBe(false);
        expect(hashOf(path.join(dir, 'outline.note'))).toBe(noteHash);
        // fractal_modify の paste（mdSource の md から写す途中で秘密の置き場のファイルを指した）→ 写した画像も残さない
        const fake = fs.realpathSync(fs.mkdtempSync(path.join(tmpRoot, 'src-')));
        put(path.join(fake, 'images', 'p.png'), Buffer.from('89504e470d0a1a0a', 'hex'));
        put(path.join(fake, '.env'), 'SECRET=1');
        const md = path.join(fake, 'from.md');
        put(md, '# from\n\n![](images/p.png)\n\n[📎 .env](.env)\n');
        const e2 = await fail('fractal_modify', { note: out, target: 't3', op: 'paste', text: '![](images/p.png)\n[📎 .env](.env)', mdSource: md, expectedHash: g.contentHash });
        expect(e2.code).toBe('INVALID');
        expect(e2.reason).toBe('secret-path');
        expect(hashOf(out)).toBe(g.contentHash);
        expect(fs.existsSync(path.join(dir, 'images'))).toBe(false);
        expect(fs.existsSync(path.join(dir, 'files'))).toBe(false);
    });

    test('MRP-AC-7 古い contentHash は CONFLICT・dryRun は書かずに contentHash を返さない', async () => {
        const { out } = mkNote('conflict', taskData());
        const g = await ok('fractal_get', { path: out });
        await ok('fractal_modify', { note: out, target: 't3', op: 'set-subtext', text: 'x', expectedHash: g.contentHash });
        expect((await fail('fractal_outliner', { note: out, expectedHash: g.contentHash, ops: [{ op: 'hide-completed', on: true }] })).code).toBe('CONFLICT');
        expect((await fail('fractal_modify', { note: out, target: 't3', op: 'collapse', expectedHash: g.contentHash })).code).toBe('CONFLICT');
        const g2 = await ok('fractal_get', { path: out });
        const dry = await ok('fractal_outliner', { note: out, expectedHash: g2.contentHash, dryRun: true, ops: [{ op: 'task-mode', on: true }, { op: 'archive-completed' }] });
        expect(dry.dryRun).toBe(true);
        expect(dry.contentHash).toBeUndefined();
        expect(dry.results[1].archived).toBe(2);   // t1a（完了の子）と t2
        expect(dry.created.map((x: any) => path.basename(x.absPath))).toEqual(['dailynotes.out']);
        expect(hashOf(out)).toBe(g2.contentHash);
        const dryMod = await ok('fractal_modify', { note: out, target: 't1', op: 'duplicate', dryRun: true, expectedHash: g2.contentHash });
        expect(dryMod.dryRun).toBe(true);
        expect(hashOf(out)).toBe(g2.contentHash);
    });

    test('MRP-AC-7 一番上の欄・op の欄も strict・ほかの op の欄は INVALID・上限・ref', async () => {
        const { out } = mkNote('strict', taskData());
        const g = await ok('fractal_get', { path: out });
        // 綴りの違う一番上の欄（dryrun）・op の知らない欄（color）は zod が断る — 何も書かない
        await fail('fractal_outliner', { note: out, expectedHash: g.contentHash, dryrun: true, ops: [{ op: 'hide-completed', on: true }] });
        await fail('fractal_outliner', { note: out, expectedHash: g.contentHash, ops: [{ op: 'pin-tag', tag: 'x', color: 'red' }] });
        await fail('fractal_modify', { note: out, target: 't1', op: 'collapse', expected_hash: g.contentHash });
        // fractal_modify の op の欄の取り違え（merge に offset）
        const e = await fail('fractal_modify', { note: out, target: 't3', op: 'merge', offset: 2, expectedHash: g.contentHash });
        expect(e.code).toBe('INVALID');
        expect(e.message).toContain('offset');
        // 上限: ops 1001・文字の欄 1001 字・サブテキスト 10 万 1 字・貼る文字 100 万 1 字
        await fail('fractal_outliner', { note: out, expectedHash: g.contentHash, ops: Array.from({ length: 1001 }, () => ({ op: 'hide-completed', on: true })) });
        expect((await fail('fractal_outliner', { note: out, expectedHash: g.contentHash, ops: [{ op: 'pin-tag', tag: 'x'.repeat(1001) }] })).code).toBe('INVALID');
        expect((await fail('fractal_modify', { note: out, target: 't3', op: 'set-subtext', text: 'x'.repeat(100_001), expectedHash: g.contentHash })).code).toBe('INVALID');
        expect((await fail('fractal_modify', { note: out, target: 't3', op: 'paste', text: 'x'.repeat(1_000_001), expectedHash: g.contentHash })).code).toBe('INVALID');
        // ref: 2 回は断る・"__proto__" も名前として使える
        expect((await fail('fractal_outliner', { note: out, expectedHash: g.contentHash, ops: [{ op: 'add-group', ref: 'a', nodes: ['t1'] }, { op: 'add-group', ref: 'a', nodes: ['t2'] }] })).code).toBe('INVALID');
        const r = await ok('fractal_outliner', { note: out, expectedHash: g.contentHash, ops: [{ op: 'add-group', ref: '__proto__', nodes: ['t1'] }, { op: 'rename-group', id: '$__proto__', label: 'P' }] });
        expect(Object.keys(r.refs)).toEqual(['__proto__']);
        expect(readJson(out).mindmap.groups[0].label).toBe('P');
        expect(hashOf(out)).toBe(r.contentHash);
    });

    test('MRP-AC-7 fractal_get の .out がマインドマップの設定と node.mindmap を返す（画面が読む値 — 既定も埋める）', async () => {
        const data = mmData();
        data.mindmap = { layout: 'left', groups: [{ id: 'g1', nodeIds: ['m1'], label: 'L', color: null }] };
        data.nodes.m2.mindmap = { fill: '#ffd1d1', stroke: null, shape: 'none', x: null, y: null };
        const { out } = mkNote('get', data);
        const g = await ok('fractal_get', { path: out });
        expect(g.mindmap).toEqual({ layout: 'left', linkStyle: 'curved', linkColor: null, linkWidth: 2, siblingSpacing: 16, levelSpacing: 80, groups: [{ id: 'g1', nodeIds: ['m1'], label: 'L', color: null }], relationships: [] });
        const m2 = g.nodes.find((n: any) => n.id === 'm2');
        expect(m2.mindmap).toEqual({ fill: '#ffd1d1', shape: 'none' });
        expect(g.nodes.find((n: any) => n.id === 'm1').mindmap).toBeUndefined();
        expect(g.taskMode).toBe(false);
    });

    // 見直し 2（2026-12-16）: もう ON のときに違う範囲の task-mode は、前は中で OFF → ON をまとめてして完了の印を消していた（top → all で完了
    // だったルートが未完了に・all → top で全部の完了が消えた）。落ちることの確かめ方（2026-12-16 に外して回した）: tools-outliner.ts の
    // 「もう ON で違う範囲は INVALID」を前の OFF → ON に戻す → 落ちる
    test('MRP-AC-7 task-mode: もう ON のときに違う範囲は INVALID（先に on:false）— 何も書かず、完了の印は消えない。説明にもある', async () => {
        const T = (id: string, parentId: string | null, children: string[], text: string, checked: boolean) => N(id, parentId, children, text, { checked });
        const data = (scope: 'top' | 'all') => ({
            version: 1, title: 'Tasks', rootIds: ['a', 'b'], taskMode: true, taskScope: scope, taskFilter: 'all',
            nodes: { a: T('a', null, ['a1', 'a2'], 'プロジェクト', false), a1: T('a1', 'a', [], '済んだ子 1', true), a2: T('a2', 'a', [], '済んだ子 2', true), b: T('b', null, [], '済んだ親', true) },
        });
        const checks = (d: any) => ['a', 'a1', 'a2', 'b'].map((id) => d.nodes[id].checked);
        for (const [from, to] of [['all', 'top'], ['top', 'all']] as const) {
            const { out } = mkNote(`rescope-${from}`, data(from));
            const g = await ok('fractal_get', { path: out });
            const e = await fail('fractal_outliner', { note: out, expectedHash: g.contentHash, ops: [{ op: 'task-mode', on: true, scope: to }] });
            expect(e.code, `${from} → ${to}`).toBe('INVALID');
            expect(e.message, `${from} → ${to}`).toContain('先に on:false');
            expect(hashOf(out), `${from} → ${to}: 何も書かない`).toBe(g.contentHash);
            expect(checks(readJson(out)), `${from} → ${to}: 完了の印はそのまま`).toEqual([false, true, true, true]);
            // 同じ範囲（scope を省く = 今の範囲）は何もしない
            const same = await ok('fractal_outliner', { note: out, expectedHash: g.contentHash, ops: [{ op: 'task-mode', on: true }] });
            expect(same.results[0].note).toContain('もうタスクモード');
            expect(checks(readJson(out))).toEqual([false, true, true, true]);
            // はっきり OFF → ON は通る（画面の OFF → ON と同じ — OFF が今の範囲の checkbox を外す）
            const g2 = await ok('fractal_get', { path: out });
            const re = await ok('fractal_outliner', { note: out, expectedHash: g2.contentHash, ops: [{ op: 'task-mode', on: false }, { op: 'task-mode', on: true, scope: to }] });
            expect(re.results[1]).toMatchObject({ taskMode: true, taskScope: to });
        }
        const ol = (await c.request('tools/list')).result.tools.find((t: any) => t.name === 'fractal_outliner');
        expect(ol.description).toContain('先に on:false');
        const ref = fs.readFileSync(path.join(ROOT, 'agent-capability', 'plugin', 'skills', 'fractal', 'references', 'outliner.md'), 'utf8');
        expect(ref).toContain('先に on:false');
    });

    // 見直し 3（2026-12-16）: 前は文字が空のページのノードへの paste（置き換え）・実体を持つノードの merge で、外れた page md を本文ごと
    // ゴミ箱へ移していた（画面は残して Clean Unused Files に任せる）。落ちることの確かめ方（2026-12-16 に外して回した）: tools-modify-ops.ts の
    // refuseIfOwnsAssets を外す（前の releaseNode に戻す）→ 落ちる
    test('MRP-AC-7 paste の置き換え・merge は、ページ・画像・添付・キャンバスを持つノードでは断る（何も書かず、ゴミ箱へも移さない）。説明にもある', async () => {
        const pid = '11111111-2222-4333-8444-555555555555';
        const data = {
            version: 1, title: 'Plan', rootIds: ['a', 'p', 'im', 'f', 'cv', 'x'], ...FLAT,
            nodes: {
                a: N('a', null, [], 'A'),
                p: N('p', null, [], '', { isPage: true, pageId: pid }),
                im: N('im', null, [], '', { images: ['images/pic.png'] }),
                f: N('f', null, [], 'doc.pdf', { filePath: 'files/doc.pdf' }),
                cv: N('cv', null, [], '', { canvasId: 'cv1' }),
                x: N('x', null, [], ''),
            },
        };
        const { dir, out } = mkNote('assets', data, {
            [`${pid}.md`]: '# \n\n長い本文（ユーザーが書いたページの中身）\n',
            'images/pic.png': Buffer.from('89504e470d0a1a0a', 'hex'),
            'files/doc.pdf': '%PDF-1.4 x',
            'cv1.canvas': JSON.stringify({ version: 1, id: 'cv1', title: 'board', attachment: true, items: [], edges: [] }),
        });
        const assets = () => [`${pid}.md`, 'images/pic.png', 'files/doc.pdf', 'cv1.canvas'].map((r) => fs.existsSync(path.join(dir, r)));
        const g = await ok('fractal_get', { path: out });
        const cases: Array<[string, string, string]> = [
            ['paste', 'p', 'ページ'], ['paste', 'im', '画像'], ['paste', 'cv', 'キャンバス'],
            ['merge', 'p', 'ページ'], ['merge', 'f', '添付'], ['merge', 'cv', 'キャンバス'],
        ];
        for (const [op, target, kind] of cases) {
            const e = await fail('fractal_modify', { note: out, target, op, ...(op === 'paste' ? { text: '- x\n- y' } : {}), expectedHash: g.contentHash });
            expect(e.code, `${op} ${target}`).toBe('INVALID');
            expect(String(e.owns), `${op} ${target}`).toContain(kind);
            expect(e.message, `${op} ${target}`).toContain('delete');
            expect(hashOf(out), `${op} ${target}: 何も書かない`).toBe(g.contentHash);
        }
        expect(assets(), '実体はどれも残る（ゴミ箱へ移さない）').toEqual([true, true, true, true]);
        // 実体の無い空のノードは今までどおり置き換える・文字のある添付のノードへは直後に貼る（置き換えない）
        const r1 = await ok('fractal_modify', { note: out, target: 'x', op: 'paste', text: '- x', expectedHash: g.contentHash });
        expect(r1.replacedNodeId).toBe('x');
        const r2 = await ok('fractal_modify', { note: out, target: 'f', op: 'paste', text: '- y', expectedHash: r1.contentHash });
        expect(r2.replacedNodeId).toBeUndefined();
        expect(readJson(out).nodes.f.filePath).toBe('files/doc.pdf');
        expect(assets()).toEqual([true, true, true, true]);
        const mod = (await c.request('tools/list')).result.tools.find((t: any) => t.name === 'fractal_modify');
        expect(mod.description).toContain('merge と、空のノードを置き換える paste は');
        const ref = fs.readFileSync(path.join(ROOT, 'agent-capability', 'plugin', 'skills', 'fractal', 'references', 'outliner.md'), 'utf8');
        expect(ref).toContain('`merge` と、空のノードを置き換える `paste` は');
    });

    test('MRP-AC-7 説明: tool の説明・SKILL.md・structure.md・references/outliner.md に新しい op と例があり、「次回に回した」が残らない', async () => {
        const list = await c.request('tools/list');
        const tools: any[] = list.result.tools;
        const ol = tools.find((t) => t.name === 'fractal_outliner');
        expect(ol, 'fractal_outliner が tools/list に無い').toBeTruthy();
        const OL_OPS = ['view-mode', 'task-mode', 'hide-completed', 'archive-completed', 'pin-tag', 'edit-pinned-tag', 'unpin-tag', 'move-pinned-tag', 'search-focus', 'mindmap-layout', 'node-style', 'add-group', 'rename-group', 'remove-group', 'add-relation', 'remove-relation'];
        const MOD_OPS = ['set-subtext', 'collapse', 'expand', 'indent', 'outdent', 'remove-image', 'move-image', 'remove-file', 'duplicate', 'split', 'merge', 'remove-canvas', 'paste'];
        for (const op of OL_OPS) { expect(ol.description, op).toContain(op); }
        expect(ol.description).toContain('例');
        const mod = tools.find((t) => t.name === 'fractal_modify');
        expect(mod.inputSchema.properties.op.enum).toEqual(expect.arrayContaining(MOD_OPS));
        for (const op of MOD_OPS) { expect(mod.description, op).toContain(op); }
        const skillDir = path.join(ROOT, 'agent-capability', 'plugin', 'skills', 'fractal');
        const skill = fs.readFileSync(path.join(skillDir, 'SKILL.md'), 'utf8');
        const structure = fs.readFileSync(path.join(skillDir, 'references', 'structure.md'), 'utf8');
        const ref = fs.readFileSync(path.join(skillDir, 'references', 'outliner.md'), 'utf8');
        expect(skill).toContain('fractal_outliner');
        expect(skill).toContain('references/outliner.md');
        expect(structure).toContain('fractal_outliner');
        for (const op of [...OL_OPS, ...MOD_OPS]) { expect(ref, op).toContain(`\`${op}\``); }
        expect(ref).toContain('## 例');
        for (const doc of [skill, structure, ref, ol.description, mod.description]) {
            expect(doc).not.toMatch(/次回に回/);
        }
    });
});
