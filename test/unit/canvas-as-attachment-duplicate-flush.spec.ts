/**
 * canvas-as-attachment-duplicate-flush.spec.ts — CAA-AC-4 duplicate-flush（spec 20261208-1235-canvas-as-attachment のレビュー 2026-12-12 の指摘）:
 * ツリーの「Duplicate」（と、ツリーの Cmd+C → ツリーの Cmd+V — 同じ正典 duplicateTreeItemEntity）で .out を写すと、保存を待っている編集
 * （webview の syncData の 1 秒 + host の saveCurrentFile の 1 秒の間）の無い写しになっていた（写しは disk の .out から作る）。
 * 直した後: 写す前に正典の flush（readOutForRewrite・Move to Other Note と同じ fileManager.flushSave）。webview の未送信の編集は、頼む前に
 * notes-host-bridge.js が flushOutlinerSync で送る（同じ 1 本の postMessage の列 — host は編集を先に受ける）。
 *
 * - host の半分: 本物の NotesEditorProvider に、直前の編集（syncData — host はまだ disk に書いていない）のすぐ後に Duplicate・ツリーの貼り付けを送る
 * - webview の半分: 本番の notes-host-bridge.js を vm で動かし、.out を写す頼みは送る前に outliner の未送信の編集を送る
 * - 通しの半分（UI）: 本物の outliner で打った直後（まだ送っていない）に、ツリーの右クリックの Duplicate・ツリーの Cmd+C → Cmd+V
 *
 * 直す前に落ちることの確かめ（2026-12-13 に実施）: 直す前の src を /tmp/caa-mixed-before/src に置き
 *   CAA_SRC=/tmp/caa-mixed-before/src npx playwright test test/unit/canvas-as-attachment-duplicate-flush.spec.ts
 * で host の半分・webview の半分が落ちる（UI の半分は、直す前の src で test/build-standalone-notes.js を回した html を配って回すと落ちる）
 *
 * ほかの「.out を写す・別の note へ運ぶ」道（同じ形かを見た — 2026-12-13）:
 * - ツリーの Move to Other Note: provider が flushPendingSaves（webview の返事 + host の flushSave）を待ち、正典 moveFileItemToOtherNote も
 *   flushSave してから写す — 直すところ無し
 * - .out の項目 → linkedfd（D&D・貼り付け）: 受けない（kind_unsupported — .out を写さない）
 * - outliner のノードの Cmd+C → ほかの note の outliner: ノードは webview の model から（disk の .out を読まない）
 * - MCP の fractal_tree duplicate / move: 同じ正典（duplicateTreeItemEntity / moveFileItemToOtherNote）。MCP の NotesFileManager は保存待ちを
 *   持たないので flush は何もしない（拡張機能の画面の保存待ちは別のプロセス — MCP は disk を読む）
 */
import { test, expect, Page } from '@playwright/test';
import * as fs from 'fs';
import * as path from 'path';
import { makeProviderHost, bootNotes, cleanupTmp, tmp, sleep, SRC, MOD, ledger, outData } from '../utils/caa-harness';

test.afterAll(() => { cleanupTmp(); });

/** host の保存の待ち（NotesFileManager.SAVE_DEBOUNCE_MS = 1000）を過ぎるまで待つ時間 */
const PAST_HOST_DEBOUNCE_MS = 1300;
/** 直前の編集（ノード a の文字） */
const EDIT = 'A — edited just before the duplicate';

type Msg = Record<string, any>;

function n(id: string, text: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
    return Object.assign({ id, parentId: null, children: [], text, tags: [], isPage: false, pageId: null, collapsed: false, checked: null, subtext: '', images: [], filePath: null }, extra);
}

interface Fx { outId: string; outPath: string; mdId: string }

/** note: .out「Plan」（a / b）・md「Doc」 */
function fixture(note: string, NFM: any): Fx {
    const fm = new NFM(note);
    fm.loadStructure();
    const mdId = path.basename(fm.createMarkdownFile('Doc', null, null), '.md');
    const outPath: string = fm.createFile('Plan', null, null);
    const od = JSON.parse(fs.readFileSync(outPath, 'utf8'));
    od.nodes = { a: n('a', 'A'), b: n('b', 'B') };
    od.rootIds = ['a', 'b'];
    fs.writeFileSync(outPath, JSON.stringify(od, null, 2));
    fm.openFile(outPath);
    return { outId: path.basename(outPath, '.out'), outPath, mdId };
}

