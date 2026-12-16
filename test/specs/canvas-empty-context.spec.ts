/**
 * canvas-empty-context.spec.ts — 何も無い所の右クリックで、置くものを選ぶ横のメニュー（spec 20261208-1213-canvas-empty-context-insert）
 *
 * - ECI-AC-1（D1 / D2）: 何も無い所の右クリックで、右クリックした所に浮くパネルと同じ見た目の横のボタン（付箋・テキスト・四角・丸・ひし形・
 *   図形…・画像・ファイル・リンクを置く…）。選ぶと右クリックした所を真ん中にして今のレイヤーに置いて選ぶ（付箋・テキストはそのまま文字の
 *   入力・1 回の undo）。図形… = 図形の一覧で選ぶ形、画像・ファイル = 選ぶ画面、リンクを置く… = リンクのポップアップの後に同じ所へ（つながない）
 * - ECI-AC-2（D2）: ←→・Home / End・Enter・Esc で選べ、出ている間のキーはメニューだけが受ける（キャンバスにも外にも流さない —
 *   L-20261202-key-routing-across-panes。IME の変換中も — L-20261202-ime-composition-ends-edit）。読み取り専用では出さない
 * - ECI-AC-3（D3）: 付箋の icon は付箋の既定の黄色（design token — 付箋の色と同じ値）の塗りと右下の折った角で、枠だけの四角の icon と違う。
 *   ツールバー・つなぐ候補（青丸のドラッグ / クリック・Cmd+矢印）・右クリックのメニューで同じ icon。暗いテーマでも見える
 *
 * ハーネス: test/build-standalone-canvas.js → test/html/standalone-canvas.html（本物の canvas.js / canvas-render.js / canvas-model.js /
 * canvas.css / tokens.css・本物の ja の i18n の表）。保存・画像 / ファイルの保存・リンクの候補は hostBridge を本番と同じ経路で通す。
 */
import { test, expect, Page } from '@playwright/test';

// eslint-disable-next-line @typescript-eslint/no-var-requires
const L = require('../../src/shared/inapp-link-utils.js');

const MOD = process.platform === 'darwin' ? 'Meta' : 'Control';
type P = { x: number; y: number };

async function setup(page: Page, data: unknown = '') {
    await page.goto('/standalone-canvas.html');
    await page.waitForFunction(() => (window as any).__testApi?.ready);
    await page.evaluate((d) => { (window as any).__testApi.initCanvas(d); }, data as any);
}

const saved = (page: Page) => page.evaluate(() => (window as any).__testApi.getSaved());
const savesCount = (page: Page): Promise<number> => page.evaluate(() => (window as any).__testApi.saves.length);
const doc = (page: Page) => page.evaluate(() => (window as any).FractalCanvas.getDoc());
const view = (page: Page) => page.evaluate(() => (window as any).FractalCanvas.getView());
const selection = (page: Page): Promise<{ items: string[]; edges: string[] }> => page.evaluate(() => (window as any).FractalCanvas.getSelection());
const shapesState = (page: Page): Promise<{ open: boolean; picking: boolean }> => page.evaluate(() => (window as any).FractalCanvas.getShapesState());
const rootFocused = (page: Page) => page.evaluate(() => document.activeElement === document.querySelector('.canvas-root'));
const focusedMenuId = (page: Page) => page.evaluate(() => (document.activeElement as HTMLElement | null)?.getAttribute('data-canvas-menu') || null);
const setCandidates = (page: Page, list: unknown[]) => page.evaluate((l) => (window as any).__testApi.setLinkCandidates(l), list);

/** 何も無い所の右クリックの横のメニュー（右クリックのメニューの口 — data-menu-kind="canvas"・bar） */
const menu = (page: Page) => page.locator('.canvas-context-menu[data-menu-kind="canvas"]');
const menuBtn = (page: Page, id: string) => menu(page).locator(`[data-canvas-menu="${id}"]`);
// 2026-12-16 ユーザー依頼: フレームと線を足した（図形… の後の群）
const ITEM_IDS = ['insert-sticky', 'insert-text', 'insert-rect', 'insert-ellipse', 'insert-diamond', 'insert-shapes', 'insert-frame', 'insert-line', 'insert-image', 'insert-file', 'place-link'];
const LABELS = ['付箋', 'テキスト', '四角', '丸', 'ひし形', '図形…', 'フレーム', '線', '画像', 'ファイル', 'リンクを置く…'];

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
    const v = await view(page);
    return { x: vp.x + v.x + p.x * v.scale, y: vp.y + v.y + p.y * v.scale };
}
/** world の点を右クリックする（画面の点を返す） */
async function rightClickWorld(page: Page, p: P) {
    const s = await screenOf(page, p);
    await page.mouse.click(s.x, s.y, { button: 'right' });
    return s;
}

const sticky = (id: string, x: number, y: number, text = id.toUpperCase()) => ({ id, type: 'sticky', x, y, w: 160, h: 120, text, color: 'yellow' });
const shape = (id: string, x: number, y: number) => ({ id, type: 'shape', x, y, w: 160, h: 100, text: id.toUpperCase(), color: 'blue', shape: 'rect' });
const lay = (id: string, name: string) => ({ id, name, visible: true, locked: false });
const canvasOf = (items: any[], edges: any[] = [], layers?: any[]) => ({ version: layers ? 2 : 1, id: 'c', title: '', items, edges, ...(layers ? { layers } : {}) });

