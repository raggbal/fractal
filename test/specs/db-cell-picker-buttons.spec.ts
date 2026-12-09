/**
 * spec 20261207-1300-db-cell-picker-buttons — データベースモード（table）: 選択モードでも日付・日時・マルチセレクトのボタンを出す
 * D1 選択モードのアクティブなセル（1 つ）に、Date / Date & Time はカレンダー・時刻のボタン、マルチセレクトは ▾ を右端に出す。
 *    押すと編集モードを経ずに選べ、選んだ値を保存して選択モードに戻る
 * D2 マルチセレクトの ▾ は何も入力していなくても全部の候補を出す（入力すると今までどおり絞る）。編集モードでも同じボタン
 * 踏まえる: L-20261106-native-date-input（隠した native の picker を利用者が直接押す・showPicker() は使わない・選んだ時点で保存・
 *          native の途中の値に頼らない）/ 20261106-1700 D1（既定はセル選択モード）/ L-20261109-view-mode-residue-on-switch
 * native の picker は本物を開く（headless の Chromium でも開く: :open が true になり、picker の中の ←→↑↓ / Enter で選べる）。
 * showPicker() は VS Code の webview（cross-origin の iframe）と同じく SecurityError にして、呼ばれた回数を数える。
 */
import { test, expect, Page } from '@playwright/test';

test.use({ locale: 'ja-JP' });

const DATA = {
    version: 1, title: 'db', rootIds: ['n1', 'n2', 'n3'],
    columns: [
        { id: 'col_outliner', type: 'outliner', name: 'Outline', width: 180 },
        { id: 'c_txt', type: 'text', name: 'Text', width: 110 },
        { id: 'c_date', type: 'date', name: 'Date', width: 150 },
        { id: 'c_dt', type: 'datetime', name: 'Date & Time', width: 220 },
        {
            id: 'c_tag', type: 'multiselect', name: 'Tags', width: 240, options: [
                { id: 'o_red', label: '#red', color: 'red' },
                { id: 'o_blue', label: '#blue', color: 'blue' },
                { id: 'o_green', label: '#green', color: 'green' },
            ],
        },
        { id: 'c_none', type: 'multiselect', name: 'Fresh', width: 170, options: [] },
    ],
    nodes: {
        n1: { id: 'n1', parentId: null, children: [], text: 'row1', columnValues: { c_txt: 'a', c_date: '2026-01-01', c_dt: '2026-01-01T09:30', c_tag: ['o_red'], c_none: [] } },
        n2: { id: 'n2', parentId: null, children: [], text: 'row2', columnValues: { c_txt: 'b', c_date: '', c_dt: '', c_tag: [], c_none: [] } },
        n3: { id: 'n3', parentId: null, children: [], text: 'row3', columnValues: { c_txt: 'c', c_date: '2026-03-03', c_dt: '', c_tag: ['o_blue'], c_none: [] } },
    },
};

async function boot(page: Page) {
    await page.goto('/standalone-outliner.html');
    await page.waitForFunction(() => (window as any).__testApi?.ready);
    await page.evaluate((d) => {
        (window as any).__showPickerCalls = 0;
        (HTMLInputElement.prototype as any).showPicker = function () {
            (window as any).__showPickerCalls++;
            throw new DOMException('cross-origin', 'SecurityError');
        };
        (window as any).__testApi.initOutliner(JSON.parse(JSON.stringify(d)));
        (window as any).Outliner.setViewMode('table');
    }, DATA);
    await page.waitForTimeout(250); // 初期化の「最初のノードに focus」（100ms 後）が済んでから触る
}

type Kind = 'outline' | 'text' | 'date' | 'dt' | 'tag' | 'none';
const COL: Record<string, string> = { text: 'c_txt', date: 'c_date', dt: 'c_dt', tag: 'c_tag', none: 'c_none' };
const CLS: Record<string, string> = { text: 'outliner-cell-text', date: 'outliner-cell-date', dt: 'outliner-cell-date', tag: 'outliner-cell-multiselect', none: 'outliner-cell-multiselect' };
function cell(kind: Kind, id: string) {
    if (kind === 'outline') return `.outliner-tree > .outliner-node[data-id="${id}"]`;
    return `.outliner-tree > .${CLS[kind]}[data-node-id="${id}"][data-col-id="${COL[kind]}"]`;
}
const pickerOf = (kind: 'date' | 'dt', id: string, which: 'date' | 'time') => `${cell(kind, id)} .outliner-cell-date-picker--${which}`;
const optsBtnOf = (kind: 'tag' | 'none', id: string) => `${cell(kind, id)} .outliner-cell-multiselect-btn`;

