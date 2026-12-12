/**
 * s3-per-file-sync.ts — note のフォルダと S3 の prefix を、前回の同期の中身（同期の基準）で混ぜる同期のエンジン
 *
 * spec 20261207-1238-s3-sync-merge / ADR-0017（ADR-0009 の決定 4 の newer-wins・削除なしを置き換えた）。
 * I/O 層は @aws-sdk/client-s3 v3 ラッパ (s3-sdk-client) に委譲する。基準の置き場は s3-sync-base、混ぜ方は s3-sync-merge。
 *
 * ファイルごとの判定（基準 = 前回の同期で両方が同じだったときの ETag・sha256）:
 *   - 片方だけが変えた → 写す（手元 → S3 は条件付き: IfMatch = 今の S3 の ETag / まだ無ければ IfNoneMatch '*'）
 *   - 両方が変えた → 同じ中身なら何もしない。違えば基準・手元・S3 で混ぜる（md・.out・outline.note・.canvas）。混ぜられないもの
 *     （画像など）は S3 の版を元の名前に、手元の版を「<名前> (<競合> <日時>)<拡張子>」に残して両方に置く
 *   - 基準にあって片方に無い = 消した → もう片方でも消す（手元は OS のゴミ箱・S3 はバージョンか .fractal-trash/<日付>/ へ — removeSyncedObject）。
 *     片方が消し、もう片方が変えたものは残す（写し戻す）。両方で消したものは基準から外す。消す前に確かめるのは、基準の中身のファイル
 *     （outline.note のほか）が片側で全部消えた・outline.note が消えた・前に「そのまま」にした（基準の held — 決めるまで続く）ときだけ
 *     （confirmDeletes — 件数での確かめはやめた: spec 20261211-1506-s3-auto-sync D5 / ADR-0019）。「そのまま」の回は outline.note も
 *     送らない・受け取らない。outline.note はその回のほかのファイルのあとに同期する（途中で失敗したら置かない）
 *   - 条件付き書き込み・消すことが断られたら（別の場所が同時に変えた）、取り直して判定し直す（MAX_CONDITIONAL_RETRIES 回まで。
 *     それでも断られたら SyncRetryExhaustedError で止める）
 *   - 基準が無い（初めての同期・基準を消した・初めての場所）ときは newer-wins（decideSyncDirection）で写し、消さない
 *   - 触らずに飛ばして知らせるもの: note の外を指す名前・この OS で使えない名前・別の書き方の key（`a//b.md`・`a/./b.md`）・symlink
 *     （unsafeSkipped）、手元では同じファイルになる大文字小文字だけが違う名前（caseSkipped）、読めないフォルダ・ファイルの中
 *     （unreadableSkipped — 「手元で消した」にしない。note のフォルダ自体が読めなければ止める）、同期の間に手元で書き換わり続けた
 *     ファイル（busySkipped — 基準は進めない）
 *   - 自動同期（opts.background — spec 20261211-1506-s3-auto-sync D4）: 同期の間に手元が変わったファイルは取り直さずに今回は飛ばす
 *     （busySkipped — 書かない・消さない。次の同期へ）。mtime が BACKGROUND_FRESH_MS より新しいファイル・読んでいる間に変わったファイルも
 *     読まない・送らない（書いている途中の中身を送らない）。混ぜた版を S3 へ送ったあとに手元が変わったら、手元には書かず、基準を混ぜたときの
 *     手元の中身にする（次の同期で衝突の所が二重にならない）。呼ぶ側が飛ばすと決めたもの（opts.skip — VS Code のエディタで保存していない
 *     文書）は触らない（deferredSkipped）。同期が手元に書いた・消したファイルは opts.onLocalWrite で知らせる（そのはね返りを変更として数えない — D2）
 * 1 ファイル終わるたびに基準を進める（途中で落ちても終わった分だけ — 次の同期で残りを続ける）。
 *
 * 転送は runWithConcurrency で並列に駆動する (最初の失敗で fail-fast)。左サイドパネル sync (note 全体) で利用。
 */
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import type { S3Client } from '@aws-sdk/client-s3';
import { AwsCredentials, FileInfo, decideSyncDirection } from './outliner-s3-sync-utils';
import { TMP_NAME_RE as ATOMIC_TMP_NAME_RE } from './shared/atomic-write';
import {
    createS3,
    listObjectsWithEtag,
    headObject,
    getObjectBuffer,
    downloadObjectToFile,
    putObjectConditional,
    uploadFileConditional,
    getBucketVersioningState,
    removeSyncedObject,
    normalizeEtag,
    isPreconditionFailedError,
    isNotFoundError,
    runWithConcurrency,
    type S3ObjectEntry,
    type VersioningState,
    type WriteCondition,
} from './shared/s3-sdk-client';
import { safeResolveUnderFolderRoot } from './shared/path-safety';
import { SyncBaseSession, type BaseEntry, sha256Hex } from './s3-sync-base';
import { mergeKindOf, mergeFileContents, MAX_MERGE_BYTES, type MergeKind } from './s3-sync-merge';

/** 転送の並列上限 (旧 aws s3 sync の内部並列 10 に相当する軽い並列度)。 */
const TRANSFER_CONCURRENCY = 8;

/** 条件付き書き込みが断られたときに、取り直して判定し直す回数（spec: 3 回まで。それでも断られたら知らせて止める） */
export const MAX_CONDITIONAL_RETRIES = 3;

/** S3 の側の同期のゴミ箱（note の prefix の下 — `<prefix>.fractal-trash/<YYYY-MM-DD>/<relPath>`）。同期しない */
export const SYNC_TRASH_DIR = '.fractal-trash';

/** note の台帳（ツリー）。その回のほかのファイルのあとに同期する・消す前の確かめの「中身のファイル」に数えない */
const LEDGER_REL = 'outline.note';

/**
 * 自動同期（opts.background）: mtime がこれより新しいファイルは、書いている途中かもしれないので今回は読まない（busySkipped — その書き込みの
 * 知らせで次の同期が始まる）。切り詰めてから書く保存（fs.promises.writeFile・書き出しの stream）の途中を読むと、空・途中までの中身を送る
 */
const BACKGROUND_FRESH_MS = 2000;

/** 同期しない名前: OS がフォルダごとに作るもの（マシンごとの情報 — 両方で変わって競合の写しを作り続けないように） */
const MACHINE_LOCAL_NAMES = new Set(['.DS_Store', 'Thumbs.db', 'desktop.ini']);
/** 同期が書きかけた一時ファイル（同じフォルダに作って rename する） */
const SYNC_TMP_RE = /^\.fractal-sync-[0-9a-f]+\.tmp$/;

/**
 * 同期しない relPath（S3 の同期のゴミ箱・フォルダの印・OS の情報ファイル・同期の一時ファイル・Fractal が書きかけた一時ファイル —
 * 正典 atomic-write の writeFileAtomicSync の tmp（outline.note・outline.relations・.out の列）。rename の前に落ちて残ったものを
 * S3 とほかの機械へ広げない — spec 20261211-1033）
 */
export function isSyncExcluded(relPath: string): boolean {
    if (!relPath || relPath.endsWith('/')) { return true; }
    if (relPath === SYNC_TRASH_DIR || relPath.startsWith(SYNC_TRASH_DIR + '/')) { return true; }
    const name = relPath.slice(relPath.lastIndexOf('/') + 1);
    return MACHINE_LOCAL_NAMES.has(name) || SYNC_TMP_RE.test(name) || ATOMIC_TMP_NAME_RE.test(name);
}

export interface SyncDirectoryProgress {
    processed: number;
    total: number;
    action: 'upload' | 'download' | 'merge' | 'delete';
    relPath: string;
}

export interface SyncDirectoryResult {
    uploaded: number;
    downloaded: number;
    skipped: number;
    /** 両方が変えたファイルを混ぜた（同じ所の衝突なし） */
    merged: number;
    /** 両方の内容を残した（同じ所の衝突を両方残して混ぜた・混ぜられないので競合の写しを作った） */
    keptBoth: number;
    /** 消した（手元は OS のゴミ箱・S3 はバージョンか .fractal-trash へ） */
    deleted: number;
    /** 消せなかった（S3 の権限が無い・ゴミ箱へ移せない） — 基準は進めない（次の同期でもう一度） */
    deleteFailed: number;
    keptBothFiles: string[];
    deleteFailedFiles: string[];
    /** S3 の側で消したものを写した先（バージョニングが無いとき） */
    trashedKeys: string[];
    /** 最後まで終わった前回の同期の基準を使った（false = 初めての同期・基準を消した・前回が途中で落ちた — 基準の無いファイルは newer-wins で写し、消していない） */
    usedBase: boolean;
    /** note の外を指す S3 の key（`..` など）・この OS で使えない名前・別の書き方の key（`a//b.md`）・手元が symlink の名前 — 触らずに飛ばした */
    unsafeSkipped: string[];
    /** 手元では大文字小文字（・Unicode の書き方）だけが違う別の名前と同じファイルになる名前 — 触らずに飛ばした */
    caseSkipped: string[];
    /** 読めなかった手元のフォルダ（末尾 /）・ファイル — その中は触らずに飛ばした（消したことにしない） */
    unreadableSkipped: string[];
    /** 同期の間に手元で書き換わり続けた — 今回は飛ばした（基準は進めない） */
    busySkipped: string[];
    /** 消したファイル（手元・S3 のどちらで消したかは問わない） */
    deletedFiles: string[];
    /** 消すかを確かめて「そのまま」を選んだ件数（今回は何もしない — 次の同期でもう一度確かめる） */
    deletesDeclined: number;
    /** 呼ぶ側が飛ばすと決めたもの（opts.skip — 保存していない文書）。触っていない（基準は進めない — 次の同期へ） */
    deferredSkipped: string[];
}

