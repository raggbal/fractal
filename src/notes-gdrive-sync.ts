/**
 * notes-gdrive-sync.ts — Google Drive 同期の入口（spec 20261214-0000-gdrive-sync / ADR-0020 — S3 の入口 notes-s3-sync.ts と同じ形）
 *
 * 同期の仕組み（同期・Remote Delete & Upload・Local Delete & Download の手順・同期の基準・画面の文の組み立て・自動同期）は S3 と共通の
 * sync-operations / sync-engine / sync-notices / sync-auto（写さない — L-20261027-mcp-mirror-drift）。ここは Drive の相手（gdrive-sync-remote.ts）を
 * ログインした Drive の口で作ってそれを呼ぶのと、Drive だけのもの（Drive の文の鍵・Drive の失敗の文・provider が使う Drive の同期先）。
 * Drive の文の鍵: 相手の名前が入る文（比べている・消せなかった・書き換わり続けた・消す前の確かめ・自動同期の知らせ）は Drive の文、
 * ほかは S3 と同じ文（相手の名前が入らない — 鍵の名前は前からの s3* のまま）。vscode 非依存。
 */
import { GDriveSyncRemote, GDriveFolderMissingError, GDRIVE_LOCATION_PREFIX } from './gdrive-sync-remote';
import { DriveApiError, DriveNetworkError, type DriveApi } from './gdrive-api';
import { GoogleAuthExpiredError } from './gdrive-oauth';
import { defaultSyncBaseRoot, isSyncBaseEstablished } from './sync-base';
import {
    syncNoteWithRemote,
    remoteDeleteAndUploadNote,
    localDeleteAndDownloadNote,
    updateRemoteLedger,
    type NoteSyncTarget,
} from './sync-operations';
import { syncErrorText, type SyncTexts, type Translate } from './sync-notices';

/** Google Drive の画面の文の鍵 */
export const GDRIVE_SYNC_TEXTS: SyncTexts = {
    remoteName: 'Google Drive',
    comparing: 'gdriveSyncComparing',
    progressUpload: 's3SyncProgressUpload',
    progressDownload: 's3SyncProgressDownload',
    progressMerge: 's3SyncProgressMerge',
    progressDelete: 's3SyncProgressDelete',
    summary: 's3SyncSummary',
    keptBothFiles: 's3SyncKeptBothFiles',
    deletedFiles: 's3SyncDeletedFiles',
    deleteFailed: 'gdriveSyncDeleteFailed',
    deletesDeclined: 's3SyncDeletesDeclined',
    unsafeSkipped: 's3SyncUnsafeSkipped',
    caseSkipped: 's3SyncCaseSkipped',
    unreadableSkipped: 's3SyncUnreadableSkipped',
    busySkipped: 's3SyncBusySkipped',
    noBase: 's3SyncNoBase',
    retryExhausted: 'gdriveSyncRetryExhausted',
    busy: 's3SyncBusy',
    localUnreadable: 's3SyncLocalUnreadable',
    conflictLabel: 's3SyncConflictLabel',
    confirmDeletes: 'gdriveSyncConfirmDeletes',
    confirmDeletesDetail: 'gdriveSyncConfirmDeletesDetail',
    confirmDelete: 's3SyncConfirmDelete',
    confirmRestore: 's3SyncConfirmRestore',
    waitingForAutoSync: 's3SyncWaitingForAutoSync',
    autoNotice: 'gdriveAutoSyncNotice',
    autoDeletesHeld: 'gdriveAutoSyncDeletesHeld',
    autoFailed: 'gdriveAutoSyncFailed',
    autoNeedsFirstSync: 'gdriveAutoSyncNeedsFirstSync',
    autoWatchFailed: 'gdriveAutoSyncWatchFailed',
};

/** ログインしていない（Drive の操作の前に止める — 画面は「Google でログイン」） */
export class GDriveNotSignedInError extends Error {
    constructor() {
        super('Not signed in to Google Drive');
        this.name = 'GDriveNotSignedInError';
    }
}

