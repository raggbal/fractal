/**
 * canvas-icon-libraries — キャンバスのアイコン集（spec 20261207-1143-canvas-icon-libraries D1〜D5）の host 側の正典。
 *
 * vscode 非依存（Notes の message handler・VS Code 単体の custom editor・Electron・unit テストが同じ関数を呼ぶ — L-20261027-mcp-mirror-drift）。
 * - spec 20261216-0347-icon-library-manager D1 / D7: 集の並びは PC に 1 つの置き場 ~/.fractal/icon-libraries.json（正典 icon-library-store）。
 *   loadCanvasIconLibraries が置き場を読み（無ければ前の設定 fractal.canvas.iconLibraries から 1 回だけ移し — D2）、その行（{ id, name, path }）を
 *   下の関数に渡す（画面のアイコンの一覧・置く・MCP の icons が同じ置き場を読む）。前の形（フォルダのパスの文字の並び）もそのまま受ける
 * - resolveIconLibrarySetting / readIconLibrarySetting: 集の並び（置き場の行か、フォルダの絶対パスの文字 — D1）を集の並びにする
 *   （~ は展開。相対パスは使えない集・同じフォルダは 1 回・ICON_MAX_LIBRARIES まで — 超えた数は omitted で返し、画面で知らせる）
 * - listCanvasIconLibraries: 集ごとにフォルダの下までたどって .svg / .png（ICON_MAX_BYTES まで — D5）を拾い、中のフォルダを分類にし（D1）、
 *   ファイル名から名前を作り、同じ名前の大きさ違いを 1 つにまとめていちばん大きい SVG を使う（D3）。拾った一覧は覚えておき、集のフォルダと
 *   その中のフォルダの更新時刻がどれか変わったら作り直す（D4 — scanIconLibrary）。無い・フォルダでない・読めない集は status で返す（ほかの集は使える）
 * - readCanvasIconThumbs: 一覧の見本の画像（webview が描く見本の分だけ頼む — data URL。1 回の返事の合計の上限を超えた分は deferred —
 *   webview が頼み直す）。集のフォルダを webview の localResourceRoots に足さない（VS Code は options を変えると webview を読み込み直す —
 *   書きかけの canvas・Notes の画面を失う。Electron の shim の webview.ts の注）
 * - placeCanvasIcon: 一覧にあるアイコンを読み、note の images/ へ書く（正典 notes-canvas-host.writeCanvasImageData — 画像の貼り付けと同じ
 *   書き方: 同じ名前は空いた名前・lstat + 'wx'）。label（名前）と icon（どの集のどのファイルから来たか — 集はフォルダの名前）を返す（D2）。
 *   同じ名前（とその空いた名前）で中身が同じ写しが images/ にあれば、書かずにそれを使い回す（D8 — 中身が違えば今までどおり空いた名前）
 *
 * 集のフォルダは読むだけで書かない（D5）。symlink はたどらない・写さない・見本にしない（拾うときも読むときも — L-20261207-symlink-dest-write）。
 * 隠しファイル・__MACOSX（zip を Finder で開いた残り）は拾わない。読むのは今の設定の集の、拾った一覧にあるファイルだけ（webview から来た
 * 値で集の外・一覧に無いものを読まない）。SVG は webview が <img> で描く（中の script は動かない — D5）。
 * 集を読む fs の呼び出しは非同期で、同時に ICON_FS_CONCURRENCY 件まで・1 つ ICON_FS_TIMEOUT_MS まで（応答しないネットワークのドライブ・
 * スリープした NAS で拡張ホストの threadpool を埋めない — 超えた集は unreadable にして ICON_FS_BACKOFF_MS の間は確かめ直さない）。
 * 同じ集の確かめ（realpath・更新時刻・拾い直し）は 1 本にまとめる（scanIconLibrary — 一覧・見本・置くが同時に来ても）。
 */
// spec 20261216-0347-icon-library-manager: 置き場の正典と名前の決め方（集の名前は置き場の名前 — 無い行は今の決め方）
import { iconLibraryNameOf } from './icon-library-names';
import { loadIconLibraries, iconLibraryDisplayName, type IconLibraryEntry, type IconLibraryStoreOptions, type IconLibraryStoreRead } from './icon-library-store';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { imageKindOf, writeCanvasImageData } from './notes-canvas-host';
// アイコンの探し方の正典（画面のアイコンの一覧の検索欄と同じ — canvas-model.js の iconSearchText / iconSearchTerms / iconMatches / iconExactMatch）
// eslint-disable-next-line @typescript-eslint/no-var-requires
const CanvasModel = require('./canvas-model');

const fsp = fs.promises;

/** D5: アイコン 1 つの上限（超えるファイルは拾わない・写さない） */
export const ICON_MAX_BYTES = 2 * 1024 * 1024;
/**
 * 1 つの集でたどるエントリ（ファイル・フォルダ）の上限。AWS Architecture Icons の asset package（2025 年版）は約 5 千件（サービス・リソース・
 * 分類・グループ × 大きさ × SVG / PNG）、Azure は約 700 件 — その 10 倍の余裕。間違えてホームフォルダなどを設定したときに host を長く
 * 待たせない（超えたら truncated — 拾った分だけ出す）
 */
export const ICON_SCAN_MAX_ENTRIES = 60000;
/** たどる深さの上限（AWS の asset package は 3 段・Google Cloud は 2〜3 段）。これより深いフォルダだけ拾わない（ほかのフォルダは読む） */
export const ICON_SCAN_MAX_DEPTH = 12;
/** 1 つの集で拾う .svg / .png のファイルの上限（まとめる前 — 上のエントリの上限の内側の番人） */
export const ICON_SCAN_MAX_FILES = 40000;
/** 1 つの集で出すアイコン（大きさ違いをまとめた後）の上限。webview に送る一覧（1 件 200 バイトほど）の大きさの番人 */
export const ICON_MAX_PER_LIBRARY = 10000;
/** webview に送るアイコンの合計の上限（集の合計。超えた集は capped — 画面で「アイコンが多いので」と知らせる） */
export const ICON_MAX_TOTAL = 20000;
/** 設定の集の数の上限（超えた分は読まない — omittedLibraries で数を返し、画面で知らせる） */
export const ICON_MAX_LIBRARIES = 50;
/**
 * 見本の画像 1 つの上限（これより大きいアイコンは見本を出さない — 名前だけの見本。置くことはできる）。AWS・Azure・Google Cloud の
 * アイコンは数 KB〜数十 KB
 */
export const ICON_THUMB_MAX_BYTES = 512 * 1024;
/** 1 回に頼める見本の数（webview が一度に描く見本は 240 まで） */
export const ICON_THUMBS_MAX_ITEMS = 300;
/**
 * 1 回の見本の返事の合計の上限（data URL の文字数 — webview に送る message の大きさの番人）。超えた分は読まずに deferred（webview は覚えずに
 * 次の頼みで残りだけを頼む — 大きい PNG だけの集でも、何回かに分けて全部の見本が入る）
 */
export const ICON_THUMBS_MAX_TOTAL = 8 * 1024 * 1024;
/**
 * 集を読む fs の呼び出しを同時に何件まで出すか。libuv の threadpool は既定 4 本で、拡張ホスト（ほかの拡張と共有。デスクトップ版は main
 * process）の非同期の fs・dns・zlib も同じ threadpool を使う — 応答しないドライブに当たっても、止まるのはこの数まで
 */
export const ICON_FS_CONCURRENCY = 2;
/** 集を読む fs の呼び出し 1 つの待ち時間の上限（手元のディスクは数 ms。超えたら、その集は読めない — unreadable） */
export const ICON_FS_TIMEOUT_MS = 8000;
/** 待ち時間を超えた集を確かめ直さない間（スリープした NAS・切れた SMB に、パレットを開くたびに待たされない） */
export const ICON_FS_BACKOFF_MS = 30000;

/** 集の状態: ok = 読めた（count = 0 なら中に SVG / PNG が無い）・missing = 無い・not-folder = フォルダでない・unreadable = 読めない（権限・応答しない）・invalid = 絶対パスでない */
export type IconLibraryStatus = 'ok' | 'missing' | 'not-folder' | 'unreadable' | 'invalid';

/** 設定（置き場）の 1 行 */
export interface IconLibraryRef {
    /** 設定に書いた文字・置き場の path（前後の空白を除く — 知らせの横に出す） */
    configured: string;
    /** ~ を展開した絶対パス（置くときの集の印 — webview が返す）。絶対パスでなければ '' */
    key: string;
    /** 置き場の行の id・名前（spec 20261216-0347-icon-library-manager D1 — 前の形の文字の行には無い） */
    id?: string;
    name?: string;
}

