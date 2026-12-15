/**
 * canvas-image-export-host — キャンバスの「画像としてコピー」「画像として保存…」の host 側
 * （spec 20261208-1211-canvas-selection-image D2 / D4 / D7 / D8）。
 *
 * Notes の message handler（notesExportCanvasImage）と VS Code 単体の custom editor（exportCanvasImage）が同じ関数を呼ぶ
 * （Electron は vscode の shim — 同じ経路）。webview が作った PNG（data URL）・SVG（文字）を受けて:
 *  - copy: webview のクリップボード（canvas.js — 画面のある手元の機械に写る）で写せなかったときだけ来る。PNG を一時ファイルに書き、正典
 *    image-clipboard.writeImageFileToClipboard で OS の clipboard へ（写せなければ error 'clipboard' — webview が保存を勧める）。一時ファイルは
 *    写した後に消す。remote の窓（vscode.env.remoteName あり — host は向こうの機械）では OS の道具を使わない（向こうのクリップボードに写って
 *    しまう）— error 'clipboard'
 *  - save: host の保存の画面（PNG / SVG の filter）。名前の拡張子が .svg なら SVG・.png なら PNG。ほかの拡張子・拡張子なしは .png（PNG が無ければ
 *    .svg）を足し、足した名前は新しく作るときだけ書く（あれば — 壊れた symlink も — error 'exists' と名前）。書くのは保存の画面が返した URI
 *    （scheme はそのまま — remote の窓で手元を選んだときも）
 *  - pdf（spec 20261213-2155-canvas-export-whole D4 — ツールバーの「書き出し」の「PDF として保存…」）: SVG（根の width / height = 1 ページの
 *    大きさ）を、md の PDF の書き出しと同じエンジン（pdf-export-host の printHtmlToPdf — headless Chromium の print-to-pdf。VS Code・デスクトップ版
 *    で同じ）で絵の大きさの 1 ページの PDF にする（SVG のまま — 画像にしない）。保存の画面（PDF・既定の名前と場所は画像の保存と同じ）→ PDF を
 *    作る（進み具合の知らせ — やめられる）→ 保存の画面が返した URI に書く（.pdf でなければ .pdf を足し、足した名前は新しく作るときだけ）。
 *    Chromium / Chrome / Edge が無ければ error 'browser'・時間切れ（絵の大きさで延ばす — canvasPdfTimeoutMs。やり直さない）は 'pdf-timeout'・
 *    できなければ 'pdf-failed'。同じキャンバス（opts.key）の PDF を作っている間の 2 つ目は、保存の画面を出さずに 'busy'（D10 / D11）
 * 知らせは webview が出す（返す結果で — Notes・VS Code 単体・Electron で同じ文言）。
 */
// spec 20261216-0102-mcp-remaining-parity D1: vscode は読み込みの時に引く（vscode の無い MCP の bundle でも読み込める — この口は MCP からは呼ばない）。
// 型は VSCode（type だけの import）
import type * as VSCode from 'vscode';
import { loadVscodeOptional, VscodeApi } from './vscode-optional';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as crypto from 'crypto';
import { writeImageFileToClipboard } from './image-clipboard';
import { buildSvgPdfHtml, SVG_PDF_MAX_SIDE_PX } from './pdf-export-core';
import { printHtmlToPdf, nodeExecFile, PdfEngineDeps, PdfCancelToken, PdfPrintResult, PDF_PRINT_TIMEOUT_MS } from './pdf-export-host';
import { t } from '../i18n/messages';

const vscode = loadVscodeOptional() as VscodeApi;

/** 受ける PNG・SVG の大きさの上限（長い辺 8192px の PNG でも収まる大きさ） */
export const CANVAS_EXPORT_MAX_BYTES = 200 * 1024 * 1024;

/**
 * spec 20261213-2155-canvas-export-whole: browser = PDF を作る Chromium / Chrome / Edge が無い・pdf-failed = PDF ができなかった（D4）・
 * pdf-timeout = 時間内に作れなかった（D10）・busy = 同じキャンバスの PDF をまだ作っている（D11）
 */
export type CanvasImageExportError = 'invalid' | 'too-large' | 'clipboard' | 'cancelled' | 'write-failed' | 'exists' | 'browser' | 'pdf-failed'
    | 'pdf-timeout' | 'busy';

