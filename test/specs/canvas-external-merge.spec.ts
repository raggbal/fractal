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
    /** 外（別のプロセス — MCP・AI の plugin・同期）がファイルを書いた → host の watcher の道（notesEditorProvider の onCanvasChanged と同じ）。hold = 画面へはまだ届けない */
    async function externalWrite(fp: string, text: string, hold = false): Promise<void> {
        fs.writeFileSync(fp, text);
        const r = fm.reconcileExternalCanvasChange(fp);
        if (r && fm.getCurrentFilePath() === fp) { H.mh.postCanvasExternalUpdate(sender, fp, r.content, r.baseHash); }
        if (!hold) { await deliver(); }
    }
    /** webview が送った message を取る（host にはまだ渡さない — 届く途中） */
    async function takeFromWebview(): Promise<any[]> {
        return page.evaluate(() => (window as any).__testApi.notesMessages.splice(0));
    }
    /** host に渡す（返事は fromHost にためる — deliver で画面へ） */
    async function toHost(msgs: any[]): Promise<void> {
        for (const m of msgs) { await H.mh.handleNotesMessage(m, fm, sender, platform); }
    }
    return { note, fm, pump, platform, externalWrite, takeFromWebview, toHost, deliver };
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

// ────────────────────────────────────────────────────────────────────────────
// 2026-12-15 の見直し（指摘 1・3）
// ────────────────────────────────────────────────────────────────────────────

// ── VS Code のキャンバスのエディタの host（本物の CanvasProvider — vscode だけ stub。test/unit/canvas-external-merge-host.spec.ts と同じ組み方） ──
type VsListener = (e: any) => void;
function makeVsEnv(canvasPath: string, initial: string) {
    const state = { text: initial, posted: [] as any[], infos: [] as string[], changeListeners: [] as VsListener[], receive: null as null | ((m: any) => Promise<void> | void) };
    const uriOf = (p: string) => ({ fsPath: p, scheme: 'file', toString: () => 'file://' + p });
    const document = {
        uri: uriOf(canvasPath), getText: () => state.text,
        get lineCount() { return state.text.split('\n').length; },
        positionAt: (n: number) => ({ offset: n }), get isDirty() { return false; },
        save: async () => { fs.writeFileSync(canvasPath, state.text); return true; },
    };
    const fire = () => { for (const l of state.changeListeners.slice()) { l({ document, contentChanges: [{ text: '' }], reason: undefined }); } };
    const vscodeNs: any = {
        Uri: { file: (p: string) => uriOf(p), joinPath: (base: any, ...parts: string[]) => uriOf(path.join(base.fsPath, ...parts)), parse: (s: string) => ({ toString: () => s }) },
        Range: class { constructor(..._a: unknown[]) { /* noop */ } },
        WorkspaceEdit: class { content: string | null = null; replace(_u: unknown, _r: unknown, content: string) { this.content = content; } },
        RelativePattern: class { constructor(..._a: unknown[]) { /* noop */ } },
        TextDocumentChangeReason: { Undo: 1, Redo: 2 },
        workspace: {
            getConfiguration: () => ({ get: (_k: string, d: unknown) => d }),
            applyEdit: async (edit: any) => { if (edit.content !== null && edit.content !== state.text) { state.text = edit.content; fire(); } return true; },
            onDidChangeTextDocument: (l: VsListener) => { state.changeListeners.push(l); return { dispose: () => { /* noop */ } }; },
            onDidChangeConfiguration: () => ({ dispose: () => { /* noop */ } }),
            createFileSystemWatcher: () => ({ onDidChange: () => ({ dispose: () => { /* noop */ } }), dispose: () => { /* noop */ } }),
            fs: { readFile: async () => new TextEncoder().encode(state.text) },
        },
        window: { showErrorMessage: () => undefined, showWarningMessage: () => undefined, showInformationMessage: (m: string) => { state.infos.push(m); return undefined; } },
        commands: { executeCommand: async () => undefined },
        env: { language: 'en', openExternal: async () => true },
        ViewColumn: {},
        EventEmitter: class { event = () => ({ dispose: () => { /* noop */ } }); fire() { /* noop */ } },
    };
    const webview: any = {
        html: '', options: {}, cspSource: 'vscode-resource:',
        asWebviewUri: (u: any) => ({ toString: () => 'vscode-resource:' + u.fsPath }),
        postMessage: (m: any) => { state.posted.push(JSON.parse(JSON.stringify(m))); return Promise.resolve(true); },
        onDidReceiveMessage: (h: any) => { state.receive = h; return { dispose: () => { /* noop */ } }; },
    };
    const panel: any = { webview, active: true, visible: true, onDidChangeViewState: () => ({ dispose: () => { /* noop */ } }), onDidDispose: () => ({ dispose: () => { /* noop */ } }) };
    return { state, document, panel, vscodeNs, fire };
}
async function openVs(initial: string) {
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'mcw-vs-e2e-')));
    dirs.push(dir);
    const canvasPath = path.join(dir, 'c.canvas');
    fs.writeFileSync(canvasPath, initial);
    const env = makeVsEnv(canvasPath, initial);
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const Module = require('module');
    const orig = Module._load;
    Module._load = function (request: string) {
        if (request === 'vscode') { return env.vscodeNs; }
        // eslint-disable-next-line prefer-rest-params
        return orig.apply(this, arguments as any);
    };
    let mod: any;
    try {
        delete require.cache[require.resolve('../../src/canvasProvider')];
        mod = require('../../src/canvasProvider');
    } finally { Module._load = orig; }
    const provider = new mod.CanvasProvider({ extensionUri: { fsPath: '/ext' }, globalState: { get: () => true } } as any, { getNoteFolders: () => [] });
    await provider.resolveCustomTextEditor(env.document as any, env.panel, {} as any);
    return { ...env, canvasPath };
}
/** standalone の canvas の画面が送った保存を取る（host にはまだ渡さない — 届く途中） */
const takeSavesFromPage = (page: Page): Promise<any[]> => page.evaluate(() => {
    const a = (window as any).__testApi;
    const out = a.messages.filter((m: any) => m.type === 'saveCanvas');
    a.messages.length = 0;
    return out;
});
const toPage = async (page: Page, msgs: any[]) => {
    for (const m of msgs) { await page.evaluate((x) => (window as any).__testApi.sendHostMessage(x), m); }
};
const xOf = (c: any) => c.items.find((i: any) => i.id === 'X')?.x;

