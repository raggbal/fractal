/**
 * note-sync-layout.ts — 同期先の置き場所の決まり（spec 20261214-0000-gdrive-sync D7 / ADR-0020 の 4・6）
 *
 * S3 も Google Drive も `Fractal/<ノートのフォルダ名>`:
 * - S3 = そのノートの Fractal の S3 の置き場所（.fractal の sync.s3Location — `バケット` か `バケット/prefix`。spec 20261214-1335-sync-global-defaults
 *   の 2026-12-15 の改め: 前の共通の設定 fractal.s3Bucket は無い）の下の `Fractal/<名前>`。同期先の無いノートの入力欄に既定として出すだけで、
 *   ノートに保存した s3BucketPath（outline.note）はそのまま使う・ノートごとに変えられる（今のパスを動かさない）
 * - Drive = マイドライブの `Fractal/<名前>`（Fractal の印で見分ける — gdrive-layout.ts）
 * 同期先に同じ名前のノートがもうあって（中身がある）、この note の同期の基準が無い（このコンピューターで、その同期先と一度も最後まで同期して
 * いない）ときは、勝手に混ぜずに聞く — ほかの端末の同じノートか（それと同期する）/ 別のノートか（`<名前>-2` にする）。note がその同期先を
 * outline.note に持っていても聞く（2026-12-14 のレビュー: 前は持っていれば聞かなかった — 既定のパスを「保存」しただけの別のノート・受け取りが
 * 途中で止まったノートが、基準の無い同期で相手の目次を上書きした）。「同じノート」は、この note が作ったばかりで中身が無ければ（isFreshNoteFolder）
 * 受け取り（Local Delete & Download — 骨組みで上書きしない）、中身があれば基準を空のまま「同期した」にして混ぜる（sync-operations の markSameNote —
 * 基準の無い同期は新しいほうが勝ち、同じ名前のファイルの古いほうが消える: ADR-0017）。
 * vscode 非依存（S3 の一覧は notes-s3-sync・Drive の一覧は gdrive-layout）。
 */
import * as fs from 'fs';
import * as path from 'path';
import { walkLocalDir } from './sync-engine';

/** 置き場所のフォルダの名前（S3 は S3 の置き場所の直下・Drive はマイドライブの直下） */
export const FRACTAL_ROOT_NAME = 'Fractal';

/** ノートの名前（同期先のフォルダの 1 つの部分）として使えるか — 空・. ・.. でなく、/ \ と制御文字を含まない・200 字まで */
export function usableNoteName(name: unknown): name is string {
    return typeof name === 'string' && name.trim() === name && name !== '' && name !== '.' && name !== '..' && name.length <= 200
        // eslint-disable-next-line no-control-regex
        && !/[/\\\u0000-\u001f\u007f]/.test(name);
}

/** 使われていない名前（name・name-2・name-3…）— 同じ名前の別のノートの同期先（前は gdrive-layout.ts — S3 と Drive で同じ） */
export function freeNoteFolderName(name: string, taken: Iterable<string>): string {
    const used = new Set(taken);
    if (!used.has(name)) { return name; }
    for (let n = 2; n < 10000; n++) {
        const cand = `${name}-${n}`;
        if (!used.has(cand)) { return cand; }
    }
    return `${name}-${Date.now()}`;
}

// ────────────────────────────────────────────────
// S3: S3 の置き場所 + Fractal/<ノートのフォルダ名>
// ────────────────────────────────────────────────

/** S3 のバケットの名前（3〜63 字の英小文字・数字・. と -） */
const S3_BUCKET_RE = /^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/;

/**
 * S3 の置き場所の値（Fractal の sync.s3Location — `my-bucket` か `my-bucket/prefix`。s3:// と前後の / は外す）。使えない値（空白・\ を含む・
 * 空の部分・. / ..・バケットの名前の形でない）は ''（既定の同期先を出さない — 一覧は Fractal の設定で決めてもらう）
 */
