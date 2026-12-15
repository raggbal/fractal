/**
 * icon-zip-builder — 試験用の zip を作る（spec 20261216-0347-icon-library-manager ICL-AC-3 / ICL-AC-4）。
 *
 * 取り出す側（src/shared/icon-zip.ts — fflate の Inflate）と違う実装（Node の zlib.deflateRawSync）で作る。中身・名前・属性（symlink）・宣言する
 * 大きさ・CRC・フラグ（暗号化）・圧縮の方法・zip64 を試験が決められる（悪い zip — `..`・絶対パス・リンク・嘘の大きさ・中身の場所が重なる — を作るため）。
 */
import * as zlib from 'zlib';

export interface ZipEntrySpec {
    name: string;
    data?: Buffer | string;
    /** 0 = 無圧縮・8 = deflate（既定 8） */
    method?: number;
    /** 外の属性（上の 16 bit = Unix の st_mode — symlink は (0o120777 << 16)） */
    attrs?: number;
    /** 作った OS（上の byte — 3 = Unix。既定 3） */
    madeByHost?: number;
    /** 目次に書く大きさ（嘘をつく — 既定は本当の大きさ） */
    declaredSize?: number;
    /** 目次に書く CRC（嘘をつく） */
    crc?: number;
    flags?: number;
    /** 中身を前の行と同じ場所にする（重なる zip） */
    sameDataAs?: number;
}

const CRC_TABLE = (() => {
    const t = new Int32Array(256);
    for (let n = 0; n < 256; n++) {
        let c = n;
        for (let k = 0; k < 8; k++) { c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; }
        t[n] = c;
    }
    return t;
})();

export function crc32Of(b: Buffer): number {
    let c = -1;
    for (let i = 0; i < b.length; i++) { c = CRC_TABLE[(c ^ b[i]) & 0xff] ^ (c >>> 8); }
    return (c ^ -1) >>> 0;
}

/** zip を作る（opts.zip64 = 目次の終わりを zip64 の形で書く） */
export function buildZip(entries: ZipEntrySpec[], opts: { zip64?: boolean } = {}): Buffer {
    const locals: Buffer[] = [];
    const central: Buffer[] = [];
    const offsets: number[] = [];
    let offset = 0;
    const written: Array<{ offset: number; compressed: Buffer; method: number; crc: number; size: number }> = [];
    entries.forEach((e, i) => {
        const data = Buffer.isBuffer(e.data) ? e.data : Buffer.from(e.data ?? '', 'utf8');
        const method = e.method ?? 8;
        const compressed = method === 8 ? zlib.deflateRawSync(data) : data;
        const crc = e.crc ?? crc32Of(data);
        const size = e.declaredSize ?? data.length;
        const name = Buffer.from(e.name, 'utf8');
        const flags = (e.flags ?? 0) | 0x800;
        let localOffset = offset;
        if (e.sameDataAs !== undefined) {
            localOffset = written[e.sameDataAs].offset;
        } else {
            const lh = Buffer.alloc(30);
            lh.writeUInt32LE(0x04034b50, 0);
            lh.writeUInt16LE(20, 4);
            lh.writeUInt16LE(flags, 6);
            lh.writeUInt16LE(method, 8);
            lh.writeUInt32LE(crc, 14);
            lh.writeUInt32LE(compressed.length, 18);
            lh.writeUInt32LE(size, 22);
            lh.writeUInt16LE(name.length, 26);
            lh.writeUInt16LE(0, 28);
            locals.push(lh, name, compressed);
            offset += lh.length + name.length + compressed.length;
        }
        offsets.push(localOffset);
        written.push({ offset: localOffset, compressed, method, crc, size });
        const ch = Buffer.alloc(46);
        ch.writeUInt32LE(0x02014b50, 0);
        ch.writeUInt16LE(((e.madeByHost ?? 3) << 8) | 20, 4);
        ch.writeUInt16LE(20, 6);
        ch.writeUInt16LE(flags, 8);
        ch.writeUInt16LE(method, 10);
        ch.writeUInt32LE(crc, 16);
        ch.writeUInt32LE(e.sameDataAs !== undefined ? written[e.sameDataAs].compressed.length : compressed.length, 20);
        ch.writeUInt32LE(size, 24);
        ch.writeUInt16LE(name.length, 28);
        ch.writeUInt32LE((e.attrs ?? ((0o100644 << 16) >>> 0)) >>> 0, 38);
        ch.writeUInt32LE(localOffset, 42);
        central.push(ch, name);
        void i;
    });
    const cd = Buffer.concat(central);
    const cdOffset = offset;
    const parts: Buffer[] = [...locals, cd];
    if (opts.zip64) {
        const z = Buffer.alloc(56);
        z.writeUInt32LE(0x06064b50, 0);
        z.writeBigUInt64LE(44n, 4);
        z.writeUInt16LE(45, 12);
        z.writeUInt16LE(45, 14);
        z.writeBigUInt64LE(BigInt(entries.length), 24);
        z.writeBigUInt64LE(BigInt(entries.length), 32);
        z.writeBigUInt64LE(BigInt(cd.length), 40);
        z.writeBigUInt64LE(BigInt(cdOffset), 48);
        const loc = Buffer.alloc(20);
        loc.writeUInt32LE(0x07064b50, 0);
        loc.writeBigUInt64LE(BigInt(cdOffset + cd.length), 8);
        loc.writeUInt32LE(1, 16);
        const eocd = Buffer.alloc(22);
        eocd.writeUInt32LE(0x06054b50, 0);
        eocd.writeUInt16LE(0xffff, 8);
        eocd.writeUInt16LE(0xffff, 10);
        eocd.writeUInt32LE(0xffffffff, 12);
        eocd.writeUInt32LE(0xffffffff, 16);
        parts.push(z, loc, eocd);
    } else {
        const eocd = Buffer.alloc(22);
        eocd.writeUInt32LE(0x06054b50, 0);
        eocd.writeUInt16LE(entries.length, 8);
        eocd.writeUInt16LE(entries.length, 10);
        eocd.writeUInt32LE(cd.length, 12);
        eocd.writeUInt32LE(cdOffset, 16);
        parts.push(eocd);
    }
    return Buffer.concat(parts);
}

/** 色違いの SVG（大きさの印つきのファイル名で見分ける） */
export function svgIcon(color: string, size = 64): string {
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}"><rect width="${size}" height="${size}" fill="${color}"/></svg>`;
}

/** 小さい PNG（頭だけ — 正典 imageKindOf が PNG と見る） */
export const TINY_PNG = Buffer.concat([Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex'), Buffer.alloc(16, 1)]);
