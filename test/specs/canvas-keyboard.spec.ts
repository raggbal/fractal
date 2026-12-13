/**
 * canvas-keyboard.spec.ts — キャンバスをキーボードだけで描く（spec 20261207-0011-canvas-round2 D7 / D8 / R2-AC-6）
 *
 * - 矢印 = 10px・Shift+矢印 = 50px。押し続け（keydown の repeat）は 1 回の undo
 * - Cmd+矢印（Windows・Linux は Ctrl）= その向きに足す候補 → ↑↓・Enter で作り、元から矢印でつながり、新しいものが選ばれる
 *   （付箋・テキストはそのまま文字の入力。Esc で書くのをやめて選んだまま → 続けて Cmd+矢印）。Cmd を押したまま 2 つの矢印 = 斜め
 * - 置く所は元から 60px あけて、重なればさらに先へ（D8）
 * - Option+矢印 = その向きのいちばん近い item・Tab / Shift+Tab = 次 / 前の item・Enter = 文字を書く・Esc = 選んだまま
 * - canvas が処理したキーだけ外へ流さない（L-20261202-key-routing-across-panes）・IME の変換中は何もしない
 *
 * ハーネス: test/build-standalone-canvas.js → test/html/standalone-canvas.html（本物の canvas.js / canvas-model.js）
 */
import { test, expect, Page } from '@playwright/test';

const MOD = process.platform === 'darwin' ? 'Meta' : 'Control';

async function setup(page: Page, data: unknown = '') {
    await page.goto('/standalone-canvas.html');
    await page.waitForFunction(() => (window as any).__testApi?.ready);
    await page.evaluate((d) => { (window as any).__testApi.initCanvas(d); }, data as any);
}

const saved = (page: Page) => page.evaluate(() => (window as any).__testApi.getSaved());
const doc = (page: Page) => page.evaluate(() => (window as any).FractalCanvas.getDoc());
const selection = (page: Page): Promise<{ items: string[]; edges: string[] }> => page.evaluate(() => (window as any).FractalCanvas.getSelection());
const undoDepth = (page: Page) => page.evaluate(() => (document.querySelector('[data-canvas-action="undo"]') as HTMLButtonElement).disabled);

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

const sticky = (id: string, x: number, y: number, text = id) => ({ id, type: 'sticky', x, y, w: 160, h: 120, text, color: 'yellow' });
const canvasOf = (items: any[], edges: any[] = []) => ({ version: 1, id: 'c', title: '', items, edges });

const menu = (page: Page) => page.locator('.canvas-connect-menu');
const itemPos = async (page: Page, id: string) => {
    const it = (await doc(page)).items.find((i: any) => i.id === id);
    return it ? { x: it.x, y: it.y } : null;
};

