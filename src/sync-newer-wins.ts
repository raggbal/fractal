/**
 * sync-newer-wins.ts — 同期の基準が無いときの写す向き（per-file mtime newer-wins・tolerance window 付き）
 *
 * S3 と Google Drive で共通（spec 20261214-0000-gdrive-sync D5 — 前は outliner-s3-sync-utils.ts。outliner-s3-sync-utils.ts は同じものを出す）。
 * 同期のエンジン（sync-engine.ts）が、基準の無い（初めての同期・基準を消した）両方にあるファイルで使う（ADR-0017 — 基準が無いときは
 * newer-wins で写し、消さない）。vscode 非依存の pure 関数。
 */

/**
 * ファイルの size + mtime 情報
 */
export interface FileInfo {
    mtime: Date;
    size: number;
}

/**
 * sync 方向の判定ロジック (true newer-wins、tolerance window 付き)
 *
 * @param remoteInfo 相手（S3・Drive）のファイル情報 (なければ null)
 * @param localInfo ローカルのファイル情報 (なければ null)
 * @param toleranceSec mtime 比較の tolerance 秒数 (default 5、upload 完了直後の re-download 抑止用)
 *
 * 判定:
 * - 両方なし → skip
 * - 相手のみ → download
 * - local のみ → upload
 * - 両方あり、|remote.mtime - local.mtime| <= tolerance → skip (upload 直後の wasteful 転送回避)
 * - 両方あり、相手 newer → download
 * - 両方あり、local newer → upload
 */
export function decideSyncDirection(
    remoteInfo: FileInfo | null,
    localInfo: FileInfo | null,
    toleranceSec: number = 5,
): 'upload' | 'download' | 'skip' {
    if (!remoteInfo && !localInfo) return 'skip';
    if (!remoteInfo) return 'upload';
    if (!localInfo) return 'download';

    // size 違いは内容違いを意味するので mtime tolerance を無視して newer-wins
    if (remoteInfo.size !== localInfo.size) {
        const deltaMs = remoteInfo.mtime.getTime() - localInfo.mtime.getTime();
        if (deltaMs >= 0) return 'download';
        return 'upload';
    }

    // 同 size の時のみ mtime tolerance で skip 判定
    const deltaMs = remoteInfo.mtime.getTime() - localInfo.mtime.getTime();
    const deltaSec = Math.abs(deltaMs) / 1000;
    if (deltaSec <= toleranceSec) return 'skip';
    if (deltaMs > 0) return 'download';
    return 'upload';
}