export function normalizeS3BucketSetting(v: unknown): string {
    if (typeof v !== 'string') { return ''; }
    const s = v.trim().replace(/^s3:\/\//i, '').replace(/^\/+|\/+$/g, '');
    if (!s || /[\s\\]/.test(s)) { return ''; }
    const parts = s.split('/');
    if (parts.some((p) => p === '' || p === '.' || p === '..')) { return ''; }
    return S3_BUCKET_RE.test(parts[0]) ? s : '';
}

/** S3 の同期先のパスを比べる形（s3:// と前後の空白・末尾の / を外す — parseBucketPath と同じ） */
export function normalizeS3BucketPath(p: unknown): string {
    return typeof p === 'string' ? p.trim().replace(/^s3:\/\//, '').replace(/\/+$/, '') : '';
}

/** 同期をはじめるノートの既定の S3 の同期先（`<S3 の置き場所>/Fractal/<ノートのフォルダ名>`）。置き場所が無い・使えない名前なら '' */
export function defaultS3BucketPath(bucketSetting: unknown, notePath: string): string {
    const root = normalizeS3BucketSetting(bucketSetting);
    const name = path.basename(path.resolve(notePath));
    return root && usableNoteName(name) ? `${root}/${FRACTAL_ROOT_NAME}/${name}` : '';
}

/** 既定の同期先の名前の候補（<名前>-2…）をいくつまで見るか（同じ名前のノートの「別のノート」で使う名前 — freeNoteFolderName） */
const DEFAULT_PATH_VARIANTS = 50;

/**
 * Tools タブに出す既定の S3 の同期先（D7 — 保存したパスの無い note）: この note がもう最後まで同期した `<S3 の置き場所>/Fractal/<名前>` か
 * `<名前>-N`（同じ名前のノートで「別のノート」を選んだ — その同期先は保存しない: ADR-0017）があればそれ、無ければ `<名前>`。2026-12-14 の
 * レビュー: 前はいつも `<名前>` を出し、開き直すとほかの端末の別のノートの場所に戻った（そのまま同期すると `<名前>-3` を作り、「保存」してから
 * 同期すると 2 つの別のノートを混ぜた）。established = その S3 の同期先の基準が最後まで同期したものか
 */
export function defaultS3BucketPathFor(bucketSetting: unknown, notePath: string, established: (bucketPath: string) => boolean): string {
    const first = defaultS3BucketPath(bucketSetting, notePath);
    if (!first || established(first)) { return first; }
    for (let n = 2; n <= DEFAULT_PATH_VARIANTS; n++) {
        const cand = `${first}-${n}`;
        if (established(cand)) { return cand; }
    }
    return first;
}

/** `<バケット>[/prefix]/Fractal/<名前>` の形の S3 の同期先 */
export interface FractalS3Location {
    bucket: string;
    /** バケットの中の Fractal/ の前（'' か 'team/' — / で終わる） */
    rootPrefix: string;
    name: string;
}

/** `…/Fractal/<名前>` の形の S3 の同期先ならその部分（ほかの形 — 自分で付けたパス — は null: 同じ名前を聞かない） */
export function fractalS3Location(bucketPath: string): FractalS3Location | null {
    const parts = normalizeS3BucketPath(bucketPath).split('/');
    if (parts.length < 3) { return null; }
    const name = parts[parts.length - 1];
    if (parts[parts.length - 2] !== FRACTAL_ROOT_NAME || !usableNoteName(name) || !S3_BUCKET_RE.test(parts[0])) { return null; }
    const mid = parts.slice(1, parts.length - 2);
    if (mid.some((p) => p === '' || p === '.' || p === '..')) { return null; }
    return { bucket: parts[0], rootPrefix: mid.length > 0 ? mid.join('/') + '/' : '', name };
}

/** S3 の置き場所の Fractal/ の場所（一覧を見る — 置き場所が無い・使えなければ null） */
export function fractalS3Root(bucketSetting: unknown): { bucket: string; rootPrefix: string; uri: string } | null {
    const root = normalizeS3BucketSetting(bucketSetting);
    if (!root) { return null; }
    const i = root.indexOf('/');
    const bucket = i < 0 ? root : root.slice(0, i);
    const rootPrefix = i < 0 ? '' : root.slice(i + 1) + '/';
    return { bucket, rootPrefix, uri: `s3://${root}/${FRACTAL_ROOT_NAME}/` };
}

/** Fractal/ の一覧の prefix（`<rootPrefix>Fractal/`） */
export function fractalS3Prefix(loc: { rootPrefix: string }): string {
    return `${loc.rootPrefix}${FRACTAL_ROOT_NAME}/`;
}

/** Fractal/ の下の名前の S3 の同期先（`<バケット>/<rootPrefix>Fractal/<名前>`） */
export function fractalS3BucketPath(loc: { bucket: string; rootPrefix: string }, name: string): string {
    return `${loc.bucket}/${loc.rootPrefix}${FRACTAL_ROOT_NAME}/${name}`;
}

// ────────────────────────────────────────────────
// 同じ名前のノート（D7 — S3 と Drive で同じ）
// ────────────────────────────────────────────────

/**
 * 同じ名前のノートがもうある同期先と同期をはじめる前に聞くか（D7）: この note・同期先の同期の基準が無い（一度も最後まで同期していない）・
 * 同期先にもう中身がある。note がその同期先を outline.note に持っていても聞く（持っているのは、ほかの端末から写した同じノートのこともあるが、
 * 既定のパスを「保存」しただけの別のノート・受け取りが途中で止まったノートのこともある — 2026-12-14 のレビュー）。どちらかが違えば聞かずに
 * 同期する（今までと同じ）
 */
export function needsSameNameQuestion(o: { established: boolean; remoteHasNote: boolean }): boolean {
    return !o.established && o.remoteHasNote;
}

/** .out の中に書いたものが無い（Fractal が作る 1 行目のまま — 文字・画像・ページ・添付が無い） */
function isEmptyOutline(file: string): boolean {
    let data: unknown;
    try { data = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return false; }
    if (!data || typeof data !== 'object' || Array.isArray(data)) { return false; }
    const nodes = (data as { nodes?: unknown }).nodes;
    if (nodes === undefined) { return true; }
    if (!nodes || typeof nodes !== 'object' || Array.isArray(nodes)) { return false; }
    for (const n of Object.values(nodes as Record<string, unknown>)) {
        if (!n || typeof n !== 'object') { return false; }
        const node = n as Record<string, unknown>;
        const blank = (v: unknown) => v === undefined || v === null || (typeof v === 'string' && v.trim() === '');
        const none = (v: unknown) => v === undefined || v === null || (Array.isArray(v) && v.length === 0);
        if (!blank(node.text) || !blank(node.subtext) || !none(node.images) || !blank(node.filePath) || !blank(node.pageId) || node.isPage === true) {
            return false;
        }
    }
    return true;
}

/** outline.note の目次が .out だけ（フォルダ・md・キャンバス・添付・リンクしたフォルダが無い） */
function isSkeletonLedger(file: string): boolean {
    let data: unknown;
    try { data = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return false; }
    if (!data || typeof data !== 'object' || Array.isArray(data)) { return false; }
    const items = (data as { items?: unknown }).items;
    if (items === undefined) { return true; }
    if (!items || typeof items !== 'object' || Array.isArray(items)) { return false; }
    return Object.values(items as Record<string, unknown>).every((it) => {
        const item = it as { type?: unknown; ext?: unknown } | null;
        return !!item && item.type === 'file' && (item.ext === undefined || item.ext === 'out');
    });
}

/**
 * 作ったばかりで中身の無い note のフォルダか（何も無い・Fractal が作る outline.note と、書いたもののない .out だけ）。D7: 同じ名前のノートと
 * 「同じノート」なら受け取る・「S3 / Google Drive にあるノートを開く」でこの note に受け取れる（消しても失うものが無い）。読めないもの・
 * md・画像・添付・キャンバス・ページ・フォルダの中のファイルがあれば false（迷ったら false — 受け取らずに同期する）
 */
export function isFreshNoteFolder(notePath: string): boolean {
    let st: fs.Stats;
    try { st = fs.statSync(notePath); } catch { return false; }
    if (!st.isDirectory()) { return false; }
    const unreadable: string[] = [];
    const files = walkLocalDir(notePath, unreadable);
    if (unreadable.length > 0) { return false; }
    for (const rel of files.keys()) {
        const abs = path.join(notePath, rel);
        if (rel === 'outline.note') {
            if (!isSkeletonLedger(abs)) { return false; }
        } else if (!rel.includes('/') && /\.out$/i.test(rel)) {
            if (!isEmptyOutline(abs)) { return false; }
        } else {
            return false;
        }
    }
    return true;
}

/** 中身の無い（OS がフォルダごとに作るものだけの）フォルダか — 「S3 / Google Drive にあるノートを開く」で、もうあるフォルダを置き場所にできる */
export function isEmptyFolder(dir: string): boolean {
    let names: string[];
    try { names = fs.readdirSync(dir); } catch { return false; }
    return names.every((n) => n === '.DS_Store' || n === 'Thumbs.db' || n === 'desktop.ini');
}
