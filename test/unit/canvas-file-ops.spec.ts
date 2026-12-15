/**
 * canvas-file-ops.spec.ts — host のキャンバスのファイル操作（spec 20261201-1713-canvas D3 / D5 / D6）
 *
 * AC-7: canvas を別の note へ移動・複製すると画像も運ばれ（同じ名前があれば空いた名前にして src を書き換える —
 *       L-20261124-same-name-copy-overwrites-dest）、削除すると画像も消える。
 * あわせて: 台帳（outline.note の ext:'canvas'）との同期・保存の検査（壊れた JSON を上書きしない）・
 *       Clean Unused Files が canvas の画像を消さないこと・ツリーの複数選択 / clipboard が 1 件と同じ経路を通ること（L-20261105）。
 * AC-7（検索）: 付箋などの文字が検索で当たる — host の searchFilesStreaming の canvas の段・結果のクリックで canvas が開き、
 *       当たった item を選んで真ん中に出す（notesJumpToNode → focusItemId）・検索パネルの Canvas セクション・CLI（MCP の
 *       fractal_search）が同じ canvas・同じ item に当たる。
 * AC-7（取り込み）: note の外の .canvas（linkedfd・Finder / エクスプローラーの D&D）は .md と同じく canvas の項目になる
 *       （画像も運ぶ・リンクカードの先は運ばない・元は触らない — L-20261027-linkedfd-dnd-deleted-source）。
 *
 * 正典を直接呼ぶ（UI の Move to Other Note / Duplicate / Delete と MCP が呼ぶのと同じ関数 — L-20261027-mcp-mirror-drift）。
 */
import { test, expect } from '@playwright/test';
import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { pathToFileURL } from 'url';
import type { NotesFileManager as NotesFileManagerT } from '../../src/shared/notes-file-manager';

/**
 * host の本物の関数を読む（mock は vscode だけ — notes-message-handler は通知のために vscode を読む）。
 * 同じ module instance から読む（NotesFileManager.trashImpl を共有するため）。
 */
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
            ops: require('../../src/shared/notes-ops-core'),
            cleanup: require('../../src/shared/cleanup-core'),
            mh: require('../../src/shared/notes-message-handler'),
        };
    } finally { Module._load = o; }
}
const H = loadHost();
const NotesFileManager: typeof NotesFileManagerT = H.NotesFileManager;
const { duplicateTreeItemEntity } = H.ops;
const { scanSingleNoteCore } = H.cleanup;
const { normalizeTreeBatchItems, normalizeTreeClipItems, pasteTreeClipIntoTree, pasteTreeClipIntoEditor, handleNotesMessage } = H.mh;

// eslint-disable-next-line @typescript-eslint/no-var-requires
const CM = require('../../src/shared/canvas-model.js');

const PNG_A = Buffer.from('89504e470d0a1a0a-A', 'utf8');
const PNG_B = Buffer.from('89504e470d0a1a0a-B', 'utf8');
const PNG_OTHER = Buffer.from('89504e470d0a1a0a-OTHER', 'utf8');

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
function readCanvas(p: string): any { return JSON.parse(fs.readFileSync(p, 'utf8')); }

let prevTrash: typeof NotesFileManager.trashImpl = null;
const trashed: string[] = [];
test.beforeEach(() => {
    prevTrash = NotesFileManager.trashImpl;
    trashed.length = 0;
    // OS のゴミ箱の代わり（消したパスを記録する）
    NotesFileManager.trashImpl = async (abs: string, opts: { recursive: boolean }) => {
        trashed.push(abs);
        fs.rmSync(abs, { recursive: opts.recursive, force: true });
    };
});
test.afterEach(() => { NotesFileManager.trashImpl = prevTrash; });
test.afterAll(() => { for (const d of dirs) { try { fs.rmSync(d, { recursive: true, force: true }); } catch { /* noop */ } } });

/**
 * note を作り、画像 2 枚（images/a.png・images/b.png）と付箋・リンクカードを持つ canvas を 1 枚置く。
 * 中身は正典 canvas-model で作る（L-20261109-new-out-node-format）。
 */
function setupNoteWithCanvas(prefix: string, title = 'ボード'): { note: string; fm: NotesFileManagerT; id: string; fp: string } {
    const note = tmp(prefix);
    const fm = new NotesFileManager(note);
    fm.loadStructure();
    const fp = fm.createCanvasFile(title, null, null);
    const id = path.basename(fp, '.canvas');
    put(path.join(note, 'images', 'a.png'), PNG_A);
    put(path.join(note, 'images', 'b.png'), PNG_B);
    const c = readCanvas(fp);
    CM.addItem(c, 'sticky', { x: 0, y: 0, text: '付箋の文字' });
    CM.addItem(c, 'image', { x: 200, y: 0, src: 'images/a.png' });
    CM.addItem(c, 'image', { x: 400, y: 0, src: 'images/b.png' });
    CM.addItem(c, 'image', { x: 600, y: 0, src: 'images/a.png' });   // 同じ画像を 2 回置いても 1 回だけ運ぶ
    CM.addItem(c, 'link', { x: 0, y: 300, link: 'fractal://note/x/md/m1' });
    const r = fm.saveCanvasFile(fp, CM.serializeCanvas(c));
    expect(r.ok).toBe(true);
    return { note, fm, id, fp };
}

function imageSrcs(canvas: any): string[] {
    return canvas.items.filter((it: any) => it.type === 'image').map((it: any) => it.src);
}

