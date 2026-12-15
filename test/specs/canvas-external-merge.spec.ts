/**
 * canvas-external-merge.spec.ts — 画面で入力中・ドラッグ中・保存待ちに外の変更（AI の plugin・別の画面・同期）が来たとき（spec 20261215-1541-
 * mcp-canvas-write D4 / D5 / AC-4）
 *
 * MCW-AC-4: 入力中（付箋の文字・変換中）・ドラッグ中（移動）・保存待ちに外の変更が来ても、入力・動きは止まらず（画面を書き換えない）、送る中身には
 *   外の変更を重ね、終わってから外の変更が出る。どちらの変更も消えない。外の変更を取り込んだあとの undo・redo は自分の 1 歩だけを戻す（外の変更は
 *   戻さない — 正典 CanvasMerge.mergeCanvasText(その 1 歩の後, 前, 今)）。履歴は消さない。
 *
 * ハーネス: test/html/standalone-canvas.html（本物の canvas.js・canvas-model.js・canvas-merge.js — host は __testApi が記録するだけ。外の変更は
 *   host が送るのと同じ updateData { content, baseHash }）と、test/html/standalone-notes.html + 本物の host（handleNotesMessage + NotesFileManager —
 *   canvas-notes.spec.ts と同じ組み方。外の変更は一時フォルダのファイルを書き換えて host の watcher の道 reconcileExternalCanvasChange → postCanvasExternalUpdate）。
 *
 * 直す前に落ちることの確かめ（2026-12-15）: canvas.js の onExternalUpdate を前の読み直し（入力・動きをやめて読み直し、undo を消す）に戻すと、
 * このファイルの試験はすべて落ちる（動き・入力が止まる・画面の編集が消える・undo が押せない）。
 */
import { test, expect, Page, CDPSession } from '@playwright/test';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

const MOD = process.platform === 'darwin' ? 'Meta' : 'Control';

// ── standalone canvas ──

async function setup(page: Page, data: unknown) {
    await page.goto('/standalone-canvas.html');
    await page.waitForFunction(() => (window as any).__testApi?.ready);
    await page.evaluate((d) => { (window as any).__testApi.initCanvas(d); }, data as any);
}

const canonIn = (page: Page, c: unknown): Promise<string> => page.evaluate((x) => {
    const C = (window as any).CanvasModel;
    return C.serializeCanvas(C.parseCanvas(JSON.stringify(x)).canvas);
}, c as any);
const hashIn = (page: Page, t: string): Promise<string> => page.evaluate((s) => (window as any).CanvasModel.hashText(s), t);
const docOf = (page: Page) => page.evaluate(() => (window as any).FractalCanvas.getDoc());
const itemOf = async (page: Page, id: string) => ((await docOf(page)).items as any[]).find((i) => i.id === id) || null;
const savedText = (page: Page): Promise<string | null> => page.evaluate(() => (window as any).__testApi.getSavedText());
const savesCount = (page: Page): Promise<number> => page.evaluate(() => (window as any).__testApi.saves.length);
const lastSaveMsg = (page: Page) => page.evaluate(() => {
    const m = (window as any).__testApi.messages.filter((x: any) => x.type === 'saveCanvas');
    return m.length ? m[m.length - 1] : null;
});
const undoBtn = (page: Page) => page.locator('[data-canvas-action="undo"]');
const redoBtn = (page: Page) => page.locator('[data-canvas-action="redo"]');

const sticky = (id: string, text: string, x: number, y: number) => ({ id, type: 'sticky', x, y, w: 160, h: 100, text, color: 'yellow' });
const twoStickies = () => ({ version: 1, id: 'c', title: '', items: [sticky('a', 'A', 0, 0), sticky('b', 'B', 400, 0)], edges: [] });

