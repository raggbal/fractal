/**
 * DSF — spec 20261217-1248-desktop-standalone-files: the desktop app opens a .md / .out / .canvas outside a note on its own
 * (the extension's custom editors on the vscode shim — electron/src/vscode-shim/custom-editor.ts), lists it at the bottom
 * of the window's sidebar (Open Files), saves it (1 s after an edit, Cmd+S, before a close — asking when it cannot be
 * written), makes new ones (File > New File), opens a note's own file in its note, and offers the editors' keys and only
 * the buttons that work there. Finder lists it under "Open With" (the built app's Info.plist).
 *
 * Node-side only (no Electron): the shell's own steps are electron-free modules (electron/src/main/open-request.ts,
 * file-close.ts, new-file.ts, keybindings.ts, sidebar-model.ts, launch-options.ts — desktop-shell.ts wires them to the
 * windows and dialogs); the real out/extension.js boots on the shim in a child process with a temp HOME and the test plays
 * each editor page's messages; the sidebar page (electron/out/renderer/sidebar-page.js) runs in jsdom. The pages
 * themselves are typed into in the real app's E2E (test/e2e-electron-app/desktop-standalone-files.spec.ts).
 *   needs: npm run compile (out/extension.js, out/shared) and cd electron && npm run build:shim (out/renderer)
 */
import { test, expect } from '@playwright/test';
import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { findFiles } from '../../electron/src/vscode-shim/find-files';
import { matchesFilenamePattern, readCustomEditorContributions } from '../../electron/src/vscode-shim/custom-editor';
import { createHeadlessHost, createVscodeShim } from '../../electron/src/vscode-shim/index';
import { RelativePattern } from '../../electron/src/vscode-shim/types';
import { STANDALONE_EDITOR_VIEW_TYPES } from '../../electron/src/main/opener';
import { classifyOpenPath, openPaths } from '../../electron/src/main/open-request';
import { settleUnsavedBeforeClose, UNSAVED_CHOICES, unsavedCloseMessage, type UnsavedChoice } from '../../electron/src/main/file-close';
import { createFileOnItsOwn, withKindExtension } from '../../electron/src/main/new-file';
import { fileArgs, resolveLaunchOptions } from '../../electron/src/main/launch-options';
import { canonicalAccelerator, editorKeyContext, editorKeysFor, readEditorKeybindings, toAccelerator } from '../../electron/src/main/keybindings';
import { APP_MENU_ACCELERATORS } from '../../electron/src/main/menu';
import { readSidebarContributes } from '../../electron/src/main/sidebar-contributes';
import {
    buildSidebarSnapshot,
    decorateSidebar,
    filesSection,
    isFoldableSection,
    OPEN_FILES_SECTION,
    type SidebarPageModel,
    type TreeSource,
} from '../../electron/src/main/sidebar-model';
import { SIDEBAR_CHROME_ICONS, SIDEBAR_ICONS } from '../../electron/src/main/sidebar-icons';
import { SIDEBAR_PAGE_CSS } from '../../electron/src/main/sidebar-assets';
import { hostCapabilities } from '../../src/shared/host-capabilities';
import { NotesFileManager } from '../../src/shared/notes-file-manager';

const REPO_ROOT = path.resolve(__dirname, '../..');
const PKG = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8'));
const NLS = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'package.nls.json'), 'utf8'));
const dirs: string[] = [];
test.afterAll(() => {
    for (const d of dirs) {
        try {
            fs.chmodSync(d, 0o755);
            fs.rmSync(d, { recursive: true, force: true });
        } catch {
            /* best effort */
        }
    }
});

function mkTmp(prefix: string): string {
    const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
    dirs.push(d);
    return d;
}

function put(file: string, text: string): string {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
    return file;
}

/** A note folder (outline.note) with an outline whose first node has a page, an md and a canvas — all items of the note. */
function makeNote(dir: string): { note: string; out: string; md: string; canvas: string; page: string; stray: string } {
    fs.mkdirSync(dir, { recursive: true });
    const fm = new NotesFileManager(dir);
    fm.loadStructure();
    const out = fm.createFile('Plan');
    const md = fm.createMarkdownFile('Note Page');
    const canvas = fm.createCanvasFile('Board');
    fm.dispose();
    const data = JSON.parse(fs.readFileSync(out, 'utf8'));
    const first = data.rootIds[0];
    data.nodes[first].text = 'node with a page';
    data.nodes[first].isPage = true;
    data.nodes[first].pageId = 'pg1';
    fs.writeFileSync(out, JSON.stringify(data, null, 2));
    const page = put(path.join(dir, 'pg1.md'), '# node with a page\n\npage body\n');
    const stray = put(path.join(dir, 'stray.md'), '# Stray\n');
    return { note: dir, out, md, canvas, page, stray };
}

// ---------------------------------------------------------------------------------------------------------------------
// the shell's own steps (no extension)
// ---------------------------------------------------------------------------------------------------------------------

