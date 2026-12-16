/**
 * canvas-lines.spec.ts — キャンバスの線を広げる（spec 20261207-1140-canvas-lines D2〜D8 / LN-AC-2〜5）
 *
 * - LN-AC-2: 青丸から item に落とすと今までどおりつながる。何も無い所に落として「線だけ」を選ぶと先の空いた線（D3）
 * - LN-AC-3: ツールバーの「線」・L キーでどこからでも線を引け、始点・終点が item の上なら付く（離した所の割合・中心の近くは中心）。
 *   item の大きさを変えても同じ割合の場所に付いたまま（D2 / D4）。シーケンス図ふうに縦の線 2 本の間に横の矢印を引ける
 * - LN-AC-4: 選んだ線の端の丸で付け直し・引きはがし（1 回の undo — D5）。点の端を持つ線は線ごと・矢印キーで動き、範囲選択で選べ、
 *   item を消すと片方だけ付いていた線は点になって残る（D8）
 * - LN-AC-5: 直線・折れ線・曲線を浮くパネルと右クリックで切り替え（D6）。折れ線は直角に曲がる。ラベル・矢印・点線も効く（D7）
 * モデルの決まり（端の形・version 2 / 3・知らない値）は test/unit/canvas-model.spec.ts の LN-AC-1、rc.9 との互換は
 * test/unit/canvas-compat-rc9.spec.ts の LN-AC-7。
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
    await page.evaluate((d) => { (window as any).__testApi.initCanvas(d); }, data as any);
}

const saved = (page: Page) => page.evaluate(() => (window as any).__testApi.getSaved());
const doc = (page: Page) => page.evaluate(() => (window as any).FractalCanvas.getDoc());
const selection = (page: Page): Promise<{ items: string[]; edges: string[] }> => page.evaluate(() => (window as any).FractalCanvas.getSelection());
const edgeOf = async (page: Page, id: string) => (await doc(page)).edges.find((e: any) => e.id === id) || null;
const itemOf = async (page: Page, id: string) => (await doc(page)).items.find((i: any) => i.id === id) || null;
const panel = (page: Page) => page.locator('.canvas-float-panel');
const opBtn = (page: Page, op: string) => panel(page).locator(`.canvas-float-btn[data-float-op="${op}"]`);
const pop = (page: Page) => page.locator('.canvas-float-pop');
const lineTool = (page: Page) => page.locator('[data-canvas-action="line-tool"]');
const handles = (page: Page) => page.locator('.canvas-edge-handle');
const handleOf = (page: Page, end: 'from' | 'to') => page.locator(`.canvas-edge-handle[data-end="${end}"]`);

/** window の keydown（bubble）を記録する = VS Code の webview の転送・Notes の document の受け口に届くキー（修飾キーだけは数えない） */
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

/** world 座標の点の画面の位置（今の表示位置・倍率で） */
async function screenOf(page: Page, p: P) {
    const vp = (await page.locator('.canvas-viewport').boundingBox())!;
    const v = await page.evaluate(() => (window as any).FractalCanvas.getView());
    return { x: vp.x + v.x + p.x * v.scale, y: vp.y + v.y + p.y * v.scale };
}

/** world の from から to へマウスでドラッグする（押す・動かす・離す） */
async function dragWorld(page: Page, from: P, to: P, opts: { steps?: number; holdAt?: (p: Page) => Promise<void> } = {}) {
    const a = await screenOf(page, from), b = await screenOf(page, to);
    await page.mouse.move(a.x, a.y);
    await page.mouse.down();
    await page.mouse.move(b.x, b.y, { steps: opts.steps || 6 });
    if (opts.holdAt) { await opts.holdAt(page); }
    await page.mouse.up();
}

