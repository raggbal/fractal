/**
 * notes-ops-core — Notes の fs 操作の正典（拡張機能と MCP が同じ関数を呼ぶ）。
 *
 * spec 20261027-1700-mcp-full-ops D1 / ADR-0012:
 *   notesEditorProvider.ts / notes-message-handler.ts のクロージャの中にあった fs ロジックを
 *   DI 付き（fileManager 等を引数で受ける）の純関数としてここへ切り出した。
 *   拡張機能（provider / handler）はこの関数を呼んでから webview への通知だけを行い、
 *   MCP（agent-capability/plugin/server/server.mjs）は同じ関数を呼んで JSON を返す。
 *
 * このファイルは vscode に依存しない（import しない）。vscode・webview に依存する処理
 * （postMessage / showErrorMessage / openFile による UI 反映）は呼び出し側に残す。
 */
import * as fs from 'fs';
import * as path from 'path';
import * as crypto from 'crypto';
import { NotesFileManager } from './notes-file-manager';
import { resolvePagesDir, resolveImagesDir, resolveFilesDir } from './flat-layout';
import { safeResolveUnderDir } from './path-safety';
import { extractFirstH1, setFirstH1, writeFileIfChanged } from './md-h1-utils';
import { resolveSubpageTitle } from './md-subpage-utils';
import { importMdFiles } from './markdown-import';
import { moveSubtreeToOtherOut, collectSubtreeIds, OutDoc, OutNode } from './out-node-move';
import { handlePageAssets, copyImageAssets, handleFileAsset, extractAllAssetRefs } from './paste-asset-handler';
import type { HtmlAssetOutcome } from './paste-asset-handler';
// spec 20261208-1235-canvas-as-attachment: md・ノードのキャンバスの正典
import { nodeCanvasIdOf, readCanvasTitle, carryNodeCanvas } from './canvas-attachment';

// ─────────────────────────────────────────────────────────────────────────────
// host が .out を disk から読んで書き戻す道の読み込みの正典
// ─────────────────────────────────────────────────────────────────────────────

/**
 * CAA-AC-4 flush（spec 20261208-1235-canvas-as-attachment のレビュー 2026-12-12）: host が .out を disk から読んで書き戻す道
 * （D&D・貼り付けの取り込み・移動・ノードの後始末・翻訳の保存）の読み込みの正典。開いている .out の保存待ち
 * （NotesFileManager.saveCurrentFile の 1 秒の debounce）を先に disk へ書き出してから読む — 正典の flush（S3 の同期 runS3Operation・
 * 別の note への移動と同じ fileManager.flushSave）。書き出さずに読むと、直前の編集の無い中身に取り込んで書き戻し、続く openFile が
 * それを基準にして待っていた保存（編集だけ・取り込み無し）がそのまま上書きし、webview の updateData も編集の無い中身で置き換える。
 * webview の未送信の編集は、頼む前に notes-host-bridge.js が flushOutlinerSync で送り終えている（同じ postMessage の列 — host は先に受ける）。
 * MCP（保存待ちを持たない NotesFileManager）からは何もしない flush になる
 */
export function readOutForRewrite(fileManager: NotesFileManager, outPath: string): any {
    fileManager.flushSave();
    return JSON.parse(fs.readFileSync(outPath, 'utf8'));
}

// ─────────────────────────────────────────────────────────────────────────────
// 小さな書式・位置の正典
// ─────────────────────────────────────────────────────────────────────────────

/**
 * §4y: files/ 添付を markdown リンクにする際の書式生成（旧 notes-message-handler.ts の buildFileLinkMarkdown）。
 * title（alt スロット）の label 終端衝突文字 `]`→`］` + 改行→空白。`[` は parser 上無害なので保持。
 * relPath（url スロット）は呼び出し側で sanitize 済み filename から組んだ相対パスを渡す。
 * UI の Cleanup（cleanup-core → markdown-link-parser.extractMarkdownFileLinks）は `[📎 ...](...)` だけを
 * 添付の参照として数えるため、md に添付を書く経路は必ずこの関数を通す（MCP も同じ）。
 */
export function buildFileLinkMarkdown(title: string, relPath: string): string {
    // spec 20261216-0102-mcp-remaining-parity（見直し 3 回目 b の 4）: 書式は正典 markdown-link-parser.fileLinkMarkdown（md の editor の Duplicate も同じ — 写さない）
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    return (require('./markdown-link-parser') as { fileLinkMarkdown(n: string, p: string): string }).fileLinkMarkdown(String(title || ''), relPath);
}

/**
 * FR-TF-14 (§4i(3) 2026-08-10): .out データへ新規 node を drop 位置（before/after/child）で挿入する
 * pure seam。targetNodeId が無い / position が不明なら従来どおり rootIds 先頭 unshift（後方互換）。
 * notesImportMdIntoOut（page node）が使用。node は呼び出し側が outData.nodes に登録済みであること。
 * （旧 notes-message-handler.ts の insertNodeAtDropPosition。handler は re-export する）
 */
export function insertNodeAtDropPosition(
    outData: { nodes: Record<string, any>; rootIds: string[] },
    newNodeId: string,
    targetNodeId: string | null | undefined,
    position: string | null | undefined
): void {
    const newNode = outData.nodes[newNodeId];
    const target = targetNodeId ? outData.nodes[targetNodeId] : null;
    if (target && position === 'child') {
        newNode.parentId = target.id;
        target.children = target.children || [];
        target.children.unshift(newNodeId);
        return;
    }
    if (target && (position === 'before' || position === 'after')) {
        newNode.parentId = target.parentId || null;
        const siblings: string[] = target.parentId && outData.nodes[target.parentId]
            ? (outData.nodes[target.parentId].children = outData.nodes[target.parentId].children || [])
            : outData.rootIds;
        const ti = siblings.indexOf(targetNodeId as string);
        const at = ti === -1 ? siblings.length : (position === 'before' ? ti : ti + 1);
        siblings.splice(at, 0, newNodeId);
        return;
    }
    outData.rootIds.unshift(newNodeId);
}

// ─────────────────────────────────────────────────────────────────────────────
// page md の作成・H1 同期（旧 notes-message-handler.ts の makePage / syncNodeTextToPageH1 case）
// ─────────────────────────────────────────────────────────────────────────────

/**
 * ページ化（makePage）で page md を作る。`<pagesDir>/<pageId>.md` に `# title\n` を書く。
 * webview は node.isPage / pageId をモデルで立ててから host に依頼する（outliner.js makePage）。
 * @returns 書いた page md の絶対パス
 */
export function createPageMdFile(pagesDir: string, pageId: string, title: string): string {
    if (!fs.existsSync(pagesDir)) { fs.mkdirSync(pagesDir, { recursive: true }); }
    const pagePath = path.join(pagesDir, `${pageId}.md`);
    fs.writeFileSync(pagePath, `# ${title}\n`, 'utf8');
    return pagePath;
}

/**
 * page node の text → page md の H1 に渡す文字列（outliner.js syncPageH1FromNodeText / makePage と同じ規則）。
 * H1 は 1 行しか表せないので先頭行だけを trim して使う。空なら null（同期しない）。
 */
