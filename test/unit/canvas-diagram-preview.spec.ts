/**
 * canvas-diagram-preview.spec.ts — AI 用の絵（キャンバスの中身 → SVG → resvg の PNG — spec 20261215-2337-canvas-diagram D2 / D7・ADR-0023）
 *
 * - DGM-AC-3: preview の側（agent-capability/server-src/src/canvas-png.ts の renderCanvasPng・src/shared/canvas-svg-render.js）:
 *   付箋・図形・フレーム・画像・アイコン・矢じり・線のラベル・日本語の文字が PNG に出る（決めた点の画素の色・文字のある所の画素）。
 *   長い辺 2048px まで（maxSide — 縮めて scale を返す）・範囲の指定（frameId / rect）・warnings（読めない画像・描けない形の画像・縮めすぎ・
 *   フォントが無い）。画像は note の中のファイルだけ（`..`・絶対パス・外への symlink は読まない — 正典 readCanvasExportImages）。
 *   非表示のレイヤーは描かない・重なり順は画面と同じ。形と線の計算は画面と同じ正典（canvas-model.js の「描く形と色」— 画面の canvas-render.js
 *   も AI 用の絵も同じ関数を呼ぶ: 正典を替えると両方の絵が変わる）。線の太さ・破線の間隔は canvas.css と正典で同じ値
 * - DGM-AC-5 TC-PERF-01: 2000 item（文字のある付箋・図形と線 1000 本 — 長い辺 2048 に縮める・読めない大きさの文字は行の帯）の PNG が 3 秒以内。
 *   TC-PERF-02: 読める大きさの文字の 2000 item（倍率 1 — 字の形で描く）も 3 秒以内
 *
 * 本番と同じ道: canvas-png.ts を build.mjs と同じ esbuild の設定（server-src/bundle-options.mjs の mcpBundleOptions）で一時フォルダへ bundle し、
 * build.mjs が写した plugin/server/vendor/resvg.wasm をその隣の vendor/ に置いて読む（bundle の中の import.meta.url から wasm を探す）。
 * 画面は test/html/standalone-canvas.html（本物の canvas.js / canvas-render.js / canvas-model.js）。
 *
 * 落ちることの確かめ方（2026-12-16 に確かめた — 戻したら作り直す）:
 *   - canvas-render.js の shapeGeometry を切り出す前の自前の形（HEAD の r2 〜 shapeGeometry）に戻す → 「形と線の計算は画面と AI 用の絵で同じ正典」
 *     の「画面の図形の path = 正典 shapeGeometry」が落ちる。canvas-svg-render.js の drawShape が自前の四角を描く → 同じ試験の「AI 用の絵の図形」が落ちる
 *   - canvas-svg-render.js の markerId の始点の 180° 回しを外す・marker の overflow="visible" を外す → 「付箋・図形・…」の「始点の矢じり」が落ちる
 *   - canvas-fonts.ts の loadPreviewFonts が和文の書体を返さない → 「付箋・図形・…」（線のラベルの文字・日本語の文字）と「その機械のフォント」が落ちる
 *   - canvas-png.ts で画像を readCanvasExportImages でなく fs.readFileSync で読む → 「note の中のファイルだけ」が落ちる
 *   - canvas-png.ts の Math.min(PREVIEW_MAX_SIDE, …) を外す → 「長い辺は maxSide（既定・上限 2048px）まで」が落ちる
 */
import { test, expect } from '@playwright/test';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as zlib from 'zlib';

// eslint-disable-next-line @typescript-eslint/no-var-requires
const CM = require('../../src/shared/canvas-model.js');
// eslint-disable-next-line @typescript-eslint/no-var-requires
const SR = require('../../src/shared/canvas-svg-render.js');
// eslint-disable-next-line @typescript-eslint/no-var-requires
const PALETTE: Array<{ name: string; hex: string }> = require('../../src/shared/notes-color-palette.js').NOTES_COLOR_PALETTE;

const ROOT = path.resolve(__dirname, '../..');
const VENDOR_WASM = path.join(ROOT, 'agent-capability', 'plugin', 'server', 'vendor', 'resvg.wasm');
const BG = '#f2f2f4';

type Rect = { x: number; y: number; w: number; h: number };
type Warning = { code: string; message: string; src?: string; reason?: string };
type PngResult = { png: Buffer; width: number; height: number; scale: number; rect: Rect; items: number; edges: number; warnings: Warning[] };
type Mod = {
    renderCanvasPng: (doc: unknown, opts: Record<string, unknown>) => Promise<PngResult>;
    loadPreviewFonts: (opts?: Record<string, unknown>) => { buffers: Uint8Array[]; files: string[]; latin: any; latinBold: any; cjk: any; cjkBold: any; warnings: Warning[] };
};

let tmpRoot: string;
let mod: Mod;
let coldMs = 0;

test.beforeAll(async () => {
    expect(fs.existsSync(VENDOR_WASM), 'plugin/server/vendor/resvg.wasm が無い（npm run compile か node agent-capability/server-src/build.mjs）').toBe(true);
    tmpRoot = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'canvas-preview-')));
    const serverDir = path.join(tmpRoot, 'server');
    fs.mkdirSync(path.join(serverDir, 'vendor'), { recursive: true });
    const entry = path.join(tmpRoot, 'entry.mjs');
    fs.writeFileSync(entry, [
        `export { renderCanvasPng } from ${JSON.stringify(path.join(ROOT, 'agent-capability/server-src/src/canvas-png.ts'))};`,
        `export { loadPreviewFonts } from ${JSON.stringify(path.join(ROOT, 'agent-capability/server-src/src/canvas-fonts.ts'))};`,
    ].join('\n'));
    const { mcpBundleOptions } = await import(/* webpackIgnore: true */ path.join(ROOT, 'agent-capability/server-src/bundle-options.mjs'));
    const out = path.join(serverDir, 'server.mjs');
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    await require('esbuild').build(mcpBundleOptions(entry, out));
    fs.copyFileSync(VENDOR_WASM, path.join(serverDir, 'vendor', 'resvg.wasm'));
    mod = await import(/* webpackIgnore: true */ out);
    // 最初の 1 回（wasm を読む・フォントを探して読む）
    const t0 = Date.now();
    const d = CM.createCanvas({ id: 'warm', title: 'Warm' });
    CM.addItem(d, 'sticky', { x: 0, y: 0, text: 'warm up 準備' });
    await mod.renderCanvasPng(d, { noteDir: mkNote('warm').dir });
    coldMs = Date.now() - t0;
});
test.afterAll(() => {
    try { fs.rmSync(tmpRoot, { recursive: true, force: true }); } catch { /* ignore */ }
});