/** webview に送る集の 1 件 */
export interface CanvasIconLibrary extends IconLibraryRef {
    /**
     * 画面に出す名前（集の見出し・検索に当たる — フォルダの名前から: 末尾の日付は外し、よく知られた配布物は AWS・Azure に。同じ名前が 2 つ
     * あれば (2)）。画面だけ — 置いたアイコンの icon.library はフォルダの名前そのまま（libraryFolderName — 並び順に依らない）
     */
    name: string;
    status: IconLibraryStatus;
    /** 出すアイコンの数（大きさ違いをまとめた後・送った分） */
    count: number;
    /** その集の上限（エントリ・深さ・ファイル・ICON_MAX_PER_LIBRARY）で途中までしか拾っていない */
    truncated: boolean;
    /** 送るアイコンの合計の上限（ICON_MAX_TOTAL — 前の集で使い切った）のために、この集のアイコンを一部しか（count 0 なら 1 つも）送っていない */
    capped: boolean;
}

/** 集の中の 1 つのアイコン（大きさ違いをまとめた後 — D3） */
export interface IconEntry {
    /** 集のフォルダからの相対パス（/ 区切り — 置くときの印。まとめた大きさ違いのうち使うファイル） */
    path: string;
    /** 名前（ファイル名から — D3。置いた画像の label） */
    name: string;
    /** 分類（中のフォルダ — D1。'' = 集の直下・すべてのアイコンに共通の上のフォルダは除く） */
    category: string;
    ext: 'svg' | 'png';
}

/** webview に送るアイコンの 1 件（lib = libraries の並びの番号） */
export interface CanvasIcon extends IconEntry {
    lib: number;
}

export interface CanvasIconList {
    libraries: CanvasIconLibrary[];
    icons: CanvasIcon[];
    /** 設定の集のうち ICON_MAX_LIBRARIES を超えて読まなかった数（同じフォルダ・空の行・文字でない値は数えない） */
    omittedLibraries: number;
}

/**
 * canvasIconThumbs（host → webview）の 1 件: 見本の画像（data URL。読めない・大きすぎる・一覧に無い = ''）。deferred = 1 回の返事の合計の
 * 上限（ICON_THUMBS_MAX_TOTAL）のために今回は読まなかった（url ''）— webview は覚えずに頼み直す
 */
export interface CanvasIconThumb {
    library: string;
    path: string;
    url: string;
    deferred?: true;
}

/** 1 つの集を拾った結果（覚えておく — dirs の更新時刻が変わったら作り直す） */
export interface IconLibraryScan {
    /** 集のフォルダの実体（realpath） */
    root: string;
    entries: IconEntry[];
    /** path → entry（置く・見本を読むときの引き当て） */
    byPath: Map<string, IconEntry>;
    truncated: boolean;
    /** たどったフォルダ（集のフォルダからの相対パス — '' = 集のフォルダ）と、その時の更新時刻 */
    dirs: Array<[string, number]>;
}

export type IconLibraryScanResult = { status: 'ok'; scan: IconLibraryScan } | { status: Exclude<IconLibraryStatus, 'ok' | 'invalid'> };

export type CanvasIconPlaceError = 'not-found' | 'too-large' | 'not-image' | 'read-failed' | 'write-failed';

/** placeCanvasIcon の返り値（canvasIconPlaced）。detail = 読めない・書けない理由（read-failed / write-failed — host が知らせる） */
export type CanvasIconPlaceResult =
    | { src: string; label: string; icon: { library: string; path: string } }
    | { error: CanvasIconPlaceError; detail?: string };

// ── 集を読む fs（同時に出す数・待ち時間の上限・応答しない集を確かめ直さない間）──

/** 集を読むのに使う fs の呼び出し（unit テストが応答しないドライブ・同時に出した数を確かめるために差し替える — _setIconFsForTest） */
export interface IconFs {
    lstat(p: string): Promise<fs.Stats>;
    stat(p: string): Promise<fs.Stats>;
    realpath(p: string): Promise<string>;
    readdir(p: string): Promise<fs.Dirent[]>;
    open(p: string, flags: number): Promise<fs.promises.FileHandle>;
}

const realFs: IconFs = {
    lstat: (p) => fsp.lstat(p),
    stat: (p) => fsp.stat(p),
    realpath: (p) => fsp.realpath(p),
    readdir: (p) => fsp.readdir(p, { withFileTypes: true }),
    open: (p, flags) => fsp.open(p, flags),
};
let ifs: IconFs = realFs;
let fsTimeoutMs = ICON_FS_TIMEOUT_MS;
let fsBackoffMs = ICON_FS_BACKOFF_MS;
/** 今出している呼び出しの数・待っている呼び出し（ICON_FS_CONCURRENCY を超えた分） */
let fsActive = 0;
const fsQueue: Array<() => void> = [];
/** unit テスト用: 同時に出した呼び出しの最大・出した数 */
let fsMaxActive = 0;
let fsCalls = 0;
/** 待ち時間を超えた集（key）→ 確かめ直してよい時刻 */
const backoffUntil = new Map<string, number>();

function backedOff(key: string): boolean {
    const t = backoffUntil.get(key);
    if (t === undefined) { return false; }
    if (Date.now() < t) { return true; }
    backoffUntil.delete(key);
    return false;
}

function timeoutError(): NodeJS.ErrnoException {
    return Object.assign(new Error('the icon library folder did not respond in time'), { code: 'ETIMEDOUT' });
}

function isTimeout(e: unknown): boolean {
    return !!e && typeof e === 'object' && (e as NodeJS.ErrnoException).code === 'ETIMEDOUT';
}

/** 読めないものは null（そのフォルダ・ファイルだけ飛ばす）。待ち時間を超えたら投げる（途中までの一覧を、読めた一覧として覚えない） */
function nullUnlessTimeout(e: unknown): null {
    if (isTimeout(e)) { throw e; }
    return null;
}

function runQueuedFs(): void {
    while (fsActive < ICON_FS_CONCURRENCY && fsQueue.length) {
        const job = fsQueue.shift();
        if (job) { job(); }
    }
}

/**
 * 集（key）を読む fs の呼び出し 1 つ: 同時に ICON_FS_CONCURRENCY 件まで（ほかは待つ）・始めてから fsTimeoutMs で諦める（ETIMEDOUT）。
 * 諦めたらその集を fsBackoffMs の間は確かめ直さない（待っている同じ集の呼び出しも出さずに諦める — 応答しないドライブに新しい呼び出しを
 * 積まない）。諦めた呼び出しの枠は空ける（ほかの集は続けて読める — 止まっている呼び出しは集ごとに ICON_FS_CONCURRENCY まで）。
 * 諦めた後に返ってきた値（開いたファイル）は late で片付ける
 */
function iconFs<T>(key: string, call: () => Promise<T>, late?: (v: T) => void): Promise<T> {
    return new Promise<T>((resolve, reject) => {
        fsQueue.push(() => {
            if (backedOff(key)) { reject(timeoutError()); return; }
            fsActive++;
            fsCalls++;
            fsMaxActive = Math.max(fsMaxActive, fsActive);
            let settled = false;
            const release = () => { fsActive--; runQueuedFs(); };
            const timer = setTimeout(() => {
                if (settled) { return; }
                settled = true;
                backoffUntil.set(key, Date.now() + fsBackoffMs);
                release();
                reject(timeoutError());
            }, fsTimeoutMs);
            let p: Promise<T>;
            try { p = Promise.resolve(call()); } catch (e) { p = Promise.reject(e); }
            p.then((v) => {
                if (settled) { if (late) { try { late(v); } catch { /* noop */ } } return; }
                settled = true;
                clearTimeout(timer);
                release();
                resolve(v);
            }, (e) => {
                if (settled) { return; }
                settled = true;
                clearTimeout(timer);
                release();
                reject(e);
            });
        });
        runQueuedFs();
    });
}

/**
 * unit テスト用: 集を読む fs の呼び出しを差し替える（fs の一部 — 応答しないドライブ・同時に出した数を確かめる）・待ち時間・確かめ直さない間を
 * 変える。null で元に戻す。どちらも確かめ直さない集の印は捨てる
 */
export function _setIconFsForTest(o: { fs?: Partial<IconFs>; timeoutMs?: number; backoffMs?: number } | null): void {
    ifs = o && o.fs ? { ...realFs, ...o.fs } : realFs;
    fsTimeoutMs = o && typeof o.timeoutMs === 'number' ? o.timeoutMs : ICON_FS_TIMEOUT_MS;
    fsBackoffMs = o && typeof o.backoffMs === 'number' ? o.backoffMs : ICON_FS_BACKOFF_MS;
    backoffUntil.clear();
}

/** unit テスト用: 集を読む fs の呼び出しを同時に出した最大の数・出した数（reset = 数え直す） */
export function _iconFsStats(reset?: boolean): { maxActive: number; calls: number } {
    const out = { maxActive: fsMaxActive, calls: fsCalls };
    if (reset) { fsMaxActive = fsActive; fsCalls = 0; }
    return out;
}

// ── 設定（D1）──

