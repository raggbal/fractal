/**
 * canvas-type-to-edit.spec.ts — キャンバス: 選んだまま文字を打つと、そのまま書き始める（spec 20261208-1200-canvas-type-to-edit）
 *
 * - TTE-AC-1（D1）: 文字を持つもの（付箋・テキスト・図形・UML の図形 — クラスは名前の区画・フレームの名前）を 1 つ選んで、修飾キー
 *   （Cmd / Ctrl / Alt）の無い文字のキーを打つと書き始め（カーソルは末尾）、打った文字が今の文字の末尾に足される。日本語の変換
 *   （IME — CDP の Input.imeSetComposition / insertText で再現）も最初の文字から変換が始まり、確定した文字が末尾に入る（最初の文字が
 *   消えない）。変換中の Enter・Esc では書き始めない（L-20261202-ime-composition-ends-edit）。ツールバー・図形の一覧で置いた直後も
 *   同じ（押したボタンに focus を残さない）。変換の途中にその item を押す・パン・ズームしても、変換中の文字は item の文字の末尾のまま
 * - TTE-AC-2（D2）: スペースはパン・Delete / Backspace は消す・Enter は今までどおり書き始める・L は線を引くモード（IME を通らない L —
 *   IME が受けた L はほかの文字と同じく変換: ピンインの lai など）。Cmd / Ctrl / Alt と一緒の文字・2 つ以上を選んでいる・読み取り専用・
 *   ロックのレイヤー・リンクカード / 画像 / ファイルのカードでは書き始めない（キーは外へ通す — L-20261202-key-routing-across-panes）。
 *   変換の途中でロック・非表示になったレイヤーの item には書かない（外の変更で読み直したら変換中の文字は捨てる）
 *
 * 選んでいる間の focus は root の shadow の中の見えない受け口（.canvas-type-receiver — contenteditable。編集できない所に focus が
 * あると IME が働かない）。document.activeElement は root のまま。
 * ハーネス: test/build-standalone-canvas.js → test/html/standalone-canvas.html（本物の canvas.js / canvas-render.js / canvas-model.js・
 * 本物の ja の i18n の表）。保存は hostBridge.saveCanvas を本番と同じ経路で通す。
 */
import { test, expect, Page, CDPSession } from '@playwright/test';

const MOD = process.platform === 'darwin' ? 'Meta' : 'Control';
type P = { x: number; y: number };

async function setup(page: Page, data: unknown) {
    await page.goto('/standalone-canvas.html');
    await page.waitForFunction(() => (window as any).__testApi?.ready);
    await page.evaluate((d) => { (window as any).__testApi.initCanvas(d); }, data as any);
}

const saved = (page: Page) => page.evaluate(() => (window as any).__testApi.getSaved());
const doc = (page: Page) => page.evaluate(() => (window as any).FractalCanvas.getDoc());
const view = (page: Page) => page.evaluate(() => (window as any).FractalCanvas.getView());
const selection = (page: Page): Promise<{ items: string[]; edges: string[] }> => page.evaluate(() => (window as any).FractalCanvas.getSelection());
const itemOf = async (page: Page, id: string) => (await doc(page)).items.find((i: any) => i.id === id) || null;
const textOf = async (page: Page, id: string) => (await itemOf(page, id))?.text;
const rootFocused = (page: Page) => page.evaluate(() => document.activeElement === document.querySelector('.canvas-root'));
const editingCount = (page: Page) => page.locator('.canvas-item--editing').count();
const lineTool = (page: Page) => page.locator('[data-canvas-action="line-tool"]');

/** 書いている欄（クラスは名前の区画・フレームは名前） */
const editor = (page: Page, id: string, sel = '.canvas-item-text') => page.locator(`.canvas-item[data-id="${id}"].canvas-item--editing ${sel}`);

/** 受け口（root の shadow の中）の状態: focus・編集できるか・中身・見えるか・画面の位置 */
const receiver = (page: Page) => page.evaluate(() => {
    const root = document.querySelector('.canvas-root') as HTMLElement;
    const sr = root.shadowRoot;
    const rx = sr ? sr.querySelector('.canvas-type-receiver') as HTMLElement | null : null;
    if (!sr || !rx) { return { exists: false, focused: false, editable: false, text: '', visible: false, x: NaN, y: NaN, h: NaN }; }
    const b = rx.getBoundingClientRect();
    return {
        exists: true, focused: sr.activeElement === rx, editable: rx.getAttribute('contenteditable') === 'true',
        text: rx.textContent || '', visible: rx.style.opacity === '1', x: b.left, y: b.top, h: b.height,
    };
});

/** item の文字の末尾（最後の 1 文字の右）の画面の位置 */
const textEnd = (page: Page, id: string) => page.evaluate((iid) => {
    const t = document.querySelector(`.canvas-item[data-id="${iid}"] .canvas-item-text`) as HTMLElement;
    const n = t.lastChild as Text;
    const r = document.createRange();
    r.setStart(n, n.data.length - 1);
    r.setEnd(n, n.data.length);
    const rects = r.getClientRects();
    const b = rects[rects.length - 1];
    return { x: b.right, y: b.top, bottom: b.bottom };
}, id);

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

async function clickItem(page: Page, id: string, shift = false) {
    await page.locator(`.canvas-item[data-id="${id}"]`).click({ modifiers: shift ? ['Shift'] : [] });
}
/** フレームは名前の所で選ぶ（枠の中は下の item へ通す） */
async function clickFrame(page: Page, id: string) {
    await page.locator(`.canvas-item[data-id="${id}"] .canvas-frame-label`).click();
}
/** 線の真ん中（正典 CanvasRender.edgeMidpoint）をクリックする */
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

