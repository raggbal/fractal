/**
 * canvas-float-panel.spec.ts — 選んだものの上に浮くパネル（spec 20261207-0011-canvas-round2 D14 / R2-AC-10）
 *
 * - 選ぶと、選んだものの上（上に余地が無ければ下）にパネルが出て、選んだものでできる操作だけが並ぶ:
 *   付箋 = 色・最前面 / 最背面・削除 / 図形 = 形（spec 20261207-1142-canvas-shapes-uml D6 で分類つきの全部の形の選択肢に）・色・最前面 / 最背面・削除 / テキスト・画像 = 最前面 / 最背面・削除 /
 *   フレーム = 名前・削除 / リンクカード = 開く・新しいタブで開く・削除 / ファイルのカード = 開く・削除 /
 *   線 = 始点・終点の矢印・反転・線の種類・太さ・色・ラベル・削除 / 混ざった複数 = 全部にできるものだけ
 * - 押すと効き（ヘッダーの toolbar・線のメニュー・ダブルクリックと同じ関数）、1 回の undo で戻る
 * - 動かす・大きさの変更・範囲選択・矢印を引く・文字を書く間と、つなぐ候補・リンクのポップアップ・右クリックのメニューの間は隠れる
 * - パン・ズームに付いていく。押しても focus は canvas のまま（続けて Delete・Cmd+Z・矢印が効く）。キーボードでも使える
 * - 選んだものの文字・名前は入れない（HTML にしない）
 *
 * ハーネス: test/build-standalone-canvas.js → test/html/standalone-canvas.html（本物の canvas.js / canvas-render.js / canvas-model.js・
 * 本物の ja の i18n の表）
 */
import { test, expect, Page } from '@playwright/test';

const MOD = process.platform === 'darwin' ? 'Meta' : 'Control';

async function setup(page: Page, data: unknown, linkStubs?: Record<string, unknown>) {
    await page.goto('/standalone-canvas.html');
    await page.waitForFunction(() => (window as any).__testApi?.ready);
    await page.evaluate(({ d, stubs }) => {
        const api = (window as any).__testApi;
        api.setLinkStubs(stubs || {});
        api.initCanvas(d);
    }, { d: data as any, stubs: linkStubs || null });
}

const saved = (page: Page) => page.evaluate(() => (window as any).__testApi.getSaved());
const doc = (page: Page) => page.evaluate(() => (window as any).FractalCanvas.getDoc());
const view = (page: Page) => page.evaluate(() => (window as any).FractalCanvas.getView());
const selection = (page: Page): Promise<{ items: string[]; edges: string[] }> => page.evaluate(() => (window as any).FractalCanvas.getSelection());
const order = async (page: Page): Promise<string[]> => (await doc(page)).items.map((i: any) => i.id);
const itemOf = async (page: Page, id: string) => (await doc(page)).items.find((i: any) => i.id === id) || null;
const edgeOf = async (page: Page, id: string) => (await doc(page)).edges.find((e: any) => e.id === id) || null;
const rootFocused = (page: Page) => page.evaluate(() => document.activeElement === document.querySelector('.canvas-root'));

const panel = (page: Page) => page.locator('.canvas-float-panel');
const opBtn = (page: Page, op: string) => panel(page).locator(`.canvas-float-btn[data-float-op="${op}"]`);
const pop = (page: Page) => page.locator('.canvas-float-pop');
const panelOps = (page: Page): Promise<string[]> => panel(page).locator('.canvas-float-btn').evaluateAll((bs) => bs.map((b) => b.getAttribute('data-float-op') || ''));
const panelLabels = (page: Page): Promise<string[]> => panel(page).locator('.canvas-float-btn').evaluateAll((bs) => bs.map((b) => b.getAttribute('aria-label') || ''));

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
async function screenOf(page: Page, p: { x: number; y: number }) {
    const vp = (await page.locator('.canvas-viewport').boundingBox())!;
    const v = await view(page);
    return { x: vp.x + v.x + p.x * v.scale, y: vp.y + v.y + p.y * v.scale };
}

async function clickItem(page: Page, id: string, shift = false) {
    await page.locator(`.canvas-item[data-id="${id}"]`).click({ modifiers: shift ? ['Shift'] : [] });
}
/** フレームは名前の所で選ぶ（枠の中は下の item へ通す） */
async function clickFrame(page: Page, id: string, shift = false) {
    await page.locator(`.canvas-item[data-id="${id}"] .canvas-frame-label`).click({ modifiers: shift ? ['Shift'] : [] });
}
/** 矢印の線の真ん中（正典 CanvasRender.edgeMidpoint）をクリックする */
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

/**
 * パネルが item（1 つだけ選んでいる）の side（上 / 下）に、真ん中をそろえて出ている。1 つの item を選んでいるので上下の青丸（枠から
 * 16px 外・半径 7px）を隠さない 30px の間（画面の px — 倍率に関わらず）
 */
async function expectPlaced(page: Page, id: string, side: 'above' | 'below') {
    await expect(panel(page)).toBeVisible();
    await expect(panel(page)).toHaveAttribute('data-side', side);
    const ib = (await page.locator(`.canvas-item[data-id="${id}"]`).boundingBox())!;
    const pb = (await panel(page).boundingBox())!;
    const gap = side === 'above' ? ib.y - (pb.y + pb.height) : pb.y - (ib.y + ib.height);
    expect(gap).toBeGreaterThan(28.5);
    expect(gap).toBeLessThan(31.5);
    expect(Math.abs(pb.x + pb.width / 2 - (ib.x + ib.width / 2))).toBeLessThan(1.5);
    const hb = (await page.locator(`.canvas-connect-handle--${side === 'above' ? 'top' : 'bottom'}`).boundingBox())!;
    if (side === 'above') { expect(pb.y + pb.height).toBeLessThan(hb.y); } else { expect(pb.y).toBeGreaterThan(hb.y + hb.height); }
}

