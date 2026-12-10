/**
 * canvas-file-card-host.spec.ts — キャンバスのファイルのカードの host（spec 20261207-0011-canvas-round2 D1 / D3 / D9 / AC-2）
 *
 * R2-AC-2（host 側）: 画像でないファイルを置くと note の files/ に写ってファイルのカードの src になり（data URL = ボタン・貼り付け・D&D /
 * パス = 貼ったパス・Explorer の D&D — どちらも notes-canvas-host の 1 つの書き方）、ダブルクリックの開く依頼は src が note の files/ の
 * 中の普通のファイルのときだけ、ツリーの添付と同じ開き方へ渡す（`..`・外・無いものは開かない — L-20261202-content-links-open-external）。
 *
 * host は本物（NotesFileManager + handleNotesMessage・VS Code 単体の CanvasProvider — mock は vscode だけ）。
 * Notes の通し（webview の本物の canvas ⇄ 本物の host）は test/html/standalone-notes.html（canvas-images-e2e.spec.ts と同じ往復）。
 * webview だけの振る舞い（カードの描画・ボタン・貼り付け・D&D の口）は test/specs/canvas-file-card.spec.ts。
 */
import { test, expect, Page } from '@playwright/test';
import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { pathToFileURL } from 'url';
import {
    resolveCanvasPastePaths, CANVAS_MAX_FILE_BYTES, CANVAS_MAX_PASTE_FILES, CanvasPasteImageTarget,
} from '../../src/shared/notes-canvas-host';

// eslint-disable-next-line @typescript-eslint/no-var-requires
const CM = require('../../src/shared/canvas-model.js');

const ROOT = path.resolve(__dirname, '../..');
const PDF = Buffer.from('%PDF-1.4\n報告書の中身\n%%EOF\n', 'utf8');
const XLSX = Buffer.from('PK\u0003\u0004 data', 'utf8');
const PNG_B64 = 'iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAIAAAB7QOjdAAAAD0lEQVR4nGP4z8DAwPAfAAcAAf9+CLHQAAAAAElFTkSuQmCC';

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
test.afterAll(() => { for (const d of dirs) { try { fs.rmSync(d, { recursive: true, force: true }); } catch { /* noop */ } } });

const dataUrlOf = (buf: Buffer, mime: string) => `data:${mime};base64,${buf.toString('base64')}`;
const readCanvas = (p: string): any => JSON.parse(fs.readFileSync(p, 'utf8'));
const fileItems = (p: string): any[] => readCanvas(p).items.filter((it: any) => it.type === 'file');

function loadNotesHost(): any {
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
            mh: require('../../src/shared/notes-message-handler'),
        };
    } finally { Module._load = o; }
}
const NH = loadNotesHost();

/** note に canvas を 1 枚（台帳に登録）。本物の handleNotesMessage に送る口と、host の返事・知らせ・開いたものの記録 */
function setupNote(prefix: string) {
    const note = tmp(prefix);
    const fm = new NH.NotesFileManager(note);
    fm.loadStructure();
    const cv: string = fm.createCanvasFile('資料', null, null);
    const posted: any[] = [];
    const errors: string[] = [];
    const opened: string[] = [];
    const sender = { postMessage: (m: unknown) => { posted.push(JSON.parse(JSON.stringify(m))); } };
    const platform: any = {
        getAllNoteFolders: () => [note],
        showErrorMessage: (t: string) => { errors.push(t); },
        showInformationMessage: () => { /* noop */ },
        // ツリーの添付と同じ開き方（notesEditorProvider: note の files/ からの相対パス → Fractal のビューア / OS の既定）
        openNoteFilesExternal: async (rel: string) => { opened.push(rel); },
    };
    const send = (msg: any) => NH.mh.handleNotesMessage(msg, fm, sender, platform);
    const reply = (type: string, requestId?: string) => posted.filter((m) => m.type === type && (requestId === undefined || m.requestId === requestId)).pop();
    return { note, fm, cv, posted, errors, opened, send, reply };
}

