/**
 * spec 20261217-1248-desktop-standalone-files — the BUILT desktop app (E2E build — see harness.ts) opens a .md / .out /
 * .canvas outside a note on its own: real pages, real typing, files on disk checked. The steps without the real windows
 * are in test/unit/desktop-standalone-files.spec.ts (DSF-AC-1…7); this is where the windows, the sidebar page, the menus,
 * the keys and the dialogs of D1–D7 meet (AC-8 — Finder itself — stays manual).
 *
 *   build:  npm run compile && cd electron && npm run build:shim && npm run pack:e2e
 *   run:    npx playwright test test/e2e-electron-app/desktop-standalone-files.spec.ts
 *
 * Each test: a temp HOME (two .fractal lists — default.fractal with note-a, other.fractal with note-b), a temp profile
 * (--fractal-user-data), FRACTAL_NO_EXTERNAL=1 (Finder / browser are logged, never opened). The native panels (open /
 * save / message box) are answered by replacing electron's dialog functions in the main process.
 */
import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { NotesFileManager } from '../../src/shared/notes-file-manager';
import {
    appWindows,
    assertE2EBuild,
    clickMenu,
    isPanelPage,
    launchApp,
    launchEnv,
    launchTarget,
    menuLabels,
    outTexts,
    rmrf,
    sidebarPages,
    waitForFile,
    type MenuItemLike,
} from './harness';

// eslint-disable-next-line @typescript-eslint/no-var-requires
const CanvasModel = require('../../src/shared/canvas-model');

interface Fixture {
    tmp: string;
    home: string;
    userData: string;
    files: string;
    noteA: string;
    noteB: string;
    /** a note no .fractal lists, with an md item */
    loose: { dir: string; md: string };
    defaultList: string;
    otherList: string;
    log(): string;
}

function makeNote(dir: string, title: string): { dir: string; out: string; md: string } {
    fs.mkdirSync(dir, { recursive: true });
    const fm = new NotesFileManager(dir);
    fm.loadStructure();
    const out = fm.createFile(`${title} outline`);
    const md = fm.createMarkdownFile(`${title} page`);
    fm.dispose();
    return { dir, out, md };
}

function makeFixture(): Fixture {
    const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fx-e2e-dsf-')));
    const home = path.join(tmp, 'home');
    const userData = path.join(tmp, 'userData');
    const files = path.join(tmp, 'files');
    fs.mkdirSync(home, { recursive: true });
    fs.mkdirSync(files, { recursive: true });
    const noteA = makeNote(path.join(tmp, 'notes', 'note-a'), 'note-a').dir;
    const noteB = makeNote(path.join(tmp, 'notes', 'note-b'), 'note-b').dir;
    const loose = makeNote(path.join(tmp, 'elsewhere', 'loose'), 'loose');
    const fractal = path.join(home, '.fractal');
    fs.mkdirSync(fractal, { recursive: true });
    const defaultList = path.join(fractal, 'default.fractal');
    const otherList = path.join(fractal, 'other.fractal');
    fs.writeFileSync(defaultList, JSON.stringify({ version: 1, notes: [noteA] }, null, 2) + '\n');
    fs.writeFileSync(otherList, JSON.stringify({ version: 1, notes: [noteB] }, null, 2) + '\n');
    // both lists registered, default.fractal active (the extension's own globalState keys)
    fs.mkdirSync(path.join(userData, 'User'), { recursive: true });
    fs.writeFileSync(
        path.join(userData, 'User', 'globalState.json'),
        JSON.stringify({ notesDefaultFractalCreated: true, notesRegistries: [defaultList, otherList], activeNotesRegistry: defaultList })
    );
    return {
        tmp,
        home,
        userData,
        files,
        noteA,
        noteB,
        loose: { dir: loose.dir, md: loose.md },
        defaultList,
        otherList,
        log: () => {
            try {
                return fs.readFileSync(path.join(userData, 'logs', 'main.log'), 'utf8');
            } catch {
                return '';
            }
        },
    };
}

