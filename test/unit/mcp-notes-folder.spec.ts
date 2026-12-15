/**
 * mcp-notes-folder.spec.ts — plugin（MCP）で Fractal の一覧（.fractal）・同期の設定・リンクしたフォルダの中を書く
 * （spec 20261216-0102-mcp-remaining-parity — 担当 c: D2 の fractal_notes / fractal_folder・D3・D4・D6・D8 / ADR-0022）
 *
 * - MRP-AC-4: fractal_notes — 一覧（.fractal）に足す・外す・並べ替え・作る・Fractal の同期の設定・ノートの同期先。画面（NotesFolderProvider の
 *   Add Existing Note Folder… / Remove / ドラッグ・Fractal の設定の画面 FractalSettingsPanels の fractalSettingsSet・NotesFileManager の
 *   saveGoogleDriveFolder）で同じ操作をしたのと同じ中身。知らない欄を残す・読み取り専用は書かずに知らせる（READ_ONLY）・書けるのは
 *   ~/.fractal の直下だけ・新しい同期先は手で 1 回同期するまで自動で同期しない（本物の AutoSyncScheduler と同期の基準 — sync-base）
 * - MRP-AC-5: fractal_folder — リンクしたフォルダの中の作る・改名・移動・複製・削除（ゴミ箱）・note のツリーへの取り込み。画面のフォルダビューの
 *   正典（notes-message-handler が re-export する folderView* — 画面の deps で）を同じ並びで直にかけた結果と同じ中身。登録した先の外・`..`・
 *   symlink（途中も）・隠しは断る・秘密の置き場のファイルは取り込まない
 * - MRP-AC-7: どちらの op も、失敗したら何も書かない（記録から戻す — 作った一覧も）・古い contentHash は CONFLICT・一番上の引数も strict・上限・
 *   dryRun。fractal_list_folders / fractal_list_notes が一覧と同期の設定を返す。説明（tools/list・references/notes.md・SKILL.md・structure.md）
 *
 * 本物の MCP の bundle（agent-capability/plugin/server/server.mjs — npm run compile / node agent-capability/server-src/build.mjs）を子プロセスで
 * 起動する。試験の ~/.fractal・同期の基準は一時の HOME の中（MCP の子プロセスにも HOME を渡す。この試験のプロセスの HOME も一時のものに
 * する — ユーザーの ~/.fractal に書かない）。
 * 落ちることの確かめ方（2026-12-16 — 1 つずつ書き換えて bundle を作り直して回した）: guard の requireFractalListFile の「~/.fractal の直下か」を外す →
 * MRP-AC-4 の書ける所の 1 本が落ちる・resolveInLinkedFolder の `..`・隠しの確かめを外す → MRP-AC-5 の断るの 1 本が落ちる・withAtomicWrites の linkSync の
 * 記録を外す → MRP-AC-7 の途中の失敗の 1 本（作った一覧が残る）が落ちる・fractal_folder の import で一緒に写す元の秘密の置き場の確かめを外す → MRP-AC-5 の
 * 秘密の 1 本が落ちる・正典 reorderRegistryNotes / registrySyncPatchFrom だけを変える → MRP-AC-4 の画面と同じの 2 本が落ちる・画面（NotesFolderProvider の
 * handleDrop・FractalSettingsPanels の fractalSettingsSet）だけを正典から外す → 同じ 2 本が画面と plugin の比べで落ちる・sync-established が基準を見ずに
 * 「同期した組」とする → MRP-AC-4 の note-sync の 1 本が落ちる
 */
import { test, expect } from '@playwright/test';
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { McpTestClient, MCP_SERVER } from '../utils/mcp-client';

const ROOT = path.resolve(__dirname, '../..');
const SRC_PREFIX = path.join(ROOT, 'src') + path.sep;

let tmpRoot: string;
let home: string;
let trashDir: string;
let realHome: string | undefined;
test.beforeAll(() => {
    tmpRoot = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'mrp-c-')));
    home = path.join(tmpRoot, 'home');
    fs.mkdirSync(path.join(home, '.fractal'), { recursive: true });
    trashDir = path.join(tmpRoot, '_trash');
    // この試験のプロセスの ~/.fractal・同期の基準も一時の HOME に（os.homedir() は HOME を読む — ユーザーの ~/.fractal に書かない）
    realHome = process.env.HOME;
    process.env.HOME = home;
});
test.afterAll(() => {
    if (realHome === undefined) { delete process.env.HOME; } else { process.env.HOME = realHome; }
    try { fs.rmSync(tmpRoot, { recursive: true, force: true }); } catch { /* ignore */ }
});

let c: McpTestClient;
test.beforeEach(async () => {
    expect(fs.existsSync(MCP_SERVER), 'plugin/server/server.mjs が無い（npm run compile か node agent-capability/server-src/build.mjs）').toBe(true);
    c = new McpTestClient({ HOME: home, USERPROFILE: home, FRACTAL_TRASH_DIR: trashDir });
    await c.init();
});
test.afterEach(() => c.close());

async function ok(name: string, args: object): Promise<any> {
    const r = await c.call(name, args);
    expect(r.isError, `${name} ${JSON.stringify(args).slice(0, 400)} → ${r.text.slice(0, 1500)}`).toBe(false);
    return r.json;
}
async function fail(name: string, args: object): Promise<any> {
    const r = await c.call(name, args);
    expect(r.isError, `${name} は失敗するはず → ${r.text.slice(0, 600)}`).toBe(true);
    return r.json?.error ?? { message: r.text };
}

// ─── fixture ─────────────────────────────────────────

function put(p: string, content: string | Buffer): void {
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, content);
}
const hashOf = (p: string) => crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex').slice(0, 16);
const readJson = (p: string) => JSON.parse(fs.readFileSync(p, 'utf8'));
let seq = 0;
function mkdir(name: string): string {
    const d = path.join(tmpRoot, `${name}-${++seq}`);
    fs.mkdirSync(d, { recursive: true });
    return d;
}
/** Notes フォルダ（outline.note — 足すもの・同期先は opts） */
function mkNote(name: string, extra: Record<string, unknown> = {}): string {
    const dir = mkdir(name);
    put(path.join(dir, 'outline.note'), JSON.stringify({ version: 1, noteTitle: name, rootIds: [], items: {}, ...extra }, null, 2));
    return dir;
}
/** ~/.fractal の直下の一覧 */
function mkList(name: string, doc: Record<string, unknown>): string {
    const f = path.join(home, '.fractal', `${name}.fractal`);
    put(f, JSON.stringify(doc, null, 2) + '\n');
    return f;
}

// ─── 画面（vscode を stub して本物の host のコードを読む — notes-registry-host.spec.ts と同じ形） ───