export function pageH1TextFromNodeText(text: string): string | null {
    const first = String(text || '').split('\n')[0].trim();
    return first ? first : null;
}

/**
 * FR-TH-04: page node の text 確定 → 添付 page md の先頭 H1 を text に同期する（冪等・byte skip）。
 * @returns 書き換えたら true
 */
export function syncPageH1FromNodeText(pagePath: string | null | undefined, text: string): boolean {
    if (!pagePath || !fs.existsSync(pagePath)) { return false; }
    const body = fs.readFileSync(pagePath, 'utf8');
    return writeFileIfChanged(pagePath, setFirstH1(body, text));
}

// ─────────────────────────────────────────────────────────────────────────────
// md item → .out の page node（旧 notesEditorProvider.ts notesImportMdIntoOut の fs 部分）
// ─────────────────────────────────────────────────────────────────────────────

export interface ImportMdIntoOutResult {
    outFilePath: string;
    outData: any;
    newNodeId: string;
    pageId: string;
    title: string;
}

/**
 * Notes 内の md item を .out の page node にする（v0.207.77 D&D Feature A の fs 部分）。
 * 1. .out の pageDir を正典 resolvePagesDir で解決
 * 2. md が pagesDir にあればそのまま参照（pageId = ファイル名 stem）、無ければ import コピー
 * 3. page node を drop 位置（targetNodeId/position。無ければ root 先頭）に追加して .out を保存
 * 4. md item を outline.note からだけ外す（物理 md は page として使い続ける）
 * webview への反映（updateData / notesFileListChanged）は呼び出し側が行う。
 * @returns 失敗（対象が無い・.out でない等）は null。例外は呼び出し側へ投げる
 */
export function importMdItemIntoOutCore(
    fileManager: NotesFileManager,
    mdFileId: string,
    targetOutId: string,
    targetNodeId?: string | null,
    position?: string | null
): ImportMdIntoOutResult | null {
    const p = mdItemAndOutPaths(fileManager, mdFileId, targetOutId);
    if (!p) { return null; }
    const { outFilePath } = p;

    // 1. 対象 .out の json 読込 + pageDir 解決 (target が currentFile でなくても解決できる)
    // CAA-AC-4 flush: 保存待ちの .out を先に disk へ（readOutForRewrite — 古い中身に取り込んで直前の編集を消さない）
    const outData = readOutForRewrite(fileManager, outFilePath);

    // 2. md を page 化する（pageOfMdItemForOut — pagesDir の解決・そのまま指す / import コピー）
    const r = pageOfMdItemForOut(fileManager, p.mdSourcePath, outFilePath, outData);
    if (!r) { return null; }

    // 3. page-node を追加。FR-TF-14 (2026-08-10): targetNodeId/position 指定時は
    // drop 位置（補助線の位置 = before/after/child）に挿入。省略時は従来の rootIds 先頭
    //（tree 内 md→out item の中央 50% 経路 = 後方互換）。
    // outliner-model.js と一致するノード構造 (children / parentId / isPage / pageId / 等)
    const newNodeId = 'n' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
    outData.nodes = outData.nodes || {};
    outData.rootIds = outData.rootIds || [];
    const newNode: Record<string, unknown> = {
        id: newNodeId,
        parentId: null,
        children: [],
        text: r.title || '',
        tags: [],
        isPage: true,
        pageId: r.pageId,
        collapsed: false,
        checked: null,
        subtext: '',
        images: [],
        filePath: null,
    };
    outData.nodes[newNodeId] = newNode;
    insertNodeAtDropPosition(outData, newNodeId, targetNodeId, position);

    // 4. .out 保存
    fs.writeFileSync(outFilePath, JSON.stringify(outData, null, 2), 'utf8');

    // 5. v0.207.78: outliner cut/paste と同じく「画面上のデータは消す、
    // 物理ファイルは消さない」方針に合わせ、コピー元 Notes panel エントリを除去
    fileManager.unregisterMdFromStructureOnly(mdFileId);

    return { outFilePath, outData, newNodeId, pageId: r.pageId, title: r.title || '' };
}

/**
 * md item と取り込み先の .out の絶対パス（importMdItemIntoOutCore / importMdItemAsPageCore の入口の検査）。
 * md item でない（.out などの id — page にすると .out を page として指し、ツリーから外してしまう）・実体が無い・.out でないときは null
 */
function mdItemAndOutPaths(fileManager: NotesFileManager, mdFileId: string, targetOutId: string): { mdSourcePath: string; outFilePath: string } | null {
    const mdSourcePath = fileManager.getFilePathById(mdFileId);
    const outFilePath = fileManager.getFilePathById(targetOutId);
    if (!mdSourcePath || !outFilePath) { return null; }
    if (!mdSourcePath.endsWith('.md') || !outFilePath.endsWith('.out')) { return null; }
    if (!fs.existsSync(mdSourcePath) || !fs.existsSync(outFilePath)) { return null; }
    return { mdSourcePath, outFilePath };
}

/**
 * md を .out の page にする（page 化だけ — .out は書かない・ツリーは触らない）。
 * pageDir は .out の hints（pageDir / imageDir / fileDir）から正典 resolvePagesDir で解く
 * （US-08 sprint 20260804-145603: 自前計算（legacy <outDir>/<stem>/ default）をやめた — flat note では note 直下 = 本体の page 読み取りと
 * 同じ解決。ミラー実装乖離の教訓 designer_failures 2026-07-26）。
 * note 内 D&D で pagesDir が md の現在地と同じ（flat 構成の通常ケース）なら、コピー・リネームせず**既存ファイルをそのまま**
 * page として参照する（pageId = 既存ファイル名 stem・ファイル名不変）。pagesDir が別の場所（legacy pageDir 指定の .out）のときだけ import コピー
 */
function pageOfMdItemForOut(
    fileManager: NotesFileManager,
    mdSourcePath: string,
    outFilePath: string,
    outHints: { pageDir?: unknown; imageDir?: unknown; fileDir?: unknown },
): { title: string; pageId: string } | null {
    const pagesDir = resolvePagesDir(outFilePath, fileManager.getMainFolderPath(), {
        pageDir: outHints.pageDir as string | undefined,
        imageDir: outHints.imageDir as string | undefined,
        fileDir: outHints.fileDir as string | undefined,
    });
    if (path.resolve(path.dirname(mdSourcePath)) === path.resolve(pagesDir)) {
        const content = fs.readFileSync(mdSourcePath, 'utf8');
        return { title: resolveSubpageTitle(content, path.basename(mdSourcePath)), pageId: path.basename(mdSourcePath, '.md') };
    }
    const imported = importMdFiles([mdSourcePath], pagesDir, fileManager.getOutlinerImageDirPath());
    if (!imported || imported.length === 0) { return null; }
    return imported[0];
}

