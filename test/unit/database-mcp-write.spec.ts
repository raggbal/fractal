/**
 * database-mcp-write.spec.ts — MCP で Database・ガントチャート・DB リンクを書く（spec 20261215-2351-mcp-database-gantt / ADR-0022 — fractal_database）
 *
 * - MDB-AC-1: 列・セル・選択肢の op が、本物の画面（test/html/standalone-outliner.html — outliner.js / outliner-model.js そのもの）で同じ操作
 *   （列のメニューの「右に挿入」「左に挿入」・Rename・境目のドラッグ・見出しの D&D・Remove column・セルに打つ・日付を打つ・一覧の「+ Create」・🗑・
 *   Delete）をして保存された中身と同じ（列の id の形・幅・並び・選択肢の色の順・日付の形）。画面がその正典（OutlinerModel.DatabaseCore）を
 *   呼ぶことを数える。画面と同じ決まり（outline の列・消せない列・日付の読み方・選択肢の名前の比べ方・同じ名前の列）
 * - MDB-AC-2: ガントの op（出す・目盛り・使う列・バーを動かす / 伸ばす・後ろを押す・依存をつなぐ / 外す・独立にする・親に合わせる・枠を広げる・
 *   子に合わせる・日付を消す・担当）が、本物の画面のバーのドラッグ・右クリックのメニュー・⚠・ボタン・「使う列」・担当者のセルと同じ中身。
 *   画面がその正典（OutlinerGantt.ops）を呼ぶことを数える。依存の輪・親と子は断る・ガントの欄の列は消せない
 * - MDB-AC-3: DB リンクの op（列を作る・つなぐ・外す・列を消す）が、本物の画面 + 本物の host（standalone-notes.html と handleNotesMessage +
 *   NotesFileManager — outliner-db-relations.spec.ts と同じ往復）で同じ操作をした 2 つの .out と outline.relations と同じ。自分自身・相手が無い・
 *   別の note・古い形の列・相手の無い列・壊れた outline.relations。書いたあとの doctor が新しい問題を出さない
 * - MDB-AC-4: fractal_get の .out が画面に出るもの（列・セルの値（表に出ている値 — 自動の親の日付・消した選択肢は出さない）・表示の設定・
 *   ガントの設定・依存関係 / 自動の印・DB リンク）を返す。値は本物の画面の表と比べる。MCP が gantt を消したときに元の gantt が残らない
 *   （outdoc.ts の MODEL_OWNED）
 * - MDB-AC-6: ops の 1 つが失敗したら何も書かない（DB リンクの 3 つのファイルも）・古い contentHash は CONFLICT・一番上と op の欄も strict・
 *   上限・dryRun は contentHash を返さない・"__proto__" の ref
 * - MDB-AC-7: plugin の説明（SKILL.md・references・server の説明文）に fractal_database の op と例があり、「MCP からも書かない」「付け外しできません」が残らない
 *
 * 2026-12-16 の見直し（下の「2026-12-16 review」の describe）: 選択肢の列への文字の値は画面の貼り付けと同じく区切る・本文が Object.prototype の
 * 名前のノード・名前が "$" で始まる列 / 選択肢（"$$"）・Date & Time の列の時刻・依存だけで足す列・割り当てていない列の fractal_get・初めて作った
 * outline.relations は created・match は DB リンクの相手にも・説明。直しを 1 つずつ外すとそれぞれの 1 本が落ちることを確かめた
 *
 * bundle（agent-capability/plugin/server/server.mjs = npm run compile / node agent-capability/server-src/build.mjs）を子プロセスで起動し、改行区切りの
 * JSON-RPC で話す（canvas-mcp-write.spec.ts と同じ — 本物の bundle を通す）。画面と比べるときは、同じ中身の .out を MCP で書いた結果と、画面で
 * 操作して保存された中身（Outliner.getModel().serialize() / host が書いたファイル）を、新しい id（列・選択肢・つながり）だけ名前に置き換えて比べる。
 */
import { test, expect, Page } from '@playwright/test';
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { McpTestClient, MCP_SERVER } from '../utils/mcp-client';
import { webviewMessages as JA } from '../../src/i18n/locales/ja';

const ROOT = path.resolve(__dirname, '../..');
const TODAY = new Date('2026-12-09T09:00:00');

let tmpRoot: string;
let trashDir: string;
test.beforeAll(() => {
    tmpRoot = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'db-mcw-')));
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

/** note（outline.note）に .out を並べる（ツリーの項目 = ファイルの id・題）。id → 絶対パス */
function mkNote(name: string, outs: Record<string, any>): { dir: string; paths: Record<string, string> } {
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(tmpRoot, name + '-')));
    const items: Record<string, unknown> = {};
    const paths: Record<string, string> = {};
    for (const [id, data] of Object.entries(outs)) {
        const p = path.join(dir, `${id}.out`);
        put(p, JSON.stringify(data, null, 2));
        items[id] = { type: 'file', id, title: data.title };
        paths[id] = p;
    }
    put(path.join(dir, 'outline.note'), JSON.stringify({ version: 1, noteTitle: name, rootIds: Object.keys(outs), items }, null, 2));
    return { dir, paths };
}

/** 同じ中身の .out を新しい note に置いて fractal_database で ops を当てる。書いた .out と返り値 */
async function viaMcp(data: any, ops: any[], name = 'db'): Promise<{ saved: any; res: any; p: string; dir: string }> {
    const { dir, paths } = mkNote(name, { [name]: data });
    const p = paths[name];
    const g = await ok('fractal_get', { path: p });
    const res = await ok('fractal_database', { path: p, expectedHash: g.contentHash, ops });
    return { saved: readJson(p), res, p, dir };
}

/**
 * 比べる形: 列（前からある id はそのまま・新しい id は `new:名前` — 正典の形 col_… / opt_… かも確かめる）・選択肢（id は `opt:名前`）・
 * 各ノードの columnValues（列と選択肢の id を置き換える）と gantt・.out の gantt の設定
 */
function shape(data: any, initialColIds: string[]): any {
    const colMap: Record<string, string> = {};
    const optMap: Record<string, string> = {};
    const columns = (data.columns || []).map((col: any) => {
        const known = initialColIds.includes(col.id) || /^col_gantt_/.test(col.id);
        if (!known) { expect(col.id, `新しい列の id（${col.name}）`).toMatch(/^col_[a-z0-9]+$/); }
        const id = known ? col.id : `new:${col.name}`;
        colMap[col.id] = id;
        const o: any = { ...col, id };
        if (Array.isArray(col.options)) {
            o.options = col.options.map((op: any) => {
                expect(op.id, `選択肢の id（${op.label}）`).toMatch(/^opt_[a-z0-9]+$|^o_/);
                optMap[`${col.id}\u0000${op.id}`] = `opt:${op.label}`;
                return { ...op, id: `opt:${op.label}` };
            });
        }
        return o;
    });
    const nodes: Record<string, any> = {};
    for (const [nid, n] of Object.entries<any>(data.nodes || {})) {
        const cv: Record<string, unknown> = {};
        for (const [k, v] of Object.entries<any>(n.columnValues || {})) {
            cv[colMap[k] ?? `gone:${k}`] = Array.isArray(v) ? v.map((x) => optMap[`${k}\u0000${x}`] ?? `?${x}`) : v;
        }
        nodes[nid] = { text: n.text, columnValues: cv, ...(n.gantt ? { gantt: n.gantt } : {}) };
    }
    const gantt = data.gantt ? Object.fromEntries(Object.entries<any>(data.gantt).map(([k, v]) => [k, typeof v === 'string' && colMap[v] ? colMap[v] : v])) : null;
    return { columns, nodes, gantt };
}

// ─── 本物の画面（standalone-outliner.html — 本番と同じ outliner.js・outliner-model.js・outliner-gantt.js） ─────

async function bootScreen(page: Page, data: unknown, key = 'db.out'): Promise<void> {
    await page.clock.setFixedTime(TODAY);
    await page.goto('/standalone-outliner.html');
    await page.waitForFunction(() => (window as any).__testApi?.ready);
    await page.evaluate(({ d, m, k }) => {
        Object.assign((window as any).__outlinerMessages, m);
        (window as any).__testApi.initOutliner(JSON.parse(JSON.stringify(d)), k);
    }, { d: data, m: JA, k: key });
    await page.waitForTimeout(150); // 初期化の「最初のノードに focus」（100ms 後）が済んでから
}
/** 画面が保存する中身（host へ送る syncData と同じ serialize） */
const screenSaved = (page: Page) => page.evaluate(() => (window as any).Outliner.getModel().serialize());

/**
 * 画面の正典の関数を数える（which = 'db' → window.OutlinerModel.DatabaseCore・'gantt' → window.OutlinerGantt.ops）。画面は呼ぶたびに object から
 * 引く（outliner.js の dbCore()・outliner-gantt.js の OPS.*）ので、包んだあとの呼び出しが数に入る。正典の中からの呼び出しは数えない
 */
async function countCalls(page: Page, which: 'db' | 'gantt'): Promise<void> {
    await page.evaluate((w) => {
        const target = w === 'db' ? (window as any).OutlinerModel.DatabaseCore : (window as any).OutlinerGantt.ops;
        const seen: Record<string, number> = ((window as any).__calls = (window as any).__calls || {});
        for (const k of Object.keys(target)) {
            const f = target[k];
            if (typeof f !== 'function' || f.__counted) { continue; }
            const g = function (this: unknown, ...args: unknown[]) { seen[`${w}.${k}`] = (seen[`${w}.${k}`] || 0) + 1; return f.apply(this, args); };
            (g as any).__counted = true;
            target[k] = g;
        }
    }, which);
}
const calls = (page: Page): Promise<Record<string, number>> => page.evaluate(() => ({ ...((window as any).__calls || {}) }));

const header = (colId: string) => `.outliner-tree > .outliner-col-header[data-col-id="${colId}"]`;
const tableCell = (page: Page, nodeId: string, colId: string) => page.locator(`.outliner-tree > [data-node-id="${nodeId}"][data-col-id="${colId}"]`);
const colIdByName = (page: Page, name: string): Promise<string> => page.evaluate((n) => ((window as any).Outliner.getModel().columns.find((x: any) => x.name === n) || {}).id, name);

/** 列のメニュー（見出しの右端のボタン）の項目を押す */
async function colMenu(page: Page, colId: string, item: string): Promise<void> {
    await page.click(`${header(colId)} .outliner-col-menu-btn`);
    await page.locator('.outliner-col-ctx-menu .outliner-col-ctx-item', { hasText: item }).click();
}
/** 「列を追加」のダイアログ（開いているもの）で名前と種類を入れて「追加」 */
async function submitAddColumn(page: Page, name: string, type: string): Promise<void> {
    const dlg = page.locator('.outliner-add-col-dialog');
    await expect(dlg).toBeVisible();
    await dlg.locator('.outliner-add-col-type').selectOption(type);
    await dlg.locator('.outliner-add-col-name').fill(name);
    await dlg.locator('.outliner-add-col-submit').click();
    await expect(dlg).toHaveCount(0);
}
async function drag(page: Page, from: { x: number; y: number }, to: { x: number; y: number }): Promise<void> {
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move((from.x + to.x) / 2, (from.y + to.y) / 2, { steps: 4 });
    await page.mouse.move(to.x, to.y, { steps: 4 });
    await page.mouse.up();
}
/** 列の境目（見出しの右端の取っ手）を dx px ドラッグ */
async function resizeColumn(page: Page, colId: string, dx: number): Promise<void> {
    const h = (await page.locator(`${header(colId)} .outliner-col-resize-handle`).boundingBox())!;
    const x = Math.round(h.x + 1), y = Math.round(h.y + h.height / 2);
    await drag(page, { x, y }, { x: x + dx, y });
}
/** 見出しの D&D（src の列を dest の列の上へ落とす — HTML の drag の event をそのまま送る） */
async function dropHeader(page: Page, srcId: string, destId: string): Promise<void> {
    await page.evaluate(({ s, d }) => {
        const src = document.querySelector(`.outliner-tree > .outliner-col-header[data-col-id="${s}"]`)!;
        const dst = document.querySelector(`.outliner-tree > .outliner-col-header[data-col-id="${d}"]`)!;
        const dt = new DataTransfer();
        src.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: dt }));
        dst.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt }));
        dst.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt }));
        src.dispatchEvent(new DragEvent('dragend', { bubbles: true, cancelable: true, dataTransfer: dt }));
    }, { s: srcId, d: destId });
}
/** 文字のセルをダブルクリックで編集にして、末尾に打つ（Esc で選択モードへ — 打った内容は残る） */
async function typeInTextCell(page: Page, nodeId: string, colId: string, text: string): Promise<void> {
    await tableCell(page, nodeId, colId).dblclick();
    await page.evaluate(() => {
        const el = document.activeElement as HTMLElement;
        const r = document.createRange();
        r.selectNodeContents(el);
        r.collapse(false);
        const s = window.getSelection()!;
        s.removeAllRanges();
        s.addRange(r);
    });
    await page.keyboard.type(text);
    await page.keyboard.press('Escape');
}
/** 日付のセルをダブルクリックで入力欄にして、今の文字を全部選んで数字を打って Enter（確定） */
async function typeInDateCell(page: Page, nodeId: string, colId: string, digits: string): Promise<void> {
    await tableCell(page, nodeId, colId).dblclick();
    await expect(tableCell(page, nodeId, colId).locator('input.outliner-cell-date-input')).toBeFocused();
    await page.keyboard.press('ControlOrMeta+a');
    await page.keyboard.type(digits);
    await page.keyboard.press('Enter');
}
/** 選択肢のセルをダブルクリックで編集にして、名前を打っては一覧の「+ Create」（Esc で閉じる） */
async function createOptionsInCell(page: Page, nodeId: string, colId: string, labels: string[]): Promise<void> {
    await tableCell(page, nodeId, colId).dblclick();
    for (const l of labels) {
        await page.keyboard.type(l);
        const create = page.locator('.outliner-multiselect-dropdown .outliner-multiselect-create');
        await expect(create).toHaveText(`+ Create #${l}`);
        await create.click();
    }
    await page.keyboard.press('Escape');
}

