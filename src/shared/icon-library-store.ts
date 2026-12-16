/**
 * icon-library-store — アイコン集の置き場の正典（spec 20261216-0347-icon-library-manager D1 / D2 / D7 — ADR-0012・ADR-0022）
 *
 * PC に 1 つの置き場 `~/.fractal/icon-libraries.json`:
 *   { "version": 1, "libraries": [{ "id", "name", "path", "source"?: { "vendor", "version", "url", "importedAt" } }],
 *     "termsAccepted"?: { "<会社>": { "acceptedAt", "url" } } }   ← D8: 各社の利用規約への同意（画面で同意したときだけ書く）
 * VS Code（拡張機能）・デスクトップ版・AI（MCP）が同じものを読み書きする（vscode 非依存 — どれもこのファイルの関数だけを通る）。
 * 取り込んだアイコンは `~/.fractal/icons/<vendor>-<version>/`（icon-import.ts）。
 *
 * - 知らない欄（一番上・行・source の中）は残す（L-20261203-old-version-drops-unknown-kind）。形の分からない行もそのまま残す（使わない・並べ替えでは後ろへ）
 * - 書くときは書く直前に読み直して変え（ほかの窓・MCP の変更を潰さない）、tmp に書いて rename（途中で落ちても元は壊れない）。symlink の置き場は
 *   先の実体へ書く（dotfiles の symlink を普通のファイルに変えない）。読み取り専用のファイルは書かずに断る（mode を変えない）
 * - 無い = 空（missing）。壊れている（JSON でない・形が違う）・読めない（権限・大きすぎる・ファイルでない）= 書かない・移さない（status とわけを返す —
 *   画面はわけと場所を出し、直すか消すまで変えられない）。この版より新しい version = 読めれば使うが書かない（readOnly）
 * - 同じフォルダは 2 回足さない（path.resolve — Windows は大文字小文字を区別しない — か、実体（realpath）が同じもの）。名前も重ねない（大文字小文字・
 *   全角半角を区別しない — 足す・取り込む・移すは (2) を付け、名前を直すときに同じ名前なら断る）。集の数は ICON_LIBRARY_STORE_MAX_LIBRARIES まで
 * - D2: 置き場が無いとき 1 回だけ、前の設定 fractal.canvas.iconLibraries の行を移す（名前は今の決め方 — icon-library-names）。移す元は呼ぶ側の設定の値
 *   （VS Code・デスクトップ版の今の設定）と、VS Code の仲間（profile ごとの設定も）・Remote の Machine の設定・デスクトップ版の settings.json
 *   （icon-library-legacy-settings — 拡張機能・デスクトップ版・MCP が同じ読み方。どのアプリで最初に開いても全部移る）。置き場が読めないときは移さない。
 *   作るのは「無いときだけ」（link — ほかの窓・MCP が同時に移しても 1 回）
 * - 書いたら onIconLibrariesChanged の聞き手に知らせる（開いているキャンバスのアイコンの一覧・アイコン集の画面を出し直す — ほかのプロセスの変更は
 *   拡張機能がファイルを見張って同じ notifyIconLibrariesChanged を呼ぶ）
 */
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { cleanIconLibraryName, iconLibraryNameKey, iconLibraryNameOf, uniqueIconLibraryName } from './icon-library-names';
import { readLegacyIconLibrarySettings, type LegacySettingsSource } from './icon-library-legacy-settings';

export const ICON_LIBRARY_STORE_VERSION = 1;
export const ICON_LIBRARY_STORE_FILE = 'icon-libraries.json';
/** 置き場のファイルの大きさの上限（50 の集で数 KB — 壊れた巨大なファイルで止まらない） */
export const ICON_LIBRARY_STORE_MAX_BYTES = 1024 * 1024;
/** 置き場に足せる集の数（canvas-icon-libraries の ICON_MAX_LIBRARIES と同じ — それより多い集は一覧に出ない） */
export const ICON_LIBRARY_STORE_MAX_LIBRARIES = 50;
/** パスの長さの上限 */
const MAX_PATH = 4096;
const MAX_ID = 64;

/** 取り込んだ集の出どころ（D1 — 版を覚えて、次の取り込みで新しいかを比べる） */
export interface IconLibrarySource {
    /** aws / azure / google-cloud（各社から取り込んだ）・zip（zip から取り込んだ） */
    vendor: string;
    version: string;
    url: string;
    importedAt: string;
    [key: string]: unknown;
}

