/**
 * spec 20261210-1832-gantt-in-database-view — データベースビューのガントチャートの欄（もとは spec 20261207-1301-outliner-gantt の
 * 4 つ目の表示モード。そちらの D1 を supersede — 依存関係・後ろをずらす D3 はそのまま）
 *
 * GDB-AC-1 モードの切り替えは Outliner / Database / Mindmap の 3 つ。データベースビューの「ガントチャート」で右に欄が出て、.out ごとに
 *          覚える。viewMode 'gantt' の .out は database + 表示で開く。表示中は開始日・終了日の列を消せない
 * GDB-AC-2 表の部分でデータベースビューと同じ操作（列幅の D&D・列の追加・Tab のインデント・ノードの D&D）ができ、欄の行は表の行と
 *          高さ・位置がそろう。境目のドラッグで幅を変えられ、縦のスクロールがそろう
 * GDB-AC-3 バーの中にノードの文字が出て、入りきらなければ右へはみ出す。依存関係の線は直角に折れ（曲線なし）、すぐ翌日のタスクでも ┗→
 *          の形で後ろの頭へ入る
 * GDB-AC-5 依存関係の線は ┗→（前のバーの下の辺から降りて右へ曲がり、後ろの頭へ →）で、翌日のタスクでも折り返さない（D5 の改め —
 *          前の実装は翌日を「右へ出る → 下 → 左へ戻る → 下 → 右」の折り返しにしていた）。親のバーは普通のバーと同じ高さで文字が中に入り、
 *          両端に下向きの印（D7）
 * GDB-AC-6 バーを選んで Delete を押すと開始日・終了日が空になりバーが消え（ノードは残る）、undo 1 回で戻る。依存関係は残り、日付を戻すと
 *          また描かれる。親のバーは Delete で消えない（D8）
 * GT-AC-1〜3（spec 20261207-1301 の受入基準）は今の形（データベースビューの表 + 右の欄）に移した: 列の割り当て・同じ名前の列・
 *          バーを引く / 動かす / 伸ばす・目盛り・親のバー・依存関係・後ろをずらす・輪を断る・使っていない依存関係・undo
 *
 * 踏まえる: L-20261109-view-mode-residue-on-switch（モードを切り替えるどの経路でも欄を外す — 表を包んだ入れ物・リスナー・メニュー）、
 *          L-20261106-native-date-input（表の日付のセルは今のまま）
 * 実マウス・実キーで standalone-outliner.html（本番と同じ outliner.js + outliner-gantt.js）を動かす。今日は 2026-12-09 に固定。
 */
import { test, expect, type Page } from '@playwright/test';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { NotesFileManager } from '../../src/shared/notes-file-manager';
import { webviewMessages as JA } from '../../src/i18n/locales/ja';
import { webviewMessages as ES } from '../../src/i18n/locales/es';

test.use({ viewport: { width: 1280, height: 760 } });

const TODAY = new Date('2026-12-09T09:00:00');

type Extra = Record<string, unknown>;
function N(id: string, parentId: string | null, children: string[], text: string, extra: Extra = {}) {
    return { id, parentId, children, text, tags: [], isPage: false, pageId: null, collapsed: false, checked: null, subtext: '', images: [], filePath: null, ...extra };
}

/** 開始日・終了日の列（c_s / c_e）がある計画。p = 親（子 a・b）、c / d = 根のタスク、x = 開始日だけ、y = 日付なし */
function plan(extra: { deps?: Record<string, unknown[]>; dates?: Record<string, [string, string] | [string]> } = {}) {
    const dates: Record<string, [string, string] | [string]> = {
        a: ['2026-12-07', '2026-12-09'],
        b: ['2026-12-10', '2026-12-14'],
        c: ['2026-12-15', '2026-12-17'],
        d: ['2026-12-18', '2026-12-19'],
        x: ['2026-12-12'],
        ...(extra.dates || {}),
    };
    const cv = (id: string) => {
        const d = dates[id];
        if (!d) { return {}; }
        return { columnValues: d.length === 2 ? { c_s: d[0], c_e: d[1] } : { c_s: d[0] } };
    };
    const dep = (id: string) => (extra.deps && extra.deps[id]) ? { gantt: { deps: extra.deps[id] } } : {};
    return {
        version: 1, title: 'Plan', rootIds: ['p', 'c', 'd', 'x', 'y'],
        columns: [
            { id: 'col_outliner', type: 'outliner', name: 'Outline', width: 300 },
            { id: 'c_s', type: 'date', name: '開始日', width: 140 },
            { id: 'c_e', type: 'date', name: '終了日', width: 140 },
        ],
        nodes: {
            p: N('p', null, ['a', 'b'], 'Phase 1', { ...cv('p'), ...dep('p') }),
            a: N('a', 'p', [], 'Design', { ...cv('a'), ...dep('a') }),
            b: N('b', 'p', [], 'Build', { ...cv('b'), ...dep('b') }),
            c: N('c', null, [], 'Test', { ...cv('c'), ...dep('c') }),
            d: N('d', null, [], 'Release', { ...cv('d'), ...dep('d') }),
            x: N('x', null, [], 'Only start', { ...cv('x'), ...dep('x') }),
            y: N('y', null, [], 'No dates', { ...cv('y'), ...dep('y') }),
        },
    };
}
/** ガントチャートの欄を出して覚えている .out（データベースビュー + gantt.show — 開くと欄が出る） */
function shown<T extends Record<string, any>>(data: T): T {
    return { ...data, viewMode: 'database', gantt: { ...(data.gantt || {}), show: true } };
}

async function boot(page: Page, data: unknown, key = 'plan.out'): Promise<void> {
    await page.clock.setFixedTime(TODAY);
    await page.goto('/standalone-outliner.html');
    await page.waitForFunction(() => (window as any).__testApi?.ready);
    // 日本語の画面（outliner.js の i18n は window.__outlinerMessages の同じ object を読む）
    await page.evaluate(({ d, m, k }) => {
        Object.assign((window as any).__outlinerMessages, m);
        (window as any).__testApi.initOutliner(JSON.parse(JSON.stringify(d)), k);
    }, { d: data, m: JA, k: key });
    await page.waitForTimeout(150); // 初期化の「最初のノードに focus」（100ms 後）が済んでから
}

const toggleBtn = (page: Page) => page.locator('.outliner-gantt-toggle-btn');
/** データベースビューで「ガントチャート」のボタンを押して欄を出す（もう出ていれば何もしない） */
async function showGantt(page: Page): Promise<void> {
    if (await page.evaluate(() => (window as any).Outliner.getViewMode()) !== 'database') {
        await page.evaluate(() => (window as any).Outliner.setViewMode('database'));
    }
    await expect(page.locator('.outliner-tree')).toHaveAttribute('data-view-mode', 'database');
    if (await page.locator('.outliner-gantt').count() === 0) { await toggleBtn(page).click(); }
    await expect(page.locator('.outliner-gantt')).toHaveCount(1);
    await expect(toggleBtn(page)).toHaveAttribute('aria-pressed', 'true');
}

const saved = (page: Page) => page.evaluate(() => (window as any).Outliner.getModel().serialize());
/** ノードの開始日・終了日（ガントチャートが使う列 — planColumns） */
const datesOf = async (page: Page, id: string): Promise<[string, string]> => page.evaluate((nid) => {
    const m = (window as any).Outliner.getModel();
    const p = (window as any).OutlinerGantt.planColumns(m);
    const cv = (m.nodes[nid] && m.nodes[nid].columnValues) || {};
    return [(p.start && cv[p.start.id]) || '', (p.end && cv[p.end.id]) || ''];
}, id);
const barOf = (page: Page, id: string) => page.locator(`.outliner-gantt-bar[data-gantt-id="${id}"]`);
const laneOf = (page: Page, id: string) => page.locator(`.outliner-gantt-lane[data-gantt-id="${id}"]`);
/** 表のセル（outline の列 = .outliner-node・ほかの列 = data-node-id / data-col-id） */
const outlineCell = (page: Page, id: string) => page.locator(`.outliner-tree > .outliner-node[data-id="${id}"]`);
const tableCell = (page: Page, id: string, colId: string) => page.locator(`.outliner-tree > [data-node-id="${id}"][data-col-id="${colId}"]`);

/** その日の列の真ん中の x（画面の座標）。目盛りの先頭 = 表示の範囲の最初の日 */
async function dayX(page: Page, ymd: string): Promise<number> {
    return page.evaluate((d) => {
        const G = (window as any).OutlinerGantt;
        const time = document.querySelector('.outliner-gantt-time')!.getBoundingClientRect();
        const first = document.querySelector('.outliner-gantt-tick')!.getAttribute('data-day')!;
        const scale = document.querySelector('.outliner-gantt')!.getAttribute('data-scale')!;
        return time.left + (G.parseDay(d) - G.parseDay(first) + 0.5) * G.PX_PER_DAY[scale];
    }, ymd);
}
async function rowY(page: Page, id: string): Promise<number> {
    const box = await laneOf(page, id).first().boundingBox();
    return box!.y + box!.height / 2;
}
async function drag(page: Page, from: { x: number; y: number }, to: { x: number; y: number }): Promise<void> {
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move((from.x + to.x) / 2, (from.y + to.y) / 2, { steps: 4 });
    await page.mouse.move(to.x, to.y, { steps: 4 });
    await page.mouse.up();
}
/** バーの真ん中を掴んで dx 日ぶん動かす */
async function moveBar(page: Page, id: string, days: number): Promise<void> {
    const box = (await barOf(page, id).boundingBox())!;
    const px = await page.evaluate(() => (window as any).OutlinerGantt.PX_PER_DAY[document.querySelector('.outliner-gantt')!.getAttribute('data-scale')!]);
    const y = box.y + box.height / 2;
    const x = box.x + Math.min(box.width / 2, 30);
    await drag(page, { x, y }, { x: x + days * px, y });
}
async function undo(page: Page): Promise<void> {
    await page.keyboard.press('ControlOrMeta+z');
}
/** 欄の行の帯が表の行（outline の列のセル）と同じ位置・高さか（ずれた行の一覧。空 = そろっている） */
async function misaligned(page: Page): Promise<string[]> {
    return page.evaluate(() => {
        const out: string[] = [];
        const cells = Array.from(document.querySelectorAll('.outliner-tree > .outliner-node.outliner-cell-outliner')) as HTMLElement[];
        const lanes = Array.from(document.querySelectorAll('.outliner-gantt-lane')) as HTMLElement[];
        if (cells.length !== lanes.length) { out.push(`rows ${cells.length} / lanes ${lanes.length}`); }
        cells.forEach((c, i) => {
            const l = lanes[i];
            if (!l) { return; }
            const a = c.getBoundingClientRect(), b = l.getBoundingClientRect();
            if (l.getAttribute('data-gantt-id') !== c.dataset.id || Math.abs(a.top - b.top) > 1 || Math.abs(a.height - b.height) > 1) {
                out.push(`${c.dataset.id}: row ${a.top.toFixed(1)}+${a.height.toFixed(1)} / lane ${l.getAttribute('data-gantt-id')} ${b.top.toFixed(1)}+${b.height.toFixed(1)}`);
            }
        });
        return out;
    });
}
/** Outliner Mode: そのノードの本文の末尾に focus して、text/plain を貼り付ける（同じ webview の内部の clipboard と同じ文字 = 内部の貼り付け） */
async function pasteText(page: Page, nodeId: string, text: string): Promise<void> {
    await page.locator(`.outliner-node[data-id="${nodeId}"] .outliner-text`).click();
    await page.keyboard.press('End');
    await page.evaluate(({ id, t }) => {
        const el = document.querySelector(`.outliner-node[data-id="${id}"] .outliner-text`) as HTMLElement;
        el.focus();
        const ev = new ClipboardEvent('paste', { clipboardData: new DataTransfer(), bubbles: true, cancelable: true });
        ev.clipboardData!.setData('text/plain', t);
        el.dispatchEvent(ev);
    }, { id: nodeId, t: text });
}
const lastClip = (page: Page) => page.evaluate(() => (window as any).__testApi.messages.filter((m: any) => m.type === 'saveOutlinerClipboard').pop());
/** 欄を出している状態の残り（どのモードの切り替えのあとでも、出していなければ全部 0 / false） */
const residue = (page: Page) => page.evaluate(() => {
    const tree = document.querySelector('.outliner-tree') as HTMLElement;
    return {
        pane: document.querySelectorAll('.outliner-gantt').length,
        split: document.querySelectorAll('.outliner-gantt-split').length,
        menu: document.querySelectorAll('.outliner-gantt-menu').length,
        active: (window as any).OutlinerGantt.isActive(),
        shell: (window as any).OutlinerGantt._hasShell(),
        docListeners: (window as any).OutlinerGantt._hasDocumentListeners(),
        // 表は元の場所（入れ物の外）
        wrapped: !!tree.closest('.outliner-gantt-split'),
    };
});
const CLEAN = { pane: 0, split: 0, menu: 0, active: false, shell: false, docListeners: false, wrapped: false };

// ─────────────────────────────── GDB-AC-1 ───────────────────────────────

test.describe('GDB-AC-1 three modes, the Gantt chart in Database Mode, remembered per .out', () => {
    test('GDB-AC-1 the mode tag goes Outliner → Database → Mindmap → Outliner (no 4th mode); the ガントチャート button is only in Database Mode; showing the chart adds 開始日・終了日 (Date) and 担当者 (multi-select) with fixed ids in the same undo as the button; it is remembered per .out', async ({ page }) => {
        await boot(page, { version: 1, title: 'New', rootIds: ['n1'], nodes: { n1: N('n1', null, [], 'one') } }, 'one.out');
        const btn = page.locator('.outliner-view-toggle-btn');
        const steps: [string, string, string][] = [
            ['outliner', 'アウトライナーモード', 'データベースモードに切り替え'],
            ['database', 'データベースモード', 'マインドマップモードに切り替え'],
            ['mindmap', 'マインドマップモード', 'アウトライナーモードに切り替え'],
            ['outliner', 'アウトライナーモード', 'データベースモードに切り替え'],
        ];
        for (let i = 0; i < steps.length; i++) {
            const [mode, label, title] = steps[i];
            await expect(page.locator('.outliner-tree')).toHaveAttribute('data-view-mode', mode);
            await expect(btn.locator('.outliner-mode-label')).toHaveText(label);
            await expect(btn).toHaveAttribute('title', title);
            // 「ガントチャート」のボタンはデータベースビューだけ。押すまでは欄を出さない（通っただけでは .out を変えない）
            if (mode === 'database') { await expect(toggleBtn(page)).toBeVisible(); } else { await expect(toggleBtn(page)).toBeHidden(); }
            await expect(page.locator('.outliner-gantt')).toHaveCount(0);
            expect(await saved(page)).not.toHaveProperty('gantt');
            if (i < steps.length - 1) { await btn.click(); }
        }
        expect((await saved(page)).columns.map((c: any) => c.id)).toEqual(['col_outliner']);   // Database Mode を通った分だけ
        await btn.click();   // → database
        await expect(toggleBtn(page)).toHaveAttribute('aria-pressed', 'false');
        await expect(toggleBtn(page)).toHaveAttribute('title', JA.outlinerGanttShow);
        await expect(toggleBtn(page)).toContainText(JA.outlinerGanttToggle);
        await toggleBtn(page).click();
        await expect(page.locator('.outliner-gantt')).toHaveCount(1);
        await expect(toggleBtn(page)).toHaveAttribute('aria-pressed', 'true');
        await expect(toggleBtn(page)).toHaveAttribute('title', JA.outlinerGanttHide);
        // 表は データベースビューの表そのもの（列の名前の見出し）。足した列は表の右の端に、決まった id で
        let d = await saved(page);
        expect(d.viewMode).toBe('database');
        expect(d.columns.map((c: any) => [c.id, c.name, c.type])).toEqual([
            ['col_outliner', 'Outline', 'outliner'], ['col_gantt_start', '開始日', 'date'], ['col_gantt_end', '終了日', 'date'], ['col_gantt_assignee', '担当者', 'multiselect'],
        ]);
        expect(d.columns[3].options).toEqual([]);
        expect(d.gantt).toEqual({ show: true, start: 'col_gantt_start', end: 'col_gantt_end', assignee: 'col_gantt_assignee' });
        await expect(page.locator('.outliner-tree > .outliner-col-header .outliner-col-header-label')).toHaveText(['Outline', '開始日', '終了日', '担当者']);
        await expect(page.locator('.outliner-gantt-split > .outliner-gantt-split-main > .outliner-tree')).toHaveCount(1);   // 表の右に欄
        // undo 1 回で欄と列がいっしょに戻る（redo でまた出る）
        await undo(page);
        await expect(page.locator('.outliner-gantt')).toHaveCount(0);
        await expect(toggleBtn(page)).toHaveAttribute('aria-pressed', 'false');
        d = await saved(page);
        expect(d.columns.map((c: any) => c.id)).toEqual(['col_outliner']);
        expect(d).not.toHaveProperty('gantt');
        await page.keyboard.press('ControlOrMeta+Shift+z');
        await expect(page.locator('.outliner-gantt')).toHaveCount(1);
        expect((await saved(page)).columns).toHaveLength(4);
        // 隠しても列は残り（ふつうの列）、出し直しても増えない
        await toggleBtn(page).click();
        await expect(page.locator('.outliner-gantt')).toHaveCount(0);
        d = await saved(page);
        expect(d.columns).toHaveLength(4);
        expect(d.gantt.show).toBeUndefined();
        await toggleBtn(page).click();
        expect((await saved(page)).columns).toHaveLength(4);
        // .out ごとに覚える: 別の .out（新しい outliner）へ切り替えると欄は無く、戻ると欄を出して開く
        const mine = await saved(page);
        const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fx-gdb-')));
        let fresh: unknown;
        try {
            const fm = new NotesFileManager(dir);
            fm.loadStructure();
            fresh = JSON.parse(fs.readFileSync(fm.createFile('fresh'), 'utf8'));
            fm.dispose();
        } finally {
            fs.rmSync(dir, { recursive: true, force: true });
        }
        await page.evaluate((x) => (window as any).__hostMessageHandler({ type: 'updateData', data: x, fileChangeId: 'gdb-1', outFileKey: 'fresh.out' }), fresh);
        await expect(page.locator('.outliner-tree')).toHaveAttribute('data-view-mode', 'outliner');
        expect(await residue(page)).toEqual(CLEAN);
        await page.evaluate(() => (window as any).Outliner.setViewMode('database'));
        await expect(page.locator('.outliner-gantt')).toHaveCount(0);   // こちらの .out は出していない
        await expect(toggleBtn(page)).toHaveAttribute('aria-pressed', 'false');
        await page.evaluate((x) => (window as any).__hostMessageHandler({ type: 'updateData', data: x, fileChangeId: 'gdb-2', outFileKey: 'one.out' }), mine);
        await expect(page.locator('.outliner-tree')).toHaveAttribute('data-view-mode', 'database');
        await expect(page.locator('.outliner-gantt')).toHaveCount(1);
        await expect(toggleBtn(page)).toHaveAttribute('aria-pressed', 'true');
    });

    test('GDB-AC-1 a .out saved in Gantt Mode by rc.13 / rc.14 (viewMode "gantt") opens in Database Mode with the chart shown, keeps its dates, dependencies and column choices, and is saved as database + show', async ({ page }) => {
        const legacy = { ...plan({ deps: { c: ['b'] } }), viewMode: 'gantt', gantt: { start: 'c_s', end: 'c_e', assignee: null, scale: 'week' } };
        await boot(page, legacy);
        await expect(page.locator('.outliner-tree')).toHaveAttribute('data-view-mode', 'database');
        await expect(page.locator('.outliner-view-toggle-btn .outliner-mode-label')).toHaveText('データベースモード');
        await expect(page.locator('.outliner-gantt')).toHaveCount(1);
        await expect(page.locator('.outliner-gantt')).toHaveAttribute('data-scale', 'week');
        await expect(toggleBtn(page)).toHaveAttribute('aria-pressed', 'true');
        await expect(barOf(page, 'b')).toHaveAttribute('data-start', '2026-12-10');
        await expect(page.locator('path.outliner-gantt-link[data-from="b"][data-to="c"]')).toHaveCount(1);
        const d = await saved(page);
        expect(d.viewMode).toBe('database');
        expect(d.gantt).toEqual({ start: 'c_s', end: 'c_e', assignee: null, scale: 'week', show: true });
        expect(d.columns.map((c: any) => c.id)).toEqual(['col_outliner', 'c_s', 'c_e']);   // 担当者「なし」は足さない
        expect(d.nodes.c.gantt).toEqual({ deps: ['b'] });
        expect(d.nodes.b.columnValues).toEqual({ c_s: '2026-12-10', c_e: '2026-12-14' });
        // 開いただけでは undo できるものは無い（読むときに受けただけ）
        await expect(page.locator('.outliner-undo-btn')).toBeDisabled();
    });

    test('GDB-AC-1 while the chart is shown the start / end columns cannot be removed (the column menu and the right-click menu have no Remove); the assignee column can; after hiding the chart they are ordinary columns', async ({ page }) => {
        await boot(page, shown(plan()));
        await expect(page.locator('.outliner-gantt')).toHaveCount(1);
        const menuHasRemove = async (colId: string, how: 'button' | 'right') => {
            if (how === 'button') {
                await page.click(`.outliner-col-header[data-col-id="${colId}"] .outliner-col-menu-btn`);
            } else {
                await page.click(`.outliner-col-header[data-col-id="${colId}"] .outliner-col-header-label`, { button: 'right' });
            }
            await expect(page.locator('.outliner-col-ctx-menu')).toHaveCount(1);
            const n = await page.locator('.outliner-col-ctx-menu .outliner-col-ctx-remove').count();
            // 閉じる（メニュー自身の閉じ方 — ここで確かめるのは中身だけ）
            await page.evaluate(() => { const m = document.querySelector('.outliner-col-ctx-menu') as any; if (m && m.__close) { m.__close(); } });
            await expect(page.locator('.outliner-col-ctx-menu')).toHaveCount(0);
            return n;
        };
        expect(await menuHasRemove('c_s', 'button')).toBe(0);
        expect(await menuHasRemove('c_e', 'button')).toBe(0);
        expect(await menuHasRemove('c_s', 'right')).toBe(0);
        expect(await menuHasRemove('c_e', 'right')).toBe(0);
        // 担当者は消せる（「なし」になり、足し直さない）
        await page.click('.outliner-col-header[data-col-id="col_gantt_assignee"] .outliner-col-menu-btn');
        await page.click('.outliner-col-ctx-menu .outliner-col-ctx-remove');
        await expect(page.locator('.outliner-col-header[data-col-id="col_gantt_assignee"]')).toHaveCount(0);
        await expect(page.locator('.outliner-gantt')).toHaveCount(1);
        expect((await saved(page)).columns.map((c: any) => c.id)).toEqual(['col_outliner', 'c_s', 'c_e']);
        await toggleBtn(page).click();   // 隠す
        await toggleBtn(page).click();   // 出す（担当者は足し直さない）
        expect((await saved(page)).columns.map((c: any) => c.id)).toEqual(['col_outliner', 'c_s', 'c_e']);
        // 隠せばふつうの列（消せる）
        await toggleBtn(page).click();
        await expect(page.locator('.outliner-gantt')).toHaveCount(0);
        expect(await menuHasRemove('c_e', 'button')).toBe(1);
        // 開始日・終了日の役は「使う列」で別の列に移せる。移したあとの元の列は消せる（今の役の列は消せない）
        await toggleBtn(page).click();
        await page.evaluate(() => {
            const m = (window as any).Outliner.getModel();
            m.columns.push({ id: 'c_due', type: 'date', name: '締め切り', width: 140 });
            (window as any).Outliner.setViewMode('outliner');
            (window as any).Outliner.setViewMode('database');
        });
        await page.locator('.outliner-gantt-columns-btn').click();
        await page.locator('.outliner-gantt-colmap-select[data-role="end"]').selectOption('c_due');
        expect(await menuHasRemove('c_e', 'button')).toBe(1);
        expect(await menuHasRemove('c_due', 'button')).toBe(0);
    });

    test('GDB-AC-1 leaving the chart by any path leaves nothing behind (the mode tag, setViewMode, the button, a file switch, undo, a drag or a menu in progress) and the table goes back to its place', async ({ page }) => {
        await boot(page, shown(plan()));
        await expect(page.locator('.outliner-gantt')).toHaveCount(1);
        const tree = page.locator('.outliner-tree');

        // (1) 右クリックのメニューを開いたまま Outliner へ（document.body 直下のメニューも消える）。表は元の場所へ
        const cBox = (await barOf(page, 'c').boundingBox())!;
        await page.mouse.click(cBox.x + cBox.width / 2, cBox.y + cBox.height / 2, { button: 'right' });
        await expect(page.locator('.outliner-gantt-menu')).toHaveCount(1);
        await page.evaluate(() => (window as any).Outliner.setViewMode('outliner'));
        await expect(tree).toHaveAttribute('data-view-mode', 'outliner');
        expect(await residue(page)).toEqual(CLEAN);
        expect(await tree.getAttribute('style') || '').not.toContain('grid');
        await expect(page.locator('.outliner-tree > .outliner-node')).toHaveCount(7);

        // (2) ドラッグの途中でモードが変わっても、離したときに日付を変えない（document のリスナーが残らない）
        await page.evaluate(() => (window as any).Outliner.setViewMode('database'));
        await expect(page.locator('.outliner-gantt')).toHaveCount(1);   // .out が覚えている
        const box = (await barOf(page, 'c').boundingBox())!;
        await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
        await page.mouse.down();
        await page.mouse.move(box.x + box.width / 2 + 60, box.y + box.height / 2, { steps: 4 });
        expect(await page.evaluate(() => (window as any).OutlinerGantt._hasDocumentListeners())).toBe(true);
        await page.evaluate(() => (window as any).Outliner.setViewMode('mindmap'));
        await page.mouse.up();
        expect(await datesOf(page, 'c')).toEqual(['2026-12-15', '2026-12-17']);
        expect(await residue(page)).toEqual(CLEAN);
        await expect(page.locator('svg.mindmap-svg')).toHaveCount(1);

        // (3) モードのタグ: Mindmap → Outliner → Database（欄がまた出る）→ Mindmap（消える）
        const btn = page.locator('.outliner-view-toggle-btn');
        await btn.click(); // → outliner
        await expect(tree).toHaveAttribute('data-view-mode', 'outliner');
        expect(await residue(page)).toEqual(CLEAN);
        await btn.click(); // → database
        await expect(page.locator('.outliner-gantt')).toHaveCount(1);
        await expect(barOf(page, 'c')).toHaveCount(1);
        expect(await misaligned(page)).toEqual([]);
        await btn.click(); // → mindmap
        expect(await residue(page)).toEqual(CLEAN);
        await btn.click(); // → outliner
        await btn.click(); // → database

        // (4) 「ガントチャート」のボタンで隠す（メニューを開いたまま）。undo でまた出る
        const dBox = (await barOf(page, 'd').boundingBox())!;
        await page.mouse.click(dBox.x + 4, dBox.y + 4, { button: 'right' });
        await expect(page.locator('.outliner-gantt-menu')).toHaveCount(1);
        await toggleBtn(page).click();
        expect(await residue(page)).toEqual(CLEAN);
        await expect(tree).toHaveAttribute('data-view-mode', 'database');
        expect(await tree.getAttribute('style') || '').toContain('display: grid');   // データベースビューの表の格子はそのまま
        await page.locator('.outliner-tree > .outliner-node[data-id="c"] .outliner-text').click();
        await undo(page);
        await expect(page.locator('.outliner-gantt')).toHaveCount(1);
        await redoKey(page);
        expect(await residue(page)).toEqual(CLEAN);
        await undo(page);
        await expect(page.locator('.outliner-gantt')).toHaveCount(1);

        // (5) 欄を出した .out から新しい outliner へのファイル切替（updateData — setViewMode を通らない）
        const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fx-gantt-')));
        let fresh: unknown;
        try {
            const fm = new NotesFileManager(dir);
            fm.loadStructure();
            fresh = JSON.parse(fs.readFileSync(fm.createFile('fresh'), 'utf8'));
            fm.dispose();
        } finally {
            fs.rmSync(dir, { recursive: true, force: true });
        }
        const mBox = (await barOf(page, 'd').boundingBox())!;
        await page.mouse.click(mBox.x + 4, mBox.y + 4, { button: 'right' });
        await expect(page.locator('.outliner-gantt-menu')).toHaveCount(1);
        await page.evaluate((x) => (window as any).__hostMessageHandler({ type: 'updateData', data: x, fileChangeId: 'gt-1', outFileKey: 'fresh.out' }), fresh);
        await expect(tree).toHaveAttribute('data-view-mode', 'outliner');
        expect(await residue(page)).toEqual(CLEAN);
        expect(await tree.evaluate((t) => [(t as HTMLElement).style.display, (t as HTMLElement).style.gridTemplateColumns])).toEqual(['', '']);
        await expect(page.locator('.outliner-view-toggle-btn .outliner-mode-label')).toHaveText('アウトライナーモード');
        await expect(toggleBtn(page)).toBeHidden();
        // Enter で次のノードが下に（表の格子が残っていない）
        await page.locator('.outliner-node .outliner-text').first().click();
        await page.keyboard.type('one');
        await page.keyboard.press('Enter');
        const boxes = await page.$$eval('.outliner-node', (ns) => ns.map((n) => { const r = n.getBoundingClientRect(); return { x: Math.round(r.x), y: Math.round(r.y) }; }));
        expect(boxes[1].x).toBe(boxes[0].x);
        expect(boxes[1].y).toBeGreaterThan(boxes[0].y);
    });

    test('GDB-AC-1 in a narrow editor the ガントチャート button shrinks (its label is cut short, at the end only the icon) so every button of the search row stays inside it and can be pressed; the full name stays in title / aria-label', async ({ page }) => {
        // 幅 700px（Notes で右のページの欄を開いた・エディタを分割した幅）。ボタンが縮まないと、行の中身は 733px になり、メニュー（⋯）
        // などが行の右の外に出て押せない
        await page.setViewportSize({ width: 700, height: 600 });
        await boot(page, shown(plan()));
        await expect(page.locator('.outliner-gantt')).toHaveCount(1);
        const row = () => page.evaluate(() => {
            const bar = document.querySelector('.outliner-search-bar') as HTMLElement;
            const br = bar.getBoundingClientRect();
            const outside = Array.from(bar.querySelectorAll(':scope > button')).filter((b) => (b as HTMLElement).offsetParent !== null)
                .filter((b) => b.getBoundingClientRect().right > br.right + 0.5).map((b) => b.className);
            const g = bar.querySelector('.outliner-gantt-toggle-btn') as HTMLElement;
            const icon = g.querySelector('svg')!.getBoundingClientRect(), gr = g.getBoundingClientRect();
            const label = g.querySelector('.outliner-gantt-toggle-label') as HTMLElement;
            return {
                outside, overflow: bar.scrollWidth > bar.clientWidth + 1,
                iconInside: icon.left >= gr.left - 0.5 && icon.right <= gr.right + 0.5,
                labelCut: label.scrollWidth > label.clientWidth, labelText: label.textContent,
            };
        });
        let r = await row();
        expect(r).toEqual({ outside: [], overflow: false, iconInside: true, labelCut: true, labelText: JA.outlinerGanttToggle });
        await expect(toggleBtn(page)).toHaveAttribute('title', JA.outlinerGanttHide);
        await expect(toggleBtn(page)).toHaveAttribute('aria-label', JA.outlinerGanttHide);
        // 一番右のメニュー（⋯）も押せる（画面の中）
        await page.locator('.outliner-menu-btn').click();
        await page.keyboard.press('Escape');
        // 縮んだボタンも押せる（隠す → 出す）。隠している間も収まる
        await toggleBtn(page).click();
        await expect(page.locator('.outliner-gantt')).toHaveCount(0);
        r = await row();
        expect(r.outside).toEqual([]);
        expect(r.overflow).toBe(false);
        await toggleBtn(page).click();
        await expect(page.locator('.outliner-gantt')).toHaveCount(1);
        // 広い画面では文字を全部出す（切らない）
        await page.setViewportSize({ width: 1280, height: 760 });
        await expect.poll(async () => (await row()).labelCut).toBe(false);
        expect((await row()).outside).toEqual([]);
    });

    test('GDB-AC-1 a change from outside or an S3 sync that removed the start / end columns is not undone on this screen: the columns are not added back or written by an unrelated edit — when the other computer hid the chart, it is hidden here too (spec 20261215-2351 D8 — the chart settings are a 3-way); when a version that does not know Gantt removed them (no gantt in the data), the chart stays shown and draws them as columns still to be added, and a date written in the chart adds them (in the same undo)', async ({ page }) => {
        const ids = async () => ((await saved(page)).columns as any[]).map((c) => c.id);
        const writes = () => page.evaluate(() => (window as any).__testApi.messages.filter((m: any) => m.type === 'syncData').length);
        const removeDates = (d: any) => {
            d.columns = d.columns.filter((c: any) => c.id !== 'c_s' && c.id !== 'c_e');
            Object.values(d.nodes).forEach((n: any) => { if (n.columnValues) { delete n.columnValues.c_s; delete n.columnValues.c_e; } });
            return d;
        };
        // (1) ほかの機械: 欄を隠して（ふつうの列）開始日・終了日の列を消した（値も一緒に消える）→ この画面も隠す（外だけが変えた — D8）。列は作り直さない
        await boot(page, shown(plan()));
        await expect(page.locator('.outliner-gantt')).toHaveCount(1);
        expect(await ids()).toEqual(['col_outliner', 'c_s', 'c_e', 'col_gantt_assignee']);
        const remote: any = removeDates(await saved(page));
        delete remote.gantt.show;
        remote.nodes.d.text = 'Release (remote)';
        let w0 = await writes();
        await page.evaluate((d) => (window as any).__hostMessageHandler({ type: 'updateData', data: d }), remote);
        await expect(outlineCell(page, 'd').locator('.outliner-text')).toHaveText('Release (remote)', { timeout: 5000 });
        await expect(page.locator('.outliner-gantt')).toHaveCount(0);   // 外が隠した欄は、この画面でも隠す（D8）
        await expect(toggleBtn(page)).toHaveAttribute('aria-pressed', 'false');
        expect(await ids()).toEqual(['col_outliner', 'col_gantt_assignee']);   // 消された列を作り直さない
        expect(await writes()).toBe(w0);
        await outlineCell(page, 'c').locator('.outliner-text').dblclick();
        await page.keyboard.press('End');
        await page.keyboard.type('!');
        await page.keyboard.press('Escape');
        await page.evaluate(() => (window as any).Outliner.flushSync());
        let sent = JSON.parse(await page.evaluate(() => (window as any).__testApi.lastSyncData));
        expect(sent.nodes.c.text).toBe('Test!');
        expect(sent.columns.map((c: any) => c.id)).toEqual(['col_outliner', 'col_gantt_assignee']);
        expect(sent.gantt.show).toBeUndefined();
        // (2) ガントを知らない版（gantt ごと無い）が開始日・終了日の列を消した: この画面の欄は出したまま（外は欄の設定を変えていない — D8）。
        //     消された列は作り直さない・関係のない編集でも書き戻さない（S3 同期の結果も同じ）。欄でバーを引く（日付を書く）とそこで足す
        await boot(page, shown(plan()));
        await expect(page.locator('.outliner-gantt')).toHaveCount(1);
        const older: any = removeDates(await saved(page));
        delete older.gantt;
        older.nodes.d.text = 'Release (older)';
        w0 = await writes();
        await page.evaluate((d) => (window as any).__hostMessageHandler({ type: 'updateData', data: d }), older);
        await expect(outlineCell(page, 'd').locator('.outliner-text')).toHaveText('Release (older)', { timeout: 5000 });
        await expect(page.locator('.outliner-gantt')).toHaveCount(1);
        await expect(page.locator('.outliner-gantt-bar')).toHaveCount(0);   // 日付は消えた
        expect(await ids()).toEqual(['col_outliner', 'col_gantt_assignee']);
        await expect(page.locator('.outliner-tree > .outliner-col-header .outliner-col-header-label')).toHaveText(['Outline', '担当者']);
        expect(await writes()).toBe(w0);
        await outlineCell(page, 'c').locator('.outliner-text').dblclick();
        await page.keyboard.press('End');
        await page.keyboard.type('!');
        await page.keyboard.press('Escape');
        await page.evaluate(() => (window as any).Outliner.flushSync());
        sent = JSON.parse(await page.evaluate(() => (window as any).__testApi.lastSyncData));
        expect(sent.nodes.c.text).toBe('Test!');
        expect(sent.columns.map((c: any) => c.id)).toEqual(['col_outliner', 'col_gantt_assignee']);
        // S3 同期の結果も同じ（列を足さない — 欄は出したまま）
        await page.evaluate((d) => (window as any).__hostMessageHandler({ type: 'sync-applied', data: d }), { ...older, title: 'Synced' });
        await expect(page.locator('.outliner-gantt')).toHaveCount(1);
        expect(await ids()).toEqual(['col_outliner', 'col_gantt_assignee']);
        await outlineCell(page, 'x').locator('.outliner-text').dblclick();
        await page.keyboard.type('?');
        await page.keyboard.press('Escape');
        await page.evaluate(() => (window as any).Outliner.flushSync());
        sent = JSON.parse(await page.evaluate(() => (window as any).__testApi.lastSyncData));
        expect(sent.title).toBe('Synced');
        expect(sent.columns.map((c: any) => c.id)).toEqual(['col_outliner', 'col_gantt_assignee']);
        // 欄でバーを引く（日付を書く操作）と、そこで開始日・終了日の列を足す（その操作と同じ undo）
        const y = await rowY(page, 'y');
        await drag(page, { x: await dayX(page, '2026-12-10'), y }, { x: await dayX(page, '2026-12-11'), y });
        expect(await ids()).toEqual(['col_outliner', 'col_gantt_assignee', 'col_gantt_start', 'col_gantt_end']);
        expect(await datesOf(page, 'y')).toEqual(['2026-12-10', '2026-12-11']);
        await page.locator('.outliner-gantt').focus();
        await undo(page);
        expect(await ids()).toEqual(['col_outliner', 'col_gantt_assignee']);
        await expect(page.locator('.outliner-gantt-bar')).toHaveCount(0);
    });
});

