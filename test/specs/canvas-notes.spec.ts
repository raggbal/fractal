/**
 * canvas-notes.spec.ts — Notes のツリー・タブでキャンバスを作る / 開く / 保存する（spec 20261201-1713-canvas D3 / D6 / D8）
 *
 * AC-5: Notes でツリーの新規からキャンバスを作るとツリーに出て、タブで開き、編集が .canvas に保存される。
 *       ツリーの md・.out をキャンバスへ D&D するとリンクカードになる。
 *
 * ハーネス: test/build-standalone-notes.js → test/html/standalone-notes.html（本番と同じ notes-file-panel.js /
 * notes-canvas-dispatcher.js / canvas.js / notes-tab-manager.js）。host は本物（Node 側の handleNotesMessage +
 * NotesFileManager を一時フォルダの note に対して呼ぶ — mock は vscode だけ）。webview → host の message は
 * テスト bridge が記録したものをそのまま host に渡し、host → webview は __testApi.emitHostMessage で返す。
 */
import { test, expect, Page } from '@playwright/test';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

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
const L = require('../../src/shared/inapp-link-utils.js');

const dirs: string[] = [];
test.afterAll(() => { for (const d of dirs) { try { fs.rmSync(d, { recursive: true, force: true }); } catch { /* noop */ } } });

/** 一時フォルダの note（.out 1 つ・md 1 つ）と、webview ⇄ 本物の host の往復 */
async function boot(page: Page) {
    const note = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'canvas-notes-')));
    dirs.push(note);
    const fm = new H.NotesFileManager(note);
    fm.loadStructure();
    const outPath: string = fm.createFile('計画', null, null);
    const mdPath: string = fm.createMarkdownFile('メモ', null, null);
    fs.writeFileSync(mdPath, '# メモ\n\n本文の最初の行\n');
    fm.openFile(outPath);
    const folderName = path.basename(note);

    const fromHost: any[] = [];
    const sender = { postMessage: (m: unknown) => { fromHost.push(JSON.parse(JSON.stringify(m))); } };
    const platform: any = {
        navigated: [] as string[],
        navigateInAppLink: (href: string) => { platform.navigated.push(href); },
        openExternalLink: () => { /* noop */ },
        savePanelCollapsed: () => { /* noop */ },
        saveLastOpenedFile: () => { /* noop */ },
        mdMainClosed: () => { /* noop */ },
        getAllNoteFolders: () => [note],
        infos: [] as string[],
        showInformationMessage: (m: string) => { platform.infos.push(m); },
        // W10/W11: ツリーの clipboard → ツリー（本番 notesEditorProvider の pasteTreeClip の tree の枝と同じ呼び方）
        pasteTreeClip: async (clip: any, target: any, senderRef: any) => {
            const items = H.mh.normalizeTreeClipItems((clip || {}).items);
            if (!items.length || !target || target.kind !== 'tree') { return; }
            await H.mh.pasteTreeClipIntoTree(fm, senderRef, items, !(clip || {}).isCut,
                typeof target.parentId === 'string' ? target.parentId : null, Number(target.index ?? 0),
                { confirmLarge: async () => true, notifyLimitExceeded: () => { /* noop */ }, notifyOutcome: () => { /* noop */ } });
        },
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

    /** webview が送った message を本物の host に渡し、host の返事を webview に返す（返事が無くなるまで） */
    async function pump(): Promise<any[]> {
        const handled: any[] = [];
        for (let round = 0; round < 10; round++) {
            const msgs: any[] = await page.evaluate(() => {
                const api = (window as any).__testApi;
                // タブの切り替え（tab manager の bridge.openFile）は __testApi.messages に notesOpenFile で積まれる
                const tabOpens: any[] = [];
                for (let i = api.messages.length - 1; i >= 0; i--) {
                    if (api.messages[i] && api.messages[i].type === 'notesOpenFile') { tabOpens.unshift(api.messages.splice(i, 1)[0]); }
                }
                return api.notesMessages.splice(0).concat(tabOpens);
            });
            if (msgs.length === 0) { break; }
            for (const m of msgs) {
                // テスト bridge の openFile は {type:'openFile'} で記録する（本番 notes-host-bridge.js は notesOpenFile）
                const msg = m.type === 'openFile' ? { type: 'notesOpenFile', filePath: m.filePath } : m;
                handled.push(msg);
                await H.mh.handleNotesMessage(msg, fm, sender, platform);
            }
            const out = fromHost.splice(0);
            for (const r of out) {
                await page.evaluate((x) => {
                    const w = window as any;
                    w.__testApi.emitHostMessage(x);
                    // 本番 notes-host-bridge.js の onFileListChanged（window の message）の代わり — テスト bridge は handler を覚えるだけ
                    if (x && x.type === 'notesFileListChanged' && typeof w.__notesFileListHandler === 'function') {
                        w.__notesFileListHandler(x.fileList, x.currentFile, x.structure, x.noteFolderName);
                    }
                }, r);
            }
        }
        return handled;
    }
    return { note, fm, outPath, mdPath, folderName, pump, platform };
}

/** ツリーの新規から canvas を作って開く（+canvas → 名前 → Enter → host）。作った canvas の台帳の項目を返す */
async function createCanvasViaTree(page: Page, env: any, title: string): Promise<any> {
    await page.locator('#filePanelAddCanvas').click();
    const input = page.locator('#notesFileList .file-panel-item.is-canvas input.file-panel-rename-input');
    await input.fill(title);
    await input.press('Enter');
    await env.pump();
    await expect(page.locator('.canvas-container .canvas-root')).toBeVisible();
    return env.fm.listFiles().find((f: any) => f.kind === 'canvas' && f.title === title);
}