/** この版で Google Drive 同期が使えない（クライアントが入っていない・設定にも無い） */
export class GDriveUnavailableError extends Error {
    constructor() {
        super('Google Drive sync is not available in this build');
        this.name = 'GDriveUnavailableError';
    }
}

/** その note・Drive のフォルダの同期の基準が一度最後まで同期したものか（読むだけ — 自動同期はこれが無いと走らない） */
export function gdriveSyncBaseEstablished(notePath: string, folderId: string, root: string = defaultSyncBaseRoot()): boolean {
    return !!folderId && isSyncBaseEstablished(root, notePath, GDRIVE_LOCATION_PREFIX + folderId, '');
}

function fill(template: string, vars: Record<string, string>): string {
    let s = template;
    for (const [k, v] of Object.entries(vars)) { s = s.split(`{${k}}`).join(v); }
    return s;
}

/** 同期を止めたわけの文（共通のわけは sync-notices。Drive のわけ — ログイン・フォルダ・上限・つながらない — はここ） */
export function gdriveErrorText(err: unknown, t: Translate): string {
    const common = syncErrorText(err, t, GDRIVE_SYNC_TEXTS);
    if (common) { return common; }
    if (err instanceof GDriveUnavailableError) { return t('gdriveNotAvailable'); }
    if (err instanceof GDriveNotSignedInError) { return t('gdriveNeedsSignIn'); }
    if (err instanceof GoogleAuthExpiredError) { return t('gdriveSignInExpired'); }
    // ゴミ箱の中（戻せる）と見えない（消された・ほかのアカウント・ほかのクライアント — drive.file はクライアントごと）で文を分ける（2026-12-14 のレビュー）
    if (err instanceof GDriveFolderMissingError) { return t(err.trashed ? 'gdriveFolderTrashed' : 'gdriveFolderMissing'); }
    if (err instanceof DriveApiError && err.rateLimited) { return t('gdriveRateLimited'); }
    const offline = err instanceof DriveNetworkError
        || /ENOTFOUND|ECONNREFUSED|ECONNRESET|ETIMEDOUT|EAI_AGAIN|fetch failed/i.test(err instanceof Error ? err.message : String(err));
    if (offline) { return t('gdriveOffline'); }
    return fill(t('gdriveError'), { reason: err instanceof Error ? err.message : String(err) });
}

export interface GDriveNoteSyncTargetOptions {
    /** note の Drive のフォルダ（outline.note の googleDriveFolder.id） */
    folderId: string;
    /** note のフォルダ */
    localPath: string;
    t: Translate;
    /** ログインした Drive の口（ログインしていなければ GDriveNotSignedInError・使えない版は GDriveUnavailableError を投げる） */
    api(): Promise<DriveApi>;
    /** この版で使えるか（使えなければ画面の文 — クライアントが無い） */
    problem(): string | null;
}

/** Google Drive の同期先（provider の手動の同期・背景の同期の道が使う — sync-operations の NoteSyncTarget） */
export function gdriveNoteSyncTarget(o: GDriveNoteSyncTargetOptions): NoteSyncTarget {
    // 相手は 1 つの操作ごとに作る（一覧で見たファイルの id をその間だけ覚える）
    const remote = async () => new GDriveSyncRemote({ api: await o.api(), folderId: o.folderId });
    return {
        texts: GDRIVE_SYNC_TEXTS,
        established: () => gdriveSyncBaseEstablished(o.localPath, o.folderId),
        problem: () => o.problem(),
        sync: async (onProgress, deps) => syncNoteWithRemote(await remote(), o.localPath, onProgress, deps),
        remoteDeleteAndUpload: async (onProgress, deps) => remoteDeleteAndUploadNote(await remote(), o.localPath, onProgress, deps),
        localDeleteAndDownload: async (onProgress, deps) => localDeleteAndDownloadNote(await remote(), o.localPath, onProgress, deps),
        updateLedger: async (update) => updateRemoteLedger(await remote(), update),
        errorText: (err) => gdriveErrorText(err, o.t),
    };
}