async function redoKey(page: Page): Promise<void> {
    await page.keyboard.press('ControlOrMeta+Shift+z');
}

// ─────────────────────────────── GT-AC-1（spec 20261207-1301 — 今の形） ───────────────────────────────

test.describe('GT-AC-1 columns', () => {
    test('GT-AC-1 same-name columns are used (also an English "Start date"); a same-name column of another type is not; using columns that have values is told once; the columns can be switched later', async ({ page }) => {
        const data = {
            version: 1, title: 'Board', rootIds: ['n1', 'n2'], viewMode: 'database',
            columns: [
                { id: 'col_outliner', type: 'outliner', name: 'Outline', width: 300 },
                { id: 'c_txt', type: 'text', name: '終了日', width: 120 },         // 名前は同じだが Date ではない → 使わない
                { id: 'c_s', type: 'date', name: 'Start date', width: 140 },       // 英語の名前でも同じ列
                { id: 'c_due', type: 'date', name: '締め切り', width: 140 },
                { id: 'c_who', type: 'multiselect', name: '担当者', width: 160, options: [{ id: 'o1', label: '@ana', color: 'blue' }] },
            ],
            nodes: {
                n1: N('n1', null, [], 'task one', { columnValues: { c_s: '2026-12-08', c_due: '2026-12-12', c_who: ['o1'] } }),
                n2: N('n2', null, [], 'task two', { columnValues: { c_s: '2026-12-10', c_due: '2026-12-11' } }),
            },
        };
        await boot(page, data);
        await showGantt(page);
        // 出すときに決めて書く。終了日は同じ名前の Text の列ではなく、別の名前の新しい列（表の右の端に足す）
        let d = await saved(page);
        expect(d.gantt).toEqual({ show: true, start: 'c_s', end: 'col_gantt_end', assignee: 'c_who' });
        expect(d.columns.map((c: any) => [c.id, c.name])).toEqual([
            ['col_outliner', 'Outline'], ['c_txt', '終了日'], ['c_s', 'Start date'], ['c_due', '締め切り'], ['c_who', '担当者'], ['col_gantt_end', '終了日 2'],
        ]);
        // 値の入っている既にある列を使うときは、初めて使ったときに知らせる
        await expect(page.locator('.outliner-gantt-toast')).toHaveClass(/is-visible/);
        await expect(page.locator('.outliner-gantt-toast')).toHaveText(JA.outlinerGanttUsingColumns.replace('{columns}', 'Start date / 担当者'));
        // 担当者はバーの文字のあとに（表では担当者の列）
        await expect(barOf(page, 'n1')).toHaveCount(0); // 終了日（新しい列）がまだ空
        // 「使う列」で終了日を「締め切り」に切り替える → そのままバーになる
        await page.locator('.outliner-gantt-columns-btn').click();
        await page.locator('.outliner-gantt-colmap-select[data-role="end"]').selectOption('c_due');
        await expect(barOf(page, 'n1')).toHaveAttribute('data-end', '2026-12-12');
        await expect(barOf(page, 'n2')).toHaveAttribute('data-start', '2026-12-10');
        await expect(barOf(page, 'n1').locator('.outliner-gantt-bar-assignee')).toHaveText('@ana');
        d = await saved(page);
        expect(d.gantt.end).toBe('c_due');
        expect(d.columns).toHaveLength(6);   // 足した列は消さない（ふつうの列）
        // 担当者を「なし」にすると列は消さず、隠して出し直しても足さない
        await page.locator('.outliner-gantt-columns-btn').click();
        await page.locator('.outliner-gantt-colmap-select[data-role="assignee"]').selectOption('');
        await expect(barOf(page, 'n1').locator('.outliner-gantt-bar-assignee')).toHaveCount(0);
        await toggleBtn(page).click();
        await toggleBtn(page).click();
        d = await saved(page);
        expect(d.gantt.assignee).toBeNull();
        expect(d.columns).toHaveLength(6);
        // 切り替えは undo で戻る（出す・隠すの 2 回を戻してから）
        await page.locator('.outliner-gantt').focus();
        await undo(page);
        await undo(page);
        await undo(page);
        await expect(barOf(page, 'n1').locator('.outliner-gantt-bar-assignee')).toHaveText('@ana');
        expect((await saved(page)).gantt).toEqual({ show: true, start: 'c_s', end: 'c_due', assignee: 'c_who' });
    });

    test('GT-AC-1 an assignee column removed in Database Mode is not added back (the role becomes "none"); only exact column names in the 7 UI languages count as the same column', async ({ page }) => {
        const data = {
            version: 1, title: 'Board', rootIds: ['n1'],
            viewMode: 'database', gantt: { start: 'c_s', end: 'c_e', assignee: 'c_who' },
            columns: [
                { id: 'col_outliner', type: 'outliner', name: 'Outline', width: 300 },
                { id: 'c_s', type: 'date', name: '開始日', width: 140 },
                { id: 'c_e', type: 'date', name: '終了日', width: 140 },
                { id: 'c_who', type: 'multiselect', name: '担当者', width: 160, options: [] },
                { id: 'c_end', type: 'date', name: 'End', width: 140 },     // 契約の「End」 — 'End date' ではないので同じ列とみなさない
            ],
            nodes: { n1: N('n1', null, [], 'task one', { columnValues: { c_s: '2026-12-08', c_e: '2026-12-09', c_end: '2027-03-31' } }) },
        };
        await boot(page, data);
        await page.click('.outliner-col-header[data-col-id="c_who"] .outliner-col-menu-btn');
        await page.click('.outliner-col-ctx-menu .outliner-col-ctx-remove');
        await expect(page.locator('.outliner-col-header[data-col-id="c_who"]')).toHaveCount(0);
        await showGantt(page);
        await moveBar(page, 'n1', 1); // 日付を書いても担当者の列は足さない
        const d = await saved(page);
        expect(d.columns.map((c: any) => c.id)).toEqual(['col_outliner', 'c_s', 'c_e', 'c_end']);
        expect(await datesOf(page, 'n1')).toEqual(['2026-12-09', '2026-12-10']);
        await page.locator('.outliner-gantt-columns-btn').click();
        await expect(page.locator('.outliner-gantt-colmap-select[data-role="assignee"]')).toHaveValue('');
        // 終了日の列が消えたら（外の変更など）、同じ名前の列を探す — 「End」は使わず、新しい「終了日」を表に足す
        await page.evaluate(() => {
            const m = (window as any).Outliner.getModel();
            m.columns = m.columns.filter((c: any) => c.id !== 'c_e');
            (window as any).Outliner.setViewMode('outliner');
            (window as any).Outliner.setViewMode('database');
        });
        await expect(page.locator('.outliner-tree > .outliner-col-header .outliner-col-header-label')).toHaveText(['Outline', '開始日', 'End', '終了日']);
        expect(await page.evaluate(() => (window as any).OutlinerGantt.planColumns((window as any).Outliner.getModel()).end.id)).toBe('col_gantt_end');
        expect((await saved(page)).gantt.end).toBe('col_gantt_end');
    });
});

test('GT-AC-1 a change from outside (MCP) or an S3 sync whose data has another viewMode (an older version dropped it) keeps Database Mode, the chart and its scale — on screen and in what is saved', async ({ page }) => {
    await boot(page, shown(plan()));
    await page.locator('.outliner-gantt-scale-btn[data-scale="week"]').click();
    await expect(page.locator('.outliner-gantt')).toHaveAttribute('data-scale', 'week');
    const older: any = await saved(page);
    delete older.viewMode;                       // rc.12 以前が保存した（viewMode・gantt を知らない）
    delete older.gantt;
    older.nodes.c.text = 'Test (older version)';
    await page.evaluate((d) => (window as any).__hostMessageHandler({ type: 'updateData', data: d }), older);
    await expect(outlineCell(page, 'c').locator('.outliner-text')).toHaveText('Test (older version)', { timeout: 5000 });
    await expect(page.locator('.outliner-tree')).toHaveAttribute('data-view-mode', 'database');
    await expect(page.locator('.outliner-gantt')).toHaveCount(1);
    await expect(page.locator('.outliner-gantt')).toHaveAttribute('data-scale', 'week');
    await expect(barOf(page, 'c').locator('.outliner-gantt-bar-text')).toHaveText('Test (older version)');
    let d = await saved(page);
    expect(d.viewMode).toBe('database');
    expect(d.gantt.scale).toBe('week');
    expect(d.gantt.show).toBe(true);
    // S3 同期の結果（別の機械が Mindmap にして、欄を隠していた）
    await page.evaluate((x) => (window as any).__hostMessageHandler({ type: 'sync-applied', data: x }), { ...older, viewMode: 'mindmap', title: 'Synced' });
    await expect(page.locator('.outliner-tree')).toHaveAttribute('data-view-mode', 'database');
    await expect(page.locator('.outliner-gantt')).toHaveCount(1);
    d = await saved(page);
    expect(d.title).toBe('Synced');
    expect(d.viewMode).toBe('database');
    expect(d.gantt.scale).toBe('week');
    expect(d.gantt.show).toBe(true);
});

test('GT-AC-1 the Notes webview (notesWebviewContent.ts の写しのハーネス) shows and edits the chart too, fits it in the pane without scrolling the outside, and leaves it cleanly', async ({ page }) => {
    await page.clock.setFixedTime(TODAY);
    await page.goto('/standalone-notes.html');
    await page.waitForFunction(() => (window as any).__testApi?.ready, undefined, { timeout: 8000 });
    await page.evaluate((d) => {
        (window as any).__testApi.initNotesPanel(
            [{ filePath: '/n/plan.out', title: 'Plan', id: 'outPlan' }], '/n/plan.out',
            { version: 1, rootIds: ['outPlan'], items: { outPlan: { type: 'file', id: 'outPlan', title: 'Plan', ext: 'out' } } });
        (window as any).__testApi.initOutliner(JSON.parse(JSON.stringify(d)));
    }, plan());
    await page.waitForTimeout(150);
    await showGantt(page);
    await expect(barOf(page, 'c')).toHaveAttribute('data-start', '2026-12-15');
    // 欄はノートの面の中に収まり、表と欄の中でスクロールする（外側の .outliner-scroll-content はスクロールしない）
    const fits = await page.evaluate(() => {
        const g = document.querySelector('.outliner-gantt')!.getBoundingClientRect();
        const c = document.querySelector('.outliner-container')!.getBoundingClientRect();
        const sc = document.querySelector('.outliner-scroll-content') as HTMLElement;
        return { inside: g.bottom <= c.bottom + 1 && g.top >= c.top, outerScrolls: sc.scrollHeight > sc.clientHeight + 1, overflow: getComputedStyle(sc).overflowY };
    });
    expect(fits).toEqual({ inside: true, outerScrolls: false, overflow: 'clip' });
    expect(await misaligned(page)).toEqual([]);
    await moveBar(page, 'c', 1);
    expect(await datesOf(page, 'c')).toEqual(['2026-12-16', '2026-12-18']);
    await expect(tableCell(page, 'c', 'c_s')).toContainText('2026-12-16');   // 表の日付のセルも
    await page.evaluate(() => (window as any).Outliner.setViewMode('outliner'));
    expect(await residue(page)).toEqual(CLEAN);
    await expect(page.locator('.outliner-scroll-content > .outliner-tree')).toHaveCount(1);   // 表は元の場所（外側のスクロールの中）
    await expect(page.locator('.outliner-tree > .outliner-node')).toHaveCount(7);
});

// ─────────────────────────────── GT-AC-2（spec 20261207-1301 — 今の形） ───────────────────────────────

