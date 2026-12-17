/**
 * File > New File > Markdown / Outliner / Canvas (spec 20261217-1248-desktop-standalone-files D4 — the user confirmed):
 * the save panel asks where and the name first (its own check asks before replacing a file that is there); cancelled =
 * nothing is made. The content is the extension's — fractal.newOutliner / fractal.newCanvas, VS Code's own new-file
 * commands given the place (src/shared/standalone-new-file.ts); a new md is empty. Then it opens like a file from Finder
 * (open-request.ts: on its own — or in its note, when it was saved into one).
 * No Electron import: the shell passes the save panel (unit-tested with the real bundle on the shim).
 */

export type NewFileKind = 'md' | 'out' | 'canvas';

/** The save panel of each kind. */
export const NEW_FILE_KINDS: Readonly<Record<NewFileKind, { title: string; name: string; filter: { name: string; extensions: string[] }; command?: string }>> = {
    md: { title: 'New Markdown File', name: 'Untitled.md', filter: { name: 'Markdown', extensions: ['md'] } },
    out: { title: 'New Outliner File', name: 'Untitled.out', filter: { name: 'Outliner', extensions: ['out'] }, command: 'fractal.newOutliner' },
    canvas: { title: 'New Canvas', name: 'Untitled.canvas', filter: { name: 'Canvas', extensions: ['canvas'] }, command: 'fractal.newCanvas' },
};

export interface NewFileDeps {
    /** the save panel (undefined = cancelled) */
    pickPath(kind: NewFileKind): Promise<string | undefined>;
    /** a new empty md */
    writeEmpty(file: string): Promise<void>;
    /** the extension's command with the file: Uri it makes the file at (and opens) */
    runCommand(id: string, file: string): Promise<unknown>;
    /** opens a file like Finder's "Open With" (open-request.ts) */
    open(file: string): Promise<unknown>;
}

/** The name the save panel gave, with the extension of its kind (the macOS panel adds it; elsewhere it may not). */
export function withKindExtension(file: string, kind: NewFileKind): string {
    if (kind === 'md' && /\.(md|markdown)$/i.test(file)) {
        return file;
    }
    return file.toLowerCase().endsWith(`.${kind}`) ? file : `${file}.${kind}`;
}

/** Makes and opens a new file; resolves with its path, or undefined when the save panel was cancelled. */
export async function createFileOnItsOwn(kind: NewFileKind, d: NewFileDeps): Promise<string | undefined> {
    const picked = await d.pickPath(kind);
    if (!picked) {
        return undefined;
    }
    const file = withKindExtension(picked, kind);
    const command = NEW_FILE_KINDS[kind].command;
    if (command) {
        await d.runCommand(command, file);
    } else {
        await d.writeEmpty(file);
        await d.open(file);
    }
    return file;
}
