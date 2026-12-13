/**
 * canvas-export-whole.spec.ts — キャンバス全体を画像としてコピー・画像として保存・PDF として保存（spec 20261213-2155-canvas-export-whole）
 *
 * CEW-AC-1: ツールバーの「書き出し」のメニューに 3 つがあり、何も選んでいなくても全体（見えているレイヤーだけ）を選んだ所の画像と同じ描き方で
 *           書き出す。何も無いと押せない・読み取り専用でも使える・キーで操作できる
 * CEW-AC-2: 画像としてコピーで PNG がクリップボードに、画像として保存で PNG / SVG が既定の名前（題）で書ける。3000 個の item でも書き出せる
 *           （host の口 — 保存の画面・既定の名前・書く道 — は test/unit/canvas-selection-image-host.spec.ts の CEW-AC-2 / CEW-AC-3）
 *
 * ハーネス: test/build-standalone-canvas.js → test/html/standalone-canvas.html（本物の canvas.js / canvas-render.js / canvas-model.js・
 * 本物の ja の i18n の表。host は __testApi の stub — 埋め込む画像は setExportImageStubs、コピー / 保存の結果は setExportReply）
 *
 * 落ちることの確かめ方: 作業の前の src（git stash で戻した canvas.js）で test/build-standalone-canvas.js を回すと、ツールバーに「書き出し」の
 * ボタンが無い（[data-canvas-action="export"] が見つからない）ので全部落ちる。canvas.js の wholeExportFilters の hidden の判定を外すと
 * 「非表示のレイヤーは入れない」の範囲・item の並びで、onExportButtonKey を外すと Enter が選んだ付箋の編集になって落ちる
 * レビューの直し（spec D9〜D12・閉じた後の focus）: closeContextMenu の `m.byKey &&` を外すと「マウスで開いたメニュー」の test が focus 'export' で、
 * EXPORT_ERROR_NOTICE_MS を 0 にすると「PDF が作れなかった知らせ」の test が 5 秒後に消えていて、pdfResultNotice の pdf-timeout / busy を外すと
 * 同じ test が文言で落ちる（どれも canvas.js を戻して test/build-standalone-canvas.js を回し直してから）
 */
import { test, expect, Page } from '@playwright/test';

/** 1 × 1 の青い SVG（フレームの角のアイコンの stub） */
const BLUE_SVG = 'data:image/svg+xml;base64,' + Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><rect width="10" height="10" fill="#0000ff"/></svg>').toString('base64');

/** 図を開く（埋め込む画像の stub = フレームの角のアイコン images/vpc.svg — host が読めた形） */
async function setup(page: Page, data: unknown) {
    await page.goto('/standalone-canvas.html');
    await page.waitForFunction(() => (window as any).__testApi?.ready);
    await page.evaluate(({ d, blue }) => {
        const api = (window as any).__testApi;
        api.setExportImageStubs({ 'images/vpc.svg': blue });
        api.setExportReply(null);
        api.initCanvas(d);
    }, { d: data as any, blue: BLUE_SVG });
}

const view = (page: Page) => page.evaluate(() => (window as any).FractalCanvas.getView());
const selection = (page: Page): Promise<{ items: string[]; edges: string[] }> => page.evaluate(() => (window as any).FractalCanvas.getSelection());
const sent = (page: Page, type: string): Promise<any[]> => page.evaluate((t) => (window as any).__testApi.messages.filter((m: any) => m.type === t), type);
const exportBtn = (page: Page) => page.locator('.canvas-toolbar .canvas-tool-btn[data-canvas-action="export"]');
const exportMenu = (page: Page) => page.locator('.canvas-context-menu[data-menu-kind="export"]');
const notice = (page: Page) => page.locator('.canvas-notice');
const isMac = process.platform === 'darwin';

async function screenOf(page: Page, p: { x: number; y: number }) {
    const vp = (await page.locator('.canvas-viewport').boundingBox())!;
    const v = await view(page);
    return { x: vp.x + v.x + p.x * v.scale, y: vp.y + v.y + p.y * v.scale };
}

async function clickItem(page: Page, id: string, shift = false) {
    await page.locator(`.canvas-item[data-id="${id}"]`).click({ modifiers: shift ? ['Shift'] : [], position: { x: 6, y: 6 } });
}

async function clickEdge(page: Page, id: string, shift = false) {
    const mid = await page.evaluate((eid) => {
        const w = window as any;
        const d = w.FractalCanvas.getDoc();
        return w.CanvasRender.edgeMidpoint(d, d.edges.find((e: any) => e.id === eid));
    }, id);
    const s = await screenOf(page, mid);
    if (shift) { await page.keyboard.down('Shift'); }
    await page.mouse.click(s.x, s.y);
    if (shift) { await page.keyboard.up('Shift'); }
}