/** host が持っていた中身 hostText に、外（AI の plugin）が書いた中身 — b の文字を変え、付箋 ai を足した。host と同じく baseHash を付けて送る */
async function sendExternal(page: Page, hostText: string, patch?: (c: any) => void): Promise<string> {
    const c = JSON.parse(hostText);
    const b = c.items.find((it: any) => it.id === 'b');
    if (b) { b.text = '外で書いた'; }
    if (!c.items.some((it: any) => it.id === 'ai')) { c.items.push(sticky('ai', 'AI の付箋', 0, 400)); }
    if (patch) { patch(c); }
    const ext = await canonIn(page, c);
    const baseHash = await hashIn(page, hostText);
    await page.evaluate(({ content, baseHash }) => (window as any).__testApi.sendHostMessage({ type: 'updateData', content, baseHash }), { content: ext, baseHash });
    return ext;
}

/** world 座標の点の画面の位置 */
async function screenOf(page: Page, p: { x: number; y: number }) {
    const vp = (await page.locator('.canvas-viewport').boundingBox())!;
    const v = await page.evaluate(() => (window as any).__testApi.getView());
    return { x: vp.x + v.x + p.x * v.scale, y: vp.y + v.y + p.y * v.scale };
}

// ── IME（CDP — canvas-type-to-edit.spec.ts と同じ再現） ──
async function imeKey(client: CDPSession, code: string, key = 'Process') {
    await client.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', windowsVirtualKeyCode: 229, nativeVirtualKeyCode: 229, key, code });
    await client.send('Input.dispatchKeyEvent', { type: 'keyUp', windowsVirtualKeyCode: 229, nativeVirtualKeyCode: 229, key, code });
}
const imeCompose = (client: CDPSession, text: string) => client.send('Input.imeSetComposition', { text, selectionStart: text.length, selectionEnd: text.length });
const imeCommit = (client: CDPSession, text: string) => client.send('Input.insertText', { text });
const receiverText = (page: Page) => page.evaluate(() => {
    const sr = (document.querySelector('.canvas-root') as HTMLElement).shadowRoot;
    const rx = sr ? sr.querySelector('.canvas-type-receiver') as HTMLElement | null : null;
    return { focused: !!sr && !!rx && sr.activeElement === rx, text: rx ? rx.textContent || '' : '' };
});

