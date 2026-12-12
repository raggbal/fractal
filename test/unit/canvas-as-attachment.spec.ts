/**
 * canvas-as-attachment.spec.ts — キャンバスを md のサブページ・ノードのページと同じに使う（spec 20261208-1235-canvas-as-attachment）の host / data 側。
 *
 * CAA-AC-1: md・outliner から作ったキャンバスは note の直下でツリーに出ない（自動の登録はどこからも持たれていないものだけ — D1）。
 *   掃除はノード・md・In-App から指されたキャンバスと画像を消さず、指されていないものを既定で選ばない候補に（D9）。
 *   複製は新しい id でキャンバスと素材を写しリンクを書き換える（リンクカードの先は写さない・同じ名前は空いた名前 — D3）。ノードの欄（D5）
 * CAA-AC-4（host の半分）: D&D・clipboard の道（ツリー → outliner・md、ノード → ツリー・md・ほかの .out、md → outliner・ツリー・md、
 *   ノートをまたぐ）がページと同じ規則で動き、webview へは 1 回の操作に 1 回の反映（ページの道と同じ単位）。ツリーに無いキャンバスへの
 *   In-App リンク・md の中のキャンバスが開ける（D7）。
 *
 * 正典を直接呼ぶ（UI の message・D&D・MCP が呼ぶのと同じ関数 — L-20261027-mcp-mirror-drift）。mock は vscode だけ。
 * 直す前に落ちることの確かめ（実装を外した src で回すと、どのテストも落ちる）:
 *   git archive <直す前の commit> src | tar -x -C /tmp/caa-head
 *   CAA_SRC=/tmp/caa-head/src npx playwright test test/unit/canvas-as-attachment.spec.ts
 */
import { test, expect } from '@playwright/test';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

/** 読む src（既定 = この repo。CAA_SRC = 直す前の src で落ちることを確かめる） */
const SRC = process.env.CAA_SRC || path.join(__dirname, '../../src');

/** host の本物の関数を読む（mock は vscode だけ。同じ module instance から読む — NotesFileManager.trashImpl を共有する） */
function loadHost(): any {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const Module = require('module'); const o = Module._load;
    Module._load = function (r: string) {
        if (r === 'vscode') {
            return {
                workspace: { getConfiguration: () => ({ get: () => undefined }), fs: { delete: async () => { throw new Error('use trashImpl'); } }, textDocuments: [] },
                Uri: { file: (p: string) => ({ fsPath: p, scheme: 'file' }), joinPath: () => ({}) },
                commands: { executeCommand: () => { /* noop */ } },
                window: { showErrorMessage: () => { /* noop */ }, showInformationMessage: () => { /* noop */ }, showWarningMessage: async () => undefined },
                env: {}, ViewColumn: {}, EventEmitter: class { /* noop */ },
            };
        }
        // eslint-disable-next-line prefer-rest-params
        return o.apply(this, arguments as any);
    };
    try {
        return {
            NotesFileManager: require(path.join(SRC, 'shared/notes-file-manager')).NotesFileManager,
            ops: require(path.join(SRC, 'shared/notes-ops-core')),
            cleanup: require(path.join(SRC, 'shared/cleanup-core')),
            mh: require(path.join(SRC, 'shared/notes-message-handler')),
            pah: require(path.join(SRC, 'shared/paste-asset-handler')),
            refs: require(path.join(SRC, 'shared/note-references')),
            store: require(path.join(SRC, 'shared/outliner-clipboard-store')).OutlinerClipboardStore,
            canvasHost: require(path.join(SRC, 'shared/notes-canvas-host')),
        };
    } finally { Module._load = o; }
}
const H = loadHost();
const NotesFileManager = H.NotesFileManager;
// eslint-disable-next-line @typescript-eslint/no-var-requires
const CM = require(path.join(SRC, 'shared/canvas-model.js'));
// eslint-disable-next-line @typescript-eslint/no-var-requires
const OutlinerModel = require(path.join(SRC, 'webview/outliner-model.js'));

const PNG_A = Buffer.from('89504e470d0a1a0a-A', 'utf8');
const PNG_B = Buffer.from('89504e470d0a1a0a-B', 'utf8');
const PNG_OTHER = Buffer.from('89504e470d0a1a0a-OTHER', 'utf8');

const dirs: string[] = [];
function tmp(prefix: string): string {
    const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
    dirs.push(d);
    return d;
}
/** 登録した note のように、親の下に名前のフォルダを作る（In-App リンクの note の名前） */
function mkNote(name: string): string {
    const root = tmp('caa-root-');
    const d = path.join(root, name);
    fs.mkdirSync(d, { recursive: true });
    return d;
}
function put(p: string, content: string | Buffer): void {
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, content);
}
function readJson(p: string): any { return JSON.parse(fs.readFileSync(p, 'utf8')); }
interface Item { id: string; ext?: string; title?: string }
function ledger(dir: string, items: Item[]): void {
    const map: Record<string, unknown> = {};
    for (const it of items) { map[it.id] = { type: 'file', id: it.id, title: it.title ?? it.id, ...(it.ext ? { ext: it.ext } : {}) }; }
    put(path.join(dir, 'outline.note'), JSON.stringify({ version: 1, rootIds: items.map((i) => i.id), items: map }, null, 2));
}
function node(id: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
    return { id, parentId: null, children: [], text: id, tags: [], isPage: false, pageId: null, collapsed: false, checked: null, subtext: '', images: [], filePath: null, ...extra };
}
function writeOut(dir: string, id: string, nodes: Record<string, unknown>[], title = id): string {
    const p = path.join(dir, `${id}.out`);
    const map: Record<string, unknown> = {};
    for (const n of nodes) { map[String((n as { id: string }).id)] = n; }
    put(p, JSON.stringify({ version: 1, title, pageDir: '.', imageDir: './images', fileDir: './files', rootIds: nodes.map((n) => (n as { id: string }).id), nodes: map }, null, 2));
    return p;
}
/** 外で作ったキャンバス（持ち物の印の無い — 別のプロセス・古い版・S3 が書いたもの）。images = 画像の src、files = ファイルのカード、links = リンクカード */
function writeCanvas(dir: string, id: string, opts: { title?: string; images?: string[]; files?: string[]; links?: string[] } = {}): string {
    const c = CM.createCanvas({ id, title: opts.title ?? id });
    let x = 0;
    CM.addItem(c, 'sticky', { x, y: 0, text: `${id} のメモ` });
    for (const src of opts.images || []) { x += 200; CM.addItem(c, 'image', { x, y: 0, src }); }
    for (const src of opts.files || []) { x += 200; CM.addItem(c, 'file', { x, y: 0, src, name: path.basename(src), size: 1 }); }
    for (const link of opts.links || []) { x += 200; CM.addItem(c, 'link', { x, y: 300, link }); }
    const p = path.join(dir, `${id}.canvas`);
    put(p, CM.serializeCanvas(c));
    return p;
}
function imageSrcs(p: string): string[] {
    return readJson(p).items.filter((it: any) => it.type === 'image').map((it: any) => it.src);
}
function canvasFilesIn(dir: string): string[] {
    return fs.readdirSync(dir).filter((n) => n.endsWith('.canvas')).sort();
}
function recorder(): { posted: any[]; sender: { postMessage(m: unknown): void } } {
    const posted: any[] = [];
    return { posted, sender: { postMessage: (m: unknown) => { posted.push(m); } } };
}
function platformFor(folders: string[]): any {
    return {
        openExternalLink: () => { /* noop */ }, savePanelCollapsed: () => { /* noop */ }, getAllNoteFolders: () => folders,
        showErrorMessage: () => { /* noop */ }, openFileInEditor: () => { /* noop */ }, navigateInAppLink: () => { /* noop */ },
    };
}
const batchDeps = { confirmLarge: async () => true, notifyLimitExceeded: () => { /* noop */ }, notifyOutcome: () => { /* noop */ } };

