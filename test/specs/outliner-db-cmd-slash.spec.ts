/**
 * outliner-db-cmd-slash.spec.ts — データベースモードの outline の列の Cmd/Ctrl+/ と Cmd/Ctrl+Enter（ユーザー依頼 2026-12-13）
 *
 * outline の列にいるとき（編集中 = 文字にカーソル・選択モード = セルに枠）は、どちらのキーも通常の outliner と同じ（正典は
 * outliner.js の handleNodeKeydown — 選択モードは受け口の onTableSelKeydown から forwardTableSelKeyToRow でそこへ渡す）:
 *   Cmd+/（Windows・Linux は Ctrl+/）= 開くだけ: md の page = サイドパネルの md / 📎 = 📎 と同じ口（ビューアで見られるものはサイドパネルの
 *     ビューア）/ キャンバス = 新しいタブ（spec 20261208-1235 D7）/ page も添付も無い行 = 何もしない（page を作らない・キーは外へ通す —
 *     spec 20261211-0047 D3）。押し続けても開くのは 1 回
 *   Cmd+Enter = page も添付も無い行は md を作ってサイドパネルで開く / page = サイドパネルの md / 📎 = 📎 と同じ口 / キャンバス = 今のタブ
 *   処理したキーだけ止める（L-20261202-key-routing-across-panes）・IME の変換中は何もしない（L-20261202-ime-composition-ends-edit）。
 *   ほかの列（文字・Date・選択肢）の Cmd+/ は今どおり（何も開かず・作らず、キーは外へ通す）
 *
 * - Notes: 本物の Notes の webview（standalone-notes.html）⇄ 本物の NotesEditorProvider（test/utils/caa-harness.ts）— md が disk にでき、
 *   サイドパネルに出る・ビューアを開く頼みが来る・キャンバスのタブが開く
 * - VS Code 単体の outliner: standalone-outliner.html（host bridge は本番 outliner-host-bridge.js と同じ type を積む mock）
 *
 * 直す前に落ちることの確かめ（2026-12-13）: 作業中の木（src・test・scripts・vendor・media・html-md-converter・package.json・
 * playwright.config.ts・tsconfig*）を /tmp/dbm-before へ写して node_modules を symlink し、src/webview/outliner.js だけを
 * `git show HEAD:src/webview/outliner.js` に戻す（test/build-standalone-outliner.js の mock の openNodeCanvas は残す）。そこで
 * test/build-standalone-outliner.js と test/build-standalone-notes.js を回し、playwright.config.ts の port を 3100 にして
 * `npx playwright test test/specs/outliner-db-cmd-slash.spec.ts` を回すと、選択モードの Cmd+/ の 3 件（Notes・VS Code 単体・押し続け）が
 * 最初の page の行で落ちる。ほかは通る — 編集中の Cmd+/ と Cmd+Enter（両モード）は前から通常の outliner と同じ道で、ほかの列・IME は
 * 今どおりであることの番人。また、同じ写しの outliner.js の Cmd+/ に「データベースモードなら page も添付も無い行に page を作る」を
 * 入れると（この作業の途中の版）、Cmd+/ の 5 件（Notes・VS Code 単体の両モード・押し続け）が何も無い行で落ちる（作らないことの番人）
 */
import { test, expect, Page } from '@playwright/test';
import * as fs from 'fs';
import * as path from 'path';
import { bootNotes, cleanupTmp, MOD, outData, NotesEnv } from '../utils/caa-harness';

test.afterAll(() => { cleanupTmp(); });
test.use({ viewport: { width: 1400, height: 900 } });

const PDF = Buffer.from('%PDF-1.4\n報告書\n%%EOF\n', 'utf8');
const COLUMNS = [
    { id: 'col_outliner', type: 'outliner', name: 'Outline', width: 220 },
    { id: 'c_txt', type: 'text', name: 'Text', width: 160 },
    { id: 'c_date', type: 'date', name: 'Date', width: 140 },
    { id: 'c_tag', type: 'multiselect', name: 'Tags', width: 140, options: [{ id: 'o_red', label: '#red', color: 'red' }] },
];

