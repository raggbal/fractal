/**
 * canvas-external-merge-host.spec.ts — 画面の保存の衝突（外が先に書いた）を host が正典で混ぜる（spec 20261215-1541-mcp-canvas-write D4 / AC-3）
 * と、画面の混ぜの速さ（AC-5 の後半）
 *
 * MCW-AC-3: 画面の保存が元にした中身（baseHash）が今の中身と違う（AI の plugin・別の画面・同期が先に書いた）とき、読み直して最後の編集を捨てる
 *   のでなく、正典 CanvasMerge.mergeCanvasText(基準, 画面の中身, 今の中身) で混ぜて書き、画面にも混ぜた中身を送る（updateData の baseHash = 画面が
 *   送った中身 — 画面はそれを基準にまだ送っていない編集と混ぜる）。混ぜたら衝突の数をログに残す。どの入口も:
 *   - VS Code のキャンバスのエディタ（本物の CanvasProvider — vscode だけ stub。canvas-provider.spec.ts と同じ読み方）
 *   - Notes のメインペインのキャンバス（本物の handleNotesMessage の notesSaveCanvas + NotesFileManager — デスクトップ版も同じ host のコード）
 *   - サイドパネル（Notes のサイドパネルの md のキャンバスのカードの名前の変更 = 開いているキャンバスにとっての外の変更。キャンバスそのものは
 *     サイドパネルでは開かない — sidePanelManager はメインペインに開く）
 *   混ぜられない（今の中身が読めない・この版より新しい version・混ぜる途中の失敗）ときだけ、今までどおり書かずに読み直させて知らせる。
 *   外の変更を画面へ送るときも baseHash（host がその前に画面と揃えていた中身）を付ける（watcher の取り込み・題の変更）。
 * MCW-AC-5 TC-PERF-*: 2000 item のキャンバスで画面の混ぜ（画面が呼ぶ正典 CanvasMerge — node と本物の webview の中）が 200ms 以内。
 *
 * 直す前に落ちることの確かめ（2026-12-15）: canvasProvider.ts の stale の枝・NotesFileManager.saveCanvasFile の混ぜる枝を前の読み直しに戻すと
 * MCW-AC-3 の混ぜる試験がすべて落ちる（書かれない・updateData が disk の中身・知らせが出る）。postCanvasExternalUpdate / pushExternal の baseHash を
 * 外すと baseHash の試験が落ちる。
 */
import { test, expect, Page } from '@playwright/test';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

// eslint-disable-next-line @typescript-eslint/no-var-requires
const CM = require('../../src/shared/canvas-model.js');
// eslint-disable-next-line @typescript-eslint/no-var-requires
const CMG = require('../../src/shared/canvas-merge.js');

const dirs: string[] = [];
function tmp(prefix: string): string {
    const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
    dirs.push(d);
    return d;
}
test.afterAll(() => { for (const d of dirs) { try { fs.rmSync(d, { recursive: true, force: true }); } catch { /* noop */ } } });

const canon = (c: unknown): string => CM.serializeCanvas(CM.parseCanvas(JSON.stringify(c)).canvas);
const sticky = (id: string, text: string, x = 0, y = 0) => ({ id, type: 'sticky', x, y, w: 160, h: 100, text, color: 'yellow' });
const board = (id: string, items: unknown[], extra: Record<string, unknown> = {}) => canon({ version: 1, id, title: id, items, edges: [], ...extra });
const itemsOf = (text: string) => (JSON.parse(text).items as Array<{ id: string; text?: string; x: number; y: number }>);
const textsOf = (text: string) => itemsOf(text).map((it) => `${it.id}:${it.text}`).sort();

/** console.log / warn を記録する（混ぜた衝突の数のログ） */
function captureLogs() {
    const logs: string[] = [];
    const ol = console.log, ow = console.warn;
    console.log = (...a: unknown[]) => { logs.push(a.map(String).join(' ')); };
    console.warn = (...a: unknown[]) => { logs.push(a.map(String).join(' ')); };
    return { logs, restore: () => { console.log = ol; console.warn = ow; } };
}

// ────────────────────────────────────────────────────────────────────────────
// VS Code のキャンバスのエディタ（本物の CanvasProvider — vscode だけ stub）
// ────────────────────────────────────────────────────────────────────────────

type Listener = (e: any) => void;

function makeVsEnv(canvasPath: string, initial: string) {
    const state = {
        text: initial, dirty: false, saves: 0, applyEdits: 0,
        posted: [] as any[], infos: [] as string[], changeListeners: [] as Listener[],
        receive: null as null | ((m: any) => Promise<void> | void),
    };
    const uriOf = (p: string) => ({ fsPath: p, scheme: 'file', toString: () => 'file://' + p });
    const document = {
        uri: uriOf(canvasPath),
        getText: () => state.text,
        get lineCount() { return state.text.split('\n').length; },
        positionAt: (n: number) => ({ offset: n }),
        get isDirty() { return state.dirty; },
        save: async () => { state.saves++; state.dirty = false; fs.writeFileSync(canvasPath, state.text); return true; },
    };
    const fire = (reason?: number) => { for (const l of state.changeListeners.slice()) { l({ document, contentChanges: [{ text: '' }], reason }); } };
    const vscodeNs: any = {
        Uri: { file: (p: string) => uriOf(p), joinPath: (base: any, ...parts: string[]) => uriOf(path.join(base.fsPath, ...parts)), parse: (s: string) => ({ toString: () => s }) },
        Range: class { constructor(..._a: unknown[]) { /* noop */ } },
        WorkspaceEdit: class { content: string | null = null; replace(_u: unknown, _r: unknown, content: string) { this.content = content; } },
        RelativePattern: class { constructor(..._a: unknown[]) { /* noop */ } },
        TextDocumentChangeReason: { Undo: 1, Redo: 2 },
        workspace: {
            getConfiguration: () => ({ get: (_k: string, d: unknown) => d }),
            applyEdit: async (edit: any) => {
                state.applyEdits++;
                if (edit.content !== null && edit.content !== state.text) { state.text = edit.content; state.dirty = true; fire(undefined); }
                return true;
            },
            onDidChangeTextDocument: (l: Listener) => { state.changeListeners.push(l); return { dispose: () => { /* noop */ } }; },
            onDidChangeConfiguration: () => ({ dispose: () => { /* noop */ } }),
            createFileSystemWatcher: () => ({ onDidChange: () => ({ dispose: () => { /* noop */ } }), dispose: () => { /* noop */ } }),
            fs: { readFile: async () => new TextEncoder().encode(state.text) },
        },
        window: { showErrorMessage: () => undefined, showWarningMessage: () => undefined, showInformationMessage: (m: string) => { state.infos.push(m); return undefined; } },
        commands: { executeCommand: async () => undefined },
        env: { language: 'en', openExternal: async () => true },
        ViewColumn: {},
        EventEmitter: class { event = () => ({ dispose: () => { /* noop */ } }); fire() { /* noop */ } },
    };
    const webview: any = {
        html: '', options: {}, cspSource: 'vscode-resource:',
        asWebviewUri: (u: any) => ({ toString: () => 'vscode-resource:' + u.fsPath }),
        postMessage: (m: any) => { state.posted.push(JSON.parse(JSON.stringify(m))); return Promise.resolve(true); },
        onDidReceiveMessage: (h: any) => { state.receive = h; return { dispose: () => { /* noop */ } }; },
    };
    const panel: any = { webview, active: true, visible: true, onDidChangeViewState: () => ({ dispose: () => { /* noop */ } }), onDidDispose: () => ({ dispose: () => { /* noop */ } }) };
    return { state, document, panel, vscodeNs, fire };
}

