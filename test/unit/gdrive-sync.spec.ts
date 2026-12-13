/**
 * gdrive-sync — Google Drive の相手（src/gdrive-sync-remote.ts）で、S3 と同じ同期の仕組み（3-way・競合の写し・ゴミ箱・削除の止め方・自動同期・
 * 知らせ）が動くこと（spec 20261214-0000-gdrive-sync D3〜D5 / ADR-0020）
 *
 * 本物の Google には出ない: test/utils/fake-drive.ts のメモリの中の Drive v3（REST）を src/gdrive-api.ts の DriveApi に fetch として渡す。
 * 2 台のマシン（手元のフォルダ・基準の置き場・OS のゴミ箱）が同じ Drive の `Fractal/<ノート>` へ同期する。provider の配線は本物の
 * NotesEditorProvider を偽の vscode で開く（s3-auto-sync.spec.ts と同じ形の harness）。
 *
 * GDS-AC-1: 置き場所（マイドライブの Fractal/<ノート> — Fractal の印）・3-way で混ぜる・画像は競合の写し・消したものは Drive のゴミ箱（消えない）と
 *           手元の OS のゴミ箱・書く直前に版が変わった / 確かめてから書くまでに版が入った / 同じ名前が同時に作られた → 上書きせずに取り直して
 *           混ぜ直す・note のフォルダが無い / ゴミ箱なら何も消さずに止める・全部消えたら聞く・呼び出しの上限は待って取り直し、続けば知らせる
 *           （自動同期は続く間 1 回）・共有の設定（permissions）を一度も作らない・Remote Delete & Upload / Local Delete & Download・
 *           大きいファイル（resumable）・一覧は relPath を 1 つに絞る・provider は Drive の note を Drive の相手と Drive の文で同期する
 */
import { test, expect } from '@playwright/test';
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as url from 'url';
import { FakeDrive, MY_DRIVE_ROOT, driveError, type FakeRequest } from '../utils/fake-drive';
import { DriveApi, DriveApiError, MAX_RETRIES, SIMPLE_UPLOAD_MAX } from '../../src/gdrive-api';
import { GDriveSyncRemote, GDriveFolderMissingError, GDRIVE_LOCATION_PREFIX } from '../../src/gdrive-sync-remote';
import { createDriveNoteFolder, ensureFractalRoot, listDriveNotes, getDriveNoteFolder, freeNoteFolderName, FRACTAL_ROLE_KEY } from '../../src/gdrive-layout';
import { gdriveNoteSyncTarget, gdriveErrorText, GDRIVE_SYNC_TEXTS, GDriveNotSignedInError } from '../../src/notes-gdrive-sync';
import { syncNoteWithRemote, remoteDeleteAndUploadNote, localDeleteAndDownloadNote, type SyncDeps } from '../../src/sync-operations';
import { readNoteSyncLocation, readNoteSyncLocationForPrune, parseGDriveLocation } from '../../src/note-sync-location';
import { AutoSyncScheduler, type AutoSyncClock, type AutoSyncNotice, type AutoSyncOutcome } from '../../src/sync-auto';
import { listSyncBases, pruneSyncBases, defaultSyncBaseRoot } from '../../src/sync-base';
import { initLocale, t } from '../../src/i18n/messages';

const ROOT = path.resolve(__dirname, '../..');
const SRC_PREFIX = path.join(ROOT, 'src') + path.sep;
const NOW = (): Date => new Date(2026, 11, 14, 15, 30, 0);
initLocale('en', 'en');

const tmpRoots: string[] = [];
function mkTmp(tag: string): string {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), `gdsync-${tag}-`));
    tmpRoots.push(d);
    return d;
}
test.afterAll(() => {
    for (const d of tmpRoots) fs.rmSync(d, { recursive: true, force: true });
});

const png = (...b: number[]) => Buffer.from([0x89, 0x50, 0x4e, 0x47, ...b]);
const sha = (b: Buffer) => crypto.createHash('sha256').update(b).digest('hex');

/** Drive の口（偽の Drive・待たない時計 — 待った ms を覚える） */
function apiFor(drive: FakeDrive, sleeps: number[] = []): DriveApi {
    return new DriveApi({ auth: { token: async () => drive.token }, fetch: drive.fetch, sleep: async (ms) => { sleeps.push(ms); }, random: () => 0 });
}

/** 共有の設定（permissions）を一度も呼ばない・送らない */
function expectNoPermissions(drive: FakeDrive): void {
    expect(drive.requests.filter((r) => /permission/i.test(r.path)).map((r) => r.path)).toEqual([]);
    for (const r of drive.requests) {
        const body = r.body.toString('latin1');
        expect(/"(role|permissions|writersCanShare|copyRequiresWriterPermission)"/.test(body), `${r.method} ${r.path}`).toBe(false);
    }
}

/** 1 台のマシン（note のフォルダ・基準の置き場・OS のゴミ箱） */
class Machine {
    readonly dir: string;
    readonly baseRoot: string;
    readonly trashDir: string;
    readonly trashed: string[] = [];
    readonly sleeps: number[] = [];
    private tick = 0;

    constructor(readonly name: string, readonly drive: FakeDrive, readonly folderId: string) {
        const root = mkTmp(name);
        this.dir = path.join(root, 'shop');
        fs.mkdirSync(this.dir);
        this.baseRoot = path.join(root, 'home', '.fractal', 'sync-base');
        this.trashDir = path.join(root, 'trash');
        fs.mkdirSync(this.trashDir);
    }

