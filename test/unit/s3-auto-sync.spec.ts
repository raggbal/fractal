/**
 * s3-auto-sync — S3 の自動同期（最後の変更から N 秒）と、削除の確かめを絞る（spec 20261211-1506-s3-auto-sync / ADR-0019）
 *
 * 本物の AWS には出ない: test/utils/fake-s3.ts のメモリの中の偽の S3 を s3Sync に注入する（配線の試験は S3Client.prototype.send を偽の S3 へ
 * 向け、HOME を一時フォルダにして同期の基準をそこに置く）。数え方は src/s3-auto-sync.ts の S3AutoSyncScheduler に偽の時計・偽の見張り・
 * 偽の同期を渡して確かめる。配線は本物の NotesEditorProvider を偽の vscode で開く（outliner-db-relations.spec.ts と同じ形の harness）。
 *
 * S3A-AC-1: オフなら何もしない。S3 の場所があって開いている note の変更で数え始め、変更のたびに数え直し、最後の変更から N 秒で 1 回
 *           （5〜3600・既定 30）。同時に 1 つ・途中の変更は終わってから・手動で取り消す。同期が書いたファイル・一時ファイルでは数えない。
 *           開いたときに 1 回。閉じるときは待たせない
 * S3A-AC-2: 背景の同期は画面を止めず（sync-lock を出さない）・開き直さず・聞かず、取り込んだ変更は外からの変更と同じ道で出る。途中で
 *           変わったファイル・保存していないファイルは飛ばす。削除は件数で確かめず（手動も自動も）、全部消えた・outline.note が消えたとき
 *           だけ手動はダイアログ・自動は消さずに知らせる（test/unit/s3-sync-merge.spec.ts の S3A-AC-2 も）
 * S3A-AC-3: ふだんの自動同期は知らせず、競合・消せなかった・消さずに止めたは 1 回、失敗は続く間 1 回だけで次の変更でまた試す。状態
 *           （あと N 秒・同期中・HH:MM に同期・失敗）の移り変わり（画面の文は test/specs/notes-s3-auto-sync.spec.ts）
 * S3A-AC-4: 設定 2 つが VS Code（package.json・7 つの言語の説明）とデスクトップ版の設定の画面に出る。README
 */
import { test, expect } from '@playwright/test';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as url from 'url';
import { S3Client } from '@aws-sdk/client-s3';
import { FakeS3 } from '../utils/fake-s3';
import { s3Sync, type S3SyncConfig, type S3SyncDeps } from '../../src/notes-s3-sync';
import { EventEmitter } from 'events';
import {
    S3AutoSyncScheduler,
    clampAutoSyncDelay,
    readAutoSyncSettings,
    dirtyDocumentRelPaths,
    autoSyncPathKey,
    isAutoSyncIgnoredPath,
    createFsWatch,
    type AutoSyncClock,
    type AutoSyncNotice,
    type AutoSyncOutcome,
    type AutoSyncRunContext,
    type AutoSyncStatus,
} from '../../src/s3-auto-sync';
import type { SyncDirectoryResult } from '../../src/s3-per-file-sync';
import { defaultSyncBaseRoot } from '../../src/s3-sync-base';
import { createS3 } from '../../src/shared/s3-sdk-client';
import { initLocale, t } from '../../src/i18n/messages';
import { buildSettingsSchema, checkSettingValue, findField } from '../../electron/src/main/settings-schema';

const ROOT = path.resolve(__dirname, '../..');
const SRC_PREFIX = path.join(ROOT, 'src') + path.sep;
const PREFIX = 'notes/';
const NOW = (): Date => new Date(2026, 11, 11, 15, 30, 0);

const tmpRoots: string[] = [];
function mkTmp(tag: string): string {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), `s3a-${tag}-`));
    tmpRoots.push(d);
    return d;
}

// 本物の AWS に出ない番人: 偽の S3 は自分の send を持つ。それ以外の S3Client が送ろうとしたら落とす（配線の試験だけ偽の S3 へ向ける）
const realSend = S3Client.prototype.send;
const guardSend = () => { throw new Error('a real AWS call was attempted in a unit test'); };
test.beforeAll(() => {
    (S3Client.prototype as any).send = guardSend;
    initLocale('en', 'en');
});
test.afterAll(() => {
    S3Client.prototype.send = realSend;
    for (const d of tmpRoots) fs.rmSync(d, { recursive: true, force: true });
});

const flush = async (n = 6): Promise<void> => { for (let i = 0; i < n; i++) await new Promise((r) => setImmediate(r)); };
const readJson = (p: string) => JSON.parse(fs.readFileSync(p, 'utf8'));
function put(p: string, content: string | Buffer): void {
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, content);
}

// ────────────────────────────────────────────────
// 数え方の偽物（時計・見張り・同期）
// ────────────────────────────────────────────────

class FakeClock implements AutoSyncClock {
    t = Date.UTC(2026, 11, 11, 6, 0, 0);
    timers: Array<{ id: number; at: number; fn: () => void }> = [];
    private seq = 0;
    now(): number { return this.t; }
    setTimeout(fn: () => void, ms: number): unknown {
        const id = ++this.seq;
        this.timers.push({ id, at: this.t + ms, fn });
        return id;
    }
    clearTimeout(h: unknown): void { this.timers = this.timers.filter((x) => x.id !== h); }
    async advance(ms: number): Promise<void> {
        const end = this.t + ms;
        for (;;) {
            this.timers.sort((a, b) => a.at - b.at);
            const next = this.timers[0];
            if (!next || next.at > end) break;
            this.timers.shift();
            this.t = next.at;
            next.fn();
            await flush();
        }
        this.t = end;
        await flush();
    }
}

function emptyResult(over: Partial<SyncDirectoryResult> = {}): SyncDirectoryResult {
    return {
        uploaded: 0, downloaded: 0, skipped: 0, merged: 0, keptBoth: 0, deleted: 0, deleteFailed: 0, keptBothFiles: [], deleteFailedFiles: [],
        trashedKeys: [], usedBase: true, unsafeSkipped: [], caseSkipped: [], unreadableSkipped: [], busySkipped: [], deletedFiles: [],
        deletesDeclined: 0, deferredSkipped: [], ...over,
    };
}
const OK: AutoSyncOutcome = { status: 'ok', result: emptyResult() };

interface Run { note: string; ctx: AutoSyncRunContext; resolve: (o: AutoSyncOutcome) => void }

function makeScheduler(opts: { enabled?: boolean; delay?: number; bucket?: string | null; autoOk?: boolean; established?: (note: string, bucketPath: string) => boolean } = {}) {
    const clock = new FakeClock();
    const h = {
        settings: { enabled: opts.enabled ?? true, delaySeconds: opts.delay ?? 30 },
        bucket: (opts.bucket === undefined ? 'test-bucket/notes' : opts.bucket) as string | null,
        watchers: new Map<string, (rel: string | null) => void>(),
        watchCalls: 0,
        disposed: 0,
        runs: [] as Run[],
        statuses: [] as Array<{ note: string; st: AutoSyncStatus }>,
        notices: [] as Array<{ note: string; n: AutoSyncNotice }>,
        autoOk: !!opts.autoOk,
        active: 0,
    };
    const scheduler = new S3AutoSyncScheduler({
        settings: () => ({ ...h.settings }),
        bucketPath: () => h.bucket,
        watch: (note, cb) => {
            h.watchCalls++;
            h.watchers.set(note, cb);
            return { dispose: () => { h.disposed++; if (h.watchers.get(note) === cb) h.watchers.delete(note); } };
        },
        runAuto: (note, ctx) => new Promise<AutoSyncOutcome>((resolve) => {
            h.active++;
            const done = (o: AutoSyncOutcome) => { h.active--; resolve(o); };
            h.runs.push({ note, ctx, resolve: done });
            if (h.autoOk) done(OK);
        }),
        status: (note, st) => { h.statuses.push({ note, st }); },
        notify: (note, n) => { h.notices.push({ note, n }); },
        t,
        clock,
        established: opts.established,
    });
    const emit = (note: string, rel: string | null) => {
        const cb = h.watchers.get(note);
        if (!cb) throw new Error('not watched: ' + note);
        cb(rel);
    };
    const last = (note: string): AutoSyncStatus | null => {
        const xs = h.statuses.filter((s) => s.note === note);
        return xs.length ? xs[xs.length - 1].st : null;
    };
    return { h, clock, scheduler, emit, last };
}

// ────────────────────────────────────────────────
// 2 台のマシン（偽の S3 を挟む — s3-sync-merge.spec.ts と同じ形）
// ────────────────────────────────────────────────

class Machine {
    readonly dir: string;
    readonly baseRoot: string;
    readonly trashDir: string;
    readonly trashed: string[] = [];
    private tick = 0;

    constructor(readonly name: string, readonly fake: FakeS3, baseRoot?: string) {
        const root = mkTmp(name);
        this.dir = path.join(root, 'note');
        fs.mkdirSync(this.dir);
        this.baseRoot = baseRoot || path.join(root, 'home', '.fractal', 'sync-base');
        this.trashDir = path.join(root, 'trash');
        fs.mkdirSync(this.trashDir);
    }

    config(): S3SyncConfig {
        return { bucketPath: `${this.fake.bucket}/notes`, localPath: this.dir, accessKeyId: 'AKIAFAKE', secretAccessKey: 'fake-secret', region: 'us-east-1' };
    }

    /** 書く（mtime は毎回違う値 — 同じ大きさの書き換えも「変えた」になる） */
    write(rel: string, content: string | Buffer): void {
        const p = path.join(this.dir, rel);
        put(p, content);
        const when = new Date(Date.UTC(2026, 11, 10) + (++this.tick) * 1000);
        fs.utimesSync(p, when, when);
    }

    read(rel: string): string | null {
        try { return fs.readFileSync(path.join(this.dir, rel), 'utf8'); } catch { return null; }
    }

    exists(rel: string): boolean { return fs.existsSync(path.join(this.dir, rel)); }

    remove(rel: string): void { fs.rmSync(path.join(this.dir, rel)); }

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
                fs.renameSync(abs, path.join(this.trashDir, `${this.trashed.length}-${path.basename(abs)}`));
                this.trashed.push(path.relative(this.dir, abs).split(path.sep).join('/'));
            },
            ...extra,
        };
    }

    async sync(extra: Partial<S3SyncDeps> = {}): Promise<SyncDirectoryResult> {
        return s3Sync(this.config(), () => undefined, this.deps(extra));
    }
}

// ────────────────────────────────────────────────
// S3A-AC-1 数え方
// ────────────────────────────────────────────────

