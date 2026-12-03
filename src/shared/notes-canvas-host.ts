/**
 * notes-canvas-host — キャンバス（.canvas）の host 側の正典（spec 20261201-1713-canvas D2 / D5 / D7 / D8）。
 *
 * vscode 非依存（Notes の message handler・VS Code 単体の custom editor・Electron・unit テストが同じ関数を呼ぶ）。
 * - resolveCanvasLinks: リンクカードのタイトル・冒頭を元から引く（ファイルには持たない — D2）。元が無ければ missing:true（D7）
 * - resolveCanvasPastePaths: 貼った / 落としたファイルパスを置く形にする（D8）— md・.out は登録済みの note から引いて In-App リンク、
 *   画像のファイルは canvas の images/ へ写して item.src（2026-12-03 追加 — 写す先は呼ぶ側が渡す。D5 と同じ規則）
 * - saveCanvasImageFile: 貼った / 落とした画像（data URL）を images/ に保存し、canvas からの相対パス（item.src）を返す（D5）
 *
 * リンクは登録した全一覧の和集合で解決する（20261026-1555-fractal-notes-json#D10）。リンクの解決は読み取りだけで、outline.note は書かない
 * （NotesFileManager は構造を読むと outline.note を書き戻すことがあるので使わない。台帳から外れた canvas を戻すのは呼ぶ側 — prepare）。
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { fileURLToPath } from 'url';
import * as flatLayout from './flat-layout';
import { safeResolveUnderDir } from './path-safety';
import { canonicalPath } from './linkedfd-boundary';
import { extractFirstH1 } from './md-h1-utils';
import { parseDataUrl, generateUniqueImageName } from './data-url-image-extractor';
import { isImageFileName } from './viewer-target';
// eslint-disable-next-line @typescript-eslint/no-var-requires
const InAppLink = require('./inapp-link-utils');

/** canvas.js の 'canvasLinksResolved' の 1 件（kind: 'md'|'out'|'node'|'page'|'file'|'canvas'） */
export interface CanvasLinkInfo {
    url: string;
    title: string;
    excerpt: string;
    kind: string;
    missing: boolean;
}

/** 画像のファイルのパスを写せなかった理由（webview はその行を置かずに知らせる） */
export type CanvasPasteImageError = 'not-registered' | 'too-large' | 'read-failed' | 'write-failed';

/**
 * canvas.js の 'canvasPastePathsResolved' の 1 件。link も imageSrc も imageError も無い = 文字の付箋
 * （note に無いパス・md / .out / 画像以外・無いファイル・中身が画像でないファイル）
 */
export interface CanvasPathLink {
    path: string;
    /** md・.out の In-App リンク */
    link: string | null;
    /** 画像のファイル: canvas の images/ へ写した先（canvas からの相対パス = item.src） */
    imageSrc?: string;
    imageError?: CanvasPasteImageError;
}

/** 画像のファイルのパスを写す先（D8 の 2026-12-03 追加。保存先の規則は D5 — 呼ぶ側が決める） */
export interface CanvasPasteImageTarget {
    /** 貼った canvas（item.src はこの dir からの相対パス） */
    canvasPath: string;
    /** 写す先（Notes = note の images/、VS Code 単体 = .out 単体と同じ規則の images/） */
    imageDir: string;
    /**
     * 最初の 1 枚を写す前に 1 回だけ呼ぶ（Notes: 台帳から外れた canvas を戻す — ensureCanvasRegistered）。
     * false なら写さない（画像の行は imageError 'not-registered'）。画像の行が無ければ呼ばない
     */
    prepare?: () => boolean;
}

/** 一度に解決するリンク・パスの上限（webview の不具合・巨大な貼り付けで host を止めない） */
export const CANVAS_MAX_RESOLVE = 2000;
/** 画像 1 枚の上限（canvas.js の MAX_IMAGE_BYTES と同じ 20MB） */
export const CANVAS_MAX_IMAGE_BYTES = 20 * 1024 * 1024;
/** 1 回の貼り付け・D&D で写す画像のファイルの上限（host は同期で写す — 止めない。超えた行は文字の付箋のまま） */
export const CANVAS_MAX_PASTE_IMAGES = 100;
/** リンクカードに出す冒頭の長さ */
const EXCERPT_CHARS = 160;