/** 置き場の 1 行（知らない欄はそのまま — 書き戻しで残る） */
export interface IconLibraryEntry {
    id: string;
    name: string;
    path: string;
    source?: IconLibrarySource;
    [key: string]: unknown;
}

export interface IconLibraryStoreDoc {
    version: number;
    libraries: unknown[];
    [key: string]: unknown;
}

/** ok = 読めた・missing = 無い（まだ空）・invalid = 壊れている（JSON でない・形が違う）・unreadable = 読めない（権限・大きすぎる・ファイルでない） */
export type IconLibraryStoreStatus = 'ok' | 'missing' | 'invalid' | 'unreadable';

/** 壊れている・読めないわけ（画面・AI が文にする） */
export type IconLibraryStoreProblem = 'not-json' | 'not-object' | 'no-version' | 'no-libraries' | 'too-large' | 'not-a-file' | 'read-failed';

export interface IconLibraryStoreRead {
    status: IconLibraryStoreStatus;
    /** 置き場のファイル（~/.fractal/icon-libraries.json） */
    file: string;
    /** 中身（ok / 新しい version のとき。無い・読めないときは空の doc） */
    doc: IconLibraryStoreDoc;
    /** 使える行（形の合うもの・同じ id・同じフォルダは最初のもの — doc の並び） */
    libraries: IconLibraryEntry[];
    /** この版より新しい version（読めた分は使うが書かない） */
    readOnly: boolean;
    problem?: IconLibraryStoreProblem;
    /** OS の文（読めないとき） */
    detail?: string;
    /** D2: いま前の設定から移した行の数（このとき作った） */
    migrated?: number;
    /** 移そうとして置き場を書けなかった（そのときは前の設定の行を、書かずにそのまま使う — libraries） */
    migrateError?: string;
    /**
     * D2: 置き場が無くて移そうとしたとき、読んだ settings.json ごとの様子（icon-library-legacy-settings — 読めない・誤りのある JSONC の行と列。
     * 中身は入れない）。AI・画面が「移す元が読めない」わけを出す
     */
    legacySources?: LegacySettingsSource[];
}

/** 置き場を読む・書く口の設定（試験は home を一時のフォルダにする — ユーザーの ~/.fractal に触らない） */
export interface IconLibraryStoreOptions {
    /** ホーム（既定 os.homedir() — 呼ぶたびに見る） */
    home?: string;
    /** D2: 呼ぶ側の今の設定 fractal.canvas.iconLibraries の値（VS Code・デスクトップ版の設定の API — 置き場が無いときだけ読む） */
    legacy?: () => unknown;
    /** D2: VS Code の仲間・デスクトップ版の settings.json も移す元にする（既定 true） */
    legacyFiles?: boolean;
    /** legacyFiles の環境変数（APPDATA・XDG_CONFIG_HOME・FRACTAL_USER_DATA — 試験用。既定 process.env） */
    env?: NodeJS.ProcessEnv;
}

export type IconLibraryStoreError =
    | 'store-invalid' | 'store-unreadable' | 'store-read-only' | 'write-failed'
    | 'not-found' | 'ambiguous' | 'not-absolute' | 'missing' | 'not-folder' | 'duplicate' | 'too-many' | 'duplicate-name';

export interface IconLibraryStoreFailure {
    ok: false;
    error: IconLibraryStoreError;
    detail?: string;
    /** duplicate = もう入っている集・duplicate-name = その名前の集 */
    existing?: IconLibraryEntry;
    /** ambiguous = 当たった集 */
    candidates?: IconLibraryEntry[];
}

// ── 場所 ──

function homeOf(o?: { home?: string }): string {
    return (o && o.home) || os.homedir();
}

export function iconLibraryStoreDir(home: string = os.homedir()): string {
    return path.join(home, '.fractal');
}

export function iconLibraryStoreFile(home: string = os.homedir()): string {
    return path.join(iconLibraryStoreDir(home), ICON_LIBRARY_STORE_FILE);
}

/** 取り込んだアイコンの置き場（~/.fractal/icons — この下の <vendor>-<version>/ が 1 つの集） */
export function importedIconsRoot(home: string = os.homedir()): string {
    return path.join(iconLibraryStoreDir(home), 'icons');
}

/** ~ / ~/… をホームへ（ほかはそのまま） */
export function expandHome(p: string, home: string = os.homedir()): string {
    if (p === '~') { return home; }
    if (/^~[\\/]/.test(p)) { return path.join(home, p.slice(2)); }
    return p;
}

