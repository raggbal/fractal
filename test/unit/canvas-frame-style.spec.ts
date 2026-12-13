/**
 * canvas-frame-style.spec.ts — フレームの見た目の欄（spec 20261211-1911-canvas-frame-style-icon-frame D1 / D4 / D5）の正典（canvas-model.js）と、
 * 参照・写し・MCP
 *
 * - CFS-AC-1: フレームの欄（corner・color・stroke・fill・lineStyle・icon）の読み書き — 無ければ今の形・既定は書かない・stroke / fill が先・
 *   知らない値は残す・version（2 — color だけは 1）・rc.9 / rc.17 の canvas-model の写しで読んで書いても・編集しても残る
 *   （L-20261203-old-version-drops-unknown-kind）。角のアイコンの画像は Clean Unused Files（正典 note-references — 壊れた・知らない version の
 *   canvas からも）で消えず、ノートをまたぐ複製・移動・Duplicate で一緒に写る（同じ名前があれば空いた名前 + icon.src の書き換え）。
 *   MCP の fractal_get は欄をそのまま出し、images に角のアイコンの画像を出す（AC なしの確かめ — bundle の server を子プロセスで起動）
 * - CFS-AC-3（正典の側）: iconToFrame — 名前（無ければ画像のファイル名）・直角・実線・色・角のアイコン・400 × 300・同じ id / 並び / layer
 *
 * 落ちることの確かめ方: この spec の変更（canvas-model.js の「── フレームの見た目 ──」・KNOWN_ITEM_KEYS.frame・listImageSrcs /
 * rewriteImageSrcs / listUnknownSrcsLoose / itemVersion / keepUnknownItemValues のフレームの分）を戻した canvas-model.js で回すと、
 * frameStyle / setFrameStyle / iconToFrame が無い・version が 1 のまま・角のアイコンが canvas-loose でしか数えられない・別の note への
 * 複製が名前の変わる角のアイコンで断られる（null）・MCP の images に出ない、で全部落ちる（2026-12-11 に戻して確かめた）。
 * 2026-12-11 レビューの直し（名前に「2026-12-11 レビュー」の 3 件と iconToFrame の名前）は、作業ツリーの写しに直し（canvas-model.js の
 * isKnownFrameValue・iconToFrame の icon.path / 知らない欄・s3-sync-merge.ts の種類の違う item）だけを逆に当てると 4 件すべて落ちる（2026-12-11 に確かめた）
 */
import { test, expect } from '@playwright/test';
import { spawn, ChildProcessWithoutNullStreams } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import type { NotesFileManager as NotesFileManagerT } from '../../src/shared/notes-file-manager';
import { mergeCanvasText } from '../../src/s3-sync-merge';

// eslint-disable-next-line @typescript-eslint/no-var-requires
const CM = require('../../src/shared/canvas-model.js');
// eslint-disable-next-line @typescript-eslint/no-var-requires
const RC9 = require('../fixtures/canvas-compat/canvas-model-rc9.js');
// eslint-disable-next-line @typescript-eslint/no-var-requires
const RC17 = require('../fixtures/canvas-compat/canvas-model-rc17.js');

/** host の本物の関数を読む（mock は vscode だけ — canvas-file-ops.spec.ts と同じ） */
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
            refs: require('../../src/shared/note-references'),
        };
    } finally { Module._load = o; }
}
const H = loadHost();
const NotesFileManager: typeof NotesFileManagerT = H.NotesFileManager;

const SVG_A = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 4 4"><rect width="4" height="4" fill="#00A4A6"/></svg>', 'utf8');
const SVG_OTHER = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 4 4"><rect width="4" height="4" fill="#123456"/></svg>', 'utf8');
const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');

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
const readCanvas = (p: string) => JSON.parse(fs.readFileSync(p, 'utf8'));
let prevTrash: typeof NotesFileManager.trashImpl = null;
test.beforeEach(() => {
    prevTrash = NotesFileManager.trashImpl;
    NotesFileManager.trashImpl = async (abs: string, opts: { recursive: boolean }) => { fs.rmSync(abs, { recursive: opts.recursive, force: true }); };
});
test.afterEach(() => { NotesFileManager.trashImpl = prevTrash; });
test.afterAll(() => { for (const d of dirs) { try { fs.rmSync(d, { recursive: true, force: true }); } catch { /* noop */ } } });

const frameOf = (c: any, id: string) => c.items.find((it: any) => it.id === id);
const box = (id: string, x: number, y: number) => ({ id, type: 'shape', x, y, w: 100, h: 100, text: '', color: 'blue', shape: 'rect' });