// ── IME（CDP: keydown 229 → 変換中の文字 → 確定 — outliner-table-select-mode.spec.ts と同じ再現） ──

/** IME が受けたキーの keydown（keyCode 229）。変換中に送れば変換中のキー（isComposing） */
async function imeKey(client: CDPSession, code: string, key = 'Process') {
    await client.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', windowsVirtualKeyCode: 229, nativeVirtualKeyCode: 229, key, code });
    await client.send('Input.dispatchKeyEvent', { type: 'keyUp', windowsVirtualKeyCode: 229, nativeVirtualKeyCode: 229, key, code });
}
const imeCompose = (client: CDPSession, text: string) => client.send('Input.imeSetComposition', { text, selectionStart: text.length, selectionEnd: text.length });
const imeCommit = (client: CDPSession, text: string) => client.send('Input.insertText', { text });

/**
 * 1 行目: 付箋・テキスト・四角・ユースケース・クラス（3 つの区画）/ 2 行目: フレーム・リンクカード・画像・ファイルのカード・知らない種類。
 * 線は s → p
 */
const board = () => ({
    version: 3, id: 'c', title: '',
    items: [
        { id: 's', type: 'sticky', x: 40, y: 120, w: 160, h: 120, text: 'S', color: 'yellow' },
        { id: 't', type: 'text', x: 240, y: 140, w: 160, h: 40, text: 'T' },
        { id: 'p', type: 'shape', x: 440, y: 120, w: 160, h: 100, shape: 'rect', color: 'blue', text: 'P' },
        { id: 'u', type: 'shape', x: 640, y: 120, w: 160, h: 90, shape: 'uml-usecase', color: 'green', text: 'U' },
        { id: 'c', type: 'shape', x: 840, y: 100, w: 200, h: 150, shape: 'uml-class', color: 'blue', text: 'C', sections: ['C', '- x: int', '+ run()'] },
        { id: 'f', type: 'frame', x: 40, y: 400, w: 220, h: 160, text: 'F' },
        { id: 'l', type: 'link', x: 290, y: 420, w: 200, h: 104, link: 'fractal://note/notes/md/m1' },
        { id: 'i', type: 'image', x: 520, y: 420, w: 100, h: 80, src: 'images/none.png' },
        { id: 'd', type: 'file', x: 650, y: 440, w: 180, h: 64, src: 'files/a.pdf', name: 'a.pdf', size: 1200 },
        { id: 'x', type: 'hologram', x: 860, y: 420, w: 120, h: 90 },
    ],
    edges: [{ id: 'e1', from: 's', to: 'p' }],
});
/** 何も無い所（world — 1 行目と 2 行目の間。ミニマップ・レイヤーの一覧にもかからない） */
const EMPTY: P = { x: 700, y: 320 };