function sameKey(a: string, b: string): boolean {
    return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
}

function realOrNull(p: string): string | null {
    try { return fs.realpathSync(p); } catch { return null; }
}

/** 2 つのフォルダが同じか（path.resolve が同じ・実体が同じ） */
function sameFolder(a: string, b: string, home: string): boolean {
    const ea = expandHome(a, home), eb = expandHome(b, home);
    if (!path.isAbsolute(ea) || !path.isAbsolute(eb)) { return a === b; }
    if (sameKey(path.resolve(ea), path.resolve(eb))) { return true; }
    const ra = realOrNull(ea), rb = realOrNull(eb);
    return !!ra && !!rb && sameKey(ra, rb);
}

// ── 知らせ ──

const listeners = new Set<() => void>();
/** このプロセスが最後に書いた時刻（ファイルの見張りが同じ書き込みをもう一度知らせない） */
let lastLocalWrite = 0;
const LOCAL_ECHO_MS = 1000;

/** 置き場が変わった（このプロセスが書いた・拡張機能が外の変更を見た）ときに呼ぶ聞き手を足す */
export function onIconLibrariesChanged(listener: () => void): { dispose(): void } {
    listeners.add(listener);
    return { dispose: () => { listeners.delete(listener); } };
}

/**
 * 聞き手に知らせる（書いた後 — from 'local'。拡張機能のファイルの見張りは from 'file': このプロセスが書いた直後のはね返りは知らせない）
 */
export function notifyIconLibrariesChanged(from: 'local' | 'file' = 'local'): void {
    if (from === 'local') { lastLocalWrite = Date.now(); } else if (Date.now() - lastLocalWrite < LOCAL_ECHO_MS) { return; }
    for (const l of Array.from(listeners)) {
        try { l(); } catch (e) { console.warn('[Fractal] icon library listener failed:', e); }
    }
}

// ── 読む ──

function emptyDoc(): IconLibraryStoreDoc {
    return { version: ICON_LIBRARY_STORE_VERSION, libraries: [] };
}

/** 行の形を確かめる（合わなければ null — 行は doc に残す。使わない） */
function asEntry(raw: unknown): IconLibraryEntry | null {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) { return null; }
    const o = raw as Record<string, unknown>;
    if (typeof o.id !== 'string' || !o.id || o.id.length > MAX_ID) { return null; }
    if (typeof o.path !== 'string' || !o.path || o.path.length > MAX_PATH || /[\u0000]/.test(o.path)) { return null; }
    if (o.name !== undefined && typeof o.name !== 'string') { return null; }
    return o as IconLibraryEntry;
}

/** 出どころ（形の合うものだけ — 知らない欄は残る） */
export function sourceOf(e: IconLibraryEntry): IconLibrarySource | null {
    const s = e.source;
    if (!s || typeof s !== 'object' || Array.isArray(s) || typeof (s as IconLibrarySource).vendor !== 'string') { return null; }
    return s as IconLibrarySource;
}

/** 使える行（同じ id・同じフォルダは最初のもの）。名前が無い行は今の決め方の名前で見せる（書くまで変えない） */
function usableOf(doc: IconLibraryStoreDoc, home: string): IconLibraryEntry[] {
    const out: IconLibraryEntry[] = [];
    const ids = new Set<string>();
    for (const raw of doc.libraries) {
        const e = asEntry(raw);
        if (!e || ids.has(e.id)) { continue; }
        if (out.some((x) => sameKey(path.resolve(expandHome(x.path, home)), path.resolve(expandHome(e.path, home))))) { continue; }
        ids.add(e.id);
        out.push(e);
    }
    return out;
}

/** 行の画面の名前（名前が空なら今の決め方 — フォルダの名前から） */
export function iconLibraryDisplayName(e: IconLibraryEntry): string {
    return cleanIconLibraryName(e.name) || iconLibraryNameOf(e.path);
}

