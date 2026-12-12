/**
 * canvas-shift-straighten.spec.ts — キャンバス: Shift を押しながら動かすと線がまっすぐになる（spec 20261208-1204-canvas-shift-straighten）
 *
 * - SST-AC-1（D1）: Shift+ドラッグの item は、付いた線が水平 / 垂直になる所へ吸い付く（線ごとに今の向きに近いほう。付く位置があれば
 *   付く点どうし — 生存線のメッセージも。相手が複数なら縦・横それぞれ）。吸い付いている間は補助線（.canvas-snap-guide）が出る。
 *   折れ線は両端がそろうと曲がりの無い線になる。選んだほかのものは同じだけ一緒に動く（一緒に動くものとの線は数えない）
 * - SST-AC-2（D2 / D3）: 何もつながらない item の Shift+ドラッグは横だけ / 縦だけ（動かし始めた向き）。「線」（L）で引くとき・線の端の丸の
 *   Shift は、もう片方の端から見た角度を 0°・45°・90°…（45° ごと）に吸い付ける
 * - SST-AC-3（D4）: Shift なしのドラッグ（途中で Shift を押すと吸い付き・離すと戻る）・矢印キー・Shift+クリック（選ぶものを足す・外す）は
 *   今までどおり（Shift で押した手の画面で 8px 未満の揺れもクリック — 吸い付いて飛ばない）。選んでいるものを Shift で押して動かした
 *   ときは外さずに Shift のドラッグ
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
const itemOf = async (page: Page, id: string) => (await doc(page)).items.find((i: any) => i.id === id) || null;
const edgeOf = async (page: Page, id: string) => (await doc(page)).edges.find((e: any) => e.id === id) || null;
const posOf = async (page: Page, id: string) => { const it = await itemOf(page, id); return it ? { x: it.x, y: it.y } : null; };
const handleOf = (page: Page, end: 'from' | 'to') => page.locator(`.canvas-edge-handle[data-end="${end}"]`);

/** world 座標の点の画面の位置（今の表示位置・倍率で） */
async function screenOf(page: Page, p: P) {
    const vp = (await page.locator('.canvas-viewport').boundingBox())!;
    const v = await page.evaluate(() => (window as any).FractalCanvas.getView());
    return { x: vp.x + v.x + p.x * v.scale, y: vp.y + v.y + p.y * v.scale };
}

/**
 * world の from から（path の点を順に通って）最後の点へマウスでドラッグする。shift = 押す前に Shift を押し、離した後に離す。
 * holdAt = 離す前（最後の点で押したまま）に呼ぶ
 */
async function dragWorld(page: Page, from: P, path: P[], opts: { shift?: boolean; steps?: number; holdAt?: (p: Page) => Promise<void> } = {}) {
    const a = await screenOf(page, from);
    await page.mouse.move(a.x, a.y);
    if (opts.shift) { await page.keyboard.down('Shift'); }
    await page.mouse.down();
    for (const p of path) {
        const b = await screenOf(page, p);
        await page.mouse.move(b.x, b.y, { steps: opts.steps || 6 });
    }
    if (opts.holdAt) { await opts.holdAt(page); }
    await page.mouse.up();
    if (opts.shift) { await page.keyboard.up('Shift'); }
}

/** 要素（端の丸）の真ん中から world の to へドラッグする */
async function dragElementTo(page: Page, sel: string, to: P, opts: { shift?: boolean; holdAt?: (p: Page) => Promise<void> } = {}) {
    const hb = (await page.locator(sel).boundingBox())!;
    await page.mouse.move(hb.x + hb.width / 2, hb.y + hb.height / 2);
    if (opts.shift) { await page.keyboard.down('Shift'); }
    await page.mouse.down();
    const b = await screenOf(page, to);
    await page.mouse.move(b.x, b.y, { steps: 6 });
    if (opts.holdAt) { await opts.holdAt(page); }
    await page.mouse.up();
    if (opts.shift) { await page.keyboard.up('Shift'); }
}

/** world の点をクリックする（shift = Shift+クリック） */
async function clickWorld(page: Page, p: P, shift = false) {
    const s = await screenOf(page, p);
    if (shift) { await page.keyboard.down('Shift'); }
    await page.mouse.click(s.x, s.y);
    if (shift) { await page.keyboard.up('Shift'); }
}

/** 線の形（正典 CanvasRender.edgeGeometries — 本物の描画と同じ） */
const geoOf = (page: Page, id: string) => page.evaluate((eid) => {
    const w = window as any;
    return w.CanvasRender.edgeGeometries(w.FractalCanvas.getDoc())[eid] || null;
}, id);

/** 描いている線の path の点（M / L の点） */
async function pathPoints(page: Page, id: string): Promise<P[]> {
    const d = (await page.locator(`.canvas-edge[data-edge-id="${id}"] .canvas-edge-line`).getAttribute('d')) || '';
    const nums = (d.match(/-?\d+(\.\d+)?(e-?\d+)?/g) || []).map(Number);
    const pts: P[] = [];
    for (let i = 0; i + 1 < nums.length; i += 2) { pts.push({ x: nums[i], y: nums[i + 1] }); }
    return pts;
}

/** 線の真ん中（正典 CanvasRender.edgeMidpoint — world） */
const edgeMid = (page: Page, id: string): Promise<P> => page.evaluate((eid) => {
    const w = window as any;
    const d = w.FractalCanvas.getDoc();
    return w.CanvasRender.edgeMidpoint(d, d.edges.find((e: any) => e.id === eid));
}, id);

