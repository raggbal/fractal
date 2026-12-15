/**
 * canvas-fonts.ts — AI 用の絵（canvas-png.ts）の文字に使うフォントを、その機械の置き場から探して読む（spec 20261215-2337-canvas-diagram D2 —
 * フォントは同梱しない）。
 *
 * - 探すのは画面と同じ組（tokens.css の --fr-font-sans）: 英数字 = その OS の UI の書体（macOS は Helvetica Neue — SF は可変フォントで resvg が太さを
 *   描けない・Windows は Segoe UI・Linux は Noto Sans / DejaVu Sans など）、和文 = ヒラギノ角ゴシック / Yu Gothic UI・メイリオ / Noto Sans CJK など。
 *   ふつうの太さと太字（600 以上）の 2 つ。置き場（OS のフォントのフォルダ・利用者のフォントのフォルダ）のファイル名で探し、中の名前の表（name）で
 *   書体の名前を確かめる（名前を決め打ちしない — 違う版の OS でも同じ名前で引ける）
 * - 字の幅（cmap と hmtx）を読み、1 行の文字を「その字を持つ書体」ごとの塊に分けて幅を数える（textRuns）。resvg は 1 つの文字の塊に書体を混ぜると、
 *   足りない字の代わりの書体で塊全体を描き直す（英字も和文の書体になり、太字も消える）ので、塊ごとに別の文字として並べる（canvas-svg-render.js）
 * - 読んだフォントは起動の間覚える（探す・読むのは最初の 1 回）。見つからない・読めないときは警告（文字が出ない / 四角になる）を返す
 */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

/** 1 つの書体（TTC の中の 1 つ）の、絵に要る値 */
export interface FontFace {
    family: string;
    weight: number;
    italic: boolean;
    /** OS/2 の usWidthClass（5 = ふつう） */
    width: number;
    unitsPerEm: number;
    /** hhea の上下と行間（字の大きさに対する割合 — 行の箱の高さ: line-height: normal・基準線の位置） */
    ascent: number;
    descent: number;
    lineGap: number;
    glyphOf(cp: number): number;
    advanceOf(gid: number): number;
}

export interface PreviewFontWarning { code: 'font-missing' | 'cjk-font-missing' | 'font-unreadable'; message: string; file?: string }

export interface PreviewFonts {
    /** resvg に渡すフォントのファイルの中身 */
    buffers: Uint8Array[];
    /** 英数字の書体（無ければ null — 和文の書体で全部描く） */
    latin: FontFace | null;
    latinBold: FontFace | null;
    /** 和文の書体（無ければ null — 和文の字は出ない / 四角） */
    cjk: FontFace | null;
    cjkBold: FontFace | null;
    /** 読んだファイル（絶対パス） */
    files: string[];
    /** 探したフォルダ（警告の文に出す） */
    searched: string[];
    warnings: PreviewFontWarning[];
}

// ─── sfnt（TrueType / OpenType / TTC）の表を読む ─────────────────────

function u16(b: Buffer, o: number): number { return b.readUInt16BE(o); }
function i16(b: Buffer, o: number): number { return b.readInt16BE(o); }
function u32(b: Buffer, o: number): number { return b.readUInt32BE(o); }

function faceOffsets(b: Buffer): number[] {
    if (b.length < 12) { return []; }
    if (b.toString('latin1', 0, 4) === 'ttcf') {
        const n = Math.min(u32(b, 8), 64);
        const out: number[] = [];
        for (let i = 0; i < n && 12 + 4 * i + 4 <= b.length; i++) { out.push(u32(b, 12 + 4 * i)); }
        return out;
    }
    return [0];
}

function tableOf(b: Buffer, off: number, tag: string): { off: number; len: number } | null {
    if (off + 12 > b.length) { return null; }
    const n = u16(b, off + 4);
    for (let i = 0; i < n; i++) {
        const r = off + 12 + 16 * i;
        if (r + 16 > b.length) { return null; }
        if (b.toString('latin1', r, r + 4) === tag) {
            const t = { off: u32(b, r + 8), len: u32(b, r + 12) };
            return t.off + t.len <= b.length ? t : null;
        }
    }
    return null;
}