test.describe('R2-AC-2 host: ファイルのカードの保存（data URL）', () => {
    test('R2-AC-2: 画像でないファイル（asFile）は note の files/ へ元の名前で写し（同じ名前・壊れた symlink は避けて空いた名前 — 上書きしない）、{ src, name, size } を返す。名前は files/ の中に収める。画像の保存は今までどおり', async () => {
        const e = setupNote('r2-save-');
        await e.send({ type: 'notesSaveCanvasImage', filePath: e.cv, requestId: 'f1', asFile: true, dataUrl: dataUrlOf(PDF, 'application/pdf'), fileName: '報告書.pdf' });
        expect(e.reply('canvasImageSaved', 'f1')).toEqual({ type: 'canvasImageSaved', filePath: e.cv, requestId: 'f1', asFile: true, src: 'files/報告書.pdf', name: '報告書.pdf', size: PDF.length });
        expect(fs.readFileSync(path.join(e.note, 'files', '報告書.pdf'))).toEqual(PDF);
        // 同じ名前 → 空いた名前（前のものはそのまま）
        await e.send({ type: 'notesSaveCanvasImage', filePath: e.cv, requestId: 'f2', asFile: true, dataUrl: dataUrlOf(XLSX, 'application/octet-stream'), fileName: '報告書.pdf' });
        expect(e.reply('canvasImageSaved', 'f2')).toMatchObject({ asFile: true, src: 'files/報告書-1.pdf', name: '報告書.pdf', size: XLSX.length });
        expect(fs.readFileSync(path.join(e.note, 'files', '報告書.pdf'))).toEqual(PDF);
        // 壊れた symlink の名前も使われている（先をたどって書かない — 'wx'）
        fs.symlinkSync(path.join(e.note, 'no-such-target'), path.join(e.note, 'files', 'memo.txt'));
        await e.send({ type: 'notesSaveCanvasImage', filePath: e.cv, requestId: 'f3', asFile: true, dataUrl: dataUrlOf(Buffer.from('メモ'), 'text/plain'), fileName: 'memo.txt' });
        expect(e.reply('canvasImageSaved', 'f3')).toMatchObject({ src: 'files/memo-1.txt' });
        expect(fs.existsSync(path.join(e.note, 'no-such-target'))).toBe(false);
        expect(fs.lstatSync(path.join(e.note, 'files', 'memo.txt')).isSymbolicLink()).toBe(true);
        // 名前は files/ の中に収める（区切り・`..`・使えない文字・先頭の点。表示の名前は元の最後の段）
        const names: Array<[string, string, string]> = [
            ['../../evil.sh', 'files/evil.sh', 'evil.sh'],
            ['a:b*c?.txt', 'files/a_b_c_.txt', 'a:b*c?.txt'],
            ['.env', 'files/env', '.env'],
            ['', 'files/file', 'file'],
        ];
        for (const [i, [fileName, src, name]] of names.entries()) {
            await e.send({ type: 'notesSaveCanvasImage', filePath: e.cv, requestId: 'n' + i, asFile: true, dataUrl: dataUrlOf(Buffer.from('x'), 'application/octet-stream'), fileName });
            expect(e.reply('canvasImageSaved', 'n' + i), fileName).toMatchObject({ src, name });
        }
        expect(fs.readdirSync(e.note).filter((f) => !/\.canvas$|^outline\.note$|^files$/.test(f))).toEqual([]);   // note の直下・外に書かない
        expect(e.errors).toEqual([]);
        // 画像の保存（asFile なし）は今までどおり画像だけ（画像でない data は not-image — files/ にも書かない）
        await e.send({ type: 'notesSaveCanvasImage', filePath: e.cv, requestId: 'i1', dataUrl: dataUrlOf(Buffer.from('x'), 'text/plain'), fileName: 'x.txt' });
        expect(e.reply('canvasImageSaved', 'i1')).toMatchObject({ error: 'not-image' });
        expect(e.reply('canvasImageSaved', 'i1').asFile).toBeUndefined();
        await e.send({ type: 'notesSaveCanvasImage', filePath: e.cv, requestId: 'i2', dataUrl: `data:image/png;base64,${PNG_B64}`, fileName: 'shot.png' });
        expect(e.reply('canvasImageSaved', 'i2')).toMatchObject({ src: 'images/shot.png' });
        expect(fs.existsSync(path.join(e.note, 'files', 'x.txt'))).toBe(false);
    });

    test('R2-AC-2: 大きさの上限はツリーの添付の取り込みと同じ 50MB（超えたら書かずに too-large を知らせる — D9）。壊れた data URL・note に無い canvas は書かない', async () => {
        // 上限はツリーの添付の取り込み（notes-file-panel.js の MAX_ATTACH_BYTES）と webview（canvas.js の MAX_FILE_BYTES）と同じ
        const mb = (file: string, re: RegExp) => { const m = re.exec(fs.readFileSync(path.join(ROOT, file), 'utf8')); return m ? Number(m[1]) * 1024 * 1024 : NaN; };
        expect(CANVAS_MAX_FILE_BYTES).toBe(50 * 1024 * 1024);
        expect(mb('src/shared/notes-file-panel.js', /var MAX_ATTACH_BYTES = (\d+) \* 1024 \* 1024/)).toBe(CANVAS_MAX_FILE_BYTES);
        expect(mb('src/webview/canvas.js', /var MAX_FILE_BYTES = (\d+) \* 1024 \* 1024/)).toBe(CANVAS_MAX_FILE_BYTES);

        const e = setupNote('r2-save-limit-');
        const big = 'data:application/zip;base64,' + 'A'.repeat(Math.ceil((CANVAS_MAX_FILE_BYTES + 3) / 3) * 4);
        await e.send({ type: 'notesSaveCanvasImage', filePath: e.cv, requestId: 'b1', asFile: true, dataUrl: big, fileName: 'big.zip' });
        expect(e.reply('canvasImageSaved', 'b1')).toMatchObject({ asFile: true, error: 'too-large' });
        expect(e.reply('canvasImageSaved', 'b1').src).toBeUndefined();
        expect(e.errors.length).toBe(1);
        expect(fs.existsSync(path.join(e.note, 'files', 'big.zip'))).toBe(false);
        for (const [i, bad] of ['data:application/pdf,plain', 'data:application/pdf;base64,@@@', 'https://example.com/a.pdf', 42].entries()) {
            await e.send({ type: 'notesSaveCanvasImage', filePath: e.cv, requestId: 'x' + i, asFile: true, dataUrl: bad, fileName: 'a.pdf' });
            expect(e.reply('canvasImageSaved', 'x' + i), String(bad)).toMatchObject({ asFile: true, error: 'invalid-data-url' });
        }
        expect(fs.existsSync(path.join(e.note, 'files', 'a.pdf'))).toBe(false);
        // canvas が note に無い（消した）: 書かない
        const prev = NH.NotesFileManager.trashImpl;
        NH.NotesFileManager.trashImpl = async (abs: string, opts: { recursive: boolean }) => { fs.rmSync(abs, { recursive: opts.recursive, force: true }); };
        try { await e.fm.deleteFile(e.cv); } finally { NH.NotesFileManager.trashImpl = prev; }
        await e.send({ type: 'notesSaveCanvasImage', filePath: e.cv, requestId: 'g1', asFile: true, dataUrl: dataUrlOf(PDF, 'application/pdf'), fileName: 'gone.pdf' });
        expect(e.reply('canvasImageSaved', 'g1')).toMatchObject({ error: 'not-registered' });
        expect(fs.existsSync(path.join(e.note, 'files', 'gone.pdf'))).toBe(false);
    });
});