/** いまのモード: select = 受け口に focus + 枠が 1 つ / edit = セルの中に focus / none */
async function where(page: Page) {
    return page.evaluate(() => {
        const tree = document.querySelector('.outliner-tree') as HTMLElement;
        const ae = document.activeElement as HTMLElement | null;
        const desc = (c: HTMLElement) => {
            if (c.classList.contains('outliner-node')) return { kind: 'outline', id: c.dataset.id };
            const col = c.dataset.colId!;
            const kind = ({ c_txt: 'text', c_date: 'date', c_dt: 'dt', c_tag: 'tag', c_none: 'none' } as Record<string, string>)[col];
            return { kind, id: c.dataset.nodeId };
        };
        const framed = Array.from(tree.querySelectorAll(':scope > .is-cell-selected')) as HTMLElement[];
        if (ae && ae.classList.contains('outliner-table-sel-proxy')) {
            return framed.length === 1 ? { mode: 'select', ...desc(framed[0]) } : { mode: 'select?', framed: framed.length };
        }
        if (ae && tree.contains(ae)) {
            let c: HTMLElement | null = ae;
            while (c && c.parentElement !== tree) c = c.parentElement;
            return { mode: 'edit', ...desc(c!), tag: ae.tagName, framed: framed.length };
        }
        return { mode: 'none', tag: ae ? ae.tagName : null, framed: framed.length };
    });
}

/** 文書の中の右端のボタン（カレンダー = date / 時刻 = time / ▾ = opts）を「行/列:種類」で。表の外にあれば outside: を付ける */
async function tools(page: Page) {
    return page.evaluate(() => {
        const tree = document.querySelector('.outliner-tree')!;
        return Array.from(document.querySelectorAll('.outliner-cell-date-picker, .outliner-cell-multiselect-btn')).map((b) => {
            const kind = b.classList.contains('outliner-cell-multiselect-btn') ? 'opts'
                : b.classList.contains('outliner-cell-date-picker--time') ? 'time' : 'date';
            let c = b as HTMLElement;
            while (c.parentElement && c.parentElement !== tree) c = c.parentElement;
            return c.parentElement === tree ? `${c.dataset.nodeId}/${c.dataset.colId}:${kind}` : `outside:${kind}`;
        });
    });
}

/** ボタンがセルの右端にあるか: gap = セルの右端 − ボタンの右端（セルの余白だけ）/ after = 中身（表示・chip・入力欄）より右 */
async function edge(page: Page, cellSel: string, btnSel: string) {
    return page.evaluate(({ cellSel, btnSel }) => {
        const c = document.querySelector(cellSel) as HTMLElement;
        const b = document.querySelector(btnSel) as HTMLElement;
        const cr = c.getBoundingClientRect();
        const br = b.getBoundingClientRect();
        const content = Array.from(c.querySelectorAll('.outliner-cell-date-display, .outliner-chip, .outliner-multiselect-input')) as HTMLElement[];
        const contentRight = content.reduce((m, e) => Math.max(m, e.getBoundingClientRect().right), cr.left);
        return { gap: Math.round(cr.right - br.right), after: br.left >= contentRight - 0.5, rightHalf: br.left > cr.left + cr.width / 2 };
    }, { cellSel, btnSel });
}

/** 編集モード（入力欄・is-editing）が一度でも出たか・受け口以外へ focus が移ったかを記録する */
async function watchEditing(page: Page) {
    await page.evaluate(() => {
        const w = window as any;
        w.__dbpSeen = { editing: false, focusIn: [] as string[] };
        const tree = document.querySelector('.outliner-tree')!;
        if (w.__dbpObs) w.__dbpObs.disconnect();
        w.__dbpObs = new MutationObserver(() => {
            if (tree.querySelector('.outliner-cell-date-input, .outliner-multiselect-input, .is-editing')) w.__dbpSeen.editing = true;
        });
        w.__dbpObs.observe(tree, { subtree: true, childList: true, attributes: true, attributeFilter: ['class'] });
        if (!w.__dbpFocusHooked) {
            w.__dbpFocusHooked = true;
            document.addEventListener('focusin', (e) => {
                const t = e.target as HTMLElement;
                if (!t.classList.contains('outliner-table-sel-proxy')) w.__dbpSeen.focusIn.push(`${t.tagName}.${t.className}`);
            }, true);
        }
    });
}
const seen = (page: Page) => page.evaluate(() => (window as any).__dbpSeen);

