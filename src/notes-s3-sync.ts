/**
 * notes-s3-sync.ts — S3 同期の入口 (@aws-sdk/client-s3 v3)
 *
 * VSCode固有（src/ 配置）。I/O 層は s3-sdk-client ラッパに委譲し、進捗をコールバックで返す。認証情報は client 生成時に渡す。
 *
 * 同期の仕組み（同期・Remote Delete & Upload・Local Delete & Download の手順・同期の基準・画面の文の組み立て）は S3 と Google Drive で共通の
 * sync-operations.ts / sync-engine.ts / sync-notices.ts（spec 20261214-0000-gdrive-sync D5 / ADR-0020 — 前はここにあった）。ここは S3 の設定
 * （バケットのパス・AWS の認証）から S3 の相手（s3-sync-remote.ts）を作ってそれを呼ぶのと、S3 だけのもの（同期のゴミ箱の数・空にする・
 * s3:// の URI・S3 の文・provider が使う S3 の同期先 s3NoteSyncTarget）。
 *
 * 同期（s3Sync）は前回の同期の中身（同期の基準 — sync-base）で混ぜる（spec 20261207-1238-s3-sync-merge / ADR-0017）。
 * 自動同期（sync-auto.ts — spec 20261211-1506 / ADR-0019）も同じ s3Sync を呼ぶ（写さない。違うのは deps の background・skip・onLocalWrite と
 * 確かめ方だけ）。
 * Remote Delete & Upload / Local Delete & Download は、消す前に基準を空にし（途中で落ちても、次の同期は基準なし — 写すだけで何も
 * 消さない）、その結果で基準を作り直す（次の同期で無駄な転送・消し違いをしない）。
 * どの操作も、同じ note の同期がほかで動いていれば何もせずに止まる（基準の lock — SyncBaseBusyError）。
 */
import type { S3Client } from '@aws-sdk/client-s3';
import { parseBucketPath } from './outliner-s3-sync-utils';
import { SYNC_TRASH_DIR, type SyncDirectoryResult } from './sync-engine';
import { createS3, listObjectsWithEtag, deleteAllUnderPrefix, listCommonPrefixes, prefixHasObjects } from './shared/s3-sdk-client';
import { defaultSyncBaseRoot, isSyncBaseEstablished } from './sync-base';
import { S3SyncRemote } from './s3-sync-remote';
import { fractalS3Prefix, usableNoteName } from './note-sync-layout';
import {
    syncNoteWithRemote,
    remoteDeleteAndUploadNote,
    localDeleteAndDownloadNote,
    updateRemoteLedger,
    type SyncProgress,
    type SyncDeps,
    type LocalDeleteAndDownloadResult,
    type NoteSyncTarget,
} from './sync-operations';
import {
    syncProgressText,
    syncSkippedText,
    syncSummaryText,
    autoSyncNoticeText,
    autoSyncFailedText,
    autoSyncHeldText,
    autoSyncNeedsFirstSyncText,
    autoSyncWatchFailedText,
    syncErrorText,
    type AutoSyncNoticeParts,
    type SyncTexts,
    type Translate,
} from './sync-notices';
import { awsCredentialSource, type AwsSettings } from './shared/aws-settings';

export { getAwsEnv } from './outliner-s3-sync-utils';

/** S3 の画面の文の鍵（今までの文 — 鍵は前のまま。組み立ては相手に共通の sync-notices。前は sync-notices の中 — S3 の決まりなのでここへ） */
export const S3_SYNC_TEXTS: SyncTexts = {
    remoteName: 'S3',
    comparing: 's3SyncComparing',
    progressUpload: 's3SyncProgressUpload',
    progressDownload: 's3SyncProgressDownload',
    progressMerge: 's3SyncProgressMerge',
    progressDelete: 's3SyncProgressDelete',
    summary: 's3SyncSummary',
    keptBothFiles: 's3SyncKeptBothFiles',
    deletedFiles: 's3SyncDeletedFiles',
    deleteFailed: 's3SyncDeleteFailed',
    deletesDeclined: 's3SyncDeletesDeclined',
    unsafeSkipped: 's3SyncUnsafeSkipped',
    caseSkipped: 's3SyncCaseSkipped',
    unreadableSkipped: 's3SyncUnreadableSkipped',
    busySkipped: 's3SyncBusySkipped',
    noBase: 's3SyncNoBase',
    retryExhausted: 's3SyncRetryExhausted',
    busy: 's3SyncBusy',
    localUnreadable: 's3SyncLocalUnreadable',
    conflictLabel: 's3SyncConflictLabel',
    confirmDeletes: 's3SyncConfirmDeletes',
    confirmDeletesDetail: 's3SyncConfirmDeletesDetail',
    confirmDelete: 's3SyncConfirmDelete',
    confirmRestore: 's3SyncConfirmRestore',
    waitingForAutoSync: 's3SyncWaitingForAutoSync',
    autoNotice: 's3AutoSyncNotice',
    autoDeletesHeld: 's3AutoSyncDeletesHeld',
    autoFailed: 's3AutoSyncFailed',
    autoNeedsFirstSync: 's3AutoSyncNeedsFirstSync',
    autoWatchFailed: 's3AutoSyncWatchFailed',
};
export type { LocalDeleteAndDownloadResult } from './sync-operations';

