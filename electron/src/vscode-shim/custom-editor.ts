/**
 * Files opened on their own in the desktop app (spec 20261217-1248-desktop-standalone-files): a .md / .out / .canvas
 * outside a note is edited by the extension's own custom editor (window.registerCustomEditorProvider), shown in a
 * window like a note — the same provider code VS Code runs for a custom editor tab (ADR-0013, canvas spec
 * 20261201-1713 D3).
 *
 * - viewTypeFor(fsPath): the custom editor package.json contributes for the file (contributes.customEditors[].selector[]
 *   .filenamePattern, matched against the file name — or the whole path when the pattern has a '/'), among the
 *   registered ones. `only` limits the choice (the shell routes the three text editors only; the file viewers stay with
 *   the OS).
 * - openEditor(uri, viewType): one editor per document and viewType (the extension registers every provider with
 *   supportsMultipleEditorsPerDocument: false): an open one is revealed — its window shows it and comes forward (D6).
 *   Otherwise VS Code's CustomEditorService order: the document (openTextDocument; CustomReadonlyEditorProvider:
 *   openCustomDocument) → a WebviewPanel with the registration's webviewOptions and the file name as its title →
 *   resolveCustomTextEditor(document, panel, token) (resolveCustomEditor for readonly providers). A resolve that throws
 *   disposes the panel.
 * - Saving (D2): VS Code's files.autoSave "afterDelay" (1 s after the last change). A failed auto save is told once per
 *   run of failures (reportSaveFailure) and the document stays dirty (the sidebar's ●). The shell saves through the
 *   panel's CustomEditorHandle on File > Save and before a close (saveWhenSettled: once the provider's own pending edits
 *   have landed — the md editor applies an edit 100 ms after the page sends it); when that cannot write, the shell
 *   asks (Save Again / Save As… / Close Without Saving — D2). "Close without saving" drops the edits once the editor is
 *   gone (the document is reverted to the file — documents stay open for the whole session).
 * - Another app's change (D8, L-20261027-stale-model-overwrites-external): the editors watch their file and merge an
 *   outside change into the document 3-way themselves (then save). Until they have, a save here would write the old
 *   buffer over that change, so the auto save waits (retries) while the file on disk is not the one the buffer last
 *   read / wrote, and a settled save waits a little for the merge — then fails with the reason (the close asks;
 *   overwrite writes anyway).
 * Nothing here imports 'electron'.
 */
import * as path from 'path';
import { CancellationTokenSource, Disposable, EventEmitter } from './events';
import { globToRegExp } from './file-watcher';
import { Uri, isUri } from './uri';
import { ViewColumn } from './types';
import { ShimWebviewPanel, type PanelServices } from './webview';
import type { CustomEditorHandle, SaveResult, ShimLogger } from './adapters';
import type { ShimTextDocument, TextDocumentRegistry } from './text-document';

/** package.json contributes.customEditors[] (only what the shim reads). */
export interface CustomEditorContribution {
    viewType: string;
    displayName?: string;
    patterns: string[];
    priority?: string;
}

export interface CustomEditorRegistration {
    provider: unknown;
    options: unknown;
}

export interface CustomEditorServices {
    log: ShimLogger;
    documents: TextDocumentRegistry;
    panelServices: PanelServices;
    registrations: ReadonlyMap<string, CustomEditorRegistration>;
    contributions: readonly CustomEditorContribution[];
    /** files.autoSave "afterDelay" (VS Code's default delay is 1000 ms). 0 = no auto save. */
    autoSaveDelayMs?: number;
    /** An auto save could not write the file (told once per run of failures; the edits stay in the editor). */
    reportSaveFailure?(fsPath: string, reason: string): void;
}

/** How long the document must stay unchanged before a settled save writes it (> the md editor's 100 ms edit debounce). */
const SETTLE_QUIET_MS = 300;
/** A settled save writes after this long even if the document keeps changing. */
const SETTLE_MAX_MS = 3000;
/** The file changed on disk and the editor has not merged it yet: how long a settled save waits for that merge. */
const MERGE_WAIT_MS = 3000;
/** ...and how often an auto save looks again (the editors' watchers poll every second). */
const MERGE_RETRY_MS = 500;
/** An auto save gives up waiting for the merge after this many looks (the edits stay; the next change tries again). */
const MERGE_RETRIES = 20;

