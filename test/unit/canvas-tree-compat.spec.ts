/**
 * canvas-tree-compat.spec.ts — ツリーの台帳（outline.note）とキャンバスの取り違え（spec 20261201-1713-canvas AC-5 / AC-7 の不具合の回帰）
 *
 * 不具合（ユーザー報告 2026-12-03）: 同じ note を canvas を知らない古い版（desktop app の 1.4.2・Kiro の 1.4.3-rc.6）でも開いていた。
 *   古い版の syncStructureWithDisk は知らない ext（'canvas'）を .out とみなし、<id>.out が無いので台帳から外して書く。
 *   rc.7 は読み直しの孤児の走査で canvas を rootIds の末尾に足し（「ツリーの一番下に出る」）、開くと履歴の保存の合成で
 *   外の削除が勝って台帳から消え（「開くとツリーから消える」）、台帳に無い canvas の保存・画像の保存は console.warn だけで
 *   捨てていた（「編集が消える」「画像を置けない」）。
 *
 * A. 前方互換（AC-5）: この版が知らない種類（ext: futurekind）は loadStructure・saveStructure で消さない。ツリーに出さない・開かない。
 *    Clean Unused Files はその note の候補を出さない。MCP の doctor は ERROR にせず、fractal_tree の rename / delete は断る。
 * B. 外が台帳から外した canvas（AC-5 / AC-7）: 読み直し・合成では元の場所へ戻し（末尾にしない）、書き合いにしない。
 *    台帳に無くても実体があれば保存・画像の保存は台帳に戻して続ける。本当に受けない保存は知らせる（黙って捨てない）。
 * C. 作る場所（AC-5）: ツリーの「+」・行の右クリック「ここに新規」・フォルダの右クリックで、キャンバスは .out・md と同じ場所に入る。
 *
 * host は本物（NotesFileManager + handleNotesMessage — mock は vscode だけ。test/unit/canvas-file-ops.spec.ts と同じ読み方）。
 * 古い版の書き込みは 1.4.2 の syncStructureWithDisk + saveStructure と同じ形で outline.note を書いて真似る（oldFractalOpensNote）。
 */
import { test, expect, Page } from '@playwright/test';
import { spawn, ChildProcessWithoutNullStreams } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import type { NotesFileManager as NotesFileManagerT } from '../../src/shared/notes-file-manager';

function loadHost(): any {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const Module = require('module'); const o = Module._load;
    Module._load = function (r: string) {
        if (r === 'vscode') { return { workspace: { getConfiguration: () => ({ get: () => undefined }), fs: { delete: async () => { throw new Error('use trashImpl'); } } }, Uri: { file: (p: string) => ({ fsPath: p }), joinPath: () => ({}) }, commands: { executeCommand: () => {} }, window: { showErrorMessage: () => {}, showInformationMessage: () => {}, showWarningMessage: async () => undefined }, env: {}, ViewColumn: {}, EventEmitter: class {} }; }
        // eslint-disable-next-line prefer-rest-params
        return o.apply(this, arguments as any);
    };
    try {
        return {
            NotesFileManager: require('../../src/shared/notes-file-manager').NotesFileManager,
            cleanup: require('../../src/shared/cleanup-core'),
            mh: require('../../src/shared/notes-message-handler'),
        };
    } finally { Module._load = o; }
}
const H = loadHost();
const NotesFileManager: typeof NotesFileManagerT = H.NotesFileManager;
const { handleNotesMessage } = H.mh;
const { scanSingleNoteCore } = H.cleanup;
// eslint-disable-next-line @typescript-eslint/no-var-requires
const CM = require('../../src/shared/canvas-model.js');

const ROOT = path.resolve(__dirname, '../..');
const SERVER = path.join(ROOT, 'agent-capability', 'plugin', 'server', 'server.mjs');
const PNG_2x1 = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAIAAAB7QOjdAAAAD0lEQVR4nGP4z8DAwPAfAAcAAf9+CLHQAAAAAElFTkSuQmCC';

const dirs: string[] = [];
function tmp(prefix: string): string {
    const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
    dirs.push(d);
    return d;
}
function put(p: string, content: string | Buffer): void {
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, content);
}
const notePath = (note: string) => path.join(note, 'outline.note');
const readNote = (note: string): any => JSON.parse(fs.readFileSync(notePath(note), 'utf8'));
function writeNote(note: string, s: object): string {
    const text = JSON.stringify(s, null, 2);   // NotesFileManager.saveStructure と同じ形
    fs.writeFileSync(notePath(note), text);
    return text;
}
const readCanvas = (p: string): any => JSON.parse(fs.readFileSync(p, 'utf8'));
const flush = () => new Promise((r) => setTimeout(r, 20));
const outDoc = (title: string) => ({ title, rootIds: ['n1'], nodes: { n1: { id: 'n1', parentId: null, children: [], text: '' } } });

let prevTrash: typeof NotesFileManager.trashImpl = null;
test.beforeEach(() => {
    prevTrash = NotesFileManager.trashImpl;
    NotesFileManager.trashImpl = async (abs: string, opts: { recursive: boolean }) => { fs.rmSync(abs, { recursive: opts.recursive, force: true }); };
});
test.afterEach(() => { NotesFileManager.trashImpl = prevTrash; });
test.afterAll(() => { for (const d of dirs) { try { fs.rmSync(d, { recursive: true, force: true }); } catch { /* noop */ } } });