export interface SyncEngineOptions {
    /** S3 の client（unit は偽の S3 を注入する。無ければ createS3(creds)） */
    s3?: S3Client;
    /** 同期の基準（無ければ基準なし — newer-wins で写し、消さない） */
    base?: SyncBaseSession | null;
    /** 手元のファイルを OS のゴミ箱へ（無ければ手元では消さない — deleteFailed） */
    trash?: (absPath: string) => Promise<void>;
    /** 競合の写しの名前に入れる語（i18n — 既定 'conflict'） */
    conflictLabel?: string;
    /** 時計（ゴミ箱の日付・競合の写しの日時） */
    now?: () => Date;
    /**
     * 消す前に確かめる（spec 20261211-1506-s3-auto-sync D5 / ADR-0019 — 件数での確かめはやめた）: 前回の同期の基準の中身のファイル
     * （outline.note のほか）が片側で全部消えた・outline.note が消えた・前に 'skip' と答えたもの（基準の held）を消すときだけ呼ぶ（中身の無い
     * マウントポイント・外したディスクのフォルダ・S3 の prefix を空にした・場所の設定の間違い — 全部の端末へ広げない）。ほかの削除は確かめずに
     * 消す（手元は OS のゴミ箱・S3 はバージョンか .fractal-trash/ — 戻せる）。'delete' = 消す / 'restore' = 消えた側へ写し戻す（outline.note も
     * 残っている側の版に）/ 'skip' = 今回は消さない（基準は進めず held に — 次からの同期も確かめる。outline.note も送らない・受け取らない。
     * ほかの変更は同期する）。無ければ消す
     */
    confirmDeletes?: (info: { goneLocally: number; goneOnS3: number }) => Promise<'delete' | 'restore' | 'skip'>;
    /**
     * 自動同期（spec 20261211-1506-s3-auto-sync D4）: 同期の間に手元が変わったファイルは取り直さずに今回は飛ばす（busySkipped — 書かない・
     * 消さない。基準は進めない — その変更で次の同期が始まる）。手動の同期は今までどおり取り直して混ぜる
     */
    background?: boolean;
    /** 触らない relPath（自動同期: VS Code のエディタで保存していない md・.out — 送らない・受け取らない・消さない。deferredSkipped に入れる） */
    skip?: (relPath: string) => boolean;
    /** 同期が手元に書いた・消した・名前を変えたファイル（書いた直後に呼ぶ — 自動同期がそのはね返りを変更として数えない: D2） */
    onLocalWrite?: (relPath: string) => void;
}

/** 条件付き書き込みが断られ続けた（別の場所が同じファイルを書き換え続けている）— 同期を止める */
export class SyncRetryExhaustedError extends Error {
    constructor(public readonly relPath: string, public readonly cause?: unknown) {
        super(`S3 kept changing while syncing: ${relPath}`);
        this.name = 'SyncRetryExhaustedError';
    }
}

/** note のフォルダ自体が読めない（権限・外したディスク）— 何も消さずに同期を止める（全部「手元で消した」に見えるため） */
export class LocalFolderUnreadableError extends Error {
    constructor(public readonly dir: string, public readonly cause?: unknown) {
        super(`Local folder could not be read: ${dir}`);
        this.name = 'LocalFolderUnreadableError';
    }
}

/** 手元のファイルが判定のあとに変わった（同期の間に別のアプリが書いた）— 取り直して判定し直す */
class LocalChangedError extends Error {
    constructor(relPath: string) {
        super(`Local file changed during sync: ${relPath}`);
        this.name = 'LocalChangedError';
    }
}

/** S3 の版が判定のあとに変わった・消えた — 取り直して判定し直す */
class RemoteChangedError extends Error {
    constructor(relPath: string) {
        super(`S3 object changed during sync: ${relPath}`);
        this.name = 'RemoteChangedError';
    }
}

// ────────────────────────────────────────────────
// 判定
// ────────────────────────────────────────────────

interface LocalState {
    abs: string;
    size: number;
    mtimeMs: number;
    mtime: Date;
}

type Op =
    | 'noop'            // 何もしない
    | 'upload'          // 手元 → S3
    | 'download'        // S3 → 手元
    | 'merge'           // 両方が変えた（または両方で新しく作った）— 混ぜる
    | 'newer-wins'      // 基準が無い — 新しいほう
    | 'delete-remote'   // 手元で消した — S3 でも消す
    | 'delete-local'    // S3 で消した — 手元でも消す
    | 'forget';         // 両方で消した — 基準から外す

interface Item {
    relPath: string;
    key: string;
    kind: MergeKind;
    /** 手元の絶対パス（note の外を指さないことを確かめたもの） */
    abs: string;
    local: LocalState | null;
    remote: S3ObjectEntry | null;
    entry: BaseEntry | undefined;
    /** 手元の中身の sha256（要るときに数える） */
    localHash?: string;
    op: Op;
    /**
     * 手元ではこの名前で別のファイル（大文字小文字・Unicode の正規化だけが違う名前 — case-insensitive な FS）を指す。手元に触る動き
     * （受け取る・混ぜる・手元で消す）はしない（resolveLocalAliases）
     */
    noLocal?: boolean;
}

function statLocal(abs: string): LocalState | null {
    try {
        const st = fs.lstatSync(abs);
        if (!st.isFile()) { return null; }
        return { abs, size: st.size, mtimeMs: st.mtimeMs, mtime: st.mtime };
    } catch {
        return null;
    }
}

function sameStat(a: LocalState | null, b: LocalState | null): boolean {
    if (!a || !b) { return a === b; }
    return a.size === b.size && a.mtimeMs === b.mtimeMs;
}

/** ファイルの sha256 と md5（md5 は基準が無いときに S3 の ETag と比べる — 1 部の PUT の ETag は中身の md5） */
async function hashFile(abs: string): Promise<{ sha256: string; md5: string }> {
    const sha = crypto.createHash('sha256');
    const md5 = crypto.createHash('md5');
    await new Promise<void>((resolve, reject) => {
        const rs = fs.createReadStream(abs);
        rs.on('data', (chunk) => { sha.update(chunk); md5.update(chunk); });
        rs.on('error', reject);
        rs.on('end', () => resolve());
    });
    return { sha256: sha.digest('hex'), md5: md5.digest('hex') };
}

/** 1 部の PUT の ETag の形（32 桁の 16 進）か。SSE-KMS・SSE-C の ETag も同じ形だが中身の md5 ではない（etagIsContentMd5） */
function isPlainMd5Etag(etag: string): boolean {
    return /^[0-9a-f]{32}$/.test(normalizeEtag(etag));
}

/**
 * S3 の ETag がその版の中身の md5 か（32 桁の 16 進で、SSE-S3 か暗号化なし — HeadObject で確かめる）。SSE-KMS・SSE-C・multipart・
 * 確かめられない（判定のあとに変わった・HeadObject が断られた）は false（md5 が違っても中身が違うとは言えない）
 */
async function etagIsContentMd5(ctx: EngineContext, item: Item): Promise<boolean> {
    const r = item.remote;
    if (!r || !isPlainMd5Etag(r.etag)) { return false; }
    let h;
    try {
        h = await headObject(ctx.s3, ctx.bucket, item.key);
    } catch {
        return false;
    }
    if (!h || normalizeEtag(h.etag) !== normalizeEtag(r.etag) || h.sseCustomerAlgorithm) { return false; }
    return !h.serverSideEncryption || h.serverSideEncryption === 'AES256';
}

/** 手元が基準から変わったか（大きさ・mtime が同じなら読まない。違えば sha256 で比べる） */
async function localChanged(item: Item): Promise<boolean> {
    const l = item.local, e = item.entry;
    if (!l || !e) { return true; }
    if (l.size !== e.size) { return true; }
    if (l.mtimeMs === e.mtimeMs) { return false; }
    if (item.localHash === undefined) { item.localHash = (await hashFile(l.abs)).sha256; }
    return item.localHash !== e.hash;
}

function remoteChanged(item: Item): boolean {
    const r = item.remote, e = item.entry;
    if (!r || !e) { return true; }
    return normalizeEtag(r.etag) !== normalizeEtag(e.etag);
}

