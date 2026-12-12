/**
 * canvas-as-attachment-flush.spec.ts — CAA-AC-4 flush（spec 20261208-1235-canvas-as-attachment のレビュー 2026-12-12 の指摘）:
 * outliner（.out）を編集した直後（保存の待ち = webview の syncData の 1 秒 + host の saveCurrentFile の 1 秒の間）に、host がその .out を
 * disk から読んで書き戻す D&D・貼り付け（取り込み・移動・ノードの後始末・翻訳の保存）をしても、直前の編集が消えない。
 *
 * - host の半分: 道ごとに、webview が直前に送った編集（syncData — host はまだ disk に書いていない）のすぐ後に頼みを送る。disk・webview への
 *   updateData のどちらにも、編集と取り込みの両方が残る（host の保存の待ちが過ぎた後も — 待っていた古い保存が取り込みを上書きしない）
 * - webview の半分: 本番の notes-host-bridge.js を vm で動かし、host が .out を disk から読む頼みはどれも、送る前に outliner の未送信の
 *   編集を送る（Outliner.flushSync → postMessage の順 — 同じ 1 本の postMessage の列なので host は編集を先に受ける）
 * - 通しの半分（UI）: 本物の outliner で打った直後（まだ送っていない）に、ツリーの md・キャンバス・md の絵のカードを outliner へ D&D・
 *   ツリーの Cmd+X → outliner の Cmd+V（本物の webview ⇄ 本物の NotesEditorProvider — test/utils/caa-harness.ts）
 *
 * 直す前に落ちることの確かめ（2026-12-12 に実施）: 直す前の src を /tmp/caa-flush-before/src に置き
 *   CAA_SRC=/tmp/caa-flush-before/src npx playwright test test/unit/canvas-as-attachment-flush.spec.ts
 * で host の半分・webview の半分・UI の半分が落ちる（UI の半分の webview は test:build:all が作った html。直す前の webview の bridge でも
 * 確かめるときは、直す前の test/build-standalone-notes.js で html を作り直す）
 */
import { test, expect, Page } from '@playwright/test';
import * as fs from 'fs';
import * as path from 'path';
import { makeProviderHost, bootNotes, cleanupTmp, tmp, sleep, SRC, MOD, SIDE_MD, ledger, outData, stickyCanvasText, NotesEnv } from '../utils/caa-harness';

test.afterAll(() => { cleanupTmp(); });

/** host の保存の待ち（NotesFileManager.SAVE_DEBOUNCE_MS = 1000）を過ぎるまで待つ時間 */
const PAST_HOST_DEBOUNCE_MS = 1300;
/** 直前の編集（ノード a の文字） */
const EDIT = 'A — edited just before the drop';

type Msg = Record<string, any>;

function n(id: string, text: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
    return Object.assign({ id, parentId: null, children: [], text, tags: [], isPage: false, pageId: null, collapsed: false, checked: null, subtext: '', images: [], filePath: null }, extra);
}

interface Fx {
    outId: string; outPath: string; out2Path: string;
    docId: string; docPath: string; tmdId: string; tmd2Id: string;
    boardId: string; tfileId: string; linkId: string; linkRoot: string; page1Path: string;
}

/**
 * note:
 * - ツリー: .out「Plan」（a / b / ページのノード pg = page1.md / キャンバスのノード cvn = nodecv.canvas / 📎 のノード fnode = files/n.txt）・
 *   .out「Other」（x）・md「Doc」（サブページ sub.md・📎 files/l.txt・キャンバス card.canvas）・md「Tree md」「Tree md 2」・
 *   キャンバス「Board」・添付「T file」（files/t.txt）・linkedfd（note の外のフォルダ）
 * - ページ page1.md は絵のカード [[Card 2]](card2.canvas) を持つ（サイドパネルの md → outliner の D&D）
 */