let prevTrash: any = null;
const trashed: string[] = [];
test.beforeEach(() => {
    prevTrash = NotesFileManager.trashImpl;
    trashed.length = 0;
    NotesFileManager.trashImpl = async (abs: string, opts: { recursive: boolean }) => {
        trashed.push(abs);
        fs.rmSync(abs, { recursive: opts.recursive, force: true });
    };
});
test.afterEach(() => { NotesFileManager.trashImpl = prevTrash; });
test.afterAll(() => { for (const d of dirs) { try { fs.rmSync(d, { recursive: true, force: true }); } catch { /* noop */ } } });

// ═══════════════════════════════════════════════════════════════════════════
// CAA-AC-1
// ═══════════════════════════════════════════════════════════════════════════

test.describe('CAA-AC-1 置き場所・ツリーへの自動の登録（D1）・ノードの欄（D5）', () => {
    test('CAA-AC-1: md の Cmd+/「キャンバスを足す」・ノードの「キャンバスにする」は note の直下に作り、ツリーに出さない（md を保存する前にツリーを読み直しても足さない）', async () => {
        const note = mkNote('NoteA');
        ledger(note, [{ id: 'doc', ext: 'md', title: 'Doc' }, { id: 'o1', title: 'Outline' }]);
        put(path.join(note, 'doc.md'), '# Doc\n\n本文\n');
        const outPath = writeOut(note, 'o1', [node('n1', { text: '設計の図' })], 'Outline');
        const fm = new NotesFileManager(note);
        fm.loadStructure();
        const { posted, sender } = recorder();
        const platform = platformFor([note]);

        // md（メインペイン）
        await H.mh.handleNotesMessage({ type: 'notesMdCreateCanvasAuto', filePath: path.join(note, 'doc.md'), title: '新しいキャンバス' }, fm, sender, platform);
        const created = posted.find((m) => m.type === 'canvasCreatedAtPath');
        expect(created).toBeTruthy();
        expect(created.title).toBe('新しいキャンバス');
        expect(path.dirname(created.filePath)).toBe(note);
        expect(created.relativePath).toBe(`${created.canvasId}.canvas`);
        expect(readJson(created.filePath)).toMatchObject({ id: created.canvasId, title: '新しいキャンバス' });
        // サイドパネルの md（同じ形・sidePanelMessage で包む）
        await H.mh.handleNotesMessage({ type: 'createCanvasAutoForSidePanel', sidePanelFilePath: path.join(note, 'doc.md'), title: '横の絵' }, fm, sender, platform);
        const side = posted.find((m) => m.type === 'sidePanelMessage' && m.data && m.data.type === 'canvasCreatedAtPath');
        expect(side.data.relativePath).toMatch(/\.canvas$/);
        // ノード（webview がノードに書いた id で作る — makePage と同じ順）
        fm.openFile(outPath);
        const nodeCanvasId = OutlinerModel.generateCanvasId();
        await H.mh.handleNotesMessage({ type: 'makeCanvas', nodeId: 'n1', canvasId: nodeCanvasId, title: '設計の図' }, fm, sender, platform);
        expect(posted.find((m) => m.type === 'canvasCreated')).toMatchObject({ nodeId: 'n1', canvasId: nodeCanvasId, ok: true });
        expect(fs.existsSync(path.join(note, `${nodeCanvasId}.canvas`))).toBe(true);
        // 外から来た id（パスを含む・もうある）は作らない
        await H.mh.handleNotesMessage({ type: 'makeCanvas', nodeId: 'n1', canvasId: '../evil', title: 'x' }, fm, sender, platform);
        await H.mh.handleNotesMessage({ type: 'makeCanvas', nodeId: 'n1', canvasId: nodeCanvasId, title: 'x' }, fm, sender, platform);
        expect(posted.filter((m) => m.type === 'canvasCreated').map((m) => m.ok)).toEqual([true, false, false]);

        // md・.out を保存する前に（watcher の）ツリーの読み直しが来てもツリーへ足さない（持ち物の印 — D1）
        fm.invalidateStructureCache();
        const items = fm.getStructure().items;
        expect(Object.values(items).filter((it: any) => it.ext === 'canvas')).toEqual([]);
        expect(fm.listFiles().filter((f: any) => f.kind === 'canvas')).toEqual([]);
        // ツリーに無くても開いて保存できる（ツリーへ足さない）
        const c = readJson(created.filePath);
        CM.addItem(c, 'sticky', { x: 10, y: 10, text: '書いた' });
        await H.mh.handleNotesMessage({ type: 'notesSaveCanvas', filePath: created.filePath, content: CM.serializeCanvas(c) }, fm, sender, platform);
        expect(readJson(created.filePath).items.some((it: any) => it.text === '書いた')).toBe(true);
        expect(fm.getStructure().items[created.canvasId]).toBeUndefined();
        expect(fm.ensureCanvasRegistered(created.filePath)).toBe('attachment');
        // 絵を描き直させる知らせ（D10）
        expect(posted.some((m) => m.type === 'canvasFileChanged' && m.filePath === created.filePath)).toBe(true);
    });

    test('CAA-AC-1: 開いたときのツリーへの自動の登録は、md・ノードが持っていない直下のキャンバスだけ（壊れた .out の canvasId も持ち物に数える）', () => {
        const note = mkNote('NoteB');
        ledger(note, [{ id: 'doc', ext: 'md', title: 'Doc' }, { id: 'o1', title: 'Outline' }]);
        // 外で作った（印の無い）キャンバス: md のサブページ / md のふつうのリンク / ノードの canvasId / 壊れた .out の canvasId / In-App リンクだけ / どこからも
        writeCanvas(note, 'bymd');
        writeCanvas(note, 'byplain');
        writeCanvas(note, 'bynode');
        writeCanvas(note, 'bybroken');
        writeCanvas(note, 'byinapp');
        writeCanvas(note, 'free');
        put(path.join(note, 'doc.md'), `# Doc\n\n[[設計]](bymd.canvas)\n\n[ただのリンク](byplain.canvas)\n\n[リンク](fractal://note/NoteB/canvas/byinapp)\n`);
        writeOut(note, 'o1', [node('n1', { canvasId: 'bynode' })]);
        put(path.join(note, 'files', 'old.out'), '{ "nodes": { "x": { "canvasId": "bybroken", ');   // 書きかけの JSON
        const fm = new NotesFileManager(note);
        const structure = fm.loadStructure();
        const tree = Object.values(structure.items).filter((it: any) => it.ext === 'canvas').map((it: any) => it.id).sort();
        // 持っている（md の [[ ]]・ノードの欄・壊れた .out の欄）ものはツリーに出さない。持たない参照（ふつうのリンク・In-App）・
        // どこからも = ツリーへ（古い版が台帳から外したツリーのキャンバスも戻る）
        expect(tree).toEqual(['byinapp', 'byplain', 'free']);
        // 正典の数え方（listOwnedCanvasIds）
        expect(Array.from(H.refs.listOwnedCanvasIds(note) as Set<string>).sort()).toEqual(['bybroken', 'bymd', 'bynode']);
        // want を渡すと、その id が全部見つかった所で読むのをやめる（開いたときの読み直しの近道）— 見つかるかどうかは同じ
        expect(H.refs.listOwnedCanvasIds(note, { want: ['bymd'] }).has('bymd')).toBe(true);
        const partial = H.refs.listOwnedCanvasIds(note, { want: ['free', 'bybroken'] }) as Set<string>;
        expect([partial.has('free'), partial.has('bybroken')]).toEqual([false, true]);
        // 保存の受け口: 持ち物は台帳に戻さず受ける（D1「保存したとき」）
        expect(fm.ensureCanvasRegistered(path.join(note, 'bymd.canvas'))).toBe('attachment');
        expect(fm.getStructure().items.bymd).toBeUndefined();
    });

    test('CAA-AC-1: ノードの欄 canvasId（D5）— ページと排他・@canvas・外すと欄が消える・知らない欄として保存に残る', () => {
        const m = new OutlinerModel({ rootIds: ['a', 'b'], nodes: { a: { id: 'a', children: [], text: '図 @canvas' }, b: { id: 'b', children: [], text: 'p', isPage: true, pageId: 'pp' } } });
        expect(m.checkCanvasTrigger('a')).toBe(true);
        expect(m.nodes.a.text).toBe('図');
        const id = m.makeCanvas('a');
        expect(id).toMatch(/^[A-Za-z0-9_-]{1,64}$/);
        expect(m.getCanvasId('a')).toBe(id);
        // 1 つのノードにはページかキャンバスのどちらか 1 つ
        expect(m.makePage('a')).toBeNull();
        expect(m.makeCanvas('b')).toBeNull();
        expect(m.checkPageTrigger('a')).toBe(false);
        expect(m.findNodeByCanvasId(id).id).toBe('a');
        // 保存の形に残る（古い版は知らない欄として残す — ページとして開かない）
        expect(m.serialize().nodes.a.canvasId).toBe(id);
        expect(m.serialize().nodes.a.isPage).not.toBe(true);
        // 外す = 欄を消す（ファイルは host が残す）
        expect(m.removeCanvas('a')).toBe(id);
        expect('canvasId' in m.serialize().nodes.a).toBe(false);
        // 外から来た形の違う値は読まない
        expect(OutlinerModel.canvasIdOf({ canvasId: '../x' })).toBeNull();
        expect(OutlinerModel.canvasIdOf({ canvasId: 'a/b' })).toBeNull();
    });
});

