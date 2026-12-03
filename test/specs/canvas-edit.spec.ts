/**
 * canvas-edit.spec.ts — standalone canvas の編集（spec 20261201-1713-canvas / AC-2・AC-8）
 *
 * ハーネス: test/build-standalone-canvas.js → test/html/standalone-canvas.html
 * 保存は hostBridge.saveCanvas（テスト bridge が __testApi.saves に記録）を本番と同じ経路で通す。
 */
import { test, expect, Page } from '@playwright/test';

async function setup(page: Page, data: unknown = '') {
    await page.goto('/standalone-canvas.html');
    await page.waitForFunction(() => (window as any).__testApi?.ready);
    await page.evaluate((d) => { (window as any).__testApi.initCanvas(d); }, data as any);
}

const saved = (page: Page) => page.evaluate(() => (window as any).__testApi.getSaved());
const savesCount = (page: Page) => page.evaluate(() => (window as any).__testApi.saves.length);

/**
 * window の keydown（bubble）を記録する = VS Code の webview の転送（pre/index.html の handleInnerKeydown は contentWindow の
 * keydown を workbench へ送る）と、Notes の document の受け口に届くキーの代わり。修飾キーだけの keydown は数えない
 */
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

const selection = (page: Page): Promise<{ items: string[]; edges: string[] }> => page.evaluate(() => (window as any).FractalCanvas.getSelection());

/** 矢印の線の真ん中（world 座標 — 正典 CanvasRender.edgeMidpoint。束になった矢印は曲線の上） */
const edgeMid = (page: Page, id: string): Promise<{ x: number; y: number } | null> => page.evaluate((eid) => {
    const w = window as any;
    const doc = w.FractalCanvas.getDoc();
    return w.CanvasRender.edgeMidpoint(doc, doc.edges.find((e: any) => e.id === eid));
}, id);

/** world 座標の点の画面の位置（今の表示位置・倍率で） */
async function screenOf(page: Page, p: { x: number; y: number }) {
    const vp = (await page.locator('.canvas-viewport').boundingBox())!;
    const v = await page.evaluate(() => (window as any).__testApi.getView());
    return { x: vp.x + v.x + p.x * v.scale, y: vp.y + v.y + p.y * v.scale };
}

/** 矢印の線の真ん中をクリックする（shift で足す） */
async function clickEdge(page: Page, id: string, shift = false) {
    const s = await screenOf(page, (await edgeMid(page, id))!);
    if (shift) { await page.keyboard.down('Shift'); }
    await page.mouse.click(s.x, s.y);
    if (shift) { await page.keyboard.up('Shift'); }
}

/** item を選び、矢印のハンドル（青い丸）を world 座標の to までドラッグして離す */
async function dragConnect(page: Page, fromId: string, to: { x: number; y: number }) {
    await page.locator(`.canvas-item[data-id="${fromId}"]`).click();
    const hb = (await page.locator('.canvas-connect-handle').boundingBox())!;
    await page.mouse.move(hb.x + hb.width / 2, hb.y + hb.height / 2);
    await page.mouse.down();
    const s = await screenOf(page, to);
    await page.mouse.move(s.x, s.y, { steps: 6 });
    await page.mouse.up();
}

/** 2x1 の PNG（画像の貼り付け） */
const PNG_B64 = 'iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAIAAAB7QOjdAAAAD0lEQVR4nGP4z8DAwPAfAAcAAf9+CLHQAAAAAElFTkSuQmCC';

/** 付箋 2 枚（a・b）のキャンバス */
const twoStickies = () => ({
    version: 1, id: 'c', title: '',
    items: [
        { id: 'a', type: 'sticky', x: 100, y: 100, w: 120, h: 80, text: 'A', color: 'yellow' },
        { id: 'b', type: 'sticky', x: 260, y: 100, w: 120, h: 80, text: 'B', color: 'pink' },
    ],
    edges: [],
});

/**
 * VS Code（Electron）の webview の Cmd+V を真似る: pre/index.html の handleInnerKeydown は Cmd+V の keydown を止め（既定の paste を
 * 起こさない — canvas の fallback が中のクリップボードを貼る）、workbench の往復の後で system clipboard の中身の paste イベントを返す。
 * plan を渡すと keydown の afterMs 後にその中身を返す。渡さなければ test が window.__deliverLatePaste(payload) で返す。
 * 返す直前の doc の item の id を __itemsAtLatePaste に残す（fallback が本当に先に貼っていたか）
 */
async function interceptCmdVLikeVsCode(page: Page, plan?: { afterMs: number; payload: { text?: string; png?: boolean } }) {
    await page.evaluate(({ plan, b64 }) => {
        const w = window as any;
        w.__latePastePlan = plan || null;
        w.__itemsAtLatePaste = null;
        w.__deliverLatePaste = (p: { text?: string; png?: boolean }) => {
            w.__itemsAtLatePaste = w.FractalCanvas.getDoc().items.map((i: any) => i.id);
            const dt = new DataTransfer();
            if (typeof p.text === 'string') { dt.setData('text/plain', p.text); }
            if (p.png) { dt.items.add(new File([Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))], 'shot.png', { type: 'image/png' })); }
            (document.activeElement || document.body).dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
        };
        if (w.__cmdVWired) { return; }
        w.__cmdVWired = true;
        window.addEventListener('keydown', (e) => {
            if (!((e.metaKey || e.ctrlKey) && (e.key === 'v' || e.key === 'V'))) { return; }
            e.preventDefault();
            const pl = w.__latePastePlan;
            w.__latePastePlan = null;
            if (pl) { setTimeout(() => w.__deliverLatePaste(pl.payload), pl.afterMs); }
        });
    }, { plan: plan || null, b64: PNG_B64 });
}

const docIds = (page: Page): Promise<string[]> => page.evaluate(() => (window as any).FractalCanvas.getDoc().items.map((i: any) => i.id));
const docTypes = (page: Page): Promise<string[]> => page.evaluate(() => (window as any).FractalCanvas.getDoc().items.map((i: any) => i.type));

/** 画面に出ている item と保存された JSON の item が（位置・文字・数で）一致する */
async function expectScreenMatchesSaved(page: Page) {
    const s = await saved(page);
    const dom = await page.evaluate(() => Array.from(document.querySelectorAll('.canvas-items .canvas-item')).map((n) => {
        const e = n as HTMLElement;
        return {
            id: e.dataset.id, x: parseFloat(e.style.left), y: parseFloat(e.style.top),
            text: (e.querySelector('.canvas-item-text') as HTMLElement | null)?.textContent ?? null,
        };
    }));
    expect(dom.length).toBe(s.items.length);
    for (const it of s.items) {
        const d = dom.find((x) => x.id === it.id)!;
        expect(d).toBeTruthy();
        expect(d.x).toBe(it.x);
        expect(d.y).toBe(it.y);
        if (it.type === 'sticky') { expect(d.text).toBe(it.text); }
    }
    const domEdges = await page.locator('.canvas-edges .canvas-edge').count();
    expect(domEdges).toBe(s.edges.length);
}