/**
 * 補助線（.canvas-snap-guide — v = 縦の線（x をそろえた）・h = 横の線（y をそろえた））。出ていなければ null。
 * span = 見えている所（world）の端から端まであるか・px = 画面の線の太さ（倍率によらず 1px）
 */
const guides = (page: Page) => page.evaluate(() => {
    const w = window as any;
    const v = w.FractalCanvas.getView();
    const vp = document.querySelector('.canvas-viewport')!.getBoundingClientRect();
    const vis = { x: -v.x / v.scale, y: -v.y / v.scale, w: vp.width / v.scale, h: vp.height / v.scale };
    const read = (sel: string, vertical: boolean) => {
        const g = document.querySelector(sel) as SVGLineElement | null;
        if (!g || g.getAttribute('display') === 'none') { return null; }
        const n = (k: string) => Number(g.getAttribute(k));
        const span = vertical ? Math.min(n('y1'), n('y2')) <= vis.y + 1 && Math.max(n('y1'), n('y2')) >= vis.y + vis.h - 1
            : Math.min(n('x1'), n('x2')) <= vis.x + 1 && Math.max(n('x1'), n('x2')) >= vis.x + vis.w - 1;
        const at = vertical ? (n('x1') === n('x2') ? n('x1') : NaN) : (n('y1') === n('y2') ? n('y1') : NaN);
        return { at, span, px: parseFloat(getComputedStyle(g).strokeWidth) * v.scale, dash: getComputedStyle(g).strokeDasharray };
    };
    return { v: read('.canvas-snap-guide--v', true), h: read('.canvas-snap-guide--h', false) };
});

const shape = (id: string, x: number, y: number, w = 160, h = 100) => ({ id, type: 'shape', x, y, w, h, text: id.toUpperCase(), color: 'blue', shape: 'rect' });
const lifeline = (id: string, x: number, y: number) => ({ id, type: 'shape', x, y, w: 120, h: 340, text: id.toUpperCase(), color: 'blue', shape: 'uml-lifeline' });
const canvasOf = (items: any[], edges: any[] = [], version = 1) => ({ version, id: 'c', title: '', items, edges });
/** 小数の桁の数（浮動小数のごみ — 200.00799999999998 の類 — が保存に出ていないか） */
const decimals = (n: number) => (String(n).split('.')[1] || '').length;