/** .out のノード（列の値つき） */
function n(id: string, text: string, extra: any = {}) {
    return Object.assign({
        id, parentId: null, children: [], text, tags: [], isPage: false, pageId: null, collapsed: false, checked: null, subtext: '',
        images: [], filePath: null, columnValues: { c_txt: text + 'のメモ', c_date: '2026-12-13', c_tag: ['o_red'] },
    }, extra);
}
/** 行: ただの行 plain（page も添付も無い）/ page の行 pg（page-1.md）/ 📎 の行 fl（files/報告書.pdf — ビューアで見られる）/ キャンバスの行 cv */
function rows() {
    return {
        rootIds: ['plain', 'pg', 'fl', 'cv'],
        nodes: {
            plain: n('plain', 'ただの行'),
            pg: n('pg', 'ページの行', { isPage: true, pageId: 'page-1' }),
            fl: n('fl', '報告書', { filePath: 'files/報告書.pdf' }),
            cv: n('cv', 'ボード', { canvasId: 'cvboard' }),
        },
    };
}

// ── 共通の見方 ──

const outlineCell = (id: string) => `.outliner-tree > .outliner-node.outliner-cell-outliner[data-id="${id}"]`;
const outlineText = (id: string) => `${outlineCell(id)} .outliner-text`;
const colCell = (cls: string, col: string, id: string) => `.outliner-tree > .${cls}[data-node-id="${id}"][data-col-id="${col}"]`;
const textCell = (id: string) => colCell('outliner-cell-text', 'c_txt', id);
const dateCell = (id: string) => colCell('outliner-cell-date', 'c_date', id);
const tagCell = (id: string) => colCell('outliner-cell-multiselect', 'c_tag', id);

/** いまの focus: 'select:<列>:<行>'（受け口 + 枠）/ 'edit:<列>:<行>'（セルの中）/ 'none' */
const where = (page: Page) => page.evaluate(() => {
    const tree = document.querySelector('.outliner-tree') as HTMLElement;
    const ae = document.activeElement as HTMLElement | null;
    const desc = (c: HTMLElement) => (c.classList.contains('outliner-cell-outliner') ? 'outline:' + c.dataset.id : c.dataset.colId + ':' + c.dataset.nodeId);
    if (ae && ae.classList.contains('outliner-table-sel-proxy')) {
        const f = Array.from(tree.querySelectorAll(':scope > .is-cell-selected')) as HTMLElement[];
        return f.length === 1 ? 'select:' + desc(f[0]) : 'select:?' + f.length;
    }
    if (ae && tree.contains(ae)) {
        let c: HTMLElement | null = ae;
        while (c && c.parentElement !== tree) { c = c.parentElement; }
        return c ? 'edit:' + desc(c) : 'edit:?';
    }
    return 'none';
});

/** セルを選ぶ（1 回のクリック = 選択モード — spec 20261106-1700 D2） */
async function selectCell(page: Page, sel: string, expectWhere: string) {
    await page.locator(sel).click();
    await expect.poll(() => where(page)).toBe(expectWhere);
}
/** セルを編集する（ダブルクリック = 編集モード） */
async function editCell(page: Page, sel: string, expectWhere: string) {
    await page.locator(sel).dblclick();
    await expect.poll(() => where(page)).toBe(expectWhere);
}
type Mode = 'select' | 'edit';
const MODES: Mode[] = ['select', 'edit'];
const MODE_LABEL: Record<Mode, string> = { select: '選択モード（outline の列のセルに枠）', edit: '編集中（outline の列の文字にカーソル）' };
/** その行の outline の列へ行く（mode のとおり選ぶ / 編集する） */
function goOutline(page: Page, mode: Mode) {
    return (id: string) => (mode === 'select'
        ? selectCell(page, outlineText(id), 'select:outline:' + id)
        : editCell(page, outlineText(id), 'edit:outline:' + id));
}

