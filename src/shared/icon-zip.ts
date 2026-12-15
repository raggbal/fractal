/**
 * icon-zip — アイコン集の zip から SVG・PNG だけを取り出す正典（spec 20261216-0347-icon-library-manager D4 / ICL-AC-4）
 *
 * 拡張機能・デスクトップ版・MCP が同じ関数を通る（vscode 非依存）。zip の中身の伸張は fflate（MIT・純 JS — D4 で足した 1 つの部品）の
 * Inflate、zip の目次（central directory）はここで読んで確かめる（何を書くかはこのファイルだけが決める — 2 つの読み手の食い違いを作らない）。
 *
 * 取り出すもの: 名前が .svg / .png の普通のファイルで、中身が 1〜ICON_MAX_BYTES（2MB — 今のアイコンの上限）のもの。断る（取り出さない）もの:
 * - フォルダの外へ書く名前（`..`・絶対パス・ドライブ名・\ で区切った外への名前・空の段）・使えない文字（制御文字・<>:"|?*・末尾の . と空白・
 *   CON などの装置の名前）→ unsafe-name
 * - リンク（symlink）・装置などの普通でないファイル → link
 * - SVG / PNG でないもの・隠しファイル・__MACOSX の写し → not-icon（数えるだけ）
 * - 2MB を超えるもの → too-large / 暗号化されたもの → encrypted / deflate・無圧縮でないもの → unsupported-method / 同じ名前の 2 つ目 → duplicate
 * zip ごと断るもの: zip でない・壊れている（目次・中身・CRC が合わない・宣言より大きく伸びる・中身の場所が重なる）・目次が多すぎる
 * （ICON_ZIP_MAX_ENTRIES）・取り出すファイルが多すぎる（ICON_ZIP_MAX_FILES）・合計が大きすぎる（ICON_ZIP_MAX_TOTAL_BYTES）。
 * 書くのは呼ぶ側が作った空のフォルダの中だけ（'wx' — 上書きしない・大文字小文字だけ違う名前も 2 つ目は書かない）。伸張は小さく区切って入れ、
 * 宣言した大きさを超えたらそこで止める（zip bomb で固まらない）。
 */
import * as fs from 'fs';
import * as path from 'path';
import { Inflate } from 'fflate';
import { ICON_MAX_BYTES } from './canvas-icon-libraries';

/** D3: zip 1 つの上限（AWS の配布物は約 13MB — その 7 倍） */
export const ICON_ZIP_MAX_BYTES = 100 * 1024 * 1024;
/** 目次の数の上限（AWS の配布物は約 8,400 — macOS の __MACOSX の写しを含む。その 7 倍） */
export const ICON_ZIP_MAX_ENTRIES = 60000;
/** 取り出す SVG / PNG の数の上限（集を拾う上限 ICON_SCAN_MAX_FILES と同じ） */
export const ICON_ZIP_MAX_FILES = 40000;
/** 取り出す合計の上限（AWS の配布物は展開して約 16MB — その 15 倍） */
export const ICON_ZIP_MAX_TOTAL_BYTES = 256 * 1024 * 1024;
/** 1 回に伸張する入力の大きさ（16KB — 出てくるのは最大 1032 倍の約 17MB。宣言より大きく伸びたらそこで止める） */
const INFLATE_STEP = 16 * 1024;
/** 名前の長さの上限（1 段 255 バイト・全体 1024 文字） */
const MAX_SEGMENT_BYTES = 255;
const MAX_NAME = 1024;

export type IconZipError = 'not-zip' | 'corrupt' | 'unsupported' | 'too-large' | 'too-many' | 'too-big-total' | 'no-icons' | 'write-failed';
export type IconZipSkipReason = 'unsafe-name' | 'link' | 'not-icon' | 'too-large' | 'encrypted' | 'unsupported-method' | 'duplicate';

/** 目次の 1 行（central directory） */
export interface IconZipEntry {
    name: string;
    flags: number;
    method: number;
    crc: number;
    compressedSize: number;
    size: number;
    localOffset: number;
    /** 外の属性（上の 16 bit = Unix の st_mode） */
    attrs: number;
    madeBy: number;
}

export interface IconZipPlanItem { entry: IconZipEntry; segments: string[] }

/** 取り出す計画（書く前 — 数・合計の上限はここで見る） */
export interface IconZipPlan {
    items: IconZipPlanItem[];
    skipped: Partial<Record<IconZipSkipReason, number>>;
    totalBytes: number;
}