function purgeSrcCache(): void {
    for (const key of Object.keys(require.cache)) { if (key.startsWith(SRC_PREFIX)) { delete require.cache[key]; } }
}
function makeVscodeStub() {
    const answers = { openDialog: [] as (string | undefined)[] };
    const shown = { info: [] as string[], warn: [] as string[], error: [] as string[] };
    class EventEmitter { private ls: any[] = []; event = (l: any) => { this.ls.push(l); return { dispose() { /* */ } }; }; fire(v: any) { this.ls.forEach((l) => l(v)); } }
    class TreeItem { constructor(public label: string, public collapsibleState: number) {} }
    let receive: ((m: unknown) => Promise<void>) | null = null;
    const posted: any[] = [];
    const stub = {
        EventEmitter, TreeItem,
        TreeItemCollapsibleState: { None: 0 },
        ThemeIcon: class { constructor(public id: string) {} },
        DataTransferItem: class { constructor(public value: any) {} },
        RelativePattern: class { constructor(public base: any, public pattern: string) {} },
        Uri: { file: (p: string) => ({ fsPath: p }) },
        ViewColumn: { Active: -1 },
        workspace: {
            getConfiguration: () => ({ get: () => undefined }),
            onDidChangeConfiguration: () => ({ dispose() { /* */ } }),
            fs: { delete: async () => undefined },
        },
        commands: { executeCommand: async () => undefined },
        env: { language: 'en' },
        window: {
            showOpenDialog: async () => { const a = answers.openDialog.shift(); return a === undefined ? undefined : [{ fsPath: a }]; },
            showInputBox: async () => undefined,
            showQuickPick: async () => undefined,
            showInformationMessage: async (m: string) => { shown.info.push(m); return undefined; },
            showWarningMessage: async (m: string) => { shown.warn.push(m); return undefined; },
            showErrorMessage: async (m: string) => { shown.error.push(m); return undefined; },
            createWebviewPanel: () => ({
                webview: { html: '', postMessage: async (m: unknown) => { posted.push(m); return true; }, onDidReceiveMessage: (cb: any) => { receive = cb; return { dispose() { /* */ } }; } },
                onDidDispose: () => ({ dispose() { /* */ } }),
                reveal: () => undefined,
                dispose: () => undefined,
            }),
        },
    };
    return { stub, answers, shown, posted, send: async (m: unknown) => { await receive!(m); } };
}
function loadWithStub(stub: unknown, mod: string): any {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const Module = require('module');
    const origLoad = Module._load;
    purgeSrcCache();
    Module._load = function (request: string) {
        if (request === 'vscode') { return stub; }
        // eslint-disable-next-line prefer-rest-params
        return origLoad.apply(this, arguments as any);
    };
    try {
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        return require(mod);
    } finally {
        Module._load = origLoad;
    }
}
/** 画面の Notes の一覧（本物の NotesFolderProvider — 一覧 file を登録してアクティブに） */
function uiFolders(file: string) {
    const v = makeVscodeStub();
    const mod = loadWithStub(v.stub, '../../src/notesFolderProvider');
    const store = new Map<string, unknown>([['notesRegistries', [file]], ['activeNotesRegistry', file]]);
    const ctx = { globalState: { get: (k: string, d?: unknown) => (store.has(k) ? store.get(k) : d), update: async (k: string, val: unknown) => { store.set(k, val); } }, extensionUri: { fsPath: ROOT } };
    const provider = new mod.NotesFolderProvider(ctx, path.join(home, '.fractal', 'default.fractal'));
    return { v, mod, provider, ctx };
}
/** 画面の Fractal の設定の画面（本物の FractalSettingsPanels — 変えると provider.setRegistrySync） */
function uiSettings(file: string) {
    const f = uiFolders(file);
    const panelMod = loadWithStub(f.v.stub, '../../src/fractalSettingsPanel');
    const notes = { syncAllNotes: async () => [], openNoteFromRemote: async () => undefined, isSyncAllRunning: () => false, onGlobalSyncChanged: () => undefined };
    const drive = { status: async () => ({ available: false, signedIn: false, signingIn: false }), signIn: async () => undefined, signOut: async () => undefined, onDidChange: () => ({ dispose() { /* */ } }) };
    const panels = new panelMod.FractalSettingsPanels(f.ctx, { folders: f.provider, notes, googleDrive: () => drive });
    panels.open(file);
    return { ...f, panels };
}

// ═══════════════════════════════════════════════════════════════════════════
// MRP-AC-4 fractal_notes
// ═══════════════════════════════════════════════════════════════════════════

