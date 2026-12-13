/**
 * notetree-dnd-matrix.spec.ts — note ツリーへの D&D の対応表（出所 × 落とす所）を、すべての組で本物の drag にかける（2026-12-13）
 *
 * きっかけ: outliner のノードのファイルをツリーの「隣り合う 2 つの .out 行の間」へ運ぶと線が出ず置けなかった（notetree-dnd-outrows.spec.ts）。
 * 同じ形の穴（行の全域を「行の中へ」にして、隣り合う 2 行の境目を潰す）がほかの出所・行にも無いかを、表で全部の組を踏んで確かめる。
 * 表に無い組を作ったとき（新しい出所・行の種類・帯）にここが落ちるように、出所 × 落とす所の全セルを 1 本ずつのテストにしている。
 *
 * 落とす所（TARGETS — ツリーは de Bruijn 列で 6 種類の行の「上の行 → 下の行」36 通りがすべて 1 回ずつ隣り合う）
 *   - 隣り合う 2 行の間（36 通り。上の行の下の帯 → 2 行の隙間 → 下の行の上の帯を順に通り、3 か所の 1 つで離す）
 *   - 各種類の行の真ん中、開いたフォルダの見出しの真ん中・見出しと最初の子の間・子の間・子の真ん中・最後の子の下
 *   - いちばん上（最初の行より上の余白）・最後の行の下の空き
 * 期待（今の製品の規則から — 新しい規則は作らない）
 *   - 間: その 2 行の間に線が 1 本（黄色・青なし）、離すとその位置に置く（host への頼みの parentId / index）
 *   - 行の真ん中: 出所ごとの「行の中」の意味（md 行 = その md へ・.out 行 = その outliner へ・linkedfd 行 = その linkedfd へ・
 *     フォルダ = その中 — ツリーの中の移動は先頭 / 外から来た物は末尾 = W5）。「中」の意味が無い組は、その行の前後の線 = 兄弟として置く
 *   - 受け付けない組: 線も黄色も青も出さず、drop も起きない（ツリーに置ける物の無い outliner のノード = 文字だけのノード）。
 *     受け付けない種類が混ざるときは今ある通知（linkedfd の dir → md 行 = 「Folders cannot be dropped here.」・
 *     ツリーの複数選択の .out = 「… outline file(s) skipped …」）
 *   - どのセルも「drop の直前に見えていた表示 = 実際に置いた所」
 *
 * 本物の drag の並び（L-20261124-dragenter-only-drop: 足さない・省かない）
 *   - ページの中の出所（ツリー・md・outliner・mindmap・linkedfd view）は本物のマウス（page.mouse の down → move → up）。送り手の本物の
 *     dragstart が積んだ中身のまま、Chromium の drag の判定（dragover で受け付けていなければ drop を送らない）を通る
 *   - 外の出所（Finder のファイル・VS Code の Explorer）は CDP の Input.dispatchDragEvent（本物の判定）: dragEnter → dragOver … → drop、
 *     Explorer + Shift で止めて離す = dragEnter → drop（2026-11-24 実機の記録の並び）
 *   - window の capture で実際に届いた drop の相手を記録し、受け付けたセルは drop が 1 回届いたこと・受け付けないセルは届かないことを見る
 *
 * ハーネス: standalone-notes.html（本番と同じ notes-file-panel.js・outliner.js・editor.js・notes-folder-view.js）。host への頼みは bridge を
 * 記録するだけ（ツリーは変わらない — 同じページで何度でも drag できる）。頼みの中身から host が置く位置までは notetree-dnd-outrows.spec.ts が
 * 本物の NotesEditorProvider で確かめる。
 *
 * MATRIX_RECORD=1 で全セルの実際の振る舞いを MATRIX_OUT（既定 os.tmpdir()/notetree-dnd-matrix）に JSON で書く（調べるとき用）。
 *
 * 直す前に落ちることの確かめ（2026-12-13 に実施 — notes-file-panel.js の直しを git diff の逆適用で外し、test/build-standalone-notes.js で html を作り直して回す）:
 *   - 直しを全部外す（HEAD）: 1300 セル中 330 落ちる（outliner → .out 行・linkedfd 行の境目、md のリンク → linkedfd 行の境目、linkedfd view →
 *     .out 行の境目と上の余白、開いたフォルダの見出しの真ん中・見出しと最初の子の間、📄 アイコンのフォルダの中、文字だけのノードの嘘の線、
 *     Explorer + Shift で止めて離す上の余白・下の空き）
 *   - 最初の報告の直し（outliner → .out 行の帯）だけ: 244 落ちる（ほかの出所・行の同じ形の穴）
 *   - 全部の直し: 1300 通る
 */
import { test, expect, Page, CDPSession, Browser } from '@playwright/test';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

const VIEWPORT = { width: 1600, height: 2600 };   // 49 行のツリーと下の空きがスクロールなしで収まる高さ
const RECORD = process.env.MATRIX_RECORD === '1';
const RESULTS_DIR = process.env.MATRIX_OUT || path.join(os.tmpdir(), 'notetree-dnd-matrix');
const MOD = process.platform === 'darwin' ? 'Meta' : 'Control';

