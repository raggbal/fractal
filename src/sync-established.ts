/**
 * sync-established.ts — その note と同期先の組の同期の基準が、この PC で一度最後まで同期したもの（established）か（読むだけ）
 *
 * spec 20261211-1506-s3-auto-sync（2026-12-11 のレビュー）/ ADR-0019: 自動同期はこれが無いと走らない（最初の同期はボタン — 基準の無い
 * 同期は newer-wins で写す）。基準は「note と同期先の組」ごと（sync-base — note のパス・バケット・prefix の sha256）なので、同期先を
 * 変えた・新しい同期先を書いた note は、この PC でその同期先と一度手で同期するまで自動では同期しない。
 * spec 20261216-0102-mcp-remaining-parity D4: 前は notes-s3-sync.ts / notes-gdrive-sync.ts にあった（S3 の SDK・Google の口を import する
 * — MCP の bundle に入れない）。画面（自動同期の established）と MCP の fractal_notes / fractal_list_notes が同じ関数を使う
 * （前の import 先は re-export で保つ）。vscode 非依存。
 */
import { parseBucketPath } from './outliner-s3-sync-utils';
import { defaultSyncBaseRoot, isSyncBaseEstablished } from './sync-base';
import { GDRIVE_LOCATION_PREFIX } from './gdrive-sync-remote';
import { parseGDriveLocation } from './note-sync-location';

/**
 * その note・S3 の場所の同期の基準が、一度最後まで同期したもの（established）か。読むだけ（lock を取らない）。spec 20261211-1506-s3-auto-sync
 * （2026-12-11 のレビュー）: 自動同期はこれが無いと走らない（最初の同期はボタン — 基準が無い同期は newer-wins で写す）
 */
export function s3SyncBaseEstablished(notePath: string, bucketPath: string, root: string = defaultSyncBaseRoot()): boolean {
    const { bucket, prefix } = parseBucketPath(bucketPath);
    return !!bucket && isSyncBaseEstablished(root, notePath, bucket, prefix);
}

/** その note・Drive のフォルダの同期の基準が一度最後まで同期したものか（読むだけ — 自動同期はこれが無いと走らない） */
export function gdriveSyncBaseEstablished(notePath: string, folderId: string, root: string = defaultSyncBaseRoot()): boolean {
    return !!folderId && isSyncBaseEstablished(root, notePath, GDRIVE_LOCATION_PREFIX + folderId, '');
}

/**
 * 同期先の文字列（note-sync-location の syncLocationString — Drive = `gdrive:<フォルダの id>`・S3 = バケットのパス）での established
 * （画面の自動同期の同期先の選び方 — notesEditorProvider.syncTargetFor — と同じ: parseGDriveLocation で Drive の id が取れれば Drive・ほかは S3）
 */
export function syncLocationEstablished(notePath: string, location: string, root: string = defaultSyncBaseRoot()): boolean {
    const folderId = parseGDriveLocation(location);
    return folderId ? gdriveSyncBaseEstablished(notePath, folderId, root) : s3SyncBaseEstablished(notePath, location, root);
}
