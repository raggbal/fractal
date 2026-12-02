/**
 * canvas-viewport.spec.ts — パン・ズーム・範囲選択・複数選択の移動・コピー貼り付け
 * （spec 20261201-1713-canvas / AC-3）
 */
import { test, expect, Page } from '@playwright/test';

function board() {
    return {
        version: 1, id: 'c', title: '',
        items: [
            { id: 'a', type: 'sticky', x: 100, y: 100, w: 120, h: 80, text: 'A', color: 'yellow' },
            { id: 'b', type: 'sticky', x: 260, y: 100, w: 120, h: 80, text: 'B', color: 'pink' },
            { id: 'c', type: 'shape', x: 600, y: 400, w: 120, h: 80, text: 'C', color: 'blue', shape: 'ellipse' },
        ],
        edges: [{ id: 'e', from: 'a', to: 'b', label: 'ab' }],
    };
}

async function setup(page: Page, data: unknown = board()) {
    await page.goto('/standalone-canvas.html');
    await page.waitForFunction(() => (window as any).__testApi?.ready);
    await page.evaluate((d) => { (window as any).__testApi.initCanvas(d); }, data as any);
}

const view = (page: Page) => page.evaluate(() => (window as any).__testApi.getView());
const saved = (page: Page) => page.evaluate(() => (window as any).__testApi.getSaved());

async function vpBox(page: Page) { return (await page.locator('.canvas-viewport').boundingBox())!; }

/**
 * VS Code（Electron）の webview の Cmd+X を真似る: pre/index.html の handleInnerKeydown は keydown を止め（既定の cut を起こさない）、
 * workbench の往復の後で execCommand('cut') を返す = delayMs 後に focus の要素へ cut イベントが届く。書いた clipboard を返す
 */
async function cutLikeVsCodeElectron(page: Page, delayMs: number): Promise<string> {
    return page.evaluate((delay) => new Promise<string>((resolve) => {
        const onKey = (e: KeyboardEvent) => {
            if (!((e.metaKey || e.ctrlKey) && (e.key === 'x' || e.key === 'X'))) { return; }
            e.preventDefault();
            window.removeEventListener('keydown', onKey);
            setTimeout(() => {
                const dt = new DataTransfer();
                (document.activeElement || document.body).dispatchEvent(new ClipboardEvent('cut', { clipboardData: dt, bubbles: true, cancelable: true }));
                resolve(dt.getData('text/plain'));
            }, delay);
        };
        window.addEventListener('keydown', onKey);
        (document.querySelector('.canvas-root') as HTMLElement).dispatchEvent(new KeyboardEvent('keydown', { key: 'x', metaKey: true, bubbles: true, cancelable: true }));
    }), delayMs);
}

async function pasteText(page: Page, text: string) {
    await page.evaluate((t) => {
        const dt = new DataTransfer();
        dt.setData('text/plain', t);
        document.querySelector('.canvas-root')!.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
    }, text);
}