test.describe('MCW-AC-4 画面で入力中・ドラッグ中・保存待ちに外の変更が来る（standalone の canvas）', () => {
    test('MCW-AC-4 ドラッグ中: 付箋を動かしている途中に外の変更が来ても動きは止まらず（画面は書き換えない）、離したあとに外の変更が出る。どちらも消えず、保存にも両方が入る（host の今の中身を基準に）。undo は自分の移動だけを戻し、redo で戻る', async ({ page }) => {
        await setup(page, '');
        const v0 = await canonIn(page, twoStickies());
        await page.evaluate((c) => (window as any).__testApi.initCanvas(c), v0);
        const a = (await page.locator('.canvas-item[data-id="a"]').boundingBox())!;
        await page.mouse.move(a.x + 20, a.y + 20);
        await page.mouse.down();
        await page.mouse.move(a.x + 60, a.y + 60, { steps: 4 });
        const ext = await sendExternal(page, v0);
        // 動かしている途中: 画面は書き換えない（外の付箋はまだ出ない）・動きは続く
        expect(await itemOf(page, 'ai')).toBeNull();
        await page.mouse.move(a.x + 140, a.y + 110, { steps: 4 });
        const moving = await itemOf(page, 'a');
        expect(moving.x).toBeGreaterThan(80);
        expect(moving.y).toBeGreaterThan(60);
        await expect(page.locator('.canvas-item[data-id="ai"]')).toHaveCount(0);
        await page.mouse.up();
        // 離したら外の変更が出る（保存の後）— 両方残る
        await expect(page.locator('.canvas-item[data-id="ai"]')).toHaveCount(1);
        await expect(page.locator('.canvas-item[data-id="b"] .canvas-item-text')).toHaveText('外で書いた');
        const moved = await itemOf(page, 'a');
        expect(moved).toMatchObject({ x: moving.x, y: moving.y, text: 'A' });   // 離した所（外の変更の後も動かした分 — 120, 90）
        // 保存（送る中身）にも両方 — host の今の中身（外の中身）を元にした保存
        await expect.poll(async () => {
            const s = await savedText(page);
            return s ? JSON.parse(s).items.map((it: any) => `${it.id}:${it.text}:${it.x}`).sort() : [];
        }).toEqual([`a:A:${moved.x}`, 'ai:AI の付箋:0', 'b:外で書いた:400']);
        expect((await lastSaveMsg(page)).baseHash).toBe(await hashIn(page, ext));
        // undo は自分の移動だけ（外の変更は戻さない）。履歴は消えていない
        await expect(undoBtn(page)).toBeEnabled();
        await undoBtn(page).click();
        await expect.poll(async () => (await itemOf(page, 'a'))?.x).toBe(0);
        expect(await itemOf(page, 'a')).toMatchObject({ x: 0, y: 0 });
        expect(await itemOf(page, 'ai')).toMatchObject({ text: 'AI の付箋' });
        expect((await itemOf(page, 'b')).text).toBe('外で書いた');
        await expect(undoBtn(page)).toBeDisabled();
        await redoBtn(page).click();
        await expect.poll(async () => (await itemOf(page, 'a'))?.x).toBe(moved.x);
        expect(await itemOf(page, 'ai')).toMatchObject({ text: 'AI の付箋' });
        expect((await itemOf(page, 'b')).text).toBe('外で書いた');
    });

    test('MCW-AC-4 入力中: 付箋の文字を書いている途中に外の変更が来ても入力は続き（書いている欄・文字はそのまま）、決めたあとに外の変更が出る。window の blur で今すぐ送る中身にだけ外の変更を重ねる（画面はまだ書き換えない）。undo は自分の文字だけを戻す', async ({ page }) => {
        await setup(page, '');
        const v0 = await canonIn(page, twoStickies());
        await page.evaluate((c) => (window as any).__testApi.initCanvas(c), v0);
        await page.locator('.canvas-item[data-id="a"]').dblclick();
        await expect(page.locator('.canvas-item--editing')).toHaveCount(1);
        await page.keyboard.press('End');
        await page.keyboard.type('XY');
        await sendExternal(page, v0);
        await page.keyboard.type('Z');
        // 入力は続く（欄も文字も消えない）・画面はまだ書き換えない
        await expect(page.locator('.canvas-item[data-id="a"].canvas-item--editing .canvas-item-text')).toHaveText('AXYZ');
        await expect(page.locator('.canvas-item[data-id="ai"]')).toHaveCount(0);
        // window の blur（webview から focus が出た）: 書いている文字ごと今すぐ送る — 送る中身には外の変更も重ねる。入力は続く
        const before = await savesCount(page);
        await page.evaluate(() => window.dispatchEvent(new Event('blur')));
        await expect.poll(() => savesCount(page)).toBeGreaterThan(before);
        const sent = JSON.parse((await savedText(page))!);
        expect(sent.items.map((it: any) => `${it.id}:${it.text}`).sort()).toEqual(['a:AXYZ', 'ai:AI の付箋', 'b:外で書いた']);
        await expect(page.locator('.canvas-item--editing')).toHaveCount(1);
        await expect(page.locator('.canvas-item[data-id="ai"]')).toHaveCount(0);
        await page.keyboard.type('!');
        await page.keyboard.press('Escape');   // 決める
        await expect(page.locator('.canvas-item--editing')).toHaveCount(0);
        // 決めたら外の変更が出る（両方残る）
        await expect(page.locator('.canvas-item[data-id="ai"]')).toHaveCount(1);
        await expect(page.locator('.canvas-item[data-id="b"] .canvas-item-text')).toHaveText('外で書いた');
        await expect(page.locator('.canvas-item[data-id="a"] .canvas-item-text')).toHaveText('AXYZ!');
        await expect.poll(async () => JSON.parse((await savedText(page))!).items.find((it: any) => it.id === 'a').text).toBe('AXYZ!');
        // undo は自分の文字だけ（2 歩 — blur で送った所・決めた所）。外の変更は戻さない
        await page.keyboard.press(`${MOD}+z`);
        await page.keyboard.press(`${MOD}+z`);
        await expect.poll(async () => (await itemOf(page, 'a'))?.text).toBe('A');
        expect(await itemOf(page, 'ai')).toMatchObject({ text: 'AI の付箋' });
        expect((await itemOf(page, 'b')).text).toBe('外で書いた');
    });

    test('MCW-AC-4 変換中: 選んだまま打って変換している途中に外の変更が来ても変換は続き（変換中の文字は消えない）、確定して決めたあとに外の変更が出る。どちらも残る', async ({ page }) => {
        await setup(page, '');
        const v0 = await canonIn(page, twoStickies());
        await page.evaluate((c) => (window as any).__testApi.initCanvas(c), v0);
        const client = await page.context().newCDPSession(page);
        await page.locator('.canvas-item[data-id="a"]').click();
        await expect.poll(async () => (await receiverText(page)).focused).toBe(true);
        await imeKey(client, 'KeyK');
        await imeCompose(client, 'かん');
        await sendExternal(page, v0);
        // 変換は続く（受け口の変換中の文字はそのまま）・画面はまだ書き換えない
        expect(await receiverText(page)).toMatchObject({ focused: true, text: 'かん' });
        await expect(page.locator('.canvas-item[data-id="ai"]')).toHaveCount(0);
        await imeCommit(client, '漢');
        await expect(page.locator('.canvas-item[data-id="a"].canvas-item--editing .canvas-item-text')).toHaveText('A漢');
        await page.keyboard.press('Escape');
        await expect(page.locator('.canvas-item[data-id="ai"]')).toHaveCount(1);
        await expect(page.locator('.canvas-item[data-id="a"] .canvas-item-text')).toHaveText('A漢');
        await expect(page.locator('.canvas-item[data-id="b"] .canvas-item-text')).toHaveText('外で書いた');
        await expect.poll(async () => {
            const s = await savedText(page);
            return s ? JSON.parse(s).items.map((it: any) => `${it.id}:${it.text}`).sort() : [];
        }).toEqual(['a:A漢', 'ai:AI の付箋', 'b:外で書いた']);
    });

    test('MCW-AC-4 保存待ち: 編集してから保存するまで（300ms）のあいだに外の変更が来ても画面は書き換えず、送る中身に外の変更を重ねて送り（host の今の中身を基準に）、そのあと画面に出す', async ({ page }) => {
        await setup(page, '');
        const v0 = await canonIn(page, twoStickies());
        await page.evaluate((c) => (window as any).__testApi.initCanvas(c), v0);
        await page.locator('[data-canvas-action="add-shape"][data-shape="rect"]').click();
        const ext = await sendExternal(page, v0);
        // 保存待ちのあいだは画面を書き換えない
        expect(await itemOf(page, 'ai')).toBeNull();
        expect(await savesCount(page)).toBe(0);
        // 保存（送る中身）に両方。基準は host の今の中身（外の中身）
        await expect.poll(() => savesCount(page)).toBe(1);
        const sent = JSON.parse((await savedText(page))!);
        expect(sent.items.map((it: any) => it.type).sort()).toEqual(['shape', 'sticky', 'sticky', 'sticky']);
        expect(sent.items.find((it: any) => it.id === 'ai')).toMatchObject({ text: 'AI の付箋' });
        expect((await lastSaveMsg(page)).baseHash).toBe(await hashIn(page, ext));
        // そのあと画面に出す
        await expect(page.locator('.canvas-item[data-id="ai"]')).toHaveCount(1);
        expect(((await docOf(page)).items as any[]).filter((it) => it.type === 'shape').length).toBe(1);
        // undo は自分の図形だけ（外の付箋・文字は残る）
        await undoBtn(page).click();
        await expect.poll(async () => ((await docOf(page)).items as any[]).filter((it) => it.type === 'shape').length).toBe(0);
        expect(await itemOf(page, 'ai')).toMatchObject({ text: 'AI の付箋' });
    });

    test('MCW-AC-4 undo / redo の履歴は外の変更で消えない — 何もしていないときに来た外の変更はすぐ出て、そのあとの undo は自分の 1 歩ずつ（外の変更より前の 2 歩も）だけを戻す・redo で戻る。外の変更は undo で戻らない', async ({ page }) => {
        await setup(page, '');
        const v0 = await canonIn(page, twoStickies());
        await page.evaluate((c) => (window as any).__testApi.initCanvas(c), v0);
        // 1 歩目: 図形を置く（保存まで待つ）・2 歩目: 矢印キーで動かす（保存まで待つ）
        await page.locator('[data-canvas-action="add-shape"][data-shape="rect"]').click();
        await expect.poll(() => savesCount(page)).toBe(1);
        const shapeId = ((await docOf(page)).items as any[]).find((it) => it.type === 'shape').id;
        const x0 = (await itemOf(page, shapeId)).x;
        await page.keyboard.press('ArrowRight');
        await expect.poll(() => savesCount(page)).toBe(2);
        const host = (await savedText(page))!;
        // 外の変更（何もしていない — すぐ出る）
        await sendExternal(page, host);
        await expect(page.locator('.canvas-item[data-id="ai"]')).toHaveCount(1);
        await expect(undoBtn(page)).toBeEnabled();
        // undo: 2 歩目（移動）→ 1 歩目（図形）。外の変更は残る
        await undoBtn(page).click();
        await expect.poll(async () => (await itemOf(page, shapeId))?.x).toBe(x0);
        await undoBtn(page).click();
        await expect.poll(async () => await itemOf(page, shapeId)).toBeNull();
        await expect(undoBtn(page)).toBeDisabled();
        expect(await itemOf(page, 'ai')).toMatchObject({ text: 'AI の付箋' });
        expect((await itemOf(page, 'b')).text).toBe('外で書いた');
        // undo の途中にもう 1 つ外の変更（redo の 1 歩の後の中身を決める）— redo も自分の 1 歩だけ。host の中身 = undo の保存（待つ）
        await expect.poll(async () => {
            const s = await savedText(page);
            return !!s && !JSON.parse(s).items.some((it: any) => it.id === shapeId);
        }).toBe(true);
        const host3 = (await savedText(page))!;
        await sendExternal(page, host3, (c) => { c.items.push(sticky('ai2', '二つ目', 400, 400)); });
        await expect(page.locator('.canvas-item[data-id="ai2"]')).toHaveCount(1);
        await redoBtn(page).click();
        await expect.poll(async () => (await itemOf(page, shapeId))?.x).toBe(x0);
        await redoBtn(page).click();
        await expect.poll(async () => (await itemOf(page, shapeId))?.x).toBe(x0 + 10);
        expect(await itemOf(page, 'ai2')).toMatchObject({ text: '二つ目' });
        expect(await itemOf(page, 'ai')).toMatchObject({ text: 'AI の付箋' });
        await expect(redoBtn(page)).toBeDisabled();
    });
});