function loadProvider(vscodeNs: any): any {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const Module = require('module');
    const orig = Module._load;
    Module._load = function (request: string) {
        if (request === 'vscode') { return vscodeNs; }
        // eslint-disable-next-line prefer-rest-params
        return orig.apply(this, arguments as any);
    };
    try {
        Object.keys(require.cache).filter((k) => k.includes(`${path.sep}src${path.sep}`)).forEach((k) => { delete require.cache[k]; });
        return require('../../src/canvasProvider');
    } finally {
        Module._load = orig;
        Object.keys(require.cache).filter((k) => k.includes(`${path.sep}src${path.sep}`)).forEach((k) => { delete require.cache[k]; });
    }
}

async function openVs(prefix: string, initial: string, deps: Record<string, unknown> = {}) {
    const dir = tmp(prefix);
    const canvasPath = path.join(dir, 'board.canvas');
    fs.writeFileSync(canvasPath, initial);
    const env = makeVsEnv(canvasPath, initial);
    const mod = loadProvider(env.vscodeNs);
    const provider = new mod.CanvasProvider({ extensionUri: { fsPath: '/ext' }, globalState: { get: () => true } } as any, { getNoteFolders: () => [], ...deps });
    await provider.resolveCustomTextEditor(env.document as any, env.panel, {} as any);
    return { ...env, canvasPath };
}

/** 外（AI の plugin・別の画面・同期）が文書を書き換えた（VS Code が disk から読み直した — 画面への updateData はまだ届いていない） */
function externalWrite(env: ReturnType<typeof makeVsEnv>, text: string): void {
    env.state.text = text;
}

