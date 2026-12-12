/**
 * canvas-line-bend-points.spec.ts — キャンバス: 線の形を手で直す（曲がり点）— 自動の形も残して切り替える（spec 20261211-1925-canvas-line-bend-points）
 *
 * - CBP-AC-2: 自動 / 手動の切り替え（浮くパネル・右クリック — 見た目が変わらない・前の点に戻る・1 回の undo）。手動の線の白い丸・青い点
 *   （足す・動かす・消す・全部消す）、直角の線の区間の平行な移動、Shift、Escape、1 回ずつの undo。自動の線では点を出さない（D2 / D3）
 * - CBP-AC-3: 両端が同じだけ動くと点も動き、片方だけならその場（D4）。コピー・貼り付け・切り取り＋貼り付けで points / manual も写り、貼り付けの
 *   ずらし分だけ動く。選んだ所の画像も手動の形（D5）
 * モデルの決まり（欄・形・version・端の動き・割合・D6）は test/unit/canvas-model.spec.ts（CBP-AC-1 / 3 / 4）、古い版との互換は
 * test/unit/canvas-compat-rc9.spec.ts（CBP-AC-1）、線の端に付けた線（D6）の操作は test/specs/canvas-lines.spec.ts（CBP-AC-4）。
 *
 * ハーネス: test/build-standalone-canvas.js → test/html/standalone-canvas.html（本物の canvas.js / canvas-render.js / canvas-model.js・
 * 本物の ja の i18n の表）。保存は hostBridge.saveCanvas を本番と同じ経路で通す。
 */
import { test, expect, Page } from '@playwright/test';

const MOD = process.platform === 'darwin' ? 'Meta' : 'Control';
type P = { x: number; y: number };

async function setup(page: Page, data: unknown) {
    await page.goto('/standalone-canvas.html');
    await page.waitForFunction(() => (window as any).__testApi?.ready);
    await page.evaluate((d) => {
        const api = (window as any).__testApi;
        api.setExportImageStubs({});
        api.setExportReply(null);
        api.initCanvas(d);
    }, data as any);
    await page.evaluate(() => (window as any).FractalCanvas.setView({ x: 20, y: 20, scale: 1 }));
}

const saved = (page: Page) => page.evaluate(() => (window as any).__testApi.getSaved());
const doc = (page: Page) => page.evaluate(() => (window as any).FractalCanvas.getDoc());
const selection = (page: Page): Promise<{ items: string[]; edges: string[] }> => page.evaluate(() => (window as any).FractalCanvas.getSelection());
const edgeOf = async (page: Page, id: string) => (await doc(page)).edges.find((e: any) => e.id === id) || null;
const itemOf = async (page: Page, id: string) => (await doc(page)).items.find((i: any) => i.id === id) || null;
const panel = (page: Page) => page.locator('.canvas-float-panel');
const opBtn = (page: Page, op: string) => panel(page).locator(`.canvas-float-btn[data-float-op="${op}"]`);
const popOpt = (page: Page, value: string) => page.locator(`.canvas-float-pop .canvas-float-option[data-float-value="${value}"]`);
const ctxMenu = (page: Page) => page.locator('.canvas-context-menu');
const bends = (page: Page) => page.locator('.canvas-edge-bend');
const mids = (page: Page) => page.locator('.canvas-edge-bend-mid');
const sent = (page: Page, type: string): Promise<any[]> => page.evaluate((t) => (window as any).__testApi.messages.filter((m: any) => m.type === t), type);

/** world 座標の点の画面の位置（今の表示位置・倍率で） */
async function screenOf(page: Page, p: P) {
    const vp = (await page.locator('.canvas-viewport').boundingBox())!;
    const v = await page.evaluate(() => (window as any).FractalCanvas.getView());
    return { x: vp.x + v.x + p.x * v.scale, y: vp.y + v.y + p.y * v.scale };
}

/** world の from から to へマウスでドラッグする（押す・動かす・離す — holdAt は離す前） */
async function dragWorld(page: Page, from: P, to: P, opts: { steps?: number; holdAt?: (p: Page) => Promise<void> } = {}) {
    const a = await screenOf(page, from), b = await screenOf(page, to);
    await page.mouse.move(a.x, a.y);
    await page.mouse.down();
    await page.mouse.move(b.x, b.y, { steps: opts.steps || 6 });
    if (opts.holdAt) { await opts.holdAt(page); }
    await page.mouse.up();
}

/** 要素（白い丸・青い点）の真ん中から world の to へドラッグする */
async function dragElementTo(page: Page, sel: string, to: P, holdAt?: (p: Page) => Promise<void>) {
    const hb = (await page.locator(sel).first().boundingBox())!;
    await page.mouse.move(hb.x + hb.width / 2, hb.y + hb.height / 2);
    await page.mouse.down();
    const b = await screenOf(page, to);
    await page.mouse.move(b.x, b.y, { steps: 6 });
    if (holdAt) { await holdAt(page); }
    await page.mouse.up();
}

/** 線の形（正典 CanvasRender.edgeGeometries — 本物の描画と同じ） */
const geoOf = (page: Page, id: string) => page.evaluate((eid) => {
    const w = window as any;
    return w.CanvasRender.edgeGeometries(w.FractalCanvas.getDoc())[eid] || null;
}, id);

/** 描いている線の path の d（本物の DOM） */
const pathD = (page: Page, id: string) => page.locator(`.canvas-edge[data-edge-id="${id}"] .canvas-edge-line`).getAttribute('d');

/** 描いている線の path の点（M / L の点 — 折れ線） */
async function pathPoints(page: Page, id: string): Promise<P[]> {
    const d = (await pathD(page, id)) || '';
    const nums = (d.match(/-?\d+(\.\d+)?(e-?\d+)?/g) || []).map(Number);
    const pts: P[] = [];
    for (let i = 0; i + 1 < nums.length; i += 2) { pts.push({ x: nums[i], y: nums[i + 1] }); }
    return pts;
}