const val = (page: Page, id: string, col: string) => page.evaluate(({ id, col }) => {
    const v = (window as any).__testApi.getModel().getNode(id).columnValues?.[col];
    return v === undefined || v === null ? '' : JSON.parse(JSON.stringify(v));
}, { id, col });
/** host へ送った最後の保存（syncData）の値 */
const lastSynced = (page: Page, id: string, col: string) => page.evaluate(({ id, col }) => {
    const ms = (window as any).__testApi.messages.filter((m: any) => m.type === 'syncData');
    if (!ms.length) return null;
    const d = JSON.parse(ms[ms.length - 1].content);
    return d.nodes?.[id]?.columnValues?.[col] ?? null;
}, { id, col });
const proxyText = (page: Page) => page.evaluate(() => (document.querySelector('.outliner-table-sel-proxy') as HTMLElement).textContent);
const isOpen = (page: Page, sel: string) => page.locator(sel).evaluate((el) => (el as HTMLInputElement).matches(':open'));
const showPickerCalls = (page: Page) => page.evaluate(() => (window as any).__showPickerCalls);
const dropdownVisible = (page: Page) => page.evaluate(() => {
    const d = document.querySelector('.outliner-multiselect-dropdown') as HTMLElement | null;
    return !!d && d.style.display !== 'none' && d.getBoundingClientRect().height > 0;
});
const listLabels = (page: Page, withCreate = false) => page.locator(
    '.outliner-multiselect-dropdown .outliner-multiselect-item .outliner-chip' + (withCreate ? ', .outliner-multiselect-dropdown .outliner-multiselect-create' : ''),
).allTextContents();
const today = (page: Page) => page.evaluate(() => {
    const d = new Date();
    const p = (n: number) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
});

/** 本物の picker を開く（ボタンをマウスで押す）。開いたら picker の中のキーで選ぶ */
async function openPicker(page: Page, btnSel: string) {
    await page.locator(btnSel).click();
    await expect.poll(() => isOpen(page, btnSel + ' input'), { message: 'native の picker が開く' }).toBe(true);
    await page.waitForTimeout(200); // picker の中身（カレンダー・時刻の列）が出来てからキーを送る
}

test('DBP-AC-1a Date: 選択モードのアクティブなセルの右端にカレンダーのボタン。押すと編集モードを経ずに native の picker が開き、選ぶと保存して選択モードのまま', async ({ page }) => {
    await boot(page);
    expect(await tools(page), '選んでいない間はどこにも出さない').toEqual([]);
    await page.locator(cell('date', 'n1')).click();
    expect(await where(page)).toEqual({ mode: 'select', kind: 'date', id: 'n1' });
    expect(await tools(page), 'アクティブなセル 1 つだけ').toEqual(['n1/c_date:date']);
    const e1 = await edge(page, cell('date', 'n1'), pickerOf('date', 'n1', 'date'));
    expect(e1.gap, 'セルの右端（余白だけ）').toBeLessThanOrEqual(10);
    expect(e1.after && e1.rightHalf, '表示の右').toBe(true);
    await expect(page.locator('.outliner-cell-date-input')).toHaveCount(0);
    await expect(page.locator(pickerOf('date', 'n1', 'date') + ' input')).toHaveAttribute('title', 'Pick a date');
    // ボタンの真ん中を押すと native の date（picker の印）に当たる = 利用者が直接押す形（showPicker() は使わない）
    const hit = await page.evaluate((sel) => {
        const w = document.querySelector(sel) as HTMLElement;
        const r = w.getBoundingClientRect();
        return document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2) === w.querySelector('input');
    }, pickerOf('date', 'n1', 'date'));
    expect(hit).toBe(true);

    await watchEditing(page);
    await openPicker(page, pickerOf('date', 'n1', 'date'));
    expect(await where(page), 'picker が開いても選択モードのまま').toEqual({ mode: 'select', kind: 'date', id: 'n1' });
    // picker は今の値（2026-01-01）から始まる → 1 日進めて（下見。まだ保存しない）Enter で確定
    await page.keyboard.press('ArrowRight');
    await page.waitForTimeout(100);
    expect(await val(page, 'n1', 'c_date'), 'picker の中の ← → は下見（保存しない）').toBe('2026-01-01');
    await page.keyboard.press('Enter');
    await expect.poll(() => val(page, 'n1', 'c_date')).toBe('2026-01-02');
    await expect(page.locator(cell('date', 'n1') + ' .outliner-cell-date-display')).toHaveText('2026-01-02');
    await expect.poll(() => isOpen(page, pickerOf('date', 'n1', 'date') + ' input'), { message: 'picker は閉じる' }).toBe(false);
    expect(await where(page), '選んだあとも選択モード').toEqual({ mode: 'select', kind: 'date', id: 'n1' });
    expect(await proxyText(page), '受け口の中身（Cmd+C で写る文字）も新しい値').toBe('2026-01-02');
    expect(await seen(page), '入力欄（編集モード）は一度も出ず、focus は受け口から動かない').toEqual({ editing: false, focusIn: [] });
    expect(await tools(page)).toEqual(['n1/c_date:date']);
    // 選択モードのキーはそのまま効く（↓ で下のセルへ。ボタンも付いていく）
    await page.keyboard.press('ArrowDown');
    expect(await where(page)).toEqual({ mode: 'select', kind: 'date', id: 'n2' });
    expect(await tools(page)).toEqual(['n2/c_date:date']);
    await expect.poll(() => lastSynced(page, 'n1', 'c_date'), { timeout: 4000, message: 'host へ保存' }).toBe('2026-01-02');
    // picker を開いたままほかのセルを押す: picker は閉じ（外を押す = その日で確定 — native のまま）、押したセルが選ばれる（戻らない）
    await page.locator(cell('date', 'n3')).click();
    await openPicker(page, pickerOf('date', 'n3', 'date'));
    await page.keyboard.press('ArrowRight');
    await page.waitForTimeout(100);
    await page.locator(cell('dt', 'n1')).click();
    await page.waitForTimeout(150);
    expect(await where(page), '押したセルが選ばれたまま').toEqual({ mode: 'select', kind: 'dt', id: 'n1' });
    expect(await tools(page)).toEqual(['n1/c_dt:date', 'n1/c_dt:time']);
    expect(await val(page, 'n3', 'c_date')).toBe('2026-03-04');
    await expect(page.locator(cell('date', 'n3') + ' .outliner-cell-date-display')).toHaveText('2026-03-04');
    expect(await showPickerCalls(page), 'showPicker() は呼ばない').toBe(0);
});