/** window の keydown（bubble）を記録する = 誰も止めなかったキー（VS Code の webview の転送・Notes の document の受け口に届く） */
async function recordWindowKeys(page: Page) {
    await page.evaluate(() => {
        const w = window as any;
        w.__dbmKeys = [];
        if (w.__dbmKeysWired) { return; }
        w.__dbmKeysWired = true;
        window.addEventListener('keydown', (e) => {
            if (['Meta', 'Control', 'Shift', 'Alt', 'Escape'].includes(e.key)) { return; }
            w.__dbmKeys.push((e.metaKey ? 'Meta+' : '') + (e.ctrlKey ? 'Control+' : '') + e.key + (e.defaultPrevented ? ' (prevented)' : ''));
        });
    });
}
const windowKeys = (page: Page): Promise<string[]> => page.evaluate(() => (window as any).__dbmKeys.splice(0));

/** host が webview へ送った message のうち、サイドパネルの md・ビューアを開くもの（Notes のハーネスは window の message で webview へ配る —
 *  ビューアの script はハーネスに無いので、開いたかは host の頼み openViewerPanel で見る） */
async function recordHostOpens(page: Page) {
    await page.evaluate(() => {
        const w = window as any;
        w.__dbmHost = [];
        if (w.__dbmHostWired) { return; }
        w.__dbmHostWired = true;
        window.addEventListener('message', (e) => {
            const m = e.data;
            if (m && (m.type === 'openSidePanel' || m.type === 'openViewerPanel')) { w.__dbmHost.push({ type: m.type, filePath: m.filePath }); }
        });
    });
}
const hostOpens = (page: Page): Promise<Array<{ type: string; filePath: string }>> => page.evaluate(() => (window as any).__dbmHost.splice(0));

/** host への「開く・作る」の頼み（[type, nodeId, 中身]） */
const OPEN_TYPES = ['makePage', 'openPage', 'openPageInSidePanel', 'openPageInTab', 'openAttachedFile', 'openNodeCanvas', 'notesOpenCanvasAttachment', 'makeCanvas'];
function opensOf(msgs: any[]): any[] {
    return msgs.filter((m) => m && OPEN_TYPES.includes(m.type)).map((m) => {
        if (m.type === 'makePage') { return [m.type, m.nodeId, m.title]; }
        if (m.type === 'openNodeCanvas' || m.type === 'notesOpenCanvasAttachment') { return [m.type, m.nodeId, m.canvasId, !!m.newTab]; }
        return [m.type, m.nodeId];
    });
}

// ═══════════════════════════════════════════════════════════════════════════
// Notes（本物の webview ⇄ 本物の host）
// ═══════════════════════════════════════════════════════════════════════════

interface Db { outPath: string; pagePath: string; canvasPath: string; pdfPath: string; fm: any }

/** note に .out「表」（データベースモードで保存 — 行は rows()）・page-1.md・files/報告書.pdf・note の直下の cvboard.canvas を作る */
function setupDb(note: string, NFM: any): Db {
    const fm = new NFM(note);
    fm.loadStructure();
    const outPath: string = fm.createFile('表', null, null);
    const od = JSON.parse(fs.readFileSync(outPath, 'utf8'));
    const r = rows();
    od.viewMode = 'database';
    od.columns = COLUMNS;
    od.nodes = r.nodes;
    od.rootIds = r.rootIds;
    fs.writeFileSync(outPath, JSON.stringify(od, null, 2));
    fm.openFile(outPath);
    const pagePath: string = fm.getPageFilePath('page-1');
    fs.writeFileSync(pagePath, '# ページの行\n\nページの本文\n');
    // 📎 の filePath は .out の場所からの相対（host の openAttachedFile が safeResolveUnderDir で解く）
    const pdfPath = path.join(path.dirname(outPath), 'files', '報告書.pdf');
    fs.mkdirSync(path.dirname(pdfPath), { recursive: true });
    fs.writeFileSync(pdfPath, PDF);
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const CM = require('../../src/shared/canvas-model.js');
    const c = CM.createCanvas({ id: 'cvboard', title: 'ボード' });
    CM.addItem(c, 'sticky', { x: 0, y: 0, text: '中の付箋' });
    const canvasPath = path.join(note, 'cvboard.canvas');
    fs.writeFileSync(canvasPath, CM.serializeCanvas(c));
    return { outPath, pagePath, canvasPath, pdfPath, fm };
}
const mdFiles = (note: string) => fs.readdirSync(note).filter((f) => /\.md$/i.test(f)).sort();

