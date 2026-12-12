/**
 * canvas-as-attachment-mixed-drop.spec.ts — CAA-AC-4 mixed-drop（spec 20261208-1235-canvas-as-attachment のレビュー 2026-12-12 の指摘）:
 * ツリーの添付（📎 の項目）を md・キャンバスと一緒に選んで開いている outliner へ D&D（ツリーの Cmd+X / Cmd+C → Cmd+V）すると、添付のノードが
 * 消え、ツリーから外れた添付がどこからも指されないファイルになっていた。
 *
 * 直す前: host が種類ごとに別の道で入れていた — 添付 = webview への dropFilesResult（webview が入れる・まだ保存していない）、md・キャンバス =
 * host が .out を disk から読んで書いて updateData（disk の中身で webview の model を置き換える）。後の updateData が先に入った添付のノードを
 * 消した。1 件ずつ同じ位置へ送るので 'after' は逆順になり、undo は件数分（dropFilesResult ごと）か無い（updateData が履歴を消す）。
 * 直した後: 1 回の D&D・貼り付け = 1 本の dropFilesResult（md リンクの batch の importMdLinksIntoOutBatch と同じ）。webview が選択順に 1 回の
 * model の変更で入れる（undo 1 回）。host は開いている .out を書かない（開いていなければ host がその .out へ同じ並びで書く）。
 * ツリーから外すのは入れるものだけ（入れられないもの — 無い・フォルダ — はツリーに残る）。
 *
 * - host の半分: 本物の NotesEditorProvider（mock は vscode の API と webview の HTML だけ — test/utils/caa-harness.ts）に batch の message を送り、
 *   webview へ送ったもの・disk・台帳を見る
 * - UI の半分: 本物の Notes の webview（standalone-notes.html）⇄ 本物の NotesEditorProvider で、ツリーの複数選択を outliner・mindmap のノードへ
 *   D&D・Cmd+X / Cmd+C → Cmd+V。画面の並び・disk・台帳・undo 1 回を見る
 *
 * 直す前に落ちることの確かめ（2026-12-13 に実施）: 直す前の src を /tmp/caa-mixed-before/src に置き
 *   CAA_SRC=/tmp/caa-mixed-before/src npx playwright test test/unit/canvas-as-attachment-mixed-drop.spec.ts
 * で host の半分・UI の半分（D&D・貼り付け）が落ちる。webview の半分（落とした所のノードが無くなったとき）は、直す前の src で
 * test/build-standalone-notes.js を回した html を配って回すと落ちる
 */
import { test, expect, Page } from '@playwright/test';
import * as fs from 'fs';
import * as path from 'path';
import { makeProviderHost, bootNotes, cleanupTmp, tmp, sleep, SRC, MOD, ledger, outData, stickyCanvasText, NotesEnv } from '../utils/caa-harness';

test.afterAll(() => { cleanupTmp(); });

/** host の保存の待ち（NotesFileManager.SAVE_DEBOUNCE_MS = 1000）を過ぎるまで待つ時間 */
const PAST_HOST_DEBOUNCE_MS = 1300;

type Msg = Record<string, any>;

function n(id: string, text: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
    return Object.assign({ id, parentId: null, children: [], text, tags: [], isPage: false, pageId: null, collapsed: false, checked: null, subtext: '', images: [], filePath: null }, extra);
}

interface Fx {
    outId: string; outPath: string; out2Id: string; out2Path: string;
    tfileId: string; ufileId: string; tmdId: string; tmd2Id: string; boardId: string; linkId: string;
}

/**
 * note（ツリーの並び = 上から。複数選択の順 = この並び）:
 *   .out「Plan」（a / b）・.out「Other」（x）・添付「T file」（files/t.txt）・md「Tree md」・キャンバス「Board」・添付「U file」（files/u.txt）・
 *   md「Tree md 2」・linkedfd（note の外のフォルダ — outliner へは入らない）
 */