/**
 * CAA-AC-4 mixed-drop: md item を「開いている outliner」の page にする（importMdItemIntoOutCore の page 化とツリーから外す所だけ —
 * .out は書かない）。ノードは webview が dropFilesResult（kind 'md'）で入れる（1 回の D&D・貼り付けの何件もを 1 回の model の変更にする —
 * notes-message-handler の importTreeItemsIntoOutBatch）。.out は pageDir などの hints を読むだけ（読むのは正典 readOutForRewrite —
 * host が .out を disk から読む道はどれも保存待ちを先に書き出す）
 * @returns 失敗（対象が無い・md でない・.out でない等）は null（ツリーは触らない）。例外は呼び出し側へ投げる
 */
export function importMdItemAsPageCore(
    fileManager: NotesFileManager,
    mdFileId: string,
    targetOutId: string,
): { outFilePath: string; pageId: string; title: string } | null {
    const p = mdItemAndOutPaths(fileManager, mdFileId, targetOutId);
    if (!p) { return null; }
    const hints = readOutForRewrite(fileManager, p.outFilePath);
    const r = pageOfMdItemForOut(fileManager, p.mdSourcePath, p.outFilePath, hints || {});
    if (!r) { return null; }
    // 画面上のデータ（ツリーの項目）は外す・物理 md は page として使い続ける（importMdItemIntoOutCore と同じ）
    fileManager.unregisterMdFromStructureOnly(mdFileId);
    return { outFilePath: p.outFilePath, pageId: r.pageId, title: r.title || '' };
}

// ─────────────────────────────────────────────────────────────────────────────
// spec 20261208-1235-canvas-as-attachment: ツリーのキャンバス ⇄ ノードのキャンバス（md item ⇄ page node と同じ道）
// ─────────────────────────────────────────────────────────────────────────────

/** .out に入れるキャンバスのノード（outliner-model.js のノードの形 — ページの欄は空。キャンバスは欄 canvasId — D5） */
export function buildCanvasNode(id: string, canvasId: string, title: string): Record<string, unknown> {
    return {
        id, parentId: null, children: [], text: title || '', tags: [],
        isPage: false, pageId: null, collapsed: false, checked: null, subtext: '', images: [], filePath: null,
        canvasId,
    };
}

export interface ImportCanvasIntoOutResult {
    outFilePath: string;
    outData: any;
    newNodeId: string;
    canvasId: string;
    title: string;
    /** true = ツリーから外した（移動）/ false = 写した（ツリーは残る — 別の note の .out） */
    moved: boolean;
}

/**
 * spec 20261208-1235 D8: ツリーのキャンバスを .out のノードのキャンバスにする（md item → page node — importMdItemIntoOutCore と同じ道）。
 * - .out が同じ note の直下: そのキャンバスをそのまま指すノードを drop 位置（targetNodeId/position。無ければ root 先頭）に足し、
 *   キャンバスをツリーから外す（移動 — ファイルは動かさない）
 * - .out が別の場所（別の note など）: キャンバスを .out の note の直下へ新しい id で写す（画像・ファイルも — D3）。ツリーは残す
 * webview への反映（updateData / notesFileListChanged）は呼ぶ側。対象が無い・.out でない・写せないときは null
 */
export function importCanvasItemIntoOutCore(
    fileManager: NotesFileManager,
    canvasItemId: string,
    targetOutId: string,
    targetNodeId?: string | null,
    position?: string | null
): ImportCanvasIntoOutResult | null {
    const t = canvasItemAndOutPaths(fileManager, canvasItemId, targetOutId);
    if (!t) { return null; }
    const outData = readOutForRewrite(fileManager, t.outFilePath);   // CAA-AC-4 flush: 保存待ちを先に disk へ
    const c = canvasOfItemForOut(fileManager, canvasItemId, t);
    if (!c) { return null; }
    const newNodeId = 'n' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
    outData.nodes = outData.nodes || {};
    outData.rootIds = outData.rootIds || [];
    outData.nodes[newNodeId] = buildCanvasNode(newNodeId, c.canvasId, c.title);
    insertNodeAtDropPosition(outData, newNodeId, targetNodeId, position);
    fs.writeFileSync(t.outFilePath, JSON.stringify(outData, null, 2), 'utf8');
    // 画面上のデータ（ツリーの項目）は外す・ファイルは動かさない（md の importMdItemIntoOutCore と同じ）
    if (c.sameNote) { fileManager.unregisterCanvasFromStructureOnly(canvasItemId); }
    return { outFilePath: t.outFilePath, outData, newNodeId, canvasId: c.canvasId, title: c.title, moved: c.sameNote };
}

/** ツリーのキャンバスの項目と取り込み先の .out（importCanvasItemIntoOutCore / importCanvasItemAsNodeCore の入口の検査）。無い・.out でない = null */
function canvasItemAndOutPaths(
    fileManager: NotesFileManager,
    canvasItemId: string,
    targetOutId: string,
): { title: string; canvasAbs: string; outFilePath: string } | null {
    const item = fileManager.getStructure().items[canvasItemId];
    if (!item || item.type !== 'file' || item.ext !== 'canvas') { return null; }
    const canvasAbs = fileManager.getCanvasFilePath(canvasItemId);
    const outFilePath = fileManager.getFilePathById(targetOutId) || (targetOutId.endsWith('.out') ? targetOutId : '');
    if (!canvasAbs || !outFilePath || !fs.existsSync(canvasAbs) || !fs.existsSync(outFilePath) || !outFilePath.endsWith('.out')) { return null; }
    return { title: String(item.title || ''), canvasAbs, outFilePath };
}

/**
 * ノードに付けるキャンバスの id と題（.out は書かない・ツリーは触らない）。.out が同じ note の直下 = そのキャンバスをそのまま（移動）/
 * 別の場所（別の note など）= .out の note の直下へ新しい id で写す（画像・ファイルも — D3。ツリーは残す）。写せないときは null
 */
function canvasOfItemForOut(
    fileManager: NotesFileManager,
    canvasItemId: string,
    t: { title: string; canvasAbs: string; outFilePath: string },
): { canvasId: string; title: string; sameNote: boolean } | null {
    const outDir = path.dirname(path.resolve(t.outFilePath));
    const sameNote = outDir === path.resolve(fileManager.getMainFolderPath());
    let canvasId = canvasItemId;
    if (!sameNote) {
        const r = carryNodeCanvas({ srcNoteDir: fileManager.getMainFolderPath(), dstNoteDir: outDir, canvasId: canvasItemId, isCut: false });
        if (!r.canvasId) { return null; }
        canvasId = r.canvasId;
    }
    return { canvasId, title: String(t.title || readCanvasTitle(t.canvasAbs) || ''), sameNote };
}

/**
 * CAA-AC-4 mixed-drop: ツリーのキャンバスを「開いている outliner」のノードのキャンバスにする（importCanvasItemIntoOutCore のキャンバスの id を
 * 決める所とツリーから外す所だけ — .out は書かない）。ノードは webview が dropFilesResult（kind 'canvas'）で入れる（importMdItemAsPageCore と同じ）
 * @returns 対象が無い・.out でない・写せないときは null（ツリーは触らない）
 */