test('DBP-AC-1b Date & Time: カレンダーと時刻の 2 つ。時刻を選ぶと日付はそのまま・日付を選ぶと時刻はそのまま。空のセルは今日の 00:00', async ({ page }) => {
    await boot(page);
    await page.locator(cell('dt', 'n1')).click();
    expect(await tools(page)).toEqual(['n1/c_dt:date', 'n1/c_dt:time']);
    const e1 = await edge(page, cell('dt', 'n1'), pickerOf('dt', 'n1', 'time'));
    expect(e1.gap).toBeLessThanOrEqual(10);
    expect(e1.after && e1.rightHalf).toBe(true);
    await expect(page.locator(pickerOf('dt', 'n1', 'time') + ' input')).toHaveAttribute('title', 'Pick a time');
    await watchEditing(page);
    // 時刻: 09:30 から ↓ で 1 時間進める
    await openPicker(page, pickerOf('dt', 'n1', 'time'));
    expect(await where(page)).toEqual({ mode: 'select', kind: 'dt', id: 'n1' });
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Enter');
    await expect.poll(() => val(page, 'n1', 'c_dt')).toBe('2026-01-01T10:30');
    // 日付: 1 日進める（時刻はそのまま）
    await openPicker(page, pickerOf('dt', 'n1', 'date'));
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('Enter');
    await expect.poll(() => val(page, 'n1', 'c_dt')).toBe('2026-01-02T10:30');
    await expect(page.locator(cell('dt', 'n1') + ' .outliner-cell-date-display')).toHaveText('2026-01-02 10:30');
    expect(await where(page)).toEqual({ mode: 'select', kind: 'dt', id: 'n1' });
    expect(await proxyText(page)).toBe('2026-01-02 10:30');
    expect(await seen(page)).toEqual({ editing: false, focusIn: [] });
    // 空の Date & Time: カレンダーは今日から始まる → Enter で今日の 00:00（日付だけでも消えない）
    await page.locator(cell('dt', 'n2')).click();
    expect(await tools(page)).toEqual(['n2/c_dt:date', 'n2/c_dt:time']);
    await openPicker(page, pickerOf('dt', 'n2', 'date'));
    await page.keyboard.press('Enter');
    await expect.poll(() => val(page, 'n2', 'c_dt')).toBe((await today(page)) + 'T00:00');
    expect(await where(page)).toEqual({ mode: 'select', kind: 'dt', id: 'n2' });
    expect(await seen(page)).toEqual({ editing: false, focusIn: [] });
    expect(await showPickerCalls(page)).toBe(0);
});