// ───────────────────────── ツリーの形 ─────────────────────────
const KINDS = ['out', 'md', 'canvas', 'file', 'vf', 'lf'] as const;   // vf = 仮想フォルダ（閉じている）/ lf = linkedfd
type Kind = typeof KINDS[number];
/** de Bruijn B(6,2): 隣り合う 2 行の種類の組（同じ種類の 2 行も）が 36 通りすべて 1 回ずつ現れる列（37 行） */
function deBruijn(k: number, n: number): number[] {
    const a = new Array(k * n).fill(0);
    const seq: number[] = [];
    const db = (t: number, p: number): void => {
        if (t > n) { if (n % p === 0) { for (let j = 1; j <= p; j++) { seq.push(a[j]); } } return; }
        a[t] = a[t - p];
        db(t + 1, p);
        for (let j = a[t - p] + 1; j < k; j++) { a[t] = j; db(t + 1, t); }
    };
    db(1, 1);
    return seq;
}
const SEQ: Kind[] = (() => { const s = deBruijn(KINDS.length, 2); return s.concat([s[0]]).map((i) => KINDS[i]); })();
const ROW = (i: number): string => 'r' + String(i).padStart(2, '0') + SEQ[i];
/** 開いたフォルダ xf の子（md / .out / 📎）と、ツリーの中の出所を入れる開いたフォルダ src の子 */
const XF_KIDS = ['x1md', 'x2out', 'x3file'];
const SRC_KIDS: Array<[string, Kind]> = [['s_md', 'md'], ['s_out', 'out'], ['s_canvas', 'canvas'], ['s_file', 'file'], ['s_vf', 'vf'], ['s_lf', 'lf']];
const ROOT_IDS: string[] = SEQ.map((_k, i) => ROW(i)).concat(['xf', 'src', 'tail']);
const KIND_OF: Record<string, Kind> = {};
SEQ.forEach((k, i) => { KIND_OF[ROW(i)] = k; });
KIND_OF.x1md = 'md'; KIND_OF.x2out = 'out'; KIND_OF.x3file = 'file'; KIND_OF.xf = 'vf'; KIND_OF.tail = 'md';
const CHILD_COUNT: Record<string, number> = { xf: XF_KIDS.length };
SEQ.forEach((k, i) => { if (k === 'vf') { CHILD_COUNT[ROW(i)] = 1; } });

function buildFixture(): { fileList: any[]; structure: any } {
    const fileList: any[] = [];
    const items: Record<string, any> = {};
    const add = (id: string, kind: Kind): void => {
        if (kind === 'vf') {
            items[id] = { type: 'folder', id, title: id, childIds: [id + 'c'], collapsed: true };
            add(id + 'c', 'md');
            return;
        }
        if (kind === 'lf') {
            items[id] = { type: 'file', id, title: id, ext: 'folder' };
            fileList.push({ filePath: '', title: id, id, kind: 'folder', broken: false });
            return;
        }
        if (kind === 'file') {
            items[id] = { type: 'file', id, title: id, ext: 'file', filename: id + '.pdf' };
            fileList.push({ filePath: '', title: id, id, kind: 'file' });
            return;
        }
        items[id] = { type: 'file', id, title: id, ext: kind, filePath: '/n/' + id + '.' + kind };
        fileList.push({ filePath: '/n/' + id + '.' + kind, title: id, id, kind });
    };
    SEQ.forEach((k, i) => add(ROW(i), k));
    XF_KIDS.forEach((id) => add(id, KIND_OF[id]));
    items.xf = { type: 'folder', id: 'xf', title: 'xf', childIds: XF_KIDS.slice(), collapsed: false };
    SRC_KIDS.forEach(([id, k]) => add(id, k));
    items.src = { type: 'folder', id: 'src', title: 'src', childIds: SRC_KIDS.map(([id]) => id), collapsed: false };
    add('tail', 'md');
    return { fileList, structure: { version: 1, rootIds: ROOT_IDS.slice(), items } };
}
const FX = buildFixture();

// ───────────────────────── 落とす所 ─────────────────────────
type SpotName = 'upper-bottom' | 'gap' | 'lower-top' | 'center' | 'list-top' | 'below-last';
interface Target {
    id: string;
    kind: 'gap' | 'center';
    upper?: string;
    lower?: string;
    row?: string;
    /** 寄っていく道（順に止まって表示を見る）。drop で離す */
    path: SpotName[];
    drop: SpotName;
    /** 間: 出るはずの線（前の行 / 後ろの行 — 線はツリーの行の兄弟）と置く位置 */
    line?: [string | null, string | null];
    parentId?: string | null;
    index?: number;
}
const TARGETS: Target[] = (() => {
    const t: Target[] = [];
    const drops: SpotName[] = ['upper-bottom', 'gap', 'lower-top'];
    const via: SpotName[] = ['center', 'upper-bottom', 'gap', 'lower-top'];
    for (let i = 0; i + 1 < SEQ.length; i++) {
        t.push({ id: `gap ${SEQ[i]}|${SEQ[i + 1]}`, kind: 'gap', upper: ROW(i), lower: ROW(i + 1), path: via, drop: drops[i % 3], line: [ROW(i), ROW(i + 1)], parentId: null, index: i + 1 });
    }
    for (const k of KINDS) {
        const rows = SEQ.map((x, i) => (x === k ? i : -1)).filter((i) => i >= 0);
        t.push({ id: `center ${k}`, kind: 'center', row: ROW(rows[Math.floor(rows.length / 2)]), path: ['center'], drop: 'center' });
    }
    t.push({ id: 'center open folder (xf)', kind: 'center', row: 'xf', path: ['center'], drop: 'center' });
    t.push({ id: 'gap open folder header|first child', kind: 'gap', upper: 'xf', lower: 'x1md', path: via, drop: 'upper-bottom', line: [null, 'x1md'], parentId: 'xf', index: 0 });
    t.push({ id: 'gap child x1|x2', kind: 'gap', upper: 'x1md', lower: 'x2out', path: via, drop: 'gap', line: ['x1md', 'x2out'], parentId: 'xf', index: 1 });
    t.push({ id: 'gap child x2|x3', kind: 'gap', upper: 'x2out', lower: 'x3file', path: via, drop: 'lower-top', line: ['x2out', 'x3file'], parentId: 'xf', index: 2 });
    t.push({ id: 'center child md (x1)', kind: 'center', row: 'x1md', path: ['center'], drop: 'center' });
    t.push({ id: 'center child out (x2)', kind: 'center', row: 'x2out', path: ['center'], drop: 'center' });
    t.push({ id: 'center child file (x3)', kind: 'center', row: 'x3file', path: ['center'], drop: 'center' });
    t.push({ id: 'below last child (x3)', kind: 'gap', upper: 'x3file', lower: 'src', path: ['center', 'upper-bottom'], drop: 'upper-bottom', line: ['x3file', null], parentId: 'xf', index: XF_KIDS.length });
    t.push({ id: 'top (above the first row)', kind: 'gap', lower: ROW(0), path: ['center', 'lower-top', 'list-top'], drop: 'list-top', line: [null, ROW(0)], parentId: null, index: 0 });
    t.push({ id: 'empty area below the last row', kind: 'gap', upper: 'tail', path: ['center', 'upper-bottom', 'below-last'], drop: 'below-last', line: ['tail', null], parentId: null, index: ROOT_IDS.length });
    return t;
})();

