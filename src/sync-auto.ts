/**
 * sync-auto.ts — 自動同期の数え方（最後の変更から N 秒）。spec 20261211-1506-s3-auto-sync / ADR-0019
 *
 * spec 20261214-0000-gdrive-sync D5 / ADR-0020: 同期先（S3・Google Drive）に共通（前は s3-auto-sync.ts — s3-auto-sync.ts は同じものを前の名前
 * （S3AutoSyncScheduler など）で出す入口として残る）。同期先は host が決める文字列（host.bucketPath — S3 のバケットのパス）で、ここは
 * 中身を見ない。画面の文は同期先ごとの鍵の組（host.texts — S3 の入口 s3-auto-sync.ts の S3AutoSyncScheduler は無ければ S3 の文）。下の「S3」は
 * 同期先のこと。
 *
 * host の 1 か所（NotesEditorProvider が 1 つ持つ — VS Code の Notes とデスクトップ版は同じ拡張機能のコードを動かすので、どちらもこれを
 * 使う。L-20261027-mcp-mirror-drift）。vscode に触らない: 時計・ファイルの変更の知らせ・同期の本体・状態の表示・知らせは host が渡す
 * （unit は偽物を渡す）。同期の中身は手動と同じ同期（sync-operations.ts の syncNoteWithRemote — 写さない）。
 *
 * - D1: 設定 fractal.s3AutoSync（既定 false）・fractal.s3AutoSyncDelay（秒・既定 30。5〜3600 に収め、数でなければ 30）。
 *   秒数を変えたら次の数え始めから使う
 * - D2: オンのとき、S3 の場所を保存してあって開いている note の中でファイルが変わったら数え始め、最後の変更から N 秒で 1 回同期する
 *   （待つ間に変わったら数え直す）。数えないもの: 同期が書いたファイル（受け取った・混ぜた・競合の写し・ゴミ箱へ移した — 書いた直後の
 *   大きさ・mtime を覚え、知らせが来たときにそのままなら数えない）・同期しないもの（isSyncExcluded — 一時ファイル・.DS_Store・
 *   .fractal-trash/）・フォルダ。同期は note ごとに同時に 1 つ（手動とも）。同期の途中の変更は、終わってからもう一度数え始める。
 *   手動の同期を押したら待っている自動同期は取り消す（走っている同期が終わってから手動の同期をする）
 * - D3: 開いたとき、オンで S3 の場所があれば 1 回同期する（ほかの端末の変更を取り込む）
 * - D6: ふだんは知らせない。両方残した・消せなかった・消さずに止めた（D5）は 1 回（同じ消せなかったもの・止めたものはくり返さない）。
 *   失敗は続いている間 1 回だけ（自分ではやり直さない — 次の変更・次に開いたときにまた試す。知らせる前に閉じた失敗は次の失敗で知らせる。
 *   同じ理由の失敗をほかの note で知らせていれば知らせない — ネットが無いまま開いている note の数だけ並べない）。状態（あと N 秒・同期中・
 *   HH:MM に同期・失敗・消すかどうかを決めていない・最初の同期はボタンで）を host へ渡す（Notes のパネルの同期ボタンのそばに出す — あと N 秒は
 *   数え直すたびでなく 1 秒に 1 回まで）
 * - D7: 閉じるときは待たせない（待っていた変更は次に開いたときの同期で送る。走っている同期は終わるまで続ける。手動の同期を待っている間に
 *   閉じたら、その手動の同期は走らせない）
 * 2026-12-11 のレビューで足したもの: その note・場所の同期の基準ができていなければ（新しいコンピューター・場所を変えた・基準を掃除した）
 * 自動同期は走らない（host.established — 状態「最初の同期はボタンで」と 1 回の知らせ。基準の無い同期は newer-wins で、作ったばかりの骨組みが
 * S3 の中身を上書きする）。見張れない・見張れなくなった（inotify の上限など）ら状態を「失敗」にして 1 回知らせ、少し待って張り直す。
 * 手動の同期が送らずに終わったら（保存していない文書の確かめで止めた・失敗した）、取り消した自動同期の変更を数え直す。同期が終わったら
 * host.runEnded（同期の間に止めていた画面の読み直し）。
 * オフなら何もしない（見張らない・数えない・開いたときも同期しない・状態は 'off'）。
 * spec 20261214-1335-sync-global-defaults D2 / ADR-0021: オン・オフは note ごと（host.autoEnabled — この PC の実効の自動同期: ノートの
 * 上書き → 全体の自動同期。無ければ前と同じく settings().enabled）。秒数は全体で共通（settings(note).delaySeconds — 実効の設定の 1 か所）。
 * D7: 起動したときは、開いていない note も背景で 1 回同期する（runInBackground — 自動同期と同じ host.runAuto。基準の無い note は同期せずに
 * 状態を「最初の同期はボタンで」にする）。閉じている note の知らせ（両方残した・消せなかった・消さずに止めた・失敗）はその場で出さず、
 * takeBackgroundNotices でまとめて受け取る（呼ぶ側が起動したときの同期の終わりに 1 回 — ADR-0019 D4: 1 回知らせる）。その note の状態は
 * 残し（同期した時刻・止めた削除・失敗・知らせたこと）、開いたときに出す — 同じことを開いたときの同期でもう一度知らせない
 */
import * as fs from 'fs';
import * as path from 'path';
import { isSyncExcluded, type SyncDirectoryResult } from './sync-engine';
import {
    autoSyncNoticeText,
    autoSyncFailedText,
    autoSyncHeldText,
    autoSyncNeedsFirstSyncText,
    autoSyncWatchFailedText,
    type SyncTexts,
    type Translate,
} from './sync-notices';

export const AUTO_SYNC_DEFAULT_DELAY_SECONDS = 30;
export const AUTO_SYNC_MIN_DELAY_SECONDS = 5;
export const AUTO_SYNC_MAX_DELAY_SECONDS = 3600;
/**
 * 同期が書いたファイルを覚えておく時間（そのはね返りの知らせは、ふつう 1 秒もかからずに来る。大きさ・mtime で比べるので、長く覚えても
 * あとから使う人が変えたものを取りこぼさない）
 */
const OWN_WRITE_TTL_MS = 60_000;
/** 見張れなくなってから張り直すまで（倍にしていく — WATCH_RETRY_MAX_MS まで） */
const WATCH_RETRY_MS = 30_000;
const WATCH_RETRY_MAX_MS = 10 * 60_000;
/** 数え直した「あと N 秒」を送る間（これより短い間の数え直しはまとめて 1 回 — 残りの秒は webview が数える） */
const PENDING_EMIT_INTERVAL_MS = 1000;