test.describe('CFS-AC-1 フレームの見た目の欄（正典 canvas-model）', () => {
    test('CFS-AC-1: 欄の無いフレームは今の形（version 1・欄を書かない）。setFrameStyle / updateItem は知っている値だけ書き、既定と同じ値（角丸・破線）と null は欄を消す。stroke / fill は color より先・"none" は線なし / 透明。フレームでないものには効かない', () => {
        const c = CM.createCanvas({ id: 'c', title: 'T' });
        const f = CM.addItem(c, 'frame', { x: 0, y: 0, text: 'F' });
        const g = CM.addItem(c, 'frame', { x: 600, y: 0, text: 'G' });
        const s = CM.addItem(c, 'sticky', { x: 0, y: 500 });
        expect(Object.keys(f)).toEqual(['id', 'type', 'x', 'y', 'w', 'h', 'text']);
        expect(CM.frameStyle(f)).toEqual({ corner: 'round', lineStyle: 'dashed', stroke: null, fill: null, icon: null });
        expect(JSON.parse(CM.serializeCanvas(c)).version).toBe(1);

        // 2 つのフレームにまとめて（付箋は飛ばす）。変えたフレームの数を返す
        expect(CM.setFrameStyle(c, [f.id, g.id, s.id], { corner: 'square', lineStyle: 'solid', color: 'blue' })).toBe(2);
        for (const it of [f, g]) { expect(it).toMatchObject({ corner: 'square', lineStyle: 'solid', color: 'blue' }); }
        expect(s).not.toHaveProperty('corner');
        expect(s.color).toBe('yellow');
        // まとめての色 → 線も中もその色（中は描くときに 12% — canvas-render）
        expect(CM.frameStyle(f)).toEqual({ corner: 'square', lineStyle: 'solid', stroke: 'blue', fill: 'blue', icon: null });
        // stroke / fill は color より先・"none" は線なし / 透明・#rrggbb
        CM.setFrameStyle(c, [f.id], { stroke: 'none', fill: '#00A4A6' });
        expect(CM.frameStyle(f)).toMatchObject({ stroke: 'none', fill: '#00A4A6' });
        CM.setFrameStyle(c, [f.id], { stroke: 'red', fill: 'none' });
        expect(CM.frameStyle(f)).toMatchObject({ stroke: 'red', fill: 'none' });
        // 既定と同じ値・null・'' は欄を消す（= 元に戻す）
        expect(CM.setFrameStyle(c, [f.id], { corner: 'round', lineStyle: 'dashed', stroke: null, fill: '' })).toBe(1);
        for (const k of ['corner', 'lineStyle', 'stroke', 'fill']) { expect(f).not.toHaveProperty(k); }
        expect(CM.frameStyle(f)).toEqual({ corner: 'round', lineStyle: 'dashed', stroke: 'blue', fill: 'blue', icon: null });
        // 形の違う値は書かない（何も変えない）: 知らない角・線の種類、まとめての 'none'、色の形でない値、src の無いアイコン
        const before = JSON.stringify(f);
        expect(CM.setFrameStyle(c, [f.id], { corner: 'bevel', lineStyle: 'dotted', color: 'none', stroke: 'rgb(1, 2, 3)', fill: 42, icon: { library: 'AWS' } })).toBe(0);
        expect(CM.setFrameStyle(c, [f.id], { color: '#12345', stroke: 'Blue', fill: '#xyzxyz' })).toBe(0);
        expect(JSON.stringify(f)).toBe(before);
        // 同じ値をもう一度書いても変えない（0）
        expect(CM.setFrameStyle(c, [f.id], { color: 'blue' })).toBe(0);
        // 角のアイコン: { src, library, path } — src が先・この版が知らない欄も残す。null で外す（画像のファイルは触らない — 欄だけ）
        CM.setFrameStyle(c, [f.id], { icon: { library: 'AWS', path: 'Groups/vpc.svg', src: 'images/vpc.svg', theme: { dark: 'images/vpc-dark.svg' } } });
        expect(Object.keys(f.icon)).toEqual(['src', 'library', 'path', 'theme']);
        expect(CM.frameStyle(f).icon).toEqual({ src: 'images/vpc.svg', library: 'AWS', path: 'Groups/vpc.svg' });
        CM.setFrameStyle(c, [f.id], { icon: null });
        expect(f).not.toHaveProperty('icon');
        // updateItem も同じ決まり（値を確かめる）
        CM.updateItem(c, g.id, { corner: 'round', stroke: 'none', color: 'none', icon: { src: 'images/g.svg' } });
        expect(g).not.toHaveProperty('corner');
        expect(g).toMatchObject({ stroke: 'none', color: 'blue', icon: { src: 'images/g.svg' } });
        // 書き出しの欄の並び（icon の後ろに corner・stroke・fill・lineStyle — 古い版が知らない欄として書く所と同じ）
        expect(Object.keys(JSON.parse(CM.serializeCanvas(c)).items[1])).toEqual(['id', 'type', 'x', 'y', 'w', 'h', 'text', 'color', 'icon', 'stroke', 'lineStyle']);
        // 読み取り専用（この版より新しい version）は書かない
        const ro = CM.parseCanvas(JSON.stringify({ version: 99, id: 'r', title: '', items: [{ id: 'f', type: 'frame', x: 0, y: 0, w: 10, h: 10 }], edges: [] })).canvas;
        expect(() => CM.setFrameStyle(ro, ['f'], { corner: 'square' })).toThrow();
    });

    test('CFS-AC-1: 知らない値・形の違う値（知らない角・線の種類・色の形でない値・src の無いアイコン・文字でない color）は読み・貼り付けで残し、その欄が無いのと同じに描く。既定と同じ値・空の値は読んでも残さない', () => {
        const raw = {
            version: 2, id: 'c', title: '', items: [
                { id: 'a', type: 'frame', x: 0, y: 0, w: 100, h: 100, text: '', corner: 'bevel', lineStyle: 'dotted', stroke: { gradient: ['#f00', '#00f'] }, fill: 'rgb(1, 2, 3)', icon: { library: 'AWS' }, color: 7, layer: 'L9' },
                { id: 'b', type: 'frame', x: 200, y: 0, w: 100, h: 100, text: 'B', corner: 'round', lineStyle: 'dashed', stroke: '', fill: null, color: 'purple', icon: { src: 'images/b.svg', extra: { thumb: 'images/t.png' } } },
                { id: 'c2', type: 'frame', x: 400, y: 0, w: 100, h: 100, text: 'C', icon: 'images/legacy.svg' },
            ], edges: [],
        };
        const c = CM.parseCanvas(JSON.stringify(raw)).canvas;
        const a = frameOf(c, 'a'), b = frameOf(c, 'b'), c2 = frameOf(c, 'c2');
        expect(a).toMatchObject({ corner: 'bevel', lineStyle: 'dotted', stroke: { gradient: ['#f00', '#00f'] }, fill: 'rgb(1, 2, 3)', icon: { library: 'AWS' }, color: 7, layer: 'L9' });
        expect(CM.frameStyle(a)).toEqual({ corner: 'round', lineStyle: 'dashed', stroke: null, fill: null, icon: null });
        for (const k of ['corner', 'lineStyle', 'stroke', 'fill']) { expect(b).not.toHaveProperty(k); }
        expect(b.icon).toEqual({ src: 'images/b.svg', extra: { thumb: 'images/t.png' } });
        expect(CM.frameStyle(b)).toEqual({ corner: 'round', lineStyle: 'dashed', stroke: 'purple', fill: 'purple', icon: { src: 'images/b.svg', library: '', path: '' } });
        expect(c2.icon).toBe('images/legacy.svg');
        expect(CM.frameStyle(c2).icon).toBeNull();
        // 書いて読み直しても同じ・コピー貼り付けでも残る
        const text = CM.serializeCanvas(c);
        expect(CM.serializeCanvas(CM.parseCanvas(text).canvas)).toBe(text);
        const ids = CM.pasteFragment(c, CM.extractFragment(c, ['a', 'b', 'c2'], []), 40, 40);
        const pa = frameOf(c, ids[0]), pb = frameOf(c, ids[1]), pc = frameOf(c, ids[2]);
        expect(pa).toMatchObject({ corner: 'bevel', lineStyle: 'dotted', stroke: { gradient: ['#f00', '#00f'] }, fill: 'rgb(1, 2, 3)', icon: { library: 'AWS' }, color: 7 });
        expect(pb.icon).toEqual({ src: 'images/b.svg', extra: { thumb: 'images/t.png' } });
        expect(pc.icon).toBe('images/legacy.svg');
        // 知らない形の欄の中の画像も「使っている」（角のアイコンの知らない欄の中・知らない形の stroke の中）— 角のアイコンの src は listImageSrcs
        const c3 = CM.parseCanvas(JSON.stringify({ version: 2, id: 'x', title: '', items: [
            { id: 'f', type: 'frame', x: 0, y: 0, w: 10, h: 10, icon: { src: 'images/main.svg', dark: { src: 'images/dark.svg' } }, fill: { pattern: { src: 'images/pat.png' } } },
            { id: 'g', type: 'frame', x: 0, y: 0, w: 10, h: 10, icon: { path: 'x', alt: { src: 'images/alt.svg' } } },
        ], edges: [] })).canvas;
        expect(CM.listImageSrcs(c3)).toEqual(['images/main.svg']);
        expect(CM.listUnknownSrcsLoose(c3).sort()).toEqual(['images/alt.svg', 'images/dark.svg', 'images/pat.png']);
        // 名前を変えて写すときは角のアイコンの src も書き換える（画像と同じ — rewriteImageSrcs）
        expect(CM.rewriteImageSrcs(c3, { 'images/main.svg': 'images/main-1.svg' })).toBe(1);
        expect(frameOf(c3, 'f').icon.src).toBe('images/main-1.svg');
    });

    test('CFS-AC-1: version — corner・stroke・fill・lineStyle・icon のどれかを持つ canvas は 2（rc.8 までは知らない欄を捨てる）。color だけのフレームは 1 のまま（最初の版から item の color を残す）', () => {
        const mk = (extra: Record<string, unknown>) => JSON.parse(CM.serializeCanvas(CM.fromObject({ version: 1, id: 'c', title: '', items: [{ id: 'f', type: 'frame', x: 0, y: 0, w: 100, h: 100, text: 'F', ...extra }], edges: [] }).canvas)).version;
        expect(mk({})).toBe(1);
        expect(mk({ color: 'blue' })).toBe(1);
        expect(mk({ color: '#00a4a6' })).toBe(1);
        expect(mk({ corner: 'square' })).toBe(2);
        expect(mk({ stroke: 'none' })).toBe(2);
        expect(mk({ fill: 'red' })).toBe(2);
        expect(mk({ lineStyle: 'solid' })).toBe(2);
        expect(mk({ icon: { src: 'images/a.svg' } })).toBe(2);
        expect(mk({ corner: 'bevel' })).toBe(2);   // 知らない値も（残すので）
        expect(mk({ corner: 'round', lineStyle: 'dashed' })).toBe(1);   // 既定と同じ値は残さない
        // 操作でも上がる（setFrameStyle・updateItem）
        const c = CM.createCanvas({ id: 'c' });
        const f = CM.addItem(c, 'frame', {});
        CM.setFrameStyle(c, [f.id], { color: 'green' });
        expect(c.version).toBe(1);
        CM.setFrameStyle(c, [f.id], { lineStyle: 'solid' });
        expect(c.version).toBe(2);
        const c2 = CM.createCanvas({ id: 'c2' });
        const f2 = CM.addItem(c2, 'frame', {});
        CM.updateItem(c2, f2.id, { icon: { src: 'images/x.svg' } });
        expect(c2.version).toBe(2);
    });

    test('CFS-AC-1: rc.9 / rc.17 の canvas-model の写しで開いても書ける canvas（version 2）で、読んで書いても同じ文字列。動かす・名前 / 大きさを変える・コピー貼り付け・ほかを消す・線を足すをしても欄が残り、この版で開くと同じ見た目', () => {
        const raw = {
            version: 1, id: 'c', title: 'T', items: [
                { id: 'vpc', type: 'frame', x: 0, y: 0, w: 400, h: 300, text: 'VPC', corner: 'square', color: 'purple', lineStyle: 'solid', icon: { src: 'images/vpc.svg', library: 'AWS', path: 'Groups/vpc.svg' }, layer: 'L2' },
                { id: 'sub', type: 'frame', x: 500, y: 0, w: 400, h: 300, text: 'Subnet', stroke: 'none', fill: '#7aa116' },
                box('s', 40, 40), box('t', 600, 60),
            ], edges: [{ id: 'e', from: 's', to: 't' }], layers: [{ id: 'L1', name: '背景', visible: true, locked: false }, { id: 'L2', name: '前面', visible: true, locked: false }],
        };
        const text = CM.serializeCanvas(CM.fromObject(JSON.parse(JSON.stringify(raw))).canvas);
        expect(JSON.parse(text).version).toBe(2);
        for (const [name, M] of [['rc.9', RC9], ['rc.17', RC17]] as const) {
            const p = M.parseCanvas(text);
            expect(p, name).toMatchObject({ ok: true, readOnly: false });
            expect(M.serializeCanvas(p.canvas), `${name}: 読んで書いても同じ文字列`).toBe(text);
            const o = p.canvas;
            M.moveItems(o, ['vpc', 'sub'], 30, 40);
            M.updateItem(o, 'vpc', { text: 'VPC 10.0.0.0/16', w: 500, h: 360 });
            M.updateItem(o, 'sub', { color: 'red' });   // 古い版が color を書いても stroke / fill は残る
            const frag = M.extractFragment(o, ['vpc', 'sub'], []);
            const pasted = M.pasteFragment(o, frag, 1000, 0);
            M.removeItems(o, ['t']);
            M.addEdge(o, 's', 'vpc');
            const mine = CM.parseCanvas(M.serializeCanvas(o)).canvas;
            const check = (id: string, f: Record<string, unknown>) => expect(frameOf(mine, id), `${name}: ${id}`).toMatchObject(f);
            // 貼った写し（並びはレイヤーの順 — 書き出しで並べ直す。名前で引く）
            const copyOf = (text: string) => pasted.find((pid: string) => frameOf(mine, pid) && frameOf(mine, pid).text === text);
            for (const id of ['vpc', copyOf('VPC 10.0.0.0/16')]) {
                check(id, { corner: 'square', color: 'purple', lineStyle: 'solid', icon: { src: 'images/vpc.svg', library: 'AWS', path: 'Groups/vpc.svg' } });
                expect(CM.frameStyle(frameOf(mine, id)), name).toEqual({ corner: 'square', lineStyle: 'solid', stroke: 'purple', fill: 'purple', icon: { src: 'images/vpc.svg', library: 'AWS', path: 'Groups/vpc.svg' } });
            }
            check('vpc', { text: 'VPC 10.0.0.0/16', w: 500, h: 360, x: 30, y: 40, layer: 'L2' });
            for (const id of ['sub', copyOf('Subnet')]) { check(id, { stroke: 'none', fill: '#7aa116', color: 'red' }); }
            // 古い版の「使っている画像」（知らない欄の src）にも角のアイコンが入る — 古い版の Clean Unused Files も消さない
            expect(M.listUnknownSrcsLoose(o), name).toContain('images/vpc.svg');
        }
    });

    test('CFS-AC-1: 角のアイコンの画像は Clean Unused Files で消えない — 正典 note-references は書ける canvas の角のアイコンを画像（canvas-image）として数え、壊れた（files/ の中）・知らない version の canvas の角のアイコンも拾う。アイコンを外したフレームの画像は使われなくなれば候補になる（消すのは選んだときだけ）', async () => {
        const note = tmp('cfs-census-');
        put(path.join(note, 'outline.note'), JSON.stringify({ version: 1, rootIds: ['board', 'future'], items: {
            board: { type: 'file', id: 'board', title: 'board', ext: 'canvas' }, future: { type: 'file', id: 'future', title: 'future', ext: 'canvas' },
        } }, null, 2));
        const c = CM.createCanvas({ id: 'board', title: 'board' });
        const f = CM.addItem(c, 'frame', { x: 0, y: 0, text: 'VPC' });
        CM.setFrameStyle(c, [f.id], { corner: 'square', icon: { src: 'images/vpc.svg', library: 'AWS', path: 'Groups/vpc.svg' } });
        const g = CM.addItem(c, 'frame', { x: 600, y: 0, text: 'old' });
        CM.setFrameStyle(c, [g.id], { icon: { src: 'images/removed.svg' } });
        CM.setFrameStyle(c, [g.id], { icon: null });   // アイコンを外した（画像のファイルは残る）
        put(path.join(note, 'board.canvas'), CM.serializeCanvas(c));
        put(path.join(note, 'future.canvas'), JSON.stringify({ version: 99, id: 'future', title: 'future', items: [{ id: 'x', type: 'frame', icon: { src: 'images/future.svg' } }], edges: [] }));
        put(path.join(note, 'files', 'draft.canvas'), '{ "version": 2, "items": [ { "type": "frame", "icon": { "src": "../images/draft.svg" ');
        for (const n of ['vpc.svg', 'removed.svg', 'future.svg', 'draft.svg']) { put(path.join(note, 'images', n), SVG_A); }
        put(path.join(note, 'images', 'orphan.png'), PNG);
        expect(fs.existsSync(path.join(note, 'images', 'removed.svg'))).toBe(true);   // 外しても消していない

        const list = await H.cleanup.scanSingleNoteCore(note) as Array<{ relPath: string }>;
        const cands = list.map((x) => x.relPath.split(path.sep).join('/')).sort();
        // 候補 = どこからも使っていないものだけ（files/ の壊れた canvas そのものも — 使っている角のアイコンの画像は出さない）
        expect(cands).toEqual(['files/draft.canvas', 'images/orphan.png', 'images/removed.svg']);
        // 正典の数え方: 書ける canvas の角のアイコンは画像として（canvas-image — 文字の値の拾い（canvas-loose）だけに頼らない）
        const census = H.refs.collectNoteReferences(note);
        expect(census.problems).toEqual([]);
        expect(census.referenceOf(path.join(note, 'images', 'vpc.svg'))).toMatchObject({ from: 'board.canvas', form: 'canvas-image' });
        expect(census.isReferenced(path.join(note, 'images', 'future.svg'))).toBe(true);
        expect(census.isReferenced(path.join(note, 'images', 'draft.svg'))).toBe(true);
        // 移動・削除の後始末（canvas の削除の数え方 — 同じ正典）でも、ほかの canvas の角のアイコンは残す
        const keep = H.refs.collectNoteReferences(note, { excludeSources: [path.join(note, 'future.canvas')] });
        expect(keep.isReferenced(path.join(note, 'images', 'vpc.svg'))).toBe(true);
    });

    test('CFS-AC-1: ノートをまたぐ複製・移動・同じ note の Duplicate で角のアイコンの画像も写る（同じ名前があれば空いた名前にして icon.src を書き換える — 同じ写しを指すアイコンと同じ名前）。元は残す / 移動は元を消す', async () => {
        const src = tmp('cfs-copy-src-');
        const fm = new NotesFileManager(src);
        fm.loadStructure();
        const fp = fm.createCanvasFile('ボード', null, null);
        const id = path.basename(fp, '.canvas');
        put(path.join(src, 'images', 'vpc.svg'), SVG_A);
        const c = readCanvas(fp);
        const f = CM.addItem(c, 'frame', { x: 0, y: 0, text: 'VPC' });
        CM.setFrameStyle(c, [f.id], { corner: 'square', color: 'purple', icon: { src: 'images/vpc.svg', library: 'AWS', path: 'Groups/vpc.svg' } });
        CM.addItem(c, 'image', { x: 600, y: 0, src: 'images/vpc.svg', label: 'VPC', icon: { library: 'AWS', path: 'Groups/vpc.svg' } });   // 同じ写しを指すアイコン
        expect(fm.saveCanvasFile(fp, CM.serializeCanvas(c)).ok).toBe(true);
        const before = fs.readFileSync(fp, 'utf8');

        // 別の note へ複製: 移動先に同じ名前の別の画像がある — 空いた名前（vpc-1.svg）に写し、角のアイコンとアイコンの両方を書き換える
        const dst = tmp('cfs-copy-dst-');
        put(path.join(dst, 'images', 'vpc.svg'), SVG_OTHER);
        new NotesFileManager(dst).loadStructure();
        const newId = fm.copyCanvasToOtherNote(id, dst);
        expect(newId).toBeTruthy();
        const copied = readCanvas(path.join(dst, `${newId}.canvas`));
        expect(frameOf(copied, f.id).icon).toEqual({ src: 'images/vpc-1.svg', library: 'AWS', path: 'Groups/vpc.svg' });
        expect(copied.items.find((it: any) => it.type === 'image').src).toBe('images/vpc-1.svg');
        expect(fs.readFileSync(path.join(dst, 'images', 'vpc-1.svg'))).toEqual(SVG_A);
        expect(fs.readFileSync(path.join(dst, 'images', 'vpc.svg'))).toEqual(SVG_OTHER);
        expect(fs.readFileSync(fp, 'utf8')).toBe(before);   // 元はそのまま

        // 同じ note の Duplicate: 画像も複製して 1:1（角のアイコンも新しい名前）
        const dupId = H.ops.duplicateTreeItemEntity(fm, id);
        expect(dupId).toBeTruthy();
        const dup = readCanvas(path.join(src, `${dupId}.canvas`));
        const dupSrc = frameOf(dup, f.id).icon.src;
        expect(dupSrc).not.toBe('images/vpc.svg');
        expect(dup.items.find((it: any) => it.type === 'image').src).toBe(dupSrc);
        expect(fs.existsSync(path.join(src, dupSrc))).toBe(true);

        // 別の note へ移動: 運んだ角のアイコンの画像は元の note でほかが使っていなければ元から消える（Duplicate の写しは別の名前 — 残る）
        const dst2 = tmp('cfs-move-dst-');
        new NotesFileManager(dst2).loadStructure();
        const movedId = await fm.moveFileItemToOtherNote(id, dst2);
        expect(movedId).toBeTruthy();
        const moved = readCanvas(path.join(dst2, `${movedId}.canvas`));
        expect(frameOf(moved, f.id).icon.src).toBe('images/vpc.svg');
        expect(fs.readFileSync(path.join(dst2, 'images', 'vpc.svg'))).toEqual(SVG_A);
        expect(fs.existsSync(fp)).toBe(false);
        expect(fs.existsSync(path.join(src, 'images', 'vpc.svg'))).toBe(false);
        expect(fs.existsSync(path.join(src, dupSrc))).toBe(true);
    });
});

