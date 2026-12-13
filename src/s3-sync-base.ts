/**
 * s3-sync-base.ts — S3 同期の基準の置き場（入口）
 *
 * 中身は S3 と Google Drive で共通の sync-base.ts（spec 20261214-0000-gdrive-sync D5 / ADR-0020 — 前はここにあった）。今までの import
 * （provider・extension・コマンド・unit）が同じ名前で同じものを使えるように、そのまま出す（S3 の基準の場所 = バケットと prefix — 基準の
 * フォルダの名前・base.json の形は変わらない）。S3 だけのもの（outline.note の s3BucketPath を読む readNoteS3BucketPath と、それを既定に
 * する自動の掃除 pruneSyncBases — 前と同じ）はここに置く（共通の sync-base は note の S3 の設定を知らない）。
 */
import * as fs from 'fs';
import * as path from 'path';
import { pruneSyncBases as pruneSyncBasesCore, type PruneOptions, type PrunedBase } from './sync-base';

/**
 * note の outline.note の S3 の設定（s3BucketPath）。はっきり空にした = ''、キーが無い・outline.note が読めない = null
 * （分からない — 消さない。Tools タブの Sync は入力欄のパスで動き、保存は別のボタンなので、キーが無くても同期していることがある）
 */
export function readNoteS3BucketPath(notePath: string): string | null {
    let raw: unknown;
    try {
        raw = JSON.parse(fs.readFileSync(path.join(notePath, 'outline.note'), 'utf8'));
    } catch {
        return null;
    }
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) { return null; }
    const v = (raw as Record<string, unknown>).s3BucketPath;
    return typeof v === 'string' ? v.trim() : null;
}

/**
 * 使われなくなった基準を消す（共通の sync-base の pruneSyncBases — note の S3 の設定の読み方の既定が readNoteS3BucketPath。前と同じ）
 */
export function pruneSyncBases(root: string, opts: PruneOptions = {}): PrunedBase[] {
    return pruneSyncBasesCore(root, { ...opts, readBucketPath: opts.readBucketPath || readNoteS3BucketPath });
}

export {
    SYNC_BASE_VERSION,
    type BaseEntry,
    type BaseManifest,
    defaultSyncBaseRoot,
    noteBaseKey,
    noteBaseDir,
    sha256Hex,
    SyncBaseBusyError,
    isSyncBaseEstablished,
    type OpenSyncBaseOptions,
    SyncBaseSession,
    type SyncBaseInfo,
    listSyncBases,
    deleteSyncBase,
    type PruneOptions,
    type PrunedBase,
} from './sync-base';
