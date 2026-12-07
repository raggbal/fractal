/**
 * spec 20261207-0013-outliner-image-drop — host 側（OID-AC-3）
 *
 * OID-AC-3: ノードの上下（imageDrop 'file' — D2）に落とした画像は files/ に元の名前で、上（中央 = 'attach' — D1）に落とした画像は
 *           images/ に保存され、同じ名前は空いた名前になる（元からあるファイルは 1 バイトも変えない —
 *           L-20261124-same-name-copy-overwrites-dest）。imageDrop の無い drop（mindmap・root の末尾）は今までどおり。
 *
 * 1) 正典（src/shared/drop-import.ts）: createDropImportHandler + processDropFilesImport（Finder = 中身）/
 *    processDropVscodeUrisImport（エクスプローラー・場所の取れた Finder）。dropFilesResult に imageDrop を載せて返す
 * 2) 配線: 本物の bridge（notes-host-bridge.js / outliner-host-bridge.js を vm で）が imageDrop を送り、本物の provider
 *    （OutlinerProvider.resolveCustomTextEditor / NotesEditorProvider.openNotesFolder → handleNotesMessage → platform）が
 *    正典へ渡す（provider は vscode の stub の上で起動する — html-asset-editor-paths.spec.ts と同じ組み方）
 */
import { test, expect } from '@playwright/test';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as url from 'url';

const ROOT = path.resolve(__dirname, '..', '..');
const SRC_PREFIX = path.join(ROOT, 'src') + path.sep;

type Msg = Record<string, any>;

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');
const JPG = Buffer.from('ffd8ffe000104a46494600010100000100010000ffd9', 'hex');
const BMP = Buffer.from('424d1e000000000000001a0000000c000000010001000100180000ff00', 'hex');

/** FileReader.readAsDataURL と同じ形（mime の分からない画像は application/octet-stream になる） */
const dataUrlOf = (b: Buffer, mime: string) => `data:${mime};base64,` + b.toString('base64');

/** 一時フォルダ（test ごとに消す。realpath = macOS の /var → /private/var で比較がずれないように） */
const tmpDirs: string[] = [];
function tmp(prefix: string): string {
    const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
    tmpDirs.push(d);
    return d;
}
test.afterEach(() => {
    for (const d of tmpDirs.splice(0)) { fs.rmSync(d, { recursive: true, force: true }); }
});
function put(p: string, content: string | Buffer): void {
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, content);
}
function list(dir: string): string[] {
    return fs.existsSync(dir) ? fs.readdirSync(dir).sort() : [];
}
/** note（.out の隣に images/・files/・pages/）と drop の handler の deps */
function makeNote() {
    const root = tmp('oidh-note-');
    const ctx = { fileDir: path.join(root, 'files'), pageDir: path.join(root, 'pages'), imageDir: path.join(root, 'images'), outDir: root };
    const posted: Msg[] = [];
    const failed: string[][] = [];
    const deps = { resolveDirs: () => ctx, postMessage: (m: Msg) => posted.push(m), onFailed: (names: string[]) => failed.push(names) };
    return { root, ctx, posted, failed, deps, files: () => list(ctx.fileDir), images: () => list(ctx.imageDir) };
}
/** エクスプローラーから落とす元のファイル（場所の分かるファイル） → URI */
function makeSources(files: Record<string, Buffer>): Record<string, string> {
    const dir = tmp('oidh-src-');
    const out: Record<string, string> = {};
    for (const [name, buf] of Object.entries(files)) {
        put(path.join(dir, name), buf);
        out[name] = url.pathToFileURL(path.join(dir, name)).href;
    }
    return out;
}

// eslint-disable-next-line @typescript-eslint/no-var-requires
const dropImport = () => require('../../src/shared/drop-import');

// ────────────────────────────────────────────
// 1) 正典（drop-import）
// ────────────────────────────────────────────