// ─── 2026-12-11 レビューの直し（知らない値を消さない・変換で欄を捨てない・S3 の 3-way で画像とフレームを混ぜない） ───

test.describe('CFS-AC-1 知らない値・形の違う値を残す（2026-12-11 レビュー）', () => {
    test('CFS-AC-1: 「アイコンを外す」「元に戻す」（setFrameStyle / updateItem の null・既定と同じ値）は、この版が知っている形の値だけを消す — 描いていない知らない形の icon・色・角・線の種類（新しい版の値）は一緒に選んでいても残し、その中の画像も「使っている」のまま（listUnknownSrcsLoose — Clean Unused Files の候補にならない）', () => {
        const c = CM.fromObject({ version: 2, id: 'c', title: '', items: [
            { id: 'f1', type: 'frame', x: 0, y: 0, w: 100, h: 100, text: '', icon: { src: 'images/a.svg' }, color: 'blue', stroke: 'red', fill: 'none', corner: 'square', lineStyle: 'solid' },
            { id: 'f2', type: 'frame', x: 200, y: 0, w: 100, h: 100, text: '', icon: { library: 'AWS', variants: [{ src: 'images/b-light.svg' }, { src: 'images/b-dark.svg' }] },
                color: { theme: 'accent' }, stroke: { gradient: ['#f00', '#00f'], src: 'images/g.png' }, fill: 'rgb(1, 2, 3)', corner: 'bevel', lineStyle: 'dotted' },
        ], edges: [] }).canvas;
        const f1 = frameOf(c, 'f1'), f2 = frameOf(c, 'f2');
        const f2Before = JSON.parse(JSON.stringify(f2));
        const loose = CM.listUnknownSrcsLoose(c).slice().sort();
        expect(loose).toEqual(['images/b-dark.svg', 'images/b-light.svg', 'images/g.png']);
        // 2 つ選んで「アイコンを外す」: 描いている f1 の角のアイコンだけ外す（変えたフレームの数は 1）
        expect(CM.setFrameStyle(c, ['f1', 'f2'], { icon: null })).toBe(1);
        expect(f1).not.toHaveProperty('icon');
        // 「元に戻す」（色）・既定の角 / 線の種類: f1 だけ戻る
        expect(CM.setFrameStyle(c, ['f1', 'f2'], { color: null, stroke: null, fill: '', corner: 'round', lineStyle: 'dashed' })).toBe(1);
        for (const k of ['color', 'stroke', 'fill', 'corner', 'lineStyle']) { expect(f1, k).not.toHaveProperty(k); }
        // updateItem も同じ（正典 applyFrameField）
        CM.updateItem(c, 'f2', { icon: null, stroke: null, color: null, corner: 'round' });
        expect(f2).toEqual(f2Before);
        expect(CM.listUnknownSrcsLoose(c).slice().sort()).toEqual(loose);
        // 書いて読み直しても残る
        expect(frameOf(CM.parseCanvas(CM.serializeCanvas(c)).canvas, 'f2')).toEqual(f2Before);
        // 知っている値を選べば、その欄は選んだ値になる（線の色・角 — 選んだ欄だけ）
        expect(CM.setFrameStyle(c, ['f2'], { stroke: 'green', corner: 'square' })).toBe(1);
        expect(f2).toMatchObject({ stroke: 'green', corner: 'square', fill: 'rgb(1, 2, 3)', lineStyle: 'dotted', color: { theme: 'accent' }, icon: f2Before.icon });
    });

    test('CFS-AC-1: アイコンを「フレームにする」と、アイコンの item のこの版が知らない欄（新しい版が足した欄 — 中の画像の src も）は捨てずにフレームに残る（listUnknownSrcsLoose — 保存した後も Clean Unused Files の候補にならない）。画像・フレームの知っている欄と同じ名前の欄は写さない', () => {
        const c = CM.fromObject({ version: 2, id: 'c', title: '', items: [
            { id: 'i', type: 'image', x: 0, y: 0, w: 64, h: 64, src: 'images/ec2.svg', label: 'EC2', icon: { library: 'AWS', path: 'Compute/ec2.svg' },
                thumb: { src: 'images/ec2-thumb.png' }, alt: 'EC2 instance', stroke: 'brown' },
        ], edges: [] }).canvas;
        expect(CM.listUnknownSrcsLoose(c)).toEqual(['images/ec2-thumb.png']);
        const fr = CM.iconToFrame(c, 'i', null);
        expect(fr).toMatchObject({ type: 'frame', text: 'EC2', thumb: { src: 'images/ec2-thumb.png' }, alt: 'EC2 instance', icon: { src: 'images/ec2.svg', library: 'AWS', path: 'Compute/ec2.svg' } });
        for (const k of ['src', 'label', 'stroke']) { expect(fr, k).not.toHaveProperty(k); }   // stroke = フレームの欄の名前（画像の知らない欄 — フレームの線の色として読まない）
        expect(CM.listUnknownSrcsLoose(c)).toEqual(['images/ec2-thumb.png']);
        const re = CM.parseCanvas(CM.serializeCanvas(c)).canvas;
        expect(re.items[0]).toMatchObject({ type: 'frame', thumb: { src: 'images/ec2-thumb.png' }, alt: 'EC2 instance' });
        expect(CM.listUnknownSrcsLoose(re)).toEqual(['images/ec2-thumb.png']);
    });

    test('CFS-AC-1: S3 の 3-way（mergeCanvasText）で、片方がアイコンを「フレームにする」（同じ id のまま type が変わる）と、もう片方の名前の変更・大きさの変更・基準なし（両方の向き）でも画像とフレームの欄が混ざらない — 種類を変えた側を丸ごと取り、もう片方が変えていればその item を写しに残す（衝突に数える）。混ぜた canvas は Duplicate できる', async () => {
        const icon = { id: 'i1', type: 'image', x: 10, y: 20, w: 64, h: 64, src: 'images/a.svg', label: 'EC2', icon: { library: 'AWS', path: 'Compute/a.svg' } };
        const st = { id: 's', type: 'sticky', x: 300, y: 0, w: 100, h: 100, text: '', color: 'yellow' };
        const base = CM.serializeCanvas(CM.fromObject({ version: 2, id: 'c', title: 'T', items: [icon, st], edges: [{ id: 'e', from: 's', to: 'i1' }] }).canvas);
        const edit = (fn: (c: any) => void) => { const c = CM.parseCanvas(base).canvas; fn(c); return CM.serializeCanvas(c); };
        const conv = edit((c) => CM.iconToFrame(c, 'i1', { color: '#ff9900' }));
        const convNoColor = edit((c) => CM.iconToFrame(c, 'i1', null));
        const relabel = edit((c) => CM.updateItem(c, 'i1', { label: 'EC2 prod' }));
        const resize = edit((c) => CM.updateItem(c, 'i1', { w: 96, h: 96 }));
        const converted = CM.parseCanvas(conv).canvas.items[0];
        const IMAGE_FIELDS = ['src', 'label'], FRAME_FIELDS = ['text', 'corner', 'stroke', 'fill', 'lineStyle'];
        /** 混ぜた結果: どの item も種類の欄だけ（フレームに src・label が無い、画像にフレームの欄が無い）・知らない欄の画像なし・線は i1 に付いたまま */
        const merged = (r: { text: string; conflicts: number } | null) => {
            expect(r).toBeTruthy();
            const c = CM.parseCanvas(r!.text).canvas;
            for (const it of c.items) {
                if (it.type === 'frame') { for (const k of IMAGE_FIELDS) { expect(it, `${it.id}.${k}`).not.toHaveProperty(k); } }
                if (it.type === 'image') { for (const k of FRAME_FIELDS) { expect(it, `${it.id}.${k}`).not.toHaveProperty(k); } expect(it.icon).not.toHaveProperty('src'); }
            }
            expect(CM.listUnknownSrcsLoose(c)).toEqual([]);
            expect(CM.findEdge(c, 'e')).toMatchObject({ from: 's', to: 'i1' });
            const i1 = CM.findItem(c, 'i1');
            const copies = c.items.filter((it: any) => /^i1-ext/.test(it.id));
            return { c, i1, copies, conflicts: r!.conflicts };
        };
        // (a) 手元が変換・S3 が名前を変えた（と、その逆の向き）: i1 = 変換したフレーム・名前を変えたアイコンは写しに（ずらして）
        for (const [o, t] of [[conv, relabel], [relabel, conv]]) {
            const m = merged(mergeCanvasText(base, o, t, { id: 'c' }));
            expect(m.i1).toEqual(converted);
            expect(m.copies.map((x: any) => ({ type: x.type, label: x.label, x: x.x, y: x.y }))).toEqual([{ type: 'image', label: 'EC2 prod', x: 34, y: 44 }]);
            expect(m.conflicts).toBe(1);
        }
        // (b) 手元が大きさを変えた・S3 が変換: フレームは 400 × 300（大きさの衝突を手元で取らない）・96 × 96 のアイコンは写しに
        const mb = merged(mergeCanvasText(base, resize, conv, { id: 'c' }));
        expect(mb.i1).toEqual(converted);
        expect(mb.copies.map((x: any) => [x.type, x.w, x.h])).toEqual([['image', 96, 96]]);
        // (c) 基準の中身が無い・手元が変換 / S3 は元のまま: 手元のフレーム（src・label が混ざらない）+ S3 のアイコンは写しに
        const mc = merged(mergeCanvasText(null, conv, base, { id: 'c' }));
        expect(mc.i1).toEqual(converted);
        expect(mc.copies.map((x: any) => x.type)).toEqual(['image']);
        // (d) その逆の向き: 手元のアイコン（フレームの欄が混ざらない）+ S3 の変換したフレームは写しに（変換が消えない）
        const md = merged(mergeCanvasText(null, base, conv, { id: 'c' }));
        expect(md.i1).toEqual(CM.parseCanvas(base).canvas.items[0]);
        expect(md.copies.map((x: any) => ({ type: x.type, text: x.text, corner: x.corner, icon: x.icon }))).toEqual([{ type: 'frame', text: 'EC2', corner: 'square', icon: converted.icon }]);
        // もう片方が変えていない（基準のまま）なら写しは作らない・両方が変換したら欄ごとに混ざる（衝突なし）
        const me = merged(mergeCanvasText(base, conv, base, { id: 'c' }));
        expect([me.i1, me.copies.length, me.conflicts]).toEqual([converted, 0, 0]);
        const mf = merged(mergeCanvasText(base, conv, convNoColor, { id: 'c' }));
        expect([mf.i1, mf.copies.length, mf.conflicts]).toEqual([converted, 0, 0]);

        // 混ぜた canvas（基準なし — (c)）を note に置いて Duplicate できる（知らない欄の画像が無い — 複製を断らない）
        const dir = tmp('cfs-merge-dup-');
        const fm = new NotesFileManager(dir);
        fm.loadStructure();
        const fp = fm.createCanvasFile('board', null, null);
        put(path.join(dir, 'images', 'a.svg'), SVG_A);
        expect(fm.saveCanvasFile(fp, mergeCanvasText(null, conv, base, { id: path.basename(fp, '.canvas') })!.text).ok).toBe(true);
        expect(H.ops.duplicateTreeItemEntity(fm, path.basename(fp, '.canvas'))).toBeTruthy();
    });
});

