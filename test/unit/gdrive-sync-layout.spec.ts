/**
 * gdrive-sync-layout — 置き場所（spec 20261214-0000-gdrive-sync D7 / ADR-0020 の 6）: S3 も Google Drive も `Fractal/<ノートのフォルダ名>`
 *
 * 本物の AWS・Google には出ない: S3 は test/utils/fake-s3.ts（S3Client の send を差し替える）、Drive は test/utils/fake-drive.ts（DriveApi の
 * fetch）。provider の配線は本物の NotesEditorProvider を偽の vscode で開く（test/utils/notes-provider-host.ts — ダイアログの答えを試験が決める）。
 *
 * GDS-AC-3: そのノートの Fractal の S3 の置き場所（.fractal の sync.s3Location — spec 20261214-1335-sync-global-defaults の 2026-12-15 の改め: 前の
 *           共通の設定 fractal.s3Bucket は無い）から `<置き場所>/Fractal/<ノート>` を、同期先の無い note にだけ出す（保存したパスは動かさない・保存は「保存」のボタン）。`Fractal/` の下の一覧（S3 = Delimiter・Drive = Fractal の印）から
 *           選んで、新しいノート（もうある中身の無いフォルダでもよい）に受け取り、同期先を書いて開く（このコンピューターにもうあればそれを開く。
 *           Tools タブから開いて作ったばかりの空の note に受け取る道は 2026-12-14 の決定で外した）。同期をはじめる同期先に同じ名前のノートがもうあって、この note の基準が無く、note がその同期先を持っていなければ、
 *           勝手に混ぜずに聞く — 同じノート → 同期（作ったばかりの空の note なら受け取る）/ 別のノート → `<名前>-2`。S3 と Drive で同じ
 */
import { test, expect } from '@playwright/test';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { S3Client } from '@aws-sdk/client-s3';
import { FakeS3 } from '../utils/fake-s3';
import { FakeDrive } from '../utils/fake-drive';
import { makeProviderHost, type FakePanel, type Msg } from '../utils/notes-provider-host';
import {
    normalizeS3BucketSetting, normalizeS3BucketPath, defaultS3BucketPath, fractalS3Location, fractalS3Root, fractalS3Prefix, fractalS3BucketPath,
    needsSameNameQuestion, isFreshNoteFolder, isEmptyFolder, freeNoteFolderName,
} from '../../src/note-sync-layout';
import { s3Sync, listS3NoteNames, s3LocationHasObjects, s3SyncBaseEstablished, type S3SyncConfig } from '../../src/notes-s3-sync';
import { DriveApi } from '../../src/gdrive-api';
import { GDriveSyncRemote } from '../../src/gdrive-sync-remote';
import { createDriveNoteFolder } from '../../src/gdrive-layout';
import { gdriveSyncBaseEstablished } from '../../src/notes-gdrive-sync';
import { syncNoteWithRemote } from '../../src/sync-operations';
import { buildSettingsSchema, findField } from '../../electron/src/main/settings-schema';
import { initLocale, t } from '../../src/i18n/messages';

const ROOT = path.resolve(__dirname, '../..');
const NOW = (): Date => new Date(2026, 11, 14, 15, 30, 0);
const CLIENT_ID = 'own-client.apps.googleusercontent.com';

// 本物の AWS に出ない番人: 偽の S3 は自分の send を持つ。それ以外の S3Client が送ろうとしたら落とす（provider の試験だけ偽の S3 へ向ける）
const realSend = S3Client.prototype.send;
const guardSend = () => { throw new Error('a real AWS call was attempted in a unit test'); };
const tmpRoots: string[] = [];
function mkTmp(tag: string): string {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), `gdlayout-${tag}-`));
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

function put(file: string, content: string | Buffer): void {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, content);
}
const readJson = (file: string) => JSON.parse(fs.readFileSync(file, 'utf8'));
const ledgerOf = (note: string) => readJson(path.join(note, 'outline.note'));

/** Fractal が作る空の .out（NotesFileManager.createFile と同じ 1 行目だけ） */
function emptyOut(title: string): string {
    return JSON.stringify({ title, rootIds: ['n1'], nodes: { n1: { id: 'n1', parentId: null, children: [], text: '', tags: [], isPage: false, pageId: null, collapsed: false, checked: null, subtext: '', images: [], filePath: null } } }, null, 2);
}