/** 置き場を読む（書かない・移さない）。無い = missing（空）・壊れている = invalid・読めない = unreadable（わけ付き） */
export function readIconLibraryStore(home: string = os.homedir()): IconLibraryStoreRead {
    const file = iconLibraryStoreFile(home);
    const fail = (status: 'invalid' | 'unreadable' | 'missing', problem?: IconLibraryStoreProblem, detail?: string): IconLibraryStoreRead =>
        ({ status, file, doc: emptyDoc(), libraries: [], readOnly: false, ...(problem ? { problem } : {}), ...(detail ? { detail } : {}) });
    let text: string;
    try {
        const st = fs.statSync(file);
        if (!st.isFile()) { return fail('unreadable', 'not-a-file'); }
        if (st.size > ICON_LIBRARY_STORE_MAX_BYTES) { return fail('unreadable', 'too-large'); }
        text = fs.readFileSync(file, 'utf8');
    } catch (e) {
        const code = (e as NodeJS.ErrnoException)?.code;
        if (code === 'ENOENT') { return fail('missing'); }
        return fail('unreadable', 'read-failed', e instanceof Error ? e.message : String(e));
    }
    let raw: unknown;
    try { raw = JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text); } catch (e) { return fail('invalid', 'not-json', e instanceof Error ? e.message : String(e)); }
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) { return fail('invalid', 'not-object'); }
    const o = raw as Record<string, unknown>;
    if (typeof o.version !== 'number' || !Number.isInteger(o.version) || o.version < 1) { return fail('invalid', 'no-version'); }
    if (!Array.isArray(o.libraries)) { return fail('invalid', 'no-libraries'); }
    const doc = o as IconLibraryStoreDoc;
    return { status: 'ok', file, doc, libraries: usableOf(doc, home), readOnly: o.version > ICON_LIBRARY_STORE_VERSION };
}

// ── 書く ──

/** 読み取り専用の置き場（mode に書き込みが無い・Windows の読み取り専用 — 使う人が守っている）。書かずに断る */
export class IconLibraryStoreReadOnlyError extends Error {
    readonly code = 'EROFS_FRACTAL_ICONS';
    constructor(public readonly file: string) {
        super(`${path.basename(file)} is read-only.`);
    }
}

function serializeStore(doc: IconLibraryStoreDoc): string {
    const { version, libraries, ...rest } = doc;
    return JSON.stringify({ version, libraries, ...rest }, null, 2) + '\n';
}

function tmpPathFor(target: string): string {
    return path.join(path.dirname(target), `.${path.basename(target)}.${process.pid}.${Date.now()}.${crypto.randomBytes(3).toString('hex')}.tmp`);
}

/** 書く先（symlink なら先の実体 — 無ければ置き場のファイル） */
function writeTargetOf(file: string): string {
    try {
        if (fs.lstatSync(file).isSymbolicLink()) { return fs.realpathSync(file); }
    } catch { /* 無い・壊れた symlink — そのまま（rename で普通のファイルになる） */ }
    return file;
}

/** tmp に書いて rename（mode は元のまま・読み取り専用なら IconLibraryStoreReadOnlyError） */
function writeStoreAtomic(file: string, doc: IconLibraryStoreDoc): void {
    const target = writeTargetOf(file);
    let mode: number | undefined;
    try { mode = fs.statSync(target).mode & 0o7777; } catch { mode = undefined; }
    if (mode !== undefined) {
        let writable = true;
        try { fs.accessSync(target, fs.constants.W_OK); } catch { writable = false; }
        if (!writable || (process.platform !== 'win32' && (mode & 0o222) === 0)) { throw new IconLibraryStoreReadOnlyError(file); }
    }
    fs.mkdirSync(path.dirname(target), { recursive: true });
    const tmp = tmpPathFor(target);
    fs.writeFileSync(tmp, serializeStore(doc), { encoding: 'utf8', flag: 'wx' });
    try {
        if (mode !== undefined) { fs.chmodSync(tmp, mode); }
        fs.renameSync(tmp, target);
    } catch (e) {
        try { fs.unlinkSync(tmp); } catch { /* 片付けだけ */ }
        throw e;
    }
}

/** 無いときだけ作る（D2 — ほかの窓・MCP が先に作っていれば false）。link が使えない所（一部のネットワークのドライブ）は 'wx' で書く */
function createStoreExclusive(file: string, doc: IconLibraryStoreDoc): boolean {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = tmpPathFor(file);
    const text = serializeStore(doc);
    fs.writeFileSync(tmp, text, { encoding: 'utf8', flag: 'wx' });
    try {
        fs.linkSync(tmp, file);
        return true;
    } catch (e) {
        const code = (e as NodeJS.ErrnoException)?.code;
        if (code === 'EEXIST') { return false; }
        try {
            fs.writeFileSync(file, text, { encoding: 'utf8', flag: 'wx' });
            return true;
        } catch (e2) {
            if ((e2 as NodeJS.ErrnoException)?.code === 'EEXIST') { return false; }
            throw e2;
        }
    } finally {
        try { fs.unlinkSync(tmp); } catch { /* 片付けだけ */ }
    }
}