test.describe('R2-AC-2 host: 貼った / 落としたパス → ファイルのカード', () => {
    test('R2-AC-2: 画像でないファイルのパス（絶対パス・file://・~/）は note の files/ へ写して fileSrc・名前・大きさ。フォルダ・FIFO・無いファイルは写さない（symlink は先をたどる）。50MB 超は too-large。md はリンクのまま、ツリーの添付・canvas のパスは写さない', async () => {
        const e = setupNote('r2-paths-');
        const ext = tmp('r2-paths-ext-');
        put(path.join(ext, '報告書.pdf'), PDF);
        put(path.join(ext, 'fake.png'), 'これは画像ではない');
        put(path.join(ext, 'outside.md'), '# note の外の md\n');
        fs.mkdirSync(path.join(ext, 'folder'));
        fs.symlinkSync(path.join(ext, '報告書.pdf'), path.join(ext, 'link.pdf'));
        fs.symlinkSync(path.join(ext, 'folder'), path.join(ext, 'dirlink.pdf'));
        execFileSync('mkfifo', [path.join(ext, 'pipe.pdf')]);
        fs.writeFileSync(path.join(ext, 'big.iso'), '');
        fs.truncateSync(path.join(ext, 'big.iso'), CANVAS_MAX_FILE_BYTES + 1);   // 中身を読まずに大きさで断る
        const mdPath: string = e.fm.createMarkdownFile('メモ', null, null);
        const attId: string = e.fm.registerTreeFile('添付.pdf', '添付.pdf', null, 0, PDF);
        const attPath = path.join(e.note, 'files', e.fm.getStructure().items[attId].filename);
        put(path.join(ext, 'メモ 1.txt'), 'メモ');
        const paths = [
            path.join(ext, '報告書.pdf'),
            pathToFileURL(path.join(ext, 'link.pdf')).href,
            `"${path.join(ext, 'メモ 1.txt')}"`,   // Finder の「パス名をコピー」の引用符付き
            path.join(ext, 'fake.png'),
            path.join(ext, 'outside.md'),
            mdPath,
            path.join(ext, 'folder'),
            path.join(ext, 'dirlink.pdf'),
            path.join(ext, 'pipe.pdf'),
            path.join(ext, 'none.pdf'),
            path.join(ext, 'big.iso'),
            attPath,
            e.cv,
        ];
        await e.send({ type: 'notesResolveCanvasPastePaths', filePath: e.cv, requestId: 'p1', paths });
        const results = e.reply('canvasPastePathsResolved', 'p1').results;
        expect(results.map((r: any) => r.path)).toEqual(paths);   // 受け取った文字のまま・同じ順
        expect(results[0]).toEqual({ path: paths[0], link: null, fileSrc: 'files/報告書.pdf', fileName: '報告書.pdf', fileSize: PDF.length });
        expect(results[1]).toMatchObject({ fileSrc: 'files/link.pdf', fileName: 'link.pdf', fileSize: PDF.length });   // symlink は先の中身
        expect(results[2]).toMatchObject({ fileSrc: 'files/メモ 1.txt', fileName: 'メモ 1.txt' });
        expect(results[3]).toMatchObject({ fileSrc: 'files/fake.png', fileName: 'fake.png' });   // 拡張子だけ画像 = 画像の item にはしない
        expect(results[3].imageSrc).toBeUndefined();
        expect(results[4]).toMatchObject({ fileSrc: 'files/outside.md', fileName: 'outside.md' });   // note に無い md
        expect(results[5]).toEqual({ path: mdPath, link: `fractal://note/${encodeURIComponent(path.basename(e.note))}/md/${path.basename(mdPath, '.md')}` });
        for (const i of [6, 7, 8, 9]) { expect(results[i], paths[i]).toEqual({ path: paths[i], link: null }); }   // フォルダ・フォルダへの symlink・FIFO・無い
        expect(results[10]).toEqual({ path: paths[10], link: null, fileError: 'too-large' });
        expect(results[11]).toEqual({ path: attPath, link: null });   // ツリーの添付は写さない（同じ実体の写しを作らない）
        expect(results[12]).toEqual({ path: e.cv, link: null });       // 登録済みの canvas も
        expect(fs.readdirSync(path.join(e.note, 'files')).sort()).toEqual(['fake.png', 'メモ 1.txt', 'link.pdf', 'outside.md', '報告書.pdf', path.basename(attPath)].sort());
        expect(fs.readFileSync(path.join(e.note, 'files', 'link.pdf'))).toEqual(PDF);
        expect(fs.existsSync(path.join(ext, '報告書.pdf'))).toBe(true);   // 元は残す
        expect(e.errors.length).toBe(1);   // too-large を 1 回知らせる

        // 写す先（fileDir）を渡さなければ今までどおり文字の付箋（画像・md のリンクは今までどおり）
        const target: CanvasPasteImageTarget = { canvasPath: e.cv, imageDir: path.join(e.note, 'images') };
        expect(resolveCanvasPastePaths([e.note], [path.join(ext, '報告書.pdf')], target)).toEqual([{ path: path.join(ext, '報告書.pdf'), link: null }]);
        // 1 回に写すのは CANVAS_MAX_PASTE_FILES 件まで（超えた行は文字の付箋のまま）
        const many = Array.from({ length: CANVAS_MAX_PASTE_FILES + 2 }, () => path.join(ext, '報告書.pdf'));
        const rs = resolveCanvasPastePaths([e.note], many, { ...target, fileDir: path.join(e.note, 'files-many') });
        expect(rs.filter((r) => r.fileSrc).length).toBe(CANVAS_MAX_PASTE_FILES);
        expect(rs.slice(CANVAS_MAX_PASTE_FILES)).toEqual([{ path: many[0], link: null }, { path: many[0], link: null }]);
    });

    test('R2-AC-2: symlink の先が名前と違う種類のファイル（avatar.png → 鍵・report.pdf → 鍵）は files/ にも写さず文字の付箋（拡張子だけ画像の別のファイルを note に写さない守りを、本番と同じく files/ を渡しても保つ）。同じ種類の先（link.pdf → 報告書.pdf）・中身が画像でない普通の .png は今までどおりファイルのカード', async () => {
        const e = setupNote('r2-paths-symlink-');
        const ext = tmp('r2-paths-symlink-ext-');
        put(path.join(ext, 'secret', 'id_rsa'), 'BEGIN PRIVATE KEY');
        put(path.join(ext, 'secret', 'secret.txt'), 'BEGIN PRIVATE KEY');
        put(path.join(ext, '報告書.pdf'), PDF);
        put(path.join(ext, 'fake.png'), 'これは画像ではない');
        fs.symlinkSync(path.join(ext, 'secret', 'id_rsa'), path.join(ext, 'avatar.png'));
        fs.symlinkSync(path.join(ext, 'secret', 'secret.txt'), path.join(ext, 'secret-link.png'));
        fs.symlinkSync(path.join(ext, 'secret', 'id_rsa'), path.join(ext, 'report.pdf'));
        fs.symlinkSync(path.join(ext, '報告書.pdf'), path.join(ext, 'link.pdf'));
        const paths = ['avatar.png', 'secret-link.png', 'report.pdf', 'link.pdf', 'fake.png'].map((n) => path.join(ext, n));
        // Notes（notesResolveCanvasPastePaths — 本物の host は files/ を渡す）
        await e.send({ type: 'notesResolveCanvasPastePaths', filePath: e.cv, requestId: 's1', paths });
        const results = e.reply('canvasPastePathsResolved', 's1').results;
        for (const i of [0, 1, 2]) { expect(results[i], paths[i]).toEqual({ path: paths[i], link: null }); }
        expect(results[3]).toMatchObject({ fileSrc: 'files/link.pdf', fileName: 'link.pdf', fileSize: PDF.length });
        expect(results[4]).toMatchObject({ fileSrc: 'files/fake.png', fileName: 'fake.png' });
        expect(fs.readdirSync(path.join(e.note, 'files')).sort()).toEqual(['fake.png', 'link.pdf']);
        expect(fs.existsSync(path.join(e.note, 'images'))).toBe(false);
        // 正典を直接（files/ と images/ を渡す — VS Code 単体の canvas と同じ形）
        const target: CanvasPasteImageTarget = { canvasPath: e.cv, imageDir: path.join(e.note, 'images2'), fileDir: path.join(e.note, 'files2') };
        expect(resolveCanvasPastePaths([e.note], paths.slice(0, 3), target)).toEqual(paths.slice(0, 3).map((p) => ({ path: p, link: null })));
        expect(fs.existsSync(path.join(e.note, 'files2'))).toBe(false);
        expect(fs.existsSync(path.join(e.note, 'images2'))).toBe(false);
    });
});

