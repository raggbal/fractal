/**
 * s3-per-file-sync.ts — note のフォルダと S3 の prefix を、前回の同期の中身（同期の基準）で混ぜる同期（S3 の入口）
 *
 * spec 20261207-1238-s3-sync-merge / ADR-0017・spec 20261211-1506-s3-auto-sync / ADR-0019。同期のエンジン（3-way・基準・削除の止め方・
 * 競合の写し・名前の確かめ・手元のファイルの扱い）は S3 と Google Drive で共通の sync-engine.ts（spec 20261214-0000-gdrive-sync D5 /
 * ADR-0020 — 前はここにあった）。S3 の決まり（ETag・If-Match / If-None-Match・.fractal-trash/・バージョニング・HeadObject の SSE）は
 * s3-sync-remote.ts。ここは S3 のバケット・prefix・認証から S3 の相手を作ってエンジンを呼ぶのと、今までの import（unit・自動同期）の
 * ためにエンジンのものを同じ名前で出す。
 */
import type { S3Client } from '@aws-sdk/client-s3';
import type { AwsCredentials } from './outliner-s3-sync-utils';
import { createS3 } from './shared/s3-sdk-client';
import { S3SyncRemote } from './s3-sync-remote';
import { syncFolderWithRemote, type SyncDirectoryProgress, type SyncDirectoryResult, type SyncFolderOptions } from './sync-engine';

/** S3 の同期のゴミ箱の key（S3 だけの決まり — s3-sync-remote） */
export { syncTrashKey } from './s3-sync-remote';

export {
    MAX_CONDITIONAL_RETRIES,
    SYNC_TRASH_DIR,
    isSyncExcluded,
    type SyncDirectoryProgress,
    type SyncDirectoryResult,
    SyncRetryExhaustedError,
    LocalFolderUnreadableError,
    conflictCopyRelPath,
    isCanonicalRelPath,
    probeCaseInsensitive,
    localNameIdentity,
    collidingLocalNames,
    getLocalFileInfo,
    walkLocalDir,
} from './sync-engine';

export interface SyncEngineOptions extends SyncFolderOptions {
    /** S3 の client（unit は偽の S3 を注入する。無ければ createS3(creds)） */
    s3?: S3Client;
}

/**
 * S3 prefix 配下と local folder を、同期の基準で混ぜて双方向に同期する（ファイルの判定は sync-engine の冒頭のコメント）
 */
export async function syncDirectoryBidirectional(
    bucket: string,
    s3Prefix: string,
    localFolderPath: string,
    creds: AwsCredentials,
    onProgress?: (p: SyncDirectoryProgress) => void,
    opts: SyncEngineOptions = {},
): Promise<SyncDirectoryResult> {
    const s3 = opts.s3 || createS3(creds);
    return syncFolderWithRemote(new S3SyncRemote({ s3, creds, bucket, prefix: s3Prefix, now: opts.now }), localFolderPath, onProgress, opts);
}