/** host へ送った n 番目（1 から）の画像（exportCanvasImage）を待つ */
async function nthExport(page: Page, n: number): Promise<any> {
    await expect.poll(async () => (await sent(page, 'exportCanvasImage')).length, { timeout: 20000 }).toBeGreaterThanOrEqual(n);
    return (await sent(page, 'exportCanvasImage'))[n - 1];
}

/** 書き出しのメニューを開いて項目を選ぶ */
async function chooseExport(page: Page, id: 'export-copy-image' | 'export-save-image' | 'export-save-pdf') {
    await exportBtn(page).click();
    await exportMenu(page).locator(`[data-canvas-menu="${id}"]`).click();
}

/** SVG の文字を page の中で読む（DOMParser）。parts = 根の直下の item・線の g の並び（重なりの順）、groups = id → g の文字（書き出しの id の頭は fx- に） */
async function readSvg(page: Page, svg: string) {
    return page.evaluate((text) => {
        const d = new DOMParser().parseFromString(text, 'image/svg+xml');
        const root = d.documentElement;
        const prefix = (/\b(fx[a-z0-9]+-)/.exec(text) || ['', '\u0000'])[1];
        const norm = (s: string) => s.split(prefix).join('fx-');
        const ser = new XMLSerializer();
        const groups: Record<string, string> = {};
        const parts: string[] = [];
        Array.from(root.children).forEach((c) => {
            const it = c.getAttribute('data-item-id'), ed = c.getAttribute('data-edge-id');
            if (it) { parts.push('item:' + it); groups['item:' + it] = norm(ser.serializeToString(c)); }
            if (ed) { parts.push('edge:' + ed); groups['edge:' + ed] = norm(ser.serializeToString(c)); }
        });
        const defs = root.querySelector(':scope > defs');
        return {
            err: d.getElementsByTagName('parsererror').length > 0, tag: root.localName,
            width: root.getAttribute('width'), height: root.getAttribute('height'), viewBox: root.getAttribute('viewBox'),
            parts, groups, defs: defs ? norm(ser.serializeToString(defs)) : '',
            images: Array.from(root.querySelectorAll('image')).map((im) => [im.closest('g[data-item-id]')?.getAttribute('data-item-id'), im.getAttribute('xlink:href') || im.getAttributeNS('http://www.w3.org/1999/xlink', 'href')]),
        };
    }, svg);
}

/** PNG（data URL）の大きさと、点 [x, y] の色 [r, g, b, a] */
async function readPng(page: Page, url: string, points: Array<[number, number]>) {
    return page.evaluate(async ({ u, pts }) => {
        const img = new Image();
        img.src = u;
        await img.decode();
        const c = document.createElement('canvas');
        c.width = img.naturalWidth; c.height = img.naturalHeight;
        const g = c.getContext('2d')!;
        g.drawImage(img, 0, 0);
        return { w: c.width, h: c.height, px: pts.map(([x, y]) => Array.from(g.getImageData(x, y, 1, 1).data)) };
    }, { u: url, pts: points });
}

/** webview のクリップボードの画像（image/png の data URL）。無ければ null */
async function clipboardPng(page: Page): Promise<string | null> {
    return page.evaluate(async () => {
        const items = await navigator.clipboard.read();
        const it = items.find((i) => i.types.includes('image/png'));
        if (!it) { return null; }
        const blob = await it.getType('image/png');
        return await new Promise<string>((resolve) => { const fr = new FileReader(); fr.onload = () => resolve(String(fr.result)); fr.readAsDataURL(blob); });
    });
}

const clearClipboard = (page: Page) => page.evaluate(() => navigator.clipboard.writeText(''));

/**
 * focus の在りか: 'receiver' = root の shadow の中の受け口（選んだものに打つ最初のキーが IME を通る — spec 20261208-1200-canvas-type-to-edit）・
 * 'root'・'export' = 書き出しのボタン・ほかは要素の名前
 */
const focusAt = (page: Page) => page.evaluate(() => {
    const root = document.querySelector('.canvas-root') as HTMLElement;
    const a = document.activeElement as HTMLElement | null;
    if (a === root) {
        const sr = root.shadowRoot;
        const rx = sr ? sr.querySelector('.canvas-type-receiver') : null;
        return rx && sr!.activeElement === rx ? 'receiver' : 'root';
    }
    if (a && a.getAttribute('data-canvas-action') === 'export') { return 'export'; }
    return a ? a.tagName.toLowerCase() + (a.className ? '.' + String(a.className).split(' ')[0] : '') : 'none';
});
const isWhite = (p: number[]) => p[0] > 250 && p[1] > 250 && p[2] > 250 && p[3] === 255;
const lay = (id: string, name: string, extra?: Record<string, unknown>) => ({ id, name, ...(extra || {}) });