test.describe('S3A-AC-1 数え方（最後の変更から N 秒・同時に 1 つ・開いたとき・閉じるとき）', () => {
    test('S3A-AC-1 オフなら何もしない（見張らない・数えない・開いたときも同期しない・状態も出さない）。オンにしたら次の変更から数える', async () => {
        const { h, clock, scheduler, emit, last } = makeScheduler({ enabled: false });
        const note = mkTmp('off');
        scheduler.open(note);
        await flush();
        expect(h.watchCalls).toBe(0);
        expect(h.runs).toEqual([]);
        expect(last(note)).toEqual({ state: 'off' });
        expect(scheduler.statusOf(note)).toEqual({ state: 'off' });
        // 手動の同期は今までどおり走る（状態は出さない）
        let manualRan = 0;
        await scheduler.runManual(note, async (ctx) => { manualRan++; expect(ctx.kind).toBe('manual'); return OK; });
        expect(manualRan).toBe(1);
        expect(h.statuses.filter((s) => s.note === note).every((s) => s.st.state === 'off')).toBe(true);
        await clock.advance(3_600_000);
        expect(h.runs).toEqual([]);
        // オンにすると見張り始める（すぐには同期しない — 次の変更から数える）
        h.settings.enabled = true;
        scheduler.refresh();
        expect(h.watchCalls).toBe(1);
        expect(h.runs).toEqual([]);
        emit(note, 'a.md');
        expect(last(note)).toEqual({ state: 'pending', remainingMs: 30_000 });
        // オフに戻すと、待っている同期を取り消して見張りをやめ、状態を消す
        h.settings.enabled = false;
        scheduler.refresh();
        expect(h.disposed).toBe(1);
        expect(clock.timers).toEqual([]);
        expect(last(note)).toEqual({ state: 'off' });
        await clock.advance(3_600_000);
        expect(h.runs).toEqual([]);
    });

    test('S3A-AC-1 S3 の場所の無い note・開いていない note は数えない（場所を保存したら数え始める）', async () => {
        const { h, clock, scheduler, emit, last } = makeScheduler({ bucket: null });
        const note = mkTmp('nobucket');
        scheduler.open(note);
        await flush();
        expect(h.runs).toEqual([]);   // 開いたときの同期もしない
        expect(last(note)).toEqual({ state: 'off' });
        emit(note, 'a.md');
        expect(clock.timers).toEqual([]);
        await clock.advance(120_000);
        expect(h.runs).toEqual([]);
        // Tools タブで S3 のパスを保存した（outline.note が変わった）→ 数え始める
        h.bucket = 'test-bucket/notes';
        emit(note, 'outline.note');
        expect(last(note)).toEqual({ state: 'pending', remainingMs: 30_000 });
        await clock.advance(30_000);
        expect(h.runs.map((r) => r.ctx.kind)).toEqual(['change']);
        expect(h.runs[0].ctx.bucketPath).toBe('test-bucket/notes');
        h.runs[0].resolve(OK);
        await flush();
        // 閉じた note は数えない（見張りは外れ、前の受け口に来ても何もしない）
        const stale = h.watchers.get(note)!;
        scheduler.close(note);
        expect(h.watchers.has(note)).toBe(false);
        stale('b.md');
        stale(null);
        expect(clock.timers).toEqual([]);
        await clock.advance(120_000);
        expect(h.runs.length).toBe(1);
    });

    test('S3A-AC-1 開いたら 1 回同期し、そのあとは変更のたびに数え直して最後の変更から N 秒で 1 回だけ同期する', async () => {
        const { h, clock, scheduler, emit, last } = makeScheduler();
        const note = mkTmp('debounce');
        scheduler.open(note);
        expect(h.runs.map((r) => r.ctx.kind)).toEqual(['open']);   // D3: 開いたとき（ほかの端末の変更を取り込む）
        expect(h.runs[0].ctx.bucketPath).toBe('test-bucket/notes');
        expect(last(note)).toEqual({ state: 'syncing' });
        h.runs[0].resolve(OK);
        await flush();
        expect(last(note)).toEqual({ state: 'synced', at: clock.now() });
        emit(note, 'a.md');
        expect(last(note)).toEqual({ state: 'pending', remainingMs: 30_000 });
        await clock.advance(10_000);
        emit(note, 'images/b.png');
        expect(last(note)).toEqual({ state: 'pending', remainingMs: 30_000 });   // 数え直した
        expect(clock.timers.length).toBe(1);
        await clock.advance(29_999);
        expect(h.runs.length).toBe(1);
        await clock.advance(1);
        expect(h.runs.map((r) => r.ctx.kind)).toEqual(['open', 'change']);
        h.runs[1].resolve(OK);
        await flush();
        await clock.advance(3_600_000);
        expect(h.runs.length).toBe(2);   // 1 回だけ
        // 名前の分からない知らせ（OS が名前を付けなかった）も変更として数える
        emit(note, null);
        expect(clock.timers.length).toBe(1);
    });

    test('S3A-AC-1 秒数は 5〜3600 に収め、数でない値は既定の 30。設定を変えたら次の数え始めから使う', async () => {
        expect(clampAutoSyncDelay(30)).toBe(30);
        expect(clampAutoSyncDelay(2)).toBe(5);
        expect(clampAutoSyncDelay(0)).toBe(5);
        expect(clampAutoSyncDelay(-10)).toBe(5);
        expect(clampAutoSyncDelay(99999)).toBe(3600);
        expect(clampAutoSyncDelay(Infinity)).toBe(3600);
        expect(clampAutoSyncDelay(12.4)).toBe(12);
        expect(clampAutoSyncDelay('45')).toBe(45);
        for (const bad of ['abc', '', '  ', null, undefined, NaN, {}, true]) expect(clampAutoSyncDelay(bad), String(bad)).toBe(30);
        const cfg = (o: Record<string, unknown>) => (k: string) => o[k];
        expect(readAutoSyncSettings(cfg({}))).toEqual({ enabled: false, delaySeconds: 30 });   // 既定オフ・30 秒
        expect(readAutoSyncSettings(cfg({ s3AutoSync: true, s3AutoSyncDelay: 1 }))).toEqual({ enabled: true, delaySeconds: 5 });
        expect(readAutoSyncSettings(cfg({ s3AutoSync: 'true', s3AutoSyncDelay: 'x' }))).toEqual({ enabled: false, delaySeconds: 30 });
        expect(readAutoSyncSettings(cfg({ s3AutoSync: true, s3AutoSyncDelay: 7200 }))).toEqual({ enabled: true, delaySeconds: 3600 });

        // 範囲の外の設定（1 秒）は 5 秒で数える。待っている間に変えても今の数えはそのまま、次の数え始めから新しい秒数
        const { h, clock, scheduler, emit } = makeScheduler({ delay: 1, autoOk: true });
        const note = mkTmp('delay');
        scheduler.open(note);
        await flush();
        expect(h.runs.length).toBe(1);
        emit(note, 'a.md');
        h.settings.delaySeconds = 3600;
        scheduler.refresh();
        await clock.advance(4_999);
        expect(h.runs.length).toBe(1);
        await clock.advance(1);
        expect(h.runs.length).toBe(2);
        emit(note, 'a.md');
        await clock.advance(3_599_999);
        expect(h.runs.length).toBe(2);
        await clock.advance(1);
        expect(h.runs.length).toBe(3);
    });

    test('S3A-AC-1 同期は同時に 1 つ（手動とも）。途中の変更は終わってから数え直し、手動の同期を押したら待っている自動同期は取り消す', async () => {
        const { h, clock, scheduler, emit, last } = makeScheduler();
        const note = mkTmp('single');
        scheduler.open(note);   // 開いたときの同期（終わらせずにおく）
        expect(h.runs.length).toBe(1);
        emit(note, 'a.md');     // 同期の途中の変更 — 今は数え始めない
        expect(clock.timers).toEqual([]);
        const manual: Array<{ ctx: AutoSyncRunContext; resolve: (o: AutoSyncOutcome) => void }> = [];
        let overlap = false;
        const manualDone = scheduler.runManual(note, (ctx) => new Promise<AutoSyncOutcome>((resolve) => {
            if (h.active > 0) overlap = true;
            manual.push({ ctx, resolve });
        }));
        await flush();
        expect(manual.length).toBe(0);   // 走っている同期が終わるまで待つ
        h.runs[0].resolve(OK);
        await flush();
        expect(manual.length).toBe(1);   // 終わってから手動の同期（途中の変更 a.md もこれが送る — 自動の数えは始めない）
        expect(manual[0].ctx.kind).toBe('manual');
        expect(clock.timers).toEqual([]);
        expect(last(note)).toEqual({ state: 'syncing' });
        emit(note, 'b.md');              // 手動の同期の途中の変更
        await clock.advance(120_000);
        expect(h.runs.length).toBe(1);   // 手動の同期の途中は自動同期を始めない
        manual[0].resolve(OK);
        await manualDone;
        expect(last(note)).toEqual({ state: 'pending', remainingMs: 30_000 });   // 終わってからもう一度数え始めた
        // 待っている自動同期は、手動の同期を押したら取り消す（手動の同期が送る）
        let ran = 0;
        const manual2 = scheduler.runManual(note, async () => { ran++; return OK; });
        expect(clock.timers).toEqual([]);
        await manual2;
        expect(ran).toBe(1);
        await clock.advance(3_600_000);
        expect(h.runs.length).toBe(1);
        expect(overlap).toBe(false);
        expect(last(note)).toEqual({ state: 'synced', at: clock.now() - 3_600_000 });
        // ほかのウィンドウ・アプリが同じ note を同期していた（busy）— 知らせずに N 秒あとにもう一度
        emit(note, 'c.md');
        await clock.advance(30_000);
        expect(h.runs.length).toBe(2);
        h.runs[1].resolve({ status: 'busy' });
        await flush();
        expect(h.notices).toEqual([]);
        expect(last(note)).toEqual({ state: 'pending', remainingMs: 30_000 });
        await clock.advance(30_000);
        expect(h.runs.length).toBe(3);
    });

    test('S3A-AC-1 同期が書いたファイル・一時ファイル・.DS_Store・フォルダでは数え始めない（同期がくり返し続かない）', async () => {
        const { h, clock, scheduler, emit } = makeScheduler();
        const note = mkTmp('own');
        fs.mkdirSync(path.join(note, 'images'));
        put(path.join(note, 'gone.md'), 'g\n');
        scheduler.open(note);
        const run = h.runs[0];
        // 同期が書いた（受け取った・混ぜた・競合の写し）・消した（ゴミ箱へ）ファイル — 書いた直後に知らせる（s3Sync の onLocalWrite）
        put(path.join(note, 'a.md'), 'from S3\n');
        run.ctx.recordLocalWrite('a.md');
        put(path.join(note, 'images', 'x (conflict 2026-12-11 1500).png'), 'png');
        run.ctx.recordLocalWrite('images/x (conflict 2026-12-11 1500).png');
        fs.rmSync(path.join(note, 'gone.md'));
        run.ctx.recordLocalWrite('gone.md');
        // そのはね返りの知らせ（同期の途中に来る）と、同期しないもの・フォルダの知らせ
        const noise = ['a.md', 'images/x (conflict 2026-12-11 1500).png', 'gone.md', '.fractal-sync-0a1b2c3d4e5f.tmp', 'images/.fractal-sync-abc123.tmp',
            '.outline.note.tmp-123-abc12', '.DS_Store', 'images/.DS_Store', 'Thumbs.db', 'desktop.ini', '.fractal-trash/2026-12-11/old.md', '.fractal-trash', 'images', ''];
        for (const rel of noise) emit(note, rel);
        run.resolve(OK);
        await flush();
        expect(clock.timers).toEqual([]);   // 終わってからも数え始めない
        // 遅れて来たはね返りも数えない
        for (const rel of noise) emit(note, rel);
        expect(clock.timers).toEqual([]);
        await clock.advance(120_000);
        expect(h.runs.length).toBe(1);
        for (const rel of ['.fractal-sync-0a1b2c3d4e5f.tmp', '.outline.note.tmp-123-abc12', 'x/.DS_Store', '.fractal-trash/a.md', '']) {
            expect(isAutoSyncIgnoredPath(rel), rel).toBe(true);
        }
        for (const rel of ['a.md', 'outline.note', 'images/p.png', 'files/.hidden.md']) expect(isAutoSyncIgnoredPath(rel), rel).toBe(false);
        // 同期のあとに使う人が変えた・消したものは数える
        put(path.join(note, 'a.md'), 'from S3\nmy edit\n');
        emit(note, 'a.md');
        expect(clock.timers.length).toBe(1);
        await clock.advance(30_000);
        expect(h.runs.length).toBe(2);
        // 同期の途中に使う人が変えたもの（同期が書いたあとにまた変えた）は、終わってから数え直す
        put(path.join(note, 'b.md'), 'b from S3\n');
        h.runs[1].ctx.recordLocalWrite('b.md');
        put(path.join(note, 'b.md'), 'b from S3\nand my edit right after\n');
        emit(note, 'b.md');
        h.runs[1].resolve(OK);
        await flush();
        expect(clock.timers.length).toBe(1);
    });

    test('S3A-AC-1 閉じるときは待たせない（待っていた同期は取り消し、次に開いたときの同期で送る。走っている同期は終わるまで続ける）', async () => {
        const { h, clock, scheduler, emit, last } = makeScheduler();
        const note = mkTmp('close');
        scheduler.open(note);
        h.runs[0].resolve(OK);
        await flush();
        emit(note, 'a.md');
        expect(clock.timers.length).toBe(1);
        const ret = scheduler.close(note);   // 同期を待たずに返る
        expect(ret).toBeUndefined();
        expect(clock.timers).toEqual([]);
        expect(h.watchers.has(note)).toBe(false);
        await clock.advance(3_600_000);
        expect(h.runs.length).toBe(1);
        // 次に開いたとき — 待っていた変更を送る同期
        scheduler.open(note);
        expect(h.runs.map((r) => r.ctx.kind)).toEqual(['open', 'open']);
        // 走っている同期の途中で閉じても待たせない（閉じた画面には状態を出さない）
        const before = h.statuses.length;
        scheduler.close(note);
        // まだ走っている間に開き直した — 同時には走らせず、終わってから数える
        scheduler.open(note);
        expect(h.runs.length).toBe(2);
        const afterReopen = h.statuses.length;
        expect(afterReopen).toBeGreaterThanOrEqual(before);
        h.runs[1].resolve(OK);
        await flush();
        expect(last(note)).toEqual({ state: 'pending', remainingMs: 30_000 });
        await clock.advance(30_000);
        expect(h.runs.map((r) => r.ctx.kind)).toEqual(['open', 'open', 'change']);
        h.runs[2].resolve(OK);
        await flush();
        // 走っている同期の途中で閉じたまま: 終わっても状態を出さず、数え始めない
        emit(note, 'z.md');
        await clock.advance(30_000);
        expect(h.runs.length).toBe(4);
        scheduler.close(note);
        const closedAt = h.statuses.length;
        h.runs[3].resolve(OK);
        await flush();
        expect(h.statuses.length).toBe(closedAt);
        expect(clock.timers).toEqual([]);
    });
});

// ────────────────────────────────────────────────
// S3A-AC-1 2026-12-11 のレビューで足したもの（数え方）
// ────────────────────────────────────────────────