export interface CanvasImageExportMessage {
    mode?: unknown;
    png?: unknown;
    svg?: unknown;
    name?: unknown;
}

export interface CanvasImageExportResult {
    mode: 'copy' | 'save' | 'pdf';
    ok: boolean;
    error?: CanvasImageExportError;
    fileName?: string;
}

type Decoded = { bytes: Buffer } | { error: 'invalid' | 'too-large' };

/** data:image/png;base64 → バイト列（先頭が PNG の形か確かめる）。形が違う・大きすぎるなら error */
export function decodePngDataUrl(v: unknown): Decoded {
    if (typeof v !== 'string' || !/^data:image\/png;base64,/i.test(v)) { return { error: 'invalid' }; }
    const b64 = v.slice(v.indexOf(',') + 1);
    if (Math.floor(b64.length * 3 / 4) > CANVAS_EXPORT_MAX_BYTES + 2) { return { error: 'too-large' }; }
    if (!/^[A-Za-z0-9+/]*={0,2}$/.test(b64)) { return { error: 'invalid' }; }
    const bytes = Buffer.from(b64, 'base64');
    if (bytes.length < 8 || bytes.toString('latin1', 0, 8) !== '\x89PNG\r\n\x1a\n') { return { error: 'invalid' }; }
    return { bytes };
}

/**
 * SVG の文字（webview の CanvasRender.exportSvgString — `<svg` で始まる）の形と大きさだけを見る（バイト列は作らない — PDF は文字のまま HTML に
 * 入れる）。形が違えば invalid・大きすぎれば too-large・よければ null
 */
export function svgTextProblem(v: unknown): 'invalid' | 'too-large' | null {
    if (typeof v !== 'string' || !/^<svg[\s>]/.test(v)) { return 'invalid'; }
    return v.length > CANVAS_EXPORT_MAX_BYTES ? 'too-large' : null;
}

/** SVG の文字（webview の CanvasRender.exportSvgString — `<svg` で始まる）→ バイト列（保存する SVG） */
export function encodeSvgText(v: unknown): Decoded {
    const problem = svgTextProblem(v);
    if (problem) { return { error: problem }; }
    return { bytes: Buffer.from(v as string, 'utf8') };
}

/** 保存の名前の長さの上限: 100 文字（書記素 — 絵文字・結合文字を割らない）・UTF-8 で 200 バイト（拡張子を足しても、名前を 255 バイトまでに
 * する ext4 などで書ける。和文は 1 文字 3 バイト — 66 文字まで） */
const STEM_MAX_CHARS = 100;
const STEM_MAX_BYTES = 200;

/** 文字を書記素ごとに（Intl.Segmenter が無ければコードポイントごと — サロゲートの対は割らない） */
function graphemesOf(s: string): string[] {
    const Seg = (Intl as unknown as { Segmenter?: new (l?: string, o?: { granularity: string }) => { segment(t: string): Iterable<{ segment: string }> } }).Segmenter;
    if (typeof Seg === 'function') {
        try { return Array.from(new Seg(undefined, { granularity: 'grapheme' }).segment(s), (x) => x.segment); } catch { /* コードポイントごと */ }
    }
    return Array.from(s);
}

/** 頭から STEM_MAX_CHARS 文字・STEM_MAX_BYTES バイトまで（書記素の途中では切らない） */
function clipStem(s: string): string {
    let out = '', bytes = 0, n = 0;
    for (const g of graphemesOf(s)) {
        const b = Buffer.byteLength(g, 'utf8');
        if (n >= STEM_MAX_CHARS || bytes + b > STEM_MAX_BYTES) { break; }
        out += g;
        bytes += b;
        n++;
    }
    return out;
}

/**
 * 保存の名前（canvas の title。区切り・Windows で使えない文字・制御文字・対になっていないサロゲートは _、前後の点・空白は落とす、
 * 100 文字・UTF-8 で 200 バイトまで。空なら fallback → 'canvas'）
 */