// ────────────────────────────────────────────────
// 設定（D1）
// ────────────────────────────────────────────────

export interface AutoSyncSettings {
    enabled: boolean;
    /** 最後の変更から同期するまでの秒数（5〜3600） */
    delaySeconds: number;
}

/** 秒数の設定を 5〜3600 に収める（範囲の外は端、数でない値・空は既定の 30。小数は丸める） */
export function clampAutoSyncDelay(value: unknown): number {
    const n = typeof value === 'number' ? value : typeof value === 'string' && value.trim() !== '' ? Number(value) : NaN;
    if (Number.isNaN(n)) { return AUTO_SYNC_DEFAULT_DELAY_SECONDS; }
    return Math.min(AUTO_SYNC_MAX_DELAY_SECONDS, Math.max(AUTO_SYNC_MIN_DELAY_SECONDS, Math.round(n)));
}

// 設定の読み方（どのキーか）は同期先の入口が持つ（S3 = s3-auto-sync.ts の readAutoSyncSettings — fractal.s3AutoSync / fractal.s3AutoSyncDelay）

// ────────────────────────────────────────────────
// host が渡すもの
// ────────────────────────────────────────────────

export interface AutoSyncClock {
    now(): number;
    setTimeout(fn: () => void, ms: number): unknown;
    clearTimeout(handle: unknown): void;
}

const REAL_CLOCK: AutoSyncClock = {
    now: () => Date.now(),
    setTimeout: (fn, ms) => setTimeout(fn, ms),
    clearTimeout: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
};

export interface AutoSyncWatchHandle {
    dispose(): void;
}

/**
 * note のフォルダの中の変更を知らせる（relPath = note からの相対・'/' 区切り。名前の分からない知らせは null）。張れなければ null。
 * 張ったあとに見張れなくなったら（inotify の上限・見張っていたフォルダが消えた）onError を呼ぶ（その handle はもう知らせない）
 */
export type AutoSyncWatch = (
    notePath: string,
    onChange: (relPath: string | null) => void,
    onError?: (err: unknown) => void,
) => AutoSyncWatchHandle | null;

/**
 * 同期のきっかけ: change = 最後の変更から N 秒 / open = 開いたとき（D3）/ manual = 手動の同期のボタン（すべて同期も）/
 * startup = 起動したときの背景の同期（開いていない note — spec 20261214-1335-sync-global-defaults D7）
 */
export type AutoSyncRunKind = 'change' | 'open' | 'manual' | 'startup';

export interface AutoSyncRunContext {
    kind: AutoSyncRunKind;
    /** 保存してある S3 の場所（outline.note の s3BucketPath — 手動はボタンの入力欄のパスを使う） */
    bucketPath: string;
    /** 同期が手元に書いた・消したファイル（s3Sync の deps.onLocalWrite に渡す — そのはね返りを変更として数えない） */
    recordLocalWrite(relPath: string): void;
}

/** 基準のファイルが片側で全部・outline.note が消えていたので消さずに止めた（D5）— 消えていた数 */
export interface HeldDeletes {
    goneLocally: number;
    goneOnS3: number;
}

export type AutoSyncOutcome =
    /** 終わった（result は双方向の同期のとき — Remote Delete & Upload・Local Delete & Download には無い） */
    | { status: 'ok'; result?: SyncDirectoryResult; heldDeletes?: HeldDeletes | null }
    /** 失敗（ネットが無い・キーが違う・バケットが無い・note のフォルダが読めない…）。reason は画面の文 */
    | { status: 'failed'; reason: string }
    /** ほかのウィンドウ・アプリが同じ note を同期している（基準の lock）— N 秒あとにもう一度 */
    | { status: 'busy' }
    /** その note・場所の同期の基準がまだ無い（一度も最後まで同期していない）— 自動同期はしない。最初の同期はボタンで */
    | { status: 'needs-manual' }
    /** 同期しなかった（手動: 保存していない文書の確かめで止めた・設定のまちがい — 手動の道が自分で知らせた） */
    | { status: 'cancelled' };

export type AutoSyncStatus =
    /** 自動同期を使わない（オフ・S3 の場所が無い）— 何も出さない */
    | { state: 'off' }
    /** オン・待っている変更も前の同期も無い — 何も出さない */
    | { state: 'idle' }
    /** あと N 秒 */
    | { state: 'pending'; remainingMs: number }
    /** 同期中 */
    | { state: 'syncing' }
    /**
     * HH:MM に同期（at = 終わった時刻 — epoch ms）。detail = 閉じている間の同期（起動したとき）で知らせたこと（両方残した・消せなかった —
     * title に出す。開いたときにもう一度は知らせない）
     */
    | { state: 'synced'; at: number; detail?: string }
    /** 失敗（reason は title に出す — 同期の失敗・フォルダを見張れない） */
    | { state: 'failed'; at: number; reason: string }
    /** 消すかどうかを決めていないものがある（D5 で消さずに止めた — 「S3 同期」のボタンで決める。reason は title に出す） */
    | { state: 'held'; at: number; reason: string }
    /** その note・場所の同期の基準がまだ無い — 最初の同期はボタンで（reason は title に出す） */
    | { state: 'needs-manual'; reason: string };

export interface AutoSyncNotice {
    level: 'warning' | 'error';
    text: string;
}