test.describe('S3A-AC-1 レビュー（数え方）: 基準の無い場所・フォルダの知らせ・手動の同期を待つ間に閉じた・送らずに終わった手動の同期', () => {
    test('S3A-AC-1 同期の基準がまだ無い note・場所では自動同期しない（開いたときも・変更でも）— 状態「最初の同期はボタンで」と 1 回の知らせ。最初の同期（ボタン）のあとから数える。場所が変わればまた確かめる', async () => {
        let established = false;
        const { h, clock, scheduler, emit, last } = makeScheduler({ established: () => established });
        const note = mkTmp('first-sync');
        scheduler.open(note);
        await flush();
        expect(h.runs).toEqual([]);   // 開いたときの同期もしない（基準が無い同期は newer-wins — 作ったばかりの骨組みで S3 を上書きする）
        expect(last(note)!.state).toBe('needs-manual');
        expect(h.notices.length).toBe(1);
        expect(h.notices[0].n.level).toBe('warning');
        expect(h.notices[0].n.text).toContain('first sync');
        emit(note, 'a.md');
        emit(note, 'outline.note');   // パスを保存し直した（同じ場所）
        expect(clock.timers).toEqual([]);
        await clock.advance(3_600_000);
        expect(h.runs).toEqual([]);
        expect(h.notices.length).toBe(1);   // 1 回だけ
        expect(last(note)!.state).toBe('needs-manual');
        // 最初の同期（ボタン）— そのあとは数える
        await scheduler.runManual(note, async () => { established = true; return OK; });
        expect(last(note)).toEqual({ state: 'synced', at: clock.now() });
        emit(note, 'a.md');
        await clock.advance(30_000);
        expect(h.runs.map((r) => r.ctx.kind)).toEqual(['change']);
        h.runs[0].resolve(OK);
        await flush();
        // 保存してある場所が変わった（同期で受け取った outline.note の s3BucketPath が別の場所）— その場所の基準が無ければ、また止めて知らせる
        established = false;
        h.bucket = 'test-bucket/other';
        emit(note, 'outline.note');
        await clock.advance(30_000);
        expect(h.runs.length).toBe(1);
        expect(last(note)!.state).toBe('needs-manual');
        expect(h.notices.length).toBe(2);
        // ほかのウィンドウが最初の同期をした — 次の変更で確かめ直して数える
        established = true;
        emit(note, 'b.md');
        expect(clock.timers.length).toBe(1);
        await clock.advance(30_000);
        expect(h.runs.length).toBe(2);
        expect(h.runs[1].ctx.bucketPath).toBe('test-bucket/other');
    });

    test('S3A-AC-1 ファイルの入ったフォルダを note へ移した（フォルダの知らせ 1 つ）も数える。同期が中に書いたフォルダの知らせは数えない', async () => {
        const { h, clock, scheduler, emit } = makeScheduler();
        const note = mkTmp('dir-event');
        scheduler.open(note);
        // 開いたときの同期が images/ を作って画像を受け取った（フォルダの知らせも来る）
        fs.mkdirSync(path.join(note, 'images'));
        put(path.join(note, 'images', 'x.png'), 'png');
        h.runs[0].ctx.recordLocalWrite('images/x.png');
        emit(note, 'images');
        emit(note, 'images/x.png');
        h.runs[0].resolve(OK);
        await flush();
        expect(clock.timers).toEqual([]);
        emit(note, 'images');   // 遅れて来たはね返り
        expect(clock.timers).toEqual([]);
        // Finder・mv で画像 3 枚の入ったフォルダを移した（macOS の fs.watch はそのフォルダの知らせを 1 つ出すだけ）
        fs.mkdirSync(path.join(note, 'photos'));
        for (const n of ['1', '2', '3']) put(path.join(note, 'photos', `${n}.png`), n);
        emit(note, 'photos');
        expect(clock.timers.length).toBe(1);
        await clock.advance(30_000);
        expect(h.runs.map((r) => r.ctx.kind)).toEqual(['open', 'change']);
    });

    test('S3A-AC-1 自動同期の途中に押した手動の同期は「待っています」を出して待ち、待っている間に note を閉じたら走らせない（閉じた画面に送らない）', async () => {
        const { h, scheduler } = makeScheduler();
        const note = mkTmp('manual-close');
        scheduler.open(note);   // 開いたときの同期（終わらせずにおく）
        let ran = 0;
        let waited = 0;
        const p = scheduler.runManual(note, async () => { ran++; return OK; }, { onWait: () => { waited++; } });
        expect(waited).toBe(1);   // 画面に「自動同期が終わるのを待っています」
        scheduler.close(note);
        h.runs[0].resolve(OK);
        await p;
        expect(ran).toBe(0);
        // 開き直したら、また押せる（走っていなければ待たない）
        scheduler.open(note);
        h.runs[1].resolve(OK);
        await flush();
        await scheduler.runManual(note, async () => { ran++; return OK; }, { onWait: () => { waited++; } });
        expect(ran).toBe(1);
        expect(waited).toBe(1);
    });

    test('S3A-AC-1 手動の同期が送らずに終わったら（保存していない文書の確かめで止めた・失敗した）、取り消した自動同期の変更を数え直す。送れたら数え直さない', async () => {
        const { h, clock, scheduler, emit, last } = makeScheduler({ autoOk: true });
        const note = mkTmp('manual-cancel');
        scheduler.open(note);
        await flush();
        emit(note, 'a.md');
        expect(clock.timers.length).toBe(1);
        await scheduler.runManual(note, async () => ({ status: 'cancelled' }));
        expect(last(note)).toEqual({ state: 'pending', remainingMs: 30_000 });
        await clock.advance(30_000);
        expect(h.runs.map((r) => r.ctx.kind)).toEqual(['open', 'change']);
        emit(note, 'b.md');
        await scheduler.runManual(note, async () => ({ status: 'failed', reason: 'NoSuchBucket' }));
        expect(clock.timers.length).toBe(1);
        await clock.advance(30_000);
        expect(h.runs.length).toBe(3);
        emit(note, 'c.md');
        await scheduler.runManual(note, async () => OK);   // 送れた — 数え直さない
        expect(clock.timers).toEqual([]);
        await scheduler.runManual(note, async () => ({ status: 'cancelled' }));   // 待っている変更が無かった — 数えない
        expect(clock.timers).toEqual([]);
        // 自動同期の途中の変更を、待っていた手動の同期が送るはずだった — 手動が止めたら数え直す
        emit(note, 'd.md');
        await clock.advance(30_000);
        expect(h.runs.length).toBe(4);
        h.autoOk = false;
        emit(note, 'e.md');
        await clock.advance(30_000);
        const running = h.runs[4];
        emit(note, 'f.md');   // 自動同期の途中の変更
        const manual = scheduler.runManual(note, async () => ({ status: 'cancelled' }));
        running.resolve(OK);
        await manual;
        expect(last(note)).toEqual({ state: 'pending', remainingMs: 30_000 });
    });
});

// ────────────────────────────────────────────────
// S3A-AC-2 背景の同期（エンジン）
// ────────────────────────────────────────────────

test.describe('S3A-AC-2 背景の同期（エンジンの background・skip・onLocalWrite と削除の確かめ）', () => {
    test('S3A-AC-2 削除は件数で確かめない（手動も自動も同じエンジン — 20 件のうち 15 件を消しても確かめずに消す）', async () => {
        const fake = new FakeS3();
        const a = new Machine('del-a', fake);
        const b = new Machine('del-b', fake);
        for (let i = 0; i < 20; i++) a.write(`n${i}.md`, `note ${i}\n`);
        await a.sync();
        await b.sync();
        for (let i = 0; i < 15; i++) a.remove(`n${i}.md`);
        const asked: unknown[] = [];
        const r = await a.sync({ confirmDeletes: async (info) => { asked.push(info); return 'skip'; } });
        expect(asked).toEqual([]);
        expect(r.deleted).toBe(15);
        expect(r.deletesDeclined).toBe(0);
        // 消したものは S3 の同期のゴミ箱（.fractal-trash/ — バージョニングの無いバケット）に残る
        expect(fake.keys().filter((k) => !k.startsWith(PREFIX + '.fractal-trash/'))).toEqual(['n15.md', 'n16.md', 'n17.md', 'n18.md', 'n19.md'].map((k) => PREFIX + k));
        expect(fake.keys().filter((k) => k.startsWith(PREFIX + '.fractal-trash/')).length).toBe(15);
        // もう 1 台（自動同期 — 確かめられたら「そのまま」と答える）でも確かめずに、手元はゴミ箱へ
        const r2 = await b.sync({ background: true, confirmDeletes: async (info) => { asked.push(info); return 'skip'; } });
        expect(asked).toEqual([]);
        expect(r2.deleted).toBe(15);
        expect(b.trashed.length).toBe(15);
        expect(b.files()).toEqual(['n15.md', 'n16.md', 'n17.md', 'n18.md', 'n19.md']);
    });

    test('S3A-AC-2 片側で全部消えた・outline.note が消えたときだけ止める: 「そのまま」（自動同期の答え）なら消さず、ほかの変更は同期する', async () => {
        // S3 の prefix が空にされた（片側で全部消えた）。手元で書き換えた x.md は送る（消えた側へ写し戻す）
        const fake = new FakeS3();
        const a = new Machine('gone-a', fake);
        a.write('x.md', 'x\n');
        a.write('y.md', 'y\n');
        a.write('z.md', 'z\n');
        await a.sync();
        for (const k of fake.keys()) fake.objects.delete(k);
        a.write('x.md', 'x edited\n');
        const asked: Array<{ goneLocally: number; goneOnS3: number }> = [];
        const r = await a.sync({ background: true, confirmDeletes: async (info) => { asked.push(info); return 'skip'; } });
        expect(asked).toEqual([{ goneLocally: 0, goneOnS3: 2 }]);
        expect(r.deleted).toBe(0);
        expect(r.deletesDeclined).toBe(2);
        expect(a.trashed).toEqual([]);
        expect(a.files()).toEqual(['x.md', 'y.md', 'z.md']);
        expect(fake.text(PREFIX + 'x.md')).toBe('x edited\n');   // ほかの変更は同期した
        // outline.note が消えた（件数が少なくても）— 消さずに、ほかの変更は同期する
        const fake2 = new FakeS3();
        const c = new Machine('gone-c', fake2);
        const d = new Machine('gone-d', fake2);
        c.write('outline.note', '{"version":1,"rootIds":[],"items":{}}');
        c.write('p.md', 'p\n');
        c.write('q.md', 'q\n');
        await c.sync();
        await d.sync();
        c.remove('outline.note');
        c.write('p.md', 'p edited\n');
        let askedNote = 0;
        const r3 = await c.sync({ background: true, confirmDeletes: async () => { askedNote++; return 'skip'; } });
        expect(askedNote).toBe(1);
        expect(r3.deletesDeclined).toBe(1);
        expect(fake2.objects.has(PREFIX + 'outline.note')).toBe(true);
        expect(fake2.text(PREFIX + 'p.md')).toBe('p edited\n');
    });

    test('S3A-AC-2 自動同期（background）: 同期の途中で手元が変わったファイルは書かずに次へ回す（上書きしない・消さない）', async () => {
        const fake = new FakeS3();
        const a = new Machine('busy-a', fake);
        const b = new Machine('busy-b', fake);
        a.write('w.md', 'w1\nw2\nw3\nw4\nw5\n');
        a.write('x.md', 'x\n');
        a.write('y.md', 'y\n');
        await a.sync();
        await b.sync();
        b.write('w.md', 'w1\nw2\nw3 B\nw4\nw5\n');
        b.write('x.md', 'x by B\n');
        b.remove('y.md');
        await b.sync();   // S3: w.md・x.md は B が変えた・y.md は B が消した
        a.write('w.md', 'w1 A\nw2\nw3\nw4\nw5\n');   // w.md は両方が変えた（混ぜる）
        // A で使う人が書いている: A の同期が x.md を受け取っている間に x.md・y.md を、混ぜた w.md を S3 へ送っている間に w.md を書き換えた
        const fired = new Set<string>();
        fake.beforeSend = (name, input) => {
            const key = String(input.Key || '');
            if (name === 'GetObjectCommand' && key === PREFIX + 'x.md' && !fired.has('x')) {
                fired.add('x');
                a.write('x.md', 'x by A user\n');
                a.write('y.md', 'y by A user\n');
            }
            if (name === 'PutObjectCommand' && key === PREFIX + 'w.md' && !fired.has('w')) {
                fired.add('w');
                a.write('w.md', 'w1 A\nw2\nw3\nw4\nw5 A user\n');
            }
        };
        const r = await a.sync({ background: true });
        fake.beforeSend = null;
        expect([...fired].sort()).toEqual(['w', 'x']);
        expect(r.busySkipped.slice().sort()).toEqual(['w.md', 'x.md', 'y.md']);
        expect(a.read('x.md')).toBe('x by A user\n');                // 上書きしない
        expect(a.read('y.md')).toBe('y by A user\n');                // 消さない
        expect(a.read('w.md')).toBe('w1 A\nw2\nw3\nw4\nw5 A user\n');    // 混ぜた版でも上書きしない（S3 へは混ぜた版を送った）
        expect(fake.text(PREFIX + 'w.md')).toBe('w1 A\nw2\nw3 B\nw4\nw5\n');
        expect(a.trashed).toEqual([]);
        expect(fake.text(PREFIX + 'x.md')).toBe('x by B\n');
        expect(fake.objects.has(PREFIX + 'y.md')).toBe(false);
        // その変更で始まる次の同期は、基準（進めていない）から両方の変更を混ぜる
        const r2 = await a.sync({ background: true });
        expect(r2.busySkipped).toEqual([]);
        expect(a.read('x.md')).toContain('x by A user');
        expect(a.read('x.md')).toContain('x by B');
        expect(fake.text(PREFIX + 'y.md')).toBe('y by A user\n');   // 片方が消し、もう片方が変えた — 残して送る
        expect(a.read('w.md')).toBe('w1 A\nw2\nw3 B\nw4\nw5 A user\n');
        expect(fake.text(PREFIX + 'w.md')).toBe('w1 A\nw2\nw3 B\nw4\nw5 A user\n');
    });

    test('S3A-AC-2 自動同期: VS Code のエディタで保存していない文書は送らない・受け取らない・消さない（聞かない）— 保存されたら次の同期で混ぜる', async () => {
        const fake = new FakeS3();
        const a = new Machine('dirty-a', fake);
        const b = new Machine('dirty-b', fake);
        a.write('d.md', 'd\n');
        a.write('e.md', 'e\n');
        a.write('f.md', 'f\n');
        await a.sync();
        await b.sync();
        b.write('d.md', 'd by B\n');
        b.write('e.md', 'e by B\n');
        b.remove('f.md');
        await b.sync();
        a.write('d.md', 'd saved by A before\n');
        const uri = (p: string, scheme = 'file') => ({ fsPath: p, scheme });
        const dirty = dirtyDocumentRelPaths(a.dir, [
            { isDirty: true, uri: uri(path.join(a.dir, 'd.md')) },
            { isDirty: true, uri: uri(path.join(a.dir, 'f.md')) },
            { isDirty: false, uri: uri(path.join(a.dir, 'e.md')) },          // 保存してある
            { isDirty: true, uri: uri(path.join(os.tmpdir(), 'outside.md')) }, // note の外
            { isDirty: true, uri: uri(path.join(a.dir, 'u.md'), 'untitled') }, // ファイルでない
        ]);
        expect([...dirty].sort()).toEqual([autoSyncPathKey('d.md'), autoSyncPathKey('f.md')]);
        expect(autoSyncPathKey('A/Ｂ.md', 'darwin')).toBe('a/ｂ.md');
        expect(autoSyncPathKey('A/B.md', 'linux')).toBe('A/B.md');
        const r = await a.sync({ background: true, skip: (rel) => dirty.has(autoSyncPathKey(rel)) });
        expect(r.deferredSkipped.slice().sort()).toEqual(['d.md', 'f.md']);
        expect(a.read('d.md')).toBe('d saved by A before\n');   // 受け取らない（上書きしない）
        expect(fake.text(PREFIX + 'd.md')).toBe('d by B\n');      // 送らない
        expect(a.exists('f.md')).toBe(true);                      // 消さない
        expect(a.read('e.md')).toBe('e by B\n');                  // ほかのファイルは同期する
        // 保存されたら（次の同期で）混ぜる
        const r2 = await a.sync({ background: true });
        expect(r2.deferredSkipped).toEqual([]);
        expect(a.read('d.md')).toContain('d saved by A before');
        expect(a.read('d.md')).toContain('d by B');
        expect(a.exists('f.md')).toBe(false);
    });

    test('S3A-AC-2 同期が手元に書いた・消したファイルを知らせる（受け取った・混ぜた・競合の写し・ゴミ箱へ — 送っただけのものは入らない）', async () => {
        const fake = new FakeS3();
        const a = new Machine('write-a', fake);
        const b = new Machine('write-b', fake);
        a.write('m.md', 'line1\nline2\nline3\n');
        a.write('img.png', Buffer.from('A0'));
        a.write('old.md', 'o\n');
        a.write('keep.md', 'k\n');
        await a.sync();
        await b.sync();
        b.write('m.md', 'line1 B\nline2\nline3\n');
        b.write('img.png', Buffer.from('B1'));
        b.remove('old.md');
        b.write('new.md', 'n\n');
        await b.sync();
        a.write('m.md', 'line1\nline2\nline3 A\n');
        a.write('img.png', Buffer.from('A1'));
        a.write('up.md', 'only here\n');
        const written: string[] = [];
        const r = await a.sync({ background: true, onLocalWrite: (rel) => written.push(rel) });
        expect(r.merged).toBe(1);
        expect(r.keptBoth).toBe(1);
        const copy = a.files().find((f) => f.startsWith('img (conflict'))!;
        expect(copy).toBeTruthy();
        expect(written.slice().sort()).toEqual(['img.png', copy, 'm.md', 'new.md', 'old.md'].sort());
        expect(fake.text(PREFIX + 'up.md')).toBe('only here\n');
    });
});