/** 進捗（同期の相手に共通の SyncProgress と同じもの） */
export type S3SyncProgress = SyncProgress;

/** 認証・リージョンは設定 fractal.aws*（キーが空なら AWS CLI と同じ認証。aws-settings.ts） */
export interface S3SyncConfig extends AwsSettings {
    bucketPath: string;   // "my-bucket/notes-backup"
    localPath: string;    // ノートフォルダの絶対パス
}

/**
 * AWS credentials のサブセット（bucketPath / localPath を含まない）
 */
export type AwsCredentials = AwsSettings;

/** 同期の差し替え口（unit は偽の S3・一時フォルダの基準を渡す。拡張機能はゴミ箱・i18n・確かめの画面を渡す — 相手に共通の SyncDeps と S3 の client） */
export interface S3SyncDeps extends SyncDeps {
    /** S3 の client（無ければ設定から作る） */
    s3?: S3Client;
}

/** S3 の相手（1 つの操作ごとに作る — バケットのバージョニングの状態をその間だけ覚える）。client は相手の prepare で作る（前と同じ時） */
function s3Remote(config: S3SyncConfig, deps: S3SyncDeps, creds: AwsSettings): S3SyncRemote {
    const { bucket, prefix } = parseBucketPath(config.bucketPath);
    return new S3SyncRemote({ s3: deps.s3, creds, bucket, prefix, now: deps.now });
}

/**
 * その note・S3 の場所の同期の基準が、一度最後まで同期したもの（established）か。読むだけ（lock を取らない）。spec 20261211-1506-s3-auto-sync
 * （2026-12-11 のレビュー）: 自動同期はこれが無いと走らない（最初の同期はボタン — 基準が無い同期は newer-wins で写す）
 */
export function s3SyncBaseEstablished(notePath: string, bucketPath: string, root: string = defaultSyncBaseRoot()): boolean {
    const { bucket, prefix } = parseBucketPath(bucketPath);
    return !!bucket && isSyncBaseEstablished(root, notePath, bucket, prefix);
}

/**
 * spec 20261214-0000-gdrive-sync D7: S3 の置き場所（その Fractal の sync.s3Location）の `Fractal/` の下のノートの名前（S3 の「フォルダ」— `<rootPrefix>Fractal/<名前>/`。名前の順）。
 * 「S3 にあるノートを開く」の一覧・同じ名前のノートの `<名前>-2` を選ぶのに使う
 */
