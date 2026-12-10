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
 * 知らせは webview が出す（返す結果で — Notes・VS Code 単体・Electron で同じ文言）。
 */
import * as vscode from 'vscode';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as crypto from 'crypto';
import { writeImageFileToClipboard } from './image-clipboard';

/** 受ける PNG・SVG の大きさの上限（長い辺 8192px の PNG でも収まる大きさ） */
export const CANVAS_EXPORT_MAX_BYTES = 200 * 1024 * 1024;

export type CanvasImageExportError = 'invalid' | 'too-large' | 'clipboard' | 'cancelled' | 'write-failed' | 'exists';

export interface CanvasImageExportMessage {
    mode?: unknown;
    png?: unknown;
    svg?: unknown;
    name?: unknown;
}

export interface CanvasImageExportResult {
    mode: 'copy' | 'save';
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

/** SVG の文字（webview の CanvasRender.exportSvgString — `<svg` で始まる）→ バイト列 */
export function encodeSvgText(v: unknown): Decoded {
    if (typeof v !== 'string' || !/^<svg[\s>]/.test(v)) { return { error: 'invalid' }; }
    if (v.length > CANVAS_EXPORT_MAX_BYTES) { return { error: 'too-large' }; }
    return { bytes: Buffer.from(v, 'utf8') };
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
let lastSaveDir: vscode.Uri | null = null;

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
 * exportCanvasImage / notesExportCanvasImage を処理する（D2 / D4 / D8）。
 * @param opts.defaultDir 保存の画面の既定のフォルダ（VS Code 単体 = .canvas のフォルダ・Notes = defaultNotesExportDir）
 * @param opts.fallbackName title が無いときの名前（VS Code 単体 = .canvas のファイル名）
 */
export async function handleCanvasImageExport(
    message: CanvasImageExportMessage,
    opts: { defaultDir: string; fallbackName?: string }
): Promise<CanvasImageExportResult> {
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
    const defaultName = `${stem}.${firstExt}`;
    const defaultUri = lastSaveDir ? vscode.Uri.joinPath(lastSaveDir, defaultName)
        : (opts.defaultDir ? vscode.Uri.file(path.join(opts.defaultDir, defaultName)) : undefined);
    let target: vscode.Uri | undefined;
    try {
        target = await vscode.window.showSaveDialog({ defaultUri, filters });
    } catch (e) {
        console.warn('[Canvas] save dialog failed:', e instanceof Error ? e.message : String(e));
        return { mode, ok: false, error: 'write-failed' };
    }
    if (!target) { return { mode, ok: false, error: 'cancelled' }; }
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
async function writeChosenFile(dest: vscode.Uri, bytes: Buffer): Promise<'ok' | 'write-failed'> {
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
async function writeNewFile(dest: vscode.Uri, bytes: Buffer): Promise<'ok' | 'exists' | 'write-failed'> {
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