test.describe('DSF — the shell steps without the extension', () => {
    test('DSF-AC-1 every way in goes the same way: a folder / outline.note → its note, a note\'s own file → its note (items and node pages), any other .md / .out / .canvas → on its own, the rest → not Fractal\'s', () => {
        const tmp = mkTmp('dsf-classify-');
        const n = makeNote(path.join(tmp, 'notes', 'n1'));
        const md = put(path.join(tmp, 'files', 'memo.md'), '# Memo\n');
        const mk = put(path.join(tmp, 'files', 'read me.markdown'), '# R\n');
        const out = put(path.join(tmp, 'files', 'plan.out'), '{}');
        const cv = put(path.join(tmp, 'files', 'board.canvas'), '{}');
        const txt = put(path.join(tmp, 'files', 'notes.txt'), 'x');
        const outName = path.basename(n.out, '.out');
        const enc = encodeURIComponent('n1');
        expect(classifyOpenPath(n.note)).toEqual({ kind: 'note', dir: n.note });
        expect(classifyOpenPath(path.join(n.note, 'outline.note'))).toEqual({ kind: 'note', dir: n.note });
        expect(classifyOpenPath(n.out)).toEqual({ kind: 'noteFile', noteDir: n.note, link: `fractal://note/${enc}/${outName}`, file: n.out });
        expect(classifyOpenPath(n.md)).toEqual({ kind: 'noteFile', noteDir: n.note, link: `fractal://note/${enc}/md/${path.basename(n.md, '.md')}`, file: n.md });
        expect(classifyOpenPath(n.canvas)).toEqual({ kind: 'noteFile', noteDir: n.note, link: `fractal://note/${enc}/canvas/${path.basename(n.canvas, '.canvas')}`, file: n.canvas });
        // the page md of a node: the note's outline, the page (the In-App page link — opened in that note's side panel)
        expect(classifyOpenPath(n.page)).toEqual({ kind: 'noteFile', noteDir: n.note, link: `fractal://note/${enc}/${outName}/page/pg1`, file: n.page });
        // an md in a note folder the note does not know (no item, no node's page): on its own
        expect(classifyOpenPath(n.stray)).toEqual({ kind: 'file', file: n.stray });
        for (const f of [md, mk, out, cv]) {
            expect(classifyOpenPath(f)).toEqual({ kind: 'file', file: f });
        }
        expect(classifyOpenPath(txt)).toEqual({ kind: 'other', path: txt });
        expect(classifyOpenPath(path.join(tmp, 'gone.md'))).toEqual({ kind: 'other', path: path.join(tmp, 'gone.md') });
    });

    test('DSF-AC-1 openPaths: in the order given, each where it goes (one way for File > Open File… / open-file / the command line / a second launch)', async () => {
        const tmp = mkTmp('dsf-openpaths-');
        const n = makeNote(path.join(tmp, 'n2'));
        const md = put(path.join(tmp, 'a.md'), '# A\n');
        const calls: string[] = [];
        const r = await openPaths([md, n.note, n.md, path.join(tmp, 'x.txt'), md], {
            openNote: async (dir) => void calls.push(`note:${path.basename(dir)}`),
            openNoteFile: async (dir, link) => void calls.push(`noteFile:${path.basename(dir)}:${link.replace(/^fractal:\/\/note\/[^/]+\//, '')}`),
            openFile: async (f) => {
                calls.push(`file:${path.basename(f)}`);
                return true;
            },
        });
        expect(calls).toEqual(['file:a.md', 'note:n2', `noteFile:n2:md/${path.basename(n.md, '.md')}`, 'file:a.md']);
        expect(r).toEqual({ opened: 4, other: [path.join(tmp, 'x.txt')] });
    });

    test('DSF-AC-1 the command line: the .md / .markdown / .out / .canvas it names (relative to its folder) — not switches, not the app folder of an unpackaged run, not other files', () => {
        expect(fileArgs(['/Applications/Fractal.app/Contents/MacOS/Fractal', '--inspect=0', '--remote-debugging-port=0', 'memo.md', '/abs/plan.out', 'x.txt', '-psn_0_1', 'b.CANVAS', 'r.markdown'], '/work', false)).toEqual([
            '/work/memo.md',
            '/abs/plan.out',
            '/work/b.CANVAS',
            '/work/r.markdown',
        ]);
        // `electron .` (process.defaultApp): argv[1] is the app's folder
        expect(fileArgs(['/x/Electron', '/repo/electron', 'note.md'], '/w', true)).toEqual(['/w/note.md']);
        expect(fileArgs(['/x/Electron', 'weird.md', 'note.md'], '/w', true)).toEqual(['/w/note.md']);
        // the launch options carry them (main.ts opens them like Finder's "Open With")
        const opts = resolveLaunchOptions({
            isPackaged: true,
            testBuild: false,
            argv: ['/Applications/Fractal.app/Contents/MacOS/Fractal', 'memo.md'],
            env: {},
            resourcesPath: '/Applications/Fractal.app/Contents/Resources',
            mainDir: '/x',
            cwd: '/Users/me',
        });
        expect(opts.openFiles).toEqual(['/Users/me/memo.md']);
    });

    test('DSF-AC-1 the three text editors take the files (package.json contributes.customEditors); the md link search walks under a folder, bounded', async () => {
        const c = readCustomEditorContributions(PKG);
        const byType = new Map(c.map((x) => [x.viewType, x.patterns]));
        expect(byType.get('fractal.editor')).toEqual(['*.md', '*.markdown']);
        expect(byType.get('fractal.outliner')).toEqual(['*.out']);
        expect(byType.get('fractal.canvas')).toEqual(['*.canvas']);
        expect(STANDALONE_EDITOR_VIEW_TYPES).toEqual(['fractal.editor', 'fractal.outliner', 'fractal.canvas']);
        expect(matchesFilenamePattern('/a/b/Memo.MD', '*.md')).toBe(true);
        expect(matchesFilenamePattern('/a/b/memo.md.bak', '*.md')).toBe(false);
        expect(readCustomEditorContributions(undefined)).toEqual([]);
        const tmp = mkTmp('dsf-find-');
        for (const f of ['a.md', 'sub/b.md', 'sub/deep/c.md', 'node_modules/x/d.md', '.git/e.md', 'f.txt']) {
            put(path.join(tmp, f), '#\n');
        }
        const rel = (us: { fsPath: string }[]) => us.map((u) => path.relative(tmp, u.fsPath)).sort();
        expect(rel(await findFiles(new RelativePattern(tmp, '**/*.md'), '**/node_modules/**', 50))).toEqual(['a.md', 'sub/b.md', 'sub/deep/c.md']);
        expect((await findFiles(new RelativePattern(tmp, '**/*.md'), undefined, 2)).length).toBe(2);
        expect(await findFiles('**/*.md')).toEqual([]);
    });

    test('DSF-AC-2 closing a file that cannot be saved asks (Save Again / Save As… / Close Without Saving / Cancel) and never drops the edits unasked', async () => {
        expect(UNSAVED_CHOICES.map((c) => c.label)).toEqual(['Save Again', 'Save As…', 'Close Without Saving', 'Cancel']);
        expect(unsavedCloseMessage('/w/memo.md', "EACCES: permission denied, open '/w/memo.md'").message).toBe('“memo.md” could not be saved.');
        const run = async (results: Array<{ ok: boolean; reason?: string }>, choices: UnsavedChoice[], saveAs: Array<string | undefined> = [], write = { ok: true } as { ok: boolean; reason?: string }) => {
            const log: string[] = [];
            const ok = await settleUnsavedBeforeClose({
                save: async (overwrite) => {
                    log.push(`save${overwrite ? '!' : ''}`);
                    return results.shift() ?? { ok: false, reason: 'still' };
                },
                ask: async (reason) => {
                    log.push(`ask:${reason}`);
                    return choices.shift() ?? 'cancel';
                },
                pickSaveAsPath: async () => {
                    const p = saveAs.shift();
                    log.push(`pick:${p ?? '-'}`);
                    return p;
                },
                writeCopy: async (dest) => {
                    log.push(`write:${dest}`);
                    return write;
                },
                discard: () => void log.push('discard'),
            });
            return { ok, log };
        };
        // saved: closes, nothing asked
        expect(await run([{ ok: true }], [])).toEqual({ ok: true, log: ['save'] });
        // Save Again (writes even over an outside change not merged yet) → saved → closes
        expect(await run([{ ok: false, reason: 'EACCES' }, { ok: true }], ['retry'])).toEqual({ ok: true, log: ['save', 'ask:EACCES', 'save!'] });
        // Cancel: stays open, the edits kept (no discard)
        expect(await run([{ ok: false, reason: 'EACCES' }], ['cancel'])).toEqual({ ok: false, log: ['save', 'ask:EACCES'] });
        // Save As… cancelled → asked again; Save As… to a file → written there, the file's own edits dropped, closes
        expect(await run([{ ok: false, reason: 'EACCES' }], ['saveAs', 'saveAs'], [undefined, '/copy.md'])).toEqual({
            ok: true,
            log: ['save', 'ask:EACCES', 'pick:-', 'ask:EACCES', 'pick:/copy.md', 'write:/copy.md', 'discard'],
        });
        // Save As… that cannot write either: asked again with that reason; Close Without Saving drops the edits
        expect(await run([{ ok: false, reason: 'EACCES' }], ['saveAs', 'discard'], ['/ro/copy.md'], { ok: false, reason: 'EROFS' })).toEqual({
            ok: true,
            log: ['save', 'ask:EACCES', 'pick:/ro/copy.md', 'write:/ro/copy.md', 'ask:EROFS', 'discard'],
        });
    });

    test('DSF-AC-2 the shim waits for the editor to merge another app\'s change before it saves (D8): the auto save does not write the old buffer over it; a settled save says why; overwrite writes; a touch is not a change', async () => {
        test.setTimeout(60000);
        const tmp = mkTmp('dsf-guard-');
        const file = put(path.join(tmp, 'g.md'), 'base\n');
        const host = createHeadlessHost();
        const shim = createVscodeShim({ extensionRoot: REPO_ROOT, userDataDir: path.join(tmp, 'user'), host });
        const api = shim.api as {
            window: { registerCustomEditorProvider(v: string, p: unknown, o?: unknown): unknown };
            workspace: { applyEdit(e: unknown): Promise<boolean> };
            WorkspaceEdit: new () => { replace(u: unknown, r: unknown, t: string): void };
            Range: new (a: number, b: number, c: number, d: number) => unknown;
        };
        // an editor that does not watch its file (so nothing merges the outside change)
        let docRef: { uri: unknown; getText(): string; lineCount: number; isDirty: boolean } | undefined;
        api.window.registerCustomEditorProvider('test.plain', {
            resolveCustomTextEditor: (doc: typeof docRef, panel: { webview: { html: string } }) => {
                docRef = doc;
                panel.webview.html = '<html></html>';
            },
        });
        const panel = await shim.controller.openCustomEditor(file, 'test.plain');
        expect(panel).toBeTruthy();
        const handle = panel!.customEditor()!;
        const edit = async (text: string) => {
            const e = new api.WorkspaceEdit();
            e.replace(docRef!.uri, new api.Range(0, 0, docRef!.lineCount, 0), text);
            await api.workspace.applyEdit(e);
        };
        // a touch (the same text written again): the auto save goes on
        await edit('mine 1\n');
        fs.writeFileSync(file, 'base\n');
        await expect.poll(() => fs.readFileSync(file, 'utf8'), { timeout: 5000 }).toBe('mine 1\n');
        // another app's change while an edit is not saved yet: the old buffer is not written over it
        await edit('mine 2\n');
        fs.writeFileSync(file, 'theirs\n');
        await new Promise((r) => setTimeout(r, 2500));
        expect(fs.readFileSync(file, 'utf8')).toBe('theirs\n');
        expect(handle.isDirty()).toBe(true);
        // a settled save (File > Save / close) waits for the merge, then says why
        const r = await handle.saveWhenSettled();
        expect(r.ok).toBe(false);
        expect(r.reason).toContain('another app changed the file on disk');
        expect(fs.readFileSync(file, 'utf8')).toBe('theirs\n');
        // Save Again: overwrite
        expect(await handle.saveWhenSettled({ overwrite: true })).toEqual({ ok: true });
        expect(fs.readFileSync(file, 'utf8')).toBe('mine 2\n');
        panel!.dispose();
        shim.controller.dispose();
    });

    test('DSF-AC-3 the Open Files section of a window (sidebar-model): a row per file in the order opened — name, folder, ● while unsaved, the one shown; none = no section; the .fractal\'s lists do not touch it', async () => {
        const files = [
            { handle: 'f.panel-3', fsPath: '/w/a/memo.md', viewType: 'fractal.editor', dirty: true },
            { handle: 'f.panel-7', fsPath: '/w/b/plan.out', viewType: 'fractal.outliner', dirty: false },
            { handle: 'f.panel-9', fsPath: '/w/board.canvas', viewType: 'fractal.canvas', dirty: false },
        ];
        const sec = filesSection(files, '/w/b/plan.out', true)!;
        expect(sec.viewId).toBe(OPEN_FILES_SECTION);
        expect(sec.title).toBe('Open Files');
        expect(sec.items.map((i) => [i.handle, i.label, i.description, i.tooltip, i.icon, i.dirty, i.shown])).toEqual([
            ['f.panel-3', 'memo.md', 'a', '/w/a/memo.md', 'markdown', true, false],
            ['f.panel-7', 'plan.out', 'b', '/w/b/plan.out', 'list-tree', false, true],
            ['f.panel-9', 'board.canvas', 'w', '/w/board.canvas', 'layout', false, false],
        ]);
        expect(filesSection([], undefined, true)).toBeUndefined();
        expect(filesSection(undefined, undefined, true)).toBeUndefined();
        // the icons are always sent (the shell draws this section, not the extension's views)
        for (const id of ['markdown', 'list-tree', 'layout']) {
            expect(SIDEBAR_CHROME_ICONS).toContain(id);
            expect(SIDEBAR_ICONS[id]).toBeTruthy();
        }
        // two snapshots of two .fractal lists (different notes): the files section is the same
        const contributes = readSidebarContributes(PKG, NLS);
        const tree = (folders: string[]): TreeSource => ({
            provider: {
                getChildren: () => folders.map((f) => ({ label: path.basename(f), folderPath: f, contextValue: 'notesFolder', command: { command: 'fractal.openNotesFolder', arguments: [f] } })),
                getTreeItem: (e: unknown) => e,
            },
        });
        const snap = (rev: number, folders: string[]) =>
            buildSidebarSnapshot({ rev, contributes, trees: new Map([['notesExplorer', tree(folders)], ['notesLists', { provider: { getChildren: () => [], getTreeItem: (e: unknown) => e } }]]), contextKeys: new Map([['fractal.hasNotesRegistry', true]]) });
        const state = { collapsed: false, width: 260, sections: {}, openNotes: new Set<string>(), theme: 'auto' as const, platform: 'darwin', openFiles: files, shownFile: '/w/a/memo.md', shownPanel: true };
        const a = decorateSidebar(await snap(1, ['/n/one']), state);
        const b = decorateSidebar(await snap(2, ['/n/two', '/n/three']), state);
        expect(a.sections.find((s) => s.viewId === 'notesExplorer')!.items.map((i) => i.label)).toEqual(['one']);
        expect(b.sections.find((s) => s.viewId === 'notesExplorer')!.items.map((i) => i.label)).toEqual(['two', 'three']);
        expect(b.files).toEqual(a.files);
        expect(a.files!.items.find((i) => i.shown)!.label).toBe('memo.md');
        // a file shown is not the empty view (the sidebar view is the sidebar only then)
        expect(a.showEmpty).toBe(false);
        expect(decorateSidebar(await snap(3, []), { ...state, openFiles: [], shownFile: undefined, shownPanel: false }).files).toBeUndefined();
        expect(decorateSidebar(await snap(4, []), { ...state, openFiles: [], shownFile: undefined, shownPanel: false }).showEmpty).toBe(true);
        // folded like a view (and kept: a section id the window may fold)
        expect(decorateSidebar(await snap(5, []), { ...state, sections: { [OPEN_FILES_SECTION]: false } }).files!.expanded).toBe(false);
        expect(isFoldableSection(await snap(6, []), OPEN_FILES_SECTION)).toBe(true);
        expect(isFoldableSection(await snap(7, []), 'made.up')).toBe(false);
        // the look: ● (primary) while unsaved, the × on hover
        expect(SIDEBAR_PAGE_CSS).toContain('.row.file.dirty .dot .dot-glyph { display: inline; }');
        expect(SIDEBAR_PAGE_CSS).toContain('.row.file:hover .dot .close-glyph');
    });

    test('DSF-AC-3 the sidebar page (jsdom): Open Files at the bottom — rows, ●, × closes, click shows, right-click asks the native menu, keys; switching the .fractal keeps it; none = no section', async () => {
        // 画面の script は試験の中で src から作る（tsconfig.renderer.json と同じ設定 — 組み立て済みの electron/out が古いと、古い画面を試して
        // しまう: 2026-12-17 の gate で、main に残っていた前の版の out を読んで落ちた）
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        const ts = require('typescript');
        const pageSrc = fs.readFileSync(path.join(REPO_ROOT, 'electron', 'src', 'renderer', 'sidebar-page.ts'), 'utf8');
        const pageJsText: string = ts.transpileModule(pageSrc, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, esModuleInterop: true } }).outputText;
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        const { JSDOM } = require(path.join(REPO_ROOT, 'node_modules', 'jsdom'));
        const contributes = readSidebarContributes(PKG, NLS);
        const mk = async (rev: number, folders: string[], files: Parameters<typeof filesSection>[0], shownFile?: string): Promise<SidebarPageModel> => {
            const snapshot = await buildSidebarSnapshot({
                rev,
                contributes,
                trees: new Map([
                    ['notesExplorer', { provider: { getChildren: () => folders.map((f) => ({ label: path.basename(f), folderPath: f, contextValue: 'notesFolder', command: { command: 'fractal.openNotesFolder', arguments: [f] } })), getTreeItem: (e: unknown) => e } }],
                ]),
                contextKeys: new Map([['fractal.hasNotesRegistry', true]]),
            });
            return decorateSidebar(snapshot, { collapsed: false, width: 260, sections: {}, openNotes: new Set(), theme: 'auto', platform: 'darwin', openFiles: files, shownFile, shownPanel: !!shownFile });
        };
        const calls: string[] = [];
        let push: ((m: unknown) => void) | undefined;
        const first = await mk(1, ['/n/one'], [
            { handle: 'f.panel-1', fsPath: '/w/memo.md', viewType: 'fractal.editor', dirty: true },
            { handle: 'f.panel-2', fsPath: '/w/plan.out', viewType: 'fractal.outliner', dirty: false },
        ], '/w/plan.out');
        const dom = new JSDOM('<!DOCTYPE html><html><body><div id="app" class="app"></div></body></html>', { runScripts: 'outside-only' });
        const w = dom.window;
        w.fractalSidebar = {
            getModel: async () => first,
            onModel: (cb: (m: unknown) => void) => {
                push = cb;
            },
            runItem: (h: string) => void calls.push(`runItem:${h.split('.')[0]}`),
            runAction: () => undefined,
            showItemMenu: () => undefined,
            showTitleMenu: () => undefined,
            closeNote: () => undefined,
            showFile: (h: string) => void calls.push(`showFile:${h}`),
            closeFile: (h: string) => void calls.push(`closeFile:${h}`),
            showFileMenu: (h: string) => void calls.push(`fileMenu:${h}`),
            setCollapsed: () => undefined,
            setWidth: () => undefined,
            setSectionExpanded: (v: string, e: boolean) => void calls.push(`fold:${v}:${e}`),
        };
        w.eval(pageJsText);
        const doc = w.document;
        await expect.poll(() => doc.querySelectorAll('.pane.files .row.file').length).toBe(2);
        const panes = Array.from(doc.querySelectorAll('.sections > .pane')) as HTMLElement[];
        expect(panes[panes.length - 1].dataset.view).toBe(OPEN_FILES_SECTION); // at the bottom
        expect(doc.querySelector('.pane.files .pane-header .name')!.textContent).toBe('Open Files');
        const rows = () => Array.from(doc.querySelectorAll('.pane.files .row.file')) as HTMLElement[];
        expect(rows().map((r) => [r.querySelector('.label')!.textContent, r.querySelector('.description')?.textContent ?? '', r.classList.contains('dirty'), r.classList.contains('shown'), r.title])).toEqual([
            ['memo.md', 'w', true, false, '/w/memo.md'],
            ['plan.out', 'w', false, true, '/w/plan.out'],
        ]);
        // ● is drawn for the dirty one (its glyph), and every row has the × (the close button)
        expect(rows()[0].querySelector('.file-close .dot-glyph')).toBeTruthy();
        expect(rows().every((r) => !!r.querySelector('.file-close .close-glyph'))).toBe(true);
        rows()[0].click();
        (rows()[1].querySelector('.file-close') as HTMLElement).click();
        rows()[0].dispatchEvent(new w.MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
        rows()[1].focus();
        rows()[1].dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
        rows()[1].dispatchEvent(new w.KeyboardEvent('keydown', { key: 'F10', shiftKey: true, bubbles: true }));
        expect(calls).toEqual(['showFile:f.panel-1', 'closeFile:f.panel-2', 'fileMenu:f.panel-1', 'showFile:f.panel-2', 'fileMenu:f.panel-2']);
        // another .fractal (other notes): the files stay
        push!(await mk(2, ['/n/two', '/n/three'], [
            { handle: 'f.panel-1', fsPath: '/w/memo.md', viewType: 'fractal.editor', dirty: false },
            { handle: 'f.panel-2', fsPath: '/w/plan.out', viewType: 'fractal.outliner', dirty: false },
        ], '/w/memo.md'));
        expect(Array.from(doc.querySelectorAll('.pane[data-view="notesExplorer"] .row .label')).map((e) => (e as HTMLElement).textContent)).toEqual(['two', 'three']);
        expect(rows().map((r) => [r.querySelector('.label')!.textContent, r.classList.contains('dirty'), r.classList.contains('shown')])).toEqual([
            ['memo.md', false, true],
            ['plan.out', false, false],
        ]);
        // folding it (kept like a view's)
        (doc.querySelector('.pane.files .pane-header') as HTMLElement).click();
        expect(calls[calls.length - 1]).toBe(`fold:${OPEN_FILES_SECTION}:false`);
        expect(doc.querySelectorAll('.pane.files .row.file').length).toBe(0);
        // no file left: no section
        push!(await mk(3, ['/n/two'], []));
        expect(doc.querySelector('.pane.files')).toBeNull();
        w.close();
    });

    test('DSF-AC-4 File > New File: the save panel first — cancelled = nothing; the name gets its kind\'s extension; out / canvas through the extension\'s own commands, md empty then opened', async () => {
        const log: string[] = [];
        const deps = (answer: string | undefined) => ({
            pickPath: async () => answer,
            writeEmpty: async (f: string) => void log.push(`write:${f}`),
            runCommand: async (id: string, f: string) => void log.push(`${id}:${f}`),
            open: async (f: string) => void log.push(`open:${f}`),
        });
        expect(await createFileOnItsOwn('md', deps(undefined))).toBeUndefined();
        expect(log).toEqual([]);
        expect(await createFileOnItsOwn('md', deps('/w/Fresh'))).toBe('/w/Fresh.md');
        expect(await createFileOnItsOwn('out', deps('/w/Plan.out'))).toBe('/w/Plan.out');
        expect(await createFileOnItsOwn('canvas', deps('/w/Board'))).toBe('/w/Board.canvas');
        expect(log).toEqual(['write:/w/Fresh.md', 'open:/w/Fresh.md', 'fractal.newOutliner:/w/Plan.out', 'fractal.newCanvas:/w/Board.canvas']);
        expect(withKindExtension('/w/a.markdown', 'md')).toBe('/w/a.markdown');
        expect(withKindExtension('/w/a.MD', 'md')).toBe('/w/a.MD');
        expect(withKindExtension('/w/a.md', 'out')).toBe('/w/a.md.out');
    });

    test('DSF-AC-6 electron-builder: md / .markdown, .out and .canvas in "Open With" (Editor, Alternate — never Owner / Default); .out / .canvas imported types; the E2E build the same', () => {
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        const cfg = require(path.join(REPO_ROOT, 'electron', 'electron-builder.config.js'));
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        const e2e = require(path.join(REPO_ROOT, 'electron', 'electron-builder.e2e.config.js'));
        for (const c of [cfg, e2e]) {
            expect(c.fileAssociations.map((f: { ext: string[]; role: string; rank: string }) => [f.ext, f.role, f.rank])).toEqual([
                [['md', 'markdown'], 'Editor', 'Alternate'],
                [['out'], 'Editor', 'Alternate'],
                [['canvas'], 'Editor', 'Alternate'],
            ]);
            const types = c.mac.extendInfo.UTImportedTypeDeclarations;
            expect(types.map((t: { UTTypeIdentifier: string; UTTypeConformsTo: string[]; UTTypeTagSpecification: Record<string, string[]> }) => [t.UTTypeIdentifier, t.UTTypeConformsTo, t.UTTypeTagSpecification['public.filename-extension']])).toEqual([
                ['com.imaken.fractal.outline', ['public.json'], ['out']],
                ['com.imaken.fractal.canvas', ['public.json'], ['canvas']],
            ]);
            expect(c.mac.extendInfo.UTExportedTypeDeclarations).toBeUndefined();
            // the rest of the mac build is the package.json one (signing, hardened runtime, the icon)
            expect(c.mac.icon).toBe('build/icon.icns');
        }
    });

    test('DSF-AC-6 the built app (when it was built — electron-builder --dir): its Info.plist lists the three as Alternate editors and imports the two types', () => {
        test.skip(process.platform !== 'darwin', 'macOS builds only');
        // 作ったアプリのうち、設定（electron-builder.config.js）より新しいものだけを見る（設定を変えた後の古いアプリ — 前の版の rc — は見ない:
        // 2026-12-17 の gate で、main に残っていた前の版のアプリを読んで落ちた）
        const cfgTime = fs.statSync(path.join(REPO_ROOT, 'electron', 'electron-builder.config.js')).mtimeMs;
        const candidates = ['mac-arm64', 'mac', 'e2e/mac-arm64', 'e2e/mac'].map((d) => path.join(REPO_ROOT, 'electron', 'dist', d, 'Fractal.app', 'Contents', 'Info.plist'))
            .filter((p) => fs.existsSync(p) && fs.statSync(p).mtimeMs >= cfgTime);
        test.skip(candidates.length === 0, 'no app built after the config — cd electron && ELECTRON_RUN_AS_NODE= CSC_IDENTITY_AUTO_DISCOVERY=false npx electron-builder --dir --arm64 --config electron-builder.config.js -c.mac.identity=- -c.mac.notarize=false');
        for (const plistPath of candidates) {
            const info = JSON.parse(execFileSync('plutil', ['-convert', 'json', '-o', '-', plistPath], { encoding: 'utf8' }));
            const docs = info.CFBundleDocumentTypes as Array<{ CFBundleTypeExtensions?: string[]; LSHandlerRank?: string; CFBundleTypeRole?: string }>;
            const byExt = (ext: string) => docs.filter((d) => (d.CFBundleTypeExtensions ?? []).includes(ext));
            for (const ext of ['md', 'markdown', 'out', 'canvas']) {
                expect(byExt(ext).map((d) => [d.CFBundleTypeRole, d.LSHandlerRank]), `${plistPath} ${ext}`).toEqual([['Editor', 'Alternate']]);
            }
            expect(docs.filter((d) => d.LSHandlerRank === 'Owner' || d.LSHandlerRank === 'Default'), plistPath).toEqual([]);
            const imported = (info.UTImportedTypeDeclarations ?? []) as Array<{ UTTypeIdentifier: string; UTTypeTagSpecification: Record<string, string[]> }>;
            expect(imported.map((t) => [t.UTTypeIdentifier, t.UTTypeTagSpecification['public.filename-extension']])).toEqual([
                ['com.imaken.fractal.outline', ['out']],
                ['com.imaken.fractal.canvas', ['canvas']],
            ]);
            expect(info.UTExportedTypeDeclarations).toBeUndefined();
        }
    });

    test('DSF-AC-7 the editors\' keys come from package.json: Cmd+. (md source) and Cmd+Shift+T (translate) for the md editor, Cmd+] / Cmd+Shift+] for the outliner; never a key the app menu has, nor Open as Text / undo / redo', () => {
        expect(toAccelerator('cmd+.')).toBe('Cmd+.');
        expect(toAccelerator('cmd+shift+]')).toBe('Cmd+Shift+]');
        expect(toAccelerator('ctrl+\\')).toBe('Ctrl+\\');
        expect(toAccelerator('cmd+k cmd+s')).toBeUndefined();
        expect(canonicalAccelerator('CmdOrCtrl+\\', 'darwin')).toBe(canonicalAccelerator('Cmd+\\', 'darwin'));
        expect(canonicalAccelerator('Shift+CmdOrCtrl+Z', 'darwin')).toBe(canonicalAccelerator('Cmd+Shift+Z', 'darwin'));
        const all = readEditorKeybindings(PKG, NLS, 'darwin');
        const taken = new Set(APP_MENU_ACCELERATORS.map((a) => canonicalAccelerator(a, 'darwin')));
        const keys = (viewType: string, customEditor: boolean) =>
            editorKeysFor(all, editorKeyContext({ viewType, customEditor }), taken, 'darwin').map((k) => `${k.command} ${k.accelerator} ${k.title}`);
        expect(keys('fractal.editor', true)).toEqual(['fractal.toggleSourceMode Cmd+. Toggle Source Mode', 'fractal.translate Cmd+Shift+T Translate']);
        expect(keys('fractal.outliner', true)).toEqual(['fractal.scopeOut Cmd+Shift+] Clear Scope', 'fractal.scopeIn Cmd+] Scope Into Node']);
        // the canvas and a note: nothing new (Cmd+\\ — Toggle Side Panel — is in the menu already)
        expect(keys('fractal.canvas', true)).toEqual([]);
        expect(keys('fractal.notes', false)).toEqual([]);
        expect(editorKeysFor(all, editorKeyContext(undefined), taken, 'darwin')).toEqual([]);
    });

    test('DSF-AC-7 the host\'s marks (host-capabilities.ts): VS Code has a text editor and a chat; the desktop app (the shim — appName "Fractal") has neither, so the editors show no "Open in Text Editor" and leave Cmd+L alone', () => {
        expect(hostCapabilities({ env: { appName: 'Visual Studio Code' } })).toEqual({ textEditor: true });
        expect(hostCapabilities({ env: { appName: 'Cursor' } })).toEqual({ textEditor: true });
        expect(hostCapabilities({ env: { appName: 'Fractal' } })).toEqual({ textEditor: false });
        expect(hostCapabilities(undefined)).toEqual({ textEditor: true });
        // the page reads only the host's mark (no surface detection of its own — ADRL-0008)
        const editorJs = fs.readFileSync(path.join(REPO_ROOT, 'src', 'webview', 'editor.js'), 'utf8');
        expect(editorJs).toContain("if (isMod && keyIs('l') && document.documentElement.getAttribute('data-host-chat') !== 'false') {");
    });
});