test.describe('CAA-AC-1 掃除（D9）', () => {
    test('CAA-AC-1: ノード・md・In-App から指されたキャンバスとその画像は消さず、どこからも指されていない直下のキャンバスは候補（知らない版の .out の値も拾う）', async () => {
        const note = mkNote('NoteC');
        ledger(note, [{ id: 'doc', ext: 'md', title: 'Doc' }, { id: 'o1', title: 'Outline' }, { id: 'ufo', title: 'Future' }, { id: 'tree', ext: 'canvas', title: 'Tree' }]);
        for (const n of ['n', 'm', 'i', 'o', 'u', 't']) { put(path.join(note, 'images', `${n}.png`), PNG_A); }
        writeCanvas(note, 'bynode', { images: ['images/n.png'] });
        writeCanvas(note, 'bymd', { images: ['images/m.png'] });
        writeCanvas(note, 'byinapp', { images: ['images/i.png'] });
        writeCanvas(note, 'orphan', { images: ['images/o.png'] });
        writeCanvas(note, 'byunknown', { images: ['images/u.png'] });
        writeCanvas(note, 'tree', { images: ['images/t.png'] });
        put(path.join(note, 'doc.md'), `# Doc\n\n[[設計]](bymd.canvas)\n\n[x](fractal://note/NoteC/canvas/byinapp)\n`);
        writeOut(note, 'o1', [node('n1', { canvasId: 'bynode' })]);
        // 知らない版の .out（欄の名前が違う）— 文字の値が直下のキャンバスの id ならノードのキャンバスとして数える
        put(path.join(note, 'ufo.out'), JSON.stringify({ version: 99, rootIds: [], nodes: {}, boards: [{ ref: 'byunknown' }] }));
        const scan = await H.cleanup.scanNoteCleanup(note);
        expect(scan.skipped).toEqual([]);
        const cand = scan.candidates.map((c: any) => `${c.type}:${c.relPath}`).sort();
        expect(cand).toContain('orphan-canvas:orphan.canvas');
        for (const keep of ['bynode', 'bymd', 'byinapp', 'byunknown', 'tree']) {
            expect(cand.some((c: string) => c.endsWith(`${keep}.canvas`)), keep).toBe(false);
        }
        // 指されたキャンバスの画像・候補のキャンバスがまだ持っている画像は消さない（キャンバスを消した次の掃除で候補になる — 消すより残す）
        expect(cand.filter((c: string) => c.startsWith('orphan-image:'))).toEqual([]);

        // .out を消すとき、ノードのキャンバスもページと同じく残った参照を数えてからゴミ箱へ（ほかが指していなければ）
        const fm = new NotesFileManager(note);
        fm.loadStructure();
        await fm.deleteFile(path.join(note, 'o1.out'));
        expect(trashed).toContain(path.join(note, 'bynode.canvas'));
        expect(fs.existsSync(path.join(note, 'bymd.canvas'))).toBe(true);
    });

    test('CAA-AC-1: Clean Unused Files の一覧で、ツリーに無いキャンバスは md と同じく既定で選ばない（選べば消える）', async () => {
        const note = mkNote('NoteD');
        ledger(note, [{ id: 'doc', ext: 'md', title: 'Doc' }]);
        put(path.join(note, 'doc.md'), '# Doc\n');
        writeCanvas(note, 'orphan');
        put(path.join(note, 'images', 'zz.png'), PNG_A);
        const picks: any[] = [];
        const trashedByCmd: string[] = [];
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        const Module = require('module'); const o = Module._load;
        const stub = {
            window: {
                withProgress: async (_o: unknown, task: (p: unknown, t: unknown) => Promise<unknown>) => task({ report: () => { /* */ } }, { isCancellationRequested: false }),
                showInformationMessage: () => Promise.resolve(undefined),
                showWarningMessage: () => Promise.resolve(undefined),
                showErrorMessage: () => Promise.resolve(undefined),
                createQuickPick: () => {
                    const listeners: Record<string, Array<() => void>> = { accept: [], hide: [] };
                    const qp: any = {
                        items: [], selectedItems: [], buttons: [],
                        onDidAccept: (f: () => void) => { listeners.accept.push(f); }, onDidHide: (f: () => void) => { listeners.hide.push(f); },
                        onDidTriggerButton: () => { /* */ }, onDidChangeSelection: () => { /* */ },
                        show: () => { picks.push(qp); setTimeout(() => { for (const f of listeners.accept) { f(); } }, 0); },
                        hide: () => { setTimeout(() => { for (const f of listeners.hide) { f(); } }, 0); },
                        dispose: () => { /* */ },
                    };
                    return qp;
                },
            },
            workspace: {
                textDocuments: [],
                fs: { delete: async (uri: { fsPath: string }) => { trashedByCmd.push(uri.fsPath); fs.rmSync(uri.fsPath, { force: true }); } },
                getConfiguration: () => ({ get: () => undefined }),
            },
            Uri: { file: (p: string) => ({ fsPath: p, scheme: 'file' }) },
            QuickPickItemKind: { Separator: -1, Default: 0 },
            ProgressLocation: { Notification: 15 },
            ThemeIcon: class { constructor(public id: string) { } },
            env: { language: 'en' },
        };
        Module._load = function (r: string) {
            if (r === 'vscode') { return stub; }
            // eslint-disable-next-line prefer-rest-params
            return o.apply(this, arguments as any);
        };
        let cmd: any;
        try {
            const resolved = require.resolve(path.join(SRC, 'notesCleanupCommand'));
            delete require.cache[resolved];
            cmd = require(resolved);
        } finally { Module._load = o; }
        await cmd.runNotesCleanup({ mainFolderPaths: [note] });
        expect(picks.length).toBe(1);
        const canvasItem = picks[0].items.find((i: any) => i.candidate && i.candidate.type === 'orphan-canvas');
        expect(canvasItem).toBeTruthy();
        expect(canvasItem.picked).toBe(false);
        expect(picks[0].selectedItems.some((i: any) => i.candidate && i.candidate.type === 'orphan-canvas')).toBe(false);
        // 既定の選択（Enter）では画像だけが消え、キャンバスは残る
        expect(trashedByCmd.map((p) => path.basename(p))).toEqual(['zz.png']);
        expect(fs.existsSync(path.join(note, 'orphan.canvas'))).toBe(true);
    });
});