test.describe('R2-AC-2 host: ファイルのカードを開く', () => {
    test('R2-AC-2: ダブルクリック（notesOpenCanvasFile）は src が note の files/ の中の普通のファイルのときだけ、ツリーの添付と同じ開き方（openNoteFilesExternal）に渡す。`..`・絶対パス・スキーム・files/ の外・無いもの・フォルダ・note の外の canvas は開かずに知らせる', async () => {
        const e = setupNote('r2-open-');
        put(path.join(e.note, 'files', '報告書.pdf'), PDF);
        put(path.join(e.note, 'files', 'sub', 'x.txt'), 'x');
        fs.mkdirSync(path.join(e.note, 'files', 'Tool.app'), { recursive: true });
        put(path.join(e.note, 'images', 'a.png'), Buffer.from(PNG_B64, 'base64'));
        const secret = path.basename(e.note) + '-secret.txt';   // note の隣（外）のファイル
        put(path.join(path.dirname(e.note), secret), 'secret');
        dirs.push(path.join(path.dirname(e.note), secret));

        await e.send({ type: 'notesOpenCanvasFile', filePath: e.cv, src: 'files/報告書.pdf' });
        await e.send({ type: 'notesOpenCanvasFile', filePath: e.cv, src: 'files/sub/x.txt' });
        expect(e.opened).toEqual(['報告書.pdf', 'sub/x.txt']);
        expect(e.errors).toEqual([]);

        const refused = ['files/../outline.note', `../${secret}`, `files/../../${secret}`, path.join(e.note, 'files', '報告書.pdf'), '/etc/passwd',
            'file:///etc/passwd', 'https://example.com/a.pdf', 'images/a.png', 'files/none.pdf', 'files/Tool.app', 'files', '', 42];
        for (const src of refused) { await e.send({ type: 'notesOpenCanvasFile', filePath: e.cv, src }); }
        // note の外（別のフォルダ）の canvas の src は解かない
        const other = tmp('r2-open-other-');
        put(path.join(other, 'files', '報告書.pdf'), PDF);
        await e.send({ type: 'notesOpenCanvasFile', filePath: path.join(other, 'x.canvas'), src: 'files/報告書.pdf' });
        await e.send({ type: 'notesOpenCanvasFile', filePath: path.join(e.note, 'files', 'x.canvas'), src: '報告書.pdf' });   // サブフォルダの canvas
        expect(e.opened).toEqual(['報告書.pdf', 'sub/x.txt']);
        expect(e.errors.length).toBe(refused.length + 2);

        // 実体があるか（「見つかりません」— 開けない src も missing）
        await e.send({ type: 'notesResolveCanvasFiles', filePath: e.cv, srcs: ['files/報告書.pdf', 'files/none.pdf', `../${secret}`, 'files/Tool.app', 7] });
        // spec 20261211-0047-canvas-sidepanel-open D1: viewer = Fractal のビューア（サイドパネル）で見られるか（見つからないものも拡張子で）
        expect(e.reply('canvasFilesResolved').results).toEqual([
            { src: 'files/報告書.pdf', missing: false, size: PDF.length, viewer: true },
            { src: 'files/none.pdf', missing: true, viewer: true },
            { src: `../${secret}`, missing: true, viewer: true },
            { src: 'files/Tool.app', missing: true, viewer: false },
        ]);
        expect(e.reply('canvasFilesResolved').filePath).toBe(e.cv);
        await e.send({ type: 'notesResolveCanvasFiles', filePath: path.join(other, 'x.canvas'), srcs: ['files/報告書.pdf'] });
        expect(e.reply('canvasFilesResolved').results).toEqual([{ src: 'files/報告書.pdf', missing: true }]);
    });
});

