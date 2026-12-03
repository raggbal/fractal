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

    test('AC-11: 画像のファイルのパスを貼ると、host が images/ へ写した src で画像の item を置く（元の縦横比の大きさ・貼った所が真ん中）。md のパス・画像・ほかの文字が混ざっても並べて置き、写せなかった画像は置かずに知らせる', async ({ page }) => {
        await serveCanvasImages(page);
        await setup(page);
        await page.evaluate(() => (window as any).__testApi.setPathStubs({
            '/Users/me/Desktop/shot.png': { imageSrc: 'images/shot.png' },
            'file:///Users/me/Desktop/wide%20one.png': { imageSrc: 'images/wide one.png' },
            '/Users/me/Notes/n1/a.md': 'fractal://note/n1/md/mdA',
            '/Users/me/Desktop/huge.png': { imageError: 'too-large' },
        }));
        // 1 枚: 画像の item（2x1 の画像 → 縦横比 2:1）。host に渡したのはパス
        await pasteText(page, '/Users/me/Desktop/shot.png');
        await expect.poll(async () => (await saved(page))?.items?.length).toBe(1);
        let s = await saved(page);
        expect(s.items[0]).toMatchObject({ type: 'image', src: 'images/shot.png', w: 64, h: 32 });
        const c = await page.evaluate(() => { const v = (window as any).__testApi.getView(); const r = document.querySelector('.canvas-viewport')!.getBoundingClientRect(); return { x: (r.width / 2 - v.x) / v.scale, y: (r.height / 2 - v.y) / v.scale }; });
        expectNear(s.items[0].x + s.items[0].w / 2, c.x);   // 位置は整数に丸める（±1）
        expectNear(s.items[0].y + s.items[0].h / 2, c.y);
        await expect(page.locator('.canvas-item--image img')).toHaveAttribute('src', 'https://canvas.test/base/images/shot.png');
        await expect.poll(() => page.evaluate(() => (document.querySelector('.canvas-item--image img') as HTMLImageElement).naturalWidth)).toBe(2);
        let req = (await page.evaluate(() => (window as any).__testApi.messages)).filter((m: any) => m.type === 'resolveCanvasPastePaths');
        expect(req.map((m: any) => m.paths)).toEqual([['/Users/me/Desktop/shot.png']]);
        expect((await page.evaluate(() => (window as any).__testApi.messages)).filter((m: any) => m.type === 'saveCanvasImage')).toHaveLength(0);

        // 混ざった複数行: リンクカード → その下に画像 → その下に残りの文字の付箋。大きすぎた画像は置かない（文字の付箋にもしない）
        await pasteText(page, '/Users/me/Notes/n1/a.md\nfile:///Users/me/Desktop/wide%20one.png\n/Users/me/Desktop/huge.png\n/tmp/outside.txt');
        await expect.poll(async () => (await saved(page))?.items?.length).toBe(4);
        s = await saved(page);
        const [link, img, st] = s.items.slice(1);
        expect([link.type, link.link]).toEqual(['link', 'fractal://note/n1/md/mdA']);
        expect(img).toMatchObject({ type: 'image', src: 'images/wide one.png', w: 64, h: 32 });
        expect(st).toMatchObject({ type: 'sticky', text: '/tmp/outside.txt' });
        expect(JSON.stringify(s)).not.toContain('huge.png');
        expect(img.y).toBeGreaterThanOrEqual(link.y + link.h);
        expect(st.y).toBeGreaterThanOrEqual(img.y + img.h);
        expectNear(img.x + img.w / 2, link.x + link.w / 2);
        await expect(page.locator('.canvas-notice')).toBeVisible();
        await expect(page.locator('.canvas-notice')).toHaveText('画像が大きすぎます（最大 20MB）。');
        await expect(page.locator('.canvas-item--selected')).toHaveCount(3);
        // 名前の空白は URL では encode する
        await expect(page.locator(`.canvas-item[data-id="${img.id}"] img`)).toHaveAttribute('src', 'https://canvas.test/base/images/wide%20one.png');
        req = (await page.evaluate(() => (window as any).__testApi.messages)).filter((m: any) => m.type === 'resolveCanvasPastePaths');
        expect(req[1].paths).toEqual(['/Users/me/Notes/n1/a.md', 'file:///Users/me/Desktop/wide%20one.png', '/Users/me/Desktop/huge.png', '/tmp/outside.txt']);
    });

    test('AC-11: VS Code の Explorer から画像のファイルを落とすと（text/uri-list）、落とした所に画像を並べて置く（1 回の undo）。読めない画像は既定の大きさ', async ({ page }) => {
        await serveCanvasImages(page);
        await setup(page);
        await page.evaluate(() => (window as any).__testApi.setPathStubs({
            'file:///Users/me/proj/a.png': { imageSrc: 'images/a.png' },
            'file:///Users/me/proj/b.png': { imageSrc: 'images/b.png' },
            'file:///Users/me/proj/gone.png': { imageSrc: 'images/gone.png' },   // 配っていない = 読めない
        }));
        const vp = (await page.locator('.canvas-viewport').boundingBox())!;
        const at = { x: vp.x + 300, y: vp.y + 260 };
        await page.evaluate(({ at }) => {
            const dt = new DataTransfer();
            // VS Code の Explorer の D&D（Shift）: text/uri-list に file:// の URL を CRLF で並べる（# はコメント）
            dt.setData('text/uri-list', '# from VS Code\r\nfile:///Users/me/proj/a.png\r\nfile:///Users/me/proj/b.png\r\nfile:///Users/me/proj/gone.png');
            const el = document.querySelector('.canvas-viewport')!;
            for (const t of ['dragenter', 'dragover', 'drop']) {
                el.dispatchEvent(new DragEvent(t, { bubbles: true, cancelable: true, dataTransfer: dt, clientX: at.x, clientY: at.y }));
            }
        }, { at });
        await expect.poll(async () => (await saved(page))?.items?.length).toBe(3);
        const s = await saved(page);
        expect(s.items.map((i: any) => [i.type, i.src, i.w, i.h])).toEqual([
            ['image', 'images/a.png', 64, 32], ['image', 'images/b.png', 64, 32], ['image', 'images/gone.png', 240, 180],
        ]);
        const req = (await page.evaluate(() => (window as any).__testApi.messages)).filter((m: any) => m.type === 'resolveCanvasPastePaths');
        expect(req.map((m: any) => m.paths)).toEqual([['file:///Users/me/proj/a.png', 'file:///Users/me/proj/b.png', 'file:///Users/me/proj/gone.png']]);
        // 1 行に左から並べ、行の真ん中が落とした所（world 座標）
        const v = await page.evaluate(() => (window as any).__testApi.getView());
        const wx = (at.x - vp.x - v.x) / v.scale;
        const wy = (at.y - vp.y - v.y) / v.scale;
        const [a, b, g] = s.items;
        expect(a.y).toBe(b.y);
        expect(b.x).toBe(a.x + a.w + 20);
        expect(g.x).toBe(b.x + b.w + 20);
        expectNear((a.x + g.x + g.w) / 2, wx);
        expectNear(a.y + 180 / 2, wy);   // 行の高さ（いちばん高い画像）の真ん中
        // 1 回の undo でまとめて消える
        await page.locator('.canvas-root').focus();
        await page.keyboard.press('Meta+z');
        await expect.poll(async () => (await saved(page))?.items?.length).toBe(0);
    });
});

/** 位置は整数に丸めて置く — 1 px まで違ってよい */
function expectNear(actual: number, expected: number) {
    expect(Math.abs(actual - expected), `${actual} ≈ ${expected}`).toBeLessThanOrEqual(1);
}

/** standalone の imageBaseUri（https://canvas.test/base）の images/ を配る（2x1 の PNG。gone.png は 404 = 読めない） */
async function serveCanvasImages(page: Page) {
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAIAAAB7QOjdAAAAD0lEQVR4nGP4z8DAwPAfAAcAAf9+CLHQAAAAAElFTkSuQmCC', 'base64');
    await page.route('https://canvas.test/base/images/**', (route) => {
        if (/gone\.png$/.test(route.request().url())) { return route.fulfill({ status: 404, body: '' }); }
        return route.fulfill({ status: 200, contentType: 'image/png', body: png });
    });
}
