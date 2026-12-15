/**
 * canvas-zorder.spec.ts — 重なり順を 1 つずつ動かす・フレームの重なり順はいつも自動（spec 20261212-1730-canvas-zorder-step-frame-fill D3 / D5・2026-12-13 の改め 2）
 *
 * - CZF-AC-2（D3）: ヘッダーのツールバー・浮くパネルのフレームでないすべての種類（付箋・テキスト・図形・画像・アイコン・リンクカード・ファイルのカード・
 *   知らない種類の item）・右クリックの縦のメニューに「最前面へ」「1 つ前へ」「1 つ後ろへ」「最背面へ」が並ぶ。1 つ前へ / 1 つ後ろへは、同じレイヤーの
 *   中で、選んだものと重なっているすぐ前（後ろ）の item を 1 つ越える（重なっていない item は数えない）。越えるものが無ければ押せない・何もしない
 *   （undo を積まない）。複数は並びを保つ。1 回の操作 = 1 回の undo
 * - CZF-AC-2（D3 のキー）: Cmd（Ctrl）+] / [ = 1 つ前へ / 後ろへ、+Shift で最前面 / 最背面。canvas に focus があり item を選んでいるときだけ効き、
 *   処理したキーだけ止める（選んでいない・文字の入力中・レイヤーの一覧の中は外へ通す — L-20261202-key-routing-across-panes）。字（e.key）で見る
 *   （JIS の配列の [ のキーは code が BracketRight）。Notes では、canvas が通した Cmd+] で隠れた outliner の scope が変わらず、focus も取られない
 * - CZF-AC-2（2026-12-13 の改め 2 — 名前に「改め 2」）: フレームには重なり順の操作を見せない（浮くパネル・右クリックに無い・フレームだけを選んでいると
 *   ヘッダーのツールバーのボタンを隠す・キーは何もせず外へ通す）。フレームとほかの item を一緒に選ぶと、ツールバー・キーはほかの item だけを動かす。
 *   フレームどうしの上下はいつも自動（入れ子は外が下・一部だけ重なるフレームは面積の小さい方が上・同じ面積は並び — 中身の並びは書き換えない）で、
 *   画面・当たり判定・ミニマップ・選んだ所の画像・md の中のキャンバスの絵が同じ順
 *
 * - 2026-12-12 レビューの直し（D5 — 描く重なり: 同じレイヤーではフレームがいつもフレームでない item の下）: 中の付箋はフレームに隠れない。動かしている
 *   途中のキーは何もしない。（D2 の「フレームの浮くパネル・右クリックの最前面 / 最背面」と「VPC の奥に隠れた subnet を最前面へ出す」は 2026-12-13 の
 *   改め 2 で無くなった — その test の期待は改め 2 に合わせた: 各 test の注）
 *
 * ハーネス: test/build-standalone-canvas.js → test/html/standalone-canvas.html（本物の canvas.js / canvas-render.js / canvas-model.js / canvas.css・
 * 本物の ja の i18n の表）と、Notes の canvas は test/build-standalone-notes.js → standalone-notes.html（host は本物 — canvas-notes.spec.ts と同じ組み方）
 *
 * 落ちることの確かめ方: 作業ツリーを写し（node_modules は symlink・playwright.config.ts の port を 3000 以外に）、写しの canvas.js / canvas-model.js /
 * outliner.js からこの spec の変更（1 つ前へ / 1 つ後ろへ・フレームとカードの重なり順・右クリックの重なり順・キー・outliner の Cmd+] の見張り）だけを
 * 外して standalone を作り直すと、このファイルは全部落ちる（2026-12-12 に確かめた）
 */
import { test, expect, Page } from '@playwright/test';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

const MOD = process.platform === 'darwin' ? 'Meta' : 'Control';
type P = { x: number; y: number };

async function setup(page: Page, data: unknown) {
    await page.goto('/standalone-canvas.html');
    await page.waitForFunction(() => (window as any).__testApi?.ready);
    await page.evaluate((d) => {
        const api = (window as any).__testApi;
        api.setLinkStubs({ 'fractal://note/notes/md/m1': { title: 'メモ', kind: 'md' } });
        api.setFileStubs({ 'files/a.pdf': { missing: false, size: 1200 } });
        api.initCanvas(d);
    }, data as any);
}

const view = (page: Page) => page.evaluate(() => (window as any).FractalCanvas.getView());
const selection = (page: Page): Promise<string[]> => page.evaluate(() => (window as any).FractalCanvas.getSelection().items.slice().sort());
/** 重なり順（レイヤーの順が先 — 正典 CanvasModel.layerOrderedItems） */
const order = (page: Page): Promise<string[]> => page.evaluate(() => {
    const w = window as any;
    return w.CanvasModel.layerOrderedItems(w.FractalCanvas.getDoc()).map((it: any) => it.id);
});
const tool = (page: Page, action: string) => page.locator(`.canvas-toolbar [data-canvas-action="${action}"]`);
const panel = (page: Page) => page.locator('.canvas-float-panel');
const opBtn = (page: Page, op: string) => panel(page).locator(`.canvas-float-btn[data-float-op="${op}"]`);
const panelOps = (page: Page): Promise<string[]> => panel(page).locator('.canvas-float-btn').evaluateAll((bs) => bs.map((b) => b.getAttribute('data-float-op') || ''));
const panelLabels = (page: Page): Promise<string[]> => panel(page).locator('.canvas-float-btn').evaluateAll((bs) => bs.map((b) => b.getAttribute('aria-label') || ''));
const ctxMenu = (page: Page) => page.locator('.canvas-context-menu');
const menuEntries = (page: Page): Promise<string[]> => page.locator('.canvas-context-menu [data-canvas-menu]').evaluateAll((bs) =>
    bs.map((b) => (b.getAttribute('data-canvas-menu') || '') + (b.getAttribute('aria-disabled') === 'true' ? ' (押せない)' : '')));
async function undo(page: Page) { await page.keyboard.press(`${MOD}+z`); }
async function redo(page: Page) { await page.keyboard.press(`${MOD}+Shift+z`); }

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
/** world の点でいちばん上に見える item（付箋はポインタを受ける — 画面の重なりそのもの） */
async function topAt(page: Page, p: P): Promise<string | null> {
    const s = await screenOf(page, p);
    return page.evaluate(([x, y]) => {
        const e = document.elementFromPoint(x, y) as HTMLElement | null;
        return e && e.closest('.canvas-item') ? e.closest('.canvas-item')!.getAttribute('data-id') : null;
    }, [s.x, s.y]);
}
/** item の描く重なり（z-index — フレームの中はポインタを受けないので elementFromPoint では見えない） */
const zOf = (page: Page, id: string) => page.locator(`.canvas-item[data-id="${id}"]`).evaluate((el) => Number((el as HTMLElement).style.zIndex));
/** 画面の画素（page の screenshot を page の中で読む — 点は world 座標） */
async function screenPixels(page: Page, pts: P[]): Promise<number[][]> {
    const xy: Array<[number, number]> = [];
    for (const p of pts) { const s = await screenOf(page, p); xy.push([Math.round(s.x), Math.round(s.y)]); }
    const shot = await page.screenshot();
    return page.evaluate(async ({ b64, pts }) => {
        const img = new Image();
        img.src = 'data:image/png;base64,' + b64;
        await img.decode();
        const c = document.createElement('canvas');
        c.width = img.naturalWidth; c.height = img.naturalHeight;
        const g = c.getContext('2d')!;
        g.drawImage(img, 0, 0);
        const k = img.naturalWidth / window.innerWidth;
        return pts.map(([x, y]: [number, number]) => Array.from(g.getImageData(Math.round(x * k), Math.round(y * k), 1, 1).data).slice(0, 3));
    }, { b64: shot.toString('base64'), pts: xy });
}
/** CSS の計算済みの色（rgb() / rgba() / color(srgb …)）→ [r, g, b]（0〜255） */
function cssRgb(v: string): number[] {
    let m = /^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)/.exec(v);
    if (m) { return [+m[1], +m[2], +m[3]]; }
    m = /^color\(srgb\s+([-\d.e]+)\s+([-\d.e]+)\s+([-\d.e]+)/.exec(v);
    if (m) { return [+m[1] * 255, +m[2] * 255, +m[3] * 255]; }
    throw new Error('色の形が違う: ' + v);
}
/** フレームの中の色（画面の計算済みの色 — 地の色と混ぜた不透明な色） */
const fillOf = async (page: Page, id: string) => cssRgb(await page.locator(`.canvas-item[data-id="${id}"]`).evaluate((el) => getComputedStyle(el).backgroundColor));
const near = (p: number[], q: number[], tol = 3) => p.every((v, i) => Math.abs(v - q[i]) <= tol);
/** 押せる / 押せない（ヘッダーのツールバー） */
async function toolEnabled(page: Page): Promise<Record<string, boolean>> {
    const out: Record<string, boolean> = {};
    for (const op of ['front', 'forward', 'backward', 'back']) { out[op] = !(await tool(page, op).isDisabled()); }
    return out;
}
/** undo を押せなくなるまで戻した回数 */
async function undoCount(page: Page): Promise<number> {
    let n = 0;
    while (!(await tool(page, 'undo').isDisabled()) && n < 50) { await undo(page); n++; }
    return n;
}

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