/**
 * canvas を知らない古い版（1.4.2 / 1.4.3-rc.6）が note を開いたときと同じ書き込み: syncStructureWithDisk は ext が md / file / folder
 * 以外を .out とみなし、<id>.out が無ければ removeItemFromStructure で外す → loadStructure の saveStructure が
 * JSON.stringify(structure, null, 2) で書く。書いた中身を返す
 */
function oldFractalOpensNote(note: string): string {
    const s = readNote(note);
    for (const [id, it] of Object.entries<any>(s.items)) {
        if (it.type !== 'file' || ['md', 'file', 'folder'].includes(it.ext ?? 'out')) { continue; }
        if (fs.existsSync(path.join(note, `${id}.out`))) { continue; }
        const ri = s.rootIds.indexOf(id);
        if (ri !== -1) { s.rootIds.splice(ri, 1); }
        for (const f of Object.values<any>(s.items)) {
            if (f.type === 'folder') { const ci = f.childIds.indexOf(id); if (ci !== -1) { f.childIds.splice(ci, 1); } }
        }
        delete s.items[id];
    }
    return writeNote(note, s);
}

/** 本物の host への口（webview へ送ったもの・知らせたものを記録する） */
function hostEnv(note: string) {
    const posted: any[] = [];
    const sender = { postMessage: (m: unknown) => { posted.push(JSON.parse(JSON.stringify(m))); } };
    const errors: string[] = [];
    const infos: string[] = [];
    const platform: any = {
        openExternalLink: () => { /* noop */ }, savePanelCollapsed: () => { /* noop */ }, saveLastOpenedFile: () => { /* noop */ },
        mdMainClosed: () => { /* noop */ }, getAllNoteFolders: () => [note],
        getCanvasImageBaseUri: (fp: string) => 'https://img.test' + path.dirname(fp),
        showErrorMessage: (t: string) => { errors.push(t); }, showInformationMessage: (t: string) => { infos.push(t); },
    };
    return { posted, sender, errors, infos, platform };
}

/** 項目の場所（親・兄弟の並びの位置） */
function placeOf(s: any, id: string): { parentId: string | null; index: number } | null {
    const ri = s.rootIds.indexOf(id);
    if (ri !== -1) { return { parentId: null, index: ri }; }
    for (const [fid, it] of Object.entries<any>(s.items)) {
        if (it.type === 'folder' && it.childIds.indexOf(id) !== -1) { return { parentId: fid, index: it.childIds.indexOf(id) }; }
    }
    return null;
}

// ═══════════════════════════════════════════════════════════════════════════
// A. 前方互換（AC-5）
// ═══════════════════════════════════════════════════════════════════════════