test('DBP-AC-1c ボタンはアクティブなセル 1 つだけ。セルを移る・編集モードと行き来する・表の外へ出る・表示を替えると残らない', async ({ page }) => {
    await boot(page);
    await page.locator(cell('date', 'n1')).click();
    const steps: [string, string[]][] = [
        ['ArrowRight', ['n1/c_dt:date', 'n1/c_dt:time']],
        ['ArrowRight', ['n1/c_tag:opts']],
        ['ArrowDown', ['n2/c_tag:opts']],
        ['ArrowRight', ['n2/c_none:opts']],
        ['ArrowLeft', ['n2/c_tag:opts']],
        ['ArrowLeft', ['n2/c_dt:date', 'n2/c_dt:time']],
        ['ArrowLeft', ['n2/c_date:date']],
        ['ArrowLeft', []], // 文字のセル
        ['ArrowLeft', []], // outline の列
    ];
    for (const [key, exp] of steps) {
        await page.keyboard.press(key);
        expect(await tools(page), key).toEqual(exp);
    }
    // Date: 編集モードは入力欄の横のボタンだけ（選択モードのボタンと重ならない）→ Esc で選択モードのボタンに戻る
    await page.locator(cell('date', 'n1')).click();
    await page.keyboard.press('Enter');
    expect(await where(page)).toMatchObject({ mode: 'edit', kind: 'date', id: 'n1', tag: 'INPUT' });
    expect(await tools(page)).toEqual(['n1/c_date:date']);
    await expect(page.locator(cell('date', 'n1') + ' .outliner-cell-date-input')).toHaveCount(1);
    await page.keyboard.press('Escape');
    expect(await where(page)).toEqual({ mode: 'select', kind: 'date', id: 'n1' });
    expect(await tools(page)).toEqual(['n1/c_date:date']);
    await expect(page.locator('.outliner-cell-date-input')).toHaveCount(0);
    // Date & Time: 編集のまま ↓ で移る（20261106-1700 D9）→ 移った先も入力欄の横の 2 つだけ
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('Enter');
    expect(await tools(page)).toEqual(['n1/c_dt:date', 'n1/c_dt:time']);
    await page.keyboard.press('ArrowDown');
    expect(await where(page)).toMatchObject({ mode: 'edit', kind: 'dt', id: 'n2', tag: 'INPUT' });
    expect(await tools(page)).toEqual(['n2/c_dt:date', 'n2/c_dt:time']);
    await page.keyboard.press('Escape');
    expect(await where(page)).toEqual({ mode: 'select', kind: 'dt', id: 'n2' });
    expect(await tools(page)).toEqual(['n2/c_dt:date', 'n2/c_dt:time']);
    // 選択肢: 編集モードでも ▾ は 1 つ（入力欄の後ろ = 右端）
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('Enter');
    expect(await where(page)).toMatchObject({ mode: 'edit', kind: 'tag', id: 'n2', tag: 'INPUT' });
    expect(await tools(page)).toEqual(['n2/c_tag:opts']);
    expect(await page.locator(cell('tag', 'n2')).evaluate((c) => (c.lastElementChild as HTMLElement).className)).toBe('outliner-cell-multiselect-btn');
    await page.keyboard.press('Escape');
    expect(await where(page)).toEqual({ mode: 'select', kind: 'tag', id: 'n2' });
    expect(await tools(page)).toEqual(['n2/c_tag:opts']);
    // 表の外（検索欄）へ: 選択モードが終わり、ボタンも消える
    await page.locator('.outliner-search-input').click();
    expect(await tools(page)).toEqual([]);
    await expect(page.locator('.is-cell-selected')).toHaveCount(0);
    // ▾ の一覧を開いたまま Outliner / Mindmap へ替える: 一覧もボタンも残らない（table 以外では出さない）
    await page.locator(cell('tag', 'n1')).click();
    await page.locator(optsBtnOf('tag', 'n1')).click();
    expect(await dropdownVisible(page)).toBe(true);
    await page.evaluate(() => (window as any).Outliner.setViewMode('outliner'));
    await expect(page.locator('.outliner-multiselect-dropdown')).toHaveCount(0);
    expect(await tools(page)).toEqual([]);
    await page.evaluate(() => (window as any).Outliner.setViewMode('mindmap'));
    expect(await tools(page)).toEqual([]);
    await page.evaluate(() => (window as any).Outliner.setViewMode('table'));
    expect(await where(page), 'table に戻ると outline の列を選ぶ（20261106-1700 D11）').toMatchObject({ mode: 'select', kind: 'outline' });
    expect(await tools(page)).toEqual([]);
    // 編集モードの ▾ で一覧を出したまま webview が focus を失い（一覧は閉じない — 戻れば続けられる。今どおり）、そのあと
    // ファイルが切り替わる（updateData = setViewMode を通らない）: 一覧もボタンも残らない
    await page.locator(cell('tag', 'n3')).dblclick();
    await page.locator(optsBtnOf('tag', 'n3')).click();
    expect(await dropdownVisible(page)).toBe(true);
    await page.evaluate(() => { (document as any).hasFocus = () => false; (document.activeElement as HTMLElement).blur(); });
    await page.waitForTimeout(50);
    expect(await dropdownVisible(page), 'focus を失っただけでは閉じない').toBe(true);
    await page.evaluate(() => (window as any).__hostMessageHandler({
        type: 'updateData', fileChangeId: 'dbp-1', outFileKey: 'other.out',
        data: {
            version: 1, title: 'other', rootIds: ['x1'],
            nodes: { x1: { id: 'x1', parentId: null, children: [], text: 'x', tags: [], isPage: false, pageId: null, collapsed: false, checked: null, subtext: '', images: [], filePath: null } },
        },
    }));
    await page.evaluate(() => { delete (document as any).hasFocus; });
    await expect(page.locator('.outliner-tree')).toHaveAttribute('data-view-mode', 'outliner');
    await expect(page.locator('.outliner-multiselect-dropdown')).toHaveCount(0);
    expect(await tools(page)).toEqual([]);
    await expect(page.locator('.is-cell-selected')).toHaveCount(0);
});