// ═══════════════════════════════ MDB-AC-1 Database の列・セル・選択肢 ═══════════════════════════════

/** Database Mode の .out（outline・文字・日付・選択肢（まだ選択肢なし）・消す列） */
function dbData(): any {
    return {
        version: 1, title: 'DB', rootIds: ['n1', 'n2', 'n3'], viewMode: 'database',
        columns: [
            { id: 'col_outliner', type: 'outliner', name: 'Outline', width: 300 },
            { id: 'c_t', type: 'text', name: 'メモ', width: 200 },
            { id: 'c_d', type: 'date', name: '期限', width: 200 },
            { id: 'c_m', type: 'multiselect', name: '状態', width: 200, options: [] },
            { id: 'c_x', type: 'text', name: '消す列', width: 200 },
        ],
        nodes: {
            n1: N('n1', null, [], '設計', { columnValues: { c_t: 'old', c_x: 'x1' } }),
            n2: N('n2', null, [], '実装', { columnValues: { c_t: 'gone', c_x: 'x2' } }),
            n3: N('n3', null, [], 'テスト'),
        },
    };
}
const DB_COLS = ['col_outliner', 'c_t', 'c_d', 'c_m', 'c_x'];

test.describe('MDB-AC-1 Database columns, cells and options', () => {
    test.use({ viewport: { width: 1600, height: 800 } });

    test('MDB-AC-1 columns: Insert column to the right of the last column (a Multi-select column), Insert column to the left, Rename column, dragging the border (wider / below the minimum 120), the header drag and drop and Remove column on the real screen give the same columns and cells as add-column / update-column / remove-column (new ids col_…, width 200, options: [], the outline column first); the screen goes through OutlinerModel.DatabaseCore', async ({ page }) => {
        await bootScreen(page, dbData());
        await countCalls(page, 'db');
        // 最後の列のメニュー「右に挿入」→ 選択肢の列「区分」（末尾）
        await colMenu(page, 'c_x', 'Insert column to the right');
        await submitAddColumn(page, '区分', 'multiselect');
        const kubun = await colIdByName(page, '区分');
        // メモの列のメニュー「左に挿入」→ 文字の列「担当」
        await colMenu(page, 'c_t', 'Insert column to the left');
        await submitAddColumn(page, '担当', 'text');
        // 期限の列のメニュー「Rename column」→「締め切り」（前後の空白は除く）
        await colMenu(page, 'c_d', 'Rename column');
        await page.locator('.outliner-add-col-dialog .outliner-add-col-name').fill('  締め切り ');
        await page.keyboard.press('Enter');
        await expect(page.locator('.outliner-add-col-dialog')).toHaveCount(0);
        // 境目のドラッグ: メモ +40px・締め切り -150px（最小 120）
        await resizeColumn(page, 'c_t', 40);
        await resizeColumn(page, 'c_d', -150);
        // 見出しの D&D: 区分 → メモの上（右から左へ落とす = メモの前）
        await dropHeader(page, kubun, 'c_t');
        // 消す列の「Remove column」（値も消える）
        await colMenu(page, 'c_x', 'Remove column');
        await expect(page.locator(header('c_x'))).toHaveCount(0);
        const screen = await screenSaved(page);
        const n = await calls(page);
        for (const k of ['db.addColumn', 'db.renameColumn', 'db.setColumnWidth', 'db.moveColumn', 'db.canRemoveColumn', 'db.removeColumn']) {
            expect(n[k] || 0, `画面は ${k} を通る`).toBeGreaterThan(0);
        }
        expect(n['db.addColumn']).toBe(2);

        const { saved, res } = await viaMcp(dbData(), [
            { op: 'add-column', ref: 'k', type: 'multiselect', name: '区分', after: '消す列' },
            { op: 'add-column', type: 'text', name: '担当', before: 'メモ' },
            { op: 'update-column', column: '期限', name: '  締め切り ' },
            { op: 'update-column', column: 'c_t', width: 240 },
            { op: 'update-column', column: 'c_d', width: 50 },
            { op: 'update-column', column: '$k', before: 'c_t' },
            { op: 'remove-column', column: '消す列' },
        ]);
        expect(shape(saved, DB_COLS)).toEqual(shape(screen, DB_COLS));
        // 中身そのもの（比べる相手が空でないこと）
        expect(saved.columns.map((x: any) => [x.name, x.type, x.width])).toEqual([
            ['Outline', 'outliner', 300], ['担当', 'text', 200], ['区分', 'multiselect', 200], ['メモ', 'text', 240], ['締め切り', 'date', 120], ['状態', 'multiselect', 200],
        ]);
        expect(saved.columns[2].options).toEqual([]);
        expect(saved.nodes.n1.columnValues).toEqual({ c_t: 'old' });
        expect(res.columns.added).toHaveLength(2);
        expect(res.columns.removed).toEqual(['c_x']);
        expect(res.results.map((r: any) => r.op)).toEqual(['add-column', 'add-column', 'update-column', 'update-column', 'update-column', 'update-column', 'remove-column']);
        expect(res.results[4].width).toBe(120);
    });

    test('MDB-AC-1 cells and options: typing in a text cell, typing a date, "+ Create" three options, 🗑 on one and Delete on a cell on the real screen give the same cells and options as set-cell / remove-option / clear-cell (labels as #tags, colors in creation order red → orange → yellow, YYYY-MM-DD); the screen goes through OutlinerModel.DatabaseCore', async ({ page }) => {
        await bootScreen(page, dbData());
        await countCalls(page, 'db');
        await typeInTextCell(page, 'n3', 'c_t', 'memo3');
        await typeInTextCell(page, 'n1', 'c_t', ' new');
        await typeInDateCell(page, 'n1', 'c_d', '20261220');
        await createOptionsInCell(page, 'n1', 'c_m', ['todo', 'doing', 'done']);
        // n2 のセルの一覧で doing の 🗑（どのセルからも外れる）
        await tableCell(page, 'n2', 'c_m').dblclick();
        await page.keyboard.type('doi');
        await page.locator('.outliner-multiselect-dropdown .outliner-multiselect-item', { hasText: '#doing' }).locator('.outliner-multiselect-item-delete').dispatchEvent('mousedown');
        await expect(page.locator('.outliner-multiselect-dropdown')).toHaveCount(0);
        // n2 のメモを選択モードで Delete
        await tableCell(page, 'n2', 'c_t').click();
        await page.keyboard.press('Delete');
        const screen = await screenSaved(page);
        const n = await calls(page);
        for (const k of ['db.setCellValue', 'db.writeCell', 'db.parseDateText', 'db.createOption', 'db.addCellOption', 'db.deleteOption', 'db.clearCell']) {
            expect(n[k] || 0, `画面は ${k} を通る`).toBeGreaterThan(0);
        }
        expect(n['db.createOption']).toBe(3);

        const { saved, res } = await viaMcp(dbData(), [
            { op: 'set-cell', node: 'テスト', column: 'メモ', value: 'memo3' },
            { op: 'set-cell', node: 'n1', column: 'c_t', value: 'old new' },
            { op: 'set-cell', node: '設計', column: '期限', value: '2026-12-20' },
            { op: 'set-cell', node: '設計', column: '状態', value: ['todo', 'doing', 'done'], create: true },
            { op: 'remove-option', column: '状態', option: 'doing' },
            { op: 'clear-cell', node: '実装', column: 'メモ' },
        ]);
        expect(shape(saved, DB_COLS)).toEqual(shape(screen, DB_COLS));
        expect(saved.columns[3].options.map((o: any) => [o.label, o.color])).toEqual([['#todo', 'red'], ['#done', 'yellow']]);
        expect(saved.nodes.n1.columnValues.c_d).toBe('2026-12-20');
        expect(saved.nodes.n1.columnValues.c_t).toBe('old new');
        expect(saved.nodes.n2.columnValues.c_t).toBe('');
        expect(res.results.every((r: any) => r.op === 'remove-option' || r.changed === true)).toBe(true);
    });

    test('MDB-AC-1 the same rules as the screen: nothing left of the outline column, the outline column is not renamed away / moved / removed / written as a cell; names are trimmed and not empty; width min 120; only DB link columns hide; dates are read like the date cell (full-width digits, time 00:00, no 2/30); options match by #tag name ignoring case, unknown names need create; update-option keeps names unique; a column name used twice is AMBIGUOUS; refs of the wrong kind are refused', async () => {
        const data = dbData();
        data.columns.push({ id: 'c_dt', type: 'datetime', name: '日時', width: 200 }, { id: 'c_t2', type: 'text', name: 'メモ', width: 200 });
        const { paths } = mkNote('rules', { db: data });
        const p = paths.db;
        const code = async (ops: any[]) => (await fail('fractal_database', { path: p, ops })).code;
        expect(await code([{ op: 'add-column', type: 'text', name: 'X', before: 'Outline' }])).toBe('INVALID');
        expect(await code([{ op: 'update-column', column: 'Outline', after: 'c_d' }])).toBe('INVALID');
        expect(await code([{ op: 'update-column', column: 'c_d', before: 'Outline' }])).toBe('INVALID');
        expect(await code([{ op: 'remove-column', column: 'col_outliner' }])).toBe('INVALID');
        expect(await code([{ op: 'set-cell', node: 'n1', column: 'Outline', value: 'x' }])).toBe('INVALID');
        expect(await code([{ op: 'add-column', type: 'text', name: '   ' }])).toBe('INVALID');
        expect(await code([{ op: 'update-column', column: 'c_d', hidden: true }])).toBe('INVALID');
        expect(await code([{ op: 'set-cell', node: 'n1', column: 'c_d', value: '2026-02-30' }])).toBe('INVALID');
        expect(await code([{ op: 'set-cell', node: 'n1', column: 'c_d', value: 'tomorrow' }])).toBe('INVALID');
        expect(await code([{ op: 'set-cell', node: 'n1', column: 'c_dt', value: '2026-12-20 9:30' }])).toBe('INVALID');
        expect(await code([{ op: 'set-cell', node: 'n1', column: 'c_m', value: ['todo'] }])).toBe('NOT_FOUND');
        const amb = await fail('fractal_database', { path: p, ops: [{ op: 'set-cell', node: 'n1', column: 'メモ', value: 'x' }] });
        expect(amb.code).toBe('AMBIGUOUS');
        expect(amb.candidates.map((x: any) => x.id)).toEqual(['c_t', 'c_t2']);
        // ref の種類が違う
        expect(await code([{ op: 'add-option', ref: 'o', column: 'c_m', label: 'a' }, { op: 'set-cell', node: 'n1', column: '$o', value: 'x' }])).toBe('INVALID');
        expect(await code([{ op: 'set-cell', node: 'n1', column: '$nope', value: 'x' }])).toBe('NOT_FOUND');
        expect(readJson(p)).toEqual(data);   // 断ったものは何も書いていない

        const r = await ok('fractal_database', { path: p, ops: [
            { op: 'add-column', ref: 'a', type: 'date', name: '  開始  ', after: 'Outline' },
            { op: 'update-column', column: '$a', width: 10 },
            { op: 'set-cell', node: 'n1', column: '$a', value: '２０２６／１２／０５' },
            { op: 'set-cell', node: 'n1', column: 'c_dt', value: '2026-12-20' },
            { op: 'set-cell', node: 'n2', column: 'c_dt', value: '2026-12-20T09:30' },
            { op: 'add-option', ref: 'big', column: 'c_m', label: 'Big Task' },
            { op: 'add-option', column: 'c_m', label: '#big-task' },
            { op: 'set-cell', node: 'n1', column: 'c_m', value: ['BIG-TASK', 'new one'], create: true },
            { op: 'update-option', column: 'c_m', option: '$big', color: 'blue' },
        ] });
        expect(r.results[0]).toMatchObject({ op: 'add-column', type: 'date', name: '開始', at: 1 });
        expect(r.refs.a).toMatch(/^col_[a-z0-9]+$/);
        expect(r.results[1].width).toBe(120);
        expect(r.results[2].value).toBe('2026-12-05');
        expect(r.results[3].value).toBe('2026-12-20T00:00');
        expect(r.results[4].value).toBe('2026-12-20T09:30');
        expect(r.results[5]).toMatchObject({ label: '#Big-Task', color: 'red' });
        expect(r.results[6]).toMatchObject({ id: r.refs.big, existed: true });
        const d = readJson(p);
        const m = d.columns.find((x: any) => x.id === 'c_m');
        expect(m.options.map((o: any) => [o.label, o.color])).toEqual([['#Big-Task', 'blue'], ['#new-one', 'orange']]);
        expect(d.nodes.n1.columnValues.c_m).toEqual([r.refs.big, m.options[1].id]);
        // 同じ名前にはできない（画面の作るときと同じ決まり）
        expect(await code([{ op: 'update-option', column: 'c_m', option: '#new-one', label: 'big task' }])).toBe('INVALID');
    });
});