function newLibraryId(doc: IconLibraryStoreDoc): string {
    const taken = new Set(doc.libraries.map((x) => (x && typeof x === 'object' ? (x as Record<string, unknown>).id : undefined)));
    for (;;) {
        const id = 'lib-' + crypto.randomBytes(4).toString('hex');
        if (!taken.has(id)) { return id; }
    }
}

// ── 移す（D2）──

/** 前の設定の値（文字の並び・1 つの文字）を { configured, key } に（~ を展開・同じフォルダは 1 回・絶対パスでないものは key ''） */
function legacyRefs(values: unknown[], home: string): Array<{ configured: string; key: string }> {
    const out: Array<{ configured: string; key: string }> = [];
    for (const v of values) {
        if (typeof v !== 'string') { continue; }
        const configured = v.trim();
        if (!configured || configured.length > MAX_PATH) { continue; }
        const p = expandHome(configured, home);
        if (!path.isAbsolute(p)) {
            if (!out.some((r) => !r.key && r.configured === configured)) { out.push({ configured, key: '' }); }
            continue;
        }
        const key = path.resolve(p);
        if (out.some((r) => r.key && sameKey(r.key, key))) { continue; }
        out.push({ configured, key });
    }
    return out;
}

/**
 * 置き場を読む（D2: 無ければ、前の設定の行を 1 回だけ移して作る）。移す元 = opts.legacy（呼ぶ側の今の設定）+ VS Code の仲間・デスクトップ版の
 * settings.json（opts.legacyFiles が false でなければ）。名前は今の決め方（AWS・Azure の公式はその名前・ほかはフォルダの名前 — 同じ名前は (2)）。
 * 移す行が無ければ何も作らない（missing のまま）。壊れている・読めない置き場には何もしない（移さない）。
 */
export function loadIconLibraries(opts: IconLibraryStoreOptions = {}): IconLibraryStoreRead {
    const home = homeOf(opts);
    const r = readIconLibraryStore(home);
    if (r.status !== 'missing') { return r; }
    const values: unknown[] = [];
    try {
        const own = opts.legacy ? opts.legacy() : undefined;
        if (Array.isArray(own)) { values.push(...own); } else if (typeof own === 'string') { values.push(own); }
    } catch { /* 設定が読めない — 移す元にしない */ }
    let legacySources: LegacySettingsSource[] | undefined;
    if (opts.legacyFiles !== false) {
        try {
            const s = readLegacyIconLibrarySettings(home, opts.env || process.env);
            values.push(...s.raw);
            legacySources = s.sources;
        } catch { /* 読めない — 移す元にしない */ }
    }
    const withSources = <T extends IconLibraryStoreRead>(x: T): T => (legacySources ? { ...x, legacySources } : x);
    const refs = legacyRefs(values, home);
    if (!refs.length) { return withSources(r); }
    const doc = emptyDoc();
    const taken: string[] = [];
    for (const ref of refs) {
        const name = uniqueIconLibraryName(ref.key ? iconLibraryNameOf(ref.key) : ref.configured, taken);
        taken.push(name);
        doc.libraries.push({ id: newLibraryId(doc), name, path: ref.key || ref.configured });
    }
    try {
        if (!createStoreExclusive(r.file, doc)) { return readIconLibraryStore(home); }
    } catch (e) {
        // 書けない（~/.fractal が書けない・ディスクがいっぱい）: 前の設定の行を、書かずにそのまま使う（次に開いたときにまた移す）
        return withSources({ ...r, doc, libraries: usableOf(doc, home), migrateError: e instanceof Error ? e.message : String(e) });
    }
    notifyIconLibrariesChanged();
    return withSources({ ...readIconLibraryStore(home), migrated: doc.libraries.length });
}

// ── 変える（足す・名前・外す・並べ替え・取り込んだ集）──

type MutateResult<T> = ({ ok: true; store: IconLibraryStoreRead } & T) | IconLibraryStoreFailure;

/**
 * 書く直前に読み直して（無ければ移してから）変える。fn が失敗を返せば書かない。書いたら知らせる。返す store = 書いた後の置き場
 */