const MERGE_PENDING_REASON = 'another app changed the file on disk and its change is not merged into this editor yet';

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** package.json contributes.customEditors → the selectors the shim matches (empty when package.json is unreadable). */
export function readCustomEditorContributions(pkg: unknown): CustomEditorContribution[] {
    const list = (pkg as { contributes?: { customEditors?: unknown } } | undefined)?.contributes?.customEditors;
    if (!Array.isArray(list)) {
        return [];
    }
    const out: CustomEditorContribution[] = [];
    for (const entry of list) {
        const e = (entry ?? {}) as { viewType?: unknown; displayName?: unknown; selector?: unknown; priority?: unknown };
        if (typeof e.viewType !== 'string' || !e.viewType) {
            continue;
        }
        const patterns = (Array.isArray(e.selector) ? e.selector : [])
            .map((s) => (s as { filenamePattern?: unknown })?.filenamePattern)
            .filter((p): p is string => typeof p === 'string' && p.length > 0);
        out.push({
            viewType: e.viewType,
            displayName: typeof e.displayName === 'string' ? e.displayName : undefined,
            patterns,
            priority: typeof e.priority === 'string' ? e.priority : undefined,
        });
    }
    return out;
}

/** VS Code's filenamePattern: a pattern without '/' matches the file name, one with '/' the whole (posix) path. Case-insensitive like macOS. */
export function matchesFilenamePattern(fsPath: string, pattern: string): boolean {
    const target = pattern.includes('/') ? fsPath.split(path.sep).join('/') : path.basename(fsPath);
    const re = globToRegExp(pattern.includes('/') && !pattern.startsWith('/') && !pattern.startsWith('**') ? `**/${pattern}` : pattern);
    return new RegExp(re.source, 'i').test(target);
}

interface OpenEditor {
    key: string;
    viewType: string;
    uri: Uri;
    panel: ShimWebviewPanel;
    /** undefined for readonly (custom document) editors */
    document: ShimTextDocument | undefined;
    lastChangeAt: number;
    autoSaveTimer: NodeJS.Timeout | null;
    /** looks of the auto save at a file whose outside change is not merged yet */
    mergeWaits: number;
    /** the dirty state last reported (onDidChangeEditors) */
    dirty: boolean;
    /** a run of failed auto saves (told once) */
    failing: boolean;
    /** close without saving: the edits are dropped once the panel is gone */
    discard: boolean;
}

/** One open editor, as the shell sees it. */
export interface OpenEditorInfo {
    viewType: string;
    uri: Uri;
    panel: ShimWebviewPanel;
    document: ShimTextDocument | undefined;
    dirty: boolean;
}

export class CustomEditorService {
    private readonly open = new Map<string, OpenEditor>();
    private readonly opening = new Map<string, Promise<ShimWebviewPanel | undefined>>();
    private readonly subscriptions: Disposable[] = [];
    readonly onDidOpenEditor = new EventEmitter<ShimWebviewPanel>();
    /** An editor opened or closed, or its document became dirty / clean (the shell redraws its sidebar). */
    readonly onDidChangeEditors = new EventEmitter<void>();

    constructor(private readonly s: CustomEditorServices) {
        this.subscriptions.push(
            s.documents.onDidChange.event((e) => {
                for (const ed of this.open.values()) {
                    if (ed.document && ed.document === e.document) {
                        ed.lastChangeAt = Date.now();
                        this.scheduleAutoSave(ed);
                        this.checkDirty(ed);
                    }
                }
            }),
            s.documents.onDidSave.event((doc) => {
                for (const ed of this.open.values()) {
                    if (ed.document === doc) {
                        if (!doc.isDirty) {
                            ed.failing = false;
                        }
                        this.checkDirty(ed);
                    }
                }
            })
        );
    }

    /** The contributed + registered custom editor for a file (the first whose pattern matches), among `only` when given. */
    viewTypeFor(fsPath: string, only?: readonly string[]): string | undefined {
        for (const c of this.s.contributions) {
            if (only && !only.includes(c.viewType)) {
                continue;
            }
            if (!this.s.registrations.has(c.viewType)) {
                continue;
            }
            if (c.patterns.some((p) => matchesFilenamePattern(fsPath, p))) {
                return c.viewType;
            }
        }
        return undefined;
    }

    isRegistered(viewType: string): boolean {
        return this.s.registrations.has(viewType);
    }

    /** The open editors (panels not disposed). */
    editors(): OpenEditorInfo[] {
        return Array.from(this.open.values()).map(({ viewType, uri, panel, document }) => ({ viewType, uri, panel, document, dirty: !!document?.isDirty }));
    }

