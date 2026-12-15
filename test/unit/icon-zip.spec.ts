/**
 * icon-zip.spec.ts — zip から SVG・PNG だけを取り出す正典（src/shared/icon-zip.ts — spec 20261216-0347-icon-library-manager D4 / ICL-AC-4）
 *
 * - ICL-AC-4: `..`・絶対パス・ドライブ名・\ で外へ出る名前・空の段・Windows で使えない名前・リンク（symlink）・装置・SVG / PNG 以外・隠しファイル・
 *   __MACOSX・2MB を超えるもの・暗号化・deflate でないもの・同じ名前（大文字小文字だけ違うものも）は取り出さない。目次が多すぎる・アイコンが多すぎる・
 *   合計が大きすぎる・zip でない・壊れている（CRC・大きさの嘘・宣言より大きく伸びる — zip bomb・中身の場所が重なる）zip は丸ごと断る。書くのは
 *   渡したフォルダの中だけ（外には何も作らない）。zip64 も読む
 * zip は試験の zip の作り手（test/utils/icon-zip-builder.ts — Node の zlib で作る: 取り出す側の fflate と違う実装）で作る。
 */
import { test, expect } from '@playwright/test';
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as zlib from 'zlib';
import { extractIconZip, readIconZipDirectory, planIconZip, safeZipSegments, crc32, ICON_ZIP_MAX_ENTRIES, ICON_ZIP_MAX_FILES, ICON_ZIP_MAX_TOTAL_BYTES } from '../../src/shared/icon-zip';
import { ICON_MAX_BYTES } from '../../src/shared/canvas-icon-libraries';
import { buildZip, crc32Of, svgIcon, TINY_PNG, type ZipEntrySpec } from '../utils/icon-zip-builder';

const dirs: string[] = [];
function tmp(prefix: string): string {
    const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
    dirs.push(d);
    return d;
}
test.afterAll(() => { for (const d of dirs) { try { fs.rmSync(d, { recursive: true, force: true }); } catch { /* noop */ } } });

/** dest の中のファイル（相対パス → 大きさ）。symlink は 'link' */
function tree(root: string): Record<string, number | 'link'> {
    const out: Record<string, number | 'link'> = {};
    const walk = (d: string) => {
        for (const e of fs.readdirSync(d, { withFileTypes: true })) {
            const abs = path.join(d, e.name);
            const rel = path.relative(root, abs).split(path.sep).join('/');
            if (e.isSymbolicLink()) { out[rel] = 'link'; } else if (e.isDirectory()) { walk(abs); } else { out[rel] = fs.statSync(abs).size; }
        }
    };
    walk(root);
    return out;
}
/** 取り出す先（parent/dest — parent に外へ書かれたものが無いかを見る） */
function dest() {
    const parent = tmp('icz-');
    const d = path.join(parent, 'dest');
    fs.mkdirSync(d);
    return { parent, d };
}
const SYMLINK = (0o120777 << 16) >>> 0;

