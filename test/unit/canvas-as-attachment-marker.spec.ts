/**
 * canvas-as-attachment-marker.spec.ts — キャンバスの持ち物の印（spec 20261208-1235-canvas-as-attachment の「2026-12-13 の改め」— D1 案 B）。
 *
 * CAA-AC-1: md・ノードが持つキャンバスのファイルには top-level の attachment: true（正典 canvas-model — normalize / serialize・S3 の 3-way・
 *   エディタの保存で消えない）。印のあるキャンバスは、どこからも指されていなくても・起動し直しても（プロセスの中の印が無くても）ツリーへ自動で
 *   足さない（開いたとき・保存したとき・ほかの書き手が台帳から外したとき）。Clean Unused Files の候補。ツリーにあるもの（古い版が足し直した）は
 *   ツリーに残す。古い版（rc.9 / rc.17 の canvas-model の写し）は印を知らない欄として残す。MCP の fractal_doctor は印のあるものを「台帳に無い」と
 *   言わない（canvas-mcp.spec.ts）
 * CAA-AC-4: 印は md・ノードのものになったとき（作る・ツリーから移す・写す）に付き、ツリーのものになったとき（ノード → ツリー・md → ツリー・ツリーの
 *   Duplicate・別の note のツリーへの複製 / 移動・取り込み）に外れる
 *
 * 正典を直接呼ぶ（UI の message・D&D・MCP が呼ぶのと同じ関数）。mock は vscode だけ。
 * 直す前に落ちることの確かめ（2026-12-13）: この作業の前の作業ツリーの src を写し（cp -R src /tmp/caa2-before/src）、
 *   CAA_SRC=/tmp/caa2-before/src npx playwright test test/unit/canvas-as-attachment-marker.spec.ts
 * で回すと 6 件とも落ちる（印の関数が無い・ファイルに印が無い・起動し直すとツリーへ足し直す・印の前の中身を元にした保存が conflict になる）。
 * あわせて、今の src の写しで 1 か所ずつ前に戻すと（restoreDroppedCanvases・保存の印の合わせ・印の前の指紋・印だけの外の変更・取り込みの印・
 * 開いたときの印の扱い）、それぞれを確かめる test が落ちる（2026-12-13 に確かめた）
 */
import { test, expect } from '@playwright/test';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

/** 読む src（既定 = この repo。CAA_SRC = 直す前の src で落ちることを確かめる） */
const SRC = process.env.CAA_SRC || path.join(__dirname, '../../src');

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
            store: require(path.join(SRC, 'shared/outliner-clipboard-store')).OutlinerClipboardStore,
            attach: require(path.join(SRC, 'shared/canvas-attachment')),
            s3merge: require(path.join(SRC, 's3-sync-merge')),
            mover: require(path.join(SRC, 'shared/notes-asset-mover')),
        };
    } finally { Module._load = o; }
}
const H = loadHost();
const NotesFileManager = H.NotesFileManager;
// eslint-disable-next-line @typescript-eslint/no-var-requires
const CM = require(path.join(SRC, 'shared/canvas-model.js'));
// eslint-disable-next-line @typescript-eslint/no-var-requires
const OutlinerModel = require(path.join(SRC, 'webview/outliner-model.js'));
// eslint-disable-next-line @typescript-eslint/no-var-requires
const RC9 = require('../fixtures/canvas-compat/canvas-model-rc9.js');
// eslint-disable-next-line @typescript-eslint/no-var-requires
const RC17 = require('../fixtures/canvas-compat/canvas-model-rc17.js');

const PNG_A = Buffer.from('89504e470d0a1a0a-A', 'utf8');