test.describe('AC-7 host: canvas のファイル操作', () => {
    test('AC-7: 別の note へ移動すると画像も運び、同じ名前があれば空いた名前にして src を書き換える。元の canvas と画像は消える', async () => {
        const src = setupNoteWithCanvas('canvas-mv-src-');
        const dst = tmp('canvas-mv-dst-');
        // 移動先にもう a.png がある（中身は別物）— 上書きしない
        put(path.join(dst, 'images', 'a.png'), PNG_OTHER);
        new NotesFileManager(dst).loadStructure();

        const newId = await src.fm.moveFileItemToOtherNote(src.id, dst);
        expect(newId).toBeTruthy();

        // 移動先: canvas（台帳は ext:'canvas'・先頭）と画像
        const dstFp = path.join(dst, `${newId}.canvas`);
        const moved = readCanvas(dstFp);
        expect(moved.id).toBe(newId);
        expect(moved.title).toBe('ボード');
        const srcs = imageSrcs(moved);
        expect(srcs[0]).toBe('images/a-1.png');
        expect(srcs[1]).toBe('images/b.png');
        expect(srcs[2]).toBe('images/a-1.png');
        expect(fs.readFileSync(path.join(dst, 'images', 'a.png'))).toEqual(PNG_OTHER);   // 前からあった a.png はそのまま
        expect(fs.readFileSync(path.join(dst, 'images', 'a-1.png'))).toEqual(PNG_A);
        expect(fs.readFileSync(path.join(dst, 'images', 'b.png'))).toEqual(PNG_B);
        // リンクカードの先は運ばない（L-20261124-nav-links-are-not-assets）— link はそのまま
        expect(moved.items.find((it: any) => it.type === 'link').link).toBe('fractal://note/x/md/m1');
        const dstFm = new NotesFileManager(dst);
        const dstStructure = dstFm.getStructure();
        expect(dstStructure.items[newId!]).toMatchObject({ type: 'file', ext: 'canvas', title: 'ボード' });
        expect(dstStructure.rootIds[0]).toBe(newId);
        expect(dstFm.listFiles().find((f) => f.id === newId)).toMatchObject({ kind: 'canvas', filePath: dstFp });

        // 元: canvas・画像・台帳の項目が消える
        expect(fs.existsSync(src.fp)).toBe(false);
        expect(fs.existsSync(path.join(src.note, 'images', 'a.png'))).toBe(false);
        expect(fs.existsSync(path.join(src.note, 'images', 'b.png'))).toBe(false);
        expect(src.fm.getStructure().items[src.id]).toBeUndefined();
    });

    test('AC-7: 移動しても、元の note のほかの item（md・ほかの canvas）が使う画像は元に残す', async () => {
        const src = setupNoteWithCanvas('canvas-mv-keep-');
        // ほかの canvas が b.png を、md が a.png を使っている
        const other = src.fm.createCanvasFile('別のボード', null, null);
        const oc = readCanvas(other);
        CM.addItem(oc, 'image', { x: 0, y: 0, src: 'images/b.png' });
        expect(src.fm.saveCanvasFile(other, CM.serializeCanvas(oc)).ok).toBe(true);
        const mdPath = src.fm.createMarkdownFile('メモ', null, null);
        fs.writeFileSync(mdPath, '# メモ\n\n![](images/a.png)\n');
        const dst = tmp('canvas-mv-keep-dst-');

        const newId = await src.fm.moveFileItemToOtherNote(src.id, dst);
        expect(newId).toBeTruthy();
        expect(fs.existsSync(path.join(dst, 'images', 'a.png'))).toBe(true);
        expect(fs.existsSync(path.join(dst, 'images', 'b.png'))).toBe(true);
        // 元にも残る（消すとほかの item の画像が切れる）
        expect(fs.readFileSync(path.join(src.note, 'images', 'a.png'))).toEqual(PNG_A);
        expect(fs.readFileSync(path.join(src.note, 'images', 'b.png'))).toEqual(PNG_B);
        expect(fs.existsSync(src.fp)).toBe(false);
    });

    test('AC-7: 別の note へ複製すると画像も運び（空いた名前 + src の書き換え）、元はそのまま残る', () => {
        const src = setupNoteWithCanvas('canvas-cp-src-');
        const before = fs.readFileSync(src.fp, 'utf8');
        const dst = tmp('canvas-cp-dst-');
        put(path.join(dst, 'images', 'b.png'), PNG_OTHER);
        const dstFm0 = new NotesFileManager(dst);
        dstFm0.loadStructure();
        // 移動先の台帳に同じ id があれば別の id にする
        const s0 = dstFm0.getStructure();
        s0.items[src.id] = { type: 'file', id: src.id, title: 'じゃま', ext: 'md' };
        s0.rootIds.push(src.id);
        dstFm0.saveStructure();
        fs.writeFileSync(path.join(dst, `${src.id}.md`), '# じゃま\n');

        const newId = src.fm.copyCanvasToOtherNote(src.id, dst);
        expect(newId).toBeTruthy();
        expect(newId).not.toBe(src.id);
        const copied = readCanvas(path.join(dst, `${newId}.canvas`));
        expect(copied.id).toBe(newId);
        expect(imageSrcs(copied)).toEqual(['images/a.png', 'images/b-1.png', 'images/a.png']);
        expect(fs.readFileSync(path.join(dst, 'images', 'b.png'))).toEqual(PNG_OTHER);
        expect(fs.readFileSync(path.join(dst, 'images', 'b-1.png'))).toEqual(PNG_B);
        expect(new NotesFileManager(dst).getStructure().items[newId!]).toMatchObject({ ext: 'canvas', title: 'ボード' });
        // 元は触らない
        expect(fs.readFileSync(src.fp, 'utf8')).toBe(before);
        expect(fs.existsSync(path.join(src.note, 'images', 'a.png'))).toBe(true);
        expect(src.fm.getStructure().items[src.id]).toBeTruthy();
    });

    test('AC-7: 同じ note の中の Duplicate も画像を複製して 1:1 で持つ（src は新しい名前を指す）', () => {
        const src = setupNoteWithCanvas('canvas-dup-');
        const newId = duplicateTreeItemEntity(src.fm, src.id);
        expect(newId).toBe(`${src.id}-1`);
        const dupFp = path.join(src.note, `${newId}.canvas`);
        const dup = readCanvas(dupFp);
        expect(dup.id).toBe(newId);
        expect(dup.title).toBe('ボード-1');
        expect(imageSrcs(dup)).toEqual(['images/a-1.png', 'images/b-1.png', 'images/a-1.png']);
        expect(fs.readFileSync(path.join(src.note, 'images', 'a-1.png'))).toEqual(PNG_A);
        // 台帳は元の直後
        const s = src.fm.getStructure();
        expect(s.items[newId!]).toMatchObject({ ext: 'canvas', title: 'ボード-1' });
        expect(s.rootIds.indexOf(newId!)).toBe(s.rootIds.indexOf(src.id) + 1);
        // 元の canvas は元の画像のまま
        expect(imageSrcs(readCanvas(src.fp))).toEqual(['images/a.png', 'images/b.png', 'images/a.png']);
    });

    test('AC-7: 削除すると canvas と画像を OS のゴミ箱へ移す（ほかの item が使う画像は残す）', async () => {
        const src = setupNoteWithCanvas('canvas-del-');
        const mdPath = src.fm.createMarkdownFile('メモ', null, null);
        fs.writeFileSync(mdPath, '# メモ\n\n![](images/b.png)\n');

        await src.fm.deleteFile(src.fp);
        expect(fs.existsSync(src.fp)).toBe(false);
        expect(fs.existsSync(path.join(src.note, 'images', 'a.png'))).toBe(false);
        expect(fs.existsSync(path.join(src.note, 'images', 'b.png'))).toBe(true);   // md が使う
        // ゴミ箱経由（完全削除しない）
        expect(trashed).toContain(src.fp);
        expect(trashed).toContain(path.join(src.note, 'images', 'a.png'));
        expect(src.fm.getStructure().items[src.id]).toBeUndefined();
        expect(src.fm.listFiles().some((f) => f.id === src.id)).toBe(false);
    });

    test('AC-7: 台帳との同期 — 孤児の .canvas は ext:canvas で足し、title は中身から。消えた canvas は外す', () => {
        const note = tmp('canvas-sync-');
        const c = CM.createCanvas({ id: 'orphan1', title: '外から置いた' });
        put(path.join(note, 'orphan1.canvas'), CM.serializeCanvas(c));
        put(path.join(note, 'broken.canvas'), '{ not json');
        const fm = new NotesFileManager(note);
        const s = fm.loadStructure();
        expect(s.items.orphan1).toMatchObject({ type: 'file', ext: 'canvas', title: '外から置いた' });
        expect(s.items.broken).toMatchObject({ type: 'file', ext: 'canvas', title: 'Untitled' });   // 壊れていても一覧には出す（開くと「開けません」）
        expect(fm.listFiles().filter((f) => f.kind === 'canvas').map((f) => f.id).sort()).toEqual(['broken', 'orphan1']);
        expect(fm.getFilePathById('orphan1')).toBe(path.join(note, 'orphan1.canvas'));

        fs.rmSync(path.join(note, 'orphan1.canvas'));
        const fm2 = new NotesFileManager(note);
        expect(fm2.loadStructure().items.orphan1).toBeUndefined();
    });

    test('AC-7: 保存は正典で検査し、壊れた中身・未知の version・壊れた disk は書かない。title は台帳へ同期', () => {
        const src = setupNoteWithCanvas('canvas-save-');
        const good = fs.readFileSync(src.fp, 'utf8');
        expect(src.fm.saveCanvasFile(src.fp, '{ broken').ok).toBe(false);
        expect(src.fm.saveCanvasFile(src.fp, '').ok).toBe(false);
        expect(src.fm.saveCanvasFile(src.fp, JSON.stringify({ version: 99, id: 'x', title: '', items: [], edges: [] })).ok).toBe(false);
        expect(fs.readFileSync(src.fp, 'utf8')).toBe(good);
        // 台帳に無い・note の外は書かない
        expect(src.fm.saveCanvasFile(path.join(src.note, 'nope.canvas'), good).reason).toBe('not_registered');
        // title の同期
        const c = readCanvas(src.fp);
        c.title = '新しい名前';
        const r = src.fm.saveCanvasFile(src.fp, CM.serializeCanvas(c));
        expect(r).toMatchObject({ ok: true, titleChanged: true });
        expect(src.fm.getStructure().items[src.id].title).toBe('新しい名前');
        // disk が外で壊れたら上書きしない（D6）
        fs.writeFileSync(src.fp, '{ broken on disk');
        expect(src.fm.saveCanvasFile(src.fp, CM.serializeCanvas(c))).toMatchObject({ ok: false, reason: 'disk_broken' });
        expect(fs.readFileSync(src.fp, 'utf8')).toBe('{ broken on disk');
    });

    test('AC-7: 外部変更の照合 — 自分の保存のはね返りは null、外で書き換えたら中身を返す', () => {
        const src = setupNoteWithCanvas('canvas-ext-');
        expect(src.fm.reconcileExternalCanvasChange(src.fp)).toBeNull();
        const c = readCanvas(src.fp);
        c.title = '外で変えた';
        const text = CM.serializeCanvas(c);
        fs.writeFileSync(src.fp, text);
        const r = src.fm.reconcileExternalCanvasChange(src.fp);
        expect(r).toMatchObject({ content: text, titleChanged: true });
        expect(src.fm.reconcileExternalCanvasChange(src.fp)).toBeNull();
    });

    test('AC-7: Clean Unused Files は canvas の画像を使用中と数える（消さない）', async () => {
        const src = setupNoteWithCanvas('canvas-cleanup-');
        put(path.join(src.note, 'images', 'unused.png'), PNG_OTHER);
        const cands = await scanSingleNoteCore(src.note);
        const orphanImages = cands.filter((c: any) => c.type === 'orphan-image').map((c: any) => path.basename(c.absPath));
        expect(orphanImages).toContain('unused.png');
        expect(orphanImages).not.toContain('a.png');
        expect(orphanImages).not.toContain('b.png');
    });

    test('AC-7: ツリーの複数選択 / clipboard — canvas の枝は 1 件の Duplicate と同じ経路、md / outliner へは md の項目と同じ規則で渡す', async () => {
        // ADRL-0125: 境界で 1 回だけ検証（canvas は判別可能 union の枝）
        expect(normalizeTreeBatchItems([{ kind: 'canvas', id: 'c1' }, { kind: 'bogus', id: 'x' }])).toEqual([{ kind: 'canvas', id: 'c1', filePath: null }]);
        expect(normalizeTreeClipItems([{ kind: 'canvas', id: 'c1', seq: 1 }, { kind: 'out', id: 'o1', seq: 0 }]).map((x: any) => x.kind)).toEqual(['out', 'canvas']);

        const src = setupNoteWithCanvas('canvas-clip-');
        const posted: any[] = [];
        const sender = { postMessage: (m: unknown) => { posted.push(m); } };
        const deps = { confirmLarge: async () => true, notifyLimitExceeded: () => { /* noop */ }, notifyOutcome: () => { /* noop */ } };
        // cmd+c → ツリーへ貼る = 1 件ずつ Duplicate（右クリックの Duplicate と同じ関数）してから並べる
        const r = await pasteTreeClipIntoTree(src.fm, sender, [{ kind: 'canvas', id: src.id }], true, null, 0, deps as any);
        expect(r.outcome.succeeded).toBe(1);
        const dupId = `${src.id}-1`;
        expect(src.fm.getStructure().rootIds[0]).toBe(dupId);
        expect(imageSrcs(readCanvas(path.join(src.note, `${dupId}.canvas`)))).toEqual(['images/a-1.png', 'images/b-1.png', 'images/a-1.png']);
        // spec 20261208-1235-canvas-as-attachment D8（この版で変えた決まり — 以前は kind_unsupported で外していた）: md editor / outliner へも
        // md の項目と同じ規則で渡す。cmd+c（複製）は先に Duplicate した写しを 1 件の転送（D&D と同じ関数）へ渡す
        const handed: any[] = [];
        const r2 = await pasteTreeClipIntoEditor(src.fm, sender, [{ kind: 'canvas', id: src.id }], true, null, false, (item: any) => { handed.push(item); return true; }, deps as any);
        expect(handed.length).toBe(1);
        expect(handed[0].kind).toBe('canvas');
        expect(handed[0].id).not.toBe(src.id);   // 写し（元はツリーに残る）
        expect(r2.outcome.succeeded).toBe(1);
        expect(src.fm.getStructure().items[src.id]).toBeTruthy();
    });

    test('AC-7: Notes の message — 作成・開く・保存が .canvas に届き、webview へは kind canvas の updateData', async () => {
        const note = tmp('canvas-msg-');
        const fm = new NotesFileManager(note);
        fm.loadStructure();
        const posted: any[] = [];
        const sender = { postMessage: (m: unknown) => { posted.push(m); } };
        const platform: any = { openExternalLink: () => { /* noop */ }, savePanelCollapsed: () => { /* noop */ }, getAllNoteFolders: () => [note] };
        await handleNotesMessage({ type: 'notesCreateCanvasFile', title: '新しいボード' }, fm, sender, platform);
        const upd = posted.find((m) => m.type === 'updateData');
        expect(upd).toMatchObject({ kind: 'canvas', title: '新しいボード' });
        expect(typeof upd.content).toBe('string');
        expect(upd.filePath.endsWith('.canvas')).toBe(true);
        expect(fm.getCurrentFilePath()).toBe(upd.filePath);
        expect(posted.find((m) => m.type === 'notesFileListChanged').fileList.some((f: any) => f.kind === 'canvas' && f.title === '新しいボード')).toBe(true);

        // 開いている canvas に outliner の古い syncData が来ても上書きしない
        await handleNotesMessage({ type: 'syncData', content: '{"rootIds":[],"nodes":{}}', fileChangeId: fm.getFileChangeId() }, fm, sender, platform);
        fm.flushSave();
        expect(readCanvas(upd.filePath).version).toBe(1);

        const c = readCanvas(upd.filePath);
        CM.addItem(c, 'sticky', { x: 1, y: 2, text: 'メモ' });
        await handleNotesMessage({ type: 'notesSaveCanvas', filePath: upd.filePath, content: CM.serializeCanvas(c) }, fm, sender, platform);
        expect(readCanvas(upd.filePath).items[0]).toMatchObject({ type: 'sticky', text: 'メモ' });
    });

    // ── レビューの指摘の回帰（壊れた canvas・添付・外の変更を消さない） ──

    test('AC-7: 壊れた JSON・未知の version の canvas が使う画像は、ほかの canvas を消す / 動かす / Clean Unused Files でも消さない', async () => {
        const src = setupNoteWithCanvas('canvas-broken-share-');
        put(path.join(src.note, 'images', 'shared.png'), PNG_OTHER);
        // A（setup の canvas）も shared.png を使う
        const a = readCanvas(src.fp);
        CM.addItem(a, 'image', { x: 0, y: 600, src: 'images/shared.png' });
        expect(src.fm.saveCanvasFile(src.fp, CM.serializeCanvas(a)).ok).toBe(true);
        // B: 壊れた JSON（開けない — D6）。C: 未知の version（読み取り専用 — D9。画像の欄は今の形ではない）
        put(path.join(src.note, 'broken.canvas'), '{ "version": 1, "items": [ {"id":"i1","type":"image","src":"images/shared.png"} ');
        put(path.join(src.note, 'images', 'future.png'), PNG_OTHER);
        put(path.join(src.note, 'future.canvas'), JSON.stringify({ version: 99, items: [{ id: 'h', type: 'hologram', media: { src: 'images/future.png' } }] }));

        // files/ の画像（画像と添付の両方の一覧に出る）を使う canvas もある（読める canvas と壊れた canvas）
        put(path.join(src.note, 'files', 'pic.png'), PNG_OTHER);
        put(path.join(src.note, 'files', 'pic2.png'), PNG_OTHER);
        put(path.join(src.note, 'files', 'unused.bin'), PNG_OTHER);
        put(path.join(src.note, 'd.canvas'), CM.serializeCanvas(Object.assign(CM.createCanvas({ id: 'd' }), { items: [CM.createItem('image', { id: 'p', src: 'files/pic.png' })] })));
        put(path.join(src.note, 'broken2.canvas'), '{ "version": 1, "items": [ {"type":"image","src":"files/pic2.png"');
        const fm = new NotesFileManager(src.note);
        fm.loadStructure();

        // Clean Unused Files（spec 20261207-1323-cleanup-reference-safety D4）: 壊れた（書きかけかもしれない — 中の参照が欠けているかも
        // しれない）canvas がある note は、候補を 1 つも出さない（理由 canvas-unreadable）
        const scanBroken = await H.cleanup.scanNoteCleanup(src.note);
        expect(scanBroken.candidates).toEqual([]);
        expect(scanBroken.skipped.map((s: any) => s.kind)).toContain('canvas-unreadable');
        // 壊れた canvas を外した写し: 未知の version の canvas の画像（"src" 以外の欄の中も）と、読める canvas が使う files/ の画像は
        // 使用中（files/ の画像は orphan-file でもない）。使っていないものは候補
        const copy = tmp('canvas-broken-share-copy-');
        fs.cpSync(src.note, copy, { recursive: true });
        fs.unlinkSync(path.join(copy, 'broken.canvas'));
        fs.unlinkSync(path.join(copy, 'broken2.canvas'));
        const cands = await scanSingleNoteCore(copy);
        const orphans = cands.filter((c: any) => c.type === 'orphan-image').map((c: any) => path.basename(c.absPath));
        expect(orphans).not.toContain('shared.png');
        expect(orphans).not.toContain('future.png');
        const orphanFiles = cands.filter((c: any) => c.type === 'orphan-file').map((c: any) => path.basename(c.absPath));
        expect(orphanFiles).not.toContain('pic.png');
        expect(orphanFiles).toContain('unused.bin');

        // A を消しても shared.png は残る（B が使う）。spec 20261207-1323-cleanup-reference-safety D4（CV-2 の直し方 (4)）: 壊れた canvas が
        // ある note では、A だけが使う b.png も残す（壊れた canvas の中の参照が欠けているかもしれない — 数えきれない）。canvas 本体はゴミ箱へ
        const report = await fm.deleteFile(src.fp);
        expect(fs.existsSync(src.fp)).toBe(false);
        expect(fs.existsSync(path.join(src.note, 'images', 'shared.png'))).toBe(true);
        expect(fs.existsSync(path.join(src.note, 'images', 'b.png'))).toBe(true);
        expect(fs.existsSync(path.join(src.note, 'images', 'future.png'))).toBe(true);
        expect(report.problems.map((p: any) => p.kind)).toContain('canvas-unreadable');
        // 壊れた canvas を外した写しで A を消すと、A だけが使う画像（b.png と、写しでは A だけが使う shared.png）はゴミ箱へ、
        // 未知の version の canvas が（"src" 以外の欄の中で）使う future.png は残る
        const fmCopy = new NotesFileManager(copy);
        fmCopy.loadStructure();
        const r2 = await fmCopy.deleteFile(path.join(copy, path.basename(src.fp)));
        expect(r2.problems).toEqual([]);
        expect(fs.existsSync(path.join(copy, 'images', 'b.png'))).toBe(false);
        expect(fs.existsSync(path.join(copy, 'images', 'shared.png'))).toBe(false);
        expect(fs.existsSync(path.join(copy, 'images', 'future.png')), '未知の version の canvas が使う画像').toBe(true);
    });

    test('AC-7: canvas を消しても、canvas の画像の src が指すツリーの添付（files/）は消さない', async () => {
        const src = setupNoteWithCanvas('canvas-del-attach-');
        const attId = src.fm.registerTreeFile('diagram.png', 'diagram.png', null, 0, PNG_OTHER);
        const c = readCanvas(src.fp);
        CM.addItem(c, 'image', { x: 0, y: 600, src: 'files/diagram.png' });
        expect(src.fm.saveCanvasFile(src.fp, CM.serializeCanvas(c)).ok).toBe(true);

        await src.fm.deleteFile(src.fp);
        expect(fs.existsSync(src.fp)).toBe(false);
        expect(fs.readFileSync(path.join(src.note, 'files', 'diagram.png'))).toEqual(PNG_OTHER);
        expect(trashed).not.toContain(path.join(src.note, 'files', 'diagram.png'));
        const fm2 = new NotesFileManager(src.note);
        expect(fm2.loadStructure().items[attId]).toMatchObject({ type: 'file', ext: 'file', filename: 'diagram.png' });
        // 添付ではない canvas だけの画像は今までどおり消える
        expect(fs.existsSync(path.join(src.note, 'images', 'a.png'))).toBe(false);
    });

    test('AC-7: 壊れた JSON・未知の version の canvas は別の note へ移動しない（元も画像もそのまま。複製は許す）', async () => {
        const src = setupNoteWithCanvas('canvas-mv-broken-');
        const dst = tmp('canvas-mv-broken-dst-');
        new NotesFileManager(dst).loadStructure();
        const brokenText = '{ "version": 1, "items": [ {"id":"i1","type":"image","src":"images/a.png"} ';
        fs.writeFileSync(src.fp, brokenText);
        expect(await src.fm.moveFileItemToOtherNote(src.id, dst)).toBeNull();
        expect(fs.readFileSync(src.fp, 'utf8')).toBe(brokenText);
        expect(fs.existsSync(path.join(src.note, 'images', 'a.png'))).toBe(true);
        expect(src.fm.getStructure().items[src.id]).toBeTruthy();
        expect(fs.readdirSync(dst).filter((f) => f.endsWith('.canvas'))).toEqual([]);

        const futureText = JSON.stringify({ version: 99, id: src.id, items: [{ id: 'h', type: 'hologram', media: { src: 'images/b.png' } }] });
        fs.writeFileSync(src.fp, futureText);
        expect(await src.fm.moveFileItemToOtherNote(src.id, dst)).toBeNull();
        expect(fs.readFileSync(src.fp, 'utf8')).toBe(futureText);
        expect(fs.existsSync(path.join(src.note, 'images', 'b.png'))).toBe(true);

        // 複製（元を残す）は今までどおりできる
        expect(src.fm.copyCanvasToOtherNote(src.id, dst)).toBeTruthy();
        expect(fs.readFileSync(src.fp, 'utf8')).toBe(futureText);
    });

    // spec 20261215-1541-mcp-canvas-write D4 で改めた（前の期待: 書かずに webview を disk の中身で読み直させ、「最後の編集は保存しなかった」を知らせる。
    // 今は正典 canvas-merge で混ぜて書き、webview にも混ぜた中身を送る — 混ぜられないときだけ前の扱い: canvas-external-merge-host.spec.ts MCW-AC-3）
    test('AC-7: 保存の楽観ロック — 外が先に書いた中身・古い中身を元にした編集は、正典で混ぜて書き（どちらの変更も消さない）、webview にも混ぜた中身を送る（読み直して最後の編集を捨てない — spec 20261215-1541 D4）', async () => {
        const note = tmp('canvas-lock-');
        const fm = new NotesFileManager(note);
        fm.loadStructure();
        const posted: any[] = [];
        const sender = { postMessage: (m: unknown) => { posted.push(JSON.parse(JSON.stringify(m))); } };
        const infos: string[] = [];
        const platform: any = { openExternalLink: () => { /* noop */ }, savePanelCollapsed: () => { /* noop */ }, getAllNoteFolders: () => [note], showInformationMessage: (t: string) => infos.push(t) };
        await handleNotesMessage({ type: 'notesCreateCanvasFile', title: 'ボード' }, fm, sender, platform);
        const fp: string = posted.find((m) => m.type === 'updateData').filePath;
        const v0: string = fs.readFileSync(fp, 'utf8');   // webview が開いた中身（= ledger）
        const ids = (t: string) => JSON.parse(t).items.map((it: any) => `${it.id}:${it.text}`).sort();

        // (1) 外（MCP の rename・別の画面・同期）が書いた。watcher はまだ取り込んでいない
        const v1c = JSON.parse(v0); v1c.title = '外で変えた'; v1c.items = [{ id: 'x', type: 'sticky', x: 0, y: 0, w: 100, h: 80, text: '外の付箋', color: 'yellow' }];
        const v1 = CM.serializeCanvas(CM.parseCanvas(JSON.stringify(v1c)).canvas);
        fs.writeFileSync(fp, v1);
        // webview は v0 を元に編集して送る
        const mine = JSON.parse(v0); mine.items = [{ id: 'm', type: 'sticky', x: 5, y: 5, w: 100, h: 80, text: '画面の編集', color: 'yellow' }];
        const mineText = CM.serializeCanvas(CM.parseCanvas(JSON.stringify(mine)).canvas);
        posted.length = 0;
        await handleNotesMessage({ type: 'notesSaveCanvas', filePath: fp, content: mineText, baseHash: CM.hashText(v0) }, fm, sender, platform);
        const merged = fs.readFileSync(fp, 'utf8');
        expect(ids(merged)).toEqual(['m:画面の編集', 'x:外の付箋']);   // 外の変更も画面の編集も消えない
        expect(JSON.parse(merged).title).toBe('外で変えた');
        const sent = posted.find((m) => m.type === 'updateData');
        expect(sent).toMatchObject({ kind: 'canvas', externalUpdate: true, filePath: fp, content: merged, baseHash: CM.hashText(mineText) });
        expect(infos).toEqual([]);
        expect(fm.getStructure().items[path.basename(fp, '.canvas')].title).toBe('外で変えた');   // 台帳の名前も disk に合わせる
        // 自分の書き込み: watcher のはね返りは null（二重に送らない）
        expect(fm.reconcileExternalCanvasChange(fp)).toBeNull();
        // 混ぜた中身を元にした次の保存は書ける
        const next = JSON.parse(merged); next.items.push({ id: 'n', type: 'sticky', x: 300, y: 0, w: 100, h: 80, text: '続き', color: 'yellow' });
        const nextText = CM.serializeCanvas(CM.parseCanvas(JSON.stringify(next)).canvas);
        await handleNotesMessage({ type: 'notesSaveCanvas', filePath: fp, content: nextText, baseHash: CM.hashText(merged) }, fm, sender, platform);
        expect(fs.readFileSync(fp, 'utf8')).toBe(nextText);

        // (2) host は取り込み済み（watcher — ledger = disk）だが、webview の編集はその前の中身を元にしている（取り込みの後に届いた保存）
        const e2 = JSON.parse(nextText); e2.items.push({ id: 'y', type: 'sticky', x: 0, y: 300, w: 100, h: 80, text: '外 2', color: 'yellow' });
        const ext2 = CM.serializeCanvas(CM.parseCanvas(JSON.stringify(e2)).canvas);
        fs.writeFileSync(fp, ext2);
        expect(fm.reconcileExternalCanvasChange(fp)).toMatchObject({ content: ext2, baseHash: CM.hashText(nextText) });
        const stale = JSON.parse(nextText); stale.items.find((it: any) => it.id === 'n').text = '画面で直した';
        const staleText = CM.serializeCanvas(CM.parseCanvas(JSON.stringify(stale)).canvas);
        const r = fm.saveCanvasFile(fp, staleText, { baseHash: CM.hashText(nextText) });
        expect(r).toMatchObject({ ok: true, merged: { conflicts: 0, baseHash: CM.hashText(staleText) } });
        expect(ids(fs.readFileSync(fp, 'utf8'))).toEqual(['m:画面の編集', 'n:画面で直した', 'x:外の付箋', 'y:外 2']);
        // 基準を覚えていない（知らない hash）: 両方が同じ所だけを基準 — 片方にしか無いものは消さない
        const empty = JSON.parse(v0); empty.items = [];
        const emptyText = CM.serializeCanvas(CM.parseCanvas(JSON.stringify(empty)).canvas);
        expect(fm.saveCanvasFile(fp, emptyText, { baseHash: 'unknown-base' })).toMatchObject({ ok: true });
        expect(ids(fs.readFileSync(fp, 'utf8'))).toEqual(['m:画面の編集', 'n:画面で直した', 'x:外の付箋', 'y:外 2']);
        // baseHash の無い保存（古い呼び手）は disk と ledger が同じなら今までどおり書ける
        expect(fm.saveCanvasFile(fp, emptyText).ok).toBe(true);
        expect(fs.readFileSync(fp, 'utf8')).toBe(emptyText);
    });

    test('AC-7: ツリーの clipboard の canvas は linkedfd へ運ばない（失敗ではなく理由付きで外す）。リンクカードの Cmd+クリックは fractal:// だけ開く', async () => {
        const src = setupNoteWithCanvas('canvas-clip-fv-');
        let errors = 0;
        const deps: any = {
            t: (k: string) => k, showErrorMessage: () => { errors++; },
            confirmLarge: async () => true, notifyLimitExceeded: () => { /* noop */ }, notifyOutcome: () => { /* noop */ },
        };
        const r = await H.mh.folderViewMoveInBatch(src.fm, 'no-such-link', '', [{ srcKind: 'canvas', srcItemId: src.id }], deps, { postMessage: () => { /* noop */ } });
        expect(r.outcome).toMatchObject({ succeeded: 0, skipped: 1, failed: 0, reasons: { kind_unsupported: 1 } });
        expect(fs.existsSync(src.fp)).toBe(true);

        // D2: リンクカードの先は In-App リンクだけ（file:// の .app などを OS に渡さない）
        const opened: string[] = [];
        const navigated: string[] = [];
        const platform: any = { openExternalLink: (h: string) => opened.push(h), navigateInAppLink: (h: string) => navigated.push(h), getAllNoteFolders: () => [src.note] };
        const sender = { postMessage: () => { /* noop */ } };
        for (const href of ['file:///Applications/Calculator.app', 'vscode://settings', 'https://example.com/x']) {
            await handleNotesMessage({ type: 'notesOpenCanvasLinkInNewTab', href }, src.fm, sender, platform);
        }
        expect(opened).toEqual([]);
        expect(navigated).toEqual([]);
        await handleNotesMessage({ type: 'notesOpenCanvasLinkInNewTab', href: 'fractal://note/elsewhere/md/m1' }, src.fm, sender, platform);
        expect(navigated).toEqual(['fractal://note/elsewhere/md/m1']);
    });
});

