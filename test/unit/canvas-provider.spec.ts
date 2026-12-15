/**
 * canvas-provider.spec.ts — VS Code 単体の custom editor（fractal.canvas = src/canvasProvider.ts）の host（spec 20261201-1713-canvas D3 / D6 / D9）
 *
 * AC-10 は手動の確認（VS Code の画面）だが、host の分岐は vscode を stub して本物の CanvasProvider を通す
 * （selfwrite-reconcile-outliner.spec.ts と同じ読み方。webview は postMessage の記録だけ）。
 * - VS Code の 'undo'（custom editor の undoRedoService）で戻された文書は元に書き直して保存し、canvas の履歴へ canvasUndo を送る
 *   （二重の undo・dirty のまま・未知の version の前の中身を蘇らせない）。text editor 側の undo（canvas が active でない）は外の変更
 * - 保存の楽観ロック（baseHash が今の文書と違えば書かずに読み直させる）
 * - リンクカードは fractal:// だけ開く（D2）
 * - リンクの解決・画像の保存は正典 notes-canvas-host（Notes と同じ関数 — 写しの drift を起こさない）
 */
import { test, expect } from '@playwright/test';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

// eslint-disable-next-line @typescript-eslint/no-var-requires
const CM = require('../../src/shared/canvas-model.js');
// eslint-disable-next-line @typescript-eslint/no-var-requires
const L = require('../../src/shared/inapp-link-utils.js');

const dirs: string[] = [];
function tmp(prefix: string): string {
    const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
    dirs.push(d);
    return d;
}
test.afterAll(() => { for (const d of dirs) { try { fs.rmSync(d, { recursive: true, force: true }); } catch { /* noop */ } } });

type Listener = (e: any) => void;

