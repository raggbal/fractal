/**
 * Closing a file opened on its own when it cannot be saved (spec 20261217-1248-desktop-standalone-files D2 — the user
 * confirmed: what was written is never dropped without asking). Its ×, File > Close File (Cmd+W), closing its window and
 * quitting all come here first: the file is saved; when that fails the user is told why and chooses —
 *   Save Again (writes even over another app's change that is not merged yet — the reason says so) /
 *   Save As… (the text goes to another file; the file itself stays as it is on disk) /
 *   Close Without Saving (the edits are dropped) /
 *   Cancel (nothing closes — the edits stay in the editor).
 * No Electron import: the shell passes the dialogs (unit-tested headless with the real bundle on the shim).
 */
import * as fs from 'fs';
import * as path from 'path';
import type { SaveResult } from '../vscode-shim/adapters';

export type UnsavedChoice = 'retry' | 'saveAs' | 'discard' | 'cancel';

/** The labels of the choices, in the order the dialog shows them (Cancel = Esc). */
export const UNSAVED_CHOICES: ReadonlyArray<{ choice: UnsavedChoice; label: string }> = [
    { choice: 'retry', label: 'Save Again' },
    { choice: 'saveAs', label: 'Save As…' },
    { choice: 'discard', label: 'Close Without Saving' },
    { choice: 'cancel', label: 'Cancel' },
];

/** The dialog's text for a file that could not be saved. */
export function unsavedCloseMessage(fsPath: string, reason: string): { message: string; detail: string } {
    return {
        message: `“${path.basename(fsPath)}” could not be saved.`,
        detail: `${reason}\n\nYour changes are still in the editor. Save them again, save them to another file, or close without saving them.\n${fsPath}`,
    };
}

export interface UnsavedCloseDeps {
    /** the page's pending edits, then the file (overwrite: even over another app's change not merged yet) */
    save(overwrite: boolean): Promise<SaveResult>;
    /** why it failed → what the user chose */
    ask(reason: string): Promise<UnsavedChoice>;
    /** the save panel of Save As…; undefined = cancelled (asks again) */
    pickSaveAsPath(): Promise<string | undefined>;
    /** writes what the editor has to that file */
    writeCopy(dest: string): Promise<SaveResult>;
    /** close without saving: the edits are dropped once the editor is gone */
    discard(): void;
}

/** A round of asking that never ends is not possible: after this many failed tries the file stays open. */
const MAX_ROUNDS = 50;

/**
 * Before a file closes. True = go on closing (it is saved, saved elsewhere, or the user chose to drop the edits);
 * false = keep it open (Cancel).
 */
export async function settleUnsavedBeforeClose(d: UnsavedCloseDeps): Promise<boolean> {
    let r = await d.save(false);
    for (let round = 0; !r.ok && round < MAX_ROUNDS; round++) {
        const choice = await d.ask(r.reason || 'The file could not be written.');
        if (choice === 'retry') {
            r = await d.save(true);
            continue;
        }
        if (choice === 'saveAs') {
            const dest = await d.pickSaveAsPath();
            if (!dest) {
                continue; // the save panel was cancelled: ask again (nothing closes)
            }
            const w = await d.writeCopy(dest);
            if (w.ok) {
                d.discard();
                return true;
            }
            r = { ok: false, reason: w.reason };
            continue;
        }
        if (choice === 'discard') {
            d.discard();
            return true;
        }
        return false;
    }
    return r.ok;
}

/** writeCopy for the shell: the text (with its BOM) to `dest`. */
export async function writeTextCopy(dest: string, text: string | undefined): Promise<SaveResult> {
    if (text === undefined) {
        return { ok: false, reason: 'the editor has no text to write' };
    }
    try {
        await fs.promises.mkdir(path.dirname(dest), { recursive: true });
        await fs.promises.writeFile(dest, text, 'utf8');
        return { ok: true };
    } catch (err) {
        return { ok: false, reason: err instanceof Error ? err.message : String(err) };
    }
}
