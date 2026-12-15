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

/** 矢印のハンドル（青い丸 — round2 D12: 上下左右の 4 つ）。既定は今までの右 */
type Side = 'top' | 'right' | 'bottom' | 'left';
const handleOf = (page: Page, side: Side = 'right') => page.locator(`.canvas-connect-handle--${side}`);

/** item を選び、矢印のハンドル（青い丸 — 既定は右）を world 座標の to までドラッグして離す */
async function dragConnect(page: Page, fromId: string, to: { x: number; y: number }, side: Side = 'right') {
    await page.locator(`.canvas-item[data-id="${fromId}"]`).click();
    const hb = (await handleOf(page, side).boundingBox())!;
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
        const handle = handleOf(page);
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
        await page.keyboard.press('ArrowRight');   // round2 D7: 矢印 = 10px
        await expect.poll(async () => (await saved(page))?.items?.[0]?.x).toBe(10);
        await page.keyboard.press('Meta+z');
        await expect.poll(async () => (await saved(page))?.items?.[0]?.x).toBe(0);
        await page.keyboard.press('Meta+Shift+z');
        await expect.poll(async () => (await saved(page))?.items?.[0]?.x).toBe(10);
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
        await expect.poll(async () => (await saved(page))?.items?.[0]?.x).toBe(10);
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

    // spec 20261215-1541-mcp-canvas-write D4 / D5 で改めた（前の期待: 動かしている途中の外の updateData で動きをやめて外の中身で読み直し、保存せず、undo も
    // 消す — 「古い位置で上書きしない」ために画面の移動を捨てていた）。今は動きを止めずに待ち、離したあと正典で混ぜる（同じ付箋の位置の衝突は画面の側・
    // 文字は外の側）。外の変更は undo に積まない（undo は自分の移動だけを戻す）。入力中・変換中・保存待ちは canvas-external-merge.spec.ts MCW-AC-4
    test('AC-2: 動かしている途中に外の updateData が届いても、動きは止めずに離したあと外の変更と混ぜる（同じ付箋の位置は画面の動かした位置・文字は外の文字）。外の変更は undo に積まない（undo は自分の移動だけを戻す）', async ({ page }) => {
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
        // 動かしている間は画面を書き換えない（外の文字はまだ出ない）
        await expect(page.locator('.canvas-item[data-id="a"] .canvas-item-text')).toHaveText('A');
        await page.mouse.move(a.x + 120, a.y + 90, { steps: 3 });
        await page.mouse.up();
        await expect(page.locator('.canvas-item[data-id="a"] .canvas-item-text')).toHaveText('外で動かした');
        const doc = await page.evaluate(() => (window as any).__testApi.getDoc());
        expect(doc.items[0]).toMatchObject({ id: 'a', x: 100, y: 70, text: '外で動かした' });
        await expect.poll(async () => (await saved(page))?.items?.[0]).toMatchObject({ id: 'a', x: 100, y: 70, text: '外で動かした' });
        await expect(page.locator('[data-canvas-action="undo"]')).toBeEnabled();
        await page.locator('[data-canvas-action="undo"]').click();
        await expect.poll(async () => (await page.evaluate(() => (window as any).__testApi.getDoc())).items[0]).toMatchObject({ id: 'a', x: 0, y: 0, text: '外で動かした' });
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
        // spec 20261212-1730-canvas-zorder-step-frame-fill D3 で 1 つ前へ / 1 つ後ろへ（2 枚の四角 — 今までのこの 2 つの icon）を足し、最前面へ /
        // 最背面へは 3 枚の四角（ほかの 2 枚の上 / 下）の icon にした — 四角の数ではなく、重なった四角の SVG の icon（文字でない）かを見る
        for (const b of [front, back]) {
            await expect(b.locator('svg.canvas-icon')).toHaveCount(1);
            expect(await b.locator('svg.canvas-icon rect, svg.canvas-icon path').count()).toBeGreaterThanOrEqual(3);
            await expect(b.locator('svg.canvas-icon .canvas-icon-fill')).toHaveCount(1);   // 選んだもの（塗った四角）は 1 つ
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
        // 最後の「線だけ」は spec 20261207-1140-canvas-lines D3（先の空いた線 — canvas-lines.spec.ts の LN-AC-2）。
        // 「図形…」は spec 20261207-1142-canvas-shapes-uml D2（図形の一覧から選んで置いてつなぐ — canvas-shapes.spec.ts の SH-AC-2）
        await expect(menu.locator('[role="menuitem"]')).toHaveText(['付箋', 'テキスト', '四角', '丸', 'ひし形', '図形…', 'リンクを置く…', '画像', 'ファイル', '線だけ']);
        await expect(menu.locator('[role="menuitem"] svg.canvas-icon')).toHaveCount(10);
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

    test('AC-2: つなぐ先の候補はキーボードで選べ（矢印・Tab・Home / End・Space）、そのキーは外へ流さない。IME の変換中の Enter・Delete では選ばない / 元を消さない。元の item の上・別の item の上・読み取り専用では出さず（クリックだけはその向きの候補 — round2 D13）、ホイールで閉じる', async ({ page }) => {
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
        // ハンドルを押して離しただけ（動かしていない）: 離した所の候補ではなく、その向きに足す候補（round2 D13 — 詳しくは R2-AC-9）。
        // Esc で何も作らずに閉じる
        await page.locator('.canvas-item[data-id="a"]').click();
        const hb = (await handleOf(page).boundingBox())!;
        await page.mouse.click(hb.x + hb.width / 2, hb.y + hb.height / 2);
        await expect(menu).toBeVisible();
        await page.keyboard.press('Escape');
        await expect(menu).toHaveCount(0);
        expect((await saved(page)).items).toHaveLength(2);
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
        await expect(items.nth(9)).toBeFocused();   // 末尾は「線だけ」（spec 20261207-1140-canvas-lines D3 — 「図形…」を足して 10 個目）
        await page.keyboard.press('ArrowDown');   // 末尾から先頭へ回る
        await expect(items.nth(0)).toBeFocused();
        await page.keyboard.press('ArrowUp');
        await expect(items.nth(9)).toBeFocused();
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
        // Space で選ぶ（ひし形 — 末尾の「線だけ」から 5 つ上。間に「図形…」— spec 20261207-1142-canvas-shapes-uml D2）
        await page.keyboard.press('End');
        for (let i = 0; i < 5; i++) { await page.keyboard.press('ArrowUp'); }
        await expect(menu.locator('[data-connect-kind="diamond"]')).toBeFocused();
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
        await expect.poll(async () => (await page.evaluate(() => (window as any).FractalCanvas.getDoc().items.slice(2).map((i: any) => i.x)))).toEqual([130, 290]);
        await page.evaluate(() => (window as any).__deliverLatePaste({ png: true }));
        await expect.poll(async () => (await saved(page))?.items?.map((i: any) => i.type)).toEqual(['sticky', 'sticky', 'image']);
        expect((await saved(page)).items.slice(0, 2).map((i: any) => i.id)).toEqual(['a', 'b']);
        await expectScreenMatchesSaved(page);
        // undo: 画像 → 消した付箋（動かした後の位置）→ 動かす前 → 貼る前、の順に 1 歩ずつ
        await page.keyboard.press('Meta+z');
        await expect.poll(() => docTypes(page)).toEqual(['sticky', 'sticky']);
        await page.keyboard.press('Meta+z');
        await expect.poll(() => docIds(page)).toEqual(['a', 'b', ...pastedIds]);
        expect(await page.evaluate(() => (window as any).FractalCanvas.getDoc().items.slice(2).map((i: any) => i.x))).toEqual([130, 290]);
        await page.keyboard.press('Meta+z');
        await expect.poll(async () => (await page.evaluate(() => (window as any).FractalCanvas.getDoc().items.slice(2).map((i: any) => i.x)))).toEqual([120, 280]);
        await page.keyboard.press('Meta+z');
        await expect.poll(async () => (await saved(page)).items.map((i: any) => i.id)).toEqual(['a', 'b']);
        await expect(page.locator('[data-canvas-action="undo"]')).toBeDisabled();
        await expectScreenMatchesSaved(page);
    });

    // ── spec 20261207-0011-canvas-round2 D6: つなぐ候補の「リンクを置く…」「画像」「ファイル」──

    test('R2-AC-5: つなぐ候補の「リンクを置く…」はリンクのポップアップを出し、選んだリンクカードを離した所に置いて元から線でつなぐ（1 回の undo）。Esc では何も作らない', async ({ page }) => {
        await setup(page, { version: 1, id: 'c', title: '', items: [{ id: 'a', type: 'sticky', x: 60, y: 60, w: 160, h: 120, text: 'A' }], edges: [] });
        const md = 'fractal://note/notes/md/m1';
        await page.evaluate((u) => (window as any).__testApi.setLinkCandidates([{ url: u, title: 'メモ', kind: 'md', sub: false, context: '' }]), md);
        const menu = page.locator('.canvas-connect-menu');
        const picker = page.locator('.canvas-link-picker');
        const temp = page.locator('.canvas-edge-temp');
        await dragConnect(page, 'a', { x: 500, y: 300 });
        await menu.locator('[data-connect-kind="link"]').click();
        await expect(menu).toHaveCount(0);
        await expect(picker).toBeVisible();
        await expect(picker.locator('.canvas-link-picker-search')).toBeFocused();
        await expect(picker.locator('[role="option"]')).toHaveCount(1);   // host の候補が届いてから選ぶ
        // 選ぶまで、置く所までの仮の線を出したまま
        expect(await temp.getAttribute('d')).toBe('M140,120 L500,300');
        await page.keyboard.press('Enter');
        await expect(picker).toHaveCount(0);
        await expect.poll(async () => (await saved(page))?.items?.length).toBe(2);
        const s = await saved(page);
        expect(s.items[1]).toMatchObject({ type: 'link', link: md, x: 500 - 130, y: 300 - 52, w: 260, h: 104 });
        expect(s.edges).toEqual([{ id: expect.any(String), from: 'a', to: s.items[1].id }]);
        expect(await selection(page)).toEqual({ items: [s.items[1].id], edges: [] });
        expect(await temp.getAttribute('d')).toBe('');
        // 1 回の undo でカードと線の両方が消える
        await page.keyboard.press('Meta+z');
        await expect.poll(async () => { const t = await saved(page); return [t.items.length, t.edges.length]; }).toEqual([1, 0]);
        // ポップアップを Esc で閉じると何も作らない（仮の線も消える）
        await dragConnect(page, 'a', { x: 500, y: 300 });
        await menu.locator('[data-connect-kind="link"]').click();
        await expect(picker).toBeVisible();
        await page.keyboard.press('Escape');
        await expect(picker).toHaveCount(0);
        expect(await temp.getAttribute('d')).toBe('');
        await page.waitForTimeout(400);
        expect((await saved(page)).items).toHaveLength(1);
    });

    test('R2-AC-5: つなぐ候補の「画像」「ファイル」はファイルを選ぶ画面を開き（1 つだけ）、選んだものを離した所に置いて元から線でつなぐ（1 回の undo）。選ばずに閉じたら、次のツールバーの画像はつながない', async ({ page }) => {
        await setup(page, { version: 1, id: 'c', title: '', items: [{ id: 'a', type: 'sticky', x: 60, y: 60, w: 160, h: 120, text: 'A' }], edges: [] });
        const menu = page.locator('.canvas-connect-menu');
        // 画像（2 × 1 の PNG → 長い辺 64 に — 画像の貼り付けと同じ大きさの決め方）
        await dragConnect(page, 'a', { x: 500, y: 300 });
        let chooserP = page.waitForEvent('filechooser');
        await menu.locator('[data-connect-kind="image"]').click();
        let chooser = await chooserP;
        expect(chooser.isMultiple()).toBe(false);
        await chooser.setFiles({ name: 'shot.png', mimeType: 'image/png', buffer: Buffer.from(PNG_B64, 'base64') });
        await expect.poll(async () => (await saved(page))?.items?.length).toBe(2);
        let s = await saved(page);
        expect(s.items[1]).toMatchObject({ type: 'image', src: 'images/pasted-1.png', w: 64, h: 32, x: 500 - 32, y: 300 - 16 });
        expect(s.edges).toEqual([{ id: expect.any(String), from: 'a', to: s.items[1].id }]);
        expect(await selection(page)).toEqual({ items: [s.items[1].id], edges: [] });
        expect(await page.locator('.canvas-file-input').evaluate((n) => (n as HTMLInputElement).multiple)).toBe(true);
        await page.keyboard.press('Meta+z');
        await expect.poll(async () => { const t = await saved(page); return [t.items.length, t.edges.length]; }).toEqual([1, 0]);
        // ファイル（PDF → ファイルのカード。version 2 — round2 D2）
        await dragConnect(page, 'a', { x: 500, y: 300 });
        chooserP = page.waitForEvent('filechooser');
        await menu.locator('[data-connect-kind="file"]').click();
        chooser = await chooserP;
        expect(chooser.isMultiple()).toBe(false);
        await chooser.setFiles({ name: '資料.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4\n') });
        await expect.poll(async () => (await saved(page))?.items?.length).toBe(2);
        s = await saved(page);
        expect(s.version).toBe(2);
        expect(s.items[1]).toMatchObject({ type: 'file', src: 'files/資料.pdf', name: '資料.pdf', x: 500 - 120, y: 300 - 32, w: 240, h: 64 });
        expect(s.edges).toEqual([{ id: expect.any(String), from: 'a', to: s.items[1].id }]);
        await page.keyboard.press('Meta+z');
        await expect.poll(async () => { const t = await saved(page); return [t.items.length, t.edges.length]; }).toEqual([1, 0]);
        // 「画像」で開いて選ばずに閉じた（cancel）→ 次にツールバーの「画像」で選んだものはつながない（真ん中に置くだけ）
        await dragConnect(page, 'a', { x: 500, y: 300 });
        chooserP = page.waitForEvent('filechooser');
        await menu.locator('[data-connect-kind="image"]').click();
        await chooserP;
        await page.locator('.canvas-file-input').evaluate((n) => n.dispatchEvent(new Event('cancel')));
        chooserP = page.waitForEvent('filechooser');
        await page.locator('[data-canvas-action="add-image"]').click();
        chooser = await chooserP;
        expect(chooser.isMultiple()).toBe(true);
        await chooser.setFiles({ name: 'shot.png', mimeType: 'image/png', buffer: Buffer.from(PNG_B64, 'base64') });
        await expect.poll(async () => (await saved(page))?.items?.length).toBe(2);
        s = await saved(page);
        expect(s.items[1].type).toBe('image');
        expect(s.edges).toEqual([]);
    });

    test('R2-AC-5: Cmd+矢印の候補にも「リンクを置く…」「画像」「ファイル」があり、その向きに 60px あけて置いて元から線でつなぐ（1 回の undo）', async ({ page }) => {
        await setup(page, { version: 1, id: 'c', title: '', items: [{ id: 'a', type: 'sticky', x: 100, y: 100, w: 160, h: 120, text: 'A' }], edges: [] });
        const md = 'fractal://note/notes/md/m1';
        await page.evaluate((u) => (window as any).__testApi.setLinkCandidates([{ url: u, title: 'メモ', kind: 'md', sub: false, context: '' }]), md);
        const menu = page.locator('.canvas-connect-menu');
        await page.locator('.canvas-item[data-id="a"]').click();
        await page.keyboard.press('Meta+ArrowRight');
        await expect(menu.locator('[role="menuitem"]')).toHaveText(['付箋', 'テキスト', '四角', '丸', 'ひし形', '図形…', 'リンクを置く…', '画像', 'ファイル']);
        await page.keyboard.press('End');
        await page.keyboard.press('ArrowUp');
        await page.keyboard.press('ArrowUp');
        await expect(menu.locator('[data-connect-kind="link"]')).toBeFocused();
        await page.keyboard.press('Enter');
        await expect(page.locator('.canvas-link-picker')).toBeVisible();
        await expect(page.locator('.canvas-link-picker [role="option"]')).toHaveCount(1);   // host の候補が届いてから選ぶ
        await page.keyboard.press('Enter');
        await expect.poll(async () => (await saved(page))?.items?.length).toBe(2);
        let s = await saved(page);
        // リンクカード（260 × 104）は右に 60px あけ、縦は元の真ん中にそろえる
        expect(s.items[1]).toMatchObject({ type: 'link', link: md, x: 100 + 160 + 60, y: 100 + (120 - 104) / 2 });
        expect(s.edges).toEqual([{ id: expect.any(String), from: 'a', to: s.items[1].id }]);
        await page.keyboard.press('Meta+z');
        await expect.poll(async () => { const t = await saved(page); return [t.items.length, t.edges.length]; }).toEqual([1, 0]);
        // ファイル（下へ）
        await page.locator('.canvas-item[data-id="a"]').click();
        await page.keyboard.press('Meta+ArrowDown');
        await page.keyboard.press('End');
        const chooserP = page.waitForEvent('filechooser');
        await page.keyboard.press('Enter');
        const chooser = await chooserP;
        await chooser.setFiles({ name: 'memo.txt', mimeType: 'text/plain', buffer: Buffer.from('hello') });
        await expect.poll(async () => (await saved(page))?.items?.length).toBe(2);
        s = await saved(page);
        expect(s.items[1]).toMatchObject({ type: 'file', name: 'memo.txt', x: 100 + (160 - 240) / 2, y: 100 + 120 + 60 });
        expect(s.edges).toEqual([{ id: expect.any(String), from: 'a', to: s.items[1].id }]);
    });

    // ── spec 20261207-0011-canvas-round2 D12 / D13: 上下左右の青丸・青丸のクリック ──

    test('R2-AC-9: 選ぶと青丸が上下左右に 4 つ出て（枠から画面の 16px 外・辺の真ん中 — 右は今までの場所）、どれからドラッグしても今までどおり（item の上で離すとつなぎ、何も無い所で離すと離した所に候補 — 選ぶと 1 回の undo）', async ({ page }) => {
        await setup(page, {
            version: 1, id: 'c', title: '',
            items: [
                { id: 'a', type: 'sticky', x: 480, y: 260, w: 160, h: 120, text: 'A' },
                { id: 'r', type: 'sticky', x: 860, y: 260, w: 160, h: 120, text: 'R' },
                { id: 'b', type: 'sticky', x: 480, y: 540, w: 160, h: 100, text: 'B' },
            ],
            edges: [],
        });
        const menu = page.locator('.canvas-connect-menu');
        await page.locator('.canvas-item[data-id="a"]').click();
        const handles = page.locator('.canvas-connect-handle');
        await expect(handles).toHaveCount(4);
        expect(await handles.evaluateAll((ns) => ns.map((n) => [n.getAttribute('data-side'), n.getAttribute('data-id'), n.getAttribute('title')]))).toEqual(
            ['top', 'right', 'bottom', 'left'].map((side) => [side, 'a', 'ドラッグでつなぐ・クリックで作ってつなぐ']));
        // 位置: 画面の上の a の枠から 16px 外・辺の真ん中（倍率を変えても画面で同じ — 2 倍でも 16px）
        const centerOf = async (side: Side) => { const b = (await handleOf(page, side).boundingBox())!; return { x: b.x + b.width / 2, y: b.y + b.height / 2 }; };
        const near = (p: { x: number; y: number }, q: { x: number; y: number }) => {
            expect(Math.abs(p.x - q.x)).toBeLessThan(1.5);
            expect(Math.abs(p.y - q.y)).toBeLessThan(1.5);
        };
        for (const v of [{ x: 0, y: 0, scale: 1 }, { x: -600, y: -380, scale: 2 }]) {
            await page.evaluate((vv) => (window as any).FractalCanvas.setView(vv), v);
            const ab = (await page.locator('.canvas-item[data-id="a"]').boundingBox())!;
            near(await centerOf('right'), { x: ab.x + ab.width + 16, y: ab.y + ab.height / 2 });
            near(await centerOf('left'), { x: ab.x - 16, y: ab.y + ab.height / 2 });
            near(await centerOf('top'), { x: ab.x + ab.width / 2, y: ab.y - 16 });
            near(await centerOf('bottom'), { x: ab.x + ab.width / 2, y: ab.y + ab.height + 16 });
        }
        await page.evaluate(() => (window as any).FractalCanvas.setView({ x: 0, y: 0, scale: 1 }));
        // 右・下の青丸から別の item の上で離す: つなぐ（候補は出さない）
        await dragConnect(page, 'a', { x: 940, y: 320 }, 'right');
        await dragConnect(page, 'a', { x: 560, y: 590 }, 'bottom');
        await expect.poll(async () => (await saved(page))?.edges?.map((e: any) => [e.from, e.to])).toEqual([['a', 'r'], ['a', 'b']]);
        await expect(menu).toHaveCount(0);
        // 上の青丸から何も無い所で離す: 離した所のすぐ右下に候補 → 四角は離した所が真ん中（a からつなぐ・1 回の undo）
        await dragConnect(page, 'a', { x: 560, y: 90 }, 'top');
        await expect(menu).toBeVisible();
        const drop = await screenOf(page, { x: 560, y: 90 });
        const mb = (await menu.boundingBox())!;
        expect(mb.x - drop.x).toBeGreaterThanOrEqual(0);
        expect(mb.x - drop.x).toBeLessThan(20);
        expect(mb.y - drop.y).toBeGreaterThanOrEqual(0);
        expect(mb.y - drop.y).toBeLessThan(20);
        await menu.locator('[data-connect-kind="rect"]').click();
        await expect.poll(async () => (await saved(page))?.items?.length).toBe(4);
        let s = await saved(page);
        expect(s.items[3]).toMatchObject({ type: 'shape', shape: 'rect', x: 560 - 80, y: 90 - 50 });
        expect(s.edges.map((e: any) => [e.from, e.to])).toEqual([['a', 'r'], ['a', 'b'], ['a', s.items[3].id]]);
        await page.keyboard.press('Meta+z');
        await expect.poll(async () => { const t = await saved(page); return [t.items.length, t.edges.length]; }).toEqual([3, 2]);
        // 左の青丸から何も無い所で離す: 候補 → Esc では何も作らない
        await dragConnect(page, 'a', { x: 200, y: 320 }, 'left');
        await expect(menu).toBeVisible();
        await page.keyboard.press('Escape');
        await expect(menu).toHaveCount(0);
        await page.waitForTimeout(400);
        s = await saved(page);
        expect([s.items.length, s.edges.length]).toEqual([3, 2]);
    });

    test('R2-AC-9: 青丸をクリックするとその青丸の横に候補が出て、選ぶとその向きに 60px あけて置いて線でつなぐ（Cmd+矢印と同じ置き方 — 重なればさらに先へ。リンク・ファイルも）。新しいものを選び、付箋・テキストはそのまま文字の入力。1 回の undo。Esc・外のクリックでは何も作らない', async ({ page }) => {
        await setup(page, {
            version: 1, id: 'c', title: '',
            items: [
                { id: 'a', type: 'sticky', x: 520, y: 280, w: 160, h: 120, text: 'A' },
                { id: 'x', type: 'sticky', x: 290, y: 300, w: 160, h: 80, text: 'X' },   // a の左に 60px あけた所（300〜460）に重なる
            ],
            edges: [],
        });
        const md = 'fractal://note/notes/md/m1';
        await page.evaluate((u) => (window as any).__testApi.setLinkCandidates([{ url: u, title: 'メモ', kind: 'md', sub: false, context: '' }]), md);
        await recordWindowKeys(page);
        const menu = page.locator('.canvas-connect-menu');
        const temp = page.locator('.canvas-edge-temp');
        const counts = async () => { const t = await saved(page); return t ? [t.items.length, t.edges.length] : [2, 0]; };
        /** a を選んで side の青丸をクリックする（動かさない）。押した青丸の矩形を返す */
        const clickHandle = async (side: Side) => {
            await page.locator('.canvas-item[data-id="a"]').click();
            const hb = (await handleOf(page, side).boundingBox())!;
            await page.mouse.click(hb.x + hb.width / 2, hb.y + hb.height / 2);
            await expect(menu).toBeVisible();
            return hb;
        };

        // 右: 青丸の右に出て（縦は青丸の真ん中）、最初の候補に focus。仮の線は置く所（付箋の大きさで右に 60px）の真ん中まで。画面は動かさない
        let hb = await clickHandle('right');
        let mb = (await menu.boundingBox())!;
        expect(mb.x - (hb.x + hb.width)).toBeGreaterThanOrEqual(7);
        expect(mb.x - (hb.x + hb.width)).toBeLessThan(12);
        expect(Math.abs(mb.y + mb.height / 2 - (hb.y + hb.height / 2))).toBeLessThan(2);
        await expect(menu.locator('[role="menuitem"]')).toHaveText(['付箋', 'テキスト', '四角', '丸', 'ひし形', '図形…', 'リンクを置く…', '画像', 'ファイル']);
        await expect(menu.locator('[role="menuitem"]').first()).toBeFocused();
        expect(await temp.getAttribute('d')).toBe(`M600,340 L${680 + 60 + 80},340`);
        expect(await page.evaluate(() => (window as any).FractalCanvas.getView())).toEqual({ x: 0, y: 0, scale: 1 });
        // 四角: 右に 60px・縦は a の真ん中。a からつなぎ、四角を選ぶ（文字の入力には入らない）。1 回の undo で四角と線が消える
        await page.keyboard.press('ArrowDown');
        await page.keyboard.press('ArrowDown');
        await page.keyboard.press('Enter');
        await expect(menu).toHaveCount(0);
        await expect.poll(counts).toEqual([3, 1]);
        let s = await saved(page);
        expect(s.items[2]).toMatchObject({ type: 'shape', shape: 'rect', x: 680 + 60, y: 280 + (120 - 100) / 2, w: 160, h: 100 });
        expect(s.edges).toEqual([{ id: expect.any(String), from: 'a', to: s.items[2].id }]);
        expect(await selection(page)).toEqual({ items: [s.items[2].id], edges: [] });
        await expect(page.locator('.canvas-item--editing')).toHaveCount(0);
        await page.keyboard.press('Meta+z');
        await expect.poll(counts).toEqual([2, 0]);

        // 左: 青丸の左に出る。置く所（左に 60px）に x が重なる → x の向こうへ 60px（290 − 60 − 160 = 70）。付箋は文字の入力に入る
        hb = await clickHandle('left');
        mb = (await menu.boundingBox())!;
        expect(hb.x - (mb.x + mb.width)).toBeGreaterThanOrEqual(7);
        expect(hb.x - (mb.x + mb.width)).toBeLessThan(12);
        expect(await temp.getAttribute('d')).toBe(`M600,340 L${70 + 80},340`);
        await page.keyboard.press('Enter');
        await expect(page.locator('.canvas-item--editing .canvas-item-text')).toBeFocused();
        await page.keyboard.type('左');
        await page.keyboard.press('Escape');
        await expect.poll(async () => (await saved(page))?.items?.[2]?.text).toBe('左');
        s = await saved(page);
        expect(s.items[2]).toMatchObject({ type: 'sticky', x: 70, y: 280, w: 160, h: 120 });
        expect(s.edges).toEqual([{ id: expect.any(String), from: 'a', to: s.items[2].id }]);
        expect(await selection(page)).toEqual({ items: [s.items[2].id], edges: [] });
        await page.keyboard.press('Meta+z');   // 書いた文字
        await page.keyboard.press('Meta+z');   // 付箋と線（1 回）
        await expect.poll(counts).toEqual([2, 0]);

        // 上: 青丸の上に出る（横は青丸の真ん中）。テキスト（200 × 40）は上に 60px・横は a の真ん中。文字の入力に入る
        hb = await clickHandle('top');
        mb = (await menu.boundingBox())!;
        expect(hb.y - (mb.y + mb.height)).toBeGreaterThanOrEqual(7);
        expect(hb.y - (mb.y + mb.height)).toBeLessThan(12);
        expect(Math.abs(mb.x + mb.width / 2 - (hb.x + hb.width / 2))).toBeLessThan(2);
        await page.keyboard.press('ArrowDown');
        await page.keyboard.press('Enter');
        await expect(page.locator('.canvas-item--editing.canvas-item--text .canvas-item-text')).toBeFocused();
        await page.keyboard.press('Escape');
        await expect.poll(counts).toEqual([3, 1]);
        s = await saved(page);
        expect(s.items[2]).toMatchObject({ type: 'text', x: 520 + (160 - 200) / 2, y: 280 - 60 - 40 });
        expect(s.edges).toEqual([{ id: expect.any(String), from: 'a', to: s.items[2].id }]);
        await page.keyboard.press('Meta+z');
        await expect.poll(counts).toEqual([2, 0]);

        // 下: 青丸の下に出る。「リンクを置く…」のポップアップも同じ青丸の下に出て、選ぶと下に 60px あけて置いてつなぐ
        hb = await clickHandle('bottom');
        mb = (await menu.boundingBox())!;
        expect(mb.y - (hb.y + hb.height)).toBeGreaterThanOrEqual(7);
        expect(mb.y - (hb.y + hb.height)).toBeLessThan(12);
        await menu.locator('[data-connect-kind="link"]').click();
        const picker = page.locator('.canvas-link-picker');
        await expect(picker).toBeVisible();
        const pb = (await picker.boundingBox())!;
        expect(pb.y - (hb.y + hb.height)).toBeGreaterThanOrEqual(7);
        expect(pb.y - (hb.y + hb.height)).toBeLessThan(12);
        await expect(picker.locator('[role="option"]')).toHaveCount(1);
        await page.keyboard.press('Enter');
        await expect.poll(counts).toEqual([3, 1]);
        s = await saved(page);
        expect(s.items[2]).toMatchObject({ type: 'link', link: md, x: 520 + (160 - 260) / 2, y: 280 + 120 + 60 });
        expect(s.edges).toEqual([{ id: expect.any(String), from: 'a', to: s.items[2].id }]);
        await page.keyboard.press('Meta+z');
        await expect.poll(counts).toEqual([2, 0]);

        // 右から「ファイル」: ファイルを選ぶ画面（1 つ）→ 右に 60px・縦は a の真ん中にファイルのカードを置いてつなぐ
        await clickHandle('right');
        const chooserP = page.waitForEvent('filechooser');
        await page.keyboard.press('End');
        await page.keyboard.press('Enter');
        const chooser = await chooserP;
        expect(chooser.isMultiple()).toBe(false);
        await chooser.setFiles({ name: '資料.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4\n') });
        await expect.poll(counts).toEqual([3, 1]);
        s = await saved(page);
        expect(s.items[2]).toMatchObject({ type: 'file', src: 'files/資料.pdf', x: 680 + 60, y: 280 + (120 - 64) / 2 });
        expect(s.edges).toEqual([{ id: expect.any(String), from: 'a', to: s.items[2].id }]);
        await page.keyboard.press('Meta+z');
        await expect.poll(counts).toEqual([2, 0]);

        // Esc・外のクリック: 何も作らずに閉じる（仮の線も消える）
        await clickHandle('top');
        await page.keyboard.press('Escape');
        await expect(menu).toHaveCount(0);
        expect(await temp.getAttribute('d')).toBe('');
        await clickHandle('left');
        const far = await screenOf(page, { x: 1100, y: 120 });
        await page.mouse.click(far.x, far.y);
        await expect(menu).toHaveCount(0);
        expect(await temp.getAttribute('d')).toBe('');
        await page.waitForTimeout(400);
        expect(await counts()).toEqual([2, 0]);
        // 候補・canvas が処理したキー（↓・Enter・文字・Esc・Cmd+Z）は外へ流さない
        expect(await winKeys(page)).toEqual([]);
    });
});