test.describe('canvas のキーボード（round2）', () => {
    test('R2-AC-6: 矢印で 10px・Shift+矢印で 50px 動き、押し続け（repeat）は 1 回の undo にまとまる。選んでいないときの矢印は外へ通す', async ({ page }) => {
        await setup(page, canvasOf([sticky('a', 100, 100)]));
        await recordWindowKeys(page);
        await page.locator('.canvas-item[data-id="a"]').click();
        await page.keyboard.press('ArrowRight');
        await expect.poll(async () => (await saved(page))?.items?.[0]?.x).toBe(110);
        await page.keyboard.press('Shift+ArrowDown');
        await expect.poll(async () => (await saved(page))?.items?.[0]?.y).toBe(150);
        // 押し続け: 最初の keydown + repeat 4 回 = 5 回 × 10px。undo は 1 回で押す前（x 110）へ
        await page.keyboard.down('ArrowLeft');
        for (let i = 0; i < 4; i++) { await page.keyboard.down('ArrowLeft'); }
        await page.keyboard.up('ArrowLeft');
        await expect.poll(async () => (await saved(page))?.items?.[0]?.x).toBe(60);
        await page.keyboard.press(`${MOD}+z`);
        await expect.poll(async () => itemPos(page, 'a')).toEqual({ x: 110, y: 150 });
        await page.keyboard.press(`${MOD}+z`);
        await expect.poll(async () => itemPos(page, 'a')).toEqual({ x: 110, y: 100 });
        await page.keyboard.press(`${MOD}+z`);
        await expect.poll(async () => itemPos(page, 'a')).toEqual({ x: 100, y: 100 });
        expect(await undoDepth(page)).toBe(true);
        // 押し直し（repeat でない keydown）はそれぞれ 1 歩
        await page.keyboard.press('ArrowDown');
        await page.keyboard.press('ArrowDown');
        await expect.poll(async () => itemPos(page, 'a')).toEqual({ x: 100, y: 120 });
        await page.keyboard.press(`${MOD}+z`);
        await expect.poll(async () => itemPos(page, 'a')).toEqual({ x: 100, y: 110 });
        // canvas が処理したキーは外へ流さない
        expect(await winKeys(page)).toEqual([]);
        // 選んでいない: 矢印は canvas が処理しない — 外へ通す（動かさない）
        await page.locator('.canvas-root').focus();
        await page.evaluate(() => (window as any).FractalCanvas.focusItem('a'));
        await page.keyboard.press('Escape');
        expect((await selection(page)).items).toEqual([]);
        await page.keyboard.press('ArrowRight');
        expect(await winKeys(page)).toContain('ArrowRight');
        expect(await itemPos(page, 'a')).toEqual({ x: 100, y: 110 });
    });

    test('R2-AC-6: Cmd+矢印 → Enter → 文字 → Esc → Cmd+矢印 を 5 回つなぐと、60px あけて置かれ・つながり・新しいものが選ばれる（キーボードだけ）', async ({ page }) => {
        await setup(page, canvasOf([sticky('a', 100, 100, 'A')]));
        await recordWindowKeys(page);
        await page.locator('.canvas-root').focus();
        await page.keyboard.press('Tab');   // 最初の item（a）を選ぶ
        expect(await selection(page)).toEqual({ items: ['a'], edges: [] });
        const steps: Array<{ key: string; x: number; y: number }> = [
            { key: 'ArrowRight', x: 320, y: 100 },
            { key: 'ArrowDown', x: 320, y: 280 },
            { key: 'ArrowLeft', x: 100, y: 280 },
            { key: 'ArrowDown', x: 100, y: 460 },
            { key: 'ArrowRight', x: 320, y: 460 },
        ];
        const ids: string[] = ['a'];
        for (let i = 0; i < steps.length; i++) {
            await page.keyboard.press(`${MOD}+${steps[i].key}`);
            await expect(menu(page)).toBeVisible();
            await expect(menu(page)).toHaveAttribute('role', 'menu');
            // 最初の候補（付箋）に focus — Enter ですぐ作れる。仮の線が置く所まで出る
            await expect(menu(page).locator('[role="menuitem"]').first()).toBeFocused();
            expect(await page.locator('.canvas-edge-temp').getAttribute('d')).toMatch(/^M/);
            await page.keyboard.press('Enter');
            await expect(menu(page)).toHaveCount(0);
            // 付箋はそのまま文字の入力
            await expect(page.locator('.canvas-item--editing .canvas-item-text')).toBeFocused();
            await page.keyboard.type(`n${i + 1}`);
            await page.keyboard.press('Escape');
            await expect(page.locator('.canvas-item--editing')).toHaveCount(0);
            const sel = await selection(page);
            expect(sel.items).toHaveLength(1);
            const id = sel.items[0];
            expect(ids).not.toContain(id);
            ids.push(id);
            // Esc の後も root に focus（続けて Cmd+矢印が効く）
            expect(await page.evaluate(() => document.activeElement === document.querySelector('.canvas-root'))).toBe(true);
        }
        await expect.poll(async () => (await saved(page))?.items?.length).toBe(6);
        const s = await saved(page);
        const byId = (id: string) => s.items.find((it: any) => it.id === id);
        for (let i = 0; i < steps.length; i++) {
            expect(byId(ids[i + 1])).toMatchObject({ type: 'sticky', x: steps[i].x, y: steps[i].y, w: 160, h: 120, text: `n${i + 1}` });
        }
        // 前のものから次のものへ 1 本ずつ（鎖）
        expect(s.edges.map((e: any) => [e.from, e.to])).toEqual(ids.slice(0, -1).map((id, i) => [id, ids[i + 1]]));
        // 斜め: Cmd を押したまま → と ↓ を続けて（150ms のうちに）押す = 右下（両方の向きに 60px あけて）
        await page.keyboard.down(MOD);
        await page.keyboard.press('ArrowRight');
        await page.keyboard.press('ArrowDown');
        await page.keyboard.up(MOD);
        await expect(menu(page)).toBeVisible();
        await page.keyboard.press('Enter');
        await page.keyboard.press('Escape');
        await expect.poll(async () => (await saved(page))?.items?.length).toBe(7);
        const s2 = await saved(page);
        const diag = s2.items[6];
        expect(diag).toMatchObject({ x: 320 + 160 + 60, y: 460 + 120 + 60 });
        expect(s2.edges[s2.edges.length - 1]).toMatchObject({ from: ids[5], to: diag.id });
        expect((await selection(page)).items).toEqual([diag.id]);
        // 1 回の undo で、作った付箋と矢印の両方が消える（文字を書かずに Esc — 書いた文字は別の 1 歩なので、前の付箋の文字は残る）
        await page.keyboard.press(`${MOD}+z`);
        await expect.poll(async () => { const t = await saved(page); return [t.items.length, t.edges.length]; }).toEqual([6, 5]);
        expect((await saved(page)).items.find((it: any) => it.id === ids[5]).text).toBe('n5');
        // もう 1 回の undo は 5 つ目の文字の入力だけを戻す（付箋と矢印は残る）
        await page.keyboard.press(`${MOD}+z`);
        await expect.poll(async () => (await saved(page)).items.find((it: any) => it.id === ids[5]).text).toBe('');
        expect((await saved(page)).edges).toHaveLength(5);
        // canvas が処理したキー（Cmd+矢印・候補の Enter・文字・Esc・Cmd+Z・Tab）は外へ流さない
        expect(await winKeys(page)).toEqual([]);
    });

    test('R2-AC-6: 斜めは 2 つ目の矢印を押したまま（1 つ目を離さずに）でも。間を空けて押した 2 つ目は向きを変えるだけ。↑↓ で候補を選び、Esc で何も作らない', async ({ page }) => {
        await setup(page, canvasOf([sticky('a', 400, 300, 'A')]));
        await recordWindowKeys(page);
        await page.locator('.canvas-item[data-id="a"]').click();
        const temp = page.locator('.canvas-edge-temp');
        // 両方押したまま: ↑ を押したまま（押し続けの repeat が来ている）300ms 後に ← → 左上
        await page.keyboard.down(MOD);
        await page.keyboard.down('ArrowUp');
        for (let i = 0; i < 6; i++) { await page.waitForTimeout(50); await page.keyboard.down('ArrowUp'); }
        await page.keyboard.down('ArrowLeft');
        await page.keyboard.up('ArrowLeft');
        await page.keyboard.up('ArrowUp');
        await page.keyboard.up(MOD);
        await expect(menu(page)).toBeVisible();
        // 仮の線の先 = 左上に置く付箋の真ん中（400 - 60 - 160 + 80, 300 - 60 - 120 + 60）
        expect(await temp.getAttribute('d')).toBe('M480,360 L260,180');
        // ↓↓ で 3 番目（四角）→ Enter
        await page.keyboard.press('ArrowDown');
        await page.keyboard.press('ArrowDown');
        await expect(menu(page).locator('[data-connect-kind="rect"]')).toBeFocused();
        // 候補が出ている間の Delete は元の item を消さない
        await page.keyboard.press('Delete');
        await expect(menu(page)).toBeVisible();
        await page.keyboard.press('Enter');
        await expect.poll(async () => (await saved(page))?.items?.length).toBe(2);
        let s = await saved(page);
        // 四角（160 × 100）は左上に 60px あけて
        expect(s.items[1]).toMatchObject({ type: 'shape', shape: 'rect', x: 400 - 60 - 160, y: 300 - 60 - 100 });
        expect(s.edges.map((e: any) => [e.from, e.to])).toEqual([['a', s.items[1].id]]);
        // 四角は文字の入力に入らず、選んだまま root に focus
        await expect(page.locator('.canvas-item--editing')).toHaveCount(0);
        expect((await selection(page)).items).toEqual([s.items[1].id]);

        // 間を空けて（1 つ目を離してから 400ms 後に）押した 2 つ目: 斜めにせず向きを変える（→ から ↓ へ）
        await page.locator('.canvas-item[data-id="a"]').click();
        await page.keyboard.press(`${MOD}+ArrowRight`);
        await expect(menu(page)).toBeVisible();
        expect(await temp.getAttribute('d')).toBe(`M480,360 L${400 + 160 + 60 + 80},360`);
        await page.waitForTimeout(400);
        await page.keyboard.press(`${MOD}+ArrowDown`);
        expect(await temp.getAttribute('d')).toBe(`M480,360 L480,${300 + 120 + 60 + 60}`);
        // Esc: 何も作らずに閉じる（仮の線も消える）
        await page.keyboard.press('Escape');
        await expect(menu(page)).toHaveCount(0);
        expect(await temp.getAttribute('d')).toBe('');
        await page.waitForTimeout(400);
        s = await saved(page);
        expect(s.items).toHaveLength(2);
        expect(await winKeys(page)).toEqual([]);

        // 2 つ選んでいる・何も選んでいない: Cmd+矢印は canvas が処理しない（外へ通す）
        await page.locator('.canvas-item[data-id="a"]').click();
        await page.locator(`.canvas-item[data-id="${s.items[1].id}"]`).click({ modifiers: ['Shift'] });
        await page.keyboard.press(`${MOD}+ArrowRight`);
        await expect(menu(page)).toHaveCount(0);
        expect(await winKeys(page)).toEqual([`${MOD}+ArrowRight`]);
    });

    test('R2-AC-6: 置く所に別の item があれば、その向こうへ 60px あけて置く（何度でも）。フレームの中には置ける', async ({ page }) => {
        await setup(page, canvasOf([
            { id: 'f', type: 'frame', x: 0, y: 0, w: 1200, h: 700, text: 'F' },
            sticky('a', 100, 100, 'A'),
            sticky('b', 330, 120, 'B'),   // a の右 60px の所（320〜480）に重なる
            sticky('c', 560, 60, 'C'),    // b の向こう（b の右端 490 + 60 = 550〜710）にも重なる
        ]));
        await page.locator('.canvas-item[data-id="a"]').click();
        await page.keyboard.press(`${MOD}+ArrowRight`);
        await page.keyboard.press('Enter');
        await page.keyboard.press('Escape');
        await expect.poll(async () => (await saved(page))?.items?.length).toBe(5);
        const s = await saved(page);
        // b を越え（490 + 60 = 550）、c も越えて（720 + 60 = 780）置く。縦は a の真ん中にそろえる
        expect(s.items[4]).toMatchObject({ type: 'sticky', x: 780, y: 100 });
        expect(s.edges.map((e: any) => [e.from, e.to])).toEqual([['a', s.items[4].id]]);
    });

    test('R2-AC-6: Option+矢印でその向きのいちばん近い item・Tab / Shift+Tab で次 / 前の item を選ぶ。Enter で文字を書き、Esc で書くのをやめて選んだまま', async ({ page }) => {
        await setup(page, canvasOf([
            sticky('a', 100, 100, 'A'),
            sticky('b', 500, 120, 'B'),   // a の右
            sticky('c', 120, 450, 'C'),   // a の下
            sticky('d', 520, 460, 'D'),   // b の下・c の右
            sticky('e', 900, 600, 'E'),   // 遠く（右下）
        ], [{ id: 'ab', from: 'a', to: 'b' }]));
        await recordWindowKeys(page);
        await page.locator('.canvas-item[data-id="a"]').click();
        const sel = async () => (await selection(page)).items;
        await page.keyboard.press('Alt+ArrowRight');
        expect(await sel()).toEqual(['b']);
        await page.keyboard.press('Alt+ArrowDown');
        expect(await sel()).toEqual(['d']);
        await page.keyboard.press('Alt+ArrowLeft');
        expect(await sel()).toEqual(['c']);
        await page.keyboard.press('Alt+ArrowUp');
        expect(await sel()).toEqual(['a']);
        // その向きに何も無い（a の上）: 選んだまま。canvas は何もしていないのでキーは外へ通す（Notes・VS Code のキーを止めない）
        await page.keyboard.press('Alt+ArrowUp');
        expect(await sel()).toEqual(['a']);
        expect(await winKeys(page)).toEqual(['Alt+ArrowUp']);
        await recordWindowKeys(page);
        // Tab / Shift+Tab: items の並びの次 / 前（末尾から先頭へ回る）
        await page.keyboard.press('Tab');
        expect(await sel()).toEqual(['b']);
        await page.keyboard.press('Tab');
        await page.keyboard.press('Tab');
        await page.keyboard.press('Tab');
        expect(await sel()).toEqual(['e']);
        await page.keyboard.press('Tab');
        expect(await sel()).toEqual(['a']);
        await page.keyboard.press('Shift+Tab');
        expect(await sel()).toEqual(['e']);
        // 何も選んでいない: Tab = 最初、Shift+Tab = 最後
        await page.keyboard.press('Escape');
        await page.keyboard.press('Tab');
        expect(await sel()).toEqual(['a']);
        await page.keyboard.press('Escape');
        await page.keyboard.press('Shift+Tab');
        expect(await sel()).toEqual(['e']);
        // Enter = 文字を書く / Esc = 書くのをやめて選んだまま
        await page.keyboard.press('Enter');
        await expect(page.locator('.canvas-item[data-id="e"].canvas-item--editing .canvas-item-text')).toBeFocused();
        await page.keyboard.type('!');
        await page.keyboard.press('Escape');
        await expect(page.locator('.canvas-item--editing')).toHaveCount(0);
        expect(await sel()).toEqual(['e']);
        await expect.poll(async () => (await saved(page))?.items?.find((i: any) => i.id === 'e')?.text).toBe('E!');
        // 矢印を 1 本だけ選んで Enter = ラベルを書く
        await page.evaluate(() => (window as any).FractalCanvas.focusItem('ab'));
        await page.keyboard.press('Enter');
        await expect(page.locator('.canvas-edge-editor')).toBeFocused();
        await page.keyboard.type('行き');
        await page.keyboard.press('Enter');
        await expect.poll(async () => (await saved(page))?.edges?.[0]?.label).toBe('行き');
        // canvas が処理したキーは外へ流さない（Escape で選択を外したもの 2 回だけ — それは canvas が止めない今までのキー）
        expect((await winKeys(page)).filter((k) => k !== 'Escape')).toEqual([]);
        // ツールバーのボタンに focus があるときの Tab はボタンの間の移動のまま（item を選ばない）
        await page.locator('[data-canvas-action="add-text"]').focus();
        const before = await sel();
        await page.keyboard.press('Tab');
        await expect(page.locator('[data-canvas-action="add-shape"][data-shape="rect"]')).toBeFocused();
        expect(await sel()).toEqual(before);
    });

    test('R2-AC-6: IME の変換中のキーでは動かさない・選ばない・候補を出さない。item が無ければ Tab・Option+矢印は外へ通す', async ({ page }) => {
        await setup(page, canvasOf([sticky('a', 100, 100), sticky('b', 500, 100)]));
        await page.locator('.canvas-item[data-id="a"]').click();
        const composing = (key: string, extra: Record<string, boolean> = {}) => page.evaluate(({ key, extra }) => {
            const ev = new KeyboardEvent('keydown', { key, isComposing: true, keyCode: 229, bubbles: true, cancelable: true, ...extra } as any);
            document.querySelector('.canvas-root')!.dispatchEvent(ev);
        }, { key, extra });
        await composing('ArrowRight');
        await composing('ArrowRight', { altKey: true });
        await composing('ArrowRight', process.platform === 'darwin' ? { metaKey: true } : { ctrlKey: true });
        await composing('Tab');
        await composing('Enter');
        await page.waitForTimeout(400);
        expect(await itemPos(page, 'a')).toEqual({ x: 100, y: 100 });
        expect((await selection(page)).items).toEqual(['a']);
        await expect(menu(page)).toHaveCount(0);
        await expect(page.locator('.canvas-item--editing')).toHaveCount(0);
        expect(await saved(page)).toBeNull();

        await setup(page, canvasOf([]));
        await recordWindowKeys(page);
        await page.locator('.canvas-root').focus();
        await page.keyboard.press('Alt+ArrowRight');
        await page.keyboard.press('Tab');
        expect(await winKeys(page)).toEqual(['Alt+ArrowRight', 'Tab']);
    });

    test('R2-AC-6: macOS（Cmd を押している間に離した矢印の keyup が来ない）でも、離してから間を空けて押した 2 つ目は向きを変えるだけ。押し続けて repeat が来ている 1 つ目に 2 つ目を足すと斜め', async ({ page }) => {
        // mac の webview（navigator.platform）にする — Cmd = Meta。keyup を送らない（up を呼ばない）ことで macOS の離し方を再現する
        await page.addInitScript(() => { Object.defineProperty(Navigator.prototype, 'platform', { get: () => 'MacIntel' }); });
        await setup(page, canvasOf([sticky('a', 400, 300, 'A')]));
        await page.locator('.canvas-item[data-id="a"]').click();
        const temp = page.locator('.canvas-edge-temp');
        await page.keyboard.down('Meta');
        await page.keyboard.down('ArrowRight');
        await expect(menu(page)).toBeVisible();
        expect(await temp.getAttribute('d')).toBe(`M480,360 L${400 + 160 + 60 + 80},360`);
        // → を離した（keyup は来ない）400ms 後の ↓: 向きを変えるだけ（右下にしない）
        await page.waitForTimeout(400);
        await page.keyboard.down('ArrowDown');
        expect(await temp.getAttribute('d')).toBe(`M480,360 L480,${300 + 120 + 60 + 60}`);
        // ↓ を押し続ける（repeat が来る）まま ← を足す: 左下
        for (let i = 0; i < 5; i++) { await page.waitForTimeout(40); await page.keyboard.down('ArrowDown'); }
        await page.keyboard.down('ArrowLeft');
        expect(await temp.getAttribute('d')).toBe(`M480,360 L${400 - 60 - 160 + 80},${300 + 120 + 60 + 60}`);
        for (const k of ['ArrowLeft', 'ArrowDown', 'ArrowRight', 'Meta']) { await page.keyboard.up(k); }
        await page.keyboard.press('Escape');
        await expect(menu(page)).toHaveCount(0);
    });

    test('R2-AC-6: フレームを矢印で動かすと中に収まっている item も一緒に動き（ポインタで動かすのと同じ）、押し続けは 1 回の undo。押し続けの途中でフレームに入った item は巻き込まない', async ({ page }) => {
        await setup(page, canvasOf([
            { id: 'f', type: 'frame', x: 0, y: 0, w: 400, h: 300, text: 'F' },
            sticky('a', 40, 40, 'A'),
            sticky('o', 420, 40, 'O'),   // フレームの右 — 押し続けて動いた先でフレームに収まる
        ]));
        await page.locator('.canvas-root').focus();
        await page.evaluate(() => (window as any).FractalCanvas.focusItem('f'));
        expect((await selection(page)).items).toEqual(['f']);
        await page.keyboard.press('ArrowRight');
        await expect.poll(async () => [await itemPos(page, 'f'), await itemPos(page, 'a')]).toEqual([{ x: 10, y: 0 }, { x: 50, y: 40 }]);
        // 押し続け: 最初の keydown + repeat 19 回 = 200px（フレームは 210〜610 — o（420〜580）が中に入っても o は動かさない）
        await page.keyboard.down('ArrowRight');
        for (let i = 0; i < 19; i++) { await page.keyboard.down('ArrowRight'); }
        await page.keyboard.up('ArrowRight');
        await expect.poll(async () => (await saved(page))?.items?.find((i: any) => i.id === 'f')?.x).toBe(210);
        expect(await itemPos(page, 'a')).toEqual({ x: 250, y: 40 });
        expect(await itemPos(page, 'o')).toEqual({ x: 420, y: 40 });
        // undo 1 回で押し続けの前へ（フレームと中の付箋が一緒に戻る）、もう 1 回で最初へ
        await page.keyboard.press(`${MOD}+z`);
        await expect.poll(async () => [await itemPos(page, 'f'), await itemPos(page, 'a'), await itemPos(page, 'o')])
            .toEqual([{ x: 10, y: 0 }, { x: 50, y: 40 }, { x: 420, y: 40 }]);
        await page.keyboard.press(`${MOD}+z`);
        await expect.poll(async () => [await itemPos(page, 'f'), await itemPos(page, 'a')]).toEqual([{ x: 0, y: 0 }, { x: 40, y: 40 }]);
        // 押し直し（Shift = 50px）でも中の item が一緒に動き、外の item は動かない
        await page.evaluate(() => (window as any).FractalCanvas.focusItem('f'));
        await page.keyboard.press('Shift+ArrowDown');
        await expect.poll(async () => [await itemPos(page, 'f'), await itemPos(page, 'a'), await itemPos(page, 'o')])
            .toEqual([{ x: 0, y: 50 }, { x: 40, y: 90 }, { x: 420, y: 40 }]);
    });

    // 2026-12-14: 前はツールバーのボタン（「書き出し」のほか）の上の Enter が選んだ item を書き始め、Space がパンになった（ボタンは押されない）
    test('ツールバーのボタンの上の Enter / Space はボタンを押す — 選んだ item を書き始めない・パンにしない。ボタンの外の Enter は今までどおり書き始める', async ({ page }) => {
        await setup(page, canvasOf([sticky('a', 100, 100, 'A')]));
        await page.locator('.canvas-item[data-id="a"]').click();
        expect((await selection(page)).items).toEqual(['a']);
        const scale = async () => (await page.evaluate(() => (window as any).FractalCanvas.getView())).scale;
        const panning = () => page.evaluate(() => document.querySelector('.canvas-root')!.classList.contains('canvas-root--space'));
        const s0 = await scale();
        const zoomIn = page.locator('[data-canvas-action="zoom-in"]');
        await zoomIn.focus();
        await page.keyboard.press('Enter');
        await expect.poll(scale).toBeCloseTo(s0 * 1.2, 5);
        await expect(page.locator('.canvas-item--editing')).toHaveCount(0);
        await expect(zoomIn).toBeFocused();
        // Space: 押している間もパンにしない。離すとボタンが押される
        await page.keyboard.down(' ');
        expect(await panning()).toBe(false);
        await page.keyboard.up(' ');
        await expect.poll(scale).toBeCloseTo(s0 * 1.2 * 1.2, 5);
        await expect(page.locator('.canvas-item--editing')).toHaveCount(0);
        // 置くボタン（四角）も: Enter で置く（選んだ付箋の文字はそのまま）
        const n0 = (await doc(page)).items.length;
        await page.locator('[data-canvas-action="add-shape"][data-shape="rect"]').focus();
        await page.keyboard.press('Enter');
        await expect.poll(async () => (await doc(page)).items.length).toBe(n0 + 1);
        await expect(page.locator('.canvas-item--editing')).toHaveCount(0);
        expect((await doc(page)).items.find((i: any) => i.id === 'a').text).toBe('A');
        // ボタンの外（canvas）: Enter は選んだ item を書き始める・Space はパン
        await page.locator('.canvas-item[data-id="a"]').click();
        await page.keyboard.down(' ');
        expect(await panning()).toBe(true);
        await page.keyboard.up(' ');
        await page.keyboard.press('Enter');
        await expect(page.locator('.canvas-item--editing[data-id="a"]')).toHaveCount(1);
    });

    // 上の 1 つのボタンだけでなく、ツールバーの押せるボタンを全部（足したボタンの取りこぼしを残さない — L-20261202-key-routing-across-panes）
    test('ツールバーの押せるボタン全部で、付箋を選んだまま Enter / Space を押しても付箋を書き始めず、パンにしない', async ({ page }) => {
        await setup(page, canvasOf([sticky('a', 100, 100, 'A')]));
        const actions: string[] = await page.evaluate(() => Array.from(document.querySelectorAll('.canvas-toolbar [data-canvas-action]'))
            .map((b) => (b.getAttribute('data-canvas-action') || '') + '|' + (b.getAttribute('data-shape') || '')));
        expect(actions.length).toBeGreaterThan(15);
        const checked: string[] = [];
        for (const key of ['Enter', ' ']) {
            for (const act of actions) {
                const [a, shape] = act.split('|');
                await setup(page, canvasOf([sticky('a', 100, 100, 'A')]));
                await page.locator('.canvas-item[data-id="a"]').click();
                const btn = page.locator(`.canvas-toolbar [data-canvas-action="${a}"]` + (shape ? `[data-shape="${shape}"]` : ''));
                if (!(await btn.isVisible()) || await btn.isDisabled()) { continue; }
                await btn.focus();
                await page.keyboard.down(key);
                const panning = await page.evaluate(() => document.querySelector('.canvas-root')!.classList.contains('canvas-root--space'));
                await page.keyboard.up(key);
                await page.waitForTimeout(50);
                expect(panning, `${act} の上の ${JSON.stringify(key)} でパンにしない`).toBe(false);
                await expect(page.locator('.canvas-item--editing[data-id="a"]'), `${act} の上の ${JSON.stringify(key)} で付箋を書き始めない`).toHaveCount(0);
                // メニュー・パネルを開いたボタン（書き出し・色など）は Esc で閉じておく（次のボタンは setup で作り直す）
                await page.keyboard.press('Escape');
                checked.push(`${key === ' ' ? 'Space' : key}:${act}`);
            }
        }
        // 選んでいるときに押せるボタン（付箋を足す・図形・ズーム・全体を表示・重なり順・消す・書き出しなど）を両方のキーで見た
        expect(checked.filter((c) => c.startsWith('Enter:')).length).toBeGreaterThan(12);
        expect(checked.filter((c) => c.startsWith('Space:')).length).toBe(checked.filter((c) => c.startsWith('Enter:')).length);
    });
});