function fixture(note: string, NFM: any): Fx {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const CM = require(path.join(SRC, 'shared', 'canvas-model.js'));
    const fm = new NFM(note);
    fm.loadStructure();
    const linkId: string = fm.registerFolderLink(tmp('caa-mixed-linked-'));
    const tfileId: string = fm.registerTreeFile('t.txt', 'T file', null, 0, Buffer.from('tree file T'));
    const ufileId: string = fm.registerTreeFile('u.txt', 'U file', null, 0, Buffer.from('tree file U'));
    const boardPath: string = fm.createCanvasFile('Board', null, null);
    const boardId = path.basename(boardPath, '.canvas');
    fs.writeFileSync(boardPath, stickyCanvasText(CM, boardId, 'Board', 'board sticky'));
    const tmd2Id = path.basename(fm.createMarkdownFile('Tree md 2', null, null), '.md');
    const tmdId = path.basename(fm.createMarkdownFile('Tree md', null, null), '.md');
    const out2Path: string = fm.createFile('Other', null, null);
    const outPath: string = fm.createFile('Plan', null, null);
    const outId = path.basename(outPath, '.out');
    const out2Id = path.basename(out2Path, '.out');
    const od = JSON.parse(fs.readFileSync(outPath, 'utf8'));
    od.nodes = { a: n('a', 'A'), b: n('b', 'B') };
    od.rootIds = ['a', 'b'];
    fs.writeFileSync(outPath, JSON.stringify(od, null, 2));
    const od2 = JSON.parse(fs.readFileSync(out2Path, 'utf8'));
    od2.nodes = { x: n('x', 'X') };
    od2.rootIds = ['x'];
    fs.writeFileSync(out2Path, JSON.stringify(od2, null, 2));
    // ツリーの並びを決める（複数選択の順 = 描画順）
    const st = fm.getStructure();
    st.rootIds = [outId, out2Id, tfileId, tmdId, boardId, ufileId, tmd2Id, linkId];
    fm.saveStructure();
    fm.openFile(outPath);
    return { outId, outPath, out2Id, out2Path, tfileId, ufileId, tmdId, tmd2Id, boardId, linkId };
}

/** 結果 1 件の印（種類・指す先・文字） */
type Placed = [string, string, string];
const placedOf = (r: any): Placed => [String(r.kind), String(r.pageId || r.filePath || r.canvasId || ''), String(r.title || '')];
/** .out の root の子の並び（ノードの印） */
function rootPlaced(d: any): Placed[] {
    return (d.rootIds || []).map((id: string) => d.nodes[id]).map((x: any) => (x.isPage ? ['md', x.pageId, x.text]
        : x.canvasId ? ['canvas', x.canvasId, x.text] : x.filePath ? ['file', x.filePath, x.text] : ['text', x.id, x.text]) as Placed);
}
const ledgerIds = (note: string): string[] => Object.keys(ledger(note).items || {});

// ═══════════════════════════════════════════════════════════════════════════
// host の半分（本物の NotesEditorProvider — mock は vscode の API と webview の HTML だけ）
// ═══════════════════════════════════════════════════════════════════════════

interface HostEnv { note: string; fx: Fx; h: any; send: (m: Msg) => Promise<void>; dispose: () => void }

async function bootHost(): Promise<HostEnv> {
    const root = tmp('caa-mixed-');
    const note = path.join(root, 'MixedNote');
    fs.mkdirSync(note, { recursive: true });
    const h = makeProviderHost(root);
    try {
        const { NotesFileManager } = h.load(path.join(SRC, 'shared', 'notes-file-manager'));
        const fx = fixture(note, NotesFileManager);
        const { NotesEditorProvider } = h.load(path.join(SRC, 'notesEditorProvider'));
        await new NotesEditorProvider(h.context).openNotesFolder(note);
        expect(h.onMessage, 'the provider listens to its webview').toBeTruthy();
        const env: HostEnv = { note, fx, h, send: async (m: Msg) => { await h.onMessage(m); }, dispose: () => h.dispose() };
        await env.send({ type: 'notesOpenFile', filePath: fx.outPath });
        h.out.length = 0;
        return env;
    } catch (e) { h.dispose(); throw e; }
}

const dropResultsOf = (h: any): Msg[] => h.out.filter((m: Msg) => m && m.type === 'dropFilesResult');
const outUpdatesOf = (h: any, outPath: string): Msg[] => h.out.filter((m: Msg) => m && m.type === 'updateData' && m.outFileKey === outPath);

interface HostCase {
    name: string;
    msg: (fx: Fx) => Msg;
    /** 1 本の dropFilesResult の結果（選択順） */
    placed: (fx: Fx) => Placed[];
    /** ツリーから外れる（入った）もの */
    removed: (fx: Fx) => string[];
}