/** vscode の stub と、CanvasProvider に渡す document / panel（文書の中身・保存・送ったメッセージを記録する） */
function makeEnv(canvasPath: string, initial: string) {
    const state = {
        text: initial,
        dirty: false,
        saves: 0,
        applyEdits: 0,
        posted: [] as any[],
        commands: [] as any[][],
        external: [] as string[],
        infos: [] as string[],
        changeListeners: [] as Listener[],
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
    const fire = (reason?: number) => {
        for (const l of state.changeListeners.slice()) { l({ document, contentChanges: [{ text: '' }], reason }); }
    };
    const vscodeNs: any = {
        Uri: {
            file: (p: string) => uriOf(p),
            joinPath: (base: any, ...parts: string[]) => uriOf(path.join(base.fsPath, ...parts)),
            parse: (s: string) => ({ toString: () => s }),
        },
        Range: class { constructor(..._a: unknown[]) { /* noop */ } },
        WorkspaceEdit: class {
            content: string | null = null;
            replace(_u: unknown, _r: unknown, content: string) { this.content = content; }
        },
        RelativePattern: class { constructor(..._a: unknown[]) { /* noop */ } },
        TextDocumentChangeReason: { Undo: 1, Redo: 2 },
        workspace: {
            getConfiguration: () => ({ get: (_k: string, d: unknown) => d }),
            // 本物の VS Code と同じく、applyEdit は onDidChangeTextDocument を（reason なしで）すぐ出す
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
        window: {
            showErrorMessage: () => undefined,
            showWarningMessage: () => undefined,
            showInformationMessage: (m: string) => { state.infos.push(m); return undefined; },
        },
        commands: { executeCommand: async (...a: any[]) => { state.commands.push(a); } },
        env: { language: 'en', openExternal: async (u: any) => { state.external.push(String(u)); return true; } },
        ViewColumn: {},
        EventEmitter: class { event = () => ({ dispose: () => { /* noop */ } }); fire() { /* noop */ } },
    };
    const webview: any = {
        html: '',
        options: {},
        cspSource: 'vscode-resource:',
        asWebviewUri: (u: any) => ({ toString: () => 'vscode-resource:' + u.fsPath }),
        postMessage: (m: any) => { state.posted.push(JSON.parse(JSON.stringify(m))); return Promise.resolve(true); },
        onDidReceiveMessage: (h: any) => { state.receive = h; return { dispose: () => { /* noop */ } }; },
    };
    const panel: any = {
        webview,
        active: true,
        visible: true,
        onDidChangeViewState: () => ({ dispose: () => { /* noop */ } }),
        onDidDispose: () => ({ dispose: () => { /* noop */ } }),
    };
    /** VS Code の undo / redo（undoRedoService が文書の中身を戻す）を真似る */
    const nativeUndo = (toText: string, reason: 1 | 2 = 1) => { state.text = toText; state.dirty = true; fire(reason); };
    return { state, document, panel, vscodeNs, nativeUndo, fire };
}

/** 本物の CanvasProvider を vscode の stub で読む（src/ の require cache は読み直す — stub を混ぜない） */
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

const flush = () => new Promise((r) => setTimeout(r, 20));
const canvasText = (c: any) => CM.serializeCanvas(CM.parseCanvas(JSON.stringify(c)).canvas);

async function open(prefix: string, initial?: string, folders: string[] = []) {
    const dir = tmp(prefix);
    const canvasPath = path.join(dir, 'board.canvas');
    const v0 = initial ?? canvasText({ version: 1, id: 'board', title: 'board', items: [], edges: [] });
    fs.writeFileSync(canvasPath, v0);
    const env = makeEnv(canvasPath, v0);
    const mod = loadProvider(env.vscodeNs);
    const provider = new mod.CanvasProvider({ extensionUri: { fsPath: '/ext' }, globalState: { get: () => true } } as any, { getNoteFolders: () => folders });
    await provider.resolveCustomTextEditor(env.document as any, env.panel, {} as any);
    return { ...env, dir, canvasPath, v0 };
}

test.describe('AC-10 VS Code の custom editor（fractal.canvas）の host', () => {
    test('AC-10: VS Code の undo / redo（Edit メニュー等）は文書を元に書き直して保存し、canvas の履歴へ canvasUndo / canvasRedo を送る', async () => {
        const env = await open('canvas-prov-undo-');
        const v1 = canvasText({ version: 1, id: 'board', title: 'board', items: [{ id: 'a', type: 'sticky', x: 0, y: 0, w: 100, h: 80, text: '1 枚目', color: 'yellow' }], edges: [] });
        await env.state.receive!({ type: 'saveCanvas', content: v1, baseHash: CM.hashText(env.v0) });
        expect(env.state.text).toBe(v1);
        expect(env.state.saves).toBe(1);
        expect(env.state.posted.filter((m) => m.type === 'updateData')).toEqual([]);   // 自分の編集は送り返さない

        // custom editor の 'undo' が TextDocument を v0 へ戻した
        env.state.posted.length = 0;
        env.nativeUndo(env.v0, 1);
        await flush();
        expect(env.state.text, '文書は最後に揃えた中身へ戻す（canvas の履歴と二重に戻さない）').toBe(v1);
        expect(env.state.dirty, '自動保存のまま（dirty を残さない — D6）').toBe(false);
        expect(fs.readFileSync(env.canvasPath, 'utf8')).toBe(v1);
        expect(env.state.posted.map((m) => m.type)).toEqual(['canvasUndo']);   // 読み直し（updateData = undo 履歴が消える）は送らない

        env.state.posted.length = 0;
        env.nativeUndo(env.v0, 2);
        await flush();
        expect(env.state.text).toBe(v1);
        expect(env.state.posted.map((m) => m.type)).toEqual(['canvasRedo']);

        // canvas の画面が active でない（同じ文書を text editor で開いて undo した）= 外の変更として画面へ送る（spec 20261215-1541-mcp-canvas-write D4:
        // baseHash = その前に画面と揃えていた中身 — 画面はそれを基準に混ぜる）
        env.panel.active = false;
        env.state.posted.length = 0;
        env.nativeUndo(env.v0, 1);
        await flush();
        expect(env.state.text).toBe(env.v0);
        expect(env.state.posted).toEqual([{ type: 'updateData', content: env.v0, baseHash: CM.hashText(v1) }]);
    });

    test('AC-10: 未知の version へ外で書き換えた後の VS Code の undo は、前の中身を蘇らせて上書きさせない（D9）', async () => {
        const env = await open('canvas-prov-undo-ro-');
        const future = JSON.stringify({ version: 99, id: 'board', items: [{ id: 'h', type: 'hologram' }] });
        // 外の変更（reconcileExternal と同じく文書へ取り込み — reason なし）
        env.state.text = future;
        env.fire(undefined);
        await flush();
        expect(env.state.posted.pop()).toEqual({ type: 'updateData', content: future, baseHash: CM.hashText(env.v0) });   // baseHash: D4
        // VS Code の undo が取り込み前（v0 = 書ける中身）へ戻した
        env.nativeUndo(env.v0, 1);
        await flush();
        expect(env.state.text).toBe(future);
        // webview の保存（v0 を元にした編集）は書かない（文書は未知の version）
        const edit = canvasText({ version: 1, id: 'board', title: 'board', items: [{ id: 'z', type: 'sticky', x: 0, y: 0, w: 10, h: 10, text: 'x', color: 'yellow' }], edges: [] });
        await env.state.receive!({ type: 'saveCanvas', content: edit, baseHash: CM.hashText(env.v0) });
        expect(env.state.text).toBe(future);
    });

    // spec 20261215-1541-mcp-canvas-write D4 で改めた（前の期待: 書かずに今の文書で読み直させ、「最後の編集は保存しなかった」を知らせる。今は正典 canvas-merge で
    // 混ぜて書き、画面に混ぜた中身を送る — 混ぜられないときだけ前の扱い: canvas-external-merge-host.spec.ts MCW-AC-3）
    test('AC-10: 保存の楽観ロック — 元にした中身（baseHash）が今の文書と違えば（外が先に書いた）、正典で混ぜて書き、画面に混ぜた中身を送る（知らせない — spec 20261215-1541 D4）', async () => {
        const env = await open('canvas-prov-lock-');
        const ext = canvasText({ version: 1, id: 'board', title: '外', items: [{ id: 'e', type: 'sticky', x: 0, y: 0, w: 100, h: 80, text: '外の付箋', color: 'yellow' }], edges: [] });
        env.state.text = ext;   // 取り込み済みの外の変更（webview への updateData はまだ届いていない）
        const mine = canvasText({ version: 1, id: 'board', title: 'board', items: [{ id: 'm', type: 'sticky', x: 5, y: 5, w: 100, h: 80, text: '画面', color: 'yellow' }], edges: [] });
        env.state.posted.length = 0;
        const edits0 = env.state.applyEdits;
        await env.state.receive!({ type: 'saveCanvas', content: mine, baseHash: CM.hashText(env.v0) });
        expect(env.state.applyEdits).toBe(edits0 + 1);
        const merged = JSON.parse(env.state.text);
        expect(merged.items.map((it: any) => it.text).sort()).toEqual(['外の付箋', '画面']);   // どちらの変更も消えない
        expect(merged.title).toBe('外');
        expect(env.state.posted).toEqual([{ type: 'updateData', content: env.state.text, baseHash: CM.hashText(mine) }]);
        expect(env.state.infos).toEqual([]);
        // 文書の改行の形が違っても同じ中身なら通す（VS Code は改行を文書の形に直す）
        const cur = env.state.text;
        const mine2 = canvasText({ ...JSON.parse(cur), items: JSON.parse(cur).items.concat([{ id: 'n', type: 'sticky', x: 300, y: 5, w: 100, h: 80, text: '次', color: 'yellow' }]) });
        env.state.text = cur.replace(/\n/g, '\r\n');
        await env.state.receive!({ type: 'saveCanvas', content: mine2, baseHash: CM.hashText(cur) });
        expect(env.state.text).toBe(mine2);
    });

    test('AC-10: リンクカードは fractal:// だけ開く（file:// の .app・https は開かない — D2）', async () => {
        const env = await open('canvas-prov-link-');
        for (const href of ['file:///Applications/Calculator.app', 'https://example.com/', 'vscode://settings']) {
            await env.state.receive!({ type: 'openLink', href });
            await env.state.receive!({ type: 'openCanvasLinkInNewTab', href });
        }
        expect(env.state.commands).toEqual([]);
        expect(env.state.external).toEqual([]);
        await env.state.receive!({ type: 'openLink', href: 'fractal://note/n/md/a' });
        expect(env.state.commands).toEqual([['fractal.navigateInAppLink', 'fractal://note/n/md/a']]);
    });

    test('AC-10: リンクの解決・画像の保存は正典 notes-canvas-host（id に / を含む canvas リンクは開かない）。空のファイルの id はファイル名', async () => {
        const note = tmp('canvas-prov-note-');
        const folder = path.basename(note);
        fs.writeFileSync(path.join(note, 'outline.note'), JSON.stringify({
            version: 1, rootIds: ['c1'],
            items: {
                c1: { type: 'file', id: 'c1', title: '台帳の名前', ext: 'canvas' },
                'sub/x': { type: 'file', id: 'sub/x', title: 'サブフォルダ', ext: 'canvas' },
            },
        }));
        fs.writeFileSync(path.join(note, 'c1.canvas'), canvasText({ version: 1, id: 'c1', title: '中身の名前', items: [], edges: [] }));
        fs.mkdirSync(path.join(note, 'sub'));
        fs.writeFileSync(path.join(note, 'sub', 'x.canvas'), canvasText({ version: 1, id: 'x', title: '外れ', items: [], edges: [] }));

        const env = await open('canvas-prov-canon-', '', [note]);
        // 空のファイル: webview の新しいキャンバスの id はファイル名（In-App リンクの canvasId と揃える — D4）
        expect(env.panel.webview.html).toContain('newCanvasDefaults: {"id":"board","title":"board"}');
        // 単体の画像は https を読まない（img-src に https: を入れない）
        expect(env.panel.webview.html).toMatch(/img-src vscode-resource: data: blob:;/);

        await env.state.receive!({ type: 'resolveCanvasLinks', urls: [L.buildCanvasLink(folder, 'c1'), L.buildCanvasLink(folder, 'sub/x')] });
        const res = env.state.posted.find((m) => m.type === 'canvasLinksResolved').results;
        expect(res[0]).toMatchObject({ kind: 'canvas', missing: false, title: '中身の名前' });
        expect(res[1]).toMatchObject({ kind: 'canvas', missing: true });

        const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAIAAAB7QOjdAAAAD0lEQVR4nGP4z8DAwPAfAAcAAf9+CLHQAAAAAElFTkSuQmCC';
        await env.state.receive!({ type: 'saveCanvasImage', requestId: 'r1', dataUrl: png, fileName: 'shot.png' });
        const saved = env.state.posted.find((m) => m.type === 'canvasImageSaved');
        expect(saved).toMatchObject({ requestId: 'r1' });
        expect(typeof saved.src).toBe('string');
        expect(fs.existsSync(path.join(env.dir, saved.src))).toBe(true);
        expect(path.basename(saved.src)).toBe('shot.png');
        await env.state.receive!({ type: 'saveCanvasImage', requestId: 'r2', dataUrl: 'data:text/plain;base64,AAAA', fileName: 'x.txt' });
        expect(env.state.posted.find((m) => m.type === 'canvasImageSaved' && m.requestId === 'r2')).toMatchObject({ error: 'not-image' });
    });
});

// spec 20261208-1235-canvas-as-attachment（2026-12-13 レビュー）: 同じキャンバスを VS Code 単体の canvas のエディタ（Open in Standalone）で開いたまま、
// Notes がツリー ⇄ md・ノードで持ち物の印（top-level の attachment）を書く・外しても、画面を読み直さない（undo を消さない）・印の前の中身を元にした
// 保存を古い編集にしない・保存で印を消さない（正典 canvas-model の sameExceptAttachment / matchAttachmentText — Notes の NotesFileManager と同じ）。
// 直す前に落ちることの確かめ（2026-12-13）: canvasProvider.ts の印だけの変化の枝（onDidChangeTextDocument・reconcileExternal）と保存の markBase・
// matchAttachmentText を前に戻すと落ちる（updateData で読み直す・「外で変わったので読み直した」・保存で印が消える）
test.describe('CAA-AC-1 VS Code 単体の canvas のエディタと持ち物の印（レビュー 2026-12-13）', () => {
    const board = (stickies: string[]) => canvasText({
        version: 1, id: 'board', title: 'board', edges: [],
        items: stickies.map((s, i) => ({ id: 's' + i, type: 'sticky', x: 0, y: i * 100, w: 100, h: 80, text: s, color: 'yellow' })),
    });
    const withMark = (t: string, on: boolean) => CM.setAttachmentText(t, on).text as string;
    const reloads = (env: any) => env.state.posted.filter((m: any) => m.type === 'updateData');

    test('CAA-AC-1: 印だけの変化（VS Code がディスクから読み直した・ファイルの watcher）は画面を読み直さず文書だけ進める。印の前の中身を元にした保存は古い編集にしない（編集は残る）・書く中身の印は今の文書に合わせる。VS Code の undo でも印は戻らない。中身が本当に変わった外の変更は今までどおり読み直させる', async () => {
        // open() と同じ組み方 + ファイルの watcher（reconcileExternal の道）を捕まえ、ディスクは本物のファイルを読む
        const dir = tmp('canvas-prov-mark-');
        const canvasPath = path.join(dir, 'board.canvas');
        const v0 = board(['a']);
        fs.writeFileSync(canvasPath, v0);
        const env0 = makeEnv(canvasPath, v0);
        let onDiskChange: ((uri: unknown) => void) | null = null;
        env0.vscodeNs.workspace.createFileSystemWatcher = () => ({
            onDidChange: (cb: (uri: unknown) => void) => { onDiskChange = cb; return { dispose: () => { /* noop */ } }; },
            dispose: () => { /* noop */ },
        });
        env0.vscodeNs.workspace.fs.readFile = async () => new TextEncoder().encode(fs.readFileSync(canvasPath, 'utf8'));
        const mod = loadProvider(env0.vscodeNs);
        const provider = new mod.CanvasProvider({ extensionUri: { fsPath: '/ext' }, globalState: { get: () => true } } as any, { getNoteFolders: () => [] });
        await provider.resolveCustomTextEditor(env0.document as any, env0.panel, {} as any);
        const env = { ...env0, canvasPath, v0 };
        const v1 = board(['a', 'b']);
        await env.state.receive!({ type: 'saveCanvas', content: v1, baseHash: CM.hashText(env.v0) });
        expect(env.state.text).toBe(v1);
        env.state.posted.length = 0;

        // Notes がツリー → md へ移して印を書いた（VS Code が閉じていない文書をディスクから読み直す — onDidChangeTextDocument）
        const v1m = withMark(v1, true);
        env.state.text = v1m;
        env.fire(undefined);
        await flush();
        expect(reloads(env), '印だけの変化で画面を読み直さない（undo が消える）').toEqual([]);
        // 画面の次の保存（印の前の v1 を元に付箋を足した — 印の無い中身）: 古い編集にしない・印は残す・付箋も書く
        const v2 = board(['a', 'b', 'c']);
        await env.state.receive!({ type: 'saveCanvas', content: v2, baseHash: CM.hashText(v1) });
        expect(env.state.infos, '「外で変わったので読み直した」にしない').toEqual([]);
        expect(reloads(env)).toEqual([]);
        expect(JSON.parse(env.state.text).attachment, '保存で印を消さない').toBe(true);
        expect(JSON.parse(env.state.text).items.map((it: any) => it.text)).toEqual(['a', 'b', 'c']);
        // その次の保存（画面は v2 を元にする — 画面の中身には印が無いまま）も通る
        const v3 = board(['a', 'b', 'c', 'd']);
        await env.state.receive!({ type: 'saveCanvas', content: v3, baseHash: CM.hashText(v2) });
        expect(env.state.infos).toEqual([]);
        expect(JSON.parse(env.state.text)).toMatchObject({ attachment: true });
        expect(JSON.parse(env.state.text).items.length).toBe(4);
        // VS Code の undo（Edit メニュー）: 文書は最後に揃えた中身（印つき）へ戻す — 印を消して保存しない
        env.state.posted.length = 0;
        env.nativeUndo(v1, 1);
        await flush();
        expect(JSON.parse(env.state.text).attachment).toBe(true);
        expect(env.state.posted.map((m: any) => m.type)).toEqual(['canvasUndo']);

        // Notes がツリーへ戻して印を外した（ファイルの watcher の道 — 文書はまだ古い）: 文書だけ進めて画面は読み直さない
        const noMark = withMark(env.state.text, false);
        fs.writeFileSync(env.canvasPath, noMark);
        env.state.posted.length = 0;
        expect(onDiskChange, 'ファイルの watcher を登録している').toBeTruthy();
        (onDiskChange as unknown as (uri: unknown) => void)(env.document.uri);
        await new Promise((r) => setTimeout(r, 200));
        expect(env.state.text).toBe(noMark);
        expect(env.state.dirty).toBe(false);
        expect(reloads(env)).toEqual([]);
        // 画面の次の保存（画面は v3 — 印の無い中身 — を元にする）: 通り、印は付けない
        const v4 = board(['a', 'b', 'c', 'd', 'e']);
        await env.state.receive!({ type: 'saveCanvas', content: v4, baseHash: CM.hashText(v3) });
        expect(env.state.infos).toEqual([]);
        expect(env.state.text).toBe(v4);
        expect('attachment' in JSON.parse(env.state.text)).toBe(false);

        // 中身が本当に変わった外の変更は今までどおり外の変更として画面へ送る（印の扱いで外の変更を消さない）。spec 20261215-1541-mcp-canvas-write D4 で
        // 改めた（前の期待: そのあとの古い中身を元にした保存は書かずに読み直させて知らせる）: baseHash（その前に画面と揃えていた中身 v4）を付けて送り、
        // 古い保存は正典で混ぜて書く — 外の変更（s0 の文字・s1〜s4 を消した）も画面の編集（足した s5）も残り、知らせない
        const ext = board(['外']);
        env.state.text = ext;
        env.fire(undefined);
        await flush();
        expect(reloads(env)).toEqual([{ type: 'updateData', content: ext, baseHash: CM.hashText(v4) }]);
        const stale = board(['a', 'b', 'c', 'd', 'e', '古い']);
        env.state.posted.length = 0;
        await env.state.receive!({ type: 'saveCanvas', content: stale, baseHash: CM.hashText(v4) });
        expect(JSON.parse(env.state.text).items.map((it: any) => `${it.id}:${it.text}`)).toEqual(['s0:外', 's5:古い']);
        expect(env.state.infos).toEqual([]);
        expect(reloads(env)).toEqual([{ type: 'updateData', content: env.state.text, baseHash: CM.hashText(stale) }]);
    });
});