test.describe('OID-AC-3 正典: 上下の画像は files/・上の画像は images/・同じ名前は空いた名前', () => {
    test('OID-AC-3 Finder (contents) on the top / bottom edge: images go to files/ under their own names; a same-named file there keeps its bytes', async () => {
        const di = dropImport();
        const note = makeNote();
        put(path.join(note.ctx.fileDir, 'photo.png'), 'EXISTING');
        const handler = di.createDropImportHandler(di.processDropFilesImport, note.deps);
        await handler([
            { kind: 'image', name: 'photo.png', dataUrl: dataUrlOf(PNG, 'image/png') },
            { kind: 'image', name: 'photo.png', dataUrl: dataUrlOf(JPG, 'image/png') },   // 同じ drop に同じ名前がもう 1 つ
            { kind: 'image', name: 'scan.bmp', dataUrl: dataUrlOf(BMP, 'application/octet-stream') },   // ブラウザが mime を知らない画像も
            { kind: 'file', name: 'memo.pdf', bytes: new Uint8Array(Buffer.from('PDF')) },
        ], 'n1', 'after', 'file');

        expect(note.posted.length).toBe(1);
        const msg = note.posted[0];
        expect([msg.type, msg.targetNodeId, msg.position, msg.imageDrop]).toEqual(['dropFilesResult', 'n1', 'after', 'file']);
        expect(msg.results).toEqual([
            { kind: 'file', ok: true, title: 'photo.png', filePath: 'files/photo-1.png' },
            { kind: 'file', ok: true, title: 'photo.png', filePath: 'files/photo-2.png' },
            { kind: 'file', ok: true, title: 'scan.bmp', filePath: 'files/scan.bmp' },
            { kind: 'file', ok: true, title: 'memo.pdf', filePath: 'files/memo.pdf' },
        ]);
        expect(note.files()).toEqual(['memo.pdf', 'photo-1.png', 'photo-2.png', 'photo.png', 'scan.bmp']);
        expect(fs.readFileSync(path.join(note.ctx.fileDir, 'photo.png'), 'utf8'), '元からある同じ名前のファイルは変えない').toBe('EXISTING');
        expect(fs.readFileSync(path.join(note.ctx.fileDir, 'photo-1.png')).equals(PNG)).toBe(true);
        expect(fs.readFileSync(path.join(note.ctx.fileDir, 'photo-2.png')).equals(JPG)).toBe(true);
        expect(fs.readFileSync(path.join(note.ctx.fileDir, 'scan.bmp')).equals(BMP)).toBe(true);
        expect(note.images(), 'images/ には入らない').toEqual([]);
        expect(note.failed).toEqual([]);
    });

    test('OID-AC-3 Finder (contents) on the middle: images go to images/ (kind image, imageDrop echoed); other kinds keep going to files/', async () => {
        const di = dropImport();
        const note = makeNote();
        const handler = di.createDropImportHandler(di.processDropFilesImport, note.deps);
        await handler([
            { kind: 'image', name: 'photo.png', dataUrl: dataUrlOf(PNG, 'image/png') },
            { kind: 'image', name: 'photo.png', dataUrl: dataUrlOf(JPG, 'image/jpeg') },
            { kind: 'file', name: 'memo.pdf', bytes: new Uint8Array(Buffer.from('PDF')) },
        ], 'n1', 'child', 'attach');

        const msg = note.posted[0];
        expect([msg.position, msg.imageDrop]).toEqual(['child', 'attach']);
        expect(msg.results.map((r: Msg) => r.kind)).toEqual(['image', 'image', 'file']);
        const [a, b] = msg.results;
        expect(a.imagePath).toMatch(/^images\/image_[^/]+\.png$/);
        expect(b.imagePath).toMatch(/^images\/image_[^/]+\.jpg$/);
        expect(a.imagePath, '同じ名前の 2 枚は別の名前').not.toBe(b.imagePath);
        expect(fs.readFileSync(path.join(note.root, a.imagePath)).equals(PNG)).toBe(true);
        expect(fs.readFileSync(path.join(note.root, b.imagePath)).equals(JPG)).toBe(true);
        expect(note.images().length).toBe(2);
        expect(note.files()).toEqual(['memo.pdf']);
        expect(msg.results[2]).toEqual({ kind: 'file', ok: true, title: 'memo.pdf', filePath: 'files/memo.pdf' });
    });

    test('OID-AC-3 images/ never overwrites a file already there (the generated name is taken → another free name)', async () => {
        const di = dropImport();
        const note = makeNote();
        const realNow = Date.now;
        const realRandom = Math.random;
        const T = 1765000000000;
        const randoms = [0.123456789, 0.987654321];
        const taken = `image_${T}_${randoms[0].toString(36).slice(2, 6)}.png`;
        put(path.join(note.ctx.imageDir, taken), 'EXISTING');
        let calls = 0;
        Date.now = () => T;
        Math.random = () => randoms[Math.min(calls++, randoms.length - 1)];
        try {
            await di.createDropImportHandler(di.processDropFilesImport, note.deps)(
                [{ kind: 'image', name: 'photo.png', dataUrl: dataUrlOf(PNG, 'image/png') }], 'n1', 'child', 'attach');
        } finally {
            Date.now = realNow;
            Math.random = realRandom;
        }
        const r = note.posted[0].results[0];
        expect(r.kind).toBe('image');
        expect(r.imagePath).toBe(`images/image_${T}_${randoms[1].toString(36).slice(2, 6)}.png`);
        expect(fs.readFileSync(path.join(note.ctx.imageDir, taken), 'utf8'), '元からあるファイルは変えない').toBe('EXISTING');
        expect(fs.readFileSync(path.join(note.root, r.imagePath)).equals(PNG)).toBe(true);
    });

    test('OID-AC-3 Explorer (paths): the edges copy images to files/ with free names, the middle to images/; no imageDrop (mindmap / root end) is today\'s shape', async () => {
        const di = dropImport();
        const src = makeSources({ 'photo.png': PNG, 'notes.txt': Buffer.from('TXT') });
        const uris = [src['photo.png'], src['notes.txt']];

        // 上下: 画像も 📎 と同じく files/（元の名前。あれば -N）
        const edge = makeNote();
        put(path.join(edge.ctx.fileDir, 'photo.png'), 'EXISTING');
        await di.createDropImportHandler(di.processDropVscodeUrisImport, edge.deps)(uris, 'n1', 'before', 'file');
        expect(edge.posted[0].imageDrop).toBe('file');
        expect(edge.posted[0].results).toEqual([
            { kind: 'file', ok: true, title: 'photo.png', filePath: 'files/photo-1.png' },
            { kind: 'file', ok: true, title: 'notes.txt', filePath: 'files/notes.txt' },
        ]);
        expect(fs.readFileSync(path.join(edge.ctx.fileDir, 'photo.png'), 'utf8')).toBe('EXISTING');
        expect(fs.readFileSync(path.join(edge.ctx.fileDir, 'photo-1.png')).equals(PNG)).toBe(true);
        expect(edge.images()).toEqual([]);

        // 上（中央）: images/（kind image）。ほかは今までどおり files/
        const mid = makeNote();
        await di.createDropImportHandler(di.processDropVscodeUrisImport, mid.deps)(uris, 'n1', 'child', 'attach');
        expect(mid.posted[0].imageDrop).toBe('attach');
        expect(mid.posted[0].results[0]).toMatchObject({ kind: 'image', ok: true });
        expect(mid.posted[0].results[0].imagePath).toMatch(/^images\/image_[^/]+\.png$/);
        expect(mid.posted[0].results[1]).toEqual({ kind: 'file', ok: true, title: 'notes.txt', filePath: 'files/notes.txt' });
        expect(mid.files()).toEqual(['notes.txt']);

        // imageDrop 無し・知らない値: 今までどおり（images/・dropFilesResult に imageDrop を載せない）
        for (const v of [undefined, 'sideways']) {
            const plain = makeNote();
            await di.createDropImportHandler(di.processDropVscodeUrisImport, plain.deps)(uris, 'n1', 'after', v);
            expect('imageDrop' in plain.posted[0], `imageDrop=${v}`).toBe(false);
            expect(plain.posted[0].results.map((r: Msg) => r.kind)).toEqual(['image', 'file']);
            expect(plain.images().length).toBe(1);
            expect(plain.files()).toEqual(['notes.txt']);
        }
    });

    test('OID-AC-3 a broken symlink with the same name is a taken name too: the edge image gets a free name inside files/ and nothing is written through the link (Finder / Explorer); images/ likewise', async () => {
        const di = dropImport();
        const outsideOf = (root: string) => {
            const p = path.join(path.dirname(root), path.basename(root) + '-outside.txt');
            tmpDirs.push(p);
            return p;
        };
        // Finder（中身）
        const a = makeNote();
        const outA = outsideOf(a.root);
        fs.mkdirSync(a.ctx.fileDir, { recursive: true });
        fs.symlinkSync(outA, path.join(a.ctx.fileDir, 'photo.png'));
        await di.createDropImportHandler(di.processDropFilesImport, a.deps)(
            [{ kind: 'image', name: 'photo.png', dataUrl: dataUrlOf(PNG, 'image/png') }], 'n1', 'after', 'file');
        expect(a.posted[0].results).toEqual([{ kind: 'file', ok: true, title: 'photo.png', filePath: 'files/photo-1.png' }]);
        expect(fs.existsSync(outA), 'symlink の先（note の外）に書かない').toBe(false);
        expect(fs.lstatSync(path.join(a.ctx.fileDir, 'photo.png')).isSymbolicLink()).toBe(true);
        expect(fs.readFileSync(path.join(a.ctx.fileDir, 'photo-1.png')).equals(PNG)).toBe(true);
        // エクスプローラー（パス）
        const b = makeNote();
        const outB = outsideOf(b.root);
        fs.mkdirSync(b.ctx.fileDir, { recursive: true });
        fs.symlinkSync(outB, path.join(b.ctx.fileDir, 'photo.png'));
        const src = makeSources({ 'photo.png': PNG });
        await di.createDropImportHandler(di.processDropVscodeUrisImport, b.deps)([src['photo.png']], 'n1', 'before', 'file');
        expect(b.posted[0].results).toEqual([{ kind: 'file', ok: true, title: 'photo.png', filePath: 'files/photo-1.png' }]);
        expect(fs.existsSync(outB)).toBe(false);
        // ノードの上（images/）: 作った名前に壊れた symlink があっても書かずに別の名前
        const c = makeNote();
        const outC = outsideOf(c.root);
        const realNow = Date.now;
        const realRandom = Math.random;
        const T = 1765000000000;
        const randoms = [0.123456789, 0.987654321];
        fs.mkdirSync(c.ctx.imageDir, { recursive: true });
        const taken = `image_${T}_${randoms[0].toString(36).slice(2, 6)}.png`;
        fs.symlinkSync(outC, path.join(c.ctx.imageDir, taken));
        let calls = 0;
        Date.now = () => T;
        Math.random = () => randoms[Math.min(calls++, randoms.length - 1)];
        try {
            await di.createDropImportHandler(di.processDropFilesImport, c.deps)(
                [{ kind: 'image', name: 'photo.png', dataUrl: dataUrlOf(PNG, 'image/png') }], 'n1', 'child', 'attach');
        } finally {
            Date.now = realNow;
            Math.random = realRandom;
        }
        expect(c.posted[0].results[0].imagePath).toBe(`images/image_${T}_${randoms[1].toString(36).slice(2, 6)}.png`);
        expect(fs.existsSync(outC)).toBe(false);
    });

    test('OID-AC-3 Clean Unused Files does not offer an image dropped on the top / bottom edge (📎 = node.filePath under files/), nor in the other note after the .out moves there', async () => {
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        const { NotesFileManager } = require('../../src/shared/notes-file-manager');
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        const { scanSingleNoteCore } = require('../../src/shared/cleanup-core');
        const root = tmp('oidh-clean-');
        const fm = new NotesFileManager(root);
        fm.loadStructure();
        const outPath: string = fm.createFile('計画', null, null);
        const di = dropImport();
        const posted: Msg[] = [];
        const ctx = { fileDir: path.join(root, 'files'), pageDir: root, imageDir: path.join(root, 'images'), outDir: root };
        await di.createDropImportHandler(di.processDropFilesImport, { resolveDirs: () => ctx, postMessage: (m: Msg) => posted.push(m) })([
            { kind: 'image', name: 'photo.png', dataUrl: dataUrlOf(PNG, 'image/png') },
            { kind: 'file', name: 'memo.pdf', bytes: new Uint8Array(Buffer.from('PDF')) },
        ], 'n1', 'after', 'file');
        const fps: string[] = posted[0].results.map((r: Msg) => r.filePath);
        expect(fps).toEqual(['files/photo.png', 'files/memo.pdf']);
        // webview が作る兄弟の 📎 ノード（正典の node と同じ欄 — text = ファイル名・filePath）
        const out = JSON.parse(fs.readFileSync(outPath, 'utf8'));
        const base = out.nodes[out.rootIds[0]];
        fps.forEach((fp, i) => {
            const id = `att${i}`;
            out.nodes[id] = { ...base, id, text: path.basename(fp), filePath: fp };
            out.rootIds.push(id);
        });
        fs.writeFileSync(outPath, JSON.stringify(out, null, 2));
        expect((await scanSingleNoteCore(root)).map((c: Msg) => `${c.type} ${c.relPath}`)).toEqual([]);

        // 別の note へ移す（MCP の fractal_tree move-to-note も同じ正典。移動先で新しく孤児になったものはゴミ箱へ移される）
        const dst = tmp('oidh-clean-dst-');
        new NotesFileManager(dst).loadStructure();
        // spec 20261207-1323 D6: 元の後始末は OS のゴミ箱へ（このプロセスではその場で消す実装を差し込む）
        const prevTrash = NotesFileManager.trashImpl;
        NotesFileManager.trashImpl = async (abs: string, o: { recursive: boolean }) => { fs.rmSync(abs, { recursive: o.recursive, force: true }); };
        let newId: string | null;
        try { newId = await fm.moveFileItemToOtherNote(path.basename(outPath, '.out'), dst); } finally { NotesFileManager.trashImpl = prevTrash; }
        expect(newId).toBeTruthy();
        const moved = JSON.parse(fs.readFileSync(path.join(dst, `${newId}.out`), 'utf8'));
        const movedPaths = Object.values(moved.nodes).map((n: any) => n.filePath).filter(Boolean) as string[];
        expect(movedPaths.sort()).toEqual(['files/memo.pdf', 'files/photo.png']);
        for (const p of movedPaths) { expect(fs.existsSync(path.join(dst, p)), p).toBe(true); }
        expect((await scanSingleNoteCore(dst)).map((c: Msg) => `${c.type} ${c.relPath}`)).toEqual([]);
    });
});

