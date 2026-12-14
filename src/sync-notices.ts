/**
 * sync-notices.ts — 同期（S3・Google Drive）の画面の文（i18n — 呼ぶ側が t を渡す。拡張機能は src/i18n/messages の t）
 *
 * spec 20261207-1238-s3-sync-merge D5（同期のあとに知らせる）・spec 20261211-1506-s3-auto-sync D6（自動同期の知らせ・状態）。
 * spec 20261214-0000-gdrive-sync D5 / ADR-0020: 文の組み立て（何を・どの順で・いくつまで並べるか）は相手で共通（写さない）、文そのものは
 * 相手ごとの鍵の組（SyncTexts — 相手の入口が持つ。S3 = notes-s3-sync.ts の S3_SYNC_TEXTS）。前は notes-s3-sync.ts の中にあった（notes-s3-sync.ts は
 * S3 の文の関数を前と同じ名前で出す）。
 */
import type { Messages } from './i18n/messages';
import { SyncRetryExhaustedError, LocalFolderUnreadableError, type SyncDirectoryResult } from './sync-engine';
import { SyncBaseBusyError } from './sync-base';
import type { SyncProgress } from './sync-operations';

export type Translate = (key: keyof Messages) => string;

/** 同期の画面の文の鍵（相手ごとに 1 組 — 中の {…} の名前は S3 の文と同じにする） */
export interface SyncTexts {
    /** 画面の文に入れる相手の名前（製品の名前なので訳さない — 'S3' / 'Google Drive'） */
    remoteName: string;
    /** 比べている間 */
    comparing: keyof Messages;
    /** 1 ファイルの進捗（{processed}/{total}: {file}） */
    progressUpload: keyof Messages;
    progressDownload: keyof Messages;
    progressMerge: keyof Messages;
    progressDelete: keyof Messages;
    /** 同期のあと（{merged}・{keptBoth}・{deleted}・{uploaded}・{downloaded}） */
    summary: keyof Messages;
    keptBothFiles: keyof Messages;
    deletedFiles: keyof Messages;
    deleteFailed: keyof Messages;
    deletesDeclined: keyof Messages;
    unsafeSkipped: keyof Messages;
    caseSkipped: keyof Messages;
    unreadableSkipped: keyof Messages;
    busySkipped: keyof Messages;
    noBase: keyof Messages;
    /** 同期を止めたわけ（syncErrorText） */
    retryExhausted: keyof Messages;
    busy: keyof Messages;
    localUnreadable: keyof Messages;
    /** 競合の写しの名前に入れる語 */
    conflictLabel: keyof Messages;
    /** 消す前の確かめ（手動の同期のダイアログ — {local}・{remote}） */
    confirmDeletes: keyof Messages;
    confirmDeletesDetail: keyof Messages;
    confirmDelete: keyof Messages;
    confirmRestore: keyof Messages;
    /** 手動の同期が自動同期の終わりを待っている */
    waitingForAutoSync: keyof Messages;
    /** 自動同期の知らせ・状態 */
    autoNotice: keyof Messages;
    autoDeletesHeld: keyof Messages;
    autoFailed: keyof Messages;
    autoNeedsFirstSync: keyof Messages;
    autoWatchFailed: keyof Messages;
}

function fill(template: string, vars: Record<string, string | number>): string {
    let s = template;
    for (const [k, v] of Object.entries(vars)) { s = s.split(`{${k}}`).join(String(v)); }
    return s;
}

/** ファイルの名前を並べる（多ければ先頭の数個と残りの数） */
function listFiles(files: string[], max = 5): string {
    const shown = files.slice(0, max).join(', ');
    return files.length > max ? `${shown}, … (+${files.length - max})` : shown;
}