/**
 * 集の並び（置き場の行 { id, name, path } — spec 20261216-0347-icon-library-manager D1 — か、前の設定 fractal.canvas.iconLibraries の形の文字）を
 * 集の並びにする。文字の並び（1 つの文字も受ける）の各行: 前後の空白を除き、`~` / `~/…` はホームに
 * 展開する。絶対パスでないものは key '' の行（使えない集 — 画面に「絶対パスか ~/ で始まるパスで」）。同じフォルダは 1 回（Windows は大文字
 * 小文字を区別しない）。文字でない値・空の行は数えない。ICON_MAX_LIBRARIES 行まで — 超えた行の数は omitted（画面で知らせる）
 */
export function readIconLibrarySetting(raw: unknown, homeDir?: string): { refs: IconLibraryRef[]; omitted: number } {
    const home = homeDir ?? os.homedir();
    const list: unknown[] = Array.isArray(raw) ? raw : (typeof raw === 'string' ? [raw] : []);
    const refs: IconLibraryRef[] = [];
    const seen = new Set<string>();
    let omitted = 0;
    for (const item of list) {
        // spec 20261216-0347-icon-library-manager D1: 置き場の行（{ id, name, path }）— 名前は置き場の名前（空なら今の決め方）
        const entry = item && typeof item === 'object' && !Array.isArray(item) && typeof (item as IconLibraryEntry).path === 'string' ? item as IconLibraryEntry : null;
        const v = entry ? entry.path : item;
        if (typeof v !== 'string') { continue; }
        const configured = v.trim();
        if (!configured) { continue; }
        const extra: Pick<IconLibraryRef, 'id' | 'name'> = entry ? { ...(typeof entry.id === 'string' ? { id: entry.id } : {}), name: iconLibraryDisplayName(entry) } : {};
        let p = configured;
        if (p === '~') { p = home; } else if (/^~[\\/]/.test(p)) { p = path.join(home, p.slice(2)); }
        let ref: IconLibraryRef;
        if (!path.isAbsolute(p)) {
            ref = { configured, key: '', ...extra };
        } else {
            const key = path.resolve(p);
            const dedupe = process.platform === 'win32' ? key.toLowerCase() : key;
            if (seen.has(dedupe)) { continue; }
            seen.add(dedupe);
            ref = { configured, key, ...extra };
        }
        if (refs.length >= ICON_MAX_LIBRARIES) { omitted++; continue; }
        refs.push(ref);
    }
    return { refs, omitted };
}

/** readIconLibrarySetting の集の並び（ICON_MAX_LIBRARIES まで） */
export function resolveIconLibrarySetting(raw: unknown, homeDir?: string): IconLibraryRef[] {
    return readIconLibrarySetting(raw, homeDir).refs;
}

function sameKey(a: string, b: string): boolean {
    return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
}

// ── 名前・分類（D1 / D3）──

/** よくある大きさの印（16〜1024 — 名前の末尾の 53 などは大きさにしない: Amazon-Route-53） */
const SIZE_TOKEN = '(?:16|20|24|28|32|36|40|44|48|50|56|60|64|72|80|96|100|128|144|192|256|300|512|1024)';
const SEP = '[_\\-\\s]';
/** 大きさ + 明るい / 暗い（Res_Users_48_Light — 大きさだけ外す） */
const SIZE_BEFORE_THEME_RE = new RegExp(`(^|${SEP})(${SIZE_TOKEN})(?:px)?(?=${SEP}(?:light|dark)$)`, 'i');
/** 末尾の大きさ（_64・-512-color・-512-color-rgb・_16x16・48px） */
const TRAILING_SIZE_RE = new RegExp(`(?:^|${SEP})(${SIZE_TOKEN})(?:px|x${SIZE_TOKEN})?(?:${SEP}(?:color|colour|rgb|cmyk))*$`, 'i');
/** 高解像度の印（@2x・以前の AWS の asset package の PNG の @5x・@1.5x） */
const RETINA_RE = /@(\d+(?:\.\d+)?)x$/i;
/** フォルダの名前の末尾の日付（Asset-Package_07312025） */
const DATE_SUFFIX_RE = /[_\-\s]\d{6,8}$/;
/** Azure の番号（10021-icon-service-Virtual-Machine） */
const ID_PREFIX_RE = /^\d{3,}[_\-\s]+/;
/** よくある接頭辞（AWS の Arch_・Arch-Category_・Res_、Azure の icon-service-） */
const KNOWN_PREFIX_RE = /^(?:icon-service|arch-category|arch-group|arch|res)[_\-\s]+/i;
/** 接頭辞だけ（大きさの印を外した残りがこれなら、大きさだけのフォルダ — AWS の分類のアイコンの Arch-Category_16） */
const KNOWN_PREFIX_ONLY_RE = /^(?:icon-service|arch-category|arch-group|arch|res)$/i;
/** 形式だけのフォルダ（Google Cloud の SVG / PNG — 分類にしない。大きさ違いと同じくまとめる） */
const FORMAT_DIR_RE = /^(?:svgs?|pngs?)$/i;
const ICON_FILE_RE = /\.(?:svg|png)$/i;

/** 大きさの印を外した文字と、その大きさ（無ければ 0。@2x などは倍にする） */
function stripSize(s: string): { text: string; size: number } {
    let size = 0;
    let scale = 1;
    let t = s.replace(RETINA_RE, (_m, n: string) => { scale = Number(n) || 1; return ''; });
    t = t.replace(SIZE_BEFORE_THEME_RE, (_m, pre: string, n: string) => { size = Number(n); return pre; });
    if (!size) { t = t.replace(TRAILING_SIZE_RE, (_m, n: string) => { size = Number(n); return ''; }); }
    if (scale > 1) { size = (size || 1) * scale; }
    return { text: t, size };
}

function stripPrefix(s: string): string {
    return s.replace(ID_PREFIX_RE, '').replace(KNOWN_PREFIX_RE, '');
}

/** _・- を空白に（続く空白は 1 つ・前後の空白は除く） */
function humanize(s: string): string {
    return s.replace(/[_-]+/g, ' ').replace(/\s+/g, ' ').trim();
}

/**
 * D3: ファイル名から名前と大きさを作る（_・- を空白に、末尾の大きさ（_48・-512-color・@2x・@5x など）・よくある接頭辞（Arch_・Res_・Azure の
 * 番号と icon-service- など）を外す）。外すと空になる名前（64.svg）はファイル名のまま
 */
export function iconNameFromFileName(fileName: string): { name: string; size: number } {
    const parts = String(fileName || '').split(/[\\/]/);
    const base = parts[parts.length - 1] || '';
    const stem = base.replace(/\.[^.]*$/, '') || base;
    const st = stripSize(stem);
    const name = humanize(stripPrefix(st.text));
    return { name: name || humanize(stem) || stem, size: st.size };
}

/**
 * 分類の 1 段（フォルダの名前）: 名前と同じ外し方 + 末尾の日付。大きさ・形式だけのフォルダ（16・64・SVG・PNG・大きさを外すと接頭辞だけの
 * Arch-Category_16）は ''（分類にしない）
 */
function categorySegment(seg: string): { label: string; size: number } {
    if (FORMAT_DIR_RE.test(seg)) { return { label: '', size: 0 }; }
    const st = stripSize(seg.replace(DATE_SUFFIX_RE, ''));
    if (KNOWN_PREFIX_ONLY_RE.test(st.text.replace(/[_\-\s]+$/, ''))) { return { label: '', size: st.size }; }
    return { label: humanize(stripPrefix(st.text)), size: st.size };
}

/**
 * D2: 置いたアイコンの icon.library に書く値 = 設定の集のフォルダの名前そのまま（Asset-Package_07312025 — 日付も残す。設定の並び順・
 * ほかの集・別の機械の並びに依らない。絶対パスは書かない — 機械ごとに違い、同期の先にホームのパスを出さない）
 */
export function libraryFolderName(key: string): string {
    return path.basename(key) || key;
}

/**
 * 設定の並びの集の画面の名前（置き場の行はその名前 — spec 20261216-0347-icon-library-manager D1。前の形の文字はフォルダの名前から — 名前の決め方は
 * 正典 icon-library-names。同じ名前の 2 つ目からは (2)・(3) … — 置き場は名前を重ねないので、前の形の文字が混ざったときだけ）
 */
function libraryNames(refs: IconLibraryRef[]): string[] {
    const used = new Map<string, number>();
    return refs.map((r) => {
        const base = r.name || (r.key ? iconLibraryNameOf(r.key) : r.configured);
        const k = base.toLowerCase();
        const n = (used.get(k) || 0) + 1;
        used.set(k, n);
        return n === 1 ? base : `${base} (${n})`;
    });
}

interface RawIconFile { rel: string; dirRel: string; name: string; bytes: number }

/**
 * D1 / D3: 拾ったファイルを分類・名前ごとにまとめ、まとめた中で使うファイルを決める（SVG が先・大きさの印が大きい方・バイト数の多い方・
 * パスの順）。分類 = 中のフォルダ（大きさ・形式だけのフォルダは除く。すべてのファイルに共通の上のフォルダも除く — Azure の Icons/）。
 * 並び = 分類 → 名前（数を数として）
 */
