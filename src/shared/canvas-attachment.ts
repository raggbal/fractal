/**
 * canvas-attachment — キャンバスを md のサブページ・ノードのページと同じに使う（spec 20261208-1235-canvas-as-attachment）の正典。
 *
 * 表し方（D1 / D4 / D5）:
 *   - 実体は、どこから作っても note の直下の `<id>.canvas`（ツリーから作ったものと同じ場所）。md に入れた・ノードに付けたものは
 *     ツリーの台帳（outline.note）に入れない（md のサブページ・ノードのページと同じ）
 *   - md の中: `[[題]](<id>.canvas)`（md のサブページ `[[題]](file.md)` と同じ形 — その md が持つキャンバス）。
 *     ふつうのリンク `[題](<id>.canvas)` は持たない参照（md と同じ）。画像の形 `![](x.canvas)` は使わない
 *   - ノード: 欄 `canvasId: '<id>'`（ページ isPage / pageId とは別の欄。1 つのノードにはどちらか 1 つ）
 * 運ぶ（D3 / D8）: 複製は新しい id で、埋め込む画像・ファイルも写す（正典 NotesFileManager.copyCanvasEntityTo — 空いた名前・src の
 *   書き換え）。リンクカードの先（md・.out）は運ばない（L-20261124-nav-links-are-not-assets）。
 * 持ち物の印（D1）: この版が md・ノードのために作った・写したキャンバスは、プロセスの中で印を付ける（markAttachedCanvas）。
 *   md の保存より先にツリーの読み直し（watcher）が来ても、ツリーへ足さない（どこからも指されていない直下のキャンバスだけを足す —
 *   持っているかの数え方は正典 note-references.listOwnedCanvasIds）。
 *   2026-12-13 の改め（D1 案 B）: ファイルにも印（top-level の attachment: true — 正典 canvas-model の isAttachmentCanvas / setAttachment）。
 *   作る・写すときはここで付け（createAttachedCanvasFileAt / copyCanvasAsAttachment）、ツリーから移す・ツリーへ戻すときは NotesFileManager が
 *   付け外しする。印のあるキャンバスは、どこからも指されていなくても・起動し直してもツリーへ自動で足さない（Clean Unused Files の候補）。
 *   プロセスの中の印は、ファイルに書けない中身（壊れた・この版より新しい version）と書く前の間のために今までどおり使う。
 *
 * vscode に依存しない（拡張機能・Electron・MCP・unit テストが同じ関数を呼ぶ）。NotesFileManager は呼ぶときに読む（読み込みの輪を作らない）。
 */
import * as fs from 'fs';
import * as path from 'path';
import { resolveFilesDirForMd } from './flat-layout';
// eslint-disable-next-line @typescript-eslint/no-var-requires
const canvasModel = require('./canvas-model');
// eslint-disable-next-line @typescript-eslint/no-var-requires
const mdParser = require('./markdown-link-parser');

/** macOS・Windows の既定のファイルシステムは名前の大文字小文字（macOS は Unicode の正規化も）を区別しない（note-references と同じ） */
const FOLD_NAMES = process.platform === 'darwin' || process.platform === 'win32';

function foldKey(abs: string): string {
    const r = path.resolve(abs);
    return FOLD_NAMES ? r.normalize('NFC').toLowerCase() : r;
}

function lexists(p: string): boolean {
    try { fs.lstatSync(p); return true; } catch { return false; }
}

function isFile(p: string): boolean {
    try { return fs.statSync(p).isFile(); } catch { return false; }
}

/** 字面の中か（root そのものは含まない） */
function isInside(root: string, abs: string): boolean {
    const rel = path.relative(path.resolve(root), path.resolve(abs));
    return !!rel && rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel);
}