export interface AutoSyncHost {
    /**
     * 秒数（全体で共通）と、autoEnabled が無いときのオン・オフ。notePath = どの note の数え方か（全体の設定の読み方が note ごとに引けるように —
     * 画面に出す秒数と同じ 1 か所から読む）
     */
    settings(notePath?: string): AutoSyncSettings;
    /**
     * spec 20261214-1335-sync-global-defaults D2: その note で自動同期を使うか（この PC の実効の値 — ノートの上書き → 全体が有効なら全体の
     * 自動同期 → オフ）。無ければ settings().enabled（全体で 1 つ）
     */
    autoEnabled?(notePath: string): boolean;
    /**
     * 保存してある同期先（S3 = outline.note の s3BucketPath — ここは中身を見ない文字列。runAuto・established・ctx.bucketPath にそのまま渡す）。
     * 無い・空なら null
     */
    bucketPath(notePath: string): string | null;
    watch: AutoSyncWatch;
    /** 背景の同期（画面を止めない・開き直さない・聞かない — D4）。投げたら失敗として扱う */
    runAuto(notePath: string, ctx: AutoSyncRunContext): Promise<AutoSyncOutcome>;
    /** 状態が変わった（Notes のパネルへ — 閉じた note には呼ばない） */
    status(notePath: string, status: AutoSyncStatus): void;
    /** 知らせる（VS Code の通知・デスクトップ版の toast — 聞かない） */
    notify(notePath: string, notice: AutoSyncNotice): void;
    t: Translate;
    clock?: AutoSyncClock;
    /** 知らせの文に入れる note の名前（既定はフォルダの名前） */
    noteLabel?(notePath: string): string;
    /** ファイルの今の様子（既定 fs.lstatSync — 'absent'・'dir'・大きさと mtime） */
    statSig?(absPath: string): string;
    /**
     * その note・場所の同期の基準ができているか（一度最後まで同期した）。できていなければ自動同期（変更・開いたとき）はしない — 基準の無い
     * 同期は newer-wins で、新しいコンピューターで作ったばかりの骨組みが S3 の中身を上書きする（既定: できている）
     */
    established?(notePath: string, bucketPath: string): boolean;
    /** 同期（自動・手動）が終わった（走っている印を外したあと — 同期の間に止めていた画面・ツリーの読み直しをここで） */
    runEnded?(notePath: string): void;
    /** その note の同期先の画面の文の鍵（知らせ・状態の title — 同期先の入口が持つ。S3 = notes-s3-sync の S3_SYNC_TEXTS） */
    texts(notePath: string): SyncTexts;
    warn?(msg: string, err?: unknown): void;
}

/** 変更として数えない relPath（同期しないもの — 同期の一時ファイル・atomic-write の tmp・.DS_Store など・.fractal-trash/。note のフォルダ自体） */
export function isAutoSyncIgnoredPath(relPath: string): boolean {
    if (!relPath || relPath === '.') { return true; }
    return isSyncExcluded(relPath);
}

/**
 * relPath の比べ方（Unicode の書き方をそろえる。大文字小文字を区別しない OS — macOS・Windows の既定 — では大文字小文字も。
 * 飛ばしすぎは次の同期へ回るだけ — 取りこぼして保存していない文書を書き換えるより安全）
 */
export function autoSyncPathKey(relPath: string, platform: string = process.platform): string {
    const n = String(relPath || '').normalize('NFC');
    return platform === 'darwin' || platform === 'win32' ? n.toLowerCase() : n;
}

/**
 * VS Code のエディタで保存していない文書のうち、note のフォルダの中のもの（relPath の比べ方の鍵 — autoSyncPathKey）。D4: 自動同期は聞かずに
 * 飛ばす（保存されたら、その変更で次の同期）
 */
export function dirtyDocumentRelPaths(
    notePath: string,
    docs: ReadonlyArray<{ isDirty: boolean; uri: { fsPath: string; scheme?: string } }>,
    platform: string = process.platform,
): Set<string> {
    const root = path.resolve(notePath);
    const out = new Set<string>();
    for (const d of docs) {
        if (!d || !d.isDirty || !d.uri || (d.uri.scheme && d.uri.scheme !== 'file')) { continue; }
        const rel = path.relative(root, path.resolve(d.uri.fsPath));
        if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) { continue; }
        out.add(autoSyncPathKey(rel.split(path.sep).join('/'), platform));
    }
    return out;
}

/** ファイルの今の様子（同期が書いた直後と同じか比べる） */
export function fileSignature(absPath: string): string {
    try {
        const st = fs.lstatSync(absPath);
        if (st.isDirectory()) { return 'dir'; }
        return `${st.size}:${st.mtimeMs}:${st.ino}`;
    } catch {
        return 'absent';
    }
}

/** Node の fs.watch（recursive）で note のフォルダを見張る（OS の仕組み — workspace に関係なく上がる。ADRL-0084 と同じ）。張れなければ null */
export function createFsWatch(
    fsNs: { watch(root: string, opts: { recursive: boolean }, cb: (event: string, filename: string | Buffer | null) => void): { close(): void; on?(ev: 'error', cb: (e: unknown) => void): unknown } } = fs,
    warn: (msg: string, err?: unknown) => void = (m, e) => console.warn(m, e),
): AutoSyncWatch {
    return (root, onChange, onError) => {
        let handle: { close(): void; on?(ev: 'error', cb: (e: unknown) => void): unknown };
        try {
            handle = fsNs.watch(root, { recursive: true }, (_event, filename) => {
                try {
                    onChange(filename === null || filename === undefined ? null : String(filename).split(path.sep).join('/'));
                } catch (e) {
                    warn('[fractal] S3 auto sync: could not count a change:', e);   // 見張りの受け口から投げない（拡張機能を落とさない）
                }
            });
        } catch (e) {
            warn('[fractal] S3 auto sync: could not watch the note folder:', e);
            return null;
        }
        let closed = false;
        const close = () => {
            if (closed) { return; }
            closed = true;
            try { handle.close(); } catch { /* もう閉じた */ }
        };
        // FSWatcher は EventEmitter — 'error' の受け口が無いと（見張っていたフォルダを消した等）拡張機能ごと落ちる。見張れなくなったことは
        // 呼ぶ側へ知らせる（黙って止まると、変更が送られないのに「同期しました」のまま — 2026-12-11 のレビュー）
        if (typeof handle.on === 'function') {
            handle.on('error', (e: unknown) => {
                warn('[fractal] S3 auto sync: stopped watching the note folder:', e);
                const wasOpen = !closed;
                close();
                if (wasOpen && onError) {
                    try { onError(e); } catch (err) { warn('[fractal] S3 auto sync: could not report the watch error:', err); }
                }
            });
        }
        return { dispose: close };
    };
}

// ────────────────────────────────────────────────
// 数え方（D2・D3・D6・D7）
// ────────────────────────────────────────────────

