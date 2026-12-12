/**
 * canvas-frame-select.spec.ts — フレームの中の何も無い所をクリックしてもフレームを選べる（spec 20261211-0014-canvas-frame-click-select）
 *
 * - FRS-AC-1（D1）: フレームの中の何も無い所（中に置いたものの上ではない所）のクリックでフレームを選ぶ（押して動かさずに — ドラッグの
 *   しきい値の中の揺れもクリック）。選んでいるフレームの中の何も無い所からのドラッグはフレームごと（中に収まっているものも — 今のフレームの
 *   動かし方）動き、1 回の undo で戻る。中に置いたものをクリックすればそのもの。前の D1 の「そこからのドラッグは今までどおり範囲選択」は
 *   D1 の改め（FRS-AC-2）で、図形と同じく選んで動かすに変わった — その期待を書いていた FRS-AC-1 の場面は改めに合わせた（各場面の注に書く）
 * - FRS-AC-2（D1 の改め）: 選んでいないフレームの中の何も無い所を押してそのままドラッグすると、フレームを選んで中に収まっているものごと
 *   動かす（図形と同じ・1 回の undo。入れ子は内側 — D2）。Shift+ドラッグは横だけ / 縦だけ（図形の Shift のドラッグと同じ — spec
 *   20261208-1204-canvas-shift-straighten D2。ほかを選んでいればフレームを足して一緒に）。Option（Alt）+ドラッグはフレームの中の範囲選択
 *   （範囲の枠が出て、掛かった中のものを選ぶ。押した所を囲むフレームは選ばない・何も動かさない。Option+Shift は足す）
 * - FRS-AC-1（D2）: 入れ子のフレームはいちばん内側（置いた順・重なり順によらない — 置いたフレームは一番奥へ入るので、後から置いた内側の
 *   フレームは外側より奥に描かれる）。一部だけ重なるフレームは手前のもの。ロック・非表示のレイヤーのフレームは選ばない（外側の選べる
 *   フレームがあればそれ）
 * - FRS-AC-1（エッジケース）: 右クリック（選んでいるフレームの中 = フレームの縦のメニュー・選んでいないフレームの中 = 今までどおり置くものの
 *   横のメニュー）・名前のダブルクリック（名前を書く）・中のダブルクリック（付箋を作る）・青丸・浮くパネル・Shift+クリック（足す・外す）・
 *   Shift+ドラッグ（item と同じく Shift で動かす）・Cmd+A・Tab も、選んだフレームに対して今までどおり。読み取り専用では選べるが動かさない
 *
 * ハーネス: test/build-standalone-canvas.js → test/html/standalone-canvas.html（本物の canvas.js / canvas-render.js / canvas-model.js /
 * canvas.css・本物の ja の i18n の表）。押す・動かすは本物のマウスの操作（page.mouse — pointerdown / pointermove / pointerup / click）
 */
import { test, expect, Page } from '@playwright/test';

const MOD = process.platform === 'darwin' ? 'Meta' : 'Control';
type P = { x: number; y: number };

async function setup(page: Page, data: unknown) {
    await page.goto('/standalone-canvas.html');
    await page.waitForFunction(() => (window as any).__testApi?.ready);
    await page.evaluate((d) => { (window as any).__testApi.initCanvas(d); }, data as any);
}

const doc = (page: Page) => page.evaluate(() => (window as any).FractalCanvas.getDoc());
const view = (page: Page) => page.evaluate(() => (window as any).FractalCanvas.getView());
/** 選んでいる item（並べ替えて — 選んだ順によらない）と線 */
const selection = async (page: Page): Promise<{ items: string[]; edges: string[] }> => {
    const s = await page.evaluate(() => (window as any).FractalCanvas.getSelection());
    return { items: s.items.slice().sort(), edges: s.edges.slice().sort() };
};
const selected = async (page: Page): Promise<string[]> => (await selection(page)).items;
const posOf = async (page: Page, ids: string[]) => {
    const d = await doc(page);
    return ids.map((id) => { const it = d.items.find((i: any) => i.id === id); return it ? [it.x, it.y] : null; });
};
const itemEl = (page: Page, id: string) => page.locator(`.canvas-item[data-id="${id}"]`);
const panel = (page: Page) => page.locator('.canvas-float-panel');
const panelOps = (page: Page): Promise<string[]> => panel(page).locator('.canvas-float-btn').evaluateAll((bs) => bs.map((b) => b.getAttribute('data-float-op') || ''));
const insertMenu = (page: Page) => page.locator('.canvas-context-menu[data-menu-kind="canvas"]');
const itemMenu = (page: Page) => page.locator('.canvas-context-menu[data-menu-kind="item"]');
const menuIds = (page: Page): Promise<string[]> => page.locator('.canvas-context-menu [data-canvas-menu]').evaluateAll((bs) => bs.map((b) => b.getAttribute('data-canvas-menu') || ''));