/** host の今のツリーを webview に描き直させる（本番の notesFileListChanged と同じ） */
async function refreshTree(page: Page, env: any) {
    await page.evaluate(({ fileList, cur, structure, folderName }) => {
        const w = window as any;
        if (typeof w.__notesFileListHandler === 'function') { w.__notesFileListHandler(fileList, cur, structure, folderName); }
    }, { fileList: env.fm.listFiles(), cur: env.fm.getCurrentFilePath(), structure: env.fm.getStructureForWebview(), folderName: env.folderName });
}

/** ツリーの行を canvas の上へ D&D（notes-file-panel.js の dragstart が積む dataTransfer をそのまま使う） */
async function dragTreeRowToCanvas(page: Page, itemId: string, dx: number, dy: number) {
    await page.evaluate(({ itemId, dx, dy }) => {
        const row = document.querySelector(`#notesFileList [data-item-id="${itemId}"]`) as HTMLElement;
        // フォルダの行は見出し（.file-panel-folder-header）がドラッグの元
        const header = row.dataset.itemType === 'folder' ? row.querySelector(':scope > .file-panel-folder-header') as HTMLElement | null : null;
        const src = header || row;
        const vp = document.querySelector('.canvas-container .canvas-viewport') as HTMLElement;
        const dt = new DataTransfer();
        src.dispatchEvent(new DragEvent('dragstart', { bubbles: true, dataTransfer: dt }));
        const r = vp.getBoundingClientRect();
        const x = r.left + dx, y = r.top + dy;
        vp.dispatchEvent(new DragEvent('dragenter', { bubbles: true, cancelable: true, dataTransfer: dt, clientX: x, clientY: y }));
        vp.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt, clientX: x, clientY: y }));
        vp.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt, clientX: x, clientY: y }));
        // 合成の DataTransfer は dropEffect が 'none' 固定（folder-view-dnd.spec TC-DCP-11 の注意）。drop が成立した dragend を
        // 再現するため、dragend の dataTransfer だけ dropEffect:'copy' の形に差し替える（除外の通知の条件を満たす）
        const end = new DragEvent('dragend', { bubbles: true });
        Object.defineProperty(end, 'dataTransfer', { value: { dropEffect: 'copy', getData: () => '' } });
        src.dispatchEvent(end);
    }, { itemId, dx, dy });
}

