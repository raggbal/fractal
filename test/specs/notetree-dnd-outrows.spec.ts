/**
 * notetree-dnd-outrows.spec.ts — outliner のノードのファイルをツリーの「隣り合う 2 つの .out 行の間」へ運ぶ（2026-12-13 ユーザー報告）
 *
 * 症状: outliner のノードのファイル（ページの md・📎・キャンバス）をツリーへ D&D すると、隣り合う 2 つの .out 行の間では青い線が出ず、
 *   そこへ落とせなかった（md から運ぶと出る。.out 行とほかの行の間なら outliner からでも出る）。
 * 原因: ツリーの受け手（notes-file-panel.js）が outliner 発の payload には .out 行の**全域**を「その outliner へ移す」帯にしていた
 *   （dragover の黄色と drop の notesMoveOutNodeSubtreeIntoOut の両方 — FR-TGT-01 / 裁定 R20）。隣り合う .out 行の境目は必ずどちらかの
 *   行の全域の中なので、前後の線の帯が無かった。md のリンクは .out 行の中央帯（0.25–0.75）だけなので境目に線が出る。
 *   もう 1 つ: 📄 アイコンの drag（x-fractal-out-node-page）だけ、2 行の隙間（listEl / フォルダの children）で線を描き直さず、フォルダの中では
 *   フォルダ全体を青くしていた（`!fromOutliner` — page の隙間 drop が末尾だった頃の名残。drop は FR-TF-21 から線の位置）。
 * 直し: isRowIntoZone — ツリーに置ける物を運ぶ drag（添付 payload / 📄・📎 アイコン）は中央帯だけ、上下帯は前後の線 → 兄弟として登録
 *   （添付の道 notesRegisterNodeAssets / Feature B notesImportOutPageNodeAsMd / file アイコンの道 notesRegisterFileFromOutNode）。
 *   置ける物が無い drag（添付の無い node の subtree だけ）は行の全域のまま。隙間の `!fromOutliner` を外す（md のリンクと同じ表示）。
 *
 * ハーネス: test/utils/caa-harness.ts（本物の Notes の webview ⇄ 本物の NotesEditorProvider。mock は vscode だけ）。
 * D&D は本物のマウス（page.mouse の down → move → up）: 送り手の本物の dragstart が積んだ中身のまま、Chromium の drag の判定
 * （dragover で受け付けていなければ drop を dragleave に変える）を通る。合成のイベントを足したり省いたりしない
 * （L-20261124-dragenter-only-drop）。window の capture で実際に届いた drag のイベントの並びを記録して確かめ、線・黄色・青は drag の途中で見る。
 * 落とした後は pump で webview の message を本物の host へ渡し、台帳（outline.note）の並び = 置かれた位置を見る。
 *
 * 直す前に落ちることの確かめ（2026-12-13 に実施）: notes-file-panel.js の直しを外して（git diff の逆適用 → test/build-standalone-notes.js）回すと、
 * 置ける物を運ぶ 9 本（📄・📎・キャンバス・バレット・複数選択 2 本・mindmap・フォルダの中 2 本）が落ちる（境目で線が出ず、上か下の行が黄色になり、
 * drop が notesMoveOutNodeSubtreeIntoOut = その .out へ移す になって台帳が変わらない）。md のリンク・中央帯・文字だけのノードの 3 本は直す前も
 * 通る（番人）。隙間の `!fromOutliner` だけを戻すと、フォルダの中・📄 の 1 本だけが落ちる（隙間でフォルダ全体が青くなる）
 */
import { test, expect, Page } from '@playwright/test';
import * as fs from 'fs';
import * as path from 'path';
import { bootNotes, cleanupTmp, ledger, outData, stickyCanvasText, NotesEnv, MOD } from '../utils/caa-harness';

test.afterAll(() => { cleanupTmp(); });
test.use({ viewport: { width: 1400, height: 900 } });

function n(id: string, text: string, extra: any = {}) {
    return Object.assign({ id, parentId: null, children: [], text, tags: [], isPage: false, pageId: null, collapsed: false, checked: null, subtext: '', images: [], filePath: null }, extra);
}

interface Fx {
    srcPath: string; alphaPath: string; betaPath: string; memoPath: string;
    srcId: string; alphaId: string; betaId: string; memoId: string;
    /** inFolder のとき Alpha・Beta を入れた仮想フォルダ（開いている） */
    foldId: string | null;
}
interface FixtureOpts { viewMode?: string; inFolder?: boolean }