function mutateStore<T extends object>(opts: IconLibraryStoreOptions, fn: (doc: IconLibraryStoreDoc, libs: IconLibraryEntry[], home: string) => T | IconLibraryStoreFailure): MutateResult<T> {
    const home = homeOf(opts);
    const r = loadIconLibraries(opts);
    if (r.status === 'invalid') { return { ok: false, error: 'store-invalid', detail: r.detail || r.problem }; }
    if (r.status === 'unreadable') { return { ok: false, error: 'store-unreadable', detail: r.detail || r.problem }; }
    if (r.readOnly) { return { ok: false, error: 'store-read-only' }; }
    if (r.migrateError) { return { ok: false, error: 'write-failed', detail: r.migrateError }; }
    const doc: IconLibraryStoreDoc = r.status === 'missing' ? emptyDoc() : r.doc;
    const res = fn(doc, usableOf(doc, home), home);
    if ((res as IconLibraryStoreFailure).ok === false) { return res as IconLibraryStoreFailure; }
    try {
        writeStoreAtomic(r.file, doc);
    } catch (e) {
        if (e instanceof IconLibraryStoreReadOnlyError) { return { ok: false, error: 'store-read-only' }; }
        return { ok: false, error: 'write-failed', detail: e instanceof Error ? e.message : String(e) };
    }
    notifyIconLibrariesChanged();
    return { ok: true, store: readIconLibraryStore(home), ...(res as T) };
}

/** 集を指す値（id・名前（大文字小文字を問わない）・フォルダのパス）に当たる集 */
export function findIconLibrary(libs: IconLibraryEntry[], ref: unknown, home: string = os.homedir()): { entry: IconLibraryEntry } | IconLibraryStoreFailure {
    if (typeof ref !== 'string' || !ref.trim()) { return { ok: false, error: 'not-found' }; }
    const q = ref.trim();
    const byId = libs.find((e) => e.id === q);
    if (byId) { return { entry: byId }; }
    const key = iconLibraryNameKey(q);
    const byName = libs.filter((e) => iconLibraryNameKey(iconLibraryDisplayName(e)) === key);
    if (byName.length === 1) { return { entry: byName[0] }; }
    if (byName.length > 1) { return { ok: false, error: 'ambiguous', candidates: byName }; }
    const exp = expandHome(q, home);
    if (path.isAbsolute(exp)) {
        const byPath = libs.filter((e) => sameFolder(e.path, exp, home));
        if (byPath.length === 1) { return { entry: byPath[0] }; }
        if (byPath.length > 1) { return { ok: false, error: 'ambiguous', candidates: byPath }; }
    }
    return { ok: false, error: 'not-found' };
}

function nameTakenBy(libs: IconLibraryEntry[], name: string, except?: IconLibraryEntry): IconLibraryEntry | undefined {
    const key = iconLibraryNameKey(name);
    return libs.find((e) => e !== except && iconLibraryNameKey(iconLibraryDisplayName(e)) === key);
}

/**
 * D6 / D7: フォルダを集として足す（folder = 絶対パスか ~/…。あるフォルダだけ）。name を省く・空なら今の決め方（同じ名前があれば (2)）。
 * 同じフォルダ（パス・実体）はもう入っていれば duplicate（existing — 足さない）。名前を渡して重なれば duplicate-name
 */
export function addIconLibrary(folder: unknown, opts: IconLibraryStoreOptions & { name?: unknown } = {}): MutateResult<{ entry: IconLibraryEntry }> {
    const home = homeOf(opts);
    if (typeof folder !== 'string' || !folder.trim() || folder.length > MAX_PATH || /[\u0000]/.test(folder)) { return { ok: false, error: 'not-absolute' }; }
    const abs = expandHome(folder.trim(), home);
    if (!path.isAbsolute(abs)) { return { ok: false, error: 'not-absolute' }; }
    const resolved = path.resolve(abs);
    let st: fs.Stats;
    try { st = fs.statSync(resolved); } catch { return { ok: false, error: 'missing' }; }
    if (!st.isDirectory()) { return { ok: false, error: 'not-folder' }; }
    const wanted = cleanIconLibraryName(opts.name);
    return mutateStore(opts, (doc, libs, h) => {
        const dup = libs.find((e) => sameFolder(e.path, resolved, h));
        if (dup) { return { ok: false, error: 'duplicate', existing: dup }; }
        if (libs.length >= ICON_LIBRARY_STORE_MAX_LIBRARIES) { return { ok: false, error: 'too-many' }; }
        let name: string;
        if (wanted) {
            const clash = nameTakenBy(libs, wanted);
            if (clash) { return { ok: false, error: 'duplicate-name', existing: clash }; }
            name = wanted;
        } else {
            name = uniqueIconLibraryName(iconLibraryNameOf(resolved), libs.map(iconLibraryDisplayName));
        }
        const entry: IconLibraryEntry = { id: newLibraryId(doc), name, path: resolved };
        doc.libraries.push(entry);
        return { entry };
    });
}