// ───────────────────────── 出所と、出所ごとの期待 ─────────────────────────
/** 行の真ん中の「中」の意味: 頼む bridge と、行の id が入る引数の位置（val = その引数の期待。省略 = 行の id） */
interface Into { m: string; at: number; val?: (row: string) => unknown; also?: Array<[number, unknown]>; notify?: RegExp }
type IntoRule = Into | 'sibling' | 'reject';
interface Profile {
    /** 兄弟として置く・フォルダの中へ置く bridge と、(parentId, index) の引数の位置 */
    place: string;
    pi: number;
    ii: number;
    /** ツリーの中の移動（フォルダの中 = 先頭）。外から来た物はフォルダの中 = 末尾（W5） */
    internal?: boolean;
    /** ツリーに置ける物が無い（`.out` 行・linkedfd 行の中だけが受け手） */
    plain?: boolean;
    out: IntoRule;
    md: IntoRule;
    lf: IntoRule;
}
interface Source {
    id: string;
    profile: Profile;
    setup: (page: Page) => Promise<void>;
    grab?: { sel: string; at?: 'center' | 'left' };
    cdp?: { data: () => any; shiftStill?: boolean };
}

const OUT_PATH = (row: string): string => '/n/' + row + '.out';
const intoOutNode: Into = { m: 'notesMoveOutNodeSubtreeIntoOut', at: 1, val: OUT_PATH };
const intoMdNode: Into = { m: 'notesAttachOutNodeAssetsToMdItem', at: 1 };
const intoLfNode: Into = { m: 'sendOutNodesToFolderLinkFromDrop', at: 1, also: [[2, '']] };
const NODE_PROFILE = (place: string): Profile => ({ place, pi: 1, ii: 2, out: intoOutNode, md: intoMdNode, lf: intoLfNode });
const MDLINK_PROFILE = (place: string, kind: 'subpage' | 'file', href: string): Profile => ({
    place, pi: 1, ii: 2,
    out: { m: 'notesImportMdLinkIntoOutItem', at: 2, also: [[1, kind]] },
    md: { m: 'notesLinkMdLinkIntoMdItem', at: 2, also: [[1, kind]] },
    lf: { m: 'folderViewMoveFromMd', at: 0, also: [[1, ''], [2, href], [3, MD_PATH], [4, kind === 'subpage']] },
});
const TREE_SIBLING: Profile = { place: 'moveItem', pi: 1, ii: 2, internal: true, out: 'sibling', md: 'sibling', lf: 'sibling' };
const MULTI_ALL_NOTICE = /outline file\(s\) skipped/;

const OUT_KEY = '/n/srcout.out';
const MD_PATH = '/n/memo.md';
const MD_TEXT = '# Memo\n\n[[Sub]](sub.md)\n\n[📎 doc.pdf](files/doc.pdf)\n\n[[Board]](board.canvas)\n\nboth: [[Two]](two.md) and [📎 three.pdf](files/three.pdf) end\n';
const FV_ENTRIES = [{ name: 'dirA', relPath: 'dirA', isDir: true }, { name: 'a.txt', relPath: 'a.txt', isDir: false }];
const DROP_FILE = path.join(os.tmpdir(), 'notetree-dnd-matrix-drop', 'dropped.md');
const EXPLORER_DATA = (): any => ({
    items: [{ mimeType: 'text/plain', data: '/tmp/x/a.md' }, { mimeType: 'application/vnd.code.uri-list', data: 'file:///tmp/x/a.md' }],
    dragOperationsMask: 1 | 2 | 16,
});

function n(id: string, text: string, extra: any = {}) {
    return Object.assign({ id, parentId: null, children: [], text, tags: [], isPage: false, pageId: null, collapsed: false, checked: null, subtext: '', images: [], filePath: null }, extra);
}
const OUT_DATA = (viewMode?: string): any => Object.assign({
    version: 1, rootIds: ['pg', 'fl', 'cv', 'pl', 'pg2', 'fl2'],
    nodes: {
        pg: n('pg', 'Page one', { isPage: true, pageId: 'page-1' }),
        fl: n('fl', 'doc.pdf', { filePath: 'files/doc.pdf' }),
        cv: n('cv', 'Board', { canvasId: 'nodecv' }),
        pl: n('pl', 'plain'),
        pg2: n('pg2', 'Page two', { isPage: true, pageId: 'page-2' }),
        fl2: n('fl2', 'doc2.pdf', { filePath: 'files/doc2.pdf' }),
    },
}, viewMode ? { viewMode } : {});

async function showOutliner(page: Page, viewMode?: string): Promise<void> {
    await page.evaluate(({ data, key }) => {
        (window as any).__testApi.emitHostMessage({ type: 'updateData', kind: 'out', data, outFileKey: key, fileChangeId: 7 });
    }, { data: OUT_DATA(viewMode), key: OUT_KEY });
    if (viewMode === 'mindmap') { await page.waitForSelector('.mindmap-node[data-node-id="pg"] .mindmap-node-box', { timeout: 5000 }); }
    else { await page.waitForSelector('.outliner-node[data-id="pg"] .outliner-page-icon', { timeout: 5000 }); }
}
async function showMd(page: Page): Promise<void> {
    await page.evaluate(({ md, fp }) => {
        (window as any).__testApi.emitHostMessage({ type: 'updateData', kind: 'md', markdown: md, filePath: fp, documentBaseUri: '' });
    }, { md: MD_TEXT, fp: MD_PATH });
    await page.waitForSelector('.markdown-container .editor a[data-subpage="true"]', { timeout: 5000 });
}
async function showFolderView(page: Page): Promise<void> {
    await page.evaluate((entries) => {
        (window as any).__folderViewDispatcher.showFolderView('flx', 'Docs');
        window.postMessage({ type: 'folderViewListResult', folderLinkId: 'flx', relPath: '', entries }, '*');
    }, FV_ENTRIES);
    await page.waitForSelector('.fv-row[data-rel="a.txt"]', { timeout: 5000 });
}
async function cmdClickAll(page: Page, sels: string[]): Promise<void> {
    for (const sel of sels) { await page.locator(sel).click({ modifiers: [MOD] }); }
}
const treeRowSel = (id: string): string => '#notesFileList .file-panel-item[data-item-id="' + id + '"]';
const treeFolderSel = (id: string): string => '#notesFileList .file-panel-folder[data-item-id="' + id + '"] > .file-panel-folder-header';