const dirs: string[] = [];
function tmp(prefix: string): string {
    const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
    dirs.push(d);
    return d;
}
function mkNote(name: string): string {
    const d = path.join(tmp('caa-mark-'), name);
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
/** 外で作ったキャンバス（印の無い — 古い版・外の道具・S3 が書いたもの）。images = 画像の src */
function writeCanvas(dir: string, id: string, opts: { title?: string; images?: string[] } = {}): string {
    const c = CM.createCanvas({ id, title: opts.title ?? id });
    CM.addItem(c, 'sticky', { x: 0, y: 0, text: `${id} のメモ` });
    let x = 0;
    for (const src of opts.images || []) { x += 200; CM.addItem(c, 'image', { x, y: 0, src }); }
    const p = path.join(dir, `${id}.canvas`);
    put(p, CM.serializeCanvas(c));
    return p;
}
/**
 * ファイルの印を付け外しする（テストの側で — ほかの書き手・別の機械のこの版が書いたのと同じ形: top-level の attachment は edges の後ろ）。
 * 確かめる正典の関数（setAttachmentText）を使わずに書く（直す前の src でも同じファイルになる）
 */
function setMarkInFile(p: string, on: boolean): void {
    const o = readJson(p);
    if (on) { o.attachment = true; } else { delete o.attachment; }
    put(p, JSON.stringify(o, null, 2) + '\n');
}
/** md・ノードのキャンバスとして書かれたもの（印のある — この版が作った・写した・別の機械のこの版が書いた） */
function writeMarkedCanvas(dir: string, id: string, opts: { title?: string; images?: string[] } = {}): string {
    const p = writeCanvas(dir, id, opts);
    setMarkInFile(p, true);
    return p;
}
const marked = (p: string): boolean => readJson(p).attachment === true;
const treeCanvasIds = (fm: any): string[] => Object.values(fm.getStructure().items).filter((it: any) => it.ext === 'canvas').map((it: any) => it.id).sort();
function recorder(): { posted: any[]; sender: { postMessage(m: unknown): void } } {
    const posted: any[] = [];
    return { posted, sender: { postMessage: (m: unknown) => { posted.push(m); } } };
}
function platformFor(folders: string[], notices: string[] = []): any {
    return {
        openExternalLink: () => { /* noop */ }, savePanelCollapsed: () => { /* noop */ }, getAllNoteFolders: () => folders,
        showErrorMessage: (m: string) => { notices.push('error:' + m); }, showInformationMessage: (m: string) => { notices.push('info:' + m); },
        openFileInEditor: () => { /* noop */ }, navigateInAppLink: () => { /* noop */ },
    };
}
/** 起動し直したのと同じにする（このプロセスの中の持ち物の印 — canvas-attachment の markAttachedCanvas — を外す） */
function forgetProcessMarks(...abs: string[]): void { for (const a of abs) { H.attach.unmarkAttachedCanvas(a); } }

let prevTrash: any = null;
test.beforeEach(() => {
    prevTrash = NotesFileManager.trashImpl;
    NotesFileManager.trashImpl = async (abs: string, opts: { recursive: boolean }) => { fs.rmSync(abs, { recursive: opts.recursive, force: true }); };
});
test.afterEach(() => { NotesFileManager.trashImpl = prevTrash; });
test.afterAll(() => { for (const d of dirs) { try { fs.rmSync(d, { recursive: true, force: true }); } catch { /* noop */ } } });

// ═══════════════════════════════════════════════════════════════════════════
// CAA-AC-1: 正典 canvas-model の印・古い版・S3 の 3-way
// ═══════════════════════════════════════════════════════════════════════════

test.describe('CAA-AC-1 持ち物の印 — 正典 canvas-model', () => {
    test('CAA-AC-1: 正典の印（createCanvas の attachment・setAttachment・setAttachmentText・isAttachmentCanvas）— normalize / serialize で残り、書き出しは edges のすぐ後ろ（layers の前）・version は上げない。印に数えるのは true だけ（ほかの値は読んで残す）。読めない・新しい版・空のファイルは書き換えない。S3 の 3-way は片方が付けた・外した方を取り、もう片方の変更も残す', () => {
        const c = CM.createCanvas({ id: 'cv1', title: '図', attachment: true });
        expect(CM.isAttachmentCanvas(c)).toBe(true);
        CM.addItem(c, 'sticky', { x: 0, y: 0, text: 'a' });
        const t = CM.serializeCanvas(c);
        const o = JSON.parse(t);
        expect(Object.keys(o)).toEqual(['version', 'id', 'title', 'items', 'edges', 'attachment']);
        expect(o).toMatchObject({ version: 1, attachment: true });
        // 読んで書いても同じ文字列（normalize が残す）・中身を直しても残る（エディタ・名前の変更）
        const p = CM.parseCanvas(t);
        expect(CM.isAttachmentCanvas(p.canvas)).toBe(true);
        expect(CM.serializeCanvas(p.canvas)).toBe(t);
        p.canvas.title = '題を変えた';
        CM.addItem(p.canvas, 'shape', { x: 300, y: 0, text: 'b' });
        expect(JSON.parse(CM.serializeCanvas(p.canvas)).attachment).toBe(true);
        // レイヤーのある canvas: 印は edges の後ろ・layers の前（古い版が読んだ順で書くのと同じ並び）
        const L = CM.createCanvas({ id: 'cvL', title: 'L' });
        CM.addLayer(L, { name: '上' });
        expect(CM.setAttachment(L, true)).toBe(true);
        expect(CM.setAttachment(L, true)).toBe(false);
        const lt = CM.serializeCanvas(L);
        expect(Object.keys(JSON.parse(lt)).slice(4, 7)).toEqual(['edges', 'attachment', 'layers']);
        expect(CM.serializeCanvas(CM.parseCanvas(lt).canvas)).toBe(lt);
        // 文字のまま付け外し（host がファイルに書く道）
        const off = CM.setAttachmentText(t, false);
        expect(off.changed).toBe(true);
        expect('attachment' in JSON.parse(off.text)).toBe(false);
        expect(CM.setAttachmentText(off.text, false)).toEqual({ text: off.text, changed: false });
        expect(CM.setAttachmentText(t, true)).toEqual({ text: t, changed: false });
        expect(CM.setAttachmentText(off.text, true).text).toBe(t);
        // 読めない・この版より新しい version・空のファイルは触らない（null — 呼ぶ側はプロセスの中の印だけ）
        expect(CM.setAttachmentText('{ "version": 1, ', true)).toBeNull();
        const future = JSON.stringify({ version: 99, id: 'f', items: [], edges: [], attachment: true });
        expect(CM.setAttachmentText(future, false)).toBeNull();
        expect(CM.isAttachmentCanvas(CM.parseCanvas(future).canvas)).toBe(true);   // 読み取り専用の中身も top-level の印は読む
        expect(CM.setAttachmentText('', true)).toBeNull();
        // 印は true だけ。知らない値（新しい版の形かもしれない）は残すが印に数えない。外すときは消す
        const weird = JSON.stringify({ version: 1, id: 'w', title: '', items: [], edges: [], attachment: { owner: 'md' } });
        const pw = CM.parseCanvas(weird);
        expect(pw.canvas.attachment).toEqual({ owner: 'md' });
        expect(CM.isAttachmentCanvas(pw.canvas)).toBe(false);
        expect(JSON.parse(CM.setAttachmentText(weird, false).text).attachment).toBeUndefined();
        // 知らない形の印の中の src も、Clean Unused Files・運ぶときに数える（listUnknownSrcsLoose — 知らない欄と同じ）
        const withSrc = CM.parseCanvas(JSON.stringify({ version: 1, id: 's', title: '', items: [], edges: [], attachment: { owner: 'md', src: 'images/owner.png' } })).canvas;
        expect(CM.listUnknownSrcsLoose(withSrc)).toEqual(['images/owner.png']);
        expect(CM.listUnknownSrcsLoose(c)).toEqual([]);

        // S3 の 3-way（mergeCanvasText — top-level の欄として混ぜる）
        const merge = (b: string | null, ours: string, theirs: string) => JSON.parse(H.s3merge.mergeCanvasText(b, ours, theirs, { id: 'cv1' }).text);
        const plain = off.text;                                            // 印の無い基準（付箋 a）
        const withB = (() => { const q = CM.parseCanvas(plain).canvas; CM.addItem(q, 'sticky', { x: 0, y: 200, text: 'S3 の b' }); return CM.serializeCanvas(q); })();
        // 手元が印を付けた（md へ移した）・S3 が付箋を足した → 印も付箋も残る
        let m = merge(plain, t, withB);
        expect(m.attachment).toBe(true);
        expect(m.items.map((it: any) => it.text).sort()).toEqual(['S3 の b', 'a']);
        // 基準は印つき・手元が外した（ツリーへ戻した）・S3 が付箋を足した → 印は外れ、付箋は残る
        m = merge(t, plain, CM.setAttachmentText(withB, true).text);
        expect(m.attachment).toBeUndefined();
        expect(m.items.length).toBe(2);
        // 基準が無い（両方で作った・写しが無い）: 片方にだけ印 → 印のある方
        expect(merge(null, plain, t).attachment).toBe(true);
        expect(merge(null, t, plain).attachment).toBe(true);
    });

    test('CAA-AC-1: 古い版（rc.9 / rc.17 の canvas-model の写し）は印を知らない欄として残す — 直さずに書けば同じ文字列（この版の書き出しと同じ並び）、開いて直して書いても消えず、この版で読めば印のまま（spec D11 の確かめ）', () => {
        for (const [name, OLD] of [['rc9', RC9], ['rc17', RC17]] as Array<[string, any]>) {
            const c = CM.createCanvas({ id: 'cv1', title: '図', attachment: true });
            CM.addItem(c, 'sticky', { x: 0, y: 0, text: 'a' });
            const t = CM.serializeCanvas(c);
            expect(JSON.parse(t).attachment, name).toBe(true);
            const p = OLD.parseCanvas(t);
            expect([p.ok, p.readOnly], name).toEqual([true, false]);
            expect(OLD.serializeCanvas(p.canvas), name).toBe(t);
            OLD.addItem(p.canvas, 'sticky', { x: 0, y: 200, text: '古い版で足した' });
            p.canvas.title = '古い版で題を変えた';
            const edited = OLD.serializeCanvas(p.canvas);
            expect(JSON.parse(edited).attachment, name).toBe(true);
            const back = CM.parseCanvas(edited);
            expect(CM.isAttachmentCanvas(back.canvas), name).toBe(true);
            expect(back.canvas.items.map((it: any) => it.text), name).toEqual(['a', '古い版で足した']);
        }
        // レイヤーのある canvas も（rc.17 は layers を知っている — 印は知らない欄として残す・並びも同じ）
        const L = CM.createCanvas({ id: 'cvL', title: 'L', attachment: true });
        CM.addLayer(L, { name: '上' });
        const lt = CM.serializeCanvas(L);
        const pl = RC17.parseCanvas(lt);
        expect(RC17.serializeCanvas(pl.canvas)).toBe(lt);
    });

    // 2026-12-13 レビュー: 印だけの違いの比べ方・保存の中身の印の合わせ方を正典に置いた（Notes の NotesFileManager と VS Code 単体の canvas のエディタが
    // 同じ関数を呼ぶ）。直す前は正典に無かった（canvasProvider は印だけの違いを外の変更に数えた — canvas-provider.spec.ts の CAA-AC-1）
    test('CAA-AC-1: 正典の印の比べ方・合わせ方（sameExceptAttachment・matchAttachmentText）— 印だけ違う中身は同じ・中身が違えば違う・読めない / 新しい版は違う。保存の中身の印は今の中身の印に合わせる（付ける・外す・知らない値は触らない・同じならそのまま）', () => {
        const c = CM.createCanvas({ id: 'm', title: 'M' });
        CM.addItem(c, 'sticky', { x: 0, y: 0, text: 'a' });
        const plain = CM.serializeCanvas(c);
        const on = CM.setAttachmentText(plain, true).text;
        expect(CM.sameExceptAttachment(plain, on)).toBe(true);
        expect(CM.sameExceptAttachment(on, plain)).toBe(true);
        const other = (() => { const q = CM.parseCanvas(plain).canvas; CM.addItem(q, 'sticky', { x: 0, y: 200, text: 'b' }); return CM.serializeCanvas(q); })();
        expect(CM.sameExceptAttachment(other, on)).toBe(false);
        expect(CM.sameExceptAttachment('{ 壊れた', on)).toBe(false);
        expect(CM.sameExceptAttachment(JSON.stringify({ version: 99, id: 'm', items: [], edges: [] }), on)).toBe(false);
        const P = (t: string) => CM.parseCanvas(t).canvas;
        // 今の中身に印 → 付ける / 欄が無い → 外す / 同じならそのまま（同じ文字列）
        expect(CM.matchAttachmentText(other, P(other), P(on))).toBe(CM.setAttachmentText(other, true).text);
        const otherOn = CM.setAttachmentText(other, true).text;
        expect(CM.matchAttachmentText(otherOn, P(otherOn), P(plain))).toBe(other);
        expect(CM.matchAttachmentText(other, P(other), P(plain))).toBe(other);
        expect(CM.matchAttachmentText(otherOn, P(otherOn), P(on))).toBe(otherOn);
        // 今の中身の欄がこの版の知らない値 → 触らない / 今の中身が無い（空のファイル）→ 触らない
        const weird = JSON.stringify({ version: 1, id: 'm', title: 'M', items: [], edges: [], attachment: { owner: 'md' } });
        expect(CM.matchAttachmentText(otherOn, P(otherOn), P(weird))).toBe(otherOn);
        expect(CM.matchAttachmentText(other, P(other), null)).toBe(other);
    });
});

// ═══════════════════════════════════════════════════════════════════════════
// CAA-AC-1: ツリーへの自動の登録・掃除・エディタの保存
// ═══════════════════════════════════════════════════════════════════════════

test.describe('CAA-AC-1 印のあるキャンバスはツリーへ自動で足さない', () => {
    test('CAA-AC-1: md・ノードのために作ったキャンバスはファイルに印を持ち、どこからも指されていないまま起動し直しても（プロセスの中の印が無くても）ツリーへ足さない — 開いたとき・保存したとき・ほかの書き手が台帳から外したとき。Clean Unused Files の候補。印の無い外で作ったものは今までどおりツリーへ・印があってもツリーにあるものはツリーに残す', async () => {
        const note = mkNote('NoteA');
        ledger(note, [{ id: 'doc', ext: 'md', title: 'Doc' }, { id: 'o1', title: 'Outline' }, { id: 'oldtree', ext: 'canvas', title: '古い版が足した' }]);
        put(path.join(note, 'doc.md'), '# Doc\n\n本文\n');
        const outPath = writeOut(note, 'o1', [node('n1', { text: '設計の図' })], 'Outline');
        writeCanvas(note, 'outside');                    // 印の無い（外で作った）— どこからも指されていない → 今までどおりツリーへ
        writeMarkedCanvas(note, 'oldtree');              // 印があるが台帳にある（古い版が足し直した）→ ツリーに残す
        const fm = new NotesFileManager(note);
        fm.loadStructure();
        const { posted, sender } = recorder();
        const platform = platformFor([note]);
        // md の Cmd+/「キャンバスを足す」・ノードの「キャンバスにする」で作る（md・.out はまだ保存していない — どこからも指されていない）
        await H.mh.handleNotesMessage({ type: 'notesMdCreateCanvasAuto', filePath: path.join(note, 'doc.md'), title: 'md の図' }, fm, sender, platform);
        const mdCanvas = posted.find((m) => m.type === 'canvasCreatedAtPath').filePath as string;
        fm.openFile(outPath);
        const nodeCanvasId = OutlinerModel.generateCanvasId();
        await H.mh.handleNotesMessage({ type: 'makeCanvas', nodeId: 'n1', canvasId: nodeCanvasId, title: '設計の図' }, fm, sender, platform);
        const nodeCanvas = path.join(note, `${nodeCanvasId}.canvas`);
        expect(marked(mdCanvas)).toBe(true);
        expect(marked(nodeCanvas)).toBe(true);
        // ノードからは外した（.out に canvasId が無い）・md にもリンクが無い = どこからも指されていない。起動し直す（プロセスの中の印も無い）
        forgetProcessMarks(mdCanvas, nodeCanvas);
        const fm2 = new NotesFileManager(note);
        fm2.loadStructure();
        expect(treeCanvasIds(fm2)).toEqual(['oldtree', 'outside']);
        // 保存の受け口でもツリーへ戻さない（'attachment'）・エディタで直して保存してもツリーへ足さず、印も残る
        expect(fm2.ensureCanvasRegistered(mdCanvas)).toBe('attachment');
        fm2.openFile(mdCanvas);
        const c = CM.parseCanvas(fs.readFileSync(mdCanvas, 'utf8')).canvas;
        CM.addItem(c, 'sticky', { x: 10, y: 10, text: '書いた' });
        expect(fm2.saveCanvasFile(mdCanvas, CM.serializeCanvas(c), { baseHash: CM.hashText(fs.readFileSync(mdCanvas, 'utf8')) })).toMatchObject({ ok: true });
        expect(marked(mdCanvas)).toBe(true);
        expect(treeCanvasIds(fm2)).toEqual(['oldtree', 'outside']);
        // もう一度起動し直しても同じ（印はファイルにある）
        forgetProcessMarks(mdCanvas, nodeCanvas);
        fm2.invalidateStructureCache();
        expect(treeCanvasIds(fm2)).toEqual(['oldtree', 'outside']);

        // ほかの書き手（別の窓・別の機械のこの版）がツリーのキャンバスを md へ移した: ファイルに印・台帳から外す（md のリンクはその後消えた）→
        // 読み直しで元の場所へ戻さない（restoreDroppedCanvases）
        const st = readJson(path.join(note, 'outline.note'));
        delete st.items.outside;
        st.rootIds = st.rootIds.filter((id: string) => id !== 'outside');
        put(path.join(note, 'outline.note'), JSON.stringify(st, null, 2));
        setMarkInFile(path.join(note, 'outside.canvas'), true);
        fm2.invalidateStructureCache();
        expect(treeCanvasIds(fm2)).toEqual(['oldtree']);

        // Clean Unused Files: 印があってどこからも指されていない直下のキャンバスは候補（ツリーにあるものは候補にしない）
        const scan = await H.cleanup.scanNoteCleanup(note);
        const cand = scan.candidates.filter((x: any) => x.type === 'orphan-canvas').map((x: any) => x.relPath).sort();
        expect(cand).toEqual([path.basename(mdCanvas), path.basename(nodeCanvas), 'outside.canvas'].sort());
    });

    test('CAA-AC-1: エディタの保存は印を消さない・戻さない（disk の印に合わせる）— ツリーから md へ移して印を付けた後に届いた、印の前の中身を元にした保存も古い編集にしない（編集は残る・読み直させない）。ほかの書き手が印だけを変えても、開いているキャンバスを読み直さない', async () => {
        const note = mkNote('NoteB');
        ledger(note, [{ id: 'doc', ext: 'md', title: 'Doc' }]);
        put(path.join(note, 'doc.md'), '# Doc\n');
        const fm = new NotesFileManager(note);
        fm.loadStructure();
        const cvPath = fm.createCanvasFile('ボード', null, null);
        const cvId = path.basename(cvPath, '.canvas');
        const T0 = fm.openFile(cvPath) as string;   // 開いているキャンバス（エディタが元にした中身 = T0 — 印は無い）
        expect(marked(cvPath)).toBe(false);
        const notices: string[] = [];
        const { posted, sender } = recorder();
        const platform = platformFor([note], notices);
        // サイドパネルの md へ D&D（同じ note = 移動）: ファイルに印
        expect(H.mh.treeCanvasItemToMdEditor(fm, sender, cvId, path.join(note, 'doc.md'))).toBe(true);
        expect(marked(cvPath)).toBe(true);
        expect(fm.getStructure().items[cvId]).toBeUndefined();
        // エディタの次の保存（T0 を元に付箋を足した — 印の無い中身）: 古い編集にしない・印は残す・付箋も書く
        const c1 = CM.parseCanvas(T0).canvas;
        CM.addItem(c1, 'sticky', { x: 0, y: 0, text: '移した後の編集' });
        const T1 = CM.serializeCanvas(c1);
        await H.mh.handleNotesMessage({ type: 'notesSaveCanvas', filePath: cvPath, content: T1, baseHash: CM.hashText(T0) }, fm, sender, platform);
        expect(notices).toEqual([]);
        expect(posted.filter((m) => m.type === 'updateData')).toEqual([]);
        let disk = readJson(cvPath);
        expect(disk.attachment).toBe(true);
        expect(disk.items.map((it: any) => it.text)).toEqual(['移した後の編集']);
        // その次の保存（エディタは T1 を元にする）も同じ
        const c2 = CM.parseCanvas(T1).canvas;
        CM.addItem(c2, 'sticky', { x: 0, y: 200, text: '二つ目' });
        const T2 = CM.serializeCanvas(c2);
        await H.mh.handleNotesMessage({ type: 'notesSaveCanvas', filePath: cvPath, content: T2, baseHash: CM.hashText(T1) }, fm, sender, platform);
        expect(notices).toEqual([]);
        disk = readJson(cvPath);
        expect(disk.attachment).toBe(true);
        expect(disk.items.length).toBe(2);
        // ほかの書き手が印だけを外した（別の窓でツリーへ戻した）: 外の変更の照合は読み直させない（null）。次の保存（T2 を元に）は通り、印は disk のまま（無い）
        setMarkInFile(cvPath, false);
        expect(fm.reconcileExternalCanvasChange(cvPath)).toBeNull();
        const c3 = CM.parseCanvas(T2).canvas;
        CM.addItem(c3, 'sticky', { x: 0, y: 400, text: '三つ目' });
        const T3 = CM.serializeCanvas(c3);
        expect(fm.saveCanvasFile(cvPath, T3, { baseHash: CM.hashText(T2) })).toMatchObject({ ok: true });
        disk = readJson(cvPath);
        expect(disk.attachment).toBeUndefined();
        expect(disk.items.length).toBe(3);
        // 中身が本当に変わった外の変更は今までどおり外の変更（印の扱いで外の変更を消さない）。spec 20261215-1541-mcp-canvas-write D4 で改めた（前の期待:
        // 書かずに conflict — 読み直させる）: 正典で混ぜて書く — 外の付箋も古い中身での編集も残り、印は disk のまま（無い）
        const ext = CM.parseCanvas(fs.readFileSync(cvPath, 'utf8')).canvas;
        CM.addItem(ext, 'sticky', { x: 300, y: 0, text: '外で足した' });
        put(cvPath, CM.serializeCanvas(ext));
        const stale = CM.parseCanvas(T3).canvas;
        CM.addItem(stale, 'sticky', { x: 600, y: 0, text: '古い中身での編集' });
        const r = fm.saveCanvasFile(cvPath, CM.serializeCanvas(stale), { baseHash: CM.hashText(T3) });
        expect(r).toMatchObject({ ok: true, merged: { conflicts: 0 } });
        disk = readJson(cvPath);
        expect(disk.items.some((it: any) => it.text === '外で足した')).toBe(true);
        expect(disk.items.some((it: any) => it.text === '古い中身での編集')).toBe(true);
        expect(disk.attachment).toBeUndefined();
    });
});

// ═══════════════════════════════════════════════════════════════════════════
// CAA-AC-4: 印の付け外し（持ち主が変わる道）
// ═══════════════════════════════════════════════════════════════════════════

test.describe('CAA-AC-4 印の付け外し', () => {
    test('CAA-AC-4: md・ノードのものになったときに印が付く — ツリー → md・outliner（同じ note の移動）・ツリー → 別の note の md（写し — 元のツリーは印なし）・md の closure・ノードのクリップボードの写し・Move to Other Note で運んだ写し。どれも起動し直してもツリーへ戻らない', async () => {
        const note = mkNote('NoteC');
        const other = mkNote('NoteD');
        ledger(note, [{ id: 'doc', ext: 'md', title: 'Doc' }, { id: 'o1', title: 'O' }]);
        ledger(other, [{ id: 'od', ext: 'md', title: 'Other' }]);
        put(path.join(note, 'doc.md'), '# Doc\n');
        put(path.join(other, 'od.md'), '# Other\n');
        put(path.join(note, 'images', 'a.png'), PNG_A);
        const outPath = writeOut(note, 'o1', [node('a')]);
        const fm = new NotesFileManager(note);
        fm.loadStructure();
        fm.openFile(outPath);
        const { posted, sender } = recorder();
        const mk = (t: string) => path.basename(fm.createCanvasFile(t, null, null), '.canvas');
        const cvMd = mk('md へ'), cvOut = mk('outliner へ'), cvOther = mk('別の note へ');
        for (const id of [cvMd, cvOut, cvOther]) { expect(marked(path.join(note, `${id}.canvas`)), id).toBe(false); }
        // ツリー → md（同じ note — 移動）/ ツリー → outliner（移動）
        expect(H.mh.treeCanvasItemToMdEditor(fm, sender, cvMd, path.join(note, 'doc.md'))).toBe(true);
        expect(H.mh.treeCanvasImportIntoOut(fm, sender, cvOut, 'o1', 'a', 'after')).toBe(true);
        expect(marked(path.join(note, `${cvMd}.canvas`))).toBe(true);
        expect(marked(path.join(note, `${cvOut}.canvas`))).toBe(true);
        // ツリー → 別の note の md（写し）: 写しに印・元はツリーに残り印は無い
        expect(H.mh.treeCanvasItemToMdEditor(fm, sender, cvOther, path.join(other, 'od.md'))).toBe(true);
        const copied = path.join(other, posted.filter((m) => m.type === 'insertSubpageLink').pop().markdownPath);
        expect(marked(copied)).toBe(true);
        expect(marked(path.join(note, `${cvOther}.canvas`))).toBe(false);
        expect(fm.getStructure().items[cvOther]).toBeTruthy();
        // md の closure（別の note への貼り付け）の写し
        writeCanvas(note, 'mdcv', { images: ['images/a.png'] });
        const r = H.pah.copyMdPasteAssets({
            markdown: '# Doc\n\n[[設計の図]](mdcv.canvas)\n',
            sourceMdDir: note, sourceImageDir: path.join(note, 'images'), sourceFileDir: path.join(note, 'files'),
            destMdDir: other, destImageDir: path.join(other, 'images'), destFileDir: path.join(other, 'files'),
        });
        const closureId = /\]\]\(([^)]+)\.canvas\)/.exec(r.rewrittenMarkdown)![1];
        expect(marked(path.join(other, `${closureId}.canvas`))).toBe(true);
        // ノードのクリップボードの写し（同じ note の中の copy — webview が決めた新しい id）
        writeCanvas(note, 'nodecv');
        H.store.save({ plainText: 'nodecv', isCut: false, nodes: [{ text: 'a', level: 0, isPage: false, pageId: null, images: [], canvasId: 'nodecv' }], sourcePagesDirPath: note, sourceImagesDirPath: path.join(note, 'images'), sourceFileDirPath: path.join(note, 'files'), sourceOutDir: note, sourceOutFilePath: outPath });
        const newId = OutlinerModel.generateCanvasId();
        await H.mh.handleNotesMessage({ type: 'handleCanvasAssetCross', clipboardPlainText: 'nodecv', isCut: false, canvasId: 'nodecv', newCanvasId: newId, targetNodeId: 't1' }, fm, sender, platformFor([note, other]));
        expect(marked(path.join(note, `${newId}.canvas`))).toBe(true);
        // Move to Other Note — md が持つキャンバスを運んだ写し
        writeCanvas(note, 'ownedcv');
        put(path.join(note, 'doc.md'), '# Doc\n\n[[図]](ownedcv.canvas)\n');
        new NotesFileManager(other).loadStructure();
        expect(await fm.moveFileItemToOtherNote('doc', other)).toBeTruthy();
        expect(marked(path.join(other, 'ownedcv.canvas'))).toBe(true);
        // 起動し直しても（プロセスの中の印が無くても）どれもツリーへ戻らない（md のリンク・ノードの欄が disk に無いものも）
        forgetProcessMarks(path.join(note, `${cvMd}.canvas`), path.join(note, `${cvOut}.canvas`), copied, path.join(other, `${closureId}.canvas`),
            path.join(note, `${newId}.canvas`), path.join(other, 'ownedcv.canvas'));
        const fmA = new NotesFileManager(note);
        fmA.loadStructure();
        expect(treeCanvasIds(fmA)).toEqual([cvOther, 'mdcv', 'nodecv'].sort());   // 印の無い元（ツリーのもの・外で作ったもの）だけ
        const fmB = new NotesFileManager(other);
        fmB.loadStructure();
        expect(treeCanvasIds(fmB)).toEqual([]);
    });

    test('CAA-AC-4: ツリーのものになったときに印が外れる — ノード → ツリー・md → ツリー（同じ note の移動）、印のあるキャンバスのツリーの Duplicate・別の note のツリーへの複製 / 移動・取り込み（ファイル / 中身）の写しには印を写さない', async () => {
        const note = mkNote('NoteE');
        const other = mkNote('NoteF');
        ledger(note, [{ id: 'doc', ext: 'md', title: 'Doc' }, { id: 'o1', title: 'O' }, { id: 'intree', ext: 'canvas', title: '古い版が足した' }]);
        ledger(other, []);
        writeMarkedCanvas(note, 'cvNode', { title: 'ノードの図' });
        writeMarkedCanvas(note, 'cvMd', { title: 'md の図' });
        writeMarkedCanvas(note, 'intree', { title: '古い版が足した' });
        writeMarkedCanvas(note, 'moving', { title: '移す' });
        put(path.join(note, 'doc.md'), '# Doc\n\n[[md の図]](cvMd.canvas)\n');
        const outPath = writeOut(note, 'o1', [node('a', { canvasId: 'cvNode', text: 'ノードの図' })]);
        const fm = new NotesFileManager(note);
        fm.loadStructure();
        expect(treeCanvasIds(fm)).toEqual(['intree']);   // 印があってもツリーにあるものは残す
        fm.openFile(outPath);
        const { sender } = recorder();
        // ノード → ツリー / md → ツリー（同じ note — そのものがツリーの項目になる）: 印を外す
        expect(H.mh.importOutCanvasNodeToTree(fm, sender, { outFileKey: outPath, nodeId: 'a', canvasId: 'cvNode' }, null, 0)).toBe(true);
        expect(H.mh.registerCanvasFromMdLinkCore(fm, { href: 'cvMd.canvas', sourceMdPath: path.join(note, 'doc.md') }, null, 0, sender)).toBe(true);
        expect(marked(path.join(note, 'cvNode.canvas'))).toBe(false);
        expect(marked(path.join(note, 'cvMd.canvas'))).toBe(false);
        expect(treeCanvasIds(fm)).toEqual(['cvMd', 'cvNode', 'intree']);
        // 印のあるツリーのキャンバスの Duplicate: 写しはツリーの項目（印なし）・元は印のまま
        const dupId = H.ops.duplicateTreeItemEntity(fm, 'intree');
        expect(dupId).toBeTruthy();
        expect(marked(path.join(note, `${dupId}.canvas`))).toBe(false);
        expect(marked(path.join(note, 'intree.canvas'))).toBe(true);
        // 別の note のツリーへの複製 / 移動: 写しに印を写さない
        const copiedId = fm.copyCanvasToOtherNote('intree', other);
        expect(marked(path.join(other, `${copiedId}.canvas`))).toBe(false);
        fm.getStructure().items.moving = { type: 'file', id: 'moving', title: '移す', ext: 'canvas' };
        fm.getStructure().rootIds.push('moving');
        fm.saveStructure();
        const movingRep = H.mover.emptyCleanupReport();
        const movedId = await fm.moveFileItemToOtherNote('moving', other, { report: movingRep });
        expect(movedId).toBeTruthy();
        expect(marked(path.join(other, `${movedId}.canvas`))).toBe(false);
        expect(treeCanvasIds(new NotesFileManager(other))).toEqual([copiedId, movedId].sort());
        // 印だけのもの（どこからも指されていない）はふつうに移す — 元は消え、残したもの（kept）は無い（2026-12-13 レビュー: 前は開いたときに
        // ファイルの印から付いたプロセスの中の印で「md・ノードも持っている」と数え、元が残って複製になっていた）
        expect(fs.existsSync(path.join(note, 'moving.canvas')), '元は移した（ゴミ箱へ）').toBe(false);
        expect(movingRep.kept).toEqual([]);
        expect(fm.getStructure().items.moving).toBeUndefined();
        // 取り込み（Finder からの D&D — ファイル / 中身だけ）: ほかの note の md・ノードのキャンバス（印つき）を落としても、ツリーの項目は印なし
        const outside = tmp('caa-mark-outside-');
        const dropped = writeMarkedCanvas(outside, 'dropped');
        const imported = fm.importCanvasFileFromPath(dropped, null, 0);
        expect(imported).toBeTruthy();
        expect(marked(path.join(note, `${imported}.canvas`))).toBe(false);
        const importedText = fm.importCanvasFromText(fs.readFileSync(dropped, 'utf8'), 'dropped.canvas', null, 0);
        expect(marked(path.join(note, `${importedText}.canvas`))).toBe(false);
        expect(marked(dropped)).toBe(true);   // 元は触らない
    });
});

