/**
 * The application menu. The sidebar (spec 20261107-0431) is the main way to switch notes; the menu
 * keeps the same entries for the keyboard: File > Notes / Notes Lists are built from the extension's
 * own tree data providers (notesExplorer / notesLists) and run the commands their items carry.
 * - File > Close Note (Cmd+W) closes the note the window shows (D6) — Close Window when it shows none;
 *   File > Close Window (Shift+Cmd+W) closes the window with every note it holds. Both act on the key
 *   window only, never on the window last used: with no window of the app key (minimized, About in
 *   front) they do what role 'close' does (desktop-shell.ts keyWindow).
 * - View > Toggle Sidebar (Alt+Cmd+B) collapses the sidebar to its 28px bar and back (D3).
 * - Window lists the open notes (also those outside the active .fractal) to bring one forward.
 * - Files on their own (spec 20261217-1248-desktop-standalone-files): File > New File ▸ Markdown / Outliner / Canvas
 *   (D4 — the save panel first), File > Open File… (a .md / .out / .canvas; a note's own file opens in its note — D5);
 *   Close / Reveal / Reload say "File" while the window shows one. View lists the extension's keys for the editor the
 *   window shows (D7 — keybindings.ts): Cmd+. shows the md source, as in VS Code.
 * Edit uses the standard roles: on macOS the page sees Cmd+Z / Cmd+C … first, so the webview's own
 * undo / clipboard handling wins and the role only acts when the page leaves the key alone.
 */
import { app, Menu, type MenuItemConstructorOptions } from 'electron';

export interface NoteMenuEntry {
    label: string;
    folderPath: string;
    open: boolean;
}

export interface ListMenuEntry {
    label: string;
    file: string;
    active: boolean;
    error?: string;
}

export interface OpenNoteMenuEntry {
    label: string;
    panelId: string;
    /** the window the user works in shows it */
    shown: boolean;
}

export interface MenuActions {
    newNote(): void;
    openNoteFolder(): void;
    addNoteFolderToList(): void;
    /** a note that is on S3 / Google Drive (spec 20261214-0000-gdrive-sync D7) */
    openNoteFromRemote(): void;
    /** sync the notes of the active Fractal List one by one (spec 20261214-1335-sync-global-defaults D6) */
    syncAllNotes(): void;
    /** a .md / .out / .canvas (on its own, or in its note — spec 20261217-1248) */
    openFile(): void;
    /** D4: a new file of its own — where and its name from the save panel, then it opens */
    newFile(kind: 'md' | 'out' | 'canvas'): void;
    openNote(folderPath: string): void;
    activateList(file: string): void;
    addExistingList(): void;
    createList(): void;
    removeList(): void;
    save(): void;
    revealNote(): void;
    /** Cmd+W: the shown note, else the window */
    closeNote(): void;
    closeWindow(): void;
    toggleSidebar(): void;
    toggleSidePanel(): void;
    reloadNote(): void;
    toggleDevTools(): void;
    showOpenNote(panelId: string): void;
    /** the settings screen */
    openSettings(): void;
    /** settings.json in the OS's editor */
    openSettingsFile(): void;
    openLogs(): void;
}

export interface MenuModel {
    notes: NoteMenuEntry[];
    lists: ListMenuEntry[];
    /** the window the user works in shows a note */
    hasPanel: boolean;
    /** a window is open */
    hasWindow: boolean;
    openNotes: OpenNoteMenuEntry[];
    /** what the window the user works in shows: a note, a file of its own, another screen */
    shownKind?: 'note' | 'file' | 'other';
    /** D7: the extension's keys for the editor it shows (View menu) */
    editorKeys?: Array<{ label: string; accelerator: string; run(): void }>;
}

/** The accelerators the app menu has itself (an extension key on one of them is left out — keybindings.ts editorKeysFor). */
export const APP_MENU_ACCELERATORS: readonly string[] = [
    'CmdOrCtrl+O',
    'CmdOrCtrl+S',
    'CmdOrCtrl+W',
    'Shift+CmdOrCtrl+W',
    'Alt+CmdOrCtrl+B',
    'CmdOrCtrl+\\',
    'CmdOrCtrl+R',
    'Alt+Cmd+I',
    'Ctrl+Shift+I',
    'Cmd+,',
    'Ctrl+,',
    // Edit (role editMenu) and the roles of View / Window / the app menu
    'CmdOrCtrl+Z',
    'Shift+CmdOrCtrl+Z',
    'CmdOrCtrl+X',
    'CmdOrCtrl+C',
    'CmdOrCtrl+V',
    'Shift+Alt+CmdOrCtrl+V',
    'CmdOrCtrl+A',
    'CmdOrCtrl+0',
    'CmdOrCtrl+Plus',
    'CmdOrCtrl+=',
    'CmdOrCtrl+-',
    'Ctrl+Cmd+F',
    'F11',
    'CmdOrCtrl+M',
    'CmdOrCtrl+H',
    'Alt+CmdOrCtrl+H',
    'CmdOrCtrl+Q',
];