/** 今の doc の item の id */
const itemIds = async (page: Page): Promise<string[]> => (await doc(page)).items.map((it: any) => it.id);
/** before に無かった item（この操作で置いたもの） */
const added = async (page: Page, before: string[]) => (await doc(page)).items.filter((it: any) => !before.includes(it.id));
/** item の真ん中（world） */
const centerOf = (it: any): P => ({ x: it.x + it.w / 2, y: it.y + it.h / 2 });
/** item の並びの比べる形（欄の順によらない — undo は書き出した中身から読み直す） */
const norm = (items: any[] | undefined) => JSON.stringify((items || []).map((it) => Object.keys(it).sort().map((k) => [k, it[k]])));

/** 2x1 の PNG */
const PNG_B64 = 'iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAIAAAB7QOjdAAAAD0lEQVR4nGP4z8DAwPAfAAcAAf9+CLHQAAAAAElFTkSuQmCC';
const PDF = Buffer.from('%PDF-1.4 報告書', 'utf8');

/** 'rgb(r, g, b)' / '#rrggbb' のコントラスト比（WCAG 2.x — design-tokens-modern の付録 A と同じ式） */
function contrast(a: string, b: string): number {
    const rgb = (s: string) => {
        const h = /^#([0-9a-f]{6})$/i.exec(s.trim());
        if (h) { const n = parseInt(h[1], 16); return [(n >> 16) & 255, (n >> 8) & 255, n & 255]; }
        const m = /rgba?\(\s*(\d+),\s*(\d+),\s*(\d+)/.exec(s);
        if (!m) { throw new Error('色として読めない: ' + s); }
        return [+m[1], +m[2], +m[3]];
    };
    const lum = (c: number[]) => {
        const l = c.map((v) => { const x = v / 255; return x <= 0.04045 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4); });
        return 0.2126 * l[0] + 0.7152 * l[1] + 0.0722 * l[2];
    };
    const [hi, lo] = [lum(rgb(a)), lum(rgb(b))].sort((x, y) => y - x);
    return (hi + 0.05) / (lo + 0.05);
}