const SOURCES: Source[] = [
    {
        id: 'tree md', setup: async () => { /* ツリーだけ */ }, grab: { sel: treeRowSel('s_md') },
        profile: {
            place: 'moveItem', pi: 1, ii: 2, internal: true,
            out: { m: 'notesImportMdIntoOut', at: 1, also: [[0, 's_md']] },
            md: { m: 'notesLinkMdIntoMd', at: 1, also: [[0, 's_md']] },
            lf: { m: 'folderViewMoveIn', at: 0, also: [[1, ''], [2, 'md'], [3, 's_md']] },
        },
    },
    {
        id: 'tree file', setup: async () => { /* ツリーだけ */ }, grab: { sel: treeRowSel('s_file') },
        profile: {
            place: 'moveItem', pi: 1, ii: 2, internal: true,
            out: { m: 'notesImportFileIntoOut', at: 1, also: [[0, 's_file']] },
            md: { m: 'notesAttachFileIntoMd', at: 1, also: [[0, 's_file']] },
            lf: { m: 'folderViewMoveIn', at: 0, also: [[1, ''], [2, 'file'], [3, 's_file']] },
        },
    },
    {
        id: 'tree canvas', setup: async () => { /* ツリーだけ */ }, grab: { sel: treeRowSel('s_canvas') },
        profile: {
            place: 'moveItem', pi: 1, ii: 2, internal: true,
            out: { m: 'notesImportTreeItemsIntoOutItemBatch', at: 1, also: [[0, [{ kind: 'canvas', id: 's_canvas', filePath: null }]]] },
            md: { m: 'attachTreeItemsIntoMdItemBatch', at: 1, also: [[0, [{ kind: 'canvas', id: 's_canvas', filePath: null }]]] },
            lf: 'sibling',   // 規則なし（報告に挙げた）: 1 つのキャンバスを linkedfd 行の真ん中へ = ツリーの中の並べ替え
        },
    },
    { id: 'tree out', setup: async () => { /* ツリーだけ */ }, grab: { sel: treeRowSel('s_out') }, profile: TREE_SIBLING },
    { id: 'tree virtual folder', setup: async () => { /* ツリーだけ */ }, grab: { sel: treeFolderSel('s_vf') }, profile: TREE_SIBLING },
    { id: 'tree linkedfd', setup: async () => { /* ツリーだけ */ }, grab: { sel: treeRowSel('s_lf') }, profile: TREE_SIBLING },
    {
        id: 'tree multi (md + file + canvas)', grab: { sel: treeRowSel('s_md') },
        setup: (page) => cmdClickAll(page, [treeRowSel('s_md'), treeRowSel('s_file'), treeRowSel('s_canvas')]),
        profile: {
            place: 'moveItems', pi: 1, ii: 2, internal: true,
            out: { m: 'notesImportTreeItemsIntoOutItemBatch', at: 1 },
            md: { m: 'attachTreeItemsIntoMdItemBatch', at: 1 },
            lf: { m: 'folderViewMoveInBatch', at: 0, also: [[1, '']] },
        },
    },
    {
        id: 'tree multi (all kinds)', grab: { sel: treeRowSel('s_md') },
        setup: (page) => cmdClickAll(page, [treeRowSel('s_md'), treeRowSel('s_out'), treeRowSel('s_canvas'), treeRowSel('s_file'), treeFolderSel('s_vf'), treeRowSel('s_lf')]),
        profile: {
            place: 'moveItems', pi: 1, ii: 2, internal: true,
            out: { m: 'notesImportTreeItemsIntoOutItemBatch', at: 1, notify: MULTI_ALL_NOTICE },
            md: { m: 'attachTreeItemsIntoMdItemBatch', at: 1, notify: MULTI_ALL_NOTICE },
            lf: { m: 'folderViewMoveInBatch', at: 0, also: [[1, '']], notify: MULTI_ALL_NOTICE },
        },
    },
    { id: 'md subpage link', setup: showMd, grab: { sel: '.markdown-container .editor a[data-subpage="true"][href="sub.md"]', at: 'left' }, profile: MDLINK_PROFILE('notesRegisterSubpageFromMd', 'subpage', 'sub.md') },
    { id: 'md 📎 file link', setup: showMd, grab: { sel: '.markdown-container .editor a[data-is-file-attachment="true"][data-markdown-path="files/doc.pdf"]', at: 'left' }, profile: MDLINK_PROFILE('notesRegisterFileFromMdLink', 'file', 'files/doc.pdf') },
    { id: 'md canvas picture card', setup: showMd, grab: { sel: '.markdown-container .editor a.md-canvas-embed .md-canvas-embed-title' }, profile: MDLINK_PROFILE('notesRegisterSubpageFromMd', 'subpage', 'board.canvas') },
    {
        id: 'md multi links (range selection)', grab: { sel: '.markdown-container .editor a[data-subpage="true"][href="two.md"]', at: 'left' },
        setup: async (page) => {
            await showMd(page);
            await page.evaluate(() => {   // 「both: … end」の段落をまるごと選ぶ（subpage と 📎 の 2 つ）
                const p = (document.querySelector('.markdown-container .editor a[href="two.md"]') as HTMLElement).closest('p') as HTMLElement;
                const r = document.createRange();
                r.selectNodeContents(p);
                const s = window.getSelection()!;
                s.removeAllRanges();
                s.addRange(r);
            });
        },
        profile: {
            place: 'notesRegisterFromMdLinksBatch', pi: 1, ii: 2,
            out: { m: 'importMdLinksIntoOutItemBatch', at: 1 },
            md: { m: 'linkMdLinksIntoMdItemBatch', at: 1 },
            lf: { m: 'folderViewMoveFromMdBatch', at: 0, also: [[1, '']] },
        },
    },
    { id: 'outliner 📄 page icon', setup: (p) => showOutliner(p), grab: { sel: '.outliner-node[data-id="pg"] .outliner-page-icon' }, profile: NODE_PROFILE('notesImportOutPageNodeAsMd') },
    { id: 'outliner 📎 file icon', setup: (p) => showOutliner(p), grab: { sel: '.outliner-node[data-id="fl"] .outliner-file-icon' }, profile: NODE_PROFILE('notesRegisterFileFromOutNode') },
    { id: 'outliner canvas icon', setup: (p) => showOutliner(p), grab: { sel: '.outliner-node[data-id="cv"] .outliner-canvas-icon' }, profile: NODE_PROFILE('notesRegisterNodeAssets') },
    { id: 'outliner bullet (page node)', setup: (p) => showOutliner(p), grab: { sel: '.outliner-node[data-id="pg"] .outliner-bullet' }, profile: NODE_PROFILE('notesRegisterNodeAssets') },
    {
        id: 'outliner bullet (text-only node)', setup: (p) => showOutliner(p), grab: { sel: '.outliner-node[data-id="pl"] .outliner-bullet' },
        profile: { place: '-', pi: 1, ii: 2, plain: true, out: intoOutNode, md: 'reject', lf: intoLfNode },
    },
    {
        id: 'outliner multi (bullet of a text-only node)', grab: { sel: '.outliner-node[data-id="pl"] .outliner-bullet' },
        setup: async (page) => {
            await showOutliner(page);
            await page.locator('.outliner-node[data-id="pl"] .outliner-text').click();
            await cmdClickAll(page, ['pl', 'pg2', 'fl2'].map((id) => `.outliner-node[data-id="${id}"] .outliner-text`));
        },
        profile: NODE_PROFILE('notesRegisterNodeAssets'),
    },
    {
        id: 'outliner multi (📄 page icon)', grab: { sel: '.outliner-node[data-id="pg2"] .outliner-page-icon' },
        setup: async (page) => {
            await showOutliner(page);
            await page.locator('.outliner-node[data-id="pg2"] .outliner-text').click();
            await cmdClickAll(page, ['pg2', 'fl2'].map((id) => `.outliner-node[data-id="${id}"] .outliner-text`));
        },
        profile: NODE_PROFILE('notesRegisterNodeAssets'),
    },
    { id: 'mindmap node box', setup: (p) => showOutliner(p, 'mindmap'), grab: { sel: '.mindmap-node[data-node-id="pg"] .mindmap-node-box' }, profile: NODE_PROFILE('notesRegisterNodeAssets') },
    {
        id: 'linkedfd view file', setup: showFolderView, grab: { sel: '.fv-row[data-rel="a.txt"]' },
        profile: {
            place: 'folderViewMoveToTree', pi: 2, ii: 3,
            out: { m: 'sendFolderViewToOutliner', at: 2, also: [[0, 'flx'], [1, ['a.txt']]] },
            md: { m: 'folderViewMoveIntoMdItem', at: 2, also: [[0, 'flx'], [1, ['a.txt']]] },
            lf: { m: 'folderViewCopyAcrossLinks', at: 2, also: [[0, 'flx'], [1, ['a.txt']], [3, '']] },
        },
    },
    {
        id: 'linkedfd view folder', setup: showFolderView, grab: { sel: '.fv-row[data-rel="dirA"]' },
        profile: {
            place: 'folderViewMoveToTree', pi: 2, ii: 3,
            out: { m: 'sendFolderViewToOutliner', at: 2, also: [[0, 'flx'], [1, ['dirA']]] },
            md: { m: 'notifyError', at: -1, notify: /Folders cannot be dropped here/ },   // フォルダは md へ置けない（今ある通知）
            lf: { m: 'folderViewCopyAcrossLinks', at: 2, also: [[0, 'flx'], [1, ['dirA']], [3, '']] },
        },
    },
    {
        id: 'Finder file', setup: async () => { fs.mkdirSync(path.dirname(DROP_FILE), { recursive: true }); fs.writeFileSync(DROP_FILE, '# dropped\n'); },
        cdp: { data: () => ({ items: [], files: [DROP_FILE], dragOperationsMask: 1 }) },
        profile: { place: 'notesRegisterExternalMd', pi: 1, ii: 2, out: 'sibling', md: 'sibling', lf: 'sibling' },
    },
    { id: 'VS Code Explorer', setup: async () => { /* uri だけ */ }, cdp: { data: EXPLORER_DATA }, profile: { place: 'notesRegisterExternalUris', pi: 1, ii: 2, out: 'sibling', md: 'sibling', lf: 'sibling' } },
    { id: 'VS Code Explorer (Shift, held still)', setup: async () => { /* uri だけ */ }, cdp: { data: EXPLORER_DATA, shiftStill: true }, profile: { place: 'notesRegisterExternalUris', pi: 1, ii: 2, out: 'sibling', md: 'sibling', lf: 'sibling' } },
];