export function exportFileStem(name: unknown, fallback: unknown): string {
    const clean = (s: unknown) => clipStem(String(s ?? '')
        .replace(/[\\/:*?"<>|\x00-\x1f\x7f]|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, '_')
        .replace(/^[.\s]+|[.\s]+$/g, '')).trim();
    return clean(name) || clean(fallback) || 'canvas';
}

/** Notes の canvas の既定の保存先（D8: ~/Downloads。無ければ home — note のフォルダには書かない） */
export function defaultNotesExportDir(): string {
    const home = os.homedir();
    const dl = path.join(home, 'Downloads');
    try {
        if (fs.statSync(dl).isDirectory()) { return dl; }
    } catch { /* home */ }
    return home;
}

/** この起動の間の、最後に保存したフォルダ（次の保存の画面の既定 — D8。保存の画面が返した URI のフォルダ — scheme はそのまま） */
let lastSaveDir: VSCode.Uri | null = null;

/** PNG を一時ファイル（0600・新しい名前）に書いて OS の clipboard へ。写した後（写せなくても）一時ファイルは消す */
async function copyPngToClipboard(bytes: Buffer): Promise<boolean> {
    const tmp = path.join(os.tmpdir(), `fractal-canvas-${crypto.randomBytes(8).toString('hex')}.png`);
    try {
        fs.writeFileSync(tmp, bytes, { flag: 'wx', mode: 0o600 });
        await writeImageFileToClipboard(tmp);
        return true;
    } catch (e) {
        console.warn('[Canvas] copy image to the clipboard failed:', e instanceof Error ? e.message : String(e));
        return false;
    } finally {
        try { fs.unlinkSync(tmp); } catch { /* 書けなかった・もう無い */ }
    }
}

/**
 * 保存の画面を出す（D8: 既定はこの起動の間に保存したフォルダ — 無ければ defaultDir — の defaultName）。画像の保存と PDF の保存で同じ。
 * 出せなかったら write-failed・やめたら cancelled
 */
async function pickSaveTarget(defaultName: string, filters: Record<string, string[]>, defaultDir: string):
    Promise<{ target: VSCode.Uri } | { error: 'write-failed' | 'cancelled' }> {
    const defaultUri = lastSaveDir ? vscode.Uri.joinPath(lastSaveDir, defaultName)
        : (defaultDir ? vscode.Uri.file(path.join(defaultDir, defaultName)) : undefined);
    let target: VSCode.Uri | undefined;
    try {
        target = await vscode.window.showSaveDialog({ defaultUri, filters });
    } catch (e) {
        console.warn('[Canvas] save dialog failed:', e instanceof Error ? e.message : String(e));
        return { error: 'write-failed' };
    }
    return target ? { target } : { error: 'cancelled' };
}

/**
 * exportCanvasImage / notesExportCanvasImage を処理する（D2 / D4 / D8。mode 'pdf' = spec 20261213-2155-canvas-export-whole D4 の
 * 「PDF として保存…」— exportCanvasPdf）。
 * @param opts.defaultDir 保存の画面の既定のフォルダ（VS Code 単体 = .canvas のフォルダ・Notes = defaultNotesExportDir）
 * @param opts.fallbackName title が無いときの名前（VS Code 単体 = .canvas のファイル名）
 * @param opts.key どのキャンバスか（PDF を作っている間の印 — 同じ key の 2 つ目は busy。VS Code 単体 = 文書の URI・Notes = canvas のパス）
 */
export async function handleCanvasImageExport(
    message: CanvasImageExportMessage,
    opts: { defaultDir: string; fallbackName?: string; key?: string }
): Promise<CanvasImageExportResult> {
    if (message && message.mode === 'pdf') { return exportCanvasPdf(message, opts); }
    const mode: 'copy' | 'save' = message && message.mode === 'save' ? 'save' : 'copy';
    const png = decodePngDataUrl(message ? message.png : undefined);
    if (mode === 'copy') {
        if ('error' in png) { return { mode, ok: false, error: png.error }; }
        // remote の窓では host は向こうの機械 — OS の道具は向こうのクリップボードに写す（画面の手元に写らない — 写したと知らせてしまう）ので使わない
        if (vscode.env && vscode.env.remoteName) { return { mode, ok: false, error: 'clipboard' }; }
        return (await copyPngToClipboard(png.bytes)) ? { mode, ok: true } : { mode, ok: false, error: 'clipboard' };
    }
    const svg: Decoded = message && typeof message.svg === 'string' ? encodeSvgText(message.svg) : { error: 'invalid' };
    const pngBytes = 'bytes' in png ? png.bytes : null;
    const svgBytes = 'bytes' in svg ? svg.bytes : null;
    if (!pngBytes && !svgBytes) {
        const big = ('error' in png && png.error === 'too-large') || ('error' in svg && svg.error === 'too-large');
        return { mode, ok: false, error: big ? 'too-large' : 'invalid' };
    }
    const filters: Record<string, string[]> = {};
    if (pngBytes) { filters.PNG = ['png']; }
    if (svgBytes) { filters.SVG = ['svg']; }
    const stem = exportFileStem(message.name, opts.fallbackName);
    const firstExt = pngBytes ? 'png' : 'svg';
    const picked = await pickSaveTarget(`${stem}.${firstExt}`, filters, opts.defaultDir);
    if ('error' in picked) { return { mode, ok: false, error: picked.error }; }
    const target = picked.target;
    // 書く形は名前の拡張子（.png / .svg — 大文字小文字は問わない）。ほかの拡張子（「Release 1.3」の .3・打った「notes.md」）・拡張子なしは
    // 「名前 + .png」（PNG が無ければ .svg）にする — 選んだ名前を PNG の中身で上書きしない・拡張子の無い PNG を作らない
    let ext = path.posix.extname(target.path).toLowerCase();
    const appended = ext !== '.png' && ext !== '.svg';
    let dest = target;
    if (appended) { ext = '.' + firstExt; dest = target.with({ path: target.path + ext }); }
    const bytes = ext === '.svg' ? svgBytes : pngBytes;
    if (!bytes) { return { mode, ok: false, error: 'invalid' }; }   // 出していない形の拡張子を自分で書いた（SVG だけの時の .png など）
    const fileName = path.posix.basename(dest.path);
    // 足した名前は保存の画面が上書きを確かめていない — 新しく作るときだけ書く（あれば exists と名前を返す — webview が知らせる）
    const written = appended ? await writeNewFile(dest, bytes) : await writeChosenFile(dest, bytes);
    if (written !== 'ok') { return { mode, ok: false, error: written, fileName }; }
    lastSaveDir = dest.with({ path: path.posix.dirname(dest.path) });
    return { mode, ok: true, fileName };
}

function errCode(e: unknown): string | undefined {
    return e && typeof e === 'object' ? (e as NodeJS.ErrnoException).code : undefined;
}

/** 保存の画面で選んだ（上書きを確かめた）名前に書く。保存の画面が返した URI のまま（scheme はそのまま — remote の窓で手元を選んだときも） */
async function writeChosenFile(dest: VSCode.Uri, bytes: Buffer): Promise<'ok' | 'write-failed'> {
    try {
        await vscode.workspace.fs.writeFile(dest, bytes);
        return 'ok';
    } catch (e) {
        console.warn('[Canvas] save image failed:', e instanceof Error ? e.message : String(e));
        return 'write-failed';
    }
}

/**
 * 拡張子を足した（保存の画面が上書きを確かめていない）名前に、新しく作るときだけ書く。file は 'wx'（O_CREAT | O_EXCL — ある名前は、壊れた
 * symlink も含めて EEXIST。symlink の先・選んだフォルダの外に作らない — L-20261207-symlink-dest-write）。ほかの scheme（remote の窓の手元など）は
 * stat で有無を見てから書く
 */
async function writeNewFile(dest: VSCode.Uri, bytes: Buffer): Promise<'ok' | 'exists' | 'write-failed'> {
    if (dest.scheme === 'file') {
        try {
            await fs.promises.writeFile(dest.fsPath, bytes, { flag: 'wx' });
            return 'ok';
        } catch (e) {
            if (errCode(e) === 'EEXIST') { return 'exists'; }
            console.warn('[Canvas] save image failed:', e instanceof Error ? e.message : String(e));
            return 'write-failed';
        }
    }
    try {
        await vscode.workspace.fs.stat(dest);
        return 'exists';
    } catch { /* 無い — 書く */ }
    return writeChosenFile(dest, bytes);
}

// ── spec 20261213-2155-canvas-export-whole D4: 「PDF として保存…」──

/**
 * webview の SVG（CanvasRender.exportSvgString — 根に整数の width / height を書く）の根の width / height = PDF の 1 ページの大きさ（CSS px）。
 * 無い・数でない・1 より小さい・長い辺が SVG_PDF_MAX_SIDE_PX（200 インチ — 超える絵は webview がページを縮めて送る）を超えるなら null
 */
export function svgPageSize(svg: string): { width: number; height: number } | null {
    const root = /^<svg\b[^>]*>/.exec(svg);
    if (!root) { return null; }
    const num = (name: string) => {
        const m = new RegExp('\\s' + name + '="([0-9]+(?:\\.[0-9]+)?)"').exec(root[0]);
        return m ? Number(m[1]) : NaN;
    };
    const width = num('width'), height = num('height');
    if (!(width >= 1 && height >= 1) || Math.max(width, height) > SVG_PDF_MAX_SIDE_PX) { return null; }
    return { width, height };
}

/** PDF を作るエンジンの deps（md の PDF の deps — outlinerProvider の buildPdfExportDeps — と同じ設定・同じ execFile のラッパ） */
function pdfEngineDeps(): PdfEngineDeps {
    return {
        getConfig: (key: string) => vscode.workspace.getConfiguration('fractal').get(key),
        execFile: nodeExecFile,
        debugLog: (s: string) => console.warn('[Canvas] PDF export:', s),
    };
}

/**
 * PDF を作る間の進み具合の知らせ（md の PDF と同じ — vscode.window.withProgress・やめられる。デスクトップ版は vscode の shim の同じ口）。
 * 口の無い面（テストの stub）ではそのまま走らせる
 */
async function withPdfProgress<T>(task: (token: PdfCancelToken) => Promise<T>): Promise<T> {
    const win = vscode.window as unknown as { withProgress?: typeof vscode.window.withProgress };
    if (typeof win.withProgress !== 'function') {
        return task({ isCancellationRequested: false, onCancellationRequested: () => ({ dispose: () => undefined }) });
    }
    const PL = (vscode as unknown as { ProgressLocation?: { Notification: number } }).ProgressLocation;
    return win.withProgress(
        { location: (PL ? PL.Notification : 15) as VSCode.ProgressLocation, title: t('pdfExportProgress'), cancellable: true },
        (_progress, token) => task(token)
    );
}

/** dest にもう何かあるか（file は lstat — 壊れた symlink も「ある」。ほかの scheme は stat） */
async function existsAt(dest: VSCode.Uri): Promise<boolean> {
    try {
        if (dest.scheme === 'file') { await fs.promises.lstat(dest.fsPath); } else { await vscode.workspace.fs.stat(dest); }
        return true;
    } catch {
        return false;
    }
}

/** 1 MB（SVG の文字数）ごとに延ばす印刷の時間・上限（spec 20261213-2155-canvas-export-whole D10） */
const PDF_TIMEOUT_PER_MB_MS = 10_000;
const PDF_TIMEOUT_MAX_MS = 10 * 60_000;

/**
 * キャンバスの PDF の 1 回の印刷を待つ時間（D10）: md の PDF と同じ PDF_PRINT_TIMEOUT_MS（120 秒）に、SVG の 1,000,000 文字ごとに 10 秒を足す
 * （上限 10 分）。手元（mac・Chrome 158）の測った値: 図形 3000 個・各 300 字の SVG 2680 万字が 87 秒（→ 待つのは 380 秒）・付箋 3000 枚・各 300 字の
 * 1370 万字が 10 秒（影を path で — D9。filter のときは 48 秒）。3〜4 倍遅い機械でも収まる大きさ
 */
export function canvasPdfTimeoutMs(svgLength: number): number {
    const mb = Math.floor(Math.max(0, Number(svgLength) || 0) / 1_000_000);
    return Math.min(PDF_TIMEOUT_MAX_MS, PDF_PRINT_TIMEOUT_MS + mb * PDF_TIMEOUT_PER_MB_MS);
}

/** PDF を作っている間のキャンバス（handleCanvasImageExport の opts.key — D11: 同じキャンバスの 2 つ目は保存の画面も Chromium も出さずに busy） */
const pdfInProgress = new Set<string>();

/**
 * 「PDF として保存…」（D4）: 保存の画面（PDF・既定は「題.pdf」— 場所は画像の保存と同じ: VS Code 単体 = .canvas のフォルダ・Notes = Downloads・
 * この起動の間は前に保存したフォルダ）→ md の PDF の書き出しと同じエンジン（printHtmlToPdf — 絵の大きさの 1 ページ・SVG のまま: buildSvgPdfHtml）
 * で PDF を作る → 保存の画面が返した URI に書く（拡張子が .pdf でなければ .pdf を足し、足した名前は新しく作るときだけ — 先にあれば PDF を作らずに
 * exists）。やめたら（保存の画面・進み具合の知らせ）何も書かない。同じキャンバスの PDF を作っている間は busy（D11）。思わぬ例外でも返事は返す
 * （pdf-failed — webview が知らせる）
 */
async function exportCanvasPdf(message: CanvasImageExportMessage, opts: { defaultDir: string; fallbackName?: string; key?: string }): Promise<CanvasImageExportResult> {
    const mode = 'pdf' as const;
    const key = typeof opts.key === 'string' ? opts.key : '';
    if (pdfInProgress.has(key)) { return { mode, ok: false, error: 'busy' }; }
    pdfInProgress.add(key);
    try {
        return await exportCanvasPdfOnce(message, opts);
    } catch (e) {
        console.warn('[Canvas] PDF export failed:', e instanceof Error ? e.message : String(e));
        return { mode, ok: false, error: 'pdf-failed' };
    } finally {
        pdfInProgress.delete(key);
    }
}

async function exportCanvasPdfOnce(message: CanvasImageExportMessage, opts: { defaultDir: string; fallbackName?: string }): Promise<CanvasImageExportResult> {
    const mode = 'pdf' as const;
    const svgText = typeof message.svg === 'string' ? message.svg : '';
    const problem = svgTextProblem(svgText);
    if (problem) { return { mode, ok: false, error: problem }; }
    const size = svgPageSize(svgText);
    if (!size) { return { mode, ok: false, error: 'invalid' }; }
    const stem = exportFileStem(message.name, opts.fallbackName);
    const picked = await pickSaveTarget(`${stem}.pdf`, { PDF: ['pdf'] }, opts.defaultDir);
    if ('error' in picked) { return { mode, ok: false, error: picked.error }; }
    const appended = path.posix.extname(picked.target.path).toLowerCase() !== '.pdf';
    const dest = appended ? picked.target.with({ path: picked.target.path + '.pdf' }) : picked.target;
    const fileName = path.posix.basename(dest.path);
    // 足した名前は保存の画面が上書きを確かめていない — もうあれば作らずに知らせる（書くときも 'wx' で確かめる — 間に作られても上書きしない）
    if (appended && await existsAt(dest)) { return { mode, ok: false, error: 'exists', fileName }; }
    const html = buildSvgPdfHtml({ svg: svgText, width: size.width, height: size.height, title: stem });
    const timeoutMs = canvasPdfTimeoutMs(svgText.length);
    let printed: PdfPrintResult;
    try {
        // やり直しの途中でやめても PDF はできない — 「作れませんでした」と出さずにやめた扱い（md の PDF の通知は変えない — エンジンの外で見る）
        printed = await withPdfProgress(async (token): Promise<PdfPrintResult> => {
            const r = await printHtmlToPdf(pdfEngineDeps(), html, { token, timeoutMs });
            return !r.ok && r.error === 'failed' && token.isCancellationRequested ? { ok: false, error: 'cancelled' } : r;
        });
    } catch (e) {
        console.warn('[Canvas] PDF export failed:', e instanceof Error ? e.message : String(e));
        return { mode, ok: false, error: 'pdf-failed' };
    }
    if (!printed.ok) {
        if (printed.error === 'browser-not-found') { return { mode, ok: false, error: 'browser' }; }
        if (printed.error === 'cancelled') { return { mode, ok: false, error: 'cancelled' }; }
        if (printed.error === 'timeout') {
            console.warn(`[Canvas] PDF export timed out after ${timeoutMs} ms (SVG ${svgText.length} chars)`);
            return { mode, ok: false, error: 'pdf-timeout' };
        }
        console.warn('[Canvas] PDF export failed:', String(printed.stderr || '').split(/\r?\n/).filter((l) => l.trim()).slice(-4).join(' / '));
        return { mode, ok: false, error: 'pdf-failed' };
    }
    const bytes = printed.bytes;
    if (!bytes || bytes.length < 5 || bytes.toString('latin1', 0, 5) !== '%PDF-') { return { mode, ok: false, error: 'pdf-failed' }; }
    const written = appended ? await writeNewFile(dest, bytes) : await writeChosenFile(dest, bytes);
    if (written !== 'ok') { return { mode, ok: false, error: written, fileName }; }
    lastSaveDir = dest.with({ path: path.posix.dirname(dest.path) });
    return { mode, ok: true, fileName };
}
