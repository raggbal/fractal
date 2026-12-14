/**
 * Where a progress notification (withProgress — ElectronUi.startProgress) is drawn. No Electron import:
 * unit-tested headless (test/unit/electron-sidebar.spec.ts).
 *
 * VS Code shows progress as a notification with a spinner (and Cancel when cancellable). The desktop app
 * draws it as a toast in the note the window the user works in shows (panel-preload.ts). When that window
 * shows no note, the sidebar page spans the whole window (app-window.ts) and draws the same card at the
 * bottom right of the empty view (sidebar-page.ts) — so a long task started from the list (Sync All Notes:
 * spec 20261214-1335-sync-global-defaults D6) still shows how far it is and can be cancelled. With no
 * window on screen the progress is only logged (as before).
 */
import type { ProgressHandle, ProgressRequest, ShimLogger } from '../vscode-shim/adapters';

/** A toast in a note panel (PanelView). */
export interface ToastPanel {
    readonly isShown: boolean;
    showToast(t: {
        severity: 'info' | 'warning' | 'error';
        message: string;
        items: string[];
        timeoutMs: number;
        progress?: boolean;
    }): { id: number; result: Promise<number | undefined> };
    updateToast(id: number, t: { severity: 'info' | 'warning' | 'error'; message: string; items: string[]; timeoutMs: number; progress?: boolean }): void;
    closeToast(id: number): void;
}

/** One progress card of the sidebar page: `cancel` is the label of its Cancel button (none = not cancellable). */
export interface ProgressCard {
    id: number;
    message: string;
    cancel?: string;
}

/** The sidebar page of the window the user works in (SidebarView). */
export interface SidebarProgressSurface {
    /** Shows the card, or updates the one with this id (onCancel: once, when its Cancel is clicked). */
    showProgress(card: ProgressCard, onCancel?: () => void): void;
    closeProgress(id: number): void;
}

/** VS Code's label of the Cancel button of a progress notification (the panel toast uses the same). */
export const PROGRESS_CANCEL_LABEL = 'Cancel';

let nextCardId = 0;

/** The progress text: the title, then "— message" once the task reports one. */
export function progressText(title: string, message?: string): string {
    return message ? `${title} — ${message}` : title;
}

/**
 * Starts a progress notification: a toast in the shown note (panel) when there is one, else a card in
 * the sidebar page of that window (sidebar), else only a log line. `label` turns the request's strings
 * into plain text (labels.ts plainLabel — codicons dropped).
 */
export function startProgressOn(
    o: { panel?: ToastPanel; sidebar?: SidebarProgressSurface; log: ShimLogger; label(s: string): string },
    req: ProgressRequest,
    onCancel: () => void
): ProgressHandle {
    const title = o.label(req.title || 'Working…');
    const panel = o.panel && o.panel.isShown ? o.panel : undefined;
    if (panel) {
        const items = req.cancellable ? [PROGRESS_CANCEL_LABEL] : [];
        const toast = { severity: 'info' as const, message: title, items, timeoutMs: 0, progress: true };
        const { id, result } = panel.showToast(toast);
        let finished = false;
        void result.then((index) => {
            if (!finished && index === 0 && req.cancellable) {
                onCancel();
            }
        });
        return {
            report: (value) => {
                if (!finished && value && typeof value.message === 'string' && value.message) {
                    panel.updateToast(id, { ...toast, message: progressText(title, o.label(value.message)) });
                }
            },
            done: () => {
                finished = true;
                panel.closeToast(id);
            },
        };
    }
    const sidebar = o.sidebar;
    if (sidebar) {
        const id = ++nextCardId;
        let finished = false;
        const cancel = req.cancellable ? PROGRESS_CANCEL_LABEL : undefined;
        const cancelled = () => {
            if (!finished) {
                onCancel();
            }
        };
        sidebar.showProgress({ id, message: title, cancel }, req.cancellable ? cancelled : undefined);
        return {
            report: (value) => {
                if (!finished && value && typeof value.message === 'string' && value.message) {
                    sidebar.showProgress({ id, message: progressText(title, o.label(value.message)), cancel });
                }
            },
            done: () => {
                finished = true;
                sidebar.closeProgress(id);
            },
        };
    }
    o.log.info(`[progress] ${title}`);
    return { report: () => undefined, done: () => undefined };
}
