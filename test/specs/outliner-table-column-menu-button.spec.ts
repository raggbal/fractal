/**
 * outliner の table（Database）モード: 列ヘッダー右端のメニューボタン
 * - どの列のヘッダーにもボタンがあり、押すとボタンの下に右クリックと同じメニュー（Rename / Insert left・right / Remove）が出る
 * - outline の列は右クリックと同じく Insert left / Remove が無い
 * - 開いている間にもう一度押すと閉じる。メニューの項目は右クリックと同じに動く
 * - ボタンを押してもヘッダーの D&D（並べ替え）は始まらない
 * 実マウス（Playwright）で駆動する。
 */
import { test, expect, Page } from '@playwright/test';

const DATA = {
    version: 1, title: 'table', rootIds: ['n1'],
    columns: [
        { id: 'col_outliner', type: 'outliner', name: 'Outline', width: 220 },
        { id: 'c_a', type: 'text', name: 'A', width: 160 },
        { id: 'c_b', type: 'text', name: 'B', width: 160 },
    ],
    nodes: {
        n1: { id: 'n1', parentId: null, children: [], text: 'row1', columnValues: { c_a: 'a1', c_b: 'b1' } },
    },
};

async function boot(page: Page) {
    await page.goto('/standalone-outliner.html');
    await page.waitForFunction(() => (window as any).__testApi?.ready);
    await page.evaluate((d) => {
        (window as any).__testApi.initOutliner(JSON.parse(JSON.stringify(d)));
        (window as any).Outliner.setViewMode('table');
    }, DATA);
    await page.waitForTimeout(250);
}

const header = (colId: string) => `.outliner-col-header[data-col-id="${colId}"]`;
const menuBtn = (colId: string) => `${header(colId)} .outliner-col-menu-btn`;
const menuItems = (page: Page) => page.$$eval('.outliner-col-ctx-menu .outliner-col-ctx-item', (els) => els.map((e) => e.textContent));

test.describe('Database モード: 列ヘッダーのメニューボタン', () => {
    test('どの列にもボタンがあり、ヘッダーの右端にある', async ({ page }) => {
        await boot(page);
        for (const id of ['col_outliner', 'c_a', 'c_b']) {
            const r = await page.evaluate(({ h, b }) => {
                const hr = document.querySelector(h)!.getBoundingClientRect();
                const br = document.querySelector(b)!.getBoundingClientRect();
                return { hRight: hr.right, bRight: br.right, bW: br.width, inside: br.left >= hr.left && br.right <= hr.right };
            }, { h: header(id), b: menuBtn(id) });
            expect(r.bW).toBeGreaterThan(0);
            expect(r.inside).toBe(true);
            expect(r.hRight - r.bRight).toBeLessThanOrEqual(20); // ヘッダーの右 padding（outline の列は 18px）の内側
        }
    });

    test('押すとボタンの下に右クリックと同じメニュー。もう一度押すと閉じる', async ({ page }) => {
        await boot(page);
        await page.click(header('c_a'), { button: 'right' });
        const ctxItems = await menuItems(page);
        await page.keyboard.press('Escape');
        await page.mouse.click(5, 5);
        await expect(page.locator('.outliner-col-ctx-menu')).toHaveCount(0);

        await page.click(menuBtn('c_a'));
        await expect(page.locator('.outliner-col-ctx-menu')).toHaveCount(1);
        expect(await menuItems(page)).toEqual(ctxItems);
        expect(ctxItems).toEqual(['Rename column', 'Insert column to the left', 'Insert column to the right', 'Remove column']);
        const pos = await page.evaluate((b) => {
            const br = document.querySelector(b)!.getBoundingClientRect();
            const mr = document.querySelector('.outliner-col-ctx-menu')!.getBoundingClientRect();
            return { bBottom: br.bottom, mTop: mr.top };
        }, menuBtn('c_a'));
        expect(pos.mTop).toBeGreaterThanOrEqual(pos.bBottom);
        await expect(page.locator(menuBtn('c_a'))).toHaveClass(/is-open/);

        await page.click(menuBtn('c_a'));
        await expect(page.locator('.outliner-col-ctx-menu')).toHaveCount(0);
        await expect(page.locator(menuBtn('c_a'))).not.toHaveClass(/is-open/);
    });

    test('outline の列は Insert left / Remove が無い（右クリックと同じ）', async ({ page }) => {
        await boot(page);
        await page.click(menuBtn('col_outliner'));
        expect(await menuItems(page)).toEqual(['Rename column', 'Insert column to the right']);
    });

    test('別の列のボタンを押すとメニューはその列のものに替わる', async ({ page }) => {
        await boot(page);
        await page.click(menuBtn('c_a'));
        await page.click(menuBtn('col_outliner'));
        await expect(page.locator('.outliner-col-ctx-menu')).toHaveCount(1);
        expect(await menuItems(page)).toEqual(['Rename column', 'Insert column to the right']);
        await expect(page.locator(menuBtn('c_a'))).toHaveCount(1);
    });

    test('メニューの Remove column で列が消える', async ({ page }) => {
        await boot(page);
        await page.click(menuBtn('c_b'));
        await page.click('.outliner-col-ctx-menu .outliner-col-ctx-remove');
        await expect(page.locator('.outliner-col-ctx-menu')).toHaveCount(0);
        await expect(page.locator(header('c_b'))).toHaveCount(0);
        await expect(page.locator(header('c_a'))).toHaveCount(1);
    });

    test('ボタンを押しても列の並べ替えは始まらない', async ({ page }) => {
        await boot(page);
        const draggable = await page.$eval(menuBtn('c_a'), (b) => (b as HTMLElement).draggable);
        expect(draggable).toBe(false);
        // ボタンから B の列へドラッグしても順番は変わらない
        const b = await page.locator(menuBtn('c_a')).boundingBox();
        const t = await page.locator(header('c_b')).boundingBox();
        await page.mouse.move(b!.x + b!.width / 2, b!.y + b!.height / 2);
        await page.mouse.down();
        await page.mouse.move(t!.x + 20, t!.y + t!.height / 2, { steps: 5 });
        await page.mouse.up();
        const order = await page.$$eval('.outliner-col-header', (els) => els.map((e) => (e as HTMLElement).dataset.colId));
        expect(order).toEqual(['col_outliner', 'c_a', 'c_b']);
    });
});
