/**
 * notes-canvas-host — キャンバス（.canvas）の host 側の正典（spec 20261201-1713-canvas D2 / D5 / D7 / D8）。
 *
 * vscode 非依存（Notes の message handler・VS Code 単体の custom editor・Electron・unit テストが同じ関数を呼ぶ）。
 * - resolveCanvasLinks: リンクカードのタイトル・冒頭を元から引く（ファイルには持たない — D2）。元が無ければ missing:true（D7）
 * - resolveCanvasPastePaths: 貼った / 落としたファイルパスを置く形にする（D8）— md・.out は登録済みの note から引いて In-App リンク、
 *   画像のファイルは canvas の images/ へ写して item.src（2026-12-03 追加 — 写す先は呼ぶ側が渡す。D5 と同じ規則）
 * - saveCanvasImageFile: 貼った / 落とした画像（data URL）を images/ に保存し、canvas からの相対パス（item.src）を返す（D5）
 * - spec 20261207-0011-canvas-round2 D1 / D3 / D9（ファイルのカード）: saveCanvasFileData（画像でないファイルの data URL を
 *   files/ へ）・resolveCanvasPastePaths の files/ への写し（画像でないファイルのパス）・resolveCanvasFileSrc（開く前に src が
 *   files/ の中の普通のファイルかを確かめる — L-20261202-content-links-open-external）・resolveCanvasFiles（「見つかりません」の判定）。
 *   名前の決め方・'wx' で書くのは画像と同じ関数（writeNewAssetFile）。大きさの上限はツリーの添付の取り込みと同じ（CANVAS_MAX_FILE_BYTES）
 * - round2 D5: listCanvasLinkCandidates（「リンクを置く」のポップアップの候補 = その note のツリーの md・.out・canvas・添付 +
 *   .out の page + md のサブページ。絞るのは webview）。Notes の message handler と VS Code 単体の custom editor が同じ関数を呼ぶ
 * - spec 20261207-1143-canvas-icon-libraries D2: writeCanvasImageData（アイコン集の SVG / PNG の中身を images/ へ書く — 書き方は画像と同じ
 *   writeCanvasImageBuffer。集の検査・読む・名前は canvas-icon-libraries.ts）。D8: 同じ名前（とその空いた名前）で中身が同じ写しが
 *   images/ にあれば、それを使い回す（findSameCanvasImage — 書かない）
 * - spec 20261208-1211-canvas-selection-image D6: readCanvasExportImages（選んだものの書き出しに埋め込む画像を、canvas のフォルダの中の
 *   実体・中身が画像の形のものだけ data URL で返す）
 *
 * リンクは登録した全一覧の和集合で解決する（20261026-1555-fractal-notes-json#D10）。リンクの解決は読み取りだけで、outline.note は書かない
 * （NotesFileManager は構造を読むと outline.note を書き戻すことがあるので使わない。台帳から外れた canvas を戻すのは呼ぶ側 — prepare）。
 */
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { fileURLToPath } from 'url';
import * as flatLayout from './flat-layout';
import { safeResolveUnderDir } from './path-safety';
import { canonicalPath } from './linkedfd-boundary';
import { codeFenceLineFlags, extractFirstH1, headingTextOf } from './md-h1-utils';
import { parseDataUrl, generateUniqueImageName } from './data-url-image-extractor';
import { isImageFileName, isViewerTarget, VIEWER_SIZE_LIMIT } from './viewer-target';
import { extractAllAssetRefs } from './paste-asset-handler';
// eslint-disable-next-line @typescript-eslint/no-var-requires
const InAppLink = require('./inapp-link-utils');
// eslint-disable-next-line @typescript-eslint/no-var-requires
const canvasModel = require('./canvas-model');   // 正典（ファイルのカードの src の検査 — isSafeFileSrc）

/** canvas.js の 'canvasLinksResolved' の 1 件（kind: 'md'|'out'|'node'|'page'|'file'|'canvas'） */
export interface CanvasLinkInfo {
    url: string;
    title: string;
    excerpt: string;
    kind: string;
    missing: boolean;
    /**
     * ツリーの添付（kind 'file'）を Fractal のビューアで見られるか（spec 20261211-0047-canvas-sidepanel-open D1 — webview はこれが true の
     * カードにだけ「サイドパネルで開く」を出す。拡張子の表は viewer-target だけ — webview に写さない）
     */
    viewer?: boolean;
}

/**
 * spec 20261211-0047-canvas-sidepanel-open D1: Fractal のビューア（サイドパネル）で見られるか — 拡張子（viewer-target の唯一の表）と、
 * 実体の大きさ（50MB 超はビューアを開かない — VIEWER_SIZE_LIMIT。size 無し = 実体が無い・まだ分からない: 拡張子だけで決める）
 */
function viewableInSidePanel(name: string, size?: number): boolean {
    return isViewerTarget(name) !== null && !(typeof size === 'number' && size > VIEWER_SIZE_LIMIT);
}

/** 画像のファイルのパスを写せなかった理由（webview はその行を置かずに知らせる） */
export type CanvasPasteImageError = 'not-registered' | 'too-large' | 'read-failed' | 'write-failed';

/**
 * canvas.js の 'canvasPastePathsResolved' の 1 件。link も imageSrc も fileSrc も（imageError・fileError も）無い = 文字の付箋
 * （note に無いパス・無いファイル・フォルダ。files/ への写し先を渡さなければ md / .out / 画像以外も）
 */
export interface CanvasPathLink {
    path: string;
    /** md・.out の In-App リンク */
    link: string | null;
    /** 画像のファイル: canvas の images/ へ写した先（canvas からの相対パス = item.src） */
    imageSrc?: string;
    imageError?: CanvasPasteImageError;
    /** round2 D1: 画像でないファイル（と中身が画像でない画像の拡張子のファイル）: files/ へ写した先（item.src）・元の名前・バイト数 */
    fileSrc?: string;
    fileName?: string;
    fileSize?: number;
    fileError?: CanvasPasteImageError;
}

/** 画像のファイルのパスを写す先（D8 の 2026-12-03 追加。保存先の規則は D5 — 呼ぶ側が決める） */
export interface CanvasPasteImageTarget {
    /** 貼った canvas（item.src はこの dir からの相対パス） */
    canvasPath: string;
    /** 写す先（Notes = note の images/、VS Code 単体 = .out 単体と同じ規則の images/） */
    imageDir: string;
    /**
     * round2 D1: 画像でないファイルを写す先（Notes = note の files/、VS Code 単体 = .out 単体の添付と同じ規則の files/）。
     * 無ければ画像でないファイルのパスは今までどおり文字の付箋
     */
    fileDir?: string;
    /**
     * 最初の 1 つを写す前に 1 回だけ呼ぶ（Notes: 台帳から外れた canvas を戻す — ensureCanvasRegistered）。
     * false なら写さない（画像・ファイルの行は imageError / fileError 'not-registered'）。写す行が無ければ呼ばない
     */
    prepare?: () => boolean;
}

/** Notes の note（NotesFileManager — 写し先と台帳）のうち、キャンバスに貼る・置くときに使うもの */
export interface CanvasPasteNote {
    getMdImagesDirPath(): string;
    getMdFilesDirPath(): string;
    ensureCanvasRegistered(filePath: string): 'registered' | 'restored' | 'attachment' | null;
}

/**
 * Notes の note のキャンバスに貼る・置くときの写し先（Notes の画面の notesResolveCanvasPastePaths と、MCP の fractal_canvas の place の共通 —
 * 2026-12-15 レビュー 9: 同じ関数・同じ引数）: 画像 → note の images/・ほかのファイル → note の files/。最初の 1 つを写す前に、台帳から外れた
 * キャンバスを戻す（ensureCanvasRegistered — 戻せなければ写さない: not-registered）。onPrepared に戻した（'restored'）か・戻せなかった（null）かを渡す
 */
export function noteCanvasPasteTarget(note: CanvasPasteNote, canvasPath: string,
    onPrepared?: (reg: 'registered' | 'restored' | 'attachment' | null) => void): CanvasPasteImageTarget {
    return {
        canvasPath,
        imageDir: note.getMdImagesDirPath(),
        fileDir: note.getMdFilesDirPath(),
        prepare: () => {
            const reg = note.ensureCanvasRegistered(canvasPath);
            if (onPrepared) { onPrepared(reg); }
            return !!reg;
        },
    };
}

/** 一度に解決するリンク・パスの上限（webview の不具合・巨大な貼り付けで host を止めない） */
export const CANVAS_MAX_RESOLVE = 2000;
/** 画像 1 枚の上限（canvas.js の MAX_IMAGE_BYTES と同じ 20MB） */
export const CANVAS_MAX_IMAGE_BYTES = 20 * 1024 * 1024;
/** 1 回の貼り付け・D&D で写す画像のファイルの上限（host は同期で写す — 止めない。超えた行は文字の付箋のまま） */
export const CANVAS_MAX_PASTE_IMAGES = 100;
/**
 * round2 D9: ファイルのカードの実体 1 つの上限。ツリーの添付の取り込みと同じ 50MB（notes-file-panel.js の MAX_ATTACH_BYTES・
 * notes-message-handler の externalDropTooLarge。canvas.js の MAX_FILE_BYTES も同じ）。超えたら置かずに知らせる
 */
export const CANVAS_MAX_FILE_BYTES = 50 * 1024 * 1024;
/** 1 回の貼り付け・D&D で files/ へ写す画像でないファイルのパスの上限（画像と同じ数。超えた行は文字の付箋のまま） */
export const CANVAS_MAX_PASTE_FILES = 100;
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
    let skippedH1 = false;
    const rawLines = md.split(/\r?\n/);
    const fenced = codeFenceLineFlags(rawLines);   // 囲みのコードの行（正典 — md エディタの描き方と同じ）
    for (let i = 0; i < rawLines.length; i++) {
        if (fenced[i]) { continue; }
        const line = rawLines[i].trim();
        if (!line) { continue; }
        if (!skippedH1 && /^#\s/.test(line)) { skippedH1 = true; continue; }
        const isHeading = /^#{1,6}\s+/.test(line);
        const body = line.replace(/^#{1,6}\s+/, '').replace(/^[-*+]\s+/, '');
        // 見出しの行は見出しの文字（書式の印も外す — 正典 headingTextOf。md の見出しは書式ごと保存する）
        out.push(isHeading ? headingTextOf(body) : body.replace(/!\[[^\]]*\]\([^)]*\)/g, ''));
        if (out.join(' ').length >= EXCERPT_CHARS) { break; }
    }
    const s = out.join(' ').replace(/\s+/g, ' ').trim();
    return s.length > EXCERPT_CHARS ? s.slice(0, EXCERPT_CHARS) + '…' : s;
}

function plainNodeText(text: unknown): string {
    return String(text || '').replace(/<[^>]*>/g, '').replace(/\s+/g, ' ').trim();
}

/**
 * page の md の場所（.out の中身の pageDir などの hint → 正典 resolvePagesDir。pageId は safeResolveUnderDir で page の置き場に収める）。
 * resolveCanvasLinks の page（タイトル・冒頭）と resolveCanvasPageLinkPath（サイドパネルで開く — spec 20261211-0047-canvas-sidepanel-open）の共通
 */