test.describe('AC-5 前方互換: この版が知らない種類の項目を消さない', () => {
    const FUTURE = { type: 'file', id: 'fk1', title: '未来の項目', ext: 'futurekind', extra: { keep: [1, 2], nested: { a: 'b' } } };
    const FUTURE2 = { type: 'file', id: 'fk2', title: '未来の項目 2', ext: 'futurekind' };
    function setupFutureNote(prefix: string): string {
        const note = tmp(prefix);
        put(path.join(note, 'o1.out'), JSON.stringify(outDoc('計画')));
        put(path.join(note, 'fk1.futurekind'), '{"what":"newer"}');
        writeNote(note, {
            version: 1, rootIds: ['fk1', 'o1', 'F'],
            items: {
                fk1: FUTURE, o1: { type: 'file', id: 'o1', title: '計画' },
                F: { type: 'folder', id: 'F', title: 'フォルダ', childIds: ['fk2'], collapsed: false },
                fk2: FUTURE2,
            },
        });
        return note;
    }

    test('AC-5: ext futurekind の項目は loadStructure・saveStructure（外の書き込みとの合成も）で消えず、場所も欄もそのまま。ツリーに出さず・開かない', () => {
        const note = setupFutureNote('compat-future-');
        const fm = new NotesFileManager(note);
        const s = fm.loadStructure();
        expect(s.items.fk1).toEqual(FUTURE);
        expect(s.items.fk2).toEqual(FUTURE2);
        expect(s.rootIds).toEqual(['fk1', 'o1', 'F']);
        expect((s.items.F as any).childIds).toEqual(['fk2']);
        // loadStructure が書く outline.note にも残る
        expect(readNote(note).items.fk1).toEqual(FUTURE);
        expect(readNote(note).rootIds).toEqual(['fk1', 'o1', 'F']);

        // saveStructure（UI の変更）。外（MCP 等）が先に書いていれば合成する経路も通す
        const ext = readNote(note); ext.noteTitle = '外で変えた'; writeNote(note, ext);
        const before = new Set(Object.keys(fm.getStructure().items));
        const s2 = fm.createFolder('新しいフォルダ', null, null);
        const newFolder = Object.keys(s2.items).find((k) => !before.has(k))!;
        const disk = readNote(note);
        expect(disk.noteTitle).toBe('外で変えた');
        expect(disk.items.fk1).toEqual(FUTURE);
        expect(disk.items.fk2).toEqual(FUTURE2);
        expect(disk.rootIds).toEqual([newFolder, 'fk1', 'o1', 'F']);
        expect(disk.items.F.childIds).toEqual(['fk2']);

        // 開き直し（再起動）でも残る
        const fm2 = new NotesFileManager(note);
        expect(fm2.loadStructure().items.fk1).toEqual(FUTURE);
        // ツリーに出さない（listFiles に無い行はツリーが描かない）・webview の structure にはそのまま渡す
        expect(fm2.listFiles().map((f) => f.id)).toEqual(['o1']);
        expect(fm2.getStructureForWebview().items.fk1).toEqual(FUTURE);
        // 開かない: 先頭の知らない項目は飛ばし（.out として開いて上書きしない）、パスも出さない
        expect(fm2.findFirstFileId()).toBe('o1');
        expect(fm2.getFilePathById('fk1')).toBe('');
        expect(fs.readFileSync(path.join(note, 'fk1.futurekind'), 'utf8')).toBe('{"what":"newer"}');
    });

    test('AC-5: Clean Unused Files は知らない種類の項目がある note の候補を出さない（その種類が使う画像は分からない）。無くなれば今までどおり', async () => {
        const note = tmp('compat-cleanup-');
        put(path.join(note, 'images', 'used-by-future.png'), Buffer.from('png'));
        put(path.join(note, 'fk1.futurekind'), JSON.stringify({ media: 'images/used-by-future.png' }));
        writeNote(note, { version: 1, rootIds: ['fk1'], items: { fk1: { type: 'file', id: 'fk1', title: '未来', ext: 'futurekind' } } });
        expect(await scanSingleNoteCore(note)).toEqual([]);
        // 知らない種類が無い note では、どこからも使われていない画像は今までどおり候補（上の [] はこの守りのため）
        writeNote(note, { version: 1, rootIds: [], items: {} });
        expect((await scanSingleNoteCore(note)).map((c: any) => path.basename(c.absPath))).toContain('used-by-future.png');
    });

    test('AC-5: 知っている種類の表は正典（tree-item-kinds.ts）と webview（notes-file-panel.js）で同じ（片方だけ足して drift しない）', () => {
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        const { KNOWN_TREE_FILE_EXTS, isKnownTreeFileExt, listUnknownTreeItems } = require('../../src/shared/tree-item-kinds');
        const m = /var KNOWN_ITEM_KINDS = \{([^}]*)\}/.exec(PANEL_JS);
        expect(m).not.toBeNull();
        const panelKinds = m![1].split(',').map((kv) => kv.split(':')[0].trim()).filter(Boolean).sort();
        expect(panelKinds).toEqual([...KNOWN_TREE_FILE_EXTS].sort());
        expect(isKnownTreeFileExt(undefined)).toBe(true);   // ext 省略 = .out（後方互換）
        expect(isKnownTreeFileExt('futurekind')).toBe(false);
        expect(listUnknownTreeItems({ items: { a: { type: 'file', ext: 'canvas' }, b: { type: 'folder', childIds: [] }, c: { type: 'file', ext: 'futurekind', title: 'x' }, d: { type: 'board' } } }))
            .toEqual([{ id: 'c', type: 'file', ext: 'futurekind', title: 'x' }, { id: 'd', type: 'board' }]);
    });

    test('AC-5: ツリー（notes-file-panel.js）は知らない種類の行を出さず、お気に入り・Explore の検索にも出さない（ほかの行はそのまま）', async ({ page }) => {
        await mountPanel(page, {
            fileList: [
                { id: 'o1', filePath: '/n/o1.out', title: '未来の計画', kind: 'out' },
                { id: 'c1', filePath: '/n/c1.canvas', title: '未来のボード', kind: 'canvas' },
                { id: 'fk1', filePath: '/n/fk1.futurekind', title: '未来の項目', kind: 'futurekind' },
            ],
            structure: {
                version: 1, rootIds: ['fk1', 'o1', 'c1', 'fk2'], favorites: ['fk1', 'o1'],
                items: {
                    o1: { type: 'file', id: 'o1', title: '未来の計画' },
                    c1: { type: 'file', id: 'c1', title: '未来のボード', ext: 'canvas' },
                    fk1: { type: 'file', id: 'fk1', title: '未来の項目', ext: 'futurekind' },
                    fk2: { type: 'file', id: 'fk2', title: '未来の項目 2', ext: 'futurekind' },
                },
            },
        });
        const rows = await page.evaluate(() => ({
            tree: Array.from(document.querySelectorAll('#notesFileList > .file-panel-item')).map((el) => (el as HTMLElement).dataset.itemId),
            favs: Array.from(document.querySelectorAll('.file-panel-favorites .file-panel-item, [data-fav-section="1"]')).map((el) => (el as HTMLElement).dataset.itemId),
        }));
        expect(rows.tree).toEqual(['o1', 'c1']);
        expect(rows.favs).toEqual(['o1']);
        // Explore（名前の検索）: 「未来」で .out と canvas は当たるが、知らない種類は出さない
        const explore = await page.evaluate(() => {
            const w = window as any;
            (document.getElementById('notesSearchInput') as HTMLInputElement).value = '未来';
            w.__onSearchStart(1);
            return Array.from(document.querySelectorAll('#notesSearchResults .file-panel-search-section'))[0]
                .querySelectorAll('.file-panel-search-match').length;
        });
        expect(explore).toBe(2);
    });

    test('AC-5: MCP — doctor は知らない種類を ERROR にせず INFO、fractal_tree の rename・delete は断って項目を残す（ツリーの中の move はできる）', async () => {
        expect(fs.existsSync(SERVER), 'plugin/server/server.mjs が無い（npm run compile か node agent-capability/server-src/build.mjs）').toBe(true);
        const note = setupFutureNote('compat-mcp-');
        const trashDir = tmp('compat-mcp-trash-');
        const c = new McpClient(trashDir);
        try {
            await c.init();
            const doc = await c.ok('fractal_doctor', { noteDir: note });
            const aboutFuture = doc.findings.filter((f: any) => /fk1|fk2|futurekind/.test(f.message));
            expect(aboutFuture.filter((f: any) => f.level === 'ERROR')).toEqual([]);
            expect(aboutFuture.some((f: any) => f.level === 'INFO' && /does not know/.test(f.message))).toBe(true);

            for (const args of [{ op: 'rename', item: 'fk1', title: '別の名前' }, { op: 'delete', item: 'fk1' }]) {
                const r = await c.call('fractal_tree', { noteDir: note, ...args });
                expect(r.isError, JSON.stringify(args)).toBe(true);
                expect(r.text).toContain('知らない種類');
            }
            expect(readNote(note).items.fk1).toEqual(FUTURE);
            expect(fs.existsSync(path.join(note, 'fk1.futurekind'))).toBe(true);

            // 台帳だけの操作（ツリーの中の移動）はできる。項目の欄はそのまま
            await c.ok('fractal_tree', { noteDir: note, op: 'move', item: 'fk1', parentFolder: 'F', position: 'last' });
            const s = readNote(note);
            expect(s.items.F.childIds).toEqual(['fk2', 'fk1']);
            expect(s.rootIds).toEqual(['o1', 'F']);
            expect(s.items.fk1).toEqual(FUTURE);
        } finally { c.close(); }
    });
});