interface NoteState {
    note: string;
    open: boolean;
    watcher: AutoSyncWatchHandle | null;
    /** 保存してある S3 の場所（開いたとき・outline.note が変わったとき・同期の前に読み直す） */
    bucket: string | null;
    timer: unknown;
    dueAt: number | null;
    /** 走っている同期（自動・手動 — 同時に 1 つ） */
    running: Promise<void> | null;
    /** 走っている同期の間に来た変更（終わってから、同期が書いたもの以外があればもう一度数え始める） */
    eventsDuringRun: Set<string>;
    unknownDuringRun: boolean;
    /** 走っている同期が終わるのを待っている手動の同期の数 */
    manualQueued: number;
    /** 同期が書いたファイル（relPath → 書いた直後の様子） */
    ownWrites: Map<string, { sig: string; at: number }>;
    lastSyncedAt: number | null;
    /** 最後に知らせた「消せなかったもの」「消さずに止めたもの」（同じならくり返さない） */
    lastDeleteFailedKey: string;
    lastHeldKey: string;
    /** 最後の同期で消さずに止めたもの（D5 — 消すかどうかを決めるまで。状態「確かめが要ります」） */
    held: { at: number; deletes: HeldDeletes } | null;
    /** 閉じている間の同期（起動したとき）で知らせたこと（状態の title に出す — 手動の同期・閉じるまで） */
    backgroundDetail: string | null;
    /** その note・場所の同期の基準がまだ無い（自動同期はしない — 最初の同期はボタンで）・それを知らせた */
    needsManual: boolean;
    needsManualNotified: boolean;
    /** 見張れない（状態の title の文）・知らせた・張り直す timer・次に待つ時間 */
    watchError: { at: number; text: string } | null;
    watchErrorNotified: boolean;
    watchRetryTimer: unknown;
    watchRetryMs: number;
    /** 待っている手動の同期が送ることにした変更がある（手動が送らずに終わったら数え直す） */
    pendingForManual: boolean;
    /** 「あと N 秒」を最後に送った時刻・まとめて送る timer */
    lastPendingEmitAt: number;
    pendingEmitTimer: unknown;
}

export class AutoSyncScheduler {
    private readonly notes = new Map<string, NoteState>();
    /**
     * 失敗が続いている note（閉じて開き直しても続きとして数える — 続いている間 1 回だけ知らせる）。notified = その失敗を知らせた（同じ理由を
     * ほかの note で知らせた・手動の道がエラーを出したも含む）。知らせる前に閉じた失敗は、次の失敗で知らせる
     */
    private readonly failures = new Map<string, { at: number; reason: string; notified: boolean }>();
    /**
     * 閉じている note の起動したときの同期で知らせることになったもの（takeBackgroundNotices でまとめて受け取る）。同じ理由の失敗は 1 つに
     * まとめて note の名前を並べる（ネットが無いまま起動したとき、登録したノートの数だけ並べない）
     */
    private readonly backgroundNotices: Array<
        | { kind: 'result'; text: string }
        | { kind: 'failed'; labels: string[]; reason: string; texts: SyncTexts }
    > = [];
    private readonly clock: AutoSyncClock;
    private disposed = false;

    constructor(private readonly host: AutoSyncHost) {
        this.clock = host.clock || REAL_CLOCK;
    }

    /** note を開いた（D3: オンで S3 の場所があれば 1 回同期する）。同じ note を開き直したときは、まだ走っている前の同期のあとに */
    open(notePath: string): void {
        if (this.disposed) { return; }
        const s = this.stateFor(notePath);
        s.open = true;
        this.refreshState(s);
        if (this.enabledFor(notePath) && s.bucket) { this.startRun(s, 'open'); }
    }

    /** note を閉じた（D7: 待たせない — 待っていた同期は取り消し、見張りをやめる。走っている同期は終わるまで続ける） */
    close(notePath: string): void {
        const s = this.notes.get(notePath);
        if (!s) { return; }
        s.open = false;
        this.cancelTimer(s);
        this.cancelWatchRetry(s);
        this.cancelPendingEmit(s);
        this.stopWatch(s);
        s.eventsDuringRun.clear();
        s.unknownDuringRun = false;
        s.pendingForManual = false;
        if (!s.running && s.manualQueued === 0) { this.notes.delete(notePath); }
    }

    /** 設定・S3 の場所が変わった（note を省くと開いている全部）: 見張りを張る・やめる、状態を出し直す */
    refresh(notePath?: string): void {
        // オフにしたら、閉じている note の失敗の続きも忘れる（オンに戻して開き直したあとの失敗は新しい失敗として知らせる — note ごと: D2）
        if (!notePath) {
            for (const n of Array.from(this.failures.keys())) { if (!this.enabledFor(n)) { this.failures.delete(n); } }
            // 閉じている note の「最初の同期はボタンで」（起動したときの背景の同期 — D7）も、オフにしたら忘れる
            for (const st of Array.from(this.notes.values())) {
                if (!st.open && !st.running && st.manualQueued === 0 && !this.enabledFor(st.note)) { this.notes.delete(st.note); }
            }
        }
        const targets = notePath ? [this.notes.get(notePath)].filter((x): x is NoteState => !!x) : Array.from(this.notes.values());
        for (const s of targets) { this.refreshState(s); }
    }

    /** 今の状態（webview が Tools タブを開いたときに頼む） */
    statusOf(notePath: string): AutoSyncStatus {
        const s = this.notes.get(notePath);
        return s ? this.computeStatus(s) : { state: 'off' };
    }

    /** その note の同期（自動・手動）が走っている（host は、その間 watcher からの台帳の読み直しを止める — 終わったら runEnded） */
    isRunning(notePath: string): boolean {
        const s = this.notes.get(notePath);
        return !!(s && s.running);
    }

    /**
     * 手動の同期（ボタン — Remote Delete & Upload・Local Delete & Download も）。待っている自動同期は取り消し、走っている同期が終わってから
     * 走らせる（同時に 1 つ — 待つときは onWait を呼ぶ: 画面に「自動同期が終わるのを待っています」）。待っている間にその note を閉じたら
     * 走らせない（D7 — 画面はもう無い）。手動の道は自分で画面を止め・聞き・知らせる（ここは状態だけ）。手動の同期が送らずに終わったら
     * （保存していない文書の確かめで止めた・失敗した）、取り消した自動同期の変更を数え直す。終わったら返る
     */
    async runManual(
        notePath: string,
        fn: (ctx: AutoSyncRunContext) => Promise<AutoSyncOutcome>,
        opts: { onWait?: () => void } = {},
    ): Promise<void> {
        const s = this.stateFor(notePath);
        const wasOpen = s.open;
        let pending = s.dueAt !== null;
        this.cancelTimer(s);
        s.manualQueued++;
        try {
            if (s.running && opts.onWait) {
                try { opts.onWait(); } catch (e) { this.warn('[fractal] S3 auto sync: could not show the wait:', e); }
            }
            while (s.running) { await s.running; }
        } finally {
            s.manualQueued--;
        }
        if (wasOpen && !s.open) {
            // 待っている間に閉じた — 走らせない（待っていた変更は次に開いたときの同期で送る — D7）
            if (!s.running && s.manualQueued === 0 && this.notes.get(notePath) === s) { this.notes.delete(notePath); }
            return;
        }
        // 待っている間に数え始めたもの（走っていた同期の途中の変更）も、この手動の同期が送る
        pending = pending || s.dueAt !== null || s.pendingForManual;
        s.pendingForManual = false;
        this.cancelTimer(s);
        const box: { outcome: AutoSyncOutcome } = { outcome: { status: 'failed', reason: '' } };
        await this.execute(s, 'manual', async (ctx) => {
            box.outcome = await fn(ctx);
            return box.outcome;
        });
        if (pending && box.outcome.status !== 'ok' && s.open && s.dueAt === null && !s.running && s.manualQueued === 0
            && this.enabledFor(s.note) && s.bucket && !s.needsManual && !this.disposed) {
            this.arm(s, this.host.settings(s.note).delaySeconds);
        }
    }