function outJson(texts: string[]): string {
    const nodes: Record<string, unknown> = {};
    const rootIds: string[] = [];
    texts.forEach((text, i) => {
        const id = `n${i + 1}`;
        rootIds.push(id);
        nodes[id] = { id, parentId: null, children: [], text, tags: [], isPage: false, pageId: null, collapsed: false, checked: null, subtext: '', images: [], filePath: null };
    });
    return JSON.stringify({ version: 1, title: 'plan', rootIds, nodes }, null, 2);
}

/** A fractal-res page not in `known` that has `selector`. */
async function nextEditorPage(app: ElectronApplication, known: readonly Page[], selector: string, timeoutMs = 60000): Promise<Page> {
    const end = Date.now() + timeoutMs;
    for (;;) {
        for (const p of app.windows().filter((x) => isPanelPage(x) && !known.includes(x) && !x.isClosed())) {
            if (await p.locator(selector).count().catch(() => 0)) {
                return p;
            }
        }
        if (Date.now() > end) {
            throw new Error(`no new editor page with ${selector}`);
        }
        await new Promise((r) => setTimeout(r, 150));
    }
}

function editorPages(app: ElectronApplication): Page[] {
    return app.windows().filter((p) => isPanelPage(p) && !p.isClosed());
}

/** File > Open File… with the open panel answering `files`. */
async function openFileViaMenu(app: ElectronApplication, files: string[]): Promise<void> {
    await app.evaluate(({ dialog }, answer) => {
        (dialog as unknown as { showOpenDialog: unknown }).showOpenDialog = async () => ({ canceled: false, filePaths: answer });
    }, files);
    await clickMenu(app, 'File', 'Open File…');
}

/** The save panel's next answers (undefined = cancelled), in order. */
async function answerSavePanels(app: ElectronApplication, answers: Array<string | undefined>): Promise<void> {
    await app.evaluate(({ dialog }, list) => {
        const g = globalThis as unknown as { __fxSaves: Array<string | null>; __fxSaveTitles: string[] };
        g.__fxSaves = list.slice();
        g.__fxSaveTitles = [];
        (dialog as unknown as { showSaveDialog: unknown }).showSaveDialog = async (...a: unknown[]) => {
            const opts = a[a.length - 1] as { title?: string };
            g.__fxSaveTitles.push(opts.title ?? '');
            const next = g.__fxSaves.shift();
            return next ? { canceled: false, filePath: next } : { canceled: true, filePath: undefined };
        };
    }, answers.map((x) => x ?? null));
}

/** The message boxes' next answers (by button label); every box shown is recorded. */
async function answerMessageBoxes(app: ElectronApplication, labels: string[]): Promise<void> {
    await app.evaluate(({ dialog }, list) => {
        const g = globalThis as unknown as { __fxBoxAnswers: string[]; __fxBoxes: Array<{ message: string; detail?: string; buttons: string[] }> };
        g.__fxBoxAnswers = list.slice();
        g.__fxBoxes = [];
        (dialog as unknown as { showMessageBox: unknown }).showMessageBox = async (...a: unknown[]) => {
            const opts = a[a.length - 1] as { message: string; detail?: string; buttons?: string[]; cancelId?: number };
            const buttons = opts.buttons ?? ['OK'];
            g.__fxBoxes.push({ message: opts.message, detail: opts.detail, buttons });
            const want = g.__fxBoxAnswers.shift();
            const i = want ? buttons.indexOf(want) : -1;
            return { response: i >= 0 ? i : opts.cancelId ?? 0, checkboxChecked: false };
        };
    }, labels);
}

async function boxes(app: ElectronApplication): Promise<Array<{ message: string; detail?: string; buttons: string[] }>> {
    return app.evaluate(() => (globalThis as unknown as { __fxBoxes?: Array<{ message: string; detail?: string; buttons: string[] }> }).__fxBoxes ?? []);
}