export function importCanvasItemAsNodeCore(
    fileManager: NotesFileManager,
    canvasItemId: string,
    targetOutId: string,
): { outFilePath: string; canvasId: string; title: string; moved: boolean } | null {
    const t = canvasItemAndOutPaths(fileManager, canvasItemId, targetOutId);
    if (!t) { return null; }
    const c = canvasOfItemForOut(fileManager, canvasItemId, t);
    if (!c) { return null; }
    if (c.sameNote) { fileManager.unregisterCanvasFromStructureOnly(canvasItemId); }
    return { outFilePath: t.outFilePath, canvasId: c.canvasId, title: c.title, moved: c.sameNote };
}

// ─────────────────────────────────────────────────────────────────────────────
// CAA-AC-4 mixed-drop: dropFilesResult の結果を開いていない .out へ書く（webview の dropFilesResult と同じ並べ方）
// ─────────────────────────────────────────────────────────────────────────────

/**
 * CAA-AC-4 mixed-drop: dropFilesResult の結果（kind 'md' / 'file' / 'canvas'）を .out のデータへ入れる。並べ方は webview の dropFilesResult
 * （outliner.js）と同じ: 1 件目 = 落とした所（targetNodeId / position — ノードが無い・消えた・位置が無いときは root の末尾）、2 件目から = 前の
 * 1 件のすぐ後ろ（選択順）。'child' はそのノードを開く。届け先の .out がもう開いていないとき（host が書く — notes-message-handler の
 * deliverDropResults）に使う。ok でない・知らない種類（画像など — この道では来ない）は入れない
 * @returns 入れたノードの id（並び順）
 */
export function insertDropResultsIntoOutData(
    outData: { nodes?: Record<string, any>; rootIds?: string[] },
    results: unknown[],
    targetNodeId: string | null | undefined,
    position: string | null | undefined,
): string[] {
    const data = outData as { nodes: Record<string, any>; rootIds: string[] };
    data.nodes = data.nodes || {};
    data.rootIds = data.rootIds || [];
    const target = targetNodeId && data.nodes[targetNodeId] ? data.nodes[targetNodeId] : null;
    const placed: string[] = [];
    for (const raw of Array.isArray(results) ? results : []) {
        const r = (raw || {}) as Record<string, unknown>;
        if (r.ok === false) { continue; }
        const id = 'n' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8) + placed.length.toString(36);
        const base = { id, parentId: null, children: [], text: String(r.title || ''), tags: [], isPage: false, pageId: null, collapsed: false, checked: null, subtext: '', images: [], filePath: null };
        if (r.kind === 'md' && typeof r.pageId === 'string' && r.pageId) {
            data.nodes[id] = Object.assign(base, { isPage: true, pageId: r.pageId });
        } else if (r.kind === 'file' && typeof r.filePath === 'string' && r.filePath) {
            data.nodes[id] = Object.assign(base, { filePath: r.filePath });
        } else if (r.kind === 'canvas' && typeof r.canvasId === 'string' && r.canvasId) {
            data.nodes[id] = buildCanvasNode(id, r.canvasId, String(r.title || ''));
        } else {
            continue;
        }
        if (placed.length > 0) {
            insertNodeAtDropPosition(data, id, placed[placed.length - 1], 'after');
        } else if (target && (position === 'before' || position === 'after' || position === 'child')) {
            insertNodeAtDropPosition(data, id, targetNodeId, position);
            if (position === 'child') { target.collapsed = false; }
        } else {
            data.rootIds.push(id);
        }
        placed.push(id);
    }
    return placed;
}

export interface ImportOutCanvasNodeAsTreeResult {
    /** ツリーに足したキャンバスの id */
    canvasId: string;
    /** clearSourceNode=true で元 node の canvasId を外した後の .out データ（書けなかった / しなかったら null） */
    clearedOutData: any | null;
}

/**
 * spec 20261208-1235 D8: ノードのキャンバスをツリーの項目にする（page node → md item — importOutPageNodeAsMdCore と同じ道）。
 * - キャンバスが note の直下にある（同じ note の .out）: そのままツリーに足す（id・ファイル名は変えない）
 * - ほか（別の note の .out など）: この note の直下へ写してから足す（新しい id。画像・ファイルも）
 * - clearSourceNode: 元のノードの canvasId と文字を外す（ノード・子は残す — page の「画面上のデータは消す、ファイルは消さない」と同じ）
 * 対象が無いときは null
 */
export function importOutCanvasNodeAsTreeItemCore(
    fileManager: NotesFileManager,
    payload: { outFileKey: string; nodeId: string; canvasId?: string | null; title?: string },
    parentId: string | null,
    index: number,
    opts: { clearSourceNode: boolean }
): ImportOutCanvasNodeAsTreeResult | null {
    if (!payload || !payload.outFileKey || !payload.nodeId) { return null; }
    const srcOutPath = payload.outFileKey;
    if (!srcOutPath.endsWith('.out') || !fs.existsSync(srcOutPath)) { return null; }
    // CAA-AC-4 flush: 保存待ちを先に disk へ（直前に付けたキャンバス・直前の編集を古い .out で見失わない・消さない）
    const outData = readOutForRewrite(fileManager, srcOutPath);
    const node = outData.nodes?.[payload.nodeId];
    // 値は disk の node から読む（webview の canvasId を信じない）
    const cid = nodeCanvasIdOf(node);
    if (!cid || (payload.canvasId && payload.canvasId !== cid)) { return null; }
    const outDir = path.dirname(path.resolve(srcOutPath));
    const srcAbs = path.join(outDir, `${cid}.canvas`);
    if (!fs.existsSync(srcAbs)) { return null; }
    const mainFolder = path.resolve(fileManager.getMainFolderPath());
    const title = (readCanvasTitle(srcAbs) || String(node.text || '').split('\n')[0] || payload.title || 'Untitled').trim() || 'Untitled';
    let treeId = cid;
    if (outDir === mainFolder && !fileManager.getStructure().items[cid]) {
        if (!fileManager.registerExistingCanvasFile(cid, title, parentId, index)) { return null; }
    } else {
        const r = carryNodeCanvas({ srcNoteDir: outDir, dstNoteDir: mainFolder, canvasId: cid, isCut: false, items: fileManager.getStructure().items });
        if (!r.canvasId || !fileManager.registerExistingCanvasFile(r.canvasId, title, parentId, index)) { return null; }
        treeId = r.canvasId;
    }
    let clearedOutData: any | null = null;
    if (opts.clearSourceNode) {
        try {
            const fresh = JSON.parse(fs.readFileSync(srcOutPath, 'utf8'));
            const target = fresh.nodes?.[payload.nodeId];
            if (target) {
                delete target.canvasId;
                target.text = '';
                fs.writeFileSync(srcOutPath, JSON.stringify(fresh, null, 2), 'utf8');
                clearedOutData = fresh;
            }
        } catch (e) {
            console.error('[Notes] clear source canvas node error:', e);
        }
    }
    return { canvasId: treeId, clearedOutData };
}

// ─────────────────────────────────────────────────────────────────────────────
// .out の page node → 独立 md item（旧 notesEditorProvider.ts notesImportOutPageNodeAsMd の fs 部分）
// ─────────────────────────────────────────────────────────────────────────────