export async function listS3NoteNames(s3: S3Client, loc: { bucket: string; rootPrefix: string }): Promise<string[]> {
    const prefix = fractalS3Prefix(loc);
    const names = (await listCommonPrefixes(s3, loc.bucket, prefix))
        .map((p) => p.slice(prefix.length).replace(/\/$/, ''))
        .filter((n) => usableNoteName(n));
    return Array.from(new Set(names)).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

/** その S3 の同期先（バケットのパス）にもう何かあるか（同期のゴミ箱も数える — 迷ったら聞く: D7） */
export async function s3LocationHasObjects(s3: S3Client, bucketPath: string): Promise<boolean> {
    const { bucket, prefix } = parseBucketPath(bucketPath);
    return !!bucket && prefixHasObjects(s3, bucket, prefix);
}

// ────────────────────────────────────────────────
// 画面の文（S3 の文 — 組み立ては sync-notices で相手に共通。呼ぶ側が t を渡す。拡張機能は src/i18n/messages の t）
// ────────────────────────────────────────────────

/** 進捗の文（s3Sync の 1 ファイル・比べている間）。ほかは英語の message のまま */
export function s3SyncProgressText(p: S3SyncProgress, t: Translate): string {
    return syncProgressText(p, t, S3_SYNC_TEXTS);
}

/** 飛ばしたものの知らせ（note の外を指す・使えない名前 / 大文字小文字だけが違う名前）— 同期と Local Delete & Download で同じ文 */
export function s3SkippedText(r: { unsafeSkipped: string[]; caseSkipped: string[] }, t: Translate): string[] {
    return syncSkippedText(r, t, S3_SYNC_TEXTS);
}

/**
 * 同期のあとに知らせる文（spec D5: 混ぜた N 件・両方残した M 件・消した K 件。両方残したファイル・消したファイル・消せなかったもの・
 * 確かめて消さなかった数・飛ばしたもの・基準が無かったこと）
 */
export function s3SyncSummaryText(r: SyncDirectoryResult, t: Translate): string {
    return syncSummaryText(r, t, S3_SYNC_TEXTS);
}

/** 自動同期の知らせ（spec 20261211-1506-s3-auto-sync D6）の中身 — 呼ぶ側（sync-auto）が前の知らせと同じものを外してから渡す */
export type S3AutoSyncNoticeParts = AutoSyncNoticeParts;

/** 自動同期の知らせの文（両方残した・消せなかった・消さずに止めた）。知らせることが無ければ null */
export function s3AutoSyncNoticeText(p: S3AutoSyncNoticeParts, t: Translate): string | null {
    return autoSyncNoticeText(p, t, S3_SYNC_TEXTS);
}

/** 自動同期ができなかった知らせ（続いている間 1 回だけ — D6。次の変更・次に開いたときにまた試す） */
export function s3AutoSyncFailedText(note: string, reason: string, t: Translate): string {
    return autoSyncFailedText(note, reason, t, S3_SYNC_TEXTS);
}

/** 消さずに止めているもの（D5 — 消すかどうかを決めるまで。自動同期の状態の title） */
export function s3AutoSyncHeldText(held: { goneLocally: number; goneOnS3: number }, t: Translate): string {
    return autoSyncHeldText(held, t, S3_SYNC_TEXTS);
}

/**
 * 自動同期は、その note・場所の同期の基準ができるまで走らない（2026-12-11 のレビュー — 基準が無い同期は newer-wins で、作ったばかりの
 * 骨組みが S3 の中身を上書きする）。最初の同期はボタンで（1 回の知らせと状態の title）
 */
export function s3AutoSyncNeedsFirstSyncText(note: string, t: Translate): string {
    return autoSyncNeedsFirstSyncText(note, t, S3_SYNC_TEXTS);
}

/** 自動同期が note のフォルダを見張れない（1 回の知らせと状態の title。reason は OS の文 — 無ければ空） */
export function s3AutoSyncWatchFailedText(note: string, reason: string, t: Translate): string {
    return autoSyncWatchFailedText(note, reason, t, S3_SYNC_TEXTS);
}

/**
 * 同期を止めたわけ（条件付き書き込みが断られ続けた・ほかのウィンドウで同期中・note のフォルダが読めない）の文。
 * ほかのエラーは null（呼ぶ側が AWS のエラーの文にする）
 */
export function s3SyncErrorText(err: unknown, t: Translate): string | null {
    return syncErrorText(err, t, S3_SYNC_TEXTS);
}

export function s3Uri(config: S3SyncConfig): string {
    // bucketPath を parseBucketPath と同じ正規化に揃える:
    // `s3://` スキームを除去 + 末尾スラッシュ除去。末尾スラッシュは最後に付け直して
    // フォルダ全体の対象を確実にする。
    const bp = config.bucketPath.trim().replace(/^s3:\/\//, '').replace(/\/+$/, '');
    return `s3://${bp}/`;
}

/**
 * Sync (双方向): 同期の基準で混ぜる（片方だけ変えたら写す・両方なら混ぜる・消したものは消す — sync-engine の冒頭）。
 * 基準が無いときは per-file mtime newer-wins で写し、消さない。結果（混ぜた・両方残した・消した件数）を返す
 */
export async function s3Sync(
    config: S3SyncConfig,
    onProgress: (p: S3SyncProgress) => void,
    deps: S3SyncDeps = {},
): Promise<SyncDirectoryResult> {
    const creds = { accessKeyId: config.accessKeyId, secretAccessKey: config.secretAccessKey, region: config.region };
    return syncNoteWithRemote(s3Remote(config, deps, creds), config.localPath, onProgress, deps);
}

/** 同期のゴミ箱（`<prefix>.fractal-trash/` — バージョニングが無いバケットで同期が消したものの写し）の中身の数と大きさ */
export async function s3SyncTrashInfo(config: S3SyncConfig, deps: S3SyncDeps = {}): Promise<{ count: number; bytes: number; uri: string }> {
    const { bucket, prefix } = parseBucketPath(config.bucketPath);
    const s3 = deps.s3 || createS3(config);
    const trashPrefix = prefix + SYNC_TRASH_DIR + '/';
    const objects = await listObjectsWithEtag(s3, bucket, trashPrefix);
    return { count: objects.length, bytes: objects.reduce((n, o) => n + o.size, 0), uri: `s3://${bucket}/${trashPrefix}` };
}

/** 同期のゴミ箱を空にする（spec D4: たまった分はコマンドで空にできる — 自動では呼ばない）。消した数 */
export async function s3EmptySyncTrash(config: S3SyncConfig, deps: S3SyncDeps = {}): Promise<number> {
    const { bucket, prefix } = parseBucketPath(config.bucketPath);
    const s3 = deps.s3 || createS3(config);
    return deleteAllUnderPrefix(s3, bucket, prefix + SYNC_TRASH_DIR + '/');
}

/**
 * Remote Delete & Upload: S3のデータを全削除してからローカルをアップロード（同期のゴミ箱 `.fractal-trash/` は残す — ADR-0017）
 */
export async function s3RemoteDeleteAndUpload(
    config: S3SyncConfig,
    onProgress: (p: S3SyncProgress) => void,
    deps: S3SyncDeps = {},
): Promise<void> {
    return remoteDeleteAndUploadNote(s3Remote(config, deps, config), config.localPath, onProgress, deps);
}

/**
 * Local Delete & Download: ローカルを全削除してからS3をダウンロード（同期のゴミ箱は持ってこない・note の外を指す key・別の書き方の
 * key・手元では同じファイルになる key は飛ばす）
 */
export async function s3LocalDeleteAndDownload(
    config: S3SyncConfig,
    onProgress: (p: S3SyncProgress) => void,
    deps: S3SyncDeps = {},
): Promise<LocalDeleteAndDownloadResult> {
    return localDeleteAndDownloadNote(s3Remote(config, deps, config), config.localPath, onProgress, deps);
}

/**
 * S3 の同期先（provider の手動の同期・背景の同期の道が使う — sync-operations の NoteSyncTarget）。AWS の設定（readAws）は最初に要ったとき
 * （problem か操作）に 1 回だけ読む（前と同じ時 — 背景の同期は基準を確かめてから読む）
 */
export function s3NoteSyncTarget(opts: {
    /** S3 の場所（"my-bucket/notes-backup" — 手動は入力欄のパス・背景は outline.note の s3BucketPath） */
    bucketPath: string;
    /** note のフォルダ */
    localPath: string;
    /** 設定 fractal.aws* を読む */
    readAws: () => AwsSettings;
    t: Translate;
    /** S3 の失敗の文（AWS のエラーの文 — 同期を止めたわけ以外） */
    awsErrorText: (err: unknown) => string;
}): NoteSyncTarget {
    let aws: AwsSettings | null = null;
    const settings = (): AwsSettings => (aws ??= opts.readAws());
    const config = (): S3SyncConfig => ({ ...settings(), bucketPath: opts.bucketPath, localPath: opts.localPath });
    return {
        texts: S3_SYNC_TEXTS,
        established: () => s3SyncBaseEstablished(opts.localPath, opts.bucketPath),
        problem: () => (awsCredentialSource(settings()) === 'invalid' ? opts.t('awsKeysIncomplete') : null),
        sync: (onProgress, deps) => s3Sync(config(), onProgress, deps),
        remoteDeleteAndUpload: (onProgress, deps) => s3RemoteDeleteAndUpload(config(), onProgress, deps),
        localDeleteAndDownload: (onProgress, deps) => s3LocalDeleteAndDownload(config(), onProgress, deps),
        updateLedger: (update) => updateRemoteLedger(s3Remote(config(), {}, config()), update),
        errorText: (err) => s3SyncErrorText(err, opts.t) ?? opts.awsErrorText(err),
    };
}
