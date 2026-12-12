/**
 * notes-s3-sync.ts — S3 同期エンジン (@aws-sdk/client-s3 v3)
 *
 * VSCode固有（src/ 配置）。I/O 層は s3-sdk-client ラッパに委譲し、進捗を
 * コールバックで返す。認証情報は client 生成時に渡す。
 *
 * 同期（s3Sync）は前回の同期の中身（同期の基準 — s3-sync-base）で混ぜる（spec 20261207-1238-s3-sync-merge / ADR-0017）。
 * 自動同期（s3-auto-sync.ts — spec 20261211-1506 / ADR-0019）も同じ s3Sync を呼ぶ（写さない。違うのは deps の background・skip・onLocalWrite と
 * 確かめ方だけ）。
 * Remote Delete & Upload / Local Delete & Download は、消す前に基準を空にし（途中で落ちても、次の同期は基準なし — 写すだけで何も
 * 消さない）、その結果で基準を作り直す（次の同期で無駄な転送・消し違いをしない）。
 * どの操作も、同じ note の同期がほかで動いていれば何もせずに止まる（基準の lock — SyncBaseBusyError）。
 */
import * as path from 'path';
import * as fs from 'fs';
import type { S3Client } from '@aws-sdk/client-s3';
import { parseBucketPath } from './outliner-s3-sync-utils';
import {
    syncDirectoryBidirectional,
    SyncDirectoryProgress,
    SyncDirectoryResult,
    SyncEngineOptions,
    walkLocalDir,
    isSyncExcluded,
    isCanonicalRelPath,
    probeCaseInsensitive,
    collidingLocalNames,
    SYNC_TRASH_DIR,
    SyncRetryExhaustedError,
    LocalFolderUnreadableError,
} from './s3-per-file-sync';
import {
    createS3,
    listObjectsWithEtag,
    uploadFileConditional,
    putObjectConditional,
    downloadObjectToFile,
    deleteAllUnderPrefix,
    runWithConcurrency,
} from './shared/s3-sdk-client';
import { safeResolveUnderFolderRoot } from './shared/path-safety';
import { SyncBaseSession, SyncBaseBusyError, defaultSyncBaseRoot, sha256Hex, isSyncBaseEstablished } from './s3-sync-base';
import { mergeKindOf, MAX_MERGE_BYTES } from './s3-sync-merge';
import type { AwsSettings } from './shared/aws-settings';
import type { Messages } from './i18n/messages';

export { getAwsEnv } from './outliner-s3-sync-utils';

/** 全消し再アップ / 全消しダウンロードの転送並列上限。 */
const TRANSFER_CONCURRENCY = 8;

export interface S3SyncProgress {
    phase: 'checking' | 'syncing' | 'uploading' | 'downloading' | 'merging' | 'deleting' | 'complete' | 'error';
    /** 英語の文（ログ・互換）。画面の文は呼ぶ側が下の欄から i18n で作る */
    message: string;
    currentFile?: string;
    filesProcessed?: number;
    /** 同期の 1 ファイル（s3Sync の進捗） */
    action?: SyncDirectoryProgress['action'];
    total?: number;
}

/** 認証・リージョンは設定 fractal.aws*（キーが空なら AWS CLI と同じ認証。aws-settings.ts） */
export interface S3SyncConfig extends AwsSettings {
    bucketPath: string;   // "my-bucket/notes-backup"
    localPath: string;    // ノートフォルダの絶対パス
}

/**
 * AWS credentials のサブセット（bucketPath / localPath を含まない）
 */
export type AwsCredentials = AwsSettings;

