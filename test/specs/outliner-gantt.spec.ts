/**
 * spec 20261207-1301-outliner-gantt — アウトライナーの Gantt Mode（Outliner / Database / Mindmap の 4 つ目）
 *
 * GT-AC-1 ガントチャートモードで開始日・終了日（Date）と担当者（マルチセレクト）の列を使う（同じ名前の列があればそれを使う・
 *         あとから別の列に切り替えられる）。列を足すのは初めて日付を書くとき（その操作と同じ undo — 通っただけでは .out を
 *         変えない）。Outliner / Database / Mindmap と行き来しても状態が残らない
 * GT-AC-2 時間軸の上をドラッグしてバーを引く・動かす・端を伸ばすと開始日・終了日が変わり、undo で戻る（1 回の操作 = 1 回）。
 *         日・週・月の目盛りと今日の線。親のバーは子から自動（手で動かさない）。片方の日付だけのノードはバーを出さない
 * GT-AC-3 バーの端から別のバーへドラッグで依存関係の矢印を作れ、前のタスクを動かすと後ろのタスクが重ならないようにずれる。
 *         輪になるつなぎ方は断って知らせる
 *
 * 踏まえる: L-20261109-view-mode-residue-on-switch（モードを切り替えるどの経路でも Gantt の状態を外す）、
 *          L-20261109-new-out-node-format（ガントで足すノードも model.addNode の形 — 足す経路は outliner の Cmd+N）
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

async function toGantt(page: Page): Promise<void> {
    await page.evaluate(() => (window as any).Outliner.setViewMode('gantt'));
    await expect(page.locator('.outliner-tree')).toHaveAttribute('data-view-mode', 'gantt');
    await expect(page.locator('.outliner-gantt')).toHaveCount(1);
}

const saved = (page: Page) => page.evaluate(() => (window as any).Outliner.getModel().serialize());
/** ノードの開始日・終了日（Gantt が使う列 — まだ model.gantt に書いていなくても、同じ名前で決まる列 — planColumns） */
const datesOf = async (page: Page, id: string): Promise<[string, string]> => page.evaluate((nid) => {
    const m = (window as any).Outliner.getModel();
    const p = (window as any).OutlinerGantt.planColumns(m);
    const cv = (m.nodes[nid] && m.nodes[nid].columnValues) || {};
    return [(p.start && cv[p.start.id]) || '', (p.end && cv[p.end.id]) || ''];
}, id);
const barOf = (page: Page, id: string) => page.locator(`.outliner-gantt-bar[data-gantt-id="${id}"]`);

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
    const box = await page.locator(`.outliner-gantt-lane[data-gantt-id="${id}"]`).boundingBox();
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
    const x = box.x + box.width / 2;
    await drag(page, { x, y }, { x: x + days * px, y });
}
async function undo(page: Page): Promise<void> {
    await page.keyboard.press('ControlOrMeta+z');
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

// ─────────────────────────────── GT-AC-1 ───────────────────────────────

test.describe('GT-AC-1 columns and switching modes', () => {
    test('GT-AC-1 the 4th mode: the mode tag goes Outliner → Database → Mindmap → Gantt → Outliner; passing through Gantt adds no columns; the first bar adds 開始日・終了日 (Date) and 担当者 (multi-select) with fixed ids, in the same undo', async ({ page }) => {
        await boot(page, { version: 1, title: 'New', rootIds: ['n1'], nodes: { n1: N('n1', null, [], 'one') } });
        const btn = page.locator('.outliner-view-toggle-btn');
        const steps: [string, string, string][] = [
            ['outliner', 'アウトライナーモード', 'データベースモードに切り替え'],
            ['database', 'データベースモード', 'マインドマップモードに切り替え'],
            ['mindmap', 'マインドマップモード', 'ガントチャートモードに切り替え'],
            ['gantt', 'ガントチャートモード', 'アウトライナーモードに切り替え'],
            ['outliner', 'アウトライナーモード', 'データベースモードに切り替え'],
        ];
        for (let i = 0; i < steps.length; i++) {
            const [mode, label, title] = steps[i];
            await expect(page.locator('.outliner-tree')).toHaveAttribute('data-view-mode', mode);
            await expect(btn.locator('.outliner-mode-label')).toHaveText(label);
            await expect(btn).toHaveAttribute('title', title);
            if (mode === 'gantt') {
                // 描くだけでは .out を変えない（ボタンは Mindmap → Gantt → Outliner と送るので、通っただけで列が増えない）
                const d = await saved(page);
                expect(d.viewMode).toBe('gantt');
                expect(d.columns.map((c: any) => [c.name, c.type])).toEqual([['Outline', 'outliner']]); // Database Mode を通った分だけ
                expect(d).not.toHaveProperty('gantt');
                await expect(page.locator('.outliner-gantt-head-left .outliner-gantt-head-cell')).toHaveText(['タスク', '開始日', '終了日', '担当者']);
                await expect(page.locator('.outliner-undo-btn')).toBeDisabled();
            }
            if (i < steps.length - 1) { await btn.click(); }
        }
        expect((await saved(page)).columns).toHaveLength(1);
        // 初めて日付を書く（バーを引く）と列を足す。id は決まった値（2 台が別々に足しても同じ — 3-way merge で食い違わない）
        await toGantt(page);
        const y = await rowY(page, 'n1');
        await drag(page, { x: await dayX(page, '2026-12-10'), y }, { x: await dayX(page, '2026-12-11'), y });
        let d = await saved(page);
        expect(d.columns.map((c: any) => [c.id, c.name, c.type])).toEqual([
            ['col_outliner', 'Outline', 'outliner'], ['col_gantt_start', '開始日', 'date'], ['col_gantt_end', '終了日', 'date'], ['col_gantt_assignee', '担当者', 'multiselect'],
        ]);
        expect(d.gantt).toEqual({ start: 'col_gantt_start', end: 'col_gantt_end', assignee: 'col_gantt_assignee' });
        expect(d.columns[3].options).toEqual([]);
        expect(await datesOf(page, 'n1')).toEqual(['2026-12-10', '2026-12-11']);
        // undo 1 回でバーと列がいっしょに戻る
        await undo(page);
        d = await saved(page);
        expect(d.columns).toHaveLength(1);
        expect(d).not.toHaveProperty('gantt');
        expect(d.nodes.n1.columnValues || {}).toEqual({});
        await page.keyboard.press('ControlOrMeta+Shift+z');
        expect((await saved(page)).columns).toHaveLength(4);
        // 行き来しても列は増えない（同じ列を使い続ける）
        await page.evaluate(() => (window as any).Outliner.setViewMode('outliner'));
        await page.evaluate(() => (window as any).Outliner.setViewMode('database'));
        await page.evaluate(() => (window as any).Outliner.setViewMode('gantt'));
        expect((await saved(page)).columns).toHaveLength(4);
        await expect(barOf(page, 'n1')).toHaveAttribute('data-start', '2026-12-10');
    });

    test('GT-AC-1 same-name columns are used (also an English "Start date"); a same-name column of another type is not; using columns that have values is told once; the columns can be switched later', async ({ page }) => {
        const data = {
            version: 1, title: 'Board', rootIds: ['n1', 'n2'],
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
        await toGantt(page);
        // 決まるのは描くときだけ（書くのは日付を書くとき）。終了日は同じ名前の Text の列と別の名前の新しい列（まだ足さない）
        let d = await saved(page);
        expect(d).not.toHaveProperty('gantt');
        expect(d.columns).toHaveLength(5);
        await expect(page.locator('.outliner-gantt-head-left .outliner-gantt-head-cell')).toHaveText(['タスク', 'Start date', '終了日 2', '担当者']);
        // 値の入っている既にある列を使うときは、最初に知らせる
        await expect(page.locator('.outliner-gantt-toast')).toHaveClass(/is-visible/);
        await expect(page.locator('.outliner-gantt-toast')).toHaveText(JA.outlinerGanttUsingColumns.replace('{columns}', 'Start date / 担当者'));
        // 担当者は左の表と、バーの右に出る
        await expect(page.locator('.outliner-gantt-row[data-gantt-id="n1"] .outliner-gantt-cell-assignee .outliner-chip')).toHaveText('@ana');
        await expect(barOf(page, 'n1')).toHaveCount(0); // 終了日がまだ無い

        // 「使う列」で終了日を「締め切り」に切り替える → そのままバーになる
        await page.locator('.outliner-gantt-columns-btn').click();
        await page.locator('.outliner-gantt-colmap-select[data-role="end"]').selectOption('c_due');
        await expect(barOf(page, 'n1')).toHaveAttribute('data-end', '2026-12-12');
        await expect(barOf(page, 'n2')).toHaveAttribute('data-start', '2026-12-10');
        d = await saved(page);
        expect(d.gantt.end).toBe('c_due');
        expect(d.columns).toHaveLength(5);
        await expect(page.locator('.outliner-gantt-head-left .outliner-gantt-head-cell')).toHaveText(['タスク', 'Start date', '締め切り', '担当者']);
        // 担当者を「なし」にすると列は消さず、次に Gantt にしても足さない
        await page.locator('.outliner-gantt-columns-btn').click();
        await page.locator('.outliner-gantt-colmap-select[data-role="assignee"]').selectOption('');
        await expect(page.locator('.outliner-gantt-cell-assignee')).toHaveCount(0);
        await page.evaluate(() => { (window as any).Outliner.setViewMode('outliner'); (window as any).Outliner.setViewMode('gantt'); });
        d = await saved(page);
        expect(d.gantt.assignee).toBeNull();
        expect(d.columns).toHaveLength(5);
        // 切り替えは undo で戻る
        await page.locator('.outliner-gantt').focus();
        await undo(page);
        await expect(page.locator('.outliner-gantt-row[data-gantt-id="n1"] .outliner-gantt-cell-assignee .outliner-chip')).toHaveText('@ana');
        expect((await saved(page)).gantt).toEqual({ end: 'c_due' });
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
        await toGantt(page);
        await expect(page.locator('.outliner-gantt-cell-assignee')).toHaveCount(0);
        await moveBar(page, 'n1', 1); // 日付を書いても担当者の列は足さない
        const d = await saved(page);
        expect(d.columns.map((c: any) => c.id)).toEqual(['col_outliner', 'c_s', 'c_e', 'c_end']);
        expect(await datesOf(page, 'n1')).toEqual(['2026-12-09', '2026-12-10']);
        await page.locator('.outliner-gantt-columns-btn').click();
        await expect(page.locator('.outliner-gantt-colmap-select[data-role="assignee"]')).toHaveValue('');
        // 終了日の列が消えたら、同じ名前の列を探す — 「End」は使わず、新しい「終了日」を（日付を書くときに）足す
        await page.evaluate(() => {
            const m = (window as any).Outliner.getModel();
            m.columns = m.columns.filter((c: any) => c.id !== 'c_e');
            (window as any).Outliner.setViewMode('outliner');
            (window as any).Outliner.setViewMode('gantt');
        });
        await expect(page.locator('.outliner-gantt-head-left .outliner-gantt-head-cell')).toHaveText(['タスク', '開始日', '終了日']);
        expect(await page.evaluate(() => (window as any).OutlinerGantt.planColumns((window as any).Outliner.getModel()).end.id)).toBe('col_gantt_end');
    });

    test('GT-AC-1 leaving Gantt by any path leaves nothing behind (setViewMode, the mode tag, a file switch, a drag or a menu in progress)', async ({ page }) => {
        await boot(page, plan());
        await toGantt(page);
        const tree = page.locator('.outliner-tree');
        const residue = () => page.evaluate(() => ({
            gantt: document.querySelectorAll('.outliner-gantt').length,
            menu: document.querySelectorAll('.outliner-gantt-menu').length,
            active: (window as any).OutlinerGantt.isActive(),
            docListeners: (window as any).OutlinerGantt._hasDocumentListeners(),
            inline: (document.querySelector('.outliner-tree') as HTMLElement).getAttribute('style') || '',
        }));
        const clean = { gantt: 0, menu: 0, active: false, docListeners: false, inline: '' };

        // (1) 右クリックのメニューを開いたまま Outliner へ（document.body 直下のメニューも消える）
        const cBox = (await barOf(page, 'c').boundingBox())!;
        await page.mouse.click(cBox.x + cBox.width / 2, cBox.y + cBox.height / 2, { button: 'right' });
        await expect(page.locator('.outliner-gantt-menu')).toHaveCount(1);
        await page.evaluate(() => (window as any).Outliner.setViewMode('outliner'));
        await expect(tree).toHaveAttribute('data-view-mode', 'outliner');
        expect(await residue()).toEqual(clean);
        await expect(page.locator('.outliner-tree > .outliner-node')).toHaveCount(7);

        // (2) ドラッグの途中でモードが変わっても、離したときに日付を変えない（document のリスナーが残らない）
        await toGantt(page);
        const box = (await barOf(page, 'c').boundingBox())!;
        await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
        await page.mouse.down();
        await page.mouse.move(box.x + box.width / 2 + 60, box.y + box.height / 2, { steps: 4 });
        expect(await page.evaluate(() => (window as any).OutlinerGantt._hasDocumentListeners())).toBe(true);
        await page.evaluate(() => (window as any).Outliner.setViewMode('database'));
        await page.mouse.up();
        expect(await datesOf(page, 'c')).toEqual(['2026-12-15', '2026-12-17']);
        const db = await residue();
        expect({ ...db, inline: '' }).toEqual(clean);
        expect(db.inline).toContain('display: grid'); // Database の格子はそのまま
        // Gantt は描いただけでは列を足さない（担当者の列は、初めて日付を書くときに足す）
        await expect(page.locator('.outliner-tree > .outliner-col-header')).toHaveCount(3);

        // (3) Database → Mindmap → Gantt → Outliner（モードのタグ）: 前のモードのものが残らない
        const btn = page.locator('.outliner-view-toggle-btn');
        await btn.click(); // → mindmap
        await expect(tree).toHaveAttribute('data-view-mode', 'mindmap');
        await expect(page.locator('svg.mindmap-svg')).toHaveCount(1);
        await btn.click(); // → gantt
        await expect(tree).toHaveAttribute('data-view-mode', 'gantt');
        await expect(page.locator('svg.mindmap-svg')).toHaveCount(0);
        await expect(page.locator('.outliner-tree > .outliner-col-header')).toHaveCount(0);
        expect(await tree.getAttribute('style') || '').toBe('');
        await expect(barOf(page, 'c')).toHaveCount(1);
        await btn.click(); // → outliner
        expect(await residue()).toEqual(clean);

        // (4) Gantt の .out から新しい outliner へのファイル切替（updateData — setViewMode を通らない）
        await toGantt(page);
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
        await page.evaluate((d) => (window as any).__hostMessageHandler({ type: 'updateData', data: d, fileChangeId: 'gt-1', outFileKey: 'fresh.out' }), fresh);
        await expect(tree).toHaveAttribute('data-view-mode', 'outliner');
        expect(await residue()).toEqual(clean);
        await expect(page.locator('.outliner-view-toggle-btn .outliner-mode-label')).toHaveText('アウトライナーモード');
        // 戻ってきた Gantt の .out は Gantt で開く（保存した viewMode）
        await page.evaluate((d) => (window as any).__hostMessageHandler({ type: 'updateData', data: d, fileChangeId: 'gt-2', outFileKey: 'plan.out' }), { ...plan(), viewMode: 'gantt', gantt: { start: 'c_s', end: 'c_e', assignee: null } });
        await expect(tree).toHaveAttribute('data-view-mode', 'gantt');
        await expect(page.locator('.outliner-view-toggle-btn .outliner-mode-label')).toHaveText('ガントチャートモード');
        await expect(barOf(page, 'a')).toHaveAttribute('data-start', '2026-12-07');
    });
});

test('GT-AC-1 a change from outside (MCP) or an S3 sync whose data has another viewMode (an older version dropped it) keeps Gantt Mode and its scale — on screen and in what is saved', async ({ page }) => {
    await boot(page, plan());
    await toGantt(page);
    await page.locator('.outliner-gantt-scale-btn[data-scale="week"]').click();
    await expect(page.locator('.outliner-gantt')).toHaveAttribute('data-scale', 'week');
    const older: any = await saved(page);
    delete older.viewMode;                       // rc.12 以前が保存した（viewMode 'gantt' を知らない）
    delete older.gantt;
    older.nodes.c.text = 'Test (older version)';
    await page.evaluate((d) => (window as any).__hostMessageHandler({ type: 'updateData', data: d }), older);
    await expect(page.locator('.outliner-gantt-row[data-gantt-id="c"] .outliner-gantt-name')).toHaveText('Test (older version)', { timeout: 5000 });
    await expect(page.locator('.outliner-tree')).toHaveAttribute('data-view-mode', 'gantt');
    await expect(page.locator('.outliner-gantt')).toHaveAttribute('data-scale', 'week');
    let d = await saved(page);
    expect(d.viewMode).toBe('gantt');
    expect(d.gantt).toEqual({ scale: 'week' });
    // S3 同期の結果（別の機械が Mindmap にしていた）
    await page.evaluate((x) => (window as any).__hostMessageHandler({ type: 'sync-applied', data: x }), { ...older, viewMode: 'mindmap', title: 'Synced' });
    await expect(page.locator('.outliner-tree')).toHaveAttribute('data-view-mode', 'gantt');
    d = await saved(page);
    expect(d.title).toBe('Synced');
    expect(d.viewMode).toBe('gantt');
    expect(d.gantt).toEqual({ scale: 'week' });
});

test('GT-AC-1 the Notes webview (notesWebviewContent.ts の写しのハーネス) shows and edits Gantt Mode too, and leaves it cleanly', async ({ page }) => {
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
    await toGantt(page);
    await expect(barOf(page, 'c')).toHaveAttribute('data-start', '2026-12-15');
    // Gantt の面はノートの面の中に収まり、時間軸の中でスクロールする（外側の .outliner-scroll-content はスクロールしない）
    const fits = await page.evaluate(() => {
        const g = document.querySelector('.outliner-gantt')!.getBoundingClientRect();
        const c = document.querySelector('.outliner-container')!.getBoundingClientRect();
        return g.bottom <= c.bottom + 1 && g.top >= c.top;
    });
    expect(fits).toBe(true);
    await moveBar(page, 'c', 1);
    expect(await datesOf(page, 'c')).toEqual(['2026-12-16', '2026-12-18']);
    await page.evaluate(() => (window as any).Outliner.setViewMode('outliner'));
    await expect(page.locator('.outliner-gantt')).toHaveCount(0);
    expect(await page.evaluate(() => (window as any).OutlinerGantt.isActive())).toBe(false);
    await expect(page.locator('.outliner-tree > .outliner-node')).toHaveCount(7);
});

// ─────────────────────────────── GT-AC-2 ───────────────────────────────

test.describe('GT-AC-2 drawing, moving and stretching bars', () => {
    test('GT-AC-2 drag on the time axis draws a bar; dragging moves it; its ends stretch it (never past the other end); each gesture is one undo', async ({ page }) => {
        await boot(page, plan());
        await toGantt(page);
        // 片方の日付だけ・日付なしのノードはバーを出さず、行だけ出す
        await expect(page.locator('.outliner-gantt-row[data-gantt-id="x"]')).toHaveCount(1);
        await expect(page.locator('.outliner-gantt-row[data-gantt-id="y"]')).toHaveCount(1);
        await expect(barOf(page, 'x')).toHaveCount(0);
        await expect(barOf(page, 'y')).toHaveCount(0);
        await expect(page.locator('.outliner-gantt-row[data-gantt-id="x"] .outliner-gantt-cell-start')).toHaveText('2026-12-12');

        // 引く: y の行を 12/10 → 12/13 へドラッグ
        const y = await rowY(page, 'y');
        await drag(page, { x: await dayX(page, '2026-12-10'), y }, { x: await dayX(page, '2026-12-13'), y });
        await expect(barOf(page, 'y')).toHaveAttribute('data-start', '2026-12-10');
        await expect(barOf(page, 'y')).toHaveAttribute('data-end', '2026-12-13');
        expect(await datesOf(page, 'y')).toEqual(['2026-12-10', '2026-12-13']);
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
        // undo しても Gantt のまま・viewMode も gantt で保存される
        await expect(page.locator('.outliner-tree')).toHaveAttribute('data-view-mode', 'gantt');
        expect((await saved(page)).viewMode).toBe('gantt');
        // Esc は操作をやめる（日付を変えない）
        box = (await barOf(page, 'c').boundingBox())!;
        await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
        await page.mouse.down();
        await page.mouse.move(box.x + box.width / 2 + 90, box.y + box.height / 2, { steps: 5 });
        await page.keyboard.press('Escape');
        await page.mouse.up();
        expect(await datesOf(page, 'c')).toEqual(['2026-12-15', '2026-12-17']);
    });

    test('GT-AC-2 the parent bar comes from its children and is not moved by hand; a parent without dated children uses its own dates', async ({ page }) => {
        await boot(page, plan({ dates: { p: ['2026-11-01', '2026-11-02'] } }));
        await toGantt(page);
        const parent = barOf(page, 'p');
        await expect(parent).toHaveClass(/is-summary/);
        await expect(parent).toHaveAttribute('data-start', '2026-12-07');
        await expect(parent).toHaveAttribute('data-end', '2026-12-14');
        await expect(page.locator('.outliner-gantt-row[data-gantt-id="p"] .outliner-gantt-cell-start')).toHaveText('2026-12-07');
        // 親のバーを掴んで動かしても何も変わらない（子から自動）
        const before = await saved(page);
        const pb = (await parent.boundingBox())!;
        await drag(page, { x: pb.x + pb.width / 2, y: pb.y + pb.height / 2 }, { x: pb.x + pb.width / 2 + 120, y: pb.y + pb.height / 2 });
        expect(await saved(page)).toEqual(before);
        // 子を動かすと親のバーがついてくる
        await moveBar(page, 'b', 2);
        await expect(parent).toHaveAttribute('data-end', '2026-12-16');
        expect(await datesOf(page, 'p')).toEqual(['2026-11-01', '2026-11-02']); // 親自身の日付（隠れている）は書き換えない
        // 子の日付を消すと（右クリック「日付を消す」）、日付のある子が残る間は子から、無くなれば親自身の日付
        for (const id of ['a', 'b']) {
            const b = (await barOf(page, id).boundingBox())!;
            await page.mouse.click(b.x + b.width / 2, b.y + b.height / 2, { button: 'right' });
            await page.locator('.outliner-gantt-menu .outliner-context-menu-item').click();
        }
        await expect(parent).not.toHaveClass(/is-summary/);
        await expect(parent).toHaveAttribute('data-start', '2026-11-01');
        // 折りたたむと子の行は出ず、親のバーは子から（隠れた子も数える）
        await undo(page);
        await expect(parent).toHaveClass(/is-summary/);
        await page.locator('.outliner-gantt-row[data-gantt-id="p"] .outliner-gantt-toggle').click();
        await expect(page.locator('.outliner-gantt-row[data-gantt-id="a"]')).toHaveCount(0);
        await expect(parent).toHaveAttribute('data-end', '2026-12-16');
        await expect(page.locator('.outliner-gantt-row')).toHaveCount(5);
    });

    test('GT-AC-2 day / week / month scales and the today line; the scale is kept in the .out and not undone', async ({ page }) => {
        await boot(page, plan());
        await toGantt(page);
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

    test('GT-AC-2 tasks can be added and named without leaving Gantt Mode (+ タスクを追加 / double-click / Enter); IME composition does not end the edit; each is one undo', async ({ page }) => {
        await boot(page, plan());
        await toGantt(page);
        await page.locator('.outliner-gantt-add').click();
        const input = page.locator('.outliner-gantt-name-input');
        await expect(input).toBeFocused();
        await page.keyboard.type('Deploy');
        // 変換を確定する Enter（isComposing）では終わらない
        await input.evaluate((el) => el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', isComposing: true, keyCode: 229, bubbles: true, cancelable: true } as any)));
        await expect(input).toHaveCount(1);
        await page.keyboard.press('Enter');
        await expect(input).toHaveCount(0);
        let d = await saved(page);
        const added = d.rootIds[d.rootIds.length - 1];
        expect(d.nodes[added]).toMatchObject({ text: 'Deploy', parentId: null, children: [], isPage: false, collapsed: false, subtext: '', images: [], filePath: null });
        await expect(page.locator(`.outliner-gantt-row[data-gantt-id="${added}"] .outliner-gantt-name`)).toHaveText('Deploy');
        // 足したタスクにすぐバーを引ける
        const y = await rowY(page, added);
        await drag(page, { x: await dayX(page, '2026-12-21'), y }, { x: await dayX(page, '2026-12-22'), y });
        expect(await datesOf(page, added)).toEqual(['2026-12-21', '2026-12-22']);
        // 名前の書き換え: ダブルクリック（2 行目からは残す）・選んだ行の Enter
        await page.evaluate(() => { const m = (window as any).Outliner.getModel(); m.nodes.c.text = 'Test\nnotes'; });
        await page.locator('.outliner-gantt-row[data-gantt-id="c"] .outliner-gantt-name').dblclick();
        await page.keyboard.press('ControlOrMeta+a');
        await page.keyboard.type('QA #qa');
        await page.keyboard.press('Enter');
        d = await saved(page);
        expect(d.nodes.c.text).toBe('QA #qa\nnotes');
        expect(d.nodes.c.tags).toEqual(['#qa']);
        await page.locator('.outliner-gantt-row[data-gantt-id="d"] .outliner-gantt-cell-start').click();
        await page.keyboard.press('Enter');
        await expect(input).toBeFocused();
        await page.keyboard.type(' v1');
        await page.keyboard.press('Escape'); // やめる
        expect((await saved(page)).nodes.d.text).toBe('Release');
        // undo: 名前 → バー → 名前 → 追加
        await undo(page);
        expect((await saved(page)).nodes.c.text).toBe('Test\nnotes');
        await undo(page);
        expect(await datesOf(page, added)).toEqual(['', '']);
        await undo(page);
        expect((await saved(page)).nodes[added].text).toBe('');
        await undo(page);
        expect((await saved(page)).nodes[added]).toBeUndefined();
    });

    test('GT-AC-2 rows are the shown nodes: search narrows them, the task filter hides done tasks, a scope shows its subtree', async ({ page }) => {
        const data = plan();
        (data.nodes as any).c.checked = true;
        (data as any).taskFilter = 'active';
        await boot(page, data);
        await toGantt(page);
        await expect(page.locator('.outliner-gantt-row')).toHaveCount(6); // c（済み）は隠す
        await expect(page.locator('.outliner-gantt-row[data-gantt-id="c"]')).toHaveCount(0);
        await page.locator('.outliner-search-input').fill('Build');
        await page.locator('.outliner-search-input').press('Enter');
        await expect(page.locator('.outliner-gantt-row')).toHaveCount(2); // 祖先 p + 一致した b
        await expect(page.locator('.outliner-gantt-row.is-match')).toHaveCount(1);
        await page.locator('.outliner-search-input').fill('');
        await page.locator('.outliner-search-input').press('Enter');
        await expect(page.locator('.outliner-gantt-row')).toHaveCount(6);
        await page.evaluate(() => (window as any).Outliner.applyView({ viewMode: 'gantt', currentScope: { type: 'subtree', rootId: 'p' }, searchQuery: '', searchFocusMode: false }));
        await expect(page.locator('.outliner-gantt-row')).toHaveCount(3);
        await expect(page.locator('.outliner-gantt-row').first()).toHaveAttribute('data-gantt-id', 'p');
        // ノードへのリンク・検索の結果から来たら（jumpToNodeId）、スコープを外してその行を選ぶ（折りたたまれていれば開く）
        await page.evaluate(() => { const m = (window as any).Outliner.getModel(); m.nodes.p.collapsed = true; });
        await page.evaluate((d) => (window as any).__hostMessageHandler({ type: 'updateData', data: d, fileChangeId: 'gt-j', outFileKey: 'plan.out', jumpToNodeId: 'b' }), { ...(await saved(page)), viewMode: 'gantt' });
        await expect(page.locator('.outliner-gantt-row[data-gantt-id="b"]')).toHaveClass(/is-selected/);
        await expect(barOf(page, 'b')).toHaveClass(/is-selected/);
        await expect(page.locator('.outliner-gantt-row')).toHaveCount(6);
    });

    test('GT-AC-2 undo / redo in Gantt Mode keep a collapsed parent collapsed (and select a shown row)', async ({ page }) => {
        await boot(page, plan());
        await toGantt(page);
        await page.locator('.outliner-gantt-row[data-gantt-id="a"] .outliner-gantt-cell-start').click();   // Design を選ぶ
        await page.locator('.outliner-gantt-row[data-gantt-id="p"] .outliner-gantt-toggle').click();       // Phase 1 を畳む
        await expect(page.locator('.outliner-gantt-row')).toHaveCount(5);
        await moveBar(page, 'c', 2);                                                                       // 関係の無い Test を +2 日
        expect(await datesOf(page, 'c')).toEqual(['2026-12-17', '2026-12-19']);
        await undo(page);
        expect(await datesOf(page, 'c')).toEqual(['2026-12-15', '2026-12-17']);
        expect((await saved(page)).nodes.p.collapsed).toBe(true);
        await expect(page.locator('.outliner-gantt-row')).toHaveCount(5);
        await expect(page.locator('.outliner-gantt-row.is-selected')).toHaveCount(1);
        expect(await page.evaluate(() => !!document.activeElement && !!(document.activeElement as HTMLElement).closest('.outliner-gantt'))).toBe(true);
        await page.keyboard.press('ControlOrMeta+Shift+z');
        expect(await datesOf(page, 'c')).toEqual(['2026-12-17', '2026-12-19']);
        expect((await saved(page)).nodes.p.collapsed).toBe(true);
        await expect(page.locator('.outliner-gantt-row')).toHaveCount(5);
    });

    test('GT-AC-2 a change from outside (MCP) or an S3 sync redraws Gantt Mode without taking the focus; Gantt\'s own operations keep it on the chart', async ({ page }) => {
        await boot(page, plan());
        await toGantt(page);
        await moveBar(page, 'c', 1);   // 自分の操作: 描き直しても面に focus が残る
        expect(await page.evaluate(() => !!(document.activeElement as HTMLElement).closest('.outliner-gantt'))).toBe(true);
        await page.evaluate(() => {
            const w = window as any;
            w.__ganttFocusCalls = 0;
            const orig = HTMLElement.prototype.focus;
            HTMLElement.prototype.focus = function (this: HTMLElement, ...args: any[]) {
                if (this.closest && this.closest('.outliner-gantt')) { w.__ganttFocusCalls++; }
                return (orig as any).apply(this, args);
            };
        });
        const ext: any = await saved(page);
        ext.nodes.d.text = 'Release (by MCP)';
        await page.evaluate((d) => (window as any).__hostMessageHandler({ type: 'updateData', data: d }), ext);
        await expect(page.locator('.outliner-gantt-row[data-gantt-id="d"] .outliner-gantt-name')).toHaveText('Release (by MCP)', { timeout: 5000 });
        expect(await page.evaluate(() => (window as any).__ganttFocusCalls)).toBe(0);
        expect(await page.evaluate(() => !!(document.activeElement as HTMLElement).closest('.outliner-gantt'))).toBe(false);
        ext.nodes.d.text = 'Release (synced)';
        await page.evaluate((d) => (window as any).__hostMessageHandler({ type: 'sync-applied', data: d }), ext);
        await expect(page.locator('.outliner-gantt-row[data-gantt-id="d"] .outliner-gantt-name')).toHaveText('Release (synced)');
        expect(await page.evaluate(() => (window as any).__ganttFocusCalls)).toBe(0);
    });

    test('GT-AC-2 the week scale labels follow the UI language (month/day in ja, day/month in es)', async ({ page }) => {
        await page.clock.setFixedTime(TODAY);
        await page.goto('/standalone-outliner.html');
        await page.waitForFunction(() => (window as any).__testApi?.ready);
        await page.evaluate(({ d, m }) => {
            Object.assign((window as any).__outlinerMessages, m);
            (window as any).__testApi.initOutliner(JSON.parse(JSON.stringify(d)), 'plan.out');
        }, { d: { ...plan(), viewMode: 'gantt', gantt: { scale: 'week' } }, m: ES });
        await expect(page.locator('.outliner-gantt')).toHaveAttribute('data-scale', 'week');
        await expect(page.locator('.outliner-gantt-tick.is-today')).toHaveText('7/12');   // 12/9 を含む週は 12/7（月）から
        await expect(page.locator('.outliner-gantt-tick-top').filter({ hasText: /diciembre|dic/i }).first()).toBeVisible();
    });

    test('GT-AC-2 the shortcut list (Cmd+Shift+/) in Gantt Mode shows the Gantt keys, not the outliner ones', async ({ page }) => {
        await boot(page, plan());
        await toGantt(page);
        await page.locator('.outliner-gantt-row[data-gantt-id="c"] .outliner-gantt-cell-start').click();
        await page.keyboard.press('Meta+Shift+Slash');
        const hud = page.locator('#fractal-shortcut-hud');
        await expect(hud).toHaveCount(1);
        const text = (await hud.textContent()) || '';
        expect(text).toContain(JA.shortcutHudTitleGantt);
        expect(text).toContain('Rename the selected task');
        expect(text).toContain('Remove the selected dependency arrow');
        expect(text).not.toContain('New sibling node');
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
        await toGantt(page);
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
        await toGantt(page);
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
        await toGantt(page);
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
    test('GT-AC-3 a dependency made unusable afterwards (Tab puts the successor under its predecessor) is drawn as unused and not used: ±1 day moves exactly 1 day; it can be removed', async ({ page }) => {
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
        await toGantt(page);
        await link(page, 'a', 'r');
        expect(await depsOf(page, 'r')).toEqual(['a']);
        // Outliner Mode で Review design に Tab（Design の子になる）
        await page.evaluate(() => (window as any).Outliner.setViewMode('outliner'));
        await page.locator('.outliner-node[data-id="r"] .outliner-text').click();
        await page.keyboard.press('Tab');
        expect((await saved(page)).nodes.r.parentId).toBe('a');
        await toGantt(page);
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
        await toGantt(page);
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

    test('GT-AC-3 linking to a parent bar moves its dated children; the parent\'s own (hidden) dates stay as they are', async ({ page }) => {
        await boot(page, plan({ dates: { p: ['2026-11-01', '2026-11-02'] } }));
        await toGantt(page);
        await link(page, 'c', 'p');   // c 12/15–17 → p（a 12/07–09 + b 12/10–14）は 12/18 から
        expect(await depsOf(page, 'p')).toEqual(['c']);
        expect(await datesOf(page, 'a')).toEqual(['2026-12-18', '2026-12-20']);
        expect(await datesOf(page, 'b')).toEqual(['2026-12-21', '2026-12-25']);
        expect(await datesOf(page, 'p')).toEqual(['2026-11-01', '2026-11-02']);
        await expect(barOf(page, 'p')).toHaveAttribute('data-start', '2026-12-18');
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
        await toGantt(page);
        await expect(arrow(page, b3.id, 'c')).toHaveCount(1);
        await expect(arrow(page, b3.id, c2.id)).toHaveCount(1);
        await expect(arrow(page, c2.id, d2.id)).toHaveCount(1);
    });

    test('GT-AC-3 adding and removing a dependency keeps the other elements of node.gantt.deps (a next version\'s objects, ids of nodes not in this file); an unknown scale is drawn as day and kept', async ({ page }) => {
        const future = { id: 'b', type: 'start-to-start', lagDays: 2 };
        const data: any = { ...plan({ deps: { d: [future, 'gone'] } }), gantt: { scale: 'quarter' } };
        await boot(page, data);
        await toGantt(page);
        await expect(page.locator('.outliner-gantt')).toHaveAttribute('data-scale', 'day');
        await link(page, 'c', 'd');
        expect(await depsOf(page, 'd')).toEqual([future, 'gone', 'c']);
        await clickArrow(page, 'c', 'd');
        await page.keyboard.press('Delete');
        expect(await depsOf(page, 'd')).toEqual([future, 'gone']);
        expect((await saved(page)).gantt.scale).toBe('quarter');
    });
});

test('GT-AC-2 Notes: md → back to the same Gantt .out keeps its scroll, and a Gantt .out first opened from md starts at today and fills the width (the outliner draws it before the md dispatcher shows it — the order of the real webview)', async ({ page }) => {
    await page.clock.setFixedTime(TODAY);
    await page.goto('/standalone-notes.html');
    await page.waitForFunction(() => (window as any).__testApi?.ready, undefined, { timeout: 8000 });
    const ganttOut = { ...plan(), viewMode: 'gantt' };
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
    await expect.poll(() => page.evaluate(() => {
        const c = document.querySelector('.outliner-gantt-canvas') as HTMLElement;
        const b = document.querySelector('.outliner-gantt-body') as HTMLElement;
        return c.offsetWidth >= b.clientWidth;
    })).toBe(true);
    expect(await page.evaluate(() => (window as any).OutlinerGantt._hasDocumentListeners())).toBe(false);   // 見えるのを待つ observer も外れた
});