function mergeIconFiles(files: RawIconFile[]): IconEntry[] {
    const prepared = files.map((f) => {
        const segs: string[] = [];
        let dirSize = 0;
        for (const seg of f.dirRel ? f.dirRel.split('/') : []) {
            const c = categorySegment(seg);
            if (c.size) { dirSize = Math.max(dirSize, c.size); }
            if (c.label) { segs.push(c.label); }
        }
        const nm = iconNameFromFileName(f.name);
        const ext: 'svg' | 'png' = /\.svg$/i.test(f.name) ? 'svg' : 'png';
        return { f, segs, name: nm.name, size: nm.size || dirSize, ext };
    });
    // すべてに共通の上のフォルダ（分類を区別しない段）
    let common = prepared.length ? prepared[0].segs.slice() : [];
    for (const p of prepared) {
        let i = 0;
        while (i < common.length && i < p.segs.length && common[i] === p.segs[i]) { i++; }
        common = common.slice(0, i);
        if (!common.length) { break; }
    }
    const groups = new Map<string, typeof prepared>();
    for (const p of prepared) {
        const category = p.segs.slice(common.length).join(' / ');
        const key = category.normalize('NFC').toLowerCase() + '\u0000' + p.name.normalize('NFC').toLowerCase();
        const g = groups.get(key);
        if (g) { g.push(p); } else { groups.set(key, [p]); }
    }
    const out: IconEntry[] = [];
    for (const g of groups.values()) {
        g.sort((a, b) => {
            if (a.ext !== b.ext) { return a.ext === 'svg' ? -1 : 1; }
            if (a.size !== b.size) { return b.size - a.size; }
            if (a.f.bytes !== b.f.bytes) { return b.f.bytes - a.f.bytes; }
            return a.f.rel < b.f.rel ? -1 : (a.f.rel > b.f.rel ? 1 : 0);
        });
        const best = g[0];
        out.push({ path: best.f.rel, name: best.name, category: best.segs.slice(common.length).join(' / '), ext: best.ext });
    }
    const cmp = (a: string, b: string) => a.localeCompare(b, 'en', { numeric: true, sensitivity: 'base' });
    out.sort((a, b) => cmp(a.category, b.category) || cmp(a.name, b.name) || (a.path < b.path ? -1 : 1));
    return out;
}

// ── 拾う・覚える（D4）──

/** 集のフォルダ（設定の key）→ 拾った結果 */
const scanCache = new Map<string, IconLibraryScan>();
/** 確かめている途中（同じ集の realpath・更新時刻・拾い直しを同時に 2 本走らせない — 一覧・見本・置くが同時に来ても 1 本） */
const scanInFlight = new Map<string, Promise<IconLibraryScanResult>>();
/** フォルダを全部たどった回数（unit テストが「覚えた一覧を使ったか」を見る） */
let fullScans = 0;

/** unit テスト用: これまでに集のフォルダを全部たどった回数 */
export function _iconLibraryScanCount(): number { return fullScans; }
/** unit テスト用: 覚えた一覧・確かめ直さない集の印を捨てる */
export function _clearIconLibraryCache(): void { scanCache.clear(); backoffUntil.clear(); }

function errorStatus(e: unknown): 'missing' | 'unreadable' {
    const code = e && typeof e === 'object' ? (e as NodeJS.ErrnoException).code : undefined;
    return code === 'ENOENT' || code === 'ENOTDIR' ? 'missing' : 'unreadable';
}

function absOf(root: string, rel: string): string {
    return rel ? path.join(root, ...rel.split('/')) : root;
}

/**
 * 集のフォルダ（実体 root — 設定の key の集）を下までたどる（広さ優先・名前の順）。symlink・隠しファイル・__MACOSX は飛ばす。.svg / .png の
 * うち普通のファイルで 1〜ICON_MAX_BYTES バイトのものを拾う。エントリ・ファイルの上限を超えたらそこで止める（truncated）。深さの上限を
 * 超えるフォルダは、そこだけ拾わずに続ける（truncated）。中のフォルダが読めなければそこだけ飛ばす。集のフォルダが読めない・待ち時間を
 * 超えたら投げる（途中までの一覧を覚えない）
 */
async function walkLibrary(key: string, root: string): Promise<IconLibraryScan> {
    fullScans++;
    const dirs: Array<[string, number]> = [];
    const files: RawIconFile[] = [];
    let seen = 0;
    let truncated = false;
    let depthCut = false;
    const queue: Array<{ rel: string; depth: number }> = [{ rel: '', depth: 0 }];
    for (let qi = 0; qi < queue.length && !truncated; qi++) {
        const d = queue[qi];
        const abs = absOf(root, d.rel);
        let st: fs.Stats;
        let ents: fs.Dirent[];
        try {
            st = await iconFs(key, () => ifs.lstat(abs));
            if (!st.isDirectory()) { if (!d.rel) { throw Object.assign(new Error('not a folder'), { code: 'ENOTDIR' }); } continue; }
            ents = await iconFs(key, () => ifs.readdir(abs));
        } catch (e) {
            if (!d.rel || isTimeout(e)) { throw e; }
            continue;   // 中のフォルダが読めない（権限）— そのフォルダだけ飛ばす
        }
        dirs.push([d.rel, st.mtimeMs]);
        ents.sort((a, b) => (a.name < b.name ? -1 : (a.name > b.name ? 1 : 0)));
        const picked: string[] = [];
        for (const ent of ents) {
            if (++seen > ICON_SCAN_MAX_ENTRIES) { truncated = true; break; }
            const name = ent.name;
            if (name.startsWith('.') || name === '__MACOSX') { continue; }
            if (ent.isSymbolicLink()) { continue; }   // D5: symlink はたどらない・写さない
            const rel = d.rel ? `${d.rel}/${name}` : name;
            if (ent.isDirectory()) {
                // 深すぎるフォルダだけ拾わない（同じ深さのほかのフォルダ・まだ読んでいないフォルダは続けて読む）
                if (d.depth + 1 > ICON_SCAN_MAX_DEPTH) { depthCut = true; continue; }
                queue.push({ rel, depth: d.depth + 1 });
                continue;
            }
            if (ent.isFile() && ICON_FILE_RE.test(name)) { picked.push(rel); }
        }
        // 大きさ（1 つのフォルダの分 — 同時に出すのは ICON_FS_CONCURRENCY まで。lstat: 調べている間に symlink に変わったものは拾わない）
        const stats = await Promise.all(picked.map((rel) => iconFs(key, () => ifs.lstat(absOf(root, rel))).catch(nullUnlessTimeout)));
        for (let i = 0; i < picked.length; i++) {
            const s = stats[i];
            if (!s || !s.isFile() || s.size <= 0 || s.size > ICON_MAX_BYTES) { continue; }
            const rel = picked[i];
            files.push({ rel, dirRel: d.rel, name: rel.slice(rel.lastIndexOf('/') + 1), bytes: s.size });
            if (files.length >= ICON_SCAN_MAX_FILES) { truncated = true; break; }
        }
    }
    const entries = mergeIconFiles(files);
    if (entries.length > ICON_MAX_PER_LIBRARY) { entries.length = ICON_MAX_PER_LIBRARY; truncated = true; }
    return { root, entries, byPath: new Map(entries.map((e) => [e.path, e])), truncated: truncated || depthCut, dirs };
}

/**
 * 覚えた一覧がまだ使えるか: たどったフォルダがどれもフォルダのまま、更新時刻が同じ（中のファイル・フォルダが増えた・消えた・名前が変わったら
 * 変わる）。待ち時間を超えたら投げる
 */
async function stillFresh(key: string, scan: IconLibraryScan): Promise<boolean> {
    const CHUNK = 64;
    for (let i = 0; i < scan.dirs.length; i += CHUNK) {
        const part = scan.dirs.slice(i, i + CHUNK);
        const sts = await Promise.all(part.map(([rel]) => iconFs(key, () => ifs.lstat(absOf(scan.root, rel))).catch(nullUnlessTimeout)));
        for (let j = 0; j < part.length; j++) {
            const s = sts[j];
            if (!s || !s.isDirectory() || s.mtimeMs !== part[j][1]) { return false; }
        }
    }
    return true;
}

/** scanIconLibrary の中身（1 本ずつ）: 確かめ直さない間の集はすぐ unreadable。ほかは realpath・フォルダか・覚えた一覧・拾い直し */
async function checkIconLibrary(key: string): Promise<IconLibraryScanResult> {
    if (backedOff(key)) { return { status: 'unreadable' }; }
    let root: string;
    let st: fs.Stats;
    try {
        root = await iconFs(key, () => ifs.realpath(key));   // 集のフォルダそのものが symlink（~/Icons → 外のディスク）なら実体を見る
        st = await iconFs(key, () => ifs.stat(root));
    } catch (e) {
        scanCache.delete(key);
        return { status: errorStatus(e) };
    }
    if (!st.isDirectory()) { scanCache.delete(key); return { status: 'not-folder' }; }
    try {
        const cached = scanCache.get(key);
        if (cached && cached.root === root && await stillFresh(key, cached)) { return { status: 'ok', scan: cached }; }
        const scan = await walkLibrary(key, root);
        scanCache.set(key, scan);
        return { status: 'ok', scan };
    } catch (e) {
        scanCache.delete(key);
        return { status: errorStatus(e) === 'missing' ? 'missing' : 'unreadable' };
    }
}