test.describe('CFS-AC-3 アイコンをフレームにする（正典 canvas-model.iconToFrame）', () => {
    // spec 20261212-1730-canvas-zorder-step-frame-fill D4 で並びの決まりを改めた（同じ並びの所 → そのレイヤーの一番奥。layer はそのまま）。
    // 並びの確かめは CZF-AC-3（下）— ここは名前の「同じ並び」を外し、並びの期待をそのレイヤーの一番奥にした
    test('CFS-AC-3: iconToFrame — 名前（空なら画像のファイル名から拡張子を除いたもの）・直角・実線・色（色の形のときだけ）・角のアイコン（src + icon の写し）・400 × 300・左上・同じ id / layer（並びはそのレイヤーの一番奥 — CZF D4）。付いていた線はそのまま付く。アイコンでなければ何もしない', () => {
        const c = CM.createCanvas({ id: 'c' });
        const before = CM.addItem(c, 'sticky', { x: 0, y: 0 });
        const ic = CM.addItem(c, 'image', { x: 120, y: 140, w: 64, h: 64, src: 'images/Arch_Private-subnet_32.svg', label: 'Private subnet', icon: { library: 'AWS', path: 'Groups/Private-subnet.svg', extra: 1 } });
        CM.updateItem(c, ic.id, {});
        ic.layer = 'L2';
        const after = CM.addItem(c, 'sticky', { x: 800, y: 0 });
        const e = CM.addEdge(c, after.id, ic.id, { label: 'to' });
        const fr = CM.iconToFrame(c, ic.id, { color: '#00a4a6' });
        expect(fr).toEqual({
            id: ic.id, type: 'frame', x: 120, y: 140, w: 400, h: 300, text: 'Private subnet', color: '#00a4a6', corner: 'square', lineStyle: 'solid',
            icon: { src: 'images/Arch_Private-subnet_32.svg', library: 'AWS', path: 'Groups/Private-subnet.svg', extra: 1 }, layer: 'L2',
        });
        // layer 'L2' はこの canvas の layers に無い id = 一番奥のレイヤー（before・after と同じ）— その一番奥（CZF D4）
        expect(c.items.map((it: any) => it.id)).toEqual([ic.id, before.id, after.id]);
        expect(CM.findEdge(c, e.id)).toMatchObject({ from: after.id, to: ic.id, label: 'to' });
        expect(c.version).toBe(2);
        // 名前の無いアイコン・色の形でない色: 画像のファイル名・既定の色（color を書かない）。ファイル名は元のアイコンのファイル（icon.path）が先 —
        // images/ の写しの名前（重なると -1 などが付く）ではない（2026-12-11 レビュー）。icon.path が無ければ写しの src から
        const c2 = CM.createCanvas({ id: 'c2' });
        const ic2 = CM.addItem(c2, 'image', { x: 0, y: 0, src: 'images/sub/Public subnet.v2-1.png', label: '  ', icon: { library: 'AWS', path: 'Groups/Public subnet.v2.png' } });
        const fr2 = CM.iconToFrame(c2, ic2.id, { color: 'none' });
        expect(fr2.text).toBe('Public subnet.v2');
        expect(fr2).not.toHaveProperty('color');
        expect(CM.listImageSrcs(c2)).toEqual(['images/sub/Public subnet.v2-1.png']);
        const ic3 = CM.addItem(c2, 'image', { x: 0, y: 0, src: 'images/Private-subnet_32-1.svg', label: '' });   // 名前だけのアイコン（icon の欄なし）
        const ic4 = CM.addItem(c2, 'image', { x: 0, y: 0, src: 'images/vpc-2.svg', label: '', icon: { library: 'AWS', path: '' } });
        expect([CM.iconToFrame(c2, ic3.id, null).text, CM.iconToFrame(c2, ic4.id, null).text]).toEqual(['Private-subnet_32-1', 'vpc-2']);
        // アイコンでない（ふつうの画像・付箋）・無い id: 何もしない
        const pic = CM.addItem(c2, 'image', { x: 0, y: 0, src: 'images/photo.png' });
        expect(CM.iconToFrame(c2, pic.id, {})).toBeNull();
        expect(CM.findItem(c2, pic.id).type).toBe('image');
        expect(CM.iconToFrame(c2, 'nope', {})).toBeNull();
    });
});