/** world 座標の点の画面の位置（今の表示位置・倍率で） */
async function screenOf(page: Page, p: P) {
    const vp = (await page.locator('.canvas-viewport').boundingBox())!;
    const v = await view(page);
    return { x: vp.x + v.x + p.x * v.scale, y: vp.y + v.y + p.y * v.scale };
}
async function clickWorld(page: Page, p: P, opts: { button?: 'left' | 'right'; shift?: boolean } = {}) {
    const s = await screenOf(page, p);
    if (opts.shift) { await page.keyboard.down('Shift'); }
    await page.mouse.click(s.x, s.y, { button: opts.button || 'left' });
    if (opts.shift) { await page.keyboard.up('Shift'); }
}
/** world の from から to へマウスでドラッグする（midCheck = 離す前に確かめること） */
async function dragWorld(page: Page, from: P, to: P, midCheck?: () => Promise<void>) {
    const a = await screenOf(page, from), b = await screenOf(page, to);
    await page.mouse.move(a.x, a.y);
    await page.mouse.down();
    await page.mouse.move(b.x, b.y, { steps: 6 });
    if (midCheck) { await midCheck(); }
    await page.mouse.up();
}
/** 押して画面で (dx, dy) だけ揺らして離す（揺れがドラッグのしきい値 3px の中ならクリック） */
async function jitterClick(page: Page, p: P, dx: number, dy: number) {
    const s = await screenOf(page, p);
    await page.mouse.move(s.x, s.y);
    await page.mouse.down();
    await page.mouse.move(s.x + dx, s.y + dy);
    await page.mouse.up();
}
/** world の from から points を順に通ってドラッグする（区間ごとに 3 歩 — Shift の横だけ / 縦だけは最初に動かした向き） */
async function dragThrough(page: Page, from: P, points: P[]) {
    const a = await screenOf(page, from);
    await page.mouse.move(a.x, a.y);
    await page.mouse.down();
    for (const p of points) {
        const b = await screenOf(page, p);
        await page.mouse.move(b.x, b.y, { steps: 3 });
    }
    await page.mouse.up();
}
/** 修飾キー（Shift / Alt）を押したまま fn をして離す */
async function withKeys(page: Page, keys: string[], fn: () => Promise<void>) {
    for (const k of keys) { await page.keyboard.down(k); }
    await fn();
    for (const k of keys.slice().reverse()) { await page.keyboard.up(k); }
}

const frame = (id: string, x: number, y: number, w: number, h: number, extra: Record<string, unknown> = {}) => ({ id, type: 'frame', x, y, w, h, text: id.toUpperCase(), ...extra });
const sticky = (id: string, x: number, y: number, extra: Record<string, unknown> = {}) => ({ id, type: 'sticky', x, y, w: 160, h: 120, text: id.toUpperCase(), color: 'yellow', ...extra });
const lay = (id: string, name: string, extra: Record<string, unknown> = {}) => ({ id, name, visible: true, locked: false, ...extra });
const canvasOf = (items: any[], edges: any[] = [], layers?: any[]) => ({ version: layers ? 2 : 1, id: 'c', title: '', items, edges, ...(layers ? { layers } : {}) });

/**
 * 外側のフレーム o（100,100 — 760×460）の中に内側のフレーム i（480,180 — 320×260）。a は o の中（i の外）、b は i の中、z はどのフレームの
 * 外。innerFirst = i を items の先に（後から置いた内側のフレームは一番奥へ入る — 外側 o の方が手前に描かれる）
 */
const nested = (innerFirst = true) => {
    const o = frame('o', 100, 100, 760, 460), i = frame('i', 480, 180, 320, 260);
    return canvasOf([...(innerFirst ? [i, o] : [o, i]), sticky('a', 160, 180), sticky('b', 540, 240), sticky('z', 940, 160)]);
};
const ALL = ['a', 'b', 'i', 'o', 'z'];
/** o の中の何も無い所（a・i の外）・i の中の何も無い所（b の外）・どのフレームの外の何も無い所 */
const IN_O: P = { x: 200, y: 480 };
const IN_I: P = { x: 760, y: 400 };
const OUTSIDE: P = { x: 960, y: 480 };