test.describe('canvas viewport', () => {
    test('AC-3: Cmd+ホイールのズームは 10〜400% に収まり、カーソルの下の点が動かない', async ({ page }) => {
        await setup(page);
        const vp = await vpBox(page);
        const cx = vp.x + 300, cy = vp.y + 250;
        await page.mouse.move(cx, cy);
        const before = await view(page);
        const worldBefore = { x: (300 - before.x) / before.scale, y: (250 - before.y) / before.scale };

        await page.keyboard.down('Meta');
        for (let i = 0; i < 40; i++) { await page.mouse.wheel(0, -200); }
        await page.keyboard.up('Meta');
        let v = await view(page);
        expect(v.scale).toBeCloseTo(4, 5);
        await expect(page.locator('.canvas-zoom-label')).toHaveText('400%');
        // カーソル位置に写る world の点は同じ
        expect((300 - v.x) / v.scale).toBeCloseTo(worldBefore.x, 3);
        expect((250 - v.y) / v.scale).toBeCloseTo(worldBefore.y, 3);

        await page.keyboard.down('Meta');
        for (let i = 0; i < 60; i++) { await page.mouse.wheel(0, 200); }
        await page.keyboard.up('Meta');
        v = await view(page);
        expect(v.scale).toBeCloseTo(0.1, 5);
        await expect(page.locator('.canvas-zoom-label')).toHaveText('10%');
        expect((300 - v.x) / v.scale).toBeCloseTo(worldBefore.x, 3);

        // ピンチ（ctrlKey 付きの wheel）も同じ経路
        await page.keyboard.down('Control');
        await page.mouse.wheel(0, -50);
        await page.keyboard.up('Control');
        expect((await view(page)).scale).toBeGreaterThan(0.1);
        // 表示位置はファイルに入れない（ズームしても保存しない）
        await page.waitForTimeout(400);
        expect(await saved(page)).toBeNull();
    });

    test('AC-3: 2 本指のスクロール・Space+ドラッグ・中ボタンのドラッグでパンする', async ({ page }) => {
        await setup(page);
        const vp = await vpBox(page);
        await page.mouse.move(vp.x + 400, vp.y + 300);
        const v0 = await view(page);
        await page.mouse.wheel(30, 50);
        await expect.poll(async () => { const v = await view(page); return [v.x - v0.x, v.y - v0.y]; }).toEqual([-30, -50]);

        const v1 = await view(page);
        await page.locator('.canvas-root').focus();
        await page.keyboard.down(' ');
        await page.mouse.move(vp.x + 500, vp.y + 500);
        await page.mouse.down();
        await page.mouse.move(vp.x + 560, vp.y + 540, { steps: 4 });
        await page.mouse.up();
        await page.keyboard.up(' ');
        let v = await view(page);
        expect([v.x - v1.x, v.y - v1.y]).toEqual([60, 40]);

        const v2 = v;
        // 中ボタン（item の上からでもパン）
        const a = (await page.locator('.canvas-item[data-id="a"]').boundingBox())!;
        await page.mouse.move(a.x + 10, a.y + 10);
        await page.mouse.down({ button: 'middle' });
        await page.mouse.move(a.x - 30, a.y + 30, { steps: 4 });
        await page.mouse.up({ button: 'middle' });
        v = await view(page);
        expect([v.x - v2.x, v.y - v2.y]).toEqual([-40, 20]);
        // item は動いていない
        await page.waitForTimeout(400);
        expect(await saved(page)).toBeNull();
    });

    test('AC-3: 空いた所のドラッグで範囲選択し、複数選択をまとめて動かす。shift+クリックで足す', async ({ page }) => {
        await setup(page);
        const vp = await vpBox(page);
        // a と b を囲む（c は外）
        await page.mouse.move(vp.x + 60, vp.y + 60);
        await page.mouse.down();
        await page.mouse.move(vp.x + 300, vp.y + 150, { steps: 5 });
        await expect(page.locator('.canvas-rubber')).toBeVisible();
        await page.mouse.up();
        await expect(page.locator('.canvas-rubber')).toBeHidden();
        await expect(page.locator('.canvas-item--selected')).toHaveCount(2);
        await expect(page.locator('.canvas-item[data-id="c"]')).not.toHaveClass(/canvas-item--selected/);

        // shift+クリックで c を足す
        await page.locator('.canvas-item[data-id="c"]').click({ modifiers: ['Shift'] });
        await expect(page.locator('.canvas-item--selected')).toHaveCount(3);
        // shift+クリックでもう一度押すと外れる
        await page.locator('.canvas-item[data-id="c"]').click({ modifiers: ['Shift'] });
        await expect(page.locator('.canvas-item--selected')).toHaveCount(2);

        // b を掴んで動かすと a も一緒に動く
        const b = (await page.locator('.canvas-item[data-id="b"]').boundingBox())!;
        await page.mouse.move(b.x + 20, b.y + 20);
        await page.mouse.down();
        await page.mouse.move(b.x + 60, b.y + 60, { steps: 3 });
        await page.mouse.move(b.x + 100, b.y + 70, { steps: 3 });
        await page.mouse.up();
        await expect.poll(async () => {
            const s = await saved(page);
            if (!s) { return null; }
            const pos = (id: string) => { const it = s.items.find((i: any) => i.id === id); return [it.x, it.y]; };
            return [pos('a'), pos('b'), pos('c')];
        }).toEqual([[180, 150], [340, 150], [600, 400]]);
        // 1 回の undo でまとめて戻る
        await page.keyboard.press('Meta+z');
        await expect.poll(async () => (await saved(page)).items.map((i: any) => [i.x, i.y])).toEqual([[100, 100], [260, 100], [600, 400]]);
    });

    test('AC-3: Cmd+C / Cmd+V で選んだ item（とその間の矢印）を新しい id で貼る', async ({ page }) => {
        await setup(page);
        await page.locator('.canvas-item[data-id="a"]').click();
        await page.locator('.canvas-item[data-id="b"]').click({ modifiers: ['Shift'] });
        await page.keyboard.press('Meta+c');
        await page.keyboard.press('Meta+v');
        await expect.poll(async () => (await saved(page))?.items?.length).toBe(5);
        const s = await saved(page);
        const pasted = s.items.slice(3);
        expect(pasted.map((i: any) => i.text)).toEqual(['A', 'B']);
        expect(pasted.map((i: any) => i.id)).not.toContain('a');
        expect(pasted[0]).toMatchObject({ x: 120, y: 120, color: 'yellow' });
        expect(s.edges).toHaveLength(2);
        const e2 = s.edges[1];
        expect([e2.from, e2.to]).toEqual([pasted[0].id, pasted[1].id]);
        expect(e2.label).toBe('ab');
        // 貼ったものが選ばれている
        await expect(page.locator('.canvas-item--selected')).toHaveCount(2);
        const allIds = [...s.items, ...s.edges].map((x: any) => x.id);
        expect(new Set(allIds).size).toBe(allIds.length);
    });

    for (const delay of [30, 300]) {
        test(`AC-3: Cmd+X は system clipboard に書いてから消す — VS Code（Electron）の cut の往復が ${delay}ms でも中身を失わず、貼ると戻る`, async ({ page }) => {
            await setup(page);
            await page.locator('.canvas-item[data-id="a"]').click();
            await page.locator('.canvas-item[data-id="b"]').click({ modifiers: ['Shift'] });
            const clip = await cutLikeVsCodeElectron(page, delay);
            expect(clip.startsWith('fractal-canvas-clip:'), `cut イベントで clipboard に書いていない: ${clip}`).toBe(true);
            await expect.poll(async () => (await saved(page))?.items?.map((i: any) => i.id)).toEqual(['c']);
            expect((await saved(page)).edges).toEqual([]);
            // 次の Cmd+V（system clipboard の中身）で戻る（新しい id）
            await pasteText(page, clip);
            await expect.poll(async () => (await saved(page))?.items?.map((i: any) => i.text)).toEqual(['C', 'A', 'B']);
            expect((await saved(page)).edges).toHaveLength(1);
        });
    }

    test('AC-3: Edit メニューの Cut（keydown の無い cut イベント）でも写して消す。Cmd+V の fallback の後に遅れて届いた同じ paste は二重に貼らない', async ({ page }) => {
        await setup(page);
        await page.locator('.canvas-item[data-id="c"]').click();
        const clip = await page.evaluate(() => {
            const dt = new DataTransfer();
            document.querySelector('.canvas-root')!.dispatchEvent(new ClipboardEvent('cut', { clipboardData: dt, bubbles: true, cancelable: true }));
            return dt.getData('text/plain');
        });
        expect(clip.startsWith('fractal-canvas-clip:')).toBe(true);
        await expect.poll(async () => (await saved(page))?.items?.map((i: any) => i.id)).toEqual(['a', 'b']);

        // VS Code の往復が fallback（120ms）より遅い Cmd+V: keydown の fallback が中のクリップボードを貼り、遅れて同じ中身の paste が届く
        await page.evaluate(() => {
            const onKey = (e: KeyboardEvent) => { if ((e.metaKey || e.ctrlKey) && e.key === 'v') { e.preventDefault(); window.removeEventListener('keydown', onKey); } };
            window.addEventListener('keydown', onKey);
            (document.querySelector('.canvas-root') as HTMLElement).dispatchEvent(new KeyboardEvent('keydown', { key: 'v', metaKey: true, bubbles: true, cancelable: true }));
        });
        await page.waitForTimeout(300);
        await pasteText(page, clip);
        await page.waitForTimeout(500);
        expect((await saved(page)).items.map((i: any) => i.text)).toEqual(['A', 'B', 'C']);
    });

    test('AC-3: ミニマップのクリックで表示位置が動く', async ({ page }) => {
        await setup(page);
        await expect(page.locator('.canvas-minimap-canvas')).toBeVisible();
        const v0 = await view(page);
        const mb = (await page.locator('.canvas-minimap-canvas').boundingBox())!;
        await page.mouse.click(mb.x + mb.width - 10, mb.y + mb.height - 10);
        const v1 = await view(page);
        expect(v1.x === v0.x && v1.y === v0.y).toBe(false);
        expect(v1.scale).toBe(v0.scale);
    });
});