const HOST_CASES: HostCase[] = [
    {
        name: '添付 + md（notesImportTreeItemsBatch — 添付が先）',
        msg: (fx) => ({ type: 'notesImportTreeItemsBatch', items: [{ kind: 'file', id: fx.tfileId }, { kind: 'md', id: fx.tmdId }], outFileId: fx.outId, targetNodeId: 'b', position: 'after' }),
        placed: (fx) => [['file', 'files/t.txt', 'T file'], ['md', fx.tmdId, 'Tree md']],
        removed: (fx) => [fx.tfileId, fx.tmdId],
    },
    {
        name: 'md + 添付（notesImportTreeItemsBatch — md が先）',
        msg: (fx) => ({ type: 'notesImportTreeItemsBatch', items: [{ kind: 'md', id: fx.tmdId }, { kind: 'file', id: fx.ufileId }], outFileId: fx.outId, targetNodeId: 'b', position: 'after' }),
        placed: (fx) => [['md', fx.tmdId, 'Tree md'], ['file', 'files/u.txt', 'U file']],
        removed: (fx) => [fx.tmdId, fx.ufileId],
    },
    {
        name: '添付 + キャンバス（notesImportTreeItemsBatch）',
        msg: (fx) => ({ type: 'notesImportTreeItemsBatch', items: [{ kind: 'file', id: fx.tfileId }, { kind: 'canvas', id: fx.boardId }], outFileId: fx.outId, targetNodeId: 'b', position: 'after' }),
        placed: (fx) => [['file', 'files/t.txt', 'T file'], ['canvas', fx.boardId, 'Board']],
        removed: (fx) => [fx.tfileId, fx.boardId],
    },
    {
        name: '添付 + md + キャンバス（notesImportTreeItemsBatch）',
        msg: (fx) => ({ type: 'notesImportTreeItemsBatch', items: [{ kind: 'file', id: fx.tfileId }, { kind: 'md', id: fx.tmdId }, { kind: 'canvas', id: fx.boardId }], outFileId: fx.outId, targetNodeId: 'b', position: 'after' }),
        placed: (fx) => [['file', 'files/t.txt', 'T file'], ['md', fx.tmdId, 'Tree md'], ['canvas', fx.boardId, 'Board']],
        removed: (fx) => [fx.tfileId, fx.tmdId, fx.boardId],
    },
    {
        name: '添付 2 件（notesImportTreeFileAtPositionBatch）',
        msg: (fx) => ({ type: 'notesImportTreeFileAtPositionBatch', ids: [fx.tfileId, fx.ufileId], outFileId: fx.outId, targetNodeId: 'b', position: 'after' }),
        placed: () => [['file', 'files/t.txt', 'T file'], ['file', 'files/u.txt', 'U file']],
        removed: (fx) => [fx.tfileId, fx.ufileId],
    },
    {
        name: 'md 2 件（notesImportMdIntoOutBatch — 同じ形の道）',
        msg: (fx) => ({ type: 'notesImportMdIntoOutBatch', mdFileIds: [fx.tmdId, fx.tmd2Id], targetOutId: fx.outId, targetNodeId: 'b', position: 'after' }),
        placed: (fx) => [['md', fx.tmdId, 'Tree md'], ['md', fx.tmd2Id, 'Tree md 2']],
        removed: (fx) => [fx.tmdId, fx.tmd2Id],
    },
    {
        name: 'ツリーの Cmd+X（md + 添付 + キャンバス）→ outliner の Cmd+V（pasteTreeClip）',
        msg: (fx) => ({
            type: 'pasteTreeClip',
            clip: { items: [{ kind: 'md', id: fx.tmdId, seq: 0 }, { kind: 'file', id: fx.ufileId, seq: 1 }, { kind: 'canvas', id: fx.boardId, seq: 2 }], isCut: true },
            target: { kind: 'outliner', outFileId: fx.outId, targetNodeId: 'b', position: 'after' },
        }),
        placed: (fx) => [['md', fx.tmdId, 'Tree md'], ['file', 'files/u.txt', 'U file'], ['canvas', fx.boardId, 'Board']],
        removed: (fx) => [fx.tmdId, fx.ufileId, fx.boardId],
    },
];