export type IconZipResult =
    | { ok: true; files: number; bytes: number; skipped: Partial<Record<IconZipSkipReason, number>> }
    | { ok: false; error: IconZipError; detail?: string };

// ── CRC32（中身が壊れていないか — zip の目次の値と比べる）──

const CRC_TABLE = (() => {
    const t = new Int32Array(256);
    for (let n = 0; n < 256; n++) {
        let c = n;
        for (let k = 0; k < 8; k++) { c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; }
        t[n] = c;
    }
    return t;
})();

export function crc32(data: Uint8Array): number {
    let c = -1;
    for (let i = 0; i < data.length; i++) { c = CRC_TABLE[(c ^ data[i]) & 0xff] ^ (c >>> 8); }
    return (c ^ -1) >>> 0;
}

// ── 目次を読む ──

class ZipFormatError extends Error {
    constructor(public readonly kind: IconZipError, message: string) { super(message); }
}

function u16(b: Buffer, o: number): number { return b.readUInt16LE(o); }
function u32(b: Buffer, o: number): number { return b.readUInt32LE(o); }
function u64(b: Buffer, o: number): number {
    const lo = b.readUInt32LE(o), hi = b.readUInt32LE(o + 4);
    if (hi >= 0x200000) { throw new ZipFormatError('unsupported', 'zip64 value out of range'); }
    return hi * 0x100000000 + lo;
}

/** 目次の終わり（End of Central Directory — 後ろから探す。コメントは 65535 バイトまで） */
function findEocd(buf: Buffer): number {
    const min = Math.max(0, buf.length - 22 - 0xffff);
    for (let i = buf.length - 22; i >= min; i--) {
        if (buf[i] === 0x50 && buf[i + 1] === 0x4b && buf[i + 2] === 0x05 && buf[i + 3] === 0x06) { return i; }
    }
    return -1;
}

/**
 * zip の目次を読む（中身は読まない）。zip でない・壊れている・分割の zip（unsupported）・目次が多すぎる（too-many）は断る。zip64 も読む
 */