// ═══════════════════════════════════════════════════════════════════════════
// B. 外（canvas を知らない古い版）が台帳から外した canvas
// ═══════════════════════════════════════════════════════════════════════════

/** フォルダ F の中に [md, canvas, .out]（canvas は色付き）。root には .out が 1 つ */
function setupCanvasInFolder(prefix: string) {
    const note = tmp(prefix);
    const fm = new NotesFileManager(note);
    fm.loadStructure();
    const o0 = path.basename(fm.createFile('最初', null, null), '.out');
    const s0 = fm.createFolder('フォルダ', null, o0);
    const F = Object.keys(s0.items).find((k) => s0.items[k].type === 'folder')!;
    const mdId = path.basename(fm.createMarkdownFile('メモ', F, null), '.md');
    const outId = path.basename(fm.createFile('計画', F, mdId), '.out');
    const cv = fm.createCanvasFile('ボード', F, mdId);
    const cvId = path.basename(cv, '.canvas');
    (fm.getStructure().items[cvId] as any).color = 'red';
    fm.saveStructure();
    expect((fm.getStructure().items[F] as any).childIds).toEqual([mdId, cvId, outId]);
    return { note, fm, F, o0, mdId, outId, cv, cvId };
}

test.describe('AC-5 / AC-7 外が台帳から外した canvas: 元の場所へ戻し、保存を黙って捨てない', () => {
    test('AC-5: 古い版が outline.note から canvas を外しても、読み直し（watcher）で元の場所（フォルダの中の兄弟の間・色も）へ戻り、outline.note を書き返さない（書き合いにしない）', async () => {
        const e = setupCanvasInFolder('compat-reload-');
        const restored: string[][] = [];
        e.fm.setCanvasRestoredListener((t) => { restored.push(t); });

        const oldText = oldFractalOpensNote(e.note);
        expect(readNote(e.note).items[e.cvId]).toBeUndefined();
        // notesEditorProvider の outline.note の watcher と同じ呼び方（invalidate → 読み直して webview へ）
        e.fm.invalidateStructureCache();
        const s = e.fm.getStructureForWebview();
        expect((s.items[e.F] as any).childIds).toEqual([e.mdId, e.cvId, e.outId]);   // rootIds の末尾ではない
        expect(s.rootIds).toEqual([e.o0, e.F]);
        expect(s.items[e.cvId]).toMatchObject({ type: 'file', ext: 'canvas', title: 'ボード', color: 'red' });
        expect(e.fm.listFiles().find((f) => f.id === e.cvId)).toMatchObject({ kind: 'canvas', filePath: e.cv });
        expect(e.fm.isRegisteredCanvasPath(e.cv)).toBe(true);
        // 書き返さない（書くと古い版がまた外し、その書き込みでまた戻す — outline.note の書き合いが続く）
        expect(fs.readFileSync(notePath(e.note), 'utf8')).toBe(oldText);
        await flush();
        expect(restored).toEqual([['ボード']]);   // provider が理由を 1 回知らせる

        // 次に構造を保存する変更で、canvas も元の場所のまま書く
        e.fm.toggleFolderCollapsed(e.F);
        const disk = readNote(e.note);
        expect(disk.items[e.F].childIds).toEqual([e.mdId, e.cvId, e.outId]);
        expect(disk.items[e.cvId]).toMatchObject({ ext: 'canvas', color: 'red' });

        // 古い版がまた外しても同じ（戻す・書き返さない）
        const oldText2 = oldFractalOpensNote(e.note);
        e.fm.invalidateStructureCache();
        expect((e.fm.getStructure().items[e.F] as any).childIds).toEqual([e.mdId, e.cvId, e.outId]);
        expect(fs.readFileSync(notePath(e.note), 'utf8')).toBe(oldText2);
    });

    test('AC-7: 古い版が外した後にツリーで開く（履歴の保存 = 外の書き込みとの合成）でも canvas は消えず元の場所にあり、notesSaveCanvas・notesSaveCanvasImage は保存する', async () => {
        const e = setupCanvasInFolder('compat-merge-');
        const h = hostEnv(e.note);
        oldFractalOpensNote(e.note);   // watcher はまだ（取り込む前に開いた）

        await handleNotesMessage({ type: 'notesOpenFile', filePath: e.cv }, e.fm, h.sender, h.platform);
        expect(h.posted.find((m) => m.type === 'updateData' && m.kind === 'canvas')).toMatchObject({ filePath: e.cv, imageBaseUri: 'https://img.test' + e.note });
        // 合成（外の削除が勝つ）で落ちた canvas を元の場所へ戻して書く。ツリーにも出す
        expect((e.fm.getStructure().items[e.F] as any).childIds).toEqual([e.mdId, e.cvId, e.outId]);
        expect(readNote(e.note).items[e.F].childIds).toEqual([e.mdId, e.cvId, e.outId]);
        const list = h.posted.filter((m) => m.type === 'notesFileListChanged').pop();
        expect(list.fileList.some((f: any) => f.id === e.cvId && f.kind === 'canvas')).toBe(true);

        // 編集の保存
        const c = readCanvas(e.cv);
        CM.addItem(c, 'sticky', { x: 0, y: 0, text: '消えない付箋' });
        await handleNotesMessage({ type: 'notesSaveCanvas', filePath: e.cv, content: CM.serializeCanvas(c) }, e.fm, h.sender, h.platform);
        expect(readCanvas(e.cv).items.map((it: any) => it.text)).toEqual(['消えない付箋']);
        // 画像の保存（note の images/ に置き、canvas からの相対パスを返す）
        h.posted.length = 0;
        await handleNotesMessage({ type: 'notesSaveCanvasImage', filePath: e.cv, requestId: 'img1', dataUrl: PNG_2x1, fileName: 'shot.png' }, e.fm, h.sender, h.platform);
        const saved = h.posted.find((m) => m.type === 'canvasImageSaved');
        expect(saved).toMatchObject({ filePath: e.cv, requestId: 'img1', src: 'images/shot.png' });
        expect(fs.existsSync(path.join(e.note, 'images', 'shot.png'))).toBe(true);
        expect(h.errors).toEqual([]);
    });

    test('AC-7: 外が台帳から外し、実体も一時的に無かった（同期の tmp + rename の途中に読み直した）canvas も、notesSaveCanvasImage・notesSaveCanvas で元の場所へ戻って保存される', async () => {
        const e = setupCanvasInFolder('compat-ensure-');
        const h = hostEnv(e.note);
        const restored: string[][] = [];
        e.fm.setCanvasRestoredListener((t) => { restored.push(t); });
        // 古い版が外した瞬間に、実体も同期の途中で無かった → 読み直しでは戻せない（実体が無い）
        fs.renameSync(e.cv, e.cv + '.tmp');
        oldFractalOpensNote(e.note);
        e.fm.invalidateStructureCache();
        expect(e.fm.getStructure().items[e.cvId]).toBeUndefined();
        fs.renameSync(e.cv + '.tmp', e.cv);   // 実体が戻った（watcher より先に保存が届く）
        expect(e.fm.isRegisteredCanvasPath(e.cv)).toBe(false);

        await handleNotesMessage({ type: 'notesSaveCanvasImage', filePath: e.cv, requestId: 'r1', dataUrl: PNG_2x1, fileName: 'pic.png' }, e.fm, h.sender, h.platform);
        expect(h.posted.find((m) => m.type === 'canvasImageSaved')).toMatchObject({ requestId: 'r1', src: 'images/pic.png' });
        expect(fs.existsSync(path.join(e.note, 'images', 'pic.png'))).toBe(true);
        // 台帳に戻る（外れる前の場所・色）。ツリーを描き直させる
        const s = e.fm.getStructure();
        expect((s.items[e.F] as any).childIds).toEqual([e.mdId, e.cvId, e.outId]);
        expect(s.items[e.cvId]).toMatchObject({ type: 'file', ext: 'canvas', title: 'ボード', color: 'red' });
        expect(readNote(e.note).items[e.F].childIds).toEqual([e.mdId, e.cvId, e.outId]);
        expect(h.posted.filter((m) => m.type === 'notesFileListChanged').pop().fileList.some((f: any) => f.id === e.cvId)).toBe(true);

        const c = readCanvas(e.cv);
        CM.addItem(c, 'image', { x: 0, y: 0, src: 'images/pic.png' });
        await handleNotesMessage({ type: 'notesSaveCanvas', filePath: e.cv, content: CM.serializeCanvas(c) }, e.fm, h.sender, h.platform);
        expect(readCanvas(e.cv).items[0]).toMatchObject({ type: 'image', src: 'images/pic.png' });
        await flush();
        expect(restored).toEqual([['ボード']]);
        expect(h.errors).toEqual([]);

        // 保存の口（saveCanvasFile）だけでも同じ: 台帳に無いが実体がある → 戻して書き、reregistered を返す
        oldFractalOpensNote(e.note);
        fs.renameSync(e.cv, e.cv + '.tmp');
        e.fm.invalidateStructureCache();
        e.fm.getStructure();
        fs.renameSync(e.cv + '.tmp', e.cv);
        CM.addItem(c, 'sticky', { x: 0, y: 200, text: '続き' });
        const r = e.fm.saveCanvasFile(e.cv, CM.serializeCanvas(c));
        expect(r).toMatchObject({ ok: true, reregistered: true });
        expect((e.fm.getStructure().items[e.F] as any).childIds).toEqual([e.mdId, e.cvId, e.outId]);
    });

    test('AC-7: 本当に受けない保存（canvas を消した後に届いた保存・画像）は黙って捨てずに知らせる（同じ canvas は続けて何度も出さない）。台帳に戻さない', async () => {
        const e = setupCanvasInFolder('compat-reject-');
        const h = hostEnv(e.note);
        const text = fs.readFileSync(e.cv, 'utf8');
        await e.fm.deleteFile(e.cv);
        expect(fs.existsSync(e.cv)).toBe(false);

        await handleNotesMessage({ type: 'notesSaveCanvas', filePath: e.cv, content: text }, e.fm, h.sender, h.platform);
        expect(fs.existsSync(e.cv)).toBe(false);            // 消した canvas を書き戻さない
        expect(e.fm.getStructure().items[e.cvId]).toBeUndefined();
        expect(h.errors.length).toBe(1);
        expect(h.errors[0]).toContain(path.basename(e.cv));
        // 編集のたびに届く保存で通知を重ねない
        await handleNotesMessage({ type: 'notesSaveCanvas', filePath: e.cv, content: text }, e.fm, h.sender, h.platform);
        expect(h.errors.length).toBe(1);
        // 画像: webview へは error（canvas の画面が「画像を保存できませんでした」を出す）。画像も書かない
        await handleNotesMessage({ type: 'notesSaveCanvasImage', filePath: e.cv, requestId: 'x', dataUrl: PNG_2x1, fileName: 'no.png' }, e.fm, h.sender, h.platform);
        expect(h.posted.find((m) => m.type === 'canvasImageSaved')).toMatchObject({ requestId: 'x', error: 'not-registered' });
        expect(fs.existsSync(path.join(e.note, 'images', 'no.png'))).toBe(false);
        // note の外・サブフォルダの .canvas は実体があっても台帳に入れない
        const outside = path.join(tmp('compat-outside-'), 'x.canvas');
        put(outside, text);
        expect(e.fm.ensureCanvasRegistered(outside)).toBeNull();
        put(path.join(e.note, 'sub', 'y.canvas'), text);
        expect(e.fm.ensureCanvasRegistered(path.join(e.note, 'sub', 'y.canvas'))).toBeNull();
        expect(e.fm.getStructure().items.y).toBeUndefined();
    });
});