// ═══════════════════════════════════════════════════════════════════════════
// AC-7（検索）: 付箋などの文字が検索で当たる
// ═══════════════════════════════════════════════════════════════════════════

/**
 * 検索の fixture: setupNoteWithCanvas の canvas に図形・フレーム・矢印のラベルを足し、同じ言葉を持つ .out・
 * 壊れた canvas・未知の version の canvas も置く。最後に台帳を disk と同期する（拡張機能が note を開いたときと同じ）
 */
function setupSearchNote(prefix: string): { note: string; fm: NotesFileManagerT; id: string; fp: string; ids: { sticky: string; shape: string; frame: string; edge: string } } {
    const src = setupNoteWithCanvas(prefix);
    const c = readCanvas(src.fp);
    const sticky = c.items.find((it: any) => it.type === 'sticky');
    const shape = CM.addItem(c, 'shape', { x: 0, y: 500, text: '図形の言葉' });
    const frame = CM.addItem(c, 'frame', { x: -50, y: -50, w: 900, h: 700, text: 'フレームの名前' });
    const edge = CM.addEdge(c, sticky.id, shape.id, { label: '矢印のラベル' });
    expect(src.fm.saveCanvasFile(src.fp, CM.serializeCanvas(c)).ok).toBe(true);
    put(path.join(src.note, 'o1.out'), JSON.stringify({
        version: 1, title: 'アウトライン', rootIds: ['n1'],
        nodes: { n1: { id: 'n1', parentId: null, children: [], text: '付箋の文字 は .out にもある' } },
    }));
    put(path.join(src.note, 'broken.canvas'), '{ "version": 1, "items": [ 付箋の文字');
    put(path.join(src.note, 'future.canvas'), JSON.stringify({
        version: 99, id: 'future', title: '未来のボード', items: [{ id: 'x', type: 'sticky', text: '付箋の文字（未来の形）' }], edges: [],
    }));
    const fm = new NotesFileManager(src.note);
    fm.loadStructure();
    return { ...src, fm, ids: { sticky: sticky.id, shape: shape.id, frame: frame.id, edge: edge.id } };
}

