/**
 * sync-settings.ts — 全体（Fractal）の同期の設定（引数で受ける）と、ノートごとの自動同期の上書き（spec 20261214-1335-sync-global-defaults / ADR-0021）
 *
 * - D1: 同期先（どこと）はノートが持つ（outline.note の s3BucketPath / googleDriveFolder — note-sync-location.ts）。全体の同期先（S3 = その
 *   Fractal の S3 の置き場所の `<置き場所>/Fractal/<フォルダ名>` / Google Drive = `マイドライブ/Fractal/<フォルダ名>`）は、同期先をまだ持たない
 *   ノートの既定（最初に同期したときにノートへ書くのは provider）。実効の同期先 = ノートの同期先 → 全体が有効で同期先があれば全体の同期先 → 無し
 * - D2: 自動か手動かは PC が持つ: 全体の自動同期と、ノートごとの上書き（全体に従う / オン / オフ — この PC の保存場所 globalState だけ。
 *   outline.note に書かない）。実効の自動同期 = ノートの上書き → 全体が有効なら全体の自動同期 → オフ。秒数は全体で共通（fractal.s3AutoSyncDelay）
 * 2026-12-14 の改め（ユーザー確認）: 「全体」は Fractal（Fractal List の 1 つ — `<名前>.fractal`）。全体の設定（有効・同期先・自動同期）はその
 * .fractal の sync の欄（notes-registry の registrySyncOf / updateRegistrySync — この PC のファイル）。ノートの Fractal = 今 Notes に出している
 * Fractal に入っていればそれ・無ければ Fractal List の上から最初にそのノートを含む Fractal（NotesFolderProvider.fractalOfNote）。ここの関数は
 * 全体の設定を引数で受ける（どこから読むかは provider の差し替え口 — extension がノート → その Fractal の sync の読み方 fractalGlobalSync を渡す）。
 * 2026-12-15 の改め（ユーザー確認）: S3 の置き場所は Fractal ごとだけ（.fractal の sync.s3Location — `バケット` か `バケット/フォルダ`。共通の
 * 設定 fractal.s3Bucket は無い — 移さない）。同期先の無いノートの既定の S3 の同期先は `<その Fractal の s3Location>/Fractal/<フォルダ名>`・空なら
 * 無い（globalS3Setting — 決めるのはここだけ: Tools タブ・すべて同期・Fractal の同期先に合わせる・同じ名前の確かめ・S3 にあるノートを開く が
 * 同じ値を使う。どの Fractal にも入っていないノートは、Tools タブで S3 のパスを手で入れる）。
 * vscode 非依存。
 */
import * as path from 'path';
import { clampAutoSyncDelay } from './sync-auto';
import { syncLocationString, type NoteSyncLocation } from './note-sync-location';
import { defaultS3BucketPathFor, fractalS3Location, fractalS3Root, normalizeS3BucketSetting, usableNoteName } from './note-sync-layout';
import type { RegistrySync } from './shared/notes-registry';

// ────────────────────────────────────────────────
// spec 20261216-0102-mcp-remaining-parity D1・D4: Fractal の同期の設定の確かめ方・変え方（前は fractalSettingsPanel.ts — vscode を import する
// 画面の host の中。画面の Fractal の設定と MCP の fractal_notes が同じ関数を通る）
// ────────────────────────────────────────────────

/**
 * 入力欄の S3 の置き場所（2026-12-15 の改め — `バケット` か `バケット/フォルダ`・確かめは normalizeS3BucketSetting）。空 = 外す（valid — 置き場所が無い）。
 * location = .fractal に書く形（s3:// と前後の / を外したもの）・root = その Fractal/ の場所（s3://…/Fractal/ — 例に出す）
 */
export function s3LocationInput(raw: unknown): { empty: boolean; valid: boolean; location: string; root: string } {
    const text = typeof raw === 'string' ? raw : '';
    if (text.trim() === '') { return { empty: true, valid: true, location: '', root: '' }; }
    const location = normalizeS3BucketSetting(text);
    const root = location ? fractalS3Root(location) : null;
    return { empty: false, valid: !!location, location, root: root ? root.uri : '' };
}