// ═══════════════════════════════════════════════════════════════════════════
// レビュー（2026-12-13）の直し: 消す・移すときの持ち主は指しているものだけで数える・ツリーから外して md・ノードだけのものになったら印を書く・
// ツリーの項目になったキャンバスのプロセスの中の印を外す。
// 直す前に落ちることの確かめ（2026-12-13）: notes-file-manager.ts の isOwnedCanvasId（指しているものだけ）・二つの owned の枝の印・
// syncStructureWithDisk の台帳のキャンバスの印を外すところを 1 か所ずつ前に戻すと、それぞれを確かめる test が落ちる
// ═══════════════════════════════════════════════════════════════════════════

test.describe('CAA-AC-1 / CAA-AC-4 印と持ち主（レビュー 2026-12-13）', () => {
    test('CAA-AC-1: 印だけのキャンバス（どこからも指されていない）がほかの書き手（古い版の足し直し・別の窓・S3）でツリーに戻ったら、ツリーで消すとゴミ箱へ・別の note へ移すと元は消える（持ち主は指しているものだけで数える — 開いたときにファイルの印から付いたプロセスの中の印は数えない）', async () => {
        const note = mkNote('NoteG');
        const other = mkNote('NoteH');
        ledger(note, [{ id: 'doc', ext: 'md', title: 'Doc' }]);
        ledger(other, []);
        put(path.join(note, 'doc.md'), '# Doc\n');
        const xd = writeMarkedCanvas(note, 'xdel');
        const xm = writeMarkedCanvas(note, 'xmove');
        const fm = new NotesFileManager(note);
        fm.loadStructure();
        expect(treeCanvasIds(fm)).toEqual([]);   // 印のあるものはツリーに足さない
        // ほかの書き手が台帳に足した（同じセッションのうちに）
        const st = readJson(path.join(note, 'outline.note'));
        for (const id of ['xdel', 'xmove']) { st.items[id] = { type: 'file', id, title: id, ext: 'canvas' }; st.rootIds.push(id); }
        put(path.join(note, 'outline.note'), JSON.stringify(st, null, 2));
        fm.invalidateStructureCache();
        expect(treeCanvasIds(fm)).toEqual(['xdel', 'xmove']);   // 台帳にあるものはツリーに残す
        // ツリーで消す = ゴミ箱へ（「md・ノードも持っているので残しました」にしない）
        const rep = await fm.deleteFile(xd);
        expect(fs.existsSync(xd), '印だけのものはふつうに消す').toBe(false);
        expect(rep.kept).toEqual([]);
        expect(treeCanvasIds(fm)).toEqual(['xmove']);
        // Move to Other Note = 移動（元は消える — 複製にしない）
        const rep2 = H.mover.emptyCleanupReport();
        const newId = await fm.moveFileItemToOtherNote('xmove', other, { report: rep2 });
        expect(newId).toBeTruthy();
        expect(fs.existsSync(xm), '印だけのものはふつうに移す').toBe(false);
        expect(rep2.kept).toEqual([]);
        expect(treeCanvasIds(fm)).toEqual([]);
        expect(treeCanvasIds(new NotesFileManager(other))).toEqual([newId]);
        expect(marked(path.join(other, `${newId}.canvas`)), '写しはツリーの項目（印なし）').toBe(false);
    });

    test('CAA-AC-4: ツリーにも出ていて md・ノードも持つ印の無いキャンバス（rc.7 / rc.8 が直して印を捨てた・手で書いた [[ ]] のリンク）をツリーで消す・別の note へ移すと、本体を残してツリーから外し、持ち物の印を書く — あとで md のリンクを消す・ノードから外して起動し直してもツリーへ戻らない（Clean Unused Files の候補）', async () => {
        const note = mkNote('NoteI');
        const other = mkNote('NoteJ');
        ledger(note, [{ id: 'doc', ext: 'md', title: 'Doc' }, { id: 'o1', title: 'O' }, { id: 'dx', ext: 'canvas', title: 'DX' }, { id: 'dy', ext: 'canvas', title: 'DY' }]);
        ledger(other, []);
        put(path.join(note, 'doc.md'), '# Doc\n\n[[DX]](dx.canvas)\n');
        writeOut(note, 'o1', [node('n1', { canvasId: 'dy' })]);
        const dx = writeCanvas(note, 'dx');   // 印なし
        const dy = writeCanvas(note, 'dy');
        forgetProcessMarks(dx, dy);
        const fm = new NotesFileManager(note);
        fm.loadStructure();
        expect(treeCanvasIds(fm)).toEqual(['dx', 'dy']);
        const rep = await fm.deleteFile(dx);
        expect(rep.kept).toEqual([{ absPath: dx, reason: 'owned' }]);
        expect(fs.existsSync(dx), 'md が持つ本体は残す').toBe(true);
        expect(marked(dx), 'md だけのものになった — 印を書く').toBe(true);
        const rep2 = H.mover.emptyCleanupReport();
        expect(await fm.moveFileItemToOtherNote('dy', other, { report: rep2 })).toBeTruthy();
        expect(rep2.kept).toEqual([{ absPath: dy, reason: 'owned' }]);
        expect(fs.existsSync(dy), 'ノードが持つ本体は残す').toBe(true);
        expect(marked(dy), 'ノードだけのものになった — 印を書く').toBe(true);
        expect(treeCanvasIds(fm)).toEqual([]);
        // md のリンクを消す・ノードから外す → 起動し直す（プロセスの中の印も無い）→ ツリーへ戻らない
        put(path.join(note, 'doc.md'), '# Doc\n');
        writeOut(note, 'o1', [node('n1')]);
        forgetProcessMarks(dx, dy);
        const fm2 = new NotesFileManager(note);
        fm2.loadStructure();
        expect(treeCanvasIds(fm2)).toEqual([]);
        const scan = await H.cleanup.scanNoteCleanup(note);
        expect(scan.candidates.filter((x: any) => x.type === 'orphan-canvas').map((x: any) => x.relPath).sort()).toEqual(['dx.canvas', 'dy.canvas']);
    });

    test('CAA-AC-1: ツリーの項目になったキャンバスは、前に md・ノードの持ち物として付いたプロセスの中の印を外す — md のリンクを消したあと古い版がツリーに足し、さらにキャンバスを知らない版が台帳から外すと、元の場所へ戻す（印の無い・どこからも指されていないツリーのもの）', async () => {
        const note = mkNote('NoteK');
        ledger(note, [{ id: 'doc', ext: 'md', title: 'Doc' }, { id: 'o1', title: 'O' }]);
        put(path.join(note, 'doc.md'), '# Doc\n\n[[Z]](zc.canvas)\n');
        writeOut(note, 'o1', [node('n1')]);
        const zc = writeCanvas(note, 'zc');   // 印なし（rc.7 が直した）— md が持つ
        forgetProcessMarks(zc);
        const fm = new NotesFileManager(note);
        fm.loadStructure();
        expect(treeCanvasIds(fm)).toEqual([]);   // md が持つ（指しているもので数えた — プロセスの中の印が付く）
        expect(H.attach.isMarkedAttachedCanvas(zc)).toBe(true);
        // md のリンクを消し、古い版（rc.20 まで — 台帳に無い直下のキャンバスを全部足す）が台帳に足した（doc の後ろ）
        put(path.join(note, 'doc.md'), '# Doc\n');
        const st = readJson(path.join(note, 'outline.note'));
        st.items.zc = { type: 'file', id: 'zc', title: 'Z', ext: 'canvas' };
        st.rootIds.splice(1, 0, 'zc');
        put(path.join(note, 'outline.note'), JSON.stringify(st, null, 2));
        fm.invalidateStructureCache();
        expect(treeCanvasIds(fm)).toEqual(['zc']);
        expect(H.attach.isMarkedAttachedCanvas(zc), 'ツリーの項目になった — プロセスの中の印は外す').toBe(false);
        // キャンバスを知らない版（rc.6 以前 — 台帳の canvas の項目を .out とみなして外す）が台帳から外した → 読み直しで元の場所へ戻す
        const st2 = readJson(path.join(note, 'outline.note'));
        delete st2.items.zc;
        st2.rootIds = st2.rootIds.filter((x: string) => x !== 'zc');
        put(path.join(note, 'outline.note'), JSON.stringify(st2, null, 2));
        fm.invalidateStructureCache();
        expect(treeCanvasIds(fm)).toEqual(['zc']);
        expect(fm.getStructure().rootIds.indexOf('zc'), '外れる前の場所（doc の後ろ）').toBe(1);
    });
});