/** D6 / D7: 名前を直す（空なら今の決め方の名前に戻す — ほかの集と重ならない形。ほかの集と同じ名前なら duplicate-name） */
export function renameIconLibrary(ref: unknown, name: unknown, opts: IconLibraryStoreOptions = {}): MutateResult<{ entry: IconLibraryEntry }> {
    return mutateStore(opts, (_doc, libs, home) => {
        const f = findIconLibrary(libs, ref, home);
        if (!('entry' in f)) { return f; }
        const entry = f.entry;
        const wanted = cleanIconLibraryName(name);
        if (wanted) {
            const clash = nameTakenBy(libs, wanted, entry);
            if (clash) { return { ok: false, error: 'duplicate-name', existing: clash }; }
            entry.name = wanted;
        } else {
            entry.name = uniqueIconLibraryName(iconLibraryNameOf(entry.path), libs.filter((e) => e !== entry).map(iconLibraryDisplayName));
        }
        return { entry };
    });
}

/** D6 / D7: 集を外す（置き場から行を消すだけ — フォルダ・取り込んだアイコンは消さない） */
export function removeIconLibrary(ref: unknown, opts: IconLibraryStoreOptions = {}): MutateResult<{ entry: IconLibraryEntry }> {
    return mutateStore(opts, (doc, libs, home) => {
        const f = findIconLibrary(libs, ref, home);
        if (!('entry' in f)) { return f; }
        doc.libraries = doc.libraries.filter((x) => x !== f.entry);
        return { entry: f.entry };
    });
}

/**
 * D6 / D7: 並べ替える（order = 集を指す値の並び — 渡した集をその順で先頭に、渡さなかった集は今の順で後ろに。形の分からない行は最後に残す）。
 * 当たらない値・同じ集を 2 回は断る
 */
export function reorderIconLibraries(order: unknown, opts: IconLibraryStoreOptions = {}): MutateResult<{ libraries: IconLibraryEntry[] }> {
    return mutateStore(opts, (doc, libs, home) => {
        const refs = Array.isArray(order) ? order : [];
        const picked: IconLibraryEntry[] = [];
        for (const ref of refs) {
            const f = findIconLibrary(libs, ref, home);
            if (!('entry' in f)) { return { ...f, detail: String(ref) }; }
            if (picked.includes(f.entry)) { return { ok: false, error: 'duplicate', existing: f.entry }; }
            picked.push(f.entry);
        }
        const rest = libs.filter((e) => !picked.includes(e));
        const unusable = doc.libraries.filter((x) => !libs.includes(x as IconLibraryEntry));
        doc.libraries = [...picked, ...rest, ...unusable];
        return { libraries: [...picked, ...rest] };
    });
}

/** 画面の ↑↓: 集を delta（-1 = 上・+1 = 下）だけ動かす（端より先へは動かさない） */
export function moveIconLibrary(ref: unknown, delta: number, opts: IconLibraryStoreOptions = {}): MutateResult<{ libraries: IconLibraryEntry[] }> {
    const home = homeOf(opts);
    const libs = loadIconLibraries(opts).libraries;
    const f = findIconLibrary(libs, ref, home);
    if (!('entry' in f)) { return f; }
    const i = libs.indexOf(f.entry);
    const j = Math.max(0, Math.min(libs.length - 1, i + (delta < 0 ? -1 : 1)));
    const ids = libs.map((e) => e.id);
    ids.splice(i, 1);
    ids.splice(j, 0, f.entry.id);
    return reorderIconLibraries(ids, opts);
}

/** 取り込んだ集（vendor の出どころを持つ集 — match で絞る）。無ければ null */
export function findImportedIconLibrary(libs: IconLibraryEntry[], vendor: string, match?: (s: IconLibrarySource) => boolean): IconLibraryEntry | null {
    return libs.find((e) => { const s = sourceOf(e); return !!s && s.vendor === vendor && (!match || match(s)); }) || null;
}

