/**
 * canvas-link-picker.spec.ts —「リンクを置く」のキャンバスの中のポップアップ（spec 20261207-0011-canvas-round2 D5 / R2-AC-4）
 *
 * 右クリック「リンクを置く…」で、検索欄と「サブページも含める」（最初 ON）のポップアップ。候補は host（requestCanvasLinkCandidates →
 * canvasLinkCandidates — テストの host は __testApi.setLinkCandidates の一覧を返す。host の正典は canvas-link-candidates.spec.ts）。
 * webview は文字の一致だけで絞り（数千件でも 100ms 以内）、↑↓・Enter・クリックで右クリックした所にリンクカードを置く（1 回の undo）、
 * Esc・外のクリックで閉じる。開いている間のキーはポップアップだけが受ける（canvas の削除・移動・undo・外へ流さない）。
 *
 * ハーネス: test/build-standalone-canvas.js → test/html/standalone-canvas.html（本物の canvas.js）
 */
import { test, expect, Page } from '@playwright/test';

// eslint-disable-next-line @typescript-eslint/no-var-requires
const L = require('../../src/shared/inapp-link-utils.js');

const MOD = process.platform === 'darwin' ? 'Meta' : 'Control';
const F = 'notes';

async function setup(page: Page, data: unknown = '') {
    await page.goto('/standalone-canvas.html');
    await page.waitForFunction(() => (window as any).__testApi?.ready);
    await page.evaluate((d) => { (window as any).__testApi.initCanvas(d); }, data as any);
}

const saved = (page: Page) => page.evaluate(() => (window as any).__testApi.getSaved());
const messages = (page: Page) => page.evaluate(() => (window as any).__testApi.messages.slice());
const selection = (page: Page): Promise<{ items: string[]; edges: string[] }> => page.evaluate(() => (window as any).FractalCanvas.getSelection());
const setCandidates = (page: Page, list: unknown[], opts?: { hold?: boolean }) =>
    page.evaluate(({ list, opts }) => (window as any).__testApi.setLinkCandidates(list, opts), { list, opts });

async function recordWindowKeys(page: Page) {
    await page.evaluate(() => {
        const w = window as any;
        w.__winKeys = [];
        if (w.__winKeysWired) { return; }
        w.__winKeysWired = true;
        window.addEventListener('keydown', (e) => {
            if (['Meta', 'Control', 'Shift', 'Alt'].includes(e.key)) { return; }
            w.__winKeys.push((e.metaKey ? 'Meta+' : '') + (e.ctrlKey ? 'Control+' : '') + (e.altKey ? 'Alt+' : '') + (e.shiftKey ? 'Shift+' : '') + e.key);
        });
    });
}
const winKeys = (page: Page): Promise<string[]> => page.evaluate(() => (window as any).__winKeys.slice());

const CANDS = [
    { url: L.buildOutLink(F, 'o1'), title: '計画', kind: 'out', sub: false, context: '' },
    { url: L.buildPageLink(F, 'o1', 'p1'), title: '第一章', kind: 'page', sub: true, context: '計画' },
    { url: L.buildMdLink(F, 'm1'), title: 'メモ', kind: 'md', sub: false, context: '' },
    { url: L.buildMdLink(F, 's1'), title: 'サブページ一', kind: 'subpage', sub: true, context: 'メモ' },
    { url: L.buildCanvasLink(F, 'c1'), title: 'ボード', kind: 'canvas', sub: false, context: '' },
    { url: L.buildFileLink(F, 'f1'), title: '資料.pdf', kind: 'file', sub: false, context: '' },
    // fractal:// でないものは候補にしない（host の不具合・外から来た値）
    { url: 'javascript:alert(1)', title: '危ない', kind: 'md', sub: false, context: '' },
];

const picker = (page: Page) => page.locator('.canvas-link-picker');
const rows = (page: Page) => picker(page).locator('[role="option"]');
const titles = (page: Page) => picker(page).locator('.canvas-link-picker-title');