/**
 * Fractal の設定の画面から来た変更（fractalSettingsSet の patch）を書ける形にする: 有効・自動同期は boolean・同期先は 's3' | 'gdrive'・
 * S3 の置き場所は s3LocationInput で確かめた形（使えない形は書かない — 欄ごと捨てる。空 = 外す）。知らない欄・形の違う値は捨てる。
 * 書くのは notes-registry の applyRegistrySyncPatch
 */
export function registrySyncPatchFrom(raw: unknown): Partial<RegistrySync> {
    const p = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, unknown> : {};
    const patch: Partial<RegistrySync> = {};
    if (typeof p.enabled === 'boolean') { patch.enabled = p.enabled; }
    if (typeof p.autoSync === 'boolean') { patch.autoSync = p.autoSync; }
    if (p.target === 's3' || p.target === 'gdrive') { patch.target = p.target; }
    if (typeof p.s3Location === 'string') {
        const r = s3LocationInput(p.s3Location);
        if (r.valid) { patch.s3Location = r.location; }
    }
    return patch;
}

/** 全体の同期先の種類 */
export type SyncTargetKind = 's3' | 'gdrive';

/** 全体の同期の設定（どこから読むかは呼ぶ側） */
export interface GlobalSyncSettings {
    /** 全体の同期を使う（使わなければ全体の同期先・全体の自動同期は使わない） */
    enabled: boolean;
    /** 全体の同期先（同期先をまだ持たないノートの既定 — null = 全体の同期先を持たない: 同期先の無いノートは同期しない） */
    target: SyncTargetKind | null;
    /** 全体の自動同期 */
    autoSync: boolean;
    /** 最後の変更から自動同期するまでの秒数（全体で共通 — 5〜3600） */
    delaySeconds: number;
    /** どの Fractal の設定か（画面に「Fractal "<名前>"」と出す — 無ければ Fractal に入っていない） */
    fractal?: { file: string; name: string };
    /**
     * その Fractal の S3 の置き場所（2026-12-15 の改め — .fractal の sync.s3Location そのまま。無い・空 = S3 の置き場所が無い）。
     * 使うのは globalS3Setting を通してだけ（有効・無効にかかわらず — その Fractal の場所）
     */
    s3Location?: string;
}

/**
 * 全体の S3 の置き場所（2026-12-15 の改め — ユーザーの決定: その Fractal の s3Location だけ。共通の設定 fractal.s3Bucket は無い）。空 = 置き場所が
 * 無い（S3 の既定の同期先は無い — 画面は Fractal の設定のその欄へ案内する）。形の確かめ・Fractal/ の付け方は note-sync-layout
 * （normalizeS3BucketSetting・defaultS3BucketPathFor・fractalS3Root）— 使えない形も「無い」と同じく使わない（わけを出す）
 */
export function globalS3Setting(global: Pick<GlobalSyncSettings, 's3Location'>): string {
    return typeof global.s3Location === 'string' ? global.s3Location.trim() : '';
}

/**
 * ノートの Fractal の同期の設定（2026-12-14 の改め）: fractal = そのノートの Fractal（.fractal のパス・表示名・sync の欄 — 無ければ Fractal に
 * 入っていない: 全体を使わない）。sync の欄が無ければ無効（同期先は S3 のつもり — 有効にしたときの既定）。秒数は fractal.s3AutoSyncDelay（共通）
 */
export function fractalGlobalSync(
    fractal: { file: string; name: string; sync: { enabled: boolean; target: SyncTargetKind; autoSync: boolean; s3Location?: string } | null } | null,
    get: (key: string) => unknown,
): GlobalSyncSettings {
    const delaySeconds = clampAutoSyncDelay(get('s3AutoSyncDelay'));
    if (!fractal) { return { enabled: false, target: null, autoSync: false, delaySeconds }; }
    const sync = fractal.sync;
    const s3Location = sync && typeof sync.s3Location === 'string' ? sync.s3Location.trim() : '';
    return {
        enabled: !!sync && sync.enabled === true,
        target: sync ? (sync.target === 'gdrive' ? 'gdrive' : 's3') : 's3',
        autoSync: !!sync && sync.autoSync === true,
        delaySeconds,
        fractal: { file: fractal.file, name: fractal.name },
        ...(s3Location ? { s3Location } : {}),
    };
}