/** 線の形をなぞる点（正典 edgePathPoints — 細かく） */
const tracePoints = (page: Page, id: string, n = 400): Promise<P[]> => page.evaluate(({ eid, k }) => {
    const w = window as any;
    const g = w.CanvasRender.edgeGeometries(w.FractalCanvas.getDoc())[eid];
    return g ? w.CanvasModel.edgePathPoints(g, k) : [];
}, { eid: id, k: n });

/** 2 つのなぞった形のいちばん大きな離れ（world px） */
function maxDeviation(a: P[], b: P[]) {
    let m = 0;
    for (const p of a) {
        let best = Infinity;
        for (const q of b) { best = Math.min(best, Math.hypot(p.x - q.x, p.y - q.y)); }
        m = Math.max(m, best);
    }
    return m;
}

/** 点 p となぞった形のいちばん近い離れ */
function distTo(pts: P[], p: P) {
    let best = Infinity;
    for (let i = 1; i < pts.length; i++) {
        const a = pts[i - 1], b = pts[i], dx = b.x - a.x, dy = b.y - a.y, l2 = dx * dx + dy * dy;
        const k = l2 > 0 ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / l2)) : 0;
        best = Math.min(best, Math.hypot(p.x - (a.x + dx * k), p.y - (a.y + dy * k)));
    }
    return best;
}

/** どの区間も横か縦（直角の線） */
const orthogonal = (pts: P[]) => pts.every((p, i) => i === 0 || Math.abs(p.x - pts[i - 1].x) < 1e-6 || Math.abs(p.y - pts[i - 1].y) < 1e-6);

/** world の点をクリックする（線を選ぶ） */
async function clickAt(page: Page, p: P, opts: { button?: 'left' | 'right' } = {}) {
    const s = await screenOf(page, p);
    await page.mouse.click(s.x, s.y, { button: opts.button || 'left' });
}

/** 線の真ん中（正典 CanvasRender.edgeMidpoint）をクリックする */
async function clickEdge(page: Page, id: string, opts: { button?: 'left' | 'right' } = {}) {
    const mid = await page.evaluate((eid) => {
        const w = window as any;
        const d = w.FractalCanvas.getDoc();
        return w.CanvasRender.edgeMidpoint(d, d.edges.find((e: any) => e.id === eid));
    }, id);
    await clickAt(page, mid, opts);
}

/** 青い点・白い丸の world の位置（data-index の順） */
const handlePos = (page: Page, sel: string): Promise<Array<P & { index: number; axis: string | null }>> => page.evaluate((s) => {
    return Array.from(document.querySelectorAll(s)).map((el) => {
        const h = el as HTMLElement;
        return { x: parseFloat(h.style.left), y: parseFloat(h.style.top), index: Number(h.getAttribute('data-index')), axis: h.getAttribute('data-axis') };
    });
}, sel);

const shape = (id: string, x: number, y: number, w = 160, h = 100) => ({ id, type: 'shape', x, y, w, h, text: id.toUpperCase(), color: 'blue', shape: 'rect' });
const canvasOf = (items: any[], edges: any[] = [], version = 1) => ({ version, id: 'c', title: '', items, edges });