test.describe('GT-AC-2 drawing, moving and stretching bars', () => {
    test('GT-AC-2 drag on the time axis draws a bar; dragging moves it; its ends stretch it (never past the other end); each gesture is one undo', async ({ page }) => {
        await boot(page, shown(plan()));
        // 片方の日付だけ・日付なしのノードはバーを出さず、行（の帯）だけ出す
        await expect(laneOf(page, 'x')).toHaveCount(1);
        await expect(laneOf(page, 'y')).toHaveCount(1);
        await expect(barOf(page, 'x')).toHaveCount(0);
        await expect(barOf(page, 'y')).toHaveCount(0);
        await expect(tableCell(page, 'x', 'c_s')).toContainText('2026-12-12');

        // 引く: y の行を 12/10 → 12/13 へドラッグ
        const y = await rowY(page, 'y');
        await drag(page, { x: await dayX(page, '2026-12-10'), y }, { x: await dayX(page, '2026-12-13'), y });
        await expect(barOf(page, 'y')).toHaveAttribute('data-start', '2026-12-10');
        await expect(barOf(page, 'y')).toHaveAttribute('data-end', '2026-12-13');
        expect(await datesOf(page, 'y')).toEqual(['2026-12-10', '2026-12-13']);
        await expect(tableCell(page, 'y', 'c_e')).toContainText('2026-12-13');   // 表の日付のセルも
        // 開始日だけのノードも、引けば両方そろう（左へ引いても逆にならない）
        const yx = await rowY(page, 'x');
        await drag(page, { x: await dayX(page, '2026-12-16'), y: yx }, { x: await dayX(page, '2026-12-14'), y: yx });
        expect(await datesOf(page, 'x')).toEqual(['2026-12-14', '2026-12-16']);

        // 動かす: +3 日（長さはそのまま）
        await moveBar(page, 'y', 3);
        expect(await datesOf(page, 'y')).toEqual(['2026-12-13', '2026-12-16']);
        // 右の端を伸ばす: +2 日
        let box = (await barOf(page, 'y').boundingBox())!;
        await drag(page, { x: box.x + box.width - 2, y: box.y + box.height / 2 }, { x: await dayX(page, '2026-12-18'), y: box.y + box.height / 2 });
        expect(await datesOf(page, 'y')).toEqual(['2026-12-13', '2026-12-18']);
        // 左の端を終わりより右まで引いても、入れ替えずに終わりの日で止まる
        box = (await barOf(page, 'y').boundingBox())!;
        await drag(page, { x: box.x + 2, y: box.y + box.height / 2 }, { x: await dayX(page, '2026-12-23'), y: box.y + box.height / 2 });
        expect(await datesOf(page, 'y')).toEqual(['2026-12-18', '2026-12-18']);
        // 右の端を始まりより左へ引いても同じ
        box = (await barOf(page, 'x').boundingBox())!;
        await drag(page, { x: box.x + box.width - 2, y: box.y + box.height / 2 }, { x: await dayX(page, '2026-12-05'), y: box.y + box.height / 2 });
        expect(await datesOf(page, 'x')).toEqual(['2026-12-14', '2026-12-14']);

        // undo 1 回 = 1 つの操作
        await undo(page);
        expect(await datesOf(page, 'x')).toEqual(['2026-12-14', '2026-12-16']);
        await undo(page);
        expect(await datesOf(page, 'y')).toEqual(['2026-12-13', '2026-12-18']);
        await undo(page);
        expect(await datesOf(page, 'y')).toEqual(['2026-12-13', '2026-12-16']);
        await undo(page);
        expect(await datesOf(page, 'y')).toEqual(['2026-12-10', '2026-12-13']);
        await undo(page);
        expect(await datesOf(page, 'x')).toEqual(['2026-12-12', '']);
        await undo(page);
        expect(await datesOf(page, 'y')).toEqual(['', '']);
        await expect(barOf(page, 'y')).toHaveCount(0);
        // undo しても欄は出たまま・database + show で保存される（欄を出したのは開いたときから）
        await expect(page.locator('.outliner-gantt')).toHaveCount(1);
        const d = await saved(page);
        expect(d.viewMode).toBe('database');
        expect(d.gantt.show).toBe(true);
        // Esc は操作をやめる（日付を変えない）
        box = (await barOf(page, 'c').boundingBox())!;
        await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
        await page.mouse.down();
        await page.mouse.move(box.x + box.width / 2 + 90, box.y + box.height / 2, { steps: 5 });
        await expect(page.locator('.outliner-gantt-drag-tip')).toHaveText('2026-12-18 – 2026-12-20');   // 操作中の日付
        await page.keyboard.press('Escape');
        await page.mouse.up();
        expect(await datesOf(page, 'c')).toEqual(['2026-12-15', '2026-12-17']);
        await expect(page.locator('.outliner-gantt-drag-tip')).toHaveCount(0);
    });

    // spec 20261211-1109 で改めた（D1 / D3）: 前は「親のバーは子から自動で手では動かさない・子に日付が無い親は自分の日付」。今は親は
    // 自動（日付が無い・印 gantt.auto）か独立（印なしで自分の日付がそろう）で、どちらも手で動かせる（GPF-AC-2）。ここでは自動の親
    // （plan() の p — 自分の日付なし）が子からとれることだけを見る
    test('GT-AC-2 an auto parent bar comes from its children (folded ones too) and its table cells show those dates; with no dated children it has no bar (spec 20261211-1109 — a parent is now auto or independent and can be dragged; see its tests)', async ({ page }) => {
        await boot(page, shown(plan()));
        const parent = barOf(page, 'p');
        await expect(parent).toHaveClass(/is-summary/);
        await expect(parent).not.toHaveClass(/is-independent/);
        await expect(parent).toHaveAttribute('data-start', '2026-12-07');
        await expect(parent).toHaveAttribute('data-end', '2026-12-14');
        // 表の日付のセルにも子から計算した値（保存の前でも — 前は親自身の日付 = 空のまま）
        await expect(tableCell(page, 'p', 'c_s')).toContainText('2026-12-07');
        await expect(tableCell(page, 'p', 'c_e')).toContainText('2026-12-14');
        // 子を動かすと親のバーと表のセルがついてくる
        await moveBar(page, 'b', 2);
        await expect(parent).toHaveAttribute('data-end', '2026-12-16');
        await expect(tableCell(page, 'p', 'c_e')).toContainText('2026-12-16');
        // 子の日付を消すと（右クリック「日付を消す」）、日付のある子が残る間は子から、無くなれば親のバーも無い（自動のまま — 日付も空）
        for (const id of ['a', 'b']) {
            const b = (await barOf(page, id).boundingBox())!;
            await page.mouse.click(b.x + b.width / 2, b.y + b.height / 2, { button: 'right' });
            await page.locator('.outliner-gantt-menu .outliner-context-menu-item').filter({ hasText: JA.outlinerGanttClearDates }).click();
        }
        await expect(parent).toHaveCount(0);
        await expect(laneOf(page, 'p')).toHaveClass(/is-creatable/);
        await expect(tableCell(page, 'p', 'c_s')).not.toContainText('2026');
        // 折りたたむと（表の bullet）子の行は出ず、親のバーは子から（隠れた子も数える）
        await undo(page);
        await expect(parent).toHaveClass(/is-summary/);
        await outlineCell(page, 'p').locator('.outliner-bullet').click();
        await expect(laneOf(page, 'a')).toHaveCount(0);
        await expect(parent).toHaveAttribute('data-end', '2026-12-16');
        await expect(page.locator('.outliner-gantt-lane')).toHaveCount(5);
        expect(await misaligned(page)).toEqual([]);
    });

    test('GT-AC-2 day / week / month scales and the today line; the scale is kept in the .out and not undone', async ({ page }) => {
        await boot(page, shown(plan()));
        const G = await page.evaluate(() => (window as any).OutlinerGantt.PX_PER_DAY);
        const width = async (id: string) => (await barOf(page, id).boundingBox())!.width;
        const todayLeft = async () => page.evaluate(() => {
            const t = document.querySelector('.outliner-gantt-today') as HTMLElement;
            const time = document.querySelector('.outliner-gantt-time')!.getBoundingClientRect();
            return t.getBoundingClientRect().left - time.left;
        });
        const rangeStart = () => page.locator('.outliner-gantt-tick').first().getAttribute('data-day');
        const dayIndex = (a: string, b: string) => Math.round((Date.parse(b) - Date.parse(a)) / 86400000);

        // 日: 1 日 = 1 目盛り（日の数字・土日）、今日の目盛りと線
        await expect(page.locator('.outliner-gantt-scale-btn.is-active')).toHaveText('日');
        expect(await width('b')).toBeCloseTo(5 * G.day, 0);
        await expect(page.locator('.outliner-gantt-tick.is-today')).toHaveText('9');
        await expect(page.locator('.outliner-gantt-tick.is-today')).toHaveAttribute('data-day', '2026-12-09');
        let start = (await rangeStart())!;
        expect(await todayLeft()).toBeCloseTo(dayIndex(start, '2026-12-09') * G.day + Math.floor(G.day / 2) - 1, 0);
        await expect(page.locator('.outliner-gantt-tick-top').filter({ hasText: '2026年12月' })).toHaveCount(1);

        // 週: 月曜はじまりの週の目盛り、バーは 1 日 = 週の幅 / 7
        await page.locator('.outliner-gantt-scale-btn[data-scale="week"]').click();
        await expect(page.locator('.outliner-gantt')).toHaveAttribute('data-scale', 'week');
        expect(await width('b')).toBeCloseTo(5 * G.week, 0);
        await expect(page.locator('.outliner-gantt-tick.is-today')).toHaveText('12/7'); // 12/9 を含む週は 12/7（月）から
        start = (await rangeStart())!;
        expect(new Date(start + 'T00:00:00Z').getUTCDay()).toBe(1);
        expect(await todayLeft()).toBeCloseTo(dayIndex(start, '2026-12-09') * G.week + Math.floor(G.week / 2) - 1, 0);
        expect((await saved(page)).gantt.scale).toBe('week');

        // 月: 月の目盛り（上は年）
        await page.locator('.outliner-gantt-scale-btn[data-scale="month"]').click();
        await expect(page.locator('.outliner-gantt')).toHaveAttribute('data-scale', 'month');
        expect(await width('b')).toBeCloseTo(5 * G.month, 0);
        await expect(page.locator('.outliner-gantt-tick.is-today')).toHaveText('12月');
        await expect(page.locator('.outliner-gantt-tick-top').filter({ hasText: /^2026$/ })).toHaveCount(1);
        start = (await rangeStart())!;
        expect(start.endsWith('-01')).toBe(true);
        expect((await saved(page)).gantt.scale).toBe('month');

        // 目盛りは表示の設定: バーを動かしてから目盛りを変え、undo してもバーだけ戻って目盛りは変わらない
        await page.locator('.outliner-gantt-scale-btn[data-scale="day"]').click();
        await moveBar(page, 'c', 2);
        expect(await datesOf(page, 'c')).toEqual(['2026-12-17', '2026-12-19']);
        await page.locator('.outliner-gantt-scale-btn[data-scale="week"]').click();
        await page.locator('.outliner-gantt').focus();
        await undo(page);
        expect(await datesOf(page, 'c')).toEqual(['2026-12-15', '2026-12-17']);
        await expect(page.locator('.outliner-gantt')).toHaveAttribute('data-scale', 'week');
        expect((await saved(page)).gantt.scale).toBe('week');
        // 開き直すと保存した目盛りで開く
        await page.evaluate((d) => (window as any).__hostMessageHandler({ type: 'updateData', data: d, fileChangeId: 'gt-s', outFileKey: 'plan.out' }), await saved(page));
        await expect(page.locator('.outliner-gantt')).toHaveAttribute('data-scale', 'week');
    });

    test('GT-AC-2 tasks are added and named in the table (the Database Mode table itself — Enter adds a row); Enter / F2 in the chart edits the selected task\'s row; a new row gets a lane and a bar at once; each is one undo', async ({ page }) => {
        await boot(page, shown(plan()));
        // 表で y の行を編集して Enter = 下に行を足す（データベースビューと同じ）
        await outlineCell(page, 'y').locator('.outliner-text').dblclick();
        await page.keyboard.press('End');
        await page.keyboard.press('Enter');
        await page.keyboard.type('Deploy');
        let d = await saved(page);
        const added = d.rootIds[d.rootIds.length - 1];
        expect(d.nodes[added]).toMatchObject({ text: 'Deploy', parentId: null, children: [], isPage: false, collapsed: false, subtext: '', images: [], filePath: null });
        await expect(laneOf(page, added)).toHaveCount(1);
        expect(await misaligned(page)).toEqual([]);
        // 足したタスクにすぐバーを引ける。バーにはノードの文字
        const y = await rowY(page, added);
        await drag(page, { x: await dayX(page, '2026-12-21'), y }, { x: await dayX(page, '2026-12-22'), y });
        expect(await datesOf(page, added)).toEqual(['2026-12-21', '2026-12-22']);
        await expect(barOf(page, added).locator('.outliner-gantt-bar-text')).toHaveText('Deploy');
        // 欄で行を選んで Enter = 表のその行の outline の列を編集（名前の書き換え）。F2 も同じ
        await laneOf(page, 'd').click({ position: { x: 10, y: 5 } });
        await expect(laneOf(page, 'd')).toHaveClass(/is-selected/);
        await expect(outlineCell(page, 'd')).toHaveClass(/is-focused/);   // 表の行も選んだ色
        await page.keyboard.press('Enter');
        await expect(outlineCell(page, 'd').locator('.outliner-text')).toBeFocused();
        await page.keyboard.press('End');
        await page.keyboard.type(' v1');
        await page.keyboard.press('Escape');
        await expect(barOf(page, 'd').locator('.outliner-gantt-bar-text')).toHaveText('Release v1');
        await laneOf(page, 'c').click({ position: { x: 10, y: 5 } });
        await page.keyboard.press('F2');
        await expect(outlineCell(page, 'c').locator('.outliner-text')).toBeFocused();
        await page.keyboard.press('Escape');
        d = await saved(page);
        expect(d.nodes.d.text).toBe('Release v1');
        // undo: 名前 → バー → 足した行
        await page.locator('.outliner-gantt').focus();
        await undo(page);
        expect((await saved(page)).nodes.d.text).toBe('Release');
        await undo(page);
        expect(await datesOf(page, added)).toEqual(['', '']);
        await undo(page);
        await undo(page);
        expect((await saved(page)).nodes[added]).toBeUndefined();
        await expect(laneOf(page, added)).toHaveCount(0);
        expect(await misaligned(page)).toEqual([]);
    });

    test('GT-AC-2 rows are the table\'s rows: search narrows them, the task filter hides done tasks, a scope shows its subtree; a link to a node selects its bar', async ({ page }) => {
        const data: any = shown(plan());
        data.nodes.c.checked = true;
        data.taskFilter = 'active';
        await boot(page, data);
        await expect(page.locator('.outliner-gantt-lane')).toHaveCount(6); // c（済み）は隠す
        await expect(laneOf(page, 'c')).toHaveCount(0);
        expect(await misaligned(page)).toEqual([]);
        await page.locator('.outliner-search-input').fill('Build');
        await page.locator('.outliner-search-input').press('Enter');
        await expect(page.locator('.outliner-gantt-lane')).toHaveCount(2); // 祖先 p + 一致した b
        expect(await misaligned(page)).toEqual([]);
        await page.locator('.outliner-search-input').fill('');
        await page.locator('.outliner-search-input').press('Enter');
        await expect(page.locator('.outliner-gantt-lane')).toHaveCount(6);
        await page.evaluate(() => (window as any).Outliner.applyView({ viewMode: 'database', currentScope: { type: 'subtree', rootId: 'p' }, searchQuery: '', searchFocusMode: false }));
        await expect(page.locator('.outliner-gantt-lane')).toHaveCount(3);
        await expect(page.locator('.outliner-gantt-lane').first()).toHaveAttribute('data-gantt-id', 'p');
        expect(await misaligned(page)).toEqual([]);
        // ノードへのリンク・検索の結果から来たら（jumpToNodeId）、スコープを外してその行を選ぶ（折りたたまれていれば開く）
        await page.evaluate(() => { const m = (window as any).Outliner.getModel(); m.nodes.p.collapsed = true; });
        await page.evaluate((d) => (window as any).__hostMessageHandler({ type: 'updateData', data: d, fileChangeId: 'gt-j', outFileKey: 'plan.out', jumpToNodeId: 'b' }), await saved(page));
        await expect(barOf(page, 'b')).toHaveClass(/is-selected/);
        await expect(laneOf(page, 'b')).toHaveClass(/is-selected/);
        await expect(page.locator('.outliner-gantt-lane')).toHaveCount(6);
    });

    test('GT-AC-2 undo / redo from the chart keep a collapsed parent collapsed, keep the focus on the chart (and select a shown row)', async ({ page }) => {
        await boot(page, shown(plan()));
        await laneOf(page, 'a').click({ position: { x: 10, y: 5 } });   // Design を選ぶ
        await outlineCell(page, 'p').locator('.outliner-bullet').click();   // Phase 1 を畳む（表の bullet）
        await expect(page.locator('.outliner-gantt-lane')).toHaveCount(5);
        await moveBar(page, 'c', 2);                                       // 関係の無い Test を +2 日
        expect(await datesOf(page, 'c')).toEqual(['2026-12-17', '2026-12-19']);
        await undo(page);
        expect(await datesOf(page, 'c')).toEqual(['2026-12-15', '2026-12-17']);
        expect((await saved(page)).nodes.p.collapsed).toBe(true);
        await expect(page.locator('.outliner-gantt-lane')).toHaveCount(5);
        await expect(page.locator('.outliner-gantt-lane.is-selected')).toHaveCount(1);
        expect(await page.evaluate(() => !!document.activeElement && !!(document.activeElement as HTMLElement).closest('.outliner-gantt'))).toBe(true);
        await redoKey(page);
        expect(await datesOf(page, 'c')).toEqual(['2026-12-17', '2026-12-19']);
        expect((await saved(page)).nodes.p.collapsed).toBe(true);
        await expect(page.locator('.outliner-gantt-lane')).toHaveCount(5);
    });

    test('GT-AC-2 a change from outside (MCP) or an S3 sync redraws the chart without calling focus(); the chart\'s own operations keep the focus on it', async ({ page }) => {
        await boot(page, shown(plan()));
        await moveBar(page, 'c', 1);   // 自分の操作: 描き直しても欄に focus が残る
        expect(await page.evaluate(() => !!(document.activeElement as HTMLElement).closest('.outliner-gantt'))).toBe(true);
        await page.evaluate(() => {
            const w = window as any;
            w.__ganttFocusCalls = 0;
            const orig = HTMLElement.prototype.focus;
            HTMLElement.prototype.focus = function (this: HTMLElement, ...args: any[]) {
                if (this.closest && (this.closest('.outliner-gantt') || this.closest('.outliner-tree'))) { w.__ganttFocusCalls++; }
                return (orig as any).apply(this, args);
            };
        });
        const ext: any = await saved(page);
        ext.nodes.d.text = 'Release (by MCP)';
        await page.evaluate((d) => (window as any).__hostMessageHandler({ type: 'updateData', data: d }), ext);
        await expect(barOf(page, 'd').locator('.outliner-gantt-bar-text')).toHaveText('Release (by MCP)', { timeout: 5000 });
        expect(await page.evaluate(() => (window as any).__ganttFocusCalls)).toBe(0);
        ext.nodes.d.text = 'Release (synced)';
        await page.evaluate((d) => (window as any).__hostMessageHandler({ type: 'sync-applied', data: d }), ext);
        await expect(barOf(page, 'd').locator('.outliner-gantt-bar-text')).toHaveText('Release (synced)');
        expect(await page.evaluate(() => (window as any).__ganttFocusCalls)).toBe(0);
    });

    test('GT-AC-2 the week scale labels follow the UI language (month/day in ja, day/month in es)', async ({ page }) => {
        await page.clock.setFixedTime(TODAY);
        await page.goto('/standalone-outliner.html');
        await page.waitForFunction(() => (window as any).__testApi?.ready);
        await page.evaluate(({ d, m }) => {
            Object.assign((window as any).__outlinerMessages, m);
            (window as any).__testApi.initOutliner(JSON.parse(JSON.stringify(d)), 'plan.out');
        }, { d: shown({ ...plan(), gantt: { scale: 'week' } }), m: ES });
        await expect(page.locator('.outliner-gantt')).toHaveAttribute('data-scale', 'week');
        await expect(page.locator('.outliner-gantt-tick.is-today')).toHaveText('7/12');   // 12/9 を含む週は 12/7（月）から
        await expect(page.locator('.outliner-gantt-tick-top').filter({ hasText: /diciembre|dic/i }).first()).toBeVisible();
        await expect(toggleBtn(page)).toHaveAttribute('title', ES.outlinerGanttHide);
    });

    test('GT-AC-2 the shortcut list (Cmd+Shift+/) with the focus on the chart shows the Gantt keys; on the table it shows the Database keys', async ({ page }) => {
        await boot(page, shown(plan()));
        await laneOf(page, 'c').click({ position: { x: 10, y: 5 } });
        await page.keyboard.press('Meta+Shift+Slash');
        const hud = page.locator('#fractal-shortcut-hud');
        await expect(hud).toHaveCount(1);
        let text = (await hud.textContent()) || '';
        expect(text).toContain(JA.shortcutHudTitleGantt);
        expect(text).toContain('Rename the selected task');
        expect(text).toContain('Remove the selected dependency arrow');
        expect(text).not.toContain('New sibling node');
        await page.keyboard.press('Escape');
        await expect(hud).toHaveCount(0);
        await tableCell(page, 'c', 'c_s').click();
        await page.keyboard.press('Meta+Shift+Slash');
        await expect(hud).toHaveCount(1);
        text = (await hud.textContent()) || '';
        expect(text).toContain(JA.shortcutHudTitleTable);
        expect(text).not.toContain('Remove the selected dependency arrow');
    });
});

// ─────────────────────────────── GT-AC-3 ───────────────────────────────

/** バーの右端の取っ手から、別のバーの真ん中へドラッグ */
async function link(page: Page, from: string, to: string): Promise<void> {
    await barOf(page, from).hover();
    const h = (await page.locator(`.outliner-gantt-bar[data-gantt-id="${from}"] .outliner-gantt-link-handle`).boundingBox())!;
    const t = (await barOf(page, to).boundingBox())!;
    await drag(page, { x: h.x + h.width / 2, y: h.y + h.height / 2 }, { x: t.x + Math.min(t.width / 2, 20), y: t.y + t.height / 2 });
}
const depsOf = async (page: Page, id: string) => ((await saved(page)).nodes[id].gantt || {}).deps || [];
const arrow = (page: Page, from: string, to: string) => page.locator(`path.outliner-gantt-link[data-from="${from}"][data-to="${to}"]`);

test.describe('GT-AC-3 dependencies', () => {
    test('GT-AC-3 dragging from the end of a bar to another bar makes an arrow; a successor that overlaps moves after its predecessor', async ({ page }) => {
        await boot(page, plan({ dates: { d: ['2026-12-16', '2026-12-18'] } }));
        await showGantt(page);
        await link(page, 'c', 'd'); // c: 12/15–17, d: 12/16–18（重なる）→ d は 12/18 から
        expect(await depsOf(page, 'd')).toEqual(['c']);
        await expect(arrow(page, 'c', 'd')).toHaveCount(1);
        expect(await datesOf(page, 'd')).toEqual(['2026-12-18', '2026-12-20']); // 長さ 3 日のまま
        // つないだ操作（後ろをずらしたのも）が 1 回の undo
        await undo(page);
        expect(await depsOf(page, 'd')).toEqual([]);
        expect(await datesOf(page, 'd')).toEqual(['2026-12-16', '2026-12-18']);
        await expect(arrow(page, 'c', 'd')).toHaveCount(0);
        // 自分には・同じつなぎ方は 2 本にならない
        await page.keyboard.press('ControlOrMeta+Shift+z');
        expect(await depsOf(page, 'd')).toEqual(['c']);
        await link(page, 'c', 'd');
        expect(await depsOf(page, 'd')).toEqual(['c']);
        // 矢印を選んで Delete で外せる（1 回の undo で戻る）
        await arrow(page, 'c', 'd').evaluate((p) => {
            const hit = p.nextElementSibling as SVGPathElement;
            const pt = hit.getPointAtLength(hit.getTotalLength() / 2);
            const r = (hit.ownerSVGElement as SVGSVGElement).getBoundingClientRect();
            (window as any).__hitAt = { x: r.left + pt.x, y: r.top + pt.y };
        });
        const at = await page.evaluate(() => (window as any).__hitAt);
        await page.mouse.click(at.x, at.y);
        await expect(page.locator('path.outliner-gantt-link.is-selected')).toHaveCount(1);
        await page.keyboard.press('Delete');
        expect(await depsOf(page, 'd')).toEqual([]);
        await undo(page);
        expect(await depsOf(page, 'd')).toEqual(['c']);
    });

    test('GT-AC-3 moving a predecessor pushes its successors along the chain so they do not overlap (also through a parent bar); one undo restores all', async ({ page }) => {
        // b → c → d（b 12/10–14、c 12/15–17、d 12/18–19）。x（開始日だけ・バーなし）は親 p（a + b）の後ろ
        await boot(page, plan({ deps: { c: ['b'], d: ['c'], x: ['p'] } }));
        await showGantt(page);
        await expect(arrow(page, 'b', 'c')).toHaveCount(1);
        await expect(arrow(page, 'c', 'd')).toHaveCount(1);
        // b（12/10–14）を +3 日 → 12/13–17。c は 12/18–20、d は 12/21–22（長さそのまま）
        await moveBar(page, 'b', 3);
        expect(await datesOf(page, 'b')).toEqual(['2026-12-13', '2026-12-17']);
        expect(await datesOf(page, 'c')).toEqual(['2026-12-18', '2026-12-20']);
        expect(await datesOf(page, 'd')).toEqual(['2026-12-21', '2026-12-22']);
        // 前を前へ戻しても、後ろは引き戻さない（重ならないだけ）
        await moveBar(page, 'b', -3);
        expect(await datesOf(page, 'c')).toEqual(['2026-12-18', '2026-12-20']);
        await undo(page);
        await undo(page);
        expect(await datesOf(page, 'b')).toEqual(['2026-12-10', '2026-12-14']);
        expect(await datesOf(page, 'c')).toEqual(['2026-12-15', '2026-12-17']);
        expect(await datesOf(page, 'd')).toEqual(['2026-12-18', '2026-12-19']);
        // 後ろのタスクは前の終わりより前へは動かせない（止まる）
        await moveBar(page, 'c', -4);
        expect(await datesOf(page, 'c')).toEqual(['2026-12-15', '2026-12-17']);
        // 親のバーにつなぐ: p → c。子 a を動かして親（p = a + b）が伸びると、親の後ろ（c、その後ろの d）も押す
        await link(page, 'p', 'c');
        expect(await depsOf(page, 'c')).toEqual(['b', 'p']);
        await expect(arrow(page, 'p', 'c')).toHaveCount(1);
        await moveBar(page, 'a', 6); // a 12/07–09 → 12/13–15、p は 12/10–15 に
        expect(await datesOf(page, 'a')).toEqual(['2026-12-13', '2026-12-15']);
        await expect(barOf(page, 'p')).toHaveAttribute('data-end', '2026-12-15');
        expect(await datesOf(page, 'c')).toEqual(['2026-12-16', '2026-12-18']);
        expect(await datesOf(page, 'd')).toEqual(['2026-12-19', '2026-12-20']);
        // 前のあるノード（x は p の後ろ）に引いたバーは、前の終わりの次の日から（長さは引いたまま 3 日）
        await expect(barOf(page, 'x')).toHaveCount(0);
        const y = await rowY(page, 'x');
        await drag(page, { x: await dayX(page, '2026-12-10'), y }, { x: await dayX(page, '2026-12-12'), y });
        expect(await datesOf(page, 'x')).toEqual(['2026-12-16', '2026-12-18']);
        await expect(arrow(page, 'p', 'x')).toHaveCount(1);
    });

    test('GT-AC-3 a link that would go round in a circle (or join a parent and its child) is refused with a message', async ({ page }) => {
        await boot(page, plan({ deps: { c: ['b'], d: ['c'] } }));
        await showGantt(page);
        const before = await saved(page);
        await link(page, 'd', 'b'); // b → c → d → b
        await expect(page.locator('.outliner-gantt-toast')).toHaveClass(/is-visible/);
        await expect(page.locator('.outliner-gantt-toast')).toHaveText(JA.outlinerGanttCycle);
        expect(await saved(page)).toEqual(before);
        // 親 p（b を含む）から c へは輪にならない…が、d → p は輪（p の中の b → c → d）
        await link(page, 'd', 'p');
        await expect(page.locator('.outliner-gantt-toast')).toHaveText(JA.outlinerGanttCycle);
        expect(await saved(page)).toEqual(before);
        // 親と子
        await link(page, 'p', 'a');
        await expect(page.locator('.outliner-gantt-toast')).toHaveText(JA.outlinerGanttFamily);
        expect(await saved(page)).toEqual(before);
        // 輪にならないつなぎ方は通る
        await link(page, 'a', 'b');
        expect(await depsOf(page, 'b')).toEqual(['a']);
    });
});

/** 矢印（依存関係）の上の 1 点（押せる太い線の真ん中）を押す */
async function clickArrow(page: Page, from: string, to: string, button: 'left' | 'right' = 'left'): Promise<void> {
    const at = await arrow(page, from, to).evaluate((p) => {
        const hit = p.nextElementSibling as SVGPathElement;
        const pt = hit.getPointAtLength(hit.getTotalLength() / 2);
        const r = (hit.ownerSVGElement as SVGSVGElement).getBoundingClientRect();
        return { x: r.left + pt.x, y: r.top + pt.y };
    });
    await page.mouse.click(at.x, at.y, { button });
}

