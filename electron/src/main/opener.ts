/**
 * vscode.open / vscode.openWith (spec D6): what Notes can show opens in Notes, the rest with the OS.
 * - a note folder (has outline.note), or its outline.note → that note
 * - <note>/<id>.out / <note>/<id>.md / <note>/<id>.canvas that is an item of that note's outline.note → the item inside
 *   its note (an In-App link through the extension's own fractal.navigateInAppLink when the note is in
 *   the active notes list; otherwise the note is just opened)
 * - viewType 'default' (= "open as text"), anything else local → the OS default app
 * - http / https / mailto → the OS browser / mail client; other schemes are refused
 * Read-only: outline.note is only parsed here.
 */
import * as fs from 'fs';
import * as path from 'path';
import type { OpenerAdapter, ShellAdapter, ShimLogger } from '../vscode-shim/adapters';

export interface OpenerDeps {
    shell: ShellAdapter;
    log: ShimLogger;
    executeCommand(id: string, ...args: unknown[]): Promise<unknown>;
    /** Note folders of the active notes list (the In-App link resolver only knows registered notes). */
    registeredNotes(): Promise<string[]>;
}

function isDir(p: string): boolean {
    try {
        return fs.statSync(p).isDirectory();
    } catch {
        return false;
    }
}

function readItems(noteDir: string): Record<string, { ext?: string; type?: string }> | undefined {
    try {
        const s = JSON.parse(fs.readFileSync(path.join(noteDir, 'outline.note'), 'utf8')) as { items?: unknown };
        return s && typeof s.items === 'object' && s.items ? (s.items as Record<string, { ext?: string; type?: string }>) : undefined;
    } catch {
        return undefined;
    }
}

function noteLink(folderName: string, kind: 'out' | 'md' | 'canvas', id: string): string {
    const f = encodeURIComponent(folderName);
    if (kind === 'md') {
        return `fractal://note/${f}/md/${encodeURIComponent(id)}`;
    }
    if (kind === 'canvas') {
        // spec 20261201-1713-canvas D4
        return `fractal://note/${f}/canvas/${encodeURIComponent(id)}`;
    }
    return `fractal://note/${f}/${encodeURIComponent(id)}`;
}

/** Is `ext` (outline.note item.ext) the kind of a <id>.<out|md|canvas> file? (.out items may omit ext) */
function itemMatchesKind(ext: string | undefined, kind: 'out' | 'md' | 'canvas'): boolean {
    if (kind === 'out') {
        return !ext || ext === 'out';
    }
    return ext === kind;
}

/**
 * <note>/<id>.out|md|canvas that is an item of that note's outline.note → the note folder and the item's In-App link.
 * Shared by vscode.open (below) and the OS "open file" (desktop-shell openRequested).
 */
export function noteItemForFile(p: string): { noteDir: string; link: string } | undefined {
    const dir = path.dirname(p);
    const m = /^(.+)\.(out|md|canvas)$/i.exec(path.basename(p));
    if (!m) {
        return undefined;
    }
    const item = readItems(dir)?.[m[1]];
    const kind = m[2].toLowerCase() as 'out' | 'md' | 'canvas';
    if (!item || !itemMatchesKind(item.ext, kind)) {
        return undefined;
    }
    return { noteDir: dir, link: noteLink(path.basename(dir), kind, m[1]) };
}

export function createOpener(d: OpenerDeps): OpenerAdapter {
    const openInNote = async (noteDir: string, link?: string) => {
        const registered = (await d.registeredNotes()).map((p) => path.resolve(p));
        if (link && registered.includes(path.resolve(noteDir))) {
            await d.executeCommand('fractal.navigateInAppLink', link);
        } else {
            await d.executeCommand('fractal.openNotesFolder', noteDir);
        }
    };

    return {
        open: async ({ command, uri, viewType }) => {
            if (uri.scheme === 'file') {
                const p = uri.fsPath;
                if (viewType !== 'default') {
                    if (isDir(p) && fs.existsSync(path.join(p, 'outline.note'))) {
                        await d.executeCommand('fractal.openNotesFolder', p);
                        return;
                    }
                    const dir = path.dirname(p);
                    const base = path.basename(p);
                    if (base === 'outline.note') {
                        await d.executeCommand('fractal.openNotesFolder', dir);
                        return;
                    }
                    const hit = noteItemForFile(p);
                    if (hit) {
                        await openInNote(hit.noteDir, hit.link);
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
