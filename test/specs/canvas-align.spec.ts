/**
 * canvas-align.spec.ts — 複数を選んだときの浮くパネルの揃える・等間隔（2026-12-15 ユーザー依頼 — 本物の画面 standalone-canvas）
 *
 * - ALN-7: 揃え 6 つ（左揃え・左右中央揃え・右揃え・上揃え・上下中央揃え・下揃え）は揃えるまとまりが 2 つから、等間隔 2 つ（左右に等間隔・上下に等間隔）は
 *   3 つから出る（1 つ・フレームとその中身だけ・線も選んでいる・読み取り専用では出さない）。ほかのボタンと同じ見た目（28px のボタン・Lucide の形の icon・
 *   名前は aria-label と tooltip — i18n の表の日本語）・群の区切り
 * - ALN-8: 8 つのボタンを押すと中身が変わり（基準は選んだもの全体の範囲・等間隔は両端を動かさず隙間を同じに）、1 回の undo で前の中身に戻る（redo で
 *   戻せる）。選んだものはそのまま
 * - ALN-9: フレームは中身（自由な線も）ごと動き、付いた線は付いていく。ロックのレイヤーのものは範囲選択でも選べないので揃わない
 * - ALN-14: 狭い面では浮くパネルが viewport の幅で折り返す（ボタンが viewport の外に切れない）
 *
 * ハーネス: test/build-standalone-canvas.js → test/html/standalone-canvas.html（本物の canvas.js / canvas-render.js / canvas-model.js・本物の ja の表）。
 * plugin（fractal_canvas）と同じ中身になることは test/unit/canvas-align.spec.ts の ALN-10 / ALN-11
 */
import { test, expect, Page } from '@playwright/test';

const MOD = process.platform === 'darwin' ? 'Meta' : 'Control';
const ALIGN_OPS = ['align-left', 'align-hcenter', 'align-right', 'align-top', 'align-vcenter', 'align-bottom'];
const DIST_OPS = ['distribute-horizontal', 'distribute-vertical'];
const ALIGN_LABELS = ['左揃え', '左右中央揃え', '右揃え', '上揃え', '上下中央揃え', '下揃え'];
const DIST_LABELS = ['左右に等間隔', '上下に等間隔'];
const ICONS = ['alignLeft', 'alignHCenter', 'alignRight', 'alignTop', 'alignVCenter', 'alignBottom', 'distributeH', 'distributeV'];
const Z_OPS = ['front', 'forward', 'backward', 'back'];

async function setup(page: Page, data: unknown) {
    await page.goto('/standalone-canvas.html');
    await page.waitForFunction(() => (window as any).__testApi?.ready);
    await page.evaluate((d) => { (window as any).__testApi.initCanvas(d); }, data as any);
}
const doc = (page: Page) => page.evaluate(() => (window as any).FractalCanvas.getDoc());
const selection = (page: Page): Promise<{ items: string[]; edges: string[] }> => page.evaluate(() => (window as any).FractalCanvas.getSelection());
const panel = (page: Page) => page.locator('.canvas-float-panel');
const opBtn = (page: Page, op: string) => panel(page).locator(`.canvas-float-btn[data-float-op="${op}"]`);
const panelOps = (page: Page): Promise<string[]> => panel(page).locator('.canvas-float-btn').evaluateAll((bs) => bs.map((b) => b.getAttribute('data-float-op') || ''));
const boxOf = (d: any, id: string) => { const it = d.items.find((x: any) => x.id === id); return { x: it.x, y: it.y, w: it.w, h: it.h }; };

async function clickItem(page: Page, id: string, shift = false) {
    await page.locator(`.canvas-item[data-id="${id}"]`).click({ modifiers: shift ? ['Shift'] : [] });
}
async function clickFrame(page: Page, id: string, shift = false) {
    await page.locator(`.canvas-item[data-id="${id}"] .canvas-frame-label`).click({ modifiers: shift ? ['Shift'] : [] });
}
async function clickEdge(page: Page, id: string, shift = false) {
    const mid = await page.evaluate((eid) => {
        const w = window as any, d = w.FractalCanvas.getDoc();
        return w.CanvasRender.edgeMidpoint(d, d.edges.find((e: any) => e.id === eid));
    }, id);
    const vp = (await page.locator('.canvas-viewport').boundingBox())!;
    const v = await page.evaluate(() => (window as any).FractalCanvas.getView());
    if (shift) { await page.keyboard.down('Shift'); }
    await page.mouse.click(vp.x + v.x + mid.x * v.scale, vp.y + v.y + mid.y * v.scale);
    if (shift) { await page.keyboard.up('Shift'); }
}