test.describe('GT-AC-3 dependencies that became unusable, and the other paths that write dates or deps', () => {
    test('GT-AC-3 a dependency made unusable afterwards (Tab in the table puts the successor under its predecessor) is drawn as unused and not used: ±1 day moves exactly 1 day; it can be removed', async ({ page }) => {
        const data = {
            version: 1, title: 'Plan', rootIds: ['a', 'r', 'q'],
            columns: [
                { id: 'col_outliner', type: 'outliner', name: 'Outline', width: 300 },
                { id: 'c_s', type: 'date', name: '開始日', width: 140 },
                { id: 'c_e', type: 'date', name: '終了日', width: 140 },
            ],
            nodes: {
                a: N('a', null, [], 'Design', { columnValues: { c_s: '2026-12-07', c_e: '2026-12-09' } }),
                r: N('r', null, [], 'Review design', { columnValues: { c_s: '2026-12-10', c_e: '2026-12-11' } }),
                q: N('q', null, [], 'Build', { columnValues: { c_s: '2026-12-14', c_e: '2026-12-16' }, gantt: { deps: ['r'] } }),
            },
        };
        await boot(page, data);
        await showGantt(page);
        await link(page, 'a', 'r');
        expect(await depsOf(page, 'r')).toEqual(['a']);
        // 欄を出したまま、表で Review design を編集して Tab（Design の子になる — データベースビューの表と同じ）
        await outlineCell(page, 'r').locator('.outliner-text').dblclick();
        await page.keyboard.press('Tab');
        expect((await saved(page)).nodes.r.parentId).toBe('a');
        await expect(page.locator('.outliner-gantt')).toHaveCount(1);
        expect(await misaligned(page)).toEqual([]);
        await expect(arrow(page, 'a', 'r')).toHaveAttribute('data-invalid', 'family');
        await expect(arrow(page, 'a', 'r')).toHaveClass(/is-invalid/);
        await expect(arrow(page, 'r', 'q')).not.toHaveAttribute('data-invalid');
        await moveBar(page, 'r', -1);
        expect(await datesOf(page, 'r')).toEqual(['2026-12-09', '2026-12-10']);
        expect(await datesOf(page, 'q')).toEqual(['2026-12-14', '2026-12-16']);
        expect(await datesOf(page, 'a')).toEqual(['2026-12-07', '2026-12-09']); // 親の自分の日付（隠れている）
        await moveBar(page, 'r', 1);
        expect(await datesOf(page, 'r')).toEqual(['2026-12-10', '2026-12-11']);
        expect(await datesOf(page, 'q')).toEqual(['2026-12-14', '2026-12-16']);
        // 選ぶと、わけを知らせる。右クリックで外せる
        await clickArrow(page, 'a', 'r');
        await expect(page.locator('.outliner-gantt-toast')).toHaveText(JA.outlinerGanttLinkFamilyUnused);
        await clickArrow(page, 'a', 'r', 'right');
        await page.locator('.outliner-gantt-menu .outliner-context-menu-item').click();
        expect(await depsOf(page, 'r')).toEqual([]);
        await expect(arrow(page, 'a', 'r')).toHaveCount(0);
    });

    test('GT-AC-3 a circle kept by a merge (c → d and d → c) is drawn as unused and does not keep pushing: +1 day moves c by exactly 1 day; a valid successor is pushed once', async ({ page }) => {
        await boot(page, plan({ deps: { c: ['d'], d: ['c'], y: ['c'] }, dates: { y: ['2026-12-18', '2026-12-19'] } }));
        await showGantt(page);
        await expect(arrow(page, 'c', 'd')).toHaveAttribute('data-invalid', 'cycle');
        await expect(arrow(page, 'd', 'c')).toHaveAttribute('data-invalid', 'cycle');
        await expect(arrow(page, 'c', 'y')).not.toHaveAttribute('data-invalid');
        await moveBar(page, 'c', 1);
        expect(await datesOf(page, 'c')).toEqual(['2026-12-16', '2026-12-18']);
        expect(await datesOf(page, 'd')).toEqual(['2026-12-18', '2026-12-19']);   // 輪の上の依存関係では押さない
        expect(await datesOf(page, 'y')).toEqual(['2026-12-19', '2026-12-20']);   // 使える後ろは 1 回だけ（+1 日）
        expect(await datesOf(page, 'b')).toEqual(['2026-12-10', '2026-12-14']);
        await clickArrow(page, 'd', 'c');
        await expect(page.locator('.outliner-gantt-toast')).toHaveText(JA.outlinerGanttLinkCycleUnused);
        // 片方（選んだ矢印 — 2 本は重なって描かれる）を外せば、もう片方は使える
        const sel = page.locator('path.outliner-gantt-link.is-selected');
        await expect(sel).toHaveCount(1);
        const from = (await sel.getAttribute('data-from'))!, to = (await sel.getAttribute('data-to'))!;
        await page.keyboard.press('Delete');
        expect(await depsOf(page, to)).toEqual([]);
        await expect(arrow(page, from, to)).toHaveCount(0);
        await expect(arrow(page, to, from)).toHaveCount(1);
        await expect(arrow(page, to, from)).not.toHaveAttribute('data-invalid');
    });

    // spec 20261211-1109 D4 で改めた: 前は「親自身の日付（隠れている列の値）は書き換えない」。今は自動の親（日付なし）は子だけが動き、
    // 親の日付は保存のときに子から書き直す。独立の親（自分の日付あり）は枠と子がまとめてずれる（GPF-AC-3）
    test('GT-AC-3 linking to an auto parent bar moves its dated children; the parent\'s dates follow its children (written from them when saved — spec 20261211-1109; an independent parent moves with its frame: see its tests)', async ({ page }) => {
        await boot(page, plan());
        await showGantt(page);
        await link(page, 'c', 'p');   // c 12/15–17 → p（a 12/07–09 + b 12/10–14）は 12/18 から
        expect(await depsOf(page, 'p')).toEqual(['c']);
        expect(await datesOf(page, 'a')).toEqual(['2026-12-18', '2026-12-20']);
        expect(await datesOf(page, 'b')).toEqual(['2026-12-21', '2026-12-25']);
        await expect(barOf(page, 'p')).toHaveAttribute('data-start', '2026-12-18');
        await expect(tableCell(page, 'p', 'c_s')).toContainText('2026-12-18');
        const d = await saved(page);   // 保存（serialize）で自動の親の印と子の最初〜最後
        expect(d.nodes.p.gantt).toEqual({ deps: ['c'], auto: true });
        expect(d.nodes.p.columnValues).toEqual({ c_s: '2026-12-18', c_e: '2026-12-25' });
    });

    test('GT-AC-3 typing a later end date in Database Mode pushes the successors too (one undo restores all)', async ({ page }) => {
        await boot(page, plan({ deps: { c: ['b'], d: ['c'] } }));
        await page.evaluate(() => (window as any).Outliner.setViewMode('database'));
        await page.locator('.outliner-tree > [data-node-id="b"][data-col-id="c_e"]').click();
        await page.keyboard.type('20261216');
        await page.keyboard.press('Enter');
        expect(await datesOf(page, 'b')).toEqual(['2026-12-10', '2026-12-16']);
        expect(await datesOf(page, 'c')).toEqual(['2026-12-17', '2026-12-19']);
        expect(await datesOf(page, 'd')).toEqual(['2026-12-20', '2026-12-21']);
        await expect(page.locator('.outliner-tree > [data-node-id="c"][data-col-id="c_s"]')).toContainText('2026-12-17');
        await undo(page);
        expect(await datesOf(page, 'b')).toEqual(['2026-12-10', '2026-12-14']);
        expect(await datesOf(page, 'c')).toEqual(['2026-12-15', '2026-12-17']);
        expect(await datesOf(page, 'd')).toEqual(['2026-12-18', '2026-12-19']);
    });

    test('GT-AC-3 copy and cut + paste in Outliner Mode keep the dependencies (re-pointed to the pasted tasks; a move keeps the arrows into it)', async ({ page }) => {
        await boot(page, plan({ deps: { c: ['b'], d: ['c'] } }));
        const byText = (d: any, t: string) => (Object.values(d.nodes) as any[]).filter((n) => n.text === t);
        // 複製: c と d を選んで Cmd+C → y の後ろへ。貼った中どうしは新しい id、外の前のタスク（b）はそのまま
        await page.locator('.outliner-node[data-id="c"] .outliner-text').click();
        await page.keyboard.press('Shift+ArrowDown');   // 1 回目は今の行だけ
        await page.keyboard.press('Shift+ArrowDown');
        await page.keyboard.press('ControlOrMeta+c');
        let clip = await lastClip(page);
        expect(clip.isCut).toBe(false);
        await pasteText(page, 'y', clip.plainText);
        let d = await saved(page);
        const [, c2] = byText(d, 'Test');
        const [, d2] = byText(d, 'Release');
        expect(c2.gantt).toEqual({ deps: ['b'] });
        expect(d2.gantt).toEqual({ deps: [c2.id] });
        expect(d.nodes.d.gantt).toEqual({ deps: ['c'] });   // 元はそのまま
        // 移動（a と b を切り取り → x の後ろへ貼り付け）: b を指す依存関係は付いてくる（矢印が消えない）
        await page.locator('.outliner-node[data-id="a"] .outliner-text').click();
        await page.keyboard.press('Shift+ArrowDown');
        await page.keyboard.press('Shift+ArrowDown');
        await page.keyboard.press('ControlOrMeta+x');
        clip = await lastClip(page);
        expect(clip.isCut).toBe(true);
        expect((await saved(page)).nodes.b).toBeUndefined();
        await pasteText(page, 'x', clip.plainText);
        d = await saved(page);
        const [b3] = byText(d, 'Build');
        expect(b3.id).not.toBe('b');
        expect(d.nodes.c.gantt).toEqual({ deps: [b3.id] });
        expect(c2.id && d.nodes[c2.id].gantt).toEqual({ deps: [b3.id] });
        await showGantt(page);
        await expect(arrow(page, b3.id, 'c')).toHaveCount(1);
        await expect(arrow(page, b3.id, c2.id)).toHaveCount(1);
        await expect(arrow(page, c2.id, d2.id)).toHaveCount(1);
    });

    test('GT-AC-3 adding and removing a dependency keeps the other elements of node.gantt.deps (a next version\'s objects, ids of nodes not in this file); an unknown scale is drawn as day and kept', async ({ page }) => {
        const future = { id: 'b', type: 'start-to-start', lagDays: 2 };
        const data: any = { ...plan({ deps: { d: [future, 'gone'] } }), gantt: { scale: 'quarter' } };
        await boot(page, data);
        await showGantt(page);
        await expect(page.locator('.outliner-gantt')).toHaveAttribute('data-scale', 'day');
        await link(page, 'c', 'd');
        expect(await depsOf(page, 'd')).toEqual([future, 'gone', 'c']);
        await clickArrow(page, 'c', 'd');
        await page.keyboard.press('Delete');
        expect(await depsOf(page, 'd')).toEqual([future, 'gone']);
        expect((await saved(page)).gantt.scale).toBe('quarter');
    });
});

test('GT-AC-2 Notes: md → back to the same .out with the chart keeps its scroll, and a .out with the chart first opened from md starts at today and fills the width (the outliner draws it before the md dispatcher shows it — the order of the real webview; an rc.13 / rc.14 Gantt Mode .out)', async ({ page }) => {
    await page.clock.setFixedTime(TODAY);
    await page.goto('/standalone-notes.html');
    await page.waitForFunction(() => (window as any).__testApi?.ready, undefined, { timeout: 8000 });
    const ganttOut = { ...plan(), viewMode: 'gantt' };   // rc.13・rc.14 の 4 つ目のモード = データベースビュー + 欄で開く
    await page.evaluate((d) => {
        const w = window as any;
        w.__testApi.initNotesPanel(
            [{ filePath: '/n/plan.out', title: 'Plan', id: 'outPlan' }], '/n/plan.out',
            { version: 1, rootIds: ['outPlan'], items: { outPlan: { type: 'file', id: 'outPlan', title: 'Plan', ext: 'out' } } });
        w.__testApi.initOutliner(JSON.parse(JSON.stringify(d)));
        // 本番（notesWebviewContent.ts）の受け取りの順: Outliner.init の受け口が md / canvas の dispatcher より先
        const hs: any[] = w.__hostMessageHandlers;
        const outliner = hs.filter((h) => String(h).indexOf("'resourceAccessStatus'") >= 0);
        if (!outliner.length || outliner.length === hs.length) { throw new Error('outliner handlers not found'); }
        const rest = hs.filter((h) => outliner.indexOf(h) < 0);
        hs.length = 0;
        hs.push(...outliner, ...rest);
    }, ganttOut);
    const send = (m: unknown) => page.evaluate((msg) => (window as any).__hostMessageHandler(msg), m);
    const body = page.locator('.outliner-gantt-body');
    const scrollLeft = () => body.evaluate((b) => b.scrollLeft);
    await send({ type: 'updateData', data: ganttOut, fileChangeId: 'n1', outFileKey: '/n/plan.out' });
    await expect(page.locator('.outliner-gantt')).toHaveCount(1);
    const firstLeft = await scrollLeft();
    expect(firstLeft).toBeGreaterThan(0);   // 初めて: 今日を左寄りに
    await body.evaluate((b) => { b.scrollLeft = 400; b.dispatchEvent(new Event('scroll')); });
    // md を開く（outliner の面は隠れる）→ 同じ Gantt の .out に戻る
    await send({ type: 'updateData', kind: 'md', markdown: '# Page', filePath: '/n/page.md', fileChangeId: 'n2' });
    await expect(page.locator('.outliner-container')).toBeHidden();
    await send({ type: 'updateData', data: ganttOut, fileChangeId: 'n3', outFileKey: '/n/plan.out' });
    await expect(page.locator('.outliner-container')).toBeVisible();
    await expect.poll(scrollLeft).toBe(400);
    // md から別の Gantt の .out を初めて開く: 今日を左寄り（0 ではない）
    await send({ type: 'updateData', kind: 'md', markdown: '# Page', filePath: '/n/page.md', fileChangeId: 'n4' });
    await send({ type: 'updateData', data: ganttOut, fileChangeId: 'n5', outFileKey: '/n/other.out' });
    await expect.poll(scrollLeft).toBe(firstLeft);
    // 広い画面: 隠れている間に描いた幅（600px として決めた範囲）が足りなければ描き直す — 右に描かれない帯が残らない
    await page.setViewportSize({ width: 2400, height: 800 });
    await send({ type: 'updateData', kind: 'md', markdown: '# Page', filePath: '/n/page.md', fileChangeId: 'n6' });
    await send({ type: 'updateData', data: ganttOut, fileChangeId: 'n7', outFileKey: '/n/third.out' });
    await expect(page.locator('.outliner-container')).toBeVisible();
    // 隠れている間は描けない（測れない）ので、見えた次の画面の更新で描く
    await expect.poll(() => page.evaluate(() => {
        const c = document.querySelector('.outliner-gantt-canvas') as HTMLElement | null;
        const b = document.querySelector('.outliner-gantt-body') as HTMLElement | null;
        return !!c && !!b && b.clientWidth > 0 && c.offsetWidth >= b.clientWidth;
    })).toBe(true);
    expect(await page.evaluate(() => (window as any).OutlinerGantt._hasDocumentListeners())).toBe(false);
    expect(await misaligned(page)).toEqual([]);
});

// ─────────────────────────────── GDB-AC-2 ───────────────────────────────

/** 行が多い計画（縦にスクロールする） */
function longPlan(n = 40) {
    const data: any = plan();
    for (let i = 0; i < n; i++) {
        const id = 'z' + i;
        data.rootIds.push(id);
        data.nodes[id] = N(id, null, [], 'Task ' + i, { columnValues: { c_s: '2026-12-1' + (i % 9), c_e: '2026-12-2' + (i % 9) } });
    }
    return data;
}
const rowHeight = (page: Page, id: string) => outlineCell(page, id).evaluate((c) => c.getBoundingClientRect().height);

test.describe('GDB-AC-2 the table is the Database Mode table, and the chart keeps to its rows', () => {
    test('GDB-AC-2 column width drag, adding a column, typing that wraps, Tab indent, collapse / expand, node drag and deleting a row all work in the table, and every lane keeps the position and height of its row', async ({ page }) => {
        const data: any = shown(plan());
        data.nodes.b.text = 'Build the whole thing with a long name that wraps in a narrow column';
        await boot(page, data);
        expect(await misaligned(page)).toEqual([]);
        // 列幅の D&D（outline の列を狭く — 長い名前が折り返して行が高くなる）
        const h0 = await rowHeight(page, 'b');
        const handle = (await page.locator('.outliner-col-header[data-col-id="col_outliner"] .outliner-col-resize-handle').boundingBox())!;
        // 掴むのは取っ手の左側（右側は隣の列の見出しの下 — データベースビューのまま）
        await drag(page, { x: handle.x + 1, y: handle.y + handle.height / 2 }, { x: handle.x - 150, y: handle.y + handle.height / 2 });
        expect((await saved(page)).columns[0].width).toBeLessThan(200);
        await expect.poll(() => rowHeight(page, 'b')).toBeGreaterThan(h0 + 5);
        await expect.poll(() => misaligned(page)).toEqual([]);
        // 列の追加（列のメニュー → 右に列を追加）。足した列で 2 行の文字を打つ → 行が高くなる
        await page.click('.outliner-col-header[data-col-id="c_e"] .outliner-col-menu-btn');
        await page.locator('.outliner-col-ctx-menu .outliner-col-ctx-item').filter({ hasText: 'Insert column to the right' }).click();
        await page.locator('.outliner-add-col-dialog .outliner-add-col-name').fill('Memo');
        await page.locator('.outliner-add-col-dialog .outliner-add-col-submit').click();
        await expect(page.locator('.outliner-tree > .outliner-col-header .outliner-col-header-label')).toHaveText(['Outline', '開始日', '終了日', 'Memo', '担当者']);
        await expect(page.locator('.outliner-gantt')).toHaveCount(1);
        expect(await misaligned(page)).toEqual([]);
        const memoId = (await saved(page)).columns[3].id;
        const hd = await rowHeight(page, 'd');
        await tableCell(page, 'd', memoId).dblclick();
        await page.keyboard.type('first line');
        await page.keyboard.press('Enter');
        await page.keyboard.type('second line');
        await expect.poll(() => rowHeight(page, 'd')).toBeGreaterThan(hd + 5);
        await expect.poll(() => misaligned(page)).toEqual([]);
        await page.keyboard.press('Escape');
        // Tab のインデント（編集モードの outline の列）: Test が Phase 1 の子になり、親のバーが伸びる
        await outlineCell(page, 'c').locator('.outliner-text').dblclick();
        await page.keyboard.press('Tab');
        expect((await saved(page)).nodes.c.parentId).toBe('p');
        await expect(barOf(page, 'p')).toHaveAttribute('data-end', '2026-12-17');
        await expect.poll(() => misaligned(page)).toEqual([]);
        await page.keyboard.press('Shift+Tab');
        expect((await saved(page)).nodes.c.parentId).toBeNull();
        await expect(barOf(page, 'p')).toHaveAttribute('data-end', '2026-12-14');
        await page.keyboard.press('Escape');
        await expect.poll(() => misaligned(page)).toEqual([]);
        // 畳む・開く（表の bullet）
        await outlineCell(page, 'p').locator('.outliner-bullet').click();
        await expect(page.locator('.outliner-gantt-lane')).toHaveCount(5);
        await expect.poll(() => misaligned(page)).toEqual([]);
        await outlineCell(page, 'p').locator('.outliner-bullet').click();
        await expect(page.locator('.outliner-gantt-lane')).toHaveCount(7);
        await expect.poll(() => misaligned(page)).toEqual([]);
        // ノードの D&D（bullet を掴んで Release を一番下へ）: 欄の行の並びも表のとおり
        const b = (await outlineCell(page, 'd').locator('.outliner-bullet').boundingBox())!;
        const tgt = (await outlineCell(page, 'y').boundingBox())!;
        await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
        await page.mouse.down();
        await page.mouse.move(b.x + 10, b.y + 30, { steps: 5 });
        await page.mouse.move(tgt.x + 60, tgt.y + tgt.height * 0.85, { steps: 8 });
        await page.mouse.up();
        expect((await saved(page)).rootIds).toEqual(['p', 'c', 'x', 'y', 'd']);
        await expect(page.locator('.outliner-gantt-lane').last()).toHaveAttribute('data-gantt-id', 'd');
        await expect.poll(() => misaligned(page)).toEqual([]);
        // 行を消す（Cmd+クリックで行を選んで Delete — データベースビューと同じ）
        await outlineCell(page, 'x').click({ modifiers: ['ControlOrMeta'] });
        await page.keyboard.press('Delete');
        expect((await saved(page)).nodes.x).toBeUndefined();
        await expect(laneOf(page, 'x')).toHaveCount(0);
        await expect.poll(() => misaligned(page)).toEqual([]);
        // 行を足す（表で Enter）
        await outlineCell(page, 'y').locator('.outliner-text').dblclick();
        await page.keyboard.press('End');
        await page.keyboard.press('Enter');
        await page.keyboard.type('New task');
        await expect(page.locator('.outliner-gantt-lane')).toHaveCount(7);
        await expect.poll(() => misaligned(page)).toEqual([]);
    });

    test('GDB-AC-2 dragging the border between the table and the chart changes the table width; the vertical scroll of the table and the chart moves together either way, rows stay aligned, and the table\'s own horizontal scroll does not move the chart', async ({ page }) => {
        await boot(page, shown(longPlan()));
        const tableW = () => page.locator('.outliner-tree').evaluate((t) => t.getBoundingClientRect().width);
        const paneLeft = () => page.locator('.outliner-gantt').evaluate((g) => g.getBoundingClientRect().left);
        const w0 = await tableW();
        const sp = (await page.locator('.outliner-gantt-splitter').boundingBox())!;
        await drag(page, { x: sp.x + sp.width / 2, y: sp.y + 300 }, { x: sp.x + sp.width / 2 - 150, y: sp.y + 300 });
        expect(Math.abs((await tableW()) - (w0 - 150))).toBeLessThan(2);
        expect(Math.abs((await paneLeft()) - (await page.locator('.outliner-tree').evaluate((t) => t.getBoundingClientRect().right)))).toBeLessThan(2);
        await drag(page, { x: sp.x + sp.width / 2 - 150, y: sp.y + 300 }, { x: sp.x + sp.width / 2 - 50, y: sp.y + 300 });
        expect(Math.abs((await tableW()) - (w0 - 50))).toBeLessThan(2);
        expect(await misaligned(page)).toEqual([]);
        // 縦のスクロール: 表の上でホイール → 欄もそろう
        const scrolls = () => page.evaluate(() => ({
            t: Math.round((document.querySelector('.outliner-tree') as HTMLElement).scrollTop),
            b: Math.round((document.querySelector('.outliner-gantt-body') as HTMLElement).scrollTop),
        }));
        const tb = (await page.locator('.outliner-tree').boundingBox())!;
        await page.mouse.move(tb.x + 100, tb.y + 300);
        await page.mouse.wheel(0, 400);
        await expect.poll(async () => { const s = await scrolls(); return s.t > 0 && s.t === s.b; }).toBe(true);
        expect(await misaligned(page)).toEqual([]);
        // 欄の上でホイール → 表もそろう
        const before = (await scrolls()).t;
        const gb = (await page.locator('.outliner-gantt-body').boundingBox())!;
        await page.mouse.move(gb.x + 200, gb.y + 300);
        await page.mouse.wheel(0, 300);
        await expect.poll(async () => { const s = await scrolls(); return s.t > before && s.t === s.b; }).toBe(true);
        expect(await misaligned(page)).toEqual([]);
        // 見出しの行はどちらも上に残る（同じ高さ）
        const heads = await page.evaluate(() => {
            const th = document.querySelector('.outliner-tree > .outliner-col-header')!.getBoundingClientRect();
            const gh = document.querySelector('.outliner-gantt-head')!.getBoundingClientRect();
            const t = document.querySelector('.outliner-tree')!.getBoundingClientRect();
            return { tableTop: Math.round(th.top - t.top), headTop: Math.round(gh.top - t.top), th: Math.round(th.height), gh: Math.round(gh.height) };
        });
        expect(heads).toEqual({ tableTop: 0, headTop: 0, th: heads.gh, gh: heads.gh });
        expect(heads.gh).toBeGreaterThanOrEqual(44);
        // 表の横のスクロールは表だけ（欄の時間軸は動かない）
        const left0 = await page.locator('.outliner-gantt-body').evaluate((b) => b.scrollLeft);
        await page.locator('.outliner-tree').evaluate((t) => { t.scrollLeft = 120; });
        await page.waitForTimeout(50);
        expect(await page.locator('.outliner-tree').evaluate((t) => t.scrollLeft)).toBeGreaterThan(0);
        expect(await page.locator('.outliner-gantt-body').evaluate((b) => b.scrollLeft)).toBe(left0);
        // 描き直しても（バーを動かす = 表ごと描き直す）縦の位置はそのまま
        const top0 = (await scrolls()).t;
        await moveBar(page, 'z30', 1);
        await expect.poll(async () => (await scrolls()).t).toBe(top0);
        expect((await scrolls()).b).toBe(top0);
        expect(await misaligned(page)).toEqual([]);
    });
});

/** 幅の広い列（Memo 420px）を足した計画 — 表の欄（入れ物の 6 割まで）より表が広く、表が横にスクロールする */
function widePlan(data: any = plan()) {
    return { ...data, columns: [...data.columns, { id: 'c_memo', type: 'text', name: 'Memo', width: 420 }] };
}
/** n 行の計画（日付・依存関係つき）。表で打つ・選ぶ・幅を変えるときに欄を作り直さないかを見る */
function manyRows(n: number) {
    const data: any = plan();
    for (let i = 0; i < n; i++) {
        const id = 'n' + i;
        data.rootIds.push(id);
        data.nodes[id] = N(id, null, [], 'Task ' + i, {
            columnValues: { c_s: '2026-12-' + String(10 + (i % 9)).padStart(2, '0'), c_e: '2026-12-' + String(20 + (i % 9)) },
            ...(i > 0 && i % 2 === 0 ? { gantt: { deps: ['n' + (i - 1)] } } : {}),
        });
    }
    return data;
}
/** standalone-notes.html（本番の notesWebviewContent.ts と同じ 3 段 — .outliner-container > .outliner-scroll-content > … > .outliner-tree）で開く */
async function bootNotes(page: Page, data: unknown, key = '/n/plan.out'): Promise<void> {
    await page.clock.setFixedTime(TODAY);
    await page.goto('/standalone-notes.html');
    await page.waitForFunction(() => (window as any).__testApi?.ready, undefined, { timeout: 8000 });
    await page.evaluate(({ d, m, k }) => {
        const w = window as any;
        Object.assign(w.__outlinerMessages, m);
        w.__testApi.initNotesPanel([{ filePath: k, title: 'Plan', id: 'outPlan' }], k,
            { version: 1, rootIds: ['outPlan'], items: { outPlan: { type: 'file', id: 'outPlan', title: 'Plan', ext: 'out' } } });
        w.__testApi.initOutliner(JSON.parse(JSON.stringify(d)));
    }, { d: data, m: JA, k: key });
    await page.waitForTimeout(150);
}

