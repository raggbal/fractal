/**
 * canvas-png.ts — キャンバスの中身を AI が見る絵（PNG）にする（spec 20261215-2337-canvas-diagram D2 / D7 / ADR-0023）
 *
 * - 絵の元の SVG は正典 src/shared/canvas-svg-render.js（形・線の計算は画面と同じ canvas-model.js — 写さない: L-20261027-mcp-mirror-drift）。
 *   それを resvg（@resvg/resvg-wasm — MPL-2.0。wasm は bundle の隣 plugin/server/vendor/resvg.wasm — build.mjs が写す）で PNG にする。
 *   開いている Fractal には描かせない（MCP は単独で動く — ADR-0012）
 * - 文字はその機械のフォント（canvas-fonts.ts — 同梱しない）。見つからなければ warnings
 * - 画像・アイコン・フレームの角のアイコンは note の中のファイルだけを読む（正典 readCanvasExportImages — `..`・絶対パス・スキームを通さない
 *   isSafeFileSrc、symlink の先が note の外なら読まない、中身が画像の形のものだけ、大きさと時間の上限）。読めない・この絵で描けない形
 *   （WebP・BMP・AVIF・ICO — resvg が描かない）の画像は枠で描いて warnings。画素の多すぎる画像（1 枚 5000 万画素・合計 1 億画素 — resvg は全部の
 *   画素を読むので、小さいファイルでも何 GB にもなる）も読まずに枠で描いて warnings（image-too-large）
 * - リンクカードの題は正典 resolveCanvasLinks（folders = 登録した note のフォルダ — 無ければこの note だけ。ほかの note のリンクは種類と URL）、
 *   ファイルのカードの「見つかりません」は正典 resolveCanvasFiles
 * - 長い辺は maxSide（既定・上限 2048px）まで。大きい図は縮めて scale を返す（拡大はしない）。frameId（そのフレームと上の名前）か rect（world px）で
 *   範囲を指定できる。2000 個の item で 3 秒以内（D7 — 試験 DGM-AC-5 TC-PERF-）
 *
 * tool への登録（fractal_diagram の preview）は tools-diagram.ts が呼ぶ（ここは tool の形を持たない）。
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { initWasm, Resvg } from '@resvg/resvg-wasm';
// @ts-ignore — CJS の素の JS（webview・host と共用。module.exports = api）
import svgRenderCjs from '../../../src/shared/canvas-svg-render.js';
// @ts-ignore — CJS の素の JS（正典 — アイコンのいちばん多い色の数え方）
import canvasModelCjs from '../../../src/shared/canvas-model.js';
// @ts-ignore — CJS（webview と共用）。In-App リンク（fractal://）の読み方
import inAppLinkCjs from '../../../src/shared/inapp-link-utils.js';
import { imageNaturalSize, readCanvasExportImages, resolveCanvasFiles, resolveCanvasLinks } from '../../../src/shared/notes-canvas-host';
import type { CanvasLinkInfo } from '../../../src/shared/notes-canvas-host';
import { resolveMdFilesDir, resolveMdImagesDir } from '../../../src/shared/flat-layout';
import { webviewMessages } from '../../../src/i18n/locales/en';
import { ToolError, isInside, requireAbs, requireDir } from './guard';
import { defaultFamilyOf, fontMetricsOf, loadPreviewFonts, makeTextRuns } from './canvas-fonts';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const SR: any = svgRenderCjs;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const InAppLink: any = inAppLinkCjs;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const CM: any = canvasModelCjs;

/** PNG の長い辺の上限（px — spec D7）。maxSide はこれより大きくしても 2048 */
export const PREVIEW_MAX_SIDE = 2048;
/** maxSide の下限（px — これより小さい絵は形が分からない） */
export const PREVIEW_MIN_SIDE = 64;
/** これより縮めると 14px の文字が 5px より小さくなる（読めない — frameId か rect で範囲を絞るよう知らせる） */
const READABLE_SCALE = 0.35;
/** 画像を読む時間の上限（ms — 応答しないネットワークのドライブで待ち続けない。過ぎた画像は枠で描く） */
const IMAGE_READ_DEADLINE_MS = 5000;
/** resvg が描ける画像の形（data URL — 正典 readCanvasExportImages の mime） */
const DRAWABLE_IMAGE = /^data:image\/(png|jpeg|gif|svg\+xml);base64,/i;
/**
 * 1 つの画像（PNG・JPEG・GIF — resvg が画素に戻す形）の画素の数の上限と、1 枚の絵の合計の上限（画素 × 4 バイトを読む — 小さいファイルでも
 * 16000 × 16000 は 1GB を超えて戻らない: 2026-12-16 の見直し 10）。超える画像は枠だけ描いて warnings（image-too-large）。SVG は描く大きさで描く
 */