/** 基準を使う判定（spec D2 / D4 の表） */
async function decide(item: Item, base: SyncBaseSession | null): Promise<Op> {
    const L = !!item.local, R = !!item.remote;
    if (!base || !base.hadBase || (!item.entry && !base.established)) {
        // 基準なし（初めての同期・基準を消した・初めての同期が途中で落ちた分）: newer-wins、消さない
        if (L && R) { return 'newer-wins'; }
        if (L) { return 'upload'; }
        if (R) { return 'download'; }
        return 'noop';
    }
    if (!item.entry) {
        // 前回の同期のあとに作った
        if (L && R) { return 'merge'; }
        if (L) { return 'upload'; }
        if (R) { return 'download'; }
        return 'noop';
    }
    if (!L && !R) { return 'forget'; }
    const rc = remoteChanged(item);
    if (L && R) {
        const lc = await localChanged(item);
        if (lc && rc) { return 'merge'; }
        if (lc) { return 'upload'; }
        if (rc) { return 'download'; }
        return 'noop';
    }
    if (R) {
        // 手元で消した。S3 が変えていなければ S3 でも消す（変えていれば残す — 写し戻す）
        return rc ? 'download' : 'delete-remote';
    }
    // S3 で消した。手元が変えていなければ手元でも消す（変えていれば残す — 写し戻す）
    return (await localChanged(item)) ? 'upload' : 'delete-local';
}

/** 手元のファイルを書く・消す動き */
function touchesLocal(op: Op): boolean {
    return op === 'download' || op === 'merge' || op === 'newer-wins' || op === 'delete-local';
}

// ────────────────────────────────────────────────
// 手元のファイル
// ────────────────────────────────────────────────

/** 同期の一時ファイル（同じフォルダに作って rename する — 名前は SYNC_TMP_RE） */
function tempPathFor(target: string): string {
    return path.join(path.dirname(target), `.fractal-sync-${crypto.randomBytes(6).toString('hex')}.tmp`);
}

/** 同期の一時ファイルを消す（rename の前に失敗したもの — DOD-24: ユーザーの文書でない） */
function removeTemp(tmpPath: string): void {
    if (!SYNC_TMP_RE.test(path.basename(tmpPath))) { return; }
    try { fs.unlinkSync(tmpPath); } catch { /* もう無い */ }
}

/** tmp を target に置き換える（Windows で開かれていて rename できなければ中身を写す） */
function replaceWithTemp(tmp: string, target: string): void {
    try {
        fs.renameSync(tmp, target);
    } catch (e: unknown) {
        const code = (e as { code?: string })?.code;
        if (process.platform === 'win32' && (code === 'EPERM' || code === 'EBUSY' || code === 'EACCES')) {
            try {
                fs.copyFileSync(tmp, target);
            } finally {
                removeTemp(tmp);
            }
            return;
        }
        removeTemp(tmp);
        throw e;
    }
}

/**
 * 手元へ書く（tmp に書いて rename）。expected = 判定したときの手元の状態（null = 無かった）。書く直前に変わっていれば
 * LocalChangedError（同期の間に別のアプリが書いた — 上書きしない）。symlink・フォルダには書かない
 */
function writeLocalGuarded(item: Item, content: Buffer, expected: LocalState | null): void {
    const target = item.abs;
    fs.mkdirSync(path.dirname(target), { recursive: true });
    const tmp = tempPathFor(target);
    fs.writeFileSync(tmp, content, { flag: 'wx' });
    commitTemp(item, tmp, expected);
}

/** 書いた tmp を置く（書く直前の確かめ — writeLocalGuarded と S3 から受け取ったファイルで同じ） */
function commitTemp(item: Item, tmp: string, expected: LocalState | null): void {
    let st: fs.Stats | null = null;
    try { st = fs.lstatSync(item.abs); } catch { st = null; }
    if (st && !st.isFile()) {
        removeTemp(tmp);
        throw new UnsafeLocalPathError(item.relPath);
    }
    const now = st ? { abs: item.abs, size: st.size, mtimeMs: st.mtimeMs, mtime: st.mtime } : null;
    if (!sameStat(now, expected)) {
        removeTemp(tmp);
        throw new LocalChangedError(item.relPath);
    }
    replaceWithTemp(tmp, item.abs);
}

/** 手元の名前が symlink・フォルダ（書かない・消さない） */
class UnsafeLocalPathError extends Error {
    constructor(public readonly relPath: string) {
        super(`Not a regular file: ${relPath}`);
        this.name = 'UnsafeLocalPathError';
    }
}

function pad2(n: number): string {
    return String(n).padStart(2, '0');
}