test.describe('CAA-AC-4 mixed-drop: host — ツリーの複数選択 → 開いている outliner は 1 本の dropFilesResult（.out は書かない）', () => {
    for (const c of HOST_CASES) {
        test(`CAA-AC-4 mixed-drop: ${c.name} — 1 本の dropFilesResult に選択順・updateData なし・ツリーから外れるのは入るものだけ`, async () => {
            const env = await bootHost();
            try {
                const { fx, h } = env;
                const before = fs.readFileSync(fx.outPath, 'utf8');
                await env.send(c.msg(fx));
                const dfr = dropResultsOf(h);
                expect(dfr, '1 回の操作 = 1 本の dropFilesResult（1 件ずつ送ると逆順・undo が件数分）').toHaveLength(1);
                expect(dfr[0]).toMatchObject({ targetNodeId: 'b', position: 'after' });
                expect(dfr[0].results.map(placedOf), '選択順').toEqual(c.placed(fx));
                expect(outUpdatesOf(h, fx.outPath), 'host が .out を書いて updateData を送らない（webview の model を disk の中身で置き換えない）').toEqual([]);
                expect(fs.readFileSync(fx.outPath, 'utf8'), '開いている .out は host が書かない（webview が入れて保存する）').toBe(before);
                const ids = ledgerIds(env.note);
                for (const id of c.removed(fx)) { expect(ids, `入るものはツリーから外れる: ${id}`).not.toContain(id); }
                expect(ids, '入らないもの（選んでいない・.out）は残る').toEqual(expect.arrayContaining([fx.outId, fx.out2Id, fx.linkId]));
                // 実体はそのまま（同じ note — 移動）
                expect(fs.existsSync(path.join(env.note, 'files', 't.txt'))).toBe(true);
                expect(fs.existsSync(path.join(env.note, 'files', 'u.txt'))).toBe(true);
                expect(fs.existsSync(path.join(env.note, fx.tmdId + '.md'))).toBe(true);
                expect(fs.existsSync(path.join(env.note, fx.boardId + '.canvas'))).toBe(true);
                expect(h.notices, '全部入る = 知らせなし').toEqual([]);
                await sleep(PAST_HOST_DEBOUNCE_MS);
                expect(fs.readFileSync(fx.outPath, 'utf8'), 'host の保存の待ちの後も host は書かない').toBe(before);
            } finally { env.dispose(); }
        });
    }

    test('CAA-AC-4 mixed-drop: ツリーの Cmd+C（md + 添付）→ outliner の Cmd+V — 写しが 1 本の dropFilesResult で選択順に入り、元はツリーに残る（写しはツリーに出ない）', async () => {
        const env = await bootHost();
        try {
            const { fx, h } = env;
            const beforeIds = ledgerIds(env.note);
            await env.send({
                type: 'pasteTreeClip',
                clip: { items: [{ kind: 'md', id: fx.tmdId, seq: 0 }, { kind: 'file', id: fx.ufileId, seq: 1 }], isCut: false },
                target: { kind: 'outliner', outFileId: fx.outId, targetNodeId: 'b', position: 'after' },
            });
            const dfr = dropResultsOf(h);
            expect(dfr).toHaveLength(1);
            const [md, file] = dfr[0].results;
            expect(dfr[0].results.map((r: any) => r.kind)).toEqual(['md', 'file']);
            expect(md.pageId, '写し = 新しい md').not.toBe(fx.tmdId);
            expect(fs.readFileSync(path.join(env.note, md.pageId + '.md'), 'utf8')).toContain('# Tree md');
            expect(file.filePath, '写し = 新しい添付').not.toBe('files/u.txt');
            expect(fs.readFileSync(path.join(env.note, file.filePath), 'utf8')).toBe('tree file U');
            expect(ledgerIds(env.note).sort(), '元はツリーに残り、写しはツリーに出ない（ノードの持ち物）').toEqual(beforeIds.slice().sort());
            expect(outUpdatesOf(h, fx.outPath)).toEqual([]);
        } finally { env.dispose(); }
    });

    test('CAA-AC-4 mixed-drop: 入れられないもの（フォルダ・実体の無い md・台帳に無い id）はツリーに残り、ほかは 1 本の dropFilesResult で入る（知らせは 1 回）', async () => {
        const env = await bootHost();
        try {
            const { fx, h } = env;
            fs.unlinkSync(path.join(env.note, fx.tmd2Id + '.md'));   // 台帳にはあるが実体が無い md
            await env.send({
                type: 'notesImportTreeItemsBatch',
                items: [{ kind: 'file', id: fx.tfileId }, { kind: 'folder', id: fx.linkId }, { kind: 'md', id: fx.tmd2Id }, { kind: 'file', id: 'no-such-item' }, { kind: 'canvas', id: fx.boardId }],
                outFileId: fx.outId, targetNodeId: 'b', position: 'after',
            });
            const dfr = dropResultsOf(h);
            expect(dfr).toHaveLength(1);
            expect(dfr[0].results.map(placedOf)).toEqual([['file', 'files/t.txt', 'T file'], ['canvas', fx.boardId, 'Board']]);
            const ids = ledgerIds(env.note);
            expect(ids).not.toContain(fx.tfileId);
            expect(ids).not.toContain(fx.boardId);
            expect(ids, 'フォルダはツリーに残る').toContain(fx.linkId);
            expect(ids, '入れられなかった md はツリーに残る').toContain(fx.tmd2Id);
            expect(h.notices, '集計の知らせは 1 回').toHaveLength(1);
        } finally { env.dispose(); }
    });

    test('CAA-AC-4 mixed-drop: 届け先の .out がもう開いていない（ほかのファイルへ切り替えた）なら、host がその .out へ同じ並びで書く（ほかのファイルの model に入れない）', async () => {
        const env = await bootHost();
        try {
            const { fx, h } = env;
            await env.send({ type: 'notesOpenFile', filePath: fx.out2Path });
            h.out.length = 0;
            await env.send({
                type: 'notesImportTreeItemsBatch',
                items: [{ kind: 'file', id: fx.tfileId }, { kind: 'md', id: fx.tmdId }, { kind: 'canvas', id: fx.boardId }],
                outFileId: fx.outId, targetNodeId: 'b', position: 'after',
            });
            expect(dropResultsOf(h), '開いていない .out の分を webview（いまは Other）へ送らない').toEqual([]);
            const d = outData(fx.outPath);
            expect(rootPlaced(d)).toEqual([['text', 'a', 'A'], ['text', 'b', 'B'], ['file', 'files/t.txt', 'T file'], ['md', fx.tmdId, 'Tree md'], ['canvas', fx.boardId, 'Board']]);
            expect(outData(fx.out2Path).rootIds, '開いている Other は触らない').toEqual(['x']);
            const ids = ledgerIds(env.note);
            for (const id of [fx.tfileId, fx.tmdId, fx.boardId]) { expect(ids).not.toContain(id); }
        } finally { env.dispose(); }
    });
});

