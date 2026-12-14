/**
 * sync-operations.ts — note の同期の操作（同期・Remote Delete & Upload・Local Delete & Download）を、同期の相手（sync-remote.ts の
 * SyncRemote — S3・Google Drive）に対して行う
 *
 * spec 20261207-1238-s3-sync-merge / ADR-0017・spec 20261211-1506-s3-auto-sync / ADR-0019。spec 20261214-0000-gdrive-sync D5 / ADR-0020:
 * S3 と Drive で共通（写さない — 前は notes-s3-sync.ts の中。notes-s3-sync.ts は S3 の設定からこれを呼ぶ入口として残る）。vscode 非依存。
 *
 * 同期（syncNoteWithRemote）は前回の同期の中身（同期の基準 — sync-base）で混ぜる（sync-engine）。自動同期（sync-auto.ts）も同じ同期を
 * 呼ぶ（写さない。違うのは deps の background・skip・onLocalWrite と確かめ方だけ）。
 * Remote Delete & Upload / Local Delete & Download は、消す前に基準を空にし（途中で落ちても、次の同期は基準なし — 写すだけで何も
 * 消さない）、その結果で基準を作り直す（次の同期で無駄な転送・消し違いをしない）。Local Delete & Download は相手のファイルを note の中の
 * 一時フォルダへ全部受け取ってから手元と入れ替える（途中で止まっても手元はそのまま — 2026-12-14 のレビュー）。
 * どの操作も、同じ note の同期がほかで動いていれば何もせずに止まる（基準の lock — SyncBaseBusyError）。
 */
import * as crypto from 'crypto';
import * as path from 'path';
import * as fs from 'fs';
import {
    syncFolderWithRemote,
    SyncDirectoryProgress,
    SyncDirectoryResult,
    SyncFolderOptions,
    walkLocalDir,
    isSyncExcluded,
    isCanonicalRelPath,
    probeCaseInsensitive,
    collidingLocalNames,
    LocalFolderUnreadableError,
    MAX_CONDITIONAL_RETRIES,
    SYNC_TMP_RE,
} from './sync-engine';
import { runWithConcurrency } from './shared/run-with-concurrency';
import { safeResolveUnderFolderRoot } from './shared/path-safety';
import { SyncBaseSession, defaultSyncBaseRoot, sha256Hex } from './sync-base';
import { mergeKindOf, MAX_MERGE_BYTES } from './sync-merge';
import type { SyncRemote, SyncBaseLocation, RemoteFileRead } from './sync-remote';
import type { SyncTexts } from './sync-notices';

/** 全消し再アップ / 全消しダウンロードの転送並列上限。 */
const TRANSFER_CONCURRENCY = 8;

export interface SyncProgress {
    phase: 'checking' | 'syncing' | 'uploading' | 'downloading' | 'merging' | 'deleting' | 'complete' | 'error';
    /** 英語の文（ログ・互換）。画面の文は呼ぶ側が下の欄から i18n で作る（sync-notices の syncProgressText） */
    message: string;
    currentFile?: string;
    filesProcessed?: number;
    /** 同期の 1 ファイル（syncNoteWithRemote の進捗） */
    action?: SyncDirectoryProgress['action'];
    total?: number;
    /**
     * Remote Delete & Upload / Local Delete & Download の段（画面の文は syncProgressText が i18n で作る — 2026-12-14: 前は英語の
     * message がそのまま出た）。count = そこまでに送った / 受け取った件数
     */
    step?: 'listing' | 'downloadStart' | 'downloaded' | 'deletingLocal' | 'deletingRemote' | 'uploadStart' | 'uploaded' | 'rduComplete' | 'lddComplete';
    count?: number;
}