/**
 * 差し替え口に読み方が渡されていないときの読み方（get は 'fractal.' の下のキー — extension は必ず fractalGlobalSync を渡す: これは単体の
 * 試験・ほかの組み込み向け）: 前の設定のまま — 全体の自動同期は fractal.s3AutoSync、全体の同期先は無し、秒数は fractal.s3AutoSyncDelay
 */
export function readInterimGlobalSync(get: (key: string) => unknown): GlobalSyncSettings {
    const auto = get('s3AutoSync') === true;
    return { enabled: auto, target: null, autoSync: auto, delaySeconds: clampAutoSyncDelay(get('s3AutoSyncDelay')) };
}

// ────────────────────────────────────────────────
// D2: ノートごとの自動同期の上書き（この PC だけ）
// ────────────────────────────────────────────────

/** ノートごとの自動同期の上書き（inherit = 全体に従う） */
export type AutoSyncOverride = 'inherit' | 'on' | 'off';

export function asAutoSyncOverride(v: unknown): AutoSyncOverride {
    return v === 'on' || v === 'off' ? v : 'inherit';
}

/** 実効の自動同期と、どこから来たか（note = このノートの上書き / global = 全体の自動同期 / off = 全体を使っていない） */
export interface EffectiveAutoSync {
    on: boolean;
    source: 'note' | 'global' | 'off';
}

/** 実効の自動同期（D2・AC-1）: ノートの上書き（あれば）→ 全体が有効なら全体の自動同期 → オフ */
export function effectiveAutoSync(override: AutoSyncOverride, global: Pick<GlobalSyncSettings, 'enabled' | 'autoSync'>): EffectiveAutoSync {
    if (override === 'on') { return { on: true, source: 'note' }; }
    if (override === 'off') { return { on: false, source: 'note' }; }
    if (global.enabled) { return { on: global.autoSync, source: 'global' }; }
    return { on: false, source: 'off' };
}

/** PC の保存場所（VS Code の ExtensionContext.globalState・デスクトップ版の shim の globalState — どちらも Memento） */
export interface MementoLike {
    get(key: string): unknown;
    update(key: string, value: unknown): PromiseLike<void> | void;
}

/**
 * globalState のキー。値は { <ノートのフォルダの正規化した絶対パス>: { v: 'on' | 'off', loc: そのノートの同期先の文字列 } }（全体に従うノートは
 * 載せない）。loc は書いたとき・登録が変わって見直したときのそのノートの同期先（S3 = バケットのパス・Drive = gdrive:<id> — 無ければ ''）で、
 * フォルダを動かした・名前を変えたノートを見つけるのに使う（reconcileAutoSyncOverrides — 2026-12-14 のレビュー）。前の形（'on' | 'off' だけ）も読む
 */
export const AUTO_SYNC_OVERRIDES_KEY = 'syncAutoOverrides';

/** 上書きの鍵（ノートのフォルダの正規化した絶対パス — 同期の基準の場所の印と同じ path.resolve） */
export function noteOverrideKey(notePath: string): string {
    return path.resolve(notePath);
}

/** globalState に置く 1 つのノートの上書き */
export interface StoredAutoSyncOverride {
    v: 'on' | 'off';
    loc: string;
}

function asStoredOverride(raw: unknown): StoredAutoSyncOverride | null {
    if (raw === 'on' || raw === 'off') { return { v: raw, loc: '' }; }
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) { return null; }
    const o = raw as Record<string, unknown>;
    if (o.v !== 'on' && o.v !== 'off') { return null; }
    return { v: o.v, loc: typeof o.loc === 'string' ? o.loc : '' };
}

function readOverrideMap(store: MementoLike): Record<string, StoredAutoSyncOverride> {
    let raw: unknown;
    try { raw = store.get(AUTO_SYNC_OVERRIDES_KEY); } catch { raw = undefined; }
    const out: Record<string, StoredAutoSyncOverride> = {};
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) { return out; }
    for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
        const e = asStoredOverride(v);
        if (e) { out[k] = e; }
    }
    return out;
}

