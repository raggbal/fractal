/**
 * sync-global-defaults — 全体の同期の設定（引数で受ける）と、ノートごとの自動同期の上書き（spec 20261214-1335-sync-global-defaults / ADR-0021）
 *
 * 本物の AWS・Google には出ない: S3 は test/utils/fake-s3.ts（S3Client の send を差し替える — それ以外の send は落とす番人）、Drive は
 * test/utils/fake-drive.ts（DriveApi の fetch）。provider は本物の NotesEditorProvider を偽の vscode で開く（test/utils/notes-provider-host.ts —
 * ダイアログの答えを試験が決める）。HOME は一時フォルダ（同期の基準 ~/.fractal/sync-base もそこ）、globalState はメモリの中の Memento。
 * ユーザーの本物のノートには書かない（ノートはどれも一時フォルダ）。
 *
 * 2026-12-14 の改め（ユーザー確認）: 全体 = Fractal（.fractal の sync の欄 — 「Fractal の設定」の画面）。provider の試験は全体の設定を差し替え口
 * （provider.setGlobalSyncResolver — extension と同じ配線は wireFractalResolver）で渡す。渡さない試験は前の読み方（readInterimGlobalSync — 自動同期の
 * 数え方そのものを試す）。最後の describe が Fractal（全体の決め方・.fractal の正典・古い設定は移さない・画面・デスクトップ版）。
 *
 * SGD-AC-1: 実効の設定（同期先 = ノート → 全体（有効で同期先があれば）→ 無し・自動 = ノートの上書き → 全体（有効なら）→ オフ）。全体の同期先で
 *           最初に同期したら outline.note に書き、全体を変えても動かない。「全体の同期先に合わせる」は最初の同期と同じ道。全体の同期先が使えなければ
 *           同期せずわけを出す
 * SGD-AC-2: ノートごとの自動同期の上書きは PC の保存場所だけ（outline.note に出ない・運ばれない・ほかのノートに効かない）。自動同期の数え方は
 *           note ごとの実効の値で動く。全体の設定は .fractal の sync の欄（PC の中のファイル — notes-registry の正典）。古い fractal.s3AutoSync は
 *           使わず移さない（2026-12-15 のユーザーの決定 — 既定は無効・自動同期オフ）
 * SGD-AC-5: 「Fractal の設定」の画面（host・本物のブラウザ・デスクトップ版の本物のバンドル）と、設定の画面の「同期（S3 / Google Drive）」の見出し（7 言語）
 * SGD-AC-3: すべて同期（順に・開いていないノートも・同期先の無いノート・同じ名前の確かめ・結果・やめる・失敗で止めない）と、起動したときの背景の
 *           同期（実効の自動同期がオンのノートだけ・基準の無いノートは飛ばして状態に出す・画面を止めない・聞かない）
 * SGD-AC-4（host）: Tools タブの「S3 / Google Drive にあるノートを開く」とそこからの「このノートに受け取る」は外した（2026-12-14 の決定）
 *
 * 2026-12-14 のレビューの直し（最後の describe）: 起動したときの同期の知らせ（まとめて 1 回・開いたときに出す）・すべて同期の確かめと結果
 * （ノートの名前・止めた・知らせはまとめに）・デスクトップ版の進み具合・開けなかったときの案内・開いていない Drive のノートの台帳・捨てて続ける・
 * 同期の間に開いた画面・秒数の 1 か所・上書きの片付けと「まだ動いていません」・ウィンドウをまたいで 1 回
 *
 * 2026-12-15 の改め（最後の describe — ユーザー確認）: S3 の置き場所を Fractal ごとに（.fractal の sync.s3Location — Fractal の設定の画面の欄・
 * 同期先の無いノートの既定の同期先・すべて同期・Fractal の同期先に合わせる・同じ名前の確かめ・S3 にあるノートを開く が同じ 1 か所の値）・
 * 同期がオフでも欄を薄く押せない形で見せる（デスクトップ版のバンドルの画面でも保存できる）
 */
import { test, expect } from '@playwright/test';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { S3Client } from '@aws-sdk/client-s3';
import { FakeS3 } from '../utils/fake-s3';
import { FakeDrive, driveError } from '../utils/fake-drive';
import { makeProviderHost, type FakePanel, type Msg } from '../utils/notes-provider-host';
import {
    effectiveAutoSync, effectiveSyncLocation, globalSyncLocationFor, matchesGlobalLocation, readInterimGlobalSync, hasNoteSyncLocation,
    readAutoSyncOverride, writeAutoSyncOverride, AUTO_SYNC_OVERRIDES_KEY, type GlobalSyncSettings,
    reconcileAutoSyncOverrides, claimStartupSync, renewStartupSync, releaseStartupSync, STARTUP_SYNC_LEASE_KEY, STARTUP_SYNC_LEASE_MS, fractalGlobalSync,
    globalS3Setting,
} from '../../src/sync-settings';
import { registrySyncOf, updateRegistrySync, updateRegistryNotes, registryDisplayName, RegistryReadOnlyError } from '../../src/shared/notes-registry';
import { buildFractalSettingsHtml, type FractalSettingsTexts } from '../../src/fractalSettingsHtml';
import { buildSettingsSchema } from '../../electron/src/main/settings-schema';
import { execFileSync } from 'child_process';
import { JSDOM } from 'jsdom';
import * as ts from 'typescript';
import { SIDEBAR_PAGE_CSS } from '../../electron/src/main/sidebar-assets';
import { s3Sync, s3SyncBaseEstablished, type S3SyncConfig } from '../../src/notes-s3-sync';
import { defaultSyncBaseRoot } from '../../src/sync-base';
import { AutoSyncScheduler, type AutoSyncClock, type AutoSyncOutcome, type AutoSyncRunContext, type AutoSyncStatus, type AutoSyncNotice } from '../../src/sync-auto';
import { S3_SYNC_TEXTS } from '../../src/notes-s3-sync';
import { DriveApi } from '../../src/gdrive-api';
import { GDriveSyncRemote } from '../../src/gdrive-sync-remote';
import { createDriveNoteFolder } from '../../src/gdrive-layout';
import { gdriveSyncBaseEstablished } from '../../src/notes-gdrive-sync';
import { syncNoteWithRemote } from '../../src/sync-operations';
import { initLocale, t } from '../../src/i18n/messages';

const NOW = (): Date => new Date(2026, 11, 14, 15, 30, 0);
const CLIENT_ID = 'own-client.apps.googleusercontent.com';

// 本物の AWS に出ない番人: 偽の S3 は自分の send を持つ。それ以外の S3Client が送ろうとしたら落とす（provider の試験だけ偽の S3 へ向ける）
const realSend = S3Client.prototype.send;
const guardSend = () => { throw new Error('a real AWS call was attempted in a unit test'); };
const tmpRoots: string[] = [];
function mkTmp(tag: string): string {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), `sgd-${tag}-`));
    tmpRoots.push(d);
    return d;
}
test.beforeAll(() => {
    (S3Client.prototype as any).send = guardSend;
    initLocale('en', 'en');
});
test.afterAll(() => {
    S3Client.prototype.send = realSend;
    for (const d of tmpRoots) fs.rmSync(d, { recursive: true, force: true });
});

const flush = async (n = 6): Promise<void> => { for (let i = 0; i < n; i++) await new Promise((r) => setImmediate(r)); };
function put(file: string, content: string | Buffer): void {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, content);
}
const readJson = (file: string) => JSON.parse(fs.readFileSync(file, 'utf8'));
const ledgerOf = (note: string) => readJson(path.join(note, 'outline.note'));

/** Fractal の .out（1 行） */
function outJson(title: string, text: string): string {
    return JSON.stringify({ version: 1, title, rootIds: ['n1'], nodes: { n1: { id: 'n1', parentId: null, children: [], text, tags: [], isPage: false, pageId: null, collapsed: false, checked: null, subtext: '', images: [], filePath: null } } }, null, 2);
}

/** 同期先を持つ（持たない）ノート — main.out（最初に開く）と memo.md、目次はその 2 つの outline.note */
function makeNote(parentTag: string, name: string, o: { s3BucketPath?: string; memo?: string } = {}): string {
    const note = path.join(mkTmp(parentTag), name);
    put(path.join(note, 'main.out'), outJson(name, `${name} main`));
    put(path.join(note, 'memo.md'), o.memo ?? `# ${name}\n`);
    put(path.join(note, 'outline.note'), JSON.stringify({
        version: 1, rootIds: ['main', 'memo'],
        items: { main: { type: 'file', id: 'main', title: name }, memo: { type: 'file', id: 'memo', ext: 'md', title: 'memo' } },
        ...(o.s3BucketPath !== undefined ? { s3BucketPath: o.s3BucketPath } : {}),
    }, null, 2));
    return note;
}

const s3Config = (bucketPath: string, localPath: string): S3SyncConfig => ({ bucketPath, localPath, accessKeyId: 'AKIAFAKE', secretAccessKey: 'fake-secret', region: 'us-east-1' });

/** S3 の中の prefix の下の key → 中身 */
function s3Snapshot(fake: FakeS3, prefix: string): Record<string, string> {
    const out: Record<string, string> = {};
    for (const k of fake.keys()) { if (k.startsWith(prefix)) out[k] = fake.text(k)!; }
    return out;
}

function lastOf(fp: FakePanel, type: string): Msg | undefined {
    return fp.posted.filter((m) => m.type === type).pop();
}

/** from より後に届いた type の message（届くまで待つ） */
async function waitFor(fp: FakePanel, type: string, from = 0): Promise<Msg> {
    let got: Msg | undefined;
    await expect.poll(() => {
        got = fp.posted.slice(from).filter((m) => m.type === type).pop();
        return !!got;
    }, { timeout: 10_000 }).toBe(true);
    return got!;
}

/** 手動の同期が終わった（終わり・失敗・取り消し）notesS3Progress */
async function waitDone(fp: FakePanel, from: number): Promise<Msg> {
    let done: Msg | undefined;
    await expect.poll(() => {
        done = fp.posted.slice(from).find((m) => m.type === 'notesS3Progress' && (m.phase === 'complete' || m.phase === 'error' || m.phase === 'cancelled'));
        return !!done;
    }, { timeout: 15_000 }).toBe(true);
    return done!;
}

/** メモリの中の Memento（VS Code の globalState と同じ口 — 値は JSON の写し） */
function memento() {
    const data = new Map<string, unknown>();
    return {
        data,
        get: (k: string, d?: unknown) => (data.has(k) ? JSON.parse(JSON.stringify(data.get(k))) : d),
        update: async (k: string, v: unknown) => { if (v === undefined) data.delete(k); else data.set(k, JSON.parse(JSON.stringify(v))); },
        keys: () => Array.from(data.keys()),
        setKeysForSync: () => undefined,
    };
}
type Memento = ReturnType<typeof memento>;

/** 本物の provider を偽の vscode で開く（HOME を一時フォルダに・globalState はメモリの Memento — 別の PC は別の HOME と別の Memento） */
async function withProvider(
    config: Record<string, unknown>,
    run: (x: { h: any; provider: any; home: string; state: Memento }) => Promise<void>,
    opts: { state?: Memento } = {},
): Promise<void> {
    const prevHome = process.env.HOME;
    const home = mkTmp('home');
    process.env.HOME = home;
    const h = makeProviderHost(config, mkTmp('trash'), mkTmp('storage'));
    // spec 20261216-0102 D9: この PC から初めて送る行き先の確かめには「送る」と答える（確かめそのものは mcp-notes-folder の MRP-AC-4 が試す）
    h.answers.firstSend = true;
    const state = opts.state || memento();
    h.context.globalState = state;
    try {
        const { NotesEditorProvider } = h.load('../../src/notesEditorProvider');
        const provider = new NotesEditorProvider(h.context);
        await run({ h, provider, home, state });
    } finally {
        h.dispose();
        (S3Client.prototype as any).send = guardSend;
        if (prevHome === undefined) delete process.env.HOME; else process.env.HOME = prevHome;
    }
}

/** provider の S3Client を偽の S3 へ（この試験の間だけ） */
function routeS3(fake: FakeS3): void {
    (S3Client.prototype as any).send = function (cmd: unknown) { return fake.send(cmd); };
}

/** 偽の Notes の一覧（登録した note — 新しいノートのフォルダは parent の下に作る） */
function fakeFolderTree(registered: string[] = [], parent?: string) {
    return {
        registered,
        refresh: () => undefined,
        getFolders: () => registered.slice(),
        getAllFolders: () => registered.slice(),
        getRegistryStates: () => [{}],
        newNoteFolder: async (o: Msg) => {
            const p = path.join(parent || mkTmp('new-notes'), o.defaultName);
            fs.mkdirSync(p, { recursive: true });
            registered.push(p);
            return p;
        },
    };
}

/** 同じ名前の確かめ（モーダル）に答える */
function answerSameName(h: any, pick: 'same' | 'different' | 'cancel') {
    h.answers.message = (_level: string, _text: string, options: Msg | undefined, items: string[]) => {
        if (!options || !options.modal || items.length !== 2) return undefined;
        if (pick === 'same') return items[0];
        if (pick === 'different') return items[1];
        return undefined;
    };
}
const sameNameQuestions = (h: any) => h.messages.filter((m: any) => m.options && m.options.modal && m.items.length === 2 && m.items[0] === t('syncSameNameSame'));

/** Drive にログインした provider（SecretStorage にログインの情報・偽の token の端点・偽の Drive） */
async function signInDrive(h: any, provider: any, drive: FakeDrive): Promise<void> {
    const { GoogleDriveAccount } = h.load('../../src/gdrive-account');
    h.secretMap.set('fractal.googleDrive.signIn', JSON.stringify({ v: 1, clientId: CLIENT_ID, refreshToken: 'refresh-1', scope: 'https://www.googleapis.com/auth/drive.file' }));
    const tokenFetch = async () => new Response(JSON.stringify({ access_token: drive.token, expires_in: 3600, token_type: 'Bearer' }), { status: 200, headers: { 'content-type': 'application/json' } });
    provider.setGoogleDriveAccount(new GoogleDriveAccount(h.context, { oauth: { endpoints: { tokenUrl: 'https://oauth2.example.test/token' }, fetch: tokenFetch }, driveFetch: drive.fetch }));
}
const driveApi = (drive: FakeDrive) => new DriveApi({ auth: { token: async () => drive.token }, fetch: drive.fetch, sleep: async () => undefined, random: () => 0 });

/** 全体の設定（差し替え口で渡す） */
const G = (o: Partial<GlobalSyncSettings> = {}): GlobalSyncSettings => ({ enabled: true, target: 's3', autoSync: false, delaySeconds: 30, ...o });

/** 自動同期の状態（Notes のパネルへ送った最後のもの） */
const autoStates = (fp: FakePanel) => fp.posted.filter((m) => m.type === 'notesS3AutoSyncStatus').map((m) => m.state);

// ────────────────────────────────────────────────
// SGD-AC-1 実効の設定
// ────────────────────────────────────────────────

test.describe('SGD-AC-1 実効の設定（同期先 = ノート → 全体 → 無し・自動 = ノートの上書き → 全体 → オフ）', () => {
    test('SGD-AC-1 決め方（sync-settings.ts — 全体の設定は引数）: 自動はノートの上書きが先・全体が無効なら全体の自動同期は使わない。同期先はノートのもの（空のパスは持っていない）→ 全体が有効で同期先があれば全体の同期先 → 無し。全体の同期先の作り方と使えないわけ・全体の決まりの中か', () => {
        // 自動同期
        expect(effectiveAutoSync('on', G({ enabled: false, autoSync: false }))).toEqual({ on: true, source: 'note' });
        expect(effectiveAutoSync('off', G({ autoSync: true }))).toEqual({ on: false, source: 'note' });
        expect(effectiveAutoSync('inherit', G({ autoSync: true }))).toEqual({ on: true, source: 'global' });
        expect(effectiveAutoSync('inherit', G({ autoSync: false }))).toEqual({ on: false, source: 'global' });
        expect(effectiveAutoSync('inherit', G({ enabled: false, autoSync: true }))).toEqual({ on: false, source: 'off' });
        // 同期先
        const s3Loc = { kind: 's3' as const, bucketPath: 'test-bucket/notes-backup' };
        const drive = { kind: 'gdrive' as const, folder: { id: 'fid-1', name: 'shop' } };
        const gl = (target: 's3' | 'gdrive') => globalSyncLocationFor(target, '/notes/shop', 'test-bucket', () => false);
        expect(effectiveSyncLocation(s3Loc, G(), gl)).toEqual({ source: 'note', location: s3Loc });
        expect(effectiveSyncLocation(drive, G({ target: 's3' }), gl)).toEqual({ source: 'note', location: drive });
        expect(effectiveSyncLocation(null, G(), gl)).toEqual({ source: 'global', location: { usable: true, kind: 's3', bucketPath: 'test-bucket/Fractal/shop' } });
        expect(hasNoteSyncLocation({ kind: 's3', bucketPath: '' })).toBe(false);
        expect(effectiveSyncLocation({ kind: 's3', bucketPath: '' }, G({ target: 'gdrive' }), gl)).toEqual({ source: 'global', location: { usable: true, kind: 'gdrive', name: 'shop' } });
        expect(effectiveSyncLocation(null, G({ enabled: false }), gl)).toEqual({ source: 'none' });
        expect(effectiveSyncLocation(null, G({ target: null }), gl)).toEqual({ source: 'none' });
        // 全体の同期先: S3 = 既定のバケットの Fractal/<名前>（この note が最後まで同期した <名前>-N があればそれ）・Drive = Fractal/<名前>
        expect(globalSyncLocationFor('s3', '/notes/shop', 's3://test-bucket/team/', (bp) => bp === 'test-bucket/team/Fractal/shop-2')).toEqual({ usable: true, kind: 's3', bucketPath: 'test-bucket/team/Fractal/shop-2' });
        expect(globalSyncLocationFor('s3', '/notes/shop', '', () => false)).toEqual({ usable: false, kind: 's3', problem: 'noBucket' });
        expect(globalSyncLocationFor('s3', '/notes/ shop', 'test-bucket', () => false)).toEqual({ usable: false, kind: 's3', problem: 'badName' });
        expect(globalSyncLocationFor('gdrive', '/notes/shop', '', () => false)).toEqual({ usable: true, kind: 'gdrive', name: 'shop' });
        expect(globalSyncLocationFor('gdrive', '/notes/ shop', '', () => false)).toEqual({ usable: false, kind: 'gdrive', problem: 'badName' });
        // 全体の決まりの中か（違えば「全体の同期先に合わせる」）— S3 は既定のバケット（と prefix）の Fractal/ の下（<名前>-2 も）、Drive は Drive のフォルダ
        expect(matchesGlobalLocation({ kind: 's3', bucketPath: 'test-bucket/Fractal/shop-2' }, 's3', 'test-bucket')).toBe(true);
        expect(matchesGlobalLocation({ kind: 's3', bucketPath: 's3://test-bucket/Fractal/other/' }, 's3', 'test-bucket')).toBe(true);
        expect(matchesGlobalLocation(s3Loc, 's3', 'test-bucket')).toBe(false);
        expect(matchesGlobalLocation({ kind: 's3', bucketPath: 'test-bucket/team/Fractal/shop' }, 's3', 'test-bucket')).toBe(false);
        expect(matchesGlobalLocation({ kind: 's3', bucketPath: 'test-bucket/Fractal/shop' }, 's3', '')).toBe(false);
        expect(matchesGlobalLocation(drive, 's3', 'test-bucket')).toBe(false);
        expect(matchesGlobalLocation(drive, 'gdrive', '')).toBe(true);
        expect(matchesGlobalLocation(s3Loc, 'gdrive', 'test-bucket')).toBe(false);
        // 置き場所が決まるまでの読み方 — 今の設定のまま（全体の自動同期 = fractal.s3AutoSync・全体の同期先は無し・秒数は 5〜3600）
        const cfg = (o: Record<string, unknown>) => (k: string) => o[k];
        expect(readInterimGlobalSync(cfg({ s3AutoSync: true, s3AutoSyncDelay: 1 }))).toEqual({ enabled: true, target: null, autoSync: true, delaySeconds: 5 });
        expect(readInterimGlobalSync(cfg({}))).toEqual({ enabled: false, target: null, autoSync: false, delaySeconds: 30 });
        expect(readInterimGlobalSync(cfg({ s3AutoSync: 'true' }))).toMatchObject({ enabled: false, autoSync: false });
    });

    test('SGD-AC-1 同期先の無いノートは全体の同期先（S3）で最初に同期し、最後まで同期できたらそのパスを outline.note に書く。以後は全体を変えても動かない（すべて同期も今の同期先と）', async () => {
        const fake = new FakeS3();
        await withProvider({}, async ({ h, provider }) => {
            routeS3(fake);
            // そのノートの Fractal の S3 の置き場所（2026-12-15 の改め — 前は共通の設定 fractal.s3Bucket）
            let global = G({ target: 's3', s3Location: 'test-bucket' });
            provider.setGlobalSyncResolver(() => global);
            const note = makeNote('first', 'shop');
            const fp: FakePanel = h.queuePanel();
            await provider.openNotesFolder(note);
            await fp.send({ type: 'notesSyncGetSettings' });
            const st0 = await waitFor(fp, 'notesSyncSettings');
            expect(st0.global).toMatchObject({ enabled: true, target: 's3' });
            expect(st0.note).toMatchObject({ hasLocation: false, location: null, globalLocation: { kind: 's3', uri: 's3://test-bucket/Fractal/shop/' }, globalProblem: '' });
            await fp.send({ type: 'notesS3GetStatus' });
            expect(lastOf(fp, 'notesS3Status')).toMatchObject({ bucketPath: '', defaultBucketPath: 'test-bucket/Fractal/shop' });
            // Tools タブの同期（入力欄 = 全体の同期先）
            const n0 = fp.posted.length;
            await fp.send({ type: 'notesS3Sync', bucketPath: 'test-bucket/Fractal/shop' });
            expect((await waitDone(fp, n0)).phase).toBe('complete');
            expect(fake.text('Fractal/shop/memo.md')).toBe('# shop\n');
            await expect.poll(() => ledgerOf(note).s3BucketPath, { timeout: 5_000 }).toBe('test-bucket/Fractal/shop');
            expect(s3SyncBaseEstablished(note, 'test-bucket/Fractal/shop')).toBe(true);
            // Tools タブの欄を出し直した（保存したパス・このノートの同期先）
            await expect.poll(() => lastOf(fp, 'notesS3Status')?.bucketPath, { timeout: 5_000 }).toBe('test-bucket/Fractal/shop');
            await expect.poll(() => lastOf(fp, 'notesSyncSettings')?.note.hasLocation, { timeout: 5_000 }).toBe(true);
            expect(lastOf(fp, 'notesSyncSettings')!.note).toMatchObject({ location: { kind: 's3', uri: 's3://test-bucket/Fractal/shop/' }, matchesGlobal: true });

            // 全体を Google Drive に変えても、同期先を持つノートは動かない — 合わせるのはノートの明示の操作
            global = G({ target: 'gdrive' });
            provider.onGlobalSyncChanged();
            await expect.poll(() => lastOf(fp, 'notesSyncSettings')?.global.target, { timeout: 5_000 }).toBe('gdrive');
            expect(lastOf(fp, 'notesSyncSettings')!.note).toMatchObject({ hasLocation: true, matchesGlobal: false, location: { kind: 's3' } });
            put(path.join(note, 'memo.md'), '# shop\n\nedited\n');
            const results = await provider.syncAllNotes([note]);
            expect(results).toEqual([{ note, name: 'shop', status: 'synced' }]);
            expect(fake.text('Fractal/shop/memo.md')).toBe('# shop\n\nedited\n');
            expect(ledgerOf(note).s3BucketPath).toBe('test-bucket/Fractal/shop');
            expect(ledgerOf(note).googleDriveFolder).toBeUndefined();

            // 全体の同期先でない入力欄のパス（自分で付けたパス）の同期は、今までどおり保存しない（保存は「保存」のボタン — ADR-0017）
            const other = makeNote('first-other', 'cafe');
            const fp2: FakePanel = h.queuePanel();
            await provider.openNotesFolder(other);
            const n1 = fp2.posted.length;
            await fp2.send({ type: 'notesS3Sync', bucketPath: 'test-bucket/my-own-path' });
            expect((await waitDone(fp2, n1)).phase).toBe('complete');
            expect(fake.text('my-own-path/memo.md')).toBe('# cafe\n');
            expect(ledgerOf(other).s3BucketPath).toBeUndefined();
        });
    });

    test('SGD-AC-1 「全体の同期先に合わせる」は最初の同期と同じ道 — 同じ名前のノートがあれば聞いて（別のノート → <名前>-2）基準を作って同期し、最後まで同期できたら同期先を書く。前の同期先のファイルは消さない', async () => {
        const fake = new FakeS3();
        // ほかの端末（A）の shop が Fractal/shop にある
        const a = makeNote('adopt-a', 'shop', { memo: '# shop from A\n' });
        await s3Sync(s3Config('test-bucket/Fractal/shop', a), () => undefined, { s3: fake.client, baseRoot: mkTmp('base-a'), now: NOW });
        const theirs = s3Snapshot(fake, 'Fractal/shop/');
        await withProvider({}, async ({ h, provider }) => {
            routeS3(fake);
            provider.setGlobalSyncResolver(() => G({ target: 's3', s3Location: 'test-bucket' }));
            // このコンピューター（B）の shop は自分で付けたパス（backup）と同期している
            const b = makeNote('adopt-b', 'shop', { s3BucketPath: 'test-bucket/backup', memo: '# shop on B\n' });
            const fp: FakePanel = h.queuePanel();
            await provider.openNotesFolder(b);
            const n0 = fp.posted.length;
            await fp.send({ type: 'notesS3Sync', bucketPath: 'test-bucket/backup' });
            expect((await waitDone(fp, n0)).phase).toBe('complete');
            const backup = s3Snapshot(fake, 'backup/');
            expect(backup['backup/memo.md']).toBe('# shop on B\n');
            await fp.send({ type: 'notesSyncGetSettings' });
            expect((await waitFor(fp, 'notesSyncSettings', n0)).note).toMatchObject({
                hasLocation: true, location: { kind: 's3', uri: 's3://test-bucket/backup/' }, matchesGlobal: false,
                globalLocation: { kind: 's3', uri: 's3://test-bucket/Fractal/shop/' }, globalProblem: '',
            });
            // 合わせる — 全体の同期先（Fractal/shop）にはほかの端末の同じ名前のノートがある: 聞く（最初の同期と同じ）→ 別のノート
            answerSameName(h, 'different');
            const n1 = fp.posted.length;
            await fp.send({ type: 'notesSyncAdoptGlobal' });
            expect((await waitDone(fp, n1)).phase).toBe('complete');
            expect(sameNameQuestions(h).length).toBe(1);
            expect(fake.text('Fractal/shop-2/memo.md')).toBe('# shop on B\n');
            await expect.poll(() => ledgerOf(b).s3BucketPath, { timeout: 5_000 }).toBe('test-bucket/Fractal/shop-2');
            expect(s3SyncBaseEstablished(b, 'test-bucket/Fractal/shop-2')).toBe(true);
            expect(s3Snapshot(fake, 'Fractal/shop/')).toEqual(theirs);   // ほかの端末のノートは触らない
            // 前の同期先は消さない — outline.note の同期先の欄だけを新しい同期先にした（ほかの PC が次の同期で受け取って移る — 2 回目のレビュー 2）
            const backupAfter = s3Snapshot(fake, 'backup/');
            expect(Object.keys(backupAfter).sort()).toEqual(Object.keys(backup).sort());
            for (const k of Object.keys(backup)) { if (k !== 'backup/outline.note') expect(backupAfter[k], k).toBe(backup[k]); }
            expect(JSON.parse(backupAfter['backup/outline.note'])).toEqual({ ...JSON.parse(backup['backup/outline.note']), s3BucketPath: 'test-bucket/Fractal/shop-2' });
            expect(fs.readFileSync(path.join(b, 'memo.md'), 'utf8')).toBe('# shop on B\n');
            // もう全体の決まりの中（<名前>-2 も）— 合わせるのボタンは出ない
            await expect.poll(() => lastOf(fp, 'notesSyncSettings')?.note.matchesGlobal, { timeout: 5_000 }).toBe(true);
            // 閉じた（答えない）なら何も変えない
            const c = makeNote('adopt-c', 'shop', { s3BucketPath: 'test-bucket/backup-c' });
            const fpc: FakePanel = h.queuePanel();
            await provider.openNotesFolder(c);
            answerSameName(h, 'cancel');
            const n2 = fpc.posted.length;
            await fpc.send({ type: 'notesSyncAdoptGlobal' });
            expect((await waitDone(fpc, n2)).phase).toBe('cancelled');
            expect(ledgerOf(c).s3BucketPath).toBe('test-bucket/backup-c');
        });
    });

    test('SGD-AC-1 全体の同期先が Google Drive: 合わせると Fractal/<名前> を作って（同じ名前があれば聞いて）同期し、Drive のフォルダを同期先にする（S3 のファイルは消さない）', async () => {
        const fake = new FakeS3();
        const drive = new FakeDrive();
        await withProvider({ 'googleDrive.clientId': CLIENT_ID }, async ({ h, provider }) => {
            routeS3(fake);
            await signInDrive(h, provider, drive);
            provider.setGlobalSyncResolver(() => G({ target: 'gdrive' }));
            const note = makeNote('adopt-gd', 'cafe', { s3BucketPath: 'test-bucket/Fractal/cafe' });
            const fp: FakePanel = h.queuePanel();
            await provider.openNotesFolder(note);
            const n0 = fp.posted.length;
            await fp.send({ type: 'notesS3Sync', bucketPath: 'test-bucket/Fractal/cafe' });
            expect((await waitDone(fp, n0)).phase).toBe('complete');
            const onS3 = s3Snapshot(fake, 'Fractal/cafe/');
            await fp.send({ type: 'notesSyncGetSettings' });
            expect((await waitFor(fp, 'notesSyncSettings', n0)).note).toMatchObject({ matchesGlobal: false, globalLocation: { kind: 'gdrive', name: 'cafe' }, globalProblem: '' });
            const n1 = fp.posted.length;
            await fp.send({ type: 'notesSyncAdoptGlobal' });
            expect((await waitDone(fp, n1)).phase).toBe('complete');
            await expect.poll(() => ledgerOf(note).googleDriveFolder?.name, { timeout: 5_000 }).toBe('cafe');
            const folder = ledgerOf(note).googleDriveFolder;
            expect(drive.text(drive.find(folder.id, 'memo.md')!.id)).toBe('# cafe\n');
            expect(gdriveSyncBaseEstablished(note, folder.id)).toBe(true);
            // S3 のファイルは消さない — outline.note には新しい同期先（Drive のフォルダ）を書いた（ほかの PC が次の S3 の同期で受け取る — 2 回目のレビュー 2）
            const after = s3Snapshot(fake, 'Fractal/cafe/');
            for (const k of Object.keys(onS3)) { if (k !== 'Fractal/cafe/outline.note') expect(after[k], k).toBe(onS3[k]); }
            expect(JSON.parse(after['Fractal/cafe/outline.note'])).toEqual({ ...JSON.parse(onS3['Fractal/cafe/outline.note']), googleDriveFolder: { id: folder.id, name: 'cafe' } });
            await expect.poll(() => lastOf(fp, 'notesSyncSettings')?.note.matchesGlobal, { timeout: 5_000 }).toBe(true);
            expect(lastOf(fp, 'notesSyncSettings')!.note.location).toEqual({ kind: 'gdrive', name: 'cafe' });
        });
    });

    test('SGD-AC-1 全体の同期先が使えない（既定のバケットが無い・Google Drive にログインしていない）と同期せず、わけを出す（Tools タブの欄・すべて同期の結果）', async () => {
        const fake = new FakeS3();
        await withProvider({ 'googleDrive.clientId': CLIENT_ID }, async ({ h, provider }) => {
            routeS3(fake);
            let global = G({ target: 's3' });
            provider.setGlobalSyncResolver(() => global);
            const note = makeNote('unusable', 'shop');
            const fp: FakePanel = h.queuePanel();
            await provider.openNotesFolder(note);
            await fp.send({ type: 'notesSyncGetSettings' });
            expect((await waitFor(fp, 'notesSyncSettings')).note).toMatchObject({ hasLocation: false, globalLocation: { kind: 's3' }, globalProblem: t('syncGlobalNoBucket') });
            const r1 = await provider.syncAllNotes([note]);
            expect(r1).toEqual([{ note, name: 'shop', status: 'failed', reason: t('syncGlobalNoBucket') }]);
            expect(fake.calls).toEqual([]);   // S3 に出ない
            expect(ledgerOf(note).s3BucketPath).toBeUndefined();
            expect(h.messages.some((m: any) => m.level === 'warning' && m.text.includes(`shop (${t('syncGlobalNoBucket')})`))).toBe(true);
            // Google Drive: ログインしていない
            global = G({ target: 'gdrive' });
            provider.onGlobalSyncChanged();
            await expect.poll(() => lastOf(fp, 'notesSyncSettings')?.note.globalProblem, { timeout: 5_000 }).toBe(t('gdriveNeedsSignIn'));
            const r2 = await provider.syncAllNotes([note]);
            expect(r2).toEqual([{ note, name: 'shop', status: 'failed', reason: t('gdriveNeedsSignIn') }]);
            expect(ledgerOf(note).googleDriveFolder).toBeUndefined();
            // 全体の同期先に合わせるも、使えなければ同期しない（わけ）
            const other = makeNote('unusable-2', 'cafe', { s3BucketPath: 'test-bucket/x' });
            const fp2: FakePanel = h.queuePanel();
            await provider.openNotesFolder(other);
            const n0 = fp2.posted.length;
            await fp2.send({ type: 'notesSyncAdoptGlobal' });
            const done = await waitDone(fp2, n0);
            expect(done).toMatchObject({ phase: 'error', message: t('gdriveNeedsSignIn') });
            expect(ledgerOf(other).s3BucketPath).toBe('test-bucket/x');
        });
    });
});