test.describe('canvas: 選んだまま文字を打つと書き始める（spec 20261208-1200-canvas-type-to-edit）', () => {
    test('TTE-AC-1: 付箋・テキスト・図形・UML の図形・クラス（名前の区画）・フレームを 1 つ選んで a を打つと書き始め、元の文字の末尾に a が足される（カーソルは末尾 — 続けて打てる）。Esc で決めると 1 回の undo。打った文字は外へ流さない', async ({ page }) => {
        await setup(page, board());
        await recordWindowKeys(page);
        const cases: Array<[string, () => Promise<void>, string]> = [
            ['s', () => clickItem(page, 's'), '.canvas-item-text'],
            ['t', () => clickItem(page, 't'), '.canvas-item-text'],
            ['p', () => clickItem(page, 'p'), '.canvas-item-text'],
            ['u', () => clickItem(page, 'u'), '.canvas-item-text'],
            ['c', () => clickItem(page, 'c'), '.canvas-class-section[data-section="0"]'],
            ['f', () => clickFrame(page, 'f'), '.canvas-frame-label'],
        ];
        for (const [id, select, sel] of cases) {
            const before = await textOf(page, id);
            await select();
            expect((await selection(page)).items).toEqual([id]);
            expect(await editingCount(page)).toBe(0);
            // 打つ前から受け口に focus（document.activeElement は canvas のまま — Delete・矢印・Cmd+Z もそのまま効く）
            expect(await receiver(page)).toMatchObject({ focused: true, editable: true, text: '' });
            expect(await rootFocused(page)).toBe(true);
            await page.keyboard.press('a');
            await expect(editor(page, id, sel)).toBeFocused();
            await expect(editor(page, id, sel)).toHaveText(before + 'a');
            await page.keyboard.type('b');   // カーソルは末尾
            await expect(editor(page, id, sel)).toHaveText(before + 'ab');
            await page.keyboard.press('Escape');
            expect(await editingCount(page)).toBe(0);
            await expect.poll(() => textOf(page, id)).toBe(before + 'ab');
            expect((await selection(page)).items).toEqual([id]);   // 書き終えても選んだまま
            await page.keyboard.press(`${MOD}+z`);   // 書き始めてから決めるまでが 1 回の undo
            await expect.poll(() => textOf(page, id)).toBe(before);
        }
        // クラスは名前の区画だけ（属性・操作の区画はそのまま）
        expect((await itemOf(page, 'c')).sections).toEqual(['C', '- x: int', '+ run()']);
        // 大文字（Shift）・数字・記号も文字のキー
        await clickItem(page, 's');
        await page.keyboard.press('Shift+K');
        await page.keyboard.type('9?');
        await expect(editor(page, 's')).toHaveText('SK9?');
        await page.keyboard.press('Escape');
        await expect.poll(async () => (await saved(page))?.items?.find((i: any) => i.id === 's')?.text).toBe('SK9?');
        // 打った文字・canvas が処理したキーは外へ流さない
        expect(await winKeys(page)).toEqual([]);
    });

    test('TTE-AC-1: 日本語の変換（IME）を選んだまま始めても最初の文字から変換が始まり（変換中の文字は item の文字の末尾に見える）、確定した文字が末尾に入って書き始める（最初の文字が消えない）。変換中の Enter・Esc では書き始めない・選択を外さない。やめた変換は何も変えない。クラスは名前の区画', async ({ page }) => {
        await setup(page, board());
        await recordWindowKeys(page);
        const client = await page.context().newCDPSession(page);
        await clickItem(page, 's');
        // 変換を始めるキー（keyCode 229）: まだ書き始めない（変換の途中で focus を動かすと IME が変換をやめる）
        await imeKey(client, 'KeyK');
        expect(await editingCount(page)).toBe(0);
        expect((await receiver(page)).focused).toBe(true);
        await imeCompose(client, 'k');
        await imeCompose(client, 'か');
        await imeCompose(client, 'かん');
        // 変換中の文字は受け口に入り、付箋の文字の末尾に続いて見える
        const r = await receiver(page);
        expect(r).toMatchObject({ focused: true, text: 'かん', visible: true });
        const end = await textEnd(page, 's');
        expect(Math.abs(r.x - end.x)).toBeLessThan(2);
        expect(r.y).toBeGreaterThan(end.y - r.h);
        expect(r.y).toBeLessThan(end.bottom);
        expect(await textOf(page, 's')).toBe('S');
        // 変換中の Enter・Esc（IME のもの）: 書き始めない・選択を外さない
        await imeKey(client, 'Enter', 'Enter');
        await imeKey(client, 'Escape', 'Escape');
        expect(await editingCount(page)).toBe(0);
        expect((await selection(page)).items).toEqual(['s']);
        // 確定: 書き始め、確定した文字が末尾に入る。続けて打てる（次の変換は書いている欄で）
        await imeCommit(client, '漢');
        await expect(editor(page, 's')).toBeFocused();
        await expect(editor(page, 's')).toHaveText('S漢');
        expect(await receiver(page)).toMatchObject({ focused: false, visible: false });
        await imeKey(client, 'KeyJ');
        await imeCompose(client, 'じ');
        await imeCommit(client, '字');
        await page.keyboard.type('x');
        await expect(editor(page, 's')).toHaveText('S漢字x');
        await page.keyboard.press('Escape');
        await expect.poll(() => textOf(page, 's')).toBe('S漢字x');
        // 選んだまま受け口に戻り、変換の文字は残さない
        await expect.poll(async () => (await receiver(page)).text).toBe('');
        expect((await receiver(page)).focused).toBe(true);
        await page.keyboard.press(`${MOD}+z`);
        await expect.poll(() => textOf(page, 's')).toBe('S');

        // やめた変換（変換中の文字を消した）: 書き始めない・何も変えない
        await imeKey(client, 'KeyA');
        await imeCompose(client, 'あ');
        await imeCompose(client, '');
        expect(await editingCount(page)).toBe(0);
        expect(await textOf(page, 's')).toBe('S');
        expect(await receiver(page)).toMatchObject({ focused: true, visible: false });

        // クラスは名前の区画に入る
        await clickItem(page, 'c');
        await imeKey(client, 'KeyN');
        await imeCompose(client, 'な');
        await imeCommit(client, '名');
        await expect(editor(page, 'c', '.canvas-class-section[data-section="0"]')).toHaveText('C名');
        await page.keyboard.press('Escape');
        await expect.poll(async () => (await itemOf(page, 'c')).sections).toEqual(['C名', '- x: int', '+ run()']);
        // 変換のキーは外へ流さない（書いている間と同じ）
        expect(await winKeys(page)).toEqual([]);
    });

    test('TTE-AC-1: keydown の無い文字の入力（絵文字の一覧・音声入力）も末尾に足して書き始める。変換の途中でほかを押しても・閉じても、変換していた文字は失わない（書き始めずに末尾へ — 1 回の undo）', async ({ page }) => {
        await setup(page, board());
        const client = await page.context().newCDPSession(page);
        await clickItem(page, 's');
        await imeCommit(client, '😀');
        await expect(editor(page, 's')).toBeFocused();
        await expect(editor(page, 's')).toHaveText('S😀');
        await page.keyboard.press('Escape');
        await expect.poll(() => textOf(page, 's')).toBe('S😀');
        // 変換の途中で何も無い所を押す: 押した所の操作（選択を外す）のまま、変換していた文字は付箋の末尾へ
        await imeKey(client, 'KeyK');
        await imeCompose(client, 'か');
        const empty = await screenOf(page, EMPTY);
        await page.mouse.click(empty.x, empty.y);
        await expect.poll(() => textOf(page, 's')).toBe('S😀か');
        expect(await editingCount(page)).toBe(0);
        expect((await selection(page)).items).toEqual([]);
        expect(await receiver(page)).toMatchObject({ focused: false, editable: false, visible: false });
        await page.keyboard.press(`${MOD}+z`);
        await expect.poll(() => textOf(page, 's')).toBe('S😀');
        // 変換の途中で閉じる（タブを閉じる・ほかのファイルへ）: 変換していた文字ごと保存する
        await clickItem(page, 's');
        await imeKey(client, 'KeyN');
        await imeCompose(client, 'に');
        await page.evaluate(() => (window as any).FractalCanvas.destroy());
        expect((await saved(page)).items.find((i: any) => i.id === 's').text).toBe('S😀に');
    });

    test('TTE-AC-1: ツールバーの四角・丸・ひし形・フレーム、ツールバーの「図形」で開いた一覧の見本をマウスで押して置いた直後も、最初のキーから変換が受け口で始まる（押したボタンに focus を残さない — 最初の文字がローマ字のまま入らない）', async ({ page }) => {
        await setup(page, { version: 3, id: 'c', title: '', items: [], edges: [] });
        await recordWindowKeys(page);
        const client = await page.context().newCDPSession(page);
        const tool = (sel: string) => page.locator(`.canvas-toolbar ${sel}`);
        const cases: Array<[string, () => Promise<void>, string, string]> = [
            ['rect', () => tool('[data-canvas-action="add-shape"][data-shape="rect"]').click(), '.canvas-item-text', ''],
            ['ellipse', () => tool('[data-canvas-action="add-shape"][data-shape="ellipse"]').click(), '.canvas-item-text', ''],
            ['diamond', () => tool('[data-canvas-action="add-shape"][data-shape="diamond"]').click(), '.canvas-item-text', ''],
            ['frame', () => tool('[data-canvas-action="add-frame"]').click(), '.canvas-frame-label', 'フレーム'],
            // 一覧を開いたツールバーの「図形」に focus があるまま、見本を押す（見本は押しても focus を取らない）
            ['hexagon', async () => {
                await tool('[data-canvas-action="shapes"]').click();
                await expect(tool('[data-canvas-action="shapes"]')).toBeFocused();
                await page.locator('.canvas-shape-tile[data-shape="hexagon"]').click();
            }, '.canvas-item-text', ''],
        ];
        for (const [shape, place, sel, before] of cases) {
            const n0 = (await doc(page)).items.length;
            await place();
            await expect.poll(async () => (await doc(page)).items.length).toBe(n0 + 1);
            const id = (await selection(page)).items[0];
            const it = await itemOf(page, id);
            expect(shape === 'frame' ? it.type : it.shape).toBe(shape);
            // 置いたものを選んだまま受け口に focus（document.activeElement は canvas — 押したボタンには残さない）
            expect(await receiver(page)).toMatchObject({ focused: true, editable: true, text: '' });
            expect(await rootFocused(page)).toBe(true);
            // 変換は最初のキーから受け口で（「しかく」の s をローマ字のまま入れない）
            await imeKey(client, 'KeyS');
            await imeCompose(client, 's');
            await imeCompose(client, 'し');
            await imeCompose(client, 'しか');
            expect(await editingCount(page)).toBe(0);
            expect(await receiver(page)).toMatchObject({ focused: true, text: 'しか', visible: true });
            await imeCommit(client, '四角');
            await expect(editor(page, id, sel)).toBeFocused();
            await expect(editor(page, id, sel)).toHaveText(before + '四角');
            await page.keyboard.press('Escape');
            await expect.poll(() => textOf(page, id)).toBe(before + '四角');
        }
        expect(await winKeys(page)).toEqual([]);
    });

    test('TTE-AC-1: 変換の途中にその item の文字の所を押しても選んだまま（変換していた文字は末尾へ — 1 回の undo）。そのまま押して動かせば動く', async ({ page }) => {
        await setup(page, board());
        const client = await page.context().newCDPSession(page);
        const textCenter = async () => {
            const b = (await page.locator('.canvas-item[data-id="s"] .canvas-item-text').boundingBox())!;
            return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
        };
        await clickItem(page, 's');
        await imeKey(client, 'KeyK');
        await imeCompose(client, 'かんじ');
        // 文字の所をクリック: 確定した文字は末尾へ、選んだまま（何も無い所の範囲選択にしない）・受け口に戻る
        let p = await textCenter();
        await page.mouse.click(p.x, p.y);
        await expect.poll(() => textOf(page, 's')).toBe('Sかんじ');
        expect((await selection(page)).items).toEqual(['s']);
        expect(await editingCount(page)).toBe(0);
        expect(await receiver(page)).toMatchObject({ focused: true, editable: true, text: '', visible: false });
        // 文字の所を押して動かす: 動く（確定した文字は末尾へ）
        await imeKey(client, 'KeyN');
        await imeCompose(client, 'に');
        const v = await view(page);
        p = await textCenter();
        await page.mouse.move(p.x, p.y);
        await page.mouse.down();
        await page.mouse.move(p.x + 40, p.y + 30, { steps: 4 });
        await page.mouse.up();
        await expect.poll(() => itemOf(page, 's')).toMatchObject({ x: 40 + Math.round(40 / v.scale), y: 120 + Math.round(30 / v.scale), text: 'Sかんじに' });
        expect((await selection(page)).items).toEqual(['s']);
        // 足した文字と動かしたのは別の 1 歩（動かした分 → 足した文字の順に戻る）
        await page.keyboard.press(`${MOD}+z`);
        await expect.poll(() => itemOf(page, 's')).toMatchObject({ x: 40, y: 120, text: 'Sかんじに' });
        await page.keyboard.press(`${MOD}+z`);
        await expect.poll(() => textOf(page, 's')).toBe('Sかんじ');
    });

    test('TTE-AC-1: 変換の途中にホイールでパン・ピンチでズームしても、変換中の文字は item の文字の末尾に付いていく（字の大きさも倍率に合わせる）。確定は今までどおり末尾へ', async ({ page }) => {
        await setup(page, board());
        const client = await page.context().newCDPSession(page);
        await clickItem(page, 's');
        await imeKey(client, 'KeyK');
        await imeCompose(client, 'かん');
        const follows = async () => {
            const r = await receiver(page);
            const end = await textEnd(page, 's');
            expect(r).toMatchObject({ focused: true, text: 'かん', visible: true });
            expect(Math.abs(r.x - end.x)).toBeLessThan(2);
            expect(r.y).toBeGreaterThan(end.y - r.h);
            expect(r.y).toBeLessThan(end.bottom);
            const fs = await page.evaluate(() => {
                const rx = document.querySelector('.canvas-root')!.shadowRoot!.querySelector('.canvas-type-receiver') as HTMLElement;
                const t = document.querySelector('.canvas-item[data-id="s"] .canvas-item-text') as HTMLElement;
                return { rx: parseFloat(rx.style.fontSize), text: parseFloat(getComputedStyle(t).fontSize), scale: (window as any).FractalCanvas.getView().scale };
            });
            expect(fs.rx).toBeCloseTo(fs.text * fs.scale, 3);
        };
        await follows();
        // ホイールでパン（右へ 50・上へ 60）
        const vp = (await page.locator('.canvas-viewport').boundingBox())!;
        const v0 = await view(page);
        await page.mouse.move(vp.x + vp.width / 2, vp.y + vp.height / 2);
        await page.mouse.wheel(-50, 60);
        await expect.poll(() => view(page)).toMatchObject({ x: v0.x + 50, y: v0.y - 60 });
        await follows();
        // ピンチ（Mac のトラックパッド = ctrlKey 付きの wheel）で縮める
        await page.evaluate(({ x, y }) => {
            document.querySelector('.canvas-viewport')!.dispatchEvent(new WheelEvent('wheel', { deltaY: 100, ctrlKey: true, clientX: x, clientY: y, bubbles: true, cancelable: true }));
        }, { x: vp.x + vp.width / 2, y: vp.y + vp.height / 2 });
        await expect.poll(async () => (await view(page)).scale).toBeCloseTo(v0.scale * 0.8, 5);
        await follows();
        await imeCommit(client, '漢');
        await expect(editor(page, 's')).toHaveText('S漢');
    });

    test('TTE-AC-2（2026-12-17 ユーザー指摘）: 文字の無い付箋・テキスト・図形（四角・丸・ひし形）を選んで Enter で書き始めると、空のままでもカーソルの見える幅がある（図形の文字の欄は真ん中寄せ — 前は幅 0 でカーソルが描かれず、編集が終わったように見えた）。打って全部消した後も同じ', async ({ page }) => {
        const kinds: Array<[string, any]> = [
            ['sticky', { type: 'sticky', w: 160, h: 120, color: 'yellow' }],
            ['text', { type: 'text', w: 200, h: 40 }],
            ['rect', { type: 'shape', shape: 'rect', w: 160, h: 100, color: 'blue' }],
            ['ellipse', { type: 'shape', shape: 'ellipse', w: 160, h: 100, color: 'blue' }],
            ['diamond', { type: 'shape', shape: 'diamond', w: 160, h: 100, color: 'blue' }],
        ];
        for (const [kind, base] of kinds) {
            await setup(page, { version: 3, id: 'c', title: '', items: [{ id: 'x', x: 200, y: 160, text: '', ...base }], edges: [] });
            await page.evaluate(() => (window as any).FractalCanvas.focusItem('x'));
            await page.keyboard.press('Enter');
            const ed = page.locator('.canvas-item--editing .canvas-item-text');
            await expect(ed, kind).toBeFocused();
            const width = () => ed.evaluate((el) => el.getBoundingClientRect().width);
            expect(await width(), `${kind}: Enter の直後`).toBeGreaterThanOrEqual(2);
            await page.keyboard.type('ab');
            await page.keyboard.press('Backspace');
            await page.keyboard.press('Backspace');
            await expect(ed, kind).toBeFocused();
            expect(await width(), `${kind}: 全部消した後`).toBeGreaterThanOrEqual(2);
            await page.keyboard.press('Escape');
        }
    });

    test('TTE-AC-2: 選んだままでも、スペースはパン（書き始めない — IME が先に受けるスペースも）・Delete / Backspace は選んだものを消す・Enter は今までどおり書き始める（カーソルは末尾）・Esc は選択を外す・L は線を引くモード（IME を通らない L。IME が受けた L はほかの文字と同じく変換として末尾に入る — ピンインの lai → 来）', async ({ page }) => {
        await setup(page, board());
        await recordWindowKeys(page);
        const client = await page.context().newCDPSession(page);
        await clickItem(page, 's');
        // スペースを押したままドラッグ: パン（書き始めない・文字も入らない）
        const v0 = await view(page);
        await page.keyboard.down(' ');
        await expect(page.locator('.canvas-root')).toHaveClass(/canvas-root--space/);
        const a = await screenOf(page, EMPTY);
        await page.mouse.move(a.x, a.y);
        await page.mouse.down();
        await page.mouse.move(a.x + 40, a.y + 30, { steps: 4 });
        await page.mouse.up();
        await page.keyboard.up(' ');
        expect(await view(page)).toMatchObject({ x: v0.x + 40, y: v0.y + 30 });
        expect(await editingCount(page)).toBe(0);
        expect(await textOf(page, 's')).toBe('S');
        expect((await selection(page)).items).toEqual(['s']);
        // IME が先に受けるスペース（Windows の IME など — 変換していないときも keyCode 229）もパン。IME が入れる全角の空白で書き始めない
        const space = { windowsVirtualKeyCode: 229, nativeVirtualKeyCode: 229, key: 'Process', code: 'Space' };
        await client.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...space });
        await expect(page.locator('.canvas-root')).toHaveClass(/canvas-root--space/);
        await imeCommit(client, '　');
        await client.send('Input.dispatchKeyEvent', { type: 'keyUp', ...space });
        await expect(page.locator('.canvas-root')).not.toHaveClass(/canvas-root--space/);
        expect(await editingCount(page)).toBe(0);
        expect(await textOf(page, 's')).toBe('S');
        expect(await receiver(page)).toMatchObject({ focused: true, text: '' });
        // Delete・Backspace: 消す（1 回の undo で戻る）
        for (const key of ['Delete', 'Backspace']) {
            await clickItem(page, 's');
            await page.keyboard.press(key);
            await expect.poll(() => itemOf(page, 's')).toBeNull();
            expect(await editingCount(page)).toBe(0);
            await page.keyboard.press(`${MOD}+z`);
            await expect.poll(() => textOf(page, 's')).toBe('S');
        }
        // Enter: 今までどおり書き始める（カーソルは末尾・何も足さない）
        await clickItem(page, 's');
        await page.keyboard.press('Enter');
        await expect(editor(page, 's')).toBeFocused();
        await expect(editor(page, 's')).toHaveText('S');
        await page.keyboard.type('e');
        await expect(editor(page, 's')).toHaveText('Se');
        await page.keyboard.press('Escape');
        await expect.poll(() => textOf(page, 's')).toBe('Se');
        // Esc: 選択を外す（受け口からも外れる — 続けて打っても書き始めない）
        await page.keyboard.press('Escape');
        expect((await selection(page)).items).toEqual([]);
        expect(await receiver(page)).toMatchObject({ focused: false, editable: false });
        expect(await rootFocused(page)).toBe(true);
        // L: 線を引くモード（L を文字にしない）
        await clickItem(page, 's');
        await page.keyboard.press('l');
        await expect(lineTool(page)).toHaveAttribute('aria-pressed', 'true');
        expect(await editingCount(page)).toBe(0);
        await page.keyboard.press('l');
        await expect(lineTool(page)).toHaveAttribute('aria-pressed', 'false');
        // モードの間は選んだまま打っても書き始めない（受け口から外れる — 文字のキーは外へ通す）。Esc でやめると、また選んだまま書き始められる
        await page.keyboard.press('l');
        await expect(lineTool(page)).toHaveAttribute('aria-pressed', 'true');
        expect((await receiver(page)).focused).toBe(false);
        await page.keyboard.press('a');
        expect(await editingCount(page)).toBe(0);
        await page.keyboard.press('Escape');
        await expect(lineTool(page)).toHaveAttribute('aria-pressed', 'false');
        expect((await receiver(page)).focused).toBe(true);
        await page.keyboard.press('a');
        await expect(editor(page, 's')).toHaveText('Sea');
        await page.keyboard.press('Escape');
        await expect.poll(() => textOf(page, 's')).toBe('Sea');
        // IME が受けた L（keyCode 229 — ピンインの lai・かな入力の「り」: 文字を打とうとしている）は線を引くモードにしない。ほかの文字と同じく
        // 受け口で変換が始まり、確定した文字が末尾に入る（最初の l を落とさない）。key が 'Process' の環境（Windows）も 'l' の環境（macOS）も
        let want = 'Sea';
        for (const mac of [false, true]) {
            expect((await receiver(page)).focused).toBe(true);
            await imeKey(client, 'KeyL', mac ? 'l' : 'Process');
            await imeCompose(client, 'l');
            await imeKey(client, 'KeyA', mac ? 'a' : 'Process');
            await imeCompose(client, 'la');
            await imeKey(client, 'KeyI', mac ? 'i' : 'Process');
            await imeCompose(client, 'lai');
            await expect(lineTool(page)).toHaveAttribute('aria-pressed', 'false');
            expect(await editingCount(page)).toBe(0);
            expect(await receiver(page)).toMatchObject({ focused: true, text: 'lai', visible: true });
            await imeCommit(client, '来');
            want += '来';
            await expect(editor(page, 's')).toHaveText(want);
            await page.keyboard.press('Escape');
            await expect.poll(() => textOf(page, 's')).toBe(want);
        }
        await expect(lineTool(page)).toHaveAttribute('aria-pressed', 'false');
        // 外へ通したのはスペース（今までどおり止めない — IME が受けたスペースも）・選択を外した Esc・線を引くモードの間の a だけ
        expect(await winKeys(page)).toEqual([' ', 'Process', 'Escape', 'a']);
    });

    test('TTE-AC-2: Cmd / Ctrl / Alt と一緒の文字・2 つ以上を選んでいる（線と一緒も）・読み取り専用では書き始めない（キーは外へ通す・中身は変わらない。読み取り専用では受け口に focus を置かない — IME も始まらない）', async ({ page }) => {
        await setup(page, board());
        await recordWindowKeys(page);
        const client = await page.context().newCDPSession(page);
        await clickItem(page, 's');
        await page.keyboard.press(`${MOD}+b`);
        await page.keyboard.press('Control+k');
        await page.keyboard.press('Alt+a');
        await page.waitForTimeout(150);
        expect(await editingCount(page)).toBe(0);
        expect(await textOf(page, 's')).toBe('S');
        expect(await receiver(page)).toMatchObject({ focused: true, text: '' });   // 受け口にも入れない
        expect(await winKeys(page)).toEqual([`${MOD}+b`, 'Control+k', 'Alt+a']);
        // 2 つ以上: 書き始めない・受け口から外れる（IME を働かせない — キーはそのまま外へ）
        await recordWindowKeys(page);
        await clickItem(page, 'p', true);
        expect((await selection(page)).items.sort()).toEqual(['p', 's']);
        expect(await receiver(page)).toMatchObject({ focused: false, editable: false });
        await page.keyboard.press('a');
        // 付箋と線
        const empty = await screenOf(page, EMPTY);
        await page.mouse.click(empty.x, empty.y);
        await clickItem(page, 's');
        await clickEdge(page, 'e1', true);
        expect(await selection(page)).toEqual({ items: ['s'], edges: ['e1'] });
        expect((await receiver(page)).focused).toBe(false);
        await page.keyboard.press('a');
        await page.waitForTimeout(150);
        expect(await editingCount(page)).toBe(0);
        expect(await winKeys(page)).toEqual(['a', 'a']);
        expect((await doc(page)).items.map((i: any) => i.text || '')).toEqual(board().items.map((i: any) => i.text || ''));

        // 読み取り専用（この版より新しい version）: 文字のキーも変換も何もしない（キーは外へ通す）
        await setup(page, { ...board(), version: 99 });
        await recordWindowKeys(page);
        await clickItem(page, 's');
        expect((await selection(page)).items).toEqual(['s']);
        expect(await receiver(page)).toMatchObject({ focused: false, editable: false });
        await page.keyboard.press('a');
        await imeKey(client, 'KeyK');
        await imeCompose(client, 'か');
        await imeCommit(client, 'か');
        await page.waitForTimeout(150);
        expect(await editingCount(page)).toBe(0);
        expect(await textOf(page, 's')).toBe('S');
        expect(await saved(page)).toBeNull();
        expect((await winKeys(page))[0]).toBe('a');

        // 対照: 書ける canvas なら同じ付箋で書き始める
        await setup(page, board());
        await clickItem(page, 's');
        await page.keyboard.press('a');
        await expect(editor(page, 's')).toHaveText('Sa');
    });

    test('TTE-AC-2: リンクカード・画像・ファイルのカード・この版が知らない種類・ロックのレイヤーの付箋では書き始めない（受け口に focus を置かない — IME も始まらない。キーは外へ通す）。選んでいた付箋のレイヤーが外でロックになったら受け口からも外れる', async ({ page }) => {
        const layered = (locked: boolean) => ({
            ...board(),
            items: board().items.map((it: any) => (it.id === 's' ? { ...it, layer: 'L1' } : it))
                .concat([{ id: 'k', type: 'sticky', x: 240, y: 240, w: 140, h: 100, text: 'K', color: 'pink', layer: 'L2' }]),
            layers: [{ id: 'L1', name: '下', visible: true, locked }, { id: 'L2', name: '鍵', visible: true, locked: true }],
        });
        await setup(page, layered(false));
        await recordWindowKeys(page);
        const before = (await doc(page)).items;
        for (const id of ['l', 'i', 'd', 'x']) {
            await clickItem(page, id);
            expect((await selection(page)).items).toEqual([id]);
            expect(await receiver(page)).toMatchObject({ focused: false, editable: false });
            expect(await page.locator('[contenteditable]').count()).toBe(0);
            await page.keyboard.press('a');
            expect(await editingCount(page)).toBe(0);
        }
        // ロックのレイヤーの付箋: 押しても選べない（下の何も無い所に当たる）。打っても何もしない
        const kc = await screenOf(page, { x: 310, y: 290 });
        await page.mouse.click(kc.x, kc.y);
        expect((await selection(page)).items).toEqual([]);
        await page.keyboard.press('a');
        await page.waitForTimeout(150);
        expect(await editingCount(page)).toBe(0);
        expect(await winKeys(page)).toEqual(['a', 'a', 'a', 'a', 'a']);
        expect((await doc(page)).items).toEqual(before);
        expect(await saved(page)).toBeNull();

        // 選んでいた付箋のレイヤーが外の変更でロックになった: 選択が外れ、受け口からも外れる（打っても書き始めない・外へ通す）
        await clickItem(page, 's');
        expect((await receiver(page)).focused).toBe(true);
        await page.evaluate((c) => (window as any).__testApi.sendHostMessage({ type: 'updateData', content: c }), JSON.stringify(layered(true)));
        await expect.poll(async () => (await selection(page)).items).toEqual([]);
        expect(await receiver(page)).toMatchObject({ focused: false, editable: false });
        await recordWindowKeys(page);
        await page.keyboard.press('a');
        await page.waitForTimeout(150);
        expect(await editingCount(page)).toBe(0);
        expect(await textOf(page, 's')).toBe('S');
        expect(await winKeys(page)).toEqual(['a']);
    });

    // spec 20261215-1541-mcp-canvas-write D4 で外の変更の所を改めた（前の期待: 外の変更でロック・非表示になったら選択も受け口も外れて変換中の文字を消し、確定しても・
    // 閉じても付箋に書かない。ほかの item を動かした外の変更でも変換中の文字は捨てる — 外の変更が来ると読み直していたため）。今は入力中は画面を書き換えない:
    // 変換は続き、確定した文字は付箋に入り（打ったときに見えていた付箋 — 消さない）、書き終えたら外の変更が出る。一覧の鍵（画面の操作）は今までどおり
    test('TTE-AC-2: 変換の途中で付箋のレイヤーが外の変更でロック・非表示になっても変換は続き、確定した文字・閉じたときの変換中の文字は付箋に入り、書き終えたら外の変更が出る（入力中は画面を書き換えない — spec 20261215-1541 D4）。ほかの item を動かした外の変更でも変換中の文字は捨てない。一覧の鍵でロックしたときは確定した文字も、閉じたときの変換中の文字も付箋に書かない（ロックのレイヤーは書けない）', async ({ page }) => {
        const layered = (l1: { locked?: boolean; visible?: boolean } = {}, moveT = false) => ({
            ...board(),
            items: board().items.map((it: any) => (it.id === 's' ? { ...it, layer: 'L1' } : moveT && it.id === 't' ? { ...it, x: it.x + 10 } : it)),
            layers: [{ id: 'L1', name: '下', visible: l1.visible !== false, locked: !!l1.locked }, { id: 'L2', name: '上', visible: true, locked: false }],
        });
        const update = (c: unknown) => page.evaluate((s) => (window as any).__testApi.sendHostMessage({ type: 'updateData', content: s }), JSON.stringify(c));
        const savedS = async () => (await saved(page))?.items?.find((i: any) => i.id === 's')?.text;
        const lockBtn = () => page.locator('.canvas-layers .canvas-layer-row')
            .filter({ has: page.locator('.canvas-layer-name', { hasText: /^下$/ }) }).locator('[data-layer-action="lock"]');
        const startComposing = async () => {
            const client = await page.context().newCDPSession(page);
            await clickItem(page, 's');
            expect((await receiver(page)).focused).toBe(true);
            await imeKey(client, 'KeyK');
            await imeCompose(client, 'かん');
            expect(await receiver(page)).toMatchObject({ focused: true, text: 'かん', visible: true });
            return client;
        };

        // 外の変更でロック・非表示（D4）: 変換は続く（選んだまま・受け口に変換中の文字）。確定した文字は付箋に入り、書き終えたら外の変更が出る
        // （付箋はロック・非表示のレイヤー — 文字も残る・選択は外れる）。閉じても変換中の文字は付箋に残り、閉じたときの保存は外の変更と両方
        for (const l1 of [{ locked: true }, { visible: false }]) {
            const layerAfter = l1.locked ? { id: 'L1', locked: true } : { id: 'L1', visible: false };
            for (const end of ['commit', 'destroy'] as const) {
                await setup(page, layered());
                const client = await startComposing();
                await update(layered(l1));
                expect(await receiver(page)).toMatchObject({ focused: true, text: 'かん', visible: true });
                expect((await selection(page)).items).toEqual(['s']);
                if (end === 'commit') {
                    await imeCommit(client, '漢');
                    await expect(editor(page, 's')).toHaveText('S漢');
                    await page.keyboard.press('Escape');
                    await expect.poll(async () => (await doc(page)).layers[0]).toMatchObject(layerAfter);
                    expect(await textOf(page, 's')).toBe('S漢');
                    await expect.poll(async () => (await selection(page)).items).toEqual([]);
                    await expect.poll(savedS).toBe('S漢');
                } else {
                    await page.evaluate(() => (window as any).FractalCanvas.destroy());
                    expect(await savedS()).toBe('Sかん');
                    expect((await saved(page)).layers[0]).toMatchObject(layerAfter);
                }
            }
        }

        // 外の変更（付箋のレイヤーはそのまま — ほかの item を動かした — D4）: 変換は続き（変換中の文字は捨てない）、確定した文字は付箋に入り、書き終えたら
        // 外の変更が出る（t が動く）。選んだまま
        await setup(page, layered());
        const client = await startComposing();
        await update(layered({}, true));
        expect(await receiver(page)).toMatchObject({ focused: true, text: 'かん', visible: true });
        expect((await itemOf(page, 't')).x).toBe(240);   // 入力中は画面を書き換えない
        await imeCommit(client, '漢');
        await expect(editor(page, 's')).toHaveText('S漢');
        await page.keyboard.press('Escape');
        await expect.poll(async () => (await itemOf(page, 't')).x).toBe(250);
        expect(await textOf(page, 's')).toBe('S漢');
        expect((await selection(page)).items).toEqual(['s']);
        await expect.poll(savedS).toBe('S漢');

        // 一覧の鍵でロック（一覧は押しても focus を取らない — 変換は続く）: 確定しても・閉じても付箋に書かない（ロックは保存する）
        for (const end of ['commit', 'destroy'] as const) {
            await setup(page, layered());
            const c2 = await startComposing();
            await lockBtn().click();
            await expect.poll(async () => (await selection(page)).items).toEqual([]);
            if (end === 'commit') {
                await imeCommit(c2, '漢');
                await page.waitForTimeout(150);
                expect(await textOf(page, 's')).toBe('S');
                expect(await editingCount(page)).toBe(0);
            }
            await page.evaluate(() => (window as any).FractalCanvas.destroy());
            expect((await saved(page)).layers[0]).toMatchObject({ id: 'L1', locked: true });
            expect(await savedS()).toBe('S');
        }
    });
});