test.describe('canvas の線の曲がり点（spec 20261211-1925-canvas-line-bend-points）', () => {
    test('CBP-AC-2: 浮くパネルと右クリックの「形（自動 / 手動）」— 手動にしても見た目は変わらず（直角の線は今の角が点に・曲線は真ん中の点・直線は点なし）、自動に戻すと点は覚えたまま今の自動の形、また手動にすると前の点に戻る。どれも 1 回の undo', async ({ page }) => {
        await setup(page, canvasOf([shape('a', 60, 60), shape('b', 460, 300), shape('c', 60, 560), shape('d', 460, 560)], [
            { id: 'el', from: 'a', to: 'b', route: 'elbow' },
            { id: 'st', from: 'c', to: 'd' },
            { id: 'cv', fromPoint: { x: 760, y: 80 }, toPoint: { x: 1000, y: 420 }, route: 'curve', toEnd: 'none' },
        ]));
        // 直角の線: 浮くパネルの「形（自動 / 手動）」→ 手動
        await clickAt(page, { x: 340, y: 230 });
        expect(await selection(page)).toEqual({ items: [], edges: ['el'] });
        await expect(bends(page)).toHaveCount(0);   // 自動の線には点を出さない
        await expect(mids(page)).toHaveCount(0);
        const elBefore = await pathPoints(page, 'el');
        expect(elBefore.length).toBe(4);
        await expect(opBtn(page, 'edge-bend')).toHaveAttribute('aria-label', '形（自動 / 手動）');
        await opBtn(page, 'edge-bend').click();
        await expect(popOpt(page, 'auto')).toHaveAttribute('aria-pressed', 'true');
        await expect(popOpt(page, 'manual')).toHaveAttribute('aria-pressed', 'false');
        await popOpt(page, 'manual').click();
        await expect.poll(async () => (await edgeOf(page, 'el')).manual).toBe(true);
        // 今の角が曲がり点・形は 1px も変わらない
        expect((await edgeOf(page, 'el')).points).toEqual(elBefore.slice(1, -1));
        expect(await pathPoints(page, 'el')).toEqual(elBefore);
        await expect(mids(page)).toHaveCount(3);   // 直角の線は区間ごとの青い点だけ（白い丸は無い）
        await expect(bends(page)).toHaveCount(0);
        await expect.poll(async () => (await saved(page))?.edges?.[0]?.manual).toBe(true);
        // 1 回の undo で自動（点も無い）に戻り、redo で手動
        await page.keyboard.press(`${MOD}+z`);
        await expect.poll(() => edgeOf(page, 'el')).toEqual({ id: 'el', from: 'a', to: 'b', route: 'elbow' });
        await page.keyboard.press(`${MOD}+Shift+z`);
        await expect.poll(async () => (await edgeOf(page, 'el')).manual).toBe(true);
        const remembered = (await edgeOf(page, 'el')).points;
        // 右クリックの「自動」: manual を消し、点は覚えたまま（自動の形 — 今の形と同じ）
        await clickAt(page, { x: 340, y: 230 }, { button: 'right' });
        await expect(ctxMenu(page)).toBeVisible();
        await expect(ctxMenu(page).locator('[data-canvas-menu="edge-bend-manual"]')).toHaveAttribute('aria-checked', 'true');
        await ctxMenu(page).locator('[data-canvas-menu="edge-bend-auto"]').click();
        await expect.poll(async () => (await edgeOf(page, 'el')).manual).toBeUndefined();
        expect((await edgeOf(page, 'el')).points).toEqual(remembered);
        expect(await pathPoints(page, 'el')).toEqual(elBefore);
        await expect(mids(page)).toHaveCount(0);
        // 自動のまま b を動かすと自動の形が変わる（点は使わない）。もう一度手動にすると前の点に戻る（今の自動の形からは作らない）
        await page.locator('.canvas-item[data-id="b"]').click();
        await dragWorld(page, { x: 540, y: 350 }, { x: 540, y: 470 });
        await expect.poll(async () => (await itemOf(page, 'b')).y).toBe(420);
        const autoMoved = await pathPoints(page, 'el');
        expect(autoMoved).not.toEqual(elBefore);   // 自動の形は今の端から引き直す（覚えた点は使わない）
        expect(orthogonal(autoMoved)).toBe(true);
        expect((await edgeOf(page, 'el')).points).toEqual(remembered);   // 片方の端だけ動いた — 点はその場（D4）
        await clickEdge(page, 'el');
        expect(await selection(page)).toEqual({ items: [], edges: ['el'] });
        await opBtn(page, 'edge-bend').click();
        await popOpt(page, 'manual').click();
        await expect.poll(async () => (await edgeOf(page, 'el')).manual).toBe(true);
        expect((await edgeOf(page, 'el')).points).toEqual(remembered);
        const back = await pathPoints(page, 'el');
        expect(orthogonal(back)).toBe(true);
        for (const p of remembered) { expect(distTo(back, p)).toBeLessThan(1e-6); }   // 覚えた角を通る（端と最後の角の間は直角につなぎ直す）
        // 直線: 手動にしても点は無く形も同じ
        await clickAt(page, { x: 340, y: 610 });
        expect(await selection(page)).toEqual({ items: [], edges: ['st'] });
        const stBefore = await pathD(page, 'st');
        await opBtn(page, 'edge-bend').click();
        await popOpt(page, 'manual').click();
        await expect.poll(() => edgeOf(page, 'st')).toEqual({ id: 'st', from: 'c', to: 'd', manual: true });
        expect(await pathD(page, 'st')).toBe(stBefore);
        await expect(mids(page)).toHaveCount(1);   // 点の無い手動の線は真ん中に青い点 1 つ（ドラッグで点を足す）
        // 曲線: 真ん中の点 1 つ — なめらかに通り、形はほとんど変わらない
        await clickAt(page, { x: 760 + 1, y: 80 + 1 });
        const cvGeo = await geoOf(page, 'cv');
        await clickAt(page, { x: cvGeo.mx, y: cvGeo.my });
        expect(await selection(page)).toEqual({ items: [], edges: ['cv'] });
        const cvBefore = await tracePoints(page, 'cv');
        await opBtn(page, 'edge-bend').click();
        await popOpt(page, 'manual').click();
        await expect.poll(async () => (await edgeOf(page, 'cv')).manual).toBe(true);
        const cvPts = (await edgeOf(page, 'cv')).points;
        expect(cvPts.length).toBe(1);
        expect(Math.hypot(cvPts[0].x - cvGeo.mx, cvPts[0].y - cvGeo.my)).toBeLessThan(1e-3);
        expect(maxDeviation(cvBefore, await tracePoints(page, 'cv'))).toBeLessThan(0.5);
        expect(await pathD(page, 'cv')).toMatch(/^M[\d.,-]+( C[\d., -]+){2}$/);   // 区間ごとの 3 次ベジェ（2 区間）
        await expect(bends(page)).toHaveCount(1);
        await expect(mids(page)).toHaveCount(2);
    });

    test('CBP-AC-2: 手動の直線・曲線の青い点をドラッグするとそこに曲がり点ができて線がそこを通り、白い丸で動き、ダブルクリック・右クリックの「点を消す」で消え、「形を元に戻す」で全部消える（手動のまま）。どれも 1 回の undo。自動の線には丸を出さない', async ({ page }) => {
        await setup(page, canvasOf([], [
            { id: 'p', fromPoint: { x: 100, y: 100 }, toPoint: { x: 500, y: 100 }, manual: true },
            { id: 'q', fromPoint: { x: 100, y: 500 }, toPoint: { x: 500, y: 500 }, route: 'curve', manual: true },
            { id: 'auto', fromPoint: { x: 700, y: 100 }, toPoint: { x: 900, y: 300 }, points: [{ x: 900, y: 100 }] },
        ], 3));
        // 自動の線（覚えた点があっても）: 点は出さない・形は直線のまま
        await clickAt(page, { x: 800, y: 200 });
        expect(await selection(page)).toEqual({ items: [], edges: ['auto'] });
        await expect(bends(page)).toHaveCount(0);
        await expect(mids(page)).toHaveCount(0);
        expect(await pathPoints(page, 'auto')).toEqual([{ x: 700, y: 100 }, { x: 900, y: 300 }]);
        // 手動の直線（点なし）: 真ん中に青い点 1 つ
        await clickAt(page, { x: 200, y: 100 });
        expect(await selection(page)).toEqual({ items: [], edges: ['p'] });
        await expect(bends(page)).toHaveCount(0);
        expect(await handlePos(page, '.canvas-edge-bend-mid')).toEqual([{ x: 300, y: 100, index: 0, axis: null }]);
        // 青い点を (300, 250) へ: そこに点ができて折れ線（1 回の undo）
        await dragElementTo(page, '.canvas-edge-bend-mid', { x: 300, y: 250 });
        await expect.poll(async () => (await edgeOf(page, 'p')).points).toEqual([{ x: 300, y: 250 }]);
        expect(await pathPoints(page, 'p')).toEqual([{ x: 100, y: 100 }, { x: 300, y: 250 }, { x: 500, y: 100 }]);
        await expect(bends(page)).toHaveCount(1);
        await expect(mids(page)).toHaveCount(2);
        await page.keyboard.press(`${MOD}+z`);
        await expect.poll(() => edgeOf(page, 'p')).toEqual({ id: 'p', fromPoint: { x: 100, y: 100 }, toPoint: { x: 500, y: 100 }, manual: true });
        await page.keyboard.press(`${MOD}+Shift+z`);
        await expect.poll(async () => (await edgeOf(page, 'p')).points).toEqual([{ x: 300, y: 250 }]);
        // 白い丸を (320, 300) へ動かす
        await dragElementTo(page, '.canvas-edge-bend', { x: 320, y: 300 });
        await expect.poll(async () => (await edgeOf(page, 'p')).points).toEqual([{ x: 320, y: 300 }]);
        // 最初の区間の青い点を (200, 60) へ: その区間に点を足す（並びの先頭）
        const m0 = (await handlePos(page, '.canvas-edge-bend-mid')).find((m) => m.index === 0)!;
        expect(m0).toMatchObject({ x: 210, y: 200 });
        await dragWorld(page, m0, { x: 200, y: 60 });
        await expect.poll(async () => (await edgeOf(page, 'p')).points).toEqual([{ x: 200, y: 60 }, { x: 320, y: 300 }]);
        expect(await pathPoints(page, 'p')).toEqual([{ x: 100, y: 100 }, { x: 200, y: 60 }, { x: 320, y: 300 }, { x: 500, y: 100 }]);
        // 白い丸のダブルクリックで消す（1 回の undo で戻る）
        const b0 = await screenOf(page, { x: 200, y: 60 });
        await page.mouse.dblclick(b0.x, b0.y);
        await expect.poll(async () => (await edgeOf(page, 'p')).points).toEqual([{ x: 320, y: 300 }]);
        await page.keyboard.press(`${MOD}+z`);
        await expect.poll(async () => (await edgeOf(page, 'p')).points).toEqual([{ x: 200, y: 60 }, { x: 320, y: 300 }]);
        // 白い丸の右クリック → 「点を消す」
        await clickAt(page, { x: 320, y: 300 }, { button: 'right' });
        await expect(ctxMenu(page)).toBeVisible();
        await expect(ctxMenu(page).locator('[data-canvas-menu="edge-bend-delete"]')).toHaveText('点を消す');
        await ctxMenu(page).locator('[data-canvas-menu="edge-bend-delete"]').click();
        await expect.poll(async () => (await edgeOf(page, 'p')).points).toEqual([{ x: 200, y: 60 }]);
        // 線の右クリック → 「形を元に戻す」: 点を全部消す（手動のまま — 点の無い形）。1 回の undo で戻る
        await clickAt(page, { x: 350, y: 80 }, { button: 'right' });
        await expect(ctxMenu(page).locator('[data-canvas-menu="edge-bend-reset"]')).toHaveText('形を元に戻す');
        await ctxMenu(page).locator('[data-canvas-menu="edge-bend-reset"]').click();
        await expect.poll(() => edgeOf(page, 'p')).toEqual({ id: 'p', fromPoint: { x: 100, y: 100 }, toPoint: { x: 500, y: 100 }, manual: true });
        expect(await pathPoints(page, 'p')).toEqual([{ x: 100, y: 100 }, { x: 500, y: 100 }]);
        await page.keyboard.press(`${MOD}+z`);
        await expect.poll(async () => (await edgeOf(page, 'p')).points).toEqual([{ x: 200, y: 60 }]);
        // 手動の曲線: 青い点を下へ — 曲線がその点をなめらかに通る（3 次ベジェの並び）
        await clickAt(page, { x: 200, y: 500 });
        expect(await selection(page)).toEqual({ items: [], edges: ['q'] });
        await dragElementTo(page, '.canvas-edge-bend-mid', { x: 300, y: 640 });
        await expect.poll(async () => (await edgeOf(page, 'q')).points).toEqual([{ x: 300, y: 640 }]);
        expect(distTo(await tracePoints(page, 'q'), { x: 300, y: 640 })).toBeLessThan(1e-6);
        expect(await pathD(page, 'q')).toMatch(/^M100,500( C[\d., -]+){2}$/);
    });

    test('CBP-AC-2: 手動の直角の線は区間の真ん中の青い点をドラッグすると、その区間が平行に動き（直角のまま・隣の区間が伸び縮み）、端に付いた区間は端の近くに段を足して動く。1 回ずつの undo', async ({ page }) => {
        await setup(page, canvasOf([shape('a', 60, 60), shape('b', 460, 300)], [{ id: 'el', from: 'a', to: 'b', route: 'elbow', manual: true }]));
        await clickAt(page, { x: 340, y: 230 });
        expect(await selection(page)).toEqual({ items: [], edges: ['el'] });
        const start = await pathPoints(page, 'el');
        expect(start).toEqual([{ x: 220, y: 110 }, { x: 340, y: 110 }, { x: 340, y: 350 }, { x: 460, y: 350 }]);
        const hs = await handlePos(page, '.canvas-edge-bend-mid');
        expect(hs).toEqual([
            { x: 280, y: 110, index: 0, axis: 'h' }, { x: 340, y: 230, index: 1, axis: 'v' }, { x: 400, y: 350, index: 2, axis: 'h' },
        ]);
        await expect(bends(page)).toHaveCount(0);
        // 縦の区間を右へ 60（上下に動かしても縦の区間は横にだけ動く）
        await dragWorld(page, { x: 340, y: 230 }, { x: 400, y: 260 });
        await expect.poll(async () => (await edgeOf(page, 'el')).points).toEqual([{ x: 400, y: 110 }, { x: 400, y: 350 }]);
        let pts = await pathPoints(page, 'el');
        expect(pts).toEqual([{ x: 220, y: 110 }, { x: 400, y: 110 }, { x: 400, y: 350 }, { x: 460, y: 350 }]);
        expect(orthogonal(pts)).toBe(true);
        // 端に付いた最初の横の区間を下へ 40: 端（a の右の辺の真ん中）から 20 出た所に段を足して動く（端は動かない）
        await dragWorld(page, { x: 310, y: 110 }, { x: 310, y: 150 });
        await expect.poll(async () => (await edgeOf(page, 'el')).points).toEqual([{ x: 240, y: 110 }, { x: 240, y: 150 }, { x: 400, y: 150 }, { x: 400, y: 350 }]);
        pts = await pathPoints(page, 'el');
        expect(pts[0]).toEqual({ x: 220, y: 110 });
        expect(pts[pts.length - 1]).toEqual({ x: 460, y: 350 });
        expect(orthogonal(pts)).toBe(true);
        // 1 回ずつの undo
        await page.keyboard.press(`${MOD}+z`);
        await expect.poll(async () => (await edgeOf(page, 'el')).points).toEqual([{ x: 400, y: 110 }, { x: 400, y: 350 }]);
        await page.keyboard.press(`${MOD}+z`);
        await expect.poll(() => edgeOf(page, 'el')).toEqual({ id: 'el', from: 'a', to: 'b', route: 'elbow', manual: true });
        expect(await pathPoints(page, 'el')).toEqual(start);
    });

    test('CBP-AC-2: Shift を押しながら曲がり点を動かす・足すと、隣の点（端は端の基準の点）から 0°・45°・90° にそろう。Escape で離す前にやめると元のまま（保存も undo もしない）', async ({ page }) => {
        await setup(page, canvasOf([], [{ id: 'p', fromPoint: { x: 100, y: 100 }, toPoint: { x: 500, y: 100 }, points: [{ x: 300, y: 300 }], manual: true }], 3));
        await clickAt(page, { x: 200, y: 200 });
        expect(await selection(page)).toEqual({ items: [], edges: ['p'] });
        // 白い丸を Shift で (290, 302) へ: 終点 (500, 100) から 135° の (294, 306)（始点からの 45° の (296, 296) より近い）
        await page.keyboard.down('Shift');
        await dragElementTo(page, '.canvas-edge-bend', { x: 290, y: 302 });
        await page.keyboard.up('Shift');
        await expect.poll(async () => (await edgeOf(page, 'p')).points).toEqual([{ x: 294, y: 306 }]);
        // 青い点（始点との区間）を Shift で (180, 104) へ: 始点 (100, 100) から 0° — 横にそろう
        const m0 = (await handlePos(page, '.canvas-edge-bend-mid')).find((m) => m.index === 0)!;
        await page.keyboard.down('Shift');
        await dragWorld(page, m0, { x: 180, y: 104 });
        await page.keyboard.up('Shift');
        await expect.poll(async () => (await edgeOf(page, 'p')).points).toEqual([{ x: 180, y: 100 }, { x: 294, y: 306 }]);
        // ドラッグの途中で Escape: やめて元のまま（離すまでは写しで描くだけ）
        const before = await edgeOf(page, 'p');
        await expect.poll(async () => (await saved(page))?.edges?.[0]?.points).toEqual(before.points);   // 前の操作の保存が済んでから
        const savedBefore = JSON.stringify(await saved(page));
        const saves = (await sent(page, 'saveCanvas')).length;
        const c = await screenOf(page, { x: 294, y: 306 }), to = await screenOf(page, { x: 360, y: 410 });
        await page.mouse.move(c.x, c.y);
        await page.mouse.down();
        await page.mouse.move(to.x, to.y, { steps: 6 });
        // 写しで描くだけ — 中身は変えない
        expect(await edgeOf(page, 'p')).toEqual(before);
        const during = await pathPoints(page, 'p');
        expect(during[2]).toEqual({ x: 360, y: 410 });
        // Escape: やめる（元のまま・保存しない）
        await page.keyboard.press('Escape');
        await page.mouse.up();
        expect(await edgeOf(page, 'p')).toEqual(before);
        expect(await pathPoints(page, 'p')).toEqual([{ x: 100, y: 100 }, { x: 180, y: 100 }, { x: 294, y: 306 }, { x: 500, y: 100 }]);
        await page.waitForTimeout(400);
        expect(JSON.stringify(await saved(page))).toBe(savedBefore);
        expect((await sent(page, 'saveCanvas')).length).toBe(saves);
        // undo は前の操作（Shift の足す）を戻す — Escape は undo を積まない
        await page.keyboard.press(`${MOD}+z`);
        await expect.poll(async () => (await edgeOf(page, 'p')).points).toEqual([{ x: 294, y: 306 }]);
    });

    test('CBP-AC-3: 両端が同じだけ動く（両端の図形を一緒に動かす・矢印キー・点の端の線ごと動かす）と曲がり点も一緒に動き、片方の端だけなら点はその場（直角の線は端と最初の点の間を直角でつなぎ直す）。1 回ずつの undo', async ({ page }) => {
        await setup(page, canvasOf([shape('a', 60, 60), shape('b', 460, 300)], [
            { id: 'el', from: 'a', to: 'b', route: 'elbow', manual: true, points: [{ x: 340, y: 110 }, { x: 340, y: 350 }] },
            { id: 'fr', fromPoint: { x: 100, y: 600 }, toPoint: { x: 500, y: 600 }, manual: true, points: [{ x: 300, y: 700 }] },
        ], 3));
        // 片方の端（a）だけを動かす: 点はその場、端と最初の点の間は直角につなぎ直す
        await page.locator('.canvas-item[data-id="a"]').click();
        await dragWorld(page, { x: 140, y: 110 }, { x: 140, y: 30 });
        await expect.poll(async () => (await itemOf(page, 'a')).y).toBe(-20);
        expect((await edgeOf(page, 'el')).points).toEqual([{ x: 340, y: 110 }, { x: 340, y: 350 }]);
        let pts = await pathPoints(page, 'el');
        expect(orthogonal(pts)).toBe(true);
        expect(pts[0]).toEqual({ x: 220, y: 30 });   // a の右の辺の真ん中から
        expect(distTo(pts, { x: 340, y: 110 })).toBeLessThan(1e-6);   // 点を通る（まっすぐ並んだ点は折れ目にならない）
        expect(distTo(pts, { x: 340, y: 350 })).toBeLessThan(1e-6);
        // 両端の図形を一緒に動かす: 点も同じだけ動く（1 回の undo で両方戻る）
        await page.keyboard.down('Shift');
        await page.locator('.canvas-item[data-id="b"]').click();
        await page.keyboard.up('Shift');
        expect((await selection(page)).items.sort()).toEqual(['a', 'b']);
        await dragWorld(page, { x: 540, y: 350 }, { x: 590, y: 380 });
        await expect.poll(async () => (await itemOf(page, 'b')).x).toBe(510);
        expect((await edgeOf(page, 'el')).points).toEqual([{ x: 390, y: 140 }, { x: 390, y: 380 }]);
        await page.keyboard.press(`${MOD}+z`);
        await expect.poll(async () => (await edgeOf(page, 'el')).points).toEqual([{ x: 340, y: 110 }, { x: 340, y: 350 }]);
        expect((await itemOf(page, 'b')).x).toBe(460);
        // 矢印キー（両端の図形を選んで → 10px）
        await page.keyboard.press('ArrowRight');
        await expect.poll(async () => (await edgeOf(page, 'el')).points).toEqual([{ x: 350, y: 110 }, { x: 350, y: 350 }]);
        // 点の端の線ごと動かす（線の真ん中のドラッグ）: 点もポインタと一緒
        await page.keyboard.press('Escape');
        await clickAt(page, { x: 150, y: 625 });   // 区間の真ん中（青い点 — 点を足す）でない所
        expect(await selection(page)).toEqual({ items: [], edges: ['fr'] });
        await dragWorld(page, { x: 150, y: 625 }, { x: 210, y: 665 });
        await expect.poll(() => edgeOf(page, 'fr')).toEqual({
            id: 'fr', fromPoint: { x: 160, y: 640 }, toPoint: { x: 560, y: 640 }, manual: true, points: [{ x: 360, y: 740 }],
        });
        // 点の端の線の端の丸で片方の端だけを動かす: 点はその場
        await dragElementTo(page, '.canvas-edge-handle[data-end="to"]', { x: 600, y: 500 });
        await expect.poll(async () => (await edgeOf(page, 'fr')).toPoint).toEqual({ x: 600, y: 500 });
        expect((await edgeOf(page, 'fr')).points).toEqual([{ x: 360, y: 740 }]);
        await page.keyboard.press(`${MOD}+z`);
        await expect.poll(async () => (await edgeOf(page, 'fr')).toPoint).toEqual({ x: 560, y: 640 });
    });

    test('CBP-AC-3: コピー・貼り付け・切り取り＋貼り付けで points / manual も写り、貼り付けのずらし分だけ動く。選んだ所の画像（保存の SVG）も手動の形で描く', async ({ page }) => {
        await setup(page, canvasOf([shape('a', 60, 60), shape('b', 460, 300)], [
            { id: 'el', from: 'a', to: 'b', route: 'curve', manual: true, points: [{ x: 420, y: 120 }] },
        ], 2));
        await page.locator('.canvas-root').focus();
        await page.keyboard.press(`${MOD}+a`);
        await page.keyboard.press(`${MOD}+c`);
        await page.keyboard.press(`${MOD}+v`);
        await expect.poll(async () => (await doc(page)).edges.length).toBe(2);
        let es = (await doc(page)).edges;
        expect(es[1]).toMatchObject({ route: 'curve', manual: true, points: [{ x: 440, y: 140 }] });
        expect(maxDeviation(
            (await tracePoints(page, es[0].id)).map((p) => ({ x: p.x + 20, y: p.y + 20 })), await tracePoints(page, es[1].id),
        )).toBeLessThan(1e-6);
        // 切り取り＋貼り付け（貼った写しを切り取って貼る — 写しの所からさらに 20 ずらす）: 切り取った線は消え、貼った線は点も一緒
        await page.keyboard.press(`${MOD}+x`);
        await expect.poll(async () => (await doc(page)).edges.length).toBe(1);
        await page.keyboard.press(`${MOD}+v`);
        await expect.poll(async () => (await doc(page)).edges.length).toBe(2);
        es = (await doc(page)).edges;
        expect(es.map((e: any) => e.id)).toContain('el');
        expect(es[1]).toMatchObject({ route: 'curve', manual: true, points: [{ x: 460, y: 160 }] });
        // 選んだ所の画像（保存の SVG）: 手動の曲線の path（曲がり点を通る 2 区間）
        await clickAt(page, { x: 420, y: 120 });
        expect(await selection(page)).toEqual({ items: [], edges: ['el'] });
        const wantD = await pathD(page, 'el');
        await opBtn(page, 'more').click();
        await popOpt(page, 'save-image').click();
        await expect.poll(async () => (await sent(page, 'exportCanvasImage')).length, { timeout: 15000 }).toBeGreaterThan(0);
        const m = (await sent(page, 'exportCanvasImage')).pop();
        const got = await page.evaluate((text) => {
            const d = new DOMParser().parseFromString(text, 'image/svg+xml');
            const path = d.querySelector('g[data-edge-id="el"] path.canvas-edge-line, g[data-edge-id="el"] path:last-of-type');
            return path ? path.getAttribute('d') : null;
        }, m.svg);
        const nums = (s: string | null) => ((s || '').match(/-?\d+(\.\d+)?(e-?\d+)?/g) || []).map(Number);
        expect(nums(got).length).toBe(nums(wantD).length);
        nums(got).forEach((v, i) => expect(v).toBeCloseTo(nums(wantD)[i], 2));
        expect(got).toMatch(/C.*C/);
    });
});