// ═══════════════════════════════ MDB-AC-2 ガントチャート ═══════════════════════════════

/**
 * 計画（開始日 c_s・終了日 c_e・締め切り c_due — 日本語の名前なのでガントは開始日・終了日に c_s / c_e を使う）。p = 親（子 a・b）、
 * c・d = 根のタスク。依存関係: b は a の後・c は b の後。show = 欄を出している .out
 */
function ganttPlan(show: boolean): any {
    const cv = (s: string, e: string, due?: string) => ({ columnValues: { c_s: s, c_e: e, ...(due ? { c_due: due } : {}) } });
    return {
        version: 1, title: 'Plan', rootIds: ['p', 'c', 'd'], viewMode: 'database',
        ...(show ? { gantt: { show: true } } : {}),
        columns: [
            { id: 'col_outliner', type: 'outliner', name: 'Outline', width: 260 },
            { id: 'c_s', type: 'date', name: '開始日', width: 130 },
            { id: 'c_e', type: 'date', name: '終了日', width: 130 },
            { id: 'c_due', type: 'date', name: '締め切り', width: 130 },
        ],
        nodes: {
            p: N('p', null, ['a', 'b'], 'Phase 1'),
            a: N('a', 'p', [], 'Design', cv('2026-12-07', '2026-12-09', '2026-12-10')),
            b: N('b', 'p', [], 'Build', { ...cv('2026-12-10', '2026-12-14', '2026-12-16'), gantt: { deps: ['a'] } }),
            c: N('c', null, [], 'Test', { ...cv('2026-12-15', '2026-12-17', '2026-12-18'), gantt: { deps: ['b'] } }),
            d: N('d', null, [], 'Release', cv('2026-12-18', '2026-12-19')),
        },
    };
}
const GANTT_COLS = ['col_outliner', 'c_s', 'c_e', 'c_due'];
/** 画面は日本語なので、新しく足す列は日本語の名前（MCP は columnNames で同じ名前にする） */
const JA_NAMES = { start: JA.outlinerGanttColStart, end: JA.outlinerGanttColEnd, assignee: JA.outlinerGanttColAssignee };

const barOf = (page: Page, id: string) => page.locator(`.outliner-gantt-bar[data-gantt-id="${id}"]`);
const menuItem = (page: Page, text: string) => page.locator('.outliner-gantt-menu .outliner-context-menu-item').filter({ hasText: text });
async function rightClickBar(page: Page, id: string): Promise<void> {
    const b = (await barOf(page, id).boundingBox())!;
    await page.mouse.click(b.x + Math.min(b.width / 2, 30), b.y + b.height / 2, { button: 'right' });
    await expect(page.locator('.outliner-gantt-menu')).toHaveCount(1);
}
/** その日の列の真ん中の x（画面の座標） */
async function dayX(page: Page, ymd: string): Promise<number> {
    return page.evaluate((d) => {
        const G = (window as any).OutlinerGantt;
        const time = document.querySelector('.outliner-gantt-time')!.getBoundingClientRect();
        const first = document.querySelector('.outliner-gantt-tick')!.getAttribute('data-day')!;
        const scale = document.querySelector('.outliner-gantt')!.getAttribute('data-scale')!;
        return time.left + (G.parseDay(d) - G.parseDay(first) + 0.5) * G.PX_PER_DAY[scale];
    }, ymd);
}
/** 欄を横にスクロールして、その日を左の端に */
async function chartLeftAt(page: Page, ymd: string): Promise<void> {
    await page.evaluate((d) => {
        const G = (window as any).OutlinerGantt;
        const body = document.querySelector('.outliner-gantt-body') as HTMLElement;
        const first = document.querySelector('.outliner-gantt-tick')!.getAttribute('data-day')!;
        const scale = document.querySelector('.outliner-gantt')!.getAttribute('data-scale')!;
        body.scrollLeft = Math.max(0, (G.parseDay(d) - G.parseDay(first)) * G.PX_PER_DAY[scale]);
    }, ymd);
    await page.waitForTimeout(50);
}
/** バーの真ん中（の左寄り）を掴んで days 日ぶん動かす */
async function moveBar(page: Page, id: string, days: number): Promise<void> {
    const box = (await barOf(page, id).boundingBox())!;
    const px = await page.evaluate(() => (window as any).OutlinerGantt.PX_PER_DAY[document.querySelector('.outliner-gantt')!.getAttribute('data-scale')!]);
    const y = box.y + box.height / 2;
    const x = box.x + Math.min(box.width / 2, 30);
    await drag(page, { x, y }, { x: x + days * px, y });
}
/** バーの端（'start' / 'end'）を掴んで、その日の真ん中まで動かす */
async function dragEdge(page: Page, id: string, which: 'start' | 'end', toDay: string): Promise<void> {
    const b = (await barOf(page, id).boundingBox())!;
    const y = b.y + b.height / 2;
    await drag(page, { x: which === 'end' ? b.x + b.width - 2 : b.x + 2, y }, { x: await dayX(page, toDay), y });
}
/** バーの右端の取っ手から、別のバーの真ん中へドラッグ（依存関係をつなぐ） */
async function linkBars(page: Page, from: string, to: string): Promise<void> {
    await barOf(page, from).hover();
    const h = (await page.locator(`.outliner-gantt-bar[data-gantt-id="${from}"] .outliner-gantt-link-handle`).boundingBox())!;
    const t = (await barOf(page, to).boundingBox())!;
    await drag(page, { x: h.x + h.width / 2, y: h.y + h.height / 2 }, { x: t.x + Math.min(t.width / 2, 20), y: t.y + t.height / 2 });
}
/** 矢印（依存関係）の上の 1 点を右クリック */
async function rightClickArrow(page: Page, from: string, to: string): Promise<void> {
    const at = await page.locator(`path.outliner-gantt-link[data-from="${from}"][data-to="${to}"]`).evaluate((p) => {
        const hit = p.nextElementSibling as SVGPathElement;
        const pt = hit.getPointAtLength(hit.getTotalLength() / 2);
        const r = (hit.ownerSVGElement as SVGSVGElement).getBoundingClientRect();
        return { x: r.left + pt.x, y: r.top + pt.y };
    });
    await page.mouse.click(at.x, at.y, { button: 'right' });
    await expect(page.locator('.outliner-gantt-menu')).toHaveCount(1);
}

test.describe('MDB-AC-2 the Gantt chart', () => {
    test.use({ viewport: { width: 1800, height: 800 } });

    test('MDB-AC-2 dates, pushing and parents: moving a bar, stretching its end, linking two bars, 「この日付で独立させる」, 「終了日を親の終了日に合わせる」, ⚠ 「枠を子に合わせて広げる」, moving the independent parent with its children, 「子に合わせる」, 「日付を消す」 and 「依存関係を外す」 on the real screen give the same .out as set-dates (days / end) / add-dep / parent-mode / clear-dates / remove-dep — the later tasks are pushed the same way; the screen goes through OutlinerGantt.ops', async ({ page }) => {
        await bootScreen(page, ganttPlan(true), 'plan.out');
        await expect(page.locator('.outliner-gantt')).toHaveCount(1);
        await chartLeftAt(page, '2026-12-04');
        await countCalls(page, 'gantt');
        await moveBar(page, 'a', 2);                                   // a 12/09–11 → b・c を後ろへ
        await dragEdge(page, 'c', 'end', '2026-12-23');                 // c の終わりを伸ばす
        await linkBars(page, 'c', 'd');                                // c → d（重なる d を後ろへ）
        await expect(page.locator('path.outliner-gantt-link[data-from="c"][data-to="d"]')).toHaveCount(1);
        await rightClickBar(page, 'p');
        await menuItem(page, JA.outlinerGanttMakeIndependent).click();
        await rightClickBar(page, 'a');
        await menuItem(page, JA.outlinerGanttAlignEnd).click();         // a の終わり = 親の終わり → b・c・d を後ろへ
        await expect(barOf(page, 'p').locator('.outliner-gantt-warn')).toHaveCount(1);
        await barOf(page, 'p').locator('.outliner-gantt-warn').click();
        await menuItem(page, JA.outlinerGanttWidenFrame).click();
        await moveBar(page, 'p', 1);                                   // 独立の親を子と一緒に +1 日
        await rightClickBar(page, 'p');
        await menuItem(page, JA.outlinerGanttFitToChildren).click();
        await rightClickBar(page, 'd');
        await menuItem(page, JA.outlinerGanttClearDates).click();
        await rightClickArrow(page, 'b', 'c');
        await menuItem(page, JA.outlinerGanttRemoveLink).click();
        const screen = await screenSaved(page);
        const n = await calls(page);
        for (const k of ['stateOf', 'previewDates', 'previewGroup', 'commitPreview', 'addLink', 'makeIndependent', 'alignToParent', 'widenFrame', 'fitToChildren', 'clearDates', 'removeLink']) {
            expect(n[`gantt.${k}`] || 0, `画面は OutlinerGantt.ops.${k} を通る`).toBeGreaterThan(0);
        }

        const { saved, res } = await viaMcp(ganttPlan(true), [
            { op: 'gantt', show: true, columnNames: JA_NAMES },
            { op: 'set-dates', node: 'Design', days: 2 },
            { op: 'set-dates', node: 'Test', end: '2026-12-23' },
            { op: 'add-dep', from: 'Test', to: 'Release' },
            { op: 'parent-mode', node: 'Phase 1', mode: 'independent' },
            { op: 'parent-mode', node: 'Design', mode: 'align-end' },
            { op: 'parent-mode', node: 'Phase 1', mode: 'widen' },
            { op: 'set-dates', node: 'Phase 1', days: 1 },
            { op: 'parent-mode', node: 'Phase 1', mode: 'auto' },
            { op: 'clear-dates', node: 'Release' },
            { op: 'remove-dep', from: 'Build', to: 'Test' },
        ], 'plan');
        expect(shape(saved, GANTT_COLS)).toEqual(shape(screen, GANTT_COLS));
        // 比べる相手が空でない: どの op も変えた・後ろを押した
        expect(res.results.slice(1).map((r: any) => r.changed)).toEqual(Array(10).fill(true));
        expect(res.results[1].moved).toEqual(expect.arrayContaining(['b', 'c']));
        expect(saved.nodes.c.gantt).toBeUndefined();
        expect(saved.nodes.d.gantt).toEqual({ deps: ['c'] });
        expect([saved.nodes.d.columnValues.c_s || '', saved.nodes.d.columnValues.c_e || '']).toEqual(['', '']);
        expect(saved.nodes.p.gantt).toEqual({ auto: true });
    });

    test('MDB-AC-2 the chart settings and the assignee: 「ガントチャート」 (adds the assignee column, uses 開始日・終了日 by name), the week scale, picking an assignee in the table and 「使う列」 end → 締め切り on the real screen give the same .out as gantt show / scale / end and assign; the screen goes through OutlinerGantt.ops', async ({ page }) => {
        await bootScreen(page, ganttPlan(false), 'plan.out');
        await countCalls(page, 'gantt');
        await countCalls(page, 'db');
        await page.locator('.outliner-gantt-toggle-btn').click();
        await expect(page.locator('.outliner-gantt')).toHaveCount(1);
        await page.locator('.outliner-gantt-scale-btn[data-scale="week"]').click();
        await expect(page.locator('.outliner-gantt')).toHaveAttribute('data-scale', 'week');
        const who = await colIdByName(page, JA.outlinerGanttColAssignee);
        await createOptionsInCell(page, 'c', who, ['ana']);
        await page.locator('.outliner-gantt-columns-btn').click();
        await page.locator('.outliner-gantt-colmap-select[data-role="end"]').selectOption('c_due');
        await expect(barOf(page, 'a')).toHaveAttribute('data-end', '2026-12-10');
        const screen = await screenSaved(page);
        const n = await calls(page);
        for (const k of ['gantt.setShown', 'gantt.setScale', 'gantt.setColumn', 'db.createOption']) {
            expect(n[k] || 0, `画面は ${k} を通る`).toBeGreaterThan(0);
        }

        const { saved, res } = await viaMcp(ganttPlan(false), [
            { op: 'gantt', show: true, columnNames: JA_NAMES },
            { op: 'gantt', scale: 'week' },
            { op: 'assign', node: 'Test', assignees: ['ana'], create: true },
            { op: 'gantt', end: '締め切り' },
        ], 'plan');
        expect(shape(saved, GANTT_COLS)).toEqual(shape(screen, GANTT_COLS));
        expect(saved.gantt).toEqual({ show: true, scale: 'week', start: 'c_s', end: 'c_due', assignee: 'col_gantt_assignee' });
        expect(saved.columns.map((x: any) => [x.id, x.name])).toEqual([
            ['col_outliner', 'Outline'], ['c_s', '開始日'], ['c_e', '終了日'], ['c_due', '締め切り'], ['col_gantt_assignee', '担当者'],
        ]);
        expect(res.results[0]).toMatchObject({ show: true, start: 'c_s', end: 'c_e', assignee: 'col_gantt_assignee' });
        expect(res.results[2]).toMatchObject({ assignees: ['#ana'], changed: true });
        expect(res.results[3]).toMatchObject({ end: 'c_due' });
    });

    test('MDB-AC-2 the same rules as the chart: a dependency that makes a cycle, joins a parent and its child or the node itself is refused (reason); an existing one changes nothing; the start / end columns cannot be removed while the chart is shown (they can after hiding it); an auto parent has no dates to clear; dates in the wrong order / shape and days out of range are refused; a task does not move before its predecessor (clamped); no assignee column → assign is refused; the same column for start and end swaps them; a parent\'s date typed with set-cell makes it independent and pushes the later tasks', async () => {
        const { paths } = mkNote('ganttrules', { plan: ganttPlan(true) });
        const p = paths.plan;
        const before = readJson(p);
        const err = (ops: any[]) => fail('fractal_database', { path: p, ops });
        expect(await err([{ op: 'add-dep', from: 'Build', to: 'Design' }])).toMatchObject({ code: 'INVALID', reason: 'cycle' });
        expect(await err([{ op: 'add-dep', from: 'Phase 1', to: 'Design' }])).toMatchObject({ code: 'INVALID', reason: 'family' });
        expect(await err([{ op: 'add-dep', from: 'Test', to: 'Test' }])).toMatchObject({ code: 'INVALID' });
        expect((await err([{ op: 'remove-column', column: '開始日' }])).code).toBe('INVALID');
        expect((await err([{ op: 'remove-column', column: 'c_e' }])).code).toBe('INVALID');
        expect((await err([{ op: 'clear-dates', node: 'Phase 1' }])).code).toBe('INVALID');
        expect((await err([{ op: 'set-dates', node: 'Test', start: '2026-12-20', end: '2026-12-18' }])).code).toBe('INVALID');
        expect((await err([{ op: 'set-dates', node: 'Test', start: '12/20' }])).code).toBe('INVALID');
        expect((await err([{ op: 'set-dates', node: 'Test', start: '2026-12-20', days: 1 }])).code).toBe('INVALID');
        expect((await err([{ op: 'set-dates', node: 'Test', days: 36601 }])).code).toBe('INVALID');
        expect((await err([{ op: 'set-dates', node: 'Test', days: 1.5 }])).message).toMatch(/integer|int/i);
        expect((await err([{ op: 'gantt', start: 'Outline' }])).code).toBe('INVALID');
        expect((await err([{ op: 'gantt', assignee: null }, { op: 'assign', node: 'Test', assignees: ['ana'], create: true }])).code).toBe('INVALID');
        expect((await err([{ op: 'parent-mode', node: 'Test', mode: 'independent' }])).code).toBe('INVALID');
        expect(readJson(p)).toEqual(before);
        // 隠せば消せる（dryRun — 書かない）
        const hidden = await ok('fractal_database', { path: p, dryRun: true, ops: [{ op: 'gantt', show: false }, { op: 'remove-column', column: '開始日' }] });
        expect(hidden.results[1]).toMatchObject({ op: 'remove-column', id: 'c_s' });
        expect(readJson(p)).toEqual(before);

        const r = await ok('fractal_database', { path: p, ops: [
            { op: 'add-dep', from: 'Design', to: 'Build' },                       // もうある
            { op: 'set-dates', node: 'Build', days: -5 },                         // a（12/09 まで）より前へは行かない
            { op: 'gantt', start: '終了日' },                                      // 開始と終了に同じ列 → 入れ替える
            { op: 'gantt', start: 'c_s' },                                         // 戻す
            { op: 'set-cell', node: 'Phase 1', column: '終了日', value: '2026-12-20' }, // 親の日付を打つ → 独立
            { op: 'set-cell', node: 'Build', column: 'c_e', value: '2026-12-16' },     // 後ろ（c）を押す
        ] });
        expect(r.results[0]).toMatchObject({ op: 'add-dep', changed: false });
        expect(r.results[1]).toMatchObject({ op: 'set-dates', changed: false, clamped: true, start: '2026-12-10', end: '2026-12-14' });
        expect(r.results[2]).toMatchObject({ start: 'c_e', end: 'c_s' });
        expect(r.results[3]).toMatchObject({ start: 'c_s', end: 'c_e' });
        expect(r.results[4]).toMatchObject({ op: 'set-cell', changed: true });
        expect(r.results[5]).toMatchObject({ op: 'set-cell', changed: true, moved: ['c'] });
        const d = readJson(p);
        expect(d.nodes.p.columnValues).toEqual({ c_s: '2026-12-07', c_e: '2026-12-20' });
        expect(d.nodes.p.gantt).toBeUndefined();   // 独立（自動の印なし）
        expect(d.nodes.c.columnValues).toMatchObject({ c_s: '2026-12-17', c_e: '2026-12-19' });
        const g = await ok('fractal_get', { path: p });
        expect(g.nodes.find((x: any) => x.id === 'p').gantt).toMatchObject({ start: '2026-12-07', end: '2026-12-20', parent: 'independent' });
    });
});