/**
 * note: ツリー = [Src（開いている .out）, Alpha（.out）, Beta（.out）, Memo（md）] — Alpha と Beta が隣り合う 2 つの .out 行
 * （inFolder: [Src, Fold（開いた仮想フォルダ）= [Alpha, Beta], Memo]）。
 * Src のノード: pg = ページ（page-1.md）/ fl = 📎（files/doc.pdf）/ cv = キャンバス（nodecv.canvas）/ pl = 文字だけ /
 *   pg2 = ページ（page-2.md）/ fl2 = 📎（files/doc2.pdf）。Memo = サブページのリンク [[Sub]](sub.md)
 */
function setupFixture(note: string, NFM: any, opts: FixtureOpts = {}): Fx {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const CM = require('../../src/shared/canvas-model.js');
    const fm = new NFM(note);
    fm.loadStructure();
    // createFile / createMarkdownFile は root の先頭に足す → 逆の順に作る
    const memoPath: string = fm.createMarkdownFile('Memo', null, null);
    const betaPath: string = fm.createFile('Beta', null, null);
    const alphaPath: string = fm.createFile('Alpha', null, null);
    const srcPath: string = fm.createFile('Src', null, null);
    const od = JSON.parse(fs.readFileSync(srcPath, 'utf8'));
    od.nodes = {
        pg: n('pg', 'Page one', { isPage: true, pageId: 'page-1' }),
        fl: n('fl', 'doc.pdf', { filePath: 'files/doc.pdf' }),
        cv: n('cv', 'Board', { canvasId: 'nodecv' }),
        pl: n('pl', 'plain'),
        pg2: n('pg2', 'Page two', { isPage: true, pageId: 'page-2' }),
        fl2: n('fl2', 'doc2.pdf', { filePath: 'files/doc2.pdf' }),
    };
    od.rootIds = ['pg', 'fl', 'cv', 'pl', 'pg2', 'fl2'];
    if (opts.viewMode) { od.viewMode = opts.viewMode; }
    fs.writeFileSync(srcPath, JSON.stringify(od, null, 2));
    fm.openFile(srcPath);
    fs.writeFileSync(fm.getPageFilePath('page-1'), '# Page one\n\nbody 1\n');
    fs.writeFileSync(fm.getPageFilePath('page-2'), '# Page two\n\nbody 2\n');
    fs.mkdirSync(path.join(note, 'files'), { recursive: true });
    fs.writeFileSync(path.join(note, 'files', 'doc.pdf'), 'PDF-1');
    fs.writeFileSync(path.join(note, 'files', 'doc2.pdf'), 'PDF-2');
    fs.writeFileSync(path.join(note, 'nodecv.canvas'), stickyCanvasText(CM, 'nodecv', 'Board', 'sticky'));
    fs.writeFileSync(path.join(note, 'sub.md'), '# Sub\n\nsub body\n');
    fs.writeFileSync(memoPath, '# Memo\n\n[[Sub]](sub.md)\n\nend\n');
    const id = (p: string) => path.basename(p).replace(/\.(out|md)$/, '');
    const fx: Fx = {
        srcPath, alphaPath, betaPath, memoPath,
        srcId: id(srcPath), alphaId: id(alphaPath), betaId: id(betaPath), memoId: id(memoPath), foldId: null,
    };
    if (opts.inFolder) {
        const before: string[] = fm.getStructure().rootIds.slice();
        const st = fm.createFolder('Fold', null, fx.srcId);
        fx.foldId = st.rootIds.find((k: string) => before.indexOf(k) < 0) || null;
        const s2 = fm.getStructure();
        s2.rootIds = s2.rootIds.filter((k: string) => k !== fx.alphaId && k !== fx.betaId);
        s2.items[fx.foldId as string].childIds = [fx.alphaId, fx.betaId];
        s2.items[fx.foldId as string].collapsed = false;
        fm.saveStructure();
        expect(fm.getStructure().rootIds, 'ツリーの並び（開いたフォルダの中で Alpha と Beta が隣り合う）').toEqual([fx.srcId, fx.foldId, fx.memoId]);
    } else {
        expect(fm.getStructure().rootIds, 'ツリーの並び（Alpha と Beta が隣り合う .out 行）').toEqual([fx.srcId, fx.alphaId, fx.betaId, fx.memoId]);
    }
    return fx;
}

const treeRow = (id: string) => '#notesFileList .file-panel-item[data-item-id="' + id + '"]';
const nodeSel = (id: string) => '.outliner-node[data-id="' + id + '"]';

