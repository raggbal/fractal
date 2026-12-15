/**
 * sync-engine.ts — note のフォルダと同期の相手（S3・Google Drive — sync-remote.ts の SyncRemote）を、前回の同期の中身（同期の基準）で混ぜる
 * 同期のエンジン
 *
 * spec 20261207-1238-s3-sync-merge / ADR-0017（ADR-0009 の決定 4 の newer-wins・削除なしを置き換えた）・spec 20261211-1506-s3-auto-sync /
 * ADR-0019（自動同期・削除の止め方）。spec 20261214-0000-gdrive-sync D5 / ADR-0020: S3 と Drive で共通（写さない）— 相手は SyncRemote の口
 * だけで扱う（S3 = s3-sync-remote.ts。前は s3-per-file-sync.ts の中にあった — s3-per-file-sync.ts は S3 の入口として残る）。
 * 基準の置き場は sync-base、混ぜ方は sync-merge。
 *
 * ファイルごとの判定（基準 = 前回の同期で両方が同じだったときの相手の版の印・sha256）:
 *   - 片方だけが変えた → 写す（手元 → 相手は条件付き: ifRevision = 今の相手の版 / まだ無ければ ifAbsent — S3 の IfMatch / IfNoneMatch '*'）
 *   - 両方が変えた → 同じ中身なら何もしない。違えば基準・手元・相手で混ぜる（md・.out・outline.note・.canvas）。混ぜられないもの
 *     （画像など）は相手の版を元の名前に、手元の版を「<名前> (<競合> <日時>)<拡張子>」に残して両方に置く
 *   - 基準にあって片方に無い = 消した → もう片方でも消す（手元は OS のゴミ箱・相手は戻せる所 — S3 はバージョンか .fractal-trash/<日付>/
 *     （removeSyncedObject）、Drive はゴミ箱。SyncRemote.remove）。片方が消し、もう片方が変えたものは残す（写し戻す）。両方で消したものは
 *     基準から外す。消す前に確かめるのは、基準の中身のファイル（outline.note のほか）が片側で全部消えた・outline.note が消えた・前に
 *     「そのまま」にした（基準の held — 決めるまで続く）ときだけ（confirmDeletes — 件数での確かめはやめた: spec 20261211-1506-s3-auto-sync
 *     D5 / ADR-0019）。「そのまま」の回は outline.note も送らない・受け取らない。outline.note はその回のほかのファイルのあとに同期する
 *     （途中で失敗したら置かない）
 *   - 条件付き書き込み・消すことが断られたら（別の場所が同時に変えた）、取り直して判定し直す（MAX_CONDITIONAL_RETRIES 回まで。
 *     それでも断られたら SyncRetryExhaustedError で止める）
 *   - 基準が無い（初めての同期・基準を消した・初めての場所）ときは newer-wins（decideSyncDirection）で写し、消さない
 *   - 触らずに飛ばして知らせるもの: note の外を指す名前・この OS で使えない名前・別の書き方の名前（`a//b.md`・`a/./b.md`）・symlink
 *     （unsafeSkipped）、手元では同じファイルになる大文字小文字だけが違う名前（caseSkipped）、読めないフォルダ・ファイルの中
 *     （unreadableSkipped — 「手元で消した」にしない。note のフォルダ自体が読めなければ止める）、同期の間に手元で書き換わり続けた
 *     ファイル（busySkipped — 基準は進めない）
 *   - 自動同期（opts.background — spec 20261211-1506-s3-auto-sync D4）: 同期の間に手元が変わったファイルは取り直さずに今回は飛ばす
 *     （busySkipped — 書かない・消さない。次の同期へ）。mtime が BACKGROUND_FRESH_MS より新しいファイル・読んでいる間に変わったファイルも
 *     読まない・送らない（書いている途中の中身を送らない）。混ぜた版を相手へ送ったあとに手元が変わったら、手元には書かず、基準を混ぜたときの
 *     手元の中身にする（次の同期で衝突の所が二重にならない）。呼ぶ側が飛ばすと決めたもの（opts.skip — VS Code のエディタで保存していない
 *     文書）は触らない（deferredSkipped）。同期が手元に書いた・消したファイルは opts.onLocalWrite で知らせる（そのはね返りを変更として数えない — D2）
 * 1 ファイル終わるたびに基準を進める（途中で落ちても終わった分だけ — 次の同期で残りを続ける）。
 *
 * 転送は runWithConcurrency で並列に駆動する (最初の失敗で fail-fast)。左サイドパネル sync (note 全体) で利用。
 */
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { type FileInfo, decideSyncDirection } from './sync-newer-wins';
import { TMP_NAME_RE as ATOMIC_TMP_NAME_RE, SYNC_TMP_NAME_RE } from './shared/atomic-write';
import { runWithConcurrency } from './shared/run-with-concurrency';
import { safeResolveUnderFolderRoot } from './shared/path-safety';
import { SyncBaseSession, type BaseEntry, sha256Hex } from './sync-base';
import { mergeKindOf, mergeFileContents, MAX_MERGE_BYTES, type MergeKind } from './sync-merge';
import type { SyncRemote, RemoteEntry, RemoteWriteCondition, RemoteWriteCheck } from './sync-remote';

/** 転送の並列上限 (旧 aws s3 sync の内部並列 10 に相当する軽い並列度)。 */
const TRANSFER_CONCURRENCY = 8;

/** 条件付き書き込みが断られたときに、取り直して判定し直す回数（spec: 3 回まで。それでも断られたら知らせて止める） */
export const MAX_CONDITIONAL_RETRIES = 3;

/**
 * 同期のゴミ箱（S3 の側 — note の prefix の下 `<prefix>.fractal-trash/<YYYY-MM-DD>/<relPath>`。手元の同じ名前のフォルダは前の版が持って
 * きたもの）。同期しない
 */