// ═══════════════════════════════ MDB-AC-3 DB リンク ═══════════════════════════════

/** 本物の host（Node 側の handleNotesMessage + NotesFileManager — mock は vscode だけ。outliner-db-relations.spec.ts と同じ） */
function loadHost(): any {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const Module = require('module'); const o = Module._load;
    Module._load = function (r: string) {
        if (r === 'vscode') { return { workspace: { getConfiguration: () => ({ get: () => undefined }), fs: { delete: async () => { throw new Error('no trash in test'); } } }, Uri: { file: (p: string) => ({ fsPath: p }), joinPath: () => ({}) }, commands: { executeCommand: () => {} }, window: { showErrorMessage: () => {}, showInformationMessage: () => {}, showWarningMessage: async () => undefined }, env: {}, ViewColumn: {}, EventEmitter: class {} }; }
        // eslint-disable-next-line prefer-rest-params
        return o.apply(this, arguments as any);
    };
    try {
        return {
            NotesFileManager: require('../../src/shared/notes-file-manager').NotesFileManager,
            mh: require('../../src/shared/notes-message-handler'),
        };
    } finally { Module._load = o; }
}
const H = loadHost();

type Row = { id: string; text: string; children?: Row[] };
function outData(title: string, rows: Row[], extra?: Record<string, unknown>): any {
    const nodes: Record<string, any> = {};
    const add = (r: Row, parentId: string | null): string => {
        nodes[r.id] = N(r.id, parentId, [], r.text);
        nodes[r.id].children = (r.children || []).map((x) => add(x, r.id));
        return r.id;
    };
    const rootIds = rows.map((r) => add(r, null));
    return { version: 1, title, rootIds, nodes, ...(extra || {}) };
}
const ORDERS: Row[] = [{ id: 'r1', text: 'A-001' }, { id: 'r2', text: 'A-002' }, { id: 'r3', text: 'A-003' }];
const PRODUCTS: Row[] = [{ id: 'p1', text: 'りんご' }, { id: 'p2', text: 'みかん' }, { id: 'p3', text: '梨' }, { id: 'p4', text: 'ぶどう' }];
const OUTLINE_COL = { id: 'col_outliner', type: 'outliner', name: 'Outline', width: 200 };

/** note（注文・商品 — どちらも Database Mode）を本物の NotesFileManager で作る（画面と MCP の両方で同じ作り方） */
function mkRelNote(prefix: string, ordersExtra: Record<string, unknown> = {}): { note: string; fm: any; ordersPath: string; productsPath: string } {
    const note = fs.realpathSync(fs.mkdtempSync(path.join(tmpRoot, prefix + '-')));
    const fm = new H.NotesFileManager(note);
    fm.loadStructure();
    const ordersPath: string = fm.createFile('注文', null, null);
    const productsPath: string = fm.createFile('商品', null, null);
    fs.writeFileSync(ordersPath, JSON.stringify(outData('注文', ORDERS, { viewMode: 'database', columns: [OUTLINE_COL], ...ordersExtra }), null, 2));
    fs.writeFileSync(productsPath, JSON.stringify(outData('商品', PRODUCTS, { viewMode: 'database', columns: [OUTLINE_COL] }), null, 2));
    return { note, fm, ordersPath, productsPath };
}
const outIdOf = (p: string) => path.basename(p, '.out');
const relationsOf = (note: string) => { const p = path.join(note, 'outline.relations'); return fs.existsSync(p) ? readJson(p) : null; };

/**
 * 2 つの .out と outline.relations の比べる形（つながりの id・DB リンク列の id・.out の id は名前に置き換える）。つながりは作った順・組はつないだ順
 */
function linkShape(env: { note: string; ordersPath: string; productsPath: string }): any {
    const outs: Record<string, string> = { [outIdOf(env.ordersPath)]: 'orders', [outIdOf(env.productsPath)]: 'products' };
    const rels = (relationsOf(env.note) || { relations: {} }).relations;
    const relIds = Object.keys(rels);
    const relName: Record<string, string> = Object.fromEntries(relIds.map((r, i) => [r, `rel${i + 1}`]));
    const colName: Record<string, string> = {};
    const cols = (p: string, who: string) => (readJson(p).columns || []).map((x: any) => {
        if (x.type !== 'dblink') { return x; }
        expect(x.id, 'DB リンク列の id は正典 newId の形').toMatch(/^col_[a-z0-9]+$/);
        colName[x.id] = `${who}:${x.name}:${x.side}`;
        return { ...x, id: colName[x.id], relation: relName[x.relation] ?? `?${x.relation}` };
    });
    const orders = cols(env.ordersPath, 'orders');
    const products = cols(env.productsPath, 'products');
    const side = (s: any) => ({ outId: outs[s.outId] ?? `?${s.outId}`, columnId: colName[s.columnId] ?? `?${s.columnId}` });
    const relations = Object.fromEntries(relIds.map((r) => {
        expect(r, 'つながりの id は正典 newId の形').toMatch(/^rel_[a-z0-9]+$/);
        const x = rels[r];
        return [relName[r], { ...x, a: side(x.a), b: side(x.b), pairs: x.pairs.map((pr: any) => `${pr.a}-${pr.b}`) }];
    }));
    return { orders, products, relations, ordersNodes: readJson(env.ordersPath).nodes, productsNodes: readJson(env.productsPath).nodes };
}
/** doctor の INFO 以外（新しい問題が無いか） */
async function doctorProblems(noteDir: string): Promise<any[]> {
    const d = await ok('fractal_doctor', { noteDir });
    return d.findings.filter((f: any) => f.level !== 'INFO');
}

/** 画面（standalone-notes.html）を開き、webview ⇄ 本物の host を往復させる（outliner-db-relations.spec.ts の boot と同じ） */
async function bootNotes(page: Page, env: { note: string; fm: any; ordersPath: string }) {
    const { note, fm, ordersPath } = env;
    fm.openFile(ordersPath);
    const folder = path.basename(note);
    const fromHost: any[] = [];
    const sender = { postMessage: (m: unknown) => { fromHost.push(JSON.parse(JSON.stringify(m))); } };
    const platform: any = {
        navigateInAppLink: () => { /* noop */ }, openExternalLink: () => { /* noop */ }, savePanelCollapsed: () => { /* noop */ },
        saveLastOpenedFile: () => { /* noop */ }, mdMainClosed: () => { /* noop */ }, getAllNoteFolders: () => [note],
        showInformationMessage: () => { /* noop */ }, showErrorMessage: () => { /* noop */ },
    };
    await page.goto('/standalone-notes.html');
    await page.waitForFunction(() => (window as any).__testApi?.ready);
    await page.evaluate(({ fileList, cur, structure, folderName, m }) => {
        Object.assign((window as any).__outlinerMessages, m);
        (window as any).__testApi.initNotesPanel(fileList, cur, structure, null, folderName);
    }, { fileList: fm.listFiles(), cur: ordersPath, structure: fm.getStructureForWebview(), folderName: folder, m: JA });
    await page.evaluate(({ outPath, data, id }) => {
        (window as any).__testApi.emitHostMessage({ type: 'updateData', kind: 'out', fileChangeId: id, outFileKey: outPath, data });
    }, { outPath: ordersPath, data: readJson(ordersPath), id: fm.getFileChangeId() });
    async function pump(): Promise<void> {
        for (let round = 0; round < 12; round++) {
            await page.waitForTimeout(25);
            const msgs: any[] = await page.evaluate(() => {
                const api = (window as any).__testApi;
                const picked: any[] = [];
                for (let i = api.messages.length - 1; i >= 0; i--) {
                    const m = api.messages[i];
                    if (m && (m.type === 'syncData' || m.type === 'notesOpenFile')) { picked.unshift(api.messages.splice(i, 1)[0]); }
                }
                return api.notesMessages.splice(0).concat(picked);
            });
            if (msgs.length === 0) { break; }
            for (const m of msgs) { await H.mh.handleNotesMessage(m, fm, sender, platform); }
            for (const r of fromHost.splice(0)) { await page.evaluate((x) => { (window as any).__testApi.emitHostMessage(x); }, r); }
        }
    }
    async function flushToDisk(): Promise<void> {
        await page.evaluate(() => { (window as any).Outliner.flushSync(); });
        await pump();
        fm.flushSave();
    }
    await pump();
    return { pump, flushToDisk };
}
const dblCell = (rowId: string, colId: string) => `.outliner-tree > .outliner-cell-dblink[data-node-id="${rowId}"][data-col-id="${colId}"]`;

