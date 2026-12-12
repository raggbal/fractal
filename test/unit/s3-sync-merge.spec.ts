/**
 * s3-sync-merge — S3 同期を「前回の同期の中身（同期の基準）」で混ぜる（spec 20261207-1238-s3-sync-merge / ADR-0017）
 *
 * 本物の AWS には出ない: test/utils/fake-s3.ts のメモリの中の偽の S3（ETag・If-Match / If-None-Match の 412・CopyObject・
 * DeleteObject・バージョニング）を s3Sync に注入し、2 つの手元のフォルダ（2 台のマシン）を同じ prefix に同期する。
 * 基準の置き場はマシンごとの一時フォルダ（AC-4 だけ HOME を一時フォルダにして既定の ~/.fractal/sync-base を確かめる）。
 *
 * S3M-AC-1: 片方だけ変えたファイルは写り、基準が進む。両方で同じ変更・両方で削除は何もしない。基準が無いときは newer-wins で写し
 *           消さない。途中で落ちたら終わった分だけ基準が進む
 * S3M-AC-2: 両方が変えた md・.out・outline.note・canvas を 3-way で混ぜ、同じ所の衝突は両方の内容を残す。画像は競合の写しを作る。
 *           結果に混ぜた・両方残した・消した件数が出る
 * S3M-AC-3: アップロードは If-Match（基準の ETag）で、断られたら取り直して混ぜ直す。削除: 手元はゴミ箱、S3 はバージョニングが
 *           有効なら消し、無効なら .fractal-trash/<日付>/ へ写してから消す
 * S3M-AC-4: 基準は ~/.fractal/sync-base/ にあり（note と S3 の場所ごと）、両方から消えたファイル・登録から外した note の基準は消える
 *           （分からないとき — フォルダが見つからない・パスを保存していない・一覧が読めない — は消さない）。「同期の基準を掃除」で大きさを見て消せる
 * S3M-OPS: Remote Delete & Upload / Local Delete & Download は今までどおり動き、その結果で基準を作り直す
 * S3M-TRASH: コマンド「S3 の同期のゴミ箱を空にする」（D4 — たまった分はコマンドで空にできる）
 * S3M-EXCL: 同期しないもの（.DS_Store・同期のゴミ箱・一時ファイル）・note の外を指す key
 */
import { test, expect } from '@playwright/test';
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { S3Client } from '@aws-sdk/client-s3';
import { FakeS3 } from '../utils/fake-s3';
import {
    s3Sync,
    s3RemoteDeleteAndUpload,
    s3LocalDeleteAndDownload,
    s3SyncSummaryText,
    s3SyncErrorText,
    type S3SyncConfig,
    type S3SyncDeps,
    type S3SyncProgress,
} from '../../src/notes-s3-sync';
import {
    SyncBaseSession,
    defaultSyncBaseRoot,
    noteBaseDir,
    listSyncBases,
    pruneSyncBases,
    readNoteS3BucketPath,
} from '../../src/s3-sync-base';
import { MAX_CONDITIONAL_RETRIES, SyncRetryExhaustedError } from '../../src/s3-per-file-sync';
import { runSyncBaseCleanup, runEmptySyncTrash, resolveSyncTrashBucketPath } from '../../src/s3-sync-base-command';
import { uploadFileConditional, isPreconditionFailedError } from '../../src/shared/s3-sdk-client';
import { initLocale, t } from '../../src/i18n/messages';

// eslint-disable-next-line @typescript-eslint/no-var-requires
const CM = require('../../src/shared/canvas-model.js');

/** 同期した時刻（ゴミ箱の日付・競合の写しの日時） */
const NOW = (): Date => new Date(2026, 11, 9, 15, 30, 0);
const PREFIX = 'notes/';

const tmpRoots: string[] = [];
function mkTmp(tag: string): string {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), `s3m-${tag}-`));
    tmpRoots.push(d);
    return d;
}

// 本物の AWS に出ない番人: 偽の S3 は自分の send を持つ。それ以外の S3Client が送ろうとしたら落とす
const realSend = S3Client.prototype.send;
test.beforeAll(() => {
    (S3Client.prototype as any).send = () => { throw new Error('a real AWS call was attempted in a unit test'); };
});
test.afterAll(() => {
    S3Client.prototype.send = realSend;
    for (const d of tmpRoots) fs.rmSync(d, { recursive: true, force: true });
});

const sha = (s: string | Buffer): string => crypto.createHash('sha256').update(s).digest('hex');

/** 1 台のマシン（note のフォルダ・基準の置き場・OS のゴミ箱） */
class Machine {
    readonly dir: string;
    readonly baseRoot: string;
    readonly trashDir: string;
    readonly trashed: string[] = [];
    private tick = 0;

    constructor(readonly name: string, readonly fake: FakeS3) {
        const root = mkTmp(name);
        this.dir = path.join(root, 'note');
        fs.mkdirSync(this.dir);
        this.baseRoot = path.join(root, 'home', '.fractal', 'sync-base');
        this.trashDir = path.join(root, 'trash');
        fs.mkdirSync(this.trashDir);
    }

    config(): S3SyncConfig {
        return { bucketPath: `${this.fake.bucket}/notes`, localPath: this.dir, accessKeyId: 'AKIAFAKE', secretAccessKey: 'fake-secret', region: 'us-east-1' };
    }

    /** 書く（mtime は毎回違う値 — 同じ大きさの書き換えも「変えた」になる） */
    write(rel: string, content: string | Buffer): void {
        const p = path.join(this.dir, rel);
        fs.mkdirSync(path.dirname(p), { recursive: true });
        fs.writeFileSync(p, content);
        const t = new Date(Date.UTC(2026, 11, 10) + (++this.tick) * 1000);
        fs.utimesSync(p, t, t);
    }

    read(rel: string): string | null {
        try { return fs.readFileSync(path.join(this.dir, rel), 'utf8'); } catch { return null; }
    }

    exists(rel: string): boolean {
        return fs.existsSync(path.join(this.dir, rel));
    }

    /** ユーザーが手元で消した */
    remove(rel: string): void {
        fs.rmSync(path.join(this.dir, rel));
    }

    files(): string[] {
        const out: string[] = [];
        const walk = (d: string, pre: string) => {
            for (const e of fs.readdirSync(d, { withFileTypes: true })) {
                if (e.isDirectory()) walk(path.join(d, e.name), pre + e.name + '/');
                else out.push(pre + e.name);
            }
        };
        walk(this.dir, '');
        return out.sort();
    }

    deps(extra: Partial<S3SyncDeps> = {}): S3SyncDeps {
        return {
            s3: this.fake.client,
            baseRoot: this.baseRoot,
            now: NOW,
            conflictLabel: 'conflict',
            trash: async (abs: string) => {
                const dest = path.join(this.trashDir, `${this.trashed.length}-${path.basename(abs)}`);
                fs.renameSync(abs, dest);
                this.trashed.push(path.relative(this.dir, abs).split(path.sep).join('/'));
            },
            ...extra,
        };
    }

    async sync(extra: Partial<S3SyncDeps> = {}) {
        const progress: S3SyncProgress[] = [];
        const result = await s3Sync(this.config(), (p) => progress.push(p), this.deps(extra));
        return { result, progress };
    }

    /** この note・このバケット・prefix の基準のフォルダ */
    baseDir(): string {
        const found = listSyncBases(this.baseRoot).find((x) => x.note === path.resolve(this.dir) && x.bucket === this.fake.bucket && x.prefix === PREFIX);
        return found ? found.dir : noteBaseDir(this.baseRoot, this.dir, this.fake.bucket, PREFIX);
    }

    manifest(): any {
        return JSON.parse(fs.readFileSync(path.join(this.baseDir(), 'base.json'), 'utf8'));
    }

    entry(rel: string): any {
        return this.manifest().files[rel];
    }
}

function setup(): { fake: FakeS3; a: Machine; b: Machine } {
    const fake = new FakeS3();
    return { fake, a: new Machine('a', fake), b: new Machine('b', fake) };
}

/** 2 台を同期しきった状態にする（A が作って送り、B が受け取る） */
async function bothSynced(files: Record<string, string | Buffer>) {
    const s = setup();
    for (const [rel, c] of Object.entries(files)) s.a.write(rel, c);
    await s.a.sync();
    await s.b.sync();
    for (const rel of Object.keys(files)) expect(s.b.read(rel), `B got ${rel}`).toBe(s.a.read(rel));
    return s;
}

function outDoc(nodes: Array<[string, string]>): string {
    const data: any = { title: 'Out', rootIds: nodes.map(([id]) => id), nodes: {} };
    for (const [id, text] of nodes) data.nodes[id] = { id, parentId: null, children: [], text, subtext: '', tags: [] };
    return JSON.stringify(data, null, 2);
}

function canvasDoc(mutate?: (c: any) => void): string {
    const c = CM.parseCanvas(JSON.stringify({
        version: 1, id: 'cv1', title: 'Board',
        items: [
            { id: 'i1', type: 'sticky', x: 0, y: 0, w: 160, h: 120, text: 'one', color: 'yellow' },
            { id: 'i2', type: 'sticky', x: 300, y: 0, w: 160, h: 120, text: 'two', color: 'yellow' },
            { id: 'i3', type: 'shape', x: 0, y: 300, w: 160, h: 100, text: 'three', color: 'blue', shape: 'rect' },
        ],
        edges: [{ id: 'e1', from: 'i1', to: 'i2' }],
    })).canvas;
    if (mutate) mutate(c);
    return CM.serializeCanvas(c);
}

// ────────────────────────────────────────────────
// S3M-AC-1
// ────────────────────────────────────────────────