// ────────────────────────────────────────────────
// S3A-AC-2 2026-12-11 のレビューで足したもの（エンジン）
// ────────────────────────────────────────────────

/** md の項目だけの台帳（outline.note） */
function ledgerOf(ids: string[], extra: Record<string, unknown> = {}): string {
    const items: Record<string, unknown> = {};
    for (const id of ids) items[id] = { type: 'file', id, title: id, ext: 'md' };
    return JSON.stringify({ version: 1, s3BucketPath: 'test-bucket/notes', rootIds: ids, items, ...extra }, null, 2);
}

test.describe('S3A-AC-2 レビュー（エンジン）: 削除を止める判定とその続き・台帳・混ぜた版・書いている途中のファイル', () => {
    test('S3A-AC-2 フォルダの中身を全部消して outline.note だけ Fractal が書き戻しても止める（outline.note を数えない）。止めた回は outline.note も送らず、もう 1 台も消さない。「戻す」はファイルも台帳も残っている側の版に', async () => {
        const fake = new FakeS3();
        const a = new Machine('ledger-a', fake);
        const b = new Machine('ledger-b', fake);
        const ids = ['p1', 'p2', 'p3', 'p4', 'p5', 'p6'];
        a.write('outline.note', ledgerOf(ids));
        for (const id of ids) a.write(`${id}.md`, `${id}\n`);
        await a.sync();
        await b.sync();
        const s3Ledger = fake.text(PREFIX + 'outline.note');
        // Finder でフォルダの中身を全部消した → ページを押した Fractal が、メモリの台帳（s3BucketPath つき）を outline.note に書き戻した
        for (const id of ids) a.remove(`${id}.md`);
        a.remove('outline.note');
        a.write('outline.note', ledgerOf(ids, { history: ['p1'] }));
        const asked: Array<{ goneLocally: number; goneOnS3: number }> = [];
        const auto: Partial<S3SyncDeps> = { background: true, confirmDeletes: async (info) => { asked.push(info); return 'skip'; } };
        const r1 = await a.sync(auto);
        expect(asked).toEqual([{ goneLocally: 6, goneOnS3: 0 }]);
        expect(r1.deleted).toBe(0);
        expect(r1.deletesDeclined).toBe(6);
        expect(fake.keys().filter((k) => k.startsWith(PREFIX + '.fractal-trash/'))).toEqual([]);
        expect(fake.text(PREFIX + 'outline.note')).toBe(s3Ledger);   // 書き戻した台帳も送らない
        // 台帳から項目が外れた版（読み直しが、無くなったファイルの項目を外した）でも送らない
        a.write('outline.note', ledgerOf([]));
        const r2 = await a.sync(auto);
        expect(asked.length).toBe(2);
        expect(r2.deleted).toBe(0);
        expect(fake.text(PREFIX + 'outline.note')).toBe(s3Ledger);
        // もう 1 台（自動同期）も何も消さない・受け取らない（S3 は変わっていない）
        const rb = await b.sync({ background: true, confirmDeletes: async () => 'skip' });
        expect(rb.deleted).toBe(0);
        expect(b.trashed).toEqual([]);
        expect(b.files()).toEqual(['outline.note', ...ids.map((id) => `${id}.md`)].sort());
        // 手動で「戻す」: ファイルも台帳も S3 の版に（項目の欠けた台帳を S3 へ送らない）
        const r3 = await a.sync({ confirmDeletes: async () => 'restore' });
        expect(r3.downloaded).toBe(7);
        expect(a.read('outline.note')).toBe(s3Ledger);
        expect(fake.text(PREFIX + 'outline.note')).toBe(s3Ledger);
        expect(a.files()).toEqual(b.files());
        // 決めたあとは、ふだんの削除を聞かない
        a.remove('p6.md');
        const r4 = await a.sync(auto);
        expect(asked.length).toBe(2);
        expect(r4.deleted).toBe(1);
    });

    test('S3A-AC-2 止めたことは決めるまで続く（基準の held）: S3 の prefix を空にした → 1 回目は止めて書き換えた x.md だけ送る → 2 回目（w.md・outline.note を変えた — もう「全部消えた」に当たらない）も消さない → 手動の「そのまま」の次の手動もまた聞く → 「消す」で消す', async () => {
        const fake = new FakeS3();
        const a = new Machine('sticky-a', fake);
        a.write('outline.note', '{"version":1,"s3BucketPath":"test-bucket/notes","rootIds":[],"items":{}}');
        for (const n of ['a', 'b', 'c', 'w', 'x']) a.write(`pages/${n}.md`, `${n}\n`);
        await a.sync();
        for (const k of fake.keys()) fake.objects.delete(k);   // どこかで S3 の prefix が空にされた
        a.write('pages/x.md', 'x edited\n');
        const asked: Array<{ goneLocally: number; goneOnS3: number }> = [];
        const auto: Partial<S3SyncDeps> = { background: true, confirmDeletes: async (info) => { asked.push(info); return 'skip'; } };
        const r1 = await a.sync(auto);
        expect(asked).toEqual([{ goneLocally: 0, goneOnS3: 5 }]);
        expect(r1.deleted).toBe(0);
        expect(fake.text(PREFIX + 'pages/x.md')).toBe('x edited\n');   // ほかの変更は送った
        expect(fake.objects.has(PREFIX + 'outline.note')).toBe(false);  // 止めた回は台帳も送らない
        // 2 回目: S3 には x.md があるので「全部消えた」には当たらない — それでも消さない（決めていない）
        a.write('pages/w.md', 'w edited\n');
        a.write('outline.note', '{"version":1,"s3BucketPath":"test-bucket/notes","rootIds":[],"items":{},"panelWidth":260}');
        const r2 = await a.sync(auto);
        expect(asked.length).toBe(2);
        expect(r2.deleted).toBe(0);
        expect(a.trashed).toEqual([]);
        expect(a.files()).toEqual(['outline.note', 'pages/a.md', 'pages/b.md', 'pages/c.md', 'pages/w.md', 'pages/x.md']);
        expect(fake.text(PREFIX + 'pages/w.md')).toBe('w edited\n');
        expect(fake.objects.has(PREFIX + 'outline.note')).toBe(false);
        // 手動の「そのまま」も続く（次の手動でまた聞く）
        const manualAsked: unknown[] = [];
        const r3 = await a.sync({ confirmDeletes: async (info) => { manualAsked.push(info); return 'skip'; } });
        expect(manualAsked.length).toBe(1);
        expect(r3.deleted).toBe(0);
        const r4 = await a.sync({ confirmDeletes: async (info) => { manualAsked.push(info); return 'delete'; } });
        expect(manualAsked.length).toBe(2);
        expect(r4.deleted).toBe(3);   // S3 で消えていた a・b・c（outline.note は手元で変えた — 送る）
        expect(a.files()).toEqual(['outline.note', 'pages/w.md', 'pages/x.md']);
        expect(fake.text(PREFIX + 'outline.note')).toContain('"panelWidth":260');
        // 決めたあとは聞かない（ふだんの削除は件数で確かめない）
        a.remove('pages/w.md');
        const r5 = await a.sync({ confirmDeletes: async (info) => { manualAsked.push(info); return 'skip'; } });
        expect(manualAsked.length).toBe(2);
        expect(r5.deleted).toBe(1);
    });

    test('S3A-AC-2 止めていたものが両方にそろった（ほかで戻した）ら、もう聞かない', async () => {
        const fake = new FakeS3();
        const a = new Machine('restored-a', fake);
        for (const n of ['a', 'b', 'c']) a.write(`${n}.md`, `${n}\n`);
        await a.sync();
        const saved = new Map(fake.keys().map((k) => [k, fake.objects.get(k)!]));
        for (const k of fake.keys()) fake.objects.delete(k);
        const asked: unknown[] = [];
        const auto: Partial<S3SyncDeps> = { background: true, confirmDeletes: async (info) => { asked.push(info); return 'skip'; } };
        await a.sync(auto);
        expect(asked.length).toBe(1);
        for (const [k, o] of saved) fake.objects.set(k, o);   // S3 のバージョンから戻した（同じ ETag）
        await a.sync(auto);
        expect(asked.length).toBe(1);
        a.remove('b.md');   // ふだんの削除 — 聞かずに消す
        const r = await a.sync(auto);
        expect(asked.length).toBe(1);
        expect(r.deleted).toBe(1);
        expect(fake.objects.has(PREFIX + 'b.md')).toBe(false);
    });

    test('S3A-AC-2 outline.note はその回のほかのファイルのあとに受け取る — 途中で失敗したら置かない（届いていない md の項目を、開いている画面の読み直しが台帳から外さない）', async () => {
        const fake = new FakeS3();
        const a = new Machine('ledger-last-a', fake);
        const b = new Machine('ledger-last-b', fake);
        a.write('outline.note', ledgerOf(['p1']));
        a.write('p1.md', 'p1\n');
        await a.sync();
        await b.sync();
        b.write('fnew.md', '# Ideas\n');
        b.write('outline.note', ledgerOf(['p1', 'fnew']));
        await b.sync();
        const before = a.read('outline.note');
        // A の同期: fnew.md を受け取る途中で通信が切れた（その間に outline.note の受け取りが始まっていれば、台帳だけ先に置かれる）
        const gets: string[] = [];
        fake.beforeSend = async (name, input) => {
            if (name !== 'GetObjectCommand') return;
            gets.push(String(input.Key));
            if (String(input.Key) === PREFIX + 'fnew.md') {
                await new Promise((r) => setTimeout(r, 150));
                throw Object.assign(new Error('socket hang up'), { name: 'TimeoutError', $metadata: {} });
            }
        };
        await expect(a.sync({ background: true })).rejects.toThrow('socket hang up');
        fake.beforeSend = null;
        await new Promise((r) => setTimeout(r, 100));
        expect(gets).not.toContain(PREFIX + 'outline.note');
        expect(a.read('outline.note')).toBe(before);
        // 次の同期で両方届く（台帳はほかのファイルのあと）
        gets.length = 0;
        fake.beforeSend = (name, input) => { if (name === 'GetObjectCommand') gets.push(String(input.Key)); };
        await a.sync({ background: true });
        fake.beforeSend = null;
        expect(gets[gets.length - 1]).toBe(PREFIX + 'outline.note');
        expect(a.read('outline.note')).toBe(b.read('outline.note'));
        expect(a.read('fnew.md')).toBe('# Ideas\n');
    });

    test('S3A-AC-2 自動同期で混ぜた版を S3 へ送ったあとに手元が書き換わっても、次の同期で衝突の所が二重にならず、両方残したことも 1 回だけ。送る前に書き換わったら S3 にも書かない', async () => {
        const fake = new FakeS3();
        const a = new Machine('dup-a', fake);
        const b = new Machine('dup-b', fake);
        a.write('m.md', 'title\nshared line\nend\n');
        await a.sync();
        await b.sync();
        b.write('m.md', 'title\nshared line (B)\nend\n');
        await b.sync();
        a.write('m.md', 'title\nshared line (A)\nend\n');
        // 混ぜた版を S3 へ送っている間に、使う人が 1 行打った
        let fired = false;
        fake.beforeSend = (name, input) => {
            if (!fired && name === 'PutObjectCommand' && String(input.Key) === PREFIX + 'm.md') {
                fired = true;
                a.write('m.md', 'title\nshared line (A)\nend\nA typed this during the sync\n');
            }
        };
        const r1 = await a.sync({ background: true });
        fake.beforeSend = null;
        expect(fired).toBe(true);
        expect(r1.busySkipped).toEqual(['m.md']);
        expect(r1.keptBothFiles).toEqual(['m.md']);
        expect(a.read('m.md')).toBe('title\nshared line (A)\nend\nA typed this during the sync\n');   // 手元には書かない
        expect(fake.text(PREFIX + 'm.md')).toBe('title\nshared line (A)\nshared line (B)\nend\n');
        const r2 = await a.sync({ background: true });
        expect(r2.keptBothFiles).toEqual([]);   // 両方残したことを 2 回知らせない
        expect(a.read('m.md')).toBe('title\nshared line (A)\nshared line (B)\nend\nA typed this during the sync\n');
        expect(a.read('m.md')!.split('\n').filter((l) => l === 'shared line (A)').length).toBe(1);
        expect(fake.text(PREFIX + 'm.md')).toBe(a.read('m.md'));
        // S3 の版を受け取っている間（混ぜる前）に打った — S3 にも手元にも書かない（次の同期で混ぜる）
        const merged2 = fake.text(PREFIX + 'm.md')!;
        await b.sync();
        b.write('m.md', merged2 + 'B again\n');
        await b.sync();
        a.write('m.md', 'A first\n' + merged2);
        let typed = false;
        fake.beforeSend = (name, input) => {
            if (!typed && name === 'GetObjectCommand' && String(input.Key) === PREFIX + 'm.md') {
                typed = true;
                a.write('m.md', 'A first, typed more\n' + merged2);
            }
        };
        const s3Before = fake.text(PREFIX + 'm.md');
        const r3 = await a.sync({ background: true });
        fake.beforeSend = null;
        expect(typed).toBe(true);
        expect(r3.busySkipped).toEqual(['m.md']);
        expect(fake.text(PREFIX + 'm.md')).toBe(s3Before);   // 送っていない
        expect(a.read('m.md')).toBe('A first, typed more\n' + merged2);
        const r4 = await a.sync({ background: true });
        expect(r4.busySkipped).toEqual([]);
        expect(r4.keptBothFiles).toEqual([]);
        expect(a.read('m.md')).toBe('A first, typed more\n' + merged2 + 'B again\n');
        expect(fake.text(PREFIX + 'm.md')).toBe(a.read('m.md'));
    });

    test('S3A-AC-2 自動同期は書いている途中かもしれないファイル（mtime が 2 秒より新しい）を今回は読まない・送らない（busySkipped — 次の同期で送る）。手動の同期は待たない', async () => {
        const fake = new FakeS3();
        const a = new Machine('fresh-a', fake);
        a.write('page.md', 'v1\n');
        await a.sync();
        put(path.join(a.dir, 'page.md'), 'v2 written just now\n');   // 今書いた（mtime = 今 — 切り詰めてから書く保存の途中かもしれない）
        put(path.join(a.dir, 'new.md'), 'new\n');
        const r = await a.sync({ background: true });
        expect(r.busySkipped.slice().sort()).toEqual(['new.md', 'page.md']);
        expect(fake.text(PREFIX + 'page.md')).toBe('v1\n');
        expect(fake.objects.has(PREFIX + 'new.md')).toBe(false);
        const old = new Date(Date.now() - 10_000);
        for (const f of ['page.md', 'new.md']) fs.utimesSync(path.join(a.dir, f), old, old);
        const r2 = await a.sync({ background: true });
        expect(r2.busySkipped).toEqual([]);
        expect(fake.text(PREFIX + 'page.md')).toBe('v2 written just now\n');
        expect(fake.text(PREFIX + 'new.md')).toBe('new\n');
        put(path.join(a.dir, 'page.md'), 'v3\n');
        await a.sync();
        expect(fake.text(PREFIX + 'page.md')).toBe('v3\n');
    });
});