async function searchHost(fm: NotesFileManagerT, query: string, exts: string[] | null = null): Promise<any[]> {
    const out: any[] = [];
    await fm.searchFilesStreaming(query, { caseSensitive: false, wholeWord: false, useRegex: false, exts }, (r) => out.push(r));
    return out;
}
const kindsOf = (rs: any[]) => rs.map((r) => `${r.fileType}:${r.fileId}`).sort();

const PANEL_JS = fs.readFileSync(path.join(__dirname, '../../src/shared/notes-file-panel.js'), 'utf8');
// eslint-disable-next-line @typescript-eslint/no-var-requires
const PANEL = require('../../src/shared/notes-body-html.js').generateNotesFilePanelHtml({ collapsed: false, messages: {} });
const SEARCH_CLI = path.join(__dirname, '..', '..', 'agent-capability', 'server-src', 'cli', 'fractal-search.mjs');

test.describe('AC-7 検索: キャンバスの文字', () => {
    test('AC-7: 検索で付箋・図形・フレームの名前・矢印のラベルが当たる（正典 listSearchEntries の文字。壊れた canvas は飛ばし、未知の version も当てる）', async () => {
        const s = setupSearchNote('canvas-search-');
        const rs = await searchHost(s.fm, '付箋の文字');
        expect(kindsOf(rs)).toEqual([`canvas:${s.id}`, 'canvas:future', 'out:o1'].sort());
        const hit = rs.find((r) => r.fileId === s.id);
        expect(hit).toMatchObject({ fileType: 'canvas', fileTitle: 'ボード' });
        // nodeId = 当たった item の id（結果のクリックで canvas を開いてその item を選ぶ）
        expect(hit.matches).toEqual([{ nodeId: s.ids.sticky, field: 'text', lineText: '付箋の文字', matchStart: 0, matchEnd: 5 }]);
        expect(rs.find((r) => r.fileId === 'future').fileTitle).toBe('未来のボード');
        for (const [q, itemId] of [['図形の言葉', s.ids.shape], ['フレームの名前', s.ids.frame], ['矢印のラベル', s.ids.edge]]) {
            const r = await searchHost(s.fm, q);
            expect(kindsOf(r), q).toEqual([`canvas:${s.id}`]);
            expect(r[0].matches.map((m: any) => m.nodeId), q).toEqual([itemId]);   // 矢印のラベルは矢印（edge）の id
        }
        // タイトルの一致は item を持たない（開くだけ）
        const byTitle = (await searchHost(s.fm, 'ボード')).find((r) => r.fileId === s.id);
        expect(byTitle.matches).toEqual([{ nodeId: undefined, field: 'text', lineText: 'ボード', matchStart: 0, matchEnd: 3 }]);
        // リンクカードは link（fractal://）だけを持ち、タイトル・冒頭はファイルに無い（D2）— URL の文字にも当てない
        expect(kindsOf(await searchHost(s.fm, 'md/m1'))).toEqual([]);
        // ext: で種類を分けられる（canvas = 'canvas'。正典 search-ext-filter の matchesExt）
        expect(kindsOf(await searchHost(s.fm, '付箋の文字', ['canvas']))).toEqual([`canvas:${s.id}`, 'canvas:future'].sort());
        expect(kindsOf(await searchHost(s.fm, '付箋の文字', ['out']))).toEqual(['out:o1']);
        // 正規表現・大文字小文字も既存の段と同じ regex（buildSearchRegex）で当てる
        const re = await searchHost(s.fm, '^図形の.+$', null);
        expect(kindsOf(re)).toEqual([]);   // useRegex: false なので記号として探す
        const re2: any[] = [];
        await s.fm.searchFilesStreaming('^図形の.+$', { caseSensitive: false, wholeWord: false, useRegex: true, exts: null }, (r) => re2.push(r));
        expect(kindsOf(re2)).toEqual([`canvas:${s.id}`]);
    });

    test('AC-7: 検索 → 結果のクリック（notesJumpToNode）で canvas が main pane（今のタブ）に開く', async () => {
        const s = setupSearchNote('canvas-search-open-');
        const posted: any[] = [];
        const sender = { postMessage: (m: unknown) => { posted.push(m); } };
        const platform: any = { openExternalLink: () => { /* noop */ }, savePanelCollapsed: () => { /* noop */ }, getAllNoteFolders: () => [s.note] };
        await handleNotesMessage({ type: 'notesSearch', query: '矢印のラベル', caseSensitive: false, wholeWord: false, useRegex: false, exts: null }, s.fm, sender, platform);
        const partial = posted.filter((m) => m.type === 'notesSearchPartial').map((m) => m.result);
        expect(kindsOf(partial)).toEqual([`canvas:${s.id}`]);
        expect(posted.map((m) => m.type).filter((t) => /^notesSearch/.test(t))).toEqual(['notesSearchStart', 'notesSearchPartial', 'notesSearchEnd']);

        posted.length = 0;
        // 検索パネルのクリックと同じ message（bridge.jumpToNode(fileId, match.nodeId) — canvas の nodeId は当たった item / 矢印の id）
        expect(partial[0].matches[0].nodeId).toBe(s.ids.edge);
        await handleNotesMessage({ type: 'notesJumpToNode', fileId: partial[0].fileId, nodeId: partial[0].matches[0].nodeId }, s.fm, sender, platform);
        const upd = posted.find((m) => m.type === 'updateData');
        expect(upd).toMatchObject({ kind: 'canvas', filePath: s.fp, title: 'ボード', focusItemId: s.ids.edge });
        expect(CM.parseCanvas(upd.content).canvas.items.some((it: any) => it.text === '図形の言葉')).toBe(true);
        expect(s.fm.getCurrentFilePath()).toBe(s.fp);
        // canvas の JSON を outliner（data を持つ updateData）に流さない
        expect(posted.some((m) => m.type === 'updateData' && m.data)).toBe(false);
    });

    test('AC-7: 検索の結果から開くと、当たった item（矢印のラベルなら矢印）を選んで viewport の真ん中に出す（host の updateData → Notes の webview の本物の canvas）', async ({ page }) => {
        const s = setupSearchNote('canvas-search-focus-');
        const posted: any[] = [];
        const sender = { postMessage: (m: unknown) => { posted.push(JSON.parse(JSON.stringify(m))); } };
        const platform: any = { openExternalLink: () => { /* noop */ }, savePanelCollapsed: () => { /* noop */ }, getAllNoteFolders: () => [s.note] };
        /** 検索 → 結果のクリックと同じ message（bridge.jumpToNode(fileId, match.nodeId)）→ host が webview へ送る canvas の updateData */
        async function jump(query: string): Promise<any> {
            const hit = (await searchHost(s.fm, query)).find((r) => r.fileId === s.id);
            posted.length = 0;
            await handleNotesMessage({ type: 'notesJumpToNode', fileId: hit.fileId, nodeId: hit.matches[0].nodeId || null }, s.fm, sender, platform);
            return posted.find((m) => m.type === 'updateData' && m.kind === 'canvas');
        }
        const toShape = await jump('図形の言葉');
        expect(toShape).toMatchObject({ kind: 'canvas', filePath: s.fp, focusItemId: s.ids.shape });
        const toEdge = await jump('矢印のラベル');
        expect(toEdge.focusItemId).toBe(s.ids.edge);
        const toTitle = await jump('ボード');
        expect(toTitle.focusItemId).toBeUndefined();   // タイトルの一致は item を持たない（開くだけ）

        // 本番と同じ notes-file-panel / notes-canvas-dispatcher / canvas.js（test/build-standalone-notes.js）
        await page.goto('/standalone-notes.html');
        await page.waitForFunction(() => (window as any).__testApi?.ready);
        await page.evaluate(({ fileList, structure, folderName }) => {
            (window as any).__testApi.initNotesPanel(fileList, null, structure, null, folderName);
        }, { fileList: s.fm.listFiles(), structure: s.fm.getStructureForWebview(), folderName: path.basename(s.note) });

        /** host の updateData を webview に渡して、選択と、選んだものの中心が viewport のどこに出たかを返す */
        const open = (upd: any) => page.evaluate((m) => {
            const w = window as any;
            w.__testApi.emitHostMessage(m);
            const C = w.FractalCanvas;
            const vp = (document.querySelector('.canvas-container .canvas-viewport') as HTMLElement).getBoundingClientRect();
            const sel = C.getSelection();
            const v = C.getView();
            let at: { x: number; y: number } | null = null;
            if (sel.items.length === 1) {
                // 描かれた item の箱（world の transform 込み）の中心
                const r = (document.querySelector(`.canvas-container .canvas-item[data-id="${sel.items[0]}"]`) as HTMLElement).getBoundingClientRect();
                at = { x: r.left + r.width / 2 - vp.left, y: r.top + r.height / 2 - vp.top };
            } else if (sel.edges.length === 1) {
                // 矢印の真ん中（ラベルを描く所）= CanvasRender.edgeMidpoint を world → viewport へ（canvas.js の applyView と同じ式）
                const doc = C.getDoc();
                const mid = w.CanvasRender.edgeMidpoint(doc, doc.edges.find((e: any) => e.id === sel.edges[0]));
                at = { x: v.x + mid.x * v.scale, y: v.y + mid.y * v.scale };
            }
            return {
                sel, at, half: { x: vp.width / 2, y: vp.height / 2 }, scale: v.scale,
                selectedEls: Array.from(document.querySelectorAll('.canvas-container .canvas-item--selected')).map((el) => el.getAttribute('data-id')),
                focused: document.activeElement === document.querySelector('.canvas-container .canvas-root'),
            };
        }, upd);

        const a = await open(toShape);
        expect(a.sel).toEqual({ items: [s.ids.shape], edges: [] });
        expect(a.selectedEls).toEqual([s.ids.shape]);
        expect(a.at!.x).toBeCloseTo(a.half.x, 0);
        expect(a.at!.y).toBeCloseTo(a.half.y, 0);
        expect(a.focused).toBe(true);   // Delete・矢印・Cmd+C が選んだ item に効く

        const b = await open(toEdge);
        expect(b.sel).toEqual({ items: [], edges: [s.ids.edge] });
        expect(b.at!.x).toBeCloseTo(b.half.x, 0);
        expect(b.at!.y).toBeCloseTo(b.half.y, 0);
        expect(b.scale).toBeCloseTo(a.scale, 5);   // 倍率は変えない（開いたときの全体表示のまま）

        // タイトルの一致・無い id は何も選ばない（開くだけ）
        const c = await open(toTitle);
        expect(c.sel).toEqual({ items: [], edges: [] });
        const d = await open({ ...toShape, focusItemId: 'no-such-item' });
        expect(d.sel).toEqual({ items: [], edges: [] });
        expect(await page.evaluate(() => (window as any).FractalCanvas.focusItem('no-such-item'))).toBe(false);
    });

    test('AC-7: 検索パネル — canvas のヒットは Canvas セクションに（キャンバスのアイコン付きで）出て、クリックで jumpToNode(canvas の id)', async ({ page }) => {
        const s = setupSearchNote('canvas-search-panel-');
        const [hostResult] = (await searchHost(s.fm, '図形の言葉'));   // host が送る結果をそのまま webview へ
        expect(hostResult.fileType).toBe('canvas');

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
                if (type === 'onSearchPartial') { w.__onSearchPartial = args[0]; }
                if (type === 'onSearchEnd') { w.__onSearchEnd = args[0]; }
            };
            // 実 bridge（notes-host-bridge.js）にあるメソッドだけを明示する（Proxy の fake は使わない — 呼び忘れを見逃す）
            w.__bridge = {
                onSearchStart: rec('onSearchStart'), onSearchPartial: rec('onSearchPartial'), onSearchEnd: rec('onSearchEnd'),
                jumpToNode: rec('jumpToNode'), jumpToMdPage: rec('jumpToMdPage'), openFile: rec('openFile'),
                openNoteFilesExternal: rec('openNoteFilesExternal'), search: rec('search'),
            };
        });
        await page.addScriptTag({ content: PANEL_JS });
        const r = await page.evaluate(({ res, id }) => {
            const w = window as any;
            w.notesFilePanel.init(w.__bridge,
                [{ id, filePath: '/n/' + id + '.canvas', title: 'ボード', kind: 'canvas' }, { id: 'o1', filePath: '/n/o1.out', title: 'Plan', kind: 'out' }],
                null,
                { version: 1, rootIds: [id, 'o1'], items: { [id]: { type: 'file', id, title: 'ボード', ext: 'canvas' }, o1: { type: 'file', id: 'o1', title: 'Plan' } } },
                null, 'MyNote');
            w.__calls = [];
            (document.getElementById('notesSearchInput') as HTMLInputElement).value = '図形の言葉';
            w.__onSearchStart(7);
            w.__onSearchPartial(7, res);
            w.__onSearchPartial(7, { fileId: 'o1', fileTitle: 'Plan', fileType: 'out', matches: [{ nodeId: 'n1', field: 'text', lineText: '図形の言葉のメモ', matchStart: 0, matchEnd: 5 }] });
            w.__onSearchEnd(7);
            const sections = Array.from(document.querySelectorAll('#notesSearchResults .file-panel-search-section')).map((sec) => ({
                title: (sec.querySelector('.file-panel-search-section-title')?.textContent || '').trim(),
                visible: (sec as HTMLElement).style.display !== 'none',
                headers: Array.from(sec.querySelectorAll('.file-panel-search-file-header')).map((h) => (h.textContent || '').trim()),
                icons: Array.from(sec.querySelectorAll('.file-panel-search-file-header svg')).map((g) => g.getAttribute('class')),
            }));
            const jump = Array.from(document.querySelectorAll('.file-panel-search-jump-link')).map((a) => a.textContent);
            const canvasSec = Array.from(document.querySelectorAll('#notesSearchResults .file-panel-search-section'))
                .find((sec) => (sec.querySelector('.file-panel-search-section-title')?.textContent || '').indexOf('Canvas') !== -1) as HTMLElement;
            (canvasSec.querySelector('.file-panel-search-match') as HTMLElement).click();
            return { sections, jump, jumps: w.__calls.filter((x: any) => x.type === 'jumpToNode').map((x: any) => x.args) };
        }, { res: hostResult, id: s.id });

        // Explore / Outliner / Markdown / Canvas / Files の順。canvas の結果は Canvas にだけ出る
        expect(r.sections.map((x) => x.title.replace(/ \(\d+\)$/, ''))).toEqual(['Notes Exploreの検索結果', 'Outlinerの検索結果', 'Markdownの検索結果', 'Canvasの検索結果', 'Filesの検索結果']);
        const canvas = r.sections[3];
        expect(canvas).toMatchObject({ visible: true, title: 'Canvasの検索結果 (1)', headers: ['ボード (1)'] });
        expect(canvas.icons).toEqual(['file-panel-search-file-icon file-panel-canvas-icon']);   // 検索用の class に替わる
        expect(r.sections[1].headers).toEqual(['Plan (1)']);                                    // .out は従来どおり Outliner
        expect(r.jump).toContain('Canvas (1)');
        expect(r.jumps).toEqual([[s.id, s.ids.shape]]);   // 当たった図形の id も渡す（開いた canvas がその item を選ぶ）
    });

    test('AC-7: CLI（MCP の fractal_search の中身）も同じ canvas に当たる — ext:canvas の結果が拡張機能と一致し、--summary でも落ちない', async () => {
        const s = setupSearchNote('canvas-search-cli-');
        const cacheDir = tmp('canvas-search-cache-');
        const json = JSON.parse(execFileSync(process.execPath, [SEARCH_CLI, '--query', 'ext:canvas 付箋の文字', '--folder', s.note, '--json', '--cache-dir', cacheDir], { encoding: 'utf8' }));
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        const { parseExtQuery } = require('../../src/shared/search-ext-filter');
        const pq = parseExtQuery('ext:canvas 付箋の文字');
        const host = await searchHost(s.fm, pq.body, pq.exts);
        expect(json.results.map((r: any) => `${r.kind}:${r.canvasId}`).sort()).toEqual(kindsOf(host));
        expect(json.results.find((r: any) => r.canvasId === s.id)).toMatchObject({ canvasTitle: 'ボード', canvasPath: s.fp });
        expect(json.results.find((r: any) => r.canvasId === 'future').canvasTitle).toBe('未来のボード');
        // 当たった item の id（拡張機能の match.nodeId と同じ。fractal_get の canvas.items / edges の id）
        expect(json.results.find((r: any) => r.canvasId === s.id).matches.map((m: any) => m.itemId)).toEqual(host.find((r) => r.fileId === s.id).matches.map((m: any) => m.nodeId));
        expect(json.results.find((r: any) => r.canvasId === s.id).matches.map((m: any) => m.itemId)).toEqual([s.ids.sticky]);
        expect(json.results.find((r: any) => r.canvasId === 'future').matches.map((m: any) => m.itemId)).toEqual(['x']);
        // 2 回目はキャッシュから（mtime + size が同じ）。中身を変えると読み直す
        const again = JSON.parse(execFileSync(process.execPath, [SEARCH_CLI, '--query', '図形の言葉', '--folder', s.note, '--json', '--cache-dir', cacheDir], { encoding: 'utf8' }));
        expect(again.cache.canvasCacheHit).toBeGreaterThan(0);
        expect(again.results.map((r: any) => `${r.kind}:${r.canvasId}`)).toEqual([`canvas:${s.id}`]);
        expect(again.results[0].matches.map((m: any) => m.itemId)).toEqual([s.ids.shape]);
        // item の id を持たない前の形のキャッシュ（{ title, lines }）は読み直して id を付ける（古いキャッシュで id が欠けない）
        for (const cf of fs.readdirSync(cacheDir).filter((f) => f.endsWith('.json'))) {
            const entry = JSON.parse(fs.readFileSync(path.join(cacheDir, cf), 'utf8'));
            const key = `${s.id}.canvas`;
            if (entry.files && entry.files[key]) { delete entry.files[key].data.ids; }
            fs.writeFileSync(path.join(cacheDir, cf), JSON.stringify(entry));
        }
        const healed = JSON.parse(execFileSync(process.execPath, [SEARCH_CLI, '--query', '矢印のラベル', '--folder', s.note, '--json', '--cache-dir', cacheDir], { encoding: 'utf8' }));
        expect(healed.results.map((r: any) => r.matches.map((m: any) => m.itemId))).toEqual([[s.ids.edge]]);
        // --summary: canvas の結果は outlineFile を持たない（outline の枝に流すと path.basename(undefined) で落ちていた）
        const sum = execFileSync(process.execPath, [SEARCH_CLI, '--query', '付箋の文字', '--folder', s.note, '--summary', '--no-cache'], { encoding: 'utf8' });
        expect(sum).toContain('canvas hits:');
        expect(sum).toContain(`ボード [${s.id}.canvas]`);
    });
});