    /**
     * spec 20261214-1335-sync-global-defaults D7: 開いていない note を背景で 1 回同期する（起動したとき — 自動同期と同じ host.runAuto: 画面を
     * 止めない・開き直さない・聞かない。ADR-0019 の削除の止め方）。同時に 1 つ（手動とも — 走っていれば何もしない）。開いている note は open() の
     * 同期と見張りに任せる・その note で自動同期を使わない・同期先が無い、なら何もしない（null）。その note・同期先の基準がまだ無ければ同期せず
     * （ADR-0019 — 自動同期は一度手で同期したあと）、状態を「最初の同期はボタンで」にして返す（閉じている note では知らせない — 開いたときに出る）
     */
    async runInBackground(notePath: string): Promise<AutoSyncOutcome | null> {
        if (this.disposed) { return null; }
        const existing = this.notes.get(notePath);
        if (existing && (existing.open || existing.running || existing.manualQueued > 0)) { return null; }
        if (!this.enabledFor(notePath)) { return null; }
        const s = this.stateFor(notePath);
        this.setBucket(s, this.readBucket(notePath));
        if (!s.bucket) {
            if (!s.open && !s.running && s.manualQueued === 0 && this.notes.get(notePath) === s) { this.notes.delete(notePath); }
            return null;
        }
        if (!this.isEstablished(s)) {
            s.needsManual = true;
            return { status: 'needs-manual' };
        }
        s.needsManual = false;
        const box: { outcome: AutoSyncOutcome } = { outcome: { status: 'cancelled' } };
        await this.execute(s, 'startup', async (ctx) => {
            try {
                box.outcome = await this.host.runAuto(notePath, ctx);
            } catch (e) {
                box.outcome = { status: 'failed', reason: e instanceof Error ? e.message : String(e) };
                throw e;
            }
            return box.outcome;
        });
        return box.outcome;
    }

    /**
     * 閉じている note の起動したときの同期（runInBackground）で知らせることになったものを受け取る（受け取ったら空に — 呼ぶ側が 1 回まとめて
     * 知らせる。文には note の名前が入る）
     */
    takeBackgroundNotices(): AutoSyncNotice[] {
        const out: AutoSyncNotice[] = [];
        for (const n of this.backgroundNotices.splice(0)) {
            if (n.kind === 'result') {
                out.push({ level: 'warning', text: n.text });
            } else {
                out.push({ level: 'error', text: autoSyncFailedText(n.labels.join(', '), n.reason, this.host.t, n.texts) });
            }
        }
        return out;
    }

    dispose(): void {
        this.disposed = true;
        for (const s of this.notes.values()) {
            s.open = false;
            this.cancelTimer(s);
            this.cancelWatchRetry(s);
            this.cancelPendingEmit(s);
            this.stopWatch(s);
        }
        this.notes.clear();
    }

    // ── 内側 ──

    private stateFor(notePath: string): NoteState {
        let s = this.notes.get(notePath);
        if (!s) {
            s = {
                note: notePath, open: false, watcher: null, bucket: null, timer: null, dueAt: null, running: null,
                eventsDuringRun: new Set(), unknownDuringRun: false, manualQueued: 0, ownWrites: new Map(),
                lastSyncedAt: null, lastDeleteFailedKey: '', lastHeldKey: '', held: null, backgroundDetail: null, needsManual: false, needsManualNotified: false,
                watchError: null, watchErrorNotified: false, watchRetryTimer: null, watchRetryMs: WATCH_RETRY_MS, pendingForManual: false,
                lastPendingEmitAt: -Infinity, pendingEmitTimer: null,
            };
            this.notes.set(notePath, s);
        }
        return s;
    }

    private readBucket(notePath: string): string | null {
        let b: string | null = null;
        try { b = this.host.bucketPath(notePath); } catch { b = null; }
        return b && b.trim() ? b.trim() : null;
    }

    private refreshState(s: NoteState): void {
        if (!s.open) { return; }
        this.setBucket(s, this.readBucket(s.note));
        if (this.enabledFor(s.note)) {
            // S3 の場所がまだ無い note も見張る（場所を保存した outline.note の変更で数え始める — 数えるのは場所があるときだけ）。
            // 見張れなくて張り直しを待っている間は、その timer に任せる
            if (!s.watcher && s.watchRetryTimer === null) { this.startWatch(s); }
        } else {
            this.stopWatch(s);
            this.cancelWatchRetry(s);
            s.watchError = null;
            s.watchErrorNotified = false;
            s.watchRetryMs = WATCH_RETRY_MS;
            this.cancelTimer(s);
            // オフにしたら失敗の続きも忘れる（オンに戻したときに古い「同期に失敗しました」を出さない）
            this.failures.delete(s.note);
        }
        this.emitStatus(s);
    }

    /** 保存してある S3 の場所を覚える（変わったら、基準がまだ無いという判定・その知らせをやり直す — 別の場所の基準かもしれない） */
    private setBucket(s: NoteState, bucket: string | null): boolean {
        if (s.bucket === bucket) { return false; }
        s.bucket = bucket;
        s.needsManual = false;
        s.needsManualNotified = false;
        return true;
    }

    private startWatch(s: NoteState): void {
        let handle: AutoSyncWatchHandle | null = null;
        let failure: unknown = null;
        try {
            handle = this.host.watch(
                s.note,
                (rel) => this.onChange(s, rel),
                (e) => { if (handle && s.watcher === handle) { this.watchFailed(s, e); } },
            );
        } catch (e) {
            failure = e;
            handle = null;
        }
        if (!handle) {
            this.watchFailed(s, failure);
            return;
        }
        s.watcher = handle;
        if (s.watchError) {
            s.watchError = null;
            this.emitStatus(s);
        }
    }