/**
 * 図: 見えているレイヤー L1 に付箋 a・図形 b・角のアイコンつきの色のフレーム f（中に付箋 in）、非表示のレイヤー L2 に付箋 hid（遠く — 入れば範囲が
 * 広がる）、ロックのレイヤー L3 に付箋 lock。線: e1 a→b・bend（手動の曲がり点 — b→lock）・onl（線 e1 の真ん中に付いた線）・eh（非表示の
 * レイヤー — a→hid）。範囲は a の左上 (40, 40) から lock の右下 (700, 580)
 */
const board = () => ({
    version: 3, id: 'c', title: '全体図',
    layers: [lay('L1', '背景'), lay('L2', '隠す', { visible: false }), lay('L3', 'ロック', { locked: true })],
    items: [
        { id: 'a', type: 'sticky', x: 40, y: 40, w: 160, h: 120, text: 'A の付箋', color: 'yellow', layer: 'L1' },
        { id: 'b', type: 'shape', x: 320, y: 40, w: 160, h: 100, shape: 'rect', text: 'B', color: 'green', layer: 'L1' },
        { id: 'f', type: 'frame', x: 60, y: 260, w: 420, h: 220, text: 'VPC', color: 'blue', icon: { src: 'images/vpc.svg', library: 'AWS', path: 'Groups/vpc.svg' }, layer: 'L1' },
        { id: 'in', type: 'sticky', x: 100, y: 320, w: 120, h: 80, text: '中', layer: 'L1' },
        { id: 'hid', type: 'sticky', x: 2000, y: 2000, w: 100, h: 80, text: 'hidden', layer: 'L2' },
        { id: 'lock', type: 'sticky', x: 600, y: 500, w: 100, h: 80, text: 'locked', layer: 'L3' },
    ],
    edges: [
        { id: 'e1', from: 'a', to: 'b', layer: 'L1' },
        { id: 'bend', from: 'b', to: 'lock', manual: true, points: [{ x: 650, y: 90 }], layer: 'L1' },
        { id: 'onl', fromPoint: { x: 260, y: 220 }, toPoint: { x: 0, y: 0 }, toOn: { edge: 'e1', t: 0.5 }, toEnd: 'none', layer: 'L1' },
        { id: 'eh', from: 'a', to: 'hid', layer: 'L2' },
    ],
});