test.describe('何も無い所の右クリックのメニュー（spec 20261208-1213-canvas-empty-context-insert）', () => {
    test('ECI-AC-1: 何も無い所の右クリックで、右クリックした所のすぐ右下に横のメニュー（浮くパネルと同じ見た目・同じボタン）が出て、付箋・テキスト・四角・丸・ひし形・図形…・画像・ファイル・リンクを置く… が並ぶ（icon だけ — 名前は aria-label と tooltip。群の間に区切り。最初の項目に focus）。出ている間は浮くパネルを隠す', async ({ page }) => {
        await setup(page, canvasOf([sticky('a', 60, 60)]));
        // 比べる浮くパネル（付箋を選んだとき — round2 D14）の見た目
        const look = (sel: string) => page.evaluate((s) => {
            const cs = getComputedStyle(document.querySelector(s)!);
            return {
                radius: cs.borderTopLeftRadius, bg: cs.backgroundColor, border: `${cs.borderTopWidth} ${cs.borderTopStyle} ${cs.borderTopColor}`,
                shadow: cs.boxShadow, padding: cs.padding, gap: cs.columnGap, display: cs.display, dir: cs.flexDirection, align: cs.alignItems,
            };
        }, sel);
        const buttonLook = (sel: string) => page.evaluate((s) => {
            const b = document.querySelector(s)!;
            const r = b.getBoundingClientRect(), cs = getComputedStyle(b), ic = b.querySelector('svg')!.getBoundingClientRect();
            return { w: r.width, h: r.height, radius: cs.borderTopLeftRadius, color: cs.color, icon: [ic.width, ic.height] };
        }, sel);
        await page.locator('.canvas-item[data-id="a"]').click();
        const fp = page.locator('.canvas-float-panel');
        await expect(fp).toBeVisible();
        const panelLook = await look('.canvas-float-panel');
        const panelButton = await buttonLook('.canvas-float-panel .canvas-float-btn[data-float-op="front"]');

        const click = await rightClickWorld(page, { x: 520, y: 320 });
        const m = menu(page);
        await expect(m).toBeVisible();
        await expect(fp).toBeHidden();   // 同じ所に 2 つのパネルを重ねない（round2 D14 — 右クリックのメニューと同じ）
        await expect(m).toHaveClass(/canvas-context-menu--bar/);
        await expect(m).toHaveAttribute('role', 'menu');
        await expect(m).toHaveAttribute('aria-orientation', 'horizontal');
        await expect(m).toHaveAttribute('aria-label', 'ここに置く');
        const items = m.locator('[role="menuitem"]');
        expect(await items.evaluateAll((bs) => bs.map((b) => b.getAttribute('data-canvas-menu')))).toEqual(ITEM_IDS);
        expect(await items.evaluateAll((bs) => bs.map((b) => b.getAttribute('aria-label')))).toEqual(LABELS);
        expect(await items.evaluateAll((bs) => bs.map((b) => b.getAttribute('title')))).toEqual(LABELS);
        // 浮くパネルと同じボタン（icon 1 つだけ・文字は入れない）
        expect(await items.evaluateAll((bs) => bs.map((b) => [b.tagName, b.classList.contains('canvas-float-btn'), b.querySelectorAll('svg.canvas-icon').length, (b.textContent || '').trim()])))
            .toEqual(ITEM_IDS.map(() => ['BUTTON', true, 1, '']));
        // 横に 1 列（上端がそろって左から右へ）。群の区切り（浮くパネルと同じ .canvas-float-sep）は「テキスト」の後と「図形…」の後
        const tops = await items.evaluateAll((bs) => bs.map((b) => { const r = b.getBoundingClientRect(); return [r.left, r.top]; }));
        for (let i = 1; i < tops.length; i++) {
            expect(Math.abs(tops[i][1] - tops[0][1])).toBeLessThan(0.5);
            expect(tops[i][0]).toBeGreaterThan(tops[i - 1][0] + 20);
        }
        expect(await m.evaluate((n) => Array.from(n.children).map((c) => (c.classList.contains('canvas-float-sep') ? '|' : c.getAttribute('data-canvas-menu')))))
            .toEqual(['insert-sticky', 'insert-text', '|', 'insert-rect', 'insert-ellipse', 'insert-diamond', 'insert-shapes', '|', 'insert-frame', 'insert-line', '|', 'insert-image', 'insert-file', 'place-link']);
        // 浮くパネルと同じ見た目（角・地・縁・影・余白・並び）とボタン（28 × 28・角・icon 16px・休みの色）
        expect(await look('.canvas-context-menu[data-menu-kind="canvas"]')).toEqual(panelLook);
        expect(await buttonLook('.canvas-context-menu [data-canvas-menu="insert-text"]')).toEqual(panelButton);
        expect(panelButton.w).toBe(28);
        // 右クリックした所のすぐ右下（つなぐ候補・右クリックのメニューと同じ置き方 — round2 D6）
        const mb = (await m.boundingBox())!;
        expect(mb.x - click.x).toBeGreaterThanOrEqual(0);
        expect(mb.x - click.x).toBeLessThan(20);
        expect(mb.y - click.y).toBeGreaterThanOrEqual(0);
        expect(mb.y - click.y).toBeLessThan(20);
        // 最初の項目に focus（すぐキーボードで選べる）。開いただけでは何も置かない
        await expect(menuBtn(page, 'insert-sticky')).toBeFocused();
        await page.waitForTimeout(400);
        expect(await savesCount(page)).toBe(0);
        // 外のクリックで何もせずに閉じる（浮くパネルが戻る）
        const out = await screenOf(page, { x: 900, y: 500 });
        await page.mouse.click(out.x, out.y);
        await expect(m).toHaveCount(0);
        expect(await itemIds(page)).toEqual(['a']);
        // 右下の隅で右クリックしても viewport の中に収まる（左・上へ返す）
        const vp = (await page.locator('.canvas-viewport').boundingBox())!;
        await page.mouse.click(vp.x + vp.width - 230, vp.y + vp.height - 6, { button: 'right' });
        await expect(m).toBeVisible();
        const corner = (await m.boundingBox())!;
        const root = (await page.locator('.canvas-root').boundingBox())!;
        expect(corner.x + corner.width).toBeLessThanOrEqual(root.x + root.width);
        expect(corner.y + corner.height).toBeLessThanOrEqual(root.y + root.height);
        expect(corner.y).toBeLessThan(vp.y + vp.height - 6);
    });

    test('ECI-AC-1: 付箋・テキスト・四角・丸・ひし形を選ぶと、右クリックした所を真ん中にして今のレイヤーに置いて選ぶ（既定の大きさ・色）。付箋・テキストはそのまま文字の入力、図形は選んだまま。置いたのはどれも 1 回の undo で消える', async ({ page }) => {
        await setup(page, canvasOf([shape('a', 40, 40)], [], [lay('L1', '背景'), lay('L2', '前面')]));
        const original = norm((await doc(page)).items);
        expect((await page.evaluate(() => (window as any).FractalCanvas.getLayerState())).active).toBe('L2');   // 今のレイヤー = 一番手前

        // 付箋（クリック）: 右クリックした所が真ん中・付箋の既定の大きさと色・今のレイヤー（前面）・選んだまま文字の入力
        let before = await itemIds(page);
        await rightClickWorld(page, { x: 500, y: 300 });
        await menuBtn(page, 'insert-sticky').click();
        await expect(menu(page)).toHaveCount(0);
        const editing = page.locator('.canvas-item--editing .canvas-item-text');
        await expect(editing).toBeFocused();
        let made = await added(page, before);
        expect(made).toHaveLength(1);
        expect(made[0]).toMatchObject({ type: 'sticky', color: 'yellow', w: 160, h: 120, x: 420, y: 240, layer: 'L2' });
        expect(await selection(page)).toEqual({ items: [made[0].id], edges: [] });
        await expect(page.locator(`.canvas-item[data-id="${made[0].id}"]`)).toHaveClass(/canvas-item--editing/);
        await page.keyboard.type('ここに');
        await page.keyboard.press('Escape');
        await expect.poll(async () => (await saved(page))?.items?.find((it: any) => it.id === made[0].id)?.text).toBe('ここに');
        // undo: 文字 → 置いた付箋（置いたのは 1 回の undo — 2 回目で付箋ごと消え、元の中身に戻る）
        await page.keyboard.press(`${MOD}+z`);
        await expect.poll(async () => (await doc(page)).items.find((it: any) => it.id === made[0].id)?.text).toBe('');
        await page.keyboard.press(`${MOD}+z`);
        await expect.poll(async () => norm((await doc(page)).items)).toBe(original);

        // テキスト: 同じく文字の入力に入る。書かずに Esc なら 1 回の undo で消える
        before = await itemIds(page);
        await rightClickWorld(page, { x: 300, y: 420 });
        await menuBtn(page, 'insert-text').click();
        await expect(page.locator('.canvas-item--editing.canvas-item--text .canvas-item-text')).toBeFocused();
        made = await added(page, before);
        expect(made).toHaveLength(1);
        expect(made[0]).toMatchObject({ type: 'text', w: 200, h: 40, x: 200, y: 400, layer: 'L2' });
        await page.keyboard.press('Escape');
        expect(await selection(page)).toEqual({ items: [made[0].id], edges: [] });
        await page.keyboard.press(`${MOD}+z`);
        await expect.poll(async () => norm((await doc(page)).items)).toBe(original);

        // 四角・丸・ひし形: 図形の既定の大きさと色。選んだまま（文字の入力には入らない — focus は canvas）。1 回の undo で消える
        const spots: Array<[string, string, P]> = [['insert-rect', 'rect', { x: 640, y: 260 }], ['insert-ellipse', 'ellipse', { x: 360, y: 200 }], ['insert-diamond', 'diamond', { x: 700, y: 480 }]];
        for (const [id, kind, at] of spots) {
            before = await itemIds(page);
            await rightClickWorld(page, at);
            await menuBtn(page, id).click();
            await expect(menu(page)).toHaveCount(0);
            made = await added(page, before);
            expect(made, kind).toHaveLength(1);
            expect(made[0], kind).toMatchObject({ type: 'shape', shape: kind, color: 'blue', w: 160, h: 100, layer: 'L2' });
            expect(centerOf(made[0]), kind).toEqual(at);
            expect(await selection(page)).toEqual({ items: [made[0].id], edges: [] });
            await expect(page.locator('.canvas-item--editing')).toHaveCount(0);
            expect(await rootFocused(page)).toBe(true);   // 続けて Delete・矢印・Cmd+Z が置いたものに効く
            expect((await doc(page)).edges).toEqual([]);   // つながない
            await page.keyboard.press(`${MOD}+z`);
            await expect.poll(async () => norm((await doc(page)).items)).toBe(original);
        }
        // 保存も元の中身（置いて戻しただけ）
        await expect.poll(async () => norm((await saved(page))?.items)).toBe(original);
    });

    test('ECI-AC-1: フレーム・線（2026-12-16 ユーザー依頼）: フレームは右クリックした所を真ん中にして既定の大きさ・名前で今のレイヤーに置いて選ぶ（ツールバーの「フレーム」と同じ icon）。線は右クリックした所を真ん中にした横の線（両端は点 — 何にも付かない）を置いて選ぶ。どちらも 1 回の undo で消える', async ({ page }) => {
        await setup(page, canvasOf([shape('a', 40, 40)], [], [lay('L1', '背景'), lay('L2', '前面')]));
        const original = norm((await doc(page)).items);
        // フレーム
        let before = await itemIds(page);
        await rightClickWorld(page, { x: 600, y: 400 });
        // ツールバーの「フレーム」と同じ icon（点線の四角）
        const iconOf = (sel: string) => page.locator(sel).evaluate((b) => Array.from(b.querySelectorAll('svg path')).map((p) => p.getAttribute('d')).join(' '));
        expect(await iconOf('.canvas-context-menu [data-canvas-menu="insert-frame"]')).toBe(await iconOf('.canvas-toolbar [data-canvas-action="add-frame"]'));
        expect(await iconOf('.canvas-context-menu [data-canvas-menu="insert-line"]')).toBe(await iconOf('.canvas-toolbar [data-canvas-action="line-tool"]'));
        await menuBtn(page, 'insert-frame').click();
        await expect(menu(page)).toHaveCount(0);
        const made = await added(page, before);
        expect(made).toHaveLength(1);
        expect(made[0]).toMatchObject({ type: 'frame', text: 'フレーム', w: 480, h: 320, layer: 'L2' });
        expect(centerOf(made[0])).toEqual({ x: 600, y: 400 });
        expect(await selection(page)).toEqual({ items: [made[0].id], edges: [] });
        expect(await rootFocused(page)).toBe(true);
        await page.keyboard.press(`${MOD}+z`);
        await expect.poll(async () => norm((await doc(page)).items)).toBe(original);
        // 線
        before = await itemIds(page);
        await rightClickWorld(page, { x: 500, y: 300 });
        await menuBtn(page, 'insert-line').click();
        await expect(menu(page)).toHaveCount(0);
        expect(await added(page, before)).toEqual([]);
        const edges = (await doc(page)).edges;
        expect(edges).toHaveLength(1);
        expect(edges[0]).toMatchObject({ fromPoint: { x: 420, y: 300 }, toPoint: { x: 580, y: 300 }, layer: 'L2' });
        expect(edges[0].from).toBeUndefined();
        expect(edges[0].to).toBeUndefined();
        expect(await selection(page)).toEqual({ items: [], edges: [edges[0].id] });
        expect(await rootFocused(page)).toBe(true);
        await page.keyboard.press(`${MOD}+z`);
        await expect.poll(async () => (await doc(page)).edges.length).toBe(0);
        expect(norm((await doc(page)).items)).toBe(original);
    });

    test('ECI-AC-1: 図形… は図形の一覧で選んだ形を、画像・ファイルは選んだファイルを、リンクを置く… はポップアップで選んだリンクを、右クリックした所を真ん中にして置いて選ぶ（つながない・1 回の undo）。図形の一覧は置く形を選ぶ案内で、Esc でやめると何も置かない', async ({ page }) => {
        await setup(page, canvasOf([sticky('a', 40, 40)]));
        const mdLink = L.buildMdLink('notes', 'm1');
        await setCandidates(page, [{ url: mdLink, title: 'メモ', kind: 'md', sub: false, context: '' }]);
        const original = norm((await doc(page)).items);
        const palette = page.locator('.canvas-shapes');

        // 図形…: 図形の一覧が開いて置く形を選ぶ（案内は「置く図形」— つなぐ形ではない。元が無いので仮の線も無い）。Esc でやめる
        await rightClickWorld(page, { x: 600, y: 350 });
        await menuBtn(page, 'insert-shapes').click();
        await expect(menu(page)).toHaveCount(0);
        await expect(palette).toBeVisible();
        expect(await shapesState(page)).toEqual({ open: true, picking: true });
        await expect(page.locator('.canvas-shapes-pick')).toHaveText('置く図形を選んでください（Esc でやめる）');
        await expect(page.locator('.canvas-shapes-search')).toBeFocused();
        expect(await page.locator('.canvas-edge-temp').getAttribute('d')).toBe('');
        await page.keyboard.press('Escape');
        expect(await shapesState(page)).toEqual({ open: false, picking: false });
        expect(norm((await doc(page)).items)).toBe(original);
        // もう一度: 六角形を押すと右クリックした所が真ん中（選ぶ形のために開いた一覧は閉じる・focus は canvas）
        let before = await itemIds(page);
        await rightClickWorld(page, { x: 600, y: 350 });
        await menuBtn(page, 'insert-shapes').click();
        await palette.locator('.canvas-shape-tile[data-shape="hexagon"]').click();
        let made = await added(page, before);
        expect(made).toHaveLength(1);
        expect(made[0]).toMatchObject({ type: 'shape', shape: 'hexagon', w: 160, h: 100 });
        expect(centerOf(made[0])).toEqual({ x: 600, y: 350 });
        expect(await selection(page)).toEqual({ items: [made[0].id], edges: [] });
        expect((await doc(page)).edges).toEqual([]);
        expect(await shapesState(page)).toEqual({ open: false, picking: false });
        expect(await rootFocused(page)).toBe(true);
        await page.keyboard.press(`${MOD}+z`);
        await expect.poll(async () => norm((await doc(page)).items)).toBe(original);
        // 一覧からドラッグして落とすと、落とした所に置く（選ぶ形のまま）
        before = await itemIds(page);
        await rightClickWorld(page, { x: 600, y: 350 });
        await menuBtn(page, 'insert-shapes').click();
        const tb = (await palette.locator('.canvas-shape-tile[data-shape="cylinder"]').boundingBox())!;
        await page.mouse.move(tb.x + tb.width / 2, tb.y + tb.height / 2);
        await page.mouse.down();
        const drop = await screenOf(page, { x: 420, y: 480 });
        await page.mouse.move(drop.x, drop.y, { steps: 8 });
        await page.mouse.up();
        made = await added(page, before);
        expect(made).toHaveLength(1);
        expect(made[0]).toMatchObject({ type: 'shape', shape: 'cylinder' });
        expect(centerOf(made[0])).toEqual({ x: 420, y: 480 });
        expect(await shapesState(page)).toEqual({ open: false, picking: false });
        await page.keyboard.press(`${MOD}+z`);
        await expect.poll(async () => norm((await doc(page)).items)).toBe(original);

        // 画像: 選ぶ画面（画像だけ・ツールバーと同じく何枚でも）→ 右クリックした所が真ん中（2x1 の PNG は 64 × 32）
        before = await itemIds(page);
        await rightClickWorld(page, { x: 300, y: 420 });
        const [imgChooser] = await Promise.all([page.waitForEvent('filechooser'), menuBtn(page, 'insert-image').click()]);
        expect(imgChooser.isMultiple()).toBe(true);
        expect(await page.locator('.canvas-file-input').getAttribute('accept')).toBe('image/*');
        await imgChooser.setFiles([{ name: 'shot.png', mimeType: 'image/png', buffer: Buffer.from(PNG_B64, 'base64') }]);
        await expect.poll(async () => (await added(page, before)).length).toBe(1);
        made = await added(page, before);
        expect(made[0]).toMatchObject({ type: 'image', w: 64, h: 32 });
        expect(made[0].src).toMatch(/^images\//);
        expect(centerOf(made[0])).toEqual({ x: 300, y: 420 });
        expect(await selection(page)).toEqual({ items: [made[0].id], edges: [] });
        expect((await doc(page)).edges).toEqual([]);
        await page.keyboard.press(`${MOD}+z`);
        await expect.poll(async () => norm((await doc(page)).items)).toBe(original);

        // ファイル: どんなファイルでも → ファイルのカード（240 × 64）が右クリックした所の真ん中
        before = await itemIds(page);
        await rightClickWorld(page, { x: 700, y: 200 });
        const [fileChooser] = await Promise.all([page.waitForEvent('filechooser'), menuBtn(page, 'insert-file').click()]);
        expect(fileChooser.isMultiple()).toBe(true);
        await fileChooser.setFiles([{ name: '報告書.pdf', mimeType: 'application/pdf', buffer: PDF }]);
        await expect.poll(async () => (await added(page, before)).length).toBe(1);
        made = await added(page, before);
        expect(made[0]).toMatchObject({ type: 'file', src: 'files/報告書.pdf', name: '報告書.pdf', w: 240, h: 64 });
        expect(centerOf(made[0])).toEqual({ x: 700, y: 200 });
        expect(await selection(page)).toEqual({ items: [made[0].id], edges: [] });
        await page.keyboard.press(`${MOD}+z`);
        await expect.poll(async () => norm((await doc(page)).items)).toBe(original);

        // リンクを置く…: ポップアップ（右クリックした所に出す）で選ぶ → リンクカード（260 × 104）が右クリックした所の真ん中
        before = await itemIds(page);
        await rightClickWorld(page, { x: 400, y: 300 });
        await menuBtn(page, 'place-link').click();
        const picker = page.locator('.canvas-link-picker');
        await expect(picker).toBeVisible();
        await expect(page.locator('.canvas-link-picker-search')).toBeFocused();
        await expect(picker.locator('.canvas-link-picker-title')).toHaveText(['メモ']);
        await page.keyboard.press('Enter');
        await expect(picker).toHaveCount(0);
        made = await added(page, before);
        expect(made).toHaveLength(1);
        expect(made[0]).toMatchObject({ type: 'link', link: mdLink, w: 260, h: 104 });
        expect(centerOf(made[0])).toEqual({ x: 400, y: 300 });
        expect(await selection(page)).toEqual({ items: [made[0].id], edges: [] });
        await page.keyboard.press(`${MOD}+z`);
        await expect.poll(async () => norm((await doc(page)).items)).toBe(original);
    });

    test('ECI-AC-2: ←→（端から端へ回る）・Home / End・Tab / Shift+Tab で選ぶ項目が動き、Enter / Space でその項目を置く（付箋・テキストはそのまま文字の入力 — 押した Enter / Space は文字に入らない）。Esc は何も置かずに閉じて canvas に戻る', async ({ page }) => {
        await setup(page, canvasOf([sticky('a', 40, 40)]));
        await rightClickWorld(page, { x: 500, y: 300 });
        expect(await focusedMenuId(page)).toBe('insert-sticky');
        const steps: Array<[string, string]> = [
            ['ArrowRight', 'insert-text'], ['ArrowRight', 'insert-rect'], ['ArrowLeft', 'insert-text'], ['End', 'place-link'],
            ['ArrowRight', 'insert-sticky'], ['ArrowLeft', 'place-link'], ['Home', 'insert-sticky'], ['Tab', 'insert-text'], ['Shift+Tab', 'insert-sticky'],
        ];
        for (const [key, expected] of steps) {
            await page.keyboard.press(key);
            expect(await focusedMenuId(page), key).toBe(expected);
            await expect(menu(page).locator('[tabindex="0"]')).toHaveCount(1);   // Tab の止まる所は 1 つ（roving tabindex）
            await expect(menuBtn(page, expected)).toHaveAttribute('tabindex', '0');
        }
        // Esc: 何も置かずに閉じ、focus は canvas へ
        await page.keyboard.press('Escape');
        await expect(menu(page)).toHaveCount(0);
        expect(await rootFocused(page)).toBe(true);
        await page.waitForTimeout(400);
        expect(await savesCount(page)).toBe(0);

        // Enter: →→ の「四角」を置く（右クリックした所が真ん中・選んだまま）
        let before = await itemIds(page);
        await rightClickWorld(page, { x: 500, y: 300 });
        await page.keyboard.press('ArrowRight');
        await page.keyboard.press('ArrowRight');
        await page.keyboard.press('Enter');
        await expect(menu(page)).toHaveCount(0);
        let made = await added(page, before);
        expect(made).toHaveLength(1);
        expect(made[0]).toMatchObject({ type: 'shape', shape: 'rect' });
        expect(centerOf(made[0])).toEqual({ x: 500, y: 300 });
        expect(await selection(page)).toEqual({ items: [made[0].id], edges: [] });
        // Space: 「テキスト」→ 文字の入力（Space は文字に入らない）
        before = await itemIds(page);
        await rightClickWorld(page, { x: 300, y: 460 });
        await page.keyboard.press('ArrowRight');
        await page.keyboard.press(' ');
        await expect(page.locator('.canvas-item--editing.canvas-item--text .canvas-item-text')).toBeFocused();
        await page.keyboard.type('abc');
        await page.keyboard.press('Escape');
        made = await added(page, before);
        expect(made).toHaveLength(1);
        await expect.poll(async () => (await doc(page)).items.find((it: any) => it.id === made[0].id)?.text).toBe('abc');
        // Enter: 最初の「付箋」→ 文字の入力（Enter の改行は入らない）
        before = await itemIds(page);
        await rightClickWorld(page, { x: 760, y: 200 });
        await page.keyboard.press('Enter');
        await expect(page.locator('.canvas-item--editing.canvas-item--sticky .canvas-item-text')).toBeFocused();
        await page.keyboard.type('つぎ');
        await page.keyboard.press('Escape');
        made = await added(page, before);
        expect(made).toHaveLength(1);
        expect(made[0]).toMatchObject({ type: 'sticky', x: 680, y: 140 });
        await expect.poll(async () => (await doc(page)).items.find((it: any) => it.id === made[0].id)?.text).toBe('つぎ');
    });

    test('ECI-AC-2: メニューが出ている間のキーはメニューだけが受け、キャンバス（選んだものの削除・移動・線を引くモード・選んだまま書き始める・選び直し）にも外（VS Code の転送・Notes の document）にも流さない。IME の変換中のキー（確定の Enter も）も。アプリのショートカットはメニューを閉じて外へ通す', async ({ page }) => {
        await setup(page, canvasOf([sticky('a', 40, 40), sticky('b', 300, 40)]));
        await page.locator('.canvas-item[data-id="a"]').click();
        expect(await selection(page)).toEqual({ items: ['a'], edges: [] });
        const docBefore = JSON.stringify(await doc(page));
        await recordWindowKeys(page);
        await rightClickWorld(page, { x: 500, y: 320 });
        await expect(menu(page)).toBeVisible();
        await expect(menu(page)).toHaveClass(/canvas-context-menu--bar/);   // 置くものの横のメニュー（D1）
        await expect(menuBtn(page, 'insert-sticky')).toBeFocused();
        // 付箋 a を選んだまま: Delete / Backspace（消す）・矢印（動かす）・l（線を引くモード）・文字（書き始める）・Tab（次の item）・PageDown
        for (const k of ['Delete', 'Backspace', 'ArrowDown', 'ArrowUp', 'l', 'a', 'x', '1', 'Tab', 'PageDown', 'Shift+ArrowLeft', 'Alt+ArrowRight']) {
            await page.keyboard.press(k);
        }
        await expect(menu(page)).toBeVisible();
        expect(ITEM_IDS).toContain(await focusedMenuId(page));   // focus はメニューの中のまま
        expect(JSON.stringify(await doc(page))).toBe(docBefore);
        expect(await selection(page)).toEqual({ items: ['a'], edges: [] });
        await expect(page.locator('.canvas-item--editing')).toHaveCount(0);
        await expect(page.locator('.canvas-root')).not.toHaveClass(/canvas-root--line-mode/);
        expect(await winKeys(page)).toEqual([]);
        // IME の変換中のキー（文字・確定の Enter・取り消しの Esc）: メニューも閉じず・選ばず・外にも流さない
        const focusedBefore = await focusedMenuId(page);
        for (const key of ['a', 'Enter', 'Escape']) {
            await page.evaluate((k) => {
                const ev = new KeyboardEvent('keydown', { key: k, isComposing: true, keyCode: 229, bubbles: true, cancelable: true } as any);
                (document.activeElement as HTMLElement).dispatchEvent(ev);
            }, key);
        }
        await expect(menu(page)).toBeVisible();
        expect(await focusedMenuId(page)).toBe(focusedBefore);
        expect(JSON.stringify(await doc(page))).toBe(docBefore);
        expect(await winKeys(page)).toEqual([]);
        // アプリのショートカット（コマンドパレットなど）: メニューを閉じて外へ通す（canvas は何もしない）
        await page.keyboard.press(`${MOD}+Shift+KeyP`);
        await expect(menu(page)).toHaveCount(0);
        expect(await winKeys(page)).toEqual([`${MOD}+Shift+P`]);
        expect(JSON.stringify(await doc(page))).toBe(docBefore);
        // 閉じた後のキーは今までどおり canvas が受ける（Delete で選んでいた a を消す）
        await page.keyboard.press('Delete');
        await expect.poll(async () => (await doc(page)).items.map((it: any) => it.id)).toEqual(['b']);
    });

    test('ECI-AC-2: 読み取り専用（新しい版の canvas）では出さない（既定のメニューのまま）。文字の編集中の右クリックも既定のメニュー。レイヤーが 1 枚の item の上は何も無い所と同じ横のメニュー（選ばない）、2 枚からは今までどおり縦のメニュー（「リンクを置く…」+「レイヤーへ移す」）', async ({ page }) => {
        await setup(page, { ...canvasOf([sticky('a', 40, 40)]), version: 99 });
        expect(await page.evaluate(() => (window as any).FractalCanvas.isReadOnly())).toBe(true);
        const spot = await screenOf(page, { x: 500, y: 300 });
        // 既定の動作（ブラウザのメニュー）を止めない
        const prevented = await page.evaluate(([x, y]) => {
            const ev = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 2 });
            document.querySelector('.canvas-viewport')!.dispatchEvent(ev);
            return ev.defaultPrevented;
        }, [spot.x, spot.y]);
        expect(prevented).toBe(false);
        await page.mouse.click(spot.x, spot.y, { button: 'right' });
        await page.waitForTimeout(150);
        await expect(page.locator('.canvas-context-menu')).toHaveCount(0);

        // 文字の編集中: 編集欄の右クリックは既定のメニュー（コピー・貼り付け）。書いたまま
        await setup(page, canvasOf([sticky('a', 40, 40)]));
        await page.locator('.canvas-item[data-id="a"]').dblclick();
        const ed = page.locator('.canvas-item--editing .canvas-item-text');
        await expect(ed).toBeFocused();
        const eb = (await ed.boundingBox())!;
        await page.mouse.click(eb.x + eb.width / 2, eb.y + eb.height / 2, { button: 'right' });
        await page.waitForTimeout(150);
        await expect(page.locator('.canvas-context-menu')).toHaveCount(0);
        await expect(ed).toBeFocused();
        await page.keyboard.press('Escape');   // 書くのをやめる（選んだまま）
        await page.keyboard.press('Escape');   // 選択を外す
        expect(await selection(page)).toEqual({ items: [], edges: [] });

        // レイヤーが 1 枚の item の上: 何も無い所と同じ横のメニュー（item を選ばない）
        await rightClickWorld(page, { x: 120, y: 100 });
        await expect(menu(page)).toBeVisible();
        await expect(menu(page)).toHaveClass(/canvas-context-menu--bar/);
        expect(await selection(page)).toEqual({ items: [], edges: [] });
        await page.keyboard.press('Escape');
        await expect(menu(page)).toHaveCount(0);
        // レイヤーが 2 枚から: item の上は今までどおり縦のメニュー（spec 20261207-1141-canvas-layers D3）、何も無い所は横のメニュー
        await setup(page, canvasOf([shape('a', 40, 40)], [], [lay('L1', '背景'), lay('L2', '前面')]));
        await rightClickWorld(page, { x: 120, y: 90 });
        const itemMenu = page.locator('.canvas-context-menu[data-menu-kind="item"]');
        await expect(itemMenu).toBeVisible();
        await expect(itemMenu).not.toHaveClass(/canvas-context-menu--bar/);
        await expect(itemMenu.locator('.canvas-context-menu-header')).toHaveText(['レイヤーへ移す']);
        await page.keyboard.press('Escape');
        await rightClickWorld(page, { x: 500, y: 300 });
        await expect(menu(page)).toHaveClass(/canvas-context-menu--bar/);
    });

    test('ECI-AC-3: 付箋の icon は付箋の既定の黄色（design token — 付箋の色と同じ値）の塗りと右下の折った角で、四角の icon（枠だけ）と違う。ツールバー・つなぐ候補（青丸を何も無い所へ・青丸のクリック・Cmd+矢印）・右クリックのメニューで同じ icon。明るい・暗いテーマのどちらでも見える', async ({ page }) => {
        type Facts = { html: string; rectHtml: string; fill: string; fillOpacity: string; stroke: string; fold: number[]; body: number[]; rectFills: string[]; surface: string };
        const facts = (stickySel: string, rectSel: string, surfaceSel: string): Promise<Facts> => page.evaluate(([s, r, surf]) => {
            const sv = document.querySelector(s) as SVGSVGElement, rv = document.querySelector(r) as SVGSVGElement;
            const body = sv.querySelector('.canvas-icon-sticky') as SVGGraphicsElement, fold = sv.querySelector('.canvas-icon-sticky-fold') as SVGGraphicsElement;
            const box = (n: SVGGraphicsElement) => { const b = n.getBBox(); return [b.x, b.y, b.width, b.height].map((v) => Math.round(v)); };
            const cs = getComputedStyle(body);
            return {
                html: sv.outerHTML, rectHtml: rv.outerHTML, fill: cs.fill, fillOpacity: cs.fillOpacity, stroke: cs.stroke, fold: box(fold), body: box(body),
                rectFills: Array.from(rv.querySelectorAll('rect, path, circle')).map((n) => getComputedStyle(n).fill),
                surface: getComputedStyle(document.querySelector(surf)!).backgroundColor,
            };
        }, [stickySel, rectSel, surfaceSel]);

        for (const theme of ['light', 'dark']) {
            await setup(page, canvasOf([shape('a', 100, 100)]));
            await page.evaluate((t) => document.documentElement.setAttribute('data-fr-theme', t), theme);
            // token = 付箋の既定の色（CanvasModel.DEFAULTS.sticky.color の hex — 付箋の色と同じ値。テーマで変えない）
            const tokenAndSticky = await page.evaluate(() => [
                getComputedStyle(document.documentElement).getPropertyValue('--fr-color-canvas-sticky').trim().toLowerCase(),
                String((window as any).CanvasRender.colorHex((window as any).CanvasModel.DEFAULTS.sticky.color)).toLowerCase(),
            ]);
            expect(tokenAndSticky[0], theme).toBe(tokenAndSticky[1]);
            expect(tokenAndSticky[0]).toBe('#eab308');
            const where: Record<string, Facts> = {};
            where.toolbar = await facts('[data-canvas-action="add-sticky"] svg', '[data-canvas-action="add-shape"][data-shape="rect"] svg', '.canvas-toolbar');
            // 右クリックのメニュー
            await rightClickWorld(page, { x: 600, y: 420 });
            await expect(menu(page)).toBeVisible();
            where.insertMenu = await facts('.canvas-context-menu [data-canvas-menu="insert-sticky"] svg', '.canvas-context-menu [data-canvas-menu="insert-rect"] svg', '.canvas-context-menu');
            await page.keyboard.press('Escape');
            // つなぐ候補: 青丸を何も無い所で離す
            await page.locator('.canvas-item[data-id="a"]').click();
            const hb = (await page.locator('.canvas-connect-handle--right').boundingBox())!;
            await page.mouse.move(hb.x + hb.width / 2, hb.y + hb.height / 2);
            await page.mouse.down();
            const to = await screenOf(page, { x: 600, y: 420 });
            await page.mouse.move(to.x, to.y, { steps: 6 });
            await page.mouse.up();
            const cm = page.locator('.canvas-connect-menu');
            await expect(cm).toBeVisible();
            where.connectDrop = await facts('.canvas-connect-menu [data-connect-kind="sticky"] svg', '.canvas-connect-menu [data-connect-kind="rect"] svg', '.canvas-connect-menu');
            await page.keyboard.press('Escape');
            await expect(cm).toHaveCount(0);
            // 青丸のクリック（その向きに足す候補 — round2 D13）
            await page.locator('.canvas-item[data-id="a"]').click();
            const hb2 = (await page.locator('.canvas-connect-handle--bottom').boundingBox())!;
            await page.mouse.click(hb2.x + hb2.width / 2, hb2.y + hb2.height / 2);
            await expect(cm).toBeVisible();
            where.connectHandle = await facts('.canvas-connect-menu [data-connect-kind="sticky"] svg', '.canvas-connect-menu [data-connect-kind="rect"] svg', '.canvas-connect-menu');
            await page.keyboard.press('Escape');
            // Cmd+矢印（round2 D7）
            await page.keyboard.press(`${MOD}+ArrowRight`);
            await expect(cm).toBeVisible();
            where.connectKey = await facts('.canvas-connect-menu [data-connect-kind="sticky"] svg', '.canvas-connect-menu [data-connect-kind="rect"] svg', '.canvas-connect-menu');
            await page.keyboard.press('Escape');

            for (const [at, f] of Object.entries(where)) {
                const tag = `${theme} / ${at}`;
                // どこでも同じ icon（同じ形・同じ印）
                expect(f.html, tag).toBe(where.toolbar.html);
                expect(f.rectHtml, tag).toBe(where.toolbar.rectHtml);
                // 付箋: 付箋の既定の黄色でしっかり塗る（token の値 — #eab308）。輪郭は線の色
                expect(f.fill, tag).toBe('rgb(234, 179, 8)');
                expect(f.fillOpacity, tag).toBe('1');
                expect(f.stroke, tag).not.toBe('none');
                // 右下の角を折った形: 本体は 24 の枠いっぱい（3〜21）、折った所は右下の 4 分の 1 の中（15〜21）
                expect(f.body, tag).toEqual([3, 3, 18, 18]);
                expect(f.fold, tag).toEqual([15, 15, 6, 6]);
                // 四角は枠だけ（塗らない）
                expect(f.rectFills.length, tag).toBeGreaterThan(0);
                expect(f.rectFills.every((x) => x === 'none'), `${tag}: ${f.rectFills.join(',')}`).toBe(true);
                expect(f.html, tag).not.toBe(f.rectHtml);
                // 見える: 輪郭（線の色）はどちらのテーマでも面に対して 3:1 以上、暗いテーマでは黄色の塗りも面に対して 3:1 以上
                expect(contrast(f.stroke, f.surface), `${tag}: 輪郭 ${f.stroke} / 面 ${f.surface}`).toBeGreaterThanOrEqual(3);
                if (theme === 'dark') { expect(contrast(f.fill, f.surface), `${tag}: 塗り / 面 ${f.surface}`).toBeGreaterThanOrEqual(3); }
            }
        }
    });
});