function localDate(d: Date): string {
    return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

/** relPath の拡張子の前に文字を入れる（a/b.png + '~2' → a/b~2.png。拡張子の無い・. で始まる名前は後ろに） */
function insertBeforeExt(relPath: string, insert: string): string {
    const slash = relPath.lastIndexOf('/');
    const dir = slash >= 0 ? relPath.slice(0, slash + 1) : '';
    const name = relPath.slice(slash + 1);
    const dot = name.lastIndexOf('.');
    if (dot <= 0) { return dir + name + insert; }
    return dir + name.slice(0, dot) + insert + name.slice(dot);
}

/** S3 の同期のゴミ箱の key（`<prefix>.fractal-trash/<YYYY-MM-DD>/<relPath>` — 同じ日の 2 つ目からは `~N`） */
export function syncTrashKey(prefix: string, relPath: string, now: Date, attempt: number): string {
    const rel = attempt > 0 ? insertBeforeExt(relPath, `~${attempt}`) : relPath;
    return `${prefix}${SYNC_TRASH_DIR}/${localDate(now)}/${rel}`;
}

/** 競合の写しの名前（`<名前> (<語> <YYYY-MM-DD HHmm>)<拡張子>` — 使われていれば ' 2'、' 3'…） */
export function conflictCopyRelPath(relPath: string, label: string, now: Date, taken: (rel: string) => boolean): string {
    const stamp = `${localDate(now)} ${pad2(now.getHours())}${pad2(now.getMinutes())}`;
    for (let n = 1; n < 1000; n++) {
        const rel = insertBeforeExt(relPath, ` (${label} ${stamp}${n > 1 ? ' ' + n : ''})`);
        if (!taken(rel)) { return rel; }
    }
    return insertBeforeExt(relPath, ` (${label} ${now.getTime()})`);
}

// ────────────────────────────────────────────────
// 名前の確かめ（別の書き方の key・この OS で使えない名前）
// ────────────────────────────────────────────────

const WINDOWS_RESERVED = /^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(\..*)?$/i;

/**
 * 手元のファイルの名前としてそのまま使える relPath か。別の書き方（`a//b.md`・`a/./b.md`・`a/../b.md`・先頭の `/`）は、手元では
 * 別の key と同じファイルになる（受け取ると片方で片方を上書きする）ので使わない。Windows では `\`・`:`（代替データストリーム）など
 * 使えない文字・末尾の `.` と空白（落とされて別の名前と同じになる）・予約された名前（CON・NUL…）も使わない
 */
export function isCanonicalRelPath(rel: string): boolean {
    if (!rel || rel.includes('\0') || rel.startsWith('/') || rel.endsWith('/')) { return false; }
    const parts = rel.split('/');
    if (parts.some((p) => p === '' || p === '.' || p === '..')) { return false; }
    if (process.platform === 'win32') {
        if (/[\\:*?"<>|\x00-\x1f]/.test(rel)) { return false; }
        if (parts.some((p) => /[. ]$/.test(p) || WINDOWS_RESERVED.test(p))) { return false; }
    }
    return true;
}

// ────────────────────────────────────────────────
// 大文字小文字だけが違う名前（case-insensitive な FS — macOS・Windows の既定）
// ────────────────────────────────────────────────

/** 名前の比べ方（大文字小文字・Unicode の正規化を同じとみなす） */
function foldName(rel: string): string {
    return rel.normalize('NFC').toLowerCase();
}

function swapCase(s: string): string {
    let out = '';
    for (const c of s) { const l = c.toLowerCase(); out += c === l ? c.toUpperCase() : l; }
    return out;
}

/**
 * dir で大文字小文字だけが違う名前が同じファイルになるかを、一時ファイル（同期しない名前 — 確かめたらすぐ消す）で確かめる。
 * 書けなければ「なる」とみなす（同じファイルになりうる名前を飛ばす側に倒す）
 */
export function probeCaseInsensitive(dir: string): boolean {
    const name = `.fractal-sync-${crypto.randomBytes(6).toString('hex')}.tmp`;
    const p = path.join(dir, name);
    try {
        fs.writeFileSync(p, '', { flag: 'wx' });
    } catch {
        return true;
    }
    try {
        return fs.existsSync(path.join(dir, name.toUpperCase()));
    } finally {
        removeTemp(p);
    }
}

/** note のフォルダで大文字小文字だけが違う名前が同じファイルになるか（手元のファイルで確かめ、使えるものが無ければ一時ファイルで） */
function detectCaseInsensitive(root: string, localFiles: Map<string, FileInfo>): boolean {
    for (const rel of localFiles.keys()) {
        const swapped = swapCase(rel);
        if (swapped === rel) { continue; }
        const a = path.join(root, ...rel.split('/'));
        const b = path.join(root, ...swapped.split('/'));
        if (!fs.existsSync(a)) { continue; }
        return sameLocalFile(a, b);
    }
    return probeCaseInsensitive(root);
}

/** 手元で同じファイルになる名前の組の鍵（macOS は Unicode の正規化を同じとみなす FS・caseInsensitive なら大文字小文字も） */
export function localNameIdentity(rel: string, caseInsensitive: boolean): string {
    const n = process.platform === 'darwin' ? rel.normalize('NFC') : rel;
    return caseInsensitive ? n.toLowerCase() : n;
}

/** 手元では同じファイルになる 2 つ以上の名前（どれも受け取ると片方で片方を上書きする — 全部飛ばす） */
export function collidingLocalNames(relPaths: Iterable<string>, caseInsensitive: boolean): Set<string> {
    const groups = new Map<string, string[]>();
    for (const rel of relPaths) {
        const k = localNameIdentity(rel, caseInsensitive);
        const g = groups.get(k);
        if (g) { g.push(rel); } else { groups.set(k, [rel]); }
    }
    const out = new Set<string>();
    for (const g of groups.values()) { if (g.length > 1) { for (const r of g) { out.add(r); } } }
    return out;
}

/** 2 つのパスが手元の同じファイルか（inode。inode の無いファイルシステムでは大きさと mtime） */
function sameLocalFile(a: string, b: string): boolean {
    try {
        const x = fs.lstatSync(a), y = fs.lstatSync(b);
        if (!x.isFile() || !y.isFile()) { return false; }
        if (x.ino && y.ino) { return x.ino === y.ino && x.dev === y.dev; }
        return x.size === y.size && x.mtimeMs === y.mtimeMs;
    } catch {
        return false;
    }
}

function parentOf(rel: string): string {
    const i = rel.lastIndexOf('/');
    return i >= 0 ? rel.slice(0, i) : '';
}

/** 大文字小文字だけ違う名前へ付け直す。本当にその名前になったか（親のフォルダの中の名前）まで確かめる */
function renameCaseOnly(root: string, from: string, to: string): boolean {
    const a = safeResolveUnderFolderRoot(root, from);
    const b = safeResolveUnderFolderRoot(root, to);
    if (!a || !b) { return false; }
    try {
        fs.renameSync(a, b);
        return fs.readdirSync(path.dirname(b)).includes(path.basename(b));
    } catch {
        return false;
    }
}

interface LocalAliases {
    /** 手元に触らずに飛ばす名前 */
    skip: Set<string>;
    /** S3 の側だけを扱う名前（手元で付け直した元の名前 — 手元に触る動きはしない） */
    remoteOnly: Set<string>;
    /** 手元では消さない名前（大文字小文字だけが違う名前が S3 か基準にある） */
    keepLocal: Set<string>;
}

/**
 * S3・基準の名前のうち、手元では大文字小文字（・Unicode の正規化）だけが違う別の名前のファイルを指すもの（walkLocalDir には無いが
 * 開ける）を調べる。そのまま扱うと、その名前で受け取る・消すことが手元の別の名前のファイルを書き換える・消す。
 *  - ほかの場所が名前の大文字小文字だけを付け直した（S3 には新しい名前だけ・基準には手元の名前だけ）→ 手元の名前もそろえる
 *  - ここで付け直した（S3 と基準には元の名前だけ）→ 元の名前は S3 の側だけを扱う（S3 で消す）。新しい名前は送る
 *  - それ以外（S3 に両方ある・分からない）→ その名前は飛ばし、手元の名前では消さない
 */
function resolveLocalAliases(
    root: string,
    relPaths: Iterable<string>,
    localFiles: Map<string, FileInfo>,
    s3Map: Map<string, S3ObjectEntry>,
    base: SyncBaseSession | null,
    onLocalWrite?: (relPath: string) => void,
): LocalAliases {
    const out: LocalAliases = { skip: new Set(), remoteOnly: new Set(), keepLocal: new Set() };
    const byFold = new Map<string, string[]>();
    for (const w of localFiles.keys()) {
        const k = foldName(w);
        const list = byFold.get(k);
        if (list) { list.push(w); } else { byFold.set(k, [w]); }
    }
    const renamedFrom = new Set<string>();
    for (const v of Array.from(relPaths)) {
        if (localFiles.has(v) || renamedFrom.has(v) || isSyncExcluded(v)) { continue; }
        const candidates = byFold.get(foldName(v));
        if (!candidates) { continue; }
        const absV = safeResolveUnderFolderRoot(root, v);
        if (!absV || !fs.existsSync(absV)) { continue; }   // case-sensitive な FS — 別のファイル
        const w = candidates.find((x) => {
            const absX = safeResolveUnderFolderRoot(root, x);
            return !!absX && sameLocalFile(absX, absV);
        });
        if (!w) { continue; }
        const established = !!(base && base.established);
        if (established && s3Map.has(v) && !s3Map.has(w) && base!.get(w) && !base!.get(v)
            && parentOf(v) === parentOf(w) && renameCaseOnly(root, w, v)) {
            // ほかの場所がファイルの名前の大文字小文字だけを付け直した → 手元もそろえる（同じファイルの名前だけ。フォルダの部分が
            // 違うときは付け直さない — ファイルの名前を変えても親のフォルダの名前は変わらず、2 台の間で付け直しをくり返す）
            const info = localFiles.get(w)!;
            localFiles.delete(w);
            localFiles.set(v, info);
            candidates.splice(candidates.indexOf(w), 1, v);
            renamedFrom.add(w);
            notifyLocalWrite(onLocalWrite, w);
            notifyLocalWrite(onLocalWrite, v);
            continue;
        }
        if (established && base!.get(v) && !base!.get(w) && !s3Map.has(w)) {
            out.remoteOnly.add(v);   // ここで付け直した — 元の名前は S3 で消す（手元の新しい名前のファイルには触らない）
        } else {
            out.skip.add(v);
        }
        out.keepLocal.add(w);
    }
    return out;
}

// ────────────────────────────────────────────────
// エンジン
// ────────────────────────────────────────────────

/**
 * S3 prefix 配下と local folder を、同期の基準で混ぜて双方向に同期する（ファイルの判定は冒頭のコメント）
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
    const base = opts.base || null;
    const now = opts.now || (() => new Date());
    const label = opts.conflictLabel || 'conflict';
    const root = path.resolve(localFolderPath);
    // note のフォルダが無い（外付けのディスクを外した等）と手元で全部消したように見える — 同期しない
    if (!fs.existsSync(root) || !fs.statSync(root).isDirectory()) {
        throw new Error(`Local folder not found: ${root}`);
    }

    const result: SyncDirectoryResult = {
        uploaded: 0, downloaded: 0, skipped: 0, merged: 0, keptBoth: 0, deleted: 0, deleteFailed: 0,
        keptBothFiles: [], deleteFailedFiles: [], trashedKeys: [], usedBase: !!(base && base.established), unsafeSkipped: [],
        caseSkipped: [], unreadableSkipped: [], busySkipped: [], deletedFiles: [], deletesDeclined: 0, deferredSkipped: [],
    };

    // 手元を先に読む。note のフォルダ自体が読めなければ（権限・中身の無いマウントポイント）全部「手元で消した」に見える — 止める
    const unreadable: string[] = [];
    const localFiles = walkLocalDir(root, unreadable);
    if (unreadable.includes('')) { throw new LocalFolderUnreadableError(root); }
    // 読めなかったフォルダ（末尾 /）・ファイルの中は、手元の様子が分からない — 消す・書く・基準を変えることをしない
    const isUnreadable = (rel: string): boolean => unreadable.some((u) => (u.endsWith('/') ? rel.startsWith(u) : rel === u));
    result.unreadableSkipped.push(...unreadable);

    // 同期のゴミ箱（<prefix>.fractal-trash/）は読み飛ばす（たまっても同期の一覧が増えない）
    const s3Objects = await listObjectsWithEtag(s3, bucket, s3Prefix, { skipPrefix: s3Prefix + SYNC_TRASH_DIR + '/' });

    // S3 key を s3Prefix からの相対 path に変換（同期のゴミ箱・フォルダの印は外す）
    const s3Map = new Map<string, S3ObjectEntry>();
    for (const obj of s3Objects) {
        if (!obj.key.startsWith(s3Prefix)) { continue; }
        const relPath = obj.key.substring(s3Prefix.length);
        if (isSyncExcluded(relPath)) { continue; }
        s3Map.set(relPath, obj);
    }

    const allRelPaths = new Set<string>([...s3Map.keys(), ...localFiles.keys(), ...(base && base.hadBase ? base.relPaths() : [])]);
    for (const rel of Array.from(allRelPaths)) { if (isUnreadable(rel)) { allRelPaths.delete(rel); } }
    const aliases = resolveLocalAliases(root, allRelPaths, localFiles, s3Map, base, opts.onLocalWrite);
    for (const rel of localFiles.keys()) { allRelPaths.add(rel); }   // 大文字小文字をそろえた名前
    // 手元にまだ無い S3 の名前のうち、手元では同じファイルになる 2 つ以上（Readme.md と readme.md）— どれも受け取ると片方で片方を上書きする
    const caseInsensitive = detectCaseInsensitive(root, localFiles);
    const colliding = collidingLocalNames(Array.from(s3Map.keys()).filter((rel) => !localFiles.has(rel) && !aliases.skip.has(rel)
        && !aliases.remoteOnly.has(rel) && !isSyncExcluded(rel) && isCanonicalRelPath(rel) && !isUnreadable(rel)), caseInsensitive);
    const items: Item[] = [];
    for (const relPath of allRelPaths) {
        if (isSyncExcluded(relPath)) {
            if (base && base.get(relPath)) { base.record(relPath, null); }   // 同期しないものの基準は持たない
            continue;
        }
        const abs = isCanonicalRelPath(relPath) ? safeResolveUnderFolderRoot(root, relPath) : null;
        if (!abs) {
            // note の外を指す key（`..`・絶対パス・note の外への symlink の先）・別の書き方の key（`a//b.md` — 手元では a/b.md と同じ
            // ファイル）・この OS で使えない名前は触らない
            result.unsafeSkipped.push(relPath);
            continue;
        }
        if (aliases.skip.has(relPath) || colliding.has(relPath)) {
            // 手元では大文字小文字だけが違う別の名前と同じファイル — 触らない
            result.caseSkipped.push(relPath);
            continue;
        }
        const lf = localFiles.get(relPath);
        const noLocal = aliases.remoteOnly.has(relPath);
        const item: Item = {
            relPath,
            key: s3Prefix + relPath,
            kind: mergeKindOf(relPath),
            abs,
            local: lf ? statLocal(abs) : null,
            remote: s3Map.get(relPath) || null,
            entry: base ? base.get(relPath) : undefined,
            op: 'noop',
            noLocal,
        };
        if (!lf && !noLocal && fs.existsSync(abs) && !statLocal(abs)) {
            // 手元のその名前が symlink・フォルダ（walkLocalDir は数えない）— 書かない・消さない
            result.unsafeSkipped.push(relPath);
            continue;
        }
        item.op = await decide(item, base);
        if (item.op === 'delete-local' && aliases.keepLocal.has(relPath)) { item.op = 'noop'; }
        if (item.op !== 'noop' && opts.skip && opts.skip(relPath)) {
            // 呼ぶ側が飛ばすと決めた（自動同期: VS Code のエディタで保存していない文書 — 保存されたら次の同期）。送らない・受け取らない・
            // 消さない（基準は進めない）。items には残す（手元にあるので、下の「片側で全部消えた」に数える）
            item.op = 'noop';
            result.deferredSkipped.push(relPath);
        }
        if (noLocal && touchesLocal(item.op)) {
            result.caseSkipped.push(relPath);
            continue;
        }
        if (!lf && !noLocal && touchesLocal(item.op) && statLocal(abs)) {
            // 手元のその名前は、walkLocalDir に無い別の名前のファイル（大文字小文字・Unicode の書き方だけが違う）を指す — 書かない
            result.caseSkipped.push(relPath);
            continue;
        }
        items.push(item);
    }

    // 消すかどうかを決めていなかったもの（held）が両方にそろった（ほかで戻した — もう決めることが無い）・両方から消えた（forget が基準から外す）
    if (base) {
        for (const i of items) {
            if (i.entry && i.entry.held && i.local && i.remote) { base.markHeld(i.relPath, false); }
        }
    }

    // 消す前に確かめるのは、基準の中身のファイル（outline.note のほか — Fractal は開いている note の台帳をメモリから書き戻すので、フォルダを
    // 空にしても outline.note だけは残ることがある）が片側で全部消えた・outline.note が消えた・前の同期で「そのまま」にしたもの（held — 決める
    // まで続く: 止めた同期がほかの変更を送ると、次の同期では「全部消えた」に当たらなくなる）を消すときだけ（どこかで消えすぎた — 中身の無い
    // マウントポイント・外したディスク・S3 の prefix を空にした・場所の設定の間違い）。件数では確かめない（spec 20261211-1506-s3-auto-sync D5 /
    // ADR-0019 — まとめて消した画像などの正しい削除のたびに止めない。消したものは手元はゴミ箱・S3 はバージョンか .fractal-trash/ に残る）
    const delRemote = items.filter((i) => i.op === 'delete-remote');
    const delLocal = items.filter((i) => i.op === 'delete-local');
    const deletions = delRemote.concat(delLocal);
    if (opts.confirmDeletes && base && deletions.length > 0) {
        const content = items.filter((i) => i.entry && i.relPath !== LEDGER_REL);
        const goneLocally = content.length > 0 && content.every((i) => !i.local);
        const goneOnS3 = content.length > 0 && content.every((i) => !i.remote);
        const outline = deletions.some((i) => i.relPath === LEDGER_REL);
        const held = deletions.some((i) => !!(i.entry && i.entry.held));
        if (goneLocally || goneOnS3 || outline || held) {
            const answer = await opts.confirmDeletes({ goneLocally: delRemote.length, goneOnS3: delLocal.length });
            if (answer === 'delete') {
                for (const i of deletions) { base.markHeld(i.relPath, false); }   // 決めた（消せなかったものも、次は聞かずに試す）
            } else {
                for (const i of delRemote) { i.op = answer === 'restore' ? 'download' : 'noop'; }
                for (const i of delLocal) { i.op = answer === 'restore' ? 'upload' : 'noop'; }
                // 台帳（outline.note — 消えたものでないとき）: 中身が全部消えた側の outline.note は、Fractal が書き直したもの（無くなったファイルの
                // 項目を外した）かもしれない。「そのまま」なら送らない・受け取らない（項目の欠けた台帳をほかの端末へ広げない）。「戻す」なら残って
                // いる側の版にする（ファイルを戻しても、項目の欠けた台帳を送ると md の項目が戻らない）
                const ledger = items.find((i) => i.relPath === LEDGER_REL);
                if (ledger && (ledger.op === 'upload' || ledger.op === 'download' || ledger.op === 'merge' || ledger.op === 'newer-wins')) {
                    if (answer === 'skip') { ledger.op = 'noop'; }
                    else if (goneLocally && ledger.remote) { ledger.op = 'download'; }
                    else if (goneOnS3 && ledger.local) { ledger.op = 'upload'; }
                }
                if (answer === 'skip') {
                    result.deletesDeclined = deletions.length;
                    for (const i of deletions) { base.markHeld(i.relPath, true); }   // 決めるまで、次からの同期も消さずに確かめる
                }
            }
        }
    }

    const ctx: EngineContext = {
        s3, bucket, prefix: s3Prefix, root, base, now, label, result, s3Map, versioning: null, trash: opts.trash, reserved: new Set(),
        deleteDenied: false, background: !!opts.background, onLocalWrite: opts.onLocalWrite,
    };

    // 何もしない・基準から外すだけのもの（順に — 転送しない）
    for (const item of items) {
        if (item.op === 'noop') { result.skipped++; continue; }
        if (item.op === 'forget') { base?.record(item.relPath, null); result.skipped++; }
    }

    const work = items.filter((i) => i.op !== 'noop' && i.op !== 'forget');
    const total = work.length;
    let processed = 0;
    const runOne = async (item: Item): Promise<void> => {
        const action = await runItem(ctx, item);
        processed++;
        if (action) { onProgress?.({ processed, total, action, relPath: item.relPath }); }
    };
    // 台帳（outline.note）は、その回のほかのファイルがすべて済んでから（spec 20261211-1506-s3-auto-sync D4 — 2026-12-11 のレビュー）: 先に
    // 置くと、まだ届いていない md・.out の項目を、開いている画面の読み直し（syncStructureWithDisk）が台帳から外して書き戻し、次の同期が
    // それを S3 とほかの端末へ送る。途中で失敗したら置かない（runWithConcurrency は最初の失敗で止まる — 前の台帳のまま）
    await runWithConcurrency(work.filter((i) => i.relPath !== LEDGER_REL), TRANSFER_CONCURRENCY, runOne);
    for (const item of work) { if (item.relPath === LEDGER_REL) { await runOne(item); } }

    if (base) { base.markEstablished(); }
    return result;
}

interface EngineContext {
    s3: S3Client;
    bucket: string;
    prefix: string;
    /** note のフォルダ（path.resolve） */
    root: string;
    base: SyncBaseSession | null;
    now: () => Date;
    label: string;
    result: SyncDirectoryResult;
    s3Map: Map<string, S3ObjectEntry>;
    versioning: Promise<VersioningState> | null;
    trash?: (absPath: string) => Promise<void>;
    /** この同期で使うと決めた競合の写しの名前 */
    reserved: Set<string>;
    /** S3 で消す（写す）ことが権限で断られた — この同期のほかの削除は試さない（写しを増やさない） */
    deleteDenied: boolean;
    /** 自動同期（opts.background）: 同期の間に手元が変わったファイルは取り直さずに飛ばす */
    background: boolean;
    /** 同期が手元に書いた・消したファイル（opts.onLocalWrite） */
    onLocalWrite?: (relPath: string) => void;
}

/** 同期が手元に書いた・消したことを知らせる（知らせる側の失敗で同期を止めない） */
function notifyLocalWrite(onLocalWrite: ((relPath: string) => void) | undefined, relPath: string): void {
    if (!onLocalWrite) { return; }
    try { onLocalWrite(relPath); } catch { /* 数え方の都合 — 同期は続ける */ }
}

/**
 * 1 ファイルを同期する。断られた（条件付き書き込み 412 / 409・判定のあとに手元か S3 が変わった）ら取り直して判定し直す
 * （MAX_CONDITIONAL_RETRIES 回まで。自動同期で手元が変わったときは取り直さずに今回は飛ばす）。返り値 = 進捗に出す動き（何もしなかったら null）
 */
async function runItem(ctx: EngineContext, item: Item): Promise<SyncDirectoryProgress['action'] | null> {
    for (let attempt = 0; ; attempt++) {
        try {
            return await execute(ctx, item);
        } catch (err: unknown) {
            if (err instanceof UnsafeLocalPathError) {
                ctx.result.unsafeSkipped.push(item.relPath);
                return null;
            }
            // 取り直すのは、判定のあとに変わった・条件付きの書き込みが断られた・オブジェクトが無い（NoSuchBucket は含めない — そのまま知らせる）
            const retryable = err instanceof LocalChangedError || err instanceof RemoteChangedError
                || isPreconditionFailedError(err) || isNotFoundError(err);
            if (!retryable) { throw err; }
            if (ctx.background && err instanceof LocalChangedError) {
                // 自動同期（spec 20261211-1506 D4）: 手元が同期の間に変わった（使っている人が書いている）— 書かない・消さない。
                // その変更の知らせで、この同期のあとにもう一度数え始める（基準は進めない）
                ctx.result.busySkipped.push(item.relPath);
                return null;
            }
            if (attempt >= MAX_CONDITIONAL_RETRIES) {
                // 手元で書き換わり続けた（別のアプリが書いている）— このファイルだけ今回は飛ばす（基準は進めない）。S3 の側なら止めて知らせる
                if (err instanceof LocalChangedError) {
                    ctx.result.busySkipped.push(item.relPath);
                    return null;
                }
                throw new SyncRetryExhaustedError(item.relPath, err);
            }
            // 取り直して判定し直す
            const h = await headObject(ctx.s3, ctx.bucket, item.key);
            item.remote = h ? { key: item.key, etag: h.etag, size: h.size, lastModified: h.lastModified } : null;
            item.local = item.noLocal ? null : statLocal(item.abs);
            item.localHash = undefined;
            item.entry = ctx.base ? ctx.base.get(item.relPath) : undefined;
            item.op = await decide(item, ctx.base);
            if (item.noLocal && touchesLocal(item.op)) {
                ctx.result.caseSkipped.push(item.relPath);
                return null;
            }
        }
    }
}

/** 自動同期で今回は読まない新しいファイルか（mtime が BACKGROUND_FRESH_MS より新しい — 書いている途中・直後） */
function isFreshLocal(abs: string): boolean {
    const st = statLocal(abs);
    return !!st && Math.abs(Date.now() - st.mtimeMs) < BACKGROUND_FRESH_MS;
}

async function execute(ctx: EngineContext, item: Item): Promise<SyncDirectoryProgress['action'] | null> {
    if (ctx.background && (item.op === 'upload' || item.op === 'merge' || item.op === 'newer-wins') && isFreshLocal(item.abs)) {
        // 自動同期（D4・2026-12-11 のレビュー）: 手元を読む動きで、書いている途中かもしれないファイル — 今回は読まない（busySkipped）
        throw new LocalChangedError(item.relPath);
    }
    switch (item.op) {
        case 'noop':
            ctx.result.skipped++;
            return null;
        case 'forget':
            ctx.base?.record(item.relPath, null);
            ctx.result.skipped++;
            return null;
        case 'upload':
            await doUpload(ctx, item);
            ctx.result.uploaded++;
            return 'upload';
        case 'download':
            await doDownload(ctx, item);
            ctx.result.downloaded++;
            return 'download';
        case 'newer-wins':
            return doNewerWins(ctx, item);
        case 'merge':
            return doMerge(ctx, item);
        case 'delete-remote':
            return doDeleteRemote(ctx, item);
        case 'delete-local':
            return doDeleteLocal(ctx, item);
    }
}

/** 基準の 1 件（mergeable なら中身の写しも） */
function recordEntry(ctx: EngineContext, item: Item, entry: BaseEntry, content: Buffer | null): void {
    if (!ctx.base) { return; }
    const copy = item.kind !== 'binary' && content && content.length <= MAX_MERGE_BYTES ? content : undefined;
    ctx.base.record(item.relPath, entry, copy);
}

/** 両方が同じ中身 — 転送せずに基準だけ進める */
async function recordSame(ctx: EngineContext, item: Item, etag: string): Promise<void> {
    if (!ctx.base || !item.local) { return; }
    const content = item.kind !== 'binary' && item.local.size <= MAX_MERGE_BYTES ? fs.readFileSync(item.abs) : null;
    const hash = content ? sha256Hex(content) : (item.localHash ?? (await hashFile(item.abs)).sha256);
    recordEntry(ctx, item, { etag, hash, size: item.local.size, mtimeMs: item.local.mtimeMs }, content);
}

function writeCondition(item: Item): WriteCondition {
    return item.remote ? { ifMatch: item.remote.etag } : { ifNoneMatch: '*' };
}

/** 手元 → S3（条件付き）。mergeable は中身を読んで送る（基準の写しと同じ中身）、ほかはファイルを流す */
async function doUpload(ctx: EngineContext, item: Item): Promise<void> {
    const before = statLocal(item.abs);
    if (!before) { throw new LocalChangedError(item.relPath); }
    const cond = writeCondition(item);
    if (item.kind !== 'binary' && before.size <= MAX_MERGE_BYTES) {
        const content = fs.readFileSync(item.abs);
        if (ctx.background && (content.length !== before.size || !sameStat(statLocal(item.abs), before))) {
            // 自動同期（D4）: 読んでいる間に書き換わった（空・途中までの中身かもしれない）— 送らずに次の同期へ（busySkipped）
            throw new LocalChangedError(item.relPath);
        }
        const out = await putObjectConditional(ctx.s3, ctx.bucket, item.key, content, cond);
        const etag = out.etag || (await headObject(ctx.s3, ctx.bucket, item.key))?.etag || '';
        recordEntry(ctx, item, { etag, hash: sha256Hex(content), size: content.length, mtimeMs: before.mtimeMs }, content);
        return;
    }
    const out = await uploadFileConditional(ctx.s3, ctx.bucket, item.key, item.abs, cond);
    const etag = out.etag || (await headObject(ctx.s3, ctx.bucket, item.key))?.etag || '';
    // 送ったあとに手元が変わっていたら、送る前の mtime を基準にする（次の同期で手元の変更として送り直す）
    recordEntry(ctx, item, { etag, hash: out.sha256, size: out.size, mtimeMs: before.mtimeMs }, null);
}

/** S3 → 手元（判定したときの手元のまま — 変わっていれば上書きしない）。mtime を S3 の LastModified に揃える */
async function doDownload(ctx: EngineContext, item: Item): Promise<void> {
    const expected = item.local;
    fs.mkdirSync(path.dirname(item.abs), { recursive: true });
    const tmp = tempPathFor(item.abs);
    let meta;
    try {
        meta = await downloadObjectToFile(ctx.s3, ctx.bucket, item.key, tmp);
    } catch (e) {
        removeTemp(tmp);
        throw e;
    }
    if (!meta) { throw new RemoteChangedError(item.relPath); }   // 判定のあとに S3 で消えた
    let content: Buffer | null = null;
    if (item.kind !== 'binary' && meta.size <= MAX_MERGE_BYTES) { content = fs.readFileSync(tmp); }
    try {
        fs.utimesSync(tmp, meta.lastModified, meta.lastModified);
    } catch { /* mtime を揃えられなくても致命的でない */ }
    commitTemp(item, tmp, expected);
    notifyLocalWrite(ctx.onLocalWrite, item.relPath);
    const st = statLocal(item.abs);
    recordEntry(ctx, item, { etag: meta.etag, hash: meta.sha256, size: meta.size, mtimeMs: st ? st.mtimeMs : 0 }, content);
}

/** 基準が無い: ETag が手元の md5 と同じなら何もしない（基準だけ）、違えば newer-wins */
async function doNewerWins(ctx: EngineContext, item: Item): Promise<SyncDirectoryProgress['action'] | null> {
    const L = item.local!, R = item.remote!;
    if (isPlainMd5Etag(R.etag) && L.size === R.size) {
        const h = await hashFile(item.abs);
        item.localHash = h.sha256;
        // 同じなら同じ中身（SSE-KMS の md5 でない ETag が偶然手元の md5 と同じになることはない）
        if (h.md5 === normalizeEtag(R.etag)) {
            await recordSame(ctx, item, R.etag);
            ctx.result.skipped++;
            return null;
        }
    }
    const s3Info: FileInfo = { mtime: R.lastModified, size: R.size };
    const localInfo: FileInfo = { mtime: L.mtime, size: L.size };
    const d = decideSyncDirection(s3Info, localInfo);
    if (d === 'upload') {
        await doUpload(ctx, item);
        ctx.result.uploaded++;
        return 'upload';
    }
    if (d === 'download') {
        await doDownload(ctx, item);
        ctx.result.downloaded++;
        return 'download';
    }
    // 同じ大きさ・mtime が近い（前の版が同期した — mtime を S3 に揃えてある）。ETag が中身の md5（SSE-S3・暗号化なし）で違うなら中身が
    // 違う — 基準にせず（次の同期で両方を混ぜる）。md5 でない ETag（multipart・SSE-KMS・SSE-C）なら今までの newer-wins と同じく
    // 同じとみなして基準にする（基準にしないと、次の同期で同じ中身の画像に競合の写しを作る）
    if (!(await etagIsContentMd5(ctx, item))) { await recordSame(ctx, item, R.etag); }
    ctx.result.skipped++;
    return null;
}

/** 行の最長共通部分列を基準にする（両方で新しく作った md — 同じ行は 1 つに、違う所は両方残す） */
function commonLinesBase(a: Buffer, b: Buffer): Buffer | null {
    const x = a.toString('utf8').replace(/\r\n/g, '\n').split('\n');
    const y = b.toString('utf8').replace(/\r\n/g, '\n').split('\n');
    if (x.length * y.length > 4_000_000) { return null; }
    const n = x.length, m = y.length;
    const w = m + 1;
    const L = new Uint32Array((n + 1) * w);
    for (let i = n - 1; i >= 0; i--) {
        for (let j = m - 1; j >= 0; j--) {
            L[i * w + j] = x[i] === y[j] ? L[(i + 1) * w + j + 1] + 1 : Math.max(L[(i + 1) * w + j], L[i * w + j + 1]);
        }
    }
    const out: string[] = [];
    let i = 0, j = 0;
    while (i < n && j < m) {
        if (x[i] === y[j]) { out.push(x[i]); i++; j++; }
        else if (L[(i + 1) * w + j] >= L[i * w + j + 1]) { i++; }
        else { j++; }
    }
    return Buffer.from(out.join('\n'), 'utf8');
}

/**
 * 両方が変えた（両方で新しく作った）: 同じ中身なら基準だけ。違えば 3-way で混ぜ、S3 へ条件付きで送ってから手元へ書く。
 * 混ぜられないものは競合の写しで両方残す
 */
async function doMerge(ctx: EngineContext, item: Item): Promise<SyncDirectoryProgress['action'] | null> {
    const before = statLocal(item.abs);
    if (!before) { throw new LocalChangedError(item.relPath); }
    const mergeable = item.kind !== 'binary' && before.size <= MAX_MERGE_BYTES && (item.remote?.size ?? 0) <= MAX_MERGE_BYTES;
    if (!mergeable) {
        // 両方で同じ中身にした（同じ画像を置いた・大文字小文字だけを付け直した）なら何もしない（基準だけ進める）
        const same = await sameAsRemote(ctx, item, before);
        if (same) {
            recordEntry(ctx, item, { etag: same.etag, hash: same.sha256, size: before.size, mtimeMs: before.mtimeMs }, null);
            ctx.result.skipped++;
            return null;
        }
        return keepBoth(ctx, item, before);
    }

    const ours = fs.readFileSync(item.abs);
    if (ctx.background && (ours.length !== before.size || !sameStat(statLocal(item.abs), before))) {
        // 自動同期（D4）: 読んでいる間に書き換わった（途中までの中身かもしれない）— 混ぜずに次の同期へ（busySkipped）
        throw new LocalChangedError(item.relPath);
    }
    const remote = await getObjectBuffer(ctx.s3, ctx.bucket, item.key, MAX_MERGE_BYTES);
    if (!remote) { throw new RemoteChangedError(item.relPath); }
    const oursHash = sha256Hex(ours);
    if (oursHash === sha256Hex(remote.body)) {
        // 両方で同じに変えた — 何もしない（基準だけ進める）
        recordEntry(ctx, item, { etag: remote.etag, hash: oursHash, size: ours.length, mtimeMs: before.mtimeMs }, ours);
        ctx.result.skipped++;
        return null;
    }
    // 基準の中身が無い（両方で新しく作った・ゴミ箱から戻した・写しが無い / 壊れた）: md は行の共通部分を基準にする（同じ行は 1 つに、
    // 違う所は両方残す）。.out・outline.note・.canvas は mergeFileContents が両方の同じ所を基準にする
    let baseContent: Buffer | null = ctx.base ? ctx.base.readCopy(item.entry) : null;
    if (!baseContent && item.kind === 'md') { baseContent = commonLinesBase(ours, remote.body); }
    const merged = mergeFileContents(item.kind, baseContent, ours, remote.body, item.relPath);
    if (!merged) { return keepBoth(ctx, item, before); }

    // 自動同期（D4・2026-12-11 のレビュー）: 送る直前にも手元を確かめる — 読んだあとに使う人が書いた（打っている）なら、S3 にも手元にも
    // 書かずに次の同期へ（busySkipped — その変更の知らせで次の同期が始まる）
    if (ctx.background && !sameStat(statLocal(item.abs), before)) { throw new LocalChangedError(item.relPath); }
    // S3 へ（読んだ版と同じときだけ — 断られたら取り直して混ぜ直す）
    const out = await putObjectConditional(ctx.s3, ctx.bucket, item.key, merged.content, { ifMatch: remote.etag });
    const etag = out.etag || (await headObject(ctx.s3, ctx.bucket, item.key))?.etag || '';
    const mergedHash = sha256Hex(merged.content);
    // 手元へ（読んだときのままなら混ぜた中身。その間に変わっていたら、その変更を混ぜた中身に重ねる）
    let wrote = false;
    try {
        writeLocalGuarded(item, merged.content, before);
        wrote = true;
        notifyLocalWrite(ctx.onLocalWrite, item.relPath);
    } catch (e) {
        if (!(e instanceof LocalChangedError)) { throw e; }
        const now = statLocal(item.abs);
        if (now && !ctx.background) {
            const latest = fs.readFileSync(item.abs);
            const again = mergeFileContents(item.kind, ours, latest, merged.content, item.relPath);
            if (again) {
                try {
                    writeLocalGuarded(item, again.content, now);
                    wrote = true;
                    notifyLocalWrite(ctx.onLocalWrite, item.relPath);
                } catch { /* 書き続けられている — 基準は進めない */ }
            }
        }
        if (ctx.background && !wrote) {
            // 自動同期（D4）: 混ぜた版は S3 へ送ったが、そのあと手元が書き換わった（使う人が打った）— 手元には書かずに次の同期へ。基準は
            // 「混ぜたときの手元の中身（ours）」にする（etag は混ぜる前の S3 の版 — S3 の混ぜた版を「S3 が変えた」と数える）。次の同期は ours
            // から、手元のその後の変更と S3 の混ぜた版（ours + 相手の変更）を混ぜる。基準を進めないと、古い基準から混ぜ直して、両方残した衝突の
            // 所の手元の行が二重になり、両方残したことを 2 回知らせる（2026-12-11 のレビュー）
            ctx.result.busySkipped.push(item.relPath);
            recordEntry(ctx, item, { etag: remote.etag, hash: oursHash, size: ours.length, mtimeMs: -1 }, ours);
            countMerged(ctx, item, merged.conflicts);
            return 'merge';
        }
        if (wrote) {
            // 手元 = 混ぜた中身 + その後の変更。基準は S3 の版（次の同期で手元の変更として送る）
            recordEntry(ctx, item, { etag, hash: mergedHash, size: merged.content.length, mtimeMs: -1 }, merged.content);
            countMerged(ctx, item, merged.conflicts);
            return 'merge';
        }
        // 手元へ書けない — 基準は進めない（次の同期でもう一度混ぜる）
        countMerged(ctx, item, merged.conflicts);
        return 'merge';
    }
    const st = statLocal(item.abs);
    recordEntry(ctx, item, { etag, hash: mergedHash, size: merged.content.length, mtimeMs: st ? st.mtimeMs : -1 }, merged.content);
    countMerged(ctx, item, merged.conflicts);
    return 'merge';
}

/**
 * 手元と S3 が同じ中身か（混ぜない種類 — 画像など）。手元の md5 が ETag と同じなら同じ。違っても、ETag が中身の md5 と言えない
 * （SSE-KMS・SSE-C・multipart — etagIsContentMd5）なら S3 の版を一時ファイルに受け取って sha256 で比べる。同じなら S3 の ETag と
 * sha256、違えば null
 */
async function sameAsRemote(ctx: EngineContext, item: Item, before: LocalState): Promise<{ etag: string; sha256: string } | null> {
    const r = item.remote;
    if (!r || r.size !== before.size) { return null; }
    const h = await hashFile(item.abs);
    if (isPlainMd5Etag(r.etag) && h.md5 === normalizeEtag(r.etag)) { return { etag: r.etag, sha256: h.sha256 }; }
    if (await etagIsContentMd5(ctx, item)) { return null; }
    const tmp = tempPathFor(item.abs);
    try {
        const meta = await downloadObjectToFile(ctx.s3, ctx.bucket, item.key, tmp);
        return meta && meta.sha256 === h.sha256 ? { etag: meta.etag, sha256: h.sha256 } : null;
    } finally {
        removeTemp(tmp);
    }
}

function countMerged(ctx: EngineContext, item: Item, conflicts: number): void {
    if (conflicts > 0) {
        ctx.result.keptBoth++;
        ctx.result.keptBothFiles.push(item.relPath);
    } else {
        ctx.result.merged++;
    }
}

/**
 * 混ぜられない（画像など・壊れた JSON）: 手元の版を競合の写しにして両方に置き、元の名前は S3 の版にする
 * （先に S3 に上がった版は他の場所がもう見ている）。
 * 順番: 1) 手元の版を同期の一時ファイル（同期しない名前）へ写す → 2) 元の名前を S3 の版にする（判定したときの手元のままのときだけ）
 * → 3) 一時ファイルを競合の写しの名前にする → 4) 写しを S3 へ送る。2 までに失敗した（手元が書き換わった — 取り直す）ら一時ファイルを
 * 消すだけ（写しの名前も S3 もまだ触っていない — 取り直すたびに写しが増えない）
 */
async function keepBoth(ctx: EngineContext, item: Item, before: LocalState): Promise<SyncDirectoryProgress['action']> {
    // 1) 手元の版を一時ファイルへ。読んだときのままか確かめる
    const tmp = tempPathFor(item.abs);
    fs.copyFileSync(item.abs, tmp, fs.constants.COPYFILE_EXCL);
    const kept = statLocal(tmp);
    if (!sameStat(statLocal(item.abs), before) || !kept || kept.size !== before.size) {
        removeTemp(tmp);
        throw new LocalChangedError(item.relPath);
    }
    // 2) 元の名前は S3 の版に（判定したときの手元のままなら — 変わっていれば LocalChangedError で取り直す）
    let fresh;
    try {
        fresh = await headObject(ctx.s3, ctx.bucket, item.key);
        if (fresh) {
            item.remote = { key: item.key, etag: fresh.etag, size: fresh.size, lastModified: fresh.lastModified };
            await doDownload(ctx, { ...item, local: before });
        }
    } catch (e) {
        removeTemp(tmp);
        throw e;
    }
    if (!fresh) {
        // S3 で消えていた — もう衝突していない。手元の版を元の名前のまま送り直す（消さない側に倒す）
        removeTemp(tmp);
        await doUpload(ctx, { ...item, remote: null });
        ctx.result.uploaded++;
        return 'upload';
    }
    ctx.result.downloaded++;
    // 3) 一時ファイルを競合の写しの名前に（まだ無い名前）
    const taken = (rel: string): boolean => {
        if (ctx.reserved.has(rel) || ctx.s3Map.has(rel)) { return true; }
        const abs = safeResolveUnderFolderRoot(ctx.root, rel);
        if (!abs) { return true; }
        try { fs.lstatSync(abs); return true; } catch { return false; }
    };
    const copyRel = conflictCopyRelPath(item.relPath, ctx.label, ctx.now(), taken);
    ctx.reserved.add(copyRel);
    const copyAbs = safeResolveUnderFolderRoot(ctx.root, copyRel);
    if (!copyAbs) {
        removeTemp(tmp);
        throw new UnsafeLocalPathError(item.relPath);
    }
    placeTempAs(tmp, copyAbs);
    notifyLocalWrite(ctx.onLocalWrite, copyRel);
    const copied = statLocal(copyAbs);
    // 4) 写しを S3 へ（まだ無いときだけ）
    const copyItem: Item = { ...item, relPath: copyRel, key: ctx.prefix + copyRel, abs: copyAbs, local: copied, remote: null, entry: undefined, op: 'upload' };
    await doUpload(ctx, copyItem);
    ctx.result.uploaded++;
    ctx.result.keptBoth++;
    ctx.result.keptBothFiles.push(item.relPath);
    return 'merge';
}

/** 同期の一時ファイルを、まだ無い名前 dest に置く（hard link・できない FS では写す。先にあれば EEXIST）。一時ファイルは消す */
function placeTempAs(tmp: string, dest: string): void {
    try {
        try {
            fs.linkSync(tmp, dest);
        } catch (e: unknown) {
            if ((e as { code?: string })?.code === 'EEXIST') { throw e; }
            fs.copyFileSync(tmp, dest, fs.constants.COPYFILE_EXCL);
        }
    } finally {
        removeTemp(tmp);
    }
}

/**
 * 手元で消した: S3 でも消す（バージョニングが無ければ .fractal-trash/<日付>/ へ写してから）。消せなければ（権限が無い・ゴミ箱の名前が
 * 尽きた・5 GiB を超えて写せない）消さずに知らせる。写したあとに消すことだけ断られたら、写した先を基準に覚える（次の同期は写し直さない）。
 * 権限で断られたら、この同期のほかの削除は試さない
 */
async function doDeleteRemote(ctx: EngineContext, item: Item): Promise<SyncDirectoryProgress['action'] | null> {
    if (ctx.deleteDenied) {
        ctx.result.deleteFailed++;
        ctx.result.deleteFailedFiles.push(item.relPath);
        return null;
    }
    if (!ctx.versioning) { ctx.versioning = getBucketVersioningState(ctx.s3, ctx.bucket); }
    const versioning = await ctx.versioning;
    const when = ctx.now();
    const r = await removeSyncedObject(ctx.s3, ctx.bucket, item.key, {
        etag: item.entry!.etag,
        versioning,
        trashKey: (attempt) => syncTrashKey(ctx.prefix, item.relPath, when, attempt),
        size: item.remote?.size,
        trashedTo: item.entry!.trashedTo,
    });
    if (r.removed) {
        ctx.base?.record(item.relPath, null);
        if (r.trashedTo) { ctx.result.trashedKeys.push(r.trashedTo); }
        ctx.result.deleted++;
        ctx.result.deletedFiles.push(item.relPath);
        return 'delete';
    }
    if (r.reason === 'changed') { throw new RemoteChangedError(item.relPath); }   // 別の場所が変えた — 取り直す（手元へ写し戻す）
    if (r.reason === 'access-denied') { ctx.deleteDenied = true; }
    if (r.trashedTo) { ctx.base?.markTrashed(item.relPath, r.trashedTo); }
    ctx.result.deleteFailed++;
    ctx.result.deleteFailedFiles.push(item.relPath);
    return null;
}

/** S3 で消した: 手元でも消す（OS のゴミ箱へ。判定したときのままでなければ消さない） */
async function doDeleteLocal(ctx: EngineContext, item: Item): Promise<SyncDirectoryProgress['action'] | null> {
    if (!sameStat(statLocal(item.abs), item.local)) { throw new LocalChangedError(item.relPath); }
    if (!ctx.trash) {
        ctx.result.deleteFailed++;
        ctx.result.deleteFailedFiles.push(item.relPath);
        return null;
    }
    try {
        await ctx.trash(item.abs);
    } catch {
        ctx.result.deleteFailed++;
        ctx.result.deleteFailedFiles.push(item.relPath);
        return null;
    }
    notifyLocalWrite(ctx.onLocalWrite, item.relPath);
    ctx.base?.record(item.relPath, null);
    ctx.result.deleted++;
    ctx.result.deletedFiles.push(item.relPath);
    return 'delete';
}

// ────────────────────────────────────────────────
// Local fs helpers
// ────────────────────────────────────────────────

export function getLocalFileInfo(filePath: string): FileInfo | null {
    try {
        const stat = fs.statSync(filePath);
        if (!stat.isFile()) { return null; }
        return { mtime: stat.mtime, size: stat.size };
    } catch {
        return null;
    }
}

/**
 * note のフォルダの中のファイル（relPath → 大きさ・mtime）。symlink はたどらない。同期しないもの（isSyncExcluded —
 * .fractal-trash/・.DS_Store など・同期の一時ファイル）は数えない。
 * unreadable を渡すと、読めなかったフォルダ（relPath + '/'。note のフォルダ自体なら ''）・ファイルを入れる（同期は、その中を
 * 「手元で消した」にしない）。途中で消えたファイル（ENOENT）は入れない
 */
export function walkLocalDir(dirPath: string, unreadable?: string[]): Map<string, FileInfo> {
    const result = new Map<string, FileInfo>();
    // 末尾スラッシュを正規化してから baseLen を取る（BUG-3）。
    // 末尾 `/` 付きだと baseLen が 1 過大になり substring(baseLen+1) で relPath 先頭が欠落する。
    // upload/download の srcDir 補正（endsWith(path.sep)）と対称にする。
    const base = dirPath.replace(/[/\\]+$/, '');
    if (!fs.existsSync(base)) { return result; }

    function recurse(currentPath: string, baseLen: number) {
        let entries: fs.Dirent[];
        try {
            entries = fs.readdirSync(currentPath, { withFileTypes: true });
        } catch {
            const rel = currentPath.length > baseLen ? currentPath.substring(baseLen + 1).split(path.sep).join('/') + '/' : '';
            unreadable?.push(rel);
            return;
        }
        for (const entry of entries) {
            const fullPath = path.join(currentPath, entry.name);
            const relPath = fullPath.substring(baseLen + 1).split(path.sep).join('/');
            if (entry.isDirectory()) {
                if (relPath === SYNC_TRASH_DIR) { continue; }
                recurse(fullPath, baseLen);
            } else if (entry.isFile()) {
                if (isSyncExcluded(relPath)) { continue; }
                try {
                    const stat = fs.statSync(fullPath);
                    result.set(relPath, { mtime: stat.mtime, size: stat.size });
                } catch (e: unknown) {
                    // 読めない（消えた ENOENT は消えたもの — 入れない）
                    if ((e as { code?: string })?.code !== 'ENOENT') { unreadable?.push(relPath); }
                }
            }
        }
    }

    recurse(base, base.length);
    return result;
}