export const SYNC_TRASH_DIR = '.fractal-trash';

/** note の台帳（ツリー）。その回のほかのファイルのあとに同期する・消す前の確かめの「中身のファイル」に数えない */
const LEDGER_REL = 'outline.note';

/**
 * 自動同期（opts.background）: mtime がこれより新しいファイルは、書いている途中かもしれないので今回は読まない（busySkipped — その書き込みの
 * 知らせで次の同期が始まる）。切り詰めてから書く保存（fs.promises.writeFile・書き出しの stream）の途中を読むと、空・途中までの中身を送る
 */
const BACKGROUND_FRESH_MS = 2000;

/**
 * 確かめ終わらなかった書き込み（BaseEntry.unverified）を確かめ続ける期間。これより古い印は外す（相手の古い版は消えていく — Drive は
 * ふつう 30 日。そのころにはほかの端末も同期し終えている）
 */
const UNVERIFIED_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;

/** 同期しない名前: OS がフォルダごとに作るもの（マシンごとの情報 — 両方で変わって競合の写しを作り続けないように） */
const MACHINE_LOCAL_NAMES = new Set(['.DS_Store', 'Thumbs.db', 'desktop.ini']);
/**
 * 同期が書きかけた一時ファイル（同じフォルダに作って rename する）。Local Delete & Download が受け取る一時フォルダ（note の直下の
 * `.fractal-sync-<16 進>.tmp/` — sync-operations.ts。受け取りがそろってから入れ替える）も同じ名前
 */
export const SYNC_TMP_RE = SYNC_TMP_NAME_RE;   // 正典は shared/atomic-write（後始末の census・plugin のゴミ箱の保留も同じ名前）

/**
 * 同期しない relPath（同期のゴミ箱・フォルダの印・OS の情報ファイル・同期の一時ファイル・Fractal が書きかけた一時ファイル —
 * 正典 atomic-write の writeFileAtomicSync の tmp（outline.note・outline.relations・.out の列）。rename の前に落ちて残ったものを
 * 相手とほかの機械へ広げない — spec 20261211-1033）。同期の一時の名前のフォルダの中（Local Delete & Download の受け取りの途中・
 * 落ちて残ったもの）も同期しない
 */
export function isSyncExcluded(relPath: string): boolean {
    if (!relPath || relPath.endsWith('/')) { return true; }
    if (relPath === SYNC_TRASH_DIR || relPath.startsWith(SYNC_TRASH_DIR + '/')) { return true; }
    const name = relPath.slice(relPath.lastIndexOf('/') + 1);
    if (MACHINE_LOCAL_NAMES.has(name) || SYNC_TMP_RE.test(name) || ATOMIC_TMP_NAME_RE.test(name)) { return true; }
    return relPath.includes('/') && relPath.split('/').slice(0, -1).some((seg) => SYNC_TMP_RE.test(seg));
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
    /** 消した（手元は OS のゴミ箱・相手は戻せる所 — S3 はバージョンか .fractal-trash へ） */
    deleted: number;
    /** 消せなかった（相手の権限が無い・ゴミ箱へ移せない） — 基準は進めない（次の同期でもう一度） */
    deleteFailed: number;
    keptBothFiles: string[];
    deleteFailedFiles: string[];
    /** 相手の側で消したものを写した先（S3 のバージョニングが無いとき — SyncRemote.remove の trashedTo） */
    trashedKeys: string[];
    /** 最後まで終わった前回の同期の基準を使った（false = 初めての同期・基準を消した・前回が途中で落ちた — 基準の無いファイルは newer-wins で写し、消していない） */
    usedBase: boolean;
    /** note の外を指す相手の名前（`..` など）・この OS で使えない名前・別の書き方の名前（`a//b.md`）・手元が symlink の名前 — 触らずに飛ばした */
    unsafeSkipped: string[];
    /** 手元では大文字小文字（・Unicode の書き方）だけが違う別の名前と同じファイルになる名前 — 触らずに飛ばした */
    caseSkipped: string[];
    /** 読めなかった手元のフォルダ（末尾 /）・ファイル — その中は触らずに飛ばした（消したことにしない） */
    unreadableSkipped: string[];
    /** 同期の間に手元で書き換わり続けた — 今回は飛ばした（基準は進めない） */
    busySkipped: string[];
    /** 消したファイル（手元・相手のどちらで消したかは問わない） */
    deletedFiles: string[];
    /** 消すかを確かめて「そのまま」を選んだ件数（今回は何もしない — 次の同期でもう一度確かめる） */
    deletesDeclined: number;
    /** 呼ぶ側が飛ばすと決めたもの（opts.skip — 保存していない文書）。触っていない（基準は進めない — 次の同期へ） */
    deferredSkipped: string[];
}

/** 消すかどうかを確かめるときの数（goneOnS3 = 相手 — S3・Drive — の側で消えた数。名前は前からのまま） */
export interface DeleteCheckInfo {
    goneLocally: number;
    goneOnS3: number;
}