test.describe('GDB-AC-2 the chart follows the table without getting in its way (menus, popups, sizes, scroll positions)', () => {
    test('GDB-AC-2 the right-click menu on a bar stays open when selecting that row changes a row height (a multi-line subtext shown in full ↔ its preview), and the rows stay aligned; the Columns panel stays open when the .out is changed from outside', async ({ page }) => {
        const data: any = shown(plan());
        data.nodes.b.subtext = 'line 1\nline 2\nline 3\nline 4';
        await boot(page, data);
        await laneOf(page, 'b').click({ position: { x: 10, y: 5 } });   // b を選ぶ = subtext を全文（行が高くなる）
        await expect.poll(() => rowHeight(page, 'b')).toBeGreaterThan(60);
        // 別のバーを右クリック: 選んだ行が c に替わり、b の行は短くなる（行の高さが変わる）— メニューは閉じない
        const hb = await rowHeight(page, 'b');
        const box = (await barOf(page, 'c').boundingBox())!;
        await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2, { button: 'right' });
        await expect.poll(() => rowHeight(page, 'b')).toBeLessThan(hb - 10);
        await page.waitForTimeout(200);   // 行の高さの変化の次の画面の更新が済む
        await expect(page.locator('.outliner-gantt-menu')).toHaveCount(1);
        await expect(laneOf(page, 'c')).toHaveClass(/is-selected/);
        expect(await misaligned(page)).toEqual([]);
        // メニューはそのまま使える（日付を消す）
        await page.locator('.outliner-gantt-menu .outliner-context-menu-item').click();
        expect(await datesOf(page, 'c')).toEqual(['', '']);
        // 「使う列」の面: 外の変更（MCP）で描き直しても閉じない
        await page.locator('.outliner-gantt-columns-btn').click();
        await expect(page.locator('.outliner-gantt-colmap')).toHaveCount(1);
        const ext: any = await saved(page);
        ext.nodes.d.text = 'Release (MCP)';
        await page.evaluate((d) => (window as any).__hostMessageHandler({ type: 'updateData', data: d }), ext);
        await expect(barOf(page, 'd').locator('.outliner-gantt-bar-text')).toHaveText('Release (MCP)', { timeout: 5000 });
        await expect(page.locator('.outliner-gantt-colmap')).toHaveCount(1);
        await page.locator('.outliner-gantt-colmap-select[data-role="end"]').selectOption('c_s');   // 選べる（開始日と入れ替え）
        expect((await saved(page)).gantt).toMatchObject({ start: 'c_e', end: 'c_s' });
    });

    test('GDB-AC-2 the Columns panel stays inside the chart area at any width (moved left instead of being cut off), so all three selects can be used', async ({ page }) => {
        await boot(page, shown(plan()));
        for (const w of [800, 900, 1100, 1280]) {
            await page.setViewportSize({ width: w, height: 700 });
            await page.waitForTimeout(100);
            await page.locator('.outliner-gantt-columns-btn').click();
            const r = await page.evaluate(() => {
                const s = document.querySelector('.outliner-gantt-split')!.getBoundingClientRect();
                const p = document.querySelector('.outliner-gantt-colmap')!.getBoundingClientRect();
                const sels = Array.from(document.querySelectorAll('.outliner-gantt-colmap-select')).map((e) => e.getBoundingClientRect());
                return { inside: p.left >= s.left - 0.5 && p.right <= s.right + 0.5, selectsInside: sels.every((b) => b.right <= s.right + 0.5 && b.left >= s.left - 0.5) };
            });
            expect({ w, ...r }).toEqual({ w, inside: true, selectsInside: true });
            await page.keyboard.press('Escape');
            await expect(page.locator('.outliner-gantt-colmap')).toHaveCount(0);
        }
        // 狭い幅でも select を選べる
        await page.setViewportSize({ width: 900, height: 700 });
        await page.locator('.outliner-gantt-columns-btn').click();
        await page.locator('.outliner-gantt-colmap-select[data-role="assignee"]').selectOption('');
        expect((await saved(page)).gantt.assignee).toBeNull();
    });

    test('GDB-AC-2 node drag in a table scrolled sideways (the table itself scrolls while the chart is shown) drops at the depth under the pointer', async ({ page }) => {
        await boot(page, shown(widePlan()));
        const tree = page.locator('.outliner-tree');
        await tree.evaluate((t) => { t.scrollLeft = 24; });   // 1 段（24px）横にスクロール
        expect(await tree.evaluate((t) => t.scrollLeft)).toBe(24);
        // Release（d）を Build（b — Phase 1 の子・深さ 1）の行の下半分へ、Build の bullet の x（深さ 1）で落とす → Phase 1 の子（Build の後ろ）
        const src = (await outlineCell(page, 'd').locator('.outliner-bullet').boundingBox())!;
        const bb = (await outlineCell(page, 'b').locator('.outliner-bullet').boundingBox())!;
        const row = (await outlineCell(page, 'b').boundingBox())!;
        await page.mouse.move(src.x + src.width / 2, src.y + src.height / 2);
        await page.mouse.down();
        await page.mouse.move(src.x + 10, src.y - 20, { steps: 5 });
        await page.mouse.move(bb.x + bb.width / 2, row.y + row.height * 0.85, { steps: 8 });
        await page.mouse.up();
        const d = await saved(page);
        expect(d.nodes.p.children).toEqual(['a', 'b', 'd']);
        expect(d.rootIds).toEqual(['p', 'c', 'x', 'y']);
        await expect.poll(() => misaligned(page)).toEqual([]);
    });

    test('GDB-AC-2 typing in the table, moving the selection with ↓ and resizing the window do not rebuild the chart (bars stay the same elements; only the typed bar\'s text changes) — 1000 rows', async ({ page }) => {
        await boot(page, shown(manyRows(1000)));
        await expect(page.locator('.outliner-gantt-lane')).toHaveCount(1007);
        await page.evaluate(() => {
            const w = window as any;
            w.__mut = { body: 0, bars: 0 };
            new MutationObserver((ms) => { w.__mut.body += ms.length; }).observe(document.querySelector('.outliner-gantt-body')!, { childList: true });
            new MutationObserver((ms) => { w.__mut.bars += ms.length; }).observe(document.querySelector('.outliner-gantt-bars')!, { childList: true });
            w.__bar7 = document.querySelector('.outliner-gantt-bar[data-gantt-id="n7"]');
            w.__lane7 = document.querySelector('.outliner-gantt-lane[data-gantt-id="n7"]');
        });
        const state = () => page.evaluate(() => {
            const w = window as any;
            return { ...w.__mut, barKept: w.__bar7.isConnected, laneKept: w.__lane7.isConnected };
        });
        // 表の outline の列で打つ: そのバーの文字だけ変わる
        await outlineCell(page, 'n5').locator('.outliner-text').dblclick();
        await page.keyboard.press('End');
        await page.keyboard.type(' abc');
        await expect(barOf(page, 'n5').locator('.outliner-gantt-bar-text')).toHaveText('Task 5 abc');
        await expect(barOf(page, 'n5')).toHaveAttribute('title', /^Task 5 abc /);
        await page.waitForTimeout(100);
        expect(await state()).toEqual({ body: 0, bars: 0, barKept: true, laneKept: true });
        // IME の変換中は欄を合わせない（確定の compositionend で 1 回 — そのバーの文字だけ）
        const client = await page.context().newCDPSession(page);
        await client.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', windowsVirtualKeyCode: 229, nativeVirtualKeyCode: 229, key: 'Process', code: 'KeyA' });
        await client.send('Input.imeSetComposition', { text: 'て', selectionStart: 1, selectionEnd: 1 });
        await client.send('Input.imeSetComposition', { text: 'てす', selectionStart: 2, selectionEnd: 2 });
        await page.waitForTimeout(150);
        await expect(barOf(page, 'n5').locator('.outliner-gantt-bar-text')).toHaveText('Task 5 abc');
        await client.send('Input.insertText', { text: 'テスト' });
        await client.send('Input.dispatchKeyEvent', { type: 'keyUp', windowsVirtualKeyCode: 229, nativeVirtualKeyCode: 229, key: 'Process', code: 'KeyA' });
        await client.detach();
        await expect(barOf(page, 'n5').locator('.outliner-gantt-bar-text')).toHaveText('Task 5 abcテスト');
        expect(await state()).toEqual({ body: 0, bars: 0, barKept: true, laneKept: true });
        // 選択モードで ↓: 選んだ行の帯・バーの印だけ付け替える
        await page.keyboard.press('Escape');
        for (let i = 0; i < 4; i++) { await page.keyboard.press('ArrowDown'); }
        await expect(laneOf(page, 'n9')).toHaveClass(/is-selected/);
        await expect(barOf(page, 'n9')).toHaveClass(/is-selected/);
        await expect(page.locator('.outliner-gantt-lane.is-selected')).toHaveCount(1);
        await expect(page.locator('.outliner-gantt-bar.is-selected')).toHaveCount(1);
        expect(await state()).toEqual({ body: 0, bars: 0, barKept: true, laneKept: true });
        // ウィンドウの幅を変える（時間軸は足りている）: 作り直さない
        await page.setViewportSize({ width: 1240, height: 760 });
        await page.waitForTimeout(150);
        await page.setViewportSize({ width: 1200, height: 760 });
        await page.waitForTimeout(150);
        expect((await state()).body).toBe(0);
        expect(await misaligned(page)).toEqual([]);
    });

    test('GDB-AC-2 a border drag ends when the button is found released (it was released outside the webview): the table width stops following and no document listener is left; pointercancel ends it too', async ({ page }) => {
        await boot(page, shown(longPlan()));
        const tableW = () => page.locator('.outliner-tree').evaluate((t) => Math.round(t.getBoundingClientRect().width));
        const sp = (await page.locator('.outliner-gantt-splitter').boundingBox())!;
        const x = sp.x + sp.width / 2, y = sp.y + 300;
        await page.mouse.move(x, y);
        await page.mouse.down();
        await page.mouse.move(x - 40, y, { steps: 3 });
        const w1 = await tableW();
        expect(await page.evaluate(() => (window as any).OutlinerGantt._hasDocumentListeners())).toBe(true);
        // webview の外で離して戻ってきた: ボタンは離れている（buttons = 0）
        await page.evaluate(({ cx, cy }) => document.dispatchEvent(new PointerEvent('pointermove', { clientX: cx, clientY: cy, buttons: 0, bubbles: true })), { cx: x - 300, cy: y });
        expect(await tableW()).toBe(w1);
        expect(await page.evaluate(() => (window as any).OutlinerGantt._hasDocumentListeners())).toBe(false);
        await page.mouse.move(x - 200, y, { steps: 2 });
        await page.mouse.up();
        expect(await tableW()).toBe(w1);
        // pointercancel でも終わる
        await page.mouse.move(x - 40, y);
        await page.mouse.down();
        await page.mouse.move(x - 80, y, { steps: 3 });
        const w2 = await tableW();
        await page.evaluate(() => document.dispatchEvent(new PointerEvent('pointercancel', { bubbles: true })));
        expect(await page.evaluate(() => (window as any).OutlinerGantt._hasDocumentListeners())).toBe(false);
        await page.mouse.move(x - 250, y, { steps: 2 });
        await page.mouse.up();
        expect(await tableW()).toBe(w2);
        expect(await misaligned(page)).toEqual([]);
    });

    test('GDB-AC-2 Enter in the chart on a table scrolled sideways brings the edited outline cell into view (typing is never in a hidden cell)', async ({ page }) => {
        await boot(page, shown(widePlan()));
        const tree = page.locator('.outliner-tree');
        await tree.evaluate((t) => { t.scrollLeft = t.scrollWidth; });   // 右の端まで（outline の列 300px は全部隠れる）
        expect(await tree.evaluate((t) => t.scrollLeft)).toBeGreaterThan(320);
        await laneOf(page, 'c').click({ position: { x: 10, y: 5 } });
        await page.keyboard.press('Enter');
        await expect(outlineCell(page, 'c').locator('.outliner-text')).toBeFocused();
        const r = await page.evaluate(() => {
            const t = document.querySelector('.outliner-tree')!.getBoundingClientRect();
            const e = (document.activeElement as HTMLElement).getBoundingClientRect();
            return { left: e.left >= t.left - 1, right: e.right <= t.right + 1 };
        });
        expect(r).toEqual({ left: true, right: true });
        await page.keyboard.press('End');
        await page.keyboard.type(' v2');
        await page.keyboard.press('Escape');
        expect((await saved(page)).nodes.c.text).toBe('Test v2');
    });

    test('GDB-AC-2 pressing a lane or a bar in the chart closes the table\'s column menu (popups that close on a press outside them)', async ({ page }) => {
        await boot(page, shown(plan()));
        const openColMenu = async () => {
            await page.click('.outliner-col-header[data-col-id="c_s"] .outliner-col-menu-btn');
            await expect(page.locator('.outliner-col-ctx-menu')).toHaveCount(1);
            // 列のメニューは外側の押下を見るリスナーを次の task（setTimeout 0）で付ける。それより後の task まで待つ（人の操作より速い
            // 押下を、ブラウザが入力を先に処理すると取りこぼす — 重いときのテストだけの競走）
            await page.evaluate(() => new Promise((r) => setTimeout(r, 0)));
        };
        await openColMenu();
        await laneOf(page, 'y').click({ position: { x: 30, y: 5 } });
        await expect(page.locator('.outliner-col-ctx-menu')).toHaveCount(0);
        await openColMenu();
        const box = (await barOf(page, 'c').boundingBox())!;
        await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
        await expect(page.locator('.outliner-col-ctx-menu')).toHaveCount(0);
        await expect(barOf(page, 'c')).toHaveClass(/is-selected/);
        // 欄を押しても文字の選択は始まらない（バーを引いても文字を選ばない — 表の選択モードの受け口の選択は別）
        await page.evaluate(() => window.getSelection()!.removeAllRanges());
        await moveBar(page, 'c', 1);
        const selected = await page.evaluate(() => {
            const s = window.getSelection()!;
            if (!s.rangeCount || s.isCollapsed) { return ''; }
            const n = s.anchorNode as Node;
            const at = (n.nodeType === 1 ? n : n.parentElement) as HTMLElement;
            return at && at.closest('.outliner-table-sel-proxy') ? '' : String(s);
        });
        expect(selected).toBe('');
        expect(await datesOf(page, 'c')).toEqual(['2026-12-16', '2026-12-18']);
    });

    test('GDB-AC-2 changing a column width moves the border right away (until the border is dragged by hand), and an unrelated action afterwards does not move it', async ({ page }) => {
        await boot(page, shown(plan()));
        const geo = () => page.evaluate(() => {
            const t = document.querySelector('.outliner-tree')!.getBoundingClientRect();
            const g = document.querySelector('.outliner-gantt')!.getBoundingClientRect();
            const split = document.querySelector('.outliner-gantt-split') as HTMLElement;
            const m = (window as any).Outliner.getModel();
            const natural = m.columns.reduce((s: number, c: any) => s + c.width, 0);
            return { table: Math.round(t.width), joined: Math.abs(g.left - t.right) < 1.5, natural, cap: Math.round(split.clientWidth * 0.6) };
        });
        const g0 = await geo();
        expect(g0.joined).toBe(true);
        expect(g0.table).toBeGreaterThan(g0.natural);          // 列の幅の合計 + 縦のスクロールバー
        expect(g0.table).toBeLessThan(g0.natural + 30);
        const dragHandle = async (colId: string, dx: number) => {
            const h = (await page.locator(`.outliner-col-header[data-col-id="${colId}"] .outliner-col-resize-handle`).boundingBox())!;
            await drag(page, { x: h.x + 1, y: h.y + h.height / 2 }, { x: h.x + 1 + dx, y: h.y + h.height / 2 });
        };
        // 狭める（outline の列 300 → 240px）: 境目もすぐ左へ（表に合わせる）
        await dragHandle('col_outliner', -60);
        let g1 = await geo();
        expect(g1.natural).toBe(g0.natural - 60);
        await expect.poll(async () => (await geo()).table).toBe(g0.table - 60);
        g1 = await geo();
        expect(g1.joined).toBe(true);
        // 関係のない操作（バーを動かす = 表ごと描き直す）のあとも同じ
        await moveBar(page, 'c', 1);
        expect((await geo()).table).toBe(g1.table);
        // 広げる: 入れ物の 6 割まで、すぐに
        await dragHandle('c_s', 260);
        await expect.poll(async () => (await geo()).table).toBe(Math.min(g1.table + 260, g0.cap));
        await moveBar(page, 'c', -1);
        expect((await geo()).table).toBe(Math.min(g1.table + 260, g0.cap));
        // 境目を手で動かしたあとは、列の幅を変えても境目は動かない（表が横にスクロールする）
        const sp = (await page.locator('.outliner-gantt-splitter').boundingBox())!;
        await drag(page, { x: sp.x + sp.width / 2, y: sp.y + 200 }, { x: sp.x + sp.width / 2 - 100, y: sp.y + 200 });
        const w3 = (await geo()).table;
        await dragHandle('c_e', -40);
        await page.waitForTimeout(100);
        expect((await geo()).table).toBe(w3);
        expect(await misaligned(page)).toEqual([]);
    });

    test('GDB-AC-2 Notes: going back to a tab whose .out shows the chart restores the table\'s scroll and the chart\'s time axis (each .out keeps its own place; a new .out starts at the top and at today)', async ({ page }) => {
        await page.clock.setFixedTime(TODAY);
        await page.goto('/standalone-notes.html');
        await page.waitForFunction(() => (window as any).__testApi?.ready, undefined, { timeout: 8000 });
        const A = shown(longPlan());
        const B: any = shown(longPlan(30));
        B.title = 'Other';
        await page.evaluate(() => {
            const w = window as any;
            w.__testApi.initNotesPanel(
                [{ filePath: '/n/a.out', title: 'A', id: 'outA' }, { filePath: '/n/b.out', title: 'B', id: 'outB' }], '/n/a.out',
                { version: 1, rootIds: ['outA', 'outB'], items: { outA: { type: 'file', id: 'outA', title: 'A', ext: 'out' }, outB: { type: 'file', id: 'outB', title: 'B', ext: 'out' } } });
            w.__testApi.initOutliner();
            w.__testApi.initTabManager();
            w.__notesTabManager.initFirstTab('/n/a.out', 'out', 'A');
        });
        const send = (m: unknown) => page.evaluate((msg) => (window as any).__hostMessageHandler(msg), m);
        const pos = () => page.evaluate(() => ({
            top: Math.round((document.querySelector('.outliner-tree') as HTMLElement).scrollTop),
            bodyTop: Math.round((document.querySelector('.outliner-gantt-body') as HTMLElement).scrollTop),
            left: Math.round((document.querySelector('.outliner-gantt-body') as HTMLElement).scrollLeft),
        }));
        await send({ type: 'updateData', data: A, fileChangeId: 'a1', outFileKey: '/n/a.out' });
        await expect(page.locator('.outliner-gantt')).toHaveCount(1);
        const firstLeft = (await pos()).left;
        expect(firstLeft).toBeGreaterThan(0);   // 初めて: 今日を左寄りに
        // A で表を下へ・時間軸を右へ
        await page.evaluate(() => {
            const t = document.querySelector('.outliner-tree') as HTMLElement;
            t.scrollTop = 300;
            const b = document.querySelector('.outliner-gantt-body') as HTMLElement;
            b.scrollLeft = 400;
        });
        await expect.poll(pos).toEqual({ top: 300, bodyTop: 300, left: 400 });
        // 新しいタブで B（欄を出している別の .out）: 一番上・今日のあたりから
        await page.evaluate(() => (window as any).__notesTabManager.openInNewTab('/n/b.out', 'out', 'B'));
        await send({ type: 'updateData', data: B, fileChangeId: 'b1', outFileKey: '/n/b.out' });
        await expect(page.locator('.outliner-page-title-input')).toHaveValue('Other');
        await expect.poll(pos).toEqual({ top: 0, bodyTop: 0, left: firstLeft });
        // A のタブへ戻る: 表の縦の位置（タブが覚える — 欄を出している間は表が持ち主）と、時間軸の位置（欄がファイルごとに覚える）
        await page.evaluate(() => { const tm = (window as any).__notesTabManager; tm.activateTab(tm.getTabs()[0].id); });
        await send({ type: 'updateData', data: A, fileChangeId: 'a2', outFileKey: '/n/a.out' });
        await expect(page.locator('.outliner-page-title-input')).toHaveValue('Plan');
        await expect.poll(pos).toEqual({ top: 300, bodyTop: 300, left: 400 });
        expect(await misaligned(page)).toEqual([]);
        // B へ戻っても B の位置（一番上）
        await page.evaluate(() => { const tm = (window as any).__notesTabManager; tm.activateTab(tm.getTabs()[1].id); });
        await send({ type: 'updateData', data: B, fileChangeId: 'b2', outFileKey: '/n/b.out' });
        await expect.poll(pos).toEqual({ top: 0, bodyTop: 0, left: firstLeft });
    });
});

// 本番の .out エディタ・Notes と同じ 3 段の DOM（.outliner-scroll-content を overflow: clip にして表と欄だけがスクロールする形・
// 72px の見出しの固定の上書き）でも、表の操作・行のそろい・境目・縦のスクロールが同じに動く（standalone-outliner.html は 2 段）
test.describe('GDB-AC-2 Notes (the production DOM with .outliner-scroll-content): the table operations, row alignment, the border and the vertical scroll', () => {
    test('GDB-AC-2 Notes: column width drag, adding a column, typing that wraps, Tab indent, collapse / expand and node drag keep every lane at the position and height of its row', async ({ page }) => {
        const data: any = shown(plan());
        data.nodes.b.text = 'Build the whole thing with a long name that wraps in a narrow column';
        await bootNotes(page, data);
        await expect(page.locator('.outliner-scroll-content .outliner-gantt-split .outliner-tree')).toHaveCount(1);
        expect(await misaligned(page)).toEqual([]);
        const h0 = await rowHeight(page, 'b');
        const handle = (await page.locator('.outliner-col-header[data-col-id="col_outliner"] .outliner-col-resize-handle').boundingBox())!;
        await drag(page, { x: handle.x + 1, y: handle.y + handle.height / 2 }, { x: handle.x - 150, y: handle.y + handle.height / 2 });
        await expect.poll(() => rowHeight(page, 'b')).toBeGreaterThan(h0 + 5);
        await expect.poll(() => misaligned(page)).toEqual([]);
        await page.click('.outliner-col-header[data-col-id="c_e"] .outliner-col-menu-btn');
        await page.locator('.outliner-col-ctx-menu .outliner-col-ctx-item').filter({ hasText: 'Insert column to the right' }).click();
        await page.locator('.outliner-add-col-dialog .outliner-add-col-name').fill('Memo');
        await page.locator('.outliner-add-col-dialog .outliner-add-col-submit').click();
        await expect(page.locator('.outliner-tree > .outliner-col-header .outliner-col-header-label')).toHaveText(['Outline', '開始日', '終了日', 'Memo', '担当者']);
        const memoId = (await saved(page)).columns[3].id;
        const hd = await rowHeight(page, 'd');
        await tableCell(page, 'd', memoId).dblclick();
        await page.keyboard.type('first line');
        await page.keyboard.press('Enter');
        await page.keyboard.type('second line');
        await expect.poll(() => rowHeight(page, 'd')).toBeGreaterThan(hd + 5);
        await expect.poll(() => misaligned(page)).toEqual([]);
        await page.keyboard.press('Escape');
        await outlineCell(page, 'c').locator('.outliner-text').dblclick();
        await page.keyboard.press('Tab');
        expect((await saved(page)).nodes.c.parentId).toBe('p');
        await expect.poll(() => misaligned(page)).toEqual([]);
        await page.keyboard.press('Shift+Tab');
        await page.keyboard.press('Escape');
        await outlineCell(page, 'p').locator('.outliner-bullet').click();
        await expect(page.locator('.outliner-gantt-lane')).toHaveCount(5);
        await expect.poll(() => misaligned(page)).toEqual([]);
        await outlineCell(page, 'p').locator('.outliner-bullet').click();
        await expect(page.locator('.outliner-gantt-lane')).toHaveCount(7);
        const b = (await outlineCell(page, 'd').locator('.outliner-bullet').boundingBox())!;
        const tgt = (await outlineCell(page, 'y').boundingBox())!;
        await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
        await page.mouse.down();
        await page.mouse.move(b.x + 10, b.y + 30, { steps: 5 });
        await page.mouse.move(tgt.x + 60, tgt.y + tgt.height * 0.85, { steps: 8 });
        await page.mouse.up();
        expect((await saved(page)).rootIds).toEqual(['p', 'c', 'x', 'y', 'd']);
        await expect.poll(() => misaligned(page)).toEqual([]);
    });

    test('GDB-AC-2 Notes: the border drag, the vertical scroll of the table and the chart together, the header rows at the top of both (not 72px down), and the outside does not scroll', async ({ page }) => {
        await bootNotes(page, shown(longPlan()));
        const tableW = () => page.locator('.outliner-tree').evaluate((t) => t.getBoundingClientRect().width);
        const w0 = await tableW();
        const sp = (await page.locator('.outliner-gantt-splitter').boundingBox())!;
        await drag(page, { x: sp.x + sp.width / 2, y: sp.y + 200 }, { x: sp.x + sp.width / 2 - 120, y: sp.y + 200 });
        expect(Math.abs((await tableW()) - (w0 - 120))).toBeLessThan(2);
        expect(await misaligned(page)).toEqual([]);
        const scrolls = () => page.evaluate(() => ({
            t: Math.round((document.querySelector('.outliner-tree') as HTMLElement).scrollTop),
            b: Math.round((document.querySelector('.outliner-gantt-body') as HTMLElement).scrollTop),
            outer: Math.round((document.querySelector('.outliner-scroll-content') as HTMLElement).scrollTop),
        }));
        const tb = (await page.locator('.outliner-tree').boundingBox())!;
        await page.mouse.move(tb.x + 100, tb.y + 200);
        await page.mouse.wheel(0, 400);
        await expect.poll(async () => { const s = await scrolls(); return s.t > 0 && s.t === s.b; }).toBe(true);
        const gb = (await page.locator('.outliner-gantt-body').boundingBox())!;
        const before = (await scrolls()).t;
        await page.mouse.move(gb.x + 200, gb.y + 200);
        await page.mouse.wheel(0, 300);
        await expect.poll(async () => { const s = await scrolls(); return s.t > before && s.t === s.b; }).toBe(true);
        expect((await scrolls()).outer).toBe(0);
        expect(await misaligned(page)).toEqual([]);
        const heads = await page.evaluate(() => {
            const th = document.querySelector('.outliner-tree > .outliner-col-header')!.getBoundingClientRect();
            const gh = document.querySelector('.outliner-gantt-head')!.getBoundingClientRect();
            const t = document.querySelector('.outliner-tree')!.getBoundingClientRect();
            const sc = document.querySelector('.outliner-scroll-content') as HTMLElement;
            return { tableTop: Math.round(th.top - t.top), headTop: Math.round(gh.top - t.top), same: Math.round(th.height) === Math.round(gh.height), overflow: getComputedStyle(sc).overflowY };
        });
        expect(heads).toEqual({ tableTop: 0, headTop: 0, same: true, overflow: 'clip' });
    });
});

// ─────────────────────────────── GDB-AC-3 ───────────────────────────────

/** 直角の線だけ（M のあとは H / V だけ — 曲線 C / Q / A / S / T・斜めの L は無い） */
const ORTHO = /^M-?[\d.]+,-?[\d.]+( [HV]-?[\d.]+)+$/;
/**
 * 依存関係の線の形と、前・後ろのバー・行の帯の位置（時間軸の座標 = 線の座標）。segs = d を区切った M / H / V と値、
 * end = 線の終わり、beforeEnd = 終わりの 1px 手前（終わりへ入る向き = 矢じりの向き — marker は orient="auto"）
 */
async function linkGeo(page: Page, from: string, to: string) {
    return page.evaluate(({ f, t }) => {
        const p = document.querySelector(`path.outliner-gantt-link[data-from="${f}"][data-to="${t}"]`) as SVGPathElement;
        const d = p.getAttribute('d') || '';
        const time = document.querySelector('.outliner-gantt-time')!.getBoundingClientRect();
        const rect = (sel: string) => { const r = document.querySelector(sel)!.getBoundingClientRect(); return { left: r.left - time.left, right: r.right - time.left, top: r.top - time.top, bottom: r.bottom - time.top, mid: r.top - time.top + r.height / 2 }; };
        const len = p.getTotalLength();
        const e = p.getPointAtLength(len), b = p.getPointAtLength(Math.max(0, len - 1));
        return {
            d, marker: p.getAttribute('marker-end'),
            segs: d.split(' ').map((c) => ({ k: c[0], v: c.slice(1).split(',').map(Number) })),
            end: { x: e.x, y: e.y }, beforeEnd: { x: b.x, y: b.y },
            from: rect(`.outliner-gantt-bar[data-gantt-id="${f}"]`), to: rect(`.outliner-gantt-bar[data-gantt-id="${t}"]`),
            fromLane: rect(`.outliner-gantt-lane[data-gantt-id="${f}"]`), toLane: rect(`.outliner-gantt-lane[data-gantt-id="${t}"]`),
        };
    }, { f: from, t: to });
}
type LinkGeo = Awaited<ReturnType<typeof linkGeo>>;
const kindsOf = (g: LinkGeo) => g.segs.map((c) => c.k).join('');
/** 横の線が左へ戻る所（x が減る H）があるか */
const goesBack = (g: LinkGeo) => {
    let x = g.segs[0].v[0];
    for (const s of g.segs.slice(1)) {
        if (s.k === 'H') { if (s.v[0] < x - 0.01) { return true; } x = s.v[0]; }
    }
    return false;
};