// spec 20261212-1730-canvas-zorder-step-frame-fill D4（正典の側）: 「フレームにする」で作ったフレームは、レイヤーはアイコンのまま、そのレイヤーの一番奥
// （中身を囲む入れ物なので後ろ — 中の色は不透明: D1）。落ちることの確かめ方: canvas-model.js の iconToFrame の sendToBack の 1 行を外すと落ちる
// （アイコンの所の並びのまま — 2026-12-12 に外して確かめた）
test.describe('CZF-AC-3 フレームにしたフレームはそのレイヤーの一番奥（正典 canvas-model.iconToFrame）', () => {
    test('CZF-AC-3: iconToFrame のフレームは、レイヤーはアイコンのまま、そのレイヤーの一番奥に入る（ほかのレイヤー・ほかの item の並びは変えない）。手前のアイコンから順に変えれば、変えたフレームどうしは元の並びのまま', () => {
        const parsed = CM.parseCanvas(JSON.stringify({
            version: 2, id: 'c', title: '',
            items: [
                { id: 'b1', type: 'sticky', x: 0, y: 0, w: 100, h: 100 },
                { id: 't1', type: 'sticky', x: 0, y: 0, w: 100, h: 100, layer: 'T' },
                { id: 'vpc', type: 'image', x: 10, y: 10, w: 64, h: 64, src: 'images/vpc.svg', label: 'VPC', layer: 'T' },
                { id: 'b2', type: 'sticky', x: 0, y: 0, w: 100, h: 100 },
                { id: 'sub', type: 'image', x: 40, y: 40, w: 64, h: 64, src: 'images/sub.svg', label: 'Subnet', layer: 'T' },
                { id: 't2', type: 'sticky', x: 0, y: 0, w: 100, h: 100, layer: 'T' },
            ],
            edges: [],
            layers: [{ id: 'B', name: '奥', visible: true, locked: false }, { id: 'T', name: '手前', visible: true, locked: false }],
        }));
        expect(parsed.ok).toBe(true);
        const c = parsed.canvas;
        const order = () => CM.layerOrderedItems(c).map((it: any) => it.id);
        expect(order()).toEqual(['b1', 'b2', 't1', 'vpc', 'sub', 't2']);
        // 1 つ: レイヤー T の一番奥（レイヤー B のものの手前 — レイヤーの順が先）。layer は T のまま
        const fr = CM.iconToFrame(c, 'sub', null);
        expect(fr).toMatchObject({ id: 'sub', type: 'frame', layer: 'T' });
        expect(order()).toEqual(['b1', 'b2', 'sub', 't1', 'vpc', 't2']);
        // 奥のレイヤー（layer の欄なし）のアイコンも、そのレイヤーの一番奥（layer は書かない）
        const c2 = CM.createCanvas({ id: 'c2' });
        ['a', 'b'].forEach((id) => CM.addItem(c2, 'sticky', { id }));
        CM.addItem(c2, 'image', { id: 'i', x: 0, y: 0, src: 'images/i.svg', label: 'I' });
        const f2 = CM.iconToFrame(c2, 'i', null);
        expect(f2).not.toHaveProperty('layer');
        expect(c2.items.map((it: any) => it.id)).toEqual(['i', 'a', 'b']);
        // 2 つをまとめて（webview の「フレームにする」と同じ — 手前のアイコンから順に）: VPC（奥）・Subnet（手前）の並びのまま、どちらもレイヤーの一番奥
        const c3 = CM.parseCanvas(JSON.stringify({
            version: 2, id: 'c3', title: '',
            items: [
                { id: 'ec2', type: 'image', x: 50, y: 50, w: 64, h: 64, src: 'images/ec2.svg' },
                { id: 'vpc', type: 'image', x: 0, y: 0, w: 64, h: 64, src: 'images/vpc.svg', label: 'VPC' },
                { id: 'sub', type: 'image', x: 20, y: 20, w: 64, h: 64, src: 'images/sub.svg', label: 'Subnet' },
            ],
            edges: [],
        })).canvas;
        CM.iconToFrame(c3, 'sub', null);
        CM.iconToFrame(c3, 'vpc', null);
        expect(c3.items.map((it: any) => [it.id, it.type])).toEqual([['vpc', 'frame'], ['sub', 'frame'], ['ec2', 'image']]);
    });

    // 2026-12-12 レビュー: 一番奥に入れたフレームが、それをすっぽり含む色つきのフレームに隠れていた（並びの一番奥 = 外の VPC より奥）。描くのは
    // D5 の決まり（paintOrderedItems — 入れ子の内のフレームが外の上・フレームでない item はフレームの上）。落ちることの確かめ方: canvas-model.js の
    // paintGroups を「レイヤーごとに items の並びのまま 1 つの組」に戻すと落ちる（2026-12-12 に作業ツリーの写しで確かめた）
    test('CZF-AC-3: VPC のアイコンを先にフレームにして大きくし、あとで中の subnet のアイコンをフレームにしても、subnet は VPC の上に描く（並びは一番奥のまま — 描く重なりは D5: 中の EC2 はさらに上）。ツールバーで色つきのフレームの中に置くフレーム（一番奥 — placeNewItem と同じ）も外のフレームの上', () => {
        const c = CM.parseCanvas(JSON.stringify({
            version: 2, id: 'c', title: '',
            items: [{ id: 'vpc', type: 'image', x: 0, y: 0, w: 64, h: 64, src: 'images/vpc.svg', label: 'VPC', icon: { library: 'AWS', path: 'vpc.svg' } }],
            edges: [],
        })).canvas;
        CM.iconToFrame(c, 'vpc', { color: '#8c4fff' });
        CM.updateItem(c, 'vpc', { w: 900, h: 700 });
        CM.addItem(c, 'image', { id: 'sub', x: 40, y: 60, w: 64, h: 64, src: 'images/sub.svg', label: 'Public subnet', icon: { library: 'AWS', path: 'sub.svg' } });
        CM.addItem(c, 'image', { id: 'ec2', x: 80, y: 120, w: 48, h: 48, src: 'images/ec2.svg', label: 'EC2', icon: { library: 'AWS', path: 'ec2.svg' } });
        CM.iconToFrame(c, 'sub', { color: '#7aa116' });
        expect(c.items.map((it: any) => it.id)).toEqual(['sub', 'vpc', 'ec2']);   // 並びはそのレイヤーの一番奥（D4 のまま）
        expect(CM.paintOrderedItems(c).map((it: any) => it.id)).toEqual(['vpc', 'sub', 'ec2']);
        // ツールバーのフレーム（webview の placeNewItem — addItem の後に placeAtBack。spec 20261212-1730 2026-12-13 の改め 2 で sendToBack から替えた —
        // 重なり順の操作の sendToBack はフレームを動かさない）: 色つきの VPC の中なら VPC の上・中の付箋の下
        const t = CM.parseCanvas(JSON.stringify({
            version: 3, id: 't', title: '',
            items: [{ id: 'vpc', type: 'frame', x: -600, y: -500, w: 2000, h: 1600, text: 'VPC', color: 'purple' }, { id: 's', type: 'sticky', x: 0, y: 0, w: 160, h: 120 }],
            edges: [],
        })).canvas;
        const nf = CM.addItem(t, 'frame', { x: -100, y: -100, text: 'Frame' });
        CM.placeAtBack(t, [nf.id]);
        expect(t.items.map((it: any) => it.id)).toEqual([nf.id, 'vpc', 's']);
        expect(CM.paintOrderedItems(t).map((it: any) => it.id)).toEqual(['vpc', nf.id, 's']);
    });
});