// ───────────────────────── ページの用意 ─────────────────────────
const DROP_METHODS = [
    'moveItem', 'moveItems', 'notifyError', 'notesRegisterSubpageFromMd', 'notesRegisterFileFromOutNode', 'notesRegisterFileFromMdLink',
    'notesImportOutPageNodeAsMd', 'sendOutNodesToFolderLinkFromDrop', 'notesImportMdIntoOut', 'notesImportFileIntoOut', 'notesAttachFileIntoMd',
    'folderViewMoveInBatch', 'folderViewMoveBatch', 'folderViewCopyAcrossLinks', 'sendFolderViewToOutliner', 'notesRegisterNodeAssets',
    'notesRegisterFromMdLinksBatch', 'notesRegisterExternalUris', 'notesRegisterExternalMd', 'notesRegisterExternalFolder',
    'notesMoveOutNodeSubtreeIntoOut', 'notesLinkMdLinkIntoMdItem', 'notesLinkMdIntoMd', 'notesImportTreeItemsIntoOutItemBatch',
    'notesImportMdLinkIntoOutItem', 'notesAttachOutNodeAssetsToMdItem', 'linkMdLinksIntoMdItemBatch', 'importMdLinksIntoOutItemBatch',
    'folderViewMoveToTreeBatch', 'folderViewMoveToTree', 'folderViewMoveIntoMdItem', 'folderViewMoveIn', 'folderViewMoveFromMdBatch',
    'folderViewMoveFromMd', 'attachTreeItemsIntoMdItemBatch',
];
/** ツリーを初期化し、ツリーが頼む bridge を全部記録にする（本番 notes-host-bridge.js と同じ名前 — 引数をそのまま残す） */
async function bootTree(page: Page): Promise<void> {
    await page.goto('/standalone-notes.html');
    await page.waitForFunction(() => (window as any).__testApi?.ready, undefined, { timeout: 8000 });
    await page.evaluate(({ fx, methods }) => {
        const w = window as any;
        w.__testApi.initNotesPanel(fx.fileList, null, fx.structure, 380, 'MatrixNote');
        w.__calls = [];
        for (const m of methods) {
            w.notesHostBridge[m] = (...args: any[]) => { w.__calls.push({ m, a: JSON.parse(JSON.stringify(args)) }); };
        }
        // 実際に届いた drop の相手（window の capture）
        w.__drops = [];
        const where = (t: any): string => {
            if (!t || !t.closest) { return String(t && t.nodeName); }
            if (t.classList && t.classList.contains('file-panel-folder-children')) { const f = t.closest('.file-panel-folder'); return 'children:' + (f ? f.dataset.itemId : '?'); }
            const row = t.closest('#notesFileList [data-item-id]');
            if (row) { return 'row:' + row.dataset.itemId; }
            if (t.id === 'notesFileList') { return 'list'; }
            return t.nodeName.toLowerCase() + (t.id ? '#' + t.id : '');
        };
        window.addEventListener('drop', (e: any) => { w.__drops.push(where(e.target)); }, true);
    }, { fx: FX, methods: DROP_METHODS });
    await page.waitForSelector(treeRowSel('tail'), { timeout: 5000 });
}