test.describe('GDB-AC-3 text on the bars, and dependency lines with right angles', () => {
    test('GDB-AC-3 a bar shows its node\'s text inside (set as text — markdown marks and link URLs are removed, HTML is not read); text longer than a short bar runs past its right end; a parent bar shows it inside too (D7)', async ({ page }) => {
        const data: any = shown(plan({ dates: { c: ['2026-12-15', '2026-12-15'] } }));
        data.nodes.b.text = '**Build** [spec](https://example.com/spec)\nsecond line';
        data.nodes.c.text = 'A long task name on a one-day bar';
        data.nodes.d.text = 'Release <b>now</b> #web';
        await boot(page, data);
        const label = (id: string) => barOf(page, id).locator('.outliner-gantt-bar-label');
        await expect(barOf(page, 'b').locator('.outliner-gantt-bar-text')).toHaveText('Build spec');   // 1 行目・印と URL を外す
        await expect(barOf(page, 'd').locator('.outliner-gantt-bar-text')).toHaveText('Release <b>now</b> #web');
        expect(await page.locator('.outliner-gantt-bar b, .outliner-gantt-bar a, .outliner-gantt-bar strong').count()).toBe(0);   // HTML として読まない
        const geo = async (id: string) => page.evaluate((nid) => {
            const bar = document.querySelector(`.outliner-gantt-bar[data-gantt-id="${nid}"]`) as HTMLElement;
            const lab = bar.querySelector('.outliner-gantt-bar-label') as HTMLElement;
            const a = bar.getBoundingClientRect(), b = lab.getBoundingClientRect();
            return { barLeft: a.left, barRight: a.right, barMid: a.top + a.height / 2, labLeft: b.left, labRight: b.right, labMid: b.top + b.height / 2, overflow: getComputedStyle(bar).overflow };
        }, id);
        // 長いバー: 文字はバーの中に収まる
        const gb = await geo('b');
        expect(gb.labLeft).toBeGreaterThan(gb.barLeft);
        expect(gb.labRight).toBeLessThanOrEqual(gb.barRight);
        // 1 日のバー: 中から始まり、右へはみ出して出る（切らない）
        const gc = await geo('c');
        expect(gc.labLeft).toBeGreaterThan(gc.barLeft);
        expect(gc.labLeft).toBeLessThan(gc.barRight);
        expect(gc.labRight).toBeGreaterThan(gc.barRight + 40);
        expect(gc.overflow).toBe('visible');
        expect(Math.abs(gc.labMid - gc.barMid)).toBeLessThan(2);
        await expect(label('c')).toBeVisible();
        // 親のバー: 文字は普通のバーと同じく中に（D7 — 前は細いバーの右に出していた。形の細部は GDB-AC-5）
        const gp = await geo('p');
        expect(gp.labLeft).toBeGreaterThan(gp.barLeft);
        expect(gp.labRight).toBeLessThanOrEqual(gp.barRight);
        expect(Math.abs(gp.labMid - gp.barMid)).toBeLessThan(2);
        await expect(barOf(page, 'p').locator('.outliner-gantt-bar-text')).toHaveText('Phase 1');
        // 名前を変えるとバーの文字も（表で打つ）
        await outlineCell(page, 'd').locator('.outliner-text').dblclick();
        await page.keyboard.press('End');
        await page.keyboard.type(' v2');
        await expect(barOf(page, 'd').locator('.outliner-gantt-bar-text')).toHaveText('Release <b>now</b> #web v2');
    });

    test('GDB-AC-3 dependency lines are made of horizontal and vertical segments only (no curves): a successor that starts the next day or days later gets ┗→ (down from under the predecessor bar, then right into its start with the arrowhead — no zig-zag back to the left); a line made by dragging has the same shape', async ({ page }) => {
        // b は a の翌日（12/09 → 12/10）、d は c の 3 日あと（12/17 → 12/21）。形の寸法は GDB-AC-5
        await boot(page, shown(plan({ deps: { b: ['a'], d: ['c'] }, dates: { d: ['2026-12-21', '2026-12-22'] } })));
        const near = (a: number, b: number) => expect(Math.abs(a - b)).toBeLessThan(1);
        for (const [f, t] of [['a', 'b'], ['c', 'd']]) {
            const g = await linkGeo(page, f, t);
            expect(g.d).toMatch(ORTHO);
            expect(g.marker).toBe('url(#outliner-gantt-arrowhead)');
            expect(kindsOf(g)).toBe('MVH');                 // 縦 1 本 → 横 1 本
            near(g.segs[0].v[1], g.from.bottom);            // 前のバーの下の辺から
            near(g.segs[1].v[0], g.toLane.mid);             // 後ろの行の真ん中まで降りて
            near(g.segs[2].v[0], g.to.left);                // 右へ後ろの頭まで（→ で入る）
            expect(goesBack(g)).toBe(false);
        }
        // つないで出来た線も同じ形（x にバーを引いてから、c → 下の行の x へ — 12/17 → 12/18 の翌日）
        const yx = await rowY(page, 'x');
        await drag(page, { x: await dayX(page, '2026-12-18'), y: yx }, { x: await dayX(page, '2026-12-19'), y: yx });
        await barOf(page, 'c').hover();
        const h = (await page.locator('.outliner-gantt-bar[data-gantt-id="c"] .outliner-gantt-link-handle').boundingBox())!;
        const tx = (await barOf(page, 'x').boundingBox())!;
        await drag(page, { x: h.x + h.width / 2, y: h.y + h.height / 2 }, { x: tx.x + Math.min(tx.width / 2, 20), y: tx.y + tx.height / 2 });
        const cx = await linkGeo(page, 'c', 'x');
        expect(cx.d).toMatch(ORTHO);
        expect(kindsOf(cx)).toBe('MVH');
        near(cx.segs[0].v[1], cx.from.bottom);
        near(cx.segs[1].v[0], cx.toLane.mid);
        near(cx.segs[2].v[0], cx.to.left);
        expect(goesBack(cx)).toBe(false);
        // どの線にも曲線（C / Q / A / S / T）・斜めの線（L）は無い
        const all = await page.evaluate(() => Array.from(document.querySelectorAll('path.outliner-gantt-link, path.outliner-gantt-link-hit')).map((e) => e.getAttribute('d') || ''));
        expect(all.length).toBeGreaterThanOrEqual(6);
        for (const d of all) { expect(d).toMatch(ORTHO); }
    });

    test('GDB-AC-3 text that runs past a short bar has a halo of the background colour and is drawn above the lines, so a dependency line to a row further down — its vertical part crosses the rows in between — does not hide the letters', async ({ page }) => {
        // c は 1 日のバー（文字が右へはみ出す）。b → d は c の行をまたぐ ┗→: b の下の辺（b の終わりの 8px 手前）から d の行まで縦に
        // 降りる線が、c のはみ出した文字の上を通る
        const data: any = shown(plan({ dates: { c: ['2026-12-12', '2026-12-12'], d: ['2026-12-16', '2026-12-17'] }, deps: { d: ['b'] } }));
        data.nodes.c.text = 'A long task name on a one-day bar';
        await boot(page, data);
        const r = await page.evaluate(() => {
            const time = document.querySelector('.outliner-gantt-time')!.getBoundingClientRect();
            const bar = document.querySelector('.outliner-gantt-bar[data-gantt-id="c"]') as HTMLElement;
            const label = bar.querySelector('.outliner-gantt-bar-label') as HTMLElement;
            const lr = label.getBoundingClientRect();
            const path = document.querySelector('path.outliner-gantt-link[data-from="b"][data-to="d"]') as SVGPathElement;
            const segs = (path.getAttribute('d') || '').split(' ');
            const [mx, my] = segs[0].slice(1).split(',').map(Number);
            const downX = mx + time.left, y1 = my + time.top, y2 = parseFloat(segs[1].slice(1)) + time.top;   // 縦の線（降りる x・上端・下端）
            const probe = document.createElement('div');
            probe.style.color = 'var(--fr-color-bg-app)';
            document.body.appendChild(probe);
            const bg = getComputedStyle(probe).color;
            probe.remove();
            const links = document.querySelector('.outliner-gantt-links') as HTMLElement;
            return {
                shape: segs.map((s) => s[0]).join(''),
                // 線の縦の部分が、はみ出した文字の範囲を上から下まで通る
                crosses: downX > lr.left && downX < lr.right && y1 < lr.top && y2 > lr.bottom,
                shadow: getComputedStyle(label).textShadow, bg,
                above: +getComputedStyle(bar).zIndex > +getComputedStyle(links).zIndex,
            };
        });
        expect(r.shape).toBe('MVH');
        expect(r.crosses).toBe(true);
        expect(r.above).toBe(true);
        expect(r.shadow).not.toBe('none');
        expect(r.shadow).toContain(r.bg);   // 縁取りは地の色（テーマに合わせる — --fr-color-bg-app）
    });
});

// ─────────────────────────────── GDB-AC-5（D5 の改め・D7） ───────────────────────────────

/**
 * ┗→ の寸法（D5 の改め）: 縦 1 本 → 横 1 本だけ。前のバーの下の辺（up = 後ろの行が上: 上の辺）の dropX（前のバーの中）から縦に後ろの行の
 * 真ん中まで → 右へ後ろの頭まで。線の終わり = 後ろのバーの左端・行の真ん中で、右向きに入る（矢じり）。左へ戻る横の線は無い
 */
function expectElbow(g: LinkGeo, dropX: number, up = false): void {
    const near = (a: number, b: number, what: string) => expect(Math.abs(a - b), `${what}: ${a} vs ${b} (${g.d})`).toBeLessThan(0.6);
    expect(g.d).toMatch(ORTHO);
    expect(kindsOf(g), g.d).toBe('MVH');
    const [m, v, h] = g.segs;
    near(m.v[0], dropX, 'drops at');
    expect(m.v[0]).toBeGreaterThanOrEqual(g.from.left - 0.01);   // 前のバーの中から
    expect(m.v[0]).toBeLessThanOrEqual(g.from.right + 0.01);
    near(m.v[1], up ? g.from.top : g.from.bottom, up ? 'from the top edge of the predecessor bar' : 'from the bottom edge of the predecessor bar');
    near(v.v[0], g.toLane.mid, 'to the middle of the successor row');
    near(h.v[0], g.to.left, 'right into the successor start');
    expect(h.v[0] - m.v[0]).toBeGreaterThanOrEqual(8 - 0.01);   // 横の線に矢じり（8px）が入る
    expect(goesBack(g)).toBe(false);
    near(g.end.x, g.to.left, 'ends at the successor start');
    near(g.end.y, g.toLane.mid, 'ends at the middle of the successor row');
    expect(g.beforeEnd.x).toBeLessThan(g.end.x);                  // 右向きに入る（矢じりは線の向き — orient="auto"）
    near(g.beforeEnd.y, g.end.y, 'enters horizontally');
    expect(g.marker).toBe('url(#outliner-gantt-arrowhead)');
}

test.describe('GDB-AC-5 dependency lines are ┗→, and parent bars look like summary bars', () => {
    test('GDB-AC-5 a dependency line goes down from the bottom edge of the predecessor bar 8px before the successor\'s start (inside the predecessor bar), then right into the successor\'s start with the arrowhead: the next day, a gap of several days (it drops 8px before the predecessor\'s end) and a successor several rows down — nothing goes back to the left', async ({ page }) => {
        // a → b: 翌日（12/09 → 12/10）・すぐ下の行 / c → d: 3 日あく（12/17 → 12/21）/ b → x: 翌日（12/14 → 12/15）・3 行下（c・d の行をまたぐ）
        await boot(page, shown(plan({
            deps: { b: ['a'], d: ['c'], x: ['b'] },
            dates: { d: ['2026-12-21', '2026-12-22'], x: ['2026-12-15', '2026-12-16'] },
        })));
        expect(await page.evaluate(() => (window as any).OutlinerGantt.ARROW_LEN)).toBe(8);
        // 翌日: 前の終わり = 後ろの頭。後ろの頭の 8px 手前（= 前の終わりの 8px 手前・前のバーの中）から降り、横は矢じりの 8px
        const ab = await linkGeo(page, 'a', 'b');
        expect(Math.abs(ab.from.right - ab.to.left)).toBeLessThan(0.6);
        expectElbow(ab, ab.to.left - 8);
        // 何日もあく: 後ろの頭の 8px 手前は前のバーの外 → 前のバーの中に収める（前の終わりの 8px 手前 — 翌日の線と同じ所）
        const cd = await linkGeo(page, 'c', 'd');
        expect(cd.to.left - cd.from.right).toBeGreaterThan(3 * 28 - 1);
        expectElbow(cd, cd.from.right - 8);
        // 何行も下: 縦の線が間の行（c・d）をまたいで、x の行の真ん中で右へ
        const bx = await linkGeo(page, 'b', 'x');
        expectElbow(bx, bx.to.left - 8);
        const between = await page.evaluate(() => ['c', 'd'].map((id) => {
            const r = document.querySelector(`.outliner-gantt-lane[data-gantt-id="${id}"]`)!.getBoundingClientRect();
            const t = document.querySelector('.outliner-gantt-time')!.getBoundingClientRect();
            return { top: r.top - t.top, bottom: r.bottom - t.top };
        }));
        expect(bx.segs[0].v[1]).toBeLessThan(between[0].top);
        expect(bx.segs[1].v[0]).toBeGreaterThan(between[1].bottom);
        // 矢じりの先 = 線の終わり（refX = 8）・向きは線に合わせる・太さで大きさを変えない
        expect(await page.evaluate(() => {
            const m = document.querySelector('#outliner-gantt-arrowhead')!;
            return [m.getAttribute('refX'), m.getAttribute('orient'), m.getAttribute('markerUnits')];
        })).toEqual(['8', 'auto', 'userSpaceOnUse']);
    });

    test('GDB-AC-5 a successor in a row above its predecessor gets the same shape upward (┏→ — up from the top edge of the predecessor bar, then right into its start), the next day and with a gap; only a backward link (the successor starts left of the predecessor\'s start + 8px) takes the other right-angled route, still entering its start from the left', async ({ page }) => {
        // d → c: c は d の上の行・翌日（12/12 → 12/13）/ y → x: x は y の上の行・4 日あく（12/02 → 12/07）/ b → a: a は b より前に始まる（後ろ向き）
        await boot(page, shown(plan({
            deps: { c: ['d'], x: ['y'], a: ['b'] },
            dates: { d: ['2026-12-10', '2026-12-12'], c: ['2026-12-13', '2026-12-15'], y: ['2026-12-01', '2026-12-02'], x: ['2026-12-07', '2026-12-08'] },
        })));
        const dc = await linkGeo(page, 'd', 'c');
        expect(dc.toLane.bottom).toBeLessThanOrEqual(dc.fromLane.top + 0.6);   // 後ろの行が上
        expectElbow(dc, dc.to.left - 8, true);
        expect(dc.segs[1].v[0]).toBeLessThan(dc.segs[0].v[1]);                 // 上へ
        const yx = await linkGeo(page, 'y', 'x');
        expect(yx.toLane.bottom).toBeLessThanOrEqual(yx.fromLane.top + 0.6);
        expectElbow(yx, yx.from.right - 8, true);
        // 後ろ向き（日付が食い違った依存関係）だけ別の直角の折れ線: 前の終わりから右へ出て、後ろの頭の手前まで左へ戻り、右向きに入る
        const ba = await linkGeo(page, 'b', 'a');
        expect(ba.to.left).toBeLessThan(ba.from.left + 8);
        expect(ba.d).toMatch(ORTHO);
        expect(kindsOf(ba)).toBe('MHVHVH');
        expect(goesBack(ba)).toBe(true);
        expect(Math.abs(ba.end.x - ba.to.left)).toBeLessThan(0.6);
        expect(Math.abs(ba.end.y - ba.toLane.mid)).toBeLessThan(0.6);
        expect(ba.beforeEnd.x).toBeLessThan(ba.end.x);
        expect(ba.marker).toBe('url(#outliner-gantt-arrowhead)');
    });

    test('GDB-AC-5 a parent bar (set from its children) is as tall as the other bars with its text inside (running past its right end when the bar is short) and a small downward notch at both ends; a click on it — also on a notch — selects it with the highlight; a 1-day parent keeps its 1-day width with notches that fit; the today line stays above it', async ({ page }) => {
        const data: any = shown(plan());
        // 2 つ目の親 q: 子は今日（12/09）の 1 日だけ — 親のバーも 1 日（短い・今日の線が通る）
        data.rootIds.push('q');
        data.nodes.q = N('q', null, ['q1'], 'Phase 2 with a long name', {});
        data.nodes.q1 = N('q1', 'q', [], 'Tiny', { columnValues: { c_s: '2026-12-09', c_e: '2026-12-09' } });
        await boot(page, data);
        await expect(barOf(page, 'p')).toHaveClass(/is-summary/);
        await expect(barOf(page, 'q')).toHaveClass(/is-summary/);
        const geo = (id: string) => page.evaluate((nid) => {
            const bar = document.querySelector(`.outliner-gantt-bar[data-gantt-id="${nid}"]`) as HTMLElement;
            const lane = document.querySelector(`.outliner-gantt-lane[data-gantt-id="${nid}"]`) as HTMLElement;
            const lab = bar.querySelector('.outliner-gantt-bar-label') as HTMLElement;
            const a = bar.getBoundingClientRect(), b = lab.getBoundingClientRect(), l = lane.getBoundingClientRect();
            const cs = getComputedStyle(bar);
            const notch = (which: string) => { const s = getComputedStyle(bar, which); return { content: s.content, size: s.borderTopWidth, color: s.borderTopColor }; };
            const hit = (x: number, y: number) => {
                const e = document.elementFromPoint(x, y) as HTMLElement | null;
                const owner = e && (e.closest('.outliner-gantt-bar') || e.closest('.outliner-gantt-lane'));
                return owner ? (owner.classList.contains('outliner-gantt-bar') ? 'bar' : 'lane') + ':' + owner.getAttribute('data-gantt-id') : String(e && e.className);
            };
            return {
                left: a.left, right: a.right, top: a.top, bottom: a.bottom, width: a.width, height: a.height, mid: a.top + a.height / 2,
                laneMid: l.top + l.height / 2, labLeft: b.left, labRight: b.right, labMid: b.top + b.height / 2,
                border: cs.borderTopColor, z: cs.zIndex, before: notch('::before'), after: notch('::after'),
                // 下の辺のすぐ下: 両端（三角）はバー、真ん中は行の帯
                hits: [hit(a.left + 1, a.bottom + 2), hit(a.right - 1.5, a.bottom + 2), hit(a.left + a.width / 2, a.bottom + 2)],
            };
        }, id);
        const task = await geo('b');
        let p = await geo('p'), q = await geo('q');
        for (const [id, g] of [['p', p], ['q', q]] as const) {
            expect(Math.abs(g.height - task.height), id).toBeLessThan(0.5);    // 普通のバーと同じ高さ（前は 8px の細い帯）
            expect(Math.abs(g.mid - g.laneMid), id).toBeLessThan(1);           // 行の真ん中
            expect(g.labLeft, id).toBeGreaterThan(g.left);                      // 文字はバーの中から
            expect(g.labLeft, id).toBeLessThan(g.left + 10);
            expect(Math.abs(g.labMid - g.mid), id).toBeLessThan(1.5);
            expect(g.before, id).toEqual({ content: '""', size: '6px', color: g.border });   // 両端に下向きの三角（縁の色）
            expect(g.after, id).toEqual({ content: '""', size: '6px', color: g.border });
            expect(g.hits, id).toEqual([`bar:${id}`, `bar:${id}`, `lane:${id}`]);          // 三角もバー（押せる）、真ん中の下は行の帯
        }
        await expect(barOf(page, 'q').locator('.outliner-gantt-bar-text')).toHaveText('Phase 2 with a long name');
        expect(p.labRight).toBeLessThanOrEqual(p.right);       // 入りきる
        expect(q.labRight).toBeGreaterThan(q.right + 40);      // 入りきらない: 右へはみ出す
        // 今日の線は親のバーの上（重なる所でも隠れない）
        const today = await page.evaluate(() => {
            const t = document.querySelector('.outliner-gantt-today') as HTMLElement;
            const r = t.getBoundingClientRect();
            return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, z: getComputedStyle(t).zIndex };
        });
        expect(today.left).toBeGreaterThan(q.left);
        expect(today.right).toBeLessThan(q.right);
        expect(today.top).toBeLessThan(q.top);
        expect(today.bottom).toBeGreaterThan(q.bottom);
        expect(+today.z).toBeGreaterThan(+q.z);
        expect(q.z).toBe(task.z);
        // 押すと選べる（選んだ印）— 三角の上でも
        await page.mouse.click(p.left + p.width / 2, p.mid);
        await expect(barOf(page, 'p')).toHaveClass(/is-selected/);
        await expect(laneOf(page, 'p')).toHaveClass(/is-selected/);
        expect(await barOf(page, 'p').evaluate((b) => getComputedStyle(b).boxShadow)).not.toBe('none');
        await page.mouse.click(q.right - 1.5, q.bottom + 2);
        await expect(barOf(page, 'q')).toHaveClass(/is-selected/);
        await expect(barOf(page, 'p')).not.toHaveClass(/is-selected/);
        // 月の目盛り（1 日 = 4px）: 1 日の親も 1 日の幅のまま（最小の幅 2px より広い）、三角はバーの幅の半分まで（両端が重ならない）
        await page.locator('.outliner-gantt-scale-btn[data-scale="month"]').click();
        await expect(page.locator('.outliner-gantt')).toHaveAttribute('data-scale', 'month');
        p = await geo('p');
        q = await geo('q');
        expect(q.width).toBeCloseTo(4, 0);
        expect(Math.abs(q.height - task.height)).toBeLessThan(0.5);
        expect([q.before.size, q.after.size]).toEqual(['2px', '2px']);
        expect(p.width).toBeCloseTo(8 * 4, 0);
        expect([p.before.size, p.after.size]).toEqual(['6px', '6px']);
    });
});

// ─────────────────────────────── GDB-AC-6（D8） ───────────────────────────────

test.describe('GDB-AC-6 Delete on a selected bar clears its dates', () => {
    /** バーの真ん中を押して選ぶ（欄に focus） */
    async function selectBar(page: Page, id: string): Promise<void> {
        const b = (await barOf(page, id).boundingBox())!;
        await page.mouse.click(b.x + b.width / 2, b.y + b.height / 2);
        await expect(barOf(page, id)).toHaveClass(/is-selected/);
    }

    test('GDB-AC-6 select a bar and press Delete: its start and end dates are cleared, the bar disappears and the node stays; one undo brings them back; its dependencies are kept — not drawn while it has no dates, drawn again when it gets dates; Backspace does the same; an auto parent bar (set from its children) is not cleared (an independent one goes back to auto — spec 20261211-1109)', async ({ page }) => {
        await boot(page, shown(plan({ deps: { c: ['b'], d: ['c'] } })));
        await expect(arrow(page, 'b', 'c')).toHaveCount(1);
        await expect(arrow(page, 'c', 'd')).toHaveCount(1);
        await selectBar(page, 'c');
        await page.keyboard.press('Delete');
        expect(await datesOf(page, 'c')).toEqual(['', '']);
        await expect(barOf(page, 'c')).toHaveCount(0);
        await expect(laneOf(page, 'c')).toHaveCount(1);                                  // 行（ノード）は残る
        await expect(outlineCell(page, 'c').locator('.outliner-text')).toHaveText('Test');
        let d = await saved(page);
        expect(d.nodes.c.text).toBe('Test');
        expect(d.nodes.c.gantt).toEqual({ deps: ['b'] });                                // 依存関係は残す
        expect(d.nodes.d.gantt).toEqual({ deps: ['c'] });
        await expect(arrow(page, 'b', 'c')).toHaveCount(0);                             // 日付の無い間は描かない
        await expect(arrow(page, 'c', 'd')).toHaveCount(0);
        expect(await datesOf(page, 'b')).toEqual(['2026-12-10', '2026-12-14']);         // ほかのタスクは動かない
        expect(await datesOf(page, 'd')).toEqual(['2026-12-18', '2026-12-19']);
        // undo 1 回で両方の日付が戻り、線もまた描く
        await undo(page);
        expect(await datesOf(page, 'c')).toEqual(['2026-12-15', '2026-12-17']);
        await expect(barOf(page, 'c')).toHaveCount(1);
        await expect(arrow(page, 'b', 'c')).toHaveCount(1);
        await expect(arrow(page, 'c', 'd')).toHaveCount(1);
        await page.keyboard.press('ControlOrMeta+Shift+z');                              // redo でまた消える
        expect(await datesOf(page, 'c')).toEqual(['', '']);
        await undo(page);
        expect(await datesOf(page, 'c')).toEqual(['2026-12-15', '2026-12-17']);
        // Backspace も同じ。行の上をドラッグして日付を入れ直すと、残っていた依存関係の線がまた出る
        await selectBar(page, 'c');
        await page.keyboard.press('Backspace');
        expect(await datesOf(page, 'c')).toEqual(['', '']);
        await expect(barOf(page, 'c')).toHaveCount(0);
        await expect(arrow(page, 'c', 'd')).toHaveCount(0);
        const y = await rowY(page, 'c');
        await drag(page, { x: await dayX(page, '2026-12-16'), y }, { x: await dayX(page, '2026-12-17'), y });
        expect(await datesOf(page, 'c')).toEqual(['2026-12-16', '2026-12-17']);
        await expect(arrow(page, 'b', 'c')).toHaveCount(1);
        await expect(arrow(page, 'c', 'd')).toHaveCount(1);
        d = await saved(page);
        expect(d.nodes.c.gantt).toEqual({ deps: ['b'] });
        expect(d.nodes.d.gantt).toEqual({ deps: ['c'] });
        // 自動の親のバー（子から — spec 20261211-1109 D3）は Delete / Backspace で何もしない
        const before = await saved(page);
        await selectBar(page, 'p');
        await page.keyboard.press('Delete');
        await page.keyboard.press('Backspace');
        await expect(barOf(page, 'p')).toHaveClass(/is-summary/);
        await expect(barOf(page, 'p')).toHaveAttribute('data-start', '2026-12-07');
        expect(await saved(page)).toEqual(before);
    });

    test('GDB-AC-6 the chart takes Delete / Backspace only while a bar is selected and it has the focus: with no bar selected (a row without dates) the keys go on unhandled; with the focus elsewhere (the search box) a selected bar is not cleared; while an input method is composing nothing happens', async ({ page }) => {
        await boot(page, shown(plan()));
        // document の bubble の段で見る（欄が受け取って止めたキーはここに来ない — L-20261202-key-routing-across-panes）
        await page.evaluate(() => {
            const w = window as any;
            w.__keysSeen = [];
            document.addEventListener('keydown', (e) => {
                if (e.key === 'Delete' || e.key === 'Backspace') { w.__keysSeen.push({ key: e.key, prevented: e.defaultPrevented }); }
            });
        });
        const seen = () => page.evaluate(() => (window as any).__keysSeen.splice(0));
        const passed = [{ key: 'Delete', prevented: false }, { key: 'Backspace', prevented: false }];
        // バーの無い行（y — 日付なし）を選んで Delete / Backspace: 何もせず、キーは外へ通す
        const before = await saved(page);
        await laneOf(page, 'y').click({ position: { x: 30, y: 5 } });
        await expect(laneOf(page, 'y')).toHaveClass(/is-selected/);
        await page.keyboard.press('Delete');
        await page.keyboard.press('Backspace');
        expect(await seen()).toEqual(passed);
        expect(await saved(page)).toEqual(before);
        // バーを選んでも、IME の変換中（isComposing / keyCode 229）のキーでは何もしない（止めもしない）
        await selectBar(page, 'c');
        await page.evaluate(() => {
            const pane = document.querySelector('.outliner-gantt') as HTMLElement;
            pane.dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete', isComposing: true, bubbles: true, cancelable: true }));
            pane.dispatchEvent(new KeyboardEvent('keydown', { key: 'Backspace', keyCode: 229, bubbles: true, cancelable: true }));
        });
        expect(await seen()).toEqual(passed);
        expect(await datesOf(page, 'c')).toEqual(['2026-12-15', '2026-12-17']);
        // focus が欄の外（検索の欄）なら、選んだバーがあっても消さない
        await page.locator('.outliner-search-input').click();
        await page.keyboard.press('Delete');
        await page.keyboard.press('Backspace');
        expect(await datesOf(page, 'c')).toEqual(['2026-12-15', '2026-12-17']);
        await seen();
        // 欄に focus を戻して選んだバーで Delete: 欄が受け取る（外へ流さない）
        await selectBar(page, 'c');
        await page.keyboard.press('Delete');
        expect(await datesOf(page, 'c')).toEqual(['', '']);
        expect(await seen()).toEqual([]);
    });
});