/** 付箋 a・図形 b・テキスト t（1 列に並ばない・大きさが違う）、フレーム f と中の付箋 in・自由な線 eF、画像 img（in → img の線 eX）、ロックのレイヤーの付箋 k */
const board = () => ({
    version: 3, id: 'c', title: '',
    items: [
        { id: 'a', type: 'sticky', x: 100, y: 100, w: 160, h: 120, text: 'A', color: 'yellow' },
        { id: 'b', type: 'shape', shape: 'rect', x: 300, y: 160, w: 100, h: 60, text: 'B', color: 'blue' },
        { id: 't', type: 'text', x: 560, y: 60, w: 201, h: 41, text: 'T' },
        { id: 'f', type: 'frame', x: 100, y: 400, w: 300, h: 200, text: 'F' },
        { id: 'in', type: 'sticky', x: 140, y: 460, w: 100, h: 80, text: 'IN', color: 'green' },
        { id: 'img', type: 'image', x: 600, y: 420, w: 120, h: 90, src: 'images/none.png' },
        { id: 'k', type: 'sticky', x: 900, y: 100, w: 100, h: 80, text: 'K', layer: 'Llock' },
    ],
    edges: [
        { id: 'e1', from: 'a', to: 'b' },
        { id: 'eF', fromPoint: { x: 260, y: 430 }, toPoint: { x: 380, y: 580 } },
        { id: 'eX', from: 'in', to: 'img' },
    ],
    layers: [{ id: 'Lbase', name: 'Base', visible: true, locked: false }, { id: 'Llock', name: 'Locked', visible: true, locked: true }],
});

