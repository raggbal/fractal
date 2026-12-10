/**
 * canvas-frame-select.spec.ts — フレームの中の何も無い所をクリックしてもフレームを選べる（spec 20261211-0014-canvas-frame-click-select）
 *
 * - FRS-AC-1（D1）: フレームの中の何も無い所（中に置いたものの上ではない所）のクリックでフレームを選ぶ（押して動かさずに — ドラッグの
 *   しきい値の中の揺れもクリック）。そこからのドラッグは今までどおり範囲選択。選んでいるフレームの中の何も無い所からのドラッグはフレームごと
 *   （中に収まっているものも — 今のフレームの動かし方）動き、1 回の undo で戻る。中に置いたものをクリックすればそのもの
 * - FRS-AC-1（D2）: 入れ子のフレームはいちばん内側（置いた順・重なり順によらない — 置いたフレームは一番奥へ入るので、後から置いた内側の
 *   フレームは外側より奥に描かれる）。一部だけ重なるフレームは手前のもの。ロック・非表示のレイヤーのフレームは選ばない（外側の選べる
 *   フレームがあればそれ）
 * - FRS-AC-1（エッジケース）: 右クリック（選んでいるフレームの中 = フレームの縦のメニュー・選んでいないフレームの中 = 今までどおり置くものの
 *   横のメニュー）・名前のダブルクリック（名前を書く）・中のダブルクリック（付箋を作る）・青丸・浮くパネル・Shift+クリック（足す・外す）・
 *   Shift+ドラッグ（選んだフレームは item と同じく Shift で動かす）・Cmd+A・Tab も、選んだフレームに対して今までどおり。読み取り専用では
 *   選べるが動かさない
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
    test('FRS-AC-1: フレームの中の何も無い所のクリックでフレームを選び（浮くパネル・青丸・四隅も選んだフレームに出る）、中に置いたものをクリックすればそのもの、フレームの外の何も無い所で外れる。しきい値（3px）の中の揺れはクリック・越えたら範囲選択', async ({ page }) => {
        await setup(page, nested());
        await clickWorld(page, IN_O);
        expect(await selection(page)).toEqual({ items: ['o'], edges: [] });
        await expect(itemEl(page, 'o')).toHaveClass(/canvas-item--selected/);
        await expect(page.locator('.canvas-rubber')).toBeHidden();
        // 浮くパネル（フレーム = 名前・削除・ほかの操作 — round2 D14）・青丸 4 つ・四隅のハンドル
        await expect(panel(page)).toBeVisible();
        expect(await panelOps(page)).toEqual(['rename', 'delete', 'more']);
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
        // しきい値を越えたら（4px）今までどおりの範囲選択（押した所のフレームと、掛かった a）。何も動かさない
        await clickWorld(page, OUTSIDE);
        await jitterClick(page, { x: 159, y: 250 }, 4, 0);
        expect(await selected(page)).toEqual(['a', 'o']);
        expect(await posOf(page, ALL)).toEqual([[160, 180], [540, 240], [480, 180], [100, 100], [940, 160]]);
    });

    test('FRS-AC-1: 選んでいないフレームの中からのドラッグは範囲選択（フレームは動かない）。選んでいるフレームの中の何も無い所からのドラッグはフレームごと（中に収まっているものも）動き、1 回の undo で戻る（読み取り専用では選べるが動かさない）', async ({ page }) => {
        await setup(page, nested());
        const before = await posOf(page, ALL);
        // 選んでいない o の中から範囲選択（a に掛かる）: 範囲の枠が出て、押した所の o と a を選ぶ。何も動かない
        await dragWorld(page, { x: 130, y: 130 }, { x: 340, y: 330 }, async () => {
            await expect(page.locator('.canvas-rubber')).toBeVisible();
        });
        await expect(page.locator('.canvas-rubber')).toBeHidden();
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

    test('FRS-AC-1: 入れ子のフレームはいちばん内側（置いた順・重なり順によらない）。外側を選んでいるときの内側の中のクリックは内側を選び、ドラッグは外側ごと動かす。一部だけ重なるフレームは手前に描かれている方（レイヤーの順が先）', async ({ page }) => {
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
        // 外側 o を選んでいる: 内側 i の中の何も無い所からのドラッグは o ごと（中の i・a・b も）動かす（範囲選択にしない）
        await clickWorld(page, IN_O);
        await dragWorld(page, IN_I, { x: IN_I.x + 30, y: IN_I.y + 20 }, async () => {
            await expect(page.locator('.canvas-rubber')).toBeHidden();
        });
        expect(await posOf(page, ALL)).toEqual([[190, 200], [570, 260], [510, 200], [130, 120], [940, 160]]);
        expect(await selected(page)).toEqual(['o']);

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
        expect(await menuIds(page)).toEqual(['place-link', 'copy-image', 'save-image']);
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
        await expect(itemMenu(page).locator('.canvas-context-menu-header')).toHaveText(['レイヤーへ移す']);
        expect(await selected(page)).toEqual(['f']);
    });

    test('FRS-AC-1: 名前のダブルクリックは名前を書く・中の何も無い所のダブルクリックは今までどおり付箋を作る。中のクリックで選んだフレームの青丸・Shift+クリック（足す・外す）・Shift+ドラッグ（選んだフレームは Shift で動かす・選んでいないフレームの中は足す範囲選択）・Cmd+A・Tab も今までどおり', async ({ page }) => {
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
        // 収まっているものも一緒）。選んでいないフレームの中から = 足す範囲選択（今までどおり）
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
        await dragWorld(page, { x: 600, y: 440 }, { x: 450, y: 300 });
        await page.keyboard.up('Shift');
        expect(await selected(page)).toEqual([created, 'f', 'z'].sort());
        expect(await posOf(page, ['f', 'z'])).toEqual([[160, 110], [720, 170]]);

        // Cmd+A: フレームも入る。Tab: 中のクリックで選んだフレームから次の item へ
        await page.keyboard.press(`${MOD}+a`);
        expect(await selected(page)).toEqual(['f', created, 's', 'z'].sort());
        await page.keyboard.press('Escape');
        expect(await selected(page)).toEqual([]);
        await clickWorld(page, { x: 540, y: 150 });
        expect(await selected(page)).toEqual(['f']);
        await page.keyboard.press('Tab');
        expect(await selected(page)).toEqual(['s']);
        await page.keyboard.press('Shift+Tab');
        expect(await selected(page)).toEqual(['f']);
    });
});