test.describe('MCW-AC-4 画面の HTML が 3-way の正典を読む', () => {
    // canvas.js は window.CanvasMerge が無ければ外の変更を今までどおり読み直す（入力・動きを止め、undo を消す）— 黙って前の動きに戻らないように、
    // 本番の 2 つ（VS Code のキャンバスのエディタ・Notes の画面 — デスクトップ版も同じ HTML）と試験の 2 つのハーネスの全部に要登録
    test('MCW-AC-4 画面の 4 つの HTML（src/canvasWebviewContent.ts・src/notesWebviewContent.ts・test/build-standalone-canvas.js・test/build-standalone-notes.js）が canvas-merge.js（と external-merge.js）を canvas.js と一緒に読み、試験のページには CanvasMerge がある', async ({ page }) => {
        const root = path.resolve(__dirname, '../..');
        const src = (p: string) => fs.readFileSync(path.join(root, p), 'utf8');
        const vs = src('src/canvasWebviewContent.ts');
        expect(vs).toMatch(/read\('shared', 'canvas-merge\.js'\)/);
        expect(vs).toMatch(/read\('shared', 'external-merge\.js'\)/);
        expect(vs).toMatch(/\$\{canvasMergeScript\}/);
        expect(vs).toMatch(/\$\{externalMergeScript\}/);
        const notes = src('src/notesWebviewContent.ts');
        expect(notes).toMatch(/'shared', 'canvas-merge\.js'/);
        expect(notes).toMatch(/\$\{canvasMergeScript\}/);
        expect(notes).toMatch(/'shared', 'external-merge\.js'/);
        for (const h of ['test/build-standalone-canvas.js', 'test/build-standalone-notes.js']) {
            expect(src(h), h).toMatch(/src\/shared\/canvas-merge\.js/);
            expect(src(h), h).toMatch(/__CANVAS_MERGE_SCRIPT__/);
        }
        for (const html of ['/standalone-canvas.html', '/standalone-notes.html']) {
            await page.goto(html);
            await page.waitForFunction(() => (window as any).__testApi?.ready);
            expect(await page.evaluate(() => {
                const w = window as any;
                return !!(w.CanvasMerge && typeof w.CanvasMerge.mergeCanvasText === 'function' && w.ExternalMerge && w.CanvasModel && w.FractalCanvas);
            }), html).toBe(true);
        }
    });
});