// ═══════════════════════════════════════════════════════════════════════════
// UI の半分（本物の Notes の webview ⇄ 本物の NotesEditorProvider）
// ═══════════════════════════════════════════════════════════════════════════

const treeRow = (id: string) => '.file-panel-item[data-item-id="' + id + '"]';
const nodeText = (id: string) => '.outliner-node[data-id="' + id + '"] .outliner-text';
const ofType = (env: NotesEnv, type: string) => env.sent.filter((m) => m.type === type);

/** 送り手の dragstart の DataTransfer を受け手の dragover → drop に渡す（canvas-attachment-moves.spec.ts と同じ） */
async function dnd(page: Page, src: string, dst: string, ratio: number): Promise<{ prevented: boolean; error?: string }> {
    return page.evaluate(({ src, dst, ratio }) => {
        const s = document.querySelector(src) as HTMLElement | null;
        const d = document.querySelector(dst) as HTMLElement | null;
        if (!s || !d) { return { prevented: false, error: 'not found: ' + (!s ? src : dst) }; }
        const dt = new DataTransfer();
        s.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: dt }));
        const r = d.getBoundingClientRect();
        const x = r.left + r.width * 0.5;
        const y = r.top + r.height * ratio;
        d.dispatchEvent(new DragEvent('dragenter', { bubbles: true, cancelable: true, dataTransfer: dt, clientX: x, clientY: y }));
        d.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt, clientX: x, clientY: y }));
        const drop = new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt, clientX: x, clientY: y });
        d.dispatchEvent(drop);
        try { dt.dropEffect = 'copy'; } catch (e) { /* noop */ }
        s.dispatchEvent(new DragEvent('dragend', { bubbles: true, cancelable: true, dataTransfer: dt }));
        return { prevented: drop.defaultPrevented };
    }, { src, dst, ratio });
}

/** ツリーの行を Cmd(Ctrl)+クリックで選ぶ（開かない）。選んだ順 = 描画順（ツリーの選択は描画順にそろう） */
async function selectTreeRows(page: Page, ids: string[]): Promise<void> {
    for (const id of ids) {
        if (await page.locator(treeRow(id) + '.file-panel-selected').count() === 0) {
            await page.locator(treeRow(id)).click({ modifiers: [MOD as 'Meta' | 'Control'] });
        }
        await expect(page.locator(treeRow(id) + '.file-panel-selected')).toHaveCount(1);
    }
    await expect(page.locator('#notesFileList .file-panel-item.file-panel-selected')).toHaveCount(ids.length);
}

/** outliner の root の子の文字（画面の並び） */
async function screenRoots(page: Page): Promise<string[]> {
    return page.evaluate(() => Array.from(document.querySelectorAll('.outliner-tree .outliner-node'))
        .filter((el) => !(el.parentElement && el.parentElement.closest('.outliner-node')))
        .map((el) => ((el.querySelector('.outliner-text') as HTMLElement | null)?.textContent || '').trim()));
}

