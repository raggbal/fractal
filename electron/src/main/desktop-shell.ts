/**
 * The desktop shell around the extension (ADR-0013): builds the ShimHost with Electron adapters, boots
 * the extension's own bundle on the vscode shim, and runs the app's windows (spec
 * 20261107-0431-electron-sidebar): each window has the sidebar on the left — the extension's own tree
 * views (Fractal List = notesLists, Notes = notesExplorer) drawn with package.json contributes — and
 * the notes it holds on the right (one shown, the others kept alive). A note chosen in a window's
 * sidebar opens in that window; "Open in New Window" (right-click) opens a second window.
 *
 * Start: a window at once, then the notes that were open (by window), else the first note of the
 * active .fractal (~/.fractal/default.fractal on the first run, created by the extension), else the
 * sidebar's welcome content. Quit in VS Code's order: every window closes every note it holds (each
 * flushed) → extension deactivate → state flush.
 *
 * Files on their own (spec 20261217-1248-desktop-standalone-files): a .md / .out / .canvas outside a note — from File >
 * Open File…, Finder (open-file), the command line or a second launch, all through open-request.ts — opens in the window
 * the user works in with the extension's custom editor (D1 / D6; one editor per file — an open one comes forward), listed
 * at the bottom of that window's sidebar (Open Files: ● unsaved, × close, right-click Open in New Window / Reveal in
 * Finder / Close). A note's own file opens in its note (D5). Saved about 1 s after an edit and on Cmd+S; its ×, Close
 * File, closing its window and quitting save it first and ask when it cannot be written (D2 — file-close.ts). File > New
 * File makes one where the save panel says (D4). The extension's keys for the editor shown are in the View menu (D7).
 */
import { app, BaseWindow, clipboard, dialog, Menu, nativeTheme, safeStorage, shell, type MenuItemConstructorOptions } from 'electron';
import * as fs from 'fs';
import * as path from 'path';
import { bootExtension, type BootedExtension } from '../vscode-shim/boot';
import type { PanelInit, ShellAdapter, ShimHost } from '../vscode-shim/adapters';
import { appAssetRoots, isSameOrInside } from '../vscode-shim/index';
import type { ShimWebviewPanel } from '../vscode-shim/webview';
import { AppStateStore, notesToReopen } from './app-state';
import { AppWindow, WindowManager, type AppWindowDelegate, type SidebarUiState } from './app-window';
import { createFileLogger, type FileLogger } from './log';
import { APP_MENU_ACCELERATORS, buildMenu, type ListMenuEntry, type MenuActions, type NoteMenuEntry, type OpenNoteMenuEntry } from './menu';
import { createOpener, standaloneEditorChooser } from './opener';
import { openPaths } from './open-request';
import { createFileOnItsOwn, NEW_FILE_KINDS, type NewFileKind } from './new-file';
import { settleUnsavedBeforeClose, UNSAVED_CHOICES, unsavedCloseMessage, writeTextCopy, type UnsavedChoice } from './file-close';
import { canonicalAccelerator, editorKeyContext, editorKeysFor, readEditorKeybindings, type EditorKeybinding } from './keybindings';
import { PanelHost, type PanelContainer, type PanelView } from './panel-host';
import { PromptService } from './prompt-window';
import { SettingsWindow, type SettingsWorkspace } from './settings-window';
import { readSidebarContributes, type SidebarContributes } from './sidebar-contributes';
import {
    buildSidebarSnapshot,
    decorateSidebar,
    hasSection,
    isFoldableSection,
    SIDEBAR_DEFAULT_WIDTH,
    SnapshotHistory,
    type ResolvedCommand,
    type SidebarPageModel,
    type TreeSource,
} from './sidebar-model';
import { readDesignCss } from './design-tokens';
import { SidebarService } from './sidebar-view';
import { isDarkTheme, useDesignTokens, webviewThemeCss } from './theme';
import { ElectronUi } from './ui';

export interface DesktopShellOptions {
    extensionRoot: string;
    /** Electron's userData; the extension's settings / state live in <userData>/User. */
    userData: string;
    /** Note folders and files asked for on the command line / by the OS (open-file) before the start (open-request.ts). */
    requestedNotes: string[];
    /** Log instead of launching other apps (automated tests). */
    noExternal: boolean;
    /** Development / test switches this build does not honor (launch-options.ts): logged at start. */
    ignoredSwitches?: readonly string[];
}

type QuitPhase = 'running' | 'confirming' | 'closing' | 'done';

/** How long an "open this note in that window" request waits for the extension to create the panel. */
const PLACEMENT_TTL_MS = 60000;

function isDir(p: string | undefined): p is string {
    if (!p) {
        return false;
    }
    try {
        return fs.statSync(p).isDirectory();
    } catch {
        return false;
    }
}

function uniqueResolved(paths: string[]): string[] {
    const seen = new Set<string>();
    const out: string[] = [];
    for (const p of paths) {
        const r = path.resolve(p);
        if (!seen.has(r)) {
            seen.add(r);
            out.push(r);
        }
    }
    return out;
}

function treeLabel(item: { label?: unknown }, fallback: string): string {
    const l = item.label;
    if (typeof l === 'string') {
        return l;
    }
    if (l && typeof l === 'object' && typeof (l as { label?: unknown }).label === 'string') {
        return (l as { label: string }).label;
    }
    return fallback;
}