test.describe('キャンバス全体を書き出す（spec 20261213-2155-canvas-export-whole）', () => {
    test('CEW-AC-1: ツールバーの「書き出し」のメニューに 3 つ。何も選んでいなくても見えているレイヤーの全部（ロックのレイヤーは入れる・非表示のレイヤーは入れない）を、選んだ所の画像と同じ描き方（同じ部品 — フレームの色・角のアイコン・曲がり点・線に付いた線・重なり順）で書き出す', async ({ page }) => {
        await setup(page, board());
        expect(await selection(page)).toEqual({ items: [], edges: [] });
        const btn = exportBtn(page);
        await expect(btn).toBeEnabled();
        await expect(btn).toHaveAttribute('aria-label', '書き出し');
        await expect(btn).toHaveAttribute('aria-haspopup', 'menu');
        await expect(btn).toHaveAttribute('aria-expanded', 'false');
        // ツールバーの右の方（ズーム・全体を表示の後）
        const actions = await page.locator('.canvas-toolbar [data-canvas-action]').evaluateAll((bs) => bs.map((b) => b.getAttribute('data-canvas-action')));
        expect(actions.slice(-2)).toEqual(['fit', 'export']);
        await btn.click();
        const menu = exportMenu(page);
        await expect(menu).toBeVisible();
        await expect(menu).toHaveAttribute('aria-label', '書き出し');
        await expect(menu.locator('.canvas-context-menu-item')).toHaveText(['画像としてコピー', '画像として保存…', 'PDF として保存…']);
        await expect(btn).toHaveAttribute('aria-expanded', 'true');
        // メニューはボタンの下
        const bb = (await btn.boundingBox())!, mb = (await menu.boundingBox())!;
        expect(mb.y).toBeGreaterThanOrEqual(bb.y + bb.height);
        // もう一度押すと閉じる
        await btn.click();
        await expect(menu).toHaveCount(0);
        await expect(btn).toHaveAttribute('aria-expanded', 'false');

        await chooseExport(page, 'export-save-image');
        const m = await nthExport(page, 1);
        expect(m.mode).toBe('save');
        expect(m.name, '既定の名前はキャンバスの題').toBe('全体図');
        expect(m.png).toMatch(/^data:image\/png;base64,iVBORw0KGgo/);
        // 埋め込む画像を host に頼んだ（フレームの角のアイコン — 選んだ所の画像と同じ口）
        expect((await sent(page, 'requestCanvasExportImages'))[0].srcs).toEqual(['images/vpc.svg']);
        const whole = await readSvg(page, m.svg);
        expect(whole.err).toBe(false);
        // 範囲 = 見えているレイヤーの item・線の全部を囲む箱 (40,40)-(700,580) + 16px（非表示の hid (2000, 2000) と、そこへの線 eh は入らない）
        expect(whole.viewBox).toBe('24 24 692 572');
        expect([whole.width, whole.height]).toEqual(['692', '572']);
        // 重なりの順: レイヤーの順（L1 → L3）・L1 の中はフレームが下（f → a・b・in）→ L1 の線 → L3（ロック — 見えているので入れる）
        expect(whole.parts).toEqual(['item:f', 'item:a', 'item:b', 'item:in', 'edge:e1', 'edge:bend', 'edge:onl', 'item:lock']);
        expect(whole.images).toEqual([['f', BLUE_SVG]]);
        // 何も選んでいないまま（書き出しは選択を変えない）
        expect(await selection(page)).toEqual({ items: [], edges: [] });

        // 同じ描き方: 同じ item・線を選んで「選んだ所の画像」で書き出した部品と、全体の書き出しの部品が同じ（canvas-render の exportSvg の 1 か所 —
        // L-20261027-mcp-mirror-drift）。ロックの lock は選べないので、選んだ所の画像には入らない
        await clickItem(page, 'a');
        for (const id of ['b', 'in']) { await clickItem(page, id, true); }
        await page.locator('.canvas-item[data-id="f"] .canvas-frame-label').click({ modifiers: ['Shift'] });
        await clickEdge(page, 'bend', true);
        await clickEdge(page, 'onl', true);
        const picked = await selection(page);
        expect([picked.items.slice().sort(), picked.edges.slice().sort()]).toEqual([['a', 'b', 'f', 'in'], ['bend', 'onl']]);
        await page.locator('.canvas-float-panel .canvas-float-btn[data-float-op="more"]').click();
        await page.locator('.canvas-float-pop .canvas-float-option[data-float-value="save-image"]').click();
        const s = await nthExport(page, 2);
        const sel = await readSvg(page, s.svg);
        expect(sel.parts).toEqual(['item:f', 'item:a', 'item:b', 'item:in', 'edge:e1', 'edge:bend', 'edge:onl']);
        for (const k of sel.parts) { expect(whole.groups[k], `${k} の描き方`).toBe(sel.groups[k]); }
        expect(whole.defs.startsWith(sel.defs.replace(/<\/defs>$/, '')), '線の矢じり・切り抜き・影も同じ部品').toBe(true);
        // 曲がり点（手動の線は点を通る）・線に付いた線（e1 の真ん中へ）が描かれている
        expect(whole.groups['edge:bend']).toMatch(/650,90/);
        expect(whole.groups['item:f']).toContain('<image');
    });

    test('CEW-AC-1: 何も無いキャンバス（見えているレイヤーに item も線も無い — 非表示のレイヤーにだけある）では「書き出し」を押せない。置くと押せ、消す（undo）とまた押せない。線だけでも押せる', async ({ page }) => {
        await setup(page, { version: 1, id: 'c', title: '空', items: [], edges: [] });
        await expect(exportBtn(page)).toBeDisabled();
        await exportBtn(page).click({ force: true });
        await expect(exportMenu(page)).toHaveCount(0);
        // 非表示のレイヤーにだけ item と線がある
        await setup(page, {
            version: 3, id: 'c', title: '隠れた', layers: [lay('L1', '表'), lay('L2', '裏', { visible: false })],
            items: [{ id: 'h', type: 'sticky', x: 0, y: 0, w: 100, h: 80, text: 'h', layer: 'L2' }],
            edges: [{ id: 'eh', fromPoint: { x: 0, y: 0 }, toPoint: { x: 100, y: 100 }, layer: 'L2' }],
        });
        await expect(exportBtn(page)).toBeDisabled();
        // 置く（ツールバーの付箋 — 見えているレイヤーに）と押せる。undo で消すと押せない
        await setup(page, { version: 1, id: 'c', title: '空', items: [], edges: [] });
        await page.locator('.canvas-toolbar [data-canvas-action="add-sticky"]').click();
        await page.keyboard.press('Escape');
        await expect(exportBtn(page)).toBeEnabled();
        await page.locator('.canvas-root').focus();
        await page.keyboard.press(isMac ? 'Meta+z' : 'Control+z');
        await expect.poll(async () => (await page.evaluate(() => (window as any).FractalCanvas.getDoc().items.length))).toBe(0);
        await expect(exportBtn(page)).toBeDisabled();
        // 線だけの canvas（点の端の線）は押せる
        await setup(page, { version: 1, id: 'c', title: '線', items: [], edges: [{ id: 'l', fromPoint: { x: 0, y: 0 }, toPoint: { x: 200, y: 100 } }] });
        await expect(exportBtn(page)).toBeEnabled();
    });

    test('CEW-AC-1: 読み取り専用（新しい版の canvas）でも「書き出し」は押せて、全体（見えているレイヤーだけ）を書き出せる（編集のボタンは押せないまま）', async ({ page }) => {
        await setup(page, { ...board(), version: 99 });
        await expect(page.locator('.canvas-banner')).toBeVisible();
        await expect(page.locator('.canvas-toolbar [data-canvas-action="add-sticky"]')).toBeDisabled();
        await expect(exportBtn(page)).toBeEnabled();
        await page.evaluate(() => (window as any).__testApi.setExportReply({ fileName: '全体図.pdf' }));
        await chooseExport(page, 'export-save-pdf');
        const m = await nthExport(page, 1);
        expect(m.mode).toBe('pdf');
        expect(m.png, 'PDF は画像にしない — SVG だけ').toBeUndefined();
        const svg = await readSvg(page, m.svg);
        expect(svg.parts).toEqual(['item:f', 'item:a', 'item:b', 'item:in', 'edge:e1', 'edge:bend', 'edge:onl', 'item:lock']);
        // PDF の 1 ページ = 絵の大きさ（1 倍の SVG — 根の width / height は CSS px）
        expect([svg.width, svg.height, svg.viewBox]).toEqual(['692', '572', '24 24 692 572']);
        await expect(notice(page)).toHaveText('PDF を保存しました（全体図.pdf）。');
        // 画像としてコピーも（読み取り専用でもクリップボードへ）
        await clearClipboard(page);
        await chooseExport(page, 'export-copy-image');
        await expect(notice(page)).toHaveText('画像としてコピーしました。');
        expect(await clipboardPng(page)).toBeTruthy();
    });

    test('CEW-AC-1: キーで操作できる — ボタンで Enter / Space / ↓ で開き（最初の項目に focus）、↑↓ で動き（端で回る）、Esc で閉じてボタンへ戻り、Enter で決める。開くキー・メニューのキーは canvas に届かない（選んだ付箋を書き始めない・動かさない）', async ({ page }) => {
        await setup(page, board());
        await clearClipboard(page);
        await clickItem(page, 'a');
        const before = await page.evaluate(() => (window as any).FractalCanvas.getDoc().items.find((it: any) => it.id === 'a'));
        await page.evaluate(() => {
            const w = window as any;
            w.__outerKeys = [];
            document.addEventListener('keydown', (e) => { w.__outerKeys.push(e.key); });
        });
        const btn = exportBtn(page);
        const menu = exportMenu(page);
        const focusedId = () => page.evaluate(() => document.activeElement && document.activeElement.getAttribute('data-canvas-menu'));
        await btn.focus();
        await page.keyboard.press('Enter');
        await expect(menu).toBeVisible();
        await expect(menu.locator('[data-canvas-menu="export-copy-image"]')).toBeFocused();
        await expect(page.locator('.canvas-item[data-id="a"] [contenteditable="true"]'), 'Enter で付箋を書き始めない').toHaveCount(0);
        await page.keyboard.press('ArrowDown');
        expect(await focusedId()).toBe('export-save-image');
        await page.keyboard.press('ArrowDown');
        expect(await focusedId()).toBe('export-save-pdf');
        await page.keyboard.press('ArrowDown');
        expect(await focusedId()).toBe('export-copy-image');
        await page.keyboard.press('ArrowUp');
        expect(await focusedId()).toBe('export-save-pdf');
        await page.keyboard.press('Escape');
        await expect(menu).toHaveCount(0);
        await expect(btn).toBeFocused();
        await expect(btn).toHaveAttribute('aria-expanded', 'false');
        expect(await selection(page), 'Esc はメニューだけを閉じる（選んだものはそのまま）').toEqual({ items: ['a'], edges: [] });
        // Space・↓ でも開く（Space でパンにならない・離した Space で最初の項目を決めない・↓ で付箋を動かさない）
        await page.keyboard.down(' ');
        await expect(menu).toBeVisible();
        expect(await page.evaluate(() => document.querySelector('.canvas-root')!.classList.contains('canvas-root--space')), 'Space でパンにしない').toBe(false);
        await page.keyboard.up(' ');
        await page.waitForTimeout(100);
        await expect(menu).toBeVisible();
        await expect(menu.locator('[data-canvas-menu="export-copy-image"]')).toBeFocused();
        expect(await sent(page, 'exportCanvasImage')).toHaveLength(0);
        await page.keyboard.press('Escape');
        await expect(btn).toBeFocused();
        await page.keyboard.press('ArrowDown');
        await expect(menu).toBeVisible();
        await expect(menu.locator('[data-canvas-menu="export-copy-image"]')).toBeFocused();
        // Enter で決める（画像としてコピー — 全体）。決めた後の focus はボタン
        await page.keyboard.press('Enter');
        await expect(menu).toHaveCount(0);
        await expect(notice(page)).toHaveText('画像としてコピーしました。');
        await expect(btn).toBeFocused();
        const url = await clipboardPng(page);
        expect(url).toBeTruthy();
        const png = await readPng(page, url!, [[2, 2]]);
        expect([png.w, png.h], '選んだ a だけでなく全体（692 × 572 の 2 倍）').toEqual([692 * 2, 572 * 2]);
        // 付箋は動いていない・書き始めていない。開くキー・メニューのキーは外（document）へ流していない
        const after = await page.evaluate(() => (window as any).FractalCanvas.getDoc().items.find((it: any) => it.id === 'a'));
        expect([after.x, after.y, after.text]).toEqual([before.x, before.y, before.text]);
        expect(await page.evaluate(() => (window as any).__outerKeys)).toEqual([]);
    });

    // レビューの直し: 直しの前（閉じたら focus はいつもボタンへ）は、マウスで選んだ後の focus が 'export' で落ちる
    test('CEW-AC-1: マウスで開いたメニューを閉じた後（マウスで選んだ・Esc・ボタンの 2 度押し）の focus は root の受け口（選んだ付箋に打つ最初のキーが IME を通る — 右クリックのメニューと同じ）。キーで開いたときだけボタンへ戻る', async ({ page }) => {
        await setup(page, board());
        await clickItem(page, 'a');
        await expect.poll(() => focusAt(page), '付箋を選ぶと受け口').toBe('receiver');
        // マウスで開いてマウスで選ぶ（画像として保存…）
        await page.evaluate(() => (window as any).__testApi.setExportReply({ fileName: '全体図.png' }));
        await chooseExport(page, 'export-save-image');
        await nthExport(page, 1);
        await expect.poll(() => focusAt(page)).toBe('receiver');
        expect(await selection(page)).toEqual({ items: ['a'], edges: [] });
        // マウスで開いて Esc
        await exportBtn(page).click();
        await expect(exportMenu(page)).toBeVisible();
        await page.keyboard.press('Escape');
        await expect(exportMenu(page)).toHaveCount(0);
        await expect.poll(() => focusAt(page)).toBe('receiver');
        // マウスで開いて、もう一度ボタンを押して閉じる
        await exportBtn(page).click();
        await expect(exportMenu(page)).toBeVisible();
        await exportBtn(page).click();
        await expect(exportMenu(page)).toHaveCount(0);
        await expect(exportBtn(page)).toHaveAttribute('aria-expanded', 'false');
        await expect.poll(() => focusAt(page)).toBe('receiver');
        // キーで開いて Enter で選ぶ: ボタンへ（キーボードで続けて開ける・ツールバーを回れる）
        await exportBtn(page).focus();
        await page.keyboard.press('Enter');
        await expect(exportMenu(page)).toBeVisible();
        await page.keyboard.press('ArrowDown');
        await page.keyboard.press('Enter');
        await nthExport(page, 2);
        await expect.poll(() => focusAt(page)).toBe('export');
    });

    test('CEW-AC-2: 画像としてコピーで全体の PNG（2 倍・白い地）がクリップボードへ（選んだ所の画像のコピーと同じ道 — まず webview のクリップボード、写せなければ host の画像のクリップボードの口）。画像として保存は PNG と SVG を host の保存の画面へ（既定の名前は題）', async ({ page }) => {
        await setup(page, board());
        await clearClipboard(page);
        await chooseExport(page, 'export-copy-image');
        await expect(notice(page)).toHaveText('画像としてコピーしました。');
        const url = await clipboardPng(page);
        expect(url).toBeTruthy();
        const png = await readPng(page, url!, [[1, 1], [692 * 2 - 2, 572 * 2 - 2]]);
        expect([png.w, png.h]).toEqual([692 * 2, 572 * 2]);
        expect(isWhite(png.px[0]) && isWhite(png.px[1])).toBe(true);
        expect(await sent(page, 'exportCanvasImage'), 'webview のクリップボードで写せたら host には送らない').toHaveLength(0);
        // webview のクリップボードが断った（窓に focus が無い など）: PNG だけを host の口へ
        await page.evaluate(() => { (navigator.clipboard as any).write = () => Promise.reject(new DOMException('Document is not focused.', 'NotAllowedError')); });
        await chooseExport(page, 'export-copy-image');
        const c = await nthExport(page, 1);
        expect(c.mode).toBe('copy');
        expect(c.png).toMatch(/^data:image\/png;base64,iVBORw0KGgo/);
        expect(c.svg).toBeUndefined();
        await expect(notice(page)).toHaveText('画像としてコピーしました。');
        // 保存: PNG と SVG（1 倍）を保存の画面へ。名前は題
        await page.evaluate(() => (window as any).__testApi.setExportReply({ fileName: '全体図.svg' }));
        await chooseExport(page, 'export-save-image');
        const s = await nthExport(page, 2);
        expect([s.mode, s.name]).toEqual(['save', '全体図']);
        expect(s.png).toMatch(/^data:image\/png;base64,/);
        expect((await readSvg(page, s.svg)).viewBox).toBe('24 24 692 572');
        await expect(notice(page)).toHaveText('画像を保存しました（全体図.svg）。');
        // 題が無ければ名前は空（host がファイル名・canvas にする — 選んだ所の画像の保存と同じ）
        await setup(page, { ...board(), title: '' });
        await chooseExport(page, 'export-save-image');
        expect((await nthExport(page, 1)).name).toBe('');
    });

    test('CEW-AC-2: 3000 個の item でも全体を書き出せる（長い辺が 8192px を超えるので、選んだ所の画像と同じ決まりで倍率を下げて知らせる — 止まらない）', async ({ page }) => {
        test.setTimeout(120000);
        const items: any[] = [];
        for (let i = 0; i < 3000; i++) {
            const col = i % 60, row = Math.floor(i / 60);
            items.push({ id: 'n' + i, type: i % 3 === 0 ? 'shape' : 'sticky', shape: 'rect', x: col * 150, y: row * 150, w: 120, h: 90, text: '項目 ' + i });
        }
        const edges = Array.from({ length: 500 }, (_, i) => ({ id: 'e' + i, from: 'n' + i, to: 'n' + (i + 1) }));
        await setup(page, { version: 1, id: 'big', title: '大きい図', items, edges });
        await expect(page.locator('.canvas-item')).toHaveCount(3000);
        await clearClipboard(page);
        const t0 = Date.now();
        await chooseExport(page, 'export-copy-image');
        // 範囲 = 60 列 × 50 行（59 × 150 + 120 = 8970 × 49 × 150 + 90 = 7440）+ 32 → 9002 × 7472。2 倍では 18004px — 長い辺を 8192px に
        // （8192 / 9002 = 0.91 倍 — 選んだ所の画像と同じ決まり）
        await expect(notice(page)).toHaveText('画像としてコピーしました。 キャンバスが大きいので 0.91 倍に縮めて書き出しました（長い辺は 8192px まで）。', { timeout: 90000 });
        const ms = Date.now() - t0;
        const url = await clipboardPng(page);
        const png = await readPng(page, url!, [[1, 1]]);
        expect(png.w).toBe(8192);
        expect(png.h).toBe(Math.round(7472 * 8192 / 9002));
        // 保存の SVG には 3000 個の item と 500 本の線が全部入る（1 倍）
        await chooseExport(page, 'export-save-image');
        const s = await nthExport(page, 1);
        const counts = await page.evaluate((text) => {
            const d = new DOMParser().parseFromString(text, 'image/svg+xml');
            return [d.querySelectorAll('svg > g[data-item-id]').length, d.querySelectorAll('svg > g[data-edge-id]').length, d.documentElement.getAttribute('viewBox')];
        }, s.svg);
        expect(counts).toEqual([3000, 500, '-16 -16 9002 7472']);
        console.log(`[CEW-AC-2] 3000 items + 500 edges: copy took ${ms} ms`);
    });

    test('CEW-AC-2: とても大きい（横に長い）キャンバスの PDF は、1 ページの長い辺を 200 インチ（19200px）までに縮めて送り（SVG のまま — viewBox は 1 倍の絵の全体）、保存した後に縮めたことを知らせる（止まらない）', async ({ page }) => {
        await setup(page, {
            version: 1, id: 'w', title: '横長',
            items: [
                { id: 'l', type: 'sticky', x: 0, y: 0, w: 100, h: 80, text: 'L' },
                { id: 'r', type: 'sticky', x: 30000, y: 0, w: 100, h: 80, text: 'R' },
            ],
            edges: [{ id: 'lr', from: 'l', to: 'r' }],
        });
        await page.evaluate(() => (window as any).__testApi.setExportReply({ fileName: '横長.pdf' }));
        await chooseExport(page, 'export-save-pdf');
        const m = await nthExport(page, 1);
        // 範囲 30100 + 32 = 30132 × 112 → 19200 / 30132 = 0.637… 倍のページ（19200 × 71）。中身は 1 倍の絵（viewBox）
        const svg = await readSvg(page, m.svg);
        expect([svg.width, svg.height, svg.viewBox]).toEqual(['19200', '71', '-16 -16 30132 112']);
        expect(svg.parts).toEqual(['item:l', 'item:r', 'edge:lr']);
        await expect(notice(page)).toHaveText('PDF を保存しました（横長.pdf）。 キャンバスが大きいので、PDF のページを 0.63 倍の大きさにしました（長い辺は 200 インチまで）。拡大しても粗くなりません。');
        // host が作れなかった・Chrome / Edge が無い・同じ名前のファイルがある: それぞれ知らせる
        for (const [r, text] of [
            [{ ok: false, error: 'browser' }, 'PDF として保存するには Google Chrome か Microsoft Edge が必要です。インストールするか、設定 "fractal.pdfBrowserPath" で実行ファイルを指定してください。'],
            [{ ok: false, error: 'pdf-failed' }, 'PDF を作れませんでした。'],
            [{ ok: false, error: 'write-failed' }, 'PDF を保存できませんでした。'],
            [{ ok: false, error: 'exists', fileName: '横長.pdf' }, '同じ名前のファイル（横長.pdf）がすでにあるため、保存しませんでした。別の名前で保存してください。'],
        ] as Array<[Record<string, unknown>, string]>) {
            await page.evaluate((x) => (window as any).__testApi.setExportReply(x), r);
            const n = (await sent(page, 'exportCanvasImage')).length;
            await chooseExport(page, 'export-save-pdf');
            await nthExport(page, n + 1);
            await expect(notice(page)).toHaveText(text);
        }
        // 保存の画面でやめた: 何も出さない
        await page.evaluate(() => (window as any).__testApi.setExportReply({ ok: false, error: 'cancelled' }));
        const n2 = (await sent(page, 'exportCanvasImage')).length;
        await chooseExport(page, 'export-save-pdf');
        await nthExport(page, n2 + 1);
        await expect(notice(page)).toBeHidden();
    });

    // レビューの直し: 直しの前（知らせはどれも 4 秒・pdf-timeout / busy の文言が無い）は、5 秒後に消えている・文言が「PDF を作れませんでした。」で落ちる
    test('CEW-AC-2: PDF が作れなかった知らせ（Chrome / Edge が無い — 設定の案内・時間切れ — 画像として保存を勧める・作れない）は 12 秒出す（読んで直す — ほかの知らせは 4 秒）。同じキャンバスの PDF をまだ作っているときは、そう知らせる', async ({ page }) => {
        await page.clock.install();
        await setup(page, board());
        const cases: Array<[Record<string, unknown>, string, boolean]> = [
            [{ ok: false, error: 'pdf-timeout' }, 'キャンバスが大きすぎて、時間内に PDF を作れませんでした。「画像として保存…」をお使いください。', true],
            [{ ok: false, error: 'browser' }, 'PDF として保存するには Google Chrome か Microsoft Edge が必要です。インストールするか、設定 "fractal.pdfBrowserPath" で実行ファイルを指定してください。', true],
            [{ ok: false, error: 'pdf-failed' }, 'PDF を作れませんでした。', true],
            [{ ok: false, error: 'busy' }, 'このキャンバスの PDF をまだ作っています。できあがってから、もう一度お試しください。', false],
            [{ ok: true, fileName: '全体図.pdf' }, 'PDF を保存しました（全体図.pdf）。', false],
        ];
        for (const [r, text, long] of cases) {
            await page.evaluate((x) => (window as any).__testApi.setExportReply(x), r);
            const n = (await sent(page, 'exportCanvasImage')).length;
            await chooseExport(page, 'export-save-pdf');
            await nthExport(page, n + 1);
            await expect(notice(page)).toHaveText(text);
            await page.clock.fastForward(5000);
            if (long) {
                await expect(notice(page), `${String(r.error)}: 5 秒後も出ている`).toBeVisible();
                await page.clock.fastForward(7500);
            }
            await expect(notice(page), `${String(r.error || 'ok')}: 消える`).toBeHidden();
        }
    });
});