test('DBP-AC-1d 選択肢: 選択モードの ▾ を押すと入力が無くても全部の候補。選ぶと保存して選択モードのまま（入力欄を出さない）。↑↓ / Enter / Esc でも', async ({ page }) => {
    await boot(page);
    await page.locator(cell('tag', 'n2')).click();
    expect(await tools(page)).toEqual(['n2/c_tag:opts']);
    const e1 = await edge(page, cell('tag', 'n2'), optsBtnOf('tag', 'n2'));
    expect(e1.gap, 'セルの右端').toBeLessThanOrEqual(10);
    expect(e1.rightHalf).toBe(true);
    const btn = page.locator(optsBtnOf('tag', 'n2'));
    await expect(btn).toHaveAttribute('title', 'Show all options');
    await expect(btn).toHaveAttribute('aria-expanded', 'false');
    await watchEditing(page);
    await btn.click();
    expect(await dropdownVisible(page)).toBe(true);
    expect(await listLabels(page, true), '何も打たなくても全部の候補（作る項目は出さない）').toEqual(['#red', '#blue', '#green']);
    await expect(btn).toHaveAttribute('aria-expanded', 'true');
    expect(await where(page), '一覧を出しても選択モードのまま').toEqual({ mode: 'select', kind: 'tag', id: 'n2' });
    await expect(page.locator('.outliner-multiselect-input')).toHaveCount(0);
    // マウスで選ぶ → 保存して閉じる（選択モードのまま）
    await page.locator('.outliner-multiselect-dropdown .outliner-multiselect-item', { hasText: '#blue' }).click();
    expect(await val(page, 'n2', 'c_tag')).toEqual(['o_blue']);
    expect(await dropdownVisible(page)).toBe(false);
    await expect(btn).toHaveAttribute('aria-expanded', 'false');
    expect(await where(page)).toEqual({ mode: 'select', kind: 'tag', id: 'n2' });
    await expect(page.locator(cell('tag', 'n2') + ' .outliner-chip')).toHaveText(['#blue×']);
    expect(await proxyText(page), '受け口の中身も新しい値').toBe('#blue');
    expect(await tools(page), '▾ は chip の後ろ（右端）のまま').toEqual(['n2/c_tag:opts']);
    expect((await edge(page, cell('tag', 'n2'), optsBtnOf('tag', 'n2'))).after).toBe(true);
    // キー: ▾ → ↓↓↓ → Enter（#green を足す）。一覧の ↑↓ ではセルを移らない
    await btn.click();
    for (let i = 0; i < 3; i++) await page.keyboard.press('ArrowDown');
    await expect(page.locator('.outliner-multiselect-dropdown .is-highlighted .outliner-chip')).toHaveText('#green');
    expect(await where(page)).toEqual({ mode: 'select', kind: 'tag', id: 'n2' });
    await page.keyboard.press('Enter');
    expect(await val(page, 'n2', 'c_tag')).toEqual(['o_blue', 'o_green']);
    expect(await dropdownVisible(page)).toBe(false);
    expect(await where(page)).toEqual({ mode: 'select', kind: 'tag', id: 'n2' });
    // Esc は一覧を閉じるだけ（値も選択も変えない）。▾ をもう一度押しても閉じる
    await btn.click();
    await page.keyboard.press('Escape');
    expect(await dropdownVisible(page)).toBe(false);
    expect(await where(page)).toEqual({ mode: 'select', kind: 'tag', id: 'n2' });
    await btn.click();
    expect(await dropdownVisible(page)).toBe(true);
    await btn.click();
    expect(await dropdownVisible(page)).toBe(false);
    expect(await val(page, 'n2', 'c_tag')).toEqual(['o_blue', 'o_green']);
    // ほかのキーは一覧を閉じて今どおり（← = 隣のセルへ。ボタンも付いていく）
    await btn.click();
    await page.keyboard.press('ArrowLeft');
    expect(await dropdownVisible(page)).toBe(false);
    expect(await where(page)).toEqual({ mode: 'select', kind: 'dt', id: 'n2' });
    expect(await tools(page)).toEqual(['n2/c_dt:date', 'n2/c_dt:time']);
    expect(await seen(page), '入力欄（編集モード）は一度も出ず、focus は受け口から動かない').toEqual({ editing: false, focusIn: [] });
    await expect.poll(() => lastSynced(page, 'n2', 'c_tag'), { timeout: 4000, message: 'host へ保存' }).toEqual(['o_blue', 'o_green']);
});

