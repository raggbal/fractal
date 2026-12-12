/**
 * canvas-layers.spec.ts — キャンバスのレイヤー（spec 20261207-1141-canvas-layers D2〜D6 / LY-AC-2・LY-AC-3）
 *
 * - LY-AC-2: 右の一覧で足す・名前を変える・並べ替え・消すができ、上ほど手前に描かれる。新しく置くものは選んでいるレイヤーへ入り
 *   （非表示・ロックにしたレイヤーは置き方で戻さない — わざわざ選んだときだけ戻して知らせる）、右クリック・浮くパネルで移せる（両端の
 *   付いた線も一緒に・もうそのレイヤーにあるものは動かさない・フレームは一番奥）。一覧の中の何もしないキーは外へ通す
 * - LY-AC-3: 非表示のレイヤーのものは見えず選べない（範囲選択・Cmd+A・Tab・Option+矢印・つなぐ先も）。ロックのレイヤーのものは見えるが
 *   選べず動かず線もつながらない（ロックの item が上に描かれている所では、下のものにも作る・書く・つなぐをしない）。検索から開くと
 *   非表示のレイヤーが表示に戻る（読み取り専用ではこの画面の中だけ）。ミニマップも見えているものだけ。item を消しても非表示・ロックの
 *   線は点の端にして残し、写すときは入れない。1 枚でも非表示・ロックなら一覧を開いて始める
 * モデルの決まり（layers・layer・知らない id・消す・並べ替え・version 2）は test/unit/canvas-model.spec.ts の LY-AC-1、rc.9 との互換は
 * test/unit/canvas-compat-rc9.spec.ts の LY-AC-4。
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
const layerState = (page: Page): Promise<{ active: string; open: boolean }> => page.evaluate(() => (window as any).FractalCanvas.getLayerState());
const itemOf = async (page: Page, id: string) => (await doc(page)).items.find((i: any) => i.id === id) || null;
const edgeOf = async (page: Page, id: string) => (await doc(page)).edges.find((e: any) => e.id === id) || null;
const itemEl = (page: Page, id: string) => page.locator(`.canvas-item[data-id="${id}"]`);
const panel = (page: Page) => page.locator('.canvas-layers');
const rows = (page: Page) => panel(page).locator('.canvas-layer-row');
const rowNames = (page: Page): Promise<string[]> => rows(page).locator('.canvas-layer-name').allTextContents();
const row = (page: Page, name: string) => rows(page).filter({ has: page.locator('.canvas-layer-name', { hasText: new RegExp(`^${name}$`) }) });
const rowBtn = (page: Page, name: string, action: string) => row(page, name).locator(`[data-layer-action="${action}"]`);
const layersToggle = (page: Page) => page.locator('[data-canvas-action="layers"]');
const floatPanel = (page: Page) => page.locator('.canvas-float-panel');
const floatOp = (page: Page, op: string) => floatPanel(page).locator(`.canvas-float-btn[data-float-op="${op}"]`);
const floatPop = (page: Page) => page.locator('.canvas-float-pop');
const ctxMenu = (page: Page) => page.locator('.canvas-context-menu');
const rootFocused = (page: Page) => page.evaluate(() => document.activeElement === document.querySelector('.canvas-root'));
/** 保存した layers の名前（奥から手前） */
const savedLayerNames = async (page: Page) => ((await saved(page))?.layers || []).map((l: any) => l.name);
/** 保存した中身の、名前のレイヤーの id */
const savedLayerId = async (page: Page, name: string) => ((await saved(page))?.layers || []).find((l: any) => l.name === name)?.id;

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
    const v = await page.evaluate(() => (window as any).FractalCanvas.getView());
    return { x: vp.x + v.x + p.x * v.scale, y: vp.y + v.y + p.y * v.scale };
}

/** world の from から to へマウスでドラッグする */
async function dragWorld(page: Page, from: P, to: P) {
    const a = await screenOf(page, from), b = await screenOf(page, to);
    await page.mouse.move(a.x, a.y);
    await page.mouse.down();
    await page.mouse.move(b.x, b.y, { steps: 6 });
    await page.mouse.up();
}

async function clickWorld(page: Page, p: P, opts: { button?: 'left' | 'right'; clickCount?: number } = {}) {
    const s = await screenOf(page, p);
    await page.mouse.click(s.x, s.y, { button: opts.button || 'left', clickCount: opts.clickCount || 1 });
}

/** 画面の点で一番上に描かれている item の id（重なり順・非表示・ロック — 当たる item） */
const topItemAt = (page: Page, p: P) => screenOf(page, p).then((s) => page.evaluate(({ x, y }) => {
    const n = document.elementFromPoint(x, y);
    const it = n && (n as Element).closest ? (n as Element).closest('.canvas-item') : null;
    return it ? it.getAttribute('data-id') : null;
}, s));

/** 線の真ん中（正典 CanvasRender.edgeMidpoint） */
const edgeMid = (page: Page, id: string) => page.evaluate((eid) => {
    const w = window as any;
    const d = w.FractalCanvas.getDoc();
    return w.CanvasRender.edgeMidpoint(d, d.edges.find((e: any) => e.id === eid));
}, id);

/** 名前の行の名前のボタンを、名前の行 target の上（above）/ 下へドラッグする（並べ替え） */
async function dragRowTo(page: Page, name: string, target: string, where: 'above' | 'below') {
    const a = (await row(page, name).locator('.canvas-layer-name').boundingBox())!;
    const t = (await row(page, target).boundingBox())!;
    await page.mouse.move(a.x + a.width / 2, a.y + a.height / 2);
    await page.mouse.down();
    await page.mouse.move(a.x + a.width / 2, where === 'above' ? t.y + 3 : t.y + t.height - 3, { steps: 8 });
    await expect(panel(page).locator('.canvas-layers-drop')).toBeVisible();
    await page.mouse.up();
}

const shape = (id: string, x: number, y: number, w = 160, h = 100) => ({ id, type: 'shape', x, y, w, h, text: id.toUpperCase(), color: 'blue', shape: 'rect' });
const sticky = (id: string, x: number, y: number, text = '') => ({ id, type: 'sticky', x, y, w: 160, h: 120, text, color: 'yellow' });
const lay = (id: string, name: string, extra: Record<string, unknown> = {}) => ({ id, name, visible: true, locked: false, ...extra });
const canvasOf = (items: any[], edges: any[] = [], layers?: any[]) => ({ version: layers ? 2 : 1, id: 'c', title: '', items, edges, ...(layers ? { layers } : {}) });