/** 写しの .out（台帳の .out の項目のうち元でないもの — この note の .out は元の 1 つだけ） */
function duplicatedOut(note: string, fx: Fx): { id: string; path: string } | null {
    const items: Record<string, any> = ledger(note).items || {};
    const ids = Object.keys(items).filter((id) => id !== fx.outId && items[id].type === 'file' && (!items[id].ext || items[id].ext === 'out'));
    if (ids.length !== 1) { return null; }
    const p = path.join(note, ids[0] + '.out');
    return fs.existsSync(p) ? { id: ids[0], path: p } : null;
}

// ═══════════════════════════════════════════════════════════════════════════
// host の半分（本物の NotesEditorProvider — mock は vscode の API と webview の HTML だけ）
// ═══════════════════════════════════════════════════════════════════════════

async function bootHost(): Promise<{ note: string; fx: Fx; h: any; send: (m: Msg) => Promise<void>; dispose: () => void }> {
    const root = tmp('caa-dupflush-');
    const note = path.join(root, 'DupNote');
    fs.mkdirSync(note, { recursive: true });
    const h = makeProviderHost(root);
    try {
        const { NotesFileManager } = h.load(path.join(SRC, 'shared', 'notes-file-manager'));
        const fx = fixture(note, NotesFileManager);
        const { NotesEditorProvider } = h.load(path.join(SRC, 'notesEditorProvider'));
        await new NotesEditorProvider(h.context).openNotesFolder(note);
        expect(h.onMessage, 'the provider listens to its webview').toBeTruthy();
        return { note, fx, h, send: async (m: Msg) => { await h.onMessage(m); }, dispose: () => h.dispose() };
    } catch (e) { h.dispose(); throw e; }
}

const HOST_CASES: Array<{ name: string; msg: (fx: Fx) => Msg }> = [
    { name: 'ツリーの右クリックの Duplicate（duplicateTreeItem）', msg: (fx) => ({ type: 'duplicateTreeItem', id: fx.outId }) },
    {
        name: 'ツリーの Cmd+C → ツリーの Cmd+V（pasteTreeClip — ツリーの中へ写す）',
        msg: (fx) => ({ type: 'pasteTreeClip', clip: { items: [{ kind: 'out', id: fx.outId, seq: 0 }], isCut: false }, target: { kind: 'tree', parentId: null, index: 1 } }),
    },
];

test.describe('CAA-AC-4 duplicate-flush: host — 保存待ちの .out を先に disk へ書き出してから写す', () => {
    for (const c of HOST_CASES) {
        test(`CAA-AC-4 duplicate-flush: 直前の編集の直後の ${c.name} — 写しにも元にも編集が残る（host の保存の待ちの後も）`, async () => {
            const env = await bootHost();
            try {
                const { fx, h, note } = env;
                await env.send({ type: 'notesOpenFile', filePath: fx.outPath });
                const opened = h.out.filter((m: Msg) => m && m.type === 'updateData' && m.outFileKey === fx.outPath).pop();
                expect(opened, '.out を開いた').toBeTruthy();
                // webview の直前の編集（webview は頼む前にこれを送る — notes-host-bridge.js の flushOutlinerSync）。host は 1 秒待ってから書く
                const ours = outData(fx.outPath);
                ours.nodes.a.text = EDIT;
                await env.send({ type: 'syncData', content: JSON.stringify(ours, null, 2), fileChangeId: opened.fileChangeId });
                expect(outData(fx.outPath).nodes.a.text, 'まだ disk に書いていない（保存の待ちの中）').toBe('A');

                await env.send(c.msg(fx));

                const dup = duplicatedOut(note, fx);
                expect(dup, '写しの .out が元の直後にできる').toBeTruthy();
                expect(outData(dup!.path).nodes.a.text, '写しに直前の編集が入る（disk の古い .out から写さない）').toBe(EDIT);
                expect(outData(fx.outPath).nodes.a.text, '元にも残る').toBe(EDIT);
                expect(ledger(note).items[dup!.id].title).toBe('Plan-1');
                await sleep(PAST_HOST_DEBOUNCE_MS);
                expect(outData(fx.outPath).nodes.a.text, 'host の保存の待ちの後も元に残る').toBe(EDIT);
                expect(outData(dup!.path).nodes.a.text, '写しも変わらない').toBe(EDIT);
            } finally { env.dispose(); }
        });
    }
});

