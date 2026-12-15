/**
 * canvas-frame-style.spec.ts — フレームの角・色・線の種類と、アイコンから「アイコン＋フレーム」を作る（spec 20261211-1911-canvas-frame-style-icon-frame）
 *
 * - CFS-AC-2（D2 / D3）: 浮くパネル・右クリックの「角」（角丸 / 直角）「色」（まとめて・線・中 — 付箋と同じ 9 色・透明（線と中）・ほかの色…・
 *   元に戻す）「線の種類」（破線 / 実線）が効き、それぞれ 1 回の undo、複数のフレームにまとめて効く。色のポップアップは Esc・外のクリックで閉じ、
 *   キーで選べる（処理したキーだけ止める — L-20261202-key-routing-across-panes）。欄の無いフレームは今の見た目（1px も変わらない）
 * - CFS-AC-3（D3 / D4 / D5）: アイコンの「フレームにする」（右クリック・浮くパネル）で、名前・直角・実線・アイコンのいちばん多い色（本物の SVG と
 *   PNG — host が読んだ data URL の画素を数える）・角の小さなアイコン・400×300・左上の位置・付いていた線の付け直し（線に付いた線も）・レイヤーと
 *   重なりの順のフレームになり、1 回の undo で戻る。色の取れないアイコン（灰色だけ・読めない・返事が来ない）は既定の色。角のアイコンはフレームの
 *   一部（押すとフレームを選ぶ・動かすとフレームごと・ダブルクリックで名前を書かない・左上の角から大きさを変えても角に付く・外せる）
 * - CFS-AC-4（D5）: 選んだ所の画像（保存の SVG・コピーの PNG）でも、フレームの色・角・線の種類・角のアイコンで描く
 * - spec 20261212-1730-canvas-zorder-step-frame-fill で改めた所（このファイルの今までの test の期待も直した）: 色は付箋と同じ 20 色（D4 — 9 色の
 *   並びの期待をパレットの全部に）・中の色は地の色と 12% で混ぜた不透明な色（D1 — 色の 12% の rgba の期待を、地の色から数えた色に）・浮くパネル /
 *   右クリックに重なり順（D2 / D3 — 操作の並びの期待に 最前面へ・1 つ前へ・1 つ後ろへ・最背面へ。2026-12-13 の改め 2 でフレームには出さなくなった —
 *   操作の並びの期待から外した）・「フレームにする」のフレームはそのレイヤーの一番奥（D4 — 並びの期待）。新しい確かめは CZF-AC-1 / CZF-AC-3（この
 *   ファイルの最後）
 * - 2026-12-11 レビューの直し（名前に「2026-12-11 レビュー」）: 「ほかの色…」は undo・選び直しで終わる（CFS-AC-2）・押した状態の透明 / ほかの色… /
 *   元に戻すの丸は見本のまま（CFS-AC-2）・パレットに無い色名は color の色で描く（CFS-AC-2）・ロックのレイヤーの角のアイコンの上で付箋を作らない
 *   （CFS-AC-3）・淡い色はほかの色があれば後回し（CFS-AC-3 — 自作の pale-heavy.svg）
 *
 * ハーネス: test/build-standalone-canvas.js → test/html/standalone-canvas.html（本物の canvas.js / canvas-render.js / canvas-model.js / canvas.css・
 * 本物の ja の i18n の表）。アイコンの画像は host の代わりの setExportImageStubs（requestCanvasExportImages の返事 — 本物の host が読むのと同じ
 * data URL）。見本の画像は test/fixtures/canvas-icons/（自作の SVG・PNG）
 *
 * 落ちることの確かめ方: 作業ツリーを写し（node_modules は symlink・playwright.config.ts の port を 3000 以外に）、写しの canvas-model.js /
 * canvas-render.js / canvas.js からこの spec の変更（フレームの見た目・角のアイコン・浮くパネル / 右クリックの項目・フレームにする）だけを外して
 * test/build-standalone-canvas.js を作り直し、このファイルを回すと 8 件すべて落ちる（2026-12-11 に確かめた）。レビューの直しの 5 件も同じ写しで、
 * 直し（canvas.js の framePickAlive・closePopups・lockedCoverAt の角のアイコン・canvas-render.js の frameColorHex・淡い色の後回し・canvas.css の
 * [aria-pressed] の見本）だけを逆に当てると 5 件すべて落ちる（2026-12-11 に確かめた）
 */
import { test, expect, Page } from '@playwright/test';
import * as fs from 'fs';
import * as path from 'path';

const MOD = process.platform === 'darwin' ? 'Meta' : 'Control';
type P = { x: number; y: number };

const FIX = path.join(__dirname, '..', 'fixtures', 'canvas-icons');
const dataUrlOf = (name: string) => `data:image/${name.endsWith('.svg') ? 'svg+xml' : 'png'};base64,${fs.readFileSync(path.join(FIX, name)).toString('base64')}`;
const PRIVATE_SVG = dataUrlOf('private-subnet.svg');     // 青緑 #00a4a6 に白い鍵
const PUBLIC_PNG = dataUrlOf('public-subnet.png');       // 緑 #7aa116 に白い四角（角は透明）
const GRAY_SVG = dataUrlOf('gray-only.svg');             // 黒・灰色・白だけ
const GRAY_PNG = dataUrlOf('gray-only.png');
/** 白に近い淡い #c8e6fb の面がいちばん広く、濃い #0078d4 が 12% の SVG（Azure の Devices のような形 — 自作） */
const PALE_SVG = dataUrlOf('pale-heavy.svg');
const PALE_SVG_TEXT = fs.readFileSync(path.join(FIX, 'pale-heavy.svg'), 'utf8');
/** 書き出しに埋め込む角のアイコン（青 #0000ff の SVG） */
const BLUE_SVG = 'data:image/svg+xml;base64,' + Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><rect width="10" height="10" fill="#0000ff"/></svg>').toString('base64');

async function setup(page: Page, data: unknown) {
    await page.goto('/standalone-canvas.html');
    await page.waitForFunction(() => (window as any).__testApi?.ready);
    await page.evaluate((d) => {
        const api = (window as any).__testApi;
        api.setExportImageStubs({});
        api.setExportReply(null);
        api.initCanvas(d);
    }, data as any);
}

const doc = (page: Page) => page.evaluate(() => (window as any).FractalCanvas.getDoc());
const view = (page: Page) => page.evaluate(() => (window as any).FractalCanvas.getView());
const selection = async (page: Page): Promise<{ items: string[]; edges: string[] }> => {
    const s = await page.evaluate(() => (window as any).FractalCanvas.getSelection());
    return { items: s.items.slice().sort(), edges: s.edges.slice().sort() };
};
const itemOf = async (page: Page, id: string) => (await doc(page)).items.find((it: any) => it.id === id);
const itemEl = (page: Page, id: string) => page.locator(`.canvas-item[data-id="${id}"]`);
const labelEl = (page: Page, id: string) => page.locator(`.canvas-item[data-id="${id}"] .canvas-frame-label`);
const badgeEl = (page: Page, id: string) => page.locator(`.canvas-item[data-id="${id}"] .canvas-frame-badge`);
const panel = (page: Page) => page.locator('.canvas-float-panel');
const opBtn = (page: Page, op: string) => panel(page).locator(`.canvas-float-btn[data-float-op="${op}"]`);
const panelOps = (page: Page): Promise<string[]> => panel(page).locator('.canvas-float-btn').evaluateAll((bs) => bs.map((b) => b.getAttribute('data-float-op') || ''));
const panelLabels = (page: Page): Promise<string[]> => panel(page).locator('.canvas-float-btn').evaluateAll((bs) => bs.map((b) => b.getAttribute('aria-label') || ''));
const pop = (page: Page) => page.locator('.canvas-float-pop');
const popOption = (page: Page, value: string) => pop(page).locator(`.canvas-float-option[data-float-value="${value}"]`);
const ctxMenu = (page: Page) => page.locator('.canvas-context-menu');
const menuIds = (page: Page): Promise<string[]> => page.locator('.canvas-context-menu [data-canvas-menu]').evaluateAll((bs) => bs.map((b) => b.getAttribute('data-canvas-menu') || ''));
const sent = (page: Page, type: string): Promise<any[]> => page.evaluate((t) => (window as any).__testApi.messages.filter((m: any) => m.type === t), type);

/** 計算済みの見た目（縁の太さ・種類・色・角の丸み・地の色）と、付けた印（data-frame-*） */
async function looksOf(page: Page, id: string) {
    return itemEl(page, id).evaluate((el) => {
        const cs = getComputedStyle(el);
        return {
            borderWidth: cs.borderTopWidth, borderStyle: cs.borderTopStyle, borderColor: cs.borderTopColor, radius: cs.borderTopLeftRadius, background: cs.backgroundColor,
            attrs: Array.from(el.attributes).filter((a) => /^data-frame-/.test(a.name)).map((a) => a.name + '=' + a.value).sort(),
        };
    });
}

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
async function dragWorld(page: Page, from: P, to: P) {
    const a = await screenOf(page, from), b = await screenOf(page, to);
    await page.mouse.move(a.x, a.y);
    await page.mouse.down();
    await page.mouse.move(b.x, b.y, { steps: 6 });
    await page.mouse.up();
}
async function undo(page: Page) { await page.keyboard.press(`${MOD}+z`); }
async function redo(page: Page) { await page.keyboard.press(`${MOD}+Shift+z`); }

const frame = (id: string, x: number, y: number, w: number, h: number, extra: Record<string, unknown> = {}) => ({ id, type: 'frame', x, y, w, h, text: id.toUpperCase(), ...extra });
const sticky = (id: string, x: number, y: number, extra: Record<string, unknown> = {}) => ({ id, type: 'sticky', x, y, w: 160, h: 120, text: id.toUpperCase(), color: 'yellow', ...extra });
const icon = (id: string, x: number, y: number, src: string, label: string, extra: Record<string, unknown> = {}) =>
    ({ id, type: 'image', x, y, w: 64, h: 64, src, label, icon: { library: 'AWS', path: `Groups/${src.split('/').pop()}` }, ...extra });
const lay = (id: string, name: string, extra: Record<string, unknown> = {}) => ({ id, name, visible: true, locked: false, ...extra });
const canvasOf = (items: any[], edges: any[] = [], layers?: any[]) => ({ version: layers ? 3 : 1, id: 'c', title: 'ボード', items, edges, ...(layers ? { layers } : {}) });

/**
 * 青 #3b82f6・赤 #ef4444（付箋のパレットの色）。フレームの中の色は、色を canvas の地の色と 12% で混ぜた不透明な色（spec
 * 20261212-1730-canvas-zorder-step-frame-fill D1 — 20261211-1911 D3 の「色の 12% の rgba」を改めた。期待の色はテストの側で地の色から数える）
 */
const BLUE_HEX = '#3b82f6', RED_HEX = '#ef4444';
const BLUE = 'rgb(59, 130, 246)';

/** CSS の計算済みの色（rgb() / rgba() / color(srgb …)）→ [r, g, b, a]（r・g・b は 0〜255・a は 0〜1） */
function cssRgb(v: string): number[] {
    let m = /^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)(?:\s*[,/]\s*([\d.]+))?\s*\)$/.exec(v);
    if (m) { return [+m[1], +m[2], +m[3], m[4] === undefined ? 1 : +m[4]]; }
    m = /^color\(srgb\s+([-\d.e]+)\s+([-\d.e]+)\s+([-\d.e]+)(?:\s*\/\s*([\d.]+))?\s*\)$/.exec(v);
    if (m) { return [+m[1] * 255, +m[2] * 255, +m[3] * 255, m[4] === undefined ? 1 : +m[4]]; }
    throw new Error('色の形が違う: ' + v);
}
const hexRgb = (h: string) => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)];
/** 色を地の色と 12% で混ぜた色（CSS の color-mix in srgb と同じ式 — テストの側で数える） */
const mix12 = (hex: string, bg: number[]) => hexRgb(hex).map((c, i) => c * 0.12 + bg[i] * 0.88);
const near = (p: number[], q: number[], tol = 2) => p.slice(0, 3).every((v, i) => Math.abs(v - q[i]) <= tol);
const toHex = (c: number[]) => '#' + c.slice(0, 3).map((v) => Math.round(v).toString(16).padStart(2, '0')).join('');
/** canvas の地の色（画面の .canvas-root の背景） */
const canvasBg = async (page: Page) => cssRgb(await page.locator('.canvas-root').evaluate((el) => getComputedStyle(el).backgroundColor));
/** id のフレームの中の色が、hex を canvas の地の色と 12% で混ぜた不透明な色 */
async function expectTint(page: Page, id: string, hex: string) {
    const bg = await canvasBg(page);
    const f = cssRgb((await looksOf(page, id)).background);
    expect(f[3], `${id} の中の色は不透明`).toBe(1);
    expect(near(f, mix12(hex, bg), 1), `${id}: ${f} / ${mix12(hex, bg)}`).toBe(true);
}
/**
 * spec 20261212-1730 の 2026-12-13 の改め（D1）: 色を選んでいない既定のフレームの中 = 今までの既定の薄い灰色（#7f7f7f の 4% — 前の
 * rgba(127, 127, 127, 0.04) と同じ見た目）を地の色と混ぜた不透明な色（テストの側で数える）
 */