export interface ImportOutPageNodeAsMdResult {
    /** 登録した md item の id（flat note では pageId そのまま） */
    mdId: string;
    /** clearSourceNode=true で元 node を空にした後の .out データ（書けなかった / しなかったら null） */
    clearedOutData: any | null;
}

/**
 * page node を Notes の独立 md item にする（v0.207.77 D&D Feature B の fs 部分）。
 * 1. 元 .out の pageDir を正典 resolvePagesDir で解決し `<pageDir>/<pageId>.md` を safe resolve
 * 2. H1（正典 extractFirstH1）→ payload.title → 'Untitled' でタイトルを決める
 * 3. flat（page md が note 直下）なら既存ファイルをそのまま登録、legacy は複製登録
 * 4. clearSourceNode のとき元 node の isPage/pageId/text/images を空にする（node・children は残す。
 *    UI の cmd+x 単一ノードと同じ「画面上のデータは消す、物理ファイルは消さない」）
 * @returns 対象が無いときは null。例外は呼び出し側へ投げる
 */
export function importOutPageNodeAsMdCore(
    fileManager: NotesFileManager,
    payload: { outFileKey: string; nodeId: string; pageId: string; title: string },
    parentId: string | null,
    index: number,
    opts: { clearSourceNode: boolean }
): ImportOutPageNodeAsMdResult | null {
    if (!payload || !payload.outFileKey || !payload.pageId) { return null; }
    const srcOutPath = payload.outFileKey;
    if (!srcOutPath.endsWith('.out')) { return null; }
    if (!fs.existsSync(srcOutPath)) { return null; }

    // 1. 元 .out の pageDir を解決。
    // (3) 2026-08-05: 自前計算（legacy <outDir>/<stem>/ default）を正典
    // flat-layout.resolvePagesDir に置換（flat note では note 直下を返す）。
    // CAA-AC-4 flush: 保存待ちを先に disk へ（元のノードを空にして書き戻すとき、直前の編集を消さない）
    const outData = readOutForRewrite(fileManager, srcOutPath);
    const srcPageDir = resolvePagesDir(srcOutPath, fileManager.getMainFolderPath(), {
        pageDir: outData.pageDir,
        imageDir: outData.imageDir,
        fileDir: outData.fileDir,
    });

    // 2. 安全に <pageDir>/<pageId>.md を解決
    const srcMdPath = safeResolveUnderDir(srcPageDir, `${payload.pageId}.md`);
    if (!srcMdPath || !fs.existsSync(srcMdPath)) { return null; }

    // 3. 中身を読み、H1 を抽出 (空 → payload.title → 'Untitled')
    const mdContent = fs.readFileSync(srcMdPath, 'utf8');
    // H1 抽出は正典 md-h1-utils.extractFirstH1 に一本化する。
    // 独自実装は closing hash の**前置空白を要求しない**ため、`# C#` / `# F#` の
    // タイトルから末尾の `#` を削っていた（実測: C# → C）。
    // 併せて ``` フェンス内の見出しを誤検出する問題も正典側で解決される。
    const h1 = extractFirstH1(mdContent) || '';
    const fallback = (payload.title || '').trim();
    const title = h1 || fallback || 'Untitled';

    // 4. ツリーへ登録。
    // (3) 2026-08-05: 同一 note 内（page md が mainFolder 直下 = flat）なら
    // コピー・リネームせず既存ファイルをそのまま登録（id = pageId・ファイル名不変）。
    // legacy 配置（サブフォルダ pageDir）のみ従来どおり複製登録。
    let mdId: string;
    const isFlatInNote = path.resolve(path.dirname(srcMdPath)) === path.resolve(fileManager.getMainFolderPath());
    if (isFlatInNote) {
        fileManager.registerExistingMdFile(payload.pageId, title, parentId, index);
        mdId = payload.pageId;
    } else {
        mdId = fileManager.registerMarkdownFile(mdContent, title, parentId, index);
    }

    // 5. v0.207.78: outliner cmd+x 単一ノードと同じく「画面上のデータは消す、
    // 物理ファイルは消さない」方針。元の page-node の isPage/pageId/text/images
    // をクリア (ノード自体は残し、children も保つ)。物理 .md は元の pageDir に残存。
    let clearedOutData: any | null = null;
    if (opts.clearSourceNode) {
        try {
            const freshRaw = fs.readFileSync(srcOutPath, 'utf8');
            const freshData = JSON.parse(freshRaw);
            const target = freshData.nodes?.[payload.nodeId];
            if (target) {
                target.isPage = false;
                target.pageId = null;
                target.text = '';
                target.images = [];
                fs.writeFileSync(srcOutPath, JSON.stringify(freshData, null, 2), 'utf8');
                clearedOutData = freshData;
            }
        } catch (clearErr) {
            console.error('[Notes] clear source page-node error:', clearErr);
        }
    }
    return { mdId, clearedOutData };
}

// ─────────────────────────────────────────────────────────────────────────────
// node サブツリーを同じ note の別 .out へ move（旧 notesEditorProvider.ts notesMoveOutNodeSubtreeIntoOut の fs 部分）
// ─────────────────────────────────────────────────────────────────────────────

export type MoveNodesToOtherOutResult =
    | { status: 'moved'; srcData: OutDoc; targetData: OutDoc; moved: number; newRootIds: string[] }
    | { status: 'dirs-differ' }
    | { status: 'noop' };

/** 2 つの .out が同じ pages / images / files dir を共有するか（参照引き継ぎ move の前提） */
export function outsShareAssetDirs(srcOutPath: string, srcData: any, targetOutPath: string, targetData: any): boolean {
    const srcHints = { pageDir: srcData.pageDir as string | undefined, imageDir: srcData.imageDir as string | undefined, fileDir: srcData.fileDir as string | undefined };
    const tgtHints = { pageDir: targetData.pageDir as string | undefined, imageDir: targetData.imageDir as string | undefined, fileDir: targetData.fileDir as string | undefined };
    return resolvePagesDir(srcOutPath, undefined, srcHints) === resolvePagesDir(targetOutPath, undefined, tgtHints) &&
        resolveImagesDir(srcOutPath, undefined, srcHints) === resolveImagesDir(targetOutPath, undefined, tgtHints) &&
        resolveFilesDir(srcOutPath, undefined, srcHints) === resolveFilesDir(targetOutPath, undefined, tgtHints);
}

/**
 * node（複数可・選択集合の root を表示順で）を別 .out の root 先頭へ move し、両 .out を保存する。
 * - 同一 .out / 対象 node 無し → noop
 * - HIGH-2 安全ガード: 参照引き継ぎ（物理移動なし）は「src と target が同じ pages/images/files dir を
 *   共有する」flat レイアウト前提でのみ成立する。dir が食い違う場合は書かずに dirs-differ を返す。
 * webview への反映と警告表示は呼び出し側が行う。
 */