// ────────────────────────────────────────────
// 2) 配線: bridge（vm）と provider（vscode の stub）
// ────────────────────────────────────────────

test('OID-AC-3 bridges: notes-host-bridge.js and outliner-host-bridge.js send imageDrop with both drop messages', () => {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const vm = require('vm');
    for (const file of ['notes-host-bridge.js', 'outliner-host-bridge.js']) {
        const src = fs.readFileSync(path.join(ROOT, 'src', 'shared', file), 'utf8');
        const sent: Msg[] = [];
        const win: any = { addEventListener: () => { /* noop */ }, __createSidePanelBridgeMethods: () => ({}), Outliner: { flushSync: () => { /* noop */ } } };
        vm.runInNewContext(src, { window: win, acquireVsCodeApi: () => ({ postMessage: (m: Msg) => { sent.push(m); } }), console });
        win.outlinerHostBridge.dropFilesImport([{ kind: 'image', name: 'a.png', dataUrl: 'data:image/png;base64,AA==' }], 'n1', 'child', 'attach');
        win.outlinerHostBridge.dropVscodeUrisImport(['file:///tmp/a.png'], 'n1', 'after', 'file');
        expect(sent.map((m) => [m.type, m.targetNodeId, m.position, m.imageDrop]), file).toEqual([
            ['dropFilesImport', 'n1', 'child', 'attach'],
            ['dropVscodeUrisImport', 'n1', 'after', 'file'],
        ]);
    }
});