test.describe('CAA-AC-1 複製（D3）', () => {
    test('CAA-AC-1: md の写し（closure — 別の note への貼り付け）は新しい id でキャンバスと画像・ファイルを写してリンクを書き換え、リンクカードの先は写さない。同じ名前は空いた名前', () => {
        const src = mkNote('Src');
        const dst = mkNote('Dst');
        ledger(src, [{ id: 'doc', ext: 'md' }]);
        ledger(dst, [{ id: 'other', ext: 'md' }]);
        put(path.join(src, 'images', 'a.png'), PNG_A);
        put(path.join(src, 'files', 'spec.pdf'), PNG_B);
        put(path.join(src, 'linked.md'), '# Linked\n');
        writeCanvas(src, 'cv', { images: ['images/a.png'], files: ['files/spec.pdf'], links: ['fractal://note/Src/md/linked'] });
        // 写す先に同じ名前の別のファイルがある（上書きしない）
        put(path.join(dst, 'images', 'a.png'), PNG_OTHER);
        put(path.join(dst, 'files', 'spec.pdf'), PNG_OTHER);
        writeCanvas(dst, 'cv', { title: '別の cv' });
        const body = '# Doc\n\n[[設計の図]](cv.canvas)\n\nもう一度 [同じ図](cv.canvas)\n';
        const r = H.pah.copyMdPasteAssets({
            markdown: body,
            sourceMdDir: src, sourceImageDir: path.join(src, 'images'), sourceFileDir: path.join(src, 'files'),
            destMdDir: dst, destImageDir: path.join(dst, 'images'), destFileDir: path.join(dst, 'files'),
        });
        const added = canvasFilesIn(dst).filter((n) => n !== 'cv.canvas');
        expect(added.length).toBe(1);
        const newId = added[0].replace(/\.canvas$/, '');
        expect(newId).not.toBe('cv');
        expect(r.rewrittenMarkdown).toContain(`[[設計の図]](${newId}.canvas)`);
        expect(r.rewrittenMarkdown).toContain(`[同じ図](${newId}.canvas)`);   // ふつうのリンクも写しを指す（md の参照リンクと同じ）
        const copied = readJson(path.join(dst, `${newId}.canvas`));
        expect(copied.id).toBe(newId);
        expect(imageSrcs(path.join(dst, `${newId}.canvas`))).toEqual(['images/a-1.png']);
        expect(fs.readFileSync(path.join(dst, 'images', 'a-1.png'))).toEqual(PNG_A);
        expect(fs.readFileSync(path.join(dst, 'images', 'a.png'))).toEqual(PNG_OTHER);
        expect(copied.items.find((it: any) => it.type === 'file').src).toBe('files/spec-1.pdf');
        // リンクカードの先（md）は運ばない・リンクはそのまま
        expect(copied.items.find((it: any) => it.type === 'link').link).toBe('fractal://note/Src/md/linked');
        expect(fs.existsSync(path.join(dst, 'linked.md'))).toBe(false);
        // 元は触らない・写し先のツリーにも出さない
        expect(imageSrcs(path.join(src, 'cv.canvas'))).toEqual(['images/a.png']);
        const dfm = new NotesFileManager(dst);
        dfm.loadStructure();
        expect(dfm.getStructure().items[newId]).toBeUndefined();
    });

    test('CAA-AC-1: ツリーの Duplicate（md・.out）・page md の写しも、持っているキャンバスを新しい id で写す（同じ note の中でも 1:1）', () => {
        const note = mkNote('NoteE');
        ledger(note, [{ id: 'doc', ext: 'md', title: 'Doc' }, { id: 'o1', title: 'Outline' }]);
        put(path.join(note, 'images', 'a.png'), PNG_A);
        writeCanvas(note, 'mdcv', { images: ['images/a.png'] });
        writeCanvas(note, 'nodecv', { images: ['images/a.png'] });
        writeCanvas(note, 'pagecv');
        put(path.join(note, 'doc.md'), '# Doc\n\n[[図]](mdcv.canvas)\n');
        put(path.join(note, 'pg1.md'), '# Page\n\n[[図]](pagecv.canvas)\n');
        writeOut(note, 'o1', [node('n1', { canvasId: 'nodecv' }), node('n2', { isPage: true, pageId: 'pg1' })]);
        const fm = new NotesFileManager(note);
        fm.loadStructure();
        const before = new Set(canvasFilesIn(note));
        const mdDup = H.ops.duplicateTreeItemEntity(fm, 'doc');
        const mdBody = fs.readFileSync(path.join(note, `${mdDup}.md`), 'utf8');
        const mdCv = /\]\]\(([^)]+)\.canvas\)/.exec(mdBody)![1];
        expect(mdCv).not.toBe('mdcv');
        expect(imageSrcs(path.join(note, `${mdCv}.canvas`))).toEqual(['images/a-1.png']);
        const outDup = H.ops.duplicateTreeItemEntity(fm, 'o1');
        const dupOut = readJson(path.join(note, `${outDup}.out`));
        const dupNodeCv = Object.values(dupOut.nodes).map((n: any) => n.canvasId).find(Boolean) as string;
        expect(dupNodeCv).toBeTruthy();
        expect(dupNodeCv).not.toBe('nodecv');
        // page md の写しのキャンバスも別の写し
        const dupPageId = (Object.values(dupOut.nodes).find((n: any) => n.isPage) as any).pageId;
        const pageBody = fs.readFileSync(path.join(note, `${dupPageId}.md`), 'utf8');
        expect(pageBody).not.toContain('(pagecv.canvas)');
        const after = canvasFilesIn(note).filter((n) => !before.has(n));
        expect(after.length).toBe(3);
        // 写しはどれもツリーに出ない（md・ノードのキャンバス）
        fm.invalidateStructureCache();
        expect(Object.values(fm.getStructure().items).filter((it: any) => it.ext === 'canvas')).toEqual([]);
    });
});