const MAX_IMAGE_PIXELS = 50_000_000;
const MAX_TOTAL_IMAGE_PIXELS = 100_000_000;
/** 1 つの種類の警告の数の上限（多い分はまとめて数だけ） */
const MAX_WARNINGS_PER_CODE = 20;

export interface CanvasPngRect { x: number; y: number; w: number; h: number }

export interface CanvasPngOptions {
    /** キャンバスのある note のフォルダ（outline.note のあるフォルダ — 絶対パス）。画像・ファイルはこの中だけを読む */
    noteDir: string;
    /** キャンバスのファイル（絶対パス — 画像の src の基点。無ければ note の直下の <id>.canvas — キャンバスはいつも note の直下） */
    canvasPath?: string;
    /** このフレームの範囲（フレームの箱と上の名前 + 余白）だけを描く */
    frameId?: string;
    /** この範囲（world px）だけを描く（frameId より先） */
    rect?: CanvasPngRect;
    /** PNG の長い辺の上限（px — 既定・上限 2048） */
    maxSide?: number;
    /** リンクカードの題を引く note のフォルダ（登録した note — 無ければ noteDir だけ） */
    folders?: string[];
}

export type CanvasPngWarningCode = 'font-missing' | 'cjk-font-missing' | 'font-unreadable' | 'image-unreadable' | 'image-unsupported' | 'image-too-large'
    | 'scaled-down' | 'empty' | 'frame-hidden' | 'more';

export interface CanvasPngWarning { code: CanvasPngWarningCode; message: string; src?: string; reason?: string; file?: string }

export interface CanvasPngResult {
    png: Buffer;
    width: number;
    height: number;
    /** 1 world px の画素の数（1 = 縮めていない） */
    scale: number;
    /** 描いた範囲（world px） */
    rect: CanvasPngRect;
    /** 描いた item・線の数 */
    items: number;
    edges: number;
    warnings: CanvasPngWarning[];
}

// ─── resvg の wasm ──────────────────────────────────

let wasmReady: Promise<void> | null = null;

/** wasm の置き場: bundle（plugin/server/server.mjs）の隣の vendor/resvg.wasm（build.mjs が写す）→ ソースから動かすときは node_modules */
function wasmCandidates(): string[] {
    const out: string[] = [];
    try { out.push(path.join(path.dirname(fileURLToPath(import.meta.url)), 'vendor', 'resvg.wasm')); } catch { /* import.meta.url が file: でない */ }
    try { out.push(createRequire(import.meta.url).resolve('@resvg/resvg-wasm/index_bg.wasm')); } catch { /* bundle の外の node_modules は無い */ }
    return out;
}

/** resvg の wasm を 1 回だけ読む（失敗したら次の呼び出しでもう一度） */
function ensureResvg(): Promise<void> {
    if (!wasmReady) {
        wasmReady = (async () => {
            const file = wasmCandidates().find((p) => { try { return fs.statSync(p).isFile(); } catch { return false; } });
            if (!file) {
                throw new ToolError('FAILED', 'PNG を作る部品（resvg の wasm — plugin/server/vendor/resvg.wasm）が見つかりません。plugin を入れ直してください（npm run build:mcp）');
            }
            await initWasm(fs.readFileSync(file));
        })();
        wasmReady.catch(() => { wasmReady = null; });
    }
    return wasmReady;
}

// ─── アイコンのいちばん多い色（アイコンフレームの色 — ユーザー依頼 2026-12-16）─────────

/** 色を数えるのに画素にするアイコンの画素の数の上限（これより多い PNG は数えない — 色なし。アイコンは数十〜数百 px） */
const ICON_COLOR_MAX_PIXELS = 16_000_000;

/**
 * アイコン（集から読んだ SVG / PNG の中身）のいちばん多い色 '#rrggbb' | null — 画面の「フレームにする」と同じ数え方（canvas-render.js の
 * imageDominantColor: 画像を長い辺 CanvasModel.DOMINANT_SAMPLE_PX まで — 小さなアイコンは元の大きさ — の画素にして、正典
 * CanvasModel.dominantColorOfPixels で数える）。画面は canvas に描き、ここは resvg で描く（画素は resvg の掛けた透明度を戻して画面の getImageData と
 * 同じ形に）。SVG が描けなければ中の fill / stroke / stop-color の色を数える（正典 svgDominantColor — 画面も画素を読めないときは同じ）。PNG が描け
 * なければ・画素が多すぎれば null（= 型のグループの色）
 */