/** OS の clipboard（本物のキーで書いたもの）を本物の paste イベントで el に貼る */
async function pasteClipboardTo(page: Page, sel: string): Promise<void> {
    await page.evaluate(async (s) => {
        const data: Record<string, string> = {};
        for (const it of await navigator.clipboard.read()) {
            for (const t of ['text/plain', 'text/html']) {
                if (it.types.includes(t)) { data[t] = await (await it.getType(t)).text(); }
            }
        }
        const el = document.querySelector(s) as HTMLElement;
        el.focus();
        const dt = new DataTransfer();
        for (const k of Object.keys(data)) { dt.setData(k, data[k]); }
        el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
    }, sel);
}

/**
 * 入ったことの確かめ（画面・disk・台帳・host の保存の待ちの後）と、1 回の undo で入れたノードがまとめて消えること
 * @param expectRoots 画面の root の子の文字（並び）
 * @param expectDisk disk の root の子の印（並び）
 */
async function expectPlacedOnceAndUndoOnce(page: Page, env: NotesEnv, fx: Fx, expectRoots: string[], expectDisk: Placed[], removed: string[]): Promise<void> {
    await expect.poll(() => screenRoots(page), { message: '画面: 選択順に落とした所へ（消えない・逆順にならない）' }).toEqual(expectRoots);
    await expect.poll(async () => { await env.pump(); return rootPlaced(outData(fx.outPath)); }, { message: 'disk: 全部入る' }).toEqual(expectDisk);
    const ids = ledgerIds(env.note);
    for (const id of removed) { expect(ids, `ツリーから外れる: ${id}`).not.toContain(id); }
    for (const id of removed) { await expect(page.locator(treeRow(id)), `ツリーの行も消える: ${id}`).toHaveCount(0); }
    await sleep(PAST_HOST_DEBOUNCE_MS);
    await env.pump();
    expect(rootPlaced(outData(fx.outPath)), 'host の保存の待ちの後も全部残る').toEqual(expectDisk);
    expect(env.h.notices, '知らせは出ない（全部入る）').toEqual([]);
    // 1 回の undo で入れたノードがまとめて消える（入れる前の a / b だけ）
    await page.locator(nodeText('a')).click();
    await page.keyboard.press(`${MOD}+z`);
    await expect.poll(() => screenRoots(page), { message: '1 回の undo で落としたものがまとめて戻る' }).toEqual(['A', 'B']);
}