// ═══════════════════════════════════════════════════════════════════════════
// CAA-AC-4（host の半分）
// ═══════════════════════════════════════════════════════════════════════════

test.describe('CAA-AC-4 ツリーのキャンバス → outliner・md（D8）', () => {
    test('CAA-AC-4: ツリー → outliner = 移動（drop 位置のノードのキャンバスになり、ツリーから外す。webview へは updateData 1 回 — md → page node と同じ）', async () => {
        const note = mkNote('NoteF');
        ledger(note, [{ id: 'o1', title: 'Outline' }]);
        const outPath = writeOut(note, 'o1', [node('a'), node('b')]);
        const fm = new NotesFileManager(note);
        fm.loadStructure();
        const cvPath = fm.createCanvasFile('ボード', null, null);
        const cvId = path.basename(cvPath, '.canvas');
        fm.openFile(outPath);
        const { posted, sender } = recorder();
        expect(H.mh.treeCanvasImportIntoOut(fm, sender, cvId, 'o1', 'a', 'after')).toBe(true);
        const data = readJson(outPath);
        expect(data.rootIds.length).toBe(3);
        const nid = data.rootIds[1];
        expect(data.nodes[nid]).toMatchObject({ canvasId: cvId, text: 'ボード', isPage: false });
        expect(fm.getStructure().items[cvId]).toBeUndefined();
        expect(fs.existsSync(cvPath)).toBe(true);
        expect(posted.filter((m) => m.type === 'updateData').length).toBe(1);
        // 外した直後の読み直しでもツリーへ戻らない
        fm.invalidateStructureCache();
        expect(fm.getStructure().items[cvId]).toBeUndefined();
        // ツリーの .out 行（中央帯）へ = root の先頭
        const cv2 = path.basename(fm.createCanvasFile('二つ目', null, null), '.canvas');
        expect(H.mh.treeCanvasImportIntoOut(fm, sender, cv2, 'o1', null, null)).toBe(true);
        expect(readJson(outPath).nodes[readJson(outPath).rootIds[0]].canvasId).toBe(cv2);
    });

    test('CAA-AC-4: ツリー → md = 同じ note は `[[題]](<id>.canvas)` を入れてツリーから外す（移動）・別の note は新しい id で写してツリーは残す（insertSubpageLink 1 回 — サブページと同じ受け口）', () => {
        const note = mkNote('NoteG');
        const other = mkNote('NoteH');
        ledger(note, [{ id: 'doc', ext: 'md' }]);
        ledger(other, [{ id: 'od', ext: 'md' }]);
        put(path.join(note, 'doc.md'), '# Doc\n');
        put(path.join(other, 'od.md'), '# Other\n');
        put(path.join(note, 'images', 'a.png'), PNG_A);
        const fm = new NotesFileManager(note);
        fm.loadStructure();
        const cvPath = fm.createCanvasFile('ボード', null, null);
        const cvId = path.basename(cvPath, '.canvas');
        const c = readJson(cvPath);
        CM.addItem(c, 'image', { x: 0, y: 0, src: 'images/a.png' });
        fm.saveCanvasFile(cvPath, CM.serializeCanvas(c));
        // 別の note の md へ（サイドパネル）= 複製・ツリーは残す
        const r1 = recorder();
        expect(H.mh.treeCanvasItemToMdEditor(fm, r1.sender, cvId, path.join(other, 'od.md'))).toBe(true);
        const ins1 = r1.posted.filter((m) => m.type === 'insertSubpageLink');
        expect(ins1.length).toBe(1);
        expect(ins1[0].canvas).toBe(true);
        const copiedName = ins1[0].markdownPath as string;
        expect(copiedName).not.toBe(`${cvId}.canvas`);
        expect(fs.existsSync(path.join(other, copiedName))).toBe(true);
        expect(imageSrcs(path.join(other, copiedName))).toEqual(['images/a.png']);
        expect(fs.readFileSync(path.join(other, 'images', 'a.png'))).toEqual(PNG_A);
        expect(fm.getStructure().items[cvId]).toBeTruthy();
        // 同じ note の md へ = 移動
        const r2 = recorder();
        expect(H.mh.treeCanvasItemToMdEditor(fm, r2.sender, cvId, path.join(note, 'doc.md'))).toBe(true);
        const ins2 = r2.posted.filter((m) => m.type === 'insertSubpageLink');
        expect(ins2).toEqual([expect.objectContaining({ markdownPath: `${cvId}.canvas`, title: 'ボード', sidePanelFilePath: path.join(note, 'doc.md') })]);
        expect(fm.getStructure().items[cvId]).toBeUndefined();
        // ツリーの md 行（中央帯）へ = 末尾に書き足して外す
        const cv3 = path.basename(fm.createCanvasFile('三つ目', null, null), '.canvas');
        expect(H.mh.treeCanvasLinkIntoMd(fm, r2.sender, cv3, 'doc')).toBe(true);
        expect(fs.readFileSync(path.join(note, 'doc.md'), 'utf8')).toContain(`[[三つ目]](${cv3}.canvas)`);
        expect(fm.getStructure().items[cv3]).toBeUndefined();
    });

    test('CAA-AC-4: ツリーの clipboard → md・outliner（cut = 移動 / copy = Duplicate した写しを渡す — 失敗したら写しを片付ける）', async () => {
        const note = mkNote('NoteI');
        ledger(note, [{ id: 'doc', ext: 'md' }, { id: 'o1', title: 'O' }]);
        put(path.join(note, 'doc.md'), '# Doc\n');
        const outPath = writeOut(note, 'o1', [node('a')]);
        const fm = new NotesFileManager(note);
        fm.loadStructure();
        const cvId = path.basename(fm.createCanvasFile('ボード', null, null), '.canvas');
        const { sender } = recorder();
        // copy → outliner: 写しがノードのキャンバスになる。元はツリーに残る
        const r = await H.mh.pasteTreeClipIntoEditor(fm, sender, [{ kind: 'canvas', id: cvId }], true, null, false,
            (item: any) => H.mh.treeCanvasImportIntoOut(fm, sender, item.id, 'o1', 'a', 'after'), batchDeps);
        expect(r.outcome.succeeded).toBe(1);
        const ids = Object.values(readJson(outPath).nodes).map((n: any) => n.canvasId).filter(Boolean);
        expect(ids.length).toBe(1);
        expect(ids[0]).not.toBe(cvId);
        expect(fm.getStructure().items[cvId]).toBeTruthy();
        // cut → md: そのものが md のキャンバスになる
        const r2 = await H.mh.pasteTreeClipIntoEditor(fm, sender, [{ kind: 'canvas', id: cvId }], false, path.join(note, 'doc.md'), false,
            (item: any, keep: boolean) => H.mh.treeCanvasItemToMdEditor(fm, sender, item.id, path.join(note, 'doc.md'), keep), batchDeps);
        expect(r2.outcome.succeeded).toBe(1);
        expect(fm.getStructure().items[cvId]).toBeUndefined();
        // 転送が失敗した copy の写しはツリーに残さない
        const cvB = path.basename(fm.createCanvasFile('B', null, null), '.canvas');
        const beforeCanvas = canvasFilesIn(note).length;
        await H.mh.pasteTreeClipIntoEditor(fm, sender, [{ kind: 'canvas', id: cvB }], true, null, false, () => false, batchDeps);
        expect(Object.values(fm.getStructure().items).filter((it: any) => it.ext === 'canvas').map((it: any) => it.id)).toEqual([cvB]);
        expect(canvasFilesIn(note).length).toBe(beforeCanvas);
    });
});