// ═══════════════════════════════════════════════════════════════════════════
// VS Code 単体（custom editor — src/canvasProvider.ts）: 置き場は .out 単体の添付と同じ規則の files/
// ═══════════════════════════════════════════════════════════════════════════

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

/** 本物の CanvasProvider を vscode の stub で開く（webview は postMessage の記録・host へは receive で送る） */
async function openStandalone(prefix: string) {
    const dir = tmp(prefix);
    const canvasPath = path.join(dir, 'board.canvas');
    const v0 = CM.serializeCanvas(CM.createCanvas({ id: 'board', title: 'board' }));
    fs.writeFileSync(canvasPath, v0);
    const state = { posted: [] as any[], commands: [] as any[][], external: [] as string[], errors: [] as string[], warnings: [] as string[], receive: null as null | ((m: any) => Promise<void> | void) };
    const uriOf = (p: string) => ({ fsPath: p, scheme: 'file', toString: () => 'file://' + p });
    const document = { uri: uriOf(canvasPath), getText: () => v0, get lineCount() { return v0.split('\n').length; }, positionAt: (n: number) => ({ offset: n }), isDirty: false, save: async () => true };
    const noop = { dispose: () => { /* noop */ } };
    const vscodeNs: any = {
        Uri: { file: (p: string) => uriOf(p), joinPath: (b: any, ...parts: string[]) => uriOf(path.join(b.fsPath, ...parts)), parse: (s: string) => ({ toString: () => s }) },
        Range: class { constructor(..._a: unknown[]) { /* noop */ } },
        WorkspaceEdit: class { replace() { /* noop */ } },
        RelativePattern: class { constructor(..._a: unknown[]) { /* noop */ } },
        TextDocumentChangeReason: { Undo: 1, Redo: 2 },
        workspace: {
            getConfiguration: () => ({ get: (_k: string, d: unknown) => d }),
            applyEdit: async () => true,
            onDidChangeTextDocument: () => noop,
            onDidChangeConfiguration: () => noop,
            createFileSystemWatcher: () => ({ onDidChange: () => noop, dispose: () => { /* noop */ } }),
            fs: { readFile: async () => new TextEncoder().encode(v0) },
        },
        window: {
            showErrorMessage: (m: string) => { state.errors.push(m); return undefined; },
            showWarningMessage: (m: string) => { state.warnings.push(m); return undefined; },
            showInformationMessage: () => undefined,
        },
        commands: { executeCommand: async (...a: any[]) => { state.commands.push(a); } },
        env: { language: 'en', openExternal: async (u: any) => { state.external.push(u.fsPath); return true; } },
        ViewColumn: {},
        EventEmitter: class { event = () => noop; fire() { /* noop */ } },
    };
    const webview: any = {
        html: '', options: {}, cspSource: 'vscode-resource:',
        asWebviewUri: (u: any) => ({ toString: () => 'vscode-resource:' + u.fsPath }),
        postMessage: (m: any) => { state.posted.push(JSON.parse(JSON.stringify(m))); return Promise.resolve(true); },
        onDidReceiveMessage: (h: any) => { state.receive = h; return noop; },
    };
    const panel: any = { webview, active: true, visible: true, onDidChangeViewState: () => noop, onDidDispose: () => noop };
    const mod = loadProvider(vscodeNs);
    const provider = new mod.CanvasProvider({ extensionUri: { fsPath: '/ext' }, globalState: { get: () => true } } as any, { getNoteFolders: () => [] });
    await provider.resolveCustomTextEditor(document as any, panel, {} as any);
    return { dir, canvasPath, state };
}