test.describe('canvas のレイヤー（spec 20261207-1141-canvas-layers）', () => {
    test('LY-AC-2: 右の一覧を開け閉めでき、足す（今選んでいるレイヤーのすぐ手前に「レイヤー n」）・名前を変える（ダブルクリック — Enter で決める・Esc でやめる・IME の変換中の Enter では決めない）・並べ替え（ドラッグ・Alt+↑↓ — 上ほど手前）・消す（1 枚だけなら消せない）ができ、どれも 1 回の undo', async ({ page }) => {
        await setup(page, canvasOf([shape('a', 100, 100), shape('b', 180, 140)]));
        // レイヤーを使っていない canvas は一覧を閉じて始める。開くと暗黙の既定のレイヤー 1 枚（消せない）
        await expect(panel(page)).toBeHidden();
        await expect(layersToggle(page)).toHaveAttribute('aria-pressed', 'false');
        await expect(layersToggle(page)).toHaveAttribute('aria-label', 'レイヤー');
        await layersToggle(page).click();
        await expect(panel(page)).toBeVisible();
        await expect(layersToggle(page)).toHaveAttribute('aria-pressed', 'true');
        expect(await rowNames(page)).toEqual(['レイヤー 1']);
        await expect(rowBtn(page, 'レイヤー 1', 'delete')).toBeDisabled();
        await expect(rowBtn(page, 'レイヤー 1', 'select')).toHaveAttribute('aria-current', 'true');
        await expect(rowBtn(page, 'レイヤー 1', 'visible')).toHaveAttribute('aria-label', '非表示');
        await expect(rowBtn(page, 'レイヤー 1', 'lock')).toHaveAttribute('aria-label', 'ロック');
        expect(await saved(page)).toBeNull();   // 開いただけではファイルを変えない

        // 足す: 今選んでいるレイヤーのすぐ手前に「レイヤー 2」— それを選ぶ。レイヤーを使った canvas は version 2
        await panel(page).locator('[data-layer-action="add"]').click();
        expect(await rowNames(page)).toEqual(['レイヤー 2', 'レイヤー 1']);
        await expect(rowBtn(page, 'レイヤー 2', 'select')).toHaveAttribute('aria-current', 'true');
        await expect(rowBtn(page, 'レイヤー 1', 'select')).not.toHaveAttribute('aria-current', 'true');
        await expect.poll(() => savedLayerNames(page)).toEqual(['レイヤー 1', 'レイヤー 2']);
        let s = await saved(page);
        expect(s.version).toBe(2);
        expect(s.layers.map((l: any) => [l.visible, l.locked])).toEqual([[true, false], [true, false]]);
        expect(s.items.map((it: any) => it.layer)).toEqual([undefined, undefined]);   // 今までのものは一番奥（既定のレイヤー）のまま
        // 押しても focus は一覧へ移らない（押す前の所 — ここではツールバーの「レイヤー」— のまま。浮くパネルと同じ）
        expect(await page.evaluate(() => !!document.activeElement && !document.activeElement.closest('.canvas-layers') && !!document.activeElement.closest('.canvas-root'))).toBe(true);
        // 1 回の undo で足す前（layers の無い今までの形）に戻る・redo で戻す
        await page.keyboard.press(`${MOD}+z`);
        await expect.poll(async () => (await saved(page))?.layers).toBeUndefined();
        expect((await saved(page)).version).toBe(1);
        expect(await rowNames(page)).toEqual(['レイヤー 1']);
        await page.keyboard.press(`${MOD}+Shift+z`);
        await expect.poll(() => savedLayerNames(page)).toEqual(['レイヤー 1', 'レイヤー 2']);
        expect(await rowNames(page)).toEqual(['レイヤー 2', 'レイヤー 1']);

        // 名前を変える: ダブルクリックでその場の入力欄。IME の変換中の Enter では決めない。Enter で決め、focus はその行の名前へ
        await rowBtn(page, 'レイヤー 2', 'select').dblclick();
        const input = panel(page).locator('.canvas-layer-name-input');
        await expect(input).toBeFocused();
        await expect(input).toHaveValue('レイヤー 2');
        await page.keyboard.press(`${MOD}+a`);
        await page.keyboard.type('前面');
        await input.evaluate((n) => n.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', isComposing: true, keyCode: 229, bubbles: true, cancelable: true } as any)));
        await expect(input).toBeFocused();
        expect(await savedLayerNames(page)).toEqual(['レイヤー 1', 'レイヤー 2']);
        await page.keyboard.press('Enter');
        await expect(input).toHaveCount(0);
        await expect.poll(() => savedLayerNames(page)).toEqual(['レイヤー 1', '前面']);
        await expect(rowBtn(page, '前面', 'select')).toBeFocused();
        // Esc はやめる（名前は変わらない）。空の名前も変えない
        await rowBtn(page, '前面', 'select').dblclick();
        await page.keyboard.press(`${MOD}+a`);
        await page.keyboard.type('やめる');
        await page.keyboard.press('Escape');
        await expect(input).toHaveCount(0);
        await rowBtn(page, '前面', 'select').dblclick();
        await page.keyboard.press(`${MOD}+a`);
        await page.keyboard.press('Backspace');
        await page.keyboard.press('Enter');
        expect(await rowNames(page)).toEqual(['前面', 'レイヤー 1']);
        expect(await savedLayerNames(page)).toEqual(['レイヤー 1', '前面']);

        // 並べ替え（ドラッグ）: 「レイヤー 1」を「前面」の上へ → 一番手前。中身（a・b）はレイヤーと一緒に動く（一番奥でなくなったので id を持つ）
        const id1 = await savedLayerId(page, 'レイヤー 1');
        await dragRowTo(page, 'レイヤー 1', '前面', 'above');
        expect(await rowNames(page)).toEqual(['レイヤー 1', '前面']);
        await expect.poll(() => savedLayerNames(page)).toEqual(['前面', 'レイヤー 1']);
        s = await saved(page);
        expect(s.items.map((it: any) => [it.id, it.layer])).toEqual([['a', id1], ['b', id1]]);
        await expect(panel(page).locator('.canvas-layers-drop')).toBeHidden();
        // 押して離しただけ（動かさない）は並べ替えずに選ぶ
        await rowBtn(page, '前面', 'select').click();
        await expect(rowBtn(page, '前面', 'select')).toHaveAttribute('aria-current', 'true');
        expect(await savedLayerNames(page)).toEqual(['前面', 'レイヤー 1']);
        await page.keyboard.press(`${MOD}+z`);   // 並べ替えも 1 回の undo
        await expect.poll(() => savedLayerNames(page)).toEqual(['レイヤー 1', '前面']);
        expect((await saved(page)).items.map((it: any) => it.layer)).toEqual([undefined, undefined]);

        // キーボード: 一覧の名前で Alt+↑ = 1 つ手前へ（focus は動かしたレイヤーのまま）。一覧が処理したキーは外へ流さない
        await recordWindowKeys(page);
        await rowBtn(page, 'レイヤー 1', 'select').focus();
        await page.keyboard.press('Alt+ArrowUp');
        expect(await rowNames(page)).toEqual(['レイヤー 1', '前面']);
        await expect(rowBtn(page, 'レイヤー 1', 'select')).toBeFocused();
        await page.keyboard.press('Alt+ArrowDown');
        expect(await rowNames(page)).toEqual(['前面', 'レイヤー 1']);
        // ↑↓ = 隣の行、F2 = 名前を変える（Esc でやめて同じ行の名前へ）、Esc = canvas へ
        await page.keyboard.press('ArrowUp');
        await expect(rowBtn(page, '前面', 'select')).toBeFocused();
        await page.keyboard.press('F2');
        await expect(input).toBeFocused();
        await page.keyboard.press('Escape');
        await expect(rowBtn(page, '前面', 'select')).toBeFocused();
        expect(await winKeys(page)).toEqual([]);
        await page.keyboard.press('Escape');
        expect(await rootFocused(page)).toBe(true);

        // 消す: 「前面」を消すと中身は 1 つ奥（レイヤー 1）へ。最後の 1 枚は消せない。どちらも 1 回の undo
        await rowBtn(page, '前面', 'delete').click();
        expect(await rowNames(page)).toEqual(['レイヤー 1']);
        await expect.poll(() => savedLayerNames(page)).toEqual(['レイヤー 1']);
        await expect(rowBtn(page, 'レイヤー 1', 'delete')).toBeDisabled();
        await expect(rowBtn(page, 'レイヤー 1', 'select')).toHaveAttribute('aria-current', 'true');   // 消したレイヤーを選んでいた → 中身の行き先
        await page.keyboard.press(`${MOD}+z`);
        await expect.poll(() => savedLayerNames(page)).toEqual(['レイヤー 1', '前面']);

        // 閉じる（一覧の ×）: 閉じてもレイヤーはそのまま。レイヤーが 2 枚からの canvas は一覧を開いて始める
        await panel(page).locator('[data-layer-action="close"]').click();
        await expect(panel(page)).toBeHidden();
        await expect(layersToggle(page)).toHaveAttribute('aria-pressed', 'false');
        const text = JSON.stringify(await saved(page));
        await setup(page, JSON.parse(text));
        await expect(panel(page)).toBeVisible();
        expect(await rowNames(page)).toEqual(['前面', 'レイヤー 1']);
    });

    test('LY-AC-2: 上のレイヤーほど手前に描かれ（item も線も — 線は自分のレイヤーの item の上・手前のレイヤーの item の下）、最前面へ・最背面へはレイヤーの中で効く', async ({ page }) => {
        await setup(page, canvasOf([
            { ...shape('a', 100, 100), layer: 'L2' }, shape('b', 180, 140),           // 並びは a → b でも、a（前面）が b（背景）の上
            shape('p', 0, 300, 120, 100), shape('q', 600, 300, 120, 100),              // 背景の線 pq の真ん中を前面の cover が隠す
            { ...shape('cover', 300, 320, 120, 60), layer: 'L2' },
            { ...shape('m', 0, 500, 120, 100), layer: 'L2' }, { ...shape('n', 600, 500, 120, 100), layer: 'L2' },   // 前面の線 mn は背景の under の上
            shape('under', 300, 520, 120, 60), { ...shape('over', 460, 520, 80, 60), layer: 'L2' },   // over = 前面の線 mn の下の前面の item
        ], [{ id: 'pq', from: 'p', to: 'q' }, { id: 'mn', from: 'm', to: 'n', layer: 'L2' }], [lay('L1', '背景'), lay('L2', '前面')]));
        await expect(panel(page)).toBeVisible();   // レイヤーが 2 枚からの canvas は一覧を開いて始める
        expect(await rowNames(page)).toEqual(['前面', '背景']);
        expect(await topItemAt(page, { x: 220, y: 170 })).toBe('a');
        const z = (id: string) => itemEl(page, id).evaluate((n) => Number((n as HTMLElement).style.zIndex));
        expect(await z('a')).toBeGreaterThan(await z('b'));
        // 背景の線は前面の item の下: 線 pq の真ん中（cover の上）を押すと cover（線は選ばない）
        await clickWorld(page, { x: 360, y: 350 });
        expect(await selection(page)).toEqual({ items: ['cover'], edges: [] });
        // 前面の線は背景の item の上: 線 mn の真ん中（under の上）を押すと線
        await clickWorld(page, { x: 360, y: 550 });
        expect(await selection(page)).toEqual({ items: [], edges: ['mn'] });
        // 同じレイヤーの中では線が item の上（今までどおり）: 前面の線 mn の、前面の over の上の所を押すと線
        await clickWorld(page, { x: 500, y: 550 });
        expect(await selection(page)).toEqual({ items: [], edges: ['mn'] });
        // 背景の線の、前面の item に隠れていない所は今までどおり押せる
        await clickWorld(page, { x: 200, y: 350 });
        expect(await selection(page)).toEqual({ items: [], edges: ['pq'] });

        // 最前面へ（背景の b）: 背景の中で一番手前 — 前面の a の下のまま。並び全体の最後でなくても「もう一番手前」（押せない）
        await itemEl(page, 'b').click({ position: { x: 150, y: 80 } });
        expect(await selection(page)).toEqual({ items: ['b'], edges: [] });
        await page.locator('[data-canvas-action="front"]').click();
        await expect.poll(async () => (await saved(page))?.items?.map((it: any) => it.id)).toEqual(['p', 'q', 'under', 'b', 'a', 'cover', 'm', 'n', 'over']);
        expect(await topItemAt(page, { x: 220, y: 170 })).toBe('a');
        await expect(page.locator('[data-canvas-action="front"]')).toBeDisabled();
        await page.locator('[data-canvas-action="back"]').click();
        await expect.poll(async () => (await saved(page))?.items?.map((it: any) => it.id)).toEqual(['b', 'p', 'q', 'under', 'a', 'cover', 'm', 'n', 'over']);
        expect(await topItemAt(page, { x: 220, y: 170 })).toBe('a');
        // 一覧の並びを変えると重なりも変わる（背景を上へ）
        await dragRowTo(page, '背景', '前面', 'above');
        expect(await rowNames(page)).toEqual(['背景', '前面']);
        await expect.poll(() => topItemAt(page, { x: 220, y: 170 })).toBe('b');
        await clickWorld(page, { x: 360, y: 350 });
        expect(await selection(page)).toEqual({ items: [], edges: ['pq'] });   // 背景の線が前面の cover の上になった
    });

    test('LY-AC-2: 新しく置くもの（ツールバー・ダブルクリック・貼り付け・青丸からつなぐ・線を引く）は今選んでいるレイヤーへ入る。今選んでいるレイヤーを非表示・ロックにすると行き先は表示でロックの無いいちばん手前へ移り、一覧で非表示・ロックのレイヤーをわざわざ選んで置いたときだけ表示・ロック解除に戻して知らせる', async ({ page }) => {
        await setup(page, canvasOf([shape('a', 100, 100), { ...shape('t', 500, 100), layer: 'L2' }], [], [lay('L1', '背景'), lay('L2', '前面')]));
        // 初めは表示でロックの無い一番手前のレイヤー
        expect((await layerState(page)).active).toBe('L2');
        await expect(rowBtn(page, '前面', 'select')).toHaveAttribute('aria-current', 'true');
        const layerOfNew = async (before: string[]) => {
            const d = await doc(page);
            return d.items.filter((it: any) => !before.includes(it.id)).map((it: any) => it.layer === undefined ? '-' : it.layer);
        };
        let ids = (await doc(page)).items.map((it: any) => it.id);
        // ツールバーの付箋 → 前面
        await page.locator('[data-canvas-action="add-sticky"]').click();
        await page.keyboard.press('Escape');
        expect(await layerOfNew(ids)).toEqual(['L2']);
        // 背景を選ぶ → 何も無い所のダブルクリックの付箋は背景（一番奥 — layer を書かない）
        await rowBtn(page, '背景', 'select').click();
        expect((await layerState(page)).active).toBe('L1');
        ids = (await doc(page)).items.map((it: any) => it.id);
        await clickWorld(page, { x: 400, y: 450 }, { clickCount: 2 });
        await page.keyboard.press('Escape');
        expect(await layerOfNew(ids)).toEqual(['-']);
        // 貼り付け: 前面の t を写して、背景を選んだまま貼ると背景へ
        await itemEl(page, 't').click();
        await page.keyboard.press(`${MOD}+c`);
        ids = (await doc(page)).items.map((it: any) => it.id);
        await page.keyboard.press(`${MOD}+v`);
        await expect.poll(() => layerOfNew(ids)).toEqual(['-']);
        // 青丸からつなぐ（何も無い所で離して候補の「付箋」）: 前面を選ぶと、付箋も線も前面へ
        await rowBtn(page, '前面', 'select').click();
        await itemEl(page, 'a').click();
        const before = await doc(page);
        const hb = (await page.locator('.canvas-connect-handle--right').boundingBox())!;
        await page.mouse.move(hb.x + hb.width / 2, hb.y + hb.height / 2);
        await page.mouse.down();
        const drop = await screenOf(page, { x: 420, y: 330 });
        await page.mouse.move(drop.x, drop.y, { steps: 6 });
        await page.mouse.up();
        await page.locator('.canvas-connect-menu [data-connect-kind="sticky"]').click();
        await page.keyboard.press('Escape');
        let d = await doc(page);
        const newItems = d.items.filter((it: any) => !before.items.some((o: any) => o.id === it.id));
        const newEdges = d.edges.filter((e: any) => !before.edges.some((o: any) => o.id === e.id));
        expect(newItems.map((it: any) => it.layer)).toEqual(['L2']);
        expect(newEdges.map((e: any) => [e.from, e.layer])).toEqual([['a', 'L2']]);
        // 線を引く（L）も前面へ
        await page.keyboard.press('l');
        await dragWorld(page, { x: 100, y: 600 }, { x: 400, y: 620 });
        await page.keyboard.press('l');
        d = await doc(page);
        expect(d.edges[d.edges.length - 1]).toMatchObject({ fromPoint: { x: 100, y: 600 }, toPoint: { x: 400, y: 620 }, layer: 'L2' });

        // 今選んでいるレイヤー（前面）を非表示・ロックにすると、新しく置くものの行き先は表示でロックの無いいちばん手前（背景）へ移る
        // （隠した・ロックしたレイヤーを、関係の無い置き方で表示・ロック解除に戻さない）
        await rowBtn(page, '前面', 'visible').click();
        await rowBtn(page, '前面', 'lock').click();
        await expect.poll(async () => (await saved(page))?.layers?.[1]).toMatchObject({ visible: false, locked: true });
        await expect(rowBtn(page, '背景', 'select')).toHaveAttribute('aria-current', 'true');
        expect((await layerState(page)).active).toBe('L1');
        ids = (await doc(page)).items.map((it: any) => it.id);
        await page.locator('[data-canvas-action="add-text"]').click();
        await page.keyboard.type('背景へ');
        await page.keyboard.press('Escape');
        expect(await layerOfNew(ids)).toEqual(['-']);
        await expect.poll(async () => (await saved(page))?.items?.length).toBe(ids.length + 1);
        expect((await saved(page)).layers[1]).toMatchObject({ visible: false, locked: true });
        await expect(page.locator('.canvas-notice')).toBeHidden();
        // 一覧で非表示・ロックのレイヤー（前面）をわざわざ選んで置く → 表示・ロック解除に戻して知らせる（置いたものが見えて選べる）
        await rowBtn(page, '前面', 'select').click();
        await expect(rowBtn(page, '前面', 'select')).toHaveAttribute('aria-current', 'true');
        ids = (await doc(page)).items.map((it: any) => it.id);
        await page.locator('[data-canvas-action="add-text"]').click();
        await page.keyboard.type('見える');
        await page.keyboard.press('Escape');
        expect(await layerOfNew(ids)).toEqual(['L2']);
        await expect.poll(async () => (await saved(page))?.layers?.[1]).toMatchObject({ id: 'L2', visible: true, locked: false });
        await expect(page.locator('.canvas-notice')).toHaveText('置いたものが見えるように、レイヤー「前面」を表示してロックを外しました');
        await expect(rowBtn(page, '前面', 'visible')).toHaveAttribute('aria-pressed', 'false');
        await expect(rowBtn(page, '前面', 'lock')).toHaveAttribute('aria-pressed', 'false');
        const added = (await doc(page)).items.find((it: any) => !ids.includes(it.id));
        expect(added.text).toBe('見える');
        await expect(itemEl(page, added.id)).toBeVisible();
        // その 1 回の undo で、置いたものと表示・ロックが一緒に戻る
        await page.keyboard.press(`${MOD}+z`);
        await page.keyboard.press(`${MOD}+z`);
        await expect.poll(async () => (await saved(page))?.layers?.[1]).toMatchObject({ visible: false, locked: true });
        expect((await doc(page)).items.find((it: any) => it.id === added.id)).toBeUndefined();
    });

    test('LY-AC-2: 今選んでいるレイヤーを非表示・ロックにした後は、どの置き方（ダブルクリック・貼り付け・青丸からつなぐ・線を引く・ツールバー）でもそのレイヤーを表示・ロック解除に戻さず、表示でロックの無いいちばん手前のレイヤーへ置く（undo で非表示に戻ったときも）。わざわざ選んだときだけ戻し、したことだけを知らせる（表示だけ・ロック解除だけ）', async ({ page }) => {
        await setup(page, canvasOf([shape('a', 100, 100), { ...shape('n', 500, 100), layer: 'L2', text: 'NOTE' }], [], [lay('L1', '背景'), lay('L2', 'メモ')]));
        expect((await layerState(page)).active).toBe('L2');
        const idsNow = async () => { const d = await doc(page); return { items: d.items.map((it: any) => it.id), edges: d.edges.map((e: any) => e.id) }; };
        const layersOfNew = async (before: { items: string[]; edges: string[] }) => {
            const d = await doc(page);
            const l = (o: any) => (o.layer === undefined ? '-' : o.layer);
            return { items: d.items.filter((it: any) => !before.items.includes(it.id)).map(l), edges: d.edges.filter((e: any) => !before.edges.includes(e.id)).map(l) };
        };
        const memo = async () => (await saved(page))?.layers?.[1];
        const notice = page.locator('.canvas-notice');
        // 一番手前のメモ（今選んでいるレイヤー）を隠して、背景で作業する
        await rowBtn(page, 'メモ', 'visible').click();
        await expect(itemEl(page, 'n')).toBeHidden();
        await expect(rowBtn(page, '背景', 'select')).toHaveAttribute('aria-current', 'true');
        // 何も無い所のダブルクリック → 背景。メモは隠したまま（n も見えないまま）
        let before = await idsNow();
        await clickWorld(page, { x: 300, y: 400 }, { clickCount: 2 });
        await page.keyboard.press('Escape');
        expect(await layersOfNew(before)).toEqual({ items: ['-'], edges: [] });
        await expect.poll(async () => (await memo())?.visible).toBe(false);
        await expect(itemEl(page, 'n')).toBeHidden();
        // 貼り付け → 背景
        await clickWorld(page, { x: 110, y: 110 });
        await page.keyboard.press(`${MOD}+c`);
        before = await idsNow();
        await page.keyboard.press(`${MOD}+v`);
        await expect.poll(async () => (await layersOfNew(before)).items).toEqual(['-']);
        // 見えている 2 つを青丸でつなぐ（a → ダブルクリックの付箋）→ 線は背景
        await clickWorld(page, { x: 110, y: 110 });
        before = await idsNow();
        const hb = (await page.locator('.canvas-connect-handle--right').boundingBox())!;
        await page.mouse.move(hb.x + hb.width / 2, hb.y + hb.height / 2);
        await page.mouse.down();
        const onSticky = await screenOf(page, { x: 300, y: 400 });
        await page.mouse.move(onSticky.x, onSticky.y, { steps: 6 });
        await page.mouse.up();
        expect(await layersOfNew(before)).toEqual({ items: [], edges: ['-'] });
        // 線を引く（L）→ 背景
        before = await idsNow();
        await page.keyboard.press('l');
        await dragWorld(page, { x: 600, y: 500 }, { x: 800, y: 560 });
        await page.keyboard.press('l');
        expect(await layersOfNew(before)).toEqual({ items: [], edges: ['-'] });
        // ツールバー → 背景
        before = await idsNow();
        await page.locator('[data-canvas-action="add-shape"]').first().click();
        expect(await layersOfNew(before)).toEqual({ items: ['-'], edges: [] });
        await expect.poll(async () => (await memo())?.visible).toBe(false);
        await expect(itemEl(page, 'n')).toBeHidden();
        await expect(notice).toBeHidden();

        // ロック: メモを表示に戻して選び、ロックする → 行き先は背景へ移り、置いてもロックは外れない
        await rowBtn(page, 'メモ', 'visible').click();
        await rowBtn(page, 'メモ', 'select').click();
        await expect(rowBtn(page, 'メモ', 'select')).toHaveAttribute('aria-current', 'true');
        await rowBtn(page, 'メモ', 'lock').click();
        await expect(rowBtn(page, '背景', 'select')).toHaveAttribute('aria-current', 'true');
        before = await idsNow();
        await page.locator('[data-canvas-action="add-shape"]').first().click();
        expect(await layersOfNew(before)).toEqual({ items: ['-'], edges: [] });
        await expect.poll(async () => await memo()).toMatchObject({ visible: true, locked: true });

        // わざわざ選んだロックだけのメモに置く → ロックだけを外して、そう知らせる（表示はそのまま）
        await rowBtn(page, 'メモ', 'select').click();
        before = await idsNow();
        await page.locator('[data-canvas-action="add-shape"]').first().click();
        expect(await layersOfNew(before)).toEqual({ items: ['L2'], edges: [] });
        await expect(notice).toHaveText('置いたものを選べるように、レイヤー「メモ」のロックを外しました');
        await expect.poll(async () => await memo()).toMatchObject({ visible: true, locked: false });
        // わざわざ選んだ非表示だけのメモに置く → 表示だけに戻して、そう知らせる
        await rowBtn(page, 'メモ', 'visible').click();
        await expect(rowBtn(page, '背景', 'select')).toHaveAttribute('aria-current', 'true');
        await rowBtn(page, 'メモ', 'select').click();
        before = await idsNow();
        await page.locator('[data-canvas-action="add-shape"]').first().click();
        expect(await layersOfNew(before)).toEqual({ items: ['L2'], edges: [] });
        await expect(notice).toHaveText('置いたものが見えるように、レイヤー「メモ」を表示しました');
        await expect.poll(async () => await memo()).toMatchObject({ visible: true, locked: false });

        // undo でメモが非表示に戻ったら、行き先はまた背景（戻ったメモを次の置き方で表示に戻さない）
        await page.keyboard.press(`${MOD}+z`);
        await expect.poll(async () => (await memo())?.visible).toBe(false);
        await expect(rowBtn(page, '背景', 'select')).toHaveAttribute('aria-current', 'true');
        before = await idsNow();
        await clickWorld(page, { x: 100, y: 560 }, { clickCount: 2 });
        await page.keyboard.press('Escape');
        expect(await layersOfNew(before)).toEqual({ items: ['-'], edges: [] });
        await expect.poll(async () => (await memo())?.visible).toBe(false);

        // 表示でロックの無いレイヤーが 1 枚も無い（全部隠した）: 一番手前のメモを表示に戻して置く
        await rowBtn(page, '背景', 'visible').click();
        before = await idsNow();
        await page.locator('[data-canvas-action="add-shape"]').first().click();
        expect(await layersOfNew(before)).toEqual({ items: ['L2'], edges: [] });
        await expect(notice).toHaveText('置いたものが見えるように、レイヤー「メモ」を表示しました');
        await expect.poll(async () => (await saved(page))?.layers?.map((l: any) => l.visible)).toEqual([false, true]);
    });

    test('LY-AC-2: 右クリック（item・線）と浮くパネルの「レイヤーへ移す」で別のレイヤーへ移せる（選んだもの全部・1 回の undo。item は移した先の一番手前）。レイヤーが 1 枚なら出さない', async ({ page }) => {
        await setup(page, canvasOf([shape('a', 100, 100), shape('b', 180, 140), { ...shape('c', 500, 100), layer: 'L2' }],
            [{ id: 'ab', from: 'a', to: 'c' }], [lay('L1', '背景'), lay('L2', '前面')]));
        // item の右クリック: その item を選び、「リンクを置く…」の後に「レイヤーへ移す」（上ほど手前・今のレイヤーに印）
        await clickWorld(page, { x: 150, y: 120 }, { button: 'right' });
        await expect(ctxMenu(page)).toHaveAttribute('data-menu-kind', 'item');
        expect(await selection(page)).toEqual({ items: ['a'], edges: [] });
        await expect(ctxMenu(page).locator('[data-canvas-menu="place-link"]')).toBeFocused();
        await expect(ctxMenu(page).locator('.canvas-context-menu-header')).toHaveText(['レイヤーへ移す']);
        const choices = ctxMenu(page).locator('[role="menuitemradio"]');
        await expect(choices).toHaveText(['前面', '背景']);
        expect(await choices.evaluateAll((bs) => bs.map((b) => b.getAttribute('aria-checked')))).toEqual(['false', 'true']);
        await choices.first().click();
        await expect(ctxMenu(page)).toHaveCount(0);
        await expect.poll(async () => (await itemOf(page, 'a'))?.layer).toBe('L2');
        expect((await doc(page)).items.map((it: any) => it.id)).toEqual(['b', 'c', 'a']);   // 前面の一番手前
        expect(await topItemAt(page, { x: 220, y: 170 })).toBe('a');
        await page.keyboard.press(`${MOD}+z`);
        await expect.poll(async () => (await itemOf(page, 'a'))?.layer).toBeUndefined();

        // 線の右クリック: 線のメニューにも「レイヤーへ移す」
        const mid = await edgeMid(page, 'ab');
        await clickWorld(page, mid, { button: 'right' });
        await expect(ctxMenu(page)).toHaveAttribute('data-menu-kind', 'edge');
        await ctxMenu(page).locator('[role="menuitemradio"]', { hasText: /^前面$/ }).click();
        await expect.poll(async () => (await edgeOf(page, 'ab'))?.layer).toBe('L2');

        // 浮くパネル: 「レイヤーへ移す」の選択肢（今のレイヤーに印）。a と b を一緒に移す（1 回の undo）
        await itemEl(page, 'a').click({ position: { x: 20, y: 20 } });
        await itemEl(page, 'b').click({ position: { x: 150, y: 90 }, modifiers: ['Shift'] });
        expect((await selection(page)).items.sort()).toEqual(['a', 'b']);
        await expect(floatOp(page, 'layer')).toHaveAttribute('aria-label', 'レイヤーへ移す');
        await floatOp(page, 'layer').click();
        await expect(floatPop(page)).toBeVisible();
        const opts = floatPop(page).locator('.canvas-float-option');
        await expect(opts).toHaveText(['前面', '背景']);
        expect(await opts.evaluateAll((bs) => bs.map((b) => b.getAttribute('aria-pressed')))).toEqual(['false', 'true']);
        await opts.first().click();
        await expect.poll(async () => [(await itemOf(page, 'a'))?.layer, (await itemOf(page, 'b'))?.layer]).toEqual(['L2', 'L2']);
        expect(await rootFocused(page)).toBe(true);   // 押しても focus は canvas のまま（続けて Cmd+Z が効く）
        await page.keyboard.press(`${MOD}+z`);
        await expect.poll(async () => [(await itemOf(page, 'a'))?.layer, (await itemOf(page, 'b'))?.layer]).toEqual([undefined, undefined]);

        // 非表示のレイヤーへ移したものは見えなくなり、選んだままにしない
        await rowBtn(page, '前面', 'visible').click();
        await itemEl(page, 'b').click({ position: { x: 150, y: 90 } });
        await floatOp(page, 'layer').click();
        await floatPop(page).locator('.canvas-float-option', { hasText: /^前面$/ }).click();
        await expect.poll(async () => (await itemOf(page, 'b'))?.layer).toBe('L2');
        await expect(itemEl(page, 'b')).toBeHidden();
        expect(await selection(page)).toEqual({ items: [], edges: [] });

        // レイヤーの名前（ファイルの中身から来る文字）は一覧・右クリック・浮くパネルのどこでも文字のまま（HTML にしない）
        const evil = '<img src=x onerror="window.__xss=1">悪';
        await setup(page, canvasOf([shape('a', 100, 100)], [], [lay('L1', '背景'), lay('L2', evil)]));
        await expect(rows(page).first().locator('.canvas-layer-name')).toHaveText(evil);
        await clickWorld(page, { x: 150, y: 120 }, { button: 'right' });
        await expect(ctxMenu(page).locator('[role="menuitemradio"]').first()).toHaveText(evil);
        await page.keyboard.press('Escape');
        await itemEl(page, 'a').click();
        await floatOp(page, 'layer').click();
        await expect(floatPop(page).locator('.canvas-float-option').first()).toHaveText(evil);
        expect(await page.evaluate(() => document.querySelectorAll('.canvas-root img').length)).toBe(0);
        expect(await page.evaluate(() => (window as any).__xss)).toBeUndefined();

        // レイヤーが 1 枚なら「レイヤーへ移す」は出さない（右クリックは何も無い所と同じ置くものの横のメニュー — spec 20261208-1213-canvas-empty-context-insert・選ばない）
        await setup(page, canvasOf([shape('a', 100, 100)]));
        await itemEl(page, 'a').click();
        await expect(floatPanel(page)).toBeVisible();
        await expect(floatOp(page, 'layer')).toHaveCount(0);
        await page.keyboard.press('Escape');
        await clickWorld(page, { x: 150, y: 120 }, { button: 'right' });
        await expect(ctxMenu(page)).toHaveAttribute('data-menu-kind', 'canvas');
        await expect(ctxMenu(page).locator('[role="menuitemradio"]')).toHaveCount(0);
        expect(await selection(page)).toEqual({ items: [], edges: [] });
    });

    test('LY-AC-2: 「レイヤーへ移す」は両端とも移す item に付いた線も一緒に移し（範囲選択で選んだ item でも — 非表示のレイヤーへ移すと線もラベルも描かない）、もうそのレイヤーにあるものは動かさない（重なり順も undo も変えない）。フレームは移した先の一番奥へ', async ({ page }) => {
        await setup(page, canvasOf([shape('a', 100, 100), shape('b', 500, 100), shape('c', 100, 400)],
            [{ id: 'ab', from: 'a', to: 'b', label: 'rel' }, { id: 'ac', from: 'a', to: 'c' }], [lay('L1', '背景'), lay('L2', '保管', { visible: false })]));
        // 範囲選択（a・b — 付いた線は選ばない）→ 浮くパネルで非表示の「保管」へ
        await dragWorld(page, { x: 50, y: 50 }, { x: 700, y: 250 });
        expect(await selection(page)).toEqual({ items: ['a', 'b'], edges: [] });
        await floatOp(page, 'layer').click();
        await floatPop(page).locator('.canvas-float-option', { hasText: /^保管$/ }).click();
        await expect.poll(async () => (await saved(page))?.items?.map((it: any) => [it.id, it.layer])).toEqual([['c', undefined], ['a', 'L2'], ['b', 'L2']]);
        // a・b の間の線 ab も保管へ（描かない — ラベルも出ない）。片方だけが移した item の線 ac はそのまま背景（端の a は見えないが描く）
        expect((await saved(page)).edges.map((e: any) => [e.id, e.layer])).toEqual([['ab', 'L2'], ['ac', undefined]]);
        await expect(itemEl(page, 'a')).toBeHidden();
        await expect(page.locator('.canvas-edge[data-edge-id="ab"]')).toHaveCount(0);
        await expect(page.locator('.canvas-edge-label', { hasText: 'rel' })).toHaveCount(0);
        await expect(page.locator('.canvas-edge[data-edge-id="ac"]')).toHaveCount(1);
        // 1 回の undo で線も一緒に戻る
        await page.keyboard.press(`${MOD}+z`);
        await expect.poll(async () => (await saved(page))?.edges?.map((e: any) => e.layer)).toEqual([undefined, undefined]);
        await expect(page.locator('.canvas-edge-label', { hasText: 'rel' })).toHaveCount(1);

        // もうそのレイヤーにあるもの: 印の付いた今のレイヤーを選んでも何も変えない（背景の a は b の上に上がらない・undo も積まない）
        await setup(page, canvasOf([shape('a', 100, 100), shape('b', 180, 140), { ...shape('c', 500, 100), layer: 'L2' }], [], [lay('L1', '背景'), lay('L2', '前面')]));
        await clickWorld(page, { x: 110, y: 110 });
        expect(await selection(page)).toEqual({ items: ['a'], edges: [] });
        await expect(page.locator('[data-canvas-action="undo"]')).toBeDisabled();
        await floatOp(page, 'layer').click();
        const opts = floatPop(page).locator('.canvas-float-option');
        expect(await opts.evaluateAll((bs) => bs.map((b) => b.getAttribute('aria-pressed')))).toEqual(['false', 'true']);
        await opts.filter({ hasText: /^背景$/ }).click();
        expect((await doc(page)).items.map((it: any) => it.id)).toEqual(['a', 'b', 'c']);
        expect(await topItemAt(page, { x: 220, y: 170 })).toBe('b');
        await expect(page.locator('[data-canvas-action="undo"]')).toBeDisabled();
        expect(await saved(page)).toBeNull();
        // 一部がもう移す先にある: 移ったもの（a）だけが前面の一番手前へ。もう前面の c は上がらない（a の下）
        await itemEl(page, 'c').click({ modifiers: ['Shift'] });
        expect((await selection(page)).items.sort()).toEqual(['a', 'c']);
        await floatOp(page, 'layer').click();
        await floatPop(page).locator('.canvas-float-option', { hasText: /^前面$/ }).click();
        await expect.poll(async () => (await saved(page))?.items?.map((it: any) => [it.id, it.layer])).toEqual([['b', undefined], ['c', 'L2'], ['a', 'L2']]);

        // フレームは移した先の一番奥（前面の item に枠の地と破線をかぶせない）
        await setup(page, canvasOf([{ ...shape('s', 520, 120), layer: 'L2' }, { id: 'f', type: 'frame', x: 50, y: 50, w: 700, h: 300, text: 'F' }, { ...shape('t', 300, 150), layer: 'L2' }],
            [], [lay('L1', '背景'), lay('L2', '前面')]));
        const lab = (await itemEl(page, 'f').locator('.canvas-frame-label').boundingBox())!;
        await page.mouse.click(lab.x + 5, lab.y + 5);
        expect(await selection(page)).toEqual({ items: ['f'], edges: [] });
        await floatOp(page, 'layer').click();
        await floatPop(page).locator('.canvas-float-option', { hasText: /^前面$/ }).click();
        await expect.poll(async () => (await itemOf(page, 'f'))?.layer).toBe('L2');
        const z = (id: string) => itemEl(page, id).evaluate((n) => Number((n as HTMLElement).style.zIndex));
        expect(await z('f')).toBeLessThan(await z('s'));
        expect(await z('f')).toBeLessThan(await z('t'));
        await expect.poll(async () => (await saved(page))?.items?.map((it: any) => it.id)).toEqual(['f', 's', 't']);
    });

    test('LY-AC-2: 一覧の中のキーは canvas の選んだものに効かない（Delete はそのレイヤーを消す・矢印は一覧の中を動く）。一覧が処理しないキーは外へ通し、Cmd+Z は canvas の undo', async ({ page }) => {
        await setup(page, canvasOf([shape('a', 100, 100), { ...shape('t', 400, 100), layer: 'L2' }], [], [lay('L1', '背景'), lay('L2', '前面')]));
        await itemEl(page, 'a').click();
        expect(await selection(page)).toEqual({ items: ['a'], edges: [] });
        await recordWindowKeys(page);
        await rowBtn(page, '前面', 'visible').focus();
        // ←→ は行の中のボタン（選んだ a は動かない）
        await page.keyboard.press('ArrowRight');
        await expect(rowBtn(page, '前面', 'lock')).toBeFocused();
        await page.keyboard.press('ArrowLeft');
        await expect(rowBtn(page, '前面', 'visible')).toBeFocused();
        // ↓ は下の行の同じボタン
        await page.keyboard.press('ArrowDown');
        await expect(rowBtn(page, '背景', 'visible')).toBeFocused();
        // Space / Enter はボタンを押す（パンにも「文字を書く」にもしない）
        await page.keyboard.press('Space');
        await expect.poll(async () => (await saved(page))?.layers?.[0]?.visible).toBe(false);
        await page.keyboard.press('Enter');
        await expect.poll(async () => (await saved(page))?.layers?.[0]?.visible).toBe(true);
        await expect(rowBtn(page, '背景', 'visible')).toBeFocused();   // 作り直した行の同じボタン
        expect((await itemOf(page, 'a'))).toMatchObject({ x: 100, y: 100 });
        // Delete はそのレイヤー（前面）を消す — 選んでいた a は消えない
        await rowBtn(page, '前面', 'select').focus();
        await page.keyboard.press('Delete');
        await expect.poll(() => savedLayerNames(page)).toEqual(['背景']);
        expect((await doc(page)).items.map((it: any) => it.id).sort()).toEqual(['a', 't']);
        await expect(rowBtn(page, '背景', 'select')).toBeFocused();
        expect(await winKeys(page)).toEqual([]);
        // 一覧が処理しないキー（Option+← など）は外へ通す。Cmd+Z は canvas の undo（消したレイヤーが戻る）
        await page.keyboard.press('Alt+ArrowLeft');
        expect(await winKeys(page)).toEqual(['Alt+ArrowLeft']);
        await page.keyboard.press(`${MOD}+z`);
        await expect.poll(() => savedLayerNames(page)).toEqual(['背景', '前面']);
        expect((await winKeys(page)).filter((k) => k !== 'Alt+ArrowLeft')).toEqual([]);
        // 名前の入力欄の文字の undo・コピーは入力欄のもの（canvas の undo・コピーにしない）。閉じるショートカットは名前を決めてから外へ
        await rowBtn(page, '前面', 'select').dblclick();
        const input = panel(page).locator('.canvas-layer-name-input');
        await expect(input).toBeFocused();
        await page.keyboard.type('X');
        await page.keyboard.press(`${MOD}+z`);   // 入力欄の文字の undo
        expect(await savedLayerNames(page)).toEqual(['背景', '前面']);   // canvas の undo ではない
        await page.keyboard.press(`${MOD}+a`);
        await page.keyboard.type('上');
        await page.keyboard.press(`${MOD}+Shift+p`);   // アプリのショートカット（コマンドパレット）は外へ — その前に名前を決める
        await expect.poll(() => savedLayerNames(page)).toEqual(['背景', '上']);
        expect((await winKeys(page)).some((k) => /^(Meta|Control)\+Shift\+[pP]$/.test(k))).toBe(true);
    });

    test('LY-AC-2: 一覧の中で何もしないキー（いちばん上の行の ↑・Alt+↑、いちばん下の行の ↓・Alt+↓、ヘッダーのボタンの ↑↓、1 枚だけのレイヤーの Delete / Backspace）は止めずに外へ通す。したキーは今までどおり止める（L-20261202-key-routing-across-panes）', async ({ page }) => {
        await setup(page, canvasOf([shape('a', 100, 100)], [], [lay('L1', '背景'), lay('L2', '前面')]));
        await itemEl(page, 'a').click();
        await recordWindowKeys(page);
        // いちばん上の行（前面）: ↑ も Alt+↑ も動けない — 外へ通す（並びも focus も変わらない）
        await rowBtn(page, '前面', 'select').focus();
        await page.keyboard.press('Alt+ArrowUp');
        await page.keyboard.press('ArrowUp');
        await expect(rowBtn(page, '前面', 'select')).toBeFocused();
        // いちばん下の行（背景）: ↓ も Alt+↓ も同じ
        await rowBtn(page, '背景', 'select').focus();
        await page.keyboard.press('Alt+ArrowDown');
        await page.keyboard.press('ArrowDown');
        await expect(rowBtn(page, '背景', 'select')).toBeFocused();
        // ヘッダーのボタン（足す）の ↑↓
        await panel(page).locator('[data-layer-action="add"]').focus();
        await page.keyboard.press('ArrowDown');
        await page.keyboard.press('ArrowUp');
        expect(await winKeys(page)).toEqual(['Alt+ArrowUp', 'ArrowUp', 'Alt+ArrowDown', 'ArrowDown', 'ArrowDown', 'ArrowUp']);
        expect(await rowNames(page)).toEqual(['前面', '背景']);
        await expect(page.locator('[data-canvas-action="undo"]')).toBeDisabled();
        expect((await itemOf(page, 'a'))).toMatchObject({ x: 100, y: 100 });   // canvas の選んだ a も動かさない
        // したキー（隣の行へ・並べ替え）は今までどおり止める
        await rowBtn(page, '前面', 'select').focus();
        await page.keyboard.press('ArrowDown');
        await expect(rowBtn(page, '背景', 'select')).toBeFocused();
        await page.keyboard.press('Alt+ArrowUp');
        expect(await rowNames(page)).toEqual(['背景', '前面']);
        expect(await winKeys(page)).toHaveLength(6);

        // 1 枚だけのレイヤー: Delete / Backspace は消せない — 外へ通す（canvas の選んだものも消さない）
        await setup(page, canvasOf([shape('a', 100, 100)], [], [lay('L1', 'だけ')]));
        await itemEl(page, 'a').click();
        await layersToggle(page).click();
        await recordWindowKeys(page);
        await rowBtn(page, 'だけ', 'select').focus();
        await page.keyboard.press('Delete');
        await page.keyboard.press('Backspace');
        expect(await winKeys(page)).toEqual(['Delete', 'Backspace']);
        expect(await rowNames(page)).toEqual(['だけ']);
        expect((await doc(page)).items.map((it: any) => it.id)).toEqual(['a']);
    });

    test('LY-AC-3: 非表示のレイヤーのものは描かず（item・線・ミニマップ）、押しても・範囲選択・Cmd+A・Tab・Option+矢印でも選ばれず、つなぐ先にもならない。表示に戻すと元どおり（1 回の undo）', async ({ page }) => {
        await setup(page, canvasOf([
            shape('a', 100, 100), { ...shape('h1', 400, 100), layer: 'L2' }, { ...shape('h2', 700, 100), layer: 'L2' }, shape('b', 400, 400),
        ], [
            { id: 'eh', from: 'a', to: 'b', layer: 'L2' },                                       // 非表示のレイヤーの線（端は見える item）
            { id: 'fh', fromPoint: { x: 100, y: 600 }, toPoint: { x: 300, y: 600 }, layer: 'L2' },   // 非表示のレイヤーの自由な線
            { id: 'ab', from: 'a', to: 'b' },
        ], [lay('L1', '背景'), lay('L2', 'メモ')]));
        await rowBtn(page, 'メモ', 'visible').click();
        await expect.poll(async () => (await saved(page))?.layers?.[1]?.visible).toBe(false);
        await expect(rowBtn(page, 'メモ', 'visible')).toHaveAttribute('aria-pressed', 'true');
        await expect(rowBtn(page, 'メモ', 'visible').locator('svg')).toHaveClass(/canvas-icon--eyeOff/);
        await expect(itemEl(page, 'h1')).toBeHidden();
        await expect(itemEl(page, 'h2')).toBeHidden();
        await expect(itemEl(page, 'a')).toBeVisible();
        await expect(page.locator('.canvas-edge[data-edge-id="eh"]')).toHaveCount(0);
        await expect(page.locator('.canvas-edge[data-edge-id="fh"]')).toHaveCount(0);
        await expect(page.locator('.canvas-edge[data-edge-id="ab"]')).toHaveCount(1);
        // ab は同じ 2 つの間の非表示の線 eh と束にならない（真っ直ぐ）
        expect(await page.evaluate(() => {
            const w = window as any;
            return w.CanvasRender.edgeGeometries(w.FractalCanvas.getDoc()).ab.curved;
        })).toBe(false);
        // 押す: 非表示の h1 の所は何も無い所（選ばない）
        await clickWorld(page, { x: 480, y: 150 });
        expect(await selection(page)).toEqual({ items: [], edges: [] });
        // 範囲選択（全部を囲む）: 見えているものだけ
        await dragWorld(page, { x: 50, y: 50 }, { x: 950, y: 650 });
        expect((await selection(page)).items.sort()).toEqual(['a', 'b']);
        expect((await selection(page)).edges).toEqual([]);
        // Cmd+A も見えているものだけ
        await page.keyboard.press('Escape');
        await page.keyboard.press(`${MOD}+a`);
        expect((await selection(page)).items.sort()).toEqual(['a', 'b']);
        // Tab は非表示のものを飛ばす（a → b → a）
        await page.keyboard.press('Escape');
        await page.keyboard.press('Tab');
        expect((await selection(page)).items).toEqual(['a']);
        await page.keyboard.press('Tab');
        expect((await selection(page)).items).toEqual(['b']);
        await page.keyboard.press('Tab');
        expect((await selection(page)).items).toEqual(['a']);
        // Option+→: すぐ右の h1（非表示）ではなく、右下の b
        await page.keyboard.press('Alt+ArrowRight');
        expect((await selection(page)).items).toEqual(['b']);
        // つなぐ先にならない: a の青丸を h1 の所で離すと「何も無い所」（候補が出る・h1 にはつながない）
        await itemEl(page, 'a').click();
        const hb = (await page.locator('.canvas-connect-handle--right').boundingBox())!;
        await page.mouse.move(hb.x + hb.width / 2, hb.y + hb.height / 2);
        await page.mouse.down();
        const over = await screenOf(page, { x: 480, y: 150 });
        await page.mouse.move(over.x, over.y, { steps: 6 });
        await expect(page.locator('.canvas-item--connect-target')).toHaveCount(0);
        await page.mouse.up();
        await expect(page.locator('.canvas-connect-menu')).toBeVisible();
        await page.keyboard.press('Escape');
        expect((await doc(page)).edges.filter((e: any) => e.to === 'h1' || e.from === 'h1')).toEqual([]);
        // ミニマップ（本物の renderMinimap の絵）: 非表示の h2 の所は塗らない・a の所は塗る
        const px = await page.evaluate(() => {
            const w = window as any;
            const cv = document.createElement('canvas');
            cv.width = 300; cv.height = 200;
            const t = w.CanvasRender.renderMinimap(cv, w.FractalCanvas.getDoc(), { x: 0, y: 0, w: 900, h: 700 });
            const g = cv.getContext('2d')!;
            const at = (x: number, y: number) => g.getImageData(Math.round(x * t.scale + t.ox), Math.round(y * t.scale + t.oy), 1, 1).data[3];
            return { a: at(180, 150), h2: at(780, 150) };
        });
        expect(px.a).toBeGreaterThan(0);
        expect(px.h2).toBe(0);
        // 表示に戻す（1 回の undo でも戻る）: 元どおり描いて選べる
        await page.keyboard.press(`${MOD}+z`);
        await expect.poll(async () => (await saved(page))?.layers?.[1]?.visible).toBe(true);
        await expect(itemEl(page, 'h1')).toBeVisible();
        await expect(page.locator('.canvas-edge[data-edge-id="eh"]')).toHaveCount(1);
        await clickWorld(page, { x: 480, y: 150 });
        expect((await selection(page)).items).toEqual(['h1']);
        // 選んでいたものを含むレイヤーを非表示にすると、そのものは選ばない
        await rowBtn(page, 'メモ', 'visible').click();
        expect(await selection(page)).toEqual({ items: [], edges: [] });
    });

    test('LY-AC-3: ロックのレイヤーのものは描くが、押しても・範囲選択・Cmd+A・Tab でも選ばれず、動かず・文字も書けず、線もつながらない（青丸・線を引く・端の丸）。ロックを外すと選べる', async ({ page }) => {
        await setup(page, canvasOf([
            shape('a', 0, 100, 120, 100), { ...sticky('lk', 300, 100, 'LOCK'), layer: 'L2' }, { ...shape('lk2', 300, 400, 160, 100), layer: 'L2' }, shape('c', 700, 100, 120, 100),
        ], [
            { id: 'ac', from: 'a', to: 'c' },
            { id: 'le', from: 'lk', to: 'lk2', layer: 'L2' },
        ], [lay('L1', '背景'), lay('L2', '固定', { locked: true })]));
        await expect(rowBtn(page, '固定', 'lock')).toHaveAttribute('aria-pressed', 'true');
        await expect(rowBtn(page, '固定', 'lock').locator('svg')).toHaveClass(/canvas-icon--lock\b/);
        // 今選んでいるレイヤーは、表示でロックの無い一番手前（背景）
        expect((await layerState(page)).active).toBe('L1');
        await expect(itemEl(page, 'lk')).toBeVisible();
        await expect(page.locator('.canvas-edge[data-edge-id="le"]')).toHaveCount(1);
        // 押しても選ばない（下は何も無い所）・ドラッグしても動かない（範囲選択になる — ロックのものは入らない）
        await clickWorld(page, { x: 380, y: 160 });
        expect(await selection(page)).toEqual({ items: [], edges: [] });
        await dragWorld(page, { x: 380, y: 160 }, { x: 520, y: 260 });
        expect(await itemOf(page, 'lk')).toMatchObject({ x: 300, y: 100 });
        expect(await selection(page)).toEqual({ items: [], edges: [] });
        // ロックの線も押せない
        await clickWorld(page, await edgeMid(page, 'le'));
        expect(await selection(page)).toEqual({ items: [], edges: [] });
        // ダブルクリックしても文字を書かず、付箋も作らない（見えているのはロックの lk — 下の何も無い所に付箋を作ると lk の下に隠れる）
        await clickWorld(page, { x: 380, y: 160 }, { clickCount: 2 });
        await expect(page.locator('.canvas-item--editing')).toHaveCount(0);
        await page.keyboard.press('Escape');
        let d = await doc(page);
        expect(d.items.find((it: any) => it.id === 'lk').text).toBe('LOCK');
        expect(d.items.map((it: any) => it.id).sort()).toEqual(['a', 'c', 'lk', 'lk2']);
        expect(await saved(page)).toBeNull();
        // 範囲選択・Cmd+A・Tab はロックのものを入れない
        await dragWorld(page, { x: 5, y: 50 }, { x: 900, y: 600 });
        expect((await selection(page)).items.sort()).toEqual(['a', 'c']);
        await page.keyboard.press('Escape');
        await page.keyboard.press(`${MOD}+a`);
        expect((await selection(page)).items.sort()).toEqual(['a', 'c']);
        await page.keyboard.press('Escape');
        await page.keyboard.press('Tab');
        await page.keyboard.press('Tab');
        await page.keyboard.press('Tab');
        expect((await selection(page)).items).toEqual(['a']);
        // 右クリックもロックのものには当たらない（何も無い所のメニュー）
        await clickWorld(page, { x: 380, y: 160 }, { button: 'right' });
        await expect(ctxMenu(page)).toHaveAttribute('data-menu-kind', 'canvas');
        await page.keyboard.press('Escape');

        // 線がつながらない — 青丸: a の青丸を lk の上で離すと「何も無い所」（候補）
        await itemEl(page, 'a').click();
        const hb = (await page.locator('.canvas-connect-handle--right').boundingBox())!;
        await page.mouse.move(hb.x + hb.width / 2, hb.y + hb.height / 2);
        await page.mouse.down();
        const over = await screenOf(page, { x: 380, y: 160 });
        await page.mouse.move(over.x, over.y, { steps: 6 });
        await expect(page.locator('.canvas-item--connect-target')).toHaveCount(0);
        await page.mouse.up();
        await expect(page.locator('.canvas-connect-menu')).toBeVisible();
        await page.keyboard.press('Escape');
        // 線を引く（L）: lk の上から引いても lk には付かない（点の端）
        await page.keyboard.press('l');
        await dragWorld(page, { x: 380, y: 160 }, { x: 600, y: 300 });
        await page.keyboard.press('l');
        d = await doc(page);
        const drawn = d.edges[d.edges.length - 1];
        expect(drawn).toMatchObject({ fromPoint: { x: 380, y: 160 }, toPoint: { x: 600, y: 300 } });
        expect(drawn).not.toHaveProperty('from');
        // 端の丸: 線 ac の終点の丸を lk の上で離すと、lk には付かずその場の点
        await clickWorld(page, await edgeMid(page, 'ac'));
        expect(await selection(page)).toEqual({ items: [], edges: ['ac'] });
        const th = (await page.locator('.canvas-edge-handle[data-end="to"]').boundingBox())!;
        await page.mouse.move(th.x + th.width / 2, th.y + th.height / 2);
        await page.mouse.down();
        const onLk = await screenOf(page, { x: 330, y: 200 });
        await page.mouse.move(onLk.x, onLk.y, { steps: 8 });
        await page.mouse.up();
        await expect.poll(() => edgeOf(page, 'ac')).toEqual({ id: 'ac', from: 'a', toPoint: { x: 330, y: 200 } });

        // ロックを外すと選べる・動かせる
        await rowBtn(page, '固定', 'lock').click();
        await expect.poll(async () => (await saved(page))?.layers?.[1]?.locked).toBe(false);
        await clickWorld(page, { x: 380, y: 160 });
        expect((await selection(page)).items).toEqual(['lk']);
        await dragWorld(page, { x: 380, y: 160 }, { x: 400, y: 180 });
        await expect.poll(async () => (await itemOf(page, 'lk'))?.x).toBe(320);
        // ロックにすると選んでいたものを外す
        await rowBtn(page, '固定', 'lock').click();
        expect(await selection(page)).toEqual({ items: [], edges: [] });
    });

    // spec 20261212-1730 の 2026-12-13 の改め（D1）: 色を選んでいない既定のフレームも中が不透明になった（下の item を隠す — 当たり判定もそれに従い、
    // ロックのレイヤーの既定のフレームの下には書かない・つながない — D5）。枠の中が透けて見えるのは透明（fill: 'none'）のフレームなので、この test の
    // ロックのフレーム fr を透明にした（前は既定のフレームのまま「枠の中は透けて見え…」を確かめていた）
    test('LY-AC-3: ロックの item が上に描かれている所では、その下の item・何も無い所でも文字を書かず・付箋を作らず・線をつながない（ダブルクリック・青丸・線を引く・端の丸 — つなぐ先の印も付けない）。押すと下の item を選べるのはそのまま。透明のフレームは名前だけ（枠の中は透けて見え、中の item に書ける・つなげる）', async ({ page }) => {
        await setup(page, canvasOf([
            shape('a', 0, 100, 120, 100), shape('under', 400, 100, 160, 120), shape('c', 800, 100, 120, 100), shape('inner', 140, 440, 120, 80),
            { ...sticky('lk', 390, 90, 'LOCK'), w: 180, h: 140, layer: 'L2' },                       // under を覆うロックの付箋
            { id: 'fr', type: 'frame', x: 60, y: 380, w: 440, h: 220, text: '枠', fill: 'none', layer: 'L2' },   // inner を囲むロックの透明のフレーム
        ], [{ id: 'ac', from: 'a', to: 'c' }], [lay('L1', '背景'), lay('L2', '固定', { locked: true })]));
        expect((await layerState(page)).active).toBe('L1');
        const ids = ['a', 'under', 'c', 'inner', 'lk', 'fr'];
        // ポインタはロックの lk を通り抜けて下の under に当たる（押すと under を選べる — Figma と同じ）
        expect(await topItemAt(page, { x: 480, y: 160 })).toBe('under');
        // ダブルクリック（lk の下に under）: under の文字を書かない（隠れた所に文字を打たせない）・付箋も作らない
        await clickWorld(page, { x: 480, y: 160 }, { clickCount: 2 });
        expect(await selection(page)).toEqual({ items: ['under'], edges: [] });
        await expect(page.locator('.canvas-item--editing')).toHaveCount(0);
        // lk の下が何も無い所でも、ロックのフレームの名前の上でも作らない
        await clickWorld(page, { x: 395, y: 95 }, { clickCount: 2 });
        const lab = (await itemEl(page, 'fr').locator('.canvas-frame-label').boundingBox())!;
        await page.mouse.dblclick(lab.x + 5, lab.y + lab.height / 2);
        await expect(page.locator('.canvas-item--editing')).toHaveCount(0);
        expect((await doc(page)).items.map((it: any) => it.id).sort()).toEqual(ids.slice().sort());
        expect(await saved(page)).toBeNull();
        // ロックのフレームの枠の中は透けて見える — 中の inner はダブルクリックで書ける
        await clickWorld(page, { x: 200, y: 480 }, { clickCount: 2 });
        await expect(itemEl(page, 'inner')).toHaveClass(/canvas-item--editing/);
        await page.keyboard.press('Escape');

        // 青丸: a の青丸を lk の上（下に under）で離すと「何も無い所」（印は付かない・under にはつながない — 候補が出る）
        await clickWorld(page, { x: 60, y: 150 });
        let hb = (await page.locator('.canvas-connect-handle--right').boundingBox())!;
        await page.mouse.move(hb.x + hb.width / 2, hb.y + hb.height / 2);
        await page.mouse.down();
        const over = await screenOf(page, { x: 480, y: 160 });
        await page.mouse.move(over.x, over.y, { steps: 6 });
        await expect(page.locator('.canvas-item--connect-target')).toHaveCount(0);
        await page.mouse.up();
        await expect(page.locator('.canvas-connect-menu')).toBeVisible();
        await page.keyboard.press('Escape');
        expect((await doc(page)).edges.filter((e: any) => e.from === 'under' || e.to === 'under')).toEqual([]);
        // ロックのフレームの枠の中の inner にはつながる（印も付く）
        await clickWorld(page, { x: 60, y: 150 });
        hb = (await page.locator('.canvas-connect-handle--right').boundingBox())!;
        await page.mouse.move(hb.x + hb.width / 2, hb.y + hb.height / 2);
        await page.mouse.down();
        const onInner = await screenOf(page, { x: 200, y: 480 });
        await page.mouse.move(onInner.x, onInner.y, { steps: 6 });
        await expect(itemEl(page, 'inner')).toHaveClass(/canvas-item--connect-target/);
        await page.mouse.up();
        await expect.poll(async () => (await doc(page)).edges.filter((e: any) => e.from === 'a' && e.to === 'inner')).toHaveLength(1);

        // 線を引く（L）: lk の上（下に under）から引いても、lk の上で離しても under には付かない（点の端）
        await page.keyboard.press('l');
        await dragWorld(page, { x: 480, y: 160 }, { x: 700, y: 400 });
        let d = await doc(page);
        let drawn = d.edges[d.edges.length - 1];
        expect(drawn).toMatchObject({ fromPoint: { x: 480, y: 160 }, toPoint: { x: 700, y: 400 } });
        expect(drawn).not.toHaveProperty('from');
        await dragWorld(page, { x: 700, y: 300 }, { x: 480, y: 160 });
        d = await doc(page);
        drawn = d.edges[d.edges.length - 1];
        expect(drawn).toMatchObject({ fromPoint: { x: 700, y: 300 }, toPoint: { x: 480, y: 160 } });
        expect(drawn).not.toHaveProperty('to');
        await page.keyboard.press('l');
        // 端の丸: 線 ac の終点の丸を lk の上（下に under）で離すと、under には付かずその場の点（離すまで印も付かない）
        await clickWorld(page, { x: 250, y: 150 });
        expect(await selection(page)).toEqual({ items: [], edges: ['ac'] });
        const th = (await page.locator('.canvas-edge-handle[data-end="to"]').boundingBox())!;
        await page.mouse.move(th.x + th.width / 2, th.y + th.height / 2);
        await page.mouse.down();
        const onLk = await screenOf(page, { x: 480, y: 160 });
        await page.mouse.move(onLk.x, onLk.y, { steps: 8 });
        await expect(page.locator('.canvas-item--connect-target')).toHaveCount(0);
        await page.mouse.up();
        await expect.poll(() => edgeOf(page, 'ac')).toEqual({ id: 'ac', from: 'a', toPoint: { x: 480, y: 160 } });

        // 端の丸を、元の端の item（ロックの付箋の下に隠れた q）の箱の中で離しても、その所が覆われていれば q に付け直さない（点）
        await setup(page, canvasOf([shape('p', 0, 100, 120, 100), shape('q', 400, 100, 160, 120), { ...sticky('cover', 390, 90, 'LOCK'), w: 180, h: 140, layer: 'L2' }],
            [{ id: 'pq', from: 'p', to: 'q' }], [lay('L1', '背景'), lay('L2', '固定', { locked: true })]));
        await clickWorld(page, { x: 250, y: 150 });
        expect(await selection(page)).toEqual({ items: [], edges: ['pq'] });
        const qh = (await page.locator('.canvas-edge-handle[data-end="to"]').boundingBox())!;
        await page.mouse.move(qh.x + qh.width / 2, qh.y + qh.height / 2);
        await page.mouse.down();
        const inQ = await screenOf(page, { x: 440, y: 180 });
        await page.mouse.move(inQ.x, inQ.y, { steps: 8 });
        await expect(page.locator('.canvas-item--connect-target')).toHaveCount(0);
        await page.mouse.up();
        await expect.poll(() => edgeOf(page, 'pq')).toEqual({ id: 'pq', from: 'p', toPoint: { x: 440, y: 180 } });
    });

    test('LY-AC-3: 見えている item を消しても（Delete・Cmd+X）、付いていた非表示・ロックのレイヤーの線は消さず、消した側の端をその場の点にして残して知らせる（点の端なので version 3）。写す（Cmd+C / Cmd+X → Cmd+V）ときは非表示・ロックのレイヤーの線を入れない', async ({ page }) => {
        await setup(page, canvasOf([shape('a', 100, 100), shape('b', 500, 100)], [
            { id: 'ev', from: 'a', to: 'b', label: '見える' },
            { id: 'eh', from: 'a', to: 'b', layer: 'L2', label: 'secret' },
            { id: 'el', from: 'b', to: 'a', layer: 'L3', label: '固定の線' },
        ], [lay('L1', '背景'), lay('L2', 'メモ', { visible: false }), lay('L3', '固定', { locked: true })]));
        expect((await layerState(page)).active).toBe('L1');
        await expect(page.locator('.canvas-edge')).toHaveCount(2);   // ev と el（非表示の eh は描かない）
        // Cmd+A（a・b）→ Cmd+C → Cmd+V: 写したものに非表示の eh・ロックの el は入らない（見えている ev だけ）
        await page.locator('.canvas-root').focus();
        await page.keyboard.press(`${MOD}+a`);
        expect((await selection(page)).items.sort()).toEqual(['a', 'b']);
        await page.keyboard.press(`${MOD}+c`);
        await page.keyboard.press(`${MOD}+v`);
        await expect.poll(async () => (await doc(page)).items.length).toBe(4);
        let d = await doc(page);
        expect(d.edges.filter((e: any) => !['ev', 'eh', 'el'].includes(e.id)).map((e: any) => e.label)).toEqual(['見える']);
        await expect(page.locator('.canvas-edge-label', { hasText: 'secret' })).toHaveCount(0);
        await expect(page.locator('.canvas-edge-label', { hasText: '固定の線' })).toHaveCount(1);
        await page.keyboard.press(`${MOD}+z`);
        await expect.poll(async () => (await doc(page)).items.length).toBe(2);

        // a を消す（Delete）: 見えている ev は今までどおり消え、非表示の eh・ロックの el は a の側の端をその場の点にして残る
        const drawnEl = await page.evaluate(() => { const w = window as any; const g = w.CanvasRender.edgeGeometries(w.FractalCanvas.getDoc()).el; return { x: g.x2, y: g.y2 }; });
        await itemEl(page, 'a').click();
        await page.keyboard.press('Delete');
        await expect(page.locator('.canvas-notice')).toHaveText('非表示・ロックのレイヤーの線 2 本は、消したものから切り離して残しました');
        await expect.poll(async () => (await saved(page))?.edges?.map((e: any) => e.id)).toEqual(['eh', 'el']);
        const s = await saved(page);
        expect(s.version).toBe(3);
        expect(s.items.map((it: any) => it.id)).toEqual(['b']);
        expect(s.edges[0]).toEqual({ id: 'eh', fromPoint: { x: 260, y: 150 }, to: 'b', label: 'secret', layer: 'L2' });   // 束にしない形の a の縁
        // ロックの el は描いていた所（ev との束の曲線の a の縁 — 消す前の画面の形の端）
        expect(s.edges[1]).toEqual({ id: 'el', from: 'b', toPoint: drawnEl, label: '固定の線', layer: 'L3' });
        await expect(page.locator('.canvas-edge-label', { hasText: '固定の線' })).toHaveCount(1);
        // メモを表示に戻すと、消したものの所で切れた eh が見える
        await rowBtn(page, 'メモ', 'visible').click();
        await expect(page.locator('.canvas-edge-label', { hasText: 'secret' })).toHaveCount(1);
        // undo（表示・消す）で a と付いていた線が元どおり
        await page.keyboard.press(`${MOD}+z`);
        await page.keyboard.press(`${MOD}+z`);
        await expect.poll(async () => (await saved(page))?.edges?.map((e: any) => [e.id, e.from, e.to])).toEqual([['ev', 'a', 'b'], ['eh', 'a', 'b'], ['el', 'b', 'a']]);

        // Cmd+X も同じ（非表示・ロックの線は残して点の端に）。写した a に線は付かない — 貼っても a だけ
        await itemEl(page, 'a').click();
        await page.keyboard.press(`${MOD}+x`);
        await expect.poll(async () => (await saved(page))?.edges?.map((e: any) => e.id)).toEqual(['eh', 'el']);
        await expect(page.locator('.canvas-notice')).toHaveText('非表示・ロックのレイヤーの線 2 本は、消したものから切り離して残しました');
        await page.keyboard.press(`${MOD}+v`);
        await expect.poll(async () => (await doc(page)).items.length).toBe(2);
        d = await doc(page);
        expect(d.edges.map((e: any) => e.id).sort()).toEqual(['eh', 'el']);   // 貼った a の写しには線が付かない
    });

    test('LY-AC-3: レイヤーが 1 枚でも非表示・ロックなら一覧を開いて始める（見えない・選べない理由が見える）。読み取り専用（新しい版の canvas）でも一覧の目でこの画面の中だけ表示 / 非表示を切り替えられ（ファイル・渡した中身は変えない）、検索から開いたものが非表示のレイヤーにあれば表示する', async ({ page }) => {
        await setup(page, canvasOf([shape('a', 100, 100)], [], [lay('L1', 'だけ', { visible: false })]));
        await expect(panel(page)).toBeVisible();
        await expect(rowBtn(page, 'だけ', 'visible')).toHaveAttribute('aria-pressed', 'true');
        await expect(itemEl(page, 'a')).toBeHidden();
        await setup(page, canvasOf([shape('a', 100, 100)], [], [lay('L1', 'だけ', { locked: true })]));
        await expect(panel(page)).toBeVisible();
        await expect(rowBtn(page, 'だけ', 'lock')).toHaveAttribute('aria-pressed', 'true');
        await setup(page, canvasOf([shape('a', 100, 100)], [], [lay('L1', 'だけ')]));
        await expect(panel(page)).toBeHidden();   // 表示でロックの無い 1 枚なら今までどおり閉じて始める

        // 読み取り専用（この版より新しい version 4）: 非表示の「隠した」に h
        const ro = { version: 4, id: 'r', title: '', items: [shape('a', 0, 0), { ...shape('h', 600, 400), layer: 'L2' }], edges: [], layers: [lay('L1', '背景'), lay('L2', '隠した', { visible: false })] };
        await page.evaluate((d) => { (window as any).__ro = d; (window as any).__testApi.initCanvas(d); }, ro);
        expect(await page.evaluate(() => (window as any).FractalCanvas.isReadOnly())).toBe(true);
        await expect(panel(page)).toBeVisible();
        await expect(itemEl(page, 'h')).toBeHidden();
        // 目だけ押せる（足す・ロック・名前・消すは押せない）
        await expect(rowBtn(page, '隠した', 'visible')).toBeEnabled();
        await expect(rowBtn(page, '背景', 'visible')).toBeEnabled();
        await expect(rowBtn(page, '隠した', 'lock')).toBeDisabled();
        await expect(rowBtn(page, '隠した', 'select')).toBeDisabled();
        await expect(rowBtn(page, '隠した', 'delete')).toBeDisabled();
        await expect(panel(page).locator('[data-layer-action="add"]')).toBeDisabled();
        // 検索から開く: この画面の中だけ表示に戻して真ん中に出す
        expect(await page.evaluate(() => (window as any).FractalCanvas.focusItem('h'))).toBe(true);
        await expect(itemEl(page, 'h')).toBeVisible();
        await expect(rowBtn(page, '隠した', 'visible')).toHaveAttribute('aria-pressed', 'false');
        expect(await page.evaluate(() => (window as any).__ro.layers[1].visible)).toBe(false);   // 渡した中身は書き換えない（画面の中だけ）
        const vp = (await page.locator('.canvas-viewport').boundingBox())!;
        const hbx = (await itemEl(page, 'h').boundingBox())!;
        expect(Math.abs(hbx.x + hbx.width / 2 - (vp.x + vp.width / 2))).toBeLessThan(2);
        // 目で隠す・見せる（キーボードの Space でも）
        await rowBtn(page, '隠した', 'visible').click();
        await expect(itemEl(page, 'h')).toBeHidden();
        await rowBtn(page, '背景', 'visible').focus();
        await page.keyboard.press('Space');
        await expect(itemEl(page, 'a')).toBeHidden();
        await expect(rowBtn(page, '背景', 'visible')).toBeFocused();
        await page.keyboard.press('Space');
        await expect(itemEl(page, 'a')).toBeVisible();
        // ファイルは変えない（保存しない）。渡した中身（layers の visible）も書き換えない
        expect(await saved(page)).toBeNull();
        expect(await page.evaluate(() => (window as any).__ro.layers.map((l: any) => l.visible))).toEqual([true, false]);
        expect(await page.evaluate(() => (window as any).FractalCanvas.isReadOnly())).toBe(true);
    });

    test('LY-AC-3: 検索から開いたもの（focusItem）が非表示のレイヤーにあれば、そのレイヤーを表示に戻して選ぶ（1 回の undo）。ロックのレイヤーのものは真ん中に出すだけで選ばない', async ({ page }) => {
        await setup(page, canvasOf([
            shape('a', 0, 0), { ...sticky('h', 1600, 1200, '当たった付箋'), layer: 'L2' }, { ...shape('k', -1400, 900), layer: 'L3' },
        ], [{ id: 'he', from: 'a', to: 'h', label: '当たった線', layer: 'L2' }], [lay('L1', '背景'), lay('L2', '隠した', { visible: false }), lay('L3', '固定', { locked: true })]));
        await expect(itemEl(page, 'h')).toBeHidden();
        expect(await page.evaluate(() => (window as any).FractalCanvas.focusItem('h'))).toBe(true);
        await expect(itemEl(page, 'h')).toBeVisible();
        expect(await selection(page)).toEqual({ items: ['h'], edges: [] });
        await expect.poll(async () => (await saved(page))?.layers?.[1]).toMatchObject({ id: 'L2', visible: true });
        await expect(rowBtn(page, '隠した', 'visible')).toHaveAttribute('aria-pressed', 'false');
        // 真ん中に出ている
        const vp = (await page.locator('.canvas-viewport').boundingBox())!;
        const hb = (await itemEl(page, 'h').boundingBox())!;
        expect(Math.abs(hb.x + hb.width / 2 - (vp.x + vp.width / 2))).toBeLessThan(2);
        expect(Math.abs(hb.y + hb.height / 2 - (vp.y + vp.height / 2))).toBeLessThan(2);
        expect(await rootFocused(page)).toBe(true);
        // 表示に戻したのは 1 回の undo
        await page.keyboard.press(`${MOD}+z`);
        await expect.poll(async () => (await saved(page))?.layers?.[1]?.visible).toBe(false);
        await expect(itemEl(page, 'h')).toBeHidden();
        // 非表示のレイヤーの線も同じ（線を選ぶ）
        expect(await page.evaluate(() => (window as any).FractalCanvas.focusItem('he'))).toBe(true);
        await expect(page.locator('.canvas-edge[data-edge-id="he"]')).toHaveCount(1);
        expect(await selection(page)).toEqual({ items: [], edges: ['he'] });
        // ロックのレイヤーのもの: 真ん中に出すが選ばない（ロックは外さない）
        expect(await page.evaluate(() => (window as any).FractalCanvas.focusItem('k'))).toBe(true);
        expect(await selection(page)).toEqual({ items: [], edges: [] });
        const kb = (await itemEl(page, 'k').boundingBox())!;
        expect(Math.abs(kb.x + kb.width / 2 - (vp.x + vp.width / 2))).toBeLessThan(2);
        expect((await saved(page)).layers[2].locked).toBe(true);
    });
});