/** 実体（symlink を解いた先）も root の中か（root の中の symlink が外を指していたら外 — L-20260820-g09） */
function isRealInside(root: string, abs: string): boolean {
    if (!isInside(root, abs)) { return false; }
    let rootReal: string;
    let real: string;
    try { rootReal = fs.realpathSync.native(path.resolve(root)); } catch { rootReal = path.resolve(root); }
    try { real = fs.realpathSync.native(path.resolve(abs)); } catch { return true; }   // 無い = 字面で判定済み
    const rel = path.relative(rootReal, real);
    return !!rel && rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel);
}

// ─────────────────────────────────────────────────────────────────────────────
// id
// ─────────────────────────────────────────────────────────────────────────────

/** この版が新しく作るキャンバスの id の形（ツリーの新規と同じ — NotesFileManager.generateOutlineId: base36 の時刻 + 乱数） */
export const NEW_CANVAS_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

/** webview が作ろうとする id（makeCanvas の canvasId — 外から来る値）を受けてよいか */
export function isNewCanvasId(id: unknown): id is string {
    return typeof id === 'string' && NEW_CANVAS_ID_RE.test(id);
}

/**
 * 今ある `<id>.canvas` の id として読んでよい形か（1 段の名前 — `/`・`\`・NUL・`.`/`..`・先頭の `.` は不可）。
 * 外で作ったキャンバス（ファイル名に空白などを含む）もツリーに出るので、新しく作る id より広い
 */
export function isCanvasIdSegment(id: unknown): id is string {
    if (typeof id !== 'string' || !id || id.length > 200) { return false; }
    if (/[/\\\0\r\n]/.test(id) || id === '.' || id === '..' || id.startsWith('.')) { return false; }
    return true;
}

/** ノードのキャンバスの id（D5 — 欄 canvasId。無い・形の違う値は null）。読む側はこれだけを使う */
export function nodeCanvasIdOf(node: unknown): string | null {
    if (!node || typeof node !== 'object') { return null; }
    const v = (node as { canvasId?: unknown }).canvasId;
    return isCanvasIdSegment(v) ? v : null;
}

/** NotesFileManager を呼ぶときに読む（notes-file-manager → paste-asset-handler → ここ の輪を読み込みの時に作らない） */
function nfm(): any {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    return require('./notes-file-manager').NotesFileManager;
}

/**
 * dir（note の直下）で空いているキャンバスの id（`<id>.canvas` が無く、items（台帳）にも taken にも無い）。
 * 形はツリーの新規と同じ（generateOutlineId）
 */
export function freeCanvasId(dir: string, opts?: { prefer?: string | null; items?: Record<string, unknown> | null; taken?: Set<string> }): string {
    const used = (id: string): boolean => lexists(path.join(dir, `${id}.canvas`))
        || !!(opts?.items && Object.prototype.hasOwnProperty.call(opts.items, id))
        || !!opts?.taken?.has(id);
    const prefer = opts?.prefer;
    if (prefer && isCanvasIdSegment(prefer) && !used(prefer)) { return prefer; }
    for (let i = 0; i < 1000; i++) {
        const id = nfm().generateOutlineId() as string;
        if (!used(id)) { return id; }
    }
    throw new Error('canvas-attachment: no free canvas id');
}

// ─────────────────────────────────────────────────────────────────────────────
// md の中のキャンバス（D4）
// ─────────────────────────────────────────────────────────────────────────────