    /**
     * 見張れない・見張れなくなった（inotify の上限・見張っていたフォルダが消えた — 2026-12-11 のレビュー）: 変更が送られないのに「同期しました」の
     * ままにしない — 状態を「失敗（フォルダを見張れない）」にして 1 回知らせ、少し待って張り直す（待つ時間は倍に — 10 分まで）
     */
    private watchFailed(s: NoteState, err: unknown): void {
        this.warn('[fractal] S3 auto sync: could not watch the note folder:', err);
        this.stopWatch(s);
        if (this.disposed || !s.open || this.notes.get(s.note) !== s || !this.enabledFor(s.note)) { return; }
        const detail = err instanceof Error ? err.message : err ? String(err) : '';
        s.watchError = { at: this.clock.now(), text: autoSyncWatchFailedText(this.label(s.note), detail, this.host.t, this.texts(s.note)) };
        if (!s.watchErrorNotified) {
            s.watchErrorNotified = true;
            try { this.host.notify(s.note, { level: 'warning', text: s.watchError.text }); } catch (e) { this.warn('[fractal] S3 auto sync: could not notify:', e); }
        }
        this.emitStatus(s);
        this.cancelWatchRetry(s);
        const ms = s.watchRetryMs;
        s.watchRetryMs = Math.min(s.watchRetryMs * 2, WATCH_RETRY_MAX_MS);
        s.watchRetryTimer = this.clock.setTimeout(() => {
            s.watchRetryTimer = null;
            if (!this.disposed && s.open && !s.watcher && this.notes.get(s.note) === s && this.enabledFor(s.note)) { this.startWatch(s); }
        }, ms);
    }

    private cancelWatchRetry(s: NoteState): void {
        if (s.watchRetryTimer !== null) { this.clock.clearTimeout(s.watchRetryTimer); }
        s.watchRetryTimer = null;
    }

    private cancelPendingEmit(s: NoteState): void {
        if (s.pendingEmitTimer !== null) { this.clock.clearTimeout(s.pendingEmitTimer); }
        s.pendingEmitTimer = null;
    }

    private stopWatch(s: NoteState): void {
        const w = s.watcher;
        s.watcher = null;
        if (w) { try { w.dispose(); } catch { /* もう閉じた */ } }
    }

    private cancelTimer(s: NoteState): void {
        if (s.timer !== null) { this.clock.clearTimeout(s.timer); }
        const wasPending = s.dueAt !== null;
        s.timer = null;
        s.dueAt = null;
        if (wasPending) { this.cancelPendingEmit(s); }
        if (wasPending && s.open) { this.emitStatus(s); }
    }

    private onChange(s: NoteState, relPath: string | null): void {
        if (this.disposed || !s.open || this.notes.get(s.note) !== s) { return; }
        if (!this.enabledFor(s.note)) { return; }
        let rel: string | null = null;
        if (relPath !== null) {
            rel = relPath.replace(/^\/+/, '').normalize('NFC');
            if (isAutoSyncIgnoredPath(rel)) { return; }
            if (rel === 'outline.note') {
                // S3 の場所（s3BucketPath）を保存した・消した・ほかの端末から受け取った
                if (this.setBucket(s, this.readBucket(s.note))) { this.emitStatus(s); }
            }
        }
        if (!s.bucket) { return; }   // S3 の場所の無い note は数えない
        if (s.running || s.manualQueued > 0) {
            // 同期の途中の変更 — 終わってから、同期が書いたもの以外があればもう一度数え始める
            if (rel === null) { s.unknownDuringRun = true; } else { s.eventsDuringRun.add(rel); }
            return;
        }
        if (rel !== null && !this.isRealChange(s, rel)) { return; }
        // 同期の基準がまだ無い — 数えない（状態は「最初の同期はボタンで」のまま。ほかのウィンドウが最初の同期をしたら、ここから数える）
        if (s.needsManual && !this.isEstablished(s)) { return; }
        s.needsManual = false;
        this.arm(s, this.host.settings(s.note).delaySeconds);
    }

    /**
     * 同期が書いたままのファイル・中に書いたフォルダは変更として数えない。ほかのフォルダの知らせは数える（ファイルの入ったフォルダを note へ
     * 移すと、macOS の fs.watch はそのフォルダの知らせを 1 つ出すだけ — 2026-12-11 のレビュー）
     */
    private isRealChange(s: NoteState, rel: string): boolean {
        const sig = this.sig(path.join(s.note, ...rel.split('/')));
        const own = s.ownWrites.get(rel);
        return !(own && own.sig === sig);
    }

    private sig(absPath: string): string {
        try {
            return this.host.statSig ? this.host.statSig(absPath) : fileSignature(absPath);
        } catch {
            return 'absent';
        }
    }

    private recordOwnWrite(s: NoteState, relPath: string): void {
        const rel = String(relPath || '').replace(/^\/+/, '').normalize('NFC');
        if (!rel) { return; }
        const at = this.clock.now();
        s.ownWrites.set(rel, { sig: this.sig(path.join(s.note, ...rel.split('/'))), at });
        // 中に書いたフォルダ（受け取った画像の images/ を作った・中のファイルを書いた・ゴミ箱へ移した — そのフォルダの知らせも来る）
        const parts = rel.split('/');
        for (let i = 1; i < parts.length; i++) { s.ownWrites.set(parts.slice(0, i).join('/'), { sig: 'dir', at }); }
    }

    private pruneOwnWrites(s: NoteState): void {
        const now = this.clock.now();
        for (const [k, v] of s.ownWrites) { if (now - v.at > OWN_WRITE_TTL_MS) { s.ownWrites.delete(k); } }
    }

    /** 最後の変更から N 秒で同期する（数え直す） */
    private arm(s: NoteState, delaySeconds: number): void {
        if (s.timer !== null) { this.clock.clearTimeout(s.timer); }
        const ms = clampAutoSyncDelay(delaySeconds) * 1000;
        const wasPending = s.dueAt !== null;
        s.dueAt = this.clock.now() + ms;
        s.timer = this.clock.setTimeout(() => {
            s.timer = null;
            s.dueAt = null;
            this.cancelPendingEmit(s);
            this.startRun(s, 'change');
        }, ms);
        if (wasPending) { this.emitPendingThrottled(s); } else { this.emitStatus(s); }
    }

    /**
     * 数え直した「あと N 秒」は 1 秒に 1 回まで送る（まとめて足した・消した数百のファイルで、同じ状態の message を数百送らない — 残りの秒は
     * webview が数える）。間に来た数え直しは、間が空いたときに 1 回（その時の残りの秒）
     */
    private emitPendingThrottled(s: NoteState): void {
        if (s.pendingEmitTimer !== null) { return; }
        const wait = s.lastPendingEmitAt + PENDING_EMIT_INTERVAL_MS - this.clock.now();
        if (wait <= 0) {
            this.emitStatus(s);
            return;
        }
        s.pendingEmitTimer = this.clock.setTimeout(() => {
            s.pendingEmitTimer = null;
            if (s.dueAt !== null) { this.emitStatus(s); }
        }, wait);
    }