export function readIconZipDirectory(buf: Buffer): { ok: true; entries: IconZipEntry[] } | { ok: false; error: IconZipError; detail?: string } {
    try {
        if (buf.length < 22) { return { ok: false, error: 'not-zip' }; }
        const eocd = findEocd(buf);
        if (eocd < 0) { return { ok: false, error: 'not-zip' }; }
        let count = u16(buf, eocd + 10);
        let cdSize = u32(buf, eocd + 12);
        let cdOffset = u32(buf, eocd + 16);
        const disk = u16(buf, eocd + 4), cdDisk = u16(buf, eocd + 6);
        let cdEnd = eocd;
        if (count === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) {
            // zip64: 目次の終わりの前の locator → zip64 の目次の終わり
            const loc = eocd - 20;
            if (loc < 0 || u32(buf, loc) !== 0x07064b50) { throw new ZipFormatError('corrupt', 'zip64 locator missing'); }
            const z = u64(buf, loc + 8);
            if (z + 56 > loc || u32(buf, z) !== 0x06064b50) { throw new ZipFormatError('corrupt', 'zip64 end of directory missing'); }
            if (buf.readUInt32LE(z + 16) !== 0 || buf.readUInt32LE(z + 20) !== 0) { throw new ZipFormatError('unsupported', 'multi-disk zip'); }
            count = u64(buf, z + 32);
            cdSize = u64(buf, z + 40);
            cdOffset = u64(buf, z + 48);
            cdEnd = z;
        } else if (disk !== 0 || cdDisk !== 0) {
            return { ok: false, error: 'unsupported', detail: 'multi-disk zip' };
        }
        if (count > ICON_ZIP_MAX_ENTRIES) { return { ok: false, error: 'too-many', detail: `${count} entries` }; }
        if (cdOffset + cdSize > cdEnd) { throw new ZipFormatError('corrupt', 'central directory out of range'); }
        const entries: IconZipEntry[] = [];
        let p = cdOffset;
        for (let i = 0; i < count; i++) {
            if (p + 46 > cdOffset + cdSize || u32(buf, p) !== 0x02014b50) { throw new ZipFormatError('corrupt', `central directory entry ${i}`); }
            const madeBy = u16(buf, p + 4);
            const flags = u16(buf, p + 8);
            const method = u16(buf, p + 10);
            const crc = u32(buf, p + 16);
            let compressedSize = u32(buf, p + 20);
            let size = u32(buf, p + 24);
            const nameLen = u16(buf, p + 28), extraLen = u16(buf, p + 30), commentLen = u16(buf, p + 32);
            const diskStart = u16(buf, p + 34);
            const attrs = u32(buf, p + 38);
            let localOffset = u32(buf, p + 42);
            const nameStart = p + 46, extraStart = nameStart + nameLen, next = extraStart + extraLen + commentLen;
            if (next > cdOffset + cdSize) { throw new ZipFormatError('corrupt', `central directory entry ${i} too long`); }
            const rawName = buf.subarray(nameStart, extraStart);
            const name = flags & 0x800 ? rawName.toString('utf8') : rawName.toString('latin1');
            // zip64 の大きさ・場所（0xffffffff のものだけ順に入る）
            if (size === 0xffffffff || compressedSize === 0xffffffff || localOffset === 0xffffffff || diskStart === 0xffff) {
                let e = extraStart;
                const eEnd = extraStart + extraLen;
                let found = false;
                while (e + 4 <= eEnd) {
                    const id = u16(buf, e), len = u16(buf, e + 2);
                    if (e + 4 + len > eEnd) { break; }
                    if (id === 0x0001) {
                        let q = e + 4;
                        const qEnd = q + len;
                        if (size === 0xffffffff) { if (q + 8 > qEnd) { break; } size = u64(buf, q); q += 8; }
                        if (compressedSize === 0xffffffff) { if (q + 8 > qEnd) { break; } compressedSize = u64(buf, q); q += 8; }
                        if (localOffset === 0xffffffff) { if (q + 8 > qEnd) { break; } localOffset = u64(buf, q); q += 8; }
                        found = true;
                        break;
                    }
                    e += 4 + len;
                }
                if (!found) { throw new ZipFormatError('corrupt', `zip64 sizes of ${JSON.stringify(name)}`); }
            } else if (diskStart !== 0) {
                return { ok: false, error: 'unsupported', detail: 'multi-disk zip' };
            }
            entries.push({ name, flags, method, crc, compressedSize, size, localOffset, attrs, madeBy });
            p = next;
        }
        return { ok: true, entries };
    } catch (e) {
        if (e instanceof ZipFormatError) { return { ok: false, error: e.kind, detail: e.message }; }
        return { ok: false, error: 'corrupt', detail: e instanceof Error ? e.message : String(e) };
    }
}

// ── 名前・種類を確かめる ──