interface FakePanel { panel: any; posted: Msg[]; send(m: Msg): Promise<void>; dispose(): void }

function makeFakePanel(): FakePanel {
    const posted: Msg[] = [];
    const disposers: Array<() => void> = [];
    let onMessage: ((m: Msg) => unknown) | null = null;
    const D = { dispose: () => undefined };
    const webview = {
        html: '', options: {} as Record<string, unknown>, cspSource: 'vscode-resource:',
        asWebviewUri: (u: { fsPath: string }) => ({ fsPath: u.fsPath, toString: () => 'vscode-resource://' + u.fsPath }),
        postMessage: (m: Msg) => { posted.push(m); return Promise.resolve(true); },
        onDidReceiveMessage: (cb: (m: Msg) => unknown) => { onMessage = cb; return D; },
    };
    const panel = {
        webview, active: true, visible: true, viewColumn: 1, title: '',
        onDidDispose: (cb: () => void) => { disposers.push(cb); return D; },
        onDidChangeViewState: () => D,
        reveal: () => undefined,
        dispose: () => { while (disposers.length > 0) { try { disposers.shift()!(); } catch { /* 後片付けは続ける */ } } },
    };
    return {
        panel, posted,
        send: async (m: Msg) => {
            if (!onMessage) { throw new Error('webview の message handler が登録されていない'); }
            await onMessage(m);
        },
        dispose: () => panel.dispose(),
    };
}