test.describe('S3M-AC-1 片方だけ・同じ変更・両方で削除・基準なし・途中で落ちる', () => {
    test('S3M-AC-1 片方だけ変えたファイルは写り、基準が進む', async () => {
        const { fake, a, b } = await bothSynced({ 'page.md': 'one\ntwo\n', 'images/p.png': Buffer.from([1, 2, 3]) });
        const before = a.entry('page.md');
        expect(before.hash).toBe(sha('one\ntwo\n'));

        a.write('page.md', 'one\ntwo\nthree\n');
        const ra = (await a.sync()).result;
        expect(ra.uploaded).toBe(1);
        expect(ra.downloaded).toBe(0);
        expect(fake.text(PREFIX + 'page.md')).toBe('one\ntwo\nthree\n');
        // A の基準が新しい中身・新しい ETag に進んだ
        const after = a.entry('page.md');
        expect(after.hash).toBe(sha('one\ntwo\nthree\n'));
        expect(after.etag).toBe(fake.objects.get(PREFIX + 'page.md')!.etag);
        expect(after.etag).not.toBe(before.etag);

        // B は S3 の側だけが変わった → 受け取るだけ（送らない）
        const putsBefore = fake.callsOf('PutObjectCommand').length;
        const rb = (await b.sync()).result;
        expect(rb.downloaded).toBe(1);
        expect(rb.uploaded).toBe(0);
        expect(fake.callsOf('PutObjectCommand').length).toBe(putsBefore);
        expect(b.read('page.md')).toBe('one\ntwo\nthree\n');
        expect(b.entry('page.md').hash).toBe(sha('one\ntwo\nthree\n'));

        // B の画像だけを変える → A が受け取る
        b.write('images/p.png', Buffer.from([9, 9, 9, 9]));
        expect((await b.sync()).result.uploaded).toBe(1);
        expect((await a.sync()).result.downloaded).toBe(1);
        expect(fs.readFileSync(path.join(a.dir, 'images/p.png'))).toEqual(Buffer.from([9, 9, 9, 9]));

        // 変えていなければ何もしない
        const calls = fake.calls.length;
        const again = (await a.sync()).result;
        expect(again.uploaded + again.downloaded + again.merged + again.keptBoth + again.deleted).toBe(0);
        expect(fake.calls.slice(calls).map((c) => c.name)).toEqual(['ListObjectsV2Command']);
    });

    test('S3M-AC-1 両方で同じ変更・両方で削除は何もしない', async () => {
        const { fake, a, b } = await bothSynced({ 'same.md': 'v1\n', 'gone.md': 'bye\n', 'keep.md': 'k\n', 'same.png': Buffer.from([1]) });
        // B: 同じ変更をして送る・gone.md を消して送る
        b.write('same.md', 'v2 same\n');
        b.write('same.png', Buffer.from([2, 2]));
        b.remove('gone.md');
        const rb = (await b.sync()).result;
        expect(rb.uploaded).toBe(2);
        expect(rb.deleted).toBe(1);
        expect(fake.objects.has(PREFIX + 'gone.md')).toBe(false);

        // A: 手元でも同じ変更・同じ削除
        a.write('same.md', 'v2 same\n');
        a.write('same.png', Buffer.from([2, 2]));
        a.remove('gone.md');
        const mark = fake.calls.length;
        const ra = (await a.sync()).result;
        const names = fake.calls.slice(mark).map((c) => c.name);
        expect(ra.merged).toBe(0);
        expect(ra.keptBoth).toBe(0);
        expect(ra.deleted).toBe(0);
        expect(ra.uploaded).toBe(0);
        expect(ra.downloaded).toBe(0);
        // 送らない・消さない・写さない（中身を比べるために読むだけ）
        expect(names.filter((n) => /Put|Delete|Copy|Upload/.test(n))).toEqual([]);
        expect(a.read('same.md')).toBe('v2 same\n');
        expect(a.files()).toEqual(['keep.md', 'same.md', 'same.png']);   // 画像も競合の写しを作らない
        expect(a.trashed).toEqual([]);
        expect(a.entry('same.png').etag).toBe(fake.objects.get(PREFIX + 'same.png')!.etag);
        // 基準: same.md は S3 の版に進み、gone.md は基準から外れる
        expect(a.entry('same.md').etag).toBe(fake.objects.get(PREFIX + 'same.md')!.etag);
        expect(a.entry('same.md').hash).toBe(sha('v2 same\n'));
        expect(a.entry('gone.md')).toBeUndefined();
    });

    test('S3M-AC-1 基準が無いときは newer-wins で写し、消さない', async () => {
        const fake = new FakeS3();
        const a = new Machine('a', fake);
        // S3 に別のマシンが置いたもの（基準なし）
        fake.putText(PREFIX + 'remote-only.md', 'from s3\n');
        fake.putText(PREFIX + 'both.md', 'newer on s3\n');
        fake.putText(PREFIX + 'same.md', 'identical\n');
        // 手元: 手元だけのもの・古い both.md・同じ中身の same.md
        a.write('local-only.md', 'from local\n');
        a.write('both.md', 'old local\n');
        const old = new Date(Date.UTC(2026, 0, 1));
        fs.utimesSync(path.join(a.dir, 'both.md'), old, old);
        a.write('same.md', 'identical\n');

        const r = (await a.sync()).result;
        expect(r.usedBase).toBe(false);
        expect(a.read('remote-only.md')).toBe('from s3\n');       // S3 だけ → 受け取る
        expect(fake.text(PREFIX + 'local-only.md')).toBe('from local\n'); // 手元だけ → 送る（消さない）
        expect(a.read('both.md')).toBe('newer on s3\n');           // S3 が新しい → S3 の版
        expect(a.read('same.md')).toBe('identical\n');
        expect(r.deleted).toBe(0);
        expect(a.trashed).toEqual([]);
        expect(fake.callsOf('DeleteObjectCommand')).toEqual([]);
        expect(fake.callsOf('CopyObjectCommand')).toEqual([]);
        // 同じ中身（ETag = md5）は転送しない
        expect(fake.callsOf('GetObjectCommand').map((c) => c.input.Key)).not.toContain(PREFIX + 'same.md');
        expect(fake.callsOf('PutObjectCommand').map((c) => c.input.Key)).not.toContain(PREFIX + 'same.md');
        // 基準ができた（次から 3-way）
        expect(a.manifest().established).toBe(true);
        expect(Object.keys(a.manifest().files).sort()).toEqual(['both.md', 'local-only.md', 'remote-only.md', 'same.md']);

        // 基準を消すと、また newer-wins（消したファイルを消し返さない）
        fs.rmSync(a.baseDir(), { recursive: true, force: true });
        fake.objects.delete(PREFIX + 'remote-only.md');   // S3 で消えた
        const r2 = (await a.sync()).result;
        expect(r2.usedBase).toBe(false);
        expect(a.read('remote-only.md')).toBe('from s3\n');        // 手元では消さない
        expect(fake.text(PREFIX + 'remote-only.md')).toBe('from s3\n'); // 送り直す
        expect(a.trashed).toEqual([]);
    });

    test('S3M-AC-1 途中で落ちたら終わった分だけ基準が進む（次の同期で残りを続ける）', async () => {
        const { fake, a } = await bothSynced({ 'f1.md': '1\n', 'f2.md': '2\n', 'f3.md': '3\n' });
        const oldF3 = a.entry('f3.md');
        a.write('f1.md', '1 changed\n');
        a.write('f2.md', '2 changed\n');
        a.write('f3.md', '3 changed\n');
        fake.beforeSend = (name, input) => {
            if (name === 'PutObjectCommand' && input.Key === PREFIX + 'f3.md') throw Object.assign(new Error('boom'), { name: 'InternalError', $metadata: { httpStatusCode: 500 } });
        };
        await expect(a.sync()).rejects.toThrow(/boom/);
        // 終わった分（f1・f2）だけ基準が進み、f3 は前のまま
        expect(a.entry('f1.md').hash).toBe(sha('1 changed\n'));
        expect(a.entry('f2.md').hash).toBe(sha('2 changed\n'));
        expect(a.entry('f3.md').hash).toBe(oldF3.hash);
        expect(fs.existsSync(path.join(a.baseDir(), 'lock'))).toBe(false);   // 失敗しても lock は外れる

        // 次の同期で残り（f3）を続ける
        fake.beforeSend = null;
        const r = (await a.sync()).result;
        expect(r.uploaded).toBe(1);
        expect(fake.text(PREFIX + 'f3.md')).toBe('3 changed\n');
        expect(a.entry('f3.md').hash).toBe(sha('3 changed\n'));
    });

    test('S3M-AC-1 大文字小文字だけの名前の付け直しは、もう片方でも付け直す（手元のファイルを消さない）', async () => {
        const probe = mkTmp('case');
        fs.writeFileSync(path.join(probe, 'x'), '');
        test.skip(!fs.existsSync(path.join(probe, 'X')), 'case-sensitive なファイルシステム（大文字小文字だけが違う名前は別のファイル）');
        const { fake, a, b } = await bothSynced({ 'files/report.pdf': Buffer.from('PDF-1'), 'k.md': 'k\n' });
        // A: 大文字小文字だけ付け直す
        fs.renameSync(path.join(a.dir, 'files/report.pdf'), path.join(a.dir, 'files/Report.pdf'));
        const ra = (await a.sync()).result;
        const live = () => fake.keys().filter((k) => !k.includes('.fractal-trash/') && k.toLowerCase().includes('report'));
        expect(live()).toEqual([PREFIX + 'files/Report.pdf']);
        expect(ra.deleted).toBe(1);   // S3 の元の名前（同期のゴミ箱へ写してから）
        expect(fs.readdirSync(path.join(a.dir, 'files'))).toEqual(['Report.pdf']);
        expect(a.trashed).toEqual([]);
        // B: 付け直しを受け取る（手元で消さない）
        const rb = (await b.sync()).result;
        expect(fs.readdirSync(path.join(b.dir, 'files'))).toEqual(['Report.pdf']);
        expect(fs.readFileSync(path.join(b.dir, 'files/Report.pdf'), 'utf8')).toBe('PDF-1');
        expect(b.trashed).toEqual([]);
        expect(rb.deleted).toBe(0);
        // 次の同期は何もしない（行ったり来たりしない）
        for (const m of [a, b, a]) {
            const r = (await m.sync()).result;
            expect(r.uploaded + r.downloaded + r.deleted + r.unsafeSkipped.length + r.caseSkipped.length, m.name).toBe(0);
        }
        expect(live()).toEqual([PREFIX + 'files/Report.pdf']);
        expect(Object.keys(b.manifest().files).sort()).toEqual(['files/Report.pdf', 'k.md']);
    });

    test('S3M-AC-1 プロセスが落ちても journal の分だけ基準が進む', async () => {
        const { a } = await bothSynced({ 'x.md': 'x\n' });
        const s = SyncBaseSession.open(a.baseRoot, a.dir, 'test-bucket', PREFIX);
        s.record('y.md', { etag: '"e"', hash: sha('y\n'), size: 2, mtimeMs: 1 }, Buffer.from('y\n'));
        // close せずに落ちた（lock は死んだ pid のもの）
        fs.writeFileSync(path.join(a.baseDir(), 'lock'), JSON.stringify({ pid: 2147483646, at: Date.now() }));
        const again = SyncBaseSession.open(a.baseRoot, a.dir, 'test-bucket', PREFIX);
        expect(again.get('y.md')?.hash).toBe(sha('y\n'));
        expect(again.readCopy(again.get('y.md'))?.toString()).toBe('y\n');
        expect(again.get('x.md')?.hash).toBe(sha('x\n'));
        // 生きている同期の lock があれば開かない
        expect(() => SyncBaseSession.open(a.baseRoot, a.dir, 'test-bucket', PREFIX)).toThrow(/Another sync/);
        again.close();
    });
});

// ────────────────────────────────────────────────
// S3M-AC-2
// ────────────────────────────────────────────────