// ─────────────────────────────── spec 20261211-1109-gantt-parent-frame ───────────────────────────────
// GPF-AC-2 親のバーの真ん中のドラッグで子孫と一緒に動き（+N 日・M 件・状態は変えない）、端・Option + ドラッグで独立、「子に合わせる」・
//          Delete で自動、親・子・⚠ の右クリックの各項目、吸い付き、Escape、undo 1 回。📌・線・赤・⚠・薄い帯が出て、切り替えで残らない
// GPF-AC-3 依存関係: 独立の親が前なら子のはみ出しでは後ろを押さず枠の終わりで決まる。後ろなら枠と子孫がまとめてずれる。自動の親は
//          今までどおり。まとめて動かすときはまとまりの外の前のタスクより前へ行かない
// GPF-AC-4 表: 自動の親の日付が出て（少し薄い字・保存の前でも子から計算した値）、独立の親に 📌。表で打つと独立になり、もう片方は
//          今の値のまま。後ろのタスクを押す

/**
 * plan() に独立の親 f（自分の日付 12/05–12/20）を足した計画: 子 f1（12/07–09）・f2（12/12–22 — 枠から後ろへ 2 日はみ出す）。
 * p は自動の親（自分の日付なし — 子 a 12/07–09・b 12/10–14）
 */
function framePlan(extra: { deps?: Record<string, unknown[]>; dates?: Record<string, [string, string] | [string]>; more?: Record<string, any> } = {}) {
    const data: any = shown(plan({ deps: extra.deps, dates: extra.dates }));
    const cv = (id: string, s: string, e: string) => {
        const o = extra.dates && extra.dates[id];
        return { columnValues: o ? (o.length === 2 ? { c_s: o[0], c_e: o[1] } : { c_s: o[0] }) : { c_s: s, c_e: e } };
    };
    const dep = (id: string) => (extra.deps && extra.deps[id]) ? { gantt: { deps: extra.deps[id] } } : {};
    data.rootIds.splice(1, 0, 'f');
    data.nodes.f = N('f', null, ['f1', 'f2'], 'Phase 2', { ...cv('f', '2026-12-05', '2026-12-20'), ...dep('f') });
    data.nodes.f1 = N('f1', 'f', [], 'Spec', { ...cv('f1', '2026-12-07', '2026-12-09'), ...dep('f1') });
    data.nodes.f2 = N('f2', 'f', [], 'Review', { ...cv('f2', '2026-12-12', '2026-12-22'), ...dep('f2') });
    Object.assign(data.nodes, extra.more || {});
    return data;
}
const menuItem = (page: Page, text: string) => page.locator('.outliner-gantt-menu .outliner-context-menu-item').filter({ hasText: text });
const menuTexts = (page: Page) => page.locator('.outliner-gantt-menu .outliner-context-menu-item').allTextContents();
async function rightClickBar(page: Page, id: string): Promise<void> {
    const b = (await barOf(page, id).boundingBox())!;
    await page.mouse.click(b.x + Math.min(b.width / 2, 30), b.y + b.height / 2, { button: 'right' });
    await expect(page.locator('.outliner-gantt-menu')).toHaveCount(1);
}
async function clickBar(page: Page, id: string): Promise<void> {
    const b = (await barOf(page, id).boundingBox())!;
    await page.mouse.click(b.x + Math.min(b.width / 2, 30), b.y + b.height / 2);
    await expect(barOf(page, id)).toHaveClass(/is-selected/);
}
/** バーの端（'start' / 'end'）を掴んで、その日の真ん中まで動かす */
async function dragEdge(page: Page, id: string, which: 'start' | 'end', toDay: string): Promise<void> {
    const b = (await barOf(page, id).boundingBox())!;
    const y = b.y + b.height / 2;
    await drag(page, { x: which === 'end' ? b.x + b.width - 2 : b.x + 2, y }, { x: await dayX(page, toDay), y });
}
const markOf = async (page: Page, id: string) => ((await saved(page)).nodes[id].gantt || {}).auto === true;
/** 欄を横にスクロールして、その日を左の端に（端の近くのドラッグで欄が自動でスクロールしないように） */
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
/** framePlan で開いて、欄の左の端を 11/29 に（12/01 からのバーの端も、自動のスクロール無しで掴める） */
async function bootFrames(page: Page, data: unknown): Promise<void> {
    await boot(page, data);
    await chartLeftAt(page, '2026-11-29');
}
/** 独立の親の印（📌・子の範囲の線・⚠）・行の薄い帯・メニューの数（残っていないか） */
const frameMarks = (page: Page) => page.evaluate(() => document.querySelectorAll('.outliner-gantt-bar-pin, .outliner-gantt-kids, .outliner-gantt-warn, .outliner-gantt-band, .outliner-gantt-menu').length);

test.describe('GPF-AC-2 parent bars: auto or independent, dragged, fitted and marked', () => {
    test.use({ viewport: { width: 1600, height: 800 } });   // 欄に 12/01〜12/31 が入る幅
    test('GPF-AC-2 an independent parent bar has the summary shape with 📌, a thin line along its bottom for its children (red where they run outside the frame) and one ⚠ (hover: how many days and the span); slack is not shown; an auto parent has none of these; rows under an independent parent show its frame as a faint band; nothing is written by opening or drawing; none of it is left after hiding the chart, a mode switch or a file switch', async ({ page }) => {
        await bootFrames(page, framePlan());
        const f = barOf(page, 'f');
        await expect(f).toHaveClass(/is-summary/);
        await expect(f).toHaveClass(/is-independent/);
        await expect(f.locator('.outliner-gantt-bar-pin')).toHaveText('📌');
        await expect(f).toHaveAttribute('data-start', '2026-12-05');
        await expect(f).toHaveAttribute('data-end', '2026-12-20');
        await expect(f).toHaveAttribute('title', new RegExp(JA.outlinerGanttParentDragHint.replace(/[()（）+]/g, '.')));   // Option の近道はマウスを乗せたときの説明で
        const kids = f.locator('.outliner-gantt-kids');
        await expect(kids).toHaveAttribute('data-start', '2026-12-07');
        await expect(kids).toHaveAttribute('data-end', '2026-12-22');
        const px = 28;
        const geo = await f.evaluate((bar) => {
            const r = bar.getBoundingClientRect();
            const k = bar.querySelector('.outliner-gantt-kids')!.getBoundingClientRect();
            const before = bar.querySelector('.outliner-gantt-kids-over.is-before')!.getBoundingClientRect();
            const after = bar.querySelector('.outliner-gantt-kids-over.is-after')!.getBoundingClientRect();
            const w = bar.querySelector('.outliner-gantt-warn')!.getBoundingClientRect();
            const red = getComputedStyle(bar.querySelector('.outliner-gantt-kids-over.is-after')!).backgroundColor;
            const line = getComputedStyle(bar.querySelector('.outliner-gantt-kids')!).backgroundColor;
            // 目印: 同じ所に background: var(--fr-color-danger) の要素を置いて、その色（テーマの「危険」の赤）と比べる
            const probe = document.createElement('div');
            probe.style.background = 'var(--fr-color-danger)';
            bar.appendChild(probe);
            const danger = getComputedStyle(probe).backgroundColor;
            probe.remove();
            return { left: r.left, right: r.right, bottom: r.bottom, kl: k.left, kr: k.right, kt: k.top, kb: k.bottom, bw: before.width, aw: after.width, ar: after.right, wl: w.left, wcy: (w.top + w.bottom) / 2, cy: (r.top + r.bottom) / 2, red, line, danger };
        });
        expect(Math.abs(geo.kl - (geo.left + 2 * px))).toBeLessThan(1);          // 子の最初（12/07）から
        expect(Math.abs(geo.kr - (geo.right + 2 * px))).toBeLessThan(1);         // 子の最後（12/22）まで — 枠の外へ 2 日
        expect(geo.kb - geo.kt).toBeLessThanOrEqual(4);                          // 細い線
        expect(Math.abs(geo.kb - geo.bottom)).toBeLessThanOrEqual(1.5);          // バーの下の辺に沿って
        expect(geo.bw).toBe(0);                                                  // 前のはみ出しは無い
        expect(Math.abs(geo.aw - 2 * px)).toBeLessThan(1);                       // 後ろの 2 日が赤
        // はみ出した所はテーマの赤（前は geo.red を自分と比べていて、赤を消しても落ちなかった — レビュー 2026-12-11）
        expect(geo.danger).not.toMatch(/^(transparent|rgba\(0, 0, 0, 0\))$/);
        expect(geo.red).toBe(geo.danger);
        expect(geo.red).not.toBe(geo.line);                                     // 線（子の範囲）の色とは違う
        expect(geo.wl).toBeGreaterThan(geo.right);                               // ⚠ はバーの右
        expect(Math.abs(geo.wcy - geo.cy)).toBeLessThan(2);
        await expect(page.locator('.outliner-gantt-warn')).toHaveCount(1);
        await expect(f.locator('.outliner-gantt-warn')).toHaveAttribute('title', /子が枠から 2 日はみ出しています（子: 2026-12-07 – 2026-12-22）/);
        // 自動の親 p には何も付かない
        await expect(barOf(page, 'p')).not.toHaveClass(/is-independent/);
        await expect(barOf(page, 'p').locator('.outliner-gantt-bar-pin, .outliner-gantt-kids, .outliner-gantt-warn')).toHaveCount(0);
        // 独立の親の子孫の行（f1・f2）に、枠（12/05–12/20）の薄い帯
        await expect(page.locator('.outliner-gantt-band')).toHaveCount(2);
        for (const id of ['f1', 'f2']) {
            const band = laneOf(page, id).locator('.outliner-gantt-band');
            await expect(band).toHaveAttribute('data-start', '2026-12-05');
            await expect(band).toHaveAttribute('data-end', '2026-12-20');
            const bb = (await band.boundingBox())!;
            expect(Math.abs(bb.x - geo.left)).toBeLessThan(1);
            expect(Math.abs(bb.x + bb.width - geo.right)).toBeLessThan(1);
        }
        // 開いた・描いただけでは書かない（保存の書き直しは保存するときだけ）
        const writes = () => page.evaluate(() => (window as any).__testApi.messages.filter((m: any) => m.type === 'syncData').length);
        await page.evaluate(() => (window as any).Outliner.flushSync());
        await page.setViewportSize({ width: 1500, height: 760 });
        await page.waitForTimeout(100);
        await page.setViewportSize({ width: 1600, height: 800 });
        await page.waitForTimeout(100);
        await chartLeftAt(page, '2026-11-29');
        expect(await writes()).toBe(0);
        // 余裕（枠が子より長い）は知らせない: f2 の終わりを 12/19 に縮めると ⚠ と赤が消える（線は残る）
        await dragEdge(page, 'f2', 'end', '2026-12-19');
        expect(await datesOf(page, 'f2')).toEqual(['2026-12-12', '2026-12-19']);
        await expect(page.locator('.outliner-gantt-warn')).toHaveCount(0);
        await expect(f.locator('.outliner-gantt-kids')).toHaveAttribute('data-end', '2026-12-19');
        expect(await f.locator('.outliner-gantt-kids-over.is-after').evaluate((e) => e.getBoundingClientRect().width)).toBe(0);
        await undo(page);
        await expect(page.locator('.outliner-gantt-warn')).toHaveCount(1);
        // 残らない: ⚠ のメニューを開いたまま Outliner へ・欄を隠す・別のファイルへ
        await f.locator('.outliner-gantt-warn').click();
        await expect(page.locator('.outliner-gantt-menu')).toHaveCount(1);
        await page.evaluate(() => (window as any).Outliner.setViewMode('outliner'));
        expect(await frameMarks(page)).toBe(0);
        expect(await residue(page)).toEqual(CLEAN);
        await expect(page.locator('.outliner-cell-date-pin, .outliner-cell-date-display.is-gantt-auto')).toHaveCount(0);   // 表が無い
        await page.evaluate(() => (window as any).Outliner.setViewMode('database'));
        await expect(page.locator('.outliner-gantt-band')).toHaveCount(2);
        await rightClickBar(page, 'f');
        await toggleBtn(page).click();
        expect(await frameMarks(page)).toBe(0);
        expect(await residue(page)).toEqual(CLEAN);
        // 欄を隠しても、表の 📌・薄い字（親の状態 — データの意味）は残す（列の割り当てがある間は、保存の書き直しも続く — spec の
        // エッジケース・D1。残らないのはガントチャートの欄の印・帯・メニュー）
        await expect(tableCell(page, 'f', 'c_s').locator('.outliner-cell-date-pin')).toHaveCount(1);
        await expect(tableCell(page, 'p', 'c_s').locator('.outliner-cell-date-display')).toHaveClass(/is-gantt-auto/);
        await toggleBtn(page).click();
        await expect(page.locator('.outliner-gantt-warn')).toHaveCount(1);
        await f.locator('.outliner-gantt-warn').click();
        await page.evaluate(() => (window as any).__hostMessageHandler({ type: 'updateData', data: { version: 1, title: 'Other', rootIds: ['o1'], nodes: { o1: { id: 'o1', parentId: null, children: [], text: 'other', tags: [], isPage: false, pageId: null, collapsed: false, checked: null, subtext: '', images: [], filePath: null } } }, fileChangeId: 'gpf-1', outFileKey: 'other.out' }));
        await expect(page.locator('.outliner-tree')).toHaveAttribute('data-view-mode', 'outliner');
        expect(await frameMarks(page)).toBe(0);
        expect(await residue(page)).toEqual(CLEAN);
        await expect(page.locator('.outliner-cell-date-pin, .outliner-cell-date-display.is-gantt-auto')).toHaveCount(0);
    });

    test('GPF-AC-2 dragging the middle of a parent bar moves every dated descendant with it by the same days ("+N 日・M 件" while dragging) and keeps its state — an auto parent stays auto (its bar follows), an independent one stays independent with its frame moved; Escape cancels; each drag is one undo', async ({ page }) => {
        await bootFrames(page, framePlan());
        const pb = (await barOf(page, 'p').boundingBox())!;
        const y = pb.y + pb.height / 2;
        await page.mouse.move(pb.x + pb.width / 2, y);
        await page.mouse.down();
        await page.mouse.move(pb.x + pb.width / 2 + 2 * 28, y, { steps: 5 });
        await expect(page.locator('.outliner-gantt-drag-tip')).toHaveText('2026-12-09 – 2026-12-16  +2 日・2 件');
        await page.mouse.up();
        expect(await datesOf(page, 'a')).toEqual(['2026-12-09', '2026-12-11']);
        expect(await datesOf(page, 'b')).toEqual(['2026-12-12', '2026-12-16']);
        await expect(barOf(page, 'p')).toHaveAttribute('data-start', '2026-12-09');
        await expect(barOf(page, 'p')).toHaveAttribute('data-end', '2026-12-16');
        await expect(barOf(page, 'p')).not.toHaveClass(/is-independent/);
        expect(await markOf(page, 'p')).toBe(true);                                  // 自動のまま（保存で子の最初〜最後）
        expect(await datesOf(page, 'p')).toEqual(['2026-12-09', '2026-12-16']);
        // 独立の親 f を -3 日: 枠・f1・f2 が一緒に。独立のまま
        const fb = (await barOf(page, 'f').boundingBox())!;
        const fy = fb.y + fb.height / 2;
        await page.mouse.move(fb.x + 40, fy);
        await page.mouse.down();
        await page.mouse.move(fb.x + 40 - 3 * 28, fy, { steps: 5 });
        await expect(page.locator('.outliner-gantt-drag-tip')).toHaveText('2026-12-02 – 2026-12-17  -3 日・2 件');
        await page.mouse.up();
        expect(await datesOf(page, 'f')).toEqual(['2026-12-02', '2026-12-17']);
        expect(await datesOf(page, 'f1')).toEqual(['2026-12-04', '2026-12-06']);
        expect(await datesOf(page, 'f2')).toEqual(['2026-12-09', '2026-12-19']);
        await expect(barOf(page, 'f')).toHaveClass(/is-independent/);
        expect(await markOf(page, 'f')).toBe(false);
        // Escape でやめると元のまま
        const before = await saved(page);
        const fb2 = (await barOf(page, 'f').boundingBox())!;
        await page.mouse.move(fb2.x + 40, fy);
        await page.mouse.down();
        await page.mouse.move(fb2.x + 40 + 4 * 28, fy, { steps: 5 });
        await expect(page.locator('.outliner-gantt-drag-tip')).toContainText('+4 日・2 件');
        await page.keyboard.press('Escape');
        await page.mouse.up();
        expect(await saved(page)).toEqual(before);
        expect(await page.evaluate(() => (window as any).OutlinerGantt._hasDocumentListeners())).toBe(false);
        await expect(page.locator('.outliner-gantt-drag-tip')).toHaveCount(0);
        // undo 1 回 = 1 回のドラッグ
        await undo(page);
        expect(await datesOf(page, 'f')).toEqual(['2026-12-05', '2026-12-20']);
        expect(await datesOf(page, 'f2')).toEqual(['2026-12-12', '2026-12-22']);
        expect(await datesOf(page, 'a')).toEqual(['2026-12-09', '2026-12-11']);
        await undo(page);
        expect(await datesOf(page, 'a')).toEqual(['2026-12-07', '2026-12-09']);
        expect(await datesOf(page, 'b')).toEqual(['2026-12-10', '2026-12-14']);
        await expect(barOf(page, 'p')).toHaveAttribute('data-start', '2026-12-07');
    });

    test('GPF-AC-2 dragging an end of a parent bar, or Option + dragging the bar, gives the parent its own dates — it becomes independent (📌) and its children do not move; an end stops at the other end; undo makes it auto again', async ({ page }) => {
        await bootFrames(page, framePlan());
        await dragEdge(page, 'p', 'end', '2026-12-20');
        expect(await datesOf(page, 'p')).toEqual(['2026-12-07', '2026-12-20']);
        await expect(barOf(page, 'p')).toHaveClass(/is-independent/);
        await expect(barOf(page, 'p').locator('.outliner-gantt-bar-pin')).toHaveCount(1);
        expect(await markOf(page, 'p')).toBe(false);
        expect((await saved(page)).nodes.p).not.toHaveProperty('gantt');
        expect(await datesOf(page, 'a')).toEqual(['2026-12-07', '2026-12-09']);   // 子は動かない
        expect(await datesOf(page, 'b')).toEqual(['2026-12-10', '2026-12-14']);
        // 頭の端を終わりより右へ引いても、終わりの日で止まる
        await dragEdge(page, 'p', 'start', '2026-12-25');
        expect(await datesOf(page, 'p')).toEqual(['2026-12-20', '2026-12-20']);
        await undo(page);
        expect(await datesOf(page, 'p')).toEqual(['2026-12-07', '2026-12-20']);
        await undo(page);
        await expect(barOf(page, 'p')).not.toHaveClass(/is-independent/);       // 自動に戻る（子の最初〜最後）
        await expect(barOf(page, 'p')).toHaveAttribute('data-end', '2026-12-14');
        expect(await markOf(page, 'p')).toBe(true);
        // Option + ドラッグ: 親だけ +3 日 → 独立。子は動かない
        await page.keyboard.down('Alt');
        await moveBar(page, 'p', 3);
        await page.keyboard.up('Alt');
        expect(await datesOf(page, 'p')).toEqual(['2026-12-10', '2026-12-17']);
        await expect(barOf(page, 'p')).toHaveClass(/is-independent/);
        expect(await datesOf(page, 'a')).toEqual(['2026-12-07', '2026-12-09']);
        expect(await datesOf(page, 'b')).toEqual(['2026-12-10', '2026-12-14']);
        // 独立の親の端も同じ（独立のまま・子は動かない）
        await dragEdge(page, 'f', 'start', '2026-12-01');
        expect(await datesOf(page, 'f')).toEqual(['2026-12-01', '2026-12-20']);
        expect(await datesOf(page, 'f1')).toEqual(['2026-12-07', '2026-12-09']);
        await undo(page);
        await undo(page);
        await expect(barOf(page, 'p')).not.toHaveClass(/is-independent/);
        expect(await markOf(page, 'p')).toBe(true);
    });

    test('GPF-AC-2 Delete on a selected independent parent and its right-click 「子に合わせる」 make it auto again (its own dates give way to its children\'s first to last); an auto parent\'s right-click 「この日付で独立させる」 keeps the dates and makes it independent; each is one undo', async ({ page }) => {
        await bootFrames(page, framePlan());
        await clickBar(page, 'f');
        await page.keyboard.press('Delete');
        await expect(barOf(page, 'f')).not.toHaveClass(/is-independent/);
        await expect(barOf(page, 'f')).toHaveAttribute('data-start', '2026-12-07');
        await expect(barOf(page, 'f')).toHaveAttribute('data-end', '2026-12-22');
        expect(await markOf(page, 'f')).toBe(true);
        expect(await datesOf(page, 'f')).toEqual(['2026-12-07', '2026-12-22']);
        await expect(page.locator('.outliner-gantt-warn, .outliner-gantt-band')).toHaveCount(0);
        await undo(page);
        await expect(barOf(page, 'f')).toHaveClass(/is-independent/);
        expect(await datesOf(page, 'f')).toEqual(['2026-12-05', '2026-12-20']);
        // 右クリック「子に合わせる」も同じ（根の親なので「合わせる」の子の項目は出ない）
        await rightClickBar(page, 'f');
        expect(await menuTexts(page)).toEqual([JA.outlinerGanttFitToChildren]);
        await menuItem(page, JA.outlinerGanttFitToChildren).click();
        await expect(barOf(page, 'f')).not.toHaveClass(/is-independent/);
        expect(await markOf(page, 'f')).toBe(true);
        await undo(page);
        await expect(barOf(page, 'f')).toHaveClass(/is-independent/);
        // 自動の親 p: 「この日付で独立させる」— 日付はそのまま（12/07–12/14）、📌 が付く
        await rightClickBar(page, 'p');
        expect(await menuTexts(page)).toEqual([JA.outlinerGanttMakeIndependent]);
        await menuItem(page, JA.outlinerGanttMakeIndependent).click();
        await expect(barOf(page, 'p')).toHaveClass(/is-independent/);
        await expect(barOf(page, 'p')).toHaveAttribute('data-end', '2026-12-14');
        expect(await markOf(page, 'p')).toBe(false);
        expect(await datesOf(page, 'p')).toEqual(['2026-12-07', '2026-12-14']);
        // 独立にしたので、子を伸ばしても親は変わらない（はみ出しは ⚠）
        await dragEdge(page, 'b', 'end', '2026-12-16');
        await expect(barOf(page, 'p')).toHaveAttribute('data-end', '2026-12-14');
        await expect(barOf(page, 'p').locator('.outliner-gantt-warn')).toHaveCount(1);
        await undo(page);
        await undo(page);
        await expect(barOf(page, 'p')).not.toHaveClass(/is-independent/);
        expect(await markOf(page, 'p')).toBe(true);
    });

    test('GPF-AC-2 a child\'s right-click aligns its start / end with its parent\'s (only that end moves; when it would turn inside out it keeps its length and moves; never before its predecessor — it moves as far as it can and says so; later tasks are pushed as usual) and 「親を子に合わせる」 makes the independent parent auto; ⚠ offers 「子に合わせる」 and 「枠を子に合わせて広げる」; each is one undo', async ({ page }) => {
        await bootFrames(page, framePlan({
            deps: { f2: ['a'], c: ['f1'] },
            more: { f3: N('f3', 'f', [], 'Late', { columnValues: { c_s: '2026-12-21', c_e: '2026-12-23' } }) },
        }));
        await page.evaluate(() => {   // f3 を f の子の末尾に（framePlan は f1・f2 だけ）
            const m = (window as any).Outliner.getModel();
            m.nodes.f.children.push('f3');
        });
        await page.evaluate(() => (window as any).Outliner.setViewMode('outliner'));
        await page.evaluate(() => (window as any).Outliner.setViewMode('database'));
        await expect(barOf(page, 'f3')).toHaveCount(1);
        // 子の右クリック: 開始日・終了日を親に合わせる・親を子に合わせる（親が独立）・日付を消す
        await rightClickBar(page, 'f1');
        expect(await menuTexts(page)).toEqual([JA.outlinerGanttAlignStart, JA.outlinerGanttAlignEnd, JA.outlinerGanttFitParent, JA.outlinerGanttClearDates]);
        // 終了日を親の終了日（12/20）に: その端だけ。後ろの c（f1 の後ろ）は押す
        await menuItem(page, JA.outlinerGanttAlignEnd).click();
        expect(await datesOf(page, 'f1')).toEqual(['2026-12-07', '2026-12-20']);
        expect(await datesOf(page, 'c')).toEqual(['2026-12-21', '2026-12-23']);
        await undo(page);
        expect(await datesOf(page, 'f1')).toEqual(['2026-12-07', '2026-12-09']);
        expect(await datesOf(page, 'c')).toEqual(['2026-12-15', '2026-12-17']);
        // 開始日を親の開始日（12/05）に: f2 は a（12/09 まで）の後ろなので 12/10 まで（知らせる）
        await rightClickBar(page, 'f2');
        await menuItem(page, JA.outlinerGanttAlignStart).click();
        expect(await datesOf(page, 'f2')).toEqual(['2026-12-10', '2026-12-22']);
        await expect(page.locator('.outliner-gantt-toast')).toHaveText(JA.outlinerGanttAlignClamped.replace('{date}', '2026-12-10'));
        await undo(page);
        expect(await datesOf(page, 'f2')).toEqual(['2026-12-12', '2026-12-22']);
        // 枠の後ろにいる f3（12/21–23）の終了日を親の終了日（12/20）に: 逆になるので長さ（3 日）を保って 12/18–20 へ
        await rightClickBar(page, 'f3');
        await menuItem(page, JA.outlinerGanttAlignEnd).click();
        expect(await datesOf(page, 'f3')).toEqual(['2026-12-18', '2026-12-20']);
        await undo(page);
        expect(await datesOf(page, 'f3')).toEqual(['2026-12-21', '2026-12-23']);
        // 「親を子に合わせる」: f が自動に（子の最初〜最後 12/07–12/23）
        await rightClickBar(page, 'f1');
        await menuItem(page, JA.outlinerGanttFitParent).click();
        await expect(barOf(page, 'f')).not.toHaveClass(/is-independent/);
        await expect(barOf(page, 'f')).toHaveAttribute('data-end', '2026-12-23');
        expect(await markOf(page, 'f')).toBe(true);
        await undo(page);
        await expect(barOf(page, 'f')).toHaveClass(/is-independent/);
        // ⚠: 「子に合わせる」「枠を子に合わせて広げる（独立のまま）」
        await barOf(page, 'f').locator('.outliner-gantt-warn').click();
        expect(await menuTexts(page)).toEqual([JA.outlinerGanttFitToChildren, JA.outlinerGanttWidenFrame]);
        await menuItem(page, JA.outlinerGanttWidenFrame).click();
        expect(await datesOf(page, 'f')).toEqual(['2026-12-05', '2026-12-23']);
        await expect(barOf(page, 'f')).toHaveClass(/is-independent/);
        await expect(page.locator('.outliner-gantt-warn')).toHaveCount(0);
        await undo(page);
        await expect(page.locator('.outliner-gantt-warn')).toHaveCount(1);
        await barOf(page, 'f').locator('.outliner-gantt-warn').click();
        await menuItem(page, JA.outlinerGanttFitToChildren).click();
        await expect(barOf(page, 'f')).not.toHaveClass(/is-independent/);
        expect(await datesOf(page, 'f')).toEqual(['2026-12-07', '2026-12-23']);
        await undo(page);
        expect(await datesOf(page, 'f')).toEqual(['2026-12-05', '2026-12-20']);
        expect(await markOf(page, 'f')).toBe(false);
    });

    test('GPF-AC-2 a child bar snaps to the edges of the nearest independent parent\'s frame when its end or the bar comes within a few px of them (month scale — less than a day); with Option held it does not snap', async ({ page }) => {
        await bootFrames(page, framePlan());
        await page.locator('.outliner-gantt-scale-btn[data-scale="month"]').click();
        await expect(page.locator('.outliner-gantt')).toHaveAttribute('data-scale', 'month');
        const px = 4;
        // f1（12/07–09）の終わりの端を、枠の終わり（12/20 の右の辺）の 4px 手前まで（丸めると 12/19）→ 吸い付いて 12/20
        const edgeDrag = async (id: string, dx: number) => {
            const b = (await barOf(page, id).boundingBox())!;
            const y = b.y + b.height / 2;
            await drag(page, { x: b.x + b.width - 3, y }, { x: b.x + b.width - 3 + dx, y });
        };
        await edgeDrag('f1', 11 * px - 4);
        expect(await datesOf(page, 'f1')).toEqual(['2026-12-07', '2026-12-20']);
        await undo(page);
        expect(await datesOf(page, 'f1')).toEqual(['2026-12-07', '2026-12-09']);
        // Option を押している間は吸い付かない（丸めたとおり 12/19）
        await page.keyboard.down('Alt');
        await edgeDrag('f1', 11 * px - 4);
        await page.keyboard.up('Alt');
        expect(await datesOf(page, 'f1')).toEqual(['2026-12-07', '2026-12-19']);
        await undo(page);
        // バーごと: f2（12/12–22）を 5px 左へ → 終わりが枠の終わり（12/20）に吸い付いて 12/10–20（丸めると 12/11–21）
        const b2 = (await barOf(page, 'f2').boundingBox())!;
        const y2 = b2.y + b2.height / 2;
        await drag(page, { x: b2.x + b2.width / 2, y: y2 }, { x: b2.x + b2.width / 2 - 5, y: y2 });
        expect(await datesOf(page, 'f2')).toEqual(['2026-12-10', '2026-12-20']);
        await undo(page);
        await page.keyboard.down('Alt');
        await drag(page, { x: b2.x + b2.width / 2, y: y2 }, { x: b2.x + b2.width / 2 - 5, y: y2 });
        await page.keyboard.up('Alt');
        expect(await datesOf(page, 'f2')).toEqual(['2026-12-11', '2026-12-21']);
        // 独立の祖先のいない行（c）は吸い付かない（丸めたとおり）
        await undo(page);
        const bc = (await barOf(page, 'c').boundingBox())!;
        await drag(page, { x: bc.x + bc.width - 3, y: bc.y + bc.height / 2 }, { x: bc.x + bc.width - 3 + 3 * px - 1, y: bc.y + bc.height / 2 });
        expect(await datesOf(page, 'c')).toEqual(['2026-12-15', '2026-12-20']);
    });
});

