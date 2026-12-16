/**
 * canvas-shapes.spec.ts — キャンバスの図形の一覧と UML（spec 20261207-1142-canvas-shapes-uml D2〜D6 / SH-AC-2〜4）
 *
 * - SH-AC-2: 左の図形の一覧（分類ごと・検索欄）で探し、押すと画面の真ん中に・ドラッグで落とした所に置ける（1 回の undo）。つなぐ候補の
 *   「図形…」から一覧で選ぶと、候補の所に置いて元からつながる（1 回の undo）。浮くパネルの「形」は分類つきで全部の形（D6）
 * - SH-AC-3: クラスの 3 つの区画を別々に書ける（Enter / Esc / Tab・IME の変換中は終えない）— 小さなクラス図を画面で描く。生存線の長さを
 *   下の端で変えられ、メッセージの線は離した高さに付き、生存線を動かすと一緒に動く。実行中の箱が点線に吸い付く — シーケンス図を画面で描く
 * - SH-AC-4: 矢じりの形（三角・ひし形 2 種）を始点 / 終点に付けられる（浮くパネル・右クリック）。どの線の形でも
 * モデルの決まり（形・区画・version）は test/unit/canvas-model.spec.ts の SH-AC-1、rc.9 との互換は test/unit/canvas-compat-rc9.spec.ts の SH-AC-5。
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
const shapesState = (page: Page): Promise<{ open: boolean; picking: boolean }> => page.evaluate(() => (window as any).FractalCanvas.getShapesState());
const itemOf = async (page: Page, id: string) => (await doc(page)).items.find((i: any) => i.id === id) || null;
const edgeOf = async (page: Page, id: string) => (await doc(page)).edges.find((e: any) => e.id === id) || null;
const rootFocused = (page: Page) => page.evaluate(() => document.activeElement === document.querySelector('.canvas-root'));

const palette = (page: Page) => page.locator('.canvas-shapes');
const tile = (page: Page, shape: string) => palette(page).locator(`.canvas-shape-tile[data-shape="${shape}"]`);
const search = (page: Page) => palette(page).locator('.canvas-shapes-search');
const visibleTiles = (page: Page): Promise<string[]> => palette(page).locator('.canvas-shape-tile').evaluateAll(
    (bs) => bs.filter((b) => !(b as HTMLElement).hidden).map((b) => b.getAttribute('data-shape') || ''));
const panel = (page: Page) => page.locator('.canvas-float-panel');
const opBtn = (page: Page, op: string) => panel(page).locator(`.canvas-float-btn[data-float-op="${op}"]`);
const pop = (page: Page) => page.locator('.canvas-float-pop');
const edgeLine = (page: Page, id: string) => page.locator(`.canvas-edge[data-edge-id="${id}"] .canvas-edge-line`);
const connectMenu = (page: Page) => page.locator('.canvas-connect-menu');

/** world 座標の点の画面の位置（今の表示位置・倍率で — 一覧を開くと viewport は右へずれる） */
async function screenOf(page: Page, p: P) {
    const vp = (await page.locator('.canvas-viewport').boundingBox())!;
    const v = await page.evaluate(() => (window as any).FractalCanvas.getView());
    return { x: vp.x + v.x + p.x * v.scale, y: vp.y + v.y + p.y * v.scale };
}

/** 画面の真ん中の world 座標（表示位置 0,0・倍率 1 — viewport の大きさの半分） */
async function viewCenter(page: Page) {
    const vp = (await page.locator('.canvas-viewport').boundingBox())!;
    return { x: vp.width / 2, y: vp.height / 2 };
}

/** world の from から to へマウスでドラッグする（押す・動かす・離す） */
async function dragWorld(page: Page, from: P, to: P) {
    const a = await screenOf(page, from), b = await screenOf(page, to);
    await page.mouse.move(a.x, a.y);
    await page.mouse.down();
    await page.mouse.move(b.x, b.y, { steps: 8 });
    await page.mouse.up();
}

/** 要素の真ん中から画面の点 to（client）へドラッグする */
async function dragElementToScreen(page: Page, sel: ReturnType<Page['locator']>, to: P) {
    await sel.scrollIntoViewIfNeeded();   // 一覧の下の方の見本は一覧をスクロールして出す
    const hb = (await sel.boundingBox())!;
    await page.mouse.move(hb.x + hb.width / 2, hb.y + hb.height / 2);
    await page.mouse.down();
    await page.mouse.move(to.x, to.y, { steps: 10 });
    await page.mouse.up();
}

/** 図形の一覧の見本を world の点 to へドラッグして落とす */
async function dropShape(page: Page, shape: string, to: P) {
    await dragElementToScreen(page, tile(page, shape), await screenOf(page, to));
}

/** 線の真ん中（正典 CanvasRender.edgeMidpoint）をクリックする */
async function clickEdge(page: Page, id: string, button: 'left' | 'right' = 'left') {
    const mid = await page.evaluate((eid) => {
        const w = window as any;
        const d = w.FractalCanvas.getDoc();
        return w.CanvasRender.edgeMidpoint(d, d.edges.find((e: any) => e.id === eid));
    }, id);
    const s = await screenOf(page, mid);
    await page.mouse.click(s.x, s.y, { button });
}

/** 描いている線の形（正典 CanvasRender.edgeGeometries — 本物の描画と同じ） */
const geoOf = (page: Page, id: string) => page.evaluate((eid) => {
    const w = window as any;
    return w.CanvasRender.edgeGeometries(w.FractalCanvas.getDoc())[eid] || null;
}, id);

/** 最後に足した item / 線（doc の並びの最後） */
const lastItem = async (page: Page) => { const d = await doc(page); return d.items[d.items.length - 1]; };
const lastEdge = async (page: Page) => { const d = await doc(page); return d.edges[d.edges.length - 1]; };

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

/** 変換中（IME）の keydown を focus のある所へ送る */
async function composingKey(page: Page, key: string) {
    await page.evaluate((k) => {
        const ev = new KeyboardEvent('keydown', { key: k, isComposing: true, keyCode: 229, bubbles: true, cancelable: true } as any);
        document.activeElement!.dispatchEvent(ev);
    }, key);
}

const rect = (id: string, x: number, y: number, extra: Record<string, unknown> = {}) => ({ id, type: 'shape', x, y, w: 160, h: 100, text: id.toUpperCase(), color: 'blue', shape: 'rect', ...extra });
const canvasOf = (items: any[], edges: any[] = [], version = 1) => ({ version, id: 'c', title: '', items, edges });
/** 生存線（x から 120 × 340・y 60 — 点線の x は x + 60） */
const lifeline = (id: string, x: number, extra: Record<string, unknown> = {}) => ({ id, type: 'shape', x, y: 60, w: 120, h: 340, text: id.toUpperCase(), color: 'blue', shape: 'uml-lifeline', ...extra });
/** 実行中の箱（16 × 100） */
const activation = (id: string, x: number, y: number, extra: Record<string, unknown> = {}) => ({ id, type: 'shape', x, y, w: 16, h: 100, text: '', color: 'blue', shape: 'uml-activation', ...extra });
/** 生存線 id に付いている実行中の箱（正典 CanvasModel.lifelineActivationIds） */
const attachedTo = (page: Page, id: string): Promise<string[]> => page.evaluate((lid) => {
    const w = window as any;
    return w.CanvasModel.lifelineActivationIds(w.FractalCanvas.getDoc(), lid);
}, id);
/** 描画を 2 フレーム待つ（ミニマップは requestAnimationFrame で描く） */
const settleFrames = (page: Page) => page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(null)))));
/** 画面の点の一番手前の要素の class（当たる所の確かめ） */
const classAt = (page: Page, p: P) => page.evaluate(({ x, y }) => {
    const el = document.elementFromPoint(x, y) as HTMLElement | null;
    return el ? String(el.getAttribute('class') || '') : '';
}, p);