test.describe('MCW-AC-3 VS Code のキャンバスのエディタ: 保存の衝突を混ぜる', () => {
    test('MCW-AC-3 VS Code: 外が先に書いた後に届いた画面の保存（古い中身を元にした編集）を、読み直さずに正典で混ぜて書き、画面にも混ぜた中身を送る（baseHash = 画面が送った中身）。知らせは出さず、衝突の数をログに残す', async () => {
        const v0 = board('board', [sticky('a', 'A'), sticky('b', 'B', 300)]);
        const env = await openVs('mcw-vs-merge-', v0);
        // 画面（本番の HTML）は 3-way の正典を読む（無いと画面は外の変更を読み直す — 入力・動きが止まる）
        expect(env.panel.webview.html).toContain('root.CanvasMerge = api');
        expect(env.panel.webview.html).toContain('root.ExternalMerge = api');
        // 画面の 1 回目の保存（v0 を元に付箋 m を足した）— 今までどおり書く
        const v1 = board('board', [sticky('a', 'A'), sticky('b', 'B', 300), sticky('m', '画面', 0, 300)]);
        await env.state.receive!({ type: 'saveCanvas', content: v1, baseHash: CM.hashText(v0) });
        expect(env.state.text).toBe(v1);
        // AI が付箋を足し、b を動かした（画面はまだ知らない）
        const ext = board('board', [sticky('a', 'A'), sticky('b', 'B', 520, 40), sticky('m', '画面', 0, 300), sticky('ai', 'AI の付箋', 600, 300)]);
        externalWrite(env, ext);
        // 画面の 2 回目の保存は v1 を元に a の文字を変えた
        const v2 = board('board', [sticky('a', '画面で書いた'), sticky('b', 'B', 300), sticky('m', '画面', 0, 300)]);
        env.state.posted.length = 0;
        const cap = captureLogs();
        try {
            await env.state.receive!({ type: 'saveCanvas', content: v2, baseHash: CM.hashText(v1) });
        } finally { cap.restore(); }
        // 両方の変更が残る（画面の文字・AI の付箋と移動）。知らせは出さない
        const merged = env.state.text;
        expect(textsOf(merged)).toEqual(['a:画面で書いた', 'ai:AI の付箋', 'b:B', 'm:画面']);
        expect(itemsOf(merged).find((it) => it.id === 'b')).toMatchObject({ x: 520, y: 40 });
        expect(env.state.infos).toEqual([]);
        expect(fs.readFileSync(env.canvasPath, 'utf8')).toBe(merged);   // 保存した（自動保存 — D6）
        // 画面にも混ぜた中身（基準 = 画面が送った中身 v2）
        expect(env.state.posted).toEqual([{ type: 'updateData', content: merged, baseHash: CM.hashText(v2) }]);
        expect(cap.logs.some((l) => /merged/.test(l) && /conflicts=0/.test(l))).toBe(true);

        // 画面の次の保存（混ぜた中身を元に）は今までどおり書く（衝突ではない）
        const c3 = CM.parseCanvas(merged).canvas;
        CM.addItem(c3, 'sticky', { x: 0, y: 600, text: '続き' });
        const v3 = CM.serializeCanvas(c3);
        env.state.posted.length = 0;
        await env.state.receive!({ type: 'saveCanvas', content: v3, baseHash: CM.hashText(merged) });
        expect(env.state.text).toBe(v3);
        expect(env.state.posted).toEqual([]);
    });

    test('MCW-AC-3 VS Code: 同じ付箋の文字を両方が変えたら両方残す（画面の文字は元の付箋・外の文字は少しずらした写し — 正典の決まり）。衝突の数をログに残す。基準を覚えていない保存は両方が同じ所だけを基準にする', async () => {
        const v0 = board('board', [sticky('a', 'A')]);
        const env = await openVs('mcw-vs-conflict-', v0);
        externalWrite(env, board('board', [sticky('a', 'AI が書いた')]));
        const mine = board('board', [sticky('a', '画面が書いた')]);
        const cap = captureLogs();
        try {
            await env.state.receive!({ type: 'saveCanvas', content: mine, baseHash: CM.hashText(v0) });
        } finally { cap.restore(); }
        const items = itemsOf(env.state.text);
        expect(items.find((it) => it.id === 'a')!.text).toBe('画面が書いた');
        expect(items.filter((it) => it.id.startsWith('a-ext')).map((it) => it.text)).toEqual(['AI が書いた']);
        expect(env.state.infos).toEqual([]);
        expect(cap.logs.some((l) => /conflicts=1/.test(l))).toBe(true);

        // 基準を覚えていない（hash が知らない中身）: 両方が同じ所だけを基準 — 片方にだけあるものは残す（消さない側）
        const ext2 = board('board', [...items, sticky('x', '外で足した', 0, 500)]);
        externalWrite(env, ext2);
        const unknownBase = board('board', [sticky('a', '画面が書いた'), sticky('y', '画面で足した', 300, 500)]);
        await env.state.receive!({ type: 'saveCanvas', content: unknownBase, baseHash: 'no-such-hash' });
        const ids = itemsOf(env.state.text).map((it) => it.id);
        expect(ids).toEqual(expect.arrayContaining(['a', 'x', 'y']));
        expect(env.state.infos).toEqual([]);
    });

    test('MCW-AC-3 VS Code: 混ぜられない（今の文書がこの版より新しい version・読めない JSON・混ぜる途中の失敗）ときだけ、書かずに今の文書で読み直させて知らせる', async () => {
        const v0 = board('board', [sticky('a', 'A')]);
        const mine = board('board', [sticky('a', 'A'), sticky('m', '画面')]);
        // この版より新しい version
        const env = await openVs('mcw-vs-future-', v0);
        const future = JSON.stringify({ version: 99, id: 'board', items: [{ id: 'h', type: 'hologram' }] });
        externalWrite(env, future);
        await env.state.receive!({ type: 'saveCanvas', content: mine, baseHash: CM.hashText(v0) });
        expect(env.state.text).toBe(future);
        expect(env.state.posted.pop()).toEqual({ type: 'updateData', content: future, baseHash: CM.hashText(v0) });
        expect(env.state.infos.length).toBe(1);
        // 読めない JSON
        const env2 = await openVs('mcw-vs-broken-', v0);
        externalWrite(env2, '{ "version": 1, broken');
        await env2.state.receive!({ type: 'saveCanvas', content: mine, baseHash: CM.hashText(v0) });
        expect(env2.state.text).toBe('{ "version": 1, broken');
        expect(env2.state.infos.length).toBe(1);
        // 混ぜる途中の失敗（正典を差し替えて投げる）
        const env3 = await openVs('mcw-vs-throw-', v0, { mergeCanvasText: () => { throw new Error('boom'); } });
        const ext = board('board', [sticky('a', 'A'), sticky('ai', 'AI')]);
        externalWrite(env3, ext);
        const cap = captureLogs();
        try {
            await env3.state.receive!({ type: 'saveCanvas', content: mine, baseHash: CM.hashText(v0) });
        } finally { cap.restore(); }
        expect(env3.state.text).toBe(ext);
        expect(env3.state.posted.pop()).toEqual({ type: 'updateData', content: ext, baseHash: CM.hashText(v0) });
        expect(env3.state.infos.length).toBe(1);
        // 衝突でない保存（基準が今の文書）は差し替えても今までどおり書く（混ぜない）
        await env3.state.receive!({ type: 'saveCanvas', content: board('board', [sticky('a', 'A'), sticky('ai', 'AI'), sticky('n', '次')]), baseHash: CM.hashText(ext) });
        expect(textsOf(env3.state.text)).toEqual(['a:A', 'ai:AI', 'n:次']);
    });

    test('MCW-AC-3 VS Code: 外の変更を画面へ送るとき（文書が外で変わった）は baseHash（その前に画面と揃えていた中身）を付ける — 画面はそれを基準に、まだ送っていない編集と混ぜる', async () => {
        const v0 = board('board', [sticky('a', 'A')]);
        const env = await openVs('mcw-vs-push-', v0);
        const v1 = board('board', [sticky('a', 'A'), sticky('m', '画面')]);
        await env.state.receive!({ type: 'saveCanvas', content: v1, baseHash: CM.hashText(v0) });
        env.state.posted.length = 0;
        const ext = board('board', [sticky('a', 'A'), sticky('m', '画面'), sticky('ai', 'AI')]);
        env.state.text = ext;
        env.fire(undefined);   // 外の編集（VS Code がディスクから読み直した）
        await new Promise((r) => setTimeout(r, 20));
        expect(env.state.posted).toEqual([{ type: 'updateData', content: ext, baseHash: CM.hashText(v1) }]);
    });
});