// ---------------------------------------------------------------------------------------------------------------------
// the real bundle on the shim (child process, temp HOME)
// ---------------------------------------------------------------------------------------------------------------------

interface DriverRun {
    tmp: string;
    work: string;
    home: string;
}

function prepare(prefix: string): DriverRun {
    const bundle = path.join(REPO_ROOT, 'out', 'extension.js');
    expect(fs.existsSync(bundle), 'out/extension.js is missing — run `npm run compile` at the repo root').toBe(true);
    const tmp = mkTmp(prefix);
    const home = path.join(tmp, 'home');
    const work = path.join(tmp, 'work');
    fs.mkdirSync(home, { recursive: true });
    fs.mkdirSync(work, { recursive: true });
    return { tmp, work, home };
}

function runDriver(run: DriverRun, body: string, extra = ''): Record<string, any> {
    const entry = path.join(run.tmp, 'entry.ts');
    const shimDir = path.join(REPO_ROOT, 'electron', 'src', 'vscode-shim');
    const mainDir = path.join(REPO_ROOT, 'electron', 'src', 'main');
    fs.writeFileSync(
        entry,
        `export { bootExtension } from ${JSON.stringify(path.join(shimDir, 'boot'))};\n` +
            `export { createHeadlessHost } from ${JSON.stringify(path.join(shimDir, 'adapters'))};\n` +
            `export { createOpener, standaloneEditorChooser } from ${JSON.stringify(path.join(mainDir, 'opener'))};\n` +
            `export { openPaths } from ${JSON.stringify(path.join(mainDir, 'open-request'))};\n` +
            `export { settleUnsavedBeforeClose, writeTextCopy } from ${JSON.stringify(path.join(mainDir, 'file-close'))};\n` +
            `export { createFileOnItsOwn } from ${JSON.stringify(path.join(mainDir, 'new-file'))};\n` +
            `export { fileArgs } from ${JSON.stringify(path.join(mainDir, 'launch-options'))};\n`
    );
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    require('esbuild').buildSync({
        entryPoints: [entry],
        outfile: path.join(run.tmp, 'bundle.js'),
        bundle: true,
        platform: 'node',
        format: 'cjs',
        target: 'node20',
        external: ['electron'],
        mainFields: ['module', 'main'],
        logLevel: 'silent',
    });
    const driver = path.join(run.tmp, 'driver.js');
    fs.writeFileSync(driver, DRIVER_PRELUDE + body);
    const out = execFileSync(process.execPath, [driver, path.join(run.tmp, 'bundle.js'), REPO_ROOT, path.join(run.tmp, 'userData'), run.work, extra], {
        env: { ...process.env, HOME: run.home, APPDATA: '', XDG_CONFIG_HOME: '', FRACTAL_USER_DATA: '' },
        encoding: 'utf8',
        timeout: 150000,
        stdio: ['ignore', 'pipe', 'pipe'],
    });
    const line = out.split('\n').find((l) => l.startsWith('RESULT '));
    expect(line, `driver output:\n${out}`).toBeTruthy();
    const r = JSON.parse(line!.slice('RESULT '.length));
    expect(r.fatal).toBeUndefined();
    expect(r.errors).toEqual([]);
    return r;
}