function samePath(a: string, b: string): boolean {
    return path.resolve(a) === path.resolve(b);
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** The Open Files row of a panel (opaque to the page; resolved against the files of its window — fileOf). */
function fileHandle(p: PanelView): string {
    return `f.${p.panelId}`;
}

/** The order panels were made in (panel-N): the Open Files rows stay in the order the files were opened. */
function panelSeq(p: PanelView): number {
    const m = /(\d+)$/.exec(p.panelId);
    return m ? Number(m[1]) : 0;
}

export class DesktopShell implements AppWindowDelegate {
    readonly log: FileLogger;
    private readonly state: AppStateStore;
    private readonly sidebars: SidebarService;
    private readonly windows: WindowManager;
    private readonly panels: PanelHost;
    private readonly prompts: PromptService;
    /** Fractal ▸ Settings…: the settings screen (settings-window.ts) */
    private readonly settingsWindow: SettingsWindow;
    private readonly ui: ElectronUi;
    /** The extension's tokens.css + fr-base.css: the look of the sidebar and the prompt sheet (design-tokens.ts) */
    private readonly designCss: string;
    private ext: BootedExtension | undefined;
    private contributes: SidebarContributes = readSidebarContributes(undefined);
    private readonly snapshots = new SnapshotHistory();
    private snapshotRev = 0;
    private sidebarTimer: NodeJS.Timeout | null = null;
    private sidebarBuilding = false;
    private sidebarQueued = false;
    private quitPhase: QuitPhase = 'running';
    private started = false;
    private menuTimer: NodeJS.Timeout | null = null;
    private treeSubscriptions: Array<{ dispose(): unknown }> = [];
    private startupOpening: Promise<void> | null = null;
    /** note folder → the window its panel goes to, while that open is under way (openInWindow) */
    private readonly placements = new Map<string, { win: AppWindow; at: number }>();
    private refusedLogged = 0;
    /** the extension's keybindings (package.json — D7) */
    private keybindings: EditorKeybinding[] = [];
    /** a window whose close is waiting for its files to be saved / the user's answer (D2) */
    private readonly closingWindows = new Map<AppWindow, Promise<void>>();
    /** the folder of the last file opened / made on its own (the save panel of File > New File starts there) */
    private lastFileFolder: string | undefined;

    constructor(private readonly o: DesktopShellOptions) {
        this.log = createFileLogger(path.join(o.userData, 'logs'));
        this.state = new AppStateStore(path.join(o.userData, 'desktop-state.json'), (err) => this.log.warn('[shell] state write failed:', err));
        this.designCss = readDesignCss(o.extensionRoot, (file, err) => this.log.error(`[shell] design file missing (the sidebar / prompts are unstyled): ${file}`, err));
        useDesignTokens(this.designCss);
        const rendererDir = path.join(__dirname, '..', 'renderer');
        this.sidebars = new SidebarService({
            log: this.log,
            preloadPath: path.join(rendererDir, 'sidebar-preload.js'),
            pageScriptPath: path.join(rendererDir, 'sidebar-page.js'),
            designCss: () => this.designCss,
        });
        this.windows = new WindowManager({
            delegate: this,
            sidebars: this.sidebars,
            savedBounds: () => this.state.get().windowBounds,
            sidebarDefaults: () => this.sidebarDefaults(),
        });
        this.panels = new PanelHost({
            log: this.log,
            preloadPath: path.join(rendererDir, 'panel-preload.js'),
            themeCss: () => webviewThemeCss(),
            isDark: () => this.isDark(),
            placePanel: (init) => this.placePanel(init),
            currentContainer: () => this.windows.current(),
            onFocused: (p) => this.onPanelFocused(p),
            afterClose: async () => {
                await this.ext?.controller.flush();
                this.scheduleMenu();
                this.pushSidebars();
            },
            onRendererGone: (p, reason) => void this.onRendererGone(p, reason),
            openExternal: (url) => void this.openExternalUrl(url),
        });
        this.prompts = new PromptService({
            log: this.log,
            preloadPath: path.join(rendererDir, 'prompt-preload.js'),
            pageScriptPath: path.join(rendererDir, 'prompt-page.js'),
            parentWindow: () => this.ui.parentWindow(),
            isDark: () => this.isDark(),
            designCss: () => this.designCss,
        });
        this.ui = new ElectronUi({
            panels: this.panels,
            prompts: this.prompts,
            log: this.log,
            currentWindow: () => this.windows.current()?.win,
            // progress while the window the user works in shows no note: its sidebar page (spec 20261214-1335-sync-global-defaults D6 — Sync All Notes)
            currentSidebar: () => {
                const w = this.windows.current();
                return w && w.alive && w.isOnScreen() && !w.sidebar.isDestroyed ? w.sidebar : undefined;
            },
        });
        this.settingsWindow = new SettingsWindow({
            log: this.log,
            preloadPath: path.join(rendererDir, 'settings-preload.js'),
            pageScriptPath: path.join(rendererDir, 'settings-page.js'),
            extensionRoot: o.extensionRoot,
            designCss: () => this.designCss,
            isDark: () => this.isDark(),
            workspace: () => this.ext?.api.workspace as SettingsWorkspace | undefined,
            systemLanguage: () => this.systemLanguage(),
            settingsError: () => this.ext?.controller.settingsError(),
            openSettingsFile: () => void this.openSettingsFile(),
            // spec 20261216-0347-icon-library-manager D6: the settings page's "Manage Icon Libraries…" row → the icon library screen
            runCommand: (command) => this.command(command),
        });
    }

    /** The language the extension follows while fractal.language is "default" (the shim's env.language) */
    private systemLanguage(): string {
        return process.env.FRACTAL_LANG || app.getLocale() || 'en';
    }

    // --- start -------------------------------------------------------------------------------

    async start(): Promise<void> {
        this.log.info(`[shell] Fractal desktop ${app.getVersion()} (Electron ${process.versions.electron}) extension=${this.o.extensionRoot} userData=${this.o.userData}`);
        if (this.o.ignoredSwitches && this.o.ignoredSwitches.length > 0) {
            this.log.warn(`[shell] ignored ${this.o.ignoredSwitches.join(', ')}: development / test switches are not honored by this build`);
        }
        const pkg = this.readExtensionPackageJson();
        const nls = this.readExtensionNls();
        this.contributes = readSidebarContributes(pkg, nls);
        this.keybindings = readEditorKeybindings(pkg, nls, process.platform);
        const shellAdapter: ShellAdapter = {
            openExternal: (url) => this.openExternalUrl(url),
            openPath: async (p) => {
                if (this.o.noExternal) {
                    this.log.info(`[shell] (no-external) openPath ${p}`);
                    return '';
                }
                return shell.openPath(p);
            },
            showItemInFolder: (p) => {
                if (this.o.noExternal) {
                    this.log.info(`[shell] (no-external) showItemInFolder ${p}`);
                    return;
                }
                shell.showItemInFolder(p);
            },
            trashItem: (p) => shell.trashItem(p),
        };
        const host: ShimHost = {
            ui: this.ui,
            clipboard: {
                readText: async () => clipboard.readText(),
                writeText: async (text) => clipboard.writeText(text),
            },
            shell: shellAdapter,
            // spec 20261214-0000-gdrive-sync D2: context.secrets（Google Drive のログイン）を OS の安全な保管場所の鍵で暗号化して userData に
            // 残す（起動し直してもログインが残る）。Linux の basic_text（決まった鍵 — 平文と同じ）は使わない（その間はメモリだけ）
            secretCipher: {
                isAvailable: async () => {
                    try {
                        if (process.platform === 'linux' && safeStorage.getSelectedStorageBackend() === 'basic_text') {
                            return false;
                        }
                        return await safeStorage.isAsyncEncryptionAvailable();
                    } catch {
                        return false;
                    }
                },
                encrypt: (plain) => safeStorage.encryptStringAsync(plain),
                decrypt: async (data) => {
                    const r = await safeStorage.decryptStringAsync(data);
                    return { value: r.result, reencrypt: r.shouldReEncrypt };
                },
            },
            env: { language: () => this.systemLanguage() },
            webviewHost: this.panels,
            opener: createOpener({
                shell: shellAdapter,
                log: this.log,
                executeCommand: (id, ...args) => this.command(id, ...args),
                // a .md / .out / .canvas outside a note → the extension's custom editor, on its own (D1)
                customEditorFor: (p, viewType) => (this.ext ? standaloneEditorChooser(this.ext.controller)(p, viewType) : undefined),
                openCustomEditor: async (p, viewType) => this.openFileOnItsOwn(p, viewType),
            }),
            workbench: (id, args) => this.workbench(id, args),
            log: this.log,
        };
        const userDir = path.join(this.o.userData, 'User');
        this.ext = await bootExtension({ extensionRoot: this.o.extensionRoot, userDataDir: userDir, host });
        const ctl = this.ext.controller;
        ctl.onDidCreateWebviewPanel((p) => this.onPanelCreated(p));
        ctl.onDidRevealWebviewPanel((p) => this.rememberNote(p));
        ctl.onDidDisposeWebviewPanel(() => {
            this.scheduleMenu();
            this.pushSidebars();
        });
        ctl.onDidChangeTreeViews(() => this.watchTrees());
        // D1 / D2: a file of its own opened / closed / became dirty or clean — the window's Open Files and its title
        ctl.onDidChangeCustomEditors(() => this.onFilesChanged());
        ctl.onDidChangeTreeView(() => this.scheduleSidebar());
        ctl.onDidChangeContextKeys(() => this.scheduleSidebar());
        const ws = this.ext.api.workspace as { onDidChangeConfiguration?: (l: (e: { affectsConfiguration(s: string): boolean }) => void) => unknown };
        ws.onDidChangeConfiguration?.((e) => {
            if (e.affectsConfiguration('fractal.theme')) {
                this.onThemeChanged();
            }
            if (e.affectsConfiguration('fractal')) {
                this.settingsWindow.refresh();
            }
        });
        nativeTheme.on('updated', () => this.onThemeChanged());
        this.watchTrees();
        this.setAboutPanel();
        this.refreshMenu();
        this.started = true;
        // asked for at the start (the command line, Finder's open-file before 'ready'): the note folders as the start's notes,
        // then everything else where it goes (open-request.ts) — a file shown in the first window (D6; the last notes still
        // open, so the session is kept)
        const asked = this.o.requestedNotes.splice(0);
        await this.openStartupNotes(asked.filter(isDir));
        const rest = asked.filter((p) => !isDir(p));
        if (rest.length > 0) {
            const first = this.windows.all()[0];
            if (first) {
                this.windows.noteFocused(first);
            }
            await this.openPathsHere(rest);
        }
    }

    private readExtensionPackageJson(): unknown {
        try {
            return JSON.parse(fs.readFileSync(path.join(this.o.extensionRoot, 'package.json'), 'utf8'));
        } catch (err) {
            this.log.warn('[shell] could not read the extension package.json (the sidebar has no buttons / welcome):', err);
            return undefined;
        }
    }

    /**
     * The extension's package.nls.json — the English text of the `"%key%"` command titles the sidebar
     * shows (its other entries and the app menu are English; VS Code would localize them).
     */
    private readExtensionNls(): Record<string, string> {
        try {
            const nls: unknown = JSON.parse(fs.readFileSync(path.join(this.o.extensionRoot, 'package.nls.json'), 'utf8'));
            return nls && typeof nls === 'object' && !Array.isArray(nls) ? (nls as Record<string, string>) : {};
        } catch (err) {
            this.log.warn('[shell] could not read the extension package.nls.json (localized titles show their keys):', err);
            return {};
        }
    }

    private setAboutPanel(): void {
        let version = '';
        try {
            version = JSON.parse(fs.readFileSync(path.join(this.o.extensionRoot, 'package.json'), 'utf8')).version || '';
        } catch {
            version = '';
        }
        app.setAboutPanelOptions({
            applicationName: 'Fractal',
            applicationVersion: version,
            version: `Electron ${process.versions.electron}`,
        });
    }

    /** One at a time: a second dock click while the notes are still opening must not open them twice. */
    private openStartupNotes(requested: string[]): Promise<void> {
        if (!this.startupOpening) {
            this.startupOpening = this.doOpenStartupNotes(requested).finally(() => {
                this.startupOpening = null;
            });
        }
        return this.startupOpening;
    }

    /** Remembered note folders that still exist and are not the app's own folders. */
    private usableNotes(dirs: string[]): string[] {
        return uniqueResolved(dirs.filter(isDir)).filter((dir) => {
            const own = this.isAppFolder(dir);
            if (own) {
                // opening one would write outline.note into the app
                this.log.warn(`[shell] not reopening ${dir}: it is one of the app's own folders, not a note`);
            }
            return !own;
        });
    }

    private async doOpenStartupNotes(requested: string[]): Promise<void> {
        // a window at once: its sidebar shows the lists while the notes open
        const first = this.windows.all()[0] ?? this.windows.create();
        const endFirst = first.beginOpening();
        try {
            await this.openStartupGroups(first, requested);
        } finally {
            endFirst();
        }
    }

    private async openStartupGroups(first: AppWindow, requested: string[]): Promise<void> {
        let groups: string[][] = [];
        const asked = uniqueResolved(requested.filter(isDir));
        if (asked.length > 0) {
            groups = [asked];
        } else {
            groups = notesToReopen(this.state.get())
                .map((g) => this.usableNotes(g))
                .filter((g) => g.length > 0);
        }
        if (groups.length === 0) {
            const firstNote = await this.firstNoteOfActiveList(4000);
            if (firstNote) {
                groups = [[firstNote]];
            }
        }
        // nothing to open: the window shows the sidebar's welcome content (viewsWelcome) and the empty view
        for (let i = 0; i < groups.length; i++) {
            const win = i === 0 ? first : this.windows.create();
            const end = win.beginOpening();
            try {
                for (const dir of groups[i]) {
                    if (!win.alive) {
                        break;
                    }
                    const panel = await this.openInWindow(dir, win);
                    if (!panel) {
                        this.log.warn(`[shell] could not open the note ${dir}`);
                    }
                }
            } finally {
                end();
            }
        }
    }

    private async firstNoteOfActiveList(timeoutMs: number): Promise<string | undefined> {
        const deadline = Date.now() + timeoutMs;
        for (;;) {
            const entries = await this.noteEntries();
            const first = entries.find((e) => isDir(e.folderPath));
            if (first || Date.now() > deadline) {
                return first?.folderPath;
            }
            // the extension creates / activates ~/.fractal/default.fractal asynchronously on the first run
            await sleep(100);
        }
    }

    private isAppFolder(dir: string): boolean {
        return appAssetRoots(this.o.extensionRoot).some((root) => isSameOrInside(dir, root));
    }

    // --- windows (AppWindowDelegate) -------------------------------------------------------

    /** The window a new panel goes to: one asked for this note, else the window the user works in, else a new one. */
    private placePanel(init: PanelInit): PanelContainer {
        const folder = init.notesFolder ? path.resolve(init.notesFolder) : undefined;
        if (folder) {
            const asked = this.placements.get(folder);
            this.placements.delete(folder);
            if (asked && asked.win.alive && Date.now() - asked.at < PLACEMENT_TTL_MS) {
                return asked.win;
            }
        }
        return this.windows.current() ?? this.windows.create();
    }

    /**
     * Opens a note folder into `win` (start, Open in New Window, View > Reload Note, Reopen after a crash):
     * the panel the extension creates for it goes there (placePanel). The request ends with the open: one
     * answered without a new panel (the extension revealed the note where it is, or could not open it) leaves
     * nothing behind that would send a later panel of that note to `win`.
     */
    private async openInWindow(folder: string, win: AppWindow): Promise<ShimWebviewPanel | undefined> {
        const key = path.resolve(folder);
        const placement = { win, at: Date.now() };
        this.placements.set(key, placement);
        try {
            return await this.ext?.controller.openNotesFolder(folder);
        } finally {
            if (this.placements.get(key) === placement) {
                this.placements.delete(key);
            }
        }
    }

    private sidebarDefaults(): SidebarUiState {
        const s = this.state.get().sidebar;
        return { collapsed: s?.collapsed ?? false, width: s?.width ?? SIDEBAR_DEFAULT_WIDTH, sections: { ...(s?.sections ?? {}) } };
    }

    isDark(): boolean {
        let theme: unknown = 'auto';
        try {
            const ws = this.ext?.api.workspace as { getConfiguration(s: string): { get(k: string): unknown } } | undefined;
            theme = ws?.getConfiguration('fractal').get('theme') ?? 'auto';
        } catch {
            theme = 'auto';
        }
        return isDarkTheme(theme);
    }

    private themeSetting(): 'light' | 'dark' | 'auto' {
        try {
            const ws = this.ext?.api.workspace as { getConfiguration(s: string): { get(k: string): unknown } } | undefined;
            const t = ws?.getConfiguration('fractal').get('theme');
            return t === 'light' || t === 'dark' ? t : 'auto';
        } catch {
            return 'auto';
        }
    }

    private onThemeChanged(): void {
        const dark = this.isDark();
        for (const w of this.windows.all()) {
            w.applyTheme(dark);
        }
        this.pushSidebars();
        this.settingsWindow.refresh();
    }

    sidebarModel(w: AppWindow): SidebarPageModel | null {
        if (!this.snapshots.current) {
            return null;
        }
        const open = new Set(this.openPanels().map((p) => p.notesFolder).filter((f): f is string => !!f));
        const shown = w.activePanel && !w.activePanel.isClosingOrGone ? w.activePanel : undefined;
        return decorateSidebar(this.snapshots.current, {
            collapsed: w.collapsed,
            width: w.width,
            sections: w.sections,
            openNotes: open,
            shownNote: shown?.notesFolder,
            shownPanel: !!shown,
            openFiles: this.filesOf(w).map((p) => ({
                handle: fileHandle(p),
                fsPath: p.customEditor!.fsPath,
                viewType: p.customEditor!.viewType,
                dirty: this.isPanelDirty(p),
            })),
            shownFile: shown?.customEditor?.fsPath,
            opening: w.opening,
            theme: this.themeSetting(),
            platform: process.platform,
        });
    }

    isSection(viewId: unknown): boolean {
        return isFoldableSection(this.snapshots.current, viewId);
    }

    // --- files on their own (spec 20261217-1248-desktop-standalone-files) -----------------------

    /** D1: the files opened on their own that a window holds, in the order they were opened. */
    private filesOf(w: AppWindow): PanelView[] {
        return w
            .heldPanels()
            .filter((p) => !!p.customEditor && !p.isClosingOrGone)
            .sort((a, b) => panelSeq(a) - panelSeq(b));
    }

    /** The file of this window behind an Open Files row's handle (a made-up / stale one → undefined). */
    private fileOf(w: AppWindow, handle: unknown): PanelView | undefined {
        const p = typeof handle === 'string' ? this.filesOf(w).find((x) => fileHandle(x) === handle) : undefined;
        if (!p) {
            this.refused('file', handle);
        }
        return p;
    }

    isPanelDirty(p: PanelView): boolean {
        try {
            return !p.controller.disposed && !!p.controller.customEditor?.isDirty();
        } catch {
            return false;
        }
    }

    /** A row's click: the window shows that file (and the notes stay — D1). */
    showFile(w: AppWindow, handle: unknown): void {
        const p = this.fileOf(w, handle);
        if (p && !w.isDestroyed) {
            w.showPanel(p, true);
        }
    }

    /** A row's ×: closed — saved first, asking when it cannot be (D2). */
    closeFile(w: AppWindow, handle: unknown): void {
        const p = this.fileOf(w, handle);
        if (p) {
            void this.closeFilePanel(p);
        }
    }

    showFileMenu(w: AppWindow, handle: unknown): void {
        const p = this.fileOf(w, handle);
        if (!p || w.isDestroyed) {
            return;
        }
        const template: MenuItemConstructorOptions[] = [
            { label: 'Open in New Window', click: () => this.moveFileToNewWindow(p) },
            { label: 'Reveal in Finder', click: () => this.revealInFinder(p.customEditor!.fsPath) },
            { type: 'separator' },
            { label: 'Close', click: () => void this.closeFilePanel(p) },
        ];
        Menu.buildFromTemplate(template).popup({ window: w.win });
    }

    /** Right-click > Open in New Window: the file — page and all — moves to a new window (as a note does — D1). */
    private moveFileToNewWindow(p: PanelView): void {
        if (p.isClosingOrGone) {
            return;
        }
        const w = this.windows.create();
        this.panels.move(p, w);
        this.pushSidebars();
        this.scheduleMenu();
    }

    private revealInFinder(fsPath: string): void {
        if (this.o.noExternal) {
            this.log.info(`[shell] (no-external) showItemInFolder ${fsPath}`);
            return;
        }
        shell.showItemInFolder(fsPath);
    }

    /** A file of its own closes once it is saved — or the user chose otherwise (D2). */
    private async closeFilePanel(p: PanelView): Promise<void> {
        if (p.isClosingOrGone) {
            return;
        }
        if (await this.settleFilesBeforeClose([p])) {
            await p.closeGracefully();
        }
    }

    /**
     * D2: before files of their own close (their ×, Close File, their window, quit) — each saved, or the user told why it
     * could not be and asked (Save Again / Save As… / Close Without Saving / Cancel). False = Cancel: nothing closes.
     */
    private async settleFilesBeforeClose(files: readonly PanelView[]): Promise<boolean> {
        for (const p of files) {
            const file = p.controller.customEditor;
            if (!file || p.isClosingOrGone || p.controller.disposed) {
                continue;
            }
            const ok = await settleUnsavedBeforeClose({
                save: (overwrite) => p.saveForClose(overwrite),
                ask: (reason) => this.askUnsaved(p, reason),
                pickSaveAsPath: () => this.pickSaveAsPath(file.fsPath),
                writeCopy: (dest) => writeTextCopy(dest, file.textForSave()),
                discard: () => file.discardOnClose(),
            });
            if (!ok) {
                this.log.info(`[shell] kept ${file.fsPath} open: it could not be saved and the close was cancelled`);
                return false;
            }
        }
        return true;
    }

    /** The question of D2 — on the file's window, which shows the file first (so it is clear which one). */
    private async askUnsaved(p: PanelView, reason: string): Promise<UnsavedChoice> {
        const w = p.container instanceof AppWindow && p.container.alive ? p.container : undefined;
        if (w) {
            w.showPanel(p, true);
        }
        const text = unsavedCloseMessage(p.customEditor?.fsPath ?? p.title, reason);
        const opts = {
            type: 'warning' as const,
            message: text.message,
            detail: text.detail,
            buttons: UNSAVED_CHOICES.map((c) => c.label),
            defaultId: 0,
            cancelId: UNSAVED_CHOICES.length - 1,
            noLink: true,
        };
        const r = w && !w.isDestroyed ? await dialog.showMessageBox(w.win, opts) : await dialog.showMessageBox(opts);
        return UNSAVED_CHOICES[r.response]?.choice ?? 'cancel';
    }

    /** Save As… of D2: the panel starts in Documents (the file's own folder may be the one that cannot be written). */
    private async pickSaveAsPath(fsPath: string): Promise<string | undefined> {
        const parent = this.ui.parentWindow();
        const ext = path.extname(fsPath).slice(1) || 'md';
        const opts = {
            title: 'Save As',
            message: `Save the changes of “${path.basename(fsPath)}” to another file`,
            buttonLabel: 'Save',
            defaultPath: path.join(app.getPath('documents'), path.basename(fsPath)),
            filters: [{ name: path.basename(fsPath), extensions: [ext] }],
            properties: ['createDirectory' as const, 'showOverwriteConfirmation' as const],
        };
        const r = parent ? await dialog.showSaveDialog(parent, opts) : await dialog.showSaveDialog(opts);
        return r.canceled || !r.filePath ? undefined : r.filePath;
    }

    /** D1 / D6: a file on its own — in the window the user works in (an open one comes forward). */
    private async openFileOnItsOwn(file: string, viewType?: string): Promise<boolean> {
        const ctl = this.ext?.controller;
        const vt = ctl ? standaloneEditorChooser(ctl)(file, viewType) : undefined;
        if (!ctl || !vt) {
            return false;
        }
        const panel = await ctl.openCustomEditor(file, vt);
        if (panel) {
            this.lastFileFolder = path.dirname(file);
        }
        return !!panel;
    }

    /** Every way in (File > Open File…, the OS, the command line, a second launch) opens paths this way (AC-1). */
    private openPathsHere(paths: readonly string[]): Promise<{ opened: number; other: string[] }> {
        return openPaths(paths, {
            openNote: async (dir) => {
                await this.ext?.controller.openNotesFolder(dir);
            },
            // D5: the note — wherever it is listed (or not) — then the file in it
            openNoteFile: async (noteDir, link) => {
                await this.command('fractal.navigateInAppLink', link, this.registeredSpelling(noteDir));
            },
            openFile: (file) => this.openFileOnItsOwn(file),
            log: this.log,
        });
    }

    /** A note folder as the lists spell it, when it is one of them (the extension keys its open notes by that string). */
    private registeredSpelling(dir: string): string {
        const open = this.panelForFolder(dir)?.notesFolder;
        if (open) {
            return open;
        }
        try {
            const lists = (this.ext?.controller.treeViews().get('notesExplorer')?.provider as { getAllFolders?: () => unknown } | undefined)?.getAllFolders?.();
            const hit = Array.isArray(lists) ? lists.find((f): f is string => typeof f === 'string' && samePath(f, dir)) : undefined;
            return hit ?? dir;
        } catch {
            return dir;
        }
    }

    /** D1 / D2: a file opened / closed / its unsaved state — the sidebars and the title bar of the window showing it. */
    private onFilesChanged(): void {
        for (const w of this.windows.all()) {
            w.updateTitle();
        }
        this.pushSidebars();
    }

    /** Click on a row: the TreeItem.command of an item this snapshot gave the page (D4). */
    runItem(w: AppWindow, handle: unknown): void {
        const item = this.snapshots.resolveItem(handle);
        if (!item) {
            this.refused('item', handle);
            return;
        }
        const rec = this.ext?.controller.treeViews().get(item.viewId);
        (rec?.view as { _setSelection?(e: unknown[]): void } | undefined)?._setSelection?.([item.element]);
        if (item.command) {
            void this.runIn(w, item.command);
        }
    }

    /** A header / row button or a welcome link: a command package.json declares for that view (D4). */
    runAction(w: AppWindow, token: unknown): void {
        const action = this.snapshots.resolveAction(token);
        if (!action) {
            this.refused('action', token);
            return;
        }
        if (action.kind === 'external') {
            void this.openExternalUrl(action.url);
            return;
        }
        void this.runIn(w, action.command);
    }

    showItemMenu(w: AppWindow, handle: unknown): void {
        const item = this.snapshots.resolveItem(handle);
        if (!item) {
            this.refused('menu', handle);
            return;
        }
        const template: MenuItemConstructorOptions[] = [];
        if (item.noteFolder) {
            const folder = item.noteFolder;
            const open = this.panelForFolder(folder);
            template.push({ label: 'Open in New Window', click: () => this.openInNewWindow(folder) });
            if (open) {
                template.push({ label: 'Close Note', click: () => void open.closeGracefully() });
            }
        }
        for (const group of item.menu) {
            if (template.length > 0) {
                template.push({ type: 'separator' });
            }
            for (const entry of group) {
                const cmd = entry.command;
                template.push({ label: entry.title, click: () => void this.runIn(w, cmd) });
            }
        }
        if (template.length > 0 && !w.isDestroyed) {
            Menu.buildFromTemplate(template).popup({ window: w.win });
        }
    }

    showTitleMenu(w: AppWindow, viewId: unknown): void {
        const groups = hasSection(this.snapshots.current, viewId) ? this.snapshots.current?.titleMenus.get(viewId) : undefined;
        if (!groups || groups.length === 0 || w.isDestroyed) {
            return;
        }
        const template: MenuItemConstructorOptions[] = [];
        for (const group of groups) {
            if (template.length > 0) {
                template.push({ type: 'separator' });
            }
            for (const entry of group) {
                const cmd = entry.command;
                template.push({ label: entry.title, click: () => void this.runIn(w, cmd) });
            }
        }
        Menu.buildFromTemplate(template).popup({ window: w.win });
    }

    /** The ● → × of a row (D6): close that note's view (flushed first), wherever it is open. */
    closeNote(_w: AppWindow, handle: unknown): void {
        const item = this.snapshots.resolveItem(handle);
        const open = item?.noteFolder ? this.panelForFolder(item.noteFolder) : undefined;
        if (!open) {
            if (!item) {
                this.refused('close', handle);
            }
            return;
        }
        void open.closeGracefully();
    }

    sidebarStateChanged(w: AppWindow, persist: boolean): void {
        if (!persist) {
            return; // a drag step: the window re-laid itself out; the page draws its own width meanwhile
        }
        this.state.update({ sidebar: { collapsed: w.collapsed, width: w.width, sections: { ...w.sections } } });
        const m = this.sidebarModel(w);
        if (m) {
            w.sidebar.push(m);
        }
        this.updateTreeVisibility();
    }

    shownPanelChanged(w: AppWindow): void {
        this.panels.updateViewStates();
        const folder = w.activePanel?.notesFolder;
        if (folder && w === this.windows.current()) {
            this.state.update({ lastNoteFolder: folder });
        }
        this.pushSidebars();
        this.scheduleMenu();
    }

    focused(w: AppWindow): void {
        this.windows.noteFocused(w);
        this.panels.updateViewStates();
        const folder = w.activePanel?.notesFolder;
        if (folder) {
            this.state.update({ lastNoteFolder: folder });
        }
        this.scheduleMenu();
    }

    boundsChanged(bounds: { x?: number; y?: number; width: number; height: number }): void {
        this.state.update({ windowBounds: bounds });
    }

    closeRequested(w: AppWindow): void {
        void this.closeWindow(w);
    }

    closed(w: AppWindow): void {
        this.windows.forget(w);
        this.updateTreeVisibility();
        this.scheduleMenu();
    }

    /** The window with every note and file it holds — its files saved first, asking when one cannot be (D2). */
    private closeWindow(w: AppWindow): Promise<void> {
        const pending = this.closingWindows.get(w);
        if (pending) {
            return pending; // the red button again while the window still waits for its files
        }
        const run = (async () => {
            if (!(await this.settleFilesBeforeClose(this.filesOf(w)))) {
                return; // Cancel: the window stays
            }
            await w.closeGracefully();
            await this.ext?.controller.flush();
            this.scheduleMenu();
            this.pushSidebars();
        })().finally(() => this.closingWindows.delete(w));
        this.closingWindows.set(w, run);
        return run;
    }

    /** Runs a command for a window's sidebar: the notes it opens go to that window (it is the one the user works in). */
    private async runIn(w: AppWindow, c: ResolvedCommand): Promise<void> {
        this.windows.noteFocused(w);
        await this.command(c.command, ...c.args);
    }

    private refused(what: string, value: unknown): void {
        if (this.refusedLogged++ < 20) {
            this.log.warn(`[sidebar] refused ${what} ${typeof value === 'string' ? value.slice(0, 40) : typeof value} (not in the current sidebar)`);
        }
    }

    /** Right-click > Open in New Window: a second window with its own sidebar shows the note (an open note moves there). */
    private openInNewWindow(folder: string): void {
        const w = this.windows.create();
        const end = w.beginOpening();
        void (async () => {
            // a close of this note still under way (its ● / Close Note was just clicked): the extension still
            // holds that panel and would only reveal it, so the note opens once it is closed
            await Promise.allSettled(this.closesOf(folder));
            if (!w.alive) {
                return; // the new window was closed meanwhile
            }
            const open = this.panelForFolder(folder);
            if (open) {
                this.panels.move(open, w); // page and all
                this.pushSidebars();
                return;
            }
            await this.openInWindow(folder, w);
        })()
            .catch((err: unknown) => this.log.warn('[shell] Open in New Window failed:', err))
            .finally(end);
    }

    /** The closes under way of a note folder's panels. */
    private closesOf(folder: string): Promise<void>[] {
        return this.panels
            .closing()
            .filter(({ panel }) => !!panel.notesFolder && samePath(panel.notesFolder, folder))
            .map(({ done }) => done);
    }

    // --- sidebar model -------------------------------------------------------------------------

    private treeSources(): Map<string, TreeSource> {
        const out = new Map<string, TreeSource>();
        for (const [id, rec] of this.ext?.controller.treeViews() ?? []) {
            out.set(id, { provider: rec.provider, view: rec.view });
        }
        return out;
    }

    private scheduleSidebar(): void {
        if (this.sidebarTimer) {
            clearTimeout(this.sidebarTimer);
        }
        this.sidebarTimer = setTimeout(() => {
            this.sidebarTimer = null;
            void this.rebuildSidebar();
        }, 40);
    }

    /** One build at a time; a change during a build builds once more after it. */
    private async rebuildSidebar(): Promise<void> {
        if (this.sidebarBuilding) {
            this.sidebarQueued = true;
            return;
        }
        this.sidebarBuilding = true;
        try {
            const ctl = this.ext?.controller;
            if (!ctl) {
                return;
            }
            const snapshot = await buildSidebarSnapshot({
                rev: ++this.snapshotRev,
                contributes: this.contributes,
                trees: this.treeSources(),
                contextKeys: ctl.contextKeys(),
                log: this.log,
            });
            this.snapshots.push(snapshot);
            this.pushSidebars();
            this.updateTreeVisibility();
        } catch (err) {
            this.log.warn('[shell] sidebar update failed:', err);
        } finally {
            this.sidebarBuilding = false;
            if (this.sidebarQueued) {
                this.sidebarQueued = false;
                this.scheduleSidebar();
            }
        }
    }

    private pushSidebars(): void {
        if (!this.snapshots.current) {
            return;
        }
        for (const w of this.windows.all()) {
            const m = this.sidebarModel(w);
            if (m) {
                w.sidebar.push(m);
            }
        }
    }

    /** TreeView.visible: some open window shows the sidebar with that section expanded. */
    private updateTreeVisibility(): void {
        const windows = this.windows.all();
        for (const [id, rec] of this.ext?.controller.treeViews() ?? []) {
            const visible = windows.some((w) => !w.collapsed && w.sections[id] !== false) && hasSection(this.snapshots.current, id);
            (rec.view as { _setVisible?(v: boolean): void })._setVisible?.(visible);
        }
    }

    // --- panels ------------------------------------------------------------------------------

    private openPanels(): PanelView[] {
        return this.panels.all().filter((p) => !p.isClosingOrGone);
    }

    private panelForFolder(folder: string): PanelView | undefined {
        return this.openPanels().find((p) => !!p.notesFolder && samePath(p.notesFolder, folder));
    }

    private onPanelCreated(p: ShimWebviewPanel): void {
        this.rememberNote(p);
        this.scheduleMenu();
        this.pushSidebars();
    }

    private rememberNote(p: ShimWebviewPanel): void {
        const folder = p.notesFolder();
        if (folder) {
            this.state.update({ lastNoteFolder: folder });
        }
    }

    private onPanelFocused(p: PanelView): void {
        if (p.container instanceof AppWindow) {
            this.windows.noteFocused(p.container);
        }
        if (p.notesFolder) {
            this.state.update({ lastNoteFolder: p.notesFolder });
        }
        this.scheduleMenu();
    }

    /** Note folders of the open notes, least recently shown first. */
    private openNoteFolders(): string[] {
        return this.openPanels()
            .sort((a, b) => a.lastShownAt - b.lastShownAt || a.lastFocusedAt - b.lastFocusedAt)
            .map((p) => p.notesFolder)
            .filter((f): f is string => !!f);
    }

    /** The open notes by window (each least recently shown first). */
    private openNotesByWindow(): string[][] {
        return this.windows
            .all()
            .sort((a, b) => a.lastFocusedAt - b.lastFocusedAt)
            .map((w) => w.heldPanels().filter((p) => !p.isClosingOrGone).map((p) => p.notesFolder).filter((f): f is string => !!f))
            .filter((g) => g.length > 0);
    }

    private async onRendererGone(p: PanelView, reason: string): Promise<void> {
        const folder = p.notesFolder;
        const container = p.container instanceof AppWindow ? p.container : undefined;
        const parent = container && !container.isDestroyed ? container.win : undefined;
        const opts = {
            type: 'warning' as const,
            message: 'This note stopped unexpectedly.',
            detail: `${folder ?? p.customEditor?.fsPath ?? p.panelId} (${reason}). What was already saved is on disk; reopen the note to continue.`,
            buttons: ['Reopen', 'Close'],
            defaultId: 0,
            cancelId: 1,
            noLink: true,
        };
        const r = parent ? await dialog.showMessageBox(parent, opts) : await dialog.showMessageBox(opts);
        await p.closeGracefully();
        // a file opened on its own comes back (its document kept what the page had sent)
        if (r.response === 0 && p.customEditor) {
            if (container?.alive) {
                this.windows.noteFocused(container);
            }
            await this.ext?.controller.openCustomEditor(p.customEditor.fsPath, p.customEditor.viewType);
            return;
        }
        if (r.response === 0 && folder) {
            if (container?.alive) {
                await this.openInWindow(folder, container);
            } else {
                await this.ext?.controller.openNotesFolder(folder);
            }
        }
    }

    // --- menu --------------------------------------------------------------------------------

    private async noteEntries(): Promise<NoteMenuEntry[]> {
        const provider = this.ext?.controller.treeViews().get('notesExplorer')?.provider as { getChildren?: (e?: unknown) => unknown } | undefined;
        if (!provider || typeof provider.getChildren !== 'function') {
            return [];
        }
        let children: unknown;
        try {
            children = await Promise.resolve(provider.getChildren(undefined));
        } catch (err) {
            this.log.warn('[shell] notesExplorer.getChildren failed:', err);
            return [];
        }
        const open = new Set(this.openNoteFolders().map((f) => path.resolve(f)));
        return (Array.isArray(children) ? children : [])
            .map((c) => c as { folderPath?: unknown; label?: unknown })
            .filter((c) => typeof c.folderPath === 'string' && !!c.folderPath)
            .map((c) => {
                const folderPath = c.folderPath as string;
                return { label: treeLabel(c, path.basename(folderPath)), folderPath, open: open.has(path.resolve(folderPath)) };
            });
    }

    private async listEntries(): Promise<ListMenuEntry[]> {
        const provider = this.ext?.controller.treeViews().get('notesLists')?.provider as { getChildren?: (e?: unknown) => unknown } | undefined;
        if (!provider || typeof provider.getChildren !== 'function') {
            return [];
        }
        let children: unknown;
        try {
            children = await Promise.resolve(provider.getChildren(undefined));
        } catch (err) {
            this.log.warn('[shell] notesLists.getChildren failed:', err);
            return [];
        }
        return (Array.isArray(children) ? children : [])
            .map((c) => c as { file?: unknown; label?: unknown; description?: unknown; tooltip?: unknown; iconPath?: { id?: unknown } })
            .filter((c) => typeof c.file === 'string')
            .map((c) => {
                const file = c.file as string;
                const isError = c.iconPath?.id === 'warning';
                return {
                    label: treeLabel(c, path.basename(file)),
                    file,
                    active: c.description === '●',
                    error: isError && typeof c.tooltip === 'string' ? c.tooltip.split('\n')[0] : undefined,
                };
            });
    }

    private watchTrees(): void {
        for (const s of this.treeSubscriptions.splice(0)) {
            try {
                s.dispose();
            } catch {
                /* ignore */
            }
        }
        for (const [, rec] of this.ext?.controller.treeViews() ?? []) {
            const provider = rec.provider as { onDidChangeTreeData?: (l: () => void) => { dispose(): unknown } } | undefined;
            if (provider && typeof provider.onDidChangeTreeData === 'function') {
                this.treeSubscriptions.push(
                    provider.onDidChangeTreeData(() => {
                        this.scheduleMenu();
                        this.scheduleSidebar();
                    })
                );
            }
        }
        this.scheduleMenu();
        this.scheduleSidebar();
    }

    private scheduleMenu(): void {
        if (this.menuTimer) {
            clearTimeout(this.menuTimer);
        }
        this.menuTimer = setTimeout(() => {
            this.menuTimer = null;
            this.refreshMenu();
        }, 80);
    }

    private openNoteMenuEntries(): OpenNoteMenuEntry[] {
        const shown = this.windows.current()?.activePanel;
        return this.openPanels()
            .sort((a, b) => (a.notesFolder ?? a.title).localeCompare(b.notesFolder ?? b.title))
            .map((p) => ({ label: p.notesFolder ? path.basename(p.notesFolder) : p.title, panelId: p.panelId, shown: p === shown }));
    }

    private refreshMenu(): void {
        void (async () => {
            const [notes, lists] = await Promise.all([this.noteEntries(), this.listEntries()]);
            const current = this.windows.current();
            const shown = current?.activePanel && !current.activePanel.isClosingOrGone ? current.activePanel : undefined;
            const hasPanel = !!shown;
            const model = {
                notes,
                lists,
                hasPanel,
                hasWindow: this.windows.all().length > 0,
                openNotes: this.openNoteMenuEntries(),
                shownKind: shown ? (shown.customEditor ? ('file' as const) : shown.notesFolder ? ('note' as const) : ('other' as const)) : undefined,
                editorKeys: this.editorKeys(shown),
            };
            Menu.setApplicationMenu(buildMenu(model, this.menuActions()));
        })().catch((err) => this.log.warn('[shell] menu update failed:', err));
    }

    /**
     * The key window, for File > Close Note / Close Window: they act on it only (like role 'close'), never on
     * the window last used — one of ours, another window of the app (a prompt sheet), or none (the window is
     * minimized / hidden, or a window that is not Electron's is key, such as About).
     */
    private keyWindow(): { app?: AppWindow; other?: BaseWindow } {
        const focused = BaseWindow.getFocusedWindow();
        if (!focused) {
            return {};
        }
        const appWin = this.windows.fromBaseWindow(focused);
        if (!appWin) {
            return { other: focused };
        }
        return appWin.alive ? { app: appWin } : {};
    }

    /** No Electron window is key: what role 'close' does — the key window (About…) closes; with none, nothing. */
    private closeOtherKeyWindow(): void {
        if (process.platform === 'darwin') {
            Menu.sendActionToFirstResponder('performClose:');
        }
    }

    /** D7: the extension's keys for the panel shown (keybindings.ts — package.json, minus what the app menu has). */
    private editorKeys(shown: PanelView | undefined): Array<{ label: string; accelerator: string; run(): void }> {
        if (!shown) {
            return [];
        }
        const taken = new Set(APP_MENU_ACCELERATORS.map((a) => canonicalAccelerator(a, process.platform)));
        const ctx = editorKeyContext({ viewType: shown.customEditor?.viewType ?? shown.viewType, customEditor: !!shown.customEditor });
        return editorKeysFor(this.keybindings, ctx, taken, process.platform).map((k) => ({
            label: k.title,
            accelerator: k.accelerator,
            run: () => void this.command(k.command),
        }));
    }

    private menuActions(): MenuActions {
        const current = () => this.panels.current();
        return {
            newNote: () => void this.command('fractal.newNote'),
            openNoteFolder: () => void this.openNoteFolderDialog(),
            addNoteFolderToList: () => void this.command('fractal.addNotesFolder'),
            // spec 20261214-0000-gdrive-sync D7: S3 / Google Drive にあるノートを開く（拡張機能のコマンド — 一覧・置き場所は quick pick とダイアログ）
            openNoteFromRemote: () => void this.command('fractal.openNoteFromRemote'),
            // spec 20261214-1335-sync-global-defaults D6: すべて同期（拡張機能のコマンド — Notes に出ている一覧のノートを順に。左の一覧の見出しにも出る）
            syncAllNotes: () => void this.command('fractal.syncAllNotes'),
            openFile: () => void this.openFileDialog(),
            newFile: (kind) => void this.newFile(kind),
            openNote: (folder) => void this.command('fractal.openNotesFolder', folder),
            activateList: (file) => void this.command('fractal.activateNotesRegistry', file),
            addExistingList: () => void this.command('fractal.openNotesRegistry'),
            createList: () => void this.command('fractal.createNotesRegistry'),
            removeList: () => void this.command('fractal.removeNotesRegistry'),
            save: () => {
                const p = current();
                if (p?.customEditor) {
                    void this.saveFileNow(p);
                } else if (p) {
                    void p.saveNow().then(() => this.ext?.controller.flush());
                }
            },
            revealNote: () => {
                const p = current();
                const target = p?.notesFolder ?? p?.customEditor?.fsPath;
                if (target) {
                    this.revealInFinder(target);
                }
            },
            closeNote: () => {
                const key = this.keyWindow();
                if (key.other) {
                    key.other.close(); // a prompt sheet: dismissed
                    return;
                }
                if (!key.app) {
                    this.closeOtherKeyWindow();
                    return;
                }
                const shown = key.app.activePanel;
                if (shown && !shown.isClosingOrGone && shown.customEditor) {
                    void this.closeFilePanel(shown); // D2: saved first, asking when it cannot be
                } else if (shown && !shown.isClosingOrGone) {
                    void shown.closeGracefully();
                } else {
                    void this.closeWindow(key.app);
                }
            },
            closeWindow: () => {
                const key = this.keyWindow();
                if (key.other) {
                    key.other.close();
                } else if (key.app) {
                    void this.closeWindow(key.app);
                } else {
                    this.closeOtherKeyWindow();
                }
            },
            toggleSidebar: () => this.windows.current()?.toggleSidebar(),
            toggleSidePanel: () => void this.command('fractal.toggleSidebar'),
            reloadNote: () => {
                const p = current();
                if (p) {
                    void this.reloadNote(p);
                }
            },
            toggleDevTools: () => {
                const w = this.windows.current();
                const wc = w?.activePanel && !w.activePanel.isGone ? w.activePanel.wc : w && !w.sidebar.isDestroyed ? w.sidebar.view.webContents : undefined;
                if (!wc) {
                    return;
                }
                if (wc.isDevToolsOpened()) {
                    wc.closeDevTools();
                } else {
                    wc.openDevTools({ mode: 'detach' });
                }
            },
            showOpenNote: (panelId) => {
                const p = this.panels.get(panelId);
                if (p && !p.isClosingOrGone) {
                    this.panels.reveal(p, false);
                }
            },
            openSettings: () => this.settingsWindow.open(),
            openSettingsFile: () => void this.openSettingsFile(),
            openLogs: () => void shell.openPath(path.dirname(this.log.file)),
        };
    }

    /** View > Reload: reopen the note from disk in its window (a raw page reload would re-run the stale initial HTML). */
    private async reloadNote(p: PanelView): Promise<void> {
        const folder = p.notesFolder;
        const container = p.container instanceof AppWindow ? p.container : undefined;
        const file = p.customEditor;
        await p.closeGracefully();
        if (file) {
            // a file opened on its own comes back in the window it was in
            if (container?.alive) {
                this.windows.noteFocused(container);
            }
            await this.ext?.controller.openCustomEditor(file.fsPath, file.viewType);
            return;
        }
        if (folder) {
            if (container?.alive) {
                await this.openInWindow(folder, container);
            } else {
                await this.ext?.controller.openNotesFolder(folder);
            }
        }
    }

    async openNoteFolderDialog(): Promise<void> {
        const parent = this.ui.parentWindow();
        const opts = {
            title: 'Open Note Folder',
            message: 'Choose a note folder (a folder with outline.note), or an empty folder to start a new note in.',
            buttonLabel: 'Open',
            properties: ['openDirectory' as const, 'createDirectory' as const],
            defaultPath: this.state.get().lastNoteFolder ? path.dirname(this.state.get().lastNoteFolder as string) : undefined,
        };
        const r = parent ? await dialog.showOpenDialog(parent, opts) : await dialog.showOpenDialog(opts);
        if (r.canceled || r.filePaths.length === 0) {
            return;
        }
        const dir = r.filePaths[0];
        if (!(await this.confirmNoteFolder(dir, parent))) {
            return;
        }
        await this.command('fractal.openNotesFolder', dir);
    }

    /**
     * File > Open File…: a .md / .markdown / .out / .canvas. A note's own file opens in its note (D5); any other such file
     * opens on its own with the extension's custom editor for it (D1) — open-request.ts, as from Finder.
     */
    async openFileDialog(): Promise<void> {
        const parent = this.ui.parentWindow();
        const opts = {
            title: 'Open File',
            buttonLabel: 'Open',
            properties: ['openFile' as const, 'multiSelections' as const],
            filters: [
                { name: 'Markdown, Outliner, Canvas', extensions: ['md', 'markdown', 'out', 'canvas'] },
                { name: 'Markdown', extensions: ['md', 'markdown'] },
                { name: 'Outliner', extensions: ['out'] },
                { name: 'Canvas', extensions: ['canvas'] },
            ],
        };
        const r = parent ? await dialog.showOpenDialog(parent, opts) : await dialog.showOpenDialog(opts);
        if (r.canceled || r.filePaths.length === 0) {
            return;
        }
        await this.openPathsHere(r.filePaths);
    }

    /** D4: File > New File > Markdown / Outliner / Canvas (new-file.ts — the save panel first; cancelled = nothing made). */
    async newFile(kind: NewFileKind): Promise<void> {
        const vscodeApi = this.ext?.api as { Uri: { file(p: string): unknown } } | undefined;
        if (!vscodeApi) {
            return;
        }
        try {
            const file = await createFileOnItsOwn(kind, {
                pickPath: async (k) => {
                    const spec = NEW_FILE_KINDS[k];
                    const parent = this.ui.parentWindow();
                    const opts = {
                        title: spec.title,
                        message: spec.title,
                        buttonLabel: 'Create',
                        defaultPath: path.join(this.lastFileFolder ?? app.getPath('documents'), spec.name),
                        filters: [spec.filter],
                        properties: ['createDirectory' as const, 'showOverwriteConfirmation' as const],
                    };
                    const r = parent ? await dialog.showSaveDialog(parent, opts) : await dialog.showSaveDialog(opts);
                    return r.canceled || !r.filePath ? undefined : r.filePath;
                },
                writeEmpty: (f) => fs.promises.writeFile(f, '', 'utf8'),
                runCommand: (id, f) => this.command(id, vscodeApi.Uri.file(f)),
                open: (f) => this.openPathsHere([f]),
            });
            if (file) {
                this.lastFileFolder = path.dirname(file);
            }
        } catch (err) {
            this.log.warn(`[shell] could not make a new ${kind} file:`, err);
            void this.ui.showMessage({ severity: 'error', message: `Could not create the file: ${err instanceof Error ? err.message : String(err)}`, modal: false, items: [] });
        }
    }

    /** File > Save on a file of its own: written now; told why when it cannot be (the edits stay — D2). */
    private async saveFileNow(p: PanelView): Promise<void> {
        const r = await p.saveForClose(false);
        await this.ext?.controller.flush();
        if (!r.ok && p.customEditor) {
            const w = p.container instanceof AppWindow && p.container.alive && !p.container.isDestroyed ? p.container.win : undefined;
            const opts = {
                type: 'warning' as const,
                message: `“${path.basename(p.customEditor.fsPath)}” could not be saved.`,
                detail: `${r.reason ?? 'The file could not be written.'}\n\nYour changes are still in the editor.\n${p.customEditor.fsPath}`,
                buttons: ['OK'],
                noLink: true,
            };
            void (w ? dialog.showMessageBox(w, opts) : dialog.showMessageBox(opts));
        }
    }

    /** Opening a folder that is not a note yet turns it into one (outline.note + a first outline): ask first. */
    private async confirmNoteFolder(dir: string, parent: BaseWindow | undefined): Promise<boolean> {
        if (fs.existsSync(path.join(dir, 'outline.note'))) {
            return true;
        }
        let entries: string[] = [];
        try {
            entries = fs.readdirSync(dir).filter((n) => !n.startsWith('.'));
        } catch {
            entries = [];
        }
        if (entries.length === 0) {
            return true;
        }
        const opts = {
            type: 'question' as const,
            message: `“${path.basename(dir)}” is not a note folder yet.`,
            detail: 'Fractal will add outline.note and a first outline to this folder. Your other files stay as they are.',
            buttons: ['Make It a Note', 'Cancel'],
            defaultId: 1,
            cancelId: 1,
            noLink: true,
        };
        const r = parent ? await dialog.showMessageBox(parent, opts) : await dialog.showMessageBox(opts);
        return r.response === 0;
    }

    /** Help ▸ Open Settings File / the settings screen's "Open settings.json": the JSON in the OS's editor */
    private async openSettingsFile(): Promise<void> {
        const file = this.ext?.controller.settingsPath ?? path.join(this.o.userData, 'User', 'settings.json');
        try {
            if (!fs.existsSync(file)) {
                fs.mkdirSync(path.dirname(file), { recursive: true });
                fs.writeFileSync(file, '// Fractal settings (same keys as the VS Code extension, e.g. "fractal.theme": "dark")\n{\n}\n', 'utf8');
            }
        } catch (err) {
            this.log.warn('[shell] could not create settings.json:', err);
        }
        if (this.o.noExternal) {
            this.log.info(`[shell] (no-external) open settings ${file}`);
            return;
        }
        const err = await shell.openPath(file);
        if (err) {
            shell.showItemInFolder(file);
        }
    }

    private workbench(id: string, args: unknown[] = []): unknown {
        if (id === 'workbench.action.openSettingsJson') {
            void this.openSettingsFile();
            return undefined;
        }
        if (/^workbench\.action\.(openSettings|openSettings2|openGlobalSettings)$/.test(id)) {
            // openSettings('fractal.resourceRoots'): the screen, at that setting
            const query = typeof args[0] === 'string' ? args[0] : '';
            this.settingsWindow.open(query.startsWith('fractal.') ? query.slice('fractal.'.length) : undefined);
            return undefined;
        }
        this.log.info(`[shell] ${id}: no-op in the desktop app`);
        return undefined;
    }

    private async openExternalUrl(url: string): Promise<void> {
        if (!/^(https?:|mailto:)/i.test(url)) {
            this.log.warn(`[shell] refusing to open ${url.slice(0, 80)} outside the app`);
            return;
        }
        if (this.o.noExternal) {
            this.log.info(`[shell] (no-external) openExternal ${url}`);
            return;
        }
        await shell.openExternal(url);
    }

    async command(id: string, ...args: unknown[]): Promise<unknown> {
        if (!this.ext) {
            return undefined;
        }
        try {
            return await (this.ext.api.commands as { executeCommand(id: string, ...a: unknown[]): Promise<unknown> }).executeCommand(id, ...args);
        } catch (err) {
            this.log.error(`[shell] ${id} failed:`, err);
            void this.ui.showMessage({ severity: 'error', message: `${id} failed: ${err instanceof Error ? err.message : String(err)}`, modal: false, items: [] });
            return undefined;
        }
    }

    // --- app events --------------------------------------------------------------------------

    /**
     * Paths from a second launch / the OS (a drop on the dock icon, Finder's "Open With" — open-file): a note folder, a
     * note's own file (that note, then the file — D5), a .md / .out / .canvas on its own in the window last used (D6 — an
     * open one comes forward). Before the start they wait for it (start() opens them).
     */
    async openRequested(paths: string[]): Promise<void> {
        if (!this.started) {
            this.o.requestedNotes.push(...paths);
            return;
        }
        const r = await this.openPathsHere(uniqueResolved(paths));
        if (r.opened === 0) {
            this.focusSomething();
        }
    }

    focusSomething(): void {
        const w = this.windows.current() ?? this.windows.all()[0];
        if (w) {
            w.bringForward();
            const shown = w.activePanel;
            if (shown && !shown.isGone) {
                shown.wc.focus();
            }
            return;
        }
        if (this.started && this.quitPhase === 'running') {
            void this.openStartupNotes([]);
        }
    }

    /** Dock icon click: reopen the last notes when no window is open, or bring a minimized one back. */
    onActivate(): void {
        if (!this.started || this.quitPhase !== 'running') {
            return;
        }
        const open = this.windows.all();
        if (open.length === 0) {
            void this.openStartupNotes([]);
        } else if (!open.some((w) => w.isOnScreen())) {
            this.focusSomething();
        }
    }

    onBeforeQuit(e: { preventDefault(): void }): void {
        if (this.quitPhase === 'done') {
            return;
        }
        e.preventDefault();
        if (this.quitPhase !== 'running') {
            return;
        }
        // D2: the files of their own first — one that cannot be saved asks, and Cancel keeps the app running
        this.quitPhase = 'confirming';
        void this.settleFilesBeforeClose(this.openPanels().filter((p) => !!p.customEditor)).then(
            (ok) => {
                if (!ok) {
                    this.quitPhase = 'running';
                    return;
                }
                this.runQuit();
            },
            (err) => {
                this.log.error('[shell] saving the files before quitting failed:', err);
                this.quitPhase = 'running';
            }
        );
    }

    private runQuit(): void {
        this.quitPhase = 'closing';
        const hardStop = setTimeout(() => {
            this.log.error('[shell] quit timed out; exiting');
            this.finalSync();
            app.exit(0);
        }, 20000);
        void (async () => {
            try {
                const open = this.openNoteFolders();
                this.state.update({
                    openNoteFolders: open,
                    openWindows: this.openNotesByWindow(),
                    ...(open.length > 0 ? { lastNoteFolder: open[open.length - 1] } : {}),
                });
                await this.windows.closeAll();
                await this.panels.closeAll();
                await this.ext?.deactivate();
            } catch (err) {
                this.log.error('[shell] quit sequence failed:', err);
            } finally {
                clearTimeout(hardStop);
                this.finalSync();
                this.quitPhase = 'done';
                app.quit();
            }
        })();
    }

    private finalSync(): void {
        try {
            this.ext?.controller.flushSync();
        } catch (err) {
            this.log.error('[shell] final state write failed:', err);
        }
        this.state.flushSync();
        this.log.info('[shell] bye');
        this.log.close();
    }
}