    private startRun(s: NoteState, kind: 'change' | 'open'): void {
        if (this.disposed || !s.open) { return; }
        if (s.running || s.manualQueued > 0) {
            // 同期が走っている（開き直した note の前の同期・手動の同期）— 終わってからもう一度数え始める
            s.unknownDuringRun = true;
            return;
        }
        this.setBucket(s, this.readBucket(s.note));
        if (!this.enabledFor(s.note) || !s.bucket) {
            this.emitStatus(s);
            return;
        }
        if (!this.isEstablished(s)) {
            // 同期の基準がまだ無い（新しいコンピューター・場所を変えた・基準を掃除した）— 自動同期はしない（最初の同期はボタンで）
            this.markNeedsManual(s);
            return;
        }
        s.needsManual = false;
        this.execute(s, kind, (ctx) => this.host.runAuto(s.note, ctx));
    }

    /** その note・場所の同期の基準ができているか（host.established が無ければできているとみなす。確かめられなければ、できていない側に倒す） */
    private isEstablished(s: NoteState): boolean {
        if (!this.host.established || !s.bucket) { return true; }
        try {
            return this.host.established(s.note, s.bucket);
        } catch (e) {
            this.warn('[fractal] S3 auto sync: could not read the sync base:', e);
            return false;
        }
    }

    /** 同期の基準がまだ無い: 状態「最初の同期はボタンで」・1 回だけ知らせる（場所が変わる・最初の同期をするまで） */
    private markNeedsManual(s: NoteState): void {
        s.needsManual = true;
        if (s.open && !s.needsManualNotified) {
            s.needsManualNotified = true;
            try {
                this.host.notify(s.note, { level: 'warning', text: autoSyncNeedsFirstSyncText(this.label(s.note), this.host.t, this.texts(s.note)) });
            } catch (e) {
                this.warn('[fractal] S3 auto sync: could not notify:', e);
            }
        }
        this.emitStatus(s);
    }

    /**
     * 同期を 1 つ走らせる（同時に 1 つ — 走らせる前に s.running を入れ、終わったら外す）。終わったら解決する promise を返す（投げない）
     */
    private execute(s: NoteState, kind: AutoSyncRunKind, fn: (ctx: AutoSyncRunContext) => Promise<AutoSyncOutcome>): Promise<void> {
        let done!: () => void;
        const running = new Promise<void>((resolve) => { done = resolve; });
        s.running = running;
        void this.runBody(s, kind, fn, running)
            .catch((e: unknown) => this.warn('[fractal] S3 auto sync: the sync ended unexpectedly:', e))
            .finally(() => {
                if (s.running === running) { s.running = null; }
                done();
            });
        return running;
    }

    private async runBody(s: NoteState, kind: AutoSyncRunKind, fn: (ctx: AutoSyncRunContext) => Promise<AutoSyncOutcome>, running: Promise<void>): Promise<void> {
        s.eventsDuringRun.clear();
        s.unknownDuringRun = false;
        this.pruneOwnWrites(s);
        if (s.open) { this.host.status(s.note, this.computeStatusRunning(s)); }
        const ctx: AutoSyncRunContext = {
            kind,
            bucketPath: s.bucket || '',
            recordLocalWrite: (rel) => this.recordOwnWrite(s, rel),
        };
        let outcome: AutoSyncOutcome;
        try {
            outcome = await fn(ctx);
        } catch (e) {
            outcome = { status: 'failed', reason: e instanceof Error ? e.message : String(e) };
        }
        // 走っている同期を外してから（待っている手動の同期・開き直した note が次へ進めるように）
        if (s.running === running) { s.running = null; }
        // 同期の間に止めていた画面・ツリーの読み直し（host — 走っている印を外したあとに）
        if (this.host.runEnded) {
            try { this.host.runEnded(s.note); } catch (e) { this.warn('[fractal] S3 auto sync: could not refresh after the sync:', e); }
        }
        try {
            this.finish(s, kind, outcome);
        } catch (e) {
            this.warn('[fractal] S3 auto sync: could not report the sync:', e);
        }
        // 同期の途中の変更は、終わってからもう一度数え始める（同期が書いたもののはね返りは数えない）。ほかで同期中だった・書いている途中で今回は
        // 飛ばしたファイルがある（busySkipped — 開く前に書いたものは知らせが来ない）— N 秒あとにもう一度
        const skippedBusy = kind !== 'manual' && outcome.status === 'ok' && !!outcome.result && outcome.result.busySkipped.length > 0;
        const changed = s.unknownDuringRun || Array.from(s.eventsDuringRun).some((rel) => this.isRealChange(s, rel))
            || (outcome.status === 'busy' && kind !== 'manual') || skippedBusy;
        s.eventsDuringRun.clear();
        s.unknownDuringRun = false;
        // 手動の同期が待っている — その変更は手動の同期が送る（送らずに終わったら runManual が数え直す）
        if (changed && s.manualQueued > 0) { s.pendingForManual = true; }
        if (changed && s.open && s.manualQueued === 0 && this.enabledFor(s.note) && s.bucket && !s.needsManual && !this.disposed) {
            this.arm(s, this.host.settings(s.note).delaySeconds);
        } else if (s.open) {
            this.emitStatus(s);
        }
        // 閉じている note の状態は持たない — 起動したときの同期のものは残す（止めた削除・失敗・知らせたこと — 開いたときに出す。もう一度知らせない）
        if (!s.open && s.manualQueued === 0 && kind !== 'startup' && this.notes.get(s.note) === s) { this.notes.delete(s.note); }
    }