// ───────────────────────── 1 セルの drag ─────────────────────────
interface Zone { lines: Array<[string | null, string | null]>; yellow: string[]; blue: string[] }
async function zoneState(page: Page): Promise<Zone> {
    return page.evaluate(() => {
        const rid = (el: Element | null): string | null => (el && (el as HTMLElement).dataset ? ((el as HTMLElement).dataset.itemId || null) : null);
        const lines = Array.from(document.querySelectorAll('#notesFileList .file-panel-drop-line')).map((l) => [rid(l.previousElementSibling), rid(l.nextElementSibling)] as [string | null, string | null]);
        const yellow = Array.from(document.querySelectorAll('#notesFileList .file-panel-drag-over-md-into-out')).map((e) => (e as HTMLElement).dataset.itemId || '?');
        const blue = Array.from(document.querySelectorAll('#notesFileList .file-panel-drag-over')).map((e) => {
            const el = e as HTMLElement;
            if (el.classList.contains('file-panel-folder-children')) { const f = el.closest('.file-panel-folder') as HTMLElement | null; return 'children:' + (f ? f.dataset.itemId : '?'); }
            return el.dataset.itemId || el.className;
        });
        return { lines, yellow, blue };
    });
}
type Box = { x: number; y: number; width: number; height: number; bottom: number };
/** 行の矩形（フォルダは見出しの行）。毎回測る — 線が出ると下の行が 2px 下がる */
async function rowRect(page: Page, id: string): Promise<Box> {
    const b = await page.evaluate((rid) => {
        const el = document.querySelector('#notesFileList [data-item-id="' + rid + '"]') as HTMLElement | null;
        if (!el) { return null; }
        const box = (el.classList.contains('file-panel-folder') ? (el.querySelector(':scope > .file-panel-folder-header') as HTMLElement) : el).getBoundingClientRect();
        return { x: box.left, y: box.top, width: box.width, height: box.height, bottom: box.bottom };
    }, id);
    if (!b) { throw new Error('no row ' + id); }
    return b;
}
async function spotPoint(page: Page, t: Target, spot: SpotName): Promise<{ x: number; y: number }> {
    const xOf = (r: Box): number => r.x + Math.min(40, r.width / 2);
    if (spot === 'list-top') {
        const r = await rowRect(page, t.lower!);
        const list = await page.locator('#notesFileList').boundingBox();
        return { x: xOf(r), y: Math.max(list!.y + 1, r.y - 3) };
    }
    if (spot === 'below-last') { const r = await rowRect(page, t.upper!); return { x: xOf(r), y: r.bottom + 14 }; }
    if (spot === 'center') { const r = await rowRect(page, t.row || t.upper || t.lower!); return { x: xOf(r), y: r.y + r.height / 2 }; }
    const u = t.upper ? await rowRect(page, t.upper) : null;
    const l = t.lower ? await rowRect(page, t.lower) : null;
    if (spot === 'upper-bottom') { return { x: xOf(u!), y: u!.bottom - 2 }; }
    if (spot === 'lower-top') { return { x: xOf(l!), y: l!.y + 2 }; }
    return { x: xOf(u!), y: (u!.bottom + l!.y) / 2 };   // 2 行の隙間（線が出ている間は線の上 = pointer-events: none）
}