test.describe('Shift でまっすぐにする（spec 20261208-1204-canvas-shift-straighten）', () => {
    test('SST-AC-1: Shift+ドラッグで、線が水平 / 垂直になる所へ吸い付く（中心どうし・今の向きに近いほう）。吸い付いている間は見えている所の端から端までの補助線（画面で 1px の破線）。離すと 1 回の undo', async ({ page }) => {
        // a の中心 (180, 150)・b の中心 (580, 180)
        await setup(page, canvasOf([shape('a', 100, 100), shape('b', 500, 130)], [{ id: 'ab', from: 'a', to: 'b' }]));
        expect(await guides(page)).toEqual({ v: null, h: null });
        // 横に近い向き: b を (+40, +20) — ポインタのままなら (540, 150)。y が a の中心にそろう（x はポインタのまま）
        await dragWorld(page, { x: 580, y: 180 }, [{ x: 620, y: 200 }], {
            shift: true,
            holdAt: async (p) => {
                expect(await posOf(p, 'b')).toEqual({ x: 540, y: 100 });
                const g = await guides(p);
                expect(g.v).toBeNull();
                expect(g.h).toMatchObject({ at: 150, span: true });
                expect(g.h!.px).toBeCloseTo(1, 5);
                expect(g.h!.dash).not.toBe('none');
            },
        });
        await expect.poll(async () => (await saved(page))?.items?.[1]).toMatchObject({ id: 'b', x: 540, y: 100 });
        let geo = await geoOf(page, 'ab');
        expect([geo.y1, geo.y2]).toEqual([150, 150]);
        expect(await guides(page)).toEqual({ v: null, h: null });   // 離したら消える
        // 1 回の undo で動かす前へ
        await page.keyboard.press(`${MOD}+z`);
        expect(await posOf(page, 'b')).toEqual({ x: 500, y: 130 });
        await expect(page.locator('[data-canvas-action="undo"]')).toBeDisabled();

        // 縦に近い向き: b を a の下へ（ポインタのままなら (120, 380) — 中心 (200, 430)）。x が a の中心にそろう（y はポインタのまま）
        await dragWorld(page, { x: 580, y: 180 }, [{ x: 200, y: 430 }], {
            shift: true,
            holdAt: async (p) => {
                expect(await posOf(p, 'b')).toEqual({ x: 100, y: 380 });
                const g = await guides(p);
                expect(g.h).toBeNull();
                expect(g.v).toMatchObject({ at: 180, span: true });
            },
        });
        await expect.poll(() => posOf(page, 'b')).toEqual({ x: 100, y: 380 });
        geo = await geoOf(page, 'ab');
        expect([geo.x1, geo.x2]).toEqual([180, 180]);

        // 倍率を変えても補助線は画面で 1px（200%）・見えている所の端から端まで
        await page.evaluate(() => (window as any).FractalCanvas.setView({ x: -100, y: -700, scale: 2 }));
        await dragWorld(page, { x: 180, y: 430 }, [{ x: 200, y: 440 }], {
            shift: true,
            holdAt: async (p) => {
                const g = await guides(p);
                expect(g.v).toMatchObject({ at: 180, span: true });
                expect(g.v!.px).toBeCloseTo(1, 5);
            },
        });
        expect(await posOf(page, 'b')).toEqual({ x: 100, y: 390 });
    });

    test('SST-AC-1: 付く位置があれば付く点どうしでそろう（箱の縁の付く位置・生存線のメッセージ）。端数のある付く位置でもちょうどまっすぐで、保存に浮動小数のごみが出ない', async ({ page }) => {
        // a の付く位置 (1, 0.25) = (260, 125)・b の付く位置 (0, 0.7) = (500, 230)。中心どうし（150 / 210）ではない
        await setup(page, canvasOf([shape('a', 100, 100), shape('b', 500, 160)],
            [{ id: 'ab', from: 'a', fromAnchor: { x: 1, y: 0.25, item: 'a' }, to: 'b', toAnchor: { x: 0, y: 0.7, item: 'b' } }], 2));
        await dragWorld(page, { x: 580, y: 210 }, [{ x: 600, y: 215 }], {
            shift: true,
            holdAt: async (p) => { expect((await guides(p)).h).toMatchObject({ at: 125, span: true }); },
        });
        await expect.poll(() => posOf(page, 'b')).toEqual({ x: 520, y: 55 });
        let geo = await geoOf(page, 'ab');
        expect([geo.x1, geo.y1, geo.x2, geo.y2]).toEqual([260, 125, 520, 125]);

        // シーケンス図: 生存線のメッセージ（点線の上の付く高さ — 200.008 と 229.996）。B を少し上へ動かすと、メッセージがちょうど水平になる
        await setup(page, canvasOf([lifeline('la', 100, 50), lifeline('lb', 500, 50)],
            [{ id: 'm', from: 'la', fromAnchor: { x: 0.5, y: 0.4412, item: 'la' }, to: 'lb', toAnchor: { x: 0.5, y: 0.5294, item: 'lb' } }], 3));
        geo = await geoOf(page, 'm');
        expect(geo.y2 - geo.y1).toBeCloseTo(29.988, 6);
        await dragWorld(page, { x: 560, y: 70 }, [{ x: 575, y: 60 }], {
            shift: true,
            holdAt: async (p) => { expect((await guides(p)).h!.at).toBeCloseTo(200.008, 9); },
        });
        await expect.poll(async () => (await saved(page))?.items?.[1]?.x).toBe(515);
        const lb = (await saved(page)).items[1];
        expect(lb.y).toBeCloseTo(20.012, 9);
        expect(decimals(lb.y)).toBeLessThanOrEqual(6);
        geo = await geoOf(page, 'm');
        expect(Math.abs(geo.y2 - geo.y1)).toBeLessThan(1e-9);
        expect(geo.x1).toBe(160);
        expect(geo.x2).toBe(575);
    });

    test('SST-AC-1: 相手が複数なら縦・横それぞれでそろう（補助線 2 本）。選んだほかのもの（item・点の端の線）は同じだけ一緒に動き、一緒に動く相手との線は数えない。選んでいるものを Shift で押しても外さない', async ({ page }) => {
        // p の中心 (480, 350)。l（左 — 中心 (140, 370)）・r（右 — 中心 (880, 300)）とは横・u（上 — 中心 (500, 90)）とは縦に近い。横は
        // 少なく動かす l にそろう（r ではない）。q は p と一緒に選ぶ（pq は数えない）
        await setup(page, canvasOf(
            [shape('p', 400, 300), shape('l', 60, 320), shape('u', 420, 40), shape('q', 700, 420), shape('r', 800, 250)],
            [{ id: 'pr', from: 'p', to: 'r' }, { id: 'pl', from: 'p', to: 'l' }, { id: 'up', from: 'u', to: 'p' }, { id: 'pq', from: 'p', to: 'q' },
                { id: 'f', fromPoint: { x: 760, y: 150 }, toPoint: { x: 960, y: 150 } }], 3));
        await clickWorld(page, { x: 480, y: 350 });
        await clickWorld(page, { x: 780, y: 470 }, true);
        await clickWorld(page, await edgeMid(page, 'f'), true);
        expect(await selection(page)).toEqual({ items: ['p', 'q'], edges: ['f'] });
        // p を (+15, +12) — ポインタのままなら (415, 312)。x は u・y は l にそろって (420, 320) = 中心 (500, 370)
        await dragWorld(page, { x: 480, y: 350 }, [{ x: 495, y: 362 }], {
            shift: true,
            holdAt: async (p) => {
                const g = await guides(p);
                expect(g.v).toMatchObject({ at: 500, span: true });
                expect(g.h).toMatchObject({ at: 370, span: true });
            },
        });
        await expect.poll(() => posOf(page, 'p')).toEqual({ x: 420, y: 320 });
        expect(await posOf(page, 'q')).toEqual({ x: 720, y: 440 });   // 同じだけ（+20, +20）
        expect(await posOf(page, 'l')).toEqual({ x: 60, y: 320 });
        expect(await posOf(page, 'u')).toEqual({ x: 420, y: 40 });
        expect(await posOf(page, 'r')).toEqual({ x: 800, y: 250 });
        expect(await edgeOf(page, 'f')).toEqual({ id: 'f', fromPoint: { x: 780, y: 170 }, toPoint: { x: 980, y: 170 } });
        const pl = await geoOf(page, 'pl'), up = await geoOf(page, 'up');
        expect(pl.y1).toBe(pl.y2);
        expect(up.x1).toBe(up.x2);
        expect(await selection(page)).toEqual({ items: ['p', 'q'], edges: ['f'] });   // 外さない
        // 1 回の undo で全部が戻る
        await page.keyboard.press(`${MOD}+z`);
        expect([await posOf(page, 'p'), await posOf(page, 'q')]).toEqual([{ x: 400, y: 300 }, { x: 700, y: 420 }]);
        expect(await edgeOf(page, 'f')).toEqual({ id: 'f', fromPoint: { x: 760, y: 150 }, toPoint: { x: 960, y: 150 } });
    });

    test('SST-AC-1: 折れ線は両端がそろうと曲がりの無い線になる（横・縦）', async ({ page }) => {
        await setup(page, canvasOf([shape('a', 100, 100), shape('b', 500, 180)], [{ id: 'ab', from: 'a', to: 'b', route: 'elbow' }], 2));
        expect((await pathPoints(page, 'ab')).length).toBeGreaterThan(2);   // 今は曲がっている
        await dragWorld(page, { x: 580, y: 230 }, [{ x: 590, y: 240 }], { shift: true });
        await expect.poll(() => posOf(page, 'b')).toEqual({ x: 510, y: 100 });
        expect(await pathPoints(page, 'ab')).toEqual([{ x: 260, y: 150 }, { x: 510, y: 150 }]);
        // 縦: b を a の下へ — a の下の辺から b の上の辺へ 1 本
        await dragWorld(page, { x: 590, y: 150 }, [{ x: 200, y: 420 }], { shift: true });
        await expect.poll(() => posOf(page, 'b')).toEqual({ x: 100, y: 370 });
        expect(await pathPoints(page, 'ab')).toEqual([{ x: 180, y: 200 }, { x: 180, y: 370 }]);
        await expect.poll(async () => (await saved(page))?.items?.[1]).toMatchObject({ x: 100, y: 370 });
    });

    test('SST-AC-2: 何もつながらない item の Shift+ドラッグは横だけ / 縦だけ（動かし始めた向き — 途中で向きを変えても変わらない）。線の相手が一緒に動くだけの item も同じ。補助線は出ない', async ({ page }) => {
        await setup(page, canvasOf([shape('s', 200, 200), shape('t', 600, 400), shape('k', 800, 100)], [{ id: 'tk', from: 't', to: 'k' }]));
        // 横に動かし始めて、そのあと下へ大きく — 横だけ（y はそのまま）
        await dragWorld(page, { x: 280, y: 250 }, [{ x: 300, y: 258 }, { x: 330, y: 300 }, { x: 360, y: 420 }], {
            shift: true, steps: 3,
            holdAt: async (p) => { expect(await guides(p)).toEqual({ v: null, h: null }); },
        });
        await expect.poll(() => posOf(page, 's')).toEqual({ x: 280, y: 200 });
        // 縦に動かし始めて、そのあと右へ大きく — 縦だけ
        await dragWorld(page, { x: 360, y: 250 }, [{ x: 365, y: 270 }, { x: 500, y: 300 }], { shift: true, steps: 3 });
        await expect.poll(() => posOf(page, 's')).toEqual({ x: 280, y: 250 });
        // t と k を一緒に選んで t を Shift+ドラッグ: 線の相手も一緒に動く = つながっていないのと同じ（横だけ・同じだけ）
        await clickWorld(page, { x: 680, y: 450 });
        await clickWorld(page, { x: 880, y: 150 }, true);
        await dragWorld(page, { x: 680, y: 450 }, [{ x: 640, y: 440 }, { x: 600, y: 300 }], { shift: true, steps: 3 });
        await expect.poll(() => posOf(page, 't')).toEqual({ x: 520, y: 400 });
        expect(await posOf(page, 'k')).toEqual({ x: 720, y: 100 });
        await expect.poll(async () => (await saved(page))?.items?.map((i: any) => [i.id, i.x, i.y])).toEqual([['s', 280, 250], ['t', 520, 400], ['k', 720, 100]]);
        // 非表示のレイヤーの線（見えない）は数えない — 付いた線が無いのと同じ（数えると y が k にそろって (250, 260)）
        await setup(page, {
            version: 2, id: 'c', title: '', items: [shape('s', 200, 200), shape('k', 600, 260)], edges: [{ id: 'sk', from: 's', to: 'k', layer: 'L2' }],
            layers: [{ id: 'L1', name: '背景', visible: true, locked: false }, { id: 'L2', name: '隠す', visible: false, locked: false }],
        });
        await dragWorld(page, { x: 280, y: 250 }, [{ x: 300, y: 254 }, { x: 330, y: 300 }], { shift: true, steps: 3 });
        await expect.poll(() => posOf(page, 's')).toEqual({ x: 250, y: 200 });
    });

    test('SST-AC-2: 「線」（L）で引くときの Shift は角度を 0°・45°・90°・135° に吸い付ける（引いている間の仮の線も）。吸い付けた点が item の上なら、その点に付く', async ({ page }) => {
        await setup(page, canvasOf([shape('b', 500, 40, 200, 100)]));
        await page.locator('.canvas-root').focus();
        await page.keyboard.press('l');
        // 0°: (300, 230) へ — 終点は (300, 200)
        await dragWorld(page, { x: 100, y: 200 }, [{ x: 300, y: 230 }], {
            shift: true,
            holdAt: async (p) => { expect(await p.locator('.canvas-edge-temp').getAttribute('d')).toBe('M100,200 L300,200'); },
        });
        await expect.poll(async () => (await doc(page)).edges.length).toBe(1);
        expect((await doc(page)).edges[0]).toEqual({ id: expect.any(String), fromPoint: { x: 100, y: 200 }, toPoint: { x: 300, y: 200 } });
        // 45°（41.8° → 45°: 横と縦に 180 ずつ）
        await dragWorld(page, { x: 100, y: 300 }, [{ x: 290, y: 470 }], { shift: true });
        await expect.poll(async () => (await doc(page)).edges.length).toBe(2);
        expect((await doc(page)).edges[1]).toMatchObject({ fromPoint: { x: 100, y: 300 }, toPoint: { x: 280, y: 480 } });
        // 135°（133° → 135°: 左へ 155・下へ 155）
        await dragWorld(page, { x: 700, y: 300 }, [{ x: 550, y: 460 }], { shift: true });
        await expect.poll(async () => (await doc(page)).edges.length).toBe(3);
        expect((await doc(page)).edges[2]).toMatchObject({ fromPoint: { x: 700, y: 300 }, toPoint: { x: 545, y: 455 } });
        // 90°（84° → 90°）
        await dragWorld(page, { x: 900, y: 200 }, [{ x: 920, y: 400 }], { shift: true });
        await expect.poll(async () => (await doc(page)).edges.length).toBe(4);
        expect((await doc(page)).edges[3]).toMatchObject({ fromPoint: { x: 900, y: 200 }, toPoint: { x: 900, y: 400 } });
        // 吸い付けた点 (520, 80) が b の上: その点の割合（0.1, 0.4）で b に付く（ポインタの (520, 95) ではない）。引いている間は b に印
        await dragWorld(page, { x: 300, y: 80 }, [{ x: 520, y: 95 }], {
            shift: true,
            holdAt: async (p) => { await expect(p.locator('.canvas-item[data-id="b"]')).toHaveClass(/canvas-item--connect-target/); },
        });
        await expect.poll(async () => (await doc(page)).edges.length).toBe(5);
        const eb = (await doc(page)).edges[4];
        expect(eb).toEqual({ id: expect.any(String), fromPoint: { x: 300, y: 80 }, to: 'b', toAnchor: { x: 0.1, y: 0.4, item: 'b' } });
        const geo = await geoOf(page, eb.id);
        expect([geo.y1, geo.y2]).toEqual([80, 80]);
        await expect.poll(async () => (await saved(page))?.edges?.length).toBe(5);
    });

    test('SST-AC-2: どこにもつながらない線の端の丸の Shift は、もう片方の端から見た角度を 0°・45°・90°… に吸い付ける（付いた線の空いた端も — 付いた item の基準の点から）。1 回の undo', async ({ page }) => {
        await setup(page, canvasOf([shape('a', 600, 300)],
            [{ id: 'f', fromPoint: { x: 100, y: 100 }, toPoint: { x: 300, y: 160 } }, { id: 'g', from: 'a', toPoint: { x: 920, y: 400 } }], 3));
        await clickWorld(page, await edgeMid(page, 'f'));
        await expect(handleOf(page, 'to')).toHaveCount(1);
        // 終点の丸を (400, 130) へ: 始点 (100, 100) から 0° — (400, 100)
        await dragElementTo(page, '.canvas-edge-handle[data-end="to"]', { x: 400, y: 130 }, { shift: true });
        await expect.poll(() => edgeOf(page, 'f')).toEqual({ id: 'f', fromPoint: { x: 100, y: 100 }, toPoint: { x: 400, y: 100 } });
        // 始点の丸を (200, 330) へ: 終点 (400, 100) から 135° — 左へ 215・下へ 215 の (185, 315)
        await dragElementTo(page, '.canvas-edge-handle[data-end="from"]', { x: 200, y: 330 }, {
            shift: true,
            holdAt: async (p) => {
                const pts = await pathPoints(p, 'f');   // 離す前の見た目も吸い付けた形
                expect(pts[0]).toEqual({ x: 185, y: 315 });
            },
        });
        await expect.poll(() => edgeOf(page, 'f')).toEqual({ id: 'f', fromPoint: { x: 185, y: 315 }, toPoint: { x: 400, y: 100 } });
        await page.keyboard.press(`${MOD}+z`);
        expect(await edgeOf(page, 'f')).toEqual({ id: 'f', fromPoint: { x: 100, y: 100 }, toPoint: { x: 400, y: 100 } });
        // a に付いた線 g の空いた端: a の中心 (680, 350) から 0° — (930, 350)。線は a の右の縁から水平
        await clickWorld(page, await edgeMid(page, 'g'));
        await dragElementTo(page, '.canvas-edge-handle[data-end="to"]', { x: 930, y: 370 }, { shift: true });
        await expect.poll(() => edgeOf(page, 'g')).toEqual({ id: 'g', from: 'a', toPoint: { x: 930, y: 350 } });
        const geo = await geoOf(page, 'g');
        expect([geo.x1, geo.y1, geo.y2]).toEqual([760, 350, 350]);
        await expect.poll(async () => (await saved(page))?.edges?.[1]).toEqual({ id: 'g', from: 'a', toPoint: { x: 930, y: 350 } });
    });

    test('SST-AC-3: Shift なしのドラッグ・線を引くのは今までどおりポインタのまま。途中で Shift を押すとその場で吸い付き（補助線）、離すとポインタのままに戻る', async ({ page }) => {
        await setup(page, canvasOf([shape('a', 100, 100), shape('b', 500, 130)], [{ id: 'ab', from: 'a', to: 'b' }]));
        await dragWorld(page, { x: 580, y: 180 }, [{ x: 620, y: 200 }], {
            holdAt: async (p) => {
                expect(await posOf(p, 'b')).toEqual({ x: 540, y: 150 });   // Shift なし: ポインタのまま
                expect(await guides(p)).toEqual({ v: null, h: null });
                await p.keyboard.down('Shift');                            // マウスを動かさずに Shift: 吸い付く
                await expect.poll(() => posOf(p, 'b')).toEqual({ x: 540, y: 100 });
                expect((await guides(p)).h).toMatchObject({ at: 150 });
                await p.keyboard.up('Shift');                              // 離す: ポインタのままに戻る
                await expect.poll(() => posOf(p, 'b')).toEqual({ x: 540, y: 150 });
                expect(await guides(p)).toEqual({ v: null, h: null });
            },
        });
        await expect.poll(async () => (await saved(page))?.items?.[1]).toMatchObject({ x: 540, y: 150 });
        const geo = await geoOf(page, 'ab');
        expect(geo.y1).not.toBe(geo.y2);   // 線は斜めのまま

        // 線を引く（L）: Shift なしは離した所のまま。途中で Shift を押すと仮の線が吸い付き、離すと戻る
        await page.locator('.canvas-root').focus();
        await page.keyboard.press('l');
        await dragWorld(page, { x: 100, y: 400 }, [{ x: 300, y: 430 }], {
            holdAt: async (p) => {
                const temp = p.locator('.canvas-edge-temp');
                expect(await temp.getAttribute('d')).toBe('M100,400 L300,430');
                await p.keyboard.down('Shift');
                await expect.poll(() => temp.getAttribute('d')).toBe('M100,400 L300,400');
                await p.keyboard.up('Shift');
                await expect.poll(() => temp.getAttribute('d')).toBe('M100,400 L300,430');
            },
        });
        await expect.poll(async () => (await doc(page)).edges.length).toBe(2);
        expect((await doc(page)).edges[1]).toEqual({ id: expect.any(String), fromPoint: { x: 100, y: 400 }, toPoint: { x: 300, y: 430 } });
    });

    test('SST-AC-3: 矢印キー（10px・Shift+矢印で 50px）は吸い付かない — Shift+ドラッグでそろえた後も、押した分だけ動く', async ({ page }) => {
        await setup(page, canvasOf([shape('a', 100, 100), shape('b', 500, 130)], [{ id: 'ab', from: 'a', to: 'b' }]));
        await dragWorld(page, { x: 580, y: 180 }, [{ x: 600, y: 190 }], { shift: true });
        await expect.poll(() => posOf(page, 'b')).toEqual({ x: 520, y: 100 });
        expect(await selection(page)).toEqual({ items: ['b'], edges: [] });
        await page.keyboard.press('ArrowDown');
        await expect.poll(() => posOf(page, 'b')).toEqual({ x: 520, y: 110 });
        await page.keyboard.press('Shift+ArrowUp');
        await expect.poll(() => posOf(page, 'b')).toEqual({ x: 520, y: 60 });
        await page.keyboard.press('Shift+ArrowRight');
        await expect.poll(() => posOf(page, 'b')).toEqual({ x: 570, y: 60 });
        expect(await guides(page)).toEqual({ v: null, h: null });
        const geo = await geoOf(page, 'ab');
        expect(geo.y1).not.toBe(geo.y2);
        // 矢印は 1 歩ずつの undo（Shift+ドラッグの 1 歩もそのまま）
        await page.keyboard.press(`${MOD}+z`);
        await page.keyboard.press(`${MOD}+z`);
        await page.keyboard.press(`${MOD}+z`);
        expect(await posOf(page, 'b')).toEqual({ x: 520, y: 100 });
        await page.keyboard.press(`${MOD}+z`);
        expect(await posOf(page, 'b')).toEqual({ x: 500, y: 130 });
    });

    test('SST-AC-3: Shift+クリックは今までどおり選ぶものを足す・外す（動かさない・保存しない — item も線も）。選んでいるものを Shift で押して動かすと、外さずに Shift のドラッグ（item・点の端の線）', async ({ page }) => {
        await setup(page, canvasOf([shape('a', 100, 100), shape('b', 400, 100), shape('c', 100, 400)],
            [{ id: 'ab', from: 'a', to: 'b' }, { id: 'f', fromPoint: { x: 500, y: 400 }, toPoint: { x: 700, y: 440 } }], 3));
        await clickWorld(page, { x: 180, y: 150 });
        await clickWorld(page, { x: 480, y: 150 }, true);
        expect(await selection(page)).toEqual({ items: ['a', 'b'], edges: [] });
        await clickWorld(page, { x: 180, y: 150 }, true);   // 選んでいる a を Shift+クリック: 外す
        expect(await selection(page)).toEqual({ items: ['b'], edges: [] });
        await clickWorld(page, await edgeMid(page, 'ab'), true);   // 線も足す・外す
        expect(await selection(page)).toEqual({ items: ['b'], edges: ['ab'] });
        await clickWorld(page, await edgeMid(page, 'ab'), true);
        expect(await selection(page)).toEqual({ items: ['b'], edges: [] });
        await clickWorld(page, await edgeMid(page, 'f'), true);
        expect(await selection(page)).toEqual({ items: ['b'], edges: ['f'] });
        await clickWorld(page, await edgeMid(page, 'f'), true);
        expect(await selection(page)).toEqual({ items: ['b'], edges: [] });
        expect([await posOf(page, 'a'), await posOf(page, 'b')]).toEqual([{ x: 100, y: 100 }, { x: 400, y: 100 }]);
        await page.waitForTimeout(400);
        expect(await saved(page)).toBeNull();   // 何も変えていない

        // 選んでいる c を Shift で押して動かす: 外さずに横だけ（c は何もつながらない）
        await clickWorld(page, { x: 180, y: 450 });
        expect(await selection(page)).toEqual({ items: ['c'], edges: [] });
        await dragWorld(page, { x: 180, y: 450 }, [{ x: 240, y: 460 }, { x: 300, y: 500 }], { shift: true, steps: 3 });
        await expect.poll(() => posOf(page, 'c')).toEqual({ x: 220, y: 400 });
        expect(await selection(page)).toEqual({ items: ['c'], edges: [] });
        // 選んでいる点の端の線 f を Shift で押して動かす: 外さずに縦だけ
        await clickWorld(page, await edgeMid(page, 'f'));
        expect(await selection(page)).toEqual({ items: [], edges: ['f'] });
        const fm = await edgeMid(page, 'f');
        await dragWorld(page, fm, [{ x: fm.x + 4, y: fm.y + 20 }, { x: fm.x + 90, y: fm.y + 60 }], { shift: true, steps: 3 });
        await expect.poll(() => edgeOf(page, 'f')).toEqual({ id: 'f', fromPoint: { x: 500, y: 460 }, toPoint: { x: 700, y: 500 } });
        expect(await selection(page)).toEqual({ items: [], edges: ['f'] });
    });

    test('SST-AC-3: Shift+クリックで押した手が揺れても（Shift で押してから画面で 8px 未満）クリックのまま — 選んでいるものは外し、選んでいないものは足す。何も動かさない（斜めの線の item も吸い付いて飛ばない）・保存しない。8px からは Shift のドラッグ', async ({ page }) => {
        // a の中心 (180, 150)・b の中心 (680, 350): Shift のドラッグなら a は b と横にそろう所（y 300）へ 200 動く。c は何もつながらない
        await setup(page, canvasOf([shape('a', 100, 100), shape('b', 600, 300), shape('c', 100, 450)],
            [{ id: 'ab', from: 'a', to: 'b' }, { id: 'f', fromPoint: { x: 400, y: 600 }, toPoint: { x: 600, y: 640 } }], 3));
        /** world の点 p を Shift で押し、画面で (dx, dy) 揺らしてから離す */
        const shakyShiftClick = async (p: P, dx: number, dy: number) => {
            const s = await screenOf(page, p);
            await page.mouse.move(s.x, s.y);
            await page.keyboard.down('Shift');
            await page.mouse.down();
            await page.mouse.move(s.x + dx, s.y + dy);
            await page.mouse.up();
            await page.keyboard.up('Shift');
        };
        const sorted = async () => { const s = await selection(page); return { items: s.items.slice().sort(), edges: s.edges.slice().sort() }; };
        const positions = async () => (await doc(page)).items.map((i: any) => [i.id, i.x, i.y]);
        const start = await positions();
        await clickWorld(page, { x: 180, y: 150 });
        await clickWorld(page, { x: 180, y: 500 }, true);
        expect(await sorted()).toEqual({ items: ['a', 'c'], edges: [] });
        // 選んでいる a を揺れた Shift+クリック（3px — 今までのドラッグのしきい値）: 外す
        await shakyShiftClick({ x: 180, y: 150 }, 3, 2);
        expect(await sorted()).toEqual({ items: ['c'], edges: [] });
        // 選んでいない a・b（a とつながる）を揺れた Shift+クリックで足す
        await shakyShiftClick({ x: 180, y: 150 }, -6, 5);
        await shakyShiftClick({ x: 680, y: 350 }, 7, -7);
        expect(await sorted()).toEqual({ items: ['a', 'b', 'c'], edges: [] });
        // 選んでいる b を揺れた Shift+クリックで外す（a と c は選んだまま — 動かさない）
        await shakyShiftClick({ x: 680, y: 350 }, 5, 7);
        expect(await sorted()).toEqual({ items: ['a', 'c'], edges: [] });
        // 点の端の線も同じ（足す・外す）
        const fm = await edgeMid(page, 'f');
        await shakyShiftClick(fm, 4, -6);
        expect(await sorted()).toEqual({ items: ['a', 'c'], edges: ['f'] });
        await shakyShiftClick(fm, -7, 3);
        expect(await sorted()).toEqual({ items: ['a', 'c'], edges: [] });
        expect(await positions()).toEqual(start);
        expect(await edgeOf(page, 'f')).toEqual({ id: 'f', fromPoint: { x: 400, y: 600 }, toPoint: { x: 600, y: 640 } });
        await page.waitForTimeout(400);
        expect(await saved(page)).toBeNull();
        await expect(page.locator('[data-canvas-action="undo"]')).toBeDisabled();
        // 対照: Shift で押して 8px 動かすと Shift のドラッグ（a だけを選んで — b とそろう所へ吸い付く）
        await clickWorld(page, { x: 400, y: 250 });   // 何も無い所で選択を外す
        await clickWorld(page, { x: 180, y: 150 });
        expect(await sorted()).toEqual({ items: ['a'], edges: [] });
        const v = await page.evaluate(() => (window as any).FractalCanvas.getView());
        await shakyShiftClick({ x: 180, y: 150 }, 8, 0);
        await expect.poll(() => posOf(page, 'a')).toEqual({ x: 100 + Math.round(8 / v.scale), y: 300 });
        expect(await sorted()).toEqual({ items: ['a'], edges: [] });
    });
});

