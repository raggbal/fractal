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
import { S3Client } from '@aws-sdk/client-s3';
import { FakeS3 } from '../utils/fake-s3';
import { FakeDrive } from '../utils/fake-drive';
import { makeProviderHost, type FakePanel, type Msg, type ShownMessage } from '../utils/notes-provider-host';
import { s3SyncBaseEstablished } from '../../src/notes-s3-sync';
import { gdriveSyncBaseEstablished } from '../../src/notes-gdrive-sync';
import { writeNoteSyncLocation } from '../../src/note-sync-location';
import { t as i18n, initLocale as initI18n } from '../../src/i18n/messages';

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

/** MCP の子プロセスの env（HOME・デスクトップ版の userData・XDG も一時の HOME の中 — ユーザーの設定を読まない・書かない） */
function clientEnv(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
    return {
        HOME: home, USERPROFILE: home, FRACTAL_TRASH_DIR: trashDir,
        XDG_CONFIG_HOME: path.join(home, '.config'), APPDATA: path.join(home, 'AppData', 'Roaming'), ...extra,
    };
}

let c: McpTestClient;
test.beforeEach(async () => {
    expect(fs.existsSync(MCP_SERVER), 'plugin/server/server.mjs が無い（npm run compile か node agent-capability/server-src/build.mjs）').toBe(true);
    c = new McpTestClient(clientEnv());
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
/** 一時の HOME の中の、OS ごとのアプリの設定の置き場（macOS・Linux・Windows の 3 つとも置く — どの OS でも同じ試験） */
function appDataFiles(...rel: string[]): string[] {
    return [path.join(home, 'Library', 'Application Support', ...rel), path.join(home, '.config', ...rel), path.join(home, 'AppData', 'Roaming', ...rel)];
}
/** デスクトップ版の Fractal List に一覧を登録する（一時の HOME の userData/User/globalState.json — 画面が読む所。本物の設定には書かない）。戻すと消す */
function registerInDesktop(lists: string[]): () => void {
    const files = appDataFiles('Fractal', 'User', 'globalState.json');
    for (const f of files) { put(f, JSON.stringify({ notesRegistries: lists })); }
    return () => { for (const f of files) { try { fs.rmSync(f); } catch { /* 無い */ } } };
}
/** fractal_list_folders の登録簿に note を載せる（一時の HOME の Electron 版の設定 notesFolders — CLI が読む所）。戻すと消す */
function registerNotesForCli(notes: string[]): () => void {
    const files = appDataFiles('fractal-desktop', 'config.json');
    for (const f of files) { put(f, JSON.stringify({ notesFolders: notes })); }
    return () => { for (const f of files) { try { fs.rmSync(f); } catch { /* 無い */ } } };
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
        // 2026-12-16 見直し 7: 実効の同期先は画面の Fractal List に登録した一覧だけから（登録していない一覧の設定は画面も使わない）
        const ln0 = await ok('fractal_list_notes', { folders: [note] });
        expect(ln0.notes[0].sync).toMatchObject({
            location: null, fractals: [{ path: list, name: 'team', registered: false, sync: { enabled: true, target: 's3', autoSync: true, s3Location: 'team-bucket' } }],
            effective: { source: 'none' },
        });
        // デスクトップ版の Fractal List に登録すると（一時の HOME の userData — 画面が読むのと同じ所）、その一覧の同期先が実効になる
        const undo = registerInDesktop([list]);
        try {
            const ln = await ok('fractal_list_notes', { folders: [note] });
            expect(ln.notes[0].sync).toMatchObject({
                location: null, fractals: [{ path: list, name: 'team', registered: true, sync: { enabled: true, target: 's3', autoSync: true, s3Location: 'team-bucket' } }],
                effective: { source: 'fractal', location: { kind: 's3', bucketPath: 'team-bucket/Fractal/' + path.basename(note) } },
            });
            expect(ln.notes[0].sync.effective.firstSync).toContain('自動同期はしません');
        } finally { undo(); }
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

// ═══════════════════════════════════════════════════════════════════════════
// 2026-12-16 の見直し（3 回目 c の指摘 1〜13 — 6 は除く — と、3 回目 a・b の見直しの A・B・C）
// ═══════════════════════════════════════════════════════════════════════════

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
// eslint-disable-next-line @typescript-eslint/no-var-requires
const CM = require('../../src/shared/canvas-model.js');
const IS_MAC = process.platform === 'darwin';
/** 最後の名前を大文字にした書き方（macOS は同じフォルダ — APFS の既定は大文字小文字を区別しない） */
const upperLast = (p: string) => path.join(path.dirname(p), path.basename(p).toUpperCase());
const trashList = () => (fs.existsSync(trashDir) ? fs.readdirSync(trashDir).sort() : []);
/** キャンバスのファイル（正典 createCanvas + item） */
function putCanvas(p: string, items: object[]): void {
    const cv = CM.createCanvas({ id: `cv${++seq}`, title: 'Board' });
    cv.items = items;
    put(p, CM.serializeCanvas(cv));
}
/** ファイルのカード（src = キャンバスのフォルダからの相対パス） */
const fileCard = (id: string, src: string) => ({ id, type: 'file', x: 0, y: 0, w: 240, h: 64, src, name: path.basename(src), size: 10 });
/** FRACTAL_TEST_PAUSE_BEFORE_WRITE_MS を付けた MCP（書く直前に 1 回待つ — その間にこの試験が「画面の保存」をする） */
async function withPausedClient(fn: (cl: McpTestClient) => Promise<void>): Promise<void> {
    const cl = new McpTestClient(clientEnv({ FRACTAL_TEST_PAUSE_BEFORE_WRITE_MS: '2500' }));
    await cl.init();
    try { await fn(cl); } finally { cl.close(); }
}
/** 呼んで、読んだ後・書く直前の待ちの間に edit（画面の保存 — 別のプロセス）をしてから結果を待つ */
async function raceCall(cl: McpTestClient, name: string, args: object, edit: () => void) {
    const pr = cl.call(name, args);
    await sleep(900);
    edit();
    return pr;
}
function N(id: string, text: string, extra: Record<string, unknown> = {}) {
    return { id, parentId: null, children: [], text, tags: [], isPage: false, pageId: null, collapsed: false, checked: null, subtext: '', images: [], filePath: null, ...extra };
}
/** .out の note（plan.out — ツリーに 1 つ） */
function mkOutNote(name: string): { dir: string; out: string } {
    const dir = mkNote(name, { rootIds: ['plan'], items: { plan: { type: 'file', id: 'plan', title: 'Plan' } } });
    const out = path.join(dir, 'plan.out');
    put(out, JSON.stringify({ version: 1, title: 'Plan', pageDir: '.', imageDir: './images', fileDir: './files', rootIds: ['a'], nodes: { a: N('a', 'A') } }, null, 2));
    return { dir, out };
}
/** md の項目が 1 つの note */
function mkMdNote(name: string, body = '# Doc\n\nbody\n'): { dir: string; md: string } {
    const dir = mkNote(name, { rootIds: ['doc'], items: { doc: { type: 'file', id: 'doc', title: 'Doc', ext: 'md' } } });
    const md = path.join(dir, 'doc.md');
    put(md, body);
    return { dir, md };
}
/** フォルダの中の .fractal-sync-*.tmp（ゴミ箱へ移す前の保留の名前 — 呼び出しの後に残ってはいけない） */
function stagedLeft(dir: string): string[] {
    const out: string[] = [];
    const rec = (d: string) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { if (e.name.startsWith('.fractal-sync-')) { out.push(path.join(d, e.name)); } else if (e.isDirectory()) { rec(path.join(d, e.name)); } } };
    rec(dir);
    return out;
}
/** 編集した outline.note（画面の保存の代わり — この試験のプロセスが書く） */
function editLedger(dir: string, f: (s: any) => void): void {
    const p = path.join(dir, 'outline.note');
    const s = readJson(p);
    f(s);
    fs.writeFileSync(p, JSON.stringify(s, null, 2));
}

test.describe('MRP-AC-7 見直し A: 読んでから書くまでの間に画面が保存したら CONFLICT（書く共通の口 — 全部の書く tool）', () => {
    test('MRP-AC-7 .out（fractal_add — saveOut）・md（fractal_add の subpage — 作った page md も戻す）・outline.note（fractal_tree — 正典 saveStructure が失敗を握りつぶしても）は、書く直前に disk が読んだ中身から変わっていれば書かずに CONFLICT。画面の中身は残る', async () => {
        test.setTimeout(120_000);
        await withPausedClient(async (cl) => {
            const o = mkOutNote('race-out');
            const r1 = await raceCall(cl, 'fractal_add', { note: o.out, text: 'AI が足す' }, () => {
                const d = readJson(o.out);
                d.nodes.u = N('u', 'USER_EDIT');
                d.rootIds.push('u');
                fs.writeFileSync(o.out, JSON.stringify(d, null, 2));
            });
            expect(r1.isError, r1.text.slice(0, 400)).toBe(true);
            expect(r1.json.error).toMatchObject({ code: 'CONFLICT', absPath: o.out });
            expect(Object.values(readJson(o.out).nodes).map((n: any) => n.text).sort()).toEqual(['A', 'USER_EDIT']);

            const m = mkMdNote('race-md');
            const before = fs.readdirSync(m.dir).sort();
            const r2 = await raceCall(cl, 'fractal_add', { targetMd: m.md, text: 'Sub' }, () => { fs.writeFileSync(m.md, '# Doc\n\nbody\n\nUSER_EDIT\n'); });
            expect(r2.isError, r2.text.slice(0, 400)).toBe(true);
            expect(r2.json.error).toMatchObject({ code: 'CONFLICT', absPath: m.md });
            expect(fs.readFileSync(m.md, 'utf8')).toBe('# Doc\n\nbody\n\nUSER_EDIT\n');
            expect(fs.readdirSync(m.dir).sort(), '作った page md も残さない').toEqual(before);

            const t = mkMdNote('race-tree', '# Doc\n');
            const r3 = await raceCall(cl, 'fractal_tree', { noteDir: t.dir, op: 'set-color', item: 'doc', color: 'red' }, () => { editLedger(t.dir, (s) => { s.noteTitle = 'USER_EDIT'; }); });
            expect(r3.isError, r3.text.slice(0, 400)).toBe(true);
            expect(r3.json.error).toMatchObject({ code: 'CONFLICT', absPath: path.join(t.dir, 'outline.note') });
            const s3 = readJson(path.join(t.dir, 'outline.note'));
            expect(s3.noteTitle).toBe('USER_EDIT');
            expect(s3.items.doc.color).toBeUndefined();
        });
        // 対照: 間に誰も書かなければ書ける（待ちがあっても CONFLICT にしない）
        await withPausedClient(async (cl) => {
            const o = mkOutNote('race-out-ok');
            const r = await cl.call('fractal_add', { note: o.out, text: 'AI が足す' });
            expect(r.isError, r.text.slice(0, 400)).toBe(false);
            expect(Object.values(readJson(o.out).nodes).map((n: any) => n.text).sort()).toEqual(['A', 'AI が足す']);
        });
    });
});

test.describe('MRP-AC-7 見直し 1: ゴミ箱は全部通ってから（2 段 — 途中の失敗では元の所に戻る）', () => {
    test('MRP-AC-7 fractal_folder の md の移動・削除の後の op が失敗したら、動かした元・消したものは元の所に戻り、ゴミ箱に何も入らない（試験のゴミ箱も本物と同じく記録の外）。通れば元の名前でゴミ箱へ・保留の名前は残らない', async () => {
        const m = mkLinked('tr2');
        const lb = snapshotDir(m.linked);
        const t0 = trashList();
        const e = await fail('fractal_folder', { noteDir: m.note, link: 'docs', ops: [{ op: 'move', path: 'a.md', to: 'sub' }, { op: 'delete', path: 'b.txt' }, { op: 'rename', path: 'missing.txt', name: 'y.txt' }] });
        expect(e).toMatchObject({ code: 'NOT_FOUND', opIndex: 2, trashed: [] });
        expect(e.trashUndone).toEqual(expect.arrayContaining([path.join(m.linked, 'a.md'), path.join(m.linked, 'b.txt')]));
        expect(snapshotDir(m.linked)).toEqual(lb);
        expect(trashList(), 'ゴミ箱に何も入らない').toEqual(t0);
        // 通れば元の名前でゴミ箱へ（Finder の「戻す」で元の所へ）・保留の名前は残らない
        const r = await ok('fractal_folder', { noteDir: m.note, link: 'docs', ops: [{ op: 'move', path: 'a.md', to: 'sub' }, { op: 'delete', path: 'b.txt' }] });
        expect(r.trashed).toEqual(expect.arrayContaining([path.join(m.linked, 'a.md'), path.join(m.linked, 'b.txt')]));
        const added = trashList().filter((n) => !t0.includes(n));
        expect(added.some((n) => n.endsWith('-a.md')), JSON.stringify(added)).toBe(true);
        expect(added.some((n) => n.endsWith('-b.txt')), JSON.stringify(added)).toBe(true);
        expect(stagedLeft(m.linked)).toEqual([]);
        expect(r.trashFailed).toBeUndefined();
        // 消した後に同じ名前を作った（元の所が埋まった）ときも、元の名前でゴミ箱へ
        const t1 = trashList();
        const r2 = await ok('fractal_folder', { noteDir: m.note, link: 'docs', ops: [{ op: 'delete', path: 'sub/inner.txt' }, { op: 'create', parent: 'sub', name: 'inner.txt' }] });
        expect(r2.trashed).toEqual([path.join(m.linked, 'sub', 'inner.txt')]);
        expect(fs.statSync(path.join(m.linked, 'sub', 'inner.txt')).isDirectory()).toBe(true);
        expect(trashList().filter((n) => !t1.includes(n)).some((n) => n.endsWith('-inner.txt'))).toBe(true);
        expect(stagedLeft(m.linked)).toEqual([]);
    });

    test('MRP-AC-7 fractal_tree delete（後始末つき）で、消した後の書き込みが CONFLICT になったら、消した md も孤児の画像も元の所に戻り、ゴミ箱に何も入らない', async () => {
        test.setTimeout(120_000);
        await withPausedClient(async (cl) => {
            const t = mkMdNote('tr2-tree', '# Doc\n\n![](images/only.png)\n');
            put(path.join(t.dir, 'images', 'only.png'), PNG);
            const t0 = trashList();
            const r = await raceCall(cl, 'fractal_tree', { noteDir: t.dir, op: 'delete', item: 'doc' }, () => { editLedger(t.dir, (s) => { s.noteTitle = 'USER_EDIT'; }); });
            expect(r.isError, r.text.slice(0, 400)).toBe(true);
            expect(r.json.error.code).toBe('CONFLICT');
            expect(fs.readFileSync(t.md, 'utf8')).toBe('# Doc\n\n![](images/only.png)\n');
            expect(fs.existsSync(path.join(t.dir, 'images', 'only.png'))).toBe(true);
            const s = readJson(path.join(t.dir, 'outline.note'));
            expect(s.noteTitle).toBe('USER_EDIT');
            expect(s.items.doc).toBeTruthy();
            expect(trashList()).toEqual(t0);
            expect(stagedLeft(t.dir)).toEqual([]);
        });
        // 対照: 通れば md と孤児の画像は元の名前でゴミ箱へ
        const t2 = mkMdNote('tr2-tree-ok', '# Doc\n\n![](images/only2.png)\n');
        put(path.join(t2.dir, 'images', 'only2.png'), PNG);
        const t0 = trashList();
        const r2 = await ok('fractal_tree', { noteDir: t2.dir, op: 'delete', item: 'doc' });
        expect(r2.trashed).toEqual([path.join(t2.dir, 'doc.md'), path.join(t2.dir, 'images', 'only2.png')].sort());
        const added = trashList().filter((n) => !t0.includes(n));
        expect(added.some((n) => n.endsWith('-doc.md'))).toBe(true);
        expect(added.some((n) => n.endsWith('-only2.png'))).toBe(true);
        expect(stagedLeft(t2.dir)).toEqual([]);
    });
});

test.describe('MRP-AC-5 見直し 2 / 3 / C: リンクしてよい所だけ（link-folder・relink-folder と fractal_folder が同じ確かめ — 実体のパスで比べる）', () => {
    test('MRP-AC-5 link-folder は、note のフォルダ自身・親・中（大文字小文字・NFC / NFD を変えた書き方も）・ホームとそれを含むフォルダ・秘密の置き場とそれを含むフォルダ・~/.fractal・~/Library（iCloud Drive・~/Library/CloudStorage の中は通す）・ホームの直下の隠しフォルダ・システムのフォルダ・ほかのノートの中・登録したノートを含むフォルダを断る（何も書かない）', async () => {
        const wrap = mkdir('lk-wrap');
        const note = path.join(wrap, 'note');
        put(path.join(note, 'outline.note'), JSON.stringify({ version: 1, noteTitle: 'n', rootIds: [], items: {} }, null, 2));
        fs.mkdirSync(path.join(note, 'inside'));
        const nfcWrap = path.join(tmpRoot, `デザイン-${++seq}`.normalize('NFC'));
        const nfcNote = path.join(nfcWrap, 'note');
        put(path.join(nfcNote, 'outline.note'), JSON.stringify({ version: 1, rootIds: [], items: {} }));
        const other = mkNote('lk-other');
        fs.mkdirSync(path.join(other, 'sub'));
        const projects = mkdir('lk-projects');
        const regNote = path.join(projects, 'noteR');
        put(path.join(regNote, 'outline.note'), JSON.stringify({ version: 1, rootIds: [], items: {} }));
        for (const d of ['.ssh', '.config/gcloud', '.claude', 'Library/Preferences/app', 'Library/Mobile Documents/com~apple~CloudDocs/Docs', 'Library/CloudStorage/Dropbox/Docs']) { fs.mkdirSync(path.join(home, d), { recursive: true }); }
        const undo = registerNotesForCli([note, regNote]);
        try {
            const cases: Array<[string, string, string]> = [
                ['note の親', wrap, 'ancestor'],
                ['note そのもの', note, 'self'],
                ['note の中', path.join(note, 'inside'), 'descendant'],
                ['ホーム', home, 'home'],
                ['ホームを含むフォルダ', tmpRoot, 'home'],
                ['~/.ssh', path.join(home, '.ssh'), 'secret-path'],
                ['~/.config（~/.config/gcloud を含む）', path.join(home, '.config'), 'secret-path'],
                ['~/.fractal', path.join(home, '.fractal'), 'fractal-home'],
                ['~/.claude', path.join(home, '.claude'), 'home-hidden'],
                ['ほかのノート', other, 'inside-note'],
                ['ほかのノートの中', path.join(other, 'sub'), 'inside-note'],
                ['登録したノートを含むフォルダ', projects, 'contains-note'],
            ];
            if (fs.existsSync('/usr/share')) { cases.push(['システムのフォルダ', '/usr/share', 'system']); }
            if (IS_MAC) {
                cases.push(['note の親（大文字）', upperLast(wrap), 'ancestor']);
                cases.push(['note の親（NFD）', nfcWrap.normalize('NFD'), 'ancestor']);
                cases.push(['ホーム（大文字）', upperLast(home), 'home']);
                cases.push(['~/Library の中（アプリの設定）', path.join(home, 'Library', 'Preferences', 'app'), 'library']);
                cases.push(['~/Library/CloudStorage そのもの', path.join(home, 'Library', 'CloudStorage'), 'library']);
                cases.push(['/Applications', '/Applications', 'system']);
            }
            for (const [label, folderPath, reason] of cases) {
                const self = folderPath === nfcWrap.normalize('NFD') ? nfcNote : note;
                const h = hashOf(path.join(self, 'outline.note'));
                const e = await fail('fractal_tree', { noteDir: self, op: 'link-folder', folderPath });
                expect(e.code, `${label} → ${JSON.stringify(e)}`).toBe('INVALID');
                expect(e.reason, label).toBe(reason);
                expect(hashOf(path.join(self, 'outline.note')), label).toBe(h);
            }
            // 対照: iCloud Drive・~/Library/CloudStorage の中のフォルダは利用者の文書の置き場なのでリンクできる（2026-12-16 — ~/Documents と同じ）
            if (IS_MAC) {
                for (const cloud of [path.join(home, 'Library', 'Mobile Documents', 'com~apple~CloudDocs', 'Docs'), path.join(home, 'Library', 'CloudStorage', 'Dropbox', 'Docs')]) {
                    const rc = await ok('fractal_tree', { noteDir: note, op: 'link-folder', folderPath: cloud });
                    expect(rc.folderPath, cloud).toBe(cloud);
                }
            }
            // 対照: ふつうのフォルダはリンクできる・relink-folder も同じ確かめ
            const okDir = mkdir('lk-ok');
            const r = await ok('fractal_tree', { noteDir: note, op: 'link-folder', folderPath: okDir });
            expect(r.folderPath).toBe(okDir);
            const e2 = await fail('fractal_tree', { noteDir: note, op: 'relink-folder', item: r.itemId, folderPath: path.join(home, '.ssh') });
            expect(e2).toMatchObject({ code: 'INVALID', reason: 'secret-path' });
            expect(readJson(path.join(note, 'outline.note')).items[r.itemId].folderPath).toBe(okDir);
            // 説明: リンクはユーザーに確かめてから
            const list = await c.request('tools/list', {});
            const tree = list.result.tools.find((x: any) => x.name === 'fractal_tree');
            expect(tree.description).toContain('ユーザーに確かめてから');
        } finally { undo(); }
    });

    test('MRP-AC-5 fractal_folder は、画面でリンクしてあっても、リンクしてよい所でない先（~/.ssh・ホーム・~/.claude・ほかのノート・大文字で書いた note の親）には書かない（OUTSIDE_NOTES — 何も変えない）', async () => {
        const wrap = mkdir('pl-wrap');
        const other = mkNote('pl-other');
        const targets: Array<[string, string, string]> = [
            ['~/.ssh', path.join(home, '.ssh'), 'secret-path'],
            ['ホーム', home, 'home'],
            ['~/.claude', path.join(home, '.claude'), 'home-hidden'],
            ['ほかのノート', other, 'inside-note'],
        ];
        if (IS_MAC) { targets.push(['note の親（大文字）', upperLast(wrap), 'ancestor']); }
        for (const [label, target, reason] of targets) {
            fs.mkdirSync(target, { recursive: true });
            const probe = path.join(target, `probe-${++seq}.txt`);
            put(probe, 'p');
            // 画面が書いた台帳（folderLink の先 — 画面からはどこでもリンクできる）
            const n = path.join(wrap, `note-${seq}`);
            put(path.join(n, 'outline.note'), JSON.stringify({ version: 1, rootIds: ['L'], items: { L: { type: 'file', id: 'L', title: 'L', ext: 'folder', folderPath: target } } }, null, 2));
            for (const op of [{ op: 'delete', path: path.basename(probe) }, { op: 'create', name: 'x' }, { op: 'rename', path: path.basename(probe), name: 'y.txt' }]) {
                const e = await fail('fractal_folder', { noteDir: n, link: 'L', ops: [op] });
                expect(e.code, `${label} ${JSON.stringify(op)} → ${JSON.stringify(e)}`).toBe('OUTSIDE_NOTES');
                expect(e.reason, label).toBe(reason);
            }
            expect(fs.readFileSync(probe, 'utf8'), label).toBe('p');
            expect(fs.existsSync(path.join(target, 'x')), label).toBe(false);
        }
    });
});

test.describe('MRP-AC-4 見直し 4 / 9: add は実体のパスで確かめて足す・もうあれば足さずに並べ替えだけ', () => {
    test('MRP-AC-4 add は実体のパス（realpath.native）にしてから確かめる — ホーム・その親・~/.fractal・秘密の置き場とそれを含むフォルダは、大文字小文字を変えても足さない。同じフォルダの書き方違い（NFC / NFD・大文字小文字）は 1 つ（already）・ディスクの名前で足す', async () => {
        const list = mkList('canon', { version: 1, notes: [] });
        fs.mkdirSync(path.join(home, '.ssh'), { recursive: true });
        fs.mkdirSync(path.join(home, '.config', 'gcloud'), { recursive: true });
        const h = hashOf(list);
        const cases: Array<[string, string]> = [
            [home, 'home'], [tmpRoot, 'home'], [path.join(home, '.fractal'), 'fractal-home'], [path.join(home, '.ssh'), 'secret-path'], [path.join(home, '.config'), 'secret-path'],
        ];
        if (IS_MAC) { cases.push([upperLast(home), 'home'], [path.join(home, '.FRACTAL'), 'fractal-home'], [path.join(home, '.SSH'), 'secret-path']); }
        for (const [p, reason] of cases) {
            const e = await fail('fractal_notes', { fractal: list, ops: [{ op: 'add', note: p }] });
            expect(e.code, `${p} → ${JSON.stringify(e)}`).toBe('INVALID');
            expect(e.reason, p).toBe(reason);
            expect(hashOf(list), p).toBe(h);
        }
        const base = mkdir('canon-w');
        const work = path.join(base, 'Work');
        const nfd = path.join(base, 'デザイン'.normalize('NFD'));
        fs.mkdirSync(work);
        fs.mkdirSync(nfd);
        await ok('fractal_notes', { fractal: list, ops: [{ op: 'add', note: work }, { op: 'add', note: nfd }] });
        const notes1 = readJson(list).notes;
        expect(notes1.length).toBe(2);
        if (IS_MAC) {
            const r2 = await ok('fractal_notes', { fractal: list, ops: [{ op: 'add', note: path.join(base, 'work') }, { op: 'add', note: path.join(base, 'デザイン'.normalize('NFC')) }] });
            expect(r2.results.map((x: any) => x.already)).toEqual([true, true]);
            expect(readJson(list).notes, '同じフォルダを 2 つ並べない').toEqual(notes1);
            const mixed = path.join(mkdir('canon-v'), 'Mixed');
            fs.mkdirSync(mixed);
            await ok('fractal_notes', { fractal: list, ops: [{ op: 'add', note: upperLast(mixed) }] });
            expect(readJson(list).notes, 'ディスクの名前で足す').toContain(mixed);
            await ok('fractal_notes', { fractal: list, ops: [{ op: 'remove', note: path.join(path.dirname(mixed), 'mixed') }] });
            expect(readJson(list).notes).toEqual(notes1);
        }
    });

    test('MRP-AC-4 もうあるノートを add — 置き場が無ければ何もしない（already）・before / position があれば足さずに並べ替えだけ（already・moved — 画面のドラッグと同じ正典）', async () => {
        const [a, b, cc] = ['ae-a', 'ae-b', 'ae-c'].map((n) => mkNote(n));
        const list = mkList('again', { version: 1, notes: [a, b, cc] });
        const r1 = await ok('fractal_notes', { fractal: list, ops: [{ op: 'add', note: a }] });
        expect(r1.results[0]).toMatchObject({ op: 'add', note: a, already: true });
        expect(r1.results[0].moved).toBeUndefined();
        expect(readJson(list).notes).toEqual([a, b, cc]);
        const r2 = await ok('fractal_notes', { fractal: list, ops: [{ op: 'add', note: a, position: 'last' }] });
        expect(r2.results[0]).toMatchObject({ already: true, moved: true, order: [b, cc, a] });
        const r3 = await ok('fractal_notes', { fractal: list, ops: [{ op: 'add', note: cc, before: b }] });
        expect(r3.results[0]).toMatchObject({ already: true, moved: true, order: [cc, b, a] });
        const r4 = await ok('fractal_notes', { fractal: list, ops: [{ op: 'add', note: cc, position: 'first' }] });
        expect(r4.results[0]).toMatchObject({ already: true, moved: false });
        expect(readJson(list).notes).toEqual([cc, b, a]);
        // 画面のドラッグ（正典 reorderRegistryNotes）と同じ並び
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        const { reorderRegistryNotes } = require('../../src/shared/notes-registry');
        expect(reorderRegistryNotes(reorderRegistryNotes([a, b, cc], [a], null), [cc], b)).toEqual([cc, b, a]);
    });
});

test.describe('MRP-AC-7 見直し 8 / 10: 読む形・権限', () => {
    test('MRP-AC-7 同期先の形は fractal_get と fractal_list_notes で同じ（S3 は uri・空のパスは empty・Google Drive を外したら kind: none・Drive・無ければ null）', async () => {
        const cases: Array<[string, Record<string, unknown>, unknown]> = [
            ['s3', { s3BucketPath: 'bkt-a/Fractal/a' }, { kind: 's3', bucketPath: 'bkt-a/Fractal/a', uri: 's3://bkt-a/Fractal/a/' }],
            ['none', { googleDriveFolder: null }, { kind: 'none', googleDriveFolderCleared: true }],
            ['empty', { s3BucketPath: '' }, { kind: 's3', bucketPath: '', empty: true }],
            ['gdrive', { googleDriveFolder: { id: 'd1', name: 'D' } }, { kind: 'gdrive', folder: { id: 'd1', name: 'D' } }],
            ['null', {}, null],
        ];
        for (const [name, extra, want] of cases) {
            const n = mkNote(`shape-${name}`, extra);
            const g = await ok('fractal_get', { path: n });
            const ln = await ok('fractal_list_notes', { folders: [n] });
            expect(g.sync.location, name).toEqual(want);
            expect(ln.notes[0].sync.location, name).toEqual(want);
        }
    });

    test('MRP-AC-7 一覧の権限（0600 など）は書いても戻してもそのまま（正典 writeFileAtomicSync と同じ）— note の outline.note も', async () => {
        test.skip(process.platform === 'win32', 'POSIX の権限');
        const A = mkNote('mode-a');
        const list = mkList('mode', { version: 1, notes: [] });
        fs.chmodSync(list, 0o600);
        const e = await fail('fractal_notes', { fractal: list, ops: [{ op: 'add', note: A }, { op: 'remove', note: path.join(tmpRoot, 'missing') }] });
        expect(e.code).toBe('NOT_FOUND');
        expect(fs.statSync(list).mode & 0o777, '戻したあと').toBe(0o600);
        await ok('fractal_notes', { fractal: list, ops: [{ op: 'add', note: A }] });
        expect(fs.statSync(list).mode & 0o777, '書いたあと').toBe(0o600);
        const m = mkLinked('mode-fv');
        fs.chmodSync(path.join(m.note, 'outline.note'), 0o600);
        await ok('fractal_folder', { noteDir: m.note, link: 'docs', ops: [{ op: 'import', path: 'b.txt' }] });
        expect(fs.statSync(path.join(m.note, 'outline.note')).mode & 0o777).toBe(0o600);
        const e2 = await fail('fractal_folder', { noteDir: m.note, link: 'docs', ops: [{ op: 'import', path: 'sub' }, { op: 'delete', path: 'missing.txt' }] });
        expect(e2.code).toBe('NOT_FOUND');
        expect(fs.statSync(path.join(m.note, 'outline.note')).mode & 0o777).toBe(0o600);
    });
});

test.describe('MRP-AC-5 見直し 11 / 12 / 13: 大きなリンクしたフォルダ・dryRun の写し・取り込みの中身が画面と同じ', () => {
    test('MRP-AC-5 リンクしたフォルダの隠しのフォルダ（.venv など — 画面のフォルダビューに出ない）は数えない — 5 万件を超えても、ふつうの改名ができる（dryRun も）', async () => {
        test.setTimeout(180_000);
        const m = mkLinked('big');
        const venv = path.join(m.linked, '.venv', 'lib');
        fs.mkdirSync(venv, { recursive: true });
        for (let i = 0; i < 50_001; i++) { fs.writeFileSync(path.join(venv, `m${i}.py`), ''); }
        try {
            const dry = await ok('fractal_folder', { noteDir: m.note, link: 'docs', dryRun: true, ops: [{ op: 'rename', path: 'b.txt', name: 'b2.txt' }] });
            expect(dry.dryRun).toBe(true);
            await ok('fractal_folder', { noteDir: m.note, link: 'docs', ops: [{ op: 'rename', path: 'b.txt', name: 'b2.txt' }] });
            expect(fs.existsSync(path.join(m.linked, 'b2.txt'))).toBe(true);
        } finally { fs.rmSync(path.join(m.linked, '.venv'), { recursive: true, force: true }); }
    });

    test('MRP-AC-5 dryRun の写しにも空のフォルダがある（空のフォルダへの複製が本番と同じに通る）・フォルダの複製・取り込みの上限（2000 ファイル — node_modules も数える）は dryRun でも本番でも同じ INVALID とわけ', async () => {
        const m = mkLinked('dry12');
        put(path.join(m.linked, 'app', 'README.md'), '# app\n');
        fs.mkdirSync(path.join(m.linked, 'backup'));
        const dry = await ok('fractal_folder', { noteDir: m.note, link: 'docs', dryRun: true, ops: [{ op: 'copy', path: 'app', to: 'backup' }] });
        expect(dry.results[0].copied.map((x: any) => x.path)).toEqual(['backup/app']);
        expect(fs.readdirSync(path.join(m.linked, 'backup'))).toEqual([]);
        const real = await ok('fractal_folder', { noteDir: m.note, link: 'docs', ops: [{ op: 'copy', path: 'app', to: 'backup' }] });
        expect(real.results[0].copied.map((x: any) => x.path)).toEqual(['backup/app']);
        const nm = path.join(m.linked, 'big', 'node_modules', 'pkg');
        fs.mkdirSync(nm, { recursive: true });
        for (let i = 0; i < 2001; i++) { fs.writeFileSync(path.join(nm, `f${i}.js`), ''); }
        const lb = snapshotDir(m.linked);
        const tb = treeShape(m.note);
        for (const dryRun of [true, false]) {
            for (const op of [{ op: 'copy', path: 'big', to: 'backup' }, { op: 'copy', path: 'big' }, { op: 'import', path: 'big' }]) {
                const e = await fail('fractal_folder', { noteDir: m.note, link: 'docs', dryRun, ops: [op] });
                expect(e, `${dryRun} ${JSON.stringify(op)}`).toMatchObject({ code: 'INVALID', reason: 'too_many_files', maxFiles: 2000 });
                expect(e.message).toContain('2000');
            }
        }
        expect(snapshotDir(m.linked)).toEqual(lb);
        expect(treeShape(m.note)).toEqual(tb);
    });

    test('MRP-AC-5 フォルダの取り込みで md の画像を写せないときも、md のリンクの書き換えは画面と同じ（画面の folderViewMoveToTree と同じ中身 — 前は plugin だけ写した元を集める受け皿を渡し、書き換えなかった）', async () => {
        test.skip(process.platform === 'win32' || (typeof process.getuid === 'function' && process.getuid() === 0), '読めないファイルを作れない');
        const m = mkLinked('img-fail');
        const u = mkLinked('img-fail-ui');
        const locked = [m, u].map((x) => path.join(x.linked, 'docs', 'images', 'locked.png'));
        for (const x of [m, u]) {
            put(path.join(x.linked, 'docs', 'doc.md'), '# Doc\n\n![](images/locked.png)\n\n![](images/ok.png)\n');
            put(path.join(x.linked, 'docs', 'images', 'ok.png'), PNG);
            put(path.join(x.linked, 'docs', 'images', 'locked.png'), PNG);
        }
        for (const p of locked) { fs.chmodSync(p, 0o000); }
        try {
            await ok('fractal_folder', { noteDir: m.note, link: 'docs', ops: [{ op: 'import', path: 'docs' }] });
            const v = makeVscodeStub();
            const MH = loadWithStub(v.stub, '../../src/shared/notes-message-handler');
            // eslint-disable-next-line @typescript-eslint/no-var-requires
            const { NotesFileManager } = require('../../src/shared/notes-file-manager');
            const fm = new NotesFileManager(u.note);
            fm.getStructure();
            const d = uiFolderDeps(path.join(tmpRoot, '_ui_trash'));
            expect(await MH.folderViewMoveToTree(fm, u.linkId, 'docs', null, 0, d.moveDeps, { postMessage: () => undefined })).toBe(true);
            const mdOf = (n: string) => Object.entries(snapshotDir(n)).filter(([k]) => /\.md$/.test(k)).map(([, v2]) => v2).sort();
            expect(mdOf(m.note).join('\n')).toContain('ok.png');
            expect(mdOf(m.note)).toEqual(mdOf(u.note));
            expect(treeShape(m.note)).toEqual(treeShape(u.note));
        } finally { for (const p of locked) { fs.chmodSync(p, 0o644); } }
    });
});

test.describe('MRP-AC-5 見直し 5 / B: 秘密の置き場のファイルは、どの道でも note に入れない（書く共通の口 — fractal_tree の import と fractal_folder の import が同じ）', () => {
    test('MRP-AC-5 キャンバスのファイルのカード（鍵・.env）・フォルダの中身（.git が 1 万件を超えても）・md の添付が秘密の置き場のファイルなら、取り込まない（INVALID・何も書かない — dryRun でも）', async () => {
        test.setTimeout(120_000);
        const n = mkNote('sec-tree');
        const nb = snapshotDir(n);
        const src = mkdir('sec-src');
        put(path.join(src, 'keys', 'id_rsa'), '-----BEGIN KEY-----');
        put(path.join(src, '.env'), 'TOKEN=dummy');
        putCanvas(path.join(src, 'board.canvas'), [fileCard('f1', 'keys/id_rsa')]);
        putCanvas(path.join(src, 'board2.canvas'), [fileCard('f2', '.env')]);
        const proj = path.join(src, 'proj');
        fs.mkdirSync(path.join(proj, '.git', 'objects'), { recursive: true });
        for (let i = 0; i < 10_050; i++) { fs.writeFileSync(path.join(proj, '.git', 'objects', `o${i}`), 'x'); }
        put(path.join(proj, 'readme.md'), '# Readme\n');
        put(path.join(proj, 'id_rsa'), '-----BEGIN KEY-----');
        const proj2 = path.join(src, 'proj2');
        put(path.join(proj2, '.env'), 'TOKEN=dummy');
        putCanvas(path.join(proj2, 'board.canvas'), [fileCard('f3', '.env')]);
        put(path.join(src, 'leak.md'), '# Leak\n\n[📎 id_rsa](keys/id_rsa)\n');
        for (const p of ['board.canvas', 'board2.canvas', 'proj', 'proj2', 'leak.md'].map((x) => path.join(src, x))) {
            for (const dryRun of [true, false]) {
                const e = await fail('fractal_tree', { noteDir: n, op: 'import', paths: [p], dryRun });
                expect(e.code, `${p} ${dryRun} → ${JSON.stringify(e).slice(0, 300)}`).toBe('INVALID');
                expect(e.reason, p).toBe('secret-path');
                expect(snapshotDir(n), p).toEqual(nb);
            }
        }
        // 対照: 秘密の置き場を指さないキャンバス・フォルダは取り込める
        putCanvas(path.join(src, 'ok.canvas'), [{ id: 's1', type: 'sticky', x: 0, y: 0, w: 120, h: 80, text: 'hi' }]);
        put(path.join(src, 'okdir', 'a.md'), '# A\n');
        await ok('fractal_tree', { noteDir: n, op: 'import', paths: [path.join(src, 'ok.canvas'), path.join(src, 'okdir')] });
        // fractal_folder の import も同じ（リンクしたフォルダのキャンバスのカード・フォルダの中のキャンバス）
        const m = mkLinked('sec-fv');
        put(path.join(m.linked, 'keys', 'id_rsa'), '-----BEGIN KEY-----');
        putCanvas(path.join(m.linked, 'board.canvas'), [fileCard('f4', 'keys/id_rsa')]);
        put(path.join(m.linked, 'kit', '.env'), 'TOKEN=dummy');
        putCanvas(path.join(m.linked, 'kit', 'board.canvas'), [fileCard('f5', '.env')]);
        const mb = snapshotDir(m.note);
        for (const p of ['board.canvas', 'kit']) {
            for (const dryRun of [true, false]) {
                const e = await fail('fractal_folder', { noteDir: m.note, link: 'docs', dryRun, ops: [{ op: 'import', path: p }] });
                expect(e.code, `${p} ${dryRun} → ${JSON.stringify(e).slice(0, 300)}`).toBe('INVALID');
                expect(e.reason, p).toBe('secret-path');
                expect(snapshotDir(m.note), p).toEqual(mb);
            }
        }
    });
});

// ═══════════════════════════════════════════════════════════════════════════
// MRP-AC-4 見直し 6 / D9: この PC で初めて送る同期先へは、手動の同期・すべて同期でも送る前に行き先を出して確かめる
// （本物の NotesEditorProvider を偽の vscode で — test/utils/notes-provider-host。S3 は偽の S3・Drive は偽の Drive。本物の AWS・Google には出ない）
// ═══════════════════════════════════════════════════════════════════════════

/** 本物の AWS に出ない番人（偽の S3 へ向けている間だけ send を差し替える） */
const realS3Send = S3Client.prototype.send;
const guardS3Send = () => { throw new Error('a real AWS call was attempted in a unit test'); };

/** メモリの中の Memento（VS Code の globalState と同じ口） */
function memState() {
    const data = new Map<string, unknown>();
    return {
        get: (k: string, d?: unknown) => (data.has(k) ? JSON.parse(JSON.stringify(data.get(k))) : d),
        update: async (k: string, v: unknown) => { if (v === undefined) { data.delete(k); } else { data.set(k, JSON.parse(JSON.stringify(v))); } },
        keys: () => Array.from(data.keys()),
        setKeysForSync: () => undefined,
    };
}

/** 本物の provider（HOME はこの試験の一時の HOME — 同期の基準 ~/.fractal/sync-base もそこ） */
async function withSyncProvider(config: Record<string, unknown>, run: (x: { h: any; provider: any }) => Promise<void>): Promise<void> {
    const h = makeProviderHost(config, mkdir('d9-trash'), mkdir('d9-storage'));
    h.context.globalState = memState();
    (S3Client.prototype as any).send = guardS3Send;
    try {
        const { NotesEditorProvider } = h.load('../../src/notesEditorProvider');
        const provider = new NotesEditorProvider(h.context);
        await run({ h, provider });
    } finally {
        h.dispose();
        S3Client.prototype.send = realS3Send;
    }
}
const routeToFakeS3 = (fake: FakeS3) => { (S3Client.prototype as any).send = function (cmd: unknown) { return fake.send(cmd); }; };

/** Drive にログインした provider（SecretStorage にログインの情報・偽の token の端点・偽の Drive） */
const DRIVE_CLIENT_ID = 'own-client.apps.googleusercontent.com';
async function signInFakeDrive(h: any, provider: any, drive: FakeDrive): Promise<void> {
    const { GoogleDriveAccount } = h.load('../../src/gdrive-account');
    h.secretMap.set('fractal.googleDrive.signIn', JSON.stringify({ v: 1, clientId: DRIVE_CLIENT_ID, refreshToken: 'refresh-1', scope: 'https://www.googleapis.com/auth/drive.file' }));
    const tokenFetch = async () => new Response(JSON.stringify({ access_token: drive.token, expires_in: 3600, token_type: 'Bearer' }), { status: 200, headers: { 'content-type': 'application/json' } });
    provider.setGoogleDriveAccount(new GoogleDriveAccount(h.context, { oauth: { endpoints: { tokenUrl: 'https://oauth2.example.test/token' }, fetch: tokenFetch }, driveFetch: drive.fetch }));
}

/** D9 の確かめ（モーダル・ボタン 1 つ「送る」）— 1 つのノート（single）とすべて同期のまとめ（all） */
function firstSendQuestions(h: any, kind: 'single' | 'all') {
    return (h.messages as ShownMessage[]).filter((m) => m.options && m.options.modal && m.items.length === 1 && m.items[0] === i18n('syncFirstSendButton')
        && (kind === 'all') === String(m.options.detail || '').includes(i18n('syncFirstSendAllDetail')));
}
const sameNameQs = (h: any) => (h.messages as ShownMessage[]).filter((m) => m.options && m.options.modal && m.items.length === 2 && m.items[0] === i18n('syncSameNameSame'));
/** 確かめに答える（firstSend = D9 で送る・sameName = 同じ名前の確かめの答え。無ければ閉じる） */
function answerSync(h: any, o: { firstSend: boolean; sameName?: 'same' | 'different' }): void {
    h.answers.message = (_level: string, _text: string, options: any, items: string[]) => {
        if (!options || !options.modal) { return undefined; }
        if (items.length === 1 && items[0] === i18n('syncFirstSendButton')) { return o.firstSend ? items[0] : undefined; }
        if (items.length === 2 && items[0] === i18n('syncSameNameSame') && o.sameName) { return o.sameName === 'same' ? items[0] : items[1]; }
        return undefined;
    };
}
/** 手動の同期が終わった（終わり・失敗・取り消し）notesS3Progress */
async function syncDone(fp: FakePanel, from: number): Promise<Msg> {
    let done: Msg | undefined;
    await expect.poll(() => {
        done = fp.posted.slice(from).find((m) => m.type === 'notesS3Progress' && (m.phase === 'complete' || m.phase === 'error' || m.phase === 'cancelled'));
        return !!done;
    }, { timeout: 15_000 }).toBe(true);
    return done!;
}
const s3KeysUnder = (fake: FakeS3, prefix: string) => fake.keys().filter((k) => k.startsWith(prefix)).sort();

test.describe('MRP-AC-4 見直し 6 / D9: この PC で初めて送る同期先は、手動の同期・すべて同期でも送る前に行き先を確かめる', () => {
    test.beforeAll(() => { initI18n('en', 'en'); });

    test('MRP-AC-4 AI（fractal_notes の note-sync）が決めた S3 の同期先: 手動の同期は送る前に行き先（s3://…/）を出して聞く — 閉じたら送らない・送るで送る・基準ができた後は聞かない。相手に同じ名前のノートがあれば同じ名前の確かめだけ（1 回）', async () => {
        test.setTimeout(120_000);
        const fake = new FakeS3();
        const note = mkNote('d9-s3');
        put(path.join(note, 'memo.md'), '# memo\n');
        await ok('fractal_notes', { ops: [{ op: 'note-sync', note, s3: 'test-bucket/team/d9' }] });
        await withSyncProvider({}, async ({ h, provider }) => {
            routeToFakeS3(fake);
            const fp: FakePanel = h.queuePanel();
            await provider.openNotesFolder(note);
            // 閉じる（答えない）— 送らない・基準もできない
            const n0 = fp.posted.length;
            await fp.send({ type: 'notesS3Sync', bucketPath: 'test-bucket/team/d9' });
            expect((await syncDone(fp, n0)).phase).toBe('cancelled');
            const q0 = firstSendQuestions(h, 'single');
            expect(q0.length).toBe(1);
            expect(q0[0].text).toContain('s3://test-bucket/team/d9/');
            expect(q0[0].level).toBe('warning');
            expect(s3KeysUnder(fake, 'team/d9/')).toEqual([]);
            expect(fake.callsOf('PutObject').length).toBe(0);
            expect(s3SyncBaseEstablished(note, 'test-bucket/team/d9')).toBe(false);
            // 送る — 送る（基準ができる）
            answerSync(h, { firstSend: true });
            const n1 = fp.posted.length;
            await fp.send({ type: 'notesS3Sync', bucketPath: 'test-bucket/team/d9' });
            expect((await syncDone(fp, n1)).phase).toBe('complete');
            expect(firstSendQuestions(h, 'single').length).toBe(2);
            expect(fake.text('team/d9/memo.md')).toBe('# memo\n');
            expect(s3SyncBaseEstablished(note, 'test-bucket/team/d9')).toBe(true);
            // 基準ができた後は聞かない
            put(path.join(note, 'memo.md'), '# memo\n\nedited\n');
            answerSync(h, { firstSend: false });
            const n2 = fp.posted.length;
            await fp.send({ type: 'notesS3Sync', bucketPath: 'test-bucket/team/d9' });
            expect((await syncDone(fp, n2)).phase).toBe('complete');
            expect(firstSendQuestions(h, 'single').length).toBe(2);
            expect(fake.text('team/d9/memo.md')).toBe('# memo\n\nedited\n');

            // 相手（ほかの PC）に同じ名前のノートがある `…/Fractal/<名前>` — 同じ名前の確かめ（行き先も出す）だけ。D9 の確かめは重ねない
            fake.putText('Fractal/shared/outline.note', JSON.stringify({ version: 1, rootIds: [], items: {} }, null, 2));
            fake.putText('Fractal/shared/theirs.md', '# theirs\n');
            const other = mkNote('d9-s3-same');
            put(path.join(other, 'mine.md'), '# mine\n');
            await ok('fractal_notes', { ops: [{ op: 'note-sync', note: other, s3: 'test-bucket/Fractal/shared' }] });
            const fp2: FakePanel = h.queuePanel();
            await provider.openNotesFolder(other);
            answerSync(h, { firstSend: false, sameName: 'same' });
            const before = firstSendQuestions(h, 'single').length;
            const n3 = fp2.posted.length;
            await fp2.send({ type: 'notesS3Sync', bucketPath: 'test-bucket/Fractal/shared' });
            expect((await syncDone(fp2, n3)).phase).toBe('complete');
            expect(sameNameQs(h).length).toBe(1);
            expect(firstSendQuestions(h, 'single').length, '同じ名前の確かめのあとに D9 を重ねない').toBe(before);
            expect(fake.text('Fractal/shared/mine.md')).toBe('# mine\n');
        });
    });

    test('MRP-AC-4 Google Drive: 同期先をまだ持たないノートの「Google Drive 同期」は、Drive にフォルダを作る前に行き先（マイドライブ › Fractal › 名前）を出して聞く — 閉じたら何も作らず送らない・送るで作って送る・基準ができた後は聞かない', async () => {
        test.setTimeout(120_000);
        const drive = new FakeDrive();
        const note = mkNote('d9-gd');
        put(path.join(note, 'memo.md'), '# drive\n');
        const name = path.basename(note);
        await withSyncProvider({ 'googleDrive.clientId': DRIVE_CLIENT_ID }, async ({ h, provider }) => {
            await signInFakeDrive(h, provider, drive);
            const fp: FakePanel = h.queuePanel();
            await provider.openNotesFolder(note);
            const folders = () => [...drive.files.values()].filter((f) => f.name === name && !f.trashed);
            const n0 = fp.posted.length;
            await fp.send({ type: 'notesGDriveStart' });
            expect((await syncDone(fp, n0)).phase).toBe('cancelled');
            const q0 = firstSendQuestions(h, 'single');
            expect(q0.length).toBe(1);
            expect(q0[0].text).toContain(`My Drive › Fractal › ${name}`);
            expect(folders(), '閉じたら Drive にフォルダを作らない').toEqual([]);
            expect(readJson(path.join(note, 'outline.note')).googleDriveFolder).toBeUndefined();
            answerSync(h, { firstSend: true });
            const n1 = fp.posted.length;
            await fp.send({ type: 'notesGDriveStart' });
            expect((await syncDone(fp, n1)).phase).toBe('complete');
            await expect.poll(() => readJson(path.join(note, 'outline.note')).googleDriveFolder?.name, { timeout: 5_000 }).toBe(name);
            const folder = readJson(path.join(note, 'outline.note')).googleDriveFolder;
            expect(drive.text(drive.find(folder.id, 'memo.md')!.id)).toBe('# drive\n');
            expect(gdriveSyncBaseEstablished(note, folder.id)).toBe(true);
            // 基準ができた後は聞かない
            put(path.join(note, 'memo.md'), '# drive\n\nedited\n');
            answerSync(h, { firstSend: false });
            const n2 = fp.posted.length;
            await fp.send({ type: 'notesGDriveSync' });
            expect((await syncDone(fp, n2)).phase).toBe('complete');
            expect(firstSendQuestions(h, 'single').length).toBe(2);
            expect(drive.text(drive.find(folder.id, 'memo.md')!.id)).toBe('# drive\n\nedited\n');
        });
    });

    test('MRP-AC-4 すべて同期: 初めて送る行き先のノートは、始める前にまとめて 1 回聞く（一覧に名前と行き先 — 基準のあるノート・同じ名前の確かめを出すノートは入れない）。閉じたらそのノートは送らずに飛ばして結果に出し、ほかは同期する。送るで送り、その後は聞かない', async () => {
        test.setTimeout(120_000);
        const fake = new FakeS3();
        const [A, B, C, D] = ['d9-all-a', 'd9-all-b', 'd9-all-c', 'd9-all-d'].map((n) => {
            const dir = mkNote(n);
            put(path.join(dir, 'memo.md'), `# ${n}\n`);
            return dir;
        });
        const bucketOf = (x: string) => `test-bucket/all/${path.basename(x)}`;
        await ok('fractal_notes', { ops: [A, B, C].map((x) => ({ op: 'note-sync', note: x, s3: bucketOf(x) })) });
        // D: 相手（ほかの PC）に同じ名前のノートがある — 同じ名前の確かめ（すべて同期の間に 1 つずつ）で聞く
        fake.putText('Fractal/dshared/outline.note', JSON.stringify({ version: 1, rootIds: [], items: {} }, null, 2));
        fake.putText('Fractal/dshared/theirs.md', '# theirs\n');
        await ok('fractal_notes', { ops: [{ op: 'note-sync', note: D, s3: 'test-bucket/Fractal/dshared' }] });
        await withSyncProvider({}, async ({ h, provider }) => {
            routeToFakeS3(fake);
            // B は前に 1 回同期した（基準がある）
            answerSync(h, { firstSend: true });
            expect((await provider.syncAllNotes([B])).map((r: any) => r.status)).toEqual(['synced']);
            expect(firstSendQuestions(h, 'all').length).toBe(1);
            expect(s3SyncBaseEstablished(B, bucketOf(B))).toBe(true);
            // 閉じる — A・C は送らずに飛ばす（まとめて 1 回だけ聞く）・B は同期・D は同じ名前の確かめだけ（同じノート）
            answerSync(h, { firstSend: false, sameName: 'same' });
            put(path.join(B, 'memo.md'), '# d9-all-b\n\nedited\n');
            const r1 = await provider.syncAllNotes([A, B, C, D]);
            const all1 = firstSendQuestions(h, 'all');
            expect(all1.length, 'まとめて 1 回').toBe(2);
            expect(firstSendQuestions(h, 'single').length, '1 つずつは聞かない').toBe(0);
            // 一覧はノートの名前（画面に出す名前 — noteTitle）と行き先
            const detail = String(all1[1].options!.detail);
            expect(detail).toContain(`d9-all-a → s3://${bucketOf(A)}/`);
            expect(detail).toContain(`d9-all-c → s3://${bucketOf(C)}/`);
            expect(detail).not.toContain('d9-all-b');
            expect(detail).not.toContain('d9-all-d');
            expect(all1[1].text).toContain('2');
            expect(r1.map((r: any) => [path.basename(r.note), r.status, r.reason ?? null])).toEqual([
                [path.basename(A), 'skipped', i18n('syncFirstSendDeclined')],
                [path.basename(B), 'synced', null],
                [path.basename(C), 'skipped', i18n('syncFirstSendDeclined')],
                [path.basename(D), 'synced', null],
            ]);
            expect(sameNameQs(h).length).toBe(1);
            for (const x of [A, C]) { expect(s3KeysUnder(fake, `all/${path.basename(x)}/`), x).toEqual([]); }
            expect(fake.text(`all/${path.basename(B)}/memo.md`)).toBe('# d9-all-b\n\nedited\n');
            // 送る — A・C も送る（まとめて 1 回）
            answerSync(h, { firstSend: true });
            const r2 = await provider.syncAllNotes([A, B, C]);
            expect(r2.map((r: any) => r.status)).toEqual(['synced', 'synced', 'synced']);
            expect(firstSendQuestions(h, 'all').length).toBe(3);
            for (const x of [A, C]) { expect(fake.text(`all/${path.basename(x)}/memo.md`), x).toBe(`# ${path.basename(x).replace(/-\d+$/, '')}\n`); }
            // その後は聞かない（どれも基準がある）
            const r3 = await provider.syncAllNotes([A, B, C]);
            expect(r3.map((r: any) => r.status)).toEqual(['synced', 'synced', 'synced']);
            expect(firstSendQuestions(h, 'all').length).toBe(3);
            expect(firstSendQuestions(h, 'single').length).toBe(0);
        });
    });

    test('MRP-AC-4 すべて同期: まとめて確かめた後で行き先が変わったノート（AI が同期先を書き換えたなど）は、確かめた行き先として送らず、そのノートで新しい行き先を聞き直す — 閉じたらどちらにも送らない。変わらないノートは聞き直さない', async () => {
        test.setTimeout(120_000);
        const fake = new FakeS3();
        const [E, F] = ['d9-moved-e', 'd9-moved-f'].map((n) => {
            const dir = mkNote(n);
            put(path.join(dir, 'memo.md'), `# ${n}\n`);
            return dir;
        });
        const bucketOf = (x: string) => `test-bucket/moved/${path.basename(x)}`;
        const movedE = 'test-bucket/elsewhere/d9-moved-e';
        await ok('fractal_notes', { ops: [E, F].map((x) => ({ op: 'note-sync', note: x, s3: bucketOf(x) })) });
        await withSyncProvider({}, async ({ h, provider }) => {
            routeToFakeS3(fake);
            h.answers.message = (_level: string, _text: string, options: any, items: string[]) => {
                if (!options || !options.modal || items.length !== 1 || items[0] !== i18n('syncFirstSendButton')) { return undefined; }
                if (String(options.detail || '').includes(i18n('syncFirstSendAllDetail'))) {
                    // まとめての確かめに「送る」と答える間に、E の同期先が書き換わる
                    writeNoteSyncLocation(E, { kind: 's3', bucketPath: movedE });
                    return items[0];
                }
                return undefined; // 1 つずつの聞き直しは閉じる
            };
            const r = await provider.syncAllNotes([E, F]);
            const all = firstSendQuestions(h, 'all');
            expect(all.length).toBe(1);
            expect(String(all[0].options!.detail)).toContain(`d9-moved-e → s3://${bucketOf(E)}/`);
            // E は新しい行き先で聞き直す（ノートの名前つき）— 閉じたので送らない
            const single = firstSendQuestions(h, 'single');
            expect(single.length, '行き先が変わった E だけ聞き直す').toBe(1);
            expect(single[0].text).toContain(`s3://${movedE}/`);
            expect(single[0].text).toContain('d9-moved-e');
            const byNote = new Map(r.map((x: any) => [path.basename(x.note), x.status]));
            expect(byNote.get(path.basename(E))).not.toBe('synced');
            expect(byNote.get(path.basename(F))).toBe('synced');
            expect(s3KeysUnder(fake, 'elsewhere/'), '新しい行き先へは送らない').toEqual([]);
            expect(s3KeysUnder(fake, `moved/${path.basename(E)}/`), '確かめた古い行き先へも送らない').toEqual([]);
            expect(fake.text(`moved/${path.basename(F)}/memo.md`)).toBe('# d9-moved-f\n');
        });
    });

    test('MRP-AC-4 確かめの文は 7 つの言語にあり（英語のままではない — ボタンは除く）、{…} の名前がそろう', () => {
        const keys = ['syncFirstSendMessage', 'syncFirstSendDetail', 'syncFirstSendButton', 'syncFirstSendGDriveWhere', 'syncFirstSendAllMessage', 'syncFirstSendAllLine', 'syncFirstSendAllMore', 'syncFirstSendAllDetail', 'syncFirstSendDeclined'];
        const vars = (s: string) => (s.match(/\{[a-zA-Z]+\}/g) || []).sort().join(',');
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        const en: Record<string, string> = require('../../src/i18n/locales/en').messages;
        for (const loc of ['ja', 'es', 'fr', 'ko', 'zh-cn', 'zh-tw']) {
            // eslint-disable-next-line @typescript-eslint/no-var-requires
            const msgs: Record<string, string> = require(`../../src/i18n/locales/${loc}`).messages;
            for (const k of keys) {
                expect(typeof msgs[k], `${loc}.${k}`).toBe('string');
                expect(vars(msgs[k]), `${loc}.${k}`).toBe(vars(en[k]));
                if (!['syncFirstSendAllLine'].includes(k)) { expect(msgs[k], `${loc}.${k} は英語のままではない`).not.toBe(en[k]); }
            }
        }
    });
});