test.describe('MDB-AC-3 DB links', () => {
    test.use({ viewport: { width: 1400, height: 800 } });

    test('MDB-AC-3 making a DB link column (the other .out gets the reverse column), picking two products in one cell and one in each of two others, removing a chip, Delete on a cell, then Remove column on the real screen with the real host give the same two .out files and outline.relations as link-column / link / unlink / clear-cell / remove-link-column (the screen goes through OutlineRelationsCore; dryRun reads the same links); fractal_doctor finds nothing new', async ({ page }) => {
        // 画面 + 本物の host
        const s = mkRelNote('rel-screen');
        const ui = await bootNotes(page, s);
        // 画面が DB リンクの正典（window.OutlineRelationsCore — 新しい id・作った列の形・セルの付け外し）を呼ぶことを数える
        await page.evaluate(() => {
            const R = (window as any).OutlineRelationsCore;
            const seen: Record<string, number> = ((window as any).__relCalls = {});
            for (const k of ['newId', 'columnsForNewRelation', 'cellEditOps', 'pairFromCell']) {
                const f = R[k];
                R[k] = function (this: unknown, ...args: unknown[]) { seen[k] = (seen[k] || 0) + 1; return f.apply(this, args); };
            }
        });
        await page.click(`${header('col_outliner')} .outliner-col-menu-btn`);
        await page.locator('.outliner-col-ctx-menu .outliner-col-ctx-item', { hasText: 'Insert column to the right' }).click();
        const dlg = page.locator('.outliner-add-col-dialog');
        await dlg.locator('.outliner-add-col-type').selectOption('dblink');
        await ui.pump();
        await dlg.locator('.outliner-add-col-dblink-item', { hasText: '商品' }).click();
        await dlg.locator('.outliner-add-col-name').fill('品目');
        await dlg.locator('.outliner-add-col-submit').click();
        await ui.pump();
        await expect(dlg).toHaveCount(0);
        const colId = await colIdByName(page, '品目');
        const pick = async (rowId: string, text: string, label: string) => {
            await page.dblclick(dblCell(rowId, colId));
            await page.keyboard.type(text);
            await ui.pump();
            await page.locator('.outliner-dblink-dropdown .outliner-dblink-item', { hasText: label }).first().click();
            await page.keyboard.press('Escape');
            await ui.pump();
        };
        await pick('r1', 'り', 'りんご');
        await pick('r1', 'み', 'みかん');
        await pick('r2', 'ぶ', 'ぶどう');
        await pick('r3', '梨', '梨');
        // r3 のセルを選んで Delete（全部外す）
        await page.click(dblCell('r3', colId));
        await page.keyboard.press('Delete');
        await ui.pump();
        // r1 のセルを選んで「みかん」の chip の ×
        await page.click(dblCell('r1', colId));
        await page.locator(`${dblCell('r1', colId)} .outliner-dblink-chip`, { hasText: 'みかん' }).locator('.outliner-dblink-chip-remove').click();
        await ui.pump();
        await ui.flushToDisk();
        const screenLinked = linkShape(s);
        const relCalls = await page.evaluate(() => (window as any).__relCalls);
        for (const k of ['newId', 'columnsForNewRelation', 'cellEditOps', 'pairFromCell']) { expect(relCalls[k] || 0, `画面は OutlineRelationsCore.${k} を通る`).toBeGreaterThan(0); }

        // MCP（同じ作り方の別の note）
        const m = mkRelNote('rel-mcp');
        const before = await doctorProblems(m.note);
        const g = await ok('fractal_get', { path: m.ordersPath });
        const r = await ok('fractal_database', { path: m.ordersPath, expectedHash: g.contentHash, ops: [
            { op: 'link-column', ref: 'l', name: '品目', target: '商品', after: 'Outline' },
            { op: 'link', column: '$l', node: 'A-001', targets: ['りんご', 'みかん'] },
            { op: 'link', column: '$l', node: 'A-002', targets: ['p4'] },
            { op: 'link', column: '$l', node: 'A-003', targets: ['梨'] },
            { op: 'unlink', column: '$l', node: 'r1', targets: ['みかん'] },
            { op: 'clear-cell', node: 'A-003', column: '$l' },
        ] });
        expect(linkShape(m)).toEqual(screenLinked);
        // dryRun も今のつながり（outline.relations の写し）の上で同じ答え
        const dry = await ok('fractal_database', { path: m.ordersPath, dryRun: true, ops: [{ op: 'unlink', column: '品目', node: 'A-001', targets: ['りんご'] }] });
        expect(dry.results[0]).toMatchObject({ unlinked: ['p1'], changed: true });
        expect(linkShape(m)).toEqual(screenLinked);
        expect(screenLinked.relations.rel1.pairs).toEqual(['r1-p1', 'r2-p4']);
        expect(screenLinked.products.map((x: any) => [x.name, x.type, x.side])).toEqual([['Outline', 'outliner', undefined], ['品目', 'dblink', 'b']]);
        expect(r.relationsChanged).toBe(true);
        expect(r.results[0]).toMatchObject({ op: 'link-column', id: r.refs.l, name: '品目', target: { outId: outIdOf(m.productsPath) } });
        expect(r.results[1]).toMatchObject({ linked: ['p1', 'p2'], changed: true });
        expect(await doctorProblems(m.note)).toEqual(before);
        // fractal_get が両側の値を返す（相手の .out は逆向きの列に）
        const go = await ok('fractal_get', { path: m.ordersPath });
        expect(go.nodes.find((x: any) => x.id === 'r1').dbLinks[r.refs.l].map((x: any) => x.text)).toEqual(['りんご']);
        const gp = await ok('fractal_get', { path: m.productsPath });
        const back = gp.columns.find((x: any) => x.type === 'dblink').id;
        expect(gp.nodes.find((x: any) => x.id === 'p4').dbLinks[back].map((x: any) => x.id)).toEqual(['r2']);

        // 列を消す: 画面のメニュー「Remove column」→ 確かめて消す（つながりごと）・MCP の remove-link-column
        await page.click(`${header(colId)} .outliner-col-menu-btn`);
        await page.locator('.outliner-col-ctx-menu .outliner-col-ctx-item', { hasText: 'Remove column' }).click();
        await page.locator('.outliner-dbrel-delete-dialog .outliner-dbrel-delete-confirm').click();
        await ui.pump();
        await ui.flushToDisk();
        const screenRemoved = linkShape(s);
        const g2 = await ok('fractal_get', { path: m.ordersPath });
        const r2 = await ok('fractal_database', { path: m.ordersPath, expectedHash: g2.contentHash, ops: [{ op: 'remove-link-column', column: '品目' }] });
        expect(r2.results[0]).toMatchObject({ op: 'remove-link-column', relationDeleted: true });
        expect(linkShape(m)).toEqual(screenRemoved);
        expect(screenRemoved.relations).toEqual({});
        expect(screenRemoved.orders.map((x: any) => x.id)).toEqual(['col_outliner']);
        expect(screenRemoved.products.map((x: any) => x.id)).toEqual(['col_outliner']);
        expect(await doctorProblems(m.note)).toEqual(before);
    });

    test('MDB-AC-3 a link to the outline itself makes the two columns in one .out (going and coming back) and links its own nodes; set-cell makes a cell exactly the given nodes and clear-cell unlinks all; hidden hides that column only; remove-link-column removes both columns and the relation', async () => {
        const m = mkRelNote('rel-self');
        const before = await doctorProblems(m.note);
        const r = await ok('fractal_database', { path: m.ordersPath, ops: [
            { op: 'link-column', ref: 's', name: '関連', target: m.ordersPath },
            { op: 'link', column: '$s', node: 'A-001', targets: ['A-002', 'A-003'] },
            { op: 'set-cell', node: 'A-002', column: '$s', value: ['A-003'] },
            { op: 'update-column', column: '$s', hidden: true },
        ] });
        let d = readJson(m.ordersPath);
        const dbl = d.columns.filter((x: any) => x.type === 'dblink');
        expect(dbl.map((x: any) => [x.name, x.side, !!x.hidden])).toEqual([['関連', 'a', true], ['関連', 'b', false]]);
        expect(dbl[0].relation).toBe(dbl[1].relation);
        const rel = relationsOf(m.note).relations[dbl[0].relation];
        expect(rel.a).toEqual({ outId: outIdOf(m.ordersPath), columnId: dbl[0].id });
        expect(rel.b).toEqual({ outId: outIdOf(m.ordersPath), columnId: dbl[1].id });
        expect(rel.pairs.map((p: any) => `${p.a}-${p.b}`)).toEqual(['r1-r2', 'r1-r3', 'r2-r3']);
        expect(r.results[0].self).toBe(true);
        expect(await doctorProblems(m.note)).toEqual(before);
        const r2 = await ok('fractal_database', { path: m.ordersPath, ops: [{ op: 'clear-cell', node: 'A-001', column: dbl[0].id }] });
        expect(r2.results[0]).toMatchObject({ changed: true });
        expect(relationsOf(m.note).relations[dbl[0].relation].pairs.map((p: any) => `${p.a}-${p.b}`)).toEqual(['r2-r3']);
        await ok('fractal_database', { path: m.ordersPath, ops: [{ op: 'remove-link-column', column: dbl[1].id }] });
        d = readJson(m.ordersPath);
        expect(d.columns.map((x: any) => x.id)).toEqual(['col_outliner']);
        expect(relationsOf(m.note).relations).toEqual({});
    });

    test('MDB-AC-3 the target and the column state: a target that is not there (NOT_FOUND) or in another note (INVALID), an old one-way column (read only until Fractal converts it; Remove column removes just that column and its cells), a column whose other .out is gone (read only; Remove column removes it with the relation), a disconnected column (read only; removed alone), a broken outline.relations (nothing about DB links is written) — and nothing is written when refused', async () => {
        const other = mkRelNote('rel-other');
        const m = mkRelNote('rel-state', {
            columns: [OUTLINE_COL,
                { id: 'c_old', type: 'dblink', name: '旧', width: 200, target: 'fractal://note/x/out/y' },
                { id: 'c_gone', type: 'dblink', name: '相手なし', width: 200, relation: 'rel_gone', side: 'a' },
                { id: 'c_cut', type: 'dblink', name: '切れた', width: 200, relation: 'rel_cut', side: 'a' }],
        });
        const ordersId = outIdOf(m.ordersPath);
        put(path.join(m.note, 'outline.relations'), JSON.stringify({ version: 1, relations: {
            rel_gone: { a: { outId: ordersId, columnId: 'c_gone' }, b: { outId: 'nothere', columnId: 'c_x' }, pairs: [{ a: 'r1', b: 'x1' }] },
        } }, null, 2));
        const d0 = readJson(m.ordersPath);
        d0.nodes.r1.columnValues = { c_old: ['y1'] };
        fs.writeFileSync(m.ordersPath, JSON.stringify(d0, null, 2));
        const files = () => [hashOf(m.ordersPath), hashOf(m.productsPath), hashOf(path.join(m.note, 'outline.relations'))];
        const h0 = files();
        const err = (ops: any[]) => fail('fractal_database', { path: m.ordersPath, ops });
        expect((await err([{ op: 'link-column', name: 'x', target: '無い' }])).code).toBe('NOT_FOUND');
        expect((await err([{ op: 'link-column', name: 'x', target: other.productsPath }])).code).toBe('INVALID');
        expect((await err([{ op: 'link', column: '旧', node: 'r1', targets: ['p1'] }])).code).toBe('INVALID');
        expect((await err([{ op: 'link', column: '相手なし', node: 'r1', targets: ['p1'] }])).code).toBe('INVALID');
        expect((await err([{ op: 'link', column: '切れた', node: 'r1', targets: ['p1'] }])).code).toBe('INVALID');
        expect((await err([{ op: 'remove-column', column: '旧' }])).code).toBe('INVALID');   // DB リンク列は remove-link-column
        expect(files()).toEqual(h0);
        // 古い形・切れた列はこの列だけ消す（値も）・相手の無い列はつながりごと
        const r = await ok('fractal_database', { path: m.ordersPath, ops: [
            { op: 'remove-link-column', column: '旧' },
            { op: 'remove-link-column', column: '切れた' },
            { op: 'remove-link-column', column: '相手なし' },
        ] });
        expect(r.results.map((x: any) => x.relationDeleted)).toEqual([false, false, true]);
        const d = readJson(m.ordersPath);
        expect(d.columns.map((x: any) => x.id)).toEqual(['col_outliner']);
        expect(d.nodes.r1.columnValues || {}).toEqual({});
        expect(relationsOf(m.note).relations).toEqual({});
        // 壊れた outline.relations: DB リンクは書かない（画面も「読めません」）。ほかの op はふつうに書ける
        put(path.join(m.note, 'outline.relations'), '{ broken');
        const h1 = files();
        expect((await err([{ op: 'link-column', name: 'x', target: '商品' }])).code).toBe('INVALID');
        expect(files()).toEqual(h1);
        await ok('fractal_database', { path: m.ordersPath, ops: [{ op: 'add-column', type: 'text', name: 'メモ' }] });
        expect(fs.readFileSync(path.join(m.note, 'outline.relations'), 'utf8')).toBe('{ broken');
    });
});

// ═══════════════════════════════ MDB-AC-4 fractal_get ═══════════════════════════════