export async function iconDominantColor(buffer: Buffer, ext: 'svg' | 'png'): Promise<string | null> {
    const fallback = () => (ext === 'svg' ? CM.svgDominantColor(buffer.toString('utf8')) : null);
    try {
        const nat = imageNaturalSize(buffer);
        const sample = Number(CM.DOMINANT_SAMPLE_PX) || 64;
        const nw = nat && nat.w > 0 ? nat.w : sample, nh = nat && nat.h > 0 ? nat.h : sample;
        if (nw * nh > ICON_COLOR_MAX_PIXELS) { return fallback(); }
        const k = Math.min(1, sample / Math.max(nw, nh));
        const w = Math.max(1, Math.round(nw * k)), h = Math.max(1, Math.round(nh * k));
        // 画面の drawImage(img, 0, 0, w, h) と同じ大きさ（縦横を w × h に合わせる）
        const svg = ext === 'svg'
            ? buffer
            : `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="${w}" height="${h}"><image width="${w}" height="${h}" preserveAspectRatio="none" xlink:href="data:image/png;base64,${buffer.toString('base64')}"/></svg>`;
        await ensureResvg();
        const r = new Resvg(svg, { fitTo: ext === 'svg' ? { mode: 'width', value: w } : { mode: 'original' }, font: { fontBuffers: [] }, shapeRendering: 2, imageRendering: 0 });
        try {
            const img = r.render();
            try {
                const px = img.pixels;
                const data = new Uint8ClampedArray(px.length);
                for (let i = 0; i + 3 < px.length; i += 4) {
                    const a = px[i + 3];
                    // resvg の画素は透明度を掛けた形（premultiplied）— 画面の getImageData（掛けていない形）に戻す
                    if (a > 0 && a < 255) { data[i] = px[i] * 255 / a; data[i + 1] = px[i + 1] * 255 / a; data[i + 2] = px[i + 2] * 255 / a; } else { data[i] = px[i]; data[i + 1] = px[i + 1]; data[i + 2] = px[i + 2]; }
                    data[i + 3] = a;
                }
                return CM.dominantColorOfPixels(data);
            } finally { img.free(); }
        } finally { r.free(); }
    } catch {
        return fallback();
    }
}

// ─── 警告 ───────────────────────────────────────────

class Warnings {
    readonly list: CanvasPngWarning[] = [];
    private counts = new Map<string, number>();
    private over = new Map<string, number>();
    add(w: CanvasPngWarning): void {
        const n = (this.counts.get(w.code) || 0) + 1;
        this.counts.set(w.code, n);
        if (n <= MAX_WARNINGS_PER_CODE) { this.list.push(w); } else { this.over.set(w.code, (this.over.get(w.code) || 0) + 1); }
    }
    done(): CanvasPngWarning[] {
        for (const [code, n] of this.over) { this.list.push({ code: 'more', message: `${code} の警告がほかに ${n} 件あります`, reason: code }); }
        return this.list;
    }
}

const IMAGE_ERROR_TEXT: Record<string, string> = {
    unsafe: 'note の中の相対パスではない', outside: 'note の外を指している（symlink の先も）', missing: 'ファイルが無い',
    'not-image': '中身が画像ではない', 'too-large': '大きすぎる', 'read-failed': '読めなかった（時間切れも）',
};

/** data URL の画像（PNG・JPEG・GIF）の画素の大きさ（頭だけを戻して読む — 読めなければ全部を戻す。SVG・読めない形は null） */
function rasterPixels(dataUrl: string): { w: number; h: number } | null {
    const m = /^data:image\/(png|jpeg|gif);base64,/i.exec(dataUrl);
    if (!m) { return null; }
    const body = dataUrl.slice(m[0].length);
    const head = imageNaturalSize(Buffer.from(body.slice(0, 256 * 1024), 'base64'));
    return head || imageNaturalSize(Buffer.from(body, 'base64'));
}

function validRect(r: unknown): r is CanvasPngRect {
    const o = r as CanvasPngRect;
    return !!o && typeof o === 'object' && [o.x, o.y, o.w, o.h].every((v) => typeof v === 'number' && Number.isFinite(v)) && o.w > 0 && o.h > 0 &&
        o.w <= 1e6 && o.h <= 1e6;
}

/**
 * キャンバスの中身（正典 canvas-model の parseCanvas の canvas）を PNG にする。
 * 失敗は ToolError（INVALID = 引数の形・NOT_FOUND = frameId のフレームが無い / noteDir が無い・FAILED = PNG を作れない）
 */