test.describe('canvas in Notes', () => {
    test('AC-5: ツリーの新規からキャンバスを作るとツリーに出てタブで開き、編集が .canvas に保存される', async ({ page }) => {
        const env = await boot(page);

        // 「+canvas」→ その場の新規行に名前を入れて Enter
        await page.locator('#filePanelAddCanvas').click();
        const input = page.locator('#notesFileList .file-panel-item.is-canvas input.file-panel-rename-input');
        await expect(input).toBeVisible();
        await input.fill('ボード');
        await input.press('Enter');
        const handled = await env.pump();
        const create = handled.find((m) => m.type === 'notesCreateCanvasFile');
        expect(create).toMatchObject({ title: 'ボード' });

        // host: 台帳（ext:'canvas'）と D1 の形のファイル
        const entry = env.fm.listFiles().find((f: any) => f.kind === 'canvas');
        expect(entry).toBeTruthy();
        const canvasPath: string = entry.filePath;
        expect(path.dirname(canvasPath)).toBe(env.note);
        const onDisk = JSON.parse(fs.readFileSync(canvasPath, 'utf8'));
        expect(onDisk).toEqual({ version: 1, id: entry.id, title: 'ボード', items: [], edges: [] });
        expect(env.fm.getStructure().items[entry.id]).toMatchObject({ type: 'file', ext: 'canvas', title: 'ボード' });

        // ツリーに出る（canvas の行）・メインペインは canvas（outliner は隠れる）・タブは kind 'canvas'
        const row = page.locator(`#notesFileList .file-panel-item.is-canvas[data-item-id="${entry.id}"]`);
        await expect(row).toBeVisible();
        await expect(row.locator('.file-panel-item-title')).toHaveText('ボード');
        await expect(row).toHaveClass(/active/);
        await expect(page.locator('.canvas-container .canvas-root')).toBeVisible();
        await expect(page.locator('.outliner-container')).toBeHidden();
        const tab = await page.evaluate(() => {
            const tm = (window as any).__testApi.tabManager;
            return tm.getTabs().find((t: any) => t.id === tm.getActiveId());
        });
        expect(tab).toMatchObject({ filePath: canvasPath, kind: 'canvas', title: 'ボード' });

        // 編集: 付箋を置いて文字を書く → 保存（編集のたび。webview が 300ms まとめる）が .canvas に届く
        await page.locator('.canvas-container [data-canvas-action="add-sticky"]').click();
        await expect(page.locator('.canvas-item--editing .canvas-item-text')).toBeVisible();
        await page.keyboard.type('最初の付箋');
        await page.keyboard.press('Escape');
        await expect.poll(async () => {
            await env.pump();
            const c = JSON.parse(fs.readFileSync(canvasPath, 'utf8'));
            return c.items.map((it: any) => [it.type, it.text]);
        }).toEqual([['sticky', '最初の付箋']]);
        // 保存の宛先は開いた canvas（filePath 付き）。.out には書かない
        const saves = handled.concat(await env.pump()).filter((m) => m.type === 'notesSaveCanvas');
        for (const s of saves) { expect(s.filePath).toBe(canvasPath); }
        expect(JSON.parse(fs.readFileSync(env.outPath, 'utf8')).title).toBe('計画');

        // 別のファイル（.out）へ切り替えて戻っても、保存した中身で開き直す（タブ = 同じ canvas）
        await page.locator(`#notesFileList [data-item-id="${path.basename(env.outPath, '.out')}"]`).click();
        await env.pump();
        await expect(page.locator('.outliner-container')).toBeVisible();
        await expect(page.locator('.canvas-container')).toBeHidden();
        await row.click();
        await env.pump();
        await expect(page.locator('.canvas-container .canvas-item .canvas-item-text')).toHaveText('最初の付箋');
    });

    test('AC-5: ツリーの md・.out をキャンバスへ D&D するとリンクカードになり、元のタイトル（md は冒頭も）が出る', async ({ page }) => {
        const env = await boot(page);
        await page.locator('#filePanelAddCanvas').click();
        const input = page.locator('#notesFileList .file-panel-item.is-canvas input.file-panel-rename-input');
        await input.fill('地図');
        await input.press('Enter');
        await env.pump();
        const entry = env.fm.listFiles().find((f: any) => f.kind === 'canvas');
        const canvasPath: string = entry.filePath;
        await expect(page.locator('.canvas-container .canvas-root')).toBeVisible();

        const mdId = path.basename(env.mdPath, '.md');
        const outId = path.basename(env.outPath, '.out');
        await dragTreeRowToCanvas(page, mdId, 200, 160);
        await dragTreeRowToCanvas(page, outId, 520, 160);
        await env.pump();   // リンクの解決（host が元から引く — D2）

        const cards = page.locator('.canvas-container .canvas-item');
        await expect(cards).toHaveCount(2);
        const mdCard = cards.filter({ has: page.locator('.canvas-link-title', { hasText: 'メモ' }) });
        await expect(mdCard).toHaveCount(1);
        await expect(mdCard.locator('.canvas-link-excerpt')).toHaveText('本文の最初の行');
        await expect(cards.filter({ has: page.locator('.canvas-link-title', { hasText: '計画' }) })).toHaveCount(1);

        // 保存される link は fractal://（タイトル・冒頭はファイルに持たない — D2）
        const mdLink = L.buildMdLink(env.folderName, mdId);
        const outLink = L.buildOutLink(env.folderName, outId);
        await expect.poll(async () => {
            await env.pump();
            const c = JSON.parse(fs.readFileSync(canvasPath, 'utf8'));
            return c.items.filter((it: any) => it.type === 'link').map((it: any) => it.link).sort();
        }).toEqual([mdLink, outLink].sort());
        const c = JSON.parse(fs.readFileSync(canvasPath, 'utf8'));
        for (const it of c.items) {
            expect(Object.keys(it)).not.toContain('title');
            expect(Object.keys(it)).not.toContain('excerpt');
        }

        // canvas の行もドラッグすると canvas のリンクを積む（ほかの canvas に置ける）。添付ファイルの行は積まない
        const raw = await page.evaluate((id) => {
            const src = document.querySelector(`#notesFileList [data-item-id="${id}"]`) as HTMLElement;
            const dt = new DataTransfer();
            src.dispatchEvent(new DragEvent('dragstart', { bubbles: true, dataTransfer: dt }));
            const v = dt.getData('application/x-fractal-tree-links');
            src.dispatchEvent(new DragEvent('dragend', { bubbles: true, dataTransfer: dt }));
            return v;
        }, entry.id);
        expect(JSON.parse(raw).urls).toEqual([L.buildCanvasLink(env.folderName, entry.id)]);
    });

    test('AC-5 / R2-AC-4: 右クリック「リンクを置く」のポップアップ（候補は本物の host — この note のツリー）で選んだ md がリンクカードになり、Cmd+クリックで新しいタブ・ダブルクリックで元を開く（D7 / D8）', async ({ page }) => {
        const env = await boot(page);
        await page.locator('#filePanelAddCanvas').click();
        const input = page.locator('#notesFileList .file-panel-item.is-canvas input.file-panel-rename-input');
        await input.fill('置き場');
        await input.press('Enter');
        await env.pump();
        await expect(page.locator('.canvas-container .canvas-root')).toBeVisible();

        const mdId = path.basename(env.mdPath, '.md');
        const mdLink = L.buildMdLink(env.folderName, mdId);
        const vp = page.locator('.canvas-container .canvas-viewport');
        const box = (await vp.boundingBox())!;
        await page.mouse.click(box.x + 260, box.y + 220, { button: 'right' });
        const item = page.locator('.canvas-container .canvas-context-menu [data-canvas-menu="place-link"]');
        await expect(item).toBeVisible();
        await item.click();
        // round2 D5: canvas の中のポップアップ。候補は host（notesCanvasLinkCandidates → canvasLinkCandidates）— 開いている canvas は出さない
        const picker = page.locator('.canvas-container .canvas-link-picker');
        await expect(picker).toBeVisible();
        const handled = await env.pump();
        expect(handled.find((m) => m.type === 'notesCanvasLinkCandidates')).toMatchObject({ filePath: expect.stringMatching(/\.canvas$/) });
        await expect(picker.locator('.canvas-link-picker-title')).toHaveText(['メモ', '計画']);
        await picker.locator('.canvas-link-picker-search').fill('メモ');
        await page.keyboard.press('Enter');
        await expect(picker).toHaveCount(0);
        await env.pump();
        const card = page.locator('.canvas-container .canvas-item');
        await expect(card).toHaveCount(1);
        await expect(card.locator('.canvas-link-title')).toHaveText('メモ');

        // Cmd/Ctrl+クリック → 同じ note の md は webview 内の新しいタブ（host が実体を引いて openInWebviewTab）
        const cb = (await card.boundingBox())!;
        await page.keyboard.down(process.platform === 'darwin' ? 'Meta' : 'Control');
        await page.mouse.click(cb.x + 30, cb.y + 30);
        await page.keyboard.up(process.platform === 'darwin' ? 'Meta' : 'Control');
        const h2 = await env.pump();
        expect(h2.find((m) => m.type === 'notesOpenCanvasLinkInNewTab')).toMatchObject({ href: mdLink });
        await expect.poll(async () => page.evaluate(() => (window as any).__testApi.tabManager.getTabs().map((t: any) => t.kind))).toEqual(['canvas', 'md']);
        expect(handled.concat(h2).some((m) => m.type === 'notesOpenFile' && m.filePath === env.mdPath)).toBe(true);

        // ダブルクリック → 既存の openLink（fractal:// は In-App リンクの解決へ）
        await page.evaluate(() => {
            const tm = (window as any).__testApi.tabManager;
            tm.activateTab(tm.getTabs()[0].id);
        });
        await env.pump();
        const card2 = page.locator('.canvas-container .canvas-item');
        await expect(card2).toHaveCount(1);
        const cb2 = (await card2.boundingBox())!;
        await page.mouse.dblclick(cb2.x + 30, cb2.y + 30);
        await env.pump();
        expect(env.platform.navigated).toEqual([mdLink]);
    });

    test('AC-5: ツリーの複数選択（md + .out）を canvas へ D&D すると全部リンクカードになり、「外しました」の通知は出ない', async ({ page }) => {
        const env = await boot(page);
        await page.locator('#filePanelAddCanvas').click();
        const input = page.locator('#notesFileList .file-panel-item.is-canvas input.file-panel-rename-input');
        await input.fill('まとめ');
        await input.press('Enter');
        await env.pump();
        await expect(page.locator('.canvas-container .canvas-root')).toBeVisible();
        const mdId = path.basename(env.mdPath, '.md');
        const outId = path.basename(env.outPath, '.out');
        const mod = process.platform === 'darwin' ? 'Meta' : 'Control';
        // cmd/ctrl+click = 開かずに選択に足す（FR-MSEL-03）
        await page.locator(`#notesFileList [data-item-id="${mdId}"]`).click({ modifiers: [mod] });
        await page.locator(`#notesFileList [data-item-id="${outId}"]`).click({ modifiers: [mod] });
        await dragTreeRowToCanvas(page, mdId, 300, 200);
        const handled = await env.pump();
        await expect(page.locator('.canvas-container .canvas-item')).toHaveCount(2);
        await expect(page.locator('.canvas-container .canvas-link-title', { hasText: '計画' })).toHaveCount(1);
        await expect(page.locator('.canvas-container .canvas-link-title', { hasText: 'メモ' })).toHaveCount(1);
        expect(handled.filter((m) => m.type === 'notifyError')).toEqual([]);

        // 対: canvas を含む選択を outliner へ落とすと、canvas も運ぶ（spec 20261208-1235-canvas-as-attachment D8 — ノードのキャンバスになる。
        // 前の版は canvas を外して知らせていた）。外すのは .out だけで、知らせは 1 回（黙って落とさない）
        await page.locator(`#notesFileList [data-item-id="${outId}"]`).click();
        await env.pump();
        await expect(page.locator('.outliner-container')).toBeVisible();
        const canvasId = env.fm.listFiles().find((f: any) => f.kind === 'canvas').id;
        await page.locator(`#notesFileList [data-item-id="${mdId}"]`).click({ modifiers: [mod] });
        await page.locator(`#notesFileList [data-item-id="${canvasId}"]`).click({ modifiers: [mod] });
        const notified = await page.evaluate(({ mdId }) => {
            const api = (window as any).__testApi;
            api.notesMessages.length = 0;
            const src = document.querySelector(`#notesFileList [data-item-id="${mdId}"]`) as HTMLElement;
            const tree = document.querySelector('.outliner-tree') as HTMLElement;
            const dt = new DataTransfer();
            src.dispatchEvent(new DragEvent('dragstart', { bubbles: true, dataTransfer: dt }));
            const r = tree.getBoundingClientRect();
            tree.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt, clientX: r.left + 20, clientY: r.top + 20 }));
            tree.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt, clientX: r.left + 20, clientY: r.top + 20 }));
            const end = new DragEvent('dragend', { bubbles: true });
            Object.defineProperty(end, 'dataTransfer', { value: { dropEffect: 'copy', getData: () => '' } });
            src.dispatchEvent(end);
            return {
                errors: api.notesMessages.filter((m: any) => m.type === 'notifyError').map((m: any) => m.message),
                batch: api.notesMessages.filter((m: any) => m.type === 'notesImportTreeItemsBatch').map((m: any) => m.items.map((it: any) => it.kind)),
            };
        }, { mdId });
        // 選択は .out（クリックで開いた行）+ md + canvas。md と canvas は結合 batch 1 回で（ツリーの並び順 — 新しい canvas は先頭）運び、
        // .out の分だけ 1 回知らせる
        expect(notified.batch).toEqual([['canvas', 'md']]);
        expect(notified.errors).toHaveLength(1);
        expect(notified.errors[0]).toContain('1 outline file(s) skipped');
        expect(notified.errors[0]).not.toContain('canvas');
    });

    test('AC-5: フォルダビュー（linkedfd）を開くと canvas は隠れ（1 面ずつ）、編集中の付箋の文字も保存される', async ({ page }) => {
        const env = await boot(page);
        const entry = await createCanvasViaTree(page, env, '下書き');
        await page.locator('.canvas-container [data-canvas-action="add-sticky"]').click();
        await expect(page.locator('.canvas-item--editing .canvas-item-text')).toBeVisible();
        await page.keyboard.type('書きかけ');   // Escape しないまま別の面へ
        await page.evaluate(() => (window as any).__folderViewDispatcher.showFolderView('fl-x', 'Docs'));
        await expect(page.locator('.canvas-container')).toBeHidden();
        await expect(page.locator('#folderViewContainer')).toBeVisible();
        expect(await page.evaluate(() => (window as any).__notesCanvasDispatcher.isCanvasShown())).toBe(false);
        await expect.poll(async () => {
            await env.pump();
            return JSON.parse(fs.readFileSync(entry.filePath, 'utf8')).items.map((it: any) => it.text);
        }).toEqual(['書きかけ']);
    });

    test('AC-5: ツリーで canvas を選んで Cmd+C → ツリーで Cmd+V すると canvas が複製される（webview の clipboard の経路 — L-20261105）', async ({ page }) => {
        const env = await boot(page);
        const entry = await createCanvasViaTree(page, env, '複製元');
        const mod = process.platform === 'darwin' ? 'Meta' : 'Control';
        await page.evaluate(() => navigator.clipboard.writeText('SENTINEL'));
        await page.evaluate((id) => {
            const el = document.querySelector(`.file-panel-item[data-item-id="${id}"]`) as HTMLElement;
            el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
            (document.getElementById('notesFileList') as HTMLElement).focus();
        }, entry.id);
        await page.keyboard.press(`${mod}+c`);
        await page.waitForTimeout(250);
        const clip = await page.evaluate(async () => {
            const out: Record<string, string> = {};
            for (const it of await navigator.clipboard.read()) {
                for (const t of ['text/plain', 'text/html']) { if (it.types.includes(t)) { out[t] = await (await it.getType(t)).text(); } }
            }
            return out;
        });
        const m = (clip['text/html'] || '').match(/data-fractal-tree-clip="([^"]*)"/);
        expect(m, 'canvas だけの選択で clipboard に何も書かれない（前の中身が残る）').not.toBeNull();
        const meta = JSON.parse(decodeURIComponent(m![1]));
        expect(meta.items.map((it: any) => [it.kind, it.id])).toEqual([['canvas', entry.id]]);

        await page.evaluate((c) => {
            (document.getElementById('notesFileList') as HTMLElement).focus();
            const dt = new DataTransfer();
            for (const k of Object.keys(c)) { dt.setData(k, c[k]); }
            document.body.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
        }, clip);
        const handled = await env.pump();
        expect(handled.find((x) => x.type === 'pasteTreeClip')).toBeTruthy();
        const canvases = env.fm.listFiles().filter((f: any) => f.kind === 'canvas');
        expect(canvases.map((f: any) => f.title).sort()).toEqual(['複製元', '複製元-1']);
        await expect(page.locator('#notesFileList .file-panel-item.is-canvas')).toHaveCount(2);
    });

    test('AC-5 / R2-AC-7: ツリーの添付を canvas へ落とすとリンクカード（ツリーのコピーの貼り付け・検索結果の D&D と同じ — round2 D11）。フォルダは行の id の付箋にせず、何も置かずに 1 回知らせる。md と添付の複数選択は全部リンクカード', async ({ page }) => {
        const env = await boot(page);
        const attId = env.fm.registerTreeFile('資料.pdf', '資料.pdf', null, 0, Buffer.from('%PDF-1.4'));
        env.fm.createFolder('棚', null, null);
        const folderId = (Object.values(env.fm.getStructure().items) as any[]).find((it) => it.type === 'folder' && it.title === '棚').id;
        await refreshTree(page, env);
        const entry = await createCanvasViaTree(page, env, '置き場');
        await expect(page.locator(`#notesFileList [data-item-id="${attId}"]`)).toBeVisible();
        const errorsOf = (msgs: any[]) => msgs.filter((m: any) => m.type === 'notifyError').map((m: any) => m.message);
        const filesBefore = fs.readdirSync(path.join(env.note, 'files')).sort();

        // 添付: file の In-App リンクのカード（元のファイル名）。知らせない
        await page.evaluate(() => { (window as any).__testApi.notesMessages.length = 0; });
        await dragTreeRowToCanvas(page, attId, 200, 160);
        let handled = await env.pump();
        await expect(page.locator('.canvas-container .canvas-item')).toHaveCount(1);
        await expect(page.locator('.canvas-container .canvas-link-title')).toHaveText('資料.pdf');
        expect(errorsOf(handled)).toEqual([]);

        // フォルダ: 何も置かず（行の id の付箋にしない）1 回知らせる
        await dragTreeRowToCanvas(page, folderId, 300, 300);
        handled = await env.pump();
        await page.waitForTimeout(200);
        await expect(page.locator('.canvas-container .canvas-item')).toHaveCount(1);
        expect(errorsOf(handled)).toEqual(['1 item(s) skipped — folders cannot be placed on a canvas.']);

        // md + 添付の複数選択: どちらもリンクカード（知らせない）
        const mdId = path.basename(env.mdPath, '.md');
        const mod = process.platform === 'darwin' ? 'Meta' : 'Control';
        // cmd/ctrl+click = 開かずに選択に足す（FR-MSEL-03）。前の drag で選ばれた行はそのまま（押すと外れる）
        for (const id of [mdId, attId]) {
            const row = page.locator(`#notesFileList [data-item-id="${id}"]`);
            if (!(await row.evaluate((el) => el.classList.contains('file-panel-selected')))) { await row.click({ modifiers: [mod] }); }
        }
        await expect(page.locator('#notesFileList .file-panel-item.file-panel-selected')).toHaveCount(2);
        await dragTreeRowToCanvas(page, mdId, 300, 200);
        handled = await env.pump();   // リンクの解決（host が元から引く）。webview の通知（notifyError）もここで host へ渡る
        await expect(page.locator('.canvas-container .canvas-item')).toHaveCount(3);
        await expect(page.locator('.canvas-container .canvas-link-title', { hasText: 'メモ' })).toHaveCount(1);
        expect(errorsOf(handled)).toEqual([]);
        // 保存されたのはリンクカード（ファイルのカードにして files/ へ写していない・実体は動かさない）
        await expect.poll(async () => {
            await env.pump();
            return JSON.parse(fs.readFileSync(entry.filePath, 'utf8')).items.map((it: any) => `${it.type} ${it.link}`).sort();
        }).toEqual([
            `link ${L.buildFileLink(env.folderName, attId)}`, `link ${L.buildFileLink(env.folderName, attId)}`, `link ${L.buildMdLink(env.folderName, mdId)}`,
        ].sort());
        expect(fs.readdirSync(path.join(env.note, 'files')).sort()).toEqual(filesBefore);
    });

    test('AC-5: 付箋の文字の編集中の右クリックは既定のメニューのまま（「リンクを置く」を出さない）', async ({ page }) => {
        const env = await boot(page);
        await createCanvasViaTree(page, env, '右クリック');
        await page.locator('.canvas-container [data-canvas-action="add-sticky"]').click();
        const ed = page.locator('.canvas-item--editing .canvas-item-text');
        await expect(ed).toBeVisible();
        expect(await ed.getAttribute('contenteditable')).toBe('plaintext-only');
        const b = (await ed.boundingBox())!;
        await page.mouse.click(b.x + b.width / 2, b.y + b.height / 2, { button: 'right' });
        await page.waitForTimeout(150);
        await expect(page.locator('.canvas-context-menu')).toHaveCount(0);
        // 編集していない所の右クリックは今までどおり（round2: メニューは canvas.js が持つ）
        await page.keyboard.press('Escape');
        const vp = (await page.locator('.canvas-container .canvas-viewport').boundingBox())!;
        await page.mouse.click(vp.x + 40, vp.y + vp.height - 40, { button: 'right' });   // 右下はミニマップ
        await expect(page.locator('.canvas-container .canvas-context-menu [data-canvas-menu="place-link"]')).toBeVisible();
    });

    test('AC-5: canvas に focus があるときの Cmd+F / Cmd+N は隠れた outliner に効かない（検索欄を開かない・node を足さない・focus を取らない）', async ({ page }) => {
        const env = await boot(page);
        const nodesBefore = await page.evaluate(() => document.querySelectorAll('.outliner-container .outliner-node').length);
        await createCanvasViaTree(page, env, '検索');
        await page.locator('.canvas-container .canvas-root').focus();
        const mod = process.platform === 'darwin' ? 'Meta' : 'Control';
        await page.keyboard.press(`${mod}+f`);
        await page.keyboard.press(`${mod}+n`);
        await page.waitForTimeout(200);
        const box = await page.evaluate(() => {
            const b = document.querySelector('.outliner-search-replace-box') as HTMLElement | null;
            return b ? b.style.display : 'none';
        });
        expect(box).toBe('none');
        expect(await page.evaluate(() => document.querySelectorAll('.outliner-container .outliner-node').length)).toBe(nodesBefore);
        expect(await page.evaluate(() => !!(document.activeElement && document.activeElement.closest('.canvas-container')))).toBe(true);
    });

    test('R2-AC-6: canvas でその向きに item の無い Option+← / → は canvas が止めない（外へ通す）が、隠れた outliner の履歴（戻る / 進む）は動かさない', async ({ page }) => {
        const env = await boot(page);
        // outliner に戻れる履歴を作る（検索の文字 2 つ — integration-outliner-search-undo-and-nav-shortcut と同じ作り方）
        const search = page.locator('.outliner-search-input');
        await search.fill('foo');
        await page.waitForTimeout(250);
        await search.fill('bar');
        await page.waitForTimeout(250);
        const navDisabled = () => page.evaluate(() => ['.outliner-nav-back-btn', '.outliner-nav-forward-btn']
            .map((s) => (document.querySelector(s) as HTMLButtonElement | null)?.disabled ?? null));
        expect(await navDisabled()).toEqual([false, true]);
        await createCanvasViaTree(page, env, '矢印');
        await page.locator('.canvas-container [data-canvas-action="add-sticky"]').click();
        await expect(page.locator('.canvas-item--editing')).toHaveCount(1);
        await page.keyboard.press('Escape');   // 書くのをやめて選んだまま（item は 1 つ — 左右に何も無い）
        await expect(page.locator('.canvas-container .canvas-item--editing')).toHaveCount(0);
        await page.evaluate(() => {
            const w = window as any;
            w.__altKeys = [];
            window.addEventListener('keydown', (e) => { if (e.altKey && /^Arrow/.test(e.key)) { w.__altKeys.push(e.key); } });
        });
        // 戻る（outliner が戻ると進むボタンが使えるようになる）
        await page.keyboard.press('Alt+ArrowLeft');
        await page.waitForTimeout(150);
        expect(await page.evaluate(() => (window as any).__altKeys)).toEqual(['ArrowLeft']);   // canvas は止めない
        expect(await navDisabled()).toEqual([false, true]);
        await page.keyboard.press('Alt+ArrowRight');
        await page.waitForTimeout(150);
        expect(await page.evaluate(() => (window as any).__altKeys)).toEqual(['ArrowLeft', 'ArrowRight']);
        expect(await navDisabled()).toEqual([false, true]);
        expect(await search.inputValue()).toBe('bar');
    });

    test('IC-AC-2（spec 20261207-1143-canvas-icon-libraries）: Notes の canvas の 図形 → アイコン を本物の host で通す — 一覧・見本の画像（host が読んだ data URL）・押して置く（note の images/ に写り、label・icon つきの画像として .canvas に保存）。別の canvas 宛ての返事は捨て、設定が変わった知らせ（filePath なし）で頼み直す。送る message は本番の notes-host-bridge.js と同じ形', async ({ page }) => {
        const env = await boot(page);
        // アイコン集（AWS の asset package と同じ形の一時フォルダ）
        const parent = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'canvas-notes-icons-')));
        dirs.push(parent);
        const svgOf = (c: string) => `<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64" viewBox="0 0 64 64"><rect width="64" height="64" fill="${c}"/></svg>`;
        const lib = path.join(parent, 'Asset-Package_07312025');
        const EC2 = 'Architecture-Service-Icons_07312025/Arch_Compute/64/Arch_Amazon-EC2_64.svg';
        const S3 = 'Architecture-Service-Icons_07312025/Arch_Storage/64/Arch_Amazon-Simple-Storage-Service_64.svg';
        for (const [rel, c] of [[EC2, '#ED7100'], [S3, '#7AA116']]) {
            fs.mkdirSync(path.dirname(path.join(lib, rel)), { recursive: true });
            fs.writeFileSync(path.join(lib, rel), svgOf(c));
        }
        const lib2 = path.join(parent, 'Azure_Public_Service_Icons');
        fs.mkdirSync(path.join(lib2, 'Icons', 'compute'), { recursive: true });
        fs.writeFileSync(path.join(lib2, 'Icons', 'compute', '10021-icon-service-Virtual-Machine.svg'), svgOf('#0078D4'));
        env.platform.getCanvasIconLibraries = () => [lib];

        // 本番の notes-host-bridge.js（vm で動かす）— テストの bridge が積んだ message と同じ形か確かめる（写しの drift の番人）
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        const vm = require('vm');
        const realSent: any[] = [];
        const win: any = { addEventListener: () => { /* noop */ }, __createSidePanelBridgeMethods: () => ({}) };
        vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../../src/shared/notes-host-bridge.js'), 'utf8'), {
            window: win, console, setTimeout, clearTimeout, document: { addEventListener: () => { /* noop */ } },
            acquireVsCodeApi: () => ({ postMessage: (m: unknown) => { realSent.push(JSON.parse(JSON.stringify(m))); }, getState: () => undefined, setState: () => undefined }),
        });
        const sameAsRealBridge = (msgs: any[]) => {
            for (const m of msgs) {
                realSent.length = 0;
                if (m.type === 'notesCanvasIcons') { win.notesHostBridge.requestCanvasIcons(m.filePath, m.requestId); }
                else if (m.type === 'notesCanvasIconThumbs') { win.notesHostBridge.requestCanvasIconThumbs(m.filePath, m.requestId, m.items); }
                else if (m.type === 'notesPlaceCanvasIcon') { win.notesHostBridge.placeCanvasIcon(m.filePath, m.requestId, m.library, m.path); }
                else { continue; }
                expect(realSent, m.type).toEqual([m]);
            }
        };

        const entry = await createCanvasViaTree(page, env, '構成図');
        const cv = page.locator('.canvas-container');
        await cv.locator('[data-canvas-action="shapes"]').click();
        await cv.locator('.canvas-palette-tab[data-palette-tab="icons"]').click();
        let handled = await env.pump();   // 一覧 → 描いた見本の画像 → 返事
        sameAsRealBridge(handled);
        expect(handled.filter((m) => m.type === 'notesCanvasIcons')).toEqual([{ type: 'notesCanvasIcons', filePath: entry.filePath, requestId: expect.any(String) }]);
        expect(handled.find((m) => m.type === 'notesCanvasIconThumbs')).toMatchObject({ filePath: entry.filePath, items: [{ library: lib, path: EC2 }, { library: lib, path: S3 }] });
        const tile = (name: string) => cv.locator(`.canvas-icon-tile[aria-label="${name}"]`);
        await expect(cv.locator('.canvas-icon-tile')).toHaveCount(2);
        // 分類 = 中のフォルダ（すべてに共通の上のフォルダは除く — host の正典）
        await expect(cv.locator('.canvas-icons-list .canvas-shapes-group-title')).toHaveText(['Compute', 'Storage']);
        await expect(tile('Amazon EC2').locator('img')).toHaveAttribute('src', 'data:image/svg+xml;base64,' + Buffer.from(svgOf('#ED7100')).toString('base64'));

        // 押して置く: note の images/ に写り、label・icon つきの画像（version 2）として保存される
        await tile('Amazon EC2').click();
        handled = await env.pump();
        sameAsRealBridge(handled);
        expect(handled.find((m) => m.type === 'notesPlaceCanvasIcon')).toMatchObject({ filePath: entry.filePath, library: lib, path: EC2 });
        await expect(cv.locator('.canvas-item .canvas-icon-label')).toHaveText(['Amazon EC2']);
        expect(fs.readFileSync(path.join(env.note, 'images', 'Arch_Amazon-EC2_64.svg'), 'utf8')).toBe(svgOf('#ED7100'));
        await expect.poll(async () => {
            await env.pump();
            const c = JSON.parse(fs.readFileSync(entry.filePath, 'utf8'));
            return [c.version, c.items.map((it: any) => [it.type, it.src, it.label, it.icon])];
        }).toEqual([2, [['image', 'images/Arch_Amazon-EC2_64.svg', 'Amazon EC2', { library: 'Asset-Package_07312025', path: EC2 }]]]);

        // 別の canvas 宛ての返事（前に開いていた canvas — filePath が違う）は捨てる: 置いた返事・一覧の返事
        const other = path.join(env.note, 'other.canvas');
        const runHostRewriting = async (rewrite: (m: any) => any) => {
            const msgs: any[] = await page.evaluate(() => (window as any).__testApi.notesMessages.splice(0));
            sameAsRealBridge(msgs);
            const replies: any[] = [];
            const sender = { postMessage: (m: unknown) => { replies.push(JSON.parse(JSON.stringify(m))); } };
            for (const m of msgs) { await H.mh.handleNotesMessage(m, env.fm, sender, env.platform); }
            // host の返事は頼んだ canvas 宛て（filePath — 振り分けが前の canvas 宛ての返事を捨てる印）
            for (const r of replies.filter((x) => /^canvasIcon/.test(x.type))) { expect(r.filePath, r.type).toBe(entry.filePath); }
            for (const r of replies) { await page.evaluate((x) => (window as any).__testApi.emitHostMessage(x), rewrite(r)); }
            return msgs;
        };
        await tile('Amazon Simple Storage Service').click();
        const placeMsgs = await runHostRewriting((r) => (r.type === 'canvasIconPlaced' ? { ...r, filePath: other } : r));
        expect(placeMsgs.map((m) => m.type)).toEqual(['notesPlaceCanvasIcon']);
        await page.waitForTimeout(150);
        await expect(cv.locator('.canvas-item')).toHaveCount(1);
        await cv.locator('.canvas-palette-tab[data-palette-tab="shapes"]').click();
        await cv.locator('.canvas-palette-tab[data-palette-tab="icons"]').click();
        await runHostRewriting((r) => (r.type === 'canvasIcons' ? { ...r, filePath: other, libraries: [], icons: [] } : r));
        await page.waitForTimeout(150);
        await expect(cv.locator('.canvas-icon-tile')).toHaveCount(2);   // 捨てた（届いていれば集が無い案内になる）
        expect(await cv.locator('.canvas-icons-note').count()).toBe(0);

        // 設定が変わった（host の canvasIconsChanged — 宛先なし: 開いている canvas へ）: 一覧を出しているので頼み直し、足した集が入る
        env.platform.getCanvasIconLibraries = () => [lib, lib2];
        await page.evaluate(() => (window as any).__testApi.emitHostMessage({ type: 'canvasIconsChanged' }));
        handled = await env.pump();
        expect(handled.filter((m) => m.type === 'notesCanvasIcons')).toHaveLength(1);
        await expect(cv.locator('.canvas-icon-tile')).toHaveCount(3);
        await expect(tile('Virtual Machine')).toBeVisible();
    });

    // spec 20261215-1541-mcp-canvas-write D4 で改めた（前の期待: 画面の編集は書かずに外の中身で読み直し、「最後の編集は保存しなかった」を知らせる）。今は host が
    // 正典 canvas-merge で混ぜて書き、画面も混ぜた中身になる（知らせない）。混ぜられないときだけ前の扱い（canvas-external-merge-host.spec.ts MCW-AC-3）
    test('AC-5: 外で書き換えた canvas に、古い中身を元にした画面の編集が届いても、外の変更も画面の編集も消さず、host が正典で混ぜて書き、画面も混ぜた中身になる（D6 の楽観ロック → spec 20261215-1541 D4）', async ({ page }) => {
        const env = await boot(page);
        const entry = await createCanvasViaTree(page, env, '共有');
        // 外（MCP の rename・別の画面・同期）が書いた。webview にはまだ届いていない（watcher の前）
        const ext = JSON.parse(fs.readFileSync(entry.filePath, 'utf8'));
        ext.title = '外の名前';
        ext.items = [{ id: 'x1', type: 'sticky', x: 0, y: 0, w: 160, h: 120, text: '外の付箋', color: 'yellow' }];
        const extText = JSON.stringify(ext, null, 2) + '\n';
        fs.writeFileSync(entry.filePath, extText);
        // 画面は古い中身のまま編集する
        await page.locator('.canvas-container [data-canvas-action="add-shape"][data-shape="rect"]').click();
        await expect.poll(async () => {
            await env.pump();
            return JSON.parse(fs.readFileSync(entry.filePath, 'utf8')).items.map((it: any) => it.type).sort();
        }).toEqual(['shape', 'sticky']);
        expect(JSON.parse(fs.readFileSync(entry.filePath, 'utf8')).title).toBe('外の名前');
        expect(env.platform.infos).toEqual([]);
        await expect(page.locator('.canvas-container .canvas-item[data-id="x1"] .canvas-item-text')).toHaveText('外の付箋');
        await expect(page.locator('.canvas-container .canvas-item')).toHaveCount(2);
        // 混ぜた後の編集も書ける（混ぜた中身を元に — 衝突にならない）
        await page.locator('.canvas-container [data-canvas-action="add-shape"][data-shape="rect"]').click();
        await expect.poll(async () => {
            await env.pump();
            return JSON.parse(fs.readFileSync(entry.filePath, 'utf8')).items.map((it: any) => it.type).sort();
        }).toEqual(['shape', 'shape', 'sticky']);
        expect(JSON.parse(fs.readFileSync(entry.filePath, 'utf8')).title).toBe('外の名前');
        expect(env.platform.infos).toEqual([]);
    });
});