/**
 * D4: 集のフォルダ（設定の key — 絶対パス）を拾う。覚えた一覧があり、集のフォルダの実体が同じで、たどったフォルダの更新時刻がどれも同じなら
 * それを返す（読み直さない）。変わっていれば下までたどり直す。無い・フォルダでない・読めない（応答しない）集は status（覚えた一覧は捨てる）。
 * 同じ集への呼び出しが重なったら 1 本の確かめを分け合う（single-flight）
 */
export function scanIconLibrary(key: string): Promise<IconLibraryScanResult> {
    const running = scanInFlight.get(key);
    if (running) { return running; }
    const job = checkIconLibrary(key);
    scanInFlight.set(key, job);
    const done = () => { if (scanInFlight.get(key) === job) { scanInFlight.delete(key); } };
    job.then(done, done);
    return job;
}

/**
 * D1 / D4: 設定の集を全部拾って、webview に出す集とアイコンの一覧にする（集は設定の並び・アイコンは集 → 分類 → 名前の順）。
 * 使えない集（無い・フォルダでない・読めない・絶対パスでない）も status 付きで返す（画面で理由ごとに知らせる — ほかの集は使える）。
 * 送るアイコンの合計が ICON_MAX_TOTAL に達したら、残りの集は capped（一部だけ・1 つも送っていない）。ICON_MAX_LIBRARIES を超えた設定の行は
 * 読まずに数だけ（omittedLibraries）。設定から外した集の覚えた一覧は捨てる
 */
export async function listCanvasIconLibraries(raw: unknown, opts?: { homeDir?: string }): Promise<CanvasIconList> {
    const { refs, omitted } = readIconLibrarySetting(raw, opts?.homeDir);
    const names = libraryNames(refs);
    for (const k of Array.from(scanCache.keys())) {
        if (!refs.some((r) => r.key && sameKey(r.key, k))) { scanCache.delete(k); }
    }
    const libraries: CanvasIconLibrary[] = [];
    const icons: CanvasIcon[] = [];
    for (let i = 0; i < refs.length; i++) {
        const ref = refs[i];
        const lib: CanvasIconLibrary = { configured: ref.configured, key: ref.key, name: names[i], status: 'invalid', count: 0, truncated: false, capped: false, ...(ref.id ? { id: ref.id } : {}) };
        libraries.push(lib);
        if (!ref.key) { continue; }
        const r = await scanIconLibrary(ref.key);
        lib.status = r.status;
        if (r.status !== 'ok') { continue; }
        lib.truncated = r.scan.truncated;
        for (const e of r.scan.entries) {
            if (icons.length >= ICON_MAX_TOTAL) { lib.capped = true; break; }
            icons.push({ lib: i, path: e.path, name: e.name, category: e.category, ext: e.ext });
            lib.count++;
        }
    }
    return { libraries, icons, omittedLibraries: omitted };
}

/**
 * spec 20261216-0347-icon-library-manager D1 / D2 / D7: 今の集の並び = 置き場 ~/.fractal/icon-libraries.json の行（正典 icon-library-store — 無ければ
 * 前の設定 fractal.canvas.iconLibraries から 1 回だけ移す: opts.legacy = 呼ぶ側の今の設定の値・VS Code の仲間とデスクトップ版の settings.json）。
 * 返す libraries をそのまま listCanvasIconLibraries / readCanvasIconThumbs / placeCanvasIcon に渡す（画面のアイコンの一覧・置く・MCP の icons が
 * 同じ並び・同じ名前）。store = 置き場の様子（壊れている・読めないときは libraries が空 — 画面・AI がわけを出す）
 */
export function loadCanvasIconLibraries(opts: IconLibraryStoreOptions = {}): { libraries: IconLibraryEntry[]; store: IconLibraryStoreRead } {
    const store = loadIconLibraries(opts);
    return { libraries: store.libraries, store };
}

// ── 探す（D4 — 画面のアイコンの一覧の検索欄と同じ探し方。spec 20261215-2337-canvas-diagram: MCP の fractal_diagram の icons・node.icon）──

/** 探して当たったアイコン（library = 集の key — placeCanvasIcon に渡す値・path = 集の中のパス） */
export interface CanvasIconHit { library: string; libraryName: string; path: string; name: string; category: string; ext: 'svg' | 'png' }

/** 集を指す値（key・画面の名前・フォルダの名前 — 大文字小文字を問わない）に当たる集の番号 */
function libraryIndexes(list: CanvasIconList, library?: string): Set<number> | null {
    if (library === undefined || library === null || library === '') { return null; }
    const q = String(library).toLowerCase();
    const out = new Set<number>();
    list.libraries.forEach((L, i) => {
        if ((L.key && sameKey(L.key, String(library))) || L.name.toLowerCase() === q || (L.key && path.basename(L.key).toLowerCase() === q) || L.configured === library) { out.add(i); }
    });
    return out;
}

/**
 * 一覧（listCanvasIconLibraries）から query で探す（語を空白で区切り、全部が名前・分類・集の名前・頭文字と略称に含まれるもの — 画面の検索欄と同じ:
 * 正典 CanvasModel.iconSearchText / iconMatches）。library で集を絞る。並びは一覧の並び（集 → 分類 → 名前）
 */
export function searchCanvasIcons(list: CanvasIconList, query: string, opts?: { library?: string }): CanvasIconHit[] {
    const libs = libraryIndexes(list, opts?.library);
    const terms: string[] = CanvasModel.iconSearchTerms(query || '');
    const out: CanvasIconHit[] = [];
    for (const ic of list.icons) {
        if (libs && !libs.has(ic.lib)) { continue; }
        const L = list.libraries[ic.lib];
        if (!CanvasModel.iconMatches(CanvasModel.iconSearchText(ic.name, ic.category, L.name), terms)) { continue; }
        out.push({ library: L.key, libraryName: L.name, path: ic.path, name: ic.name, category: ic.category, ext: ic.ext });
    }
    return out;
}

/**
 * アイコンを 1 つに決める（MCP の fractal_diagram の node.icon）: spec = 探す語（画面の検索欄と同じ探し方 — searchCanvasIcons）か { library, path }
 * （icons が返した一意の指定）。探す語で 2 つ以上に当たったら、名前・配布元の名前を外した名前・頭文字・略称が語そのものと同じもの（正典
 * CanvasModel.iconExactMatch）が 1 つならそれ。決まらなければ { error: 'ambiguous' | 'not-found', candidates }（候補は max 個まで）
 */
export function resolveCanvasIcon(list: CanvasIconList, spec: string | { library?: string; path: string }, opts?: { library?: string; max?: number }):
    { icon: CanvasIconHit } | { error: 'ambiguous' | 'not-found'; candidates: CanvasIconHit[] } {
    const max = opts?.max ?? 20;
    const hitOf = (ic: CanvasIcon): CanvasIconHit => { const L = list.libraries[ic.lib]; return { library: L.key, libraryName: L.name, path: ic.path, name: ic.name, category: ic.category, ext: ic.ext }; };
    if (spec && typeof spec === 'object') {
        // { library, path }: library は集の key（icons の library）・画面の名前（libraryName — AWS など）・フォルダの名前のどれでもよい。library を
        // 省いた path だけは、どの集でも 1 つに決まればそれ（2 つ以上の集にあれば候補）
        const libs = libraryIndexes(list, spec.library);
        const found = list.icons.filter((x) => x.path === spec.path && (!libs || libs.has(x.lib)));
        if (found.length === 1) { return { icon: hitOf(found[0]) }; }
        if (found.length > 1) { return { error: 'ambiguous', candidates: found.slice(0, max).map(hitOf) }; }
        return { error: 'not-found', candidates: [] };
    }
    const q = String(spec || '');
    const hits = searchCanvasIcons(list, q, { library: opts?.library });
    if (hits.length === 1) { return { icon: hits[0] }; }
    if (!hits.length) {
        // 候補: 語のどれかに当たるもの（綴りの近いものを見せる）
        const terms: string[] = CanvasModel.iconSearchTerms(q);
        const near: CanvasIconHit[] = [];
        for (const t of terms) {
            for (const h of searchCanvasIcons(list, t, { library: opts?.library })) {
                if (near.length >= max) { break; }
                if (!near.some((x) => x.library === h.library && x.path === h.path)) { near.push(h); }
            }
        }
        return { error: 'not-found', candidates: near };
    }
    // 語そのものと同じ名前（正典 iconExactMatch — 名前・配布元の名前を外した名前・頭文字・略称）のうち、いちばん短い名前のもの（"s3" →
    // Amazon Simple Storage Service — 同じ略称の Amazon Simple Storage Service Bucket などより短い）。同じ名前が 2 つ以上（大きさ・種類違いの
    // 同じアイコン — AWS の Architecture と Resource など）なら一覧の並びで先のもの（集 → 分類 → 名前の順 — 画面の一覧と同じ）
    const exact = hits.filter((h) => CanvasModel.iconExactMatch(h.name, q));
    if (exact.length) {
        const fold = (t: string) => CanvasModel.searchFold(t).trim();
        const shortest = Math.min(...exact.map((h) => fold(h.name).length));
        const best = exact.filter((h) => fold(h.name).length === shortest);
        if (best.every((h) => fold(h.name) === fold(best[0].name))) { return { icon: best[0] }; }
        return { error: 'ambiguous', candidates: best.concat(exact.filter((h) => best.indexOf(h) < 0)).slice(0, max) };
    }
    return { error: 'ambiguous', candidates: hits.slice(0, max) };
}