const mixDefault = (bg: number[]) => hexRgb('#7f7f7f').map((c, i) => c * 0.04 + bg[i] * 0.96);
/** id のフレーム（色を選んでいない）の中の色が、既定の薄い灰色を canvas の地の色と混ぜた不透明な色 */
async function expectDefaultFill(page: Page, id: string) {
    const bg = await canvasBg(page);
    const f = cssRgb((await looksOf(page, id)).background);
    expect(f[3], `${id} の中の色は不透明（既定の色のフレームも — 2026-12-13 の改め）`).toBe(1);
    expect(near(f, mixDefault(bg), 1), `${id}: ${f} / ${mixDefault(bg)}`).toBe(true);
}
/** 付箋・フレームの色の選択肢のパレット（本物の NOTES_COLOR_PALETTE の名前 — 20 色） */
const paletteNames = (page: Page): Promise<string[]> => page.evaluate(() => (window as any).NOTES_COLOR_PALETTE.map((p: any) => p.name));
const Z = ['front', 'forward', 'backward', 'back'];

test.describe('キャンバスのフレームの見た目とアイコン＋フレーム（spec 20261211-1911-canvas-frame-style-icon-frame）', () => {
    test('CFS-AC-2: 浮くパネルの「角」「色」（まとめて・線・中・透明・ほかの色…・元に戻す）「線の種類」が選んだフレームの全部に効き、それぞれ 1 回の undo で戻る。欄の無いフレームは今の見た目のまま', async ({ page }) => {
        await setup(page, canvasOf([frame('f', 100, 100, 400, 260), frame('g', 600, 100, 400, 260), sticky('s', 120, 500)]));
        const plain = await looksOf(page, 'f');
        // 欄の無いフレーム = 今の見た目（canvas.css の .canvas-item--frame のまま: 破線・角丸 = --fr-radius-md・薄い灰色の地。印は付けない）。
        // 2026-12-13 の改め（spec 20261212-1730 D1）: 薄い灰色の地は不透明（地の色と混ぜた色 — 前は半透明の rgba(127, 127, 127, 0.04) を確かめていた）
        const radiusToken = await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--fr-radius-md').trim());
        expect(plain).toMatchObject({ borderStyle: 'dashed', radius: radiusToken, attrs: [] });
        await expectDefaultFill(page, 'f');
        expect(parseFloat(plain.borderWidth)).toBeGreaterThan(0);
        const plainShot = await itemEl(page, 'f').screenshot();

        // 1 つ: 角・色・線の種類・名前を変える（アイコンが無いので「アイコンを外す」は出さない）
        await labelEl(page, 'f').click();
        await expect(panel(page)).toBeVisible();
        // spec 20261212-1730 2026-12-13 の改め 2: フレームには重なり順（最前面へ・1 つ前へ・1 つ後ろへ・最背面へ）を出さない（前の期待: D2 / D3 で出す）
        expect(await panelOps(page)).toEqual(['frame-corner', 'frame-color', 'frame-line', 'rename', 'delete', 'more']);
        expect(await panelLabels(page)).toEqual(['角', '色', '線の種類', '名前を変える', '削除', 'ほかの操作']);
        // 2 つ（Shift で g を足す）: 角・色・線の種類は全部に（名前は 1 つのときだけ）。2 つなので揃え 6 つも出る（2026-12-15 — 揃える・等間隔:
        // test/specs/canvas-align.spec.ts の ALN-7）
        await labelEl(page, 'g').click({ modifiers: ['Shift'] });
        expect((await selection(page)).items).toEqual(['f', 'g']);
        expect(await panelOps(page)).toEqual(['frame-corner', 'frame-color', 'frame-line', 'align-left', 'align-hcenter', 'align-right', 'align-top', 'align-vcenter', 'align-bottom', 'delete', 'more']);

        // 角: 角丸（今 — 印）/ 直角 → 直角
        await opBtn(page, 'frame-corner').click();
        await expect(pop(page)).toBeVisible();
        expect(await pop(page).locator('.canvas-float-option').evaluateAll((bs) => bs.map((b) => [b.getAttribute('data-float-value'), b.getAttribute('aria-label'), b.getAttribute('aria-pressed')])))
            .toEqual([['round', '角丸', 'true'], ['square', '直角', 'false']]);
        await popOption(page, 'square').click();
        await expect(pop(page)).toBeHidden();
        expect([(await itemOf(page, 'f')).corner, (await itemOf(page, 'g')).corner]).toEqual(['square', 'square']);
        expect((await looksOf(page, 'g')).radius).toBe('0px');
        await expect(opBtn(page, 'frame-corner').locator('svg')).toHaveClass(/canvas-icon--cornerSquare/);

        // 線の種類: 破線（今）/ 実線 → 実線
        await opBtn(page, 'frame-line').click();
        expect(await pop(page).locator('.canvas-float-option').evaluateAll((bs) => bs.map((b) => [b.getAttribute('data-float-value'), b.getAttribute('aria-label'), b.getAttribute('aria-pressed')])))
            .toEqual([['dashed', '破線', 'true'], ['solid', '実線', 'false']]);
        await popOption(page, 'solid').click();
        expect([(await itemOf(page, 'f')).lineStyle, (await itemOf(page, 'g')).lineStyle]).toEqual(['solid', 'solid']);
        expect((await looksOf(page, 'f')).borderStyle).toBe('solid');

        // 色: まとめて・線・中の 3 つの見出し。どれも付箋と同じ色（spec 20261212-1730 D4: パレットの 20 色）・ほかの色…・元に戻す、線と中は透明も
        // （まとめてには無い）。今の色 = 元に戻す（欄が無い）
        await opBtn(page, 'frame-color').click();
        await expect(pop(page)).toBeVisible();
        await expect(pop(page).locator('.canvas-float-pop-header')).toHaveText(['まとめて', '線', '中']);
        const values = await pop(page).locator('.canvas-float-option').evaluateAll((bs) => bs.map((b) => b.getAttribute('data-float-value')));
        const colors = await paletteNames(page);
        expect(colors.length).toBe(20);
        expect(values).toEqual([
            ...colors.map((n) => 'color:' + n), 'color:#other', 'color:',
            ...colors.map((n) => 'stroke:' + n), 'stroke:none', 'stroke:#other', 'stroke:',
            ...colors.map((n) => 'fill:' + n), 'fill:none', 'fill:#other', 'fill:',
        ]);
        expect(await popOption(page, 'stroke:none').getAttribute('aria-label')).toBe('線: 透明');
        expect(await popOption(page, 'fill:#other').getAttribute('aria-label')).toBe('中: ほかの色…');
        expect(await popOption(page, 'color:').getAttribute('aria-label')).toBe('まとめて: 元に戻す');
        for (const v of ['color:', 'stroke:', 'fill:']) { await expect(popOption(page, v)).toHaveAttribute('aria-pressed', 'true'); }
        await expect(popOption(page, 'color:blue')).toHaveAttribute('aria-pressed', 'false');
        // まとめて = 青: 線は青・中は青を地の色と 12% で混ぜた不透明な色（白と混ぜない — spec 20261212-1730 D1）
        await popOption(page, 'color:blue').click();
        expect([(await itemOf(page, 'f')).color, (await itemOf(page, 'g')).color]).toEqual(['blue', 'blue']);
        expect((await looksOf(page, 'f')).borderColor).toBe(BLUE);
        await expectTint(page, 'f', BLUE_HEX);
        // 線 = 透明（線なし — 太さは同じ）: 中は青の 12% のまま
        await opBtn(page, 'frame-color').click();
        await expect(popOption(page, 'color:blue')).toHaveAttribute('aria-pressed', 'true');
        await popOption(page, 'stroke:none').click();
        expect(await looksOf(page, 'g')).toMatchObject({ borderColor: 'rgba(0, 0, 0, 0)', borderWidth: plain.borderWidth });
        await expectTint(page, 'g', BLUE_HEX);
        // 中 = 赤（中だけ — 線の欄は透明のまま）
        await opBtn(page, 'frame-color').click();
        await popOption(page, 'fill:red').click();
        expect(await itemOf(page, 'f')).toMatchObject({ color: 'blue', stroke: 'none', fill: 'red' });
        await expectTint(page, 'f', RED_HEX);
        // 印: まとめて = 青・線 = 透明・中 = 赤
        await opBtn(page, 'frame-color').click();
        for (const v of ['color:blue', 'stroke:none', 'fill:red']) { await expect(popOption(page, v)).toHaveAttribute('aria-pressed', 'true'); }
        for (const v of ['color:', 'stroke:', 'fill:']) { await expect(popOption(page, v)).toHaveAttribute('aria-pressed', 'false'); }
        // ほかの色…（線）: OS の色の選び方（input type=color）で選んだ色。選んでいる途中の色も描き、全部で 1 回の undo
        await popOption(page, 'stroke:#other').click();
        await expect(pop(page)).toBeHidden();
        const input = page.locator('input.canvas-frame-color-input[type="color"]');
        await expect(input).toHaveCount(1);
        // 選んでいる途中（input だけ — まだ決めていない）の色も描く
        await input.evaluate((el: HTMLInputElement) => { el.value = '#112233'; el.dispatchEvent(new Event('input', { bubbles: true })); });
        expect((await itemOf(page, 'g')).stroke).toBe('#112233');
        await input.fill('#123456');   // 決める（input → change）
        expect([(await itemOf(page, 'f')).stroke, (await itemOf(page, 'g')).stroke]).toEqual(['#123456', '#123456']);
        expect((await looksOf(page, 'f')).borderColor).toBe('rgb(18, 52, 86)');   // 途中の色と決めた色で 1 回の undo（下の undo の 2 つめ）
        // ほかの色… の見本はその色・印
        await opBtn(page, 'frame-color').click();
        await expect(popOption(page, 'stroke:#other')).toHaveAttribute('aria-pressed', 'true');
        expect(await popOption(page, 'stroke:#other').evaluate((b) => getComputedStyle(b).backgroundColor)).toBe('rgb(18, 52, 86)');
        // 元に戻す（中）: 中の欄だけ消す — 中はまとめての青（地の色と 12% で混ぜた色）に戻る
        await popOption(page, 'fill:').click();
        expect(await itemOf(page, 'f')).not.toHaveProperty('fill');
        await expectTint(page, 'f', BLUE_HEX);

        // それぞれ 1 回の undo（新しい順: 中を元に戻す → ほかの色 → 中 = 赤 → 線 = 透明 → まとめて = 青 → 実線 → 直角）
        const steps: Array<[string, Record<string, unknown>]> = [
            ['fill:', { fill: 'red', stroke: '#123456' }],
            ['other', { fill: 'red', stroke: 'none' }],
            ['fill red', { stroke: 'none' }],
            ['stroke none', { color: 'blue' }],
            ['color blue', { lineStyle: 'solid' }],
            ['solid', { corner: 'square' }],
        ];
        await page.keyboard.press('Escape');
        for (const [name, expectF] of steps) {
            await undo(page);
            const f = await itemOf(page, 'f'), g = await itemOf(page, 'g');
            for (const [k, v] of Object.entries(expectF)) { expect(f[k], `${name}: f.${k}`).toBe(v); expect(g[k], `${name}: g.${k}`).toBe(v); }
        }
        await undo(page);
        for (const id of ['f', 'g']) {
            const it = await itemOf(page, id);
            for (const k of ['corner', 'color', 'stroke', 'fill', 'lineStyle', 'icon']) { expect(it, `${id}.${k}`).not.toHaveProperty(k); }
        }
        // 全部を戻したフレームは、はじめと 1px も変わらない
        await page.keyboard.press('Escape');
        await page.mouse.click(5, 300);
        expect(await looksOf(page, 'f')).toEqual(plain);
        expect((await itemEl(page, 'f').screenshot()).equals(plainShot)).toBe(true);
        // やり直し 1 回で直角だけ戻る
        await redo(page);
        expect(await itemOf(page, 'f')).toMatchObject({ corner: 'square' });
        expect(await itemOf(page, 'f')).not.toHaveProperty('lineStyle');
        // 保存した中身も同じ（version 2 — 角・線・中の欄を書いた canvas）
        await page.evaluate(() => (window as any).__testApi.flushSave());
        const saved = await page.evaluate(() => (window as any).__testApi.getSaved());
        expect(saved.version).toBe(2);
        expect(saved.items.find((it: any) => it.id === 'f')).toMatchObject({ corner: 'square' });
    });

    test('CFS-AC-2: 右クリックのメニューにも同じ項目（角・線の種類・色…・アイコンを外す）— 選んでいないフレームの名前の右クリックでそのフレームを選んで出し、色のメニュー（まとめて・線・中の行）もキーで選べ、Esc・外のクリックで閉じる', async ({ page }) => {
        await setup(page, canvasOf([frame('f', 100, 100, 400, 260, { icon: { src: 'images/vpc.svg', library: 'AWS', path: 'Groups/vpc.svg' } }), frame('g', 600, 100, 400, 260), sticky('s', 700, 500)]));
        // 選んでいないフレームの名前の右クリック: そのフレームを選んで縦のメニュー（角・線の種類・色…・アイコンを外す・今までの項目）
        await labelEl(page, 'f').click({ button: 'right' });
        await expect(ctxMenu(page)).toBeVisible();
        expect((await selection(page)).items).toEqual(['f']);
        // spec 20261212-1730 2026-12-13 の改め 2: フレームには重なり順を出さない（前の期待: D2 / D3 で最後に 最前面へ・1 つ前へ・1 つ後ろへ・最背面へ）
        expect(await menuIds(page)).toEqual(['frame-corner-round', 'frame-corner-square', 'frame-line-dashed', 'frame-line-solid', 'frame-color', 'frame-unicon', 'place-link', 'copy-image', 'save-image']);
        await expect(ctxMenu(page).locator('.canvas-context-menu-header')).toHaveText(['角', '線の種類']);
        await expect(ctxMenu(page).locator('[data-canvas-menu="frame-corner-round"]')).toHaveAttribute('aria-checked', 'true');
        await ctxMenu(page).locator('[data-canvas-menu="frame-corner-square"]').click();
        await expect(ctxMenu(page)).toHaveCount(0);
        expect((await itemOf(page, 'f')).corner).toBe('square');
        // 線の種類（キー: ↓ で動いて Enter）
        await labelEl(page, 'f').click({ button: 'right' });
        await expect(ctxMenu(page).locator('[data-canvas-menu="frame-corner-square"]')).toHaveAttribute('aria-checked', 'true');
        for (let i = 0; i < 3; i++) { await page.keyboard.press('ArrowDown'); }
        await expect(ctxMenu(page).locator('[data-canvas-menu="frame-line-solid"]')).toBeFocused();
        await page.keyboard.press('Enter');
        expect((await itemOf(page, 'f')).lineStyle).toBe('solid');
        // 色…: 同じ所に色のメニュー（まとめて・線・中の見出しと行）
        await labelEl(page, 'f').click({ button: 'right' });
        await ctxMenu(page).locator('[data-canvas-menu="frame-color"]').click();
        await expect(page.locator('.canvas-context-menu[data-menu-kind="frame-color"]')).toBeVisible();
        await expect(ctxMenu(page).locator('.canvas-context-menu-header')).toHaveText(['まとめて', '線', '中']);
        const ids = await menuIds(page);
        // spec 20261212-1730 D4: 付箋と同じパレットの 20 色
        const pal = await paletteNames(page);
        expect(ids.filter((i) => i.startsWith('frame-color-'))).toEqual([...pal.map((n) => 'frame-color-' + n), 'frame-color-other', 'frame-color-reset']);
        expect(ids.filter((i) => i.startsWith('frame-stroke-')).slice(-4)).toEqual(['frame-stroke-' + pal[pal.length - 1], 'frame-stroke-none', 'frame-stroke-other', 'frame-stroke-reset']);
        expect(ids.filter((i) => i.startsWith('frame-fill-')).length).toBe(23);
        await expect(ctxMenu(page).locator('[data-canvas-menu="frame-color-reset"]')).toHaveAttribute('aria-checked', 'true');
        // キー: 最初（まとめて の赤 — パレットの最初）から → で青まで → Enter
        await expect(ctxMenu(page).locator('[data-canvas-menu="frame-color-' + pal[0] + '"]')).toBeFocused();
        for (let i = 0; i < pal.indexOf('blue'); i++) { await page.keyboard.press('ArrowRight'); }
        await expect(ctxMenu(page).locator('[data-canvas-menu="frame-color-blue"]')).toBeFocused();
        await page.keyboard.press('Enter');
        await expect(ctxMenu(page)).toHaveCount(0);
        expect((await itemOf(page, 'f')).color).toBe('blue');
        // 中 = 透明（マウス）
        await labelEl(page, 'f').click({ button: 'right' });
        await ctxMenu(page).locator('[data-canvas-menu="frame-color"]').click();
        await expect(ctxMenu(page).locator('[data-canvas-menu="frame-color-blue"]')).toHaveAttribute('aria-checked', 'true');
        await ctxMenu(page).locator('[data-canvas-menu="frame-fill-none"]').click();
        expect(await itemOf(page, 'f')).toMatchObject({ color: 'blue', fill: 'none' });
        expect((await looksOf(page, 'f')).background).toBe('rgba(0, 0, 0, 0)');
        // Esc で閉じる（何も変えない — キーはメニューが受けて外へ流さない）・外のクリックで閉じる
        const before = JSON.stringify(await doc(page));
        await labelEl(page, 'f').click({ button: 'right' });
        await ctxMenu(page).locator('[data-canvas-menu="frame-color"]').click();
        await page.keyboard.press('Escape');
        await expect(ctxMenu(page)).toHaveCount(0);
        expect((await selection(page)).items).toEqual(['f']);
        await labelEl(page, 'f').click({ button: 'right' });
        await ctxMenu(page).locator('[data-canvas-menu="frame-color"]').click();
        await page.mouse.click(5, 400);
        await expect(ctxMenu(page)).toHaveCount(0);
        expect(JSON.stringify(await doc(page))).toBe(before);
        // アイコンを外す（右クリック）: icon の欄だけ消える — 1 回の undo で戻る
        await labelEl(page, 'f').click({ button: 'right' });
        await ctxMenu(page).locator('[data-canvas-menu="frame-unicon"]').click();
        expect(await itemOf(page, 'f')).not.toHaveProperty('icon');
        await expect(badgeEl(page, 'f')).toHaveCount(0);
        await undo(page);
        expect((await itemOf(page, 'f')).icon).toEqual({ src: 'images/vpc.svg', library: 'AWS', path: 'Groups/vpc.svg' });
        // 1 つの操作ごとに 1 回の undo（アイコンを外す → 中 = 透明 → まとめて = 青 → 実線 → 直角）
        await undo(page);
        expect(await itemOf(page, 'f')).not.toHaveProperty('fill');
        await undo(page);
        expect(await itemOf(page, 'f')).not.toHaveProperty('color');
        await undo(page);
        expect(await itemOf(page, 'f')).not.toHaveProperty('lineStyle');
        await undo(page);
        expect(await itemOf(page, 'f')).not.toHaveProperty('corner');
        // 2 つ選んで右クリック: 両方に効く（名前の右クリック — 選んでいるものの 1 つなら選んだまま）
        await labelEl(page, 'f').click();
        await labelEl(page, 'g').click({ modifiers: ['Shift'] });
        await labelEl(page, 'g').click({ button: 'right' });
        expect((await selection(page)).items).toEqual(['f', 'g']);
        await ctxMenu(page).locator('[data-canvas-menu="frame-line-solid"]').click();
        expect([(await itemOf(page, 'f')).lineStyle, (await itemOf(page, 'g')).lineStyle]).toEqual(['solid', 'solid']);
        await undo(page);
        expect([(await itemOf(page, 'f')).lineStyle, (await itemOf(page, 'g')).lineStyle]).toEqual([undefined, undefined]);
    });

    test('CFS-AC-2: 浮くパネルの色のポップアップはキーで選べ（↓ で開いて今の色・←→・Enter）、Esc は選択肢だけを閉じ、外のクリックでも閉じる（処理したキーだけ止める）', async ({ page }) => {
        await setup(page, canvasOf([frame('f', 100, 100, 400, 260, { color: 'green' })]));
        await labelEl(page, 'f').click();
        await expect(panel(page)).toBeVisible();
        // マウスで開いて Esc: 選択肢だけ閉じる（フレームは選んだまま）
        await opBtn(page, 'frame-color').click();
        await expect(pop(page)).toBeVisible();
        await page.keyboard.press('Escape');
        await expect(pop(page)).toBeHidden();
        expect((await selection(page)).items).toEqual(['f']);
        // 外のクリックで閉じる
        await opBtn(page, 'frame-color').click();
        await expect(pop(page)).toBeVisible();
        await page.mouse.click(5, 400);
        await expect(pop(page)).toBeHidden();
        // キーボード: 色のボタンに focus → ↓ で開いて今の色（まとめて の緑）に focus → → で次（パレットの並びの次 — spec 20261212-1730 D4 の 20 色では
        // emerald）→ Enter で選ぶ。focus は色のボタンへ戻る
        await labelEl(page, 'f').click();
        await opBtn(page, 'frame-color').evaluate((b: HTMLElement) => b.focus());
        await page.keyboard.press('ArrowDown');
        await expect(pop(page)).toBeVisible();
        await expect(popOption(page, 'color:green')).toBeFocused();
        await page.keyboard.press('ArrowRight');
        await expect(popOption(page, 'color:emerald')).toBeFocused();
        await page.keyboard.press('Enter');
        await expect(pop(page)).toBeHidden();
        expect((await itemOf(page, 'f')).color).toBe('emerald');
        await expect(opBtn(page, 'frame-color')).toBeFocused();
        // Esc（選択肢を開いた所で）: 選択肢を閉じてボタンへ、もう一度 Esc で canvas へ（フレームは選んだまま・何も変えない）
        await page.keyboard.press('ArrowDown');
        await expect(popOption(page, 'color:emerald')).toBeFocused();
        await page.keyboard.press('Escape');
        await expect(pop(page)).toBeHidden();
        await expect(opBtn(page, 'frame-color')).toBeFocused();
        await page.keyboard.press('Escape');
        await expect(page.locator('.canvas-root')).toBeFocused();
        expect((await selection(page)).items).toEqual(['f']);
        expect((await itemOf(page, 'f')).color).toBe('emerald');
        // 1 回の undo で緑に戻る
        await undo(page);
        expect((await itemOf(page, 'f')).color).toBe('green');
    });

    test('CFS-AC-2: 「ほかの色…」は選んでいる途中に undo したら終わる — OS の色の選び方を閉じたとき（change）・その後に動かした色を塗らない（戻した色をもう一度塗らない・新しい undo を積まない）。別のフレームを選び直した後の色も、開いたときのフレームにも選んだフレームにも塗らない（2026-12-11 レビュー）', async ({ page }) => {
        await setup(page, canvasOf([frame('f', 100, 100, 400, 260), frame('g', 600, 100, 400, 260)]));
        const input = page.locator('input.canvas-frame-color-input[type="color"]');
        const pick = (v: string) => input.evaluate((el: HTMLInputElement, val: string) => { el.value = val; el.dispatchEvent(new Event('input', { bubbles: true })); }, v);
        const decide = () => input.evaluate((el: HTMLInputElement) => { el.dispatchEvent(new Event('change', { bubbles: true })); });
        const api = (name: 'undo' | 'redo') => page.evaluate((n) => (window as any).FractalCanvas[n](), name);
        // 線の「ほかの色…」→ 途中の色 → undo（OS の色の選び方は開いたまま — macOS の色のパネル）→ もう一度動かす → 閉じる
        await labelEl(page, 'f').click();
        await opBtn(page, 'frame-color').click();
        await popOption(page, 'stroke:#other').click();
        await pick('#112233');
        expect((await itemOf(page, 'f')).stroke).toBe('#112233');
        await api('undo');
        expect(await itemOf(page, 'f')).not.toHaveProperty('stroke');
        await pick('#445566');
        await decide();
        expect(await itemOf(page, 'f')).not.toHaveProperty('stroke');
        // 新しい undo を積んでいない: やり直しの履歴が残っている（redo で途中の色）
        await api('redo');
        expect((await itemOf(page, 'f')).stroke).toBe('#112233');
        // 中の「ほかの色…」→ 途中の色 → g を選び直す（開いたまま）→ 動かして閉じる: f は途中の色のまま・g は変えない
        await labelEl(page, 'f').click();
        await opBtn(page, 'frame-color').click();
        await popOption(page, 'fill:#other').click();
        await pick('#00aa00');
        expect((await itemOf(page, 'f')).fill).toBe('#00aa00');
        await labelEl(page, 'g').click();
        expect((await selection(page)).items).toEqual(['g']);
        await pick('#aa0000');
        await decide();
        expect((await itemOf(page, 'f')).fill).toBe('#00aa00');
        expect(await itemOf(page, 'g')).not.toHaveProperty('fill');
        // 途中の色は 1 回の undo（線の途中の色はそのまま）
        await api('undo');
        expect(await itemOf(page, 'f')).not.toHaveProperty('fill');
        expect((await itemOf(page, 'f')).stroke).toBe('#112233');
    });

    test('CFS-AC-2: 色のポップアップの今の色の印 — 「透明」「ほかの色…」「元に戻す」の丸は、押した状態・混ざった状態でも見本のまま（白地に赤い斜線・色の輪・白地）で、印は色の丸と同じ輪だけ（2026-12-11 レビュー）', async ({ page }) => {
        // 並び: g が先（2 つ選んだときの「ほかの色…」の見本は最初のフレーム g の色 — g は自分で選んだ色が無いので色の輪）
        await setup(page, canvasOf([frame('g', 600, 100, 400, 260, { fill: 'none' }), frame('f', 100, 100, 400, 260, { fill: 'none', stroke: '#123456' })]));
        const look = (v: string) => popOption(page, v).evaluate((b) => {
            const cs = getComputedStyle(b);
            return { pressed: b.getAttribute('aria-pressed'), image: cs.backgroundImage, color: cs.backgroundColor, fg: cs.color, outline: cs.outlineStyle };
        });
        await labelEl(page, 'f').click();
        await opBtn(page, 'frame-color').click();
        // 中 = 透明（押した状態）と線の透明（押していない）は同じ見本・印は輪
        const noneOn = await look('fill:none'), noneOff = await look('stroke:none');
        expect([noneOn.pressed, noneOff.pressed]).toEqual(['true', 'false']);
        expect(noneOn.image).toMatch(/^linear-gradient/);
        expect({ image: noneOn.image, color: noneOn.color }).toEqual({ image: noneOff.image, color: noneOff.color });
        expect(noneOn.color).toBe('rgb(255, 255, 255)');
        expect([noneOn.outline, noneOff.outline]).toEqual(['solid', 'none']);
        // まとめて = 元に戻す（押した状態）と中 = 元に戻す（押していない）も同じ見本（地・icon の色）
        const resetOn = await look('color:'), resetOff = await look('fill:');
        expect([resetOn.pressed, resetOff.pressed]).toEqual(['true', 'false']);
        expect({ image: resetOn.image, color: resetOn.color, fg: resetOn.fg }).toEqual({ image: resetOff.image, color: resetOff.color, fg: resetOff.fg });
        expect(resetOn.outline).toBe('solid');
        // 2 つ選ぶ: 線のほかの色… は混ざった状態 — 色の輪のまま
        await page.keyboard.press('Escape');
        await labelEl(page, 'g').click({ modifiers: ['Shift'] });
        await opBtn(page, 'frame-color').click();
        const other = await look('stroke:#other');
        expect(other.pressed).toBe('mixed');
        expect(other.image).toMatch(/^conic-gradient/);
        expect(other.outline).toBe('solid');
    });

    test('CFS-AC-2: この版のパレットに無い色名（新しい版の色 — 例 brown）の線・中は、その欄が無いのと同じに color の色で描き（color も無ければ既定の色）、浮くパネルの色の丸・ミニマップも同じ色。欄の値はそのまま残す（2026-12-11 レビュー）', async ({ page }) => {
        const f = frame('f', 100, 100, 400, 260, { color: 'blue', stroke: 'brown', fill: 'brown' });
        await setup(page, canvasOf([f, frame('g', 600, 100, 400, 260, { stroke: 'brown', fill: 'brown' }), frame('h', 100, 500, 400, 260)]));
        expect(await looksOf(page, 'f')).toMatchObject({ borderColor: BLUE, attrs: ['data-frame-fill=color', 'data-frame-stroke=color'] });
        await expectTint(page, 'f', BLUE_HEX);
        // color の無いフレーム: 既定の色（欄の無いフレームと同じ見た目）
        expect(await looksOf(page, 'g')).toEqual(await looksOf(page, 'h'));
        // 浮くパネルの色の丸 = 描いている線の色（青）
        await labelEl(page, 'f').click();
        expect(await opBtn(page, 'frame-color').locator('.canvas-float-dot').evaluate((d) => getComputedStyle(d).backgroundColor)).toBe(BLUE);
        // ミニマップ（本物の CanvasRender.renderMinimap）: 中は青（既定の薄い灰色ではない）— spec 20261212-1730 D1: 地の色と 12% で混ぜた不透明な色
        // （地の読めない外の canvas は白の上）
        const mini = await page.evaluate((it) => {
            const cv = document.createElement('canvas');
            cv.width = 200; cv.height = 150;
            const t = (window as any).CanvasRender.renderMinimap(cv, { version: 2, id: 'm', title: '', items: [it], edges: [] }, { x: 100, y: 100, w: 10, h: 10 });
            return Array.from(cv.getContext('2d')!.getImageData(Math.round(300 * t.scale + t.ox), Math.round(230 * t.scale + t.oy), 1, 1).data);
        }, f);
        expect(near(mini, mix12(BLUE_HEX, [255, 255, 255])), `ミニマップの中の色: ${mini}`).toBe(true);
        expect(mini[3]).toBe(255);
        // 欄の値はそのまま（保存しても）
        await page.evaluate(() => (window as any).__testApi.flushSave());
        expect(await itemOf(page, 'f')).toMatchObject({ color: 'blue', stroke: 'brown', fill: 'brown' });
    });

    test('CFS-AC-3: アイコンの「フレームにする」（右クリック）で、名前・直角・実線・いちばん多い色（SVG）・角のアイコン・400×300・左上の位置・付いていた線（線に付いた線も）・レイヤーと重なりの順のフレームになり、1 回の undo で元のアイコンに戻る', async ({ page }) => {
        const data = canvasOf([
            sticky('back', 40, 40, { layer: 'L2' }),
            icon('sub', 120, 140, 'images/Private-subnet.svg', 'Private subnet', { layer: 'L2' }),
            sticky('a', 700, 140, { layer: 'L2' }),
            sticky('z', 40, 600),
        ], [
            { id: 'e1', from: 'a', to: 'sub', layer: 'L2' },
            { id: 'e2', from: 'sub', toPoint: { x: 160, y: 520 }, layer: 'L2' },
            // 線に付いた線（e1 の真ん中から下へ）
            { id: 'e3', fromOn: { edge: 'e1', t: 0.5 }, fromPoint: { x: 0, y: 0 }, toPoint: { x: 450, y: 560 }, layer: 'L2' },
        ], [lay('L1', '背景'), lay('L2', '前面')]);
        await setup(page, data);
        await page.evaluate((u) => (window as any).__testApi.setExportImageStubs({ 'images/Private-subnet.svg': u }), PRIVATE_SVG);
        const original = await doc(page);
        const order0 = original.items.map((it: any) => it.id);
        // 右クリック（選んでいないアイコン）: そのアイコンを選んで縦のメニューに「フレームにする」
        await itemEl(page, 'sub').click({ button: 'right', position: { x: 20, y: 20 } });
        await expect(ctxMenu(page)).toBeVisible();
        expect((await selection(page)).items).toEqual(['sub']);
        expect(await menuIds(page)).toContain('to-frame');
        await ctxMenu(page).locator('[data-canvas-menu="to-frame"]').click();
        await expect.poll(async () => (await itemOf(page, 'sub')).type).toBe('frame');
        // host にアイコンの画像を頼んだ（webview は画像の画素を読めない — host が読んだ data URL を数える）
        expect((await sent(page, 'requestCanvasExportImages')).map((m: any) => m.srcs)).toEqual([['images/Private-subnet.svg']]);
        const d = await doc(page);
        const fr = d.items.find((it: any) => it.id === 'sub');
        expect(fr).toEqual({
            id: 'sub', type: 'frame', x: 120, y: 140, w: 400, h: 300, text: 'Private subnet', color: '#00a4a6',
            corner: 'square', lineStyle: 'solid', icon: { src: 'images/Private-subnet.svg', library: 'AWS', path: 'Groups/Private-subnet.svg' }, layer: 'L2',
        });
        // レイヤーはアイコンの所（L2）・重なりの順はそのレイヤーの一番奥（spec 20261212-1730 D4 — 前は並びの同じ位置: order0）
        expect(order0).toContain('sub');
        expect(await page.evaluate(() => { const w = window as any; return w.CanvasModel.layerOrderedItems(w.FractalCanvas.getDoc()).map((it: any) => it.id); })).toEqual(['z', 'sub', 'back', 'a']);
        // 付いていた線はフレームに付いたまま（もう片方の端はそのまま）・線に付いた線もそのまま付いている
        expect(d.edges.find((e: any) => e.id === 'e1')).toMatchObject({ from: 'a', to: 'sub' });
        expect(d.edges.find((e: any) => e.id === 'e2')).toMatchObject({ from: 'sub', toPoint: { x: 160, y: 520 } });
        const e3 = d.edges.find((e: any) => e.id === 'e3');
        expect(e3.fromOn).toMatchObject({ edge: 'e1' });
        expect(e3.toPoint).toEqual({ x: 450, y: 560 });
        // 付いた端の点は今の e1 の上（フレームに付け直した e1 の形の上）
        const onLine = await page.evaluate(() => {
            const w = window as any, dd = w.FractalCanvas.getDoc(), g = w.CanvasModel.edgeGeometries(dd)['e1'];
            const e = dd.edges.find((x: any) => x.id === 'e3');
            return w.CanvasModel.edgeShapeNearest(g, e.fromPoint.x, e.fromPoint.y).dist;
        });
        expect(onLine).toBeLessThan(0.01);
        // 見た目: 直角・実線・線は青緑・中は青緑の 12%・左上の角の中に 32 × 32 の角のアイコン（フレームの一部）。選んだまま
        expect(await looksOf(page, 'sub')).toMatchObject({ borderStyle: 'solid', radius: '0px', borderColor: 'rgb(0, 164, 166)' });
        await expectTint(page, 'sub', '#00a4a6');   // 中は青緑を地の色と 12% で混ぜた不透明な色（spec 20261212-1730 D1）
        await expect(labelEl(page, 'sub')).toHaveText('Private subnet');
        await expect(badgeEl(page, 'sub')).toHaveCount(1);
        expect(await badgeEl(page, 'sub').locator('img').getAttribute('data-canvas-src')).toBe('images/Private-subnet.svg');
        const fb = (await itemEl(page, 'sub').boundingBox())!, bb = (await badgeEl(page, 'sub').boundingBox())!;
        const v = await view(page), bw = parseFloat((await looksOf(page, 'sub')).borderWidth);
        expect(Math.abs(bb.x - (fb.x + bw * v.scale))).toBeLessThan(0.6);   // 縁の内側の左上の角
        expect(Math.abs(bb.y - (fb.y + bw * v.scale))).toBeLessThan(0.6);
        expect(Math.abs(bb.width - 32 * v.scale)).toBeLessThan(0.6);
        expect(Math.abs(bb.height - 32 * v.scale)).toBeLessThan(0.6);
        expect((await selection(page)).items).toEqual(['sub']);
        // 浮くパネルはフレームのもの（角のアイコンがあるので「アイコンを外す」も。重なり順は無い — spec 20261212-1730 2026-12-13 の改め 2）
        await expect(panel(page)).toBeVisible();
        expect(await panelOps(page)).toEqual(['frame-corner', 'frame-color', 'frame-line', 'rename', 'frame-unicon', 'layer', 'delete', 'more']);
        // 1 回の undo で元のアイコンに戻る（中身がそのまま同じ）
        await undo(page);
        expect(await doc(page)).toEqual(original);
        await expect(itemEl(page, 'sub')).toHaveClass(/canvas-item--icon/);
    });

    test('CFS-AC-3: 浮くパネルの「フレームにする」— PNG のアイコンのいちばん多い色（白い所・透明な角は数えない）・名前の無いアイコンは画像のファイル名。2 つ選べば両方を 1 回の undo で', async ({ page }) => {
        await setup(page, canvasOf([
            icon('pub', 100, 100, 'images/Public-subnet.png', 'Public subnet'),
            icon('noname', 700, 100, 'images/Private-subnet.svg', ''),
        ]));
        await page.evaluate(({ a, b }) => (window as any).__testApi.setExportImageStubs({ 'images/Public-subnet.png': a, 'images/Private-subnet.svg': b }), { a: PUBLIC_PNG, b: PRIVATE_SVG });
        await itemEl(page, 'pub').click({ position: { x: 10, y: 10 } });
        await expect(panel(page)).toBeVisible();
        expect(await panelOps(page)).toEqual(['rename', 'to-frame', ...Z, 'delete', 'more']);   // spec 20261212-1730 D3: 1 つ前へ / 1 つ後ろへも
        expect(await panelLabels(page)).toContain('フレームにする');
        await itemEl(page, 'noname').click({ position: { x: 10, y: 10 }, modifiers: ['Shift'] });
        // 2 つなので揃え 6 つも出る（2026-12-15 — 揃える・等間隔: test/specs/canvas-align.spec.ts の ALN-7）
        expect(await panelOps(page)).toEqual(['to-frame', 'align-left', 'align-hcenter', 'align-right', 'align-top', 'align-vcenter', 'align-bottom', ...Z, 'delete', 'more']);
        await opBtn(page, 'to-frame').click();
        await expect.poll(async () => (await doc(page)).items.map((it: any) => it.type)).toEqual(['frame', 'frame']);
        const d = await doc(page);
        expect(d.items[0]).toMatchObject({ id: 'pub', text: 'Public subnet', color: '#7aa116', x: 100, y: 100, w: 400, h: 300, corner: 'square', lineStyle: 'solid' });
        expect(d.items[1]).toMatchObject({ id: 'noname', text: 'Private-subnet', color: '#00a4a6', icon: { src: 'images/Private-subnet.svg' } });
        // 1 回の画像の頼み（2 枚まとめて）・1 回の undo で両方が戻る
        expect((await sent(page, 'requestCanvasExportImages')).length).toBe(1);
        await undo(page);
        expect((await doc(page)).items.map((it: any) => it.type)).toEqual(['image', 'image']);
        // いちばん多い色の数え方（本物の関数）: 灰色の上の小さな色の点（2% 未満）は数えない・グラデーションはいちばん多いまとまり
        const counts = await page.evaluate(() => {
            const R = (window as any).CanvasRender;
            const px = (list: number[][]) => new Uint8ClampedArray(list.flat());
            const gray = Array.from({ length: 99 }, () => [120, 125, 130, 255]);
            const dot = R.dominantColorOfPixels(px(gray.concat([[255, 0, 0, 255]])));
            const grad = R.dominantColorOfPixels(px([...Array.from({ length: 30 }, () => [237, 113, 0, 255]), ...Array.from({ length: 20 }, () => [200, 80, 0, 255]), ...Array.from({ length: 50 }, () => [255, 255, 255, 255])]));
            const clear = R.dominantColorOfPixels(px(Array.from({ length: 10 }, () => [255, 0, 0, 10])));
            const svgFill = R.svgDominantColor('<svg><rect fill="#FFF"/><path style="fill:#7AA116"/><path fill="#7AA116"/><path stroke="#ff0000"/></svg>');
            return { dot, grad, clear, svgFill };
        });
        expect(counts).toEqual({ dot: null, grad: '#ed7100', clear: null, svgFill: '#7aa116' });
    });

    test('CFS-AC-3: 色の取れないアイコン（灰色だけの SVG・PNG・読めない画像・host の返事が来ない）は既定の色のフレーム（color を書かない）', async ({ page }) => {
        await setup(page, canvasOf([
            icon('gs', 100, 100, 'images/gray.svg', 'Cloud'),
            icon('gp', 300, 100, 'images/gray.png', 'Cloud PNG'),
            icon('bad', 500, 100, 'images/broken.svg', 'Broken'),
        ]));
        await page.evaluate(({ s, p }) => (window as any).__testApi.setExportImageStubs({ 'images/gray.svg': s, 'images/gray.png': p, 'images/broken.svg': { error: 'not-image' } }), { s: GRAY_SVG, p: GRAY_PNG });
        for (const id of ['gs', 'gp', 'bad']) {
            await itemEl(page, id).click({ button: 'right', position: { x: 10, y: 10 } });
            await ctxMenu(page).locator('[data-canvas-menu="to-frame"]').click();
            await expect.poll(async () => (await itemOf(page, id)).type).toBe('frame');
            const it = await itemOf(page, id);
            expect(it, id).not.toHaveProperty('color');
            expect(it).toMatchObject({ corner: 'square', lineStyle: 'solid', w: 400, h: 300 });
        }
        // 既定の色で描く（線は今の既定の色・中は今の薄い灰色 — 直角・実線だけ変わる）。2026-12-13 の改め（spec 20261212-1730 D1）: 中の薄い灰色は
        // 地の色と混ぜた不透明な色（前は半透明の rgba(127, 127, 127, 0.04) を確かめていた）
        expect(await looksOf(page, 'gs')).toMatchObject({ borderStyle: 'solid', radius: '0px', attrs: ['data-frame-corner=square', 'data-frame-line=solid'] });
        await expectDefaultFill(page, 'gs');
        // host の返事が来ない: 待ちきれなければ（3 秒）既定の色で作る
        await setup(page, canvasOf([icon('slow', 100, 100, 'images/slow.svg', 'Slow')]));
        await page.evaluate((u) => (window as any).__testApi.setExportImageStubs({ 'images/slow.svg': u }, { hold: true }), PRIVATE_SVG);
        await itemEl(page, 'slow').click({ button: 'right', position: { x: 10, y: 10 } });
        await ctxMenu(page).locator('[data-canvas-menu="to-frame"]').click();
        await page.waitForTimeout(500);
        expect((await itemOf(page, 'slow')).type).toBe('image');
        await expect.poll(async () => (await itemOf(page, 'slow')).type, { timeout: 6000 }).toBe('frame');
        expect(await itemOf(page, 'slow')).not.toHaveProperty('color');
        // 遅れて届いた返事では何も変えない（1 回だけ）
        const before = JSON.stringify(await doc(page));
        await page.evaluate(() => (window as any).__testApi.releaseExportImages());
        await page.waitForTimeout(300);
        expect(JSON.stringify(await doc(page))).toBe(before);
    });

    test('CFS-AC-3: 角のアイコンはフレームの一部 — 押すとフレームを選び（別に選べない）、ドラッグはフレームごと動き、ダブルクリックしても名前を書かない。左上の角から大きさを変えても角に付き、「アイコンを外す」で消える（1 回の undo で戻る）', async ({ page }) => {
        await setup(page, canvasOf([
            frame('f', 100, 100, 400, 300, { corner: 'square', lineStyle: 'solid', color: 'blue', icon: { src: 'images/vpc.svg', library: 'AWS', path: 'Groups/vpc.svg' } }),
            sticky('in', 200, 200),
        ]));
        // 角のアイコンを押す: フレームを選ぶ
        await badgeEl(page, 'f').click({ position: { x: 16, y: 16 } });
        expect(await selection(page)).toEqual({ items: ['f'], edges: [] });
        // ダブルクリック: 名前を書かない・付箋も作らない
        await badgeEl(page, 'f').dblclick({ position: { x: 16, y: 16 } });
        await page.waitForTimeout(100);
        await expect(page.locator('.canvas-item--editing')).toHaveCount(0);
        expect((await doc(page)).items.length).toBe(2);
        // ドラッグ: フレームごと（中の付箋も）動く — 1 回の undo
        await dragWorld(page, { x: 116, y: 116 }, { x: 156, y: 146 });
        expect([(await itemOf(page, 'f')).x, (await itemOf(page, 'f')).y, (await itemOf(page, 'in')).x, (await itemOf(page, 'in')).y]).toEqual([140, 130, 240, 230]);
        await undo(page);
        expect([(await itemOf(page, 'f')).x, (await itemOf(page, 'f')).y]).toEqual([100, 100]);
        // 左上の角のハンドルで大きさを変える: 角のアイコンは左上の角に付いてくる（32 × 32 のまま）
        await badgeEl(page, 'f').click({ position: { x: 16, y: 16 } });
        await dragWorld(page, { x: 100, y: 100 }, { x: 60, y: 80 });
        expect(await itemOf(page, 'f')).toMatchObject({ x: 60, y: 80, w: 440, h: 320 });
        const fb = (await itemEl(page, 'f').boundingBox())!, bb = (await badgeEl(page, 'f').boundingBox())!;
        const v = await view(page), bw = parseFloat((await looksOf(page, 'f')).borderWidth);
        expect(Math.abs(bb.x - (fb.x + bw * v.scale))).toBeLessThan(0.6);
        expect(Math.abs(bb.y - (fb.y + bw * v.scale))).toBeLessThan(0.6);
        expect(Math.abs(bb.width - 32 * v.scale)).toBeLessThan(0.6);
        // 角丸のフレームでは角のアイコンの左上を丸みの内側で切る（フレームの丸み − 線の太さ 1.5px — 縁の内側の丸みに収まる）
        expect(await badgeEl(page, 'f').evaluate((b) => getComputedStyle(b).borderTopLeftRadius)).toBe('0px');
        await opBtn(page, 'frame-corner').click();
        await popOption(page, 'round').click();
        const outer = parseFloat((await looksOf(page, 'f')).radius), inner = parseFloat(await badgeEl(page, 'f').evaluate((b) => getComputedStyle(b).borderTopLeftRadius));
        expect(inner).toBeCloseTo(outer - 1.5, 3);
        expect(inner).toBeLessThanOrEqual(outer - parseFloat((await looksOf(page, 'f')).borderWidth));
        // 浮くパネルの「アイコンを外す」: icon の欄だけ消える（色・角などはそのまま）。1 回の undo で戻る
        await opBtn(page, 'frame-unicon').click();
        expect(await itemOf(page, 'f')).not.toHaveProperty('icon');
        expect(await itemOf(page, 'f')).toMatchObject({ color: 'blue', lineStyle: 'solid' });
        await expect(badgeEl(page, 'f')).toHaveCount(0);
        expect(await panelOps(page)).not.toContain('frame-unicon');
        await undo(page);
        expect((await itemOf(page, 'f')).icon).toEqual({ src: 'images/vpc.svg', library: 'AWS', path: 'Groups/vpc.svg' });
        await expect(badgeEl(page, 'f')).toHaveCount(1);
    });

    test('CFS-AC-3: ロックのレイヤーのフレームの角のアイコンも見えている所（フレームの一部 — 名前と同じ）: ダブルクリックしても下に付箋を作らない。枠の中の透けて見える所は今までどおり（2026-12-11 レビュー）', async ({ page }) => {
        await setup(page, canvasOf([frame('f', 100, 100, 400, 300, { layer: 'L2', corner: 'square', icon: { src: 'images/vpc.svg', library: 'AWS', path: 'Groups/vpc.svg' } })], [],
            [lay('L1', '背景'), lay('L2', '前面', { locked: true })]));
        const ids = async () => (await doc(page)).items.map((it: any) => it.id);
        const bb = (await badgeEl(page, 'f').boundingBox())!;
        await page.mouse.dblclick(bb.x + bb.width / 2, bb.y + bb.height / 2);
        await page.waitForTimeout(150);
        expect(await ids()).toEqual(['f']);
        await expect(page.locator('.canvas-item--editing')).toHaveCount(0);
        const lb = (await labelEl(page, 'f').boundingBox())!;
        await page.mouse.dblclick(lb.x + lb.width / 2, lb.y + lb.height / 2);
        await page.waitForTimeout(150);
        expect(await ids()).toEqual(['f']);
        // 枠の中の何も無い所（透けて見える — 下に置ける）: 付箋を作る
        const s = await screenOf(page, { x: 300, y: 250 });
        await page.mouse.dblclick(s.x, s.y);
        await expect.poll(async () => (await ids()).length).toBe(2);
    });

    test('CFS-AC-3: いちばん多い色は、白に近い淡い色（相対輝度 0.6 より上 — 白の地で線も中も見えない）を、ほかの色の画素が十分あれば後回しにする（Azure のような淡い面の多いアイコン — 画素でも SVG の文字でも）。淡い色しか無ければ淡い色（2026-12-11 レビュー）', async ({ page }) => {
        await setup(page, canvasOf([icon('az', 100, 100, 'images/Devices.svg', 'Devices')]));
        await page.evaluate((u) => (window as any).__testApi.setExportImageStubs({ 'images/Devices.svg': u }), PALE_SVG);
        // 本物の「フレームにする」（host が読んだ data URL の画素を数える）: 淡い #c8e6fb ではなく濃い #0078d4
        await itemEl(page, 'az').click({ button: 'right', position: { x: 10, y: 10 } });
        await ctxMenu(page).locator('[data-canvas-menu="to-frame"]').click();
        await expect.poll(async () => (await itemOf(page, 'az')).type).toBe('frame');
        expect((await itemOf(page, 'az')).color).toBe('#0078d4');
        // 本物の数え方: 淡い 60%・濃い 30% → 濃い色。淡い色だけ・濃い色が少なすぎる（2% 未満）→ 淡い色。SVG の文字（画素を読めないとき）も同じ
        const r = await page.evaluate((svgText) => {
            const R = (window as any).CanvasRender;
            const px = (list: number[][]) => new Uint8ClampedArray(list.flat());
            const rep = (n: number, c: number[]) => Array.from({ length: n }, () => c);
            const PALE = [200, 230, 251, 255], DARK = [19, 144, 223, 255], WHITE = [255, 255, 255, 255];
            return {
                mixed: R.dominantColorOfPixels(px([...rep(60, PALE), ...rep(30, DARK), ...rep(10, WHITE)])),
                paleOnly: R.dominantColorOfPixels(px([...rep(70, PALE), ...rep(30, WHITE)])),
                tinyDark: R.dominantColorOfPixels(px([...rep(97, PALE), ...rep(1, DARK), ...rep(2, WHITE)])),
                svgText: R.svgDominantColor(svgText),
                svgPaleOnly: R.svgDominantColor('<svg><rect fill="#C8E6FB"/><rect fill="#c8e6fb"/><rect fill="#FFFFFF"/></svg>'),
            };
        }, PALE_SVG_TEXT);
        expect(r).toEqual({ mixed: '#1390df', paleOnly: '#c8e6fb', tinyDark: '#c8e6fb', svgText: '#0078d4', svgPaleOnly: '#c8e6fb' });
    });

    test('CFS-AC-4: 選んだ所の画像（保存の SVG・コピーの PNG）でも、フレームの色・角・線の種類・角のアイコンで描く', async ({ page }) => {
        await setup(page, canvasOf([
            frame('f1', 40, 40, 300, 200, { corner: 'square', lineStyle: 'solid', color: 'blue', icon: { src: 'images/badge.svg', library: 'AWS', path: 'g/badge.svg' } }),
            frame('f2', 400, 40, 300, 200, { stroke: 'none', fill: 'red' }),
            frame('f3', 40, 320, 300, 200),
        ]));
        await page.evaluate((u) => (window as any).__testApi.setExportImageStubs({ 'images/badge.svg': u }), BLUE_SVG);
        await labelEl(page, 'f1').click();
        await labelEl(page, 'f2').click({ modifiers: ['Shift'] });
        await labelEl(page, 'f3').click({ modifiers: ['Shift'] });
        // 保存（SVG）
        await opBtn(page, 'more').click();
        await page.locator('.canvas-float-pop .canvas-float-option[data-float-value="save-image"]').click();
        await expect.poll(async () => (await sent(page, 'exportCanvasImage')).length, { timeout: 15000 }).toBe(1);
        expect((await sent(page, 'requestCanvasExportImages')).map((m: any) => m.srcs)).toEqual([['images/badge.svg']]);
        const svg = (await sent(page, 'exportCanvasImage'))[0].svg as string;
        const r = await page.evaluate((text) => {
            const d = new DOMParser().parseFromString(text, 'image/svg+xml');
            const g = (id: string) => d.querySelector('g[data-item-id="' + id + '"]')!;
            const paths = (id: string) => Array.from(g(id).querySelectorAll(':scope > path')).map((p) => ({
                d: p.getAttribute('d') || '', fill: p.getAttribute('fill'), fillOpacity: p.getAttribute('fill-opacity'), stroke: p.getAttribute('stroke'), dash: p.getAttribute('stroke-dasharray'),
            }));
            const imgs = (id: string) => Array.from(g(id).querySelectorAll('image')).map((im) => ({
                href: im.getAttribute('xlink:href') || im.getAttributeNS('http://www.w3.org/1999/xlink', 'href'), x: im.getAttribute('x'), y: im.getAttribute('y'), w: im.getAttribute('width'), h: im.getAttribute('height'),
            }));
            return { err: d.getElementsByTagName('parsererror').length, f1: paths('f1'), f2: paths('f2'), f3: paths('f3'), img1: imgs('f1'), img2: imgs('f2') };
        }, svg);
        expect(r.err).toBe(0);
        // f1: 地 = 青を書き出しの地（白）と 12% で混ぜた不透明な色（spec 20261212-1730 D1 — 前は青の 12% の半透明）（角のある四角 — 弧が無い）・
        // 縁 = 青の実線（輪 — 破線の線ではない）・角のアイコン = 埋め込んだ画像（左上の角の中・32 × 32）
        const tintOnWhite = (hex: string) => (p: { fill: string | null }) => {
            const want = mix12(hex, [255, 255, 255]);
            return !!p.fill && /^#[0-9a-f]{6}$/i.test(p.fill) && hexRgb(p.fill).every((v, i) => Math.abs(v - want[i]) <= 1);
        };
        const bg1 = r.f1.find((p) => tintOnWhite(BLUE_HEX)(p) && !p.fillOpacity)!;
        expect(bg1, JSON.stringify(r.f1)).toBeTruthy();
        expect(bg1.d).not.toMatch(/A/);
        const ring1 = r.f1.find((p) => p.fill === '#3b82f6' && !p.fillOpacity)!;
        expect(ring1, JSON.stringify(r.f1)).toBeTruthy();
        expect(r.f1.some((p) => p.dash)).toBe(false);
        const bw1 = parseFloat((await looksOf(page, 'f1')).borderWidth);
        expect(r.img1).toEqual([{ href: BLUE_SVG, x: String(40 + bw1), y: String(40 + bw1), w: '32', h: '32' }]);
        // f2: 線なし（縁を描かない）・中 = 赤を白と 12% で混ぜた不透明な色・角丸（弧）
        expect(r.f2.length).toBe(1);
        expect(tintOnWhite(RED_HEX)(r.f2[0]), JSON.stringify(r.f2)).toBe(true);
        expect(r.f2[0].fillOpacity).toBeNull();
        expect(r.f2[0].d).toMatch(/A/);
        expect(r.img2).toEqual([]);
        // f3: 今までの見た目（破線の縁・角丸）
        expect(r.f3.some((p) => !!p.dash && /A/.test(p.d))).toBe(true);

        // コピー（PNG — 2 倍・余白 16px）: f1 の中は青の 12%（白い地の上）・角のアイコンの所は青・f2 の中は赤の 12%
        await page.evaluate(() => navigator.clipboard.writeText(''));
        await opBtn(page, 'more').click();
        await page.locator('.canvas-float-pop .canvas-float-option[data-float-value="copy-image"]').click();
        await expect(page.locator('.canvas-notice')).toHaveText('画像としてコピーしました。');
        const url = await page.evaluate(async () => {
            const items = await navigator.clipboard.read();
            const it = items.find((i) => i.types.includes('image/png'));
            if (!it) { return null; }
            const blob = await it.getType('image/png');
            return await new Promise<string>((resolve) => { const fr = new FileReader(); fr.onload = () => resolve(String(fr.result)); fr.readAsDataURL(blob); });
        });
        expect(url).toBeTruthy();
        // 画像の左上 = 保存した SVG の viewBox の左上（範囲 = 箱と、箱の上に出る名前 + 余白 16px）。点 = (world − 左上) × 2
        const vb = (/viewBox="([-\d.]+) ([-\d.]+) /.exec(svg) || []).slice(1).map(Number);
        expect(vb.length).toBe(2);
        const at = (x: number, y: number): [number, number] => [Math.round((x - vb[0]) * 2), Math.round((y - vb[1]) * 2)];
        const px = await page.evaluate(async ({ u, pts }) => {
            const img = new Image();
            img.src = u;
            await img.decode();
            const c = document.createElement('canvas');
            c.width = img.naturalWidth; c.height = img.naturalHeight;
            const g = c.getContext('2d')!;
            g.drawImage(img, 0, 0);
            return pts.map(([x, y]: [number, number]) => Array.from(g.getImageData(x, y, 1, 1).data));
        }, { u: url!, pts: [at(200, 160), at(56, 56), at(550, 160), at(40.5, 140)] });
        const near = (p: number[], q: number[]) => p.slice(0, 3).every((v, i) => Math.abs(v - q[i]) <= 3);
        expect(near(px[0], [231, 240, 254]), `f1 の中: ${px[0]}`).toBe(true);    // 白 × 0.88 + 青 × 0.12
        expect(near(px[1], [0, 0, 255]), `角のアイコン: ${px[1]}`).toBe(true);
        expect(near(px[2], [253, 232, 232]), `f2 の中: ${px[2]}`).toBe(true);    // 白 × 0.88 + 赤 × 0.12
        expect(near(px[3], [59, 130, 246]), `f1 の縁: ${px[3]}`).toBe(true);
    });
});

// ─── spec 20261212-1730-canvas-zorder-step-frame-fill（D1: 重なったフレームの色が混ざらない・D4: 20 色・フレームにしたフレームは一番奥）───
//
// 落ちることの確かめ方: 作業ツリーの写しで canvas-render.js の frameFillCss / frameFillMix（中の色を地の色と混ぜる — 前の色の 12% の rgba に戻す）
// を外すと CZF-AC-1 が（重なった所が 2 つの色の混ざった色・ミニマップが半透明）、canvas.js のテーマの見張り（themeObserver）を外すと CZF-AC-1 の暗い
// テーマのミニマップが、canvas.js の frameColorGroups を 9 色の並びに戻すと・canvas-model.js の iconToFrame の sendToBack を外すと CZF-AC-3 が落ちる
// （2026-12-12 に確かめた）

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
        return pts.map(([x, y]: [number, number]) => Array.from(g.getImageData(Math.round(x * k), Math.round(y * k), 1, 1).data));
    }, { b64: shot.toString('base64'), pts: xy });
}