test.describe('S3M-AC-2 両方が変えたものを混ぜる・両方残す・件数', () => {
    test('S3M-AC-2 md: 別の所の変更は 3-way で混ざり、同じ所の衝突は両方の行を残す', async () => {
        const { fake, a, b } = await bothSynced({ 'doc.md': 'L1\nL2\nL3\nL4\n', 'clash.md': 'title\nsame line\nend\n' });
        b.write('doc.md', 'L1\nL2\nL3\nL4 from B\n');
        b.write('clash.md', 'title\nB wrote this\nend\n');
        await b.sync();
        a.write('doc.md', 'L1 from A\nL2\nL3\nL4\n');
        a.write('clash.md', 'title\nA wrote this\nend\n');
        const r = (await a.sync()).result;
        expect(a.read('doc.md')).toBe('L1 from A\nL2\nL3\nL4 from B\n');
        expect(a.read('clash.md')).toBe('title\nA wrote this\nB wrote this\nend\n');
        expect(fake.text(PREFIX + 'doc.md')).toBe(a.read('doc.md'));
        expect(fake.text(PREFIX + 'clash.md')).toBe(a.read('clash.md'));
        expect(r.merged).toBe(1);
        expect(r.keptBoth).toBe(1);
        expect(r.keptBothFiles).toEqual(['clash.md']);
        // B は受け取るだけで同じになる
        const rb = (await b.sync()).result;
        expect(rb.downloaded).toBe(2);
        expect(b.read('doc.md')).toBe(a.read('doc.md'));
        expect(b.read('clash.md')).toBe(a.read('clash.md'));
    });

    test('S3M-AC-2 .out と outline.note: ノード・項目ごとに混ざり、同じノードの本文の衝突は両方残す', async () => {
        const note = (items: Record<string, any>, rootIds: string[]) => JSON.stringify({ version: 1, rootIds, items }, null, 2);
        const baseNote = note({ m1: { id: 'm1', type: 'file', ext: 'md', title: 'First' } }, ['m1']);
        const { a, b } = await bothSynced({
            'main.out': outDoc([['n1', 'one'], ['n2', 'two'], ['n3', 'three']]),
            'outline.note': baseNote,
        });
        b.write('main.out', outDoc([['n1', 'one'], ['n2', 'two by B'], ['n3', 'three by B']]));
        b.write('outline.note', note({ m1: { id: 'm1', type: 'file', ext: 'md', title: 'First' }, m3: { id: 'm3', type: 'file', ext: 'md', title: 'B added' } }, ['m1', 'm3']));
        await b.sync();
        a.write('main.out', outDoc([['n1', 'one by A'], ['n2', 'two'], ['n3', 'three by A']]));
        a.write('outline.note', note({ m1: { id: 'm1', type: 'file', ext: 'md', title: 'First' }, m2: { id: 'm2', type: 'file', ext: 'md', title: 'A added' } }, ['m1', 'm2']));
        const r = (await a.sync()).result;

        const out = JSON.parse(a.read('main.out')!);
        expect(out.nodes.n1.text).toBe('one by A');
        expect(out.nodes.n2.text).toBe('two by B');
        expect(out.nodes.n3.text).toBe('three by A');
        const ext = Object.keys(out.nodes).filter((id) => id.startsWith('n3-ext'));
        expect(ext.length).toBe(1);
        expect(out.nodes[ext[0]].text).toBe('three by B');
        expect(out.rootIds).toEqual(['n1', 'n2', 'n3', ext[0]]);

        const st = JSON.parse(a.read('outline.note')!);
        expect(Object.keys(st.items).sort()).toEqual(['m1', 'm2', 'm3']);
        expect(st.rootIds.sort()).toEqual(['m1', 'm2', 'm3']);

        expect(r.keptBoth).toBe(1);        // main.out（同じノードの本文）
        expect(r.merged).toBe(1);          // outline.note
        await b.sync();
        expect(b.read('main.out')).toBe(a.read('main.out'));
        expect(b.read('outline.note')).toBe(a.read('outline.note'));
    });

    test('S3M-AC-2 canvas: item の id ごとに混ざり、同じ item の文字の衝突は写しの item に両方残す', async () => {
        const { a, b } = await bothSynced({ 'board.canvas': canvasDoc() });
        // B: i2 の文字を変え、i3 の文字を変え、新しい付箋 i4 を足す
        b.write('board.canvas', canvasDoc((c) => {
            CM.updateItem(c, 'i2', { text: 'two by B' });
            CM.updateItem(c, 'i3', { text: 'three by B' });
            CM.addItem(c, 'sticky', { id: 'i4', x: 600, y: 0, text: 'B new' });
        }));
        await b.sync();
        // A: i1 を動かし、i3 の文字を変え、線 e1 にラベル
        a.write('board.canvas', canvasDoc((c) => {
            CM.moveItems(c, ['i1'], 50, 70);
            CM.updateItem(c, 'i3', { text: 'three by A' });
            CM.updateEdge(c, 'e1', { label: 'A label' });
        }));
        const r = (await a.sync()).result;
        const parsed = CM.parseCanvas(a.read('board.canvas'));
        expect(parsed.ok).toBe(true);
        const c = parsed.canvas;
        const byId = (id: string) => c.items.find((i: any) => i.id === id);
        expect([byId('i1').x, byId('i1').y]).toEqual([50, 70]);
        expect(byId('i2').text).toBe('two by B');
        expect(byId('i3').text).toBe('three by A');
        expect(byId('i4').text).toBe('B new');
        const copies = c.items.filter((i: any) => String(i.id).startsWith('i3-ext'));
        expect(copies.length).toBe(1);
        expect(copies[0].text).toBe('three by B');
        expect(c.items.map((i: any) => i.id).indexOf(copies[0].id)).toBe(c.items.map((i: any) => i.id).indexOf('i3') + 1);
        expect(c.edges.find((e: any) => e.id === 'e1').label).toBe('A label');
        expect(r.keptBoth).toBe(1);
        expect(r.keptBothFiles).toEqual(['board.canvas']);
        await b.sync();
        expect(b.read('board.canvas')).toBe(a.read('board.canvas'));
    });

    test('S3M-AC-2 canvas: 片方が item を消し、もう片方がそれに線を足したら item を残す', async () => {
        const { a, b } = await bothSynced({ 'board.canvas': canvasDoc() });
        b.write('board.canvas', canvasDoc((c) => { CM.removeItems(c, ['i3']); }));
        await b.sync();
        a.write('board.canvas', canvasDoc((c) => { CM.addEdge(c, 'i2', 'i3', { id: 'e2' }); }));
        const r = (await a.sync()).result;
        const c = CM.parseCanvas(a.read('board.canvas')).canvas;
        expect(c.items.map((i: any) => i.id).sort()).toEqual(['i1', 'i2', 'i3']);
        expect(c.edges.map((e: any) => e.id).sort()).toEqual(['e1', 'e2']);
        expect(r.merged).toBe(1);
    });

    test('CLL-AC-1 canvas: 線に付く端（fromOn / toOn — spec 20261211-1333-canvas-line-to-line）も線の欄として id ごとに混ざり、混ぜた後もつながりの位置（点は相手の線から）', async () => {
        const withLines = (mutate?: (c: any) => void) => canvasDoc((c) => {
            CM.addEdge(c, null, null, { id: 'L', fromPoint: { x: 600, y: 0 }, toPoint: { x: 600, y: 400 }, toEnd: 'none' });
            CM.addEdge(c, null, null, { id: 'M', fromOn: { edge: 'L', t: 0.25 }, toPoint: { x: 900, y: 100 } });
            if (mutate) { mutate(c); }
        });
        const { a, b } = await bothSynced({ 'board.canvas': withLines() });
        // B: M の付いた端を L の別の所へ付け直す。A: M にラベル
        b.write('board.canvas', withLines((c) => { CM.setEdgeEnd(c, 'M', 'from', { on: { edge: 'L', t: 0.75 } }); }));
        await b.sync();
        a.write('board.canvas', withLines((c) => { CM.updateEdge(c, 'M', { label: 'A' }); }));
        const r = (await a.sync()).result;
        expect(r.merged).toBe(1);
        const m = CM.parseCanvas(a.read('board.canvas')).canvas.edges.find((e: any) => e.id === 'M');
        expect(m).toEqual({ id: 'M', fromPoint: { x: 600, y: 300 }, toPoint: { x: 900, y: 100 }, label: 'A', fromOn: { edge: 'L', t: 0.75 } });
        expect(JSON.parse(a.read('board.canvas')!).version).toBe(3);
        await b.sync();
        expect(b.read('board.canvas')).toBe(a.read('board.canvas'));
    });

    test('CLL-AC-1 canvas: 線の両端（8 欄）は 1 つのまとまりとして混ざり、線に付いた端の点（相手の線から求め直すだけの値）は変えたことに数えない — 手元で相手の線を動かし、S3 で付いた線の向きを反対にした・端を外した・線を消したとき、線が壊れず・外した所も消えず・消した線が戻らない（2026-12-11 レビュー）', async () => {
        const withLines = (mutate?: (c: any) => void) => canvasDoc((c) => {
            CM.addEdge(c, null, null, { id: 'L', fromPoint: { x: 100, y: 500 }, toPoint: { x: 100, y: 900 }, toEnd: 'none' });
            CM.addEdge(c, null, null, { id: 'M', fromOn: { edge: 'L', t: 0.25 }, toPoint: { x: 500, y: 600 } });
            if (mutate) { mutate(c); }
        });
        /** 1 回の操作（webview の change() と同じ — 線に付いた端を決め直す） */
        const op = (c: any, fn: () => void) => { const base = CM.captureLineEnds(c); fn(); CM.settleLineEnds(c, base); };
        const moveL = (c: any) => op(c, () => { CM.moveEdges(c, ['L'], 300, 0); });
        const edgeIn = (text: string | null, id: string) => CM.parseCanvas(text).canvas.edges.find((e: any) => e.id === id) || null;
        const run = async (theirs: (c: any) => void) => {
            const { a, b } = await bothSynced({ 'board.canvas': withLines() });
            b.write('board.canvas', withLines((c) => { op(c, () => theirs(c)); }));   // S3 の側
            await b.sync();
            a.write('board.canvas', withLines(moveL));                               // 手元: 相手の線 L を右へ 300
            const r = (await a.sync()).result;
            expect(r.merged).toBe(1);
            expect(r.keptBoth).toBe(0);
            await b.sync();
            expect(b.read('board.canvas')).toBe(a.read('board.canvas'));
            return a.read('board.canvas');
        };
        // S3 で M の向きを反対にした: 反対にした M（始点 = 点の端 (500, 600)、終点 = 動いた L の上）— L の元の位置へ向かう線にならない
        let text = await run((c) => { CM.reverseEdges(c, ['M']); });
        expect(edgeIn(text, 'M')).toEqual({ id: 'M', fromPoint: { x: 500, y: 600 }, toPoint: { x: 400, y: 600 }, toOn: { edge: 'L', t: 0.25 } });
        expect(edgeIn(text, 'L')).toMatchObject({ fromPoint: { x: 400, y: 500 }, toPoint: { x: 400, y: 900 } });
        // S3 で M の付いた端を何も無い所 (50, 1200) へ外した: 外した所のまま（手元の求め直した点で上書きしない）
        text = await run((c) => { CM.setEdgeEnd(c, 'M', 'from', { point: { x: 50, y: 1200 } }); });
        expect(edgeIn(text, 'M')).toEqual({ id: 'M', fromPoint: { x: 50, y: 1200 }, toPoint: { x: 500, y: 600 } });
        // S3 で M を消した: 手元は M の点を求め直しただけ（変えていない）— 消したまま
        text = await run((c) => { CM.removeEdges(c, ['M']); });
        expect(edgeIn(text, 'M')).toBeNull();
        expect(edgeIn(text, 'L')).toMatchObject({ fromPoint: { x: 400, y: 500 } });
    });

    test('CBP-AC-3 canvas: 線の曲がり点（points — spec 20261211-1925-canvas-line-bend-points D5）は変えた側の点を、その側の両端と一緒に混ぜる — 片方が向きを反対にし、もう片方が曲がり点・両端の図形を動かしても、反対にした線に動かした点が付く（ジグザグにならない — どちら向きの組み合わせでも）。両端の動きに付いていっただけの点・決め直しただけの割合 t は変えたことに数えない — 片方が消した線を、もう片方が両端の図形を動かした・相手の線を伸ばしただけで戻さない（2026-12-11 レビュー）', async () => {
        const items = [
            { id: 'a', type: 'shape', x: 0, y: 0, w: 160, h: 100, text: 'a', color: 'blue', shape: 'rect' },
            { id: 'b', type: 'shape', x: 600, y: 0, w: 160, h: 100, text: 'b', color: 'blue', shape: 'rect' },
        ];
        const doc = (edges: any[], mutate?: (c: any) => void) => {
            const c = CM.fromObject({ version: 3, id: 'cvb', title: 'B', items, edges }).canvas;
            if (mutate) { const base = CM.captureLineEnds(c); mutate(c); CM.settleLineEnds(c, base); }   // 1 回の操作（webview の change と同じ）
            return CM.serializeCanvas(c);
        };
        const L = { id: 'L', from: 'a', to: 'b', route: 'elbow', manual: true, points: [{ x: 300, y: 50 }, { x: 300, y: 250 }, { x: 500, y: 250 }, { x: 500, y: 50 }] };
        const reverse = (c: any) => { CM.reverseEdges(c, ['L']); };
        const moveSeg = (c: any) => { CM.setEdgePoints(c, 'L', [{ x: 300, y: 50 }, { x: 300, y: 320 }, { x: 500, y: 320 }, { x: 500, y: 50 }]); };
        const moveBoth = (c: any) => { CM.moveItems(c, ['a', 'b'], 0, 200); };
        const run = async (edges: any[], ours: (c: any) => void, theirs: (c: any) => void) => {
            const { a, b } = await bothSynced({ 'bend.canvas': doc(edges) });
            b.write('bend.canvas', doc(edges, theirs));
            await b.sync();
            a.write('bend.canvas', doc(edges, ours));
            const r = (await a.sync()).result;
            await b.sync();
            expect(b.read('bend.canvas')).toBe(a.read('bend.canvas'));
            return { r, c: CM.parseCanvas(a.read('bend.canvas')).canvas };
        };
        const lineOf = (c: any) => c.edges.find((e: any) => e.id === 'L') || null;
        const pathOf = (c: any) => CM.edgeGeometries(c, { visibleOnly: true }).L.pts;
        // 反対にする × 曲がり点を動かす（どちら向きでも）: b → a の線に、動かした段（y = 320）
        for (const [ours, theirs] of [[moveSeg, reverse], [reverse, moveSeg]]) {
            const { r, c } = await run([L], ours, theirs);
            expect(r.merged).toBe(1);
            expect(lineOf(c)).toMatchObject({ from: 'b', to: 'a', points: [{ x: 500, y: 50 }, { x: 500, y: 320 }, { x: 300, y: 320 }, { x: 300, y: 50 }] });
            // b の左の辺から動かした段を通って a の右の辺へ（自分と交わらない直角の線）
            expect(pathOf(c)).toEqual([{ x: 600, y: 50 }, { x: 500, y: 50 }, { x: 500, y: 320 }, { x: 300, y: 320 }, { x: 300, y: 50 }, { x: 160, y: 50 }]);
        }
        // 反対にする × 両端の図形を動かす（どちら向きでも）: 図形は下へ 200、点もその分（反対の並び）
        for (const [ours, theirs] of [[moveBoth, reverse], [reverse, moveBoth]]) {
            const { c } = await run([L], ours, theirs);
            expect(lineOf(c)).toMatchObject({ from: 'b', to: 'a', points: [{ x: 500, y: 250 }, { x: 500, y: 450 }, { x: 300, y: 450 }, { x: 300, y: 250 }] });
            expect(c.items.map((i: any) => i.y)).toEqual([200, 200]);
        }
        // 片方が消し、もう片方が両端の図形を動かしただけ（点は付いていっただけ）: 消したまま。自動の線の覚えた点も同じ
        for (const edge of [L, { id: 'L', from: 'a', to: 'b', route: 'elbow', points: [{ x: 380, y: 50 }] }]) {
            const { c } = await run([edge], moveBoth, (x: any) => { CM.removeEdges(x, ['L']); });
            expect(lineOf(c)).toBeNull();
        }
        // 片方が線 M を消し、もう片方が M の付いた相手の線 N の終点を伸ばしただけ（M の割合 t を決め直しただけ）: 消したまま
        const chain = [
            { id: 'N', fromPoint: { x: 1000, y: 0 }, toPoint: { x: 1000, y: 400 }, toEnd: 'none' },
            { id: 'M', fromPoint: { x: 1000, y: 200 }, fromOn: { edge: 'N', t: 0.5 }, toPoint: { x: 1300, y: 200 } },
        ];
        const extend = (x: any) => { CM.setEdgeEnd(x, 'N', 'to', { point: { x: 1000, y: 800 } }); };
        const { c: cc } = await run(chain, extend, (x: any) => { CM.removeEdges(x, ['M']); });
        expect(cc.edges.map((e: any) => e.id)).toEqual(['N']);
        expect(cc.edges[0].toPoint).toEqual({ x: 1000, y: 800 });
    });

    test('S3M-AC-2 画像: 両方が変えたら S3 の版を元の名前に、手元の版を「(conflict 日時)」の写しにして両方に置く', async () => {
        const { fake, a, b } = await bothSynced({ 'images/pic.png': Buffer.from([0x89, 0x50, 0x4e, 0x47, 1]) });
        b.write('images/pic.png', Buffer.from([0x89, 0x50, 0x4e, 0x47, 2, 2]));
        await b.sync();
        a.write('images/pic.png', Buffer.from([0x89, 0x50, 0x4e, 0x47, 3, 3, 3]));
        const r = (await a.sync()).result;
        const copy = 'images/pic (conflict 2026-12-09 1530).png';
        expect(fs.readFileSync(path.join(a.dir, 'images/pic.png'))).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47, 2, 2]));
        expect(fs.readFileSync(path.join(a.dir, copy))).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47, 3, 3, 3]));
        expect(fake.objects.get(PREFIX + copy)!.body).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47, 3, 3, 3]));
        expect(r.keptBoth).toBe(1);
        expect(r.keptBothFiles).toEqual(['images/pic.png']);
        await b.sync();
        expect(fs.readFileSync(path.join(b.dir, copy))).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47, 3, 3, 3]));
        expect(b.files()).toEqual(a.files());
    });

    test('S3M-AC-2 結果と知らせに、混ぜた・両方残した・消した件数が出る', async () => {
        const { a, b } = await bothSynced({ 'm.md': 'a\nb\nc\n', 'k.md': 'x\n', 'd.md': 'del\n' });
        b.write('m.md', 'a\nb\nc by B\n');
        b.write('k.md', 'B\n');
        b.remove('d.md');
        await b.sync();
        a.write('m.md', 'a by A\nb\nc\n');
        a.write('k.md', 'A\n');
        const { result, progress } = await a.sync();
        expect([result.merged, result.keptBoth, result.deleted]).toEqual([1, 1, 1]);
        expect(a.exists('d.md')).toBe(false);
        expect(a.trashed).toEqual(['d.md']);
        // 進捗に混ぜる・消すの 1 ファイルずつが出る
        expect(progress.filter((p) => p.action === 'merge').map((p) => p.currentFile).sort()).toEqual(['k.md', 'm.md']);
        expect(progress.filter((p) => p.action === 'delete').map((p) => p.currentFile)).toEqual(['d.md']);
        expect(progress[progress.length - 1].phase).toBe('complete');
        // 知らせの文（日本語）
        initLocale('ja', 'ja');
        try {
            const text = s3SyncSummaryText(result, t);
            expect(text).toContain('混ぜた 1 件・両方残した 1 件・消した 1 件');
            expect(text).toContain('k.md');
        } finally {
            initLocale('en', 'en');
        }
        expect(s3SyncSummaryText(result, t)).toContain('merged 1, kept both 1, deleted 1');
    });
});