test.describe('DSF — the real bundle on the shim (child process, temp HOME)', () => {
    test('DSF-AC-1 every way in (File > Open File…, open-file, the command line, a second launch) opens the file on its own, one editor per file; the three editors write; another app\'s change merges 3-way with the unsaved edit; md images go where the VS Code md puts them (ADRL-0016)', async () => {
        test.setTimeout(180000);
        const run = prepare('dsf-ac1-');
        const r = runDriver(run, AC1);
        expect(r.openFileMenu).toEqual({ opened: 1, other: [] });
        expect(r.openFileEvent).toEqual({ opened: 1, other: [] });
        expect(r.argFiles).toEqual(['board.canvas']);
        expect(r.startupArgs).toEqual({ opened: 1, other: [] });
        expect(r.editors).toEqual(['fractal.canvas:board.canvas', 'fractal.editor:memo.md', 'fractal.outliner:plan.out']);
        // the same file again: the editor it has comes forward (revealed), no second one
        expect(r.again).toEqual({ editors: 3, newPanels: 0, reveals: 1 });
        // md: an edit in the document, not saved yet, when another app writes the file → both kept (3-way), saved; the
        // page is told what it was a change of (it merges what it has not sent yet the same way)
        expect(r.mdBeforeOutside).toEqual({ dirty: true, disk: '# Memo\n\nline one\n\nline two\n' });
        expect(r.md3way.disk).toBe('# Memo\n\nline one EDITED\n\nline two OUTSIDE\n');
        expect(r.md3way.doc).toBe('# Memo\n\nline one EDITED\n\nline two OUTSIDE\n');
        expect(r.md3way.dirty).toBe(false);
        expect(r.md3way.update).toEqual({ content: '# Memo\n\nline one EDITED\n\nline two OUTSIDE\n', externalBase: '# Memo\n\nline one EDITED\n\nline two\n' });
        expect(r.lateEdit).toBe('# Memo\n\nline one EDITED again\n\nline two OUTSIDE\n');
        expect(r.caughtUp).toBe('# Memo\n\nline one EDITED again\n\nline two OUTSIDE, then mine\n');
        expect(r.outSaved).toBe(true);
        expect(r.canvasSaved).toBe(true);
        expect(r.images.plain).toMatch(/^images\/.+\.png$/);
        expect(r.images.sidecar).toMatch(/^pics\/.+\.png$/);
        expect(r.imageFiles).toEqual({ plain: 1, sidecar: 1 });
        expect(r.messages).toEqual([]);
    });

    test('DSF-AC-2 saved about 1 s after an edit; Cmd+S in the page writes at once (its last edit included); a file that cannot be written is told once, stays dirty, and closing it asks — Cancel keeps it, Save As… writes the copy and leaves the file as it was, Close Without Saving drops the edits', async () => {
        test.setTimeout(180000);
        const run = prepare('dsf-ac2-');
        const r = runDriver(run, AC2);
        expect(r.autoAt500).toBe('# Save\n\nfirst\n');
        expect(r.autoSavedAfterMs).toBeGreaterThanOrEqual(800);
        expect(r.autoSavedAfterMs).toBeLessThan(4000);
        expect(r.cmdS).toBe('# Save\n\nwith Cmd+S\n');
        expect(r.handleClean).toEqual({ ok: true });
        expect(r.cmdSFirst).toEqual({ disk: '# Fresh\n\nfirst words\n', doc: '# Fresh\n\nfirst words\n' });
        expect(r.lockedMessages).toEqual([
            "error: Failed to save 'locked.md': EACCES: permission denied, open '<work>/locked.md'. Your changes are kept in the editor and saved once the file can be written.",
        ]);
        expect(r.loggedSaveErrors).toBe(1);
        expect(r.lockedState).toEqual({ dirty: true, disk: '# Locked\n\nas on disk\n' });
        expect(r.cancel).toBe(false);
        expect(r.afterCancel).toEqual({ asked: 2, dirty: true, disk: '# Locked\n\nas on disk\n', open: true });
        expect(r.askedReason).toContain('EACCES');
        expect(r.saveAs).toBe(true);
        expect(r.copy).toBe('# Locked\n\nmy edit, more\n');
        expect(r.afterSaveAsClose).toEqual({ disk: '# Locked\n\nas on disk\n', doc: '# Locked\n\nas on disk\n', dirty: false, open: false });
        expect(r.reopened).toBe(true);
        expect(r.discard).toBe(true);
        expect(r.afterDiscard).toEqual({ disk: '# Locked\n\nas on disk\n', doc: '# Locked\n\nas on disk\n', dirty: false });
    });

    test('DSF-AC-4 File > New File: Markdown (empty) / Outliner / Canvas made where the save panel says with the extension\'s own content (VS Code\'s new-file commands), then opened; cancelled = nothing made; a file that is there is replaced', async () => {
        test.setTimeout(180000);
        const run = prepare('dsf-ac4-');
        const r = runDriver(run, AC4);
        expect(r.made).toEqual(['Fresh.md', 'Plan.out', 'Board.canvas']);
        expect(r.editors).toEqual(['fractal.canvas:Board.canvas', 'fractal.editor:Fresh.md', 'fractal.outliner:Plan.out']);
        expect(r.mdText).toBe('');
        expect(r.outIsCanon).toBe(true);
        expect(r.outModel).toEqual({ rootIds: [], pageDir: './Plan', imageDir: './Plan/images', fileDir: './Plan/files' });
        expect(r.canvas).toEqual({ ok: true, id: 'Board', title: 'Board' });
        expect(r.cancelled).toBeNull();
        expect(r.afterCancel).toEqual({ sameFiles: true, newPanels: 0 });
        expect(r.replaced).toBe(true);
        expect(r.messages).toEqual([]);
    });

    test('DSF-AC-5 a note\'s own file opens in its note — even a note no .fractal lists: an md / .out / .canvas item shows in it, a node\'s page in its side panel; none is listed as a file of its own', async () => {
        test.setTimeout(180000);
        const run = prepare('dsf-ac5-');
        const n = makeNote(path.join(run.work, 'notes', 'n5'));
        const r = runDriver(run, AC5, JSON.stringify(n));
        expect(r.customEditors).toEqual([]);
        expect(r.notesPanels).toEqual([n.note]);
        expect(r.md).toEqual({ mdFilePath: n.md });
        expect(r.out).toEqual({ outFileId: path.basename(n.out, '.out') });
        expect(r.canvas).toEqual({ mdFilePath: n.canvas });
        expect(r.page).toEqual({ filePath: n.page });
        // a stray md in a note folder (no item, no node's page): on its own
        expect(r.stray).toEqual(['fractal.editor:stray.md']);
        expect(r.messages).toEqual([]);
    });

    test('DSF-AC-7 the md / outliner editors of the desktop app carry the host\'s marks (no "Open in Text Editor", no chat); the View menu\'s Cmd+. runs the extension\'s command and the md editor shown toggles its source', async () => {
        test.setTimeout(180000);
        const run = prepare('dsf-ac7-');
        const r = runDriver(run, AC7);
        expect(r.md).toEqual({ openInTextEditor: 'false', chat: 'false' });
        expect(r.out).toEqual({ openInTextEditor: 'false', chat: 'false' });
        expect(r.toggled).toBe(true);
        expect(r.commands).toEqual(['fractal.scopeIn', 'fractal.scopeOut', 'fractal.toggleSourceMode', 'fractal.translate']);
    });
});