    /**
     * Opens (or reveals) `uri` with the custom editor `viewType` (default: viewTypeFor). Resolves with its panel, or
     * undefined when no custom editor takes the file / the file cannot be read (logged).
     */
    openEditor(target: Uri | string, viewType?: string, options?: { preserveFocus?: boolean }): Promise<ShimWebviewPanel | undefined> {
        const uri = isUri(target) ? target : Uri.file(String(target));
        const vt = viewType ?? (uri.scheme === 'file' ? this.viewTypeFor(uri.fsPath) : undefined);
        if (!vt) {
            this.s.log.warn(`[vscode-shim] no custom editor for ${uri.toString()}`);
            return Promise.resolve(undefined);
        }
        const key = `${vt}|${uri.toString()}`;
        const existing = this.open.get(key);
        if (existing && !existing.panel.isDisposed) {
            existing.panel.reveal(undefined, !!options?.preserveFocus);
            return Promise.resolve(existing.panel);
        }
        const pending = this.opening.get(key);
        if (pending) {
            return pending;
        }
        const p = this.doOpen(key, uri, vt, options).catch((err) => {
            this.s.log.error(`[vscode-shim] opening ${uri.toString()} with ${vt} failed:`, err);
            return undefined;
        });
        this.opening.set(key, p);
        const clear = () => this.opening.delete(key);
        p.then(clear, clear);
        return p;
    }

    private async doOpen(key: string, uri: Uri, viewType: string, options?: { preserveFocus?: boolean }): Promise<ShimWebviewPanel | undefined> {
        const reg = this.s.registrations.get(viewType);
        if (!reg) {
            this.s.log.warn(`[vscode-shim] custom editor '${viewType}' is not registered`);
            return undefined;
        }
        const provider = reg.provider as {
            resolveCustomTextEditor?: (doc: unknown, panel: unknown, token: unknown) => unknown;
            openCustomDocument?: (uri: Uri, ctx: unknown, token: unknown) => unknown;
            resolveCustomEditor?: (doc: unknown, panel: unknown, token: unknown) => unknown;
        };
        const regOptions = (reg.options ?? {}) as { webviewOptions?: { retainContextWhenHidden?: boolean; enableFindWidget?: boolean } };
        const isText = typeof provider.resolveCustomTextEditor === 'function';
        const cts = new CancellationTokenSource();
        let document: ShimTextDocument | undefined;
        let customDocument: unknown;
        if (isText) {
            document = await this.s.documents.openTextDocument(uri);
        } else if (typeof provider.openCustomDocument === 'function' && typeof provider.resolveCustomEditor === 'function') {
            customDocument = await provider.openCustomDocument(uri, { backupId: undefined, untitledDocumentData: undefined }, cts.token);
        } else {
            this.s.log.warn(`[vscode-shim] custom editor '${viewType}' has no resolve method`);
            return undefined;
        }
        const entry: OpenEditor = {
            key,
            viewType,
            uri,
            panel: undefined as unknown as ShimWebviewPanel,
            document,
            lastChangeAt: 0,
            autoSaveTimer: null,
            mergeWaits: 0,
            dirty: !!document?.isDirty,
            failing: false,
            discard: false,
        };
        const handle: CustomEditorHandle = {
            viewType,
            fsPath: uri.fsPath,
            isDirty: () => !!document?.isDirty,
            saveWhenSettled: (o) => this.saveWhenSettled(entry, o),
            textForSave: () => (document && !document.isClosed ? document._bytesText() : undefined),
            discardOnClose: () => {
                entry.discard = true;
                this.clearAutoSave(entry);
            },
        };
        const panel = new ShimWebviewPanel(
            viewType,
            path.basename(uri.fsPath),
            { viewColumn: ViewColumn.Active, preserveFocus: !!options?.preserveFocus },
            { retainContextWhenHidden: !!regOptions.webviewOptions?.retainContextWhenHidden, enableFindWidget: regOptions.webviewOptions?.enableFindWidget },
            this.s.panelServices,
            { customEditor: handle }
        );
        entry.panel = panel;
        this.open.set(key, entry);
        panel.onDidDispose(() => {
            if (this.open.get(key) === entry) {
                this.open.delete(key);
            }
            this.clearAutoSave(entry);
            const doc = entry.document;
            if (doc && !doc.isClosed) {
                // the provider's pending edit (md: 100 ms after the page's last message) still lands after this
                void (entry.discard ? this.revertWhenSettled(entry) : this.saveWhenSettled(entry).then((r) => {
                    if (!r.ok) {
                        this.s.log.warn(`[vscode-shim] ${doc.fileName} could not be saved after its editor closed: ${r.reason}`);
                    }
                }));
            }
            const dispose = (customDocument as { dispose?: () => unknown } | undefined)?.dispose;
            if (typeof dispose === 'function') {
                try {
                    dispose.call(customDocument);
                } catch (err) {
                    this.s.log.warn('[vscode-shim] disposing a custom document failed:', err);
                }
            }
            cts.dispose();
            this.onDidChangeEditors.fire(undefined);
        });
        try {
            if (isText) {
                await provider.resolveCustomTextEditor!(document, panel, cts.token);
            } else {
                await provider.resolveCustomEditor!(customDocument, panel, cts.token);
            }
        } catch (err) {
            this.s.log.error(`[vscode-shim] ${viewType}.resolveCustomTextEditor(${uri.fsPath}) threw:`, err);
            if (!panel.isDisposed) {
                panel.dispose();
            }
            return undefined;
        }
        this.onDidOpenEditor.fire(panel);
        this.onDidChangeEditors.fire(undefined);
        return panel;
    }

