import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

/**
 * Notes 一覧ファイル（`<name>.fractal`）の形式・検証・読み書き
 * （spec 20261026-1555-fractal-notes-json D9 / D11、20261026-1845-fractal-file-views D1 / D3）。
 * vscode を import しない — NotesFolderProvider と単体テストが共有する。
 *
 * 形式: JSON { version: 1, notes: string[] }（notes は Note フォルダの絶対パス）。表示名はファイル名。
 * 読んだ未知のキーは書き戻しで保持する（rc.8 の *-fractal-notes.json の name / title もそのまま残る）。
 * spec 20261214-1335-sync-global-defaults（2026-12-14 の改め）: その Fractal の同期の設定 `sync: { enabled, target, autoSync, s3Location? }`（この PC の
 * ファイル — ほかの PC へは運ばれない。古い版は知らない欄として書き戻しで残す）。読み書きはここの registrySyncOf / updateRegistrySync だけ。
 */

export const REGISTRY_VERSION = 1;
export const REGISTRY_EXT = '.fractal';
export const NAME_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;

export interface NotesRegistryDoc {
    version: number;
    notes: string[];
    [key: string]: unknown;
}

export type ReadResult = { ok: true; doc: NotesRegistryDoc } | { ok: false; error: string };

/** name の検証。正しければ null、不正ならエラー文 */
export function validateName(name: string): string | null {
    if (!NAME_RE.test(name)) {
        return 'Use 1-64 letters, digits, "-" or "_" (start with a letter or digit).';
    }
    return null;
}

export function registryFileName(name: string): string {
    return `${name}${REGISTRY_EXT}`;
}

/** 初回に自動で作る一覧ファイル（mac / Linux は ~/.fractal、Windows は %USERPROFILE%\.fractal） */
export function defaultRegistryPath(home: string = os.homedir()): string {
    return path.join(home, '.fractal', `default${REGISTRY_EXT}`);
}

/** notes を path.resolve で正規化し、重複を除く（順序は最初の出現を保つ） */
export function normalizeNotes(notes: string[]): string[] {
    const seen = new Set<string>();
    const out: string[] = [];
    for (const p of notes) {
        const norm = path.resolve(p);
        if (seen.has(norm)) continue;
        seen.add(norm);
        out.push(norm);
    }
    return out;
}

export function parseRegistry(text: string): ReadResult {
    let raw: unknown;
    try {
        raw = JSON.parse(text);
    } catch {
        return { ok: false, error: 'Invalid JSON.' };
    }
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        return { ok: false, error: 'Not a .fractal notes list.' };
    }
    const o = raw as Record<string, unknown>;
    if (typeof o.version !== 'number') return { ok: false, error: 'Not a .fractal notes list (no version).' };
    if (o.version > REGISTRY_VERSION) {
        return { ok: false, error: `Unsupported version ${o.version} (this Fractal supports ${REGISTRY_VERSION}).` };
    }
    if (o.version !== REGISTRY_VERSION) return { ok: false, error: `Unsupported version ${o.version}.` };
    if (!Array.isArray(o.notes) || o.notes.some(n => typeof n !== 'string')) {
        return { ok: false, error: 'Not a .fractal notes list (notes must be a list of paths).' };
    }
    return { ok: true, doc: { ...o, notes: normalizeNotes(o.notes as string[]) } as NotesRegistryDoc };
}

export function readRegistry(file: string): ReadResult {
    let text: string;
    try {
        text = fs.readFileSync(file, 'utf8');
    } catch {
        return { ok: false, error: 'File not found.' };
    }
    return parseRegistry(text);
}

export function serializeRegistry(doc: NotesRegistryDoc): string {
    const { version, notes, ...rest } = doc;
    return JSON.stringify({ version, notes, ...rest }, null, 2) + '\n';
}

function tmpPathFor(file: string): string {
    return path.join(path.dirname(file), `.${path.basename(file)}.${process.pid}.${Date.now()}.tmp`);
}

/**
 * 読み取り専用の一覧ファイル（mode に書き込みが無い・Windows の読み取り専用の属性 — 使う人が守っている）。書かずに断る
 * （spec 20261214-1335-sync-global-defaults の 2 回目のレビュー: 前は tmp を rename で置き換えて、読み取り専用を外していた）
 */
export class RegistryReadOnlyError extends Error {
    readonly code = 'EROFS_FRACTAL';
    constructor(public readonly file: string) {
        super(`${path.basename(file)} is read-only.`);
    }
}

/**
 * 読み取り専用の一覧ファイルか（mode に書き込みが無い・書けない — Windows の読み取り専用の属性も）。無いファイルは false。
 * writeRegistryAtomic が書く前に見る（spec 20261216-0102-mcp-remaining-parity D4: MCP の fractal_list_folders も同じ関数で readOnly を出す）
 */
export function isRegistryReadOnly(file: string): boolean {
    let mode: number;
    try { mode = fs.statSync(file).mode & 0o7777; } catch { return false; }
    let writable = true;
    try { fs.accessSync(file, fs.constants.W_OK); } catch { writable = false; }
    return !writable || (process.platform !== 'win32' && (mode & 0o222) === 0);
}