/**
 * 何も無い所（viewport の (x, y)）を右クリックして「リンクを置く…」を選ぶ（loaded なら host の候補が届くまで待つ）。右クリックのメニューは
 * 置くものの横のメニュー（spec 20261208-1213-canvas-empty-context-insert D1 — 「リンクを置く…」は最後。icon だけで名前は aria-label）
 */
async function openPickerAt(page: Page, x: number, y: number, loaded = true) {
    const vp = (await page.locator('.canvas-viewport').boundingBox())!;
    await page.mouse.click(vp.x + x, vp.y + y, { button: 'right' });
    const menu = page.locator('.canvas-context-menu[data-menu-kind="canvas"]');
    await expect(menu).toBeVisible();
    await expect(menu.locator('[data-canvas-menu="place-link"]')).toHaveAttribute('aria-label', 'リンクを置く…');
    await page.keyboard.press('End');
    await expect(menu.locator('[data-canvas-menu="place-link"]')).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(menu).toHaveCount(0);
    await expect(picker(page)).toBeVisible();
    if (loaded) { await page.waitForFunction(() => !/読み込んでいます/.test(document.querySelector('.canvas-link-picker-status')?.textContent || '')); }
}

test.describe('「リンクを置く」のポップアップ（round2）', () => {
    test('R2-AC-4: 右クリック「リンクを置く…」で検索欄に focus のポップアップ。「サブページも含める」は最初 ON で .out の page・md のサブページも出て、OFF で消える', async ({ page }) => {
        await setup(page, { version: 1, id: 'c', title: '', items: [{ id: 'a', type: 'sticky', x: 700, y: 400, w: 160, h: 120, text: 'A' }], edges: [] });
        await setCandidates(page, CANDS);
        await openPickerAt(page, 300, 250);
        const p = picker(page);
        await expect(p).toHaveAttribute('role', 'dialog');
        await expect(p).toHaveAttribute('aria-label', 'リンクを置く');
        const search = p.locator('.canvas-link-picker-search');
        await expect(search).toBeFocused();
        await expect(search).toHaveAttribute('placeholder', '名前で探す');
        const sub = p.locator('.canvas-link-picker-sub-input');
        await expect(sub).toBeChecked();
        await expect(p.locator('.canvas-link-picker-sub')).toHaveText('サブページも含める');
        // host に候補を頼んだ（requestId 付き）
        expect((await messages(page)).filter((m: any) => m.type === 'requestCanvasLinkCandidates')).toEqual([{ type: 'requestCanvasLinkCandidates', requestId: expect.any(String) }]);
        // 候補（ツリーの順のまま・fractal:// でないものは出さない）。種類の名前・サブページの親の名前
        await expect(titles(page)).toHaveText(['計画', '第一章', 'メモ', 'サブページ一', 'ボード', '資料.pdf']);
        await expect(p.locator('.canvas-link-picker-kind')).toHaveText(['アウトライン', 'ページ', 'Markdown', 'サブページ', 'キャンバス', 'ファイル']);
        await expect(rows(page).nth(1).locator('.canvas-link-picker-context')).toHaveText('計画');
        await expect(rows(page).nth(3).locator('.canvas-link-picker-context')).toHaveText('メモ');
        await expect(rows(page).nth(0)).toHaveAttribute('aria-selected', 'true');
        await expect(search).toHaveAttribute('aria-activedescendant', (await rows(page).nth(0).getAttribute('id'))!);
        // 「サブページも含める」を外す → .out の page・md のサブページが消える。戻すと出る
        await sub.click();
        await expect(sub).not.toBeChecked();
        await expect(titles(page)).toHaveText(['計画', 'メモ', 'ボード', '資料.pdf']);
        await sub.click();
        await expect(titles(page)).toHaveText(['計画', '第一章', 'メモ', 'サブページ一', 'ボード', '資料.pdf']);
        // 検索（名前・親の名前の文字の一致。全角・半角と大文字小文字はそろえる）
        await search.focus();
        await search.fill('サブ');
        await expect(titles(page)).toHaveText(['サブページ一']);
        await search.fill('計画');
        await expect(titles(page)).toHaveText(['計画', '第一章']);   // 第一章は親（計画）の名前で当たる
        await search.fill('ＰＤＦ');
        await expect(titles(page)).toHaveText(['資料.pdf']);
        await search.fill('第一章 計画');
        await expect(titles(page)).toHaveText(['第一章']);
        // OFF にすると当たっていたサブページも消える
        await sub.click();
        await expect(rows(page)).toHaveCount(0);
        await expect(p.locator('.canvas-link-picker-status')).toHaveText('一致するものがありません');
    });

    test('R2-AC-4: ↑↓ で選び Enter で右クリックした所にリンクカードを置く（1 回の undo）。クリックでも置ける。Esc・外のクリックでは何も置かない', async ({ page }) => {
        await setup(page);
        await setCandidates(page, CANDS);
        await recordWindowKeys(page);
        await openPickerAt(page, 300, 250);
        await page.keyboard.press('ArrowDown');
        await page.keyboard.press('ArrowDown');
        await expect(rows(page).nth(2)).toHaveAttribute('aria-selected', 'true');
        await page.keyboard.press('ArrowUp');
        await page.keyboard.press('ArrowUp');
        await page.keyboard.press('ArrowUp');   // 先頭から末尾へ回る
        await expect(rows(page).nth(5)).toHaveAttribute('aria-selected', 'true');
        await page.keyboard.press('ArrowDown');   // 末尾から先頭へ
        await page.keyboard.press('ArrowDown');
        await page.keyboard.press('ArrowDown');
        await expect(rows(page).nth(2)).toHaveAttribute('aria-selected', 'true');
        await page.keyboard.press('Enter');
        await expect(picker(page)).toHaveCount(0);
        await expect.poll(async () => (await saved(page))?.items?.length).toBe(1);
        const s = await saved(page);
        // 右クリックした所（world 300, 250）が真ん中・既定の大きさ（260 × 104）
        expect(s.items[0]).toMatchObject({ type: 'link', link: L.buildMdLink(F, 'm1'), x: 170, y: 198, w: 260, h: 104 });
        expect(await selection(page)).toEqual({ items: [s.items[0].id], edges: [] });
        expect(await page.evaluate(() => document.activeElement === document.querySelector('.canvas-root'))).toBe(true);
        await page.keyboard.press(`${MOD}+z`);
        await expect.poll(async () => (await saved(page))?.items?.length).toBe(0);

        // クリックで置く（サブページ）
        await openPickerAt(page, 500, 300);
        await rows(page).nth(3).click();
        await expect(picker(page)).toHaveCount(0);
        await expect.poll(async () => (await saved(page))?.items?.map((i: any) => i.link)).toEqual([L.buildMdLink(F, 's1')]);
        // Esc: 何も置かずに閉じる（root に focus を戻す）。置いたカード（選んだまま）の上の右クリックは選んだもののメニューになる
        //（spec 20261208-1211-canvas-selection-image D1）ので、何も無い所で開く
        await openPickerAt(page, 300, 500);
        await page.keyboard.press('Escape');
        await expect(picker(page)).toHaveCount(0);
        expect(await page.evaluate(() => document.activeElement === document.querySelector('.canvas-root'))).toBe(true);
        // 外のクリック: 閉じる
        await openPickerAt(page, 300, 500);
        const vp = (await page.locator('.canvas-viewport').boundingBox())!;
        await page.mouse.click(vp.x + 1000, vp.y + 600);
        await expect(picker(page)).toHaveCount(0);
        await page.waitForTimeout(400);
        expect((await saved(page)).items).toHaveLength(1);
        // ポップアップ・メニューが処理したキーは外へ流さない
        expect(await winKeys(page)).toEqual([]);
    });

    test('R2-AC-4: 出ている間のキーはポップアップだけが受ける（Delete・矢印・Cmd+Z は canvas に効かない）。IME の変換中の Enter では置かない。Tab は検索欄と「サブページも含める」を行き来する', async ({ page }) => {
        await setup(page, { version: 1, id: 'c', title: '', items: [{ id: 'a', type: 'sticky', x: 700, y: 400, w: 160, h: 120, text: 'A' }], edges: [] });
        await setCandidates(page, CANDS);
        await recordWindowKeys(page);
        // a を動かして（undo の履歴を 1 つ作る）、選んだまま右クリック
        await page.locator('.canvas-item[data-id="a"]').click();
        await page.keyboard.press('ArrowRight');
        await expect.poll(async () => (await saved(page))?.items?.[0]?.x).toBe(710);
        await openPickerAt(page, 300, 250);
        const search = picker(page).locator('.canvas-link-picker-search');
        await page.keyboard.type('メ');
        await page.keyboard.press('Backspace');
        await page.keyboard.press('Delete');
        await page.keyboard.press('ArrowLeft');
        await page.keyboard.press(`${MOD}+z`);   // 検索欄の文字の undo（canvas の undo ではない — 消した「メ」が戻る）
        await expect(search).toHaveValue('メ');
        await page.keyboard.press(`${MOD}+a`);
        await page.keyboard.press('Backspace');
        await expect(search).toHaveValue('');
        // 検索欄の clipboard（貼り付け・切り取り・コピー）は検索欄のもの — canvas に付箋を貼らない・選んでいる a を切り取らない
        expect((await selection(page)).items).toEqual(['a']);
        await search.evaluate((n) => {
            const dt = new DataTransfer();
            dt.setData('text/plain', 'メモ');
            n.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
            n.dispatchEvent(new ClipboardEvent('cut', { clipboardData: new DataTransfer(), bubbles: true, cancelable: true }));
            n.dispatchEvent(new ClipboardEvent('copy', { clipboardData: new DataTransfer(), bubbles: true, cancelable: true }));
        });
        await page.waitForTimeout(400);
        expect((await saved(page)).items).toEqual([expect.objectContaining({ id: 'a', x: 710 })]);
        await expect(picker(page)).toBeVisible();
        // IME の変換を確定する Enter（isComposing）では置かない
        await search.evaluate((n) => n.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', isComposing: true, keyCode: 229, bubbles: true, cancelable: true } as any)));
        await page.waitForTimeout(200);
        await expect(picker(page)).toBeVisible();
        expect((await saved(page)).items).toHaveLength(1);
        // Tab: 検索欄 ⇄「サブページも含める」（ポップアップの外へ focus を出さない）。Space でチェックを切り替える
        await search.focus();
        await page.keyboard.press('Tab');
        await expect(picker(page).locator('.canvas-link-picker-sub-input')).toBeFocused();
        await page.keyboard.press(' ');
        await expect(picker(page).locator('.canvas-link-picker-sub-input')).not.toBeChecked();
        await expect(titles(page)).toHaveText(['計画', 'メモ', 'ボード', '資料.pdf']);
        await page.keyboard.press('Shift+Tab');
        await expect(search).toBeFocused();
        // アプリのショートカット（Cmd+Shift+P・F1）は外へ通す。ほかは外へ流さない
        await page.keyboard.press(`${MOD}+Shift+KeyP`);
        await page.keyboard.press('F1');
        expect(await winKeys(page)).toEqual([`${MOD}+Shift+P`, 'F1']);
        await page.keyboard.press('Escape');
        await expect(picker(page)).toHaveCount(0);
        // 閉じた後の Cmd+Z は canvas の undo（a の移動が戻る）
        await page.keyboard.press(`${MOD}+z`);
        await expect.poll(async () => (await saved(page))?.items?.[0]?.x).toBe(700);
    });

    test('R2-AC-4: 候補を待つ間は「読み込んでいます…」、候補が無ければそう出す。名前は文字として出す（HTML にしない）', async ({ page }) => {
        await setup(page);
        await setCandidates(page, [{ url: L.buildMdLink(F, 'x'), title: '<img src=x onerror="window.__pwned=1">', kind: 'md', sub: false, context: '<b>親</b>' }], { hold: true });
        await openPickerAt(page, 300, 250, false);
        const status = picker(page).locator('.canvas-link-picker-status');
        await expect(status).toHaveText('読み込んでいます…');
        await expect(rows(page)).toHaveCount(0);
        await page.keyboard.press('Enter');   // 待っている間の Enter は何もしない
        await expect(picker(page)).toBeVisible();
        await page.evaluate(() => (window as any).__testApi.replyLinkCandidates());
        await expect(titles(page)).toHaveText(['<img src=x onerror="window.__pwned=1">']);
        await expect(picker(page).locator('.canvas-link-picker-context')).toHaveText('<b>親</b>');
        await expect(picker(page).locator('img, b')).toHaveCount(0);
        expect(await page.evaluate(() => (window as any).__pwned)).toBeUndefined();
        await expect(status).toBeHidden();
        await page.keyboard.press('Escape');
        // 候補が無い note
        await setCandidates(page, []);
        await openPickerAt(page, 300, 250);
        await expect(status).toHaveText('このノートには置けるものがありません。');
        // 閉じた後に遅れて届いた返事（前のポップアップの requestId）は捨てる
        await page.keyboard.press('Escape');
        await page.evaluate((u) => (window as any).__testApi.sendHostMessage({ type: 'canvasLinkCandidates', requestId: 'lc1', candidates: [{ url: u, title: 'x', kind: 'md', sub: false, context: '' }] }), L.buildMdLink(F, 'x'));
        await expect(picker(page)).toHaveCount(0);
    });

    test('R2-AC-4: 候補が 5000 件でも、検索の文字で 100ms 以内に絞れる（描くのは 200 行まで・残りの数を出す）', async ({ page }) => {
        await setup(page);
        const many = Array.from({ length: 5000 }, (_, i) => ({
            url: L.buildMdLink(F, `m${i}`), title: `メモ ${i}`, kind: i % 3 ? 'md' : 'subpage', sub: i % 3 === 0, context: i % 3 ? '' : `親 ${i}`,
        }));
        await setCandidates(page, many);
        await openPickerAt(page, 300, 250);
        await expect(rows(page)).toHaveCount(200);
        await expect(picker(page).locator('.canvas-link-picker-status')).toHaveText('ほかに 4800 件あります。名前で絞り込んでください。');
        const ms = await page.evaluate(() => {
            const input = document.querySelector('.canvas-link-picker-search') as HTMLInputElement;
            const t0 = performance.now();
            input.value = 'メモ 4999';
            input.dispatchEvent(new Event('input', { bubbles: true }));
            return performance.now() - t0;
        });
        expect(ms).toBeLessThan(100);
        await expect(titles(page)).toHaveText(['メモ 4999']);
        // 「サブページも含める」の切り替えも同じ速さ（全件に対して）
        const ms2 = await page.evaluate(() => {
            const input = document.querySelector('.canvas-link-picker-search') as HTMLInputElement;
            const sub = document.querySelector('.canvas-link-picker-sub-input') as HTMLInputElement;
            input.value = '';
            const t0 = performance.now();
            sub.click();
            return performance.now() - t0;
        });
        expect(ms2).toBeLessThan(100);
        await expect(picker(page).locator('.canvas-link-picker-status')).toHaveText(`ほかに ${5000 - 1667 - 200} 件あります。名前で絞り込んでください。`);
    });
});
