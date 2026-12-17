/**
 * Where a path the user asks the desktop app to open goes (spec 20261217-1248-desktop-standalone-files). Every way in
 * — File > Open File…, Finder's "Open With" / a drop on the dock icon (app 'open-file'), a path on the command line, a
 * second launch, vscode.open of a link (opener.ts) — classifies it here, so they all behave the same (AC-1):
 * - a folder → a note folder (one that is not a note yet becomes one — the shell asks first)
 * - outline.note → its note
 * - a .md / .out / .canvas directly in a note folder (a folder with outline.note) that the note knows — one of its items
 *   (outline.note), or the page md of a node of one of its outlines → that note, then the file in it (D5: the note's links
 *   and images work there; it is not listed as a file of its own)
 * - any other .md / .markdown / .out / .canvas → on its own, with the extension's custom editor (D1)
 * - anything else → 'other' (the OS app for vscode.open; nothing for the OS — Fractal is the app it asked)
 * Read-only (outline.note and the outlines are only parsed). No Electron import: unit-tested headless.
 */
import * as fs from 'fs';
import * as path from 'path';

export type OpenTarget =
    | { kind: 'note'; dir: string }
    | { kind: 'noteFile'; noteDir: string; link: string; file: string }
    | { kind: 'file'; file: string }
    | { kind: 'other'; path: string };

/** The files the desktop app opens on its own (the three text editors — the file viewers stay with the OS). */
export const STANDALONE_FILE_RE = /\.(md|markdown|out|canvas)$/i;

/** A note's outlines read to find the node of a page md (a note has tens, not thousands). */
const MAX_OUTLINES = 500;
/** An outline larger than this is not read for it (the page then opens on its own). */
const MAX_OUTLINE_BYTES = 20 * 1024 * 1024;

type NoteItems = Record<string, { ext?: string; type?: string }>;

function statOf(p: string): fs.Stats | undefined {
    try {
        return fs.statSync(p);
    } catch {
        return undefined;
    }
}

function readItems(noteDir: string): NoteItems | undefined {
    try {
        const s = JSON.parse(fs.readFileSync(path.join(noteDir, 'outline.note'), 'utf8')) as { items?: unknown };
        return s && typeof s.items === 'object' && s.items ? (s.items as NoteItems) : undefined;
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

/** src/shared/inapp-link-utils.js buildPageLink */
function pageLink(folderName: string, outFileId: string, pageId: string): string {
    return `fractal://note/${encodeURIComponent(folderName)}/${encodeURIComponent(outFileId)}/page/${encodeURIComponent(pageId)}`;
}

/** Is `ext` (outline.note item.ext) the kind of a <id>.<out|md|canvas> file? (.out items may omit ext) */
function itemMatchesKind(item: { ext?: string; type?: string }, kind: 'out' | 'md' | 'canvas'): boolean {
    if (item.type === 'folder') {
        return false;
    }
    if (kind === 'out') {
        return !item.ext || item.ext === 'out';
    }
    return item.ext === kind;
}

/** The outline (item id) of the note with a node whose page is <pageId>.md, if any. */
function outlineWithPage(noteDir: string, items: NoteItems, pageId: string): string | undefined {
    let read = 0;
    for (const [id, item] of Object.entries(items)) {
        if (!item || typeof item !== 'object' || !itemMatchesKind(item, 'out')) {
            continue;
        }
        if (++read > MAX_OUTLINES) {
            break;
        }
        const file = path.join(noteDir, `${id}.out`);
        const st = statOf(file);
        if (!st || !st.isFile() || st.size > MAX_OUTLINE_BYTES) {
            continue;
        }
        try {
            const nodes = (JSON.parse(fs.readFileSync(file, 'utf8')) as { nodes?: unknown }).nodes;
            if (nodes && typeof nodes === 'object' && Object.values(nodes as Record<string, unknown>).some((n) => !!n && (n as { pageId?: unknown }).pageId === pageId)) {
                return id;
            }
        } catch {
            /* an outline that does not parse: not this one */
        }
    }
    return undefined;
}

/**
 * <note>/<id>.out|md|canvas that its note knows → the note folder and the In-App link that shows it (D5): an item of
 * outline.note (out / md / canvas link), or the page md of a node (page link). Shared by vscode.open (opener.ts) and the
 * OS paths (the shell).
 */
export function noteItemForFile(p: string): { noteDir: string; link: string } | undefined {
    const dir = path.dirname(p);
    const m = /^(.+)\.(out|md|canvas)$/i.exec(path.basename(p));
    if (!m) {
        return undefined;
    }
    const items = readItems(dir);
    if (!items) {
        return undefined;
    }
    const id = m[1];
    const kind = m[2].toLowerCase() as 'out' | 'md' | 'canvas';
    const item = Object.prototype.hasOwnProperty.call(items, id) ? items[id] : undefined;
    if (item && typeof item === 'object' && itemMatchesKind(item, kind)) {
        return { noteDir: dir, link: noteLink(path.basename(dir), kind, id) };
    }
    if (kind === 'md') {
        const outId = outlineWithPage(dir, items, id);
        if (outId) {
            return { noteDir: dir, link: pageLink(path.basename(dir), outId, id) };
        }
    }
    return undefined;
}

/** Where one path goes (see the header). */
export function classifyOpenPath(p: string): OpenTarget {
    const abs = path.resolve(p);
    const st = statOf(abs);
    if (st?.isDirectory()) {
        return { kind: 'note', dir: abs };
    }
    if (path.basename(abs) === 'outline.note' && st?.isFile()) {
        return { kind: 'note', dir: path.dirname(abs) };
    }
    if (!st?.isFile()) {
        return { kind: 'other', path: abs };
    }
    const hit = noteItemForFile(abs);
    if (hit) {
        return { kind: 'noteFile', noteDir: hit.noteDir, link: hit.link, file: abs };
    }
    if (STANDALONE_FILE_RE.test(abs)) {
        return { kind: 'file', file: abs };
    }
    return { kind: 'other', path: abs };
}

export interface OpenPathsDeps {
    /** a note folder (the shell asks before making a folder a note) */
    openNote(dir: string): Promise<void>;
    /** D5: that note, then the file in it (fractal.navigateInAppLink(link, noteDir)) */
    openNoteFile(noteDir: string, link: string): Promise<void>;
    /** D1 / D6: on its own, in the window the user works in (an open one comes forward); false when it could not */
    openFile(file: string): Promise<boolean>;
    log?: { info(...a: unknown[]): void };
}

/** Opens each path where it goes, in the order given (the last one is the one shown). Returns how many opened. */
export async function openPaths(paths: readonly string[], d: OpenPathsDeps): Promise<{ opened: number; other: string[] }> {
    let opened = 0;
    const other: string[] = [];
    for (const p of paths) {
        const t = classifyOpenPath(p);
        switch (t.kind) {
            case 'note':
                await d.openNote(t.dir);
                opened++;
                break;
            case 'noteFile':
                await d.openNoteFile(t.noteDir, t.link);
                opened++;
                break;
            case 'file':
                if (await d.openFile(t.file)) {
                    opened++;
                }
                break;
            default:
                other.push(t.path);
                d.log?.info(`[open] not a note or a file Fractal opens: ${t.path}`);
                break;
        }
    }
    return { opened, other };
}