test.describe('GPF-AC-3 dependencies with independent parents (the frame)', () => {
    test.use({ viewport: { width: 1600, height: 800 } });   // 欄に 12/01〜12/31 が入る幅
    test('GPF-AC-3 an independent parent as a predecessor: its successor waits for the end of the frame — a child running past the frame does not push it (⚠ tells), stretching the frame\'s end does; an auto parent still pushes when a child grows', async ({ page }) => {
        await bootFrames(page, framePlan({ deps: { d: ['f'], c: ['p'] }, dates: { d: ['2026-12-21', '2026-12-22'] } }));
        await expect(arrow(page, 'f', 'd')).toHaveCount(1);
        // 子 f2 を 12/25 まで伸ばす（枠の外）: d は動かない
        await dragEdge(page, 'f2', 'end', '2026-12-25');
        expect(await datesOf(page, 'f2')).toEqual(['2026-12-12', '2026-12-25']);
        expect(await datesOf(page, 'd')).toEqual(['2026-12-21', '2026-12-22']);
        await expect(barOf(page, 'f').locator('.outliner-gantt-warn')).toHaveAttribute('title', /5 日/);
        // 枠の終わりを 12/22 へ（端のドラッグ）: d を押す（12/23 から）
        await dragEdge(page, 'f', 'end', '2026-12-22');
        expect(await datesOf(page, 'd')).toEqual(['2026-12-23', '2026-12-24']);
        await undo(page);
        expect(await datesOf(page, 'd')).toEqual(['2026-12-21', '2026-12-22']);
        // 自動の親 p（後ろ c 12/15–）: 子 b を 12/16 まで伸ばすと c を押す（今までどおり）
        await dragEdge(page, 'b', 'end', '2026-12-16');
        expect(await datesOf(page, 'c')).toEqual(['2026-12-17', '2026-12-19']);
    });

    test('GPF-AC-3 an independent parent as a successor is pushed with its frame and all its dated children; moving a group never goes before a predecessor outside the group (links inside it move along)', async ({ page }) => {
        await bootFrames(page, framePlan({
            deps: { b: ['w'] },
            more: { w: N('w', null, [], 'Kickoff', { columnValues: { c_s: '2026-12-01', c_e: '2026-12-03' } }) },
        }));
        await page.evaluate(() => { const m = (window as any).Outliner.getModel(); m.rootIds.unshift('w'); });
        await page.evaluate(() => (window as any).Outliner.setViewMode('outliner'));
        await page.evaluate(() => (window as any).Outliner.setViewMode('database'));
        await expect(barOf(page, 'w')).toHaveCount(1);
        // c（12/15–17）→ f をつなぐ: f は 12/18 から — 枠と f1・f2 がまとめて +13 日
        await link(page, 'c', 'f');
        expect(await depsOf(page, 'f')).toEqual(['c']);
        expect(await datesOf(page, 'f')).toEqual(['2026-12-18', '2027-01-02']);
        expect(await datesOf(page, 'f1')).toEqual(['2026-12-20', '2026-12-22']);
        expect(await datesOf(page, 'f2')).toEqual(['2026-12-25', '2027-01-04']);
        await expect(barOf(page, 'f')).toHaveClass(/is-independent/);
        await undo(page);
        expect(await datesOf(page, 'f')).toEqual(['2026-12-05', '2026-12-20']);
        // 自動の親 p を 8 日前へ: b は w（12/03 まで）の後ろなので 12/04 まで → まとまりは -6 日（a → 12/01–03・b → 12/04–08）
        const pb = (await barOf(page, 'p').boundingBox())!;
        const y = pb.y + pb.height / 2;
        await page.mouse.move(pb.x + pb.width / 2, y);
        await page.mouse.down();
        await page.mouse.move(pb.x + pb.width / 2 - 8 * 28, y, { steps: 6 });
        await expect(page.locator('.outliner-gantt-drag-tip')).toContainText('-6 日・2 件');
        await page.mouse.up();
        expect(await datesOf(page, 'a')).toEqual(['2026-12-01', '2026-12-03']);
        expect(await datesOf(page, 'b')).toEqual(['2026-12-04', '2026-12-08']);
    });
});

test.describe('GPF-AC-4 parent dates in the table', () => {
    test.use({ viewport: { width: 1600, height: 800 } });   // 欄に 12/01〜12/31 が入る幅
    test('GPF-AC-4 the table shows an auto parent\'s dates from its children in lighter text (title 子から自動) before anything is saved, and follows a child typed in the table at once; an independent parent has 📌 at the head of its start cell; Delete on an auto parent\'s cell does nothing', async ({ page }) => {
        // p は印のある自動の親で、古い版が残した古い日付（1 月）を持っている — 出すのは子から計算した値
        const data = framePlan({ dates: { p: ['2026-01-01', '2026-01-02'] } });
        data.nodes.p.gantt = { auto: true };
        await bootFrames(page, data);
        const ps = tableCell(page, 'p', 'c_s'), pe = tableCell(page, 'p', 'c_e');
        await expect(ps).toHaveText('2026-12-07');
        await expect(pe).toHaveText('2026-12-14');
        await expect(ps.locator('.outliner-cell-date-display')).toHaveClass(/is-gantt-auto/);
        await expect(ps.locator('.outliner-cell-date-display')).toHaveAttribute('title', JA.outlinerGanttAutoCellHint);
        const colors = await page.evaluate(() => {
            const a = document.querySelector('.outliner-tree > [data-node-id="p"][data-col-id="c_s"] .outliner-cell-date-display')!;
            const b = document.querySelector('.outliner-tree > [data-node-id="a"][data-col-id="c_s"] .outliner-cell-date-display')!;
            return [getComputedStyle(a).color, getComputedStyle(b).color];
        });
        expect(colors[0]).not.toBe(colors[1]);   // 少し薄い字（子・タスクの日付と違う色）
        // 保存の前: まだ何も書いていない（host へ送っていない）。前に書いた古い値が親に残っていても、出すのは子から計算した値
        expect(await page.evaluate(() => (window as any).__testApi.messages.filter((m: any) => m.type === 'syncData').length)).toBe(0);
        // 独立の親 f: 開始日のセルの頭に 📌（終了日のセルには無い）・ふつうの字
        await expect(tableCell(page, 'f', 'c_s').locator('.outliner-cell-date-pin')).toHaveText('📌');
        await expect(tableCell(page, 'f', 'c_e').locator('.outliner-cell-date-pin')).toHaveCount(0);
        await expect(tableCell(page, 'f', 'c_s')).toContainText('2026-12-05');
        await expect(tableCell(page, 'f', 'c_s').locator('.outliner-cell-date-display')).not.toHaveClass(/is-gantt-auto/);
        await expect(tableCell(page, 'a', 'c_s').locator('.outliner-cell-date-pin')).toHaveCount(0);
        // 表で子 b の終了日を打つ: 親 p の終了日のセルがすぐ変わる
        await tableCell(page, 'b', 'c_e').click();
        await page.keyboard.type('20261218');
        await page.keyboard.press('Enter');
        await expect(pe).toHaveText('2026-12-18');
        await expect(barOf(page, 'p')).toHaveAttribute('data-end', '2026-12-18');
        // 自動の親のセルで Delete: 何もしない（子から）
        const before = await saved(page);
        await ps.click();
        await page.keyboard.press('Delete');
        await expect(ps).toHaveText('2026-12-07');
        expect(await saved(page)).toEqual(before);
    });

    test('GPF-AC-4 typing a parent\'s date in the table makes it independent with the typed date while the other keeps the value shown; it pushes the tasks after it like a task\'s date; a date that would turn it inside out keeps its length; one undo makes it auto again', async ({ page }) => {
        await bootFrames(page, framePlan({ deps: { c: ['p'] } }));
        await tableCell(page, 'p', 'c_e').click();
        await page.keyboard.type('20261216');
        await page.keyboard.press('Enter');
        expect(await datesOf(page, 'p')).toEqual(['2026-12-07', '2026-12-16']);   // 開始日は出していた値（子から）のまま
        expect(await markOf(page, 'p')).toBe(false);
        await expect(barOf(page, 'p')).toHaveClass(/is-independent/);
        await expect(tableCell(page, 'p', 'c_s').locator('.outliner-cell-date-pin')).toHaveCount(1);
        await expect(tableCell(page, 'p', 'c_s').locator('.outliner-cell-date-display')).not.toHaveClass(/is-gantt-auto/);
        expect(await datesOf(page, 'c')).toEqual(['2026-12-17', '2026-12-19']);    // 後ろを押す
        await expect(tableCell(page, 'c', 'c_s')).toContainText('2026-12-17');
        expect(await datesOf(page, 'a')).toEqual(['2026-12-07', '2026-12-09']);    // 子は動かない
        await undo(page);
        expect(await datesOf(page, 'c')).toEqual(['2026-12-15', '2026-12-17']);
        await expect(barOf(page, 'p')).not.toHaveClass(/is-independent/);
        expect(await markOf(page, 'p')).toBe(true);
        await expect(tableCell(page, 'p', 'c_e')).toHaveText('2026-12-14');
        // 開始日に終了日より後（12/20）を打つ: 今の長さ（7 日）を保って終了日も動く（12/20–12/27）。後ろの c も押す
        await tableCell(page, 'p', 'c_s').click();
        await page.keyboard.type('20261220');
        await page.keyboard.press('Enter');
        expect(await datesOf(page, 'p')).toEqual(['2026-12-20', '2026-12-27']);
        expect(await datesOf(page, 'c')).toEqual(['2026-12-28', '2026-12-30']);
        await undo(page);
        expect(await datesOf(page, 'p')).toEqual(['2026-12-07', '2026-12-14']);
        // 貼り付けも同じ道（独立になる）
        await tableCell(page, 'p', 'c_s').click();
        await page.evaluate(() => {
            const ev = new ClipboardEvent('paste', { clipboardData: new DataTransfer(), bubbles: true, cancelable: true });
            ev.clipboardData!.setData('text/plain', '2026-12-01');
            (document.activeElement as HTMLElement).dispatchEvent(ev);
        });
        expect(await datesOf(page, 'p')).toEqual(['2026-12-01', '2026-12-14']);
        expect(await markOf(page, 'p')).toBe(false);
    });
});

// ─── レビューの指摘への回帰（2026-12-11） ───────────────────────────────

/** 表の日付のセルをダブルクリックして入力欄を開く */
async function editDateCell(page: Page, id: string, colId: string): Promise<void> {
    await tableCell(page, id, colId).locator('.outliner-cell-date-display').dblclick();
    await expect(tableCell(page, id, colId).locator('input.outliner-cell-date-input')).toBeFocused();
}
const syncCount = (page: Page) => page.evaluate(() => (window as any).__testApi.messages.filter((m: any) => m.type === 'syncData').length);

test.describe('GPF-AC-4 parent dates in the table: typing commits once, Escape writes nothing, Delete fits to children', () => {
    test.use({ viewport: { width: 1600, height: 800 } });
    test('GPF-AC-4 emptying an independent parent\'s start in the date field and typing a new one keeps its end (nothing is written while typing — the parent does not turn auto halfway); Enter commits once (one undo)', async ({ page }) => {
        await bootFrames(page, framePlan());
        await editDateCell(page, 'f', 'c_s');
        await page.keyboard.press('ControlOrMeta+a');
        await page.keyboard.press('Backspace');
        expect(await datesOf(page, 'f')).toEqual(['2026-12-05', '2026-12-20']);   // 空にした途中では書かない
        await page.keyboard.type('20261206');
        expect(await datesOf(page, 'f')).toEqual(['2026-12-05', '2026-12-20']);   // 8 桁目でも書かない（確定まで）
        await page.keyboard.press('Enter');
        expect(await datesOf(page, 'f')).toEqual(['2026-12-06', '2026-12-20']);   // 終了日（枠の終わり）は消えない
        expect(await markOf(page, 'f')).toBe(false);
        await expect(barOf(page, 'f')).toHaveClass(/is-independent/);
        await expect(barOf(page, 'f')).toHaveAttribute('data-end', '2026-12-20');
        await undo(page);
        expect(await datesOf(page, 'f')).toEqual(['2026-12-05', '2026-12-20']);
    });

    test('GPF-AC-4 Escape after typing a parent\'s date (and after the calendar\'s arrow-key preview) writes nothing: the auto parent stays auto; the calendar\'s confirmed choice (change) makes it independent', async ({ page }) => {
        await bootFrames(page, framePlan());
        const before = await saved(page);
        await editDateCell(page, 'p', 'c_e');
        await page.keyboard.press('ControlOrMeta+a');
        await page.keyboard.type('20261215');
        await page.keyboard.press('Escape');
        expect(await saved(page)).toEqual(before);
        await expect(barOf(page, 'p')).not.toHaveClass(/is-independent/);
        await expect(tableCell(page, 'p', 'c_e')).toHaveText('2026-12-14');
        // カレンダーの矢印の下見（input）も書かない。Escape で元のまま
        await editDateCell(page, 'p', 'c_e');
        const pick = (type: string) => page.evaluate((t) => {
            const nat = document.querySelector('.outliner-tree > [data-node-id="p"][data-col-id="c_e"] input.outliner-cell-date-native[type="date"]') as HTMLInputElement;
            nat.value = '2026-12-16';
            nat.dispatchEvent(new Event(t, { bubbles: true }));
        }, type);
        await pick('input');
        expect(await saved(page)).toEqual(before);
        await page.keyboard.press('Escape');
        expect(await saved(page)).toEqual(before);
        await expect(barOf(page, 'p')).not.toHaveClass(/is-independent/);
        // 選んで確定（change — Enter・日を押す・外を押して閉じる）: 独立になる（開始日は出していた値のまま）
        await editDateCell(page, 'p', 'c_e');
        await pick('change');
        expect(await datesOf(page, 'p')).toEqual(['2026-12-07', '2026-12-16']);
        expect(await markOf(page, 'p')).toBe(false);
        await page.keyboard.press('Escape');
        await expect(barOf(page, 'p')).toHaveClass(/is-independent/);
        await undo(page);
        expect(await markOf(page, 'p')).toBe(true);
        await expect(barOf(page, 'p')).not.toHaveClass(/is-independent/);
    });

    test('GPF-AC-4 Delete on an independent parent\'s date cell (or emptying it in the date field) makes it auto like 「子に合わせる」 — the mark and its children\'s first to last — and pushes the task after it; one undo restores both', async ({ page }) => {
        await bootFrames(page, framePlan({ deps: { d: ['f'] }, dates: { d: ['2026-12-21', '2026-12-22'] } }));
        await tableCell(page, 'f', 'c_s').click();
        await page.keyboard.press('Delete');
        expect(await markOf(page, 'f')).toBe(true);
        expect(await datesOf(page, 'f')).toEqual(['2026-12-07', '2026-12-22']);   // 子の最初〜最後
        await expect(barOf(page, 'f')).not.toHaveClass(/is-independent/);
        expect(await datesOf(page, 'd')).toEqual(['2026-12-23', '2026-12-24']);   // 伸びたバーの後ろを押す
        await expect(tableCell(page, 'd', 'c_s')).toContainText('2026-12-23');
        await expect(tableCell(page, 'f', 'c_e')).toHaveText('2026-12-22');
        await undo(page);
        expect(await datesOf(page, 'f')).toEqual(['2026-12-05', '2026-12-20']);
        expect(await datesOf(page, 'd')).toEqual(['2026-12-21', '2026-12-22']);
        await expect(barOf(page, 'f')).toHaveClass(/is-independent/);
        // 日付の欄を空にして確定しても同じ
        await editDateCell(page, 'f', 'c_e');
        await page.keyboard.press('ControlOrMeta+a');
        await page.keyboard.press('Backspace');
        await page.keyboard.press('Enter');
        expect(await markOf(page, 'f')).toBe(true);
        expect(await datesOf(page, 'f')).toEqual(['2026-12-07', '2026-12-22']);
        expect(await datesOf(page, 'd')).toEqual(['2026-12-23', '2026-12-24']);
        await undo(page);
        expect(await datesOf(page, 'd')).toEqual(['2026-12-21', '2026-12-22']);
    });
});

test.describe('GPF-AC-2 review regressions (the time axis, a change from outside)', () => {
    test.use({ viewport: { width: 1600, height: 800 } });
    test('GPF-AC-2 the time axis covers what a folded independent parent\'s children run past its frame, so the line and the red are not cut off', async ({ page }) => {
        const data = framePlan({ dates: { f2: ['2026-12-12', '2027-02-10'] } });
        data.nodes.f.collapsed = true;
        await boot(page, data);
        await expect(laneOf(page, 'f2')).toHaveCount(0);   // 畳んでいる
        const g = await page.evaluate(() => {
            const ticks = document.querySelectorAll('.outliner-gantt-tick');
            const time = document.querySelector('.outliner-gantt-time')!.getBoundingClientRect();
            const kids = document.querySelector('.outliner-gantt-bar[data-gantt-id="f"] .outliner-gantt-kids')!;
            return { last: ticks[ticks.length - 1].getAttribute('data-day'), kidsRight: kids.getBoundingClientRect().right, timeRight: time.right, kidsEnd: kids.getAttribute('data-end') };
        });
        expect(g.kidsEnd).toBe('2027-02-10');
        expect(g.last! >= '2027-02-10').toBe(true);
        expect(g.kidsRight).toBeLessThanOrEqual(g.timeRight + 1);
    });

    test('GPF-AC-2 Notes: a change from outside (with its base — the watcher\'s check) that leaves an auto parent\'s saved dates stale is taken in without writing back (no syncData — nothing was edited here); the chart and the table show the parent from its children', async ({ page }) => {
        const data = framePlan();
        data.nodes.p.gantt = { auto: true };
        data.nodes.p.columnValues = { c_s: '2026-12-07', c_e: '2026-12-14' };
        await page.clock.setFixedTime(TODAY);
        await page.goto('/standalone-notes.html');
        await page.waitForFunction(() => (window as any).__testApi?.ready, undefined, { timeout: 8000 });
        await page.evaluate(({ d, m }) => {
            Object.assign((window as any).__outlinerMessages || {}, m);
            (window as any).__testApi.initNotesPanel(
                [{ filePath: '/n/plan.out', title: 'Plan', id: 'outPlan' }], '/n/plan.out',
                { version: 1, rootIds: ['outPlan'], items: { outPlan: { type: 'file', id: 'outPlan', title: 'Plan', ext: 'out' } } });
            (window as any).__testApi.initOutliner(JSON.parse(JSON.stringify(d)));
        }, { d: data, m: JA });
        await page.waitForTimeout(150);
        await expect(page.locator('.outliner-gantt')).toHaveCount(1);
        await chartLeftAt(page, '2026-11-29');
        // ここで保存した内容（host が disk に書いた = 外の変更の基準）
        await moveBar(page, 'c', 1);
        await expect.poll(() => syncCount(page)).toBeGreaterThan(0);
        await page.waitForTimeout(1700);   // 入力中の印（1.5 秒）が消えるまで
        const baseStr = await page.evaluate(() => { const ms = (window as any).__testApi.messages.filter((m: any) => m.type === 'syncData'); return ms[ms.length - 1].content; });
        // 外（古い版・古い MCP・別の PC）が子 b を 12/20 まで延ばして保存した。p の保存した日付は古いまま（12/07–12/14）
        const theirs = JSON.parse(baseStr);
        theirs.nodes.b.columnValues = { c_s: '2026-12-10', c_e: '2026-12-20' };
        expect(theirs.nodes.p.columnValues).toEqual({ c_s: '2026-12-07', c_e: '2026-12-14' });
        const n0 = await syncCount(page);
        await page.evaluate(({ d, b, c }) => (window as any).__hostMessageHandler({
            type: 'updateData', kind: 'out', data: d, fileChangeId: 77, outFileKey: null, externalBase: b, externalContent: c,
        }), { d: theirs, b: baseStr, c: JSON.stringify(theirs, null, 2) });
        await expect(barOf(page, 'b')).toHaveAttribute('data-end', '2026-12-20');
        await expect(barOf(page, 'p')).toHaveAttribute('data-end', '2026-12-20');   // 子から（保存の前でも）
        await expect(tableCell(page, 'p', 'c_e')).toHaveText('2026-12-20');
        await page.waitForTimeout(1500);
        expect(await syncCount(page)).toBe(n0);   // 何も編集していないので書き戻さない（直すのは次の保存 — D6）
    });
});

test('GPF-AC-3 ⚠ 「枠を子に合わせて広げる」 does not widen the frame before its predecessor\'s end: it widens as far as it can and says so (like dragging the frame\'s end or aligning a child); one undo', async ({ page }) => {
    await page.setViewportSize({ width: 1600, height: 800 });
    await bootFrames(page, framePlan({
        deps: { f: ['w'] },
        dates: { f1: ['2026-12-01', '2026-12-04'] },
        more: { w: N('w', null, [], 'Kickoff', { columnValues: { c_s: '2026-12-01', c_e: '2026-12-03' } }) },
    }));
    await page.evaluate(() => { const m = (window as any).Outliner.getModel(); m.rootIds.unshift('w'); });
    await page.evaluate(() => (window as any).Outliner.setViewMode('outliner'));
    await page.evaluate(() => (window as any).Outliner.setViewMode('database'));
    await chartLeftAt(page, '2026-11-29');
    await expect(barOf(page, 'f').locator('.outliner-gantt-kids')).toHaveAttribute('data-start', '2026-12-01');
    await barOf(page, 'f').locator('.outliner-gantt-warn').click();
    await menuItem(page, JA.outlinerGanttWidenFrame).click();
    expect(await datesOf(page, 'f')).toEqual(['2026-12-04', '2026-12-22']);   // 前の w（12/03 まで）の次の日まで・後ろは子の最後まで
    await expect(page.locator('.outliner-gantt-toast')).toHaveText(JA.outlinerGanttWidenClamped.replace('{date}', '2026-12-04'));
    await expect(barOf(page, 'f')).toHaveClass(/is-independent/);
    await expect(barOf(page, 'f').locator('.outliner-gantt-warn')).toHaveCount(1);   // 子はまだ枠の前にはみ出している（知らせる）
    await undo(page);
    expect(await datesOf(page, 'f')).toEqual(['2026-12-05', '2026-12-20']);
});