async function writeOverrideMap(store: MementoLike, map: Record<string, StoredAutoSyncOverride>): Promise<void> {
    await store.update(AUTO_SYNC_OVERRIDES_KEY, Object.keys(map).length > 0 ? map : undefined);
}

/** その note の自動同期の上書き（この PC） */
export function readAutoSyncOverride(store: MementoLike, notePath: string): AutoSyncOverride {
    const e = readOverrideMap(store)[noteOverrideKey(notePath)];
    return e ? e.v : 'inherit';
}

/**
 * その note の自動同期の上書きを書く（inherit = 消す — 全体に従う）。location = そのノートの今の同期先の文字列（動かしたノートを見つける —
 * 無ければ ''）。ほかのノートの上書きはそのまま
 */
export async function writeAutoSyncOverride(store: MementoLike, notePath: string, value: AutoSyncOverride, location?: string | null): Promise<void> {
    const map = readOverrideMap(store);
    const key = noteOverrideKey(notePath);
    if (value === 'on' || value === 'off') { map[key] = { v: value, loc: location || (map[key] ? map[key].loc : '') }; } else { delete map[key]; }
    await writeOverrideMap(store, map);
}

/** reconcileAutoSyncOverrides に渡すもの（登録したノート・その読み方） */
export interface AutoSyncOverrideReconcileInput {
    /** 今の登録（すべての Fractal List の .fractal のノート — 片付けの前に globalState と .fractal のファイルから読み直したもの） */
    registered: readonly string[];
    /**
     * この窓で前に片付けたときの登録（null = この窓で初めて — 一覧から外したとは読まない）。前にあって今無いノートが「この窓で一覧から外すのを
     * 見たノート」（2 回目のレビュー: 一覧に入っていない — デスクトップ版の Open Note Folder… で開いた — ノート・ほかの窓の古い一覧で、黙って消した）
     */
    previous: readonly string[] | null;
    /** すべての .fractal を読めた（読めない一覧があれば何もしない — そこに入っているノートの上書きを消さない） */
    complete: boolean;
    /** 開いているノート（その鍵は消さない・移さない） */
    open: readonly string[];
    /** フォルダがある */
    exists(notePath: string): boolean;
    /** そのノートの同期先の文字列（無ければ null — outline.note を読むだけ） */
    locationOf(notePath: string): string | null;
}

/**
 * 登録から外したノート・動かしたノートの上書きを片付ける（2026-12-14 のレビュー: 鍵が残り続けた / 2 回目のレビュー: 消しすぎた）:
 *  - 登録してあるノート: 同期先が変わっていれば loc を今のものに
 *  - 開いているノート: 触らない
 *  - フォルダが無いノート（動かした・名前を変えた・消した）: 同じ同期先を持つ登録したノートのうち上書きの無いものが 1 つだけならそこへ移す
 *    （鍵を付け替える）・無ければ消す
 *  - この窓で一覧から外すのを見たノート（previous にあって今の登録に無い）: 消す
 *  - それ以外の一覧に入っていないノート（一覧に足さずに開いた・ほかの窓で足した一覧のノート）: 触らない
 * すべての一覧を読めないときは何もしない（registered: null — 呼ぶ側は previous を変えない）。返り値は消した鍵・付け替えた鍵・次の previous
 */