/** The child process's common part: the real bundle on the shim with a headless host; the shell's openPaths wired as desktop-shell.ts wires it. */
const DRIVER_PRELUDE = String.raw`
const fs = require('fs'); const path = require('path');
const [bundlePath, repoRoot, userDataDir, work, extra] = process.argv.slice(2);
const b = require(bundlePath);
const errors = [];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(fn, ms) { const end = Date.now() + ms; while (Date.now() < end) { const v = await fn(); if (v) return v; await sleep(50); } return fn(); }
process.on('unhandledRejection', (r) => errors.push('unhandledRejection: ' + String((r && r.stack) || r)));
console.error = (...a) => errors.push('console.error: ' + a.map((x) => (x && x.stack) || String(x)).join(' '));
console.log = () => undefined; console.warn = () => undefined;
const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
function outJson(texts) {
  const nodes = {}; const rootIds = [];
  texts.forEach((text, i) => { const id = 'n' + (i + 1); rootIds.push(id); nodes[id] = { id, parentId: null, children: [], text, tags: [], isPage: false, pageId: null, collapsed: false, checked: null, subtext: '', images: [], filePath: null }; });
  return JSON.stringify({ version: 1, title: 'plan', rootIds, nodes }, null, 2);
}
async function boot(ui) {
  const host = b.createHeadlessHost({
    log: { info() {}, warn() {}, error: (...a) => errors.push(a.map((x) => (x && x.stack) || String(x)).join(' ')) },
    ui: Object.assign({
      showMessage: async (req) => { host.records.messages.push(req); return undefined; },
      showOpenDialog: async () => undefined, showSaveDialog: async () => undefined, showInputBox: async () => undefined, showQuickPick: async () => undefined,
    }, ui || {}),
  });
  let ext;
  host.opener = b.createOpener({
    shell: host.shell, log: host.log,
    executeCommand: (id, ...a) => ext.api.commands.executeCommand(id, ...a),
    customEditorFor: (p, vt) => b.standaloneEditorChooser(ext.controller)(p, vt),
    openCustomEditor: async (p, vt) => !!(await ext.controller.openCustomEditor(p, vt)),
  });
  ext = await b.bootExtension({ extensionRoot: repoRoot, userDataDir, host });
  // desktop-shell.ts openPathsHere
  const deps = {
    openNote: async (dir) => { await ext.controller.openNotesFolder(dir); },
    openNoteFile: async (noteDir, link) => { await ext.api.commands.executeCommand('fractal.navigateInAppLink', link, noteDir); },
    openFile: async (f) => { const vt = b.standaloneEditorChooser(ext.controller)(f); return !!(vt && (await ext.controller.openCustomEditor(f, vt))); },
  };
  return { host, ext, deps };
}
function recOf(host, panel) { return panel && host.records.panels.find((r) => r.init.panelId === panel.panelId); }
function ready(rec) { const c = rec.init.controller; c.contentReady(c.generation); return c; }
function editorsOf(ext) { return ext.controller.customEditorPanels().map((e) => e.viewType + ':' + path.basename(e.uri.fsPath)).sort(); }
function panelOf(ext, file) { const e = ext.controller.customEditorPanels().find((x) => x.uri.fsPath === file); return e && e.panel; }
function docOf(ext, file) { return ext.api.workspace.textDocuments.find((d) => d.fileName === file); }
async function finish(ext, r) {
  for (const p of ext.controller.panels()) { try { p.dispose(); } catch (e) { /* gone */ } }
  await sleep(600);
  await ext.deactivate();
  process.stdout.write('RESULT ' + JSON.stringify({ errors, ...r }) + '\n');
  process.exit(0);
}
function main(fn) { fn().catch((e) => { process.stdout.write('RESULT ' + JSON.stringify({ fatal: String((e && e.stack) || e), errors }) + '\n'); process.exit(0); }); }
`;

