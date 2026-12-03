/**
 * tree-item-kinds — ツリーの項目（outline.note の items）の種類の正典（spec 20261201-1713-canvas AC-5 前方互換）。
 *
 * NotesFileManager（台帳と disk の同期・一覧・開く）・cleanup-core（Clean Unused Files）・MCP（doctor / notes.ts）が同じ判定を使う
 * （写さない — L-20261027-mcp-mirror-drift。webview の notes-file-panel.js だけは TS を読めないので同じ表を持つ）。
 * vscode にも NotesFileManager にも依存しない（cleanup-core → notes-file-manager の循環 import を作らない）。
 *
 * この版が知らない種類（新しい版の Fractal が足した ext・type）は、実体の場所も使う画像・添付も分からない。
 * 台帳から消さない・ツリーに出さない・開かない・Clean Unused Files はその note の候補を出さない（消さない側に倒す）。
 * 1.4.2 / 1.4.3-rc.6 は知らない ext（'canvas'）を .out とみなし、<id>.out が無いので台帳から消していた — 同じことを次の種類にしない。
 */

/** この版が知っている NoteTreeFile.ext（省略 = .out — 後方互換） */
export const KNOWN_TREE_FILE_EXTS: readonly string[] = ['out', 'md', 'file', 'folder', 'canvas'];

/** ext（NoteTreeFile.ext）がこの版の知っている種類か。省略（undefined / null）は .out */
export function isKnownTreeFileExt(ext: unknown): boolean {
    return ext === undefined || ext === null || (typeof ext === 'string' && KNOWN_TREE_FILE_EXTS.includes(ext));
}

/** outline.note の項目がこの版の知っている種類か（仮想フォルダ / 知っている ext の file） */
export function isKnownTreeItem(item: unknown): boolean {
    if (!item || typeof item !== 'object') { return false; }
    const it = item as { type?: unknown; ext?: unknown };
    if (it.type === 'folder') { return true; }
    return it.type === 'file' && isKnownTreeFileExt(it.ext);
}

export interface UnknownTreeItem {
    id: string;
    type: string;
    ext?: string;
    title?: string;
}

/** outline.note（parse 済み）の items のうち、この版が知らない種類の項目 */
export function listUnknownTreeItems(structure: unknown): UnknownTreeItem[] {
    const out: UnknownTreeItem[] = [];
    const items = structure && typeof structure === 'object' ? (structure as { items?: unknown }).items : null;
    if (!items || typeof items !== 'object') { return out; }
    for (const [id, raw] of Object.entries(items as Record<string, unknown>)) {
        if (!raw || typeof raw !== 'object' || isKnownTreeItem(raw)) { continue; }
        const it = raw as { type?: unknown; ext?: unknown; title?: unknown };
        out.push({
            id,
            type: String(it.type),
            ...(it.ext !== undefined && it.ext !== null ? { ext: String(it.ext) } : {}),
            ...(typeof it.title === 'string' ? { title: it.title } : {}),
        });
    }
    return out;
}