// ────────────────────────────────────────────────
// S3M-AC-3
// ────────────────────────────────────────────────

test.describe('S3M-AC-3 条件付き書き込み・取り直して混ぜ直す・削除', () => {
    test('S3M-AC-3 アップロードは If-Match = 基準の ETag、新しいファイルは If-None-Match: *', async () => {
        const { fake, a } = await bothSynced({ 'p.md': 'p\n', 'img.png': Buffer.from([7]) });
        const etagP = a.entry('p.md').etag;
        const etagI = a.entry('img.png').etag;
        a.write('p.md', 'p2\n');
        a.write('img.png', Buffer.from([8, 8]));
        a.write('new.md', 'n\n');
        const mark = fake.calls.length;
        await a.sync();
        const puts = fake.calls.slice(mark).filter((c) => c.name === 'PutObjectCommand');
        const byKey = (k: string) => puts.find((c) => c.input.Key === PREFIX + k)!.input;
        expect(byKey('p.md').IfMatch).toBe(etagP);
        expect(byKey('img.png').IfMatch).toBe(etagI);
        expect(byKey('new.md').IfNoneMatch).toBe('*');
        expect(byKey('new.md').IfMatch).toBeUndefined();
    });

    test('S3M-AC-3 断られたら（412）取り直して混ぜ直す', async () => {
        const { fake, a } = await bothSynced({ 'r.md': 'L1\nL2\nL3\n' });
        a.write('r.md', 'L1 A\nL2\nL3\n');
        let raced = false;
        fake.beforeSend = (name, input, f) => {
            // A が送る直前に、別のマシンが同じファイルの別の行を変えて送った
            if (name === 'PutObjectCommand' && input.Key === PREFIX + 'r.md' && !raced) {
                raced = true;
                f.putText(PREFIX + 'r.md', 'L1\nL2\nL3 other\n');
            }
        };
        const r = (await a.sync()).result;
        const puts = fake.callsOf('PutObjectCommand').filter((c) => c.input.Key === PREFIX + 'r.md');
        expect(puts.length).toBeGreaterThanOrEqual(2);   // 1 回目は 412
        expect(a.read('r.md')).toBe('L1 A\nL2\nL3 other\n');
        expect(fake.text(PREFIX + 'r.md')).toBe('L1 A\nL2\nL3 other\n');
        expect(r.merged).toBe(1);
        expect(a.entry('r.md').etag).toBe(fake.objects.get(PREFIX + 'r.md')!.etag);
    });

    test('S3M-AC-3 断られ続けたら 3 回まで取り直して、知らせて止める', async () => {
        const { fake, a } = await bothSynced({ 'hot.md': 'h\n' });
        a.write('hot.md', 'h by A\n');
        let n = 0;
        fake.beforeSend = (name, input, f) => {
            if (name === 'PutObjectCommand' && input.Key === PREFIX + 'hot.md') f.putText(PREFIX + 'hot.md', `other ${++n}\n`);
        };
        const mark = fake.calls.length;
        const err = await a.sync().then(() => null, (e) => e);
        expect(err).toBeInstanceOf(SyncRetryExhaustedError);
        expect((err as SyncRetryExhaustedError).relPath).toBe('hot.md');
        // 1 回目 + 取り直して混ぜ直す 3 回 = 4 回送って、全部断られた
        expect(fake.calls.slice(mark).filter((c) => c.name === 'PutObjectCommand' && c.input.Key === PREFIX + 'hot.md').length).toBe(MAX_CONDITIONAL_RETRIES + 1);
        expect(MAX_CONDITIONAL_RETRIES).toBe(3);
        // 手元は送れなかった版のまま（混ぜた途中の中身で上書きしない）・基準も進めない
        expect(a.read('hot.md')).toBe('h by A\n');
        expect(a.entry('hot.md').hash).toBe(sha('h\n'));
        // 知らせの文（画面に出す — runS3Operation が使う）
        initLocale('ja', 'ja');
        try {
            const text = s3SyncErrorText(err, t);
            expect(text).toContain('hot.md');
            expect(text).toContain('同期を止めました');
        } finally {
            initLocale('en', 'en');
        }
    });

    test('S3M-AC-3 削除: バージョニングが有効なら S3 で消す（前の版が残る）、手元は OS のゴミ箱へ', async () => {
        const { fake, a, b } = await bothSynced({ 'd.md': 'gone soon\n', 'stay.md': 's\n' });
        fake.versioning = 'Enabled';
        const etag = a.entry('d.md').etag;
        a.remove('d.md');
        const r = (await a.sync()).result;
        expect(r.deleted).toBe(1);
        const del = fake.callsOf('DeleteObjectCommand');
        expect(del.map((c) => [c.input.Key, c.input.IfMatch])).toEqual([[PREFIX + 'd.md', etag]]);
        expect(fake.callsOf('CopyObjectCommand')).toEqual([]);
        expect(fake.objects.has(PREFIX + 'd.md')).toBe(false);
        expect(fake.versions.some((v) => v.key === PREFIX + 'd.md' && v.body?.toString() === 'gone soon\n')).toBe(true);
        // B: S3 で消えた → 手元はゴミ箱へ
        const rb = (await b.sync()).result;
        expect(rb.deleted).toBe(1);
        expect(b.exists('d.md')).toBe(false);
        expect(b.trashed).toEqual(['d.md']);
        expect(fs.readdirSync(b.trashDir)).toEqual(['0-d.md']);
        expect(b.entry('d.md')).toBeUndefined();
    });

    test('S3M-AC-3 削除: バージョニングが無効なら .fractal-trash/<日付>/ へ写してから消す（同期はゴミ箱を持ってこない）', async () => {
        for (const versioning of [undefined, 'Suspended'] as const) {
            const { fake, a, b } = await bothSynced({ 'sub/e.md': 'erase me\n' });
            fake.versioning = versioning;
            a.remove('sub/e.md');
            const r = (await a.sync()).result;
            expect(r.deleted).toBe(1);
            const trashKey = PREFIX + '.fractal-trash/2026-12-09/sub/e.md';
            expect(fake.text(trashKey)).toBe('erase me\n');
            expect(fake.objects.has(PREFIX + 'sub/e.md')).toBe(false);
            const names = fake.calls.filter((c) => c.name === 'CopyObjectCommand' || c.name === 'DeleteObjectCommand').map((c) => c.name);
            expect(names).toEqual(['CopyObjectCommand', 'DeleteObjectCommand']);
            expect(r.trashedKeys).toEqual([trashKey]);
            // B は消すだけ（ゴミ箱を手元へ持ってこない）
            await b.sync();
            expect(b.exists('sub/e.md')).toBe(false);
            expect(b.files().some((f) => f.includes('.fractal-trash'))).toBe(false);
            // 同じ日にもう一度同じ名前を消したら別の名前で残す
            b.write('sub/e.md', 'second\n');
            await b.sync();
            await a.sync();
            a.remove('sub/e.md');
            await a.sync();
            expect(fake.text(PREFIX + '.fractal-trash/2026-12-09/sub/e~1.md')).toBe('second\n');
            expect(fake.text(trashKey)).toBe('erase me\n');
        }
    });

    test('S3M-AC-3 削除: 権限が無ければ消さずに知らせる（次の同期でもう一度）', async () => {
        const { fake, a } = await bothSynced({ 'locked.md': 'l\n' });
        fake.deny.add('GetBucketVersioningCommand');   // バージョニングが分からない → ゴミ箱へ写す
        fake.deny.add('CopyObjectCommand');            // 写す権限が無い
        a.remove('locked.md');
        const r = (await a.sync()).result;
        expect(r.deleted).toBe(0);
        expect(r.deleteFailed).toBe(1);
        expect(r.deleteFailedFiles).toEqual(['locked.md']);
        expect(fake.text(PREFIX + 'locked.md')).toBe('l\n');      // S3 で消していない
        expect(fake.callsOf('DeleteObjectCommand')).toEqual([]);
        expect(a.entry('locked.md')).toBeDefined();               // 基準は進めない
        initLocale('ja', 'ja');
        try {
            expect(s3SyncSummaryText(r, t)).toContain('locked.md');
        } finally {
            initLocale('en', 'en');
        }
        // 権限が戻れば次の同期で消える
        fake.deny.clear();
        expect((await a.sync()).result.deleted).toBe(1);
        expect(fake.objects.has(PREFIX + 'locked.md')).toBe(false);
    });

    // spec 20261211-1506-s3-auto-sync D5 / ADR-0019: 件数（10 件以上かつ 30% 以上・3 件以上かつ半分以上）では確かめない — 基準のファイルが片側で
    // 全部消えた・outline.note が消えたときだけ（件数で確かめないことは test/unit/s3-auto-sync.spec.ts の S3A-AC-2）
    test('S3M-AC-3 S3A-AC-2 基準のファイルが片側で全部消えていたら、消す前に確かめる（戻す・そのまま・消す）', async () => {
        const files: Record<string, string> = {};
        for (let i = 0; i < 12; i++) files[`n${i}.md`] = `note ${i}\n`;
        const { fake, a, b } = await bothSynced(files);
        // どこかで S3 の prefix が空にされた（全部消えた）
        for (const k of fake.keys()) fake.objects.delete(k);
        const asked: Array<{ goneLocally: number; goneOnS3: number }> = [];
        // 「戻す」: 手元の 12 件を S3 へ写し戻す（手元では消さない）
        const r1 = (await a.sync({ confirmDeletes: async (info) => { asked.push(info); return 'restore'; } })).result;
        expect(asked).toEqual([{ goneLocally: 0, goneOnS3: 12 }]);
        expect(r1.deleted).toBe(0);
        expect(r1.uploaded).toBe(12);
        expect(a.trashed).toEqual([]);
        expect(fake.keys().length).toBe(12);
        // 「そのまま」: 何もしない（基準も進めない — 次の同期でまた確かめる）
        for (const k of fake.keys()) fake.objects.delete(k);
        const r2 = (await b.sync({ confirmDeletes: async () => 'skip' })).result;
        expect(r2.deleted + r2.uploaded).toBe(0);
        expect(b.files().length).toBe(12);
        expect(Object.keys(b.manifest().files).length).toBe(12);
        // 「消す」: 手元でもゴミ箱へ
        const r3 = (await b.sync({ confirmDeletes: async () => 'delete' })).result;
        expect(r3.deleted).toBe(12);
        expect(b.trashed.length).toBe(12);
        // 全部でなければ確かめない
        const s = await bothSynced({ 'x.md': 'x\n', 'y.md': 'y\n' });
        s.b.remove('x.md');
        let askedSmall = false;
        await s.b.sync({ confirmDeletes: async () => { askedSmall = true; return 'skip'; } });
        expect(askedSmall).toBe(false);
        expect(s.fake.objects.has(PREFIX + 'x.md')).toBe(false);
    });

    test('S3M-AC-3 片方が消し、もう片方が変えたものは残す（消す直前に変わっても）', async () => {
        const { fake, a, b } = await bothSynced({ 'x.md': 'x\n', 'y.md': 'y\n' });
        // x.md: B が変えて送ったあと、A が手元で消していた → A は S3 の版を取り戻す
        b.write('x.md', 'x by B\n');
        await b.sync();
        a.remove('x.md');
        // y.md: A が手元で消した。A が S3 で消す直前に B が書き換えた
        a.remove('y.md');
        fake.beforeSend = (name, input, f) => {
            if ((name === 'CopyObjectCommand' || name === 'DeleteObjectCommand') && String(input.Key).endsWith('y.md') && f.text(PREFIX + 'y.md') === 'y\n') {
                f.putText(PREFIX + 'y.md', 'y by B\n');
            }
        };
        const r = (await a.sync()).result;
        expect(a.read('x.md')).toBe('x by B\n');
        expect(a.read('y.md')).toBe('y by B\n');
        expect(fake.text(PREFIX + 'y.md')).toBe('y by B\n');
        expect(r.deleted).toBe(0);
    });
});