const AC1 = String.raw`
main(async () => {
  const md = path.join(work, 'memo.md'); const out = path.join(work, 'plan.out'); const cv = path.join(work, 'board.canvas');
  fs.writeFileSync(md, '# Memo\n\nline one\n\nline two\n');
  fs.writeFileSync(out, outJson(['first node']));
  const CanvasModel = require(path.join(repoRoot, 'out', 'shared', 'canvas-model.js'));
  const base = CanvasModel.serializeCanvas(CanvasModel.createCanvas({ id: 'board', title: 'board' }));
  fs.writeFileSync(cv, base);
  const { host, ext, deps } = await boot({ showOpenDialog: async () => [md] });
  const r = {};
  // File > Open File… (the shell's openFileDialog: the open panel's paths → openPaths)
  r.openFileMenu = await b.openPaths(await host.ui.showOpenDialog({ title: 'Open File', canSelectFiles: true, canSelectFolders: false, canSelectMany: true }), deps);
  // Finder's "Open With" while running (open-file)
  r.openFileEvent = await b.openPaths([out], deps);
  // the command line at the start (main.ts: launch-options fileArgs → requested → start)
  const args = b.fileArgs(['/Applications/Fractal.app/Contents/MacOS/Fractal', '--inspect=0', '--remote-debugging-port=0', '--fractal-user-data=/tmp/p', 'board.canvas', 'notes.txt', '-psn_0_42'], work, false);
  r.argFiles = args.map((p) => path.relative(work, p));
  r.startupArgs = await b.openPaths(args, deps);
  r.editors = editorsOf(ext);
  // a second launch with the same file
  const mdRec = recOf(host, panelOf(ext, md));
  const panelsBefore = host.records.panels.length; const revealsBefore = mdRec.reveals.length;
  await b.openPaths([md], deps);
  r.again = { editors: editorsOf(ext).length, newPanels: host.records.panels.length - panelsBefore, reveals: mdRec.reveals.length - revealsBefore };

  // md: an edit not saved yet, then another app writes the file
  const c = ready(mdRec);
  await sleep(150);
  c.receiveMessage({ type: 'edit', content: '# Memo\n\nline one EDITED\n\nline two\n' });
  await sleep(350);
  const doc = docOf(ext, md);
  r.mdBeforeOutside = { dirty: doc.isDirty, disk: fs.readFileSync(md, 'utf8') };
  const n0 = mdRec.delivered.length;
  fs.writeFileSync(md, '# Memo\n\nline one\n\nline two OUTSIDE\n');
  await waitFor(() => { const s = fs.readFileSync(md, 'utf8'); return s.includes('EDITED') && s.includes('OUTSIDE') && !doc.isDirty; }, 15000);
  await sleep(1500);
  const upd = mdRec.delivered.slice(n0).filter((m) => m && m.type === 'update');
  r.md3way = { disk: fs.readFileSync(md, 'utf8'), doc: doc.getText(), dirty: doc.isDirty, update: upd.length ? { content: upd[upd.length - 1].content, externalBase: upd[upd.length - 1].externalBase } : null };
  // an edit of the page that had not taken that update yet (its text without the outside change): the change stays
  c.receiveMessage({ type: 'edit', content: '# Memo\n\nline one EDITED again\n\nline two\n' });
  await waitFor(() => fs.readFileSync(md, 'utf8').includes('again') && !doc.isDirty, 6000);
  r.lateEdit = fs.readFileSync(md, 'utf8');
  // the page has taken it (its edits include the change): applied as it is from then on
  c.receiveMessage({ type: 'edit', content: '# Memo\n\nline one EDITED again\n\nline two OUTSIDE, then mine\n' });
  await waitFor(() => fs.readFileSync(md, 'utf8').includes('then mine') && !doc.isDirty, 6000);
  r.caughtUp = fs.readFileSync(md, 'utf8');

  // .out: the page's syncData → the auto save
  const oc = ready(recOf(host, panelOf(ext, out)));
  oc.receiveMessage({ type: 'syncData', content: outJson(['edited node']) });
  r.outSaved = !!(await waitFor(() => fs.readFileSync(out, 'utf8').includes('edited node'), 6000));
  // .canvas: saveCanvas
  const cc = ready(recOf(host, panelOf(ext, cv)));
  const canvas = CanvasModel.parseCanvas(base).canvas; canvas.items = canvas.items || [];
  canvas.items.push({ id: 'i1', type: 'sticky', x: 10, y: 20, w: 120, h: 60, text: 'hello canvas' });
  cc.receiveMessage({ type: 'saveCanvas', content: CanvasModel.serializeCanvas(canvas), baseHash: CanvasModel.hashText(base) });
  r.canvasSaved = !!(await waitFor(() => fs.readFileSync(cv, 'utf8').includes('hello canvas'), 6000));

  // md images: next to the md (images/), or where its folder's .fractal.json says (ADRL-0016)
  const a = path.join(work, 'a'); const bd = path.join(work, 'b');
  fs.mkdirSync(a); fs.mkdirSync(bd);
  const mdA = path.join(a, 'pa.md'); const mdB = path.join(bd, 'pb.md');
  fs.writeFileSync(mdA, '# A\n'); fs.writeFileSync(mdB, '# B\n');
  fs.writeFileSync(path.join(bd, '.fractal.json'), JSON.stringify({ imageDir: 'pics' }));
  r.images = {};
  for (const [key, f] of [['plain', mdA], ['sidecar', mdB]]) {
    await b.openPaths([f], deps);
    const rec = recOf(host, panelOf(ext, f)); const cx = ready(rec);
    const k0 = rec.delivered.length;
    cx.receiveMessage({ type: 'saveImageAndInsert', dataUrl: PNG, fileName: 'dot.png' });
    const ins = await waitFor(() => rec.delivered.slice(k0).find((m) => m && m.type === 'insertImageHtml'), 6000);
    r.images[key] = ins ? ins.markdownPath : null;
  }
  const count = (d) => (fs.existsSync(d) ? fs.readdirSync(d).length : 0);
  r.imageFiles = { plain: count(path.join(a, 'images')), sidecar: count(path.join(bd, 'pics')) };
  r.messages = host.records.messages.map((m) => m.severity + ': ' + m.message);
  await finish(ext, r);
});
`;

