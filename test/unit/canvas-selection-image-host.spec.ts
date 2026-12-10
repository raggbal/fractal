/**
 * canvas-selection-image-host.spec.ts — 選んだものを画像に（spec 20261208-1211-canvas-selection-image）の host 側
 *
 * CSI-AC-2（host の分岐）: VS Code 単体の custom editor（src/canvasProvider.ts — 本物を vscode と child_process の stub で読む）が
 *   - requestCanvasExportImages: .canvas のフォルダの中の実体で中身が画像の形のものだけを data URL で返す（外を指す symlink・画像でない
 *     中身・`..`・無いものは読まない — L-20261124-textual-containment-symlink の counterfactual）
 *   - exportCanvasImage copy（webview のクリップボードで写せなかったときだけ来る）: PNG を一時ファイル（0600）にして画像のクリップボードの口
 *     （OS の道具）へ渡し、写した後に消す。道具が失敗した・終わらない（上限の時間で止める）ら error 'clipboard'（webview が保存を勧める）。
 *     Linux の xclip は親が終わったら（exit — 裏に残った子が stdio を持つので close は来ない）。PNG でない中身は道具に渡さない。remote の窓では
 *     道具を使わない（向こうの機械のクリップボードに写ってしまう）
 *   - exportCanvasImage save: host の保存の画面（PNG / SVG の filter・既定は .canvas のフォルダの「title.png」— 名前は書記素の途中で切らず
 *     UTF-8 で 200 バイトまで）。選んだ拡張子の形で書く（.svg = SVG・.png = PNG・ほかの拡張子と拡張子なし = .png を足す — 足した名前は
 *     新しく作るときだけ: あるファイル・壊れた symlink には書かず exists と名前）。書くのは保存の画面が返した URI（scheme はそのまま）。
 *     やめたら何も書かない。次の既定は前のフォルダ
 *   - 埋め込む画像の読み込みは合わせて 32MB まで — 超えるものは開かずに too-large（予算を使い切った後は読まない）。全体の時間の上限
 * Notes の面（notesCanvasExportImages / notesExportCanvasImage）は test/specs/canvas-selection-image.spec.ts が本物の Notes の host で通す
 */
import { test, expect } from '@playwright/test';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

// eslint-disable-next-line @typescript-eslint/no-var-requires
const CM = require('../../src/shared/canvas-model.js');

const RED_PNG_B64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==';
const RED_PNG = Buffer.from(RED_PNG_B64, 'base64');
const SVG_TEXT = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><rect width="10" height="10" fill="#00f"/></svg>';

const dirs: string[] = [];
function tmp(prefix: string): string {
    const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
    dirs.push(d);
    return d;
}
test.afterAll(() => { for (const d of dirs) { try { fs.rmSync(d, { recursive: true, force: true }); } catch { /* noop */ } } });

/** vscode.Uri の代わり（scheme・path・fsPath・with — 保存の画面が返す URI。file 以外は remote の窓で手元を選んだときなど） */
function uriOf(p: string, scheme = 'file'): any {
    return {
        fsPath: p, path: p, scheme,
        with: (c: { path?: string; scheme?: string }) => uriOf(c.path !== undefined ? c.path : p, c.scheme || scheme),
        toString: () => scheme + '://' + p,
    };
}