/** ほかの端末（A）の note: 目次に orders.out（中身あり）と memo.md */
function makeOtherNote(tag: string): string {
    const note = path.join(mkTmp(tag), 'shop');
    put(path.join(note, 'orders.out'), JSON.stringify({ title: 'Orders', rootIds: ['r1'], nodes: { r1: { id: 'r1', parentId: null, children: [], text: 'A-001 from A', tags: [], isPage: false, pageId: null, collapsed: false, checked: null, subtext: '', images: [], filePath: null } } }, null, 2));
    put(path.join(note, 'memo.md'), '# Memo\n\nfrom A\n');
    put(path.join(note, 'outline.note'), JSON.stringify({
        version: 1, rootIds: ['orders', 'memo'],
        items: { orders: { type: 'file', id: 'orders', title: 'Orders' }, memo: { type: 'file', id: 'memo', ext: 'md', title: 'Memo' } },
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

/** 手動の同期が終わった（終わり・失敗・取り消し）notesS3Progress */
async function waitDone(fp: FakePanel, from: number): Promise<Msg> {
    let done: Msg | undefined;
    await expect.poll(() => {
        done = fp.posted.slice(from).find((m) => m.type === 'notesS3Progress' && (m.phase === 'complete' || m.phase === 'error' || m.phase === 'cancelled'));
        return !!done;
    }, { timeout: 15_000 }).toBe(true);
    return done!;
}

/** 本物の provider を偽の vscode で開く（HOME を一時フォルダに — 同期の基準 ~/.fractal/sync-base もそこ） */
async function withProvider(config: Record<string, unknown>, run: (x: { h: any; provider: any; home: string }) => Promise<void>): Promise<void> {
    const prevHome = process.env.HOME;
    const home = mkTmp('home');
    process.env.HOME = home;
    const h = makeProviderHost(config, mkTmp('trash'), mkTmp('storage'));
    // spec 20261216-0102 D9: この PC から初めて送る行き先の確かめには「送る」と答える（確かめそのものは mcp-notes-folder の MRP-AC-4 が試す）
    h.answers.firstSend = true;
    try {
        const { NotesEditorProvider } = h.load('../../src/notesEditorProvider');
        const provider = new NotesEditorProvider(h.context);
        await run({ h, provider, home });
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

/**
 * そのノートの Fractal の S3 の置き場所（spec 20261214-1335-sync-global-defaults の 2026-12-15 の改め — ユーザーの決定: S3 の置き場所は Fractal の
 * sync.s3Location だけ。前の共通の設定 fractal.s3Bucket は無い）。provider の差し替え口に、その Fractal の設定（同期は無効のまま）を渡す
 */
function useFractalS3Location(provider: any, s3Location: string): void {
    const fractal = { enabled: false, target: 's3', autoSync: false, delaySeconds: 30, s3Location, fractal: { file: path.join(os.tmpdir(), 'work.fractal'), name: 'work' } };
    provider.setGlobalSyncResolver(() => fractal);
    provider.setFractalSyncResolver(() => fractal);
}

/** 偽の Notes の一覧（登録した note・新しいノートのフォルダ — 置き場所と名前のダイアログの代わり） */
function fakeFolderTree(parent: string, registered: string[] = []) {
    const calls: Msg[] = [];
    return {
        calls,
        registered,
        refresh: () => undefined,
        getFolders: () => registered.slice(),
        getAllFolders: () => registered.slice(),
        getRegistryStates: () => [{}],
        newNoteFolder: async (o: Msg) => {
            calls.push(o);
            const p = path.join(parent, o.defaultName);
            fs.mkdirSync(p, { recursive: true });
            registered.push(p);
            return p;
        },
    };
}

/** Drive にログインした provider（SecretStorage にログインの情報・偽の token の端点・偽の Drive） */
async function signInDrive(h: any, provider: any, drive: FakeDrive): Promise<void> {
    const { GoogleDriveAccount } = h.load('../../src/gdrive-account');
    h.secretMap.set('fractal.googleDrive.signIn', JSON.stringify({ v: 1, clientId: CLIENT_ID, refreshToken: 'refresh-1', scope: 'https://www.googleapis.com/auth/drive.file' }));
    const tokenFetch = async () => new Response(JSON.stringify({ access_token: drive.token, expires_in: 3600, token_type: 'Bearer' }), { status: 200, headers: { 'content-type': 'application/json' } });
    provider.setGoogleDriveAccount(new GoogleDriveAccount(h.context, { oauth: { endpoints: { tokenUrl: 'https://oauth2.example.test/token' }, fetch: tokenFetch }, driveFetch: drive.fetch }));
}

const driveApi = (drive: FakeDrive) => new DriveApi({ auth: { token: async () => drive.token }, fetch: drive.fetch, sleep: async () => undefined, random: () => 0 });

/** ほかの端末（A）が Drive の Fractal/shop に同期してある */
async function otherMachineOnDrive(drive: FakeDrive) {
    const folder = await createDriveNoteFolder(driveApi(drive), 'shop');
    const a = makeOtherNote('drive-a');
    await syncNoteWithRemote(new GDriveSyncRemote({ api: driveApi(drive), folderId: folder.id }), a, () => undefined, { baseRoot: mkTmp('base-a'), now: NOW });
    return { folder, a };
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

test.describe('GDS-AC-3 置き場所の決まり（S3・Drive に共通 — note-sync-layout.ts）', () => {
    test('GDS-AC-3 S3: 既定のバケット（バケット / バケット/prefix — s3:// と前後の / は外す）から <バケット>/Fractal/<ノートのフォルダ名>。使えない値・名前では出さない。同じ名前を聞くのは …/Fractal/<名前> の形だけ。空いている名前は <名前>-2…', () => {
        expect(normalizeS3BucketSetting('my-bucket')).toBe('my-bucket');
        expect(normalizeS3BucketSetting('  s3://my-bucket/ ')).toBe('my-bucket');
        expect(normalizeS3BucketSetting('my-bucket/team/')).toBe('my-bucket/team');
        for (const bad of ['', 'My Bucket', 'ab', 'my-bucket//x', 'my-bucket/../x', 'my\\bucket', 'UPPER', 42, null, undefined]) {
            expect(normalizeS3BucketSetting(bad), String(bad)).toBe('');
        }
        expect(defaultS3BucketPath('my-bucket', '/Users/me/notes/shop')).toBe('my-bucket/Fractal/shop');
        expect(defaultS3BucketPath('s3://my-bucket/team/', '/Users/me/notes/shop/')).toBe('my-bucket/team/Fractal/shop');
        expect(defaultS3BucketPath('', '/Users/me/notes/shop')).toBe('');
        expect(fractalS3Location('my-bucket/Fractal/shop')).toEqual({ bucket: 'my-bucket', rootPrefix: '', name: 'shop' });
        expect(fractalS3Location('s3://my-bucket/team/Fractal/shop/')).toEqual({ bucket: 'my-bucket', rootPrefix: 'team/', name: 'shop' });
        for (const other of ['my-bucket/notes-backup', 'my-bucket/Fractal', 'my-bucket', 'my-bucket/Fractal/a/b', 'my-bucket//Fractal/x']) {
            expect(fractalS3Location(other), other).toBeNull();
        }
        const loc = fractalS3Location('my-bucket/team/Fractal/shop')!;
        expect(fractalS3Prefix(loc)).toBe('team/Fractal/');
        expect(fractalS3BucketPath(loc, 'shop-2')).toBe('my-bucket/team/Fractal/shop-2');
        expect(fractalS3Root('my-bucket/team')).toEqual({ bucket: 'my-bucket', rootPrefix: 'team/', uri: 's3://my-bucket/team/Fractal/' });
        expect(fractalS3Root('')).toBeNull();
        expect(normalizeS3BucketPath('s3://b1x/Fractal/shop/')).toBe('b1x/Fractal/shop');
        expect(freeNoteFolderName('shop', ['shop', 'shop-2'])).toBe('shop-3');
        expect(freeNoteFolderName('shop', ['cafe'])).toBe('shop');
        // 聞くのは: 基準が無い・同期先にもう中身がある — の 2 つがそろったとき（note がその同期先を outline.note に持っていても聞く — 2026-12-14 の
        // レビュー: 既定のパスを「保存」しただけの別のノートを、基準の無い同期で混ぜていた）
        expect(needsSameNameQuestion({ established: false, remoteHasNote: true })).toBe(true);
        expect(needsSameNameQuestion({ established: true, remoteHasNote: true })).toBe(false);
        expect(needsSameNameQuestion({ established: false, remoteHasNote: false })).toBe(false);
    });

    test('GDS-AC-3 作ったばかりで中身の無い note（Fractal の骨組みの outline.note と空の .out だけ）か — md・画像・書いた .out・フォルダの項目・ページがあれば違う。中身の無いフォルダ', () => {
        const empty = mkTmp('fresh-empty');
        expect(isFreshNoteFolder(empty)).toBe(true);
        expect(isEmptyFolder(empty)).toBe(true);
        put(path.join(empty, '.DS_Store'), 'x');
        expect(isEmptyFolder(empty)).toBe(true);
        const fresh = path.join(mkTmp('fresh'), 'shop');
        put(path.join(fresh, 'd1.out'), emptyOut('default'));
        put(path.join(fresh, 'outline.note'), JSON.stringify({ version: 1, rootIds: ['d1'], items: { d1: { type: 'file', id: 'd1', title: 'default' } }, panelWidth: 240 }));
        fs.mkdirSync(path.join(fresh, 'images'));
        expect(isFreshNoteFolder(fresh)).toBe(true);
        expect(isEmptyFolder(fresh)).toBe(false);
        // 書いた .out・md・画像・フォルダの項目・ページのファイル — どれか 1 つで「中身あり」
        const variants: Array<(dir: string) => void> = [
            (d) => put(path.join(d, 'd1.out'), emptyOut('default').replace('"text": ""', '"text": "hello"')),
            (d) => put(path.join(d, 'memo.md'), '# Memo\n'),
            (d) => put(path.join(d, 'images', 'a.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47])),
            (d) => put(path.join(d, 'outline.note'), JSON.stringify({ version: 1, rootIds: ['f1'], items: { f1: { type: 'folder', id: 'f1', title: 'F', childIds: [] } } })),
            (d) => put(path.join(d, 'd1', 'page.md'), 'page'),
        ];
        for (const [i, change] of variants.entries()) {
            const copy = path.join(mkTmp(`fresh-${i}`), 'shop');
            fs.cpSync(fresh, copy, { recursive: true });
            change(copy);
            expect(isFreshNoteFolder(copy), `variant ${i}`).toBe(false);
        }
        expect(isFreshNoteFolder(path.join(fresh, 'missing'))).toBe(false);
    });

    test('GDS-AC-3 S3 の Fractal/ の下のノートの一覧（Delimiter — ページをたどる。ほかの場所・Fractal/ の直下のファイルは入れない）と、同期先にもう何かあるか（ゴミ箱も数える）', async () => {
        const fake = new FakeS3();
        fake.putText('Fractal/shop/outline.note', '{}');
        fake.putText('Fractal/shop/memo.md', '# m');
        fake.putText('Fractal/cafe/.fractal-trash/2026-12-01/old.md', 'old');
        fake.putText('Fractal/readme.txt', 'not a note');
        fake.putText('other/x/outline.note', '{}');
        fake.putText('team/Fractal/lab/outline.note', '{}');
        for (let i = 0; i < 1005; i++) fake.putText(`Fractal/n${String(i).padStart(4, '0')}/a.md`, 'x');
        const names = await listS3NoteNames(fake.client, { bucket: 'test-bucket', rootPrefix: '' });
        expect(names.length).toBe(1007);
        expect(names.slice(0, 3)).toEqual(['cafe', 'n0000', 'n0001']);
        expect(names[names.length - 1]).toBe('shop');
        expect(names).not.toContain('readme.txt');
        expect(fake.callsOf('ListObjectsV2Command').filter((c) => c.input.Delimiter === '/').length).toBeGreaterThan(1);   // 2 ページ以上
        expect(await listS3NoteNames(fake.client, { bucket: 'test-bucket', rootPrefix: 'team/' })).toEqual(['lab']);
        expect(await s3LocationHasObjects(fake.client, 'test-bucket/Fractal/shop')).toBe(true);
        expect(await s3LocationHasObjects(fake.client, 'test-bucket/Fractal/cafe')).toBe(true);    // ゴミ箱だけでも — 迷ったら聞く
        expect(await s3LocationHasObjects(fake.client, 'test-bucket/Fractal/sho')).toBe(false);    // 同じ頭の別の名前は数えない
        expect(await s3LocationHasObjects(fake.client, 'test-bucket/Fractal/none')).toBe(false);
    });

    test('GDS-AC-3 共通の設定 fractal.s3Bucket は無い（spec 20261214-1335-sync-global-defaults の 2026-12-15 の改め — S3 の置き場所は Fractal の設定だけ）: VS Code の設定（package.json・7 つの言語の文）にも、デスクトップ版の設定の画面（AWS のところ）にも出ない', () => {
        const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
        const props = Object.assign({}, ...pkg.contributes.configuration.map((c: Msg) => c.properties));
        expect(Object.keys(props)).not.toContain('fractal.s3Bucket');
        for (const nls of ['package.nls.json', 'package.nls.ja.json', 'package.nls.es.json', 'package.nls.fr.json', 'package.nls.ko.json', 'package.nls.zh-cn.json', 'package.nls.zh-tw.json']) {
            const o = JSON.parse(fs.readFileSync(path.join(ROOT, nls), 'utf8'));
            expect(Object.keys(o).filter((k) => k.startsWith('config.s3Bucket.')), nls).toEqual([]);
            expect(JSON.stringify(o), nls).not.toContain('fractal.s3Bucket');   // ほかの設定の説明でも言わない
        }
        const ja = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.nls.ja.json'), 'utf8'));
        const en = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.nls.json'), 'utf8'));
        const sections = buildSettingsSchema(pkg, ja, en);
        expect(findField(sections, 's3Bucket')).toBeUndefined();
        expect(sections.find((x) => x.title === 'AWS（S3 同期・翻訳）')!.fields.map((f) => f.key)).toEqual(['awsAccessKeyId', 'awsSecretAccessKey', 'awsRegion', 'translateTerminology']);
    });
});

test.describe('GDS-AC-3 provider: S3 の既定の同期先・同じ名前のノート', () => {
    test('GDS-AC-3 Tools タブの S3 の状態に既定の同期先（<その Fractal の S3 の置き場所>/Fractal/<ノートのフォルダ名>）を出す。保存したパスはそのまま（置き場所を決めても動かさない・書き換えない）。その Fractal に置き場所が無い・どの Fractal にも入っていなければ既定は無い（前の共通の設定 fractal.s3Bucket を入れていても使わない — 2026-12-15 の改め）', async () => {
        await withProvider({}, async ({ h, provider }) => {
            useFractalS3Location(provider, 'test-bucket');
            const fresh = path.join(mkTmp('status-a'), 'shop');
            fs.mkdirSync(fresh, { recursive: true });
            const fpA: FakePanel = h.queuePanel();
            await provider.openNotesFolder(fresh);
            await fpA.send({ type: 'notesS3GetStatus' });
            expect(lastOf(fpA, 'notesS3Status')).toMatchObject({ bucketPath: '', defaultBucketPath: 'test-bucket/Fractal/shop', hasCredentials: true });

            const old = path.join(mkTmp('status-b'), 'shop');
            put(path.join(old, 'outline.note'), JSON.stringify({ version: 1, rootIds: [], items: {}, s3BucketPath: 'test-bucket/notes-backup' }, null, 2));
            const fpB: FakePanel = h.queuePanel();
            await provider.openNotesFolder(old);
            await fpB.send({ type: 'notesS3GetStatus' });
            expect(lastOf(fpB, 'notesS3Status')).toMatchObject({ bucketPath: 'test-bucket/notes-backup', defaultBucketPath: 'test-bucket/Fractal/shop' });
            expect(ledgerOf(old).s3BucketPath).toBe('test-bucket/notes-backup');
            // その Fractal に置き場所が無い — 既定は無い（手で入れる）
            useFractalS3Location(provider, '');
            await fpA.send({ type: 'notesS3GetStatus' });
            expect(lastOf(fpA, 'notesS3Status')).toMatchObject({ bucketPath: '', defaultBucketPath: '' });
        });
        // どの Fractal にも入っていないノート（差し替え口の無い provider — File > Open Note Folder で開いたものなど）: 前の共通の設定を入れていても既定は無い
        await withProvider({ s3Bucket: 'test-bucket' }, async ({ h, provider }) => {
            const loose = path.join(mkTmp('status-c'), 'shop');
            fs.mkdirSync(loose, { recursive: true });
            const fp: FakePanel = h.queuePanel();
            await provider.openNotesFolder(loose);
            await fp.send({ type: 'notesS3GetStatus' });
            expect(lastOf(fp, 'notesS3Status')).toMatchObject({ bucketPath: '', defaultBucketPath: '' });
        });
    });

    test('GDS-AC-3 S3 の Fractal/<名前> に同じ名前のノートがもうあり、この note の基準が無く、note がそのパスを持っていなければ、同期の前に聞く — 別のノートなら空いている <名前>-N で同期し（入力欄もそのパス — 保存はしない）、もとのノートには触らない', async () => {
        const fake = new FakeS3();
        const a = makeOtherNote('s3-a');
        await s3Sync(s3Config('test-bucket/Fractal/shop', a), () => undefined, { s3: fake.client, baseRoot: mkTmp('base-a'), now: NOW });
        fake.putText('Fractal/shop-2/outline.note', '{}');
        const before = s3Snapshot(fake, 'Fractal/shop/');
        await withProvider({}, async ({ h, provider }) => {
            routeS3(fake);
            const b = path.join(mkTmp('s3-b'), 'shop');
            put(path.join(b, 'mine.md'), '# Mine\n');
            const fp: FakePanel = h.queuePanel();
            await provider.openNotesFolder(b);
            answerSameName(h, 'different');
            const n0 = fp.posted.length;
            await fp.send({ type: 'notesS3Sync', bucketPath: 'test-bucket/Fractal/shop' });
            expect((await waitDone(fp, n0)).phase).toBe('complete');
            const qs = sameNameQuestions(h);
            expect(qs.length).toBe(1);
            expect(qs[0].text).toBe(t('syncSameNameS3').replace('{name}', 'shop').replace('{location}', 's3://test-bucket/Fractal/shop/'));
            expect(qs[0].items).toEqual([t('syncSameNameSame'), t('syncSameNameDifferent').replace('{next}', 'shop-3')]);
            expect(fp.posted.slice(n0).find((m) => m.type === 'notesS3UseBucketPath')).toEqual({ type: 'notesS3UseBucketPath', bucketPath: 'test-bucket/Fractal/shop-3' });
            expect(fake.text('Fractal/shop-3/mine.md')).toBe('# Mine\n');
            expect(s3Snapshot(fake, 'Fractal/shop/')).toEqual(before);          // もとのノート（ほかの端末の shop）は触らない
            expect(ledgerOf(b).s3BucketPath).toBeUndefined();                     // 保存は「保存」のボタン（ADR-0017）
            expect(fs.existsSync(path.join(b, 'memo.md'))).toBe(false);          // A のファイルは受け取らない
            // 次の同期は基準があるので聞かない
            const n1 = fp.posted.length;
            await fp.send({ type: 'notesS3Sync', bucketPath: 'test-bucket/Fractal/shop-3' });
            expect((await waitDone(fp, n1)).phase).toBe('complete');
            expect(sameNameQuestions(h).length).toBe(1);
        });
    });

    test('GDS-AC-3 S3: 同じノートなら、それと同期する（中身のある note — 基準を空のまま「同期した」にして混ぜる: 両方のファイルを写し、消さない）。閉じたら何もしない', async () => {
        const fake = new FakeS3();
        const a = makeOtherNote('s3-same-a');
        await s3Sync(s3Config('test-bucket/Fractal/shop', a), () => undefined, { s3: fake.client, baseRoot: mkTmp('base-a'), now: NOW });
        await withProvider({}, async ({ h, provider }) => {
            routeS3(fake);
            const b = path.join(mkTmp('s3-same-b'), 'shop');
            put(path.join(b, 'mine.md'), '# Mine\n');
            const fp: FakePanel = h.queuePanel();
            await provider.openNotesFolder(b);
            // 閉じた（答えない）— 何もしない（取り消し）
            answerSameName(h, 'cancel');
            const n0 = fp.posted.length;
            await fp.send({ type: 'notesS3Sync', bucketPath: 'test-bucket/Fractal/shop' });
            expect((await waitDone(fp, n0)).phase).toBe('cancelled');
            expect(fake.text('Fractal/shop/mine.md')).toBeUndefined();
            expect(fs.existsSync(path.join(b, 'memo.md'))).toBe(false);
            // 同じノート
            answerSameName(h, 'same');
            const n1 = fp.posted.length;
            await fp.send({ type: 'notesS3Sync', bucketPath: 'test-bucket/Fractal/shop' });
            expect((await waitDone(fp, n1)).phase).toBe('complete');
            expect(sameNameQuestions(h).length).toBe(2);
            expect(fake.text('Fractal/shop/mine.md')).toBe('# Mine\n');
            expect(fs.readFileSync(path.join(b, 'memo.md'), 'utf8')).toBe('# Memo\n\nfrom A\n');
            expect(fake.text('Fractal/shop/memo.md')).toBe('# Memo\n\nfrom A\n');
            expect(s3SyncBaseEstablished(b, 'test-bucket/Fractal/shop')).toBe(true);
        });
    });

    test('GDS-AC-3 S3: 作ったばかりで中身の無い note が「同じノート」なら、骨組みで上書きせずに受け取り（Local Delete & Download）、同期先をそのパスにする（基準もできる）', async () => {
        const fake = new FakeS3();
        const a = makeOtherNote('s3-fresh-a');
        await s3Sync(s3Config('test-bucket/Fractal/shop', a), () => undefined, { s3: fake.client, baseRoot: mkTmp('base-a'), now: NOW });
        const remoteLedger = fake.text('Fractal/shop/outline.note');
        await withProvider({}, async ({ h, provider }) => {
            routeS3(fake);
            const b = path.join(mkTmp('s3-fresh-b'), 'shop');
            fs.mkdirSync(b, { recursive: true });
            const fp: FakePanel = h.queuePanel();
            const reopened: FakePanel = h.queuePanel();   // 受け取ったあと開き直す
            await provider.openNotesFolder(b);
            expect(isFreshNoteFolder(b)).toBe(true);    // 開いた — Fractal が骨組み（outline.note と空の .out）を作った
            answerSameName(h, 'same');
            const n0 = fp.posted.length;
            await fp.send({ type: 'notesS3Sync', bucketPath: 'test-bucket/Fractal/shop' });
            expect((await waitDone(fp, n0)).phase).toBe('complete');
            const q = sameNameQuestions(h)[0];
            expect(q.options.detail).toBe(t('syncSameNameDetailFresh').replace('{next}', 'shop-2'));
            await expect.poll(() => reopened.posted.length, { timeout: 10_000 }).toBeGreaterThan(0);
            expect(fs.readFileSync(path.join(b, 'memo.md'), 'utf8')).toBe('# Memo\n\nfrom A\n');
            expect(readJson(path.join(b, 'orders.out')).nodes.r1.text).toBe('A-001 from A');
            expect(ledgerOf(b).rootIds).toEqual(['orders', 'memo']);
            expect(ledgerOf(b).s3BucketPath).toBe('test-bucket/Fractal/shop');
            expect(fake.text('Fractal/shop/outline.note')).toBe(remoteLedger);   // 骨組みで上書きしていない
            expect(s3SyncBaseEstablished(b, 'test-bucket/Fractal/shop')).toBe(true);
        });
    });

    test('GDS-AC-3 S3: 聞かないとき — 自分で付けたパス（Fractal/ の形でない）・同期先が空（note がそのパスを持っているだけでは聞かないことにしない — 下の試験）', async () => {
        const fake = new FakeS3();
        const a = makeOtherNote('s3-noq-a');
        await s3Sync(s3Config('test-bucket/Fractal/shop', a), () => undefined, { s3: fake.client, baseRoot: mkTmp('base-a1'), now: NOW });
        await s3Sync(s3Config('test-bucket/backup', a), () => undefined, { s3: fake.client, baseRoot: mkTmp('base-a2'), now: NOW });
        await withProvider({}, async ({ h, provider }) => {
            routeS3(fake);
            answerSameName(h, 'different');
            const cases: Array<{ tag: string; ledger?: Msg; bucketPath: string }> = [
                { tag: 'custom', bucketPath: 'test-bucket/backup' },
                { tag: 'empty-remote', bucketPath: 'test-bucket/Fractal/brand-new' },
            ];
            for (const c of cases) {
                const note = path.join(mkTmp(`s3-noq-${c.tag}`), 'shop');
                put(path.join(note, 'mine.md'), `# ${c.tag}\n`);
                if (c.ledger) put(path.join(note, 'outline.note'), JSON.stringify(c.ledger, null, 2));
                const fp: FakePanel = h.queuePanel();
                await provider.openNotesFolder(note);
                const n0 = fp.posted.length;
                await fp.send({ type: 'notesS3Sync', bucketPath: c.bucketPath });
                expect((await waitDone(fp, n0)).phase, c.tag).toBe('complete');
                expect(sameNameQuestions(h).length, c.tag).toBe(0);
                expect(fp.posted.some((m) => m.type === 'notesS3UseBucketPath'), c.tag).toBe(false);
            }
        });
    });
});

test.describe('GDS-AC-3 provider: Google Drive の同期をはじめる（Fractal/<ノート> を作る・同じ名前のノート）', () => {
    test('GDS-AC-3 Drive: 同じ名前のノートが無ければ Fractal/<ノートのフォルダ名> を作って同期先にし（outline.note — すぐ）、同期する。聞かない', async () => {
        const drive = new FakeDrive();
        await withProvider({ 'googleDrive.clientId': CLIENT_ID }, async ({ h, provider }) => {
            await signInDrive(h, provider, drive);
            const note = path.join(mkTmp('gd-new'), 'cafe');
            put(path.join(note, 'menu.md'), '# Menu\n');
            const fp: FakePanel = h.queuePanel();
            await provider.openNotesFolder(note);
            answerSameName(h, 'different');
            const n0 = fp.posted.length;
            await fp.send({ type: 'notesGDriveStart' });
            expect((await waitDone(fp, n0)).phase).toBe('complete');
            expect(sameNameQuestions(h).length).toBe(0);
            const folder = ledgerOf(note).googleDriveFolder;
            expect(folder.name).toBe('cafe');
            expect(drive.text(drive.find(folder.id, 'menu.md')!.id)).toBe('# Menu\n');
            expect(gdriveSyncBaseEstablished(note, folder.id)).toBe(true);
            expect(fp.posted.slice(n0).filter((m) => m.type === 'notesGDriveStatus').pop()?.folder).toEqual({ id: folder.id, name: 'cafe' });
        });
    });

    test('GDS-AC-3 Drive: 同じ名前のノートがあって基準が無ければ聞く — 別のノートなら空いている <名前>-2 を作って同期し、もとのノートには触らない', async () => {
        const drive = new FakeDrive();
        const { folder: theirs } = await otherMachineOnDrive(drive);
        const before = drive.tree(theirs.id);
        await withProvider({ 'googleDrive.clientId': CLIENT_ID }, async ({ h, provider }) => {
            await signInDrive(h, provider, drive);
            const b = path.join(mkTmp('gd-diff-b'), 'shop');
            put(path.join(b, 'mine.md'), '# Mine\n');
            const fp: FakePanel = h.queuePanel();
            await provider.openNotesFolder(b);
            answerSameName(h, 'different');
            const n0 = fp.posted.length;
            await fp.send({ type: 'notesGDriveStart' });
            expect((await waitDone(fp, n0)).phase).toBe('complete');
            const qs = sameNameQuestions(h);
            expect(qs.length).toBe(1);
            expect(qs[0].text).toBe(t('syncSameNameGDrive').replace('{name}', 'shop'));
            expect(qs[0].items[1]).toBe(t('syncSameNameDifferent').replace('{next}', 'shop-2'));
            const mine = ledgerOf(b).googleDriveFolder;
            expect(mine.name).toBe('shop-2');
            expect(mine.id).not.toBe(theirs.id);
            expect(drive.text(drive.find(mine.id, 'mine.md')!.id)).toBe('# Mine\n');
            expect(drive.tree(theirs.id)).toEqual(before);
            expect(fs.existsSync(path.join(b, 'memo.md'))).toBe(false);
        });
    });

    test('GDS-AC-3 Drive: 同じノートなら、そのフォルダと同期する（中身のある note）— フォルダは最後まで同期できてから outline.note に書く（先に書いた outline.note を最初の同期でいちばん新しくして相手へ送らない）', async () => {
        const drive = new FakeDrive();
        const { folder: theirs } = await otherMachineOnDrive(drive);
        // ほかの端末の outline.note は古い（このあと手元で開いた note の outline.note が新しい — 最初の同期は新しいほうで写す）
        const ledgerOnDrive = drive.find(theirs.id, 'outline.note')!;
        ledgerOnDrive.modifiedTime = '2020-01-01T00:00:00.000Z';
        for (const r of ledgerOnDrive.revisions) r.modifiedTime = '2020-01-01T00:00:00.000Z';
        await withProvider({ 'googleDrive.clientId': CLIENT_ID }, async ({ h, provider }) => {
            await signInDrive(h, provider, drive);
            const b = path.join(mkTmp('gd-same-b'), 'shop');
            put(path.join(b, 'mine.md'), '# Mine\n');
            const fp: FakePanel = h.queuePanel();
            await provider.openNotesFolder(b);
            answerSameName(h, 'same');
            const n0 = fp.posted.length;
            await fp.send({ type: 'notesGDriveStart' });
            expect((await waitDone(fp, n0)).phase).toBe('complete');
            expect(sameNameQuestions(h).length).toBe(1);
            // 両方のファイル（基準の無い最初の同期 — 写すだけ・消さない）
            expect(drive.text(drive.find(theirs.id, 'mine.md')!.id)).toBe('# Mine\n');
            expect(fs.readFileSync(path.join(b, 'memo.md'), 'utf8')).toBe('# Memo\n\nfrom A\n');
            // 同期先は最後まで同期してから書いた: Drive へ送った outline.note にはまだ無く、手元の outline.note にはある
            expect(drive.text(drive.find(theirs.id, 'outline.note')!.id)).not.toContain('googleDriveFolder');
            await expect.poll(() => ledgerOf(b).googleDriveFolder, { timeout: 5_000 }).toEqual({ id: theirs.id, name: 'shop' });
            expect(gdriveSyncBaseEstablished(b, theirs.id)).toBe(true);
            await expect.poll(() => fp.posted.filter((m) => m.type === 'notesGDriveStatus').pop()?.folder, { timeout: 5_000 }).toEqual({ id: theirs.id, name: 'shop' });
            // 前に同期した（基準がある）同じ名前のフォルダは聞かずに使う — Drive をやめてもう一度はじめる
            await fp.send({ type: 'notesGDriveUnlink' });
            const n1 = fp.posted.length;
            await fp.send({ type: 'notesGDriveStart' });
            expect((await waitDone(fp, n1)).phase).toBe('complete');
            expect(sameNameQuestions(h).length).toBe(1);
            expect(ledgerOf(b).googleDriveFolder).toEqual({ id: theirs.id, name: 'shop' });
        });
    });

    test('GDS-AC-3 Drive: 作ったばかりで中身の無い note が「同じノート」なら受け取り（Local Delete & Download）、そのフォルダを同期先にする', async () => {
        const drive = new FakeDrive();
        const { folder: theirs } = await otherMachineOnDrive(drive);
        const remoteLedger = drive.text(drive.find(theirs.id, 'outline.note')!.id);
        await withProvider({ 'googleDrive.clientId': CLIENT_ID }, async ({ h, provider }) => {
            await signInDrive(h, provider, drive);
            const b = path.join(mkTmp('gd-fresh-b'), 'shop');
            fs.mkdirSync(b, { recursive: true });
            const fp: FakePanel = h.queuePanel();
            const reopened: FakePanel = h.queuePanel();
            await provider.openNotesFolder(b);
            answerSameName(h, 'same');
            const n0 = fp.posted.length;
            await fp.send({ type: 'notesGDriveStart' });
            expect((await waitDone(fp, n0)).phase).toBe('complete');
            await expect.poll(() => reopened.posted.length, { timeout: 10_000 }).toBeGreaterThan(0);
            expect(fs.readFileSync(path.join(b, 'memo.md'), 'utf8')).toBe('# Memo\n\nfrom A\n');
            expect(ledgerOf(b).rootIds).toEqual(['orders', 'memo']);
            expect(ledgerOf(b).googleDriveFolder).toEqual({ id: theirs.id, name: 'shop' });
            expect(drive.text(drive.find(theirs.id, 'outline.note')!.id)).toBe(remoteLedger);
            expect(gdriveSyncBaseEstablished(b, theirs.id)).toBe(true);
        });
    });
});

test.describe('GDS-AC-3 provider: S3 / Google Drive にあるノートを開く（Fractal/ の下の一覧から選んで受け取る）', () => {
    test('GDS-AC-3 S3: その Fractal の S3 の置き場所の Fractal/ の下から選び、新しいノートに受け取って同期先を書き（基準もできる）開く。このコンピューターにもうあれば、それを開く', async () => {
        const fake = new FakeS3();
        const a = makeOtherNote('open-s3-a');
        await s3Sync(s3Config('test-bucket/Fractal/shop', a), () => undefined, { s3: fake.client, baseRoot: mkTmp('base-a'), now: NOW });
        fake.putText('Fractal/cafe/outline.note', '{}');
        await withProvider({}, async ({ h, provider }) => {
            routeS3(fake);
            const parent = mkTmp('open-s3-parent');
            const tree = fakeFolderTree(parent);
            provider.setFolderProvider(tree);
            useFractalS3Location(provider, 'test-bucket');
            h.answers.quickPick = (items: Msg[]) => items.find((i) => i.label === 'shop');
            const fp: FakePanel = h.queuePanel();
            await provider.openNoteFromRemote({ kind: 's3' });
            expect(h.quickPicks[0].items.map((i: Msg) => i.label)).toEqual(['cafe', 'shop']);
            expect(h.quickPicks[0].items[1].description).toBe('s3://test-bucket/Fractal/shop/');
            expect(tree.calls).toHaveLength(1);
            expect(tree.calls[0]).toMatchObject({ defaultName: 'shop', allowEmptyExisting: true });
            const note = path.join(parent, 'shop');
            expect(fs.readFileSync(path.join(note, 'memo.md'), 'utf8')).toBe('# Memo\n\nfrom A\n');
            expect(ledgerOf(note).s3BucketPath).toBe('test-bucket/Fractal/shop');
            expect(s3SyncBaseEstablished(note, 'test-bucket/Fractal/shop')).toBe(true);
            expect(fp.posted.length).toBeGreaterThan(0);   // 開いた
            expect(h.messages.filter((m: any) => m.level === 'error')).toEqual([]);

            // もう一度同じノートを選ぶ — このコンピューターにもうある（同じ同期先の登録した note）: それを開く（受け取り直さない）。閉じてから
            // 選ぶ（開いている note は開き直さずに前へ出すだけ）
            fp.dispose();
            h.answers.message = (_l: string, _text: string, _o: Msg | undefined, items: string[]) => (items.includes(t('openRemoteNoteOpenIt')) ? t('openRemoteNoteOpenIt') : undefined);
            const again: FakePanel = h.queuePanel();
            await provider.openNoteFromRemote({ kind: 's3' });
            expect(tree.calls).toHaveLength(1);
            expect(h.messages.some((m: any) => m.text === t('openRemoteNoteAlreadyHere').replace('{name}', 'shop').replace('{path}', note))).toBe(true);
            expect(again.posted.length).toBeGreaterThan(0);
        });
    });

    test('GDS-AC-3 S3: その Fractal に S3 の置き場所が無ければ一覧を出さず、Fractal の設定の画面（S3 の場所の欄）を開くかを聞く（2026-12-15 の改め — 前は共通の設定 fractal.s3Bucket を開いた。入れていても使わない）', async () => {
        await withProvider({ s3Bucket: 'test-bucket' }, async ({ h, provider }) => {
            h.answers.message = (_l: string, _text: string, _o: Msg | undefined, items: string[]) => items[0];
            await provider.openNoteFromRemote({ kind: 's3' });
            const warn = h.messages.find((m: any) => m.text === t('openRemoteNoteS3NoBucket'));
            expect(warn.items).toEqual([t('openRemoteNoteOpenFractalSettings')]);
            expect(h.commands).toContainEqual(['fractal.openFractalSettings', { focus: 's3Location' }]);
            expect(h.commands.some((c: unknown[]) => c[0] === 'workbench.action.openSettings')).toBe(false);
            expect(h.quickPicks).toHaveLength(0);
        });
    });

    test('GDS-AC-3 Drive: マイドライブの Fractal/ の下（Fractal の印のあるフォルダ）から選び、新しいノートに受け取って Drive のフォルダを同期先にする', async () => {
        const drive = new FakeDrive();
        const { folder: theirs } = await otherMachineOnDrive(drive);
        await withProvider({ 'googleDrive.clientId': CLIENT_ID }, async ({ h, provider }) => {
            await signInDrive(h, provider, drive);
            const parent = mkTmp('open-gd-parent');
            const tree = fakeFolderTree(parent);
            provider.setFolderProvider(tree);
            h.answers.quickPick = (items: Msg[]) => items.find((i) => i.label === 'shop');
            h.queuePanel();
            await provider.openNoteFromRemote({ kind: 'gdrive' });
            const note = path.join(parent, 'shop');
            expect(fs.readFileSync(path.join(note, 'memo.md'), 'utf8')).toBe('# Memo\n\nfrom A\n');
            expect(ledgerOf(note).googleDriveFolder).toEqual({ id: theirs.id, name: 'shop' });
            expect(gdriveSyncBaseEstablished(note, theirs.id)).toBe(true);
        });
    });
    // 2026-12-14 の決定（spec 20261214-1335-sync-global-defaults の見直し）: Tools タブの「S3 / Google Drive にあるノートを開く…」と、そこから開いた
    // ときだけの「このノートに受け取る」は外した（新しいノートとして受け取る・もうあれば開く、だけ）— その試験は外した（外したことの番人は
    // test/unit/sync-global-defaults.spec.ts の SGD-AC-4）
});

test.describe('GDS-AC-3 新しいノートのフォルダ（受け取る先 — NotesFolderProvider.newNoteFolder）', () => {
    test('GDS-AC-3 名前の既定は相手のノートの名前。もうある中身の無いフォルダは使い（登録は 1 回）、中身のあるフォルダは断る。新しいノート（New Note…）は今までどおり', async () => {
        const SRC_PREFIX = path.join(ROOT, 'src') + path.sep;
        const purge = () => { for (const k of Object.keys(require.cache)) { if (k.startsWith(SRC_PREFIX)) delete require.cache[k]; } };
        const answers = { openDialog: [] as string[], inputBox: [] as Array<(o: Msg) => string | undefined> };
        const shown = { error: [] as string[], inputValue: [] as unknown[] };
        class EventEmitter { private ls: any[] = []; event = (l: any) => { this.ls.push(l); return { dispose() { /* stub */ } }; }; fire(v: any) { this.ls.forEach((l) => l(v)); } }
        const stub = {
            EventEmitter, TreeItem: class { constructor(public label: string, public collapsibleState: number) { /* stub */ } },
            TreeItemCollapsibleState: { None: 0 }, ThemeIcon: class { constructor(public id: string) { /* stub */ } },
            DataTransferItem: class { constructor(public value: any) { /* stub */ } }, RelativePattern: class { constructor(public base: any, public pattern: string) { /* stub */ } },
            Uri: { file: (p: string) => ({ fsPath: p }) }, workspace: {},
            commands: { executeCommand: async () => undefined },
            window: {
                showOpenDialog: async () => { const a = answers.openDialog.shift(); return a === undefined ? undefined : [{ fsPath: a }]; },
                showInputBox: async (o: Msg) => {
                    shown.inputValue.push(o.value);
                    const f = answers.inputBox.shift();
                    const v = f ? f(o) : undefined;
                    if (v !== undefined && o.validateInput && o.validateInput(v)) return undefined;
                    return v;
                },
                showInformationMessage: async () => undefined, showWarningMessage: async () => undefined,
                showErrorMessage: async (m: string) => { shown.error.push(m); return undefined; },
            },
        };
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        const Module = require('module');
        const origLoad = Module._load;
        purge();
        Module._load = function (request: string, ...rest: unknown[]) { return request === 'vscode' ? stub : origLoad.call(this, request, ...rest); };
        try {
            // eslint-disable-next-line @typescript-eslint/no-var-requires
            const { NotesFolderProvider } = require('../../src/notesFolderProvider');
            const store = new Map<string, unknown>();
            const ctx = { globalState: { get: (k: string, d?: unknown) => (store.has(k) ? store.get(k) : d), update: async (k: string, v: unknown) => { store.set(k, v); } } };
            const provider = new NotesFolderProvider(ctx, path.join(mkTmp('nf-home'), '.fractal', 'default.fractal'));
            await provider.initialize();
            const parent = mkTmp('nf-parent');
            const emptyDir = path.join(parent, 'shop');
            fs.mkdirSync(emptyDir);
            put(path.join(emptyDir, '.DS_Store'), 'x');
            answers.openDialog.push(parent);
            answers.inputBox.push((o) => o.value);   // 既定の名前のまま
            const got = await provider.newNoteFolder({ defaultName: 'shop', allowEmptyExisting: true, notEmpty: (n: string) => `not empty: ${n}` });
            expect(shown.inputValue[0]).toBe('shop');
            expect(got).toBe(emptyDir);
            expect(provider.getFolders()).toEqual([emptyDir]);
            // もう一度（登録してある中身の無いフォルダ）— 足し直さない
            answers.openDialog.push(parent);
            answers.inputBox.push((o) => o.value);
            expect(await provider.newNoteFolder({ defaultName: 'shop', allowEmptyExisting: true })).toBe(emptyDir);
            expect(provider.getFolders()).toEqual([emptyDir]);
            // 中身のあるフォルダは断る（入力欄の確かめ）
            const full = path.join(parent, 'cafe');
            put(path.join(full, 'memo.md'), '# m');
            let problem: string | undefined;
            answers.openDialog.push(parent);
            answers.inputBox.push((o) => { problem = o.validateInput('cafe'); return 'cafe'; });
            expect(await provider.newNoteFolder({ defaultName: 'cafe', allowEmptyExisting: true, notEmpty: (n: string) => `not empty: ${n}` })).toBeUndefined();
            expect(problem).toBe('not empty: cafe');
            expect(provider.getFolders()).toEqual([emptyDir]);
            // New Note… は前と同じ: もうある名前は断り、無い名前で作る
            answers.openDialog.push(parent);
            answers.inputBox.push((o) => { problem = o.validateInput('shop'); return 'fresh'; });
            const made = await provider.newNote();
            expect(problem).toBe('"shop" already exists in this folder.');
            expect(made).toBe(path.join(parent, 'fresh'));
            expect(fs.statSync(made).isDirectory()).toBe(true);
            expect(provider.getFolders()).toEqual([emptyDir, made]);
        } finally {
            Module._load = origLoad;
            purge();
        }
    });
});

// ────────────────────────────────────────────────
// 2026-12-14 のレビュー（D7: 持っている同期先でも聞く・同じノートは混ぜる・作ったばかりの確かめ・別のノートの既定・開くが止まったとき・
// Drive の空のフォルダ・つなぎ直す・コマンドの名前）
// ────────────────────────────────────────────────

test.describe('GDS-AC-3 レビュー: 同じ名前のノート・作ったばかりの note・開くが止まったとき・つなぎ直す', () => {
    test('GDS-AC-3 S3: note が既定のパスを保存していても（出したパスで「保存」を押しただけ）、基準が無く相手に中身があれば聞く — 作ったばかりの note は受け取り、骨組みで相手の目次を上書きしない', async () => {
        const fake = new FakeS3();
        const a = makeOtherNote('claimed-a');
        await s3Sync(s3Config('test-bucket/Fractal/shop', a), () => undefined, { s3: fake.client, baseRoot: mkTmp('base-a'), now: NOW });
        const remoteLedger = fake.text('Fractal/shop/outline.note');
        await withProvider({}, async ({ h, provider }) => {
            routeS3(fake);
            const b = path.join(mkTmp('claimed-b'), 'shop');
            fs.mkdirSync(b, { recursive: true });
            const fp: FakePanel = h.queuePanel();
            const reopened: FakePanel = h.queuePanel();
            await provider.openNotesFolder(b);
            await fp.send({ type: 'notesS3SaveBucketPath', bucketPath: 'test-bucket/Fractal/shop' });
            expect(ledgerOf(b).s3BucketPath).toBe('test-bucket/Fractal/shop');
            answerSameName(h, 'same');
            const n0 = fp.posted.length;
            await fp.send({ type: 'notesS3Sync', bucketPath: 'test-bucket/Fractal/shop' });
            expect((await waitDone(fp, n0)).phase).toBe('complete');
            expect(sameNameQuestions(h).length).toBe(1);
            expect(sameNameQuestions(h)[0].options.detail).toBe(t('syncSameNameDetailFresh').replace('{next}', 'shop-2'));
            await expect.poll(() => reopened.posted.length, { timeout: 10_000 }).toBeGreaterThan(0);
            expect(fake.text('Fractal/shop/outline.note')).toBe(remoteLedger);    // 骨組みで上書きしていない
            expect(ledgerOf(b).rootIds).toEqual(['orders', 'memo']);
            expect(fs.readFileSync(path.join(b, 'memo.md'), 'utf8')).toBe('# Memo\n\nfrom A\n');
            expect(s3SyncBaseEstablished(b, 'test-bucket/Fractal/shop')).toBe(true);
        });
    });

    test('GDS-AC-3 S3: 中身のある note が「同じノート」なら、基準を空のまま「同期した」にして混ぜる — 両方で書いた同じ名前の md は両方の変更が残り、目次は両方の項目（新しいほうで上書きしない・何も消さない）', async () => {
        const fake = new FakeS3();
        const a = makeOtherNote('merge-a');
        await s3Sync(s3Config('test-bucket/Fractal/shop', a), () => undefined, { s3: fake.client, baseRoot: mkTmp('base-a'), now: NOW });
        await withProvider({}, async ({ h, provider }) => {
            routeS3(fake);
            const b = path.join(mkTmp('merge-b'), 'shop');
            put(path.join(b, 'memo.md'), '# Memo\n\nfrom B\n');
            put(path.join(b, 'mine.md'), '# Mine\n');
            put(path.join(b, 'outline.note'), JSON.stringify({
                version: 1, rootIds: ['memo', 'mine'],
                items: { memo: { type: 'file', id: 'memo', ext: 'md', title: 'Memo' }, mine: { type: 'file', id: 'mine', ext: 'md', title: 'Mine' } },
            }, null, 2));
            const fp: FakePanel = h.queuePanel();
            await provider.openNotesFolder(b);
            answerSameName(h, 'same');
            const n0 = fp.posted.length;
            await fp.send({ type: 'notesS3Sync', bucketPath: 'test-bucket/Fractal/shop' });
            expect((await waitDone(fp, n0)).phase).toBe('complete');
            expect(sameNameQuestions(h)[0].options.detail).toBe(t('syncSameNameDetail').replace('{next}', 'shop-2'));
            const memo = fs.readFileSync(path.join(b, 'memo.md'), 'utf8');
            expect(memo).toContain('from A');
            expect(memo).toContain('from B');
            expect(fake.text('Fractal/shop/memo.md')).toBe(memo);
            expect(Object.keys(JSON.parse(fake.text('Fractal/shop/outline.note')!).items)).toEqual(expect.arrayContaining(['orders', 'memo', 'mine']));
            expect(fs.existsSync(path.join(b, 'orders.out'))).toBe(true);
            expect(fake.text('Fractal/shop/mine.md')).toBe('# Mine\n');
            expect(s3SyncBaseEstablished(b, 'test-bucket/Fractal/shop')).toBe(true);
        });
    });

    test('GDS-AC-3 S3:「別のノート」— 保存したパスがほかの端末の別のノートの場所だったら、同期できたら <名前>-2 に書き換える。保存していなければ書き換えないが、ツール タブの既定の同期先はその <名前>-N（開き直しても）', async () => {
        const fake = new FakeS3();
        const a = makeOtherNote('diff-a');
        await s3Sync(s3Config('test-bucket/Fractal/shop', a), () => undefined, { s3: fake.client, baseRoot: mkTmp('base-a'), now: NOW });
        await withProvider({}, async ({ h, provider }) => {
            routeS3(fake);
            useFractalS3Location(provider, 'test-bucket');
            answerSameName(h, 'different');
            const b = path.join(mkTmp('diff-b'), 'shop');
            put(path.join(b, 'mine.md'), '# Mine\n');
            put(path.join(b, 'outline.note'), JSON.stringify({ version: 1, rootIds: [], items: {}, s3BucketPath: 'test-bucket/Fractal/shop' }, null, 2));
            const fp: FakePanel = h.queuePanel();
            await provider.openNotesFolder(b);
            const n0 = fp.posted.length;
            await fp.send({ type: 'notesS3Sync', bucketPath: 'test-bucket/Fractal/shop' });
            expect((await waitDone(fp, n0)).phase).toBe('complete');
            expect(sameNameQuestions(h).length).toBe(1);
            expect(fake.text('Fractal/shop-2/mine.md')).toBe('# Mine\n');
            expect(fake.text('Fractal/shop/mine.md')).toBeUndefined();
            await expect.poll(() => ledgerOf(b).s3BucketPath).toBe('test-bucket/Fractal/shop-2');
            // 保存していない note
            const c = path.join(mkTmp('diff-c'), 'shop');
            put(path.join(c, 'theirs.md'), '# C\n');
            const fc: FakePanel = h.queuePanel();
            await provider.openNotesFolder(c);
            const n1 = fc.posted.length;
            await fc.send({ type: 'notesS3Sync', bucketPath: 'test-bucket/Fractal/shop' });
            expect((await waitDone(fc, n1)).phase).toBe('complete');
            expect(fake.text('Fractal/shop-3/theirs.md')).toBe('# C\n');
            expect(ledgerOf(c).s3BucketPath).toBeUndefined();                        // 保存は「保存」のボタン（ADR-0017）
            await fc.send({ type: 'notesS3GetStatus' });
            expect(lastOf(fc, 'notesS3Status')).toMatchObject({ bucketPath: '', defaultBucketPath: 'test-bucket/Fractal/shop-3' });
        });
    });

    test('GDS-AC-3 作ったばかりの note: 打ってすぐ同期を押しても（保存待ち）、書き出してから「作ったばかりか」を見る — 受け取りで消さず、同じノートとして混ぜる', async () => {
        const fake = new FakeS3();
        const a = makeOtherNote('pending-a');
        await s3Sync(s3Config('test-bucket/Fractal/shop', a), () => undefined, { s3: fake.client, baseRoot: mkTmp('base-a'), now: NOW });
        await withProvider({}, async ({ h, provider }) => {
            routeS3(fake);
            const b = path.join(mkTmp('pending-b'), 'shop');
            fs.mkdirSync(b, { recursive: true });
            const fp: FakePanel = h.queuePanel();
            await provider.openNotesFolder(b);
            expect(isFreshNoteFolder(b)).toBe(true);
            const outName = fs.readdirSync(b).find((n) => n.endsWith('.out'))!;
            const data = readJson(path.join(b, outName));
            const firstId = Object.keys(data.nodes)[0];
            data.nodes[firstId].text = 'meeting at 10:00 with A-san';
            const fm = (provider as any).openPanels.get(b).fileManager;
            fm.openFile(path.join(b, outName));
            fm.saveCurrentFile(JSON.stringify(data));            // 保存待ち（1 秒の debounce — まだディスクに無い）
            expect(isFreshNoteFolder(b)).toBe(true);
            answerSameName(h, 'same');
            const n0 = fp.posted.length;
            await fp.send({ type: 'notesS3Sync', bucketPath: 'test-bucket/Fractal/shop' });
            expect((await waitDone(fp, n0)).phase).toBe('complete');
            // 書き出してから見た — 中身のある note の確かめ（受け取りではなく混ぜる）
            expect(sameNameQuestions(h)[0].options.detail).toBe(t('syncSameNameDetail').replace('{next}', 'shop-2'));
            expect(readJson(path.join(b, outName)).nodes[firstId].text).toBe('meeting at 10:00 with A-san');
            expect(fake.text(`Fractal/shop/${outName}`)).toContain('meeting at 10:00 with A-san');
            expect(fs.readFileSync(path.join(b, 'memo.md'), 'utf8')).toBe('# Memo\n\nfrom A\n');
        });
    });

    test('GDS-AC-3 作ったばかりの note に受け取る直前に書いたものができた（聞いている間に外から書かれた）なら、何も消さずに止める（syncReceiveNotEmpty）', async () => {
        const fake = new FakeS3();
        const a = makeOtherNote('late-a');
        await s3Sync(s3Config('test-bucket/Fractal/shop', a), () => undefined, { s3: fake.client, baseRoot: mkTmp('base-a'), now: NOW });
        const before = s3Snapshot(fake, 'Fractal/shop/');
        await withProvider({}, async ({ h, provider }) => {
            routeS3(fake);
            const b = path.join(mkTmp('late-b'), 'shop');
            fs.mkdirSync(b, { recursive: true });
            const fp: FakePanel = h.queuePanel();
            await provider.openNotesFolder(b);
            h.answers.message = (_l: string, _text: string, options: Msg | undefined, items: string[]) => {
                if (!options || !options.modal || items.length !== 2) return undefined;
                put(path.join(b, 'pages', 'late.md'), '# written meanwhile\n');   // 聞いている間に外（MCP など）が書いた
                return items[0];
            };
            const n0 = fp.posted.length;
            await fp.send({ type: 'notesS3Sync', bucketPath: 'test-bucket/Fractal/shop' });
            const done = await waitDone(fp, n0);
            expect(done.phase).toBe('error');
            expect(done.message).toBe(t('syncReceiveNotEmpty'));
            expect(fs.readFileSync(path.join(b, 'pages', 'late.md'), 'utf8')).toBe('# written meanwhile\n');
            expect(fs.existsSync(path.join(b, 'memo.md'))).toBe(false);
            expect(ledgerOf(b).s3BucketPath).toBeUndefined();
            expect(s3Snapshot(fake, 'Fractal/shop/')).toEqual(before);
        });
    });

    // 2026-12-14（spec 20261214-1335-sync-global-defaults のレビュー 4）: 受け取れなかったノートは開かない（開くと骨組みを書き、空のフォルダで
    // なくなる）— やり直しは、そのノートの同期（同じ名前の確かめ — フォルダの名前を変えると出ない）ではなく、このコマンドで同じ空のフォルダを選ぶ
    test('GDS-AC-3 S3 / Google Drive にあるノートを開く: 受け取りが途中で止まったら同期先を書かず、開かず、手元は空のまま（途中までも入れない）。もう一度このコマンドで同じ空のフォルダを選ぶと受け取れる（相手の目次を欠けさせない）', async () => {
        const fake = new FakeS3();
        const a = makeOtherNote('open-fail-a');
        await s3Sync(s3Config('test-bucket/Fractal/shop', a), () => undefined, { s3: fake.client, baseRoot: mkTmp('base-a'), now: NOW });
        const remoteLedger = fake.text('Fractal/shop/outline.note');
        await withProvider({}, async ({ h, provider }) => {
            routeS3(fake);
            const parent = mkTmp('open-fail-parent');
            provider.setFolderProvider(fakeFolderTree(parent));
            useFractalS3Location(provider, 'test-bucket');
            h.answers.quickPick = (items: Msg[]) => items.find((i) => i.label === 'shop');
            let gets = 0;
            fake.beforeSend = (name: string) => { if (name === 'GetObjectCommand' && ++gets === 2) throw Object.assign(new Error('socket hang up'), { name: 'TimeoutError' }); };
            const fp: FakePanel = h.queuePanel();
            await provider.openNoteFromRemote({ kind: 's3' });
            fake.beforeSend = null;
            const note = path.join(parent, 'shop');
            expect(h.messages.some((m: any) => m.level === 'error' && m.text.startsWith('Could not download “shop”'))).toBe(true);
            expect(fs.readdirSync(note)).toEqual([]);   // 空のまま（受け取った途中のもの・骨組みも書かない）
            expect(fp.posted.length).toBe(0);           // 開かない
            // もう一度 — 同じ空のフォルダに受け取り、同期先を書いて開く
            await provider.openNoteFromRemote({ kind: 's3' });
            await expect.poll(() => fp.posted.length, { timeout: 10_000 }).toBeGreaterThan(0);
            expect(fake.text('Fractal/shop/outline.note')).toBe(remoteLedger);
            expect(ledgerOf(note).rootIds).toEqual(['orders', 'memo']);
            expect(ledgerOf(note).s3BucketPath).toBe('test-bucket/Fractal/shop');
        });
    });

    test('GDS-AC-3 Drive: 同じ名前のノートのフォルダが空なら聞かずに使う（<名前>-2 を作らない）。Drive のフォルダを持っていても、このコンピューターで同期したことが無く中身があれば聞く — 作ったばかりの note は受け取って、相手の目次を上書きしない', async () => {
        const drive = new FakeDrive();
        const empty = await createDriveNoteFolder(driveApi(drive), 'cafe');
        const { folder: theirs } = await otherMachineOnDrive(drive);
        const remoteLedger = drive.text(drive.find(theirs.id, 'outline.note')!.id);
        await withProvider({ 'googleDrive.clientId': CLIENT_ID }, async ({ h, provider }) => {
            await signInDrive(h, provider, drive);
            answerSameName(h, 'different');
            const c = path.join(mkTmp('gd-empty'), 'cafe');
            put(path.join(c, 'menu.md'), '# Menu\n');
            const fc: FakePanel = h.queuePanel();
            await provider.openNotesFolder(c);
            const n0 = fc.posted.length;
            await fc.send({ type: 'notesGDriveStart' });
            expect((await waitDone(fc, n0)).phase).toBe('complete');
            expect(sameNameQuestions(h).length).toBe(0);
            expect(ledgerOf(c).googleDriveFolder).toEqual({ id: empty.id, name: 'cafe' });
            expect(drive.text(drive.find(empty.id, 'menu.md')!.id)).toBe('# Menu\n');
            // Drive のフォルダを持っているが同期したことが無い・作ったばかり
            const b = path.join(mkTmp('gd-linked'), 'shop');
            put(path.join(b, 'outline.note'), JSON.stringify({ version: 1, rootIds: [], items: {}, googleDriveFolder: { id: theirs.id, name: 'shop' } }, null, 2));
            const fb: FakePanel = h.queuePanel();
            const reopened: FakePanel = h.queuePanel();
            await provider.openNotesFolder(b);
            expect(isFreshNoteFolder(b)).toBe(true);
            answerSameName(h, 'same');
            const n1 = fb.posted.length;
            await fb.send({ type: 'notesGDriveSync' });
            expect((await waitDone(fb, n1)).phase).toBe('complete');
            expect(sameNameQuestions(h).length).toBe(1);
            await expect.poll(() => reopened.posted.length, { timeout: 10_000 }).toBeGreaterThan(0);
            expect(drive.text(drive.find(theirs.id, 'outline.note')!.id)).toBe(remoteLedger);
            expect(fs.readFileSync(path.join(b, 'memo.md'), 'utf8')).toBe('# Memo\n\nfrom A\n');
            expect(gdriveSyncBaseEstablished(b, theirs.id)).toBe(true);
        });
    });

    // 2026-12-14: Google Drive の同期でも、エディタを止める画面の見出しが「Syncing with S3…」（webview の HTML の決め打ち）・受け取りの段の文が
    // 英語（downloading... (48 files)）のままだった
    test('GDS-AC-4 同期の間の画面（sync-lock）の見出しは同期先の名前（Google Drive / S3）・案内も i18n の文。Local Delete & Download（作ったばかりの note の受け取り）の段の文も i18n（件数つき）', async () => {
        // provider は英語の locale で動く（偽の vscode）— 前の英語の文（エンジンの message — 末尾が ... ・小文字の downloading など）と
        // 今の i18n の文（… ・大文字）は字面で見分けられる
        const drive = new FakeDrive();
        const { folder: theirs } = await otherMachineOnDrive(drive);
        await withProvider({ 'googleDrive.clientId': CLIENT_ID }, async ({ h, provider }) => {
            await signInDrive(h, provider, drive);
            // 中身のある note を Drive で同期する（作って同期 — sync）
            const a = path.join(mkTmp('gd-overlay'), 'cafe');
            put(path.join(a, 'menu.md'), '# Menu\n');
            const fa: FakePanel = h.queuePanel();
            await provider.openNotesFolder(a);
            const n0 = fa.posted.length;
            await fa.send({ type: 'notesGDriveStart' });
            expect((await waitDone(fa, n0)).phase).toBe('complete');
            const lock = fa.posted.slice(n0).find((m) => m.type === 'sync-lock');
            expect(lock, 'エディタを止める').toBeTruthy();
            expect(lock!.title).toBe(t('syncOverlayTitle').replace('{remote}', 'Google Drive'));
            expect(lock!.title).not.toContain('S3');
            expect(lock!.hint).toBe(t('syncOverlayHint'));
            expect(lock!.preparing).toBe(t('syncOverlayPreparing'));
            // 作ったばかりの note が「同じノート」— 受け取り（Local Delete & Download）の段の文は i18n（英語の message をそのまま出さない）
            const b = path.join(mkTmp('gd-overlay-ldd'), 'shop');
            put(path.join(b, 'outline.note'), JSON.stringify({ version: 1, rootIds: [], items: {}, googleDriveFolder: { id: theirs.id, name: 'shop' } }, null, 2));
            const fb: FakePanel = h.queuePanel();
            h.queuePanel();   // 受け取ったあとに開き直す
            await provider.openNotesFolder(b);
            answerSameName(h, 'same');
            const n1 = fb.posted.length;
            await fb.send({ type: 'notesGDriveSync' });
            expect((await waitDone(fb, n1)).phase).toBe('complete');
            const shown = fb.posted.slice(n1).filter((m) => m.type === 'notesS3Progress' || m.type === 'sync-progress').map((m) => String(m.message || ''));
            expect(shown.filter((m) => /\.\.\.$|^(downloading|uploading)\b|^(Local|Remote) delete & /.test(m)), 'エンジンの英語の message をそのまま出さない').toEqual([]);
            const downloaded = t('syncStepDownloaded').split('{count}')[0];
            expect(shown.some((m) => m.startsWith(downloaded)), '受け取った件数の文').toBe(true);
            expect(shown).toContain(t('syncStepListing').replace('{remote}', 'Google Drive'));
            expect(shown).toContain(t('syncStepLddComplete'));
        });
    });

    test('GDS-AC-3 Drive: note のフォルダがゴミ箱に入った・見えないと、同期は何も変えずに止め、状態に「つなぎ直す」（folderMissing）と分けた文を出す。つなぎ直すと、見えればそのまま・見えなければ外して Fractal/<ノート> を作り直して同期する', async () => {
        const drive = new FakeDrive();
        await withProvider({ 'googleDrive.clientId': CLIENT_ID }, async ({ h, provider }) => {
            await signInDrive(h, provider, drive);
            const b = path.join(mkTmp('gd-relink'), 'shop');
            put(path.join(b, 'menu.md'), '# Menu\n');
            const fp: FakePanel = h.queuePanel();
            await provider.openNotesFolder(b);
            const n0 = fp.posted.length;
            await fp.send({ type: 'notesGDriveStart' });
            expect((await waitDone(fp, n0)).phase).toBe('complete');
            const old = ledgerOf(b).googleDriveFolder;
            drive.trash(old.id);
            const n1 = fp.posted.length;
            await fp.send({ type: 'notesGDriveSync' });
            expect((await waitDone(fp, n1)).phase).toBe('error');
            await expect.poll(() => fp.posted.slice(n1).filter((m) => m.type === 'notesGDriveStatus' && m.folderMissing).length).toBe(1);
            expect(fp.posted.slice(n1).find((m) => m.type === 'notesGDriveStatus' && m.folderMissing)!.error).toBe(t('gdriveFolderTrashed'));
            expect(fs.readFileSync(path.join(b, 'menu.md'), 'utf8')).toBe('# Menu\n');
            // ゴミ箱から戻した — つなぎ直してもそのまま
            drive.trash(old.id, false);
            const n2 = fp.posted.length;
            await fp.send({ type: 'notesGDriveRelink' });
            expect((await waitDone(fp, n2)).phase).toBe('cancelled');
            expect(ledgerOf(b).googleDriveFolder).toEqual(old);
            // 見えない（ゴミ箱を空にした）— 外して作り直し、同期する（Drive のファイルは消さない）
            drive.trash(old.id);
            drive.purge(old.id);
            const n3 = fp.posted.length;
            await fp.send({ type: 'notesGDriveRelink' });
            expect((await waitDone(fp, n3)).phase).toBe('complete');
            const now = ledgerOf(b).googleDriveFolder;
            expect(now.id).not.toBe(old.id);
            expect(now.name).toBe('shop');
            expect(drive.text(drive.find(now.id, 'menu.md')!.id)).toBe('# Menu\n');
        });
    });

    test('GDS-AC-3 コマンド「S3 / Google Drive にあるノートを開く」の名前は package.nls（7 つの言語）から', () => {
        const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
        const cmd = pkg.contributes.commands.find((c: Msg) => c.command === 'fractal.openNoteFromRemote');
        expect(cmd.title).toBe('%command.openNoteFromRemote.title%');
        for (const nls of ['package.nls.json', 'package.nls.ja.json', 'package.nls.es.json', 'package.nls.fr.json', 'package.nls.ko.json', 'package.nls.zh-cn.json', 'package.nls.zh-tw.json']) {
            const o = JSON.parse(fs.readFileSync(path.join(ROOT, nls), 'utf8'));
            expect(o['command.openNoteFromRemote.title'], nls).toMatch(/S3 \/ Google Drive/);
        }
        expect(JSON.parse(fs.readFileSync(path.join(ROOT, 'package.nls.ja.json'), 'utf8'))['command.openNoteFromRemote.title']).toBe('S3 / Google Drive にあるノートを開く…');
        // デスクトップ版の左の一覧（Notes の見出しのボタン）も package.nls の文で出す（%…% の鍵のまま出さない — デスクトップ版の
        // ほかのボタン・アプリのメニューと同じ英語: DesktopShell.readExtensionNls が package.nls.json を渡す）
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        const { readSidebarContributes, localizeContribution } = require('../../electron/src/main/sidebar-contributes');
        const en = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.nls.json'), 'utf8'));
        expect(readSidebarContributes(pkg, en).commands.get('fractal.openNoteFromRemote').title).toBe('Open Note from S3 / Google Drive…');
        expect(localizeContribution('%no.such.key%', en)).toBe('%no.such.key%');
        expect(localizeContribution('New Note…', en)).toBe('New Note…');
        expect(fs.readFileSync(path.join(ROOT, 'electron', 'src', 'main', 'desktop-shell.ts'), 'utf8'))
            .toContain('readSidebarContributes(this.readExtensionPackageJson(), this.readExtensionNls())');
    });
});