/** 1 行目: 付箋・図形・テキスト・画像・知らない種類 / 2 行目: フレーム・リンクカード・ファイルのカード。線は s→p・p→t */
const board = () => ({
    version: 2, id: 'c', title: '',
    items: [
        { id: 's', type: 'sticky', x: 60, y: 140, w: 160, h: 120, text: 'S', color: 'yellow' },
        { id: 'p', type: 'shape', x: 320, y: 140, w: 160, h: 100, shape: 'rect', color: 'blue', text: '' },
        { id: 't', type: 'text', x: 580, y: 150, w: 200, h: 40, text: 'T' },
        { id: 'i', type: 'image', x: 860, y: 140, w: 120, h: 90, src: 'images/none.png' },
        { id: 'u', type: 'hologram', x: 1060, y: 140, w: 140, h: 90 },
        { id: 'f', type: 'frame', x: 60, y: 440, w: 280, h: 180, text: 'F' },
        { id: 'l', type: 'link', x: 420, y: 440, w: 260, h: 104, link: 'fractal://note/notes/md/m1' },
        { id: 'd', type: 'file', x: 760, y: 460, w: 240, h: 64, src: 'files/a.pdf', name: 'a.pdf', size: 1200 },
    ],
    edges: [{ id: 'e1', from: 's', to: 'p' }, { id: 'e2', from: 'p', to: 't' }],
});
const ORDER = ['s', 'p', 't', 'i', 'u', 'f', 'l', 'd'];
// 'edge-route'（線の形 — 直線・折れ線・曲線）は spec 20261207-1140-canvas-lines D6 で足した（切り替えは canvas-lines.spec.ts の LN-AC-5）
// 'more'（「…」— 画像としてコピー・画像として保存…）は spec 20261208-1211-canvas-selection-image D1 で足した（どの種類にも。読み取り専用では出さない —
// 中身は canvas-selection-image.spec.ts の CSI-AC-2）
// 'edge-bend'（形 — 自動 / 手動）は spec 20261211-1925-canvas-line-bend-points D2 で足した（切り替えは canvas-line-bend-points.spec.ts の CBP-AC-2）
const EDGE_OPS = ['edge-start-arrow', 'edge-end-arrow', 'edge-reverse', 'edge-route', 'edge-bend', 'edge-style', 'edge-width', 'edge-color', 'edge-label', 'delete', 'more'];
// 重なり順（最前面へ・1 つ前へ・1 つ後ろへ・最背面へ）。1 つ前へ / 1 つ後ろへは spec 20261212-1730-canvas-zorder-step-frame-fill D3 で足し、リンクカード・
// ファイルのカードにも出すようにした（D3 — 中身は canvas-zorder.spec.ts の CZF-AC-2）。フレームには出さない（2026-12-13 の改め 2 — フレームの上下はいつも
// 自動。前の期待: フレームにも出す・付箋 + フレームにも出す — D2）
const Z_OPS = ['front', 'forward', 'backward', 'back'];
const Z_LABELS = ['最前面へ', '1 つ前へ', '1 つ後ろへ', '最背面へ'];
// 揃え 6 つ（左揃え・左右中央揃え・右揃え・上揃え・上下中央揃え・下揃え）は揃えるまとまりが 2 つから出る（2026-12-15 — 揃える・等間隔。等間隔は 3 つから・
// 中身は test/specs/canvas-align.spec.ts の ALN-7 / ALN-8。前の期待: 2 つを選んでも出さない）
const ALIGN_OPS = ['align-left', 'align-hcenter', 'align-right', 'align-top', 'align-vcenter', 'align-bottom'];

