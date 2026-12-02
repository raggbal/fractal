/**
 * canvas-paste-link.spec.ts — 貼り付けでリンクカード・付箋・画像を置く（spec 20261201-1713-canvas / AC-11・D8・D5）
 *
 * webview 側の検証。パス → In-App リンクの変換は host（resolveCanvasPastePaths → 'canvasPastePathsResolved'）
 * で行い、テスト bridge は __testApi.setPathStubs の表で答える（host 側の変換は test/unit/canvas-path-to-link.spec.ts）。
 * paste イベントは本番と同じく canvas の root に ClipboardEvent を送る。
 */
import { test, expect, Page } from '@playwright/test';

async function setup(page: Page) {
    await page.goto('/standalone-canvas.html');
    await page.waitForFunction(() => (window as any).__testApi?.ready);
    await page.evaluate(() => { (window as any).__testApi.initCanvas(''); });
    await page.locator('.canvas-root').focus();
}

async function pasteText(page: Page, text: string) {
    await page.evaluate((t) => {
        const dt = new DataTransfer();
        dt.setData('text/plain', t);
        document.querySelector('.canvas-root')!.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
    }, text);
}

const saved = (page: Page) => page.evaluate(() => (window as any).__testApi.getSaved());

test.describe('canvas paste', () => {
    test('AC-11: In-App リンクと md / .out のパス（絶対パス・file://・複数行）を貼るとカードが並び、link は fractal:// になる', async ({ page }) => {
        await setup(page);
        await page.evaluate(() => (window as any).__testApi.setPathStubs({
            '/Users/me/Notes/n1/a.md': 'fractal://note/n1/md/mdA',
            'file:///Users/me/Notes/n1/b.out': 'fractal://note/n1/outB',
        }));
        await pasteText(page, 'fractal://note/n1/md/direct\n/Users/me/Notes/n1/a.md\r\nfile:///Users/me/Notes/n1/b.out\n');
        await expect.poll(async () => (await saved(page))?.items?.length).toBe(3);
        const s = await saved(page);
        expect(s.items.map((i: any) => [i.type, i.link])).toEqual([
            ['link', 'fractal://note/n1/md/direct'],
            ['link', 'fractal://note/n1/md/mdA'],
            ['link', 'fractal://note/n1/outB'],
        ]);
        // 並べて置く（重ならない）
        const xs = s.items.map((i: any) => i.x);
        expect(new Set(xs).size).toBe(3);
        // host に渡したのはパスだけ
        const req = (await page.evaluate(() => (window as any).__testApi.messages)).filter((m: any) => m.type === 'resolveCanvasPastePaths');
        expect(req).toHaveLength(1);
        expect(req[0].paths).toEqual(['/Users/me/Notes/n1/a.md', 'file:///Users/me/Notes/n1/b.out']);
    });

    test('AC-11: note に無いパスは文字の付箋になる。普通の文字も付箋。fractal:// だけなら host に問い合わせない', async ({ page }) => {
        await setup(page);
        await page.evaluate(() => (window as any).__testApi.setPathStubs({ '/n/a.md': 'fractal://note/n/md/a' }));
        await pasteText(page, '/n/a.md\n/tmp/outside.md');
        await expect.poll(async () => (await saved(page))?.items?.length).toBe(2);
        let s = await saved(page);
        expect(s.items[0]).toMatchObject({ type: 'link', link: 'fractal://note/n/md/a' });
        expect(s.items[1]).toMatchObject({ type: 'sticky', text: '/tmp/outside.md' });

        await pasteText(page, 'ただのメモ\n/n/a.md');
        await expect.poll(async () => (await saved(page))?.items?.length).toBe(3);
        s = await saved(page);
        expect(s.items[2]).toMatchObject({ type: 'sticky', text: 'ただのメモ\n/n/a.md' });

        await page.evaluate(() => { (window as any).__testApi.messages.length = 0; });
        await pasteText(page, 'fractal://note/n/canvas/cv1');
        await expect.poll(async () => (await saved(page))?.items?.length).toBe(4);
        expect((await saved(page)).items[3]).toMatchObject({ type: 'link', link: 'fractal://note/n/canvas/cv1' });
        const req = (await page.evaluate(() => (window as any).__testApi.messages)).filter((m: any) => m.type === 'resolveCanvasPastePaths');
        expect(req).toHaveLength(0);
    });

    test('AC-11: Fractal の「In-App リンクをコピー」の形（[タイトル](fractal://…)）・<fractal://…> を貼るとリンクカードになる（タイトルは持たない）', async ({ page }) => {
        await setup(page);
        // ツリー・outliner の node・サイドパネルの「In-App リンクをコピー」は [title](link) を書く（notes-file-panel.js / outliner.js）
        await pasteText(page, '[議事録](fractal://note/n/md/a)');
        await expect.poll(async () => (await saved(page))?.items?.length).toBe(1);
        expect((await saved(page)).items[0]).toMatchObject({ type: 'link', link: 'fractal://note/n/md/a' });
        expect(JSON.stringify(await saved(page))).not.toContain('議事録');

        // 複数行（node のリンク・page・id に括弧・<…>）もまとめてカードに。host には問い合わせない
        await page.evaluate(() => { (window as any).__testApi.messages.length = 0; });
        await pasteText(page, '[企画 (案)](fractal://note/n/out-1/node-9)\n[ページ](fractal://note/n/out-1/page/p1)\n<fractal://note/n/canvas/cv(2)>\n[括弧](fractal://note/My(Notes)/md/x)');
        await expect.poll(async () => (await saved(page))?.items?.length).toBe(5);
        expect((await saved(page)).items.slice(1).map((i: any) => [i.type, i.link])).toEqual([
            ['link', 'fractal://note/n/out-1/node-9'],
            ['link', 'fractal://note/n/out-1/page/p1'],
            ['link', 'fractal://note/n/canvas/cv(2)'],
            ['link', 'fractal://note/My(Notes)/md/x'],
        ]);
        const req = (await page.evaluate(() => (window as any).__testApi.messages)).filter((m: any) => m.type === 'resolveCanvasPastePaths');
        expect(req).toHaveLength(0);

        // 文章の中のリンク・fractal 以外の md リンクは文字のまま付箋
        await pasteText(page, '詳しくは [議事録](fractal://note/n/md/a) を見る');
        await pasteText(page, '[外](https://example.com)');
        await expect.poll(async () => (await saved(page))?.items?.length).toBe(7);
        expect((await saved(page)).items.slice(5).map((i: any) => [i.type, i.text])).toEqual([
            ['sticky', '詳しくは [議事録](fractal://note/n/md/a) を見る'],
            ['sticky', '[外](https://example.com)'],
        ]);
    });

    test('AC-11: 画像を貼ると host に保存を頼み、返った相対パスで画像の item を置く', async ({ page }) => {
        await setup(page);
        await page.evaluate(async () => {
            // 2x1 の PNG
            const b64 = 'iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAIAAAB7QOjdAAAAD0lEQVR4nGP4z8DAwPAfAAcAAf9+CLHQAAAAAElFTkSuQmCC';
            const bin = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
            const dt = new DataTransfer();
            dt.items.add(new File([bin], 'shot.png', { type: 'image/png' }));
            document.querySelector('.canvas-root')!.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
        });
        await expect.poll(async () => (await saved(page))?.items?.length).toBe(1);
        const s = await saved(page);
        expect(s.items[0]).toMatchObject({ type: 'image', src: 'images/pasted-1.png' });
        expect(s.items[0].w / s.items[0].h).toBeCloseTo(2, 1);
        const msg = (await page.evaluate(() => (window as any).__testApi.messages)).find((m: any) => m.type === 'saveCanvasImage');
        expect(msg.fileName).toBe('shot.png');
        expect(msg.dataUrl).toMatch(/^data:image\/png;base64,/);
        await expect(page.locator('.canvas-item--image img')).toHaveAttribute('src', 'https://canvas.test/base/images/pasted-1.png');
    });
});
