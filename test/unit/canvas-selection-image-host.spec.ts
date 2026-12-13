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
 *
 * spec 20261213-2155-canvas-export-whole（ツールバーの「書き出し」— キャンバス全体）の host の口（ファイルの下の CEW の describe）:
 *   CEW-AC-2: 全体の「画像として保存…」は選んだ所の画像と同じ口（exportCanvasImage save）— 本物の webview（standalone-canvas.html）が作った全体の
 *             PNG / SVG を、本物の host が保存の画面（既定は「題.png」）で選んだ形で書く。3000 個の item の全体も
 *   CEW-AC-3: 「PDF として保存…」（mode 'pdf'）— 保存の画面（PDF・既定は「題.pdf」）→ md の PDF と同じエンジン（printHtmlToPdf — 設定の Chromium
 *             の headless の print-to-pdf・ネットワーク遮断・JS 無効）で絵の大きさの 1 ページの HTML（SVG のまま）を PDF にして選んだ所に書く。
 *             失敗の道（Chrome / Edge が無い・作れない・やめた・同じ名前・形が違う）と Notes の面、本物の Chromium で 1 ページ・ページの大きさ・
 *             ベクターのまま（Chromium が無い環境では飛ばす）。レビューの直し: 時間切れはやり直さずに pdf-timeout・待つ時間は SVG の大きさで
 *             延ばす（D10）・同じキャンバスの 2 つ目は busy（D11）・SVG をバイト列にしない・PDF の影は path（D9 — 本物の Chromium の付箋 3000 枚で
 *             画像 0）・1 ページの上限は webview と host で同じ値（D6）
 */