const sticky = (id: string, x: number, y: number, extra: Record<string, unknown> = {}) => ({ id, type: 'sticky', x, y, w: 160, h: 120, text: id.toUpperCase(), color: 'yellow', ...extra });
const canvasOf = (items: any[], edges: any[] = [], layers?: any[]) => ({ version: layers ? 2 : 1, id: 'c', title: '', items, edges, ...(layers ? { layers } : {}) });
/**
 * a・b・c は重なる（a ∩ b・a ∩ b ∩ c）。far は離れている（どれとも重ならない）。並び: a, far, b, c
 * 点: A_ONLY = a だけ・AB = a と b（c は無い）・ABC = 3 つとも
 */
const board = () => canvasOf([sticky('a', 0, 0), sticky('far', 900, 0, { color: 'green' }), sticky('b', 80, 60, { color: 'pink' }), sticky('c', 120, 90, { color: 'blue' })]);
const A_ONLY = { x: 20, y: 20 }, AB = { x: 100, y: 80 }, ABC = { x: 140, y: 100 };
const Z_LABELS = ['最前面へ', '1 つ前へ', '1 つ後ろへ', '最背面へ'];
const Z_OPS = ['front', 'forward', 'backward', 'back'];

test.describe('キャンバスの重なり順（spec 20261212-1730-canvas-zorder-step-frame-fill）', () => {
    test('CZF-AC-2: ヘッダーのツールバーに 最前面へ・1 つ前へ・1 つ後ろへ・最背面へ（名前・形の違う icon）。1 つ前へ / 1 つ後ろへは重なっている item だけを数えて 1 つずつ動き（離れた item は越えない）、1 回の操作 = 1 回の undo。越えるものが無ければ押せない', async ({ page }) => {
        await setup(page, board());
        const actions = await page.locator('.canvas-toolbar [data-canvas-action]').evaluateAll((bs) => bs.map((b) => b.getAttribute('data-canvas-action') || ''));
        const at = actions.indexOf('front');
        expect(actions.slice(at - 1, at + 5)).toEqual(['color', 'front', 'forward', 'backward', 'back', 'delete']);
        const looks: string[] = [];
        for (let i = 0; i < Z_OPS.length; i++) {
            const b = tool(page, Z_OPS[i]);
            await expect(b).toHaveAttribute('title', Z_LABELS[i]);
            await expect(b).toHaveAttribute('aria-label', Z_LABELS[i]);
            await expect(b.locator(`svg.canvas-icon--${Z_OPS[i]}`)).toHaveCount(1);
            expect(((await b.textContent()) || '').trim()).toBe('');
            looks.push(await b.locator('svg').evaluate((s) => s.innerHTML));
            await expect(b).toBeDisabled();   // 何も選んでいない
        }
        expect(new Set(looks).size).toBe(4);   // 4 つとも違う形（最前面 / 最背面 = 3 枚・1 つ前へ / 後ろへ = 2 枚の四角）

        // 一番奥の a を選ぶ: 1 つ前へ・最前面へは押せる、1 つ後ろへ・最背面へは押せない（もう一番奥）
        await clickWorld(page, A_ONLY);
        expect(await selection(page)).toEqual(['a']);
        expect(await toolEnabled(page)).toEqual({ front: true, forward: true, backward: false, back: false });
        expect(await topAt(page, AB)).toBe('b');
        // 1 つ前へ: 重ならない far は数えず、b の 1 つだけを越える（c の奥のまま）
        await tool(page, 'forward').click();
        await expect.poll(() => order(page)).toEqual(['far', 'b', 'a', 'c']);
        expect(await topAt(page, AB)).toBe('a');
        expect(await topAt(page, ABC)).toBe('c');
        await tool(page, 'forward').click();
        await expect.poll(() => order(page)).toEqual(['far', 'b', 'c', 'a']);
        expect(await topAt(page, ABC)).toBe('a');
        // 重なっている手前のものはもう無い: 1 つ前へ・最前面へは押せない
        expect(await toolEnabled(page)).toEqual({ front: false, forward: false, backward: true, back: true });
        // 1 回の操作 = 1 回の undo
        await undo(page);
        await expect.poll(() => order(page)).toEqual(['far', 'b', 'a', 'c']);
        await undo(page);
        await expect.poll(() => order(page)).toEqual(['a', 'far', 'b', 'c']);
        await expect(tool(page, 'undo')).toBeDisabled();
        await redo(page);
        await redo(page);
        await expect.poll(() => order(page)).toEqual(['far', 'b', 'c', 'a']);
        // 1 つ後ろへ: c → b を 1 つずつ越え、重ならない far の手前で止まる（もう押せない — 最背面へは押せる: far が後ろにある）
        await tool(page, 'backward').click();
        await expect.poll(() => order(page)).toEqual(['far', 'b', 'a', 'c']);
        expect(await topAt(page, ABC)).toBe('c');
        await tool(page, 'backward').click();
        await expect.poll(() => order(page)).toEqual(['far', 'a', 'b', 'c']);
        expect(await topAt(page, AB)).toBe('b');
        expect(await toolEnabled(page)).toEqual({ front: true, forward: true, backward: false, back: true });
        // どれとも重ならない far: 1 つ前へ / 1 つ後ろへは押せない（越えても見た目が変わらない）
        await clickWorld(page, { x: 950, y: 50 });
        expect(await selection(page)).toEqual(['far']);
        expect(await toolEnabled(page)).toEqual({ front: true, forward: false, backward: false, back: false });
        // 保存した中身も同じ並び
        await page.evaluate(() => (window as any).__testApi.flushSave());
        expect((await page.evaluate(() => (window as any).__testApi.getSaved())).items.map((it: any) => it.id)).toEqual(['far', 'a', 'b', 'c']);
        // 戻すのは操作の数だけ（redo 2 回 + 1 つ後ろへ 2 回 = 4 回 — 押せなかった操作は積んでいない）
        expect(await undoCount(page)).toBe(4);
        expect(await order(page)).toEqual(['a', 'far', 'b', 'c']);
    });

    // 2026-12-13 の改め 2 で改めた（前の期待: フレームの浮くパネルにも 最前面へ・1 つ前へ・1 つ後ろへ・最背面へ が出て、一部だけ重なるフレーム g との上下を
    // 変えられる — D2）: フレームには出さない。f と g の上下はいつも自動（g の方が小さいので上 — 下の注）
    test('CZF-AC-2: 浮くパネルのフレームでないすべての種類（付箋・テキスト・図形・画像・アイコン・リンクカード・ファイルのカード・知らない種類）に 最前面へ・1 つ前へ・1 つ後ろへ・最背面へ。カードでも効き、それぞれ 1 回の undo。フレームには出さない（改め 2）', async ({ page }) => {
        await setup(page, canvasOf([
            { id: 'f', type: 'frame', x: 0, y: 300, w: 420, h: 300, text: 'F', color: 'blue' },
            sticky('fs', 40, 360),                                               // フレームの中（手前）
            { id: 'g', type: 'frame', x: 300, y: 450, w: 320, h: 260, text: 'G', color: 'green' },   // f と一部だけ重なる同じ深さのフレーム（f の手前）
            sticky('s', 0, 0),
            { id: 't', type: 'text', x: 240, y: 0, w: 160, h: 40, text: 'T' },
            { id: 'p', type: 'shape', x: 460, y: 0, w: 140, h: 100, shape: 'rect', color: 'blue', text: '' },
            { id: 'i', type: 'image', x: 660, y: 0, w: 120, h: 90, src: 'images/none.png' },
            { id: 'ic', type: 'image', x: 840, y: 0, w: 64, h: 64, src: 'images/ec2.svg', label: 'EC2', icon: { library: 'AWS', path: 'ec2.svg' } },
            { id: 'u', type: 'hologram', x: 1000, y: 0, w: 140, h: 90 },
            sticky('under', 500, 340, { color: 'pink' }),                        // リンクカードの下
            { id: 'l', type: 'link', x: 520, y: 360, w: 260, h: 104, link: 'fractal://note/notes/md/m1' },
            { id: 'd', type: 'file', x: 860, y: 360, w: 240, h: 64, src: 'files/a.pdf', name: 'a.pdf', size: 1200 },
        ]));
        const z = ['front', 'forward', 'backward', 'back'];
        const cases: Array<[string, string, string[]]> = [
            ['付箋', 's', ['color', ...z, 'delete', 'more']],
            ['テキスト', 't', [...z, 'delete', 'more']],
            ['図形', 'p', ['shape', 'color', ...z, 'delete', 'more']],
            ['画像', 'i', [...z, 'delete', 'more']],
            ['アイコン', 'ic', ['rename', 'to-frame', ...z, 'delete', 'more']],
            ['リンクカード', 'l', ['open', 'open-tab', ...z, 'delete', 'more']],
            ['ファイルのカード', 'd', ['open', 'open-tab', ...z, 'delete', 'more']],
            ['知らない種類', 'u', [...z, 'delete', 'more']],
        ];
        for (const [name, id, ops] of cases) {
            await page.keyboard.press('Escape');
            await page.locator(`.canvas-item[data-id="${id}"]`).click({ position: { x: 6, y: 6 } });
            expect(await selection(page), name).toEqual([id]);
            await expect(panel(page), name).toBeVisible();
            expect(await panelOps(page), name).toEqual(ops);
            const labels = await panelLabels(page);
            expect(labels.slice(ops.indexOf('front'), ops.indexOf('front') + 4), name).toEqual(Z_LABELS);
        }
        // 2 つの種類を混ぜても（付箋 + リンクカード）重なり順は出る。2 つなので揃え 6 つも出る（2026-12-15 — 揃える・等間隔。等間隔は 3 つから:
        // test/specs/canvas-align.spec.ts の ALN-7）
        await page.locator('.canvas-item[data-id="s"]').click({ position: { x: 6, y: 6 } });
        await page.locator('.canvas-item[data-id="l"]').click({ position: { x: 6, y: 6 }, modifiers: ['Shift'] });
        expect(await panelOps(page)).toEqual(['align-left', 'align-hcenter', 'align-right', 'align-top', 'align-vcenter', 'align-bottom', ...z, 'delete', 'more']);

        // フレーム（2026-12-13 の改め 2）: 浮くパネルに重なり順は無い。f と一部だけ重なる g は f より小さいので上・中の付箋 fs はいつもその上（D5 — 自動）
        await page.keyboard.press('Escape');
        await page.locator('.canvas-item[data-id="f"] .canvas-frame-label').click();
        expect(await selection(page)).toEqual(['f']);
        await expect(panel(page)).toBeVisible();
        expect(await panelOps(page)).toEqual(['frame-corner', 'frame-color', 'frame-line', 'rename', 'delete', 'more']);
        expect(await zOf(page, 'f')).toBeLessThan(await zOf(page, 'g'));
        expect(await zOf(page, 'g')).toBeLessThan(await zOf(page, 'fs'));
        // 中の付箋 fs: フレームの下へは行かない — 越える付箋の無い 1 つ後ろへ・最背面へは押せない（フレームは数えない）
        await page.keyboard.press('Escape');
        await page.locator('.canvas-item[data-id="fs"]').click({ position: { x: 6, y: 6 } });
        expect(await selection(page)).toEqual(['fs']);
        await expect(opBtn(page, 'backward')).toBeDisabled();
        await expect(opBtn(page, 'back')).toBeDisabled();
        // リンクカード: 下の付箋 under の手前 → 1 つ後ろへで奥へ（1 回の undo）
        await page.keyboard.press('Escape');
        await page.locator('.canvas-item[data-id="l"]').click({ position: { x: 200, y: 80 } });
        expect(await selection(page)).toEqual(['l']);
        await expect(opBtn(page, 'forward')).toBeDisabled();
        await opBtn(page, 'backward').click();
        await expect.poll(async () => { const o = await order(page); return o.indexOf('l') < o.indexOf('under'); }).toBe(true);
        await undo(page);
        await expect.poll(async () => { const o = await order(page); return o.indexOf('l') > o.indexOf('under'); }).toBe(true);
    });

    test('CZF-AC-2: 右クリックの縦のメニューにも 最前面へ・1 つ前へ・1 つ後ろへ・最背面へ（レイヤーへ移すの前）。押しても何も変わらない項目は押せないまま並び（押しても閉じない・何もしない）、押せる項目は 1 回の undo。フレームの右クリックには出さない（改め 2）', async ({ page }) => {
        await setup(page, board());
        await clickWorld(page, A_ONLY);
        await clickWorld(page, A_ONLY, { button: 'right' });
        await expect(ctxMenu(page)).toBeVisible();
        expect(await menuEntries(page)).toEqual(['place-link', 'copy-image', 'save-image', 'front', 'forward', 'backward (押せない)', 'back (押せない)']);
        await expect(ctxMenu(page).locator('[data-canvas-menu="forward"]')).toHaveText('1 つ前へ');
        await expect(ctxMenu(page).locator('[data-canvas-menu="forward"] svg.canvas-icon--forward')).toHaveCount(1);
        // 押せない項目: 押しても閉じない・何も変えない（キーで止まって Enter も — ↓ で次の押せない「最背面へ」）
        await ctxMenu(page).locator('[data-canvas-menu="backward"]').click({ force: true });   // aria-disabled — Playwright は押さないので押し込む
        await expect(ctxMenu(page)).toBeVisible();
        await page.keyboard.press('ArrowDown');
        await expect(ctxMenu(page).locator('[data-canvas-menu="back"]')).toBeFocused();
        await page.keyboard.press('Enter');
        await expect(ctxMenu(page)).toBeVisible();
        expect(await order(page)).toEqual(['a', 'far', 'b', 'c']);
        await expect(tool(page, 'undo')).toBeDisabled();
        // 押せる項目: 閉じて効く
        await ctxMenu(page).locator('[data-canvas-menu="forward"]').click();
        await expect(ctxMenu(page)).toHaveCount(0);
        await expect.poll(() => order(page)).toEqual(['far', 'b', 'a', 'c']);
        // キーで選んで Enter（↑↓ で動く）: 最前面へ
        await clickWorld(page, A_ONLY, { button: 'right' });
        expect(await menuEntries(page)).toEqual(['place-link', 'copy-image', 'save-image', 'front', 'forward', 'backward', 'back']);
        for (let i = 0; i < 3; i++) { await page.keyboard.press('ArrowDown'); }
        await expect(ctxMenu(page).locator('[data-canvas-menu="front"]')).toBeFocused();
        await page.keyboard.press('Enter');
        await expect.poll(() => order(page)).toEqual(['far', 'b', 'c', 'a']);
        // 1 つの操作ごとに 1 回の undo
        expect(await undoCount(page)).toBe(2);
        // フレームの右クリック（選んでいないフレームの名前 — そのフレームを選んで縦のメニュー）には並べない（2026-12-13 の改め 2 で改めた — 前の期待: 中の
        // 付箋だけと重なるフレームでは 4 つとも押せないまま並び、一部だけ重なるフレーム g があれば最前面へで g の上へ出せた — D2）。g は f より小さいので
        // いつも上（D5 — 自動）
        await setup(page, canvasOf([{ id: 'f', type: 'frame', x: 0, y: 200, w: 400, h: 300, text: 'F' }, sticky('in', 40, 260), { id: 'g', type: 'frame', x: 300, y: 300, w: 300, h: 300, text: 'G' }]));
        await page.locator('.canvas-item[data-id="f"] .canvas-frame-label').click({ button: 'right' });
        await expect(ctxMenu(page)).toBeVisible();
        expect(await selection(page)).toEqual(['f']);
        expect(await menuEntries(page)).toEqual(['frame-corner-round', 'frame-corner-square', 'frame-line-dashed', 'frame-line-solid', 'frame-color', 'place-link', 'copy-image', 'save-image']);
        await page.keyboard.press('Escape');
        expect(await order(page)).toEqual(['f', 'in', 'g']);
        expect(await zOf(page, 'f')).toBeLessThan(await zOf(page, 'g'));
    });

    test('CZF-AC-2: キー — Cmd（Ctrl）+] / [ で 1 つ前へ / 後ろへ、+Shift で最前面 / 最背面（字で見る — JIS の [ のキーも）。処理したキーは外へ流さず、越えるものが無くても選んだ item の操作として止める（undo は積まない）。選んでいない・文字の入力中・レイヤーの一覧の中は外へ通す', async ({ page }) => {
        await setup(page, board());
        await recordWindowKeys(page);
        await clickWorld(page, A_ONLY);
        await page.keyboard.press(`${MOD}+BracketRight`);
        await expect.poll(() => order(page)).toEqual(['far', 'b', 'a', 'c']);
        await page.keyboard.press(`${MOD}+BracketRight`);
        await expect.poll(() => order(page)).toEqual(['far', 'b', 'c', 'a']);
        // もう越えるものが無い: 止める（外へ流さない — VS Code のタブの切り替え Cmd+Shift+] に化けない）が何も変えない
        await page.keyboard.press(`${MOD}+BracketRight`);
        await page.keyboard.press(`${MOD}+Shift+BracketRight`);
        expect(await order(page)).toEqual(['far', 'b', 'c', 'a']);
        await page.keyboard.press(`${MOD}+BracketLeft`);
        await expect.poll(() => order(page)).toEqual(['far', 'b', 'a', 'c']);
        await page.keyboard.press(`${MOD}+Shift+BracketLeft`);
        await expect.poll(() => order(page)).toEqual(['a', 'far', 'b', 'c']);
        await page.keyboard.press(`${MOD}+Shift+BracketRight`);
        await expect.poll(() => order(page)).toEqual(['far', 'b', 'c', 'a']);
        expect(await winKeys(page)).toEqual([]);
        // 字で見る: JIS の配列の [ のキー（code は BracketRight・字は [）は 1 つ後ろへ
        await page.locator('.canvas-root').evaluate((root, mac) => {
            root.dispatchEvent(new KeyboardEvent('keydown', { key: '[', code: 'BracketRight', metaKey: mac, ctrlKey: !mac, bubbles: true, cancelable: true }));
        }, MOD === 'Meta');
        await expect.poll(() => order(page)).toEqual(['far', 'b', 'a', 'c']);
        // 1 回のキー = 1 回の undo（止めただけのキーは積まない）: 1 つ前へ ×2・1 つ後ろへ・最背面へ・最前面へ・JIS の 1 つ後ろへ = 6
        expect(await undoCount(page)).toBe(6);
        expect(await order(page)).toEqual(['a', 'far', 'b', 'c']);

        // 選んでいない: 処理しない — 外へ通す（並びも変えない）
        await page.keyboard.press('Escape');
        expect(await selection(page)).toEqual([]);
        await recordWindowKeys(page);
        await page.keyboard.press(`${MOD}+BracketRight`);
        await page.keyboard.press(`${MOD}+Shift+BracketLeft`);
        expect(await winKeys(page)).toEqual([`${MOD}+]`, `${MOD}+Shift+{`]);
        expect(await order(page)).toEqual(['a', 'far', 'b', 'c']);
        // 文字の入力中（付箋の文字）: 外へ通す（並び・文字は変えない）
        await recordWindowKeys(page);
        await page.locator('.canvas-item[data-id="far"]').dblclick();
        await expect(page.locator('.canvas-item--editing')).toHaveCount(1);
        await page.keyboard.press(`${MOD}+BracketLeft`);
        expect(await winKeys(page)).toEqual([`${MOD}+[`]);
        await page.keyboard.press('Escape');
        expect(await order(page)).toEqual(['a', 'far', 'b', 'c']);
        expect((await page.evaluate(() => (window as any).FractalCanvas.getDoc())).items.find((it: any) => it.id === 'far').text).toBe('FAR');
        // レイヤーの一覧の中（item を選んだまま）: canvas は受けない — 外へ通す
        await clickWorld(page, A_ONLY);
        await recordWindowKeys(page);
        await tool(page, 'layers').click();
        await page.locator('.canvas-layers [data-layer-action="add"]').focus();
        await page.keyboard.press(`${MOD}+BracketRight`);
        expect(await winKeys(page)).toEqual([`${MOD}+]`]);
        expect(await order(page)).toEqual(['a', 'far', 'b', 'c']);
        // Option（Alt）と一緒のキーは処理しない（外へ通す）
        await page.locator('.canvas-root').focus();
        await recordWindowKeys(page);
        await page.keyboard.press(`${MOD}+Alt+BracketRight`);
        expect((await winKeys(page)).length).toBe(1);
        expect(await order(page)).toEqual(['a', 'far', 'b', 'c']);
    });

    test('CZF-AC-2: 複数を選ぶと並びを保ったまままとめて 1 つ動く。重なり順はレイヤーの中だけ（ほかのレイヤーの重なった item は越えない — 押せない）', async ({ page }) => {
        await setup(page, board());
        await clickWorld(page, A_ONLY);
        await clickWorld(page, { x: 950, y: 50 }, { shift: true });
        expect(await selection(page)).toEqual(['a', 'far']);
        // a と重なる b を越える。far も一緒に（a と far の並びはそのまま）
        await tool(page, 'forward').click();
        await expect.poll(() => order(page)).toEqual(['b', 'a', 'far', 'c']);
        await tool(page, 'forward').click();
        await expect.poll(() => order(page)).toEqual(['b', 'c', 'a', 'far']);
        await expect(tool(page, 'forward')).toBeDisabled();
        expect(await undoCount(page)).toBe(2);
        // レイヤー: 奥のレイヤーの bb と手前のレイヤーの tt が重なる — どちらも 1 つ前へ / 1 つ後ろへは押せない（レイヤーをまたがない）
        const lay = (id: string, name: string) => ({ id, name, visible: true, locked: false });
        await setup(page, canvasOf([sticky('bb', 0, 0), sticky('tt', 60, 40, { layer: 'T', color: 'pink' }), sticky('bb2', 400, 0)], [], [lay('B', '奥'), lay('T', '手前')]));
        await clickWorld(page, { x: 20, y: 20 });
        expect(await selection(page)).toEqual(['bb']);
        expect(await toolEnabled(page)).toEqual({ front: true, forward: false, backward: false, back: false });
        await page.keyboard.press(`${MOD}+BracketRight`);
        expect(await order(page)).toEqual(['bb', 'bb2', 'tt']);
        await page.keyboard.press('Escape');   // bb の浮くパネル（下に出る）を隠してから tt を押す
        await clickWorld(page, { x: 200, y: 150 });
        expect(await selection(page)).toEqual(['tt']);
        expect(await toolEnabled(page)).toEqual({ front: false, forward: false, backward: false, back: false });
        await expect(tool(page, 'undo')).toBeDisabled();
    });

    // 2026-12-12 レビュー（D5）: 前はフレームを最前面へ・1 つ前へで出すと、フレームだけが手前へ出て中の付箋・アイコンを不透明な中の色で隠した。
    // 2026-12-13 の改め 2 で改めた（前の期待: 並びで VPC の奥にある subnet は VPC に隠れていて、浮くパネルの最前面へ・Cmd+] で上へ出す — 1 回の undo で
    // 戻る）: 一部だけ重なる（入れ子でない）フレームは面積の小さい方がいつも上 — 操作しなくても subnet が上に見え、押すと subnet・中身の並びはそのまま。
    // 重なり順のボタンは無い。落ちることの確かめ方: 作業ツリーの写しで canvas-model.js の frameSlotsInPaintOrder を外し（フレームを並びの順のまま —
    // paintGroups の frames）、test/build-standalone-canvas.js で html を作り直すと落ちる（重なった所が VPC の色 — 2026-12-13 に確かめた。下の改め 2 の注も）
    test('CZF-AC-2: 改め 2 — VPC と一部だけ重なる subnet（並びは VPC が手前）は、操作しなくても面積の小さい subnet が上に見え（重なった所は subnet の色・中の付箋 EC2 は隠れない）、重なった所を押すと subnet。中身の並びは書き換えない。subnet を選んでも重なり順のボタンは無い', async ({ page }) => {
        await setup(page, canvasOf([
            { id: 'sub', type: 'frame', x: 400, y: 100, w: 500, h: 350, text: 'Public subnet', color: 'green', corner: 'square', lineStyle: 'solid' },
            sticky('ec2', 450, 150),
            { id: 'vpc', type: 'frame', x: 0, y: 0, w: 700, h: 500, text: 'VPC', color: 'purple', corner: 'square', lineStyle: 'solid' },
            sticky('x', 60, 60, { color: 'pink' }),
        ]));
        await page.evaluate(() => (window as any).FractalCanvas.setView({ x: 0, y: 20, scale: 1 }));
        const OV = { x: 650, y: 400 }, ON_EC2 = { x: 540, y: 250 }, SUB_ONLY = { x: 800, y: 300 }, VPC_ONLY = { x: 200, y: 400 };
        const green = await fillOf(page, 'sub'), purple = await fillOf(page, 'vpc');
        const px = await screenPixels(page, [OV, ON_EC2, SUB_ONLY, VPC_ONLY]);
        expect(near(px[0], green), `重なった所（小さい subnet が上）: ${px[0]}`).toBe(true);
        expect(near(px[1], purple, 20) || near(px[1], green, 20), `EC2 は見える: ${px[1]}`).toBe(false);
        expect(near(px[2], green), `subnet だけの所: ${px[2]}`).toBe(true);
        expect(near(px[3], purple), `VPC だけの所: ${px[3]}`).toBe(true);
        expect(await zOf(page, 'vpc')).toBeLessThan(await zOf(page, 'sub'));
        expect(await zOf(page, 'sub')).toBeLessThan(await zOf(page, 'ec2'));
        expect(await zOf(page, 'x')).toBeGreaterThan(await zOf(page, 'vpc'));
        // 重なった所を押すと上に見えている subnet（当たり判定も描く重なりの順）
        await clickWorld(page, OV);
        expect(await selection(page)).toEqual(['sub']);
        // subnet の浮くパネル・ヘッダーのツールバーに重なり順は無い
        await expect(panel(page)).toBeVisible();
        expect((await panelOps(page)).filter((op) => Z_OPS.includes(op))).toEqual([]);
        for (const op of Z_OPS) { await expect(tool(page, op), op).toBeHidden(); }
        // 中身の並びは書き換えない（開いただけ・押しただけ — 保存もしない）
        expect(await order(page)).toEqual(['sub', 'ec2', 'vpc', 'x']);
        await expect(tool(page, 'undo')).toBeDisabled();
        await page.evaluate(() => (window as any).__testApi.flushSave());
        const saved = await page.evaluate(() => (window as any).__testApi.getSaved());
        expect(saved === null || saved === undefined || saved.items.map((it: any) => it.id).join() === 'sub,ec2,vpc,x', JSON.stringify(saved && saved.items)).toBe(true);
    });

    // 2026-12-12 レビュー: item を動かしている途中に Cmd+] を押すと、change が途中の中身を undo に積み、離したときに動かす前の中身も積んでいた
    // （undo 1 回で移動と重なり順の両方が戻り、もう 1 回で一度も決めていない途中の位置になった）。同じ形の Delete・Cmd+Z・矢印も止める。
    // 落ちることの確かめ方: canvas.js の onKeyDown の directDragActive の 1 行を外すと落ちる（2026-12-12 に作業ツリーの写しで確かめた）
    test('CZF-AC-2: item を動かしている途中（押してから離すまで）の Cmd+] / Cmd+Shift+]・Delete・Cmd+Z・矢印は何もしない（キーは止める — 外へ流さない）。離すと 1 回の undo で動かす前に戻り、そのあとはいつもどおり効く', async ({ page }) => {
        await setup(page, board());
        await page.evaluate(() => (window as any).FractalCanvas.setView({ x: 40, y: 40, scale: 1 }));
        await recordWindowKeys(page);
        const s = await screenOf(page, A_ONLY);
        await page.mouse.move(s.x, s.y);
        await page.mouse.down();
        await page.mouse.move(s.x + 50, s.y, { steps: 3 });
        await page.mouse.move(s.x + 100, s.y, { steps: 3 });
        await page.keyboard.press(`${MOD}+BracketRight`);
        await page.keyboard.press(`${MOD}+Shift+BracketRight`);
        await page.keyboard.press('Delete');
        await page.keyboard.press(`${MOD}+z`);
        await page.keyboard.press('ArrowDown');
        await page.mouse.move(s.x + 200, s.y, { steps: 3 });
        await page.mouse.up();
        const a = async () => (await page.evaluate(() => (window as any).FractalCanvas.getDoc())).items.find((it: any) => it.id === 'a');
        expect(await order(page)).toEqual(['a', 'far', 'b', 'c']);
        expect(await a()).toMatchObject({ x: 200, y: 0 });
        expect(await winKeys(page)).toEqual([]);
        expect(await undoCount(page)).toBe(1);
        expect(await a()).toMatchObject({ x: 0, y: 0 });
        // 離したあとはいつもどおり（選んで Cmd+] — 1 つ前へ）
        await clickWorld(page, A_ONLY);
        await page.keyboard.press(`${MOD}+BracketRight`);
        await expect.poll(() => order(page)).toEqual(['far', 'b', 'a', 'c']);
    });

    // ── 2026-12-13 の改め 2（ユーザー指摘: フレームの重なり順は入れ子で決まり図形より常に下 — ボタンは要らない・「フレーム自体にそもそもいらないなら
    //    消してください」）: フレームには重なり順の操作を見せない・フレームとほかの item を一緒に選ぶとほかの item だけが動く・フレームの上下はいつも自動 ──
    // 落ちることの確かめ方（2026-12-13 に確かめた）: 作業ツリーの写し（/tmp — src・test を写し、node_modules は symlink・playwright.config.ts の port を
    // 3000 以外に）の canvas-model.js / canvas.js / canvas-render.js / canvas.css を改め 2 の前（d90098f — git show）に戻し、test/build-standalone-canvas.js
    // で html を作り直して回すと、この 3 つと上の「VPC と一部だけ重なる subnet」が落ちる（フレームだけでもツールバーのボタンが出ている・フレームだけの
    // キーを止める・画面の重なった所が VPC の色）。写しの canvas-model.js の frameSlotsInPaintOrder だけを外す（フレームを並びの順のまま）と、最後の 1 つと
    // 「VPC と一部だけ重なる subnet」が落ちる。最後の 1 つは、前の確かめを 1 つずつ外しても、ミニマップの画素の数・保存の SVG の並び・PNG の重なった所の
    // 色・md の中の絵の並びのそれぞれで落ちる
    /** f（大きいフレーム）の中に付箋 s1・s2（s2 が s1 の手前で重なる）。g は f と一部だけ重なる小さいフレーム（f より上 — 自動）。並び: f, s1, s2, g */
    const framesBoard = () => canvasOf([
        { id: 'f', type: 'frame', x: 0, y: 0, w: 600, h: 400, text: 'F', color: 'blue' },
        sticky('s1', 40, 60),
        sticky('s2', 120, 120, { color: 'pink' }),
        { id: 'g', type: 'frame', x: 500, y: 300, w: 300, h: 200, text: 'G', color: 'green' },
    ]);
    const clickFrameLabel = (page: Page, id: string, shift = false) => page.locator(`.canvas-item[data-id="${id}"] .canvas-frame-label`).click({ modifiers: shift ? ['Shift'] : [] });
    /** framesBoard を開き、f の名前（箱の上 — world の y が負）がヘッダーのツールバーの下に隠れないように表示をずらす */
    const setupFrames = async (page: Page) => {
        await setup(page, framesBoard());
        await page.evaluate(() => (window as any).FractalCanvas.setView({ x: 40, y: 60, scale: 1 }));
    };

    test('CZF-AC-2: 改め 2 — フレームだけを選ぶと、ヘッダーのツールバーの 最前面へ・1 つ前へ・1 つ後ろへ・最背面へ を隠す（押せないで出すのでなく出さない — 浮くパネル・右クリックにも無い）。フレームと付箋を一緒に選ぶとボタンが出て付箋だけが動く（フレームは並びの位置もそのまま・1 回の undo）。浮くパネルは全部にできる操作だけなので重なり順を出さない。何も選んでいないときは今までどおり出して押せない', async ({ page }) => {
        await setupFrames(page);
        const zVisible = async () => { const out: boolean[] = []; for (const op of Z_OPS) { out.push(await tool(page, op).isVisible()); } return out; };
        // 何も選んでいない: 出して押せない（今までどおり）
        expect(await zVisible()).toEqual([true, true, true, true]);
        expect(await toolEnabled(page)).toEqual({ front: false, forward: false, backward: false, back: false });
        // フレームだけ（1 つ・2 つ）: 4 つとも隠す。ほかのボタン（色・削除）はそのまま出ている
        await clickFrameLabel(page, 'f');
        expect(await selection(page)).toEqual(['f']);
        expect(await zVisible()).toEqual([false, false, false, false]);
        for (const op of Z_OPS) { await expect(tool(page, op), op).toHaveAttribute('hidden', ''); }
        await expect(tool(page, 'color')).toBeVisible();
        await expect(tool(page, 'delete')).toBeVisible();
        await expect(panel(page)).toBeVisible();
        expect((await panelOps(page)).filter((op) => Z_OPS.includes(op))).toEqual([]);
        await clickFrameLabel(page, 'g', true);
        expect(await selection(page)).toEqual(['f', 'g']);
        expect(await zVisible()).toEqual([false, false, false, false]);
        // 付箋だけにすると出る（s1 は s2 の奥 — 最前面へ・1 つ前へが押せる）
        await page.keyboard.press('Escape');
        await page.locator('.canvas-item[data-id="s1"]').click({ position: { x: 6, y: 6 } });
        expect(await zVisible()).toEqual([true, true, true, true]);
        expect(await toolEnabled(page)).toEqual({ front: true, forward: true, backward: false, back: false });
        // 付箋 + フレーム: ボタンは出て、押せるかは付箋で決まる。浮くパネルは全部にできる操作だけ（重なり順はフレームにできないので出さない）
        await clickFrameLabel(page, 'f', true);
        expect(await selection(page)).toEqual(['f', 's1']);
        expect(await zVisible()).toEqual([true, true, true, true]);
        expect(await toolEnabled(page)).toEqual({ front: true, forward: true, backward: false, back: false });
        expect(await panelOps(page)).toEqual(['delete', 'more']);
        // 最前面へ: 付箋 s1 だけが一番手前へ（フレーム f は並びの先頭のまま — 前は f も一緒に g の後ろへ動いた）
        await tool(page, 'front').click();
        await expect.poll(() => order(page)).toEqual(['f', 's2', 'g', 's1']);
        expect(await toolEnabled(page)).toEqual({ front: false, forward: false, backward: true, back: true });
        await undo(page);
        await expect.poll(() => order(page)).toEqual(['f', 's1', 's2', 'g']);
        // 1 つ前へ: s1 は重なる s2 を越える（フレームは越えるものにも数えない・動かない）
        await tool(page, 'forward').click();
        await expect.poll(() => order(page)).toEqual(['f', 's2', 's1', 'g']);
        expect(await undoCount(page)).toBe(1);
        expect(await order(page)).toEqual(['f', 's1', 's2', 'g']);
        // 右クリック（選んでいる s1 の上）の縦のメニューにも重なり順は無い（浮くパネルと同じ — フレームも選んでいる）
        await page.keyboard.press('Escape');
        await page.locator('.canvas-item[data-id="s1"]').click({ position: { x: 6, y: 6 } });
        await clickFrameLabel(page, 'f', true);
        expect(await selection(page)).toEqual(['f', 's1']);
        await page.locator('.canvas-item[data-id="s1"]').click({ button: 'right', position: { x: 30, y: 30 } });
        await expect(ctxMenu(page)).toBeVisible();
        expect((await menuEntries(page)).map((s) => s.split(' ')[0]).filter((id) => Z_OPS.includes(id))).toEqual([]);
        await page.keyboard.press('Escape');
    });

    test('CZF-AC-2: 改め 2 — フレームだけを選んでいるときの Cmd+] / Cmd+[ / Cmd+Shift+] / Cmd+Shift+[ は何もせず止めない（外へ通す — VS Code のタブの切り替えなどに届く・並びも undo も変えない）。フレームだけを動かしている途中も同じ（Delete は今までどおり止める）。フレームと付箋を一緒に選んでいれば付箋だけが動いてキーは止める', async ({ page }) => {
        await setupFrames(page);
        await clickFrameLabel(page, 'f');
        expect(await selection(page)).toEqual(['f']);
        await recordWindowKeys(page);
        await page.keyboard.press(`${MOD}+BracketRight`);
        await page.keyboard.press(`${MOD}+BracketLeft`);
        await page.keyboard.press(`${MOD}+Shift+BracketRight`);
        await page.keyboard.press(`${MOD}+Shift+BracketLeft`);
        expect(await winKeys(page)).toEqual([`${MOD}+]`, `${MOD}+[`, `${MOD}+Shift+}`, `${MOD}+Shift+{`]);
        // JIS の配列の [ のキー（code は BracketRight・字は [）も外へ通す
        await page.locator('.canvas-root').evaluate((root, mac) => {
            root.dispatchEvent(new KeyboardEvent('keydown', { key: '[', code: 'BracketRight', metaKey: mac, ctrlKey: !mac, bubbles: true, cancelable: true }));
        }, MOD === 'Meta');
        expect((await winKeys(page)).length).toBe(5);
        expect(await order(page)).toEqual(['f', 's1', 's2', 'g']);
        await expect(tool(page, 'undo')).toBeDisabled();
        // フレーム 2 つでも同じ
        await clickFrameLabel(page, 'g', true);
        expect(await selection(page)).toEqual(['f', 'g']);
        await recordWindowKeys(page);
        await page.keyboard.press(`${MOD}+Shift+BracketRight`);
        expect(await winKeys(page)).toEqual([`${MOD}+Shift+}`]);
        expect(await order(page)).toEqual(['f', 's1', 's2', 'g']);
        // フレームだけを動かしている途中（中の何も無い所を押して動かす）: 重なり順のキーは外へ通し、Delete は止める（何もしない）。離すと 1 回の undo
        await page.keyboard.press('Escape');
        await recordWindowKeys(page);
        const p0 = await screenOf(page, { x: 300, y: 300 });
        await page.mouse.move(p0.x, p0.y);
        await page.mouse.down();
        await page.mouse.move(p0.x + 30, p0.y, { steps: 3 });
        await page.mouse.move(p0.x + 60, p0.y, { steps: 3 });
        expect(await selection(page)).toEqual(['f']);
        await page.keyboard.press(`${MOD}+Shift+BracketRight`);
        await page.keyboard.press('Delete');
        await page.mouse.move(p0.x + 100, p0.y, { steps: 3 });
        await page.mouse.up();
        expect(await winKeys(page)).toEqual([`${MOD}+Shift+}`]);
        const doc = await page.evaluate(() => (window as any).FractalCanvas.getDoc());
        expect(doc.items.map((it: any) => [it.id, it.x])).toEqual([['f', 100], ['s1', 140], ['s2', 220], ['g', 500]]);
        expect(await undoCount(page)).toBe(1);
        expect(await order(page)).toEqual(['f', 's1', 's2', 'g']);
        // フレーム + 付箋: Cmd+Shift+] は止めて付箋 s1 だけを最前面へ（フレーム f は並びの先頭のまま）。Cmd+[ は s1 が重なる s2 の奥へ（付箋の位置の
        // 中で入れ替える — フレーム g の位置はそのまま）
        await page.keyboard.press('Escape');
        await page.locator('.canvas-item[data-id="s1"]').click({ position: { x: 6, y: 6 } });
        await clickFrameLabel(page, 'f', true);
        expect(await selection(page)).toEqual(['f', 's1']);
        await recordWindowKeys(page);
        await page.keyboard.press(`${MOD}+Shift+BracketRight`);
        await expect.poll(() => order(page)).toEqual(['f', 's2', 'g', 's1']);
        await page.keyboard.press(`${MOD}+BracketLeft`);
        await expect.poll(() => order(page)).toEqual(['f', 's1', 'g', 's2']);
        expect(await winKeys(page)).toEqual([]);
        expect(await undoCount(page)).toBe(2);
    });

    test('CZF-AC-2: 改め 2 — 一部だけ重なる（入れ子でない）フレームは、並びによらず面積の小さい方が上 — ミニマップ・選んだ所の画像（保存の SVG の並び・PNG の重なった所の色）・md の中のキャンバスの絵（止まった絵の並び）も画面と同じ。中身の並びは書き換えない', async ({ page }) => {
        // 並び: 小さい subnet → 大きい VPC（並びのままなら VPC が上）
        await setup(page, canvasOf([
            { id: 'sub', type: 'frame', x: 400, y: 100, w: 500, h: 350, text: 'SUBNET', color: 'green', corner: 'square', lineStyle: 'solid' },
            { id: 'vpc', type: 'frame', x: 0, y: 0, w: 700, h: 500, text: 'VPC', color: 'purple', corner: 'square', lineStyle: 'solid' },
        ]));
        await page.evaluate(() => (window as any).FractalCanvas.setView({ x: 0, y: 20, scale: 1 }));
        const hexOf = (name: string) => page.evaluate((n) => (window as any).NOTES_COLOR_PALETTE.find((p: any) => p.name === n).hex, name);
        const rgbOf = (h: string) => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)];
        const mix12 = (hex: string, bg: number[]) => rgbOf(hex).map((c, i) => c * 0.12 + bg[i] * 0.88);
        const GREEN = await hexOf('green'), PURPLE = await hexOf('purple');
        // 画面: 重なった所は subnet の色
        expect(near((await screenPixels(page, [{ x: 650, y: 400 }]))[0], await fillOf(page, 'sub'))).toBe(true);
        // ミニマップ: 不透明な subnet の色の画素の数 — subnet が上なら subnet の全部（VPC の 1 / 2 — 175000 対 VPC の見える所 245000 で約 0.71）、VPC が上なら
        // 重なっていない所だけ（約 0.2）
        const mb = cssRgb(await page.locator('.canvas-minimap').evaluate((el) => getComputedStyle(el).backgroundColor));
        const minimapCount = (rgb: number[]) => page.evaluate((c) => {
            const cv = document.querySelector('.canvas-minimap-canvas') as HTMLCanvasElement;
            const d = cv.getContext('2d')!.getImageData(0, 0, cv.width, cv.height).data;
            let n = 0;
            for (let i = 0; i < d.length; i += 4) { if (d[i + 3] === 255 && Math.abs(d[i] - c[0]) <= 2 && Math.abs(d[i + 1] - c[1]) <= 2 && Math.abs(d[i + 2] - c[2]) <= 2) { n++; } }
            return n;
        }, rgb);
        await expect.poll(() => minimapCount(mix12(GREEN, mb)), { message: 'ミニマップの subnet' }).toBeGreaterThan(0);
        const nSub = await minimapCount(mix12(GREEN, mb)), nVpc = await minimapCount(mix12(PURPLE, mb));
        expect(nSub / nVpc, `ミニマップの subnet ${nSub} / VPC ${nVpc}`).toBeGreaterThan(0.45);
        // 選んだ所の画像（「…」→ 画像として保存…）: SVG は VPC → subnet の順・PNG（2 倍）の重なった所は subnet の色を白と混ぜた色。選ぶのはそれぞれの
        // フレームだけの所（重ならない所 — 描く重なりの順によらず押せる）
        await clickWorld(page, { x: 200, y: 400 });
        await clickWorld(page, { x: 800, y: 300 }, { shift: true });
        expect(await selection(page)).toEqual(['sub', 'vpc']);
        await panel(page).locator('.canvas-float-btn[data-float-op="more"]').click();
        await page.locator('.canvas-float-pop .canvas-float-option[data-float-value="save-image"]').click();
        await expect.poll(() => page.evaluate(() => (window as any).__testApi.messages.filter((m: any) => m.type === 'exportCanvasImage').length), { timeout: 15000 }).toBeGreaterThan(0);
        const m = await page.evaluate(() => { const l = (window as any).__testApi.messages.filter((x: any) => x.type === 'exportCanvasImage'); return l[l.length - 1]; });
        const ids = await page.evaluate((text) => Array.from(new DOMParser().parseFromString(text, 'image/svg+xml').querySelectorAll('g[data-item-id]'))
            .map((g) => g.getAttribute('data-item-id')), m.svg as string);
        expect(ids).toEqual(['vpc', 'sub']);
        const vb = (/viewBox="([-\d.]+) ([-\d.]+) /.exec(m.svg) || []).slice(1).map(Number);
        expect(vb.length).toBe(2);
        const ov = await page.evaluate(async ({ u, x, y }) => {
            const img = new Image();
            img.src = u;
            await img.decode();
            const c = document.createElement('canvas');
            c.width = img.naturalWidth; c.height = img.naturalHeight;
            const g = c.getContext('2d')!;
            g.drawImage(img, 0, 0);
            return Array.from(g.getImageData(x, y, 1, 1).data);
        }, { u: m.png as string, x: Math.round((650 - vb[0]) * 2), y: Math.round((400 - vb[1]) * 2) });
        const onWhite = (hex: string) => rgbOf(hex).map((c) => c * 0.12 + 255 * 0.88);
        expect(near(ov.slice(0, 3), onWhite(GREEN)), `PNG の重なった所: ${ov} / ${onWhite(GREEN)}`).toBe(true);
        // md の中のキャンバスの絵（正典 CanvasRender.renderStaticSvg — spec 20261208-1235 D10）: VPC を先（下）に、subnet を後（上）に描く
        const pic = await page.evaluate(() => {
            const w = window as any;
            const svg: string = w.CanvasRender.renderStaticSvg(w.FractalCanvas.getDoc(), {}).svg;
            return { vpc: svg.indexOf('>VPC<'), sub: svg.indexOf('>SUBNET<') };
        });
        expect(pic.vpc, 'md の中の絵に VPC').toBeGreaterThan(-1);
        expect(pic.vpc, 'VPC を先に（下に）描く').toBeLessThan(pic.sub);
        // 中身の並びはそのまま（描くときだけの決まり）
        expect(await order(page)).toEqual(['sub', 'vpc']);
    });
});