// ═══════════════════════════════════════════════════════════════════════════
// C. 作る場所: キャンバスは .out・md と同じ場所に入る（AC-5）
// ═══════════════════════════════════════════════════════════════════════════

/** ツリーの新規の口（webview の notes-file-panel.js が bridge に渡す引数）ごとの場所 */
const CREATE_SITES = [
    { name: 'ヘッダーの「+」', parentId: null, afterId: null },
    { name: 'root の .out の行の右クリック', parentId: null, afterId: 'o0' },
    { name: 'フォルダの中の md の行の右クリック', parentId: 'F', afterId: 'm1' },
    { name: 'フォルダの中の canvas の行の右クリック', parentId: 'F', afterId: 'c1' },
    { name: 'フォルダの右クリック', parentId: 'F', afterId: null },
] as const;
const CREATE_KINDS = [
    { kind: 'out', type: 'notesCreateFile' },
    { kind: 'md', type: 'notesCreateMarkdownFile' },
    { kind: 'canvas', type: 'notesCreateCanvasFile' },
] as const;

/** root: [o0, F(m1, c1, o1), o2] の note を作る（中身は正典で作る） */
function setupCreateFixture(): string {
    const note = tmp('compat-create-');
    for (const id of ['o0', 'o1', 'o2']) { put(path.join(note, `${id}.out`), JSON.stringify(outDoc(id))); }
    put(path.join(note, 'm1.md'), '# m1\n');
    put(path.join(note, 'c1.canvas'), CM.serializeCanvas(CM.createCanvas({ id: 'c1', title: 'c1' })));
    writeNote(note, {
        version: 1, rootIds: ['o0', 'F', 'o2'],
        items: {
            o0: { type: 'file', id: 'o0', title: 'o0' }, o1: { type: 'file', id: 'o1', title: 'o1' }, o2: { type: 'file', id: 'o2', title: 'o2' },
            m1: { type: 'file', id: 'm1', title: 'm1', ext: 'md' }, c1: { type: 'file', id: 'c1', title: 'c1', ext: 'canvas' },
            F: { type: 'folder', id: 'F', title: 'F', childIds: ['m1', 'c1', 'o1'], collapsed: false },
        },
    });
    return note;
}