test.describe('キャンバス: フレームの中の何も無い所をクリックしてもフレームを選べる（spec 20261211-0014）', () => {
    test('FRS-AC-1: フレームの中の何も無い所のクリックでフレームを選び（浮くパネル・青丸・四隅も選んだフレームに出る）、中に置いたものをクリックすればそのもの、フレームの外の何も無い所で外れる。しきい値（3px）の中の揺れはクリック・越えたらドラッグ（D1 の改め: フレームごと動かす）', async ({ page }) => {
        await setup(page, nested());
        await clickWorld(page, IN_O);
        expect(await selection(page)).toEqual({ items: ['o'], edges: [] });
        await expect(itemEl(page, 'o')).toHaveClass(/canvas-item--selected/);
        await expect(page.locator('.canvas-rubber')).toBeHidden();
        // 浮くパネル（フレーム = 角・色・線の種類（spec 20261211-1911-canvas-frame-style-icon-frame D2）・名前・削除・ほかの操作 — round2 D14）・
        // 青丸 4 つ・四隅のハンドル
        await expect(panel(page)).toBeVisible();
        // spec 20261212-1730-canvas-zorder-step-frame-fill D2 / D3: 重なり順（最前面へ・1 つ前へ・1 つ後ろへ・最背面へ）も
        expect(await panelOps(page)).toEqual(['frame-corner', 'frame-color', 'frame-line', 'rename', 'front', 'forward', 'backward', 'back', 'delete', 'more']);
        await expect(page.locator('.canvas-overlay .canvas-connect-handle[data-id="o"]')).toHaveCount(4);
        await expect(page.locator('.canvas-overlay .canvas-resize-handle')).toHaveCount(4);
        // 中に置いたものをクリックすればそのもの（今までどおり）
        await itemEl(page, 'a').click();
        expect(await selected(page)).toEqual(['a']);
        // 内側のフレームの中の何も無い所（外側の o の方が手前に描かれていても内側）。その中の付箋はその付箋
        await clickWorld(page, IN_I);
        expect(await selected(page)).toEqual(['i']);
        await itemEl(page, 'b').click();
        expect(await selected(page)).toEqual(['b']);
        // フレームの外の何も無い所: 外れる（浮くパネルも隠れる）
        await clickWorld(page, OUTSIDE);
        expect(await selected(page)).toEqual([]);
        await expect(panel(page)).toBeHidden();
        // 名前のクリックでも今までどおり選べる
        await page.locator('.canvas-item[data-id="o"] .canvas-frame-label').click();
        expect(await selected(page)).toEqual(['o']);
        await clickWorld(page, OUTSIDE);

        // しきい値の中の揺れ（2px）はクリック: a の左の縁の 1px 外で押して右へ 2px（範囲選択なら a に掛かる）— o だけを選ぶ
        await jitterClick(page, { x: 159, y: 250 }, 2, 1);
        expect(await selected(page)).toEqual(['o']);
        await expect(page.locator('.canvas-rubber')).toBeHidden();
        expect(await posOf(page, ['o', 'a'])).toEqual([[100, 100], [160, 180]]);
        // しきい値を越えたら（4px）ドラッグ: o を選んで中に収まっている a・i・b ごと 4px 動かす（z は外）。範囲選択にはしない（a に掛かっても
        // a を選ばない）。改め: 前の D1 では「今までどおりの範囲選択（押した所のフレームと、掛かった a）・何も動かさない」だった — D1 の改め
        // （選んでいないフレームの中からのドラッグも図形と同じく動かす — FRS-AC-2）に合わせた
        await clickWorld(page, OUTSIDE);
        await jitterClick(page, { x: 159, y: 250 }, 4, 0);
        expect(await selected(page)).toEqual(['o']);
        await expect(page.locator('.canvas-rubber')).toBeHidden();
        expect(await posOf(page, ALL)).toEqual([[164, 180], [544, 240], [484, 180], [104, 100], [940, 160]]);
    });

    test('FRS-AC-1: 選んでいるフレームの中の何も無い所からのドラッグはフレームごと（中に収まっているものも）動き、1 回の undo で戻る。2 つ選んでいるときの中のクリックは選んだまま（読み取り専用では選べるが動かさない）', async ({ page }) => {
        await setup(page, nested());
        const before = await posOf(page, ALL);
        // o と a を選ぶ（中のクリック + a の Shift+クリック）。改め: 前は「選んでいない o の中から範囲選択（a に掛かる）で o と a を選ぶ・
        // 何も動かない」をここで確かめていた — D1 の改めでそのドラッグは o を動かす（FRS-AC-2）ので、2 つを選ぶのはクリックに替えた
        // （選んでいないフレームの中からの範囲選択は Option+ドラッグ — FRS-AC-2）
        await clickWorld(page, IN_O);
        await itemEl(page, 'a').click({ modifiers: ['Shift'] });
        expect(await selected(page)).toEqual(['a', 'o']);
        expect(await posOf(page, ALL)).toEqual(before);
        expect(await page.evaluate(() => (window as any).__testApi.saves.length)).toBe(0);
        // 選んでいるもの（o と a）の 1 つの o の中のクリックは選んだまま（選んでいる item のクリックと同じ — 続けてドラッグで全部動かせる）
        await clickWorld(page, IN_O);
        expect(await selected(page)).toEqual(['a', 'o']);

        // o だけを選んで（中の何も無い所のクリック）、中の何も無い所から +60, +40 ドラッグ: o と中に収まっている a・i・b が一緒に動く（z は外）
        await clickWorld(page, OUTSIDE);
        await clickWorld(page, IN_O);
        expect(await selected(page)).toEqual(['o']);
        await dragWorld(page, IN_O, { x: IN_O.x + 60, y: IN_O.y + 40 }, async () => {
            await expect(page.locator('.canvas-rubber')).toBeHidden();   // 範囲選択にならない
            await expect(panel(page)).toBeHidden();                     // 動かしている間は浮くパネルを隠す（round2 D14）
        });
        expect(await posOf(page, ALL)).toEqual([[220, 220], [600, 280], [540, 220], [160, 140], [940, 160]]);
        expect(await selected(page)).toEqual(['o']);   // 選んだまま
        await expect(panel(page)).toBeVisible();
        await expect.poll(async () => (await page.evaluate(() => (window as any).__testApi.getSaved()))?.items?.find((i: any) => i.id === 'o')?.x).toBe(160);
        // 1 回の undo で全部が戻る
        await page.keyboard.press(`${MOD}+z`);
        await expect.poll(() => posOf(page, ALL)).toEqual(before);

        // 名前で選んだフレームも同じ（中の何も無い所からのドラッグで動く）
        await clickWorld(page, OUTSIDE);
        await page.locator('.canvas-item[data-id="i"] .canvas-frame-label').click();
        expect(await selected(page)).toEqual(['i']);
        await dragWorld(page, IN_I, { x: IN_I.x - 20, y: IN_I.y + 30 });
        expect(await posOf(page, ['i', 'b', 'o', 'a'])).toEqual([[460, 210], [520, 270], [100, 100], [160, 180]]);

        // 読み取り専用（この版より新しい canvas）: 中のクリックで選べるが、選んだフレームの中からドラッグしても動かさない（item と同じ）
        await setup(page, { ...nested(), version: 99 });
        expect(await page.evaluate(() => (window as any).FractalCanvas.isReadOnly())).toBe(true);
        await clickWorld(page, IN_O);
        expect(await selected(page)).toEqual(['o']);
        await dragWorld(page, IN_O, { x: IN_O.x + 60, y: IN_O.y + 40 });
        expect(await posOf(page, ALL)).toEqual(before);
        expect(await selected(page)).toEqual(['o']);
    });

    test('FRS-AC-1: 入れ子のフレームはいちばん内側（置いた順・重なり順によらない）。外側を選んでいるときも、内側の中のクリックは内側を選び、ドラッグは内側を選んで内側ごと動かす（D1 の改め）。一部だけ重なるフレームは手前に描かれている方（レイヤーの順が先）', async ({ page }) => {
        for (const innerFirst of [true, false]) {
            const label = innerFirst ? '内側が奥（外側が手前に描かれる）' : '内側が手前';
            await setup(page, nested(innerFirst));
            await clickWorld(page, IN_I);
            expect(await selected(page), label).toEqual(['i']);
            await clickWorld(page, IN_O);
            expect(await selected(page), label).toEqual(['o']);
            // 内側の名前の上（外側の中）は名前のまま — 内側を選ぶ
            await page.locator('.canvas-item[data-id="i"] .canvas-frame-label').click();
            expect(await selected(page), label).toEqual(['i']);
        }
        // 外側 o を選んでいる: 内側 i の中の何も無い所のクリック（動かさずに離す）は i を選ぶ（中へ入っていける）
        await clickWorld(page, IN_O);
        expect(await selected(page)).toEqual(['o']);
        await clickWorld(page, IN_I);
        expect(await selected(page)).toEqual(['i']);
        // 外側 o を選んでいる: 内側 i の中の何も無い所からのドラッグは i を選んで i ごと（中の b も）動かす（範囲選択にしない — o・a は
        // 動かない）。改め: 前は「o ごと（中の i・a・b も）動かす・o を選んだまま」だった — D1 の改め（押した所のいちばん内側のフレームを、
        // 選んでいなくても図形と同じく選んで動かす。選んでいる o の中の付箋を押してドラッグすればその付箋だけが動くのと同じ）に合わせた。
        // o ごと動かすのは o の中の i の外（IN_O）か名前から — FRS-AC-1 の 2 本目
        await clickWorld(page, IN_O);
        expect(await selected(page)).toEqual(['o']);
        await dragWorld(page, IN_I, { x: IN_I.x + 30, y: IN_I.y + 20 }, async () => {
            await expect(page.locator('.canvas-rubber')).toBeHidden();
        });
        expect(await posOf(page, ALL)).toEqual([[160, 180], [570, 260], [510, 200], [100, 100], [940, 160]]);
        expect(await selected(page)).toEqual(['i']);

        // 一部だけ重なる 2 つ（p・q — どちらも相手を含まない）: 重なった所は手前に描かれている方
        const overlap: P = { x: 350, y: 250 };
        const pq = (order: 'pq' | 'qp', layers?: boolean) => {
            const p = frame('p', 100, 100, 300, 220, layers ? { layer: 'L2' } : {}), q = frame('q', 300, 150, 300, 220);
            return canvasOf(order === 'pq' ? [p, q] : [q, p], [], layers ? [lay('L1', '背景'), lay('L2', '前面')] : undefined);
        };
        await setup(page, pq('pq'));
        await clickWorld(page, overlap);
        expect(await selected(page)).toEqual(['q']);
        await setup(page, pq('qp'));
        await clickWorld(page, overlap);
        expect(await selected(page)).toEqual(['p']);
        // 手前のレイヤー（L2）の p は items の並びが先でも手前
        await setup(page, pq('pq', true));
        await clickWorld(page, overlap);
        expect(await selected(page)).toEqual(['p']);
        // 重ならない所はそれぞれ
        await clickWorld(page, { x: 150, y: 280 });
        expect(await selected(page)).toEqual(['p']);
        await clickWorld(page, { x: 550, y: 330 });
        expect(await selected(page)).toEqual(['q']);
    });

    test('FRS-AC-1: ロック・非表示のレイヤーのフレームは中をクリックしても選ばない（外側に選べるフレームがあればそれ）。外側のフレームと一緒にも動かさない', async ({ page }) => {
        await setup(page, canvasOf([
            frame('o', 60, 60, 520, 360),                               // 背景のレイヤーの外側のフレーム
            frame('lk', 100, 100, 200, 160, { layer: 'L2' }),          // o の中のロックのフレーム
            frame('hd', 320, 100, 200, 160, { layer: 'L3' }),          // o の中の非表示のフレーム
            frame('lk2', 620, 60, 200, 140, { layer: 'L2' }),          // どのフレームの外のロックのフレーム
            frame('hd2', 620, 260, 200, 140, { layer: 'L3' }),         // どのフレームの外の非表示のフレーム
        ], [], [lay('L1', '背景'), lay('L2', '固定', { locked: true }), lay('L3', '隠す', { visible: false })]));
        // ロックの lk の中: lk は選ばず、外側の o（下に見えているもの — ロックの item の下を押すのと同じ）
        await clickWorld(page, { x: 200, y: 200 });
        expect(await selected(page)).toEqual(['o']);
        await clickWorld(page, { x: 900, y: 500 });
        expect(await selected(page)).toEqual([]);
        // 非表示の hd の中: hd は選ばず o
        await clickWorld(page, { x: 420, y: 200 });
        expect(await selected(page)).toEqual(['o']);
        // 外側に選べるフレームが無い: 何も選ばない（何も無い所のまま）
        await clickWorld(page, { x: 720, y: 130 });
        expect(await selected(page)).toEqual([]);
        await clickWorld(page, { x: 720, y: 330 });
        expect(await selected(page)).toEqual([]);
        // Cmd+A・Tab でも選ばない（今までどおり — spec 20261207-1141-canvas-layers D4 / D5）
        await page.keyboard.press(`${MOD}+a`);
        expect(await selected(page)).toEqual(['o']);
        await page.keyboard.press('Escape');
        // o を選んでロックの lk の中からドラッグ: o は動き、ロック・非表示のフレームは一緒に動かない
        await clickWorld(page, { x: 200, y: 200 });
        await dragWorld(page, { x: 200, y: 200 }, { x: 240, y: 230 });
        expect(await posOf(page, ['o', 'lk', 'hd'])).toEqual([[100, 90], [100, 100], [320, 100]]);
    });

    test('FRS-AC-1: 右クリックは、選んでいるフレームの中の何も無い所 = フレーム（選んだもの）の縦のメニュー、選んでいないフレームの中 = 今までどおり置くものの横のメニュー（選ばない — 選ぶとそこへ置ける）', async ({ page }) => {
        await setup(page, canvasOf([frame('f', 100, 100, 500, 340), sticky('s', 140, 160), sticky('z', 700, 160)]));
        const spot: P = { x: 400, y: 380 };
        // 選んでいないフレームの中: 置くものの横のメニュー（選ばない）。付箋を選ぶとそこを真ん中にして置く（フレームの中へ）
        await clickWorld(page, spot, { button: 'right' });
        await expect(insertMenu(page)).toBeVisible();
        await expect(insertMenu(page)).toHaveClass(/canvas-context-menu--bar/);
        expect(await selected(page)).toEqual([]);
        await insertMenu(page).locator('[data-canvas-menu="insert-sticky"]').click();
        await expect(page.locator('.canvas-item--editing .canvas-item-text')).toBeFocused();
        await page.keyboard.press('Escape');
        const d = await doc(page);
        const placed = d.items.find((it: any) => !['f', 's', 'z'].includes(it.id));
        expect(placed).toMatchObject({ type: 'sticky' });
        expect(placed.x + placed.w / 2).toBe(spot.x);
        expect(placed.y + placed.h / 2).toBe(spot.y);
        await clickWorld(page, { x: 900, y: 500 });
        expect(await selected(page)).toEqual([]);

        // 中のクリックで選んだフレームの中の右クリック: フレームの縦のメニュー（レイヤーが 1 枚でも — 選んでいる item の上と同じ）。選んだまま
        await clickWorld(page, { x: 520, y: 140 });
        expect(await selected(page)).toEqual(['f']);
        await clickWorld(page, { x: 520, y: 140 }, { button: 'right' });
        await expect(itemMenu(page)).toBeVisible();
        await expect(itemMenu(page)).not.toHaveClass(/canvas-context-menu--bar/);
        await expect(insertMenu(page)).toHaveCount(0);
        // spec 20261211-1911-canvas-frame-style-icon-frame D2: フレームの角・線の種類・色…（浮くパネルと同じ項目）が先頭に
        // spec 20261212-1730-canvas-zorder-step-frame-fill D2 / D3: 最後に重なり順
        expect(await menuIds(page)).toEqual(['frame-corner-round', 'frame-corner-square', 'frame-line-dashed', 'frame-line-solid', 'frame-color', 'place-link', 'copy-image', 'save-image', 'front', 'forward', 'backward', 'back']);
        expect(await selected(page)).toEqual(['f']);
        await page.keyboard.press('Escape');
        await expect(itemMenu(page)).toHaveCount(0);
        expect(await selected(page)).toEqual(['f']);

        // レイヤーが 2 枚から: 選んでいないフレームの中は横のメニュー（選ばない）、選んだフレームの中は「レイヤーへ移す」の入った縦のメニュー
        await setup(page, canvasOf([frame('f', 100, 100, 500, 340), sticky('s', 140, 160)], [], [lay('L1', '背景'), lay('L2', '前面')]));
        await clickWorld(page, spot, { button: 'right' });
        await expect(insertMenu(page)).toHaveClass(/canvas-context-menu--bar/);
        expect(await selected(page)).toEqual([]);
        await page.keyboard.press('Escape');
        await clickWorld(page, spot);
        expect(await selected(page)).toEqual(['f']);
        await clickWorld(page, spot, { button: 'right' });
        await expect(itemMenu(page)).toBeVisible();
        // spec 20261211-1911-canvas-frame-style-icon-frame D2: フレームの角・線の種類の見出しが先に（その後に今までどおり「レイヤーへ移す」）
        await expect(itemMenu(page).locator('.canvas-context-menu-header')).toHaveText(['角', '線の種類', 'レイヤーへ移す']);
        expect(await selected(page)).toEqual(['f']);
    });

    test('FRS-AC-1: 名前のダブルクリックは名前を書く・中の何も無い所のダブルクリックは今までどおり付箋を作る。中のクリックで選んだフレームの青丸・Shift+クリック（足す・外す）・Shift+ドラッグ（選んだフレームは Shift で動かす・選んでいないフレームの中からはフレームを足して Shift で動かす — D1 の改め）・Cmd+A・Tab も今までどおり', async ({ page }) => {
        await setup(page, canvasOf([frame('f', 100, 100, 500, 340), sticky('s', 140, 160), sticky('z', 700, 160)]));
        // 名前のダブルクリック: 名前を書く
        await page.locator('.canvas-item[data-id="f"] .canvas-frame-label').dblclick();
        await expect(page.locator('.canvas-item[data-id="f"].canvas-item--editing .canvas-frame-label')).toBeFocused();
        await page.keyboard.press('End');
        await page.keyboard.type('2');
        await page.keyboard.press('Escape');
        await expect(page.locator('.canvas-item--editing')).toHaveCount(0);
        await expect.poll(async () => (await doc(page)).items.find((i: any) => i.id === 'f').text).toBe('F2');
        // 中の何も無い所のダブルクリック: そこに付箋を作って書き始める（フレームの名前は書かない）
        const ds = await screenOf(page, { x: 400, y: 380 });
        await page.mouse.dblclick(ds.x, ds.y);
        await expect(page.locator('.canvas-item--sticky.canvas-item--editing .canvas-item-text')).toBeFocused();
        await page.keyboard.type('new');
        await page.keyboard.press('Escape');
        await expect.poll(async () => (await doc(page)).items.filter((i: any) => i.type === 'sticky').map((i: any) => i.text).sort()).toEqual(['S', 'Z', 'new']);
        expect((await doc(page)).items.find((i: any) => i.id === 'f').text).toBe('F2');
        const created = (await doc(page)).items.find((i: any) => i.text === 'new').id as string;

        // 中のクリックで選んだフレームの右の青丸をクリック: その向きに足す候補（round2 D13）
        await clickWorld(page, { x: 520, y: 140 });
        expect(await selected(page)).toEqual(['f']);
        await page.locator('.canvas-connect-handle--right[data-id="f"]').click();
        await expect(page.locator('.canvas-connect-menu')).toBeVisible();
        await page.keyboard.press('Escape');
        await expect(page.locator('.canvas-connect-menu')).toHaveCount(0);

        // Shift+クリック: 中の何も無い所で足す・もう一度で外す（選んでいる item の Shift+クリックと同じ）
        await itemEl(page, 'z').click();
        expect(await selected(page)).toEqual(['z']);
        await clickWorld(page, { x: 520, y: 140 }, { shift: true });
        expect(await selected(page)).toEqual(['f', 'z']);
        await clickWorld(page, { x: 520, y: 140 }, { shift: true });
        expect(await selected(page)).toEqual(['z']);
        await clickWorld(page, { x: 520, y: 140 }, { shift: true });
        expect(await selected(page)).toEqual(['f', 'z']);
        // 2 つ選んでいるときの中のクリック（動かさない）は選んだまま（選んでいる item のクリックと同じ）・中からのドラッグは 2 つとも動かす
        await clickWorld(page, { x: 520, y: 140 });
        expect(await selected(page)).toEqual(['f', 'z']);
        await dragWorld(page, { x: 520, y: 140 }, { x: 540, y: 150 });
        expect(await posOf(page, ['f', 's', 'z'])).toEqual([[120, 110], [160, 170], [720, 170]]);

        // Shift+ドラッグ: 選んでいるフレームの中から = Shift で動かす（線が無ければ横だけ / 縦だけ — item の Shift のドラッグと同じ・中に
        // 収まっているものも一緒）。選んでいないフレームの中から（z を選んでいる）= フレームを足して、選んだもの全部（z と f・中の s と
        // 作った付箋）を Shift で動かす（横だけ — 動かし始めた向き）。改め: 前は「選んでいないフレームの中から = 足す範囲選択（f と作った
        // 付箋も選ぶ・何も動かさない）」だった — D1 の改め（選んでいない図形の Shift+ドラッグと同じ — FRS-AC-2）に合わせた。斜め 45° 近く
        // だった動かし方（-150, -140）は、向きがはっきり横の（-120, -30）に替えた。足す範囲選択は Option+Shift+ドラッグ（FRS-AC-2）
        await clickWorld(page, { x: 900, y: 500 });
        await clickWorld(page, { x: 540, y: 150 });
        expect(await selected(page)).toEqual(['f']);
        await page.keyboard.down('Shift');
        await dragWorld(page, { x: 540, y: 150 }, { x: 580, y: 162 });
        await page.keyboard.up('Shift');
        expect(await posOf(page, ['f', 's', created, 'z'])).toEqual([[160, 110], [200, 170], [380, 330], [720, 170]]);
        expect(await selected(page)).toEqual(['f']);
        await itemEl(page, 'z').click();
        await page.keyboard.down('Shift');
        await dragWorld(page, { x: 600, y: 440 }, { x: 480, y: 410 });
        await page.keyboard.up('Shift');
        expect(await selected(page)).toEqual(['f', 'z']);
        expect(await posOf(page, ['f', 's', created, 'z'])).toEqual([[40, 110], [80, 170], [260, 330], [600, 170]]);

        // Cmd+A: フレームも入る。Tab: 中のクリックで選んだフレームから次の item へ
        await page.keyboard.press(`${MOD}+a`);
        expect(await selected(page)).toEqual(['f', created, 's', 'z'].sort());
        await page.keyboard.press('Escape');
        expect(await selected(page)).toEqual([]);
        // （上で f が左へ 120 動いた — 前の点 (540, 150) は f の右の縁の上になったので、f の中の (500, 150)）
        await clickWorld(page, { x: 500, y: 150 });
        expect(await selected(page)).toEqual(['f']);
        await page.keyboard.press('Tab');
        expect(await selected(page)).toEqual(['s']);
        await page.keyboard.press('Shift+Tab');
        expect(await selected(page)).toEqual(['f']);
    });

    test('FRS-AC-2: 選んでいないフレームの中の何も無い所を押してそのままドラッグすると、フレームを選んで中に収まっているものごと動く（図形と同じ — 範囲選択にしない・動かしている間は浮くパネルを隠す）。1 回の undo で全部が戻る。入れ子は内側のフレーム・ほかを選んでいてもそのフレームだけ・読み取り専用では選ぶだけ', async ({ page }) => {
        await setup(page, nested());
        const before = await posOf(page, ALL);
        const undoBtn = page.locator('[data-canvas-action="undo"]');
        await expect(undoBtn).toBeDisabled();
        // 何も選んでいない: o の中の何も無い所（a の左上）から +60, +60（範囲選択なら a に掛かる所まで）。押した時に o を選び（図形と同じ）、
        // o と中に収まっている a・i・b が一緒に動く（z は外）。範囲の枠は出ず、動かしている間は浮くパネルを隠す
        await dragWorld(page, { x: 130, y: 130 }, { x: 190, y: 190 }, async () => {
            await expect(page.locator('.canvas-rubber')).toBeHidden();
            await expect(panel(page)).toBeHidden();
            expect(await selected(page)).toEqual(['o']);
        });
        expect(await posOf(page, ALL)).toEqual([[220, 240], [600, 300], [540, 240], [160, 160], [940, 160]]);
        expect(await selected(page)).toEqual(['o']);
        await expect(panel(page)).toBeVisible();
        expect(await panelOps(page)).toEqual(['frame-corner', 'frame-color', 'frame-line', 'rename', 'front', 'forward', 'backward', 'back', 'delete', 'more']);   // spec 20261211-1911 D2・20261212-1730 D2 / D3
        await expect.poll(async () => (await page.evaluate(() => (window as any).__testApi.getSaved()))?.items?.find((i: any) => i.id === 'o')?.x).toBe(160);
        // 1 回の undo で全部が戻る（ほかの 1 歩は無い — undo のボタンが押せなくなる）
        await expect(undoBtn).toBeEnabled();
        await page.keyboard.press(`${MOD}+z`);
        await expect.poll(() => posOf(page, ALL)).toEqual(before);
        await expect(undoBtn).toBeDisabled();

        // 入れ子（D2）: 何も選んでいないときの内側 i の中からのドラッグは i を選んで i ごと（中の b も）動かす（外側の o・a は動かない）
        await clickWorld(page, OUTSIDE);
        expect(await selected(page)).toEqual([]);
        await dragWorld(page, IN_I, { x: IN_I.x - 20, y: IN_I.y + 30 });
        expect(await selected(page)).toEqual(['i']);
        expect(await posOf(page, ALL)).toEqual([[160, 180], [520, 270], [460, 210], [100, 100], [940, 160]]);
        // ほかのもの（z）を選んでいても: o の中からのドラッグは o だけを選んで o ごと動かす（z は動かない — 選んでいない図形を押したのと同じ）
        await itemEl(page, 'z').click();
        expect(await selected(page)).toEqual(['z']);
        await dragWorld(page, IN_O, { x: IN_O.x + 10, y: IN_O.y - 20 });
        expect(await selected(page)).toEqual(['o']);
        expect(await posOf(page, ALL)).toEqual([[170, 160], [530, 250], [470, 190], [110, 80], [940, 160]]);

        // 読み取り専用（この版より新しい canvas）: 選んでいないフレームの中からのドラッグは選ぶだけ（動かさない・範囲選択にもしない — item と同じ）
        await setup(page, { ...nested(), version: 99 });
        expect(await page.evaluate(() => (window as any).FractalCanvas.isReadOnly())).toBe(true);
        await dragWorld(page, { x: 130, y: 130 }, { x: 190, y: 190 }, async () => {
            await expect(page.locator('.canvas-rubber')).toBeHidden();
        });
        expect(await selected(page)).toEqual(['o']);
        expect(await posOf(page, ALL)).toEqual(before);
    });

    test('FRS-AC-2: 選んでいないフレームの中からの Shift+ドラッグは横だけ / 縦だけ（動かし始めた向き — 図形の Shift+ドラッグと同じ。中のものも一緒・1 回の undo）。ほかを選んでいればフレームを足して一緒に動かす。Shift で押して 8px 未満の揺れで離したら足すだけ（動かさない）', async ({ page }) => {
        const r = { id: 'r', type: 'shape', shape: 'rect', x: 700, y: 400, w: 160, h: 100, text: 'R', color: 'blue' };
        await setup(page, canvasOf([frame('f', 100, 100, 500, 340), sticky('s', 140, 160), sticky('z', 700, 160), r]));
        const pos = () => posOf(page, ['f', 's', 'z', 'r']);
        const EMPTY: P = { x: 1000, y: 320 };   // どのフレーム・item の外
        // 図形 r の Shift+ドラッグ（横に動かし始めて、そのあと下へ — 横だけ）
        await withKeys(page, ['Shift'], () => dragThrough(page, { x: 780, y: 450 }, [{ x: 800, y: 456 }, { x: 830, y: 500 }, { x: 850, y: 520 }]));
        expect(await pos()).toEqual([[100, 100], [140, 160], [700, 160], [770, 400]]);
        await clickWorld(page, EMPTY);
        expect(await selected(page)).toEqual([]);
        // 選んでいないフレーム f の中の何も無い所から同じ動かし方: f を選んで、f と中の s が横だけ動く（z・r は動かない）
        await withKeys(page, ['Shift'], () => dragThrough(page, { x: 400, y: 380 }, [{ x: 420, y: 386 }, { x: 450, y: 430 }, { x: 470, y: 450 }]));
        expect(await selected(page)).toEqual(['f']);
        expect(await pos()).toEqual([[170, 100], [210, 160], [700, 160], [770, 400]]);
        // 1 回の undo で f と s が戻る（r の動きはその前の 1 歩のまま）
        await page.keyboard.press(`${MOD}+z`);
        await expect.poll(pos).toEqual([[100, 100], [140, 160], [700, 160], [770, 400]]);
        // 縦に動かし始めたら縦だけ
        await clickWorld(page, EMPTY);
        await withKeys(page, ['Shift'], () => dragThrough(page, { x: 400, y: 380 }, [{ x: 406, y: 400 }, { x: 440, y: 420 }, { x: 470, y: 440 }]));
        expect(await selected(page)).toEqual(['f']);
        expect(await pos()).toEqual([[100, 160], [140, 220], [700, 160], [770, 400]]);
        // ほかのもの（z）を選んでいる: Shift で f を足して、z と f（中の s も）が一緒に横だけ動く（選んでいない図形の Shift+ドラッグと同じ）
        await clickWorld(page, EMPTY);
        await itemEl(page, 'z').click();
        await withKeys(page, ['Shift'], () => dragThrough(page, { x: 400, y: 450 }, [{ x: 380, y: 446 }, { x: 350, y: 470 }, { x: 340, y: 480 }]));
        expect(await selected(page)).toEqual(['f', 'z']);
        expect(await pos()).toEqual([[40, 160], [80, 220], [640, 160], [770, 400]]);
        // Shift で押して 8px 未満（5px）の揺れで離した: f を足すだけ（今までの Shift+クリック — 何も動かさない・保存しない）
        await expect.poll(async () => (await page.evaluate(() => (window as any).__testApi.getSaved()))?.items?.find((i: any) => i.id === 'f')?.x).toBe(40);
        const savesBefore = await page.evaluate(() => (window as any).__testApi.saves.length);
        await clickWorld(page, EMPTY);
        await itemEl(page, 'z').click();
        await withKeys(page, ['Shift'], () => jitterClick(page, { x: 400, y: 450 }, 5, 0));
        expect(await selected(page)).toEqual(['f', 'z']);
        expect(await pos()).toEqual([[40, 160], [80, 220], [640, 160], [770, 400]]);
        await page.waitForTimeout(400);
        expect(await page.evaluate(() => (window as any).__testApi.saves.length)).toBe(savesBefore);
    });

    test('FRS-AC-2: Option（Alt）+ドラッグはフレームの中の範囲選択（範囲の枠が出て、掛かった中のものを選ぶ — 押した所を囲むフレームは入れ子の外側も選ばない・何も動かさない）。中のフレームには掛かれば選ぶ。Option+Shift+ドラッグは足す。Option+クリックは何も無い所のクリック（外す）。中に置いたものの Option+ドラッグは今までどおり動かす', async ({ page }) => {
        await setup(page, nested());
        const before = await posOf(page, ALL);
        // o の中の何も無い所から（a に掛かる）: 範囲の枠が出て a だけを選ぶ（押した所を囲む o は選ばない）。動かしている間は浮くパネルを隠す
        await withKeys(page, ['Alt'], () => dragWorld(page, { x: 130, y: 130 }, { x: 340, y: 330 }, async () => {
            await expect(page.locator('.canvas-rubber')).toBeVisible();
            await expect(panel(page)).toBeHidden();
            expect(await selected(page)).toEqual(['a']);
        }));
        await expect(page.locator('.canvas-rubber')).toBeHidden();
        expect(await selected(page)).toEqual(['a']);
        await expect(panel(page)).toBeVisible();
        // 内側 i の中から（b に掛かる）: b だけ（i も、i を囲む o も選ばない）
        await withKeys(page, ['Alt'], () => dragWorld(page, { x: 500, y: 200 }, { x: 600, y: 300 }));
        expect(await selected(page)).toEqual(['b']);
        // o の中から内側のフレーム i に掛かる: i を選ぶ（中のフレームは o の中のもの — o は選ばない）
        await withKeys(page, ['Alt'], () => dragWorld(page, { x: 200, y: 480 }, { x: 600, y: 420 }));
        expect(await selected(page)).toEqual(['i']);
        // Option+Shift+ドラッグ: 足す範囲選択（選んでいた i はそのまま・掛かった b を足す）
        await withKeys(page, ['Alt', 'Shift'], () => dragWorld(page, { x: 500, y: 200 }, { x: 600, y: 300 }));
        expect(await selected(page)).toEqual(['b', 'i']);
        // ここまで何も動かさない・保存しない
        expect(await posOf(page, ALL)).toEqual(before);
        expect(await page.evaluate(() => (window as any).__testApi.saves.length)).toBe(0);
        // Option+クリック（動かさない）: フレームの中も何も無い所のクリック — 外す（フレームを選ばない）
        await withKeys(page, ['Alt'], () => clickWorld(page, IN_O));
        expect(await selected(page)).toEqual([]);
        // 中に置いた a の Option+ドラッグは今までどおり a を選んで動かす（o は動かない）
        await withKeys(page, ['Alt'], () => dragWorld(page, { x: 240, y: 240 }, { x: 260, y: 250 }));
        expect(await selected(page)).toEqual(['a']);
        expect(await posOf(page, ['a', 'o'])).toEqual([[180, 190], [100, 100]]);
    });
});