// ────────────────────────────────────────────────
// S3A-AC-2 配線（本物の NotesEditorProvider を偽の vscode で開く）
// ────────────────────────────────────────────────

type Msg = Record<string, any>;
interface FakePanel { panel: any; posted: Msg[]; send(m: Msg): Promise<void>; dispose(): void; setActive(active: boolean): void }

function makeFakePanel(): FakePanel {
    const posted: Msg[] = [];
    const disposers: Array<() => void> = [];
    const viewStateCbs: Array<(e: unknown) => void> = [];
    let onMessage: ((m: Msg) => unknown) | null = null;
    const D = { dispose: () => undefined };
    const webview = {
        html: '', options: {} as Record<string, unknown>, cspSource: 'vscode-resource:',
        asWebviewUri: (u: { fsPath: string }) => ({ fsPath: u.fsPath, toString: () => 'vscode-resource://' + u.fsPath }),
        postMessage: (m: Msg) => { posted.push(JSON.parse(JSON.stringify(m))); return Promise.resolve(true); },
        onDidReceiveMessage: (cb: (m: Msg) => unknown) => { onMessage = cb; return D; },
    };
    const panel = {
        webview, active: true, visible: true, viewColumn: 1, title: '',
        onDidDispose: (cb: () => void) => { disposers.push(cb); return D; },
        onDidChangeViewState: (cb: (e: unknown) => void) => { viewStateCbs.push(cb); return D; }, reveal: () => undefined,
        dispose: () => { while (disposers.length > 0) { try { disposers.shift()!(); } catch { /* 後片付けは続ける */ } } },
    };
    return {
        panel, posted,
        send: async (m: Msg) => { if (!onMessage) { throw new Error('webview の message handler が無い'); } await onMessage(m); },
        dispose: () => panel.dispose(),
        // 作業中のウィンドウに出た・隠れた（VS Code の onDidChangeViewState — デスクトップ版の shim も同じ）
        setActive: (active: boolean) => {
            panel.active = active;
            panel.visible = active;
            for (const cb of viewStateCbs.slice()) { try { cb({ webviewPanel: panel }); } catch { /* 受け口の失敗は試験の外 */ } }
        },
    };
}

function purgeSrc(): void {
    for (const k of Object.keys(require.cache)) { if (k.startsWith(SRC_PREFIX)) { delete require.cache[k]; } }
}

/**
 * 偽の vscode（設定は config から読む）。window の知らせは options ごと覚える。trash は一時フォルダへ移す。createFileSystemWatcher の受け口は
 * watchers に覚える（fireWatcher で外からの変更の知らせを差し込む）。appName = 'Fractal' でデスクトップ版の shim と同じ
 */
function makeHost(config: Record<string, unknown>, trashDir: string, opts: { appName?: string } = {}) {
    const D = { dispose: () => undefined };
    const uri = (p: string) => ({ fsPath: p, path: p, scheme: 'file', toString: () => url.pathToFileURL(p).href });
    const h: any = {
        messages: [] as Array<{ level: string; text: string; options: any; items: unknown[] }>,
        commands: [] as unknown[][],
        nextPanel: null as FakePanel | null,
        cleanups: [] as Array<() => void>,
        watchers: [] as Array<{ pattern: string; create: Array<(u: unknown) => void>; change: Array<(u: unknown) => void>; del: Array<(u: unknown) => void> }>,
    };
    h.fireWatcher = (pattern: string, kind: 'create' | 'change' | 'del', absPath: string) => {
        for (const w of h.watchers) { if (w.pattern === pattern) { for (const cb of w[kind].slice()) cb(uri(absPath)); } }
    };
    const say = (level: string) => (m: unknown, ...rest: unknown[]) => {
        const options = rest.length > 0 && rest[0] && typeof rest[0] === 'object' && !Array.isArray(rest[0]) ? rest[0] : undefined;
        h.messages.push({ level, text: String(m), options, items: options ? rest.slice(1) : rest });
        return Promise.resolve(undefined);   // 何も選ばない（閉じた）— 確かめのダイアログは「そのまま」
    };
    h.vscode = {
        Uri: {
            file: uri,
            joinPath: (b: { fsPath: string }, ...parts: string[]) => uri(path.join(b.fsPath, ...parts)),
            parse: (s: string) => uri(/^file:/i.test(s) ? url.fileURLToPath(s) : s),
        },
        workspace: {
            getConfiguration: () => ({ get: (k: string, d?: unknown) => (Object.prototype.hasOwnProperty.call(config, k) ? config[k] : d), update: async () => undefined, has: () => false, inspect: () => undefined }),
            onDidChangeTextDocument: () => D, onDidChangeConfiguration: () => D, onDidSaveTextDocument: () => D,
            onDidOpenTextDocument: () => D, onDidCloseTextDocument: () => D,
            createFileSystemWatcher: (pattern: { pattern?: string } | string) => {
                const w = { pattern: typeof pattern === 'string' ? pattern : String(pattern && pattern.pattern), create: [] as Array<(u: unknown) => void>, change: [] as Array<(u: unknown) => void>, del: [] as Array<(u: unknown) => void> };
                h.watchers.push(w);
                return {
                    onDidChange: (cb: (u: unknown) => void) => { w.change.push(cb); return D; },
                    onDidCreate: (cb: (u: unknown) => void) => { w.create.push(cb); return D; },
                    onDidDelete: (cb: (u: unknown) => void) => { w.del.push(cb); return D; },
                    dispose: () => { const i = h.watchers.indexOf(w); if (i >= 0) h.watchers.splice(i, 1); },
                };
            },
            getWorkspaceFolder: () => undefined, workspaceFolders: undefined, textDocuments: [] as any[],
            openTextDocument: async (u: { fsPath: string }) => ({ uri: u, fileName: u.fsPath, isClosed: false, isDirty: false, lineCount: 1, getText: () => fs.readFileSync(u.fsPath, 'utf8'), save: async () => true }),
            applyEdit: async () => true,
            fs: {
                readFile: async (u: { fsPath: string }) => fs.readFileSync(u.fsPath),
                writeFile: async (u: { fsPath: string }, b: Uint8Array) => { fs.writeFileSync(u.fsPath, b); },
                delete: async (u: { fsPath: string }) => { fs.renameSync(u.fsPath, path.join(trashDir, `${Date.now()}-${path.basename(u.fsPath)}`)); },
                stat: async (u: { fsPath: string }) => { const st = fs.statSync(u.fsPath); return { size: st.size, type: st.isDirectory() ? 2 : 1, mtime: st.mtimeMs, ctime: st.ctimeMs }; },
            },
        },
        window: {
            showWarningMessage: say('warning'),
            showErrorMessage: say('error'),
            showInformationMessage: say('info'),
            showOpenDialog: async () => undefined, showQuickPick: async () => undefined, showInputBox: async () => undefined,
            createWebviewPanel: () => { if (!h.nextPanel) { throw new Error('nextPanel が無い'); } return h.nextPanel.panel; },
            withProgress: async (_o: unknown, task: (p: unknown, t: unknown) => unknown) => task({ report: () => undefined }, { isCancellationRequested: false, onCancellationRequested: () => D }),
            createOutputChannel: () => ({ appendLine: () => undefined, show: () => undefined, dispose: () => undefined }),
            registerCustomEditorProvider: () => D, activeTextEditor: undefined, tabGroups: { all: [] },
        },
        commands: { executeCommand: async (...a: unknown[]) => { h.commands.push(a); return undefined; }, registerCommand: () => D },
        env: { appName: opts.appName || 'Visual Studio Code', language: 'en', remoteName: undefined, clipboard: { writeText: async () => undefined, readText: async () => '' }, openExternal: async () => true },
        RelativePattern: class { base: unknown; pattern: string; constructor(b: unknown, p: string) { this.base = b; this.pattern = p; } },
        Range: class { constructor(..._a: unknown[]) { /* stub */ } },
        Position: class { constructor(..._a: unknown[]) { /* stub */ } },
        WorkspaceEdit: class { replace(): void { /* stub */ } insert(): void { /* stub */ } },
        EndOfLine: { LF: 1, CRLF: 2 },
        ViewColumn: { Active: -1, Beside: -2, One: 1, Two: 2 },
        EventEmitter: class { event = () => D; fire(): void { /* stub */ } dispose(): void { /* stub */ } },
        ProgressLocation: { Notification: 15 },
        ConfigurationTarget: { Global: 1, Workspace: 2 },
        Disposable: class { static from() { return D; } dispose(): void { /* stub */ } },
        ThemeIcon: class { id: string; constructor(id: string) { this.id = id; } }, ThemeColor: class { /* stub */ }, TreeItem: class { /* stub */ },
        TreeItemCollapsibleState: { None: 0, Collapsed: 1, Expanded: 2 },
        QuickPickItemKind: { Separator: -1, Default: 0 },
        extensions: { getExtension: () => undefined },
    };
    h.context = {
        extensionUri: uri(ROOT), extensionPath: ROOT, globalStorageUri: uri(mkTmp('storage')),
        globalState: { get: (_k: string, d?: unknown) => d, update: async () => undefined, keys: () => [] },
        workspaceState: { get: (_k: string, d?: unknown) => d, update: async () => undefined },
        subscriptions: [] as Array<{ dispose(): void }>,
    };
    const stubs: Record<string, unknown> = {
        './outlinerWebviewContent': { getOutlinerWebviewContent: () => '<html></html>', getBrokenOutlinerHtml: () => '<html></html>', classifyOutlinerContent: () => ({ kind: 'ok' }) },
        './webviewContent': { getWebviewContent: () => '<html></html>', getNonce: () => 'nonce' },
        './notesWebviewContent': { getNotesWebviewContent: () => '<html></html>' },
    };
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const Module = require('module');
    const origLoad = Module._load;
    purgeSrc();
    Module._load = function (request: string, ...rest: unknown[]) {
        if (request === 'vscode') { return h.vscode; }
        if (Object.prototype.hasOwnProperty.call(stubs, request)) { return stubs[request]; }
        return origLoad.call(this, request, ...rest);
    };
    h.load = (rel: string) => {
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        const m = require(rel);
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        require('../../src/i18n/messages').initLocale('en', 'en');
        return m;
    };
    h.dispose = () => {
        for (const f of h.cleanups.splice(0)) { try { f(); } catch { /* 後片付けは続ける */ } }
        for (const d of h.context.subscriptions.splice(0)) { try { d.dispose(); } catch { /* 後片付けは続ける */ } }
        Module._load = origLoad;
        purgeSrc();
    };
    return h;
}

/** HOME を一時フォルダに（同期の基準 ~/.fractal/sync-base をそこに）し、S3Client の send を偽の S3 へ向ける */
function withFakeAws(fake: FakeS3): { home: string; restore(): void } {
    const home = mkTmp('home');
    const prevHome = process.env.HOME;
    process.env.HOME = home;
    (S3Client.prototype as any).send = function (cmd: unknown) { return fake.send(cmd); };
    return {
        home,
        restore: () => {
            (S3Client.prototype as any).send = guardSend;
            if (prevHome === undefined) delete process.env.HOME; else process.env.HOME = prevHome;
        },
    };
}

type Row = { id: string; text: string };
function outJson(title: string, rows: Row[]): string {
    const nodes: Record<string, any> = {};
    for (const r of rows) {
        nodes[r.id] = { id: r.id, parentId: null, children: [], text: r.text, tags: [], isPage: false, pageId: null, collapsed: false, checked: null, subtext: '', images: [], filePath: null };
    }
    return JSON.stringify({ version: 1, title, rootIds: rows.map((r) => r.id), nodes }, null, 2);
}

/** note（orders.out・products.out・memo.md・S3 の場所を保存した outline.note） */
function makeNote(): { root: string; note: string; orders: string; products: string; memo: string } {
    const root = mkTmp('note');
    const note = path.join(root, 'shop');
    const orders = path.join(note, 'orders.out');
    const products = path.join(note, 'products.out');
    const memo = path.join(note, 'memo.md');
    put(orders, outJson('Orders', [{ id: 'r1', text: 'A-001' }, { id: 'r2', text: 'A-002' }]));
    put(products, outJson('Products', [{ id: 'p1', text: 'apple' }]));
    put(memo, '# Memo\n\nfirst\n');
    put(path.join(note, 'outline.note'), JSON.stringify({
        version: 1, rootIds: ['orders', 'products'],
        items: { orders: { type: 'file', id: 'orders', title: 'Orders' }, products: { type: 'file', id: 'products', title: 'Products' } },
        s3BucketPath: 'test-bucket/notes',
    }, null, 2));
    return { root, note, orders, products, memo };
}

const config = (note: string): S3SyncConfig => ({ bucketPath: 'test-bucket/notes', localPath: note, accessKeyId: 'AKIAFAKE', secretAccessKey: 'fake-secret', region: 'us-east-1' });