interface CellResult { states: Record<string, Zone>; drops: string[]; calls: Array<{ m: string; a: any[] }> }
async function runCell(page: Page, cdp: CDPSession | null, src: Source, t: Target): Promise<CellResult> {
    await page.evaluate(() => { const w = window as any; w.__calls.length = 0; w.__drops.length = 0; });
    const states: Record<string, Zone> = {};
    if (src.cdp) {
        const data = src.cdp.data();
        if (src.cdp.shiftStill) {
            // VS Code の Explorer + Shift: マウスを止めて Shift → 離す = dragEnter → drop（間に dragOver が来ない）
            const p = await spotPoint(page, t, t.drop);
            await cdp!.send('Input.dispatchDragEvent', { type: 'dragEnter', x: p.x, y: p.y, data, modifiers: 8 });
            states['@drop'] = await zoneState(page);
            await cdp!.send('Input.dispatchDragEvent', { type: 'drop', x: p.x, y: p.y, data, modifiers: 8 });
        } else {
            let first = true;
            for (const spot of t.path) {
                const p = await spotPoint(page, t, spot);
                await cdp!.send('Input.dispatchDragEvent', { type: first ? 'dragEnter' : 'dragOver', x: p.x, y: p.y, data });
                await cdp!.send('Input.dispatchDragEvent', { type: 'dragOver', x: p.x, y: p.y, data });
                first = false;
                states[spot] = await zoneState(page);
            }
            const p = await spotPoint(page, t, t.drop);
            await cdp!.send('Input.dispatchDragEvent', { type: 'dragOver', x: p.x, y: p.y, data });
            states['@drop'] = await zoneState(page);
            await cdp!.send('Input.dispatchDragEvent', { type: 'drop', x: p.x, y: p.y, data });
        }
    } else {
        const box = await page.locator(src.grab!.sel).first().boundingBox();
        if (!box) { throw new Error('no source ' + src.grab!.sel); }
        const sx = src.grab!.at === 'left' ? box.x + 5 : box.x + box.width / 2;
        const sy = box.y + box.height / 2;
        await page.mouse.move(sx, sy);
        await page.mouse.down();
        await page.mouse.move(sx + 12, sy + 4, { steps: 3 });   // drag を始める
        let firstMove = true;
        for (const spot of t.path) {
            const p = await spotPoint(page, t, spot);
            await page.mouse.move(p.x, p.y, { steps: firstMove ? 8 : 2 });
            await page.mouse.move(p.x, p.y);   // 止まった所でもう 1 回（本物の drag は止まっていても dragover が続く）
            firstMove = false;
            states[spot] = await zoneState(page);
        }
        const p = await spotPoint(page, t, t.drop);
        await page.mouse.move(p.x, p.y, { steps: 2 });
        await page.mouse.move(p.x, p.y);
        states['@drop'] = await zoneState(page);
        await page.mouse.up();
    }
    await page.waitForTimeout(src.id === 'Finder file' ? 150 : 40);   // Finder: FileReader で読んでから頼む
    return page.evaluate(() => { const w = window as any; return { states: {}, calls: JSON.parse(JSON.stringify(w.__calls)), drops: w.__drops.slice() }; })
        .then((got) => ({ states, calls: got.calls, drops: got.drops }));
}

// ───────────────────────── 期待 ─────────────────────────
const PARENT: Record<string, string | null> = {};
ROOT_IDS.forEach((id) => { PARENT[id] = null; });
XF_KIDS.forEach((id) => { PARENT[id] = 'xf'; });
const siblingsOf = (p: string | null): string[] => (p === null ? ROOT_IDS : p === 'xf' ? XF_KIDS : []);
/** 線（前の行 / 後ろの行）が表す置く位置 */
function placeOfLine(line: [string | null, string | null]): [string | null, number] {
    if (line[0] && PARENT[line[0]] !== undefined) { const p = PARENT[line[0]]; return [p, siblingsOf(p).indexOf(line[0]) + 1]; }
    const p = PARENT[line[1]!];
    return [p, siblingsOf(p).indexOf(line[1]!)];
}
const short = (c: { m: string; a: any[] }): string => c.m + '(' + c.a.map((x) => (x && typeof x === 'object' ? '{…}' : JSON.stringify(x))).join(',') + ')';
const fmtZone = (z: Zone | undefined): string => (!z ? '?' : [z.lines.length ? 'line ' + z.lines.map((l) => l.join('/')).join(',') : '', z.yellow.length ? 'yellow ' + z.yellow.join(',') : '', z.blue.length ? 'blue ' + z.blue.join(',') : ''].filter(Boolean).join(' ') || 'none');

/** 置く頼み（parentId, index）が 1 回だけで、ほかの頼みが無い */
function expectPlace(r: CellResult, prof: Profile, parentId: string | null, index: number, label: string): void {
    const calls = r.calls.filter((c) => c.m !== 'notifyError');
    expect.soft(calls.map(short), `${label}: 置く頼みが 1 回（${prof.place}(…, ${parentId}, ${index})）`).toHaveLength(1);
    const c = calls[0];
    if (!c) { return; }
    expect.soft(c.m, `${label}: 置く頼み`).toBe(prof.place);
    expect.soft([c.a[prof.pi] ?? null, c.a[prof.ii]], `${label}: 置く位置 (parentId, index)`).toEqual([parentId, index]);
}
function expectInto(r: CellResult, into: Into, row: string, label: string): void {
    const calls = r.calls.filter((c) => c.m !== 'notifyError');
    const notes = r.calls.filter((c) => c.m === 'notifyError').map((c) => String(c.a[0] || ''));
    if (into.m === 'notifyError') {   // 受け付けない種類 = 今ある通知だけ
        expect.soft(calls.map(short), `${label}: 頼みは無い（通知だけ）`).toEqual([]);
        expect.soft(notes.some((s) => into.notify!.test(s)), `${label}: 通知 ${into.notify} — ${JSON.stringify(notes)}`).toBe(true);
        return;
    }
    expect.soft(calls.map(short), `${label}: 「行の中」の頼みが 1 回（${into.m}）`).toHaveLength(1);
    const c = calls[0];
    if (c) {
        expect.soft(c.m, `${label}: 「行の中」の頼み`).toBe(into.m);
        expect.soft(c.a[into.at], `${label}: ${into.m} の相手`).toEqual(into.val ? into.val(row) : row);
        for (const [i, v] of into.also || []) { expect.soft(c.a[i], `${label}: ${into.m} の引数 ${i}`).toEqual(v); }
    }
    if (into.notify) { expect.soft(notes.some((s) => into.notify!.test(s)), `${label}: 通知 ${into.notify} — ${JSON.stringify(notes)}`).toBe(true); }
    else { expect.soft(notes, `${label}: 通知は出ない`).toEqual([]); }
}
/** drop が 1 回届いた（Chromium が受け付けた）/ 届かなかった（受け付けない） */
function expectDropEvent(r: CellResult, accepted: boolean, label: string): void {
    if (accepted) {
        expect.soft(r.drops.length, `${label}: drop が 1 回届く（${r.drops.join(',')}）`).toBe(1);
        expect.soft(r.drops.every((d) => /^(row:|list$|children:)/.test(d)), `${label}: drop の相手がツリー（${r.drops.join(',')}）`).toBe(true);
    } else {
        expect.soft(r.drops, `${label}: 受け付けない所では drop が起きない`).toEqual([]);
    }
}
const NOT_SHOWN: Zone = { lines: [], yellow: [], blue: [] };