// ─── Notes（本物の host — canvas-notes.spec.ts と同じ組み方）: canvas が外へ通した Cmd+] / Cmd+[ で隠れた outliner が動かない ───

function loadHost(): any {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const Module = require('module'); const o = Module._load;
    Module._load = function (r: string) {
        if (r === 'vscode') { return { workspace: { getConfiguration: () => ({ get: () => undefined }), fs: { delete: async () => { throw new Error('no trash in test'); } } }, Uri: { file: (p: string) => ({ fsPath: p }), joinPath: () => ({}) }, commands: { executeCommand: () => {} }, window: { showErrorMessage: () => {}, showInformationMessage: () => {}, showWarningMessage: async () => undefined }, env: {}, ViewColumn: {}, EventEmitter: class {} }; }
        // eslint-disable-next-line prefer-rest-params
        return o.apply(this, arguments as any);
    };
    try {
        return {
            NotesFileManager: require('../../src/shared/notes-file-manager').NotesFileManager,
            mh: require('../../src/shared/notes-message-handler'),
        };
    } finally { Module._load = o; }
}

const dirs: string[] = [];
test.afterAll(() => { for (const d of dirs) { try { fs.rmSync(d, { recursive: true, force: true }); } catch { /* noop */ } } });

async function bootNotes(page: Page) {
    const H = loadHost();
    const note = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'canvas-zorder-')));
    dirs.push(note);
    const fm = new H.NotesFileManager(note);
    fm.loadStructure();
    const outPath: string = fm.createFile('計画', null, null);
    fm.openFile(outPath);
    const folderName = path.basename(note);
    const fromHost: any[] = [];
    const sender = { postMessage: (m: unknown) => { fromHost.push(JSON.parse(JSON.stringify(m))); } };
    const platform: any = {
        navigateInAppLink: () => { /* noop */ }, openExternalLink: () => { /* noop */ }, savePanelCollapsed: () => { /* noop */ },
        saveLastOpenedFile: () => { /* noop */ }, mdMainClosed: () => { /* noop */ }, getAllNoteFolders: () => [note], showInformationMessage: () => { /* noop */ },
    };
    await page.goto('/standalone-notes.html');
    await page.waitForFunction(() => (window as any).__testApi?.ready);
    await page.evaluate(({ fileList, cur, structure, folderName }) => {
        const api = (window as any).__testApi;
        api.initNotesPanel(fileList, cur, structure, null, folderName);
        api.initTabManager({ syncFromHost: true });
        api.tabManager.initFirstTab(cur, 'out', '計画');
    }, { fileList: fm.listFiles(), cur: outPath, structure: fm.getStructureForWebview(), folderName });
    await page.evaluate(({ outPath, data, id }) => {
        (window as any).__testApi.emitHostMessage({ type: 'updateData', kind: 'out', fileChangeId: id, outFileKey: outPath, data });
    }, { outPath, data: JSON.parse(fs.readFileSync(outPath, 'utf8')), id: fm.getFileChangeId() });
    await page.evaluate(() => { (window as any).__testApi.notesMessages.length = 0; });
    async function pump(): Promise<void> {
        for (let round = 0; round < 10; round++) {
            const msgs: any[] = await page.evaluate(() => {
                const api = (window as any).__testApi;
                const tabOpens: any[] = [];
                for (let i = api.messages.length - 1; i >= 0; i--) {
                    if (api.messages[i] && api.messages[i].type === 'notesOpenFile') { tabOpens.unshift(api.messages.splice(i, 1)[0]); }
                }
                return api.notesMessages.splice(0).concat(tabOpens);
            });
            if (msgs.length === 0) { break; }
            for (const m of msgs) { await H.mh.handleNotesMessage(m.type === 'openFile' ? { type: 'notesOpenFile', filePath: m.filePath } : m, fm, sender, platform); }
            for (const r of fromHost.splice(0)) {
                await page.evaluate((x) => {
                    const w = window as any;
                    w.__testApi.emitHostMessage(x);
                    if (x && x.type === 'notesFileListChanged' && typeof w.__notesFileListHandler === 'function') {
                        w.__notesFileListHandler(x.fileList, x.currentFile, x.structure, x.noteFolderName);
                    }
                }, r);
            }
        }
    }
    return { pump, outPath };
}