// ────────────────────────────────────────────────
// SGD-AC-2 ノートごとの自動同期の上書き（この PC だけ）
// ────────────────────────────────────────────────

class FakeClock implements AutoSyncClock {
    t = Date.UTC(2026, 11, 14, 6, 0, 0);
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

const OK: AutoSyncOutcome = { status: 'ok' };

/** 数え方（偽の時計・偽の見張り・偽の同期）— note ごとのオン・オフは autoOn */
function makeScheduler(o: { autoOn: Record<string, boolean>; established?: (note: string) => boolean }) {
    const clock = new FakeClock();
    const h = {
        autoOn: o.autoOn,
        watched: new Set<string>(),
        watchers: new Map<string, (rel: string | null) => void>(),
        runs: [] as Array<{ note: string; ctx: AutoSyncRunContext; resolve: (o: AutoSyncOutcome) => void }>,
        statuses: [] as Array<{ note: string; st: AutoSyncStatus }>,
        notices: [] as Array<{ note: string; n: AutoSyncNotice }>,
    };
    const scheduler = new AutoSyncScheduler({
        settings: () => ({ enabled: false, delaySeconds: 30 }),   // 全体で 1 つのオン・オフは使わない（autoEnabled が note ごと）
        autoEnabled: (note) => h.autoOn[note] === true,
        bucketPath: () => 'test-bucket/notes',
        watch: (note, cb) => {
            h.watched.add(note);
            h.watchers.set(note, cb);
            return { dispose: () => { h.watched.delete(note); h.watchers.delete(note); } };
        },
        runAuto: (note, ctx) => new Promise<AutoSyncOutcome>((resolve) => { h.runs.push({ note, ctx, resolve }); }),
        status: (note, st) => { h.statuses.push({ note, st }); },
        notify: (note, n) => { h.notices.push({ note, n }); },
        t,
        clock,
        texts: () => S3_SYNC_TEXTS,
        established: o.established ? (note) => o.established!(note) : undefined,
    });
    const last = (note: string) => { const xs = h.statuses.filter((s) => s.note === note); return xs.length ? xs[xs.length - 1].st : null; };
    return { h, clock, scheduler, last };
}

test.describe('SGD-AC-2 ノートごとの自動同期の上書き（この PC の保存場所だけ）', () => {
    test('SGD-AC-2 上書きは globalState の 1 つの値（ノートのフォルダの正規化した絶対パス → on / off と、そのノートの同期先 — 全体に従うノートは載せない）。ほかのノートの上書きはそのまま', async () => {
        const st = memento();
        expect(readAutoSyncOverride(st, '/notes/shop')).toBe('inherit');
        await writeAutoSyncOverride(st, '/notes/shop/', 'on', 'test-bucket/Fractal/shop');
        await writeAutoSyncOverride(st, '/notes/cafe', 'off');
        expect(st.data.get(AUTO_SYNC_OVERRIDES_KEY)).toEqual({
            [path.resolve('/notes/shop')]: { v: 'on', loc: 'test-bucket/Fractal/shop' }, [path.resolve('/notes/cafe')]: { v: 'off', loc: '' },
        });
        expect(readAutoSyncOverride(st, '/notes/./shop')).toBe('on');
        expect(readAutoSyncOverride(st, '/notes/other')).toBe('inherit');
        await writeAutoSyncOverride(st, '/notes/shop', 'inherit');
        expect(st.data.get(AUTO_SYNC_OVERRIDES_KEY)).toEqual({ [path.resolve('/notes/cafe')]: { v: 'off', loc: '' } });
        await writeAutoSyncOverride(st, '/notes/cafe', 'inherit');
        expect(st.data.has(AUTO_SYNC_OVERRIDES_KEY)).toBe(false);
        // 前の形（'on' | 'off' だけ）も読む
        await st.update(AUTO_SYNC_OVERRIDES_KEY, { [path.resolve('/notes/shop')]: 'off' });
        expect(readAutoSyncOverride(st, '/notes/shop')).toBe('off');
        // 壊れた値は全体に従う
        await st.update(AUTO_SYNC_OVERRIDES_KEY, { [path.resolve('/notes/shop')]: 'maybe', [path.resolve('/notes/cafe')]: { v: 'maybe' } });
        expect(readAutoSyncOverride(st, '/notes/shop')).toBe('inherit');
        expect(readAutoSyncOverride(st, '/notes/cafe')).toBe('inherit');
        await st.update(AUTO_SYNC_OVERRIDES_KEY, 'broken');
        expect(readAutoSyncOverride(st, '/notes/shop')).toBe('inherit');
    });

    test('SGD-AC-2 自動同期の数え方は note ごとの実効の値で動く: オンの note だけ見張って開いたときに同期し、オフの note は見張らない（状態も off）。オンに変えたら（refresh）見張り始める', async () => {
        const autoOn: Record<string, boolean> = { '/n/on': true, '/n/off': false };
        const { h, scheduler, last, clock } = makeScheduler({ autoOn });
        scheduler.open('/n/on');
        scheduler.open('/n/off');
        expect(h.watched.has('/n/on')).toBe(true);
        expect(h.watched.has('/n/off')).toBe(false);
        expect(h.runs.map((r) => [r.note, r.ctx.kind])).toEqual([['/n/on', 'open']]);
        expect(last('/n/off')).toEqual({ state: 'off' });
        h.runs[0].resolve(OK);
        await flush();
        expect(last('/n/on')).toEqual({ state: 'synced', at: clock.now() });
        // オフの note の上書きをオンにした（provider の setAutoOverride → refresh）
        autoOn['/n/off'] = true;
        scheduler.refresh('/n/off');
        expect(h.watched.has('/n/off')).toBe(true);
        h.watchers.get('/n/off')!('a.md');
        expect(last('/n/off')).toEqual({ state: 'pending', remainingMs: 30_000 });
        // オンの note をオフにした — 待っている同期を取り消し、見張りをやめる
        h.watchers.get('/n/on')!('b.md');
        autoOn['/n/on'] = false;
        scheduler.refresh('/n/on');
        expect(h.watched.has('/n/on')).toBe(false);
        expect(last('/n/on')).toEqual({ state: 'off' });
        await clock.advance(30_000);
        expect(h.runs.map((r) => r.note)).toEqual(['/n/on', '/n/off']);   // オフにした note は走らない
    });

    test('SGD-AC-2 Tools タブで上書きを変えると、この PC の globalState にだけ書く — outline.note・同期した outline.note に出ず、ほかのノートには効かず、ほかの PC で受け取ったノートは全体に従う。実効の値が自動同期を動かす', async () => {
        const fake = new FakeS3();
        const stateA = memento();
        let shop = '';
        await withProvider({ s3AutoSyncDelay: 3600 }, async ({ h, provider }) => {
            routeS3(fake);
            shop = makeNote('ov-a', 'shop', { s3BucketPath: 'test-bucket/Fractal/shop' });
            const cafe = makeNote('ov-a2', 'cafe', { s3BucketPath: 'test-bucket/Fractal/cafe' });
            const fp: FakePanel = h.queuePanel();
            await provider.openNotesFolder(shop);
            const n0 = fp.posted.length;
            await fp.send({ type: 'notesS3Sync', bucketPath: 'test-bucket/Fractal/shop' });
            expect((await waitDone(fp, n0)).phase).toBe('complete');
            // 全体の自動同期（今は fractal.s3AutoSync）はオフ — このノートの自動同期は「全体に従う」で、今はオフ
            await fp.send({ type: 'notesSyncGetSettings' });
            expect((await waitFor(fp, 'notesSyncSettings', n0)).note).toMatchObject({ autoOverride: 'inherit', autoEffective: false, autoSource: 'off' });
            expect(autoStates(fp).pop()).toBe('off');
            // このノートだけオン（この PC）
            const n1 = fp.posted.length;
            await fp.send({ type: 'notesSyncSetAutoOverride', value: 'on' });
            const st1 = await waitFor(fp, 'notesSyncSettings', n1);
            expect(st1.note).toMatchObject({ autoOverride: 'on', autoEffective: true, autoSource: 'note' });
            expect(stateA.data.get(AUTO_SYNC_OVERRIDES_KEY)).toEqual({ [path.resolve(shop)]: { v: 'on', loc: 'test-bucket/Fractal/shop' } });
            // 自動同期の数え方が見張り始めた（状態が off でなくなる — 最後に同期した時刻）
            await expect.poll(() => autoStates(fp).pop(), { timeout: 5_000 }).toBe('synced');
            // outline.note には出ない（もう一度同期しても、S3 の outline.note にも出ない）
            const n2 = fp.posted.length;
            await fp.send({ type: 'notesS3Sync', bucketPath: 'test-bucket/Fractal/shop' });
            expect((await waitDone(fp, n2)).phase).toBe('complete');
            for (const text of [fs.readFileSync(path.join(shop, 'outline.note'), 'utf8'), fake.text('Fractal/shop/outline.note')!]) {
                expect(text).not.toMatch(/syncAuto|autoOverride|autoSync/);
                expect(Object.keys(JSON.parse(text)).sort()).toEqual(['items', 'rootIds', 's3BucketPath', 'version']);
            }
            // ほかのノートには効かない
            const fp2: FakePanel = h.queuePanel();
            await provider.openNotesFolder(cafe);
            await fp2.send({ type: 'notesSyncGetSettings' });
            expect((await waitFor(fp2, 'notesSyncSettings')).note).toMatchObject({ autoOverride: 'inherit', autoEffective: false });
            // 全体に従うに戻すと消える
            const n3 = fp.posted.length;
            await fp.send({ type: 'notesSyncSetAutoOverride', value: 'inherit' });
            expect((await waitFor(fp, 'notesSyncSettings', n3)).note).toMatchObject({ autoOverride: 'inherit', autoEffective: false });
            expect(stateA.data.has(AUTO_SYNC_OVERRIDES_KEY)).toBe(false);
            await expect.poll(() => autoStates(fp).pop(), { timeout: 5_000 }).toBe('off');
            await fp.send({ type: 'notesSyncSetAutoOverride', value: 'on' });
            await expect.poll(() => stateA.data.get(AUTO_SYNC_OVERRIDES_KEY), { timeout: 5_000 }).toEqual({ [path.resolve(shop)]: { v: 'on', loc: 'test-bucket/Fractal/shop' } });
        }, { state: stateA });

        // ほかの PC（B — 別の HOME・別の globalState）: S3 から受け取ったノートは「全体に従う」（上書きは運ばれない）
        const stateB = memento();
        await withProvider({}, async ({ h, provider }) => {
            routeS3(fake);
            const tree = fakeFolderTree([], mkTmp('ov-b'));
            provider.setFolderProvider(tree);
            // その Fractal の S3 の置き場所の Fractal/ の下から受け取る（2026-12-15 の改め — 前は共通の設定 fractal.s3Bucket。同期は無効のまま）
            provider.setFractalSyncResolver(() => G({ enabled: false, target: null, s3Location: 'test-bucket' }));
            h.answers.quickPick = (items: Msg[]) => items.find((i) => i.label === 'shop');
            const fp: FakePanel = h.queuePanel();
            await provider.openNoteFromRemote({ kind: 's3' });
            const received = tree.registered[0];
            expect(fs.readFileSync(path.join(received, 'memo.md'), 'utf8')).toBe('# shop\n');
            await fp.send({ type: 'notesSyncGetSettings' });
            expect((await waitFor(fp, 'notesSyncSettings')).note).toMatchObject({ autoOverride: 'inherit', autoEffective: false, autoSource: 'off' });
            expect(stateB.data.size).toBe(0);
            expect(autoStates(fp).pop()).toBe('off');
        }, { state: stateB });
        expect(stateA.data.get(AUTO_SYNC_OVERRIDES_KEY)).toEqual({ [path.resolve(shop)]: { v: 'on', loc: 'test-bucket/Fractal/shop' } });
    });

    test('SGD-AC-2 実効の自動同期がオフの note（全体はオン・このノートはオフ）は開いても自動同期しない。オンの note（全体はオフ・このノートはオン）は開いたときに同期する', async () => {
        const fake = new FakeS3();
        const state = memento();
        await withProvider({ s3AutoSync: true, s3AutoSyncDelay: 3600 }, async ({ h, provider }) => {
            routeS3(fake);
            const off = makeNote('eff-off', 'shop', { s3BucketPath: 'test-bucket/Fractal/shop' });
            await s3Sync(s3Config('test-bucket/Fractal/shop', off), () => undefined, { s3: fake.client, baseRoot: defaultSyncBaseRoot(), now: NOW });
            await writeAutoSyncOverride(state, off, 'off');
            const lists0 = fake.callsOf('ListObjectsV2Command').length;
            const fp: FakePanel = h.queuePanel();
            await provider.openNotesFolder(off);
            await new Promise((r) => setTimeout(r, 300));
            expect(fake.callsOf('ListObjectsV2Command').length).toBe(lists0);   // 開いたときの自動同期をしない
            expect(autoStates(fp).every((s) => s === 'off')).toBe(true);
        }, { state });
        const state2 = memento();
        await withProvider({ s3AutoSyncDelay: 3600 }, async ({ h, provider }) => {
            routeS3(fake);
            const on = makeNote('eff-on', 'cafe', { s3BucketPath: 'test-bucket/Fractal/cafe' });
            await s3Sync(s3Config('test-bucket/Fractal/cafe', on), () => undefined, { s3: fake.client, baseRoot: defaultSyncBaseRoot(), now: NOW });
            fake.putText('Fractal/cafe/news.md', '# from another computer\n');
            await writeAutoSyncOverride(state2, on, 'on');
            const fp: FakePanel = h.queuePanel();
            await provider.openNotesFolder(on);
            await expect.poll(() => autoStates(fp).pop(), { timeout: 10_000 }).toBe('synced');
            expect(fs.readFileSync(path.join(on, 'news.md'), 'utf8')).toBe('# from another computer\n');
            expect(fp.posted.some((m) => m.type === 'sync-lock')).toBe(false);   // 背景の同期（画面を止めない）
        }, { state: state2 });
    });
});

// ────────────────────────────────────────────────
// SGD-AC-3 すべて同期・起動したときの背景の同期
// ────────────────────────────────────────────────

test.describe('SGD-AC-3 すべて同期・起動したときの背景の同期', () => {
    test('SGD-AC-3 すべて同期: 渡したノートを 1 つずつ順に、手動の同期と同じ道で（開いていないノートも開かずに — 開いているノートは画面を止める）。同期先の無いノート・フォルダの無いノートは飛ばし、同じ名前は聞き、1 つの失敗で残りを止めず、最後に名前つきで知らせる', async () => {
        test.setTimeout(60_000);
        const fake = new FakeS3();
        const drive = new FakeDrive();
        await withProvider({ 'googleDrive.clientId': CLIENT_ID }, async ({ h, provider }) => {
            routeS3(fake);
            await signInDrive(h, provider, drive);
            // alpha: S3 と同期してある（基準あり）— ほかの端末が memo.md を変えた
            const alpha = makeNote('all-a', 'alpha', { s3BucketPath: 'test-bucket/Fractal/alpha' });
            await s3Sync(s3Config('test-bucket/Fractal/alpha', alpha), () => undefined, { s3: fake.client, baseRoot: defaultSyncBaseRoot(), now: NOW });
            fake.putText('Fractal/alpha/memo.md', '# alpha by B\n');
            // bare: 同期先が無い（全体の同期先も無い — 今の設定のまま）
            const bare = makeNote('all-b', 'bare');
            // cedar: 同期先を持つが、この PC では同期したことが無く、相手にほかの端末の中身がある — 同じ名前の確かめ（同じノート → 混ぜる）
            const cedar = makeNote('all-c', 'cedar', { s3BucketPath: 'test-bucket/Fractal/cedar' });
            const cedarA = makeNote('all-c-a', 'cedar', { memo: '# cedar\n' });
            put(path.join(cedarA, 'from-a.md'), '# from A\n');
            await s3Sync(s3Config('test-bucket/Fractal/cedar', cedarA), () => undefined, { s3: fake.client, baseRoot: mkTmp('base-c'), now: NOW });
            // gamma: 作ったばかりで中身の無いノート（Fractal の骨組みだけ）に同期先がある・相手にほかの端末の中身がある — 同じノート → 受け取る
            // （Local Delete & Download — 開いていないので開き直さない）
            const gamma = path.join(mkTmp('all-g'), 'gamma');
            put(path.join(gamma, 'default.out'), JSON.stringify({ title: 'default', rootIds: ['n1'], nodes: { n1: { id: 'n1', parentId: null, children: [], text: '', tags: [], isPage: false, pageId: null, collapsed: false, checked: null, subtext: '', images: [], filePath: null } } }, null, 2));
            put(path.join(gamma, 'outline.note'), JSON.stringify({ version: 1, rootIds: ['default'], items: { default: { type: 'file', id: 'default', title: 'default' } }, s3BucketPath: 'test-bucket/Fractal/gamma' }, null, 2));
            const gammaA = makeNote('all-g-a', 'gamma', { memo: '# gamma from A\n' });
            await s3Sync(s3Config('test-bucket/Fractal/gamma', gammaA), () => undefined, { s3: fake.client, baseRoot: mkTmp('base-g'), now: NOW });
            const gammaLedgerOnS3 = fake.text('Fractal/gamma/outline.note');
            // gone: 登録してあるがフォルダが無い（外したディスク — 消したとは読まない）
            const gone = path.join(mkTmp('all-d'), 'gone');
            // broken: 同期に失敗する（無いバケット）
            const broken = makeNote('all-e', 'broken', { s3BucketPath: 'missing-bucket/x' });
            // fir: Drive と同期してある（基準あり）・開いている
            const firFolder = await createDriveNoteFolder(driveApi(drive), 'fir');
            const fir = makeNote('all-f', 'fir');
            const ledger = ledgerOf(fir);
            ledger.googleDriveFolder = { id: firFolder.id, name: 'fir' };
            put(path.join(fir, 'outline.note'), JSON.stringify(ledger, null, 2));
            await syncNoteWithRemote(new GDriveSyncRemote({ api: driveApi(drive), folderId: firFolder.id }), fir, () => undefined, { baseRoot: defaultSyncBaseRoot(), now: NOW });
            expect(gdriveSyncBaseEstablished(fir, firFolder.id)).toBe(true);
            const fpFir: FakePanel = h.queuePanel();
            await provider.openNotesFolder(fir);
            await expect.poll(() => fpFir.posted.length, { timeout: 5_000 }).toBeGreaterThan(0);
            // fir の画面には保存待ちの編集がある（書き出しを頼まれたら書く — ボタンの道は bridge が送る前に書き出す: すべて同期は host が頼む）
            const post = fpFir.panel.webview.postMessage;
            fpFir.panel.webview.postMessage = (m: Msg) => {
                if (m && m.type === 'notesFlushPendingSaves') { put(path.join(fir, 'memo.md'), '# fir edited\n'); }
                return post(m);
            };
            // 開いていないノートを開かない（panel を作らない）
            let panelsMade = 0;
            const make = h.vscode.window.createWebviewPanel;
            h.vscode.window.createWebviewPanel = (...a: unknown[]) => { panelsMade++; return make(...a); };
            // 進み具合（見出しと 1 つずつの文）
            const reports: Msg[] = [];
            const titles: string[] = [];
            h.vscode.window.withProgress = async (o: Msg, task: (p: unknown, tk: unknown) => unknown) => {
                titles.push(o.title);
                expect(o.cancellable).toBe(true);
                return task({ report: (v: Msg) => reports.push(v) }, { isCancellationRequested: false, onCancellationRequested: () => ({ dispose: () => undefined }) });
            };
            answerSameName(h, 'same');
            const firLocked = fpFir.posted.length;
            const results = await provider.syncAllNotes([alpha, bare, cedar, gamma, gone, broken, fir, alpha]);
            expect(results.map((r: Msg) => [r.name, r.status])).toEqual([
                ['alpha', 'synced'], ['bare', 'skipped'], ['cedar', 'synced'], ['gamma', 'synced'], ['gone', 'skipped'], ['broken', 'failed'], ['fir', 'synced'],
            ]);
            expect(results[1].reason).toBe(t('syncAllNoLocation'));
            expect(results[4].reason).toBe(t('syncAllFolderMissing'));
            expect(results[5].reason).toBeTruthy();
            // 順に（一覧の順に S3 を見た — 失敗のあとの fir も同期した）
            const firstList = (prefix: string, bucket = 'test-bucket') => fake.calls.findIndex((c) => c.name === 'ListObjectsV2Command' && c.input.Bucket === bucket && String(c.input.Prefix || '').startsWith(prefix));
            expect(firstList('Fractal/alpha/')).toBeGreaterThanOrEqual(0);
            expect(firstList('Fractal/alpha/')).toBeLessThan(firstList('Fractal/cedar/'));
            expect(firstList('Fractal/cedar/')).toBeLessThan(firstList('Fractal/gamma/'));
            expect(firstList('Fractal/gamma/')).toBeLessThan(firstList('x', 'missing-bucket'));
            // 手動の同期と同じ: alpha は受け取り、cedar は同じ名前を聞いて（1 回）混ぜた（両方のファイル・何も消さない）、fir は Drive へ送った
            expect(fs.readFileSync(path.join(alpha, 'memo.md'), 'utf8')).toBe('# alpha by B\n');
            expect(sameNameQuestions(h).length).toBe(2);   // cedar・gamma（1 つずつ）
            expect(fs.readFileSync(path.join(cedar, 'from-a.md'), 'utf8')).toBe('# from A\n');
            expect(fake.text('Fractal/cedar/memo.md')).toBeDefined();
            expect(s3SyncBaseEstablished(cedar, 'test-bucket/Fractal/cedar')).toBe(true);
            expect(drive.text(drive.find(firFolder.id, 'memo.md')!.id)).toBe('# fir edited\n');
            // gamma は骨組みで相手を上書きせずに受け取り、同期先を書いた（開いていない — 開き直さない）
            expect(fs.readFileSync(path.join(gamma, 'memo.md'), 'utf8')).toBe('# gamma from A\n');
            expect(fake.text('Fractal/gamma/outline.note')).toBe(gammaLedgerOnS3);
            expect(ledgerOf(gamma).s3BucketPath).toBe('test-bucket/Fractal/gamma');
            expect(s3SyncBaseEstablished(gamma, 'test-bucket/Fractal/gamma')).toBe(true);
            // 同期先の無いノートは何もしない（同期先を書かない・S3 に出ない）
            expect(ledgerOf(bare).s3BucketPath).toBeUndefined();
            expect(fake.keys().some((k) => k.includes('bare'))).toBe(false);
            expect(fs.existsSync(gone)).toBe(false);
            // 開いているノートは手動の同期と同じく画面を止めて戻した。開いていないノートは開かない
            const firAfter = fpFir.posted.slice(firLocked).map((m) => m.type);
            expect(firAfter).toContain('sync-lock');
            expect(firAfter).toContain('sync-applied');
            expect(firAfter.indexOf('notesFlushPendingSaves')).toBeGreaterThanOrEqual(0);
            expect(firAfter.indexOf('notesFlushPendingSaves')).toBeLessThan(firAfter.indexOf('sync-lock'));
            expect(panelsMade).toBe(0);
            // 進み具合: 見出しと「i/全部: 名前」
            expect(titles).toEqual([t('syncAllTitle')]);
            expect(reports.filter((r) => r.message).map((r) => r.message)).toEqual(['1/7: alpha', '2/7: bare', '3/7: cedar', '4/7: gamma', '5/7: gone', '6/7: broken', '7/7: fir']);
            // 結果（名前つき — 失敗があるので warning）
            const summary = h.messages.filter((m: any) => m.text.startsWith('Sync All Notes:')).pop();
            expect(summary.level).toBe('warning');
            expect(summary.text).toContain('Sync All Notes: 4 synced, 0 on hold, 2 skipped, 1 failed.');
            expect(summary.text).toContain('Synced: alpha, cedar, gamma, fir.');
            expect(summary.text).toContain(`Skipped: bare (${t('syncAllNoLocation')}), gone (${t('syncAllFolderMissing')}).`);
            expect(summary.text).toContain('Failed: broken (');
        });
    });

    test('SGD-AC-3 すべて同期は途中でやめられる（進み具合の取り消し — 今のノートは最後まで、残りは同期しない）。走っている間は 2 つ目を始めない。ノートが無ければ知らせる', async () => {
        const fake = new FakeS3();
        await withProvider({}, async ({ h, provider }) => {
            routeS3(fake);
            const one = makeNote('stop-1', 'one', { s3BucketPath: 'test-bucket/Fractal/one' });
            const two = makeNote('stop-2', 'two', { s3BucketPath: 'test-bucket/Fractal/two' });
            const three = makeNote('stop-3', 'three', { s3BucketPath: 'test-bucket/Fractal/three' });
            let cancelled = false;
            let second: Promise<unknown> | null = null;
            h.vscode.window.withProgress = async (_o: Msg, task: (p: unknown, tk: unknown) => unknown) => task({
                report: (v: Msg) => {
                    if (v.message && !second) { second = provider.syncAllNotes([three]); }   // 走っている間にもう 1 つ
                    if (v.increment) { cancelled = true; }                                     // 1 つ目が終わったら取り消す
                },
            }, { get isCancellationRequested() { return cancelled; }, onCancellationRequested: () => ({ dispose: () => undefined }) });
            const results = await provider.syncAllNotes([one, two, three]);
            expect(results.map((r: Msg) => [r.name, r.status])).toEqual([['one', 'synced'], ['two', 'notRun'], ['three', 'notRun']]);
            expect(fake.text('Fractal/one/memo.md')).toBe('# one\n');
            expect(fake.keys().some((k) => k.startsWith('Fractal/two/') || k.startsWith('Fractal/three/'))).toBe(false);
            expect(await second).toEqual([]);
            expect(h.messages.some((m: any) => m.text === t('syncAllAlreadyRunning'))).toBe(true);
            const summary = h.messages.filter((m: any) => m.text.startsWith('Sync All Notes:')).pop();
            expect(summary.level).toBe('info');
            expect(summary.text).toContain('Not synced (Sync All Notes was cancelled): two, three.');
            // ノートが無い
            expect(await provider.syncAllNotes([])).toEqual([]);
            expect(h.messages.some((m: any) => m.text === t('syncAllNoNotes'))).toBe(true);
        });
    });

    test('SGD-AC-3 起動したとき: 実効の自動同期がオンの開いていないノートを背景で 1 回ずつ同期する（画面を止めない・聞かない）。この PC で基準の無いノートは飛ばして状態を「最初の同期はボタンで」にし、オフのノート・開いているノートは同期しない', async () => {
        const fake = new FakeS3();
        const state = memento();
        await withProvider({ s3AutoSync: true, s3AutoSyncDelay: 3600 }, async ({ h, provider }) => {
            routeS3(fake);
            // alpha: 基準あり・全体に従う（全体の自動同期 = オン）— ほかの端末の変更がある
            const alpha = makeNote('st-a', 'alpha', { s3BucketPath: 'test-bucket/Fractal/alpha' });
            await s3Sync(s3Config('test-bucket/Fractal/alpha', alpha), () => undefined, { s3: fake.client, baseRoot: defaultSyncBaseRoot(), now: NOW });
            fake.putText('Fractal/alpha/news.md', '# news from B\n');
            // beta: 基準あり・このノートはオフ（この PC）— 手元で書いたものを送らない
            const beta = makeNote('st-b', 'beta', { s3BucketPath: 'test-bucket/Fractal/beta' });
            await s3Sync(s3Config('test-bucket/Fractal/beta', beta), () => undefined, { s3: fake.client, baseRoot: defaultSyncBaseRoot(), now: NOW });
            await writeAutoSyncOverride(state, beta, 'off');
            put(path.join(beta, 'memo.md'), '# beta local\n');
            // cedar: 同期先はあるが、この PC で基準が無い（相手に中身がある）— 飛ばす（自動同期は一度手で同期したあと: ADR-0019）
            const cedar = makeNote('st-c', 'cedar', { s3BucketPath: 'test-bucket/Fractal/cedar' });
            fake.putText('Fractal/cedar/memo.md', '# cedar on S3\n');
            const cedarOnS3 = s3Snapshot(fake, 'Fractal/cedar/');
            // delta: 開いている（開いたときの同期と見張りのまま — 起動したときの同期はしない）
            const delta = makeNote('st-d', 'delta', { s3BucketPath: 'test-bucket/Fractal/delta' });
            await s3Sync(s3Config('test-bucket/Fractal/delta', delta), () => undefined, { s3: fake.client, baseRoot: defaultSyncBaseRoot(), now: NOW });
            const fpDelta: FakePanel = h.queuePanel();
            await provider.openNotesFolder(delta);
            await expect.poll(() => autoStates(fpDelta).pop(), { timeout: 10_000 }).toBe('synced');
            // echo: 同期先が無い
            const echo = makeNote('st-e', 'echo');
            let panelsMade = 0;
            const make = h.vscode.window.createWebviewPanel;
            h.vscode.window.createWebviewPanel = (...a: unknown[]) => { panelsMade++; return make(...a); };
            const deltaPosts = fpDelta.posted.length;
            const lists = () => fake.callsOf('ListObjectsV2Command').map((c) => String(c.input.Prefix || ''));
            const lists0 = lists().length;
            const done = await provider.syncNotesOnStartup([alpha, beta, cedar, delta, echo, alpha]);
            expect(done.map((d: Msg) => [path.basename(d.note), d.outcome.status])).toEqual([['alpha', 'ok'], ['cedar', 'needs-manual']]);
            // alpha は受け取った（背景の同期 — 自動同期と同じ）
            expect(fs.readFileSync(path.join(alpha, 'news.md'), 'utf8')).toBe('# news from B\n');
            // beta（オフ）・cedar（基準なし）・delta（開いている）・echo（同期先なし）は S3 を見ない・書かない
            expect(lists().slice(lists0).filter((p) => !p.startsWith('Fractal/alpha/'))).toEqual([]);
            expect(fake.text('Fractal/beta/memo.md')).toBe('# beta\n');
            expect(s3Snapshot(fake, 'Fractal/cedar/')).toEqual(cedarOnS3);
            expect(fs.existsSync(path.join(cedar, 'memo.md')) && fs.readFileSync(path.join(cedar, 'memo.md'), 'utf8')).toBe('# cedar\n');
            // 画面を止めない・聞かない・知らせない（閉じている note）・開かない
            expect(h.messages).toEqual([]);
            expect(fpDelta.posted.slice(deltaPosts).some((m) => m.type === 'sync-lock')).toBe(false);
            expect(panelsMade).toBe(0);
            // 基準の無いノートの状態は「最初の同期はボタンで」（開いたときに Tools タブに出る）
            const scheduler = (provider as any).getAutoSync();
            expect(scheduler.statusOf(cedar)).toMatchObject({ state: 'needs-manual' });
            // 起動したときの同期の状態は閉じている note でも持っておく（開いたときに出す — 2026-12-14 のレビュー）。知らせることが無ければ detail は無い
            expect(scheduler.statusOf(alpha)).toEqual({ state: 'synced', at: expect.any(Number) });
            const fpCedar: FakePanel = h.queuePanel();
            await provider.openNotesFolder(cedar);
            await expect.poll(() => autoStates(fpCedar).pop(), { timeout: 5_000 }).toBe('needs-manual');
        }, { state });
    });

    test('SGD-AC-3 起動したときの同期の数え方（runInBackground）: 閉じている note だけ・自動同期と同じ host.runAuto（kind startup）・同時に 1 つ。閉じている間は状態も知らせも出さず、基準が無ければ同期せずに「最初の同期はボタンで」を持っておき、開いたときに出す', async () => {
        const established: Record<string, boolean> = { '/n/a': true, '/n/b': false, '/n/c': true };
        const { h, scheduler } = makeScheduler({ autoOn: { '/n/a': true, '/n/b': true, '/n/c': true, '/n/off': false }, established: (n) => established[n] === true });
        // 開いていない・基準あり — 走らせる（状態は出さない）
        const pa = scheduler.runInBackground('/n/a');
        await flush();
        expect(h.runs.map((r) => [r.note, r.ctx.kind])).toEqual([['/n/a', 'startup']]);
        // 走っている間にもう 1 回 — 走らせない
        expect(await scheduler.runInBackground('/n/a')).toBeNull();
        h.runs[0].resolve({ status: 'failed', reason: 'offline' });
        expect(await pa).toEqual({ status: 'failed', reason: 'offline' });
        expect(h.statuses).toEqual([]);
        expect(h.notices).toEqual([]);   // 閉じている note の失敗は知らせない（開いて続けて失敗したら知らせる）
        // 自動同期を使わない note — 何もしない
        expect(await scheduler.runInBackground('/n/off')).toBeNull();
        // 基準が無い — 同期しない・知らせない。状態は持っておき、開いたときに出して 1 回知らせる
        expect(await scheduler.runInBackground('/n/b')).toEqual({ status: 'needs-manual' });
        expect(h.runs.length).toBe(1);
        expect(scheduler.statusOf('/n/b')).toMatchObject({ state: 'needs-manual' });
        expect(h.notices).toEqual([]);
        scheduler.open('/n/b');
        expect(h.notices.length).toBe(1);
        expect(h.statuses.filter((s) => s.note === '/n/b').pop()!.st).toMatchObject({ state: 'needs-manual' });
        // 開いている note — open() の同期と見張りに任せる（開いたときの同期が終わったあとも、起動したときの同期はしない）
        scheduler.open('/n/c');
        expect(h.runs.map((r) => [r.note, r.ctx.kind])).toEqual([['/n/a', 'startup'], ['/n/c', 'open']]);
        h.runs[1].resolve(OK);
        await flush();
        expect(await scheduler.runInBackground('/n/c')).toBeNull();
        expect(h.runs.length).toBe(2);
    });
});

// ────────────────────────────────────────────────
// SGD-AC-4（host）: Tools タブから外したもの
// ────────────────────────────────────────────────

test.describe('SGD-AC-4 host: Tools タブの「S3 / Google Drive にあるノートを開く」を外した（2026-12-14 の決定）', () => {
    test('SGD-AC-4 host: パネルから notesOpenNoteFromRemote が来ても何もしない（一覧も「このノートに受け取る」も出さない — コマンド・Notes の見出しは今までどおり新しいノートに受け取る）', async () => {
        const fake = new FakeS3();
        const a = makeNote('rm-a', 'shop');
        await s3Sync(s3Config('test-bucket/Fractal/shop', a), () => undefined, { s3: fake.client, baseRoot: mkTmp('base-rm'), now: NOW });
        await withProvider({}, async ({ h, provider }) => {
            routeS3(fake);
            const tree = fakeFolderTree([], mkTmp('rm-parent'));
            provider.setFolderProvider(tree);
            // 今 Notes に出している Fractal の S3 の置き場所（2026-12-15 の改め — 前は共通の設定 fractal.s3Bucket）
            provider.setFractalSyncResolver(() => G({ enabled: false, target: null, s3Location: 'test-bucket' }));
            const fresh = path.join(mkTmp('rm-b'), 'blank');
            fs.mkdirSync(fresh, { recursive: true });
            const fp: FakePanel = h.queuePanel();
            await provider.openNotesFolder(fresh);
            h.answers.quickPick = (items: Msg[]) => items.find((i) => i.label === 'shop');
            const calls0 = fake.calls.length;
            await fp.send({ type: 'notesOpenNoteFromRemote', kind: 's3' });
            await new Promise((r) => setTimeout(r, 200));
            expect(h.quickPicks).toEqual([]);
            expect(fake.calls.length).toBe(calls0);
            expect(fs.existsSync(path.join(fresh, 'memo.md'))).toBe(false);
            // コマンド（Notes の見出し・File のメニュー）は新しいノートに受け取る — 置き場所の選びに「このノートに」は無い
            h.queuePanel();
            await provider.openNoteFromRemote({ kind: 's3' });
            expect(h.quickPicks.map((q: Msg) => q.items.map((i: Msg) => i.label))).toEqual([['shop']]);
            expect(fs.readFileSync(path.join(tree.registered[0], 'memo.md'), 'utf8')).toBe('# shop\n');
        });
    });
});

// ────────────────────────────────────────────────
// SGD-AC-3 すべて同期の入口と文（7 つの言語）
// ────────────────────────────────────────────────

test.describe('SGD-AC-3 すべて同期の入口と文', () => {
    const ROOT = path.resolve(__dirname, '../..');
    const LOCALES = ['en', 'ja', 'es', 'fr', 'ko', 'zh-cn', 'zh-tw'];
    const HOST_KEYS = ['syncGlobalNoBucket', 'syncGlobalBadName', 'syncGlobalNone', 'syncAllTitle', 'syncAllProgress', 'syncAllAlreadyRunning', 'syncAllNoNotes',
        'syncAllSummary', 'syncAllSyncedList', 'syncAllFailedList', 'syncAllSkippedList', 'syncAllStoppedList', 'syncAllNoLocation', 'syncAllFolderMissing',
        'syncAllNeedsMigration', 'syncAllCancelled', 'syncAllHeldList', 'syncAllHeldDeletes', 'syncAllAboutNote', 'syncUnsavedChanges', 'syncUnsavedChangesDetail',
        'syncUnsavedSave', 'syncUnsavedDiscard', 'syncUnsavedCancel', 'openRemoteNoteFailed'];
    const WEB_KEYS = ['notesSyncNoteAutoLabel', 'notesSyncAutoInherit', 'notesSyncAutoOn', 'notesSyncAutoOff', 'notesSyncAutoEffectiveOnNote', 'notesSyncAutoEffectiveOffNote',
        'notesSyncAutoEffectiveOnGlobal', 'notesSyncAutoEffectiveOffGlobal', 'notesSyncUsesGlobal', 'notesSyncGlobalUnavailable', 'notesSyncAdoptGlobal',
        'notesSyncAdoptGlobalConfirm', 'notesSyncAdopt', 'notesSyncAutoNotRunning', 'notesSyncAutoNoLocation', 'notesSyncAutoNeedsFirstSync'];
    /** locale の messages / webviewMessages の 1 つの値（1 行で書いてある） */
    const value = (src: string, block: 'messages' | 'webviewMessages', key: string): string | null => {
        const start = src.indexOf(`export const ${block} = {`);
        const end = src.indexOf('\n};', start);
        const m = new RegExp(`\\n  ${key}: '((?:[^'\\\\]|\\\\.)*)',`).exec(src.slice(start, end));
        return m ? m[1] : null;
    };

    test('SGD-AC-3 すべて同期は Notes の見出しのボタン（⟳）・コマンド・デスクトップ版の File のメニュー（左の一覧の見出しは package.json から）— Notes に出ている一覧のノートを渡す', () => {
        const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
        expect(pkg.contributes.commands.find((c: Msg) => c.command === 'fractal.syncAllNotes')).toEqual({
            command: 'fractal.syncAllNotes', title: '%command.syncAllNotes.title%', category: 'Fractal Note', icon: '$(sync)',
        });
        expect(pkg.contributes.menus['view/title'].find((m: Msg) => m.command === 'fractal.syncAllNotes')).toEqual({
            command: 'fractal.syncAllNotes', when: 'view == notesExplorer && fractal.hasNotesRegistry', group: 'navigation@4',
        });
        const ext = fs.readFileSync(path.join(ROOT, 'src', 'extension.ts'), 'utf8');
        expect(ext).toContain("registerCommand('fractal.syncAllNotes', () => notesEditorProvider.syncAllNotes(notesFolderProvider.getFolders()))");
        expect(ext).toContain('notesEditorProvider.syncNotesOnStartup(notesFolderProvider.getAllFolders(), { keepGoing: keepStartupLease })');
        const menu = fs.readFileSync(path.join(ROOT, 'electron', 'src', 'main', 'menu.ts'), 'utf8');
        expect(menu).toContain("{ label: 'Sync All Notes', click: () => a.syncAllNotes() }");
        const shell = fs.readFileSync(path.join(ROOT, 'electron', 'src', 'main', 'desktop-shell.ts'), 'utf8');
        expect(shell).toContain("syncAllNotes: () => void this.command('fractal.syncAllNotes')");
        // 7 つの言語の名前（英語のままではない）
        const en = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.nls.json'), 'utf8'));
        expect(en['command.syncAllNotes.title']).toBe('Sync All Notes');
        for (const loc of LOCALES.filter((l) => l !== 'en')) {
            const o = JSON.parse(fs.readFileSync(path.join(ROOT, `package.nls.${loc}.json`), 'utf8'));
            expect(o['command.syncAllNotes.title'], loc).toBeTruthy();
            expect(o['command.syncAllNotes.title'], loc).not.toBe(en['command.syncAllNotes.title']);
            // 古い fractal.s3AutoSync は使わない（説明・deprecated の文 — 2026-12-14 の改め）
            expect(o['config.s3AutoSync.description'], loc).not.toBe(en['config.s3AutoSync.description']);
            expect(o['config.deprecated.s3AutoSync'], loc).toBeTruthy();
            expect(o['config.deprecated.s3AutoSync'], loc).not.toBe(en['config.deprecated.s3AutoSync']);
        }
        expect(en['config.s3AutoSync.description']).toMatch(/^Old setting \(not used\)/);
    });

    test('SGD-AC-3 すべて同期・全体の同期先・Tools タブの文はどの言語にもあり（英語のままではない）、{…} の名前がそろう', () => {
        const srcs: Record<string, string> = {};
        for (const loc of LOCALES) srcs[loc] = fs.readFileSync(path.join(ROOT, 'src', 'i18n', 'locales', `${loc}.ts`), 'utf8');
        const iface = fs.readFileSync(path.join(ROOT, 'src', 'i18n', 'messages.ts'), 'utf8');
        const holes = (s: string) => (s.match(/\{[a-z]+\}/g) || []).sort().join(',');
        for (const [block, keys] of [['messages', HOST_KEYS], ['webviewMessages', WEB_KEYS]] as const) {
            for (const key of keys) {
                expect(iface, key).toMatch(new RegExp(`\\n  ${key}: string;`));
                const enText = value(srcs.en, block, key);
                expect(enText, `en ${key}`).toBeTruthy();
                for (const loc of LOCALES.filter((l) => l !== 'en')) {
                    const v = value(srcs[loc], block, key);
                    expect(v, `${loc} ${key}`).toBeTruthy();
                    expect(holes(v!), `${loc} ${key}`).toBe(holes(enText!));
                    // 英語のままではない（数字と記号だけの文 — 進み具合 — は同じでよい）
                    if (/[A-Za-z]{3}/.test(enText!.replace(/\{[a-z]+\}/g, ''))) expect(v, `${loc} ${key}`).not.toBe(enText);
                }
            }
        }
        // Tools タブの「S3 / Google Drive にあるノートを開く…」と「このノートに受け取る」の文は外した（使われない文を残さない）
        for (const loc of LOCALES) {
            for (const gone of ['notesOpenRemoteNote', 'openRemoteNoteIntoThis', 'openRemoteNoteAsNew', 'openRemoteNotePickPlace']) {
                expect(srcs[loc], `${loc} ${gone}`).not.toMatch(new RegExp(`\\n  ${gone}: `));
            }
        }
    });
});

// ────────────────────────────────────────────────
// 2026-12-14 のレビューの直し
// ────────────────────────────────────────────────

/** 同期の基準を作ってある S3 のノート（この PC の HOME の基準 — provider と同じ） */
async function syncedS3Note(fake: FakeS3, tag: string, name: string, o: { memo?: string } = {}): Promise<string> {
    const note = makeNote(tag, name, { s3BucketPath: `test-bucket/Fractal/${name}`, memo: o.memo });
    await s3Sync(s3Config(`test-bucket/Fractal/${name}`, note), () => undefined, { s3: fake.client, baseRoot: defaultSyncBaseRoot(), now: NOW });
    return note;
}
/** 同期の基準を作ってある Drive のノート */
async function syncedDriveNote(drive: FakeDrive, tag: string, name: string): Promise<{ note: string; folderId: string }> {
    const folder = await createDriveNoteFolder(driveApi(drive), name);
    const note = makeNote(tag, name);
    const ledger = ledgerOf(note);
    ledger.googleDriveFolder = { id: folder.id, name };
    put(path.join(note, 'outline.note'), JSON.stringify(ledger, null, 2));
    await syncNoteWithRemote(new GDriveSyncRemote({ api: driveApi(drive), folderId: folder.id }), note, () => undefined, { baseRoot: defaultSyncBaseRoot(), now: NOW });
    return { note, folderId: folder.id };
}
/** 偽の S3 のネットが切れた（その prefix の下へ送ると落ちる） */
function cutNetwork(fake: FakeS3, prefixes: string[]): void {
    fake.beforeSend = (_name: string, input: any) => {
        const where = String((input && (input.Prefix || input.Key)) || '');
        if (prefixes.some((p) => where.startsWith(p))) { throw Object.assign(new Error('socket hang up'), { name: 'TimeoutError' }); }
    };
}
/** VS Code のエディタで保存していない文書（偽） */
const dirtyDoc = (file: string) => ({ isDirty: true, uri: { fsPath: file, scheme: 'file', toString: () => 'file://' + file }, save: async () => true });
const statusOf = (fp: FakePanel) => fp.posted.filter((m) => m.type === 'notesS3AutoSyncStatus');

test.describe('SGD-AC 2026-12-14 のレビューの直し', () => {
    test('SGD-AC-3 起動したときの同期（レビュー 1）: 閉じているノートの両方残した・失敗は、終わってからノートの名前つきでまとめて 1 回（同じわけの失敗は 1 つの文に名前を並べる）。その状態はノートに残り、開いたときに出す — 開いたときの同期でもう一度は知らせない', async () => {
        test.setTimeout(60_000);
        const fake = new FakeS3();
        await withProvider({ s3AutoSync: true, s3AutoSyncDelay: 3600 }, async ({ h, provider }) => {
            routeS3(fake);
            // alpha: この PC とほかの端末が同じ画像を変えた（両方残す）
            const alpha = makeNote('bg-a', 'alpha', { s3BucketPath: 'test-bucket/Fractal/alpha' });
            put(path.join(alpha, 'pic.png'), Buffer.from('A0'));
            await s3Sync(s3Config('test-bucket/Fractal/alpha', alpha), () => undefined, { s3: fake.client, baseRoot: defaultSyncBaseRoot(), now: NOW });
            put(path.join(alpha, 'pic.png'), Buffer.from('A1'));
            // 書いてすぐのファイルは背景の同期が飛ばす（書いている途中かもしれない — busySkipped）— 少し前に書いたことにする
            const earlier = new Date(Date.now() - 120_000);
            fs.utimesSync(path.join(alpha, 'pic.png'), earlier, earlier);
            fake.putText('Fractal/alpha/pic.png', Buffer.from('B1'));
            // bravo・charlie: ネットが切れている（同じわけで失敗する）
            const bravo = await syncedS3Note(fake, 'bg-b', 'bravo');
            const charlie = await syncedS3Note(fake, 'bg-c', 'charlie');
            cutNetwork(fake, ['Fractal/bravo/', 'Fractal/charlie/']);
            const done = await provider.syncNotesOnStartup([alpha, bravo, charlie]);
            expect(done.map((d: Msg) => [path.basename(d.note), d.outcome.status])).toEqual([['alpha', 'ok'], ['bravo', 'failed'], ['charlie', 'failed']]);
            // まとめて 1 回（失敗があるので error）: alpha の両方残した・bravo と charlie の失敗（1 つの文）
            expect(h.messages.length).toBe(1);
            const notice = h.messages[0];
            expect(notice.level).toBe('error');
            expect(notice.text).toContain('(alpha)');
            expect(notice.text).toContain('pic');
            expect(notice.text).toContain('(bravo, charlie) could not sync');
            expect(notice.text.split('could not sync').length - 1).toBe(1);
            // alpha を開く — 「HH:MM に同期」に閉じている間に知らせたことを添える（title）。開いたときの同期でもう一度は知らせない
            const fpA: FakePanel = h.queuePanel();
            await provider.openNotesFolder(alpha);
            await expect.poll(() => autoStates(fpA).join(','), { timeout: 10_000 }).toMatch(/syncing,synced$/);
            expect(statusOf(fpA)[0]).toMatchObject({ state: 'synced' });   // 開いてすぐ（同期の前）から出す
            expect(String(statusOf(fpA)[0].detail)).toContain('pic');
            expect(String(statusOf(fpA).pop()!.detail)).toContain('pic');
            expect(h.messages.length).toBe(1);
            // bravo を開く — 状態は失敗（わけ）。開いたときの同期も同じわけで失敗するが、もう一度は知らせない
            const fpB: FakePanel = h.queuePanel();
            await provider.openNotesFolder(bravo);
            await expect.poll(() => autoStates(fpB).join(','), { timeout: 10_000 }).toMatch(/syncing,failed$/);
            expect(statusOf(fpB)[0]).toMatchObject({ state: 'failed' });
            expect(String(statusOf(fpB)[0].reason)).toBeTruthy();
            expect(h.messages.length).toBe(1);
            fake.beforeSend = null;
        });
    });

    test('SGD-AC-3 すべて同期の確かめと結果（レビュー 2・6）: 確かめ（削除・保存していない文書 — i18n）にノートの名前を出す。消すのを止めた・確かめを閉じたノートは「止めた」（同期したに数えない）。ノートごとの知らせは出さず、まとめに名前つきで。捨てて続けるは開いていないノートの文書も戻す', async () => {
        test.setTimeout(60_000);
        const fake = new FakeS3();
        await withProvider({}, async ({ h, provider }) => {
            routeS3(fake);
            // alpha: 両方で別の行を変えた（混ぜる — ふだんは「同期しました」の知らせ）
            const alpha = await syncedS3Note(fake, 'q-a', 'alpha', { memo: 'line1\nline2\nline3\n' });
            put(path.join(alpha, 'memo.md'), 'line1 A\nline2\nline3\n');
            fake.putText('Fractal/alpha/memo.md', 'line1\nline2\nline3 B\n');
            // bravo: 同期したファイルがこの PC で全部消えた — 消すかどうかの確かめ（閉じる = 決めるまで消さない）
            const bravo = await syncedS3Note(fake, 'q-b', 'bravo');
            fs.rmSync(path.join(bravo, 'main.out'));
            fs.rmSync(path.join(bravo, 'memo.md'));
            // charlie・delta: VS Code のエディタで保存していない文書がある（charlie は捨てて続ける・delta は確かめを閉じる）
            const charlie = await syncedS3Note(fake, 'q-c', 'charlie');
            const delta = await syncedS3Note(fake, 'q-d', 'delta');
            const charlieDoc = dirtyDoc(path.join(charlie, 'memo.md'));
            h.vscode.workspace.textDocuments.push(charlieDoc, dirtyDoc(path.join(delta, 'memo.md')));
            h.answers.message = (_l: string, text: string, options: Msg | undefined, items: string[]) =>
                options && options.modal && items.includes(t('syncUnsavedDiscard')) && text.includes('charlie') ? t('syncUnsavedDiscard') : undefined;
            const results = await provider.syncAllNotes([alpha, bravo, charlie, delta]);
            expect(results.map((r: Msg) => [r.name, r.status])).toEqual([['alpha', 'synced'], ['bravo', 'held'], ['charlie', 'synced'], ['delta', 'held']]);
            expect(results[1].reason).toBe(t('syncAllHeldDeletes'));
            expect(results[3].reason).toBe(t('syncAllCancelled'));
            expect(fake.text('Fractal/bravo/memo.md')).toBe('# bravo\n');   // 止めた — 消していない
            // 確かめにはどのノートの話かが出る（開いていないノートも）。保存していない文書の確かめは i18n の文
            const modals = h.messages.filter((m: any) => m.options && m.options.modal);
            const deleteCheck = modals.filter((m: any) => m.items.length === 2);
            expect(deleteCheck.length).toBe(1);
            expect(deleteCheck[0].text.startsWith('“bravo”: ')).toBe(true);
            const unsaved = modals.filter((m: any) => m.items.includes(t('syncUnsavedDiscard')));
            expect(unsaved.map((m: any) => m.text)).toEqual([`“charlie”: ${t('syncUnsavedChanges')}`, `“delta”: ${t('syncUnsavedChanges')}`]);
            expect(unsaved[0].items).toEqual([t('syncUnsavedSave'), t('syncUnsavedDiscard'), t('syncUnsavedCancel')]);
            expect(unsaved[0].options.detail).toBe(t('syncUnsavedChangesDetail').replace('{count}', '1'));
            // 捨てて続ける — 開いていないノートでも、その文書の変更を捨てる（確かめを閉じた delta の文書はそのまま）
            expect(h.commands.filter((c: unknown[]) => c[0] === 'workbench.action.files.revertResource').map((c: any[]) => c[1].fsPath)).toEqual([charlieDoc.uri.fsPath]);
            // ノートごとの知らせはその場で出さない — 最後のまとめ 1 つに、ノートの名前つきで
            const shown = h.messages.filter((m: any) => !(m.options && m.options.modal));
            expect(shown.length).toBe(1);
            expect(shown[0].level).toBe('warning');
            expect(shown[0].text).toContain('Sync All Notes: 2 synced, 2 on hold, 0 skipped, 0 failed.');
            expect(shown[0].text).toContain('Synced: alpha, charlie.');
            expect(shown[0].text).toContain(`On hold: bravo (${t('syncAllHeldDeletes')}), delta (${t('syncAllCancelled')}).`);
            expect(shown[0].text).toContain('“alpha”: ');
            expect(shown[0].text).toContain('“bravo”: ');
            expect(results[0].details.length).toBe(1);
            expect(fs.readFileSync(path.join(alpha, 'memo.md'), 'utf8')).toBe('line1 A\nline2\nline3 B\n');
        });
    });

    test('SGD-AC-3 保存していない文書の確かめは i18n（日本語の画面 — レビュー 2）', async () => {
        const fake = new FakeS3();
        await withProvider({}, async ({ h, provider }) => {
            routeS3(fake);
            h.load('../../src/i18n/messages').initLocale('ja', 'ja');
            // eslint-disable-next-line @typescript-eslint/no-var-requires
            const ja = require('../../src/i18n/locales/ja').messages;
            const echo = await syncedS3Note(fake, 'q-ja', 'echo');
            h.vscode.workspace.textDocuments.push(dirtyDoc(path.join(echo, 'memo.md')));
            await provider.syncAllNotes([echo]);
            const unsaved = h.messages.find((m: any) => m.options && m.options.modal)!;
            expect(unsaved.text).toBe(`「echo」: ${ja.syncUnsavedChanges}`);
            expect(unsaved.items).toEqual([ja.syncUnsavedSave, ja.syncUnsavedDiscard, ja.syncUnsavedCancel]);
            expect(unsaved.options.detail).toBe(ja.syncUnsavedChangesDetail.replace('{count}', '1'));
            expect(unsaved.text).not.toContain('Unsaved');
        });
    });

    test('SGD-AC-3 すべて同期の間に開いたノートの画面も、同期のあとに読み直す（終わってから開いているかを見直す — レビュー 6）', async () => {
        const fake = new FakeS3();
        await withProvider({}, async ({ h, provider }) => {
            routeS3(fake);
            const echo = await syncedS3Note(fake, 'mid', 'echo');
            fake.putText('Fractal/echo/memo.md', '# echo by B\n');
            let fp: FakePanel | null = null;
            fake.beforeSend = async (name: string, input: any) => {
                if (!fp && name === 'GetObjectCommand' && String(input.Key) === 'Fractal/echo/memo.md') {
                    fp = h.queuePanel();
                    await provider.openNotesFolder(echo);   // 同期の間に開いた
                }
            };
            const results = await provider.syncAllNotes([echo]);
            fake.beforeSend = null;
            expect(results.map((r: Msg) => r.status)).toEqual(['synced']);
            expect(fp).toBeTruthy();
            const types = fp!.posted.map((m) => m.type);
            expect(types).toContain('sync-applied');
            expect(fs.readFileSync(path.join(echo, 'memo.md'), 'utf8')).toBe('# echo by B\n');
        });
    });

    test('SGD-AC-3 S3 / Google Drive にあるノートを開く（レビュー 4）: 受け取れなかったら開かない（フォルダは空のまま）。案内のとおり、もう一度このコマンドで同じ空のフォルダを選ぶと受け取れる', async () => {
        const fake = new FakeS3();
        const a = makeNote('or-a', 'shop');
        await s3Sync(s3Config('test-bucket/Fractal/shop', a), () => undefined, { s3: fake.client, baseRoot: mkTmp('base-or'), now: NOW });
        const remoteLedger = fake.text('Fractal/shop/outline.note');
        await withProvider({}, async ({ h, provider }) => {
            routeS3(fake);
            const parent = mkTmp('or-parent');
            provider.setFolderProvider(fakeFolderTree([], parent));
            provider.setFractalSyncResolver(() => G({ enabled: false, target: null, s3Location: 'test-bucket' }));   // その Fractal の S3 の置き場所（2026-12-15 の改め）
            h.answers.quickPick = (items: Msg[]) => items.find((i) => i.label === 'shop');
            let panelsMade = 0;
            const make = h.vscode.window.createWebviewPanel;
            h.vscode.window.createWebviewPanel = (...x: unknown[]) => { panelsMade++; return make(...x); };
            let gets = 0;
            fake.beforeSend = (name: string) => { if (name === 'GetObjectCommand' && ++gets === 2) throw Object.assign(new Error('socket hang up'), { name: 'TimeoutError' }); };
            await provider.openNoteFromRemote({ kind: 's3' });
            fake.beforeSend = null;
            const note = path.join(parent, 'shop');
            const err = h.messages.find((m: any) => m.level === 'error')!;
            expect(err.text.startsWith('Could not download “shop”')).toBe(true);
            expect(err.text).toContain('run “Open Note from S3 / Google Drive…” again and choose the same empty folder');
            expect(err.text).not.toContain('Same Note');
            expect(panelsMade).toBe(0);                 // 開かない（開くと骨組みを書き、空のフォルダでなくなる）
            expect(fs.readdirSync(note)).toEqual([]);   // 空のまま（途中までも入れない）
            // もう一度 — 同じ空のフォルダ（newNoteFolder は中身の無いフォルダをそのまま使う）に受け取り、同期先を書いて開く
            h.queuePanel();
            await provider.openNoteFromRemote({ kind: 's3' });
            expect(fs.readFileSync(path.join(note, 'memo.md'), 'utf8')).toBe('# shop\n');
            expect(ledgerOf(note).s3BucketPath).toBe('test-bucket/Fractal/shop');
            expect(fake.text('Fractal/shop/outline.note')).toBe(remoteLedger);
            expect(panelsMade).toBe(1);
        });
    });

    test('SGD-AC-3 すべて同期: 開いていない Google Drive のノートは同期先を outline.note から読むだけ — 同期の前に台帳を書き直さない（S3 と同じ — レビュー 5）', async () => {
        const drive = new FakeDrive();
        await withProvider({ 'googleDrive.clientId': CLIENT_ID }, async ({ h, provider }) => {
            await signInDrive(h, provider, drive);
            const { note, folderId } = await syncedDriveNote(drive, 'gd-ro', 'pine');
            // 目次に無い .out がある（NotesFileManager で読み込むと目次に足して outline.note を書き直す）
            put(path.join(note, 'extra.out'), outJson('extra', 'extra'));
            const before = fs.readFileSync(path.join(note, 'outline.note'), 'utf8');
            const results = await provider.syncAllNotes([note]);
            expect(results.map((r: Msg) => r.status)).toEqual(['synced']);
            expect(fs.readFileSync(path.join(note, 'outline.note'), 'utf8')).toBe(before);
            expect(drive.text(drive.find(folderId, 'outline.note')!.id)).toBe(before);
            expect(drive.find(folderId, 'extra.out')).toBeTruthy();   // 同期はした
        });
    });

    test('SGD-AC-1 自動同期の秒数は実効の設定の 1 か所から — 数え方と Tools タブが同じ値（差し替え口の全体の設定 — レビュー 7）', async () => {
        test.setTimeout(60_000);
        const fake = new FakeS3();
        await withProvider({ s3AutoSyncDelay: 3600 }, async ({ h, provider }) => {
            routeS3(fake);
            provider.setGlobalSyncResolver(() => G({ target: null, autoSync: true, delaySeconds: 7 }));
            const kilo = await syncedS3Note(fake, 'delay', 'kilo');
            const fp: FakePanel = h.queuePanel();
            await provider.openNotesFolder(kilo);
            await expect.poll(() => autoStates(fp).join(','), { timeout: 10_000 }).toMatch(/syncing,synced$/);
            put(path.join(kilo, 'memo.md'), '# kilo changed\n');
            await expect.poll(() => autoStates(fp).pop(), { timeout: 10_000 }).toBe('pending');
            const pending = statusOf(fp).filter((m) => m.state === 'pending').pop()!;
            expect(pending.remainingMs).toBeLessThanOrEqual(7000);
            expect(pending.remainingMs).toBeGreaterThan(3000);
            const n0 = fp.posted.length;
            await fp.send({ type: 'notesSyncGetSettings' });
            expect((await waitFor(fp, 'notesSyncSettings', n0)).global.delaySeconds).toBe(7);
        });
    });

    test('SGD-AC-2 上書きの片付け（reconcileAutoSyncOverrides — レビュー 8・2 回目のレビュー 1）: この窓で一覧から外すのを見たノートは消す。フォルダの無いノート（動かした・名前を変えた）は同じ同期先のノートが 1 つだけならそこへ移す・無ければ消す。一覧に入っていない（一覧に足さずに開いた）ノート・開いているノートは触らない。登録してあるノートは同期先を今のものに。一覧を読めないときは何もしない', async () => {
        const st = memento();
        const root = mkTmp('rc');
        const P = (n: string) => path.join(root, n);
        for (const d of ['keep', 'gone', 'moved-new', 'twin-1', 'twin-2', 'loose', 'open-removed']) fs.mkdirSync(P(d));
        await writeAutoSyncOverride(st, P('keep'), 'on', 'b/Fractal/keep');
        await writeAutoSyncOverride(st, P('gone'), 'off', 'b/Fractal/gone');            // この窓で一覧から外した（フォルダはある）
        await writeAutoSyncOverride(st, P('moved-old'), 'on', 'gdrive:abc');            // 動かした（フォルダが無い）
        await writeAutoSyncOverride(st, P('lost'), 'off', 'b/Fractal/twin');            // 同じ同期先のノートが 2 つ — どちらか分からない
        await writeAutoSyncOverride(st, P('bare-old'), 'on');                           // 同期先を覚えていない（フォルダが無い）
        await writeAutoSyncOverride(st, P('loose'), 'on', 'b/Fractal/loose');           // 一覧に入っていない（一覧に足さずに開いた）
        await writeAutoSyncOverride(st, P('open-removed'), 'on', 'b/Fractal/or');       // 一覧から外したが開いている
        const locs: Record<string, string> = { [P('keep')]: 'b/Fractal/keep-2', [P('moved-new')]: 'gdrive:abc', [P('twin-1')]: 'b/Fractal/twin', [P('twin-2')]: 'b/Fractal/twin' };
        const registered = [P('keep'), P('moved-new'), P('twin-1'), P('twin-2')];
        const input = { registered, open: [P('open-removed')], exists: (p: string) => fs.existsSync(p), locationOf: (p: string) => locs[p] || null };
        const before = st.data.get(AUTO_SYNC_OVERRIDES_KEY);
        // 一覧を読めない — 何もしない（次の previous も無し）
        expect(await reconcileAutoSyncOverrides(st, { ...input, previous: null, complete: false })).toEqual({ removed: [], moved: [], registered: null });
        expect(st.data.get(AUTO_SYNC_OVERRIDES_KEY)).toEqual(before);
        const r = await reconcileAutoSyncOverrides(st, { ...input, previous: [...registered, P('gone'), P('open-removed')], complete: true });
        expect(r.registered).toEqual(registered.map((p) => path.resolve(p)));
        expect(r.moved).toEqual([{ from: path.resolve(P('moved-old')), to: path.resolve(P('moved-new')) }]);
        expect(r.removed.sort()).toEqual([P('gone'), P('lost'), P('bare-old')].map((p) => path.resolve(p)).sort());
        expect(st.data.get(AUTO_SYNC_OVERRIDES_KEY)).toEqual({
            [path.resolve(P('keep'))]: { v: 'on', loc: 'b/Fractal/keep-2' },
            [path.resolve(P('moved-new'))]: { v: 'on', loc: 'gdrive:abc' },
            [path.resolve(P('loose'))]: { v: 'on', loc: 'b/Fractal/loose' },
            [path.resolve(P('open-removed'))]: { v: 'on', loc: 'b/Fractal/or' },
        });
        // この窓で初めて（previous が無い）— 一覧に入っていないノートは外したとは読まない（フォルダのあるものは触らない）
        await writeAutoSyncOverride(st, P('gone'), 'off', 'b/Fractal/gone');
        const first = await reconcileAutoSyncOverrides(st, { ...input, open: [], previous: null, complete: true });
        expect(first.removed).toEqual([]);
        expect(readAutoSyncOverride(st, P('gone'))).toBe('off');
        expect(readAutoSyncOverride(st, P('open-removed'))).toBe('on');
        // 片付けたあとは何も変えない
        expect(await reconcileAutoSyncOverrides(st, { ...input, previous: registered, complete: true })).toEqual({ removed: [], moved: [], registered: registered.map((p) => path.resolve(p)) });
    });

    test('SGD-AC-2 provider: 一覧から外したノートの上書きは消え、フォルダを動かして一覧を直したノートの上書きは新しい場所へ移る（extension が一覧の変わるたびに呼ぶ — レビュー 8）', async () => {
        const state = memento();
        await withProvider({}, async ({ provider }) => {
            const a = makeNote('rp-a', 'alpha', { s3BucketPath: 'test-bucket/Fractal/alpha' });
            const b = makeNote('rp-b', 'bravo', { s3BucketPath: 'test-bucket/Fractal/bravo' });
            const tree = fakeFolderTree([a, b]);
            provider.setFolderProvider(tree);
            await (provider as any).setAutoOverride(a, 'on');
            await (provider as any).setAutoOverride(b, 'off');
            expect(Object.keys(state.data.get(AUTO_SYNC_OVERRIDES_KEY) as object)).toEqual([a, b].map((p) => path.resolve(p)));
            // 起動して一覧を読み終えた（extension が 1 回呼ぶ — この窓の登録を覚える）
            await provider.reconcileSyncOverrides();
            // bravo を一覧から外した
            tree.registered.splice(tree.registered.indexOf(b), 1);
            await provider.reconcileSyncOverrides();
            expect(readAutoSyncOverride(state, b)).toBe('inherit');
            expect(readAutoSyncOverride(state, a)).toBe('on');
            // alpha のフォルダを動かし（Finder）、一覧も新しい場所にした
            const moved = path.join(path.dirname(a), 'alpha-moved');
            fs.renameSync(a, moved);
            tree.registered.splice(tree.registered.indexOf(a), 1, moved);
            await provider.reconcileSyncOverrides();
            expect(state.data.get(AUTO_SYNC_OVERRIDES_KEY)).toEqual({ [path.resolve(moved)]: { v: 'on', loc: 'test-bucket/Fractal/alpha' } });
            // 一覧を読めない — 何もしない（外したとは読まない）
            tree.getRegistryStates = () => [{ error: 'broken' } as any];
            tree.registered.length = 0;
            await provider.reconcileSyncOverrides();
            expect(readAutoSyncOverride(state, moved)).toBe('on');
        }, { state });
        const ext = fs.readFileSync(path.resolve(__dirname, '../../src/extension.ts'), 'utf8');
        expect(ext).toContain('notesFolderProvider.onDidChangeTreeData(reconcileOverrides), notesFolderProvider.lists.onDidChangeTreeData(reconcileOverrides)');
        expect(ext).toContain('void notesRegistryReady.catch(() => undefined).then(() => { notesRegistryLoaded = true; reconcileOverrides(); });');
    });

    test('SGD-AC-4 host: 実効の自動同期がオンでも動かないわけを Tools タブへ（同期先が無い / この PC でまだ同期していない）— 最初の同期が終わったら消える（レビュー 8）', async () => {
        const fake = new FakeS3();
        await withProvider({ s3AutoSync: true, s3AutoSyncDelay: 3600 }, async ({ h, provider }) => {
            routeS3(fake);
            const bare = makeNote('bl-a', 'bare');
            const fp: FakePanel = h.queuePanel();
            await provider.openNotesFolder(bare);
            await fp.send({ type: 'notesSyncGetSettings' });
            const s1 = await waitFor(fp, 'notesSyncSettings');
            expect(s1.autoBlocked).toBe('noLocation');
            expect(s1.note.autoEffective).toBe(true);
            const cedar = makeNote('bl-c', 'cedar', { s3BucketPath: 'test-bucket/Fractal/cedar' });
            const fc: FakePanel = h.queuePanel();
            await provider.openNotesFolder(cedar);
            await fc.send({ type: 'notesSyncGetSettings' });
            expect((await waitFor(fc, 'notesSyncSettings')).autoBlocked).toBe('needsFirstSync');
            // 最初の同期（ボタン）のあと — 消える（同期のあとに出し直す）
            const n0 = fc.posted.length;
            await fc.send({ type: 'notesS3Sync', bucketPath: 'test-bucket/Fractal/cedar' });
            expect((await waitDone(fc, n0)).phase).toBe('complete');
            await expect.poll(() => fc.posted.slice(n0).filter((m) => m.type === 'notesSyncSettings').map((m) => m.autoBlocked).pop(), { timeout: 10_000 }).toBe(null);
            // オフなら出さない
            const n1 = fp.posted.length;
            await fp.send({ type: 'notesSyncSetAutoOverride', value: 'off' });
            expect((await waitFor(fp, 'notesSyncSettings', n1)).autoBlocked).toBe(null);
        });
    });

    test('SGD-AC-3 起動したときの同期はウィンドウをまたいで 1 回（globalState の印 — レビュー 9）: ほかのウィンドウが数分の間に始めた・続けた・終えたら走らせない。終えずに落ちたら印は時間で切れる。同じときに開いたら後から書いたほうだけ', async () => {
        const st = memento();
        const t0 = Date.UTC(2026, 11, 14, 9, 0, 0);
        expect(await claimStartupSync(st, 'A', t0)).toBe(true);
        expect(await claimStartupSync(st, 'B', t0 + 60_000)).toBe(false);                    // A が 1 分前に始めた
        expect(await renewStartupSync(st, 'A', t0 + 120_000)).toBe(true);                    // A は続けている（終えた）
        expect(await claimStartupSync(st, 'B', t0 + 120_000 + STARTUP_SYNC_LEASE_MS - 1)).toBe(false);
        // A が落ちた — 印が切れたら次のウィンドウが走らせ、A は（戻っても）続けない
        expect(await claimStartupSync(st, 'C', t0 + 120_000 + STARTUP_SYNC_LEASE_MS)).toBe(true);
        expect(await renewStartupSync(st, 'A', t0 + 120_000 + STARTUP_SYNC_LEASE_MS + 1)).toBe(false);
        // 同じときに開いた 2 つのウィンドウ（どちらも書く前に読んだ）— 走らせる前に確かめ、後から書いたほうだけが走る
        const data = new Map<string, unknown>();
        const lagged = {
            get: (k: string) => (data.has(k) ? JSON.parse(JSON.stringify(data.get(k))) : undefined),
            update: async (k: string, v: unknown) => { await new Promise((r) => setImmediate(r)); data.set(k, JSON.parse(JSON.stringify(v))); },
        };
        expect(await Promise.all([claimStartupSync(lagged, 'A', t0), claimStartupSync(lagged, 'B', t0)])).toEqual([true, true]);
        expect([await renewStartupSync(lagged, 'A', t0 + 3000), await renewStartupSync(lagged, 'B', t0 + 3000)]).toEqual([false, true]);
        // extension: 起動してすぐに印を取り、走らせる前とノートごとに確かめる
        const ext = fs.readFileSync(path.resolve(__dirname, '../../src/extension.ts'), 'utf8');
        expect(ext).toContain('const startupClaimed = claimStartupSync(context.globalState, startupWindowId, Date.now())');
        expect(ext).toContain('if (!(await startupClaimed) || !(await keepStartupLease())) { return; }');
    });

    test('SGD-AC-3 provider: 起動したときの同期はノートごとに続けてよいかを確かめる（ほかのウィンドウが引き継いだら残りはしない — レビュー 9）', async () => {
        const fake = new FakeS3();
        await withProvider({ s3AutoSync: true, s3AutoSyncDelay: 3600 }, async ({ provider }) => {
            routeS3(fake);
            const one = await syncedS3Note(fake, 'kg-1', 'one');
            const two = await syncedS3Note(fake, 'kg-2', 'two');
            let asked = 0;
            const done = await provider.syncNotesOnStartup([one, two], { keepGoing: async () => ++asked === 1 });
            expect(done.map((d: Msg) => path.basename(d.note))).toEqual(['one']);
            expect(asked).toBe(2);
        });
    });

    test('SGD-AC-3 デスクトップ版（レビュー 3）: 作業中のウィンドウがノートを出していなくても、進み具合と Cancel を左の一覧のページに出す（ElectronUi.startProgress）。ノートを出していればその toast・どちらも無ければ log だけ', () => {
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        const Module = require('module');
        const orig = Module._load;
        Module._load = function (request: string, ...rest: unknown[]) { return request === 'electron' ? { dialog: {} } : orig.call(this, request, ...rest); };
        try {
            const uiPath = require.resolve('../../electron/src/main/ui');
            delete require.cache[uiPath];
            // eslint-disable-next-line @typescript-eslint/no-var-requires
            const { ElectronUi } = require(uiPath);
            const cards: Msg[] = [];
            const closed: number[] = [];
            let cancelOf: (() => void) | null = null;
            const sidebar = {
                showProgress: (card: Msg, onCancel?: () => void) => { cards.push(card); if (onCancel) cancelOf = onCancel; },
                closeProgress: (id: number) => { closed.push(id); },
            };
            const logs: string[] = [];
            const log = { info: (m: string) => logs.push(m), warn: () => undefined, error: () => undefined, debug: () => undefined };
            const make = (panel: unknown, side: unknown) => new ElectronUi({ panels: { current: () => panel }, prompts: {}, log, currentWindow: () => undefined, currentSidebar: () => side });
            let cancelled = 0;
            const handle = make(undefined, sidebar).startProgress({ title: 'Sync All Notes', location: 15, cancellable: true }, () => { cancelled++; });
            expect(cards).toEqual([{ id: expect.any(Number), message: 'Sync All Notes', cancel: 'Cancel' }]);
            handle.report({ message: '1/2: alpha' });
            expect(cards[1]).toEqual({ id: cards[0].id, message: 'Sync All Notes — 1/2: alpha', cancel: 'Cancel' });
            cancelOf!();
            expect(cancelled).toBe(1);
            handle.done();
            expect(closed).toEqual([cards[0].id]);
            cancelOf!();
            expect(cancelled).toBe(1);   // 終わったあとの Cancel は何もしない
            // 取り消せない進み具合には Cancel を出さない
            make(undefined, sidebar).startProgress({ title: 'Working', location: 15, cancellable: false }, () => undefined);
            expect(cards[2]).toEqual({ id: expect.any(Number), message: 'Working', cancel: undefined });
            // ノートを出している — その toast（左の一覧には出さない）
            const toasts: Msg[] = [];
            const panel = { isShown: true, showToast: (x: Msg) => { toasts.push(x); return { id: 9, result: new Promise(() => undefined) }; }, updateToast: () => undefined, closeToast: () => undefined };
            make(panel, sidebar).startProgress({ title: 'Sync All Notes', location: 15, cancellable: true }, () => undefined);
            expect(toasts).toEqual([{ severity: 'info', message: 'Sync All Notes', items: ['Cancel'], timeoutMs: 0, progress: true }]);
            expect(cards.length).toBe(3);
            // 画面に何も無い — log だけ
            make(undefined, undefined).startProgress({ title: 'Quiet', location: 15, cancellable: true }, () => undefined);
            expect(logs).toContain('[progress] Quiet');
        } finally {
            Module._load = orig;
        }
        // desktop-shell は作業中のウィンドウの左の一覧を渡す
        const shell = fs.readFileSync(path.resolve(__dirname, '../../electron/src/main/desktop-shell.ts'), 'utf8');
        expect(shell).toContain('currentSidebar: () => {');
        expect(shell).toContain('return w && w.alive && w.isOnScreen() && !w.sidebar.isDestroyed ? w.sidebar : undefined;');
    });

    test('SGD-AC-3 デスクトップ版（レビュー 3）: 左の一覧のページは進み具合のカード（文・Cancel）を出し、更新し、Cancel でその id だけを返し、終わったら外す。一覧を描き直してもカードは残る', async () => {
        const src = fs.readFileSync(path.resolve(__dirname, '../../electron/src/renderer/sidebar-page.ts'), 'utf8');
        const js = ts.transpileModule(src, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None } }).outputText;
        const dom = new JSDOM('<!DOCTYPE html><html><body><div id="app" class="app"></div></body></html>', { runScripts: 'outside-only' });
        const model = { rev: 1, containerTitle: 'Fractal Note', sections: [], icons: {}, collapsed: false, width: 260, showEmpty: true, opening: false, theme: 'light', platform: 'darwin' };
        const calls: unknown[][] = [];
        let pushModel: (m: unknown) => void = () => undefined;
        let pushProgress: (c: unknown) => void = () => undefined;
        (dom.window as any).fractalSidebar = {
            getModel: async () => model,
            onModel: (cb: (m: unknown) => void) => { pushModel = cb; },
            runItem: () => undefined, runAction: () => undefined, showItemMenu: () => undefined, showTitleMenu: () => undefined, closeNote: () => undefined,
            setCollapsed: () => undefined, setWidth: () => undefined, setSectionExpanded: () => undefined,
            onProgress: (cb: (c: unknown) => void) => { pushProgress = cb; },
            cancelProgress: (id: number) => { calls.push(['cancel', id]); },
        };
        dom.window.eval(js);
        await new Promise((r) => setTimeout(r, 20));
        const doc = dom.window.document;
        const card = (id: number) => doc.querySelector(`.progress-card[data-id="${id}"]`) as HTMLElement | null;
        pushProgress({ id: 4, message: 'Sync All Notes', cancel: 'Cancel' });
        expect(card(4)!.querySelector('.progress-text')!.textContent).toBe('Sync All Notes');
        expect(card(4)!.querySelector('.spinner')).toBeTruthy();
        pushProgress({ id: 4, message: 'Sync All Notes — 1/2: <b>alpha</b>', cancel: 'Cancel' });
        expect(doc.querySelectorAll('.progress-card').length).toBe(1);
        expect(card(4)!.querySelector('.progress-text')!.textContent).toBe('Sync All Notes — 1/2: <b>alpha</b>');   // 文字として出す
        expect(card(4)!.querySelector('b')).toBeNull();
        pushModel({ ...model, rev: 2 });
        expect(card(4)).toBeTruthy();   // 一覧を描き直してもカードは残る
        const cancel = card(4)!.querySelector('button') as HTMLButtonElement;
        expect(cancel.textContent).toBe('Cancel');
        cancel.click();
        expect(calls).toEqual([['cancel', 4]]);
        expect(cancel.disabled).toBe(true);
        pushProgress({ id: 4, done: true });
        expect(card(4)).toBeNull();
        // 取り消せない進み具合 — Cancel は無い
        pushProgress({ id: 5, message: 'Working' });
        expect(card(5)!.querySelector('button')).toBeNull();
        // カードの見た目は左の一覧のページの CSS（tokens.css の --fr-* だけ — electron-sidebar.spec が確かめる）
        expect(SIDEBAR_PAGE_CSS).toContain('.progress-card {');
        expect(SIDEBAR_PAGE_CSS).toContain('.progress-stack {');
    });
});