test.describe('ICL-AC-4 zip の取り出し', () => {
    test('ICL-AC-4 SVG・PNG だけを、zip の中のフォルダのまま取り出す（名前に空白・+・括弧があってもよい）。SVG / PNG 以外・隠しファイル・__MACOSX の写し・空のファイルは取り出さない（数えるだけ）', async () => {
        const svg = svgIcon('#ED7100');
        const zip = buildZip([
            { name: 'Icons/' },
            { name: 'Icons/ai + machine learning/00028-icon-service-Batch-AI.svg', data: svg },
            { name: 'Icons/compute/10021-icon-service-Virtual-Machine (Classic).svg', data: svg, method: 0 },
            { name: 'Icons/compute/vm.png', data: TINY_PNG },
            { name: 'Icons/README.pdf', data: '%PDF-1.4' },
            { name: 'Icons/.DS_Store', data: 'x' },
            { name: '__MACOSX/Icons/._vm.svg', data: 'resource fork' },
            { name: 'Icons/.hidden/x.svg', data: svg },
            { name: 'Icons/empty.svg', data: '' },
        ]);
        const { parent, d } = dest();
        const r = await extractIconZip(zip, d);
        expect(r).toEqual({ ok: true, files: 3, bytes: Buffer.byteLength(svg) * 2 + TINY_PNG.length, skipped: { 'not-icon': 5 } });
        expect(tree(d)).toEqual({
            'Icons/ai + machine learning/00028-icon-service-Batch-AI.svg': Buffer.byteLength(svg),
            'Icons/compute/10021-icon-service-Virtual-Machine (Classic).svg': Buffer.byteLength(svg),
            'Icons/compute/vm.png': TINY_PNG.length,
        });
        expect(fs.readFileSync(path.join(d, 'Icons/compute/10021-icon-service-Virtual-Machine (Classic).svg'), 'utf8')).toBe(svg);
        expect(fs.readdirSync(parent)).toEqual(['dest']);
    });

    test('ICL-AC-4 フォルダの外へ書く名前（`..`・絶対パス・ドライブ名・\\ の `..`・空の段・`.`）・Windows で使えない名前（:・<>|?*・末尾の . と空白・CON など）は取り出さず、外には何も作らない', async () => {
        const svg = svgIcon('#000');
        const bad = [
            '../evil.svg', 'a/../../evil.svg', '..\\evil.svg', 'a\\..\\..\\evil.svg', '/tmp/evil.svg', '\\evil.svg', 'C:/evil.svg', 'C:\\evil.svg',
            'a//b.svg', './x.svg', 'a/./x.svg', 'a/b:stream.svg', 'a<b.svg', 'a|b.svg', 'a?.svg', 'a*.svg', 'dir./x.svg', 'dir /x.svg', 'con.svg', 'NUL', 'com1.png',
            'x'.repeat(256) + '.svg',
        ];
        const zip = buildZip([...bad.map((name) => ({ name, data: svg })), { name: 'ok/fine.svg', data: svg }]);
        const { parent, d } = dest();
        const r = await extractIconZip(zip, d);
        expect(r).toEqual({ ok: true, files: 1, bytes: Buffer.byteLength(svg), skipped: { 'unsafe-name': bad.length } });
        expect(tree(d)).toEqual({ 'ok/fine.svg': Buffer.byteLength(svg) });
        expect(fs.readdirSync(parent)).toEqual(['dest']);
        expect(fs.existsSync('/tmp/evil.svg') && fs.readFileSync('/tmp/evil.svg', 'utf8') === svg).toBe(false);
        for (const n of bad) { expect(safeZipSegments(n), n).toBeNull(); }
        expect(safeZipSegments('Icons/compute/')).toEqual([]);
        expect(safeZipSegments('a\\b\\c.svg')).toEqual(['a', 'b', 'c.svg']);
    });

    test('ICL-AC-4 リンク（symlink — 中身はリンクの先の名前）・装置・FIFO は取り出さない（リンクも、リンクの先の名前を書いたファイルも作らない）。Unix の普通のファイル・DOS の属性の行は取り出す', async () => {
        const svg = svgIcon('#111');
        const zip = buildZip([
            { name: 'link.svg', data: '/etc/passwd', attrs: SYMLINK, method: 0 },
            { name: 'dir/link-to-dir.png', data: '../../', attrs: SYMLINK },
            { name: 'fifo.svg', data: svg, attrs: (0o010644 << 16) >>> 0 },
            { name: 'chardev.svg', data: svg, attrs: (0o020644 << 16) >>> 0 },
            { name: 'regular.svg', data: svg, attrs: (0o100644 << 16) >>> 0 },
            { name: 'dos.svg', data: svg, attrs: 0x20, madeByHost: 0 },
        ]);
        const { d } = dest();
        const r = await extractIconZip(zip, d);
        expect(r).toMatchObject({ ok: true, files: 2, skipped: { link: 4 } });
        expect(tree(d)).toEqual({ 'regular.svg': Buffer.byteLength(svg), 'dos.svg': Buffer.byteLength(svg) });
    });

    test('ICL-AC-4 2MB（今のアイコンの上限 ICON_MAX_BYTES）を超えるもの・暗号化されたもの・deflate でも無圧縮でもないもの・同じ名前の 2 つ目（大文字小文字だけ違うものも）は取り出さない。ちょうど 2MB は取り出す', async () => {
        const exact = Buffer.alloc(ICON_MAX_BYTES, 0x20);
        exact.write('<svg xmlns="http://www.w3.org/2000/svg">', 0);
        const over = Buffer.alloc(ICON_MAX_BYTES + 1, 0x20);
        const zip = buildZip([
            { name: 'exact.svg', data: exact },
            { name: 'over.svg', data: over },
            { name: 'secret.svg', data: svgIcon('#222'), flags: 0x1 },
            { name: 'bzip2.svg', data: svgIcon('#333'), method: 12 },
            { name: 'Same.svg', data: svgIcon('#444') },
            { name: 'same.svg', data: svgIcon('#555') },
            { name: 'Same.svg', data: svgIcon('#666') },
        ]);
        const { d } = dest();
        const r = await extractIconZip(zip, d);
        expect(r).toMatchObject({ ok: true, files: 2, skipped: { 'too-large': 1, encrypted: 1, 'unsupported-method': 1, duplicate: 2 } });
        expect(tree(d)).toEqual({ 'exact.svg': ICON_MAX_BYTES, 'Same.svg': Buffer.byteLength(svgIcon('#444')) });
        expect(fs.readFileSync(path.join(d, 'Same.svg'), 'utf8')).toBe(svgIcon('#444'));
    });

    test('ICL-AC-4 数が多すぎる zip は丸ごと断る（目次 ICON_ZIP_MAX_ENTRIES を超える・アイコン ICON_ZIP_MAX_FILES を超える）。合計が ICON_ZIP_MAX_TOTAL_BYTES を超える zip も（宣言した大きさで — 中身を読む前に）。何も書かない', async () => {
        const many = (n: number, mk: (i: number) => ZipEntrySpec) => buildZip(Array.from({ length: n }, (_x, i) => mk(i)));
        const tooManyEntries = many(ICON_ZIP_MAX_ENTRIES + 1, (i) => ({ name: `f/${i}.txt`, data: '', method: 0 }));
        const { d } = dest();
        expect(readIconZipDirectory(tooManyEntries)).toMatchObject({ ok: false, error: 'too-many' });
        expect(await extractIconZip(tooManyEntries, d)).toMatchObject({ ok: false, error: 'too-many' });
        const tooManyIcons = many(ICON_ZIP_MAX_FILES + 1, (i) => ({ name: `i/${i}.svg`, data: 's', method: 0 }));
        expect(await extractIconZip(tooManyIcons, d)).toMatchObject({ ok: false, error: 'too-many' });
        // 合計: 2MB と宣言した行を上限を超えるまで（中身は小さい — 宣言で断る）
        const n = Math.floor(ICON_ZIP_MAX_TOTAL_BYTES / ICON_MAX_BYTES) + 1;
        const tooBig = many(n, (i) => ({ name: `b/${i}.svg`, data: 'x', method: 0, declaredSize: ICON_MAX_BYTES }));
        const dir = readIconZipDirectory(tooBig);
        expect(dir.ok && planIconZip(dir.entries)).toMatchObject({ ok: false, error: 'too-big-total' });
        expect(await extractIconZip(tooBig, d)).toMatchObject({ ok: false, error: 'too-big-total' });
        expect(tree(d)).toEqual({});
    });

    test('ICL-AC-4 壊れた zip は断る: zip でない・途中で切れた・CRC が違う・宣言より小さい / 大きい中身・宣言より大きく伸びる deflate（zip bomb — すぐ止まる）・中身の場所が重なる（同じ中身を何度も数える形）', async () => {
        const svg = svgIcon('#777');
        const { d } = dest();
        expect(await extractIconZip(Buffer.from('this is not a zip at all, just text'), d)).toMatchObject({ ok: false, error: 'not-zip' });
        const good = buildZip([{ name: 'a.svg', data: svg }, { name: 'b.svg', data: svg }]);
        expect(await extractIconZip(good.subarray(0, good.length - 30), d)).toMatchObject({ ok: false });
        expect(await extractIconZip(buildZip([{ name: 'a.svg', data: svg, crc: 12345 }]), d)).toMatchObject({ ok: false, error: 'corrupt', detail: expect.stringContaining('CRC') });
        expect(await extractIconZip(buildZip([{ name: 'a.svg', data: svg, declaredSize: 10 }]), d)).toMatchObject({ ok: false, error: 'corrupt' });
        expect(await extractIconZip(buildZip([{ name: 'a.svg', data: svg, declaredSize: Buffer.byteLength(svg) + 100 }]), d)).toMatchObject({ ok: false, error: 'corrupt' });
        expect(await extractIconZip(buildZip([{ name: 'a.svg', data: svg, method: 0, declaredSize: 5 }]), d)).toMatchObject({ ok: false, error: 'corrupt' });
        // zip bomb: 0 が 64MB（deflate で約 64KB）を 100KB と宣言 — 宣言を超えたところで止める（全部は伸ばさない）
        const bomb = Buffer.alloc(64 * 1024 * 1024, 0);
        const zipBomb = buildZip([{ name: 'bomb.svg', data: bomb, declaredSize: 100 * 1024, crc: crc32Of(bomb.subarray(0, 100 * 1024)) }]);
        expect(zipBomb.length).toBeLessThan(200 * 1024);
        const t0 = Date.now();
        expect(await extractIconZip(zipBomb, d)).toMatchObject({ ok: false, error: 'corrupt', detail: expect.stringContaining('larger than its size') });
        expect(Date.now() - t0).toBeLessThan(2000);
        // 宣言より圧縮した中身が大きすぎる（どんな中身も deflate で 1.2 倍 + 少しを超えない — 伸ばす前に断る）
        const noise = crypto.randomBytes(8192);
        expect(zlib.deflateRawSync(noise).length).toBeGreaterThan(2000);
        expect(await extractIconZip(buildZip([{ name: 'p.svg', data: noise, declaredSize: 10 }]), d)).toMatchObject({ ok: false, error: 'corrupt', detail: expect.stringContaining('compressed size too large') });
        // 中身の場所が重なる（2 つ目の行が 1 つ目と同じ中身を指す）
        const overlap = buildZip([{ name: 'a.svg', data: svg }, { name: 'b.svg', data: svg, sameDataAs: 0 }]);
        expect(await extractIconZip(overlap, d)).toMatchObject({ ok: false, error: 'corrupt', detail: 'overlapping entries' });
        expect(crc32(Buffer.from(svg))).toBe(crc32Of(Buffer.from(svg)));
    });

    test('ICL-AC-4 zip64 の目次の終わりも読む・100MB を超える zip は開かない', async () => {
        const svg = svgIcon('#888');
        const zip = buildZip([{ name: 'z/a.svg', data: svg }, { name: 'z/b.png', data: TINY_PNG }], { zip64: true });
        const { d } = dest();
        expect(await extractIconZip(zip, d)).toMatchObject({ ok: true, files: 2 });
        expect(tree(d)).toEqual({ 'z/a.svg': Buffer.byteLength(svg), 'z/b.png': TINY_PNG.length });
        const huge = Buffer.alloc(100 * 1024 * 1024 + 1);
        expect(await extractIconZip(huge, dest().d)).toMatchObject({ ok: false, error: 'too-large' });
    });
});