/**
 * 取り込んだ集を置き場に書く（icon-import.ts）: 同じ出どころ（vendor・match）の集があればそのフォルダと出どころを新しいものに（名前・並び・id・
 * 知らない欄はそのまま — previousPath = 前のフォルダ）。無ければ name（同じ名前があれば (2)）で足す
 */
export function upsertImportedIconLibrary(
    input: { vendor: string; version: string; url: string; path: string; name: string; importedAt: string; extra?: Record<string, unknown>; match?: (s: IconLibrarySource) => boolean },
    opts: IconLibraryStoreOptions = {},
): MutateResult<{ entry: IconLibraryEntry; created: boolean; previousPath?: string }> {
    return mutateStore(opts, (doc, libs) => {
        const found = findImportedIconLibrary(libs, input.vendor, input.match);
        const src: IconLibrarySource = { vendor: input.vendor, version: input.version, url: input.url, importedAt: input.importedAt, ...(input.extra || {}) };
        if (found) {
            const previousPath = found.path;
            const old = sourceOf(found);
            found.path = input.path;
            found.source = { ...(old || {}), ...src };
            return { entry: found, created: false, previousPath };
        }
        if (libs.length >= ICON_LIBRARY_STORE_MAX_LIBRARIES) { return { ok: false, error: 'too-many' }; }
        const entry: IconLibraryEntry = { id: newLibraryId(doc), name: uniqueIconLibraryName(input.name, libs.map(iconLibraryDisplayName)), path: input.path, source: src };
        doc.libraries.push(entry);
        return { entry, created: true };
    });
}

// ── 利用規約への同意（D8）──

/** D8: ある会社の利用規約への同意（置き場の一番上の termsAccepted の 1 つ — 知らない欄はそのまま） */
export interface IconVendorTermsAcceptance {
    /** 同意した時（ISO 8601） */
    acceptedAt: string;
    /** そのとき画面に添えた利用規約のページ（画面の言語） */
    url: string;
    [key: string]: unknown;
}

/** 会社の id の形（icon-vendors の id — aws / azure / google-cloud。知らない id でも形が合えば読む・書く） */
const VENDOR_ID_RE = /^[a-z0-9][a-z0-9-]{0,31}$/;

/**
 * D8: その会社の利用規約に同意しているか（置き場の "termsAccepted": { "<会社>": { "acceptedAt", "url" } } — acceptedAt が文字のものだけ）。
 * 置き場が無い・壊れている・読めないときは同意していない（null）
 */
export function iconVendorTermsAcceptance(store: { doc: IconLibraryStoreDoc }, vendor: string): IconVendorTermsAcceptance | null {
    const all = store && store.doc ? store.doc.termsAccepted : undefined;
    if (!all || typeof all !== 'object' || Array.isArray(all) || typeof vendor !== 'string' || !Object.prototype.hasOwnProperty.call(all, vendor)) { return null; }
    const a = (all as Record<string, unknown>)[vendor];
    if (!a || typeof a !== 'object' || Array.isArray(a)) { return null; }
    const at = (a as Record<string, unknown>).acceptedAt;
    return typeof at === 'string' && at ? a as IconVendorTermsAcceptance : null;
}

/**
 * D8: 利用規約に同意したことを会社ごとに置き場に覚える（次からは聞かない）。呼ぶのは画面で「利用規約に同意して取り込む」を押したときだけ —
 * AI（MCP）の道からは呼ばない（AI は同意を書かない）。同じ会社の前の同意は置き換え、ほかの会社の同意・termsAccepted の中と行の知らない欄は残す
 */
export function acceptIconVendorTerms(vendor: string, url: string, opts: IconLibraryStoreOptions & { now?: () => Date } = {}): MutateResult<{ acceptance: IconVendorTermsAcceptance }> {
    if (typeof vendor !== 'string' || !VENDOR_ID_RE.test(vendor)) { return { ok: false, error: 'not-found', detail: String(vendor) }; }
    return mutateStore(opts, (doc) => {
        const prev = doc.termsAccepted && typeof doc.termsAccepted === 'object' && !Array.isArray(doc.termsAccepted) ? doc.termsAccepted as Record<string, unknown> : {};
        const acceptance: IconVendorTermsAcceptance = { acceptedAt: (opts.now ? opts.now() : new Date()).toISOString(), url: typeof url === 'string' ? url.slice(0, MAX_PATH) : '' };
        doc.termsAccepted = { ...prev, [vendor]: acceptance };
        return { acceptance };
    });
}