// ═══════════════════════════════════════════════════════════════════════════
// AC-7（取り込み）: note の外の .canvas → この note の canvas の項目（.md と同じ扱い — NotesFileManager.importCanvasFileFromPath）
// ═══════════════════════════════════════════════════════════════════════════

/** dir の下の全部のファイル（相対パス → 中身の base64）。元が 1 バイトも変わっていないことを見る */
function snapshotDir(dir: string): Record<string, string> {
    const out: Record<string, string> = {};
    const walk = (d: string, rel: string): void => {
        for (const e of fs.readdirSync(d, { withFileTypes: true })) {
            const r = rel ? `${rel}/${e.name}` : e.name;
            if (e.isDirectory()) { walk(path.join(d, e.name), r); } else { out[r] = fs.readFileSync(path.join(d, e.name)).toString('base64'); }
        }
    };
    walk(dir, '');
    return out;
}

/**
 * linkedfd（ユーザーの実フォルダ）を 1 つ持つ note。linkedfd の boards/board.canvas は、canvas の隣の images/a.png・linkedfd の中の
 * 別のフォルダの shared/b.png・無い画像を指し、付箋とリンクカードを持つ（中身は正典 canvas-model で作る — L-20261109）
 */
function setupLinkedfd(prefix: string): { note: string; fd: string; fm: NotesFileManagerT; linkId: string } {
    const note = tmp(prefix + 'note-');
    const fd = tmp(prefix + 'fd-');
    const fm = new NotesFileManager(note);
    fm.loadStructure();
    const linkId = fm.registerFolderLink(fd);
    put(path.join(fd, 'boards', 'images', 'a.png'), PNG_A);
    put(path.join(fd, 'shared', 'b.png'), PNG_B);
    put(path.join(fd, 'doc.md'), '# 外の文書\n');
    const c = CM.createCanvas({ id: 'board', title: '外のボード' });
    CM.addItem(c, 'sticky', { x: 0, y: 0, text: '外の付箋' });
    CM.addItem(c, 'image', { x: 200, y: 0, src: 'images/a.png' });
    CM.addItem(c, 'image', { x: 400, y: 0, src: '../shared/b.png' });
    CM.addItem(c, 'image', { x: 600, y: 0, src: 'images/missing.png' });
    CM.addItem(c, 'image', { x: 800, y: 0, src: 'images/a.png' });   // 同じ画像を 2 回置いても 1 回だけ写す
    CM.addItem(c, 'link', { x: 0, y: 300, link: 'fractal://note/elsewhere/md/m1' });
    put(path.join(fd, 'boards', 'board.canvas'), CM.serializeCanvas(c));
    return { note, fd, fm, linkId };
}