/** 実際に届いた drag のイベントを window の capture で記録する（並びを見るため。同じ相手への dragover の続きは 1 つにまとめる） */
async function recordDragEvents(page: Page): Promise<void> {
    await page.evaluate(() => {
        const w = window as any;
        w.__dndLog = [];
        if (w.__dndLogWired) { return; }
        w.__dndLogWired = true;
        const where = (t: any): string => {
            if (!t || !t.closest) { return String(t && t.nodeName); }
            if (t.classList && t.classList.contains('file-panel-folder-children')) {
                const f = t.closest('.file-panel-folder');
                return 'children:' + (f ? f.dataset.itemId : '?');
            }
            const row = t.closest('[data-item-id]');
            if (row && row.closest('#notesFileList')) { return 'row:' + row.dataset.itemId; }
            if (t.id === 'notesFileList') { return 'list'; }
            const on = t.closest('.outliner-node, .mindmap-node');
            if (on) { return 'node:' + (on.dataset.id || on.dataset.nodeId); }
            return t.nodeName.toLowerCase() + (t.id ? '#' + t.id : '');
        };
        for (const type of ['dragstart', 'dragenter', 'dragover', 'dragleave', 'drop', 'dragend']) {
            window.addEventListener(type, (e: any) => {
                const at = where(e.target);
                const last = w.__dndLog[w.__dndLog.length - 1];
                if (type === 'dragover' && last && last.type === 'dragover' && last.at === at) { last.n += 1; return; }
                w.__dndLog.push({ type, at, n: 1, types: e.dataTransfer ? Array.from(e.dataTransfer.types || []) : [] });
            }, true);
        }
    });
}
function dragLog(page: Page): Promise<Array<{ type: string; at: string; n: number; types: string[] }>> {
    return page.evaluate(() => JSON.parse(JSON.stringify((window as any).__dndLog || [])));
}

/** drag の途中のツリーの表示: 線（.file-panel-drop-line）の前後の行・黄色（その .out へ移す帯）の行・青（フォルダの中へ）の所 */
interface Zone { lines: Array<{ prev: string | null; next: string | null }>; yellow: string[]; blue: string[] }
async function zoneState(page: Page): Promise<Zone> {
    return page.evaluate(() => {
        // 線はツリーの行の兄弟として入る（行の前 / 後ろ）
        const rowId = (el: Element | null): string | null => (el && (el as HTMLElement).dataset ? ((el as HTMLElement).dataset.itemId || null) : null);
        const lines = Array.from(document.querySelectorAll('#notesFileList .file-panel-drop-line')).map((l) => ({
            prev: rowId(l.previousElementSibling), next: rowId(l.nextElementSibling),
        }));
        const yellow = Array.from(document.querySelectorAll('#notesFileList .file-panel-drag-over-md-into-out')).map((e) => (e as HTMLElement).dataset.itemId || '?');
        const blue = Array.from(document.querySelectorAll('#notesFileList .file-panel-drag-over')).map((e) => {
            const el = e as HTMLElement;
            if (el.classList.contains('file-panel-folder-children')) { const f = el.closest('.file-panel-folder') as HTMLElement | null; return 'children:' + (f ? f.dataset.itemId : '?'); }
            return el.dataset.itemId || el.className;
        });
        return { lines, yellow, blue };
    });
}

/** 行の矩形（毎回測る — 線が出ると下の行が 2px 下がる） */
async function rowBox(page: Page, id: string): Promise<{ x: number; y: number; width: number; height: number }> {
    const b = await page.locator(treeRow(id)).boundingBox();
    if (!b) { throw new Error('no row ' + id); }
    return b;
}

type Spot = 'upper-bottom' | 'lower-top' | 'gap';
/**
 * 本物のマウスで src を掴み、ツリーの upper 行と lower 行の境目へ運ぶ。境目の 3 か所（上の行の下の帯・下の行の上の帯・2 行の隙間）で
 * 止まるたびにツリーの表示を記録し、dropAt で離す。戻り値 = 各所の表示
 */
async function dragToBoundary(page: Page, srcSel: string, upper: string, lower: string, dropAt: Spot, grab: 'center' | 'left' = 'center'): Promise<Record<Spot, Zone>> {
    const src = await page.locator(srcSel).boundingBox();
    if (!src) { throw new Error('no source ' + srcSel); }
    const sx = grab === 'left' ? src.x + 5 : src.x + src.width / 2, sy = src.y + src.height / 2;
    await page.mouse.move(sx, sy);
    await page.mouse.down();
    await page.mouse.move(sx + 12, sy + 4, { steps: 4 });   // drag を始める
    // まず上の行の真ん中へ（本物の動きと同じく行の上を通って境目へ近づく）
    const u0 = await rowBox(page, upper);
    const x = u0.x + Math.min(40, u0.width / 2);
    await page.mouse.move(x, u0.y + u0.height / 2, { steps: 12 });
    const at = async (spot: Spot): Promise<number> => {
        const u = await rowBox(page, upper);
        const l = await rowBox(page, lower);
        if (spot === 'upper-bottom') { return u.y + u.height - 2; }
        if (spot === 'lower-top') { return l.y + 2; }
        return (u.y + u.height + l.y) / 2;   // 2 行の隙間（線が出ている間は線の上 = pointer-events: none → list / フォルダの children）
    };
    const states = {} as Record<Spot, Zone>;
    const order: Spot[] = ['upper-bottom', 'gap', 'lower-top'];
    for (const spot of order) {
        const y = await at(spot);
        await page.mouse.move(x, y, { steps: 3 });
        await page.mouse.move(x, y);   // 止まった所でもう 1 回（本物の drag は止まっていても dragover が続く）
        await page.waitForTimeout(30);
        states[spot] = await zoneState(page);
    }
    // 離す所へ戻る（lower-top が最後に見た所。ほかは測り直してそこへ）
    if (dropAt !== 'lower-top') {
        const y = await at(dropAt);
        await page.mouse.move(x, y, { steps: 3 });
        await page.mouse.move(x, y);
        await page.waitForTimeout(30);
        states[dropAt] = await zoneState(page);
    }
    await page.mouse.up();
    await page.waitForTimeout(80);
    return states;
}