/** Remote Delete & Upload / Local Delete & Download の段の文（{remote} = 相手の名前・{count} = 件数 — 相手で共通の鍵） */
const STEP_KEYS: Record<NonNullable<SyncProgress['step']>, keyof Messages> = {
    listing: 'syncStepListing',
    downloadStart: 'syncStepDownloadStart',
    downloaded: 'syncStepDownloaded',
    deletingLocal: 'syncStepDeletingLocal',
    deletingRemote: 'syncStepDeletingRemote',
    uploadStart: 'syncStepUploadStart',
    uploaded: 'syncStepUploaded',
    rduComplete: 'syncStepRduComplete',
    lddComplete: 'syncStepLddComplete',
};

/** 同期の間の画面（エディタを止める overlay — sync-lock）の見出し・案内・最初の段の文 */
export function syncOverlayTexts(t: Translate, k: SyncTexts): { title: string; hint: string; preparing: string } {
    return { title: fill(t('syncOverlayTitle'), { remote: k.remoteName }), hint: t('syncOverlayHint'), preparing: t('syncOverlayPreparing') };
}

/** 進捗の文（同期の 1 ファイル・比べている間・Remote Delete & Upload / Local Delete & Download の段）。ほかは英語の message のまま */
export function syncProgressText(p: SyncProgress, t: Translate, k: SyncTexts): string {
    if (p.step) {
        return fill(t(STEP_KEYS[p.step]), { remote: k.remoteName, count: p.count ?? 0 });
    }
    if (p.action && p.total !== undefined) {
        const key: keyof Messages = p.action === 'upload' ? k.progressUpload : p.action === 'download' ? k.progressDownload
            : p.action === 'merge' ? k.progressMerge : k.progressDelete;
        return fill(t(key), { processed: p.filesProcessed ?? 0, total: p.total, file: p.currentFile ?? '' });
    }
    if (p.phase === 'syncing') { return t(k.comparing); }
    return p.message;
}

/** 飛ばしたものの知らせ（note の外を指す・使えない名前 / 大文字小文字だけが違う名前）— 同期と Local Delete & Download で同じ文 */
export function syncSkippedText(r: { unsafeSkipped: string[]; caseSkipped: string[] }, t: Translate, k: SyncTexts): string[] {
    const parts: string[] = [];
    if (r.unsafeSkipped.length > 0) { parts.push(fill(t(k.unsafeSkipped), { count: r.unsafeSkipped.length, files: listFiles(r.unsafeSkipped) })); }
    if (r.caseSkipped.length > 0) { parts.push(fill(t(k.caseSkipped), { count: r.caseSkipped.length, files: listFiles(r.caseSkipped) })); }
    return parts;
}

/**
 * 同期のあとに知らせる文（spec D5: 混ぜた N 件・両方残した M 件・消した K 件。両方残したファイル・消したファイル・消せなかったもの・
 * 確かめて消さなかった数・飛ばしたもの・基準が無かったこと）
 */
export function syncSummaryText(r: SyncDirectoryResult, t: Translate, k: SyncTexts): string {
    const parts = [fill(t(k.summary), {
        merged: r.merged, keptBoth: r.keptBoth, deleted: r.deleted, uploaded: r.uploaded, downloaded: r.downloaded,
    })];
    if (r.keptBothFiles.length > 0) { parts.push(fill(t(k.keptBothFiles), { files: listFiles(r.keptBothFiles) })); }
    if (r.deletedFiles.length > 0) { parts.push(fill(t(k.deletedFiles), { files: listFiles(r.deletedFiles) })); }
    if (r.deleteFailed > 0) { parts.push(fill(t(k.deleteFailed), { count: r.deleteFailed, files: listFiles(r.deleteFailedFiles) })); }
    if (r.deletesDeclined > 0) { parts.push(fill(t(k.deletesDeclined), { count: r.deletesDeclined })); }
    parts.push(...syncSkippedText(r, t, k));
    if (r.unreadableSkipped.length > 0) { parts.push(fill(t(k.unreadableSkipped), { count: r.unreadableSkipped.length, files: listFiles(r.unreadableSkipped) })); }
    if (r.busySkipped.length > 0) { parts.push(fill(t(k.busySkipped), { count: r.busySkipped.length, files: listFiles(r.busySkipped) })); }
    if (!r.usedBase) { parts.push(t(k.noBase)); }
    return parts.join(' ');
}