test.describe('AC-5 作る場所: キャンバスは .out・md と同じ場所に入る', () => {
    test('AC-5: host — 同じ parentId / afterId なら notesCreateCanvasFile は notesCreateFile・notesCreateMarkdownFile と同じ場所（親・位置）に入り、作った後も動かない', async () => {
        const expected: Record<string, { parentId: string | null; index: number }> = {
            'ヘッダーの「+」': { parentId: null, index: 0 },
            'root の .out の行の右クリック': { parentId: null, index: 1 },
            'フォルダの中の md の行の右クリック': { parentId: 'F', index: 1 },
            'フォルダの中の canvas の行の右クリック': { parentId: 'F', index: 2 },
            'フォルダの右クリック': { parentId: 'F', index: 0 },
        };
        for (const site of CREATE_SITES) {
            const got: Record<string, unknown> = {};
            for (const k of CREATE_KINDS) {
                const note = setupCreateFixture();
                const fm = new NotesFileManager(note);
                fm.loadStructure();
                const h = hostEnv(note);
                const before = new Set(Object.keys(fm.getStructure().items));
                await handleNotesMessage({ type: k.type, title: '新しい ' + k.kind, parentId: site.parentId, afterId: site.afterId }, fm, h.sender, h.platform);
                const id = Object.keys(fm.getStructure().items).find((x) => !before.has(x))!;
                expect(fm.getStructure().items[id], `${site.name} / ${k.kind}`).toMatchObject({ type: 'file', ...(k.kind === 'out' ? {} : { ext: k.kind }) });
                got[k.kind] = placeOf(fm.getStructure(), id);
                // outline.note（disk）でも同じ場所。開き直し（読み直し）でも末尾へ動かない
                expect(placeOf(readNote(note), id), `${site.name} / ${k.kind} disk`).toEqual(got[k.kind]);
                expect(placeOf(new NotesFileManager(note).loadStructure(), id), `${site.name} / ${k.kind} reload`).toEqual(got[k.kind]);
            }
            expect(got, site.name).toEqual({ out: expected[site.name], md: expected[site.name], canvas: expected[site.name] });
        }
    });

    test('AC-5: webview — ツリーの「+」・行の右クリック「ここに新規」・フォルダの右クリックで、キャンバスも .out・md と同じ parentId / afterId を host に渡す', async ({ page }) => {
        await mountPanel(page, {
            fileList: [
                { id: 'o0', filePath: '/n/o0.out', title: 'o0', kind: 'out' },
                { id: 'o1', filePath: '/n/o1.out', title: 'o1', kind: 'out' },
                { id: 'o2', filePath: '/n/o2.out', title: 'o2', kind: 'out' },
                { id: 'm1', filePath: '/n/m1.md', title: 'm1', kind: 'md' },
                { id: 'c1', filePath: '/n/c1.canvas', title: 'c1', kind: 'canvas' },
            ],
            structure: {
                version: 1, rootIds: ['o0', 'F', 'o2'],
                items: {
                    o0: { type: 'file', id: 'o0', title: 'o0' }, o1: { type: 'file', id: 'o1', title: 'o1' }, o2: { type: 'file', id: 'o2', title: 'o2' },
                    m1: { type: 'file', id: 'm1', title: 'm1', ext: 'md' }, c1: { type: 'file', id: 'c1', title: 'c1', ext: 'canvas' },
                    F: { type: 'folder', id: 'F', title: 'F', childIds: ['m1', 'c1', 'o1'], collapsed: false },
                },
            },
        });
        const HEADER = { out: '#filePanelAdd', md: '#filePanelAddMarkdown', canvas: '#filePanelAddCanvas' } as const;
        const MENU = { out: 'New Outline here', md: 'New Markdown here', canvas: 'New Canvas here' } as const;
        const BRIDGE = { out: 'createFile', md: 'createMarkdownFile', canvas: 'createCanvasFile' } as const;
        const ROWS = [
            { name: 'root の .out の行', sel: '#notesFileList [data-item-id="o0"]' },
            { name: 'フォルダの中の md の行', sel: '#notesFileList [data-item-id="m1"]' },
            { name: 'フォルダの中の canvas の行', sel: '#notesFileList [data-item-id="c1"]' },
            { name: 'フォルダ', sel: '#notesFileList [data-folder-id="F"] > .file-panel-folder-header' },
        ];
        /** 新規の入力行に名前を入れて確定し、bridge に渡った引数を返す */
        async function confirmName(kind: 'out' | 'md' | 'canvas'): Promise<any> {
            const input = page.locator('#notesFileList input.file-panel-rename-input');
            await expect(input).toBeVisible();
            await input.fill('新しい ' + kind);
            await input.press('Enter');
            const calls = await page.evaluate(() => (window as any).__calls.splice(0));
            expect(calls.map((c: any) => c.type)).toEqual([BRIDGE[kind]]);
            return calls[0].args;
        }
        const sent: Record<string, Record<string, unknown>> = {};
        for (const kind of ['out', 'md', 'canvas'] as const) {
            await page.locator(HEADER[kind]).click();
            (sent['ヘッダーの「+」'] ||= {})[kind] = await confirmName(kind);
            for (const row of ROWS) {
                await page.locator(row.sel).click({ button: 'right' });
                await page.locator('.file-panel-context-menu .file-panel-context-item', { hasText: MENU[kind] }).click();
                (sent[row.name] ||= {})[kind] = await confirmName(kind);
            }
        }
        expect(sent).toEqual({
            'ヘッダーの「+」': { out: ['新しい out', null, null], md: ['新しい md', null, null], canvas: ['新しい canvas', null, null] },
            'root の .out の行': { out: ['新しい out', null, 'o0'], md: ['新しい md', null, 'o0'], canvas: ['新しい canvas', null, 'o0'] },
            'フォルダの中の md の行': { out: ['新しい out', 'F', 'm1'], md: ['新しい md', 'F', 'm1'], canvas: ['新しい canvas', 'F', 'm1'] },
            'フォルダの中の canvas の行': { out: ['新しい out', 'F', 'c1'], md: ['新しい md', 'F', 'c1'], canvas: ['新しい canvas', 'F', 'c1'] },
            'フォルダ': { out: ['新しい out', 'F', null], md: ['新しい md', 'F', null], canvas: ['新しい canvas', 'F', null] },
        });
    });
});