// ═══════════════════════════════════════════════════════════════════════════
// webview の半分（本番の notes-host-bridge.js — vm で動かす）
// ═══════════════════════════════════════════════════════════════════════════

test('CAA-AC-4 duplicate-flush: webview — .out を写す頼み（Duplicate・ツリーの Cmd+C → ツリーの Cmd+V）は送る前に outliner の未送信の編集を送る（本番の notes-host-bridge.js）', () => {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const vm = require('vm');
    const log: string[] = [];
    const win: any = { addEventListener: () => { /* noop */ }, Outliner: { flushSync: () => { log.push('flush'); } } };
    const ctx: any = { window: win, document: { addEventListener: () => { /* noop */ } }, acquireVsCodeApi: () => ({ postMessage: (m: any) => { log.push('post:' + m.type); } }), console };
    vm.createContext(ctx);
    // 本番と同じ順に読む（共通のメソッド → Notes の bridge）
    vm.runInContext(fs.readFileSync(path.join(SRC, 'shared', 'sidepanel-bridge-methods.js'), 'utf8'), ctx);
    vm.runInContext(fs.readFileSync(path.join(SRC, 'shared', 'notes-host-bridge.js'), 'utf8'), ctx);
    const calls: Array<[string, () => void, string[]]> = [
        ['Duplicate', () => win.notesHostBridge.duplicateTreeItem('o1'), ['flush', 'post:duplicateTreeItem']],
        ['ツリーの Cmd+C → ツリーの Cmd+V（.out を写す）', () => win.notesHostBridge.pasteTreeClip({ items: [{ kind: 'md', id: 'm1' }, { kind: 'out', id: 'o1' }], isCut: false }, { kind: 'tree', parentId: null, index: 0 }), ['flush', 'post:pasteTreeClip']],
        // .out を読まない貼り付けは outliner の保存を急がせない（ツリーの中の移動・md の写し）
        ['ツリーの Cmd+X → ツリーの Cmd+V（移動 — 台帳だけ）', () => win.notesHostBridge.pasteTreeClip({ items: [{ kind: 'out', id: 'o1' }], isCut: true }, { kind: 'tree', parentId: null, index: 0 }), ['post:pasteTreeClip']],
        ['ツリーの Cmd+C → ツリーの Cmd+V（md だけ）', () => win.notesHostBridge.pasteTreeClip({ items: [{ kind: 'md', id: 'm1' }], isCut: false }, { kind: 'tree', parentId: null, index: 0 }), ['post:pasteTreeClip']],
    ];
    const wrong: string[] = [];
    for (const [name, call, want] of calls) {
        log.length = 0;
        call();
        if (JSON.stringify(log) !== JSON.stringify(want)) { wrong.push(`${name} → ${JSON.stringify(log)}（期待 ${JSON.stringify(want)}）`); }
    }
    expect(wrong, '.out を写す頼みは送る前に flush（host は写しを disk の .out から作る）').toEqual([]);
});

// ═══════════════════════════════════════════════════════════════════════════
// 通しの半分（UI — 本物の outliner で打った直後の Duplicate・貼り付け）
// ═══════════════════════════════════════════════════════════════════════════

const TYPED = ' typed just before';
const treeRow = (id: string) => '.file-panel-item[data-item-id="' + id + '"]';
const nodeText = (id: string) => '.outliner-node[data-id="' + id + '"] .outliner-text';

/** ノード a に本物のキーで打つ。打った直後 = まだ host へ送っていない（webview の保存の待ちの中）ことも確かめる */
async function typeIntoA(page: Page, fx: Fx): Promise<void> {
    await page.locator(nodeText('a')).click();
    await page.keyboard.press('End');
    await page.keyboard.type(TYPED);
    const sent = await page.evaluate((t) => (window as any).__testApi.messages.some((m: any) => m && m.type === 'syncData' && String(m.content || '').indexOf(t) >= 0), TYPED);
    expect(sent, '打った直後はまだ送っていない（保存の待ちの中で写す）').toBe(false);
    expect(outData(fx.outPath).nodes.a.text).toBe('A');
}