/** 行の真ん中へ本物のマウスで運んで離す（途中の表示を返す） */
async function dragToRowCenter(page: Page, srcSel: string, row: string): Promise<Zone> {
    const src = await page.locator(srcSel).boundingBox();
    if (!src) { throw new Error('no source ' + srcSel); }
    const sx = src.x + src.width / 2, sy = src.y + src.height / 2;
    await page.mouse.move(sx, sy);
    await page.mouse.down();
    await page.mouse.move(sx + 12, sy + 4, { steps: 4 });
    const r = await rowBox(page, row);
    const x = r.x + Math.min(40, r.width / 2), y = r.y + r.height / 2;
    await page.mouse.move(x, y, { steps: 12 });
    await page.mouse.move(x, y);
    await page.waitForTimeout(30);
    const st = await zoneState(page);
    await page.mouse.up();
    await page.waitForTimeout(80);
    return st;
}

const ofType = (env: NotesEnv, type: string) => env.sent.filter((m) => m.type === type);

async function boot(page: Page, opts: FixtureOpts = {}): Promise<{ env: NotesEnv; fx: Fx }> {
    let fx = {} as Fx;
    const env = await bootNotes(page, { setup: (note, NFM) => { fx = setupFixture(note, NFM, opts); }, open: () => fx.srcPath });
    await expect(page.locator(treeRow(fx.alphaId))).toBeVisible();
    await expect(page.locator(treeRow(fx.betaId))).toBeVisible();
    await recordDragEvents(page);
    return { env, fx };
}

/**
 * 境目の 3 か所とも: 黄色も青も無く、Alpha と Beta の間に線が 1 本（md のリンクを運んだときと同じ表示）。
 * soft = 外れても落とした後（host・台帳）まで見て、全部の食い違いを出す
 */
function expectLineBetween(states: Record<string, Zone>, fx: Fx, what: string): void {
    for (const spot of Object.keys(states)) {
        const s = states[spot];
        expect.soft(s.yellow, `${what} / ${spot}: .out 行が黄色（その outliner へ移す帯）になった`).toEqual([]);
        expect.soft(s.blue, `${what} / ${spot}: フォルダの中へ（青）の表示が出た`).toEqual([]);
        expect.soft(s.lines, `${what} / ${spot}: Alpha と Beta の間に線が 1 本出ていない`).toEqual([{ prev: fx.alphaId, next: fx.betaId }]);
    }
}

/** 実際の並び: 送り手の dragstart → … → ツリーで drop → dragend（drop が dragleave に変わっていない = Chromium が受け付けた） */
async function expectRealSequence(page: Page, srcNode: string, dropAtRows: string[]): Promise<void> {
    const log = await dragLog(page);
    const kinds = log.map((e) => e.type);
    expect(log[0] && log[0].type, 'drag は送り手の dragstart から始まる: ' + JSON.stringify(log.slice(0, 3))).toBe('dragstart');
    expect(log[0].at, '掴んだのは outliner のノード').toBe('node:' + srcNode);
    const drops = log.filter((e) => e.type === 'drop');
    expect(drops.length, 'drop がちょうど 1 回届く（受け付けていなければ Chromium は drop を送らない）: ' + kinds.join(',')).toBe(1);
    expect(dropAtRows, 'drop はツリーの境目（行か 2 行の隙間）に届く').toContain(drops[0].at);
    const iDrop = kinds.indexOf('drop');
    const before = log[iDrop - 1];
    expect(before && before.type, 'drop の直前は dragover（足していない本物の並び）').toBe('dragover');
    expect(kinds.slice(iDrop + 1), 'drop の後は dragend だけ').toEqual(['dragend']);
    expect(log.some((e) => e.type === 'dragenter' && e.at.startsWith('row:')), 'ツリーの行に dragenter が届いている').toBe(true);
}