/** 同期の差し替え口（unit は偽の S3・一時フォルダの基準を渡す。拡張機能はゴミ箱・i18n・確かめの画面を渡す） */
export interface S3SyncDeps {
    /** S3 の client（無ければ設定から作る） */
    s3?: S3Client;
    /** 同期の基準の置き場（既定 ~/.fractal/sync-base）。null = 基準を使わない（newer-wins・消さない） */
    baseRoot?: string | null;
    /** 手元のファイルを OS のゴミ箱へ（無ければ手元では消さない） */
    trash?: SyncEngineOptions['trash'];
    conflictLabel?: string;
    now?: () => Date;
    confirmDeletes?: SyncEngineOptions['confirmDeletes'];
    /** 自動同期（spec 20261211-1506-s3-auto-sync D4 — s3Sync だけ）: 同期の間に手元が変わったファイルは取り直さずに飛ばす */
    background?: SyncEngineOptions['background'];
    /** 自動同期: 触らない relPath（保存していない文書 — s3Sync だけ） */
    skip?: SyncEngineOptions['skip'];
    /** 同期が手元に書いた・消したファイル（自動同期がそのはね返りを変更として数えない — s3Sync だけ） */
    onLocalWrite?: SyncEngineOptions['onLocalWrite'];
}

function openBase(deps: S3SyncDeps, config: S3SyncConfig, bucket: string, prefix: string): SyncBaseSession | null {
    const root = deps.baseRoot === undefined ? defaultSyncBaseRoot() : deps.baseRoot;
    return root ? SyncBaseSession.open(root, config.localPath, bucket, prefix, { now: deps.now }) : null;
}

/**
 * その note・S3 の場所の同期の基準が、一度最後まで同期したもの（established）か。読むだけ（lock を取らない）。spec 20261211-1506-s3-auto-sync
 * （2026-12-11 のレビュー）: 自動同期はこれが無いと走らない（最初の同期はボタン — 基準が無い同期は newer-wins で写す）
 */
export function s3SyncBaseEstablished(notePath: string, bucketPath: string, root: string = defaultSyncBaseRoot()): boolean {
    const { bucket, prefix } = parseBucketPath(bucketPath);
    return !!bucket && isSyncBaseEstablished(root, notePath, bucket, prefix);
}

// ────────────────────────────────────────────────
// 画面の文（i18n — 呼ぶ側が t を渡す。拡張機能は src/i18n/messages の t）
// ────────────────────────────────────────────────

type Translate = (key: keyof Messages) => string;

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

/** 進捗の文（s3Sync の 1 ファイル・比べている間）。ほかは英語の message のまま */
export function s3SyncProgressText(p: S3SyncProgress, t: Translate): string {
    if (p.action && p.total !== undefined) {
        const key: keyof Messages = p.action === 'upload' ? 's3SyncProgressUpload' : p.action === 'download' ? 's3SyncProgressDownload'
            : p.action === 'merge' ? 's3SyncProgressMerge' : 's3SyncProgressDelete';
        return fill(t(key), { processed: p.filesProcessed ?? 0, total: p.total, file: p.currentFile ?? '' });
    }
    if (p.phase === 'syncing') { return t('s3SyncComparing'); }
    return p.message;
}

/** 飛ばしたものの知らせ（note の外を指す・使えない名前 / 大文字小文字だけが違う名前）— 同期と Local Delete & Download で同じ文 */
export function s3SkippedText(r: { unsafeSkipped: string[]; caseSkipped: string[] }, t: Translate): string[] {
    const parts: string[] = [];
    if (r.unsafeSkipped.length > 0) { parts.push(fill(t('s3SyncUnsafeSkipped'), { count: r.unsafeSkipped.length, files: listFiles(r.unsafeSkipped) })); }
    if (r.caseSkipped.length > 0) { parts.push(fill(t('s3SyncCaseSkipped'), { count: r.caseSkipped.length, files: listFiles(r.caseSkipped) })); }
    return parts;
}

/**
 * 同期のあとに知らせる文（spec D5: 混ぜた N 件・両方残した M 件・消した K 件。両方残したファイル・消したファイル・消せなかったもの・
 * 確かめて消さなかった数・飛ばしたもの・基準が無かったこと）
 */