// ────────────────────────────────────────────────
// S3M-AC-4
// ────────────────────────────────────────────────

test.describe('S3M-AC-4 基準の置き場・自動の掃除・同期の基準を掃除', () => {
    test('S3M-AC-4 基準は ~/.fractal/sync-base/<note と S3 の場所ごと>/ にあり、md などは中身の写し・画像はハッシュだけ', async () => {
        const fake = new FakeS3();
        const a = new Machine('a', fake);
        a.write('p.md', 'page\n');
        a.write('img.png', Buffer.from([1, 2, 3, 4]));
        const home = mkTmp('home');
        const prevHome = process.env.HOME;
        const prevProfile = process.env.USERPROFILE;
        process.env.HOME = home;
        process.env.USERPROFILE = home;
        try {
            expect(defaultSyncBaseRoot()).toBe(path.join(home, '.fractal', 'sync-base'));
            await s3Sync(a.config(), () => undefined, { s3: fake.client, now: NOW });   // baseRoot を渡さない = 既定の置き場
        } finally {
            if (prevHome === undefined) delete process.env.HOME; else process.env.HOME = prevHome;
            if (prevProfile === undefined) delete process.env.USERPROFILE; else process.env.USERPROFILE = prevProfile;
        }
        const dir = noteBaseDir(path.join(home, '.fractal', 'sync-base'), a.dir, 'test-bucket', PREFIX);
        expect(path.dirname(dir)).toBe(path.join(home, '.fractal', 'sync-base'));
        const m = JSON.parse(fs.readFileSync(path.join(dir, 'base.json'), 'utf8'));
        expect(m.note).toBe(path.resolve(a.dir));
        expect([m.bucket, m.prefix]).toEqual(['test-bucket', PREFIX]);
        expect(m.files['p.md']).toMatchObject({ hash: sha('page\n'), copy: true });
        expect(m.files['img.png'].copy).toBeUndefined();
        expect(fs.readdirSync(path.join(dir, 'objects'))).toEqual([sha('page\n')]);
        // note の中身の写しを持つので自分だけが読める（Windows はホームのフォルダの権限のまま）
        if (process.platform !== 'win32') {
            expect(fs.statSync(dir).mode & 0o777).toBe(0o700);
            expect(fs.statSync(path.join(dir, 'base.json')).mode & 0o777).toBe(0o600);
            expect(fs.statSync(path.join(dir, 'objects', sha('page\n'))).mode & 0o777).toBe(0o600);
        }
        // note のフォルダの中には何も足さない
        expect(a.files()).toEqual(['img.png', 'p.md']);
    });

    test('S3M-AC-4 両方から消えたファイルの基準（と写し）は消える', async () => {
        const { a, b } = await bothSynced({ 'gone.md': 'g\n', 'keep.md': 'k\n' });
        const copy = path.join(a.baseDir(), 'objects', sha('g\n'));
        expect(fs.existsSync(copy)).toBe(true);
        b.remove('gone.md');
        await b.sync();
        await a.sync();   // S3 で消えた → A のゴミ箱へ → 基準から外す
        expect(a.entry('gone.md')).toBeUndefined();
        expect(b.entry('gone.md')).toBeUndefined();
        expect(fs.existsSync(copy)).toBe(false);
        expect(a.entry('keep.md')).toBeDefined();
    });

    test('S3M-AC-4 登録から外した note・S3 の設定を外した note の基準は自動で消える（フォルダが見つからない note は残す）', async () => {
        const fake = new FakeS3();
        const root = path.join(mkTmp('shared-home'), 'sync-base');
        const notes = ['kept', 'unregistered', 'unset', 'missing'].map((n) => {
            const m = new Machine(n, fake);
            fs.writeFileSync(path.join(m.dir, 'outline.note'), JSON.stringify({ version: 1, rootIds: [], items: {}, s3BucketPath: n === 'unset' ? '' : 'test-bucket/' + n }));
            return m;
        });
        for (const m of notes) {
            await s3Sync({ ...m.config(), bucketPath: 'test-bucket/' + m.name }, () => undefined, { ...m.deps(), baseRoot: root });
        }
        expect(listSyncBases(root).length).toBe(4);
        fs.rmSync(notes[3].dir, { recursive: true, force: true });
        const nameOf = new Map(notes.map((m) => [path.resolve(m.dir), m.name]));
        const removed = pruneSyncBases(root, { registeredNotes: [notes[0].dir, notes[2].dir, notes[3].dir], registryComplete: true });
        expect(removed.map((r) => [nameOf.get(r.note!), r.reason]).sort()).toEqual([
            ['unregistered', 'unregistered'], ['unset', 's3-unset'],
        ].sort());
        expect(removed.every((r) => r.sizeBytes > 0)).toBe(true);
        // フォルダが見つからない note（外付けのディスク・NAS を外しているだけかもしれない）は自動では消さない — コマンドで見て消す
        const left = listSyncBases(root);
        expect(left.map((b) => b.note).sort()).toEqual([path.resolve(notes[0].dir), path.resolve(notes[3].dir)].sort());
        expect(left.find((b) => b.note === path.resolve(notes[3].dir))!.noteExists).toBe(false);
        // 登録の一覧が読めていない（空）ときは「登録から外した」で消さない
        expect(pruneSyncBases(root, { registeredNotes: [], registryComplete: true })).toEqual([]);
    });

    test('S3M-AC-4 「同期の基準を掃除」は大きさを見せて、選んだ基準だけを消す', async () => {
        const fake = new FakeS3();
        const root = path.join(mkTmp('cmd-home'), 'sync-base');
        const m1 = new Machine('one', fake);
        const m2 = new Machine('two', fake);
        m1.write('big.md', 'x'.repeat(5000));
        m2.write('small.md', 'y');
        for (const m of [m1, m2]) {
            fs.writeFileSync(path.join(m.dir, 'outline.note'), JSON.stringify({ version: 1, rootIds: [], items: {}, noteTitle: m.name, s3BucketPath: 'test-bucket/' + m.name }));
            await s3Sync({ ...m.config(), bucketPath: 'test-bucket/' + m.name }, () => undefined, { ...m.deps(), baseRoot: root });
        }
        const shown: any[] = [];
        const confirms: string[] = [];
        const infos: string[] = [];
        initLocale('ja', 'ja');
        try {
            await runSyncBaseCleanup({
                root,
                registeredNotes: [m1.dir, m2.dir],
                t,
                showQuickPick: async (items: any[]) => { shown.push(...items); return items.filter((i) => i.base.note === path.resolve(m1.dir)); },
                confirm: async (message: string) => { confirms.push(message); return true; },
                showInformationMessage: (msg: string) => { infos.push(msg); },
            });
        } finally {
            initLocale('en', 'en');
        }
        // 一覧: note ごとに大きさ（KB / B）が出る
        expect(shown.length).toBe(2);
        const one = shown.find((i) => i.base.note === path.resolve(m1.dir));
        expect(one.description + one.detail).toMatch(/KB/);
        expect(one.label).toContain('one');
        expect(confirms.length).toBe(1);
        expect(confirms[0]).toMatch(/1 件/);
        expect(infos.join('\n')).toMatch(/1 件/);
        // 選んだ m1 の基準だけ消えた
        expect(fs.existsSync(noteBaseDir(root, m1.dir, 'test-bucket', 'one/'))).toBe(false);
        expect(fs.existsSync(noteBaseDir(root, m2.dir, 'test-bucket', 'two/'))).toBe(true);
        // 消した note の次の同期は newer-wins（消さない）
        const r = (await m1.sync({ baseRoot: root })).result;
        expect(r.usedBase).toBe(false);
    });
});

// ────────────────────────────────────────────────
// 今までの操作（Remote Delete & Upload / Local Delete & Download）
// ────────────────────────────────────────────────

test.describe('S3M-TRASH S3 の同期のゴミ箱を空にする', () => {
    test('S3M-TRASH 数と大きさを見せて確かめてから、その note のゴミ箱だけを空にする', async () => {
        const { fake, a } = await bothSynced({ 'x.md': 'xx\n', 'y.md': 'yyy\n', 'keep.md': 'k\n' });
        fake.putText('other/.fractal-trash/2026-12-01/z.md', 'trash of another note');
        a.remove('x.md');
        a.remove('y.md');
        await a.sync();
        const trashKeys = () => fake.keys().filter((k) => k.startsWith(PREFIX + '.fractal-trash/'));
        expect(trashKeys().length).toBe(2);
        const confirms: string[] = [];
        const infos: string[] = [];
        const deps = (answer: boolean) => ({
            notePath: a.dir, config: a.config(), s3: fake.client, t,
            confirm: async (m: string) => { confirms.push(m); return answer; },
            showInformationMessage: (m: string) => { infos.push(m); },
        });
        initLocale('ja', 'ja');
        try {
            expect(await runEmptySyncTrash(deps(false))).toBe(0);    // 断ったら消さない
            expect(trashKeys().length).toBe(2);
            expect(await runEmptySyncTrash(deps(true))).toBe(2);
            expect(confirms[0]).toContain('2 件');
            expect(confirms[0]).toContain('s3://test-bucket/notes/.fractal-trash/');
            expect(confirms[0]).toMatch(/\d+ B/);
            expect(infos[infos.length - 1]).toContain('2 件');
            // もう空 → 知らせるだけ（確かめない）
            await runEmptySyncTrash(deps(true));
            expect(confirms.length).toBe(2);
            expect(infos[infos.length - 1]).toContain('空');
            // note を開いていない・S3 の設定が無い
            await runEmptySyncTrash({ ...deps(true), notePath: null });
            await runEmptySyncTrash({ ...deps(true), config: null });
            expect(confirms.length).toBe(2);
        } finally {
            initLocale('en', 'en');
        }
        // その note のゴミ箱だけ（note のファイル・ほかの note のゴミ箱は残る）
        expect(fake.keys()).toEqual(['notes/keep.md', 'other/.fractal-trash/2026-12-01/z.md']);
    });
});