    write(rel: string, content: string | Buffer): void {
        const p = path.join(this.dir, rel);
        fs.mkdirSync(path.dirname(p), { recursive: true });
        fs.writeFileSync(p, content);
        const tt = new Date(Date.UTC(2026, 11, 14) + (++this.tick) * 1000);
        fs.utimesSync(p, tt, tt);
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

    api(): DriveApi {
        return apiFor(this.drive, this.sleeps);
    }

    remote(): GDriveSyncRemote {
        return new GDriveSyncRemote({ api: this.api(), folderId: this.folderId });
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

    async sync(extra: Partial<SyncDeps> = {}) {
        return syncNoteWithRemote(this.remote(), this.dir, () => undefined, this.deps(extra));
    }
}

/** Fractal/shop を作り、2 台を同期しきった状態にする（A が作って送り、B が受け取る） */
async function bothSynced(files: Record<string, string | Buffer>) {
    const drive = new FakeDrive();
    const folder = await createDriveNoteFolder(apiFor(drive), 'shop');
    const a = new Machine('a', drive, folder.id), b = new Machine('b', drive, folder.id);
    for (const [rel, c] of Object.entries(files)) a.write(rel, c);
    await a.sync();
    await b.sync();
    for (const rel of Object.keys(files)) expect(b.read(rel), `B got ${rel}`).toBe(a.read(rel));
    return { drive, folder, a, b };
}

test.describe('GDS-AC-1 Google Drive の相手で S3 と同じ同期（偽の Drive）', () => {
    test('GDS-AC-1 置き場所はマイドライブの Fractal/<ノート>（Fractal の印 appProperties）。2 台で 3-way に混ぜ・同じ所は両方残し・画像は競合の写し・消したものは Drive のゴミ箱（消えない）と手元の OS のゴミ箱へ。下のフォルダも作る。基準は gdrive:<フォルダの id>', async () => {
        const drive = new FakeDrive();
        const folder = await createDriveNoteFolder(apiFor(drive), 'shop');
        const roots = drive.children(MY_DRIVE_ROOT).filter((f) => f.name === 'Fractal');
        expect(roots.length).toBe(1);
        expect(roots[0].appProperties).toEqual({ [FRACTAL_ROLE_KEY]: 'root' });
        expect(drive.mustGet(folder.id)).toMatchObject({ name: 'shop', parents: [roots[0].id], appProperties: { [FRACTAL_ROLE_KEY]: 'note' }, mimeType: 'application/vnd.google-apps.folder' });
        // 2 つ目のノートは同じ Fractal/ の下（作り直さない）
        await createDriveNoteFolder(apiFor(drive), 'diary');
        expect(drive.children(MY_DRIVE_ROOT).filter((f) => f.name === 'Fractal').length).toBe(1);
        expect((await listDriveNotes(apiFor(drive))).map((n) => n.name)).toEqual(['diary', 'shop']);

        const a = new Machine('a', drive, folder.id), b = new Machine('b', drive, folder.id);
        a.write('doc.md', 'L1\nL2\nL3\nL4\n');
        a.write('clash.md', 'title\nsame line\nend\n');
        a.write('images/pic.png', png(1));
        a.write('gone.md', 'bye\n');
        a.write('pages/deep/x.md', 'x\n');
        const first = await a.sync();
        expect(first.uploaded).toBe(5);
        expect(drive.tree(folder.id)).toEqual({
            'doc.md': 'L1\nL2\nL3\nL4\n', 'clash.md': 'title\nsame line\nend\n', 'images/pic.png': png(1).toString('utf8'), 'gone.md': 'bye\n', 'pages/deep/x.md': 'x\n',
        });
        await b.sync();
        expect(b.files()).toEqual(a.files());

        b.write('doc.md', 'L1\nL2\nL3\nL4 from B\n');
        b.write('clash.md', 'title\nB wrote this\nend\n');
        b.write('images/pic.png', png(2, 2));
        expect((await b.sync()).uploaded).toBe(3);
        a.write('doc.md', 'L1 from A\nL2\nL3\nL4\n');
        a.write('clash.md', 'title\nA wrote this\nend\n');
        a.write('images/pic.png', png(3, 3, 3));
        a.remove('gone.md');
        const r = await a.sync();
        expect(a.read('doc.md')).toBe('L1 from A\nL2\nL3\nL4 from B\n');
        expect(a.read('clash.md')).toBe('title\nA wrote this\nB wrote this\nend\n');
        expect(drive.text(drive.find(folder.id, 'doc.md')!.id)).toBe(a.read('doc.md'));
        expect(drive.text(drive.find(folder.id, 'clash.md')!.id)).toBe(a.read('clash.md'));
        // 画像: Drive の版を元の名前に、手元の版を「(conflict 日時)」の写しにして両方に置く
        const copy = 'images/pic (conflict 2026-12-14 1530).png';
        expect(fs.readFileSync(path.join(a.dir, 'images/pic.png'))).toEqual(png(2, 2));
        expect(fs.readFileSync(path.join(a.dir, copy))).toEqual(png(3, 3, 3));
        expect(drive.find(folder.id, copy)).not.toBeNull();
        // 手元で消した: Drive ではゴミ箱へ（消えない — Drive の画面で戻せる）
        const gone = Array.from(drive.files.values()).filter((f) => f.name === 'gone.md');
        expect(gone.length).toBe(1);
        expect(gone[0].trashed).toBe(true);
        expect(drive.find(folder.id, 'gone.md')).toBeNull();
        expect(r).toMatchObject({ merged: 1, keptBoth: 2, deleted: 1 });
        expect(r.keptBothFiles.sort()).toEqual(['clash.md', 'images/pic.png']);
        // もう 1 台は OS のゴミ箱へ
        const rb = await b.sync();
        expect(rb.deleted).toBe(1);
        expect(b.trashed).toEqual(['gone.md']);
        expect(b.files()).toEqual(a.files());
        const again = await a.sync();
        expect(again.uploaded + again.downloaded + again.merged + again.deleted).toBe(0);
        expect(listSyncBases(a.baseRoot).map((x) => [x.bucket, x.prefix])).toEqual([[`${GDRIVE_LOCATION_PREFIX}${folder.id}`, '']]);
        expectNoPermissions(drive);
    });

    test('GDS-AC-1 書く直前に Drive の版が変わっていた（一覧のあとにほかの端末が書いた — S3 の If-Match の代わりに書く前に版を確かめる）なら上書きせずに取り直して混ぜ直す', async () => {
        const { drive, folder, a } = await bothSynced({ 'r.md': 'one\ntwo\nthree\n' });
        const id = drive.find(folder.id, 'r.md')!.id;
        a.write('r.md', 'one A\ntwo\nthree\n');
        let raced = false;
        drive.onRequest = (req, d) => {
            // 書く前の確かめ（files.get）の直前に、ほかの端末が同じファイルの別の所を書いた
            if (!raced && req.method === 'GET' && req.path === `/drive/v3/files/${id}` && !req.query.get('alt')) { raced = true; d.write(id, 'one\ntwo\nthree B\n'); }
        };
        const before = drive.mustGet(id).revisions.length;
        const r = await a.sync();
        expect(raced).toBe(true);
        expect(drive.text(id)).toBe('one A\ntwo\nthree B\n');
        expect(a.read('r.md')).toBe('one A\ntwo\nthree B\n');
        expect(r.merged).toBe(1);
        // 古い判定のままの中身は送っていない（ほかの端末の版 + 混ぜた版の 2 つだけ増えた）
        expect(drive.mustGet(id).revisions.length).toBe(before + 2);
        expectNoPermissions(drive);
    });

    test('GDS-AC-1 確かめてから書くまでの間にほかの版が入った（書いたあとに版の並びで分かる）なら、その版を先頭に戻してから取り直して混ぜ直す（どちらの変更も消えない）', async () => {
        const { drive, folder, a } = await bothSynced({ 'r.md': 'one\ntwo\nthree\n' });
        const id = drive.find(folder.id, 'r.md')!.id;
        a.write('r.md', 'one A\ntwo\nthree\n');
        let raced = false;
        drive.onRequest = (req, d) => {
            // 中身を置き換える upload の直前に、ほかの端末が書いた（Drive に条件付きの書き込みは無い — この間は防げない）
            if (!raced && req.method === 'PATCH' && req.path === `/upload/drive/v3/files/${id}`) { raced = true; d.write(id, 'one\ntwo\nthree B\n'); }
        };
        const r = await a.sync();
        expect(raced).toBe(true);
        const revs = drive.mustGet(id).revisions.map((x) => x.body.toString('utf8'));
        // [前の版, ほかの端末の版, 自分の版（埋もれた版の上）, ほかの端末の版を先頭に戻した版, 混ぜた版]
        expect(revs.slice(-4)).toEqual(['one\ntwo\nthree B\n', 'one A\ntwo\nthree\n', 'one\ntwo\nthree B\n', 'one A\ntwo\nthree B\n']);
        expect(a.read('r.md')).toBe('one A\ntwo\nthree B\n');
        expect(r.merged).toBe(1);
        expectNoPermissions(drive);
    });

    test('GDS-AC-1 同じ名前のファイルを 2 台が同時に作った（Drive は同じ名前を作れる）: 古いほうを使い、こちらのものはゴミ箱へ入れて混ぜ直す（1 つに絞る）', async () => {
        const { drive, folder, a } = await bothSynced({ 'keep.md': 'k\n' });
        a.write('new.md', 'shared\nfrom A\n');
        let raced = false;
        drive.onRequest = (req, d) => {
            if (!raced && req.method === 'POST' && req.path === '/upload/drive/v3/files' && req.body.toString('utf8').includes('"name":"new.md"')) {
                raced = true;
                d.putFile('new.md', folder.id, 'shared\nfrom B\n', { createdTime: '2026-12-14T00:00:00.000Z' });
            }
        };
        await a.sync();
        expect(raced).toBe(true);
        const live = drive.children(folder.id, { trashed: false }).filter((f) => f.name === 'new.md');
        expect(live.length).toBe(1);
        expect(a.read('new.md')).toBe('shared\nfrom A\nfrom B\n');
        expect(drive.text(live[0].id)).toBe(a.read('new.md'));
        expect(drive.children(folder.id, { trashed: true }).filter((f) => f.name === 'new.md').length).toBe(1);
        // 一覧は同じ relPath を 1 つ（古いほう）にする。使わないほう（検索の遅れで 2 台とも自分が古いと見た）は、中身が違えば名前を変えて
        // 別のファイルに（隠すと、それを作った端末の中身が消える）、同じならゴミ箱へ
        drive.putFile('dup.md', folder.id, 'older\n', { createdTime: '2026-01-01T00:00:00.000Z' });
        const newer = drive.putFile('dup.md', folder.id, 'newer\n');
        drive.putFile('same.md', folder.id, 'same\n', { createdTime: '2026-01-01T00:00:00.000Z' });
        const sameCopy = drive.putFile('same.md', folder.id, 'same\n');
        drive.putFile('Doc', folder.id, '', { mimeType: 'application/vnd.google-apps.document' });   // Google のドキュメント — 中身を受け取れない
        drive.putFile('a/b.md', folder.id, 'slash in the name\n');                                   // 手元の名前にできない
        const entries = await a.remote().list();
        const dups = entries.filter((e) => e.relPath === 'dup.md');
        expect(dups.length).toBe(1);
        const older = drive.children(folder.id).find((f) => f.name === 'dup.md' && f.createdTime.startsWith('2026-01-01'))!;
        expect(dups[0].revision).toBe(older.revisions[0].id);
        const renamed = `dup (duplicate ${newer.id.slice(-6)}).md`;
        expect(drive.mustGet(newer.id).name).toBe(renamed);
        expect(entries.map((e) => e.relPath)).toContain(renamed);
        expect(drive.mustGet(sameCopy.id).trashed).toBe(true);
        expect(entries.filter((e) => e.relPath === 'same.md').length).toBe(1);
        expect(entries.map((e) => e.relPath)).not.toContain('Doc');
        expect(entries.map((e) => e.relPath).some((p) => p.includes('a/b'))).toBe(false);
        // 次の同期で、名前を変えた写しも手元に来る（どちらの中身も残る）
        await a.sync();
        expect(a.read('dup.md')).toBe('older\n');
        expect(a.read(renamed)).toBe('newer\n');
        expectNoPermissions(drive);
    });

    test('GDS-AC-1 note の Drive のフォルダがゴミ箱の中・無いときは、一覧を空と見なさず何も消さずに止める（Local Delete & Download も手元を消さない）', async () => {
        const { drive, folder, a } = await bothSynced({ 'a.md': 'a\n', 'b.md': 'b\n' });
        const before = a.files();
        drive.trash(folder.id);
        const e1 = await a.sync().catch((e) => e);
        expect(e1).toBeInstanceOf(GDriveFolderMissingError);
        // ゴミ箱の中（戻せる）と見えない（消された・ほかのアカウント・ほかのクライアント）で文を分ける（2026-12-14 のレビュー）
        expect(gdriveErrorText(e1, t)).toBe(t('gdriveFolderTrashed'));
        const e2 = await localDeleteAndDownloadNote(a.remote(), a.dir, () => undefined, a.deps()).catch((e) => e);
        expect(e2).toBeInstanceOf(GDriveFolderMissingError);
        drive.trash(folder.id, false);
        drive.purge(folder.id);
        const e3 = await a.sync().catch((e) => e);
        expect(e3).toBeInstanceOf(GDriveFolderMissingError);
        expect(gdriveErrorText(e3, t)).toBe(t('gdriveFolderMissing'));
        expect(a.files()).toEqual(before);
        expect(a.trashed).toEqual([]);
    });

    test('GDS-AC-1 削除の止め方: Drive の note のフォルダの中のファイルが全部ゴミ箱へ入った（フォルダは残る）なら、消す前に聞き、「そのまま」なら手元は消さない', async () => {
        const files: Record<string, string> = {};
        for (let i = 0; i < 4; i++) files[`n${i}.md`] = `note ${i}\n`;
        const { drive, folder, a } = await bothSynced(files);
        for (const f of drive.children(folder.id, { trashed: false })) drive.trash(f.id);
        const asked: Array<{ goneLocally: number; goneOnS3: number }> = [];
        const r = await a.sync({ confirmDeletes: async (info) => { asked.push(info); return 'skip'; } });
        expect(asked).toEqual([{ goneLocally: 0, goneOnS3: 4 }]);
        expect(r.deletesDeclined).toBe(4);
        expect(a.files().length).toBe(4);
        expect(a.trashed).toEqual([]);
    });

    test('GDS-AC-1 呼び出しの上限（429・403 rateLimitExceeded / userRateLimitExceeded）は待って取り直す（指数で待つ・Retry-After を守る）。続けば DriveApiError（rateLimited）で止め、Drive の文で知らせる', async () => {
        const { drive, folder, a } = await bothSynced({ 'x.md': 'x\n' });
        let n = 0;
        drive.onRequest = (req) => {
            if (req.method === 'GET' && req.path === '/drive/v3/files' && n < 3) {
                n++;
                if (n === 1) return driveError(429, 'rateLimitExceeded', 'Rate Limit Exceeded');
                if (n === 2) return driveError(403, 'userRateLimitExceeded', 'User Rate Limit Exceeded');
                return new Response(JSON.stringify({ error: { code: 429, message: 'slow down', errors: [{ reason: 'rateLimitExceeded' }] } }), { status: 429, headers: { 'retry-after': '7' } });
            }
        };
        a.write('x.md', 'x2\n');
        const r = await a.sync();
        expect(r.uploaded).toBe(1);
        expect(drive.text(drive.find(folder.id, 'x.md')!.id)).toBe('x2\n');
        expect(a.sleeps).toEqual([1000, 2000, 7000]);
        // 続く上限: MAX_RETRIES 回待ってから止める（同期を止めて知らせる）
        a.sleeps.length = 0;
        drive.onRequest = (req) => (req.method === 'GET' && req.path === '/drive/v3/files' ? driveError(429, 'rateLimitExceeded', 'Rate Limit Exceeded') : undefined);
        a.write('x.md', 'x3\n');
        const err = await a.sync().catch((e) => e);
        expect(err).toBeInstanceOf(DriveApiError);
        expect((err as DriveApiError).rateLimited).toBe(true);
        expect(a.sleeps.length).toBe(MAX_RETRIES);
        expect(gdriveErrorText(err, t)).toBe(t('gdriveRateLimited'));
        // 403 でも上限でないもの（権限が無い）は取り直さない
        const api = apiFor(drive, a.sleeps);
        a.sleeps.length = 0;
        drive.onRequest = () => driveError(403, 'insufficientFilePermissions', 'no');
        const e403 = await api.about().catch((e) => e);
        expect(e403).toBeInstanceOf(DriveApiError);
        expect((e403 as DriveApiError).rateLimited).toBe(false);
        expect(a.sleeps).toEqual([]);
        expectNoPermissions(drive);
    });

    test('GDS-AC-1 自動同期: Drive の同期先の失敗（上限・ログインしていない）は、続いている間 1 回だけ Drive の文で知らせる（開き直しても続き）。基準が無ければ「最初の同期はボタンで」', async () => {
        const { drive, folder, a } = await bothSynced({ 'x.md': 'x\n' });
        drive.onRequest = (req) => (req.path === '/drive/v3/files' ? driveError(429, 'rateLimitExceeded', 'Rate Limit Exceeded') : undefined);
        const notices: AutoSyncNotice[] = [];
        const outcomes: AutoSyncOutcome[] = [];
        let signedIn = true;
        const target = gdriveNoteSyncTarget({
            folderId: folder.id, localPath: a.dir, t,
            api: async () => { if (!signedIn) throw new GDriveNotSignedInError(); return a.api(); },
            problem: () => null,
        });
        const clock: AutoSyncClock = { now: () => 0, setTimeout: () => 1, clearTimeout: () => undefined };
        let established = true;
        const scheduler = new AutoSyncScheduler({
            settings: () => ({ enabled: true, delaySeconds: 30 }),
            bucketPath: () => `${GDRIVE_LOCATION_PREFIX}${folder.id}`,
            watch: () => ({ dispose: () => undefined }),
            runAuto: async () => {
                try {
                    const result = await target.sync(() => undefined, a.deps({ background: true }));
                    outcomes.push({ status: 'ok', result });
                    return { status: 'ok', result };
                } catch (e) {
                    const o: AutoSyncOutcome = { status: 'failed', reason: target.errorText(e) };
                    outcomes.push(o);
                    return o;
                }
            },
            status: () => undefined,
            notify: (_n, n) => notices.push(n),
            t,
            clock,
            noteLabel: () => 'shop',
            established: () => established,
            texts: () => GDRIVE_SYNC_TEXTS,
        });
        const settle = async () => { for (let i = 0; i < 50 && scheduler.isRunning(a.dir); i++) await new Promise((r) => setTimeout(r, 10)); };
        scheduler.open(a.dir);
        await settle();
        scheduler.close(a.dir);
        scheduler.open(a.dir);
        await settle();
        expect(outcomes.map((o) => o.status)).toEqual(['failed', 'failed']);
        expect(notices).toEqual([{ level: 'error', text: t('gdriveAutoSyncFailed').replace('{note}', 'shop').replace('{reason}', t('gdriveRateLimited')) }]);
        // 上限が解けて同期できた（失敗の続きが終わる — 知らせない）
        drive.onRequest = null;
        scheduler.close(a.dir);
        scheduler.open(a.dir);
        await settle();
        expect(outcomes.map((o) => o.status)).toEqual(['failed', 'failed', 'ok']);
        expect(notices.length).toBe(1);
        // 次の失敗（ログインしていない）は新しい失敗として 1 回（Drive の文）
        signedIn = false;
        scheduler.close(a.dir);
        scheduler.open(a.dir);
        await settle();
        expect(notices.length).toBe(2);
        expect(notices[1].text).toBe(t('gdriveAutoSyncFailed').replace('{note}', 'shop').replace('{reason}', t('gdriveNeedsSignIn')));
        // 基準が無い（新しいコンピューター）— 自動同期はせず「最初の同期はボタンで」（Drive の文）
        established = false;
        scheduler.close(a.dir);
        scheduler.open(a.dir);
        await settle();
        expect(notices[2]).toEqual({ level: 'warning', text: t('gdriveAutoSyncNeedsFirstSync').replace('{note}', 'shop') });
        scheduler.dispose();
    });

    test('GDS-AC-1 Remote Delete & Upload は見えるファイルだけを Drive のゴミ箱へ入れて（フォルダは残す）送り直し、Local Delete & Download は Drive から受け取り直す。どちらも基準を作り直す', async () => {
        const { drive, folder, a, b } = await bothSynced({ 'old.md': 'old\n', 'images/p.png': png(9) });
        const imagesDir = drive.find(folder.id, 'images/p.png')!.parents[0];
        a.remove('old.md');
        a.write('fresh.md', 'fresh\n');
        await remoteDeleteAndUploadNote(a.remote(), a.dir, () => undefined, a.deps());
        expect(drive.tree(folder.id)).toEqual({ 'fresh.md': 'fresh\n', 'images/p.png': png(9).toString('utf8') });
        expect(Array.from(drive.files.values()).filter((f) => f.name === 'old.md').every((f) => f.trashed)).toBe(true);
        expect(drive.mustGet(imagesDir).trashed).toBe(false);   // フォルダは残す（使う人が入れた見えないファイルを巻き込まない）
        const ldd = await localDeleteAndDownloadNote(b.remote(), b.dir, () => undefined, b.deps());
        expect(ldd.downloaded).toBe(2);
        expect(b.files()).toEqual(['fresh.md', 'images/p.png']);
        const r = await b.sync();
        expect(r.uploaded + r.downloaded + r.merged + r.deleted).toBe(0);
        expect(r.usedBase).toBe(true);
        expectNoPermissions(drive);
    });

    test('GDS-AC-1 大きいファイル（5MB を超える）は resumable でかたまりごとに送り、もう 1 台は同じ中身（sha256）を受け取る。受け取る間に変わった（md5 が一覧と違う）なら取り直す', async () => {
        const { drive, folder, a, b } = await bothSynced({ 'r.md': 'r\n' });
        const big = crypto.randomBytes(SIMPLE_UPLOAD_MAX + 3 * 1024 * 1024 + 123);
        a.write('files/big.bin', big);
        await a.sync();
        expect(drive.requests.some((q) => q.method === 'POST' && q.path === '/upload/drive/v3/files' && q.query.get('uploadType') === 'resumable')).toBe(true);
        expect(drive.requests.filter((q) => q.method === 'PUT').length).toBe(2);
        await b.sync();
        expect(sha(fs.readFileSync(path.join(b.dir, 'files/big.bin')))).toBe(sha(big));
        // 受け取る間に Drive の中身が変わった（一覧の md5 と違う）— 受け取り直す
        const id = drive.find(folder.id, 'r.md')!.id;
        drive.write(id, 'r2\n');
        let raced = false;
        drive.onRequest = (req: FakeRequest, d) => {
            if (!raced && req.path === `/drive/v3/files/${id}` && req.query.get('alt') === 'media') { raced = true; d.write(id, 'r3\n'); }
        };
        await b.sync();
        expect(raced).toBe(true);
        expect(b.read('r.md')).toBe('r3\n');
        expectNoPermissions(drive);
    });

    test('GDS-AC-1 Drive の口: 401 は access token を捨てて 1 回だけ取り直す。ページをたどって全部を見る。Fractal/ を同時に作っても 1 つに絞る（古いほう）', async () => {
        const drive = new FakeDrive();
        let calls = 0, invalidated = 0;
        const api = new DriveApi({ auth: { token: async () => (calls++ === 0 ? 'stale-token' : drive.token), invalidate: () => { invalidated++; } }, fetch: drive.fetch });
        expect((await api.about()).user?.emailAddress).toBe('person@example.com');
        expect(invalidated).toBe(1);
        // ページ（1 ページ 2 件）をたどる
        drive.maxPageSize = 2;
        const folder = await createDriveNoteFolder(apiFor(drive), 'paged');
        for (let i = 0; i < 5; i++) drive.putFile(`p${i}.md`, folder.id, `${i}\n`);
        const listed = await new GDriveSyncRemote({ api: apiFor(drive), folderId: folder.id }).list();
        expect(listed.map((e) => e.relPath).sort()).toEqual(['p0.md', 'p1.md', 'p2.md', 'p3.md', 'p4.md']);
        // Fractal/ をほかの端末が先に作っていた（同時に作った）— 古いほうを使い、こちらのものはゴミ箱へ
        const drive2 = new FakeDrive();
        let raced = false;
        drive2.onRequest = (req, d) => {
            if (!raced && req.method === 'POST' && req.path === '/drive/v3/files' && req.body.toString('utf8').includes('"name":"Fractal"')) {
                raced = true;
                d.mkdir('Fractal', MY_DRIVE_ROOT, { [FRACTAL_ROLE_KEY]: 'root' }, '2026-01-01T00:00:00.000Z');
            }
        };
        const rootId = await ensureFractalRoot(apiFor(drive2));
        const roots = drive2.children(MY_DRIVE_ROOT).filter((f) => f.name === 'Fractal');
        expect(roots.length).toBe(2);
        const older = roots.find((f) => f.createdTime.startsWith('2026-01-01'))!;
        expect(rootId).toBe(older.id);
        expect(roots.find((f) => f.id !== older.id)!.trashed).toBe(true);
        expect(await ensureFractalRoot(apiFor(drive2))).toBe(older.id);
        // ノートのフォルダとして使えるか（Fractal の印・ゴミ箱の外）
        const note = await createDriveNoteFolder(apiFor(drive2), 'shop');
        expect(await getDriveNoteFolder(apiFor(drive2), note.id)).toMatchObject({ id: note.id, name: 'shop' });
        expect(await getDriveNoteFolder(apiFor(drive2), older.id)).toBeNull();
        drive2.trash(note.id);
        expect(await getDriveNoteFolder(apiFor(drive2), note.id)).toBeNull();
        expect(freeNoteFolderName('shop', ['shop', 'shop-2'])).toBe('shop-3');
        expect(freeNoteFolderName('memo', ['shop'])).toBe('memo');
        expectNoPermissions(drive);
        expectNoPermissions(drive2);
    });

    test('GDS-AC-1 共有の設定（permissions）を作る口がコードに無い（Drive の口・相手・置き場所）', () => {
        for (const f of ['gdrive-api.ts', 'gdrive-sync-remote.ts', 'gdrive-layout.ts', 'notes-gdrive-sync.ts', 'gdrive-account.ts', 'gdrive-oauth.ts']) {
            const code = fs.readFileSync(path.join(ROOT, 'src', f), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').split('\n').map((l) => l.replace(/\/\/.*$/, '')).join('\n');
            expect(code, f).not.toMatch(/permissions|writersCanShare|anyoneWithLink|['"]role['"]/);
        }
    });

    test('GDS-AC-1 outline.note の同期先: googleDriveFolder があれば Drive（gdrive:<id>）、無ければ S3 の s3BucketPath。自動の掃除は Drive の note の基準を消さない（s3BucketPath が空でも）・Drive をやめて S3 もはっきり空にしたら消す', () => {
        const root = mkTmp('loc');
        const note = (name: string, ledger: Record<string, unknown>) => {
            const d = path.join(root, name);
            fs.mkdirSync(d, { recursive: true });
            fs.writeFileSync(path.join(d, 'outline.note'), JSON.stringify({ version: 1, rootIds: [], items: {}, ...ledger }));
            return d;
        };
        const drive = note('drive', { s3BucketPath: '', googleDriveFolder: { id: 'FOLDER_1', name: 'drive' } });
        const s3 = note('s3', { s3BucketPath: 'bucket/notes' });
        // Drive をやめて S3 のパスもはっきり空にした（2026-12-14 のレビュー: googleDriveFolder: null だけでは「はっきりやめた」にしない — 下の試験）
        const off = note('off', { googleDriveFolder: null, s3BucketPath: '' });
        const none = note('none', {});
        expect(readNoteSyncLocation(drive)).toEqual({ kind: 'gdrive', folder: { id: 'FOLDER_1', name: 'drive' } });
        expect(readNoteSyncLocation(s3)).toEqual({ kind: 's3', bucketPath: 'bucket/notes' });
        expect(readNoteSyncLocation(none)).toBeNull();
        expect(readNoteSyncLocationForPrune(drive)).toBe('gdrive:FOLDER_1');
        expect(readNoteSyncLocationForPrune(off)).toBe('');
        expect(readNoteSyncLocationForPrune(none)).toBeNull();
        expect(parseGDriveLocation('gdrive:FOLDER_1')).toBe('FOLDER_1');
        expect(parseGDriveLocation('bucket/notes')).toBeNull();
        expect(parseGDriveLocation("gdrive:x' or 'y")).toBeNull();
        // 自動の掃除（同期の基準）: Drive の note の基準は残り、Drive をやめた note の基準は消える
        const baseRoot = path.join(root, 'sync-base');
        const mk = (n: string, bucket: string) => {
            const key = crypto.createHash('sha256').update([path.resolve(n), bucket, ''].join('\u0000')).digest('hex').slice(0, 32);
            const d = path.join(baseRoot, key);
            fs.mkdirSync(d, { recursive: true });
            fs.writeFileSync(path.join(d, 'base.json'), JSON.stringify({ version: 1, note: path.resolve(n), bucket, prefix: '', established: true, updatedAt: new Date().toISOString(), files: {} }));
        };
        mk(drive, 'gdrive:FOLDER_1');
        mk(off, 'gdrive:FOLDER_2');
        const pruned = pruneSyncBases(baseRoot, { readBucketPath: readNoteSyncLocationForPrune });
        expect(pruned.map((p) => p.note)).toEqual([path.resolve(off)]);
        expect(listSyncBases(baseRoot).map((b) => b.note)).toEqual([path.resolve(drive)]);
    });
});

// ────────────────────────────────────────────────
// 2026-12-14 のレビュー（Drive の相手・置き場所・自動の掃除）
// ────────────────────────────────────────────────

/** その note・場所の基準の項目（base.json — 同期のあとに journal をまとめたもの） */
function baseEntryOf(m: Machine, rel: string): any {
    const b = listSyncBases(m.baseRoot).find((x) => x.note === path.resolve(m.dir));
    return b ? JSON.parse(fs.readFileSync(path.join(b.dir, 'base.json'), 'utf8')).files[rel] : undefined;
}

test.describe('GDS-AC-1 レビュー: Drive の受け取り直し・書いたあとの確かめ・resumable の Range・ノートのフォルダ・自動の掃除', () => {
    test('GDS-AC-1 Drive の Local Delete & Download: 受け取る間にほかの端末が書いた（受け取った中身の md5 が一覧と違う）ファイルは取り直して受け取る（途中で止めない — 手元は全部そろってから入れ替える）', async () => {
        const { drive, folder, b } = await bothSynced({ 'a.md': 'A v1\n', 'b.md': 'B v1\n' });
        const aId = drive.find(folder.id, 'a.md')!.id;
        b.write('mine.md', 'local only\n');
        let fired = false;
        drive.onRequest = (req, d) => {
            // a.md を受け取っている最中に、ほかの端末の自動同期が a.md を書いた
            if (!fired && req.path === `/drive/v3/files/${aId}` && req.query.get('alt') === 'media') { fired = true; d.write(aId, 'A v2 from the other computer\n'); }
        };
        const out = await localDeleteAndDownloadNote(b.remote(), b.dir, () => undefined, b.deps());
        expect(fired).toBe(true);
        expect(out.downloaded).toBe(2);
        expect(b.files()).toEqual(['a.md', 'b.md']);
        expect(b.read('a.md')).toBe('A v2 from the other computer\n');
        drive.onRequest = null;
        const r = await b.sync();
        expect(r.uploaded + r.downloaded + r.merged + r.deleted).toBe(0);
    });

    for (const how of ['the revision list cannot be read', 'putting back the buried revision fails'] as const) {
        test(`GDS-AC-1 Drive: 書いたあとの確かめが終わらない（${how}）と、書いたものとして基準に印を残し、次の同期で埋もれたほかの端末の版を混ぜる（どちらの変更も消えない）`, async () => {
            const { drive, folder, a } = await bothSynced({ 'r.md': 'one\ntwo\nthree\n' });
            const id = drive.find(folder.id, 'r.md')!.id;
            a.write('r.md', 'one A\ntwo\nthree\n');
            let raced = false;
            drive.onRequest = (req, d) => {
                // 確かめてから書くまでの間に、ほかの端末が別の所を書いた（その版はこちらの版の下に埋もれる）
                if (!raced && req.method === 'PATCH' && req.path === `/upload/drive/v3/files/${id}`) { raced = true; d.write(id, 'one\ntwo\nthree B\n'); return; }
                if (!raced) return;
                if (how === 'the revision list cannot be read' && req.method === 'GET' && req.path === `/drive/v3/files/${id}/revisions`) return driveError(503, 'backendError');
                if (how === 'putting back the buried revision fails' && /\/revisions\/[^/]+$/.test(req.path) && req.query.get('alt') === 'media') return driveError(503, 'backendError');
            };
            const r1 = await a.sync();
            expect(raced).toBe(true);
            expect(r1.uploaded).toBe(1);
            expect(drive.text(id)).toBe('one A\ntwo\nthree\n');                 // 先頭はこちらの版（ほかの端末の版は埋もれたまま）
            expect(baseEntryOf(a, 'r.md').unverified).toMatchObject({ since: expect.any(String), mine: expect.any(String) });
            drive.onRequest = null;
            const r2 = await a.sync();
            expect(r2.merged).toBe(1);
            expect(drive.text(id)).toBe('one A\ntwo\nthree B\n');
            expect(a.read('r.md')).toBe('one A\ntwo\nthree B\n');
            expect(baseEntryOf(a, 'r.md').unverified).toBeUndefined();
            const r3 = await a.sync();
            expect(r3.uploaded + r3.downloaded + r3.merged).toBe(0);
            expectNoPermissions(drive);
        });
    }

    test('GDS-AC-1 Drive: 混ぜられないもの（画像）で書いたあとの確かめが終わらなかったら、次の同期で埋もれた版を競合の写しにして両方に置く', async () => {
        const { drive, folder, a } = await bothSynced({ 'images/p.png': png(1) });
        const id = drive.find(folder.id, 'images/p.png')!.id;
        a.write('images/p.png', png(2));
        let raced = false;
        drive.onRequest = (req, d) => {
            if (!raced && req.method === 'PATCH' && req.path === `/upload/drive/v3/files/${id}`) { raced = true; d.write(id, png(3)); return; }
            if (raced && req.method === 'GET' && req.path === `/drive/v3/files/${id}/revisions`) return driveError(503, 'backendError');
        };
        await a.sync();
        expect(raced).toBe(true);
        drive.onRequest = null;
        const r2 = await a.sync();
        expect(r2.keptBoth).toBe(1);
        const copy = 'images/p (conflict 2026-12-14 1530).png';
        expect(fs.readFileSync(path.join(a.dir, copy))).toEqual(png(3));
        expect(fs.readFileSync(path.join(a.dir, 'images/p.png'))).toEqual(png(2));
        expect(drive.mustGet(drive.find(folder.id, copy)!.id).revisions.slice(-1)[0].body).toEqual(png(3));
    });

    test('GDS-AC-1 Drive の resumable: Drive が送ったかたまりの一部だけを受け取った（308 の Range）なら、そこから続けて送る（中身・sha256 は同じ）', async () => {
        const { drive, folder, a, b } = await bothSynced({ 'r.md': 'r\n' });
        const big = crypto.randomBytes(SIMPLE_UPLOAD_MAX + 3 * 1024 * 1024 + 77);
        // 1 つ目のかたまりは 1 MiB と 5 バイトだけ受け取る
        let cut = false;
        drive.resumableAccept = (offset, len) => (!cut && offset === 0 ? (cut = true, 1024 * 1024 + 5) : len);
        a.write('files/big.bin', big);
        await a.sync();
        expect(cut).toBe(true);
        const puts = drive.requests.filter((q) => q.method === 'PUT').map((q) => q.headers['content-range']);
        expect(puts[1]).toMatch(new RegExp(`^bytes ${1024 * 1024 + 5}-`));
        const f = drive.find(folder.id, 'files/big.bin')!;
        expect(sha(f.revisions[f.revisions.length - 1].body)).toBe(sha(big));
        drive.resumableAccept = null;
        await b.sync();
        expect(sha(fs.readFileSync(path.join(b.dir, 'files/big.bin')))).toBe(sha(big));
        const again = await a.sync();
        expect(again.uploaded + again.downloaded).toBe(0);    // 送った中身の sha256 で基準を作った
    });

    test('GDS-AC-1 Drive: ノートのフォルダを作る POST の返事が届かずに送り直した（Drive に 2 つできた）・2 台が同時に作ったときは、同じ名前のいちばん古いものを使い、こちらの新しいほう（空）はゴミ箱へ', async () => {
        const drive = new FakeDrive();
        const api = apiFor(drive);
        const rootId = await ensureFractalRoot(api);
        let first: string | null = null;
        drive.onRequest = (req, d) => {
            if (!first && req.method === 'POST' && req.path === '/drive/v3/files' && req.body.toString('utf8').includes('"name":"shop"')) {
                first = d.mkdir('shop', rootId, { [FRACTAL_ROLE_KEY]: 'note' }).id;   // Drive は作ったが、返事が届かなかった
                return driveError(503, 'backendError');
            }
        };
        const made = await createDriveNoteFolder(api, 'shop');
        expect(first).not.toBeNull();
        expect(made.id).toBe(first);
        const twins = drive.children(rootId).filter((f) => f.name === 'shop');
        expect(twins.length).toBe(2);
        expect(twins.filter((f) => !f.trashed).map((f) => f.id)).toEqual([first]);
        expect((await listDriveNotes(api)).map((n) => n.id)).toEqual([first]);
        expectNoPermissions(drive);
    });

    test('GDS-AC-1 自動の掃除: Drive から S3 に切り替えただけ（googleDriveFolder: null で s3BucketPath のキーが無い — 入力欄のパスで保存せずに S3 と同期）の note は、S3 の基準も Drive の基準も消さない。S3 のパスもはっきり空にしたら消す', () => {
        const root = mkTmp('prune-switch');
        const baseRoot = path.join(root, 'sync-base');
        const note = (name: string, ledger: Record<string, unknown>) => {
            const d = path.join(root, name);
            fs.mkdirSync(d, { recursive: true });
            fs.writeFileSync(path.join(d, 'outline.note'), JSON.stringify({ version: 1, rootIds: [], items: {}, ...ledger }));
            return d;
        };
        const switched = note('switched', { googleDriveFolder: null });
        const other = note('other', { s3BucketPath: 'bucket/Fractal/other' });
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        const { SyncBaseSession, isSyncBaseEstablished } = require('../../src/sync-base');
        for (const [bucket, prefix] of [['my-bucket', 'Fractal/switched/'], ['gdrive:FOLDER_9', '']]) {
            const s = SyncBaseSession.open(baseRoot, switched, bucket, prefix, {});
            s.record('a.md', { etag: '"x"', hash: sha(Buffer.from('a')), size: 1, mtimeMs: 1 }, Buffer.from('a'));
            s.markEstablished();
            s.close();
        }
        expect(readNoteSyncLocationForPrune(switched)).toBeNull();
        // ほかの note の同期のあとの掃除（provider の pruneSyncBasesAfterSync と同じ口）
        expect(pruneSyncBases(baseRoot, { registeredNotes: [switched, other], registryComplete: true, keepNotes: [other], readBucketPath: readNoteSyncLocationForPrune })).toEqual([]);
        expect(isSyncBaseEstablished(baseRoot, switched, 'my-bucket', 'Fractal/switched/')).toBe(true);
        expect(isSyncBaseEstablished(baseRoot, switched, 'gdrive:FOLDER_9', '')).toBe(true);
        // S3 のパスもはっきり空にした — 消す（ADR-0017 と同じ）
        fs.writeFileSync(path.join(switched, 'outline.note'), JSON.stringify({ version: 1, rootIds: [], items: {}, googleDriveFolder: null, s3BucketPath: '' }));
        expect(pruneSyncBases(baseRoot, { registeredNotes: [switched, other], registryComplete: true, keepNotes: [other], readBucketPath: readNoteSyncLocationForPrune }).map((p) => p.reason)).toEqual(['s3-unset', 's3-unset']);
    });
});

// ────────────────────────────────────────────────
// provider の配線（本物の NotesEditorProvider を偽の vscode で開く）
// ────────────────────────────────────────────────

type Msg = Record<string, any>;

function purgeSrc(): void {
    for (const k of Object.keys(require.cache)) { if (k.startsWith(SRC_PREFIX)) { delete require.cache[k]; } }
}

/** 偽の panel（webview の message を送る・受ける） */
function makeFakePanel() {
    const posted: Msg[] = [];
    const disposers: Array<() => void> = [];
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
        onDidChangeViewState: () => D, reveal: () => undefined,
        dispose: () => { while (disposers.length > 0) { try { disposers.shift()!(); } catch { /* 後片付けは続ける */ } } },
    };
    return {
        panel, posted,
        send: async (m: Msg) => { if (!onMessage) { throw new Error('webview の message handler が無い'); } await onMessage(m); },
        dispose: () => panel.dispose(),
    };
}

/** 偽の vscode（設定は config・SecretStorage は secrets — 本物の SecretStorage と同じ口）と偽の context */
function makeHost(config: Record<string, unknown>, trashDir: string) {
    const D = { dispose: () => undefined };
    const uri = (p: string) => ({ fsPath: p, path: p, scheme: 'file', toString: () => url.pathToFileURL(p).href });
    const h: any = { messages: [] as Array<{ level: string; text: string }>, nextPanel: null as any, cleanups: [] as Array<() => void>, opened: [] as string[] };
    const say = (level: string) => (m: unknown) => { h.messages.push({ level, text: String(m) }); return Promise.resolve(undefined); };
    class Emitter<T> {
        private readonly ls: Array<(e: T) => void> = [];
        event = (l: (e: T) => void) => { this.ls.push(l); return D; };
        fire(e: T): void { for (const l of this.ls.slice()) l(e); }
        dispose(): void { this.ls.length = 0; }
    }
    h.vscode = {
        Uri: { file: uri, joinPath: (b: { fsPath: string }, ...parts: string[]) => uri(path.join(b.fsPath, ...parts)), parse: (s: string) => ({ toString: () => s }) },
        workspace: {
            getConfiguration: () => ({ get: (k: string, d?: unknown) => (Object.prototype.hasOwnProperty.call(config, k) ? config[k] : d), update: async () => undefined, has: () => false, inspect: () => undefined }),
            onDidChangeTextDocument: () => D, onDidChangeConfiguration: () => D, onDidSaveTextDocument: () => D, onDidOpenTextDocument: () => D, onDidCloseTextDocument: () => D,
            createFileSystemWatcher: () => ({ onDidChange: () => D, onDidCreate: () => D, onDidDelete: () => D, dispose: () => undefined }),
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
            showWarningMessage: say('warning'), showErrorMessage: say('error'), showInformationMessage: say('info'),
            showOpenDialog: async () => undefined, showQuickPick: async () => undefined, showInputBox: async () => undefined,
            createWebviewPanel: () => { if (!h.nextPanel) { throw new Error('nextPanel が無い'); } return h.nextPanel.panel; },
            withProgress: async (_o: unknown, task: (p: unknown, tk: unknown) => unknown) => task({ report: () => undefined }, { isCancellationRequested: false, onCancellationRequested: () => D }),
            createOutputChannel: () => ({ appendLine: () => undefined, show: () => undefined, dispose: () => undefined }),
            registerCustomEditorProvider: () => D, activeTextEditor: undefined, tabGroups: { all: [] },
        },
        commands: { executeCommand: async () => undefined, registerCommand: () => D },
        env: { appName: 'Visual Studio Code', language: 'en', remoteName: undefined, clipboard: { writeText: async () => undefined, readText: async () => '' }, openExternal: async (u: { toString(): string }) => { h.opened.push(u.toString()); return true; } },
        RelativePattern: class { constructor(public base: unknown, public pattern: string) { /* stub */ } },
        Range: class { constructor(..._a: unknown[]) { /* stub */ } },
        Position: class { constructor(..._a: unknown[]) { /* stub */ } },
        WorkspaceEdit: class { replace(): void { /* stub */ } insert(): void { /* stub */ } },
        EndOfLine: { LF: 1, CRLF: 2 },
        ViewColumn: { Active: -1, Beside: -2, One: 1, Two: 2 },
        EventEmitter: Emitter,
        ProgressLocation: { Notification: 15 },
        ConfigurationTarget: { Global: 1, Workspace: 2 },
        Disposable: class { static from() { return D; } dispose(): void { /* stub */ } },
        ThemeIcon: class { constructor(public id: string) { /* stub */ } }, ThemeColor: class { /* stub */ }, TreeItem: class { /* stub */ },
        TreeItemCollapsibleState: { None: 0, Collapsed: 1, Expanded: 2 },
        QuickPickItemKind: { Separator: -1, Default: 0 },
        extensions: { getExtension: () => undefined },
    };
    const secretMap = new Map<string, string>();
    h.secretMap = secretMap;
    h.context = {
        extensionUri: uri(ROOT), extensionPath: ROOT, globalStorageUri: uri(mkTmp('storage')),
        globalState: { get: (_k: string, d?: unknown) => d, update: async () => undefined, keys: () => [] },
        workspaceState: { get: (_k: string, d?: unknown) => d, update: async () => undefined },
        secrets: { get: async (k: string) => secretMap.get(k), store: async (k: string, v: string) => { secretMap.set(k, v); }, delete: async (k: string) => { secretMap.delete(k); }, onDidChange: () => D },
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

test.describe('GDS-AC-1 provider の配線（Drive の note）', () => {
    test('GDS-AC-1 provider: outline.note に Drive のフォルダがある note は、開いたときの自動同期を Drive の相手で行い（ログインの情報は SecretStorage から）、手動の同期・状態の message も Drive。ログインしていなければ Drive の文で止める', async () => {
        const drive = new FakeDrive();
        const folder = await createDriveNoteFolder(apiFor(drive), 'shop');
        const prevHome = process.env.HOME;
        const home = mkTmp('home');
        process.env.HOME = home;
        const trash = mkTmp('trash');
        const h = makeHost({ s3AutoSync: true, s3AutoSyncDelay: 3600, 'googleDrive.clientId': 'own-client.apps.googleusercontent.com', 'googleDrive.clientSecret': 'own-secret' }, trash);
        try {
            // このコンピューターで一度同期した（基準がある）note — 同期先は outline.note の googleDriveFolder
            const noteRoot = mkTmp('note');
            const note = path.join(noteRoot, 'shop');
            fs.mkdirSync(note, { recursive: true });
            fs.writeFileSync(path.join(note, 'memo.md'), '# Memo\n\nfirst\n');
            fs.writeFileSync(path.join(note, 'outline.note'), JSON.stringify({ version: 1, rootIds: [], items: {}, s3BucketPath: '', googleDriveFolder: { id: folder.id, name: 'shop' } }, null, 2));
            const m = new Machine('pre', drive, folder.id);
            await syncNoteWithRemote(m.remote(), note, () => undefined, { baseRoot: defaultSyncBaseRoot(), now: NOW });
            // ほかの端末が memo.md を変えた
            drive.write(drive.find(folder.id, 'memo.md')!.id, '# Memo\n\nfirst\nfrom another computer\n');

            const { NotesEditorProvider } = h.load('../../src/notesEditorProvider');
            const { GoogleDriveAccount } = h.load('../../src/gdrive-account');
            // ログインの情報（SecretStorage — 偽の token の端点で access token に換える。本物の Google には出ない）
            h.secretMap.set('fractal.googleDrive.signIn', JSON.stringify({ v: 1, clientId: 'own-client.apps.googleusercontent.com', refreshToken: 'refresh-1', scope: 'https://www.googleapis.com/auth/drive.file' }));
            const tokenRequests: string[] = [];
            const fakeTokenFetch = async (u: string | URL | Request, init?: RequestInit) => {
                tokenRequests.push(String(u));
                expect(String(init?.body)).toContain('refresh_token=refresh-1');
                return new Response(JSON.stringify({ access_token: drive.token, expires_in: 3600, token_type: 'Bearer', scope: 'https://www.googleapis.com/auth/drive.file' }), { status: 200, headers: { 'content-type': 'application/json' } });
            };
            const account = new GoogleDriveAccount(h.context, { oauth: { endpoints: { tokenUrl: 'https://oauth2.example.test/token' }, fetch: fakeTokenFetch }, driveFetch: drive.fetch });
            const provider = new NotesEditorProvider(h.context);
            provider.setGoogleDriveAccount(account);
            const fp = makeFakePanel();
            h.nextPanel = fp;
            h.cleanups.push(() => fp.dispose());
            await provider.openNotesFolder(note);
            await expect.poll(() => fs.readFileSync(path.join(note, 'memo.md'), 'utf8'), { timeout: 10_000 }).toBe('# Memo\n\nfirst\nfrom another computer\n');
            // 自動同期は走って終わった（失敗しない — provider が目次に memo.md を足した outline.note の書き直しで、次の自動同期を待つ「あと N 秒」になる）
            await expect.poll(() => fp.posted.filter((x) => x.type === 'notesS3AutoSyncStatus').map((x) => x.state).filter((st) => st !== 'idle').slice(0, 2), { timeout: 5_000 }).toEqual(['syncing', 'pending']);
            expect(fp.posted.some((x) => x.type === 'notesS3AutoSyncStatus' && x.state === 'failed')).toBe(false);
            expect(h.messages.filter((x: { level: string }) => x.level === 'error')).toEqual([]);
            expect(tokenRequests).toEqual(['https://oauth2.example.test/token']);
            // provider が outline.note を書き直しても（memo.md を目次に足した）、Drive の同期先は残る
            expect(JSON.parse(fs.readFileSync(path.join(note, 'outline.note'), 'utf8')).googleDriveFolder).toEqual({ id: folder.id, name: 'shop' });
            // 状態の message（画面の段が使う）
            await fp.send({ type: 'notesGDriveGetStatus' });
            await expect.poll(() => fp.posted.filter((x) => x.type === 'notesGDriveStatus').pop(), { timeout: 5_000 }).toMatchObject({
                available: true, clientSource: 'settings', signedIn: true, folder: { id: folder.id, name: 'shop' },
            });
            // 手動の同期（Drive のフォルダで — 進捗は S3 と同じ notesS3Progress）
            fs.writeFileSync(path.join(note, 'memo.md'), '# Memo\n\nfirst\nfrom another computer\nand from here\n');
            await fp.send({ type: 'notesGDriveSync' });
            await expect.poll(() => fp.posted.filter((x) => x.type === 'notesS3Progress' && x.phase === 'complete').length, { timeout: 10_000 }).toBeGreaterThan(0);
            expect(drive.text(drive.find(folder.id, 'memo.md')!.id)).toBe('# Memo\n\nfirst\nfrom another computer\nand from here\n');
            // ログアウトしていれば Drive の文で止める（S3 の文・AWS の文にしない）
            h.secretMap.clear();
            fs.writeFileSync(path.join(note, 'memo.md'), 'changed again\n');
            const before = fp.posted.length;
            await fp.send({ type: 'notesGDriveSync' });
            await expect.poll(() => fp.posted.slice(before).find((x) => x.type === 'notesS3Progress' && x.phase === 'error')?.message, { timeout: 10_000 }).toBe(t('gdriveNeedsSignIn'));
            expectNoPermissions(drive);
        } finally {
            h.dispose();
            if (prevHome === undefined) delete process.env.HOME; else process.env.HOME = prevHome;
        }
    });

    test('GDS-AC-1 provider: 画面の段の message — Fractal/ の下の一覧（notesGDriveNotes）・Fractal/<名前> を作って同期先にする（同じ名前があれば <名前>-2）・ほかの端末のフォルダを使う（Fractal の印が無い id は断る）・Drive をやめる', async () => {
        const drive = new FakeDrive();
        const existing = await createDriveNoteFolder(apiFor(drive), 'shop');
        const prevHome = process.env.HOME;
        process.env.HOME = mkTmp('home2');
        const h = makeHost({ 'googleDrive.clientId': 'own-client.apps.googleusercontent.com' }, mkTmp('trash2'));
        try {
            const noteRoot = mkTmp('note2');
            const note = path.join(noteRoot, 'shop');
            fs.mkdirSync(note, { recursive: true });
            fs.writeFileSync(path.join(note, 'outline.note'), JSON.stringify({ version: 1, rootIds: [], items: {}, s3BucketPath: 'bucket/shop' }, null, 2));
            const { NotesEditorProvider } = h.load('../../src/notesEditorProvider');
            const { GoogleDriveAccount } = h.load('../../src/gdrive-account');
            h.secretMap.set('fractal.googleDrive.signIn', JSON.stringify({ v: 1, clientId: 'own-client.apps.googleusercontent.com', refreshToken: 'refresh-2', scope: 'https://www.googleapis.com/auth/drive.file' }));
            const tokenFetch = async () => new Response(JSON.stringify({ access_token: drive.token, expires_in: 3600, token_type: 'Bearer' }), { status: 200, headers: { 'content-type': 'application/json' } });
            const provider = new NotesEditorProvider(h.context);
            provider.setGoogleDriveAccount(new GoogleDriveAccount(h.context, { oauth: { endpoints: { tokenUrl: 'https://oauth2.example.test/token' }, fetch: tokenFetch }, driveFetch: drive.fetch }));
            const fp = makeFakePanel();
            h.nextPanel = fp;
            h.cleanups.push(() => fp.dispose());
            await provider.openNotesFolder(note);
            const last = (type: string) => fp.posted.filter((x) => x.type === type).pop();
            await fp.send({ type: 'notesGDriveListNotes' });
            await expect.poll(() => last('notesGDriveNotes')?.notes?.map((n: { name: string }) => n.name)).toEqual(['shop']);
            // 作る（同じ名前があるので shop-2 — 黙って同じ名前を作らない）
            const n0 = fp.posted.length;
            await fp.send({ type: 'notesGDriveCreateNoteFolder', name: 'shop' });
            await expect.poll(() => fp.posted.slice(n0).find((x) => x.type === 'notesGDriveStatus')?.folder?.name, { timeout: 5_000 }).toBe('shop-2');
            const ledger = () => JSON.parse(fs.readFileSync(path.join(note, 'outline.note'), 'utf8'));
            const created = ledger().googleDriveFolder;
            expect(created.name).toBe('shop-2');
            expect(drive.mustGet(created.id).appProperties).toEqual({ [FRACTAL_ROLE_KEY]: 'note' });
            expect(ledger().s3BucketPath).toBe('bucket/shop');   // S3 のパスは残す（Drive をやめれば S3 に戻る）
            // ほかの端末の同じノート（既にある shop）を使う
            const n1 = fp.posted.length;
            await fp.send({ type: 'notesGDriveUseNoteFolder', folderId: existing.id });
            await expect.poll(() => fp.posted.slice(n1).find((x) => x.type === 'notesGDriveStatus')?.folder, { timeout: 5_000 }).toEqual({ id: existing.id, name: 'shop' });
            expect(ledger().googleDriveFolder).toEqual({ id: existing.id, name: 'shop' });
            // Fractal の印が無いフォルダ（Fractal/ そのもの）・形の違う id は使わない
            const rootId = drive.mustGet(existing.id).parents[0];
            for (const bad of [rootId, "x' or 'y"]) {
                const n2 = fp.posted.length;
                await fp.send({ type: 'notesGDriveUseNoteFolder', folderId: bad });
                await expect.poll(() => fp.posted.slice(n2).find((x) => x.type === 'notesGDriveStatus')?.error, { timeout: 5_000 }).toBe(t('gdriveFolderMissing'));
                expect(ledger().googleDriveFolder).toEqual({ id: existing.id, name: 'shop' });
            }
            // Drive をやめる（同期先は S3 の s3BucketPath に戻る）
            const n3 = fp.posted.length;
            await fp.send({ type: 'notesGDriveUnlink' });
            await expect.poll(() => fp.posted.slice(n3).find((x) => x.type === 'notesGDriveStatus')?.folder, { timeout: 5_000 }).toBeNull();
            expect(ledger().googleDriveFolder).toBeNull();
            expect(readNoteSyncLocation(note)).toEqual({ kind: 's3', bucketPath: 'bucket/shop' });
            // 同期先の無いときの Drive の手動の同期は止める（Drive の文）
            const n4 = fp.posted.length;
            await fp.send({ type: 'notesGDriveSync' });
            await expect.poll(() => fp.posted.slice(n4).find((x) => x.type === 'notesS3Progress' && x.phase === 'error')?.message, { timeout: 5_000 }).toBe(t('gdriveNotLinked'));
            expectNoPermissions(drive);
        } finally {
            h.dispose();
            if (prevHome === undefined) delete process.env.HOME; else process.env.HOME = prevHome;
        }
    });
});
