/**
 * gdrive-sync-core — S3 と Google Drive に共通の同期の仕組み（spec 20261214-0000-gdrive-sync D5 / ADR-0020。stage 1 で S3 の同期を
 * 「共通の仕組み」と「S3 の相手（s3-sync-remote.ts）」に分けた — 相手の口は src/sync-remote.ts の SyncRemote）
 *
 * 本物の Google・AWS には出ない: S3 でない相手（test/utils/memory-remote.ts — Drive に似せた版の印・本当の md5・ゴミ箱）を、共通の
 * sync-operations / sync-engine / sync-auto に渡し、S3 と同じ決まり（ADR-0017 の 3-way・競合の写し・削除はゴミ箱へ・取り直し、ADR-0019 の
 * 削除の止め方・自動同期の知らせ）で動くことを確かめる。2 台のマシン（手元のフォルダ・基準の置き場・OS のゴミ箱）で同じ相手へ同期する。
 *
 * GDS-AC-1（共通の仕組み）: 片方だけの変更を写す・md を 3-way で混ぜる（同じ所は両方残す）・画像は競合の写し・消したものは相手のゴミ箱と
 * 手元の OS のゴミ箱へ・書く直前に相手の版が変わっていたら取り直して混ぜ直す・全部消えたら消す前に聞く（「そのまま」は決めるまで止める）・
 * Remote Delete & Upload / Local Delete & Download・自動同期の知らせは同期先の文・共通の仕組みは S3 の SDK と S3 の相手を読み込まず、
 * S3 の決まり（s3BucketPath・S3 の文の鍵・S3 の設定・If-Match）をコードに持たない
 */
import { test, expect } from '@playwright/test';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { MemoryStore, MemoryRemoteConflict } from '../utils/memory-remote';
import { syncNoteWithRemote, remoteDeleteAndUploadNote, localDeleteAndDownloadNote, type SyncDeps, type SyncProgress } from '../../src/sync-operations';
import { listSyncBases } from '../../src/sync-base';
import { AutoSyncScheduler, type AutoSyncClock, type AutoSyncHost, type AutoSyncNotice, type AutoSyncStatus } from '../../src/sync-auto';
import type { SyncTexts } from '../../src/sync-notices';
import { S3_SYNC_TEXTS } from '../../src/notes-s3-sync';
import { S3AutoSyncScheduler } from '../../src/s3-auto-sync';

/** 同期した時刻（競合の写しの日時） */
const NOW = (): Date => new Date(2026, 11, 14, 15, 30, 0);

const tmpRoots: string[] = [];
function mkTmp(tag: string): string {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), `gds-${tag}-`));
    tmpRoots.push(d);
    return d;
}
test.afterAll(() => {
    for (const d of tmpRoots) fs.rmSync(d, { recursive: true, force: true });
});

/** 1 台のマシン（note のフォルダ・基準の置き場・OS のゴミ箱） */
class Machine {
    readonly dir: string;
    readonly baseRoot: string;
    readonly trashDir: string;
    readonly trashed: string[] = [];
    private tick = 0;

    constructor(readonly name: string, readonly store: MemoryStore) {
        const root = mkTmp(name);
        this.dir = path.join(root, 'note');
        fs.mkdirSync(this.dir);
        this.baseRoot = path.join(root, 'home', '.fractal', 'sync-base');
        this.trashDir = path.join(root, 'trash');
        fs.mkdirSync(this.trashDir);
    }

    /** 書く（mtime は毎回違う値 — 同じ大きさの書き換えも「変えた」になる） */
    write(rel: string, content: string | Buffer): void {
        const p = path.join(this.dir, rel);
        fs.mkdirSync(path.dirname(p), { recursive: true });
        fs.writeFileSync(p, content);
        const t = new Date(Date.UTC(2026, 11, 14) + (++this.tick) * 1000);
        fs.utimesSync(p, t, t);
    }

    read(rel: string): string | null {
        try { return fs.readFileSync(path.join(this.dir, rel), 'utf8'); } catch { return null; }
    }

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

    deps(extra: Partial<SyncDeps> = {}): SyncDeps {
        return {
            baseRoot: this.baseRoot,
            now: NOW,
            conflictLabel: 'conflict',
            trash: async (abs: string) => {
                fs.renameSync(abs, path.join(this.trashDir, `${this.trashed.length}-${path.basename(abs)}`));
                this.trashed.push(path.relative(this.dir, abs).split(path.sep).join('/'));
            },
            ...extra,
        };
    }