test.describe('MRP-AC-4 fractal_notes: 一覧（.fractal）と同期の設定', () => {
    test('MRP-AC-4 足す・並べ替え・外すが画面（NotesFolderProvider の Add Existing Note Folder… / ドラッグ / Remove）と同じ中身 — 知らない欄（一番上・sync の中）を残す', async () => {
        const [A, B, C] = [mkNote('a'), mkNote('b'), mkNote('c')];
        const initial = { version: 1, notes: [A, B], future: { keep: [1, 2] }, sync: { enabled: false, target: 's3', autoSync: false, futureSync: 'keep' } };
        const mcpFile = mkList('order', initial);
        const uiDir = mkdir('ui-list');
        const uiFile = path.join(uiDir, 'order.fractal');
        put(uiFile, JSON.stringify(initial, null, 2) + '\n');

        const list = await ok('fractal_list_folders', {});
        const mine = list.fractals.find((f: any) => f.path === mcpFile);
        expect(mine, JSON.stringify(list.fractals)).toBeTruthy();
        expect(mine).toMatchObject({ name: 'order', notes: [A, B], writable: true, sync: { enabled: false, target: 's3', autoSync: false } });

        const r = await ok('fractal_notes', {
            fractal: mcpFile, expectedHash: mine.contentHash,
            ops: [{ op: 'add', note: C }, { op: 'move', notes: [C], before: A }, { op: 'remove', note: B }],
        });
        expect(r.results.map((x: any) => x.op)).toEqual(['add', 'move', 'remove']);
        expect(r.fractal.notes).toEqual([C, A]);
        expect(r.lock).toBe('expectedHash');
        expect(r.changed).toEqual([{ absPath: mcpFile, contentHash: hashOf(mcpFile) }]);

        // 画面で同じ操作
        const ui = uiFolders(uiFile);
        ui.v.answers.openDialog.push(C);
        await ui.provider.addFolder();
        await ui.provider.handleDrop(new ui.mod.NotesFolderItem(A), { get: () => ({ value: [C] }) });
        await ui.provider.removeFolder(new ui.mod.NotesFolderItem(B));
        expect(readJson(uiFile)).toEqual(readJson(mcpFile));
        expect(readJson(mcpFile)).toEqual({ ...initial, notes: [C, A] });   // 知らない欄はそのまま
        // もう一覧にあるノートを足す — 何も書かない（画面も足し直さない）
        const h = hashOf(mcpFile);
        const again = await ok('fractal_notes', { fractal: mcpFile, ops: [{ op: 'add', note: A }] });
        expect(again.results[0]).toMatchObject({ already: true });
        expect(hashOf(mcpFile)).toBe(h);
        // 先頭へ・既定は末尾（画面のドラッグの「空白へ」）
        await ok('fractal_notes', { fractal: mcpFile, ops: [{ op: 'move', notes: [A], position: 'first' }] });
        expect(readJson(mcpFile).notes).toEqual([A, C]);
        await ok('fractal_notes', { fractal: mcpFile, ops: [{ op: 'move', notes: [A] }] });
        expect(readJson(mcpFile).notes).toEqual([C, A]);
    });

    test('MRP-AC-4 同期の設定が画面（Fractal の設定の画面の fractalSettingsSet）と同じ中身 — s3Location の確かめ（使えない形は INVALID で何も書かない — 画面は書かずに捨てる）', async () => {
        const N = mkNote('sync-a');
        const initial = { version: 1, notes: [N], sync: { enabled: false, target: 's3', autoSync: false, futureSync: 'keep' } };
        const mcpFile = mkList('syncset', initial);
        const uiFile = path.join(mkdir('ui-sync'), 'syncset.fractal');
        put(uiFile, JSON.stringify(initial, null, 2) + '\n');
        const bad = await fail('fractal_notes', { fractal: mcpFile, ops: [{ op: 'sync', enabled: true, s3Location: 'Bad Bucket/x' }] });
        expect(bad).toMatchObject({ code: 'INVALID', opIndex: 0 });
        expect(readJson(mcpFile)).toEqual(initial);

        const patch = { enabled: true, target: 'gdrive', autoSync: true, s3Location: 's3://team-bucket/work/' };
        const r = await ok('fractal_notes', { fractal: mcpFile, ops: [{ op: 'sync', ...patch }] });
        expect(r.results[0].sync).toEqual({ enabled: true, target: 'gdrive', autoSync: true, s3Location: 'team-bucket/work' });
        expect(r.results[0].s3Root).toBe('s3://team-bucket/work/Fractal/');
        const ui = uiSettings(uiFile);
        await ui.v.send({ type: 'fractalSettingsSet', patch });
        expect(readJson(uiFile)).toEqual(readJson(mcpFile));
        expect(readJson(mcpFile).sync).toEqual({ enabled: true, target: 'gdrive', autoSync: true, futureSync: 'keep', s3Location: 'team-bucket/work' });
        // 外す（""）も画面と同じ
        await ok('fractal_notes', { fractal: mcpFile, ops: [{ op: 'sync', s3Location: '' }] });
        await ui.v.send({ type: 'fractalSettingsSet', patch: { s3Location: '' } });
        expect(readJson(uiFile)).toEqual(readJson(mcpFile));
        expect(readJson(mcpFile).sync.s3Location).toBeUndefined();
        // 変える欄が無い
        expect(await fail('fractal_notes', { fractal: mcpFile, ops: [{ op: 'sync' }] })).toMatchObject({ code: 'INVALID' });
    });

    test('MRP-AC-4 読み取り専用・壊れた・新しい version の一覧は書かずに知らせる（READ_ONLY / INVALID — dryRun でも。画面も書かない）', async () => {
        const N = mkNote('ro');
        const ro = mkList('readonly', { version: 1, notes: [] });
        fs.chmodSync(ro, 0o444);
        const before = fs.readFileSync(ro);
        for (const dryRun of [false, true]) {
            const e = await fail('fractal_notes', { fractal: ro, dryRun, ops: [{ op: 'add', note: N }] });
            expect(e.code, JSON.stringify(e)).toBe('READ_ONLY');
            expect(fs.readFileSync(ro)).toEqual(before);
            expect(fs.statSync(ro).mode & 0o777).toBe(0o444);
        }
        const sync = await fail('fractal_notes', { fractal: ro, ops: [{ op: 'sync', enabled: true }] });
        expect(sync.code).toBe('READ_ONLY');
        const list = await ok('fractal_list_folders', {});
        expect(list.fractals.find((f: any) => f.path === ro)).toMatchObject({ writable: false, readOnly: true });
        fs.chmodSync(ro, 0o644);
        const broken = mkList('broken', { version: 1, notes: [] });
        fs.writeFileSync(broken, '{ not json');
        expect(await fail('fractal_notes', { fractal: broken, ops: [{ op: 'add', note: N }] })).toMatchObject({ code: 'INVALID' });
        expect(fs.readFileSync(broken, 'utf8')).toBe('{ not json');
        const newer = mkList('newer', { version: 2, notes: [] });
        const nb = fs.readFileSync(newer);
        expect(await fail('fractal_notes', { fractal: newer, ops: [{ op: 'add', note: N }] })).toMatchObject({ code: 'INVALID' });
        expect(fs.readFileSync(newer)).toEqual(nb);
    });

    test('MRP-AC-4 書けるのは ~/.fractal の直下の一覧だけ（外・その下のフォルダ・symlink は OUTSIDE_NOTES）。作る（create）は画面の Create new .fractal… と同じ中身', async () => {
        const N = mkNote('where');
        const outside = path.join(mkdir('elsewhere'), 'work.fractal');
        put(outside, JSON.stringify({ version: 1, notes: [] }));
        const sub = path.join(home, '.fractal', 'sub', 'x.fractal');
        put(sub, JSON.stringify({ version: 1, notes: [] }));
        const target = mkList('target', { version: 1, notes: [] });
        const link = path.join(home, '.fractal', 'link.fractal');
        fs.symlinkSync(outside, link);
        for (const f of [outside, sub, link]) {
            const before = fs.readFileSync(f);
            const e = await fail('fractal_notes', { fractal: f, ops: [{ op: 'add', note: N }] });
            expect(e.code, f).toBe('OUTSIDE_NOTES');
            expect(fs.readFileSync(f)).toEqual(before);
        }
        // 対照: ~/.fractal の直下のふつうの一覧は書ける
        await ok('fractal_notes', { fractal: target, ops: [{ op: 'add', note: N }] });
        expect(readJson(target).notes).toEqual([N]);
        // 作る
        expect(await fail('fractal_notes', { create: 'bad name' })).toMatchObject({ code: 'INVALID' });
        expect(await fail('fractal_notes', { create: 'target' })).toMatchObject({ code: 'INVALID' });
        const made = await ok('fractal_notes', { create: 'made', ops: [{ op: 'add', note: N }] });
        const file = path.join(home, '.fractal', 'made.fractal');
        expect(made.fractal).toMatchObject({ path: file, created: true, notes: [N] });
        expect(made.registerHint).toContain('Add existing .fractal');
        expect(made.created).toEqual([{ absPath: file, contentHash: hashOf(file) }]);
        // 画面の createRegistry と同じ正典（createRegistryFile）→ 足す（updateRegistryNotes）と同じ中身
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        const reg = require('../../src/shared/notes-registry');
        const twin = reg.createRegistryFile(mkdir('twin'), 'made');
        reg.updateRegistryNotes(twin, (n: string[]) => reg.addRegistryNote(n, N));
        expect(fs.readFileSync(file, 'utf8')).toBe(fs.readFileSync(twin, 'utf8'));
        // ホーム・ルート・~/.fractal・秘密の置き場はノートとして足さない
        for (const bad of [home, '/', path.join(home, '.fractal')]) {
            expect(await fail('fractal_notes', { fractal: target, ops: [{ op: 'add', note: bad }] }), bad).toMatchObject({ code: 'INVALID' });
        }
        fs.mkdirSync(path.join(home, '.ssh'), { recursive: true });
        expect(await fail('fractal_notes', { fractal: target, ops: [{ op: 'add', note: path.join(home, '.ssh') }] })).toMatchObject({ code: 'INVALID', reason: 'secret-path' });
        expect(readJson(target).notes).toEqual([N]);
    });

    test('MRP-AC-4 ~/.fractal がまだ無い PC でも create で一覧を作る（画面の一覧のダイアログも作る）— 失敗したら作ったフォルダも残さない', async () => {
        for (const failing of [false, true]) {
            const fresh = mkdir('fresh-home');
            const c2 = new McpTestClient({ HOME: fresh, USERPROFILE: fresh, FRACTAL_TRASH_DIR: trashDir });
            await c2.init();
            try {
                const r = await c2.call('fractal_notes', { create: 'first', ...(failing ? { ops: [{ op: 'remove', note: path.join(fresh, 'nothing') }] } : {}) });
                expect(r.isError, r.text).toBe(failing);
                if (failing) {
                    expect(fs.existsSync(path.join(fresh, '.fractal'))).toBe(false);
                } else {
                    expect(readJson(path.join(fresh, '.fractal', 'first.fractal'))).toEqual({ version: 1, notes: [] });
                }
            } finally { c2.close(); }
        }
    });

    test('MRP-AC-4 ノートの同期先（note-sync）が画面と同じ欄 — S3 のパスの保存（Drive からの切り替えも）・Google Drive を外す。新しい同期先は、この PC で一度手で同期するまで自動で同期しない（本物の AutoSyncScheduler・同期の基準は組ごと）', async () => {
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        const { AutoSyncScheduler } = require('../../src/sync-auto');
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        const { readNoteSyncLocation, syncLocationString } = require('../../src/note-sync-location');
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        const { syncLocationEstablished } = require('../../src/sync-established');
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        const { noteBaseDir, defaultSyncBaseRoot } = require('../../src/sync-base');
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        const { S3_SYNC_TEXTS } = require('../../src/notes-s3-sync');
        const baseRoot = defaultSyncBaseRoot(home);
        const note = mkNote('synced', { s3BucketPath: 'bkt-one/Fractal/synced', panelWidth: 321, favorites: ['x'] });
        // この PC で一度同期した組（note・bkt-one・Fractal/synced/）の基準
        const established = (bucket: string, prefix: string) => {
            const dir = noteBaseDir(baseRoot, note, bucket, prefix);
            put(path.join(dir, 'base.json'), JSON.stringify({ version: 1, note: path.resolve(note), bucket, prefix, established: true, updatedAt: new Date().toISOString(), files: {} }));
        };
        established('bkt-one', 'Fractal/synced/');
        const baseDirsBefore = fs.readdirSync(baseRoot).sort();
        // 画面の自動同期の数え方（本物）— 同期先は outline.note から（画面の noteSyncLocation と同じ）、基準は sync-established（画面の established と同じ関数）
        const runs: string[] = [];
        const scheduler = new AutoSyncScheduler({
            settings: () => ({ enabled: true, delaySeconds: 30 }),
            autoEnabled: () => true,
            bucketPath: (n: string) => { const loc = readNoteSyncLocation(n); return loc ? syncLocationString(loc) || null : null; },
            watch: () => ({ dispose() { /* */ } }),
            runAuto: async (_n: string, ctx: any) => { runs.push(ctx.bucketPath); return { status: 'ok' }; },
            status: () => undefined,
            notify: () => undefined,
            t: (k: string) => k,
            established: (n: string, loc: string) => syncLocationEstablished(n, loc, baseRoot),
            texts: () => S3_SYNC_TEXTS,
        });
        // 対照: 一度同期した組は起動したときの背景の同期で走る
        expect(await scheduler.runInBackground(note)).toEqual({ status: 'ok' });
        expect(runs).toEqual(['bkt-one/Fractal/synced']);

        const h0 = hashOf(path.join(note, 'outline.note'));
        const stale = await fail('fractal_notes', { ops: [{ op: 'note-sync', note, s3: 'bkt-one/Fractal/other', expectedHash: '0000000000000000' }] });
        expect(stale).toMatchObject({ code: 'CONFLICT', opIndex: 0 });
        expect(hashOf(path.join(note, 'outline.note'))).toBe(h0);
        const bad = await fail('fractal_notes', { ops: [{ op: 'note-sync', note, s3: 'Not A Bucket' }] });
        expect(bad).toMatchObject({ code: 'INVALID' });
        expect(await fail('fractal_notes', { ops: [{ op: 'note-sync', note, s3: '' }] })).toMatchObject({ code: 'INVALID' });

        // 新しい同期先
        const r = await ok('fractal_notes', { ops: [{ op: 'note-sync', note, s3: 's3://bkt-one/Fractal/synced-2/', expectedHash: h0 }] });
        expect(r.results[0]).toMatchObject({ location: { kind: 's3', bucketPath: 'bkt-one/Fractal/synced-2', uri: 's3://bkt-one/Fractal/synced-2/' }, established: false });
        expect(r.results[0].autoSync).toContain('一度手で');
        const ledger = readJson(path.join(note, 'outline.note'));
        expect(ledger).toMatchObject({ s3BucketPath: 'bkt-one/Fractal/synced-2', panelWidth: 321, favorites: ['x'], noteTitle: 'synced' });
        // 自動では同期しない（基準の無い組）・plugin は基準を作らない
        expect(await scheduler.runInBackground(note)).toEqual({ status: 'needs-manual' });
        expect(runs.length).toBe(1);
        expect(fs.readdirSync(baseRoot).sort()).toEqual(baseDirsBefore);
        // 画面で一度手で同期した（基準ができた）組なら自動で同期する
        established('bkt-one', 'Fractal/synced-2/');
        expect(await scheduler.runInBackground(note)).toEqual({ status: 'ok' });
        expect(runs).toEqual(['bkt-one/Fractal/synced', 'bkt-one/Fractal/synced-2']);
        // 前の組に戻す — もう同期した組なので established: true
        const back = await ok('fractal_notes', { ops: [{ op: 'note-sync', note, s3: 'bkt-one/Fractal/synced' }] });
        expect(back.results[0]).toMatchObject({ established: true });
        scheduler.dispose();

        // Google Drive を外す — 画面の gdriveUnlink（NotesFileManager.saveGoogleDriveFolder(null)）と同じ欄・S3 のパスはそのまま
        const drive = { id: 'drive-folder-1', name: 'drv' };
        const dn = mkNote('drv', { s3BucketPath: 'bkt-two/x', googleDriveFolder: drive });
        const twin = mkNote('drv-twin', { s3BucketPath: 'bkt-two/x', googleDriveFolder: drive });
        const un = await ok('fractal_notes', { ops: [{ op: 'note-sync', note: dn, gdrive: null }] });
        expect(un.results[0]).toMatchObject({ previous: { kind: 'gdrive', folder: drive }, location: { kind: 's3', bucketPath: 'bkt-two/x' } });
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        const { NotesFileManager } = require('../../src/shared/notes-file-manager');
        const fm = new NotesFileManager(twin);
        fm.getStructure();
        fm.saveGoogleDriveFolder(null);
        const pick = (o: any) => ({ s3BucketPath: o.s3BucketPath, googleDriveFolder: o.googleDriveFolder });
        expect(pick(readJson(path.join(dn, 'outline.note')))).toEqual(pick(readJson(path.join(twin, 'outline.note'))));
        expect(pick(readJson(path.join(dn, 'outline.note')))).toEqual({ s3BucketPath: 'bkt-two/x', googleDriveFolder: null });
        // もう外れている — 何も書かない
        const h1 = hashOf(path.join(dn, 'outline.note'));
        expect((await ok('fractal_notes', { ops: [{ op: 'note-sync', note: dn, gdrive: null }] })).results[0]).toMatchObject({ unchanged: true });
        expect(hashOf(path.join(dn, 'outline.note'))).toBe(h1);
        // Drive のノートに S3 のパスを保存 — Drive は外れる（画面の「S3 で同期する」→「保存」と同じ）
        const dn2 = mkNote('drv2', { googleDriveFolder: drive });
        await ok('fractal_notes', { ops: [{ op: 'note-sync', note: dn2, s3: 'bkt-two/Fractal/drv2' }] });
        expect(pick(readJson(path.join(dn2, 'outline.note')))).toEqual({ s3BucketPath: 'bkt-two/Fractal/drv2', googleDriveFolder: null });
    });

    test('MRP-AC-4 Fractal の同期先（全体）を有効にしても、同期先をまだ持たないノートは自動で同期しない（最初の手動の同期・すべて同期でノートに書かれる）— fractal_list_notes の sync に出る', async () => {
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        const { AutoSyncScheduler } = require('../../src/sync-auto');
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        const { readNoteSyncLocation, syncLocationString } = require('../../src/note-sync-location');
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        const { S3_SYNC_TEXTS } = require('../../src/notes-s3-sync');
        const note = mkNote('fresh');
        const list = mkList('team', { version: 1, notes: [note] });
        await ok('fractal_notes', { fractal: list, ops: [{ op: 'sync', enabled: true, target: 's3', autoSync: true, s3Location: 'team-bucket' }] });
        const runs: string[] = [];
        const scheduler = new AutoSyncScheduler({
            settings: () => ({ enabled: true, delaySeconds: 30 }), autoEnabled: () => true,
            bucketPath: (n: string) => { const loc = readNoteSyncLocation(n); return loc ? syncLocationString(loc) || null : null; },
            watch: () => ({ dispose() { /* */ } }), runAuto: async (_n: string, ctx: any) => { runs.push(ctx.bucketPath); return { status: 'ok' }; },
            status: () => undefined, notify: () => undefined, t: (k: string) => k, established: () => true, texts: () => S3_SYNC_TEXTS,
        });
        expect(await scheduler.runInBackground(note)).toBeNull();   // 同期先が無い — 何もしない
        expect(runs).toEqual([]);
        scheduler.dispose();
        expect(readJson(path.join(note, 'outline.note')).s3BucketPath).toBeUndefined();   // plugin はノートに同期先を書かない
        const ln = await ok('fractal_list_notes', { folders: [note] });
        expect(ln.notes[0].sync).toMatchObject({
            location: null, fractals: [{ path: list, name: 'team', sync: { enabled: true, target: 's3', autoSync: true, s3Location: 'team-bucket' } }],
            effective: { source: 'fractal', location: { kind: 's3', bucketPath: 'team-bucket/Fractal/' + path.basename(note) } },
        });
        expect(ln.notes[0].sync.effective.firstSync).toContain('自動同期はしません');
    });
});