const tabsOf = (page: Page) => page.evaluate(() => (window as any).__testApi.tabManager.getTabs().map((t: any) => [t.kind, t.filePath]));
const activeOf = (page: Page) => page.evaluate(() => { const t = (window as any).__testApi.tabManager.getActiveTab(); return [t.kind, t.filePath]; });
/** md のアクションパレット（editor.js — サイドパネル・Notes の md の editor）が出ているか */
const paletteShown = (page: Page) => page.locator('.command-palette:visible').count();
/** サイドパネルの md を開くと、outliner の openSidePanel が 400ms 後にその editor へ focus を移す（本番の動き）。移り終わるまで待つ
 *  （待たずに次の行へ行くと、行を選んだあとで focus を取られ、次のキーがサイドパネルの md に届く） */
async function settleSidePanelFocus(page: Page) {
    await expect.poll(() => page.evaluate(() => !!(document.activeElement && document.activeElement.closest('.side-panel'))),
        { message: 'サイドパネルの md の editor に focus が移る（openSidePanel の自動 focus）' }).toBe(true);
}

async function bootDbNotes(page: Page): Promise<{ env: NotesEnv; db: Db }> {
    let db!: Db;
    const env = await bootNotes(page, { setup: (note, NFM) => { db = setupDb(note, NFM); }, open: () => db.outPath });
    await expect(page.locator(outlineCell('plain'))).toBeVisible();
    await recordWindowKeys(page);
    await recordHostOpens(page);
    return { env, db };
}

/** page の行・📎 の行（どちらのキーも同じ開き方） */
async function notesOpenPageAndFile(page: Page, env: NotesEnv, db: Db, go: (id: string) => Promise<void>, key: string) {
    await go('pg');
    await page.keyboard.press(key);
    let sent = await env.pump();
    expect(opensOf(sent), key + ' page の行 = サイドパネルの md（page を作らない）').toEqual([['openPageInSidePanel', 'pg']]);
    expect(await hostOpens(page)).toEqual([{ type: 'openSidePanel', filePath: db.pagePath }]);
    await expect(page.locator('.side-panel.open')).toBeVisible();
    await expect(page.locator('.side-panel .side-panel-filename')).toHaveText(path.basename(db.pagePath));
    await expect(page.locator(outlineText('pg'))).toHaveText('ページの行');
    expect(await windowKeys(page), key + ' page の行: 処理したキーは外へ流さない').toEqual([]);
    await settleSidePanelFocus(page);

    await go('fl');
    await page.keyboard.press(key);
    sent = await env.pump();
    expect(opensOf(sent), key + ' 📎 の行 = 📎 と同じ口').toEqual([['openAttachedFile', 'fl']]);
    expect(await hostOpens(page), key + ' 📎 の PDF = サイドパネルのビューア').toEqual([{ type: 'openViewerPanel', filePath: db.pdfPath }]);
    await expect(page.locator(outlineText('fl'))).toHaveText('報告書');
    expect(await windowKeys(page), key + ' 📎 の行: 処理したキーは外へ流さない').toEqual([]);
    expect(await paletteShown(page)).toBe(0);
}