test.describe('CAA-AC-4 duplicate-flush: UI — outliner で打った直後に .out を写しても、写しに打った文字が入る', () => {
    test.use({ viewport: { width: 1400, height: 900 } });

    test('CAA-AC-4 duplicate-flush: 打った直後にツリーの右クリックの Duplicate — 写しの .out に打った文字が入る（元にも残る）', async ({ page }) => {
        let fx = {} as Fx;
        const env = await bootNotes(page, { setup: (note, NFM) => { fx = fixture(note, NFM); }, open: () => fx.outPath });
        try {
            await typeIntoA(page, fx);
            await page.locator(treeRow(fx.outId)).click({ button: 'right' });
            const item = page.locator('.file-panel-context-menu .file-panel-context-item').filter({ hasText: /^Duplicate$/ });
            await expect(item).toHaveCount(1);
            await item.click();
            await env.pump();
            expect(env.sent.filter((m) => m.type === 'duplicateTreeItem'), 'host への頼みは 1 回').toHaveLength(1);
            const dup = duplicatedOut(env.note, fx);
            expect(dup, '写しの .out ができる').toBeTruthy();
            expect(outData(dup!.path).nodes.a.text, '写しに打った文字が入る').toBe('A' + TYPED);
            await expect(page.locator(treeRow(dup!.id)), 'ツリーに写しの行').toHaveCount(1);
            await expect.poll(async () => { await env.pump(); return outData(fx.outPath).nodes.a.text; }, { message: '元にも残る' }).toBe('A' + TYPED);
            await sleep(PAST_HOST_DEBOUNCE_MS);
            await env.pump();
            expect(outData(fx.outPath).nodes.a.text, 'host の保存の待ちの後も元に残る').toBe('A' + TYPED);
        } finally { env.dispose(); }
    });

    test('CAA-AC-4 duplicate-flush: ツリーで .out を Cmd+C → outliner で打った直後にツリーで Cmd+V — 写しの .out に打った文字が入る', async ({ page }) => {
        let fx = {} as Fx;
        const env = await bootNotes(page, { setup: (note, NFM) => { fx = fixture(note, NFM); }, open: () => fx.outPath });
        try {
            await page.locator(treeRow(fx.outId)).click({ modifiers: [MOD as 'Meta' | 'Control'] });
            await expect(page.locator(treeRow(fx.outId) + '.file-panel-selected')).toHaveCount(1);
            await page.evaluate(() => (document.getElementById('notesFileList') as HTMLElement).focus());
            await page.keyboard.press(`${MOD}+c`);
            await page.waitForTimeout(200);
            await typeIntoA(page, fx);
            // ツリーにフォーカスを戻して、OS の clipboard（ツリーの Cmd+C が書いたもの）を本物の paste イベントで貼る（選択の無い paste は body へ）
            await page.evaluate(() => (document.getElementById('notesFileList') as HTMLElement).focus());
            await page.evaluate(async () => {
                const data: Record<string, string> = {};
                for (const it of await navigator.clipboard.read()) {
                    for (const t of ['text/plain', 'text/html']) {
                        if (it.types.includes(t)) { data[t] = await (await it.getType(t)).text(); }
                    }
                }
                const dt = new DataTransfer();
                for (const k of Object.keys(data)) { dt.setData(k, data[k]); }
                document.body.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
            });
            await env.pump();
            const p = env.sent.filter((m) => m.type === 'pasteTreeClip');
            expect(p, 'host への頼みは 1 回').toHaveLength(1);
            expect(p[0].clip).toMatchObject({ isCut: false, items: [expect.objectContaining({ kind: 'out', id: fx.outId })] });
            expect(p[0].target).toMatchObject({ kind: 'tree' });
            const dup = duplicatedOut(env.note, fx);
            expect(dup, '写しの .out ができる').toBeTruthy();
            expect(outData(dup!.path).nodes.a.text, '写しに打った文字が入る').toBe('A' + TYPED);
            await expect.poll(async () => { await env.pump(); return outData(fx.outPath).nodes.a.text; }, { message: '元にも残る' }).toBe('A' + TYPED);
        } finally { env.dispose(); }
    });
});