/** 同期の差し替え口（unit は偽の相手・一時フォルダの基準を渡す。拡張機能はゴミ箱・i18n・確かめの画面を渡す） */
export interface SyncDeps {
    /** 同期の基準の置き場（既定 ~/.fractal/sync-base）。null = 基準を使わない（newer-wins・消さない） */
    baseRoot?: string | null;
    /** 手元のファイルを OS のゴミ箱へ（無ければ手元では消さない） */
    trash?: SyncFolderOptions['trash'];
    conflictLabel?: string;
    now?: () => Date;
    confirmDeletes?: SyncFolderOptions['confirmDeletes'];
    /** 自動同期（spec 20261211-1506-s3-auto-sync D4 — 同期だけ）: 同期の間に手元が変わったファイルは取り直さずに飛ばす */
    background?: SyncFolderOptions['background'];
    /** 自動同期: 触らない relPath（保存していない文書 — 同期だけ） */
    skip?: SyncFolderOptions['skip'];
    /** 同期が手元に書いた・消したファイル（自動同期がそのはね返りを変更として数えない — 同期だけ） */
    onLocalWrite?: SyncFolderOptions['onLocalWrite'];
    /**
     * spec 20261214-0000-gdrive-sync D7（2026-12-14 のレビュー — 同期だけ）: 使う人が「ほかの端末の同じノート」と答えた。この note・場所の
     * 基準がまだ一度も最後まで同期していなければ、空のまま「同期した」にしてから同期する（markSameNote — 最初の同期を newer-wins にしない）
     */
    sameNote?: boolean;
    /**
     * Local Delete & Download だけ: 受け取りがそろったあと、手元を消す直前に呼ぶ。投げたら何も消さずに止める（D7: 作ったばかりの note を
     * 受け取るときに、まだ作ったばかりのままかを確かめ直す — 保存待ちの編集・外からの書き込み）
     */
    beforeLocalDelete?: () => void | Promise<void>;
    /**
     * Local Delete & Download だけ: 手元のファイル・フォルダ（note の直下のもの — フォルダは中身ごと）を消さずに OS のゴミ箱へ移す（D7 の、
     * 作ったばかりの note を受け取るとき — 確かめのダイアログを出していない。移せなければ止める）。無ければ消す（使う人が確かめて選んだ操作）
     */
    replaceToTrash?: (absPath: string) => Promise<void>;
}

/** Local Delete & Download の結果（受け取った数・飛ばした名前 — 同期と同じ決まり） */
export interface LocalDeleteAndDownloadResult {
    downloaded: number;
    /** note の外を指す・この OS で使えない名前・別の書き方の名前（`a//b.md`） */
    unsafeSkipped: string[];
    /** 手元では同じファイルになる大文字小文字だけが違う名前（片方で片方を上書きしないように、どれも受け取らない） */
    caseSkipped: string[];
}

/** その note・相手の場所の同期の基準を開く（deps.baseRoot が null なら基準を使わない） */
export function openSyncBase(deps: SyncDeps, localPath: string, location: SyncBaseLocation): SyncBaseSession | null {
    const root = deps.baseRoot === undefined ? defaultSyncBaseRoot() : deps.baseRoot;
    return root ? SyncBaseSession.open(root, localPath, location.bucket, location.prefix, { now: deps.now }) : null;
}

/** 相手の準備（Promise を返したときだけ待つ） */
async function connectRemote(remote: SyncRemote): Promise<void> {
    const ready = remote.connect ? remote.connect() : undefined;
    if (ready) { await ready; }
}

/**
 * spec 20261214-0000-gdrive-sync D7「ほかの端末の同じノート」（2026-12-14 のレビュー）: この note・場所の基準がまだ一度も最後まで同期して
 * いなければ、空のまま「同期した」にする。最初の同期を newer-wins（同じ名前のファイルは新しいほうで上書きし、手元の古いほうはどこにも残らない・
 * 骨組みの outline.note が相手の目次を置き換える — ADR-0017 の基準の無い同期）にせず、両方にあるファイルを「基準のあとに両方で作った」と
 * みなして混ぜる（md は共通の行・.out・outline.note・.canvas は両方が同じ所を基準に・混ぜられないものは競合の写し）。片方だけのファイルは
 * 写すだけで、何も消さない（基準に何も無いので「消した」が無い）。基準を使わない（deps.baseRoot が null）なら何もしない
 */
export function markSameNote(deps: SyncDeps, localPath: string, location: SyncBaseLocation): void {
    const base = openSyncBase(deps, localPath, location);
    if (!base) { return; }
    try {
        if (!base.established) { base.markEstablished(); }
    } finally {
        base.close();
    }
}

/**
 * 同期（双方向）: 同期の基準で混ぜる（片方だけ変えたら写す・両方なら混ぜる・消したものは消す — sync-engine の冒頭）。
 * 基準が無いときは per-file mtime newer-wins で写し、消さない（deps.sameNote なら基準を空のまま「同期した」にしてから — markSameNote）。
 * 結果（混ぜた・両方残した・消した件数）を返す
 */