export function s3SyncSummaryText(r: SyncDirectoryResult, t: Translate): string {
    const parts = [fill(t('s3SyncSummary'), {
        merged: r.merged, keptBoth: r.keptBoth, deleted: r.deleted, uploaded: r.uploaded, downloaded: r.downloaded,
    })];
    if (r.keptBothFiles.length > 0) { parts.push(fill(t('s3SyncKeptBothFiles'), { files: listFiles(r.keptBothFiles) })); }
    if (r.deletedFiles.length > 0) { parts.push(fill(t('s3SyncDeletedFiles'), { files: listFiles(r.deletedFiles) })); }
    if (r.deleteFailed > 0) { parts.push(fill(t('s3SyncDeleteFailed'), { count: r.deleteFailed, files: listFiles(r.deleteFailedFiles) })); }
    if (r.deletesDeclined > 0) { parts.push(fill(t('s3SyncDeletesDeclined'), { count: r.deletesDeclined })); }
    parts.push(...s3SkippedText(r, t));
    if (r.unreadableSkipped.length > 0) { parts.push(fill(t('s3SyncUnreadableSkipped'), { count: r.unreadableSkipped.length, files: listFiles(r.unreadableSkipped) })); }
    if (r.busySkipped.length > 0) { parts.push(fill(t('s3SyncBusySkipped'), { count: r.busySkipped.length, files: listFiles(r.busySkipped) })); }
    if (!r.usedBase) { parts.push(t('s3SyncNoBase')); }
    return parts.join(' ');
}

/** 自動同期の知らせ（spec 20261211-1506-s3-auto-sync D6）の中身 — 呼ぶ側（s3-auto-sync）が前の知らせと同じものを外してから渡す */
export interface S3AutoSyncNoticeParts {
    /** note の名前 */
    note: string;
    /** 両方の内容を残したファイル */
    keptBothFiles: string[];
    /** 消せなかったファイル */
    deleteFailedFiles: string[];
    /** 基準のファイルが片側で全部・outline.note が消えていたので、消さずに止めた（D5）— 消えていた数 */
    heldDeletes: { goneLocally: number; goneOnS3: number } | null;
}

/** 自動同期の知らせの文（両方残した・消せなかった・消さずに止めた）。知らせることが無ければ null */
export function s3AutoSyncNoticeText(p: S3AutoSyncNoticeParts, t: Translate): string | null {
    const parts: string[] = [];
    if (p.keptBothFiles.length > 0) { parts.push(fill(t('s3SyncKeptBothFiles'), { files: listFiles(p.keptBothFiles) })); }
    if (p.deleteFailedFiles.length > 0) {
        parts.push(fill(t('s3SyncDeleteFailed'), { count: p.deleteFailedFiles.length, files: listFiles(p.deleteFailedFiles) }));
    }
    if (p.heldDeletes) { parts.push(fill(t('s3AutoSyncDeletesHeld'), { local: p.heldDeletes.goneLocally, remote: p.heldDeletes.goneOnS3 })); }
    if (parts.length === 0) { return null; }
    return fill(t('s3AutoSyncNotice'), { note: p.note, details: parts.join(' ') });
}

/** 自動同期ができなかった知らせ（続いている間 1 回だけ — D6。次の変更・次に開いたときにまた試す） */
export function s3AutoSyncFailedText(note: string, reason: string, t: Translate): string {
    return fill(t('s3AutoSyncFailed'), { note, reason });
}

/** 消さずに止めているもの（D5 — 消すかどうかを決めるまで。自動同期の状態の title） */
export function s3AutoSyncHeldText(held: { goneLocally: number; goneOnS3: number }, t: Translate): string {
    return fill(t('s3AutoSyncDeletesHeld'), { local: held.goneLocally, remote: held.goneOnS3 });
}

/**
 * 自動同期は、その note・場所の同期の基準ができるまで走らない（2026-12-11 のレビュー — 基準が無い同期は newer-wins で、作ったばかりの
 * 骨組みが S3 の中身を上書きする）。最初の同期はボタンで（1 回の知らせと状態の title）
 */
export function s3AutoSyncNeedsFirstSyncText(note: string, t: Translate): string {
    return fill(t('s3AutoSyncNeedsFirstSync'), { note });
}