// 2026-12-15 の見直し（指摘 4・5）: 直す前に落ちることの確かめ — canvasProvider.ts の「今の文書が空なら混ぜない」を外すと TC-REV-EMPTY が、保存を
// 1 つずつ進める exclusive を外すと TC-REV-SERIAL が落ちる（2026-12-15）
test.describe('MCW-AC-3 VS Code のキャンバスのエディタ: 見直し（2026-12-15）', () => {
    test('MCW-AC-3 TC-REV-EMPTY VS Code: 外が文書を空にした（書いている途中・消した）後に届いた古い中身を元にした保存は「全部消した」として混ぜない — 今までどおり書かずに読み直させて知らせる', async () => {
        const v0 = board('board', [sticky('a', 'A'), sticky('b', 'B', 300), sticky('c', 'C', 600)]);
        const env = await openVs('mcw-vs-empty-', v0);
        externalWrite(env, '');
        const mine = board('board', [sticky('a', 'A'), sticky('b', 'B', 300), sticky('c', 'C', 600), sticky('d', 'D', 900)]);
        const edits0 = env.state.applyEdits;
        await env.state.receive!({ type: 'saveCanvas', content: mine, baseHash: CM.hashText(v0) });
        expect(env.state.applyEdits, '書かない').toBe(edits0);
        expect(env.state.text).toBe('');
        expect(env.state.posted.pop()).toEqual({ type: 'updateData', content: '', baseHash: CM.hashText(v0) });
        expect(env.state.infos.length).toBe(1);
    });

    test('MCW-AC-3 TC-REV-SERIAL VS Code: 続けて届いた 2 つの保存（文書に書く途中に 2 つ目が来る）を 1 つずつ処理する — 2 つ目を外の変更と取り違えて混ぜず、1 つ目で足した item も 2 つ目の変更も残る', async () => {
        const v0 = board('board', [sticky('x', 'X')]);
        const env = await openVs('mcw-vs-serial-', v0);
        // VS Code は編集を main process で当ててから答える（applyEdit に時間がかかる）
        const ws = env.vscodeNs.workspace;
        const orig = ws.applyEdit;
        ws.applyEdit = async (edit: any) => { await new Promise((r) => setTimeout(r, 25)); return orig(edit); };
        const c1 = board('board', [sticky('x', 'X'), sticky('a', '1 つ目', 300)]);
        const c2 = board('board', [sticky('x', 'X を直した'), sticky('a', '1 つ目', 300)]);
        const cap = captureLogs();
        try {
            await Promise.all([
                env.state.receive!({ type: 'saveCanvas', content: c1, baseHash: CM.hashText(v0) }),
                env.state.receive!({ type: 'saveCanvas', content: c2, baseHash: CM.hashText(c1) }),
            ]);
        } finally { cap.restore(); }
        expect(env.state.text).toBe(c2);
        expect(textsOf(env.state.text)).toEqual(['a:1 つ目', 'x:X を直した']);
        expect(env.state.posted, '外の変更として送り返さない').toEqual([]);
        expect(env.state.infos).toEqual([]);
        expect(cap.logs.filter((l) => /merged/.test(l)), '衝突として混ぜない').toEqual([]);
        expect(fs.readFileSync(env.canvasPath, 'utf8')).toBe(c2);
    });
});

// ────────────────────────────────────────────────────────────────────────────
// Notes（本物の handleNotesMessage + NotesFileManager — デスクトップ版も同じ host のコード）
// ────────────────────────────────────────────────────────────────────────────

function loadNotesHost(): any {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const Module = require('module'); const o = Module._load;
    Module._load = function (r: string) {
        if (r === 'vscode') { return { workspace: { getConfiguration: () => ({ get: () => undefined }), fs: { delete: async () => { throw new Error('no trash in test'); } } }, Uri: { file: (p: string) => ({ fsPath: p }), joinPath: () => ({}) }, commands: { executeCommand: () => {} }, window: { showErrorMessage: () => {}, showInformationMessage: () => {}, showWarningMessage: async () => undefined }, env: {}, ViewColumn: {}, EventEmitter: class {} }; }
        // eslint-disable-next-line prefer-rest-params
        return o.apply(this, arguments as any);
    };
    try {
        return {
            NotesFileManager: require('../../src/shared/notes-file-manager').NotesFileManager,
            mh: require('../../src/shared/notes-message-handler'),
        };
    } finally { Module._load = o; }
}
const NH = loadNotesHost();

function notesEnv(prefix: string) {
    const note = tmp(prefix);
    const fm = new NH.NotesFileManager(note);
    fm.loadStructure();
    const posted: any[] = [];
    const sender = { postMessage: (m: unknown) => { posted.push(JSON.parse(JSON.stringify(m))); } };
    const infos: string[] = [];
    const errors: string[] = [];
    const platform: any = {
        openExternalLink: () => { /* noop */ }, savePanelCollapsed: () => { /* noop */ }, saveLastOpenedFile: () => { /* noop */ }, mdMainClosed: () => { /* noop */ },
        getAllNoteFolders: () => [note],
        showInformationMessage: (t: string) => { infos.push(t); },
        showErrorMessage: (t: string) => { errors.push(t); },
    };
    const send = (m: any) => NH.mh.handleNotesMessage(m, fm, sender, platform);
    const updates = () => posted.filter((m) => m.type === 'updateData' && m.kind === 'canvas' && m.externalUpdate);
    return { note, fm, posted, sender, platform, infos, errors, send, updates };
}

/** ツリーの新規からキャンバスを作って開く（本物の notesCreateCanvasFile — webview が開いた中身 = ledger） */
async function createOpenCanvas(env: ReturnType<typeof notesEnv>, title: string): Promise<{ fp: string; v0: string }> {
    await env.send({ type: 'notesCreateCanvasFile', title });
    const fp: string = env.posted.find((m) => m.type === 'updateData' && m.kind === 'canvas').filePath;
    return { fp, v0: fs.readFileSync(fp, 'utf8') };
}

function withItems(text: string, add: unknown[], patch?: (c: any) => void): string {
    const c = JSON.parse(text);
    c.items = (c.items || []).concat(add);
    if (patch) { patch(c); }
    return canon(c);
}

