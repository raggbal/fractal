/**
 * canvas-round2-render.spec.ts — キャンバスの描画（spec 20261207-0011-canvas-round2 D2 / D4 の描画の部分・AC-1 の画面側）
 *
 * R2-AC-1（描画）:
 *  - この版が知らない種類の item（新しい版が足したもの）は「この版では表示できません」の枠で描き、動かす・消す・つなぐはできて
 *    大きさは変えない。中身・知らない欄は保存しても残る（D2）
 *  - 線の種類（実線・破線・点線）・太さ（細い・ふつう・太い）を、直線・曲線・矢じり・ミニマップで描く（D4 の data / 描画）
 * モデルの決まり（version 2・欄を残す）は test/unit/canvas-model.spec.ts。線の右クリックのメニューは canvas-edge-menu.spec.ts。
 *
 * ハーネス: test/build-standalone-canvas.js → test/html/standalone-canvas.html（本物の ja の i18n の表）。
 */
import { test, expect, Page } from '@playwright/test';

async function setup(page: Page, data: unknown) {
    await page.goto('/standalone-canvas.html');
    await page.waitForFunction(() => (window as any).__testApi?.ready);
    await page.evaluate((d) => { (window as any).__testApi.initCanvas(d); }, data as any);
}
const saved = (page: Page) => page.evaluate(() => (window as any).__testApi.getSaved());