export function moveOutNodesIntoOtherOutCore(
    srcOutPath: string,
    targetOutFilePath: string,
    nodeIds: string[],
    idSeed?: string
): MoveNodesToOtherOutResult {
    if (!srcOutPath.endsWith('.out') || !targetOutFilePath.endsWith('.out')) { return { status: 'noop' }; }
    // 同一 .out への move は no-op（同一 outliner 内の並べ替えは webview 側の tree D&D が担う）
    if (srcOutPath === targetOutFilePath) { return { status: 'noop' }; }
    if (!fs.existsSync(srcOutPath) || !fs.existsSync(targetOutFilePath)) { return { status: 'noop' }; }

    // 1. src / target の .out json を読む（どちらも currentFile でなくても自前で読む）
    const srcData = JSON.parse(fs.readFileSync(srcOutPath, 'utf8')) as OutDoc;
    const targetData = JSON.parse(fs.readFileSync(targetOutFilePath, 'utf8')) as OutDoc;
    const moveIds = (nodeIds || []).filter((id) => !!(srcData.nodes && srcData.nodes[id]));
    if (moveIds.length === 0) { return { status: 'noop' }; }

    // 1.5 HIGH-2 安全ガード（上記）。legacy per-id .out 混在等で dir が異なると、参照だけ引き継いでも
    //     移動先で解決できず（broken ref）、src 削除で cleanup が物理削除するとデータロス。
    if (!outsShareAssetDirs(srcOutPath, srcData, targetOutFilePath, targetData)) {
        return { status: 'dirs-differ' };
    }

    // 2. 純関数でサブツリー転記（target root 先頭挿入 + src 削除）。
    //    dirsShared=true を確認済みなので、pageId/images/filePath の参照文字列を
    //    そのまま引き継ぐ（物理移動不要・1:1 所有の付替え）。src 削除でアセット物理ファイルは消さない。
    const seed = idSeed ?? (Date.now().toString(36) + Math.random().toString(36).slice(2, 6));
    // moveSubtreeToOtherOut は target root 先頭へ unshift する → 表示順を保つため**逆順**に回す
    let moved = 0;
    const newRootIds: string[] = [];
    for (let mi = moveIds.length - 1; mi >= 0; mi--) {
        const res = moveSubtreeToOtherOut(srcData, targetData, moveIds[mi], seed + mi.toString(36));
        if (res) { moved++; newRootIds.unshift(res.newRootId); }
    }
    if (moved === 0) { return { status: 'noop' }; }

    // 3. 両 .out を保存
    fs.writeFileSync(targetOutFilePath, JSON.stringify(targetData, null, 2), 'utf8');
    fs.writeFileSync(srcOutPath, JSON.stringify(srcData, null, 2), 'utf8');
    return { status: 'moved', srcData, targetData, moved, newRootIds };
}

// ─────────────────────────────────────────────────────────────────────────────
// node サブツリーを別 note の .out へ（アセットを dest note へ複製してから転記）
// ─────────────────────────────────────────────────────────────────────────────

export interface TransferNodesToOtherNoteResult {
    srcData: OutDoc;
    targetData: OutDoc;
    /** target に入れたサブツリー root の新 id（入力順） */
    newRootIds: string[];
    /** 移した page の 元 pageId → 新 pageId */
    pageIdMap: Record<string, string>;
    /** 移動元 note に残った（もう参照されない）実体の候補: page md / 画像 / 添付 */
    srcAssetCandidates: string[];
}

/**
 * node サブツリーを **別 note** の .out へ移す（UI の cmd+x → 別 note の outliner へ cmd+v と同じ
 * アセット複製の正典 handlePageAssets / copyImageAssets / copyFileAsset を使う）。
 * - page md は新 pageId で dest note に複製（本文の画像 / 📎 / subpage も dest へ複製・書換）
 * - node 直付きの画像 / 添付も dest の images/ files/ へ一意名で複製（1:1 所有）
 * - サブツリーは moveSubtreeToOtherOut で target root 先頭へ（src からは削除）
 * - 両 .out を保存する。移動元の実体は消さない（候補を返す。消すかどうかは呼び出し側）
 */