test.describe('MCW-AC-3 Notes のキャンバス（メインペイン・サイドパネル）: 保存の衝突を混ぜる', () => {
    test('MCW-AC-3 Notes main: 外（MCP・別の画面・同期）が先に書いた canvas に、古い中身を元にした画面の保存が届いたら、正典で混ぜて書き、画面に混ぜた中身を送る（baseHash = 保存の中身）。知らせは出さず、ツリーの題も合わせ、衝突の数をログに残す。watcher が取り込んだ後の古い保存も同じ', async () => {
        const env = notesEnv('mcw-notes-merge-');
        const { fp, v0 } = await createOpenCanvas(env, 'ボード');
        // (1) 外が書いた（watcher はまだ取り込んでいない）— 題を変えて付箋を足した
        const ext = withItems(v0, [sticky('x', '外の付箋')], (c) => { c.title = '外で変えた'; });
        fs.writeFileSync(fp, ext);
        // 画面は v0 を元に付箋を足して送る
        const mine = withItems(v0, [sticky('m', '画面の編集', 300, 0)]);
        env.posted.length = 0;
        const cap = captureLogs();
        try {
            await env.send({ type: 'notesSaveCanvas', filePath: fp, content: mine, baseHash: CM.hashText(v0) });
        } finally { cap.restore(); }
        const disk = fs.readFileSync(fp, 'utf8');
        expect(textsOf(disk)).toEqual(['m:画面の編集', 'x:外の付箋']);
        expect(JSON.parse(disk).title).toBe('外で変えた');
        expect(env.infos).toEqual([]);
        expect(env.updates()).toEqual([{ type: 'updateData', kind: 'canvas', externalUpdate: true, content: disk, filePath: fp, baseHash: CM.hashText(mine) }]);
        expect(env.fm.getStructure().items[path.basename(fp, '.canvas')].title).toBe('外で変えた');   // 台帳の名前も
        expect(env.posted.some((m) => m.type === 'notesFileListChanged' || m.type === 'notesFileListWithStructure' || Array.isArray(m.fileList))).toBe(true);
        expect(cap.logs.some((l) => /merged/.test(l) && /conflicts=0/.test(l))).toBe(true);
        // 自分の書き込みのはね返りは null（二重に送らない）
        expect(env.fm.reconcileExternalCanvasChange(fp)).toBeNull();

        // (2) watcher が取り込んだ後（ledger = disk）に、古い中身を元にした保存が届いた（取り込みの後に届いた保存）
        const ext2 = withItems(disk, [sticky('y', 'もう 1 つ外', 0, 400)]);
        fs.writeFileSync(fp, ext2);
        const r = env.fm.reconcileExternalCanvasChange(fp);
        expect(r).toMatchObject({ content: ext2, baseHash: CM.hashText(disk) });   // watcher の取り込みも基準（その前の中身）を付ける
        const stale = withItems(disk, [sticky('n', '画面の続き', 300, 400)]);
        env.posted.length = 0;
        await env.send({ type: 'notesSaveCanvas', filePath: fp, content: stale, baseHash: CM.hashText(disk) });
        const disk2 = fs.readFileSync(fp, 'utf8');
        expect(textsOf(disk2)).toEqual(['m:画面の編集', 'n:画面の続き', 'x:外の付箋', 'y:もう 1 つ外']);
        expect(env.updates().map((m) => m.baseHash)).toEqual([CM.hashText(stale)]);
        expect(env.infos).toEqual([]);
    });

    test('MCW-AC-3 Notes main: 混ぜられない（disk がこの版より新しい version・読めない JSON・混ぜる途中の失敗）ときだけ、書かずに画面を disk の中身で読み直させて知らせる', async () => {
        const env = notesEnv('mcw-notes-nomerge-');
        const { fp, v0 } = await createOpenCanvas(env, 'ボード');
        const mine = withItems(v0, [sticky('m', '画面の編集')]);
        // この版より新しい version
        const future = JSON.stringify({ version: 99, id: path.basename(fp, '.canvas'), items: [{ id: 'h', type: 'hologram' }] });
        fs.writeFileSync(fp, future);
        env.posted.length = 0;
        await env.send({ type: 'notesSaveCanvas', filePath: fp, content: mine, baseHash: CM.hashText(v0) });
        expect(fs.readFileSync(fp, 'utf8')).toBe(future);
        expect(env.updates()).toEqual([{ type: 'updateData', kind: 'canvas', externalUpdate: true, content: future, filePath: fp, baseHash: CM.hashText(v0) }]);
        expect(env.errors.length).toBe(1);
        expect(env.fm.reconcileExternalCanvasChange(fp)).toBeNull();   // 読み直させた中身を watcher が二重に送らない
        // 読めない JSON
        fs.writeFileSync(fp, '{ broken');
        env.posted.length = 0;
        await env.send({ type: 'notesSaveCanvas', filePath: fp, content: mine, baseHash: CM.hashText(future) });
        expect(fs.readFileSync(fp, 'utf8')).toBe('{ broken');
        expect(env.updates().map((m) => m.content)).toEqual(['{ broken']);
        expect(env.errors.length).toBe(2);

        // 混ぜる途中の失敗（正典を差し替えて投げる — NotesFileManager は呼ぶときに正典の関数を引く）
        fs.writeFileSync(fp, v0);
        expect(env.fm.reconcileExternalCanvasChange(fp)).toMatchObject({ content: v0 });
        const ext = withItems(v0, [sticky('x', '外の付箋')]);
        fs.writeFileSync(fp, ext);
        const orig = CMG.mergeCanvasText;
        CMG.mergeCanvasText = () => { throw new Error('boom'); };
        env.posted.length = 0;
        try {
            await env.send({ type: 'notesSaveCanvas', filePath: fp, content: mine, baseHash: CM.hashText(v0) });
        } finally { CMG.mergeCanvasText = orig; }
        expect(fs.readFileSync(fp, 'utf8')).toBe(ext);
        expect(env.updates()).toEqual([{ type: 'updateData', kind: 'canvas', externalUpdate: true, content: ext, filePath: fp, baseHash: CM.hashText(v0) }]);
        expect(env.infos.length).toBe(1);
    });

    test('MCW-AC-3 サイドパネル: サイドパネルの md でキャンバスのカードの名前を変えた（開いているキャンバスにとっての外の変更）とき、画面へ送る中身に基準（その前の中身）を付け、そのあとに届いた古い中身を元にした画面の保存は題と編集の両方を残して書く', async () => {
        const env = notesEnv('mcw-notes-side-');
        const note = env.note;
        // md が持つキャンバス（サイドパネルの md にカードがある）
        const id = 'cvm';
        const cvPath = path.join(note, `${id}.canvas`);
        const T0 = board(id, [sticky('a', 'A')]);
        fs.writeFileSync(cvPath, T0);
        const md = path.join(note, 'doc.md');
        fs.writeFileSync(md, '# Doc\n\n[[設計]](cvm.canvas)\n');
        fs.writeFileSync(path.join(note, 'outline.note'), JSON.stringify({ version: 1, rootIds: ['doc'], items: { doc: { type: 'file', id: 'doc', title: 'Doc', ext: 'md' } } }));
        const fm = new NH.NotesFileManager(note);
        fm.loadStructure();
        expect(fm.openFile(cvPath)).toBe(T0);   // メインペインに開いている（webview が元にした中身 = T0）
        const posted: any[] = [];
        const sender = { postMessage: (m: unknown) => { posted.push(JSON.parse(JSON.stringify(m))); } };
        const infos: string[] = [];
        const platform: any = { getAllNoteFolders: () => [note], showInformationMessage: (t: string) => infos.push(t), showErrorMessage: (t: string) => infos.push(t) };
        // サイドパネルの md のカードの名前の変更（SidePanelHostBridge が自分の md を付ける）
        await NH.mh.handleNotesMessage({ type: 'syncCanvasLinkTitle', href: 'cvm.canvas', title: '設計の絵', mdFilePath: md }, fm, sender, platform);
        const T1 = fs.readFileSync(cvPath, 'utf8');
        expect(JSON.parse(T1).title).toBe('設計の絵');
        const up = posted.filter((m) => m.type === 'updateData' && m.externalUpdate);
        expect(up).toEqual([{ type: 'updateData', kind: 'canvas', externalUpdate: true, content: T1, filePath: cvPath, baseHash: CM.hashText(T0) }]);
        // 画面の保存（題の変更を受ける前に T0 を元に付箋を足した — 送った途中だった）
        const mine = board(id, [sticky('a', 'A'), sticky('m', '画面の付箋', 300)]);
        posted.length = 0;
        await NH.mh.handleNotesMessage({ type: 'notesSaveCanvas', filePath: cvPath, content: mine, baseHash: CM.hashText(T0) }, fm, sender, platform);
        const disk = fs.readFileSync(cvPath, 'utf8');
        expect(JSON.parse(disk).title).toBe('設計の絵');
        expect(textsOf(disk)).toEqual(['a:A', 'm:画面の付箋']);
        expect(infos).toEqual([]);
        expect(posted.filter((m) => m.type === 'updateData' && m.externalUpdate).map((m) => m.baseHash)).toEqual([CM.hashText(mine)]);
        // ノードの文字から題を変える道（syncNodeTextToCanvasTitle）も同じ基準を付ける
        posted.length = 0;
        await NH.mh.handleNotesMessage({ type: 'syncNodeTextToCanvasTitle', canvasId: id, text: '設計の図\n下書き' }, fm, sender, platform);
        const up2 = posted.filter((m) => m.type === 'updateData' && m.externalUpdate);
        expect(up2.map((m) => m.baseHash)).toEqual([CM.hashText(disk)]);
        expect(JSON.parse(up2[0].content).title).toBe('設計の図');
    });

    test('MCW-AC-3 Notes: ツリーで名前を変えた（開いているキャンバスにとっての外の変更）ときも、画面へ送る中身に基準（その前の中身）を付ける', async () => {
        const env = notesEnv('mcw-notes-rename-');
        const { fp, v0 } = await createOpenCanvas(env, 'ボード');
        env.posted.length = 0;
        await env.send({ type: 'notesRenameTitle', filePath: fp, newTitle: '新しい名前' });
        const up = env.updates();
        expect(up.length).toBe(1);
        expect(up[0]).toMatchObject({ baseHash: CM.hashText(v0) });
        expect(JSON.parse(up[0].content).title).toBe('新しい名前');
    });
});