/** 要素の真ん中から world の to へドラッグする（青丸・端の丸） */
async function dragElementTo(page: Page, sel: string, to: P, holdAt?: (p: Page) => Promise<void>) {
    const hb = (await page.locator(sel).boundingBox())!;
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

/** 描いている線の path の点（M / L の点。C は端だけ） */
async function pathPoints(page: Page, id: string): Promise<P[]> {
    const d = (await page.locator(`.canvas-edge[data-edge-id="${id}"] .canvas-edge-line`).getAttribute('d')) || '';
    const nums = (d.match(/-?\d+(\.\d+)?(e-?\d+)?/g) || []).map(Number);
    const pts: P[] = [];
    for (let i = 0; i + 1 < nums.length; i += 2) { pts.push({ x: nums[i], y: nums[i + 1] }); }
    return pts;
}

/** 線の真ん中（正典 CanvasRender.edgeMidpoint）をクリックする */
async function clickEdge(page: Page, id: string, opts: { button?: 'left' | 'right'; shift?: boolean } = {}) {
    const mid = await page.evaluate((eid) => {
        const w = window as any;
        const d = w.FractalCanvas.getDoc();
        return w.CanvasRender.edgeMidpoint(d, d.edges.find((e: any) => e.id === eid));
    }, id);
    const s = await screenOf(page, mid);
    if (opts.shift) { await page.keyboard.down('Shift'); }
    await page.mouse.click(s.x, s.y, { button: opts.button || 'left' });
    if (opts.shift) { await page.keyboard.up('Shift'); }
}

/** item を選び、右の青丸を world の to までドラッグして離す（今までの「つなぐ」） */
async function dragConnect(page: Page, fromId: string, to: P) {
    await page.locator(`.canvas-item[data-id="${fromId}"]`).click();
    await dragElementTo(page, '.canvas-connect-handle--right', to);
}

const shape = (id: string, x: number, y: number, w = 160, h = 100) => ({ id, type: 'shape', x, y, w, h, text: id.toUpperCase(), color: 'blue', shape: 'rect' });
const canvasOf = (items: any[], edges: any[] = [], version = 1) => ({ version, id: 'c', title: '', items, edges });

test.describe('canvas の線（spec 20261207-1140-canvas-lines）', () => {
    test('LN-AC-2: 青丸から item に落とすと今までどおり中心どうしでつながる（version 1 のまま）。何も無い所に落として「線だけ」を選ぶと、離した所で先の空いた線になり（選んだ状態・version 3）、1 回の undo で消える。Cmd+矢印の候補には「線だけ」は出ない', async ({ page }) => {
        await setup(page, canvasOf([shape('a', 60, 60), shape('b', 500, 60)]));
        const menu = page.locator('.canvas-connect-menu');
        // item に落とす: 今までどおり（付く位置の欄は書かない — 中心どうし）
        await dragConnect(page, 'a', { x: 580, y: 110 });
        await expect.poll(async () => (await saved(page))?.edges).toEqual([{ id: expect.any(String), from: 'a', to: 'b' }]);
        expect((await saved(page)).version).toBe(1);
        await expect(menu).toHaveCount(0);
        // 何も無い所に落とす: 候補の最後に「線だけ」（icon つき）
        await dragConnect(page, 'a', { x: 420, y: 400 });
        await expect(menu).toBeVisible();
        const items = menu.locator('[role="menuitem"]');
        await expect(items.last()).toHaveText('線だけ');
        await expect(items.last()).toHaveAttribute('data-connect-kind', 'line');
        await expect(items.last().locator('svg.canvas-icon')).toHaveCount(1);
        await items.last().click();
        await expect(menu).toHaveCount(0);
        await expect.poll(async () => (await saved(page))?.edges?.length).toBe(2);
        let s = await saved(page);
        const dangling = s.edges[1];
        expect(dangling).toEqual({ id: expect.any(String), from: 'a', toPoint: { x: 420, y: 400 } });
        expect(s.version).toBe(3);   // 点の端（D1 — rc.9 では読み取り専用）
        // 引いた線を選んだ状態・両端に丸（付いている始点は塗った丸・先の点は白い丸）。終点に矢じり（今までの線と同じ既定）
        expect(await selection(page)).toEqual({ items: [], edges: [dangling.id] });
        await expect(handles(page)).toHaveCount(2);
        await expect(handleOf(page, 'from')).toHaveClass(/canvas-edge-handle--attached/);
        await expect(handleOf(page, 'to')).not.toHaveClass(/canvas-edge-handle--attached/);
        await expect(page.locator(`.canvas-edge[data-edge-id="${dangling.id}"]`)).toHaveAttribute('data-free', '1');
        await expect(page.locator(`.canvas-edge[data-edge-id="${dangling.id}"] .canvas-edge-line`)).toHaveAttribute('marker-end', 'url(#canvas-arrow)');
        // 線は a の縁から離した所まで（a の中心 (140, 110) から (420, 400) へ向かう線を a の縁で切る）
        const pts = await pathPoints(page, dangling.id);
        expect(pts[pts.length - 1]).toEqual({ x: 420, y: 400 });
        expect(pts[0].y).toBeCloseTo(160, 6);
        expect(pts[0].x).toBeCloseTo(140 + 280 * (50 / 290), 6);
        // 1 回の undo で消える（item・前の線は残る）
        await page.keyboard.press(`${MOD}+z`);
        await expect.poll(async () => (await doc(page)).edges.length).toBe(1);
        // キーボードでも選べる（End = 最後の「線だけ」→ Enter）
        await dragConnect(page, 'a', { x: 300, y: 420 });
        await page.keyboard.press('End');
        await expect(items.last()).toBeFocused();
        await page.keyboard.press('Enter');
        await expect.poll(async () => (await doc(page)).edges.map((e: any) => e.toPoint || null)).toEqual([null, { x: 300, y: 420 }]);
        // Cmd+矢印・青丸のクリック（その向きに足す候補）には離した所が無いので「線だけ」は出ない
        await page.locator('.canvas-item[data-id="a"]').click();
        await page.keyboard.press(`${MOD}+ArrowDown`);
        await expect(menu).toBeVisible();
        await expect(menu.locator('[data-connect-kind="line"]')).toHaveCount(0);
        await page.keyboard.press('Escape');
    });

    test('LN-AC-3: L キー・ツールバーの「線」で線を引くモード（押した状態）。何も無い所どうしは両端が点の線、item の上で始め・終えると付く（離した所の割合・中心の近くは中心）。引いた線を選ぶ。大きさを変えても同じ割合の場所。Esc・L でやめる。読み取り専用では L を外へ通す', async ({ page }) => {
        await setup(page, canvasOf([shape('a', 100, 100, 200, 100), shape('b', 500, 100, 200, 100)]));
        await recordWindowKeys(page);
        await page.locator('.canvas-root').focus();
        await expect(lineTool(page)).toHaveAttribute('title', '線（L）');
        await expect(lineTool(page)).toHaveAttribute('aria-pressed', 'false');
        await page.keyboard.press('l');
        await expect(lineTool(page)).toHaveAttribute('aria-pressed', 'true');
        await expect(page.locator('.canvas-root')).toHaveClass(/canvas-root--line-mode/);
        expect(await winKeys(page)).toEqual([]);   // canvas が処理した L は外へ流さない
        // 何も無い所から何も無い所へ: 両端が点。引いた線を選び、モードは続く
        await dragWorld(page, { x: 100, y: 400 }, { x: 300, y: 400 });
        await expect.poll(async () => (await saved(page))?.edges?.length).toBe(1);
        const free = (await saved(page)).edges[0];
        expect(free).toEqual({ id: expect.any(String), fromPoint: { x: 100, y: 400 }, toPoint: { x: 300, y: 400 } });
        expect(await selection(page)).toEqual({ items: [], edges: [free.id] });
        await expect(lineTool(page)).toHaveAttribute('aria-pressed', 'true');
        // 動かさずに押して離しただけ（クリック）では引かない
        const c0 = await screenOf(page, { x: 400, y: 520 });
        await page.mouse.click(c0.x, c0.y);
        await page.waitForTimeout(100);
        expect((await doc(page)).edges.length).toBe(1);
        // item の上で始めて item の上で終える: a は中心の近く（割合 0.55, 0.55 — 20% 以内）なので中心、b は離した所の割合（0.95, 0.1）。
        // 引いている間は仮の線と、付く item の印
        await dragWorld(page, { x: 210, y: 155 }, { x: 690, y: 110 }, {
            holdAt: async (p) => {
                expect(await p.locator('.canvas-edge-temp').getAttribute('d')).toMatch(/^M200,150 L690,110$/);
                await expect(p.locator('.canvas-item[data-id="b"]')).toHaveClass(/canvas-item--connect-target/);
            },
        });
        await expect.poll(async () => (await doc(page)).edges.length).toBe(2);
        const ab = (await doc(page)).edges[1];
        expect(ab).toEqual({ id: expect.any(String), from: 'a', to: 'b', toAnchor: { x: 0.95, y: 0.1, item: 'b' } });   // item = 持ち主（D1 2026-12-07 追記）
        expect(await selection(page)).toEqual({ items: [], edges: [ab.id] });
        await expect(page.locator('.canvas-item--connect-target')).toHaveCount(0);
        // 線は付く位置の点で終わる（a の側は今までどおり縁で切る）
        let pts = await pathPoints(page, ab.id);
        expect(pts[pts.length - 1]).toEqual({ x: 690, y: 110 });
        expect(pts[0].x).toBeCloseTo(300, 6);
        // 中心から 20% より外で始めると、その割合で付く（a の 0.25, 0.4）
        await dragWorld(page, { x: 150, y: 140 }, { x: 160, y: 560 });
        await expect.poll(async () => (await doc(page)).edges.length).toBe(3);
        expect((await doc(page)).edges[2]).toEqual({ id: expect.any(String), from: 'a', fromAnchor: { x: 0.25, y: 0.4, item: 'a' }, toPoint: { x: 160, y: 560 } });
        // Esc でやめる（引いた線は選んだまま）。ツールバーの「線」でも入り・やめる
        await page.keyboard.press('Escape');
        await expect(lineTool(page)).toHaveAttribute('aria-pressed', 'false');
        await expect(page.locator('.canvas-root')).not.toHaveClass(/canvas-root--line-mode/);
        expect((await selection(page)).edges).toHaveLength(1);
        await lineTool(page).click();
        await expect(lineTool(page)).toHaveAttribute('aria-pressed', 'true');
        await expect(page.locator('.canvas-root')).toBeFocused();   // 続けて L・Esc が効く
        await page.keyboard.press('l');
        await expect(lineTool(page)).toHaveAttribute('aria-pressed', 'false');
        expect(await winKeys(page)).toEqual([]);
        // モードの外では item の上のドラッグは今までどおり動かす（線は引かない）
        // 大きさを変えても同じ割合の場所に付いたまま（D2）: b を右下の角で 400 × 200 に
        await page.locator('.canvas-item[data-id="b"]').click();
        await dragElementTo(page, '.canvas-resize-handle--se', { x: 900, y: 300 });
        await expect.poll(async () => { const b = await itemOf(page, 'b'); return [b.w, b.h]; }).toEqual([400, 200]);
        pts = await pathPoints(page, ab.id);
        expect(pts[pts.length - 1]).toEqual({ x: 500 + 0.95 * 400, y: 100 + 0.1 * 200 });
        expect(await edgeOf(page, ab.id)).toEqual(ab);   // 付く位置の割合は変わらない
        // 保存（debounce の後）にも 3 本と大きさが入る。点の端があるので version 3
        await expect.poll(async () => { const s = await saved(page); return s && [s.edges.length, s.items[1].w, s.version]; }).toEqual([3, 400, 3]);

        // 読み取り専用（この版より新しい version）: 「線」は押せず、L は canvas が処理しない — 外へ通す
        await setup(page, { ...canvasOf([shape('a', 100, 100)]), version: 99 });
        await recordWindowKeys(page);
        await page.locator('.canvas-root').focus();
        await expect(lineTool(page)).toBeDisabled();
        await page.keyboard.press('l');
        expect(await winKeys(page)).toEqual(['l']);
        await expect(page.locator('.canvas-root')).not.toHaveClass(/canvas-root--line-mode/);
    });

    test('LN-AC-3: シーケンス図ふう — L キーで縦の線を 2 本引き、その間に高さを変えて横の矢印を 3 本引ける。縦の線は矢じりを外して破線にでき、全部を範囲選択して矢印キーで一緒に動かせる（1 回の undo）', async ({ page }) => {
        await setup(page, canvasOf([]));
        await page.locator('.canvas-root').focus();
        await page.keyboard.press('L');   // Caps Lock の L も同じ
        await expect(lineTool(page)).toHaveAttribute('aria-pressed', 'true');
        // 縦の線（生存線）2 本
        await dragWorld(page, { x: 200, y: 100 }, { x: 200, y: 520 });
        await dragWorld(page, { x: 640, y: 100 }, { x: 640, y: 520 });
        // その間の横の矢印 3 本（行き・行き・戻り）
        await dragWorld(page, { x: 200, y: 180 }, { x: 640, y: 180 });
        await dragWorld(page, { x: 200, y: 280 }, { x: 640, y: 280 });
        await dragWorld(page, { x: 640, y: 400 }, { x: 200, y: 400 });
        await expect.poll(async () => (await doc(page)).edges.length).toBe(5);
        const edges = (await doc(page)).edges;
        const [l1, l2, m1, m2, m3] = edges;
        expect(l1).toEqual({ id: expect.any(String), fromPoint: { x: 200, y: 100 }, toPoint: { x: 200, y: 520 } });
        expect(l2).toEqual({ id: expect.any(String), fromPoint: { x: 640, y: 100 }, toPoint: { x: 640, y: 520 } });
        expect([m1, m2, m3].map((e: any) => [e.fromPoint, e.toPoint])).toEqual([
            [{ x: 200, y: 180 }, { x: 640, y: 180 }], [{ x: 200, y: 280 }, { x: 640, y: 280 }], [{ x: 640, y: 400 }, { x: 200, y: 400 }],
        ]);
        // 横の矢印は縦の線の上で始まり・終わり、終点に矢じり（向きは引いた向き）
        for (const m of [m1, m2, m3]) {
            const pts = await pathPoints(page, m.id);
            expect(pts.map((p) => p.y)).toEqual([pts[0].y, pts[0].y]);
            expect(pts.map((p) => p.x).sort((x, y) => x - y)).toEqual([200, 640]);
            await expect(page.locator(`.canvas-edge[data-edge-id="${m.id}"] .canvas-edge-line`)).toHaveAttribute('marker-end', 'url(#canvas-arrow)');
        }
        // 縦の線を矢じりなしの破線に（浮くパネル — 自由な線にも線の種類・矢印が効く — D7）
        await page.keyboard.press('Escape');
        for (const l of [l1, l2]) {
            await clickEdge(page, l.id);
            // 終点の矢じりは形の選択肢（spec 20261207-1142-canvas-shapes-uml D5）から「なし」
            await opBtn(page, 'edge-end-arrow').click();
            await pop(page).locator('[data-float-value="none"]').click();
            await opBtn(page, 'edge-style').click();
            await pop(page).locator('[data-float-value="dashed"]').click();
        }
        await expect.poll(async () => (await doc(page)).edges.slice(0, 2).map((e: any) => [e.toEnd, e.style])).toEqual([['none', 'dashed'], ['none', 'dashed']]);
        for (const l of [l1, l2]) {
            const line = page.locator(`.canvas-edge[data-edge-id="${l.id}"] .canvas-edge-line`);
            expect(await line.getAttribute('marker-end')).toBeNull();
            await expect(page.locator(`.canvas-edge[data-edge-id="${l.id}"]`)).toHaveAttribute('data-style', 'dashed');
        }
        // 全部を範囲選択（全体が入った自由な線を選ぶ）→ 矢印キーで一緒に動く。1 回の undo で戻る
        await dragWorld(page, { x: 150, y: 60 }, { x: 700, y: 560 });
        expect((await selection(page)).edges.sort()).toEqual(edges.map((e: any) => e.id).sort());
        const before = JSON.stringify((await doc(page)).edges);
        await page.keyboard.press('ArrowRight');
        await expect.poll(async () => (await doc(page)).edges.map((e: any) => e.fromPoint.x)).toEqual([210, 650, 210, 210, 650]);
        await page.keyboard.press(`${MOD}+z`);
        await expect.poll(async () => JSON.stringify((await doc(page)).edges)).toBe(before);
    });

    test('LN-AC-3: 線を引くモードで、item を押した揺れ（3px 以上）・自分の箱の中への引き・数 px の線は引かない（長さ 0 の線・矢じりの粒を作らない）。ミニマップの上・viewport の外（ツールバー）で離しても引かない。モードの間は引いた線の端の丸を出さず、前の線の端から続けて引ける', async ({ page }) => {
        await setup(page, canvasOf([shape('a', 100, 100, 200, 100)]));
        const saves = () => page.evaluate(() => (window as any).__testApi.saves.length);
        await page.locator('.canvas-root').focus();
        await page.keyboard.press('l');
        await expect(lineTool(page)).toHaveAttribute('aria-pressed', 'true');
        // a の中心のあたりを押して 4px ずらして離す（中心向きの端 → a の中の点 — 長さ 0 になり矢じりだけが残る線）
        await dragWorld(page, { x: 200, y: 150 }, { x: 204, y: 152 }, { steps: 2 });
        // a の縁の近く（付く位置）から a の中へ
        await dragWorld(page, { x: 110, y: 110 }, { x: 250, y: 180 });
        // 何も無い所で 4px だけ
        await dragWorld(page, { x: 100, y: 400 }, { x: 104, y: 402 }, { steps: 2 });
        // ミニマップの上で離す（下に隠れた world の点に端を作らない）
        const from = await screenOf(page, { x: 100, y: 500 });
        const mm = (await page.locator('.canvas-minimap').boundingBox())!;
        await page.mouse.move(from.x, from.y);
        await page.mouse.down();
        await page.mouse.move(mm.x + mm.width / 2, mm.y + mm.height / 2, { steps: 6 });
        await expect(page.locator('.canvas-edge-temp')).toHaveAttribute('d', '');   // 引いている途中の線も消える
        await page.mouse.up();
        // viewport の外（ツールバーの上）で離す
        const tb = (await page.locator('.canvas-toolbar').boundingBox())!;
        await page.mouse.move(from.x, from.y);
        await page.mouse.down();
        await page.mouse.move(tb.x + tb.width - 20, tb.y + tb.height / 2, { steps: 6 });
        await page.mouse.up();
        await page.waitForTimeout(400);
        expect((await doc(page)).edges).toEqual([]);
        expect(await saves()).toBe(0);
        await expect(lineTool(page)).toHaveAttribute('aria-pressed', 'true');   // モードは続く

        // 引いた線を選んでも、モードの間は端の丸を出さない。前の線の端から続けて引くと新しい線になり、前の線は変わらない
        await dragWorld(page, { x: 100, y: 400 }, { x: 300, y: 400 });
        await expect.poll(async () => (await doc(page)).edges.length).toBe(1);
        const first = (await doc(page)).edges[0];
        expect(await selection(page)).toEqual({ items: [], edges: [first.id] });
        await expect(handles(page)).toHaveCount(0);
        await dragWorld(page, { x: 300, y: 400 }, { x: 300, y: 560 });
        await expect.poll(async () => (await doc(page)).edges.length).toBe(2);
        const [e1, e2] = (await doc(page)).edges;
        expect(e1).toEqual(first);
        // spec 20261211-1333-canvas-line-to-line D2: 線の上から引き始めた始点はその線に付く（前の線の終点 = t 1。点もいつも一緒に書く — D1）。
        // spec 20261211-1925-canvas-line-bend-points D6: 前の線の端に付けた端の印（end — 前の線の終点を伸ばしても付いていく: CBP-AC-4）
        expect(e2).toEqual({ id: expect.any(String), fromPoint: { x: 300, y: 400 }, fromOn: { edge: e1.id, t: 1, end: true }, toPoint: { x: 300, y: 560 } });
        expect(await selection(page)).toEqual({ items: [], edges: [e2.id] });
        // Esc でモードをやめると、選んだ線の端に丸が出る（付け直し・引きはがしはモードの外で）。L で入り直すと消える
        await page.keyboard.press('Escape');
        await expect(handles(page)).toHaveCount(2);
        await page.keyboard.press('l');
        await expect(handles(page)).toHaveCount(0);
    });

    test('LN-AC-4: 線を選ぶと両端に丸が出て、丸のドラッグで付け直し（item の上 — 離した所の割合）・引きはがし（何も無い所 — その場の点）ができ、それぞれ 1 回の undo で戻る。離すまでは形だけが付いてきて保存しない。もう片方と同じ item の上では変えない（ループ・長さ 0 の線を作らない）', async ({ page }) => {
        await setup(page, canvasOf([shape('a', 100, 100), shape('b', 500, 100), shape('c', 500, 400)], [{ id: 'e', from: 'a', to: 'b' }]));
        const ORIG = { id: 'e', from: 'a', to: 'b' };
        await expect(handles(page)).toHaveCount(0);
        await clickEdge(page, 'e');
        await expect(handles(page)).toHaveCount(2);
        await expect(handleOf(page, 'from')).toHaveClass(/canvas-edge-handle--attached/);
        await expect(handleOf(page, 'to')).toHaveClass(/canvas-edge-handle--attached/);
        // 案内は線にも付くこと・Option で線に付けないことも言う（spec 20261211-1333-canvas-line-to-line D2 — 振る舞いを説明する文も兄弟として直す）
        await expect(handleOf(page, 'to')).toHaveAttribute('title', 'ドラッグして、ものや線の上で離すと付け直す・何も無い所で離すと外す（Option（Alt）を押していると線には付けない）');
        // 丸は線の端（a の右の縁・b の左の縁）
        const hb = (await handleOf(page, 'to').boundingBox())!;
        const toEnd = await screenOf(page, { x: 500, y: 150 });
        expect(Math.abs(hb.x + hb.width / 2 - toEnd.x)).toBeLessThan(1);
        expect(Math.abs(hb.y + hb.height / 2 - toEnd.y)).toBeLessThan(1);

        // 付け直し: 終点の丸を c の上（割合 0.875, 0.1）へ。動かしている間は線の形だけが付いてきて、c に印・doc は変えない
        await dragElementTo(page, '.canvas-edge-handle[data-end="to"]', { x: 640, y: 410 }, async (p) => {
            const pts = await pathPoints(p, 'e');
            expect(pts[pts.length - 1]).toEqual({ x: 640, y: 410 });
            await expect(p.locator('.canvas-item[data-id="c"]')).toHaveClass(/canvas-item--connect-target/);
            expect(await edgeOf(p, 'e')).toEqual(ORIG);
            await expect(panel(p)).toBeHidden();
        });
        await expect.poll(() => edgeOf(page, 'e')).toEqual({ id: 'e', from: 'a', to: 'c', toAnchor: { x: 0.875, y: 0.1, item: 'c' } });
        expect(await selection(page)).toEqual({ items: [], edges: ['e'] });
        await expect(page.locator('.canvas-item--connect-target')).toHaveCount(0);
        await expect.poll(async () => (await saved(page))?.version).toBe(3);   // 付く位置 = version 3（rc.9 では読み取り専用 — ADR-0016 2026-12-07 の改め・LN-AC-7）
        await page.keyboard.press(`${MOD}+z`);
        await expect.poll(() => edgeOf(page, 'e')).toEqual(ORIG);

        // 引きはがし: 始点の丸を何も無い所へ → その場の点（白い丸）
        await dragElementTo(page, '.canvas-edge-handle[data-end="from"]', { x: 300, y: 560 });
        await expect.poll(() => edgeOf(page, 'e')).toEqual({ id: 'e', fromPoint: { x: 300, y: 560 }, to: 'b' });
        await expect(handleOf(page, 'from')).not.toHaveClass(/canvas-edge-handle--attached/);
        await expect.poll(async () => (await saved(page))?.version).toBe(3);
        // 引きはがした端をまた item へ（付け直し — 中心の近くなら中心）
        await dragElementTo(page, '.canvas-edge-handle[data-end="from"]', { x: 185, y: 145 });
        await expect.poll(() => edgeOf(page, 'e')).toEqual(ORIG);
        await page.keyboard.press(`${MOD}+z`);
        await expect.poll(() => edgeOf(page, 'e')).toEqual({ id: 'e', fromPoint: { x: 300, y: 560 }, to: 'b' });
        await page.keyboard.press(`${MOD}+z`);
        await expect.poll(() => edgeOf(page, 'e')).toEqual(ORIG);

        // もう片方の端と同じ item（b）の上で離す: 自分へのループは作らない。b の中の点にもしない（b の中心向きの端と同じ所になり
        // 長さ 0 の線 — 矢じりだけが残る）— 元の端のまま（動かしている間も今の形・印なし）。直前の undo の保存（debounce）は先に出す
        await page.evaluate(() => (window as any).__testApi.flushSave());
        const savesBefore = await page.evaluate(() => (window as any).__testApi.saves.length);
        await dragElementTo(page, '.canvas-edge-handle[data-end="from"]', { x: 600, y: 180 }, async (p) => {
            expect(await pathPoints(p, 'e')).toEqual([{ x: 260, y: 150 }, { x: 500, y: 150 }]);
            await expect(p.locator('.canvas-item--connect-target')).toHaveCount(0);
        });
        await page.waitForTimeout(400);
        expect(await edgeOf(page, 'e')).toEqual(ORIG);
        expect(await page.evaluate(() => (window as any).__testApi.saves.length)).toBe(savesBefore);
        expect(await pathPoints(page, 'e')).toEqual([{ x: 260, y: 150 }, { x: 500, y: 150 }]);
        // 両端とも item に付いた線だけを選んでいるときの矢印キーは今までどおり canvas が処理しない（外へ通す・動かさない）
        await recordWindowKeys(page);
        await page.keyboard.press('ArrowRight');
        expect(await winKeys(page)).toEqual(['ArrowRight']);
        expect(await edgeOf(page, 'e')).toEqual(ORIG);
        expect(await itemOf(page, 'a')).toMatchObject({ x: 100, y: 100 });
        // 丸を押して離しただけ（動かさない）では変えない
        const fb = (await handleOf(page, 'from').boundingBox())!;
        await page.mouse.click(fb.x + fb.width / 2, fb.y + fb.height / 2);
        await page.waitForTimeout(100);
        expect(await edgeOf(page, 'e')).toEqual(ORIG);
        expect(await selection(page)).toEqual({ items: [], edges: ['e'] });
        // 線が 2 本以上・item も選んでいる・読み取り専用では丸を出さない
        await page.locator('.canvas-item[data-id="a"]').click();
        await expect(handles(page)).toHaveCount(0);
        await setup(page, { ...canvasOf([shape('a', 100, 100), shape('b', 500, 100)], [{ id: 'e', from: 'a', to: 'b' }]), version: 99 });
        await clickEdge(page, 'e');
        await expect(handles(page)).toHaveCount(0);
    });

    test('LN-AC-4（2026-12-17 ユーザー指摘）: 付いた端を少しだけずらせる — 丸のどこを押しても、動き始めたら端はポインタと同じだけ動く（動かし始めに押した所へ飛ばない）。離すとその所に付く（1 回の undo）', async ({ page }) => {
        await setup(page, canvasOf([shape('a', 100, 100), shape('b', 500, 140)], [{ id: 'e', from: 'a', to: 'b', fromAnchor: { x: 1, y: 0.6 }, toAnchor: { x: 0, y: 0.6 } }]));
        await clickEdge(page, 'e');
        await expect(handles(page)).toHaveCount(2);
        const start = (await pathPoints(page, 'e'))[0];
        const hb = (await handleOf(page, 'from').boundingBox())!;
        // 丸の中心より 4px 下を押して、1px ずつ上へ
        const px = hb.x + hb.width / 2, py = hb.y + hb.height / 2 + 4;
        await page.mouse.move(px, py);
        await page.mouse.down();
        const ys: number[] = [];
        for (let i = 1; i <= 10; i++) {
            await page.mouse.move(px, py - i);
            ys.push(Math.round((await pathPoints(page, 'e'))[0].y));
        }
        // 3px までは押しただけの揺れ（変えない）。そこからは端が押した所から動いた分だけ（1px ずつ — 飛ばない）
        expect(ys).toEqual([start.y, start.y, start.y - 3, start.y - 4, start.y - 5, start.y - 6, start.y - 7, start.y - 8, start.y - 9, start.y - 10]);
        // 少し戻して（7px 上）離す: そこに付く
        await page.mouse.move(px, py - 7);
        await page.mouse.up();
        await expect.poll(async () => Math.round((await pathPoints(page, 'e'))[0].y)).toBe(start.y - 7);
        const e = await edgeOf(page, 'e');
        expect(e.from).toBe('a');
        expect(e.fromAnchor.x).toBe(1);
        expect(Math.round(100 + e.fromAnchor.y * 100)).toBe(start.y - 7);
        await page.keyboard.press(`${MOD}+z`);
        await expect.poll(async () => (await edgeOf(page, 'e')).fromAnchor).toMatchObject({ x: 1, y: 0.6 });
    });

    test('LN-AC-4: 端の丸を押して少し（画面で 3px 未満）揺らして離しても・押した所へ戻して離しても線は変わらない（付け替わらない・外れない・保存もしない）。元の item のすぐ外で離すと付いたまま（縁の割合）、離れると外れる。もう片方の端のフレームの中（item ではない所）で離しても変えない', async ({ page }) => {
        await setup(page, canvasOf([shape('a', 100, 100), shape('b', 500, 100)], [{ id: 'e', from: 'a', to: 'b' }]));
        const ORIG = { id: 'e', from: 'a', to: 'b' };
        const saves = () => page.evaluate(() => (window as any).__testApi.saves.length);
        await clickEdge(page, 'e');
        await expect(handles(page)).toHaveCount(2);
        // 丸は b の左の縁の上（半分が箱の外・半分が中）。外側の半分・内側の半分を押して、3px 未満だけ揺らして離す（2026-12-17: 前は 8px 未満 —
        // 動き始めたら端は押した所から動いた分だけ動くので、少しだけずらせる: 下の「少しだけずらす」）
        const hb = (await handleOf(page, 'to').boundingBox())!;
        const hc = { x: hb.x + hb.width / 2, y: hb.y + hb.height / 2 };
        for (const [ox, dx, dy] of [[-3, -2, 0], [-4, -1, 1], [3, 2, 0], [2, 1, -2], [0, -1, 2]]) {
            await page.mouse.move(hc.x + ox, hc.y);
            await page.mouse.down();
            await page.mouse.move(hc.x + ox + dx, hc.y + dy, { steps: 3 });
            await page.mouse.up();
        }
        await page.waitForTimeout(400);
        expect(await edgeOf(page, 'e')).toEqual(ORIG);
        expect(await saves()).toBe(0);
        expect(await selection(page)).toEqual({ items: [], edges: ['e'] });
        // 大きく動かしても（形は付いてくる）、押した所へ戻して離せば変えない
        await page.mouse.move(hc.x, hc.y);
        await page.mouse.down();
        await page.mouse.move(hc.x - 120, hc.y + 200, { steps: 6 });
        expect((await pathPoints(page, 'e')).slice(-1)[0]).not.toEqual({ x: 500, y: 150 });
        await page.mouse.move(hc.x, hc.y, { steps: 6 });
        await page.mouse.up();
        await page.waitForTimeout(400);
        expect(await edgeOf(page, 'e')).toEqual(ORIG);
        expect(await saves()).toBe(0);
        expect(await pathPoints(page, 'e')).toEqual([{ x: 260, y: 150 }, { x: 500, y: 150 }]);
        // 縁に沿って上へ動かし、b の箱のすぐ外（4px）で離す: b に付いたまま（縁に丸めた割合 — 外れない）
        await dragElementTo(page, '.canvas-edge-handle[data-end="to"]', { x: 496, y: 120 }, async (p) => {
            await expect(p.locator('.canvas-item[data-id="b"]')).toHaveClass(/canvas-item--connect-target/);
        });
        await expect.poll(() => edgeOf(page, 'e')).toEqual({ id: 'e', from: 'a', to: 'b', toAnchor: { x: 0, y: 0.2, item: 'b' } });
        await page.keyboard.press(`${MOD}+z`);
        await expect.poll(() => edgeOf(page, 'e')).toEqual(ORIG);
        // はっきり離れた所（12px 外）で離すと外れる（引きはがし — 今までどおり）
        await dragElementTo(page, '.canvas-edge-handle[data-end="to"]', { x: 488, y: 120 });
        await expect.poll(() => edgeOf(page, 'e')).toEqual({ id: 'e', from: 'a', toPoint: { x: 488, y: 120 } });
        await page.keyboard.press(`${MOD}+z`);
        await expect.poll(() => edgeOf(page, 'e')).toEqual(ORIG);

        // もう片方の端がフレーム（中は item ではない — 押しても当たらない）: フレームの中で離しても変えない（フレームの箱の中の点 →
        // フレームの中心向きの端と同じ所になり長さ 0 の線になる）
        await setup(page, canvasOf([shape('a', 100, 100), { id: 'f', type: 'frame', x: 400, y: 300, w: 480, h: 320, text: 'F' }], [{ id: 'g', from: 'a', to: 'f' }]));
        await clickEdge(page, 'g');
        await expect(handles(page)).toHaveCount(2);
        await dragElementTo(page, '.canvas-edge-handle[data-end="from"]', { x: 600, y: 450 });
        await page.waitForTimeout(400);
        expect(await edgeOf(page, 'g')).toEqual({ id: 'g', from: 'a', to: 'f' });
        expect(await saves()).toBe(0);
        // フレームの外の何も無い所なら外れる
        await dragElementTo(page, '.canvas-edge-handle[data-end="from"]', { x: 200, y: 560 });
        await expect.poll(() => edgeOf(page, 'g')).toEqual({ id: 'g', fromPoint: { x: 200, y: 560 }, to: 'f' });
    });

    test('LN-AC-4: 点の端を持つ線は線ごとドラッグ・矢印キーで動き（付いた端は item に付いたまま）、範囲選択で全体が入ると選ばれ、Delete で消える。item を消すと片方だけ付いていた線はその場の点になって残り（D8）、undo で戻る', async ({ page }) => {
        await setup(page, canvasOf([shape('a', 100, 100)], [
            { id: 'f', fromPoint: { x: 100, y: 400 }, toPoint: { x: 300, y: 400 } },
            { id: 'd', from: 'a', toPoint: { x: 520, y: 150 } },
        ], 3));
        // 自由な線をドラッグ: 両端の点が動く（1 回の undo）
        await dragWorld(page, { x: 200, y: 400 }, { x: 250, y: 430 });
        await expect.poll(() => edgeOf(page, 'f')).toEqual({ id: 'f', fromPoint: { x: 150, y: 430 }, toPoint: { x: 350, y: 430 } });
        expect(await selection(page)).toEqual({ items: [], edges: ['f'] });
        await page.keyboard.press(`${MOD}+z`);
        await expect.poll(() => edgeOf(page, 'f')).toEqual({ id: 'f', fromPoint: { x: 100, y: 400 }, toPoint: { x: 300, y: 400 } });
        // 片方が item に付いた線をドラッグ: 点の端だけが動き、付いた端・item はそのまま
        await dragWorld(page, { x: 400, y: 150 }, { x: 400, y: 250 });
        await expect.poll(() => edgeOf(page, 'd')).toEqual({ id: 'd', from: 'a', toPoint: { x: 520, y: 250 } });
        expect(await itemOf(page, 'a')).toMatchObject({ x: 100, y: 100 });
        // 矢印キー（round2 D7 のまま: 10px・Shift で 50px）
        await page.keyboard.press('ArrowDown');
        await expect.poll(() => edgeOf(page, 'd')).toEqual({ id: 'd', from: 'a', toPoint: { x: 520, y: 260 } });
        await page.keyboard.press('Shift+ArrowLeft');
        await expect.poll(() => edgeOf(page, 'd')).toEqual({ id: 'd', from: 'a', toPoint: { x: 470, y: 260 } });
        expect(await itemOf(page, 'a')).toMatchObject({ x: 100, y: 100 });
        // 範囲選択: 全体が入った自由な線を選ぶ（一部だけの線・item は選ばない）
        await dragWorld(page, { x: 60, y: 350 }, { x: 360, y: 460 });
        expect(await selection(page)).toEqual({ items: [], edges: ['f'] });
        // Delete で消え、undo で戻る
        await page.keyboard.press('Delete');
        await expect.poll(() => edgeOf(page, 'f')).toBeNull();
        await page.keyboard.press(`${MOD}+z`);
        await expect.poll(async () => (await edgeOf(page, 'f')) !== null).toBe(true);
        // item を消す: 片方だけ付いていた線 d は、a の側の端を今の位置の点にして残る（D8）
        const g = await geoOf(page, 'd');
        await page.locator('.canvas-item[data-id="a"]').click();
        await page.keyboard.press('Delete');
        await expect.poll(async () => (await doc(page)).items.length).toBe(0);
        expect(await edgeOf(page, 'd')).toEqual({ id: 'd', fromPoint: { x: g.x1, y: g.y1 }, toPoint: { x: 470, y: 260 } });
        const pts = await pathPoints(page, 'd');
        expect(pts[0].x).toBeCloseTo(g.x1, 6);
        expect(pts[0].y).toBeCloseTo(g.y1, 6);
        await page.keyboard.press(`${MOD}+z`);
        await expect.poll(() => edgeOf(page, 'd')).toEqual({ id: 'd', from: 'a', toPoint: { x: 470, y: 260 } });
        // 自由な線のラベル（D7）: ダブルクリックで線の真ん中に編集欄（線ごと動かすドラッグと両立）
        const fMid = await screenOf(page, { x: 200, y: 400 });
        await page.mouse.dblclick(fMid.x, fMid.y);
        await expect(page.locator('.canvas-edge-editor')).toBeFocused();
        await page.keyboard.type('メッセージ');
        await page.keyboard.press('Enter');
        await expect.poll(async () => (await edgeOf(page, 'f'))?.label).toBe('メッセージ');
        expect((await edgeOf(page, 'f')).fromPoint).toEqual({ x: 100, y: 400 });   // ダブルクリックでは動かない
        await expect(page.locator('.canvas-edge[data-edge-id="f"] .canvas-edge-label')).toHaveText('メッセージ');
        // コピー貼り付け: 自由な線も点をずらして貼る（選んだ線）
        await clickEdge(page, 'f');
        await page.keyboard.press(`${MOD}+c`);
        await page.keyboard.press(`${MOD}+v`);
        await expect.poll(async () => (await doc(page)).edges.length).toBe(3);
        const pasted = (await doc(page)).edges[2];
        expect(pasted).toEqual({ id: expect.any(String), fromPoint: { x: 120, y: 420 }, toPoint: { x: 320, y: 420 }, label: 'メッセージ' });
        expect(await selection(page)).toEqual({ items: [], edges: [pasted.id] });
    });

    test('LN-AC-5: 線の形を浮くパネルと右クリックで直線・折れ線・曲線に切り替えられ（1 回ずつの undo）、折れ線は直角に曲がり（どの線分も横か縦）、曲線はなめらか。ラベル・矢印・点線も効き、ミニマップも同じ形で描く', async ({ page }) => {
        await setup(page, canvasOf([shape('a', 100, 100), shape('b', 520, 360)], [{ id: 'e', from: 'a', to: 'b' }]));
        await clickEdge(page, 'e');
        // 浮くパネル: 「線の形」（今の形の icon）→ 直線・折れ線・曲線（今の値が押した状態）
        await expect(opBtn(page, 'edge-route')).toHaveAttribute('aria-label', '線の形');
        await expect(opBtn(page, 'edge-route').locator('svg')).toHaveClass(/canvas-icon--routeStraight/);
        await opBtn(page, 'edge-route').click();
        await expect(pop(page)).toBeVisible();
        expect(await pop(page).locator('.canvas-float-option').evaluateAll((bs) => bs.map((b) => b.getAttribute('aria-label')))).toEqual(['直線', '折れ線', '曲線']);
        await expect(pop(page).locator('[data-float-value="straight"]')).toHaveAttribute('aria-pressed', 'true');
        await pop(page).locator('[data-float-value="elbow"]').click();
        await expect.poll(() => edgeOf(page, 'e')).toEqual({ id: 'e', from: 'a', to: 'b', route: 'elbow' });
        await expect.poll(async () => (await saved(page))?.version).toBe(2);
        await expect(page.locator('.canvas-edge[data-edge-id="e"]')).toHaveAttribute('data-route', 'elbow');
        await expect(opBtn(page, 'edge-route').locator('svg')).toHaveClass(/canvas-icon--routeElbow/);
        // 折れ線: 当たり判定も同じ形。どの線分も横か縦で、1 回以上曲がる。両端は箱の縁の真ん中
        const d = await page.locator('.canvas-edge[data-edge-id="e"] .canvas-edge-line').getAttribute('d');
        expect(d).toMatch(/^M\S+( L\S+){2,}$/);
        expect(await page.locator('.canvas-edge[data-edge-id="e"] .canvas-edge-hit').getAttribute('d')).toBe(d);
        const pts = await pathPoints(page, 'e');
        for (let i = 0; i + 1 < pts.length; i++) {
            expect(pts[i].x === pts[i + 1].x || pts[i].y === pts[i + 1].y, d!).toBe(true);
        }
        expect(pts.length).toBeGreaterThanOrEqual(3);
        expect(pts[0]).toEqual({ x: 260, y: 150 });             // a の右の縁の真ん中
        expect(pts[pts.length - 1]).toEqual({ x: 520, y: 410 }); // b の左の縁の真ん中
        // ラベル: 折れ線の長さの真ん中（線の上）に描く。Enter で書く（round2 D7）
        await page.keyboard.press('Enter');
        await expect(page.locator('.canvas-edge-editor')).toBeFocused();
        await page.keyboard.type('呼ぶ');
        await page.keyboard.press('Enter');
        await expect.poll(async () => (await edgeOf(page, 'e'))?.label).toBe('呼ぶ');
        const g = await geoOf(page, 'e');
        const lab = page.locator('.canvas-edge[data-edge-id="e"] .canvas-edge-label');
        await expect(lab).toHaveText('呼ぶ');
        expect(parseFloat((await lab.getAttribute('x'))!)).toBeCloseTo(g.mx, 6);
        expect(parseFloat((await lab.getAttribute('y'))!)).toBeCloseTo(g.my - 6, 6);
        expect(pts.some((p, i) => i + 1 < pts.length && Math.min(p.x, pts[i + 1].x) <= g.mx && g.mx <= Math.max(p.x, pts[i + 1].x) &&
            Math.min(p.y, pts[i + 1].y) <= g.my && g.my <= Math.max(p.y, pts[i + 1].y))).toBe(true);
        // 矢印・点線も折れ線のまま効く（矢じりは端の線分の向き）。始点の矢じりは形の選択肢（spec 20261207-1142-canvas-shapes-uml D5）から「矢印」
        await opBtn(page, 'edge-start-arrow').click();
        await pop(page).locator('[data-float-value="arrow"]').click();
        await opBtn(page, 'edge-style').click();
        await pop(page).locator('[data-float-value="dotted"]').click();
        await expect.poll(() => edgeOf(page, 'e')).toMatchObject({ route: 'elbow', fromEnd: 'arrow', style: 'dotted', label: '呼ぶ' });
        await expect(page.locator('.canvas-edge[data-edge-id="e"] .canvas-edge-line')).toHaveAttribute('marker-start', 'url(#canvas-arrow)');
        await expect(page.locator('.canvas-edge[data-edge-id="e"]')).toHaveAttribute('data-style', 'dotted');
        // ミニマップも折れ線で描く: 縦の線分の真ん中に線があり、直線なら通る所（2 つの端の真ん中）には無い
        const px = await page.evaluate(({ v }) => {
            const w = window as any;
            const cv = document.createElement('canvas');
            cv.width = 180; cv.height = 120;
            const t = w.CanvasRender.renderMinimap(cv, w.FractalCanvas.getDoc(), { x: 0, y: 0, w: 800, h: 600 });
            const c2 = cv.getContext('2d')!;
            const alpha = (p: { x: number; y: number }) => {
                const data = c2.getImageData(Math.round(p.x * t.scale + t.ox) - 1, Math.round(p.y * t.scale + t.oy) - 1, 3, 3).data;
                let mx = 0;
                for (let i = 3; i < data.length; i += 4) { mx = Math.max(mx, data[i]); }
                return mx;
            };
            // 直線なら通る所（a の縁 (260, 199.5) から b の縁 (520, 360.5) の 1/4 — 折れ線からは 65px 離れている）
            return { bend: alpha(v), straight: alpha({ x: 325, y: 240 }) };
        }, { v: (() => { const i = pts.findIndex((p, k) => k + 1 < pts.length && p.x === pts[k + 1].x && p.y !== pts[k + 1].y); return { x: pts[i].x, y: (pts[i].y + pts[i + 1].y) / 2 }; })() });
        expect(px.bend).toBeGreaterThan(0);
        expect(px.straight).toBe(0);

        // 右クリックの「線の形」: 曲線（M … C …）。今の値に印
        await clickEdge(page, 'e', { button: 'right' });
        const menu = page.locator('.canvas-context-menu[data-menu-kind="edge"]');
        await expect(menu).toBeVisible();
        await expect(menu.locator('[data-canvas-menu="edge-route-elbow"]')).toHaveAttribute('aria-checked', 'true');
        await expect(menu.locator('[data-canvas-menu^="edge-route-"]')).toHaveText(['直線', '折れ線', '曲線']);
        await menu.locator('[data-canvas-menu="edge-route-curve"]').click();
        await expect.poll(async () => (await edgeOf(page, 'e'))?.route).toBe('curve');
        await expect(page.locator('.canvas-edge[data-edge-id="e"] .canvas-edge-line')).toHaveAttribute('d', /^M260,150 C\S+ \S+ 520,410$/);
        // 直線に戻すと route の欄は消える（既定 — 書かない）
        await clickEdge(page, 'e', { button: 'right' });
        await menu.locator('[data-canvas-menu="edge-route-straight"]').click();
        await expect.poll(async () => (await edgeOf(page, 'e'))?.route).toBeUndefined();
        await expect(page.locator('.canvas-edge[data-edge-id="e"] .canvas-edge-line')).toHaveAttribute('d', /^M\S+ L\S+$/);
        // undo で 1 歩ずつ: 直線 → 曲線 → 折れ線（点線・矢印・ラベルはそのまま）→ … → 最初の直線
        await page.locator('.canvas-root').focus();
        await page.keyboard.press(`${MOD}+z`);
        await expect.poll(async () => (await edgeOf(page, 'e'))?.route).toBe('curve');
        await page.keyboard.press(`${MOD}+z`);
        await expect.poll(async () => (await edgeOf(page, 'e'))?.route).toBe('elbow');
        for (let i = 0; i < 4; i++) { await page.keyboard.press(`${MOD}+z`); }
        await expect.poll(() => edgeOf(page, 'e')).toEqual({ id: 'e', from: 'a', to: 'b' });

        // 自由な線（両端が点）も折れ線・曲線にできる
        await setup(page, canvasOf([], [{ id: 'f', fromPoint: { x: 100, y: 100 }, toPoint: { x: 400, y: 300 }, label: '自由' }], 3));
        await clickEdge(page, 'f');
        await opBtn(page, 'edge-route').click();
        await pop(page).locator('[data-float-value="elbow"]').click();
        await expect.poll(async () => (await edgeOf(page, 'f'))?.route).toBe('elbow');
        const fp = await pathPoints(page, 'f');
        expect(fp[0]).toEqual({ x: 100, y: 100 });
        expect(fp[fp.length - 1]).toEqual({ x: 400, y: 300 });
        for (let i = 0; i + 1 < fp.length; i++) { expect(fp[i].x === fp[i + 1].x || fp[i].y === fp[i + 1].y).toBe(true); }
        await expect(page.locator('.canvas-edge[data-edge-id="f"] .canvas-edge-label')).toHaveText('自由');
    });

    test('LN-AC-5: 同じ 2 つの間の折れ線（A→B と B→A）・同じ向きの曲線 2 本は重ならずに平行に分かれ（直線の束と同じ — D7）、どちらの線もクリック・右クリックで選べる。直角のまま', async ({ page }) => {
        await setup(page, canvasOf([shape('a', 100, 100), shape('b', 500, 400)], [
            { id: 'e1', from: 'a', to: 'b', route: 'elbow' }, { id: 'e2', from: 'b', to: 'a', route: 'elbow' },
        ], 2));
        const p1 = await pathPoints(page, 'e1'), p2 = await pathPoints(page, 'e2');
        expect(p1).toEqual([{ x: 200, y: 200 }, { x: 200, y: 280 }, { x: 600, y: 280 }, { x: 600, y: 400 }]);
        expect(p2).toEqual([{ x: 560, y: 400 }, { x: 560, y: 320 }, { x: 160, y: 320 }, { x: 160, y: 200 }]);
        for (const pts of [p1, p2]) {
            for (let i = 0; i + 1 < pts.length; i++) { expect(pts[i].x === pts[i + 1].x || pts[i].y === pts[i + 1].y).toBe(true); }
        }
        // どちらも、その線の真ん中をクリックすると選べる（重なっていると上の線しか選べない）
        await clickEdge(page, 'e1');
        expect(await selection(page)).toEqual({ items: [], edges: ['e1'] });
        await clickEdge(page, 'e2');
        expect(await selection(page)).toEqual({ items: [], edges: ['e2'] });
        await clickEdge(page, 'e1', { button: 'right' });
        await expect(page.locator('.canvas-context-menu[data-menu-kind="edge"]')).toBeVisible();
        expect(await selection(page)).toEqual({ items: [], edges: ['e1'] });
        await page.keyboard.press('Escape');
        // 曲線に（同じ向きの 2 本にしても）— 真ん中は 40 離れ、どちらも選べる
        await setup(page, canvasOf([shape('a', 100, 100), shape('b', 500, 400)], [
            { id: 'c1', from: 'a', to: 'b', route: 'curve' }, { id: 'c2', from: 'a', to: 'b', route: 'curve' },
        ], 2));
        const [g1, g2] = [await geoOf(page, 'c1'), await geoOf(page, 'c2')];
        expect(Math.hypot(g1.mx - g2.mx, g1.my - g2.my)).toBeCloseTo(40, 6);
        expect(await page.locator('.canvas-edge[data-edge-id="c1"] .canvas-edge-line').getAttribute('d'))
            .not.toBe(await page.locator('.canvas-edge[data-edge-id="c2"] .canvas-edge-line').getAttribute('d'));
        await clickEdge(page, 'c1');
        expect(await selection(page)).toEqual({ items: [], edges: ['c1'] });
        await clickEdge(page, 'c2');
        expect(await selection(page)).toEqual({ items: [], edges: ['c2'] });
    });
});

/**
 * spec 20261211-1333-canvas-line-to-line — 線の端を別の線につなぐ（CLL-AC-2〜4）。決まりは向き（縦・横・斜め）・形（直線・折れ線・曲線）に
 * よらないので、斜めの線・曲線でも確かめる（L-20261211-reference-image-current-vs-target）。倍率 1 の画面で（吸い付く近さは画面で 8px）
 */
test.describe('canvas の線を線につなぐ（spec 20261211-1333-canvas-line-to-line）', () => {
    const setupAt = async (page: Page, data: unknown) => {
        await setup(page, data);
        await page.evaluate(() => (window as any).FractalCanvas.setView({ x: 20, y: 20, scale: 1 }));
    };
    const free = (id: string, from: P, to: P, extra: Record<string, unknown> = {}) => ({ id, fromPoint: from, toPoint: to, toEnd: 'none', ...extra });
    const dist = (a: P, b: P) => Math.hypot(a.x - b.x, a.y - b.y);
    const target = (page: Page) => page.locator('.canvas-edge--connect-target');
    const dot = (page: Page) => page.locator('.canvas-line-snap-dot');
    /** 線 id の形の上の、点 p にいちばん近い所までの始まりからの長さ・離れ・全体の長さ（細かく 4000 に分けて測る — 正典とは別の測り方） */
    const alongOf = (page: Page, id: string, p: P) => page.evaluate(({ eid, q }) => {
        const w = window as any;
        const g = w.CanvasRender.edgeGeometries(w.FractalCanvas.getDoc())[eid];
        const pts = w.CanvasModel.edgePathPoints(g, 4000);
        let cum = 0, best = { s: 0, d: Infinity };
        for (let i = 1; i < pts.length; i++) {
            const a = pts[i - 1], b = pts[i], dx = b.x - a.x, dy = b.y - a.y, l2 = dx * dx + dy * dy;
            const k = l2 > 0 ? Math.max(0, Math.min(1, ((q.x - a.x) * dx + (q.y - a.y) * dy) / l2)) : 0;
            const d = Math.hypot(q.x - (a.x + dx * k), q.y - (a.y + dy * k));
            if (d < best.d) { best = { s: cum + Math.sqrt(l2) * k, d }; }
            cum += Math.sqrt(l2);
        }
        return { s: best.s, d: best.d, len: cum };
    }, { eid: id, q: p });
    const endOf = async (page: Page, id: string, which: 'from' | 'to'): Promise<P> => {
        const g = await geoOf(page, id);
        return which === 'from' ? { x: g.x1, y: g.y1 } : { x: g.x2, y: g.y2 };
    };
    /** world の点をクリックする（線の真ん中に別の線が付いているときは、付いていない所を押す） */
    const clickAt = async (page: Page, p: P, shift = false) => {
        const s = await screenOf(page, p);
        if (shift) { await page.keyboard.down('Shift'); }
        await page.mouse.click(s.x, s.y);
        if (shift) { await page.keyboard.up('Shift'); }
    };
    const tempEnd = async (page: Page): Promise<P> => {
        const d = (await page.locator('.canvas-edge-temp').getAttribute('d')) || '';
        const nums = (d.match(/-?\d+(\.\d+)?(e-?\d+)?/g) || []).map(Number);
        return { x: nums[nums.length - 2], y: nums[nums.length - 1] };
    };

    test('CLL-AC-2: 線を引くモードで、終点を別の線（縦・斜め・曲線）に画面で 8px のうちまで近づけると、その線が強調されて付く所（いちばん近い所）に丸が出て、離すとその線に付く（fromOn / toOn + 今の位置の点・version 3）。始点も線の上なら付く。図形の上なら図形が先・遠ければ点', async ({ page }) => {
        await setupAt(page, canvasOf([shape('box', 640, 380, 200, 100)], [
            free('v', { x: 100, y: 60 }, { x: 100, y: 460 }),
            free('d', { x: 260, y: 60 }, { x: 560, y: 460 }),
            free('cv', { x: 600, y: 60 }, { x: 900, y: 300 }, { route: 'curve' }),
            free('under', { x: 600, y: 430 }, { x: 900, y: 430 }),
        ], 3));
        await page.locator('.canvas-root').focus();
        await page.keyboard.press('l');
        // 始点: 縦の線 v の 4px 右。終点: 斜めの線 d の真ん中 (410, 260) から法線の向きへ 5px（d の向き (3, 4) / 5 — 法線 (0.8, -0.6)）
        await dragWorld(page, { x: 104, y: 160 }, { x: 414, y: 257 }, {
            holdAt: async (p) => {
                await expect(target(p)).toHaveCount(1);
                await expect(p.locator('.canvas-edge[data-edge-id="d"]')).toHaveClass(/canvas-edge--connect-target/);
                await expect(dot(p)).not.toHaveAttribute('display', 'none');
                expect(Number(await dot(p).getAttribute('cx'))).toBeCloseTo(410, 3);
                expect(Number(await dot(p).getAttribute('cy'))).toBeCloseTo(260, 3);
                expect(Number(await dot(p).getAttribute('r'))).toBeCloseTo(4, 6);   // 画面で 4px（倍率 1）
                const te = await tempEnd(p);   // 引いている途中の線も付く所まで
                expect(dist(te, { x: 410, y: 260 })).toBeLessThan(1e-3);
            },
        });
        await expect(target(page)).toHaveCount(0);   // 離したら強調と丸は消える（つないだ所に印は出さない — D6）
        await expect(dot(page)).toHaveAttribute('display', 'none');
        await expect.poll(async () => (await doc(page)).edges.length).toBe(5);
        const e1 = (await doc(page)).edges[4];
        expect(e1).toMatchObject({ fromOn: { edge: 'v', t: 0.25 }, fromPoint: { x: 100, y: 160 }, toOn: { edge: 'd' } });
        expect(e1.toOn.t).toBeCloseTo(0.5, 6);
        expect(dist(e1.toPoint, { x: 410, y: 260 })).toBeLessThan(1e-5);
        await expect.poll(async () => (await saved(page))?.version).toBe(3);
        // ファイルのつながりには書いたときの点（x・y = 点 — D1 の 2026-12-11 改め）も入る。中身のモデル（e1）には持たない
        expect((await saved(page)).edges[4]).toEqual({ ...e1, fromOn: { ...e1.fromOn, x: e1.fromPoint.x, y: e1.fromPoint.y }, toOn: { ...e1.toOn, x: e1.toPoint.x, y: e1.toPoint.y } });
        // 曲線: cv の真ん中の 6px 上で離す → cv に付き、付く所は曲線の上
        const cmid = await page.evaluate(() => { const w = window as any; const d = w.FractalCanvas.getDoc(); return w.CanvasRender.edgeMidpoint(d, d.edges.find((e: any) => e.id === 'cv')); });
        await dragWorld(page, { x: 450, y: 560 }, { x: cmid.x, y: cmid.y - 6 });
        await expect.poll(async () => (await doc(page)).edges.length).toBe(6);
        const e2 = (await doc(page)).edges[5];
        expect(e2.fromOn).toBeUndefined();
        expect(e2.toOn.edge).toBe('cv');
        expect((await alongOf(page, 'cv', e2.toPoint)).d).toBeLessThan(0.5);
        expect(dist(e2.toPoint, await endOf(page, e2.id, 'to'))).toBeLessThan(1e-5);
        // 図形の上なら図形が先: 線 under が図形 box の上を通る所で離す → box に付く（線には付かない）
        await dragWorld(page, { x: 450, y: 600 }, { x: 760, y: 432 });
        await expect.poll(async () => (await doc(page)).edges.length).toBe(7);
        const e3 = (await doc(page)).edges[6];
        expect(e3.to).toBe('box');
        expect(e3.toOn).toBeUndefined();
        // 線から遠ければ（画面で 8px より）点のまま
        await dragWorld(page, { x: 450, y: 640 }, { x: 112, y: 300 });
        await expect.poll(async () => (await doc(page)).edges.length).toBe(8);
        expect((await doc(page)).edges[7]).toEqual({ id: expect.any(String), fromPoint: { x: 450, y: 640 }, toPoint: { x: 112, y: 300 } });
    });

    test('CLL-AC-2: Option（Alt）を押している間は線に吸い付かない（図形には今までどおり付く — 押した・離したときも置き直す）。自分自身・輪になる線（この線に — 間を挟んでも — 付いている線）・非表示 / ロックのレイヤーの線には吸い付かない', async ({ page }) => {
        const board = () => ({
            version: 3, id: 'c', title: '',
            layers: [{ id: 'L1', name: '線' }, { id: 'L2', name: '隠す', visible: false }, { id: 'L3', name: 'ロック', locked: true }],
            items: [{ ...shape('b', 640, 40), layer: 'L1' }],
            edges: [
                free('x', { x: 100, y: 100 }, { x: 400, y: 100 }, { layer: 'L1' }),
                { id: 'y', fromPoint: { x: 250, y: 100 }, toPoint: { x: 250, y: 300 }, fromOn: { edge: 'x', t: 0.5 }, layer: 'L1' },
                { id: 'z', fromPoint: { x: 250, y: 200 }, toPoint: { x: 500, y: 200 }, fromOn: { edge: 'y', t: 0.5 }, layer: 'L1' },
                free('hid', { x: 100, y: 400 }, { x: 400, y: 400 }, { layer: 'L2' }),
                free('lock', { x: 100, y: 500 }, { x: 400, y: 500 }, { layer: 'L3' }),
            ],
        });
        // 自分自身・輪: x の終点の丸を y（x に付いている）・z（y に付いている — 間を挟んで x に）・x 自身の近くへ動かしても付かない（点になる）
        await setupAt(page, board());
        await clickAt(page, { x: 150, y: 100 });   // x の真ん中には y が付いている — 付いていない所で x を選ぶ
        expect(await selection(page)).toEqual({ items: [], edges: ['x'] });
        const xBefore = await edgeOf(page, 'x');
        for (const to of [{ x: 254, y: 260 }, { x: 420, y: 204 }, { x: 160, y: 104 }]) {
            await dragElementTo(page, '.canvas-edge-handle[data-end="to"]', to, async (p) => { await expect(target(p)).toHaveCount(0); });
            const xe = await edgeOf(page, 'x');
            expect(xe.toOn).toBeUndefined();
            expect(xe.toPoint).toEqual(to);
            await page.keyboard.press(`${MOD}+z`);   // 1 回の undo で元の形（y・z も元の所）へ — 次の確かめのため
            await expect.poll(() => edgeOf(page, 'x')).toEqual(xBefore);
        }
        // 輪でなければ付く: z の終点の丸を x の近くへ（z は y に、y は x に付いている — x は z に付いていない）
        await clickAt(page, { x: 450, y: 200 });
        expect(await selection(page)).toEqual({ items: [], edges: ['z'] });
        await dragElementTo(page, '.canvas-edge-handle[data-end="to"]', { x: 350, y: 104 }, async (p) => { await expect(target(p)).toHaveCount(1); });
        await expect.poll(async () => (await edgeOf(page, 'z')).toOn).toEqual({ edge: 'x', t: expect.any(Number) });

        await setupAt(page, board());
        await page.locator('.canvas-root').focus();
        await page.keyboard.press('l');
        // Option を押したまま x の 4px 下で離す → 点（強調も丸も出ない）。Option を押したまま図形の上なら図形に付く
        await page.keyboard.down('Alt');
        await dragWorld(page, { x: 60, y: 300 }, { x: 320, y: 104 }, { holdAt: async (p) => { await expect(target(p)).toHaveCount(0); await expect(dot(p)).toHaveAttribute('display', 'none'); } });
        await dragWorld(page, { x: 60, y: 320 }, { x: 700, y: 90 });
        await page.keyboard.up('Alt');
        await expect.poll(async () => (await doc(page)).edges.length).toBe(7);
        let es = (await doc(page)).edges;
        expect(es[5]).toEqual({ id: expect.any(String), fromPoint: { x: 60, y: 300 }, toPoint: { x: 320, y: 104 } });   // 一番奥のレイヤー（L1）— layer は書かない
        expect(es[6]).toMatchObject({ to: 'b' });
        // 引いている途中で Option を押す・離す: マウスを動かさなくても吸い付き・外れる
        const a = await screenOf(page, { x: 60, y: 340 }), b = await screenOf(page, { x: 340, y: 104 });   // 前の線の終点（320, 104）から離す
        await page.mouse.move(a.x, a.y);
        await page.mouse.down();
        await page.mouse.move(b.x, b.y, { steps: 6 });
        await expect(target(page)).toHaveCount(1);
        await page.keyboard.down('Alt');
        await expect(target(page)).toHaveCount(0);
        await page.keyboard.up('Alt');
        await expect(target(page)).toHaveCount(1);
        await page.mouse.up();
        await expect.poll(async () => (await doc(page)).edges.length).toBe(8);
        expect((await doc(page)).edges[7].toOn).toEqual({ edge: 'x', t: expect.any(Number) });
        // 非表示・ロックのレイヤーの線には付かない
        await dragWorld(page, { x: 60, y: 360 }, { x: 300, y: 403 }, { holdAt: async (p) => { await expect(target(p)).toHaveCount(0); } });
        await dragWorld(page, { x: 60, y: 380 }, { x: 300, y: 503 }, { holdAt: async (p) => { await expect(target(p)).toHaveCount(0); } });
        await expect.poll(async () => (await doc(page)).edges.length).toBe(10);
        es = (await doc(page)).edges;
        expect([es[8].toOn, es[9].toOn]).toEqual([undefined, undefined]);
    });

    test('CLL-AC-2: 端の丸のドラッグで線に付け直す（離した所のいちばん近い所 — 斜めの線にも）・何も無い所で離して外す（その場の点）。どれも 1 回の undo で戻る', async ({ page }) => {
        await setupAt(page, canvasOf([], [
            free('a', { x: 100, y: 100 }, { x: 100, y: 500 }),
            free('b', { x: 400, y: 100 }, { x: 700, y: 500 }),
            { id: 'm', fromPoint: { x: 200, y: 300 }, toPoint: { x: 300, y: 300 } },
        ], 3));
        await clickEdge(page, 'm');
        await expect(handles(page)).toHaveCount(2);
        // 終点の丸を a の 5px 右へ: a に付く（a の上 (100, 250)）
        await dragElementTo(page, '.canvas-edge-handle[data-end="to"]', { x: 105, y: 250 }, async (p) => {
            await expect(p.locator('.canvas-edge[data-edge-id="a"]')).toHaveClass(/canvas-edge--connect-target/);
        });
        await expect.poll(() => edgeOf(page, 'm')).toEqual({ id: 'm', fromPoint: { x: 200, y: 300 }, toPoint: { x: 100, y: 250 }, toOn: { edge: 'a', t: 0.375 } });
        await expect(handleOf(page, 'to')).toHaveClass(/canvas-edge-handle--attached/);   // 付いた端の丸は塗った丸
        await page.keyboard.press(`${MOD}+z`);
        await expect.poll(() => edgeOf(page, 'm')).toEqual({ id: 'm', fromPoint: { x: 200, y: 300 }, toPoint: { x: 300, y: 300 } });
        await page.keyboard.press(`${MOD}+Shift+z`);
        await expect.poll(async () => (await edgeOf(page, 'm')).toOn).toEqual({ edge: 'a', t: 0.375 });
        // 始点の丸を斜めの線 b の真ん中 (550, 300) の近くへ: b に付く
        await dragElementTo(page, '.canvas-edge-handle[data-end="from"]', { x: 554, y: 297 });
        await expect.poll(async () => (await edgeOf(page, 'm')).fromOn?.edge).toBe('b');
        const m1 = await edgeOf(page, 'm');
        expect(m1.fromOn.t).toBeCloseTo(0.5, 6);
        expect(dist(m1.fromPoint, { x: 550, y: 300 })).toBeLessThan(1e-5);
        // 付いた終点の丸を何も無い所へ: 外れてその場の点（つながりの欄は消える）。1 回の undo で付いた形に戻る
        await dragElementTo(page, '.canvas-edge-handle[data-end="to"]', { x: 300, y: 560 });
        await expect.poll(() => edgeOf(page, 'm')).toEqual({ id: 'm', fromPoint: m1.fromPoint, fromOn: m1.fromOn, toPoint: { x: 300, y: 560 } });
        await page.keyboard.press(`${MOD}+z`);
        await expect.poll(() => edgeOf(page, 'm')).toEqual(m1);
    });

    test('CLL-AC-3: シーケンス図 — 部品の図形の下から生存線の線を引き、メッセージを Shift で引いて両端を生存線の線に付ける。生存線の線の下の端を伸ばす・縮めてもメッセージは傾かない（同じ高さ — 画像 #19）。部品の図形を動かす（線の上の端だけが動く）と、メッセージの端は動かなかった下の端からの距離のまま', async ({ page }) => {
        await setupAt(page, canvasOf([shape('p1', 60, 40, 160, 60), shape('p2', 460, 40, 160, 60)], [], 1));
        await page.locator('.canvas-root').focus();
        await page.keyboard.press('l');
        // 生存線の線: 図形の下の辺の真ん中から下へ（始点は図形に付く — 図形が先）
        await dragWorld(page, { x: 140, y: 100 }, { x: 140, y: 520 });
        await dragWorld(page, { x: 540, y: 100 }, { x: 540, y: 520 });
        await expect.poll(async () => (await doc(page)).edges.length).toBe(2);
        const [l1, l2] = (await doc(page)).edges;
        expect([l1.from, l2.from]).toEqual(['p1', 'p2']);
        // メッセージ: l1 の 3px 右から Shift で l2 の近く（少し下）へ — 横にそろえた直線と l2 の交わる所に付く
        await page.keyboard.down('Shift');
        await dragWorld(page, { x: 143, y: 200 }, { x: 545, y: 205 });
        await page.keyboard.up('Shift');
        await expect.poll(async () => (await doc(page)).edges.length).toBe(3);
        const msg = (await doc(page)).edges[2];
        expect(msg).toMatchObject({ fromOn: { edge: l1.id }, toOn: { edge: l2.id }, fromPoint: { x: 140, y: 200 }, toPoint: { x: 540, y: 200 } });
        const heights = async () => { const g = await geoOf(page, msg.id); return [g.y1, g.y2].map((y) => Math.round(y * 1e6) / 1e6); };
        expect(await heights()).toEqual([200, 200]);
        // l1 の下の端を伸ばす（端の丸）・l2 の下の端を縮める: メッセージは同じ高さ（傾かない）
        await page.keyboard.press('Escape');
        await clickEdge(page, l1.id);
        await dragElementTo(page, '.canvas-edge-handle[data-end="to"]', { x: 140, y: 640 });
        await expect.poll(async () => (await edgeOf(page, l1.id)).toPoint).toEqual({ x: 140, y: 640 });
        expect(await heights()).toEqual([200, 200]);
        await clickEdge(page, l2.id);
        await dragElementTo(page, '.canvas-edge-handle[data-end="to"]', { x: 540, y: 300 });
        await expect.poll(async () => (await edgeOf(page, l2.id)).toPoint).toEqual({ x: 540, y: 300 });
        expect(await heights()).toEqual([200, 200]);
        // 1 回の undo で端の丸の 1 回分だけ戻る（メッセージも同じ高さのまま）
        await page.keyboard.press(`${MOD}+z`);
        await expect.poll(async () => (await edgeOf(page, l2.id)).toPoint).toEqual({ x: 540, y: 520 });
        expect(await heights()).toEqual([200, 200]);
        // 部品の図形 p1 を右へ動かす: l1 は上の端だけが動く（下の端は点のまま — D7）→ メッセージの端は l1 の下の端から 440 のまま
        const before = await alongOf(page, l1.id, await endOf(page, msg.id, 'from'));
        expect(before.len - before.s).toBeCloseTo(440, 6);
        await page.locator('.canvas-item[data-id="p1"]').click();
        const c = await screenOf(page, { x: 140, y: 70 }), c2 = await screenOf(page, { x: 200, y: 70 });
        await page.mouse.move(c.x, c.y);
        await page.mouse.down();
        await page.mouse.move(c2.x, c2.y, { steps: 6 });
        await page.mouse.up();
        await expect.poll(async () => (await itemOf(page, 'p1')).x).toBe(120);
        const after = await alongOf(page, l1.id, await endOf(page, msg.id, 'from'));
        expect(after.d).toBeLessThan(1e-6);
        expect(after.len - after.s).toBeCloseTo(440, 5);
        expect((await edgeOf(page, l1.id)).toPoint).toEqual({ x: 140, y: 640 });
        // 部品の図形 p2 の大きさを変える（右下の角 — l2 の上の端が動く）: メッセージの端は l2 の動かなかった下の端から 320 のまま
        await page.locator('.canvas-item[data-id="p2"]').click();
        await dragElementTo(page, '.canvas-resize-handle--se', { x: 660, y: 140 });
        await expect.poll(async () => (await itemOf(page, 'p2')).w).toBe(200);
        const r2 = await alongOf(page, l2.id, await endOf(page, msg.id, 'to'));
        expect(r2.d).toBeLessThan(1e-6);
        expect(r2.len - r2.s).toBeCloseTo(320, 5);
        expect((await geoOf(page, l2.id)).x1).toBe(560);
    });

    test('CLL-AC-3: 斜めの線・曲線でも、端の丸でその端だけを動かす（向きを変える・縮める）と付いた端は動かなかった端からの線に沿った距離のまま（縮めすぎれば動いた端へ）。相手の線ごと動かす（真ん中のドラッグ）と付いた端も一緒に動く', async ({ page }) => {
        await setupAt(page, canvasOf([], [
            free('d', { x: 100, y: 100 }, { x: 400, y: 500 }),
            { id: 'm', fromPoint: { x: 0, y: 0 }, toPoint: { x: 600, y: 260 }, fromOn: { edge: 'd', t: 0.4 } },
            free('c', { x: 500, y: 100 }, { x: 800, y: 400 }, { route: 'curve' }),
            { id: 'n', fromPoint: { x: 0, y: 0 }, toPoint: { x: 900, y: 100 }, fromOn: { edge: 'c', t: 0.3 } },
        ], 3));
        expect(await endOf(page, 'm', 'from')).toEqual({ x: 220, y: 260 });
        // 斜めの線 d の終点を動かして向きを変える: m の端は d の始点から 200 のまま
        await clickEdge(page, 'd');
        await dragElementTo(page, '.canvas-edge-handle[data-end="to"]', { x: 550, y: 300 });
        await expect.poll(async () => (await edgeOf(page, 'd')).toPoint).toEqual({ x: 550, y: 300 });
        const md = await endOf(page, 'm', 'from');
        expect((await alongOf(page, 'd', md)).d).toBeLessThan(1e-6);
        expect(dist(md, { x: 100, y: 100 })).toBeCloseTo(200, 5);
        // 縮めすぎる（始点から 150 の所へ）: 動いた端（終点）へ
        await dragElementTo(page, '.canvas-edge-handle[data-end="to"]', { x: 190, y: 220 });
        await expect.poll(async () => (await edgeOf(page, 'd')).toPoint).toEqual({ x: 190, y: 220 });
        expect(await endOf(page, 'm', 'from')).toEqual({ x: 190, y: 220 });
        expect((await edgeOf(page, 'm')).fromOn).toEqual({ edge: 'd', t: 1 });
        await page.keyboard.press(`${MOD}+z`);
        await expect.poll(async () => (await edgeOf(page, 'd')).toPoint).toEqual({ x: 550, y: 300 });
        // 曲線 c の始点を動かす: n の端は c の終点からの曲線に沿った長さのまま
        const n0 = await alongOf(page, 'c', await endOf(page, 'n', 'from'));
        await clickEdge(page, 'c');
        await dragElementTo(page, '.canvas-edge-handle[data-end="from"]', { x: 450, y: 40 });
        await expect.poll(async () => (await edgeOf(page, 'c')).fromPoint).toEqual({ x: 450, y: 40 });
        const n1 = await alongOf(page, 'c', await endOf(page, 'n', 'from'));
        expect(n1.d).toBeLessThan(0.5);
        expect(Math.abs((n1.len - n1.s) - (n0.len - n0.s))).toBeLessThan(1);
        // 相手の線ごと動かす（d の真ん中をドラッグ — 両端が同じだけ動く）: m の端も同じだけ
        const mBefore = await endOf(page, 'm', 'from');
        const dg = await geoOf(page, 'd');
        await dragWorld(page, { x: dg.mx, y: dg.my }, { x: dg.mx + 50, y: dg.my + 30 });
        await expect.poll(async () => (await edgeOf(page, 'd')).fromPoint).toEqual({ x: 150, y: 130 });
        expect(dist(await endOf(page, 'm', 'from'), { x: mBefore.x + 50, y: mBefore.y + 30 })).toBeLessThan(1e-5);
    });

    test('CLL-AC-4: 付いた線の真ん中をドラッグすると、付いた端は相手の線に沿って滑る — 平行な 2 本の間のメッセージは向きを変えずに滑り、平行でなければそれぞれの線に沿って滑る。点の端はポインタと一緒・図形に付いた端は動かない。1 回の undo', async ({ page }) => {
        await setupAt(page, canvasOf([shape('b', 200, 560, 100, 60)], [
            free('l1', { x: 100, y: 100 }, { x: 100, y: 600 }),
            free('l2', { x: 500, y: 100 }, { x: 500, y: 600 }),
            free('d', { x: 700, y: 100 }, { x: 1000, y: 500 }),
            { id: 'm', fromPoint: { x: 0, y: 0 }, toPoint: { x: 0, y: 0 }, fromOn: { edge: 'l1', t: 0.2 }, toOn: { edge: 'l2', t: 0.2 } },
            { id: 'n', fromPoint: { x: 0, y: 0 }, toPoint: { x: 0, y: 0 }, fromOn: { edge: 'l2', t: 0.6 }, toOn: { edge: 'd', t: 0.5 } },
            { id: 'q', fromPoint: { x: 0, y: 0 }, toPoint: { x: 300, y: 520 }, fromOn: { edge: 'l1', t: 0.8 } },
            { id: 'r', from: 'b', fromAnchor: { x: 1, y: 0.5, item: 'b' }, toPoint: { x: 0, y: 0 }, toOn: { edge: 'l2', t: 0.9 } },
        ], 3));
        const ends = async (id: string) => [await endOf(page, id, 'from'), await endOf(page, id, 'to')];
        expect(await ends('m')).toEqual([{ x: 100, y: 200 }, { x: 500, y: 200 }]);
        // m（平行な l1・l2 の間）を右下へドラッグ: 両端とも縦に 60 だけ滑る — 横のまま
        await dragWorld(page, { x: 300, y: 200 }, { x: 340, y: 260 });
        await expect.poll(async () => ends('m')).toEqual([{ x: 100, y: 260 }, { x: 500, y: 260 }]);
        expect((await edgeOf(page, 'm'))).toMatchObject({ fromOn: { edge: 'l1', t: 0.32 }, toOn: { edge: 'l2', t: 0.32 }, fromPoint: { x: 100, y: 260 }, toPoint: { x: 500, y: 260 } });
        await page.keyboard.press(`${MOD}+z`);
        await expect.poll(async () => ends('m')).toEqual([{ x: 100, y: 200 }, { x: 500, y: 200 }]);
        // n（縦の l2 と斜めの d の間）を下へ 50: l2 の上は 50、d の上は d の向き (0.6, 0.8) の分 = 40 滑る（向きが変わる）
        const [n0f, n0t] = await ends('n');
        expect(n0f).toEqual({ x: 500, y: 400 });
        expect(n0t).toEqual({ x: 850, y: 300 });
        await dragWorld(page, { x: 675, y: 350 }, { x: 675, y: 400 });
        await expect.poll(async () => (await ends('n'))[0]).toEqual({ x: 500, y: 450 });
        expect(dist((await ends('n'))[1], { x: 874, y: 332 })).toBeLessThan(1e-5);
        // q（l1 に付いた端と点の端）を (30, -20): 付いた端は l1 に沿って -20、点の端はポインタと一緒
        await dragWorld(page, { x: 200, y: 510 }, { x: 230, y: 490 });
        await expect.poll(async () => ends('q')).toEqual([{ x: 100, y: 480 }, { x: 330, y: 500 }]);
        // r（図形に付いた端と l2 に付いた端）を下へ 40: 図形に付いた端は動かず、l2 の上は 40 滑る
        const r0 = await ends('r');
        await dragWorld(page, { x: (r0[0].x + r0[1].x) / 2, y: (r0[0].y + r0[1].y) / 2 }, { x: (r0[0].x + r0[1].x) / 2, y: (r0[0].y + r0[1].y) / 2 + 40 });
        await expect.poll(async () => (await ends('r'))[1]).toEqual({ x: 500, y: 590 });
        expect((await ends('r'))[0]).toEqual(r0[0]);
        expect(await itemOf(page, 'b')).toMatchObject({ x: 200, y: 560 });
        // 矢印キーでも同じ（相手の線に沿って滑る — 付いた線だけを選んで ↓）
        await clickEdge(page, 'm');
        await page.keyboard.press('ArrowDown');
        await expect.poll(async () => ends('m')).toEqual([{ x: 100, y: 210 }, { x: 500, y: 210 }]);
    });

    test('CLL-AC-4: 相手の線を消すと付いていた端はその場の点になり（付いた線は残る — 鎖の先も）、undo でつながりも戻る', async ({ page }) => {
        await setupAt(page, canvasOf([], [
            free('l', { x: 100, y: 100 }, { x: 100, y: 500 }),
            { id: 'm', fromPoint: { x: 0, y: 0 }, toPoint: { x: 400, y: 300 }, fromOn: { edge: 'l', t: 0.5 } },
            { id: 'k', fromPoint: { x: 0, y: 0 }, toPoint: { x: 300, y: 500 }, fromOn: { edge: 'm', t: 0.5 } },
        ], 3));
        const before = await doc(page);
        const kPoint = (await edgeOf(page, 'k')).fromPoint;
        await clickAt(page, { x: 100, y: 150 });   // l の真ん中には m が付いている — 付いていない所で l を選ぶ
        expect(await selection(page)).toEqual({ items: [], edges: ['l'] });
        await page.keyboard.press('Delete');
        await expect.poll(async () => (await doc(page)).edges.map((e: any) => e.id)).toEqual(['m', 'k']);
        expect(await edgeOf(page, 'm')).toEqual({ id: 'm', fromPoint: { x: 100, y: 300 }, toPoint: { x: 400, y: 300 } });
        expect(await endOf(page, 'm', 'from')).toEqual({ x: 100, y: 300 });
        expect(await edgeOf(page, 'k')).toEqual({ id: 'k', fromPoint: kPoint, toPoint: { x: 300, y: 500 }, fromOn: { edge: 'm', t: 0.5 } });   // m に付いたまま
        await page.keyboard.press(`${MOD}+z`);
        await expect.poll(async () => (await doc(page)).edges).toEqual(before.edges);
    });

    test('CLL-AC-4: 付いた線と相手の線を一緒にコピー・貼り付け（切り取り＋貼り付けも）すると、つながりも写る（貼った相手の線の新しい id に — 鎖も）。付いた線だけなら写した線の端はその場の点', async ({ page }) => {
        await setupAt(page, canvasOf([], [
            free('l', { x: 100, y: 100 }, { x: 100, y: 500 }),
            { id: 'm', fromPoint: { x: 0, y: 0 }, toPoint: { x: 400, y: 300 }, fromOn: { edge: 'l', t: 0.5 } },
            { id: 'k', fromPoint: { x: 0, y: 0 }, toPoint: { x: 300, y: 500 }, fromOn: { edge: 'm', t: 0.5 } },
        ], 3));
        // 3 本とも範囲選択でコピー → 貼る: 写しの k は写しの m に、写しの m は写しの l に付く（20px ずれた所）
        await dragWorld(page, { x: 60, y: 60 }, { x: 460, y: 560 });
        expect((await selection(page)).edges.sort()).toEqual(['k', 'l', 'm']);
        await page.keyboard.press(`${MOD}+c`);
        await page.keyboard.press(`${MOD}+v`);
        await expect.poll(async () => (await doc(page)).edges.length).toBe(6);
        let es = (await doc(page)).edges;
        const [l2, m2, k2] = es.slice(3);
        expect(new Set([l2.id, m2.id, k2.id, 'l', 'm', 'k']).size).toBe(6);
        expect(m2).toEqual({ id: m2.id, fromPoint: { x: 120, y: 320 }, toPoint: { x: 420, y: 320 }, fromOn: { edge: l2.id, t: 0.5 } });
        expect(k2.fromOn).toEqual({ edge: m2.id, t: 0.5 });
        expect(dist(k2.fromPoint, { x: 270, y: 320 })).toBeLessThan(1e-6);
        // 貼った写しの相手の線を動かすと写しの線が付いてくる（元の線ではない）
        await clickAt(page, { x: 120, y: 170 });
        expect(await selection(page)).toEqual({ items: [], edges: [l2.id] });
        await page.keyboard.press('ArrowRight');
        await expect.poll(async () => (await edgeOf(page, m2.id)).fromPoint).toEqual({ x: 130, y: 320 });
        expect((await edgeOf(page, 'm')).fromPoint).toEqual({ x: 100, y: 300 });
        // m だけをコピー → 貼る: 写しの端はその場の点（つながりの欄は写さない）。m の真ん中には k が付いている — 付いていない所で選ぶ
        await clickAt(page, { x: 350, y: 300 });
        expect(await selection(page)).toEqual({ items: [], edges: ['m'] });
        await page.keyboard.press(`${MOD}+c`);
        await page.keyboard.press(`${MOD}+v`);
        await expect.poll(async () => (await doc(page)).edges.length).toBe(7);
        es = (await doc(page)).edges;
        expect(es[6]).toEqual({ id: expect.any(String), fromPoint: { x: 120, y: 320 }, toPoint: { x: 420, y: 320 } });
        // 切り取り（l と m）→ 貼る: 消した l に付いていた k は点にならない（m と一緒に切り取った — k は m に付いたまま）。貼った m は貼った l に付く
        await clickAt(page, { x: 100, y: 150 });
        await clickAt(page, { x: 350, y: 300 }, true);
        expect((await selection(page)).edges.sort()).toEqual(['l', 'm']);
        await page.keyboard.press(`${MOD}+x`);
        await expect.poll(async () => (await doc(page)).edges.some((e: any) => e.id === 'l' || e.id === 'm')).toBe(false);
        expect((await edgeOf(page, 'k')).fromOn).toBeUndefined();   // m を消したので k の端はその場の点
        await page.keyboard.press(`${MOD}+v`);
        await expect.poll(async () => (await doc(page)).edges.length).toBe(7);
        es = (await doc(page)).edges;
        const [lp, mp] = es.slice(5);
        expect(mp.fromOn).toEqual({ edge: lp.id, t: 0.5 });
        expect(mp.fromPoint).toEqual({ x: 120, y: 320 });
    });

    test('CLL-AC-2: 端の丸を線に吸い付けている間は、動かしている端の丸を出さず付く所の丸が見える（丸の上に端の丸が重ならない）。何も無い所へ動かすと端の丸が戻る。強調は太い線でも細くならず（太い線 5px）、縮小しても画面で 3px より細くない（2026-12-11 レビュー）', async ({ page }) => {
        await setupAt(page, canvasOf([], [
            free('v', { x: 400, y: 60 }, { x: 400, y: 460 }, { width: 'thick' }),
            free('n', { x: 600, y: 60 }, { x: 600, y: 460 }),
            { id: 'm', fromPoint: { x: 100, y: 200 }, toPoint: { x: 250, y: 200 } },
        ], 3));
        await clickEdge(page, 'm');
        await expect(handles(page)).toHaveCount(2);
        const strokeOf = (p: Page, id: string) => p.evaluate((eid) => {
            const el = document.querySelector(`.canvas-edge[data-edge-id="${eid}"] .canvas-edge-line`) as SVGElement;
            return parseFloat(getComputedStyle(el).strokeWidth);
        }, id);
        // 終点の丸を太い線 v の 5px 右へ（押したまま）: 付く所 (400, 250) に丸。動かしている終点の丸は出さない（始点の丸は出す）
        await dragElementTo(page, '.canvas-edge-handle[data-end="to"]', { x: 405, y: 250 }, async (p) => {
            await expect(target(p)).toHaveCount(1);
            await expect(dot(p)).not.toHaveAttribute('display', 'none');
            await expect(handleOf(p, 'to')).toHaveCount(0);
            await expect(handleOf(p, 'from')).toHaveCount(1);
            const db = (await dot(p).boundingBox())!;
            const under = await p.evaluate(({ x, y }) => document.elementsFromPoint(x, y).map((el) => el.className && (el.className as any).baseVal !== undefined ? (el.className as any).baseVal : String(el.className)), { x: db.x + db.width / 2, y: db.y + db.height / 2 });
            expect(under.some((c: string) => /canvas-edge-handle/.test(c))).toBe(false);
            expect(await strokeOf(p, 'v')).toBeGreaterThanOrEqual(5);   // 太い線（4）は強調で 5 — 細くしない
            // 何も無い所へ動かすと（押したまま）付く所の丸は消え、終点の丸が戻る
            const off = await screenOf(p, { x: 300, y: 380 });
            await p.mouse.move(off.x, off.y, { steps: 4 });
            await expect(dot(p)).toHaveAttribute('display', 'none');
            await expect(handleOf(p, 'to')).toHaveCount(1);
            const back = await screenOf(p, { x: 405, y: 250 });
            await p.mouse.move(back.x, back.y, { steps: 4 });
            await expect(handleOf(p, 'to')).toHaveCount(0);
        });
        await expect.poll(async () => (await edgeOf(page, 'm')).toOn).toEqual({ edge: 'v', t: 0.475 });
        await expect(handleOf(page, 'to')).toHaveCount(1);   // 離したら付いた端の丸（塗った丸）
        // 25% に縮小: ふつうの線 n の強調は画面で 3px 以上（world で 12px 以上 — 倍率によらず見える）
        await page.evaluate(() => (window as any).FractalCanvas.setView({ x: 20, y: 20, scale: 0.25 }));
        await clickEdge(page, 'm');
        await dragElementTo(page, '.canvas-edge-handle[data-end="from"]', { x: 612, y: 300 }, async (p) => {
            await expect(p.locator('.canvas-edge[data-edge-id="n"]')).toHaveClass(/canvas-edge--connect-target/);
            expect(await strokeOf(p, 'n') * 0.25).toBeGreaterThanOrEqual(3 - 1e-6);
        });
    });

    test('CLL-AC-2: 端の丸のドラッグの途中（離すまで）は中身を変えない — 束のずらしが変わる線に、間を挟んで付いた線の割合も。離すと 1 回の操作として決め直し、1 回の undo で元の割合へ戻る。付け替えずに離すと何も変えない（2026-12-11 レビュー）', async ({ page }) => {
        await setupAt(page, canvasOf([shape('p', 60, 60, 100, 60), shape('q', 460, 60, 100, 60)], [
            { id: 'y', from: 'p', to: 'q' },
            { id: 'd', from: 'p', to: 'q' },   // y と同じ 2 つの間 — 束（どちらも曲線にずれる）
            // y は上へ・d は下へふくらむ — t・z は上へ（d の真ん中を押せるように）
            { id: 't', fromPoint: { x: 0, y: 0 }, toPoint: { x: 300, y: -260 }, fromOn: { edge: 'y', t: 0.5 } },
            { id: 'z', fromPoint: { x: 0, y: 0 }, toPoint: { x: 600, y: -260 }, fromOn: { edge: 't', t: 0.5 } },
        ], 3));
        const before = await doc(page);
        const savesBefore = await page.evaluate(() => (window as any).__testApi.saves.length);
        await clickEdge(page, 'd');
        expect(await selection(page)).toEqual({ items: [], edges: ['d'] });
        // d の終点の丸を何も無い所へ（押したまま）: d が束から外れて y がまっすぐになる形を描くが、中身（z の割合も）は変えない
        await dragElementTo(page, '.canvas-edge-handle[data-end="to"]', { x: 360, y: 520 }, async (p) => {
            expect((await edgeOf(p, 'z')).fromOn).toEqual({ edge: 't', t: 0.5 });
            expect((await doc(p)).edges).toEqual(before.edges);
            expect(await p.evaluate(() => (window as any).__testApi.saves.length)).toBe(savesBefore);
        });
        await expect.poll(async () => (await edgeOf(page, 'd')).toPoint).toEqual({ x: 360, y: 520 });
        const zt = (await edgeOf(page, 'z')).fromOn.t;
        expect(zt).not.toBe(0.5);   // y がまっすぐになって t の始点が動いた分（1 回の操作 — D3）
        // 1 回の undo で、z の割合も元へ
        await page.keyboard.press(`${MOD}+z`);
        await expect.poll(async () => (await doc(page)).edges).toEqual(before.edges);
        // 付け替えずに離す（一度離してから元の所へ戻して離す）: 何も変えない・保存しない
        await clickEdge(page, 'd');
        const savesNow = await page.evaluate(() => (window as any).__testApi.saves.length);
        const hb = (await handleOf(page, 'to').boundingBox())!;
        const h0 = { x: hb.x + hb.width / 2, y: hb.y + hb.height / 2 }, away = await screenOf(page, { x: 360, y: 520 });
        await page.mouse.move(h0.x, h0.y);
        await page.mouse.down();
        await page.mouse.move(away.x, away.y, { steps: 6 });
        await page.mouse.move(h0.x, h0.y, { steps: 6 });
        await page.mouse.up();
        await page.waitForTimeout(400);
        expect((await doc(page)).edges).toEqual(before.edges);
        expect(await page.evaluate(() => (window as any).__testApi.saves.length)).toBe(savesNow);
    });

    test('CLL-AC-2: 青丸からのドラッグも、item の上でなく別の線の近くで離すとその線に付く（強調と丸 — 候補は出さない。1 回の undo）。Option を押していれば線には付かず今までどおり候補（2026-12-11 レビュー）', async ({ page }) => {
        await setupAt(page, canvasOf([shape('a', 100, 100, 160, 100)], [free('v', { x: 500, y: 60 }, { x: 500, y: 460 })], 3));
        const menu = page.locator('.canvas-connect-menu');
        await page.locator('.canvas-item[data-id="a"]').click();
        await dragElementTo(page, '.canvas-connect-handle--right', { x: 505, y: 200 }, async (p) => {
            await expect(target(p)).toHaveCount(1);
            await expect(dot(p)).not.toHaveAttribute('display', 'none');
            expect(Number(await dot(p).getAttribute('cx'))).toBeCloseTo(500, 6);
            expect(Number(await dot(p).getAttribute('cy'))).toBeCloseTo(200, 6);
            const te = await tempEnd(p);   // 仮の線も付く所まで
            expect(dist(te, { x: 500, y: 200 })).toBeLessThan(1e-6);
        });
        await expect(menu).toHaveCount(0);
        await expect.poll(async () => (await doc(page)).edges.length).toBe(2);
        const e1 = (await doc(page)).edges[1];
        expect(e1).toEqual({ id: expect.any(String), from: 'a', toPoint: { x: 500, y: 200 }, toOn: { edge: 'v', t: 0.35 } });
        expect(await selection(page)).toEqual({ items: [], edges: [e1.id] });
        await expect(target(page)).toHaveCount(0);
        await page.keyboard.press(`${MOD}+z`);
        await expect.poll(async () => (await doc(page)).edges.length).toBe(1);
        // Option を押したまま同じ所で離す: 線には付かない（強調も丸も無い）— 何も無い所と同じ候補
        await page.locator('.canvas-item[data-id="a"]').click();
        await page.keyboard.down('Alt');
        await dragElementTo(page, '.canvas-connect-handle--right', { x: 505, y: 200 }, async (p) => {
            await expect(target(p)).toHaveCount(0);
            await expect(dot(p)).toHaveAttribute('display', 'none');
        });
        await page.keyboard.up('Alt');
        await expect(menu).toBeVisible();
        await page.keyboard.press('Escape');
        expect((await doc(page)).edges).toHaveLength(1);
    });

    test('CLL-AC-4: 矢印キーで付いた線を動かしても何も変わらない（縦の線どうしの間のメッセージを →）ときは undo を積まず保存もしない。動いたら中身の点もすぐ今の位置（押し続けも — 保存を待たない）（2026-12-11 レビュー）', async ({ page }) => {
        await setupAt(page, canvasOf([shape('b', 700, 400, 100, 60)], [
            free('l1', { x: 100, y: 100 }, { x: 100, y: 600 }),
            free('l2', { x: 500, y: 100 }, { x: 500, y: 600 }),
            { id: 'm', fromPoint: { x: 0, y: 0 }, toPoint: { x: 0, y: 0 }, fromOn: { edge: 'l1', t: 0.2 }, toOn: { edge: 'l2', t: 0.2 } },
        ], 3));
        // 前の 1 歩: b を矢印で動かす
        await page.locator('.canvas-item[data-id="b"]').click();
        await page.keyboard.press('ArrowRight');
        await expect.poll(async () => (await itemOf(page, 'b')).x).toBe(710);
        await page.waitForTimeout(400);
        const saves0 = await page.evaluate(() => (window as any).__testApi.saves.length);
        // m だけを選んで → : 相手の線（縦）の向きの分は 0 — 何も変わらない（undo も保存も無い）
        await clickEdge(page, 'm');
        const m0 = await edgeOf(page, 'm');
        await page.keyboard.press('ArrowRight');
        await page.waitForTimeout(400);
        expect(await edgeOf(page, 'm')).toEqual(m0);
        expect(await page.evaluate(() => (window as any).__testApi.saves.length)).toBe(saves0);
        // undo は前の 1 歩（b の移動）を戻す
        await page.keyboard.press(`${MOD}+z`);
        await expect.poll(async () => (await itemOf(page, 'b')).x).toBe(700);
        expect(await edgeOf(page, 'm')).toEqual(m0);
        // ↓: 両端とも 10 滑る — 中身の点（fromPoint / toPoint）も押してすぐ今の位置（描く端と同じ）
        await clickEdge(page, 'm');
        await page.keyboard.press('ArrowDown');
        const sameAsDrawn = async () => {
            const e = await edgeOf(page, 'm');
            return [e.fromPoint, e.toPoint].map((p: P) => ({ x: Math.round(p.x * 1e6) / 1e6, y: Math.round(p.y * 1e6) / 1e6 }));
        };
        expect(await sameAsDrawn()).toEqual([{ x: 100, y: 210 }, { x: 500, y: 210 }]);
        // 押し続け（repeat）も同じ — 保存の前に中身の点が今の位置
        await page.keyboard.down('ArrowDown');
        await page.keyboard.down('ArrowDown');
        await page.keyboard.up('ArrowDown');
        expect(await sameAsDrawn()).toEqual([await endOf(page, 'm', 'from'), await endOf(page, 'm', 'to')]);
        expect((await sameAsDrawn())[0].y).toBeGreaterThan(210);
    });
});

test.describe('canvas の線の端に付けた線（spec 20261211-1925-canvas-line-bend-points D6 — spec 20261211-1333-canvas-line-to-line の問い (a)）', () => {
    test('CBP-AC-4: 線を引くモードで前の線の終点（画面で 8px のうち）から続けて引いた線は前の線の端に付き（t = 1・端の印）、前の線の終点を伸ばす・縮める・向きを変えても付いていく。途中に付けた線は動かなかった端からの距離のまま、縮められて端へ寄った線は伸ばしてもついていかない。1 回ずつの undo', async ({ page }) => {
        await setup(page, canvasOf([], [], 1));
        await page.evaluate(() => (window as any).FractalCanvas.setView({ x: 20, y: 20, scale: 1 }));
        await page.locator('.canvas-root').focus();
        await page.keyboard.press('l');
        await dragWorld(page, { x: 100, y: 100 }, { x: 400, y: 100 });
        await expect.poll(async () => (await doc(page)).edges.length).toBe(1);
        const A = (await doc(page)).edges[0].id;
        // 前の線の終点の 3px 横から続けて引く → 前の線の端に付く（端の所 — 丸めて t = 1・end: true）
        await dragWorld(page, { x: 403, y: 103 }, { x: 400, y: 300 });
        // 前の線の真ん中から引く → 途中に付く（印なし）
        await dragWorld(page, { x: 250, y: 104 }, { x: 250, y: 300 });
        await expect.poll(async () => (await doc(page)).edges.length).toBe(3);
        const [, B, C] = (await doc(page)).edges;
        expect(B).toMatchObject({ fromOn: { edge: A, t: 1, end: true }, fromPoint: { x: 400, y: 100 } });
        expect(C.fromOn).toEqual({ edge: A, t: 0.5 });
        await expect.poll(async () => (await saved(page))?.edges?.[1]?.fromOn?.end).toBe(true);   // ファイルにも端の印
        await page.keyboard.press('Escape');
        // 前の線の終点の丸を伸ばす: B は付いていく・C は始点からの距離のまま（真ん中には C が付いている — 付いていない所で A を選ぶ）
        const a150 = await screenOf(page, { x: 150, y: 100 });
        await page.mouse.click(a150.x, a150.y);
        expect(await selection(page)).toEqual({ items: [], edges: [A] });
        await dragElementTo(page, '.canvas-edge-handle[data-end="to"]', { x: 600, y: 100 });
        await expect.poll(async () => (await edgeOf(page, A)).toPoint).toEqual({ x: 600, y: 100 });
        expect((await edgeOf(page, B.id)).fromPoint).toEqual({ x: 600, y: 100 });
        expect((await edgeOf(page, C.id)).fromPoint).toEqual({ x: 250, y: 100 });
        // 向きを変える（斜め下へ）: B は付いていく
        await dragElementTo(page, '.canvas-edge-handle[data-end="to"]', { x: 500, y: 400 });
        await expect.poll(async () => (await edgeOf(page, B.id)).fromPoint).toEqual({ x: 500, y: 400 });
        // 1 回の undo で前の形（B も前の所）
        await page.keyboard.press(`${MOD}+z`);
        await expect.poll(async () => (await edgeOf(page, A)).toPoint).toEqual({ x: 600, y: 100 });
        expect((await edgeOf(page, B.id)).fromPoint).toEqual({ x: 600, y: 100 });
        // 縮める（C の所より短く）: C は動いた端へ寄る（印は付かない）・B は付いていく
        await dragElementTo(page, '.canvas-edge-handle[data-end="to"]', { x: 200, y: 100 });
        await expect.poll(async () => (await edgeOf(page, A)).toPoint).toEqual({ x: 200, y: 100 });
        expect((await edgeOf(page, C.id)).fromOn).toEqual({ edge: A, t: 1 });
        expect((await edgeOf(page, C.id)).fromPoint).toEqual({ x: 200, y: 100 });
        expect((await edgeOf(page, B.id)).fromPoint).toEqual({ x: 200, y: 100 });
        // また伸ばす: B は付いていき、縮められて端へ寄った C はついていかない（途中に付けた扱いのまま）
        await dragElementTo(page, '.canvas-edge-handle[data-end="to"]', { x: 700, y: 100 });
        await expect.poll(async () => (await edgeOf(page, A)).toPoint).toEqual({ x: 700, y: 100 });
        expect((await edgeOf(page, B.id)).fromPoint).toEqual({ x: 700, y: 100 });
        expect((await edgeOf(page, C.id)).fromPoint).toEqual({ x: 200, y: 100 });
    });
});