test.describe('R2-AC-2 host: VS Code 単体の canvas', () => {
    test('R2-AC-2: 単体の canvas — 画像でないファイル・そのパスは .out 単体の添付と同じ規則の files/ へ写し、開く依頼は files/ の中だけ（Fractal のビューアの対象は vscode.openWith・ほかは OS の既定）', async () => {
        const env = await openStandalone('r2-standalone-');
        await env.state.receive!({ type: 'saveCanvasImage', requestId: 'f1', asFile: true, dataUrl: dataUrlOf(Buffer.from('メモの中身'), 'text/plain'), fileName: 'メモ.txt' });
        expect(env.state.posted.find((m) => m.type === 'canvasImageSaved' && m.requestId === 'f1')).toEqual({
            type: 'canvasImageSaved', requestId: 'f1', asFile: true, src: 'files/メモ.txt', name: 'メモ.txt', size: Buffer.byteLength('メモの中身'),
        });
        expect(fs.readFileSync(path.join(env.dir, 'files', 'メモ.txt'), 'utf8')).toBe('メモの中身');
        // 画像の保存（asFile なし）の画像でない data は今までどおり not-image
        await env.state.receive!({ type: 'saveCanvasImage', requestId: 'i1', dataUrl: 'data:text/plain;base64,AAAA', fileName: 'x.txt' });
        expect(env.state.posted.find((m) => m.type === 'canvasImageSaved' && m.requestId === 'i1')).toMatchObject({ error: 'not-image' });

        const ext = tmp('r2-standalone-ext-');
        put(path.join(ext, 'a.pdf'), PDF);
        put(path.join(ext, 'b.zip'), XLSX);
        await env.state.receive!({ type: 'resolveCanvasPastePaths', requestId: 'p1', paths: [path.join(ext, 'a.pdf'), path.join(ext, 'b.zip')] });
        expect(env.state.posted.find((m) => m.type === 'canvasPastePathsResolved').results).toEqual([
            { path: path.join(ext, 'a.pdf'), link: null, fileSrc: 'files/a.pdf', fileName: 'a.pdf', fileSize: PDF.length },
            { path: path.join(ext, 'b.zip'), link: null, fileSrc: 'files/b.zip', fileName: 'b.zip', fileSize: XLSX.length },
        ]);

        await env.state.receive!({ type: 'openCanvasFile', src: 'files/a.pdf' });
        await env.state.receive!({ type: 'openCanvasFile', src: 'files/b.zip' });
        expect(env.state.commands).toEqual([['vscode.openWith', expect.objectContaining({ fsPath: path.join(env.dir, 'files', 'a.pdf') }), 'fractal.fileViewer']]);
        expect(env.state.external).toEqual([path.join(env.dir, 'files', 'b.zip')]);
        for (const src of ['../board.canvas', 'files/../board.canvas', path.join(env.dir, 'files', 'a.pdf'), 'file:///etc/passwd', 'files/none.pdf', 'board.canvas']) {
            await env.state.receive!({ type: 'openCanvasFile', src });
        }
        expect(env.state.commands.length).toBe(1);
        expect(env.state.external.length).toBe(1);
        expect(env.state.errors.length).toBe(6);

        await env.state.receive!({ type: 'resolveCanvasFiles', srcs: ['files/a.pdf', 'files/none.pdf', '../board.canvas'] });
        expect(env.state.posted.find((m) => m.type === 'canvasFilesResolved').results).toEqual([
            { src: 'files/a.pdf', missing: false, size: PDF.length, viewer: true }, { src: 'files/none.pdf', missing: true, viewer: true },
            { src: '../board.canvas', missing: true, viewer: false },
        ]);
    });
});