/**
 * tmp に書いて rename（途中で落ちても元のファイルは壊れない）。もうあるファイルは書く前に書けるかを確かめ（読み取り専用なら
 * RegistryReadOnlyError — 置き換えない）、置き換えても mode を変えない（tmp に元の mode を付けてから rename）
 */
export function writeRegistryAtomic(file: string, doc: NotesRegistryDoc): void {
    let mode: number | undefined;
    try { mode = fs.statSync(file).mode & 0o7777; } catch { mode = undefined; }
    if (mode !== undefined && isRegistryReadOnly(file)) { throw new RegistryReadOnlyError(file); }
    const tmp = tmpPathFor(file);
    fs.writeFileSync(tmp, serializeRegistry(doc), 'utf8');
    try {
        if (mode !== undefined) { fs.chmodSync(tmp, mode); }
        fs.renameSync(tmp, file);
    } catch (e) {
        try { fs.unlinkSync(tmp); } catch { /* ignore */ }
        throw e;
    }
}

export class RegistryExistsError extends Error {
    constructor(public readonly file: string) {
        super(`${path.basename(file)} already exists.`);
    }
}

/**
 * 新しい一覧ファイルを dir に作る。同名があれば上書きせず RegistryExistsError。
 */
export function createRegistryFile(dir: string, name: string, notes: string[] = []): string {
    const nameErr = validateName(name);
    if (nameErr) throw new Error(nameErr);
    const file = path.join(dir, registryFileName(name));
    createRegistryAt(file, notes);
    return file;
}

/** file に一覧ファイルを作る。tmp に書いてから link で置く（既存ファイルがあれば link が EEXIST で失敗する） */
function createRegistryAt(file: string, notes: string[]): void {
    if (fs.existsSync(file)) throw new RegistryExistsError(file);
    const doc: NotesRegistryDoc = { version: REGISTRY_VERSION, notes: normalizeNotes(notes) };
    const tmp = tmpPathFor(file);
    fs.writeFileSync(tmp, serializeRegistry(doc), 'utf8');
    try {
        fs.linkSync(tmp, file);
    } catch (e: any) {
        if (e && e.code === 'EEXIST') throw new RegistryExistsError(file);
        throw e;
    } finally {
        try { fs.unlinkSync(tmp); } catch { /* ignore */ }
    }
}

/**
 * 初回の default.fractal（spec 20261026-1845 D3）: 無ければ notes を入れて作る。あれば上書きせず、
 * 無い Note だけ末尾に足す（別の IDE が先に作っていた場合）。壊れていれば書かずに throw。
 */
export function ensureDefaultRegistry(file: string, notes: string[]): { created: boolean; added: number } {
    if (!fs.existsSync(file)) {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        try {
            createRegistryAt(file, notes);
            return { created: true, added: normalizeNotes(notes).length };
        } catch (e) {
            if (!(e instanceof RegistryExistsError)) throw e;
        }
    }
    let added = 0;
    updateRegistryNotes(file, current => {
        const have = new Set(current);
        const extra = normalizeNotes(notes).filter(p => !have.has(p));
        added = extra.length;
        return [...current, ...extra];
    });
    return { created: false, added };
}

// ────────────────────────────────────────────────
// spec 20261216-0102-mcp-remaining-parity D1: 一覧の notes の変え方（画面 — NotesFolderProvider — と MCP の fractal_notes が同じ関数。
// どれも updateRegistryNotes の mutate に渡す形 — パスは normalizeNotes と同じ path.resolve 済みのもの）
// ────────────────────────────────────────────────

/** ノートを末尾に足す（画面の Add Existing Note Folder… / 新しいノート — もうあれば今のまま） */
export function addRegistryNote(notes: string[], folder: string): string[] {
    return notes.includes(folder) ? notes : [...notes, folder];
}

/** ノートを一覧から外す（画面の Remove — フォルダは消さない） */
export function removeRegistryNote(notes: string[], folder: string): string[] {
    return notes.filter((p) => p !== folder);
}

/**
 * 並べ替え（画面の Notes の一覧のドラッグ & ドロップ）: moving（一覧にあるもの）を target の前へ。target が無い・moving の 1 つなら末尾
 * （空白へのドロップ・ドラッグ元に重なる）。moving の中の順は一覧の順のまま
 */
export function reorderRegistryNotes(current: string[], moving: Iterable<string>, target?: string | null): string[] {
    const movingSet = new Set(moving);
    const picked = current.filter((p) => movingSet.has(p));
    const remaining = current.filter((p) => !movingSet.has(p));
    let insertIndex = remaining.length;
    if (target && !movingSet.has(target)) {
        const i = remaining.indexOf(target);
        if (i >= 0) { insertIndex = i; }
    }
    return [...remaining.slice(0, insertIndex), ...picked, ...remaining.slice(insertIndex)];
}