/** 自動同期が note のフォルダを見張れない（1 回の知らせと状態の title。reason は OS の文 — 無ければ空） */
export function s3AutoSyncWatchFailedText(note: string, reason: string, t: Translate): string {
    return fill(t('s3AutoSyncWatchFailed'), { note, reason }).trim();
}

/**
 * 同期を止めたわけ（条件付き書き込みが断られ続けた・ほかのウィンドウで同期中・note のフォルダが読めない）の文。
 * ほかのエラーは null（呼ぶ側が AWS のエラーの文にする）
 */
export function s3SyncErrorText(err: unknown, t: Translate): string | null {
    if (err instanceof SyncRetryExhaustedError) { return fill(t('s3SyncRetryExhausted'), { file: err.relPath }); }
    if (err instanceof SyncBaseBusyError) { return t('s3SyncBusy'); }
    if (err instanceof LocalFolderUnreadableError) { return fill(t('s3SyncLocalUnreadable'), { dir: err.dir }); }
    return null;
}

export function s3Uri(config: S3SyncConfig): string {
    // bucketPath を parseBucketPath と同じ正規化に揃える:
    // `s3://` スキームを除去 + 末尾スラッシュ除去。末尾スラッシュは最後に付け直して
    // フォルダ全体の対象を確実にする。
    const bp = config.bucketPath.trim().replace(/^s3:\/\//, '').replace(/\/+$/, '');
    return `s3://${bp}/`;
}

/**
 * Sync (双方向): 同期の基準で混ぜる（片方だけ変えたら写す・両方なら混ぜる・消したものは消す — s3-per-file-sync の冒頭）。
 * 基準が無いときは per-file mtime newer-wins で写し、消さない。結果（混ぜた・両方残した・消した件数）を返す
 */
export async function s3Sync(
    config: S3SyncConfig,
    onProgress: (p: S3SyncProgress) => void,
    deps: S3SyncDeps = {},
): Promise<SyncDirectoryResult> {
    const { bucket, prefix } = parseBucketPath(config.bucketPath);
    const creds = { accessKeyId: config.accessKeyId, secretAccessKey: config.secretAccessKey, region: config.region };

    onProgress({ phase: 'syncing', message: 'Comparing local and S3...' });

    const base = openBase(deps, config, bucket, prefix);
    let result: SyncDirectoryResult;
    try {
        result = await syncDirectoryBidirectional(
            bucket,
            prefix,
            config.localPath,
            creds,
            (p: SyncDirectoryProgress) => {
                const phase: S3SyncProgress['phase'] = p.action === 'upload' ? 'uploading'
                    : p.action === 'download' ? 'downloading' : p.action === 'merge' ? 'merging' : 'deleting';
                const verb = p.action === 'upload' ? 'Uploading' : p.action === 'download' ? 'Downloading' : p.action === 'merge' ? 'Merging' : 'Deleting';
                onProgress({
                    phase,
                    message: `${verb} (${p.processed}/${p.total}): ${p.relPath}`,
                    currentFile: p.relPath,
                    filesProcessed: p.processed,
                    action: p.action,
                    total: p.total,
                });
            },
            {
                s3: deps.s3,
                base,
                trash: deps.trash,
                conflictLabel: deps.conflictLabel,
                now: deps.now,
                confirmDeletes: deps.confirmDeletes,
                background: deps.background,
                skip: deps.skip,
                onLocalWrite: deps.onLocalWrite,
            },
        );
    } finally {
        base?.close();
    }

    onProgress({
        phase: 'complete',
        message: `Sync complete. uploaded=${result.uploaded} downloaded=${result.downloaded} skipped=${result.skipped}`
            + ` merged=${result.merged} keptBoth=${result.keptBoth} deleted=${result.deleted}`,
    });
    return result;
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

/** 手元のファイルを S3 へ送り、基準に記録する（Remote Delete & Upload — mergeable は中身の写しも） */
async function uploadAndRecord(s3: S3Client, bucket: string, key: string, abs: string, relPath: string, base: SyncBaseSession | null): Promise<void> {
    const st = fs.statSync(abs);
    if (mergeKindOf(relPath) !== 'binary' && st.size <= MAX_MERGE_BYTES) {
        const content = fs.readFileSync(abs);
        const out = await putObjectConditional(s3, bucket, key, content, {});
        base?.record(relPath, { etag: out.etag, hash: sha256Hex(content), size: content.length, mtimeMs: st.mtimeMs }, content);
        return;
    }
    const out = await uploadFileConditional(s3, bucket, key, abs, {});
    base?.record(relPath, { etag: out.etag, hash: out.sha256, size: out.size, mtimeMs: st.mtimeMs });
}

/**
 * Remote Delete & Upload: S3のデータを全削除してからローカルをアップロード（同期のゴミ箱 `.fractal-trash/` は残す — ADR-0017）
 */
export async function s3RemoteDeleteAndUpload(
    config: S3SyncConfig,
    onProgress: (p: S3SyncProgress) => void,
    deps: S3SyncDeps = {},
): Promise<void> {
    const { bucket, prefix } = parseBucketPath(config.bucketPath);
    const s3 = deps.s3 || createS3(config);
    const base = openBase(deps, config, bucket, prefix);
    try {
        // Phase 0: 手元を先に読む。読めないフォルダ・ファイルがあれば S3 を消さずに止める（その中のものが S3 から消えて戻らない）
        const unreadable: string[] = [];
        const localFiles = Array.from(walkLocalDir(config.localPath, unreadable).keys());
        if (unreadable.length > 0) { throw new LocalFolderUnreadableError(path.join(config.localPath, unreadable[0])); }

        // Phase 1: 基準を空にしてから（途中で落ちても、次の同期は基準なし — 消えた分は写し戻し、手元を消さない）、
        // リモート全削除 (prefix 配下。同期のゴミ箱は残す)
        base?.reset();
        onProgress({ phase: 'deleting', message: 'Deleting remote files...' });
        const trashPrefix = prefix + SYNC_TRASH_DIR + '/';
        await deleteAllUnderPrefix(s3, bucket, prefix, (key) => key.startsWith(trashPrefix));

        // Phase 2: ローカルをアップロード (per-file 進捗を保つ)
        onProgress({ phase: 'uploading', message: 'Uploading local files...' });
        let uploaded = 0;
        await runWithConcurrency(localFiles, TRANSFER_CONCURRENCY, async (relPath) => {
            const key = prefix + relPath;
            const localPath = path.join(config.localPath, relPath);
            await uploadAndRecord(s3, bucket, key, localPath, relPath, base);
            uploaded++;
            onProgress({
                phase: 'uploading',
                message: `uploading... (${uploaded} files)`,
                currentFile: relPath,
                filesProcessed: uploaded,
            });
        });
        base?.markEstablished();
    } finally {
        base?.close();
    }

    onProgress({ phase: 'complete', message: 'Remote delete & upload complete.' });
}

/** Local Delete & Download の結果（受け取った数・飛ばした key — 同期と同じ決まり） */
export interface LocalDeleteAndDownloadResult {
    downloaded: number;
    /** note の外を指す・この OS で使えない名前・別の書き方の key（`a//b.md`） */
    unsafeSkipped: string[];
    /** 手元では同じファイルになる大文字小文字だけが違う key（片方で片方を上書きしないように、どれも受け取らない） */
    caseSkipped: string[];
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
    const { bucket, prefix } = parseBucketPath(config.bucketPath);
    const s3 = deps.s3 || createS3(config);
    const base = openBase(deps, config, bucket, prefix);
    const out: LocalDeleteAndDownloadResult = { downloaded: 0, unsafeSkipped: [], caseSkipped: [] };
    try {
        // Phase 1: S3 の一覧を先に取る。認証・バケットのまちがい（AWS CLI の認証が切れているなど）はここで止まり、
        // ローカルは消さない（消してからダウンロードに失敗すると note が無くなる）
        onProgress({ phase: 'checking', message: 'Listing S3 files...' });
        const objects = await listObjectsWithEtag(s3, bucket, prefix, { skipPrefix: prefix + SYNC_TRASH_DIR + '/' });
        const candidates: string[] = [];
        for (const obj of objects) {
            if (!obj.key.startsWith(prefix)) { continue; }
            const relPath = obj.key.substring(prefix.length);
            if (isSyncExcluded(relPath)) { continue; }  // prefix 自体 (folder marker)・同期のゴミ箱は飛ばす
            // note の外を指す key・別の書き方の key（手元では別の key と同じファイル）は書かない
            if (!isCanonicalRelPath(relPath) || !safeResolveUnderFolderRoot(config.localPath, relPath)) { out.unsafeSkipped.push(relPath); continue; }
            candidates.push(relPath);
        }
        const colliding = collidingLocalNames(candidates, probeCaseInsensitive(config.localPath));
        const toDownload: Array<{ relPath: string; abs: string }> = [];
        for (const relPath of candidates) {
            if (colliding.has(relPath)) { out.caseSkipped.push(relPath); continue; }
            toDownload.push({ relPath, abs: safeResolveUnderFolderRoot(config.localPath, relPath)! });
        }

        // Phase 2: 基準を空にしてから（途中で落ちても、次の同期は基準なし — 消えた分は受け取り直し、S3 を消さない）、
        // ローカルファイルを全削除（フォルダ自体は残す）
        base?.reset();
        onProgress({ phase: 'deleting', message: 'Deleting local files...' });
        deleteLocalFiles(config.localPath);

        // Phase 3: S3からダウンロード (per-file 進捗を保つ)
        onProgress({ phase: 'downloading', message: 'Downloading from S3...' });
        let downloaded = 0;
        await runWithConcurrency(toDownload, TRANSFER_CONCURRENCY, async ({ relPath, abs }) => {
            const key = prefix + relPath;
            fs.mkdirSync(path.dirname(abs), { recursive: true });
            const tmp = path.join(path.dirname(abs), `.fractal-sync-${sha256Hex(relPath + Date.now() + Math.random()).slice(0, 12)}.tmp`);
            let meta;
            try {
                meta = await downloadObjectToFile(s3, bucket, key, tmp);
            } catch (e) {
                try { fs.unlinkSync(tmp); } catch { /* 作れなかった */ }
                throw e;
            }
            if (meta) {
                try { fs.utimesSync(tmp, meta.lastModified, meta.lastModified); } catch { /* mtime は揃えられなくてもよい */ }
                const content = mergeKindOf(relPath) !== 'binary' && meta.size <= MAX_MERGE_BYTES ? fs.readFileSync(tmp) : undefined;
                fs.renameSync(tmp, abs);
                const st = fs.statSync(abs);
                base?.record(relPath, { etag: meta.etag, hash: meta.sha256, size: meta.size, mtimeMs: st.mtimeMs }, content);
            }
            downloaded++;
            onProgress({
                phase: 'downloading',
                message: `downloading... (${downloaded} files)`,
                currentFile: relPath,
                filesProcessed: downloaded,
            });
        });
        out.downloaded = downloaded;
        base?.markEstablished();
    } finally {
        base?.close();
    }

    onProgress({ phase: 'complete', message: 'Local delete & download complete.' });
    return out;
}

/**
 * ローカルフォルダ内の全ファイル・サブフォルダを削除（ルートフォルダ自体は残す。名前の順 — 途中で止まったときの様子が毎回同じ）
 */
function deleteLocalFiles(dirPath: string): void {
    if (!fs.existsSync(dirPath)) { return; }
    const entries = fs.readdirSync(dirPath, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const entry of entries) {
        const fullPath = path.join(dirPath, entry.name);
        if (entry.isDirectory()) {
            fs.rmSync(fullPath, { recursive: true, force: true });
        } else {
            fs.unlinkSync(fullPath);
        }
    }
}