test('DBP-AC-1e 選択肢の編集モードでも同じ ▾: 入力欄のまま全部の候補を出す / もう一度で隠す。選択肢がまだ無い列は「まだありません」', async ({ page }) => {
    await boot(page);
    await page.locator(cell('tag', 'n1')).dblclick();
    const input = page.locator(cell('tag', 'n1') + ' input.outliner-multiselect-input');
    await expect(input).toBeFocused();
    expect(await dropdownVisible(page), '▾ を押すまでは今どおり（打つまで出さない）').toBe(false);
    expect(await tools(page)).toEqual(['n1/c_tag:opts']);
    const e1 = await edge(page, cell('tag', 'n1'), optsBtnOf('tag', 'n1'));
    expect(e1.gap).toBeLessThanOrEqual(10);
    expect(e1.after, '入力欄の後ろ').toBe(true);
    const btn = page.locator(optsBtnOf('tag', 'n1'));
    await btn.click();
    expect(await dropdownVisible(page)).toBe(true);
    expect(await listLabels(page, true)).toEqual(['#red', '#blue', '#green']);
    await expect(input, '編集モードのまま（入力欄に focus）').toBeFocused();
    expect(await page.locator('.outliner-multiselect-dropdown .outliner-multiselect-item[data-checked="true"] .outliner-chip').allTextContents()).toEqual(['#red']);
    // マウスで付け外し（編集は続く・一覧も出たまま）
    await page.locator('.outliner-multiselect-dropdown .outliner-multiselect-item', { hasText: '#green' }).click();
    expect(await val(page, 'n1', 'c_tag')).toEqual(['o_red', 'o_green']);
    expect(await dropdownVisible(page)).toBe(true);
    await expect(input).toBeFocused();
    // 一覧の ↑↓ / Enter（今どおり: 付け外しして選択モードへ）
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Enter');
    expect(await val(page, 'n1', 'c_tag')).toEqual(['o_green']);
    expect(await where(page)).toEqual({ mode: 'select', kind: 'tag', id: 'n1' });
    // もう一度 ▾ で隠す（編集モードのまま）
    await page.keyboard.press('Enter');
    await btn.click();
    expect(await dropdownVisible(page)).toBe(true);
    await btn.click();
    expect(await dropdownVisible(page)).toBe(false);
    await expect(input).toBeFocused();
    await page.keyboard.press('Escape');
    expect(await where(page)).toEqual({ mode: 'select', kind: 'tag', id: 'n1' });
    // 選択肢がまだ無い列: ▾ は空の箱でなく「まだありません」。打つと今までどおり作れる
    await page.locator(cell('none', 'n1')).click();
    await page.locator(optsBtnOf('none', 'n1')).click();
    expect(await dropdownVisible(page)).toBe(true);
    await expect(page.locator('.outliner-multiselect-dropdown .outliner-multiselect-empty')).toHaveText('No options yet — type to add one');
    await page.keyboard.type('x');
    await expect(page.locator(cell('none', 'n1') + ' input.outliner-multiselect-input')).toHaveValue('x');
    expect(await listLabels(page, true)).toEqual(['+ Create #x']);
    await expect(page.locator('.outliner-multiselect-empty')).toHaveCount(0);
});

test('DBP-AC-2a 選択肢: ▾ で全部の候補を出したあとも、打つと今までどおり絞られ、選んだ値が保存される', async ({ page }) => {
    await boot(page);
    // 選択モードの ▾ → 文字を打つ = 編集を始めて絞る（20261106-1700 D4 のまま）
    await page.locator(cell('tag', 'n2')).click();
    await page.locator(optsBtnOf('tag', 'n2')).click();
    expect(await listLabels(page)).toEqual(['#red', '#blue', '#green']);
    await page.keyboard.type('r');
    const in2 = page.locator(cell('tag', 'n2') + ' input.outliner-multiselect-input');
    await expect(in2).toBeFocused();
    await expect(in2).toHaveValue('r');
    expect(await listLabels(page, true)).toEqual(['#red', '#green', '+ Create #r']);
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Enter');
    expect(await val(page, 'n2', 'c_tag')).toEqual(['o_red']);
    expect(await where(page)).toEqual({ mode: 'select', kind: 'tag', id: 'n2' });
    expect(await tools(page)).toEqual(['n2/c_tag:opts']);
    // 編集モードの ▾ のあとに打っても絞られる
    await page.locator(cell('tag', 'n3')).dblclick();
    await page.locator(optsBtnOf('tag', 'n3')).click();
    await page.keyboard.type('gr');
    expect(await listLabels(page, true)).toEqual(['#green', '+ Create #gr']);
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Enter');
    expect(await val(page, 'n3', 'c_tag')).toEqual(['o_blue', 'o_green']);
    expect(await where(page)).toEqual({ mode: 'select', kind: 'tag', id: 'n3' });
    // ▾ を押していない編集モードは今どおり: 打った文字を消すと一覧も消える（20261106-1700 D10）
    await page.keyboard.press('Enter');
    await page.keyboard.type('b');
    expect(await listLabels(page, true)).toEqual(['#blue', '+ Create #b']);
    await page.keyboard.press('Backspace');
    expect(await dropdownVisible(page)).toBe(false);
    // ▾ を押したあとは、消しても全部の候補が出たまま
    await page.locator(optsBtnOf('tag', 'n3')).click();
    await page.keyboard.type('b');
    expect(await listLabels(page, true)).toEqual(['#blue', '+ Create #b']);
    await page.keyboard.press('Backspace');
    expect(await listLabels(page, true)).toEqual(['#red', '#blue', '#green']);
    // 打って作る（今どおり）
    await page.keyboard.type('new');
    await page.locator('.outliner-multiselect-dropdown .outliner-multiselect-create').click();
    expect((await val(page, 'n3', 'c_tag')).length).toBe(3);
    await expect(page.locator(cell('tag', 'n3') + ' .outliner-chip').last()).toHaveText('#new×');
    await page.keyboard.press('Escape');
    expect(await where(page)).toEqual({ mode: 'select', kind: 'tag', id: 'n3' });
    await expect.poll(() => lastSynced(page, 'n2', 'c_tag'), { timeout: 4000, message: 'host へ保存' }).toEqual(['o_red']);
    expect(((await lastSynced(page, 'n3', 'c_tag')) as string[]).slice(0, 2)).toEqual(['o_blue', 'o_green']);
});