// ═══════════════════════════════════════════════════════════════════════════
// MRP-AC-5 fractal_folder
// ═══════════════════════════════════════════════════════════════════════════

const PNG = Buffer.from('89504e470d0a1a0a0000000d4948445200000001000000010806000000' + '1f15c4890000000d49444154789c6360000000000200015e2a2c2a0000000049454e44ae426082', 'hex');

/** note と、そのツリーに登録したリンクしたフォルダ（中に md + 画像 + 添付・フォルダ・テキスト） */
function mkLinked(name: string): { note: string; linked: string; linkId: string } {
    const linked = mkdir(`${name}-linked`);
    put(path.join(linked, 'a.md'), '# A\n\n![](images/p.png)\n\n[📎 f.pdf](files/f.pdf)\n');
    put(path.join(linked, 'images', 'p.png'), PNG);
    put(path.join(linked, 'files', 'f.pdf'), '%PDF-1.4 test');
    put(path.join(linked, 'b.txt'), 'bee');
    put(path.join(linked, 'sub', 'inner.txt'), 'inner');
    const linkId = 'lnk1';
    const note = mkNote(`${name}-note`, { rootIds: [linkId], items: { [linkId]: { type: 'file', id: linkId, title: 'docs', ext: 'folder', folderPath: linked } } });
    return { note, linked, linkId };
}
/** 写しの名前の時刻（正典が画像の写しに付ける copy-<ms>- — 2 回の操作で同じにならない）をそろえる */
const normTime = (t: string) => t.replace(/copy-\d{10,}-/g, 'copy-T-');
/** フォルダの中身（相対パス → 中身。フォルダは '/'・文字のファイルは文字・symlink は先。写しの名前の時刻はそろえる） */
function snapshotDir(dir: string): Record<string, string> {
    const out: Record<string, string> = {};
    const rec = (d: string, rel: string) => {
        for (const e of fs.readdirSync(d, { withFileTypes: true }).sort((x, y) => x.name.localeCompare(y.name))) {
            const r = normTime(rel ? `${rel}/${e.name}` : e.name);
            const abs = path.join(d, e.name);
            if (e.isSymbolicLink()) { out[r] = `symlink:${fs.readlinkSync(abs)}`; } else if (e.isDirectory()) { out[r + '/'] = ''; rec(abs, rel ? `${rel}/${e.name}` : e.name); } else if (/\.(md|txt|json|note|out|html|canvas)$/i.test(e.name)) { out[r] = normTime(fs.readFileSync(abs, 'utf8')); } else { out[r] = fs.readFileSync(abs).toString('base64'); }
        }
    };
    rec(dir, '');
    return out;
}
/** 台帳の項目（id を除いた中身 — 並びはツリーの順） */
function treeShape(note: string): unknown[] {
    const s = readJson(path.join(note, 'outline.note'));
    const walk = (ids: string[]): unknown[] => ids.map((id) => {
        const it = s.items[id];
        const { id: _id, childIds, folderPath, ...rest } = it;
        void _id;
        return { ...rest, ...(folderPath ? { folderPath: 'LINK' } : {}), ...(childIds ? { children: walk(childIds) } : {}) };
    });
    return walk(s.rootIds);
}
/** 画面のフォルダビューの deps（notesEditorProvider の folderViewDeps / folderMoveDeps と同じ形 — ゴミ箱はフォルダへ退避） */
function uiFolderDeps(trash: string) {
    const errors: string[] = [];
    const trashDelete = async (abs: string) => { fs.mkdirSync(trash, { recursive: true }); fs.renameSync(abs, path.join(trash, `${Date.now().toString(36)}-${path.basename(abs)}`)); };
    const viewDeps = (name?: string) => ({
        showInputBox: async () => name, showErrorMessage: (m: string) => { errors.push(m); }, t: () => undefined, trashDelete,
        openMdInSidePanel: () => undefined, openViewerPanel: () => undefined, openExternal: () => undefined, ensureResourceRoot: () => undefined,
        renameFs: (a: string, b: string) => fs.renameSync(a, b), revealInOS: () => undefined, clipboardWriteText: () => undefined,
    });
    const moveDeps = { showErrorMessage: (m: string) => { errors.push(m); }, t: () => undefined, trashDelete, toDisplayUri: (p: string) => p };
    return { errors, viewDeps, moveDeps };
}