test.describe('S3M-EXCL 同期しないもの', () => {
    test('S3M-EXCL .DS_Store・同期のゴミ箱・同期の一時ファイルは写さず、note の外を指す key は触らない', async () => {
        const fake = new FakeS3();
        const a = new Machine('a', fake);
        a.write('.DS_Store', 'finder');
        a.write('sub/Thumbs.db', 'win');
        a.write('sub/.fractal-sync-0123abcd.tmp', 'leftover');
        a.write('.fractal-trash/2026-12-01/x.md', 'local trash?');
        a.write('real.md', 'real\n');
        fake.putText(PREFIX + 'images/', '');                       // フォルダの印
        fake.putText(PREFIX + '.DS_Store', 'other finder');
        fake.putText(PREFIX + '../outside.md', 'evil\n');
        fake.putText(PREFIX + 'ok.md', 'ok\n');
        const r = (await a.sync()).result;
        expect(fake.keys().filter((k) => !k.includes('..'))).toEqual([PREFIX + '.DS_Store', PREFIX + 'images/', PREFIX + 'ok.md', PREFIX + 'real.md']);
        expect(a.read('.DS_Store')).toBe('finder');
        expect(a.read('ok.md')).toBe('ok\n');
        expect(r.unsafeSkipped).toEqual(['../outside.md']);
        expect(fs.existsSync(path.join(path.dirname(a.dir), 'outside.md'))).toBe(false);
        expect(Object.keys(a.manifest().files).sort()).toEqual(['ok.md', 'real.md']);
    });
});

test.describe('S3M-OPS 全消しの操作', () => {
    test('S3M-OPS Remote Delete & Upload は S3 を手元と同じにし（ゴミ箱は残す）、基準を作り直す', async () => {
        const { fake, a } = await bothSynced({ 'a.md': 'a\n', 'img.png': Buffer.from([1]) });
        fake.putText(PREFIX + 'stray.md', 'only on s3\n');
        fake.putText(PREFIX + '.fractal-trash/2026-12-01/old.md', 'trashed\n');
        a.write('b.md', 'b\n');
        await s3RemoteDeleteAndUpload(a.config(), () => undefined, a.deps());
        expect(fake.keys()).toEqual([PREFIX + '.fractal-trash/2026-12-01/old.md', PREFIX + 'a.md', PREFIX + 'b.md', PREFIX + 'img.png']);
        expect(Object.keys(a.manifest().files).sort()).toEqual(['a.md', 'b.md', 'img.png']);
        expect(a.manifest().established).toBe(true);
        const r = (await a.sync()).result;
        expect(r.uploaded + r.downloaded + r.deleted).toBe(0);
    });

    test('S3M-OPS Local Delete & Download は手元を S3 と同じにし（ゴミ箱と note の外を指す key は持ってこない）、基準を作り直す', async () => {
        const { fake, b } = await bothSynced({ 'a.md': 'a\n' });
        b.write('local-junk.md', 'j\n');
        fake.putText(PREFIX + 'new/n.md', 'n\n');
        fake.putText(PREFIX + '.fractal-trash/2026-12-01/old.md', 'trashed\n');
        fake.putText(PREFIX + '../escape.md', 'evil\n');
        await s3LocalDeleteAndDownload(b.config(), () => undefined, b.deps());
        expect(b.files()).toEqual(['a.md', 'new/n.md']);
        expect(fs.existsSync(path.join(path.dirname(b.dir), 'escape.md'))).toBe(false);
        expect(Object.keys(b.manifest().files).sort()).toEqual(['a.md', 'new/n.md']);
        const r = (await b.sync()).result;
        expect(r.uploaded + r.downloaded + r.deleted).toBe(0);
        expect(r.unsafeSkipped).toEqual(['../escape.md']);
    });
});

// ────────────────────────────────────────────────
// レビューで見つかった壊れ方（2026-12-09）。どれも、直す前のコードでは落ちることを確かめた
// ────────────────────────────────────────────────

/** 大文字小文字だけが違う名前を同じファイルとして扱うファイルシステムか（macOS・Windows の既定） */
function caseInsensitiveTmp(): boolean {
    const probe = mkTmp('case');
    fs.writeFileSync(path.join(probe, 'x'), '');
    return fs.existsSync(path.join(probe, 'X'));
}

/** フォルダの権限で読む・消すことを止められる（Windows と root では止められない） */
function canDenyByMode(): boolean {
    return process.platform !== 'win32' && !(typeof process.getuid === 'function' && process.getuid() === 0);
}

test.describe('S3M-AC-1 途中で落ちた全消し・名前の別名・lock（レビュー）', () => {
    test('S3M-AC-1 Remote Delete & Upload が S3 を消している途中で落ちても、次の同期は手元を消さない', async () => {
        const files: Record<string, string> = {};
        for (let i = 0; i < 6; i++) files[`n${i}.md`] = `note ${i}\n`;
        const { fake, a, b } = await bothSynced(files);
        // DeleteObjects が 2 件消したところで応答が途切れた
        fake.beforeSend = (name, input, f) => {
            if (name === 'DeleteObjectsCommand') {
                for (const o of input.Delete.Objects.slice(0, 2)) f.objects.delete(o.Key);
                throw Object.assign(new Error('socket hang up'), { name: 'TimeoutError' });
            }
        };
        await expect(s3RemoteDeleteAndUpload(a.config(), () => undefined, a.deps())).rejects.toThrow(/socket hang up/);
        fake.beforeSend = null;
        expect(fake.keys().length).toBe(4);
        const r = (await a.sync()).result;
        expect(a.trashed).toEqual([]);
        expect(r.deleted).toBe(0);
        expect(a.files()).toEqual(Object.keys(files).sort());
        expect(fake.keys()).toEqual(Object.keys(files).map((k) => PREFIX + k).sort());   // 消えた 2 件は送り直した
        const rb = (await b.sync()).result;
        expect(b.trashed).toEqual([]);
        expect(rb.deleted).toBe(0);
    });

    test('S3M-AC-1 Local Delete & Download が手元を消している途中で落ちても、次の同期は S3 を消さない', async () => {
        test.skip(!canDenyByMode(), 'フォルダの権限で消すのを止められない');
        const { fake, b } = await bothSynced({ 'a.md': 'a\n', 'b.md': 'b\n', 'zz/c.md': 'c\n' });
        const locked = path.join(b.dir, 'zz');
        fs.chmodSync(locked, 0o555);   // zz の中は消せない（Windows で開かれているファイル・権限と同じ）
        try {
            await expect(s3LocalDeleteAndDownload(b.config(), () => undefined, b.deps())).rejects.toThrow();
        } finally {
            fs.chmodSync(locked, 0o755);
        }
        expect([b.exists('a.md'), b.exists('b.md'), b.exists('zz/c.md')]).toEqual([false, false, true]);   // 途中まで消えた
        const r = (await b.sync()).result;
        expect(r.deleted).toBe(0);
        expect(fake.keys()).toEqual([PREFIX + 'a.md', PREFIX + 'b.md', PREFIX + 'zz/c.md']);
        expect(b.read('a.md')).toBe('a\n');
        expect(b.read('b.md')).toBe('b\n');
    });

    test('S3M-AC-1 ETag が中身の md5 でないバケット（SSE-KMS）でも、同じ中身のファイルに競合の写しを作らない', async () => {
        const fake = new FakeS3();
        fake.etagMode = 'kms';
        // 前の版が同期した状態: S3 と手元が同じ中身で、手元の mtime は S3 の LastModified に揃っている（基準はまだ無い）
        const a = new Machine('a', fake);
        const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 7, 7]);
        for (const [rel, body] of [['images/p.png', png], ['page.md', Buffer.from('page\n')]] as const) {
            const o = fake.putText(PREFIX + rel, body);
            a.write(rel, body);
            fs.utimesSync(path.join(a.dir, rel), o.lastModified, o.lastModified);
        }
        const r1 = (await a.sync()).result;
        expect(r1.uploaded + r1.downloaded).toBe(0);
        // 1 回目で基準ができる（2 回目に全部を受け取って比べ直さない）
        expect(a.entry('images/p.png')).toBeDefined();
        expect(a.entry('page.md')).toBeDefined();
        const gets = fake.callsOf('GetObjectCommand').length;
        const r2 = (await a.sync()).result;
        expect(fake.callsOf('GetObjectCommand').length).toBe(gets);
        expect(r2.keptBoth).toBe(0);
        expect(a.files()).toEqual(['images/p.png', 'page.md']);
        expect(fake.keys().filter((k) => k.includes('conflict'))).toEqual([]);
        // 両方で同じ画像に変えた（基準あり）も何もしない
        const b = new Machine('b', fake);
        await b.sync();
        const png2 = Buffer.from([0x89, 0x50, 0x4e, 0x47, 8, 8, 8]);
        b.write('images/p.png', png2);
        await b.sync();
        a.write('images/p.png', png2);
        const r3 = (await a.sync()).result;
        expect(r3.keptBoth).toBe(0);
        expect(a.files()).toEqual(['images/p.png', 'page.md']);
        expect(fs.readFileSync(path.join(a.dir, 'images/p.png'))).toEqual(png2);
    });

    test('S3M-AC-1 フォルダの名前の大文字小文字だけを付け直しても、2 台の間で付け直しをくり返さない', async () => {
        test.skip(!caseInsensitiveTmp(), 'case-sensitive なファイルシステム');
        const { fake, a, b } = await bothSynced({ 'Images/a.png': Buffer.from('PNG-A'), 'k.md': 'k\n' });
        fs.renameSync(path.join(a.dir, 'Images'), path.join(a.dir, 'images'));
        const live = () => fake.keys().filter((k) => !k.includes('.fractal-trash/'));
        const trash = () => fake.keys().filter((k) => k.includes('.fractal-trash/'));
        await a.sync();
        expect(live()).toEqual([PREFIX + 'images/a.png', PREFIX + 'k.md']);
        const trashAfterA = trash().length;
        let rb = (await b.sync()).result;
        for (const m of [a, b, a, b, a]) await m.sync();
        rb = (await b.sync()).result;
        expect(live()).toEqual([PREFIX + 'images/a.png', PREFIX + 'k.md']);
        expect(trash().length).toBe(trashAfterA);
        expect(a.trashed).toEqual([]);
        expect(b.trashed).toEqual([]);
        expect(fs.readFileSync(path.join(b.dir, 'Images', 'a.png'), 'utf8')).toBe('PNG-A');
        // B は「大文字小文字だけが違う名前」として知らせる（note の外を指す名前とは別の知らせ）
        expect(rb.caseSkipped).toEqual(['images/a.png']);
        expect(rb.unsafeSkipped).toEqual([]);
    });

    test('S3M-AC-1 手元で同じファイルになる別の書き方の key（a//b.md・a/./b.md）は触らない', async () => {
        const fake = new FakeS3();
        const a = new Machine('a', fake);
        fake.putText(PREFIX + 'a/b.md', 'real\n');
        fake.putText(PREFIX + 'a//b.md', 'alias slash\n');
        fake.putText(PREFIX + 'a/./b.md', 'alias dot\n');
        const r1 = (await a.sync()).result;
        expect(a.read('a/b.md')).toBe('real\n');
        expect(r1.unsafeSkipped.slice().sort()).toEqual(['a/./b.md', 'a//b.md']);
        await a.sync();
        expect(fake.text(PREFIX + 'a/b.md')).toBe('real\n');
        expect(fake.text(PREFIX + 'a//b.md')).toBe('alias slash\n');
        expect(fake.text(PREFIX + 'a/./b.md')).toBe('alias dot\n');
        expect(a.read('a/b.md')).toBe('real\n');
        // Local Delete & Download も別の書き方の key は受け取らない
        const b = new Machine('b', fake);
        const out = await s3LocalDeleteAndDownload(b.config(), () => undefined, b.deps());
        expect(b.read('a/b.md')).toBe('real\n');
        expect(fake.callsOf('GetObjectCommand').filter((c) => c.input.Key !== PREFIX + 'a/b.md')).toEqual([]);
        expect(out.unsafeSkipped.slice().sort()).toEqual(['a/./b.md', 'a//b.md']);
    });

    test('S3M-AC-1 大文字小文字だけが違う 2 つの key は、case-insensitive な手元では両方飛ばして知らせる（片方で片方を上書きしない）', async () => {
        test.skip(!caseInsensitiveTmp(), 'case-sensitive なファイルシステム（別のファイルとして同期できる）');
        const fake = new FakeS3();
        fake.putText(PREFIX + 'Readme.md', 'UPPER\n').lastModified = new Date(Date.UTC(2026, 0, 1));   // 別々の日に置いた
        fake.putText(PREFIX + 'readme.md', 'lower\n');
        fake.putText(PREFIX + 'other.md', 'o\n');
        const a = new Machine('a', fake);
        const r1 = (await a.sync()).result;
        await a.sync();
        // 直す前は、2 つの key を手元の同じファイルへ受け取り、2 回目の同期で Readme.md を lower の中身で上書きしていた
        expect(fake.text(PREFIX + 'Readme.md')).toBe('UPPER\n');
        expect(fake.text(PREFIX + 'readme.md')).toBe('lower\n');
        expect(r1.caseSkipped.slice().sort()).toEqual(['Readme.md', 'readme.md']);
        expect(a.files()).toEqual(['other.md']);
        const b = new Machine('b', fake);
        const out = await s3LocalDeleteAndDownload(b.config(), () => undefined, b.deps());
        expect(b.files()).toEqual(['other.md']);
        expect(out.caseSkipped.slice().sort()).toEqual(['Readme.md', 'readme.md']);
    });

    test('S3M-AC-1 同じ pid の古い lock（落ちた拡張機能が残したもの — コンテナでは pid が同じになりやすい）は外して同期する', async () => {
        const { a } = await bothSynced({ 'x.md': 'x\n' });
        fs.writeFileSync(path.join(a.baseDir(), 'lock'), JSON.stringify({ pid: process.pid, at: Date.now(), token: 'left-by-a-crashed-host' }));
        const r = (await a.sync()).result;
        expect(r.usedBase).toBe(true);
        expect(fs.existsSync(path.join(a.baseDir(), 'lock'))).toBe(false);
    });
});

