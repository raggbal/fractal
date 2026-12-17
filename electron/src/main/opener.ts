/**
 * vscode.open / vscode.openWith (spec 20261106-1312 D6): what the app can show opens in the app, the rest with the OS.
 * Where a local file goes is open-request.ts (the same as File > Open File… and the OS — spec
 * 20261217-1248-desktop-standalone-files AC-1):
 * - a note folder (has outline.note), or its outline.note → that note
 * - a .out / .md / .canvas of a note (an item of its outline.note, or the page md of a node) → that note, then the file in
 *   it (D5 — fractal.navigateInAppLink(link, noteDir): the note need not be in the active list)
 * - any other .md / .markdown / .out / .canvas → the extension's own custom editor for it, as an editor of its own
 *   (vscode-shim/custom-editor.ts — D1); also vscode.openWith(uri, '<one of those viewTypes>') for such a file
 * - viewType 'default' (= "open as text"), anything else local → the OS default app
 * - http / https / mailto → the OS browser / mail client; other schemes are refused
 * Read-only: outline.note is only parsed here.
 */
import * as fs from 'fs';
import * as path from 'path';
import type { OpenerAdapter, ShellAdapter, ShimLogger } from '../vscode-shim/adapters';
import { classifyOpenPath, noteItemForFile } from './open-request';

export { noteItemForFile };

export interface OpenerDeps {
    shell: ShellAdapter;
    log: ShimLogger;
    executeCommand(id: string, ...args: unknown[]): Promise<unknown>;
    /**
     * The custom editor (viewType) that opens this file on its own, among STANDALONE_EDITOR_VIEW_TYPES — undefined when
     * none takes it (the file then goes to the OS app).
     */
    customEditorFor?(fsPath: string, viewType?: string): string | undefined;
    /** Opens the file on its own with that custom editor (resolves false when it could not). */
    openCustomEditor?(fsPath: string, viewType: string): Promise<boolean>;
}

/** The custom editors the desktop app opens files with (the three text editors; the file viewers stay with the OS). */
export const STANDALONE_EDITOR_VIEW_TYPES: readonly string[] = ['fractal.editor', 'fractal.outliner', 'fractal.canvas'];

/**
 * OpenerDeps.customEditorFor over the shim controller — an explicit viewType (vscode.openWith) counts when it is one of
 * STANDALONE_EDITOR_VIEW_TYPES, else (vscode.open) the contributed editor whose filenamePattern matches.
 * (.md: VS Code's priority "option" — the desktop app has no text editor, so the md editor takes it.)
 */
export function standaloneEditorChooser(controller: {
    customEditorViewTypeFor(fsPath: string, only?: readonly string[]): string | undefined;
    customEditors(): ReadonlyMap<string, unknown>;
}): (fsPath: string, viewType?: string) => string | undefined {
    return (fsPath, viewType) => {
        if (viewType !== undefined) {
            return STANDALONE_EDITOR_VIEW_TYPES.includes(viewType) && controller.customEditors().has(viewType) ? viewType : undefined;
        }
        return controller.customEditorViewTypeFor(fsPath, STANDALONE_EDITOR_VIEW_TYPES);
    };
}

function isDir(p: string): boolean {
    try {
        return fs.statSync(p).isDirectory();
    } catch {
        return false;
    }
}

export function createOpener(d: OpenerDeps): OpenerAdapter {
    return {
        open: async ({ command, uri, viewType }) => {
            if (uri.scheme === 'file') {
                const p = uri.fsPath;
                if (viewType !== 'default') {
                    const t = classifyOpenPath(p);
                    if (t.kind === 'note' && fs.existsSync(path.join(t.dir, 'outline.note'))) {
                        await d.executeCommand('fractal.openNotesFolder', t.dir);
                        return;
                    }
                    if (t.kind === 'noteFile') {
                        // D5: in its note, wherever the note is listed (or not)
                        await d.executeCommand('fractal.navigateInAppLink', t.link, t.noteDir);
                        return;
                    }
                    // outside a note → the custom editor (an explicit viewType must be one of them)
                    const vt = d.customEditorFor?.(p, viewType);
                    if (vt && d.openCustomEditor && !isDir(p) && (await d.openCustomEditor(p, vt))) {
                        return;
                    }
                }
                const err = await d.shell.openPath(p);
                if (err) {
                    d.log.warn(`[opener] ${command}(${p}${viewType ? `, ${viewType}` : ''}) failed: ${err}`);
                }
                return;
            }
            const scheme = uri.scheme.toLowerCase();
            if (scheme === 'http' || scheme === 'https' || scheme === 'mailto') {
                await d.shell.openExternal(encodeURI(uri.toString(true)));
                return;
            }
            d.log.warn(`[opener] ${command}: refusing to open a ${scheme}: URI`);
        },
    };
}