test.describe('CAA-AC-4 ノードのキャンバス → ツリー・md・ほかの .out（D8）', () => {
    test('CAA-AC-4: ノード → ツリー = そのままツリーの項目にしてノードから外す（ページ → md item と同じ）/ ノード → md = md のキャンバスにする', () => {
        const note = mkNote('NoteJ');
        ledger(note, [{ id: 'doc', ext: 'md' }, { id: 'o1', title: 'O' }]);
        put(path.join(note, 'doc.md'), '# Doc\n');
        writeCanvas(note, 'cvA', { title: '図 A' });
        writeCanvas(note, 'cvB', { title: '図 B' });
        const outPath = writeOut(note, 'o1', [node('a', { canvasId: 'cvA', text: '図 A' }), node('b', { canvasId: 'cvB', text: '図 B' })]);
        const fm = new NotesFileManager(note);
        fm.loadStructure();
        expect(fm.getStructure().items.cvA).toBeUndefined();
        fm.openFile(outPath);
        const r1 = recorder();
        expect(H.mh.importOutCanvasNodeToTree(fm, r1.sender, { outFileKey: outPath, nodeId: 'a', canvasId: 'cvA' }, null, 0)).toBe(true);
        expect(fm.getStructure().items.cvA).toMatchObject({ ext: 'canvas', title: '図 A' });
        expect(fm.getStructure().rootIds[0]).toBe('cvA');
        expect(readJson(outPath).nodes.a.canvasId).toBeUndefined();
        expect(r1.posted.filter((m) => m.type === 'updateData').length).toBe(1);
        // ノード → md editor（メインペイン）
        fm.openFile(path.join(note, 'doc.md'));
        const r2 = recorder();
        expect(H.mh.importOutCanvasNodeToMd(fm, r2.sender, { outFileKey: outPath, nodeId: 'b', canvasId: 'cvB' }, null)).toBe(true);
        expect(r2.posted.filter((m) => m.type === 'insertSubpageLink')).toEqual([expect.objectContaining({ markdownPath: 'cvB.canvas', title: '図 B', canvas: true })]);
        expect(readJson(outPath).nodes.b.canvasId).toBeUndefined();
        expect(fs.existsSync(path.join(note, 'cvB.canvas'))).toBe(true);
    });

    test('CAA-AC-4: outliner の clipboard — copy = 新しい id で写す（画像も）・cut = 同じ note ならそのまま・別の note へは写す（handlePageAssetsCross と同じ）', async () => {
        const src = mkNote('NoteK');
        const dst = mkNote('NoteL');
        ledger(src, [{ id: 'o1', title: 'O' }]);
        ledger(dst, [{ id: 'o2', title: 'O2' }]);
        put(path.join(src, 'images', 'a.png'), PNG_A);
        writeCanvas(src, 'cv', { images: ['images/a.png'] });
        writeOut(src, 'o1', [node('a', { canvasId: 'cv' })]);
        const out2 = writeOut(dst, 'o2', [node('x')]);
        const fm = new NotesFileManager(src);
        fm.loadStructure();
        fm.openFile(path.join(src, 'o1.out'));
        H.store.save({ plainText: 'cv', isCut: false, nodes: [{ text: 'a', level: 0, isPage: false, pageId: null, images: [], canvasId: 'cv' }], sourcePagesDirPath: src, sourceImagesDirPath: path.join(src, 'images'), sourceFileDirPath: path.join(src, 'files'), sourceOutDir: src, sourceOutFilePath: path.join(src, 'o1.out') });
        const { posted, sender } = recorder();
        const platform = platformFor([src, dst]);
        // copy（同じ note の中）: webview が決めた新しい id で写す（返事なし = その id のまま）
        const newId = OutlinerModel.generateCanvasId();
        await H.mh.handleNotesMessage({ type: 'handleCanvasAssetCross', clipboardPlainText: 'cv', isCut: false, canvasId: 'cv', newCanvasId: newId, targetNodeId: 't1' }, fm, sender, platform);
        expect(fs.existsSync(path.join(src, `${newId}.canvas`))).toBe(true);
        expect(imageSrcs(path.join(src, `${newId}.canvas`))).toEqual(['images/a-1.png']);
        expect(posted.filter((m) => m.type === 'updateNodeCanvasId')).toEqual([]);
        // cut（同じ note）: そのまま
        H.store.save({ plainText: 'cv', isCut: true, nodes: [], sourcePagesDirPath: src, sourceImagesDirPath: path.join(src, 'images'), sourceFileDirPath: path.join(src, 'files'), sourceOutDir: src, sourceOutFilePath: path.join(src, 'o1.out') });
        const nCanvas = canvasFilesIn(src).length;
        await H.mh.handleNotesMessage({ type: 'handleCanvasAssetCross', clipboardPlainText: 'cv', isCut: true, canvasId: 'cv', targetNodeId: 't2' }, fm, sender, platform);
        expect(canvasFilesIn(src).length).toBe(nCanvas);
        expect(posted.filter((m) => m.type === 'updateNodeCanvasId')).toEqual([]);
        // cut を別の note の .out へ: 写す（空いていれば同じ id）
        const fm2 = new NotesFileManager(dst);
        fm2.loadStructure();
        fm2.openFile(out2);
        await H.mh.handleNotesMessage({ type: 'handleCanvasAssetCross', clipboardPlainText: 'cv', isCut: true, canvasId: 'cv', targetNodeId: 't3' }, fm2, sender, platformFor([src, dst]));
        expect(fs.existsSync(path.join(dst, 'cv.canvas'))).toBe(true);
        expect(fs.readFileSync(path.join(dst, 'images', 'a.png'))).toEqual(PNG_A);
        // 元が無いものは null を返す（webview はノードから外す — 壊れた参照にしない）
        await H.mh.handleNotesMessage({ type: 'handleCanvasAssetCross', clipboardPlainText: 'cv', isCut: false, canvasId: 'missing', newCanvasId: 'zzz1', targetNodeId: 't4' }, fm2, sender, platformFor([src, dst]));
        expect(posted.filter((m) => m.type === 'updateNodeCanvasId')).toEqual([{ type: 'updateNodeCanvasId', nodeId: 't4', newCanvasId: null }]);
    });

    test('CAA-AC-4: ノードをほかの .out へ（同じ note = 欄をそのまま）・別の note の .out へ（キャンバスと画像も写す）', () => {
        const src = mkNote('NoteM');
        const dst = mkNote('NoteN');
        ledger(src, [{ id: 'o1' }, { id: 'o3' }]);
        ledger(dst, [{ id: 'o2' }]);
        put(path.join(src, 'images', 'a.png'), PNG_A);
        writeCanvas(src, 'cv', { images: ['images/a.png'] });
        writeOut(src, 'o1', [node('a', { canvasId: 'cv' }), node('b', { canvasId: 'cv' })]);
        writeOut(src, 'o3', [node('z')]);
        writeOut(dst, 'o2', [node('x')]);
        const r1 = H.ops.moveOutNodesIntoOtherOutCore(path.join(src, 'o1.out'), path.join(src, 'o3.out'), ['a']);
        expect(r1.status).toBe('moved');
        expect(readJson(path.join(src, 'o3.out')).nodes[r1.newRootIds[0]].canvasId).toBe('cv');
        const r2 = H.ops.transferOutNodesToOtherNoteCore(path.join(src, 'o1.out'), path.join(dst, 'o2.out'), ['b']);
        expect(r2).toBeTruthy();
        const moved = readJson(path.join(dst, 'o2.out')).nodes[r2.newRootIds[0]];
        expect(fs.existsSync(path.join(dst, `${moved.canvasId}.canvas`))).toBe(true);
        expect(imageSrcs(path.join(dst, `${moved.canvasId}.canvas`))).toEqual(['images/a.png']);
        expect(r2.srcAssetCandidates).toContain(path.join(src, 'cv.canvas'));
    });

    test('CAA-AC-4: ノードの clipboard → md（buildOutlinerNodesPasteMd）・→ ツリー（pasteOutlinerClipToTree）もページと同じ', async () => {
        const src = mkNote('NoteO');
        const dst = mkNote('NoteP');
        ledger(src, [{ id: 'o1' }]);
        ledger(dst, [{ id: 'dd', ext: 'md' }]);
        put(path.join(dst, 'dd.md'), '# D\n');
        writeCanvas(src, 'cv', { title: '図' });
        const md = H.pah.buildOutlinerNodesPasteMd({
            nodes: [{ text: '図のノード', level: 0, canvasId: 'cv' }],
            srcOutDir: src, srcPagesDir: src, srcFileDir: path.join(src, 'files'),
            destMdPath: path.join(dst, 'dd.md'), destFilesDir: path.join(dst, 'files'), destImagesDir: path.join(dst, 'images'),
        });
        const m = /- \[\[図のノード\]\]\(([^)]+)\.canvas\)/.exec(md.markdown);
        expect(m).toBeTruthy();
        expect(m![1]).not.toBe('cv');   // 別の note へは複製（新しい id）
        expect(fs.existsSync(path.join(dst, `${m![1]}.canvas`))).toBe(true);
        // outliner の cut → 同じ note のツリー = そのままツリーの項目
        const fm = new NotesFileManager(src);
        fm.loadStructure();
        H.store.save({ plainText: 'p', isCut: true, nodes: [{ text: '図', level: 0, isPage: false, pageId: null, images: [], canvasId: 'cv' }], sourcePagesDirPath: src, sourceImagesDirPath: path.join(src, 'images'), sourceFileDirPath: path.join(src, 'files'), sourceOutDir: src, sourceOutFilePath: path.join(src, 'o1.out') });
        writeOut(src, 'o1', []);
        const { sender } = recorder();
        const r = await H.mh.pasteOutlinerClipToTree(fm, sender, 'p', true, null, 0, batchDeps);
        expect(r.outcome.succeeded).toBe(1);
        expect(fm.getStructure().items.cv).toMatchObject({ ext: 'canvas' });
    });
});