/** 台帳の項目の読める名前（既知の .out / md = 題、増えた項目 = 種類:名前） */
function labelOf(fx: Fx, items: any, id: string): string {
    const known: Record<string, string> = { [fx.srcId]: 'Src', [fx.alphaId]: 'Alpha', [fx.betaId]: 'Beta', [fx.memoId]: 'Memo' };
    if (fx.foldId) { known[fx.foldId] = 'Fold'; }
    if (known[id]) { return known[id]; }
    const it = items[id];
    if (!it) { return '?:' + id; }
    return it.ext === 'file' ? 'file:' + it.filename : (it.ext || 'out') + ':' + id;
}
/** 台帳（disk）の root の並び */
function rootLabels(env: NotesEnv, fx: Fx): string[] {
    const led = ledger(env.note);
    return (led.rootIds as string[]).map((id) => labelOf(fx, led.items, id));
}
/** ツリーの表示（host の notesFileListChanged で描き直した後）の root の並び */
async function shownLabels(page: Page, env: NotesEnv, fx: Fx): Promise<string[]> {
    const ids: string[] = await page.locator('#notesFileList > .file-panel-item[data-item-id]').evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.itemId || ''));
    const items = ledger(env.note).items;
    return ids.map((id) => labelOf(fx, items, id));
}
/** 仮想フォルダ Fold の中の並び（台帳 / ツリーの表示） */
function foldLabels(env: NotesEnv, fx: Fx): string[] {
    const led = ledger(env.note);
    return ((led.items[fx.foldId as string] || {}).childIds || []).map((id: string) => labelOf(fx, led.items, id));
}
async function shownFoldLabels(page: Page, env: NotesEnv, fx: Fx): Promise<string[]> {
    const ids: string[] = await page.locator('#notesFileList .file-panel-folder[data-item-id="' + fx.foldId + '"] > .file-panel-folder-children > .file-panel-item[data-item-id]')
        .evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.itemId || ''));
    const items = ledger(env.note).items;
    return ids.map((id) => labelOf(fx, items, id));
}
/** host に渡った頼みの (parentId, index) */
function calls(env: NotesEnv, type: string): Array<[string | null, number]> {
    return ofType(env, type).map((m) => [m.parentId ?? null, m.index]);
}
/** 「その outliner へ移す」頼みの宛先（.out のファイル名） */
function moves(env: NotesEnv): string[] {
    return ofType(env, 'notesMoveOutNodeSubtreeIntoOut').map((m) => path.basename(String(m.targetOutFilePath)));
}

const BETWEEN = (label: string) => ['Src', 'Alpha', label, 'Beta', 'Memo'];