function fixture(note: string, NFM: any): Fx {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const CM = require(path.join(SRC, 'shared', 'canvas-model.js'));
    const fm = new NFM(note);
    fm.loadStructure();
    const linkRoot = tmp('caa-flush-linked-');
    const linkId: string = fm.registerFolderLink(linkRoot);
    const tfileId: string = fm.registerTreeFile('t.txt', 'T file', null, 0, Buffer.from('tree file'));
    const boardPath: string = fm.createCanvasFile('Board', null, null);
    const boardId = path.basename(boardPath, '.canvas');
    fs.writeFileSync(boardPath, stickyCanvasText(CM, boardId, 'Board', 'board sticky'));
    const tmd2Path: string = fm.createMarkdownFile('Tree md 2', null, null);
    const tmdPath: string = fm.createMarkdownFile('Tree md', null, null);
    const docPath: string = fm.createMarkdownFile('Doc', null, null);
    const out2Path: string = fm.createFile('Other', null, null);
    const outPath: string = fm.createFile('Plan', null, null);
    const od = JSON.parse(fs.readFileSync(outPath, 'utf8'));
    od.nodes = {
        a: n('a', 'A'), b: n('b', 'B'),
        pg: n('pg', 'Page 1', { isPage: true, pageId: 'page1' }),
        cvn: n('cvn', 'Node board', { canvasId: 'nodecv' }),
        fnode: n('fnode', 'n.txt', { filePath: 'files/n.txt' }),
    };
    od.rootIds = ['a', 'b', 'pg', 'cvn', 'fnode'];
    fs.writeFileSync(outPath, JSON.stringify(od, null, 2));
    const od2 = JSON.parse(fs.readFileSync(out2Path, 'utf8'));
    od2.nodes = { x: n('x', 'X') };
    od2.rootIds = ['x'];
    fs.writeFileSync(out2Path, JSON.stringify(od2, null, 2));
    fm.openFile(outPath);
    const page1Path: string = fm.getPageFilePath('page1');
    fs.writeFileSync(page1Path, '# Page 1\n\npage body\n\n[[Card 2]](card2.canvas)\n\nend\n');
    fs.writeFileSync(path.join(note, 'nodecv.canvas'), stickyCanvasText(CM, 'nodecv', 'Node board', 'node sticky'));
    fs.writeFileSync(path.join(note, 'card.canvas'), stickyCanvasText(CM, 'card', 'Card', 'card sticky'));
    fs.writeFileSync(path.join(note, 'card2.canvas'), stickyCanvasText(CM, 'card2', 'Card 2', 'card 2 sticky'));
    fs.writeFileSync(docPath, '# Doc\n\nfirst\n\n[[Sub]](sub.md)\n\n[📎 l.txt](files/l.txt)\n\n[[Card]](card.canvas)\n');
    fs.writeFileSync(path.join(note, 'sub.md'), '# Sub\n\nsub body\n');
    const filesDir: string = fm.getMdFilesDirPath();
    fs.mkdirSync(filesDir, { recursive: true });
    fs.writeFileSync(path.join(filesDir, 'n.txt'), 'node file');
    fs.writeFileSync(path.join(filesDir, 'l.txt'), 'md link file');
    return {
        outId: path.basename(outPath, '.out'), outPath, out2Path,
        docId: path.basename(docPath, '.md'), docPath,
        tmdId: path.basename(tmdPath, '.md'), tmd2Id: path.basename(tmd2Path, '.md'),
        boardId, tfileId, linkId, linkRoot, page1Path,
    };
}

const nodesOf = (d: any): any[] => Object.keys(d.nodes || {}).map((k) => d.nodes[k]);
const pageNode = (d: any, pageId: string): any => nodesOf(d).find((x) => x.isPage && x.pageId === pageId);
const canvasNode = (d: any, canvasId: string): any => nodesOf(d).find((x) => x.canvasId === canvasId);
const fileNode = (d: any, rel: string): any => nodesOf(d).find((x) => x.filePath === rel);
const ledgerItems = (note: string): any => ledger(note).items;

// ═══════════════════════════════════════════════════════════════════════════
// host の半分（本物の NotesEditorProvider — mock は vscode の API と webview の HTML だけ）
// ═══════════════════════════════════════════════════════════════════════════

interface HostEnv { note: string; fx: Fx; h: any; send: (m: Msg) => Promise<void>; dispose: () => void }