/** folderViewMoveToTree の deps（linkedfd 側を消す口 trashDelete は呼ばれたら記録するだけ — 呼ばれないことを見る） */
function fvDeps() {
    const calls = { trash: [] as string[], errors: [] as string[], outcomes: [] as any[] };
    const deps: any = {
        showErrorMessage: (m: string) => { calls.errors.push(m); },
        t: () => undefined,
        trashDelete: async (abs: string) => { calls.trash.push(abs); },
        toDisplayUri: (abs: string) => 'vscode-resource://' + abs,
        confirmLarge: async () => true,
        notifyLimitExceeded: () => { /* noop */ },
        notifyOutcome: (o: any) => { calls.outcomes.push(o); },
    };
    return { deps, calls };
}
const noSender = { postMessage: () => { /* noop */ } };
const canvasItemsOf = (fm: NotesFileManagerT): any[] => (Object.values(fm.getStructure().items) as any[]).filter((it) => it.ext === 'canvas');

test.describe('AC-7 取り込み: note の外の .canvas → canvas の項目', () => {
    test('AC-7: linkedfd の .canvas をツリーへ運ぶと（複製）canvas の項目になる — 新しい id・中身の id・画像は images/ へ空いた名前で写して src を書き換え、リンクカードはそのまま。linkedfd 側は触らない', async () => {
        const L = setupLinkedfd('canvas-fv-');
        put(path.join(L.note, 'images', 'a.png'), PNG_OTHER);   // note に同じ名前の別の画像がある — 上書きしない
        const before = snapshotDir(L.fd);
        const { deps, calls } = fvDeps();
        expect(await H.mh.folderViewMoveToTree(L.fm, L.linkId, 'boards/board.canvas', null, 0, deps, noSender)).toBe(true);

        const added = canvasItemsOf(L.fm);
        expect(added).toHaveLength(1);
        const item = added[0];
        expect(item).toMatchObject({ type: 'file', ext: 'canvas', title: '外のボード' });
        expect(item.id).not.toBe('board');   // 新しい canvas と同じ付け方の id（= ファイル名 = In-App リンクの canvasId）
        expect(L.fm.getStructure().rootIds[0]).toBe(item.id);
        expect((Object.values(L.fm.getStructure().items) as any[]).some((it) => it.ext === 'file')).toBe(false);   // 添付にはしない
        const fp = path.join(L.note, `${item.id}.canvas`);
        const got = readCanvas(fp);
        expect(got.id).toBe(item.id);
        expect(got.title).toBe('外のボード');
        // 画像: 同じ名前は空いた名前に（a-1.png）・linkedfd の中の別のフォルダ（../shared/b.png）も写す・無いものは src のまま
        expect(imageSrcs(got)).toEqual(['images/a-1.png', 'images/b.png', 'images/missing.png', 'images/a-1.png']);
        expect(fs.readFileSync(path.join(L.note, 'images', 'a.png'))).toEqual(PNG_OTHER);
        expect(fs.readFileSync(path.join(L.note, 'images', 'a-1.png'))).toEqual(PNG_A);
        expect(fs.readFileSync(path.join(L.note, 'images', 'b.png'))).toEqual(PNG_B);
        expect(fs.readdirSync(path.join(L.note, 'images')).sort()).toEqual(['a-1.png', 'a.png', 'b.png']);
        // リンクカードはそのまま・リンク先の文書は運ばない（L-20261124-nav-links-are-not-assets）
        expect(got.items.find((it: any) => it.type === 'link').link).toBe('fractal://note/elsewhere/md/m1');
        expect(got.items.find((it: any) => it.type === 'sticky').text).toBe('外の付箋');
        expect(fs.readdirSync(L.note).filter((f) => f.endsWith('.md'))).toEqual([]);
        // 開ける canvas（一覧に kind canvas・保存の受け口が受け付ける・自分で書いた中身は外部変更にしない）
        expect(L.fm.listFiles().find((f) => f.id === item.id)).toMatchObject({ kind: 'canvas', filePath: fp });
        expect(L.fm.isRegisteredCanvasPath(fp)).toBe(true);
        expect(L.fm.reconcileExternalCanvasChange(fp)).toBeNull();
        // linkedfd 側は 1 バイトも変わらない・消さない（L-20261027-linkedfd-dnd-deleted-source）
        expect(snapshotDir(L.fd)).toEqual(before);
        expect(calls.trash).toEqual([]);
        expect(trashed).toEqual([]);
        expect(calls.errors).toEqual([]);
    });

    test('AC-7: linkedfd の複数選択（clipboard の貼り付けと同じ batch）でも 1 件と同じ経路 — canvas は canvas・md は md の項目に（L-20261105）', async () => {
        const L = setupLinkedfd('canvas-fvbatch-');
        const before = snapshotDir(L.fd);
        const { deps, calls } = fvDeps();
        const r = await H.mh.folderViewMoveToTreeBatch(L.fm, L.linkId, [{ relPath: 'boards/board.canvas' }, { relPath: 'doc.md' }], null, 0, deps, noSender);
        expect(r.outcome).toMatchObject({ succeeded: 2, failed: 0 });
        const s = L.fm.getStructure();
        // 選んだ順に index 0 から（後ろは linkedfd そのものの行 = folder link）
        expect(s.rootIds.map((id) => (s.items[id] as any).ext)).toEqual(['canvas', 'md', 'folder']);
        expect(s.rootIds[2]).toBe(L.linkId);
        const c = canvasItemsOf(L.fm)[0];
        expect(imageSrcs(readCanvas(path.join(L.note, `${c.id}.canvas`)))).toEqual(['images/a.png', 'images/b.png', 'images/missing.png', 'images/a.png']);
        expect(fs.readFileSync(path.join(L.note, 'images', 'a.png'))).toEqual(PNG_A);
        expect(snapshotDir(L.fd)).toEqual(before);
        expect(calls.trash).toEqual([]);
    });

    test('AC-7: linkedfd のフォルダをツリーへ運ぶと中の .canvas も canvas の項目に（title が空なら名前から・画像は linkedfd の中だけ写す）', async () => {
        const L = setupLinkedfd('canvas-fvdir-');
        const outside = tmp('canvas-fvdir-outside-');
        put(path.join(outside, 'secret.png'), PNG_OTHER);
        const secretSrc = path.relative(path.join(L.fd, 'boards'), path.join(outside, 'secret.png')).split(path.sep).join('/');
        const c2 = CM.createCanvas({ id: 'plan', title: '' });
        CM.addItem(c2, 'image', { x: 0, y: 0, src: 'images/a.png' });
        CM.addItem(c2, 'image', { x: 0, y: 200, src: secretSrc });   // linkedfd の外 — 写さない
        put(path.join(L.fd, 'boards', '計画 案.canvas'), CM.serializeCanvas(c2));
        const before = snapshotDir(L.fd);
        const { deps, calls } = fvDeps();
        expect(await H.mh.folderViewMoveToTree(L.fm, L.linkId, 'boards', null, 0, deps, noSender)).toBe(true);

        const s = L.fm.getStructure();
        const folder = (Object.values(s.items) as any[]).find((it) => it.type === 'folder' && it.title === 'boards');
        expect(folder).toBeTruthy();
        const inFolder = folder.childIds.map((id: string) => s.items[id]).filter((it: any) => it.ext === 'canvas');
        expect(inFolder.map((it: any) => it.title).sort()).toEqual(['外のボード', '計画 案'].sort());
        expect(canvasItemsOf(L.fm)).toHaveLength(2);
        const plan = inFolder.find((it: any) => it.title === '計画 案');
        const planDoc = readCanvas(path.join(L.note, `${plan.id}.canvas`));
        expect(planDoc).toMatchObject({ id: plan.id, title: '計画 案' });   // 中身の title も名前にそろえる
        const [planA, planSecret] = imageSrcs(planDoc);
        expect(fs.readFileSync(path.join(L.note, planA))).toEqual(PNG_A);
        expect(planSecret).toBe(secretSrc);
        expect(fs.existsSync(path.join(L.note, 'images', 'secret.png'))).toBe(false);
        const board = inFolder.find((it: any) => it.title === '外のボード');
        for (const src of imageSrcs(readCanvas(path.join(L.note, `${board.id}.canvas`))).filter((x: string) => !/missing/.test(x))) {
            expect(fs.existsSync(path.join(L.note, src)), src).toBe(true);
        }
        expect(snapshotDir(L.fd)).toEqual(before);
        expect(calls.trash).toEqual([]);
    });

    test('AC-7: 壊れた JSON・未知の version・version の無い（JSON Canvas）.canvas は今までどおり添付として取り込む（中身はそのまま）', async () => {
        const L = setupLinkedfd('canvas-fvbad-');
        put(path.join(L.fd, 'broken.canvas'), '{ "version": 1, "items": [');
        put(path.join(L.fd, 'future.canvas'), JSON.stringify({ version: 99, items: [] }));
        put(path.join(L.fd, 'obsidian.canvas'), JSON.stringify({ nodes: [], edges: [] }));
        const { deps } = fvDeps();
        for (const rel of ['broken.canvas', 'future.canvas', 'obsidian.canvas']) {
            expect(await H.mh.folderViewMoveToTree(L.fm, L.linkId, rel, null, 0, deps, noSender), rel).toBe(true);
        }
        const items = Object.values(L.fm.getStructure().items) as any[];
        expect(items.filter((it) => it.ext === 'canvas')).toEqual([]);
        expect(items.filter((it) => it.ext === 'file').map((it) => it.filename).sort()).toEqual(['broken.canvas', 'future.canvas', 'obsidian.canvas']);
        expect(fs.readFileSync(path.join(L.note, 'files', 'broken.canvas'), 'utf8')).toBe('{ "version": 1, "items": [');
        expect(fs.readdirSync(L.note).filter((f) => f.endsWith('.canvas'))).toEqual([]);
        expect(fs.existsSync(path.join(L.fd, 'broken.canvas'))).toBe(true);
    });

    test('AC-7: Finder / エクスプローラーからツリーへ落とした .canvas も md と同じく canvas の項目に（場所が分かれば写す・中身だけなら画像は運ばず件数を知らせる）', () => {
        const note = tmp('canvas-os-note-');
        const fm = new NotesFileManager(note);
        fm.loadStructure();
        const ext = tmp('canvas-os-src-');
        put(path.join(ext, 'board', 'images', 'a.png'), PNG_A);
        put(path.join(ext, 'pic.png'), PNG_B);   // canvas のフォルダの外（1 枚の D&D では写さない — md と同じ containment）
        const c = CM.createCanvas({ id: 'x', title: '落としたボード' });
        CM.addItem(c, 'image', { x: 0, y: 0, src: 'images/a.png' });
        CM.addItem(c, 'image', { x: 0, y: 200, src: '../pic.png' });
        const text = CM.serializeCanvas(c);
        put(path.join(ext, 'board', 'board.canvas'), text);
        const before = snapshotDir(ext);

        // (1) エクスプローラー / 場所の分かる Finder（uri-list → registerExternalFileIntoTree。+file も同じ関数）
        const r1 = H.mh.registerExternalDroppedUris(fm, [pathToFileURL(path.join(ext, 'board', 'board.canvas')).href], null, 0, noSender);
        expect(r1).toMatchObject({ registered: 1, failed: [] });
        const one = canvasItemsOf(fm)[0];
        expect(one).toMatchObject({ type: 'file', ext: 'canvas', title: '落としたボード' });
        const oneDoc = readCanvas(path.join(note, `${one.id}.canvas`));
        expect(oneDoc.id).toBe(one.id);
        expect(imageSrcs(oneDoc)).toEqual(['images/a.png', '../pic.png']);
        expect(fs.readFileSync(path.join(note, 'images', 'a.png'))).toEqual(PNG_A);
        expect(fs.existsSync(path.join(note, 'images', 'pic.png'))).toBe(false);

        // (2) フォルダの D&D（containment = 落としたフォルダ — ../pic.png も中なので写す。a.png は空いた名前に）
        expect(H.mh.registerFolderIntoTree(fm, ext, null, 0)).toBeGreaterThan(0);
        const two = canvasItemsOf(fm).find((it) => it.id !== one.id);
        expect(two).toMatchObject({ ext: 'canvas', title: '落としたボード' });
        expect(imageSrcs(readCanvas(path.join(note, `${two.id}.canvas`)))).toEqual(['images/a-1.png', 'images/pic.png']);
        expect(fs.readFileSync(path.join(note, 'images', 'a-1.png'))).toEqual(PNG_A);
        expect(fs.readFileSync(path.join(note, 'images', 'pic.png'))).toEqual(PNG_B);

        // (3) 中身だけ届いた D&D（VS Code 版の Finder — notesRegisterExternalMd の 'file'）: 中身から canvas。画像は運べない → 件数を知らせる
        const dropped = { kind: 'file', name: 'board.canvas', bytes: Buffer.from(text).toString('base64') };
        const id3 = H.mh.registerExternalDroppedFileItem(fm, dropped, null, 0);
        expect(fm.getStructure().items[id3]).toMatchObject({ type: 'file', ext: 'canvas', title: '落としたボード' });
        const doc3 = readCanvas(path.join(note, `${id3}.canvas`));
        expect(doc3.id).toBe(id3);
        expect(imageSrcs(doc3)).toEqual(['images/a.png', '../pic.png']);   // src はそのまま（運んでいない）
        expect(H.mh.treeDropWithoutPathItems([dropped])).toEqual([{ name: 'board.canvas', count: 2 }]);
        // 読めない中身は今までどおり添付（件数も数えない）
        const bad = { kind: 'file', name: 'bad.canvas', bytes: Buffer.from('{ nope').toString('base64') };
        const id4 = H.mh.registerExternalDroppedFileItem(fm, bad, null, 0);
        expect(fm.getStructure().items[id4]).toMatchObject({ type: 'file', ext: 'file', filename: 'bad.canvas' });
        expect(H.mh.treeDropWithoutPathItems([bad])).toEqual([]);

        // 元（Finder / エクスプローラーのファイル）は触らない
        expect(snapshotDir(ext)).toEqual(before);
        expect(trashed).toEqual([]);
    });
});