/** 画面に出るものを全部持つ .out（表示の設定・列・選択肢（消した選択肢の id が残るセル）・自動の親（古い自分の日付）・依存関係（親と子 = 使っていない）） */
function allData(): any {
    return {
        version: 1, title: 'All', rootIds: ['p', 'q', 't'], viewMode: 'database', taskMode: true, taskScope: 'all', taskFilter: 'active',
        pinnedTags: ['#a', '#b'], searchFocusMode: true,
        gantt: { show: true, scale: 'week', start: 'c_s', end: 'c_e', assignee: 'c_who' },
        columns: [
            { id: 'col_outliner', type: 'outliner', name: 'Outline', width: 300 },
            { id: 'c_t', type: 'text', name: 'メモ', width: 200 },
            { id: 'c_s', type: 'date', name: '開始日', width: 140 },
            { id: 'c_e', type: 'date', name: '終了日', width: 140 },
            { id: 'c_dt', type: 'datetime', name: '日時', width: 180 },
            { id: 'c_who', type: 'multiselect', name: '担当者', width: 160, options: [{ id: 'o_ana', label: '@ana', color: 'red' }, { id: 'o_bo', label: '@bo', color: 'blue' }] },
        ],
        nodes: {
            p: N('p', null, ['a', 'b'], 'Phase', { checked: false, columnValues: { c_s: '2026-01-01', c_e: '2026-01-02' }, gantt: { auto: true } }),
            a: N('a', 'p', [], 'A', { checked: false, columnValues: { c_s: '2026-12-07', c_e: '2026-12-09', c_who: ['o_ana', 'o_gone'], c_t: 'memo' } }),
            b: N('b', 'p', [], 'B', { checked: false, columnValues: { c_s: '2026-12-10', c_e: '2026-12-14', c_dt: '2026-12-10T09:30', c_who: ['o_bo'] }, gantt: { deps: ['a', 'p'] } }),
            q: N('q', null, [], 'Q', { checked: false, columnValues: { c_s: '2026-12-15', c_e: '2026-12-16' }, gantt: { deps: ['b'] } }),
            t: N('t', null, [], 'T', { checked: false }),
        },
    };
}

test.describe('MDB-AC-4 fractal_get returns what the screen shows', () => {
    test.use({ viewport: { width: 1800, height: 800 } });

    test('MDB-AC-4 fractal_get of a .out returns the columns with options, each node\'s cells as the table shows them (an auto parent\'s dates from its children, only options that exist), viewMode / taskScope / taskFilter / pinnedTags / searchFocusMode, the chart settings and each node\'s deps / unusedDeps / auto — the same as the real screen shows', async ({ page }) => {
        const data = allData();
        const { paths } = mkNote('get', { all: data });
        const g = await ok('fractal_get', { path: paths.all });
        expect(g).toMatchObject({ viewMode: 'database', taskMode: true, taskScope: 'all', taskFilter: 'active', pinnedTags: ['#a', '#b'], searchFocusMode: true });
        expect(g.columns).toEqual(data.columns);
        expect(g.gantt).toEqual({ show: true, scale: 'week', start: 'c_s', end: 'c_e', assignee: 'c_who' });
        const flat: Record<string, any> = {};
        const walk = (ns: any[]) => ns.forEach((x) => { flat[x.id] = x; walk(x.children || []); });
        walk(g.nodes);
        expect(flat.p.columnValues).toEqual({ c_s: '2026-12-07', c_e: '2026-12-14' });
        expect(flat.p.gantt).toEqual({ start: '2026-12-07', end: '2026-12-14', parent: 'auto', auto: true });
        expect(flat.a.columnValues).toEqual({ c_t: 'memo', c_s: '2026-12-07', c_e: '2026-12-09', c_who: ['o_ana'] });
        expect(flat.b.gantt).toEqual({ start: '2026-12-10', end: '2026-12-14', deps: ['a', 'p'], unusedDeps: [{ id: 'p', reason: 'family' }] });
        expect(flat.q.gantt).toEqual({ start: '2026-12-15', end: '2026-12-16', deps: ['b'] });
        expect(flat.t.columnValues).toBeUndefined();

        // 本物の画面で同じ .out を開いて、表のセル・欄のバーと矢印・表示の設定を読む
        await bootScreen(page, data, 'all.out');
        await expect(page.locator('.outliner-gantt')).toHaveAttribute('data-scale', 'week');
        expect(await page.evaluate(() => (window as any).Outliner.getViewMode())).toBe('database');
        const shown = await page.evaluate(() => {
            const out: Record<string, Record<string, unknown>> = {};
            document.querySelectorAll('.outliner-tree > [data-node-id][data-col-id]').forEach((el: any) => {
                let v: unknown = null;
                if (el.classList.contains('outliner-cell-text')) { v = el.textContent; }
                else if (el.classList.contains('outliner-cell-date')) { v = (el.querySelector('.outliner-cell-date-display') || {}).textContent || ''; }
                else if (el.classList.contains('outliner-cell-multiselect')) { v = Array.from(el.querySelectorAll('.outliner-chip')).map((x: any) => x.textContent.replace(/×$/, '')); }
                (out[el.dataset.nodeId] = out[el.dataset.nodeId] || {})[el.dataset.colId] = v;
            });
            return out;
        });
        const opt = (id: string) => data.columns[5].options.find((o: any) => o.id === id).label;
        for (const id of ['p', 'a', 'b', 'q', 't']) {
            const cv = flat[id].columnValues || {};
            expect(shown[id], id).toEqual({
                c_t: cv.c_t || '', c_s: cv.c_s || '', c_e: cv.c_e || '', c_dt: (cv.c_dt || '').replace('T', ' '), c_who: (cv.c_who || []).map(opt),
            });
            const bar = page.locator(`.outliner-gantt-bar[data-gantt-id="${id}"]`);
            if (flat[id].gantt && flat[id].gantt.start) {
                await expect(bar).toHaveAttribute('data-start', flat[id].gantt.start);
                await expect(bar).toHaveAttribute('data-end', flat[id].gantt.end);
            } else {
                await expect(bar).toHaveCount(0);
            }
        }
        const links = await page.evaluate(() => Array.from(document.querySelectorAll('path.outliner-gantt-link')).map((x) => `${x.getAttribute('data-from')}>${x.getAttribute('data-to')}${x.classList.contains('is-invalid') ? '!' : ''}`).sort());
        const fromGet = Object.values(flat).flatMap((x: any) => ((x.gantt && x.gantt.deps) || []).map((d: string) => `${d}>${x.id}${(x.gantt.unusedDeps || []).some((u: any) => u.id === d) ? '!' : ''}`)).sort();
        expect(links).toEqual(fromGet);
    });

    test('MDB-AC-4 a chart setting removed by fractal_database is not brought back from the old file (gantt is written by the model — MODEL_OWNED): hiding the chart and going back to the day scale leaves no gantt in the .out', async () => {
        const data = dbData();
        data.gantt = { show: true, scale: 'week' };
        const { paths } = mkNote('owned', { db: data });
        const r = await ok('fractal_database', { path: paths.db, ops: [{ op: 'gantt', show: false, scale: 'day' }] });
        expect(r.results[0]).toMatchObject({ show: false, scale: 'day' });
        expect(readJson(paths.db).gantt).toBeUndefined();
        const g = await ok('fractal_get', { path: paths.db });
        expect(g.gantt).toMatchObject({ show: false, scale: 'day' });
    });
});

// ═══════════════════════════════ MDB-AC-6 全部か何も書かないか・CONFLICT・strict・上限 ═══════════════════════════════

test.describe('MDB-AC-6 all or nothing, CONFLICT, strict arguments and limits', () => {
    test('MDB-AC-6 when an op fails nothing is written — this .out, the other .out with its reverse column and outline.relations (link-column and link had already written them) all stay as they were, with no temporary files left; dryRun writes nothing and returns no contentHash', async () => {
        const m = mkRelNote('atomic');
        const relPath = path.join(m.note, 'outline.relations');
        const snap = () => [hashOf(m.ordersPath), hashOf(m.productsPath), hashOf(relPath), fs.readdirSync(m.note).sort().join('|')];
        const s0 = snap();
        const g = await ok('fractal_get', { path: m.ordersPath });
        const e = await fail('fractal_database', { path: m.ordersPath, expectedHash: g.contentHash, ops: [
            { op: 'link-column', ref: 'l', name: '品目', target: '商品' },
            { op: 'link', column: '$l', node: 'A-001', targets: ['りんご'] },
            { op: 'add-column', type: 'text', name: 'X' },
            { op: 'remove-column', column: 'nope' },
        ] });
        expect(e).toMatchObject({ code: 'NOT_FOUND', opIndex: 3, op: 'remove-column' });
        expect(snap()).toEqual(s0);
        // 相手のノードが無い（host の正典が書いたあとで失敗）
        const e2 = await fail('fractal_database', { path: m.ordersPath, ops: [
            { op: 'link-column', ref: 'l', name: '品目', target: '商品' },
            { op: 'link', column: '$l', node: 'A-001', targets: ['無い商品'] },
        ] });
        expect(e2).toMatchObject({ code: 'NOT_FOUND', opIndex: 1 });
        expect(snap()).toEqual(s0);
        // dryRun: 結果は返すが書かない・contentHash は返さない
        const d = await ok('fractal_database', { path: m.ordersPath, dryRun: true, ops: [
            { op: 'link-column', ref: 'l', name: '品目', target: '商品' },
            { op: 'link', column: '$l', node: 'A-001', targets: ['りんご'] },
        ] });
        expect(d.contentHash).toBeUndefined();
        expect(d.results.map((x: any) => x.op)).toEqual(['link-column', 'link']);
        expect(d.results[1]).toMatchObject({ linked: ['p1'], changed: true });
        expect(snap()).toEqual(s0);
        expect((await ok('fractal_get', { path: m.ordersPath })).contentHash).toBe(g.contentHash);
    });

    test('MDB-AC-6 a stale contentHash is CONFLICT; unknown arguments at the top and in an op, and unknown ops, are refused; "__proto__" works as a ref name', async () => {
        const { paths } = mkNote('strict', { db: dbData() });
        const p = paths.db;
        const g = await ok('fractal_get', { path: p });
        expect((await fail('fractal_database', { path: p, expectedHash: 'deadbeefdeadbeef', ops: [{ op: 'add-column', type: 'text', name: 'X' }] })).code).toBe('CONFLICT');
        expect((await fail('fractal_database', { path: p, dryrun: true, ops: [{ op: 'add-column', type: 'text', name: 'X' }] })).message).toMatch(/dryrun/);
        expect((await fail('fractal_database', { path: p, ops: [{ op: 'add-column', type: 'text', name: 'X', colour: 'red' }] })).message).toMatch(/colour/);
        expect((await fail('fractal_database', { path: p, ops: [{ op: 'add-row', name: 'X' }] })).message).toMatch(/op|discriminator|Invalid/i);
        expect((await fail('fractal_database', { path: p, ops: [{ op: 'gantt', scale: 'quarter' }] })).message).toMatch(/quarter|scale|enum/i);
        expect((await fail('fractal_database', { path: p, ops: [] })).code).toBe('INVALID');
        expect(hashOf(p)).toBe(g.contentHash);
        const r = await ok('fractal_database', { path: p, expectedHash: g.contentHash, ops: [
            { op: 'add-column', ref: '__proto__', type: 'text', name: 'P' },
            { op: 'set-cell', node: 'n1', column: '$__proto__', value: 'v' },
        ] });
        const id = Object.getOwnPropertyDescriptor(r.refs, '__proto__')?.value;
        expect(id).toMatch(/^col_[a-z0-9]+$/);
        expect(readJson(p).nodes.n1.columnValues[id]).toBe('v');
        expect(r.contentHash).toBe(hashOf(p));
    });

    test('MDB-AC-6 limits (refused with INVALID and nothing written): 1000 ops, column names 200, text cells 100000, option labels 200, width 10000, 500 columns (an .out that already has more can still be written without adding), 1000 options per column, 10000 link targets', async () => {
        const { paths } = mkNote('limits', { db: dbData() });
        const p = paths.db;
        const h0 = hashOf(p);
        const many = Array.from({ length: 1001 }, () => ({ op: 'clear-cell', node: 'n1', column: 'c_t' }));
        expect((await fail('fractal_database', { path: p, ops: many })).message).toMatch(/1000/);
        const code = async (ops: any[]) => (await fail('fractal_database', { path: p, ops })).code;
        expect(await code([{ op: 'add-column', type: 'text', name: 'x'.repeat(201) }])).toBe('INVALID');
        expect(await code([{ op: 'set-cell', node: 'n1', column: 'c_t', value: 'x'.repeat(100001) }])).toBe('INVALID');
        expect(await code([{ op: 'add-option', column: 'c_m', label: 'x'.repeat(201) }])).toBe('INVALID');
        expect(await code([{ op: 'update-column', column: 'c_t', width: 10001 }])).toBe('INVALID');
        const labels = Array.from({ length: 1001 }, (_, i) => `o${i}`);
        expect(await code([{ op: 'set-cell', node: 'n1', column: 'c_m', value: labels, create: true }])).toBe('INVALID');
        expect((await fail('fractal_database', { path: p, ops: [{ op: 'link', column: 'c_t', node: 'n1', targets: Array.from({ length: 10001 }, (_, i) => `t${i}`) }] })).message).toMatch(/10000/);
        expect(hashOf(p)).toBe(h0);
        await ok('fractal_database', { path: p, ops: [{ op: 'set-cell', node: 'n1', column: 'c_t', value: 'x'.repeat(100000) }, { op: 'update-column', column: 'c_t', width: 10000 }] });
        // 500 列
        const wide = dbData();
        for (let i = wide.columns.length; i < 500; i++) { wide.columns.push({ id: `w${i}`, type: 'text', name: `W${i}`, width: 200 }); }
        const { paths: wp } = mkNote('wide', { db: wide });
        expect((await fail('fractal_database', { path: wp.db, ops: [{ op: 'add-column', type: 'text', name: 'X' }] })).code).toBe('INVALID');
        await ok('fractal_database', { path: wp.db, ops: [{ op: 'remove-column', column: 'w499' }, { op: 'add-column', type: 'text', name: 'X' }] });
        const wider = dbData();
        for (let i = wider.columns.length; i < 600; i++) { wider.columns.push({ id: `w${i}`, type: 'text', name: `W${i}`, width: 200 }); }
        const { paths: wp2 } = mkNote('wider', { db: wider });
        await ok('fractal_database', { path: wp2.db, ops: [{ op: 'set-cell', node: 'n1', column: 'w599', value: 'ok' }] });
        expect((await fail('fractal_database', { path: wp2.db, ops: [{ op: 'add-column', type: 'text', name: 'X' }] })).code).toBe('INVALID');
    });
});