export interface SyncFolderOptions {
    /** 同期の基準（無ければ基準なし — newer-wins で写し、消さない） */
    base?: SyncBaseSession | null;
    /** 手元のファイルを OS のゴミ箱へ（無ければ手元では消さない — deleteFailed） */
    trash?: (absPath: string) => Promise<void>;
    /** 競合の写しの名前に入れる語（i18n — 既定 'conflict'） */
    conflictLabel?: string;
    /** 時計（競合の写しの日時。S3 のゴミ箱の日付は SyncRemote が持つ時計 — 入口が同じ時計を渡す） */
    now?: () => Date;
    /**
     * 消す前に確かめる（spec 20261211-1506-s3-auto-sync D5 / ADR-0019 — 件数での確かめはやめた）: 前回の同期の基準の中身のファイル
     * （outline.note のほか）が片側で全部消えた・outline.note が消えた・前に 'skip' と答えたもの（基準の held）を消すときだけ呼ぶ（中身の無い
     * マウントポイント・外したディスクのフォルダ・相手の場所を空にした・場所の設定の間違い — 全部の端末へ広げない）。ほかの削除は確かめずに
     * 消す（手元は OS のゴミ箱・相手は戻せる所 — 戻せる）。'delete' = 消す / 'restore' = 消えた側へ写し戻す（outline.note も残っている側の版に）/
     * 'skip' = 今回は消さない（基準は進めず held に — 次からの同期も確かめる。outline.note も送らない・受け取らない。ほかの変更は同期する）。
     * 無ければ消す
     */
    confirmDeletes?: (info: DeleteCheckInfo) => Promise<'delete' | 'restore' | 'skip'>;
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
    constructor(public readonly relPath: string, public readonly cause?: unknown, remoteName = 'The remote') {
        super(`${remoteName} kept changing while syncing: ${relPath}`);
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

/** 相手の版が判定のあとに変わった・消えた — 取り直して判定し直す */
class RemoteChangedError extends Error {
    constructor(relPath: string, remoteName: string) {
        super(`${remoteName} object changed during sync: ${relPath}`);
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
    | 'upload'          // 手元 → 相手
    | 'download'        // 相手 → 手元
    | 'merge'           // 両方が変えた（または両方で新しく作った）— 混ぜる
    | 'newer-wins'      // 基準が無い — 新しいほう
    | 'delete-remote'   // 手元で消した — 相手でも消す
    | 'delete-local'    // 相手で消した — 手元でも消す
    | 'forget';         // 両方で消した — 基準から外す

interface Item {
    relPath: string;
    kind: MergeKind;
    /** 手元の絶対パス（note の外を指さないことを確かめたもの） */
    abs: string;
    local: LocalState | null;
    remote: RemoteEntry | null;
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

/** ファイルの sha256 と md5（md5 は相手の md5 と比べる — S3 の 1 部の PUT の ETag は中身の md5） */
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

/**
 * 相手の md5 がその版の中身の md5 と言えるか（違えば中身が違う — SyncRemote.md5IsExact。S3 = SSE-S3 か暗号化なしの 1 部の PUT）。
 * md5 が無い・確かめられない（判定のあとに変わった・head が断られた）は false（md5 が違っても中身が違うとは言えない）
 */
async function remoteMd5IsExact(ctx: EngineContext, item: Item): Promise<boolean> {
    const r = item.remote;
    if (!r || r.md5 === undefined) { return false; }
    return ctx.remote.md5IsExact(r);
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

function remoteChanged(remote: SyncRemote, item: Item): boolean {
    const r = item.remote, e = item.entry;
    if (!r || !e) { return true; }
    return !remote.sameRevision(r.revision, e.etag);
}

/** 基準を使う判定（spec D2 / D4 の表） */
async function decide(remote: SyncRemote, item: Item, base: SyncBaseSession | null): Promise<Op> {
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
    const rc = remoteChanged(remote, item);
    if (L && R) {
        const lc = await localChanged(item);
        if (lc && rc) { return 'merge'; }
        if (lc) { return 'upload'; }
        if (rc) { return 'download'; }
        return 'noop';
    }
    if (R) {
        // 手元で消した。相手が変えていなければ相手でも消す（変えていれば残す — 写し戻す）
        return rc ? 'download' : 'delete-remote';
    }
    // 相手で消した。手元が変えていなければ手元でも消す（変えていれば残す — 写し戻す）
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

/** 書いた tmp を置く（書く直前の確かめ — writeLocalGuarded と相手から受け取ったファイルで同じ） */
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

/** その日の日付（手元の時刻の YYYY-MM-DD — 競合の写しの名前・相手のゴミ箱の日付のフォルダ） */
export function localDate(d: Date): string {
    return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

/** relPath の拡張子の前に文字を入れる（a/b.png + '~2' → a/b~2.png。拡張子の無い・. で始まる名前は後ろに） */
export function insertBeforeExt(relPath: string, insert: string): string {
    const slash = relPath.lastIndexOf('/');
    const dir = slash >= 0 ? relPath.slice(0, slash + 1) : '';
    const name = relPath.slice(slash + 1);
    const dot = name.lastIndexOf('.');
    if (dot <= 0) { return dir + name + insert; }
    return dir + name.slice(0, dot) + insert + name.slice(dot);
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
// 名前の確かめ（別の書き方の名前・この OS で使えない名前）
// ────────────────────────────────────────────────

const WINDOWS_RESERVED = /^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(\..*)?$/i;

/**
 * 手元のファイルの名前としてそのまま使える relPath か。別の書き方（`a//b.md`・`a/./b.md`・`a/../b.md`・先頭の `/`）は、手元では
 * 別の名前と同じファイルになる（受け取ると片方で片方を上書きする）ので使わない。Windows では `\`・`:`（代替データストリーム）など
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
    /** 相手の側だけを扱う名前（手元で付け直した元の名前 — 手元に触る動きはしない） */
    remoteOnly: Set<string>;
    /** 手元では消さない名前（大文字小文字だけが違う名前が相手か基準にある） */
    keepLocal: Set<string>;
}

/**
 * 相手・基準の名前のうち、手元では大文字小文字（・Unicode の正規化）だけが違う別の名前のファイルを指すもの（walkLocalDir には無いが
 * 開ける）を調べる。そのまま扱うと、その名前で受け取る・消すことが手元の別の名前のファイルを書き換える・消す。
 *  - ほかの場所が名前の大文字小文字だけを付け直した（相手には新しい名前だけ・基準には手元の名前だけ）→ 手元の名前もそろえる
 *  - ここで付け直した（相手と基準には元の名前だけ）→ 元の名前は相手の側だけを扱う（相手で消す）。新しい名前は送る
 *  - それ以外（相手に両方ある・分からない）→ その名前は飛ばし、手元の名前では消さない
 */
function resolveLocalAliases(
    root: string,
    relPaths: Iterable<string>,
    localFiles: Map<string, FileInfo>,
    remoteMap: Map<string, RemoteEntry>,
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
        if (established && remoteMap.has(v) && !remoteMap.has(w) && base!.get(w) && !base!.get(v)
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
        if (established && base!.get(v) && !base!.get(w) && !remoteMap.has(w)) {
            out.remoteOnly.add(v);   // ここで付け直した — 元の名前は相手で消す（手元の新しい名前のファイルには触らない）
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
 * 相手の場所と local folder を、同期の基準で混ぜて双方向に同期する（ファイルの判定は冒頭のコメント）
 */
export async function syncFolderWithRemote(
    remote: SyncRemote,
    localFolderPath: string,
    onProgress?: (p: SyncDirectoryProgress) => void,
    opts: SyncFolderOptions = {},
): Promise<SyncDirectoryResult> {
    // 相手の準備（S3 = client を作る — 設定のまちがいはここで投げる。手元を読む前 — 前からの順）
    const ready = remote.connect ? remote.connect() : undefined;
    if (ready) { await ready; }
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

    // 相手の一覧（同期のゴミ箱は相手が読み飛ばす — S3 はたまっても一覧が増えない）。同期しないもの（フォルダの印など）は外す
    const remoteMap = new Map<string, RemoteEntry>();
    for (const entry of await remote.list()) {
        if (isSyncExcluded(entry.relPath)) { continue; }
        remoteMap.set(entry.relPath, entry);
    }
    // 前の同期で確かめ終わらなかった書き込み（Drive）— 埋もれたほかの端末の版があれば、判定の前に相手の版へ混ぜ直す（2026-12-14 のレビュー）
    await recoverUnverifiedWrites({ remote, base, remoteMap, root, label, now, result });

    const allRelPaths = new Set<string>([...remoteMap.keys(), ...localFiles.keys(), ...(base && base.hadBase ? base.relPaths() : [])]);
    for (const rel of Array.from(allRelPaths)) { if (isUnreadable(rel)) { allRelPaths.delete(rel); } }
    const aliases = resolveLocalAliases(root, allRelPaths, localFiles, remoteMap, base, opts.onLocalWrite);
    for (const rel of localFiles.keys()) { allRelPaths.add(rel); }   // 大文字小文字をそろえた名前
    // 手元にまだ無い相手の名前のうち、手元では同じファイルになる 2 つ以上（Readme.md と readme.md）— どれも受け取ると片方で片方を上書きする
    const caseInsensitive = detectCaseInsensitive(root, localFiles);
    const colliding = collidingLocalNames(Array.from(remoteMap.keys()).filter((rel) => !localFiles.has(rel) && !aliases.skip.has(rel)
        && !aliases.remoteOnly.has(rel) && !isSyncExcluded(rel) && isCanonicalRelPath(rel) && !isUnreadable(rel)), caseInsensitive);
    const items: Item[] = [];
    for (const relPath of allRelPaths) {
        if (isSyncExcluded(relPath)) {
            if (base && base.get(relPath)) { base.record(relPath, null); }   // 同期しないものの基準は持たない
            continue;
        }
        const abs = isCanonicalRelPath(relPath) ? safeResolveUnderFolderRoot(root, relPath) : null;
        if (!abs) {
            // note の外を指す名前（`..`・絶対パス・note の外への symlink の先）・別の書き方の名前（`a//b.md` — 手元では a/b.md と同じ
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
            kind: mergeKindOf(relPath),
            abs,
            local: lf ? statLocal(abs) : null,
            remote: remoteMap.get(relPath) || null,
            entry: base ? base.get(relPath) : undefined,
            op: 'noop',
            noLocal,
        };
        if (!lf && !noLocal && fs.existsSync(abs) && !statLocal(abs)) {
            // 手元のその名前が symlink・フォルダ（walkLocalDir は数えない）— 書かない・消さない
            result.unsafeSkipped.push(relPath);
            continue;
        }
        item.op = await decide(remote, item, base);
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
    // マウントポイント・外したディスク・相手の場所を空にした・場所の設定の間違い）。件数では確かめない（spec 20261211-1506-s3-auto-sync D5 /
    // ADR-0019 — まとめて消した画像などの正しい削除のたびに止めない。消したものは手元はゴミ箱・相手は戻せる所に残る）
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
        remote, root, base, now, label, result, remoteMap, trash: opts.trash, reserved: new Set(),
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
    // それを相手とほかの端末へ送る。途中で失敗したら置かない（runWithConcurrency は最初の失敗で止まる — 前の台帳のまま）
    await runWithConcurrency(work.filter((i) => i.relPath !== LEDGER_REL), TRANSFER_CONCURRENCY, runOne);
    for (const item of work) { if (item.relPath === LEDGER_REL) { await runOne(item); } }

    if (base) { base.markEstablished(); }
    return result;
}

/**
 * 前の同期で確かめ終わらなかった書き込み（BaseEntry.unverified — 書く前に確かめてから書く相手 Drive の、書いたあとの版の確かめが
 * 終わらなかった: spec 20261214-0000-gdrive-sync D5・2026-12-14 のレビュー）を、判定の前に確かめる。
 *  - 間にほかの版は無い → 印を外す / まだ分からない → 印を残して次の同期へ（同期は止めない）
 *  - 書く直前に確かめた版（since）と書いた版の間に、ほかの端末の版が埋もれていた → その版の変更を相手の今の版に 3-way で混ぜて送る
 *    （基準 = since の版の中身。混ぜ方は共通の sync-merge）。混ぜられないもの（画像など）は、埋もれた版を競合の写しの名前で相手に置く
 *    （この同期で手元にも受け取る）。どちらの変更も消えない。そのあとは今までの判定（相手が変わった — 手元へ写す・混ぜる）
 * 印が古すぎる（UNVERIFIED_MAX_AGE_MS）・相手から消えたものは印を外す
 */
async function recoverUnverifiedWrites(o: {
    remote: SyncRemote;
    base: SyncBaseSession | null;
    remoteMap: Map<string, RemoteEntry>;
    root: string;
    label: string;
    now: () => Date;
    result: SyncDirectoryResult;
}): Promise<void> {
    const { remote, base, remoteMap } = o;
    if (!base || !base.hadBase || !remote.checkWrite) { return; }
    for (const rel of base.relPaths()) {
        const e = base.get(rel);
        if (!e || !e.unverified) { continue; }
        const r = remoteMap.get(rel);
        if (!r || Date.now() - e.unverified.at > UNVERIFIED_MAX_AGE_MS) {
            base.markUnverified(rel, null);
            continue;
        }
        let check: RemoteWriteCheck;
        try {
            check = await remote.checkWrite(rel, { since: e.unverified.since, mine: e.unverified.mine });
        } catch (err: unknown) {
            console.warn(`[fractal] ${remote.name} sync: could not check an earlier write yet:`, rel, err instanceof Error ? err.message : err);
            continue;
        }
        if (check.state === 'unknown') { continue; }
        if (check.state === 'clean') {
            base.markUnverified(rel, null);
            continue;
        }
        try {
            await mergeBuriedRevision(o, rel, e.unverified, check.revision, r);
        } catch (err: unknown) {
            // 混ぜ直せなかった（断られた・つながらない）— 印を残して次の同期でもう一度
            console.warn(`[fractal] ${remote.name} sync: could not merge a revision written by another computer yet:`, rel, err instanceof Error ? err.message : err);
        }
    }
}

/**
 * 埋もれた版（buried）の変更を相手の今の版（head）に混ぜて送る — recoverUnverifiedWrites。基準 = 書く直前に確かめた版（since）の中身で、
 * head に埋もれた版の変更を、続けて自分が書いた版（mine）の変更を重ねる（head はふつう mine かそのあとの版 — mine の変更はもう入っていて、
 * 2 回目は何も変えない。head が mine でない — 埋もれた版を先頭に戻せていた — ときも mine の変更が消えない）。混ぜられないもの（画像など・
 * 大きい・壊れた中身）は、head と違う版（埋もれた版・head でない自分の版）を競合の写しの名前で相手に置く（この同期で手元にも受け取る）
 */
async function mergeBuriedRevision(
    o: { remote: SyncRemote; base: SyncBaseSession | null; remoteMap: Map<string, RemoteEntry>; root: string; label: string; now: () => Date; result: SyncDirectoryResult },
    rel: string,
    w: { since: string; mine: string },
    buried: string,
    head: RemoteEntry,
): Promise<void> {
    const { remote, base, remoteMap, result } = o;
    const kind = mergeKindOf(rel);
    if (kind !== 'binary' && head.size <= MAX_MERGE_BYTES && remote.readRevision) {
        const theirs = await remote.readRevision(rel, buried, MAX_MERGE_BYTES);
        if (!theirs) {
            // 埋もれた版がもう読めない（消えた）— 混ぜ直せるものが無い
            base?.markUnverified(rel, null);
            return;
        }
        const cur = await remote.readBuffer(rel, MAX_MERGE_BYTES);
        if (!cur) { return; }   // 相手で消えた — 次の判定に任せる（印は次の同期で外れる）
        const mineBody = cur.revision === w.mine ? cur.body : await remote.readRevision(rel, w.mine, MAX_MERGE_BYTES).catch(() => null);
        let sinceBody = await remote.readRevision(rel, w.since, MAX_MERGE_BYTES).catch(() => null);
        if (!sinceBody && kind === 'md') { sinceBody = commonLinesBase(cur.body, theirs); }
        const withTheirs = mergeFileContents(kind, sinceBody, cur.body, theirs, rel);
        const withMine = withTheirs && mineBody ? mergeFileContents(kind, sinceBody, withTheirs.content, mineBody, rel) : withTheirs;
        if (withTheirs && withMine) {
            const conflicts = withTheirs.conflicts + (withMine === withTheirs ? 0 : withMine.conflicts);
            if (sha256Hex(withMine.content) !== sha256Hex(cur.body)) {
                const out = await remote.writeBuffer(rel, withMine.content, { ifRevision: cur.revision });
                const written = out.revision || (await remote.stat(rel))?.revision || '';
                if (conflicts > 0) {
                    result.keptBoth++;
                    result.keptBothFiles.push(rel);
                } else {
                    result.merged++;
                }
                // 混ぜ直して送ったものも確かめ終わらなかった — 印を付け替えて次の同期でもう一度
                base?.markUnverified(rel, out.unverifiedSince && written ? { since: out.unverifiedSince, mine: written, at: Date.now() } : null);
            } else {
                base?.markUnverified(rel, null);
            }
            const fresh = await remote.stat(rel);
            if (fresh) { remoteMap.set(rel, fresh); }
            return;
        }
    }
    // 混ぜられない: head と違う版を競合の写しの名前で相手に置く
    if (!remote.readRevisionToFile) { return; }
    const taken = (r: string): boolean => {
        if (remoteMap.has(r)) { return true; }
        const abs = safeResolveUnderFolderRoot(o.root, r);
        if (!abs) { return true; }
        try { fs.lstatSync(abs); return true; } catch { return false; }
    };
    const keep = head.revision === w.mine ? [buried] : [buried, w.mine];
    const seen = new Set<string>(head.md5 ? [head.md5] : []);
    let placedAny = false;
    let readAny = false;
    for (const revision of keep) {
        const tmp = path.join(o.root, `.fractal-sync-${crypto.randomBytes(6).toString('hex')}.tmp`);
        try {
            const got = await remote.readRevisionToFile(rel, revision, tmp);
            if (!got) { continue; }
            readAny = true;
            const md5 = (await hashFile(tmp)).md5;
            if (seen.has(md5)) { continue; }   // head と同じ中身（埋もれた版を先頭に戻せていた）— 写しは要らない
            seen.add(md5);
            const copyRel = conflictCopyRelPath(rel, o.label, o.now(), taken);
            await remote.writeFile(copyRel, tmp, { ifAbsent: true });
            const placed = await remote.stat(copyRel);
            if (placed) { remoteMap.set(copyRel, placed); }
            placedAny = true;
        } finally {
            removeTemp(tmp);
        }
    }
    if (!readAny && keep.length > 0) {
        // どの版も読めない（消えた）— 残せるものが無い
        base?.markUnverified(rel, null);
        return;
    }
    base?.markUnverified(rel, null);
    if (placedAny) {
        result.keptBoth++;
        result.keptBothFiles.push(rel);
    }
}

interface EngineContext {
    remote: SyncRemote;
    /** note のフォルダ（path.resolve） */
    root: string;
    base: SyncBaseSession | null;
    now: () => Date;
    label: string;
    result: SyncDirectoryResult;
    remoteMap: Map<string, RemoteEntry>;
    trash?: (absPath: string) => Promise<void>;
    /** この同期で使うと決めた競合の写しの名前 */
    reserved: Set<string>;
    /** 相手で消す（写す）ことが権限で断られた — この同期のほかの削除は試さない（写しを増やさない） */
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
 * 1 ファイルを同期する。断られた（条件付き書き込み・判定のあとに手元か相手が変わった）ら取り直して判定し直す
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
            // 取り直すのは、判定のあとに変わった・条件付きの書き込みが断られた・無くなった（相手が決める — S3 は 412 / 409 / 404。
            // NoSuchBucket は含めない — そのまま知らせる）
            const retryable = err instanceof LocalChangedError || err instanceof RemoteChangedError || ctx.remote.isChangedError(err);
            if (!retryable) { throw err; }
            if (ctx.background && err instanceof LocalChangedError) {
                // 自動同期（spec 20261211-1506 D4）: 手元が同期の間に変わった（使っている人が書いている）— 書かない・消さない。
                // その変更の知らせで、この同期のあとにもう一度数え始める（基準は進めない）
                ctx.result.busySkipped.push(item.relPath);
                return null;
            }
            if (attempt >= MAX_CONDITIONAL_RETRIES) {
                // 手元で書き換わり続けた（別のアプリが書いている）— このファイルだけ今回は飛ばす（基準は進めない）。相手の側なら止めて知らせる
                if (err instanceof LocalChangedError) {
                    ctx.result.busySkipped.push(item.relPath);
                    return null;
                }
                throw new SyncRetryExhaustedError(item.relPath, err, ctx.remote.name);
            }
            // 取り直して判定し直す
            item.remote = await ctx.remote.stat(item.relPath);
            item.local = item.noLocal ? null : statLocal(item.abs);
            item.localHash = undefined;
            item.entry = ctx.base ? ctx.base.get(item.relPath) : undefined;
            item.op = await decide(ctx.remote, item, ctx.base);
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

/** 両方が同じ中身 — 転送せずに基準だけ進める（revision = 相手の版の印） */
async function recordSame(ctx: EngineContext, item: Item, revision: string): Promise<void> {
    if (!ctx.base || !item.local) { return; }
    const content = item.kind !== 'binary' && item.local.size <= MAX_MERGE_BYTES ? fs.readFileSync(item.abs) : null;
    const hash = content ? sha256Hex(content) : (item.localHash ?? (await hashFile(item.abs)).sha256);
    recordEntry(ctx, item, { etag: revision, hash, size: item.local.size, mtimeMs: item.local.mtimeMs }, content);
}

function writeCondition(item: Item): RemoteWriteCondition {
    return item.remote ? { ifRevision: item.remote.revision } : { ifAbsent: true };
}

/** 書いたあとの版（相手が返さなければ head で取り直す） */
async function writtenRevision(ctx: EngineContext, item: Item, revision: string): Promise<string> {
    return revision || (await ctx.remote.stat(item.relPath))?.revision || '';
}

/** 手元 → 相手（条件付き）。mergeable は中身を読んで送る（基準の写しと同じ中身）、ほかはファイルを流す */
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
        const out = await ctx.remote.writeBuffer(item.relPath, content, cond);
        const revision = await writtenRevision(ctx, item, out.revision);
        recordEntry(ctx, item, withUnverified({ etag: revision, hash: sha256Hex(content), size: content.length, mtimeMs: before.mtimeMs }, out.unverifiedSince, revision), content);
        return;
    }
    const out = await ctx.remote.writeFile(item.relPath, item.abs, cond);
    const revision = await writtenRevision(ctx, item, out.revision);
    // 送ったあとに手元が変わっていたら、送る前の mtime を基準にする（次の同期で手元の変更として送り直す）
    recordEntry(ctx, item, withUnverified({ etag: revision, hash: out.sha256, size: out.size, mtimeMs: before.mtimeMs }, out.unverifiedSince, revision), null);
}

/**
 * 書いたあとの確かめが終わらなかった書き込み（相手が unverifiedSince を返した — Drive）は、基準の項目に印を付ける（次の同期の初めに
 * recoverUnverifiedWrites が確かめる）
 */
function withUnverified(entry: BaseEntry, since: string | undefined, mine: string): BaseEntry {
    return since && mine ? { ...entry, unverified: { since, mine, at: Date.now() } } : entry;
}

/** 相手 → 手元（判定したときの手元のまま — 変わっていれば上書きしない）。mtime を相手の更新の時刻に揃える */
async function doDownload(ctx: EngineContext, item: Item): Promise<void> {
    const expected = item.local;
    fs.mkdirSync(path.dirname(item.abs), { recursive: true });
    const tmp = tempPathFor(item.abs);
    let meta;
    try {
        meta = await ctx.remote.readToFile(item.relPath, tmp);
    } catch (e) {
        removeTemp(tmp);
        throw e;
    }
    if (!meta) { throw new RemoteChangedError(item.relPath, ctx.remote.name); }   // 判定のあとに相手で消えた
    let content: Buffer | null = null;
    if (item.kind !== 'binary' && meta.size <= MAX_MERGE_BYTES) { content = fs.readFileSync(tmp); }
    try {
        fs.utimesSync(tmp, meta.lastModified, meta.lastModified);
    } catch { /* mtime を揃えられなくても致命的でない */ }
    commitTemp(item, tmp, expected);
    notifyLocalWrite(ctx.onLocalWrite, item.relPath);
    const st = statLocal(item.abs);
    recordEntry(ctx, item, { etag: meta.revision, hash: meta.sha256, size: meta.size, mtimeMs: st ? st.mtimeMs : 0 }, content);
}

/** 基準が無い: 相手の md5 が手元の md5 と同じなら何もしない（基準だけ）、違えば newer-wins */
async function doNewerWins(ctx: EngineContext, item: Item): Promise<SyncDirectoryProgress['action'] | null> {
    const L = item.local!, R = item.remote!;
    if (R.md5 !== undefined && L.size === R.size) {
        const h = await hashFile(item.abs);
        item.localHash = h.sha256;
        // 同じなら同じ中身（SSE-KMS の md5 でない ETag が偶然手元の md5 と同じになることはない）
        if (h.md5 === R.md5) {
            await recordSame(ctx, item, R.revision);
            ctx.result.skipped++;
            return null;
        }
    }
    const remoteInfo: FileInfo = { mtime: R.lastModified, size: R.size };
    const localInfo: FileInfo = { mtime: L.mtime, size: L.size };
    const d = decideSyncDirection(remoteInfo, localInfo);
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
    // 同じ大きさ・mtime が近い（前の版が同期した — mtime を相手に揃えてある）。相手の md5 が中身の md5 と言えて（S3 = SSE-S3・暗号化なし）
    // 違うなら中身が違う — 基準にせず（次の同期で両方を混ぜる）。言えない（S3 = multipart・SSE-KMS・SSE-C）なら今までの newer-wins と同じく
    // 同じとみなして基準にする（基準にしないと、次の同期で同じ中身の画像に競合の写しを作る）
    if (!(await remoteMd5IsExact(ctx, item))) { await recordSame(ctx, item, R.revision); }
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
 * 両方が変えた（両方で新しく作った）: 同じ中身なら基準だけ。違えば 3-way で混ぜ、相手へ条件付きで送ってから手元へ書く。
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
            recordEntry(ctx, item, { etag: same.revision, hash: same.sha256, size: before.size, mtimeMs: before.mtimeMs }, null);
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
    const theirs = await ctx.remote.readBuffer(item.relPath, MAX_MERGE_BYTES);
    if (!theirs) { throw new RemoteChangedError(item.relPath, ctx.remote.name); }
    const oursHash = sha256Hex(ours);
    if (oursHash === sha256Hex(theirs.body)) {
        // 両方で同じに変えた — 何もしない（基準だけ進める）
        recordEntry(ctx, item, { etag: theirs.revision, hash: oursHash, size: ours.length, mtimeMs: before.mtimeMs }, ours);
        ctx.result.skipped++;
        return null;
    }
    // 基準の中身が無い（両方で新しく作った・ゴミ箱から戻した・写しが無い / 壊れた）: md は行の共通部分を基準にする（同じ行は 1 つに、
    // 違う所は両方残す）。.out・outline.note・.canvas は mergeFileContents が両方の同じ所を基準にする
    let baseContent: Buffer | null = ctx.base ? ctx.base.readCopy(item.entry) : null;
    if (!baseContent && item.kind === 'md') { baseContent = commonLinesBase(ours, theirs.body); }
    const merged = mergeFileContents(item.kind, baseContent, ours, theirs.body, item.relPath);
    if (!merged) { return keepBoth(ctx, item, before); }

    // 自動同期（D4・2026-12-11 のレビュー）: 送る直前にも手元を確かめる — 読んだあとに使う人が書いた（打っている）なら、相手にも手元にも
    // 書かずに次の同期へ（busySkipped — その変更の知らせで次の同期が始まる）
    if (ctx.background && !sameStat(statLocal(item.abs), before)) { throw new LocalChangedError(item.relPath); }
    // 相手へ（読んだ版と同じときだけ — 断られたら取り直して混ぜ直す）
    const out = await ctx.remote.writeBuffer(item.relPath, merged.content, { ifRevision: theirs.revision });
    const etag = await writtenRevision(ctx, item, out.revision);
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
            // 自動同期（D4）: 混ぜた版は相手へ送ったが、そのあと手元が書き換わった（使う人が打った）— 手元には書かずに次の同期へ。基準は
            // 「混ぜたときの手元の中身（ours）」にする（版の印は混ぜる前の相手の版 — 相手の混ぜた版を「相手が変えた」と数える）。次の同期は ours
            // から、手元のその後の変更と相手の混ぜた版（ours + 相手の変更）を混ぜる。基準を進めないと、古い基準から混ぜ直して、両方残した衝突の
            // 所の手元の行が二重になり、両方残したことを 2 回知らせる（2026-12-11 のレビュー）
            ctx.result.busySkipped.push(item.relPath);
            recordEntry(ctx, item, withUnverified({ etag: theirs.revision, hash: oursHash, size: ours.length, mtimeMs: -1 }, out.unverifiedSince, etag), ours);
            countMerged(ctx, item, merged.conflicts);
            return 'merge';
        }
        if (wrote) {
            // 手元 = 混ぜた中身 + その後の変更。基準は相手の版（次の同期で手元の変更として送る）
            recordEntry(ctx, item, withUnverified({ etag, hash: mergedHash, size: merged.content.length, mtimeMs: -1 }, out.unverifiedSince, etag), merged.content);
            countMerged(ctx, item, merged.conflicts);
            return 'merge';
        }
        // 手元へ書けない — 基準は進めない（次の同期でもう一度混ぜる）
        countMerged(ctx, item, merged.conflicts);
        return 'merge';
    }
    const st = statLocal(item.abs);
    recordEntry(ctx, item, withUnverified({ etag, hash: mergedHash, size: merged.content.length, mtimeMs: st ? st.mtimeMs : -1 }, out.unverifiedSince, etag), merged.content);
    countMerged(ctx, item, merged.conflicts);
    return 'merge';
}

/**
 * 手元と相手が同じ中身か（混ぜない種類 — 画像など）。手元の md5 が相手の md5 と同じなら同じ。違っても、相手の md5 が中身の md5 と
 * 言えない（S3 = SSE-KMS・SSE-C・multipart — remoteMd5IsExact）なら相手の版を一時ファイルに受け取って sha256 で比べる。同じなら相手の
 * 版の印と sha256、違えば null
 */
async function sameAsRemote(ctx: EngineContext, item: Item, before: LocalState): Promise<{ revision: string; sha256: string } | null> {
    const r = item.remote;
    if (!r || r.size !== before.size) { return null; }
    const h = await hashFile(item.abs);
    if (r.md5 !== undefined && h.md5 === r.md5) { return { revision: r.revision, sha256: h.sha256 }; }
    if (await remoteMd5IsExact(ctx, item)) { return null; }
    const tmp = tempPathFor(item.abs);
    try {
        const meta = await ctx.remote.readToFile(item.relPath, tmp);
        return meta && meta.sha256 === h.sha256 ? { revision: meta.revision, sha256: h.sha256 } : null;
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
 * 混ぜられない（画像など・壊れた JSON）: 手元の版を競合の写しにして両方に置き、元の名前は相手の版にする
 * （先に相手に上がった版は他の場所がもう見ている）。
 * 順番: 1) 手元の版を同期の一時ファイル（同期しない名前）へ写す → 2) 元の名前を相手の版にする（判定したときの手元のままのときだけ）
 * → 3) 一時ファイルを競合の写しの名前にする → 4) 写しを相手へ送る。2 までに失敗した（手元が書き換わった — 取り直す）ら一時ファイルを
 * 消すだけ（写しの名前も相手もまだ触っていない — 取り直すたびに写しが増えない）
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
    // 2) 元の名前は相手の版に（判定したときの手元のままなら — 変わっていれば LocalChangedError で取り直す）
    let fresh: RemoteEntry | null;
    try {
        fresh = await ctx.remote.stat(item.relPath);
        if (fresh) {
            item.remote = fresh;
            await doDownload(ctx, { ...item, local: before });
        }
    } catch (e) {
        removeTemp(tmp);
        throw e;
    }
    if (!fresh) {
        // 相手で消えていた — もう衝突していない。手元の版を元の名前のまま送り直す（消さない側に倒す）
        removeTemp(tmp);
        await doUpload(ctx, { ...item, remote: null });
        ctx.result.uploaded++;
        return 'upload';
    }
    ctx.result.downloaded++;
    // 3) 一時ファイルを競合の写しの名前に（まだ無い名前）
    const taken = (rel: string): boolean => {
        if (ctx.reserved.has(rel) || ctx.remoteMap.has(rel)) { return true; }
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
    // 4) 写しを相手へ（まだ無いときだけ）
    const copyItem: Item = { ...item, relPath: copyRel, abs: copyAbs, local: copied, remote: null, entry: undefined, op: 'upload' };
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
 * 手元で消した: 相手でも消す（SyncRemote.remove — S3 はバージョニングが無ければ .fractal-trash/<日付>/ へ写してから、Drive はゴミ箱へ）。
 * 消せなければ（権限が無い・ゴミ箱の名前が尽きた・5 GiB を超えて写せない）消さずに知らせる。写したあとに消すことだけ断られたら、写した先を
 * 基準に覚える（次の同期は写し直さない）。権限で断られたら、この同期のほかの削除は試さない
 */
async function doDeleteRemote(ctx: EngineContext, item: Item): Promise<SyncDirectoryProgress['action'] | null> {
    if (ctx.deleteDenied) {
        ctx.result.deleteFailed++;
        ctx.result.deleteFailedFiles.push(item.relPath);
        return null;
    }
    const r = await ctx.remote.remove(item.relPath, {
        revision: item.entry!.etag,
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
    if (r.reason === 'changed') { throw new RemoteChangedError(item.relPath, ctx.remote.name); }   // 別の場所が変えた — 取り直す（手元へ写し戻す）
    if (r.reason === 'access-denied') { ctx.deleteDenied = true; }
    if (r.trashedTo) { ctx.base?.markTrashed(item.relPath, r.trashedTo); }
    ctx.result.deleteFailed++;
    ctx.result.deleteFailedFiles.push(item.relPath);
    return null;
}

/** 相手で消した: 手元でも消す（OS のゴミ箱へ。判定したときのままでなければ消さない） */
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
                // 同期のゴミ箱・Local Delete & Download が受け取っている（落ちて残った）一時フォルダは数えない
                if (relPath === SYNC_TRASH_DIR || SYNC_TMP_RE.test(entry.name)) { continue; }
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