test.describe('MRP-AC-5 fractal_folder: リンクしたフォルダの中', () => {
    test('MRP-AC-5 作る・移動（md は資産ごと）・複製・改名・削除（ゴミ箱）・note のツリーへの取り込みが、画面のフォルダビューの正典を画面の deps で同じ並びに直にかけた結果と同じ中身', async () => {
        const m = mkLinked('fv-mcp');
        const u = mkLinked('fv-ui');
        const r = await ok('fractal_folder', {
            noteDir: m.note, link: 'docs', expectedHash: hashOf(path.join(m.note, 'outline.note')),
            ops: [
                { op: 'create', name: '2026' },
                { op: 'create', kind: 'md', parent: '2026', name: 'plan' },
                { op: 'move', path: 'a.md', to: '2026' },
                { op: 'copy', path: 'b.txt' },
                { op: 'rename', path: 'b.txt', name: 'c.txt' },
                { op: 'copy', path: 'c.txt', to: 'sub' },
                { op: 'delete', path: 'sub/inner.txt' },
                { op: 'import', path: '2026/a.md' },
                { op: 'import', path: 'sub' },
            ],
        });
        expect(r.results.map((x: any) => x.op)).toEqual(['create', 'create', 'move', 'copy', 'rename', 'copy', 'delete', 'import', 'import']);
        expect(r.results[0].created).toEqual([{ path: '2026', absPath: path.join(m.linked, '2026') }]);
        expect(r.results[1].created).toEqual([{ path: '2026/plan.md', absPath: path.join(m.linked, '2026', 'plan.md') }]);
        // 動かした先にできたもの（md と、一緒に運んだ資産の images/・files/ — fv の md の隣の置き方）
        expect(r.results[2].moved).toEqual(['a.md', 'files', 'images'].map((n) => ({ path: `2026/${n}`, absPath: path.join(m.linked, '2026', n) })));
        expect(r.results[3].copied.map((x: any) => x.path)).toEqual(['b-1.txt']);
        expect(r.results[7].itemIds.length).toBe(1);
        expect(r.trashed.length).toBeGreaterThan(0);

        // 画面で同じ並び（notes-message-handler が re-export する正典 — 画面の provider が呼ぶもの）
        const v = makeVscodeStub();
        const MH = loadWithStub(v.stub, '../../src/shared/notes-message-handler');
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        const { NotesFileManager } = require('../../src/shared/notes-file-manager');
        const fm = new NotesFileManager(u.note);
        fm.getStructure();
        const d = uiFolderDeps(path.join(tmpRoot, '_ui_trash'));
        const sender = { postMessage: () => undefined };
        expect(await MH.folderViewCreate(fm, u.linkId, '', 'folder', d.viewDeps('2026'), sender)).toBe(true);
        expect(await MH.folderViewCreate(fm, u.linkId, '2026', 'md', d.viewDeps('plan'), sender)).toBe(true);
        expect(await MH.folderViewMove(fm, u.linkId, 'a.md', '2026', d.viewDeps(), sender, d.moveDeps, 'move')).toBe(true);
        expect(await MH.folderViewDuplicate(fm, u.linkId, 'b.txt', d.viewDeps(), sender)).toBe(true);
        expect(await MH.folderViewRename(fm, u.linkId, 'b.txt', 'c.txt', d.viewDeps(), sender)).toBe(true);
        expect(await MH.folderViewMove(fm, u.linkId, 'c.txt', 'sub', d.viewDeps(), sender, d.moveDeps, 'copy')).toBe(true);
        expect(await MH.folderViewDelete(fm, u.linkId, 'sub/inner.txt', d.viewDeps(), sender)).toBe(true);
        expect(await MH.folderViewMoveToTree(fm, u.linkId, '2026/a.md', null, 0, d.moveDeps, sender)).toBe(true);
        expect(await MH.folderViewMoveToTree(fm, u.linkId, 'sub', null, 0, d.moveDeps, sender)).toBe(true);
        expect(d.errors).toEqual([]);
        // リンクしたフォルダの中身・note の台帳（id を除く）・note の images / files / md が同じ
        expect(snapshotDir(m.linked)).toEqual(snapshotDir(u.linked));
        expect(treeShape(m.note)).toEqual(treeShape(u.note));
        const noteFiles = (n: string) => Object.fromEntries(Object.entries(snapshotDir(n)).filter(([k]) => !k.startsWith('outline.note') && !/\.md$/.test(k)));
        expect(noteFiles(m.note)).toEqual(noteFiles(u.note));
        const mdOf = (n: string) => Object.entries(snapshotDir(n)).filter(([k]) => /\.md$/.test(k)).map(([, v2]) => v2).sort();
        expect(mdOf(m.note)).toEqual(mdOf(u.note));
        expect(mdOf(m.note).join('\n')).toMatch(/!\[\]\(images\/[^)]*p\.png\)/);
        // 動かした md の資産も一緒に動いた（元の images/ files/ はゴミ箱へ — ほかが使っていない）
        expect(fs.readdirSync(path.join(m.linked, '2026', 'images')).some((n) => n.endsWith('p.png'))).toBe(true);
        expect(fs.existsSync(path.join(m.linked, 'images', 'p.png'))).toBe(false);
        // 消したものは OS のゴミ箱（この試験では FRACTAL_TRASH_DIR）
        expect(fs.readdirSync(trashDir).some((n) => n.endsWith('inner.txt'))).toBe(true);
    });

    test('MRP-AC-5 登録した先の外・`..`・symlink（途中も）・隠し（「隠しファイルを表示」でないとき）は断る（何も書かない）。リンク先が note 自身・その中なら書かない', async () => {
        const m = mkLinked('fv-guard');
        const outside = mkdir('fv-outside');
        put(path.join(outside, 'secret.txt'), 'out');
        fs.symlinkSync(path.join(outside, 'secret.txt'), path.join(m.linked, 'ln.txt'));
        fs.symlinkSync(outside, path.join(m.linked, 'lnd'));
        put(path.join(m.linked, '.hidden.txt'), 'h');
        const before = snapshotDir(m.linked);
        const outsideBefore = snapshotDir(outside);
        const cases: Array<[object, string]> = [
            [{ op: 'delete', path: '../fv-outside/secret.txt' }, 'OUTSIDE_NOTES'],
            [{ op: 'delete', path: path.join(outside, 'secret.txt') }, 'OUTSIDE_NOTES'],
            [{ op: 'delete', path: 'sub/../b.txt' }, 'OUTSIDE_NOTES'],
            [{ op: 'delete', path: 'ln.txt' }, 'OUTSIDE_NOTES'],
            [{ op: 'rename', path: 'lnd/secret.txt', name: 'x.txt' }, 'OUTSIDE_NOTES'],
            [{ op: 'move', path: 'b.txt', to: 'lnd' }, 'OUTSIDE_NOTES'],
            [{ op: 'delete', path: '.hidden.txt' }, 'INVALID'],
            [{ op: 'create', name: '.dot' }, 'INVALID'],
            [{ op: 'create', name: 'a/b' }, 'INVALID'],
            [{ op: 'rename', path: 'b.txt', name: '..' }, 'INVALID'],
            [{ op: 'delete', path: '' }, 'INVALID'],
            [{ op: 'import', path: 'ln.txt' }, 'OUTSIDE_NOTES'],
        ];
        for (const [op, code] of cases) {
            const e = await fail('fractal_folder', { noteDir: m.note, link: 'docs', ops: [op] });
            expect(e.code, `${JSON.stringify(op)} → ${JSON.stringify(e)}`).toBe(code);
        }
        expect(snapshotDir(m.linked)).toEqual(before);
        expect(snapshotDir(outside)).toEqual(outsideBefore);
        // 対照: 中のふつうのファイルは消せる
        await ok('fractal_folder', { noteDir: m.note, link: 'docs', ops: [{ op: 'delete', path: 'b.txt' }] });
        expect(fs.existsSync(path.join(m.linked, 'b.txt'))).toBe(false);
        // 「隠しファイルを表示」にしたリンクしたフォルダの隠しは扱える（画面に出る）— 画面の sidecar（正典 saveFolderViewShowHidden）
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        require('../../src/shared/folderview-state').saveFolderViewShowHidden(m.linked, true);
        await ok('fractal_folder', { noteDir: m.note, link: 'docs', ops: [{ op: 'rename', path: '.hidden.txt', name: '.shown.txt' }] });
        expect(fs.existsSync(path.join(m.linked, '.shown.txt'))).toBe(true);
        // symlink は隠しを表示しても扱わない
        expect((await fail('fractal_folder', { noteDir: m.note, link: 'docs', ops: [{ op: 'delete', path: 'ln.txt' }] })).code).toBe('OUTSIDE_NOTES');
        // リンク先が note 自身・その中・それを含むフォルダ
        for (const [where, title] of [['self', 'self'], ['inner', 'inner'], ['parent', 'parent']] as const) {
            const n = mkNote(`fv-bad-${where}`);
            const target = where === 'self' ? n : where === 'inner' ? path.join(n, 'inside') : path.dirname(n);
            fs.mkdirSync(target, { recursive: true });
            const s = readJson(path.join(n, 'outline.note'));
            s.rootIds = ['L']; s.items = { L: { type: 'file', id: 'L', title, ext: 'folder', folderPath: target } };
            put(path.join(n, 'outline.note'), JSON.stringify(s));
            const e = await fail('fractal_folder', { noteDir: n, link: title, ops: [{ op: 'create', name: 'x' }] });
            expect(e.code, where).toBe('OUTSIDE_NOTES');
            expect(fs.existsSync(path.join(target, 'x')), where).toBe(false);
        }
        // folderLink でない項目・無い link
        expect((await fail('fractal_folder', { noteDir: m.note, link: 'nothing', ops: [{ op: 'create', name: 'x' }] })).code).toBe('NOT_FOUND');
    });

    test('MRP-AC-5 取り込みは秘密の置き場のファイル（鍵の名前・.env・~/.ssh — md から一緒に写すものも）を note に写さない（INVALID・何も書かない）', async () => {
        const m = mkLinked('fv-secret');
        put(path.join(m.linked, 'keys', 'id_rsa'), '-----BEGIN KEY-----');
        put(path.join(m.linked, 'leak.md'), '# Leak\n\n[📎 id_rsa](keys/id_rsa)\n');
        const noteBefore = snapshotDir(m.note);
        for (const p of ['keys/id_rsa', 'keys', 'leak.md']) {
            const e = await fail('fractal_folder', { noteDir: m.note, link: 'docs', ops: [{ op: 'import', path: p }] });
            expect(e.code, `${p} → ${JSON.stringify(e)}`).toBe('INVALID');
            expect(e.reason, p).toBe('secret-path');
            expect(snapshotDir(m.note), p).toEqual(noteBefore);
        }
        // 対照: 秘密でないものは取り込める
        await ok('fractal_folder', { noteDir: m.note, link: 'docs', ops: [{ op: 'import', path: 'b.txt' }] });
        expect(treeShape(m.note)).toEqual([expect.objectContaining({ type: 'file', ext: 'file', title: 'b.txt' }), { type: 'file', title: 'docs', ext: 'folder', folderPath: 'LINK' }]);
        expect(fs.existsSync(path.join(m.note, 'files', 'b.txt'))).toBe(true);
    });
});