test.describe('CAA-AC-4 mixed-drop: UI — ツリーの複数選択を outliner のノードへ D&D・Cmd+X / Cmd+C → Cmd+V', () => {
    test.use({ viewport: { width: 1400, height: 900 } });

    const DND_CASES: Array<{ name: string; select: (fx: Fx) => string[]; batch: string; roots: string[]; disk: (fx: Fx) => Placed[]; removed: (fx: Fx) => string[] }> = [
        {
            name: '添付 + md（添付が上）',
            select: (fx) => [fx.tfileId, fx.tmdId], batch: 'notesImportTreeItemsBatch',
            roots: ['A', 'B', 'T file', 'Tree md'],
            disk: (fx) => [['text', 'a', 'A'], ['text', 'b', 'B'], ['file', 'files/t.txt', 'T file'], ['md', fx.tmdId, 'Tree md']],
            removed: (fx) => [fx.tfileId, fx.tmdId],
        },
        {
            name: 'md + 添付（md が上）',
            select: (fx) => [fx.tmdId, fx.ufileId], batch: 'notesImportTreeItemsBatch',
            roots: ['A', 'B', 'Tree md', 'U file'],
            disk: (fx) => [['text', 'a', 'A'], ['text', 'b', 'B'], ['md', fx.tmdId, 'Tree md'], ['file', 'files/u.txt', 'U file']],
            removed: (fx) => [fx.tmdId, fx.ufileId],
        },
        {
            name: '添付 + キャンバス',
            select: (fx) => [fx.tfileId, fx.boardId], batch: 'notesImportTreeItemsBatch',
            roots: ['A', 'B', 'T file', 'Board'],
            disk: (fx) => [['text', 'a', 'A'], ['text', 'b', 'B'], ['file', 'files/t.txt', 'T file'], ['canvas', fx.boardId, 'Board']],
            removed: (fx) => [fx.tfileId, fx.boardId],
        },
        {
            name: '添付 + md + キャンバス',
            select: (fx) => [fx.tfileId, fx.tmdId, fx.boardId], batch: 'notesImportTreeItemsBatch',
            roots: ['A', 'B', 'T file', 'Tree md', 'Board'],
            disk: (fx) => [['text', 'a', 'A'], ['text', 'b', 'B'], ['file', 'files/t.txt', 'T file'], ['md', fx.tmdId, 'Tree md'], ['canvas', fx.boardId, 'Board']],
            removed: (fx) => [fx.tfileId, fx.tmdId, fx.boardId],
        },
        {
            name: '添付 2 件',
            select: (fx) => [fx.tfileId, fx.ufileId], batch: 'notesImportTreeFileAtPositionBatch',
            roots: ['A', 'B', 'T file', 'U file'],
            disk: () => [['text', 'a', 'A'], ['text', 'b', 'B'], ['file', 'files/t.txt', 'T file'], ['file', 'files/u.txt', 'U file']],
            removed: (fx) => [fx.tfileId, fx.ufileId],
        },
    ];

    for (const c of DND_CASES) {
        test(`CAA-AC-4 mixed-drop: ${c.name}をノード b の下へ D&D — 選択順に全部入り（添付のノードが消えない）、ツリーから外れ、1 回の undo でまとめて戻る`, async ({ page }) => {
            let fx = {} as Fx;
            const env = await bootNotes(page, { setup: (note, NFM) => { fx = fixture(note, NFM); }, open: () => fx.outPath });
            try {
                const sel = c.select(fx);
                await selectTreeRows(page, sel);
                const r = await dnd(page, treeRow(sel[0]), nodeText('b'), 0.9);
                expect(r.error).toBeUndefined();
                expect(r.prevented, 'outliner が受けた').toBe(true);
                await env.pump();
                expect(ofType(env, c.batch), 'host への頼みは 1 回').toHaveLength(1);
                await expectPlacedOnceAndUndoOnce(page, env, fx, c.roots, c.disk(fx), c.removed(fx));
            } finally { env.dispose(); }
        });
    }

    test('CAA-AC-4 mixed-drop: マインドマップでも、添付 + md をノードへ D&D — 両方がノードの子に選択順で入る（outliner と同じ口）', async ({ page }) => {
        let fx = {} as Fx;
        const env = await bootNotes(page, { setup: (note, NFM) => { fx = fixture(note, NFM); }, open: () => fx.outPath });
        try {
            await page.evaluate(() => (window as any).Outliner.setViewMode('mindmap'));
            await expect(page.locator('.mindmap-node[data-node-id="b"]')).toBeVisible();
            await expect.poll(async () => { await env.pump(); return outData(fx.outPath).viewMode; }).toBe('mindmap');
            await selectTreeRows(page, [fx.tfileId, fx.tmdId]);
            const r = await dnd(page, treeRow(fx.tfileId), '.mindmap-node[data-node-id="b"] .mindmap-node-box', 0.5);
            expect(r.error).toBeUndefined();
            expect(r.prevented, 'mindmap が受けた').toBe(true);
            await env.pump();
            expect(ofType(env, 'notesImportTreeItemsBatch'), 'host への頼みは 1 回').toHaveLength(1);
            const kids = async (): Promise<Placed[]> => {
                await env.pump();
                const d = outData(fx.outPath);
                return (d.nodes.b.children || []).map((id: string) => d.nodes[id]).map((x: any) => (x.isPage ? ['md', x.pageId, x.text] : ['file', x.filePath, x.text]) as Placed);
            };
            await expect.poll(kids, { message: 'b の子に選択順（添付のノードが消えない）' }).toEqual([['file', 'files/t.txt', 'T file'], ['md', fx.tmdId, 'Tree md']]);
            await expect(page.locator('.mindmap-node', { hasText: 'T file' })).toHaveCount(1);
            await expect(page.locator('.mindmap-node', { hasText: 'Tree md' })).toHaveCount(1);
            await sleep(PAST_HOST_DEBOUNCE_MS);
            expect(await kids(), 'host の保存の待ちの後も残る').toEqual([['file', 'files/t.txt', 'T file'], ['md', fx.tmdId, 'Tree md']]);
            expect(ledgerIds(env.note)).not.toContain(fx.tfileId);
            expect(ledgerIds(env.note)).not.toContain(fx.tmdId);
        } finally { env.dispose(); }
    });

    for (const isCut of [true, false]) {
        test(`CAA-AC-4 mixed-drop: ツリーの ${isCut ? 'Cmd+X' : 'Cmd+C'}（md + 添付）→ outliner の Cmd+V — 選択順に全部入り（添付のノードが消えない）、1 回の undo でまとめて戻る`, async ({ page }) => {
            let fx = {} as Fx;
            const env = await bootNotes(page, { setup: (note, NFM) => { fx = fixture(note, NFM); }, open: () => fx.outPath });
            try {
                await selectTreeRows(page, [fx.tmdId, fx.ufileId]);
                await page.evaluate(() => (document.getElementById('notesFileList') as HTMLElement).focus());
                await page.keyboard.press(`${MOD}+${isCut ? 'x' : 'c'}`);
                await page.waitForTimeout(200);
                await page.locator(nodeText('b')).click();
                await pasteClipboardTo(page, nodeText('b'));
                await env.pump();
                const p = ofType(env, 'pasteTreeClip');
                expect(p, 'host への頼みは 1 回').toHaveLength(1);
                expect(p[0].clip).toMatchObject({ isCut });
                expect(p[0].target).toMatchObject({ kind: 'outliner', targetNodeId: 'b', position: 'after' });
                // copy の写しの添付は Duplicate と同じ名前（空いた名前の印が題にも付く — u-1.txt / U file-1）
                const fileTitle = isCut ? 'U file' : 'U file-1';
                await expect.poll(() => screenRoots(page), { message: '画面: 選択順' }).toEqual(['A', 'B', 'Tree md', fileTitle]);
                await expect.poll(async () => { await env.pump(); return rootPlaced(outData(fx.outPath)).map((x) => [x[0], x[2]]); }, { message: 'disk: 全部入る' })
                    .toEqual([['text', 'A'], ['text', 'B'], ['md', 'Tree md'], ['file', fileTitle]]);
                const d = outData(fx.outPath);
                const placed = rootPlaced(d).slice(2);
                if (isCut) {
                    expect(placed.map((x) => x[1])).toEqual([fx.tmdId, 'files/u.txt']);
                    expect(ledgerIds(env.note)).not.toContain(fx.tmdId);
                    expect(ledgerIds(env.note)).not.toContain(fx.ufileId);
                } else {
                    expect(placed[0][1], '写し = 新しい md').not.toBe(fx.tmdId);
                    expect(placed[1][1], '写し = 新しい添付').not.toBe('files/u.txt');
                    expect(fs.existsSync(path.join(env.note, placed[0][1] + '.md'))).toBe(true);
                    expect(fs.existsSync(path.join(env.note, placed[1][1]))).toBe(true);
                    expect(ledgerIds(env.note), 'copy は元をツリーに残す').toEqual(expect.arrayContaining([fx.tmdId, fx.ufileId]));
                    expect(ledgerIds(env.note), '写しはツリーに出ない').not.toContain(placed[0][1]);
                }
                await sleep(PAST_HOST_DEBOUNCE_MS);
                await env.pump();
                expect(rootPlaced(outData(fx.outPath)).length, 'host の保存の待ちの後も全部残る').toBe(4);
                expect(env.h.notices).toEqual([]);
                await page.locator(nodeText('a')).click();
                await page.keyboard.press(`${MOD}+z`);
                await expect.poll(() => screenRoots(page), { message: '1 回の undo で貼ったものがまとめて戻る' }).toEqual(['A', 'B']);
            } finally { env.dispose(); }
        });
    }

    test('CAA-AC-4 mixed-drop: 落とした所のノードが返事の前に無くなっていても、結果は root の末尾に入る（ツリーから外したものを失わない）', async ({ page }) => {
        let fx = {} as Fx;
        const env = await bootNotes(page, { setup: (note, NFM) => { fx = fixture(note, NFM); }, open: () => fx.outPath });
        try {
            await expect(page.locator(nodeText('b'))).toHaveText('B');
            // host が送る 1 本の dropFilesResult（落とした所 = もう無いノード）
            await page.evaluate(({ tmdId, boardId }) => {
                (window as any).__testApi.emitHostMessage({
                    type: 'dropFilesResult', targetNodeId: 'gone-node', position: 'after',
                    results: [
                        { kind: 'file', ok: true, title: 'T file', filePath: 'files/t.txt' },
                        { kind: 'md', ok: true, title: 'Tree md', pageId: tmdId },
                        { kind: 'canvas', ok: true, title: 'Board', canvasId: boardId },
                    ],
                });
            }, { tmdId: fx.tmdId, boardId: fx.boardId });
            await expect.poll(() => screenRoots(page), { message: 'root の末尾に選択順' }).toEqual(['A', 'B', 'T file', 'Tree md', 'Board']);
            await expect.poll(async () => { await env.pump(); return rootPlaced(outData(fx.outPath)); })
                .toEqual([['text', 'a', 'A'], ['text', 'b', 'B'], ['file', 'files/t.txt', 'T file'], ['md', fx.tmdId, 'Tree md'], ['canvas', fx.boardId, 'Board']]);
        } finally { env.dispose(); }
    });
});