export async function reconcileAutoSyncOverrides(
    store: MementoLike,
    input: AutoSyncOverrideReconcileInput,
): Promise<{ removed: string[]; moved: Array<{ from: string; to: string }>; registered: string[] | null }> {
    const out = { removed: [] as string[], moved: [] as Array<{ from: string; to: string }>, registered: null as string[] | null };
    if (!input.complete) { return out; }
    const registered = Array.from(new Set(input.registered.map(noteOverrideKey)));
    out.registered = registered;
    const map = readOverrideMap(store);
    const keys = Object.keys(map);
    if (keys.length === 0) { return out; }
    const isRegistered = new Set(registered);
    const before = input.previous ? new Set(input.previous.map(noteOverrideKey)) : null;
    const isOpen = new Set(input.open.map(noteOverrideKey));
    let changed = false;
    const loc = (p: string): string => {
        try { return input.locationOf(p) || ''; } catch { return ''; }
    };
    for (const key of keys) {
        if (!isRegistered.has(key)) { continue; }
        const now = loc(key);
        if (now && now !== map[key].loc) { map[key] = { ...map[key], loc: now }; changed = true; }
    }
    for (const key of keys) {
        if (isRegistered.has(key) || isOpen.has(key)) { continue; }
        let exists = false;
        try { exists = input.exists(key); } catch { exists = false; }
        const removedHere = !!before && before.has(key);
        if (exists && !removedHere) { continue; }
        const entry = map[key];
        delete map[key];
        changed = true;
        if (!exists && entry.loc) {
            const candidates = registered.filter((p) => !map[p] && loc(p) === entry.loc);
            if (candidates.length === 1) {
                map[candidates[0]] = entry;
                out.moved.push({ from: key, to: candidates[0] });
                continue;
            }
        }
        out.removed.push(key);
    }
    if (changed) { await writeOverrideMap(store, map); }
    return out;
}

// ────────────────────────────────────────────────
// D7: 起動したときの背景の同期は、ウィンドウをまたいで 1 回（2026-12-14 のレビュー）
// ────────────────────────────────────────────────

/** globalState のキー（値は { window: 走らせているウィンドウの印, at: 始めた・続けた時刻 (epoch ms) } — 終えたら外す） */
export const STARTUP_SYNC_LEASE_KEY = 'syncStartupLease';
/**
 * ほかのウィンドウが起動したときの同期を走らせている（始めた・続けた）間は走らせない。終えたら印を外す（2 回目のレビュー: 前は終えた時刻を
 * 残し、5 分の間の起動し直し・Reload Window でも同期しなかった）。終えずに落ちたウィンドウの印だけが、この時間で切れる
 */
export const STARTUP_SYNC_LEASE_MS = 5 * 60_000;

interface StartupSyncLease {
    window: string;
    at: number;
}

function readStartupLease(store: MementoLike): StartupSyncLease | null {
    let raw: unknown;
    try { raw = store.get(STARTUP_SYNC_LEASE_KEY); } catch { raw = undefined; }
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) { return null; }
    const o = raw as Record<string, unknown>;
    return typeof o.window === 'string' && typeof o.at === 'number' && Number.isFinite(o.at) ? { window: o.window, at: o.at } : null;
}

/**
 * このウィンドウが起動したときの同期を始めてよいか、の印を取る（VS Code のウィンドウごとに拡張機能が動く — globalState はウィンドウで共通）。
 * ほかのウィンドウが STARTUP_SYNC_LEASE_MS の間に始めた・続けた（まだ終えていない）なら取らない（false）。時計が戻った（印が先の時刻）ときも
 * 同じ間だけ待つ
 */
export async function claimStartupSync(store: MementoLike, windowId: string, now: number, leaseMs: number = STARTUP_SYNC_LEASE_MS): Promise<boolean> {
    const lease = readStartupLease(store);
    if (lease && lease.window !== windowId && Math.abs(now - lease.at) < leaseMs) { return false; }
    await store.update(STARTUP_SYNC_LEASE_KEY, { window: windowId, at: now });
    return true;
}

/**
 * 印がまだこのウィンドウのものなら時刻を今にする（同期を続ける — ほかのウィンドウを待たせる）。ほかのウィンドウが取った（同じときに
 * 起動して後から書いた・このウィンドウの印が切れたあとに取った）なら false（それ以上は同期しない）
 */
export async function renewStartupSync(store: MementoLike, windowId: string, now: number): Promise<boolean> {
    const lease = readStartupLease(store);
    if (!lease || lease.window !== windowId) { return false; }
    await store.update(STARTUP_SYNC_LEASE_KEY, { window: windowId, at: now });
    return true;
}

// ────────────────────────────────────────────────
// D1: 全体の同期先・実効の同期先
// ────────────────────────────────────────────────

