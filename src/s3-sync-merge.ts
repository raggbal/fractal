/**
 * s3-sync-merge.ts — 同期で両方が変えたファイルを 3 つで混ぜる（入口）
 *
 * 中身は S3 と Google Drive で共通の sync-merge.ts（spec 20261214-0000-gdrive-sync D5 / ADR-0020 — 前はここにあった。混ぜ方は 1 か所 —
 * L-20261027-mcp-mirror-drift）。今までの import が同じ名前で同じものを使えるように、そのまま出す。
 */
export {
    type MergeKind,
    MAX_MERGE_BYTES,
    mergeKindOf,
    type MergedContent,
    mergeFileContents,
    mergeCanvasText,
} from './sync-merge';