function canvasPageMdPath(outPath: string | null, data: any, pageId: string): string | null {
    const hints = { pageDir: data.pageDir, imageDir: data.imageDir, fileDir: data.fileDir };
    return safeResolveUnderDir(flatLayout.resolvePagesDir(outPath, undefined, hints), `${pageId}.md`);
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
 * - md: 台帳の title → 先頭 H1 → id。冒頭 = 本文の最初の数行。ツリーに無い md（md のサブページ — round2 D5 の候補）は
 *   実体が note の中にあれば先頭 H1 → ファイル名（開くときの解決と同じ resolveMdFilePath — note の外へは出ない）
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
            if (item && item.ext !== 'md') { return { ...miss, kind: 'md' }; }
            const md = readText(flatLayout.resolveMdFilePath(folder, id));
            if (md === null) { return { ...miss, kind: 'md' }; }
            if (!item) { return { url, kind: 'md', missing: false, title: extractFirstH1(md) || path.basename(id), excerpt: mdExcerpt(md) }; }
            return { url, kind: 'md', missing: false, title: item.title || extractFirstH1(md) || id, excerpt: mdExcerpt(md) };
        }
        if (parsed.canvasId) {
            const id = String(parsed.canvasId);
            const item = items[id];
            const p = /[/\\]/.test(id) ? null : safeResolveUnderDir(folder, `${id}.canvas`);
            // spec 20261208-1235-canvas-as-attachment D7: ツリーに無いキャンバス（md・ノードのもの — note の直下）も引く。
            // 同じ id の別の種類の項目（md など）はキャンバスではない
            const text = !item || item.ext === 'canvas' ? readText(p) : null;
            if (text === null) { return { ...miss, kind: 'canvas' }; }
            const data = readJson(p);
            return { url, kind: 'canvas', missing: false, title: (data && typeof data.title === 'string' && data.title) || (item && item.title) || id, excerpt: '' };
        }
        if (parsed.fileId) {
            const id = String(parsed.fileId);
            const item = items[id];
            if (!item || item.ext !== 'file' || !item.filename) { return { ...miss, kind: 'file' }; }
            const p = safeResolveUnderDir(flatLayout.resolveMdFilesDir(folder), item.filename);
            // spec 20261211-0047-canvas-sidepanel-open D1: 見つからない添付も拡張子でビューアの可否を返す（開く操作は出し、押したら知らせる）
            if (!p || !fs.existsSync(p)) { return { ...miss, kind: 'file', viewer: viewableInSidePanel(String(item.filename)) }; }
            let size: number | undefined;
            try { size = fs.statSync(p).size; } catch { size = undefined; }
            return { url, kind: 'file', missing: false, title: item.title || item.filename, excerpt: '', viewer: viewableInSidePanel(String(item.filename), size) };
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
                const md = readText(canvasPageMdPath(outPath, data, pageId));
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
 * - round2 D1: images.fileDir を渡したとき、上のどれにもならない普通のファイル（画像でないファイル・中身が画像でない画像の拡張子の
 *   ファイル・note に無い md / .out）は fileDir（note の files/）へ写して fileSrc（ファイルのカード）。symlink は先をたどる
 *   （先がフォルダ・FIFO 等・名前と違う拡張子の実体なら写さない — symlinkKeepsKind）・CANVAS_MAX_FILE_BYTES まで（超えたら fileError too-large = 置かずに知らせる — D9）・
 *   名前は元のファイル名で同じ名前があれば空いた名前（'wx'）・CANVAS_MAX_PASTE_FILES 件まで。登録済みの note の canvas・ツリーの
 *   添付のパスは写さない（同じ実体の写しを作らない — ツリーのコピーの貼り付けは D11 のリンクカード）
 * - ほか（note に無いもの・無いファイル・フォルダ・上限を超えたもの。fileDir が無ければ画像でないファイルも）: link null（文字の付箋）
 */
export function resolveCanvasPastePaths(folders: string[], paths: string[], images?: CanvasPasteImageTarget | null): CanvasPathLink[] {
    const itemsOf = makeItemsReader();
    let prepared: boolean | null = null;   // images.prepare の答え（呼ぶのは最初の 1 つを写す前だけ）
    let copied = 0;
    let filesCopied = 0;
    const prepareOnce = (t: CanvasPasteImageTarget): boolean => {
        if (prepared === null) { prepared = t.prepare ? t.prepare() !== false : true; }
        return prepared;
    };
    /** 画像でないファイルを files/ へ写す（round2 D1）。写さない（fileDir が無い・上限・登録済みの項目・ファイルでない）なら null */
    const copyAsFile = (raw: string, abs: string): CanvasPathLink | null => {
        if (!images || !images.fileDir || filesCopied >= CANVAS_MAX_PASTE_FILES) { return null; }
        if (isRegisteredNoteEntity(folders, itemsOf, abs)) { return null; }
        // 名前と違う種類の実体を指す symlink（avatar.png → 秘密の鍵 など）は写さない（文字の付箋）
        if (!symlinkKeepsKind(abs)) { return null; }
        const src = readRegularFileLimited(abs, CANVAS_MAX_FILE_BYTES);
        if ('error' in src) { return src.error === 'not-file' ? null : { path: raw, link: null, fileError: src.error }; }
        if (!prepareOnce(images)) { return { path: raw, link: null, fileError: 'not-registered' }; }
        const name = path.basename(abs);
        const w = writeCanvasFileBuffer(images.canvasPath, images.fileDir, src.buffer, name);
        if ('error' in w) { return { path: raw, link: null, fileError: 'write-failed' }; }
        filesCopied++;
        return { path: raw, link: null, fileSrc: w.src, fileName: name, fileSize: src.buffer.length };
    };
    return paths.slice(0, CANVAS_MAX_RESOLVE).map((raw): CanvasPathLink => {
        const abs = canvasPasteLineToAbsPath(raw);
        if (!abs) { return { path: raw, link: null }; }
        const ext = path.extname(abs).toLowerCase();
        if (ext !== '.md' && ext !== '.out') {
            if (!isImageFileName(abs)) { return copyAsFile(raw, abs) ?? { path: raw, link: null }; }
            if (!images || copied >= CANVAS_MAX_PASTE_IMAGES) { return { path: raw, link: null }; }
            const src = readCanvasImageSource(abs);
            if ('error' in src) {
                // 中身が画像でない（拡張子だけ画像）= 画像の item にはしない（files/ を渡していればファイルのカード）。
                // 無い・普通のファイルでない = 文字の付箋
                if (src.error === 'not-image') { return copyAsFile(raw, abs) ?? { path: raw, link: null }; }
                return src.error === 'not-file' ? { path: raw, link: null } : { path: raw, link: null, imageError: src.error };
            }
            if (!prepareOnce(images)) { return { path: raw, link: null, imageError: 'not-registered' }; }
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
        // note に無い md・.out（round2 D1）: ファイルのカード（fileDir を渡したとき）
        return copyAsFile(raw, abs) ?? { path: raw, link: null };
    });
}

/**
 * round2 D1（ファイルのカードへの写し）: abs が symlink なら、その先の実体の拡張子がパスの名前の拡張子と同じとき（大文字小文字は区別しない。
 * 拡張子の無い名前は不可）だけ true。symlink でなければ true（無い・読めないは false — どのみち写さない）。
 * 貼った / 落とした名前から見えない別の種類のファイル（avatar.png → ~/.ssh/id_rsa・report.pdf → 鍵）を note の files/ に写して
 * 同期・共有の先へ出さない（画像の拡張子のパスの looksLikeImage と同じ守り。link.pdf → 報告書.pdf は写す）
 */
function symlinkKeepsKind(abs: string): boolean {
    let lst: fs.Stats;
    try { lst = fs.lstatSync(abs); } catch { return false; }
    if (!lst.isSymbolicLink()) { return true; }
    let real: string;
    try { real = fs.realpathSync(abs); } catch { return false; }
    const ext = path.extname(abs).toLowerCase();
    return ext !== '' && path.extname(real).toLowerCase() === ext;
}

/**
 * abs が登録済みの note（folders）の canvas（台帳の ext:'canvas' = <note>/<id>.canvas）か、ツリーの添付（ext:'file' の filename =
 * note の files/ の実体）か。ファイルのカードとして写さない（同じ実体の写しを files/ に作らない）ための判定
 */
function isRegisteredNoteEntity(folders: string[], itemsOf: (folder: string) => NoteItems, abs: string): boolean {
    const base = path.basename(abs);
    // 名前の比べ方（macOS・Windows は大文字小文字を区別しない）。名前が同じものだけ実体を比べる（realpath を何度も取らない）
    const fold = (s: string) => (process.platform === 'darwin' || process.platform === 'win32' ? s.normalize('NFC').toLowerCase() : s);
    const key = fold(base);
    for (const folder of folders) {
        const root = path.resolve(folder);
        const items = itemsOf(folder);
        if (/\.canvas$/i.test(base)) {
            const id = base.replace(/\.canvas$/i, '');
            const it = items[id];
            if (it && it.type === 'file' && it.ext === 'canvas' && sameFilePath(path.join(root, `${id}.canvas`), abs)) { return true; }
        }
        const filesDir = path.resolve(flatLayout.resolveMdFilesDir(root));
        for (const it of Object.values(items)) {
            if (!it || it.type !== 'file' || it.ext !== 'file' || typeof it.filename !== 'string' || !it.filename) { continue; }
            if (fold(path.basename(it.filename)) !== key) { continue; }
            const p = safeResolveUnderDir(filesDir, it.filename);
            if (p && sameFilePath(p, abs)) { return true; }
        }
    }
    return false;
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

/**
 * spec 20261211-0047-canvas-sidepanel-open D1: ツリーの添付の In-App リンク（fractal://note/{folder}/file/{id}）の実体（新しいタブ・サイド
 * パネルで開く用）。filePath = その note の files/ の中の普通のファイル（台帳の filename を safeResolveUnderDir で収める — resolveCanvasLinks の
 * file と同じ解決）・folder = リンクの note のフォルダ。file のリンクでない・note / 台帳の項目 / 実体が無い・files/ の外は null
 */
export function resolveCanvasFileLinkPath(folders: string[], url: string): { filePath: string; folder: string } | null {
    let parsed: any = null;
    try { parsed = InAppLink.parseFractalLink(String(url)); } catch { parsed = null; }
    if (!parsed || !parsed.fileId) { return null; }
    const folder = folders.find(f => path.basename(f) === parsed.noteFolderName);
    if (!folder) { return null; }
    const item = makeItemsReader()(folder)[String(parsed.fileId)];
    if (!item || item.ext !== 'file' || typeof item.filename !== 'string' || !item.filename) { return null; }
    const p = safeResolveUnderDir(flatLayout.resolveMdFilesDir(folder), item.filename);
    try { return p && fs.statSync(p).isFile() ? { filePath: p, folder } : null; } catch { return null; }
}

/**
 * spec 20261211-0047-canvas-sidepanel-open D1 / D2: page の In-App リンク（fractal://note/{folder}/{outFileId}/page/{pageId}）の md の実体
 * （サイドパネルで開く用 — 送ってきた panel のサイドパネルに開くため、host の navigateInAppLink = 見えている最初の panel に回さない）。
 * 解き方は resolveCanvasLinks の page と同じ（canvasPageMdPath）。page のリンクでない・note / .out / md の実体が無いものは null
 */
export function resolveCanvasPageLinkPath(folders: string[], url: string): string | null {
    let parsed: any = null;
    try { parsed = InAppLink.parseFractalLink(String(url)); } catch { parsed = null; }
    if (!parsed || !parsed.outFileId || !parsed.pageId) { return null; }
    const folder = folders.find(f => path.basename(f) === parsed.noteFolderName);
    if (!folder) { return null; }
    const outId = String(parsed.outFileId);
    const outPath = /[/\\]/.test(outId) ? null : safeResolveUnderDir(folder, `${outId}.out`);
    const data = readJson(outPath);
    if (!outPath || !data || typeof data !== 'object') { return null; }
    const p = canvasPageMdPath(outPath, data, String(parsed.pageId));
    try { return p && fs.statSync(p).isFile() ? p : null; } catch { return null; }
}

// ── 「リンクを置く」の候補（spec 20261207-0011-canvas-round2 D5）──

/** canvas.js の 'canvasLinkCandidates' の 1 件（webview が文字の一致だけで絞る） */
export interface CanvasLinkCandidate {
    /** In-App リンク（fractal://…）= 置くリンクカードの link */
    url: string;
    /** 出す名前（md・.out・canvas・添付 = 台帳の名前 / .out の page = node の文字 / md のサブページ = 先頭の H1 → ファイル名） */
    title: string;
    /** 'page' = .out の page、'subpage' = md のサブページ（リンクは md の In-App リンク） */
    kind: 'md' | 'out' | 'canvas' | 'file' | 'page' | 'subpage';
    /** サブページ（.out の page・md のサブページ）か —「サブページも含める」を外すと webview は出さない */
    sub: boolean;
    /** サブページの親の名前（.out の title・親の md の名前）。ツリーの項目は '' */
    context: string;
}

/**
 * 候補の上限（D5: 数千件でも webview が 100ms 以内に絞れる数。1 件はおよそ 200 バイト — 5000 件で 1MB の message）。
 * 超えた分は出さない（ツリーの順で先に来たものを残す）
 */
export const CANVAS_MAX_LINK_CANDIDATES = 5000;
/** サブページ・page を探すために読む md・.out の大きさの上限（超えたファイルは項目だけ出し、中は探さない — ポップアップを止めない） */
const CANDIDATE_SCAN_MAX_BYTES = 8 * 1024 * 1024;
/** md のサブページをたどる深さの上限（循環は訪れた md で止める。これは深すぎる鎖の番人） */
const MAX_SUBPAGE_DEPTH = 32;

/** 普通のファイルの中身（maxBytes を超える・読めないものは null） */
function readTextLimited(p: string | null, maxBytes: number): string | null {
    if (!p) { return null; }
    try {
        const st = fs.statSync(p);
        if (!st.isFile() || st.size > maxBytes) { return null; }
        return fs.readFileSync(p, 'utf8');
    } catch { return null; }
}

/** abs が root（note のフォルダ）の中か（root そのものは含まない） */
function isInsideDir(root: string, abs: string): boolean {
    const rel = path.relative(root, abs);
    return !!rel && !rel.startsWith('..') && !path.isAbsolute(rel);
}

/**
 * md の本文のサブページのリンク（`[[名前]](x.md)` — 正典 extractAllAssetRefs の isSubpage）の先を、md の dir から解いた note の中の
 * 実在する .md の絶対パスにする。生の URL と decode した URL の両方を試す（`my%20page.md`・`my page.md`）。note の外（`..`・絶対パス）・
 * 無いファイルは null
 */
function resolveSubpageRef(root: string, mdDir: string, url: string): string | null {
    const tries = [url];
    try { const d = decodeURIComponent(url); if (d !== url) { tries.push(d); } } catch { /* 生の URL だけ */ }
    for (const u of tries) {
        if (!/\.md$/.test(u) || path.isAbsolute(u) || /^[a-zA-Z]:[/\\]/.test(u)) { continue; }
        const abs = path.resolve(mdDir, u);
        if (!isInsideDir(root, abs)) { continue; }
        try { if (fs.statSync(abs).isFile()) { return abs; } } catch { /* 次を試す */ }
    }
    return null;
}

/**
 * round2 D5: 「リンクを置く」のポップアップの候補。noteFolder（その canvas の note）のツリーの順（rootIds → フォルダの childIds）に
 * - md（ext 'md'）・.out（ext 'out' / 省略）・canvas（ext 'canvas'）・添付（ext 'file'）= ツリーの項目（sub:false）
 * - .out の page（node.pageId — node の木の順）= page の In-App リンク。名前は node の文字（無ければ page md の H1）、context は .out の title
 * - md のサブページ（本文の `[[ ]]` のリンクの先の note の中の md。サブページのサブページもたどる）= md の In-App リンク
 *   （id = note からの相対パス — 開くときの resolveMdFilePath と同じ解決）。名前は先頭の H1 → ファイル名、context は親の md の名前
 * を返す。excludePath（開いている canvas 自身）は出さない。同じリンクは 1 回だけ（ツリーにある md はサブページとして重ねない）。
 * フォルダへの参照（ext 'folder'）・この版が知らない種類（tree-item-kinds）はリンクにできないので出さない。
 * 読み取りだけ（outline.note は書かない）。opts.structure を渡せばそれを台帳として使う（Notes は NotesFileManager の今の構造）。
 * 上限は CANVAS_MAX_LINK_CANDIDATES 件
 */
export function listCanvasLinkCandidates(noteFolder: string, opts?: { structure?: unknown; excludePath?: string | null }): CanvasLinkCandidate[] {
    const root = path.resolve(noteFolder);
    const folderName = path.basename(root);
    const s: any = opts && opts.structure && typeof opts.structure === 'object' ? opts.structure : readJson(path.join(root, 'outline.note'));
    const items: Record<string, any> = s && s.items && typeof s.items === 'object' ? s.items : {};
    const exclude = opts && opts.excludePath ? path.resolve(opts.excludePath) : null;
    const out: CanvasLinkCandidate[] = [];
    const seenUrl = new Set<string>();
    const full = () => out.length >= CANVAS_MAX_LINK_CANDIDATES;
    const push = (c: CanvasLinkCandidate): void => {
        if (full() || seenUrl.has(c.url)) { return; }
        seenUrl.add(c.url);
        out.push(c);
    };
    const str = (v: unknown) => (typeof v === 'string' ? v : '');
    // ツリーにある md の実体（サブページとして重ねて出さない）
    const treeMd = new Set<string>();
    for (const [id, it] of Object.entries(items)) {
        if (it && it.type === 'file' && it.ext === 'md') { treeMd.add(path.resolve(flatLayout.resolveMdFilePath(root, id))); }
    }
    const scannedMd = new Set<string>();

    /** md（abs）の本文のサブページを出す（深さ優先 — 親のすぐ後ろに並ぶ） */
    const addSubpages = (mdAbs: string, body: string | null, parentTitle: string, depth: number): void => {
        const key = path.resolve(mdAbs);
        if (body === null || depth > MAX_SUBPAGE_DEPTH || scannedMd.has(key)) { return; }
        scannedMd.add(key);
        for (const ref of extractAllAssetRefs(body).mdLinkRefs) {
            if (full()) { return; }
            if (!ref.isSubpage) { continue; }
            const target = resolveSubpageRef(root, path.dirname(key), ref.url);
            if (!target || treeMd.has(target)) { continue; }
            const id = path.relative(root, target).split(path.sep).join('/').replace(/\.md$/, '');
            const text = readTextLimited(target, CANDIDATE_SCAN_MAX_BYTES);
            const title = (text !== null ? extractFirstH1(text) : '') || path.basename(id);
            push({ url: InAppLink.buildMdLink(folderName, id), title, kind: 'subpage', sub: true, context: parentTitle });
            addSubpages(target, text, title, depth + 1);
        }
    };

    const addOut = (id: string, it: any): void => {
        const outPath = /[/\\]/.test(id) ? null : safeResolveUnderDir(root, `${id}.out`);
        const text = readTextLimited(outPath, CANDIDATE_SCAN_MAX_BYTES);
        let data: any = null;
        if (text !== null) { try { data = JSON.parse(text); } catch { data = null; } }
        const outTitle = (data && typeof data.title === 'string' && data.title) || str(it.title) || id;
        push({ url: InAppLink.buildOutLink(folderName, id), title: outTitle, kind: 'out', sub: false, context: '' });
        const nodes = data && data.nodes && typeof data.nodes === 'object' ? data.nodes : null;
        if (!nodes) { return; }
        // node の木の順（rootIds → children）。木から外れた node は後ろに（読める形でない .out も page は出す）
        const order: string[] = [];
        const seenNode = new Set<string>();
        const visit = (ids: unknown): void => {
            if (!Array.isArray(ids)) { return; }
            for (const raw of ids) {
                const nid = String(raw);
                if (seenNode.has(nid) || !nodes[nid]) { continue; }
                seenNode.add(nid);
                order.push(nid);
                visit(nodes[nid].children);
            }
        };
        visit(data.rootIds);
        for (const nid of Object.keys(nodes)) { if (!seenNode.has(nid)) { order.push(nid); } }
        for (const nid of order) {
            if (full()) { return; }
            const n = nodes[nid];
            if (!n || typeof n.pageId !== 'string' || !n.pageId || n.isPage === false) { continue; }
            let title = plainNodeText(n.text);
            if (!title && outPath) {
                const pageDir = flatLayout.resolvePagesDir(outPath, undefined, { pageDir: data.pageDir, imageDir: data.imageDir, fileDir: data.fileDir });
                const md = readTextLimited(safeResolveUnderDir(pageDir, `${n.pageId}.md`), CANDIDATE_SCAN_MAX_BYTES);
                title = (md !== null ? extractFirstH1(md) : '') || '';
            }
            push({ url: InAppLink.buildPageLink(folderName, id, n.pageId), title: title || outTitle, kind: 'page', sub: true, context: outTitle });
        }
    };

    const visited = new Set<string>();
    const walk = (ids: unknown): void => {
        if (!Array.isArray(ids)) { return; }
        for (const raw of ids) {
            if (full()) { return; }
            const id = String(raw);
            if (visited.has(id)) { continue; }
            visited.add(id);
            const it = items[id];
            if (!it || typeof it !== 'object') { continue; }
            if (it.type === 'folder') { walk(it.childIds); continue; }
            if (it.type !== 'file') { continue; }
            const ext = it.ext === undefined || it.ext === null ? 'out' : it.ext;
            if (ext === 'md') {
                const title = str(it.title) || id;
                push({ url: InAppLink.buildMdLink(folderName, id), title, kind: 'md', sub: false, context: '' });
                const mdAbs = flatLayout.resolveMdFilePath(root, id);
                addSubpages(mdAbs, readTextLimited(mdAbs, CANDIDATE_SCAN_MAX_BYTES), title, 0);
            } else if (ext === 'out') {
                addOut(id, it);
            } else if (ext === 'canvas') {
                const p = /[/\\]/.test(id) ? null : safeResolveUnderDir(root, `${id}.canvas`);
                if (exclude && p && sameFilePath(path.resolve(p), exclude)) { continue; }
                push({ url: InAppLink.buildCanvasLink(folderName, id), title: str(it.title) || id, kind: 'canvas', sub: false, context: '' });
            } else if (ext === 'file') {
                push({ url: InAppLink.buildFileLink(folderName, id), title: str(it.title) || str(it.filename) || id, kind: 'file', sub: false, context: '' });
            }
            // 'folder'（note の外のフォルダへの参照）・知らない種類は In-App リンクにできない
        }
    };
    walk(s && s.rootIds);
    return out;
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
 * 中身を dir に新しいファイルとして書き、canvas からの相対パス（item.src）を返す（画像とファイルのカードの共通 — 書き方を 1 つにする）。
 * 名前は nameAt(0)・nameAt(1) … の順に空いたもの。書くのは 'wx'（同時に同じ名前を取られても・symlink があっても上書きしない —
 * 取られていたら次の名前。L-20261124-same-name-copy-overwrites-dest）
 */
function writeNewAssetFile(canvasAbs: string, dir: string, buffer: Buffer, nameAt: (i: number) => string): { src: string } | { error: 'write-failed'; detail?: string } {
    try {
        fs.mkdirSync(dir, { recursive: true });
        for (let i = 0; i < MAX_IMAGE_NAME_TRIES; i++) {
            const dest = path.join(dir, nameAt(i));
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
 * 画像の中身を imageDir に新しいファイルとして書き、canvas からの相対パス（item.src）を返す（data URL の保存と画像のファイルのパスの写しの
 * 共通 — 名前の決め方を 1 つにする）。名前は fileName の stem（安全な形に）+ ext。同じ名前があれば `-1`・`-2` …（writeNewAssetFile）
 */
function writeCanvasImageBuffer(canvasAbs: string, imageDir: string, buffer: Buffer, ext: string, fileName: unknown): { src: string } | { error: 'write-failed'; detail?: string } {
    const stem = safeImageStem(fileName);
    return writeNewAssetFile(canvasAbs, imageDir, buffer, (i) => canvasImageNameAt(imageDir, stem, ext, i));
}

/**
 * writeCanvasImageBuffer が i 回目に試す名前（0 = 元の名前 stem.ext・1 から stem-1.ext・stem-2.ext …。stem が空なら 0 は imageDir で
 * 空いた名前・1 から image-1.ext …）。逆向き（名前 → i）は canvasImageNameIndex
 */
function canvasImageNameAt(imageDir: string, stem: string, ext: string, i: number): string {
    return i === 0 ? (stem ? `${stem}.${ext}` : generateUniqueImageName(imageDir, ext)) : `${stem || 'image'}-${i}.${ext}`;
}

/**
 * spec 20261207-1143-canvas-icon-libraries D8: name が、stem（空でない — 元の名前のある画像）の画像に writeCanvasImageBuffer が付ける名前
 * （canvasImageNameAt — stem.ext = 0・stem-1.ext = 1 …。番号は MAX_IMAGE_NAME_TRIES 未満・頭に 0 を付けない）なら、その番号。違えば -1
 */
function canvasImageNameIndex(name: string, stem: string, ext: string): number {
    const tail = `.${ext}`;
    if (!stem || !name.endsWith(tail)) { return -1; }
    const body = name.slice(0, name.length - tail.length);
    if (body === stem) { return 0; }
    if (!body.startsWith(`${stem}-`)) { return -1; }
    const n = body.slice(stem.length + 1);
    if (!/^[1-9][0-9]*$/.test(n)) { return -1; }
    const i = Number(n);
    return i < MAX_IMAGE_NAME_TRIES ? i : -1;
}

/** ファイルのカードの実体の名前の stem の上限（UTF-8 のバイト数。`-1234` と拡張子を足しても 255 バイトに収める） */
const MAX_FILE_STEM_BYTES = 180;

/**
 * round2 D1: ファイルの名前を保存先で安全な形の stem と拡張子に分ける（区切り・Windows で使えない文字・# %・制御文字は _、
 * 先頭の点（隠しファイル・`..`）は落とす、stem は MAX_FILE_STEM_BYTES まで。stem が空なら 'file'）
 */
function safeFileNameParts(fileName: unknown): { stem: string; ext: string } {
    const parts = String(fileName || '').split(/[\\/]/);
    const base = (parts[parts.length - 1] || '').trim();
    const dot = base.lastIndexOf('.');
    const hasExt = dot > 0 && dot < base.length - 1;
    const bad = /[\\/:*?"<>|#%\x00-\x1f\x7f]/g;
    let stem = (hasExt ? base.slice(0, dot) : base).replace(bad, '_').replace(/^\.+/, '').replace(/[.\s]+$/, '').trim();
    const ext = hasExt ? base.slice(dot + 1).replace(/[^A-Za-z0-9_-]/g, '').slice(0, 16) : '';
    if (Buffer.byteLength(stem, 'utf8') > MAX_FILE_STEM_BYTES) {
        const cps = Array.from(stem);
        while (cps.length && Buffer.byteLength(cps.join(''), 'utf8') > MAX_FILE_STEM_BYTES) { cps.pop(); }
        stem = cps.join('');
    }
    return { stem: stem || 'file', ext };
}

/** round2 D1: ファイルのカードの中身を fileDir（note の files/）に新しいファイルとして書く（名前は元のファイル名 — 同じ名前があれば `-1` …） */
function writeCanvasFileBuffer(canvasAbs: string, fileDir: string, buffer: Buffer, fileName: unknown): { src: string } | { error: 'write-failed'; detail?: string } {
    const { stem, ext } = safeFileNameParts(fileName);
    return writeNewAssetFile(canvasAbs, fileDir, buffer, (i) => (i === 0 ? stem : `${stem}-${i}`) + (ext ? `.${ext}` : ''));
}

/** ファイルのカードに出す名前（置いたときのファイル名 — 表示だけ。区切りの前・制御文字は落とす。無ければ ''） */
function displayFileName(fileName: unknown): string {
    const parts = String(fileName || '').split(/[\\/]/);
    return (parts[parts.length - 1] || '').replace(/[\x00-\x1f\x7f]/g, '').trim().slice(0, 255);
}

/**
 * base64 の data URL（`data:<type>;base64,<中身>`）を読む。大きさは maxBytes まで（decode の前に文字の長さで見積もる —
 * 大きすぎる中身を decode しない）。base64 でない・形が違うものは invalid-data-url
 */
function decodeBase64DataUrl(dataUrl: unknown, maxBytes: number): { buffer: Buffer } | { error: 'invalid-data-url' | 'too-large' } {
    if (typeof dataUrl !== 'string' || !dataUrl.startsWith('data:')) { return { error: 'invalid-data-url' }; }
    const comma = dataUrl.indexOf(',');
    if (comma < 0 || !/;base64$/i.test(dataUrl.slice(5, comma))) { return { error: 'invalid-data-url' }; }
    if (Math.floor((dataUrl.length - comma - 1) * 3 / 4) > maxBytes + 2) { return { error: 'too-large' }; }
    const b64 = dataUrl.slice(comma + 1);
    if (!/^[A-Za-z0-9+/]*={0,2}$/.test(b64)) { return { error: 'invalid-data-url' }; }
    const buffer = Buffer.from(b64, 'base64');
    if (buffer.length > maxBytes) { return { error: 'too-large' }; }
    return { buffer };
}

/**
 * round2 D1 / D9: 貼った / 落とした / 選んだ画像でないファイル（data URL）を fileDir（Notes = note の files/、VS Code 単体 = .out 単体の
 * 添付と同じ規則の files/）に保存し、ファイルのカードの { src（canvas からの相対パス）, name（元のファイル名）, size } を返す。
 * 同じ名前があれば空いた名前（上書きしない）。CANVAS_MAX_FILE_BYTES（ツリーの添付の取り込みと同じ）を超えたら too-large（置かずに知らせる）
 */
export function saveCanvasFileData(canvasAbs: string, fileDir: string, dataUrl: unknown, fileName: unknown): { src: string; name: string; size: number } | { error: 'invalid-data-url' | 'too-large' | 'write-failed'; detail?: string } {
    const d = decodeBase64DataUrl(dataUrl, CANVAS_MAX_FILE_BYTES);
    if ('error' in d) { return d; }
    const name = displayFileName(fileName);
    const w = writeCanvasFileBuffer(canvasAbs, fileDir, d.buffer, name);
    if ('error' in w) { return w; }
    return { src: w.src, name: name || path.basename(w.src), size: d.buffer.length };
}

/**
 * round2 D3: ファイルのカードの src を開ける実体（絶対パス）にする。canvas の dir から解き、正典 canvas-model.isSafeFileSrc（`..`・絶対パス・
 * スキームを含まない）を通り、fileDirs（note の files/）の中（files/ そのものは不可）の普通のファイル（フォルダ — .app など — は不可。
 * symlink は先をたどる）だけ。どれかに当たらなければ null（開かない・「見つかりません」— L-20261202-content-links-open-external）
 */
export function resolveCanvasFileSrc(canvasAbs: string, fileDirs: string[], src: unknown): string | null {
    const r = classifyCanvasFileSrc(canvasAbs, fileDirs, src);
    return r.status === 'ok' ? r.abs : null;
}

/**
 * resolveCanvasFileSrc の判定を理由つきで返す（同じ正典 — MCP の fractal_get・doctor が「開くか」と「なぜ開かないか」を Fractal と
 * 同じ判定で出す — L-20261027-mcp-mirror-drift）。unsafe = isSafeFileSrc を通らない・outside = fileDirs の外（files/ そのものも）・
 * missing = fileDirs の中だが普通のファイルが無い（abs はそのパス）・ok = 開ける（abs = 実体）
 */
export function classifyCanvasFileSrc(canvasAbs: string, fileDirs: string[], src: unknown):
    { status: 'ok'; abs: string } | { status: 'missing'; abs: string } | { status: 'unsafe' } | { status: 'outside' } {
    if (!canvasModel.isSafeFileSrc(src)) { return { status: 'unsafe' }; }
    const abs = path.resolve(path.dirname(canvasAbs), String(src));
    const inside = fileDirs.some((d) => {
        const rel = path.relative(path.resolve(d), abs);
        return !!rel && !rel.startsWith('..') && !path.isAbsolute(rel);
    });
    if (!inside) { return { status: 'outside' }; }
    let isFile = false;
    try { isFile = fs.statSync(abs).isFile(); } catch { isFile = false; }
    return isFile ? { status: 'ok', abs } : { status: 'missing', abs };
}

/**
 * round2 D1: ファイルのカードの実体があるか（webview の「見つかりません」）。開けない src（resolveCanvasFileSrc が null）も missing。
 * spec 20261211-0047-canvas-sidepanel-open D1: viewer = Fractal のビューア（サイドパネル）で見られるか（webview はこれが true のカードに
 * だけ「サイドパネルで開く」を出す。見つからないものも拡張子で決める — 開く操作は出し、押したら host が知らせる）
 */
export function resolveCanvasFiles(canvasAbs: string, fileDirs: string[], srcs: unknown[]): Array<{ src: string; missing: boolean; size?: number; viewer: boolean }> {
    return srcs.slice(0, CANVAS_MAX_RESOLVE).filter((s): s is string => typeof s === 'string').map((src) => {
        const abs = resolveCanvasFileSrc(canvasAbs, fileDirs, src);
        if (!abs) { return { src, missing: true, viewer: viewableInSidePanel(src) }; }
        try {
            const size = fs.statSync(abs).size;
            return { src, missing: false, size, viewer: viewableInSidePanel(abs, size) };
        } catch { return { src, missing: true, viewer: viewableInSidePanel(src) }; }
    });
}

/**
 * 中身が画像の形か（先頭のバイト: PNG・JPEG・GIF・WebP・BMP・AVIF・ICO。SVG は文字 — BOM・XML 宣言・コメントの後に <svg）。
 * 拡張子だけ画像の別のファイル（symlink の先の秘密の鍵など）を note の images/ に写さない
 */
function looksLikeImage(b: Buffer): boolean {
    return imageKindOf(b) !== null;
}

/**
 * 中身の画像の形（looksLikeImage の判定 — 'png' | 'jpeg' | 'gif' | 'webp' | 'bmp' | 'avif' | 'ico' | 'svg'）。画像の形でなければ null。
 * アイコン集の見本の画像（spec 20261207-1143-canvas-icon-libraries — canvas-icon-libraries.readCanvasIconThumbs）も同じ判定
 */
export function imageKindOf(b: Buffer): string | null {
    const at = (i: number, s: string) => b.length >= i + s.length && b.toString('latin1', i, i + s.length) === s;
    if (at(0, '\x89PNG\r\n\x1a\n')) { return 'png'; }
    if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) { return 'jpeg'; }
    if (at(0, 'GIF87a') || at(0, 'GIF89a')) { return 'gif'; }
    if (at(0, 'RIFF') && at(8, 'WEBP')) { return 'webp'; }
    if (at(0, 'BM') && b.length >= 18 && [12, 40, 52, 56, 64, 108, 124].indexOf(b.readUInt32LE(14)) >= 0) { return 'bmp'; }
    if (at(4, 'ftyp') && /avi[fs]/.test(b.toString('latin1', 8, Math.min(b.length, 64)))) { return 'avif'; }
    if (b.length >= 6 && b[0] === 0 && b[1] === 0 && (b[2] === 1 || b[2] === 2) && b[3] === 0 && (b[4] | b[5]) !== 0) { return 'ico'; }
    const head = b.toString('utf8', 0, Math.min(b.length, 4096)).trimStart();   // trimStart は BOM（U+FEFF）も落とす
    return head.startsWith('<') && /<svg[\s>]/i.test(head) ? 'svg' : null;
}

// ── 画像の元の大きさ（spec 20261215-1541-mcp-canvas-write D1 の 2026-12-15 の改め — MCP の place の画像の大きさ）──
//   画面（webview）は貼った・置いた画像を読み込んで naturalWidth / naturalHeight を正典 CanvasModel.imageItemSize に渡す。MCP の fractal_canvas は
//   画像を描けないので、ファイルの頭から同じ値（Chromium の naturalWidth / naturalHeight — 2026-12-15 に Chromium で確かめた決め方）を読み、同じ関数に
//   渡す（canvas-mcp-write.spec.ts の MCW-AC-1 が、同じファイルを本物の画面で読んだ値と比べる）

/** Chromium が SVG の長さを丸めずに持てる上限（これより大きい width / height は上限になる — 2026-12-15 に確かめた値） */
const SVG_MAX_LENGTH = 33554428;
/** SVG の名前空間（一番外の要素の名前空間がこれでなければ Chromium は SVG として描かない — onerror） */
const SVG_NS = 'http://www.w3.org/2000/svg';
/** 大きさの決まらない SVG の既定の大きさ（CSS の既定の object の大きさ — 300 × 150） */
const SVG_DEFAULT_SIZE = { w: 300, h: 150 };

/**
 * 画像の元の大きさ（px）— 画面が読み込んだ画像の naturalWidth / naturalHeight と同じ決め方（Chromium）。中身は描かず、ファイルの頭を読む:
 *  - PNG: IHDR。最初の IDAT より前の eXIf の向き 5〜8 は縦横を入れ替える
 *  - JPEG: SOS より前の最初の SOFn。SOS より前の最初の Exif（APP1）の IFD0 の向き（SHORT 1 つ）が 5〜8 なら入れ替える（その Exif に向きが
 *    無ければ入れ替えない — 次の Exif は見ない）。解像度（dpi）では変えない
 *  - GIF: 論理画面と最初の画像（左上 + 大きさ）の大きい方
 *  - WebP: VP8X の canvas・VP8 のフレーム・VP8L の大きさ（Exif の向きは使わない）
 *  - SVG: 整形式の XML の一番外の svg 要素（SVG の名前空間）の width / height（CSS の長さ — 単位なし・px・in・cm・mm・Q・pt・pc・em / rem（16px、
 *    font-size の px があればそれ）。% と形の違う値は無いのと同じ、vw などの画面の大きさの単位は 0、負は 0）と viewBox の縦横比
 *    （preserveAspectRatio="none" なら縦横比なし — 幅と高さの両方が無ければ 300 × 150）。足りない所は既定の大きさ 300 × 150 から（CSS の既定の
 *    大きさの決め方 — 縦横比があれば、無い方を縦横比から・両方無ければ 300 × 150 に収まる大きさ）。四捨五入
 * 読めない（ほかの形・壊れた・閉じていない・整形式でない SVG・文字の形で決まる単位 ex / ch / lh / cap・calc()・DTD の実体）は null（呼ぶ側は
 * 既定の大きさ — imageItemSize(0, 0) = 240 × 180。画面も読めない画像は既定の大きさ）。0 を含む大きさも返す（imageItemSize が既定の大きさにする）
 */
export function imageNaturalSize(b: Buffer): { w: number; h: number } | null {
    try {
        const kind = imageKindOf(b);
        if (kind === 'png') { return pngNaturalSize(b); }
        if (kind === 'jpeg') { return jpegNaturalSize(b); }
        if (kind === 'gif') { return gifNaturalSize(b); }
        if (kind === 'webp') { return webpNaturalSize(b); }
        if (kind === 'svg') { return svgNaturalSize(b); }
    } catch {
        return null;
    }
    return null;
}

/** 縦横を入れ替える Exif の向き（5〜8 — 90° 回す・裏返して回す） */
function swapsAxes(orientation: number): boolean { return orientation >= 5 && orientation <= 8; }

/** TIFF（Exif の中身）の IFD0 の向き（0x0112 — 型 SHORT・数 1 のものだけ。1〜8 のほかは 1）。無い・読めないは 1 */
function exifOrientation(t: Buffer): number {
    if (t.length < 8) { return 1; }
    const order = t.toString('latin1', 0, 2);
    if (order !== 'II' && order !== 'MM') { return 1; }
    const le = order === 'II';
    const u16 = (o: number) => (le ? t.readUInt16LE(o) : t.readUInt16BE(o));
    const u32 = (o: number) => (le ? t.readUInt32LE(o) : t.readUInt32BE(o));
    if (u16(2) !== 42) { return 1; }
    const ifd = u32(4);
    if (ifd + 2 > t.length) { return 1; }
    const n = u16(ifd);
    for (let i = 0; i < n; i++) {
        const e = ifd + 2 + i * 12;
        if (e + 12 > t.length) { break; }
        if (u16(e) === 0x0112 && u16(e + 2) === 3 && u32(e + 4) === 1) {
            const v = u16(e + 8);
            return v >= 1 && v <= 8 ? v : 1;
        }
    }
    return 1;
}

function pngNaturalSize(b: Buffer): { w: number; h: number } | null {
    if (b.length < 24 || b.toString('latin1', 12, 16) !== 'IHDR') { return null; }
    const w = b.readUInt32BE(16), h = b.readUInt32BE(20);
    if (!w || !h) { return null; }
    let orientation = 1;
    for (let p = 8; p + 8 <= b.length;) {
        const len = b.readUInt32BE(p), type = b.toString('latin1', p + 4, p + 8);
        if (type === 'IDAT' || p + 12 + len > b.length) { break; }
        if (type === 'eXIf') { orientation = exifOrientation(b.subarray(p + 8, p + 8 + len)); break; }
        p += 12 + len;
    }
    return swapsAxes(orientation) ? { w: h, h: w } : { w, h };
}

function jpegNaturalSize(b: Buffer): { w: number; h: number } | null {
    let size: { w: number; h: number } | null = null, orientation = 0;   // 0 = Exif をまだ見ていない
    let p = 2;
    while (p + 4 <= b.length) {
        if (b[p] !== 0xff) { return null; }
        const m = b[p + 1];
        if (m === 0xff) { p++; continue; }   // 埋める 0xff
        if (m === 0xd8 || m === 0x01 || (m >= 0xd0 && m <= 0xd7)) { p += 2; continue; }   // 長さの無い印
        if (m === 0xda || m === 0xd9) { break; }   // SOS（この後は画素）・EOI
        const len = b.readUInt16BE(p + 2);
        if (len < 2 || p + 2 + len > b.length) { return null; }
        const seg = b.subarray(p + 4, p + 2 + len);
        if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) {
            if (!size && seg.length >= 5) { size = { w: seg.readUInt16BE(3), h: seg.readUInt16BE(1) }; }
        } else if (m === 0xe1 && orientation === 0 && seg.length >= 6 && seg.toString('latin1', 0, 6) === 'Exif\0\0') {
            orientation = exifOrientation(seg.subarray(6));
        }
        p += 2 + len;
    }
    if (!size || !size.w || !size.h) { return null; }
    return swapsAxes(orientation) ? { w: size.h, h: size.w } : size;
}

function gifNaturalSize(b: Buffer): { w: number; h: number } | null {
    if (b.length < 13) { return null; }
    const sw = b.readUInt16LE(6), sh = b.readUInt16LE(8), flags = b[10];
    let p = 13 + ((flags & 0x80) ? 3 * (1 << ((flags & 7) + 1)) : 0);
    while (p < b.length) {
        const c = b[p];
        if (c === 0x2c) {   // 最初の画像（左上・大きさ）
            if (p + 9 > b.length) { return null; }
            const w = Math.max(sw, b.readUInt16LE(p + 1) + b.readUInt16LE(p + 5)), h = Math.max(sh, b.readUInt16LE(p + 3) + b.readUInt16LE(p + 7));
            return w && h ? { w, h } : null;
        }
        if (c !== 0x21) { return null; }   // 画像の前の終わり・壊れた並び
        p += 2;   // 拡張の印と種類 → 区切りのブロック（長さ 0 で終わる）
        for (;;) {
            if (p >= b.length) { return null; }
            const n = b[p];
            p += 1 + n;
            if (n === 0) { break; }
        }
    }
    return null;
}

function webpNaturalSize(b: Buffer): { w: number; h: number } | null {
    if (b.length < 30) { return null; }
    const type = b.toString('latin1', 12, 16);
    if (type === 'VP8X') { return { w: b.readUIntLE(24, 3) + 1, h: b.readUIntLE(27, 3) + 1 }; }
    if (type === 'VP8 ') {
        if (b[23] !== 0x9d || b[24] !== 0x01 || b[25] !== 0x2a) { return null; }
        const w = b.readUInt16LE(26) & 0x3fff, h = b.readUInt16LE(28) & 0x3fff;
        return w && h ? { w, h } : null;
    }
    if (type === 'VP8L') {
        if (b[20] !== 0x2f) { return null; }
        const bits = b.readUInt32LE(21);
        return { w: (bits & 0x3fff) + 1, h: ((bits >>> 14) & 0x3fff) + 1 };
    }
    return null;
}

// SVG（XML）を読む — 整形式でない（Chromium が onerror にする）ものは null

const XML_WS = ' \t\r\n';
const SVG_NUMBER = /[+-]?(?:\d+(?:\.\d+)?|\.\d+)(?:[eE][+-]?\d+)?/y;

/** 文字・属性の値の & が、決まった実体（lt gt amp quot apos）か文字参照だけか（DTD の実体は読まない — false） */
function xmlRefsOk(s: string): boolean {
    for (let i = s.indexOf('&'); i >= 0; i = s.indexOf('&', i + 1)) {
        if (!/^&(?:lt|gt|amp|quot|apos|#[0-9]+|#x[0-9a-fA-F]+);/.test(s.slice(i, i + 40))) { return false; }
    }
    return true;
}

/** 属性の値の参照を文字に・空白（タブ・改行）を空白に（XML の属性の値の正規化） */
function xmlAttrValue(raw: string): string {
    return raw.replace(/&(lt|gt|amp|quot|apos|#[0-9]+|#x[0-9a-fA-F]+);/g, (_m, r: string) => {
        if (r[0] === '#') { return String.fromCodePoint(r[1] === 'x' ? parseInt(r.slice(2), 16) : parseInt(r.slice(1), 10)); }
        return ({ lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" } as Record<string, string>)[r];
    }).replace(/[\t\r\n]/g, ' ');
}

/** s の p の開きタグ（`<名前 属性…>` / `/>`）を読む。読めなければ null。end = タグの次の位置 */
function xmlStartTag(s: string, p: number): { name: string; attrs: Map<string, string>; end: number; empty: boolean } | null {
    const nm = /[^\s/>=<]+/y;
    nm.lastIndex = p + 1;
    const n = nm.exec(s);
    if (!n) { return null; }
    let q = nm.lastIndex;
    const attrs = new Map<string, string>();
    for (;;) {
        const before = q;
        while (q < s.length && XML_WS.includes(s[q])) { q++; }
        if (q >= s.length) { return null; }
        if (s[q] === '>') { return { name: n[0], attrs, end: q + 1, empty: false }; }
        if (s.startsWith('/>', q)) { return { name: n[0], attrs, end: q + 2, empty: true }; }
        if (q === before) { return null; }   // 属性の前には空白が要る
        const an = /[^\s=/>"'<]+/y;
        an.lastIndex = q;
        const a = an.exec(s);
        if (!a) { return null; }
        q = an.lastIndex;
        while (q < s.length && XML_WS.includes(s[q])) { q++; }
        if (s[q] !== '=') { return null; }
        q++;
        while (q < s.length && XML_WS.includes(s[q])) { q++; }
        const quote = s[q];
        if (quote !== '"' && quote !== "'") { return null; }
        const close = s.indexOf(quote, q + 1);
        if (close < 0) { return null; }
        const raw = s.slice(q + 1, close);
        if (raw.includes('<') || !xmlRefsOk(raw) || attrs.has(a[0])) { return null; }
        attrs.set(a[0], xmlAttrValue(raw));
        q = close + 1;
    }
}

/** DOCTYPE（中の [ ] と引用の文字も）の次の位置。閉じていなければ -1 */
function xmlSkipDoctype(s: string, p: number): number {
    let depth = 0;
    for (let q = p + 9; q < s.length; q++) {
        const c = s[q];
        if (c === '"' || c === "'") { const e = s.indexOf(c, q + 1); if (e < 0) { return -1; } q = e; continue; }
        if (c === '[') { depth++; } else if (c === ']') { depth--; } else if (c === '>' && depth <= 0) { return q + 1; }
    }
    return -1;
}

/** SVG の文字を最後まで読み、整形式なら一番外の要素（名前・属性）。DTD の内側の宣言があれば internalSubset */
function xmlRoot(s: string): { name: string; attrs: Map<string, string>; internalSubset: boolean } | null {
    let p = 0, root: { name: string; attrs: Map<string, string>; internalSubset: boolean } | null = null, subset = false;
    const stack: string[] = [];
    while (p < s.length) {
        const lt = s.indexOf('<', p);
        const text = s.slice(p, lt < 0 ? s.length : lt);
        if (text && (stack.length ? !xmlRefsOk(text) && !subset : /[^ \t\r\n]/.test(text))) { return null; }
        if (lt < 0) { break; }
        p = lt;
        if (s.startsWith('<!--', p)) { const e = s.indexOf('-->', p + 4); if (e < 0) { return null; } p = e + 3; continue; }
        if (s.startsWith('<?', p)) { const e = s.indexOf('?>', p + 2); if (e < 0) { return null; } p = e + 2; continue; }
        if (s.startsWith('<![CDATA[', p)) {
            const e = s.indexOf(']]>', p + 9);
            if (!stack.length || e < 0) { return null; }
            p = e + 3;
            continue;
        }
        if (s.startsWith('<!DOCTYPE', p)) {
            if (root) { return null; }
            const e = xmlSkipDoctype(s, p);
            if (e < 0) { return null; }
            subset = s.slice(p, e).includes('[');
            p = e;
            continue;
        }
        if (s.startsWith('</', p)) {
            const m = /<\/([^\s/>=<]+)[ \t\r\n]*>/y;
            m.lastIndex = p;
            const r = m.exec(s);
            if (!r || stack.pop() !== r[1]) { return null; }
            p = m.lastIndex;
            continue;
        }
        const t = xmlStartTag(s, p);
        if (!t || (!stack.length && root)) { return null; }   // 一番外の要素は 1 つ
        if (!root) { root = { name: t.name, attrs: t.attrs, internalSubset: subset }; }
        if (!t.empty) { stack.push(t.name); }
        p = t.end;
    }
    return root && !stack.length ? root : null;
}

/**
 * SVG の width / height の CSS の長さ → px（'auto' = 無いのと同じ — 無い・% ・形の違う値）。負は 0・上限は SVG_MAX_LENGTH。読めない単位
 * （文字の形で決まる ex・ch・lh・cap… / calc() — Chromium は描く文字で決める）は null。fontPx = em / rem の 1（null = 分からない）
 */
function svgLength(v: string | undefined, fontPx: number | null): number | 'auto' | null {
    if (v === undefined) { return 'auto'; }
    const t = v.replace(/^[ \t\r\n]+|[ \t\r\n]+$/g, '');
    if (/^calc\(/i.test(t)) { return null; }
    const m = /^([+-]?(?:\d+(?:\.\d+)?|\.\d+)(?:[eE][+-]?\d+)?)(%|[a-zA-Z]+)?$/.exec(t);
    if (!m) { return 'auto'; }
    const u = (m[2] || '').toLowerCase();
    const abs: Record<string, number> = { '': 1, px: 1, in: 96, cm: 96 / 2.54, mm: 96 / 25.4, q: 96 / 101.6, pt: 96 / 72, pc: 16 };
    let k: number;
    if (u === '%') { return 'auto'; }
    if (abs[u] !== undefined) { k = abs[u]; }
    else if (u === 'em' || u === 'rem') { if (fontPx === null) { return null; } k = fontPx; }
    else if (/^(?:[sld]?v(?:w|h|i|b|min|max)|cq(?:w|h|i|b|min|max))$/.test(u)) { return 0; }   // 画面の大きさの単位（画像の中では 0）
    else if (/^(?:r?(?:ex|ch|cap|ic|lh))$/.test(u)) { return null; }   // 描く文字の形で決まる
    else { return 'auto'; }   // 知らない単位 = 形の違う値
    const n = Number(m[1]) * k;
    if (!(n > 0)) { return 0; }
    return Math.min(n, SVG_MAX_LENGTH);
}

/** 一番外の svg の font-size（px — em / rem の 1）。無ければ 16、数（と px）でなければ null（分からない） */
function svgFontPx(attrs: Map<string, string>): number | null {
    const style = attrs.get('style');
    const fromStyle = style !== undefined ? /(?:^|;)\s*font-size\s*:\s*([^;]*)/i.exec(style) : null;
    const v = fromStyle ? fromStyle[1] : attrs.get('font-size');
    if (v === undefined) { return 16; }
    const m = /^[ \t\r\n]*((?:\d+(?:\.\d+)?|\.\d+)(?:[eE][+-]?\d+)?)(px)?[ \t\r\n]*$/i.exec(v);
    return m ? Number(m[1]) : null;
}

/** viewBox の縦横比（幅 / 高さ — 4 つの数・幅と高さが正のときだけ。区切りは空白・, ）。無い・形の違う値は null */
function svgViewBoxRatio(v: string | undefined): number | null {
    if (v === undefined) { return null; }
    const out: number[] = [];
    let p = 0;
    const skipWs = () => { while (p < v.length && XML_WS.includes(v[p])) { p++; } };
    skipWs();
    for (let i = 0; i < 4; i++) {
        SVG_NUMBER.lastIndex = p;
        const m = SVG_NUMBER.exec(v);
        if (!m) { return null; }
        out.push(Number(m[0]));
        p = SVG_NUMBER.lastIndex;
        skipWs();
        if (i < 3 && v[p] === ',') { p++; skipWs(); }
    }
    if (p !== v.length) { return null; }
    return out[2] > 0 && out[3] > 0 ? out[2] / out[3] : null;
}

function svgNaturalSize(b: Buffer): { w: number; h: number } | null {
    const text = b.toString('utf8');
    const root = xmlRoot(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text);
    if (!root) { return null; }
    const a = root.attrs;
    const colon = root.name.indexOf(':');
    const prefix = colon >= 0 ? root.name.slice(0, colon) : '';
    if ((colon >= 0 ? root.name.slice(colon + 1) : root.name) !== 'svg' || a.get(prefix ? `xmlns:${prefix}` : 'xmlns') !== SVG_NS) { return null; }
    // DTD の内側の宣言がある SVG の width / height は実体を使うかもしれない（読まない）
    if (root.internalSubset && /&[A-Za-z_]/.test(`${a.get('width') ?? ''}${a.get('height') ?? ''}`)) { return null; }
    const fontPx = svgFontPx(a);
    const W = svgLength(a.get('width'), fontPx), H = svgLength(a.get('height'), fontPx);
    if (W === null || H === null) { return null; }
    const none = /^[ \t\r\n]*none(?:[ \t\r\n]+(?:meet|slice))?[ \t\r\n]*$/.test(a.get('preserveAspectRatio') ?? '');
    const ratio = none ? null : svgViewBoxRatio(a.get('viewBox'));
    let w: number, h: number;
    if (W !== 'auto' && H !== 'auto') { w = W; h = H; }
    else if (none) { w = SVG_DEFAULT_SIZE.w; h = SVG_DEFAULT_SIZE.h; }
    else if (W !== 'auto') { w = W; h = ratio ? W / ratio : SVG_DEFAULT_SIZE.h; }
    else if (H !== 'auto') { h = H; w = ratio ? H * ratio : SVG_DEFAULT_SIZE.w; }
    else if (ratio) {
        // 既定の大きさに収まるいちばん大きい箱（contain）
        const sw = SVG_DEFAULT_SIZE.h * ratio;
        if (sw <= SVG_DEFAULT_SIZE.w) { w = sw; h = SVG_DEFAULT_SIZE.h; } else { w = SVG_DEFAULT_SIZE.w; h = SVG_DEFAULT_SIZE.w / ratio; }
    } else { w = SVG_DEFAULT_SIZE.w; h = SVG_DEFAULT_SIZE.h; }
    return { w: Math.round(w), h: Math.round(h) };
}

/**
 * spec 20261207-1143-canvas-icon-libraries D8: 同じアイコンの写しを探す（images/ の一覧と、同じ名前の写しのうち大きさが同じものの中身を読む）
 * 時間の上限。手元のディスクなら数 ms（アイコンは 1 つ 2MB まで）。応答しないネットワークのドライブ・iCloud の取り寄せ（中身が手元に無い写し）で
 * 置くのを待たせない — 超えたら探すのをやめ、今までどおり空いた名前で新しく写す（写しが 1 つ増えるだけ）
 */
export const CANVAS_IMAGE_REUSE_DEADLINE_MS = 2000;

/** D8: 同じ images/ への「探す + 書く」を 1 本ずつにする（続けて・同時に置いた同じアイコンも 1 つの写しを使う）。images/ のパス → 最後の番 */
const imageDirTurns = new Map<string, Promise<void>>();

function inImageDirTurn<T>(imageDir: string, job: () => Promise<T>): Promise<T> {
    const key = path.resolve(imageDir);
    const run = (imageDirTurns.get(key) || Promise.resolve()).then(job, job);
    const tail = run.then(() => undefined, () => undefined);
    imageDirTurns.set(key, tail);
    tail.then(() => { if (imageDirTurns.get(key) === tail) { imageDirTurns.delete(key); } });
    return run;
}

function sha256Hex(b: Buffer): string {
    return crypto.createHash('sha256').update(b).digest('hex');
}

/**
 * D8: 写しの候補（abs — images/ の中の名前）の中身を読む。普通のファイルだけ（symlink は開かない — O_NOFOLLOW。FIFO で止まらないように
 * O_NONBLOCK で開き、開いたものを fstat で確かめ直す）で size バイトちょうどのもの（読んでいる間に大きくなったものは読み切らない）。違えば・
 * 読めなければ null。deadline を過ぎたら ETIMEDOUT（間に合わなかった後に開いたものは閉じる）
 */
async function readCanvasImageCopy(abs: string, size: number, deadline: number): Promise<Buffer | null> {
    let fh: fs.promises.FileHandle;
    try {
        fh = await untilDeadline(fs.promises.open(abs, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0) | (fs.constants.O_NONBLOCK || 0)), deadline,
            (late) => { late.close().catch(() => undefined); });
    } catch (e) {
        if ((e as NodeJS.ErrnoException).code === 'ETIMEDOUT') { throw e; }
        return null;
    }
    try {
        const st = await untilDeadline(fh.stat(), deadline);
        if (!st.isFile() || st.size !== size) { return null; }
        const buf = Buffer.alloc(size + 1);
        let total = 0;
        while (total < buf.length) {
            const { bytesRead } = await untilDeadline(fh.read(buf, total, buf.length - total, total), deadline);
            if (bytesRead <= 0) { break; }
            total += bytesRead;
        }
        return total === size ? buf.subarray(0, size) : null;
    } catch (e) {
        if ((e as NodeJS.ErrnoException).code === 'ETIMEDOUT') { throw e; }
        return null;
    } finally {
        fh.close().catch(() => undefined);   // 読んでいる途中（間に合わなかった）なら、その読みが終わってから閉じる
    }
}

/**
 * spec 20261207-1143-canvas-icon-libraries D8: imageDir（images/）の中で、元の名前（stem.ext）かその空いた名前（stem-1.ext・stem-2.ext … —
 * 前に置いたときに writeCanvasImageBuffer が付けたもの。canvasImageNameIndex）の写しのうち、中身が buffer とバイト単位で同じものを探す
 * （番号の小さい順の最初の 1 つ）。数えるのは普通のファイルだけ（symlink・フォルダは使い回さない — lstat）で、大きさが同じものだけ中身を
 * 読んで sha256 を比べる。見つかれば canvas からの相対パス（item.src）。無い・images/ が無い / 読めない・stem が空・deadline を過ぎた（応答
 * しないドライブ・iCloud の取り寄せ）は null（呼ぶ側は今までどおり新しく写す）。読むだけで書かない
 */
async function findSameCanvasImage(canvasAbs: string, imageDir: string, buffer: Buffer, stem: string, ext: string, deadline: number): Promise<{ src: string } | null> {
    if (!stem || Date.now() >= deadline) { return null; }
    let names: string[];
    try {
        names = await untilDeadline(fs.promises.readdir(imageDir), deadline);
    } catch {
        return null;
    }
    // 名前は NFC で比べる（HFS+ などは NFD で返す）。src にはディスクの名前をそのまま使う
    const want = stem.normalize('NFC');
    const found = names
        .map((name) => ({ name, i: canvasImageNameIndex(name.normalize('NFC'), want, ext) }))
        .filter((c) => c.i >= 0)
        .sort((a, b) => a.i - b.i || (a.name < b.name ? -1 : (a.name > b.name ? 1 : 0)));
    if (!found.length) { return null; }
    const hash = sha256Hex(buffer);
    for (const c of found) {
        if (Date.now() >= deadline) { return null; }
        const abs = path.join(imageDir, c.name);
        try {
            const st = await untilDeadline(fs.promises.lstat(abs), deadline);
            if (!st.isFile() || st.size !== buffer.length) { continue; }
            const copy = await readCanvasImageCopy(abs, buffer.length, deadline);
            if (copy && sha256Hex(copy) === hash) {
                return { src: path.relative(path.dirname(canvasAbs), abs).replace(/\\/g, '/') };
            }
        } catch (e) {
            if ((e as NodeJS.ErrnoException).code === 'ETIMEDOUT') { return null; }
            // 消えた・読めない写しは飛ばして次へ
        }
    }
    return null;
}

/**
 * spec 20261207-1143-canvas-icon-libraries D2 / D5: 画像の中身（buffer — 呼ぶ側がアイコン集の中の普通のファイルから読んだもの。読むのは
 * canvas-icon-libraries — 非同期・待ち時間の上限つき）を imageDir（note の images/）へ新しいファイルとして書き、canvas からの相対パス
 * （item.src）を返す。中身の形が kinds（'svg' / 'png' など — imageKindOf）のどれかのものだけ。名前は fileName（元のファイル名）の stem +
 * 拡張子。書き方は画像の貼り付けと同じ writeCanvasImageBuffer（同じ名前は空いた名前・lstat + 'wx' — L-20261207-symlink-dest-write /
 * L-20261124-same-name-copy-overwrites-dest）。書けなければ write-failed と理由（detail — 権限・空き容量・空いた名前が無い）。
 * D8: opts.reuseSame なら、書く前に同じ名前（とその空いた名前）で中身が同じ写しを images/ から探し（findSameCanvasImage — 普通のファイル
 * だけ・大きさ → sha256。探すのは reuseDeadlineMs（既定 CANVAS_IMAGE_REUSE_DEADLINE_MS）まで）、あればその src を返す（書かない —
 * 複数の item が同じ写しを指す。Clean Unused Files・削除の後始末は正典 census で最後の item まで使用中に数える）。同じ images/ への
 * 探す + 書くは 1 本ずつ（inImageDirTurn）
 */
export async function writeCanvasImageData(canvasAbs: string, imageDir: string, buffer: Buffer,
    opts: { kinds: string[]; fileName: string; reuseSame?: boolean; reuseDeadlineMs?: number }):
    Promise<{ src: string } | { error: 'not-image' | 'write-failed'; detail?: string }> {
    const kind = imageKindOf(buffer);
    if (!kind || opts.kinds.indexOf(kind) < 0) { return { error: 'not-image' }; }
    const ext = path.extname(opts.fileName).slice(1).toLowerCase() || kind;
    if (!opts.reuseSame) { return writeCanvasImageBuffer(canvasAbs, imageDir, buffer, ext, opts.fileName); }
    const deadlineMs = typeof opts.reuseDeadlineMs === 'number' ? opts.reuseDeadlineMs : CANVAS_IMAGE_REUSE_DEADLINE_MS;
    return inImageDirTurn(imageDir, async () => {
        const same = await findSameCanvasImage(canvasAbs, imageDir, buffer, safeImageStem(opts.fileName), ext, Date.now() + deadlineMs);
        return same || writeCanvasImageBuffer(canvasAbs, imageDir, buffer, ext, opts.fileName);
    });
}

/**
 * writeCanvasImageData の reuseSame と同じ探し方で、同じ中身の写しを imageDir から探す（書かない）。MCP の dryRun が本物の images/ を見る
 * （dryRun の写しの images/ は中身の無いファイル — 本番は使い回すのに dryRun は新しい名前と言う、を防ぐ: spec 20261215-2337-canvas-diagram
 * 2026-12-16 の見直し 14）。見つからなければ null
 */
export async function findSameCanvasImageData(canvasAbs: string, imageDir: string, buffer: Buffer, fileName: string, reuseDeadlineMs?: number): Promise<{ src: string } | null> {
    const kind = imageKindOf(buffer);
    if (!kind) { return null; }
    const ext = path.extname(fileName).slice(1).toLowerCase() || kind;
    const deadlineMs = typeof reuseDeadlineMs === 'number' ? reuseDeadlineMs : CANVAS_IMAGE_REUSE_DEADLINE_MS;
    return findSameCanvasImage(canvasAbs, imageDir, buffer, safeImageStem(fileName), ext, Date.now() + deadlineMs);
}

/**
 * 貼った / 落としたパスのファイルを読む（画像とファイルのカードの共通）。普通のファイルだけ: symlink は先をたどるが、先がフォルダ・FIFO・
 * デバイスなら読まない（FIFO を開いて止まらないように O_NONBLOCK で開き、開いたものを fstat で確かめ直す）。maxBytes を超えたら読み切らない
 */
function readRegularFileLimited(abs: string, maxBytes: number): { buffer: Buffer } | { error: 'not-file' | 'too-large' | 'read-failed' } {
    let st: fs.Stats;
    try { st = fs.statSync(abs); } catch { return { error: 'not-file' }; }
    if (!st.isFile()) { return { error: 'not-file' }; }
    if (st.size > maxBytes) { return { error: 'too-large' }; }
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
            if (total > maxBytes) { return { error: 'too-large' }; }
            chunks.push(Buffer.from(chunk.subarray(0, n)));
        }
        return { buffer: Buffer.concat(chunks, total) };
    } catch {
        return { error: 'read-failed' };
    } finally {
        if (fd >= 0) { try { fs.closeSync(fd); } catch { /* noop */ } }
    }
}

/** 画像のファイル（貼った / 落としたパス）を読む（readRegularFileLimited — CANVAS_MAX_IMAGE_BYTES まで）。中身が画像の形でなければ not-image */
function readCanvasImageSource(abs: string): { buffer: Buffer } | { error: 'not-file' | 'not-image' | 'too-large' | 'read-failed' } {
    const r = readRegularFileLimited(abs, CANVAS_MAX_IMAGE_BYTES);
    if ('error' in r) { return r; }
    return looksLikeImage(r.buffer) ? r : { error: 'not-image' };
}

// ── 選んだものを画像に（spec 20261208-1211-canvas-selection-image D6）──

/**
 * 書き出しに埋め込む画像の合わせた大きさの上限（読んだバイト。1 枚は CANVAS_MAX_IMAGE_BYTES — 貼り付けと同じ 20MB）。webview へは base64（約
 * 1.33 倍）の 1 回の返事で送り、webview はそれを SVG の文字・PNG にする SVG の base64・保存する SVG と何重にも持つ（読んだ大きさの数倍）。
 * 拡張ホストと webview を固めない大きさとして 32MB（写真なら数枚・画面のスクリーンショットなら十数枚。2026-12-10 の見直しで 100MB から下げた —
 * 100MB では webview が 1GB 近くを使う）。超える分は読まずに too-large（webview は枠だけ描いて知らせる）
 */
export const CANVAS_EXPORT_MAX_IMAGE_TOTAL = 32 * 1024 * 1024;
/**
 * 書き出しに埋め込む画像を読む時間の上限（1 回の頼みの全体。webview は 15 秒 — EXPORT_IMAGES_TIMEOUT_MS — で待つのをやめて枠だけ描くので、
 * その前に返す）。超えたら読んでいる 1 枚と残りは読まずに read-failed（応答しないネットワークのドライブ・iCloud の取り寄せで待ち続けない）
 */
export const CANVAS_EXPORT_READ_DEADLINE_MS = 10000;

const EXPORT_IMAGE_MIME: Record<string, string> = {
    png: 'image/png', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', bmp: 'image/bmp', avif: 'image/avif', ico: 'image/x-icon', svg: 'image/svg+xml',
};

export type CanvasExportImageError = 'unsafe' | 'missing' | 'outside' | 'not-image' | 'too-large' | 'read-failed';

/** abs（実体）が root（実体）の中か（root そのものは入れない） */
function isUnderReal(root: string, abs: string): boolean {
    const rel = path.relative(root, abs);
    return !!rel && rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel);
}

function exportReadTimeout(): NodeJS.ErrnoException {
    return Object.assign(new Error('reading the image did not finish in time'), { code: 'ETIMEDOUT' });
}

/** p を deadline（時刻）まで待つ（過ぎたら ETIMEDOUT で reject）。間に合わなかった後に返ってきた値は late で片付ける（開いたファイル） */
function untilDeadline<T>(p: Promise<T>, deadline: number, late?: (v: T) => void): Promise<T> {
    return new Promise<T>((resolve, reject) => {
        let done = false;
        const timer = setTimeout(() => {
            if (done) { return; }
            done = true;
            reject(exportReadTimeout());
        }, Math.max(0, deadline - Date.now()));
        p.then((v) => {
            if (done) { if (late) { try { late(v); } catch { /* noop */ } } return; }
            done = true;
            clearTimeout(timer);
            resolve(v);
        }, (e) => {
            if (done) { return; }
            done = true;
            clearTimeout(timer);
            reject(e);
        });
    });
}

/** 実体のパス（macOS / Windows は大文字小文字もディスクのまま — fs.promises.realpath は realpath.native と同じ）。無ければ null */
async function realPathAsync(p: string, deadline: number): Promise<string | null> {
    try {
        return await untilDeadline(fs.promises.realpath(p), deadline);
    } catch (e) {
        if ((e as NodeJS.ErrnoException).code === 'ETIMEDOUT') { throw e; }
        return null;
    }
}

/**
 * 書き出しに埋め込む画像のファイル（実体）を非同期に読む: 読む前に大きさを見て maxBytes（1 枚の上限と残りの予算の小さい方）を超えるなら
 * 開かない。普通のファイルだけ（FIFO を開いて止まらないように O_NONBLOCK で開き、開いたものを fstat で確かめ直す）・読む量も maxBytes まで。
 * 中身が画像の形でなければ not-image。deadline を過ぎたら ETIMEDOUT
 */
async function readExportImageFile(abs: string, maxBytes: number, deadline: number):
    Promise<{ buffer: Buffer } | { error: 'not-file' | 'not-image' | 'too-large' | 'read-failed' }> {
    let st: fs.Stats;
    try {
        st = await untilDeadline(fs.promises.stat(abs), deadline);
    } catch (e) {
        if ((e as NodeJS.ErrnoException).code === 'ETIMEDOUT') { throw e; }
        return { error: 'not-file' };
    }
    if (!st.isFile()) { return { error: 'not-file' }; }
    if (st.size > maxBytes) { return { error: 'too-large' }; }
    let fh: fs.promises.FileHandle;
    try {
        fh = await untilDeadline(fs.promises.open(abs, fs.constants.O_RDONLY | (fs.constants.O_NONBLOCK || 0)), deadline,
            (late) => { late.close().catch(() => undefined); });
    } catch (e) {
        if ((e as NodeJS.ErrnoException).code === 'ETIMEDOUT') { throw e; }
        return { error: 'read-failed' };
    }
    try {
        const fst = await untilDeadline(fh.stat(), deadline);
        if (!fst.isFile()) { return { error: 'not-file' }; }
        if (fst.size > maxBytes) { return { error: 'too-large' }; }
        const chunks: Buffer[] = [];
        let total = 0;
        for (;;) {
            // 読むのは maxBytes + 1 まで（超えたら too-large — 読んでいる間に大きくなったファイルを読み切らない）
            const chunk = Buffer.allocUnsafe(Math.min(1024 * 1024, maxBytes + 1 - total));
            const { bytesRead } = await untilDeadline(fh.read(chunk, 0, chunk.length, null), deadline);
            if (bytesRead <= 0) { break; }
            total += bytesRead;
            if (total > maxBytes) { return { error: 'too-large' }; }
            chunks.push(chunk.subarray(0, bytesRead));
        }
        const buffer = Buffer.concat(chunks, total);
        return looksLikeImage(buffer) ? { buffer } : { error: 'not-image' };
    } catch (e) {
        if ((e as NodeJS.ErrnoException).code === 'ETIMEDOUT') { throw e; }
        return { error: 'read-failed' };
    } finally {
        fh.close().catch(() => undefined);   // 読んでいる途中（間に合わなかった）なら、その読みが終わってから閉じる
    }
}

/**
 * 選んだものの書き出しに埋め込む画像（item.src — canvas のフォルダからの相対パス）を data URL で返す（D6）。webview は画像の
 * 画素を読めない（別 origin）・fetch できない（connect-src 'none'）ので host が読む。読むのは:
 *  - src が正典 canvasModel.isSafeFileSrc を通る（`..`・絶対パス・スキームを含まない — webview の resolveImageSrc と同じ範囲）
 *  - 実体（realpath — symlink の先）が roots（canvas のフォルダ・画像のフォルダ）の実体の中（L-20261124-textual-containment-symlink）
 *  - 普通のファイルで中身が画像の形（imageKindOf — 拡張子だけ画像の別のファイルは読まない）、1 枚 CANVAS_MAX_IMAGE_BYTES まで・合わせて
 *    CANVAS_EXPORT_MAX_IMAGE_TOTAL まで（大きさは読む前に見る — 予算を超えるものは開かない）
 * どれかに当たらなければ { src, error }（webview は枠だけ描いて知らせる）。同じ src は 1 回だけ・CANVAS_MAX_RESOLVE 件まで。
 * 読むのは非同期に 1 枚ずつ（拡張ホストを止めない — fs の呼び出しは同時に 1 つ）・全体で deadlineMs（既定 CANVAS_EXPORT_READ_DEADLINE_MS）まで
 */
export async function readCanvasExportImages(canvasAbs: string, roots: string[], srcs: unknown[], opts?: { deadlineMs?: number }):
    Promise<Array<{ src: string; dataUrl?: string; error?: CanvasExportImageError }>> {
    const deadline = Date.now() + (opts && typeof opts.deadlineMs === 'number' ? opts.deadlineMs : CANVAS_EXPORT_READ_DEADLINE_MS);
    const out: Array<{ src: string; dataUrl?: string; error?: CanvasExportImageError }> = [];
    const realRoots: string[] = [];
    let late = false;   // 時間の上限を過ぎた（残りは読まない）
    for (const r of roots) {
        try {
            const real = await realPathAsync(path.resolve(r), deadline);
            if (real) { realRoots.push(real); }
        } catch { late = true; }
    }
    const seen = new Set<string>();
    let total = 0;
    for (const s of (Array.isArray(srcs) ? srcs : []).slice(0, CANVAS_MAX_RESOLVE)) {
        if (typeof s !== 'string' || seen.has(s)) { continue; }
        seen.add(s);
        if (!canvasModel.isSafeFileSrc(s)) { out.push({ src: s, error: 'unsafe' }); continue; }
        if (late || Date.now() >= deadline) { late = true; out.push({ src: s, error: 'read-failed' }); continue; }
        try {
            const real = await realPathAsync(path.resolve(path.dirname(canvasAbs), s), deadline);
            if (!real) { out.push({ src: s, error: 'missing' }); continue; }
            if (!realRoots.some((root) => isUnderReal(root, real))) { out.push({ src: s, error: 'outside' }); continue; }
            const r = await readExportImageFile(real, Math.min(CANVAS_MAX_IMAGE_BYTES, CANVAS_EXPORT_MAX_IMAGE_TOTAL - total), deadline);
            if ('error' in r) {
                out.push({ src: s, error: r.error === 'not-file' ? 'missing' : r.error });
                continue;
            }
            total += r.buffer.length;
            const kind = imageKindOf(r.buffer) || 'png';
            out.push({ src: s, dataUrl: `data:${EXPORT_IMAGE_MIME[kind] || 'image/png'};base64,${r.buffer.toString('base64')}` });
        } catch {
            late = true;   // 間に合わなかった（ETIMEDOUT）— この 1 枚と残りは読まない
            out.push({ src: s, error: 'read-failed' });
        }
    }
    return out;
}