/** 画面のミニマップ（本物の .canvas-minimap-canvas）に、その色の不透明な画素があるか */
async function minimapHas(page: Page, rgb: number[], tol = 2): Promise<boolean> {
    return page.evaluate(({ c, t }) => {
        const cv = document.querySelector('.canvas-minimap-canvas') as HTMLCanvasElement;
        const d = cv.getContext('2d')!.getImageData(0, 0, cv.width, cv.height).data;
        for (let i = 0; i < d.length; i += 4) {
            if (d[i + 3] === 255 && Math.abs(d[i] - c[0]) <= t && Math.abs(d[i + 1] - c[1]) <= t && Math.abs(d[i + 2] - c[2]) <= t) { return true; }
        }
        return false;
    }, { c: rgb, t: tol });
}
const minimapBg = async (page: Page) => cssRgb(await page.locator('.canvas-minimap').evaluate((el) => getComputedStyle(el).backgroundColor));

const PURPLE_HEX = '#a855f7', GREEN_HEX = '#22c55e';

test.describe('重なったフレームの色・20 色・フレームにしたフレームの重なり順（spec 20261212-1730-canvas-zorder-step-frame-fill）', () => {
    test('CZF-AC-1: フレームの中の色は、色を canvas の地の色と 12% で混ぜた不透明な色 — 重なったフレームは手前のフレームの色だけが見え（混ざらない）、透明（fill: none）のフレームの下は見える。テーマを変えると地の色と一緒に変わる。ミニマップも同じ色（ミニマップの地の色と混ぜた不透明な色）', async ({ page }) => {
        await setup(page, canvasOf([
            frame('vpc', 40, 40, 600, 400, { color: 'purple' }),
            frame('pub', 200, 160, 300, 200, { color: 'green', corner: 'square', lineStyle: 'solid' }),   // vpc の中（手前）
            frame('glass', 520, 300, 200, 200, { color: 'red', fill: 'none' }),                            // 中が透明（vpc と重なる）
            frame('plain', 760, 40, 200, 200),                                                              // 欄の無いフレーム
        ]));
        await page.evaluate(() => (window as any).FractalCanvas.setView({ x: 0, y: 0, scale: 1 }));
        const bg = await canvasBg(page);
        // 画面の計算済みの色: 不透明（a = 1）で、地の色と 12% で混ぜた色（白とは混ぜない）
        await expectTint(page, 'vpc', PURPLE_HEX);
        await expectTint(page, 'pub', GREEN_HEX);
        expect((await looksOf(page, 'glass')).background).toBe('rgba(0, 0, 0, 0)');
        // 欄の無いフレーム: 2026-12-13 の改め（D1）で既定の薄い灰色を地の色と混ぜた不透明な色（前は半透明の rgba(127, 127, 127, 0.04) — 今の見た目のまま
        // を確かめていた）。重なり・テーマ・ミニマップ・md の中の絵・当たり判定は下の CZF-AC-1（既定のフレーム）
        await expectDefaultFill(page, 'plain');
        // 画面の画素: 重なった所は手前の pub の色だけ（2 つの色が混ざらない）・透明の glass の下は vpc の色がそのまま見える
        const OVERLAP = { x: 350, y: 260 }, VPC_ONLY = { x: 100, y: 100 }, UNDER_GLASS = { x: 580, y: 380 };
        let px = await screenPixels(page, [OVERLAP, VPC_ONLY, UNDER_GLASS]);
        expect(near(px[0], mix12(GREEN_HEX, bg)), `重なった所: ${px[0]} / ${mix12(GREEN_HEX, bg)}`).toBe(true);
        expect(near(px[1], mix12(PURPLE_HEX, bg)), `vpc: ${px[1]}`).toBe(true);
        expect(near(px[2], mix12(PURPLE_HEX, bg)), `透明の glass の下: ${px[2]}`).toBe(true);
        // ミニマップ: ミニマップの地の色と 12% で混ぜた不透明な色。pub は vpc の中にある — pub の色の不透明な画素がある（混ざっていない）
        let mb = await minimapBg(page);
        await expect.poll(() => minimapHas(page, mix12(GREEN_HEX, mb)), { message: 'ミニマップの pub' }).toBe(true);
        expect(await minimapHas(page, mix12(PURPLE_HEX, mb))).toBe(true);
        // テーマを暗くする: 地の色が変わり、中の色も一緒に変わる（白と混ぜない — 暗い地の色と混ぜる）。ミニマップも描き直す
        await page.evaluate(() => document.documentElement.setAttribute('data-fr-theme', 'dark'));
        const bg2 = await canvasBg(page);
        expect(near(bg2, bg, 30), `暗いテーマの地の色: ${bg2}`).toBe(false);
        await expect.poll(async () => near(cssRgb((await looksOf(page, 'pub')).background), mix12(GREEN_HEX, bg2), 1)).toBe(true);
        await expectTint(page, 'vpc', PURPLE_HEX);
        px = await screenPixels(page, [OVERLAP, UNDER_GLASS]);
        expect(near(px[0], mix12(GREEN_HEX, bg2)), `暗いテーマの重なった所: ${px[0]} / ${mix12(GREEN_HEX, bg2)}`).toBe(true);
        expect(near(px[1], mix12(PURPLE_HEX, bg2)), `暗いテーマの glass の下: ${px[1]}`).toBe(true);
        mb = await minimapBg(page);
        await expect.poll(() => minimapHas(page, mix12(GREEN_HEX, mb)), { message: '暗いテーマのミニマップの pub' }).toBe(true);
        expect(await minimapHas(page, mix12(PURPLE_HEX, mb))).toBe(true);
    });

    // 2026-12-13 の改め（D1 — ユーザー確認 2026-12-13）: 色を選んでいない既定のフレームの中も不透明（既定の薄い灰色を地の色と混ぜた色）。
    // 落ちることの確かめ方: この作業の前の src の写し（/tmp/caa2-before）で test/build-standalone-canvas.js を回した html を別の port で配って回すと落ちる
    // （canvas.css の既定の中が半透明の rgba(127, 127, 127, 0.04) — 重なった既定のフレームが濃くなり、色つきのフレームの色が透ける・ミニマップが半透明・
    // md の中の絵が半透明で並びの順・隠れた付箋が押せる — 2026-12-13 に確かめた）
    test('CZF-AC-1: 色を選んでいない既定のフレームの中も不透明 — 既定の薄い灰色を地の色と混ぜた色。既定どうし・既定と色つきが重なっても手前の色だけ（混ざらない）、透明のフレームの下は見える。テーマで変わる。ミニマップ・md の中の絵（描く重なりの順も）も同じ不透明な色。手前のレイヤーの既定のフレームに隠れた付箋は押せない', async ({ page }) => {
        await setup(page, canvasOf([
            frame('a', 40, 40, 400, 300),                              // 既定
            frame('b', 240, 140, 400, 300),                            // 既定（a と一部だけ重なる — 並びで手前）
            frame('c', 700, 40, 300, 300, { color: 'purple' }),        // 色つき
            frame('d', 800, 140, 300, 300),                            // 既定（c と一部だけ重なる — 並びで手前）
            frame('glass', 60, 200, 120, 120, { fill: 'none' }),       // 透明（a の中）
        ]));
        await page.evaluate(() => (window as any).FractalCanvas.setView({ x: 0, y: 0, scale: 1 }));
        const bg = await canvasBg(page);
        for (const id of ['a', 'b', 'd']) { await expectDefaultFill(page, id); }
        await expectTint(page, 'c', PURPLE_HEX);
        expect((await looksOf(page, 'glass')).background).toBe('rgba(0, 0, 0, 0)');
        // 画面の画素: 既定どうしの重なりも 1 枚の色（濃くならない）・色つきの上の既定のフレームは既定の色だけ（紫が透けない）・透明の下は a の色
        const AB = { x: 340, y: 240 }, A_ONLY = { x: 100, y: 100 }, CD = { x: 900, y: 240 }, C_ONLY = { x: 740, y: 80 }, UNDER_GLASS = { x: 120, y: 260 };
        let px = await screenPixels(page, [AB, A_ONLY, CD, C_ONLY, UNDER_GLASS]);
        expect(near(px[0], mixDefault(bg)), `既定どうしの重なり: ${px[0]} / ${mixDefault(bg)}`).toBe(true);
        expect(near(px[1], mixDefault(bg)), `a だけ: ${px[1]}`).toBe(true);
        expect(near(px[2], mixDefault(bg)), `色つきの c の上の既定の d: ${px[2]} / ${mixDefault(bg)}`).toBe(true);
        expect(near(px[3], mix12(PURPLE_HEX, bg)), `c だけ: ${px[3]}`).toBe(true);
        expect(near(px[4], mixDefault(bg)), `透明の glass の下: ${px[4]}`).toBe(true);
        // ミニマップ: 既定のフレームも画面と同じ不透明な色（ミニマップの地の色と混ぜた色）
        let mb = await minimapBg(page);
        await expect.poll(() => minimapHas(page, mixDefault(mb), 1), { message: 'ミニマップの既定のフレーム' }).toBe(true);
        // テーマを暗くする: 既定のフレームの中も暗い地の色と混ぜた色
        await page.evaluate(() => document.documentElement.setAttribute('data-fr-theme', 'dark'));
        const bg2 = await canvasBg(page);
        expect(near(bg2, bg, 30), `暗いテーマの地の色: ${bg2}`).toBe(false);
        await expect.poll(async () => near(cssRgb((await looksOf(page, 'a')).background), mixDefault(bg2), 1)).toBe(true);
        px = await screenPixels(page, [AB, CD]);
        expect(near(px[0], mixDefault(bg2)), `暗いテーマの既定どうしの重なり: ${px[0]} / ${mixDefault(bg2)}`).toBe(true);
        expect(near(px[1], mixDefault(bg2)), `暗いテーマの c の上の d: ${px[1]}`).toBe(true);
        mb = await minimapBg(page);
        await expect.poll(() => minimapHas(page, mixDefault(mb), 1), { message: '暗いテーマのミニマップの既定のフレーム' }).toBe(true);
        await page.evaluate(() => document.documentElement.removeAttribute('data-fr-theme'));

        // md の中のキャンバスの絵（正典 CanvasRender.renderStaticSvg — 白の地）: 既定のフレームの中は既定の薄い灰色を白と混ぜた不透明な色。描く重なりは
        // 画面と同じ（フレームは中身の下 — 並びで付箋より後ろの外のフレームも下に描き、中の付箋を隠さない）
        const pic = await page.evaluate(() => {
            const w = window as any;
            const d = w.CanvasModel.parseCanvas(JSON.stringify({ version: 1, id: 'x', title: '', edges: [], items: [
                { id: 's', type: 'sticky', x: 40, y: 40, w: 160, h: 120, text: '中の付箋', color: 'yellow' },
                { id: 'f', type: 'frame', x: 0, y: 0, w: 400, h: 300, text: '外のフレーム' },
            ] })).canvas;
            const svg: string = w.CanvasRender.renderStaticSvg(d, {}).svg;
            const rect = new DOMParser().parseFromString(svg, 'image/svg+xml').querySelector('rect[stroke-dasharray]');
            return { fill: rect ? rect.getAttribute('fill') : null, frameAt: svg.indexOf('stroke-dasharray'), stickyAt: svg.indexOf('中の付箋') };
        });
        expect(pic.fill, 'md の中の絵の既定のフレームの中').toMatch(/^#[0-9a-f]{6}$/i);
        expect(near(hexRgb(pic.fill as string), mixDefault([255, 255, 255]), 1), `${pic.fill}`).toBe(true);
        expect(pic.frameAt).toBeGreaterThan(-1);
        expect(pic.frameAt, 'フレームは中の付箋より先（下）に描く').toBeLessThan(pic.stickyAt);

        // 当たり判定も不透明: 手前のレイヤーの既定のフレームに隠れた奥の付箋は押せない（押す = そのフレーム）。見えている所は付箋
        await setup(page, canvasOf([sticky('hidden', 560, 100, { layer: 'B' }), frame('cover', 40, 40, 600, 400, { layer: 'T' })], [], [lay('B', '奥'), lay('T', '手前')]));
        await page.evaluate(() => (window as any).FractalCanvas.setView({ x: 0, y: 40, scale: 1 }));
        await clickWorld(page, { x: 600, y: 150 });
        expect((await selection(page)).items).toEqual(['cover']);
        await page.keyboard.press('Escape');
        await clickWorld(page, { x: 700, y: 150 });
        expect((await selection(page)).items).toEqual(['hidden']);
    });

    // 2026-12-13 レビュー（推奨で実装 — spec 20261212-1730 D1 の末尾。ユーザー確認待ち）: 既定のフレームの中の色は地の色とほとんど同じ（明るいテーマで
    // コントラスト約 1.04）なので、ミニマップでは縁が無いと見えなくなった。中の色は画面と同じのまま、縁を描く（画面と同じ — 線の色・線なし）。
    // 直す前に落ちることの確かめ（2026-12-13）: canvas-render.js の renderMinimap のフレームの縁（strokeRect）を外して test:build:all で html を作り直すと落ちる
    test('CZF-AC-1: ミニマップのフレームの縁 — 中の色は画面と同じ不透明な色のまま、縁を描く（既定 = 中くらいの灰色・線の色を選んだフレームはその色・線なしは描かない）。明るい・暗いテーマのどちらでも、既定のフレームの縁は地の色と見分けられる', async ({ page }) => {
        const greyPx = () => page.evaluate(() => {
            const cv = document.querySelector('.canvas-minimap-canvas') as HTMLCanvasElement;
            const d = cv.getContext('2d')!.getImageData(0, 0, cv.width, cv.height).data;
            const out: number[][] = [];
            for (let i = 0; i < d.length; i += 4) { if (d[i + 3] === 255) { out.push([d[i], d[i + 1], d[i + 2]]); } }
            return out;
        });
        /** 縁の色（rgba(128,128,128,0.6)）を地の色（または既定の中の色）に重ねた色の画素があるか */
        const hasDefaultEdge = async (mb: number[]) => {
            const want = [mb, mixDefault(mb)].map((u) => u.slice(0, 3).map((v) => 128 * 0.6 + v * 0.4));
            return (await greyPx()).some((p) => want.some((w) => near(p, w, 4)));
        };
        // 既定のフレームだけ: 縁の画素がある（前は中の色だけ — 地の色とほとんど同じで見えなかった）
        await setup(page, canvasOf([frame('plain', 40, 40, 400, 300)]));
        let mb = await minimapBg(page);
        await expect.poll(() => hasDefaultEdge(mb), { message: 'ミニマップの既定のフレームの縁' }).toBe(true);
        await expect.poll(() => minimapHas(page, mixDefault(mb), 1), { message: '中の色は画面と同じ（既定の薄い灰色を地の色と混ぜた不透明な色）' }).toBe(true);
        // 暗いテーマ: 縁は暗い地の色の上でも見える
        await page.evaluate(() => document.documentElement.setAttribute('data-fr-theme', 'dark'));
        await page.evaluate(() => (window as any).FractalCanvas.setView({ x: 0, y: 0, scale: 1 }));
        mb = await minimapBg(page);
        await expect.poll(() => hasDefaultEdge(mb), { message: '暗いテーマのミニマップの既定のフレームの縁' }).toBe(true);
        await page.evaluate(() => document.documentElement.removeAttribute('data-fr-theme'));
        // 線の色を選んだフレーム（まとめての色 green）: 縁はその色（不透明）
        await setup(page, canvasOf([frame('g', 40, 40, 400, 300, { color: 'green' })]));
        const green = hexRgb(await page.evaluate(() => (window as any).NOTES_COLOR_PALETTE.find((p: any) => p.name === 'green').hex));
        await expect.poll(async () => (await greyPx()).some((p) => near(p, green, 2)), { message: '線の色の縁' }).toBe(true);
        // 線なし（stroke: 'none'）: 縁を描かない（画面と同じ）— 灰色の縁の画素が無い
        await setup(page, canvasOf([frame('n', 40, 40, 400, 300, { stroke: 'none' })]));
        mb = await minimapBg(page);
        await expect.poll(() => minimapHas(page, mixDefault(mb), 1)).toBe(true);
        expect(await hasDefaultEdge(mb), '線なしのフレームは縁を描かない').toBe(false);
    });

    test('CZF-AC-3: フレームの色の選択肢は付箋と同じ 20 色（同じ並び）— 浮くパネルの色（まとめて・線・中）と右クリックの色のメニュー。今までの 9 色に無かった色も選べて描ける（1 回の undo）', async ({ page }) => {
        await setup(page, canvasOf([frame('f', 100, 100, 400, 260), sticky('s', 600, 100)]));
        // 付箋の色の選択肢（今までどおり — パレットの全部）
        await itemEl(page, 's').click({ position: { x: 10, y: 10 } });
        await opBtn(page, 'color').click();
        const stickyColors = await pop(page).locator('.canvas-float-option').evaluateAll((bs) => bs.map((b) => b.getAttribute('data-float-value') || ''));
        expect(stickyColors).toEqual(await paletteNames(page));
        expect(stickyColors.length).toBe(20);
        await page.keyboard.press('Escape');
        // フレームの浮くパネルの色: まとめて・線・中のそれぞれに同じ 20 色（同じ並び・同じ見本の色）
        await page.keyboard.press('Escape');
        await labelEl(page, 'f').click();
        await opBtn(page, 'frame-color').click();
        const opts = await pop(page).locator('.canvas-float-option.canvas-float-swatch:not([class*="canvas-swatch--"])').evaluateAll((bs) =>
            bs.map((b) => [b.getAttribute('data-float-value') || '', getComputedStyle(b).backgroundColor]));
        const hex = await page.evaluate(() => (window as any).NOTES_COLOR_PALETTE.map((p: any) => p.hex));
        for (const part of ['color', 'stroke', 'fill']) {
            const mine = opts.filter(([v]) => v.startsWith(part + ':'));
            expect(mine.map(([v]) => v.slice(part.length + 1)), part).toEqual(stickyColors);
            expect(mine.map(([, c]) => toHex(cssRgb(c))), part).toEqual(hex);
        }
        // 今までの 9 色に無かった色（teal — 中だけ）: 選べて、中はその色を地の色と混ぜた色
        await popOption(page, 'fill:teal').click();
        expect((await itemOf(page, 'f')).fill).toBe('teal');
        await expectTint(page, 'f', hex[stickyColors.indexOf('teal')]);
        // 右クリックの色のメニュー: 行ごとに 20 色
        await labelEl(page, 'f').click({ button: 'right' });
        await ctxMenu(page).locator('[data-canvas-menu="frame-color"]').click();
        const ids = await menuIds(page);
        for (const part of ['color', 'stroke', 'fill']) {
            expect(ids.filter((i) => i.startsWith('frame-' + part + '-') && !/-(none|other|reset)$/.test(i)).map((i) => i.slice(('frame-' + part + '-').length)), part).toEqual(stickyColors);
        }
        await ctxMenu(page).locator('[data-canvas-menu="frame-stroke-indigo"]').click();
        expect((await itemOf(page, 'f')).stroke).toBe('indigo');
        // それぞれ 1 回の undo
        await undo(page);
        expect(await itemOf(page, 'f')).not.toHaveProperty('stroke');
        await undo(page);
        expect(await itemOf(page, 'f')).not.toHaveProperty('fill');
    });

    test('CZF-AC-3: 「フレームにする」で作ったフレームは、レイヤーはアイコンのまま、そのレイヤーの一番奥 — 先に置いた中身（アイコンより奥にあった item）を不透明な中の色で隠さない。2 つをまとめて変えると元の並び（VPC の上に subnet）のまま、1 回の undo で戻る', async ({ page }) => {
        await setup(page, canvasOf([
            sticky('base', 40, 600),                                                       // 奥のレイヤー（L1）
            sticky('back', 700, 600, { layer: 'L2' }),
            icon('vpc', 100, 100, 'images/vpc.svg', 'VPC', { layer: 'L2' }),
            { id: 'ec2', type: 'image', x: 160, y: 180, w: 64, h: 64, src: 'images/ec2.svg', layer: 'L2' },   // vpc と subnet の間に置いた中身
            icon('sub', 140, 160, 'images/sub.svg', 'Subnet', { layer: 'L2' }),
        ], [], [lay('L1', '背景'), lay('L2', '前面')]));
        await page.evaluate(({ a, b }) => (window as any).__testApi.setExportImageStubs({ 'images/vpc.svg': a, 'images/sub.svg': b }), { a: PRIVATE_SVG, b: PUBLIC_PNG });
        const original = await doc(page);
        await itemEl(page, 'vpc').click({ position: { x: 8, y: 8 } });
        await itemEl(page, 'sub').click({ position: { x: 50, y: 8 }, modifiers: ['Shift'] });
        expect((await selection(page)).items).toEqual(['sub', 'vpc']);
        await opBtn(page, 'to-frame').click();
        await expect.poll(async () => (await doc(page)).items.filter((it: any) => it.type === 'frame').map((it: any) => it.id).sort()).toEqual(['sub', 'vpc']);
        // レイヤーはアイコンのまま（L2）・そのレイヤーの一番奥（vpc が奥・sub がその手前 — 元の並び）。ec2・back はその手前のまま
        const d = await doc(page);
        expect(d.items.find((it: any) => it.id === 'vpc')).toMatchObject({ type: 'frame', layer: 'L2', color: '#00a4a6' });
        expect(d.items.find((it: any) => it.id === 'sub')).toMatchObject({ type: 'frame', layer: 'L2', color: '#7aa116' });
        expect(await page.evaluate(() => { const w = window as any; return w.CanvasModel.layerOrderedItems(w.FractalCanvas.getDoc()).map((it: any) => it.id); }))
            .toEqual(['base', 'vpc', 'sub', 'back', 'ec2']);
        // 描く重なり: 中身の ec2 は 2 つのフレームの手前（不透明な中の色に隠れない）
        const zOf = (id: string) => itemEl(page, id).evaluate((el) => Number((el as HTMLElement).style.zIndex));
        expect(await zOf('vpc')).toBeLessThan(await zOf('sub'));
        expect(await zOf('sub')).toBeLessThan(await zOf('ec2'));
        // 1 回の undo で 2 つとも元のアイコン・元の並び
        await undo(page);
        const back = await doc(page);
        expect(back.items.filter((it: any) => it.type === 'frame')).toEqual([]);
        expect(await page.evaluate(() => { const w = window as any; return w.CanvasModel.layerOrderedItems(w.FractalCanvas.getDoc()).map((it: any) => it.id); }))
            .toEqual(await page.evaluate((o) => (window as any).CanvasModel.layerOrderedItems(o).map((it: any) => it.id), original));
    });

    // ── 2026-12-12 レビューの直し（D5 — 描く重なり: 同じレイヤーではフレームがいつもフレームでない item の下・フレームどうしは入れ子の浅い方が下）──
    // 落ちることの確かめ方: 作業ツリーの写しで canvas-model.js の paintGroups を「レイヤーごとに items の並びのまま 1 つの組」に戻すと、下の今までの
    // canvas・「フレームにする」の入れ子・ツールバーのフレームの 3 つが、canvas.js の visibleItemEl / visibleEdgeEl / visibleFramesAtWorld を外すと
    // 隠れたものを押す test が、canvas-render.js の frameFillCss の --fr-color-bg-canvas を外すと .canvas-root の外の test が、canvas.css の右クリックの
    // 色の行の grid を前の max-width に戻すと 1 行 10 色の test が落ちる（2026-12-12 に確かめた）

    test('CZF-AC-1: 今までの canvas（rc.19 / rc.20 — 並びが 内側の subnet → 中の付箋 → 外の VPC）を開いても、中身を書き換えずに VPC → subnet → 付箋の順に描く（D5）— subnet の中は subnet の色・付箋は見える・ミニマップも同じ', async ({ page }) => {
        await setup(page, canvasOf([frame('sub', 100, 120, 400, 300, { color: 'green' }), sticky('ec2', 160, 200), frame('vpc', 40, 60, 800, 500, { color: 'purple' })]));
        await page.evaluate(() => (window as any).FractalCanvas.setView({ x: 0, y: 0, scale: 1 }));
        const bg = await canvasBg(page);
        const IN_SUB = { x: 400, y: 380 }, ON_EC2 = { x: 250, y: 300 }, VPC_ONLY = { x: 700, y: 500 };
        const px = await screenPixels(page, [IN_SUB, ON_EC2, VPC_ONLY]);
        expect(near(px[0], mix12(GREEN_HEX, bg)), `subnet の中: ${px[0]}`).toBe(true);
        expect(near(px[1], mix12(PURPLE_HEX, bg), 20) || near(px[1], mix12(GREEN_HEX, bg), 20), `付箋は見える: ${px[1]}`).toBe(false);
        expect(near(px[2], mix12(PURPLE_HEX, bg)), `VPC だけの所: ${px[2]}`).toBe(true);
        const zOf = (id: string) => itemEl(page, id).evaluate((el) => Number((el as HTMLElement).style.zIndex));
        expect(await zOf('vpc')).toBeLessThan(await zOf('sub'));
        expect(await zOf('sub')).toBeLessThan(await zOf('ec2'));
        // 中身の並びは変えない（描くときだけの決まり）
        expect((await doc(page)).items.map((it: any) => it.id)).toEqual(['sub', 'ec2', 'vpc']);
        // ミニマップも同じ順（subnet の色の不透明な画素がある — VPC が上に塗ると無くなる）
        const mb = await minimapBg(page);
        await expect.poll(() => minimapHas(page, mix12(GREEN_HEX, mb)), { message: 'ミニマップの subnet' }).toBe(true);
    });

    test('CZF-AC-1: 手前のレイヤーの色つきのフレームに隠れた付箋は押せない — 押す・ドラッグはフレーム（付箋は動かない）、ダブルクリックはそこに新しい付箋（隠れた付箋の文字を書かない）。見えている所はその付箋。同じレイヤーの付箋はいつもフレームの上で押せる。手前のフレームに隠れたフレームの名前も押せない（D5 — 2026-12-12 レビュー）', async ({ page }) => {
        // B（奥）の付箋 hidden は T（手前）の紫のフレーム cover に左の所だけ隠れる（右は cover の外 — 見える）。T の付箋 over は並びでは cover の奥
        await setup(page, canvasOf([
            sticky('hidden', 560, 100, { layer: 'B' }), sticky('over', 300, 100, { layer: 'T', color: 'pink' }),
            frame('cover', 40, 40, 600, 400, { color: 'purple', layer: 'T' }),
        ], [], [lay('B', '奥'), lay('T', '手前')]));
        await page.evaluate(() => (window as any).FractalCanvas.setView({ x: 0, y: 40, scale: 1 }));
        const bg = await canvasBg(page);
        const COVERED = { x: 600, y: 150 }, VISIBLE = { x: 700, y: 150 }, ON_OVER = { x: 380, y: 160 };
        let px = await screenPixels(page, [COVERED, ON_OVER]);
        expect(near(px[0], mix12(PURPLE_HEX, bg)), `隠れた所は cover の色: ${px[0]}`).toBe(true);
        expect(near(px[1], mix12(PURPLE_HEX, bg), 20), `同じレイヤーの over は cover の上: ${px[1]}`).toBe(false);
        // 隠れた所を押す: cover（hidden ではない）
        await clickWorld(page, COVERED);
        expect((await selection(page)).items).toEqual(['cover']);
        await page.keyboard.press('Escape');
        // ドラッグ: cover が動き、hidden は動かない（cover に収まっていない）
        await dragWorld(page, COVERED, { x: COVERED.x + 40, y: COVERED.y + 30 });
        await expect.poll(async () => [(await itemOf(page, 'cover')).x, (await itemOf(page, 'cover')).y]).toEqual([80, 70]);
        expect(await itemOf(page, 'hidden')).toMatchObject({ x: 560, y: 100 });
        await undo(page);
        await expect.poll(async () => (await itemOf(page, 'cover')).x).toBe(40);
        // 見えている所は hidden を押せる・同じレイヤーの over も押せる
        await page.keyboard.press('Escape');
        await clickWorld(page, VISIBLE);
        expect((await selection(page)).items).toEqual(['hidden']);
        await page.keyboard.press('Escape');
        await clickWorld(page, ON_OVER);
        expect((await selection(page)).items).toEqual(['over']);
        // ダブルクリック: hidden の文字は書かない — そこに新しい付箋（cover の中の何も無い所と同じ）
        await page.keyboard.press('Escape');
        const n0 = (await doc(page)).items.length;
        const cs = await screenOf(page, COVERED);
        await page.mouse.dblclick(cs.x, cs.y);
        await expect.poll(async () => (await doc(page)).items.length).toBe(n0 + 1);
        await expect(page.locator('.canvas-item--editing')).toHaveCount(1);
        expect(await page.locator('.canvas-item--editing').getAttribute('data-id')).not.toBe('hidden');
        expect(await page.locator('.canvas-item[data-id="hidden"]').evaluate((el) => el.classList.contains('canvas-item--editing'))).toBe(false);
        // 手前のフレームに隠れたフレームの名前: A の名前（箱の上）は同じ深さの B（並びで A の手前・不透明）の中 — 押すと B
        await setup(page, canvasOf([frame('A', 60, 160, 300, 200, { color: 'green' }), frame('B', 20, 100, 500, 120, { color: 'purple' })]));
        const lab = (await labelEl(page, 'A').boundingBox())!;
        await page.mouse.click(lab.x + 4, lab.y + lab.height / 2);
        expect((await selection(page)).items).toEqual(['B']);
    });

    test('CZF-AC-1: .canvas-root の外で描くフレーム（CanvasRender.renderItems — md の中のキャンバスの絵など）も、中の色はテーマの canvas の地の色と混ぜる（暗いテーマで明るい既定の色と混ぜない — 2026-12-12 レビュー）', async ({ page }) => {
        await setup(page, canvasOf([]));
        const out = await page.evaluate(() => {
            document.documentElement.setAttribute('data-fr-theme', 'dark');
            const w = window as any;
            const host = document.createElement('div');
            document.body.appendChild(host);
            const d = w.CanvasModel.parseCanvas(JSON.stringify({ version: 3, id: 'x', items: [{ id: 'f', type: 'frame', x: 0, y: 0, w: 100, h: 100, text: 'F', color: 'purple' }], edges: [] })).canvas;
            w.CanvasRender.renderItems(host, d, { selected: {}, messages: {} }, {});
            const el = host.querySelector('.canvas-item--frame') as HTMLElement;
            const probe = document.createElement('div');
            probe.style.background = 'var(--fr-color-bg-canvas)';
            document.body.appendChild(probe);
            return { fill: getComputedStyle(el).backgroundColor, bg: getComputedStyle(probe).backgroundColor, inRoot: !!el.closest('.canvas-root') };
        });
        expect(out.inRoot).toBe(false);
        const bg = cssRgb(out.bg);
        expect(Math.max(...bg.slice(0, 3)), `暗いテーマの地の色: ${out.bg}`).toBeLessThan(60);
        expect(near(cssRgb(out.fill), mix12(PURPLE_HEX, bg)), `${out.fill} / ${mix12(PURPLE_HEX, bg)}`).toBe(true);
    });

    test('CZF-AC-3: VPC のアイコンを先に「フレームにする」→ 大きくして → 中の subnet のアイコンを「フレームにする」と、subnet は VPC の上に見える（中は subnet の色・中のアイコンはその上 — 2026-12-12 レビュー: VPC の不透明な中の色に全部隠れていた）。ツールバーで色つきの VPC の中に置いたフレームも見える', async ({ page }) => {
        await setup(page, canvasOf([icon('vpc', 100, 100, 'images/vpc.svg', 'VPC'), icon('sub', 200, 220, 'images/sub.svg', 'Subnet'), icon('ec2', 300, 330, 'images/ec2.svg', 'EC2')]));
        await page.evaluate(({ a, b }) => (window as any).__testApi.setExportImageStubs({ 'images/vpc.svg': a, 'images/sub.svg': b }), { a: PRIVATE_SVG, b: PUBLIC_PNG });
        await page.evaluate(() => (window as any).FractalCanvas.setView({ x: 0, y: 0, scale: 1 }));
        const bg = await canvasBg(page);
        await itemEl(page, 'vpc').click({ position: { x: 8, y: 8 } });
        await opBtn(page, 'to-frame').click();
        await expect.poll(async () => (await itemOf(page, 'vpc')).type).toBe('frame');
        // 右下の角から大きくする（400 × 300 → 900 × 700 — 中に subnet・EC2 のアイコンが入る）
        const se = (await page.locator('.canvas-resize-handle--se').boundingBox())!;
        await page.mouse.move(se.x + se.width / 2, se.y + se.height / 2);
        await page.mouse.down();
        await page.mouse.move(se.x + se.width / 2 + 500, se.y + se.height / 2 + 400, { steps: 6 });
        await page.mouse.up();
        await expect.poll(async () => { const v = await itemOf(page, 'vpc'); return [v.w, v.h]; }).toEqual([900, 700]);
        await page.keyboard.press('Escape');
        await itemEl(page, 'sub').click({ position: { x: 8, y: 8 } });
        await opBtn(page, 'to-frame').click();
        await expect.poll(async () => (await itemOf(page, 'sub')).type).toBe('frame');
        // 並びはそのレイヤーの一番奥（D4 のまま）— 描くのは VPC → subnet → EC2（D5）
        expect((await doc(page)).items.map((it: any) => it.id)).toEqual(['sub', 'vpc', 'ec2']);
        const zOf = (id: string) => itemEl(page, id).evaluate((el) => Number((el as HTMLElement).style.zIndex));
        expect(await zOf('vpc')).toBeLessThan(await zOf('sub'));
        expect(await zOf('sub')).toBeLessThan(await zOf('ec2'));
        const IN_SUB = { x: 500, y: 450 }, VPC_ONLY = { x: 800, y: 650 };
        let px = await screenPixels(page, [IN_SUB, VPC_ONLY]);
        expect(near(px[0], mix12('#7aa116', bg)), `subnet の中: ${px[0]} / ${mix12('#7aa116', bg)}`).toBe(true);
        expect(near(px[1], mix12('#00a4a6', bg)), `VPC だけの所: ${px[1]}`).toBe(true);
        // ツールバーのフレーム（並びの一番奥に入る — placeNewItem）: 色つきの VPC の中に置いても VPC の上。中の色を付けるとその色で見える。
        // 置く所は画面の真ん中（+ 16px ずつずらす）— 真ん中を VPC の中の (640, 380) にする
        await page.keyboard.press('Escape');
        const vp = (await page.locator('.canvas-viewport').boundingBox())!;
        await page.evaluate(({ x, y }) => (window as any).FractalCanvas.setView({ x, y, scale: 1 }), { x: Math.round(vp.width / 2 - 640), y: Math.round(vp.height / 2 - 380) });
        await page.locator('.canvas-toolbar [data-canvas-action="add-frame"]').click();
        const placed = (await doc(page)).items[0];
        expect(placed.type).toBe('frame');
        expect(await zOf(placed.id)).toBeGreaterThan(await zOf('vpc'));
        await opBtn(page, 'frame-color').click();
        await popOption(page, 'fill:teal').click();
        await expect.poll(async () => (await itemOf(page, placed.id)).fill).toBe('teal');
        const tealHex = await page.evaluate(() => (window as any).NOTES_COLOR_PALETTE.find((p: any) => p.name === 'teal').hex);
        const inPlaced = { x: placed.x + placed.w - 30, y: placed.y + placed.h - 30 };
        px = await screenPixels(page, [inPlaced]);
        expect(near(px[0], mix12(tealHex, bg)), `ツールバーのフレームの中: ${px[0]} / ${mix12(tealHex, bg)}`).toBe(true);
    });

    test('CZF-AC-3: 右クリックのフレームの色のメニューは 1 行に 10 色（20 色が 2 行・その次の行に透明・ほかの色…・元に戻す — 浮くパネルと同じ並び。2026-12-12 レビュー: 左右の余白の分だけ狭く、1 行に 8 色だった）', async ({ page }) => {
        await setup(page, canvasOf([frame('f', 100, 100, 400, 260)]));
        await labelEl(page, 'f').click({ button: 'right' });
        await ctxMenu(page).locator('[data-canvas-menu="frame-color"]').click();
        const rows = await page.locator('.canvas-context-menu .canvas-context-menu-row').evaluateAll((rs) => rs.map((r) => {
            const tops: number[] = [];
            const kids = Array.from(r.children) as HTMLElement[];
            kids.forEach((c) => { const t = Math.round(c.getBoundingClientRect().top); if (!tops.includes(t)) { tops.push(t); } });
            return tops.map((t) => kids.filter((c) => Math.round(c.getBoundingClientRect().top) === t).length);
        }));
        // まとめて（20 色・ほかの色…・元に戻す）・線・中（20 色・透明・ほかの色…・元に戻す）
        expect(rows).toEqual([[10, 10, 2], [10, 10, 3], [10, 10, 3]]);
    });
});