async function bootHost(): Promise<HostEnv> {
    const root = tmp('caa-flush-');
    const note = path.join(root, 'FlushNote');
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

/** host が webview へ送った、この .out の中身（updateData kind 'out' — 取り込みの反映）の最後のもの */
function lastOutUpdate(h: any, outPath: string): any {
    const ups = h.out.filter((m: Msg) => m && m.type === 'updateData' && m.kind !== 'md' && m.kind !== 'canvas' && m.data && m.outFileKey === outPath);
    return ups.length > 0 ? ups[ups.length - 1] : null;
}

interface HostCase {
    name: string;
    /** 直前の編集（webview の model）。既定 = ノード a の文字 */
    edit?: (d: any, fx: Fx, note: string) => void;
    /** 編集が残ったか（既定 = ノード a の文字） */
    kept?: (d: any) => void;
    msg: (fx: Fx) => Msg;
    /** 取り込み・移動ができたか（d = disk の .out） */
    effect: (d: any, fx: Fx, env: HostEnv) => void;
    /** 読むだけの道（.out を書き戻さない — webview へ updateData を送らない） */
    readOnly?: boolean;
    /**
     * 🔄 期待更新（CAA-AC-4 mixed-drop — 2026-12-13）: 開いている outliner へ何件も入れる道（ツリーの複数選択の D&D・ツリーの clipboard）は
     * host が .out を書かず、1 本の dropFilesResult で webview が入れる（webview の model はもう直前の編集を持っている — host が .out を読んで
     * 書き戻さないので、その道で編集が消えることは無い）。effect の代わりに、届けた結果（選択順）を見る。disk・host の保存の待ちの後は編集が残る
     * （取り込みは webview が入れて保存する — UI の半分・canvas-as-attachment-mixed-drop.spec.ts）
     */
    dropResult?: (results: any[], fx: Fx) => void;
}

const HOST_CASES: HostCase[] = [
    {
        name: 'ツリーの md → outliner のノードの後ろ（notesImportMdIntoOut — page node）',
        msg: (fx) => ({ type: 'notesImportMdIntoOut', mdFileId: fx.tmdId, targetOutId: fx.outId, targetNodeId: 'b', position: 'after' }),
        effect: (d, fx, env) => {
            const p = pageNode(d, fx.tmdId);
            expect(p, 'page node').toBeTruthy();
            expect(d.rootIds.indexOf(p.id)).toBe(d.rootIds.indexOf('b') + 1);
            expect(ledgerItems(env.note)[fx.tmdId], 'ツリーから外れる').toBeUndefined();
        },
    },
    {
        name: 'ツリーの md 2 件 → outliner（notesImportMdIntoOutBatch）',
        msg: (fx) => ({ type: 'notesImportMdIntoOutBatch', mdFileIds: [fx.tmdId, fx.tmd2Id], targetOutId: fx.outId, targetNodeId: 'b', position: 'after' }),
        // 🔄 期待更新（CAA-AC-4 mixed-drop）: 開いている .out は host が書かない（webview が 1 本の dropFilesResult で入れる）
        effect: (d, fx) => {
            expect(pageNode(d, fx.tmdId), 'host は開いている .out へ書かない').toBeFalsy();
            expect(pageNode(d, fx.tmd2Id), 'host は開いている .out へ書かない').toBeFalsy();
        },
        dropResult: (rs, fx) => { expect(rs.map((r) => [r.kind, r.pageId])).toEqual([['md', fx.tmdId], ['md', fx.tmd2Id]]); },
    },
    {
        name: 'ツリーのキャンバス → outliner（notesImportCanvasIntoOut — ノードのキャンバス）',
        msg: (fx) => ({ type: 'notesImportCanvasIntoOut', canvasId: fx.boardId, targetOutId: fx.outId, targetNodeId: 'b', position: 'after' }),
        effect: (d, fx, env) => {
            expect(canvasNode(d, fx.boardId), 'キャンバスのノード').toBeTruthy();
            expect(ledgerItems(env.note)[fx.boardId], 'ツリーから外れる').toBeUndefined();
        },
    },
    {
        name: 'ツリーの md + キャンバスの複数選択 → outliner（notesImportTreeItemsBatch）',
        msg: (fx) => ({ type: 'notesImportTreeItemsBatch', items: [{ kind: 'md', id: fx.tmdId }, { kind: 'canvas', id: fx.boardId }], outFileId: fx.outId, targetNodeId: 'b', position: 'after' }),
        // 🔄 期待更新（CAA-AC-4 mixed-drop）: 開いている .out は host が書かない（webview が 1 本の dropFilesResult で入れる）
        effect: (d, fx) => {
            expect(pageNode(d, fx.tmdId), 'host は開いている .out へ書かない').toBeFalsy();
            expect(canvasNode(d, fx.boardId), 'host は開いている .out へ書かない').toBeFalsy();
        },
        dropResult: (rs, fx) => { expect(rs.map((r) => [r.kind, r.pageId || r.canvasId])).toEqual([['md', fx.tmdId], ['canvas', fx.boardId]]); },
    },
    {
        name: 'ツリーの Cmd+X → outliner の Cmd+V（pasteTreeClip — 貼り付け）',
        msg: (fx) => ({ type: 'pasteTreeClip', clip: { items: [{ kind: 'md', id: fx.tmdId }, { kind: 'canvas', id: fx.boardId }], isCut: true }, target: { kind: 'outliner', outFileId: fx.outId, targetNodeId: 'b', position: 'after' } }),
        // 🔄 期待更新（CAA-AC-4 mixed-drop）: 開いている .out は host が書かない（webview が 1 本の dropFilesResult で入れる）
        effect: (d, fx) => {
            expect(pageNode(d, fx.tmdId), 'host は開いている .out へ書かない').toBeFalsy();
            expect(canvasNode(d, fx.boardId), 'host は開いている .out へ書かない').toBeFalsy();
        },
        dropResult: (rs, fx) => { expect(rs.map((r) => [r.kind, r.pageId || r.canvasId])).toEqual([['md', fx.tmdId], ['canvas', fx.boardId]]); },
    },
    {
        name: 'md のサブページのリンク → outliner（importMdSubpageIntoOut）',
        msg: (fx) => ({ type: 'importMdSubpageIntoOut', payload: { href: 'sub.md', sourceMdPath: fx.docPath, title: 'Sub' }, outFileId: fx.outId, targetNodeId: 'b', position: 'after' }),
        effect: (d, fx) => {
            expect(pageNode(d, 'sub'), 'page node').toBeTruthy();
            expect(fs.readFileSync(fx.docPath, 'utf8'), 'md から外れる').not.toContain('sub.md');
        },
    },
    {
        name: 'md のキャンバスの絵のカード → outliner（importMdSubpageIntoOut — md のキャンバス）',
        msg: (fx) => ({ type: 'importMdSubpageIntoOut', payload: { href: 'card.canvas', sourceMdPath: fx.docPath, title: 'Card' }, outFileId: fx.outId, targetNodeId: 'b', position: 'after' }),
        effect: (d, fx) => {
            expect(canvasNode(d, 'card'), 'キャンバスのノード').toBeTruthy();
            expect(fs.readFileSync(fx.docPath, 'utf8'), 'md から外れる').not.toContain('card.canvas');
        },
    },
    {
        name: 'ツリーの添付 → ツリーの .out の行（notesImportFileIntoOut — 開いている .out）',
        msg: (fx) => ({ type: 'notesImportFileIntoOut', dragItemId: fx.tfileId, targetOutId: fx.outId }),
        effect: (d) => { expect(fileNode(d, 'files/t.txt'), '📎 のノード').toBeTruthy(); },
    },
    {
        name: 'ツリーの md + 添付 → ツリーの .out の行（notesImportTreeItemsIntoOutItemBatch）',
        msg: (fx) => ({ type: 'notesImportTreeItemsIntoOutItemBatch', items: [{ kind: 'md', id: fx.tmd2Id }, { kind: 'file', id: fx.tfileId }], targetOutId: fx.outId }),
        effect: (d, fx) => {
            expect(pageNode(d, fx.tmd2Id)).toBeTruthy();
            expect(fileNode(d, 'files/t.txt')).toBeTruthy();
        },
    },
    {
        name: 'md のサブページのリンク → ツリーの .out の行（notesImportMdLinkIntoOutItem subpage）',
        msg: (fx) => ({ type: 'notesImportMdLinkIntoOutItem', payload: { href: 'sub.md', sourceMdPath: fx.docPath, title: 'Sub' }, kind: 'subpage', targetOutId: fx.outId }),
        effect: (d) => { expect(pageNode(d, 'sub')).toBeTruthy(); },
    },
    {
        name: 'md の 📎 → ツリーの .out の行（notesImportMdLinkIntoOutItem file）',
        msg: (fx) => ({ type: 'notesImportMdLinkIntoOutItem', payload: { href: 'files/l.txt', sourceMdPath: fx.docPath }, kind: 'file', targetOutId: fx.outId }),
        effect: (d) => { expect(fileNode(d, 'files/l.txt')).toBeTruthy(); },
    },
    {
        name: 'md のリンク 2 件 → ツリーの .out の行（importMdLinksIntoOutItemBatch）',
        msg: (fx) => ({ type: 'importMdLinksIntoOutItemBatch', payload: { sourceMdPath: fx.docPath, items: [{ kind: 'subpage', href: 'sub.md', title: 'Sub' }, { kind: 'file', href: 'files/l.txt' }] }, targetOutId: fx.outId }),
        effect: (d) => {
            expect(pageNode(d, 'sub')).toBeTruthy();
            expect(fileNode(d, 'files/l.txt')).toBeTruthy();
        },
    },
    {
        name: 'page node → ツリー（notesImportOutPageNodeAsMd — 元のノードを空にする）',
        msg: (fx) => ({ type: 'notesImportOutPageNodeAsMd', payload: { outFileKey: fx.outPath, nodeId: 'pg', pageId: 'page1', title: 'Page 1' }, parentId: null, index: 0 }),
        effect: (d, _fx, env) => {
            expect(d.nodes.pg.isPage, '元のノードからページが外れる').toBe(false);
            expect(ledgerItems(env.note).page1, 'ツリーの md').toBeTruthy();
        },
    },
    {
        name: 'ノードのキャンバス → ツリー（notesImportOutCanvasNodeToTree）',
        msg: (fx) => ({ type: 'notesImportOutCanvasNodeToTree', payload: { outFileKey: fx.outPath, nodeId: 'cvn', canvasId: 'nodecv', title: 'Node board' }, parentId: null, index: 0 }),
        effect: (d, _fx, env) => {
            expect(d.nodes.cvn.canvasId, '元のノードからキャンバスが外れる').toBeUndefined();
            expect(ledgerItems(env.note).nodecv, 'ツリーのキャンバス').toBeTruthy();
        },
    },
    {
        name: '直前に付けたキャンバス（まだ disk に無い canvasId）→ ツリー（notesImportOutCanvasNodeToTree — 古い .out を読むと何もしない）',
        edit: (d, _fx, note) => {
            d.nodes.a.text = EDIT;
            d.nodes.b.canvasId = 'freshcv';   // webview がノードに付けた（makeCanvas — host は実体だけ先に作る）
            // eslint-disable-next-line @typescript-eslint/no-var-requires
            const CM = require(path.join(SRC, 'shared', 'canvas-model.js'));
            fs.writeFileSync(path.join(note, 'freshcv.canvas'), stickyCanvasText(CM, 'freshcv', 'B', 'fresh sticky'));
        },
        msg: (fx) => ({ type: 'notesImportOutCanvasNodeToTree', payload: { outFileKey: fx.outPath, nodeId: 'b', canvasId: 'freshcv', title: 'B' }, parentId: null, index: 0 }),
        effect: (d, _fx, env) => {
            expect(ledgerItems(env.note).freshcv, 'ツリーのキャンバスになる').toBeTruthy();
            expect(d.nodes.b.canvasId, '元のノードから外れる').toBeUndefined();
        },
    },
    {
        name: 'page node → md editor（importOutPageNodeToMd）',
        msg: (fx) => ({ type: 'importOutPageNodeToMd', payload: { outFileKey: fx.outPath, nodeId: 'pg', pageId: 'page1', title: 'Page 1' }, sidePanelFilePath: fx.docPath }),
        effect: (d, _fx, env) => {
            expect(d.nodes.pg.isPage).toBe(false);
            expect(env.h.out.some((m: Msg) => m.type === 'insertSubpageLink'), 'md へリンクを入れる').toBe(true);
        },
    },
    {
        name: 'ノードのキャンバス → md editor（importOutCanvasNodeToMd）',
        msg: (fx) => ({ type: 'importOutCanvasNodeToMd', payload: { outFileKey: fx.outPath, nodeId: 'cvn', canvasId: 'nodecv' }, sidePanelFilePath: fx.docPath }),
        effect: (d) => { expect(d.nodes.cvn.canvasId).toBeUndefined(); },
    },
    {
        name: '📎 のノード → md editor（attachOutNodeFileToMd）',
        msg: (fx) => ({ type: 'attachOutNodeFileToMd', payload: { outFileKey: fx.outPath, nodeId: 'fnode' }, sidePanelFilePath: fx.docPath }),
        effect: (d) => { expect(d.nodes.fnode, '添付が外れた子なしのノードは消える').toBeUndefined(); },
    },
    {
        name: 'ノードの添付（複数の口）→ md editor（attachOutNodeAssetsToMd）',
        msg: (fx) => ({ type: 'attachOutNodeAssetsToMd', payload: { outFileKey: fx.outPath, nodeId: 'fnode', assets: [{ kind: 'file', filePath: 'files/n.txt' }] }, sidePanelFilePath: fx.docPath }),
        effect: (d) => { expect(d.nodes.fnode).toBeUndefined(); },
    },
    {
        name: '📎 のノード → ツリー（notesRegisterFileFromOutNode）',
        msg: (fx) => ({ type: 'notesRegisterFileFromOutNode', payload: { outFileKey: fx.outPath, nodeId: 'fnode' }, parentId: null, index: 0 }),
        effect: (d, _fx, env) => {
            expect(d.nodes.fnode).toBeUndefined();
            expect(Object.values(ledgerItems(env.note)).some((it: any) => it.ext === 'file' && it.filename === 'n.txt'), 'ツリーの添付').toBe(true);
        },
    },
    {
        name: 'ノードの添付 → ツリー（notesRegisterNodeAssets）',
        msg: (fx) => ({ type: 'notesRegisterNodeAssets', payload: { outFileKey: fx.outPath, nodeId: 'pg', assets: [{ kind: 'page', pageId: 'page1' }] }, parentId: null, index: 0 }),
        effect: (d, _fx, env) => {
            expect(d.nodes.pg && d.nodes.pg.isPage, 'ページはノードから外れる').toBeFalsy();
            expect(ledgerItems(env.note).page1).toBeTruthy();
        },
    },
    {
        name: 'ノードの添付 → ツリーの md の行（notesAttachOutNodeAssetsToMdItem）',
        msg: (fx) => ({ type: 'notesAttachOutNodeAssetsToMdItem', payload: { outFileKey: fx.outPath, nodeId: 'fnode', assets: [] }, targetMdId: fx.docId }),
        effect: (d, fx) => {
            expect(d.nodes.fnode).toBeUndefined();
            expect(fs.readFileSync(fx.docPath, 'utf8')).toContain('files/n.txt');
        },
    },
    {
        name: 'ノード → ほかの .out（notesMoveOutNodeSubtreeIntoOut — 元の .out から外す）',
        msg: (fx) => ({ type: 'notesMoveOutNodeSubtreeIntoOut', payload: { outFileKey: fx.outPath, nodeId: 'b' }, targetOutFilePath: fx.out2Path }),
        effect: (d, fx) => {
            expect(d.nodes.b, '元の .out から外れる').toBeUndefined();
            expect(nodesOf(outData(fx.out2Path)).some((x) => x.text === 'B'), 'ほかの .out に入る').toBe(true);
        },
    },
    {
        name: '翻訳の保存 → page node の子（saveTranslationToOutlinerNode）',
        msg: (fx) => ({ type: 'saveTranslationToOutlinerNode', sidePanelFilePath: fx.page1Path, translatedMarkdown: '# Page 1 (ja)\n\n訳\n', h1Title: 'Page 1 (ja)', sourceLang: 'en', targetLang: 'ja' }),
        effect: (d) => {
            const kids = (d.nodes.pg.children || []).map((id: string) => d.nodes[id]);
            expect(kids.some((k: any) => k && k.isPage && k.text === 'Page 1 (ja)'), '訳のページのノード').toBe(true);
        },
    },
    {
        name: 'ノード → linkedfd（sendOutNodesToFolderLinkFromDrop — 読むだけ。直前に変えた名前で書き出す）',
        edit: (d) => { d.nodes.fnode.text = 'renamed.txt'; },
        kept: (d) => { expect(d.nodes.fnode.text).toBe('renamed.txt'); },
        msg: (fx) => ({ type: 'sendOutNodesToFolderLinkFromDrop', payload: { outFileKey: fx.outPath, nodeId: 'fnode' }, folderLinkId: fx.linkId, dstDirRelPath: '' }),
        effect: (_d, fx) => {
            expect(fs.readdirSync(fx.linkRoot), '直前の名前で書き出す（古い .out の名前で書かない）').toEqual(['renamed.txt']);
        },
        readOnly: true,
    },
];

test.describe('CAA-AC-4 flush: host — 保存待ちの .out を先に disk へ書き出してから読む（disk から読んで書き戻す道すべて）', () => {
    for (const c of HOST_CASES) {
        test(`CAA-AC-4 flush: 直前の編集の直後の ${c.name} — 編集も取り込みも残る（disk・updateData・host の保存の待ちの後）`, async () => {
            const env = await bootHost();
            try {
                const { fx, h } = env;
                await env.send({ type: 'notesOpenFile', filePath: fx.outPath });
                const opened = lastOutUpdate(h, fx.outPath);
                expect(opened, '.out を開いた').toBeTruthy();
                const fileChangeId = opened.fileChangeId;
                // webview の直前の編集（webview は頼みの前にこれを送る — notes-host-bridge.js の flushOutlinerSync）。host は 1 秒待ってから書く
                const ours = outData(fx.outPath);
                (c.edit || ((d: any) => { d.nodes.a.text = EDIT; }))(ours, fx, env.note);
                await env.send({ type: 'syncData', content: JSON.stringify(ours, null, 2), fileChangeId });
                expect(outData(fx.outPath).nodes.a.text, 'まだ disk に書いていない（保存の待ちの中）').toBe('A');
                h.out.length = 0;

                await env.send(c.msg(fx));

                const kept = c.kept || ((d: any) => { expect(d.nodes.a.text, '直前の編集が残る').toBe(EDIT); });
                const disk = outData(fx.outPath);
                kept(disk);
                c.effect(disk, fx, env);
                if (c.dropResult) {
                    // 🔄 期待更新（CAA-AC-4 mixed-drop）: 取り込みは 1 本の dropFilesResult（webview が入れる）— host は .out を書かず updateData も送らない
                    expect(lastOutUpdate(h, fx.outPath), 'webview の model を disk の中身で置き換えない').toBeNull();
                    const dfr = h.out.filter((m: Msg) => m && m.type === 'dropFilesResult');
                    expect(dfr, '取り込みは 1 本の dropFilesResult').toHaveLength(1);
                    c.dropResult(dfr[0].results, fx);
                } else if (!c.readOnly) {
                    const up = lastOutUpdate(h, fx.outPath);
                    expect(up, 'webview へ取り込みを反映する').toBeTruthy();
                    kept(up.data);
                    c.effect(up.data, fx, env);
                }
                // host の保存の待ちが過ぎても、待っていた古い保存（取り込みの無い中身）で上書きしない
                await sleep(PAST_HOST_DEBOUNCE_MS);
                const later = outData(fx.outPath);
                kept(later);
                c.effect(later, fx, env);
            } finally { env.dispose(); }
        });
    }
});

// ═══════════════════════════════════════════════════════════════════════════
// webview の半分（本番の notes-host-bridge.js — vm で動かす）
// ═══════════════════════════════════════════════════════════════════════════

/** [bridge, メソッド, 引数, 送る type] — host がその .out を disk から読む頼み（取り込み・移動・後始末・翻訳の保存・linkedfd への書き出し） */
const BRIDGE_CALLS: Array<[string, string, unknown[], string]> = [
    ['notesHostBridge', 'notesImportMdIntoOut', ['md1', 'o1', 'a', 'after'], 'notesImportMdIntoOut'],
    ['notesHostBridge', 'notesImportMdIntoOutBatch', [['md1', 'md2'], 'o1', 'a', 'after'], 'notesImportMdIntoOutBatch'],
    ['notesHostBridge', 'notesImportCanvasIntoOut', ['cv1', 'o1', 'a', 'after'], 'notesImportCanvasIntoOut'],
    ['notesHostBridge', 'notesImportTreeItemsBatch', [[{ kind: 'md', id: 'md1' }, { kind: 'canvas', id: 'cv1' }], 'o1', 'a', 'after'], 'notesImportTreeItemsBatch'],
    ['notesHostBridge', 'pasteTreeClip', [{ items: [{ kind: 'md', id: 'md1' }], isCut: true }, { kind: 'outliner', outFileId: 'o1', targetNodeId: 'a', position: 'after' }], 'pasteTreeClip'],
    ['notesHostBridge', 'importMdSubpageIntoOut', [{ href: 'sub.md', sourceMdPath: '/n/doc.md' }, 'o1', 'a', 'after'], 'importMdSubpageIntoOut'],
    ['notesHostBridge', 'notesImportFileIntoOut', ['f1', 'o1'], 'notesImportFileIntoOut'],
    ['notesHostBridge', 'notesImportTreeItemsIntoOutItemBatch', [[{ kind: 'md', id: 'md1' }], 'o1'], 'notesImportTreeItemsIntoOutItemBatch'],
    ['notesHostBridge', 'notesImportMdLinkIntoOutItem', [{ href: 'sub.md', sourceMdPath: '/n/doc.md' }, 'subpage', 'o1'], 'notesImportMdLinkIntoOutItem'],
    ['notesHostBridge', 'importMdLinksIntoOutItemBatch', [{ sourceMdPath: '/n/doc.md', items: [] }, 'o1'], 'importMdLinksIntoOutItemBatch'],
    ['notesHostBridge', 'notesImportOutPageNodeAsMd', [{ outFileKey: '/n/o1.out', nodeId: 'pg', pageId: 'p1' }, null, 0], 'notesImportOutPageNodeAsMd'],
    ['notesHostBridge', 'notesImportOutCanvasNodeToTree', [{ outFileKey: '/n/o1.out', nodeId: 'cvn' }, null, 0], 'notesImportOutCanvasNodeToTree'],
    ['notesHostBridge', 'notesRegisterFileFromOutNode', [{ outFileKey: '/n/o1.out', nodeId: 'fnode' }, null, 0], 'notesRegisterFileFromOutNode'],
    ['notesHostBridge', 'notesRegisterNodeAssets', [{ outFileKey: '/n/o1.out', nodeId: 'pg', assets: [] }, null, 0], 'notesRegisterNodeAssets'],
    ['notesHostBridge', 'notesAttachOutNodeAssetsToMdItem', [{ outFileKey: '/n/o1.out', nodeId: 'fnode', assets: [] }, 'md1'], 'notesAttachOutNodeAssetsToMdItem'],
    ['notesHostBridge', 'notesMoveOutNodeSubtreeIntoOut', [{ outFileKey: '/n/o1.out', nodeId: 'b' }, '/n/o2.out'], 'notesMoveOutNodeSubtreeIntoOut'],
    ['notesHostBridge', 'sendOutNodesToFolderLinkFromDrop', [{ outFileKey: '/n/o1.out', nodeId: 'b' }, 'link1', ''], 'sendOutNodesToFolderLinkFromDrop'],
    ['outlinerHostBridge', 'saveTranslationToOutlinerNode', ['/n/p1.md', '# P', 'P', 'en', 'ja'], 'saveTranslationToOutlinerNode'],
];
for (const block of ['outlinerHostBridge', 'notesMarkdownHostBridge']) {
    for (const m of ['attachOutNodeFileToMd', 'importOutPageNodeToMd', 'attachOutNodeAssetsToMd', 'importOutCanvasNodeToMd']) {
        BRIDGE_CALLS.push([block, m, [{ outFileKey: '/n/o1.out', nodeId: 'pg', pageId: 'p1' }, null], m]);
    }
}

test('CAA-AC-4 flush: webview — host が .out を disk から読む頼みは、どれも送る前に outliner の未送信の編集を送る（本番の notes-host-bridge.js）', () => {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const vm = require('vm');
    const log: string[] = [];
    const win: any = {
        addEventListener: () => { /* noop */ },
        Outliner: { flushSync: () => { log.push('flush'); } },
    };
    const ctx: any = { window: win, document: { addEventListener: () => { /* noop */ } }, acquireVsCodeApi: () => ({ postMessage: (m: any) => { log.push('post:' + m.type); } }), console };
    vm.createContext(ctx);
    // 本番と同じ順に読む（共通のメソッド → Notes の bridge）
    vm.runInContext(fs.readFileSync(path.join(SRC, 'shared', 'sidepanel-bridge-methods.js'), 'utf8'), ctx);
    vm.runInContext(fs.readFileSync(path.join(SRC, 'shared', 'notes-host-bridge.js'), 'utf8'), ctx);
    const missing: string[] = [];
    for (const [block, name, args, type] of BRIDGE_CALLS) {
        log.length = 0;
        expect(typeof win[block][name], `${block}.${name} が無い`).toBe('function');
        win[block][name](...args);
        if (JSON.stringify(log) !== JSON.stringify(['flush', 'post:' + type])) { missing.push(`${block}.${name} → ${JSON.stringify(log)}`); }
    }
    expect(missing, '送る前に flush しない頼み（host は 1 操作前の .out を読み、直前の編集を消す）').toEqual([]);
    // ツリーの clipboard を md・ツリー・キャンバスへ貼るときは .out を読まない（outliner の保存を急がせない）
    log.length = 0;
    win.notesHostBridge.pasteTreeClip({ items: [], isCut: false }, { kind: 'md', sidePanelFilePath: '/n/doc.md' });
    expect(log).toEqual(['post:pasteTreeClip']);
});

// ═══════════════════════════════════════════════════════════════════════════
// 通しの半分（UI — 本物の outliner で打った直後の D&D・貼り付け）
// ═══════════════════════════════════════════════════════════════════════════

const TYPED = ' typed just before';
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

/** ノード a に本物のキーで打つ。打った直後 = まだ host へ送っていない（webview の保存の待ちの中）ことも確かめる */
async function typeIntoA(page: Page, fx: Fx): Promise<void> {
    await page.locator(nodeText('a')).click();
    await page.keyboard.press('End');
    await page.keyboard.type(TYPED);
    const sent = await page.evaluate((t) => (window as any).__testApi.messages.some((m: any) => m && m.type === 'syncData' && String(m.content || '').indexOf(t) >= 0), TYPED);
    expect(sent, '打った直後はまだ送っていない（保存の待ちの中で D&D・貼り付けをする）').toBe(false);
    expect(outData(fx.outPath).nodes.a.text).toBe('A');
}

/** 打った文字と取り込んだノードが、画面・disk の両方に残る（host の保存の待ちが過ぎた後も） */
async function expectTypedAndImported(page: Page, env: NotesEnv, fx: Fx, imported: (d: any) => any, importedText: string): Promise<void> {
    await expect(page.locator(nodeText('a')), '画面: 打った文字が残る').toHaveText('A' + TYPED);
    await expect(page.locator('.outliner-node .outliner-text', { hasText: new RegExp('^' + importedText + '$') }), '画面: 取り込んだノード').toHaveCount(1);
    await expect.poll(async () => { await env.pump(); return outData(fx.outPath).nodes.a.text; }, { message: 'disk: 打った文字が残る' }).toBe('A' + TYPED);
    // 🔄 期待更新（CAA-AC-4 mixed-drop — 2026-12-13）: ツリーの clipboard → outliner は 1 本の dropFilesResult で webview が入れて保存する
    // （host は .out を書かない — disk には webview の保存・host の保存の待ちの後に入る）ので、待って見る
    await expect.poll(async () => { await env.pump(); return !!imported(outData(fx.outPath)); }, { message: 'disk: 取り込んだノード' }).toBe(true);
    await sleep(PAST_HOST_DEBOUNCE_MS);
    await env.pump();
    expect(outData(fx.outPath).nodes.a.text, 'host の保存の待ちの後も打った文字が残る').toBe('A' + TYPED);
    expect(imported(outData(fx.outPath)), 'host の保存の待ちの後も取り込んだノードが残る').toBeTruthy();
    await expect(page.locator(nodeText('a'))).toHaveText('A' + TYPED);
}

test.describe('CAA-AC-4 flush: UI — outliner で打った直後の D&D・貼り付けで、打った文字が消えない', () => {
    test.use({ viewport: { width: 1400, height: 900 } });

    test('CAA-AC-4 flush: 打った直後にツリーの md を outliner へ D&D（page node）— 打った文字と page node の両方が残る', async ({ page }) => {
        let fx = {} as Fx;
        const env = await bootNotes(page, { setup: (note, NFM) => { fx = fixture(note, NFM); }, open: () => fx.outPath });
        try {
            await typeIntoA(page, fx);
            const r = await dnd(page, treeRow(fx.tmdId), nodeText('b'), 0.9);
            expect(r.error).toBeUndefined();
            expect(r.prevented, 'outliner が受けた').toBe(true);
            await env.pump();
            expect(ofType(env, 'notesImportMdIntoOut'), 'host への頼みは 1 回').toHaveLength(1);
            await expectTypedAndImported(page, env, fx, (d) => pageNode(d, fx.tmdId), 'Tree md');
        } finally { env.dispose(); }
    });

    test('CAA-AC-4 flush: 打った直後にツリーのキャンバスを outliner へ D&D（ノードのキャンバス）— 打った文字とキャンバスのノードの両方が残る', async ({ page }) => {
        let fx = {} as Fx;
        const env = await bootNotes(page, { setup: (note, NFM) => { fx = fixture(note, NFM); }, open: () => fx.outPath });
        try {
            await typeIntoA(page, fx);
            const r = await dnd(page, treeRow(fx.boardId), nodeText('b'), 0.9);
            expect(r.error).toBeUndefined();
            expect(r.prevented, 'outliner が受けた').toBe(true);
            await env.pump();
            expect(ofType(env, 'notesImportCanvasIntoOut'), 'host への頼みは 1 回').toHaveLength(1);
            await expectTypedAndImported(page, env, fx, (d) => canvasNode(d, fx.boardId), 'Board');
        } finally { env.dispose(); }
    });

    test('CAA-AC-4 flush: 打った直後にサイドパネルの md の絵のカードを outliner へ D&D — 打った文字とキャンバスのノードの両方が残る', async ({ page }) => {
        let fx = {} as Fx;
        const env = await bootNotes(page, { setup: (note, NFM) => { fx = fixture(note, NFM); }, open: () => fx.outPath });
        try {
            await page.locator('.outliner-node[data-id="pg"] .outliner-page-icon').click();
            await env.pump();
            await expect(page.locator(SIDE_MD)).toContainText('page body');
            const card = SIDE_MD + ' a.md-canvas-embed[data-markdown-path="card2.canvas"]';
            await expect(page.locator(card)).toHaveCount(1);
            await typeIntoA(page, fx);
            const r = await dnd(page, card, nodeText('b'), 0.9);
            expect(r.error).toBeUndefined();
            await env.pump();
            expect(ofType(env, 'importMdSubpageIntoOut'), 'host への頼みは 1 回').toHaveLength(1);
            await expectTypedAndImported(page, env, fx, (d) => canvasNode(d, 'card2'), 'Card 2');
            await expect.poll(async () => { await env.pump(); return fs.readFileSync(fx.page1Path, 'utf8'); }, { message: 'md から外れる（移動）' }).not.toContain('card2.canvas');
        } finally { env.dispose(); }
    });

    test('CAA-AC-4 flush: ツリーの Cmd+X のあと outliner で打った直後に Cmd+V — 打った文字と貼った page node の両方が残る', async ({ page }) => {
        let fx = {} as Fx;
        const env = await bootNotes(page, { setup: (note, NFM) => { fx = fixture(note, NFM); }, open: () => fx.outPath });
        try {
            await page.locator(treeRow(fx.tmdId)).click({ modifiers: [MOD as 'Meta' | 'Control'] });
            await expect(page.locator(treeRow(fx.tmdId) + '.file-panel-selected')).toHaveCount(1);
            await page.evaluate(() => (document.getElementById('notesFileList') as HTMLElement).focus());
            await page.keyboard.press(`${MOD}+x`);
            await page.waitForTimeout(200);
            await typeIntoA(page, fx);
            // OS の clipboard（ツリーの Cmd+X が書いたもの）を本物の paste イベントでノード a に貼る
            await page.evaluate(async (sel) => {
                const data: Record<string, string> = {};
                for (const it of await navigator.clipboard.read()) {
                    for (const t of ['text/plain', 'text/html']) {
                        if (it.types.includes(t)) { data[t] = await (await it.getType(t)).text(); }
                    }
                }
                const el = document.querySelector(sel) as HTMLElement;
                const dt = new DataTransfer();
                for (const k of Object.keys(data)) { dt.setData(k, data[k]); }
                el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
            }, nodeText('a'));
            await env.pump();
            const p = ofType(env, 'pasteTreeClip');
            expect(p, 'host への頼みは 1 回').toHaveLength(1);
            expect(p[0].clip).toMatchObject({ isCut: true });
            expect(p[0].target).toMatchObject({ kind: 'outliner', targetNodeId: 'a', position: 'after' });
            await expectTypedAndImported(page, env, fx, (d) => pageNode(d, fx.tmdId), 'Tree md');
            expect(ledgerItems(env.note)[fx.tmdId], 'cut はツリーから外す').toBeUndefined();
        } finally { env.dispose(); }
    });
});