test.describe('DBM-CMDSLASH Notes', () => {
    for (const mode of MODES) {
        test(`DBM-CMDSLASH: Notes — ${MODE_LABEL[mode]}の Cmd/Ctrl+/ は通常の outliner と同じく開くだけ: page = サイドパネルの md・📎 = サイドパネルのビューア・キャンバス = 新しいタブ。page も添付も無い行では何もしない（md を作らない・キーは外へ通す・サイドパネルの md のパレットも出ない）`, async ({ page }) => {
            test.setTimeout(60000);
            const { env, db } = await bootDbNotes(page);
            try {
                const go = goOutline(page, mode);
                // 並び = page → 📎 → 何も無い行 → キャンバス（新しいタブ — 最後）: 直す前の版では、選択モードは最初の page で落ちる
                await notesOpenPageAndFile(page, env, db, go, `${MOD}+/`);

                const mdsBefore = mdFiles(env.note);
                await go('plain');
                await page.keyboard.press(`${MOD}+/`);
                const sent = await env.pump();
                expect(opensOf(sent), '何も無い行: 作らない・開かない').toEqual([]);
                expect(await hostOpens(page)).toEqual([]);
                expect(await windowKeys(page), '何も無い行: キーは外へ通す（止めない）').toEqual([`${MOD}+/`]);
                expect(await paletteShown(page), '外へ通したキーでサイドパネルの md のパレットは出ない').toBe(0);
                await expect(page.locator('.side-panel .side-panel-filename'), 'サイドパネルは前のまま').toHaveText(path.basename(db.pagePath));
                expect(mdFiles(env.note), 'md は増えない').toEqual(mdsBefore);
                await expect(page.locator(outlineCell('plain') + ' .outliner-page-icon')).toHaveCount(0);
                await expect(page.locator(outlineText('plain')), '文字に「/」は入らない').toHaveText('ただの行');
                await env.pump();
                expect(outData(db.outPath).nodes.plain.isPage, '.out のノードも page にならない').toBeFalsy();

                await go('cv');
                await page.keyboard.press(`${MOD}+/`);
                expect(opensOf(await env.pump()), 'キャンバスの行 = 新しいタブ').toEqual([['notesOpenCanvasAttachment', 'cv', 'cvboard', true]]);
                await expect.poll(async () => { await env.pump(); return tabsOf(page); }).toEqual([['out', db.outPath], ['canvas', db.canvasPath]]);
                expect(await activeOf(page)).toEqual(['canvas', db.canvasPath]);
                expect(await windowKeys(page)).toEqual([]);
                expect(env.h.notices, 'host の知らせ（見つからない・開けない）は無い').toEqual([]);
            } finally { env.dispose(); }
        });

        test(`DBM-CMDSLASH: Notes — ${MODE_LABEL[mode]}の Cmd/Ctrl+Enter は通常の outliner と同じ: page も添付も無い行は md を作ってサイドパネルで開く・page = サイドパネルの md・📎 = サイドパネルのビューア・キャンバス = 今のタブ`, async ({ page }) => {
            test.setTimeout(60000);
            const { env, db } = await bootDbNotes(page);
            try {
                const go = goOutline(page, mode);
                // 何も無い行: md を作って（disk に @page と同じ md — 題 = ノードの文字）サイドパネルで開く
                const mdsBefore = mdFiles(env.note);
                await go('plain');
                await page.keyboard.press(`${MOD}+Enter`);
                const sent = await env.pump();
                expect(opensOf(sent), '何も無い行 = md を作ってサイドパネルで開く').toEqual([['makePage', 'plain', 'ただの行'], ['openPageInSidePanel', 'plain']]);
                const made = sent.find((m) => m.type === 'makePage');
                const madePath: string = db.fm.getPageFilePath(made.pageId);
                expect(mdFiles(env.note).filter((f) => mdsBefore.indexOf(f) < 0), '作った md は 1 つ').toEqual([path.basename(madePath)]);
                expect(fs.readFileSync(madePath, 'utf8')).toMatch(/^# ただの行\n/);
                expect(await hostOpens(page)).toEqual([{ type: 'openSidePanel', filePath: madePath }]);
                await expect(page.locator('.side-panel.open')).toBeVisible();
                await expect(page.locator('.side-panel .side-panel-filename')).toHaveText(path.basename(madePath));
                await expect(page.locator(outlineCell('plain') + ' .outliner-page-icon')).toHaveCount(1);
                await expect(page.locator(outlineText('plain'))).toHaveText('ただの行');
                await expect.poll(async () => { await env.pump(); const nd = outData(db.outPath).nodes.plain; return [nd.isPage, nd.pageId]; },
                    { message: '.out のノードが page になる（保存は debounce の後）' }).toEqual([true, made.pageId]);
                expect(await windowKeys(page), '処理したキーは外へ流さない').toEqual([]);
                await settleSidePanelFocus(page);

                await notesOpenPageAndFile(page, env, db, go, `${MOD}+Enter`);

                // キャンバスの行: 今のタブ（タブは増えない — 戻るで outliner へ。ページを作らない）
                await go('cv');
                await page.keyboard.press(`${MOD}+Enter`);
                const cvSent = await env.pump();
                expect(opensOf(cvSent), 'キャンバスの行 = 今のタブ').toEqual([['notesOpenCanvasAttachment', 'cv', 'cvboard', false]]);
                await expect.poll(async () => { await env.pump(); return activeOf(page); }).toEqual(['canvas', db.canvasPath]);
                expect((await tabsOf(page)).length, 'タブは増えない').toBe(1);
                expect(await windowKeys(page)).toEqual([]);
                expect(env.h.notices, 'host の知らせ（見つからない・開けない）は無い').toEqual([]);
            } finally { env.dispose(); }
        });
    }

    test('DBM-CMDSLASH: Notes — ほかの列（文字・Date・選択肢 — 選択中・編集中）の Cmd/Ctrl+/ は今どおり: 何も開かず・作らず、キーは外へ通す。サイドパネルの md を開いていても、そのパレットは出ない', async ({ page }) => {
        test.setTimeout(60000);
        const { env, db } = await bootDbNotes(page);
        try {
            // サイドパネルの md を開いておく（page のアイコン）
            await page.locator(outlineCell('pg') + ' .outliner-page-icon').click();
            await env.pump();
            await expect(page.locator('.side-panel.open')).toBeVisible();
            await settleSidePanelFocus(page);
            await windowKeys(page);
            const probes: Array<[string, () => Promise<void>]> = [
                ['選択: 文字（page の行）', () => selectCell(page, textCell('pg'), 'select:c_txt:pg')],
                ['選択: Date（ただの行）', () => selectCell(page, dateCell('plain'), 'select:c_date:plain')],
                ['選択: 選択肢（📎 の行）', () => selectCell(page, tagCell('fl'), 'select:c_tag:fl')],
                ['編集: 文字（ただの行）', () => editCell(page, textCell('plain'), 'edit:c_txt:plain')],
                ['編集: Date（キャンバスの行）', () => editCell(page, dateCell('cv'), 'edit:c_date:cv')],
            ];
            for (const [label, go] of probes) {
                await go();
                await page.keyboard.press(`${MOD}+/`);
                const sent = await env.pump();
                expect(opensOf(sent), label + ': 何も開かず・作らない').toEqual([]);
                expect(await windowKeys(page), label + ': キーは外へ通す').toEqual([`${MOD}+/`]);
                expect(await paletteShown(page), label + ': サイドパネルの md のパレットは出ない').toBe(0);
                await expect(page.locator('.side-panel.open'), label + ': サイドパネルは開いたまま').toBeVisible();
            }
            expect(outData(db.outPath).nodes.plain.isPage, 'ただの行は page にならない').toBeFalsy();
            expect(await page.locator(textCell('plain')).textContent()).toBe('ただの行のメモ');
        } finally { env.dispose(); }
    });
});

// ═══════════════════════════════════════════════════════════════════════════
// VS Code 単体の outliner（standalone-outliner.html）
// ═══════════════════════════════════════════════════════════════════════════

async function bootStandalone(page: Page) {
    await page.goto('/standalone-outliner.html');
    await page.waitForFunction(() => (window as any).__testApi?.ready);
    const r = rows();
    await page.evaluate((d) => { (window as any).__testApi.initOutliner(d); }, {
        version: 1, title: '表', viewMode: 'database', columns: COLUMNS, rootIds: r.rootIds, nodes: r.nodes,
    });
    await page.waitForTimeout(250);   // 初期化の「最初のノードに focus」（100ms 後 — 選択モード）が済んでから触る
    await expect.poll(() => where(page)).toBe('select:outline:plain');
    await recordWindowKeys(page);
    await page.evaluate(() => { (window as any).__testApi.messages.length = 0; });
}
const saMessages = (page: Page): Promise<any[]> => page.evaluate(() => JSON.parse(JSON.stringify((window as any).__testApi.messages.splice(0))));
const saNode = (page: Page, id: string) => page.evaluate((nid) => JSON.parse(JSON.stringify((window as any).__testApi.getModel().getNode(nid))), id);
async function expectTextsUnchanged(page: Page) {
    for (const [id, text] of [['plain', 'ただの行'], ['pg', 'ページの行'], ['fl', '報告書'], ['cv', 'ボード']]) {
        expect((await saNode(page, id)).text, id + ' の文字は変わらない').toBe(text);
    }
}

test.describe('DBM-CMDSLASH VS Code 単体の outliner', () => {
    for (const mode of MODES) {
        test(`DBM-CMDSLASH: VS Code 単体の outliner — ${MODE_LABEL[mode]}の Cmd/Ctrl+/ は開くだけ: page = openPageInSidePanel・📎 = openAttachedFile・キャンバス = openNodeCanvas（新しいタブ）。page も添付も無い行は何もしない（makePage を送らない・キーは外へ通す）`, async ({ page }) => {
            await bootStandalone(page);
            const go = goOutline(page, mode);
            // 並び = page → 📎 → キャンバス → 何も無い行: 直す前の版では、選択モードは最初の page で落ちる
            await go('pg');
            await page.keyboard.press(`${MOD}+/`);
            expect(opensOf(await saMessages(page)), 'page の行').toEqual([['openPageInSidePanel', 'pg']]);
            await go('fl');
            await page.keyboard.press(`${MOD}+/`);
            expect(opensOf(await saMessages(page)), '📎 の行').toEqual([['openAttachedFile', 'fl']]);
            await go('cv');
            await page.keyboard.press(`${MOD}+/`);
            expect(opensOf(await saMessages(page)), 'キャンバスの行（新しいタブ）').toEqual([['openNodeCanvas', 'cv', 'cvboard', true]]);
            expect(await windowKeys(page), '処理した Cmd+/ は外へ流さない').toEqual([]);

            await go('plain');
            await page.keyboard.press(`${MOD}+/`);
            await page.waitForTimeout(50);
            expect(opensOf(await saMessages(page)), '何も無い行: 作らない・開かない').toEqual([]);
            expect(await windowKeys(page), '何も無い行: キーは外へ通す').toEqual([`${MOD}+/`]);
            expect((await saNode(page, 'plain')).isPage, 'page にならない').toBeFalsy();
            await expectTextsUnchanged(page);
        });

        test(`DBM-CMDSLASH: VS Code 単体の outliner — ${MODE_LABEL[mode]}の Cmd/Ctrl+Enter は通常の outliner と同じ: 何も無い行 = makePage → openPageInSidePanel・page = openPageInSidePanel・📎 = openAttachedFile・キャンバス = openNodeCanvas（今のタブ）`, async ({ page }) => {
            await bootStandalone(page);
            const go = goOutline(page, mode);
            await go('plain');
            await page.keyboard.press(`${MOD}+Enter`);
            const made = await saMessages(page);
            expect(opensOf(made), '何も無い行').toEqual([['makePage', 'plain', 'ただの行'], ['openPageInSidePanel', 'plain']]);
            const pageId = made.find((m) => m.type === 'makePage').pageId;
            expect(made.find((m) => m.type === 'openPageInSidePanel').pageId, '作った md を開く').toBe(pageId);
            expect(await saNode(page, 'plain')).toMatchObject({ isPage: true, pageId, text: 'ただの行' });

            await go('pg');
            await page.keyboard.press(`${MOD}+Enter`);
            expect(opensOf(await saMessages(page)), 'page の行').toEqual([['openPageInSidePanel', 'pg']]);
            await go('fl');
            await page.keyboard.press(`${MOD}+Enter`);
            expect(opensOf(await saMessages(page)), '📎 の行').toEqual([['openAttachedFile', 'fl']]);
            await go('cv');
            await page.keyboard.press(`${MOD}+Enter`);
            expect(opensOf(await saMessages(page)), 'キャンバスの行（今のタブ — ページを作らない）').toEqual([['openNodeCanvas', 'cv', 'cvboard', false]]);
            expect(await windowKeys(page), '処理した Cmd+Enter は外へ流さない').toEqual([]);
            await expectTextsUnchanged(page);
            expect((await saNode(page, 'fl')).isPage, '📎 の行は page にならない').toBeFalsy();
            expect((await saNode(page, 'cv')).isPage, 'キャンバスの行は page にならない').toBeFalsy();
        });
    }

    test('DBM-CMDSLASH: VS Code 単体の outliner — Cmd/Ctrl+/ を押し続けても（keydown の repeat）page の行を開くのは 1 回でキーは止めたまま・何も無い行は何もせずキーを通す（選択モード・編集中とも）', async ({ page }) => {
        const holdSlash = async (times: number) => {
            await page.keyboard.down(MOD);
            for (let i = 0; i < times; i++) { await page.keyboard.down('/'); }
            await page.keyboard.up('/');
            await page.keyboard.up(MOD);
        };
        for (const mode of MODES) {
            await bootStandalone(page);
            const go = goOutline(page, mode);
            await go('pg');
            await holdSlash(4);
            await page.waitForTimeout(100);
            expect(opensOf(await saMessages(page)), mode + ': page の行を開くのは 1 回').toEqual([['openPageInSidePanel', 'pg']]);
            expect(await windowKeys(page), mode + ': repeat も外へ流さない').toEqual([]);
            await go('plain');
            await holdSlash(3);
            await page.waitForTimeout(100);
            expect(opensOf(await saMessages(page)), mode + ': 何も無い行は何もしない').toEqual([]);
            expect(await windowKeys(page), mode + ': 何も無い行のキーは全部外へ通す').toEqual([`${MOD}+/`, `${MOD}+/`, `${MOD}+/`]);
            expect((await saNode(page, 'plain')).isPage, mode + ': page にならない').toBeFalsy();
        }
    });

    test('DBM-CMDSLASH: VS Code 単体の outliner — ほかの列（文字・Date・選択肢 — 選択中・編集中）の Cmd/Ctrl+/ は今どおり: 何も開かず・作らず、キーは外へ通す', async ({ page }) => {
        await bootStandalone(page);
        const probes: Array<[string, () => Promise<void>]> = [
            ['選択: 文字（page の行）', () => selectCell(page, textCell('pg'), 'select:c_txt:pg')],
            ['選択: 文字（ただの行）', () => selectCell(page, textCell('plain'), 'select:c_txt:plain')],
            ['選択: Date（📎 の行）', () => selectCell(page, dateCell('fl'), 'select:c_date:fl')],
            ['選択: 選択肢（キャンバスの行）', () => selectCell(page, tagCell('cv'), 'select:c_tag:cv')],
            ['編集: 文字（ただの行）', () => editCell(page, textCell('plain'), 'edit:c_txt:plain')],
            ['編集: Date（page の行）', () => editCell(page, dateCell('pg'), 'edit:c_date:pg')],
        ];
        for (const [label, go] of probes) {
            await go();
            await page.keyboard.press(`${MOD}+/`);
            await page.waitForTimeout(50);
            expect(opensOf(await saMessages(page)), label + ': 何も開かず・作らない').toEqual([]);
            expect(await windowKeys(page), label + ': キーは外へ通す').toEqual([`${MOD}+/`]);
        }
        expect((await saNode(page, 'plain')).isPage, 'ただの行は page にならない').toBeFalsy();
        expect((await saNode(page, 'plain')).columnValues.c_txt, '文字のセルに「/」は入らない').toBe('ただの行のメモ');
    });

    test('DBM-CMDSLASH: VS Code 単体の outliner — IME の変換中（isComposing）の Cmd/Ctrl+/・Cmd/Ctrl+Enter は何もしない（選択モード・編集中とも — 作らない・開かない・文字を変えない）', async ({ page }) => {
        const composing = (key: string) => page.evaluate(({ k, mac }) => {
            const t = document.activeElement || document.body;
            t.dispatchEvent(new KeyboardEvent('keydown', { key: k, metaKey: mac, ctrlKey: !mac, isComposing: true, bubbles: true, cancelable: true }));
        }, { k: key, mac: MOD === 'Meta' });
        for (const mode of MODES) {
            await bootStandalone(page);
            const go = goOutline(page, mode);
            for (const id of ['plain', 'pg', 'cv']) {
                await go(id);
                await composing('/');
                await composing('Enter');
                await page.waitForTimeout(50);
                expect(opensOf(await saMessages(page)), mode + ' ' + id).toEqual([]);
            }
            expect((await saNode(page, 'plain')).isPage, mode + ': page を作らない').toBeFalsy();
            await expectTextsUnchanged(page);
        }
    });
});
