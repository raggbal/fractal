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

/**
 * ext がメインペインで開く文書（.out — 省略も・md・canvas）か。ツリーの添付（'file' — files/ の実体）・リンクしたフォルダ（'folder'）・
 * 知らない種類は文書ではない（note を開いたとき・開いているファイルを消したときに最初に開くものを選ぶ所 — findFirstFileId — は
 * これで選ぶ。添付を .out として読むと「outliner データが壊れています」になる — 2026-12-12 ユーザー報告: 目次の先頭の html の添付）
 */
export function isMainPaneDocExt(ext: unknown): boolean {
    return ext === undefined || ext === null || ext === 'out' || ext === 'md' || ext === 'canvas';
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

/**
 * spec 20261207-1323-cleanup-reference-safety D4（CEN-02）: 開いたときに読めなかった outline.note（同期の書きかけ・競合の印など）を、
 * NotesFileManager.loadStructure が空の構造で作り直す前に残す名前（note の直下の `outline.note.unreadable-<時刻>`）。
 * これがある間、Clean Unused Files・MCP の後始末はその note で何も消さない（台帳から消えた md 項目・添付を「未使用」にしない）。
 * 中身を確かめて outline.note に戻すか、このファイルを消すと元に戻る
 */
export const UNREADABLE_LEDGER_PREFIX = 'outline.note.unreadable-';

/** 名前が残した読めない台帳か */
export function isUnreadableLedgerCopy(name: string): boolean {
    return typeof name === 'string' && name.startsWith(UNREADABLE_LEDGER_PREFIX);
}

/**
 * 同じ（CEN-02 / CU-01 の続き）: 開いたときに outline.note が空（同期・別のウィンドウの書きかけを読んだ — 中身は残せない）か無かった
 * のに、note 直下の md や files/ の添付があった note を、loadStructure が .out・canvas だけの台帳で作り直したときに残す印
 * （`outline.note.rebuilt-<時刻>`。中身は作り直したときの md・添付の名前の一覧）。md 項目・ツリーの添付が台帳から外れたかもしれないので、
 * これがある間も Clean Unused Files・MCP の後始末はその note で何も消さない。確かめてこのファイルを消すと元に戻る
 */
export const REBUILT_LEDGER_PREFIX = 'outline.note.rebuilt-';

/** 名前が作り直した台帳の印か */
export function isRebuiltLedgerMarker(name: string): boolean {
    return typeof name === 'string' && name.startsWith(REBUILT_LEDGER_PREFIX);
}

/**
 * canvas のパスか（拡張子だけ。台帳の検査は NotesFileManager.isRegisteredCanvasPath）。spec 20261216-0102-mcp-remaining-parity D1: 前は
 * notes-message-handler にあった（re-export で前の import 先も保つ）— folder-view-ops（リンクしたフォルダの取り込み）と画面が同じ関数を使う
 */
export function isCanvasFilePath(filePath: unknown): boolean {
    return typeof filePath === 'string' && /\.canvas$/i.test(filePath);
}