test.describe('S3A-AC-2 背景の同期の配線（NotesEditorProvider — 開いたときの同期・手動の同期）', () => {
    test('S3A-AC-2 開いたときの自動同期は sync-lock を出さず・開き直さず・聞かず、取り込んだ .out は外からの変更と同じ道（updateData + externalBase）で画面とツリーへ。保存していない文書は飛ばす', async () => {
        const fake = new FakeS3();
        const aws = withFakeAws(fake);
        const trash = mkTmp('trash');
        const h = makeHost({ s3AutoSync: true, s3AutoSyncDelay: 3600 }, trash);
        try {
            const n = makeNote();
            // このコンピューター（A）の前回の同期 — 基準は HOME の ~/.fractal/sync-base（provider が使う既定の場所）
            await s3Sync(config(n.note), () => undefined, { s3: fake.client, baseRoot: defaultSyncBaseRoot(), now: NOW });
            const ordersBefore = fs.readFileSync(n.orders, 'utf8');
            // ほかのコンピューター（B）が orders.out と memo.md を変えて送った
            const b = new Machine('wire-b', fake);
            await b.sync();
            const bo = readJson(path.join(b.dir, 'orders.out'));
            bo.nodes.r1.text = 'A-001 by B';
            b.write('orders.out', JSON.stringify(bo, null, 2));
            b.write('memo.md', '# Memo\n\nfirst\nby B\n');
            await b.sync();
            // A では memo.md を VS Code のエディタで書きかけている（保存していない）
            h.vscode.workspace.textDocuments.push({ isDirty: true, uri: h.vscode.Uri.file(n.memo), fileName: n.memo, getText: () => 'unsaved', isClosed: false });

            const { NotesEditorProvider } = h.load('../../src/notesEditorProvider');
            const fp = makeFakePanel();
            h.nextPanel = fp;
            h.cleanups.push(() => fp.dispose());
            await new NotesEditorProvider(h.context).openNotesFolder(n.note);

            await expect.poll(() => readJson(n.orders).nodes.r1.text, { timeout: 10_000 }).toBe('A-001 by B');
            await expect.poll(() => fp.posted.filter((m) => m.type === 'updateData' && m.kind === 'out').length, { timeout: 5_000 }).toBeGreaterThan(0);
            await expect.poll(() => fp.posted.filter((m) => m.type === 'notesS3AutoSyncStatus').map((m) => m.state).pop(), { timeout: 5_000 }).toBe('synced');
            await expect.poll(() => fp.posted.some((m) => m.type === 'notesFileListChanged'), { timeout: 5_000 }).toBe(true);
            // 外からの変更と同じ道: webview は externalBase（取り込む前の中身）と 3-way で重ねる
            const upd = fp.posted.find((m) => m.type === 'updateData' && m.kind === 'out')!;
            expect(upd.data.nodes.r1.text).toBe('A-001 by B');
            expect(upd.externalBase).toBe(ordersBefore);
            expect(upd.outFileKey).toBe(n.orders);
            // 画面を止めない（sync-lock・進捗の overlay・sync-applied を出さない）・開き直さない（revert しない）・聞かない（ダイアログも通知も無い）
            const types = new Set(fp.posted.map((m) => m.type));
            for (const ty of ['sync-lock', 'sync-progress', 'sync-applied', 'notesS3Progress']) expect(types.has(ty), ty).toBe(false);
            expect(h.commands.filter((c: unknown[]) => String(c[0]).includes('revert'))).toEqual([]);
            expect(h.messages).toEqual([]);
            const states = fp.posted.filter((m) => m.type === 'notesS3AutoSyncStatus').map((m) => m.state);
            expect(states.indexOf('syncing')).toBeGreaterThanOrEqual(0);
            expect(states.lastIndexOf('synced')).toBeGreaterThan(states.indexOf('syncing'));
            // 保存していない memo.md は聞かずに飛ばした（受け取らない・送らない）
            expect(fs.readFileSync(n.memo, 'utf8')).toBe('# Memo\n\nfirst\n');
            expect(fake.text(PREFIX + 'memo.md')).toBe('# Memo\n\nfirst\nby B\n');
        } finally {
            h.dispose();
            aws.restore();
        }
    });

    test('S3A-AC-1 配線（本物の見張り — Node の fs.watch）: note の中のファイルを書いたら最後の変更から N 秒で背景の同期が走り、同期が受け取ったファイルのはね返りでは数え直さない', async () => {
        test.setTimeout(90_000);
        const fake = new FakeS3();
        const aws = withFakeAws(fake);
        const trash = mkTmp('trash3');
        const h = makeHost({ s3AutoSync: true, s3AutoSyncDelay: 5 }, trash);
        try {
            const n = makeNote();
            await s3Sync(config(n.note), () => undefined, { s3: fake.client, baseRoot: defaultSyncBaseRoot(), now: NOW });
            const b = new Machine('watch-b', fake);
            await b.sync();
            const { NotesEditorProvider } = h.load('../../src/notesEditorProvider');
            const fp = makeFakePanel();
            h.nextPanel = fp;
            h.cleanups.push(() => fp.dispose());
            await new NotesEditorProvider(h.context).openNotesFolder(n.note);
            const statuses = () => fp.posted.filter((m) => m.type === 'notesS3AutoSyncStatus').map((m) => m.state);
            await expect.poll(() => statuses().pop(), { timeout: 10_000 }).toBe('synced');
            await new Promise((r) => setTimeout(r, 7000));   // 開いたときに Fractal が書いたもの（あれば）の同期が終わるまで待つ
            // ほかのコンピューターが orders.out を変えて送った
            const bo = readJson(path.join(b.dir, 'orders.out'));
            bo.nodes.r2.text = 'A-002 by B';
            b.write('orders.out', JSON.stringify(bo, null, 2));
            await b.sync();
            const lists = () => fake.callsOf('ListObjectsV2Command').length;
            const before = lists();
            // このコンピューターで memo.md を書いた（Fractal の外 — MCP などと同じ）→ 数え始める
            put(n.memo, '# Memo\n\nwritten while open\n');
            await expect.poll(() => statuses().includes('pending'), { timeout: 5_000 }).toBe(true);
            await expect.poll(() => fake.text(PREFIX + 'memo.md'), { timeout: 20_000 }).toBe('# Memo\n\nwritten while open\n');
            await expect.poll(() => readJson(n.orders).nodes.r2.text, { timeout: 5_000 }).toBe('A-002 by B');
            await expect.poll(() => statuses().pop(), { timeout: 5_000 }).toBe('synced');
            const afterSync = lists();
            expect(afterSync).toBe(before + 1);   // 1 回だけ
            // 同期が受け取った orders.out の知らせでは数え直さない（同期がくり返し続かない）
            await new Promise((r) => setTimeout(r, 7000));
            expect(lists()).toBe(afterSync);
            expect(h.messages).toEqual([]);
            expect(fp.posted.some((m) => m.type === 'sync-lock')).toBe(false);
        } finally {
            h.dispose();
            aws.restore();
        }
    });

    test('S3A-AC-2 片側で全部消えた（S3 の prefix を空にした）: 開いたときの自動同期は消さずに 1 回知らせてほかの変更を送り、手動の同期はダイアログで聞く', async () => {
        const fake = new FakeS3();
        const aws = withFakeAws(fake);
        const trash = mkTmp('trash2');
        const h = makeHost({ s3AutoSync: true, s3AutoSyncDelay: 3600 }, trash);
        try {
            const n = makeNote();
            await s3Sync(config(n.note), () => undefined, { s3: fake.client, baseRoot: defaultSyncBaseRoot(), now: NOW });
            for (const k of fake.keys()) fake.objects.delete(k);   // どこかで S3 の prefix が空にされた
            put(n.memo, '# Memo\n\nedited on A\n');                 // A で書いた（ほかの変更 — 送る）
            // 開く前に書いた（書いている途中ではない — 自動同期は mtime が 2 秒より新しいファイルを今回は読まない: 2026-12-11 のレビュー）
            const earlier = new Date(Date.now() - 60_000);
            fs.utimesSync(n.memo, earlier, earlier);
            const { NotesEditorProvider } = h.load('../../src/notesEditorProvider');
            const fp = makeFakePanel();
            h.nextPanel = fp;
            h.cleanups.push(() => fp.dispose());
            await new NotesEditorProvider(h.context).openNotesFolder(n.note);
            await expect.poll(() => h.messages.length, { timeout: 10_000 }).toBe(1);
            const notice = h.messages[0];
            expect(notice.level).toBe('warning');
            expect(notice.options).toBeUndefined();   // ダイアログ（modal）でない — 聞かない
            expect(notice.text).toContain('nothing was deleted');
            expect(notice.text).toContain('(shop)');  // どの note か（note の題 — 無ければフォルダの名前）
            // 何も消していない（手元にそのまま・S3 にも戻していない）、ほかの変更（memo.md）は送った
            for (const f of [n.orders, n.products, path.join(n.note, 'outline.note')]) expect(fs.existsSync(f), f).toBe(true);
            expect(fs.readdirSync(trash)).toEqual([]);
            expect(fake.text(PREFIX + 'memo.md')).toBe('# Memo\n\nedited on A\n');
            expect(fake.objects.has(PREFIX + 'orders.out')).toBe(false);
            expect(fp.posted.some((m) => m.type === 'sync-lock')).toBe(false);
            // 手動の同期（ボタン）は、今までどおりダイアログで聞く（何も選ばない = そのまま）
            await fp.send({ type: 'notesS3Sync', bucketPath: 'test-bucket/notes' });
            await expect.poll(() => h.messages.length, { timeout: 10_000 }).toBeGreaterThanOrEqual(2);
            const dialog = h.messages[1];
            expect(dialog.options).toMatchObject({ modal: true });
            expect(dialog.items).toEqual([t('s3SyncConfirmDelete'), t('s3SyncConfirmRestore')]);
            await expect.poll(() => fp.posted.some((m) => m.type === 'sync-applied'), { timeout: 10_000 }).toBe(true);
            expect(fp.posted.some((m) => m.type === 'sync-lock')).toBe(true);
            for (const f of [n.orders, n.products]) expect(fs.existsSync(f), f).toBe(true);
            expect(fs.readdirSync(trash)).toEqual([]);
        } finally {
            h.dispose();
            aws.restore();
        }
    });
});

// ────────────────────────────────────────────────
// S3A-AC-2 2026-12-11 のレビューで足したもの（配線）
// ────────────────────────────────────────────────

test.describe('S3A-AC-2 レビュー（配線）: 基準の無い新しいコンピューター・同期の途中の読み直し・デスクトップ版の知らせ', () => {
    test('S3A-AC-2 新しいコンピューター（同期の基準が無い）: 骨組みの note を開いても、書いても、自動同期は S3 を書かない（ほかのコンピューターの中身が残る）— 状態「最初の同期はボタンで」と 1 回の知らせ', async () => {
        test.setTimeout(60_000);
        const fake = new FakeS3();
        const aws = withFakeAws(fake);
        const trash = mkTmp('trash-first');
        const h = makeHost({ s3AutoSync: true, s3AutoSyncDelay: 5 }, trash);
        try {
            // ほかのコンピューター（A）の中身が S3 にある
            const a = new Machine('first-a', fake);
            a.write('outline.note', JSON.stringify({
                version: 1, s3BucketPath: 'test-bucket/notes', rootIds: ['default', 'plan'],
                items: { default: { type: 'file', id: 'default', title: 'Main' }, plan: { type: 'file', id: 'plan', title: 'Plan' } },
            }, null, 2));
            a.write('default.out', outJson('Main', [{ id: 'n1', text: 'A: two weeks of work' }]));
            a.write('plan.out', outJson('Plan', []));
            await a.sync();
            const s3Before = new Map(fake.keys().map((k) => [k, fake.text(k)]));
            const putsBefore = fake.callsOf('PutObjectCommand').length;
            const listsBefore = fake.callsOf('ListObjectsV2Command').length;
            // このコンピューター（B）: 登録したばかりの note（Fractal が作った骨組み — mtime が新しい）に S3 のパスを保存した。基準はまだ無い
            const noteB = path.join(mkTmp('first-b'), 'note');
            put(path.join(noteB, 'outline.note'), JSON.stringify({
                version: 1, s3BucketPath: 'test-bucket/notes', rootIds: ['default'], items: { default: { type: 'file', id: 'default', title: 'default' } },
            }, null, 2));
            put(path.join(noteB, 'default.out'), outJson('default', []));
            const { NotesEditorProvider } = h.load('../../src/notesEditorProvider');
            const fp = makeFakePanel();
            h.nextPanel = fp;
            h.cleanups.push(() => fp.dispose());
            await new NotesEditorProvider(h.context).openNotesFolder(noteB);
            const states = () => fp.posted.filter((m) => m.type === 'notesS3AutoSyncStatus').map((m) => m.state);
            await expect.poll(() => states().pop(), { timeout: 10_000 }).toBe('needs-manual');
            expect(h.messages.length).toBe(1);
            expect(h.messages[0].level).toBe('warning');
            expect(h.messages[0].options).toBeUndefined();   // 聞かない
            expect(h.messages[0].text).toContain('first sync');
            // B で書いても（最後の変更から 5 秒）同期しない
            put(path.join(noteB, 'default.out'), outJson('default', [{ id: 'b1', text: 'B typed' }]));
            await new Promise((r) => setTimeout(r, 7000));
            expect(fake.callsOf('PutObjectCommand').length).toBe(putsBefore);
            expect(fake.callsOf('ListObjectsV2Command').length).toBe(listsBefore);
            for (const [k, v] of s3Before) expect(fake.text(k), k).toBe(v);
            expect(states()).not.toContain('syncing');
            expect(h.messages.length).toBe(1);
        } finally {
            h.dispose();
            aws.restore();
        }
    });

    test('S3A-AC-2 同期の途中は watcher からの台帳の読み直しをしない（届いた .out を孤児として末尾に足して書き戻し、受け取る台帳を断らせない）— 終わってから 1 回ツリーを出す', async () => {
        const fake = new FakeS3();
        const aws = withFakeAws(fake);
        const trash = mkTmp('trash-defer');
        const h = makeHost({ s3AutoSync: true, s3AutoSyncDelay: 3600 }, trash);
        try {
            const n = makeNote();
            await s3Sync(config(n.note), () => undefined, { s3: fake.client, baseRoot: defaultSyncBaseRoot(), now: NOW });
            // ほかのコンピューター（B）: フォルダ「Group」の中に新しいアウトライン fnew2.out を足した
            const b = new Machine('defer-b', fake);
            await b.sync();
            const bn = readJson(path.join(b.dir, 'outline.note'));
            bn.items.grp = { type: 'folder', id: 'grp', title: 'Group', childIds: ['fnew2'] };
            bn.items.fnew2 = { type: 'file', id: 'fnew2', title: 'New' };
            bn.rootIds.push('grp');
            b.write('outline.note', JSON.stringify(bn, null, 2));
            b.write('fnew2.out', outJson('New', [{ id: 'x1', text: 'from B' }]));
            await b.sync();
            // A の開いたときの自動同期の途中（fnew2.out が届き、outline.note を受け取る前）に、VS Code の watcher が fnew2.out の作成を知らせる
            let fired = false;
            fake.beforeSend = async (name, input) => {
                if (fired || name !== 'GetObjectCommand' || String(input.Key) !== PREFIX + 'outline.note') return;
                fired = true;
                const p = path.join(n.note, 'fnew2.out');
                for (let i = 0; i < 100 && !fs.existsSync(p); i++) await new Promise((r) => setTimeout(r, 20));
                h.fireWatcher('*.out', 'create', p);
                await new Promise((r) => setTimeout(r, 50));
            };
            const { NotesEditorProvider } = h.load('../../src/notesEditorProvider');
            const fp = makeFakePanel();
            h.nextPanel = fp;
            h.cleanups.push(() => fp.dispose());
            await new NotesEditorProvider(h.context).openNotesFolder(n.note);
            await expect.poll(() => fp.posted.filter((m) => m.type === 'notesS3AutoSyncStatus').map((m) => m.state).pop(), { timeout: 10_000 }).toBe('synced');
            fake.beforeSend = null;
            expect(fired).toBe(true);
            // A の台帳は B の版（受け取った — fnew2 はフォルダの中。孤児として末尾に足した台帳を書いていない）
            const an = readJson(path.join(n.note, 'outline.note'));
            expect(an.items.grp && an.items.grp.childIds).toEqual(['fnew2']);
            expect(an.rootIds).toEqual(bn.rootIds);
            // 同期が終わってから、ツリーを出した（fnew2 はフォルダの中）
            await expect.poll(() => {
                const ms = fp.posted.filter((m) => m.type === 'notesFileListChanged');
                const lastList = ms[ms.length - 1];
                return lastList && lastList.structure && lastList.structure.items.grp ? lastList.structure.items.grp.childIds : null;
            }, { timeout: 5_000 }).toEqual(['fnew2']);
            // 次の同期で送るものが無い（項目の欠けた台帳・並びの変わった台帳を S3 へ送らない）
            expect(fake.text(PREFIX + 'outline.note')).toBe(b.read('outline.note'));
        } finally {
            h.dispose();
            aws.restore();
        }
    });

    test('S3A-AC-2 デスクトップ版: その note が作業中のウィンドウに出ていない間は、自動同期の知らせを持っておき（メッセージボックスにしない）、出たときに 1 回出す', async () => {
        const fake = new FakeS3();
        const aws = withFakeAws(fake);
        const trash = mkTmp('trash-desktop');
        const h = makeHost({ s3AutoSync: true, s3AutoSyncDelay: 3600 }, trash, { appName: 'Fractal' });
        try {
            const n = makeNote();
            await s3Sync(config(n.note), () => undefined, { s3: fake.client, baseRoot: defaultSyncBaseRoot(), now: NOW });
            for (const k of fake.keys()) fake.objects.delete(k);   // S3 の prefix が空にされた（開いたときの同期が消さずに止めて知らせる）
            const { NotesEditorProvider } = h.load('../../src/notesEditorProvider');
            const fp = makeFakePanel();
            fp.panel.active = false;    // 最小化した・ほかの note を見ている
            fp.panel.visible = false;
            h.nextPanel = fp;
            h.cleanups.push(() => fp.dispose());
            await new NotesEditorProvider(h.context).openNotesFolder(n.note);
            await expect.poll(() => fp.posted.filter((m) => m.type === 'notesS3AutoSyncStatus').map((m) => m.state).pop(), { timeout: 10_000 }).toBe('held');
            await new Promise((r) => setTimeout(r, 300));
            expect(h.messages).toEqual([]);   // まだ出さない（デスクトップ版ではメッセージボックスになる）
            fp.setActive(true);
            expect(h.messages.length).toBe(1);
            expect(h.messages[0].level).toBe('warning');
            expect(h.messages[0].options).toBeUndefined();
            expect(h.messages[0].text).toContain('nothing was deleted');
            fp.setActive(false);
            fp.setActive(true);
            expect(h.messages.length).toBe(1);   // 1 回だけ
        } finally {
            h.dispose();
            aws.restore();
        }
    });
});