function purgeSrc(): void {
    for (const k of Object.keys(require.cache)) { if (k.startsWith(SRC_PREFIX)) { delete require.cache[k]; } }
}

/** provider を vscode の stub で起動する（html-asset-editor-paths.spec.ts の makeHost と同じ組み方を、この test に要る分だけ） */
function makeHost() {
    const D = { dispose: () => undefined };
    const uri = (p: string) => ({ fsPath: p, path: p, scheme: 'file', toString: () => url.pathToFileURL(p).href });
    const watcher = () => ({ onDidChange: () => D, onDidCreate: () => D, onDidDelete: () => D, dispose: () => undefined });
    const h: any = { warnings: [] as string[], nextPanel: null as FakePanel | null, cleanups: [] as Array<() => void> };
    h.vscode = {
        Uri: {
            file: uri,
            joinPath: (b: { fsPath: string }, ...parts: string[]) => uri(path.join(b.fsPath, ...parts)),
            parse: (s: string) => uri(/^file:/i.test(s) ? url.fileURLToPath(s) : s),
        },
        workspace: {
            getConfiguration: () => ({ get: (_k: string, d?: unknown) => d, update: async () => undefined, has: () => false, inspect: () => undefined }),
            onDidChangeTextDocument: () => D, onDidChangeConfiguration: () => D, onDidSaveTextDocument: () => D,
            onDidOpenTextDocument: () => D, onDidCloseTextDocument: () => D,
            createFileSystemWatcher: watcher,
            getWorkspaceFolder: () => undefined, workspaceFolders: undefined,
            openTextDocument: async (u: { fsPath: string }) => ({
                uri: u, fileName: u.fsPath, isClosed: false, isDirty: false, lineCount: 1,
                getText: () => fs.readFileSync(u.fsPath, 'utf8'), save: async () => true,
            }),
            applyEdit: async () => true,
            fs: {
                readFile: async (u: { fsPath: string }) => fs.readFileSync(u.fsPath),
                writeFile: async (u: { fsPath: string }, b: Uint8Array) => { fs.writeFileSync(u.fsPath, b); },
                delete: async (u: { fsPath: string }, o?: { recursive?: boolean }) => { fs.rmSync(u.fsPath, { recursive: !!o?.recursive, force: true }); },
                stat: async (u: { fsPath: string }) => {
                    const st = fs.statSync(u.fsPath);
                    return { size: st.size, type: st.isDirectory() ? 2 : 1, mtime: st.mtimeMs, ctime: st.ctimeMs };
                },
            },
        },
        window: {
            showWarningMessage: (m: unknown) => { h.warnings.push(String(m)); return Promise.resolve(undefined); },
            showErrorMessage: () => Promise.resolve(undefined),
            showInformationMessage: () => Promise.resolve(undefined),
            showOpenDialog: async () => undefined,
            showQuickPick: async () => undefined,
            showInputBox: async () => undefined,
            createWebviewPanel: () => {
                if (!h.nextPanel) { throw new Error('nextPanel が無い'); }
                return h.nextPanel.panel;
            },
            withProgress: async (_o: unknown, task: (p: unknown, t: unknown) => unknown) =>
                task({ report: () => undefined }, { isCancellationRequested: false, onCancellationRequested: () => D }),
            createOutputChannel: () => ({ appendLine: () => undefined, show: () => undefined, dispose: () => undefined }),
            registerCustomEditorProvider: () => D,
            activeTextEditor: undefined,
            tabGroups: { all: [] },
        },
        commands: { executeCommand: async () => undefined, registerCommand: () => D },
        env: {
            appName: 'Visual Studio Code', language: 'en', remoteName: undefined,
            clipboard: { writeText: async () => undefined, readText: async () => '' }, openExternal: async () => true,
        },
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
        ThemeIcon: class { /* stub */ }, ThemeColor: class { /* stub */ }, TreeItem: class { /* stub */ },
        TreeItemCollapsibleState: { None: 0, Collapsed: 1, Expanded: 2 },
        extensions: { getExtension: () => undefined },
    };
    h.context = {
        extensionUri: uri(ROOT), extensionPath: ROOT,
        globalStorageUri: uri(tmp('oidh-storage-')),
        globalState: { get: (_k: string, d?: unknown) => d, update: async () => undefined, keys: () => [] },
        workspaceState: { get: (_k: string, d?: unknown) => d, update: async () => undefined },
        subscriptions: [],
    };
    // webview の HTML を組む module（拡張機能の media / out を読む）だけ stub
    const stubs: Record<string, unknown> = {
        './outlinerWebviewContent': {
            getOutlinerWebviewContent: () => '<html></html>', getBrokenOutlinerHtml: () => '<html></html>',
            classifyOutlinerContent: () => ({ kind: 'ok' }),
        },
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
        Module._load = origLoad;
        purgeSrc();
    };
    return h;
}