// ────────────────────────────────────────────────
// 2026-12-14 の改め: 全体 = Fractal（.fractal の sync の欄）・「Fractal の設定」の画面
// ────────────────────────────────────────────────

/** .fractal を書く（notes と、あれば sync・ほかの欄） */
function writeFractal(dir: string, name: string, notes: string[], extra: Record<string, unknown> = {}): string {
    const file = path.join(dir, `${name}.fractal`);
    put(file, JSON.stringify({ version: 1, notes, ...extra }, null, 2) + '\n');
    return file;
}

/** 本物の NotesFolderProvider（偽の vscode — provider と同じ host）。registries = Fractal List の順、active = Notes に出している一覧 */
function folderProviderOf(h: any, state: Memento, registries: string[], active: string, def?: string): any {
    const { NotesFolderProvider } = h.load('../../src/notesFolderProvider');
    void state.update('notesRegistries', registries);
    void state.update('activeNotesRegistry', active);
    void state.update('notesDefaultFractalCreated', true);
    h.context.globalState = state;
    return new NotesFolderProvider(h.context, def || path.join(mkTmp('fr-def'), 'default.fractal'));
}

/**
 * extension.ts と同じ配線（ノート → その Fractal の sync。fractal = その Fractal の設定で — そのノートが入っていれば）。2026-12-15 の改め: ノートでなく
 * Fractal から（S3 にあるノートを開く — registry・無ければ今 Notes に出している Fractal）も
 */