// ────────────────────────────────────────────────
// S3A-AC-3 知らせと状態
// ────────────────────────────────────────────────

test.describe('S3A-AC-3 知らせと状態（ふだんは知らせない・競合 / 消せなかった / 止めたは 1 回・失敗は続く間 1 回）', () => {
    test('S3A-AC-3 ふだんの自動同期は知らせない。両方残した・消せなかった・消さずに止めたときだけ 1 回知らせる（同じものはくり返さない）', async () => {
        initLocale('ja', 'ja');
        try {
            const { h, clock, scheduler, emit } = makeScheduler();
            const note = mkTmp('notice');
            scheduler.open(note);
            h.runs[0].resolve({ status: 'ok', result: emptyResult({ uploaded: 3, downloaded: 2, merged: 1, deleted: 4, deletedFiles: ['a.md', 'b.md', 'c.md', 'd.md'] }) });
            await flush();
            expect(h.notices).toEqual([]);   // 送った・受け取った・混ぜた・消した — ふだんは知らせない
            const next = async (o: AutoSyncOutcome) => {
                emit(note, 'x.md');
                await clock.advance(30_000);
                h.runs[h.runs.length - 1].resolve(o);
                await flush();
            };
            await next({ status: 'ok', result: emptyResult({ keptBoth: 1, keptBothFiles: ['photo.png'] }) });
            expect(h.notices.length).toBe(1);
            expect(h.notices[0].n.level).toBe('warning');
            expect(h.notices[0].n.text).toContain('photo.png');
            expect(h.notices[0].n.text).toContain('両方の内容を残した');
            expect(h.notices[0].n.text).toContain(path.basename(note));   // どの note か
            await next({ status: 'ok', result: emptyResult({ deleteFailed: 1, deleteFailedFiles: ['locked.md'] }) });
            expect(h.notices.length).toBe(2);
            expect(h.notices[1].n.text).toContain('locked.md');
            await next({ status: 'ok', result: emptyResult({ deleteFailed: 1, deleteFailedFiles: ['locked.md'] }) });
            expect(h.notices.length).toBe(2);   // 同じ消せなかったものは同期のたびにくり返さない
            await next({ status: 'ok', result: emptyResult({ deletesDeclined: 5 }), heldDeletes: { goneLocally: 5, goneOnS3: 0 } });
            expect(h.notices.length).toBe(3);
            expect(h.notices[2].n.text).toContain('5 件');
            expect(h.notices[2].n.text).toContain('消さずに');
            expect(h.notices[2].n.text).toContain('「S3 同期」');
            await next({ status: 'ok', result: emptyResult({ deletesDeclined: 5 }), heldDeletes: { goneLocally: 5, goneOnS3: 0 } });
            expect(h.notices.length).toBe(3);   // 止めたままなら同期のたびにくり返さない
            await next(OK);
            await next({ status: 'ok', result: emptyResult({ deletesDeclined: 5 }), heldDeletes: { goneLocally: 5, goneOnS3: 0 } });
            expect(h.notices.length).toBe(4);   // いったん直ってからまた止めたら知らせる
            // 手動の同期は自分で知らせる（ここでは知らせない）
            await scheduler.runManual(note, async () => ({ status: 'ok', result: emptyResult({ keptBoth: 2, keptBothFiles: ['m1.md', 'm2.md'] }) }));
            expect(h.notices.length).toBe(4);
        } finally {
            initLocale('en', 'en');
        }
    });

    test('S3A-AC-3 失敗は続いている間 1 回だけ知らせ、自分ではやり直さず、次の変更（と次に開いたとき）でまた試す', async () => {
        const { h, clock, scheduler, emit, last } = makeScheduler();
        const note = mkTmp('fail');
        scheduler.open(note);
        h.runs[0].resolve({ status: 'failed', reason: 'Could not connect to S3.' });
        await flush();
        expect(h.notices.map((x) => x.n.level)).toEqual(['error']);
        expect(h.notices[0].n.text).toContain('Could not connect to S3.');
        expect(h.notices[0].n.text).toContain('next change');
        expect(last(note)).toEqual({ state: 'failed', at: clock.now(), reason: 'Could not connect to S3.' });
        await clock.advance(3_600_000);
        expect(h.runs.length).toBe(1);   // 自分ではやり直さない
        emit(note, 'a.md');               // 次の変更でまた試す
        await clock.advance(30_000);
        expect(h.runs.length).toBe(2);
        h.runs[1].resolve({ status: 'failed', reason: 'Could not connect to S3.' });
        await flush();
        expect(h.notices.length).toBe(1);   // 続いている間は 1 回だけ
        scheduler.close(note);
        scheduler.open(note);               // 次に開いたときもまた試す（続いている失敗なので知らせない）
        expect(h.runs.map((r) => r.ctx.kind)).toEqual(['open', 'change', 'open']);
        h.runs[2].resolve({ status: 'failed', reason: 'Could not connect to S3.' });
        await flush();
        expect(h.notices.length).toBe(1);
        emit(note, 'a.md');
        await clock.advance(30_000);
        h.runs[3].resolve(OK);
        await flush();
        expect(last(note)).toEqual({ state: 'synced', at: clock.now() });
        expect(h.notices.length).toBe(1);
        emit(note, 'a.md');
        await clock.advance(30_000);
        h.runs[4].resolve({ status: 'failed', reason: 'The access key is wrong.' });
        await flush();
        expect(h.notices.length).toBe(2);   // 直ったあとにまた失敗したら知らせる
        expect(h.notices[1].n.text).toContain('The access key is wrong.');
        // 手動の同期の失敗は手動の道がエラーを出す（ここでは知らせない）— 続いている失敗として数える
        emit(note, 'a.md');
        await clock.advance(30_000);
        h.runs[5].resolve(OK);
        await flush();
        await scheduler.runManual(note, async () => ({ status: 'failed', reason: 'NoSuchBucket' }));
        expect(h.notices.length).toBe(2);
        expect(last(note)).toEqual({ state: 'failed', at: clock.now(), reason: 'NoSuchBucket' });
        emit(note, 'a.md');
        await clock.advance(30_000);
        h.runs[6].resolve({ status: 'failed', reason: 'NoSuchBucket' });
        await flush();
        expect(h.notices.length).toBe(2);
    });

    test('S3A-AC-3 同期の本体がすぐ投げても止まらない（失敗として知らせ、次の変更でまた同期する — 同時に 1 つの印を外し忘れない）', async () => {
        const { h, clock, scheduler, emit, last } = makeScheduler({ autoOk: true });
        const note = mkTmp('throw');
        scheduler.open(note);
        await flush();
        await scheduler.runManual(note, () => { throw new Error('boom'); });
        expect(last(note)).toEqual({ state: 'failed', at: clock.now(), reason: 'boom' });
        emit(note, 'a.md');
        expect(clock.timers.length).toBe(1);
        await clock.advance(30_000);
        expect(h.runs.map((r) => r.ctx.kind)).toEqual(['open', 'change']);
        expect(last(note)!.state).toBe('synced');
        let ran = 0;
        await scheduler.runManual(note, async () => { ran++; return OK; });
        expect(ran).toBe(1);
    });

    test('S3A-AC-3 状態: 同期中 → HH:MM に同期 → あと N 秒 → 同期中 → 失敗（理由）。手動の同期でも出し、オフにしたら消える', async () => {
        const { h, clock, scheduler, emit, last } = makeScheduler();
        const note = mkTmp('status');
        scheduler.open(note);
        expect(last(note)).toEqual({ state: 'syncing' });
        h.runs[0].resolve(OK);
        await flush();
        const at1 = clock.now();
        expect(last(note)).toEqual({ state: 'synced', at: at1 });
        emit(note, 'a.md');
        expect(last(note)).toEqual({ state: 'pending', remainingMs: 30_000 });
        await clock.advance(12_000);
        expect(scheduler.statusOf(note)).toEqual({ state: 'pending', remainingMs: 18_000 });   // Tools タブを開いたときに頼む状態
        await clock.advance(18_000);
        expect(last(note)).toEqual({ state: 'syncing' });
        h.runs[1].resolve({ status: 'failed', reason: 'NoSuchBucket: the bucket does not exist' });
        await flush();
        expect(last(note)).toEqual({ state: 'failed', at: clock.now(), reason: 'NoSuchBucket: the bucket does not exist' });
        // 手動の同期でも出す
        const done = scheduler.runManual(note, async () => OK);
        expect(last(note)).toEqual({ state: 'syncing' });
        await done;
        expect(last(note)).toEqual({ state: 'synced', at: clock.now() });
        h.settings.enabled = false;
        scheduler.refresh();
        expect(last(note)).toEqual({ state: 'off' });
        expect(scheduler.statusOf(note)).toEqual({ state: 'off' });
        expect(scheduler.statusOf(mkTmp('never-opened'))).toEqual({ state: 'off' });
    });
});

// ────────────────────────────────────────────────
// S3A-AC-3 2026-12-11 のレビューで足したもの（知らせと状態）
// ────────────────────────────────────────────────

class FakeFsWatcher extends EventEmitter {
    closed = false;
    close(): void { this.closed = true; }
}