// ═══════════════════════════════ MDB-AC-7 plugin の説明 ═══════════════════════════════

test.describe('MDB-AC-7 the plugin documents fractal_database', () => {
    const PLUGIN = path.join(ROOT, 'agent-capability', 'plugin');
    const read = (rel: string) => fs.readFileSync(path.join(PLUGIN, rel), 'utf8');
    const OPS = ['add-column', 'update-column', 'remove-column', 'set-cell', 'clear-cell', 'add-option', 'update-option', 'remove-option', 'gantt', 'set-dates',
        'clear-dates', 'parent-mode', 'add-dep', 'remove-dep', 'assign', 'link-column', 'link', 'unlink', 'remove-link-column'];
    const STALE = [/MCP からも書かない/, /付け外しできません/, /outline\.relations[^。\n]*MCP[^。\n]*書かない/];

    test('MDB-AC-7 SKILL.md, references/structure.md and references/database.md describe fractal_database with every op and examples, and no longer say MCP does not write outline.relations / cannot link', async () => {
        const skill = read('skills/fractal/SKILL.md');
        const structure = read('skills/fractal/references/structure.md');
        const database = read('skills/fractal/references/database.md');
        expect(skill).toContain('fractal_database');
        expect(skill).toContain('references/database.md');
        expect(structure).toContain('fractal_database');
        expect(structure).toContain('outline.relations` は手で書かない');
        for (const op of OPS) { expect(database, op).toContain('`' + op + '`'); }
        expect(database).toContain('## 例');
        for (const [name, text] of [['SKILL.md', skill], ['structure.md', structure], ['database.md', database]] as const) {
            for (const re of STALE) { expect(text, `${name}: ${re}`).not.toMatch(re); }
        }
    });

    test('MDB-AC-7 the server: fractal_database is listed with every op and an example, the instructions name it, fractal_get describes columnValues / gantt / dbLinks, fractal_structure returns database.md as a second block, and fractal_get\'s hint no longer says MCP cannot link', async () => {
        const fresh = new McpTestClient({ FRACTAL_TRASH_DIR: trashDir });
        try {
            const init = await fresh.init();
            expect(init.result.instructions).toContain('fractal_database');
            const tools = (await fresh.request('tools/list', {})).result.tools as any[];
            const db = tools.find((t) => t.name === 'fractal_database');
            expect(db).toBeTruthy();
            for (const op of OPS) { expect(db.description, op).toContain(op); }
            expect(db.description).toMatch(/例/);
            expect(db.annotations).toMatchObject({ destructiveHint: true });
            expect(Object.keys(db.inputSchema.properties).sort()).toEqual(['dryRun', 'expectedHash', 'match', 'ops', 'path']);
            const get = tools.find((t) => t.name === 'fractal_get');
            for (const w of ['columnValues', 'gantt', 'dbLinks']) { expect(get.description, w).toContain(w); }
            for (const t of tools) { for (const re of STALE) { expect(t.description, `${t.name}: ${re}`).not.toMatch(re); } }
            const st = await fresh.call('fractal_structure', {});
            expect(st.content).toHaveLength(2);
            expect(st.content[1].text).toBe(read('skills/fractal/references/database.md'));
            // DB リンクのある .out の fractal_get の hint
            const m = mkRelNote('hint');
            await ok('fractal_database', { path: m.ordersPath, ops: [{ op: 'link-column', name: '品目', target: '商品' }] });
            const g = await fresh.call('fractal_get', { path: m.ordersPath });
            expect(g.json.hint).toContain('fractal_database');
            for (const re of STALE) { expect(g.json.hint).not.toMatch(re); }
        } finally { fresh.close(); }
    });
});

// ═══════════════════════════════ 2026-12-16 の見直し（MDB-AC-1 / 2 / 4 / 6 / 7） ═══════════════════════════════

/** 選択肢の列（#未着手・#進行中・#完了）と、本文が Object.prototype の名前のノード・名前が "$" で始まる列のある .out */
function reviewData(): any {
    return {
        version: 1, title: 'Review', rootIds: ['n1', 'n2', 'k1', 'k2', 'k3', 'k4', 'k5'], viewMode: 'database',
        columns: [
            { id: 'col_outliner', type: 'outliner', name: 'Outline', width: 300 },
            { id: 'c_st', type: 'multiselect', name: '状態', width: 200, options: [
                { id: 'o_todo', label: '#未着手', color: 'red' }, { id: 'o_doing', label: '#進行中', color: 'orange' }, { id: 'o_done', label: '#完了', color: 'yellow' }] },
            { id: 'c_price', type: 'text', name: '$price', width: 200 },
            { id: 'c_memo', type: 'text', name: 'メモ', width: 200 },
        ],
        nodes: {
            n1: N('n1', null, [], '設計'),
            n2: N('n2', null, [], '実装'),
            k1: N('k1', null, [], 'constructor'),
            k2: N('k2', null, [], 'toString'),
            k3: N('k3', null, [], '__proto__'),
            k4: N('k4', null, [], 'hasOwnProperty'),
            k5: N('k5', null, [], 'valueOf'),
        },
    };
}
const REVIEW_COLS = ['col_outliner', 'c_st', 'c_price', 'c_memo'];

/** 選択モードのセルに text/plain を貼る（受け口の paste — 画面の Cmd+V と同じ道） */
async function pasteIntoSelectedCell(page: Page, nodeId: string, colId: string, text: string): Promise<void> {
    await tableCell(page, nodeId, colId).click();
    await expect(tableCell(page, nodeId, colId)).toHaveClass(/is-cell-selected/);
    await page.evaluate((t) => {
        const el = document.activeElement as HTMLElement;
        const ev = new ClipboardEvent('paste', { clipboardData: new DataTransfer(), bubbles: true, cancelable: true });
        ev.clipboardData!.setData('text/plain', t);
        el.dispatchEvent(ev);
    }, text);
}

test.describe('MDB-AC-1 2026-12-16 review: option text like the paste, nodes named like Object.prototype, names starting with "$"', () => {
    test.use({ viewport: { width: 1600, height: 800 } });

    test('MDB-AC-1 a text value for a Multi-select cell is split like the screen\'s paste (spaces, ",", "、" — canonical splitOptionText) and matched to the options: the real screen\'s paste of "未着手, 進行中、完了" and set-cell with the same text give the same cell; create: true makes only the missing words (one option each — not "#未着手,-進行中"); a list keeps one name per item; assign takes a text the same way', async ({ page }) => {
        await bootScreen(page, reviewData(), 'review.out');
        await countCalls(page, 'db');
        await pasteIntoSelectedCell(page, 'n1', 'c_st', '未着手, 進行中、完了');
        await expect.poll(async () => ((await screenSaved(page)).nodes.n1.columnValues || {}).c_st).toEqual(['o_todo', 'o_doing', 'o_done']);
        expect((await calls(page))['db.optionIdsFromText'] || 0, '画面の貼り付けは正典 optionIdsFromText を通る').toBeGreaterThan(0);
        const screen = await screenSaved(page);

        const { saved, res, p } = await viaMcp(reviewData(), [{ op: 'set-cell', node: '設計', column: '状態', value: '未着手, 進行中、完了' }], 'review');
        expect(shape(saved, REVIEW_COLS)).toEqual(shape(screen, REVIEW_COLS));
        expect(res.results[0]).toMatchObject({ value: ['o_todo', 'o_doing', 'o_done'], changed: true });
        // create: true は無い語だけを 1 つずつ作る・並びは 1 つずつが名前（空白は -）
        const r = await ok('fractal_database', { path: p, ops: [
            { op: 'set-cell', node: '実装', column: '状態', value: '未着手 新規，レビュー', create: true },
            { op: 'set-cell', node: 'n1', column: '状態', value: ['Big Task'], create: true },
        ] });
        const d = readJson(p);
        const st = d.columns.find((c: any) => c.id === 'c_st');
        expect(st.options.map((o: any) => o.label)).toEqual(['#未着手', '#進行中', '#完了', '#新規', '#レビュー', '#Big-Task']);
        expect(st.options.some((o: any) => /,|、|，/.test(o.label))).toBe(false);
        expect(r.results[0].value).toEqual(['o_todo', st.options[3].id, st.options[4].id]);
        expect(d.nodes.n1.columnValues.c_st).toEqual([st.options[5].id]);
        // 無い語は create が無ければ NOT_FOUND（黙って捨てない — 画面の貼り付けは捨てる）
        expect((await fail('fractal_database', { path: p, ops: [{ op: 'set-cell', node: 'n2', column: '状態', value: '完了, 無い語' }] })).code).toBe('NOT_FOUND');
        // assign（担当者）も同じ
        const ga = mkNote('assign', { plan: ganttPlan(true) });
        const a = await ok('fractal_database', { path: ga.paths.plan, ops: [
            { op: 'gantt', columnNames: JA_NAMES },
            { op: 'assign', node: 'Test', assignees: 'ana, bo、ana', create: true },
        ] });
        expect(a.results[1]).toMatchObject({ assignees: ['#ana', '#bo'], changed: true });
    });

    test('MDB-AC-1 nodes whose text is "constructor" / "toString" / "__proto__" / "hasOwnProperty" / "valueOf" are found by their text (not taken as ids from Object.prototype) — set-cell, set-dates and fractal_get node', async () => {
        const { paths } = mkNote('proto', { r: reviewData() });
        const p = paths.r;
        const names = ['constructor', 'toString', '__proto__', 'hasOwnProperty', 'valueOf'];
        const r = await ok('fractal_database', { path: p, ops: names.map((n) => ({ op: 'set-cell', node: n, column: 'メモ', value: `memo ${n}` })) });
        expect(r.results.map((x: any) => [x.node, x.changed])).toEqual([['k1', true], ['k2', true], ['k3', true], ['k4', true], ['k5', true]]);
        const d = readJson(p);
        expect(names.map((n, i) => d.nodes[`k${i + 1}`].columnValues.c_memo)).toEqual(names.map((n) => `memo ${n}`));
        expect(Object.keys(d.nodes).sort()).toEqual(['k1', 'k2', 'k3', 'k4', 'k5', 'n1', 'n2']);
        const sd = await ok('fractal_database', { path: p, ops: [
            { op: 'gantt', columnNames: JA_NAMES },
            { op: 'set-dates', node: 'constructor', start: '2026-12-01', end: '2026-12-02' },
            { op: 'set-dates', node: '__proto__', start: '2026-12-03', end: '2026-12-04' },
            { op: 'add-dep', from: 'constructor', to: '__proto__' },
        ] });
        expect(sd.results.slice(1).map((x: any) => x.node || x.to)).toEqual(['k1', 'k3', 'k3']);
        expect(readJson(p).nodes.k3.gantt).toEqual({ deps: ['k1'] });
        const g = await ok('fractal_get', { path: p, node: 'toString' });
        expect(g.focus.id).toBe('k2');
        expect(g.nodes.map((x: any) => x.id)).toEqual(['k2']);
    });

    test('MDB-AC-1 a column or option whose name (or id) starts with "$" is written "$$…" ("$$price" = the column named "$price"; "$price" is a ref — without that ref it is NOT_FOUND with the hint); with a ref named "price" in the same call, "$price" is the ref and "$$price" the named column', async () => {
        const { paths } = mkNote('dollar', { r: reviewData() });
        const p = paths.r;
        const miss = await fail('fractal_database', { path: p, ops: [{ op: 'set-cell', node: 'n1', column: '$price', value: '100' }] });
        expect(miss.code).toBe('NOT_FOUND');
        expect(miss.message).toContain('$$price');
        const r = await ok('fractal_database', { path: p, ops: [
            { op: 'set-cell', node: 'n1', column: '$$price', value: '100' },
            { op: 'update-column', column: '$$price', width: 260 },
            { op: 'add-column', ref: 'price', type: 'text', name: '単価', after: '$$price' },
            { op: 'set-cell', node: 'n2', column: '$price', value: 'ref の列' },
            { op: 'set-cell', node: 'n2', column: '$$price', value: '200' },
            { op: 'add-option', column: '状態', label: '$vip', ref: 'v' },
            { op: 'set-cell', node: 'n2', column: '状態', value: ['$$vip'] },
        ] });
        const d = readJson(p);
        expect(d.nodes.n1.columnValues.c_price).toBe('100');
        expect(d.nodes.n2.columnValues.c_price).toBe('200');
        expect(d.nodes.n2.columnValues[r.refs.price]).toBe('ref の列');
        expect(d.columns.map((c: any) => c.name)).toEqual(['Outline', '状態', '$price', '単価', 'メモ']);
        expect(d.columns.find((c: any) => c.id === 'c_price').width).toBe(260);
        expect(r.results[5].label).toBe('#$vip');
        expect(d.nodes.n2.columnValues.c_st).toEqual([r.refs.v]);
    });
});