function wireFractalResolver(h: any, provider: any, folders: any): void {
    provider.setFolderProvider(folders);
    const syncOf = (file: string | undefined) => fractalGlobalSync(file ? { file, name: registryDisplayName(file), sync: folders.getRegistrySync(file) } : null,
        (k: string) => h.vscode.workspace.getConfiguration('fractal').get(k));
    provider.setGlobalSyncResolver((note: string, fractal?: string) => {
        const inFractal = !!fractal && folders.getNotesOf(fractal).some((p: string) => path.resolve(p) === path.resolve(note));
        return syncOf(inFractal ? fractal : folders.fractalOfNote(note));
    });
    provider.setFractalSyncResolver((registry?: string) => syncOf(registry && folders.getRegistries().includes(registry) ? registry : folders.getActiveRegistry()));
}

/** Fractal の設定の画面の文（英語 — 試験の locale） */
function fractalTexts(name: string, tr: (k: any) => string = t): FractalSettingsTexts {
    const k = (x: string) => tr(x);
    return {
        title: k('fractalSettingsTitle').split('{name}').join(name), close: k('fractalSettingsClose'), syncSection: k('fractalSettingsSync'), enabled: k('fractalSettingsEnabled'), on: k('fractalSettingsOn'),
        off: k('fractalSettingsOff'), target: k('fractalSettingsTarget'), offNote: k('fractalSettingsOffNote'), s3Location: k('fractalSettingsS3Location'),
        s3Placeholder: k('fractalSettingsS3Placeholder'), s3Save: k('fractalSettingsS3Save'), s3Where: k('fractalSettingsS3Where'), s3Empty: k('fractalSettingsS3Empty'),
        s3Invalid: k('fractalSettingsS3Invalid'), driveWhere: k('fractalSettingsDriveWhere'), driveSignedIn: k('fractalSettingsDriveSignedIn'),
        driveSignedOut: k('fractalSettingsDriveSignedOut'), driveSigningIn: k('fractalSettingsDriveSigningIn'), driveNotAvailable: k('fractalSettingsDriveNotAvailable'),
        driveSettings: k('fractalSettingsDriveSettings'), signIn: k('fractalSettingsSignIn'), signOut: k('fractalSettingsSignOut'), auto: k('fractalSettingsAuto'),
        delay: k('fractalSettingsDelay'), delayChange: k('fractalSettingsDelayChange'), hint: k('fractalSettingsHint'), notesSection: k('fractalSettingsNotes'),
        notesCount: k('fractalSettingsNotesCount'), syncAll: k('fractalSettingsSyncAll'), syncAllRunning: k('fractalSettingsSyncAllRunning'),
        openRemote: k('fractalSettingsOpenRemote'), unreadable: k('fractalSettingsUnreadable'),
    };
}