test.describe('MCW-AC-4 取り込み待ちに host の混ぜた返事が重なっても、そのあとの外の変更を消さない（2026-12-15 レビュー 指摘 1）', () => {
    // 順: 画面の保存 S1（X を動かした）が host に届く前に AI の書き込み U1 {E, 基準 B} → host が S1 を混ぜた U2 {M, 基準 S1}。U1・U2 は画面が忙しい
    // （Z を動かしている）ときに届く。そのあと AI は M（画面の移動を見た中身）から X を 900 へ → U3。前は待っている中身 E と S1 を兄弟のまま混ぜ、
    // S1 の移動を取り消していた（そのあとの AI の X の移動が黙って消えた）。
    // 直す前に落ちることの確かめ（2026-12-15）: canvas.js の screenBaseOf の読み替え・待っている中身の置き換えを前の merge(base, q.content, content) に
    // 戻すと、この 3 本とも落ちる
    const st = (id: string, text: string, x: number, y: number, color = 'yellow') => ({ id, type: 'sticky', x, y, w: 160, h: 100, text, color });
    const canon = (c: unknown): string => CM.serializeCanvas(CM.parseCanvas(JSON.stringify(c)).canvas);

    test('MCW-AC-4 TC-REV-QUEUE-VS VS Code（本物の CanvasProvider と本物の画面）: S1 が届く前の AI の書き込み → host の混ぜた返事 → AI がその中身から X を動かす。.canvas・画面とも AI の X の位置・AI の付箋・画面の Z の移動が残り、知らせない', async ({ page }) => {
        const B = canon({ version: 1, id: 'c', title: '', items: [st('X', 'X', 0, 0), st('Z', 'Z', 400, 0)], edges: [] });
        const env = await openVs(B);
        await setup(page, '');
        await page.evaluate((b) => (window as any).__testApi.initCanvas(b, { newCanvasDefaults: { id: 'c', title: 'c' } }), B);
        // 1. 画面で X を動かす → 保存 S1（host にはまだ届かない）
        await page.locator('.canvas-item[data-id="X"]').click();
        await page.keyboard.press('ArrowRight');
        await page.evaluate(() => (window as any).FractalCanvas.flushSave());
        const s1 = await takeSavesFromPage(page);
        expect(s1.length).toBe(1);
        // 2. AI（plugin — 別のプロセス）が B を元に Y を足した → VS Code が文書を読み直す → U1
        const e = JSON.parse(B); e.items.push(st('Y', 'AI', 0, 400, 'blue'));
        env.state.text = canon(e); env.fire();
        await new Promise((r) => setTimeout(r, 10));
        // 3. host が S1 を受ける（基準が古い）→ 混ぜて書く → U2
        await env.state.receive!(s1[0]);
        const Mh = env.state.text;
        expect(xOf(JSON.parse(Mh))).toBe(10);
        // 4. 画面は Z を動かしている（忙しい）— U1・U2 が届く
        const z = (await page.locator('.canvas-item[data-id="Z"]').boundingBox())!;
        await page.mouse.move(z.x + 20, z.y + 20);
        await page.mouse.down();
        await page.mouse.move(z.x + 40, z.y + 60, { steps: 3 });
        await toPage(page, env.state.posted.splice(0));
        // 5. AI が Mh（画面の移動が入った中身）を読み、X を 900 へ → U3
        const e2 = JSON.parse(Mh); e2.items.find((i: any) => i.id === 'X').x = 900;
        env.state.text = canon(e2); env.fire();
        await new Promise((r) => setTimeout(r, 10));
        await toPage(page, env.state.posted.splice(0));
        // 6. Z を離す → 画面の保存 → host（host の返事も画面へ — 落ち着くまで）
        await page.mouse.move(z.x + 80, z.y + 100, { steps: 3 });
        await page.mouse.up();
        for (let i = 0; i < 4; i++) {
            await page.waitForTimeout(350);
            for (const m of await takeSavesFromPage(page)) { await env.state.receive!(m); }
            await toPage(page, env.state.posted.splice(0));
        }
        const disk = JSON.parse(fs.readFileSync(env.canvasPath, 'utf8'));
        const doc = await page.evaluate(() => (window as any).FractalCanvas.getDoc());
        expect(xOf(disk), 'AI が画面の移動を見てから X を 900 へ動かした').toBe(900);
        expect(xOf(doc)).toBe(900);
        expect(disk.items.find((i: any) => i.id === 'Y')).toMatchObject({ text: 'AI' });
        expect(disk.items.find((i: any) => i.id === 'Z').x, '画面で動かした Z').not.toBe(400);
        expect(env.state.infos).toEqual([]);
    });

    test('MCW-AC-4 TC-REV-QUEUE-NOTES Notes（本物の host と本物の画面 — standalone の Notes）: 同じ順（watcher の取り込み・host の混ぜた返事・そのあとの AI の書き込み）でも、.canvas・画面とも AI の X の位置・AI の付箋・画面の Z の移動が残り、知らせない', async ({ page }) => {
        const env = await bootNotes(page);
        await page.locator('#filePanelAddCanvas').click();
        const input = page.locator('#notesFileList .file-panel-item.is-canvas input.file-panel-rename-input');
        await input.fill('共有');
        await input.press('Enter');
        await env.pump();
        await expect(page.locator('.canvas-container .canvas-root')).toBeVisible();
        const fp: string = env.fm.listFiles().find((f: any) => f.kind === 'canvas' && f.title === '共有').filePath;
        // 付箋 X・Z を置いた中身（外から — 画面は何もしていないのですぐ出る）
        const B = canon({ ...JSON.parse(fs.readFileSync(fp, 'utf8')), items: [st('X', 'X', 0, 0), st('Z', 'Z', 400, 0)] });
        await env.externalWrite(fp, B);
        await expect(page.locator('.canvas-container .canvas-item')).toHaveCount(2);
        // 1. 画面で X を動かす → 保存 S1（host にはまだ届かない）
        await page.locator('.canvas-container .canvas-item[data-id="X"]').click();
        await page.keyboard.press('ArrowRight');
        await page.evaluate(() => (window as any).FractalCanvas.flushSave());
        const s1 = (await env.takeFromWebview()).filter((m) => m.type === 'notesSaveCanvas');
        expect(s1.length).toBe(1);
        // 2. AI が B を元に Y を足した → watcher → U1（画面へはまだ）
        const e = JSON.parse(B); e.items.push(st('Y', 'AI', 0, 400, 'blue'));
        await env.externalWrite(fp, canon(e), true);
        // 3. host が S1 を受ける → 混ぜて書く → U2（画面へはまだ）
        await env.toHost(s1);
        const Mh = fs.readFileSync(fp, 'utf8');
        expect(xOf(JSON.parse(Mh))).toBe(10);
        // 4. 画面は Z を動かしている — U1・U2 が届く
        const z = (await page.locator('.canvas-container .canvas-item[data-id="Z"]').boundingBox())!;
        await page.mouse.move(z.x + 20, z.y + 20);
        await page.mouse.down();
        await page.mouse.move(z.x + 40, z.y + 60, { steps: 3 });
        await env.deliver();
        // 5. AI が Mh を読み、X を 900 へ → watcher → U3
        const e2 = JSON.parse(Mh); e2.items.find((i: any) => i.id === 'X').x = 900;
        await env.externalWrite(fp, canon(e2));
        // 6. Z を離す → 保存 → host（返事も）
        await page.mouse.move(z.x + 80, z.y + 100, { steps: 3 });
        await page.mouse.up();
        await expect.poll(async () => {
            await env.pump();
            const disk = JSON.parse(fs.readFileSync(fp, 'utf8'));
            return [xOf(disk), disk.items.find((i: any) => i.id === 'Z').x !== 400, !!disk.items.find((i: any) => i.id === 'Y')];
        }).toEqual([900, true, true]);
        await page.waitForTimeout(400);
        await env.pump();
        expect(xOf(JSON.parse(fs.readFileSync(fp, 'utf8')))).toBe(900);
        expect(xOf(await page.evaluate(() => (window as any).FractalCanvas.getDoc()))).toBe(900);
        expect(env.platform.infos).toEqual([]);
    });

    test('MCW-AC-4 TC-REV-QUEUE-VARIANTS 画面（standalone）: 同じ順で、AI がその中身から X を消した・X の文字を書き換えた・X の色を変えた — 消した X は戻らず、書き換えた文字は写しを作らずにそのまま、色も AI の色', async ({ page }) => {
        for (const mode of ['delete', 'text', 'color'] as const) {
            await setup(page, '');
            const B = await canonIn(page, { version: 1, id: 'c', title: '', items: [st('X', 'X', 0, 0), st('Z', 'Z', 400, 0)], edges: [] });
            await page.evaluate((b) => (window as any).__testApi.initCanvas(b), B);
            // 画面の X の編集（文字か移動）→ 保存 C（host がまだ受けていない）
            if (mode === 'text') {
                await page.locator('.canvas-item[data-id="X"]').dblclick();
                await page.keyboard.press('End');
                await page.keyboard.type('-user');
                await page.keyboard.press('Escape');
            } else {
                await page.locator('.canvas-item[data-id="X"]').click();
                await page.keyboard.press('ArrowRight');
            }
            await page.evaluate(() => (window as any).FractalCanvas.flushSave());
            const C: string = (await savedText(page))!;
            // 画面は忙しい（Z を矢印キーで動かした — 保存待ち）。host から U1 {E, 基準 B}・U2 {C と E を混ぜた中身, 基準 C}・U3 {AI の書き込み, 基準 U2}
            await page.locator('.canvas-item[data-id="Z"]').click();
            await page.keyboard.press('ArrowDown');
            await page.evaluate(({ B, C, mode }) => {
                const w = window as any, CMd = w.CanvasModel, G = w.CanvasMerge, api = w.__testApi;
                const cn = (o: any) => CMd.serializeCanvas(CMd.parseCanvas(JSON.stringify(o)).canvas);
                const e = JSON.parse(B); e.items.push({ id: 'Y', type: 'sticky', x: 0, y: 400, w: 160, h: 100, text: 'AI', color: 'blue' });
                const E = cn(e);
                api.sendHostMessage({ type: 'updateData', content: E, baseHash: CMd.hashText(B) });
                const Mh = G.mergeCanvasText(B, C, E, { id: 'c' }).text;
                api.sendHostMessage({ type: 'updateData', content: Mh, baseHash: CMd.hashText(C) });
                const e2 = JSON.parse(Mh);
                if (mode === 'delete') { e2.items = e2.items.filter((i: any) => i.id !== 'X'); }
                if (mode === 'text') { e2.items.find((i: any) => i.id === 'X').text = 'AI rewrote'; }
                if (mode === 'color') { e2.items.find((i: any) => i.id === 'X').color = 'pink'; }
                api.sendHostMessage({ type: 'updateData', content: cn(e2), baseHash: CMd.hashText(Mh) });
            }, { B, C, mode });
            await expect.poll(async () => ((await docOf(page)).items as any[]).some((i) => i.id === 'Y')).toBe(true);
            await page.waitForTimeout(400);
            const sent = JSON.parse((await savedText(page))!);
            const xs = (sent.items as any[]).filter((i) => i.id === 'X' || String(i.id).startsWith('X-ext'));
            if (mode === 'delete') { expect(xs, '消した X は戻らない').toEqual([]); }
            if (mode === 'text') { expect(xs.map((i) => i.text), '写しを作らない').toEqual(['AI rewrote']); }
            if (mode === 'color') { expect(xs.map((i) => `${i.color}:${i.x}`)).toEqual(['pink:10']); }
            expect((sent.items as any[]).find((i) => i.id === 'Z').y, '画面の Z の移動').toBe(10);
        }
    });
});