// ── グループの名前からアイコンフレームのアイコンを探す（ユーザー依頼 2026-12-16 — MCP の fractal_diagram の図のグループ）──
//   アイコン集のアイコンを使う図で、グループ（フレーム）の名前に合うアイコンがどの集にでもあれば、アイコンフレームにする（呼ぶ側 tools-diagram が
//   決める — 図のノードのどれかが集のアイコンを使っているとき）。控えめに（違うアイコンを付けるより付けない方がよい）: 置き場の全部の集のアイコンの
//   名前・別名を、グループの名前の「芯」と比べる。決まらなければ null（呼ぶ側は今のフレームのまま — 断らない）

/**
 * 名前の頭の会社の名前（アイコンの名前・グループの芯の両方で、無くても同じ — 長い方から）と、その会社（ほかの会社の名前どうしは同じにしない —
 * "Azure Cloud" は AWS の "AWS Cloud" にしない）
 */
const GROUP_ICON_VENDORS: Array<[string, string]> = [
    ['amazon web services', 'aws'], ['amazon', 'aws'], ['aws', 'aws'],
    ['microsoft azure', 'azure'], ['azure', 'azure'], ['microsoft', 'azure'],
    ['google cloud platform', 'google'], ['google cloud', 'google'], ['gcp', 'google'], ['google', 'google'],
];

/**
 * 会社によらない言葉の別名（英語・日本語 — 芯の形で書く。どの集のアイコンにも効く: アイコンの名前の芯・名前の後ろの略語がこのどれかなら、同じ並びの
 * ほかの言葉でも当たる）。'cloud'・'account' は AWS の "AWS Cloud"・"AWS Account"（会社の名前を除いた芯）の日本語
 */
const GROUP_ICON_CONCEPTS: string[][] = [
    ['vpc', 'virtual private cloud'],
    ['virtual network', 'vnet', '仮想ネットワーク'],
    ['subnet', 'サブネット'],
    ['private subnet', 'プライベートサブネット', 'プライベート サブネット'],
    ['public subnet', 'パブリックサブネット', 'パブリック サブネット'],
    ['region', 'リージョン'],
    ['resource group', 'リソースグループ', 'リソース グループ'],
    ['subscription', 'サブスクリプション'],
    ['management group', '管理グループ'],
    ['network security group', 'nsg', 'ネットワークセキュリティグループ', 'ネットワーク セキュリティ グループ'],
    ['corporate data center', 'data center', 'on premises', 'オンプレミス', 'データセンター'],
    ['auto scaling group', 'auto scaling', 'オートスケーリンググループ'],
    ['cloud', 'クラウド'],
    ['account', 'アカウント'],
];

/** 当たったアイコンが 2 つ以上のとき先にする分類（AWS の Architecture Group Icons — グループ（フレーム）の角のアイコン） */
const GROUP_ICON_CATEGORY_RE = /group/i;

/** 別名の後ろに付けてよい短い印（芯の形 — a・1・1a・az a（az-a）など英数と区切りの 6 文字まで） */
const GROUP_ICON_TAG_RE = /^[a-z0-9]+(?: [a-z0-9]+)*$/;
const GROUP_ICON_TAG_MAX = 6;
/** 別名の後ろに付けてよい IPv4 のアドレスの範囲（"vpc 10.0.0.0/16"・"public subnet 10.0.1.0/24" — 構成図のグループの名前によくある形） */
const GROUP_ICON_CIDR_RE = /^\d{1,3}(?:\.\d{1,3}){3}(?:\/\d{1,2})?$/;
/** 頭の会社の名前を除いた残りの下限（字 — これより短ければ除かない: Azure の "Azure A" を "a" にしない — "A"・"Subnet A" に当てない） */
const GROUP_ICON_MIN_PART = 3;

/** 英語の語の単数（"groups" = "group"・"policies" = "policy"・"addresses" = "address"。4 字より短い語・ss / us / is で終わる語・日本語はそのまま） */
function singularWord(w: string): string {
    if (!/^[a-z][a-z0-9]*$/.test(w) || w.length < 4 || !w.endsWith('s') || /(?:ss|us|is)$/.test(w)) { return w; }
    if (/ies$/.test(w) && w.length > 4) { return w.slice(0, -3) + 'y'; }
    if (/(?:sses|xes|zes|ches|shes)$/.test(w)) { return w.slice(0, -2); }
    return w.slice(0, -1);
}

/** 比べる形の 1 段目: NFKC（全角の英数字・括弧・空白を半角に）→（dropParens なら（…）・(...) の中を除く — 入れ子は内から）→ 小文字 → 英数字とほかの文字（日本語）の境目に空白（"本番VPC" = "本番 vpc"）→ 空白・- _（ダッシュも）を 1 つの空白に */
function foldGroupText(text: string, dropParens: boolean): string {
    let t = String(text || '').normalize('NFKC');
    for (let i = 0; dropParens && i < 8; i++) {
        const u = t.replace(/\([^()]*\)/g, ' ');
        if (u === t) { break; }
        t = u;
    }
    t = t.toLowerCase();
    t = t.replace(/([a-z0-9])(?=[^\x00-\x7f])/g, '$1 ').replace(/([^\x00-\x7f])(?=[a-z0-9])/g, '$1 ');
    return t.replace(/[\s\-_\u2010-\u2015]+/g, ' ').trim();
}

/** 頭の会社の名前を除いた芯（語は単数に）と、その会社（無ければ null）。名前が会社の名前だけ（"google cloud"・"aws"）なら除かない */
function groupCoreOf(folded: string): { core: string; vendor: string | null } {
    let core = folded, vendor: string | null = null;
    for (const [p, v] of GROUP_ICON_VENDORS) {
        if (folded === p) { vendor = v; break; }
        if (folded.startsWith(p + ' ')) {
            vendor = v;
            if (folded.length - p.length - 1 >= GROUP_ICON_MIN_PART) { core = folded.slice(p.length + 1); }
            break;
        }
    }
    return { core: core.split(' ').map(singularWord).join(' '), vendor };
}

/**
 * グループの名前の「芯」（比べる形 — 純粋な関数）: NFKC → （…）・(...) の中を除く → 小文字 → 英数字と日本語の境目に空白 → 空白・- _ を 1 つの空白に →
 * 頭の会社の名前を除く（"AWS Cloud" = "cloud"。名前が会社の名前だけならそのまま）→ 英語の語は単数（"Resource Groups" = "resource group"）
 */
export function groupIconCore(text: string): string {
    return groupCoreOf(foldGroupText(text, true)).core;
}

/** 会社によらない言葉の別名の引き当て（芯の形 → その並び） */
const GROUP_CONCEPT_OF: Map<string, string[]> = (() => {
    const m = new Map<string, string[]>();
    for (const list of GROUP_ICON_CONCEPTS) {
        const forms = list.map((x) => groupCoreOf(foldGroupText(x, false)).core);
        for (const f of forms) { m.set(f, forms); }
    }
    return m;
})();

/**
 * 名前の後ろの略語（"Virtual private cloud VPC" → vpc・"Web Application Firewall Policies(WAF)" → waf — 2〜6 字の大文字・数字）が、前の語の頭文字
 * （の初め）と同じなら、略語と前の語を別名に（"Spot VMSS" の VMSS は Spot の頭文字でないので別名にしない）。元の名前の大文字で見る
 */
function acronymAliases(name: string): string[] {
    const raw = String(name || '').normalize('NFKC').trim();
    const m = /^(.*\S)\s*\(([A-Z][A-Z0-9]{1,5})\)$/.exec(raw) || /^(.*\S)[\s_-]+([A-Z][A-Z0-9]{1,5})$/.exec(raw);
    if (!m) { return []; }
    const words = groupCoreOf(foldGroupText(m[1], true)).core.split(' ').filter(Boolean);
    const initials = words.map((w) => w[0]).join('');
    const abbr = m[2].toLowerCase();
    if (!words.length || !initials.startsWith(abbr)) { return []; }
    return [abbr, words.join(' ')];
}