// ── Notes（本物の host — canvas-notes.spec.ts と同じ組み方） ──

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
const H = loadHost();
// eslint-disable-next-line @typescript-eslint/no-var-requires
const CM = require('../../src/shared/canvas-model.js');

const dirs: string[] = [];
test.afterAll(() => { for (const d of dirs) { try { fs.rmSync(d, { recursive: true, force: true }); } catch { /* noop */ } } });

async function bootNotes(page: Page) {
    const note = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'mcw-notes-')));
    dirs.push(note);
    const fm = new H.NotesFileManager(note);
    fm.loadStructure();
    const outPath: string = fm.createFile('計画', null, null);
    fm.openFile(outPath);
    const folderName = path.basename(note);
    const fromHost: any[] = [];
    const sender = { postMessage: (m: unknown) => { fromHost.push(JSON.parse(JSON.stringify(m))); } };
    const platform: any = {
        openExternalLink: () => { /* noop */ }, savePanelCollapsed: () => { /* noop */ }, saveLastOpenedFile: () => { /* noop */ }, mdMainClosed: () => { /* noop */ },
        getAllNoteFolders: () => [note],
        infos: [] as string[], errors: [] as string[],
        showInformationMessage: (m: string) => { platform.infos.push(m); },
        showErrorMessage: (m: string) => { platform.errors.push(m); },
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

    /** host の返事を webview へ */
    async function deliver(): Promise<void> {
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
    /** webview が送った message を本物の host に渡し、host の返事を webview に返す（返事が無くなるまで） */
    async function pump(): Promise<any[]> {
        const handled: any[] = [];
        for (let round = 0; round < 10; round++) {
            const msgs: any[] = await page.evaluate(() => {
                const api = (window as any).__testApi;
                const tabOpens: any[] = [];
                for (let i = api.messages.length - 1; i >= 0; i--) {
                    if (api.messages[i] && api.messages[i].type === 'notesOpenFile') { tabOpens.unshift(api.messages.splice(i, 1)[0]); }
                }
                return api.notesMessages.splice(0).concat(tabOpens);
            });
            if (msgs.length === 0 && fromHost.length === 0) { break; }
            for (const m of msgs) {
                const msg = m.type === 'openFile' ? { type: 'notesOpenFile', filePath: m.filePath } : m;
                handled.push(msg);
                await H.mh.handleNotesMessage(msg, fm, sender, platform);
            }
            await deliver();
        }
        return handled;
    }
    /** 外（別のプロセス — MCP・AI の plugin・同期）がファイルを書いた → host の watcher の道（notesEditorProvider の onCanvasChanged と同じ） */
    async function externalWrite(fp: string, text: string): Promise<void> {
        fs.writeFileSync(fp, text);
        const r = fm.reconcileExternalCanvasChange(fp);
        if (r && fm.getCurrentFilePath() === fp) { H.mh.postCanvasExternalUpdate(sender, fp, r.content, r.baseHash); }
        await deliver();
    }
    return { note, fm, pump, platform, externalWrite };
}

test.describe('MCW-AC-4 Notes のキャンバス（本物の host）', () => {
    test('MCW-AC-4 Notes: 図形を動かしている途中に外（AI の plugin）がファイルを書いても動きは止まらず、離したあとに外の変更が出る。.canvas には両方が残り（host の衝突の混ぜ・知らせなし）、undo は自分の移動だけを戻す', async ({ page }) => {
        const env = await bootNotes(page);
        await page.locator('#filePanelAddCanvas').click();
        const input = page.locator('#notesFileList .file-panel-item.is-canvas input.file-panel-rename-input');
        await input.fill('共有');
        await input.press('Enter');
        await env.pump();
        await expect(page.locator('.canvas-container .canvas-root')).toBeVisible();
        const entry = env.fm.listFiles().find((f: any) => f.kind === 'canvas' && f.title === '共有');
        const fp: string = entry.filePath;
        // 図形を置いて保存
        await page.locator('.canvas-container [data-canvas-action="add-shape"][data-shape="rect"]').click();
        await expect.poll(async () => { await env.pump(); return JSON.parse(fs.readFileSync(fp, 'utf8')).items.length; }).toBe(1);
        const shape = JSON.parse(fs.readFileSync(fp, 'utf8')).items[0];
        const box = (await page.locator(`.canvas-container .canvas-item[data-id="${shape.id}"]`).boundingBox())!;
        await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
        await page.mouse.down();
        await page.mouse.move(box.x + box.width / 2 + 50, box.y + box.height / 2 + 30, { steps: 4 });
        // 外が書いた（付箋を足した）
        const c = CM.parseCanvas(fs.readFileSync(fp, 'utf8')).canvas;
        CM.addItem(c, 'sticky', { x: shape.x, y: shape.y + 400, text: 'AI が足した' });
        await env.externalWrite(fp, CM.serializeCanvas(c));
        await expect(page.locator('.canvas-container .canvas-item')).toHaveCount(1);   // 動かしている間は画面を書き換えない
        await page.mouse.move(box.x + box.width / 2 + 160, box.y + box.height / 2 + 90, { steps: 4 });
        await page.mouse.up();
        // 離したら両方: 画面にも .canvas にも
        await expect.poll(async () => {
            await env.pump();
            const disk = JSON.parse(fs.readFileSync(fp, 'utf8'));
            return disk.items.map((it: any) => `${it.type}:${it.type === 'shape' ? it.x - shape.x : it.text}`).sort();
        }).toEqual(['shape:160', 'sticky:AI が足した']);
        await expect(page.locator('.canvas-container .canvas-item')).toHaveCount(2);
        expect(env.platform.infos).toEqual([]);
        // undo は自分の移動だけ（外の付箋は残る）
        await page.locator('.canvas-container [data-canvas-action="undo"]').click();
        await expect.poll(async () => {
            await env.pump();
            const disk = JSON.parse(fs.readFileSync(fp, 'utf8'));
            return disk.items.map((it: any) => `${it.type}:${it.type === 'shape' ? it.x - shape.x : it.text}`).sort();
        }).toEqual(['shape:0', 'sticky:AI が足した']);
        await expect(page.locator('.canvas-container .canvas-item')).toHaveCount(2);
    });
});
