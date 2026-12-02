/**
 * canvas-link-card.spec.ts — リンクカード（spec 20261201-1713-canvas / AC-4・D2・D7）
 *
 * webview 側: hostBridge.resolveCanvasLinks → 'canvasLinksResolved' で元のタイトル・冒頭を出す。
 * テスト bridge は __testApi.setLinkStubs の表で答える（未登録 = missing）。
 */
import { test, expect, Page } from '@playwright/test';

const MD = 'fractal://note/Work/md/md-1';
const OUT = 'fractal://note/Work/out-1';
const GONE = 'fractal://note/Work/md/deleted';

function board() {
    return {
        version: 1, id: 'c', title: '',
        items: [
            { id: 'lm', type: 'link', x: 40, y: 40, w: 260, h: 104, link: MD },
            { id: 'lo', type: 'link', x: 340, y: 40, w: 260, h: 104, link: OUT },
            { id: 'lg', type: 'link', x: 40, y: 200, w: 260, h: 104, link: GONE },
        ],
        edges: [],
    };
}

async function setup(page: Page) {
    await page.goto('/standalone-canvas.html');
    await page.waitForFunction(() => (window as any).__testApi?.ready);
    await page.evaluate(({ md, out }) => {
        (window as any).__testApi.setLinkStubs({
            [md]: { title: '議事録 12/1', excerpt: '決まったこと: キャンバスを足す', kind: 'md' },
            [out]: { title: '企画アウトライン', excerpt: '', kind: 'out' },
        });
    }, { md: MD, out: OUT });
    await page.evaluate((d) => { (window as any).__testApi.initCanvas(d); }, board() as any);
}

const messages = (page: Page) => page.evaluate(() => (window as any).__testApi.messages);