// ── 2026-12-11 レビューで直したこと（spec 20261211-1925-canvas-line-bend-points）──
test.describe('canvas の線の曲がり点（2026-12-11 レビュー）', () => {
    /** 補助線（.canvas-snap-guide — v = 縦の線の x・h = 横の線の y。出ていなければ null） */
    const guideAt = (page: Page) => page.evaluate(() => {
        const at = (sel: string, k1: string, k2: string) => {
            const g = document.querySelector(sel);
            if (!g || g.getAttribute('display') === 'none') { return null; }
            const a = Number(g.getAttribute(k1)), b = Number(g.getAttribute(k2));
            return a === b ? a : NaN;
        };
        return { v: at('.canvas-snap-guide--v', 'x1', 'x2'), h: at('.canvas-snap-guide--h', 'y1', 'y2') };
    });

    test('CBP-AC-2: Shift のそろえ方は見えている端の区間が基準 — 手動の線の付いた図形を Shift で動かすと、図形と隣の曲がり点の区間が水平 / 垂直になる所へ吸い付き（補助線も曲がり点の高さ）、端の丸の Shift は隣の曲がり点から 0°・45°・90°（もう片方の端からではない — 2026-12-11 レビュー）', async ({ page }) => {
        await setup(page, canvasOf([shape('a', 100, 100), shape('b', 600, 500)], [
            { id: 'ab', from: 'a', to: 'b', manual: true, points: [{ x: 400, y: 160 }] },
            { id: 'p', fromPoint: { x: 100, y: 450 }, toPoint: { x: 500, y: 450 }, manual: true, points: [{ x: 300, y: 550 }] },
        ], 3));
        // a を Shift で (+20, +40) 動かす: ポインタのままなら a の中心は (200, 190)。隣の曲がり点 (400, 160) と横にそろう（a の中心の y = 160）
        await page.locator('.canvas-item[data-id="a"]').click();
        const a0 = await screenOf(page, { x: 180, y: 150 }), a1 = await screenOf(page, { x: 200, y: 190 });
        await page.mouse.move(a0.x, a0.y);
        await page.keyboard.down('Shift');
        await page.mouse.down();
        await page.mouse.move(a1.x, a1.y, { steps: 6 });
        expect(await itemOf(page, 'a')).toMatchObject({ x: 120, y: 110 });
        expect(await guideAt(page)).toEqual({ v: null, h: 160 });
        await page.mouse.up();
        await page.keyboard.up('Shift');
        await expect.poll(async () => (await saved(page))?.items?.[0]).toMatchObject({ id: 'a', x: 120, y: 110 });
        const pts = await pathPoints(page, 'ab');
        expect(pts[0].y).toBe(160);   // a から曲がり点までの区間が水平
        expect(pts[1]).toEqual({ x: 400, y: 160 });
        // 端の丸の Shift: 終点の丸を (560, 540) へ — 隣の曲がり点 (300, 550) から 0° の (560, 550)（始点 (100, 450) からなら (560, 450)）
        await clickAt(page, { x: 200, y: 500 });
        expect(await selection(page)).toEqual({ items: [], edges: ['p'] });
        await page.keyboard.down('Shift');
        await dragElementTo(page, '.canvas-edge-handle[data-end="to"]', { x: 560, y: 540 });
        await page.keyboard.up('Shift');
        await expect.poll(async () => (await edgeOf(page, 'p')).toPoint).toEqual({ x: 560, y: 550 });
    });

    test('CBP-AC-2: 手動の線を選んだままズームすると（ボタン・Ctrl / Cmd+ホイール）、区間の青い点を今の倍率で出し直す — 画面で短い区間の点は縮小で消え、拡大で出る（2026-12-11 レビュー）', async ({ page }) => {
        await setup(page, canvasOf([], [{ id: 'p', fromPoint: { x: 100, y: 100 }, toPoint: { x: 500, y: 100 }, manual: true, points: [{ x: 120, y: 100 }] }], 3));
        await clickAt(page, { x: 300, y: 100 });
        expect(await selection(page)).toEqual({ items: [], edges: ['p'] });
        // 最初の区間は 20（画面で 24px 未満）— 青い点は 2 つめの区間だけ
        await expect(mids(page)).toHaveCount(1);
        await page.locator('[data-canvas-action="zoom-in"]').click();
        await page.locator('[data-canvas-action="zoom-in"]').click();   // 144%: 最初の区間は画面で 28.8px
        await expect(mids(page)).toHaveCount(2);
        expect((await handlePos(page, '.canvas-edge-bend-mid')).map((m) => m.index)).toEqual([0, 1]);
        await page.locator('[data-canvas-action="zoom-out"]').click();
        await page.locator('[data-canvas-action="zoom-out"]').click();
        await expect(mids(page)).toHaveCount(1);
        // Ctrl / Cmd+ホイール（ピンチ）で拡大
        const c = await screenOf(page, { x: 300, y: 100 });
        await page.mouse.move(c.x, c.y);
        await page.keyboard.down('Control');
        await page.mouse.wheel(0, -100);
        await page.keyboard.up('Control');
        await expect.poll(async () => (await page.evaluate(() => (window as any).FractalCanvas.getView())).scale).toBeGreaterThan(1.2);
        await expect(mids(page)).toHaveCount(2);
        expect(await selection(page)).toEqual({ items: [], edges: ['p'] });
    });

    test('CBP-AC-2: 直角の線の区間を区間に沿ってだけ動かした（縦の区間を縦に・端に付いた横の区間を横に）ときは何も変えない — 点を焼き込まない・同じ点を足さない・undo を積まない・保存しない（2026-12-11 レビュー）', async ({ page }) => {
        await setup(page, canvasOf([shape('a', 60, 60), shape('b', 460, 300)], [{ id: 'el', from: 'a', to: 'b', route: 'elbow', manual: true }]));
        await clickAt(page, { x: 340, y: 230 });
        expect(await selection(page)).toEqual({ items: [], edges: ['el'] });
        const before = await pathPoints(page, 'el');
        const saves = (await sent(page, 'saveCanvas')).length;
        await dragWorld(page, { x: 340, y: 230 }, { x: 340, y: 300 });   // 縦の区間を縦に
        await dragWorld(page, { x: 280, y: 110 }, { x: 330, y: 110 });   // 端に付いた横の区間を横に
        expect(await edgeOf(page, 'el')).toEqual({ id: 'el', from: 'a', to: 'b', route: 'elbow', manual: true });
        expect(await pathPoints(page, 'el')).toEqual(before);
        await expect(page.locator('[data-canvas-action="undo"]')).toBeDisabled();
        await page.waitForTimeout(300);
        expect((await sent(page, 'saveCanvas')).length).toBe(saves);
        // 直角の向きに動かせば今までどおり（1 回の undo）
        await dragWorld(page, { x: 340, y: 230 }, { x: 380, y: 230 });
        await expect.poll(async () => (await edgeOf(page, 'el')).points).toEqual([{ x: 380, y: 110 }, { x: 380, y: 350 }]);
        await expect(page.locator('[data-canvas-action="undo"]')).toBeEnabled();
    });

    test('CBP-AC-2: 白い丸・青い点は見た目より画面で 4px 外まで当たる — 丸の縁の少し外を押しても線ではなく点を動かす・足す（2026-12-11 レビュー）', async ({ page }) => {
        await setup(page, canvasOf([], [{ id: 'p', fromPoint: { x: 100, y: 100 }, toPoint: { x: 500, y: 100 }, manual: true, points: [{ x: 300, y: 300 }] }], 3));
        await clickAt(page, { x: 200, y: 200 });
        expect(await selection(page)).toEqual({ items: [], edges: ['p'] });
        // 白い丸（画面で直径 10px）の中心から 8px 右を押して (360, 320) へ: 点だけが動く（線ごと動かない — 端はそのまま）
        await dragWorld(page, { x: 308, y: 300 }, { x: 360, y: 320 });
        await expect.poll(() => edgeOf(page, 'p')).toEqual({ id: 'p', fromPoint: { x: 100, y: 100 }, toPoint: { x: 500, y: 100 }, manual: true, points: [{ x: 360, y: 320 }] });
        // 青い点（直径 8px）の中心から 7px 下を押して (220, 260) へ: そこに点を足す
        const m0 = (await handlePos(page, '.canvas-edge-bend-mid')).find((m) => m.index === 0)!;
        await dragWorld(page, { x: m0.x, y: m0.y + 7 }, { x: 220, y: 260 });
        await expect.poll(async () => (await edgeOf(page, 'p')).points).toEqual([{ x: 220, y: 260 }, { x: 360, y: 320 }]);
        expect(await edgeOf(page, 'p')).toMatchObject({ fromPoint: { x: 100, y: 100 }, toPoint: { x: 500, y: 100 } });
    });

    test('CBP-AC-2: 浮くパネルの「形」は選んだ線をまとめて 1 回で切り替える（1 回の undo）。自動にするのは手動で描いている線だけ — 知らない値の manual（新しい版の値）の線で「自動」を押しても何も変えない（undo も保存もしない）。白い丸を動かしても、点ごとの知らない欄（新しい版の欄）は残る（2026-12-11 レビュー）', async ({ page }) => {
        await setup(page, canvasOf([shape('a', 60, 60), shape('b', 460, 300), shape('c', 60, 560), shape('d', 460, 560)], [
            { id: 'x', from: 'a', to: 'b', route: 'elbow' },
            { id: 'y', from: 'c', to: 'd', route: 'curve' },
            { id: 'u', fromPoint: { x: 800, y: 100 }, toPoint: { x: 1000, y: 100 }, manual: 'yes' },
            { id: 'k', fromPoint: { x: 800, y: 400 }, toPoint: { x: 1100, y: 400 }, manual: true, points: [{ x: 900, y: 500, z: 7 }, { x: 1000, y: 300, w: 'q' }] },
        ], 3));
        // x と y を選んで（Shift+クリック）「手動」: 両方まとめて 1 回の undo
        await clickEdge(page, 'x');
        await page.keyboard.down('Shift');
        await clickEdge(page, 'y');
        await page.keyboard.up('Shift');
        expect((await selection(page)).edges.sort()).toEqual(['x', 'y']);
        await opBtn(page, 'edge-bend').click();
        await popOpt(page, 'manual').click();
        await expect.poll(async () => [(await edgeOf(page, 'x')).manual, (await edgeOf(page, 'y')).manual]).toEqual([true, true]);
        await page.keyboard.press(`${MOD}+z`);
        await expect.poll(async () => [(await edgeOf(page, 'x')).manual, (await edgeOf(page, 'y')).manual]).toEqual([undefined, undefined]);
        await page.keyboard.press(`${MOD}+Shift+z`);
        await expect.poll(async () => (await edgeOf(page, 'y')).manual).toBe(true);
        // 知らない値の manual の線: 自動で描いている — 「自動」を押しても何も変えない
        await clickAt(page, { x: 900, y: 100 });
        expect(await selection(page)).toEqual({ items: [], edges: ['u'] });
        await expect.poll(async () => (await saved(page))?.edges?.find((e: any) => e.id === 'y')?.manual).toBe(true);   // 前の操作の保存が済んでから
        const saves = (await sent(page, 'saveCanvas')).length;
        await opBtn(page, 'edge-bend').click();
        await expect(popOpt(page, 'auto')).toHaveAttribute('aria-pressed', 'true');
        await popOpt(page, 'auto').click();
        await page.waitForTimeout(300);
        expect(await edgeOf(page, 'u')).toEqual({ id: 'u', fromPoint: { x: 800, y: 100 }, toPoint: { x: 1000, y: 100 }, manual: 'yes' });
        expect((await sent(page, 'saveCanvas')).length).toBe(saves);
        // 白い丸を動かしても点ごとの知らない欄は残る（動かした点も、ほかの点も）
        await clickAt(page, { x: 850, y: 450 });
        expect(await selection(page)).toEqual({ items: [], edges: ['k'] });
        await dragWorld(page, { x: 900, y: 500 }, { x: 920, y: 540 });
        await expect.poll(async () => (await edgeOf(page, 'k')).points).toEqual([{ x: 920, y: 540, z: 7 }, { x: 1000, y: 300, w: 'q' }]);
    });
});