export async function syncNoteWithRemote(
    remote: SyncRemote,
    localPath: string,
    onProgress: (p: SyncProgress) => void,
    deps: SyncDeps = {},
): Promise<SyncDirectoryResult> {
    onProgress({ phase: 'syncing', message: `Comparing local and ${remote.name}...` });

    if (deps.sameNote) { markSameNote(deps, localPath, remote.baseLocation); }
    const base = openSyncBase(deps, localPath, remote.baseLocation);
    let result: SyncDirectoryResult;
    try {
        result = await syncFolderWithRemote(
            remote,
            localPath,
            (p: SyncDirectoryProgress) => {
                const phase: SyncProgress['phase'] = p.action === 'upload' ? 'uploading'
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

/** 手元のファイルを相手へ送り、基準に記録する（Remote Delete & Upload — mergeable は中身の写しも。無条件で書く） */
async function uploadAndRecord(remote: SyncRemote, abs: string, relPath: string, base: SyncBaseSession | null): Promise<void> {
    const st = fs.statSync(abs);
    if (mergeKindOf(relPath) !== 'binary' && st.size <= MAX_MERGE_BYTES) {
        const content = fs.readFileSync(abs);
        const out = await remote.writeBuffer(relPath, content, {});
        base?.record(relPath, { etag: out.revision, hash: sha256Hex(content), size: content.length, mtimeMs: st.mtimeMs }, content);
        return;
    }
    const out = await remote.writeFile(relPath, abs, {});
    base?.record(relPath, { etag: out.revision, hash: out.sha256, size: out.size, mtimeMs: st.mtimeMs });
}

/**
 * Remote Delete & Upload: 相手のデータを全削除してからローカルをアップロード（同期のゴミ箱は残す — ADR-0017。SyncRemote.removeAll）
 */
export async function remoteDeleteAndUploadNote(
    remote: SyncRemote,
    localPath: string,
    onProgress: (p: SyncProgress) => void,
    deps: SyncDeps = {},
): Promise<void> {
    await connectRemote(remote);
    const base = openSyncBase(deps, localPath, remote.baseLocation);
    try {
        // Phase 0: 手元を先に読む。読めないフォルダ・ファイルがあれば相手を消さずに止める（その中のものが相手から消えて戻らない）
        const unreadable: string[] = [];
        const localFiles = Array.from(walkLocalDir(localPath, unreadable).keys());
        if (unreadable.length > 0) { throw new LocalFolderUnreadableError(path.join(localPath, unreadable[0])); }

        // Phase 1: 基準を空にしてから（途中で落ちても、次の同期は基準なし — 消えた分は写し戻し、手元を消さない）、
        // リモート全削除 (場所の下。同期のゴミ箱は残す)
        base?.reset();
        onProgress({ phase: 'deleting', message: 'Deleting remote files...', step: 'deletingRemote' });
        await remote.removeAll();

        // Phase 2: ローカルをアップロード (per-file 進捗を保つ)
        onProgress({ phase: 'uploading', message: 'Uploading local files...', step: 'uploadStart' });
        let uploaded = 0;
        await runWithConcurrency(localFiles, TRANSFER_CONCURRENCY, async (relPath) => {
            const abs = path.join(localPath, relPath);
            await uploadAndRecord(remote, abs, relPath, base);
            uploaded++;
            onProgress({
                phase: 'uploading',
                message: `uploading... (${uploaded} files)`,
                currentFile: relPath,
                filesProcessed: uploaded,
                step: 'uploaded',
                count: uploaded,
            });
        });
        base?.markEstablished();
    } finally {
        base?.close();
    }

    onProgress({ phase: 'complete', message: 'Remote delete & upload complete.', step: 'rduComplete' });
}

/**
 * Local Delete & Download: 相手を手元の一時フォルダへ全部受け取ってから、ローカルを全削除して入れ替える（同期のゴミ箱は持ってこない・
 * note の外を指す名前・別の書き方の名前・手元では同じファイルになる名前は飛ばす）。
 * 2026-12-14 のレビュー: 前は手元を先に全部消してから受け取っていた — 受け取りが途中で止まる（切れた・ほかの端末が書き換えた・上限が続いた）
 * と、note が途中までしか戻らず、開くと届いていない md の項目が台帳から外れ、次の同期でそれが相手へ広がった。今は受け取りがそろうまで手元を
 * 何も変えない（受け取る一時フォルダは note の直下の `.fractal-sync-<16 進>.tmp/` — 同じボリュームなので入れ替えは rename だけ。同期・
 * ツリー・自動同期は数えない）。受け取る間に相手が変わったファイル（Drive は受け取った中身が一覧の版と違う）は今の様子を取り直して受け取り
 * 直す（MAX_CONDITIONAL_RETRIES 回まで — ほかの端末の自動同期が書いた）
 */
export async function localDeleteAndDownloadNote(
    remote: SyncRemote,
    localPath: string,
    onProgress: (p: SyncProgress) => void,
    deps: SyncDeps = {},
): Promise<LocalDeleteAndDownloadResult> {
    await connectRemote(remote);
    // note のフォルダが無い（外付けのディスクを外した等）なら何もしない（作らない — その場所に別のフォルダができる）
    if (!fs.existsSync(localPath) || !fs.statSync(localPath).isDirectory()) { throw new Error(`Local folder not found: ${localPath}`); }
    const base = openSyncBase(deps, localPath, remote.baseLocation);
    const out: LocalDeleteAndDownloadResult = { downloaded: 0, unsafeSkipped: [], caseSkipped: [] };
    let stage: string | null = null;
    try {
        // Phase 1: 相手の一覧を先に取る。認証・場所のまちがい（AWS CLI の認証が切れているなど）はここで止まり、
        // ローカルは消さない（消してからダウンロードに失敗すると note が無くなる）
        onProgress({ phase: 'checking', message: `Listing ${remote.name} files...`, step: 'listing' });
        const entries = await remote.list();
        const candidates: string[] = [];
        for (const entry of entries) {
            const relPath = entry.relPath;
            if (isSyncExcluded(relPath)) { continue; }  // 場所自体 (folder marker)・同期のゴミ箱は飛ばす
            // note の外を指す名前・別の書き方の名前（手元では別の名前と同じファイル）は書かない
            if (!isCanonicalRelPath(relPath) || !safeResolveUnderFolderRoot(localPath, relPath)) { out.unsafeSkipped.push(relPath); continue; }
            candidates.push(relPath);
        }
        const colliding = collidingLocalNames(candidates, probeCaseInsensitive(localPath));
        const toDownload: Array<{ relPath: string; abs: string }> = [];
        for (const relPath of candidates) {
            if (colliding.has(relPath)) { out.caseSkipped.push(relPath); continue; }
            toDownload.push({ relPath, abs: safeResolveUnderFolderRoot(localPath, relPath)! });
        }

        // Phase 2: 相手から一時フォルダへ受け取る（per-file 進捗を保つ）。そろわなければ手元も基準も変えずに止める（一時フォルダは finally で消す）
        stage = path.join(localPath, `.fractal-sync-${crypto.randomBytes(8).toString('hex')}.tmp`);
        fs.mkdirSync(stage);
        onProgress({ phase: 'downloading', message: `Downloading from ${remote.name}...`, step: 'downloadStart' });
        const received: Array<{ relPath: string; abs: string; staged: string; meta: RemoteFileRead; content?: Buffer }> = [];
        let downloaded = 0;
        const stageDir = stage;
        await runWithConcurrency(toDownload, TRANSFER_CONCURRENCY, async ({ relPath, abs }) => {
            const staged = safeResolveUnderFolderRoot(stageDir, relPath);
            if (!staged) { out.unsafeSkipped.push(relPath); return; }
            fs.mkdirSync(path.dirname(staged), { recursive: true });
            const meta = await receiveForLocalReplace(remote, relPath, staged);
            if (!meta) { return; }   // 受け取る間に相手から消えた — 受け取らない
            try { fs.utimesSync(staged, meta.lastModified, meta.lastModified); } catch { /* mtime は揃えられなくてもよい */ }
            const content = mergeKindOf(relPath) !== 'binary' && meta.size <= MAX_MERGE_BYTES ? fs.readFileSync(staged) : undefined;
            received.push({ relPath, abs, staged, meta, content });
            downloaded++;
            onProgress({
                phase: 'downloading',
                message: `downloading... (${downloaded} files)`,
                currentFile: relPath,
                filesProcessed: downloaded,
                step: 'downloaded',
                count: downloaded,
            });
        });

        // Phase 3: 消す直前の確かめ（呼ぶ側 — D7 の作ったばかりの note のままか）。投げたら何も消さずに止める
        if (deps.beforeLocalDelete) { await deps.beforeLocalDelete(); }

        // Phase 4: 基準を空にしてから（途中で落ちても、次の同期は基準なし — 消えた分は受け取り直し、相手を消さない）、ローカルファイルを
        // 全削除（フォルダ自体と受け取った一時フォルダは残す — D7 の作ったばかりの note はゴミ箱へ）して、受け取ったものを置く（台帳は最後）
        base?.reset();
        onProgress({ phase: 'deleting', message: 'Deleting local files...', step: 'deletingLocal' });
        if (deps.replaceToTrash) {
            await trashLocalEntries(localPath, stage, deps.replaceToTrash);
        } else {
            deleteLocalFiles(localPath, stage);
        }
        received.sort((a, b) => (a.relPath === 'outline.note' ? 1 : 0) - (b.relPath === 'outline.note' ? 1 : 0) || (a.relPath < b.relPath ? -1 : a.relPath > b.relPath ? 1 : 0));
        for (const r of received) {
            fs.mkdirSync(path.dirname(r.abs), { recursive: true });
            fs.renameSync(r.staged, r.abs);
            const st = fs.statSync(r.abs);
            base?.record(r.relPath, { etag: r.meta.revision, hash: r.meta.sha256, size: r.meta.size, mtimeMs: st.mtimeMs }, r.content);
        }
        out.downloaded = downloaded;
        base?.markEstablished();
    } finally {
        if (stage) { removeLocalReplaceStage(localPath, stage); }
        base?.close();
    }

    onProgress({ phase: 'complete', message: 'Local delete & download complete.', step: 'lddComplete' });
    return out;
}

/**
 * Local Delete & Download の 1 ファイルを一時フォルダへ受け取る。受け取る間に相手が変わった（SyncRemote.isChangedError — Drive は受け取った
 * 中身の md5 が一覧の版と違う）ら、今の様子を取り直して（stat）受け取り直す（MAX_CONDITIONAL_RETRIES 回まで）。相手から消えていれば null
 */
async function receiveForLocalReplace(remote: SyncRemote, relPath: string, tmp: string): Promise<RemoteFileRead | null> {
    for (let attempt = 0; ; attempt++) {
        try {
            return await remote.readToFile(relPath, tmp);
        } catch (e) {
            try { fs.unlinkSync(tmp); } catch { /* 作れなかった */ }
            if (!remote.isChangedError(e) || attempt >= MAX_CONDITIONAL_RETRIES) { throw e; }
            if (!(await remote.stat(relPath))) { return null; }
        }
    }
}

/** Local Delete & Download が受け取った一時フォルダを消す（note の直下の同期の一時の名前のフォルダだけ — 自分で作ったもの） */
function removeLocalReplaceStage(localPath: string, stage: string): void {
    if (path.resolve(path.dirname(stage)) !== path.resolve(localPath) || !SYNC_TMP_RE.test(path.basename(stage))) { return; }
    try { fs.rmSync(stage, { recursive: true, force: true }); } catch { /* 残っても同期・ツリーは数えない（次の Local Delete & Download で消える） */ }
}

/**
 * ローカルフォルダ内の全ファイル・サブフォルダを削除（ルートフォルダ自体と keep — 受け取った一時フォルダ — は残す。名前の順 — 途中で
 * 止まったときの様子が毎回同じ）。ユーザーが確かめて選んだ Local Delete & Download だけが使う（DOD-24 — 前は notes-s3-sync.ts の中）
 */
function deleteLocalFiles(dirPath: string, keep: string): void {
    if (!fs.existsSync(dirPath)) { return; }
    const entries = fs.readdirSync(dirPath, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const entry of entries) {
        const fullPath = path.join(dirPath, entry.name);
        if (path.resolve(fullPath) === path.resolve(keep)) { continue; }
        if (entry.isDirectory()) {
            fs.rmSync(fullPath, { recursive: true, force: true });
        } else {
            fs.unlinkSync(fullPath);
        }
    }
}

/** D7 の作ったばかりの note を受け取るとき: 手元のものを消さずに OS のゴミ箱へ（note の直下のもの — フォルダは中身ごと。keep は残す） */
async function trashLocalEntries(dirPath: string, keep: string, trash: (absPath: string) => Promise<void>): Promise<void> {
    const entries = fs.readdirSync(dirPath, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const entry of entries) {
        const fullPath = path.join(dirPath, entry.name);
        if (path.resolve(fullPath) === path.resolve(keep)) { continue; }
        await trash(fullPath);
    }
}

// ────────────────────────────────────────────────
// provider の手動・背景の同期の道が使う「ノートの同期先」
// ────────────────────────────────────────────────

/**
 * 1 つのノートの同期先（S3 のバケットのパス・Google Drive のフォルダ）での操作。provider の手動の同期・背景の同期の道（画面を止める・
 * 聞く・知らせる・開き直す・保存していない文書を飛ばす）は、同期先の種類をこれだけで扱う（spec 20261214-0000-gdrive-sync D5 — S3 と Drive で
 * 写さない）。S3 = notes-s3-sync.ts の s3NoteSyncTarget
 */
export interface NoteSyncTarget {
    /** 画面の文の鍵 */
    readonly texts: SyncTexts;
    /** その note・同期先の同期の基準が一度最後まで同期したものか（読むだけ — 背景の同期はこれが無いと走らない） */
    established(): boolean;
    /** 今は同期できないわけ（設定のまちがい — 画面の文）。できるなら null。設定は最初に呼んだときに読む */
    problem(): string | null;
    sync(onProgress: (p: SyncProgress) => void, deps: SyncDeps): Promise<SyncDirectoryResult>;
    remoteDeleteAndUpload(onProgress: (p: SyncProgress) => void, deps: SyncDeps): Promise<void>;
    localDeleteAndDownload(onProgress: (p: SyncProgress) => void, deps: SyncDeps): Promise<LocalDeleteAndDownloadResult>;
    /** 相手の outline.note だけを書き換える（updateRemoteLedger — 「Fractal の同期先に合わせる」で新しい同期先を前の同期先へ知らせる） */
    updateLedger(update: (ledger: Record<string, unknown>) => Record<string, unknown>): Promise<void>;
    /** 失敗の画面の文（同期を止めたわけ — sync-notices の syncErrorText。無ければ相手のエラーの文） */
    errorText(err: unknown): string;
}

/** updateRemoteLedger: 相手に outline.note が無い（そこにノートがもう無い — 知らせられない） */
export class RemoteLedgerMissingError extends Error {
    constructor() { super('outline.note is not at the previous sync location'); }
}

/**
 * 相手の outline.note だけを書き換える（spec 20261214-1335-sync-global-defaults の 2 回目のレビュー 2 — 「Fractal の同期先に合わせる」の
 * あと、新しい同期先を前の同期先にも 1 回送る: ほかの PC は前の同期先との次の同期でそれを受け取り、新しい同期先へ移る）。相手の今の
 * outline.note を読み、update が返したもの（同期先の欄だけを変える — ほかの PC が足した項目は落とさない）を、読んだ版のときだけ書く
 * （条件付き — 間にほかの端末が書いたら読み直す。3 回まで）。書き方は NotesFileManager と同じ 2 つの空白の JSON。相手に無ければ
 * RemoteLedgerMissingError。同期の基準は触らない（この PC はもう前の同期先と同期しない）
 */
export async function updateRemoteLedger(remote: SyncRemote, update: (ledger: Record<string, unknown>) => Record<string, unknown>): Promise<void> {
    if (remote.connect) { await remote.connect(); }
    for (let attempt = 0; ; attempt++) {
        const cur = await remote.readBuffer('outline.note', MAX_MERGE_BYTES);
        if (!cur) { throw new RemoteLedgerMissingError(); }
        const parsed = JSON.parse(cur.body.toString('utf8')) as unknown;
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) { throw new Error('outline.note at the previous sync location is not an object'); }
        const next = update(parsed as Record<string, unknown>);
        try {
            await remote.writeBuffer('outline.note', Buffer.from(JSON.stringify(next, null, 2), 'utf8'), { ifRevision: cur.revision });
            return;
        } catch (e) {
            if (!remote.isChangedError(e) || attempt >= 2) { throw e; }
        }
    }
}