// ═══════════════════════════════════════════════════════════════════════════
// Notes の通し: 本番と同じ Notes の webview（notes-file-panel / notes-canvas-dispatcher / canvas.js）⇄ 本物の host
// ═══════════════════════════════════════════════════════════════════════════

async function bootNotes(page: Page) {
    const note = tmp('r2-notes-');
    const fm = new NH.NotesFileManager(note);
    fm.loadStructure();
    const outPath: string = fm.createFile('計画', null, null);
    const cv: string = fm.createCanvasFile('資料ボード', null, path.basename(outPath, '.out'));
    fm.openFile(outPath);
    const fromHost: any[] = [];
    const opened: string[] = [];
    const errors: string[] = [];
    const sender = { postMessage: (m: unknown) => { fromHost.push(JSON.parse(JSON.stringify(m))); } };
    const platform: any = {
        openExternalLink: () => { /* noop */ }, savePanelCollapsed: () => { /* noop */ }, saveLastOpenedFile: () => { /* noop */ },
        mdMainClosed: () => { /* noop */ }, getAllNoteFolders: () => [note], getCanvasImageBaseUri: () => 'https://canvas-img.test/x',
        showErrorMessage: (t: string) => { errors.push(t); }, showInformationMessage: () => { /* noop */ },
        openNoteFilesExternal: async (rel: string) => { opened.push(rel); },
    };
    await page.goto('/standalone-notes.html');
    await page.waitForFunction(() => (window as any).__testApi?.ready);
    await page.evaluate(({ fileList, cur, structure, folderName }) => {
        const api = (window as any).__testApi;
        api.initNotesPanel(fileList, cur, structure, null, folderName);
        api.initTabManager({ syncFromHost: true });
        api.tabManager.initFirstTab(cur, 'out', '計画');
    }, { fileList: fm.listFiles(), cur: outPath, structure: fm.getStructureForWebview(), folderName: path.basename(note) });
    await page.evaluate(() => { (window as any).__testApi.notesMessages.length = 0; });

    /** webview が送った message を本物の host に渡し、host の返事を webview に返す（返事が無くなるまで） */
    async function pump(): Promise<any[]> {
        const handled: any[] = [];
        for (let round = 0; round < 10; round++) {
            const msgs: any[] = await page.evaluate(() => {
                const api = (window as any).__testApi;
                const tabOpens: any[] = [];
                for (let i = api.messages.length - 1; i >= 0; i--) {
                    if (api.messages[i] && api.messages[i].type === 'notesOpenFile') { tabOpens.unshift(api.messages.splice(i, 1)[0]); }
                }
                return api.notesMessages.splice(0).concat(tabOpens);
            });
            const out0 = fromHost.splice(0);
            if (msgs.length === 0 && out0.length === 0) { break; }
            for (const m of msgs) {
                const msg = m.type === 'openFile' ? { type: 'notesOpenFile', filePath: m.filePath } : m;
                handled.push(msg);
                await NH.mh.handleNotesMessage(msg, fm, sender, platform);
            }
            for (const r of out0.concat(fromHost.splice(0))) {
                await page.evaluate((x) => {
                    const w = window as any;
                    w.__testApi.emitHostMessage(x);
                    if (x && x.type === 'notesFileListChanged' && typeof w.__notesFileListHandler === 'function') {
                        w.__notesFileListHandler(x.fileList, x.currentFile, x.structure, x.noteFolderName);
                    }
                }, r);
            }
        }
        return handled;
    }
    return { note, fm, cv, pump, opened, errors };
}