test.describe('浮くパネル（round2 D14）', () => {
    test('R2-AC-10: 選ぶと選んだものの上に浮くパネルが出て、付箋・図形・テキスト・画像・フレーム・リンクカード・ファイルのカード・線・混ざった複数でそれぞれできる操作だけが並ぶ（名前は aria-label と tooltip）', async ({ page }) => {
        await setup(page, board());
        const p = panel(page);
        await expect(p).toBeHidden();   // 何も選んでいない
        await expect(p).toHaveAttribute('role', 'toolbar');
        await expect(p).toHaveAttribute('aria-label', '選んだものの操作');
        const cases: Array<[string, () => Promise<void>, string[]]> = [
            ['付箋', () => clickItem(page, 's'), ['color', ...Z_OPS, 'delete', 'more']],
            // 図形の「形」は 1 つのボタン（押すと分類つきで全部の形 — spec 20261207-1142-canvas-shapes-uml D6）
            ['図形', () => clickItem(page, 'p'), ['shape', 'color', ...Z_OPS, 'delete', 'more']],
            ['テキスト', () => clickItem(page, 't'), [...Z_OPS, 'delete', 'more']],
            ['画像', () => clickItem(page, 'i'), [...Z_OPS, 'delete', 'more']],
            ['この版が知らない種類（round2 D2: 重なり順と削除だけ）', () => clickItem(page, 'u'), [...Z_OPS, 'delete', 'more']],
            // spec 20261211-1911-canvas-frame-style-icon-frame D2: フレームの角・色・線の種類（アイコンを外すは角のアイコンのあるフレームだけ）
            ['フレーム', () => clickFrame(page, 'f'), ['frame-corner', 'frame-color', 'frame-line', 'rename', 'delete', 'more']],
            ['リンクカード', () => clickItem(page, 'l'), ['open', 'open-tab', ...Z_OPS, 'delete', 'more']],
            // spec 20261211-0047-canvas-sidepanel-open D1: ファイルのカードにも「新しいタブで開く」（サイドパネルは Notes だけ — このハーネスは VS Code 単体の口）
            ['ファイルのカード', () => clickItem(page, 'd'), ['open', 'open-tab', ...Z_OPS, 'delete', 'more']],
            ['線', () => clickEdge(page, 'e1'), EDGE_OPS],
            ['線 2 本（ラベルは 1 本のときだけ）', async () => { await clickEdge(page, 'e1'); await clickEdge(page, 'e2', true); }, EDGE_OPS.filter((o) => o !== 'edge-label')],
            ['付箋 + 図形', async () => { await clickItem(page, 's'); await clickItem(page, 'p', true); }, ['color', ...ALIGN_OPS, ...Z_OPS, 'delete', 'more']],
            ['付箋 + テキスト', async () => { await clickItem(page, 's'); await clickItem(page, 't', true); }, [...ALIGN_OPS, ...Z_OPS, 'delete', 'more']],
            ['テキスト + 画像', async () => { await clickItem(page, 't'); await clickItem(page, 'i', true); }, [...ALIGN_OPS, ...Z_OPS, 'delete', 'more']],
            ['付箋 + フレーム', async () => { await clickItem(page, 's'); await clickFrame(page, 'f', true); }, [...ALIGN_OPS, 'delete', 'more']],
            ['リンクカード 2 枚分（リンクカード + ファイルのカード — 開くは 1 つのときだけ）', async () => { await clickItem(page, 'l'); await clickItem(page, 'd', true); }, [...ALIGN_OPS, ...Z_OPS, 'delete', 'more']],
            ['付箋 + 線', async () => { await clickItem(page, 's'); await clickEdge(page, 'e1', true); }, ['delete', 'more']],
        ];
        for (const [name, select, ops] of cases) {
            await page.keyboard.press('Escape');
            await expect(p, name).toBeHidden();
            await select();
            await expect(p, name).toBeVisible();
            expect(await panelOps(page), name).toEqual(ops);
            // どのボタンも名前（aria-label）と tooltip（title）を持つ（同じ i18n の文字）
            const named = await p.locator('.canvas-float-btn').evaluateAll((bs) => bs.map((b) => [b.getAttribute('aria-label'), b.getAttribute('title'), b.tagName]));
            for (const [aria, title, tag] of named) {
                expect(aria, name).toBeTruthy();
                expect(title, name).toBe(aria);
                expect(tag, name).toBe('BUTTON');
            }
        }
        // 名前（本物の ja の表）・群の区切り・押した状態・押せるか（ヘッダーの toolbar と同じ判定）
        await page.keyboard.press('Escape');
        await clickItem(page, 's');
        expect(await panelLabels(page)).toEqual(['色', ...Z_LABELS, '削除', 'ほかの操作']);
        await expect(p.locator('.canvas-float-sep')).toHaveCount(3);
        await expect(opBtn(page, 'back')).toBeDisabled();   // もう一番奥
        await expect(opBtn(page, 'front')).toBeEnabled();
        await expect(opBtn(page, 'color')).toHaveAttribute('aria-haspopup', 'true');
        await expect(opBtn(page, 'color')).toHaveAttribute('aria-expanded', 'false');
        await clickItem(page, 'p');
        expect(await panelLabels(page)).toEqual(['形', '色', ...Z_LABELS, '削除', 'ほかの操作']);
        // 「形」は選択肢のボタン（今の形の見本 — 四角）
        await expect(opBtn(page, 'shape')).toHaveAttribute('aria-haspopup', 'true');
        await expect(opBtn(page, 'shape').locator('svg')).toHaveAttribute('data-shape', 'rect');
        await clickFrame(page, 'f');
        expect(await panelLabels(page)).toEqual(['角', '色', '線の種類', '名前を変える', '削除', 'ほかの操作']);   // spec 20261211-1911 D2・重なり順は無い（20261212-1730 改め 2）
        await clickItem(page, 'l');
        expect(await panelLabels(page)).toEqual(['開く', '新しいタブで開く', ...Z_LABELS, '削除', 'ほかの操作']);
        await clickItem(page, 'd');
        expect(await panelLabels(page)).toEqual(['開く', '新しいタブで開く', ...Z_LABELS, '削除', 'ほかの操作']);
        await clickEdge(page, 'e1');
        // 「形（自動 / 手動）」は spec 20261211-1925-canvas-line-bend-points D2
        expect(await panelLabels(page)).toEqual(['始点の矢印', '終点の矢印', '矢印の向きを反対にする', '線の形', '形（自動 / 手動）', '線の種類', '太さ', '色', 'ラベルを編集', '削除', 'ほかの操作']);
        // 始点・終点の矢じりは形の選択肢のボタン（今の形の見本 — 始点なし・終点に矢印。spec 20261207-1142-canvas-shapes-uml D5）
        await expect(opBtn(page, 'edge-start-arrow')).toHaveAttribute('aria-haspopup', 'true');
        await expect(opBtn(page, 'edge-start-arrow').locator('svg')).toHaveAttribute('data-head', 'none');
        await expect(opBtn(page, 'edge-end-arrow').locator('svg')).toHaveAttribute('data-head', 'arrow');
        await expect(p.locator('.canvas-float-sep')).toHaveCount(4);

        // 読み取り専用（この版より新しい version）: 中身を変えない操作（開く）だけ。ほかは出さない
        await setup(page, { ...board(), version: 99 });
        await clickItem(page, 'l');
        await expect(p).toBeVisible();
        expect(await panelOps(page)).toEqual(['open', 'open-tab']);
        await clickItem(page, 'd');
        expect(await panelOps(page)).toEqual(['open', 'open-tab']);
        await clickItem(page, 's');
        await expect(p).toBeHidden();
    });

    test('R2-AC-10: パネルの操作はヘッダーの toolbar と同じに効き、1 回の undo で戻る — 付箋の色・複数の色・図形の形・最前面 / 最背面・削除', async ({ page }) => {
        await setup(page, board());
        // 付箋の色: 色のボタンで選択肢（パレット 20 色・今の色が押した状態）→ 青。ボタンの丸も今の色に
        await clickItem(page, 's');
        await opBtn(page, 'color').click();
        await expect(pop(page)).toBeVisible();
        await expect(opBtn(page, 'color')).toHaveAttribute('aria-expanded', 'true');
        await expect(pop(page)).toHaveAttribute('aria-label', '色');
        await expect(pop(page).locator('.canvas-float-option')).toHaveCount(20);
        await expect(pop(page).locator('[data-float-value="yellow"]')).toHaveAttribute('aria-pressed', 'true');
        await pop(page).locator('[data-float-value="blue"]').click();
        await expect(pop(page)).toBeHidden();
        await expect.poll(async () => (await saved(page))?.items?.find((i: any) => i.id === 's')?.color).toBe('blue');
        const sameColor = await opBtn(page, 'color').locator('.canvas-float-dot').evaluate((n) => {
            const probe = document.createElement('i');
            probe.style.color = (window as any).CanvasRender.colorHex('blue');
            document.body.appendChild(probe);
            const want = getComputedStyle(probe).color;
            probe.remove();
            return getComputedStyle(n).backgroundColor === want;
        });
        expect(sameColor).toBe(true);
        await page.keyboard.press(`${MOD}+z`);
        await expect.poll(async () => (await itemOf(page, 's')).color).toBe('yellow');

        // 付箋 + 図形の色: 全部が同じ色ではない（今の色は一部だけ — mixed）→ 緑で両方。1 回の undo で両方戻る
        await clickItem(page, 's');
        await clickItem(page, 'p', true);
        await opBtn(page, 'color').click();
        await expect(pop(page).locator('[aria-pressed="true"]')).toHaveCount(0);
        await expect(pop(page).locator('[data-float-value="yellow"]')).toHaveAttribute('aria-pressed', 'mixed');
        await pop(page).locator('[data-float-value="green"]').click();
        await expect.poll(async () => [(await itemOf(page, 's')).color, (await itemOf(page, 'p')).color]).toEqual(['green', 'green']);
        await page.keyboard.press(`${MOD}+z`);
        await expect.poll(async () => [(await itemOf(page, 's')).color, (await itemOf(page, 'p')).color]).toEqual(['yellow', 'blue']);

        // 図形の形: 「形」の選択肢（分類つきで全部 — spec 20261207-1142-canvas-shapes-uml D6）で四角（押した状態）→ ひし形。押した状態・
        // ボタンの見本も変わる。1 回の undo で四角へ
        // （選んでいる複数の 1 つを押しても複数のまま — 今までの canvas の動き。いったん外してから図形だけを選ぶ）
        await page.keyboard.press('Escape');
        await clickItem(page, 'p');
        await opBtn(page, 'shape').click();
        await expect(pop(page).locator('[data-float-value="rect"]')).toHaveAttribute('aria-pressed', 'true');
        await pop(page).locator('[data-float-value="diamond"]').click();
        await expect.poll(async () => (await saved(page))?.items?.find((i: any) => i.id === 'p')?.shape).toBe('diamond');
        await expect(page.locator('.canvas-item[data-id="p"]')).toHaveAttribute('data-shape', 'diamond');
        await expect(opBtn(page, 'shape').locator('svg')).toHaveAttribute('data-shape', 'diamond');
        await opBtn(page, 'shape').click();
        await expect(pop(page).locator('[data-float-value="diamond"]')).toHaveAttribute('aria-pressed', 'true');
        await expect(pop(page).locator('[data-float-value="rect"]')).toHaveAttribute('aria-pressed', 'false');
        await page.keyboard.press('Escape');
        await page.keyboard.press(`${MOD}+z`);
        await expect.poll(async () => (await itemOf(page, 'p')).shape).toBe('rect');
        await expect(opBtn(page, 'shape').locator('svg')).toHaveAttribute('data-shape', 'rect');

        // 最前面 / 最背面（もう一番手前 / 奥なら押せない）。1 回ずつ戻る
        await clickItem(page, 's');
        await opBtn(page, 'front').click();
        await expect.poll(() => order(page)).toEqual(['p', 't', 'i', 'u', 'f', 'l', 'd', 's']);
        await expect(opBtn(page, 'front')).toBeDisabled();
        await opBtn(page, 'back').click();
        await expect.poll(() => order(page)).toEqual(ORDER);
        await expect(opBtn(page, 'back')).toBeDisabled();
        await page.keyboard.press(`${MOD}+z`);
        await expect.poll(() => order(page)).toEqual(['p', 't', 'i', 'u', 'f', 'l', 'd', 's']);
        await page.keyboard.press(`${MOD}+z`);
        await expect.poll(() => order(page)).toEqual(ORDER);

        // 削除: 指していた線も消え、選んでいたものが無くなるとパネルも消える。1 回の undo で両方戻る
        await clickItem(page, 't');
        await opBtn(page, 'delete').click();
        await expect.poll(() => order(page)).toEqual(ORDER.filter((id) => id !== 't'));
        expect((await doc(page)).edges.map((e: any) => e.id)).toEqual(['e1']);
        await expect(panel(page)).toBeHidden();
        await page.keyboard.press(`${MOD}+z`);
        await expect.poll(() => order(page)).toEqual(ORDER);
        expect((await doc(page)).edges.map((e: any) => e.id)).toEqual(['e1', 'e2']);
        await expect.poll(async () => (await saved(page))?.items?.length).toBe(8);
    });

    test('R2-AC-10: 線のパネル — 始点・終点の矢印・向きの反転・線の種類・太さ・色・ラベル・削除が効き（線のメニューと同じ）、1 回ずつの undo で戻る', async ({ page }) => {
        await setup(page, board());
        const e1 = () => edgeOf(page, 'e1');
        await clickEdge(page, 'e1');
        // 始点・終点の矢じりは形の選択肢（spec 20261207-1142-canvas-shapes-uml D5 — 矢じりの形は canvas-shapes.spec.ts の SH-AC-4）
        await opBtn(page, 'edge-start-arrow').click();
        await pop(page).locator('[data-float-value="arrow"]').click();
        await expect.poll(async () => (await e1()).fromEnd).toBe('arrow');
        await expect(opBtn(page, 'edge-start-arrow').locator('svg')).toHaveAttribute('data-head', 'arrow');
        await opBtn(page, 'edge-end-arrow').click();
        await pop(page).locator('[data-float-value="none"]').click();
        await expect.poll(async () => (await e1()).toEnd).toBe('none');
        await expect(opBtn(page, 'edge-end-arrow').locator('svg')).toHaveAttribute('data-head', 'none');
        await opBtn(page, 'edge-reverse').click();
        await expect.poll(async () => { const e = await e1(); return [e.from, e.to]; }).toEqual(['p', 's']);
        // 線の種類: 実線・破線・点線（今の値が押した状態）→ 点線
        await opBtn(page, 'edge-style').click();
        await expect(pop(page)).toBeVisible();
        expect(await pop(page).locator('.canvas-float-option').evaluateAll((bs) => bs.map((b) => b.getAttribute('aria-label')))).toEqual(['実線', '破線', '点線']);
        await expect(pop(page).locator('[data-float-value="solid"]')).toHaveAttribute('aria-pressed', 'true');
        await pop(page).locator('[data-float-value="dotted"]').click();
        await expect.poll(async () => (await e1()).style).toBe('dotted');
        // 太さ: 細い・ふつう・太い → 太い
        await opBtn(page, 'edge-width').click();
        expect(await pop(page).locator('.canvas-float-option').evaluateAll((bs) => bs.map((b) => b.getAttribute('aria-label')))).toEqual(['細い', 'ふつう', '太い']);
        await expect(pop(page).locator('[data-float-value="normal"]')).toHaveAttribute('aria-pressed', 'true');
        await pop(page).locator('[data-float-value="thick"]').click();
        await expect.poll(async () => (await e1()).width).toBe('thick');
        // 色: 既定の色 + パレット 20 色（今は既定の色）→ 赤
        await opBtn(page, 'edge-color').click();
        await expect(pop(page).locator('.canvas-float-option')).toHaveCount(21);
        await expect(pop(page).locator('[data-float-value=""]')).toHaveAttribute('aria-label', '既定の色');
        await expect(pop(page).locator('[data-float-value=""]')).toHaveAttribute('aria-pressed', 'true');
        await pop(page).locator('[data-float-value="red"]').click();
        await expect.poll(async () => (await e1()).color).toBe('red');
        // 既定でない線の種類・太さを使ったので version 2（正典 updateEdge — round2 D2）
        await expect.poll(async () => (await saved(page))?.edges?.find((e: any) => e.id === 'e1')).toMatchObject({ style: 'dotted', width: 'thick', color: 'red' });
        // ラベル: 線のラベルの編集欄（ダブルクリック・線のメニューと同じ）。書いている間はパネルを隠す
        await opBtn(page, 'edge-label').click();
        await expect(page.locator('.canvas-edge-editor')).toBeFocused();
        await expect(panel(page)).toBeHidden();
        await page.keyboard.type('next');
        await page.keyboard.press('Enter');
        await expect.poll(async () => (await e1()).label).toBe('next');
        await expect(panel(page)).toBeVisible();
        // 1 回ずつ戻る: ラベル → 色 → 太さ → 種類 → 反転 → 終点 → 始点
        const back: Array<(e: any) => boolean> = [
            (e) => e.label === undefined, (e) => e.color === undefined, (e) => e.width === undefined, (e) => e.style === undefined,
            (e) => e.from === 's' && e.to === 'p', (e) => e.toEnd === undefined, (e) => e.fromEnd === undefined,
        ];
        for (const ok of back) {
            await page.keyboard.press(`${MOD}+z`);
            await expect.poll(async () => ok(await e1())).toBe(true);
        }
        // 削除: 線だけ消える（item は残る）。1 回の undo で戻る
        await clickEdge(page, 'e1');
        await opBtn(page, 'delete').click();
        await expect.poll(() => e1()).toBeNull();
        expect(await order(page)).toEqual(ORDER);
        await expect(panel(page)).toBeHidden();
        await page.keyboard.press(`${MOD}+z`);
        await expect.poll(async () => (await e1()) !== null).toBe(true);
    });

    test('R2-AC-10: フレームの「名前を変える」は名前の編集（ダブルクリックと同じ）、リンクカードの「開く」「新しいタブで開く」・ファイルのカードの「開く」は host に頼む（ダブルクリック・Cmd+クリックと同じ — 中身は変えない）', async ({ page }) => {
        await setup(page, board());
        await clickFrame(page, 'f');
        await opBtn(page, 'rename').click();
        await expect(page.locator('.canvas-item[data-id="f"].canvas-item--editing .canvas-frame-label')).toBeFocused();
        await expect(panel(page)).toBeHidden();
        await page.keyboard.type('2');
        await page.keyboard.press('Escape');
        await expect.poll(async () => (await saved(page))?.items?.find((i: any) => i.id === 'f')?.text).toBe('F2');
        await expect(panel(page)).toBeVisible();
        expect(await rootFocused(page)).toBe(true);
        await page.keyboard.press(`${MOD}+z`);
        await expect.poll(async () => (await saved(page))?.items?.find((i: any) => i.id === 'f')?.text).toBe('F');

        const savesBefore = await page.evaluate(() => (window as any).__testApi.saves.length);
        await clickItem(page, 'l');
        await opBtn(page, 'open').click();
        await opBtn(page, 'open-tab').click();
        await clickItem(page, 'd');
        await opBtn(page, 'open').click();
        const sent = await page.evaluate(() => (window as any).__testApi.messages.filter((m: any) => ['openLink', 'openCanvasLinkInNewTab', 'openCanvasFile'].includes(m.type)));
        expect(sent).toEqual([
            { type: 'openLink', href: 'fractal://note/notes/md/m1' },
            { type: 'openCanvasLinkInNewTab', href: 'fractal://note/notes/md/m1' },
            { type: 'openCanvasFile', src: 'files/a.pdf' },
        ]);
        await page.waitForTimeout(400);
        expect(await page.evaluate(() => (window as any).__testApi.saves.length)).toBe(savesBefore);
    });

    test('R2-AC-10: 動かす・大きさの変更・範囲選択・矢印を引く・文字を書く間と、つなぐ候補・リンクのポップアップ・右クリックのメニューが出ている間はパネルを隠し、終わると戻る', async ({ page }) => {
        await setup(page, board());
        const p = panel(page);
        await clickItem(page, 's');
        await expect(p).toBeVisible();
        // 動かす: 押しただけでは隠さない・動かし始めたら隠す・離すと動いた先の上に戻る
        const sb = (await page.locator('.canvas-item[data-id="s"]').boundingBox())!;
        await page.mouse.move(sb.x + 40, sb.y + 60);
        await page.mouse.down();
        await expect(p).toBeVisible();
        await page.mouse.move(sb.x + 80, sb.y + 80, { steps: 4 });
        await expect(p).toBeHidden();
        await page.mouse.move(sb.x + 140, sb.y + 100, { steps: 4 });
        await expect(p).toBeHidden();
        await page.mouse.up();
        await expect.poll(async () => (await itemOf(page, 's')).x).toBe(160);
        await expectPlaced(page, 's', 'above');
        await page.keyboard.press(`${MOD}+z`);
        await expect.poll(async () => (await itemOf(page, 's')).x).toBe(60);

        // 大きさの変更（右下の四隅）: 押したら隠し、離すと戻る
        await clickItem(page, 's');
        const se = (await page.locator('.canvas-resize-handle--se').boundingBox())!;
        await page.mouse.move(se.x + se.width / 2, se.y + se.height / 2);
        await page.mouse.down();
        await expect(p).toBeHidden();
        await page.mouse.move(se.x + 40, se.y + 30, { steps: 4 });
        await expect(p).toBeHidden();
        await page.mouse.up();
        await expectPlaced(page, 's', 'above');
        await page.keyboard.press(`${MOD}+z`);
        await expect.poll(async () => (await itemOf(page, 's')).w).toBe(160);

        // 範囲選択: 動かしている間は隠し、離すと選んだもの（付箋 + 図形）のパネル。右下から左上へ引く（spec 20261212-1730-canvas-zorder-step-frame-fill
        // D3 で付箋のパネルに 1 つ前へ / 1 つ後ろへが入って幅が広がり、付箋の左上の何も無い所 (20, 100) にパネルが掛かる — 範囲は同じ箱）
        const from = await screenOf(page, { x: 500, y: 290 });
        const to = await screenOf(page, { x: 20, y: 100 });
        await page.mouse.move(from.x, from.y);
        await page.mouse.down();
        await page.mouse.move(to.x, to.y, { steps: 6 });
        await expect(p).toBeHidden();
        await page.mouse.up();
        await expect(p).toBeVisible();
        expect((await selection(page)).items.sort()).toEqual(['p', 's']);
        expect(await panelOps(page)).toEqual(['color', ...ALIGN_OPS, ...Z_OPS, 'delete', 'more']);

        // 矢印を引く（下の青丸から何も無い所へ）: 押しただけでは隠さない・引いている間は隠す・候補が出ている間も隠す・Esc で戻る
        await page.keyboard.press('Escape');   // 範囲選択の複数を外して付箋だけを選ぶ（青丸は 1 つを選んだときだけ）
        await clickItem(page, 's');
        const bh = (await page.locator('.canvas-connect-handle--bottom').boundingBox())!;
        await page.mouse.move(bh.x + bh.width / 2, bh.y + bh.height / 2);
        await page.mouse.down();
        await expect(p).toBeVisible();
        const empty = await screenOf(page, { x: 140, y: 350 });
        await page.mouse.move(empty.x, empty.y, { steps: 6 });
        await expect(p).toBeHidden();
        await page.mouse.up();
        await expect(page.locator('.canvas-connect-menu')).toBeVisible();
        await expect(p).toBeHidden();
        await page.keyboard.press('Escape');
        await expect(page.locator('.canvas-connect-menu')).toHaveCount(0);
        await expectPlaced(page, 's', 'above');

        // 青丸のクリックの候補（round2 D13）が出ている間も隠す
        const rh = (await page.locator('.canvas-connect-handle--right').boundingBox())!;
        await page.mouse.click(rh.x + rh.width / 2, rh.y + rh.height / 2);
        await expect(page.locator('.canvas-connect-menu')).toBeVisible();
        await expect(p).toBeHidden();
        await page.keyboard.press('Escape');
        await expect(p).toBeVisible();

        // 右クリックのメニュー・「リンクを置く」のポップアップが出ている間も隠す（閉じると選んだもののパネルが戻る）
        const spot = await screenOf(page, { x: 600, y: 330 });
        await page.mouse.click(spot.x, spot.y, { button: 'right' });
        const ctx = page.locator('.canvas-context-menu');
        await expect(ctx).toBeVisible();
        await expect(p).toBeHidden();
        await ctx.locator('[data-canvas-menu="place-link"]').click();
        await expect(page.locator('.canvas-link-picker')).toBeVisible();
        await expect(p).toBeHidden();
        await page.keyboard.press('Escape');
        await expect(page.locator('.canvas-link-picker')).toHaveCount(0);
        await expectPlaced(page, 's', 'above');

        // 文字を書く間（Enter — round2 D7）も隠し、書き終えると戻る
        await page.keyboard.press('Enter');
        await expect(page.locator('.canvas-item--editing')).toHaveCount(1);
        await expect(p).toBeHidden();
        await page.keyboard.press('Escape');
        await expectPlaced(page, 's', 'above');
    });

    test('R2-AC-10: パネルはパン・ズームに付いていき（選んだものの真ん中の上）、上に余地が無ければ下に出す。選んだものが画面の外なら出さない。パネルの上のホイールも canvas に効く', async ({ page }) => {
        await setup(page, board());
        await clickItem(page, 'l');
        await expectPlaced(page, 'l', 'above');
        const vp = (await page.locator('.canvas-viewport').boundingBox())!;
        // 2 本指のスクロール（ホイール）でパン
        await page.mouse.move(vp.x + 1000, vp.y + 330);
        await page.mouse.wheel(30, 60);
        await expect.poll(async () => { const v = await view(page); return [v.x, v.y]; }).toEqual([-30, -60]);
        await expectPlaced(page, 'l', 'above');
        // Cmd+ホイールでズーム（カーソルの下の点を固定）— 青丸との間は画面の px のまま
        await page.keyboard.down(MOD);
        await page.mouse.wheel(0, -150);
        await page.keyboard.up(MOD);
        await expect.poll(async () => (await view(page)).scale).toBeGreaterThan(1.2);
        await expectPlaced(page, 'l', 'above');
        // パネルの上のホイールも canvas をパンする（パネルは付いていく）
        const pb = (await panel(page).boundingBox())!;
        const before = await view(page);
        await page.mouse.move(pb.x + pb.width / 2, pb.y + pb.height / 2);
        await page.mouse.wheel(0, 40);
        await expect.poll(async () => (await view(page)).y).toBe(before.y - 40);
        await expectPlaced(page, 'l', 'above');
        // Space+ドラッグのパンでも隠さずに付いていく
        await page.evaluate(() => (window as any).FractalCanvas.setView({ x: 0, y: 0, scale: 1 }));
        await expectPlaced(page, 'l', 'above');
        await page.keyboard.down(' ');
        await page.mouse.move(vp.x + 1000, vp.y + 330);
        await page.mouse.down();
        await page.mouse.move(vp.x + 900, vp.y + 370, { steps: 4 });
        await expect(panel(page)).toBeVisible();
        await expect.poll(async () => { const v = await view(page); return [v.x, v.y]; }).toEqual([-100, 40]);
        await expectPlaced(page, 'l', 'above');
        await page.mouse.up();
        await page.keyboard.up(' ');
        // 上に余地が無い（リンクカードの上の端が viewport の上から 20px）: 下に出す
        await page.evaluate(() => (window as any).FractalCanvas.setView({ x: 0, y: -420, scale: 1 }));
        await expectPlaced(page, 'l', 'below');
        // 画面の外: 出さない。戻すとまた出る
        await page.evaluate(() => (window as any).FractalCanvas.setView({ x: -2000, y: 0, scale: 1 }));
        await expect(panel(page)).toBeHidden();
        await page.evaluate(() => (window as any).FractalCanvas.setView({ x: 0, y: 0, scale: 1 }));
        await expectPlaced(page, 'l', 'above');
        // 線（青丸の無い選択）は線の外接矩形の上に 10px あけて
        await clickEdge(page, 'e1');
        const pe = (await panel(page).boundingBox())!;
        const geo = await page.evaluate(() => { const w = window as any; return w.CanvasRender.edgeGeometries(w.FractalCanvas.getDoc()).e1; });
        const top = await screenOf(page, { x: 0, y: Math.min(geo.y1, geo.y2, geo.my) });
        expect(top.y - (pe.y + pe.height)).toBeGreaterThan(8.5);
        expect(top.y - (pe.y + pe.height)).toBeLessThan(11.5);
    });

    test('R2-AC-10: パネルを押しても focus は canvas のまま（続けて矢印・Cmd+Z・Delete が効く）。キーボードでもヘッダーの toolbar から Tab で入り、←→ で動いて Enter で押し、↓ で選択肢を開いて選び、Esc で canvas に戻る（どのキーも外へ流さない）', async ({ page }) => {
        await setup(page, board());
        await recordWindowKeys(page);
        await clickItem(page, 's');
        // マウス: 押しても focus は root のまま
        await opBtn(page, 'front').click();
        await expect.poll(() => order(page)).toEqual(['p', 't', 'i', 'u', 'f', 'l', 'd', 's']);
        expect(await rootFocused(page)).toBe(true);
        // 続けて矢印（10px）・Cmd+Z が canvas に効く
        await page.keyboard.press('ArrowRight');
        await expect.poll(async () => (await itemOf(page, 's')).x).toBe(70);
        await page.keyboard.press(`${MOD}+z`);
        await page.keyboard.press(`${MOD}+z`);
        await expect.poll(() => order(page)).toEqual(ORDER);
        expect((await itemOf(page, 's')).x).toBe(60);
        // 色の選択肢（マウス）: focus は root のまま。Esc は選択肢だけを閉じる（選んだものは外さない）。続けて Delete で消える
        await opBtn(page, 'color').click();
        await expect(pop(page)).toBeVisible();
        expect(await rootFocused(page)).toBe(true);
        await page.keyboard.press('Escape');
        await expect(pop(page)).toBeHidden();
        expect((await selection(page)).items).toEqual(['s']);
        await expect(panel(page)).toBeVisible();
        await page.keyboard.press('Delete');
        await expect.poll(() => order(page)).toEqual(ORDER.filter((id) => id !== 's'));
        await page.keyboard.press(`${MOD}+z`);
        await expect.poll(() => order(page)).toEqual(ORDER);
        expect(await winKeys(page)).toEqual([]);

        // キーボード: ヘッダーの toolbar の最後のボタンから Tab でパネルに入る（Tab の止まる所は 1 つ — 最初のボタン）。最後のボタンは「書き出し」
        // （spec 20261213-2155-canvas-export-whole D1 — 全体を表示の右に足した）
        await clickItem(page, 's');
        await page.locator('[data-canvas-action="export"]').focus();
        await recordWindowKeys(page);
        await page.keyboard.press('Tab');
        await expect(opBtn(page, 'color')).toBeFocused();
        expect(await panel(page).locator('.canvas-float-btn[tabindex="0"]').count()).toBe(1);
        await page.keyboard.press('ArrowRight');
        await expect(opBtn(page, 'front')).toBeFocused();
        // 選択肢の無いボタンの ↓ は何もしない（選んだものを動かさない）
        await page.keyboard.press('ArrowDown');
        expect((await itemOf(page, 's')).y).toBe(140);
        // Enter で最前面へ。押したボタンが押せなくなった（もう一番手前）ので、隣の押せるボタン（最背面へ）へ
        await page.keyboard.press('Enter');
        await expect.poll(() => order(page)).toEqual(['p', 't', 'i', 'u', 'f', 'l', 'd', 's']);
        await expect(opBtn(page, 'back')).toBeFocused();
        // ← で色（押せない「最前面へ」は飛ばす）→ ↓ で選択肢を開き今の色（黄）に focus → → で次の色 → Enter で選ぶ。focus は色のボタンへ
        await page.keyboard.press('ArrowLeft');
        await expect(opBtn(page, 'color')).toBeFocused();
        await page.keyboard.press('ArrowDown');
        await expect(pop(page)).toBeVisible();
        await expect(pop(page).locator('[data-float-value="yellow"]')).toBeFocused();
        await page.keyboard.press('ArrowRight');
        await expect(pop(page).locator('[data-float-value="lime"]')).toBeFocused();
        await page.keyboard.press('Enter');
        await expect.poll(async () => (await itemOf(page, 's')).color).toBe('lime');
        await expect(pop(page)).toBeHidden();
        await expect(opBtn(page, 'color')).toBeFocused();
        // Enter でも選択肢が開き、Esc は選択肢だけを閉じて色のボタンへ
        await page.keyboard.press('Enter');
        await expect(pop(page)).toBeVisible();
        await page.keyboard.press('Escape');
        await expect(pop(page)).toBeHidden();
        await expect(opBtn(page, 'color')).toBeFocused();
        // Esc で canvas（root）へ戻る。選んだものはそのまま、続けて canvas のキー（Cmd+Z）が効く
        await page.keyboard.press('Escape');
        expect(await rootFocused(page)).toBe(true);
        expect((await selection(page)).items).toEqual(['s']);
        await page.keyboard.press(`${MOD}+z`);
        await page.keyboard.press(`${MOD}+z`);
        await expect.poll(async () => [(await itemOf(page, 's')).color, (await order(page)).join(',')]).toEqual(['yellow', ORDER.join(',')]);
        // パネルが処理したキーは外へ流さない（ヘッダーの toolbar から入る Tab は今までどおり — canvas が処理しないキー）
        expect((await winKeys(page)).filter((k) => k !== 'Tab')).toEqual([]);
    });

    test('R2-AC-10: パネルには選んだものの文字・名前を入れない（HTML にしない）— ボタンは icon と i18n の名前だけ', async ({ page }) => {
        const evil = '<img src=x onerror="window.__xss=1"><b>太字</b>';
        await setup(page, {
            version: 1, id: 'c', title: '',
            items: [
                { id: 'f', type: 'frame', x: 60, y: 160, w: 300, h: 200, text: evil },
                { id: 's', type: 'sticky', x: 480, y: 160, w: 160, h: 120, text: evil },
                { id: 'l', type: 'link', x: 760, y: 160, w: 260, h: 104, link: 'fractal://note/notes/md/x' },
            ],
            edges: [{ id: 'e', from: 's', to: 'l', label: evil }],
        }, { 'fractal://note/notes/md/x': { title: evil, excerpt: evil, kind: 'md' } });
        await expect(page.locator('.canvas-item[data-id="l"] .canvas-link-title')).toHaveText(evil);
        const selects: Array<() => Promise<void>> = [() => clickFrame(page, 'f'), () => clickItem(page, 's'), () => clickItem(page, 'l'), () => clickEdge(page, 'e')];
        for (const select of selects) {
            await select();
            await expect(panel(page)).toBeVisible();
            expect(await panel(page).evaluate((n) => n.querySelectorAll('img, b').length)).toBe(0);
            expect(await panel(page).evaluate((n) => n.textContent)).toBe('');
            for (const name of await panelLabels(page)) { expect(name).not.toMatch(/[<>]|太字/); }
        }
        await opBtn(page, 'edge-color').click();
        expect(await pop(page).evaluate((n) => n.querySelectorAll('img, b').length)).toBe(0);
        expect(await page.evaluate(() => (window as any).__xss)).toBeUndefined();
    });
});