/** この版の芯の形で、名前が「… Dark」（明るい地の図のための暗い版ではない方を使う — AWS の Architecture Group Icons） */
function isDarkIconName(name: string): boolean {
    return /(?:^| )dark$/.test(foldGroupText(name, false));
}

/**
 * 芯 core が name（アイコンの名前・別名の芯）に当たる強さ: 3 = 同じ・2 = 別名 + 空白 + 短い印・IPv4 の範囲（"private subnet a"・"vpc 1"・
 * "public subnet az a"・"リージョン a"（リージョンA）・"vpc 10.0.0.0/16"）・1 = 前の語 + 別名で終わる（英語は空白の後 — "本番 vpc"・"tokyo region"。
 * 日本語の別名は芯がその別名で終わる — "東京リージョン"）・0 = 当たらない（"vpc エンドポイント"・"vpc lattice" — 後ろにほかの語が続く）
 */
function groupNameLevel(core: string, name: string): number {
    if (!name || !core) { return 0; }
    if (core === name) { return 3; }
    const ascii = /^[\x00-\x7f]*$/.test(name);
    if (core.startsWith(name + ' ')) {
        const tag = core.slice(name.length + 1);
        if ((tag.length <= GROUP_ICON_TAG_MAX && GROUP_ICON_TAG_RE.test(tag)) || GROUP_ICON_CIDR_RE.test(tag)) { return 2; }
    }
    if (core.length > name.length && (ascii ? core.endsWith(' ' + name) : core.endsWith(name))) { return 1; }
    return 0;
}

/** matchGroupIcon の opts: usage = 図のノードのアイコンに使った集ごとの数（集の key → 数 — いちばん多い集のアイコンを先にする） */
export interface GroupIconMatchOptions { usage?: Record<string, number> }

/**
 * 一覧のアイコンの比べる形（芯・会社・別名 — 一覧ごとに 1 回だけ作る: 1 つの図のグループの数だけ同じ一覧を見る）。partials = 印・前の語の付いた
 * グループの名前に当ててよい名前（グループのアイコンの分類のアイコン・会社によらない言葉の別名・2 語からの名前 — 1 語のふつうの名前 "Cache"・
 * "Groups" は名前がぴったり同じときだけ: "Redis cache"・"Group A" に付けない）
 */
interface GroupIconForm { core: string; vendor: string | null; aliases: string[]; partials: string[]; skip: boolean }
const groupIconForms = new WeakMap<CanvasIconList, GroupIconForm[]>();

function groupIconFormsOf(list: CanvasIconList): GroupIconForm[] {
    const got = groupIconForms.get(list);
    if (got) { return got; }
    const libVendor = list.libraries.map((L) => groupCoreOf(foldGroupText(L.name || '', false)).vendor);
    const forms = list.icons.map((ic): GroupIconForm => {
        const own = groupCoreOf(foldGroupText(ic.name, false));
        if (!own.core || isDarkIconName(ic.name)) { return { core: '', vendor: null, aliases: [], partials: [], skip: true }; }
        const acr = acronymAliases(ic.name);
        const aliases = new Set<string>(acr);
        for (const f of [own.core, ...acr]) { for (const x of GROUP_CONCEPT_OF.get(f) || []) { aliases.add(x); } }
        aliases.delete(own.core);
        const groupCat = GROUP_ICON_CATEGORY_RE.test(ic.category);
        const partials = [own.core, ...aliases].filter((x) => groupCat || GROUP_CONCEPT_OF.has(x) || x.indexOf(' ') > 0);
        // 頭の会社の名前（アイコンの名前に無ければ集の名前 — AWS・Azure・Google Cloud）
        return { core: own.core, vendor: own.vendor || libVendor[ic.lib], aliases: Array.from(aliases), partials, skip: false };
    });
    groupIconForms.set(list, forms);
    return forms;
}

/**
 * グループの名前 label から、角のアイコン（アイコンフレーム）にするアイコンを 1 つ探す（純粋な関数 — 読むのは一覧だけ）。候補は置き場の全部の集の
 * アイコン（名前が「… Dark」のものは除く — 同じ名前の Dark でない方）。名前の芯（groupIconCore — 頭の会社の名前を除き、英語は単数）を、アイコンの
 * 名前の芯・名前の後ろの略語（acronymAliases）・会社によらない言葉の別名（GROUP_ICON_CONCEPTS）と比べる（groupNameLevel）。名前とアイコンの
 * 頭に違う会社の名前があれば当てない（集の名前 AWS・Azure・Google Cloud も会社とみなす — "Google Cloud" に AWS Cloud を付けない）。空なら null。
 * 印・前の語の付いた名前（1）に当てるのは partials（グループのアイコンの分類・会社によらない言葉・2 語からの名前）だけ。usage（ノードのアイコンに
 * 使った集）があれば、使っていない集のアイコンは名前・別名がぴったり同じとき（3・2）だけ当てる。
 * 当たったアイコンが 2 つ以上なら、(a) usage のいちばん多い集 (b) 分類が /group/i (c) 名前がぴったり同じ（3 — 別名 2・印や前の語つき 1 より先）
 * (d) 置き場の並びで先の集、の順で 1 つに。同じ集の同じ名前（分類違いの同じアイコン）は一覧の並びで先のもの。それでも違うアイコンが残れば
 * null（"region vpc" — 決められないほど同じなら付けない。AMBIGUOUS にしない）
 */
export function matchGroupIcon(list: CanvasIconList, label: string, opts?: GroupIconMatchOptions): CanvasIconHit | null {
    const want = groupCoreOf(foldGroupText(label, true));
    if (!want.core) { return null; }
    const usage = opts && opts.usage ? opts.usage : {};
    // ノードのアイコンに使った集があれば、使っていない集のアイコンは名前・別名がぴったり同じときだけ（印・前の語の付いた名前でほかの会社の
    // アイコンを付けない — AWS の図の "Group A" に Azure の Groups を付けない）
    const used = Object.keys(usage).some((k) => Number(usage[k]) > 0);
    const forms = groupIconFormsOf(list);
    type Found = { icon: CanvasIcon; key: string; score: number[] };
    const found: Found[] = [];
    list.icons.forEach((ic, i) => {
        const f = forms[i];
        // 頭の会社の名前が違えば当てない（"Azure Cloud" に AWS の "AWS Cloud" を付けない）
        if (f.skip || (want.vendor && f.vendor && want.vendor !== f.vendor)) { return; }
        let level = groupNameLevel(want.core, f.core) === 3 ? 3 : 0;
        if (!level && f.aliases.some((a) => groupNameLevel(want.core, a) === 3)) { level = 2; }
        const L = list.libraries[ic.lib];
        if (!level && (!used || Number(usage[L.key]) > 0) && f.partials.some((a) => groupNameLevel(want.core, a))) { level = 1; }
        if (!level) { return; }
        found.push({ icon: ic, key: f.core, score: [Number(usage[L.key]) || 0, GROUP_ICON_CATEGORY_RE.test(ic.category) ? 1 : 0, level, -ic.lib] });
    });
    if (!found.length) { return null; }
    const cmp = (a: number[], b: number[]) => { for (let i = 0; i < a.length; i++) { if (a[i] !== b[i]) { return b[i] - a[i]; } } return 0; };
    const best = found.reduce((m, f) => (cmp(f.score, m.score) < 0 ? f : m));
    const top = found.filter((f) => cmp(f.score, best.score) === 0);
    if (top.some((f) => f.key !== top[0].key)) { return null; }
    const ic = top[0].icon;
    const L = list.libraries[ic.lib];
    return { library: L.key, libraryName: L.name, path: ic.path, name: ic.name, category: ic.category, ext: ic.ext };
}

// ── 引き当てる・見本・置く（D2 / D4 / D5）──

/** 集のフォルダからの相対パスとして読める形か（/ 区切り・空の段・`.`・`..`・絶対パス・\・制御文字は不可 — webview から来た値） */
function isSafeIconPath(p: unknown): p is string {
    if (typeof p !== 'string' || !p || p.length > 4096 || /[\x00-\x1f\x7f\\]/.test(p) || p.startsWith('/')) { return false; }
    return p.split('/').every((seg) => seg !== '' && seg !== '.' && seg !== '..');
}

function isInsideDir(root: string, abs: string): boolean {
    const rel = path.relative(root, abs);
    return !!rel && !rel.startsWith('..') && !path.isAbsolute(rel);
}

interface ListedIcon { index: number; key: string; scan: IconLibraryScan; entry: IconEntry; abs: string }

/**
 * webview から来た { library, path } を、今の設定の集（refs）の拾った一覧（覚えた一覧 — 変わっていれば拾い直す: scanIconLibrary）にある
 * アイコンに引き当てる。設定に無い集・一覧に無いパス・形の違う値は null（集の外・拾わなかったファイルを読まない）。memo = 同じ呼び出しの中で
 * 集を 1 回だけ確かめる
 */