const AC2 = String.raw`
main(async () => {
  const md = path.join(work, 'save.md'); fs.writeFileSync(md, '# Save\n\nfirst\n');
  const locked = path.join(work, 'locked.md'); fs.writeFileSync(locked, '# Locked\n\nas on disk\n');
  const copyDir = path.join(work, 'copies'); fs.mkdirSync(copyDir);
  const { host, ext, deps } = await boot();
  await b.openPaths([md], deps);
  const c = ready(recOf(host, panelOf(ext, md)));
  const handle = c.customEditor;
  const r = {};
  // the auto save: about 1 s after the edit
  c.receiveMessage({ type: 'edit', content: '# Save\n\nauto\n' });
  const t0 = Date.now();
  await sleep(500);
  r.autoAt500 = fs.readFileSync(md, 'utf8');
  const ok = await waitFor(() => fs.readFileSync(md, 'utf8').includes('auto'), 6000);
  r.autoSavedAfterMs = ok ? Date.now() - t0 : -1;
  // Cmd+S in the page (editor.js: its last 'edit', then 'save')
  c.receiveMessage({ type: 'edit', content: '# Save\n\nwith Cmd+S\n' });
  c.receiveMessage({ type: 'save' });
  await sleep(300);
  r.cmdS = fs.readFileSync(md, 'utf8');
  r.handleClean = await handle.saveWhenSettled();
  // Cmd+S on the very first edit of a file this app never wrote (the file is what the editor read — nothing from outside)
  const fresh = path.join(work, 'fresh.md'); fs.writeFileSync(fresh, '# Fresh\n');
  await b.openPaths([fresh], deps);
  const fc = ready(recOf(host, panelOf(ext, fresh)));
  fc.receiveMessage({ type: 'edit', content: '# Fresh\n\nfirst words\n' });
  fc.receiveMessage({ type: 'save' });
  await sleep(300);
  r.cmdSFirst = { disk: fs.readFileSync(fresh, 'utf8'), doc: docOf(ext, fresh).getText() };

  // a file that cannot be written
  await b.openPaths([locked], deps);
  let lrec = recOf(host, panelOf(ext, locked)); let lc = ready(lrec); let lh = lc.customEditor;
  fs.chmodSync(locked, 0o444);
  const m0 = host.records.messages.length;
  lc.receiveMessage({ type: 'edit', content: '# Locked\n\nmy edit\n' });
  await sleep(2000);
  lc.receiveMessage({ type: 'edit', content: '# Locked\n\nmy edit, more\n' });
  await sleep(2000);
  r.lockedMessages = host.records.messages.slice(m0).map((m) => m.severity + ': ' + m.message.split(work).join('<work>'));
  r.lockedState = { dirty: lh.isDirty(), disk: fs.readFileSync(locked, 'utf8') };
  const asked = [];
  const settle = (h, choices, saveAs) => b.settleUnsavedBeforeClose({
    save: (overwrite) => h.saveWhenSettled({ overwrite }),
    ask: async (reason) => { asked.push(reason); return choices.shift() || 'cancel'; },
    pickSaveAsPath: async () => saveAs,
    writeCopy: (dest) => b.writeTextCopy(dest, h.textForSave()),
    discard: () => h.discardOnClose(),
  });
  // Save Again (still cannot) → Cancel: stays open, the edits kept
  r.cancel = await settle(lh, ['retry', 'cancel']);
  r.afterCancel = { asked: asked.length, dirty: lh.isDirty(), disk: fs.readFileSync(locked, 'utf8'), open: !!panelOf(ext, locked) };
  r.askedReason = asked[0];
  // Save As…: the copy has the edits; then the editor closes (PanelView.closeGracefully disposes it) and the file is as on disk
  const copy = path.join(copyDir, 'locked copy.md');
  r.saveAs = await settle(lh, ['saveAs'], copy);
  r.copy = fs.existsSync(copy) ? fs.readFileSync(copy, 'utf8') : null;
  lc.disposeByUser();
  await sleep(1000);
  const ldoc = docOf(ext, locked);
  r.afterSaveAsClose = { disk: fs.readFileSync(locked, 'utf8'), doc: ldoc ? ldoc.getText() : null, dirty: ldoc ? ldoc.isDirty : null, open: !!panelOf(ext, locked) };
  // opened again: as it is on disk
  await b.openPaths([locked], deps);
  lrec = recOf(host, panelOf(ext, locked));
  r.reopened = lrec.init.controller.html.includes(Buffer.from('# Locked\n\nas on disk\n').toString('base64'));
  // Close Without Saving
  lc = ready(lrec); lh = lc.customEditor;
  lc.receiveMessage({ type: 'edit', content: '# Locked\n\nanother edit\n' });
  await sleep(400);
  r.discard = await settle(lh, ['discard']);
  lc.disposeByUser();
  await sleep(1000);
  r.afterDiscard = { disk: fs.readFileSync(locked, 'utf8'), doc: ldoc.getText(), dirty: ldoc.isDirty };
  fs.chmodSync(locked, 0o644);
  // the message the auto save gave is also in the app's log (window.showErrorMessage logs what it shows): that one is expected
  const logged = errors.filter((e) => e.startsWith("[error] Failed to save 'locked.md'"));
  r.loggedSaveErrors = logged.length;
  for (const e of logged) { errors.splice(errors.indexOf(e), 1); }
  await finish(ext, r);
});
`;