/**
 * 一覧ファイルの notes を変更する。書く直前にディスクから読み直して mutate を当てる
 * （別ウィンドウの変更を潰さない）。読めない・壊れている・version が新しいときは書かずに throw。
 */
export function updateRegistryNotes(file: string, mutate: (notes: string[]) => string[]): NotesRegistryDoc {
    const r = readRegistry(file);
    if (!r.ok) throw new Error(`${path.basename(file)}: ${r.error}`);
    const doc: NotesRegistryDoc = { ...r.doc, notes: normalizeNotes(mutate([...r.doc.notes])) };
    writeRegistryAtomic(file, doc);
    return doc;
}

// ────────────────────────────────────────────────
// spec 20261214-1335-sync-global-defaults（2026-12-14 の改め）: その Fractal の同期の設定（.fractal の sync の欄）
// ────────────────────────────────────────────────

/** その Fractal の同期の設定（有効・同期先 — 同期先をまだ持たないノートの既定・自動同期・S3 の置き場所） */
export interface RegistrySync {
    enabled: boolean;
    target: 's3' | 'gdrive';
    autoSync: boolean;
    /**
     * その Fractal の S3 の置き場所（2026-12-15 の改め — `バケット` か `バケット/フォルダ`。同期先の無いノートの既定は `<これ>/Fractal/<フォルダ名>`）。
     * 無い = S3 の置き場所が無い（共通の設定は無い — 2026-12-15 の改め）。形の確かめは書く側・使う側（note-sync-layout の normalizeS3BucketSetting
     * — ここは文字のまま持つ）
     */
    s3Location?: string;
}

/** 一覧の sync の欄（無い・形の違うもの = null — 同期の設定を持たない）。s3Location は空でない文字のときだけ */
export function registrySyncOf(doc: NotesRegistryDoc | null | undefined): RegistrySync | null {
    const v = doc ? (doc as Record<string, unknown>).sync : undefined;
    if (!v || typeof v !== 'object' || Array.isArray(v)) { return null; }
    const o = v as Record<string, unknown>;
    const s3Location = typeof o.s3Location === 'string' ? o.s3Location.trim() : '';
    return { enabled: o.enabled === true, target: o.target === 'gdrive' ? 'gdrive' : 's3', autoSync: o.autoSync === true, ...(s3Location ? { s3Location } : {}) };
}

/** 表示名（ファイル名から .fractal を外したもの） */
export function registryDisplayName(file: string): string {
    const base = path.basename(file);
    return base.endsWith(REGISTRY_EXT) ? base.slice(0, -REGISTRY_EXT.length) : base;
}

/**
 * 一覧の sync の欄を書く。書く直前にディスクから読み直して mutate を当てる（notes・ほかの欄はそのまま — 別ウィンドウの変更を潰さない。sync の中の
 * 知らない欄 — 新しい版が足したもの — もそのまま: 2 回目のレビュー）。読めない・壊れている・version が新しい・読み取り専用のときは書かずに throw
 */
export function updateRegistrySync(file: string, mutate: (current: RegistrySync | null) => RegistrySync): NotesRegistryDoc {
    const r = readRegistry(file);
    if (!r.ok) { throw new Error(`${path.basename(file)}: ${r.error}`); }
    const next = mutate(registrySyncOf(r.doc));
    const raw = (r.doc as Record<string, unknown>).sync;
    const keep = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, unknown> : {};
    const sync: Record<string, unknown> = { ...keep, enabled: next.enabled === true, target: next.target === 'gdrive' ? 'gdrive' : 's3', autoSync: next.autoSync === true };
    // S3 の置き場所: 文字が来たときだけ変える（空 = 外す — 共通の設定に戻す）。来なければ今の欄のまま（知らない形 — 新しい版のもの — も残す）
    if (typeof next.s3Location === 'string') {
        const loc = next.s3Location.trim();
        if (loc) { sync.s3Location = loc; } else { delete sync.s3Location; }
    }
    const doc: NotesRegistryDoc = { ...r.doc, sync };
    writeRegistryAtomic(file, doc);
    return doc;
}

/** sync の欄が無いときの同期の設定（無効・S3・手動 — spec 20261214-1335 D4: 既定は無効・自動同期オフ） */
export const DEFAULT_REGISTRY_SYNC: Readonly<RegistrySync> = Object.freeze({ enabled: false, target: 's3', autoSync: false });

/**
 * その Fractal の同期の設定の一部を変える（spec 20261216-0102-mcp-remaining-parity D1・D4 — 画面の Fractal の設定
 * NotesFolderProvider.setRegistrySync と MCP の fractal_notes が同じ関数）。無い欄は今の値（sync の欄が無ければ DEFAULT_REGISTRY_SYNC）。
 * s3Location: '' = 外す。書く直前に読み直す・知らない欄を残す・読み取り専用は書かずに throw（updateRegistrySync）
 */
export function applyRegistrySyncPatch(file: string, patch: Partial<RegistrySync>): NotesRegistryDoc {
    return updateRegistrySync(file, (cur) => ({ ...(cur || DEFAULT_REGISTRY_SYNC), ...patch }));
}