test.describe('Notes のキャンバスの重なり順のキー（spec 20261212-1730-canvas-zorder-step-frame-fill D3）', () => {
    test('CZF-AC-2: Notes — canvas が処理しなかった Cmd+] / Cmd+Shift+] / Cmd+[（何も選んでいない）は外へ通るが、隠れた outliner の scope を変えず focus も取らない（JIS の [ のキー — code が BracketRight — も）', async ({ page }) => {
        const env = await bootNotes(page);
        // outliner の node に focus（focusedNodeId — 隠れた outliner の Cmd+] はこの node へ scope を移していた）
        await page.locator('.outliner-container .outliner-node .outliner-text').first().click();
        await expect(page.locator('.outliner-breadcrumb')).not.toHaveClass(/is-visible/);
        // ツリーの新規から canvas を作って開く（outliner は隠れる）
        await page.locator('#filePanelAddCanvas').click();
        const input = page.locator('#notesFileList .file-panel-item.is-canvas input.file-panel-rename-input');
        await input.fill('重なり');
        await input.press('Enter');
        await env.pump();
        await expect(page.locator('.canvas-container .canvas-root')).toBeVisible();
        await expect(page.locator('.outliner-container')).toBeHidden();
        await page.locator('.canvas-container .canvas-root').focus();
        await recordWindowKeys(page);
        await page.keyboard.press(`${MOD}+BracketRight`);
        await page.keyboard.press(`${MOD}+Shift+BracketRight`);
        await page.keyboard.press(`${MOD}+BracketLeft`);
        await page.locator('.canvas-container .canvas-root').evaluate((root, mac) => {
            root.dispatchEvent(new KeyboardEvent('keydown', { key: '[', code: 'BracketRight', metaKey: mac, ctrlKey: !mac, bubbles: true, cancelable: true }));
        }, MOD === 'Meta');
        await page.waitForTimeout(150);
        // canvas は止めない（外へ通す — JIS の [ のキーの合成のイベントも）
        expect((await winKeys(page)).length).toBe(4);
        // 隠れた outliner は scope を変えない（パンくずが出ない）・focus は canvas のまま
        await expect(page.locator('.outliner-breadcrumb')).not.toHaveClass(/is-visible/);
        expect(await page.evaluate(() => !!(document.activeElement && document.activeElement.closest('.canvas-container')))).toBe(true);
        // 出てきた outliner も全体のまま
        await page.locator(`#notesFileList [data-item-id="${path.basename(env.outPath, '.out')}"]`).click();
        await env.pump();
        await expect(page.locator('.outliner-container')).toBeVisible();
        await expect(page.locator('.outliner-breadcrumb')).not.toHaveClass(/is-visible/);
    });
});