test('DBP-AC-2b 日付: 選択モードのボタンでも native の途中の値・欄で打てない値は保存しない。数字は自前の欄で区切り・検証する', async ({ page }) => {
    await boot(page);
    await page.locator(cell('dt', 'n1')).click();
    const natDate = page.locator(pickerOf('dt', 'n1', 'date') + ' input');
    const natTime = page.locator(pickerOf('dt', 'n1', 'time') + ' input');
    const fire = (el: HTMLInputElement, v: string) => { el.value = v; el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); };
    // datetime-local の途中（日付だけ・時刻だけ）と同じ空の値が来ても消さない
    await natDate.evaluate(fire, '');
    await natTime.evaluate(fire, '');
    await page.waitForTimeout(50);
    expect(await val(page, 'n1', 'c_dt')).toBe('2026-01-01T09:30');
    // 欄では打てない値（年 6 桁）は native が持っていても保存しない（自前の欄と同じ検証）
    await natDate.evaluate(fire, '275760-01-01');
    expect(await natDate.evaluate((el: HTMLInputElement) => el.value), 'native の date は 6 桁の年を持てる').toBe('275760-01-01');
    await page.waitForTimeout(50);
    expect(await val(page, 'n1', 'c_dt')).toBe('2026-01-01T09:30');
    await expect(page.locator(cell('dt', 'n1') + ' .outliner-cell-date-display')).toHaveText('2026-01-01 09:30');
    expect(await where(page)).toEqual({ mode: 'select', kind: 'dt', id: 'n1' });
    // 正しい値は保存する（選んだ時点で保存）
    await natDate.evaluate(fire, '2026-05-06');
    await expect.poll(() => val(page, 'n1', 'c_dt')).toBe('2026-05-06T09:30');
    // 数字は自前の欄（選択モードで打つと入力欄 — 20261106-1700 D4）: 年は 4 桁で区切り、無い日付（2/30）は保存しない
    await page.locator(cell('date', 'n3')).click();
    await page.keyboard.type('2026023099');
    const inp = page.locator(cell('date', 'n3') + ' input.outliner-cell-date-input');
    await expect(inp).toHaveValue('2026-02-30');
    await page.keyboard.press('Enter');
    expect(await val(page, 'n3', 'c_date')).toBe('2026-03-03');
    expect(await where(page)).toEqual({ mode: 'select', kind: 'date', id: 'n3' });
    expect(await tools(page), '選択モードに戻るとボタンも戻る（1 つだけ）').toEqual(['n3/c_date:date']);
    // 本物の picker で選ぶ（picker は今の値 2026-03-03 から始まる → 1 日進める）
    await openPicker(page, pickerOf('date', 'n3', 'date'));
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('Enter');
    await expect.poll(() => val(page, 'n3', 'c_date')).toBe('2026-03-04');
    expect(await where(page)).toEqual({ mode: 'select', kind: 'date', id: 'n3' });
    // 下見（←→）は保存しない。Esc は 1 回目で下見を戻し、2 回目で閉じる（Chromium の picker）→ 値は変わらない
    await openPicker(page, pickerOf('date', 'n3', 'date'));
    await page.keyboard.press('ArrowRight');
    await page.waitForTimeout(100);
    expect(await val(page, 'n3', 'c_date')).toBe('2026-03-04');
    await page.keyboard.press('Escape');
    await page.waitForTimeout(100);
    await page.keyboard.press('Escape');
    await expect.poll(() => isOpen(page, pickerOf('date', 'n3', 'date') + ' input'), { message: 'picker は閉じる' }).toBe(false);
    await page.waitForTimeout(50);
    expect(await val(page, 'n3', 'c_date')).toBe('2026-03-04');
    await expect(page.locator(cell('date', 'n3') + ' .outliner-cell-date-display')).toHaveText('2026-03-04');
    expect(await where(page)).toEqual({ mode: 'select', kind: 'date', id: 'n3' });
    expect(await showPickerCalls(page)).toBe(0);
});