/** Captures the next native popup menu (Menu.popup) instead of showing it. */
async function captureNextPopup(app: ElectronApplication): Promise<void> {
    await app.evaluate(({ Menu }) => {
        const g = globalThis as unknown as { __fxPopup?: unknown; __fxOrigPopup?: unknown };
        g.__fxPopup = undefined;
        if (!g.__fxOrigPopup) {
            g.__fxOrigPopup = Menu.prototype.popup;
        }
        Menu.prototype.popup = function (this: unknown) {
            g.__fxPopup = this;
        };
    });
}

async function popupLabels(app: ElectronApplication): Promise<string[]> {
    await expect.poll(() => app.evaluate(() => !!(globalThis as unknown as { __fxPopup?: unknown }).__fxPopup), { timeout: 10000 }).toBe(true);
    return app.evaluate(() => {
        const m = (globalThis as unknown as { __fxPopup: { items: MenuItemLike[] } }).__fxPopup;
        return m.items.map((i) => (i.type === 'separator' ? '---' : i.label));
    });
}

async function clickPopupItem(app: ElectronApplication, label: string): Promise<void> {
    const ok = await app.evaluate((_e, l) => {
        const m = (globalThis as unknown as { __fxPopup?: { items: MenuItemLike[] } }).__fxPopup;
        const it = m?.items.find((i) => i.label === l);
        if (!it) {
            return false;
        }
        it.click();
        return true;
    }, label);
    expect(ok, `popup item ${label}`).toBe(true);
}

/** Makes the window with this title the key window (sidebar.spec.ts makeKeyWindow — Cmd+W acts on the key window only). */
async function makeKeyWindow(app: ElectronApplication, title: string): Promise<() => Promise<void>> {
    await app.evaluate(({ BaseWindow }, t) => BaseWindow.getAllWindows().find((w: { getTitle(): string }) => w.getTitle() === t)?.focus(), title);
    for (const end = Date.now() + 3000; Date.now() < end; ) {
        if (await app.evaluate(({ BaseWindow }, t) => BaseWindow.getFocusedWindow()?.getTitle() === t, title)) {
            return async () => undefined;
        }
        await new Promise((r) => setTimeout(r, 100));
    }
    const stubbed = await app.evaluate(({ BaseWindow }, t) => {
        const target = BaseWindow.getAllWindows().find((w: { getTitle(): string }) => w.getTitle() === t);
        if (!target) {
            return false;
        }
        const g = globalThis as unknown as { __fxGetFocused?: unknown };
        g.__fxGetFocused = g.__fxGetFocused ?? BaseWindow.getFocusedWindow;
        BaseWindow.getFocusedWindow = () => (target.isDestroyed() ? null : target);
        return true;
    }, title);
    expect(stubbed, `a window titled "${title}"`).toBe(true);
    return async () => {
        await app.evaluate(({ BaseWindow }) => {
            const g = globalThis as unknown as { __fxGetFocused?: typeof BaseWindow.getFocusedWindow };
            if (g.__fxGetFocused) {
                BaseWindow.getFocusedWindow = g.__fxGetFocused;
                g.__fxGetFocused = undefined;
            }
        });
    };
}

async function titles(app: ElectronApplication): Promise<string[]> {
    return (await appWindows(app)).map((w) => w.title).sort();
}

/** The Open Files rows of a sidebar page: [name, folder, dirty, shown]. */
async function fileRows(sidebar: Page): Promise<Array<[string, string, boolean, boolean]>> {
    return sidebar.locator('.pane.files .row.file').evaluateAll((rows) =>
        rows.map((r) => [
            r.querySelector('.label')?.textContent ?? '',
            r.querySelector('.description')?.textContent ?? '',
            r.classList.contains('dirty'),
            r.classList.contains('shown'),
        ]) as Array<[string, string, boolean, boolean]>
    );
}

function fileRow(sidebar: Page, name: string) {
    return sidebar.locator('.pane.files .row.file', { has: sidebar.locator('.label', { hasText: new RegExp(`^${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`) }) });
}