test.describe('TREE-DND-OUTROWS: outliner のノード → ツリーの隣り合う 2 つの .out 行の間', () => {
    test('TREE-DND-OUTROWS: 📄 ページのアイコン → Alpha と Beta の間に線が出て、ページの md がその間に入る', async ({ page }) => {
        const { env, fx } = await boot(page);
        try {
            const states = await dragToBoundary(page, nodeSel('pg') + ' .outliner-page-icon', fx.alphaId, fx.betaId, 'upper-bottom');
            expectLineBetween(states, fx, '📄');
            await expectRealSequence(page, 'pg', ['row:' + fx.alphaId]);
            await env.pump();
            expect.soft(moves(env), 'Alpha の .out へ移した（境目が Alpha の全域の中だった）').toEqual([]);
            expect.soft(calls(env, 'notesImportOutPageNodeAsMd'), 'Feature B（ページ → md の項目）が 1 回・Alpha の後ろ').toEqual([[null, 2]]);
            expect.soft(rootLabels(env, fx), 'ページの md が Alpha と Beta の間に入る（台帳）').toEqual(BETWEEN('md:page-1'));
            await expect.poll(() => shownLabels(page, env, fx), 'ツリーの表示も同じ並び').toEqual(BETWEEN('md:page-1'));
            expect(outData(fx.alphaPath).nodes.pg, 'Alpha の .out にノードは入らない').toBeUndefined();
        } finally { env.dispose(); }
    });

    test('TREE-DND-OUTROWS: 📎 ファイルのアイコン → 線が出て、添付ファイルの項目が Alpha と Beta の間に入る', async ({ page }) => {
        const { env, fx } = await boot(page);
        try {
            const states = await dragToBoundary(page, nodeSel('fl') + ' .outliner-file-icon', fx.alphaId, fx.betaId, 'lower-top');
            expectLineBetween(states, fx, '📎');
            await expectRealSequence(page, 'fl', ['row:' + fx.betaId]);
            await env.pump();
            expect.soft(moves(env), 'Beta の .out へ移した（境目が Beta の全域の中だった）').toEqual([]);
            expect.soft(calls(env, 'notesRegisterFileFromOutNode'), 'file アイコンの道が 1 回・Beta の前').toEqual([[null, 2]]);
            expect.soft(rootLabels(env, fx), '添付ファイルの項目が Alpha と Beta の間に入る').toEqual(BETWEEN('file:doc.pdf'));
            await expect.poll(() => shownLabels(page, env, fx)).toEqual(BETWEEN('file:doc.pdf'));
            expect(outData(fx.srcPath).nodes.fl, '添付を移したノードは消える（子が無い）').toBeUndefined();
        } finally { env.dispose(); }
    });

    test('TREE-DND-OUTROWS: キャンバスのアイコン → 線が出て、2 行の隙間で離してもキャンバスが Alpha と Beta の間に入る', async ({ page }) => {
        const { env, fx } = await boot(page);
        try {
            const states = await dragToBoundary(page, nodeSel('cv') + ' .outliner-canvas-icon', fx.alphaId, fx.betaId, 'gap');
            expectLineBetween(states, fx, 'キャンバス');
            await expectRealSequence(page, 'cv', ['list', 'row:' + fx.alphaId, 'row:' + fx.betaId]);
            await env.pump();
            expect.soft(moves(env)).toEqual([]);
            expect.soft(calls(env, 'notesRegisterNodeAssets'), '添付の道（キャンバス）が 1 回・線の位置').toEqual([[null, 2]]);
            expect.soft(rootLabels(env, fx), 'キャンバスが Alpha と Beta の間に入る').toEqual(BETWEEN('canvas:nodecv'));
            await expect.poll(() => shownLabels(page, env, fx)).toEqual(BETWEEN('canvas:nodecv'));
        } finally { env.dispose(); }
    });

    test('TREE-DND-OUTROWS: バレット（ページのノード 1 つ — subtree + 添付）→ 線が出て、ページの md が Alpha と Beta の間に入る', async ({ page }) => {
        const { env, fx } = await boot(page);
        try {
            const states = await dragToBoundary(page, nodeSel('pg') + ' .outliner-bullet', fx.alphaId, fx.betaId, 'lower-top');
            expectLineBetween(states, fx, 'バレット');
            await expectRealSequence(page, 'pg', ['row:' + fx.betaId]);
            await env.pump();
            expect.soft(moves(env)).toEqual([]);
            expect.soft(calls(env, 'notesRegisterNodeAssets'), '添付の道が 1 回・Beta の前').toEqual([[null, 2]]);
            expect.soft(rootLabels(env, fx)).toEqual(BETWEEN('md:page-1'));
            await expect.poll(() => shownLabels(page, env, fx)).toEqual(BETWEEN('md:page-1'));
        } finally { env.dispose(); }
    });

    test('TREE-DND-OUTROWS: 複数選択（文字だけのノードのバレットを掴む）→ 線が出て、選んだノードの添付が表示順に Alpha と Beta の間に入る', async ({ page }) => {
        const { env, fx } = await boot(page);
        try {
            await page.locator(nodeSel('pl') + ' .outliner-text').click();
            for (const id of ['pl', 'pg2', 'fl2']) {
                await page.locator(nodeSel(id) + ' .outliner-text').click({ modifiers: [MOD] });
            }
            await expect(page.locator('.outliner-node.is-selected')).toHaveCount(3);
            const states = await dragToBoundary(page, nodeSel('pl') + ' .outliner-bullet', fx.alphaId, fx.betaId, 'upper-bottom');
            expectLineBetween(states, fx, '複数選択のバレット');
            await expectRealSequence(page, 'pl', ['row:' + fx.alphaId]);
            await env.pump();
            expect.soft(moves(env)).toEqual([]);
            expect.soft(calls(env, 'notesRegisterNodeAssets'), '添付の道が 1 回（選択集合ぶん）・Alpha の後ろ').toEqual([[null, 2]]);
            expect.soft(ofType(env, 'notesRegisterNodeAssets').map((m) => (m.payload.items || []).map((it: any) => it.nodeId)), '選択集合の添付（表示順）').toEqual([['pg2', 'fl2']]);
            const expected = ['Src', 'Alpha', 'md:page-2', 'file:doc2.pdf', 'Beta', 'Memo'];
            expect.soft(rootLabels(env, fx), '選んだノードの添付が表示順に Alpha と Beta の間に入る').toEqual(expected);
            await expect.poll(() => shownLabels(page, env, fx)).toEqual(expected);
            expect(outData(fx.srcPath).nodes.pl, '文字だけのノードは残る').toBeTruthy();
        } finally { env.dispose(); }
    });

    test('TREE-DND-OUTROWS: 複数選択（📄 アイコンを掴む）→ 線が出て、選んだノードの添付が Alpha と Beta の間に入る', async ({ page }) => {
        const { env, fx } = await boot(page);
        try {
            await page.locator(nodeSel('pg2') + ' .outliner-text').click();
            for (const id of ['pg2', 'fl2']) {
                await page.locator(nodeSel(id) + ' .outliner-text').click({ modifiers: [MOD] });
            }
            await expect(page.locator('.outliner-node.is-selected')).toHaveCount(2);
            const states = await dragToBoundary(page, nodeSel('pg2') + ' .outliner-page-icon', fx.alphaId, fx.betaId, 'gap');
            expectLineBetween(states, fx, '複数選択の 📄');
            await expectRealSequence(page, 'pg2', ['list', 'row:' + fx.alphaId, 'row:' + fx.betaId]);
            await env.pump();
            expect.soft(moves(env)).toEqual([]);
            expect.soft(calls(env, 'notesRegisterNodeAssets'), '複数選択は添付の道（📄 の Feature B より先）が 1 回・線の位置').toEqual([[null, 2]]);
            const expected = ['Src', 'Alpha', 'md:page-2', 'file:doc2.pdf', 'Beta', 'Memo'];
            expect.soft(rootLabels(env, fx)).toEqual(expected);
            await expect.poll(() => shownLabels(page, env, fx)).toEqual(expected);
        } finally { env.dispose(); }
    });

    test('TREE-DND-OUTROWS: mindmap のノード（添付のあるノードの箱）→ 線が出て、ページの md が Alpha と Beta の間に入る', async ({ page }) => {
        const { env, fx } = await boot(page, { viewMode: 'mindmap' });
        try {
            const box = '.mindmap-node[data-node-id="pg"] .mindmap-node-box';
            await expect(page.locator(box)).toBeVisible();
            expect(await page.locator(box).getAttribute('draggable'), '添付のあるノードの箱は外へ運べる').toBe('true');
            const states = await dragToBoundary(page, box, fx.alphaId, fx.betaId, 'upper-bottom');
            expectLineBetween(states, fx, 'mindmap');
            await expectRealSequence(page, 'pg', ['row:' + fx.alphaId]);
            await env.pump();
            expect.soft(moves(env)).toEqual([]);
            expect.soft(calls(env, 'notesRegisterNodeAssets'), '添付の道が 1 回・Alpha の後ろ').toEqual([[null, 2]]);
            expect.soft(rootLabels(env, fx)).toEqual(BETWEEN('md:page-1'));
            await expect.poll(() => shownLabels(page, env, fx)).toEqual(BETWEEN('md:page-1'));
        } finally { env.dispose(); }
    });

    test('TREE-DND-OUTROWS: フォルダの中で隣り合う 2 つの .out 行の間（📄 ページのアイコン）→ 2 行の隙間でもフォルダ全体が青くならず線だけ、離すとその間に入る', async ({ page }) => {
        const { env, fx } = await boot(page, { inFolder: true });
        try {
            const states = await dragToBoundary(page, nodeSel('pg') + ' .outliner-page-icon', fx.alphaId, fx.betaId, 'gap');
            expectLineBetween(states, fx, 'フォルダの中・📄');
            await expectRealSequence(page, 'pg', ['children:' + fx.foldId, 'row:' + fx.alphaId, 'row:' + fx.betaId]);
            await env.pump();
            expect.soft(moves(env)).toEqual([]);
            expect.soft(calls(env, 'notesImportOutPageNodeAsMd'), 'Feature B が 1 回・フォルダの中の Alpha の後ろ').toEqual([[fx.foldId, 1]]);
            expect.soft(foldLabels(env, fx), 'ページの md がフォルダの中の Alpha と Beta の間に入る').toEqual(['Alpha', 'md:page-1', 'Beta']);
            expect.soft(rootLabels(env, fx), 'root は変わらない').toEqual(['Src', 'Fold', 'Memo']);
            await expect.poll(() => shownFoldLabels(page, env, fx)).toEqual(['Alpha', 'md:page-1', 'Beta']);
        } finally { env.dispose(); }
    });

    test('TREE-DND-OUTROWS: フォルダの中で隣り合う 2 つの .out 行の間（📎 ファイルのアイコン）→ 線が出て、添付ファイルの項目がその間に入る', async ({ page }) => {
        const { env, fx } = await boot(page, { inFolder: true });
        try {
            const states = await dragToBoundary(page, nodeSel('fl') + ' .outliner-file-icon', fx.alphaId, fx.betaId, 'upper-bottom');
            expectLineBetween(states, fx, 'フォルダの中・📎');
            await expectRealSequence(page, 'fl', ['row:' + fx.alphaId]);
            await env.pump();
            expect.soft(moves(env)).toEqual([]);
            expect.soft(calls(env, 'notesRegisterFileFromOutNode'), 'file アイコンの道が 1 回・フォルダの中の Alpha の後ろ').toEqual([[fx.foldId, 1]]);
            expect.soft(foldLabels(env, fx)).toEqual(['Alpha', 'file:doc.pdf', 'Beta']);
            await expect.poll(() => shownFoldLabels(page, env, fx)).toEqual(['Alpha', 'file:doc.pdf', 'Beta']);
        } finally { env.dispose(); }
    });

    test('TREE-DND-OUTROWS: .out 行の真ん中へは今までどおり「その outliner へ移す」（黄色・線なし・ノードが Beta の .out へ）', async ({ page }) => {
        const { env, fx } = await boot(page);
        try {
            const st = await dragToRowCenter(page, nodeSel('pg') + ' .outliner-page-icon', fx.betaId);
            expect(st.yellow, '真ん中は黄色（その outliner へ移す帯）').toEqual([fx.betaId]);
            expect(st.lines, '真ん中に線は出ない').toEqual([]);
            await expectRealSequence(page, 'pg', ['row:' + fx.betaId]);
            await env.pump();
            expect(moves(env), 'Beta の .out へ移す頼みが 1 回').toEqual([path.basename(fx.betaPath)]);
            expect(calls(env, 'notesImportOutPageNodeAsMd')).toEqual([]);
            expect(rootLabels(env, fx), 'ツリーの並びは変わらない').toEqual(['Src', 'Alpha', 'Beta', 'Memo']);
            expect(Object.values(outData(fx.betaPath).nodes).some((x: any) => x.pageId === 'page-1'), 'ページのノードが Beta の .out へ移った').toBe(true);
        } finally { env.dispose(); }
    });

    test('TREE-DND-OUTROWS: 文字だけのノード（ツリーに置ける物が無い）は .out 行の全域のまま（境目でも線は出ず、上の行へ移す）', async ({ page }) => {
        const { env, fx } = await boot(page);
        try {
            const states = await dragToBoundary(page, nodeSel('pl') + ' .outliner-bullet', fx.alphaId, fx.betaId, 'upper-bottom');
            expect(states['upper-bottom'].yellow, '置ける物が無い drag は行の全域 = その outliner へ移す').toEqual([fx.alphaId]);
            expect(states['upper-bottom'].lines).toEqual([]);
            expect(states['lower-top'].yellow).toEqual([fx.betaId]);
            expect(states['lower-top'].lines).toEqual([]);
            await expectRealSequence(page, 'pl', ['row:' + fx.alphaId]);
            await env.pump();
            expect(moves(env), 'Alpha の .out へ移す頼みが 1 回').toEqual([path.basename(fx.alphaPath)]);
            expect(rootLabels(env, fx)).toEqual(['Src', 'Alpha', 'Beta', 'Memo']);
        } finally { env.dispose(); }
    });
});