function makeDoc(h: any, p: string) {
    return {
        uri: h.vscode.Uri.file(p), fileName: p, isClosed: false, isDirty: false, eol: 1, version: 1,
        getText: () => { try { return fs.readFileSync(p, 'utf8'); } catch { return ''; } },
        lineCount: 1,
        positionAt: () => ({ line: 0, character: 0 }),
        save: async () => true,
    };
}

const findResult = (posted: Msg[]) => posted.filter((m) => m.type === 'dropFilesResult');

/** 上下（'file'）・上（'attach'）の 2 回を、Finder の中身の message とエクスプローラーの message で送って結果を見る */
async function assertProviderRoutes(send: (m: Msg) => Promise<void>, posted: Msg[], note: string): Promise<void> {
    const src = makeSources({ 'pic.png': PNG });
    put(path.join(note, 'files', 'shot.png'), 'EXISTING');
    await send({ type: 'dropFilesImport', items: [{ kind: 'image', name: 'shot.png', dataUrl: dataUrlOf(PNG, 'image/png') }], targetNodeId: 'n1', position: 'before', imageDrop: 'file' });
    await send({ type: 'dropVscodeUrisImport', uris: [src['pic.png']], targetNodeId: 'n1', position: 'after', imageDrop: 'file' });
    await send({ type: 'dropFilesImport', items: [{ kind: 'image', name: 'shot.png', dataUrl: dataUrlOf(JPG, 'image/jpeg') }], targetNodeId: 'n1', position: 'child', imageDrop: 'attach' });
    await send({ type: 'dropVscodeUrisImport', uris: [src['pic.png']], targetNodeId: 'n1', position: 'child', imageDrop: 'attach' });

    const res = findResult(posted);
    expect(res.map((m) => [m.position, m.imageDrop, m.results[0].kind])).toEqual([
        ['before', 'file', 'file'], ['after', 'file', 'file'], ['child', 'attach', 'image'], ['child', 'attach', 'image'],
    ]);
    expect(res[0].results[0]).toEqual({ kind: 'file', ok: true, title: 'shot.png', filePath: 'files/shot-1.png' });
    expect(res[1].results[0]).toEqual({ kind: 'file', ok: true, title: 'pic.png', filePath: 'files/pic.png' });
    expect(list(path.join(note, 'files'))).toEqual(['pic.png', 'shot-1.png', 'shot.png']);
    expect(fs.readFileSync(path.join(note, 'files', 'shot.png'), 'utf8')).toBe('EXISTING');
    const imgs = [res[2].results[0].imagePath, res[3].results[0].imagePath];
    expect(imgs.every((p: string) => /^images\/image_[^/]+\.(png|jpg)$/.test(p))).toBe(true);
    expect(fs.readFileSync(path.join(note, imgs[0])).equals(JPG)).toBe(true);
    expect(fs.readFileSync(path.join(note, imgs[1])).equals(PNG)).toBe(true);
    expect(list(path.join(note, 'images')).length).toBe(2);
}