test.describe('canvas の図形の一覧と UML（spec 20261207-1142-canvas-shapes-uml）', () => {
    test('SH-AC-2: ツールバーの「図形」は一番左（開く一覧の真上 — 2026-12-13 ユーザー依頼）', async ({ page }) => {
        await setup(page, canvasOf([]));
        const actions = await page.locator('.canvas-toolbar .canvas-tool-btn').evaluateAll((bs) => bs.map((b) => b.getAttribute('data-canvas-action')));
        expect(actions[0]).toBe('shapes');
        expect(actions.slice(1, 3)).toEqual(['add-sticky', 'add-text']);
    });

    test('SH-AC-2: ツールバーの「図形」で左の一覧が開き（分類ごとに 28 の形）、検索で絞れる。見本を押すと画面の真ん中に・ドラッグで落とした所に置き（1 回の undo）、置けない所で離したら置かない。キーボードでも探して置ける', async ({ page }) => {
        await setup(page, canvasOf([]));
        await recordWindowKeys(page);
        const tb = page.locator('[data-canvas-action="shapes"]');
        await expect(tb).toHaveAttribute('aria-label', '図形');
        await expect(tb).toHaveAttribute('aria-pressed', 'false');
        await expect(palette(page)).toBeHidden();
        await tb.click();
        await expect(palette(page)).toBeVisible();
        await expect(tb).toHaveAttribute('aria-pressed', 'true');
        await expect(palette(page).locator('.canvas-shapes-group-title')).toHaveText(['基本', 'フローチャート', 'UML']);
        await expect(palette(page).locator('.canvas-shape-tile')).toHaveCount(28);
        const all = await visibleTiles(page);
        expect(all).toEqual(await page.evaluate(() => (window as any).CanvasModel.SHAPES));
        // 名前（本物の ja の表）は aria-label・tooltip・見本の下の文字
        for (const [s, name] of [['rect', '四角'], ['flow-decision', '判断'], ['uml-class', 'クラス'], ['uml-lifeline', '生存線'], ['uml-activation', '実行中の箱'], ['uml-fork', '同期バー']]) {
            await expect(tile(page, s)).toHaveAttribute('aria-label', name);
            await expect(tile(page, s)).toHaveAttribute('title', name);
            await expect(tile(page, s).locator('.canvas-shape-tile-label')).toHaveText(name);
        }
        await expect(search(page)).toHaveAttribute('placeholder', '図形を探す');

        // 検索: 名前・分類・英語の名前で絞る（当たらない分類は隠す・何も無ければ知らせる）
        await search(page).fill('クラス');
        await expect.poll(() => visibleTiles(page)).toEqual(['uml-class']);
        await expect(palette(page).locator('.canvas-shapes-group:not([hidden]) .canvas-shapes-group-title')).toHaveText(['UML']);
        await search(page).fill('class');
        await expect.poll(() => visibleTiles(page)).toEqual(['uml-class']);
        await search(page).fill('フローチャート');
        await expect.poll(() => visibleTiles(page)).toEqual(['flow-process', 'flow-decision', 'flow-terminator', 'flow-data', 'flow-document', 'flow-database']);
        await search(page).fill('UML 生存');
        await expect.poll(() => visibleTiles(page)).toEqual(['uml-lifeline']);
        await search(page).fill('zzz');
        await expect.poll(() => visibleTiles(page)).toEqual([]);
        await expect(palette(page).locator('.canvas-shapes-empty')).toBeVisible();
        await expect(palette(page).locator('.canvas-shapes-empty')).toHaveText('当てはまる図形はありません');
        await search(page).fill('');
        await expect.poll(() => visibleTiles(page)).toEqual(all);
        // 検索欄の文字は canvas にも外にも流さない（l・Delete は線のモード・削除にしない）
        expect((await winKeys(page)).filter((k) => !['Meta+a', 'Control+a', 'Backspace', 'Delete'].includes(k))).toEqual([]);

        // 押す: 画面の真ん中に既定の大きさで置いて選ぶ（クラスは 3 つの区画・version 3）。focus は canvas のまま
        await page.locator('.canvas-root').focus();
        const c = await viewCenter(page);
        await tile(page, 'uml-class').click();
        await expect.poll(async () => (await saved(page))?.items?.length).toBe(1);
        let s = await saved(page);
        expect(s.version).toBe(3);
        expect(s.items[0]).toMatchObject({ type: 'shape', shape: 'uml-class', w: 200, h: 150, x: Math.round(c.x - 100), y: Math.round(c.y - 75), text: '', sections: ['', '', ''] });
        expect(await selection(page)).toEqual({ items: [s.items[0].id], edges: [] });
        expect(await rootFocused(page)).toBe(true);
        await expect(page.locator(`.canvas-item[data-id="${s.items[0].id}"]`)).toHaveAttribute('data-shape', 'uml-class');
        await expect(page.locator(`.canvas-item[data-id="${s.items[0].id}"] .canvas-class-section`)).toHaveCount(3);
        // 1 回の undo で消える
        await page.keyboard.press(`${MOD}+z`);
        await expect.poll(async () => (await doc(page)).items.length).toBe(0);

        // ドラッグ: 落とした所が真ん中（生存線は 120 × 340）
        await dropShape(page, 'uml-lifeline', { x: 600, y: 230 });
        await expect.poll(async () => (await doc(page)).items.length).toBe(1);
        const ll = await lastItem(page);
        expect(ll).toMatchObject({ shape: 'uml-lifeline', x: 540, y: 60, w: 120, h: 340 });
        expect(await selection(page)).toEqual({ items: [ll.id], edges: [] });
        // ドラッグしている間は置く大きさの見本が付いていく。置けない所（ツールバーの上・一覧の上）で離したら置かない
        const tbBox = (await tb.boundingBox())!;
        const hb = (await tile(page, 'triangle').boundingBox())!;
        await page.mouse.move(hb.x + hb.width / 2, hb.y + hb.height / 2);
        await page.mouse.down();
        const mid = await screenOf(page, { x: 300, y: 300 });
        await page.mouse.move(mid.x, mid.y, { steps: 6 });
        await expect(page.locator('.canvas-shape-ghost')).toBeVisible();
        const gb = (await page.locator('.canvas-shape-ghost').boundingBox())!;
        expect([Math.round(gb.width), Math.round(gb.height)]).toEqual([140, 120]);
        await page.mouse.move(tbBox.x + tbBox.width / 2, tbBox.y + tbBox.height / 2, { steps: 6 });
        await expect(page.locator('.canvas-shape-ghost')).toBeHidden();
        await page.mouse.up();
        await expect(page.locator('.canvas-shape-ghost')).toHaveCount(0);
        await dragElementToScreen(page, tile(page, 'triangle'), { x: hb.x + hb.width / 2, y: hb.y + 120 });
        // ドラッグの途中の Esc: 置かずにやめる（canvas の上で離しても置かない・見本も消える）
        await page.mouse.move(hb.x + hb.width / 2, hb.y + hb.height / 2);
        await page.mouse.down();
        await page.mouse.move(mid.x, mid.y, { steps: 6 });
        await expect(page.locator('.canvas-shape-ghost')).toBeVisible();
        await page.keyboard.press('Escape');
        await expect(page.locator('.canvas-shape-ghost')).toHaveCount(0);
        await page.mouse.up();
        await page.waitForTimeout(400);
        expect((await doc(page)).items).toHaveLength(1);

        // キーボード: 検索欄で文字を打って絞り、↓ で見本へ、→ で隣へ、Enter で置く（置いたら canvas へ — 続けて矢印で動かせる）。
        // IME の変換を確定する Enter・取り消す Esc では置かない・やめない（L-20261202-ime-composition-ends-edit）
        await search(page).focus();
        await page.keyboard.type('アクター');
        await composingKey(page, 'Enter');
        await composingKey(page, 'Escape');
        await expect(search(page)).toBeFocused();
        await page.waitForTimeout(400);
        expect((await doc(page)).items).toHaveLength(1);
        await expect.poll(() => visibleTiles(page)).toEqual(['uml-actor']);
        await page.keyboard.press('ArrowDown');
        await expect(tile(page, 'uml-actor')).toBeFocused();
        await page.keyboard.press('Enter');
        await expect.poll(async () => (await doc(page)).items.length).toBe(2);
        const actor = await lastItem(page);
        expect(actor).toMatchObject({ shape: 'uml-actor', w: 72, h: 120 });
        expect(await rootFocused(page)).toBe(true);
        await page.keyboard.press('ArrowRight');
        await expect.poll(async () => (await itemOf(page, actor.id)).x).toBe(actor.x + 10);
        // 見本の間の矢印キー（3 列）・↑ で検索欄・Esc で canvas へ
        await search(page).fill('');
        await tile(page, 'rect').focus();
        await page.keyboard.press('ArrowRight');
        await expect(tile(page, 'rounded')).toBeFocused();
        await page.keyboard.press('ArrowDown');
        await expect(tile(page, 'triangle')).toBeFocused();
        await page.keyboard.press('ArrowUp');
        await page.keyboard.press('ArrowUp');
        await expect(search(page)).toBeFocused();
        await page.keyboard.press('Escape');
        expect(await rootFocused(page)).toBe(true);
        // 検索欄の Enter は当たった最初の形を選ぶだけ（置かない — 2026-12-11 ユーザー指摘）。選んだ見本の上の Enter で置く
        const before = (await doc(page)).items.length;
        await search(page).fill('六角');
        await search(page).press('Enter');
        await expect(tile(page, 'hexagon')).toBeFocused();
        expect((await doc(page)).items.length).toBe(before);
        await page.keyboard.press('Enter');
        await expect.poll(async () => (await lastItem(page)).shape).toBe('hexagon');
        // 一覧の × で閉じる（ツールバーの「図形」も戻る）
        await palette(page).locator('[data-shapes-action="close"]').click();
        await expect(palette(page)).toBeHidden();
        await expect(tb).toHaveAttribute('aria-pressed', 'false');
    });

    test('SH-AC-2（2026-12-16 ユーザー依頼）: ツールバーの付箋・テキスト・四角・丸・ひし形・フレームも、図形の見本と同じくドラッグで落とした所を真ん中にして置く（見本の枠・1 回の undo）。付箋・テキストはそのまま文字の入力。置けない所で離す・Esc では置かない。押しただけは今までどおり画面の真ん中', async ({ page }) => {
        await setup(page, { version: 1, id: 'c', title: '', items: [], edges: [] });
        const tool = (sel: string) => page.locator(`.canvas-toolbar ${sel}`);
        const cases: Array<[string, any, P]> = [
            ['[data-canvas-action="add-sticky"]', { type: 'sticky', color: 'yellow', w: 160, h: 120 }, { x: 300, y: 240 }],
            ['[data-canvas-action="add-text"]', { type: 'text', w: 200, h: 40 }, { x: 500, y: 300 }],
            ['[data-canvas-action="add-shape"][data-shape="rect"]', { type: 'shape', shape: 'rect', color: 'blue', w: 160, h: 100 }, { x: 420, y: 360 }],
            ['[data-canvas-action="add-shape"][data-shape="ellipse"]', { type: 'shape', shape: 'ellipse', w: 160, h: 100 }, { x: 640, y: 260 }],
            ['[data-canvas-action="add-shape"][data-shape="diamond"]', { type: 'shape', shape: 'diamond', w: 160, h: 100 }, { x: 360, y: 420 }],
            ['[data-canvas-action="add-frame"]', { type: 'frame', text: 'フレーム', w: 480, h: 320 }, { x: 600, y: 400 }],
        ];
        for (const [sel, want, at] of cases) {
            const to = await screenOf(page, at);
            const hb = (await tool(sel).boundingBox())!;
            await page.mouse.move(hb.x + hb.width / 2, hb.y + hb.height / 2);
            await page.mouse.down();
            await page.mouse.move(to.x, to.y, { steps: 8 });
            // 見本の枠（置くものの大きさ — 倍率 1）
            await expect(page.locator('.canvas-shape-ghost'), sel).toBeVisible();
            const gb = (await page.locator('.canvas-shape-ghost').boundingBox())!;
            expect(Math.round(gb.width), sel).toBe(want.w);
            expect(Math.round(gb.height), sel).toBe(want.h);
            await page.mouse.up();
            await expect(page.locator('.canvas-shape-ghost')).toHaveCount(0);
            const items = (await doc(page)).items;
            expect(items, sel).toHaveLength(1);
            expect(items[0], sel).toMatchObject(want);
            expect({ x: items[0].x + items[0].w / 2, y: items[0].y + items[0].h / 2 }, sel).toEqual(at);
            expect(await selection(page), sel).toEqual({ items: [items[0].id], edges: [] });
            if (want.type === 'sticky' || want.type === 'text') {
                await expect(page.locator('.canvas-item--editing .canvas-item-text'), sel).toBeFocused();
                await page.keyboard.press('Escape');
            } else {
                await expect(page.locator('.canvas-item--editing'), sel).toHaveCount(0);
                expect(await rootFocused(page), sel).toBe(true);
            }
            await page.keyboard.press(`${MOD}+z`);   // 置いたのは 1 回の undo
            await expect.poll(async () => (await doc(page)).items.length, sel).toBe(0);
        }
        // 置けない所（ツールバーの上）で離したら置かない・ボタンの上で離しても click で置かない
        const sb = (await tool('[data-canvas-action="add-sticky"]').boundingBox())!;
        const mid = await screenOf(page, { x: 400, y: 300 });
        await page.mouse.move(sb.x + sb.width / 2, sb.y + sb.height / 2);
        await page.mouse.down();
        await page.mouse.move(mid.x, mid.y, { steps: 6 });
        await expect(page.locator('.canvas-shape-ghost')).toBeVisible();
        await page.mouse.move(sb.x + sb.width / 2, sb.y + sb.height / 2, { steps: 6 });
        await expect(page.locator('.canvas-shape-ghost')).toBeHidden();
        await page.mouse.up();
        await expect(page.locator('.canvas-shape-ghost')).toHaveCount(0);
        expect((await doc(page)).items).toEqual([]);
        // Esc でやめる（離しても置かない）
        await page.mouse.move(sb.x + sb.width / 2, sb.y + sb.height / 2);
        await page.mouse.down();
        await page.mouse.move(mid.x, mid.y, { steps: 6 });
        await expect(page.locator('.canvas-shape-ghost')).toBeVisible();
        await page.keyboard.press('Escape');
        await expect(page.locator('.canvas-shape-ghost')).toHaveCount(0);
        await page.mouse.up();
        expect((await doc(page)).items).toEqual([]);
        // 押しただけは今までどおり画面の真ん中に置く
        await tool('[data-canvas-action="add-frame"]').click();
        const c = await viewCenter(page);
        const placed = (await doc(page)).items;
        expect(placed).toHaveLength(1);
        expect(placed[0]).toMatchObject({ type: 'frame' });
        expect(Math.abs(placed[0].x + placed[0].w / 2 - c.x)).toBeLessThanOrEqual(1);
        expect(Math.abs(placed[0].y + placed[0].h / 2 - c.y)).toBeLessThanOrEqual(1);
    });

    test('SH-AC-2: つなぐ候補の「図形…」で一覧が「つなぐ図形を選ぶ」になり、選んだ形をその所に置いて元からつなぐ（1 回の undo）。Cmd+矢印の候補・ドラッグで落とした所でも。Esc・一覧の外を押すと何もしない', async ({ page }) => {
        await setup(page, canvasOf([{ id: 'a', type: 'sticky', x: 100, y: 100, w: 160, h: 120, text: 'A', color: 'yellow' }]));
        const temp = page.locator('.canvas-edge-temp');
        // 青丸を何も無い所で離す → 候補に「図形…」（四角・丸・ひし形の後）
        await page.locator('.canvas-item[data-id="a"]').click();
        await dragElementToScreen(page, page.locator('.canvas-connect-handle--right'), await screenOf(page, { x: 560, y: 320 }));
        await expect(connectMenu(page)).toBeVisible();
        await expect(connectMenu(page).locator('[role="menuitem"]').nth(5)).toHaveText('図形…');
        await connectMenu(page).locator('[data-connect-kind="shapes"]').click();
        await expect(connectMenu(page)).toHaveCount(0);
        await expect(palette(page)).toBeVisible();
        await expect(palette(page).locator('.canvas-shapes-pick')).toHaveText('つなぐ図形を選んでください（Esc でやめる）');
        expect(await shapesState(page)).toEqual({ open: true, picking: true });
        await expect(search(page)).toBeFocused();
        expect(await temp.getAttribute('d')).toMatch(/^M/);
        await expect(panel(page)).toBeHidden();   // 選んでいる間は浮くパネルを隠す
        // 文字で絞って Enter（最初の見本を選ぶだけ — 2026-12-11 ユーザー指摘）→ もう一度 Enter: 離した所が真ん中・a から線。
        // 選ぶ形のために開いた一覧は閉じる
        await page.keyboard.type('ユースケース');
        await page.keyboard.press('Enter');
        await expect(tile(page, 'uml-usecase')).toBeFocused();
        expect((await doc(page)).items.length).toBe(1);
        await page.keyboard.press('Enter');
        await expect.poll(async () => (await doc(page)).items.length).toBe(2);
        let d = await doc(page);
        const uc = d.items[1];
        expect(uc).toMatchObject({ type: 'shape', shape: 'uml-usecase', w: 180, h: 90, x: 560 - 90, y: 320 - 45 });
        expect(d.edges).toEqual([{ id: expect.any(String), from: 'a', to: uc.id }]);
        expect(await selection(page)).toEqual({ items: [uc.id], edges: [] });
        expect(await shapesState(page)).toEqual({ open: false, picking: false });
        expect(await temp.getAttribute('d')).toBe('');
        expect(await rootFocused(page)).toBe(true);
        // 1 回の undo で、置いた図形と線の両方が消える
        await page.keyboard.press(`${MOD}+z`);
        await expect.poll(async () => { const x = await doc(page); return [x.items.length, x.edges.length]; }).toEqual([1, 0]);

        // Cmd+矢印の候補（その向きに 60px あけて置く）→「図形…」→ 見本を押す
        await page.locator('.canvas-item[data-id="a"]').click();
        await page.keyboard.press(`${MOD}+ArrowRight`);
        await expect(connectMenu(page).locator('[data-connect-kind="shapes"]')).toHaveText('図形…');
        await connectMenu(page).locator('[data-connect-kind="shapes"]').click();
        await tile(page, 'uml-actor').click();
        await expect.poll(async () => (await doc(page)).items.length).toBe(2);
        d = await doc(page);
        expect(d.items[1]).toMatchObject({ shape: 'uml-actor', x: 100 + 160 + 60, y: 100, w: 72, h: 120 });
        expect(d.edges.map((e: any) => [e.from, e.to])).toEqual([['a', d.items[1].id]]);
        await page.keyboard.press(`${MOD}+z`);
        await expect.poll(async () => (await doc(page)).items.length).toBe(1);

        // Esc: 何も置かずにやめる（一覧は閉じ、仮の線も消える）
        await page.locator('.canvas-item[data-id="a"]').click();
        await page.keyboard.press(`${MOD}+ArrowDown`);
        await connectMenu(page).locator('[data-connect-kind="shapes"]').click();
        await expect(search(page)).toBeFocused();
        await page.keyboard.press('Escape');
        expect(await shapesState(page)).toEqual({ open: false, picking: false });
        expect(await temp.getAttribute('d')).toBe('');
        expect(await rootFocused(page)).toBe(true);
        // 一覧の外を押す: 何も置かずにやめる
        await page.keyboard.press(`${MOD}+ArrowDown`);
        await connectMenu(page).locator('[data-connect-kind="shapes"]').click();
        expect((await shapesState(page)).picking).toBe(true);
        const empty = await screenOf(page, { x: 700, y: 500 });
        await page.mouse.click(empty.x, empty.y);
        expect(await shapesState(page)).toEqual({ open: false, picking: false });
        await page.waitForTimeout(400);
        expect((await doc(page)).items).toHaveLength(1);

        // 一覧を開いたまま選ぶ（開いていた一覧は閉じない）: ドラッグで落とした所に置いてつなぐ
        await page.locator('[data-canvas-action="shapes"]').click();
        await page.locator('.canvas-item[data-id="a"]').click();
        await page.keyboard.press(`${MOD}+ArrowDown`);
        await connectMenu(page).locator('[data-connect-kind="shapes"]').click();
        await dropShape(page, 'uml-note', { x: 500, y: 520 });
        await expect.poll(async () => (await doc(page)).items.length).toBe(2);
        d = await doc(page);
        expect(d.items[1]).toMatchObject({ shape: 'uml-note', x: 500 - 80, y: 520 - 50, color: 'yellow' });
        expect(d.edges.map((e: any) => [e.from, e.to])).toEqual([['a', d.items[1].id]]);
        expect(await shapesState(page)).toEqual({ open: true, picking: false });
    });

    test('SH-AC-2: 浮くパネルの「形」は分類つきで全部の形を出し（今の形が押した状態）、選ぶと形が変わる（1 回の undo）。生存線にすると長さは範囲に、クラスにすると区画ができる', async ({ page }) => {
        await setup(page, canvasOf([rect('p', 200, 200, { h: 60 })]));
        await page.locator('.canvas-item[data-id="p"]').click();
        await expect(opBtn(page, 'shape')).toHaveAttribute('aria-label', '形');
        await opBtn(page, 'shape').click();
        await expect(pop(page)).toBeVisible();
        await expect(pop(page).locator('.canvas-float-pop-header')).toHaveText(['基本', 'フローチャート', 'UML']);
        const opts = pop(page).locator('.canvas-float-option');
        await expect(opts).toHaveCount(28);
        expect(await opts.evaluateAll((bs) => bs.map((b) => b.getAttribute('data-float-value')))).toEqual(await page.evaluate(() => (window as any).CanvasModel.SHAPES));
        await expect(pop(page).locator('[data-float-value="rect"]')).toHaveAttribute('aria-pressed', 'true');
        await expect(pop(page).locator('[data-float-value="uml-lifeline"]')).toHaveAttribute('aria-label', '生存線');
        await pop(page).locator('[data-float-value="uml-lifeline"]').click();
        await expect.poll(async () => (await itemOf(page, 'p')).shape).toBe('uml-lifeline');
        expect((await itemOf(page, 'p')).h).toBe(80);   // 点線は 40px から（名前の箱 40 + 40）
        await expect(page.locator('.canvas-item[data-id="p"] .canvas-shape-path--dash')).toHaveCount(1);
        await opBtn(page, 'shape').click();
        await pop(page).locator('[data-float-value="uml-class"]').click();
        await expect.poll(async () => (await itemOf(page, 'p')).sections).toEqual(['P', '', '']);
        await expect(opBtn(page, 'shape').locator('svg')).toHaveAttribute('data-shape', 'uml-class');
        await expect.poll(async () => (await saved(page))?.version).toBe(3);
        // 1 回ずつの undo で戻る
        await page.keyboard.press(`${MOD}+z`);
        await expect.poll(async () => (await itemOf(page, 'p')).shape).toBe('uml-lifeline');
        await page.keyboard.press(`${MOD}+z`);
        await expect.poll(async () => { const it = await itemOf(page, 'p'); return [it.shape, it.h]; }).toEqual(['rect', 60]);
    });

    test('SH-AC-3: 小さなクラス図を画面で描く — 一覧から置いたクラスの名前・属性・操作の区画を別々に書け（ダブルクリック・Enter・Tab で次の区画・Cmd+Enter / Esc で決める・区画ごとに 1 回の undo。IME の変換中の Enter / Tab では終えない）、汎化と集約の線を引ける', async ({ page }) => {
        await setup(page, canvasOf([]));
        await recordWindowKeys(page);
        await page.locator('[data-canvas-action="shapes"]').click();
        await dropShape(page, 'uml-class', { x: 420, y: 130 });
        await dropShape(page, 'uml-class', { x: 220, y: 430 });
        await dropShape(page, 'uml-class', { x: 820, y: 130 });
        await expect.poll(async () => (await doc(page)).items.length).toBe(3);
        const [animal, dog, owner] = (await doc(page)).items;
        const sec = (id: string, i: number) => page.locator(`.canvas-item[data-id="${id}"] .canvas-class-section[data-section="${i}"]`);
        await expect(sec(animal.id, 0)).toHaveAttribute('aria-label', 'クラス名');
        await expect(sec(animal.id, 1)).toHaveAttribute('aria-label', '属性');
        await expect(sec(animal.id, 2)).toHaveAttribute('aria-label', '操作');
        // 名前の区画をダブルクリック → 書く。Tab で属性へ（改行は Enter）・Tab で操作へ・Esc で決める
        await sec(animal.id, 0).dblclick();
        await expect(sec(animal.id, 0)).toBeFocused();
        await page.keyboard.type('Animal');
        await page.keyboard.press('Tab');
        await expect(sec(animal.id, 1)).toBeFocused();
        await page.keyboard.type('- name: string');
        await page.keyboard.press('Enter');
        await page.keyboard.type('- age: int');
        await page.keyboard.press('Tab');
        await expect(sec(animal.id, 2)).toBeFocused();
        await page.keyboard.type('+ speak()');
        await page.keyboard.press('Escape');
        await expect(page.locator('.canvas-item--editing')).toHaveCount(0);
        await expect.poll(async () => { const it = await itemOf(page, animal.id); return [it.text, it.sections]; })
            .toEqual(['Animal', ['Animal', '- name: string\n- age: int', '+ speak()']]);
        await expect(sec(animal.id, 1)).toHaveText('- name: string\n- age: int');
        expect(await selection(page)).toEqual({ items: [animal.id], edges: [] });
        // 区画ごとに 1 回の undo（操作 → 属性）・redo
        await page.keyboard.press(`${MOD}+z`);
        await expect.poll(async () => (await itemOf(page, animal.id)).sections).toEqual(['Animal', '- name: string\n- age: int', '']);
        await page.keyboard.press(`${MOD}+z`);
        await expect.poll(async () => (await itemOf(page, animal.id)).sections).toEqual(['Animal', '', '']);
        await page.keyboard.press(`${MOD}+Shift+z`);
        await page.keyboard.press(`${MOD}+Shift+z`);
        await expect.poll(async () => (await itemOf(page, animal.id)).sections).toEqual(['Animal', '- name: string\n- age: int', '+ speak()']);
        // Shift+Tab で前の区画へ。属性の区画のダブルクリックはその区画を書く
        await sec(animal.id, 2).dblclick();
        await page.keyboard.press('Shift+Tab');
        await expect(sec(animal.id, 1)).toBeFocused();
        await page.keyboard.press('Shift+Tab');
        await expect(sec(animal.id, 0)).toBeFocused();
        await page.keyboard.press('Escape');

        // Enter = 選んだクラスの名前を書く。IME の変換中の Enter・Tab では決めない・区画を移らない（L-20261202-ime-composition-ends-edit）
        await page.locator(`.canvas-item[data-id="${dog.id}"]`).click();
        await page.keyboard.press('Enter');
        await expect(sec(dog.id, 0)).toBeFocused();
        await page.keyboard.type('Dog');
        await composingKey(page, 'Enter');
        await composingKey(page, 'Tab');
        await expect(sec(dog.id, 0)).toBeFocused();
        await expect(page.locator('.canvas-item--editing')).toHaveCount(1);
        await page.keyboard.press(`${MOD}+Enter`);
        await expect.poll(async () => (await itemOf(page, dog.id)).text).toBe('Dog');
        await sec(dog.id, 1).dblclick();
        await page.keyboard.type('- breed: string');
        await page.keyboard.press(`${MOD}+Enter`);
        await expect.poll(async () => (await itemOf(page, dog.id)).sections).toEqual(['Dog', '- breed: string', '']);
        await page.locator(`.canvas-item[data-id="${owner.id}"]`).click();
        await page.keyboard.press('Enter');
        await page.keyboard.type('Owner');
        await page.keyboard.press('Escape');
        await expect.poll(async () => (await itemOf(page, owner.id)).text).toBe('Owner');

        // 線（L キー）: Dog → Animal に白抜きの三角（汎化）、Owner → Animal は始点に白抜きのひし形・終点の矢じりなし（集約）
        await page.keyboard.press('l');
        await dragWorld(page, { x: 220, y: 430 }, { x: 420, y: 150 });
        await expect.poll(async () => (await doc(page)).edges.length).toBe(1);
        const gen = await lastEdge(page);
        expect([gen.from, gen.to]).toEqual([dog.id, animal.id]);
        await opBtn(page, 'edge-end-arrow').click();
        await pop(page).locator('[data-float-value="triangle"]').click();
        await dragWorld(page, { x: 820, y: 130 }, { x: 440, y: 120 });
        await expect.poll(async () => (await doc(page)).edges.length).toBe(2);
        const agg = await lastEdge(page);
        expect([agg.from, agg.to]).toEqual([owner.id, animal.id]);
        await opBtn(page, 'edge-start-arrow').click();
        await pop(page).locator('[data-float-value="diamond"]').click();
        await opBtn(page, 'edge-end-arrow').click();
        await pop(page).locator('[data-float-value="none"]').click();
        await page.keyboard.press('Escape');   // 線を引くモードをやめる
        await expect.poll(async () => (await saved(page))?.edges?.map((e: any) => [e.fromEnd || null, e.toEnd || null]))
            .toEqual([[null, 'triangle'], ['diamond', 'none']]);
        await expect(edgeLine(page, gen.id)).toHaveAttribute('marker-end', 'url(#canvas-head-triangle)');
        await expect(edgeLine(page, agg.id)).toHaveAttribute('marker-start', 'url(#canvas-head-diamond)');
        expect(await edgeLine(page, agg.id).getAttribute('marker-end')).toBeNull();
        const s = await saved(page);
        expect(s.version).toBe(3);
        expect(s.items.map((it: any) => [it.shape, it.text])).toEqual([['uml-class', 'Animal'], ['uml-class', 'Dog'], ['uml-class', 'Owner']]);
        // 書いている文字・canvas が処理したキーは外へ流さない（Escape で選択を外す — canvas が止めない今までのキー — を除く）
        expect((await winKeys(page)).filter((k) => k !== 'Escape')).toEqual([]);
    });

    test('SH-AC-3: シーケンス図を画面で描く — 生存線 3 本の間にメッセージを 4 本（離した高さに付く・横の線）。下の端で長さを変えてもメッセージは同じ高さ（40〜20000px・1 回の undo）。実行中の箱は点線に吸い付き、生存線を動かすと箱とメッセージの端も一緒に動く', async ({ page }) => {
        await setup(page, canvasOf([]));
        await page.locator('[data-canvas-action="shapes"]').click();
        for (const cx of [250, 500, 750]) { await dropShape(page, 'uml-lifeline', { x: cx, y: 230 }); }
        await expect.poll(async () => (await doc(page)).items.length).toBe(3);
        const [A, B, C] = (await doc(page)).items;
        expect([A, B, C].map((l: any) => [l.x, l.y, l.w, l.h])).toEqual([[190, 60, 120, 340], [440, 60, 120, 340], [690, 60, 120, 340]]);
        await expect(page.locator(`.canvas-item[data-id="${B.id}"] .canvas-shape-path--dash`)).toHaveCount(1);
        // 名前（名前の箱の文字）
        await page.locator(`.canvas-item[data-id="${A.id}"] .canvas-shape-label`).click();
        await page.keyboard.press('Enter');
        await page.keyboard.type(':利用者');
        await page.keyboard.press('Escape');
        await expect.poll(async () => (await itemOf(page, A.id)).text).toBe(':利用者');

        // メッセージ 4 本（L キーで点線から点線へ — 離した高さに付く。中心の近くでも吸い付かない）
        await page.keyboard.press('l');
        const msgs: Array<[number, number, number]> = [[250, 500, 150], [500, 750, 200], [750, 500, 230], [500, 250, 300]];
        for (const [x1, x2, y] of msgs) { await dragWorld(page, { x: x1, y }, { x: x2, y }); }
        await page.keyboard.press('Escape');
        await expect.poll(async () => (await doc(page)).edges.length).toBe(4);
        const edges = (await doc(page)).edges;
        expect(edges.map((e: any) => [e.from, e.to])).toEqual([[A.id, B.id], [B.id, C.id], [C.id, B.id], [B.id, A.id]]);
        for (let i = 0; i < 4; i++) {
            const g = await geoOf(page, edges[i].id);
            expect([Math.round(g.x1), Math.round(g.y1), Math.round(g.x2), Math.round(g.y2)], `message ${i + 1}`).toEqual([msgs[i][0], msgs[i][2], msgs[i][1], msgs[i][2]]);
            expect(edges[i].fromAnchor.x).toBe(0.5);
        }
        await expect.poll(async () => (await saved(page))?.version).toBe(3);

        // 下の端の長さのハンドル（選んだ生存線 — 下の青丸の代わり）: 下へ 200px → 点線は 500px。メッセージは同じ高さ。1 回の undo
        await page.locator(`.canvas-item[data-id="${B.id}"] .canvas-shape-label`).click();
        const lh = page.locator('.canvas-lifeline-handle');
        await expect(lh).toHaveCount(1);
        await expect(page.locator('.canvas-connect-handle--bottom')).toHaveCount(0);
        await expect(lh).toHaveAttribute('title', '上下にドラッグで生存線の長さを変える');
        await dragElementToScreen(page, lh, await screenOf(page, { x: 500, y: 600 }));
        await expect.poll(async () => (await itemOf(page, B.id)).h).toBe(540);
        for (let i = 0; i < 4; i++) {
            const g = await geoOf(page, edges[i].id);
            expect([Math.round(g.y1), Math.round(g.y2)], `message ${i + 1}`).toEqual([msgs[i][2], msgs[i][2]]);
        }
        await page.keyboard.press(`${MOD}+z`);
        await expect.poll(async () => (await itemOf(page, B.id)).h).toBe(340);
        await page.keyboard.press(`${MOD}+Shift+z`);
        await expect.poll(async () => (await itemOf(page, B.id)).h).toBe(540);
        // 上へ縮めすぎても点線は 40px（はみ出したメッセージの端は下の端へ）。undo で戻す
        await page.locator(`.canvas-item[data-id="${B.id}"] .canvas-shape-label`).click();
        await dragElementToScreen(page, page.locator('.canvas-lifeline-handle'), await screenOf(page, { x: 500, y: 20 }));
        await expect.poll(async () => (await itemOf(page, B.id)).h).toBe(80);
        await page.keyboard.press(`${MOD}+z`);
        await expect.poll(async () => (await itemOf(page, B.id)).h).toBe(540);
        // 四隅の大きさの変更（右下を下へ 100px）でも、付いたメッセージは同じ高さ
        await page.locator(`.canvas-item[data-id="${C.id}"] .canvas-shape-label`).click();
        await dragElementToScreen(page, page.locator('.canvas-resize-handle--se'), await screenOf(page, { x: 810, y: 500 }));
        await expect.poll(async () => (await itemOf(page, C.id)).h).toBe(440);
        for (const i of [1, 2]) {
            const g = await geoOf(page, edges[i].id);
            expect([Math.round(g.y1), Math.round(g.y2)], `message ${i + 1}`).toEqual([msgs[i][2], msgs[i][2]]);
        }

        // 実行中の箱: 点線の近く（5px ずれ）に落とすと点線に吸い付く（真ん中が点線）
        await dropShape(page, 'uml-activation', { x: 505, y: 250 });
        await expect.poll(async () => (await doc(page)).items.length).toBe(4);
        const act = await lastItem(page);
        expect(act).toMatchObject({ shape: 'uml-activation', x: 492, y: 200, w: 16, h: 100 });
        // 動かして離しても点線から近ければ吸い付いたまま（縦は動く）。遠くへは吸い付かない
        await dragWorld(page, { x: 500, y: 250 }, { x: 512, y: 280 });
        await expect.poll(async () => { const it = await itemOf(page, act.id); return [it.x, it.y]; }).toEqual([492, 230]);

        // 生存線を動かす（名前の箱をドラッグ）: 実行中の箱も一緒に動き、メッセージの端は生存線の点線に付いたまま（高さもそのまま）。1 回の undo
        await dragWorld(page, { x: 500, y: 80 }, { x: 540, y: 80 });
        await expect.poll(async () => (await itemOf(page, B.id)).x).toBe(480);
        expect((await itemOf(page, act.id)).x).toBe(532);
        for (let i = 0; i < 4; i++) {
            const g = await geoOf(page, edges[i].id);
            const bx = (from: string) => (from === B.id ? 540 : null);
            expect(Math.round(g.y1), `message ${i + 1}`).toBe(msgs[i][2]);
            if (bx(edges[i].from) !== null) { expect(Math.round(g.x1)).toBe(540); }
            if (bx(edges[i].to) !== null) { expect(Math.round(g.x2)).toBe(540); }
        }
        await page.keyboard.press(`${MOD}+z`);
        await expect.poll(async () => [(await itemOf(page, B.id)).x, (await itemOf(page, act.id)).x]).toEqual([440, 492]);
        await page.keyboard.press(`${MOD}+Shift+z`);
        await expect.poll(async () => [(await itemOf(page, B.id)).x, (await itemOf(page, act.id)).x]).toEqual([480, 532]);
        // 矢印キーで生存線を動かしても箱が付いていく
        await page.locator(`.canvas-item[data-id="${B.id}"] .canvas-shape-label`).click();
        await page.keyboard.press('ArrowLeft');
        await expect.poll(async () => [(await itemOf(page, B.id)).x, (await itemOf(page, act.id)).x]).toEqual([470, 522]);
        // 実行中の箱を遠くへ動かすと吸い付かない（離れた箱は生存線と一緒に動かない）
        await dragWorld(page, { x: 530, y: 280 }, { x: 600, y: 280 });
        await expect.poll(async () => (await itemOf(page, act.id)).x).toBe(592);
        await page.locator(`.canvas-item[data-id="${B.id}"] .canvas-shape-label`).click();
        await page.keyboard.press('ArrowRight');
        await expect.poll(async () => (await itemOf(page, B.id)).x).toBe(480);
        expect((await itemOf(page, act.id)).x).toBe(592);

        // 青丸でつなぐ: 生存線 A の右の青丸から生存線 C の点線の上に落とすと、離した高さの横のメッセージになる
        await page.locator(`.canvas-item[data-id="${A.id}"] .canvas-shape-label`).click();
        await dragElementToScreen(page, page.locator('.canvas-connect-handle--right'), await screenOf(page, { x: 750, y: 350 }));
        await expect.poll(async () => (await doc(page)).edges.length).toBe(5);
        const m5 = await lastEdge(page);
        expect([m5.from, m5.to]).toEqual([A.id, C.id]);
        const g5 = await geoOf(page, m5.id);
        expect([Math.round(g5.x1), Math.round(g5.y1), Math.round(g5.x2), Math.round(g5.y2)]).toEqual([250, 350, 750, 350]);
        // 生存線の箱の中の何も無い所（点線から離れた所）は下のもの・範囲選択に通す
        const hit = await page.evaluate(({ x, y }) => {
            const el = document.elementFromPoint(x, y) as HTMLElement | null;
            return el ? (el.closest('.canvas-item') ? 'item' : el.className) : null;
        }, await screenOf(page, { x: 210, y: 300 }));
        expect(hit).not.toBe('item');
    });

    test('SH-AC-4: 矢じりの形（なし・矢印・白抜きの三角・白抜きのひし形・塗りのひし形）を浮くパネルと右クリックで始点 / 終点に付けられ（1 回ずつの undo）、どの線の形（直線・折れ線・曲線）・太さでも端の向きに描く', async ({ page }) => {
        await setup(page, canvasOf([rect('a', 60, 100), rect('b', 520, 300)], [{ id: 'e', from: 'a', to: 'b' }]));
        await clickEdge(page, 'e');
        // 浮くパネル: 終点の矢じりの選択肢（今の形 = 矢印が押した状態）→ 白抜きの三角
        await opBtn(page, 'edge-end-arrow').click();
        await expect(pop(page)).toBeVisible();
        expect(await pop(page).locator('.canvas-float-option').evaluateAll((bs) => bs.map((b) => b.getAttribute('aria-label'))))
            .toEqual(['なし', '矢印', '白抜きの三角（汎化）', '白抜きのひし形（集約）', '塗りのひし形（コンポジション）']);
        await expect(pop(page).locator('[data-float-value="arrow"]')).toHaveAttribute('aria-pressed', 'true');
        await pop(page).locator('[data-float-value="triangle"]').click();
        await expect.poll(async () => (await edgeOf(page, 'e')).toEnd).toBe('triangle');
        await expect(edgeLine(page, 'e')).toHaveAttribute('marker-end', 'url(#canvas-head-triangle)');
        await expect(opBtn(page, 'edge-end-arrow').locator('svg')).toHaveAttribute('data-head', 'triangle');
        await expect.poll(async () => (await saved(page))?.version).toBe(3);
        // 始点: 白抜きのひし形
        await opBtn(page, 'edge-start-arrow').click();
        await expect(pop(page).locator('[data-float-value="none"]')).toHaveAttribute('aria-pressed', 'true');
        await pop(page).locator('[data-float-value="diamond"]').click();
        await expect.poll(async () => (await edgeOf(page, 'e')).fromEnd).toBe('diamond');
        await expect(edgeLine(page, 'e')).toHaveAttribute('marker-start', 'url(#canvas-head-diamond)');
        // 右クリック: 「始点の矢じりの形…」→ 矢じりの形のメニュー（今の形にチェック）→ 塗りのひし形
        await clickEdge(page, 'e', 'right');
        const menu = page.locator('.canvas-context-menu[data-menu-kind="edge"]');
        await expect(menu.locator('[data-canvas-menu="edge-start-head"]')).toHaveText('始点の矢じりの形…');
        await expect(menu.locator('[data-canvas-menu="edge-end-head"]')).toHaveText('終点の矢じりの形…');
        await menu.locator('[data-canvas-menu="edge-start-head"]').click();
        const headMenu = page.locator('.canvas-context-menu[data-menu-kind="edge-head"]');
        await expect(headMenu).toBeVisible();
        await expect(headMenu.locator('.canvas-context-menu-header')).toHaveText(['始点の矢印']);
        await expect(headMenu.locator('[role="menuitemradio"]')).toHaveText(['なし', '矢印', '白抜きの三角（汎化）', '白抜きのひし形（集約）', '塗りのひし形（コンポジション）']);
        await expect(headMenu.locator('[data-canvas-menu="edge-head-diamond"]')).toHaveAttribute('aria-checked', 'true');
        await headMenu.locator('[data-canvas-menu="edge-head-diamond-filled"]').click();
        await expect.poll(async () => (await edgeOf(page, 'e')).fromEnd).toBe('diamond-filled');
        await expect(edgeLine(page, 'e')).toHaveAttribute('marker-start', 'url(#canvas-head-diamond-filled)');
        // キーボードでも（↓・Enter — 終点を「なし」に）。メニューが処理したキーは外へ流さない
        await recordWindowKeys(page);
        await clickEdge(page, 'e', 'right');
        await menu.locator('[data-canvas-menu="edge-end-head"]').click();
        await expect(headMenu.locator('[data-canvas-menu="edge-head-none"]')).toBeFocused();
        await page.keyboard.press('Enter');
        await expect.poll(async () => (await edgeOf(page, 'e')).toEnd).toBe('none');
        expect(await edgeLine(page, 'e').getAttribute('marker-end')).toBeNull();
        expect(await winKeys(page)).toEqual([]);
        await clickEdge(page, 'e', 'right');
        await menu.locator('[data-canvas-menu="edge-end-head"]').click();
        await headMenu.locator('[data-canvas-menu="edge-head-triangle"]').click();
        await expect.poll(async () => (await edgeOf(page, 'e')).toEnd).toBe('triangle');

        // どの線の形でも・太い線でも、矢じりはその形の端の向きの marker（orient = auto-start-reverse）
        for (const route of ['elbow', 'curve', 'straight']) {
            await clickEdge(page, 'e', 'right');
            await menu.locator(`[data-canvas-menu="edge-route-${route}"]`).click();
            await expect(page.locator('.canvas-edge[data-edge-id="e"]')).toHaveAttribute('data-route', route);
            await expect(edgeLine(page, 'e')).toHaveAttribute('marker-start', 'url(#canvas-head-diamond-filled)');
            await expect(edgeLine(page, 'e')).toHaveAttribute('marker-end', 'url(#canvas-head-triangle)');
        }
        await clickEdge(page, 'e', 'right');
        await menu.locator('[data-canvas-menu="edge-width-thick"]').click();
        await expect(edgeLine(page, 'e')).toHaveAttribute('marker-end', 'url(#canvas-head-triangle-thick)');
        await expect(edgeLine(page, 'e')).toHaveAttribute('marker-start', 'url(#canvas-head-diamond-filled-thick)');
        const markers = await page.evaluate(() => Array.from(document.querySelectorAll('.canvas-edges marker')).map((m) => [m.id, m.getAttribute('orient')]));
        for (const id of ['canvas-head-triangle', 'canvas-head-diamond', 'canvas-head-diamond-filled', 'canvas-head-triangle-thick', 'canvas-head-diamond-thin', 'canvas-arrow']) {
            expect(markers, id).toContainEqual([id, 'auto-start-reverse']);
        }
        // 白抜きは地の色で塗る（下の線が透けない）・塗りは線の色
        const fills = await page.evaluate(() => ['canvas-head-triangle', 'canvas-head-diamond-filled'].map((id) => getComputedStyle(document.querySelector(`#${id} path`)!).fill));
        expect(fills[0]).not.toBe(fills[1]);

        // 「始点の矢印」のチェック（右クリック・ヘッダー）は矢じりの有る / 無し: ひし形を持つ始点はチェック → 外すと「なし」→ もう一度で矢印
        await clickEdge(page, 'e', 'right');
        await expect(menu.locator('[data-canvas-menu="edge-start-arrow"]')).toHaveAttribute('aria-checked', 'true');
        await menu.locator('[data-canvas-menu="edge-start-arrow"]').click();
        await expect.poll(async () => (await edgeOf(page, 'e')).fromEnd).toBeUndefined();
        await page.locator('[data-canvas-action="edge-start-arrow"]').click();
        await expect.poll(async () => (await edgeOf(page, 'e')).fromEnd).toBe('arrow');
        // 1 回ずつの undo（矢印 → 外す → 太さ → 線の形 3 回 → 三角 → なし → 塗りのひし形 → ひし形 → 三角）
        await page.locator('.canvas-root').focus();
        const back: Array<[string | undefined, string | undefined]> = [
            [undefined, 'triangle'], ['diamond-filled', 'triangle'], ['diamond-filled', 'triangle'], ['diamond-filled', 'triangle'], ['diamond-filled', 'triangle'],
            ['diamond-filled', 'triangle'], ['diamond-filled', 'none'], ['diamond-filled', 'triangle'], ['diamond', 'triangle'], [undefined, 'triangle'], [undefined, undefined],
        ];
        for (const [f, t] of back) {
            await page.keyboard.press(`${MOD}+z`);
            await expect.poll(async () => { const e = await edgeOf(page, 'e'); return [e.fromEnd, e.toEnd]; }).toEqual([f, t]);
        }

        // 読み取り専用（新しい版の canvas）では選択肢を出さない
        await setup(page, { ...canvasOf([rect('a', 60, 100), rect('b', 520, 300)], [{ id: 'e', from: 'a', to: 'b', toEnd: 'triangle' }]), version: 99 });
        await expect(edgeLine(page, 'e')).toHaveAttribute('marker-end', 'url(#canvas-head-triangle)');
        await clickEdge(page, 'e');
        await expect(opBtn(page, 'edge-end-arrow')).toHaveCount(0);
        await clickEdge(page, 'e', 'right');
        await page.waitForTimeout(150);
        await expect(page.locator('.canvas-context-menu')).toHaveCount(0);
        await expect(page.locator('[data-canvas-action="shapes"]')).toBeDisabled();
    });

    // ── 実装のレビューの指摘（2026-12-08）──

    test('SH-AC-2: つなぐ候補の「図形…」で開いた一覧は、ツールバーの「図形」でも閉じる（選ぶ形もやめ、何も置かない）。前から開いていた一覧で選んでいるときも閉じる', async ({ page }) => {
        await setup(page, canvasOf([{ id: 'a', type: 'sticky', x: 100, y: 100, w: 160, h: 120, text: 'A', color: 'yellow' }]));
        const tb = page.locator('[data-canvas-action="shapes"]');
        const temp = page.locator('.canvas-edge-temp');
        const pickFromHandle = async () => {
            await page.locator('.canvas-item[data-id="a"]').click();
            await dragElementToScreen(page, page.locator('.canvas-connect-handle--right'), await screenOf(page, { x: 560, y: 320 }));
            await connectMenu(page).locator('[data-connect-kind="shapes"]').click();
            expect((await shapesState(page)).picking).toBe(true);
        };
        await pickFromHandle();
        expect(await shapesState(page)).toEqual({ open: true, picking: true });
        await tb.click();
        expect(await shapesState(page)).toEqual({ open: false, picking: false });
        await expect(palette(page)).toBeHidden();
        await expect(tb).toHaveAttribute('aria-pressed', 'false');
        expect(await temp.getAttribute('d')).toBe('');
        // 前から開いていた一覧
        await tb.click();
        expect(await shapesState(page)).toEqual({ open: true, picking: false });
        await pickFromHandle();
        await tb.click();
        expect(await shapesState(page)).toEqual({ open: false, picking: false });
        await page.waitForTimeout(300);
        expect((await doc(page)).items).toHaveLength(1);
    });

    test('SH-AC-2: つなぐ形を選んでいる間、Tab / Shift+Tab は一覧の中を回り（外へ出ない — 外の Esc が届かなくならない）、一覧の外（ツールバー・canvas の面）に focus があっても Esc でやめる。キーボードで × を押すと focus はツールバーの「図形」へ', async ({ page }) => {
        await setup(page, canvasOf([{ id: 'a', type: 'sticky', x: 100, y: 100, w: 160, h: 120, text: 'A', color: 'yellow' }]));
        await recordWindowKeys(page);
        const close = palette(page).locator('[data-shapes-action="close"]');
        const startPick = async () => {
            await page.locator('.canvas-item[data-id="a"]').click();
            await page.keyboard.press(`${MOD}+ArrowRight`);
            await connectMenu(page).locator('[data-connect-kind="shapes"]').click();
            await expect(search(page)).toBeFocused();
            expect(await shapesState(page)).toEqual({ open: true, picking: true });
        };
        await startPick();
        // Tab: 検索欄 → 見本 → × → 検索欄…（Shift+Tab は逆）
        await page.keyboard.press('Tab');
        await expect(tile(page, 'rect')).toBeFocused();
        await page.keyboard.press('Tab');
        await expect(close).toBeFocused();
        await page.keyboard.press('Tab');
        await expect(search(page)).toBeFocused();
        await page.keyboard.press('Shift+Tab');
        await expect(close).toBeFocused();
        await page.keyboard.press('Shift+Tab');
        await expect(tile(page, 'rect')).toBeFocused();
        expect(await shapesState(page)).toEqual({ open: true, picking: true });
        expect((await winKeys(page)).filter((k) => k.endsWith('Tab'))).toEqual([]);   // 回した Tab は外へ流さない
        // 一覧の外に focus（ツールバーのボタン）: Esc でやめる
        await page.locator('[data-canvas-action="zoom-in"]').focus();
        await page.keyboard.press('Escape');
        expect(await shapesState(page)).toEqual({ open: false, picking: false });
        expect(await page.locator('.canvas-edge-temp').getAttribute('d')).toBe('');
        // canvas の面に focus: Esc でやめる（選んでいる item は選んだまま）
        await startPick();
        await page.locator('.canvas-root').focus();
        await page.keyboard.press('Escape');
        expect(await shapesState(page)).toEqual({ open: false, picking: false });
        // × をキーボードで押す: 一覧を閉じて focus はツールバーの「図形」へ（隠れた × に残さない）
        await startPick();
        await page.keyboard.press('Shift+Tab');
        await expect(close).toBeFocused();
        await page.keyboard.press('Enter');
        expect(await shapesState(page)).toEqual({ open: false, picking: false });
        await expect(page.locator('[data-canvas-action="shapes"]')).toBeFocused();
        await page.waitForTimeout(300);
        expect((await doc(page)).items).toHaveLength(1);
    });

    test('SH-AC-2: 図形の一覧の開け閉め（ツールバー・×・つなぐ候補の「図形…」）で viewport の幅が変わると、ミニマップの「見えている範囲」の枠もすぐ描き直す', async ({ page }) => {
        await setup(page, canvasOf([rect('a', 100, 100), rect('b', 900, 450), { id: 'n', type: 'sticky', x: 500, y: 300, w: 160, h: 120, text: 'N', color: 'yellow' }]));
        const mini = () => page.evaluate(() => (document.querySelector('.canvas-minimap-canvas') as HTMLCanvasElement).toDataURL());
        /** 描き直しを強いた後のミニマップ（window の resize — 今の viewport の大きさで描く） */
        const fresh = async () => { await page.evaluate(() => window.dispatchEvent(new Event('resize'))); await settleFrames(page); return mini(); };
        await settleFrames(page);
        const closed = await mini();
        expect(await fresh()).toBe(closed);
        await page.locator('[data-canvas-action="shapes"]').click();
        await settleFrames(page);
        const opened = await mini();
        expect(opened).not.toBe(closed);
        expect(await fresh()).toBe(opened);
        await palette(page).locator('[data-shapes-action="close"]').click();
        await settleFrames(page);
        expect(await mini()).toBe(closed);
        // つなぐ候補の「図形…」で開く・Esc でやめて閉じる
        await page.locator('.canvas-item[data-id="n"]').click();
        await page.keyboard.press(`${MOD}+ArrowDown`);
        await connectMenu(page).locator('[data-connect-kind="shapes"]').click();
        await settleFrames(page);
        const picking = await mini();
        expect(picking).not.toBe(closed);
        expect(await fresh()).toBe(picking);
        await page.keyboard.press('Escape');
        await settleFrames(page);
        expect(await mini()).toBe(await fresh());
    });

    test('SH-AC-2: 図形の一覧の見本の ↑↓ は画面で上下の行のいちばん近い見本へ（分類ごとの 3 列の並びの境目でも・検索で絞っても列がずれない）', async ({ page }) => {
        await setup(page, canvasOf([]));
        await page.locator('[data-canvas-action="shapes"]').click();
        const press = async (from: string, key: string) => { await tile(page, from).focus(); await page.keyboard.press(key); };
        // 基本の最後の行は「吹き出し」だけ（1 列目）— フローチャートの「処理」（1 列目）の真上
        await press('flow-process', 'ArrowUp');
        await expect(tile(page, 'callout')).toBeFocused();
        await page.keyboard.press('ArrowDown');
        await expect(tile(page, 'flow-process')).toBeFocused();
        await press('cylinder', 'ArrowDown');   // 2 列目の真下は空き — 次の行のいちばん近い見本
        await expect(tile(page, 'callout')).toBeFocused();
        await press('flow-decision', 'ArrowUp');
        await expect(tile(page, 'callout')).toBeFocused();
        await press('uml-class', 'ArrowUp');
        await expect(tile(page, 'flow-data')).toBeFocused();
        await press('rounded', 'ArrowDown');
        await expect(tile(page, 'triangle')).toBeFocused();
        // 検索で絞る:「ス」= データベース（フローチャート）・クラス / インターフェース / ユースケース（UML）
        await search(page).fill('ス');
        await expect.poll(() => visibleTiles(page)).toEqual(['flow-database', 'uml-class', 'uml-interface', 'uml-usecase']);
        await press('flow-database', 'ArrowDown');
        await expect(tile(page, 'uml-class')).toBeFocused();
        await page.keyboard.press('ArrowRight');
        await expect(tile(page, 'uml-interface')).toBeFocused();
        await page.keyboard.press('ArrowUp');
        await expect(tile(page, 'flow-database')).toBeFocused();
        await page.keyboard.press('ArrowUp');
        await expect(search(page)).toBeFocused();
    });

    test('SH-AC-2: ミニマップの図形の形は item ごとに覚え、大きさがばらばらの 2000 個でもパン・ズームのたびに作り直さない', async ({ page }) => {
        const forms = ['rect', 'ellipse', 'diamond', 'hexagon', 'cloud', 'uml-usecase'];
        const items = Array.from({ length: 2000 }, (_, i) => ({
            id: 's' + i, type: 'shape', x: (i % 40) * 45, y: Math.floor(i / 40) * 26, w: 60 + (i % 50), h: 50 + (i % 37), text: '', color: 'blue', shape: forms[i % forms.length],
        }));
        await setup(page, canvasOf(items, [], 3));
        await settleFrames(page);
        const made = await page.evaluate(async () => {
            const w = window as any;
            const Orig = w.Path2D;
            let n = 0;
            w.Path2D = function (d?: string) { n++; return new Orig(d); };
            try {
                for (const v of [{ x: -30, y: -10, scale: 1 }, { x: -60, y: -40, scale: 0.9 }]) {
                    w.FractalCanvas.setView(v);
                    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
                }
            } finally { w.Path2D = Orig; }
            return n;
        });
        expect(made).toBe(0);
    });

    test('SH-AC-3: 実行中の箱が生存線より奥にあっても（あとから置いた生存線・手前のレイヤーの生存線）、点線の上の箱を押せば箱を選び、ダブルクリックで箱の文字を書き、青丸・線を落とせば箱につながる。動かして吸い付けると同じレイヤーなら箱が手前に出る（同じ 1 回の undo）', async ({ page }) => {
        await setup(page, canvasOf([activation('act', 492, 200), lifeline('ll', 440), rect('r', 100, 220, { h: 60 })], [], 3));
        const mid = await screenOf(page, { x: 500, y: 250 });
        expect(await classAt(page, mid)).toContain('canvas-lifeline-hit');   // 前提: 生存線が手前 — 点線の当たる所が箱を覆う
        await page.mouse.click(mid.x, mid.y);
        expect(await selection(page)).toEqual({ items: ['act'], edges: [] });
        await page.mouse.dblclick(mid.x, mid.y);
        await expect(page.locator('.canvas-item[data-id="act"].canvas-item--editing')).toHaveCount(1);
        await page.keyboard.type('処理中');
        await page.keyboard.press('Escape');
        await expect.poll(async () => (await itemOf(page, 'act')).text).toBe('処理中');
        // 青丸を箱に落とす・線を引くモードで箱に落とす → 箱につながる
        await page.locator('.canvas-item[data-id="r"]').click();
        await dragElementToScreen(page, page.locator('.canvas-connect-handle--right'), mid);
        await expect.poll(async () => (await doc(page)).edges.length).toBe(1);
        expect((await lastEdge(page)).to).toBe('act');
        await page.keyboard.press('l');
        await dragWorld(page, { x: 180, y: 260 }, { x: 500, y: 280 });
        await page.keyboard.press('Escape');
        await expect.poll(async () => (await doc(page)).edges.length).toBe(2);
        expect([(await lastEdge(page)).from, (await lastEdge(page)).to]).toEqual(['r', 'act']);
        // 箱を動かして（点線の上のまま）離す: 吸い付いて生存線より手前へ（点線の当たる所が箱を覆わない）。1 回の undo で位置も重なりも戻る
        await dragWorld(page, { x: 500, y: 250 }, { x: 503, y: 280 });
        await expect.poll(async () => { const a = await itemOf(page, 'act'); return [a.x, a.y]; }).toEqual([492, 230]);
        expect((await doc(page)).items.map((it: any) => it.id)).toEqual(['ll', 'r', 'act']);
        expect(await classAt(page, await screenOf(page, { x: 500, y: 240 }))).not.toContain('canvas-lifeline-hit');
        await page.keyboard.press(`${MOD}+z`);
        await expect.poll(async () => (await doc(page)).items.map((it: any) => it.id)).toEqual(['act', 'll', 'r']);
        expect((await itemOf(page, 'act')).y).toBe(200);

        // 生存線が手前のレイヤー（箱は奥のレイヤー — 吸い付けても並びでは手前に出せない）: 押す・右クリックは箱
        await setup(page, {
            ...canvasOf([activation('act', 492, 200), lifeline('ll', 440, { layer: 'B' })], [], 3),
            layers: [{ id: 'A', name: '奥', visible: true, locked: false }, { id: 'B', name: '手前', visible: true, locked: false }],
        });
        expect(await classAt(page, mid)).toContain('canvas-lifeline-hit');
        await page.mouse.click(mid.x, mid.y);
        expect(await selection(page)).toEqual({ items: ['act'], edges: [] });
        await page.mouse.click(mid.x, mid.y, { button: 'right' });
        await expect(page.locator('.canvas-context-menu[data-menu-kind="item"]')).toBeVisible();
        expect(await selection(page)).toEqual({ items: ['act'], edges: [] });
        await page.keyboard.press('Escape');
        // 点線だけの所（箱の無い高さ）は今までどおり生存線
        const lineOnly = await screenOf(page, { x: 500, y: 350 });
        await page.mouse.click(lineOnly.x, lineOnly.y);
        expect(await selection(page)).toEqual({ items: ['ll'], edges: [] });
    });

    test('SH-AC-3: 生存線の幅を四隅のハンドルで変えても、点線の上の実行中の箱は新しい点線の上に残り（同じ 1 回の undo）、続けて生存線を動かすと一緒に動く', async ({ page }) => {
        await setup(page, canvasOf([lifeline('ll', 440), activation('act', 492, 200)], [], 3));
        expect(await attachedTo(page, 'll')).toEqual(['act']);
        await page.locator('.canvas-item[data-id="ll"] .canvas-shape-label').click();
        // 右下を右へ 40px: 幅 160・点線の x 520 → 箱は 512（真ん中が点線）
        await dragElementToScreen(page, page.locator('.canvas-resize-handle--se'), await screenOf(page, { x: 600, y: 400 }));
        await expect.poll(async () => (await itemOf(page, 'll')).w).toBe(160);
        expect((await itemOf(page, 'act')).x).toBe(512);
        expect(await attachedTo(page, 'll')).toEqual(['act']);
        await page.keyboard.press(`${MOD}+z`);
        await expect.poll(async () => [(await itemOf(page, 'll')).w, (await itemOf(page, 'act')).x]).toEqual([120, 492]);
        await page.keyboard.press(`${MOD}+Shift+z`);
        await expect.poll(async () => [(await itemOf(page, 'll')).w, (await itemOf(page, 'act')).x]).toEqual([160, 512]);
        // 左上を左へ 40px: x 400・幅 200・点線 500 → 箱 492
        await page.locator('.canvas-item[data-id="ll"] .canvas-shape-label').click();
        await dragElementToScreen(page, page.locator('.canvas-resize-handle--nw'), await screenOf(page, { x: 400, y: 60 }));
        await expect.poll(async () => { const l = await itemOf(page, 'll'); return [l.x, l.w]; }).toEqual([400, 200]);
        expect((await itemOf(page, 'act')).x).toBe(492);
        // 続けて生存線を動かす（名前の箱をドラッグ）と箱も一緒に動く
        await dragWorld(page, { x: 500, y: 80 }, { x: 530, y: 80 });
        await expect.poll(async () => (await itemOf(page, 'll')).x).toBe(430);
        expect((await itemOf(page, 'act')).x).toBe(522);
        expect(await attachedTo(page, 'll')).toEqual(['act']);
    });

    test('SH-AC-3: 点線に付いた実行中の箱の大きさを四隅で変えても（横にぶれても）真ん中は点線の上のまま（幅は左右に同じだけ）— 続けて生存線を動かすと一緒に動く。点線に付いていない箱は今までどおり', async ({ page }) => {
        await setup(page, canvasOf([lifeline('ll', 440), activation('act', 492, 200), activation('free', 800, 200)], [], 3));
        const box = async (id: string) => { const a = await itemOf(page, id); return [a.x, a.y, a.w, a.h]; };
        await page.locator('.canvas-item[data-id="act"]').click();
        // 右下を下へ 80px・右へ 4px（長くしようとして横にぶれた）
        await dragElementToScreen(page, page.locator('.canvas-resize-handle--se'), await screenOf(page, { x: 512, y: 380 }));
        await expect.poll(() => box('act')).toEqual([490, 200, 20, 180]);
        expect(await attachedTo(page, 'll')).toEqual(['act']);
        // 左上を左へ 6px: 幅 26 — 真ん中は点線のまま
        await dragElementToScreen(page, page.locator('.canvas-resize-handle--nw'), await screenOf(page, { x: 484, y: 200 }));
        await expect.poll(() => box('act')).toEqual([487, 200, 26, 180]);
        expect(await attachedTo(page, 'll')).toEqual(['act']);
        await dragWorld(page, { x: 500, y: 80 }, { x: 530, y: 80 });
        await expect.poll(async () => (await itemOf(page, 'll')).x).toBe(470);
        expect((await itemOf(page, 'act')).x).toBe(517);
        // 付いていない箱: 左の縁はそのまま（今までどおり）
        await page.locator('.canvas-item[data-id="free"]').click();
        await dragElementToScreen(page, page.locator('.canvas-resize-handle--se'), await screenOf(page, { x: 820, y: 380 }));
        await expect.poll(() => box('free')).toEqual([800, 200, 20, 180]);
    });

    test('SH-AC-3: 生存線で見えているのは名前の箱と点線だけ — 線を引くモードで点線から横へ短い線（lost メッセージ）・点線の横の何も無い所から点線へ（found メッセージ）を引け、選んだメッセージの端の丸を点線の横の何も無い所で離すと引きはがせる（点線のすぐ近くなら付いたまま）', async ({ page }) => {
        const anchor = (id: string, y: number) => ({ x: 0.5, y: Math.round((y - 60) / 340 * 10000) / 10000, item: id });
        await setup(page, canvasOf([lifeline('a', 190), lifeline('b', 440)], [{ id: 'm', from: 'a', fromAnchor: anchor('a', 300), to: 'b', toAnchor: anchor('b', 300) }], 3));
        await page.locator('.canvas-root').focus();
        await page.keyboard.press('l');
        // lost: b の点線から右へ 50px（b の箱の中の何も無い所）
        await dragWorld(page, { x: 500, y: 150 }, { x: 550, y: 150 });
        await expect.poll(async () => (await doc(page)).edges.length).toBe(2);
        let e = await lastEdge(page);
        expect(e).toMatchObject({ from: 'b', fromAnchor: { x: 0.5 }, toPoint: { x: 550, y: 150 } });
        // found: b の点線の左 40px（b の箱の中の何も無い所）から b の点線へ
        await dragWorld(page, { x: 460, y: 200 }, { x: 500, y: 200 });
        await expect.poll(async () => (await doc(page)).edges.length).toBe(3);
        e = await lastEdge(page);
        expect(e).toMatchObject({ fromPoint: { x: 460, y: 200 }, to: 'b', toAnchor: { x: 0.5 } });
        await page.keyboard.press('Escape');   // 線を引くモードをやめる
        // 端の丸: m の始点（a の点線の上）を a の点線の右 45px（a の箱の中の何も無い所）で離す → 引きはがす（点の端）
        await clickEdge(page, 'm');
        await dragElementToScreen(page, page.locator('.canvas-edge-handle[data-end="from"]'), await screenOf(page, { x: 295, y: 300 }));
        await expect.poll(async () => (await edgeOf(page, 'm')).fromPoint).toEqual({ x: 295, y: 300 });
        expect(await edgeOf(page, 'm')).not.toHaveProperty('from');
        await page.keyboard.press(`${MOD}+z`);
        await expect.poll(async () => (await edgeOf(page, 'm')).from).toBe('a');
        // 点線のすぐ近く（点線の当たる所の外・画面で 13px）なら a に付いたまま（離した高さへ）
        await clickEdge(page, 'm');
        await dragElementToScreen(page, page.locator('.canvas-edge-handle[data-end="from"]'), await screenOf(page, { x: 263, y: 320 }));
        await expect.poll(async () => (await edgeOf(page, 'm')).fromAnchor).toEqual(anchor('a', 320));
        expect((await edgeOf(page, 'm')).from).toBe('a');
    });

    test('SH-AC-3: 生存線の点線の当たる所は倍率によらず画面で 16px — 25% でも線を引くモードで点線の近くに端を落とせば付き、400% では点線から離れた所に当たらない。ロックの生存線が覆う所も同じ幅', async ({ page }) => {
        await setup(page, canvasOf([lifeline('a', 190), lifeline('b', 440)], [], 3));
        const hitWidth = async () => (await page.locator('.canvas-item[data-id="b"] .canvas-lifeline-hit').boundingBox())!.width;
        await page.evaluate(() => (window as any).FractalCanvas.setView({ x: 200, y: 150, scale: 0.25 }));
        expect(Math.round(await hitWidth())).toBe(16);
        await page.locator('.canvas-root').focus();
        await page.keyboard.press('l');
        // 点線（world x 500）の右 6px（画面）で離す → b に付く
        const from = await screenOf(page, { x: 250, y: 200 }), to = await screenOf(page, { x: 500, y: 200 });
        await page.mouse.move(from.x, from.y);
        await page.mouse.down();
        await page.mouse.move(to.x + 6, to.y, { steps: 8 });
        await page.mouse.up();
        await expect.poll(async () => (await doc(page)).edges.length).toBe(1);
        expect([(await lastEdge(page)).from, (await lastEdge(page)).to]).toEqual(['a', 'b']);
        await page.keyboard.press('Escape');
        // 400%: 当たる所は画面で 16px（world で 4px）— 点線から画面で 20px 離れた所は生存線ではない
        await page.evaluate(() => (window as any).FractalCanvas.setView({ x: -1600, y: -500, scale: 4 }));
        expect(Math.round(await hitWidth())).toBe(16);
        const line = await screenOf(page, { x: 500, y: 220 });
        expect(await classAt(page, line)).toContain('canvas-lifeline-hit');
        expect(await classAt(page, { x: line.x + 20, y: line.y })).not.toContain('canvas-lifeline-hit');

        // ロックの生存線（手前のレイヤー）が見えている所: 25% で点線の右 6px（画面）の下の付箋をダブルクリックしても書かない
        await setup(page, {
            ...canvasOf([{ id: 's', type: 'sticky', x: 440, y: 150, w: 160, h: 120, text: 'S', color: 'yellow' }, lifeline('l', 460, { layer: 'B' })], [], 3),
            layers: [{ id: 'A', name: '奥', visible: true, locked: false }, { id: 'B', name: '手前', visible: true, locked: true }],
        });
        await page.evaluate(() => (window as any).FractalCanvas.setView({ x: 200, y: 150, scale: 0.25 }));
        const near = await screenOf(page, { x: 520, y: 200 });
        await page.mouse.dblclick(near.x + 6, near.y);
        await page.waitForTimeout(200);
        await expect(page.locator('.canvas-item--editing')).toHaveCount(0);
        // 点線から離れた所（画面で 16px — 当たる所の外）の付箋は今までどおり書ける
        await page.mouse.dblclick(near.x + 16, near.y);
        await expect(page.locator('.canvas-item[data-id="s"].canvas-item--editing')).toHaveCount(1);
        await page.keyboard.press('Escape');
    });

    test('SH-AC-3: 生存線の青丸を何も無い所で離して「線だけ」を選ぶと、離した高さの点線から横の線になる（UML の lost メッセージ — ほかの候補と同じ付き方）', async ({ page }) => {
        await setup(page, canvasOf([lifeline('b', 440)], [], 3));
        await page.locator('.canvas-item[data-id="b"] .canvas-shape-label').click();
        await dragElementToScreen(page, page.locator('.canvas-connect-handle--right'), await screenOf(page, { x: 700, y: 300 }));
        await connectMenu(page).locator('[data-connect-kind="line"]').click();
        await expect.poll(async () => (await doc(page)).edges.length).toBe(1);
        const e = await lastEdge(page);
        expect(e).toMatchObject({ from: 'b', fromAnchor: { x: 0.5, y: Math.round(240 / 340 * 10000) / 10000, item: 'b' }, toPoint: { x: 700, y: 300 } });
        const g = await geoOf(page, e.id);
        expect([Math.round(g.x1), Math.round(g.y1), Math.round(g.x2), Math.round(g.y2)]).toEqual([500, 300, 700, 300]);
    });

    test('SH-AC-3: クラスの区画のうちこの版が書けないもの（新しい版の形の区画 — 空に見える）はダブルクリックしても書き始めず、Tab / Shift+Tab でも飛ばす — 中身（中の画像の参照も）は消えない', async ({ page }) => {
        const future = { text: 'a', src: 'images/icon.png' };
        await setup(page, canvasOf([{ id: 'k', type: 'shape', x: 200, y: 100, w: 200, h: 150, text: 'D', color: 'blue', shape: 'uml-class', sections: ['D', future, 'o'] }], [], 3));
        const sec = (i: number) => page.locator(`.canvas-item[data-id="k"] .canvas-class-section[data-section="${i}"]`);
        await expect(sec(1)).toHaveText('');
        await sec(1).dblclick();
        await page.waitForTimeout(150);
        await expect(page.locator('.canvas-item--editing')).toHaveCount(0);
        // 名前 → Tab で操作へ（属性の区画は飛ばす）→ Shift+Tab で名前へ
        await sec(0).dblclick();
        await expect(sec(0)).toBeFocused();
        await page.keyboard.press('Tab');
        await expect(sec(2)).toBeFocused();
        await page.keyboard.type('p');
        await page.keyboard.press('Shift+Tab');
        await expect(sec(0)).toBeFocused();
        await page.keyboard.press('Escape');
        await expect.poll(async () => (await itemOf(page, 'k')).sections).toEqual(['D', future, 'op']);
        await expect.poll(async () => (await saved(page))?.items?.[0]?.sections).toEqual(['D', future, 'op']);
    });
});