/** md のリンクの URL を比べる形にする（<> と末尾の title と ?# を外す — paste-asset-handler.extractAllAssetRefs と同じ） */
export function normalizeLinkUrl(raw: unknown): string {
    let u = String(raw === undefined || raw === null ? '' : raw).trim().replace(/^<|>$/g, '');
    u = u.replace(/\s+["'][^"']*["']\s*$/, '');
    return u.split(/[?#]/)[0];
}

/** URL がキャンバス（.canvas）を指すか（スキーム付き・#… は違う） */
export function isCanvasLinkUrl(raw: unknown): boolean {
    const u = normalizeLinkUrl(raw);
    if (!u || u.startsWith('#')) { return false; }
    if (/^[a-z][a-z0-9+.-]*:/i.test(u) && !/^[a-z]:[\\/]/i.test(u)) { return false; }
    return /\.canvas$/i.test(u);
}

export interface MdCanvasLink {
    /** 本文に書かれた URL（raw — applyLinkUrlRewrites の鍵にする形は normalizeLinkUrl(url)） */
    url: string;
    /** リンクの文字（`[[題]]` の題 / `[題]` の題） */
    title: string;
    /** `[[題]](x.canvas)` = その md が持つキャンバス / false = ふつうのリンク（持たない参照） */
    isSubpage: boolean;
    start: number;
    end: number;
}

/** md の本文のキャンバスのリンク（正典 parseMarkdownLinks — 画像の形 `![](x.canvas)` と 📎 は除く）。文書の順 */
export function extractCanvasLinks(md: string): MdCanvasLink[] {
    const out: MdCanvasLink[] = [];
    const body = String(md || '');
    if (!body || body.toLowerCase().indexOf('.canvas') < 0) { return out; }
    for (const t of mdParser.parseMarkdownLinks(body) as Array<{ kind: string; alt?: string; url?: string; isSubpage?: boolean; start: number; end: number }>) {
        if (t.kind !== 'link') { continue; }
        const alt = String(t.alt || '');
        if (alt.trim().indexOf('📎') === 0) { continue; }
        if (!isCanvasLinkUrl(t.url)) { continue; }
        out.push({ url: String(t.url || ''), title: alt, isSubpage: !!t.isSubpage, start: t.start, end: t.end });
    }
    return out;
}

/**
 * md の「note」= その md のキャンバスを置く場所（D1: note の直下）。mainFolder（開いている note）の中の md なら mainFolder、
 * ほか（別の note の md・note の外の md）は md の files/ の 1 つ上（サブページの解決 — srcMainFolder — と同じ決まり）
 */
export function canvasNoteDirForMd(mdAbs: string, mainFolder?: string | null): string {
    const md = path.resolve(mdAbs);
    if (mainFolder && isInside(mainFolder, md)) { return path.resolve(mainFolder); }
    return path.dirname(resolveFilesDirForMd(md));
}

/**
 * md の中のキャンバスのリンクの先（md の dir から解く。生の形と decode した形を試す）。md の note（noteDir — 省略 =
 * canvasNoteDirForMd）の中の、普通のファイルの .canvas だけ（`..` で外へ出る・絶対パス・スキーム・無いものは null）
 */
export function resolveCanvasLinkFromMd(mdAbs: string, href: string, noteDir?: string | null): string | null {
    if (!isCanvasLinkUrl(href)) { return null; }
    const root = path.resolve(noteDir || canvasNoteDirForMd(mdAbs));
    const u = normalizeLinkUrl(href);
    const tries = [u];
    try { const d = decodeURIComponent(u); if (d !== u) { tries.push(d); } } catch { /* 生の形だけ */ }
    for (const t of tries) {
        if (path.isAbsolute(t) || /^[a-z]:[\\/]/i.test(t)) { continue; }
        const abs = path.resolve(path.dirname(path.resolve(mdAbs)), t.replace(/\\/g, '/'));
        if (!/\.canvas$/i.test(abs) || !isRealInside(root, abs) || !isFile(abs)) { continue; }
        return abs;
    }
    return null;
}

/**
 * md のリンクの右クリック（Copy Path・Reveal in Finder）のキャンバスの先（md の note の直下 — 絵・開くと同じ解き方。レビュー F7）。
 * mainFolder = 開いている note（Notes。無ければ md の files/ の 1 つ上）
 */
export function canvasLinkTargetForMenu(mdAbs: string, href: string, mainFolder?: string | null): string | null {
    if (!mdAbs || !href) { return null; }
    return resolveCanvasLinkFromMd(mdAbs, href, canvasNoteDirForMd(mdAbs, mainFolder));
}

/**
 * md のキャンバスのリンクの右クリックの「Duplicate」（Cmd+C → Cmd+V と同じ実体の写し — md のサブページの Duplicate と同じ。レビュー F7）:
 * 新しい id で md の note の直下へ写す（画像・ファイルも — 正典 copyCanvasAsAttachment。持ち物の印も付く）
 * @returns 写した先の md からの相対 URL と絶対パス / null（解けない・写せない）
 */
export function duplicateCanvasLinkTarget(mdAbs: string, href: string, mainFolder?: string | null): { newHref: string; abs: string } | null {
    const noteDir = canvasNoteDirForMd(mdAbs, mainFolder);
    const src = mdAbs && href ? resolveCanvasLinkFromMd(mdAbs, href, noteDir) : null;
    if (!src) { return null; }
    const r = copyCanvasAsAttachment(src, noteDir, { srcNoteDir: noteDir });
    if (!r) { return null; }
    return { newHref: relCanvasUrl(path.dirname(path.resolve(mdAbs)), r.abs), abs: r.abs };
}

/** abs が noteDir の直下のキャンバスなら、その id（ファイル名の拡張子を除いた形）。違えば null */
export function canvasIdInNoteRoot(abs: string, noteDir: string): string | null {
    if (!/\.canvas$/i.test(abs)) { return null; }
    if (path.resolve(path.dirname(abs)) !== path.resolve(noteDir)) { return null; }
    const id = path.basename(abs).replace(/\.canvas$/i, '');
    return isCanvasIdSegment(id) ? id : null;
}

/** md に入れるキャンバスのリンクの題（md のサブページと同じく `[` `]` を除く — resolveSubpageTitle と同じ決まり。改行は空白） */
export function canvasSubpageLabel(title: unknown, fallback = 'Canvas'): string {
    const t = String(title === undefined || title === null ? '' : title).replace(/[\r\n]+/g, ' ').replace(/[[\]]/g, '').trim();
    return t || fallback;
}

/** md に入れるキャンバスのリンク `[[題]](rel)`（D4） */
export function buildCanvasSubpageLink(title: unknown, relUrl: string): string {
    return `[[${canvasSubpageLabel(title)}]](${relUrl})`;
}

/** from（md の dir など）から canvas への相対 URL（'/' 区切り） */
export function relCanvasUrl(fromDir: string, canvasAbs: string): string {
    return path.relative(path.resolve(fromDir), path.resolve(canvasAbs)).split(path.sep).join('/');
}

/** キャンバスの題（中身の title — 正典 canvas-model。読めなければ ''） */
export function readCanvasTitle(abs: string): string {
    try {
        const p = canvasModel.parseCanvas(fs.readFileSync(abs, 'utf8'));
        return p && p.canvas && typeof p.canvas.title === 'string' ? p.canvas.title : '';
    } catch { return ''; }
}

/** md・ノードの文字からキャンバスの題にする形（先頭の行だけ・前後の空白を除く — page の H1 と同じ。長すぎるものは切る） */
export function canvasTitleFromText(text: unknown): string {
    return String(text === undefined || text === null ? '' : text).split(/\r?\n/)[0].trim().slice(0, 500);
}

/**
 * キャンバスの題（中身の title）を書き換える（正典 canvas-model で読んで書く — ツリーの改名 renameTitle の .canvas の枝と同じ。
 * 壊れた・知らない版の中身は触らない）。md のキャンバスの名前の変更・ノードの文字の変更（page の H1 の同期と同じ — レビュー F5）が使う
 * @returns { text: 今の中身, changed: 書いたか } / null（無い・読めない・知らない版・書けない・題が空）
 */
export function setCanvasTitleAt(abs: string, title: string): { text: string; changed: boolean } | null {
    const t = canvasTitleFromText(title);
    if (!t || !/\.canvas$/i.test(abs) || !isFile(abs)) { return null; }
    try {
        const raw = fs.readFileSync(abs, 'utf8');
        const p = canvasModel.parseCanvas(raw);
        // 空のファイル（isNew）も触らない（題のために中身を作らない — 開けば新しいキャンバスとして読む）
        if (!p || !p.ok || p.readOnly || p.isNew || !p.canvas) { return null; }
        if (p.canvas.title === t) { return { text: raw, changed: false }; }
        p.canvas.title = t;
        const text: string = canvasModel.serializeCanvas(p.canvas);
        if (text === raw) { return { text: raw, changed: false }; }
        fs.writeFileSync(abs, text, 'utf8');
        return { text, changed: true };
    } catch (e) {
        console.error('[canvas-attachment] setCanvasTitleAt failed:', abs, e);
        return null;
    }
}

/**
 * ノードのキャンバスの実体（.out と同じフォルダの `<canvasId>.canvas` — 普通のファイルだけ。id の形が違う・無いものは null）。
 * 画面（Notes の syncNodeTextToCanvasTitle・VS Code 単体の outliner）と MCP（fractal_modify set-text）が同じ決まりで引く
 */
export function nodeCanvasFileAt(outDir: string, canvasId: unknown): string | null {
    if (!isCanvasIdSegment(canvasId)) { return null; }
    const abs = path.join(path.resolve(outDir), `${canvasId}.canvas`);
    return isFile(abs) ? abs : null;
}

/**
 * spec 20261215-1541-mcp-canvas-write D7（spec 20261208-1235 レビュー F5 の正典）: ノードの文字の確定 → そのノードのキャンバスの題（page の H1 の
 * 同期と同じ — 文字の先頭の行。空なら変えない）。キャンバスは nodeCanvasFileAt。書き方は setTitle（Notes の note の直下のキャンバス =
 * NotesFileManager.setCanvasTitle — 台帳の題も / 渡さなければ setCanvasTitleAt）。画面（host の syncNodeTextToCanvasTitle）と MCP の
 * fractal_modify set-text が同じ関数を通す
 * @returns { abs, text: 今の中身, changed } / null（キャンバスが無い・読めない・知らない版・題が空）
 */
export function syncNodeTextToCanvasTitleAt(
    outDir: string,
    canvasId: unknown,
    text: string,
    setTitle?: (abs: string, title: string) => { text: string; changed: boolean } | null,
): { abs: string; text: string; changed: boolean } | null {
    const abs = nodeCanvasFileAt(outDir, canvasId);
    if (!abs || !canvasTitleFromText(text)) { return null; }
    const r = setTitle ? setTitle(abs, text) : setCanvasTitleAt(abs, text);
    return r ? { abs, text: r.text, changed: r.changed } : null;
}

// ─────────────────────────────────────────────────────────────────────────────
// 持ち物の印（D1 — ツリーへ自動で足さない）
// ─────────────────────────────────────────────────────────────────────────────

/** このプロセスが md・ノードのために作った・写した・持ち物と数えたキャンバス（畳んだ絶対パス）。上限は念のため */
const attachedCanvasKeys = new Set<string>();
const ATTACHED_MAX = 20000;

/** canvas を「md・ノードが持つキャンバス」と覚える（ツリーへ自動で足さない — D1） */
export function markAttachedCanvas(abs: string): void {
    if (!abs) { return; }
    const k = foldKey(abs);
    attachedCanvasKeys.delete(k);
    attachedCanvasKeys.add(k);
    while (attachedCanvasKeys.size > ATTACHED_MAX) {
        const oldest = attachedCanvasKeys.values().next().value as string;
        attachedCanvasKeys.delete(oldest);
    }
}

/** 覚えた持ち物か */
export function isMarkedAttachedCanvas(abs: string): boolean {
    return !!abs && attachedCanvasKeys.has(foldKey(abs));
}

/** 印を外す（ツリーへ戻した・消した） */
export function unmarkAttachedCanvas(abs: string): void {
    if (abs) { attachedCanvasKeys.delete(foldKey(abs)); }
}

// ─────────────────────────────────────────────────────────────────────────────
// 作る（D6）
// ─────────────────────────────────────────────────────────────────────────────

/**
 * noteDir の直下に新しいキャンバス `<id>.canvas` を作る（作る形は正典 canvas-model.createCanvas — ツリーの新規と同じ）。
 * 台帳には入れない（md・ノードのキャンバス — D1）。持ち物の印を付ける。id を渡すときは新しく作る形（isNewCanvasId）で、
 * まだ無いものだけ（あれば null — 前からあるファイルを上書きしない）
 */
export function createAttachedCanvasFileAt(noteDir: string, title: string, id?: string | null): { id: string; abs: string; text: string } | null {
    try {
        const dir = path.resolve(noteDir);
        if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) { return null; }
        let cid: string;
        if (id !== undefined && id !== null) {
            if (!isNewCanvasId(id) || lexists(path.join(dir, `${id}.canvas`))) { return null; }
            cid = id;
        } else {
            cid = freeCanvasId(dir);
        }
        const abs = path.join(dir, `${cid}.canvas`);
        // ファイルにも持ち物の印（attachment: true — 2026-12-13 の改め: 起動し直しても・どこからも指されなくなってもツリーへ足さない）
        const text: string = canvasModel.serializeCanvas(canvasModel.createCanvas({ id: cid, title: String(title || '') || 'Untitled', attachment: true }));
        markAttachedCanvas(abs);
        fs.writeFileSync(abs, text, { encoding: 'utf8', flag: 'wx' });
        return { id: cid, abs, text };
    } catch (e) {
        console.error('[canvas-attachment] createAttachedCanvasFileAt failed:', noteDir, e);
        return null;
    }
}

/** 2 つのフォルダが同じか（字面が違っても実体が同じなら同じ） */
function sameDir(a: string, b: string): boolean {
    if (path.resolve(a) === path.resolve(b)) { return true; }
    try { return fs.realpathSync.native(a) === fs.realpathSync.native(b); } catch { return false; }
}

/**
 * D6: md（メイン・サイドパネル）の Cmd+/ の「キャンバスを足す」— md の note の直下に新しいキャンバスを作る（台帳には入れない — D1）。
 * 返す relativePath = md の場所からの相対（webview がカーソルの所に `[[題]](relativePath)` を入れる — MCP の fractal_canvas の create md は
 * heading / mdPosition の所に buildCanvasSubpageLink で入れる）。md でない・無い・書けなければ null。
 * spec 20261215-1541-mcp-canvas-write D7: notes-message-handler から移した（MCP も同じ関数で作る — 画面の重い handler を bundle に入れない）
 */
export function createCanvasForMd(
    fileManager: { getMainFolderPath(): string; createAttachedCanvasFile(title: string, id?: string | null): { id: string; filePath: string } | null },
    mdPath: string,
    title: string,
): { relativePath: string; canvasId: string; title: string; filePath: string } | null {
    if (!mdPath || !/\.(md|markdown)$/i.test(mdPath) || !isFile(mdPath)) { return null; }
    const main = fileManager.getMainFolderPath();
    const noteDir = canvasNoteDirForMd(mdPath, main);
    const label = canvasSubpageLabel(title, '');
    let created: { id: string; filePath: string } | null;
    if (sameDir(noteDir, main)) {
        created = fileManager.createAttachedCanvasFile(label || 'Untitled');
    } else {
        const r = createAttachedCanvasFileAt(noteDir, label || 'Untitled');
        created = r ? { id: r.id, filePath: r.abs } : null;
    }
    if (!created) { return null; }
    return { relativePath: relCanvasUrl(path.dirname(mdPath), created.filePath), canvasId: created.id, title: label || 'Untitled', filePath: created.filePath };
}

// ─────────────────────────────────────────────────────────────────────────────
// 運ぶ（D3 / D8）
// ─────────────────────────────────────────────────────────────────────────────

export interface CanvasCarryResult {
    /** 写した先の id（= ファイル名） */
    id: string;
    /** 写した先の絶対パス（dstNoteDir/<id>.canvas） */
    abs: string;
    /** 一緒に写した画像・ファイルの元の絶対パス */
    carried: string[];
    /** 写した中身 */
    text: string;
}

/**
 * キャンバスを dstNoteDir の直下へ写す（md・ノードのキャンバスとして — 台帳には入れない）。正典 copyCanvasEntityTo
 * （画像・ファイルも dst の images/・files/ へ空いた名前で写し src を書き換える。リンクカードの先は運ばない）。
 * - keepId: 移動（別の note への切り取り・Move to Other Note）。dst で空いていれば同じ id、重なれば新しい id
 * - それ以外（複製）: いつも新しい id（prefer を渡せばそれを先に試す — webview が先に決めた id）
 * - srcNoteDir: 元のキャンバスの note（運ぶ画像・ファイルの範囲 = その images/・files/。省略 = キャンバスのフォルダ）
 * - sourceRoots: 元が note の外（linkedfd）のとき、運ぶ画像・ファイルの範囲
 * - onCreated: 作ったファイル・フォルダを知らせる（大きな操作の巻き戻し用）
 * 写した先に持ち物の印を付ける（プロセスの中の印と、ファイルの attachment: true — 2026-12-13 の改め。この版で書けない中身 — 壊れた・
 * この版より新しい version — はそのまま写すのでファイルには付かない: プロセスの中の印と、指している md・ノードで数える）。
 * 写せなければ null（作ったものは消す — copyCanvasEntityTo）
 */
export function copyCanvasAsAttachment(
    srcAbs: string,
    dstNoteDir: string,
    opts?: {
        keepId?: boolean;
        prefer?: string | null;
        taken?: Set<string>;
        items?: Record<string, unknown> | null;
        srcNoteDir?: string | null;
        sourceRoots?: string[];
        onCreated?: (absPath: string) => void;
    },
): CanvasCarryResult | null {
    try {
        if (!srcAbs || !isFile(srcAbs) || !/\.canvas$/i.test(srcAbs)) { return null; }
        const dst = path.resolve(dstNoteDir);
        if (!fs.existsSync(dst) || !fs.statSync(dst).isDirectory()) { return null; }
        const srcId = path.basename(srcAbs).replace(/\.canvas$/i, '');
        const prefer = opts?.keepId ? srcId : (opts?.prefer ?? null);
        const id = freeCanvasId(dst, { prefer, items: opts?.items ?? null, taken: opts?.taken });
        const NotesFileManager = nfm();
        const fm = new NotesFileManager(opts?.srcNoteDir ? path.resolve(opts.srcNoteDir) : path.dirname(path.resolve(srcAbs)));
        // 書く前に印を付ける（書いたことで動く watcher のツリーの読み直しより先に — D1）
        const dstAbs = path.join(dst, `${id}.canvas`);
        markAttachedCanvas(dstAbs);
        const r = fm.copyCanvasEntityTo(path.resolve(srcAbs), dst, id, { sourceRoots: opts?.sourceRoots, onCreated: opts?.onCreated, attachment: true });
        if (!r) { unmarkAttachedCanvas(dstAbs); return null; }
        opts?.taken?.add(id);
        return { id, abs: r.dstAbs, carried: r.carried, text: r.text };
    } catch (e) {
        console.error('[canvas-attachment] copyCanvasAsAttachment failed:', srcAbs, e);
        return null;
    }
}

/**
 * ノードのキャンバスを貼り付け先へ（handlePageAssetsCross のキャンバス版 — 1 ノード分）。
 * - cut（移動）で同じ note: そのまま（同じ id を指す）。その瞬間に実体が無くても同じ id のまま（S3 の同期・外の同期が tmp + rename で
 *   置き換えている間 — 無いあいだはカード・アイコンが「開けません」、戻れば開ける。page の cut の sameDirSkip と同じ。レビュー F15）
 * - cut で別の note: 写す（空いていれば同じ id — 元はそのまま残り、元の note の Clean Unused Files が回収する）
 * - copy: 新しい id で写す（prefer = webview が先に決めた id。空いていなければ別の id）
 * 写せないとき（別の note・copy で元が無い・写せない）は canvasId: null（呼ぶ側はノードからキャンバスを外すか、操作全体をやめる）。
 * 写したときは carried（一緒に写した画像・ファイルの元の絶対パス — 移動の後始末の候補）と abs（写した先）も返す。
 * onCreated: 作ったファイル・フォルダを知らせる（大きな操作の巻き戻し用 — copyCanvasAsAttachment と同じ）
 */
export function carryNodeCanvas(opts: {
    srcNoteDir: string;
    dstNoteDir: string;
    canvasId: string;
    isCut: boolean;
    prefer?: string | null;
    taken?: Set<string>;
    items?: Record<string, unknown> | null;
    onCreated?: (absPath: string) => void;
}): { canvasId: string | null; copied: boolean; carried: string[]; abs: string | null } {
    if (!isCanvasIdSegment(opts.canvasId)) { return { canvasId: null, copied: false, carried: [], abs: null }; }
    const srcAbs = path.join(path.resolve(opts.srcNoteDir), `${opts.canvasId}.canvas`);
    if (opts.isCut && foldKey(opts.srcNoteDir) === foldKey(opts.dstNoteDir)) {
        return { canvasId: opts.canvasId, copied: false, carried: [], abs: srcAbs };
    }
    const r = copyCanvasAsAttachment(srcAbs, opts.dstNoteDir, {
        keepId: opts.isCut, prefer: opts.isCut ? null : (opts.prefer ?? null), taken: opts.taken, items: opts.items, srcNoteDir: opts.srcNoteDir,
        onCreated: opts.onCreated,
    });
    return r ? { canvasId: r.id, copied: true, carried: r.carried, abs: r.abs } : { canvasId: null, copied: false, carried: [], abs: null };
}

/**
 * outliner の node の貼り付けのキャンバス（webview の handleCanvasAssetCross — Notes の handler・VS Code 単体の OutlinerProvider が同じ
 * 関数を呼ぶ。レビュー F17）。copy = webview が先に決めた newCanvasId で写す / cut = 同じ note ならそのまま・別の note（別のフォルダの
 * .out）なら写す（空いていれば同じ id）。値は外から来る（canvasId・newCanvasId の形を確かめる）
 * @returns changed = 決まった id が webview の id と違う（呼ぶ側が updateNodeCanvasId を送る — null = 写せない → webview はノードから外す）
 */
export function resolvePastedNodeCanvas(a: {
    srcOutDir: string;
    dstOutDir: string;
    canvasId: unknown;
    newCanvasId: unknown;
    isCut: boolean;
    items?: Record<string, unknown> | null;
}): { changed: boolean; canvasId: string | null } {
    if (!isCanvasIdSegment(a.canvasId)) { return { changed: false, canvasId: null }; }
    const prefer = isNewCanvasId(a.newCanvasId) ? a.newCanvasId : null;
    const r = carryNodeCanvas({ srcNoteDir: a.srcOutDir, dstNoteDir: a.dstOutDir, canvasId: a.canvasId, isCut: a.isCut, prefer, items: a.items ?? null });
    const expected = a.isCut ? a.canvasId : prefer;
    return { changed: r.canvasId !== expected, canvasId: r.canvasId };
}