function noteRow(sidebar: Page, label: string) {
    return sidebar.locator('.pane[data-view="notesExplorer"] .row', { has: sidebar.locator('.label', { hasText: new RegExp(`^${label}$`) }) });
}

/** Records in the sidebar page whether a dirty (●) file row ever showed (it shows for about a second before the auto save). */
async function watchDirtyRows(sidebar: Page): Promise<void> {
    await sidebar.evaluate(() => {
        const g = window as unknown as { __fxDirtySeen: string[] };
        g.__fxDirtySeen = [];
        const look = () => {
            for (const r of Array.from(document.querySelectorAll('.row.file.dirty'))) {
                const n = r.querySelector('.label')?.textContent ?? '';
                if (!g.__fxDirtySeen.includes(n)) {
                    g.__fxDirtySeen.push(n);
                }
            }
        };
        new MutationObserver(look).observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['class'] });
    });
}

function logProblems(fx: Fixture): string[] {
    return fx
        .log()
        .split('\n')
        .filter((l) => /\[warn\]|\[error\]|WARN|ERROR|threw|failed/i.test(l))
        .map((l) => l.slice(0, 300));
}

test.describe('desktop app (Electron) — files on their own (spec 20261217-1248)', () => {
    test.skip(process.platform !== 'darwin', 'the desktop app is built for macOS only');
    test.describe.configure({ mode: 'serial' });
    test.setTimeout(300000);

    test('D1 / D2 / D6 / D7: Open File… → the md editor on its own in the window, listed at the bottom of the sidebar (● while unsaved, auto save, Cmd+S); back and forth with the note; Cmd+. shows the source, no "Open in Text Editor", Cmd+L leaves the clipboard; open-file goes to the window last used and the same file comes forward; Open Files stays when the .fractal changes; right-click Open in New Window / Reveal in Finder; × closes (saved)', async () => {
        const fx = makeFixture();
        const md = path.join(fx.files, 'memo.md');
        const out = path.join(fx.files, 'plan.out');
        fs.writeFileSync(md, '# Memo\n\nfirst line\n');
        fs.writeFileSync(out, outJson(['first node']));
        const diag: string[] = [];
        const app = await launchApp(fx);
        try {
            const [sidebar] = await sidebarPages(app);
            const notePage = await nextEditorPage(app, [], '.notes-layout');
            await expect.poll(() => titles(app)).toEqual(['Notes: note-a']);
            await expect(sidebar.locator('.pane.files')).toHaveCount(0); // no file: no section

            // --- File > Open File… ---
            await openFileViaMenu(app, [md]);
            const page = await nextEditorPage(app, [notePage], '#editor[contenteditable]');
            const editor = page.locator('#editor');
            await expect(editor).toContainText('first line', { timeout: 30000 });
            await expect.poll(() => titles(app)).toEqual(['memo.md']);
            await expect.poll(() => fileRows(sidebar)).toEqual([['memo.md', 'files', false, true]]);
            const panes = await sidebar.locator('.sections > .pane').evaluateAll((ps) => ps.map((p) => (p as HTMLElement).dataset.view));
            expect(panes[panes.length - 1]).toBe('fractal.desktop.openFiles'); // at the bottom
            await expect.poll(() => menuLabels(app, 'File')).toEqual(expect.arrayContaining(['New File', 'Open File…', 'Close File', 'Reveal File in Finder']));

            // --- typing: ● while unsaved, saved by itself about 1 s later ---
            await watchDirtyRows(sidebar);
            await editor.click();
            await page.keyboard.press('Meta+ArrowDown');
            await page.keyboard.press('Enter');
            await page.keyboard.type('typed on its own');
            const t0 = Date.now();
            const afterType = await waitForFile(md, (s) => s.includes('typed on its own'), 10000);
            diag.push(`auto save reached the disk ${Date.now() - t0} ms after typing`);
            expect(afterType).toContain('typed on its own');
            await expect.poll(() => sidebar.evaluate(() => (window as unknown as { __fxDirtySeen: string[] }).__fxDirtySeen)).toEqual(['memo.md']);
            await expect.poll(() => fileRows(sidebar)).toEqual([['memo.md', 'files', false, true]]);

            // --- Cmd+S: at once ---
            await page.keyboard.type(' plus Cmd+S');
            await page.keyboard.press('Meta+s');
            const afterCmdS = await waitForFile(md, (s) => s.includes('plus Cmd+S'), 800);
            expect(afterCmdS).toContain('plus Cmd+S');

            // --- D7: Cmd+. — the View menu's item for the extension's key (package.json) shows the md source. The page leaves
            // the key alone (as in VS Code), so macOS hands it to the menu; Playwright's keys are not OS key events (they never
            // reach the menu), so the item is run the way the key runs it ---
            await expect.poll(() => menuLabels(app, 'View')).toEqual(expect.arrayContaining(['Toggle Source Mode', 'Translate']));
            const accel = await app.evaluate(({ Menu }) => {
                const view = Menu.getApplicationMenu()?.items.find((i) => i.label === 'View');
                return view?.submenu?.items.find((i) => i.label === 'Toggle Source Mode')?.accelerator ?? null;
            });
            expect(accel).toBe('Cmd+.');
            const pageLeavesIt = await page.evaluate(() => {
                const ev = new KeyboardEvent('keydown', { key: '.', code: 'Period', metaKey: true, bubbles: true, cancelable: true });
                (document.getElementById('editor') as HTMLElement).dispatchEvent(ev);
                return !ev.defaultPrevented;
            });
            expect(pageLeavesIt).toBe(true);
            const sourceShown = () => page.evaluate(() => { const s = document.getElementById('sourceEditor'); return !!s && getComputedStyle(s).display !== 'none'; });
            await clickMenu(app, 'View', 'Toggle Source Mode');
            await expect.poll(sourceShown, { timeout: 5000 }).toBe(true);
            await clickMenu(app, 'View', 'Toggle Source Mode');
            await expect.poll(sourceShown, { timeout: 5000 }).toBe(false);
            expect(await page.locator('[data-action="openInTextEditor"]').evaluateAll((bs) => bs.filter((b) => getComputedStyle(b).display !== 'none').length)).toBe(0);
            expect(await page.evaluate(() => document.documentElement.getAttribute('data-host-chat'))).toBe('false');
            // Cmd+L (VS Code: the selection for the chat — it copies the md): left alone here
            await app.evaluate(({ clipboard }) => clipboard.writeText('clipboard before Cmd+L'));
            await editor.locator('p').first().click({ clickCount: 3 });
            await page.keyboard.press('Meta+l');
            await page.waitForTimeout(800);
            expect(await app.evaluate(({ clipboard }) => clipboard.readText())).toBe('clipboard before Cmd+L');

            // --- back and forth with the note (the sidebar) ---
            await noteRow(sidebar, 'note-a').click();
            await expect.poll(() => titles(app)).toEqual(['Notes: note-a']);
            await expect.poll(() => fileRows(sidebar)).toEqual([['memo.md', 'files', false, false]]);
            await fileRow(sidebar, 'memo.md').click();
            await expect.poll(() => titles(app)).toEqual(['memo.md']);
            await expect.poll(() => fileRows(sidebar)).toEqual([['memo.md', 'files', false, true]]);

            // --- D6: Finder (open-file) → the window last used; the same file again → it comes forward, no second one ---
            await app.evaluate(({ app: a }, p) => {
                a.emit('open-file', { preventDefault: () => undefined }, p);
            }, out);
            const outPage = await nextEditorPage(app, [notePage, page], '.outliner-container');
            await expect(outPage.locator('.outliner-node .outliner-text').first()).toContainText('first node', { timeout: 30000 });
            await expect.poll(() => titles(app)).toEqual(['plan.out']);
            await expect.poll(() => fileRows(sidebar)).toEqual([
                ['memo.md', 'files', false, false],
                ['plan.out', 'files', false, true],
            ]);
            const pagesBefore = editorPages(app).length;
            await app.evaluate(({ app: a }, p) => {
                a.emit('open-file', { preventDefault: () => undefined }, p);
            }, md);
            await expect.poll(() => titles(app)).toEqual(['memo.md']);
            await page.waitForTimeout(800);
            expect(editorPages(app).length).toBe(pagesBefore);

            // --- the .fractal changes (Fractal List → other.fractal): Notes shows its notes, Open Files stays ---
            await sidebar.locator('.pane[data-view="notesLists"] .row', { has: sidebar.locator('.label', { hasText: /^other\.fractal$/ }) }).click();
            await expect(sidebar.locator('.pane[data-view="notesExplorer"] .row .label')).toHaveText(['note-b'], { timeout: 15000 });
            expect(await fileRows(sidebar)).toEqual([
                ['memo.md', 'files', false, true],
                ['plan.out', 'files', false, false],
            ]);

            // --- right-click: Open in New Window / Reveal in Finder / Close ---
            await captureNextPopup(app);
            await fileRow(sidebar, 'plan.out').click({ button: 'right' });
            expect(await popupLabels(app)).toEqual(['Open in New Window', 'Reveal in Finder', '---', 'Close']);
            await clickPopupItem(app, 'Reveal in Finder');
            await expect.poll(() => fx.log().includes(`(no-external) showItemInFolder ${out}`)).toBe(true);
            await captureNextPopup(app);
            await fileRow(sidebar, 'plan.out').click({ button: 'right' });
            await popupLabels(app);
            await clickPopupItem(app, 'Open in New Window');
            await expect.poll(async () => (await appWindows(app)).length).toBe(2);
            await expect.poll(() => titles(app)).toEqual(['memo.md', 'plan.out']);
            const sidebars = await sidebarPages(app, 2);
            const second = sidebars.find((s) => s !== sidebar)!;
            await expect.poll(() => fileRows(second)).toEqual([['plan.out', 'files', false, true]]);
            await expect.poll(() => fileRows(sidebar)).toEqual([['memo.md', 'files', false, true]]);
            expect(outPage.isClosed()).toBe(false); // the page moved with it

            // --- × on the row: closed, saved first ---
            await editor.click();
            await page.keyboard.press('Meta+ArrowDown');
            await page.keyboard.type(' closing by the x');
            const closed = page.waitForEvent('close', { timeout: 20000 });
            await fileRow(sidebar, 'memo.md').hover();
            await fileRow(sidebar, 'memo.md').locator('.file-close').click();
            await closed;
            expect(await waitForFile(md, (s) => s.includes('closing by the x'), 3000)).toContain('closing by the x');
            await expect(sidebar.locator('.pane.files')).toHaveCount(0);
        } finally {
            await app.close();
            // eslint-disable-next-line no-console
            console.log(`[D1/D2/D6/D7] diagnostics:\n  ${[...diag, ...logProblems(fx)].join('\n  ')}`);
            rmrf(fx.tmp);
        }
    });

    test('D4 / D2 / D5: File > New File (Markdown / Outliner / Canvas — the save panel first, cancelled = nothing); a file that cannot be written: closing asks — Cancel keeps it, Save As… writes a copy; quitting with one asks too (Close Without Saving); a note\'s own file from Finder opens in its note', async () => {
        const fx = makeFixture();
        const diag: string[] = [];
        const app = await launchApp(fx);
        let quit = false;
        try {
            const [sidebar] = await sidebarPages(app);
            const notePage = await nextEditorPage(app, [], '.notes-layout');
            await expect.poll(() => titles(app)).toEqual(['Notes: note-a']);

            // --- D4: New File ---
            expect(await menuLabels(app, 'File', 'New File')).toEqual(['Markdown…', 'Outliner…', 'Canvas…']);
            await answerSavePanels(app, [undefined]);
            await clickMenu(app, 'File', 'New File', 'Outliner…');
            await notePage.waitForTimeout(1000);
            expect(fs.readdirSync(fx.files)).toEqual([]); // cancelled: nothing made
            const newMd = path.join(fx.files, 'Fresh.md');
            await answerSavePanels(app, [newMd]);
            await clickMenu(app, 'File', 'New File', 'Markdown…');
            const mdPage = await nextEditorPage(app, [notePage], '#editor[contenteditable]');
            await expect.poll(() => titles(app)).toEqual(['Fresh.md']);
            expect(fs.readFileSync(newMd, 'utf8')).toBe('');
            const newOut = path.join(fx.files, 'Plan.out');
            await answerSavePanels(app, [newOut]);
            await clickMenu(app, 'File', 'New File', 'Outliner…');
            const outPage = await nextEditorPage(app, [notePage, mdPage], '.outliner-container');
            await expect.poll(() => titles(app)).toEqual(['Plan.out']);
            await expect(outPage.locator('.outliner-node')).toHaveCount(1, { timeout: 30000 }); // the first empty line
            const newCanvas = path.join(fx.files, 'Board.canvas');
            await answerSavePanels(app, [newCanvas]);
            await clickMenu(app, 'File', 'New File', 'Canvas…');
            await nextEditorPage(app, [notePage, mdPage, outPage], '.canvas-viewport');
            await expect.poll(() => titles(app)).toEqual(['Board.canvas']);
            const parsed = CanvasModel.parseCanvas(fs.readFileSync(newCanvas, 'utf8'));
            expect(parsed.ok).toBe(true);
            expect(parsed.canvas.title).toBe('Board');
            await expect.poll(() => fileRows(sidebar)).toEqual([
                ['Fresh.md', 'files', false, false],
                ['Plan.out', 'files', false, false],
                ['Board.canvas', 'files', false, true],
            ]);

            // --- D2: a file that cannot be written ---
            await fileRow(sidebar, 'Fresh.md').click();
            await expect.poll(() => titles(app)).toEqual(['Fresh.md']);
            fs.chmodSync(newMd, 0o444);
            await mdPage.locator('#editor').click();
            await mdPage.keyboard.type('written but not saved');
            await expect.poll(() => fileRows(sidebar).then((rs) => rs.find((r) => r[0] === 'Fresh.md')?.[2]), { timeout: 10000 }).toBe(true);
            await mdPage.waitForTimeout(2500); // the auto save tried (and failed — told once)
            expect(fs.readFileSync(newMd, 'utf8')).toBe('');
            // Cmd+W (File > Close File) → asks; Cancel: stays open
            await answerMessageBoxes(app, ['Cancel']);
            const unkey = await makeKeyWindow(app, 'Fresh.md');
            await clickMenu(app, 'File', 'Close File');
            await expect.poll(async () => (await boxes(app)).length).toBe(1);
            const box = (await boxes(app))[0];
            expect(box.message).toBe('“Fresh.md” could not be saved.');
            expect(box.detail).toContain('EACCES');
            expect(box.buttons).toEqual(['Save Again', 'Save As…', 'Close Without Saving', 'Cancel']);
            await mdPage.waitForTimeout(800);
            expect(mdPage.isClosed()).toBe(false);
            expect((await fileRows(sidebar)).find((r) => r[0] === 'Fresh.md')?.[2]).toBe(true);
            // again: Save As… → a copy with the text; the file closes and stays as it was
            const copy = path.join(fx.tmp, 'Fresh copy.md');
            await answerSavePanels(app, [copy]);
            await answerMessageBoxes(app, ['Save As…']);
            const closed = mdPage.waitForEvent('close', { timeout: 20000 });
            await clickMenu(app, 'File', 'Close File');
            await closed;
            await unkey();
            expect(fs.readFileSync(copy, 'utf8')).toContain('written but not saved');
            expect(fs.readFileSync(newMd, 'utf8')).toBe('');
            await expect.poll(() => fileRows(sidebar).then((rs) => rs.map((r) => r[0]))).toEqual(['Plan.out', 'Board.canvas']);

            // --- D5: a note's own md from Finder → its note (listed in no .fractal), that md in it; not a file of its own ---
            await app.evaluate(({ app: a }, p) => {
                a.emit('open-file', { preventDefault: () => undefined }, p);
            }, fx.loose.md);
            await expect.poll(() => titles(app), { timeout: 60000 }).toEqual(['Notes: loose']);
            const loosePage = await nextEditorPage(app, [notePage, outPage], '.notes-layout');
            await expect(loosePage.locator('.notes-main-content, .notes-layout').first()).toContainText('loose page', { timeout: 30000 });
            expect((await fileRows(sidebar)).map((r) => r[0])).toEqual(['Plan.out', 'Board.canvas']);

            // --- quitting with a file that cannot be written: asks — Close Without Saving quits; the file is as it was ---
            await fileRow(sidebar, 'Plan.out').click();
            await expect.poll(() => titles(app)).toEqual(['Plan.out']);
            const before = fs.readFileSync(newOut, 'utf8');
            fs.chmodSync(newOut, 0o444);
            await outPage.locator('.outliner-node .outliner-text').first().click();
            await outPage.keyboard.type('outline text not saved');
            await outPage.waitForTimeout(2500);
            await answerMessageBoxes(app, ['Close Without Saving']);
            const gone = new Promise<void>((resolve) => app.once('close', () => resolve()));
            await app.evaluate(({ app: a }) => a.quit());
            await gone;
            quit = true;
            expect(fs.readFileSync(newOut, 'utf8')).toBe(before);
            expect(outTexts(before)).not.toContain('outline text not saved');
            diag.push(`after quit: ${fs.readFileSync(path.join(fx.userData, 'logs', 'main.log'), 'utf8').includes('bye') ? 'the app said bye' : 'no bye in the log'}`);
        } finally {
            if (!quit) {
                await app.close();
            }
            for (const f of ['Fresh.md', 'Plan.out']) {
                try {
                    fs.chmodSync(path.join(fx.files, f), 0o644);
                } catch {
                    /* gone */
                }
            }
            // eslint-disable-next-line no-console
            console.log(`[D4/D2/D5] diagnostics:\n  ${[...diag, ...logProblems(fx)].join('\n  ')}`);
            rmrf(fx.tmp);
        }
    });

    test('AC-1: a .md / .canvas named on the command line opens at the start, after the notes that were open (the session is kept)', async () => {
        const fx = makeFixture();
        const md = path.join(fx.files, 'arg.md');
        const cv = path.join(fx.files, 'arg.canvas');
        fs.writeFileSync(md, '# From the command line\n\nbody\n');
        fs.writeFileSync(cv, CanvasModel.serializeCanvas(CanvasModel.createCanvas({ id: 'arg', title: 'arg' })));
        const target = launchTarget();
        assertE2EBuild(target.executablePath);
        const app = await electron.launch({
            executablePath: target.executablePath,
            args: [...target.args, `--fractal-user-data=${fx.userData}`, md, cv],
            env: launchEnv(fx),
            timeout: 90000,
        });
        try {
            await app.firstWindow({ timeout: 90000 });
            const [sidebar] = await sidebarPages(app);
            await nextEditorPage(app, [], '#editor[contenteditable]');
            await nextEditorPage(app, [], '.canvas-viewport');
            await expect.poll(() => fileRows(sidebar), { timeout: 60000 }).toEqual([
                ['arg.md', 'files', false, false],
                ['arg.canvas', 'files', false, true],
            ]);
            await expect.poll(() => titles(app)).toEqual(['arg.canvas']);
            // the start's notes opened too (the first note of the active list)
            await expect.poll(() => editorPages(app).length, { timeout: 30000 }).toBe(3);
        } finally {
            await app.close();
            rmrf(fx.tmp);
        }
    });
});