test.describe('S3M-AC-2 基準の中身が無いとき・衝突の数え方・知らせ（レビュー）', () => {
    test('S3M-AC-2 基準の中身が無い canvas（ゴミ箱から戻した）でも、S3 の側の変更を黙って消さない', async () => {
        const { fake, a, b } = await bothSynced({ 'board.canvas': canvasDoc(), 'k.md': 'k\n' });
        const saved = a.read('board.canvas')!;
        a.remove('board.canvas');
        await a.sync();
        expect(fake.objects.has(PREFIX + 'board.canvas')).toBe(false);
        // B は手元で i2 を変えていた → 送り直す（消さない側）
        b.write('board.canvas', canvasDoc((c) => { CM.updateItem(c, 'i2', { text: 'two by B' }); }));
        await b.sync();
        expect(fake.objects.has(PREFIX + 'board.canvas')).toBe(true);
        // A: ゴミ箱から戻して i1 を動かした
        const restored = CM.parseCanvas(saved).canvas;
        CM.moveItems(restored, ['i1'], 50, 70);
        a.write('board.canvas', CM.serializeCanvas(restored));
        const r = (await a.sync()).result;
        const c = CM.parseCanvas(a.read('board.canvas')).canvas;
        const texts = c.items.map((i: any) => i.text);
        expect(texts).toContain('two by B');
        expect(texts).toContain('two');
        const i1 = c.items.find((i: any) => i.id === 'i1');
        expect([i1.x, i1.y]).toEqual([50, 70]);
        expect(r.keptBoth).toBe(1);
        expect(r.merged).toBe(0);
    });

    test('S3M-AC-2 基準の中身が無い .out（ゴミ箱から戻した）でも、S3 の側の変更を黙って消さない', async () => {
        const { a, b } = await bothSynced({ 'main.out': outDoc([['n1', 'one'], ['n2', 'two'], ['n3', 'three']]) });
        const saved = a.read('main.out')!;
        a.remove('main.out');
        await a.sync();
        b.write('main.out', outDoc([['n1', 'one'], ['n2', 'two by B'], ['n3', 'three']]));
        await b.sync();
        const d = JSON.parse(saved);
        d.nodes.n1.text = 'one by A';
        a.write('main.out', JSON.stringify(d, null, 2));
        const r = (await a.sync()).result;
        const texts = Object.values(JSON.parse(a.read('main.out')!).nodes).map((n: any) => n.text);
        expect(texts).toContain('two by B');
        expect(texts).toContain('one by A');
        expect(texts.filter((x) => x === 'three').length).toBe(1);   // 両方で同じものは 1 つ
        expect(r.keptBoth).toBe(1);
    });

    test('S3M-AC-2 基準の中身の写しが壊れていても .out の S3 の側の変更を消さない', async () => {
        const { a, b } = await bothSynced({ 'main.out': outDoc([['n1', 'one'], ['n2', 'two']]) });
        fs.writeFileSync(path.join(a.baseDir(), 'objects', a.entry('main.out').hash), 'garbage');
        b.write('main.out', outDoc([['n1', 'one'], ['n2', 'two by B']]));
        await b.sync();
        a.write('main.out', outDoc([['n1', 'one by A'], ['n2', 'two']]));
        const r = (await a.sync()).result;
        const texts = Object.values(JSON.parse(a.read('main.out')!).nodes).map((n: any) => n.text);
        expect(texts).toContain('two by B');
        expect(texts).toContain('one by A');
        expect(r.keptBoth).toBe(1);
    });

    test('S3M-AC-2 基準の写しが壊れていたら、同じ中身を記録するときに書き直す', () => {
        const root = path.join(mkTmp('rewrite'), 'sync-base');
        const note = mkTmp('rewrite-note');
        const s = SyncBaseSession.open(root, note, 'test-bucket', PREFIX);
        const e = { etag: '"e"', hash: sha('x\n'), size: 2, mtimeMs: 1 };
        s.record('x.md', e, Buffer.from('x\n'));
        fs.writeFileSync(path.join(s.dir, 'objects', e.hash), 'garbage');
        expect(s.readCopy(s.get('x.md'))).toBeNull();
        s.record('x.md', e, Buffer.from('x\n'));
        expect(s.readCopy(s.get('x.md'))?.toString()).toBe('x\n');
        s.close();
    });

    test('S3M-AC-2 canvas: アイコンの名前・リンクの先・題の衝突も両方残し、id の無い canvas はファイル名の id にする', async () => {
        const doc = (label: string, link: string, title: string, sticky: string) => JSON.stringify({
            version: 2, title,
            items: [
                { id: 'ic', type: 'image', x: 0, y: 0, w: 64, h: 64, src: 'images/ec2.png', label },
                { id: 'ln', type: 'link', x: 200, y: 0, w: 200, h: 80, link },
                { id: 'st', type: 'sticky', x: 0, y: 200, w: 160, h: 120, text: sticky },
            ],
            edges: [],
        });
        const { a, b } = await bothSynced({ 'board.canvas': doc('EC2', 'fractal://a', 'Board', 's') });
        b.write('board.canvas', doc('EC2 by B', 'fractal://b', 'Board B', 's'));
        await b.sync();
        a.write('board.canvas', doc('EC2 by A', 'fractal://c', 'Board A', 's by A'));
        const r = (await a.sync()).result;
        const c = JSON.parse(a.read('board.canvas')!);
        expect(c.id).toBe('board');
        expect(c.items.filter((i: any) => i.type === 'image').map((i: any) => i.label).sort()).toEqual(['EC2 by A', 'EC2 by B']);
        expect(c.items.filter((i: any) => i.type === 'link').map((i: any) => i.link).sort()).toEqual(['fractal://b', 'fractal://c']);
        expect(c.title).toContain('Board A');
        expect(c.title).toContain('Board B');
        expect(c.items.find((i: any) => i.id === 'st').text).toBe('s by A');
        expect(r.keptBoth).toBe(1);
        expect(r.merged).toBe(0);
    });

    test('S3M-AC-2 outline.note: 同じページの題を両方が変えたら両方の題を残して知らせる', async () => {
        const note = (title: string) => JSON.stringify({ version: 1, rootIds: ['m1'], items: { m1: { id: 'm1', type: 'file', ext: 'md', title } } }, null, 2);
        const { a, b } = await bothSynced({ 'outline.note': note('First') });
        b.write('outline.note', note('First by B'));
        await b.sync();
        a.write('outline.note', note('First by A'));
        const r = (await a.sync()).result;
        const st = JSON.parse(a.read('outline.note')!);
        expect(st.items.m1.title).toContain('First by A');
        expect(st.items.m1.title).toContain('First by B');
        expect(r.keptBoth).toBe(1);
        expect(r.keptBothFiles).toEqual(['outline.note']);
    });

    test('S3M-AC-2 知らせに消したファイルの名前・消さずにそのままにした件数・大文字小文字だけが違う名前が出る', async () => {
        const files: Record<string, string> = {};
        for (let i = 0; i < 12; i++) files[`n${i}.md`] = `${i}\n`;
        const { fake, a, b } = await bothSynced({ ...files, 'gone.md': 'g\n' });
        b.remove('gone.md');
        await b.sync();
        const r1 = (await a.sync()).result;
        expect(r1.deletedFiles).toEqual(['gone.md']);
        for (const k of Object.keys(files)) fake.objects.delete(PREFIX + k);
        const r2 = (await a.sync({ confirmDeletes: async () => 'skip' })).result;
        expect(r2.deletesDeclined).toBe(12);
        initLocale('ja', 'ja');
        try {
            expect(s3SyncSummaryText(r1, t)).toContain('gone.md');
            const declined = s3SyncSummaryText(r2, t);
            expect(declined).toContain('12 件');
            expect(declined).toContain('そのまま');
            const caseText = s3SyncSummaryText({ ...r2, deletesDeclined: 0, caseSkipped: ['Readme.md', 'readme.md'] }, t);
            expect(caseText).toContain('大文字小文字');
            expect(caseText).toContain('Readme.md');
            expect(caseText).not.toContain('note の外');
        } finally {
            initLocale('en', 'en');
        }
    });
});