// ═══════════════════════════════════════════════════════════════════════════
// spec 20261207-0011-canvas-round2 D10: ファイルのカード（type 'file' — 実体は note の files/）の移動・複製・削除・Clean Unused Files
// ═══════════════════════════════════════════════════════════════════════════

const PDF_A = Buffer.from('%PDF-1.4 報告書 A', 'utf8');
const XLSX_B = Buffer.from('PK\x03\x04 data B', 'utf8');
const PDF_OTHER = Buffer.from('%PDF-1.4 OTHER', 'utf8');

/**
 * note に「資料ボード」canvas を 1 枚: ファイルのカード 3 枚（files/報告書.pdf を 2 枚・files/data.xlsx）と付箋・画像（images/a.png）。
 * 中身は正典 canvas-model で作る（L-20261109-new-out-node-format）
 */
function setupNoteWithFileCards(prefix: string): { note: string; fm: NotesFileManagerT; id: string; fp: string } {
    const note = tmp(prefix);
    const fm = new NotesFileManager(note);
    fm.loadStructure();
    const fp = fm.createCanvasFile('資料ボード', null, null);
    const id = path.basename(fp, '.canvas');
    put(path.join(note, 'files', '報告書.pdf'), PDF_A);
    put(path.join(note, 'files', 'data.xlsx'), XLSX_B);
    put(path.join(note, 'images', 'a.png'), PNG_A);
    const c = readCanvas(fp);
    CM.addItem(c, 'sticky', { x: 0, y: 0, text: 'メモ' });
    CM.addItem(c, 'file', { x: 200, y: 0, src: 'files/報告書.pdf', name: '報告書.pdf', size: PDF_A.length });
    CM.addItem(c, 'file', { x: 200, y: 100, src: 'files/data.xlsx', name: 'data.xlsx', size: XLSX_B.length });
    CM.addItem(c, 'file', { x: 200, y: 200, src: 'files/報告書.pdf', name: '報告書（もう 1 枚）.pdf', size: PDF_A.length });
    CM.addItem(c, 'image', { x: 400, y: 0, src: 'images/a.png' });
    expect(fm.saveCanvasFile(fp, CM.serializeCanvas(c)).ok).toBe(true);
    expect(readCanvas(fp).version).toBe(2);
    return { note, fm, id, fp };
}

function fileCards(canvas: any): Array<[string, string]> {
    return canvas.items.filter((it: any) => it.type === 'file').map((it: any) => [it.src, it.name]);
}

/** 同じ note にもう 1 枚の canvas（ファイルのカードの src を持つ） */
function addOtherCanvas(fm: NotesFileManagerT, title: string, srcs: string[]): string {
    const fp = fm.createCanvasFile(title, null, null);
    const c = readCanvas(fp);
    srcs.forEach((src, i) => { CM.addItem(c, 'file', { x: 0, y: i * 80, src, name: path.basename(src) }); });
    expect(fm.saveCanvasFile(fp, CM.serializeCanvas(c)).ok).toBe(true);
    return fp;
}