test.describe('TREE-DND-OUTROWS: md のリンク → 同じ 2 つの .out 行の間（変わらないことの番人）', () => {
    test('TREE-DND-OUTROWS: md のサブページのリンク → Alpha と Beta の間に線が出て、サブページがその間に入る', async ({ page }) => {
        let fx = {} as Fx;
        const env = await bootNotes(page, { setup: (note, NFM) => { fx = setupFixture(note, NFM); }, open: () => fx.memoPath });
        try {
            await recordDragEvents(page);
            const link = '.markdown-container .editor a[data-subpage="true"]';
            await expect(page.locator(link)).toBeVisible();
            // サブページのリンクはアイコン（::before — 左端）を掴む（文字の部分は選択の操作になる — TC-MX-08 と同じ持ち方）
            const states = await dragToBoundary(page, link, fx.alphaId, fx.betaId, 'lower-top', 'left');
            expectLineBetween(states, fx, 'md のサブページ');
            const log = await dragLog(page);
            expect(log[0] && log[0].type, 'md のリンクの dragstart から始まる').toBe('dragstart');
            expect(log.filter((e) => e.type === 'drop').map((e) => e.at), 'drop は Beta の行に 1 回').toEqual(['row:' + fx.betaId]);
            await env.pump();
            expect(calls(env, 'notesRegisterSubpageFromMd'), 'サブページの登録が 1 回・Beta の前').toEqual([[null, 2]]);
            expect(rootLabels(env, fx)).toEqual(BETWEEN('md:sub'));
            await expect.poll(() => shownLabels(page, env, fx)).toEqual(BETWEEN('md:sub'));
        } finally { env.dispose(); }
    });
});