// 2026-12-15 の見直し（指摘 2・4）: 直す前に落ちることの確かめ — notes-file-manager.ts の「開いている canvas は押し出さない」を外すと TC-REV-EVICT-OPEN が、
// 「baseHash が ledger なら ledger を基準に」を外すと TC-REV-EVICT-LEDGER が、「disk が空なら混ぜない」を外すと TC-REV-EMPTY が落ちる（2026-12-15）
test.describe('MCW-AC-3 Notes のキャンバス: 見直し（2026-12-15）', () => {
    /** ほかの canvas が 4 つ書かれた（AI が作った・同期で届いた — watcher が 1 つずつ取り込む: notesEditorProvider の onCanvasChanged） */
    function touchFourOtherCanvases(env: ReturnType<typeof notesEnv>): void {
        for (const n of ['B', 'C', 'D', 'E']) {
            const p = path.join(env.note, `other${n}.canvas`);
            fs.writeFileSync(p, board(`other${n}`, [sticky('o', n)]));
            env.fm.reconcileExternalCanvasChange(p);
        }
    }
    /** AI の書き込み: X の文字・Q を動かした・Y を消した・Z を足した（基準 text から） */
    function aiWrite(text: string): string {
        return withItems(text, [sticky('Z', 'AI の付箋', 0, 400)], (c) => {
            c.items = c.items.filter((it: any) => it.id !== 'Y');
            c.items.find((it: any) => it.id === 'X').text = 'AI';
            c.items.find((it: any) => it.id === 'Q').x = 777;
        });
    }
    const expectMergedWithBase = (disk: string) => {
        const items = itemsOf(disk);
        expect(items.map((it) => it.id).sort(), 'AI が消した Y は戻らない・AI が足した Z・画面が足した W').toEqual(['Q', 'W', 'X', 'Z']);
        expect(items.find((it) => it.id === 'Q')!.x, 'AI が動かした所').toBe(777);
        expect(items.find((it) => it.id === 'X')!.text).toBe('AI');
    };

    test('MCW-AC-3 TC-REV-EVICT-OPEN Notes: 開いているキャンバスの基準（エディタとやり取りした中身）は、ほかのキャンバスが 4 つ書かれても押し出さない — 取り込みの後に届いた古い中身を元にした保存も基準ありで混ぜる（AI の位置の変更・消した item がそのまま）', async () => {
        const env = notesEnv('mcw-rev-evict-open-');
        const { fp, v0 } = await createOpenCanvas(env, 'A');
        const C1 = withItems(v0, [sticky('X', 'x'), sticky('Y', 'y', 300), sticky('Q', 'Q', 0, 200)]);
        await env.send({ type: 'notesSaveCanvas', filePath: fp, content: C1, baseHash: CM.hashText(v0) });
        // AI が書き、watcher が取り込んだ（ledger = E — エディタの基準 C1 より新しい）
        const E = aiWrite(C1);
        fs.writeFileSync(fp, E);
        expect(env.fm.reconcileExternalCanvasChange(fp)).toMatchObject({ content: E });
        touchFourOtherCanvases(env);
        // エディタの保存（E を受ける前 — C1 を元に W を足した）
        const C2 = withItems(C1, [sticky('W', '画面', 600, 0)]);
        const cap = captureLogs();
        try {
            await env.send({ type: 'notesSaveCanvas', filePath: fp, content: C2, baseHash: CM.hashText(C1) });
        } finally { cap.restore(); }
        expectMergedWithBase(fs.readFileSync(fp, 'utf8'));
        expect(cap.logs.some((l) => /merged/.test(l) && /base=known/.test(l))).toBe(true);
    });

    test('MCW-AC-3 TC-REV-EVICT-LEDGER Notes: 保存の基準（baseHash）が ledger そのもの（外の書き込みを watcher がまだ取り込んでいない）なら、覚えた中身が押し出されていても ledger を基準に混ぜる（開いていない canvas へ遅れて届いた保存も）', async () => {
        const env = notesEnv('mcw-rev-evict-ledger-');
        const { fp, v0 } = await createOpenCanvas(env, 'A');
        const C1 = withItems(v0, [sticky('X', 'x'), sticky('Y', 'y', 300), sticky('Q', 'Q', 0, 200)]);
        await env.send({ type: 'notesSaveCanvas', filePath: fp, content: C1, baseHash: CM.hashText(v0) });
        // main pane はほかのファイルへ移った（A への保存は遅れて届く）・ほかの canvas が 4 つ書かれて A の覚えた中身は押し出される
        const outPath: string = env.fm.createFile('計画', null, null);
        env.fm.openFile(outPath);
        touchFourOtherCanvases(env);
        // AI が A を書いた（watcher はまだ）・A への遅れた保存（C1 を元に W を足した）
        fs.writeFileSync(fp, aiWrite(C1));
        const C2 = withItems(C1, [sticky('W', '画面', 600, 0)]);
        const cap = captureLogs();
        try {
            await env.send({ type: 'notesSaveCanvas', filePath: fp, content: C2, baseHash: CM.hashText(C1) });
        } finally { cap.restore(); }
        expectMergedWithBase(fs.readFileSync(fp, 'utf8'));
        expect(cap.logs.some((l) => /merged/.test(l) && /base=known/.test(l))).toBe(true);
    });

    test('MCW-AC-3 TC-REV-EMPTY Notes: 外が canvas を空にした（書いている途中・消した）後に届いた古い中身を元にした保存は「全部消した」として混ぜない — 今までどおり書かずに画面を読み直させて知らせる', async () => {
        const env = notesEnv('mcw-rev-empty-');
        const { fp, v0 } = await createOpenCanvas(env, 'A');
        const C1 = withItems(v0, [sticky('a', 'A'), sticky('b', 'B', 300), sticky('c', 'C', 600)]);
        await env.send({ type: 'notesSaveCanvas', filePath: fp, content: C1, baseHash: CM.hashText(v0) });
        fs.writeFileSync(fp, '');
        const C2 = withItems(C1, [sticky('d', 'D', 900)]);
        env.posted.length = 0;
        await env.send({ type: 'notesSaveCanvas', filePath: fp, content: C2, baseHash: CM.hashText(C1) });
        expect(fs.readFileSync(fp, 'utf8'), '書かない').toBe('');
        expect(env.updates()).toEqual([{ type: 'updateData', kind: 'canvas', externalUpdate: true, content: '', filePath: fp, baseHash: CM.hashText(C1) }]);
        expect(env.infos.length).toBe(1);
    });
});