test.describe('CAA-AC-4 md のキャンバス → outliner・ツリー・md・ほかのノート（D8）', () => {
    test('CAA-AC-4: md のキャンバスのリンクの D&D — outliner = キャンバスのノード（移動・元のリンクを外す）/ ツリー = ツリーのキャンバス / ほかの md = 移す', () => {
        const note = mkNote('NoteQ');
        ledger(note, [{ id: 'doc', ext: 'md' }, { id: 'doc2', ext: 'md' }, { id: 'o1' }]);
        writeCanvas(note, 'c1', { title: '一' });
        writeCanvas(note, 'c2', { title: '二' });
        writeCanvas(note, 'c3', { title: '三' });
        const docPath = path.join(note, 'doc.md');
        put(docPath, '# Doc\n\n[[一]](c1.canvas)\n\n[[二]](c2.canvas)\n\n[[三]](c3.canvas)\n');
        put(path.join(note, 'doc2.md'), '# Doc2\n');
        const outPath = writeOut(note, 'o1', [node('a')]);
        const fm = new NotesFileManager(note);
        fm.loadStructure();
        fm.openFile(outPath);
        const r1 = recorder();
        expect(H.mh.importMdSubpageIntoOut(fm, r1.sender, { href: 'c1.canvas', sourceMdPath: docPath }, 'o1', 'a', 'after')).toBe(true);
        const nodes = Object.values(readJson(outPath).nodes) as any[];
        expect(nodes.find((n) => n.canvasId === 'c1')).toMatchObject({ text: '一' });
        expect(fs.readFileSync(docPath, 'utf8')).not.toContain('(c1.canvas)');
        expect(r1.posted.filter((m) => m.type === 'removeSubpageLink').length).toBe(1);
        // ツリーへ
        const r2 = recorder();
        expect(H.mh.registerCanvasFromMdLinkCore(fm, { href: 'c2.canvas', sourceMdPath: docPath }, null, 0, r2.sender)).toBe(true);
        expect(fm.getStructure().items.c2).toMatchObject({ ext: 'canvas', title: '二' });
        expect(fs.readFileSync(docPath, 'utf8')).not.toContain('(c2.canvas)');
        // ほかの md（メインペイン）へ = 同じ note なのでそのまま指し、元のリンクを外す
        fm.openFile(path.join(note, 'doc2.md'));
        const r3 = recorder();
        expect(H.mh.linkMdSubpageToMd(fm, r3.sender, { href: 'c3.canvas', sourceMdPath: docPath }, null)).toBe(true);
        expect(r3.posted.find((m) => m.type === 'insertSubpageLink')).toMatchObject({ markdownPath: 'c3.canvas', canvas: true });
        expect(fs.readFileSync(docPath, 'utf8')).not.toContain('(c3.canvas)');
        // md の複数のリンクの batch でも 'canvas' と書いて来たものはサブページとして受ける
        expect(H.mh.normalizeMdLinkBatch({ sourceMdPath: docPath, items: [{ kind: 'canvas', href: 'c9.canvas' }] }).items).toEqual([{ kind: 'subpage', href: 'c9.canvas' }]);
    });

    test('CAA-AC-4: md の範囲の clipboard → outliner（runMdIntoOutlinerPaste）= 行全体の `[[題]](x.canvas)` は新しい id のキャンバスのノード', () => {
        const src = mkNote('NoteR');
        const dst = mkNote('NoteS');
        writeCanvas(src, 'cv', { title: '図' });
        const r = H.pah.runMdIntoOutlinerPaste({
            mdText: '- 前の行\n- [[図]](cv.canvas)\n',
            sourceContext: { imageDir: path.join(src, 'images'), fileDir: path.join(src, 'files'), mdDir: src },
            isCut: false,
            destOutDir: dst, destPagesDir: dst, destImagesDir: path.join(dst, 'images'), destFilesDir: path.join(dst, 'files'),
        });
        expect(r.nodes[0]).toMatchObject({ text: '前の行' });
        expect(r.nodes[1].text).toBe('図');
        expect(r.nodes[1].canvasId).toBeTruthy();
        expect(r.nodes[1].canvasId).not.toBe('cv');
        expect(fs.existsSync(path.join(dst, `${r.nodes[1].canvasId}.canvas`))).toBe(true);
    });

    test('CAA-AC-4: Move to Other Note — md・.out が持つキャンバスも一緒に運び（同じ id・画像も）、元は使われていなければゴミ箱へ', async () => {
        const src = mkNote('NoteT');
        const dst = mkNote('NoteU');
        ledger(src, [{ id: 'doc', ext: 'md', title: 'Doc' }, { id: 'o1', title: 'O' }]);
        ledger(dst, []);
        put(path.join(src, 'images', 'a.png'), PNG_A);
        writeCanvas(src, 'mdcv', { images: ['images/a.png'] });
        writeCanvas(src, 'nodecv');
        put(path.join(src, 'doc.md'), '# Doc\n\n[[図]](mdcv.canvas)\n');
        writeOut(src, 'o1', [node('a', { canvasId: 'nodecv' })]);
        const fm = new NotesFileManager(src);
        fm.loadStructure();
        new NotesFileManager(dst).loadStructure();
        expect(await fm.moveFileItemToOtherNote('doc', dst)).toBeTruthy();
        expect(fs.readFileSync(path.join(dst, 'doc.md'), 'utf8')).toContain('[[図]](mdcv.canvas)');
        expect(imageSrcs(path.join(dst, 'mdcv.canvas'))).toEqual(['images/a.png']);
        expect(fs.existsSync(path.join(dst, 'images', 'a.png'))).toBe(true);
        expect(trashed).toContain(path.join(src, 'mdcv.canvas'));
        expect(await fm.moveFileItemToOtherNote('o1', dst)).toBeTruthy();
        expect(fs.existsSync(path.join(dst, 'nodecv.canvas'))).toBe(true);
        expect(trashed).toContain(path.join(src, 'nodecv.canvas'));
        // 移動先のツリーには出ない（md・ノードのキャンバス）
        const dfm = new NotesFileManager(dst);
        dfm.loadStructure();
        expect(Object.values(dfm.getStructure().items).filter((it: any) => it.ext === 'canvas')).toEqual([]);
    });
});