const AC4 = String.raw`
main(async () => {
  const { host, ext, deps } = await boot();
  const vscode = ext.api;
  const create = (kind, answer) => b.createFileOnItsOwn(kind, {
    pickPath: async () => answer,
    writeEmpty: (f) => fs.promises.writeFile(f, '', 'utf8'),
    runCommand: (id, f) => vscode.commands.executeCommand(id, vscode.Uri.file(f)),
    open: (f) => b.openPaths([f], deps),
  });
  const r = {};
  r.made = [];
  for (const [kind, answer] of [['md', path.join(work, 'Fresh')], ['out', path.join(work, 'Plan.out')], ['canvas', path.join(work, 'Board')]]) {
    const f = await create(kind, answer);
    r.made.push(f ? path.relative(work, f) : null);
  }
  await waitFor(() => ext.controller.customEditorPanels().length >= 3, 6000);
  r.editors = editorsOf(ext);
  r.mdText = fs.readFileSync(path.join(work, 'Fresh.md'), 'utf8');
  const outText = fs.readFileSync(path.join(work, 'Plan.out'), 'utf8');
  const nf = require(path.join(repoRoot, 'out', 'shared', 'standalone-new-file.js'));
  r.outIsCanon = outText === nf.newOutlinerFileText('Plan');
  const od = JSON.parse(outText);
  r.outModel = { rootIds: od.rootIds, pageDir: od.pageDir, imageDir: od.imageDir, fileDir: od.fileDir };
  const CanvasModel = require(path.join(repoRoot, 'out', 'shared', 'canvas-model.js'));
  const pc = CanvasModel.parseCanvas(fs.readFileSync(path.join(work, 'Board.canvas'), 'utf8'));
  r.canvas = { ok: pc.ok, id: pc.canvas && pc.canvas.id, title: pc.canvas && pc.canvas.title };
  // cancelled: nothing
  const before = fs.readdirSync(work).sort().join(','); const panelsBefore = host.records.panels.length;
  r.cancelled = (await create('out', undefined)) || null;
  r.afterCancel = { sameFiles: fs.readdirSync(work).sort().join(',') === before, newPanels: host.records.panels.length - panelsBefore };
  // a file that is there (the save panel asked to replace it): a new one
  fs.writeFileSync(path.join(work, 'Old.canvas'), 'not a canvas');
  await create('canvas', path.join(work, 'Old.canvas'));
  r.replaced = CanvasModel.parseCanvas(fs.readFileSync(path.join(work, 'Old.canvas'), 'utf8')).ok;
  r.messages = host.records.messages.map((m) => m.severity + ': ' + m.message);
  await finish(ext, r);
});
`;

const AC5 = String.raw`
main(async () => {
  const n = JSON.parse(extra);
  const { host, ext, deps } = await boot();
  const notesRec = () => host.records.panels.filter((p) => p.init.viewType === 'fractal.notes');
  const r = {};
  const navigated = async (file, pick) => {
    const before = notesRec().reduce((s, p) => s + p.delivered.length, 0);
    await b.openPaths([file], deps);
    const rec = await waitFor(() => notesRec()[0], 20000);
    if (rec && rec.init.controller.generation >= 0) { const c = rec.init.controller; c.contentReady(c.generation); }
    const hit = await waitFor(() => { for (const p of notesRec()) { const m = p.delivered.find(pick); if (m) return m; } return null; }, 15000);
    return hit;
  };
  // first the page of a node (the note is not open yet: it opens, then the page in its side panel)
  const page = await navigated(n.page, (m) => m && m.type === 'openSidePanel' && m.filePath === n.page);
  r.page = page ? { filePath: page.filePath } : null;
  const md = await navigated(n.md, (m) => m && m.type === 'notesNavigateInAppLink' && m.mdFilePath === n.md);
  r.md = md ? { mdFilePath: md.mdFilePath } : null;
  const out = await navigated(n.out, (m) => m && m.type === 'notesNavigateInAppLink' && !!m.outFileId);
  r.out = out ? { outFileId: out.outFileId } : null;
  const cv = await navigated(n.canvas, (m) => m && m.type === 'notesNavigateInAppLink' && m.mdFilePath === n.canvas);
  r.canvas = cv ? { mdFilePath: cv.mdFilePath } : null;
  r.customEditors = editorsOf(ext);
  r.notesPanels = notesRec().map((p) => p.init.notesFolder);
  await b.openPaths([n.stray], deps);
  r.stray = editorsOf(ext);
  r.messages = host.records.messages.map((m) => m.severity + ': ' + m.message);
  await finish(ext, r);
});
`;

const AC7 = String.raw`
main(async () => {
  const md = path.join(work, 'keys.md'); fs.writeFileSync(md, '# Keys\n\ntext\n');
  const out = path.join(work, 'keys.out'); fs.writeFileSync(out, outJson(['node']));
  const { host, ext, deps } = await boot();
  await b.openPaths([md, out], deps);
  const mdRec = recOf(host, panelOf(ext, md)); const mc = ready(mdRec);
  const outRec = recOf(host, panelOf(ext, out)); const oc = ready(outRec);
  const attr = (html, name) => { const m = new RegExp(name + '="([^"]*)"').exec(html); return m ? m[1] : null; };
  const r = {};
  r.md = { openInTextEditor: attr(mc.html, 'data-show-open-in-text-editor'), chat: attr(mc.html, 'data-host-chat') };
  r.out = { openInTextEditor: attr(oc.html, 'data-show-open-in-text-editor'), chat: attr(oc.html, 'data-host-chat') };
  // the window shows the md (PanelHost.updateViewStates): the View menu's Cmd+. runs fractal.toggleSourceMode
  oc.setViewState({ active: false, visible: false });
  mc.setViewState({ active: false, visible: false });
  mc.setViewState({ active: true, visible: true });
  const n0 = mdRec.delivered.length;
  await ext.api.commands.executeCommand('fractal.toggleSourceMode');
  await sleep(150);
  r.toggled = mdRec.delivered.slice(n0).some((m) => m && m.type === 'toggleSourceMode');
  const want = ['fractal.toggleSourceMode', 'fractal.translate', 'fractal.scopeIn', 'fractal.scopeOut'];
  r.commands = (await ext.api.commands.getCommands()).filter((x) => want.includes(x)).sort();
  await finish(ext, r);
});
`;