// ─── MCP（bundle の server を子プロセスで起動 — canvas-mcp.spec.ts と同じ経路） ───

const ROOT = path.resolve(__dirname, '../..');
const SERVER = path.join(ROOT, 'agent-capability', 'plugin', 'server', 'server.mjs');

class Client {
    private proc: ChildProcessWithoutNullStreams;
    private buf = '';
    private nextId = 1;
    private waiting = new Map<number, (msg: any) => void>();
    constructor() {
        this.proc = spawn(process.execPath, [SERVER], { stdio: ['pipe', 'pipe', 'pipe'], env: { ...process.env, FRACTAL_TRASH_DIR: tmp('cfs-mcp-trash-') } });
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
    async get(args: object): Promise<any> {
        const r = await this.request('tools/call', { name: 'fractal_get', arguments: args });
        expect(r.error, JSON.stringify(r.error)).toBeUndefined();
        const text = (r.result.content || []).map((x: any) => x.text).join('\n');
        expect(r.result.isError, text).toBeFalsy();
        return JSON.parse(text);
    }
    close() { this.proc.stdin.end(); this.proc.kill(); }
}

test.describe('CFS-AC-1 MCP（AC なし — fractal_get は欄をそのまま出す）', () => {
    test('CFS-AC-1: MCP の fractal_get で、フレームの欄（corner・color・stroke・fill・lineStyle・icon）が正典で読んだままの形で出て、images に角のアイコンの画像（absPath・exists）が出る。canvas は書き換えない', async () => {
        expect(fs.existsSync(SERVER), 'plugin/server/server.mjs が無い（npm run compile か node agent-capability/server-src/build.mjs）').toBe(true);
        const dir = tmp('cfs-mcp-');
        const c = CM.createCanvas({ id: 'board', title: 'ボード' });
        const f = CM.addItem(c, 'frame', { x: 0, y: 0, text: 'VPC' });
        CM.setFrameStyle(c, [f.id], { corner: 'square', color: 'purple', stroke: 'none', fill: '#7aa116', lineStyle: 'solid', icon: { src: 'images/vpc.svg', library: 'AWS', path: 'Groups/vpc.svg' } });
        const canvasPath = path.join(dir, 'board.canvas');
        put(canvasPath, CM.serializeCanvas(c));
        put(path.join(dir, 'images', 'vpc.svg'), SVG_A);
        put(path.join(dir, 'outline.note'), JSON.stringify({ version: 1, rootIds: ['board'], items: { board: { type: 'file', id: 'board', title: 'ボード', ext: 'canvas' } } }, null, 2));
        const text = fs.readFileSync(canvasPath, 'utf8');
        const client = new Client();
        try {
            await client.init();
            const r = await client.get({ path: canvasPath });
            expect(r).toMatchObject({ ok: true, kind: 'canvas', readOnly: false, itemCount: 1 });
            expect(r.canvas.items[0]).toEqual(CM.parseCanvas(text).canvas.items[0]);
            expect(r.canvas.items[0]).toMatchObject({ corner: 'square', color: 'purple', stroke: 'none', fill: '#7aa116', lineStyle: 'solid', icon: { src: 'images/vpc.svg', library: 'AWS', path: 'Groups/vpc.svg' } });
            expect(r.images).toEqual([{ src: 'images/vpc.svg', absPath: path.join(dir, 'images', 'vpc.svg'), exists: true }]);
        } finally { client.close(); }
        expect(fs.readFileSync(canvasPath, 'utf8')).toBe(text);
    });
});