export function transferOutNodesToOtherNoteCore(
    srcOutPath: string,
    targetOutFilePath: string,
    nodeIds: string[],
    idSeed?: string,
    // spec 20261119-1746: HTML を参照先ごと運んだ結果（外を指す・失敗・上限）を積む受け皿（呼ぶ側が 1 回知らせる）。
    // failure: null を返したときの理由（spec 20261208-1235 レビュー F13 — ノードのキャンバスを写せなかった）
    opts?: { htmlResults?: HtmlAssetOutcome[]; failure?: { reason?: string; absPath?: string } }
): TransferNodesToOtherNoteResult | null {
    if (!fs.existsSync(srcOutPath) || !fs.existsSync(targetOutFilePath)) { return null; }
    const srcData = JSON.parse(fs.readFileSync(srcOutPath, 'utf8')) as OutDoc;
    const targetData = JSON.parse(fs.readFileSync(targetOutFilePath, 'utf8')) as OutDoc;
    const moveIds = (nodeIds || []).filter((id) => !!(srcData.nodes && srcData.nodes[id]));
    if (moveIds.length === 0) { return null; }

    const srcOutDir = path.dirname(srcOutPath);
    const dstOutDir = path.dirname(targetOutFilePath);
    const srcHints = { pageDir: srcData.pageDir as string | undefined, imageDir: srcData.imageDir as string | undefined, fileDir: srcData.fileDir as string | undefined };
    const dstHints = { pageDir: targetData.pageDir as string | undefined, imageDir: targetData.imageDir as string | undefined, fileDir: targetData.fileDir as string | undefined };
    const srcPagesDir = resolvePagesDir(srcOutPath, srcOutDir, srcHints);
    const dstPagesDir = resolvePagesDir(targetOutFilePath, dstOutDir, dstHints);
    const srcFilesDir = resolveFilesDir(srcOutPath, srcOutDir, srcHints);
    const dstFilesDir = resolveFilesDir(targetOutFilePath, dstOutDir, dstHints);
    const dstImagesDir = resolveImagesDir(targetOutFilePath, dstOutDir, dstHints);

    const pageIdMap: Record<string, string> = {};
    const srcAssetCandidates: string[] = [];
    const canvasTaken = new Set<string>();   // spec 20261208-1235: この移動で写したキャンバスの id（重ならない）
    // 0. spec 20261208-1235-canvas-as-attachment D8（レビュー F13）: ノードのキャンバスを先に別の note の直下へ写す（移動 — 空いていれば
    //    同じ id。画像・ファイルも — 正典 carryNodeCanvas）。1 つでも写せなければ（元が無い・知らない版のキャンバスで画像の名前が重なる・
    //    I/O の失敗）写したものを消して移動全体をやめる（null — 呼ぶ側は何も書かない。欄を外して元を後始末の候補にすると、写しの無いまま
    //    元のキャンバスがゴミ箱へ行く。Move to Other Note が写せなければ全体を巻き戻すのと同じ決まり）
    const canvasCreated: string[] = [];
    const canvasCarried = new Map<string, { canvasId: string; srcCanvas: string; carried: string[]; copied: boolean }>();
    for (const rootId of moveIds) {
        for (const id of collectSubtreeIds(srcData, rootId)) {
            const n = srcData.nodes[id] as OutNode;
            const cid = n ? nodeCanvasIdOf(n) : null;
            if (!cid) { continue; }
            const srcCanvas = path.join(srcOutDir, `${cid}.canvas`);
            const r = carryNodeCanvas({
                srcNoteDir: srcOutDir, dstNoteDir: dstOutDir, canvasId: cid, isCut: true, taken: canvasTaken,
                onCreated: (p) => { canvasCreated.push(p); },
            });
            if (!r.canvasId) {
                for (const p of canvasCreated.slice().reverse()) {
                    try { fs.rmSync(p, { recursive: true, force: true }); } catch { /* 消せなければ残す（孤児 — Clean Unused Files の候補） */ }
                }
                console.warn('[notes-ops-core] transferOutNodesToOtherNoteCore: the node canvas could not be carried — move cancelled:', srcCanvas);
                if (opts?.failure) { opts.failure.reason = 'canvas-not-carried'; opts.failure.absPath = srcCanvas; }
                return null;
            }
            canvasCarried.set(id, { canvasId: r.canvasId, srcCanvas, carried: r.carried, copied: r.copied });
        }
    }
    // 1. アセット複製（node を書き換えるのは src の node 自体。この後 moveSubtreeToOtherOut が target へ写す）
    for (const rootId of moveIds) {
        for (const id of collectSubtreeIds(srcData, rootId)) {
            const n = srcData.nodes[id] as OutNode;
            if (!n) { continue; }
            const images = Array.isArray(n.images) ? n.images.slice() : [];
            for (const img of images) {
                const abs = safeResolveUnderDir(srcOutDir, img);
                if (abs) { srcAssetCandidates.push(abs); }
            }
            if (n.isPage && n.pageId) {
                const newPageId = crypto.randomUUID();
                const srcMd = path.join(srcPagesDir, `${n.pageId}.md`);
                if (fs.existsSync(srcMd)) {
                    srcAssetCandidates.push(srcMd);
                    // page 本文の参照アセットも移動元の候補（他から参照されていなければ孤児になる）
                    try {
                        const body = fs.readFileSync(srcMd, 'utf8');
                        const refs = extractAllAssetRefs(body);
                        for (const ref of [...refs.images, ...refs.files, ...refs.mdLinks]) {
                            const abs = safeResolveUnderDir(path.dirname(srcMd), ref);
                            if (abs) { srcAssetCandidates.push(abs); }
                        }
                    } catch { /* 読めなければ候補なし */ }
                }
                const r = handlePageAssets({
                    srcOutDir, srcPagesDir, destOutDir: dstOutDir, destPagesDir: dstPagesDir,
                    pageId: n.pageId, newPageId, nodeImages: images, sameDirSkip: false,
                    htmlResults: opts?.htmlResults,
                });
                pageIdMap[n.pageId] = newPageId;
                n.pageId = newPageId;
                n.images = r.newNodeImages;
            } else if (images.length > 0) {
                const r = copyImageAssets({
                    srcOutDir, srcPagesDir, destOutDir: dstOutDir, destPagesDir: dstPagesDir,
                    newNodeId: id, nodeImages: images,
                });
                n.images = r.newNodeImages;
            }
            // spec 20261208-1235-canvas-as-attachment D8: ノードのキャンバス（上の 0. で写した先の id）。写したときだけ、元のキャンバスと
            // 一緒に写した画像・ファイルを候補に（使われていなければ孤児 — Move to Other Note の運んだキャンバスと同じ。レビュー F13）
            const cv = canvasCarried.get(id);
            if (cv) {
                (n as Record<string, unknown>).canvasId = cv.canvasId;
                if (cv.copied) {
                    srcAssetCandidates.push(cv.srcCanvas);
                    for (const a of cv.carried) { srcAssetCandidates.push(path.resolve(a)); }
                }
            }
            if (n.filePath) {
                const abs = safeResolveUnderDir(srcOutDir, n.filePath);
                if (abs) { srcAssetCandidates.push(abs); }
                // HTML なら参照先ごと（画像は移動先の .out の images へ — spec 20261119-1746 C1）
                const r = handleFileAsset({
                    srcOutDir, srcFileDir: srcFilesDir, destOutDir: dstOutDir, destFileDir: dstFilesDir, filePath: n.filePath,
                    useCollisionSuffix: true, sameDirSkip: false, destImageDir: dstImagesDir,
                });
                if (r.newFilePath) { n.filePath = r.newFilePath; }
                if (r.html && opts?.htmlResults) { opts.htmlResults.push({ name: path.basename(abs || n.filePath), result: r.html }); }
            }
        }
    }

    // 2. サブツリー転記（表示順を保つため逆順に root 先頭へ）
    const seed = idSeed ?? (Date.now().toString(36) + Math.random().toString(36).slice(2, 6));
    const newRootIds: string[] = [];
    for (let mi = moveIds.length - 1; mi >= 0; mi--) {
        const res = moveSubtreeToOtherOut(srcData, targetData, moveIds[mi], seed + mi.toString(36));
        if (res) { newRootIds.unshift(res.newRootId); }
    }

    // 3. 両 .out を保存（先に target = 複製済みの参照を持つ側）
    fs.writeFileSync(targetOutFilePath, JSON.stringify(targetData, null, 2), 'utf8');
    fs.writeFileSync(srcOutPath, JSON.stringify(srcData, null, 2), 'utf8');
    return { srcData, targetData, newRootIds, pageIdMap, srcAssetCandidates: Array.from(new Set(srcAssetCandidates)) };
}

// ─────────────────────────────────────────────────────────────────────────────
// tree item の Duplicate（旧 notes-message-handler.ts duplicateTreeItemCore の fs 部分）
// ─────────────────────────────────────────────────────────────────────────────

/**
 * FR-FTM-03 (sprint 20260818-183407): tree item（out/md/file/canvas）の Duplicate。
 * 実体複製は DuplicationCore（paste-asset-handler の duplicate*Entity — ADRL-0078・uniquify 正典）。
 * 台帳は元 item の直後に新 item を挿入（title は uniquify サフィックス追従 — 名前の発明なし）。
 * 複製後の 2 item は資産を一切共有しない（1:1 所有維持）。folder link / 実フォルダは対象外。
 * spec 20261119-1746 N20: HTML（file item・md の 📎・.out の node の添付）は参照先も複製する（C5〜C7）。
 * 運んだ HTML の結果は opts.htmlResults に積む（知らせるのは呼ぶ側 — vscode はここでは触らない）。
 * @returns 新しい item id（失敗・対象外は null）
 */