async function findListedIcon(refs: IconLibraryRef[], library: unknown, p: unknown, memo?: Map<string, IconLibraryScan | null>): Promise<ListedIcon | null> {
    if (typeof library !== 'string' || !library || !isSafeIconPath(p)) { return null; }
    const index = refs.findIndex((r) => !!r.key && sameKey(r.key, library));
    if (index < 0) { return null; }
    const key = refs[index].key;
    let scan = memo ? memo.get(key) : undefined;
    if (scan === undefined) {
        const s = await scanIconLibrary(key);
        scan = s.status === 'ok' ? s.scan : null;
        if (memo) { memo.set(key, scan); }
    }
    const entry = scan ? scan.byPath.get(p) : undefined;
    return scan && entry ? { index, key, scan, entry, abs: absOf(scan.root, p) } : null;
}

type IconFileRead = { buffer: Buffer } | { error: 'not-found' | 'too-large' | 'read-failed'; detail?: string };

/**
 * 引き当てたアイコンの中身を読む（非同期・集を読む fs の上限つき — iconFs）: 集の中の普通のファイル（symlink でない・実体が集の中 — 拾った
 * 後に差し替えられたものも）で maxBytes 以下のものだけ。開くのは O_NOFOLLOW（確かめた後に symlink へ差し替えられても開かない）・開いた
 * ものも普通のファイルで maxBytes 以下か確かめ直す。無い・集の外・symlink は not-found、大きすぎれば too-large、ほか（権限・待ち時間を
 * 超えた）は read-failed と理由
 */
async function readListedIconFile(icon: ListedIcon, maxBytes: number): Promise<IconFileRead> {
    const key = icon.key;
    let fh: fs.promises.FileHandle | null = null;
    try {
        const lst = await iconFs(key, () => ifs.lstat(icon.abs));
        if (!lst.isFile()) { return { error: 'not-found' }; }
        const real = await iconFs(key, () => ifs.realpath(icon.abs));
        if (!isInsideDir(icon.scan.root, real)) { return { error: 'not-found' }; }
        if (lst.size > maxBytes) { return { error: 'too-large' }; }
        const flags = fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0) | (fs.constants.O_NONBLOCK || 0);
        fh = await iconFs(key, () => ifs.open(icon.abs, flags), (late) => { late.close().catch(() => undefined); });
        const h = fh;
        const st = await iconFs(key, () => h.stat());
        if (!st.isFile()) { return { error: 'not-found' }; }
        if (st.size > maxBytes) { return { error: 'too-large' }; }
        const buf = await iconFs(key, () => h.readFile());
        return buf.length <= maxBytes ? { buffer: buf } : { error: 'too-large' };
    } catch (e) {
        const code = e && typeof e === 'object' ? (e as NodeJS.ErrnoException).code : undefined;
        if (!isTimeout(e) && (code === 'ENOENT' || code === 'ENOTDIR' || code === 'ELOOP' || code === 'EISDIR')) { return { error: 'not-found' }; }
        return { error: 'read-failed', detail: e instanceof Error ? e.message : String(e) };
    } finally {
        if (fh) { fh.close().catch(() => undefined); }
    }
}

/**
 * D4: 一覧の見本の画像（items = webview が描く見本の { library, path } — ICON_THUMBS_MAX_ITEMS まで）。今の設定の集の拾った一覧にあるもの
 * だけを読み（ICON_THUMB_MAX_BYTES まで・中身が拡張子と同じ形 — SVG / PNG）、data URL にする。読めない・大きすぎる・一覧に無いものは url ''
 * （webview は名前だけの見本）。返事の合計が ICON_THUMBS_MAX_TOTAL を超えるところからは読まずに deferred（webview が残りを頼み直す）。
 * 返す並びは items と同じ
 */
export async function readCanvasIconThumbs(raw: unknown, items: unknown, opts?: { homeDir?: string }): Promise<CanvasIconThumb[]> {
    const refs = resolveIconLibrarySetting(raw, opts?.homeDir);
    const memo = new Map<string, IconLibraryScan | null>();
    const list = Array.isArray(items) ? items.slice(0, ICON_THUMBS_MAX_ITEMS) : [];
    const out: CanvasIconThumb[] = [];
    let total = 0;
    for (const it of list) {
        const o = it && typeof it === 'object' ? it as { library?: unknown; path?: unknown } : {};
        const thumb: CanvasIconThumb = { library: typeof o.library === 'string' ? o.library : '', path: typeof o.path === 'string' ? o.path : '', url: '' };
        out.push(thumb);
        if (total >= ICON_THUMBS_MAX_TOTAL) { thumb.deferred = true; continue; }
        const icon = await findListedIcon(refs, o.library, o.path, memo);
        const r = icon ? await readListedIconFile(icon, ICON_THUMB_MAX_BYTES) : null;
        if (!icon || !r || !('buffer' in r) || imageKindOf(r.buffer) !== icon.entry.ext) { continue; }
        const url = `data:${icon.entry.ext === 'svg' ? 'image/svg+xml' : 'image/png'};base64,${r.buffer.toString('base64')}`;
        if (total + url.length > ICON_THUMBS_MAX_TOTAL) { total = ICON_THUMBS_MAX_TOTAL; thumb.deferred = true; continue; }
        total += url.length;
        thumb.url = url;
    }
    return out;
}

/**
 * D2: webview が選んだアイコン（req.library = 一覧の集の key・req.path = 一覧のアイコンの path）を target.imageDir（note の images/）へ写す。
 * 読むのは今の設定にある集の、覚えた（変わっていれば拾い直した）一覧にあるファイルだけ（findListedIcon）。集の中の普通のファイル（symlink で
 * ない・実体が集の中）で ICON_MAX_BYTES 以下のものを非同期に読み（readListedIconFile — O_NOFOLLOW・待ち時間の上限つき）、中身が拡張子と
 * 同じ形（SVG / PNG）のものだけ書く（正典 writeCanvasImageData — 画像の貼り付けと同じ書き方: 元の名前・同じ名前は空いた名前・lstat + 'wx'）。
 * D8: 書く前に、同じ名前（とその空いた名前 -1・-2 …）で中身がバイト単位で同じ写し（普通のファイルだけ — symlink・フォルダは数えない）を
 * target.imageDir から探し、あればその src を返す（書かない。同じアイコンを何度置いても写しは 1 つ — 複数の item が同じ src を指す）。
 * 返す label = 名前（D3）・icon = { library: 集のフォルダの名前（libraryFolderName）, path }。読めない・書けないときは理由（detail）も返す
 */
export async function placeCanvasIcon(
    raw: unknown,
    req: { library?: unknown; path?: unknown },
    target: { canvasPath: string; imageDir: string },
    opts?: { homeDir?: string },
): Promise<CanvasIconPlaceResult> {
    const d = await readCanvasIcon(raw, req, opts);
    if ('error' in d) { return d; }
    return writeCanvasIcon(d, target);
}

/** 引き当てて読んだアイコン（写す前の中身 — placeCanvasIcon の前半。読み方・引き当て方は placeCanvasIcon と同じ） */
export interface CanvasIconData { buffer: Buffer; ext: 'svg' | 'png'; fileName: string; label: string; icon: { library: string; path: string } }

/**
 * placeCanvasIcon の前半: アイコンを引き当てて中身を読む（書かない）。spec 20261215-2337-canvas-diagram D3 の node.icon — 並べる前に元の大きさを
 * 知り、並べ終わってから写す（並べている間に止められても images/ に写しを残さない — 2026-12-16 の見直し 15）
 */
export async function readCanvasIcon(raw: unknown, req: { library?: unknown; path?: unknown }, opts?: { homeDir?: string }): Promise<CanvasIconData | { error: CanvasIconPlaceError; detail?: string }> {
    const refs = resolveIconLibrarySetting(raw, opts?.homeDir);
    const icon = await findListedIcon(refs, req.library, req.path);
    if (!icon) { return { error: 'not-found' }; }
    const r = await readListedIconFile(icon, ICON_MAX_BYTES);
    if ('error' in r) { return r; }
    return { buffer: r.buffer, ext: icon.entry.ext, fileName: path.basename(icon.abs), label: icon.entry.name, icon: { library: libraryFolderName(icon.key), path: icon.entry.path } };
}

/** placeCanvasIcon の後半: 読んだアイコン（readCanvasIcon）を target.imageDir へ写す（同じ中身の写しがあれば使い回す — 正典 writeCanvasImageData） */
export async function writeCanvasIcon(d: CanvasIconData, target: { canvasPath: string; imageDir: string }): Promise<CanvasIconPlaceResult> {
    const w = await writeCanvasImageData(target.canvasPath, target.imageDir, d.buffer, { kinds: [d.ext], fileName: d.fileName, reuseSame: true });
    if ('error' in w) { return w; }
    return { src: w.src, label: d.label, icon: { library: d.icon.library, path: d.icon.path } };
}