/**
 * このノートの全体の同期先。S3 = その Fractal の S3 の置き場所（s3Setting = globalS3Setting の値 — その Fractal の s3Location）の
 * `<置き場所>/Fractal/<フォルダ名>`（この note が「別のノート」で最後まで同期した `<名前>-N` があればそれ — Tools タブの既定と同じ
 * defaultS3BucketPathFor）/ Drive = マイドライブの `Fractal/<フォルダ名>`（フォルダの id は最初の同期で作る・見つける）。使えない = S3 の置き場所が
 * 無い・使えない形（noBucket）・フォルダの名前が同期先の名前に使えない（badName）
 */
export type GlobalSyncLocation =
    | { usable: true; kind: 's3'; bucketPath: string }
    | { usable: true; kind: 'gdrive'; name: string }
    | { usable: false; kind: SyncTargetKind; problem: 'noBucket' | 'badName' };

export function globalSyncLocationFor(
    target: SyncTargetKind,
    notePath: string,
    s3Setting: unknown,
    s3Established: (bucketPath: string) => boolean,
): GlobalSyncLocation {
    const name = path.basename(path.resolve(notePath));
    if (target === 'gdrive') {
        return usableNoteName(name) ? { usable: true, kind: 'gdrive', name } : { usable: false, kind: 'gdrive', problem: 'badName' };
    }
    const bucketPath = defaultS3BucketPathFor(s3Setting, notePath, s3Established);
    if (bucketPath) { return { usable: true, kind: 's3', bucketPath }; }
    return { usable: false, kind: 's3', problem: fractalS3Root(s3Setting) ? 'badName' : 'noBucket' };
}

/** ノートが同期先を持っているか（S3 の空のパス = 持っていない） */
export function hasNoteSyncLocation(loc: NoteSyncLocation | null | undefined): loc is NoteSyncLocation {
    return !!loc && !!syncLocationString(loc);
}

/**
 * ノートの同期先が全体の同期先の決まりの中か（「全体の同期先に合わせる」を出すかどうか — D5）。Drive = Drive のフォルダ（どれも
 * マイドライブの Fractal/ の下 — `<名前>-2` もそう）/ S3 = その Fractal の S3 の置き場所（s3Setting = globalS3Setting の値 — バケットと
 * フォルダ）の `Fractal/<名前>`（`<名前>-N` も — 同じ名前の「別のノート」）。置き場所が無ければ合わせられない（false — 画面はわけを出す）
 */
export function matchesGlobalLocation(loc: NoteSyncLocation, target: SyncTargetKind, s3Setting: unknown): boolean {
    if (target === 'gdrive') { return loc.kind === 'gdrive'; }
    if (loc.kind !== 's3') { return false; }
    const root = fractalS3Root(s3Setting);
    const at = fractalS3Location(loc.bucketPath);
    return !!root && !!at && at.bucket === root.bucket && at.rootPrefix === root.rootPrefix;
}

/** 実効の同期先（AC-1）: ノートの同期先 → 全体が有効で同期先があれば全体の同期先 → 無し */
export type EffectiveSyncLocation =
    | { source: 'note'; location: NoteSyncLocation }
    | { source: 'global'; location: GlobalSyncLocation }
    | { source: 'none' };

export function effectiveSyncLocation(
    noteLocation: NoteSyncLocation | null | undefined,
    global: Pick<GlobalSyncSettings, 'enabled' | 'target'>,
    globalLocation: (target: SyncTargetKind) => GlobalSyncLocation,
): EffectiveSyncLocation {
    if (hasNoteSyncLocation(noteLocation)) { return { source: 'note', location: noteLocation }; }
    if (global.enabled && global.target) { return { source: 'global', location: globalLocation(global.target) }; }
    return { source: 'none' };
}

/** 終えた（・やめた）: 印がこのウィンドウのものなら外す（次に起動したウィンドウ・Reload Window はまた同期する）。ほかのウィンドウの印は触らない */
export async function releaseStartupSync(store: MementoLike, windowId: string): Promise<void> {
    const lease = readStartupLease(store);
    if (lease && lease.window === windowId) { await store.update(STARTUP_SYNC_LEASE_KEY, undefined); }
}