test.describe('S3M-AC-3 削除の権限・ゴミ箱・読めないフォルダ・取り直し（レビュー）', () => {
    test('S3M-AC-3 削除: S3 で消す権限が無くても、同期のたびにゴミ箱へ写し直さず、同期は止まらない', async () => {
        const { fake, a } = await bothSynced({ 'x.md': 'x\n', 'k.md': 'k\n' });
        fake.deny.add('GetBucketVersioningCommand');   // prefix だけを許す IAM（バケットの設定は読めない）
        fake.deny.add('DeleteObjectCommand');
        a.remove('x.md');
        for (let i = 0; i < 22; i++) {
            const r = (await a.sync()).result;
            expect(r.deleteFailed, `sync ${i}`).toBe(1);
            expect(r.deleted).toBe(0);
        }
        expect(fake.keys().filter((k) => k.includes('.fractal-trash/'))).toEqual([PREFIX + '.fractal-trash/2026-12-09/x.md']);
        expect(fake.text(PREFIX + 'x.md')).toBe('x\n');
        // 権限が戻れば消える（写し直さない）
        fake.deny.clear();
        const copies = fake.callsOf('CopyObjectCommand').length;
        const r = (await a.sync()).result;
        expect(r.deleted).toBe(1);
        expect(fake.callsOf('CopyObjectCommand').length).toBe(copies);
        expect(r.trashedKeys).toEqual([PREFIX + '.fractal-trash/2026-12-09/x.md']);
        expect(fake.objects.has(PREFIX + 'x.md')).toBe(false);
    });

    test('S3M-AC-3 削除: 同じ日のゴミ箱の名前が尽きても、同期を止めずに消せなかったものとして知らせる', async () => {
        const { fake, a } = await bothSynced({ 'x.md': 'x\n', 'k.md': 'k\n' });
        fake.putText(PREFIX + '.fractal-trash/2026-12-09/x.md', 'old 0\n');
        for (let n = 1; n < 20; n++) fake.putText(PREFIX + `.fractal-trash/2026-12-09/x~${n}.md`, `old ${n}\n`);
        a.remove('x.md');
        a.write('k.md', 'k2\n');
        const r = (await a.sync()).result;
        expect(r.deleteFailedFiles).toEqual(['x.md']);
        expect(fake.text(PREFIX + 'x.md')).toBe('x\n');
        expect(fake.text(PREFIX + 'k.md')).toBe('k2\n');
    });

    test('S3M-AC-3 削除: 5 GiB を超えるファイルは写せないので消さずに知らせ、ほかのファイルは同期する', async () => {
        const { fake, a } = await bothSynced({ 'big.bin': Buffer.from('BIG'), 'k.md': 'k\n' });
        fake.sizeOverride.set(PREFIX + 'big.bin', 6 * 1024 ** 3);
        a.remove('big.bin');
        a.write('k.md', 'k2\n');
        const r = (await a.sync()).result;
        expect(r.deleteFailedFiles).toEqual(['big.bin']);
        expect(fake.objects.has(PREFIX + 'big.bin')).toBe(true);
        expect(fake.text(PREFIX + 'k.md')).toBe('k2\n');
    });

    test('S3M-AC-3 読めないフォルダの中は「手元で消した」にしない（S3 ももう 1 台も消さない）', async () => {
        test.skip(!canDenyByMode(), 'フォルダの権限で読むのを止められない');
        const all = ['sub/a.md', 'sub/b.md', 'sub/c.md', 'top.md'];
        const { fake, a, b } = await bothSynced({ 'sub/a.md': 'a\n', 'sub/b.md': 'b\n', 'sub/c.md': 'c\n', 'top.md': 't\n' });
        const sub = path.join(a.dir, 'sub');
        fs.chmodSync(sub, 0o000);
        let r;
        let rdu: unknown;
        try {
            r = (await a.sync()).result;
            // Remote Delete & Upload も、読めないものがあれば S3 を消さずに止まる
            rdu = await s3RemoteDeleteAndUpload(a.config(), () => undefined, a.deps()).then(() => null, (e) => e);
        } finally {
            fs.chmodSync(sub, 0o755);
        }
        expect(r.deleted).toBe(0);
        expect(r.unreadableSkipped).toEqual(['sub/']);
        expect(rdu).toBeTruthy();
        expect(fake.keys()).toEqual(all.map((k) => PREFIX + k));
        await b.sync();
        expect(b.trashed).toEqual([]);
        // note のフォルダ自体が読めない → 同期を止める（何も消さない）
        fs.chmodSync(a.dir, 0o000);
        let err: unknown;
        try {
            err = await a.sync().then(() => null, (e) => e);
        } finally {
            fs.chmodSync(a.dir, 0o755);
        }
        expect(err).toBeTruthy();
        initLocale('ja', 'ja');
        try {
            expect(s3SyncErrorText(err, t)).toContain('読めない');
        } finally {
            initLocale('en', 'en');
        }
        expect(fake.keys()).toEqual(all.map((k) => PREFIX + k));
    });

    test('S3M-AC-3 S3A-AC-2 基準のファイルが片側で全部消えた・outline.note が消えたときは、件数が少なくても消す前に確かめる', async () => {
        const { fake, a } = await bothSynced({ 'x.md': 'x\n', 'y.md': 'y\n' });
        a.remove('x.md');
        a.remove('y.md');
        const asked: Array<{ goneLocally: number; goneOnS3: number }> = [];
        const r = (await a.sync({ confirmDeletes: async (info) => { asked.push(info); return 'skip'; } })).result;
        expect(asked).toEqual([{ goneLocally: 2, goneOnS3: 0 }]);
        expect(r.deleted).toBe(0);
        expect(fake.keys()).toEqual([PREFIX + 'x.md', PREFIX + 'y.md']);
        const s = await bothSynced({ 'outline.note': '{"version":1,"rootIds":[],"items":{}}', 'p.md': 'p\n', 'q.md': 'q\n', 'r.md': 'r\n' });
        s.a.remove('outline.note');
        let askedNote = false;
        await s.a.sync({ confirmDeletes: async () => { askedNote = true; return 'skip'; } });
        expect(askedNote).toBe(true);
        expect(s.fake.objects.has(PREFIX + 'outline.note')).toBe(true);
    });

    test('S3M-AC-3 大きいファイル（multipart）の条件付き書き込みが断られたら、途中の upload を中止する', async () => {
        const fake = new FakeS3();
        const file = path.join(mkTmp('mpu'), 'big.bin');
        fs.writeFileSync(file, crypto.randomBytes(6 * 1024 * 1024));
        fake.putText('k/big.bin', 'someone else');
        const err = await uploadFileConditional(fake.client, 'test-bucket', 'k/big.bin', file, { ifMatch: '"stale"' }).then(() => null, (e) => e);
        expect(isPreconditionFailedError(err)).toBe(true);
        expect(fake.callsOf('CompleteMultipartUploadCommand').length).toBe(1);
        expect(fake.pendingUploads()).toBe(0);
        expect(fake.text('k/big.bin')).toBe('someone else');
        fs.rmSync(path.dirname(file), { recursive: true, force: true });
    });

    test('S3M-AC-3 バケットが無い（NoSuchBucket）は取り直さずにそのまま知らせる', async () => {
        const { fake, a } = await bothSynced({ 'p.md': 'p\n' });
        a.write('p.md', 'p2\n');
        const mark = fake.callsOf('PutObjectCommand').length;
        fake.beforeSend = (name) => {
            if (name === 'PutObjectCommand') throw Object.assign(new Error('The specified bucket does not exist'), { name: 'NoSuchBucket', $metadata: { httpStatusCode: 404 } });
        };
        const err = await a.sync().then(() => null, (e) => e);
        fake.beforeSend = null;
        expect(err).not.toBeInstanceOf(SyncRetryExhaustedError);
        expect((err as Error).name).toBe('NoSuchBucket');
        expect(fake.callsOf('PutObjectCommand').length - mark).toBe(1);
    });

    test('S3M-AC-3 同期の間に手元で書き換わり続けたファイルは飛ばして知らせ、ほかのファイルは同期する', async () => {
        const { fake, a, b } = await bothSynced({ 'img.png': Buffer.from([1, 1]), 'k.md': 'k\n' });
        b.write('img.png', Buffer.from([2, 2, 2]));
        await b.sync();
        a.write('img.png', Buffer.from([3, 3, 3, 3]));
        a.write('k.md', 'k by A\n');
        let n = 0;
        // 別のアプリが img.png を書き続けている
        fake.beforeSend = (name, input) => {
            if (name === 'GetObjectCommand' && input.Key === PREFIX + 'img.png') a.write('img.png', Buffer.from([4, 4, 4, 4, ++n]));
        };
        const r = (await a.sync()).result;
        fake.beforeSend = null;
        expect(r.busySkipped).toEqual(['img.png']);
        expect(fake.text(PREFIX + 'k.md')).toBe('k by A\n');
        expect(fake.keys().filter((k) => k.includes('conflict'))).toEqual([]);   // 写しを送っていない
        expect(a.files().filter((f) => f.includes('conflict'))).toEqual([]);     // 手元にも残さない
        expect(a.files().filter((f) => f.includes('.fractal-sync-'))).toEqual([]);   // 同期の一時ファイルも残さない
        initLocale('ja', 'ja');
        try {
            const text = s3SyncSummaryText(r, t);
            expect(text).toContain('img.png');
            expect(text).toContain('書き換わり');
        } finally {
            initLocale('en', 'en');
        }
    });

    test('S3M-AC-3 同期の一覧は S3 の同期のゴミ箱を読み飛ばす（ゴミ箱がたまっても一覧の回数が増えない）', async () => {
        const { fake, a } = await bothSynced({ 'x.md': 'x\n', 'z.md': 'z\n' });
        a.remove('x.md');
        await a.sync();
        // 同期のゴミ箱に 2500 件たまった（key の順では note のファイルより前 — '.' は英字より前）
        for (let i = 0; i < 2500; i++) fake.putText(`${PREFIX}.fractal-trash/2026-12-01/t${String(i).padStart(4, '0')}.md`, 't');
        fake.listedKeys.length = 0;
        const mark = fake.callsOf('ListObjectsV2Command').length;
        const r = (await a.sync()).result;
        expect(r.uploaded + r.downloaded + r.deleted).toBe(0);
        // 1 ページ目（1000 件）にゴミ箱が入るのは S3 の決まり。その後はゴミ箱の後ろから読む（3 ページ読まない）
        expect(fake.callsOf('ListObjectsV2Command').length - mark).toBe(2);
        expect(fake.listedKeys.filter((k) => k.includes('.fractal-trash/')).length).toBeLessThanOrEqual(1000);
        expect(fake.listedKeys).toContain(PREFIX + 'z.md');   // ゴミ箱より後ろの名前も読む
        expect(fake.text(PREFIX + 'z.md')).toBe('z\n');
    });
});

test.describe('S3M-AC-4 基準の置き場の分け方・自動の掃除（レビュー）', () => {
    test('S3M-AC-4 自動の掃除は、分からないときは消さない（パスを保存していない・note が見つからない・一覧が読めない）', async () => {
        const fake = new FakeS3();
        const root = path.join(mkTmp('prune-safe'), 'sync-base');
        const y = new Machine('y', fake);
        fs.writeFileSync(path.join(y.dir, 'outline.note'), JSON.stringify({ version: 1, rootIds: [], items: {} }));   // s3BucketPath を保存していない
        y.write('p.md', 'p\n');
        const x = new Machine('x', fake);
        x.write('q.md', 'q\n');
        const ycfg = { ...y.config(), bucketPath: 'test-bucket/y' };
        await s3Sync(ycfg, () => undefined, { ...y.deps(), baseRoot: root });
        await s3Sync({ ...x.config(), bucketPath: 'test-bucket/x' }, () => undefined, { ...x.deps(), baseRoot: root });
        // x の同期のあとの自動の掃除（runS3Operation と同じ引数）
        expect(pruneSyncBases(root, { registeredNotes: [x.dir, y.dir], registryComplete: true, keepNotes: [x.dir] })).toEqual([]);
        // note のフォルダが見つからない（外付けのディスクを外した）
        const unplugged = y.dir + '-unplugged';
        fs.renameSync(y.dir, unplugged);
        try {
            expect(pruneSyncBases(root, { registeredNotes: [x.dir, y.dir], registryComplete: true })).toEqual([]);
        } finally {
            fs.renameSync(unplugged, y.dir);
        }
        // y の入った一覧が読めなかった（getAllFolders に出てこない）
        expect(pruneSyncBases(root, { registeredNotes: [x.dir], registryComplete: false })).toEqual([]);
        // y の次の同期は基準を使う
        y.write('p.md', 'p2\n');
        expect((await s3Sync(ycfg, () => undefined, { ...y.deps(), baseRoot: root })).usedBase).toBe(true);
        // S3 の設定をはっきり空にした note は消す
        fs.writeFileSync(path.join(y.dir, 'outline.note'), JSON.stringify({ version: 1, rootIds: [], items: {}, s3BucketPath: '' }));
        expect(pruneSyncBases(root, { registeredNotes: [x.dir, y.dir], registryComplete: true }).map((p) => p.reason)).toEqual(['s3-unset']);
        // 「S3 の同期のゴミ箱を空にする」は、パスを保存していない note でも最後に同期した場所を使う
        expect(resolveSyncTrashBucketPath(x.dir, readNoteS3BucketPath(x.dir), root)).toBe('test-bucket/x');
        expect(resolveSyncTrashBucketPath(x.dir, 'saved-bucket/p', root)).toBe('saved-bucket/p');
    });

    test('S3M-AC-4 基準はバケット・prefix ごと: 打ち間違えたパスで同期しても、正しいパスの基準は消えない', async () => {
        const { a, b } = await bothSynced({ 'doc.md': 'L1\nL2\nL3\n' });
        b.write('doc.md', 'L1 by B\nL2\nL3\n');
        await b.sync();
        a.write('doc.md', 'L1\nL2\nL3 by A\n');
        await expect(s3Sync({ ...a.config(), bucketPath: 'test-buckt/notes' }, () => undefined, a.deps())).rejects.toThrow();
        const r = (await a.sync()).result;
        expect(r.usedBase).toBe(true);
        expect(r.merged).toBe(1);
        expect(a.read('doc.md')).toBe('L1 by B\nL2\nL3 by A\n');
        // 打ち間違えたパスの空の基準は残さない
        expect(listSyncBases(a.baseRoot).map((x) => x.bucket)).toEqual(['test-bucket']);
        // 2 つの prefix へ交互に同期しても、それぞれの基準を使う
        const mirror = { ...a.config(), bucketPath: 'test-bucket/mirror' };
        await s3Sync(mirror, () => undefined, a.deps());
        expect((await a.sync()).result.usedBase).toBe(true);
        expect((await s3Sync(mirror, () => undefined, a.deps())).usedBase).toBe(true);
    });
});