    /** 1 回の同期（相手は操作ごとに作る — SyncRemote の決まり） */
    async sync(extra: Partial<SyncDeps> = {}) {
        const progress: SyncProgress[] = [];
        const result = await syncNoteWithRemote(this.store.remote(), this.dir, (p) => progress.push(p), this.deps(extra));
        return { result, progress };
    }

    manifest(): any {
        const b = listSyncBases(this.baseRoot).find((x) => x.note === path.resolve(this.dir));
        return b ? JSON.parse(fs.readFileSync(path.join(b.dir, 'base.json'), 'utf8')) : null;
    }
}

/** 2 台を同期しきった状態にする（A が作って送り、B が受け取る） */
async function bothSynced(files: Record<string, string | Buffer>) {
    const store = new MemoryStore('folder-1');
    const a = new Machine('a', store), b = new Machine('b', store);
    for (const [rel, c] of Object.entries(files)) a.write(rel, c);
    await a.sync();
    await b.sync();
    for (const rel of Object.keys(files)) expect(b.read(rel), `B got ${rel}`).toBe(a.read(rel));
    return { store, a, b };
}

test.describe('GDS-AC-1 共通の仕組み（S3 でない相手 — Drive に似せたメモリの相手）', () => {
    test('GDS-AC-1 共通の仕組み: 片方だけの変更は写り、両方が変えた md は 3-way で混ざって同じ所は両方残り、画像は競合の写し、消したものは相手のゴミ箱（基準の版で消す）と手元の OS のゴミ箱へ。基準は相手の場所の印（mem:<フォルダの id>）ごと', async () => {
        const png = (...b: number[]) => Buffer.from([0x89, 0x50, 0x4e, 0x47, ...b]);
        const { store, a, b } = await bothSynced({
            'doc.md': 'L1\nL2\nL3\nL4\n', 'clash.md': 'title\nsame line\nend\n', 'images/pic.png': png(1), 'gone.md': 'bye\n', 'only-b.md': 'b0\n',
        });
        const goneRevision = store.objects.get('gone.md')!.revision;
        // B だけが変えたもの・両方が変えるもの
        b.write('only-b.md', 'b1\n');
        b.write('doc.md', 'L1\nL2\nL3\nL4 from B\n');
        b.write('clash.md', 'title\nB wrote this\nend\n');
        b.write('images/pic.png', png(2, 2));
        expect((await b.sync()).result.uploaded).toBe(4);
        a.write('doc.md', 'L1 from A\nL2\nL3\nL4\n');
        a.write('clash.md', 'title\nA wrote this\nend\n');
        a.write('images/pic.png', png(3, 3, 3));
        a.remove('gone.md');
        const r = (await a.sync()).result;
        expect(a.read('only-b.md')).toBe('b1\n');
        expect(a.read('doc.md')).toBe('L1 from A\nL2\nL3\nL4 from B\n');
        expect(a.read('clash.md')).toBe('title\nA wrote this\nB wrote this\nend\n');
        expect(store.text('doc.md')).toBe(a.read('doc.md'));
        expect(store.text('clash.md')).toBe(a.read('clash.md'));
        // 画像: 相手の版を元の名前に、手元の版を「(conflict 日時)」の写しにして両方に置く
        const copy = 'images/pic (conflict 2026-12-14 1530).png';
        expect(fs.readFileSync(path.join(a.dir, 'images/pic.png'))).toEqual(png(2, 2));
        expect(fs.readFileSync(path.join(a.dir, copy))).toEqual(png(3, 3, 3));
        expect(store.objects.get(copy)!.body).toEqual(png(3, 3, 3));
        // 手元で消した: 相手でも基準の版を示して消し（ゴミ箱へ）、もう 1 台は OS のゴミ箱へ
        expect(store.calls).toContain(`remove gone.md ${goneRevision}`);
        expect(store.trashed.map((x) => x.relPath)).toEqual(['gone.md']);
        expect(store.objects.has('gone.md')).toBe(false);
        expect(r).toMatchObject({ merged: 1, keptBoth: 2, deleted: 1, downloaded: 2 });
        expect(r.keptBothFiles.sort()).toEqual(['clash.md', 'images/pic.png']);
        expect(r.deletedFiles).toEqual(['gone.md']);
        const rb = (await b.sync()).result;
        expect(rb.deleted).toBe(1);
        expect(b.trashed).toEqual(['gone.md']);
        expect(b.files()).toEqual(a.files());
        // 次の同期は何もしない（基準が進んでいる）
        const again = (await a.sync()).result;
        expect(again.uploaded + again.downloaded + again.merged + again.deleted).toBe(0);
        // 基準は note と相手の場所の組ごと（S3 のバケットの名前に ':' は無いので、S3 の基準と重ならない）
        const bases = listSyncBases(a.baseRoot);
        expect(bases.map((x) => [x.bucket, x.prefix])).toEqual([['mem:folder-1', '']]);
        expect(a.manifest().established).toBe(true);
    });

    test('GDS-AC-1 共通の仕組み: 書く直前に相手の版が変わっていたら（条件付きの書き込みが断られた — SyncRemote.isChangedError）上書きせずに取り直して混ぜ直す', async () => {
        const { store, a } = await bothSynced({ 'r.md': 'one\ntwo\nthree\n' });
        a.write('r.md', 'one A\ntwo\nthree\n');
        let raced = false;
        store.beforeWrite = (rel, st) => {
            // 判定のあと・書く直前に、ほかの場所が同じファイルの別の所を書いた
            if (rel === 'r.md' && !raced) { raced = true; st.put('r.md', 'one\ntwo\nthree B\n'); }
        };
        const r = (await a.sync()).result;
        expect(raced).toBe(true);
        expect(store.text('r.md')).toBe('one A\ntwo\nthree B\n');
        expect(a.read('r.md')).toBe('one A\ntwo\nthree B\n');
        expect(r.merged).toBe(1);
        // 断られた書き込みのあとに取り直し（head）、読み直して混ぜ、読んだ版を条件に書いた
        const i = store.calls.indexOf('write r.md ifRevision');
        expect(i).toBeGreaterThanOrEqual(0);
        expect(store.calls.slice(i + 1)).toEqual(['stat r.md', 'readBuffer r.md', 'write r.md ifRevision']);
    });

    test('GDS-AC-1 共通の仕組み: 削除の止め方 — 相手の基準のファイルが全部消えた（フォルダを空にした）なら消す前に聞き、「そのまま」は決めるまで止め（基準の held）、「消す」で手元もゴミ箱へ', async () => {
        const files: Record<string, string> = {};
        for (let i = 0; i < 5; i++) files[`n${i}.md`] = `note ${i}\n`;
        const { store, a } = await bothSynced(files);
        store.objects.clear();   // どこかで相手のフォルダが空にされた
        const asked: Array<{ goneLocally: number; goneOnS3: number }> = [];
        const r1 = (await a.sync({ confirmDeletes: async (info) => { asked.push(info); return 'skip'; } })).result;
        expect(asked).toEqual([{ goneLocally: 0, goneOnS3: 5 }]);
        expect(r1.deletesDeclined).toBe(5);
        expect(a.files().length).toBe(5);
        expect(a.trashed).toEqual([]);
        expect(Object.values(a.manifest().files).every((e: any) => e.held === true)).toBe(true);
        // 決めるまで、次の同期も聞く
        const r2 = (await a.sync({ confirmDeletes: async (info) => { asked.push(info); return 'delete'; } })).result;
        expect(asked.length).toBe(2);
        expect(r2.deleted).toBe(5);
        expect(a.trashed.length).toBe(5);
    });

    test('GDS-AC-1 共通の仕組み: Remote Delete & Upload / Local Delete & Download も相手の口だけで動き（全消しは SyncRemote.removeAll — 相手のゴミ箱へ）、その結果で基準を作り直す', async () => {
        const store = new MemoryStore('folder-2');
        store.put('old.md', 'old\n');
        const a = new Machine('rdu', store), b = new Machine('ldd', store);
        a.write('x.md', 'x\n');
        a.write('images/y.png', Buffer.from([1, 2, 3]));
        const pa: SyncProgress[] = [];
        await remoteDeleteAndUploadNote(store.remote(), a.dir, (p) => pa.push(p), a.deps());
        expect(store.keys()).toEqual(['images/y.png', 'x.md']);
        expect(store.trashed.map((x) => x.relPath)).toEqual(['old.md']);
        expect(store.calls.filter((c) => c === 'removeAll').length).toBe(1);
        expect(pa[pa.length - 1]).toMatchObject({ phase: 'complete', message: 'Remote delete & upload complete.' });
        expect(a.manifest().established).toBe(true);
        // ほかの場所が足した
        store.put('z.md', 'from elsewhere\n');
        b.write('local-only.md', 'will be replaced\n');
        const pb: SyncProgress[] = [];
        const ldd = await localDeleteAndDownloadNote(store.remote(), b.dir, (p) => pb.push(p), b.deps());
        expect(ldd.downloaded).toBe(3);
        expect(b.files()).toEqual(['images/y.png', 'x.md', 'z.md']);
        expect(pb.map((p) => p.message)).toContain('Listing Memory files...');
        expect(pb.map((p) => p.message)).toContain('Downloading from Memory...');
        // 作り直した基準で、次の同期は何もしない
        const r = (await b.sync()).result;
        expect(r.uploaded + r.downloaded + r.merged + r.deleted).toBe(0);
        expect(r.usedBase).toBe(true);
    });

    test('GDS-AC-1 共通の仕組み: 自動同期の知らせと状態の文は、その note の同期先の文の鍵（AutoSyncHost.texts）で作る — S3 の入口（S3AutoSyncScheduler）は渡さなければ S3 の文', async () => {
        // 鍵の名前をそのまま返す t（どの鍵で文を作ったかを見る）
        const t = ((k: string) => `[${k}] {note}`) as (k: any) => string;
        const clock: AutoSyncClock = { now: () => 0, setTimeout: () => 1, clearTimeout: () => undefined };
        const run = (make: (host: Omit<AutoSyncHost, 'texts'>) => AutoSyncScheduler) => {
            const notices: AutoSyncNotice[] = [];
            const statuses: AutoSyncStatus[] = [];
            const s = make({
                settings: () => ({ enabled: true, delaySeconds: 30 }),
                bucketPath: () => 'mem:folder-1',
                watch: () => ({ dispose: () => undefined }),
                runAuto: async () => ({ status: 'ok' }),
                status: (_n, st) => statuses.push(st),
                notify: (_n, n) => notices.push(n),
                t,
                clock,
                noteLabel: () => 'shop',
                established: () => false,   // 同期の基準がまだ無い — 「最初の同期はボタンで」を知らせる
            });
            s.open('/notes/shop');
            const last = statuses[statuses.length - 1];
            s.dispose();
            return { notices, last };
        };
        // 共通の数え方は、host が渡した同期先の文の鍵で文を作る（S3 の文は持たない）
        const other: SyncTexts = { ...S3_SYNC_TEXTS, autoNeedsFirstSync: 'awsKeysIncomplete' };
        const withTexts = run((host) => new AutoSyncScheduler({ ...host, texts: () => other }));
        expect(withTexts.notices).toEqual([{ level: 'warning', text: '[awsKeysIncomplete] shop' }]);
        expect(withTexts.last).toEqual({ state: 'needs-manual', reason: '[awsKeysIncomplete] shop' });
        // S3 の入口は、文の鍵を渡さなければ S3 の文（前と同じ）
        const s3 = run((host) => new S3AutoSyncScheduler(host));
        expect(s3.notices).toEqual([{ level: 'warning', text: '[s3AutoSyncNeedsFirstSync] shop' }]);
        expect(s3.last).toEqual({ state: 'needs-manual', reason: '[s3AutoSyncNeedsFirstSync] shop' });
    });

    test('GDS-AC-1 共通の仕組み（sync-remote / sync-engine / sync-base / sync-merge / sync-newer-wins / sync-notices / sync-operations / sync-auto）は、たどって読み込むものに S3 の SDK・S3 の相手・S3 の入口を含まず、S3 の決まり（outline.note の s3BucketPath・S3 の文の鍵・自動同期の S3 の設定・If-Match）をコードに持たない（Drive の相手を足しても S3 に依らない）', () => {
        const SRC = path.resolve(__dirname, '../../src');
        const resolveRel = (from: string, spec: string): string | null => {
            const base = path.resolve(path.dirname(from), spec);
            for (const cand of [base, base + '.ts', base + '.js', path.join(base, 'index.ts'), path.join(base, 'index.js')]) {
                if (fs.existsSync(cand) && fs.statSync(cand).isFile()) return cand;
            }
            return null;
        };
        const seen = new Set<string>();
        const bare = new Set<string>();
        const visit = (file: string) => {
            if (seen.has(file)) return;
            seen.add(file);
            const code = fs.readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
            // import / export … from 'x'・import 'x'・import('x')・require('x')
            const re = /\b(?:import|export)\s[^;]*?\bfrom\s*['"]([^'"]+)['"]|\bimport\s*\(?\s*['"]([^'"]+)['"]|\brequire\(\s*['"]([^'"]+)['"]\s*\)/g;
            let m: RegExpExecArray | null;
            while ((m = re.exec(code)) !== null) {
                const spec = m[1] || m[2] || m[3];
                if (spec.startsWith('.')) {
                    const target = resolveRel(file, spec);
                    expect(target, `${path.relative(SRC, file)} → ${spec}`).not.toBeNull();
                    visit(target!);
                } else {
                    bare.add(spec);
                }
            }
        };
        const entries = ['sync-remote', 'sync-engine', 'sync-base', 'sync-merge', 'sync-newer-wins', 'sync-notices', 'sync-operations', 'sync-auto'];
        for (const e of entries) {
            const f = path.join(SRC, `${e}.ts`);
            expect(fs.existsSync(f), `src/${e}.ts`).toBe(true);
            visit(f);
        }
        const rel = Array.from(seen).map((f) => path.relative(SRC, f).split(path.sep).join('/')).sort();
        const s3Modules = ['shared/s3-sdk-client.ts', 'shared/aws-settings.ts', 's3-sync-remote.ts', 'notes-s3-sync.ts', 's3-per-file-sync.ts',
            's3-auto-sync.ts', 's3-sync-base.ts', 's3-sync-merge.ts', 'outliner-s3-sync-utils.ts'];
        for (const s3m of s3Modules) expect(rel, s3m).not.toContain(s3m);
        expect(Array.from(bare).filter((b) => b.startsWith('@aws-sdk/') || b === 'vscode')).toEqual([]);
        // S3 の決まり（outline.note の s3BucketPath・S3 の文の鍵・自動同期の S3 の設定・S3 の条件付きの書き込みのヘッダー）を共通の仕組みのコードに
        // 持たない（相手の入口が渡す）。コメントは見ない
        for (const f of entries.map((e) => path.join(SRC, `${e}.ts`))) {
            const code = fs.readFileSync(f, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').split('\n').map((l) => l.replace(/\/\/.*$/, '')).join('\n');
            expect(code, path.relative(SRC, f)).not.toMatch(/s3BucketPath|'s3(Sync|AutoSync)[A-Za-z]*'|IfMatch|IfNoneMatch|\bETag\b|\.fractal-trash\/<|getBucketVersioning/);
        }
        // 共通の仕組みは S3 の入口からも同じもの（写しでない）
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        expect(require('../../src/s3-per-file-sync').walkLocalDir).toBe(require('../../src/sync-engine').walkLocalDir);
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        expect(require('../../src/s3-sync-base').SyncBaseSession).toBe(require('../../src/sync-base').SyncBaseSession);
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        expect(require('../../src/s3-sync-merge').mergeFileContents).toBe(require('../../src/sync-merge').mergeFileContents);
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        expect(require('../../src/outliner-s3-sync-utils').decideSyncDirection).toBe(require('../../src/sync-newer-wins').decideSyncDirection);
        // S3 の入口の数え方は共通の数え方そのもの（文の鍵の既定を S3 の文にするだけ）
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        expect(require('../../src/s3-auto-sync').S3AutoSyncScheduler.prototype).toBeInstanceOf(require('../../src/sync-auto').AutoSyncScheduler);
    });
});

// ────────────────────────────────────────────────
// 2026-12-14 のレビュー（共通の仕組み — S3 と Drive で同じ Local Delete & Download・「同じノート」の同期）
// ────────────────────────────────────────────────

test.describe('GDS-AC-1 レビュー: Local Delete & Download は全部届いてから入れ替える・「同じノート」の最初の同期は混ぜる', () => {
    test('GDS-AC-1 Local Delete & Download の受け取りが途中で止まったら、手元のファイルも同期の基準も前のまま（受け取る一時フォルダも残さない）。止まらなければ入れ替えて基準を作り直す', async () => {
        const { store, b } = await bothSynced({ 'a.md': 'a\n', 'pages/p.md': '# P\n', 'outline.note': '{"version":1,"rootIds":[],"items":{}}' });
        b.write('mine.md', 'only here\n');
        const before = b.files();
        const baseBefore = JSON.stringify(b.manifest().files);
        store.put('a.md', 'a2\n');
        // 2 つ目のファイルの受け取りで切れる（ネット・Google の上限が続いた）
        const flaky = store.remote();
        const orig = flaky.readToFile.bind(flaky);
        let n = 0;
        (flaky as any).readToFile = async (rel: string, dest: string) => { if (++n === 2) throw new Error('fetch failed'); return orig(rel, dest); };
        await expect(localDeleteAndDownloadNote(flaky, b.dir, () => undefined, b.deps())).rejects.toThrow(/fetch failed/);
        expect(b.files()).toEqual(before);                                  // 手元は何も消えていない
        expect(b.read('mine.md')).toBe('only here\n');
        expect(JSON.stringify(b.manifest().files)).toBe(baseBefore);        // 基準も前のまま（空にしていない）
        expect(b.manifest().established).toBe(true);
        expect(fs.readdirSync(b.dir).filter((x) => x.startsWith('.fractal-sync-'))).toEqual([]);
        // 止まらなければ入れ替える（手元だけのファイルは消える — ユーザーが選んだ操作）
        const ok = await localDeleteAndDownloadNote(store.remote(), b.dir, () => undefined, b.deps());
        expect(ok.downloaded).toBe(3);
        expect(b.files()).toEqual(['a.md', 'outline.note', 'pages/p.md']);
        expect(b.read('a.md')).toBe('a2\n');
        expect(fs.readdirSync(b.dir).filter((x) => x.startsWith('.fractal-sync-'))).toEqual([]);
        const r = (await b.sync()).result;
        expect(r.uploaded + r.downloaded + r.merged + r.deleted).toBe(0);
    });

    test('GDS-AC-1 Local Delete & Download が落ちて残した一時フォルダ（.fractal-sync-<16 進>.tmp/）は、同期もツリーも数えず（送らない・「消した」にしない）、次の Local Delete & Download で消える', async () => {
        const { store, b } = await bothSynced({ 'a.md': 'a\n' });
        const left = path.join(b.dir, '.fractal-sync-0123456789abcdef.tmp');
        fs.mkdirSync(path.join(left, 'pages'), { recursive: true });
        fs.writeFileSync(path.join(left, 'pages', 'x.md'), 'half received\n');
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        const { isSyncExcluded, walkLocalDir } = require('../../src/sync-engine');
        expect(isSyncExcluded('.fractal-sync-0123456789abcdef.tmp/pages/x.md')).toBe(true);
        expect(isSyncExcluded('pages/.fractal-sync-0123456789abcdef.tmp')).toBe(true);
        expect(isSyncExcluded('pages/x.md')).toBe(false);
        expect(Array.from(walkLocalDir(b.dir).keys())).toEqual(['a.md']);
        const r = (await b.sync()).result;
        expect(r.uploaded).toBe(0);
        expect(store.keys()).toEqual(['a.md']);
        await localDeleteAndDownloadNote(store.remote(), b.dir, () => undefined, b.deps());
        expect(fs.existsSync(left)).toBe(false);
        expect(b.files()).toEqual(['a.md']);
    });

    test('GDS-AC-1 Local Delete & Download: 受け取る間に相手が変わったファイル（SyncRemote.isChangedError）は今の様子を取り直して受け取り直す。受け取る間に相手から消えたファイルは受け取らない', async () => {
        const { store, b } = await bothSynced({ 'a.md': 'a1\n', 'b.md': 'b1\n', 'c.md': 'c1\n' });
        const remote = store.remote();
        const orig = remote.readToFile.bind(remote);
        let changedOnce = false;
        (remote as any).readToFile = async (rel: string, dest: string) => {
            if (rel === 'a.md' && !changedOnce) {
                changedOnce = true;
                store.put('a.md', 'a2 from the other computer\n');           // ほかの端末の自動同期が書いた
                throw new MemoryRemoteConflict('a.md');                       // 受け取った中身が一覧の版と違った
            }
            if (rel === 'c.md') { store.objects.delete('c.md'); }              // 受け取る直前に消された
            return orig(rel, dest);
        };
        const out = await localDeleteAndDownloadNote(remote, b.dir, () => undefined, b.deps());
        expect(changedOnce).toBe(true);
        expect(b.read('a.md')).toBe('a2 from the other computer\n');
        expect(b.read('b.md')).toBe('b1\n');
        expect(b.read('c.md')).toBeNull();
        expect(out.downloaded).toBe(2);
        expect(store.calls.filter((c) => c === 'stat a.md').length).toBeGreaterThanOrEqual(1);
    });

    test('GDS-AC-1 「同じノート」（deps.sameNote）: 基準の無い最初の同期でも、両方にある同じ名前のファイルを newer-wins で上書きせずに混ぜる（md は共通の行を基準・outline.note は両方の項目）。何も消さない', async () => {
        const store = new MemoryStore('same-note');
        const a = new Machine('same-a', store), b = new Machine('same-b', store);
        a.write('meeting.md', '# Meeting\n\nfrom A\n');
        a.write('outline.note', JSON.stringify({ version: 1, rootIds: ['ma'], items: { ma: { type: 'file', id: 'ma', ext: 'md', title: 'A page' } } }));
        await a.sync();
        // B は同じノートを別に持っていた（同じ名前の md を B でも書いた・目次は B の項目）— B のほうが新しい
        b.write('meeting.md', '# Meeting\n\nfrom B\n');
        b.write('outline.note', JSON.stringify({ version: 1, rootIds: ['mb'], items: { mb: { type: 'file', id: 'mb', ext: 'md', title: 'B page' } } }));
        const r = (await b.sync({ sameNote: true })).result;
        expect(r.deleted).toBe(0);
        const md = b.read('meeting.md')!;
        expect(md).toContain('from A');
        expect(md).toContain('from B');
        expect(store.text('meeting.md')).toBe(md);
        const ledger = JSON.parse(b.read('outline.note')!);
        expect(Object.keys(ledger.items).sort()).toEqual(['ma', 'mb']);
        expect(JSON.parse(store.text('outline.note')!).items.ma.title).toBe('A page');
        expect(b.manifest().established).toBe(true);
        // sameNote が無ければ（今までの基準の無い最初の同期）— newer-wins で片方の版だけが残る（比べるため）
        const store2 = new MemoryStore('newer-wins');
        const c = new Machine('nw-a', store2), d = new Machine('nw-b', store2);
        c.write('meeting.md', '# Meeting\n\nfrom A\n');
        await c.sync();
        d.write('meeting.md', '# Meeting\n\nfrom B\n');
        await d.sync();
        const one = store2.text('meeting.md')!;
        expect(one.includes('from A') && one.includes('from B')).toBe(false);
        expect(d.read('meeting.md')).toBe(one);
    });
});

test.describe('GDS-AC-1 レビュー: Local Delete & Download の消す直前の確かめ・ゴミ箱へ', () => {
    test('GDS-AC-1 Local Delete & Download: 受け取りがそろったあと消す直前の確かめ（deps.beforeLocalDelete）が投げたら何も消さない。deps.replaceToTrash なら手元のものは消さずにゴミ箱へ（note の直下のもの — フォルダは中身ごと）', async () => {
        const { store, b } = await bothSynced({ 'a.md': 'a\n', 'pages/p.md': '# P\n' });
        b.write('mine.md', 'mine\n');
        const before = b.files();
        await expect(localDeleteAndDownloadNote(store.remote(), b.dir, () => undefined, b.deps({
            beforeLocalDelete: () => { throw new Error('not fresh any more'); },
        }))).rejects.toThrow(/not fresh any more/);
        expect(b.files()).toEqual(before);
        expect(fs.readdirSync(b.dir).filter((x) => x.startsWith('.fractal-sync-'))).toEqual([]);
        const trashedTop: string[] = [];
        await localDeleteAndDownloadNote(store.remote(), b.dir, () => undefined, b.deps({
            replaceToTrash: async (abs: string) => {
                trashedTop.push(path.basename(abs));
                fs.renameSync(abs, path.join(b.trashDir, `top-${path.basename(abs)}`));
            },
        }));
        expect(trashedTop.sort()).toEqual(['a.md', 'mine.md', 'pages']);
        expect(fs.readFileSync(path.join(b.trashDir, 'top-mine.md'), 'utf8')).toBe('mine\n');
        expect(b.files()).toEqual(['a.md', 'pages/p.md']);
    });
});
