/**
 * Preload of the sidebar page (fractal-ui://sidebar/index.html; sandbox + contextIsolation, no Node —
 * spec 20261107-0431-electron-sidebar D4). Exposes window.fractalSidebar to the page, and only:
 *   - the list model (getModel / onModel)
 *   - run the TreeItem.command of an item the page was given (runItem(handle)), a button / welcome
 *     link the page was given (runAction(token)), open an item's / a header's native menu, close a
 *     note's view (closeNote(handle)) — by handle / token only: the main process maps them to what
 *     package.json declares and refuses anything else
 *   - the files opened on their own in this window (Open Files — spec 20261217-1248 D1): show / close / right-click one
 *     by the handle the model gave (main resolves it to a file this window holds)
 *   - the sidebar's own UI state (collapsed, width, which sections are expanded)
 *   - progress cards while the window shows no note (onProgress) and their Cancel (cancelProgress(id) —
 *     only the id of a card main sent)
 * Channel names duplicated from electron/src/main/ipc.ts (a sandboxed preload cannot import it).
 */
import { contextBridge, ipcRenderer } from 'electron';

const CH = {
    getModel: 'fractal-sidebar:get-model',
    model: 'fractal-sidebar:model',
    runItem: 'fractal-sidebar:run-item',
    runAction: 'fractal-sidebar:run-action',
    itemMenu: 'fractal-sidebar:item-menu',
    titleMenu: 'fractal-sidebar:title-menu',
    closeNote: 'fractal-sidebar:close-note',
    showFile: 'fractal-sidebar:show-file',
    closeFile: 'fractal-sidebar:close-file',
    fileMenu: 'fractal-sidebar:file-menu',
    setCollapsed: 'fractal-sidebar:set-collapsed',
    setWidth: 'fractal-sidebar:set-width',
    setSection: 'fractal-sidebar:set-section',
    progress: 'fractal-sidebar:progress',
    progressCancel: 'fractal-sidebar:progress-cancel',
} as const;

let listener: ((model: unknown) => void) | null = null;
ipcRenderer.on(CH.model, (_e, model: unknown) => {
    if (listener) {
        listener(model);
    }
});

// progress cards: the latest message of each card until the page listens (a card can come before the page's script ran)
let progressListener: ((card: unknown) => void) | null = null;
const pendingProgress = new Map<unknown, unknown>();
ipcRenderer.on(CH.progress, (_e, card: unknown) => {
    if (progressListener) {
        progressListener(card);
        return;
    }
    const id = card && typeof card === 'object' ? (card as { id?: unknown }).id : undefined;
    pendingProgress.set(id, card);
});

contextBridge.exposeInMainWorld('fractalSidebar', {
    getModel: (): Promise<unknown> => ipcRenderer.invoke(CH.getModel),
    onModel: (cb: (model: unknown) => void): void => {
        listener = typeof cb === 'function' ? cb : null;
    },
    runItem: (handle: string): void => ipcRenderer.send(CH.runItem, String(handle)),
    runAction: (token: string): void => ipcRenderer.send(CH.runAction, String(token)),
    showItemMenu: (handle: string): void => ipcRenderer.send(CH.itemMenu, String(handle)),
    showTitleMenu: (viewId: string): void => ipcRenderer.send(CH.titleMenu, String(viewId)),
    closeNote: (handle: string): void => ipcRenderer.send(CH.closeNote, String(handle)),
    showFile: (handle: string): void => ipcRenderer.send(CH.showFile, String(handle)),
    closeFile: (handle: string): void => ipcRenderer.send(CH.closeFile, String(handle)),
    showFileMenu: (handle: string): void => ipcRenderer.send(CH.fileMenu, String(handle)),
    setCollapsed: (collapsed: boolean): void => ipcRenderer.send(CH.setCollapsed, collapsed === true),
    setWidth: (width: number, done: boolean): void => ipcRenderer.send(CH.setWidth, Number(width), done === true),
    setSectionExpanded: (viewId: string, expanded: boolean): void => ipcRenderer.send(CH.setSection, String(viewId), expanded === true),
    onProgress: (cb: (card: unknown) => void): void => {
        progressListener = typeof cb === 'function' ? cb : null;
        if (progressListener) {
            const waiting = Array.from(pendingProgress.values());
            pendingProgress.clear();
            for (const card of waiting) {
                progressListener(card);
            }
        }
    },
    cancelProgress: (id: number): void => ipcRenderer.send(CH.progressCancel, Number(id)),
});