/**
 * spec 20261211-1333-canvas-line-to-line D2: Shift の角度の吸い付き（この spec の D3）と、線を線につなぐの組み合わせ — もう片方の端から角度を
 * そろえた向きの直線が相手の線と交わる所に付く（相手が斜め・曲線でも）。交わる所が近くに無ければ角度が先（線には付けない）
 */
test.describe('Shift で角度をそろえて線につなぐ（spec 20261211-1333-canvas-line-to-line D2）', () => {
    const free = (id: string, from: P, to: P, extra: Record<string, unknown> = {}) => ({ id, fromPoint: from, toPoint: to, toEnd: 'none', ...extra });
    const target = (page: Page) => page.locator('.canvas-edge--connect-target');

    test('CLL-AC-2: Shift で線を引く・端の丸を動かすと、もう片方の端から 0°・45°・90° にそろえた直線が相手の線（斜め・曲線）と交わる所に付く（ポインタにいちばん近い所ではない）。交わる所が近くに無ければ線には付かない（角度が先）。端の丸は 1 回の undo', async ({ page }) => {
        await setup(page, canvasOf([], [
            free('d', { x: 300, y: 100 }, { x: 600, y: 500 }),
            free('c', { x: 700, y: 100 }, { x: 900, y: 500 }, { route: 'curve' }),
            { id: 'm', fromPoint: { x: 100, y: 200 }, toPoint: { x: 200, y: 200 } },
        ], 3));
        await page.evaluate(() => (window as any).FractalCanvas.setView({ x: 20, y: 20, scale: 1 }));
        await page.locator('.canvas-root').focus();
        await page.keyboard.press('l');
        // (100, 300) から Shift で d の近く (452, 306) へ: 横（0°）にそろえた直線 y = 300 と d の交わる所 (450, 300) に付く
        await dragWorld(page, { x: 100, y: 300 }, [{ x: 452, y: 306 }], { shift: true, holdAt: async (p) => { await expect(target(p)).toHaveCount(1); } });
        await expect.poll(async () => (await doc(page)).edges.length).toBe(4);
        const e1 = (await doc(page)).edges[3];
        expect(e1).toMatchObject({ fromPoint: { x: 100, y: 300 }, toPoint: { x: 450, y: 300 }, toOn: { edge: 'd', t: 0.5 } });
        // 曲線: (800, 650) から Shift で上へ — 縦（90°）にそろえた直線 x = 800 と曲線の交わる所に付く（交わる所の 4px 下・3px 横を押す）
        const hit = await page.evaluate(() => {
            const w = window as any;
            const g = w.CanvasRender.edgeGeometries(w.FractalCanvas.getDoc()).c;
            return w.CanvasModel.edgeShapeRayHits(g, 800, 650, 0, -1)[0];
        });
        expect(hit).toBeTruthy();
        await dragWorld(page, { x: 800, y: 650 }, [{ x: 803, y: hit.y + 4 }], { shift: true });
        await expect.poll(async () => (await doc(page)).edges.length).toBe(5);
        const e2 = (await doc(page)).edges[4];
        expect(e2.toOn.edge).toBe('c');
        expect(e2.toPoint.x).toBeCloseTo(800, 6);   // 縦のまま
        expect(e2.toPoint.y).toBeCloseTo(hit.y, 4);
        const g2 = await geoOf(page, e2.id);
        expect(g2.x1).toBe(g2.x2);
        // 交わる所が近くに無い: (100, 560) から Shift で d のすぐそば (590, 486) へ — 横にそろえた直線 y = 560 は d と交わらない → 点（角度が先）
        await dragWorld(page, { x: 100, y: 560 }, [{ x: 590, y: 486 }], { shift: true, holdAt: async (p) => { await expect(target(p)).toHaveCount(0); } });
        await expect.poll(async () => (await doc(page)).edges.length).toBe(6);
        expect((await doc(page)).edges[5]).toEqual({ id: expect.any(String), fromPoint: { x: 100, y: 560 }, toPoint: { x: 590, y: 560 } });
        // 端の丸: m の終点の丸を Shift で d の近く (378, 204) へ → 横にそろえた y = 200 と d の交わる所 (375, 200) に付く（1 回の undo）
        await page.keyboard.press('Escape');
        const mm = await edgeMid(page, 'm');
        const ms = await screenOf(page, mm);
        await page.mouse.click(ms.x, ms.y);
        await dragElementTo(page, '.canvas-edge-handle[data-end="to"]', { x: 378, y: 204 }, { shift: true });
        await expect.poll(async () => (await edgeOf(page, 'm')).toOn).toEqual({ edge: 'd', t: 0.25 });
        expect((await edgeOf(page, 'm')).toPoint).toEqual({ x: 375, y: 200 });
        await page.keyboard.press(`${MOD}+z`);
        await expect.poll(() => edgeOf(page, 'm')).toEqual({ id: 'm', fromPoint: { x: 100, y: 200 }, toPoint: { x: 200, y: 200 } });
    });
});