test.describe('canvas link card', () => {
    test('AC-4: md・.out のカードに元のタイトル（md は冒頭も）が出て、元が無いと「見つかりません」でカードは残る', async ({ page }) => {
        await setup(page);
        const md = page.locator('.canvas-item[data-id="lm"]');
        const out = page.locator('.canvas-item[data-id="lo"]');
        const gone = page.locator('.canvas-item[data-id="lg"]');
        await expect(md.locator('.canvas-link-title')).toHaveText('議事録 12/1');
        await expect(md.locator('.canvas-link-excerpt')).toHaveText('決まったこと: キャンバスを足す');
        await expect(out.locator('.canvas-link-title')).toHaveText('企画アウトライン');
        await expect(gone.locator('.canvas-link-title')).toHaveText('見つかりません');
        await expect(gone).toHaveClass(/canvas-item--missing/);

        // 1 回の問い合わせでまとめて引く（D2: 開くたびに元から引き直す）
        const reqs = (await messages(page)).filter((m: any) => m.type === 'resolveCanvasLinks');
        expect(reqs).toHaveLength(1);
        expect(reqs[0].urls.sort()).toEqual([MD, OUT, GONE].sort());

        // 見つからないカードも、編集しても消えない。タイトルはファイルに入らない
        const gb = (await gone.boundingBox())!;
        await page.mouse.move(gb.x + 20, gb.y + 20);
        await page.mouse.down();
        await page.mouse.move(gb.x + 60, gb.y + 40, { steps: 3 });
        await page.mouse.up();
        await expect.poll(async () => (await page.evaluate(() => (window as any).__testApi.getSaved()))?.items?.length).toBe(3);
        const s = await page.evaluate(() => (window as any).__testApi.getSaved());
        expect(s.items.find((i: any) => i.id === 'lg')).toEqual({ id: 'lg', type: 'link', x: 80, y: 220, w: 260, h: 104, link: GONE });
        expect(JSON.stringify(s)).not.toContain('議事録');

        // 元が戻ったら引き直して出る
        await page.evaluate((g) => {
            const api = (window as any).__testApi;
            api.linkStubs[g] = { title: '復活した md', excerpt: '', kind: 'md' };
            api.sendHostMessage({ type: 'canvasRefreshLinks' });
        }, GONE);
        await expect(gone.locator('.canvas-link-title')).toHaveText('復活した md');
        await expect(gone).not.toHaveClass(/canvas-item--missing/);
    });

    test('AC-4: ダブルクリックで元を開く（openLink に fractal:// が渡る）。Cmd+クリックは新しいタブ', async ({ page }) => {
        await setup(page);
        await expect(page.locator('.canvas-item[data-id="lm"] .canvas-link-title')).toHaveText('議事録 12/1');
        await page.locator('.canvas-item[data-id="lm"]').dblclick();
        await expect.poll(async () => (await messages(page)).filter((m: any) => m.type === 'openLink')).toEqual([{ type: 'openLink', href: MD }]);

        await page.locator('.canvas-item[data-id="lo"]').click({ modifiers: ['Meta'] });
        await expect.poll(async () => (await messages(page)).filter((m: any) => m.type === 'openCanvasLinkInNewTab')).toEqual([{ type: 'openCanvasLinkInNewTab', href: OUT }]);
        // 見つからないカードのダブルクリックも host へ渡す（host がエラーを出す）。付箋はできない
        await page.locator('.canvas-item[data-id="lg"]').dblclick();
        await expect.poll(async () => (await messages(page)).filter((m: any) => m.type === 'openLink').length).toBe(2);
        await page.waitForTimeout(400);
        const s = await page.evaluate(() => (window as any).__testApi.getSaved());
        expect(s).toBeNull();
    });

    test('AC-4: host の canvasInsertLinks（ツリーの D&D・「リンクを置く」）でカードが置かれ、fractal:// 以外は置かない', async ({ page }) => {
        await setup(page);
        await page.evaluate((md) => (window as any).__testApi.sendHostMessage({
            type: 'canvasInsertLinks', urls: [md, 'javascript:alert(1)', 'https://example.com'], clientX: 500, clientY: 400,
        }), MD);
        await expect.poll(async () => (await page.evaluate(() => (window as any).__testApi.getSaved()))?.items?.length).toBe(4);
        const s = await page.evaluate(() => (window as any).__testApi.getSaved());
        expect(s.items[3]).toMatchObject({ type: 'link', link: MD });
        await expect(page.locator(`.canvas-item[data-id="${s.items[3].id}"] .canvas-link-title`)).toHaveText('議事録 12/1');
    });

    test('AC-4: link が fractal:// でないカード（ファイル・貼った clip から来る）はダブルクリック・Cmd+クリックでも host に渡さない（D2 — OS で開かせない）', async ({ page }) => {
        await setup(page);
        const evil = ['file:///Applications/Calculator.app', 'vscode://settings/x', 'https://example.com/x', 'javascript:alert(1)'];
        await page.evaluate((links) => (window as any).__testApi.initCanvas({
            version: 1, id: 'c', title: '',
            items: links.map((l: string, i: number) => ({ id: 'x' + i, type: 'link', x: 40 + i * 280, y: 40, w: 260, h: 104, link: l })),
            edges: [],
        }), evil);
        for (let i = 0; i < evil.length; i++) {
            const card = page.locator(`.canvas-item[data-id="x${i}"]`);
            await expect(card).toBeVisible();
            await card.dblclick();
            await card.click({ modifiers: ['Meta'] });
        }
        await page.waitForTimeout(300);
        const opened = (await messages(page)).filter((m: any) => m.type === 'openLink' || m.type === 'openCanvasLinkInNewTab');
        expect(opened).toEqual([]);
        // 貼った clip（fractal-canvas-clip:）で入ったカードも同じ
        await page.evaluate(() => {
            const frag = { items: [{ id: 'p', type: 'link', x: 0, y: 300, w: 260, h: 104, link: 'file:///bin/sh' }], edges: [] };
            const dt = new DataTransfer();
            dt.setData('text/plain', 'fractal-canvas-clip:' + JSON.stringify(frag));
            document.querySelector('.canvas-root')!.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
        });
        const pasted = page.locator('.canvas-item--link').nth(evil.length);
        await expect(pasted).toBeVisible();
        await pasted.dblclick();
        await page.waitForTimeout(200);
        expect((await messages(page)).filter((m: any) => m.type === 'openLink' || m.type === 'openCanvasLinkInNewTab')).toEqual([]);
    });
});