test.describe('S3A-AC-3 レビュー（知らせと状態）: 閉じたあとの失敗・オフ・ほかの note と同じ失敗・消さずに止めている・見張れない・あと N 秒の送り方・通信の時間の上限', () => {
    test('S3A-AC-3 知らせる前に閉じた失敗は、開き直したあとの失敗で知らせる。オフにしたら失敗の続きを忘れる（オンに戻しても古い「失敗」を出さない）', async () => {
        const { h, clock, scheduler, emit, last } = makeScheduler();
        const note = mkTmp('fail-closed');
        scheduler.open(note);
        scheduler.close(note);   // 開いたときの同期の途中で閉じた
        h.runs[0].resolve({ status: 'failed', reason: 'Could not connect to S3.' });
        await flush();
        expect(h.notices).toEqual([]);   // 閉じた note には知らせない
        scheduler.open(note);
        h.runs[1].resolve({ status: 'failed', reason: 'Could not connect to S3.' });
        await flush();
        expect(h.notices.map((x) => x.n.level)).toEqual(['error']);   // まだ知らせていなかった — 今知らせる
        emit(note, 'a.md');
        await clock.advance(30_000);
        h.runs[2].resolve({ status: 'failed', reason: 'Could not connect to S3.' });
        await flush();
        expect(h.notices.length).toBe(1);   // 続いている間は 1 回
        expect(last(note)!.state).toBe('failed');
        h.settings.enabled = false;
        scheduler.refresh();
        h.settings.enabled = true;
        scheduler.refresh();
        expect(last(note)).toEqual({ state: 'idle' });
        emit(note, 'a.md');
        await clock.advance(30_000);
        h.runs[3].resolve({ status: 'failed', reason: 'Could not connect to S3.' });
        await flush();
        expect(h.notices.length).toBe(2);   // オンにし直したあとの失敗は新しい失敗
    });

    test('S3A-AC-3 同じ理由の失敗は note をまたいで 1 回だけ知らせる（ネットが無いまま開いた note の数だけ並べない）— 状態は note ごと。違う理由は知らせる', async () => {
        const { h, scheduler, last } = makeScheduler();
        const notes = [mkTmp('offline-1'), mkTmp('offline-2'), mkTmp('offline-3')];
        for (const n of notes) scheduler.open(n);
        expect(h.runs.length).toBe(3);
        for (const r of h.runs) r.resolve({ status: 'failed', reason: 'Could not connect to S3.' });
        await flush();
        expect(h.notices.length).toBe(1);
        for (const n of notes) expect(last(n)).toMatchObject({ state: 'failed', reason: 'Could not connect to S3.' });
        const other = mkTmp('wrong-key');
        scheduler.open(other);
        h.runs[3].resolve({ status: 'failed', reason: 'The access key is wrong.' });
        await flush();
        expect(h.notices.length).toBe(2);
        expect(h.notices[1].n.text).toContain('The access key is wrong.');
    });

    test('S3A-AC-3 消さずに止めているものがある間は状態「消すかどうかの確かめが要ります」（title に中身）。決めたら消える。手動の「そのまま」でも出す。書いている途中で飛ばしたファイルは N 秒あとにもう一度', async () => {
        const { h, clock, scheduler, emit, last } = makeScheduler();
        const note = mkTmp('held-status');
        scheduler.open(note);
        h.runs[0].resolve({ status: 'ok', result: emptyResult({ deletesDeclined: 3 }), heldDeletes: { goneLocally: 0, goneOnS3: 3 } });
        await flush();
        expect(last(note)).toMatchObject({ state: 'held', at: clock.now() });
        expect((last(note) as { reason: string }).reason).toContain('3 on S3');
        expect(h.notices.length).toBe(1);
        await scheduler.runManual(note, async () => OK);   // 手動の同期で決めた
        expect(last(note)).toEqual({ state: 'synced', at: clock.now() });
        await scheduler.runManual(note, async () => ({ status: 'ok', result: emptyResult({ deletesDeclined: 1 }), heldDeletes: { goneLocally: 1, goneOnS3: 0 } }));
        expect(last(note)!.state).toBe('held');
        expect(h.notices.length).toBe(1);   // 手動の同期は自分で聞いた — 知らせない
        // 書いている途中かもしれないので今回は飛ばしたファイルがある（開く前に書いた — 知らせは来ない）— N 秒あとにもう一度
        emit(note, 'a.md');
        await clock.advance(30_000);
        h.runs[1].resolve({ status: 'ok', result: emptyResult({ busySkipped: ['a.md'] }) });
        await flush();
        expect(last(note)).toEqual({ state: 'pending', remainingMs: 30_000 });
        await clock.advance(30_000);
        expect(h.runs.length).toBe(3);
    });

    test('S3A-AC-3 見張れなくなったら（fs.watch の error — inotify の上限など）状態を「失敗」にして 1 回知らせ、少し待って張り直す（待つ時間は倍に）。張り直したら数える', async () => {
        const watchers: FakeFsWatcher[] = [];
        const cbs: Array<(ev: string, f: string | null) => void> = [];
        const fsNs = { watch: (_root: string, _o: { recursive: boolean }, cb: (ev: string, f: string | null) => void) => { const w = new FakeFsWatcher(); watchers.push(w); cbs.push(cb); return w; } };
        const clock = new FakeClock();
        const statuses: AutoSyncStatus[] = [];
        const notices: AutoSyncNotice[] = [];
        const runs: string[] = [];
        const scheduler = new S3AutoSyncScheduler({
            settings: () => ({ enabled: true, delaySeconds: 30 }),
            bucketPath: () => 'test-bucket/notes',
            watch: createFsWatch(fsNs as unknown as Parameters<typeof createFsWatch>[0], () => undefined),
            runAuto: async (_n, ctx) => { runs.push(ctx.kind); return OK; },
            status: (_n, st) => { statuses.push(st); },
            notify: (_n, n) => { notices.push(n); },
            t,
            clock,
            statSig: () => 'x',
        });
        const note = mkTmp('watch-error');
        scheduler.open(note);
        await flush();
        expect(watchers.length).toBe(1);
        expect(statuses[statuses.length - 1].state).toBe('synced');
        watchers[0].emit('error', new Error('ENOSPC: System limit for number of file watchers reached'));
        expect(watchers[0].closed).toBe(true);
        const st = statuses[statuses.length - 1] as { state: string; reason: string };
        expect(st.state).toBe('failed');
        expect(st.reason).toContain('cannot watch the note folder');
        expect(st.reason).toContain('ENOSPC');
        expect(notices.map((n) => n.level)).toEqual(['warning']);
        await clock.advance(29_999);
        expect(watchers.length).toBe(1);
        await clock.advance(1);
        expect(watchers.length).toBe(2);   // 張り直した
        expect(statuses[statuses.length - 1].state).toBe('synced');
        cbs[1]('change', 'a.md');   // 張り直した見張りで数える
        expect(statuses[statuses.length - 1]).toEqual({ state: 'pending', remainingMs: 30_000 });
        await clock.advance(30_000);
        expect(runs).toEqual(['open', 'change']);
        // また見張れなくなった — 知らせは 1 回のまま、待つ時間は倍（60 秒）
        watchers[1].emit('error', new Error('EPERM'));
        expect(notices.length).toBe(1);
        await clock.advance(30_000);
        expect(watchers.length).toBe(2);
        await clock.advance(30_000);
        expect(watchers.length).toBe(3);
        scheduler.dispose();
    });

    test('S3A-AC-3 数え直すたびに「あと N 秒」を送らない（まとめて足した・消した数百のファイル — 1 秒に 1 回まで、その時の残りを送る）', async () => {
        const { h, clock, scheduler, emit, last } = makeScheduler({ autoOk: true });
        const note = mkTmp('throttle');
        scheduler.open(note);
        await flush();
        const from = h.statuses.length;
        const pendings = () => h.statuses.slice(from).filter((s) => s.st.state === 'pending');
        for (let i = 0; i < 300; i++) emit(note, `images/p${i}.png`);
        expect(pendings().length).toBe(1);
        expect(last(note)).toEqual({ state: 'pending', remainingMs: 30_000 });
        await clock.advance(500);
        for (let i = 0; i < 100; i++) emit(note, `images/q${i}.png`);
        expect(pendings().length).toBe(1);
        await clock.advance(500);   // 1 秒たった — まとめて 1 回（最後に数え直したときからの残り）
        expect(pendings().length).toBe(2);
        expect(last(note)).toEqual({ state: 'pending', remainingMs: 29_500 });
        await clock.advance(29_500);
        expect(h.runs.length).toBe(2);   // 同期は 1 回
        expect(pendings().length).toBe(2);
    });

    test('S3A-AC-3 S3 の通信に時間の上限（つながるまで 10 秒・何も届かない間 60 秒）— 背景の同期が止まったままにならない（自動同期も「S3 同期」も待ち続けない）', async () => {
        const c = createS3({ accessKeyId: 'AKIAFAKE', secretAccessKey: 'fake-secret', region: 'us-east-1' });
        const handler = c.config.requestHandler as unknown as { config?: Record<string, unknown>; configProvider?: Promise<Record<string, unknown>> };
        const cfg = handler.config || (handler.configProvider ? await handler.configProvider : {});
        expect(cfg.connectionTimeout).toBe(10_000);
        expect(cfg.socketTimeout).toBe(60_000);
    });
});

// ────────────────────────────────────────────────
// S3A-AC-4 設定と README
// ────────────────────────────────────────────────

test.describe('S3A-AC-4 設定（VS Code・デスクトップ版）と README', () => {
    const KEYS = ['config.s3AutoSync.title', 'config.s3AutoSync.description', 'config.s3AutoSyncDelay.title', 'config.s3AutoSyncDelay.description'];

    test('S3A-AC-4 設定 2 つが VS Code（package.json・7 つの言語の説明）とデスクトップ版の設定の画面に出る', () => {
        const pkg = readJson(path.join(ROOT, 'package.json'));
        const awsCat = pkg.contributes.configuration.find((c: any) => c.id === 'fractal.aws');
        // spec 20261214-1335-sync-global-defaults（2026-12-14 の改め）: 古い fractal.s3AutoSync は使わない（deprecated — 自動同期は Fractal の設定）。
        // 秒数は「同期（S3 / Google Drive）」の見出し（id fractal.sync）へ移った（キーは同じ）
        expect(awsCat.properties['fractal.s3AutoSync']).toEqual({
            title: '%config.s3AutoSync.title%', type: 'boolean', default: false, scope: 'application', description: '%config.s3AutoSync.description%', order: 5,
            deprecationMessage: '%config.deprecated.s3AutoSync%',
        });
        const syncCat = pkg.contributes.configuration.find((c: any) => c.id === 'fractal.sync');
        expect(awsCat.properties['fractal.s3AutoSyncDelay']).toBeUndefined();
        expect(syncCat.properties['fractal.s3AutoSyncDelay']).toEqual({
            title: '%config.s3AutoSyncDelay.title%', type: 'integer', default: 30, minimum: 5, maximum: 3600, scope: 'application',
            description: '%config.s3AutoSyncDelay.description%', order: 1,
        });
        // 2026-12-11 のレビュー: ユーザーの設定だけ（開いた workspace の .vscode/settings.json が、使う人の選んでいない自動同期をオンにできない）
        expect(awsCat.properties['fractal.s3AutoSync'].scope).toBe('application');
        expect(syncCat.properties['fractal.s3AutoSyncDelay'].scope).toBe('application');
        const files = fs.readdirSync(ROOT).filter((f) => /^package\.nls(\.[a-z-]+)?\.json$/.test(f)).sort();
        expect(files.length).toBe(7);
        const texts: Record<string, Record<string, string>> = {};
        for (const f of files) {
            texts[f] = readJson(path.join(ROOT, f));
            for (const k of KEYS) expect(typeof texts[f][k] === 'string' && texts[f][k].length > 0, `${f}: ${k}`).toBe(true);
            // 古い設定の説明（使われない — Fractal の設定で決める）
            expect(texts[f]['config.s3AutoSync.description'], f).toContain('Fractal');
            expect(texts[f]['config.deprecated.s3AutoSync'], f).toContain('Fractal');
            expect(texts[f]['config.s3AutoSyncDelay.description'], f).toMatch(/5.3600/);
        }
        // 言語ごとに訳してある（英語のままではない）
        for (const f of files.filter((x) => x !== 'package.nls.json')) {
            expect(texts[f]['config.s3AutoSync.title'], f).not.toBe(texts['package.nls.json']['config.s3AutoSync.title']);
        }
        // spec 20261214-0000-gdrive-sync D6: Google Drive の note も同じ設定で自動同期する — 見出しは S3 / Google Drive（キーは同じ）
        expect(texts['package.nls.ja.json']['config.s3AutoSync.title']).toBe('自動同期（S3 / Google Drive）');
        // デスクトップ版の設定の画面（ADRL-0141 — package.json から欄を作る）: AWS のところに出て、秒数は 5〜3600 に収めて書く
        const ja = readJson(path.join(ROOT, 'package.nls.ja.json'));
        const en = readJson(path.join(ROOT, 'package.nls.json'));
        const sections = buildSettingsSchema(pkg, ja, en);
        const awsSec = sections.find((s) => s.title === 'AWS（S3 同期・翻訳）')!;
        // spec 20261214-1335-sync-global-defaults（2026-12-14 の改め）: 古い fractal.s3AutoSync は出さない（deprecated）・秒数は「同期（S3 /
        // Google Drive）」の見出し。2026-12-15 の改め: 既定の S3 バケット fractal.s3Bucket は無い（S3 の置き場所は Fractal の設定）
        expect(awsSec.fields.map((f) => f.key)).toEqual(['awsAccessKeyId', 'awsSecretAccessKey', 'awsRegion', 'translateTerminology']);
        expect(findField(sections, 's3AutoSync')).toBeUndefined();
        expect(sections.find((s) => s.title === '同期（S3 / Google Drive）')!.fields.map((f) => f.key)).toEqual(['s3AutoSyncDelay']);
        const delay = findField(sections, 's3AutoSyncDelay')!;
        expect(delay).toMatchObject({ kind: 'number', min: 5, max: 3600, defaultValue: 30, title: '自動同期までの秒数' });
        expect(delay.description).toContain('数え直します');
        expect(checkSettingValue(delay, 99999)).toEqual({ ok: true, value: 3600 });
        expect(checkSettingValue(delay, 1)).toEqual({ ok: true, value: 5 });

    });

    test('S3A-AC-4 README（英語・日本語）に自動同期の設定と、削除を件数で確かめなくなったこと', () => {
        const en = fs.readFileSync(path.join(ROOT, 'README.md'), 'utf8');
        const ja = fs.readFileSync(path.join(ROOT, 'README.ja.md'), 'utf8');
        for (const s of [en, ja]) {
            expect(s).toContain('`fractal.s3AutoSync`');
            expect(s).toContain('`fractal.s3AutoSyncDelay`');
            expect(s).toMatch(/\| `fractal\.s3AutoSync` \|.*\| `false` \|/);
            expect(s).toMatch(/\| `fractal\.s3AutoSyncDelay` \|.*\| `30` \|/);
        }
        expect(en).toContain('**Auto sync (optional, off by default)**');
        expect(en).toContain('Deletes are not confirmed by count any more');
        expect(en).not.toContain('If many files disappeared since the last sync');
        expect(ja).toContain('**自動同期（使うときだけ。既定はオフ）**');
        expect(ja).toContain('消した件数では確かめなくなりました');
        expect(ja).not.toContain('前回の同期のあとに多くのファイルが消えていた');
        // 2026-12-11 のレビュー: 自動同期は最初の「S3 同期」のあとから・止めた削除は決めるまで続く・デスクトップ版も S3 の同期を使える
        expect(en).toContain('It starts only after this computer has synced the note to that S3 path once with the Sync button');
        expect(en).toContain('Until you decide, every sync');
        expect(en).not.toMatch(/\*\*Not in the desktop app yet\*\* — S3 sync/);
        expect(ja).toContain('自動同期が始まるのは、このコンピューターでその note をその S3 のパスへ 1 回「S3 同期」のボタンで同期したあとです');
        expect(ja).toContain('決めるまでは、どの同期');
        expect(ja).not.toMatch(/\*\*デスクトップ版でまだできないこと\*\* — S3 の同期/);
        const electronReadme = fs.readFileSync(path.join(ROOT, 'electron', 'README.md'), 'utf8');
        expect(electronReadme).not.toContain('no AWS settings here');
        // 用語の説明（docs/fractal/CONTEXT.md）も同じ決まり（件数の確かめは無い・自動同期の節がある）
        const context = fs.readFileSync(path.join(ROOT, 'docs', 'fractal', 'CONTEXT.md'), 'utf8');
        expect(context).not.toContain('≥ 10 and ≥ 30 % of the baseline, ≥ 3 and ≥ 50 %, everything gone on one side');
        expect(context).toContain('### Auto Sync（自動同期）');
        expect(context).toContain('**Held Delete**');
    });
});