// 2026-12-15 の見直し（指摘 6）: 開発者向けの用語集も「MCP はキャンバスを読むだけ」と言わない（fractal_canvas で中身を書ける — ADR-0022）。
// 直す前に落ちることの確かめ（2026-12-15）: CONTEXT.md を前の文に戻すと落ちる
test('MCW-AC-6 TC-DOC-CONTEXT docs/fractal/CONTEXT.md のキャンバスの節は MCP がキャンバスを読むだけとは言わず、fractal_canvas で中身を書けること・開いている画面が外の変更を混ぜることを書く', () => {
    const ctx = fs.readFileSync(path.resolve(__dirname, '../../docs/fractal/CONTEXT.md'), 'utf8');
    const section = ctx.slice(ctx.indexOf('### Canvas'), ctx.indexOf('_Avoid_: "JSON Canvas"'));
    expect(section.length).toBeGreaterThan(100);
    expect(section).not.toMatch(/MCP server only reads canvases/);
    expect(section).toMatch(/fractal_canvas/);
    expect(section).toMatch(/Outside edits merge into an open canvas/);
});

// ────────────────────────────────────────────────────────────────────────────
// MCW-AC-5 TC-PERF: 2000 item のキャンバスで画面の混ぜが 200ms 以内
// ────────────────────────────────────────────────────────────────────────────

/** 2000 item（3 つに 1 つは図形）・1000 本の線のキャンバス。mut で書き換える */
function bigBoard(mut?: (c: any) => void): string {
    const items: unknown[] = [], edges: unknown[] = [];
    for (let i = 0; i < 2000; i++) {
        items.push({ id: 'i' + i, type: i % 3 === 0 ? 'shape' : 'sticky', x: (i % 50) * 200, y: Math.floor(i / 50) * 150, w: 160, h: 100, text: 'item ' + i, color: 'yellow' });
    }
    for (let i = 0; i + 1 < 2000; i += 2) { edges.push({ id: 'e' + i, from: 'i' + i, to: 'i' + (i + 1) }); }
    const c = { version: 1, id: 'big', title: 'Big', items, edges };
    if (mut) { mut(c); }
    return canon(c);
}
const BIG_BASE = () => bigBoard();
/** 画面の編集（動かす・文字・足す）と AI の書き込み（10 個の付箋・文字・線）— 同じ付箋の文字の衝突も 1 つ */
const BIG_OURS = () => bigBoard((c) => {
    c.items[5].x += 40; c.items[7].text = 'mine'; c.items[9].text = '画面';
    c.items.push({ id: 'new-mine', type: 'sticky', x: 0, y: 0, w: 100, h: 80, text: 'm', color: 'yellow' });
});
const BIG_THEIRS = () => bigBoard((c) => {
    for (let k = 0; k < 10; k++) { c.items.push({ id: 'ai' + k, type: 'sticky', x: k * 200, y: 9000, w: 160, h: 100, text: 'ai ' + k, color: 'blue' }); }
    c.items[100].text = 'ai changed'; c.items[9].text = 'AI';
    c.edges.push({ id: 'ai-e', from: 'ai0', to: 'ai1' });
});
const median = (a: number[]) => a.slice().sort((x, y) => x - y)[Math.floor(a.length / 2)];