// ─── PNG を読む・作る（試験の道具 — 本物のコードは使わない）──────────────

const CRC_TABLE = (() => {
    const t = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
        let c = n;
        for (let k = 0; k < 8; k++) { c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; }
        t[n] = c >>> 0;
    }
    return t;
})();
function crc32(b: Buffer): number {
    let c = 0xffffffff;
    for (let i = 0; i < b.length; i++) { c = CRC_TABLE[(c ^ b[i]) & 0xff] ^ (c >>> 8); }
    return (c ^ 0xffffffff) >>> 0;
}
const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function encodePng(w: number, h: number, pixel: (x: number, y: number) => [number, number, number, number]): Buffer {
    const raw = Buffer.alloc((w * 4 + 1) * h);
    for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) { const p = pixel(x, y), o = y * (w * 4 + 1) + 1 + x * 4; raw[o] = p[0]; raw[o + 1] = p[1]; raw[o + 2] = p[2]; raw[o + 3] = p[3]; }
    }
    const chunk = (type: string, data: Buffer) => {
        const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
        const td = Buffer.concat([Buffer.from(type, 'latin1'), data]);
        const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
        return Buffer.concat([len, td, crc]);
    };
    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 6;
    return Buffer.concat([PNG_SIG, chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

interface Img { width: number; height: number; at(x: number, y: number): [number, number, number, number] }

function decodePng(buf: Buffer): Img {
    expect(buf.subarray(0, 8).equals(PNG_SIG), 'PNG の頭の形').toBe(true);
    let o = 8, width = 0, height = 0, depth = 0, type = 0;
    const idat: Buffer[] = [];
    while (o < buf.length) {
        const len = buf.readUInt32BE(o), tag = buf.toString('latin1', o + 4, o + 8), data = buf.subarray(o + 8, o + 8 + len);
        if (tag === 'IHDR') { width = data.readUInt32BE(0); height = data.readUInt32BE(4); depth = data[8]; type = data[9]; }
        if (tag === 'IDAT') { idat.push(data); }
        o += 12 + len;
        if (tag === 'IEND') { break; }
    }
    expect(depth, 'PNG の色の深さ').toBe(8);
    const bpp = type === 6 ? 4 : type === 2 ? 3 : 0;
    expect(bpp, `PNG の色の形（${type}）`).toBeGreaterThan(0);
    const raw = zlib.inflateSync(Buffer.concat(idat));
    const stride = width * bpp, px = Buffer.alloc(stride * height);
    for (let y = 0; y < height; y++) {
        const f = raw[y * (stride + 1)], src = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
        for (let x = 0; x < stride; x++) {
            const a = x >= bpp ? px[y * stride + x - bpp] : 0, b = y ? px[(y - 1) * stride + x] : 0, c = x >= bpp && y ? px[(y - 1) * stride + x - bpp] : 0;
            let v = src[x];
            if (f === 1) { v += a; } else if (f === 2) { v += b; } else if (f === 3) { v += (a + b) >> 1; } else if (f === 4) {
                const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
                v += pa <= pb && pa <= pc ? a : (pb <= pc ? b : c);
            }
            px[y * stride + x] = v & 0xff;
        }
    }
    return {
        width, height,
        at: (x: number, y: number) => {
            const i = (Math.max(0, Math.min(height - 1, y)) * width + Math.max(0, Math.min(width - 1, x))) * bpp;
            return [px[i], px[i + 1], px[i + 2], bpp === 4 ? px[i + 3] : 255];
        },
    };
}

function rgb(hex: string): [number, number, number] {
    const h = hex.replace('#', '');
    return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
}
const paletteHex = (name: string) => (PALETTE.find((p) => p.name === name) as { hex: string }).hex;

/** world の点（wx, wy）の画素（その点を含む画素） */
function pixelAt(img: Img, r: PngResult, wx: number, wy: number): [number, number, number, number] {
    return img.at(Math.floor((wx - r.rect.x) * r.scale), Math.floor((wy - r.rect.y) * r.scale));
}
function expectColor(c: number[], hex: string, what: string, tol = 3) {
    const e = rgb(hex);
    const ok = Math.abs(c[0] - e[0]) <= tol && Math.abs(c[1] - e[1]) <= tol && Math.abs(c[2] - e[2]) <= tol;
    expect(ok, `${what}: ${JSON.stringify(c.slice(0, 3))} は ${hex}（${JSON.stringify(e)}）のはず`).toBe(true);
}
function lum(c: number[]): number { return 0.299 * c[0] + 0.587 * c[1] + 0.114 * c[2]; }
/** world の箱の中の「濃い画素」（文字のインク）の印の並び（1 = 濃い） */
function inkMask(img: Img, r: PngResult, box: Rect, threshold = 110): number[] {
    const out: number[] = [];
    for (let y = Math.floor((box.y - r.rect.y) * r.scale); y < Math.floor((box.y + box.h - r.rect.y) * r.scale); y++) {
        for (let x = Math.floor((box.x - r.rect.x) * r.scale); x < Math.floor((box.x + box.w - r.rect.x) * r.scale); x++) { out.push(lum(img.at(x, y)) < threshold ? 1 : 0); }
    }
    return out;
}
const sum = (a: number[]) => a.reduce((s, v) => s + v, 0);

// ─── fixture ─────────────────────────────────────────

function mkNote(name: string): { dir: string; images: string; files: string } {
    const dir = fs.mkdtempSync(path.join(tmpRoot, name + '-'));
    fs.writeFileSync(path.join(dir, 'outline.note'), JSON.stringify({ version: 1, items: [] }));
    const images = path.join(dir, 'images'), files = path.join(dir, 'files');
    fs.mkdirSync(images);
    fs.mkdirSync(files);
    return { dir, images, files };
}

/** 左半分が赤・右半分が青の 10 × 10 の PNG */
const RED_BLUE = encodePng(10, 10, (x) => (x < 5 ? [255, 0, 0, 255] : [0, 0, 255, 255]));
const ICON_SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48"><rect width="48" height="48" fill="#7aa116"/></svg>';

/** 全部の種類（決めた点の色を確かめる位置に置く — 下の画素の試験の座標と組） */
function allKinds(noteName: string) {
    const c = CM.createCanvas({ id: 'all-kinds', title: 'All kinds' });
    const add = (t: string, p: object) => CM.addItem(c, t, p);
    const ids: Record<string, string> = {};
    ids.frame = add('frame', { x: 0, y: 0, w: 1000, h: 600, text: '構成図 フレーム' }).id;
    ids.sticky = add('sticky', { x: 40, y: 40, w: 160, h: 120, color: 'yellow', text: '付箋 sticky' }).id;
    ids.a = add('shape', { x: 300, y: 40, w: 160, h: 100, shape: 'rect', color: 'blue', text: '四角' }).id;
    ids.b = add('shape', { x: 600, y: 40, w: 160, h: 100, shape: 'rect', color: 'green', text: 'Box B' }).id;
    ids.t1 = add('text', { x: 40, y: 220, w: 240, h: 40, text: '日本語の文字' }).id;
    ids.t2 = add('text', { x: 300, y: 220, w: 240, h: 40, text: '漢字表記の例' }).id;
    ids.image = add('image', { x: 40, y: 300, w: 100, h: 100, src: 'images/rb.png' }).id;
    ids.icon = add('image', { x: 200, y: 300, w: 48, h: 48, src: 'images/icon.svg', label: 'S3 アイコン' }).id;
    ids.missing = add('image', { x: 300, y: 300, w: 100, h: 80, src: 'images/missing.png' }).id;
    ids.link = add('link', { x: 440, y: 300, w: 260, h: 104, link: `fractal://note/${encodeURIComponent(noteName)}/md/memo` }).id;
    ids.file = add('file', { x: 440, y: 430, w: 240, h: 64, src: 'files/a.pdf', name: 'a.pdf', size: 2048 }).id;
    ids.frame2 = add('frame', { x: 1100, y: 0, w: 300, h: 200, text: 'Styled' }).id;
    CM.setFrameStyle(c, [ids.frame2], { corner: 'square', stroke: 'blue', fill: 'red', lineStyle: 'solid' });
    ids.hidden = add('sticky', { x: 1100, y: 300, w: 160, h: 120, color: 'red', text: '隠れる' }).id;
    CM.ensureLayers(c, 'Base');
    const layer = CM.addLayer(c, { name: 'Hidden' });
    CM.moveToLayer(c, [ids.hidden], [], layer.id);
    CM.setLayerVisible(c, layer.id, false);
    ids.edge = CM.addEdge(c, ids.a, ids.b, { label: 'つなぐ', fromEnd: 'arrow' }).id;
    return { doc: c, ids };
}

function allKindsNote(name: string) {
    const n = mkNote(name);
    fs.writeFileSync(path.join(n.images, 'rb.png'), RED_BLUE);
    fs.writeFileSync(path.join(n.images, 'icon.svg'), ICON_SVG);
    fs.writeFileSync(path.join(n.files, 'a.pdf'), Buffer.alloc(2048, 1));
    fs.writeFileSync(path.join(n.dir, 'memo.md'), '# 設計メモ\n\n本文の冒頭。\n');
    return n;
}

// ─── DGM-AC-3 ───────────────────────────────────────

test.describe('DGM-AC-3 preview の絵（キャンバスの中身 → PNG）', () => {
    test('DGM-AC-3: 付箋・図形・フレーム・画像・アイコン・矢じり・線のラベル・日本語の文字が PNG に出る（決めた点の画素の色・文字のある所の画素）', async () => {
        const note = allKindsNote('all');
        const { doc, ids } = allKinds(path.basename(note.dir));
        const r = await mod.renderCanvasPng(doc, { noteDir: note.dir });
        const img = decodePng(r.png);
        expect([img.width, img.height], 'PNG の IHDR の大きさ = 返した大きさ').toEqual([r.width, r.height]);
        expect(r.scale).toBe(1);
        // 範囲 = 見えている中身（フレームの上の名前も）+ 16px。非表示のレイヤーの付箋（y 300〜420）は範囲に入れない
        expect(r.rect.x).toBe(-16);
        expect(r.rect.x + r.rect.w).toBe(1400 + 16);
        expect(r.rect.y).toBeLessThanOrEqual(-16 - 18);
        expect(r.rect.y + r.rect.h).toBe(600 + 16);
        expect([r.width, r.height]).toEqual([r.rect.w, r.rect.h]);

        const bgRgb = CM.hexRgb(BG);
        // 付箋の色（色を白と 32% で混ぜた不透明な色 — canvas.css の .canvas-item--sticky）
        expectColor(pixelAt(img, r, 190, 150), CM.mixHex(paletteHex('yellow'), { r: 255, g: 255, b: 255 }, 32), '付箋の中');
        // 図形の中（色を白と 22%）と縁（正典 shapeGeometry の path — 1px 内側の 2px の線）
        expectColor(pixelAt(img, r, 450, 130), CM.mixHex(paletteHex('blue'), { r: 255, g: 255, b: 255 }, 22), '図形の中');
        expectColor(pixelAt(img, r, 300, 90), paletteHex('blue'), '図形の縁');
        // 既定のフレームの中（既定の薄い灰色を地の色と 4% — 正典 frameDefaultFillMix）・色を選んだフレームの中（12%）と線
        expectColor(pixelAt(img, r, 900, 550), CM.frameDefaultFillMix(bgRgb), '既定のフレームの中');
        expectColor(pixelAt(img, r, 1250, 100), CM.frameFillMix(paletteHex('red'), bgRgb), '色を選んだフレームの中');
        expectColor(pixelAt(img, r, 1100, 100), paletteHex('blue'), '色を選んだフレームの線');
        expectColor(pixelAt(img, r, 1050, 300), BG, 'フレームの外の地');
        // 非表示のレイヤーの付箋は描かない（地の色のまま）
        expectColor(pixelAt(img, r, 1180, 360), BG, '非表示のレイヤーの付箋の所');
        // 線（中心の y = 90 の 2px の線 — 正典 edgeGeometries の形・既定の色）と、両端の矢じり（線より太い — 線の 3px 上も線の色。始点の矢じりは
        // 外向き — 画面の orient="auto-start-reverse" と同じ向き: 先が A の縁 x = 460、後ろが線の上）
        expectColor(pixelAt(img, r, 480, 89), '#8e8e96', '線');
        expectColor(pixelAt(img, r, 594, 87), '#8e8e96', '終点の矢じり（線の 3px 上）');
        expectColor(pixelAt(img, r, 466, 87), '#8e8e96', '始点の矢じり（線の 3px 上 — 外向き）');
        expectColor(pixelAt(img, r, 480, 86), CM.frameDefaultFillMix(bgRgb), '矢じりの無い所の線の 3px 上（フレームの中の色）');
        // 線のラベル（線の真ん中のすぐ上 — 正典 edgeLabelPoint）に文字のインク
        const lp = CM.edgeLabelPoint(CM.edgeGeometries(doc, { visibleOnly: true })[ids.edge]);
        expect(sum(inkMask(img, r, { x: lp.x - 24, y: lp.y - 12, w: 48, h: 14 })), '線のラベルの文字').toBeGreaterThan(15);
        // 画像（左半分が赤・右半分が青 — 箱に収めて真ん中）とアイコン（SVG — 緑）とアイコンの名前
        expectColor(pixelAt(img, r, 60, 350), '#ff0000', '画像の左');
        expectColor(pixelAt(img, r, 120, 350), '#0000ff', '画像の右');
        expectColor(pixelAt(img, r, 224, 324), '#7aa116', 'アイコン（SVG）');
        expect(sum(inkMask(img, r, { x: 180, y: 352, w: 88, h: 16 })), 'アイコンの名前の文字').toBeGreaterThan(15);
        // 日本語の文字: どちらの箱にもインクがあり、違う字は違う形（豆腐 — 同じ四角 — ではない）
        const fonts = mod.loadPreviewFonts();
        if (fonts.cjk || process.platform === 'darwin') {   // macOS にはいつもヒラギノがある
            const m1 = inkMask(img, r, { x: 44, y: 224, w: 200, h: 24 }), m2 = inkMask(img, r, { x: 304, y: 224, w: 200, h: 24 });
            expect(sum(m1), '「日本語の文字」のインク').toBeGreaterThan(150);
            expect(sum(m2), '「漢字表記の例」のインク').toBeGreaterThan(150);
            const diff = m1.reduce((s, v, i) => s + (v !== m2[i] ? 1 : 0), 0);
            expect(diff, '違う字は違う形（四角の豆腐ではない）').toBeGreaterThan(Math.max(sum(m1), sum(m2)) * 0.3);
        } else {
            expect(r.warnings.map((w) => w.code), '和文のフォントが無い機械 — warnings で知らせる').toContain('cjk-font-missing');
        }
        // 読めない画像だけが warnings（枠と「画像を表示できません」で描く）。リンクカードの題は正典 resolveCanvasLinks で引いた md の H1
        expect(r.warnings.filter((w) => w.code !== 'more' && !/font/.test(w.code))).toEqual([
            expect.objectContaining({ code: 'image-unreadable', src: 'images/missing.png', reason: 'missing' }),
        ]);
        expect(sum(inkMask(img, r, { x: 456, y: 330, w: 200, h: 22 }, 100)), 'リンクカードの題（設計メモ）').toBeGreaterThan(40);
        expect(r.items).toBe(12);   // 非表示のレイヤーの付箋を除く 12 個
        expect(r.edges).toBe(1);
    });

    test('DGM-AC-3: 範囲の指定 — frameId はそのフレームと上の名前（+ 16px）だけ・rect はその範囲だけ。無いフレーム・フレームでない・形の違う rect は断る', async () => {
        const note = allKindsNote('range');
        const { doc, ids } = allKinds(path.basename(note.dir));
        const f = await mod.renderCanvasPng(doc, { noteDir: note.dir, frameId: ids.frame2 });
        expect(f.rect.x).toBe(1100 - 16);
        expect(f.rect.x + f.rect.w).toBe(1100 + 300 + 16);
        expect(f.rect.y + f.rect.h).toBe(200 + 16);
        expect(f.rect.y, 'フレームの上の名前の帯（13px の行 + 4px）も入る').toBeLessThanOrEqual(-16 - 18);
        expect([f.width, f.height]).toEqual([f.rect.w, f.rect.h]);
        const fi = decodePng(f.png);
        expectColor(pixelAt(fi, f, 1250, 100), CM.frameFillMix(paletteHex('red'), CM.hexRgb(BG)), 'frameId の絵のフレームの中');
        expect(sum(inkMask(fi, f, { x: 1100, y: -22, w: 60, h: 20 }, 120)), 'フレームの名前').toBeGreaterThan(10);

        const rr = await mod.renderCanvasPng(doc, { noteDir: note.dir, rect: { x: 30, y: 30, w: 200, h: 150 } });
        expect(rr.rect).toEqual({ x: 30, y: 30, w: 200, h: 150 });
        expect([rr.width, rr.height]).toEqual([200, 150]);
        expectColor(pixelAt(decodePng(rr.png), rr, 190, 150), CM.mixHex(paletteHex('yellow'), { r: 255, g: 255, b: 255 }, 32), 'rect の絵の付箋');
        expect(rr.items, '範囲に掛かる item だけを描く（フレーム・付箋）').toBe(2);

        const fail = async (opts: Record<string, unknown>) => {
            try { await mod.renderCanvasPng(doc, { noteDir: note.dir, ...opts }); } catch (e) { return e as { code: string; message: string }; }
            throw new Error('断るはず: ' + JSON.stringify(opts));
        };
        expect((await fail({ frameId: 'no-such-frame' })).code).toBe('NOT_FOUND');
        expect((await fail({ frameId: ids.sticky })).code).toBe('INVALID');
        expect((await fail({ rect: { x: 0, y: 0, w: -1, h: 10 } })).code).toBe('INVALID');
        expect((await fail({ rect: { x: 0, y: 0, w: Number.NaN, h: 10 } })).code).toBe('INVALID');
        expect((await fail({ noteDir: 'relative/dir' })).code).toBe('INVALID');
        expect((await fail({ noteDir: path.join(tmpRoot, 'no-such-note') })).code).toBe('NOT_FOUND');
    });

    test('DGM-AC-3: 長い辺は maxSide（既定・上限 2048px）まで — 大きい図は縮めて scale を返す（拡大しない）・読めないほど縮めたら warnings', async () => {
        const note = mkNote('big');
        const c = CM.createCanvas({ id: 'big', title: 'Big' });
        CM.addItem(c, 'sticky', { x: 0, y: 0, w: 160, h: 120, text: '左上' });
        CM.addItem(c, 'sticky', { x: 7900, y: 1900, w: 160, h: 120, text: '右下' });
        const big = await mod.renderCanvasPng(c, { noteDir: note.dir });
        expect(big.width).toBe(2048);
        expect(big.scale).toBeCloseTo(2048 / big.rect.w, 6);
        expect(big.height).toBe(Math.round(big.rect.h * big.scale));
        const bi = decodePng(big.png);
        expect([bi.width, bi.height]).toEqual([big.width, big.height]);
        expect(big.warnings.map((w) => w.code)).toContain('scaled-down');
        // 読めない大きさ（14px × 0.25 ≒ 3.6px）の文字は字の形でなく行の帯で描く（字の形を作らない — 2000 個でも速い）と知らせる
        expect(big.warnings.find((w) => w.code === 'scaled-down')?.message).toMatch(/帯/);
        expect(sum(inkMask(bi, big, { x: 7912, y: 1912, w: 136, h: 20 }, 235)), '帯の文字の所は地より濃い').toBeGreaterThan(0);
        expectColor(pixelAt(bi, big, 8000, 2000), CM.mixHex(paletteHex('yellow'), { r: 255, g: 255, b: 255 }, 32), '縮めた絵の右下の付箋', 6);

        const small = await mod.renderCanvasPng(c, { noteDir: note.dir, maxSide: 600 });
        expect(small.width).toBe(600);
        expect(small.height).toBe(Math.round(small.rect.h * (600 / small.rect.w)));
        expect(decodePng(small.png).width).toBe(600);
        const capped = await mod.renderCanvasPng(c, { noteDir: note.dir, maxSide: 99999 });
        expect(capped.width, 'maxSide は 2048 より大きくしても 2048').toBe(2048);

        const one = CM.createCanvas({ id: 'one', title: 'One' });
        CM.addItem(one, 'sticky', { x: 0, y: 0, w: 160, h: 120, text: '1 枚' });
        const o = await mod.renderCanvasPng(one, { noteDir: note.dir });
        expect(o.scale, '小さい図は拡大しない').toBe(1);
        expect([o.width, o.height]).toEqual([160 + 32, 120 + 32]);
        expect(o.warnings.map((w) => w.code)).not.toContain('scaled-down');
        let err: { code?: string } = {};
        try { await mod.renderCanvasPng(one, { noteDir: note.dir, maxSide: 10 }); } catch (e) { err = e as { code: string }; }
        expect(err.code).toBe('INVALID');

        const empty = await mod.renderCanvasPng(CM.createCanvas({ id: 'empty', title: 'Empty' }), { noteDir: note.dir });
        expect(empty.warnings.map((w) => w.code)).toContain('empty');
        expect(decodePng(empty.png).width).toBe(empty.width);
    });

    test('DGM-AC-3: 画像は note の中のファイルだけ（正典 readCanvasExportImages）— `..`・絶対パス・note の外への symlink・画像でない中身は読まずに枠で描いて warnings。描けない形（WebP など）も warnings', async () => {
        const note = mkNote('img-safety');
        const outside = path.join(tmpRoot, 'outside-magenta.png');
        fs.writeFileSync(outside, encodePng(8, 8, () => [255, 0, 255, 255]));
        fs.writeFileSync(path.join(note.images, 'ok.png'), encodePng(8, 8, () => [0, 200, 0, 255]));
        fs.symlinkSync(outside, path.join(note.images, 'link.png'));
        fs.writeFileSync(path.join(note.images, 'fake.png'), 'not an image');
        fs.writeFileSync(path.join(note.images, 'pic.webp'), Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WEBPVP8 '), Buffer.alloc(32)]));
        const c = CM.createCanvas({ id: 'imgs', title: 'Images' });
        const srcs = ['images/ok.png', '../outside-magenta.png', 'images/link.png', 'images/fake.png', 'images/pic.webp', 'images/none.png', outside];
        srcs.forEach((src, i) => { CM.addItem(c, 'image', { x: i * 120, y: 0, w: 100, h: 100, src }); });
        // 中身の src は外から来る値 — 正典 normalizeCanvas を通ったものに（読み直した形）
        const doc = CM.parseCanvas(CM.serializeCanvas(c), {}).canvas;
        expect(doc.items.map((it: { src: string }) => it.src)).toEqual(srcs);
        const r = await mod.renderCanvasPng(doc, { noteDir: note.dir });
        const img = decodePng(r.png);
        expectColor(pixelAt(img, r, 50, 50), '#00c800', 'note の中の画像は描く');
        let magenta = 0;
        for (let y = 0; y < img.height; y++) { for (let x = 0; x < img.width; x++) { const p = img.at(x, y); if (p[0] > 200 && p[1] < 60 && p[2] > 200) { magenta++; } } }
        expect(magenta, 'note の外の画像（`..`・絶対パス・symlink の先）の中身は描かない').toBe(0);
        const by = Object.fromEntries(r.warnings.filter((w) => w.src).map((w) => [w.src, `${w.code}/${w.reason}`]));
        expect(by).toEqual({
            '../outside-magenta.png': 'image-unreadable/unsafe',
            [outside]: 'image-unreadable/unsafe',
            'images/link.png': 'image-unreadable/outside',
            'images/fake.png': 'image-unreadable/not-image',
            'images/pic.webp': 'image-unsupported/webp',
            'images/none.png': 'image-unreadable/missing',
        });
        // 読めない画像の箱は枠と文字（画面の .canvas-image-missing の「Image not available」）
        expect(sum(inkMask(img, r, { x: 128, y: 8, w: 84, h: 30 }, 150)), '読めない画像の箱の文字').toBeGreaterThan(10);
    });

    test('DGM-AC-3: 重なり順は画面と同じ正典 paintOrderedItems（同じレイヤーは並び・フレームはいつも下）', async () => {
        const note = mkNote('order');
        const c = CM.createCanvas({ id: 'order', title: 'Order' });
        const red = CM.addItem(c, 'sticky', { x: 0, y: 0, w: 160, h: 120, color: 'red', text: '' });
        CM.addItem(c, 'sticky', { x: 80, y: 60, w: 160, h: 120, color: 'blue', text: '' });
        CM.addItem(c, 'frame', { x: -20, y: -20, w: 300, h: 240, text: '' });   // 並びはいちばん手前でも描くのはいちばん下
        const white = { r: 255, g: 255, b: 255 };
        let r = await mod.renderCanvasPng(c, { noteDir: note.dir });
        expectColor(pixelAt(decodePng(r.png), r, 140, 100), CM.mixHex(paletteHex('blue'), white, 32), '後ろに並んだ付箋が手前');
        expectColor(pixelAt(decodePng(r.png), r, 20, 20), CM.mixHex(paletteHex('red'), white, 32), 'フレームは付箋の下');
        CM.bringToFront(c, [red.id]);
        r = await mod.renderCanvasPng(c, { noteDir: note.dir });
        expectColor(pixelAt(decodePng(r.png), r, 140, 100), CM.mixHex(paletteHex('red'), white, 32), '最前面へ出した付箋が手前');
    });

    test('DGM-AC-3: 文字はその機械のフォントを読む（同梱しない）— 英数字の書体と和文の書体・太字。見つからなければ warnings', async () => {
        const none = mod.loadPreviewFonts({ dirs: [fs.mkdtempSync(path.join(tmpRoot, 'no-fonts-'))] });
        expect(none.buffers).toEqual([]);
        expect(none.warnings.map((w) => w.code)).toEqual(['font-missing']);
        const f = mod.loadPreviewFonts();
        expect(f.files.length, `この機械のフォント（${process.platform}）`).toBeGreaterThan(0);
        f.files.forEach((p) => expect(path.isAbsolute(p)).toBe(true));
        if (process.platform === 'darwin') {
            // 画面（Chromium）と同じ組: 英数字 = UI の書体（SF の代わりの Helvetica Neue — SF は可変フォントで太字を描けない）・和文 = ヒラギノ角ゴシック
            expect(f.latin.family).toBe('Helvetica Neue');
            expect(f.cjk.family).toBe('Hiragino Sans');
            expect(f.cjk.weight, 'ふつうの太さは W4（400）').toBe(400);
            expect(f.cjkBold.weight, '太字は W6（600）').toBe(600);
            expect(f.latinBold.weight).toBeGreaterThanOrEqual(600);
            expect(f.warnings).toEqual([]);
        }
    });

    test('DGM-AC-3: 形と線の計算は画面と AI 用の絵で同じ正典 — 画面（standalone-canvas.html の canvas-render.js）も AI 用の絵（canvas-svg-render.js）も canvas-model の shapeGeometry・headMarker・edgePathD・edgeLabelPoint で描く（正典を替えると両方の絵が変わる）', async ({ page }) => {
        const c = CM.createCanvas({ id: 'canon', title: 'Canon' });
        const a = CM.addItem(c, 'shape', { x: 0, y: 0, w: 160, h: 100, shape: 'rect', color: 'blue', text: 'A' });
        const b = CM.addItem(c, 'shape', { x: 400, y: 0, w: 160, h: 100, shape: 'rect', color: 'green', text: 'B' });
        CM.addEdge(c, a.id, b.id, { label: 'L', toEnd: 'arrow', fromEnd: 'triangle' });
        const text = CM.serializeCanvas(c);

        // AI 用の絵（Node — canvas-svg-render が require する canvas-model はこの CM と同じもの）
        const orig = { sg: CM.shapeGeometry, hm: CM.headMarker, pd: CM.edgePathD, lp: CM.edgeLabelPoint };
        CM.shapeGeometry = (s: string, w: number, h: number, o: object) => {
            const g = orig.sg(s, w, h, o);
            g.paths = g.paths.map((p: { d: string; points?: string }) => (p.points ? p : { ...p, d: p.d + 'M0,0Z' }));
            return g;
        };
        CM.headMarker = (k: string) => { const m = orig.hm(k); m.d = m.d + ' M0,0'; return m; };
        CM.edgePathD = (g: object) => orig.pd(g) + ' M0.5,0.5';
        CM.edgeLabelPoint = (g: object) => { const p = orig.lp(g); return { x: p.x + 1000, y: p.y + 2000 }; };
        let svg = '';
        try { svg = SR.renderSvg(CM.parseCanvas(text, {}).canvas, { rect: { x: -10, y: -10, w: 600, h: 200 } }).svg; } finally { Object.assign(CM, { shapeGeometry: orig.sg, headMarker: orig.hm, edgePathD: orig.pd, edgeLabelPoint: orig.lp }); }
        expect(svg, 'AI 用の絵の図形 = 正典 shapeGeometry').toContain('M0,0Z"');
        expect(svg, 'AI 用の絵の矢じり = 正典 headMarker').toContain('z M0,0"');
        expect(svg, 'AI 用の絵の線 = 正典 edgePathD').toContain(' M0.5,0.5"');
        const d0 = CM.parseCanvas(text, {}).canvas;
        const lp0 = orig.lp(CM.edgeGeometries(d0, { visibleOnly: true })[d0.edges[0].id]);
        expect(svg, 'AI 用の絵のラベル = 正典 edgeLabelPoint').toContain(`y="${CM.svgNum(lp0.y + 2000)}"`);

        // 画面（本物の canvas.js / canvas-render.js — 同じ正典を替えて描かせる）
        await page.goto('/standalone-canvas.html');
        await page.waitForFunction(() => (window as any).__testApi && (window as any).__testApi.ready);
        const dom = await page.evaluate(async (t) => {
            const w = window as any, M = w.CanvasModel;
            const o = { sg: M.shapeGeometry, hm: M.headMarker, pd: M.edgePathD, lp: M.edgeLabelPoint };
            M.shapeGeometry = function (s: string, ww: number, hh: number, op: object) {
                const g = o.sg(s, ww, hh, op);
                g.paths = g.paths.map((p: any) => (p.points ? p : Object.assign({}, p, { d: p.d + 'M0,0Z' })));
                return g;
            };
            M.headMarker = function (k: string) { const m = o.hm(k); m.d = m.d + ' M0,0'; return m; };
            M.edgePathD = function (g: object) { return o.pd(g) + ' M0.5,0.5'; };
            M.edgeLabelPoint = function (g: object) { const p = o.lp(g); return { x: p.x + 1000, y: p.y + 2000 }; };
            try {
                w.__testApi.initCanvas(t);
                await new Promise((r) => setTimeout(r, 200));
                const label = document.querySelector('.canvas-edge-label') as SVGTextElement;
                const geo = w.CanvasRender.edgeGeometries(w.FractalCanvas.getDoc());
                const p0 = o.lp(geo[Object.keys(geo)[0]]);
                return {
                    shapeD: (document.querySelector('.canvas-item--shape .canvas-shape-path') as SVGPathElement).getAttribute('d'),
                    arrowD: (document.querySelector('#canvas-arrow path') as SVGPathElement).getAttribute('d'),
                    triangleD: (document.querySelector('#canvas-head-triangle path') as SVGPathElement).getAttribute('d'),
                    lineD: (document.querySelector('.canvas-edge-line') as SVGPathElement).getAttribute('d'),
                    labelXY: [label.getAttribute('x'), label.getAttribute('y')],
                    expectXY: [String(p0.x + 1000), String(p0.y + 2000)],
                    staticSvg: w.CanvasRender.renderStaticSvg(w.FractalCanvas.getDoc(), {}).svg as string,
                };
            } finally { Object.assign(M, { shapeGeometry: o.sg, headMarker: o.hm, edgePathD: o.pd, edgeLabelPoint: o.lp }); }
        }, text);
        expect(dom.shapeD, '画面の図形の path = 正典 shapeGeometry').toMatch(/M0,0Z$/);
        expect(dom.arrowD, '画面の矢じり（canvas.js が先に作る canvas-arrow も）= 正典 headMarker').toMatch(/ M0,0$/);
        expect(dom.triangleD, '画面の白抜きの三角 = 正典 headMarker').toMatch(/ M0,0$/);
        expect(dom.lineD, '画面の線 = 正典 edgePathD').toMatch(/ M0\.5,0\.5$/);
        expect(dom.labelXY, '画面の線のラベルの位置 = 正典 edgeLabelPoint').toEqual(dom.expectXY);
        expect(dom.staticSvg, 'md の中の止まった絵も同じ正典').toContain('M0,0Z"');
    });

    test('DGM-AC-3: 線の太さ・破線の間隔は画面（canvas.css）と正典（EDGE_STROKE_PX / edgeDashArray — md の中の絵・AI 用の絵）で同じ値', () => {
        const css = fs.readFileSync(path.join(ROOT, 'src/webview/canvas.css'), 'utf8');
        const quote = (sel: string) => sel.replace(/[[\]().*"=]/g, '\\$&');
        const width = (sel: string) => Number((new RegExp(quote(sel) + '\\s*\\{\\s*stroke-width:\\s*([\\d.]+)').exec(css) || [])[1]);
        const dash = (sel: string) => ((new RegExp(quote(sel) + '\\s*\\{\\s*stroke-dasharray:\\s*([\\d. ]+);').exec(css) || [])[1] || '').trim();
        expect(width('.canvas-edge[data-width="thin"] .canvas-edge-line')).toBe(CM.EDGE_STROKE_PX.thin);
        expect(width('.canvas-edge[data-width="thick"] .canvas-edge-line')).toBe(CM.EDGE_STROKE_PX.thick);
        expect(/\.canvas-edge-line \{ fill: none; stroke: [^;]+; stroke-width: (\d+);/.exec(css)?.[1]).toBe(String(CM.EDGE_STROKE_PX.normal));
        for (const style of ['dashed', 'dotted']) {
            expect(dash(`.canvas-edge[data-style="${style}"] .canvas-edge-line`)).toBe(CM.edgeDashArray(style, 'normal'));
            for (const w of ['thin', 'thick']) { expect(dash(`.canvas-edge[data-style="${style}"][data-width="${w}"] .canvas-edge-line`)).toBe(CM.edgeDashArray(style, w)); }
        }
        expect(CM.edgeDashArray('solid', 'normal')).toBe('');
    });

    test('DGM-AC-3: resvg の wasm（build.mjs が plugin/server/vendor/ へ写す）とライセンスの写し（MPL-2.0）が plugin にある', () => {
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        const pkg = require('../../agent-capability/server-src/package.json');
        expect(pkg.dependencies['@resvg/resvg-wasm']).toMatch(/^\d+\.\d+\.\d+$/);
        const src = fs.readFileSync(path.join(ROOT, 'agent-capability/server-src/node_modules/@resvg/resvg-wasm/index_bg.wasm'));
        expect(fs.readFileSync(VENDOR_WASM).equals(src), 'plugin/server/vendor/resvg.wasm = node_modules の wasm').toBe(true);
        const lic = fs.readFileSync(path.join(ROOT, 'agent-capability/plugin/licenses/resvg-MPL-2.0.txt'), 'utf8');
        expect(lic).toContain('@resvg/resvg-wasm ' + pkg.dependencies['@resvg/resvg-wasm']);
        expect(lic).toContain('Mozilla Public License Version 2.0');
        expect(lic).toContain('https://github.com/yisibl/resvg-js');
    });
});

// ─── DGM-AC-5 ───────────────────────────────────────

/** 2000 個（付箋・図形・文字 — 日本語と英語の文字）と線 1000 本（ラベル 100 本）・フレーム 40 個 */
function perfCanvas() {
    const c = CM.createCanvas({ id: 'perf', title: 'Perf' });
    const shapes = ['rect', 'rounded', 'ellipse', 'diamond', 'flow-process', 'flow-decision', 'cylinder', 'hexagon'];
    const colors = ['yellow', 'blue', 'green', 'pink', 'orange', 'purple', 'teal', 'gray'];
    const made: Array<{ id: string; row: number }> = [];
    for (let i = 0; i < 1960; i++) {
        const col = i % 49, row = Math.floor(i / 49);
        const x = col * 220, y = row * 170;
        const kind = i % 3;
        const it = kind === 0
            ? CM.addItem(c, 'sticky', { x, y, w: 180, h: 130, color: colors[i % 8], text: `付箋 ${i}: 申し込みを確認する English text ${i}` })
            : kind === 1
                ? CM.addItem(c, 'shape', { x, y, w: 160, h: 100, shape: shapes[i % 8], color: colors[(i + 3) % 8], text: `処理 ${i} step` })
                : CM.addItem(c, 'text', { x, y, w: 180, h: 40, text: `テキスト ${i} text` });
        made.push({ id: it.id, row });
    }
    for (let k = 0; k < 40; k++) { CM.addItem(c, 'frame', { x: -20, y: k * 170 - 20, w: 49 * 220, h: 160, text: `段 ${k} Row` }); }
    let edges = 0;
    for (let i = 0; i + 1 < made.length && edges < 1000; i++) {
        if (made[i].row !== made[i + 1].row) { continue; }
        CM.addEdge(c, made[i].id, made[i + 1].id, edges % 10 === 0 ? { label: `線 ${edges}` } : {});
        edges++;
    }
    return c;
}

test.describe('DGM-AC-5 preview の速さ', () => {
    test('DGM-AC-5 TC-PERF-01: 2000 item（文字のある付箋・図形と線 1000 本）の PNG が 3 秒以内（長い辺 2048px）', async () => {
        const note = mkNote('perf');
        const doc = perfCanvas();
        expect(doc.items.length).toBe(2000);
        expect(doc.edges.length).toBe(1000);
        const t0 = Date.now();
        const r = await mod.renderCanvasPng(doc, { noteDir: note.dir });
        const ms = Date.now() - t0;
        console.log(`[DGM-AC-5] 2000 items + 1000 edges: ${ms} ms（${r.width} × ${r.height}, scale ${r.scale.toFixed(3)}）。最初の 1 回（wasm とフォントを読む）${coldMs} ms`);
        expect(r.items).toBe(2000);
        expect(r.edges).toBe(1000);
        expect(Math.max(r.width, r.height)).toBe(2048);
        expect(decodePng(r.png).width).toBe(r.width);
        expect(ms).toBeLessThan(3000);
    });

    test('DGM-AC-5 TC-PERF-02: 読める大きさの文字の 2000 item（倍率 1 — 文字は字の形で描く）と線 1000 本の PNG も 3 秒以内', async () => {
        const note = mkNote('perf-dense');
        const c = CM.createCanvas({ id: 'dense', title: 'Dense' });
        const ids: string[] = [];
        for (let i = 0; i < 2000; i++) {
            const x = (i % 50) * 40, y = Math.floor(i / 50) * 50;
            ids.push((i % 2 === 0
                ? CM.addItem(c, 'sticky', { x, y, w: 36, h: 44, color: 'yellow', text: `付${i}` })
                : CM.addItem(c, 'shape', { x, y, w: 36, h: 44, shape: 'rect', color: 'blue', text: `S${i}` })).id);
        }
        for (let i = 0; i + 1 < ids.length; i += 2) { CM.addEdge(c, ids[i], ids[i + 1], {}); }
        const t0 = Date.now();
        const r = await mod.renderCanvasPng(c, { noteDir: note.dir });
        const ms = Date.now() - t0;
        console.log(`[DGM-AC-5] 2000 items（読める文字）+ 1000 edges: ${ms} ms（${r.width} × ${r.height}, scale ${r.scale}）`);
        expect(r.scale).toBe(1);
        expect(r.warnings.map((w) => w.code), '縮めていない — 文字は字の形').not.toContain('scaled-down');
        expect([r.items, r.edges]).toEqual([2000, 1000]);
        expect(ms).toBeLessThan(3000);
    });
});