test.describe('R2-AC-7 host: ファイルのカードのある canvas の移動・複製・削除・Clean Unused Files', () => {
    test('R2-AC-7: 別の note へ移動するとファイルの実体も files/ へ運び（同じ名前は空いた名前にして src を書き換える）、元の canvas と、ほかで使っていない実体だけが消える', async () => {
        const src = setupNoteWithFileCards('r2-mv-src-');
        // 元の note のほかの canvas が data.xlsx を使う（移動しても元に残す）
        addOtherCanvas(src.fm, 'ほかのボード', ['files/data.xlsx']);
        const dst = tmp('r2-mv-dst-');
        put(path.join(dst, 'files', '報告書.pdf'), PDF_OTHER);   // 移動先に同じ名前の別のファイル — 上書きしない
        new NotesFileManager(dst).loadStructure();

        const newId = await src.fm.moveFileItemToOtherNote(src.id, dst);
        expect(newId).toBeTruthy();
        const moved = readCanvas(path.join(dst, `${newId}.canvas`));
        expect(moved.version).toBe(2);
        expect(fileCards(moved)).toEqual([
            ['files/報告書-1.pdf', '報告書.pdf'], ['files/data.xlsx', 'data.xlsx'], ['files/報告書-1.pdf', '報告書（もう 1 枚）.pdf'],
        ]);
        expect(fs.readFileSync(path.join(dst, 'files', '報告書.pdf'))).toEqual(PDF_OTHER);
        expect(fs.readFileSync(path.join(dst, 'files', '報告書-1.pdf'))).toEqual(PDF_A);
        expect(fs.readFileSync(path.join(dst, 'files', 'data.xlsx'))).toEqual(XLSX_B);
        expect(fs.readdirSync(path.join(dst, 'files')).sort()).toEqual(['data.xlsx', '報告書-1.pdf', '報告書.pdf'].sort());
        expect(new NotesFileManager(dst).getStructure().items[newId!]).toMatchObject({ type: 'file', ext: 'canvas', title: '資料ボード' });
        // 移動先でもツリーの項目にはしない（ファイルのカードの実体は台帳に載らない — D1）
        expect((Object.values(new NotesFileManager(dst).getStructure().items) as any[]).filter((it) => it.ext === 'file')).toEqual([]);

        // 元: canvas と、ほかで使っていない 報告書.pdf は消える（移動 = 写した元を消す）。ほかの canvas が使う data.xlsx は残す
        expect(fs.existsSync(src.fp)).toBe(false);
        expect(fs.existsSync(path.join(src.note, 'files', '報告書.pdf'))).toBe(false);
        expect(fs.readFileSync(path.join(src.note, 'files', 'data.xlsx'))).toEqual(XLSX_B);
        expect(src.fm.getStructure().items[src.id]).toBeUndefined();
    });

    test('R2-AC-7: 別の note への複製・同じ note の Duplicate もファイルの実体を複製して 1:1 で持つ（src は新しい名前・名前の表示は同じ）。元はそのまま', () => {
        const src = setupNoteWithFileCards('r2-cp-src-');
        const before = fs.readFileSync(src.fp, 'utf8');
        const dst = tmp('r2-cp-dst-');
        put(path.join(dst, 'files', 'data.xlsx'), PDF_OTHER);
        new NotesFileManager(dst).loadStructure();

        const copyId = src.fm.copyCanvasToOtherNote(src.id, dst);
        expect(copyId).toBeTruthy();
        expect(fileCards(readCanvas(path.join(dst, `${copyId}.canvas`)))).toEqual([
            ['files/報告書.pdf', '報告書.pdf'], ['files/data-1.xlsx', 'data.xlsx'], ['files/報告書.pdf', '報告書（もう 1 枚）.pdf'],
        ]);
        expect(fs.readFileSync(path.join(dst, 'files', 'data.xlsx'))).toEqual(PDF_OTHER);
        expect(fs.readFileSync(path.join(dst, 'files', 'data-1.xlsx'))).toEqual(XLSX_B);
        expect(fs.readFileSync(path.join(dst, 'files', '報告書.pdf'))).toEqual(PDF_A);
        expect(fs.readFileSync(src.fp, 'utf8')).toBe(before);
        expect(fs.readFileSync(path.join(src.note, 'files', '報告書.pdf'))).toEqual(PDF_A);

        // 同じ note の Duplicate: 同じ files/ に空いた名前で複製（元の canvas は元の実体のまま）
        const dupId = duplicateTreeItemEntity(src.fm, src.id);
        expect(dupId).toBe(`${src.id}-1`);
        const dup = readCanvas(path.join(src.note, `${dupId}.canvas`));
        expect(fileCards(dup)).toEqual([
            ['files/報告書-1.pdf', '報告書.pdf'], ['files/data-1.xlsx', 'data.xlsx'], ['files/報告書-1.pdf', '報告書（もう 1 枚）.pdf'],
        ]);
        expect(fs.readFileSync(path.join(src.note, 'files', '報告書-1.pdf'))).toEqual(PDF_A);
        expect(fs.readFileSync(path.join(src.note, 'files', 'data-1.xlsx'))).toEqual(XLSX_B);
        expect(fileCards(readCanvas(src.fp))).toEqual([
            ['files/報告書.pdf', '報告書.pdf'], ['files/data.xlsx', 'data.xlsx'], ['files/報告書.pdf', '報告書（もう 1 枚）.pdf'],
        ]);
        expect(trashed).toEqual([]);
    });

    test('R2-AC-7: canvas を消すと、ほかで使っていないファイルの実体だけゴミ箱へ（ほかの canvas・.out の 📎・md のリンク・ツリーの添付が使う実体と、`..` の src が指すものは消さない）', async () => {
        const src = setupNoteWithFileCards('r2-del-');
        put(path.join(src.note, 'files', 'shared.pdf'), PDF_OTHER);
        put(path.join(src.note, 'files', 'node.pdf'), PDF_OTHER);
        put(path.join(src.note, 'files', 'md-linked.pdf'), PDF_OTHER);
        put(path.join(src.note, 'files', 'dotdot.pdf'), PDF_OTHER);
        const outside = path.join(path.dirname(src.note), path.basename(src.note) + '-outside.pdf');
        put(outside, PDF_OTHER);
        dirs.push(outside);
        const attId = src.fm.registerTreeFile('att.pdf', 'att.pdf', null, 0, PDF_OTHER);
        const c = readCanvas(src.fp);
        for (const s of ['files/shared.pdf', 'files/node.pdf', 'files/md-linked.pdf', 'files/att.pdf', 'files/../files/dotdot.pdf', `../${path.basename(outside)}`]) {
            CM.addItem(c, 'file', { x: 0, y: 400, src: s, name: path.basename(s) });
        }
        expect(src.fm.saveCanvasFile(src.fp, CM.serializeCanvas(c)).ok).toBe(true);
        addOtherCanvas(src.fm, 'ほかのボード', ['files/shared.pdf']);
        const outPath = src.fm.createFile('計画', null, null);
        const out = JSON.parse(fs.readFileSync(outPath, 'utf8'));
        const nid = Object.keys(out.nodes)[0] || 'n1';
        out.nodes[nid] = Object.assign(out.nodes[nid] || { id: nid, parentId: null, children: [], text: '' }, { filePath: 'files/node.pdf' });
        if (!out.rootIds.includes(nid)) { out.rootIds.push(nid); }
        fs.writeFileSync(outPath, JSON.stringify(out, null, 2));
        const mdPath = src.fm.createMarkdownFile('メモ', null, null);
        fs.writeFileSync(mdPath, '# メモ\n\n[資料](files/md-linked.pdf)\n');

        await src.fm.deleteFile(src.fp);
        expect(fs.existsSync(src.fp)).toBe(false);
        // この canvas だけが使う実体はゴミ箱へ（完全には消さない）
        for (const n of ['報告書.pdf', 'data.xlsx']) {
            expect(fs.existsSync(path.join(src.note, 'files', n)), n).toBe(false);
            expect(trashed).toContain(path.join(src.note, 'files', n));
        }
        // ほかで使う実体・ツリーの添付・`..` の src（数えない・消さない）は残す
        for (const n of ['shared.pdf', 'node.pdf', 'md-linked.pdf', 'att.pdf', 'dotdot.pdf']) {
            expect(fs.existsSync(path.join(src.note, 'files', n)), n).toBe(true);
            expect(trashed).not.toContain(path.join(src.note, 'files', n));
        }
        expect(fs.readFileSync(outside)).toEqual(PDF_OTHER);
        expect(new NotesFileManager(src.note).loadStructure().items[attId]).toMatchObject({ type: 'file', ext: 'file', filename: 'att.pdf' });
    });

    test('R2-AC-7: Clean Unused Files はファイルのカードの実体を使用中と数える（壊れた JSON の canvas がある note は候補を出さない・新しい version の canvas のものも数える）', async () => {
        const src = setupNoteWithFileCards('r2-cleanup-');
        put(path.join(src.note, 'files', 'unused.pdf'), PDF_OTHER);
        put(path.join(src.note, 'files', 'broken-used.pdf'), PDF_OTHER);
        put(path.join(src.note, 'files', 'future-used.pdf'), PDF_OTHER);
        put(path.join(src.note, 'files', 'dotdot.pdf'), PDF_OTHER);
        put(path.join(src.note, 'broken.canvas'), '{ "version": 2, "items": [ {"id":"f","type":"file","src":"files/broken-used.pdf","name":"b.pdf"} ');
        put(path.join(src.note, 'future.canvas'), JSON.stringify({ version: 99, items: [{ id: 'f', type: 'file', src: 'files/future-used.pdf' }] }));
        addOtherCanvas(src.fm, '変な src', ['files/../files/dotdot.pdf']);
        new NotesFileManager(src.note).loadStructure();

        // spec 20261207-1323-cleanup-reference-safety D4: 壊れた（書きかけかもしれない）canvas がある note は候補を 1 つも出さない
        const scanBroken = await H.cleanup.scanNoteCleanup(src.note);
        expect(scanBroken.candidates).toEqual([]);
        expect(scanBroken.skipped.map((s: any) => s.kind)).toContain('canvas-unreadable');

        // 壊れた canvas を消した後: 新しい version の canvas のカードの実体は使用中。`..` の src は Fractal が開かない・運ばないが、
        // 消すかどうかは多めに数える側（spec 20261207-1323 D2 / D4 — note の中を指すので残す）
        fs.unlinkSync(path.join(src.note, 'broken.canvas'));
        const cands = await scanSingleNoteCore(src.note);
        const orphanFiles = cands.filter((x: any) => x.type === 'orphan-file').map((x: any) => path.basename(x.absPath)).sort();
        expect(orphanFiles).toEqual(['broken-used.pdf', 'unused.pdf']);
        const orphanImages = cands.filter((x: any) => x.type === 'orphan-image').map((x: any) => path.basename(x.absPath));
        expect(orphanImages).not.toContain('a.png');
    });

    test('R2-AC-7: Clean Unused Files は .md のファイルのカードと、この版が知らない種類の item・欄が指す実体を未使用にしない。ほかの item を別の note へ移しても、それらが使う実体は元に残す', async () => {
        const src = setupNoteWithFileCards('r2-cleanup-unknown-');
        put(path.join(src.note, 'files', 'notes.md'), '# 置いた md\n');
        put(path.join(src.note, 'files', 'clip.mp4'), 'MP4');
        put(path.join(src.note, 'images', 'h.webp'), 'WEBP');
        put(path.join(src.note, 'images', 'bg.png'), PNG_OTHER);
        put(path.join(src.note, 'files', 'unused.md'), '# 使っていない\n');
        const c = readCanvas(src.fp);
        CM.addItem(c, 'file', { x: 0, y: 400, src: 'files/notes.md', name: 'notes.md' });
        // 新しい版が version を上げずに足した種類・欄（D2 — この版は残すだけ）
        c.items.push({ id: 'v1', type: 'video', x: 0, y: 500, w: 160, h: 90, src: 'files/clip.mp4' });
        c.items.push({ id: 'h1', type: 'hologram', x: 200, y: 500, w: 160, h: 90, media: { src: 'images/h.webp' } });
        c.items.find((it: any) => it.type === 'sticky').background = { src: 'images/bg.png' };
        expect(src.fm.saveCanvasFile(src.fp, JSON.stringify(c)).ok).toBe(true);

        const cands = (await scanSingleNoteCore(src.note)).map((x: any) => path.relative(src.note, x.absPath));
        for (const used of ['files/notes.md', 'files/clip.mp4', 'images/h.webp', 'images/bg.png']) { expect(cands, used).not.toContain(used); }
        expect(cands).toContain('files/unused.md');   // 使っていないものは今までどおり候補

        // ほかの item（同じ実体を 📎 に持つ .out）を別の note へ移す: canvas の知らない item がまだ使うので元に残す
        const outPath = src.fm.createFile('計画', null, null);
        const out = JSON.parse(fs.readFileSync(outPath, 'utf8'));
        const nid = Object.keys(out.nodes)[0] || 'n1';
        out.nodes[nid] = Object.assign(out.nodes[nid] || { id: nid, parentId: null, children: [], text: '' }, { filePath: 'files/clip.mp4' });
        if (!out.rootIds.includes(nid)) { out.rootIds.push(nid); }
        fs.writeFileSync(outPath, JSON.stringify(out, null, 2));
        const dst = tmp('r2-cleanup-unknown-dst-');
        new NotesFileManager(dst).loadStructure();
        expect(await src.fm.moveFileItemToOtherNote(path.basename(outPath, '.out'), dst)).toBeTruthy();
        expect(fs.readFileSync(path.join(dst, 'files', 'clip.mp4'), 'utf8')).toBe('MP4');
        expect(fs.readFileSync(path.join(src.note, 'files', 'clip.mp4'), 'utf8')).toBe('MP4');
    });

    test('R2-AC-7: この版が知らない種類の item が指す実体も、別の note への移動・複製で同じ名前のまま運ぶ。名前が変わるとき（同じ note の Duplicate・移動先に同じ名前）は src を書き換えられないので断り、何も作らない', async () => {
        const src = setupNoteWithFileCards('r2-unknown-carry-');
        put(path.join(src.note, 'files', 'clip.mp4'), 'MP4');
        put(path.join(src.note, 'images', 'h.webp'), 'WEBP');
        const c = readCanvas(src.fp);
        c.items.push({ id: 'v1', type: 'video', x: 0, y: 500, w: 160, h: 90, src: 'files/clip.mp4' });
        c.items.push({ id: 'h1', type: 'hologram', x: 200, y: 500, w: 160, h: 90, media: { src: 'images/h.webp' } });
        expect(src.fm.saveCanvasFile(src.fp, JSON.stringify(c)).ok).toBe(true);
        const listing = (d: string) => execFileSync('find', ['.', '-mindepth', '1'], { cwd: d, encoding: 'utf8' }).split('\n').filter(Boolean).sort();
        const before = listing(src.note);

        // 同じ note の Duplicate: 写しは別の名前になる → 断る
        expect(duplicateTreeItemEntity(src.fm, src.id)).toBeFalsy();
        expect(listing(src.note)).toEqual(before);
        // 移動先に同じ名前の別のファイル: 断る（元も移動先もそのまま）
        const dst1 = tmp('r2-unknown-dst1-');
        put(path.join(dst1, 'files', 'clip.mp4'), 'OTHER');
        new NotesFileManager(dst1).loadStructure();
        const dst1Before = listing(dst1);
        expect(src.fm.copyCanvasToOtherNote(src.id, dst1)).toBeFalsy();
        expect(await src.fm.moveFileItemToOtherNote(src.id, dst1)).toBeFalsy();
        expect(listing(dst1)).toEqual(dst1Before);
        expect(fs.readFileSync(path.join(dst1, 'files', 'clip.mp4'), 'utf8')).toBe('OTHER');
        expect(listing(src.note)).toEqual(before);

        // 空いていれば同じ名前で運ぶ（移動 — 元の実体はほかで使っていないので消える）。知らない item の中身はそのまま
        const dst2 = tmp('r2-unknown-dst2-');
        new NotesFileManager(dst2).loadStructure();
        const newId = await src.fm.moveFileItemToOtherNote(src.id, dst2);
        expect(newId).toBeTruthy();
        const moved = readCanvas(path.join(dst2, `${newId}.canvas`));
        expect(moved.items.find((it: any) => it.id === 'v1')).toEqual({ id: 'v1', type: 'video', x: 0, y: 500, w: 160, h: 90, src: 'files/clip.mp4' });
        expect(moved.items.find((it: any) => it.id === 'h1').media).toEqual({ src: 'images/h.webp' });
        expect(fs.readFileSync(path.join(dst2, 'files', 'clip.mp4'), 'utf8')).toBe('MP4');
        expect(fs.readFileSync(path.join(dst2, 'images', 'h.webp'), 'utf8')).toBe('WEBP');
        expect(fs.existsSync(path.join(src.note, 'files', 'clip.mp4'))).toBe(false);
        expect(fs.existsSync(path.join(src.note, 'images', 'h.webp'))).toBe(false);
    });

    test('R2-AC-7: note の外の canvas の取り込み（linkedfd・Finder のフォルダ）でもファイルのカードの実体を note の files/ へ写し、src を書き換える（元は触らない）', async () => {
        const L = setupLinkedfd('r2-fv-');
        put(path.join(L.fd, 'boards', 'files', '仕様書.pdf'), PDF_A);
        const extCanvas = path.join(L.fd, 'boards', 'board.canvas');
        const c = readCanvas(extCanvas);
        CM.addItem(c, 'file', { x: 0, y: 500, src: 'files/仕様書.pdf', name: '仕様書.pdf', size: PDF_A.length });
        CM.addItem(c, 'file', { x: 0, y: 600, src: 'files/missing.pdf', name: 'missing.pdf' });
        fs.writeFileSync(extCanvas, CM.serializeCanvas(c));
        put(path.join(L.note, 'files', '仕様書.pdf'), PDF_OTHER);   // note に同じ名前の別のファイル — 上書きしない
        const before = snapshotDir(L.fd);
        const { deps, calls } = fvDeps();
        expect(await H.mh.folderViewMoveToTree(L.fm, L.linkId, 'boards/board.canvas', null, 0, deps, noSender)).toBe(true);
        const item = canvasItemsOf(L.fm)[0];
        const got = readCanvas(path.join(L.note, `${item.id}.canvas`));
        expect(got.version).toBe(2);
        expect(fileCards(got)).toEqual([['files/仕様書-1.pdf', '仕様書.pdf'], ['files/missing.pdf', 'missing.pdf']]);
        expect(fs.readFileSync(path.join(L.note, 'files', '仕様書.pdf'))).toEqual(PDF_OTHER);
        expect(fs.readFileSync(path.join(L.note, 'files', '仕様書-1.pdf'))).toEqual(PDF_A);
        expect(snapshotDir(L.fd)).toEqual(before);
        expect(calls.trash).toEqual([]);
        expect(trashed).toEqual([]);
    });
});