test.describe('MCW-AC-5 TC-PERF 画面の混ぜの速さ（2000 item）', () => {
    test('MCW-AC-5 TC-PERF-01: 画面が呼ぶ正典（CanvasMerge.mergeCanvasText — 基準あり・基準なし）と同じかの判定が、2000 item・1000 本の線のキャンバスで 200ms 以内', () => {
        const base = BIG_BASE(), ours = BIG_OURS(), theirs = BIG_THEIRS();
        const runs: number[] = [], nullRuns: number[] = [];
        let r: any = null;
        for (let i = 0; i < 5; i++) {
            const t0 = performance.now();
            r = CMG.mergeCanvasText(base, ours, theirs, { id: 'big' });
            CMG.sameCanvasText(r.text, theirs, { id: 'big' });
            runs.push(performance.now() - t0);
            const t1 = performance.now();
            CMG.mergeCanvasText(null, ours, theirs, { id: 'big' });
            nullRuns.push(performance.now() - t1);
        }
        const its = itemsOf(r.text);
        expect(its.length).toBe(2000 + 1 + 10 + 1);   // 元・画面の 1 つ・AI の 10 個・文字の衝突の写し
        expect(r.conflicts).toBe(1);
        console.log(`[MCW-AC-5 TC-PERF-01] merge+same median ${median(runs).toFixed(1)}ms (runs ${runs.map((x) => x.toFixed(1)).join(', ')}) / no base ${median(nullRuns).toFixed(1)}ms`);
        expect(median(runs)).toBeLessThan(200);
        expect(median(nullRuns)).toBeLessThan(200);
    });

    test('MCW-AC-5 TC-PERF-02: 本物の webview（standalone の canvas）で、2000 item のキャンバスに外の変更が来たときの画面の混ぜ — (a) 保存待ちの編集があるとき: 取り込み待ちにして送る中身に重ねる（保存）、(b) 送った途中の保存があるとき: その場で混ぜて画面に出す（混ぜ・読み込み・描き直し・送り直しまで）— がそれぞれ 200ms 以内', async ({ page }) => {
        await page.goto('/standalone-canvas.html');
        await page.waitForFunction(() => (window as any).__testApi?.ready);
        const base = BIG_BASE();
        await page.evaluate((c) => { (window as any).__testApi.initCanvas(c); }, base);
        const queuedRuns: number[] = [], applyRuns: number[] = [];
        for (let i = 0; i < 3; i++) {
            const res = await page.evaluate(({ base, i }) => {
                const w = window as any;
                const api = w.__testApi;
                const C = w.CanvasModel;
                const shape = () => (document.querySelector('[data-canvas-action="add-shape"][data-shape="rect"]') as HTMLElement).click();
                /** host の中身 text に AI が書いた（付箋 10 個・ある付箋の文字・題）中身 — host が持っていた中身から作る（本物の host と同じ） */
                const aiWrite = (text: string, tag: string) => {
                    const c = JSON.parse(text);
                    for (let k = 0; k < 10; k++) { c.items.push({ id: `${tag}-${k}`, type: 'sticky', x: k * 200, y: 9000 + i * 200, w: 160, h: 100, text: `${tag} ${k}`, color: 'blue' }); }
                    c.items[100].text = `edited by ${tag}`;
                    c.title = `Big ${tag}`;
                    return C.serializeCanvas(C.parseCanvas(JSON.stringify(c)).canvas);
                };
                // (a) 画面の編集（図形を置いた — 保存待ち）に外の変更: 画面は書き換えずに待ち、保存のときに送る中身に重ねる
                const lastA = api.getSavedText() || base;
                shape();
                const s0 = api.saves.length;
                const t0 = performance.now();
                api.sendHostMessage({ type: 'updateData', content: aiWrite(lastA, `a${i}`), baseHash: C.hashText(lastA) });
                w.FractalCanvas.flushSave();
                const queued = performance.now() - t0;
                const sentA = api.saves.slice(s0);
                // (b) 画面の編集を送った（host はまだ受けていない）あとに、host が前に受けた中身を基準に外の変更を送ってきた: その場で混ぜて画面に出す
                const lastB = api.getSavedText();
                shape();
                w.FractalCanvas.flushSave();
                const s1 = api.saves.length;
                const t1 = performance.now();
                api.sendHostMessage({ type: 'updateData', content: aiWrite(lastB, `b${i}`), baseHash: C.hashText(lastB) });
                const applied = performance.now() - t1;
                const sentB = api.saves.slice(s1);
                const doc = w.FractalCanvas.getDoc();
                return {
                    queued, applied,
                    sentAHasAi: sentA.some((s: string) => s.indexOf(`"a${i}-9"`) >= 0),
                    sentBHasAi: sentB.some((s: string) => s.indexOf(`"b${i}-9"`) >= 0),
                    docHasAi: doc.items.some((it: any) => it.id === `a${i}-9`) && doc.items.some((it: any) => it.id === `b${i}-9`),
                    shapes: doc.items.filter((it: any) => it.type === 'shape' && !/^i\d+$/.test(String(it.id))).length,
                };
            }, { base, i });
            expect(res.sentAHasAi, '(a) 送る中身に外の変更を重ねた').toBe(true);
            expect(res.sentBHasAi, '(b) 画面の編集を重ねて送り直した').toBe(true);
            expect(res.docHasAi, '(a)(b) 画面に外の変更が出た').toBe(true);
            expect(res.shapes, '画面で置いた図形は消えない').toBe(2 * (i + 1));
            queuedRuns.push(res.queued);
            applyRuns.push(res.applied);
            console.log(`[MCW-AC-5 TC-PERF-02] run ${i}: (a) queue + merge into the save ${res.queued.toFixed(1)}ms, (b) merge + load + render + resend ${res.applied.toFixed(1)}ms`);
        }
        expect(median(queuedRuns)).toBeLessThan(200);
        expect(median(applyRuns)).toBeLessThan(200);
    });
});