import { test, expect, Page } from '@playwright/test';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { fileURLToPath } from 'url';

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
        /** spec 20261213-2155-canvas-export-whole: 設定 fractal.*（無いキーは既定）・進み具合の知らせ（withProgress の opts）・やめるトークン */
        config: {} as Record<string, unknown>,
        progress: [] as any[],
        token: { isCancellationRequested: false, onCancellationRequested: (_cb: () => void) => ({ dispose: () => { /* noop */ } }) } as any,
        /** 保存の画面を閉じるのを待たせる（あれば、これが済むまで showSaveDialog は返さない — 作っている間の 2 つ目: D11） */
        saveGate: null as Promise<void> | null,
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
        ProgressLocation: { Notification: 15 },
        workspace: {
            getConfiguration: () => ({ get: (k: string, d: unknown) => (Object.prototype.hasOwnProperty.call(state.config, k) ? state.config[k] : d) }),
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
            showSaveDialog: async (o: any) => {
                state.saveCalls.push(o);
                if (state.saveGate) { await state.saveGate; }
                return state.saveTo ? (typeof state.saveTo === 'string' ? uriOf(state.saveTo) : state.saveTo) : undefined;
            },
            // spec 20261213-2155-canvas-export-whole D4: PDF を作る間の進み具合の知らせ（やめるトークンは state.token）
            withProgress: async (o: any, task: any) => { state.progress.push(o); return task({ report: () => undefined }, state.token); },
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
 * 変える口）・notes-canvas-host（埋め込む画像を読む正典）・canvas-image-export-host も返す。fakeExecFile（spec 20261213-2155-canvas-export-whole
 * D4 — PDF を作る Chromium の代わり）を渡せば child_process.execFile もそれにする（渡さなければ本物）
 */
function loadProvider(vscodeNs: any, fakeSpawn: any, fakeExecFile?: any): any {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const Module = require('module');
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const realCp = require('child_process');
    const orig = Module._load;
    const clear = () => Object.keys(require.cache).filter((k) => k.includes(`${path.sep}src${path.sep}`)).forEach((k) => { delete require.cache[k]; });
    Module._load = function (request: string) {
        if (request === 'vscode') { return vscodeNs; }
        if (request === 'child_process') { return { ...realCp, spawn: fakeSpawn, ...(fakeExecFile ? { execFile: fakeExecFile } : {}) }; }
        // eslint-disable-next-line prefer-rest-params
        return orig.apply(this, arguments as any);
    };
    try {
        clear();
        return {
            ...require('../../src/canvasProvider'),
            clipboard: require('../../src/shared/image-clipboard'),
            canvasHost: require('../../src/shared/notes-canvas-host'),
            exportHost: require('../../src/shared/canvas-image-export-host'),
            i18n: require('../../src/i18n/messages'),
        };
    } finally {
        Module._load = orig;
        clear();
    }
}

async function open(prefix: string, title = '設計図', opts?: { execFile?: any }) {
    const dir = tmp(prefix);
    const canvasPath = path.join(dir, 'board.canvas');
    const text = CM.serializeCanvas(CM.parseCanvas(JSON.stringify({ version: 1, id: 'board', title, items: [], edges: [] })).canvas);
    fs.writeFileSync(canvasPath, text);
    const env = makeEnv(canvasPath, text);
    const mod = loadProvider(env.vscodeNs, env.fakeSpawn, opts && opts.execFile);
    const provider = new mod.CanvasProvider({ extensionUri: { fsPath: '/ext' }, globalState: { get: () => true } } as any, { getNoteFolders: () => [] });
    await provider.resolveCustomTextEditor(env.document as any, env.panel, {} as any);
    return { ...env, dir, canvasPath, clipboard: mod.clipboard, canvasHost: mod.canvasHost, exportHost: mod.exportHost, i18n: mod.i18n };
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

// ─── spec 20261213-2155-canvas-export-whole: キャンバス全体の書き出し — host の口 ───
// 落ちることの確かめ方: 作業の前の src（git stash）では、ツールバーに「書き出し」が無く webview の payload を作れないので全部落ちる。host だけ前の
// src に戻すと mode 'pdf' は copy 扱い（PNG が無いので invalid — 保存の画面も Chromium も出さない）になり CEW-AC-3 が落ちる

/**
 * 本物の webview（standalone-canvas.html の canvas.js — テストの host の stub）でツールバーの「書き出し」の項目を選び、host へ送る payload
 * （exportCanvasImage の { type, requestId, mode, png?, svg?, name } — VS Code 単体の canvas-host-bridge と同じ形）を返す
 */
async function wholeExportPayload(page: Page, data: unknown, item: 'export-save-image' | 'export-save-pdf', stubs: Record<string, string> = {}): Promise<any> {
    await page.goto('/standalone-canvas.html');
    await page.waitForFunction(() => (window as any).__testApi?.ready);
    await page.evaluate(({ d, s }) => {
        const api = (window as any).__testApi;
        api.setExportImageStubs(s);
        api.setExportReply(null);
        api.initCanvas(d);
    }, { d: data as any, s: stubs });
    await page.locator('.canvas-toolbar [data-canvas-action="export"]').click();
    await page.locator(`.canvas-context-menu[data-menu-kind="export"] [data-canvas-menu="${item}"]`).click();
    const msgs = () => page.evaluate(() => (window as any).__testApi.messages.filter((m: any) => m.type === 'exportCanvasImage'));
    await expect.poll(async () => (await msgs()).length, { timeout: 60000 }).toBeGreaterThan(0);
    return (await msgs())[0];
}

/** 影の無いもの（図形・テキスト・フレーム・ラベルつきの線）の図。題「全体図」・範囲 (40, 40)-(640, 400) + 16px = 632 × 392 */
const wholeBoard = () => ({
    version: 1, id: 'board', title: '全体図',
    items: [
        { id: 'r', type: 'shape', shape: 'rect', x: 40, y: 40, w: 200, h: 120, text: '受付', color: 'blue' },
        { id: 't', type: 'text', x: 400, y: 60, w: 240, h: 40, text: 'Hello PDF' },
        { id: 'f', type: 'frame', x: 60, y: 240, w: 580, h: 160, text: 'Zone' },
    ],
    edges: [{ id: 'e', from: 'r', to: 't', label: 'uses' }],
});

const FAKE_PDF = Buffer.from('%PDF-1.4\n% fake\n1 0 obj << /Type /Catalog >> endobj\ntrailer << /Root 1 0 R >>\n%%EOF\n');

/**
 * PDF を作る Chromium の代わり（child_process.execFile）: 引数・待つ時間（opts.timeout）と、受けた input.html の中身を覚え、--print-to-pdf= の所に
 * 小さな PDF を書く。opts.exit = 終わりの code（0 でなければ書かない）・opts.timedOut = 時間切れ（Node が kill した形 — code null・killed・
 * SIGTERM。書かない）・opts.onRun = 走ったとき（やめるトークンを立てる など）
 */
function fakeChromium(opts: { exit?: number; timedOut?: boolean; onRun?: () => void } = {}) {
    const calls: Array<{ file: string; args: string[]; html: string; inputDir: string; timeout: number }> = [];
    const execFile = (file: string, args: string[], o: { timeout?: number }, cb: (err: unknown, stdout: string, stderr: string) => void) => {
        const dest = (args.find((a) => a.startsWith('--print-to-pdf=')) || '').slice('--print-to-pdf='.length);
        const input = fileURLToPath(args[args.length - 1]);
        calls.push({ file, args, html: fs.existsSync(input) ? fs.readFileSync(input, 'utf8') : '', inputDir: path.dirname(input), timeout: Number(o && o.timeout) });
        if (opts.onRun) { opts.onRun(); }
        if (opts.timedOut) {
            setTimeout(() => cb(Object.assign(new Error('Command failed: chrome'), { code: null, killed: true, signal: 'SIGTERM' }), '', ''), 5);
            return { kill: () => undefined };
        }
        const exit = opts.exit || 0;
        if (!exit) { fs.writeFileSync(dest, FAKE_PDF); }
        setTimeout(() => cb(exit ? Object.assign(new Error('print failed'), { code: exit }) : null, '', exit ? 'print failed' : ''), 5);
        return { kill: () => undefined };
    };
    return { calls, execFile };
}

/** 影のある item（付箋・リンクカード）の図。題「影」 */
const shadowBoard = () => ({
    version: 1, id: 'board', title: '影',
    items: [
        { id: 's', type: 'sticky', x: 40, y: 40, w: 160, h: 120, text: 'S', color: 'yellow' },
        { id: 'l', type: 'link', x: 260, y: 40, w: 200, h: 104, link: 'https://example.com/a' },
    ],
    edges: [],
});

/** 設定 fractal.pdfBrowserPath に置く、実在する（中身は使わない）Chromium のパス */
function fakeBrowserPath(): string {
    const p = path.join(tmp('cew-browser-'), 'chrome');
    fs.writeFileSync(p, '');
    return p;
}

/** 本物の Notes の message handler を、canvas の host と同じ vscode・child_process の stub で読む */
function loadNotesHandler(vscodeNs: any, fakeSpawn: any, fakeExecFile?: any): any {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const Module = require('module');
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const realCp = require('child_process');
    const orig = Module._load;
    const clear = () => Object.keys(require.cache).filter((k) => k.includes(`${path.sep}src${path.sep}`)).forEach((k) => { delete require.cache[k]; });
    Module._load = function (request: string) {
        if (request === 'vscode') { return vscodeNs; }
        if (request === 'child_process') { return { ...realCp, spawn: fakeSpawn, ...(fakeExecFile ? { execFile: fakeExecFile } : {}) }; }
        // eslint-disable-next-line prefer-rest-params
        return orig.apply(this, arguments as any);
    };
    try {
        clear();
        return { mh: require('../../src/shared/notes-message-handler'), exportHost: require('../../src/shared/canvas-image-export-host') };
    } finally {
        Module._load = orig;
        clear();
    }
}

/** PDF の中身の数（Chromium の PDF — ページ・MediaBox・画像の XObject・フォント） */
function pdfFacts(bytes: Buffer) {
    const s = bytes.toString('latin1');
    const mb = /\/MediaBox\s*\[\s*0\s+0\s+([\d.]+)\s+([\d.]+)\s*\]/.exec(s);
    return {
        head: s.slice(0, 5),
        pages: (s.match(/\/Type\s*\/Page(?![s\w])/g) || []).length,
        mediaBox: mb ? [Number(mb[1]), Number(mb[2])] : null,
        images: (s.match(/\/Subtype\s*\/Image\b/g) || []).length,
        fonts: (s.match(/\/Type\s*\/Font\b/g) || []).length,
    };
}

test.describe('CEW: キャンバス全体の書き出し — host の口（spec 20261213-2155-canvas-export-whole）', () => {
    test('CEW-AC-2: 全体の「画像として保存…」— 本物の webview が作った全体の PNG（2 倍）・SVG（1 倍）を、VS Code 単体の canvas の host が保存の画面（PNG / SVG・既定は .canvas のフォルダの「題.png」）で選んだ形で書く（選んだ所の画像と同じ口）', async ({ page }) => {
        const payload = await wholeExportPayload(page, wholeBoard(), 'export-save-image');
        expect([payload.type, payload.mode, payload.name]).toEqual(['exportCanvasImage', 'save', '全体図']);
        const env = await open('cew-save-', '全体図');
        const out = tmp('cew-save-out-');
        env.state.saveTo = path.join(out, 'whole.svg');
        await env.state.receive!({ ...payload, requestId: 'w1' });
        expect(reply(env, 'canvasImageExported')).toEqual({ type: 'canvasImageExported', requestId: 'w1', mode: 'save', ok: true, fileName: 'whole.svg' });
        expect(env.state.saveCalls[0].filters).toEqual({ PNG: ['png'], SVG: ['svg'] });
        expect(env.state.saveCalls[0].defaultUri.fsPath, '既定の名前はキャンバスの題').toBe(path.join(env.dir, '全体図.png'));
        const svg = fs.readFileSync(path.join(out, 'whole.svg'), 'utf8');
        expect(svg).toBe(payload.svg);
        expect(svg).toMatch(/^<svg[^>]* width="632" height="392" viewBox="24 24 632 392"/);
        for (const id of ['r', 't', 'f']) { expect(svg).toContain(`data-item-id="${id}"`); }
        expect(svg).toContain('data-edge-id="e"');
        env.state.saveTo = path.join(out, 'whole.png');
        await env.state.receive!({ ...payload, requestId: 'w2' });
        expect(reply(env, 'canvasImageExported')).toMatchObject({ requestId: 'w2', ok: true, fileName: 'whole.png' });
        const png = fs.readFileSync(path.join(out, 'whole.png'));
        expect(png.subarray(0, 8).toString('latin1')).toBe('\x89PNG\r\n\x1a\n');
        expect([png.readUInt32BE(16), png.readUInt32BE(20)], 'PNG は 2 倍（IHDR の幅・高さ）').toEqual([632 * 2, 392 * 2]);
    });

    test('CEW-AC-2: 3000 個の item の全体も、本物の host が保存の画面で選んだ所に書ける（SVG・PNG — 受ける大きさの上限の内）', async ({ page }) => {
        test.setTimeout(120000);
        const items = Array.from({ length: 3000 }, (_, i) => ({ id: 'n' + i, type: 'sticky', x: (i % 60) * 150, y: Math.floor(i / 60) * 150, w: 120, h: 90, text: '項目 ' + i }));
        const payload = await wholeExportPayload(page, { version: 1, id: 'big', title: '大きい図', items, edges: [] }, 'export-save-image');
        const env = await open('cew-big-', '大きい図');
        const out = tmp('cew-big-out-');
        env.state.saveTo = path.join(out, 'big.svg');
        await env.state.receive!({ ...payload, requestId: 'b1' });
        expect(reply(env, 'canvasImageExported')).toEqual({ type: 'canvasImageExported', requestId: 'b1', mode: 'save', ok: true, fileName: 'big.svg' });
        const svg = fs.readFileSync(path.join(out, 'big.svg'), 'utf8');
        expect((svg.match(/<g data-item-id="/g) || []).length).toBe(3000);
        env.state.saveTo = path.join(out, 'big.png');
        await env.state.receive!({ ...payload, requestId: 'b2' });
        const png = fs.readFileSync(path.join(out, 'big.png'));
        expect(Math.max(png.readUInt32BE(16), png.readUInt32BE(20)), '長い辺は 8192px に縮めてある').toBe(8192);
        expect(Buffer.byteLength(payload.svg, 'utf8')).toBeLessThan(env.exportHost.CANVAS_EXPORT_MAX_BYTES);
    });

    test('CEW-AC-3: 「PDF として保存…」— 保存の画面（PDF・既定は .canvas のフォルダの「題.pdf」）→ md の PDF と同じエンジン（設定の Chromium の headless の print-to-pdf・ネットワーク遮断・JS 無効・進み具合の知らせ）で、絵の大きさの 1 ページの HTML（SVG のまま — 画像にしない・外を読まない）を PDF にして、選んだ所に書く。一時のフォルダは消す', async ({ page }) => {
        const payload = await wholeExportPayload(page, wholeBoard(), 'export-save-pdf');
        expect([payload.mode, payload.name, payload.png]).toEqual(['pdf', '全体図', undefined]);
        const chrome = fakeChromium();
        const env = await open('cew-pdf-', '全体図', { execFile: chrome.execFile });
        const browser = fakeBrowserPath();
        env.state.config.pdfBrowserPath = browser;
        env.i18n.initLocale('ja', 'ja');   // host の知らせの言葉（拡張機能を起こしたときと同じ — 進み具合の知らせは md の PDF と同じ文言）
        // 保存の画面でやめた: 書かない・Chromium を起こさない
        await env.state.receive!({ ...payload, requestId: 'p0' });
        expect(reply(env, 'canvasImageExported')).toEqual({ type: 'canvasImageExported', requestId: 'p0', mode: 'pdf', ok: false, error: 'cancelled' });
        expect(env.state.saveCalls[0].filters).toEqual({ PDF: ['pdf'] });
        expect(env.state.saveCalls[0].defaultUri.fsPath, '既定の名前はキャンバスの題').toBe(path.join(env.dir, '全体図.pdf'));
        expect(chrome.calls).toHaveLength(0);
        // 選んだ: PDF を作って書く
        const out = tmp('cew-pdf-out-');
        env.state.saveTo = path.join(out, 'whole.pdf');
        await env.state.receive!({ ...payload, requestId: 'p1' });
        expect(reply(env, 'canvasImageExported')).toEqual({ type: 'canvasImageExported', requestId: 'p1', mode: 'pdf', ok: true, fileName: 'whole.pdf' });
        expect(fs.readFileSync(path.join(out, 'whole.pdf')).equals(FAKE_PDF)).toBe(true);
        // md の PDF と同じエンジン: 設定の Chromium・同じ引数（buildPrintArgs — ネットワーク遮断・JS 無効）・やめられる進み具合の知らせ
        expect(chrome.calls).toHaveLength(1);
        const run = chrome.calls[0];
        expect(run.file).toBe(browser);
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        const core = require('../../src/shared/pdf-export-core');
        const dest = run.args.find((a) => a.startsWith('--print-to-pdf='))!.slice('--print-to-pdf='.length);
        expect(run.args).toEqual(core.buildPrintArgs(dest, run.args[run.args.length - 1]));
        expect(run.args).toEqual(expect.arrayContaining(['--host-resolver-rules=MAP * ~NOTFOUND', '--disable-javascript']));
        expect(path.dirname(dest), 'Chromium は一時のフォルダに書く（保存の画面の URI には host が書く）').toBe(run.inputDir);
        expect(env.state.progress).toEqual([expect.objectContaining({ cancellable: true, title: 'PDF にエクスポート中...' })]);
        // 1 ページ = 絵の大きさ（SVG の根の width / height — CSS px）・余白なし・地は白。SVG はそのまま（img にしない）・外を読まない（CSP）
        expect(run.html).toContain('@page { size: 632px 392px; margin: 0; }');
        expect(run.html).toContain(payload.svg);
        expect(run.html).not.toMatch(/<img\b/i);
        expect(run.html).toContain(`<meta http-equiv="Content-Security-Policy" content="${core.SVG_PDF_CSP}">`);
        expect(core.SVG_PDF_CSP).toMatch(/^default-src 'none'; img-src data:;/);
        expect(run.html).toContain('<title>全体図</title>');
        expect(run.html, 'md の印刷の CSS（A4・改ページ）は当てない').not.toContain('break-before');
        expect(fs.existsSync(run.inputDir), '一時のフォルダ（input.html・PDF）は消す').toBe(false);
        // 次の保存の画面の既定は前に保存したフォルダ
        env.state.saveTo = null;
        await env.state.receive!({ ...payload, requestId: 'p2' });
        expect(env.state.saveCalls[2].defaultUri.fsPath).toBe(path.join(out, '全体図.pdf'));
    });

    test('CEW-AC-3: PDF の失敗の道 — Chrome / Edge が無い（browser）・作れない（pdf-failed — legacy headless で 1 回やり直してから）・作る途中でやめた（cancelled — やり直さない）・拡張子を足した名前のファイルがもうある（PDF を作らずに exists）・SVG でない / 大きさが無い / 200 インチを超える（invalid — 保存の画面を出さない）', async ({ page }) => {
        const payload = await wholeExportPayload(page, wholeBoard(), 'export-save-pdf');
        const out = tmp('cew-pdf-err-');
        // Chrome / Edge / Chromium が無い（設定も OS の候補も無い — 別の OS の候補だけを見る）
        {
            const chrome = fakeChromium();
            const env = await open('cew-nobrowser-', '全体図', { execFile: chrome.execFile });
            env.state.config.pdfBrowserPath = path.join(out, 'no-such-chrome');
            env.state.saveTo = path.join(out, 'none.pdf');
            await onPlatform(process.platform === 'win32' ? 'darwin' : 'win32', () => env.state.receive!({ ...payload, requestId: 'x1' }) as Promise<void>);
            expect(reply(env, 'canvasImageExported')).toEqual({ type: 'canvasImageExported', requestId: 'x1', mode: 'pdf', ok: false, error: 'browser' });
            expect(chrome.calls).toHaveLength(0);
            expect(fs.existsSync(path.join(out, 'none.pdf'))).toBe(false);
        }
        // Chromium が失敗した: legacy headless で 1 回だけやり直し、それでも無ければ pdf-failed（書かない）
        {
            const chrome = fakeChromium({ exit: 1 });
            const env = await open('cew-pdffail-', '全体図', { execFile: chrome.execFile });
            env.state.config.pdfBrowserPath = fakeBrowserPath();
            env.state.saveTo = path.join(out, 'fail.pdf');
            await env.state.receive!({ ...payload, requestId: 'x2' });
            expect(reply(env, 'canvasImageExported')).toEqual({ type: 'canvasImageExported', requestId: 'x2', mode: 'pdf', ok: false, error: 'pdf-failed' });
            expect(chrome.calls.map((c) => c.args[0])).toEqual(['--headless=new', '--headless']);
            expect(fs.existsSync(path.join(out, 'fail.pdf'))).toBe(false);
            expect(chrome.calls.every((c) => !fs.existsSync(c.inputDir)), '一時のフォルダは消す').toBe(true);
        }
        // 作る途中で進み具合の知らせの「やめる」: やり直さずに cancelled（知らせない）
        {
            let env: any = null;
            const chrome = fakeChromium({ exit: 1, onRun: () => { env.state.token.isCancellationRequested = true; } });
            env = await open('cew-pdfcancel-', '全体図', { execFile: chrome.execFile });
            env.state.config.pdfBrowserPath = fakeBrowserPath();
            env.state.saveTo = path.join(out, 'cancel.pdf');
            await env.state.receive!({ ...payload, requestId: 'x3' });
            expect(reply(env, 'canvasImageExported')).toEqual({ type: 'canvasImageExported', requestId: 'x3', mode: 'pdf', ok: false, error: 'cancelled' });
            expect(chrome.calls).toHaveLength(1);
        }
        // 拡張子なし / ほかの拡張子: .pdf を足した新しい名前に書く。足した名前のファイルがもうあれば PDF を作らずに exists（上書きしない）
        {
            const chrome = fakeChromium();
            const env = await open('cew-pdfname-', '全体図', { execFile: chrome.execFile });
            env.state.config.pdfBrowserPath = fakeBrowserPath();
            env.state.saveTo = path.join(out, 'plain');
            await env.state.receive!({ ...payload, requestId: 'x4' });
            expect(reply(env, 'canvasImageExported')).toMatchObject({ requestId: 'x4', ok: true, fileName: 'plain.pdf' });
            expect(fs.readFileSync(path.join(out, 'plain.pdf')).equals(FAKE_PDF)).toBe(true);
            fs.writeFileSync(path.join(out, 'notes.md'), '# mine');
            env.state.saveTo = path.join(out, 'notes.md');
            await env.state.receive!({ ...payload, requestId: 'x5' });
            expect(reply(env, 'canvasImageExported')).toMatchObject({ requestId: 'x5', ok: true, fileName: 'notes.md.pdf' });
            expect(fs.readFileSync(path.join(out, 'notes.md'), 'utf8')).toBe('# mine');
            fs.writeFileSync(path.join(out, 'keep.pdf'), 'mine');
            env.state.saveTo = path.join(out, 'keep');
            const before = chrome.calls.length;
            await env.state.receive!({ ...payload, requestId: 'x6' });
            expect(reply(env, 'canvasImageExported')).toEqual({ type: 'canvasImageExported', requestId: 'x6', mode: 'pdf', ok: false, error: 'exists', fileName: 'keep.pdf' });
            expect(fs.readFileSync(path.join(out, 'keep.pdf'), 'utf8')).toBe('mine');
            expect(chrome.calls.length, 'PDF を作らない').toBe(before);
        }
        // 形が違う: 保存の画面を出さずに invalid
        {
            const chrome = fakeChromium();
            const env = await open('cew-pdfinvalid-', '全体図', { execFile: chrome.execFile });
            env.state.config.pdfBrowserPath = fakeBrowserPath();
            const bad = [
                '<html><svg width="10" height="10"/></html>',
                '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"/>',
                '<svg xmlns="http://www.w3.org/2000/svg" width="30000" height="10" viewBox="0 0 30000 10"/>',
            ];
            for (const [i, svg] of bad.entries()) {
                await env.state.receive!({ type: 'exportCanvasImage', requestId: 'v' + i, mode: 'pdf', svg, name: 'x' });
                expect(reply(env, 'canvasImageExported')).toEqual({ type: 'canvasImageExported', requestId: 'v' + i, mode: 'pdf', ok: false, error: 'invalid' });
            }
            await env.state.receive!({ type: 'exportCanvasImage', requestId: 'v9', mode: 'pdf', name: 'x' });
            expect(reply(env, 'canvasImageExported')).toMatchObject({ requestId: 'v9', ok: false, error: 'invalid' });
            expect(env.state.saveCalls).toHaveLength(0);
            expect(chrome.calls).toHaveLength(0);
        }
    });

    test('CEW-AC-3: Notes の面（本物の Notes の message handler の notesExportCanvasImage）も同じ口 — 既定は Downloads（無ければ home）の「題.pdf」（note のフォルダには書かない）', async ({ page }) => {
        const payload = await wholeExportPayload(page, wholeBoard(), 'export-save-pdf');
        const dir = tmp('cew-notes-');
        const env = makeEnv(path.join(dir, 'x.canvas'), '');
        const chrome = fakeChromium();
        const H = loadNotesHandler(env.vscodeNs, env.fakeSpawn, chrome.execFile);
        env.state.config.pdfBrowserPath = fakeBrowserPath();
        const out = tmp('cew-notes-out-');
        env.state.saveTo = path.join(out, 'note.pdf');
        const posted: any[] = [];
        await H.mh.handleNotesMessage({ type: 'notesExportCanvasImage', filePath: '/note/board.canvas', requestId: 'n1', mode: 'pdf', svg: payload.svg, name: payload.name },
            {} as any, { postMessage: (m: unknown) => { posted.push(m); } } as any, {} as any);
        expect(posted).toEqual([{ type: 'canvasImageExported', filePath: '/note/board.canvas', requestId: 'n1', mode: 'pdf', ok: true, fileName: 'note.pdf' }]);
        expect(env.state.saveCalls[0].defaultUri.fsPath).toBe(path.join(H.exportHost.defaultNotesExportDir(), '全体図.pdf'));
        expect(fs.readFileSync(path.join(out, 'note.pdf')).equals(FAKE_PDF)).toBe(true);
        expect(chrome.calls).toHaveLength(1);
    });

    test('CEW-AC-3: 本物の Chromium で — 1 ページ・ページの大きさ = 絵の大きさ（632 × 392 px = 474 × 294 pt）・中はベクターのまま（画像の XObject が無い・文字はフォントの文字）', async ({ page }) => {
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        const { findChromiumExecutable } = require('../../src/shared/pdf-export-core');
        test.skip(!findChromiumExecutable(), 'Chrome / Edge / Chromium の無い環境（md の PDF と同じく、PDF を作るには要る）');
        test.setTimeout(180000);
        const payload = await wholeExportPayload(page, wholeBoard(), 'export-save-pdf');
        const env = await open('cew-real-', '全体図');   // 本物の execFile・OS の候補の Chromium
        const out = tmp('cew-real-out-');
        env.state.saveTo = path.join(out, 'whole.pdf');
        await env.state.receive!({ ...payload, requestId: 'r1' });
        expect(reply(env, 'canvasImageExported')).toEqual({ type: 'canvasImageExported', requestId: 'r1', mode: 'pdf', ok: true, fileName: 'whole.pdf' });
        const facts = pdfFacts(fs.readFileSync(path.join(out, 'whole.pdf')));
        expect(facts.head).toBe('%PDF-');
        expect(facts.pages, '1 ページ').toBe(1);
        expect(facts.mediaBox).not.toBeNull();
        expect(Math.abs(facts.mediaBox![0] - 632 * 0.75), `幅 ${facts.mediaBox![0]}pt`).toBeLessThan(1);
        expect(Math.abs(facts.mediaBox![1] - 392 * 0.75), `高さ ${facts.mediaBox![1]}pt`).toBeLessThan(1);
        expect(facts.images, '絵を画像にしていない（SVG のまま — path と文字）').toBe(0);
        expect(facts.fonts, '文字はフォントの文字（拡大しても粗くならない）').toBeGreaterThan(0);
    });

    // ── レビューの直し（spec 20261213-2155-canvas-export-whole D6 / D9 / D10 / D11）──
    // 落ちることの確かめ方は各 test の上に書いた（直しの前の src に戻して回すと落ちる）

    // 直しの前（時間切れでも legacy headless でやり直し・待つ時間はいつも 120 秒・pdf-timeout が無い）は error が pdf-failed・呼び出しが 2 回で落ちる
    test('CEW-AC-3: 印刷が時間切れ — やり直さずに pdf-timeout（legacy headless でもう一度待たせない）。待つ時間は SVG の大きさで延ばす（md の PDF の 120 秒 + 1,000,000 文字ごとに 10 秒・上限 10 分）', async ({ page }) => {
        const payload = await wholeExportPayload(page, wholeBoard(), 'export-save-pdf');
        const chrome = fakeChromium({ timedOut: true });
        const env = await open('cew-timeout-', '全体図', { execFile: chrome.execFile });
        env.state.config.pdfBrowserPath = fakeBrowserPath();
        const out = tmp('cew-timeout-out-');
        env.state.saveTo = path.join(out, 'slow.pdf');
        await env.state.receive!({ ...payload, requestId: 't1' });
        expect(reply(env, 'canvasImageExported')).toEqual({ type: 'canvasImageExported', requestId: 't1', mode: 'pdf', ok: false, error: 'pdf-timeout' });
        expect(chrome.calls.map((c) => c.args[0]), 'やり直さない').toEqual(['--headless=new']);
        expect(chrome.calls[0].timeout, '待つ時間は SVG の大きさから').toBe(env.exportHost.canvasPdfTimeoutMs(payload.svg.length));
        expect(fs.existsSync(path.join(out, 'slow.pdf')), '書かない').toBe(false);
        expect(fs.existsSync(chrome.calls[0].inputDir), '一時のフォルダは消す').toBe(false);
        // 大きい SVG（250 万字）は 140 秒待つ（エンジンに渡す — md の PDF の 120 秒のままにしない）
        const big = payload.svg.replace(/<\/svg>$/, '<!--' + 'x'.repeat(2_500_000) + '--></svg>');
        await env.state.receive!({ ...payload, svg: big, requestId: 't2' });
        expect(reply(env, 'canvasImageExported')).toMatchObject({ requestId: 't2', ok: false, error: 'pdf-timeout' });
        expect(chrome.calls.map((c) => c.timeout)).toEqual([env.exportHost.canvasPdfTimeoutMs(payload.svg.length), 140000]);
        // 大きい SVG ほど長く待つ（0 文字 = md の PDF と同じ 120 秒）
        const T = env.exportHost.canvasPdfTimeoutMs;
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        expect(T(0)).toBe(require('../../src/shared/pdf-export-host').PDF_PRINT_TIMEOUT_MS);
        expect([T(0), T(999_999), T(1_000_000), T(14_000_000), T(26_800_000), T(1e9)]).toEqual([120000, 120000, 130000, 260000, 380000, 600000]);
    });

    // 直しの前（host に作っている間の印が無い）は、2 つ目にも保存の画面を出す（saveCalls が 2・返事が来ない）ので落ちる
    test('CEW-AC-3: 同じキャンバスの PDF を作っている間（保存の画面・印刷の途中）の 2 つ目は、保存の画面も Chromium も出さずに busy。ほかのキャンバスは止めない。終わればまた作れる', async ({ page }) => {
        const payload = await wholeExportPayload(page, wholeBoard(), 'export-save-pdf');
        const chrome = fakeChromium();
        const env = await open('cew-busy-', '全体図', { execFile: chrome.execFile });
        env.state.config.pdfBrowserPath = fakeBrowserPath();
        const out = tmp('cew-busy-out-');
        env.state.saveTo = path.join(out, 'first.pdf');
        let release: () => void = () => undefined;
        env.state.saveGate = new Promise<void>((r) => { release = r; });
        const first = env.state.receive!({ ...payload, requestId: 'b1' });   // 保存の画面を出したまま
        await expect.poll(() => env.state.saveCalls.length).toBe(1);
        await within(env.state.receive!({ ...payload, requestId: 'b2' }), 2000);
        expect(reply(env, 'canvasImageExported')).toEqual({ type: 'canvasImageExported', requestId: 'b2', mode: 'pdf', ok: false, error: 'busy' });
        expect(env.state.saveCalls, '2 つ目の保存の画面を出さない').toHaveLength(1);
        // ほかのキャンバス（key が違う — Notes の canvas のパス）は断らない: 保存の画面を出す
        const other = env.exportHost.handleCanvasImageExport({ mode: 'pdf', svg: payload.svg, name: 'other' }, { defaultDir: out, key: '/note/other.canvas' });
        await expect.poll(() => env.state.saveCalls.length).toBe(2);
        release();
        await first;
        expect(env.state.posted.filter((m: any) => m.type === 'canvasImageExported' && m.requestId === 'b1')).toEqual([
            { type: 'canvasImageExported', requestId: 'b1', mode: 'pdf', ok: true, fileName: 'first.pdf' },
        ]);
        expect(await other).toEqual({ mode: 'pdf', ok: true, fileName: 'first.pdf' });
        expect(chrome.calls).toHaveLength(2);
        // 終わった後はまた作れる（印は消える — 失敗・やめたときも: finally）
        env.state.saveGate = null;
        env.state.saveTo = null;
        await env.state.receive!({ ...payload, requestId: 'b3' });
        expect(reply(env, 'canvasImageExported')).toMatchObject({ requestId: 'b3', ok: false, error: 'cancelled' });
        env.state.saveTo = path.join(out, 'again.pdf');
        await env.state.receive!({ ...payload, requestId: 'b4' });
        expect(reply(env, 'canvasImageExported')).toMatchObject({ requestId: 'b4', ok: true, fileName: 'again.pdf' });
    });

    // 直しの前（encodeSvgText で SVG 全体のバイト列を作って捨てていた）は seen が 1 で落ちる
    test('CEW-AC-3: PDF の SVG はバイト列にしない（形と長さだけ見る — 文字のまま HTML に入れる。3000 個の図で十数 MB の写しを作らない）', async ({ page }) => {
        const payload = await wholeExportPayload(page, wholeBoard(), 'export-save-pdf');
        const chrome = fakeChromium();
        const env = await open('cew-nobuf-', '全体図', { execFile: chrome.execFile });
        env.state.config.pdfBrowserPath = fakeBrowserPath();
        env.state.saveTo = path.join(tmp('cew-nobuf-out-'), 'w.pdf');
        const orig = Buffer.from;
        const seen: number[] = [];
        (Buffer as any).from = function (v: unknown, ...rest: unknown[]) {
            if (v === payload.svg) { seen.push(1); }
            return (orig as any).call(Buffer, v, ...rest);
        };
        try {
            await env.state.receive!({ ...payload, requestId: 'nb' });
        } finally {
            (Buffer as any).from = orig;
        }
        expect(reply(env, 'canvasImageExported')).toMatchObject({ requestId: 'nb', ok: true });
        expect(seen, 'SVG の文字を Buffer にしない').toEqual([]);
        // 形と大きさの検査は残る（画像の保存の SVG と同じ決まり — svgTextProblem）
        expect([env.exportHost.svgTextProblem('<html/>'), env.exportHost.svgTextProblem(123), env.exportHost.svgTextProblem(payload.svg)]).toEqual(['invalid', 'invalid', null]);
    });

    // 直しの前（PDF の SVG も exportSvg の filter の影）は '<filter' を含むので落ちる
    test('CEW-AC-3: PDF の影は filter（ぼかし — Chromium の印刷が影を画像にする）でなく半透明の path を重ねて描く（画像として保存の SVG は今までどおり filter）。見た目はほぼ同じ（影の色の差は 6 / 255 まで）', async ({ page }) => {
        const pdf = await wholeExportPayload(page, shadowBoard(), 'export-save-pdf');
        await page.locator('.canvas-toolbar [data-canvas-action="export"]').click();
        await page.locator('.canvas-context-menu[data-menu-kind="export"] [data-canvas-menu="export-save-image"]').click();
        const msgs = () => page.evaluate(() => (window as any).__testApi.messages.filter((m: any) => m.type === 'exportCanvasImage'));
        await expect.poll(async () => (await msgs()).length).toBe(2);
        const save = (await msgs())[1];
        expect(save.mode).toBe('save');
        expect(pdf.svg.includes('<filter'), 'PDF の SVG に filter が無い').toBe(false);
        expect(save.svg.includes('<feGaussianBlur'), '画像として保存の SVG は filter の影').toBe(true);
        // 影の path: 付箋は影 2 つ × 4 枚・リンクカードは影 1 つ × 4 枚（item の g の中・item の箱の前）
        const counts = await page.evaluate((text) => {
            const d = new DOMParser().parseFromString(text, 'image/svg+xml');
            const n = (id: string) => d.querySelectorAll(`g[data-item-id="${id}"] path[fill-opacity]`).length;
            return [n('s'), n('l'), d.querySelectorAll('[filter]').length];
        }, pdf.svg);
        expect(counts).toEqual([8, 4, 0]);
        // 見た目: 2 倍に描いて、付箋の下・右とリンクカードの下の影の色（赤の値）を比べる
        const look = await page.evaluate(async ({ a, b }) => {
            const R = (window as any).CanvasRender;
            const sample = async (svg: string) => {
                const m = /^<svg[^>]* width="(\d+)" height="(\d+)" viewBox="([-\d.]+) ([-\d.]+)/.exec(svg)!;
                const w = Number(m[1]) * 2, h = Number(m[2]) * 2, ox = Number(m[3]), oy = Number(m[4]);
                const img = new Image();
                img.src = await R.rasterizeSvg(svg, w, h);
                await img.decode();
                const c = document.createElement('canvas');
                c.width = w; c.height = h;
                const g = c.getContext('2d')!;
                g.drawImage(img, 0, 0);
                const red = (x: number, y: number) => g.getImageData((x - ox) * 2, (y - oy) * 2, 1, 1).data[0];
                const out: number[] = [];
                for (let k = 0; k <= 12; k++) { out.push(red(120, 160 + k)); }    // 付箋の下
                for (let k = 0; k <= 10; k++) { out.push(red(200 + k, 100)); }    // 付箋の右
                for (let k = 0; k <= 6; k++) { out.push(red(360, 144 + k)); }     // リンクカードの下
                return out;
            };
            return { filter: await sample(a), paths: await sample(b) };
        }, { a: save.svg, b: pdf.svg });
        expect(look.paths.length).toBe(look.filter.length);
        const diff = Math.max(...look.paths.map((v, i) => Math.abs(v - look.filter[i])));
        expect(diff, `filter ${JSON.stringify(look.filter)} / path ${JSON.stringify(look.paths)}`).toBeLessThanOrEqual(6);
        expect(Math.min(...look.paths), '影は描いている').toBeLessThan(235);
    });

    // 番人（L-20261027-mcp-mirror-drift と同じ形）: canvas.js の EXPORT_PDF_MAX_SIDE か pdf-export-core の SVG_PDF_MAX_SIDE_PX の片方だけを変えると落ちる
    test('CEW-AC-3: 1 ページの長い辺の上限は webview と host で同じ値（webview の EXPORT_PDF_MAX_SIDE = host の SVG_PDF_MAX_SIDE_PX — 片方だけ下げると、webview が縮めて送るページを host が invalid で断る）', () => {
        const src = fs.readFileSync(path.join(__dirname, '../../src/webview/canvas.js'), 'utf8');
        const m = /\bvar EXPORT_PDF_MAX_SIDE = (\d+);/.exec(src);
        expect(m, 'canvas.js の EXPORT_PDF_MAX_SIDE').not.toBeNull();
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        const core = require('../../src/shared/pdf-export-core');
        expect(Number(m![1])).toBe(core.SVG_PDF_MAX_SIDE_PX);
        // host は上限ちょうどのページを受け、1px でも超えるページは断る（host の口は vscode の stub で読む）
        const env = makeEnv(path.join(tmp('cew-max-'), 'x.canvas'), '');
        const { svgPageSize } = loadNotesHandler(env.vscodeNs, env.fakeSpawn).exportHost;
        const max = core.SVG_PDF_MAX_SIDE_PX;
        expect(svgPageSize(`<svg xmlns="http://www.w3.org/2000/svg" width="${max}" height="71" viewBox="0 0 1 1">`)).toEqual({ width: max, height: 71 });
        expect(svgPageSize(`<svg xmlns="http://www.w3.org/2000/svg" width="${max + 1}" height="71" viewBox="0 0 1 1">`)).toBeNull();
    });

    // 直しの前（影を filter で描いていた）は images が 6000 で落ちる
    test('CEW-AC-3: 本物の Chromium で — 影のある付箋 3000 枚（各 300 字）の全体の PDF も、待つ時間（canvasPdfTimeoutMs）の内に 1 ページ・画像なし（影も path — ベクターのまま）でできる（かかった時間を出す）', async ({ page }) => {
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        const { findChromiumExecutable } = require('../../src/shared/pdf-export-core');
        test.skip(!findChromiumExecutable(), 'Chrome / Edge / Chromium の無い環境（md の PDF と同じく、PDF を作るには要る）');
        test.setTimeout(600000);
        const text = 'あいうえおかきくけこ'.repeat(30);
        const items = Array.from({ length: 3000 }, (_, i) => ({ id: 'n' + i, type: 'sticky', x: (i % 60) * 220, y: Math.floor(i / 60) * 180, w: 200, h: 160, text }));
        const payload = await wholeExportPayload(page, { version: 1, id: 'big', title: '付箋 3000', items, edges: [] }, 'export-save-pdf');
        expect(payload.svg.includes('<filter'), 'PDF の SVG に filter（影）が無い').toBe(false);
        const env = await open('cew-real-big-', '付箋 3000');   // 本物の execFile・OS の候補の Chromium
        const out = tmp('cew-real-big-out-');
        env.state.saveTo = path.join(out, 'big.pdf');
        const budget = env.exportHost.canvasPdfTimeoutMs(payload.svg.length);
        const t0 = Date.now();
        await env.state.receive!({ ...payload, requestId: 'rb' });
        const ms = Date.now() - t0;
        expect(reply(env, 'canvasImageExported')).toEqual({ type: 'canvasImageExported', requestId: 'rb', mode: 'pdf', ok: true, fileName: 'big.pdf' });
        const bytes = fs.readFileSync(path.join(out, 'big.pdf'));
        const facts = pdfFacts(bytes);
        expect(facts.pages, '1 ページ').toBe(1);
        expect(facts.images, '影も画像にしない（付箋 1 枚に画像 2 つ — filter の影 — ではない）').toBe(0);
        expect(ms, `待つ時間 ${budget} ms の内`).toBeLessThan(budget);
        console.log(`[CEW-AC-3] 3000 stickies x 300 chars: SVG ${payload.svg.length} chars, PDF ${bytes.length} bytes, print ${ms} ms (budget ${budget} ms)`);
    });
});