/** Windows の装置の名前（CON・NUL・COM1 … — 拡張子があっても） */
const DEVICE_NAME_RE = /^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\..*)?$/i;
/** 使えない文字（制御文字・Windows で使えない文字。: は Windows の ADS・ドライブ名） */
const BAD_CHAR_RE = /[\u0000-\u001f\u007f<>:"|?*]/;
const ICON_NAME_RE = /\.(?:svg|png)$/i;

/**
 * zip の中の名前を、書くフォルダからの段の並びにする（\ も区切りとして見る — Windows の zip の名前で外へ出さない）。外へ書く名前・使えない名前は
 * null。フォルダ（/ で終わる名前）は []（書かない）
 */
export function safeZipSegments(name: string): string[] | null {
    if (typeof name !== 'string' || !name || name.length > MAX_NAME) { return null; }
    const n = name.replace(/\\/g, '/');
    if (n.startsWith('/') || /^[A-Za-z]:/.test(n)) { return null; }
    const isDir = n.endsWith('/');
    const segs = (isDir ? n.slice(0, -1) : n).split('/');
    for (const s of segs) {
        if (!s || s === '.' || s === '..') { return null; }
        if (BAD_CHAR_RE.test(s) || /[. ]$/.test(s) || DEVICE_NAME_RE.test(s)) { return null; }
        if (Buffer.byteLength(s, 'utf8') > MAX_SEGMENT_BYTES) { return null; }
    }
    return isDir ? [] : segs;
}

/** 外の属性がリンク・装置など普通でないファイル（上の 16 bit = Unix の st_mode。0 なら DOS の属性だけ — 普通のファイル） */
function isSpecialFile(attrs: number): boolean {
    const mode = (attrs >>> 16) & 0xffff;
    const type = mode & 0o170000;
    return type !== 0 && type !== 0o100000 && type !== 0o040000;
}

/** 目次から取り出す計画を作る（D4 の断るもの — 書く前に数と合計を見る） */
export function planIconZip(entries: IconZipEntry[]): { ok: true; plan: IconZipPlan } | { ok: false; error: IconZipError; detail?: string } {
    const skipped: Partial<Record<IconZipSkipReason, number>> = {};
    const skip = (r: IconZipSkipReason) => { skipped[r] = (skipped[r] || 0) + 1; };
    const items: IconZipPlanItem[] = [];
    const seen = new Set<string>();
    let total = 0;
    for (const entry of entries) {
        const segs = safeZipSegments(entry.name);
        if (segs === null) { skip('unsafe-name'); continue; }
        if (!segs.length) { continue; }   // フォルダ
        if (isSpecialFile(entry.attrs)) { skip('link'); continue; }
        if (segs[0] === '__MACOSX' || segs.some((s) => s.startsWith('.')) || !ICON_NAME_RE.test(segs[segs.length - 1])) { skip('not-icon'); continue; }
        if (entry.flags & 0x1) { skip('encrypted'); continue; }
        if (entry.method !== 0 && entry.method !== 8) { skip('unsupported-method'); continue; }
        if (entry.size <= 0) { skip('not-icon'); continue; }
        if (entry.size > ICON_MAX_BYTES) { skip('too-large'); continue; }
        const key = segs.join('/').normalize('NFC').toLowerCase();
        if (seen.has(key)) { skip('duplicate'); continue; }
        seen.add(key);
        if (items.length >= ICON_ZIP_MAX_FILES) { return { ok: false, error: 'too-many', detail: `more than ${ICON_ZIP_MAX_FILES} icons` }; }
        total += entry.size;
        if (total > ICON_ZIP_MAX_TOTAL_BYTES) { return { ok: false, error: 'too-big-total', detail: `more than ${ICON_ZIP_MAX_TOTAL_BYTES} bytes` }; }
        items.push({ entry, segments: segs });
    }
    return { ok: true, plan: { items, skipped, totalBytes: total } };
}

// ── 中身を読む ──

/** 中身の場所（local header の後ろ — 大きさは目次の値） */
function dataRange(buf: Buffer, e: IconZipEntry): { start: number; end: number } {
    const o = e.localOffset;
    if (o + 30 > buf.length || u32(buf, o) !== 0x04034b50) { throw new ZipFormatError('corrupt', `local header of ${JSON.stringify(e.name)}`); }
    const start = o + 30 + u16(buf, o + 26) + u16(buf, o + 28);
    const end = start + e.compressedSize;
    if (end > buf.length) { throw new ZipFormatError('corrupt', `data of ${JSON.stringify(e.name)} out of range`); }
    return { start, end };
}

/** deflate を伸張する（宣言した大きさを超えたらそこで止める — 入力を INFLATE_STEP ずつ） */
function inflateBounded(data: Uint8Array, expected: number, name: string): Buffer {
    const parts: Uint8Array[] = [];
    let total = 0;
    const inf = new Inflate((chunk: Uint8Array) => {
        total += chunk.length;
        if (total > expected) { throw new ZipFormatError('corrupt', `${JSON.stringify(name)} is larger than its size in the zip`); }
        parts.push(chunk);
    });
    if (!data.length) { inf.push(new Uint8Array(0), true); }
    for (let off = 0; off < data.length; off += INFLATE_STEP) {
        const end = Math.min(data.length, off + INFLATE_STEP);
        inf.push(data.subarray(off, end), end === data.length);
    }
    return Buffer.concat(parts, total);
}

/** 1 つの中身（無圧縮・deflate）。大きさ・CRC が目次と合わなければ壊れている */
function readEntryData(buf: Buffer, e: IconZipEntry, range: { start: number; end: number }): Buffer {
    const raw = buf.subarray(range.start, range.end);
    let out: Buffer;
    if (e.method === 0) {
        if (e.compressedSize !== e.size) { throw new ZipFormatError('corrupt', `${JSON.stringify(e.name)}: stored size mismatch`); }
        out = Buffer.from(raw);
    } else {
        // 伸張する前に、宣言した大きさで入り切らない入力を断る（deflate はどんな中身も 1.2 倍 + 少しを超えない）
        if (e.compressedSize > e.size * 1.2 + 1024) { throw new ZipFormatError('corrupt', `${JSON.stringify(e.name)}: compressed size too large`); }
        try {
            out = inflateBounded(raw, e.size, e.name);
        } catch (err) {
            if (err instanceof ZipFormatError) { throw err; }
            throw new ZipFormatError('corrupt', `${JSON.stringify(e.name)}: ${err instanceof Error ? err.message : String(err)}`);
        }
    }
    if (out.length !== e.size) { throw new ZipFormatError('corrupt', `${JSON.stringify(e.name)}: size mismatch`); }
    if (crc32(out) !== e.crc) { throw new ZipFormatError('corrupt', `${JSON.stringify(e.name)}: CRC mismatch`); }
    return out;
}

/** 少し休む（拡張機能のホスト・デスクトップ版の main process を長く止めない） */
function breathe(): Promise<void> {
    return new Promise((r) => setImmediate(r));
}

/**
 * zip（buf — 呼ぶ側が ICON_ZIP_MAX_BYTES までで読んだもの）から SVG・PNG を destDir（呼ぶ側が作った空のフォルダ）へ取り出す。
 * 断るもの・数は上の注のとおり。途中で壊れていると分かったら error（書いた分の片付けは呼ぶ側 — 一時のフォルダごと消す）。
 * opts.onProgress(done, total) = 取り出した数
 */
export async function extractIconZip(buf: Buffer, destDir: string, opts: { onProgress?: (done: number, total: number) => void; signal?: { aborted: boolean } } = {}): Promise<IconZipResult> {
    if (buf.length > ICON_ZIP_MAX_BYTES) { return { ok: false, error: 'too-large' }; }
    const dir = readIconZipDirectory(buf);
    if (!dir.ok) { return dir; }
    const planned = planIconZip(dir.entries);
    if (!planned.ok) { return planned; }
    const plan = planned.plan;
    if (!plan.items.length) { return { ok: false, error: 'no-icons' }; }
    let root: string;
    try { root = fs.realpathSync(destDir); } catch (e) { return { ok: false, error: 'write-failed', detail: e instanceof Error ? e.message : String(e) }; }
    // 中身の場所が重なる zip（同じ中身を何度も数える zip bomb の形）は断る
    const ranges: Array<{ start: number; end: number; item: IconZipPlanItem }> = [];
    try {
        for (const item of plan.items) { ranges.push({ ...dataRange(buf, item.entry), item }); }
    } catch (e) {
        return { ok: false, error: 'corrupt', detail: e instanceof Error ? e.message : String(e) };
    }
    const sorted = ranges.slice().sort((a, b) => a.start - b.start);
    for (let i = 1; i < sorted.length; i++) {
        if (sorted[i].start < sorted[i - 1].end) { return { ok: false, error: 'corrupt', detail: 'overlapping entries' }; }
    }
    const skipped = { ...plan.skipped };
    let files = 0, bytes = 0;
    for (let i = 0; i < ranges.length; i++) {
        if (opts.signal && opts.signal.aborted) { return { ok: false, error: 'write-failed', detail: 'cancelled' }; }
        const { item } = ranges[i];
        let data: Buffer;
        try {
            data = readEntryData(buf, item.entry, ranges[i]);
        } catch (e) {
            return { ok: false, error: 'corrupt', detail: e instanceof Error ? e.message : String(e) };
        }
        const target = path.join(root, ...item.segments);
        const rel = path.relative(root, target);
        if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) { skipped['unsafe-name'] = (skipped['unsafe-name'] || 0) + 1; continue; }
        try {
            fs.mkdirSync(path.dirname(target), { recursive: true });
            fs.writeFileSync(target, data, { flag: 'wx' });
        } catch (e) {
            const code = (e as NodeJS.ErrnoException)?.code;
            // 大文字小文字だけ違う名前（macOS・Windows）・ファイルとフォルダが同じ名前: 2 つ目は書かない
            if (code === 'EEXIST' || code === 'ENOTDIR' || code === 'EISDIR') { skipped.duplicate = (skipped.duplicate || 0) + 1; continue; }
            return { ok: false, error: 'write-failed', detail: e instanceof Error ? e.message : String(e) };
        }
        files++;
        bytes += data.length;
        if (i % 64 === 63) {
            if (opts.onProgress) { opts.onProgress(i + 1, ranges.length); }
            await breathe();
        }
    }
    if (opts.onProgress) { opts.onProgress(ranges.length, ranges.length); }
    if (!files) { return { ok: false, error: 'no-icons' }; }
    return { ok: true, files, bytes, skipped };
}