test.describe('R2-AC-2 Notes の通し', () => {
    test('R2-AC-2: Notes のツリーの canvas — 画像でないファイルを落とすと本物の host が note の files/ に写してファイルのカードが出て .canvas に保存され（version 2）、ダブルクリックで host に開く依頼が届く。実体が消えると「ファイルが見つかりません」', async ({ page }) => {
        const env = await bootNotes(page);
        await page.locator(`#notesFileList [data-item-id="${path.basename(env.cv, '.canvas')}"]`).click();
        await env.pump();
        await expect(page.locator('.canvas-container .canvas-root')).toBeVisible();

        // Finder / エクスプローラーからファイルを落とす（dataTransfer.files）
        await page.evaluate(({ b64 }) => {
            const bin = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
            const dt = new DataTransfer();
            dt.items.add(new File([bin], '報告書.pdf', { type: 'application/pdf' }));
            const vp = document.querySelector('.canvas-container .canvas-viewport') as HTMLElement;
            const r = vp.getBoundingClientRect();
            const at = { clientX: r.left + 200, clientY: r.top + 150 };
            for (const t of ['dragenter', 'dragover', 'drop']) { vp.dispatchEvent(new DragEvent(t, { bubbles: true, cancelable: true, dataTransfer: dt, ...at })); }
        }, { b64: PDF.toString('base64') });
        await expect.poll(async () => { await env.pump(); return fileItems(env.cv).map((it) => [it.src, it.name, it.size]); }).toEqual([['files/報告書.pdf', '報告書.pdf', PDF.length]]);
        expect(readCanvas(env.cv).version).toBe(2);
        expect(fs.readFileSync(path.join(env.note, 'files', '報告書.pdf'))).toEqual(PDF);
        // ツリーの項目にはしない（D1）
        expect((Object.values(env.fm.getStructure().items) as any[]).filter((it) => it.ext === 'file')).toEqual([]);
        const card = page.locator('.canvas-container .canvas-item--file');
        await expect(card).toHaveCount(1);
        await expect(card.locator('.canvas-file-name')).toHaveText('報告書.pdf');
        await expect(card.locator('.canvas-file-meta')).toHaveText(`PDF · ${PDF.length} B`);

        // ダブルクリック → host（notesOpenCanvasFile）→ ツリーの添付と同じ開き方へ（note の files/ からの相対パス）
        await card.dblclick();
        await expect.poll(async () => { await env.pump(); return env.opened; }).toEqual(['報告書.pdf']);
        expect(env.errors).toEqual([]);

        // 実体を消してリンクの引き直し（タブに戻った等）→ host が無いと答える → 「見つかりません」の表示
        //（この画面のテストは i18n の表を渡さない — 英語の既定。日本語の文言は test/specs/canvas-file-card.spec.ts が本物の ja の表で見る）
        fs.rmSync(path.join(env.note, 'files', '報告書.pdf'));
        await page.evaluate((fp) => { (window as any).__testApi.emitHostMessage({ type: 'canvasRefreshLinks', filePath: fp }); }, env.cv);
        await expect.poll(async () => { await env.pump(); return card.locator('.canvas-file-meta').textContent(); }).toBe('File not found');
        await expect(card).toHaveClass(/canvas-item--missing/);
    });
});