function readJson(p: string | null): any | null {
    if (!p) { return null; }
    try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return null; }
}

function readText(p: string | null): string | null {
    if (!p) { return null; }
    try {
        if (!fs.statSync(p).isFile()) { return null; }
        return fs.readFileSync(p, 'utf8');
    } catch { return null; }
}

/** md の冒頭（最初の H1 と見出し記号・コードフェンス・画像を除いた最初の数行） */
export function mdExcerpt(md: string): string {
    const out: string[] = [];
    let inCode = false;
    let skippedH1 = false;
    for (const raw of md.split(/\r?\n/)) {
        if (raw.startsWith('```')) { inCode = !inCode; continue; }
        if (inCode) { continue; }
        const line = raw.trim();
        if (!line) { continue; }
        if (!skippedH1 && /^#\s/.test(line)) { skippedH1 = true; continue; }
        out.push(line.replace(/^#{1,6}\s+/, '').replace(/^[-*+]\s+/, '').replace(/!\[[^\]]*\]\([^)]*\)/g, ''));
        if (out.join(' ').length >= EXCERPT_CHARS) { break; }
    }
    const s = out.join(' ').replace(/\s+/g, ' ').trim();
    return s.length > EXCERPT_CHARS ? s.slice(0, EXCERPT_CHARS) + '…' : s;
}

function plainNodeText(text: unknown): string {
    return String(text || '').replace(/<[^>]*>/g, '').replace(/\s+/g, ' ').trim();
}

type NoteItems = Record<string, { type?: string; ext?: string; title?: string; filename?: string }>;

function makeItemsReader(): (folder: string) => NoteItems {
    const cache = new Map<string, NoteItems>();
    return (folder: string): NoteItems => {
        let items = cache.get(folder);
        if (!items) {
            const s = readJson(path.join(folder, 'outline.note'));
            items = (s && typeof s.items === 'object' && s.items) ? s.items as NoteItems : {};
            cache.set(folder, items);
        }
        return items;
    };
}

/**
 * D2 / D7: fractal:// のリンクを登録済みの note（folders = 全一覧の和集合）から引く。
 * - md: 台帳の title → 先頭 H1 → id。冒頭 = 本文の最初の数行
 * - out: .out の title → 台帳の title。node: node の文字（冒頭 = .out の title）。page: page md の H1（冒頭 = 本文）
 * - canvas: 中身の title → 台帳の title。file: 台帳の title
 * - 見つからない（note・item・実体が無い）: missing:true（カードは残す — D7）
 */
export function resolveCanvasLinks(folders: string[], urls: string[]): CanvasLinkInfo[] {
    const itemsOf = makeItemsReader();
    return urls.slice(0, CANVAS_MAX_RESOLVE).map((url): CanvasLinkInfo => {
        const miss: CanvasLinkInfo = { url, title: '', excerpt: '', kind: '', missing: true };
        let parsed: any = null;
        try { parsed = InAppLink.parseFractalLink(String(url)); } catch { parsed = null; }
        if (!parsed) { return miss; }
        const folder = folders.find(f => path.basename(f) === parsed.noteFolderName);
        if (!folder) { return miss; }
        const items = itemsOf(folder);

        if (parsed.mdFileId) {
            const id = String(parsed.mdFileId);
            const item = items[id];
            if (!item || item.ext !== 'md') { return { ...miss, kind: 'md' }; }
            const md = readText(flatLayout.resolveMdFilePath(folder, id));
            if (md === null) { return { ...miss, kind: 'md' }; }
            return { url, kind: 'md', missing: false, title: item.title || extractFirstH1(md) || id, excerpt: mdExcerpt(md) };
        }
        if (parsed.canvasId) {
            const id = String(parsed.canvasId);
            const item = items[id];
            const p = /[/\\]/.test(id) ? null : safeResolveUnderDir(folder, `${id}.canvas`);
            const text = item && item.ext === 'canvas' ? readText(p) : null;
            if (text === null) { return { ...miss, kind: 'canvas' }; }
            const data = readJson(p);
            return { url, kind: 'canvas', missing: false, title: (data && typeof data.title === 'string' && data.title) || item.title || id, excerpt: '' };
        }
        if (parsed.fileId) {
            const id = String(parsed.fileId);
            const item = items[id];
            if (!item || item.ext !== 'file' || !item.filename) { return { ...miss, kind: 'file' }; }
            const p = safeResolveUnderDir(flatLayout.resolveMdFilesDir(folder), item.filename);
            if (!p || !fs.existsSync(p)) { return { ...miss, kind: 'file' }; }
            return { url, kind: 'file', missing: false, title: item.title || item.filename, excerpt: '' };
        }
        if (parsed.outFileId) {
            const outId = String(parsed.outFileId);
            const outPath = /[/\\]/.test(outId) ? null : safeResolveUnderDir(folder, `${outId}.out`);
            const data = readJson(outPath);
            const kind = parsed.pageId ? 'page' : parsed.nodeId ? 'node' : 'out';
            if (!data || typeof data !== 'object') { return { ...miss, kind }; }
            const outTitle = (typeof data.title === 'string' && data.title) || (items[outId] && items[outId].title) || outId;
            const nodes = (data.nodes && typeof data.nodes === 'object') ? data.nodes : {};
            if (parsed.pageId) {
                const pageId = String(parsed.pageId);
                const hints = { pageDir: data.pageDir, imageDir: data.imageDir, fileDir: data.fileDir };
                const pageDir = flatLayout.resolvePagesDir(outPath, undefined, hints);
                const md = readText(safeResolveUnderDir(pageDir, `${pageId}.md`));
                if (md === null) { return { ...miss, kind }; }
                const owner = Object.values(nodes).find((n: any) => n && n.pageId === pageId) as any;
                return { url, kind, missing: false, title: extractFirstH1(md) || (owner ? plainNodeText(owner.text) : '') || outTitle, excerpt: mdExcerpt(md) };
            }
            if (parsed.nodeId) {
                const node = nodes[String(parsed.nodeId)];
                if (!node) { return { ...miss, kind }; }
                return { url, kind, missing: false, title: plainNodeText(node.text) || outTitle, excerpt: outTitle };
            }
            return { url, kind, missing: false, title: outTitle, excerpt: '' };
        }
        return miss;
    });
}

/**
 * 貼り付けた 1 行をファイルの絶対パスにする（絶対パス / file:// / ~/ / 前後の引用符）。だめなら null。
 * `..` はここで正規化する（note の外へ出るパスは、照合で note の中のファイルと一致しない = null）。
 * ~/ は webview（canvas.js の looksLikePath）がパスとして送る形なので、ここでホームに展開する（~user/ は展開しない）
 */
export function canvasPasteLineToAbsPath(raw: string): string | null {
    let s = String(raw || '').trim().replace(/^["']|["']$/g, '');
    if (!s) { return null; }
    if (/^file:\/\//i.test(s)) {
        try { s = fileURLToPath(s); } catch { return null; }
    } else if (/^~[/\\]/.test(s)) {
        s = path.join(os.homedir(), s.slice(2));
    }
    if (!path.isAbsolute(s)) { return null; }
    return path.resolve(s);
}

/**
 * 同じファイルを指すか。文字のまま同じでなければ、symlink（~/Dropbox → ~/Library/CloudStorage/…・macOS の /tmp → /private/tmp）を
 * 解いて比べる（登録した note のパスと、Finder・VS Code がコピーするパスの形が違っても引く）。Windows は大文字小文字を区別しない
 * （VS Code の「パスのコピー」はドライブ名を小文字にする）。realpath は文字で一致しなかったときだけ取る
 */
function sameFilePath(a: string, b: string): boolean {
    if (a === b) { return true; }
    const key = (p: string) => (process.platform === 'win32' ? p.toLowerCase() : p);
    if (key(a) === key(b)) { return true; }
    return key(canonicalPath(a)) === key(canonicalPath(b));
}

/**
 * D8: 貼った / 落としたパスを置く形にする。path は受け取った文字のまま、同じ順で返す（webview は行と結果をこれで突き合わせる）。
 * - md・.out: 登録済みの note から引いて In-App リンクに。台帳（outline.note）の item と、その item の実体のパスがどちらも一致した
 *   ものだけ（同じ id のファイルが note の外にあっても、note の外へ出る `..` でも引かない）
 * - 画像のファイル（拡張子は viewer-target の image 群 — isImageFileName）: images を渡したときだけ、images.imageDir へ写して
 *   imageSrc（2026-12-03 追加）。読むのは普通のファイルだけ（symlink は先をたどる。先がフォルダ・FIFO 等なら読まない）・
 *   CANVAS_MAX_IMAGE_BYTES まで・中身が画像の形のものだけ（拡張子だけ画像の別のファイルを note に写さない）。名前は元のファイル名、
 *   同じ名前があれば空いた名前（上書きしない — L-20261124-same-name-copy-overwrites-dest）。CANVAS_MAX_PASTE_IMAGES 枚まで
 * - ほか（note に無いもの・無いファイル・中身が画像でないもの・上限を超えた画像）: link null（文字の付箋）
 */
export function resolveCanvasPastePaths(folders: string[], paths: string[], images?: CanvasPasteImageTarget | null): CanvasPathLink[] {
    const itemsOf = makeItemsReader();
    let prepared: boolean | null = null;   // images.prepare の答え（呼ぶのは最初の 1 枚の前だけ）
    let copied = 0;
    return paths.slice(0, CANVAS_MAX_RESOLVE).map((raw): CanvasPathLink => {
        const abs = canvasPasteLineToAbsPath(raw);
        if (!abs) { return { path: raw, link: null }; }
        const ext = path.extname(abs).toLowerCase();
        if (ext !== '.md' && ext !== '.out') {
            if (!images || !isImageFileName(abs) || copied >= CANVAS_MAX_PASTE_IMAGES) { return { path: raw, link: null }; }
            const src = readCanvasImageSource(abs);
            if ('error' in src) {
                // 無い・普通のファイルでない・中身が画像でない = 画像のファイルではない（ほかのパスと同じく文字の付箋）
                return src.error === 'not-file' || src.error === 'not-image' ? { path: raw, link: null } : { path: raw, link: null, imageError: src.error };
            }
            if (prepared === null) { prepared = images.prepare ? images.prepare() !== false : true; }
            if (!prepared) { return { path: raw, link: null, imageError: 'not-registered' }; }
            const w = writeCanvasImageBuffer(images.canvasPath, images.imageDir, src.buffer, ext.slice(1), path.basename(abs));
            if ('error' in w) { return { path: raw, link: null, imageError: 'write-failed' }; }
            copied++;
            return { path: raw, link: null, imageSrc: w.src };
        }
        const id = path.basename(abs, path.extname(abs));
        for (const folder of folders) {
            const root = path.resolve(folder);
            const item = itemsOf(folder)[id];
            if (!item || item.type !== 'file') { continue; }
            const folderName = path.basename(root);
            if (ext === '.out') {
                if ((item.ext === undefined || item.ext === 'out') && sameFilePath(path.join(root, `${id}.out`), abs)) {
                    return { path: raw, link: InAppLink.buildOutLink(folderName, id) };
                }
            } else if (item.ext === 'md' && sameFilePath(path.resolve(flatLayout.resolveMdFilePath(root, id)), abs)) {
                return { path: raw, link: InAppLink.buildMdLink(folderName, id) };
            }
        }
        return { path: raw, link: null };
    });
}

/**
 * D7: In-App リンクの先の絶対パス（新しいタブで開く用）。md / .out / canvas と、node・page はその .out。見つからなければ null。
 * file リンク（viewer）は null（呼ぶ側が通常の openLink に回す）。
 */
export function resolveCanvasLinkTargetPath(folders: string[], url: string): { filePath: string; kind: 'md' | 'out' | 'canvas' } | null {
    let parsed: any = null;
    try { parsed = InAppLink.parseFractalLink(String(url)); } catch { parsed = null; }
    if (!parsed) { return null; }
    const folder = folders.find(f => path.basename(f) === parsed.noteFolderName);
    if (!folder) { return null; }
    const exists = (p: string | null): p is string => { try { return !!p && fs.statSync(p).isFile(); } catch { return false; } };
    if (parsed.mdFileId) {
        const id = String(parsed.mdFileId).replace(/\.md$/i, '');
        const p = flatLayout.resolveMdFilePath(folder, id);
        return exists(p) && safeResolveUnderDir(folder, path.relative(folder, p)) ? { filePath: p, kind: 'md' } : null;
    }
    if (parsed.canvasId) {
        const id = String(parsed.canvasId);
        const p = /[/\\]/.test(id) ? null : safeResolveUnderDir(folder, `${id}.canvas`);
        return exists(p) ? { filePath: p, kind: 'canvas' } : null;
    }
    if (parsed.outFileId) {
        const id = String(parsed.outFileId);
        const p = /[/\\]/.test(id) ? null : safeResolveUnderDir(folder, `${id}.out`);
        return exists(p) ? { filePath: p, kind: 'out' } : null;
    }
    return null;
}

/** 画像の名前（拡張子を除く）を、保存先で安全な形にする */
function safeImageStem(fileName: unknown): string {
    const base = path.basename(String(fileName || ''));
    const stem = base.replace(/\.[^.]*$/, '').replace(/[\\/:*?"<>|#%\x00-\x1f\x7f]/g, '_').trim();
    return stem.slice(0, 80);
}

/**
 * D5: 画像（data URL）を imageDir に保存し、canvas からの相対パス（item.src）を返す。同じ名前があれば空いた名前にする（上書きしない）。
 * 失敗の理由: not-image / invalid-data-url / too-large（20MB 超）/ write-failed（呼ぶ側が知らせる）
 */
export function saveCanvasImageFile(canvasAbs: string, imageDir: string, dataUrl: unknown, fileName: unknown): { src: string } | { error: 'not-image' | 'invalid-data-url' | 'too-large' | 'write-failed'; detail?: string } {
    if (typeof dataUrl !== 'string' || !dataUrl.startsWith('data:image/')) { return { error: 'not-image' }; }
    const parsed = parseDataUrl(dataUrl);
    if (!parsed) { return { error: 'invalid-data-url' }; }
    if (parsed.buffer.length > CANVAS_MAX_IMAGE_BYTES) { return { error: 'too-large' }; }
    return writeCanvasImageBuffer(canvasAbs, imageDir, parsed.buffer, parsed.ext, fileName);
}

/** 空いた名前を探す回数の上限（同じ名前の画像がこれだけあれば諦めて write-failed） */
const MAX_IMAGE_NAME_TRIES = 10000;

/** その名前がもう使われているか（壊れた symlink も使われている — 先をたどらない） */
function pathTaken(p: string): boolean {
    try { fs.lstatSync(p); return true; } catch { return false; }
}

/**
 * 画像の中身を imageDir に新しいファイルとして書き、canvas からの相対パス（item.src）を返す（data URL の保存と画像のファイルのパスの写しの
 * 共通 — 名前の決め方を 1 つにする）。名前は fileName の stem（安全な形に）+ ext。同じ名前があれば `-1`・`-2` …。書くのは 'wx'
 * （同時に同じ名前を取られても・symlink があっても上書きしない — 取られていたら次の名前。L-20261124-same-name-copy-overwrites-dest）
 */
function writeCanvasImageBuffer(canvasAbs: string, imageDir: string, buffer: Buffer, ext: string, fileName: unknown): { src: string } | { error: 'write-failed'; detail?: string } {
    try {
        fs.mkdirSync(imageDir, { recursive: true });
        const stem = safeImageStem(fileName);
        const first = stem ? `${stem}.${ext}` : generateUniqueImageName(imageDir, ext);
        for (let i = 0; i < MAX_IMAGE_NAME_TRIES; i++) {
            const dest = path.join(imageDir, i === 0 ? first : `${stem || 'image'}-${i}.${ext}`);
            if (pathTaken(dest)) { continue; }
            try {
                fs.writeFileSync(dest, buffer, { flag: 'wx' });
            } catch (e) {
                if ((e as NodeJS.ErrnoException).code === 'EEXIST') { continue; }
                throw e;
            }
            return { src: path.relative(path.dirname(canvasAbs), dest).replace(/\\/g, '/') };
        }
        return { error: 'write-failed', detail: 'no free file name' };
    } catch (e) {
        return { error: 'write-failed', detail: e instanceof Error ? e.message : String(e) };
    }
}

/**
 * 中身が画像の形か（先頭のバイト: PNG・JPEG・GIF・WebP・BMP・AVIF・ICO。SVG は文字 — BOM・XML 宣言・コメントの後に <svg）。
 * 拡張子だけ画像の別のファイル（symlink の先の秘密の鍵など）を note の images/ に写さない
 */
function looksLikeImage(b: Buffer): boolean {
    const at = (i: number, s: string) => b.length >= i + s.length && b.toString('latin1', i, i + s.length) === s;
    if (at(0, '\x89PNG\r\n\x1a\n')) { return true; }
    if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) { return true; }
    if (at(0, 'GIF87a') || at(0, 'GIF89a')) { return true; }
    if (at(0, 'RIFF') && at(8, 'WEBP')) { return true; }
    if (at(0, 'BM') && b.length >= 18 && [12, 40, 52, 56, 64, 108, 124].indexOf(b.readUInt32LE(14)) >= 0) { return true; }
    if (at(4, 'ftyp') && /avi[fs]/.test(b.toString('latin1', 8, Math.min(b.length, 64)))) { return true; }
    if (b.length >= 6 && b[0] === 0 && b[1] === 0 && (b[2] === 1 || b[2] === 2) && b[3] === 0 && (b[4] | b[5]) !== 0) { return true; }
    const head = b.toString('utf8', 0, Math.min(b.length, 4096)).trimStart();   // trimStart は BOM（U+FEFF）も落とす
    return head.startsWith('<') && /<svg[\s>]/i.test(head);
}

/**
 * 画像のファイル（貼った / 落としたパス）を読む。普通のファイルだけ: symlink は先をたどるが、先がフォルダ・FIFO・デバイスなら読まない
 * （FIFO を開いて止まらないように O_NONBLOCK で開き、開いたものを fstat で確かめ直す）。CANVAS_MAX_IMAGE_BYTES を超えたら読み切らない
 */
function readCanvasImageSource(abs: string): { buffer: Buffer } | { error: 'not-file' | 'not-image' | 'too-large' | 'read-failed' } {
    let st: fs.Stats;
    try { st = fs.statSync(abs); } catch { return { error: 'not-file' }; }
    if (!st.isFile()) { return { error: 'not-file' }; }
    if (st.size > CANVAS_MAX_IMAGE_BYTES) { return { error: 'too-large' }; }
    let fd = -1;
    try {
        fd = fs.openSync(abs, fs.constants.O_RDONLY | (fs.constants.O_NONBLOCK || 0));
        if (!fs.fstatSync(fd).isFile()) { return { error: 'not-file' }; }
        const chunks: Buffer[] = [];
        const chunk = Buffer.allocUnsafe(64 * 1024);
        let total = 0;
        for (;;) {
            const n = fs.readSync(fd, chunk, 0, chunk.length, null);
            if (n <= 0) { break; }
            total += n;
            if (total > CANVAS_MAX_IMAGE_BYTES) { return { error: 'too-large' }; }
            chunks.push(Buffer.from(chunk.subarray(0, n)));
        }
        const data = Buffer.concat(chunks, total);
        return looksLikeImage(data) ? { buffer: data } : { error: 'not-image' };
    } catch {
        return { error: 'read-failed' };
    } finally {
        if (fd >= 0) { try { fs.closeSync(fd); } catch { /* noop */ } }
    }
}