function checkCell(src: Source, t: Target, r: CellResult): void {
    const prof = src.profile;
    const atDrop = r.states['@drop'];
    const label = `${src.id} → ${t.id}`;
    if (t.kind === 'gap') {
        if (prof.plain) {
            // ツリーに置ける物が無い: 線は出ない。上の行 / 下の行が .out・linkedfd なら、その行の中（黄色）だけ
            for (const [spot, z] of Object.entries(r.states)) {
                if (spot === 'center') { continue; }
                const under = spot === 'upper-bottom' ? t.upper : spot === 'lower-top' ? t.lower : null;
                expect.soft(z.lines, `${label} / ${spot}: 線を出さない`).toEqual([]);
                expect.soft(z.blue, `${label} / ${spot}: 青を出さない`).toEqual([]);
                if (under && (KIND_OF[under] === 'out' || KIND_OF[under] === 'lf')) { expect.soft(z.yellow, `${label} / ${spot}: その行の中`).toEqual([under]); }
                else if (spot !== 'gap' && spot !== '@drop') { expect.soft(z.yellow, `${label} / ${spot}: 何も出さない`).toEqual([]); }
            }
            const y = atDrop.yellow[0];
            if (y) {
                expectInto(r, KIND_OF[y] === 'out' ? (prof.out as Into) : (prof.lf as Into), y, label);
                expectDropEvent(r, true, label);
            } else {
                expect.soft(fmtZone(atDrop), `${label}: 何も出さない`).toBe(fmtZone(NOT_SHOWN));
                expect.soft(r.calls.map(short), `${label}: 何も頼まない`).toEqual([]);
                expectDropEvent(r, false, label);
            }
            return;
        }
        // 境目の各所（真ん中から寄っていく所は除く）: その 2 行の間に線が 1 本、黄色・青なし
        for (const [spot, z] of Object.entries(r.states)) {
            if (spot === 'center') { continue; }
            expect.soft(fmtZone(z), `${label} / ${spot}: 線は ${t.line!.join('/')} の 1 本だけ`).toBe(fmtZone({ lines: [t.line!], yellow: [], blue: [] }));
        }
        expectPlace(r, prof, t.parentId!, t.index!, label);
        expectDropEvent(r, true, label);
        return;
    }
    // 行の真ん中
    const row = t.row!;
    const kind = KIND_OF[row];
    if (prof.plain && !(kind === 'out' || kind === 'lf')) {
        expect.soft(fmtZone(atDrop), `${label}: ツリーに置ける物が無いので受け付けない`).toBe(fmtZone(NOT_SHOWN));
        expect.soft(r.calls.map(short), `${label}: 何も頼まない`).toEqual([]);
        expectDropEvent(r, false, label);
        return;
    }
    if (kind === 'vf') {
        // フォルダの中（青）: ツリーの中の移動 = 先頭 / 外から来た物 = 末尾（W5）
        expect.soft(fmtZone(atDrop), `${label}: フォルダの中（青）`).toBe(fmtZone({ lines: [], yellow: [], blue: [row] }));
        expectPlace(r, prof, row, prof.internal ? 0 : CHILD_COUNT[row], label);
        expectDropEvent(r, true, label);
        return;
    }
    const rule: IntoRule = kind === 'out' ? prof.out : kind === 'md' ? prof.md : kind === 'lf' ? prof.lf : 'sibling';
    if (rule !== 'sibling' && rule !== 'reject') {
        expect.soft(fmtZone(atDrop), `${label}: 行の中（黄色）`).toBe(fmtZone({ lines: [], yellow: [row], blue: [] }));
        expectInto(r, rule, row, label);
        expectDropEvent(r, true, label);
        return;
    }
    // 「中」の意味が無い組 = その行の前後の線（真ん中は前 / 後ろの境 — 線が出るとその分ずれるのでどちらでもよい）+ 見えていた線の位置に置く
    expect.soft(atDrop.yellow.concat(atDrop.blue), `${label}: 「中」の表示は出さない`).toEqual([]);
    expect.soft(atDrop.lines.length, `${label}: 線が 1 本（${fmtZone(atDrop)}）`).toBe(1);
    const line = atDrop.lines[0];
    if (!line) { return; }
    expect.soft(line[0] === row || line[1] === row, `${label}: 線は ${row} の前か後ろ（${line.join('/')}）`).toBe(true);
    const [p, i] = placeOfLine(line);
    expectPlace(r, prof, p, i, label);
    expectDropEvent(r, true, label);
}

// ───────────────────────── テスト（出所ごとに 1 ページを使い回す — 頼みは記録だけなのでツリーは変わらない） ─────────────────────────
async function newMatrixPage(browser: Browser): Promise<Page> {
    const ctx = await browser.newContext({ baseURL: 'http://localhost:3000', viewport: VIEWPORT });
    return ctx.newPage();
}

for (const src of SOURCES) {
    test.describe(`TREE-DND-MATRIX: ${src.id}`, () => {
        test.describe.configure({ mode: 'default' });   // 出所ごとに 1 つの worker で順に（1 セル落ちても残りは回る）
        let page: Page;
        let cdp: CDPSession | null = null;
        const recorded: Array<{ target: string } & CellResult> = [];
        test.beforeAll(async ({ browser }) => {
            page = await newMatrixPage(browser);
            await bootTree(page);
            await src.setup(page);
            if (src.cdp) { cdp = await page.context().newCDPSession(page); }
        });
        test.afterAll(async () => {
            if (RECORD) {
                fs.mkdirSync(RESULTS_DIR, { recursive: true });
                fs.writeFileSync(path.join(RESULTS_DIR, src.id.replace(/[^a-z0-9]+/gi, '_') + '.json'), JSON.stringify(recorded, null, 1));
            }
            if (cdp) { await cdp.detach().catch(() => undefined); }
            await page.context().close();
        });
        for (const t of TARGETS) {
            test(`TREE-DND-MATRIX: ${src.id} → ${t.id}`, async () => {
                const r = await runCell(page, cdp, src, t);
                if (RECORD) { recorded.push({ target: t.id, ...r }); }
                checkCell(src, t, r);
            });
        }
    });
}