test.describe('R2-AC-1 描画: 知らない種類の item・線の種類と太さ', () => {
    test('R2-AC-1: この版が知らない種類の item は「この版では表示できません」の枠で描き（種類の名前は文字のまま）、動かせて消せる・つなげる・大きさは変えられない。中身と知らない欄は保存しても残る', async ({ page }) => {
        await setup(page, {
            version: 2, id: 'c', title: '',
            items: [
                { id: 'a', type: 'sticky', x: 40, y: 40, w: 120, h: 80, text: 'A', color: 'yellow' },
                { id: 'u', type: 'hologram', x: 320, y: 60, w: 140, h: 90, media: { src: 'images/h.webp', loop: true }, depth: 3 },
                { id: 'x', type: '<b>bold</b>', x: 40, y: 260, w: 120, h: 80 },
            ],
            edges: [{ id: 'e1', from: 'a', to: 'u', label: 'へ', curve: 0.5 }],
        });
        const u = page.locator('.canvas-item[data-id="u"]');
        await expect(u).toHaveClass(/canvas-item--unknown/);
        await expect(u).toHaveAttribute('data-type', 'hologram');
        await expect(u.locator('.canvas-unknown-label')).toHaveText('この版では表示できません');
        await expect(u.locator('.canvas-unknown-type')).toHaveText('hologram');
        // 種類の名前は文字のまま（class にも HTML にもしない）
        const x = page.locator('.canvas-item[data-id="x"]');
        await expect(x.locator('.canvas-unknown-type')).toHaveText('<b>bold</b>');
        expect(await x.locator('b').count()).toBe(0);
        expect(await x.getAttribute('class')).toBe('canvas-item canvas-item--unknown');
        // 知らない item を指す矢印も描く
        await expect(page.locator('.canvas-edge[data-edge-id="e1"]')).toHaveCount(1);

        // 選ぶと、つなぐハンドル（上下左右の 4 つ — round2 D12）は出るが大きさのハンドルは出ない
        await u.click();
        await expect(page.locator('.canvas-connect-handle')).toHaveCount(4);
        await expect(page.locator('.canvas-resize-handle')).toHaveCount(0);
        // 動かす（1 回の undo）— 中身・知らない欄は残る
        const box = (await u.boundingBox())!;
        await page.mouse.move(box.x + 30, box.y + 30);
        await page.mouse.down();
        await page.mouse.move(box.x + 80, box.y + 70, { steps: 5 });
        await page.mouse.up();
        await expect.poll(async () => ((await saved(page)) || { items: [] }).items.find((it: any) => it.id === 'u')?.x).toBe(370);
        let s = await saved(page);
        expect(s.version).toBe(2);
        expect(s.items.find((it: any) => it.id === 'u')).toEqual({ id: 'u', type: 'hologram', x: 370, y: 100, w: 140, h: 90, media: { src: 'images/h.webp', loop: true }, depth: 3 });
        expect(s.edges[0]).toEqual({ id: 'e1', from: 'a', to: 'u', label: 'へ', curve: 0.5 });
        // ダブルクリックしても文字の編集・新しい付箋にならない
        await u.dblclick();
        expect(await page.locator('[contenteditable]').count()).toBe(0);
        expect((await page.evaluate(() => (window as any).FractalCanvas.getDoc())).items.length).toBe(3);
        // 消すと指していた矢印も消え、undo で中身ごと戻る
        await u.click();
        await page.keyboard.press('Delete');
        await expect.poll(async () => (await saved(page)).items.map((it: any) => it.id)).toEqual(['a', 'x']);
        expect((await saved(page)).edges).toEqual([]);
        await page.keyboard.press(process.platform === 'darwin' ? 'Meta+z' : 'Control+z');
        await expect.poll(async () => (await saved(page)).items.map((it: any) => it.id)).toEqual(['a', 'u', 'x']);
        s = await saved(page);
        expect(s.items[1].media).toEqual({ src: 'images/h.webp', loop: true });
        expect(s.edges[0].curve).toBe(0.5);
    });

    test('R2-AC-1: 線の種類・太さを描く — 破線・点線・細い・太いは線の dasharray・太さ・太さに合わせた矢じりで、直線も曲線（同じ 2 つの間の束）も同じ。選ぶと 1 太く。ミニマップも同じ線で描く。欄の無い線は今までと同じ', async ({ page }) => {
        // ミニマップ（canvas 2D）の線の太さ・破線を記録する
        await page.addInitScript(() => {
            const w = window as any;
            w.__miniDash = [];
            w.__miniWidth = [];
            const proto = CanvasRenderingContext2D.prototype as any;
            const dash = proto.setLineDash;
            proto.setLineDash = function (seg: number[]) { w.__miniDash.push(seg.slice()); return dash.call(this, seg); };
            const d = Object.getOwnPropertyDescriptor(proto, 'lineWidth')!;
            Object.defineProperty(proto, 'lineWidth', { configurable: true, get: d.get, set(v: number) { w.__miniWidth.push(v); d.set!.call(this, v); } });
        });
        await setup(page, {
            version: 2, id: 'c', title: '',
            items: [
                { id: 'a', type: 'sticky', x: 40, y: 40, w: 120, h: 80 },
                { id: 'b', type: 'sticky', x: 400, y: 40, w: 120, h: 80 },
                { id: 'c', type: 'sticky', x: 400, y: 300, w: 120, h: 80 },
            ],
            edges: [
                { id: 'e1', from: 'a', to: 'b' },
                { id: 'e2', from: 'a', to: 'b', style: 'dashed', width: 'thick' },
                { id: 'e3', from: 'b', to: 'c', style: 'dotted', width: 'thin', fromEnd: 'arrow' },
            ],
        });
        const look = (id: string) => page.evaluate((eid) => {
            const g = document.querySelector(`.canvas-edge[data-edge-id="${eid}"]`)!;
            const line = g.querySelector('.canvas-edge-line') as SVGPathElement;
            const cs = getComputedStyle(line);
            return {
                style: g.getAttribute('data-style'), width: g.getAttribute('data-width'),
                strokeWidth: cs.strokeWidth, dash: cs.strokeDasharray, cap: cs.strokeLinecap,
                start: line.getAttribute('marker-start'), end: line.getAttribute('marker-end'), curved: /Q/.test(line.getAttribute('d') || ''),
            };
        }, id);
        expect(await look('e1')).toEqual({ style: 'solid', width: 'normal', strokeWidth: '2px', dash: 'none', cap: 'butt', start: null, end: 'url(#canvas-arrow)', curved: true });
        expect(await look('e2')).toEqual({ style: 'dashed', width: 'thick', strokeWidth: '4px', dash: '14px, 9px', cap: 'butt', start: null, end: 'url(#canvas-arrow-thick)', curved: true });
        expect(await look('e3')).toEqual({ style: 'dotted', width: 'thin', strokeWidth: '1px', dash: '0px, 4px', cap: 'round', start: 'url(#canvas-arrow-thin)', end: 'url(#canvas-arrow-thin)', curved: false });
        // 太さごとの矢じり（線の太さに比例する marker — 太い線は小さめ・細い線は大きめの比で）
        expect(await page.evaluate(() => ['canvas-arrow', 'canvas-arrow-thin', 'canvas-arrow-thick'].map((id) => {
            const m = document.getElementById(id);
            return m ? [m.getAttribute('markerWidth'), m.getAttribute('orient')] : null;
        }))).toEqual([['8', 'auto-start-reverse'], ['10', 'auto-start-reverse'], ['5', 'auto-start-reverse']]);
        // 選んだ線は 1 太く
        await page.evaluate(() => (window as any).FractalCanvas.focusItem('e2'));
        await expect.poll(async () => (await look('e2')).strokeWidth).toBe('5px');
        await page.evaluate(() => (window as any).FractalCanvas.focusItem('e3'));
        await expect.poll(async () => (await look('e3')).strokeWidth).toBe('2px');
        // ミニマップ: 破線 [4, 3]・点線 [1, 2]・実線 []、太さ 2（太い）・0.5（細い）・1
        await expect.poll(() => page.evaluate(() => (window as any).__miniDash.map((d: number[]) => d.join(',')))).toEqual(expect.arrayContaining(['', '4,3', '1,2']));
        expect(await page.evaluate(() => (window as any).__miniWidth)).toEqual(expect.arrayContaining([1, 2, 0.5]));
    });
});