export function duplicateTreeItemEntity(fileManager: NotesFileManager, itemId: string, opts?: { htmlResults?: HtmlAssetOutcome[] }): string | null {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const dup = require('./paste-asset-handler');
    const structure = fileManager.getStructure();
    const item = structure.items[itemId];
    if (!item || item.type !== 'file') { return null; }
    const mainFolder = fileManager.getMainFolderPath();

    /** siblings 配列（root or 親 folder の childIds）の元 item 直後に newId を挿入 */
    const insertAfterOriginal = (newId: string): void => {
        let siblings = structure.rootIds;
        for (const id of Object.keys(structure.items)) {
            const it = structure.items[id];
            if (it?.type === 'folder' && (it as { childIds?: string[] }).childIds?.includes(itemId)) {
                siblings = (it as { childIds: string[] }).childIds;
                break;
            }
        }
        const idx = siblings.indexOf(itemId);
        siblings.splice(idx >= 0 ? idx + 1 : siblings.length, 0, newId);
    };
    /** uniquify で付いたサフィックス（'-1' 等）を title に追従させる */
    const titleWithSuffix = (oldStem: string, newStem: string, title: string): string => {
        if (newStem.startsWith(oldStem)) { return (title || newStem) + newStem.slice(oldStem.length); }
        return title || newStem;
    };

    try {
        const ext = (item as { ext?: string }).ext;
        if (ext === 'file') {
            const filename = (item as { filename?: string }).filename;
            if (!filename) { return null; }
            // eslint-disable-next-line @typescript-eslint/no-var-requires
            const { resolveMdFilesDir } = require('./flat-layout');
            const filesDir = resolveMdFilesDir(mainFolder);
            const newName = dup.duplicateFileEntity(filesDir, filename, { htmlResults: opts?.htmlResults });
            const newId = NotesFileManager.generateOutlineId();
            const oldStem = path.basename(filename, path.extname(filename));
            const newStem = path.basename(newName, path.extname(newName));
            structure.items[newId] = {
                type: 'file', id: newId,
                title: titleWithSuffix(oldStem, newStem, item.title),
                ext: 'file', filename: newName,
            } as typeof item;
            insertAfterOriginal(newId);
            fileManager.saveStructure();
            return newId;
        } else if (ext === 'md') {
            const mdPath = fileManager.getMdFilePath(itemId);
            if (!fs.existsSync(mdPath)) { return null; }
            const r = dup.duplicateMdEntity(mdPath, mainFolder, { htmlResults: opts?.htmlResults });
            // 新 item id = 新 stem（getMdFilePath(id) = <note>/<id>.md の対応を保つ）
            structure.items[r.newStem] = {
                type: 'file', id: r.newStem,
                title: titleWithSuffix(itemId, r.newStem, item.title),
                ext: 'md',
            } as typeof item;
            insertAfterOriginal(r.newStem);
            fileManager.saveStructure();
            return r.newStem;
        } else if (ext === 'canvas') {
            // spec 20261201-1713-canvas D5: canvas は画像も複製して 1:1 所有（空いた名前にして src を書き換える）。
            // 新 id = 空いた名前の stem（<id>-1 等 — .out の Duplicate と同じ見え方）
            const srcAbs = fileManager.getCanvasFilePath(itemId);
            if (!srcAbs || !fs.existsSync(srcAbs)) { return null; }
            const newName = dup.generateUniqueFileNamePreserving(mainFolder, `${itemId}.canvas`) as string;
            const newId = path.basename(newName, '.canvas');
            if (structure.items[newId]) { return null; }
            const title = titleWithSuffix(itemId, newId, item.title);
            const r = fileManager.copyCanvasEntityTo(srcAbs, mainFolder, newId, { title });
            if (!r) { return null; }
            structure.items[newId] = { type: 'file', id: newId, title, ext: 'canvas' } as typeof item;
            insertAfterOriginal(newId);
            fileManager.saveStructure();
            return newId;
        } else if (ext === 'folder') {
            return null; // folder link は対象外（メニュー非表示と同じ）
        } else {
            // .out item（ext なし）
            const outPath = path.join(mainFolder, `${itemId}.out`);
            if (!fs.existsSync(outPath)) { return null; }
            // CAA-AC-4 duplicate-flush: 写しは disk の .out から作る（duplicateOutEntity はパスで読む）— 開いている .out の保存待ち
            // （NotesFileManager.saveCurrentFile の 1 秒の debounce）を先に disk へ（readOutForRewrite・Move to Other Note と同じ flushSave）。
            // 書き出さずに読むと直前の編集の無い写しになる。webview の未送信の編集は、頼む前に notes-host-bridge.js が flushOutlinerSync で送る
            // （duplicateTreeItem・ツリーの Cmd+C → ツリーの Cmd+V）。MCP（保存待ちを持たない NotesFileManager）からは何もしない flush
            fileManager.flushSave();
            const r = dup.duplicateOutEntity(outPath, mainFolder, { htmlResults: opts?.htmlResults });
            structure.items[r.newOutId] = {
                type: 'file', id: r.newOutId,
                title: titleWithSuffix(itemId, r.newOutId, item.title),
            } as typeof item;
            insertAfterOriginal(r.newOutId);
            fileManager.saveStructure();
            return r.newOutId;
        }
    } catch (e) {
        console.error('[Notes] duplicateTreeItemCore failed:', itemId, e);
        return null;
    }
}

// ─────────────────────────────────────────────────────────────────────────────
// 外部 md の取り込み前処理
// ─────────────────────────────────────────────────────────────────────────────

/**
 * 外部の md を Notes へ取り込む前に、ローカルファイルへのプレーンリンク `[text](report.pdf)` を
 * 添付リンク `[📎 text](report.pdf)` にする（md / 画像 / URL / anchor / 既存の 📎 / subpage は触らない）。
 *
 * 随伴転送の正典 copyMdPasteAssets（importMdFilesCore の fileDir 指定時）は 📎 リンクだけを添付として
 * 複製し、UI の Cleanup も 📎 リンクだけを添付の参照として数える。プレーンリンクのままだと
 * 添付が複製されずリンク切れになるか、複製しても孤児と判定される（監査 B-6）。
 * @param sourceDir 相対リンクを解決する基準（取り込む md のフォルダ）
 */
export function promoteLocalFileLinksToAttachments(body: string, sourceDir: string): string {
    if (!body) { return body; }
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const parser = require('./markdown-link-parser');
    const toks = (parser.parseMarkdownLinks(body) as Array<{ kind: string; alt: string; url: string; isSubpage?: boolean; start: number; end: number }>)
        .filter((t) => t.kind === 'link' && !t.isSubpage && (t.alt || '').trim().indexOf('📎') !== 0)
        .filter((t) => {
            const raw = String(t.url || '').trim().replace(/^<|>$/g, '').replace(/\s+["'][^"']*["']\s*$/, '');
            if (!raw || /^[a-z][a-z0-9+.-]*:/i.test(raw) || raw.startsWith('#')) { return false; }
            let rel = raw.split(/[?#]/)[0];
            try { rel = decodeURIComponent(rel); } catch { /* raw のまま */ }
            if (/\.(md|markdown)$/i.test(rel)) { return false; }
            const abs = path.resolve(sourceDir, rel);
            try { return fs.statSync(abs).isFile(); } catch { return false; }
        })
        .sort((a, b) => b.start - a.start);
    let out = body;
    for (const t of toks) {
        const alt = String(t.alt || '').trim() || path.basename(String(t.url || ''));
        out = out.slice(0, t.start) + `[📎 ${alt}](${t.url})` + out.slice(t.end);
    }
    return out;
}