test('OID-AC-3 standalone outliner provider: drop messages with imageDrop reach the canon (files/ for the edges, images/ for the middle)', async () => {
    const h = makeHost();
    try {
        const note = tmp('oidh-op-');
        const out = path.join(note, 'a.out');
        put(out, JSON.stringify({ version: 1, rootIds: [], nodes: {} }));
        const { OutlinerProvider } = h.load('../../src/outlinerProvider');
        const fp = makeFakePanel();
        await new OutlinerProvider(h.context).resolveCustomTextEditor(makeDoc(h, out), fp.panel, {});
        h.cleanups.push(() => fp.dispose());
        await assertProviderRoutes(fp.send, fp.posted, note);
        expect(h.warnings).toEqual([]);
    } finally { h.dispose(); }
});

test('OID-AC-3 Notes provider: handleNotesMessage hands imageDrop to the platform (files/ for the edges, images/ for the middle)', async () => {
    const h = makeHost();
    try {
        const note = tmp('oidh-nep-');
        const { NotesEditorProvider } = h.load('../../src/notesEditorProvider');
        // openNotesFolder は移行の判定を dynamic import で読む → 先に CJS の cache に載せておく（新しい note は移行しない）
        h.load('../../src/shared/flat-migrate');
        const fp = makeFakePanel();
        h.nextPanel = fp;
        await new NotesEditorProvider(h.context).openNotesFolder(note);
        h.cleanups.push(() => fp.dispose());
        // webview の message はそのまま provider へ（provider → handleNotesMessage → platform.dropFilesImport / dropVscodeUrisImport）。
        // 新しい note の .out は note の直下（images/・files/ もその隣）
        expect(fs.readdirSync(note).some((f) => f.endsWith('.out')), '開いている .out が無い（drop は何もしない）').toBe(true);
        await assertProviderRoutes(fp.send, fp.posted, note);
        expect(h.warnings).toEqual([]);
    } finally { h.dispose(); }
});