// ─── webview のツリーだけを本物の notes-file-panel.js で出す（bridge は呼ばれたものを記録する） ───

const PANEL_JS = fs.readFileSync(path.join(ROOT, 'src/shared/notes-file-panel.js'), 'utf8');
const MENU_PLACEMENT_JS = fs.readFileSync(path.join(ROOT, 'src/shared/menu-placement.js'), 'utf8');
const BATCH_PAYLOAD_JS = fs.readFileSync(path.join(ROOT, 'src/shared/batch-payload.js'), 'utf8');
// eslint-disable-next-line @typescript-eslint/no-var-requires
const PANEL = require('../../src/shared/notes-body-html.js').generateNotesFilePanelHtml({ collapsed: false, messages: {} });

async function mountPanel(page: Page, data: { fileList: any[]; structure: any }): Promise<void> {
    await page.goto('about:blank');
    await page.setContent('<!DOCTYPE html><html><head><meta charset="utf-8"><style>' + PANEL.css + '</style></head><body>' + PANEL.html + '</body></html>');
    await page.evaluate(() => {
        const w = window as any;
        w.__outlinerMessages = {};
        w.__calls = [];
        const rec = (type: string) => function () {
            // eslint-disable-next-line prefer-rest-params
            const args = Array.prototype.slice.call(arguments);
            w.__calls.push({ type, args });
            if (type === 'onSearchStart') { w.__onSearchStart = args[0]; }
        };
        // 本物の bridge（notes-host-bridge.js）にあるメソッドだけを明示する（Proxy の fake は使わない — 呼び忘れを見逃す）
        w.__bridge = {
            createFile: rec('createFile'), createMarkdownFile: rec('createMarkdownFile'), createCanvasFile: rec('createCanvasFile'),
            createFolder: rec('createFolder'), openFile: rec('openFile'), onSearchStart: rec('onSearchStart'),
            onSearchPartial: rec('onSearchPartial'), onSearchEnd: rec('onSearchEnd'), search: rec('search'),
        };
    });
    await page.addScriptTag({ content: MENU_PLACEMENT_JS });
    await page.addScriptTag({ content: BATCH_PAYLOAD_JS });
    await page.addScriptTag({ content: PANEL_JS });
    await page.evaluate((d) => {
        const w = window as any;
        w.notesFilePanel.init(w.__bridge, d.fileList, null, d.structure, null, 'MyNote');
        w.__calls = [];
    }, data);
}