/** 自動同期の知らせ（spec 20261211-1506-s3-auto-sync D6）の中身 — 呼ぶ側（sync-auto）が前の知らせと同じものを外してから渡す */
export interface AutoSyncNoticeParts {
    /** note の名前 */
    note: string;
    /** 両方の内容を残したファイル */
    keptBothFiles: string[];
    /** 消せなかったファイル */
    deleteFailedFiles: string[];
    /** 基準のファイルが片側で全部・outline.note が消えていたので、消さずに止めた（D5）— 消えていた数（goneOnS3 = 相手の側） */
    heldDeletes: { goneLocally: number; goneOnS3: number } | null;
}

/** 自動同期の知らせの文（両方残した・消せなかった・消さずに止めた）。知らせることが無ければ null */
export function autoSyncNoticeText(p: AutoSyncNoticeParts, t: Translate, k: SyncTexts): string | null {
    const parts: string[] = [];
    if (p.keptBothFiles.length > 0) { parts.push(fill(t(k.keptBothFiles), { files: listFiles(p.keptBothFiles) })); }
    if (p.deleteFailedFiles.length > 0) {
        parts.push(fill(t(k.deleteFailed), { count: p.deleteFailedFiles.length, files: listFiles(p.deleteFailedFiles) }));
    }
    if (p.heldDeletes) { parts.push(fill(t(k.autoDeletesHeld), { local: p.heldDeletes.goneLocally, remote: p.heldDeletes.goneOnS3 })); }
    if (parts.length === 0) { return null; }
    return fill(t(k.autoNotice), { note: p.note, details: parts.join(' ') });
}

/** 自動同期ができなかった知らせ（続いている間 1 回だけ — D6。次の変更・次に開いたときにまた試す） */
export function autoSyncFailedText(note: string, reason: string, t: Translate, k: SyncTexts): string {
    return fill(t(k.autoFailed), { note, reason });
}

/** 消さずに止めているもの（D5 — 消すかどうかを決めるまで。自動同期の状態の title） */
export function autoSyncHeldText(held: { goneLocally: number; goneOnS3: number }, t: Translate, k: SyncTexts): string {
    return fill(t(k.autoDeletesHeld), { local: held.goneLocally, remote: held.goneOnS3 });
}

/**
 * 自動同期は、その note・場所の同期の基準ができるまで走らない（2026-12-11 のレビュー — 基準が無い同期は newer-wins で、作ったばかりの
 * 骨組みが相手の中身を上書きする）。最初の同期はボタンで（1 回の知らせと状態の title）
 */
export function autoSyncNeedsFirstSyncText(note: string, t: Translate, k: SyncTexts): string {
    return fill(t(k.autoNeedsFirstSync), { note });
}

/** 自動同期が note のフォルダを見張れない（1 回の知らせと状態の title。reason は OS の文 — 無ければ空） */
export function autoSyncWatchFailedText(note: string, reason: string, t: Translate, k: SyncTexts): string {
    return fill(t(k.autoWatchFailed), { note, reason }).trim();
}

/**
 * 同期を止めたわけ（条件付き書き込みが断られ続けた・ほかのウィンドウで同期中・note のフォルダが読めない）の文。
 * ほかのエラーは null（呼ぶ側が相手のエラーの文にする — S3 は AWS のエラーの文）
 */
export function syncErrorText(err: unknown, t: Translate, k: SyncTexts): string | null {
    if (err instanceof SyncRetryExhaustedError) { return fill(t(k.retryExhausted), { file: err.relPath }); }
    if (err instanceof SyncBaseBusyError) { return t(k.busy); }
    if (err instanceof LocalFolderUnreadableError) { return fill(t(k.localUnreadable), { dir: err.dir }); }
    return null;
}