test.describe('CAA-AC-4 開く（D7）', () => {
    test('CAA-AC-4: ツリーに無いキャンバスを開ける — md の中のキャンバス・ノードのキャンバス（今のタブ = notesNavigateInAppLink / 新しいタブ = openInWebviewTab）・In-App リンク・リンクカード', async () => {
        const note = mkNote('NoteV');
        ledger(note, [{ id: 'doc', ext: 'md' }, { id: 'o1' }]);
        writeCanvas(note, 'cv', { title: '図' });
        put(path.join(note, 'doc.md'), '# Doc\n\n[[図]](cv.canvas)\n');
        const outPath = writeOut(note, 'o1', [node('a', { canvasId: 'cv' })]);
        const fm = new NotesFileManager(note);
        fm.loadStructure();
        expect(fm.getStructure().items.cv).toBeUndefined();
        const { posted, sender } = recorder();
        const platform = platformFor([note]);
        await H.mh.handleNotesMessage({ type: 'notesOpenCanvasAttachment', fromPath: path.join(note, 'doc.md'), href: 'cv.canvas', newTab: false }, fm, sender, platform);
        expect(posted.pop()).toEqual({ type: 'notesNavigateInAppLink', mdFilePath: path.join(note, 'cv.canvas') });
        fm.openFile(outPath);
        await H.mh.handleNotesMessage({ type: 'notesOpenCanvasAttachment', canvasId: 'cv', newTab: true }, fm, sender, platform);
        expect(posted.pop()).toEqual({ type: 'openInWebviewTab', filePath: path.join(note, 'cv.canvas'), kind: 'canvas' });
        // 外へ出る href・無いものは開かない
        const errors: string[] = [];
        const p2 = { ...platform, showErrorMessage: (m: string) => { errors.push(m); } };
        await H.mh.handleNotesMessage({ type: 'notesOpenCanvasAttachment', fromPath: path.join(note, 'doc.md'), href: '../x.canvas', newTab: false }, fm, sender, p2);
        await H.mh.handleNotesMessage({ type: 'notesOpenCanvasAttachment', canvasId: 'nothere', newTab: false }, fm, sender, p2);
        expect(errors.length).toBe(2);
        // 開いたキャンバスを notesOpenFile で開いて保存してもツリーへ足さない（In-App リンクの navigateToLink は isNoteCanvasPath で受ける）
        expect(fm.isNoteCanvasPath(path.join(note, 'cv.canvas'))).toBe(true);
        expect(fm.isNoteCanvasPath(path.join(note, 'nothere.canvas'))).toBe(false);
        // リンクカードのタイトルも引ける（ツリーに無くても）
        const links = H.canvasHost.resolveCanvasLinks([note], ['fractal://note/NoteV/canvas/cv']);
        expect(links[0]).toMatchObject({ kind: 'canvas', missing: false, title: '図' });
        // md の中の絵の材料（D10 — host が中身と画像を渡す）
        await H.mh.handleNotesMessage({ type: 'notesCanvasPreview', requestId: 'r1', fromPath: path.join(note, 'doc.md'), hrefs: ['cv.canvas', 'none.canvas'] }, fm, sender, platform);
        const pv = posted.find((m) => m.type === 'canvasPreviewData');
        expect(pv.requestId).toBe('r1');
        expect(pv.results[0]).toMatchObject({ href: 'cv.canvas', status: 'ok', title: '図' });
        expect(typeof pv.results[0].content).toBe('string');
        expect(pv.results[1]).toMatchObject({ href: 'none.canvas', status: 'missing' });
    });
});