test.describe('canvas edit', () => {
    test('AC-2: 付箋を置いて文字を書き、ドラッグで動かし、矢印でつなぎ、undo / redo すると画面と保存が一致する', async ({ page }) => {
        await setup(page);
        const vp = page.locator('.canvas-viewport');
        const box = (await vp.boundingBox())!;

        // 1) 空いた所をダブルクリック → 付箋ができて編集に入る → 文字を書く
        await page.mouse.dblclick(box.x + 200, box.y + 200);
        const editing = page.locator('.canvas-item--editing .canvas-item-text');
        await expect(editing).toBeVisible();
        await page.keyboard.type('最初の付箋');
        await page.keyboard.press('Escape');
        await expect.poll(async () => (await saved(page))?.items?.[0]?.text).toBe('最初の付箋');
        let s = await saved(page);
        expect(s.version).toBe(1);
        expect(s.items).toHaveLength(1);
        expect(s.items[0].type).toBe('sticky');
        const firstId = s.items[0].id;
        const firstPos = { x: s.items[0].x, y: s.items[0].y };

        // 2) ツールバーから 2 枚目を置く（編集に入るので Escape で抜ける）
        await page.locator('[data-canvas-action="add-sticky"]').click();
        await page.keyboard.type('二枚目');
        await page.keyboard.press('Escape');
        await expect.poll(async () => (await saved(page))?.items?.length).toBe(2);

        // 3) 1 枚目をドラッグで動かす（+150, +100）
        const first = page.locator(`.canvas-item[data-id="${firstId}"]`);
        const fb = (await first.boundingBox())!;
        await page.mouse.move(fb.x + 20, fb.y + 20);
        await page.mouse.down();
        await page.mouse.move(fb.x + 90, fb.y + 70, { steps: 4 });
        await page.mouse.move(fb.x + 170, fb.y + 120, { steps: 4 });
        await page.mouse.up();
        await expect.poll(async () => {
            const it = (await saved(page)).items.find((i: any) => i.id === firstId);
            return [it.x - firstPos.x, it.y - firstPos.y];
        }).toEqual([150, 100]);

        // 4) 1 枚目を選んで矢印のハンドルから 2 枚目へドラッグ → edge
        s = await saved(page);
        const secondId = s.items.find((i: any) => i.id !== firstId).id;
        await first.click();
        const handle = page.locator('.canvas-connect-handle');
        await expect(handle).toBeVisible();
        const hb = (await handle.boundingBox())!;
        const sb = (await page.locator(`.canvas-item[data-id="${secondId}"]`).boundingBox())!;
        await page.mouse.move(hb.x + hb.width / 2, hb.y + hb.height / 2);
        await page.mouse.down();
        await page.mouse.move(sb.x + sb.width / 2, sb.y + sb.height / 2, { steps: 6 });
        await page.mouse.up();
        await expect.poll(async () => (await saved(page)).edges.length).toBe(1);
        s = await saved(page);
        expect(s.edges[0]).toMatchObject({ from: firstId, to: secondId });
        await expectScreenMatchesSaved(page);

        // 5) undo（矢印が消える）→ undo（移動が戻る）→ redo → redo
        await page.locator('.canvas-root').focus();
        await page.keyboard.press('Meta+z');
        await expect.poll(async () => (await saved(page)).edges.length).toBe(0);
        await expectScreenMatchesSaved(page);
        await page.keyboard.press('Meta+z');
        await expect.poll(async () => {
            const it = (await saved(page)).items.find((i: any) => i.id === firstId);
            return [it.x, it.y];
        }).toEqual([firstPos.x, firstPos.y]);
        await expectScreenMatchesSaved(page);
        await page.keyboard.press('Meta+Shift+z');
        await page.keyboard.press('Meta+Shift+z');
        await expect.poll(async () => (await saved(page)).edges.length).toBe(1);
        s = await saved(page);
        const moved = s.items.find((i: any) => i.id === firstId);
        expect([moved.x - firstPos.x, moved.y - firstPos.y]).toEqual([150, 100]);
        expect(moved.text).toBe('最初の付箋');
        await expectScreenMatchesSaved(page);

        // 6) Delete で item を消すと、指していた矢印も消える
        await page.locator(`.canvas-item[data-id="${secondId}"]`).click();
        await page.keyboard.press('Delete');
        await expect.poll(async () => (await saved(page)).items.length).toBe(1);
        expect((await saved(page)).edges).toEqual([]);
        await expectScreenMatchesSaved(page);
    });

    test('AC-2: 外からの updateData は読み直すが送り返さない。壊れた JSON は「開けません」で保存しない', async ({ page }) => {
        await setup(page, { version: 1, id: 'c', title: '', items: [{ id: 'a', type: 'sticky', x: 0, y: 0, w: 160, h: 120, text: '前' }], edges: [] });
        const ext = JSON.stringify({ version: 1, id: 'c', title: '', items: [{ id: 'a', type: 'sticky', x: 40, y: 0, w: 160, h: 120, text: '外で変えた' }], edges: [] }, null, 2) + '\n';
        await page.evaluate((c) => (window as any).__testApi.sendHostMessage({ type: 'updateData', content: c }), ext);
        await expect(page.locator('.canvas-item[data-id="a"] .canvas-item-text')).toHaveText('外で変えた');
        await page.waitForTimeout(500);
        expect(await savesCount(page)).toBe(0);

        await setup(page, '{"version":1,"items":[');
        // 文言は本物の ja の表（src/i18n/locales/ja.ts の canvasCannotOpen）
        await expect(page.locator('.canvas-banner')).toContainText('開けません');
        await page.mouse.dblclick(300, 300);
        await page.keyboard.type('x');
        await page.waitForTimeout(500);
        expect(await page.locator('.canvas-item').count()).toBe(0);
        expect(await savesCount(page)).toBe(0);

        // 未知の version: 読み取り専用で表示し、動かしても保存しない
        await setup(page, { version: 99, id: 'c', items: [{ id: 'z', type: 'sticky', x: 10, y: 10, w: 100, h: 100, text: '未来' }], edges: [] });
        await expect(page.locator('.canvas-banner')).toBeVisible();
        const z = page.locator('.canvas-item[data-id="z"]');
        await expect(z).toBeVisible();
        const zb = (await z.boundingBox())!;
        await page.mouse.move(zb.x + 10, zb.y + 10);
        await page.mouse.down();
        await page.mouse.move(zb.x + 80, zb.y + 80, { steps: 4 });
        await page.mouse.up();
        await page.keyboard.press('Delete');
        await page.waitForTimeout(500);
        expect(await savesCount(page)).toBe(0);
        await expect(z).toBeVisible();
    });

    test('AC-2: 図形・フレームを置き、色を変え、四隅で大きさを変え、矢印にラベルを付ける', async ({ page }) => {
        await setup(page, {
            version: 1, id: 'c', title: '',
            items: [
                { id: 'a', type: 'sticky', x: 40, y: 40, w: 120, h: 80, text: 'A', color: 'yellow' },
                { id: 'b', type: 'sticky', x: 400, y: 40, w: 120, h: 80, text: 'B', color: 'yellow' },
            ],
            edges: [{ id: 'e', from: 'a', to: 'b' }],
        });
        // 色
        await page.locator('.canvas-item[data-id="a"]').click();
        await page.locator('[data-canvas-action="color"]').click();
        await page.locator('.canvas-color-swatch[data-color="green"]').click();
        await expect.poll(async () => (await saved(page))?.items?.[0]?.color).toBe('green');
        // 右下の角で大きさを変える
        const se = page.locator('.canvas-resize-handle--se');
        const hb = (await se.boundingBox())!;
        await page.mouse.move(hb.x + hb.width / 2, hb.y + hb.height / 2);
        await page.mouse.down();
        await page.mouse.move(hb.x + hb.width / 2 + 60, hb.y + hb.height / 2 + 30, { steps: 4 });
        await page.mouse.up();
        await expect.poll(async () => { const it = (await saved(page)).items[0]; return [it.x, it.y, it.w, it.h]; }).toEqual([40, 40, 180, 110]);
        // 矢印をダブルクリックしてラベル
        const line = page.locator('.canvas-edge[data-edge-id="e"] .canvas-edge-hit');
        const lb = (await line.boundingBox())!;
        await page.mouse.dblclick(lb.x + lb.width / 2, lb.y + lb.height / 2);
        await expect(page.locator('.canvas-edge-editor')).toBeVisible();
        await page.keyboard.type('つぎへ');
        await page.keyboard.press('Enter');
        await expect.poll(async () => (await saved(page))?.edges?.[0]?.label).toBe('つぎへ');
        await expect(page.locator('.canvas-edge-label')).toHaveText('つぎへ');
        // 図形（ひし形）とフレーム。フレームは最背面に入る
        await page.locator('[data-canvas-action="add-shape"][data-shape="diamond"]').click();
        await page.locator('[data-canvas-action="add-frame"]').click();
        await expect.poll(async () => (await saved(page))?.items?.length).toBe(4);
        const s = await saved(page);
        expect(s.items[0].type).toBe('frame');
        expect(s.items[3]).toMatchObject({ type: 'shape', shape: 'diamond' });
        await expect(page.locator('.canvas-item--shape polygon')).toHaveCount(1);
    });

    test('AC-8: 付箋の文字に <img onerror> を書いても HTML として解釈されない（textContent）', async ({ page }) => {
        await setup(page);
        await page.evaluate(() => { (window as any).__xss = 0; });
        const payload = '<img src=x onerror="window.__xss=1"><b>太字</b>';
        const vp = (await page.locator('.canvas-viewport').boundingBox())!;
        await page.mouse.dblclick(vp.x + 250, vp.y + 250);
        await page.keyboard.type(payload);
        await page.keyboard.press('Escape');
        await expect.poll(async () => (await saved(page))?.items?.[0]?.text).toBe(payload);
        const item = page.locator('.canvas-item--sticky');
        await expect(item.locator('.canvas-item-text')).toHaveText(payload);
        expect(await item.locator('img, b').count()).toBe(0);
        await page.waitForTimeout(200);
        expect(await page.evaluate(() => (window as any).__xss)).toBe(0);

        // ファイルに入っていた場合（外から開いた / 読み直した）も同じ
        await page.evaluate(() => { (window as any).__xss = 0; });
        await page.evaluate((d) => (window as any).__testApi.initCanvas(d), {
            version: 1, id: 'c', title: '',
            items: [
                { id: 's', type: 'sticky', x: 0, y: 0, w: 200, h: 100, text: payload },
                { id: 'f', type: 'frame', x: 0, y: 200, w: 200, h: 100, text: payload },
                { id: 'l', type: 'link', x: 300, y: 0, w: 260, h: 104, link: 'fractal://note/f/md/x' },
            ],
            edges: [{ id: 'e', from: 's', to: 'l', label: payload }],
        } as any);
        await page.evaluate((p) => (window as any).__testApi.setLinkStubs({ 'fractal://note/f/md/x': { title: p, excerpt: p, kind: 'md' } }), payload);
        await page.evaluate(() => (window as any).__testApi.sendHostMessage({ type: 'canvasRefreshLinks' }));
        await expect(page.locator('.canvas-item[data-id="l"] .canvas-link-title')).toHaveText(payload);
        await page.waitForTimeout(200);
        expect(await page.locator('.canvas-root img, .canvas-root b').count()).toBe(0);
        await expect(page.locator('.canvas-edge-label')).toHaveText(payload);
        expect(await page.evaluate(() => (window as any).__xss)).toBe(0);
    });

    test('AC-8: 画像の src の ..・絶対パス・scheme は表示しない（note の外の画像を読まない — D5）', async ({ page }) => {
        await setup(page, {
            version: 1, id: 'c', title: '',
            items: [
                { id: 'ok', type: 'image', x: 0, y: 0, w: 100, h: 80, src: 'images/a.png' },
                { id: 'up', type: 'image', x: 120, y: 0, w: 100, h: 80, src: '../../Pictures/private.png' },
                { id: 'mid', type: 'image', x: 240, y: 0, w: 100, h: 80, src: 'images/../../x.png' },
                { id: 'win', type: 'image', x: 360, y: 0, w: 100, h: 80, src: 'images\\..\\..\\x.png' },
                { id: 'abs', type: 'image', x: 480, y: 0, w: 100, h: 80, src: '/etc/x.png' },
                { id: 'sch', type: 'image', x: 600, y: 0, w: 100, h: 80, src: 'https://example.com/x.png' },
            ],
            edges: [],
        });
        await expect(page.locator('.canvas-item[data-id="ok"] img')).toHaveAttribute('src', 'https://canvas.test/base/images/a.png');
        for (const id of ['up', 'mid', 'win', 'abs', 'sch']) {
            await expect(page.locator(`.canvas-item[data-id="${id}"] img`)).toHaveCount(0);
            await expect(page.locator(`.canvas-item[data-id="${id}"] .canvas-image-missing`)).toHaveText('画像を表示できません');
        }
    });

    test('AC-2: canvas が処理した undo / redo・ズーム・全選択・移動のキーは外（VS Code の webview の転送・Notes の document）へ流さない。host の canvasUndo / canvasRedo で canvas の履歴が動く', async ({ page }) => {
        await setup(page, { version: 1, id: 'c', title: '', items: [{ id: 'a', type: 'sticky', x: 0, y: 0, w: 160, h: 120, text: 'A' }], edges: [] });
        await recordWindowKeys(page);
        await page.locator('.canvas-item[data-id="a"]').click();
        await page.keyboard.press('ArrowRight');
        await expect.poll(async () => (await saved(page))?.items?.[0]?.x).toBe(1);
        await page.keyboard.press('Meta+z');
        await expect.poll(async () => (await saved(page))?.items?.[0]?.x).toBe(0);
        await page.keyboard.press('Meta+Shift+z');
        await expect.poll(async () => (await saved(page))?.items?.[0]?.x).toBe(1);
        await page.keyboard.press('Meta+y');
        await page.keyboard.press('Meta+=');
        await page.keyboard.press('Meta+-');
        await page.keyboard.press('Meta+0');
        await page.keyboard.press('Meta+a');
        // VS Code に転送すると custom editor の 'undo' が TextDocument も戻す（二重の undo）・window 全体も拡大する
        expect(await winKeys(page)).toEqual([]);
        // canvas が処理しないキーは今までどおり外へ流す
        await page.keyboard.press('Meta+j');
        expect(await winKeys(page)).toEqual(['Meta+j']);
        // host の undo / redo（VS Code の Edit メニュー → custom editor が canvasUndo / canvasRedo を送る）
        await page.evaluate(() => (window as any).__testApi.sendHostMessage({ type: 'canvasUndo' }));
        await expect.poll(async () => (await saved(page))?.items?.[0]?.x).toBe(0);
        await page.evaluate(() => (window as any).__testApi.sendHostMessage({ type: 'canvasRedo' }));
        await expect.poll(async () => (await saved(page))?.items?.[0]?.x).toBe(1);
        // 保存には元にした中身の指紋が付く（host の楽観ロック）
        const msgs = await page.evaluate(() => {
            const api = (window as any).__testApi;
            return api.messages.filter((m: any) => m.type === 'saveCanvas').map((m: any) => ({ baseHash: m.baseHash, content: m.content }));
        });
        expect(msgs.length).toBeGreaterThanOrEqual(2);
        for (let i = 1; i < msgs.length; i++) {
            expect(msgs[i].baseHash).toBe(await page.evaluate((t) => (window as any).CanvasModel.hashText(t), msgs[i - 1].content));
        }
    });

    test('AC-2: 編集中の IME の変換（確定の Enter・取り消しの Escape）では編集を終えない（矢印のラベル・付箋）', async ({ page }) => {
        await setup(page, {
            version: 1, id: 'c', title: '',
            items: [
                { id: 'a', type: 'sticky', x: 40, y: 40, w: 120, h: 80, text: 'A', color: 'yellow' },
                { id: 'b', type: 'sticky', x: 400, y: 40, w: 120, h: 80, text: 'B', color: 'yellow' },
            ],
            edges: [{ id: 'e', from: 'a', to: 'b' }],
        });
        const line = page.locator('.canvas-edge[data-edge-id="e"] .canvas-edge-hit');
        const lb = (await line.boundingBox())!;
        await page.mouse.dblclick(lb.x + lb.width / 2, lb.y + lb.height / 2);
        await expect(page.locator('.canvas-edge-editor')).toBeVisible();
        await page.keyboard.type('かな');
        // Chromium は変換を確定する Enter を key 'Enter'・isComposing・keyCode 229 で送る
        const composing = (sel: string, key: string) => page.evaluate(({ sel, key }) => {
            const ed = document.querySelector(sel)!;
            const ev = new KeyboardEvent('keydown', { key, isComposing: true, keyCode: 229, bubbles: true, cancelable: true } as any);
            ed.dispatchEvent(ev);
        }, { sel, key });
        await composing('.canvas-edge-editor', 'Enter');
        await composing('.canvas-edge-editor', 'Escape');
        await expect(page.locator('.canvas-edge-editor')).toBeVisible();
        await page.keyboard.press('Enter');
        await expect(page.locator('.canvas-edge-editor')).toHaveCount(0);
        await expect.poll(async () => (await saved(page))?.edges?.[0]?.label).toBe('かな');

        await page.locator('.canvas-item[data-id="a"]').dblclick();
        await expect(page.locator('.canvas-item--editing')).toHaveCount(1);
        await composing('.canvas-item--editing .canvas-item-text', 'Escape');
        await expect(page.locator('.canvas-item--editing')).toHaveCount(1);
        await page.keyboard.press('Escape');
        await expect(page.locator('.canvas-item--editing')).toHaveCount(0);
    });

    test('AC-2: 編集中でもアプリのショートカット（Cmd+W・Cmd+Shift+P・F1）は外へ通し、書いた文字を先に保存する。文字の入力・文字の undo・Alt+矢印は外へ流さない', async ({ page }) => {
        await setup(page);
        await recordWindowKeys(page);
        const vp = (await page.locator('.canvas-viewport').boundingBox())!;
        await page.mouse.dblclick(vp.x + 250, vp.y + 250);
        await expect(page.locator('.canvas-item--editing')).toHaveCount(1);
        await page.keyboard.type('書きかけ');
        await page.keyboard.press('Meta+z');
        await page.keyboard.type('の文字');
        await page.keyboard.press('Alt+ArrowLeft');
        await page.keyboard.press('Meta+ArrowLeft');
        await page.keyboard.press('Meta+a');
        expect(await winKeys(page), '編集欄のキーが外（Notes の document の受け口・VS Code）へ流れた').toEqual([]);
        // 閉じる（Cmd+W）の前に、書きかけの文字を保存する（編集は続く）
        await page.keyboard.press('Meta+w');
        expect(await winKeys(page)).toEqual(['Meta+w']);
        const t = await page.evaluate(() => (window as any).__testApi.getSaved()?.items?.[0]?.text);
        expect(typeof t).toBe('string');
        expect(t.length).toBeGreaterThan(0);
        await expect(page.locator('.canvas-item--editing')).toHaveCount(1);
        await page.keyboard.press('Meta+Shift+KeyP');
        await page.keyboard.press('F1');
        expect(await winKeys(page)).toEqual(['Meta+w', 'Meta+Shift+P', 'F1']);
    });

    test('AC-2: 動かしている途中に外の updateData が届いても、古い位置で上書きせず、外の変更を undo に積まない', async ({ page }) => {
        await setup(page, { version: 1, id: 'c', title: '', items: [{ id: 'a', type: 'sticky', x: 0, y: 0, w: 160, h: 120, text: 'A' }, { id: 'b', type: 'sticky', x: 300, y: 0, w: 160, h: 120, text: 'B' }], edges: [] });
        const a = (await page.locator('.canvas-item[data-id="a"]').boundingBox())!;
        await page.mouse.move(a.x + 20, a.y + 20);
        await page.mouse.down();
        await page.mouse.move(a.x + 60, a.y + 60, { steps: 3 });
        const ext = JSON.stringify({ version: 1, id: 'c', title: '', items: [
            { id: 'a', type: 'sticky', x: 500, y: 500, w: 160, h: 120, text: '外で動かした', color: 'yellow' },
            { id: 'b', type: 'sticky', x: 300, y: 0, w: 160, h: 120, text: 'B', color: 'yellow' },
        ], edges: [] }, null, 2) + '\n';
        await page.evaluate((c) => (window as any).__testApi.sendHostMessage({ type: 'updateData', content: c }), ext);
        await page.mouse.move(a.x + 120, a.y + 90, { steps: 3 });
        await page.mouse.up();
        await page.waitForTimeout(450);
        const doc = await page.evaluate(() => (window as any).__testApi.getDoc());
        expect(doc.items[0]).toMatchObject({ id: 'a', x: 500, y: 500, text: '外で動かした' });
        expect(await savesCount(page)).toBe(0);
        await expect(page.locator('[data-canvas-action="undo"]')).toBeDisabled();
    });

    test('AC-2: 空のファイル・id の無い中身はファイル名（newCanvasDefaults）を id にして保存する（In-App リンクの canvasId と揃える — D4）', async ({ page }) => {
        await setup(page);
        await page.evaluate(() => (window as any).__testApi.initCanvas('', { newCanvasDefaults: { id: 'board-1', title: 'ボード' } }));
        await page.locator('[data-canvas-action="add-shape"][data-shape="rect"]').click();
        await expect.poll(async () => (await saved(page))?.items?.length).toBe(1);
        expect(await saved(page)).toMatchObject({ id: 'board-1', title: 'ボード' });
        await page.evaluate(() => (window as any).__testApi.initCanvas('{"version":1,"title":"t","items":[],"edges":[]}', { newCanvasDefaults: { id: 'board-2', title: '' } }));
        await page.locator('[data-canvas-action="add-shape"][data-shape="rect"]').click();
        await expect.poll(async () => (await saved(page))?.id).toBe('board-2');
    });

    test('AC-2: 最前面へ / 最背面へは item を選んでいないと押せない（不透明度 .3 で見て分かる）。名前は「最前面へ / 最背面へ」、icon は重なった四角。重なった付箋の順を変え、undo で戻る', async ({ page }) => {
        await setup(page, {
            version: 1, id: 'c', title: '',
            items: [
                { id: 'a', type: 'sticky', x: 40, y: 40, w: 160, h: 120, text: 'A' },
                { id: 'b', type: 'sticky', x: 120, y: 100, w: 160, h: 120, text: 'B' },
                { id: 'c', type: 'sticky', x: 520, y: 320, w: 160, h: 120, text: 'C' },
            ],
            edges: [{ id: 'e', from: 'b', to: 'c' }],
        });
        const front = page.locator('[data-canvas-action="front"]');
        const back = page.locator('[data-canvas-action="back"]');
        const order = async () => (await saved(page))?.items?.map((i: any) => i.id);
        // 名前（tooltip・読み上げ）は本物の ja の表。icon は SVG の重なった四角（⤒ ⤓ の上下の矢印の文字ではない）
        await expect(front).toHaveAttribute('title', '最前面へ');
        await expect(front).toHaveAttribute('aria-label', '最前面へ');
        await expect(back).toHaveAttribute('title', '最背面へ');
        await expect(back).toHaveAttribute('aria-label', '最背面へ');
        for (const b of [front, back]) {
            await expect(b.locator('svg.canvas-icon rect')).toHaveCount(1);
            expect(((await b.textContent()) || '').trim()).toBe('');
        }
        // 何も選んでいない: 選んだものに効くボタン（重なり順・削除・色）は押せず、見て分かる（不透明度 .3）
        for (const a of ['front', 'back', 'delete', 'color']) {
            await expect(page.locator(`[data-canvas-action="${a}"]`)).toBeDisabled();
            await expect(page.locator(`[data-canvas-action="${a}"]`)).toHaveCSS('opacity', '0.3');
        }
        await expect(page.locator('[data-canvas-action="add-sticky"]')).toHaveCSS('opacity', '1');
        // 矢印だけ選んでも重なり順は変えられない（矢印はいつも item の上）。削除はできる
        await clickEdge(page, 'e');
        expect((await selection(page)).edges).toEqual(['e']);
        await expect(front).toBeDisabled();
        await expect(back).toBeDisabled();
        await expect(page.locator('[data-canvas-action="delete"]')).toBeEnabled();
        // 重なった所で上に見えるのは後ろに並んだ b
        const over = await screenOf(page, { x: 160, y: 130 });
        const topAt = () => page.evaluate(([x, y]) => (document.elementFromPoint(x, y) as HTMLElement | null)?.closest('.canvas-item')?.getAttribute('data-id'), [over.x, over.y]);
        expect(await topAt()).toBe('b');
        // 一番奥の a を選ぶ（b と重なっていない所）: 最前面へは押せる・最背面へは押せない（もう一番奥）
        const aOnly = await screenOf(page, { x: 60, y: 60 });
        await page.mouse.click(aOnly.x, aOnly.y);
        expect((await selection(page)).items).toEqual(['a']);
        await expect(front).toBeEnabled();
        await expect(front).toHaveCSS('opacity', '1');
        await expect(back).toBeDisabled();
        await front.click();
        await expect.poll(order).toEqual(['b', 'c', 'a']);
        expect(await topAt()).toBe('a');
        // もう一番手前: 最前面へは押せなくなり、最背面へが押せる
        await expect(front).toBeDisabled();
        await expect(back).toBeEnabled();
        await back.click();
        await expect.poll(order).toEqual(['a', 'b', 'c']);
        expect(await topAt()).toBe('b');
        // 押したボタンが押せなくなっても、キーは canvas に届く（undo で 1 歩ずつ戻る）
        await expect(back).toBeDisabled();
        await page.keyboard.press('Meta+z');
        await expect.poll(order).toEqual(['b', 'c', 'a']);
        expect(await topAt()).toBe('a');
        await page.keyboard.press('Meta+z');
        await expect.poll(order).toEqual(['a', 'b', 'c']);
        expect(await topAt()).toBe('b');
        // 読み取り専用（未知の version）では押せない
        await setup(page, { version: 99, id: 'c', items: [{ id: 'z', type: 'sticky', x: 10, y: 10, w: 100, h: 100 }, { id: 'y', type: 'sticky', x: 50, y: 50, w: 100, h: 100 }], edges: [] });
        const zOnly = await screenOf(page, { x: 20, y: 20 });
        await page.mouse.click(zOnly.x, zOnly.y);
        expect((await selection(page)).items).toEqual(['z']);
        await expect(front).toBeDisabled();
        await expect(back).toBeDisabled();
    });

    test('AC-2: 矢印のハンドルを何もない所で離すと候補（付箋・テキスト・四角・丸・ひし形）が出て、選ぶと離した所に作ってつなぐ（1 回の undo）。Esc・外のクリックでは何も作らない', async ({ page }) => {
        await setup(page, { version: 1, id: 'c', title: '', items: [{ id: 'a', type: 'sticky', x: 60, y: 60, w: 160, h: 120, text: 'A' }], edges: [] });
        const menu = page.locator('.canvas-connect-menu');
        const temp = page.locator('.canvas-edge-temp');
        // 1) 出る: 5 つの候補（icon + 名前は本物の ja の表）。最初の候補に focus（すぐキーボードで選べる）。仮の線は出したまま
        await dragConnect(page, 'a', { x: 500, y: 300 });
        await expect(menu).toBeVisible();
        await expect(menu).toHaveAttribute('role', 'menu');
        await expect(menu).toHaveAttribute('aria-label', 'ここに作ってつなぐ');
        await expect(menu.locator('[role="menuitem"]')).toHaveText(['付箋', 'テキスト', '四角', '丸', 'ひし形']);
        await expect(menu.locator('[role="menuitem"] svg.canvas-icon')).toHaveCount(5);
        await expect(menu.locator('[role="menuitem"]').first()).toBeFocused();
        expect(await temp.getAttribute('d')).toMatch(/^M/);
        // 離した所のすぐ右下に出る
        const drop = await screenOf(page, { x: 500, y: 300 });
        const mb = (await menu.boundingBox())!;
        expect(mb.x - drop.x).toBeGreaterThanOrEqual(0);
        expect(mb.x - drop.x).toBeLessThan(20);
        expect(mb.y - drop.y).toBeGreaterThanOrEqual(0);
        expect(mb.y - drop.y).toBeLessThan(20);
        // 2) Esc: 何も作らずに閉じる（仮の線も消える）
        await page.keyboard.press('Escape');
        await expect(menu).toHaveCount(0);
        expect(await temp.getAttribute('d')).toBe('');
        // 3) 外のクリック: 何も作らずに閉じる
        await dragConnect(page, 'a', { x: 500, y: 300 });
        await expect(menu).toBeVisible();
        await page.mouse.click(drop.x + 300, drop.y + 200);
        await expect(menu).toHaveCount(0);
        expect(await temp.getAttribute('d')).toBe('');
        await page.waitForTimeout(450);
        expect(await savesCount(page)).toBe(0);
        // 4) キーボードで「四角」: 離した所が真ん中・既定の大きさと色（CanvasModel.DEFAULTS）・a からの矢印。選んだ状態で、編集には入らない
        await dragConnect(page, 'a', { x: 500, y: 300 });
        await page.keyboard.press('ArrowDown');
        await page.keyboard.press('ArrowDown');
        await expect(menu.locator('[data-connect-kind="rect"]')).toBeFocused();
        await page.keyboard.press('Enter');
        await expect(menu).toHaveCount(0);
        await expect.poll(async () => (await saved(page))?.items?.length).toBe(2);
        let s = await saved(page);
        const rect = s.items[1];
        expect(rect).toMatchObject({ type: 'shape', shape: 'rect', color: 'blue', w: 160, h: 100, x: 420, y: 250 });
        expect(s.edges).toEqual([{ id: expect.any(String), from: 'a', to: rect.id }]);
        expect(await selection(page)).toEqual({ items: [rect.id], edges: [] });
        await expect(page.locator('.canvas-item--editing')).toHaveCount(0);
        await expectScreenMatchesSaved(page);
        // 1 回の undo で、作った図形と矢印の両方が消える
        await page.keyboard.press('Meta+z');
        await expect.poll(async () => { const t = await saved(page); return [t.items.length, t.edges.length]; }).toEqual([1, 0]);
        await expectScreenMatchesSaved(page);
        // 5) クリックで「付箋」: 文字の編集に入る（既定の色・大きさ）
        await dragConnect(page, 'a', { x: 520, y: 330 });
        await menu.locator('[data-connect-kind="sticky"]').click();
        await expect(menu).toHaveCount(0);
        await expect(page.locator('.canvas-item--editing .canvas-item-text')).toBeFocused();
        await page.keyboard.type('つぎ');
        await page.keyboard.press('Escape');
        await expect.poll(async () => (await saved(page))?.items?.[1]?.text).toBe('つぎ');
        s = await saved(page);
        expect(s.items[1]).toMatchObject({ type: 'sticky', color: 'yellow', w: 160, h: 120, x: 440, y: 270 });
        expect(s.edges).toEqual([{ id: expect.any(String), from: 'a', to: s.items[1].id }]);
        // 「テキスト」も文字の編集に入る
        await dragConnect(page, 'a', { x: 300, y: 500 });
        await menu.locator('[data-connect-kind="text"]').click();
        await expect(page.locator('.canvas-item--editing.canvas-item--text .canvas-item-text')).toBeFocused();
        await page.keyboard.press('Escape');
        await expect.poll(async () => (await saved(page))?.edges?.length).toBe(2);
    });

    test('AC-2: つなぐ先の候補はキーボードで選べ（矢印・Tab・Home / End・Space）、そのキーは外へ流さない。IME の変換中の Enter・Delete では選ばない / 元を消さない。元の item の上・別の item の上・クリックだけ・読み取り専用では出さず、ホイールで閉じる', async ({ page }) => {
        await setup(page, {
            version: 1, id: 'c', title: '',
            items: [
                { id: 'a', type: 'sticky', x: 60, y: 60, w: 160, h: 120, text: 'A' },
                { id: 'b', type: 'sticky', x: 600, y: 60, w: 160, h: 120, text: 'B' },
            ],
            edges: [],
        });
        const menu = page.locator('.canvas-connect-menu');
        const items = menu.locator('[role="menuitem"]');
        // 元の item の上で離す: 出さない・作らない
        await dragConnect(page, 'a', { x: 120, y: 120 });
        await expect(menu).toHaveCount(0);
        // 別の item の上で離す: 今までどおり矢印を引く（候補は出さない）
        await dragConnect(page, 'a', { x: 680, y: 120 });
        await expect.poll(async () => (await saved(page))?.edges?.map((e: any) => [e.from, e.to])).toEqual([['a', 'b']]);
        await expect(menu).toHaveCount(0);
        // ハンドルを押して離しただけ（動かしていない）: 出さない
        await page.locator('.canvas-item[data-id="a"]').click();
        const hb = (await page.locator('.canvas-connect-handle').boundingBox())!;
        await page.mouse.click(hb.x + hb.width / 2, hb.y + hb.height / 2);
        await expect(menu).toHaveCount(0);
        // ホイール（パン）: 何も作らずに閉じる
        await dragConnect(page, 'a', { x: 400, y: 420 });
        await expect(menu).toBeVisible();
        await page.mouse.wheel(0, 40);
        await expect(menu).toHaveCount(0);
        await page.evaluate(() => (window as any).FractalCanvas.setView({ x: 0, y: 0, scale: 1 }));

        await recordWindowKeys(page);
        await dragConnect(page, 'a', { x: 400, y: 420 });
        await expect(items.nth(0)).toBeFocused();
        await page.keyboard.press('End');
        await expect(items.nth(4)).toBeFocused();
        await page.keyboard.press('ArrowDown');   // 末尾から先頭へ回る
        await expect(items.nth(0)).toBeFocused();
        await page.keyboard.press('ArrowUp');
        await expect(items.nth(4)).toBeFocused();
        await page.keyboard.press('Home');
        await expect(items.nth(0)).toBeFocused();
        await page.keyboard.press('Tab');
        await expect(items.nth(1)).toBeFocused();
        await page.keyboard.press('Shift+Tab');
        await expect(items.nth(0)).toBeFocused();
        // Delete・Backspace・文字は候補が持つ（選んでいる a を消さない）。IME の変換を確定する Enter では選ばない
        await page.keyboard.press('Delete');
        await page.keyboard.press('Backspace');
        await page.keyboard.press('x');
        await page.evaluate(() => {
            const ev = new KeyboardEvent('keydown', { key: 'Enter', isComposing: true, keyCode: 229, bubbles: true, cancelable: true } as any);
            document.activeElement!.dispatchEvent(ev);
        });
        await expect(menu).toBeVisible();
        await page.waitForTimeout(400);
        expect((await saved(page)).items.map((i: any) => i.id)).toEqual(['a', 'b']);
        // Space で選ぶ（ひし形）
        await page.keyboard.press('End');
        await page.keyboard.press(' ');
        await expect(menu).toHaveCount(0);
        await expect.poll(async () => (await saved(page))?.items?.length).toBe(3);
        const s = await saved(page);
        expect(s.items[2]).toMatchObject({ type: 'shape', shape: 'diamond', x: 320, y: 370 });
        expect(s.edges.map((e: any) => [e.from, e.to])).toEqual([['a', 'b'], ['a', s.items[2].id]]);
        // 修飾キーだけでは閉じない。Cmd のショートカット（Cmd+Z）は候補を閉じてから、いつもどおり効く（ひし形を作ったのが戻る）
        await dragConnect(page, 'a', { x: 400, y: 200 });
        await expect(menu).toBeVisible();
        await page.keyboard.down('Meta');
        await page.keyboard.up('Meta');
        await expect(menu).toBeVisible();
        await page.keyboard.press('Meta+z');
        await expect(menu).toHaveCount(0);
        await expect.poll(async () => (await saved(page))?.items?.length).toBe(2);
        // 候補が処理したキー・canvas の undo は外（VS Code の webview の転送・Notes の document）へ流さない
        expect(await winKeys(page)).toEqual([]);

        // 読み取り専用（未知の version）: ハンドルが出ず、候補も出ない
        await setup(page, { version: 99, id: 'c', items: [{ id: 'z', type: 'sticky', x: 60, y: 60, w: 160, h: 120, text: 'Z' }], edges: [] });
        await page.locator('.canvas-item[data-id="z"]').click();
        await expect(page.locator('.canvas-connect-handle')).toHaveCount(0);
        const where = await screenOf(page, { x: 236, y: 120 });
        const to = await screenOf(page, { x: 500, y: 400 });
        await page.mouse.move(where.x, where.y);
        await page.mouse.down();
        await page.mouse.move(to.x, to.y, { steps: 5 });
        await page.mouse.up();
        await expect(menu).toHaveCount(0);
    });

    test('AC-2: 矢印を選ぶと始点・終点の矢じりを付け外しでき（押した状態が出る）、向きを反対にできる。保存は fromEnd / toEnd・undo で戻る・複数の矢印にまとめて効く', async ({ page }) => {
        await setup(page, {
            version: 1, id: 'c', title: '',
            items: [
                { id: 'a', type: 'sticky', x: 40, y: 40, w: 120, h: 80, text: 'A' },
                { id: 'b', type: 'sticky', x: 440, y: 40, w: 120, h: 80, text: 'B' },
                { id: 'c', type: 'sticky', x: 440, y: 320, w: 120, h: 80, text: 'C' },
            ],
            edges: [{ id: 'e', from: 'a', to: 'b' }, { id: 'f', from: 'a', to: 'c', fromEnd: 'arrow' }],
        });
        const startB = page.locator('[data-canvas-action="edge-start-arrow"]');
        const endB = page.locator('[data-canvas-action="edge-end-arrow"]');
        const revB = page.locator('[data-canvas-action="edge-reverse"]');
        const marker = (id: string, which: 'marker-start' | 'marker-end') =>
            page.locator(`.canvas-edge[data-edge-id="${id}"] .canvas-edge-line`).getAttribute(which);
        const edge = async (id: string) => (await saved(page))?.edges?.find((e: any) => e.id === id);
        // 名前（tooltip・読み上げ — 本物の ja の表）
        await expect(startB).toHaveAttribute('title', '始点の矢印');
        await expect(endB).toHaveAttribute('title', '終点の矢印');
        await expect(revB).toHaveAttribute('title', '矢印の向きを反対にする');
        await expect(revB).toHaveAttribute('aria-label', '矢印の向きを反対にする');
        // 矢印を選んでいない（item を選んでも）: 押せない
        for (const b of [startB, endB, revB]) { await expect(b).toBeDisabled(); }
        await page.locator('.canvas-item[data-id="a"]').click();
        for (const b of [startB, endB, revB]) { await expect(b).toBeDisabled(); }
        // 欄の無い矢印は今までどおり終点だけ矢じり。fromEnd: 'arrow' は両端
        expect(await marker('e', 'marker-end')).toBe('url(#canvas-arrow)');
        expect(await marker('e', 'marker-start')).toBeNull();
        expect(await marker('f', 'marker-start')).toBe('url(#canvas-arrow)');
        expect(await marker('f', 'marker-end')).toBe('url(#canvas-arrow)');
        // e を選ぶ: 終点だけ押した状態
        await clickEdge(page, 'e');
        await expect(startB).toBeEnabled();
        await expect(startB).toHaveAttribute('aria-pressed', 'false');
        await expect(endB).toHaveAttribute('aria-pressed', 'true');
        // 始点に付ける → 両端
        await startB.click();
        await expect.poll(() => edge('e')).toEqual({ id: 'e', from: 'a', to: 'b', fromEnd: 'arrow' });
        expect(await marker('e', 'marker-start')).toBe('url(#canvas-arrow)');
        await expect(startB).toHaveAttribute('aria-pressed', 'true');
        // 終点を外す
        await endB.click();
        await expect.poll(() => edge('e')).toEqual({ id: 'e', from: 'a', to: 'b', fromEnd: 'arrow', toEnd: 'none' });
        expect(await marker('e', 'marker-end')).toBeNull();
        await expect(endB).toHaveAttribute('aria-pressed', 'false');
        // 向きを反対に（from と to を入れ替える — 矢じりは b の側へ）
        await revB.click();
        await expect.poll(() => edge('e')).toEqual({ id: 'e', from: 'b', to: 'a', fromEnd: 'arrow', toEnd: 'none' });
        // undo で 1 歩ずつ戻る（矢印は選んだまま — ツールバーにその矢印の状態が出る）
        await page.keyboard.press('Meta+z');
        await expect.poll(() => edge('e')).toEqual({ id: 'e', from: 'a', to: 'b', fromEnd: 'arrow', toEnd: 'none' });
        await page.keyboard.press('Meta+z');
        await expect.poll(() => edge('e')).toEqual({ id: 'e', from: 'a', to: 'b', fromEnd: 'arrow' });
        await page.keyboard.press('Meta+z');
        await expect.poll(() => edge('e')).toEqual({ id: 'e', from: 'a', to: 'b' });
        expect((await selection(page)).edges).toEqual(['e']);
        await expect(startB).toHaveAttribute('aria-pressed', 'false');
        await expect(endB).toHaveAttribute('aria-pressed', 'true');
        // 複数の矢印（shift+クリック）: 一部だけ付いている = mixed → 押すと全部に付く → もう一度で全部外す（それぞれ 1 回の undo）
        await clickEdge(page, 'f', true);
        expect((await selection(page)).edges.sort()).toEqual(['e', 'f']);
        await expect(startB).toHaveAttribute('aria-pressed', 'mixed');
        await startB.click();
        await expect.poll(async () => [(await edge('e'))?.fromEnd, (await edge('f'))?.fromEnd]).toEqual(['arrow', 'arrow']);
        await expect(startB).toHaveAttribute('aria-pressed', 'true');
        await startB.click();
        await expect.poll(async () => [(await edge('e'))?.fromEnd ?? null, (await edge('f'))?.fromEnd ?? null]).toEqual([null, null]);
        await page.keyboard.press('Meta+z');
        await expect.poll(async () => [(await edge('e'))?.fromEnd, (await edge('f'))?.fromEnd]).toEqual(['arrow', 'arrow']);
        await expectScreenMatchesSaved(page);
        // 読み取り専用（未知の version）では押せない（選ぶことはできる）
        await setup(page, {
            version: 99, id: 'c',
            items: [{ id: 'a', type: 'sticky', x: 40, y: 40, w: 120, h: 80 }, { id: 'b', type: 'sticky', x: 440, y: 40, w: 120, h: 80 }],
            edges: [{ id: 'e', from: 'a', to: 'b' }],
        });
        await clickEdge(page, 'e');
        expect((await selection(page)).edges).toEqual(['e']);
        for (const b of [startB, endB, revB]) { await expect(b).toBeDisabled(); }
    });

    test('AC-2: 同じ 2 つの item の間の矢印（A→B と B→A）は別々の曲線、1 本だけなら直線のまま。クリック・ラベル・ラベルの編集欄・検索から開いたときの真ん中・ミニマップも曲線に沿う', async ({ page }) => {
        await setup(page, {
            version: 1, id: 'c', title: '',
            items: [
                { id: 'a', type: 'sticky', x: 40, y: 200, w: 120, h: 80, text: 'A' },
                { id: 'b', type: 'sticky', x: 540, y: 200, w: 120, h: 80, text: 'B' },
                { id: 'c', type: 'sticky', x: 290, y: 480, w: 120, h: 80, text: 'C' },
            ],
            edges: [
                { id: 'ab', from: 'a', to: 'b', label: '行き' },
                { id: 'ba', from: 'b', to: 'a', label: '帰り' },
                { id: 'ca', from: 'c', to: 'a' },
            ],
        });
        const dOf = async (id: string) => (await page.locator(`.canvas-edge[data-edge-id="${id}"] .canvas-edge-line`).getAttribute('d'))!;
        // 1 本だけの矢印は直線（M … L … — 今までと同じ）
        expect(await dOf('ca')).toMatch(/^M\S+ L\S+$/);
        // A→B と B→A は曲線（M … Q …）で別々の形。当たり判定の線も同じ形。矢じりは曲線の線そのものに付く（向きは曲線の接線）
        const dab = await dOf('ab'), dba = await dOf('ba');
        expect(dab).toMatch(/^M\S+ Q\S+ \S+$/);
        expect(dba).toMatch(/^M\S+ Q\S+ \S+$/);
        expect(dab).not.toBe(dba);
        expect(await page.locator('.canvas-edge[data-edge-id="ab"] .canvas-edge-hit').getAttribute('d')).toBe(dab);
        await expect(page.locator('.canvas-edge[data-edge-id="ab"] .canvas-edge-line')).toHaveAttribute('marker-end', 'url(#canvas-arrow)');
        // 真ん中（正典 CanvasRender.edgeMidpoint）は曲線の上: 直線（y = 240）の上と下に分かれる。ラベルはそこ（6px 上）
        const mAB = (await edgeMid(page, 'ab'))!, mBA = (await edgeMid(page, 'ba'))!;
        expect(mAB.x).toBeCloseTo(350, 3);
        expect(mBA.x).toBeCloseTo(350, 3);
        expect(mAB.y).toBeLessThan(240 - 15);
        expect(mBA.y).toBeGreaterThan(240 + 15);
        for (const [id, m] of [['ab', mAB], ['ba', mBA]] as const) {
            const lab = page.locator(`.canvas-edge[data-edge-id="${id}"] .canvas-edge-label`);
            expect(parseFloat((await lab.getAttribute('x'))!)).toBeCloseTo(m.x, 3);
            expect(parseFloat((await lab.getAttribute('y'))!)).toBeCloseTo(m.y - 6, 3);
        }
        // 曲線の真ん中をクリックするとその矢印が選ばれる。2 本の間（直線なら通る所）は空いた所
        await clickEdge(page, 'ab');
        expect((await selection(page)).edges).toEqual(['ab']);
        await clickEdge(page, 'ba');
        expect((await selection(page)).edges).toEqual(['ba']);
        const between = await screenOf(page, { x: 350, y: 240 });
        await page.mouse.click(between.x, between.y);
        expect((await selection(page)).edges).toEqual([]);
        // ダブルクリックのラベルの編集欄は曲線の真ん中に出る
        const sBA = await screenOf(page, mBA);
        await page.mouse.dblclick(sBA.x, sBA.y);
        const ed = page.locator('.canvas-edge-editor');
        await expect(ed).toBeVisible();
        expect(parseFloat(await ed.evaluate((n) => (n as HTMLElement).style.left))).toBeCloseTo(mBA.x, 3);
        expect(parseFloat(await ed.evaluate((n) => (n as HTMLElement).style.top))).toBeCloseTo(mBA.y, 3);
        await page.keyboard.press('Escape');
        await expect(ed).toHaveCount(0);
        // 検索の結果から開いたとき（focusItem）は曲線の真ん中を viewport の真ん中に出す
        await page.evaluate(() => (window as any).FractalCanvas.focusItem('ab'));
        const vpb = (await page.locator('.canvas-viewport').boundingBox())!;
        const v = await page.evaluate(() => (window as any).__testApi.getView());
        expect((vpb.width / 2 - v.x) / v.scale).toBeCloseTo(mAB.x, 1);
        expect((vpb.height / 2 - v.y) / v.scale).toBeCloseTo(mAB.y, 1);
        // 向きを反対にしても同じ曲線のまま（制御点が同じ）。矢じりは反対の端（a の側）へ移る
        await page.evaluate(() => (window as any).FractalCanvas.setView({ x: 0, y: 0, scale: 1 }));
        await clickEdge(page, 'ab');
        await page.locator('[data-canvas-action="edge-reverse"]').click();
        await expect.poll(async () => (await saved(page))?.edges?.[0]?.from).toBe('b');
        const ctrl = (d: string) => /Q(\S+) /.exec(d)![1];
        expect(ctrl(await dOf('ab'))).toBe(ctrl(dab));
        const start = (d: string) => parseFloat(/^M([-\d.e]+),/.exec(d)![1]);
        expect(start(dab)).toBeLessThan(350);           // 前は a（左）から
        expect(start(await dOf('ab'))).toBeGreaterThan(350);   // いまは b（右）から — 終点の矢じりは a の側
        // 3 本なら真ん中は直線、両側が曲線
        const curved = await page.evaluate(() => {
            const doc = {
                items: [{ id: 'p', x: 0, y: 0, w: 100, h: 100 }, { id: 'q', x: 500, y: 0, w: 100, h: 100 }],
                edges: [{ id: '1', from: 'p', to: 'q' }, { id: '2', from: 'q', to: 'p' }, { id: '3', from: 'p', to: 'q' }],
            };
            const g = (window as any).CanvasRender.edgeGeometries(doc);
            return ['1', '2', '3'].map((id) => g[id].curved);
        });
        expect(curved).toEqual([true, false, true]);
        // ミニマップも同じ曲線（本物の renderMinimap の絵: 2 本の曲線の真ん中には線があり、直線の真ん中には無い）
        const px = await page.evaluate(([m1, m2]) => {
            const w = window as any;
            const cv = document.createElement('canvas');
            cv.width = 180;
            cv.height = 120;
            const t = w.CanvasRender.renderMinimap(cv, w.FractalCanvas.getDoc(), { x: 0, y: 100, w: 700, h: 500 });
            const g = cv.getContext('2d')!;
            const alpha = (p: { x: number; y: number }) => {
                const d = g.getImageData(Math.round(p.x * t.scale + t.ox) - 1, Math.round(p.y * t.scale + t.oy) - 1, 3, 3).data;
                let mx = 0;
                for (let i = 3; i < d.length; i += 4) { mx = Math.max(mx, d[i]); }
                return mx;
            };
            return { ab: alpha(m1), ba: alpha(m2), straight: alpha({ x: 350, y: 240 }) };
        }, [mAB, mBA]);
        expect(px.ab).toBeGreaterThan(0);
        expect(px.ba).toBeGreaterThan(0);
        expect(px.straight).toBe(0);
    });

    test('AC-2: Cmd+V の往復が fallback より遅く（200ms）、遅れて届いた paste が画像なら、fallback で貼った付箋を取り消して画像だけを置く。undo は 1 歩で貼る前に戻り、その先の履歴は無い（redo で画像だけが戻る）', async ({ page }) => {
        await setup(page, twoStickies());
        await page.locator('.canvas-item[data-id="a"]').click();
        await page.locator('.canvas-item[data-id="b"]').click({ modifiers: ['Shift'] });
        await page.keyboard.press('Meta+c');
        await interceptCmdVLikeVsCode(page, { afterMs: 200, payload: { png: true } });
        await page.keyboard.press('Meta+v');

        await expect.poll(async () => (await saved(page))?.items?.map((i: any) => i.type)).toEqual(['sticky', 'sticky', 'image']);
        // fallback（120ms）は本当に先に貼っていた（遅れた paste が届いたとき付箋は 4 枚）
        const atLate: string[] = await page.evaluate(() => (window as any).__itemsAtLatePaste);
        expect(atLate.slice(0, 2)).toEqual(['a', 'b']);
        expect(atLate).toHaveLength(4);
        const s = await saved(page);
        expect(s.items.slice(0, 2).map((i: any) => [i.id, i.text, i.x, i.y])).toEqual([['a', 'A', 100, 100], ['b', 'B', 260, 100]]);
        expect(s.items[2]).toMatchObject({ type: 'image', src: 'images/pasted-1.png' });
        expect(s.items[2].w / s.items[2].h).toBeCloseTo(2, 1);
        // fallback の付箋は保存にも出ていない・画像は 1 枚だけ
        const all = await page.evaluate(() => (window as any).__testApi.saves.map((t: string) => JSON.parse(t).items));
        for (const items of all) { expect(items.filter((i: any) => i.type === 'sticky').map((i: any) => i.id)).toEqual(['a', 'b']); }
        expect((await page.evaluate(() => (window as any).__testApi.messages)).filter((m: any) => m.type === 'saveCanvasImage')).toHaveLength(1);
        await expectScreenMatchesSaved(page);
        await expect(page.locator('.canvas-item--selected')).toHaveCount(1);

        // undo: 1 歩で貼る前（a・b だけ）。それより前の履歴は無い（fallback の貼り付けは履歴に残らない）
        await page.keyboard.press('Meta+z');
        await expect.poll(async () => (await saved(page)).items.map((i: any) => i.id)).toEqual(['a', 'b']);
        await expect(page.locator('[data-canvas-action="undo"]')).toBeDisabled();
        await page.keyboard.press('Meta+z');
        expect(await docIds(page)).toEqual(['a', 'b']);
        // redo: 画像だけが戻る（付箋は戻らない）。その先は無い
        await page.keyboard.press('Meta+Shift+z');
        await expect.poll(async () => (await saved(page)).items.map((i: any) => i.type)).toEqual(['sticky', 'sticky', 'image']);
        await expect(page.locator('[data-canvas-action="redo"]')).toBeDisabled();
        await expectScreenMatchesSaved(page);

        // 次の Cmd+V（往復が速い — fallback の前に同じ中身の paste が届く）は、いつもどおり付箋を 1 回だけ、最初のずらし幅で貼る
        await page.locator('.canvas-item[data-id="a"]').click();
        await page.locator('.canvas-item[data-id="b"]').click({ modifiers: ['Shift'] });
        await page.keyboard.press('Meta+c');
        const clip: string = await page.evaluate(() => {
            const dt = new DataTransfer();
            document.querySelector('.canvas-root')!.dispatchEvent(new ClipboardEvent('copy', { clipboardData: dt, bubbles: true, cancelable: true }));
            return dt.getData('text/plain');
        });
        await interceptCmdVLikeVsCode(page, { afterMs: 30, payload: { text: clip } });
        await page.keyboard.press('Meta+v');
        await expect.poll(async () => (await saved(page))?.items?.length).toBe(5);
        await page.waitForTimeout(300);
        const s2 = await saved(page);
        expect(s2.items.map((i: any) => i.type)).toEqual(['sticky', 'sticky', 'image', 'sticky', 'sticky']);
        expect(s2.items.slice(3).map((i: any) => [i.text, i.x, i.y])).toEqual([['A', 120, 120], ['B', 280, 120]]);
    });

    test('AC-2: 遅れて届いた paste が別の文字なら fallback の付箋を取り消してその文字の付箋を置く。中身が空の paste（system clipboard を読めない）なら fallback の貼り付けを残す', async ({ page }) => {
        await setup(page, twoStickies());
        await page.locator('.canvas-item[data-id="a"]').click();
        await page.locator('.canvas-item[data-id="b"]').click({ modifiers: ['Shift'] });
        await page.keyboard.press('Meta+c');
        await interceptCmdVLikeVsCode(page, { afterMs: 200, payload: { text: '外でコピーしたメモ' } });
        await page.keyboard.press('Meta+v');
        await expect.poll(async () => (await saved(page))?.items?.map((i: any) => i.text)).toEqual(['A', 'B', '外でコピーしたメモ']);
        expect(await page.evaluate(() => (window as any).__itemsAtLatePaste.length)).toBe(4);
        await page.keyboard.press('Meta+z');
        await expect.poll(async () => (await saved(page)).items.map((i: any) => i.id)).toEqual(['a', 'b']);
        await expect(page.locator('[data-canvas-action="undo"]')).toBeDisabled();

        // 中身の無い paste: fallback で貼った中のクリップボード（付箋 2 枚）を残す（取り消さない・ほかに何も置かない）
        await page.locator('.canvas-item[data-id="a"]').click();
        await page.locator('.canvas-item[data-id="b"]').click({ modifiers: ['Shift'] });
        await interceptCmdVLikeVsCode(page, { afterMs: 200, payload: {} });
        await page.keyboard.press('Meta+v');
        await expect.poll(() => page.evaluate(() => (window as any).__itemsAtLatePaste?.length)).toBe(4);
        await page.waitForTimeout(400);
        const s = await saved(page);
        expect(s.items.map((i: any) => i.text)).toEqual(['A', 'B', 'A', 'B']);
        // 取り消した貼り付けはずらし幅も戻している（2 回目の Cmd+V も最初の位置）
        expect(s.items.slice(2).map((i: any) => [i.x, i.y])).toEqual([[120, 120], [280, 120]]);
    });

    test('AC-2: fallback で貼った後に動かしてから（最後の 1 歩ではない）遅れて画像の paste が届いたら、貼った付箋を消して（1 回の undo）画像を置く。undo は 1 歩ずつ前の状態に戻る', async ({ page }) => {
        await setup(page, twoStickies());
        await page.locator('.canvas-item[data-id="a"]').click();
        await page.locator('.canvas-item[data-id="b"]').click({ modifiers: ['Shift'] });
        await page.keyboard.press('Meta+c');
        await interceptCmdVLikeVsCode(page);
        await page.keyboard.press('Meta+v');
        await expect.poll(() => docIds(page)).toHaveLength(4);
        const pastedIds = (await docIds(page)).slice(2);
        // 貼った付箋（選ばれている）を矢印キーで動かす = 1 歩
        await page.keyboard.press('ArrowRight');
        await expect.poll(async () => (await page.evaluate(() => (window as any).FractalCanvas.getDoc().items.slice(2).map((i: any) => i.x)))).toEqual([121, 281]);
        await page.evaluate(() => (window as any).__deliverLatePaste({ png: true }));
        await expect.poll(async () => (await saved(page))?.items?.map((i: any) => i.type)).toEqual(['sticky', 'sticky', 'image']);
        expect((await saved(page)).items.slice(0, 2).map((i: any) => i.id)).toEqual(['a', 'b']);
        await expectScreenMatchesSaved(page);
        // undo: 画像 → 消した付箋（動かした後の位置）→ 動かす前 → 貼る前、の順に 1 歩ずつ
        await page.keyboard.press('Meta+z');
        await expect.poll(() => docTypes(page)).toEqual(['sticky', 'sticky']);
        await page.keyboard.press('Meta+z');
        await expect.poll(() => docIds(page)).toEqual(['a', 'b', ...pastedIds]);
        expect(await page.evaluate(() => (window as any).FractalCanvas.getDoc().items.slice(2).map((i: any) => i.x))).toEqual([121, 281]);
        await page.keyboard.press('Meta+z');
        await expect.poll(async () => (await page.evaluate(() => (window as any).FractalCanvas.getDoc().items.slice(2).map((i: any) => i.x)))).toEqual([120, 280]);
        await page.keyboard.press('Meta+z');
        await expect.poll(async () => (await saved(page)).items.map((i: any) => i.id)).toEqual(['a', 'b']);
        await expect(page.locator('[data-canvas-action="undo"]')).toBeDisabled();
        await expectScreenMatchesSaved(page);
    });
});
