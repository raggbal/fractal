/**
 * canvas-edge-menu.spec.ts — 線の右クリックのメニューとツールバーの「線の種類」（spec 20261207-0011-canvas-round2 D4 / R2-AC-3）
 *
 * 線の右クリック = 始点 / 終点の矢印・向きの反転・線の種類（実線・破線・点線）・太さ（細い・ふつう・太い）・色・ラベルの編集・削除。
 * どれも 1 回の undo で戻る。ツールバーにも線の種類（矢印を選んだときだけ押せる）。値は正典 canvas-model の updateEdge で書く
 * （既定でない線の種類・太さは version 2 — D2）。
 *
 * ハーネス: test/build-standalone-canvas.js → test/html/standalone-canvas.html（本物の canvas.js / canvas-render.js / canvas-model.js）
 */
import { test, expect, Page } from '@playwright/test';

const MOD = process.platform === 'darwin' ? 'Meta' : 'Control';

async function setup(page: Page, data: unknown = '') {
    await page.goto('/standalone-canvas.html');
    await page.waitForFunction(() => (window as any).__testApi?.ready);
    await page.evaluate((d) => { (window as any).__testApi.initCanvas(d); }, data as any);
}

const saved = (page: Page) => page.evaluate(() => (window as any).__testApi.getSaved());
const selection = (page: Page): Promise<{ items: string[]; edges: string[] }> => page.evaluate(() => (window as any).FractalCanvas.getSelection());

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

/** 矢印の線の真ん中の画面の位置（正典 CanvasRender.edgeMidpoint・今の表示位置で） */
async function edgeScreenMid(page: Page, id: string) {
    const vp = (await page.locator('.canvas-viewport').boundingBox())!;
    const r = await page.evaluate((eid) => {
        const w = window as any;
        const doc = w.FractalCanvas.getDoc();
        return { mid: w.CanvasRender.edgeMidpoint(doc, doc.edges.find((e: any) => e.id === eid)), view: w.FractalCanvas.getView() };
    }, id);
    return { x: vp.x + r.view.x + r.mid.x * r.view.scale, y: vp.y + r.view.y + r.mid.y * r.view.scale };
}

async function rightClickEdge(page: Page, id: string) {
    const p = await edgeScreenMid(page, id);
    await page.mouse.click(p.x, p.y, { button: 'right' });
}

const edgeMenu = (page: Page) => page.locator('.canvas-context-menu[data-menu-kind="edge"]');
const menuItem = (page: Page, key: string) => edgeMenu(page).locator(`[data-canvas-menu="${key}"]`);
const savedEdge = async (page: Page, id: string) => (await saved(page))?.edges?.find((e: any) => e.id === id);
const docEdge = (page: Page, id: string) => page.evaluate((eid) => (window as any).FractalCanvas.getDoc().edges.find((e: any) => e.id === eid) || null, id);

const twoItemsOneEdge = () => ({
    version: 1, id: 'c', title: '',
    items: [
        { id: 'a', type: 'sticky', x: 40, y: 60, w: 120, h: 80, text: 'A' },
        { id: 'b', type: 'sticky', x: 440, y: 60, w: 120, h: 80, text: 'B' },
        { id: 'c', type: 'sticky', x: 440, y: 360, w: 120, h: 80, text: 'C' },
    ],
    edges: [{ id: 'e', from: 'a', to: 'b' }, { id: 'f', from: 'a', to: 'c', style: 'dashed' }],
});