export function buildMenu(model: MenuModel, a: MenuActions): Menu {
    const isMac = process.platform === 'darwin';
    const isFile = model.shownKind === 'file';
    const editorKeys = model.hasPanel ? model.editorKeys ?? [] : [];
    const notesSubmenu: MenuItemConstructorOptions[] =
        model.notes.length > 0
            ? model.notes.map((n) => ({
                  label: n.label,
                  sublabel: n.folderPath,
                  toolTip: n.folderPath,
                  type: 'checkbox' as const,
                  checked: n.open,
                  click: () => a.openNote(n.folderPath),
              }))
            : [{ label: 'No notes in the active list', enabled: false }];
    const listsSubmenu: MenuItemConstructorOptions[] = [
        ...model.lists.map((l) => ({
            label: `${l.error ? '⚠ ' : ''}${l.label}`,
            sublabel: l.file,
            toolTip: l.error ? `${l.error}\n${l.file}` : l.file,
            type: 'radio' as const,
            checked: l.active,
            click: () => a.activateList(l.file),
        })),
        ...(model.lists.length > 0 ? [{ type: 'separator' as const }] : []),
        { label: 'Add Existing .fractal…', click: () => a.addExistingList() },
        { label: 'Create New .fractal…', click: () => a.createList() },
        { label: 'Remove .fractal from List…', enabled: model.lists.length > 0, click: () => a.removeList() },
    ];
    const openNotes: MenuItemConstructorOptions[] = model.openNotes.map((n) => ({
        label: n.label,
        type: 'checkbox' as const,
        checked: n.shown,
        click: () => a.showOpenNote(n.panelId),
    }));

    const template: MenuItemConstructorOptions[] = [
        ...(isMac
            ? [
                  {
                      label: app.name,
                      submenu: [
                          { role: 'about' as const },
                          { type: 'separator' as const },
                          { label: 'Settings…', accelerator: 'Cmd+,', click: () => a.openSettings() },
                          { type: 'separator' as const },
                          { role: 'services' as const },
                          { type: 'separator' as const },
                          { role: 'hide' as const },
                          { role: 'hideOthers' as const },
                          { role: 'unhide' as const },
                          { type: 'separator' as const },
                          { role: 'quit' as const },
                      ],
                  },
              ]
            : []),
        {
            label: 'File',
            submenu: [
                // no Cmd+N: the outliner uses it (new node)
                { label: 'New Note…', click: () => a.newNote() },
                {
                    label: 'New File',
                    submenu: [
                        { label: 'Markdown…', click: () => a.newFile('md') },
                        { label: 'Outliner…', click: () => a.newFile('out') },
                        { label: 'Canvas…', click: () => a.newFile('canvas') },
                    ],
                },
                { label: 'Open Note Folder…', accelerator: 'CmdOrCtrl+O', click: () => a.openNoteFolder() },
                // a file outside a note, edited on its own (no shortcut: Cmd+O is Open Note Folder…)
                { label: 'Open File…', click: () => a.openFile() },
                { label: 'Add Note Folder to List…', click: () => a.addNoteFolderToList() },
                { label: 'Open Note from S3 / Google Drive…', click: () => a.openNoteFromRemote() },
                { label: 'Sync All Notes', click: () => a.syncAllNotes() },
                { type: 'separator' },
                { label: 'Notes', submenu: notesSubmenu },
                { label: 'Notes Lists (.fractal)', submenu: listsSubmenu },
                { type: 'separator' },
                { label: 'Save', accelerator: 'CmdOrCtrl+S', enabled: model.hasPanel, click: () => a.save() },
                { label: isFile ? 'Reveal File in Finder' : 'Reveal Note in Finder', enabled: model.hasPanel, click: () => a.revealNote() },
                { type: 'separator' },
                ...(isMac ? [] : [{ label: 'Settings…', accelerator: 'Ctrl+,', click: () => a.openSettings() }, { type: 'separator' as const }]),
                { label: model.hasPanel ? (isFile ? 'Close File' : 'Close Note') : 'Close Window', accelerator: 'CmdOrCtrl+W', click: () => a.closeNote() },
                { label: 'Close Window', accelerator: 'Shift+CmdOrCtrl+W', enabled: model.hasWindow, click: () => a.closeWindow() },
            ],
        },
        { role: 'editMenu' },
        {
            label: 'View',
            submenu: [
                { label: 'Toggle Sidebar', accelerator: 'Alt+CmdOrCtrl+B', enabled: model.hasWindow, click: () => a.toggleSidebar() },
                { label: 'Toggle Side Panel', accelerator: 'CmdOrCtrl+\\', enabled: model.hasPanel, click: () => a.toggleSidePanel() },
                // D7: the extension's keys for the editor the window shows (package.json keybindings — keybindings.ts)
                ...editorKeys.map((k) => ({ label: k.label, accelerator: k.accelerator, click: () => k.run() })),
                { type: 'separator' },
                { label: isFile ? 'Reload File' : 'Reload Note', accelerator: 'CmdOrCtrl+R', enabled: model.hasPanel, click: () => a.reloadNote() },
                { label: 'Toggle Developer Tools', accelerator: isMac ? 'Alt+Cmd+I' : 'Ctrl+Shift+I', enabled: model.hasWindow, click: () => a.toggleDevTools() },
                { type: 'separator' },
                { role: 'resetZoom' },
                { role: 'zoomIn' },
                { role: 'zoomOut' },
                { type: 'separator' },
                { role: 'togglefullscreen' },
            ],
        },
        {
            label: 'Window',
            role: 'window',
            submenu: [
                { role: 'minimize' },
                { role: 'zoom' },
                ...(openNotes.length > 0 ? [{ type: 'separator' as const }, ...openNotes] : []),
                ...(isMac ? [{ type: 'separator' as const }, { role: 'front' as const }] : []),
            ],
        },
        {
            role: 'help',
            submenu: [
                { label: 'Open Settings File', click: () => a.openSettingsFile() },
                { label: 'Open Logs Folder', click: () => a.openLogs() },
            ],
        },
    ];
    return Menu.buildFromTemplate(template);
}