test.describe('揃える・等間隔（浮くパネル）', () => {
    test('ALN-7: 揃え 6 つはまとまりが 2 つから・等間隔 2 つは 3 つから浮くパネルに出る（1 つ・フレームとその中身だけ・線も選んでいる・読み取り専用では出ない）。ほかのボタンと同じ見た目（icon・名前は aria-label と tooltip の日本語）・群の区切り', async ({ page }) => {
        await setup(page, board());
        const cases: Array<[string, () => Promise<void>, boolean, boolean]> = [
            ['付箋 1 つ', () => clickItem(page, 'a'), false, false],
            ['付箋 + 図形', async () => { await clickItem(page, 'a'); await clickItem(page, 'b', true); }, true, false],
            ['付箋 + 図形 + テキスト', async () => { await clickItem(page, 'a'); await clickItem(page, 'b', true); await clickItem(page, 't', true); }, true, true],
            ['フレーム + 中身（1 つ）', async () => { await clickFrame(page, 'f'); await clickItem(page, 'in', true); }, false, false],
            ['フレーム + 中身 + 画像（2 つ）', async () => { await clickFrame(page, 'f'); await clickItem(page, 'in', true); await clickItem(page, 'img', true); }, true, false],
            ['フレーム + 画像 + 付箋（3 つ）', async () => { await clickFrame(page, 'f'); await clickItem(page, 'img', true); await clickItem(page, 'a', true); }, true, true],
            ['付箋 2 つ + 線', async () => { await clickItem(page, 'a'); await clickItem(page, 'b', true); await clickEdge(page, 'e1', true); }, false, false],
        ];
        for (const [name, select, align, dist] of cases) {
            await page.keyboard.press('Escape');
            await select();
            await expect(panel(page), name).toBeVisible();
            const ops = await panelOps(page);
            expect(ALIGN_OPS.map((o) => ops.includes(o)), name).toEqual(ALIGN_OPS.map(() => align));
            expect(DIST_OPS.map((o) => ops.includes(o)), name).toEqual(DIST_OPS.map(() => dist));
        }
        // 3 つ: 並び（重なり順の前 — 揃え・等間隔はそれぞれ 1 つの群）・名前・icon・大きさ
        await page.keyboard.press('Escape');
        await clickItem(page, 'a'); await clickItem(page, 'b', true); await clickItem(page, 't', true);
        expect(await panelOps(page)).toEqual([...ALIGN_OPS, ...DIST_OPS, ...Z_OPS, 'layer', 'delete', 'more']);
        const kids = await panel(page).evaluate((p) => Array.from(p.children).filter((c) => !c.classList.contains('canvas-float-pop'))
            .map((c) => c.classList.contains('canvas-float-sep') ? '|' : c.getAttribute('data-float-op')));
        expect(kids).toEqual([...ALIGN_OPS, '|', ...DIST_OPS, '|', ...Z_OPS, 'layer', '|', 'delete', '|', 'more']);
        const views = await panel(page).locator('.canvas-float-btn').evaluateAll((bs) => bs.map((b) => {
            const r = b.getBoundingClientRect(), svg = b.querySelector('svg.canvas-icon');
            return { op: b.getAttribute('data-float-op'), aria: b.getAttribute('aria-label'), title: b.getAttribute('title'), w: r.width, h: r.height,
                icon: svg ? Array.from(svg.classList).find((k) => k.startsWith('canvas-icon--')) : null, paths: svg ? svg.children.length : 0, tab: b.getAttribute('tabindex') };
        }));
        const arrange = views.filter((v) => ALIGN_OPS.includes(v.op!) || DIST_OPS.includes(v.op!));
        expect(arrange.map((v) => v.aria)).toEqual([...ALIGN_LABELS, ...DIST_LABELS]);
        expect(arrange.map((v) => v.title)).toEqual([...ALIGN_LABELS, ...DIST_LABELS]);
        expect(arrange.map((v) => v.icon)).toEqual(ICONS.map((n) => `canvas-icon--${n}`));
        const front = views.find((v) => v.op === 'front')!;
        for (const v of arrange) {
            expect([v.w, v.h], v.op!).toEqual([front.w, front.h]);   // ほかのボタンと同じ 28px
            expect(v.paths, v.op!).toBeGreaterThan(0);
            expect(v.tab, v.op!).toMatch(/^-?[01]$/);               // roving tabindex（ほかのボタンと同じ）
        }
        // 読み取り専用（この版より新しい version）では出さない
        await setup(page, { ...board(), version: 99 });
        await clickItem(page, 'a'); await clickItem(page, 'b', true); await clickItem(page, 't', true);
        expect((await selection(page)).items.length).toBe(3);
        await expect(panel(page)).toBeHidden();
    });

    test('ALN-8: 8 つのボタンを押すと、基準を選んだもの全体の範囲にして揃い（等間隔は両端を動かさず隙間を同じに）、1 回の undo で前の中身に戻り redo で戻せる。選んだものはそのまま', async ({ page }) => {
        test.setTimeout(90_000);
        for (const op of [...ALIGN_OPS, ...DIST_OPS]) {
            await setup(page, board());
            await clickItem(page, 'a'); await clickItem(page, 'b', true); await clickItem(page, 't', true);
            const before = await doc(page);
            const B = ['a', 'b', 't'].map((id) => ({ id, ...boxOf(before, id) }));
            const x1 = Math.min(...B.map((b) => b.x)), x2 = Math.max(...B.map((b) => b.x + b.w));
            const y1 = Math.min(...B.map((b) => b.y)), y2 = Math.max(...B.map((b) => b.y + b.h));
            await opBtn(page, op).click();
            await expect.poll(async () => JSON.stringify((await doc(page)).items) !== JSON.stringify(before.items), op).toBe(true);
            const after = await doc(page);
            const A = ['a', 'b', 't'].map((id) => ({ id, ...boxOf(after, id) }));
            A.forEach((a, k) => {
                const b = B[k];
                expect([a.w, a.h], `${op} ${a.id}`).toEqual([b.w, b.h]);
                if (op === 'align-left') { expect([a.x, a.y], `${op} ${a.id}`).toEqual([x1, b.y]); }
                if (op === 'align-right') { expect([a.x + a.w, a.y], `${op} ${a.id}`).toEqual([x2, b.y]); }
                if (op === 'align-top') { expect([a.x, a.y], `${op} ${a.id}`).toEqual([b.x, y1]); }
                if (op === 'align-bottom') { expect([a.x, a.y + a.h], `${op} ${a.id}`).toEqual([b.x, y2]); }
                if (op === 'align-hcenter') { expect(Math.abs(a.x + a.w / 2 - (x1 + x2) / 2), `${op} ${a.id}`).toBeLessThanOrEqual(0.5); expect(a.y).toBe(b.y); }
                if (op === 'align-vcenter') { expect(Math.abs(a.y + a.h / 2 - (y1 + y2) / 2), `${op} ${a.id}`).toBeLessThanOrEqual(0.5); expect(a.x).toBe(b.x); }
            });
            if (op.startsWith('distribute-')) {
                const hz = op === 'distribute-horizontal';
                const at = (b: any) => (hz ? b.x : b.y), len = (b: any) => (hz ? b.w : b.h);
                const sortedB = B.slice().sort((p, q) => at(p) - at(q));
                const first = A.find((a) => a.id === sortedB[0].id)!, last = A.find((a) => a.id === sortedB[2].id)!, mid = A.find((a) => a.id === sortedB[1].id)!;
                expect([first, last], op).toEqual([sortedB[0], sortedB[2]]);   // 両端は動かない
                const g1 = at(mid) - (at(first) + len(first)), g2 = at(last) - (at(mid) + len(mid));
                expect(Math.abs(g1 - g2), `${op} の隙間 ${g1} / ${g2}`).toBeLessThanOrEqual(1);
                expect(hz ? mid.y : mid.x, op).toBe(hz ? sortedB[1].y : sortedB[1].x);
            }
            // 選んだものはそのまま・ほかの item は動かない
            expect((await selection(page)).items.slice().sort(), op).toEqual(['a', 'b', 't']);
            for (const id of ['f', 'in', 'img', 'k']) { expect(boxOf(after, id), `${op} ${id}`).toEqual(boxOf(before, id)); }
            // 1 回の undo で前の中身に（もう 1 回押しても、その前の 1 歩は無い — 変わらない）・redo で戻す
            await page.keyboard.press(`${MOD}+z`);
            await expect.poll(async () => JSON.stringify(await doc(page)), op).toBe(JSON.stringify(before));
            await page.keyboard.press(`${MOD}+z`);
            expect(JSON.stringify(await doc(page)), op).toBe(JSON.stringify(before));
            await page.keyboard.press(`${MOD}+Shift+z`);
            await expect.poll(async () => JSON.stringify(await doc(page)), op).toBe(JSON.stringify(after));
        }
    });

    test('ALN-9: フレームは中身（選んでいない item・自由な線）ごと揃い、付いた線は付いていく。ロックのレイヤーのものは範囲選択でも選べないので揃わない', async ({ page }) => {
        await setup(page, board());
        await clickFrame(page, 'f');
        await clickItem(page, 'img', true);
        const before = await doc(page);
        const geo0 = await page.evaluate(() => { const w = window as any; return w.CanvasRender.edgeGeometries(w.FractalCanvas.getDoc()).eX; });
        await opBtn(page, 'align-right').click();   // 範囲の右端 = img の右端 720 → f が +320（中の in・自由な線 eF も）
        await expect.poll(async () => boxOf(await doc(page), 'f').x).toBe(420);
        const after = await doc(page);
        expect(boxOf(after, 'in')).toEqual({ ...boxOf(before, 'in'), x: 460 });
        expect(after.edges.find((e: any) => e.id === 'eF')).toMatchObject({ fromPoint: { x: 580, y: 430 }, toPoint: { x: 700, y: 580 } });
        expect(boxOf(after, 'img')).toEqual(boxOf(before, 'img'));
        // in → img の線は付いたまま（端は item に付く — 描く形も in の動いた所から）
        expect(after.edges.find((e: any) => e.id === 'eX')).toMatchObject({ from: 'in', to: 'img' });
        const geo1 = await page.evaluate(() => { const w = window as any; return w.CanvasRender.edgeGeometries(w.FractalCanvas.getDoc()).eX; });
        expect(geo1.x1).toBeGreaterThan(geo0.x1 + 100);

        // 範囲選択（a・b・t とロックのレイヤーの k を囲む）: k は選ばれず、揃えても動かない
        await setup(page, board());
        await page.evaluate(() => (window as any).FractalCanvas.setView({ x: 40, y: 60, scale: 0.5 }));
        const vp = (await page.locator('.canvas-viewport').boundingBox())!;
        const at = (wx: number, wy: number) => ({ x: vp.x + 40 + wx * 0.5, y: vp.y + 60 + wy * 0.5 });
        const p0 = at(-40, -40), p1 = at(1100, 300);
        await page.mouse.move(p0.x, p0.y);
        await page.mouse.down();
        await page.mouse.move(p1.x, p1.y, { steps: 6 });
        await page.mouse.up();
        expect((await selection(page)).items.slice().sort()).toEqual(['a', 'b', 't']);
        await opBtn(page, 'align-top').click();
        await expect.poll(async () => boxOf(await doc(page), 'a').y).toBe(60);
        const d2 = await doc(page);
        expect(['a', 'b', 't'].map((id) => boxOf(d2, id).y)).toEqual([60, 60, 60]);
        expect(boxOf(d2, 'k')).toEqual({ x: 900, y: 100, w: 100, h: 80 });
    });

    test('ALN-14: 狭い面（幅 420px）では浮くパネルが viewport の幅で折り返し、揃え・等間隔のボタンも含めて全部のボタンが viewport の中に出る', async ({ page }) => {
        await page.setViewportSize({ width: 420, height: 720 });
        const narrow = board();
        narrow.layers = undefined as any;
        narrow.items = narrow.items.filter((x) => x.id !== 'k');
        await setup(page, narrow);
        // 範囲選択で a・b・t（付いた線 e1 は選ばない）— 1 つずつ押すと、折り返したパネルが次に押す item に重なる
        await page.evaluate(() => (window as any).FractalCanvas.setView({ x: 10, y: 220, scale: 0.45 }));
        const vp0 = (await page.locator('.canvas-viewport').boundingBox())!;
        const at = (wx: number, wy: number) => ({ x: vp0.x + 10 + wx * 0.45, y: vp0.y + 220 + wy * 0.45 });
        const p0 = at(60, 30), p1 = at(790, 250);
        await page.mouse.move(p0.x, p0.y);
        await page.mouse.down();
        await page.mouse.move(p1.x, p1.y, { steps: 6 });
        await page.mouse.up();
        expect((await selection(page)).items.slice().sort()).toEqual(['a', 'b', 't']);
        await expect(panel(page)).toBeVisible();
        expect(await panelOps(page)).toEqual([...ALIGN_OPS, ...DIST_OPS, ...Z_OPS, 'delete', 'more']);
        const vp = (await page.locator('.canvas-viewport').boundingBox())!;
        const pb = (await panel(page).boundingBox())!;
        expect(pb.width).toBeLessThanOrEqual(vp.width);
        expect(pb.x).toBeGreaterThanOrEqual(vp.x - 0.5);
        expect(pb.x + pb.width).toBeLessThanOrEqual(vp.x + vp.width + 0.5);
        const rows = new Set<number>();
        for (const b of await panel(page).locator('.canvas-float-btn').all()) {
            const r = (await b.boundingBox())!;
            expect(r.x).toBeGreaterThanOrEqual(vp.x - 0.5);
            expect(r.x + r.width).toBeLessThanOrEqual(vp.x + vp.width + 0.5);
            rows.add(Math.round(r.y));
        }
        expect(rows.size).toBeGreaterThan(1);   // 折り返した
        // 折り返しても押せる（右下のボタン — 下揃え）
        await opBtn(page, 'align-bottom').click();
        await expect.poll(async () => { const d = await doc(page); return ['a', 'b', 't'].map((id) => boxOf(d, id).y + boxOf(d, id).h); }).toEqual([220, 220, 220]);
    });
});