test.describe('canvas の線のメニュー（round2）', () => {
    test('R2-AC-3: 線を右クリックすると線のメニューが出て、矢印・向き・線の種類・太さ・色・ラベルを変えられ、undo で 1 歩ずつ戻る', async ({ page }) => {
        await setup(page, twoItemsOneEdge());
        await recordWindowKeys(page);
        await rightClickEdge(page, 'e');
        const m = edgeMenu(page);
        await expect(m).toBeVisible();
        await expect(m).toHaveAttribute('role', 'menu');
        await expect(m).toHaveAttribute('aria-label', '矢印');
        // 右クリックした線を選ぶ
        expect(await selection(page)).toEqual({ items: [], edges: ['e'] });
        // 項目（本物の ja の表）と今の状態（チェック・ラジオ）
        await expect(m.locator('[role="menuitemcheckbox"]')).toHaveText(['始点の矢印', '終点の矢印']);
        await expect(menuItem(page, 'edge-start-arrow')).toHaveAttribute('aria-checked', 'false');
        await expect(menuItem(page, 'edge-end-arrow')).toHaveAttribute('aria-checked', 'true');
        await expect(menuItem(page, 'edge-reverse')).toHaveText('矢印の向きを反対にする');
        // spec 20261207-1140-canvas-lines D6 で「線の形」（直線・折れ線・曲線）が線の種類の前に入った（切り替えは canvas-lines.spec.ts の LN-AC-5）。
        // spec 20261211-1925-canvas-line-bend-points D2 で「形（自動 / 手動）」がその後ろに入った（切り替えは canvas-line-bend-points.spec.ts の CBP-AC-2）
        await expect(m.locator('.canvas-context-menu-header')).toHaveText(['線の形', '形（自動 / 手動）', '線の種類', '太さ', '色']);
        const radios = m.locator('.canvas-context-menu-item[role="menuitemradio"]:not(.canvas-context-menu-swatch)');
        await expect(radios).toHaveText(['直線', '折れ線', '曲線', '自動', '手動', '実線', '破線', '点線', '細い', 'ふつう', '太い']);
        await expect(menuItem(page, 'edge-route-straight')).toHaveAttribute('aria-checked', 'true');
        await expect(menuItem(page, 'edge-style-solid')).toHaveAttribute('aria-checked', 'true');
        await expect(menuItem(page, 'edge-width-normal')).toHaveAttribute('aria-checked', 'true');
        await expect(menuItem(page, 'edge-color-default')).toHaveAttribute('aria-checked', 'true');
        await expect(menuItem(page, 'edge-color-default')).toHaveAttribute('aria-label', '既定の色');
        await expect(menuItem(page, 'edge-edit-label')).toHaveText('ラベルを編集');
        await expect(menuItem(page, 'edge-delete')).toHaveText('削除');
        // 最初の項目に focus（すぐキーボードで選べる）
        await expect(menuItem(page, 'edge-start-arrow')).toBeFocused();

        // 破線（version 2 で書く — D2）
        await menuItem(page, 'edge-style-dashed').click();
        await expect(m).toHaveCount(0);
        await expect.poll(() => savedEdge(page, 'e')).toEqual({ id: 'e', from: 'a', to: 'b', style: 'dashed' });
        expect((await saved(page)).version).toBe(2);
        await expect(page.locator('.canvas-edge[data-edge-id="e"]')).toHaveAttribute('data-style', 'dashed');
        // 太い（矢じりは太さの marker）
        await rightClickEdge(page, 'e');
        await expect(menuItem(page, 'edge-style-dashed')).toHaveAttribute('aria-checked', 'true');
        await expect(menuItem(page, 'edge-style-solid')).toHaveAttribute('aria-checked', 'false');
        await menuItem(page, 'edge-width-thick').click();
        await expect.poll(() => savedEdge(page, 'e')).toEqual({ id: 'e', from: 'a', to: 'b', style: 'dashed', width: 'thick' });
        expect(await page.locator('.canvas-edge[data-edge-id="e"] .canvas-edge-line').getAttribute('marker-end')).toBe('url(#canvas-arrow-thick)');
        // 始点の矢印を付ける・終点の矢印を外す
        await rightClickEdge(page, 'e');
        await menuItem(page, 'edge-start-arrow').click();
        await expect.poll(async () => (await savedEdge(page, 'e'))?.fromEnd).toBe('arrow');
        await rightClickEdge(page, 'e');
        await expect(menuItem(page, 'edge-start-arrow')).toHaveAttribute('aria-checked', 'true');
        await menuItem(page, 'edge-end-arrow').click();
        await expect.poll(async () => (await savedEdge(page, 'e'))?.toEnd).toBe('none');
        // 向きを反対に
        await rightClickEdge(page, 'e');
        await menuItem(page, 'edge-reverse').click();
        await expect.poll(async () => { const e = await savedEdge(page, 'e'); return [e?.from, e?.to]; }).toEqual(['b', 'a']);
        // 色（パレットの名前で書く・線はその色で描く）
        await rightClickEdge(page, 'e');
        await expect(edgeMenu(page).locator('.canvas-context-menu-swatch')).toHaveCount(1 + await page.evaluate(() => (window as any).CanvasRender.palette().length));
        await menuItem(page, 'edge-color-red').click();
        await expect.poll(async () => (await savedEdge(page, 'e'))?.color).toBe('red');
        const redHex = await page.evaluate(() => (window as any).CanvasRender.colorHex('red'));
        expect(await page.locator('.canvas-edge[data-edge-id="e"] .canvas-edge-line').evaluate((n) => (n as SVGElement).style.stroke)).toBe(
            await page.evaluate((hex) => { const d = document.createElement('div'); d.style.color = hex; return d.style.color; }, redHex));
        // ラベルの編集（編集欄に focus — Enter で決める）
        await rightClickEdge(page, 'e');
        await expect(menuItem(page, 'edge-color-red')).toHaveAttribute('aria-checked', 'true');
        await menuItem(page, 'edge-edit-label').click();
        await expect(page.locator('.canvas-edge-editor')).toBeFocused();
        await page.keyboard.type('ラベル');
        await page.keyboard.press('Enter');
        await expect.poll(async () => (await savedEdge(page, 'e'))?.label).toBe('ラベル');
        expect(await savedEdge(page, 'e')).toEqual({ id: 'e', from: 'b', to: 'a', label: 'ラベル', color: 'red', fromEnd: 'arrow', toEnd: 'none', style: 'dashed', width: 'thick' });

        // undo で 1 歩ずつ戻る: ラベル → 色 → 向き → 終点 → 始点 → 太さ → 線の種類
        const back: Array<Record<string, unknown>> = [
            { id: 'e', from: 'b', to: 'a', color: 'red', fromEnd: 'arrow', toEnd: 'none', style: 'dashed', width: 'thick' },
            { id: 'e', from: 'b', to: 'a', fromEnd: 'arrow', toEnd: 'none', style: 'dashed', width: 'thick' },
            { id: 'e', from: 'a', to: 'b', fromEnd: 'arrow', toEnd: 'none', style: 'dashed', width: 'thick' },
            { id: 'e', from: 'a', to: 'b', fromEnd: 'arrow', style: 'dashed', width: 'thick' },
            { id: 'e', from: 'a', to: 'b', style: 'dashed', width: 'thick' },
            { id: 'e', from: 'a', to: 'b', style: 'dashed' },
            { id: 'e', from: 'a', to: 'b' },
        ];
        await page.locator('.canvas-root').focus();
        for (const want of back) {
            await page.keyboard.press(`${MOD}+z`);
            await expect.poll(() => docEdge(page, 'e')).toEqual(want);
        }
        // canvas・メニューが処理したキーは外へ流さない
        expect(await winKeys(page)).toEqual([]);
    });

    test('R2-AC-3: 線のメニューの「削除」は選んだ線だけを消し（item は残す）、undo で戻る。キーボードで選べ（↑↓・Enter・Esc）、そのキーは外へ流さない', async ({ page }) => {
        await setup(page, twoItemsOneEdge());
        await recordWindowKeys(page);
        // 2 本選んでから 1 本を右クリック: 選んだ 2 本に効く（混ざった状態は mixed）
        await page.evaluate(() => (window as any).FractalCanvas.focusItem('e'));
        const fMid = await edgeScreenMid(page, 'f');
        await page.keyboard.down('Shift');
        await page.mouse.click(fMid.x, fMid.y);
        await page.keyboard.up('Shift');
        expect((await selection(page)).edges.sort()).toEqual(['e', 'f']);
        await rightClickEdge(page, 'f');
        expect((await selection(page)).edges.sort()).toEqual(['e', 'f']);
        await expect(menuItem(page, 'edge-style-dashed')).toHaveAttribute('aria-checked', 'mixed');
        // キーボード: ↓ で次の項目・↑ で戻る・End で最後（削除）
        await expect(menuItem(page, 'edge-start-arrow')).toBeFocused();
        await page.keyboard.press('ArrowDown');
        await expect(menuItem(page, 'edge-end-arrow')).toBeFocused();
        await page.keyboard.press('ArrowUp');
        await expect(menuItem(page, 'edge-start-arrow')).toBeFocused();
        // 出ている間の Delete・文字はメニューが持つ（線も item も消さない）
        await page.keyboard.press('Delete');
        await page.keyboard.press('x');
        await expect(edgeMenu(page)).toBeVisible();
        // Esc: 何もせずに閉じる
        await page.keyboard.press('Escape');
        await expect(edgeMenu(page)).toHaveCount(0);
        await page.waitForTimeout(400);
        expect(await saved(page)).toBeNull();
        // キーボードで点線（2 本とも）
        await rightClickEdge(page, 'f');
        const dotted = menuItem(page, 'edge-style-dotted');
        for (let i = 0; i < 20; i++) {
            if (await dotted.evaluate((n) => n === document.activeElement)) { break; }
            await page.keyboard.press('ArrowDown');
        }
        await expect(dotted).toBeFocused();
        await page.keyboard.press('Enter');
        await expect.poll(async () => (await saved(page))?.edges?.map((e: any) => e.style)).toEqual(['dotted', 'dotted']);
        // 削除（End = 最後の項目）: 選んだ 2 本だけ消え、item は残る。1 回の undo で 2 本とも戻る
        await rightClickEdge(page, 'f');
        await page.keyboard.press('End');
        await expect(menuItem(page, 'edge-delete')).toBeFocused();
        await page.keyboard.press('Enter');
        await expect.poll(async () => (await saved(page))?.edges?.length).toBe(0);
        expect((await saved(page)).items.map((i: any) => i.id)).toEqual(['a', 'b', 'c']);
        await page.keyboard.press(`${MOD}+z`);
        await expect.poll(async () => (await page.evaluate(() => (window as any).FractalCanvas.getDoc().edges.map((e: any) => e.id)))).toEqual(['e', 'f']);
        expect(await winKeys(page)).toEqual([]);
        // 外のクリックで閉じる（何もしない）
        await rightClickEdge(page, 'e');
        await expect(edgeMenu(page)).toBeVisible();
        const vp = (await page.locator('.canvas-viewport').boundingBox())!;
        await page.mouse.click(vp.x + 900, vp.y + 600);
        await expect(edgeMenu(page)).toHaveCount(0);
    });

    test('R2-AC-3: ツールバーの「線の種類」は矢印を選んだときだけ押せ、線の種類・太さを選べる（押した状態が出る・1 回の undo）', async ({ page }) => {
        await setup(page, twoItemsOneEdge());
        const b = page.locator('[data-canvas-action="edge-style"]');
        const pop = page.locator('.canvas-edge-style-popover');
        const opt = (key: string, value: string) => pop.locator(`[data-edge-key="${key}"][data-edge-value="${value}"]`);
        await expect(b).toHaveAttribute('title', '線の種類');
        await expect(b).toHaveAttribute('aria-label', '線の種類');
        await expect(b).toBeDisabled();
        await page.locator('.canvas-item[data-id="a"]').click();
        await expect(b).toBeDisabled();
        await page.evaluate(() => (window as any).FractalCanvas.focusItem('e'));
        await expect(b).toBeEnabled();
        await b.click();
        await expect(pop).toBeVisible();
        await expect(b).toHaveAttribute('aria-expanded', 'true');
        await expect(pop.locator('.canvas-edge-style-option')).toHaveCount(6);
        await expect(opt('style', 'solid')).toHaveAttribute('aria-label', '実線');
        await expect(opt('width', 'thick')).toHaveAttribute('aria-label', '太い');
        await expect(opt('style', 'solid')).toHaveAttribute('aria-pressed', 'true');
        await expect(opt('width', 'normal')).toHaveAttribute('aria-pressed', 'true');
        await opt('style', 'dotted').click();
        await expect(pop).toBeHidden();
        await expect.poll(() => savedEdge(page, 'e')).toEqual({ id: 'e', from: 'a', to: 'b', style: 'dotted' });
        await b.click();
        await expect(opt('style', 'dotted')).toHaveAttribute('aria-pressed', 'true');
        await opt('width', 'thin').click();
        await expect.poll(() => savedEdge(page, 'e')).toEqual({ id: 'e', from: 'a', to: 'b', style: 'dotted', width: 'thin' });
        expect((await saved(page)).version).toBe(2);
        await expect(page.locator('.canvas-edge[data-edge-id="e"]')).toHaveAttribute('data-width', 'thin');
        // 2 本選ぶと混ざった状態（mixed）
        const fMid = await edgeScreenMid(page, 'f');
        await page.keyboard.down('Shift');
        await page.mouse.click(fMid.x, fMid.y);
        await page.keyboard.up('Shift');
        await b.click();
        await expect(opt('style', 'dotted')).toHaveAttribute('aria-pressed', 'mixed');
        await expect(opt('style', 'dashed')).toHaveAttribute('aria-pressed', 'mixed');
        await opt('style', 'solid').click();
        // 実線 = 既定 — 欄を書かない（f の dashed も消える）
        await expect.poll(async () => (await saved(page))?.edges).toEqual([
            { id: 'e', from: 'a', to: 'b', width: 'thin' },
            { id: 'f', from: 'a', to: 'c' },
        ]);
        // undo は 1 歩ずつ
        await page.locator('.canvas-root').focus();
        await page.keyboard.press(`${MOD}+z`);
        await expect.poll(async () => (await page.evaluate(() => (window as any).FractalCanvas.getDoc().edges.map((e: any) => e.style || null)))).toEqual(['dotted', 'dashed']);
        await page.keyboard.press(`${MOD}+z`);
        await expect.poll(() => docEdge(page, 'e')).toEqual({ id: 'e', from: 'a', to: 'b', style: 'dotted' });
        // 矢印の選択を外すと押せなくなり、選択肢も隠れる
        await b.click();
        await expect(pop).toBeVisible();
        await page.locator('.canvas-item[data-id="a"]').click();
        await expect(b).toBeDisabled();
        await expect(pop).toBeHidden();
    });

    test('R2-AC-3: 読み取り専用（新しい版の canvas）では線の右クリックのメニューを出さない', async ({ page }) => {
        await setup(page, { ...twoItemsOneEdge(), version: 99 });
        await rightClickEdge(page, 'e');
        await page.waitForTimeout(150);
        await expect(page.locator('.canvas-context-menu')).toHaveCount(0);
        await expect(page.locator('[data-canvas-action="edge-style"]')).toBeDisabled();
    });
});