/** Date & Time の開始日・終了日の列の計画（a → b の依存。ガントの欄を出している） */
function datetimePlan(): any {
    return {
        version: 1, title: 'DT', rootIds: ['a', 'b'], viewMode: 'database', gantt: { show: true, start: 'c_ds', end: 'c_de' },
        columns: [
            { id: 'col_outliner', type: 'outliner', name: 'Outline', width: 260 },
            { id: 'c_ds', type: 'datetime', name: '開始', width: 180 },
            { id: 'c_de', type: 'datetime', name: '終了', width: 180 },
        ],
        nodes: {
            a: N('a', null, [], 'Design', { columnValues: { c_ds: '2026-12-07T09:30', c_de: '2026-12-09T18:00' } }),
            b: N('b', null, [], 'Build', { columnValues: { c_ds: '2026-12-10T09:00', c_de: '2026-12-11T18:00' }, gantt: { deps: ['a'] } }),
        },
    };
}
const DT_COLS = ['col_outliner', 'c_ds', 'c_de'];

test.describe('MDB-AC-2 2026-12-16 review: Date & Time columns and the columns a dependency adds', () => {
    test.use({ viewport: { width: 1800, height: 800 } });

    test('MDB-AC-2 set-dates on Date & Time Gantt columns writes the time too: typing the start and the end (with times) in the real table and set-dates with the same date-times give the same .out — the later task is pushed the same way, keeping its times; days keeps the times; a date without a time keeps the cell\'s time; a start time after the end on the same day is refused', async ({ page }) => {
        await bootScreen(page, datetimePlan(), 'dt.out');
        await expect(page.locator('.outliner-gantt')).toHaveCount(1);
        await typeInDateCell(page, 'a', 'c_ds', '202612080800');
        await typeInDateCell(page, 'a', 'c_de', '202612102000');
        const screen = await screenSaved(page);
        expect(screen.nodes.a.columnValues).toMatchObject({ c_ds: '2026-12-08T08:00', c_de: '2026-12-10T20:00' });

        // 担当者の列はまだ無い — 画面は表示の言語の名前で足す（MCP は columnNames — 説明のとおり先に置く）
        const { saved, res, p } = await viaMcp(datetimePlan(), [
            { op: 'gantt', columnNames: JA_NAMES },
            { op: 'set-dates', node: 'Design', start: '2026-12-08T08:00' },
            { op: 'set-dates', node: 'Design', end: '2026-12-10T20:00' },
        ], 'dt');
        expect(shape(saved, DT_COLS)).toEqual(shape(screen, DT_COLS));
        expect(saved.nodes.b.columnValues).toEqual({ c_ds: '2026-12-11T09:00', c_de: '2026-12-12T18:00' });   // 後ろへ押した・時刻はそのまま
        expect(res.results[1]).toMatchObject({ start: '2026-12-08T08:00', end: '2026-12-09T18:00', changed: true });
        expect(res.results[2]).toMatchObject({ start: '2026-12-08T08:00', end: '2026-12-10T20:00', changed: true, moved: ['b'] });
        const r = await ok('fractal_database', { path: p, ops: [
            { op: 'set-dates', node: 'Build', days: 2 },
            { op: 'set-dates', node: 'Build', start: '2026-12-14', end: '2026-12-15T07:15' },
            { op: 'set-dates', node: 'Build', start: '2026-12-14 06:05' },
        ] });
        expect(r.results.map((x: any) => [x.start, x.end])).toEqual([
            ['2026-12-13T09:00', '2026-12-14T18:00'], ['2026-12-14T09:00', '2026-12-15T07:15'], ['2026-12-14T06:05', '2026-12-15T07:15'],
        ]);
        expect(readJson(p).nodes.b.columnValues).toEqual({ c_ds: '2026-12-14T06:05', c_de: '2026-12-15T07:15' });
        expect((await fail('fractal_database', { path: p, ops: [{ op: 'set-dates', node: 'Build', start: '2026-12-15T09:00', end: '2026-12-15T08:00' }] })).code).toBe('INVALID');
        expect((await fail('fractal_database', { path: p, ops: [{ op: 'set-dates', node: 'Build', start: '2026-12-15T25:00' }] })).code).toBe('INVALID');
        // Date の列は日付だけ（時刻は画面の貼り付けと同じく書かない）
        const gp = mkNote('dateonly', { plan: ganttPlan(true) });
        const r2 = await ok('fractal_database', { path: gp.paths.plan, ops: [{ op: 'set-dates', node: 'Test', start: '2026-12-15T09:00', end: '2026-12-16T18:00' }] });
        expect(r2.results[0]).toMatchObject({ start: '2026-12-15', end: '2026-12-16' });
        expect(readJson(gp.paths.plan).nodes.c.columnValues).toMatchObject({ c_s: '2026-12-15', c_e: '2026-12-16' });
    });

    test('MDB-AC-2 a dependency alone (add-dep on an .out without Gantt columns) adds the same columns as the real screen\'s 「ガントチャート」 button — start, end and the assignee (canonical addLink → materialize, the same as linking bars on the screen) — with the names given in columnNames', async ({ page }) => {
        const plain = () => ({
            version: 1, title: 'Plain', rootIds: ['x', 'y'], viewMode: 'database',
            columns: [{ id: 'col_outliner', type: 'outliner', name: 'Outline', width: 260 }],
            nodes: { x: N('x', null, [], 'X'), y: N('y', null, [], 'Y') },
        });
        await bootScreen(page, plain(), 'plain.out');
        await page.locator('.outliner-gantt-toggle-btn').click();
        await expect(page.locator('.outliner-gantt')).toHaveCount(1);
        const screen = await screenSaved(page);
        const { saved, res } = await viaMcp(plain(), [{ op: 'gantt', columnNames: JA_NAMES }, { op: 'add-dep', from: 'X', to: 'Y' }], 'plain');
        const cols = (d: any) => d.columns.map((c: any) => [c.id, c.type, c.name, c.width]);
        expect(cols(saved)).toEqual(cols(screen));
        expect(cols(saved).map((c: any) => c[2])).toEqual(['Outline', '開始日', '終了日', '担当者']);
        expect({ start: saved.gantt.start, end: saved.gantt.end, assignee: saved.gantt.assignee }).toEqual({ start: screen.gantt.start, end: screen.gantt.end, assignee: screen.gantt.assignee });
        expect(saved.nodes.y.gantt).toEqual({ deps: ['x'] });
        expect(res.columns.added).toEqual(['col_gantt_start', 'col_gantt_end', 'col_gantt_assignee']);
    });
});

test.describe('MDB-AC-4 2026-12-16 review: the chart settings of an .out whose columns are not assigned yet', () => {
    test.use({ viewport: { width: 1800, height: 800 } });

    test('MDB-AC-4 with the chart shown but no columns assigned, fractal_get returns the columns the screen uses (the same names — 開始日 / 終了日 / 担当者 — canonical planColumns) and each node\'s dates from them (an auto parent from its children) — the same as the real screen\'s bars', async ({ page }) => {
        const data = {
            version: 1, title: 'Unassigned', rootIds: ['p', 'z'], viewMode: 'database', gantt: { show: true },
            columns: [
                { id: 'col_outliner', type: 'outliner', name: 'Outline', width: 260 },
                { id: 'c_s', type: 'date', name: '開始日', width: 140 },
                { id: 'c_e', type: 'date', name: '終了日', width: 140 },
                { id: 'c_w', type: 'multiselect', name: '担当者', width: 160, options: [{ id: 'o_a', label: '@ana', color: 'red' }] },
            ],
            nodes: {
                p: N('p', null, ['a', 'b'], 'Phase'),
                a: N('a', 'p', [], 'A', { columnValues: { c_s: '2026-12-01', c_e: '2026-12-03', c_w: ['o_a'] } }),
                b: N('b', 'p', [], 'B', { columnValues: { c_s: '2026-12-04', c_e: '2026-12-05' } }),
                z: N('z', null, [], 'Z', { columnValues: { c_s: '2026-12-06', c_e: '2026-12-07' } }),
            },
        };
        const { paths } = mkNote('unassigned', { u: data });
        const g = await ok('fractal_get', { path: paths.u });
        expect(g.gantt).toEqual({ show: true, scale: 'day', start: 'c_s', end: 'c_e', assignee: 'c_w' });
        const flat: Record<string, any> = {};
        const walk = (ns: any[]) => ns.forEach((x) => { flat[x.id] = x; walk(x.children || []); });
        walk(g.nodes);
        expect(flat.p.gantt).toMatchObject({ start: '2026-12-01', end: '2026-12-05', parent: 'auto' });
        expect(flat.p.columnValues).toEqual({ c_s: '2026-12-01', c_e: '2026-12-05' });
        expect(readJson(paths.u).gantt).toEqual({ show: true });   // 読むだけ（割り当ては書かない）
        await bootScreen(page, data, 'u.out');
        for (const id of ['p', 'a', 'b', 'z']) {
            await expect(barOf(page, id)).toHaveAttribute('data-start', flat[id].gantt.start);
            await expect(barOf(page, id)).toHaveAttribute('data-end', flat[id].gantt.end);
        }
        const screen = await screenSaved(page);
        expect({ start: screen.gantt.start, end: screen.gantt.end, assignee: screen.gantt.assignee }).toEqual({ start: g.gantt.start, end: g.gantt.end, assignee: g.gantt.assignee });
    });
});

test.describe('MDB-AC-6 2026-12-16 review: what the result says about outline.relations', () => {
    test('MDB-AC-6 the first link-column of a note creates outline.relations and the result lists it in created (with its contentHash); later DB link writes list it in changed', async () => {
        const m = mkRelNote('relcreated');
        const relPath = path.join(m.note, 'outline.relations');
        const r1 = await ok('fractal_database', { path: m.ordersPath, ops: [{ op: 'link-column', ref: 'l', name: '品目', target: '商品' }] });
        expect(r1.created.map((x: any) => x.absPath)).toContain(relPath);
        expect(r1.changed.map((x: any) => x.absPath)).not.toContain(relPath);
        expect(r1.changed.map((x: any) => x.absPath)).toContain(m.productsPath);
        const r2 = await ok('fractal_database', { path: m.ordersPath, ops: [{ op: 'link', column: '品目', node: 'A-001', targets: ['りんご'] }] });
        expect(r2.changed.map((x: any) => x.absPath)).toEqual([relPath]);
        expect(r2.created).toEqual([]);
    });
});

test.describe('MDB-AC-7 2026-12-16 review: the descriptions say what the tool does', () => {
    const PLUGIN = path.join(ROOT, 'agent-capability', 'plugin');
    const read = (rel: string) => fs.readFileSync(path.join(PLUGIN, rel), 'utf8');

    test('MDB-AC-7 references/database.md and the tool description: columnNames first for the Gantt columns, "$$" for names starting with "$", text values split like the paste, times on Date & Time columns, match also for the DB link targets, created for a new outline.relations, rollbackFailed with FAILED', async () => {
        const md = read('skills/fractal/references/database.md');
        const fresh = new McpTestClient({ FRACTAL_TRASH_DIR: trashDir });
        let desc = '';
        try {
            await fresh.init();
            desc = ((await fresh.request('tools/list', {})).result.tools as any[]).find((t) => t.name === 'fractal_database').description;
        } finally { fresh.close(); }
        for (const [name, text] of [['database.md', md], ['description', desc]] as const) {
            expect(text, `${name}: columnNames`).toMatch(/先に[^。\n]*columnNames/);
            expect(text, `${name}: $$`).toContain('$$price');
            expect(text, `${name}: split`).toMatch(/区切る/);
            expect(text, `${name}: times`).toMatch(/Date & Time の列は時刻も/);
            expect(text, `${name}: match`).toMatch(/match[^。\n]*(DB リンクの相手|targets)/);
            expect(text, `${name}: created`).toMatch(/初めて作った `?outline\.relations`? は `?created/);
            expect(text, `${name}: rollbackFailed`).toContain('rollbackFailed');
            expect(text, `${name}: FAILED`).not.toMatch(/FAILED`?（書けなかった — 何も変えていない）/);
        }
        // 説明の先頭（最初の 2 行）に columnNames を勧める
        expect(desc.split('\n').slice(0, 2).join('\n')).toContain('columnNames');
    });
});

test.describe('MDB-AC-3 2026-12-16 review: match also picks the DB link targets', () => {
    test('MDB-AC-3 match (prefix / contains) also applies to the other .out (target — the tree item title) and to its nodes (targets): "商" finds 商品.out, "りん" finds りんご; a word that fits two nodes is AMBIGUOUS with the candidates (in this .out and in the other)', async () => {
        const m = mkRelNote('match');
        // node「A-00」はこの .out の 3 つに当たる — AMBIGUOUS（match はこの .out のノードにも効く）
        const amb = await fail('fractal_database', { path: m.ordersPath, match: 'prefix', ops: [
            { op: 'link-column', ref: 'l', name: '品目', target: '商' },
            { op: 'link', column: '$l', node: 'A-00', targets: ['りん'] },
        ] });
        expect(amb.code).toBe('AMBIGUOUS');
        const r = await ok('fractal_database', { path: m.ordersPath, match: 'prefix', ops: [
            { op: 'link-column', ref: 'l', name: '品目', target: '商' },
            { op: 'link', column: '$l', node: 'A-001', targets: ['りん', 'ぶ'] },
        ] });
        expect(r.results[0].target.outId).toBe(path.basename(m.productsPath, '.out'));
        expect(r.results[1]).toMatchObject({ linked: ['p1', 'p4'], changed: true });
        const amb2 = await fail('fractal_database', { path: m.ordersPath, match: 'contains', ops: [
            { op: 'link', column: '品目', node: 'A-002', targets: ['ん'] },   // りんご・みかん
        ] });
        expect(amb2.code).toBe('AMBIGUOUS');
        expect(amb2.candidates.map((x: any) => x.id).sort()).toEqual(['p1', 'p2']);
    });
});