// ─── MCP（bundle を子プロセスで起動して JSON-RPC で話す — canvas-mcp.spec.ts と同じ経路） ───

class McpClient {
    private proc: ChildProcessWithoutNullStreams;
    private buf = '';
    private nextId = 1;
    private waiting = new Map<number, (msg: any) => void>();
    constructor(trashDir: string) {
        this.proc = spawn(process.execPath, [SERVER], { stdio: ['pipe', 'pipe', 'pipe'], env: { ...process.env, FRACTAL_TRASH_DIR: trashDir } });
        this.proc.stdout.setEncoding('utf-8');
        this.proc.stdout.on('data', (chunk: string) => {
            this.buf += chunk;
            let nl: number;
            while ((nl = this.buf.indexOf('\n')) >= 0) {
                const line = this.buf.slice(0, nl);
                this.buf = this.buf.slice(nl + 1);
                const msg = JSON.parse(line);
                const cb = this.waiting.get(msg.id);
                if (cb) { this.waiting.delete(msg.id); cb(msg); }
            }
        });
    }
    request(method: string, params?: object): Promise<any> {
        const id = this.nextId++;
        return new Promise((resolve) => {
            this.waiting.set(id, resolve);
            this.proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
        });
    }
    async init() {
        await this.request('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '0' } });
        this.proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
    }
    async call(name: string, args: object = {}): Promise<{ isError: boolean; json: any; text: string }> {
        const r = await this.request('tools/call', { name, arguments: args });
        if (r.error) { return { isError: true, json: null, text: String(r.error.message) }; }
        const text = (r.result.content || []).map((x: any) => x.text).join('\n');
        let json: any = null;
        try { json = JSON.parse(text); } catch { /* text */ }
        return { isError: !!r.result.isError, json, text };
    }
    async ok(name: string, args: object = {}): Promise<any> {
        const r = await this.call(name, args);
        expect(r.isError, `${name} ${JSON.stringify(args)} → ${r.text}`).toBe(false);
        return r.json;
    }
    close() { this.proc.stdin.end(); this.proc.kill(); }
}