test.describe('SGD 2026-12-14 の改め: 全体 = Fractal', () => {
    test('SGD-AC-1 ノートの全体の設定はそのノートの Fractal の sync（今 Notes に出している Fractal に入っていればそれ・無ければ Fractal List の上から最初に入っている Fractal）。sync の欄が無い・どの Fractal にも入っていなければ全体を使わない。秒数は共通', async () => {
        const state = memento();
        await withProvider({ s3AutoSyncDelay: 45 }, async ({ h }) => {
            const dir = mkTmp('fr-res');
            const n = (x: string) => path.join(dir, 'notes', x);
            const work = writeFractal(dir, 'work', [n('one'), n('both')], { sync: { enabled: true, target: 'gdrive', autoSync: true } });
            const home = writeFractal(dir, 'home', [n('both'), n('three')], { sync: { enabled: true, target: 's3', autoSync: false } });
            const bare = writeFractal(dir, 'bare', [n('four')]);
            const folders = folderProviderOf(h, state, [work, home, bare], home);
            const g = (note: string) => {
                const file = folders.fractalOfNote(note);
                return fractalGlobalSync(file ? { file, name: registryDisplayName(file), sync: folders.getRegistrySync(file) } : null, (k: string) => h.vscode.workspace.getConfiguration('fractal').get(k));
            };
            expect(folders.fractalOfNote(n('one'))).toBe(work);       // Notes に出している home に無い — 上から最初の work
            expect(folders.fractalOfNote(n('both'))).toBe(home);      // Notes に出している home に入っている
            expect(folders.fractalOfNote(n('four'))).toBe(bare);
            expect(folders.fractalOfNote(n('none'))).toBeUndefined();
            expect(g(n('one'))).toEqual({ enabled: true, target: 'gdrive', autoSync: true, delaySeconds: 45, fractal: { file: work, name: 'work' } });
            expect(g(n('both'))).toEqual({ enabled: true, target: 's3', autoSync: false, delaySeconds: 45, fractal: { file: home, name: 'home' } });
            expect(g(n('four'))).toMatchObject({ enabled: false, autoSync: false, fractal: { file: bare, name: 'bare' } });
            expect(g(n('none'))).toEqual({ enabled: false, target: null, autoSync: false, delaySeconds: 45 });
            expect(effectiveAutoSync('inherit', g(n('one')))).toEqual({ on: true, source: 'global' });
            expect(effectiveAutoSync('inherit', g(n('both')))).toEqual({ on: false, source: 'global' });
            expect(effectiveAutoSync('inherit', g(n('four')))).toEqual({ on: false, source: 'off' });
            // Notes に出す Fractal を work に変えた — both は work の設定
            await folders.activateRegistry(work);
            expect(folders.fractalOfNote(n('both'))).toBe(work);
            expect(g(n('both'))).toMatchObject({ target: 'gdrive', autoSync: true, fractal: { name: 'work' } });
        }, { state });
    });

    test('SGD-AC-1 provider: Tools タブにどの Fractal の設定かを出し（global.fractal）、その Fractal の同期を変えると開いているノートの実効の値も変わる', async () => {
        const state = memento();
        await withProvider({}, async ({ h, provider }) => {
            const dir = mkTmp('fr-tools');
            const shop = makeNote('fr-tools-n', 'shop', { s3BucketPath: 'test-bucket/Fractal/shop' });
            const work = writeFractal(dir, 'work', [shop]);
            const folders = folderProviderOf(h, state, [work], work);
            wireFractalResolver(h, provider, folders);
            const fp: FakePanel = h.queuePanel();
            await provider.openNotesFolder(shop);
            await fp.send({ type: 'notesSyncGetSettings' });
            const s1 = await waitFor(fp, 'notesSyncSettings');
            expect(s1.global).toMatchObject({ enabled: false, fractal: 'work' });
            expect(s1.note).toMatchObject({ autoEffective: false, autoSource: 'off' });
            // Fractal の設定で同期・自動同期をオン（.fractal の sync の欄）→ 開いているノートの Tools タブを出し直す
            const n0 = fp.posted.length;
            expect(await folders.setRegistrySync(work, { enabled: true, target: 's3', autoSync: true })).toBe(true);
            provider.onGlobalSyncChanged();
            const s2 = await waitFor(fp, 'notesSyncSettings', n0);
            expect(s2.global).toMatchObject({ enabled: true, target: 's3', autoSync: true, fractal: 'work' });
            expect(s2.note).toMatchObject({ autoEffective: true, autoSource: 'global' });
            expect(registrySyncOf(readJson(work))).toEqual({ enabled: true, target: 's3', autoSync: true });
            // outline.note には出ない（.fractal は PC の中のファイル）
            expect(fs.readFileSync(path.join(shop, 'outline.note'), 'utf8')).not.toMatch(/autoSync|"sync"/);
        }, { state });
    });

    test('SGD-AC-2 .fractal の sync の欄は notes-registry の正典で読み書きする — 書く直前に読み直し、notes・知らない欄はそのまま（ほかのウィンドウの変更を潰さない）', async () => {
        const dir = mkTmp('fr-canon');
        const file = writeFractal(dir, 'work', ['/n/a'], { name: 'Work', title: 'rc.8 title' });
        expect(registrySyncOf(readJson(file))).toBeNull();
        // ほかのウィンドウが notes を足した直後に書く
        updateRegistryNotes(file, (notes) => [...notes, '/n/b']);
        const doc = updateRegistrySync(file, (cur) => ({ ...(cur || { enabled: false, target: 's3', autoSync: false }), enabled: true }));
        expect(readJson(file)).toEqual({ version: 1, notes: [path.resolve('/n/a'), path.resolve('/n/b')], name: 'Work', title: 'rc.8 title', sync: { enabled: true, target: 's3', autoSync: false } });
        expect(doc.notes).toEqual([path.resolve('/n/a'), path.resolve('/n/b')]);
        // 形の違う値は使える形に（読めない値は無効・S3）
        put(file, JSON.stringify({ version: 1, notes: [], sync: { enabled: 'yes', target: 'ftp', autoSync: 1 } }));
        expect(registrySyncOf(readJson(file))).toEqual({ enabled: false, target: 's3', autoSync: false });
        put(file, JSON.stringify({ version: 1, notes: [], sync: 'on' }));
        expect(registrySyncOf(readJson(file))).toBeNull();
        // 読めない .fractal には書かない
        put(file, '{ broken');
        expect(() => updateRegistrySync(file, () => ({ enabled: true, target: 's3', autoSync: true }))).toThrow();
        expect(fs.readFileSync(file, 'utf8')).toBe('{ broken');
    });

    test('SGD-AC-2 古い fractal.s3AutoSync = true の PC でも .fractal に何も書かない（移さない — 2026-12-15 のユーザーの決定）。Fractal の同期の設定の既定は無効・自動同期オフ（同期したことのあるノートも、開いて自動同期しない — Fractal の設定・ノートでオンにするまで）', async () => {
        const fake = new FakeS3();
        const state = memento();
        await withProvider({ s3AutoSync: true, s3AutoSyncDelay: 3600 }, async ({ h, provider }) => {
            routeS3(fake);
            const dir = mkTmp('no-mig');
            const shop = makeNote('no-mig-n', 'shop', { s3BucketPath: 'test-bucket/Fractal/shop' });
            await s3Sync(s3Config('test-bucket/Fractal/shop', shop), () => undefined, { s3: fake.client, baseRoot: defaultSyncBaseRoot(), now: NOW });
            const old = writeFractal(dir, 'old', [shop], { owner: 'keep-me' });   // sync の欄が無い（前の版の）.fractal
            const before = fs.readFileSync(old, 'utf8');
            const folders = folderProviderOf(h, state, [old], old);
            (folders as any).reload(old, false);   // 見張りがもう一度読んだ
            wireFractalResolver(h, provider, folders);
            expect(fs.readFileSync(old, 'utf8')).toBe(before);
            expect(folders.getRegistrySync(old)).toBeNull();
            expect(state.keys().filter((k) => /igrat/i.test(k))).toEqual([]);   // 移した印も持たない
            // 既定 = 無効・自動同期オフ（古い設定はオンのまま）: 開いても同期しない
            const lists0 = fake.callsOf('ListObjectsV2Command').length;
            const fp: FakePanel = h.queuePanel();
            await provider.openNotesFolder(shop);
            await fp.send({ type: 'notesSyncGetSettings' });
            const st = await waitFor(fp, 'notesSyncSettings');
            expect(st.global).toMatchObject({ enabled: false, autoSync: false, fractal: 'old' });
            expect(st.note).toMatchObject({ autoOverride: 'inherit', autoEffective: false, autoSource: 'off' });
            await new Promise((r) => setTimeout(r, 300));
            expect(fake.callsOf('ListObjectsV2Command').length).toBe(lists0);
            expect(autoStates(fp).every((x) => x === 'off')).toBe(true);
            // 新しく作った .fractal も sync の欄を持たない
            h.answers.openDialog = () => dir;
            h.answers.inputBox = () => 'fresh';
            expect(await folders.createRegistry()).toBe(true);
            expect(readJson(path.join(dir, 'fresh.fractal')).sync).toBeUndefined();
            expect(fs.readFileSync(old, 'utf8')).toBe(before);
            expect(h.messages.filter((m: any) => m.level !== 'info')).toEqual([]);
        }, { state });
    });

    test('SGD-AC-3 すべて同期と起動したときの同期: 起動したときは Fractal List のすべての Fractal のノートのうち、そのノートの Fractal の実効の自動同期がオンのものだけ（ノートごとに 1 回 — 2 つの Fractal に入っているノートは Notes に出している Fractal の設定）', async () => {
        const fake = new FakeS3();
        const state = memento();
        await withProvider({ s3AutoSyncDelay: 3600 }, async ({ h, provider }) => {
            routeS3(fake);
            const dir = mkTmp('fr-start');
            const a = await syncedS3Note(fake, 'fr-a', 'alpha');
            const b = await syncedS3Note(fake, 'fr-b', 'bravo');
            const c = await syncedS3Note(fake, 'fr-c', 'cedar');
            // work（Notes に出している）: 自動同期オフ — alpha・bravo / home: 自動同期オン — bravo・cedar
            const work = writeFractal(dir, 'work', [a, b], { sync: { enabled: true, target: 's3', autoSync: false } });
            const home = writeFractal(dir, 'home', [b, c], { sync: { enabled: true, target: 's3', autoSync: true } });
            const folders = folderProviderOf(h, state, [work, home], work);
            wireFractalResolver(h, provider, folders);
            for (const n of [a, b, c]) fake.putText(`Fractal/${path.basename(n)}/news.md`, `# news for ${path.basename(n)}\n`);
            const done = await provider.syncNotesOnStartup(folders.getAllFolders());
            expect(done.map((d: Msg) => path.basename(d.note))).toEqual(['cedar']);
            expect(fs.existsSync(path.join(c, 'news.md'))).toBe(true);
            expect(fs.existsSync(path.join(b, 'news.md'))).toBe(false);   // work（Notes に出している）の設定 — オフ
            // すべて同期はその Fractal のノート（Fractal の設定の画面は home のノート）
            const results = await provider.syncAllNotes(folders.getNotesOf(home));
            expect(results.map((r: Msg) => r.name)).toEqual(['bravo', 'cedar']);
        }, { state });
    });

    test('SGD-AC-3 S3 / Google Drive にあるノートを開く（Fractal の設定の画面から）: 受け取ったノートはその Fractal に足す（Notes に出している Fractal ではない）', async () => {
        const fake = new FakeS3();
        const a = makeNote('fr-or-a', 'shop');
        await s3Sync(s3Config('test-bucket/Fractal/shop', a), () => undefined, { s3: fake.client, baseRoot: mkTmp('base-fr-or'), now: NOW });
        const state = memento();
        await withProvider({}, async ({ h, provider }) => {
            routeS3(fake);
            const dir = mkTmp('fr-or');
            const work = writeFractal(dir, 'work', []);
            // その Fractal の S3 の置き場所（2026-12-15 の改め — 前は共通の設定 fractal.s3Bucket）
            const home = writeFractal(dir, 'home', [], { sync: { enabled: false, target: 's3', autoSync: false, s3Location: 'test-bucket' } });
            const folders = folderProviderOf(h, state, [work, home], work);
            wireFractalResolver(h, provider, folders);
            const parent = mkTmp('fr-or-parent');
            h.answers.quickPick = (items: Msg[]) => items.find((i) => i.label === 'shop');
            h.answers.openDialog = () => parent;
            h.answers.inputBox = (o: Msg) => o.value;
            h.queuePanel();
            await provider.openNoteFromRemote({ kind: 's3', registry: home });
            const note = path.join(parent, 'shop');
            expect(fs.readFileSync(path.join(note, 'memo.md'), 'utf8')).toBe('# shop\n');
            expect(readJson(home).notes).toEqual([note]);
            expect(readJson(work).notes).toEqual([]);
        }, { state });
    });

    test('SGD-AC-5 「Fractal の設定」の画面の host（VS Code・デスクトップ版で同じ）: 開くとその Fractal の状態を出し、変えると .fractal の sync の欄に書いてノートの同期を出し直す。すべて同期はその Fractal のノート・開くはその Fractal へ・設定は決めたキーだけ開く。Fractal List から外したら閉じる', async () => {
        const state = memento();
        await withProvider({ s3AutoSyncDelay: 40 }, async ({ h, provider }) => {
            const dir = mkTmp('fr-panel');
            const one = makeNote('fr-p1', 'one');
            const two = makeNote('fr-p2', 'two');
            const work = writeFractal(dir, 'work', [one, two]);
            const home = writeFractal(dir, 'home', [two]);
            const folders = folderProviderOf(h, state, [work, home], home);
            wireFractalResolver(h, provider, folders);
            const { FractalSettingsPanels, FRACTAL_SETTINGS_VIEW_TYPE } = h.load('../../src/fractalSettingsPanel');
            const calls: unknown[][] = [];
            const notes = {
                syncAllNotes: async (targets: string[]) => { calls.push(['syncAll', targets]); return []; },
                openNoteFromRemote: async (o: Msg) => { calls.push(['openRemote', o]); },
                isSyncAllRunning: () => false,
                onGlobalSyncChanged: () => { calls.push(['changed']); },
            };
            const drive = { status: async () => ({ available: true, clientSource: 'fractal', signedIn: true, account: { email: 'person@example.com' }, signingIn: false }), signIn: async () => undefined, signOut: async () => undefined, onDidChange: () => ({ dispose: () => undefined }) };
            const panels = new FractalSettingsPanels(h.context, { folders, notes, googleDrive: () => drive });
            const made: Msg[] = [];
            const create = h.vscode.window.createWebviewPanel;
            h.vscode.window.createWebviewPanel = (...a: any[]) => { made.push({ viewType: a[0], title: a[1], options: a[3] }); return create(...a); };
            const fp: FakePanel = h.queuePanel();
            panels.open(work);
            expect(made).toEqual([{ viewType: FRACTAL_SETTINGS_VIEW_TYPE, title: 'Fractal Settings — work', options: { enableScripts: true, retainContextWhenHidden: false, localResourceRoots: [] } }]);
            expect(fp.panel.webview.html).toContain("script-src 'nonce-");
            expect(fp.panel.webview.html).not.toMatch(/https?:\/\//);
            // もう開いていれば前に出す（2 つ目を作らない）
            panels.open(work);
            expect(made.length).toBe(1);
            await fp.send({ type: 'fractalSettingsReady' });
            expect(lastOf(fp, 'fractalSettingsState')).toEqual({
                type: 'fractalSettingsState', name: 'work', file: work, error: '', sync: { enabled: false, target: 's3', autoSync: false }, delaySeconds: 40,
                s3Root: '', s3: { location: '', valid: true },   // S3 の置き場所はその Fractal の設定だけ（2026-12-15 の改め — まだ無い）
                gdrive: { available: true, signedIn: true, signingIn: false, account: 'person@example.com' }, notes: 2, syncAllRunning: false,
            });
            // 変える — .fractal の sync の欄（知らない値は無視）
            await fp.send({ type: 'fractalSettingsSet', patch: { enabled: true, target: 'gdrive', autoSync: true, evil: 1 } });
            expect(readJson(work).sync).toEqual({ enabled: true, target: 'gdrive', autoSync: true });
            expect(readJson(work).notes).toEqual([one, two]);
            expect(calls).toEqual([['changed']]);
            expect(lastOf(fp, 'fractalSettingsState')!.sync).toEqual({ enabled: true, target: 'gdrive', autoSync: true });
            await fp.send({ type: 'fractalSettingsSet', patch: { target: 'ftp' } });
            expect(readJson(work).sync.target).toBe('gdrive');
            // すべて同期はその Fractal のノート・開くはその Fractal へ
            await fp.send({ type: 'fractalSettingsSyncAll' });
            await fp.send({ type: 'fractalSettingsOpenRemote' });
            expect(calls.slice(1)).toEqual([['syncAll', [one, two]], ['openRemote', { registry: work }]]);
            // 設定は決めたキーだけ開く
            await fp.send({ type: 'fractalSettingsOpenSetting', key: 's3AutoSyncDelay' });
            await fp.send({ type: 'fractalSettingsOpenSetting', key: 'awsSecretAccessKey' });
            await fp.send({ type: 'fractalSettingsOpenSetting', key: 's3Bucket' });   // 前の共通の設定（2026-12-15 の改め — 無い）
            expect(h.commands.filter((c: unknown[]) => c[0] === 'workbench.action.openSettings')).toEqual([['workbench.action.openSettings', 'fractal.s3AutoSyncDelay']]);
            // 引数なし — 今 Notes に出している Fractal（home）
            const fh: FakePanel = h.queuePanel();
            panels.open();
            expect(made[1]).toMatchObject({ title: 'Fractal Settings — home' });
            // Fractal List から外した — その画面を閉じる
            let disposed = false;
            fp.panel.onDidDispose(() => { disposed = true; });
            await folders.removeRegistry({ file: work });
            await expect.poll(() => disposed).toBe(true);
            expect(panels.openFiles()).toEqual([home]);
            fh.dispose();
            panels.dispose();
        }, { state });
    });

    test('SGD-AC-5 「Fractal の設定」の画面の「閉じる」: 見出しの横のボタン（画面の言語）で host が画面を閉じる（VS Code はタブ・デスクトップ版は窓の中の画面 — 開く前の画面に戻る）。次に開くと新しい画面', async ({ page }) => {
        // 画面: 押すと host に閉じるを頼む
        const fakeApi = `<script nonce="n0nce">window.__posted = []; window.acquireVsCodeApi = function () { return { postMessage: function (m) { window.__posted.push(m); }, getState: function () { return null; }, setState: function () {} }; };</script>`;
        const ja = require('../../src/i18n/locales/ja').messages;
        const html = buildFractalSettingsHtml({ nonce: 'n0nce', lang: 'ja', theme: 'light', designCss: '', texts: fractalTexts('work', (k: string) => ja[k]) });
        await page.setContent(html.replace('<script type="application/json"', `${fakeApi}<script type="application/json"`));
        await expect(page.locator('#fsClose')).toHaveText('閉じる');
        await page.locator('#fsClose').click();
        expect((await page.evaluate(() => (window as any).__posted.splice(0))).filter((m: Msg) => m.type === 'fractalSettingsClose')).toEqual([{ type: 'fractalSettingsClose' }]);
        // host: その画面を閉じる
        const state = memento();
        await withProvider({}, async ({ h, provider }) => {
            const dir = mkTmp('fr-close');
            const work = writeFractal(dir, 'work', [makeNote('fr-c1', 'one')]);
            const folders = folderProviderOf(h, state, [work], work);
            wireFractalResolver(h, provider, folders);
            const { FractalSettingsPanels } = h.load('../../src/fractalSettingsPanel');
            const notes = { syncAllNotes: async () => [], openNoteFromRemote: async () => undefined, isSyncAllRunning: () => false, onGlobalSyncChanged: () => undefined };
            const drive = { status: async () => ({ available: false, clientSource: 'none', signedIn: false, signingIn: false }), signIn: async () => undefined, signOut: async () => undefined, onDidChange: () => ({ dispose: () => undefined }) };
            const panels = new FractalSettingsPanels(h.context, { folders, notes, googleDrive: () => drive });
            const fp: FakePanel = h.queuePanel();
            panels.open(work);
            let disposed = false;
            fp.panel.onDidDispose(() => { disposed = true; });
            expect(panels.openFiles()).toEqual([work]);
            await fp.send({ type: 'fractalSettingsClose' });
            await expect.poll(() => disposed).toBe(true);
            expect(panels.openFiles()).toEqual([]);
            // 次に開くと新しい画面
            const fp2: FakePanel = h.queuePanel();
            panels.open(work);
            expect(panels.openFiles()).toEqual([work]);
            expect(fp2.panel.webview.html).toContain('id="fsClose"');
            fp2.dispose();
            panels.dispose();
        }, { state });
    });

    test('SGD-AC-5 「Fractal の設定」の画面（本物のブラウザ）: 有効・同期先（S3 / Google Drive — S3 の場所・ログイン）・自動同期・秒数・すべて同期・開くを出し、押すと host に頼む。読めない .fractal は変えられない。文字は textContent', async ({ page }) => {
        // webview の acquireVsCodeApi の代わり（画面の script の前に、同じ nonce で — CSP はそのまま）
        const fakeApi = `<script nonce="n0nce">window.__posted = []; window.acquireVsCodeApi = function () { return { postMessage: function (m) { window.__posted.push(m); }, getState: function () { return null; }, setState: function () {} }; };</script>`;
        const html = buildFractalSettingsHtml({ nonce: 'n0nce', lang: 'en', theme: 'light', designCss: '', texts: fractalTexts('work') });
        await page.setContent(html.replace('<script type="application/json"', `${fakeApi}<script type="application/json"`));
        const posted = () => page.evaluate(() => (window as any).__posted.splice(0));
        const state = (o: Msg = {}) => page.evaluate((m) => window.postMessage(m, '*'), {
            type: 'fractalSettingsState', name: 'work', file: '/home/u/.fractal/work.fractal', error: '', sync: { enabled: false, target: 's3', autoSync: false },
            delaySeconds: 30, s3Root: 's3://my-bucket/Fractal/', s3: { location: 'my-bucket', valid: true },
            gdrive: { available: true, signedIn: false, signingIn: false, account: '' }, notes: 2, syncAllRunning: false, ...o,
        });
        expect(await posted()).toEqual([{ type: 'fractalSettingsReady' }]);
        await state();
        await expect(page.locator('#fsName')).toHaveText('work');
        await expect(page.locator('#fsFile')).toHaveText('/home/u/.fractal/work.fractal');
        const radio = (group: string, value: string) => page.locator(`#${group} .sync-target-btn[data-value="${value}"]`);
        await expect(radio('fsEnabled', 'off')).toHaveAttribute('aria-checked', 'true');
        // 無効でも同期先・自動同期の欄は出す — 押せない形で（2026-12-15 の改め。前は出さなかった）
        await expect(page.locator('#fsTargetRow')).toBeVisible();
        await expect(page.locator('#fsAutoRow')).toBeVisible();
        await expect(radio('fsTarget', 's3')).toBeDisabled();
        await expect(page.locator('#fsCount')).toHaveText('(2)');
        await radio('fsEnabled', 'on').click();
        expect(await posted()).toEqual([{ type: 'fractalSettingsSet', patch: { enabled: true } }]);
        await state({ sync: { enabled: true, target: 's3', autoSync: false } });
        await expect(page.locator('#fsTargetRow')).toBeVisible();
        await expect(page.locator('#fsS3Where')).toHaveText('Notes are placed in s3://my-bucket/Fractal/<note folder name>/');
        await expect(page.locator('#fsDrivePane')).toBeHidden();
        await expect(page.locator('#fsDelay')).toHaveText('Auto sync runs 30 s after the last change (the same for every Fractal).');
        await expect(page.locator('#fsBucket')).toHaveCount(0);   // 前の共通の設定 fractal.s3Bucket を開くボタン・リンクは無い（2026-12-15 の改め）
        await page.click('#fsDelayChange');
        await radio('fsAuto', 'on').click();
        await radio('fsTarget', 'gdrive').click();
        expect(await posted()).toEqual([
            { type: 'fractalSettingsOpenSetting', key: 's3AutoSyncDelay' },
            { type: 'fractalSettingsSet', patch: { autoSync: true } }, { type: 'fractalSettingsSet', patch: { target: 'gdrive' } },
        ]);
        // その Fractal に S3 の置き場所が無い — 入れてもらう（注意の色）
        await state({ sync: { enabled: true, target: 's3', autoSync: true }, s3Root: '', s3: { location: '', valid: true } });
        await expect(page.locator('#fsS3Where')).toHaveText(t('fractalSettingsS3Empty'));
        await expect(page.locator('#fsS3Where')).toHaveClass(/attention/);
        // Google Drive: ログイン / ログアウト（アカウントは文字として）
        await state({ sync: { enabled: true, target: 'gdrive', autoSync: true } });
        await expect(page.locator('#fsDrivePane')).toBeVisible();
        await expect(page.locator('#fsDriveAccount')).toHaveText('Not signed in to Google Drive.');
        await page.click('#fsSignIn');
        expect(await posted()).toEqual([{ type: 'fractalSettingsSignIn' }]);
        await state({ sync: { enabled: true, target: 'gdrive', autoSync: true }, gdrive: { available: true, signedIn: true, signingIn: false, account: '<b>p@example.com</b>' } });
        await expect(page.locator('#fsDriveAccount')).toHaveText('Signed in as <b>p@example.com</b>');
        expect(await page.locator('#fsDriveAccount b').count()).toBe(0);
        await expect(page.locator('#fsSignIn')).toBeHidden();
        await page.click('#fsSignOut');
        // この版で使えない — 設定へ
        await state({ sync: { enabled: true, target: 'gdrive', autoSync: true }, gdrive: { available: false, signedIn: false, signingIn: false, account: '' } });
        await expect(page.locator('#fsDriveAccount')).toHaveText(t('fractalSettingsDriveNotAvailable'));
        await page.click('#fsDriveSettings');
        // すべて同期・開く
        await page.click('#fsSyncAll');
        await page.click('#fsOpenRemote');
        expect(await posted()).toEqual([
            { type: 'fractalSettingsSignOut' }, { type: 'fractalSettingsOpenSetting', key: 'googleDrive.clientId' }, { type: 'fractalSettingsSyncAll' }, { type: 'fractalSettingsOpenRemote' },
        ]);
        await state({ syncAllRunning: true });
        await expect(page.locator('#fsSyncAll')).toBeDisabled();
        await expect(page.locator('#fsSyncAll')).toHaveText('Syncing all notes…');
        await state({ notes: 0 });
        await expect(page.locator('#fsSyncAll')).toBeDisabled();
        // 読めない .fractal — 変えられない（わけを出す）
        await state({ error: 'Invalid JSON.' });
        await expect(page.locator('#fsError')).toHaveText('This .fractal cannot be read, so its settings cannot be changed: Invalid JSON.');
        await expect(radio('fsEnabled', 'on')).toBeDisabled();
        await expect(page.locator('#fsOpenRemote')).toBeDisabled();
    });

    test('SGD-AC-5 「Fractal の設定」の画面の文・設定の画面の「同期（S3 / Google Drive）」の見出しはどの言語にもある（英語のままではない・{…} がそろう）。秒数はその見出し、古い fractal.s3AutoSync は出さない', () => {
        const ROOT = path.resolve(__dirname, '../..');
        const LOCALES = ['en', 'ja', 'es', 'fr', 'ko', 'zh-cn', 'zh-tw'];
        const keys = Object.keys(fractalTexts('x')).length;
        expect(keys).toBe(32);   // 2026-12-15 の改め: S3 の置き場所の欄（5）・オフのときの添え書き（1）を足し、既定のバケットのボタンと「無い」の文（2）を外した。2026-12-16: 閉じるボタン（1）を足した
        const holes = (x: string) => (x.match(/\{[a-z]+\}/g) || []).sort().join(',');
        const en: Record<string, string> = require('../../src/i18n/locales/en').messages;
        const fsKeys = Object.keys(en).filter((k) => k.startsWith('fractalSettings'));
        expect(fsKeys.length).toBe(33);   // 2026-12-16: 閉じるボタン（fractalSettingsClose）を足した
        for (const loc of LOCALES.filter((l) => l !== 'en')) {
            const m: Record<string, string> = require(`../../src/i18n/locales/${loc}`).messages;
            for (const k of fsKeys) {
                expect(m[k], `${loc} ${k}`).toBeTruthy();
                expect(holes(m[k]), `${loc} ${k}`).toBe(holes(en[k]));
                if (/[A-Za-z]{3}/.test(en[k].replace(/\{[a-z]+\}|Fractal|S3|Google Drive|Google|Tools|\.fractal|Fractal List/g, ''))) {
                    expect(m[k], `${loc} ${k}`).not.toBe(en[k]);
                }
            }
        }
        const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
        const enNls = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.nls.json'), 'utf8'));
        for (const loc of LOCALES) {
            const nls = loc === 'en' ? enNls : JSON.parse(fs.readFileSync(path.join(ROOT, `package.nls.${loc}.json`), 'utf8'));
            const sections = buildSettingsSchema(pkg, nls, enNls);
            const sync = sections.find((x) => x.fields.some((f) => f.key === 's3AutoSyncDelay'))!;
            expect(sync.title, loc).toBe(nls['config.category.sync']);
            expect(sync.fields.map((f) => f.key), loc).toEqual(['s3AutoSyncDelay']);
            if (loc !== 'en') expect(sync.title, loc).not.toBe(enNls['config.category.sync']);
            expect(sections.flatMap((x) => x.fields.map((f) => f.key)), loc).not.toContain('s3AutoSync');
            expect(nls['command.openFractalSettings.title'], loc).toBeTruthy();
            if (loc !== 'en') expect(nls['command.openFractalSettings.title'], loc).not.toBe(enNls['command.openFractalSettings.title']);
        }
        expect(sectionsTitle(pkg, enNls)).toEqual(['Display', 'Files', 'PDF export', 'AWS (S3 sync and translation)', 'Google Drive sync', 'Sync (S3 / Google Drive)', 'Advanced']);
        // 日本語の画面の HTML（文は host が渡す）
        const ja = require('../../src/i18n/locales/ja').messages;
        const html = buildFractalSettingsHtml({ nonce: 'x', lang: 'ja', theme: 'auto', designCss: '', texts: fractalTexts('work', (k: string) => ja[k]) });
        expect(html).toContain('この Fractal のノートを同期する');
        expect(html).toContain('<html lang="ja" data-fr-theme="auto">');
        expect(html).not.toContain('Sync the notes of this Fractal');
    });

    test('SGD-AC-5 デスクトップ版（本物のバンドルを shim の上で）: Fractal List の行の ⚙ から Fractal の設定の画面が開き、画面から変えると .fractal の sync の欄に書く（子プロセス・一時 HOME）。その画面の S3 の場所の欄で保存できる（2026-12-15 の改め）', async () => {
        test.setTimeout(120_000);
        const ROOT = path.resolve(__dirname, '../..');
        const bundle = path.join(ROOT, 'out', 'extension.js');
        expect(fs.existsSync(bundle), 'out/extension.js is missing — run `npm run compile` at the repo root').toBe(true);
        const tmp = mkTmp('fr-desktop');
        const home = path.join(tmp, 'home');
        fs.mkdirSync(home, { recursive: true });
        const entry = path.join(tmp, 'entry.ts');
        const shimDir = path.join(ROOT, 'electron', 'src', 'vscode-shim');
        const mainDir = path.join(ROOT, 'electron', 'src', 'main');
        fs.writeFileSync(entry,
            `export { bootExtension } from ${JSON.stringify(path.join(shimDir, 'boot'))};\n` +
            `export { createHeadlessHost } from ${JSON.stringify(path.join(shimDir, 'adapters'))};\n` +
            `export { readSidebarContributes } from ${JSON.stringify(path.join(mainDir, 'sidebar-contributes'))};\n` +
            `export { buildSidebarSnapshot, resolveAction } from ${JSON.stringify(path.join(mainDir, 'sidebar-model'))};\n`);
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        require('esbuild').buildSync({ entryPoints: [entry], outfile: path.join(tmp, 'bundle.js'), bundle: true, platform: 'node', format: 'cjs', target: 'node20', external: ['electron'], mainFields: ['module', 'main'], logLevel: 'silent' });
        const driver = path.join(tmp, 'driver.js');
        fs.writeFileSync(driver, FRACTAL_SETTINGS_DRIVER);
        const out = execFileSync(process.execPath, [driver, path.join(tmp, 'bundle.js'), ROOT, path.join(tmp, 'userData')], {
            env: { ...process.env, HOME: home }, encoding: 'utf8', timeout: 90_000, stdio: ['ignore', 'pipe', 'pipe'],
        });
        const line = out.split('\n').find((l) => l.startsWith('RESULT '));
        expect(line, `driver output:\n${out}`).toBeTruthy();
        const r = JSON.parse(line!.slice('RESULT '.length));
        expect(r.fatal).toBeUndefined();
        expect(r.errors).toEqual([]);
        expect(r.inline).toEqual(['Fractal Settings', 'Reveal in Finder / Explorer', 'Remove from Fractal List (keeps the file)']);
        expect(r.panel).toMatchObject({ viewType: 'fractal.fractalSettings', title: 'Fractal Settings — default' });
        expect(r.firstState).toMatchObject({ type: 'fractalSettingsState', name: 'default', sync: { enabled: false, target: 's3', autoSync: false } });
        expect(r.registry.sync).toEqual({ enabled: true, target: 'gdrive', autoSync: true });
        expect(r.lastState).toMatchObject({ sync: { enabled: true, target: 'gdrive', autoSync: true } });
        expect(r.notesHeader).toContain('Fractal Settings');
        // extension の配線: ノートの全体の設定はその Fractal（default）の sync — 画面で変えると開いているノートの Tools タブも変わる
        expect(r.noteBefore).toEqual({ global: { enabled: false, target: 's3', autoSync: false, delaySeconds: 30, fractal: 'default' }, note: { autoEffective: false, autoSource: 'off' } });
        expect(r.noteAfter).toEqual({ global: { enabled: true, target: 'gdrive', autoSync: true, delaySeconds: 30, fractal: 'default' }, note: { autoEffective: true, autoSource: 'global' } });
        // 2026-12-15 の改め: デスクトップ版の画面の S3 の場所の欄で保存できて .fractal に書かれる（例は host の答え）・開いているノートもその場所
        expect(r.s3).toEqual({
            example: 'Notes are placed in s3://team-bucket/work/Fractal/<note folder name>/',
            saved: { enabled: true, target: 's3', autoSync: true, s3Location: 'team-bucket/work' },
            inputAfter: 'team-bucket/work',
            noteS3: { kind: 's3', uri: 's3://team-bucket/work/Fractal/n1/' },
            noteS3Status: 'team-bucket/work/Fractal/n1',
        });
        rmrfQuiet(tmp);
    });
});

function sectionsTitle(pkg: unknown, nls: Record<string, string>): string[] {
    return buildSettingsSchema(pkg, nls, nls).map((x) => x.title);
}

function rmrfQuiet(p: string): void {
    try { fs.rmSync(p, { recursive: true, force: true }); } catch { /* best effort */ }
}

/** 子プロセス（HOME = 一時）: 本物のバンドルを shim の上で動かし、左の一覧の Fractal List の行の ⚙ → Fractal の設定の画面 → 変える */
const FRACTAL_SETTINGS_DRIVER = String.raw`
const fs = require('fs'); const os = require('os'); const path = require('path');
const [bundlePath, repoRoot, userDataDir] = process.argv.slice(2);
const b = require(bundlePath);
const errors = [];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(fn, ms) { const end = Date.now() + ms; while (Date.now() < end) { const v = await fn(); if (v) return v; await sleep(50); } return fn(); }
(async () => {
  const note = path.join(os.homedir(), 'notes', 'n1');
  fs.mkdirSync(note, { recursive: true });
  const host = b.createHeadlessHost({
    log: { info() {}, warn() {}, error: (...a) => errors.push(a.map(String).join(' ')) },
    ui: { showMessage: async () => undefined, showOpenDialog: async () => [note], showSaveDialog: async () => undefined, showInputBox: async () => undefined, showQuickPick: async () => undefined },
  });
  const ext = await b.bootExtension({ extensionRoot: repoRoot, userDataDir, host });
  const contributes = b.readSidebarContributes(JSON.parse(fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf8')), JSON.parse(fs.readFileSync(path.join(repoRoot, 'package.nls.json'), 'utf8')));
  let rev = 0;
  const snap = async () => {
    const trees = new Map();
    for (const [id, rec] of ext.controller.treeViews()) trees.set(id, { provider: rec.provider, view: rec.view });
    return b.buildSidebarSnapshot({ rev: ++rev, contributes, trees, contextKeys: ext.controller.contextKeys() });
  };
  const sec = (s, id) => s.sections.find((x) => x.viewId === id);
  const s1 = await waitFor(async () => { const s = await snap(); return sec(s, 'notesLists').items.length > 0 && ext.controller.contextKeys().get('fractal.hasNotesRegistry') === true ? s : null; }, 10000);
  // ノートを 1 つ足して開き、Tools タブの同期の欄の状態を頼む（extension の配線: ノート → その Fractal の sync）
  await ext.api.commands.executeCommand('fractal.addNotesFolder');
  await ext.controller.openNotesFolder(note, 20000);
  const notesRec = await waitFor(() => host.records.panels.find((p) => p.init.viewType === 'fractal.notes'), 10000);
  notesRec.init.controller.contentReady(notesRec.init.controller.generation);
  const askNote = async (n0) => { notesRec.init.controller.receiveMessage({ type: 'notesSyncGetSettings' }); return waitFor(() => notesRec.delivered.slice(n0).find((m) => m && m.type === 'notesSyncSettings'), 10000); };
  const noteBefore = await askNote(notesRec.delivered.length);
  const s1b = await snap();
  const row = sec(s1b, 'notesLists').items[0];
  const gear = row.inline.find((a) => a.title === 'Fractal Settings');
  const cmd = b.resolveAction(s1b, gear.token).command;
  await ext.api.commands.executeCommand(cmd.command, ...cmd.args);
  const rec = await waitFor(() => host.records.panels.find((p) => p.init.viewType === 'fractal.fractalSettings'), 10000);
  const c = rec.init.controller;
  c.contentReady(c.generation);
  c.receiveMessage({ type: 'fractalSettingsReady' });
  const firstState = await waitFor(() => rec.delivered.find((m) => m && m.type === 'fractalSettingsState'), 10000);
  c.receiveMessage({ type: 'fractalSettingsSet', patch: { enabled: true, target: 'gdrive', autoSync: true } });
  const file = path.join(os.homedir(), '.fractal', 'default.fractal');
  const registry = await waitFor(() => { const d = JSON.parse(fs.readFileSync(file, 'utf8')); return d.sync && d.sync.enabled ? d : null; }, 10000);
  const lastState = await waitFor(() => { const xs = rec.delivered.filter((m) => m && m.type === 'fractalSettingsState'); const x = xs[xs.length - 1]; return x && x.sync.enabled ? x : null; }, 10000);
  const noteAfter = await waitFor(() => { const xs = notesRec.delivered.filter((m) => m && m.type === 'notesSyncSettings'); const x = xs[xs.length - 1]; return x && x.global.enabled ? x : null; }, 10000);
  // 2026-12-15 の改め: その画面（バンドルが作った HTML をそのまま jsdom で動かす — host とは本物の受け口で）で S3 の場所を入れて保存する
  const { JSDOM } = require(path.join(repoRoot, 'node_modules', 'jsdom'));
  const dom = new JSDOM(c.html, { runScripts: 'dangerously', beforeParse(w) { w.acquireVsCodeApi = () => ({ postMessage: (m) => c.receiveMessage(JSON.parse(JSON.stringify(m))), getState: () => null, setState: () => {} }); } });
  let fed = 0;
  const feed = setInterval(() => { while (fed < rec.delivered.length) { dom.window.dispatchEvent(new dom.window.MessageEvent('message', { data: rec.delivered[fed++] })); } }, 20);
  const doc = dom.window.document;
  const inp = doc.getElementById('fsS3Location');
  await waitFor(() => doc.getElementById('fsName').textContent === 'default' && !inp.disabled, 10000);
  doc.querySelector('#fsTarget [data-value="s3"]').click();
  await waitFor(() => { const d = JSON.parse(fs.readFileSync(file, 'utf8')); return d.sync && d.sync.target === 's3'; }, 10000);
  inp.value = 's3://team-bucket/work/';
  inp.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
  await waitFor(() => !doc.getElementById('fsS3Save').disabled, 10000);
  const example = doc.getElementById('fsS3Where').textContent;
  doc.getElementById('fsS3Save').click();
  const saved = await waitFor(() => { const d = JSON.parse(fs.readFileSync(file, 'utf8')); return d.sync && d.sync.s3Location ? d.sync : null; }, 10000);
  await waitFor(() => inp.value === 'team-bucket/work', 10000);
  const inputAfter = inp.value;
  clearInterval(feed);
  // extension の配線: 開いているノートの Tools タブ（Fractal の同期先・S3 のパスの欄の既定）もその場所に
  const noteS3 = await waitFor(() => { const xs = notesRec.delivered.filter((m) => m && m.type === 'notesSyncSettings'); const x = xs[xs.length - 1]; return x && x.global.target === 's3' && x.note.globalLocation && x.note.globalLocation.uri ? x.note.globalLocation : null; }, 10000);
  const noteS3Status = await waitFor(() => { const xs = notesRec.delivered.filter((m) => m && m.type === 'notesS3Status'); const x = xs[xs.length - 1]; return x && x.defaultBucketPath ? x.defaultBucketPath : null; }, 10000);
  const s2 = await snap();
  const result = { errors, inline: row.inline.map((a) => a.title), panel: { viewType: rec.init.viewType, title: rec.init.title }, firstState, registry, lastState, notesHeader: sec(s2, 'notesExplorer').actions.map((a) => a.title),
    noteBefore: { global: noteBefore.global, note: { autoEffective: noteBefore.note.autoEffective, autoSource: noteBefore.note.autoSource } },
    noteAfter: noteAfter && { global: noteAfter.global, note: { autoEffective: noteAfter.note.autoEffective, autoSource: noteAfter.note.autoSource } },
    s3: { example, saved, inputAfter, noteS3, noteS3Status } };
  for (const p of ext.controller.panels()) p.dispose();
  await ext.deactivate();
  console.log('RESULT ' + JSON.stringify(result));
  process.exit(0);
})().catch((e) => { console.log('RESULT ' + JSON.stringify({ fatal: String(e && e.stack || e), errors })); process.exit(0); });
`;

// ────────────────────────────────────────────────
// 2 回目のレビューの直し（2026-12-14）
// ────────────────────────────────────────────────

test.describe('SGD 2 回目のレビューの直し', () => {
    test('SGD-AC-2 上書きの片付け（2 回目のレビュー 1）: 一覧に足さずに開いたノート・開いているノートの上書きは消さない。ほかの窓が一覧を変えても、片付けの前に登録を globalState と .fractal から読み直す（窓 B の古い一覧で消さない）。移した鍵のノートが開いていれば Tools タブを出し直す', async () => {
        const state = memento();
        await withProvider({}, async ({ h, provider }) => {
            const dir = mkTmp('r2-1');
            const n3 = makeNote('r2-1-n3', 'cedar', { s3BucketPath: 'test-bucket/Fractal/cedar' });
            const loose = makeNote('r2-1-loose', 'loose', { s3BucketPath: 'test-bucket/Fractal/loose' });
            const l1 = writeFractal(dir, 'one', [n3]);
            // 窓 B（この provider）: 起動したときの一覧は one だけ
            const foldersB = folderProviderOf(h, state, [l1], l1);
            provider.setFolderProvider(foldersB);
            await (provider as any).setAutoOverride(n3, 'on');
            // 一覧に足さずに開いたノート（デスクトップ版の File > Open Note Folder…）
            const fpLoose: FakePanel = h.queuePanel();
            await provider.openNotesFolder(loose);
            await fpLoose.send({ type: 'notesSyncSetAutoOverride', value: 'on' });
            await provider.reconcileSyncOverrides();
            expect(readAutoSyncOverride(state, loose)).toBe('on');
            expect(readAutoSyncOverride(state, n3)).toBe('on');
            // 窓 A が cedar を新しい一覧 two へ移した（one から外し、two を作って登録 — globalState と .fractal のファイル）
            const l2 = writeFractal(dir, 'two', [n3]);
            updateRegistryNotes(l1, () => []);
            await state.update('notesRegistries', [l1, l2]);
            (foldersB as any).reload(l1, false);   // 窓 B の見張りが one の変更を読んだ（two はまだ知らない）
            await provider.reconcileSyncOverrides();
            expect(readAutoSyncOverride(state, n3)).toBe('on');   // two に入っている — 消さない
            expect(readAutoSyncOverride(state, loose)).toBe('on');
            // 窓 A が two からも外した — この窓で一覧から外すのを見た: 消す。開いているノートは消さない
            const fp3: FakePanel = h.queuePanel();
            await provider.openNotesFolder(n3);
            updateRegistryNotes(l2, () => []);
            await provider.reconcileSyncOverrides();
            expect(readAutoSyncOverride(state, n3)).toBe('on');   // 開いている
            fp3.dispose();
            (provider as any).openPanels.delete(n3);
            updateRegistryNotes(l2, () => [n3]);
            await provider.reconcileSyncOverrides();               // 登録に戻った（この窓が見た登録に入る）
            updateRegistryNotes(l2, () => []);
            await provider.reconcileSyncOverrides();
            expect(readAutoSyncOverride(state, n3)).toBe('inherit');
            // フォルダを動かして一覧を直した — 開いている新しい場所の Tools タブを出し直す（上書きが移った）
            const echo = makeNote('r2-1-e', 'echo', { s3BucketPath: 'test-bucket/Fractal/echo' });
            updateRegistryNotes(l2, () => [echo]);
            await provider.reconcileSyncOverrides();
            await (provider as any).setAutoOverride(echo, 'off');
            const moved = path.join(path.dirname(echo), 'echo-moved');
            fs.renameSync(echo, moved);
            updateRegistryNotes(l2, () => [moved]);
            const fpm: FakePanel = h.queuePanel();
            await provider.openNotesFolder(moved);
            await fpm.send({ type: 'notesSyncGetSettings' });
            expect((await waitFor(fpm, 'notesSyncSettings')).note.autoOverride).toBe('inherit');
            const n0 = fpm.posted.length;
            await provider.reconcileSyncOverrides();
            expect(readAutoSyncOverride(state, moved)).toBe('off');
            expect((await waitFor(fpm, 'notesSyncSettings', n0)).note.autoOverride).toBe('off');
        }, { state });
    });

    test('SGD-AC-1 「Fractal の同期先に合わせる」はほかの PC にも伝わる（2 回目のレビュー 2）: 新しい同期先へ同期し終えたら、前の同期先の outline.note の同期先の欄だけを新しい同期先にする（ほかの PC が足した項目は残す）。ほかの PC は次の同期でそれを受け取って移る（新しい同期先の基準ができるまで自動同期はしない）。書けなければわけを 1 回知らせる', async () => {
        test.setTimeout(60_000);
        const fake = new FakeS3();
        await withProvider({}, async ({ h, provider }) => {
            routeS3(fake);
            provider.setGlobalSyncResolver(() => G({ target: 's3', s3Location: 'test-bucket' }));
            // この PC（B）と PC C は backup と同期している
            const b = makeNote('r2-2-b', 'shop', { s3BucketPath: 'test-bucket/backup', memo: '# shop\n' });
            await s3Sync(s3Config('test-bucket/backup', b), () => undefined, { s3: fake.client, baseRoot: defaultSyncBaseRoot(), now: NOW });
            const cBase = mkTmp('r2-2-cbase');
            const c = path.join(mkTmp('r2-2-c'), 'shop');
            fs.mkdirSync(c, { recursive: true });
            await s3Sync(s3Config('test-bucket/backup', c), () => undefined, { s3: fake.client, baseRoot: cBase, now: NOW });
            // C が目次に項目を足して backup へ送った（B はまだ受け取っていない）
            put(path.join(c, 'from-c.md'), '# from C\n');
            const cLedger = ledgerOf(c);
            cLedger.items.fromc = { type: 'file', id: 'fromc', ext: 'md', title: 'from C' };
            cLedger.rootIds.push('fromc');
            put(path.join(c, 'outline.note'), JSON.stringify(cLedger, null, 2));
            await s3Sync(s3Config('test-bucket/backup', c), () => undefined, { s3: fake.client, baseRoot: cBase, now: NOW });
            // B が Fractal の同期先に合わせる
            const fp: FakePanel = h.queuePanel();
            await provider.openNotesFolder(b);
            const n1 = fp.posted.length;
            await fp.send({ type: 'notesSyncAdoptGlobal' });
            expect((await waitDone(fp, n1)).phase).toBe('complete');
            await expect.poll(() => ledgerOf(b).s3BucketPath, { timeout: 5_000 }).toBe('test-bucket/Fractal/shop');
            // 前の同期先の outline.note: 同期先の欄だけが新しい同期先・C の項目は残る
            const prev = JSON.parse(fake.text('backup/outline.note')!);
            expect(prev.s3BucketPath).toBe('test-bucket/Fractal/shop');
            expect(prev.items.fromc).toEqual({ type: 'file', id: 'fromc', ext: 'md', title: 'from C' });
            expect(h.messages.filter((m: any) => m.text.includes('could not tell your other computers'))).toEqual([]);
            // C が次に backup と同期する — 新しい同期先を受け取る（新しい同期先とはまだ同期していない — 基準が無いので自動同期は動かない）
            await s3Sync(s3Config('test-bucket/backup', c), () => undefined, { s3: fake.client, baseRoot: cBase, now: NOW });
            expect(ledgerOf(c).s3BucketPath).toBe('test-bucket/Fractal/shop');
            expect(s3SyncBaseEstablished(c, 'test-bucket/Fractal/shop', cBase)).toBe(false);
            // 前の同期先に書けない — わけと「ほかのコンピューターでも合わせてください」を 1 回
            const d = makeNote('r2-2-d', 'cafe', { s3BucketPath: 'test-bucket/backup-d' });
            await s3Sync(s3Config('test-bucket/backup-d', d), () => undefined, { s3: fake.client, baseRoot: defaultSyncBaseRoot(), now: NOW });
            const fpd: FakePanel = h.queuePanel();
            await provider.openNotesFolder(d);
            fake.beforeSend = (name: string, input: any) => {
                if (name === 'PutObjectCommand' && String(input.Key) === 'backup-d/outline.note') { throw Object.assign(new Error('Access Denied'), { name: 'AccessDenied', $metadata: { httpStatusCode: 403 } }); }
            };
            const n2 = fpd.posted.length;
            await fpd.send({ type: 'notesSyncAdoptGlobal' });
            expect((await waitDone(fpd, n2)).phase).toBe('complete');
            await expect.poll(() => h.messages.filter((m: any) => m.level === 'warning' && m.text.startsWith('This note now syncs with the Fractal’s sync location, but Fractal could not tell your other computers through s3://test-bucket/backup-d/')).length, { timeout: 5_000 }).toBe(1);
            fake.beforeSend = null;
            expect(ledgerOf(d).s3BucketPath).toBe('test-bucket/Fractal/cafe');
            expect(JSON.parse(fake.text('backup-d/outline.note')!).s3BucketPath).toBe('test-bucket/backup-d');
        });
        // 合わせる前の確かめの文にも書く（ほかの PC も移る）
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        const en = require('../../src/i18n/locales/en').webviewMessages;
        expect(en.notesSyncAdoptGlobalConfirm).toContain('Your other computers follow');
    });

    test('SGD-AC-5 同じ PC の VS Code とデスクトップ版は同じ .fractal（同じ Fractal の設定）を使う — README に書く（2 回目のレビュー 3）。古い設定は移さない（2026-12-15 のユーザーの決定）', () => {
        const ROOT = path.resolve(__dirname, '../..');
        const en = fs.readFileSync(path.join(ROOT, 'README.md'), 'utf8');
        const ja = fs.readFileSync(path.join(ROOT, 'README.ja.md'), 'utf8');
        expect(en).toContain('VS Code and the desktop app on the same computer use the same `.fractal` files');
        expect(ja).toContain('同じコンピューターの VS Code とデスクトップ版は同じ `.fractal`');
        // 古い設定は移さない — Fractal の設定の画面でオンにする（2026-12-15 のユーザーの決定）
        expect(en).toContain('The old setting `fractal.s3AutoSync` is not used and not moved into the Fractal Settings');
        expect(ja).toContain('古い設定 `fractal.s3AutoSync` は使わず、Fractal の設定へ移しもしません');
        expect(en).not.toMatch(/moved once into each/);
        expect(ja).not.toMatch(/1 回だけ移しました|1 回だけ、Fractal の設定へ移しました/);
        // 設定の説明も「古い設定（使われません）— Fractal の設定の画面で設定します」
        expect(JSON.parse(fs.readFileSync(path.join(ROOT, 'package.nls.ja.json'), 'utf8'))['config.s3AutoSync.description']).toMatch(/^古い設定（使われません）— Fractal の設定の画面/);
        expect(JSON.parse(fs.readFileSync(path.join(ROOT, 'package.nls.json'), 'utf8'))['config.s3AutoSync.description']).toMatch(/^Old setting \(not used\) — set sync and auto sync in the Fractal Settings/);
    });

    test('SGD-AC-2 書けない .fractal（2 回目のレビュー 4・5）: 読み取り専用のファイルは書かずに断る（置き換えて mode を変えない）・書くときは mode を変えない。sync の中の知らない欄は残す。Fractal の設定の画面から書けなければ 7 つの言語の文で知らせる', async () => {
        const dir = mkTmp('r2-4');
        // sync の中の知らない欄（新しい版が足したもの）は残す
        const keep = writeFractal(dir, 'keep', ['/n/a'], { sync: { enabled: true, target: 'gdrive', autoSync: false, delaySeconds: 60, extra: 'x' } });
        updateRegistrySync(keep, (cur) => ({ ...(cur!), autoSync: true }));
        expect(readJson(keep).sync).toEqual({ enabled: true, target: 'gdrive', autoSync: true, delaySeconds: 60, extra: 'x' });
        // mode は変えない
        fs.chmodSync(keep, 0o600);
        updateRegistrySync(keep, (cur) => ({ ...(cur!), enabled: false }));
        expect(fs.statSync(keep).mode & 0o777).toBe(0o600);
        // 読み取り専用のファイル — 書かない
        fs.chmodSync(keep, 0o444);
        const before = fs.readFileSync(keep, 'utf8');
        expect(() => updateRegistrySync(keep, (cur) => ({ ...(cur!), enabled: true }))).toThrow(RegistryReadOnlyError);
        expect(() => updateRegistryNotes(keep, (n) => [...n, '/n/b'])).toThrow(RegistryReadOnlyError);
        expect(fs.readFileSync(keep, 'utf8')).toBe(before);
        expect(fs.statSync(keep).mode & 0o777).toBe(0o444);
        // provider: 書けなければ 7 つの言語の文で知らせる（Fractal の設定の画面から変えた）
        const state = memento();
        await withProvider({}, async ({ h }) => {
            const folders = folderProviderOf(h, state, [keep], keep);
            expect(await folders.setRegistrySync(keep, { enabled: true })).toBe(false);
            expect(h.messages.map((m: any) => m.text)).toEqual([`Could not update keep.fractal: ${t('registryReadOnly')}`]);
        }, { state });
        fs.chmodSync(keep, 0o644);
        // 知らせの文はどの言語にもある（{file}・{reason} がそろう・英語のままではない）
        const enM: Record<string, string> = require('../../src/i18n/locales/en').messages;
        for (const loc of ['ja', 'es', 'fr', 'ko', 'zh-cn', 'zh-tw']) {
            const m: Record<string, string> = require(`../../src/i18n/locales/${loc}`).messages;
            expect((m.registryWriteFailed.match(/\{[a-z]+\}/g) || []).sort(), loc).toEqual(['{file}', '{reason}']);
            expect(m.registryReadOnly, loc).toBeTruthy();
            expect(m.registryReadOnly, loc).not.toBe(enM.registryReadOnly);
        }
    });

    test('SGD-AC-3 開いていない Drive のノートの最初の同期（2 回目のレビュー 6）: 同期の前に outline.note を書き直さない。最後まで同期できたら Drive のフォルダだけを書く（ほかの欄はそのまま）・失敗したら書かない', async () => {
        test.setTimeout(60_000);
        const drive = new FakeDrive();
        await withProvider({ 'googleDrive.clientId': CLIENT_ID }, async ({ h, provider }) => {
            await signInDrive(h, provider, drive);
            provider.setGlobalSyncResolver(() => G({ target: 'gdrive' }));
            // 目次に無い .out があるノート（NotesFileManager で読み込むと目次に足して書き直す）
            const pine = makeNote('r2-6', 'pine');
            put(path.join(pine, 'extra.out'), outJson('extra', 'extra'));
            const before = ledgerOf(pine);
            // 失敗: memo.md を送れない — Drive のフォルダは書かない・outline.note はそのまま
            drive.onRequest = (req) => (req.path.startsWith('/upload/') && req.body.includes(Buffer.from('# pine')) ? driveError(403, 'forbidden', 'no') : undefined);
            const r1 = await provider.syncAllNotes([pine]);
            expect(r1.map((r: Msg) => r.status)).toEqual(['failed']);
            expect(ledgerOf(pine)).toEqual(before);
            drive.onRequest = null;
            // やり直し — 途中まで入った同じ名前のフォルダは、同じ名前の確かめ（同じノート → 混ぜる）。最後まで同期できたら Drive のフォルダだけを
            // 書いた（extra は目次に足さない）
            answerSameName(h, 'same');
            const r2 = await provider.syncAllNotes([pine]);
            expect(r2.map((r: Msg) => r.status)).toEqual(['synced']);
            expect(sameNameQuestions(h).length).toBe(1);
            const after = ledgerOf(pine);
            expect(after.googleDriveFolder && after.googleDriveFolder.name).toBe('pine');
            expect({ ...after, googleDriveFolder: undefined }).toEqual({ ...before, googleDriveFolder: undefined });
            expect(gdriveSyncBaseEstablished(pine, after.googleDriveFolder.id)).toBe(true);
        });
    });

    test('SGD-AC-3 Fractal の設定の画面のすべて同期は、その Fractal の設定で（Notes に出している Fractal にも入っているノートも — 2 回目のレビュー 7）', async () => {
        const fake = new FakeS3();
        const state = memento();
        await withProvider({}, async ({ h, provider }) => {
            routeS3(fake);
            const dir = mkTmp('r2-7');
            const shared = makeNote('r2-7-n', 'shared');   // 同期先が無い
            const active = writeFractal(dir, 'active', [shared], { sync: { enabled: false, target: 's3', autoSync: false } });
            // その Fractal の S3 の置き場所（2026-12-15 の改め — 前は共通の設定 fractal.s3Bucket）
            const other = writeFractal(dir, 'other', [shared], { sync: { enabled: true, target: 's3', autoSync: false, s3Location: 'test-bucket' } });
            const folders = folderProviderOf(h, state, [active, other], active);
            wireFractalResolver(h, provider, folders);
            const { FractalSettingsPanels } = h.load('../../src/fractalSettingsPanel');
            const panels = new FractalSettingsPanels(h.context, { folders, notes: provider, googleDrive: () => ({ status: async () => ({ available: false, signedIn: false, signingIn: false, account: null }), onDidChange: () => ({ dispose: () => undefined }) }) });
            const fp: FakePanel = h.queuePanel();
            panels.open(other);
            await fp.send({ type: 'fractalSettingsSyncAll' });
            // other（同期する・S3）の設定で最初の同期 — Notes に出している active（同期しない）の設定ではない
            expect(ledgerOf(shared).s3BucketPath).toBe('test-bucket/Fractal/shared');
            expect(fake.text('Fractal/shared/memo.md')).toBe('# shared\n');
            // Notes の見出し・コマンドは今出している Fractal（active）の設定のまま
            const r = await provider.syncAllNotes([makeNote('r2-7-m', 'mine')]);
            expect(r[0].status).toBe('skipped');
            panels.dispose();
        }, { state });
    });

    test('SGD-AC-5 Fractal の設定の画面（2 回目のレビュー 8a・8d）: ほかの入口で始めたすべて同期の間に開いた画面も、終わったら押せる（始まり・終わりを開いている全部の画面へ）。nonce は正典の getNonce', async () => {
        const fake = new FakeS3();
        const state = memento();
        await withProvider({}, async ({ h, provider }) => {
            routeS3(fake);
            const dir = mkTmp('r2-8a');
            const slow = await syncedS3Note(fake, 'r2-8a-n', 'slow');
            const work = writeFractal(dir, 'work', [slow]);
            const folders = folderProviderOf(h, state, [work], work);
            wireFractalResolver(h, provider, folders);
            const { FractalSettingsPanels } = h.load('../../src/fractalSettingsPanel');
            const panels = new FractalSettingsPanels(h.context, { folders, notes: provider, googleDrive: () => ({ status: async () => ({ available: false, signedIn: false, signingIn: false, account: null }), onDidChange: () => ({ dispose: () => undefined }) }) });
            let release!: () => void;
            const gate = new Promise<void>((r) => { release = r; });
            fake.beforeSend = async (name: string) => { if (name === 'ListObjectsV2Command') { await gate; } };
            const running = provider.syncAllNotes([slow]);   // Notes の見出しのボタン
            await expect.poll(() => provider.isSyncAllRunning()).toBe(true);
            const fp: FakePanel = h.queuePanel();
            panels.open(work);
            expect(fp.panel.webview.html).toContain("'nonce-nonce'");   // 正典の getNonce（試験の stub は 'nonce'）
            await fp.send({ type: 'fractalSettingsReady' });
            expect(lastOf(fp, 'fractalSettingsState')!.syncAllRunning).toBe(true);
            const n0 = fp.posted.length;
            release();
            fake.beforeSend = null;
            await running;
            await expect.poll(() => fp.posted.slice(n0).filter((m) => m.type === 'fractalSettingsState').map((m) => m.syncAllRunning).pop(), { timeout: 5_000 }).toBe(false);
            panels.dispose();
        }, { state });
    });

    test('SGD-AC-5 role="radio" の pill は ←→ で選べる（2 回目のレビュー 8b — Tools タブと同じ src/shared/radio-pills.js）', async ({ page }) => {
        const fakeApi = `<script nonce="n0nce">window.__posted = []; window.acquireVsCodeApi = function () { return { postMessage: function (m) { window.__posted.push(m); }, getState: function () { return null; }, setState: function () {} }; };</script>`;
        const html = buildFractalSettingsHtml({ nonce: 'n0nce', lang: 'en', theme: 'light', designCss: '', texts: fractalTexts('work') });
        await page.setContent(html.replace('<script type="application/json"', `${fakeApi}<script type="application/json"`));
        await page.evaluate(() => window.postMessage({
            type: 'fractalSettingsState', name: 'work', file: '/w.fractal', error: '', sync: { enabled: true, target: 's3', autoSync: false },
            delaySeconds: 30, s3Root: 's3://b/Fractal/', gdrive: { available: true, signedIn: true, signingIn: false, account: 'a@example.com' }, notes: 1, syncAllRunning: false,
        }, '*'));
        await page.evaluate(() => (window as any).__posted.splice(0));
        await page.focus('#fsTarget .sync-target-btn[data-value="s3"]');
        await page.keyboard.press('ArrowRight');
        await expect(page.locator('#fsTarget .sync-target-btn[data-value="gdrive"]')).toBeFocused();
        await page.keyboard.press('ArrowRight');   // 端で回る
        await expect(page.locator('#fsTarget .sync-target-btn[data-value="s3"]')).toBeFocused();
        expect(await page.evaluate(() => (window as any).__posted.splice(0))).toEqual([
            { type: 'fractalSettingsSet', patch: { target: 'gdrive' } }, { type: 'fractalSettingsSet', patch: { target: 's3' } },
        ]);
        // 同じ部品（ノートの Tools タブの画面にも入れる — 1 か所）
        const ROOT = path.resolve(__dirname, '../..');
        const notesHtml = fs.readFileSync(path.join(ROOT, 'src', 'notesWebviewContent.ts'), 'utf8');
        expect(notesHtml).toContain("path.join(__dirname, 'shared', 'radio-pills.js')");
        expect(notesHtml).toContain('<script nonce="${nonce}">${radioPillsScript}</script>\n    <script nonce="${nonce}">${notesFilePanelScript}</script>');
        expect(fs.readFileSync(path.join(ROOT, 'test', 'build-standalone-notes.js'), 'utf8')).toContain("radioPillsScript + '\\n' + notesFilePanelScript");
    });

    test('SGD-AC-3 起動したときの同期の印（2 回目のレビュー 9）: 終えたら印を外す — すぐの起動し直し・Reload Window はまた同期する。ほかの窓の印は外さない。落ちた窓の印だけが時間で切れる', async () => {
        const st = memento();
        const t0 = Date.UTC(2026, 11, 14, 9, 0, 0);
        expect(await claimStartupSync(st, 'A', t0)).toBe(true);
        await releaseStartupSync(st, 'B');                                  // ほかの窓の印は外さない
        expect(st.data.has(STARTUP_SYNC_LEASE_KEY)).toBe(true);
        await releaseStartupSync(st, 'A');                                  // 終えた
        expect(st.data.has(STARTUP_SYNC_LEASE_KEY)).toBe(false);
        expect(await claimStartupSync(st, 'A2', t0 + 10_000)).toBe(true);   // 10 秒後の Reload Window — また同期する
        const ext = fs.readFileSync(path.resolve(__dirname, '../../src/extension.ts'), 'utf8');
        expect(ext).toContain('await releaseStartupSync(context.globalState, startupWindowId).catch(() => undefined);   // 終えた — 印を外す');
        expect(ext).toContain('void releaseStartupSync(context.globalState, startupWindowId).catch(() => undefined);');
    });
});

// ────────────────────────────────────────────────
// 2026-12-15 の改め（ユーザー確認）: S3 の置き場所を Fractal ごとに（.fractal の sync.s3Location）・オフでも欄を薄く見せる
// ────────────────────────────────────────────────

test.describe('SGD 2026-12-15 の改め: Fractal ごとの S3 の置き場所・オフでも欄を見せる', () => {
    test('SGD-AC-1 その Fractal の S3 の置き場所の正典と決め方: .fractal の sync.s3Location（registrySyncOf / updateRegistrySync — 文字が来たときだけ変え、空で外す・知らない欄と知らない形は残す）。全体の S3 の置き場所は その Fractal の s3Location だけ（globalS3Setting — 空なら無い・共通の設定は無い）', () => {
        const dir = mkTmp('s3loc-canon');
        const file = writeFractal(dir, 'work', ['/n/a'], { owner: 'me', sync: { enabled: true, target: 's3', autoSync: false, extra: { keep: 1 } } });
        expect(registrySyncOf(readJson(file))).toEqual({ enabled: true, target: 's3', autoSync: false });
        updateRegistrySync(file, (cur) => ({ ...(cur!), s3Location: '  team-bucket/work ' }));
        expect(readJson(file).sync).toEqual({ enabled: true, target: 's3', autoSync: false, extra: { keep: 1 }, s3Location: 'team-bucket/work' });
        expect(readJson(file)).toMatchObject({ owner: 'me', notes: ['/n/a'] });
        expect(registrySyncOf(readJson(file))).toEqual({ enabled: true, target: 's3', autoSync: false, s3Location: 'team-bucket/work' });
        // ほかの欄を変えても残る（来なければ触らない）
        updateRegistrySync(file, (cur) => ({ ...(cur!), autoSync: true }));
        expect(readJson(file).sync.s3Location).toBe('team-bucket/work');
        // 空 = 外す（置き場所が無い）
        updateRegistrySync(file, (cur) => ({ ...(cur!), s3Location: '' }));
        expect('s3Location' in readJson(file).sync).toBe(false);
        expect(readJson(file).sync.extra).toEqual({ keep: 1 });
        // 知らない形（新しい版のもの）は読まず、ほかの欄を変えても残す
        put(file, JSON.stringify({ version: 1, notes: [], sync: { enabled: true, target: 's3', autoSync: false, s3Location: { bucket: 'x', v: 2 } } }));
        expect(registrySyncOf(readJson(file))).toEqual({ enabled: true, target: 's3', autoSync: false });
        updateRegistrySync(file, (cur) => ({ ...(cur!), enabled: false }));
        expect(readJson(file).sync.s3Location).toEqual({ bucket: 'x', v: 2 });
        // 決め方（1 か所 — その Fractal の値だけ。2026-12-15 の改め: 共通の設定 fractal.s3Bucket は無い — 入れてあっても読まない）
        const get = (o: Record<string, unknown>) => (k: string) => o[k];
        expect(globalS3Setting({ s3Location: ' team-bucket/work ' })).toBe('team-bucket/work');
        expect(globalS3Setting({ s3Location: '' })).toBe('');
        expect(globalS3Setting({})).toBe('');
        expect(globalS3Setting({ s3Location: 'Bad Bucket' })).toBe('Bad Bucket');   // 使えない形は使う側が「無い」と同じに扱う
        const fr = (sync: any) => fractalGlobalSync({ file: '/w.fractal', name: 'w', sync }, get({ s3Bucket: 'common-bucket', s3AutoSyncDelay: 30 }));
        expect(globalS3Setting(fr({ enabled: true, target: 's3', autoSync: false }))).toBe('');   // 共通の設定を入れてあっても使わない
        expect(fr({ enabled: false, target: 's3', autoSync: false, s3Location: 'team-bucket/work' }).s3Location).toBe('team-bucket/work');   // 無効でもその Fractal の場所
        expect('s3Location' in fr({ enabled: true, target: 's3', autoSync: false })).toBe(false);
        expect('s3Location' in fr(null)).toBe(false);
        expect('s3Location' in fractalGlobalSync(null, get({}))).toBe(false);
        // 全体の同期先・決まりの中か（同じ値から）
        const own = globalS3Setting(fr({ enabled: true, target: 's3', autoSync: false, s3Location: 'team-bucket/work' }));
        expect(globalSyncLocationFor('s3', '/n/shop', own, () => false)).toEqual({ usable: true, kind: 's3', bucketPath: 'team-bucket/work/Fractal/shop' });
        expect(globalSyncLocationFor('s3', '/n/shop', 'Bad Bucket', () => false)).toEqual({ usable: false, kind: 's3', problem: 'noBucket' });
        expect(matchesGlobalLocation({ kind: 's3', bucketPath: 'team-bucket/work/Fractal/shop-2' }, 's3', own)).toBe(true);
        expect(matchesGlobalLocation({ kind: 's3', bucketPath: 'common-bucket/Fractal/shop' }, 's3', own)).toBe(false);
    });

    test('SGD-AC-1 同期先の無いノートの既定の同期先は、その Fractal の S3 の置き場所の Fractal/<名前>: Tools タブ（同期先・S3 のパスの欄の既定）・すべて同期（最初の同期でノートに書く）・同じ名前の確かめ・Fractal の同期先に合わせるが同じ場所を使う。場所を変える・空にする（既定は無い）と開いている Tools タブを出し直す。使えない形も使わず、わけを出す（前の共通の設定 fractal.s3Bucket を入れていても使わない）', async () => {
        test.setTimeout(60_000);
        const fake = new FakeS3('team-bucket');
        // ほかの端末の shop が team-bucket/work/Fractal/shop にある（前の共通の設定のバケット common-bucket は偽の S3 に無い — 使えば落ちる）
        const other = makeNote('s3loc-a', 'shop', { memo: '# shop from A\n' });
        await s3Sync(s3Config('team-bucket/work/Fractal/shop', other), () => undefined, { s3: fake.client, baseRoot: mkTmp('base-s3loc-a'), now: NOW });
        const state = memento();
        await withProvider({ s3Bucket: 'common-bucket' }, async ({ h, provider }) => {
            routeS3(fake);
            const dir = mkTmp('s3loc');
            const cafe = makeNote('s3loc-c', 'cafe');
            const shop = makeNote('s3loc-s', 'shop', { memo: '# shop on B\n' });
            const pine = makeNote('s3loc-p', 'pine', { s3BucketPath: 'team-bucket/backup/pine' });
            const fig = makeNote('s3loc-f', 'fig');
            const work = writeFractal(dir, 'work', [cafe, shop, pine, fig], { sync: { enabled: true, target: 's3', autoSync: false, s3Location: 'team-bucket/work' } });
            const folders = folderProviderOf(h, state, [work], work);
            wireFractalResolver(h, provider, folders);
            // Tools タブ: その Fractal の場所
            const fc: FakePanel = h.queuePanel();
            await provider.openNotesFolder(cafe);
            await fc.send({ type: 'notesSyncGetSettings' });
            expect((await waitFor(fc, 'notesSyncSettings')).note).toMatchObject({ hasLocation: false, globalLocation: { kind: 's3', uri: 's3://team-bucket/work/Fractal/cafe/' }, globalProblem: '' });
            await fc.send({ type: 'notesS3GetStatus' });
            expect(lastOf(fc, 'notesS3Status')).toMatchObject({ bucketPath: '', defaultBucketPath: 'team-bucket/work/Fractal/cafe' });
            // すべて同期（その Fractal の設定で）: cafe は最初の同期でその場所をノートに書く・shop は同じ名前の確かめ（その場所の Fractal/ の一覧）→ 別のノート
            answerSameName(h, 'different');
            const results = await provider.syncAllNotes([cafe, shop], { fractal: work });
            expect(results.map((r: Msg) => [r.name, r.status])).toEqual([['cafe', 'synced'], ['shop', 'synced']]);
            expect(fake.text('work/Fractal/cafe/memo.md')).toBe('# cafe\n');
            expect(ledgerOf(cafe).s3BucketPath).toBe('team-bucket/work/Fractal/cafe');
            expect(sameNameQuestions(h).length).toBe(1);
            expect(fake.text('work/Fractal/shop-2/memo.md')).toBe('# shop on B\n');
            expect(ledgerOf(shop).s3BucketPath).toBe('team-bucket/work/Fractal/shop-2');
            expect(fake.text('work/Fractal/shop/memo.md')).toBe('# shop from A\n');
            // Fractal の同期先に合わせる: その場所の Fractal/pine へ（前の同期先 backup/pine は消さない）
            const fp: FakePanel = h.queuePanel();
            await provider.openNotesFolder(pine);
            const n0 = fp.posted.length;
            await fp.send({ type: 'notesS3Sync', bucketPath: 'team-bucket/backup/pine' });
            expect((await waitDone(fp, n0)).phase).toBe('complete');
            await fp.send({ type: 'notesSyncGetSettings' });
            expect((await waitFor(fp, 'notesSyncSettings', n0)).note).toMatchObject({ matchesGlobal: false, globalLocation: { kind: 's3', uri: 's3://team-bucket/work/Fractal/pine/' } });
            const n1 = fp.posted.length;
            await fp.send({ type: 'notesSyncAdoptGlobal' });
            expect((await waitDone(fp, n1)).phase).toBe('complete');
            await expect.poll(() => ledgerOf(pine).s3BucketPath, { timeout: 5_000 }).toBe('team-bucket/work/Fractal/pine');
            expect(fake.text('work/Fractal/pine/memo.md')).toBe('# pine\n');
            expect(fake.text('backup/pine/memo.md')).toBe('# pine\n');
            await expect.poll(() => lastOf(fp, 'notesSyncSettings')?.note.matchesGlobal, { timeout: 5_000 }).toBe(true);
            // 場所を変える → 開いている Tools タブ（同期先の無い fig）を出し直す（S3 のパスの欄の既定・Fractal の同期先）
            const ff: FakePanel = h.queuePanel();
            await provider.openNotesFolder(fig);
            await ff.send({ type: 'notesS3GetStatus' });
            expect(lastOf(ff, 'notesS3Status')!.defaultBucketPath).toBe('team-bucket/work/Fractal/fig');
            expect(await folders.setRegistrySync(work, { s3Location: 'team-bucket/other' })).toBe(true);
            provider.onGlobalSyncChanged();
            await expect.poll(() => lastOf(ff, 'notesS3Status')?.defaultBucketPath, { timeout: 5_000 }).toBe('team-bucket/other/Fractal/fig');
            await expect.poll(() => lastOf(ff, 'notesSyncSettings')?.note.globalLocation?.uri, { timeout: 5_000 }).toBe('s3://team-bucket/other/Fractal/fig/');
            // 空にする — S3 の既定の同期先は無い（前の共通の設定 common-bucket は使わない — 2026-12-15 の改め）: わけを出す
            expect(await folders.setRegistrySync(work, { s3Location: '' })).toBe(true);
            provider.onGlobalSyncChanged();
            await expect.poll(() => lastOf(ff, 'notesS3Status')?.defaultBucketPath, { timeout: 5_000 }).toBe('');
            await expect.poll(() => lastOf(ff, 'notesSyncSettings')?.note.globalProblem, { timeout: 5_000 }).toBe(t('syncGlobalNoBucket'));
            expect(readJson(work).sync).toEqual({ enabled: true, target: 's3', autoSync: false });
            // もう一度入れる — その場所に
            expect(await folders.setRegistrySync(work, { s3Location: 'team-bucket/back' })).toBe(true);
            provider.onGlobalSyncChanged();
            await expect.poll(() => lastOf(ff, 'notesS3Status')?.defaultBucketPath, { timeout: 5_000 }).toBe('team-bucket/back/Fractal/fig');
            // 使えない形（手で書き換えた）— 使わない（黙ってほかのバケットへ送らない）: わけを出す
            updateRegistrySync(work, (cur) => ({ ...(cur!), s3Location: 'Bad Bucket' }));
            (folders as any).reload(work, false);
            provider.onGlobalSyncChanged();
            await expect.poll(() => lastOf(ff, 'notesSyncSettings')?.note.globalProblem, { timeout: 5_000 }).toBe(t('syncGlobalNoBucket'));
            expect(lastOf(ff, 'notesS3Status')!.defaultBucketPath).toBe('');
            expect((await provider.syncAllNotes([fig], { fractal: work }))[0]).toMatchObject({ status: 'failed', reason: t('syncGlobalNoBucket') });
            expect(ledgerOf(fig).s3BucketPath).toBeUndefined();
        }, { state });
    });

    test('SGD-AC-4 S3 にあるノートを開く: Fractal の設定の画面からはその Fractal の S3 の置き場所の Fractal/ の下（同期がオフでも）・Notes の見出し・コマンドからは今 Notes に出している Fractal の場所。置き場所が無ければ、その Fractal の設定の画面の S3 の場所の欄へ案内する', async () => {
        test.setTimeout(60_000);
        const fake = new FakeS3('team-bucket');
        const a = makeNote('s3open-a', 'shop', { memo: '# shop from A\n' });
        await s3Sync(s3Config('team-bucket/work/Fractal/shop', a), () => undefined, { s3: fake.client, baseRoot: mkTmp('base-s3open-a'), now: NOW });
        const b = makeNote('s3open-b', 'cafe', { memo: '# cafe from A\n' });
        await s3Sync(s3Config('team-bucket/home/Fractal/cafe', b), () => undefined, { s3: fake.client, baseRoot: mkTmp('base-s3open-b'), now: NOW });
        const state = memento();
        await withProvider({ s3Bucket: 'common-bucket' }, async ({ h, provider }) => {
            routeS3(fake);
            const dir = mkTmp('s3open');
            const work = writeFractal(dir, 'work', [], { sync: { enabled: false, target: 's3', autoSync: false, s3Location: 'team-bucket/work' } });
            const home = writeFractal(dir, 'home', [], { sync: { enabled: true, target: 'gdrive', autoSync: false, s3Location: 'team-bucket/home' } });
            const folders = folderProviderOf(h, state, [work, home], home);
            wireFractalResolver(h, provider, folders);
            const parent = mkTmp('s3open-parent');
            h.answers.openDialog = () => parent;
            h.answers.inputBox = (o: Msg) => o.value;
            // その Fractal の画面から（同期はオフ — 場所はその Fractal のもの）: S3 か Google Drive かの一覧にもその場所
            h.answers.quickPick = (items: Msg[]) => items.find((i) => i.label === 'S3' || i.label === 'shop');
            h.queuePanel();
            await provider.openNoteFromRemote({ registry: work });
            expect(h.quickPicks[0].items.find((i: Msg) => i.label === 'S3').description).toBe('s3://team-bucket/work/Fractal/');
            expect(h.quickPicks[1].items.map((i: Msg) => [i.label, i.description])).toEqual([['shop', 's3://team-bucket/work/Fractal/shop/']]);
            const shop = path.join(parent, 'shop');
            expect(fs.readFileSync(path.join(shop, 'memo.md'), 'utf8')).toBe('# shop from A\n');
            expect(ledgerOf(shop).s3BucketPath).toBe('team-bucket/work/Fractal/shop');
            expect(readJson(work).notes).toEqual([shop]);
            // コマンド・Notes の見出し — 今 Notes に出している Fractal（home）の場所
            h.answers.quickPick = (items: Msg[]) => items.find((i) => i.label === 'cafe');
            h.queuePanel();
            await provider.openNoteFromRemote({ kind: 's3' });
            expect(h.quickPicks[2].items.map((i: Msg) => i.label)).toEqual(['cafe']);
            const cafe = path.join(parent, 'cafe');
            expect(fs.readFileSync(path.join(cafe, 'memo.md'), 'utf8')).toBe('# cafe from A\n');
            expect(ledgerOf(cafe).s3BucketPath).toBe('team-bucket/home/Fractal/cafe');
            expect(readJson(home).notes).toEqual([cafe]);
        }, { state });
        // 置き場所が無い（その Fractal にも共通の設定にも）— その Fractal の設定の画面の S3 の場所の欄へ（共通の設定は開かない）
        const state2 = memento();
        await withProvider({}, async ({ h, provider }) => {
            const dir = mkTmp('s3open-none');
            const bare = writeFractal(dir, 'bare', []);
            const folders = folderProviderOf(h, state2, [bare], bare);
            wireFractalResolver(h, provider, folders);
            h.answers.quickPick = (items: Msg[]) => items.find((i) => i.label === 'S3');
            h.answers.message = (_l: string, _t: string, _o: Msg | undefined, items: string[]) => items[0];
            await provider.openNoteFromRemote({ registry: bare });
            expect(h.quickPicks[0].items.find((i: Msg) => i.label === 'S3').description).toBe(t('openRemoteNoteS3NoBucketShort'));
            const warn = h.messages.find((m: any) => m.text === t('openRemoteNoteS3NoBucket'));
            expect(warn.items).toEqual([t('openRemoteNoteOpenFractalSettings')]);
            expect(h.commands).toContainEqual(['fractal.openFractalSettings', { file: bare, focus: 's3Location' }]);
            expect(h.commands.some((c: unknown[]) => c[0] === 'workbench.action.openSettings')).toBe(false);
            expect(h.quickPicks).toHaveLength(1);   // 一覧は出さない
        }, { state: state2 });
    });

    test('SGD-AC-5 「Fractal の設定」の画面の host: S3 の置き場所 — 入れた値の確かめと例を返し（normalizeS3BucketSetting）、保存で .fractal の sync.s3Location に書く（s3:// と前後の / を外した形・知らない欄を残す・使えない形は書かない・空で外す）。書いたらノートの同期を出し直す。「S3 の場所の欄へ」は次の状態で 1 回だけ渡す。前の共通の設定 fractal.s3Bucket は入れてあっても使わない', async () => {
        const state = memento();
        await withProvider({ s3Bucket: 'common-bucket' }, async ({ h, provider }) => {
            const dir = mkTmp('fr-s3loc');
            const work = writeFractal(dir, 'work', [], { owner: 'me', sync: { enabled: true, target: 's3', autoSync: false, extra: 'keep' } });
            const home = writeFractal(dir, 'home', []);
            const folders = folderProviderOf(h, state, [work, home], work);
            wireFractalResolver(h, provider, folders);
            const { FractalSettingsPanels } = h.load('../../src/fractalSettingsPanel');
            const changed: number[] = [];
            const notes = { syncAllNotes: async () => [], openNoteFromRemote: async () => undefined, isSyncAllRunning: () => false, onGlobalSyncChanged: () => { changed.push(1); } };
            const drive = { status: async () => ({ available: true, clientSource: 'fractal', signedIn: false, signingIn: false }), signIn: async () => undefined, signOut: async () => undefined, onDidChange: () => ({ dispose: () => undefined }) };
            const panels = new FractalSettingsPanels(h.context, { folders, notes, googleDrive: () => drive });
            const fp: FakePanel = h.queuePanel();
            panels.open(work);
            await fp.send({ type: 'fractalSettingsReady' });
            expect(lastOf(fp, 'fractalSettingsState')).toMatchObject({ s3Root: '', s3: { location: '', valid: true } });   // 共通の設定は使わない
            expect(lastOf(fp, 'fractalSettingsState')!.s3).toEqual({ location: '', valid: true });
            expect(lastOf(fp, 'fractalSettingsState')!.focus).toBeUndefined();
            // 確かめと例（host の 1 か所 — normalizeS3BucketSetting）
            const preview = async (value: string) => { await fp.send({ type: 'fractalSettingsS3Preview', value }); return lastOf(fp, 'fractalSettingsS3Preview'); };
            expect(await preview(' s3://team-bucket/work/ ')).toEqual({ type: 'fractalSettingsS3Preview', value: ' s3://team-bucket/work/ ', valid: true, location: 'team-bucket/work', root: 's3://team-bucket/work/Fractal/' });
            expect(await preview('team-bucket')).toMatchObject({ valid: true, location: 'team-bucket', root: 's3://team-bucket/Fractal/' });
            for (const bad of ['Team-Bucket', 'my bucket', 'b', 'team-bucket/../x', 'team-bucket//x', 'team\\bucket']) {
                expect(await preview(bad), bad).toMatchObject({ valid: false, location: '', root: '' });
            }
            expect(await preview('')).toMatchObject({ valid: true, location: '', root: '' });
            // 保存 — s3:// と前後の / を外した形で、sync の中の知らない欄・ほかの欄はそのまま
            await fp.send({ type: 'fractalSettingsSet', patch: { s3Location: 's3://team-bucket/work/' } });
            expect(readJson(work)).toMatchObject({ owner: 'me', notes: [] });
            expect(readJson(work).sync).toEqual({ enabled: true, target: 's3', autoSync: false, extra: 'keep', s3Location: 'team-bucket/work' });
            expect(changed.length).toBe(1);
            expect(lastOf(fp, 'fractalSettingsState')).toMatchObject({ s3Root: 's3://team-bucket/work/Fractal/', s3: { location: 'team-bucket/work', valid: true } });
            // 使えない形は書かない（画面も保存を押させない — 念のため host も確かめる）
            await fp.send({ type: 'fractalSettingsSet', patch: { s3Location: 'Bad Bucket' } });
            expect(readJson(work).sync.s3Location).toBe('team-bucket/work');
            expect(changed.length).toBe(1);
            // 空 = 外す（置き場所が無い — 共通の設定は使わない）
            await fp.send({ type: 'fractalSettingsSet', patch: { s3Location: '' } });
            expect(readJson(work).sync).toEqual({ enabled: true, target: 's3', autoSync: false, extra: 'keep' });
            expect(lastOf(fp, 'fractalSettingsState')).toMatchObject({ s3Root: '', s3: { location: '' } });
            // 手で書いた使えない形 — 画面には使えないと出す
            updateRegistrySync(work, (cur) => ({ ...(cur!), s3Location: 'Bad Bucket' }));
            (folders as any).reload(work, false);
            await fp.send({ type: 'fractalSettingsReady' });
            expect(lastOf(fp, 'fractalSettingsState')).toMatchObject({ s3Root: '', s3: { location: 'Bad Bucket', valid: false } });
            // S3 の場所の欄へ（S3 にあるノートを開く — 置き場所が無いときの案内）: 開いている画面は次の状態で・新しい画面はできたときに — 1 回だけ
            panels.open(work, { focus: 's3Location' });
            await expect.poll(() => lastOf(fp, 'fractalSettingsState')?.focus).toBe('s3Location');
            const fh: FakePanel = h.queuePanel();
            panels.open(home, { focus: 's3Location' });
            await fh.send({ type: 'fractalSettingsReady' });
            expect(lastOf(fh, 'fractalSettingsState')!.focus).toBe('s3Location');
            await fh.send({ type: 'fractalSettingsReady' });
            expect(lastOf(fh, 'fractalSettingsState')!.focus).toBeUndefined();
            // コマンドの引数（extension の配線 — S3 にあるノートを開く: Fractal から引く読み方も渡す）
            const ext = fs.readFileSync(path.resolve(__dirname, '../../src/extension.ts'), 'utf8');
            expect(ext).toContain("item && item.focus === 's3Location' ? { focus: 's3Location' } : {}");
            expect(ext).toContain('notesEditorProvider.setFractalSyncResolver((registry) => fractalSyncOf(');
            fh.dispose();
            panels.dispose();
            void provider;
        }, { state });
    });

    test('SGD-AC-5 「Fractal の設定」の画面（本物のブラウザ）: 同期がオフでも同期先・S3 の場所・Google のログイン・自動同期の欄を薄く押せない形で出し「オンにすると使えます」と添える（Tab でも入らない）。オンにしたらその場で押せる。S3 の場所の欄 — 入れると host に確かめを頼み、答えで例か使えないわけを出す。保存のボタン・Enter で書き、Esc で戻す。空なら場所を入れるよう出す。書き換えている間に来た状態で欄を上書きしない。開いたときの「S3 の場所の欄へ」', async ({ page }) => {
        const fakeApi = `<script nonce="n0nce">window.__posted = []; window.acquireVsCodeApi = function () { return { postMessage: function (m) { window.__posted.push(m); }, getState: function () { return null; }, setState: function () {} }; };</script>`;
        const html = buildFractalSettingsHtml({ nonce: 'n0nce', lang: 'en', theme: 'light', designCss: '', texts: fractalTexts('work') });
        await page.setContent(html.replace('<script type="application/json"', `${fakeApi}<script type="application/json"`));
        const posted = () => page.evaluate(() => (window as any).__posted.splice(0));
        const base = {
            type: 'fractalSettingsState', name: 'work', file: '/home/u/.fractal/work.fractal', error: '', sync: { enabled: false, target: 's3', autoSync: false },
            delaySeconds: 30, s3Root: 's3://team-bucket/work/Fractal/', s3: { location: 'team-bucket/work', valid: true },
            gdrive: { available: true, signedIn: false, signingIn: false, account: '' }, notes: 2, syncAllRunning: false,
        };
        const state = (o: Msg = {}) => page.evaluate((m) => window.postMessage(m, '*'), { ...base, ...o });
        const reply = (value: string, valid: boolean, location: string, root: string) => page.evaluate((m) => window.postMessage(m, '*'), { type: 'fractalSettingsS3Preview', value, valid, location, root });
        const radio = (group: string, value: string) => page.locator(`#${group} .sync-target-btn[data-value="${value}"]`);
        const input = page.locator('#fsS3Location');
        const where = page.locator('#fsS3Where');
        const save = page.locator('#fsS3Save');
        await posted();
        await state();
        // オフ: 欄は出す — 薄く・押せない・「オンにすると使えます」
        await expect(page.locator('#fsOffNote')).toBeVisible();
        await expect(page.locator('#fsOffNote')).toHaveText('Available when sync is on.');
        await expect(page.locator('#fsDetails')).toHaveClass(/fs-disabled/);
        await expect(page.locator('#fsDetails')).toHaveAttribute('aria-disabled', 'true');
        expect(await page.locator('#fsDetails').evaluate((el) => getComputedStyle(el).opacity)).toBe('0.5');
        await expect(input).toBeVisible();
        await expect(input).toBeDisabled();
        await expect(input).toHaveValue('team-bucket/work');
        await expect(where).toHaveText('Notes are placed in s3://team-bucket/work/Fractal/<note folder name>/');
        for (const loc of [radio('fsTarget', 's3'), radio('fsTarget', 'gdrive'), radio('fsAuto', 'on'), radio('fsAuto', 'off'), save, page.locator('#fsDelayChange')]) await expect(loc).toBeDisabled();
        await state({ sync: { enabled: false, target: 'gdrive', autoSync: false } });
        await expect(page.locator('#fsSignIn')).toBeVisible();
        await expect(page.locator('#fsSignIn')).toBeDisabled();
        await state();
        // Tab でも入らない（オフの切り替えの次はすべて同期）
        await radio('fsEnabled', 'off').focus();
        await page.keyboard.press('Tab');
        await expect(page.locator('#fsSyncAll')).toBeFocused();
        // オンにする — host の答えを待たずにその場で押せる
        await radio('fsEnabled', 'on').click();
        await expect(page.locator('#fsDetails')).not.toHaveClass(/fs-disabled/);
        await expect(page.locator('#fsOffNote')).toBeHidden();
        await expect(input).toBeEnabled();
        await expect(radio('fsTarget', 'gdrive')).toBeEnabled();
        expect(await posted()).toEqual([{ type: 'fractalSettingsSet', patch: { enabled: true } }]);
        await radio('fsEnabled', 'off').focus();
        await page.keyboard.press('Tab');
        await expect(radio('fsTarget', 's3')).toBeFocused();
        await state({ sync: { enabled: true, target: 's3', autoSync: false } });
        // S3 の場所: 入れると確かめを頼む — 答えが来るまで例は出さない・保存できない
        await input.fill('s3://team-bucket/other/');
        expect(await posted()).toContainEqual({ type: 'fractalSettingsS3Preview', value: 's3://team-bucket/other/' });
        await expect(where).toBeHidden();
        await expect(save).toBeDisabled();
        await reply('s3://team-bucket/old', true, 'team-bucket/old', 's3://team-bucket/old/Fractal/');   // 前の文字の答え — 使わない
        await expect(where).toBeHidden();
        await reply('s3://team-bucket/other/', true, 'team-bucket/other', 's3://team-bucket/other/Fractal/');
        await expect(where).toHaveText('Notes are placed in s3://team-bucket/other/Fractal/<note folder name>/');
        await expect(save).toBeEnabled();
        // 書き換えている間に来た状態（ログインなど）で欄を上書きしない
        await state({ sync: { enabled: true, target: 's3', autoSync: false }, gdrive: { available: true, signedIn: true, signingIn: false, account: 'a@example.com' } });
        await expect(input).toHaveValue('s3://team-bucket/other/');
        // Enter で保存 — 入れた文字のまま頼む（形を整えるのは host）
        await input.press('Enter');
        expect(await posted()).toEqual([{ type: 'fractalSettingsSet', patch: { s3Location: 's3://team-bucket/other/' } }]);
        await expect(save).toBeDisabled();
        await state({ sync: { enabled: true, target: 's3', autoSync: false }, s3Root: 's3://team-bucket/other/Fractal/', s3: { location: 'team-bucket/other', valid: true } });
        await expect(input).toHaveValue('team-bucket/other');
        await expect(where).toHaveText('Notes are placed in s3://team-bucket/other/Fractal/<note folder name>/');
        await expect(save).toBeDisabled();   // 保存した値のまま
        // 使えない形 — わけ（注意の色）・保存できない（Enter でも頼まない）・Esc で保存した値に戻す
        await input.fill('Bad Bucket');
        await reply('Bad Bucket', false, '', '');
        await expect(where).toHaveText(t('fractalSettingsS3Invalid'));
        await expect(where).toHaveClass(/attention/);
        await expect(input).toHaveClass(/invalid/);
        await expect(input).toHaveAttribute('aria-invalid', 'true');
        await expect(save).toBeDisabled();
        await posted();
        await input.press('Enter');
        expect((await posted()).filter((m: Msg) => m.type === 'fractalSettingsSet')).toEqual([]);
        await input.press('Escape');
        await expect(input).toHaveValue('team-bucket/other');
        await expect(input).not.toHaveClass(/invalid/);
        await expect(where).toHaveText('Notes are placed in s3://team-bucket/other/Fractal/<note folder name>/');
        // 空 — 「ノートを置く S3 の場所を入れてください」（注意の色 — 2026-12-15 の改め: 共通の設定 fractal.s3Bucket は無い・リンクも無い）・保存のボタンで外す
        await input.fill('');
        await expect(where).toHaveText('Enter the S3 location where the notes are placed.');
        await expect(where).toHaveClass(/attention/);
        await expect(page.locator('#fsBucket')).toHaveCount(0);
        expect(await page.content()).not.toContain('fractal.s3Bucket');
        await posted();
        await save.click();
        expect((await posted()).filter((m: Msg) => m.type !== 'fractalSettingsS3Preview')).toEqual([{ type: 'fractalSettingsSet', patch: { s3Location: '' } }]);
        await state({ sync: { enabled: true, target: 's3', autoSync: false }, s3Root: '', s3: { location: '', valid: true } });
        await expect(input).toHaveValue('');
        await expect(where).toHaveText(t('fractalSettingsS3Empty'));
        await expect(where).toHaveClass(/attention/);
        // 「S3 の場所の欄へ」（S3 にあるノートを開く — 置き場所が無いときの案内から）: 押せれば欄・オフならオンの切り替え・Google Drive ならその S3
        await state({ sync: { enabled: true, target: 's3', autoSync: false }, focus: 's3Location' });
        await expect(input).toBeFocused();
        await state({ sync: { enabled: false, target: 's3', autoSync: false }, focus: 's3Location' });
        await expect(radio('fsEnabled', 'on')).toBeFocused();
        await state({ sync: { enabled: true, target: 'gdrive', autoSync: false }, focus: 's3Location' });
        await expect(radio('fsTarget', 's3')).toBeFocused();
    });

    test('SGD-AC-5 7 つの言語: S3 の場所の欄・オフのときの添え書き・置き場所が無いときの案内（Fractal の設定の画面の欄へ）の文がどの言語にもある（{…} がそろう・英語のままではない）。どの文も前の共通の設定 fractal.s3Bucket を言わない（2026-12-15 の改め — 無い）', () => {
        const LOCALES = ['ja', 'es', 'fr', 'ko', 'zh-cn', 'zh-tw'];
        const KEYS = ['fractalSettingsOffNote', 'fractalSettingsS3Location', 'fractalSettingsS3Placeholder', 'fractalSettingsS3Save', 'fractalSettingsS3Where', 'fractalSettingsS3Empty',
            'fractalSettingsS3Invalid', 'openRemoteNoteS3NoBucket', 'openRemoteNoteS3NoBucketShort', 'openRemoteNoteOpenFractalSettings', 'syncGlobalNoBucket'];
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        const en: Record<string, string> = require('../../src/i18n/locales/en').messages;
        const holes = (x: string) => (x.match(/\{[a-z]+\}/g) || []).sort().join(',');
        for (const gone of ['fractalSettingsS3Bucket', 'fractalSettingsS3NoBucket']) { expect(gone in en, gone).toBe(false); }   // 既定のバケットのボタン・「どちらも無い」の文
        for (const loc of ['en', ...LOCALES]) {
            // eslint-disable-next-line @typescript-eslint/no-var-requires
            const all = require(`../../src/i18n/locales/${loc}`);
            const m: Record<string, string> = all.messages;
            expect(JSON.stringify(all), loc).not.toContain('fractal.s3Bucket');   // ホストの文・画面の文のどれも
            if (loc === 'en') continue;
            for (const gone of ['fractalSettingsS3Bucket', 'fractalSettingsS3NoBucket']) { expect(gone in m, `${loc} ${gone}`).toBe(false); }
            for (const k of KEYS) {
                expect(m[k], `${loc} ${k}`).toBeTruthy();
                expect(m[k], `${loc} ${k}`).not.toBe(en[k]);
                expect(holes(m[k]), `${loc} ${k}`).toBe(holes(en[k]));
            }
        }
        // 画面に前の共通の設定を開くリンクは無い（どの言語でも）
        for (const loc of ['en', ...LOCALES]) {
            // eslint-disable-next-line @typescript-eslint/no-var-requires
            const m: Record<string, string> = require(`../../src/i18n/locales/${loc}`).messages;
            const html = buildFractalSettingsHtml({ nonce: 'x', lang: loc, theme: 'auto', designCss: '', texts: fractalTexts('w', (k: string) => m[k]) });
            const doc = new JSDOM(html).window.document;
            expect(doc.getElementById('fsBucket'), loc).toBeNull();
            expect(html, loc).not.toContain('fractal.s3Bucket');
        }
    });

    test('SGD-AC-1 共通の設定 fractal.s3Bucket は入れても何も使われない（2026-12-15 のユーザーの決定 — 移さない）: S3 の置き場所はその Fractal の s3Location だけ。空なら S3 の既定の同期先は無く（Tools タブの既定のパスも空・わけ）、すべて同期・Fractal の同期先に合わせる・S3 にあるノートを開くは「Fractal の設定で S3 の置き場所を決めてください」とその Fractal の設定の画面の S3 の場所の欄へ案内する。どの Fractal にも入っていないノートも既定は無い（手で入れれば今までどおり同期できる）', async () => {
        test.setTimeout(60_000);
        const fake = new FakeS3('common-bucket');   // 前の共通の設定のバケット — 使えば同期できてしまう（使わないことを見る）
        const state = memento();
        await withProvider({ s3Bucket: 'common-bucket' }, async ({ h, provider }) => {
            routeS3(fake);
            const dir = mkTmp('no-common');
            const cafe = makeNote('no-common-c', 'cafe');                                              // 同期先が無い
            const pine = makeNote('no-common-p', 'pine', { s3BucketPath: 'common-bucket/backup/pine' });   // 自分で付けた同期先
            const work = writeFractal(dir, 'work', [cafe, pine], { sync: { enabled: true, target: 's3', autoSync: false } });
            const folders = folderProviderOf(h, state, [work], work);
            wireFractalResolver(h, provider, folders);
            const open = t('openRemoteNoteOpenFractalSettings');
            h.answers.message = (_l: string, _t: string, _o: Msg | undefined, items: string[]) => (items.includes(open) ? open : undefined);
            const opened = () => h.commands.filter((c: unknown[]) => c[0] === 'fractal.openFractalSettings');
            const toField = ['fractal.openFractalSettings', { file: work, focus: 's3Location' }];
            // Tools タブ: 既定のパスは空・わけ
            const fc: FakePanel = h.queuePanel();
            await provider.openNotesFolder(cafe);
            await fc.send({ type: 'notesS3GetStatus' });
            expect(lastOf(fc, 'notesS3Status')).toMatchObject({ bucketPath: '', defaultBucketPath: '' });
            await fc.send({ type: 'notesSyncGetSettings' });
            expect((await waitFor(fc, 'notesSyncSettings')).note).toMatchObject({ hasLocation: false, globalLocation: { kind: 's3' }, globalProblem: t('syncGlobalNoBucket') });
            // すべて同期: 同期しない（わけ）— 結果の知らせからその Fractal の設定の画面の S3 の場所の欄へ
            const r = await provider.syncAllNotes([cafe], { fractal: work });
            expect(r).toEqual([{ note: cafe, name: 'cafe', status: 'failed', reason: t('syncGlobalNoBucket') }]);
            const summary = h.messages.find((m: any) => m.text.includes(t('syncGlobalNoBucket')) && m.items.length > 0);
            expect(summary.items).toEqual([open]);
            await expect.poll(() => opened().length).toBe(1);
            expect(opened()[0]).toEqual(toField);
            expect(ledgerOf(cafe).s3BucketPath).toBeUndefined();
            // Fractal の同期先に合わせる: 同じ案内（同期先は変えない）
            const fp: FakePanel = h.queuePanel();
            await provider.openNotesFolder(pine);
            const n0 = fp.posted.length;
            await fp.send({ type: 'notesSyncAdoptGlobal' });
            expect((await waitDone(fp, n0)).phase).toBe('error');
            const err = h.messages.find((m: any) => m.level === 'error' && m.text === t('syncGlobalNoBucket'));
            expect(err.items).toEqual([open]);
            await expect.poll(() => opened().length).toBe(2);
            expect(opened()[1]).toEqual(toField);
            expect(ledgerOf(pine).s3BucketPath).toBe('common-bucket/backup/pine');
            // S3 にあるノートを開く: 一覧を出さずに同じ案内
            await provider.openNoteFromRemote({ kind: 's3', registry: work });
            expect(h.quickPicks).toHaveLength(0);
            await expect.poll(() => opened().length).toBe(3);
            expect(opened()[2]).toEqual(toField);
            // 前の共通の設定のバケットへは何も送っていない・その設定も開かない
            expect(fake.calls.length).toBe(0);
            expect(h.commands.some((c: unknown[]) => c[0] === 'workbench.action.openSettings')).toBe(false);
            // どの Fractal にも入っていないノート（File > Open Note Folder で開いたもの）— 既定は無い。手で入れたパスでは今までどおり同期できる
            const loose = makeNote('no-common-l', 'loose');
            const fl: FakePanel = h.queuePanel();
            await provider.openNotesFolder(loose);
            await fl.send({ type: 'notesS3GetStatus' });
            expect(lastOf(fl, 'notesS3Status')).toMatchObject({ bucketPath: '', defaultBucketPath: '' });
            const n1 = fl.posted.length;
            await fl.send({ type: 'notesS3Sync', bucketPath: 'common-bucket/own/loose' });
            expect((await waitDone(fl, n1)).phase).toBe('complete');
            expect(fake.text('own/loose/memo.md')).toBe('# loose\n');
        }, { state });
    });

    test('SGD-AC-5 共通の設定 fractal.s3Bucket は設定の画面に出ない（2026-12-15 のユーザーの決定）: VS Code の設定（package.json・7 つの言語の文）・デスクトップ版の設定の画面（7 つの言語）・Fractal の設定の画面（開くリンク・host が開ける設定）のどこにも無く、読む所も無い（ノートの同期先 s3BucketPath とは別）。README は「無い — Fractal ごとに入れる」', () => {
        const ROOT = path.resolve(__dirname, '../..');
        const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
        const pkgText = JSON.stringify(pkg);
        expect(pkgText).not.toContain('"fractal.s3Bucket"');
        expect(pkgText).not.toContain('%config.s3Bucket.');
        const enNls = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.nls.json'), 'utf8'));
        for (const l of ['', '.ja', '.es', '.fr', '.ko', '.zh-cn', '.zh-tw']) {
            const nls = JSON.parse(fs.readFileSync(path.join(ROOT, `package.nls${l}.json`), 'utf8'));
            expect(Object.keys(nls).filter((k) => k.startsWith('config.s3Bucket')), l).toEqual([]);
            expect(buildSettingsSchema(pkg, nls, enNls).flatMap((x) => x.fields.map((f) => f.key)), l).not.toContain('s3Bucket');
        }
        // Fractal の設定の画面: 開くリンクは無い・host も開かない（決めたキーだけ）
        expect(buildFractalSettingsHtml({ nonce: 'x', lang: 'en', theme: 'auto', designCss: '', texts: fractalTexts('w') })).not.toContain('s3Bucket');
        expect(fs.readFileSync(path.join(ROOT, 'src', 'fractalSettingsPanel.ts'), 'utf8')).toContain("const OPEN_SETTING_KEYS = new Set(['s3AutoSyncDelay', 'googleDrive.clientId']);");
        // 読む所が無い — 拡張機能とデスクトップ版のコード（文の中の名前ではなく、設定のキーとしての書き方）
        const files: string[] = [];
        const walk = (d: string) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) { walk(p); } else if (/\.(ts|js)$/.test(e.name)) { files.push(p); } } };
        walk(path.join(ROOT, 'src'));
        walk(path.join(ROOT, 'electron', 'src'));
        const readers = files.filter((f) => /['"`](?:fractal\.)?s3Bucket['"`]/.test(fs.readFileSync(f, 'utf8')));
        expect(readers.map((f) => path.relative(ROOT, f))).toEqual([]);
        // README: 表に無い・「前の版の設定は使わない — Fractal ごとに入れる」
        const en = fs.readFileSync(path.join(ROOT, 'README.md'), 'utf8');
        const ja = fs.readFileSync(path.join(ROOT, 'README.ja.md'), 'utf8');
        expect(en).not.toMatch(/^\| `fractal\.s3Bucket` \|/m);
        expect(ja).not.toMatch(/^\| `fractal\.s3Bucket` \|/m);
        expect(en).toContain('the `fractal.s3Bucket` of earlier versions is not used and not moved; enter the S3 location in each Fractal');
        expect(ja).toContain('前の版の `fractal.s3Bucket` は使わず、移しもしないので、Fractal ごとの設定で S3 の場所を入れてください');
    });
});