export async function renderCanvasPng(doc: unknown, opts: CanvasPngOptions): Promise<CanvasPngResult> {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const d = doc as any;
    if (!d || typeof d !== 'object' || !Array.isArray(d.items) || !Array.isArray(d.edges)) {
        throw new ToolError('INVALID', 'キャンバスの中身（Fractal のキャンバスの形 — items と edges を持つもの）を渡してください');
    }
    const o = opts || ({} as CanvasPngOptions);
    const noteDir = requireAbs(o.noteDir, 'noteDir');
    requireDir(noteDir, 'noteDir');
    let canvasAbs: string;
    if (o.canvasPath !== undefined) {
        canvasAbs = requireAbs(o.canvasPath, 'canvasPath');
        if (!isInside(noteDir, canvasAbs)) { throw new ToolError('INVALID', `canvasPath（${canvasAbs}）が noteDir（${noteDir}）の中にありません`); }
    } else {
        const id = typeof d.id === 'string' && /^[^\\/:*?"<>|\x00-\x1f]+$/.test(d.id) ? d.id : 'canvas';
        canvasAbs = path.join(noteDir, `${id}.canvas`);
    }
    let side = PREVIEW_MAX_SIDE;
    if (o.maxSide !== undefined) {
        if (typeof o.maxSide !== 'number' || !Number.isFinite(o.maxSide) || o.maxSide < PREVIEW_MIN_SIDE) {
            throw new ToolError('INVALID', `maxSide は ${PREVIEW_MIN_SIDE} 以上の数（px）にしてください（${String(o.maxSide)}）`);
        }
        side = Math.min(PREVIEW_MAX_SIDE, Math.floor(o.maxSide));
    }
    if (o.rect !== undefined && !validRect(o.rect)) {
        throw new ToolError('INVALID', 'rect は { x, y, w, h }（world px の数 — w・h は 0 より大きく 1000000 まで）にしてください');
    }
    if (o.frameId !== undefined && (typeof o.frameId !== 'string' || !o.frameId)) { throw new ToolError('INVALID', 'frameId はフレームの id（文字）にしてください'); }

    const region = SR.previewRegion(d, { rect: o.rect, frameId: o.rect ? undefined : o.frameId });
    if (region.error === 'frame-not-found') { throw new ToolError('NOT_FOUND', `フレーム ${String(o.frameId)} がこのキャンバスにありません`, { frameId: o.frameId }); }
    if (region.error === 'not-a-frame') { throw new ToolError('INVALID', `${String(o.frameId)} はフレームではありません（frameId にはフレームの id を）`, { frameId: o.frameId }); }
    if (region.error) { throw new ToolError('INVALID', `描く範囲を決められません（${String(region.error)}）`); }
    const rect: CanvasPngRect = region.rect;
    const scale = Math.min(1, side / Math.max(rect.w, rect.h));
    const warn = new Warnings();
    if (region.empty) { warn.add({ code: 'empty', message: 'キャンバスに見えるもの（item・線）がありません（非表示のレイヤーのものは描きません）' }); }
    if (region.frame && region.frame.hidden) { warn.add({ code: 'frame-hidden', message: `フレーム ${region.frame.id} は非表示のレイヤーにあるので描いていません（範囲だけ描きました）` }); }

    // ── 読む物（範囲に描く item が使うものだけ — 正典の判定で note の中だけ）──
    const assets = SR.regionAssets(d, rect) as { images: string[]; links: string[]; files: string[] };
    const hrefs = new Map<string, string>();
    let pixelsUsed = 0;
    if (assets.images.length) {
        const read = await readCanvasExportImages(canvasAbs, [noteDir, resolveMdImagesDir(noteDir)], assets.images, { deadlineMs: IMAGE_READ_DEADLINE_MS });
        for (const r of read) {
            if (r.dataUrl && DRAWABLE_IMAGE.test(r.dataUrl)) {
                // 画素の数を画像の頭から読む（正典 imageNaturalSize）。多すぎる画像は描かない（resvg が全部の画素を読む）
                const px = rasterPixels(r.dataUrl);
                if (px && (px.w * px.h > MAX_IMAGE_PIXELS || pixelsUsed + px.w * px.h > MAX_TOTAL_IMAGE_PIXELS)) {
                    warn.add({ code: 'image-too-large', src: r.src, reason: `${px.w}x${px.h}`,
                        message: `画素が多すぎる画像なので枠だけ描きました（${px.w} × ${px.h} — 1 枚 ${MAX_IMAGE_PIXELS / 1e6} 百万画素・合計 ${MAX_TOTAL_IMAGE_PIXELS / 1e6} 百万画素まで）: ${r.src}` });
                    continue;
                }
                if (px) { pixelsUsed += px.w * px.h; }
                hrefs.set(r.src, r.dataUrl);
                continue;
            }
            if (r.dataUrl) {
                const kind = (/^data:image\/([a-z0-9.+-]+);/i.exec(r.dataUrl) || [])[1] || '?';
                warn.add({ code: 'image-unsupported', src: r.src, reason: kind, message: `この絵では描けない形の画像なので枠だけ描きました（${kind} — 描けるのは PNG・JPEG・GIF・SVG）: ${r.src}` });
            } else {
                warn.add({ code: 'image-unreadable', src: r.src, reason: r.error, message: `画像を読めないので枠だけ描きました（${IMAGE_ERROR_TEXT[r.error || ''] || r.error}）: ${r.src}` });
            }
        }
    }
    const folders = Array.isArray(o.folders) && o.folders.length ? o.folders.filter((f) => typeof f === 'string' && path.isAbsolute(f)) : [noteDir];
    const linkInfo: Record<string, CanvasLinkInfo> = {};
    if (assets.links.length) {
        const known = new Set(folders.map((f) => path.basename(f)));
        for (const r of resolveCanvasLinks(folders, assets.links)) {
            // 題を引けない note（登録した note に無い名前）のリンクは「見つかりません」にしない（種類と URL — 画面の読み込み中と同じ）
            let p: { noteFolderName?: string } | null = null;
            try { p = InAppLink.parseFractalLink(String(r.url)); } catch { p = null; }
            if (r.missing && (!p || !p.noteFolderName || !known.has(p.noteFolderName))) { continue; }
            linkInfo[r.url] = r;
        }
    }
    const fileInfo: Record<string, { missing: boolean; size?: number }> = {};
    if (assets.files.length) {
        for (const r of resolveCanvasFiles(canvasAbs, [resolveMdFilesDir(noteDir)], assets.files)) { fileInfo[r.src] = { missing: r.missing, size: r.size }; }
    }

    // ── 文字のフォント（その機械のもの）──
    const fonts = loadPreviewFonts();
    for (const w of fonts.warnings) { warn.add(w); }
    const family = defaultFamilyOf(fonts);

    const out = SR.renderSvg(d, {
        rect, scale,
        imageHref: (src: string) => hrefs.get(src) || null,
        linkInfo, fileInfo,
        messages: webviewMessages,
        textRuns: makeTextRuns(fonts),
        fontMetrics: fontMetricsOf(fonts),
        fontFamily: family ? `'${family}', sans-serif` : undefined,
    });
    if (out.error) { throw new ToolError('INVALID', `絵を作れません（${String(out.error)}）`); }
    const reported = new Set(warn.list.map((w) => w.src).filter(Boolean));
    for (const src of out.missingImages as string[]) {
        if (!reported.has(src)) { warn.add({ code: 'image-unreadable', src, reason: 'not-read', message: `画像を読めないので枠だけ描きました: ${src}` }); }
    }

    await ensureResvg();
    let png: Buffer, width: number, height: number;
    try {
        const r = new Resvg(out.svg, {
            fitTo: { mode: 'original' },
            font: family
                ? { fontBuffers: fonts.buffers, defaultFontFamily: family, sansSerifFamily: family, serifFamily: family, monospaceFamily: family, cursiveFamily: family, fantasyFamily: family }
                : { fontBuffers: [] },
            shapeRendering: 2, textRendering: 1, imageRendering: 0,
        });
        try {
            const img = r.render();
            try {
                png = Buffer.from(img.asPng());
                width = img.width;
                height = img.height;
            } finally { img.free(); }
        } finally { r.free(); }
    } catch (e) {
        if (e instanceof ToolError) { throw e; }
        throw new ToolError('FAILED', `PNG を作れませんでした（resvg: ${String((e as Error)?.message || e)}）`);
    }
    if (scale < READABLE_SCALE || out.greekedTexts > 0) {
        warn.add({
            code: 'scaled-down',
            message: `範囲（${Math.round(rect.w)} × ${Math.round(rect.h)}）が大きいので ${Math.round(scale * 100)}% に縮めました` +
                (out.greekedTexts > 0 ? `。読めない大きさの文字（${out.greekedTexts} 行）は字の代わりに薄い帯で描いています` : '') +
                '。文字を読むときは frameId か rect で範囲を絞ってください',
        });
    }
    return { png, width, height, scale, rect, items: out.items, edges: out.edges, warnings: warn.done() };
}