// ═══════════════════════════════════════════════════════════════════════════
// MRP-AC-7 失敗したら何も書かない・CONFLICT・strict・上限・dryRun・一覧と同期の設定を返す・説明
// ═══════════════════════════════════════════════════════════════════════════

test.describe('MRP-AC-7 fractal_notes / fractal_folder: 全部通るか何も書かないか・CONFLICT・strict・上限・dryRun・読む口・説明', () => {
    test('MRP-AC-7 ops の途中で失敗したら何も書かない（一覧・作った一覧・リンクしたフォルダ・note の台帳を記録から戻す）', async () => {
        const [A, B] = [mkNote('rb-a'), mkNote('rb-b')];
        const list = mkList('rollback', { version: 1, notes: [A] });
        const h = hashOf(list);
        const e = await fail('fractal_notes', { fractal: list, ops: [{ op: 'add', note: B }, { op: 'sync', enabled: true }, { op: 'remove', note: path.join(tmpRoot, 'missing') }] });
        expect(e).toMatchObject({ code: 'NOT_FOUND', opIndex: 2 });
        expect(hashOf(list)).toBe(h);
        expect(e.rollbackFailed).toBeUndefined();
        // 作った一覧も残らない（hard link で作る正典 createRegistryFile — 記録に載る）
        const made = path.join(home, '.fractal', 'gone.fractal');
        const e2 = await fail('fractal_notes', { create: 'gone', ops: [{ op: 'add', note: A }, { op: 'remove', note: B }] });
        expect(e2).toMatchObject({ code: 'NOT_FOUND', opIndex: 1 });
        expect(fs.existsSync(made)).toBe(false);
        expect(fs.readdirSync(path.join(home, '.fractal')).filter((n) => n.includes('gone'))).toEqual([]);
        // note-sync と一覧をまたいでも
        const n = mkNote('rb-n', { s3BucketPath: 'bkt-one/a' });
        const nh = hashOf(path.join(n, 'outline.note'));
        const e3 = await fail('fractal_notes', { fractal: list, ops: [{ op: 'note-sync', note: n, s3: 'bkt-one/b' }, { op: 'add', note: '/' }] });
        expect(e3).toMatchObject({ code: 'INVALID', opIndex: 1 });
        expect(hashOf(path.join(n, 'outline.note'))).toBe(nh);
        expect(hashOf(list)).toBe(h);
        // fractal_folder: 作ったフォルダ・動かしたもの・取り込んだ台帳も戻る
        const m = mkLinked('rb-fv');
        const lb = snapshotDir(m.linked);
        const nb = snapshotDir(m.note);
        const e4 = await fail('fractal_folder', { noteDir: m.note, link: 'docs', ops: [{ op: 'create', name: 'x' }, { op: 'move', path: 'b.txt', to: 'x' }, { op: 'import', path: 'sub' }, { op: 'rename', path: 'missing.txt', name: 'y' }] });
        expect(e4).toMatchObject({ code: 'NOT_FOUND', opIndex: 3 });
        expect(snapshotDir(m.linked)).toEqual(lb);
        expect(snapshotDir(m.note)).toEqual(nb);
    });

    test('MRP-AC-7 古い contentHash は CONFLICT・一番上の引数も strict（綴りの違う欄は断る）・上限・dryRun は書かない', async () => {
        const [A, B] = [mkNote('cf-a'), mkNote('cf-b')];
        const list = mkList('conflict', { version: 1, notes: [A] });
        const h = hashOf(list);
        expect(await fail('fractal_notes', { fractal: list, expectedHash: 'ffffffffffffffff', ops: [{ op: 'add', note: B }] })).toMatchObject({ code: 'CONFLICT' });
        expect(hashOf(list)).toBe(h);
        // strict: 一番上・op の中
        for (const args of [
            { fractal: list, dryrun: true, ops: [{ op: 'add', note: B }] },
            { fractal: list, expected_hash: h, ops: [{ op: 'add', note: B }] },
            { fractal: list, ops: [{ op: 'add', note: B, befor: A }] },
            { fractal: list, ops: [{ op: 'nope', note: B }] },
        ]) {
            const r = await c.call('fractal_notes', args);
            expect(r.isError, JSON.stringify(args)).toBe(true);
            expect(hashOf(list)).toBe(h);
        }
        const m = mkLinked('cf-fv');
        expect(await fail('fractal_folder', { noteDir: m.note, link: 'docs', expectedHash: 'ffffffffffffffff', ops: [{ op: 'delete', path: 'b.txt' }] })).toMatchObject({ code: 'CONFLICT' });
        expect((await fail('fractal_folder', { noteDir: m.note, link: 'docs', ops: [{ op: 'delete', path: 'b.txt', expectedHash: 'ffffffffffffffff' }] })).code).toBe('CONFLICT');
        expect(fs.existsSync(path.join(m.linked, 'b.txt'))).toBe(true);
        expect((await c.call('fractal_folder', { noteDir: m.note, link: 'docs', dry_run: true, ops: [{ op: 'delete', path: 'b.txt' }] })).isError).toBe(true);
        expect((await c.call('fractal_folder', { noteDir: m.note, link: 'docs', ops: [{ op: 'delete', path: 'b.txt', recursive: true }] })).isError).toBe(true);
        expect(fs.existsSync(path.join(m.linked, 'b.txt'))).toBe(true);
        // op の expectedHash が今の中身なら通る
        await ok('fractal_folder', { noteDir: m.note, link: 'docs', ops: [{ op: 'rename', path: 'b.txt', name: 'b2.txt', expectedHash: hashOf(path.join(m.linked, 'b.txt')) }] });
        // 上限
        const many = Array.from({ length: 201 }, () => ({ op: 'add', note: B }));
        expect((await c.call('fractal_notes', { fractal: list, ops: many })).isError).toBe(true);
        const manyF = Array.from({ length: 101 }, (_x, i) => ({ op: 'create', name: `d${i}` }));
        expect((await c.call('fractal_folder', { noteDir: m.note, link: 'docs', ops: manyF })).isError).toBe(true);
        expect(fs.existsSync(path.join(m.linked, 'd0'))).toBe(false);
        // dryRun: 書かずに結果だけ
        const dry = await ok('fractal_notes', { fractal: list, dryRun: true, ops: [{ op: 'add', note: B }, { op: 'sync', enabled: true }] });
        expect(dry.dryRun).toBe(true);
        expect(dry.fractal.notes).toEqual([A, B]);
        expect(dry.fractal.contentHash).toBeUndefined();
        expect(dry.changed.map((x: any) => x.absPath)).toEqual([list]);
        expect(hashOf(list)).toBe(h);
        const dryF = await ok('fractal_folder', { noteDir: m.note, link: 'docs', dryRun: true, ops: [{ op: 'delete', path: 'b2.txt' }, { op: 'import', path: 'a.md' }] });
        expect(dryF.dryRun).toBe(true);
        expect(dryF.trashed).toEqual([path.join(m.linked, 'b2.txt')]);
        expect(fs.existsSync(path.join(m.linked, 'b2.txt'))).toBe(true);
        expect(treeShape(m.note)).toEqual([{ type: 'file', title: 'docs', ext: 'folder', folderPath: 'LINK' }]);
    });

    test('MRP-AC-7 fractal_list_folders が一覧（fractals）と同期の設定を・fractal_list_notes が各ノートの同期先と established を返す', async () => {
        const A = mkNote('ls-a', { s3BucketPath: 'bkt-ls/Fractal/ls-a' });
        const list = mkList('listing', { version: 1, notes: [A], sync: { enabled: true, target: 'gdrive', autoSync: false } });
        const lf = await ok('fractal_list_folders', {});
        expect(Array.isArray(lf.folders)).toBe(true);
        expect(lf.fractals.find((f: any) => f.path === list)).toEqual({
            path: list, name: 'listing', contentHash: hashOf(list), notes: [A], sync: { enabled: true, target: 'gdrive', autoSync: false }, writable: true,
        });
        const ln = await ok('fractal_list_notes', { folders: [A] });
        expect(ln.notes[0].sync).toMatchObject({
            location: { kind: 's3', bucketPath: 'bkt-ls/Fractal/ls-a', uri: 's3://bkt-ls/Fractal/ls-a/' }, established: false,
            fractals: [{ path: list, name: 'listing' }], effective: { source: 'note' },
        });
    });

    test('MRP-AC-7 説明: tools/list に fractal_notes / fractal_folder の op と例・references/notes.md と SKILL.md・structure.md に新しい tool の行があり、「次回に回した」が残らない', async () => {
        const r = await c.request('tools/list', {});
        const tools = r.result.tools as Array<{ name: string; description: string; inputSchema: any }>;
        const notes = tools.find((t) => t.name === 'fractal_notes')!;
        const folder = tools.find((t) => t.name === 'fractal_folder')!;
        for (const w of ['add', 'remove', 'move', 'sync', 'note-sync', '例', '~/.fractal', '一度手で', 'READ_ONLY']) { expect(notes.description, w).toContain(w); }
        for (const w of ['create', 'rename', 'move', 'copy', 'delete', 'import', '例', 'symlink', 'ゴミ箱']) { expect(folder.description, w).toContain(w); }
        expect(notes.inputSchema.additionalProperties).toBe(false);
        expect(folder.inputSchema.additionalProperties).toBe(false);
        const skillDir = path.join(ROOT, 'agent-capability', 'plugin', 'skills', 'fractal');
        const md = fs.readFileSync(path.join(skillDir, 'references', 'notes.md'), 'utf8');
        for (const w of ['fractal_notes', 'fractal_folder', 'note-sync', 'import', '一度手で', '~/.fractal', 'symlink']) { expect(md, w).toContain(w); }
        const skill = fs.readFileSync(path.join(skillDir, 'SKILL.md'), 'utf8');
        const structure = fs.readFileSync(path.join(skillDir, 'references', 'structure.md'), 'utf8');
        for (const doc of [skill, structure]) {
            expect(doc).toContain('fractal_notes');
            expect(doc).toContain('fractal_folder');
            expect(doc).toContain('references/notes.md');
        }
        for (const doc of [skill, structure, md, notes.description, folder.description]) { expect(doc).not.toMatch(/次回に回/); }
    });
});