/** vscode・child_process の stub と、CanvasProvider に渡す document / panel（送ったメッセージ・保存の画面・OS の道具の呼び出しを記録する） */
function makeEnv(canvasPath: string, initial: string) {
    const state = {
        text: initial,
        posted: [] as any[],
        saveCalls: [] as any[],
        saveTo: null as string | any | null,
        written: [] as string[],
        /** workspace.fs.writeFile に渡った URI（scheme・path）。file 以外の scheme の中身は otherFs に */
        fsWrites: [] as Array<{ scheme: string; path: string }>,
        otherFs: new Map<string, Buffer>(),
        spawns: [] as Array<{ cmd: string; args: string[]; options: any; file: string; bytes: Buffer; mode: number; proc: any }>,
        spawnExit: 0,
        /** OS の道具の終わり方: close（osascript・PowerShell）・exit（xclip — 親だけ終わり、裏に残った子が stdio を持つので close は来ない）・hang（終わらない） */
        spawnMode: 'close' as 'close' | 'exit' | 'hang',
        killed: 0,
        remoteName: undefined as string | undefined,
        receive: null as null | ((m: any) => Promise<void> | void),
    };
    const document = {
        uri: uriOf(canvasPath),
        getText: () => state.text,
        get lineCount() { return state.text.split('\n').length; },
        positionAt: (n: number) => ({ offset: n }),
        isDirty: false,
        save: async () => true,
    };
    const vscodeNs: any = {
        Uri: { file: (p: string) => uriOf(p), joinPath: (base: any, ...parts: string[]) => uriOf(path.posix.join(base.path || base.fsPath, ...parts), base.scheme || 'file'), parse: (s: string) => ({ toString: () => s }) },
        Range: class { constructor(..._a: unknown[]) { /* noop */ } },
        WorkspaceEdit: class { replace() { /* noop */ } },
        RelativePattern: class { constructor(..._a: unknown[]) { /* noop */ } },
        TextDocumentChangeReason: { Undo: 1, Redo: 2 },
        workspace: {
            getConfiguration: () => ({ get: (_k: string, d: unknown) => d }),
            applyEdit: async () => true,
            onDidChangeTextDocument: () => ({ dispose: () => { /* noop */ } }),
            onDidChangeConfiguration: () => ({ dispose: () => { /* noop */ } }),
            createFileSystemWatcher: () => ({ onDidChange: () => ({ dispose: () => { /* noop */ } }), dispose: () => { /* noop */ } }),
            fs: {
                readFile: async () => new TextEncoder().encode(state.text),
                writeFile: async (uri: any, bytes: Uint8Array) => {
                    state.fsWrites.push({ scheme: uri.scheme, path: uri.path });
                    if (uri.scheme === 'file') { fs.writeFileSync(uri.fsPath, bytes); state.written.push(uri.fsPath); } else { state.otherFs.set(uri.path, Buffer.from(bytes)); }
                },
                stat: async (uri: any) => {
                    if (uri.scheme === 'file') { return { type: 1, size: fs.statSync(uri.fsPath).size }; }
                    if (state.otherFs.has(uri.path)) { return { type: 1, size: state.otherFs.get(uri.path)!.length }; }
                    throw Object.assign(new Error('EntryNotFound (FileSystemError)'), { code: 'FileNotFound' });
                },
            },
        },
        window: {
            showErrorMessage: () => undefined,
            showWarningMessage: () => undefined,
            showInformationMessage: () => undefined,
            showSaveDialog: async (o: any) => { state.saveCalls.push(o); return state.saveTo ? (typeof state.saveTo === 'string' ? uriOf(state.saveTo) : state.saveTo) : undefined; },
        },
        commands: { executeCommand: async () => undefined },
        env: { language: 'en', clipboard: { writeText: async () => undefined }, openExternal: async () => true, get remoteName() { return state.remoteName; } },
        ViewColumn: {},
        EventEmitter: class { event = () => ({ dispose: () => { /* noop */ } }); fire() { /* noop */ } },
    };
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { EventEmitter } = require('events');
    const fakeSpawn = (cmd: string, args: string[], options?: any) => {
        const m = /([^"' ]*fractal-canvas-[0-9a-f]+\.png)/.exec((args || []).join(' '));
        const file = m ? m[1] : '';
        const st = file && fs.existsSync(file) ? fs.statSync(file) : null;
        const proc: any = new EventEmitter();
        proc.stderr = new EventEmitter();
        proc.stderr.destroy = () => { proc.stderrDestroyed = true; };
        proc.stdout = new EventEmitter();
        proc.kill = () => { state.killed++; };
        state.spawns.push({ cmd, args, options, file, bytes: st ? fs.readFileSync(file) : Buffer.alloc(0), mode: st ? st.mode & 0o777 : -1, proc });
        if (state.spawnMode === 'close') { setTimeout(() => proc.emit('close', state.spawnExit), 5); }
        if (state.spawnMode === 'exit') { setTimeout(() => proc.emit('exit', state.spawnExit, null), 5); }
        return proc;
    };
    const webview: any = {
        html: '', options: {}, cspSource: 'vscode-resource:',
        asWebviewUri: (u: any) => ({ toString: () => 'vscode-resource:' + u.fsPath }),
        postMessage: (msg: any) => { state.posted.push(msg); return Promise.resolve(true); },
        onDidReceiveMessage: (h: any) => { state.receive = h; return { dispose: () => { /* noop */ } }; },
    };
    const panel: any = { webview, active: true, visible: true, onDidChangeViewState: () => ({ dispose: () => { /* noop */ } }), onDidDispose: () => ({ dispose: () => { /* noop */ } }) };
    return { state, document, panel, vscodeNs, fakeSpawn };
}

/**
 * 本物の CanvasProvider を stub で読む（src/ の require cache は読み直す — stub を混ぜない）。同じ読み込みの image-clipboard（待つ時間の上限を
 * 変える口）・notes-canvas-host（埋め込む画像を読む正典）も返す
 */
function loadProvider(vscodeNs: any, fakeSpawn: any): any {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const Module = require('module');
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const realCp = require('child_process');
    const orig = Module._load;
    const clear = () => Object.keys(require.cache).filter((k) => k.includes(`${path.sep}src${path.sep}`)).forEach((k) => { delete require.cache[k]; });
    Module._load = function (request: string) {
        if (request === 'vscode') { return vscodeNs; }
        if (request === 'child_process') { return { ...realCp, spawn: fakeSpawn }; }
        // eslint-disable-next-line prefer-rest-params
        return orig.apply(this, arguments as any);
    };
    try {
        clear();
        return {
            ...require('../../src/canvasProvider'),
            clipboard: require('../../src/shared/image-clipboard'),
            canvasHost: require('../../src/shared/notes-canvas-host'),
        };
    } finally {
        Module._load = orig;
        clear();
    }
}

async function open(prefix: string, title = '設計図') {
    const dir = tmp(prefix);
    const canvasPath = path.join(dir, 'board.canvas');
    const text = CM.serializeCanvas(CM.parseCanvas(JSON.stringify({ version: 1, id: 'board', title, items: [], edges: [] })).canvas);
    fs.writeFileSync(canvasPath, text);
    const env = makeEnv(canvasPath, text);
    const mod = loadProvider(env.vscodeNs, env.fakeSpawn);
    const provider = new mod.CanvasProvider({ extensionUri: { fsPath: '/ext' }, globalState: { get: () => true } } as any, { getNoteFolders: () => [] });
    await provider.resolveCustomTextEditor(env.document as any, env.panel, {} as any);
    return { ...env, dir, canvasPath, clipboard: mod.clipboard, canvasHost: mod.canvasHost };
}

/** p を待つ（ms を過ぎたら待つのをやめる — 返事が来ないことを、test の時間切れでなく expect で落とす） */
const within = (p: Promise<unknown> | void, ms: number) => Promise.race([Promise.resolve(p), new Promise((r) => setTimeout(r, ms))]);

/** process.platform を一時的に替えて fn を呼ぶ（OS ごとの道具の分かれ目 — 同じ worker の次の test には残さない） */
async function onPlatform(platform: string, fn: () => Promise<unknown>) {
    const desc = Object.getOwnPropertyDescriptor(process, 'platform')!;
    Object.defineProperty(process, 'platform', { value: platform });
    try { await fn(); } finally { Object.defineProperty(process, 'platform', desc); }
}

const reply = (env: any, type: string) => env.state.posted.filter((m: any) => m.type === type).pop();
const pngUrl = 'data:image/png;base64,' + RED_PNG_B64;

test.describe('CSI-AC-2: 選んだものを画像に — VS Code 単体の canvas の host', () => {
    test('CSI-AC-2: 埋め込む画像は .canvas のフォルダの中の実体・中身が画像の形のものだけ data URL で返す（外を指す symlink・画像でない中身・..・無いものは読まない）', async () => {
        const env = await open('csi-img-');
        const imgs = path.join(env.dir, 'images');
        fs.mkdirSync(imgs, { recursive: true });
        fs.writeFileSync(path.join(imgs, 'red.png'), RED_PNG);
        fs.writeFileSync(path.join(imgs, 'icon.svg'), SVG_TEXT);
        fs.writeFileSync(path.join(imgs, 'fake.png'), 'not an image');
        // 外: 同じ赤い PNG と、画像でない手元のファイル（ダミー）。中の名前の symlink が外を指す
        const outside = tmp('csi-outside-');
        fs.writeFileSync(path.join(outside, 'red.png'), RED_PNG);
        fs.writeFileSync(path.join(outside, 'notes.txt'), 'dummy-local-file-EXAMPLE');
        fs.symlinkSync(path.join(outside, 'red.png'), path.join(imgs, 'link-out.png'));
        fs.symlinkSync(path.join(outside, 'notes.txt'), path.join(imgs, 'secret.png'));
        // 中を指す symlink は読む（counterfactual: 先が外かどうかだけで分かれる）
        fs.symlinkSync(path.join(imgs, 'red.png'), path.join(imgs, 'link-in.png'));
        await env.state.receive!({
            type: 'requestCanvasExportImages', requestId: 'r1',
            srcs: ['images/red.png', 'images/icon.svg', 'images/fake.png', 'images/link-out.png', 'images/secret.png', 'images/link-in.png', '../x.png', '/etc/hosts', 'images/none.png', 'images/red.png'],
        });
        const r = reply(env, 'canvasExportImages');
        expect(r.requestId).toBe('r1');
        expect(r.images).toEqual([
            { src: 'images/red.png', dataUrl: pngUrl },
            { src: 'images/icon.svg', dataUrl: 'data:image/svg+xml;base64,' + Buffer.from(SVG_TEXT).toString('base64') },
            { src: 'images/fake.png', error: 'not-image' },
            { src: 'images/link-out.png', error: 'outside' },
            { src: 'images/secret.png', error: 'outside' },
            { src: 'images/link-in.png', dataUrl: pngUrl },
            { src: '../x.png', error: 'unsafe' },
            { src: '/etc/hosts', error: 'unsafe' },
            { src: 'images/none.png', error: 'missing' },
        ]);
    });

    test('CSI-AC-2: コピーは PNG を一時ファイル（0600）にして画像のクリップボードの口（OS の道具）へ渡し、写した後に消す。道具が失敗したら clipboard（保存を勧める）。PNG でなければ道具に渡さない', async () => {
        const env = await open('csi-copy-');
        await env.state.receive!({ type: 'exportCanvasImage', requestId: 'c1', mode: 'copy', png: pngUrl, name: '設計図' });
        expect(reply(env, 'canvasImageExported')).toEqual({ type: 'canvasImageExported', requestId: 'c1', mode: 'copy', ok: true });
        expect(env.state.spawns).toHaveLength(1);
        const sp = env.state.spawns[0];
        expect(sp.cmd).toBe(process.platform === 'darwin' ? 'osascript' : (process.platform === 'win32' ? 'powershell.exe' : 'xclip'));
        expect(fs.realpathSync(path.dirname(sp.file))).toBe(fs.realpathSync(os.tmpdir()));
        expect(sp.bytes.equals(RED_PNG), '渡したのは webview の PNG そのもの').toBe(true);
        if (process.platform !== 'win32') { expect(sp.mode).toBe(0o600); }
        expect(fs.existsSync(sp.file), '写した後は一時ファイルを消す').toBe(false);

        // OS の道具が失敗（環境が許さない）: error 'clipboard'。一時ファイルは消す
        env.state.spawnExit = 1;
        await env.state.receive!({ type: 'exportCanvasImage', requestId: 'c2', mode: 'copy', png: pngUrl });
        expect(reply(env, 'canvasImageExported')).toEqual({ type: 'canvasImageExported', requestId: 'c2', mode: 'copy', ok: false, error: 'clipboard' });
        expect(fs.existsSync(env.state.spawns[1].file)).toBe(false);

        // PNG でない（PNG と名乗る別の中身・別の種類の data URL）: 道具に渡さない
        await env.state.receive!({ type: 'exportCanvasImage', requestId: 'c3', mode: 'copy', png: 'data:image/png;base64,' + Buffer.from('<svg/>').toString('base64') });
        await env.state.receive!({ type: 'exportCanvasImage', requestId: 'c4', mode: 'copy', png: 'data:text/html;base64,PGI+' });
        expect(env.state.posted.filter((m: any) => m.type === 'canvasImageExported').slice(-2).map((m: any) => m.error)).toEqual(['invalid', 'invalid']);
        expect(env.state.spawns).toHaveLength(2);
    });

    test('CSI-AC-2: 保存は host の保存の画面（PNG / SVG・既定は .canvas のフォルダの title.png）で選んだ形で書く。やめたら書かない。拡張子なしは .png を足し、あるファイルは上書きしない', async () => {
        const env = await open('csi-save-');
        const payload = { type: 'exportCanvasImage', mode: 'save', png: pngUrl, svg: SVG_TEXT, name: '設計図/v2' };
        // やめた
        await env.state.receive!({ ...payload, requestId: 's0' });
        expect(reply(env, 'canvasImageExported')).toMatchObject({ requestId: 's0', mode: 'save', ok: false, error: 'cancelled' });
        expect(env.state.saveCalls[0].filters).toEqual({ PNG: ['png'], SVG: ['svg'] });
        expect(env.state.saveCalls[0].defaultUri.fsPath).toBe(path.join(env.dir, '設計図_v2.png'));   // 名前の区切りは _
        expect(env.state.written).toEqual([]);
        // SVG を選んだ
        const out = tmp('csi-save-out-');
        env.state.saveTo = path.join(out, 'board.svg');
        await env.state.receive!({ ...payload, requestId: 's1' });
        expect(reply(env, 'canvasImageExported')).toEqual({ type: 'canvasImageExported', requestId: 's1', mode: 'save', ok: true, fileName: 'board.svg' });
        expect(fs.readFileSync(path.join(out, 'board.svg'), 'utf8')).toBe(SVG_TEXT);
        // 次の保存の画面の既定は前に保存したフォルダ。PNG を選んだ
        env.state.saveTo = path.join(out, 'board.png');
        await env.state.receive!({ ...payload, requestId: 's2' });
        expect(env.state.saveCalls[2].defaultUri.fsPath).toBe(path.join(out, '設計図_v2.png'));
        expect(reply(env, 'canvasImageExported')).toMatchObject({ requestId: 's2', ok: true, fileName: 'board.png' });
        expect(fs.readFileSync(path.join(out, 'board.png')).equals(RED_PNG)).toBe(true);
        // 拡張子なし: .png を足して書く。足した名前のファイルがもうあれば書かない（保存の画面はその名前の上書きを確かめていない）
        env.state.saveTo = path.join(out, 'plain');
        await env.state.receive!({ ...payload, requestId: 's3' });
        expect(reply(env, 'canvasImageExported')).toMatchObject({ requestId: 's3', ok: true, fileName: 'plain.png' });
        expect(fs.readFileSync(path.join(out, 'plain.png')).equals(RED_PNG)).toBe(true);
        fs.writeFileSync(path.join(out, 'keep.png'), 'mine');
        env.state.saveTo = path.join(out, 'keep');
        await env.state.receive!({ ...payload, requestId: 's4' });
        expect(reply(env, 'canvasImageExported'), '書かなかった名前も返す（webview が「同じ名前のファイル（keep.png）がある」と知らせる）')
            .toEqual({ type: 'canvasImageExported', requestId: 's4', mode: 'save', ok: false, error: 'exists', fileName: 'keep.png' });
        expect(fs.readFileSync(path.join(out, 'keep.png'), 'utf8')).toBe('mine');
        // SVG が無い（PNG だけ）なら filter は PNG だけ。title が無ければ .canvas のファイル名
        env.state.saveTo = null;
        await env.state.receive!({ type: 'exportCanvasImage', requestId: 's5', mode: 'save', png: pngUrl, name: '' });
        expect(env.state.saveCalls[5].filters).toEqual({ PNG: ['png'] });
        expect(path.basename(env.state.saveCalls[5].defaultUri.fsPath)).toBe('board.png');
        // 中身が無い・壊れた: 保存の画面を出さずに invalid
        await env.state.receive!({ type: 'exportCanvasImage', requestId: 's6', mode: 'save', png: 'x', svg: '<html>' });
        expect(reply(env, 'canvasImageExported')).toMatchObject({ requestId: 's6', ok: false, error: 'invalid' });
        expect(env.state.saveCalls).toHaveLength(6);
    });

    test('CSI-AC-2: Linux の xclip は親が終わったら（exit）写せたとする — 既定で fork して裏に残った子が stdio を持つので close は来ない。stdin / stdout は渡さず、終わったら stderr を閉じ、一時ファイルを消す', async () => {
        const env = await open('csi-xclip-');
        env.state.spawnMode = 'exit';   // 親だけ終わる（close は来ない）
        await onPlatform('linux', () => within(env.state.receive!({ type: 'exportCanvasImage', requestId: 'x1', mode: 'copy', png: pngUrl }), 3000));
        expect(reply(env, 'canvasImageExported'), '3 秒の内に返事（close を待って止まらない）').toEqual({ type: 'canvasImageExported', requestId: 'x1', mode: 'copy', ok: true });
        const sp = env.state.spawns[0];
        expect(sp.cmd).toBe('xclip');
        expect(sp.args).toEqual(['-selection', 'clipboard', '-t', 'image/png', '-i', sp.file]);
        expect(sp.options && sp.options.stdio, 'stdin / stdout は渡さない（裏に残る子とパイプを持ち合わない）').toEqual(['ignore', 'ignore', 'pipe']);
        expect(sp.proc.stderrDestroyed, '終わったら stderr のパイプを閉じる').toBe(true);
        expect(sp.bytes.equals(RED_PNG)).toBe(true);
        expect(fs.existsSync(sp.file), '写した後は一時ファイルを消す').toBe(false);
        // 親が 0 でなく終わった（DISPLAY が無い など）: clipboard（保存を勧める）
        env.state.spawnExit = 1;
        await onPlatform('linux', () => within(env.state.receive!({ type: 'exportCanvasImage', requestId: 'x2', mode: 'copy', png: pngUrl }), 3000));
        expect(reply(env, 'canvasImageExported')).toEqual({ type: 'canvasImageExported', requestId: 'x2', mode: 'copy', ok: false, error: 'clipboard' });
        expect(fs.existsSync(env.state.spawns[1].file)).toBe(false);
    });

    test('CSI-AC-2: OS の道具が終わらない（止まった）ときは上限の時間で止めて clipboard（保存を勧める）を返し、一時ファイルを消す', async () => {
        const env = await open('csi-hang-');
        env.state.spawnMode = 'hang';
        env.clipboard._setClipboardToolTimeoutForTest(200);
        try {
            const t0 = Date.now();
            await within(env.state.receive!({ type: 'exportCanvasImage', requestId: 'h1', mode: 'copy', png: pngUrl }), 3000);
            expect(reply(env, 'canvasImageExported'), '上限の時間で返事').toEqual({ type: 'canvasImageExported', requestId: 'h1', mode: 'copy', ok: false, error: 'clipboard' });
            expect(Date.now() - t0).toBeLessThan(3000);
            expect(env.state.killed, '止まった道具は止める').toBe(1);
            expect(fs.existsSync(env.state.spawns[0].file)).toBe(false);
        } finally {
            env.clipboard._setClipboardToolTimeoutForTest(null);
        }
    });

    test('CSI-AC-2: remote の窓（vscode.env.remoteName あり — host は向こうの機械）では OS の道具を使わずに clipboard（保存を勧める）', async () => {
        const env = await open('csi-remote-');
        env.state.remoteName = 'ssh-remote';
        await env.state.receive!({ type: 'exportCanvasImage', requestId: 'r1', mode: 'copy', png: pngUrl });
        expect(reply(env, 'canvasImageExported')).toEqual({ type: 'canvasImageExported', requestId: 'r1', mode: 'copy', ok: false, error: 'clipboard' });
        expect(env.state.spawns, '向こうの機械のクリップボードに写して「コピーしました」としない').toHaveLength(0);
    });

    test('CSI-AC-2: 保存は保存の画面が返した URI に書く（scheme はそのまま — remote の窓で手元を選んだとき）。足した名前の有無もその URI で確かめ、次の既定のフォルダもその URI', async () => {
        const env = await open('csi-scheme-');
        const payload = { type: 'exportCanvasImage', mode: 'save', png: pngUrl, svg: SVG_TEXT, name: 'ボード' };
        env.state.saveTo = uriOf('/Users/me/Downloads/board.svg', 'vscode-local');
        await env.state.receive!({ ...payload, requestId: 'u1' });
        expect(reply(env, 'canvasImageExported')).toEqual({ type: 'canvasImageExported', requestId: 'u1', mode: 'save', ok: true, fileName: 'board.svg' });
        expect(env.state.fsWrites).toEqual([{ scheme: 'vscode-local', path: '/Users/me/Downloads/board.svg' }]);
        expect(env.state.otherFs.get('/Users/me/Downloads/board.svg')!.toString('utf8')).toBe(SVG_TEXT);
        // 拡張子なし: 同じ scheme で .png を足して書く。もう一度同じ名前なら書かない（exists と名前）
        env.state.saveTo = uriOf('/Users/me/Downloads/plain', 'vscode-local');
        await env.state.receive!({ ...payload, requestId: 'u2' });
        expect(reply(env, 'canvasImageExported')).toMatchObject({ requestId: 'u2', ok: true, fileName: 'plain.png' });
        expect(env.state.fsWrites[1]).toEqual({ scheme: 'vscode-local', path: '/Users/me/Downloads/plain.png' });
        await env.state.receive!({ ...payload, requestId: 'u3' });
        expect(reply(env, 'canvasImageExported')).toMatchObject({ requestId: 'u3', ok: false, error: 'exists', fileName: 'plain.png' });
        expect(env.state.fsWrites).toHaveLength(2);
        // 次の保存の画面の既定は、前に保存した（手元の）フォルダ（u1 の後に開いた u2 の画面）
        expect(env.state.saveCalls[0].defaultUri.scheme).toBe('file');
        expect(env.state.saveCalls[1].defaultUri.scheme).toBe('vscode-local');
        expect(env.state.saveCalls[1].defaultUri.path).toBe('/Users/me/Downloads/ボード.png');
        expect(env.state.written, 'host の機械の同じパスには書かない').toEqual([]);
    });

    test('CSI-AC-2: 足した名前が壊れた symlink なら、その先（選んだフォルダの外）に作らない — exists（L-20261207-symlink-dest-write）', async () => {
        const env = await open('csi-link-');
        const out = tmp('csi-link-out-');
        const outside = tmp('csi-link-outside-');
        fs.symlinkSync(path.join(outside, 'created.png'), path.join(out, 'link.png'));   // 先はまだ無い（壊れた symlink）
        env.state.saveTo = path.join(out, 'link');
        await env.state.receive!({ type: 'exportCanvasImage', requestId: 'l1', mode: 'save', png: pngUrl, svg: SVG_TEXT, name: 'x' });
        expect(reply(env, 'canvasImageExported')).toEqual({ type: 'canvasImageExported', requestId: 'l1', mode: 'save', ok: false, error: 'exists', fileName: 'link.png' });
        expect(fs.existsSync(path.join(outside, 'created.png')), 'symlink の先に作らない').toBe(false);
        expect(fs.lstatSync(path.join(out, 'link.png')).isSymbolicLink()).toBe(true);
    });

    test('CSI-AC-2: 書く形は .png / .svg だけ（大文字も）。ほかの拡張子（「Release 1.3」・打った「notes.md」）は .png を足した新しい名前に書き、選んだ名前のファイルを PNG の中身で上書きしない', async () => {
        const env = await open('csi-ext-');
        const out = tmp('csi-ext-out-');
        const payload = { type: 'exportCanvasImage', mode: 'save', png: pngUrl, svg: SVG_TEXT, name: 'x' };
        env.state.saveTo = path.join(out, 'Release 1.3');
        await env.state.receive!({ ...payload, requestId: 'e1' });
        expect(reply(env, 'canvasImageExported')).toMatchObject({ requestId: 'e1', ok: true, fileName: 'Release 1.3.png' });
        expect(fs.readFileSync(path.join(out, 'Release 1.3.png')).equals(RED_PNG)).toBe(true);
        expect(fs.existsSync(path.join(out, 'Release 1.3')), '拡張子の無い PNG を作らない').toBe(false);
        fs.writeFileSync(path.join(out, 'notes.md'), '# mine');
        env.state.saveTo = path.join(out, 'notes.md');
        await env.state.receive!({ ...payload, requestId: 'e2' });
        expect(reply(env, 'canvasImageExported')).toMatchObject({ requestId: 'e2', ok: true, fileName: 'notes.md.png' });
        expect(fs.readFileSync(path.join(out, 'notes.md'), 'utf8')).toBe('# mine');
        env.state.saveTo = path.join(out, 'BOARD.SVG');
        await env.state.receive!({ ...payload, requestId: 'e3' });
        expect(reply(env, 'canvasImageExported')).toMatchObject({ requestId: 'e3', ok: true, fileName: 'BOARD.SVG' });
        expect(fs.readFileSync(path.join(out, 'BOARD.SVG'), 'utf8')).toBe(SVG_TEXT);
    });

    test('CSI-AC-2: 既定の名前は書記素の途中で切らず（絵文字を割らない）、UTF-8 で 200 バイトまで（和文の長い title でも ext4 などの 255 バイトに収まる）。対になっていないサロゲートは _', async () => {
        const env = await open('csi-stem-');
        const names = ['あ'.repeat(100), 'a'.repeat(99) + '😀' + 'b', 'x\uD800y'];
        for (const [i, name] of names.entries()) {
            await env.state.receive!({ type: 'exportCanvasImage', requestId: 'n' + i, mode: 'save', png: pngUrl, name });
        }
        const bases = env.state.saveCalls.map((c: any) => path.basename(c.defaultUri.fsPath));
        expect(bases[0]).toBe('あ'.repeat(66) + '.png');
        expect(Buffer.byteLength(bases[0], 'utf8')).toBeLessThanOrEqual(204);
        expect(bases[1], '100 文字目の絵文字を割らない').toBe('a'.repeat(99) + '😀.png');
        expect(bases[2]).toBe('x_y.png');
        for (const b of bases) { expect(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]|\uFFFD/.test(b), b).toBe(false); }
    });

    test('CSI-AC-2: 埋め込む画像は合わせて 32MB まで — 超えるものは開かずに too-large（予算を使い切った後は読まない）。小さいものは続けて読む', async () => {
        const env = await open('csi-budget-');
        const imgs = path.join(env.dir, 'images');
        fs.mkdirSync(imgs, { recursive: true });
        // 中身は PNG の頭 + 0（sparse — ディスクを使わない）。a = 20MB（1 枚の上限ちょうど）・b = 13MB（a と合わせて 33MB > 32MB）・c = 1 × 1
        const sparse = (name: string, size: number) => { const f = path.join(imgs, name); fs.writeFileSync(f, RED_PNG.subarray(0, 16)); fs.truncateSync(f, size); return f; };
        sparse('a.png', 20 * 1024 * 1024);
        const b = sparse('b.png', 13 * 1024 * 1024);
        fs.writeFileSync(path.join(imgs, 'c.png'), RED_PNG);
        // b は読めない（0000）— 開いたら read-failed になる。too-large なら開いていない
        fs.chmodSync(b, 0o000);
        try {
            await env.state.receive!({ type: 'requestCanvasExportImages', requestId: 'b1', srcs: ['images/a.png', 'images/b.png', 'images/c.png'] });
        } finally {
            fs.chmodSync(b, 0o644);
        }
        const r = reply(env, 'canvasExportImages');
        expect(r.images.map((x: any) => [x.src, x.error || 'ok'])).toEqual([['images/a.png', 'ok'], ['images/b.png', 'too-large'], ['images/c.png', 'ok']]);
        expect(r.images[0].dataUrl.length).toBe('data:image/png;base64,'.length + Math.ceil(20 * 1024 * 1024 / 3) * 4);
        expect(r.images[2].dataUrl).toBe(pngUrl);
        expect(env.canvasHost.CANVAS_EXPORT_MAX_IMAGE_TOTAL).toBe(32 * 1024 * 1024);
    });

    test('CSI-AC-2: 埋め込む画像を読む時間には上限がある — 応答しない読みはそこで諦め、残りは読まずに read-failed（拡張ホストを止めない — 読むのは非同期に 1 枚ずつ）', async () => {
        const env = await open('csi-slow-');
        const imgs = path.join(env.dir, 'images');
        fs.mkdirSync(imgs, { recursive: true });
        for (const n of ['red.png', 'slow.png', 'after.png']) { fs.writeFileSync(path.join(imgs, n), RED_PNG); }
        const fsp = fs.promises as any;
        const realOpen = fsp.open;
        const opened: string[] = [];
        fsp.open = function (p: string, ...rest: unknown[]) {
            opened.push(path.basename(String(p)));
            if (String(p).endsWith('slow.png')) { return new Promise(() => { /* 応答しないドライブ */ }); }
            return realOpen.call(fsp, p, ...rest);
        };
        let out: any[] = [];
        const t0 = Date.now();
        try {
            out = await within(env.canvasHost.readCanvasExportImages(env.canvasPath, [env.dir, imgs], ['images/red.png', 'images/slow.png', 'images/after.png'], { deadlineMs: 300 }), 3000) as any[];
        } finally {
            fsp.open = realOpen;
        }
        expect(Date.now() - t0).toBeLessThan(3000);
        expect((out || []).map((x: any) => [x.src, x.error || 'ok'])).toEqual([['images/red.png', 'ok'], ['images/slow.png', 'read-failed'], ['images/after.png', 'read-failed']]);
        expect(opened, '諦めた後は開かない').toEqual(['red.png', 'slow.png']);
        expect(env.canvasHost.CANVAS_EXPORT_READ_DEADLINE_MS, 'webview が待つ 15 秒より前に返す').toBeLessThan(15000);
    });
});