    private checkDirty(ed: OpenEditor): void {
        const dirty = !!ed.document?.isDirty;
        if (dirty !== ed.dirty) {
            ed.dirty = dirty;
            this.onDidChangeEditors.fire(undefined);
        }
    }

    private clearAutoSave(ed: OpenEditor): void {
        if (ed.autoSaveTimer) {
            clearTimeout(ed.autoSaveTimer);
            ed.autoSaveTimer = null;
        }
    }

    private scheduleAutoSave(ed: OpenEditor, delayMs?: number): void {
        const delay = delayMs ?? this.s.autoSaveDelayMs ?? 1000;
        if ((this.s.autoSaveDelayMs ?? 1000) <= 0 || !ed.document || ed.discard || ed.panel?.isDisposed) {
            return;
        }
        if (delayMs === undefined) {
            ed.mergeWaits = 0; // a new edit: a new round of looks
        }
        this.clearAutoSave(ed);
        ed.autoSaveTimer = setTimeout(() => {
            ed.autoSaveTimer = null;
            void this.autoSave(ed);
        }, delay);
    }

    private async autoSave(ed: OpenEditor): Promise<void> {
        const doc = ed.document;
        if (!doc || doc.isClosed || !doc.isDirty || ed.discard || ed.panel.isDisposed) {
            return;
        }
        if (await doc._diskChangedSinceSync()) {
            // D8: the editor's watcher merges the outside change into the document (and saves it) — writing the old buffer
            // now would replace that change
            if (++ed.mergeWaits <= MERGE_RETRIES) {
                this.scheduleAutoSave(ed, MERGE_RETRY_MS);
            } else {
                this.noteFailure(ed, MERGE_PENDING_REASON);
            }
            return;
        }
        ed.mergeWaits = 0;
        const r = await doc._saveQuietly();
        if (r.ok) {
            ed.failing = false;
        } else {
            this.noteFailure(ed, r.error ?? 'unknown error');
        }
        this.checkDirty(ed);
    }

    private noteFailure(ed: OpenEditor, reason: string): void {
        if (ed.failing) {
            return;
        }
        ed.failing = true;
        try {
            this.s.reportSaveFailure?.(ed.uri.fsPath, reason);
        } catch (err) {
            this.s.log.warn('[vscode-shim] reporting a save failure failed:', err);
        }
    }

    /** Resolves once the document has not changed for SETTLE_QUIET_MS (counted from this call too), at most SETTLE_MAX_MS. */
    private async settle(ed: OpenEditor): Promise<void> {
        const start = Date.now();
        const deadline = start + SETTLE_MAX_MS;
        while (Date.now() < deadline && Date.now() - Math.max(start, ed.lastChangeAt) < SETTLE_QUIET_MS) {
            await sleep(50);
        }
    }

    /**
     * Waits until the provider's pending edits have landed, then saves the document when dirty. While the file on disk
     * has an outside change the editor has not merged yet, waits for that merge (MERGE_WAIT_MS) and then fails with the
     * reason — unless `overwrite`. A discarded editor reports ok without writing.
     */
    private async saveWhenSettled(ed: OpenEditor, options?: { overwrite?: boolean }): Promise<SaveResult> {
        const doc = ed.document;
        if (!doc || ed.discard) {
            return { ok: true };
        }
        await this.settle(ed);
        if (!doc.isDirty || doc.isClosed) {
            return { ok: true };
        }
        if (!options?.overwrite && (await doc._diskChangedSinceSync())) {
            const deadline = Date.now() + MERGE_WAIT_MS;
            while (Date.now() < deadline && (await doc._diskChangedSinceSync())) {
                await sleep(100);
            }
            await this.settle(ed);
            if (!doc.isDirty || doc.isClosed) {
                return { ok: true };
            }
            if (await doc._diskChangedSinceSync()) {
                return { ok: false, reason: MERGE_PENDING_REASON };
            }
        }
        const r = await doc._saveQuietly();
        this.checkDirty(ed);
        return r.ok ? { ok: true } : { ok: false, reason: r.error ?? 'unknown error' };
    }

    /** Close without saving: once the provider's pending edits have landed, the document goes back to the file. */
    private async revertWhenSettled(ed: OpenEditor): Promise<void> {
        const doc = ed.document;
        if (!doc || doc.isClosed) {
            return;
        }
        await this.settle(ed);
        await this.s.documents.revert(doc);
    }

    dispose(): void {
        for (const s of this.subscriptions.splice(0)) {
            s.dispose();
        }
        for (const ed of this.open.values()) {
            this.clearAutoSave(ed);
        }
        this.onDidOpenEditor.dispose();
        this.onDidChangeEditors.dispose();
    }
}