/** name の表の書体の名前（16 = 書体の組の名前 → 無ければ 1。英語 → ほか） */
function familyOf(b: Buffer, off: number): string {
    const t = tableOf(b, off, 'name');
    if (!t) { return ''; }
    const count = u16(b, t.off + 2), so = t.off + u16(b, t.off + 4);
    let best = '', bestScore = -1;
    for (let i = 0; i < count; i++) {
        const r = t.off + 6 + 12 * i;
        if (r + 12 > t.off + t.len) { break; }
        const pid = u16(b, r), lid = u16(b, r + 4), nid = u16(b, r + 6), len = u16(b, r + 8), o = u16(b, r + 10);
        if (nid !== 1 && nid !== 16) { continue; }
        if (so + o + len > b.length) { continue; }
        const raw = b.subarray(so + o, so + o + len);
        let s: string;
        if (pid === 3 || pid === 0) {
            const sw = Buffer.from(raw);
            if (sw.length % 2) { continue; }
            sw.swap16();
            s = sw.toString('utf16le');
        } else if (pid === 1) {
            s = raw.toString('latin1');
        } else { continue; }
        const english = (pid === 3 && lid === 0x409) || (pid === 1 && lid === 0) || pid === 0;
        const score = (nid === 16 ? 2 : 0) + (english ? 4 : 0) + (pid === 3 ? 1 : 0);
        if (s && score > bestScore) { best = s; bestScore = score; }
    }
    return best.replace(/[\u0000-\u001f'"\\]/g, '').trim();
}

interface CmapLookup { (cp: number): number }

/** cmap の表（Unicode — 3/10・0/x の形式 12、3/1・0/x の形式 4）から字 → 字形の番号 */
function cmapOf(b: Buffer, off: number): CmapLookup | null {
    const t = tableOf(b, off, 'cmap');
    if (!t) { return null; }
    const n = u16(b, t.off + 2);
    let f12 = -1, f4 = -1;
    for (let i = 0; i < n; i++) {
        const r = t.off + 4 + 8 * i;
        const pid = u16(b, r), eid = u16(b, r + 2), so = t.off + u32(b, r + 4);
        if (so + 4 > b.length) { continue; }
        const fmt = u16(b, so);
        const unicode = pid === 0 || (pid === 3 && (eid === 1 || eid === 10));
        if (!unicode) { continue; }
        if (fmt === 12 && f12 < 0) { f12 = so; }
        if (fmt === 4 && f4 < 0) { f4 = so; }
    }
    if (f12 >= 0) {
        const groups = u32(b, f12 + 12), base = f12 + 16;
        if (base + groups * 12 > b.length) { return null; }
        return (cp: number) => {
            let lo = 0, hi = groups - 1;
            while (lo <= hi) {
                const mid = (lo + hi) >> 1, g = base + mid * 12;
                const s = u32(b, g), e = u32(b, g + 4);
                if (cp < s) { hi = mid - 1; } else if (cp > e) { lo = mid + 1; } else { return u32(b, g + 8) + (cp - s); }
            }
            return 0;
        };
    }
    if (f4 >= 0) {
        const segX2 = u16(b, f4 + 6), seg = segX2 / 2;
        const ends = f4 + 14, starts = ends + segX2 + 2, deltas = starts + segX2, ranges = deltas + segX2;
        if (ranges + segX2 > b.length) { return null; }
        return (cp: number) => {
            if (cp > 0xffff) { return 0; }
            let lo = 0, hi = seg - 1;
            while (lo <= hi) {
                const mid = (lo + hi) >> 1;
                const e = u16(b, ends + 2 * mid);
                if (cp > e) { lo = mid + 1; continue; }
                const s = u16(b, starts + 2 * mid);
                if (cp < s) { hi = mid - 1; continue; }
                const delta = i16(b, deltas + 2 * mid), ro = u16(b, ranges + 2 * mid);
                if (!ro) { return (cp + delta) & 0xffff; }
                const gi = ranges + 2 * mid + ro + 2 * (cp - s);
                if (gi + 2 > b.length) { return 0; }
                const g = u16(b, gi);
                return g ? (g + delta) & 0xffff : 0;
            }
            return 0;
        };
    }
    return null;
}

/** 1 つの書体を読む（読めない・要る表が無ければ null） */
function readFace(b: Buffer, off: number): FontFace | null {
    try {
        const family = familyOf(b, off);
        const head = tableOf(b, off, 'head'), hhea = tableOf(b, off, 'hhea'), hmtx = tableOf(b, off, 'hmtx');
        const cmap = cmapOf(b, off);
        if (!family || !head || !hhea || !hmtx || !cmap) { return null; }
        const upem = u16(b, head.off + 18) || 1000;
        const nh = u16(b, hhea.off + 34);
        if (!nh || hmtx.off + nh * 4 > b.length) { return null; }
        const os2 = tableOf(b, off, 'OS/2');
        const weight = os2 ? u16(b, os2.off + 4) : 400;
        const width = os2 ? u16(b, os2.off + 6) : 5;
        const italic = os2 ? (u16(b, os2.off + 62) & 1) === 1 : /italic|oblique/i.test(family);
        const lastAdvance = u16(b, hmtx.off + (nh - 1) * 4);
        return {
            family, weight, italic, width, unitsPerEm: upem,
            ascent: i16(b, hhea.off + 4) / upem,
            descent: -i16(b, hhea.off + 6) / upem,
            lineGap: Math.max(0, i16(b, hhea.off + 8)) / upem,
            glyphOf: cmap,
            advanceOf: (gid: number) => (gid < nh ? u16(b, hmtx.off + gid * 4) : lastAdvance),
        };
    } catch {
        return null;
    }
}

// ─── 探す ───────────────────────────────────────────

/** 探すファイル（名前の形 — NFC にそろえて比べる）と、その中で選ぶ書体の名前（無ければ最初の書体） */
interface Cand { re: RegExp; families: string[] }
interface Role { regular: Cand[]; bold: Cand[] }
interface PlatformFonts { dirs: string[]; recursive: boolean; latin: Role; cjk: Role }

function home(...p: string[]): string { return path.join(os.homedir(), ...p); }

function platformFonts(platform: NodeJS.Platform): PlatformFonts {
    if (platform === 'darwin') {
        return {
            dirs: ['/System/Library/Fonts', '/System/Library/Fonts/Supplemental', '/Library/Fonts', home('Library', 'Fonts')],
            recursive: false,
            latin: {
                regular: [{ re: /^HelveticaNeue\.ttc$/i, families: ['Helvetica Neue'] }, { re: /^Helvetica\.ttc$/i, families: ['Helvetica'] }, { re: /^Arial\.ttf$/i, families: ['Arial'] }],
                bold: [{ re: /^HelveticaNeue\.ttc$/i, families: ['Helvetica Neue'] }, { re: /^Helvetica\.ttc$/i, families: ['Helvetica'] }, { re: /^Arial Bold\.ttf$/i, families: ['Arial'] }],
            },
            cjk: {
                regular: [
                    // 画面（Chromium）はふつうの太さ（400）の和文をヒラギノ角ゴシック W4 で描く（無い版の macOS は W3）
                    { re: /^ヒラギノ角ゴシック W4\.ttc$/, families: ['Hiragino Sans'] }, { re: /^ヒラギノ角ゴシック W3\.ttc$/, families: ['Hiragino Sans'] },
                    { re: /^Hiragino Sans W3\.ttc$/i, families: ['Hiragino Sans'] },
                    { re: /^ヒラギノ角ゴ ProN W3\.otf$/, families: ['Hiragino Kaku Gothic ProN'] }, { re: /^NotoSansJP-Regular\.(otf|ttf)$/i, families: ['Noto Sans JP'] },
                    { re: /^NotoSansCJK(jp)?-Regular\.(ttc|otf)$/i, families: ['Noto Sans CJK JP'] }, { re: /^Arial Unicode\.ttf$/i, families: ['Arial Unicode MS'] },
                ],
                bold: [
                    { re: /^ヒラギノ角ゴシック W6\.ttc$/, families: ['Hiragino Sans'] }, { re: /^Hiragino Sans W6\.ttc$/i, families: ['Hiragino Sans'] },
                    { re: /^ヒラギノ角ゴ ProN W6\.otf$/, families: ['Hiragino Kaku Gothic ProN'] }, { re: /^NotoSansJP-Bold\.(otf|ttf)$/i, families: ['Noto Sans JP'] },
                    { re: /^NotoSansCJK(jp)?-Bold\.(ttc|otf)$/i, families: ['Noto Sans CJK JP'] },
                ],
            },
        };
    }
    if (platform === 'win32') {
        const win = process.env.WINDIR || process.env.SystemRoot || 'C:\\Windows';
        const local = process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, 'Microsoft', 'Windows', 'Fonts') : home('AppData', 'Local', 'Microsoft', 'Windows', 'Fonts');
        return {
            dirs: [path.join(win, 'Fonts'), local],
            recursive: false,
            latin: {
                regular: [{ re: /^segoeui\.ttf$/i, families: ['Segoe UI'] }, { re: /^arial\.ttf$/i, families: ['Arial'] }],
                bold: [{ re: /^seguisb\.ttf$/i, families: ['Segoe UI Semibold', 'Segoe UI'] }, { re: /^segoeuib\.ttf$/i, families: ['Segoe UI'] }, { re: /^arialbd\.ttf$/i, families: ['Arial'] }],
            },
            cjk: {
                regular: [
                    { re: /^YuGothR\.ttc$/i, families: ['Yu Gothic UI', 'Yu Gothic'] }, { re: /^meiryo\.ttc$/i, families: ['Meiryo UI', 'Meiryo'] },
                    { re: /^NotoSansJP-Regular\.(otf|ttf)$/i, families: ['Noto Sans JP'] }, { re: /^BIZ-UDGothicR\.ttc$/i, families: ['BIZ UDPGothic', 'BIZ UDGothic'] },
                    { re: /^msgothic\.ttc$/i, families: ['MS UI Gothic', 'MS Gothic'] },
                ],
                bold: [
                    { re: /^YuGothB\.ttc$/i, families: ['Yu Gothic UI', 'Yu Gothic'] }, { re: /^meiryob\.ttc$/i, families: ['Meiryo UI', 'Meiryo'] },
                    { re: /^NotoSansJP-Bold\.(otf|ttf)$/i, families: ['Noto Sans JP'] }, { re: /^BIZ-UDGothicB\.ttc$/i, families: ['BIZ UDPGothic', 'BIZ UDGothic'] },
                ],
            },
        };
    }
    return {
        dirs: ['/usr/share/fonts', '/usr/local/share/fonts', home('.local', 'share', 'fonts'), home('.fonts')],
        recursive: true,
        latin: {
            regular: [
                { re: /^NotoSans-Regular\.(ttf|otf)$/i, families: ['Noto Sans'] }, { re: /^DejaVuSans\.ttf$/i, families: ['DejaVu Sans'] },
                { re: /^LiberationSans-Regular\.ttf$/i, families: ['Liberation Sans'] }, { re: /^Ubuntu-R\.ttf$/i, families: ['Ubuntu'] },
            ],
            bold: [
                { re: /^NotoSans-(SemiBold|Bold)\.(ttf|otf)$/i, families: ['Noto Sans', 'Noto Sans SemiBold'] }, { re: /^DejaVuSans-Bold\.ttf$/i, families: ['DejaVu Sans'] },
                { re: /^LiberationSans-Bold\.ttf$/i, families: ['Liberation Sans'] }, { re: /^Ubuntu-B\.ttf$/i, families: ['Ubuntu'] },
            ],
        },
        cjk: {
            regular: [
                { re: /^NotoSansCJK(jp)?-Regular\.(ttc|otf)$/i, families: ['Noto Sans CJK JP'] }, { re: /^NotoSansJP-Regular\.(otf|ttf)$/i, families: ['Noto Sans JP'] },
                { re: /^NotoSansJP\[wght\]\.ttf$/i, families: ['Noto Sans JP'] }, { re: /^SourceHanSans(JP)?-Regular\.(ttc|otf)$/i, families: ['Source Han Sans JP', 'Source Han Sans'] },
                { re: /^ipaexg\.ttf$/i, families: ['IPAexGothic'] }, { re: /^ipag\.ttf$/i, families: ['IPAGothic'] }, { re: /^TakaoPGothic\.ttf$/i, families: ['TakaoPGothic'] },
                { re: /^VL-PGothic-Regular\.ttf$/i, families: ['VL PGothic'] }, { re: /^fonts-japanese-gothic\.ttf$/i, families: [] },
                { re: /^DroidSansFallback(Full)?\.ttf$/i, families: ['Droid Sans Fallback'] }, { re: /^wqy-(microhei|zenhei)\.ttc$/i, families: [] },
            ],
            bold: [
                { re: /^NotoSansCJK(jp)?-Bold\.(ttc|otf)$/i, families: ['Noto Sans CJK JP'] }, { re: /^NotoSansJP-Bold\.(otf|ttf)$/i, families: ['Noto Sans JP'] },
                { re: /^SourceHanSans(JP)?-Bold\.(ttc|otf)$/i, families: ['Source Han Sans JP', 'Source Han Sans'] },
            ],
        },
    };
}

/** 読むフォントのファイルの大きさの上限（Noto Sans CJK の TTC は 20MB 前後 — それより大きなものは読まない） */
const FONT_MAX_BYTES = 64 * 1024 * 1024;
/** Linux のフォントのフォルダをたどる深さ・見るファイルの数の上限 */
const SCAN_DEPTH = 5;
const SCAN_MAX_FILES = 20000;

/** フォルダの中のフォントのファイル（名前 NFC → 絶対パス。同じ名前は先に見つけた方） */
function scanFonts(dirs: string[], recursive: boolean): Map<string, string> {
    const out = new Map<string, string>();
    let seen = 0;
    const walk = (dir: string, depth: number) => {
        let ents: fs.Dirent[];
        try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
        for (const e of ents) {
            if (++seen > SCAN_MAX_FILES) { return; }
            const p = path.join(dir, e.name);
            if (e.isDirectory()) { if (recursive && depth < SCAN_DEPTH) { walk(p, depth + 1); } continue; }
            if (!/\.(ttf|otf|ttc|otc)$/i.test(e.name)) { continue; }
            const key = e.name.normalize('NFC');
            if (!out.has(key)) { out.set(key, p); }
        }
    };
    for (const d of dirs) { walk(d, 0); }
    return out;
}

interface Loaded { file: string; buf: Buffer; faces: FontFace[] }

/** 書体の組の中から、太さ want にいちばん近い・ふつうの幅・立体の書体（CSS の決め方に近く: 太字は重い方から・ふつうは 400 → 下 → 上） */
function pickFace(faces: FontFace[], families: string[], want: number): FontFace | null {
    const norm = (s: string) => s.toLowerCase().replace(/\s+/g, ' ').trim();
    let pool = faces.filter((f) => !f.italic && !f.family.startsWith('.'));
    for (const fam of families) {
        const m = pool.filter((f) => norm(f.family) === norm(fam));
        if (m.length) { pool = m; break; }
    }
    if (!families.length || !pool.some((f) => families.some((fam) => norm(f.family) === norm(fam)))) {
        // 名前の合う書体が無い: ファイルの最初の書体の組
        const first = pool[0];
        if (!first) { return null; }
        pool = pool.filter((f) => f.family === first.family);
    }
    const normal = pool.filter((f) => f.width === 5);
    if (normal.length) { pool = normal; }
    const score = (f: FontFace) => {
        const d = f.weight - want;
        if (want >= 600) { return d >= 0 ? d : 1000 - d; }     // 太字: 重い方から
        if (d === 0) { return 0; }
        return d < 0 ? -d : 500 + d;                           // ふつう: 下（細い）から、無ければ上
    };
    return pool.slice().sort((a, b) => score(a) - score(b))[0] || null;
}

let cache: PreviewFonts | null = null;

/**
 * その機械のフォントを探して読む（起動の間 1 回 — 2 回目からは覚えたもの）。opts.platform / opts.dirs は試験用（探す OS・フォルダを替える）。
 * opts.fresh = true なら覚えたものを使わない
 */
export function loadPreviewFonts(opts?: { platform?: NodeJS.Platform; dirs?: string[]; fresh?: boolean }): PreviewFonts {
    if (cache && !(opts && (opts.fresh || opts.platform || opts.dirs))) { return cache; }
    const pf = platformFonts((opts && opts.platform) || process.platform);
    const dirs = (opts && opts.dirs) || pf.dirs;
    const found = scanFonts(dirs, pf.recursive || !!(opts && opts.dirs));
    const warnings: PreviewFontWarning[] = [];
    const loaded = new Map<string, Loaded | null>();
    const load = (file: string): Loaded | null => {
        if (loaded.has(file)) { return loaded.get(file) || null; }
        let r: Loaded | null = null;
        try {
            const st = fs.statSync(file);
            if (st.isFile() && st.size <= FONT_MAX_BYTES) {
                const buf = fs.readFileSync(file);
                const faces = faceOffsets(buf).map((o) => readFace(buf, o)).filter((f): f is FontFace => !!f);
                if (faces.length) { r = { file, buf, faces }; }
            }
        } catch { r = null; }
        if (!r) { warnings.push({ code: 'font-unreadable', message: `フォントを読めませんでした: ${file}`, file }); }
        loaded.set(file, r);
        return r;
    };
    const pick = (cands: Cand[], want: number): { face: FontFace; file: string } | null => {
        for (const c of cands) {
            for (const [name, file] of found) {
                if (!c.re.test(name)) { continue; }
                const l = load(file);
                const face = l ? pickFace(l.faces, c.families, want) : null;
                if (face) { return { face, file }; }
            }
        }
        return null;
    };
    const latin = pick(pf.latin.regular, 400);
    const cjk = pick(pf.cjk.regular, 400);
    // 太字は画面の文字の太字（frame の名前・クラスの名前・リンクの題 — font-weight 600）に近い書体（600 以上でいちばん近いもの）
    const latinBold = latin ? pick(pf.latin.bold, 600) : null;
    const cjkBold = cjk ? pick(pf.cjk.bold, 600) : null;
    const files: string[] = [];
    const buffers: Uint8Array[] = [];
    for (const p of [latin, latinBold, cjk, cjkBold]) {
        if (!p || files.includes(p.file)) { continue; }
        const l = loaded.get(p.file);
        if (l) { files.push(p.file); buffers.push(new Uint8Array(l.buf.buffer, l.buf.byteOffset, l.buf.byteLength)); }
    }
    if (!latin && !cjk) {
        warnings.push({ code: 'font-missing', message: `文字を描くフォントが見つからないので、文字は出ません（探した所: ${dirs.join(', ')}）` });
    } else if (!cjk) {
        warnings.push({ code: 'cjk-font-missing', message: `日本語のフォントが見つからないので、日本語の文字は出ないか四角になります（探した所: ${dirs.join(', ')}）` });
    }
    const out: PreviewFonts = {
        buffers, files, searched: dirs.slice(), warnings,
        latin: latin ? latin.face : null, latinBold: latinBold && latinBold.face.family === (latin && latin.face.family) ? latinBold.face : null,
        cjk: cjk ? cjk.face : null, cjkBold: cjkBold && cjkBold.face.family === (cjk && cjk.face.family) ? cjkBold.face : null,
    };
    if (!(opts && (opts.platform || opts.dirs))) { cache = out; }
    return out;
}

/** CSS の font-family に書く名前（引用符で囲む — 名前の中の引用符・\ は familyOf が落としている） */
function cssFamily(name: string): string { return `'${name}'`; }

const SEGMENTER: { segment(t: string): Iterable<{ segment: string }> } | null = (() => {
    const Seg = (Intl as unknown as { Segmenter?: new (l?: string, o?: { granularity: string }) => { segment(t: string): Iterable<{ segment: string }> } }).Segmenter;
    try { return typeof Seg === 'function' ? new Seg(undefined, { granularity: 'grapheme' }) : null; } catch { return null; }
})();

function graphemes(s: string): string[] {
    return SEGMENTER ? Array.from(SEGMENTER.segment(s), (x) => x.segment) : Array.from(s);
}

/** 書体が字（書記素の全部のコードポイント — 異体字セレクタ・ZWJ は数えない）を持つか */
function hasAll(face: FontFace, g: string): boolean {
    for (const ch of g) {
        const cp = ch.codePointAt(0) as number;
        if (cp === 0x200d || (cp >= 0xfe00 && cp <= 0xfe0f) || (cp >= 0xe0100 && cp <= 0xe01ef)) { continue; }
        if (!face.glyphOf(cp)) { return false; }
    }
    return true;
}

function widthOf(face: FontFace, g: string, px: number): number {
    let w = 0;
    for (const ch of g) {
        const cp = ch.codePointAt(0) as number;
        if (cp === 0x200d || (cp >= 0xfe00 && cp <= 0xfe0f)) { continue; }
        w += face.advanceOf(face.glyphOf(cp));
    }
    return (w / face.unitsPerEm) * px;
}

/** 1 行の中の、1 つの書体で描く塊（canvas-svg-render の textRuns の返り値の 1 つ — 上下・行間はその書体の割合） */
export interface TextRun { text: string; family: string; width: number; ascent: number; descent: number; lineGap: number }

/**
 * canvas-svg-render の textRuns: 1 行の文字を、字を持つ書体ごとの塊 [{ text, family, width, ascent, descent, lineGap }] に分ける（画面の
 * font-family の並びと同じく、英数字の書体を先に・無い字は和文の書体。どちらにも無い字は和文の書体 — 四角）。幅は字の送りの合計（字詰め・合字は
 * 数えない）。書体が無ければ null
 */
export function makeTextRuns(f: PreviewFonts): ((text: string, px: number, weight: number) => TextRun[]) | null {
    if (!f.latin && !f.cjk) { return null; }
    return (text, px, weight) => {
        const bold = Number(weight) >= 600;
        const latin = bold ? (f.latinBold || f.latin) : f.latin;
        const cjk = bold ? (f.cjkBold || f.cjk) : f.cjk;
        const runs: TextRun[] = [];
        let lastFace: FontFace | null = null;
        for (const g of graphemes(text)) {
            const face = (latin && hasAll(latin, g) ? latin : null) || (cjk && hasAll(cjk, g) ? cjk : null) || cjk || latin;
            if (!face) { continue; }
            const w = widthOf(face, g, px);
            const last = runs[runs.length - 1];
            if (last && lastFace === face) { last.text += g; last.width += w; continue; }
            runs.push({ text: g, family: cssFamily(face.family), width: w, ascent: face.ascent, descent: face.descent, lineGap: face.lineGap });
            lastFace = face;
        }
        return runs;
    };
}

/** 行の箱の親の書体（strut — 画面の font-family の最初の書体と同じく英数字の書体。無ければ和文の書体）の上下と行間 */
export function fontMetricsOf(f: PreviewFonts): { ascent: number; descent: number; lineGap: number } | null {
    const face = f.latin || f.cjk;
    return face ? { ascent: face.ascent, descent: face.descent, lineGap: face.lineGap } : null;
}

/** resvg の既定の書体の名前（font-family が見つからない文字 — sans-serif もこれ） */
export function defaultFamilyOf(f: PreviewFonts): string | null {
    const face = f.cjk || f.latin;
    return face ? face.family : null;
}