test.describe('MCW-AC-4 undo / redo は外の変更を戻さない — その 1 歩のあとに外が同じ所を変えていたら外の値のまま（2026-12-15 レビュー 指摘 3）', () => {
    // 前は stepBackText が「その 1 歩の前」を ours にしていて、同じ所の衝突で前の値が勝っていた（外が後から動かした位置・書き換えた文字が消えた）。
    // 直す前に落ちることの確かめ（2026-12-15）: stepBackText を前の mergeCanvasText(後, 前, 今) に戻すと、この 3 本とも落ちる
    /** host の中身（最後の保存）に AI が書いた中身を、host と同じく baseHash を付けて送る（画面は何もしていない — すぐ出る） */
    const aiWriteHost = (page: Page, src: string) => page.evaluate((code) => {
        const w = window as any, CMd = w.CanvasModel, api = w.__testApi;
        const host = api.getSavedText();
        const c = JSON.parse(host);
        // eslint-disable-next-line no-new-func
        new Function('c', code)(c);
        api.sendHostMessage({ type: 'updateData', content: CMd.serializeCanvas(CMd.parseCanvas(JSON.stringify(c)).canvas), baseHash: CMd.hashText(host) });
    }, src);
    const items = (page: Page) => page.evaluate(() => (window as any).FractalCanvas.getDoc().items.map((i: any) => `${i.id}:${i.text}:${i.color}:${i.x}`).sort());

    test('MCW-AC-4 TC-REV-UNDO-MOVE a を動かした 1 歩のあとに AI が a を動かして色を変えた: undo は AI の位置・色を消さない（写しも作らない）。redo も外の値のまま。関係の無い所の 1 歩は今までどおり戻る', async ({ page }) => {
        await setup(page, '');
        await page.evaluate((c) => (window as any).__testApi.initCanvas(c), await canonIn(page, twoStickies()));
        await page.locator('.canvas-item[data-id="b"]').click();
        await page.keyboard.press('ArrowDown');   // 1 歩目: b を下へ（AI は触らない）
        await page.waitForTimeout(400);
        await page.locator('.canvas-item[data-id="a"]').click();
        await page.keyboard.press('ArrowRight');   // 2 歩目: a を右へ 0 → 10
        await expect.poll(async () => JSON.parse((await savedText(page)) || '{"items":[]}').items.find((i: any) => i.id === 'a')?.x).toBe(10);
        await aiWriteHost(page, "const a = c.items.find((i) => i.id === 'a'); a.x = 900; a.color = 'pink';");
        await expect.poll(() => items(page)).toEqual(['a:A:pink:900', 'b:B:yellow:400']);
        await undoBtn(page).click();   // 2 歩目を戻す — a は AI がそのあと変えた（位置・色）ので AI の値のまま
        await page.waitForTimeout(100);
        expect(await items(page)).toEqual(['a:A:pink:900', 'b:B:yellow:400']);
        await undoBtn(page).click();   // 1 歩目（b）は今までどおり戻る
        await expect.poll(async () => ((await docOf(page)).items as any[]).find((i) => i.id === 'b').y).toBe(0);
        expect(await items(page)).toEqual(['a:A:pink:900', 'b:B:yellow:400']);
        await redoBtn(page).click();
        await redoBtn(page).click();
        await expect.poll(async () => ((await docOf(page)).items as any[]).find((i) => i.id === 'b').y).toBe(10);
        expect(await items(page), 'redo も AI の値のまま・写しは無い').toEqual(['a:A:pink:900', 'b:B:yellow:400']);
    });

    test('MCW-AC-4 TC-REV-UNDO-DELETE a を消した 1 歩のあとに、host が AI の書き換えた a を残した（消した側と変えた側 — 消さない側に倒す）: undo は AI の文字を消さず、写しも作らない', async ({ page }) => {
        await setup(page, '');
        await page.evaluate((c) => (window as any).__testApi.initCanvas(c), await canonIn(page, twoStickies()));
        await page.locator('.canvas-item[data-id="a"]').click();
        await page.keyboard.press('Delete');
        await expect.poll(async () => JSON.parse((await savedText(page)) || '{"items":[{"id":"a"}]}').items.some((i: any) => i.id === 'a')).toBe(false);
        await aiWriteHost(page, "c.items.push({ id: 'a', type: 'sticky', x: 0, y: 0, w: 160, h: 100, text: 'AI が書き換えた', color: 'yellow' });");
        await expect.poll(() => items(page)).toEqual(['a:AI が書き換えた:yellow:0', 'b:B:yellow:400']);
        await undoBtn(page).click();
        await page.waitForTimeout(100);
        expect(await items(page), 'AI の文字のまま・写しは無い').toEqual(['a:AI が書き換えた:yellow:0', 'b:B:yellow:400']);
    });

    test('MCW-AC-4 TC-REV-UNDO-TEXT a の文字を書いた 1 歩のあとに AI が同じ文字を書き換えた: undo は AI の文字のまま・写しを作らない（正典 CanvasMerge の keepOurs — 同期の向きは今までどおり写しで両方残す）', async ({ page }) => {
        await setup(page, '');
        await page.evaluate((c) => (window as any).__testApi.initCanvas(c), await canonIn(page, twoStickies()));
        await page.locator('.canvas-item[data-id="a"]').dblclick();
        await page.keyboard.press('End');
        await page.keyboard.type('-user');
        await page.keyboard.press('Escape');
        await expect.poll(async () => JSON.parse((await savedText(page)) || '{"items":[]}').items.find((i: any) => i.id === 'a')?.text).toBe('A-user');
        await aiWriteHost(page, "c.items.find((i) => i.id === 'a').text = 'AI の文字';");
        await expect.poll(() => items(page)).toEqual(['a:AI の文字:yellow:0', 'b:B:yellow:400']);
        await undoBtn(page).click();
        await page.waitForTimeout(100);
        expect(await items(page)).toEqual(['a:AI の文字:yellow:0', 'b:B:yellow:400']);
        // 正典の 2 つの向き: keepOurs は今の中身を取って写しを作らず、戻せなかった所を数える。同期の向き（keepOurs なし）は写しで両方残す
        const dir = await page.evaluate(() => {
            const w = window as any, CMd = w.CanvasModel, G = w.CanvasMerge;
            const cn = (list: any[]) => CMd.serializeCanvas(CMd.parseCanvas(JSON.stringify({ version: 1, id: 'c', title: '', items: list, edges: [] })).canvas);
            const s = (text: string) => ({ id: 'a', type: 'sticky', x: 0, y: 0, w: 160, h: 100, text, color: 'yellow' });
            const after = cn([s('A-user')]), before = cn([s('A')]), cur = cn([s('AI の文字')]);
            const undo = G.mergeCanvasText(after, cur, before, { id: 'c' }, { keepOurs: true });
            const sync = G.mergeCanvasText(after, cur, before, { id: 'c' });
            return { undo: [JSON.parse(undo.text).items.map((i: any) => i.text), undo.conflicts], sync: [JSON.parse(sync.text).items.map((i: any) => i.text), sync.conflicts] };
        });
        expect(dir.undo).toEqual([['AI の文字'], 1]);
        expect(dir.sync).toEqual([['AI の文字', 'A'], 1]);
    });
});