    /** 同期が終わった: 状態・失敗の続き・知らせ（D6） */
    private finish(s: NoteState, kind: AutoSyncRunKind, outcome: AutoSyncOutcome): void {
        const now = this.clock.now();
        const label = this.label(s.note);
        // 閉じている note の起動したときの同期 — 知らせはまとめて（takeBackgroundNotices）、状態に残す
        const background = kind === 'startup' && !s.open;
        if (outcome.status === 'ok') {
            const keptBothFiles = outcome.result ? outcome.result.keptBothFiles : [];
            const deleteFailedFiles = outcome.result ? outcome.result.deleteFailedFiles : [];
            const held = outcome.heldDeletes || null;
            const deleteFailedKey = deleteFailedFiles.slice().sort().join('\n');
            const heldKey = held ? `${held.goneLocally}/${held.goneOnS3}` : '';
            this.failures.delete(s.note);
            s.lastSyncedAt = now;
            // 最後まで同期した（手動の最初の同期で基準ができた・自動は基準があった）。消さずに止めたものは、決めるまで状態に出す
            s.needsManual = false;
            s.needsManualNotified = false;
            s.held = held ? { at: now, deletes: held } : null;
            if (kind !== 'manual') {
                // 両方残した・消せなかった・消さずに止めた、のときだけ 1 回（同じ消せなかったもの・止めたものは同期のたびにくり返さない）
                const text = s.open || background ? autoSyncNoticeText({
                    note: label,
                    keptBothFiles,
                    deleteFailedFiles: deleteFailedKey !== s.lastDeleteFailedKey ? deleteFailedFiles : [],
                    heldDeletes: held && heldKey !== s.lastHeldKey ? held : null,
                }, this.host.t, this.texts(s.note)) : null;
                if (text && s.open) {
                    this.host.notify(s.note, { level: 'warning', text });
                } else if (text) {
                    this.backgroundNotices.push({ kind: 'result', text });
                    s.backgroundDetail = text;
                }
            } else {
                // 手動の同期は自分で知らせた — 閉じている間に知らせたことは、もう状態に出さない
                s.backgroundDetail = null;
            }
            // 手動の同期は自分で知らせた — 同じことを次の自動同期でくり返さない
            s.lastDeleteFailedKey = deleteFailedKey;
            s.lastHeldKey = heldKey;
            return;
        }
        if (outcome.status === 'needs-manual') {
            if (kind !== 'manual') { this.markNeedsManual(s); }
            return;
        }
        if (outcome.status === 'failed') {
            const reason = outcome.reason || 'error';
            // 続いている間 1 回だけ（閉じて開き直しても続き。手動の同期は自分でエラーを出した — それも知らせたとして数える）。前の失敗を
            // 知らせていなければ（閉じた後の失敗）今知らせる。同じ理由の失敗をほかの note で知らせていれば、その続きとして知らせない
            // （ネットが無いまま開いている note の数だけ同じ知らせを並べない — 状態は note ごとに出す）
            const prev = this.failures.get(s.note);
            let notified = !!prev && prev.notified;
            if (kind === 'manual') {
                notified = true;
            } else if (!notified && background) {
                // 起動したときの同期: まとめて知らせる（同じ理由はまとめて 1 つ — note の名前を並べる。開いている note がもう知らせた理由なら出さない）
                const texts = this.texts(s.note);
                const group = this.backgroundNotices.find((n): n is Extract<typeof n, { kind: 'failed' }> =>
                    n.kind === 'failed' && n.reason === reason && n.texts === texts);
                if (group) {
                    group.labels.push(label);
                } else if (!this.reasonNotifiedElsewhere(s.note, reason)) {
                    this.backgroundNotices.push({ kind: 'failed', labels: [label], reason, texts });
                }
                notified = true;
            } else if (!notified && s.open) {
                if (!this.reasonNotifiedElsewhere(s.note, reason)) {
                    this.host.notify(s.note, { level: 'error', text: autoSyncFailedText(label, reason, this.host.t, this.texts(s.note)) });
                }
                notified = true;
            }
            this.failures.set(s.note, { at: now, reason, notified });
        }
        // busy・cancelled は状態を変えない（busy は N 秒あとにもう一度）
    }

    /** 同じ理由の失敗を、ほかの note でもう知らせている（その失敗が続いている） */
    private reasonNotifiedElsewhere(note: string, reason: string): boolean {
        for (const [n, f] of this.failures) {
            if (n !== note && f.notified && f.reason === reason) { return true; }
        }
        return false;
    }

    /**
     * その note で自動同期を使うか（spec 20261214-1335-sync-global-defaults D2 — host.autoEnabled: この PC の実効の値。無ければ全体で 1 つの
     * settings().enabled）。確かめられなければ使わない側に倒す
     */
    private enabledFor(notePath: string): boolean {
        try {
            return this.host.autoEnabled ? this.host.autoEnabled(notePath) === true : this.host.settings(notePath).enabled === true;
        } catch (e) {
            this.warn('[fractal] S3 auto sync: could not read whether auto sync is on:', e);
            return false;
        }
    }

    private label(notePath: string): string {
        try {
            if (this.host.noteLabel) { return this.host.noteLabel(notePath); }
        } catch { /* フォルダの名前 */ }
        return path.basename(notePath);
    }

    /** その note の同期先の文の鍵（host.texts） */
    private texts(notePath: string): SyncTexts {
        return this.host.texts(notePath);
    }

    private computeStatusRunning(s: NoteState): AutoSyncStatus {
        return this.enabledFor(s.note) && s.bucket ? { state: 'syncing' } : { state: 'off' };
    }

    private computeStatus(s: NoteState): AutoSyncStatus {
        if (!this.enabledFor(s.note) || !s.bucket) { return { state: 'off' }; }
        if (s.running) { return { state: 'syncing' }; }
        if (s.dueAt !== null) { return { state: 'pending', remainingMs: Math.max(0, s.dueAt - this.clock.now()) }; }
        if (s.watchError) { return { state: 'failed', at: s.watchError.at, reason: s.watchError.text }; }
        if (s.needsManual) { return { state: 'needs-manual', reason: autoSyncNeedsFirstSyncText(this.label(s.note), this.host.t, this.texts(s.note)) }; }
        const failure = this.failures.get(s.note);
        if (failure) { return { state: 'failed', at: failure.at, reason: failure.reason }; }
        if (s.held) { return { state: 'held', at: s.held.at, reason: autoSyncHeldText(s.held.deletes, this.host.t, this.texts(s.note)) }; }
        if (s.lastSyncedAt !== null) {
            return s.backgroundDetail ? { state: 'synced', at: s.lastSyncedAt, detail: s.backgroundDetail } : { state: 'synced', at: s.lastSyncedAt };
        }
        return { state: 'idle' };
    }

    private emitStatus(s: NoteState): void {
        if (!s.open) { return; }
        const st = this.computeStatus(s);
        if (st.state === 'pending') { s.lastPendingEmitAt = this.clock.now(); } else { this.cancelPendingEmit(s); }
        try { this.host.status(s.note, st); } catch (e) { this.warn('[fractal] S3 auto sync: could not show the status:', e); }
    }

    private warn(msg: string, err?: unknown): void {
        try { (this.host.warn || ((m: string, e?: unknown) => console.warn(m, e)))(msg, err); } catch { /* 知らせられない */ }
    }
}
