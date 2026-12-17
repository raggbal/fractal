import * as vscode from 'vscode';
import * as fs from 'fs';
import * as path from 'path';
import { extractFirstH1 } from './shared/md-h1-utils';
import { NotesFileManager } from './shared/notes-file-manager';
import {
    handleNotesMessage, NotesSender, NotesPlatformActions, postCanvasExternalUpdate,
    treeFileImportIntoOut, treeFileAttachIntoMd, treeMdLinkIntoMd, treeFileAttachToMdEditor,
    outNodeAssetsAttachToMdItem, importMdFileLinkIntoOutFile, linkMdLinkIntoMdItem, importMdSubpageIntoOut,
    registerExternalDroppedFolder, buildExportNodesFromOutData, sendFolderViewList,
    treeFileImportAtPosition, treeFileRegisterFromOutNode, treeFileRegisterFromMdLink, insertNodeAtDropPosition,
    treeNodeAssetsRegister, OutNodeAsset, OutNodeAssetsPayload,
    registerExternalDroppedFileItem, registerExternalDroppedUris, linkMdAsSubpageForSidePanelCore,
    attachOutNodeFileToMd, importOutPageNodeToMd, attachOutNodeAssetsToMd, attachMdFileLinkToMd, linkMdSubpageToMd,
    FolderLinkDeps, folderLinkAdd, folderLinkRelink, folderLinkRemove, folderLinkRename,
    folderLinkReveal, folderLinkCopyPath,
    FolderViewDeps, folderViewList, folderViewSearch, folderViewOpen, folderViewToggleHidden, folderViewCreate,
    folderViewRename, folderViewDelete, folderViewDuplicate, folderViewMove, folderViewMoveBatch, folderViewRevealEntry, folderViewCopyEntryPath, folderViewStateSave,
    resolveTrustedOutPath, trustedSrcOutDir,   // ADRL-0121: clipboard 由来 .out パスの containment
    FolderMoveDeps, folderViewMoveIn, folderViewMoveToTree, folderViewMoveIntoMd, folderViewMoveIntoMdBatch, folderViewMoveFromMd,
    folderViewMoveToTreeBatch, folderViewMoveInBatch, runPlatformBatch, BatchOutcome, TreeBatchItem, TreeBatchKind, assertNeverKind,
    attachMdLinksToMdBatch, importMdLinksIntoOutBatch, importMdLinksIntoOutItemBatch, linkMdLinksIntoMdItemBatch,
    folderViewMoveFromMdBatch, outlinerCutCanMoveToMd, cutClipNodesForOut, buildExportNodesFromClipNodes,
    normalizeTreeClipItems, pasteTreeClipIntoEditor, treeMdItemToMdEditor, pasteTreeClipIntoTree, pasteTreeClipIntoCanvas, pasteMdClipToTree, pasteMdClipToFolderView,
    pasteOutlinerClipToTree, folderViewCopyAcrossLinks,
    // spec 20261208-1235-canvas-as-attachment: キャンバスを md のサブページ・ノードのページと同じ道で動かす・開く
    treeCanvasLinkIntoMd, treeCanvasImportIntoOut,
    resolveCanvasOpenTarget, openCanvasTarget,
    // CAA-AC-4 mixed-drop: ツリーの項目の複数件 → 開いている outliner（D&D・clipboard）= 1 本の dropFilesResult
    importTreeItemsIntoOutBatch, pasteTreeClipIntoOut,
} from './shared/notes-message-handler';
// spec 20261216-0102-mcp-remaining-parity D1: md のリンク → ツリー・ツリーの項目 → md の editor の正典（MCP の fractal_attach relink も同じ関数）
import { registerSubpageFromMdCore, registerMdLinksToTreeBatch, treeItemToMdEditor as treeItemToMdEditorCore } from './shared/notes-message-handler';
import { isCanvasLinkUrl, canvasLinkTargetForMenu, nodeCanvasIdOf } from './shared/canvas-attachment';
// spec 20261216-0347-icon-library-manager D1: アイコン集の並びは置き場 ~/.fractal/icon-libraries.json（正典）・変わったら知らせ
import { onIconLibrariesChanged } from './shared/icon-library-store';
import { hostIconLibraries } from './iconLibraryPanel';
import { getNotesWebviewContent } from './notesWebviewContent';
import { getNotesMigrationGateContent } from './notesMigrationGate';
import { t, getWebviewMessages, initLocale } from './i18n/messages';
import { SidePanelManager } from './shared/sidePanelManager';
import { resolveResourceRoots, findOutOfRangeImages } from './shared/resource-roots';
import { NotesMdMainManager } from './shared/notesMdMainManager';
import { isViewerTarget, VIEWER_SIZE_LIMIT, viewerViewType } from './shared/viewer-target';
import { buildInAppFileLinkForFolder } from './shared/viewer-inapp-link';
import { s3NoteSyncTarget, S3_SYNC_TEXTS, s3SyncBaseEstablished, listS3NoteNames, s3LocationHasObjects } from './notes-s3-sync';
import { gdriveNoteSyncTarget, gdriveErrorText, gdriveSyncBaseEstablished, GDRIVE_SYNC_TEXTS } from './notes-gdrive-sync';
import { GoogleDriveAccount, type GoogleDriveStatus } from './gdrive-account';
import { listDriveNotes, createDriveNoteFolder, getDriveNoteFolder, freeNoteFolderName, driveNoteFolderHasContent, type DriveNoteFolder } from './gdrive-layout';
import type { DriveApi } from './gdrive-api';
import { GDriveFolderMissingError } from './gdrive-sync-remote';
import { readNoteSyncLocation, syncLocationString, parseGDriveLocation, readNoteSyncLocationForPrune, writeNoteSyncLocation, type NoteSyncLocation } from './note-sync-location';
import {
    defaultS3BucketPathFor, normalizeS3BucketPath, fractalS3Location, fractalS3Root, fractalS3BucketPath, needsSameNameQuestion, isFreshNoteFolder,
    FRACTAL_ROOT_NAME,
} from './note-sync-layout';
import { createS3 } from './shared/s3-sdk-client';
import type { NewNoteFolderOptions } from './notesFolderProvider';
import { RemoteLedgerMissingError, type NoteSyncTarget, type SyncDeps, type SyncProgress } from './sync-operations';
import { syncProgressText, syncSummaryText, syncSkippedText, syncOverlayTexts, type SyncTexts } from './sync-notices';
import { pruneSyncBases, defaultSyncBaseRoot, SyncBaseBusyError } from './sync-base';
import { readNoteS3BucketPath } from './s3-sync-base';
import { AutoSyncScheduler, AUTO_SYNC_DEFAULT_DELAY_SECONDS, createFsWatch, dirtyDocumentRelPaths, autoSyncPathKey, type AutoSyncNotice, type AutoSyncOutcome, type AutoSyncRunContext, type AutoSyncStatus, type AutoSyncWatchHandle, type HeldDeletes } from './sync-auto';
import {
    readInterimGlobalSync, asAutoSyncOverride, effectiveAutoSync, effectiveSyncLocation, readAutoSyncOverride, writeAutoSyncOverride, reconcileAutoSyncOverrides,
    globalSyncLocationFor, hasNoteSyncLocation, matchesGlobalLocation, globalS3Setting,
    type GlobalSyncSettings, type GlobalSyncLocation, type EffectiveAutoSync, type SyncTargetKind,
} from './sync-settings';
import { awsCredentialSource, awsErrorMessage, readAwsSettings, resolveAwsRegion } from './shared/aws-settings';
import { awsErrorTexts } from './shared/translate-host';
import { getTranslateLangs, onDidChangeTranslateLangs } from './shared/translate-langs';
import { importMdFiles } from './shared/markdown-import';
import { importFiles } from './shared/file-import';
import { runFolderImportWithDialog, runSendToOutlinerWithDialogs, notifyBatchOutcome, resolveSendToOutlinerTarget, importDroppedFoldersIntoOut } from './shared/folder-import-host';
import { prependImportEntriesToOutData, BatchLimitVerdict } from './shared/folder-import';
import { runFolderExportWithDialog, runSendNodesToFolderLink } from './shared/folder-export-host';
import { ExportNode } from './shared/folder-export';
import { processDropFilesImport, processDropVscodeUrisImport, createDropImportHandler, DropImportItem, partitionDroppedUris, materializeDroppedFolder, DroppedFolderPayload } from './shared/drop-import';
import { DropStreamHost } from './shared/drop-stream-host';
import { parseDataUrl, mimeToExt } from './shared/data-url-image-extractor';
import { safeResolveUnderDir, safeResolveUnderFolderRoot } from './shared/path-safety';
import { linkedfdRootsOf, crossesLinkedfdBoundary } from './shared/linkedfd-boundary';
import { dbLinkUrlOf } from './shared/outliner-dblink-host';
import { onRelationsChanged, scheduleMissingRefresh } from './shared/outline-relations-host';
import { transferMdWithAssets, mdCoords, makeTransferCoords, copyMdPasteAssets, generateUniqueFileNamePreserving, copyFileEntity, HtmlAssetOutcome } from './shared/paste-asset-handler';
import { isHtmlFileName, htmlDestForNote } from './shared/html-asset-transfer';
import { notifyHtmlAssetResults, notifyDropWithoutPath, queueHtmlAssetResults, queueDropWithoutPath } from './shared/html-asset-notify';
import { htmlEmbedAllowUris } from './fileViewerContent';
import { exportViewerFile } from './fileViewerProvider';
import { createFolderViewAutoReload } from './shared/folder-view-autoreload';
import { openFileExternalOrDownload } from './shared/open-external-or-download';

import { runNotesCleanup } from './notesCleanupCommand';
import { emptyCleanupReport } from './shared/notes-asset-mover';
import { sourceCleanupWarnings } from './shared/cleanup-reasons';
import { runExportBundle, runExportOutlinerNodesBundle } from './shared/export-bundle-host';
import { revealMdLinkTarget, runExportMdSelectionBundle, runExportMdSelectionFolder } from './shared/md-link-actions-host';
import { MdLinkResolvers } from './shared/md-selection-export';
// FR-PDF-08 / TASK-11: md → PDF export の VS Code 依存 deps 生成は outlinerProvider に集約済み。
// editorProvider が既に同 import を使う先例に倣う（outlinerProvider は notes/editor を import し返さないため新規循環なし）。
import { buildPdfExportDeps } from './outlinerProvider';
import { runExportMdToPdf, PdfPanelLike } from './shared/pdf-export-host';
import { resolveImagesDirForMd, resolveFilesDirForMd, resolvePagesDir, resolvePageFilePath, resolveImagesDir, resolveFilesDir, resolveMdFilesDir } from './shared/flat-layout';
import { DrawioWatcherRegistry, extractDrawioReferences, createDrawioFileWatcher } from './shared/drawioWatcher';
import { copyImageToClipboard, openImageInNewTab } from './shared/image-clipboard';
import { buildUniqueDrawioName } from './shared/drawioTemplate';
// spec 20261216-0102-mcp-remaining-parity D1: md のリンクの Duplicate・draw.io のひな形の正典（MCP の fractal_attach も同じ関数）
import { duplicateMdLinkEntity, createPlaceholderDrawio } from './shared/md-link-ops';
import { getCurrentTheme } from './shared/vscode-settings-provider';
import { moveSubtreeToOtherOut, OutDoc } from './shared/out-node-move';
import { importMdItemIntoOutCore, importOutPageNodeAsMdCore, moveOutNodesIntoOtherOutCore, readOutForRewrite } from './shared/notes-ops-core';
import { buildLlmsTxt, LlmsTxtTreeNode } from './shared/llms-txt-builder';
import {
    toMarkdownPath,
    ensureDirectoryExists,
    generateUniqueFileName,
} from './editorProvider';
import { saveDroppedMdAsSubpage, saveDroppedMdAsSubpageFromPath, dataUrlToUtf8, resolveSubpageTitle } from './shared/md-subpage-utils';

/**
 * spec 20261207-1323-cleanup-reference-safety D6: webview に保存待ちの編集を送らせたときの返事を待つ上限（ms）。
 * webview の debounce（outliner 1000ms・md 300ms）を待つのではなく、すぐ送らせた返事なので短くてよい（固まった webview で待ちすぎない）
 */
const FLUSH_ACK_TIMEOUT_MS = 2000;
/**
 * 同じ（D6）: 返事より前に届いた message の処理（md の TextDocument 保存・canvas の保存など）を待つ上限（ms）。処理が止まっていても
 * （ユーザーの返事を待つ画面・自分を待つ循環）、書き出しを待ちすぎない（Clean Unused Files・Move to Other Note を止めない）
 */
const FLUSH_INFLIGHT_TIMEOUT_MS = 5000;

/**
 * NotesEditorProvider — WebviewPanel で Notes エディタを開く
 * 複数パネル対応: 各パネルが独立したfileManager/watcher/disposablesをクロージャで保持
 */
/**
 * FR-VSP-01（sprint 20260822-051129）: note md（メインペイン）の 📎 pdf/html click を
 * sidepanel file viewer で開く seam（md subpage click と対称の体験）。
 * viewer 不能（50MB 超・実体なし・throw）は openExternal 縮退（従来のフォールバック順序を維持）。
 * 依存注入で unit から behavioral 検証（TC-VSP-01a）。
 */
/**
 * FR-FTB-02 / NFR-FTB-01: 「webview 内タブで開く」ときの kind 決定（**唯一の判定点**）。
 *
 * - `kindHint` 省略 = 既存 3 呼び出し元（sidepanel「Open in tab」/ tree の md・.out メニュー / openPageInTab）:
 *   従来どおり拡張子で `.out` / md の 2 値に落ちる（**既存挙動を 1 バイトも変えない**）。
 * - `kindHint === 'file'` = sprint 20260906-024639 の新経路（tree の file item / outliner の 📎 node）:
 *   `isViewerTarget` と `VIEWER_SIZE_LIMIT`（`shared/viewer-target.ts` の唯一の判定点）だけを使い、
 *   viewer 非対象 / 上限超は **タブを作らず縮退**（FR-FTB-03 — 呼び出し側が OS 既定アプリへ）。
 *
 * vscode API に触らない純関数として export する（host 実コードを unit spec からそのまま検証するため）。
 */
export type FileTabResolution =
    | { kind: 'md' | 'out' | 'canvas' }
    | { kind: 'file'; viewerKind: string }
    | { degrade: 'not-viewer' | 'too-large' };

export function resolveWebviewTabKind(
    filePath: string,
    kindHint?: 'file',
    statSize?: number | null,
): FileTabResolution {
    if (kindHint !== 'file') {
        // spec 20261201-1713-canvas D3: .canvas は canvas のタブ
        if (/\.canvas$/i.test(filePath)) { return { kind: 'canvas' }; }
        return { kind: /\.out$/i.test(filePath) ? 'out' : 'md' };
    }
    const vk = isViewerTarget(path.basename(filePath));
    if (!vk) { return { degrade: 'not-viewer' }; }
    if (typeof statSize === 'number' && statSize > VIEWER_SIZE_LIMIT) { return { degrade: 'too-large' }; }
    return { kind: 'file', viewerKind: vk };
}

export async function openNotesMdAttachmentViaSidePanel(
    deps: { tryOpenSidePanelViewer(absPath: string): Promise<boolean>; openExternal(absPath: string): void },
    absPath: string
): Promise<void> {
    try {
        if (await deps.tryOpenSidePanelViewer(absPath)) { return; }
    } catch { /* 縮退 */ }
    deps.openExternal(absPath);
}

/**
 * FR-FVT-01 / DOM-TransferDoneSignal（sprint 20260930-192647）: linkedfd の移動・複製要求を処理し、
 * **結末（成功 / false / 例外 / verdict 非 ok）によらず** `folderViewTransferDone` を 1 回だけ webview へ送る。
 * webview の進行中フラグ（INV-11）は一覧再送でも解除されるが、no-op・失敗・件数ゲート拒否では一覧が来ないため
 * こちらを確実な解除契機にする。dispose 後の postMessage 失敗は握りつぶす（処理本体の結果を変えない）。
 * platform 実装はクロージャ内にあり seam が無いので、テストのために module レベルで export する。
 */
export async function runFolderViewTransfer<T>(
    senderRef: { postMessage(message: unknown): unknown },
    folderLinkId: string,
    run: () => Promise<T>
): Promise<T> {
    try {
        return await run();
    } finally {
        try { senderRef.postMessage({ type: 'folderViewTransferDone', folderLinkId }); } catch { /* webview disposed */ }
    }
}

/** spec 20261211-1506-s3-auto-sync D6: 自動同期の知らせを出す（ボタンの無い通知 — 聞かない） */
function showAutoSyncNotice(n: AutoSyncNotice): void {
    if (n.level === 'error') { void vscode.window.showErrorMessage(n.text); } else { void vscode.window.showWarningMessage(n.text); }
}

/** Notes のツリー（NotesFolderProvider）のうち provider が使う所 */
interface NotesFolderTree {
    refresh(): void;
    getFolders(): string[];
    getAllFolders(): string[];
    getRegistryStates?(): Array<{ error?: string }>;
    /** 今の登録を globalState と .fractal から読み直したもの（自動同期の上書きの片付け — 無ければ getAllFolders・getRegistryStates） */
    readRegistrationsFresh?(): { notes: string[]; complete: boolean };
    /** spec 20261214-0000-gdrive-sync D7: 新しい Note のフォルダ（置き場所と名前を聞いて作り、登録する — S3 / Google Drive にあるノートを開く） */
    newNoteFolder?(o: NewNoteFolderOptions): Promise<string | undefined>;
}

/** 文の {名前} を埋める */
function fillText(template: string, vars: Record<string, string>): string {
    let s = template;
    for (const [k, v] of Object.entries(vars)) { s = s.split(`{${k}}`).join(v); }
    return s;
}

/**
 * spec 20261214-0000-gdrive-sync D7: 同じ名前のノートへの答え（same = ほかの端末の同じノート — それと同期する・作ったばかりの note なら受け取る /
 * different = 別のノート — <名前>-2 にする / cancel = 何もしない）
 */
type SameNameAnswer = 'same' | 'different' | 'cancel';

/**
 * 手動の同期の操作の付け足し（runManualNoteSync）。spec 20261214-0000-gdrive-sync D7（2026-12-14 のレビュー）:
 *  - afterSuccess: 最後まで終わったときだけ、開き直す前に呼ぶ（受け取った・同じノートとして同期した note の同期先を outline.note に書く）
 *  - sameNote: 「ほかの端末の同じノート」と答えた中身のある note — 基準を空のまま「同期した」にしてから同期する（newer-wins にしない）
 *  - requireFresh: 作ったばかりの note に受け取る（Local Delete & Download）— 保存待ちを書き出してから作ったばかりのままかを確かめ、手元を消す
 *    直前にもう一度確かめる（違えば何も消さずに止める）。手元のものは消さずに OS のゴミ箱へ
 *  - onError: 失敗したとき（Drive のフォルダが見えない — 「つなぎ直す」を出す）
 *  - flushWebview: 画面の保存待ち（webview の debounce）も書き出してから（spec 20261214-1335-sync-global-defaults D6 — すべて同期は画面の
 *    ボタンを押さないので、画面が送る前の編集を host から書き出させる: ボタンの道は bridge が送る前に書き出す — L-20261105-batch-path-invariants）
 *  - report: すべて同期の間（D6・2026-12-14 のレビュー）— 確かめ（削除・保存していない文書）にノートの名前を出し、ノートごとの知らせはその場で
 *    出さずに集める（最後のまとめにノートの名前つきで入れる）
 */
interface ManualSyncOptions {
    afterSuccess?: () => void;
    sameNote?: boolean;
    requireFresh?: boolean;
    onError?: (err: unknown) => void;
    flushWebview?: boolean;
    report?: SyncAllReport;
}

/** すべて同期の 1 つのノートの知らせの受け口（ノートの名前・集めた知らせ） */
interface SyncAllReport {
    name: string;
    notices: Array<{ level: 'info' | 'warning' | 'error'; text: string }>;
}

/**
 * S3 / Drive の同期をはじめるときの付け足し（startS3ManualSync・startGDriveSync — spec 20261214-1335-sync-global-defaults）:
 *  - adoptGlobal: 全体の同期先での最初の同期・「全体の同期先に合わせる」（D1）— 最後まで同期できたら、その同期先（同じ名前で「別のノート」に
 *    したら <名前>-N）を outline.note に書く（S3 にするときは Drive のフォルダを外す）
 *  - flushWebview・report: ManualSyncOptions と同じ（すべて同期）
 *  - firstSendApproved: この PC で初めて送る行き先（D9）のうち、すべて同期がまとめて確かめた行き先の見せ方（confirmFirstSendAll）。同じ行き先なら
 *    1 つずつは聞かない（確かめた後で行き先が変わったら — AI が同期先を書き換えたなど — 聞き直す）
 */
interface StartSyncOptions {
    adoptGlobal?: boolean;
    flushWebview?: boolean;
    report?: SyncAllReport;
    firstSendApproved?: string;
}

/**
 * すべて同期（D6）の 1 つのノートの結果: synced = 同期した / held = 止めた（削除を止めた・確かめを閉じた — 決めるのを待っている。「同期した」に
 * 数えない — 2026-12-14 のレビュー）/ skipped = 飛ばした / failed = 失敗 / notRun = すべて同期をやめたので同期していない。details = その
 * ノートの同期の知らせ（その場では出さず、最後のまとめにノートの名前つきで入れる）
 */
export interface SyncAllEntry {
    note: string;
    name: string;
    status: 'synced' | 'held' | 'skipped' | 'failed' | 'notRun';
    reason?: string;
    details?: Array<{ level: 'info' | 'warning' | 'error'; text: string }>;
}

/** 何も送らない sender（開いていないノートの同期 — 画面が無い） */
const NO_SENDER: NotesSender = { postMessage: () => undefined };

/** 同期の知らせ（すべて同期の間は集める — report。ふだんは VS Code の通知 / デスクトップ版の toast） */
function tellSync(report: SyncAllReport | undefined, level: 'info' | 'warning' | 'error', text: string): void {
    if (report) {
        report.notices.push({ level, text });
        return;
    }
    if (level === 'error') { void vscode.window.showErrorMessage(text); } else if (level === 'warning') { void vscode.window.showWarningMessage(text); } else { void vscode.window.showInformationMessage(text); }
}

/** すべて同期の間の確かめの文（どのノートの話か — ノートの名前を前に: syncAllAboutNote）。ふだんはそのまま */
function aboutNote(report: SyncAllReport | undefined, question: string): string {
    return report ? fillText(t('syncAllAboutNote'), { name: report.name, text: question }) : question;
}

/** 作ったばかりの note に受け取る前に、その note に書いたものができた（D7 — 何も消さずに止める） */
class NoteNoLongerFreshError extends Error {
    constructor(notePath: string) {
        super(`The note is no longer empty: ${notePath}`);
        this.name = 'NoteNoLongerFreshError';
    }
}

export class NotesEditorProvider {
    // 開いているパネルを追跡（folderPath → { panel, postMessage, fileManager, openPage }）
    private openPanels = new Map<string, {
        panel: vscode.WebviewPanel;
        postMessage: (msg: any) => void;
        fileManager: NotesFileManager;
        openPage?: (filePath: string) => Promise<void>;
        /** spec 20261207-1323-cleanup-reference-safety D6: この panel の保存待ちの編集（webview の debounce・host の debounce）を disk へ書き出す */
        flushPendingSaves?: () => Promise<void>;
        /**
         * spec 20261211-1506-s3-auto-sync D4: 自動同期が手元に書いた・消したファイル（note からの relPath）を、外からの変更（MCP が書いたとき）と
         * 同じ watcher の受け口で画面・ツリーへ出す（alsoTree = ツリーも読み直す — 同期の間に止めていた読み直し）
         */
        applySyncedFiles?: (relPaths: string[], alsoTree?: boolean) => void;
        /**
         * 同期（自動・手動）の間に止めた、watcher からのツリーの読み直し・自動同期が書いたファイル（2026-12-11 のレビュー — 同期の途中で台帳を
         * 読み直すと、まだ届いていない md・.out の項目を syncStructureWithDisk が外して書き戻す）。同期が終わったら flushAfterSync で 1 回出す
         */
        syncDeferred?: { tree: boolean; note: boolean; files: Set<string> };
        flushAfterSync?: () => void;
        /** デスクトップ版: その note が出ていない間の自動同期の知らせ（出たときに出す — メッセージボックスにしない。D4） */
        heldNotices?: Array<{ level: 'warning' | 'error'; text: string }>;
    }>();

    /**
     * spec 20261207-1323-cleanup-reference-safety D6: 開いている全 Notes パネルの保存待ちの編集を disk へ書き出す
     * （Clean Unused Files が数える前・消す前。貼ったばかりの画像を指す .out・md・canvas の編集を数え落とさない — CEN-12 / CU-14）
     */
    public async flushPendingSaves(): Promise<void> {
        await Promise.all(Array.from(this.openPanels.values()).map(async (e) => {
            try {
                if (e.flushPendingSaves) { await e.flushPendingSaves(); } else { e.fileManager.flushSave(); }
            } catch (err) {
                console.warn('[NotesEditorProvider] flushPendingSaves failed:', err);
            }
        }));
    }

    /** v0.207.34: Cmd+\ で右パネル toggle — active な notes panel に message 送信 */
    public sendToggleSidebar(): void {
        for (const entry of this.openPanels.values()) {
            if (entry.panel.active) {
                entry.panel.webview.postMessage({ type: 'toggleSidebar' });
                return;
            }
        }
    }

    /**
     * FR-PDF-01: PDF エクスポートの対象 panel（Notes）。
     * openPanels 走査で active な panel を返す。アクティブタブ md / sidepanel md の
     * どちらか・filePath は webview 返信を正とする（design §2）ため filePath は返さない。
     */
    public getActivePanelForPdf(): { panel: vscode.WebviewPanel; filePath?: string } | undefined {
        for (const entry of this.openPanels.values()) {
            if (entry.panel.active) {
                return { panel: entry.panel };
            }
        }
        return undefined;
    }

    // FR-NT-03 / FR-MV-01: Notes Folder ツリー provider への参照 (ツリー更新 + 移動先一覧に使う)
    /**
     * FR-FV-06 note 面（sprint 20260815-075428）: viewer 対象（.html/.pdf）ならメインペインに
     * viewer を表示する message を送る。判定は shared isViewerTarget（唯一の判定点）。
     * 50MB 超・判定/送信の例外は false（呼び出し元が openExternal に縮退 — FR-FV-07 / ARCH-5）。
     */
    private tryShowNoteViewer(panel: vscode.WebviewPanel, senderRef: NotesSender, filePath: string, find?: { findQuery?: string; locHint?: string }): boolean {
        try {
            const kind = isViewerTarget(path.basename(filePath));
            if (!kind) { return false; }
            const stat = fs.statSync(filePath);
            if (stat.size > VIEWER_SIZE_LIMIT) { return false; }
            senderRef.postMessage({
                type: 'showNoteViewer',
                kind,
                fileName: path.basename(filePath),
                filePath,
                fileUri: panel.webview.asWebviewUri(vscode.Uri.file(filePath)).toString(),
                // FR-VFB-04: 横断検索ヒット経由の open は検索語を同乗（viewer が自動 find）
                findQuery: (find && find.findQuery) || '',
                locHint: (find && find.locHint) || '',
                // spec 20261119-1746 SEC-1: html は host が実体で確かめた埋め込みの一覧（viewer はこれに載るものだけ埋め込む）
                ...(kind === 'html' ? { embedAllow: htmlEmbedAllowUris(panel.webview, filePath) } : {}),
            });
            return true;
        } catch {
            return false;   // 縮退 — viewer の障害が従来経路を壊さない（NFR-FV-01）
        }
    }

    private folderProvider?: NotesFolderTree;
    /** spec 20261207-1238-s3-sync-merge: note ごとに最後に知らせた「飛ばしたもの」（同じなら同期のたびに通知を出さない） */
    private readonly syncSkipNotice = new Map<string, string>();
    public setFolderProvider(fp: NotesFolderTree): void {
        this.folderProvider = fp;
    }

    /**
     * spec 20261211-1506-s3-auto-sync: 自動同期の数え方（host の 1 か所 — VS Code の Notes とデスクトップ版は同じこのコードを動かす。
     * L-20261027-mcp-mirror-drift）。初めて note を開いたときに作り、設定の変更を聞く。spec 20261214-0000-gdrive-sync D5: 同期先（S3・Drive）に
     * 共通 — note の同期先は noteSyncLocation、そこでの操作は syncTargetFor が決める
     */
    private autoSync: AutoSyncScheduler | null = null;

    private getAutoSync(): AutoSyncScheduler {
        if (this.autoSync) { return this.autoSync; }
        const scheduler = new AutoSyncScheduler({
            // 秒数（全体で共通）は実効の設定の 1 か所から（globalSyncFor — Tools タブに出す notesSyncSettings と同じ読み方: 2026-12-14 のレビュー。
            // 前は設定 fractal.s3AutoSyncDelay を直に読んだ — 全体の設定の読み方を差し替えると画面と数え方がずれた）。オン・オフは note ごとの
            // autoEnabled（下 — enabled は autoEnabled が無いときだけ使われる）
            settings: (note) => {
                const g = this.globalSyncFor(note || '');
                return { enabled: g.enabled && g.autoSync, delaySeconds: g.delaySeconds };
            },
            // D2: note ごとのオン・オフ（この PC の実効の自動同期 — ノートの上書き → 全体が有効なら全体の自動同期 → オフ）
            autoEnabled: (note) => this.effectiveAutoFor(note).on,
            bucketPath: (note) => this.noteSyncLocation(note),
            watch: (note, onChange, onError) => this.watchNoteFolderForAutoSync(note, onChange, onError),
            runAuto: (note, ctx) => this.runBackgroundNoteSync(note, ctx),
            status: (note, st) => this.postAutoSyncStatus(note, st),
            // D6: 聞かない（ボタンの無い通知 — デスクトップ版は toast。その note が出ていない間は持っておく — notifyAutoSync）
            notify: (note, n) => this.notifyAutoSync(note, n),
            t,
            // ノートの題（開いていないノートは outline.note から読む — 起動したときの同期のまとめた知らせ・一覧と同じ名前）
            noteLabel: (note) => this.noteLabelOf(note),
            // 2026-12-11 のレビュー: 同期の基準ができるまで自動同期はしない（最初の同期はボタン — 基準の無い同期は newer-wins）
            established: (note, location) => this.syncTargetFor(note, location).established(),
            texts: (note) => this.syncTextsFor(note),
            // 同期の間に止めていた watcher からのツリーの読み直し・自動同期が書いたファイルを、同期が終わってから 1 回出す
            runEnded: (note) => {
                const entry = this.openPanels.get(note);
                if (entry && entry.flushAfterSync) { entry.flushAfterSync(); }
            },
        });
        this.autoSync = scheduler;
        // D1: 設定を変えたら（オン・オフ・秒数）見張りを張る・やめ、状態を出し直す（秒数は次の数え始めから使う）。spec 20261214-1335-sync-global-defaults:
        // 開いている Notes の Tools タブの同期の欄（実効の自動同期）も出し直す（S3 の置き場所は Fractal の設定 — 2026-12-15 の改め: 設定には無い）
        try {
            const sub = vscode.workspace.onDidChangeConfiguration((e) => {
                const auto = e.affectsConfiguration('fractal.s3AutoSync') || e.affectsConfiguration('fractal.s3AutoSyncDelay');
                if (auto) { scheduler.refresh(); this.postSyncSettingsToAll(); }
            });
            this.context.subscriptions.push(sub, { dispose: () => scheduler.dispose() });
        } catch (e) {
            console.warn('[Notes] S3 auto sync: could not listen to the settings:', e);
        }
        return scheduler;
    }

    /** fs.watch が見張れなくなった note（inotify の上限など — 張り直すときは VS Code の watcher にする） */
    private readonly autoSyncNativeWatchFailed = new Set<string>();

    /**
     * 自動同期の見張り（D2）: Node の fs.watch（recursive — OS の仕組みで workspace の外でも上がる。ADRL-0084 と同じ）。張れない OS
     * （recursive の無い古い Node の Linux）・張ったあとに見張れなくなった note では VS Code の watcher。見張れなくなったら onError
     * （数え方が状態に出して張り直す — 2026-12-11 のレビュー）
     */
    private watchNoteFolderForAutoSync(
        notePath: string,
        onChange: (relPath: string | null) => void,
        onError?: (err: unknown) => void,
    ): AutoSyncWatchHandle | null {
        if (!this.autoSyncNativeWatchFailed.has(notePath)) {
            const native = createFsWatch(fs)(notePath, onChange, (e) => {
                this.autoSyncNativeWatchFailed.add(notePath);
                if (onError) { onError(e); }
            });
            if (native) { return native; }
        }
        try {
            const w = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(vscode.Uri.file(notePath), '**/*'));
            const relOf = (u: vscode.Uri) => onChange(path.relative(notePath, u.fsPath).split(path.sep).join('/'));
            const subs = [w.onDidCreate(relOf), w.onDidChange(relOf), w.onDidDelete(relOf)];
            return { dispose: () => { for (const d of subs) { d.dispose(); } w.dispose(); } };
        } catch (e) {
            console.warn('[Notes] S3 auto sync: could not watch the note folder:', e);
            return null;
        }
    }

    /** D6: 自動同期の状態を Notes のパネルへ（同期ボタンのそばに出す — focus は取らない） */
    private postAutoSyncStatus(notePath: string, status: AutoSyncStatus): void {
        const entry = this.openPanels.get(notePath);
        if (!entry) { return; }
        try { void entry.panel.webview.postMessage({ type: 'notesS3AutoSyncStatus', ...status }); } catch { /* 閉じた panel */ }
    }

    /**
     * D6 の知らせ（聞かない — ボタンの無い通知）。デスクトップ版は、ボタンの無い通知も、作業中のウィンドウにその note が出ていない
     * （最小化・隠した・ほかの note を見ている）とメッセージボックスになる（electron/src/main/ui.ts）— 人が操作していないときに走る自動同期が
     * フォーカスを奪わないように、その note のパネルが作業中のウィンドウに出るまで持っておき、出たときに出す（D4 — 2026-12-11 のレビュー。
     * そのときは toast）。閉じたら捨てる（状態は次に開いたときに出る）。VS Code は今のまま（右下の通知）
     */
    private notifyAutoSync(notePath: string, n: AutoSyncNotice): void {
        if (!/fractal/i.test(String(vscode.env.appName || ''))) {
            showAutoSyncNotice(n);
            return;
        }
        const entry = this.openPanels.get(notePath);
        if (!entry) { return; }
        let active = false;
        try { active = !!entry.panel.active; } catch { active = false; }
        if (active) {
            showAutoSyncNotice(n);
            return;
        }
        if (!entry.heldNotices) { entry.heldNotices = []; }
        entry.heldNotices.push(n);
        if (entry.heldNotices.length > 5) { entry.heldNotices.splice(0, entry.heldNotices.length - 5); }   // 新しいものだけ残す
    }

    /**
     * その note の同期先（自動同期が見る — outline.note に保存した場所）。無い・空なら null。spec 20261214-0000-gdrive-sync D4: 1 つの note の
     * 同期先は S3 か Drive のどちらか 1 つ — googleDriveFolder があれば `gdrive:<フォルダの id>`、無ければ S3 のバケットのパス s3BucketPath
     * （note-sync-location.ts）
     */
    private noteSyncLocation(note: string): string | null {
        const loc = readNoteSyncLocation(note);
        return loc ? syncLocationString(loc) || null : null;
    }

    /** 同期先（noteSyncLocation の文字列・S3 の手動の同期は Tools タブの入力欄のパス）での操作（`gdrive:<id>` = Google Drive・ほかは S3） */
    private syncTargetFor(folderPath: string, location: string): NoteSyncTarget {
        const folderId = parseGDriveLocation(location);
        return folderId ? this.gdriveSyncTarget(folderId, folderPath) : this.s3SyncTarget(location, folderPath);
    }

    /** その note の同期先の画面の文の鍵（自動同期の知らせ・状態 — Drive の note は Drive の文） */
    private syncTextsFor(note: string): SyncTexts {
        return readNoteSyncLocation(note)?.kind === 'gdrive' ? GDRIVE_SYNC_TEXTS : S3_SYNC_TEXTS;
    }

    // ────────────────────────────────────────────────
    // spec 20261214-1335-sync-global-defaults / ADR-0021: 全体の同期の設定（読み方は差し替え口）と、ノートごとの自動同期の上書き（この PC）
    // ────────────────────────────────────────────────

    /**
     * 全体の同期の設定の読み方（note ごとに引く）。2026-12-14 の改め: 全体 = そのノートの Fractal（.fractal の sync の欄）— extension がノート →
     * その Fractal の sync の読み方（sync-settings の fractalGlobalSync）を setGlobalSyncResolver で渡す。渡されていなければ（単体の試験）前の設定の
     * まま（readInterimGlobalSync — 全体の自動同期 = fractal.s3AutoSync・全体の同期先は無し）。実効の値の決め方（sync-settings.ts）は全体の設定を
     * 引数で受けるので、どこから読むかが変わっても変わらない
     */
    private globalSyncResolver: (note: string, fractal?: string) => GlobalSyncSettings =
        () => readInterimGlobalSync((k) => vscode.workspace.getConfiguration('fractal').get(k));

    /**
     * 全体の同期の設定の読み方を差し替える（extension — ノート → その Fractal の sync・unit）。開いている note の自動同期と同期の欄を出し直す。
     * fractal = その Fractal の設定で（Fractal の設定の画面のすべて同期 — そのノートがその Fractal に入っていれば: 2 回目のレビュー 7）
     */
    public setGlobalSyncResolver(resolver: (note: string, fractal?: string) => GlobalSyncSettings): void {
        this.globalSyncResolver = resolver;
        this.onGlobalSyncChanged();
    }

    /**
     * その Fractal の同期の設定の読み方（ノートでなく Fractal から — 2026-12-15 の改め: S3 にあるノートを開くときのその Fractal の S3 の置き場所）。
     * registry = その .fractal（Fractal の設定の画面から）・無ければ今 Notes に出している Fractal（Notes の見出し・コマンド）。extension が
     * setFractalSyncResolver で渡す（ノートの読み方と同じ fractalGlobalSync）。渡されていなければ（単体の試験）前の読み方（共通の設定だけ）
     */
    private fractalSyncResolver: (registry?: string) => GlobalSyncSettings =
        () => readInterimGlobalSync((k) => vscode.workspace.getConfiguration('fractal').get(k));

    public setFractalSyncResolver(resolver: (registry?: string) => GlobalSyncSettings): void {
        this.fractalSyncResolver = resolver;
    }

    /** その Fractal の同期の設定（registry — 無ければ今 Notes に出している Fractal。読めなければ共通の設定だけ） */
    private fractalSyncFor(registry?: string): GlobalSyncSettings {
        try {
            return this.fractalSyncResolver(registry);
        } catch (e) {
            console.warn('[Notes] could not read the sync settings of the Fractal:', e);
            return readInterimGlobalSync((k) => vscode.workspace.getConfiguration('fractal').get(k));
        }
    }

    /** その Fractal の S3 の置き場所（2026-12-15 の改め — その Fractal の s3Location だけ・空なら無い: sync-settings の 1 か所） */
    private s3SettingOf(global: GlobalSyncSettings): string {
        return globalS3Setting(global);
    }

    /**
     * その Fractal の設定の画面の S3 の場所の欄を開く（2026-12-15 の改め — S3 の置き場所は Fractal の設定だけ: 置き場所が無いときの案内）。file が
     * 無ければ今 Notes に出している Fractal（画面が決める）
     */
    private openFractalS3Settings(file?: string): void {
        void vscode.commands.executeCommand('fractal.openFractalSettings', file ? { file, focus: 's3Location' } : { focus: 's3Location' });
    }

    /**
     * 全体の同期の設定が変わった（設定・差し替え — 読み方の持ち主が呼ぶ）: 自動同期の見張りと、開いている Notes の同期の欄を出し直す（S3 のパスの欄の
     * 既定の同期先も — その Fractal の S3 の置き場所: 2026-12-15 の改め）
     */
    public onGlobalSyncChanged(): void {
        try { this.autoSync?.refresh(); } catch { /* 状態は次の変更で出る */ }
        this.postSyncSettingsToAll();
        this.postS3StatusToAll();
    }

    /** その note の全体の同期の設定（fractal = その Fractal の設定で。読めなければ使わない側 — 全体を使っていない） */
    private globalSyncFor(note: string, fractal?: string): GlobalSyncSettings {
        try {
            return fractal ? this.globalSyncResolver(note, fractal) : this.globalSyncResolver(note);
        } catch (e) {
            console.warn('[Notes] could not read the sync settings for all notes:', e);
            return { enabled: false, target: null, autoSync: false, delaySeconds: AUTO_SYNC_DEFAULT_DELAY_SECONDS };
        }
    }

    /** その note の実効の自動同期（D2 — この PC: ノートの上書き（globalState）→ 全体が有効なら全体の自動同期 → オフ） */
    private effectiveAutoFor(note: string): EffectiveAutoSync {
        return effectiveAutoSync(readAutoSyncOverride(this.context.globalState, note), this.globalSyncFor(note));
    }

    /**
     * その note の全体の同期先（D1 — S3 = その Fractal の S3 の置き場所の Fractal/<名前>（2026-12-15 の改め — 空なら無い）・Drive =
     * マイドライブの Fractal/<名前>）。global = そのノートの全体の設定（同じ読み方で引いたもの — すべて同期はその Fractal の設定）
     */
    private globalLocationOf(note: string, target: SyncTargetKind, global: GlobalSyncSettings): GlobalSyncLocation {
        return globalSyncLocationFor(target, note, this.s3SettingOf(global), (bp) => s3SyncBaseEstablished(note, bp));
    }

    /**
     * 全体の同期先が今は使えないわけ（画面の文 — D1: 使えなければ同期せず、わけを出す）。S3 = その Fractal の S3 の置き場所が無い・フォルダの名前が使えない /
     * Drive = この版で使えない・ログインしていない・フォルダの名前が使えない。使えるなら null
     */
    private async globalLocationProblem(loc: GlobalSyncLocation): Promise<string | null> {
        if (!loc.usable) { return t(loc.problem === 'noBucket' ? 'syncGlobalNoBucket' : 'syncGlobalBadName'); }
        if (loc.kind !== 'gdrive') { return null; }
        const problem = this.googleDrive().problem();
        if (problem) { return problem; }
        try {
            return (await this.googleDrive().status()).signedIn ? null : t('gdriveNeedsSignIn');
        } catch {
            return t('gdriveNeedsSignIn');
        }
    }

    /**
     * Tools タブで S3 の同期を押した note が、全体の同期先での最初の同期か（D1 — 同期先を持たない・全体が有効で同期先が S3・入力欄のパスが
     * 全体の同期先）。そうなら最後まで同期できたら、そのパスをノートに書く（ほかのパスは今までどおり「保存」で決める — ADR-0017）
     */
    private isGlobalFirstS3Sync(folderPath: string, bucketPath: string): boolean {
        if (hasNoteSyncLocation(readNoteSyncLocation(folderPath))) { return false; }
        const global = this.globalSyncFor(folderPath);
        if (!global.enabled || global.target !== 's3') { return false; }
        const loc = this.globalLocationOf(folderPath, 's3', global);
        return loc.usable && loc.kind === 's3' && normalizeS3BucketPath(loc.bucketPath) === normalizeS3BucketPath(bucketPath);
    }

    /** 同期先の画面に出す形（S3 = s3://…/ の URI・Drive = フォルダの名前 — 画面が「マイドライブ › Fractal › <名前>」にする） */
    private static locationView(loc: NoteSyncLocation): { kind: 's3'; uri: string } | { kind: 'gdrive'; name: string } {
        return loc.kind === 's3' ? { kind: 's3', uri: `s3://${normalizeS3BucketPath(loc.bucketPath)}/` } : { kind: 'gdrive', name: loc.folder.name };
    }

    /**
     * Tools タブの同期の欄の「このノート」の状態（notesSyncSettings — D5）: 全体（有効・同期先・自動同期・秒数）と、このノート（同期先・
     * 自動同期の上書きと実効の値・全体の同期先とそれが使えないわけ・全体の同期先の決まりの中か）
     */
    private async syncSettingsMessage(folderPath: string): Promise<Record<string, unknown>> {
        const global = this.globalSyncFor(folderPath);
        const override = readAutoSyncOverride(this.context.globalState, folderPath);
        const auto = effectiveAutoSync(override, global);
        const noteLoc = readNoteSyncLocation(folderPath);
        const has = hasNoteSyncLocation(noteLoc);
        const gl = global.enabled && global.target ? this.globalLocationOf(folderPath, global.target, global) : null;
        const problem = gl ? await this.globalLocationProblem(gl) : null;
        return {
            type: 'notesSyncSettings',
            // 実効の自動同期がオンでも、まだ動かないわけ（2026-12-14 のレビュー: 「今はオン」だけでは本当の様子が分からない）
            autoBlocked: auto.on ? this.autoSyncBlockedReason(folderPath) : null,
            // どの Fractal の設定か（2026-12-14 の改め — 画面に「Fractal「<名前>」」と出す。無ければ Fractal に入っていない）
            global: { enabled: global.enabled, target: global.target, autoSync: global.autoSync, delaySeconds: global.delaySeconds, fractal: global.fractal ? global.fractal.name : null },
            note: {
                hasLocation: has,
                location: has && noteLoc ? NotesEditorProvider.locationView(noteLoc) : null,
                matchesGlobal: has && noteLoc && global.target ? matchesGlobalLocation(noteLoc, global.target, this.s3SettingOf(global)) : false,
                autoOverride: override,
                autoEffective: auto.on,
                autoSource: auto.source,
                globalLocation: !gl ? null : gl.usable
                    ? (gl.kind === 's3' ? { kind: 's3', uri: `s3://${normalizeS3BucketPath(gl.bucketPath)}/` } : { kind: 'gdrive', name: gl.name })
                    : { kind: gl.kind },
                globalProblem: problem || '',
            },
        };
    }

    /**
     * 自動同期がオンでも、このノートでまだ動かないわけ（noLocation = 同期先が無い — 最初の同期で決まる / needsFirstSync = この PC でまだ一度も
     * 最後まで同期していない — 自動同期は最初の同期のあとから: ADR-0019）。動けるなら null
     */
    private autoSyncBlockedReason(folderPath: string): 'noLocation' | 'needsFirstSync' | null {
        const location = this.noteSyncLocation(folderPath);
        if (!location) { return 'noLocation'; }
        let established = false;
        try { established = this.syncTargetFor(folderPath, location).established(); } catch { established = false; }
        return established ? null : 'needsFirstSync';
    }

    /** その note の Tools タブへ同期の欄の状態を出す（sender が無ければ開いている panel へ — 無ければ何もしない） */
    private async postSyncSettings(folderPath: string, sender?: NotesSender): Promise<void> {
        const entry = this.openPanels.get(folderPath);
        const to: NotesSender | null = sender || (entry ? { postMessage: entry.postMessage } : null);
        if (!to) { return; }
        let msg: Record<string, unknown>;
        try {
            msg = await this.syncSettingsMessage(folderPath);
        } catch (e) {
            console.warn('[Notes] could not read the sync settings:', e);
            return;
        }
        try { to.postMessage(msg); } catch { /* 閉じた panel */ }
    }

    /** 開いている全部の Notes の同期の欄を出し直す（全体の設定・Drive のログインが変わった） */
    private postSyncSettingsToAll(): void {
        for (const folderPath of Array.from(this.openPanels.keys())) { void this.postSyncSettings(folderPath); }
    }

    /**
     * 開いている全部の Notes の S3 の欄（notesS3Status — 同期先の無いノートの既定の同期先は、その Fractal の S3 の置き場所・空なら無い:
     * 2026-12-15 の改め。画面は手で書き換えていない既定のパスだけを新しい既定にする）
     */
    private postS3StatusToAll(): void {
        for (const [folderPath, entry] of Array.from(this.openPanels.entries())) {
            try { this.postS3Status(folderPath, { postMessage: entry.postMessage }, entry.fileManager); } catch (e) { console.warn('[Notes] could not post the S3 status:', e); }
        }
    }

    /**
     * 同期先を書いた・外した note の Tools タブの同期の欄（S3 のパス・Drive のフォルダ・このノート）を出し直す（開いていなければ何もしない —
     * 全体の同期先での最初の同期・全体の同期先に合わせる・受け取ったノート）
     */
    private refreshSyncPanel(folderPath: string): void {
        const entry = this.openPanels.get(folderPath);
        if (!entry) { return; }
        const sender: NotesSender = { postMessage: entry.postMessage };
        try { this.postS3Status(folderPath, sender, entry.fileManager); } catch (e) { console.warn('[Notes] could not post the S3 status:', e); }
        void this.postGDriveStatus(sender, entry.fileManager);
        void this.postSyncSettings(folderPath, sender);
    }

    /** D2: ノートごとの自動同期の上書き（全体に従う / オン / オフ — この PC の globalState だけ。outline.note に書かない・ほかの PC に届かない） */
    private async setAutoOverride(folderPath: string, value: unknown): Promise<void> {
        try {
            // そのノートの今の同期先も覚える（フォルダを動かした・名前を変えたノートの上書きを見つける — reconcileSyncOverrides）
            await writeAutoSyncOverride(this.context.globalState, folderPath, asAutoSyncOverride(value), this.noteSyncLocation(folderPath));
        } catch (e) {
            console.warn('[Notes] could not save the auto sync choice of the note:', e);
        }
        try { this.autoSync?.refresh(folderPath); } catch { /* 状態は次の変更で出る */ }
        await this.postSyncSettings(folderPath);
    }

    /** 走っている・次に走る上書きの片付け（続けて呼ばれたら 1 回にまとめる） */
    private overrideReconcile: Promise<void> | null = null;
    private overrideReconcileAgain = false;
    /** この窓で前に片付けたときの登録（null = まだ — 一覧から外したとは読まない: 2 回目のレビュー） */
    private overrideRegistered: string[] | null = null;

    /**
     * 登録が変わった（extension が Notes の一覧の変更・起動したときに呼ぶ）: この窓で一覧から外すのを見たノート（前に片付けたときの登録との差）と
     * フォルダが無くなったノートの自動同期の上書きを消し、フォルダを動かした・名前を変えたノートの上書きは同じ同期先のノートへ移す（sync-settings の
     * reconcileAutoSyncOverrides）。一覧に入っていない（一覧に足さずに開いた）ノート・開いているノートの上書きは消さない。登録は片付けの前に
     * globalState と .fractal から読み直す（ほかの窓が足した一覧 — 2 回目のレビュー）。すべての一覧を読めないときは何もしない。消した・移した
     * 鍵のノートが開いていれば、Tools タブと自動同期を出し直す
     */
    public reconcileSyncOverrides(): Promise<void> {
        if (this.overrideReconcile) {
            this.overrideReconcileAgain = true;
            return this.overrideReconcile;
        }
        const run = async (): Promise<void> => {
            do {
                this.overrideReconcileAgain = false;
                const fp = this.folderProvider;
                if (!fp) { return; }
                let registered: string[];
                let complete: boolean;
                if (fp.readRegistrationsFresh) {
                    const fresh = fp.readRegistrationsFresh();
                    registered = fresh.notes;
                    complete = fresh.complete;
                } else {
                    const states = fp.getRegistryStates?.();
                    registered = fp.getAllFolders();
                    // 一覧が 1 つも無い（読み込む前を含む）・読めない一覧がある — 登録が分からない（消さない）
                    complete = !!states && states.length > 0 && states.every((st) => !st.error);
                }
                try {
                    const r = await reconcileAutoSyncOverrides(this.context.globalState, {
                        registered,
                        previous: this.overrideRegistered,
                        complete,
                        open: Array.from(this.openPanels.keys()),
                        exists: (p) => { try { return fs.statSync(p).isDirectory(); } catch { return false; } },
                        locationOf: (p) => this.noteSyncLocation(p),
                    });
                    if (r.registered) { this.overrideRegistered = r.registered; }
                    const touched = new Set<string>([...r.removed, ...r.moved.flatMap((m) => [m.from, m.to])]);
                    for (const note of Array.from(this.openPanels.keys())) {
                        if (!touched.has(path.resolve(note))) { continue; }
                        try { this.autoSync?.refresh(note); } catch { /* 状態は次の変更で出る */ }
                        void this.postSyncSettings(note);
                    }
                } catch (e) {
                    console.warn('[Notes] could not tidy the auto sync choices of the notes:', e);
                }
            } while (this.overrideReconcileAgain);
        };
        this.overrideReconcile = run().finally(() => { this.overrideReconcile = null; });
        return this.overrideReconcile;
    }

    /** spec 20261214-0000-gdrive-sync D1・D2: Google Drive のログインの状態（extension が 1 つ作って渡す — 渡されなければここで作る） */
    private gdrive: GoogleDriveAccount | null = null;

    public setGoogleDriveAccount(account: GoogleDriveAccount): void {
        this.gdrive = account;
        this.watchGoogleDrive(account);
    }

    private googleDrive(): GoogleDriveAccount {
        if (!this.gdrive) {
            this.gdrive = new GoogleDriveAccount(this.context);
            this.context.subscriptions.push(this.gdrive);
            this.watchGoogleDrive(this.gdrive);
        }
        return this.gdrive;
    }

    /** ログイン・ログアウト・ログインが使えなくなったら、開いている Notes のパネルに状態を出し直す */
    private watchGoogleDrive(account: GoogleDriveAccount): void {
        try {
            this.context.subscriptions.push(account.onDidChange(() => {
                for (const entry of this.openPanels.values()) { void this.postGDriveStatus({ postMessage: entry.postMessage }, entry.fileManager); }
                // spec 20261214-1335-sync-global-defaults D1: 全体の同期先が Drive なら、使えるか（ログイン）も変わる
                this.postSyncSettingsToAll();
            }));
        } catch (e) {
            console.warn('[Notes] Google Drive: could not watch the sign-in:', e);
        }
    }

    /**
     * Drive の状態を画面へ（notesGDriveStatus — 使えるか・ログイン・ログインを待っているか・アカウント・note の Drive のフォルダ。error = いまの
     * 操作の失敗の文。extra.folderMissing = note の Drive のフォルダが見えない・ゴミ箱の中 — 画面は「つなぎ直す」を出す。extra.signInFinished =
     * この panel が押したログインが終わった — 画面は押したときに立てた「待っている」を外す）
     */
    private async postGDriveStatus(sender: NotesSender, fileManager: NotesFileManager, error?: string, extra: { folderMissing?: boolean; signInFinished?: boolean } = {}): Promise<void> {
        // 開いていないノート（すべて同期 — 画面が無い）: 出す先が無い。その台帳も読まない（NotesFileManager の読み込みは台帳を書き直すことがある）
        if (sender === NO_SENDER) { return; }
        let st: GoogleDriveStatus;
        try {
            st = await this.googleDrive().status();
        } catch {
            st = { available: false, clientSource: null, signedIn: false, account: null, signingIn: false };
        }
        let folder: { id: string; name: string } | null = null;
        try { folder = fileManager.getGoogleDriveFolder() || null; } catch { folder = null; }
        try {
            sender.postMessage({
                type: 'notesGDriveStatus', ...st, folder, ...(error ? { error } : {}),
                ...(extra.folderMissing ? { folderMissing: true } : {}), ...(extra.signInFinished ? { signInFinished: true } : {}),
            });
        } catch { /* 閉じた panel */ }
    }

    /**
     * note の Drive のフォルダ（同期先）。開いている note はその panel の NotesFileManager から、開いていないノート（すべて同期）は outline.note を
     * 読むだけ（readNoteSyncLocation — S3 と同じ。NotesFileManager で読み込むと、同期の前に台帳を書き直すことがある: 2026-12-14 のレビュー）
     */
    private driveFolderOf(folderPath: string, fileManager: NotesFileManager): { id: string; name: string } | undefined {
        if (this.openPanels.get(folderPath)?.fileManager === fileManager) { return fileManager.getGoogleDriveFolder(); }
        const loc = readNoteSyncLocation(folderPath);
        return loc && loc.kind === 'gdrive' ? { id: loc.folder.id, name: loc.folder.name } : undefined;
    }

    /** Drive の操作の失敗を画面の状態にも出す（note の Drive のフォルダが見えない・ゴミ箱の中なら「つなぎ直す」— 2026-12-14 のレビュー） */
    private gdriveFailureToStatus(sender: NotesSender, fileManager: NotesFileManager): (err: unknown) => void {
        return (err) => {
            if (err instanceof GDriveFolderMissingError) { void this.postGDriveStatus(sender, fileManager, gdriveErrorText(err, t), { folderMissing: true }); }
        };
    }

    /**
     * その note の保存待ちの編集（webview の debounce・host の debounce）を disk へ書き出す（D7: 「作ったばかりで中身が無いか」を見る前 —
     * 2026-12-14 のレビュー: 打ってすぐ同期を押すと、保存待ちの間は「作ったばかり」に見え、受け取りがその内容を消した）
     */
    private async flushNoteSaves(folderPath: string, fileManager: NotesFileManager): Promise<void> {
        const entry = this.openPanels.get(folderPath);
        try {
            if (entry && entry.flushPendingSaves) { await entry.flushPendingSaves(); } else { fileManager.flushSave(); }
        } catch (e) {
            console.warn('[Notes] could not flush the pending saves:', e);
            try { fileManager.flushSave(); } catch { /* 書けなければ下の確かめが「中身あり」に倒す */ }
        }
    }

    /**
     * Drive の手動の操作（note の Drive のフォルダで — 道は S3 と同じ runManualNoteSync。フォルダが無ければ知らせて止める）。終わったら
     * その結果（すべて同期が数える — spec 20261214-1335-sync-global-defaults D6）
     */
    private runGDriveManual(
        op: 'sync' | 'remoteDeleteAndUpload' | 'localDeleteAndDownload',
        sender: NotesSender,
        fileManager: NotesFileManager,
        folderPath: string,
        opts: ManualSyncOptions = {},
    ): Promise<AutoSyncOutcome> {
        const folder = this.driveFolderOf(folderPath, fileManager);
        if (!folder) {
            const message = t('gdriveNotLinked');
            tellSync(opts.report, 'error', message);
            sender.postMessage({ type: 'notesS3Progress', phase: 'error', message });
            return Promise.resolve({ status: 'failed', reason: message });
        }
        return this.runManualNoteSync(op, GDRIVE_SYNC_TEXTS, () => this.gdriveSyncTarget(folder.id, folderPath), sender, fileManager, folderPath,
            { ...opts, onError: opts.onError || this.gdriveFailureToStatus(sender, fileManager) });
    }

    /** note の同期先を Drive のフォルダにする・外す（outline.note — ほかの端末にも同期で伝わる）。自動同期は同期先を読み直す */
    private linkGDriveFolder(fileManager: NotesFileManager, folderPath: string, folder: { id: string; name: string } | null): void {
        fileManager.saveGoogleDriveFolder(folder);
        try { this.autoSync?.refresh(folderPath); } catch { /* 状態は次の変更で出る */ }
        // spec 20261214-1335-sync-global-defaults D5: このノートの同期先が変わった — 「全体の同期先で同期します」・「全体の同期先に合わせる」を出し直す
        void this.postSyncSettings(folderPath);
    }

    /** Drive の口を使う操作（失敗は Drive の文で状態に添えて返す） */
    private gdriveAction(sender: NotesSender, fileManager: NotesFileManager, fn: () => Promise<void>): void {
        void (async () => {
            try {
                await fn();
            } catch (e) {
                await this.postGDriveStatus(sender, fileManager, gdriveErrorText(e, t), { folderMissing: e instanceof GDriveFolderMissingError });
            }
        })();
    }

    /** Google Drive の同期先（note の Drive のフォルダ — ログインした Drive の口で。失敗の文は Drive の文） */
    private gdriveSyncTarget(folderId: string, folderPath: string): NoteSyncTarget {
        const account = this.googleDrive();
        return gdriveNoteSyncTarget({
            folderId,
            localPath: folderPath,
            t,
            api: () => account.api(),
            problem: () => account.problem(),
        });
    }

    /** S3 の同期先（設定 fractal.aws* — キーが空なら AWS CLI と同じ認証。ADRL-0141 — は要るときに 1 回読む。失敗の文は AWS のエラーの文） */
    private s3SyncTarget(bucketPath: string, folderPath: string): NoteSyncTarget {
        return s3NoteSyncTarget({
            bucketPath,
            localPath: folderPath,
            readAws: () => readAwsSettings((k) => vscode.workspace.getConfiguration('fractal').get(k)),
            t,
            awsErrorText: (e) => awsErrorMessage(e, awsErrorTexts()),
        });
    }

    // ────────────────────────────────────────────────
    // spec 20261214-0000-gdrive-sync D6・D7: 同期をはじめる（同じ名前のノート）・S3 / Google Drive にあるノートを開く
    // ────────────────────────────────────────────────

    /**
     * 同期先に同じ名前のノートがもうある — ほかの端末の同じノートか（それと同期する。この note が作ったばかりで中身が無ければ受け取る）/
     * 別のノートか（<名前>-2 にする）を聞く（モーダル — 閉じたら何もしない）
     */
    private async askSameName(o: { kind: 's3' | 'gdrive'; name: string; next: string; fresh: boolean; location: string }): Promise<SameNameAnswer> {
        const same = t('syncSameNameSame');
        const different = fillText(t('syncSameNameDifferent'), { next: o.next });
        const message = fillText(t(o.kind === 's3' ? 'syncSameNameS3' : 'syncSameNameGDrive'), { name: o.name, location: o.location });
        const detail = fillText(t(o.fresh ? 'syncSameNameDetailFresh' : 'syncSameNameDetail'), { next: o.next });
        const pick = await vscode.window.showWarningMessage(message, { modal: true, detail }, same, different);
        return pick === same ? 'same' : pick === different ? 'different' : 'cancel';
    }

    /** D9 の行き先の見せ方: S3 = s3://<バケット>/<パス>/ */
    private s3FirstSendWhere(bucketPath: string): string {
        return `s3://${normalizeS3BucketPath(bucketPath)}/`;
    }

    /** D9 の行き先の見せ方: Google Drive = マイドライブ › Fractal › <名前>（i18n） */
    private gdriveFirstSendWhere(name: string): string {
        return fillText(t('syncFirstSendGDriveWhere'), { name });
    }

    /**
     * spec 20261216-0102-mcp-remaining-parity D9: この PC で初めて送る行き先（そのノートと同期先の組に同期の基準がまだ無い — sync-base）へは、
     * 手動の同期でも送る前に行き先を出して確かめる（モーダル — 閉じたら送らない）。誰が同期先を決めたか（自分・ほかの PC・AI の fractal_notes）に
     * 関係なく。同じ名前の確かめ（askSameName — こちらも行き先を出す）を出すときは呼ばない（1 回で済ませる）。すべて同期は先にまとめて聞く
     * （confirmFirstSendAll → start.firstSendApproved = 確かめた行き先）。まとめて聞けなかったノート（調べた後で相手が変わった）・確かめた後で行き先が
     * 変わったノート（AI が同期先を書き換えたなど）は 1 つずつ — ノートの名前つきで。
     * true = 送ってよい
     */
    private async confirmFirstSend(where: string, start: StartSyncOptions): Promise<boolean> {
        if (start.firstSendApproved !== undefined && start.firstSendApproved === where) { return true; }
        const send = t('syncFirstSendButton');
        const text = fillText(t('syncFirstSendMessage'), { location: where });
        const message = start.report ? fillText(t('syncAllAboutNote'), { name: start.report.name, text }) : text;
        const pick = await vscode.window.showWarningMessage(message, { modal: true, detail: t('syncFirstSendDetail') }, send);
        return pick === send;
    }

    /** D9 で送らなかった（確かめを閉じた）— 手動の同期の取り消しと同じ形（何も送っていない・作っていない） */
    private firstSendDeclined(sender: NotesSender): AutoSyncOutcome {
        try { sender.postMessage({ type: 'notesS3Progress', phase: 'cancelled', message: '' }); } catch { /* 閉じた panel */ }
        return { status: 'cancelled' };
    }

    /**
     * D9（すべて同期）: 当てはまるノートを一覧（名前と行き先）にして 1 回だけ聞く（モーダル）。true = 送ってよい（一覧のノートを同期する）/
     * false = 一覧のノートは送らずに飛ばす（ほかのノートは同期する）
     */
    private async confirmFirstSendAll(list: Array<{ name: string; where: string }>): Promise<boolean> {
        const MAX_LINES = 12;
        const lines = list.slice(0, MAX_LINES).map((x) => fillText(t('syncFirstSendAllLine'), { name: x.name, location: x.where }));
        if (list.length > MAX_LINES) { lines.push(fillText(t('syncFirstSendAllMore'), { count: String(list.length - MAX_LINES) })); }
        const send = t('syncFirstSendButton');
        const message = fillText(t('syncFirstSendAllMessage'), { count: String(list.length) });
        const pick = await vscode.window.showWarningMessage(message, { modal: true, detail: `${lines.join('\n')}\n\n${t('syncFirstSendAllDetail')}` }, send);
        return pick === send;
    }

    /**
     * D9（すべて同期の前に調べる）: そのノートの実効の同期先（syncNoteForAll と同じ決め方）が、この PC で初めて送る行き先なら、その見せ方
     * （s3://… / マイドライブ › Fractal › …）。同期の基準がある・同じ名前の確かめを出す（相手にもう中身のあるノートがある — そちらで聞く）・同期先が
     * 無い・使えない（同期の道がわけを出す）・調べられなかった（そのノートの同期の道が 1 つずつ確かめる）は null。driveNotes = Drive のノートの
     * 一覧（すべて同期の間に 1 回だけ取る）
     */
    private async firstSendTargetFor(note: string, fractal: string | undefined, cache: { driveNotes?: DriveNoteFolder[] }): Promise<string | null> {
        try {
            let isDir = false;
            try { isDir = fs.statSync(note).isDirectory(); } catch { isDir = false; }
            if (!isDir || await this.needsFlatMigration(note)) { return null; }
            const global = this.globalSyncFor(note, fractal);
            const eff = effectiveSyncLocation(readNoteSyncLocation(note), global, (target) => this.globalLocationOf(note, target, global));
            if (eff.source === 'none') { return null; }
            let s3Path: string | null = null;
            let linked: { id: string; name: string } | null = null;
            if (eff.source === 'note') {
                if (eff.location.kind === 's3') { s3Path = eff.location.bucketPath; } else { linked = eff.location.folder; }
            } else {
                const gl = eff.location;
                if (!gl.usable || await this.globalLocationProblem(gl)) { return null; }
                if (gl.kind === 's3') { s3Path = gl.bucketPath; }
            }
            if (s3Path !== null) {
                if (s3SyncBaseEstablished(note, s3Path) || this.s3SyncTarget(s3Path, note).problem()) { return null; }
                if (fractalS3Location(s3Path)) {
                    const s3 = createS3(readAwsSettings((k) => vscode.workspace.getConfiguration('fractal').get(k)));
                    if (needsSameNameQuestion({ established: false, remoteHasNote: await s3LocationHasObjects(s3, s3Path) })) { return null; }
                }
                return this.s3FirstSendWhere(s3Path);
            }
            if (this.googleDrive().problem()) { return null; }
            const api: DriveApi = await this.googleDrive().api();
            if (linked) {
                if (gdriveSyncBaseEstablished(note, linked.id) || await driveNoteFolderHasContent(api, linked.id)) { return null; }
                return this.gdriveFirstSendWhere(linked.name);
            }
            const name = path.basename(note);
            if (!cache.driveNotes) { cache.driveNotes = await listDriveNotes(api); }
            const same = cache.driveNotes.find((n) => n.name === name);
            if (!same) { return this.gdriveFirstSendWhere(name); }
            if (gdriveSyncBaseEstablished(note, same.id) || await driveNoteFolderHasContent(api, same.id)) { return null; }
            return this.gdriveFirstSendWhere(same.name);
        } catch (e) {
            console.warn('[Notes] could not check where this note goes for the first time:', note, e);
            return null;
        }
    }

    /**
     * S3 の手動の同期（Tools タブの「S3 同期」— 入力欄のパスで。保存は「保存」のボタン: ADR-0017）。`…/Fractal/<名前>` の同期先に、同じ名前の
     * ノートがもうあって（中身がある）、この note・同期先の基準が無いときは、勝手に混ぜずに聞く（D7。note がそのパスを outline.note に持っていても
     * 聞く — 2026-12-14 のレビュー）: 同じノート → 作ったばかりで中身の無い note なら受け取る（Local Delete & Download — 受け取った note の
     * 同期先はそのパスにする）・中身があれば基準を空のまま「同期した」にして混ぜる（sameNote — newer-wins にしない）/ 別のノート → `<名前>-2` の
     * 空いている名前で同期する（入力欄もそのパスにする — notesS3UseBucketPath。保存しない — 開き直すと既定の同期先がそのパスになる:
     * defaultS3BucketPathFor。保存したパスがほかの端末の別のノートの場所だったときだけ、同期できたら <名前>-2 に書き換える）。
     * spec 20261214-1335-sync-global-defaults: start.adoptGlobal = 全体の同期先での最初の同期・全体の同期先に合わせる（D1 — 最後まで同期できたら、
     * 使った同期先をノートに書く）・start.flushWebview = すべて同期（D6 — 画面の保存待ちも書き出す）。終わったら結果を返す（すべて同期が数える）。
     * spec 20261216-0102-mcp-remaining-parity D9: この PC で初めて送る行き先（この組の同期の基準が無い）は、同じ名前の確かめを出さないときに
     * 送る前に行き先を出して確かめる（confirmFirstSend — 閉じたら送らない）
     */
    private async startS3ManualSync(bucketPath: string, sender: NotesSender, fileManager: NotesFileManager, folderPath: string, start: StartSyncOptions = {}): Promise<AutoSyncOutcome> {
        let use = bucketPath;
        let op: 'sync' | 'localDeleteAndDownload' = 'sync';
        let opts: ManualSyncOptions = {};
        let askedSameName = false;
        const loc = fractalS3Location(bucketPath);
        const first = this.s3SyncTarget(bucketPath, folderPath);
        // 設定のまちがい（キーが片方だけ）は同期の道が知らせる
        if (loc && !first.problem()) {
            try {
                const established = s3SyncBaseEstablished(folderPath, bucketPath);
                if (!established) {
                    const s3 = createS3(readAwsSettings((k) => vscode.workspace.getConfiguration('fractal').get(k)));
                    const remoteHasNote = await s3LocationHasObjects(s3, bucketPath);
                    if (needsSameNameQuestion({ established, remoteHasNote })) {
                        askedSameName = true;
                        const next = freeNoteFolderName(loc.name, await listS3NoteNames(s3, loc));
                        // 保存待ちの編集を書き出してから「作ったばかりか」を見る（F3 — 打ってすぐ同期を押した内容を受け取りで消さない）
                        await this.flushNoteSaves(folderPath, fileManager);
                        const fresh = isFreshNoteFolder(folderPath);
                        const answer = await this.askSameName({ kind: 's3', name: loc.name, next, fresh, location: `s3://${normalizeS3BucketPath(bucketPath)}/` });
                        if (answer === 'cancel') {
                            try { sender.postMessage({ type: 'notesS3Progress', phase: 'cancelled', message: '' }); } catch { /* 閉じた panel */ }
                            return { status: 'cancelled' };
                        }
                        if (answer === 'different') {
                            use = fractalS3BucketPath(loc, next);
                            try { sender.postMessage({ type: 'notesS3UseBucketPath', bucketPath: use }); } catch { /* 閉じた panel */ }
                            // 保存したパスは outline.note から読む（開いていないノートでも — すべて同期: 台帳を読み込まない）
                            if (normalizeS3BucketPath(readNoteS3BucketPath(folderPath) || '') === normalizeS3BucketPath(bucketPath)) {
                                // 保存したパスがほかの端末の別のノートの場所（既定のパスを「保存」しただけ）— 同期できたら <名前>-2 に書き換える
                                // （そのままだと自動同期・ほかの端末がほかのノートの場所を使い続ける）
                                const target = use;
                                opts = { afterSuccess: () => this.saveNoteSyncLocationOf(folderPath, { kind: 's3', bucketPath: target }) };
                            }
                        } else if (fresh) {
                            op = 'localDeleteAndDownload';
                            const target = use;
                            opts = { requireFresh: true, afterSuccess: () => this.saveNoteSyncLocationOf(folderPath, { kind: 's3', bucketPath: target }) };
                        } else {
                            opts = { sameNote: true };
                        }
                    }
                }
            } catch (e) {
                const message = first.errorText(e);
                try { sender.postMessage({ type: 'notesS3Progress', phase: 'error', message }); } catch { /* 閉じた panel */ }
                tellSync(start.report, 'error', message);
                return { status: 'failed', reason: message };
            }
        }
        // D9: この PC で初めて送る行き先（この組の同期の基準が無い）なら、送る前に行き先を出して確かめる。同じ名前の確かめを出したときは聞かない
        // （そちらも行き先を出す — 1 回で）。設定のまちがい（キーが片方だけ）は同期の道が知らせる
        if (!askedSameName && !first.problem() && !s3SyncBaseEstablished(folderPath, use)) {
            if (!(await this.confirmFirstSend(this.s3FirstSendWhere(use), start))) { return this.firstSendDeclined(sender); }
        }
        const finalPath = use;
        if (start.adoptGlobal) {
            // D1: 全体の同期先での最初の同期・全体の同期先に合わせる — 最後まで同期できたら、使った同期先（同じ名前で「別のノート」にしたら
            // <名前>-N）をノートに書く（Drive のフォルダは外す — 1 つの note の同期先は 1 つ。以後は全体を変えても動かない）
            opts = { ...opts, afterSuccess: () => this.saveNoteSyncLocationOf(folderPath, { kind: 's3', bucketPath: finalPath }) };
        }
        if (start.flushWebview) { opts = { ...opts, flushWebview: true }; }
        if (start.report) { opts = { ...opts, report: start.report }; }
        return this.runManualNoteSync(op, S3_SYNC_TEXTS, () => this.s3SyncTarget(finalPath, folderPath), sender, fileManager, folderPath, opts);
    }

    /**
     * Google Drive の同期をはじめる（Drive の欄の「Google Drive 同期」— D6）: note に Drive のフォルダがまだ無ければ、マイドライブの
     * Fractal/<ノートのフォルダ名> を作って同期先にし、同期する。同じ名前のノートのフォルダがもうあって（中身がある — 1 件だけ見る）、この note の
     * 基準が無ければ聞く（D7）: 同じノート → それと同期する（作ったばかりで中身の無い note なら受け取る・中身があれば基準を空のまま「同期した」に
     * して混ぜる）/ 別のノート → <名前>-2 を作る。前に同期した（基準がある）・空の同じ名前のフォルダは聞かずに使う。note が Drive のフォルダを
     * 持っていても、このコンピューターで一度も最後まで同期していなくて中身があれば同じように聞く（2026-12-14 のレビュー: 前は聞かずに基準の無い
     * 同期をした — 受け取りが途中で止まった note・作ったばかりの note が相手の目次を上書きした）。
     * Drive のフォルダは、S3 と同じく最後まで同期できたら outline.note に書く（失敗したら書かない — 2 回目のレビュー 6。前は作ったフォルダを
     * 同期の前に書き、開いていないノートでは NotesFileManager の読み込みが台帳を書き直した）。止まったあとのやり直しは、中身の無い同じ名前の
     * フォルダなら聞かずに使い、途中まで入っていれば同じ名前の確かめ（同じノート → 混ぜる）。
     * spec 20261214-1335-sync-global-defaults: 全体の同期先（Drive）での最初の同期・全体の同期先に合わせるもこの道（D1 — 同期先を書くのは上と
     * 同じ時）。start.flushWebview = すべて同期（D6 — 画面の保存待ちも書き出す）。終わったら結果を返す（すべて同期が数える）。
     * spec 20261216-0102-mcp-remaining-parity D9: この PC で初めて送る行き先（基準の無い組 — 中身の無いフォルダ・まだ無いフォルダ）は、同じ名前の
     * 確かめを出さないときに、送る前（フォルダを作る前）に行き先を出して確かめる（閉じたら何も作らない・送らない）
     */
    private async startGDriveSync(sender: NotesSender, fileManager: NotesFileManager, folderPath: string, start: StartSyncOptions = {}): Promise<AutoSyncOutcome> {
        const flush: ManualSyncOptions = { ...(start.flushWebview ? { flushWebview: true } : {}), ...(start.report ? { report: start.report } : {}) };
        const linked = this.driveFolderOf(folderPath, fileManager);
        if (linked && gdriveSyncBaseEstablished(folderPath, linked.id)) {
            return this.runGDriveManual('sync', sender, fileManager, folderPath, flush);
        }
        const fail = async (e: unknown): Promise<AutoSyncOutcome> => {
            const message = gdriveErrorText(e, t);
            try { sender.postMessage({ type: 'notesS3Progress', phase: 'error', message }); } catch { /* 閉じた panel */ }
            await this.postGDriveStatus(sender, fileManager, message, { folderMissing: e instanceof GDriveFolderMissingError });
            return { status: 'failed', reason: message };
        };
        const problem = this.googleDrive().problem();
        if (problem) {
            try { sender.postMessage({ type: 'notesS3Progress', phase: 'error', message: problem }); } catch { /* 閉じた panel */ }
            await this.postGDriveStatus(sender, fileManager, problem);
            return { status: 'failed', reason: problem };
        }
        const name = path.basename(folderPath);
        let folder: { id: string; name: string };
        let op: 'sync' | 'localDeleteAndDownload' = 'sync';
        let opts: ManualSyncOptions = {};
        let linkNow = false;
        // 最後まで同期できたら Drive のフォルダを outline.note に書く（開いていないノートは同期先の欄だけ — saveNoteSyncLocationOf）
        const linkAfter = (f: { id: string; name: string }) => () => {
            this.saveNoteSyncLocationOf(folderPath, { kind: 'gdrive', folder: f });
            void this.postGDriveStatus(sender, fileManager);
        };
        try {
            const api: DriveApi = await this.googleDrive().api();
            // 聞く相手（同じ名前のノートのフォルダ・この note が持っているフォルダ）— 無ければ聞かずに同期する
            let candidate: { id: string; name: string } | null = null;
            let notes: DriveNoteFolder[] | null = null;
            if (linked) {
                if (!(await driveNoteFolderHasContent(api, linked.id))) {
                    // D9: 基準の無い組（中身の無い Drive のフォルダ — 同じ名前の確かめは出さない）— 送る前に行き先を出して確かめる
                    if (!(await this.confirmFirstSend(this.gdriveFirstSendWhere(linked.name), start))) { return this.firstSendDeclined(sender); }
                    return this.runGDriveManual('sync', sender, fileManager, folderPath, flush);
                }
                candidate = linked;
                folder = linked;
            } else {
                notes = await listDriveNotes(api);
                const same = notes.find((n) => n.name === name);
                if (!same) {
                    // D9: 初めての行き先 — Drive にフォルダを作る前に確かめる（断ったら何も作らない・送らない）
                    if (!(await this.confirmFirstSend(this.gdriveFirstSendWhere(name), start))) { return this.firstSendDeclined(sender); }
                    const made = await createDriveNoteFolder(api, name);
                    folder = { id: made.id, name: made.name };
                    linkNow = true;
                } else if (gdriveSyncBaseEstablished(folderPath, same.id)) {
                    // 前に同期した同じ名前のフォルダ — 聞かずに使う
                    folder = { id: same.id, name: same.name };
                    linkNow = true;
                } else if (!(await driveNoteFolderHasContent(api, same.id))) {
                    // 中身の無い（前に作って最初の同期が止まった）同じ名前のフォルダ — 同じ名前の確かめは出さずに使う。初めて送るので行き先は確かめる（D9）
                    if (!(await this.confirmFirstSend(this.gdriveFirstSendWhere(same.name), start))) { return this.firstSendDeclined(sender); }
                    folder = { id: same.id, name: same.name };
                    linkNow = true;
                } else {
                    candidate = { id: same.id, name: same.name };
                    folder = candidate;
                }
            }
            if (candidate) {
                const taken = (notes || await listDriveNotes(api)).map((n) => n.name);
                const next = freeNoteFolderName(candidate.name || name, taken);
                // 保存待ちの編集を書き出してから「作ったばかりか」を見る（F3）
                await this.flushNoteSaves(folderPath, fileManager);
                const fresh = isFreshNoteFolder(folderPath);
                const answer = await this.askSameName({ kind: 'gdrive', name: candidate.name || name, next, fresh, location: '' });
                if (answer === 'cancel') {
                    try { sender.postMessage({ type: 'notesS3Progress', phase: 'cancelled', message: '' }); } catch { /* 閉じた panel */ }
                    return { status: 'cancelled' };
                }
                if (answer === 'same') {
                    const link = linked ? undefined : linkAfter(candidate);
                    if (fresh) {
                        op = 'localDeleteAndDownload';
                        opts = { requireFresh: true, afterSuccess: link };
                    } else {
                        opts = { sameNote: true, afterSuccess: link };
                    }
                } else {
                    const made = await createDriveNoteFolder(api, next);
                    folder = { id: made.id, name: made.name };
                    linkNow = true;
                }
            }
        } catch (e) {
            return fail(e);
        }
        if (linkNow) { opts = { ...opts, afterSuccess: linkAfter(folder) }; }
        const target = folder;
        return this.runManualNoteSync(op, GDRIVE_SYNC_TEXTS, () => this.gdriveSyncTarget(target.id, folderPath), sender, fileManager, folderPath,
            { ...opts, ...flush, onError: this.gdriveFailureToStatus(sender, fileManager) });
    }

    /**
     * Drive の「つなぎ直す」（D6 — note の Drive のフォルダが見えない・ゴミ箱の中: 2026-12-14 のレビュー）: いまのフォルダがまた見えれば（ゴミ箱から
     * 戻した・作ったアカウントでログインし直した）そのまま。見えなければ外して、同期をはじめ直す（Fractal/<ノート> を作る・同じ名前のノートが
     * あれば聞く — startGDriveSync）。Drive のファイルは消さない
     */
    private async relinkGDrive(sender: NotesSender, fileManager: NotesFileManager, folderPath: string): Promise<void> {
        const linked = fileManager.getGoogleDriveFolder();
        if (linked) {
            try {
                const api = await this.googleDrive().api();
                if (await getDriveNoteFolder(api, linked.id)) {
                    try { sender.postMessage({ type: 'notesS3Progress', phase: 'cancelled', message: '' }); } catch { /* 閉じた panel */ }
                    await this.postGDriveStatus(sender, fileManager);
                    return;
                }
            } catch (e) {
                const message = gdriveErrorText(e, t);
                try { sender.postMessage({ type: 'notesS3Progress', phase: 'error', message }); } catch { /* 閉じた panel */ }
                await this.postGDriveStatus(sender, fileManager, message);
                return;
            }
            this.linkGDriveFolder(fileManager, folderPath, null);
        }
        await this.startGDriveSync(sender, fileManager, folderPath);
    }

    /**
     * note の同期先を outline.note に書く（D7 — 受け取ったノート・同じノートとして同期したノート。今と同じなら書かない）。S3 にするときは Drive の
     * フォルダを外す（1 つの note の同期先は 1 つ — D4）。開いている note はその panel の NotesFileManager で（ディスクから読み直してから）、
     * 開いていなければ同期先の欄だけを書く（note-sync-location の writeNoteSyncLocation — ほかの欄は触らない: 2 回目のレビュー 6。前は
     * NotesFileManager を作り、その読み込みが台帳を書き直した）。自動同期は同期先を読み直す
     */
    private saveNoteSyncLocationOf(folderPath: string, loc: NoteSyncLocation): void {
        const entry = this.openPanels.get(folderPath);
        if (entry) {
            const fm = entry.fileManager;
            fm.invalidateStructureCache();
            if (loc.kind === 's3') {
                if (normalizeS3BucketPath(fm.getS3BucketPath()) !== normalizeS3BucketPath(loc.bucketPath)) { fm.saveS3BucketPath(loc.bucketPath); }
                if (fm.getGoogleDriveFolder()) { fm.saveGoogleDriveFolder(null); }
            } else {
                const cur = fm.getGoogleDriveFolder();
                if (!cur || cur.id !== loc.folder.id || cur.name !== loc.folder.name) { fm.saveGoogleDriveFolder(loc.folder); }
            }
        } else {
            writeNoteSyncLocation(folderPath, loc);
        }
        try { this.autoSync?.refresh(folderPath); } catch { /* 状態は次の変更で出る */ }
        // spec 20261214-1335-sync-global-defaults D5: 開いている note の Tools タブの同期の欄（S3 のパス・Drive のフォルダ・このノートの欄）を出し直す
        this.refreshSyncPanel(folderPath);
    }

    /**
     * 同期先の設定を開く（Drive = 自分のクライアントの設定 — デスクトップ版は設定の画面のその欄 / S3 = そのノートの Fractal の設定の画面の S3 の場所の
     * 欄: 2026-12-15 の改め — 共通の設定 fractal.s3Bucket は無い）
     */
    private openSyncSettings(kind: 's3' | 'gdrive', folderPath?: string): void {
        if (kind === 'gdrive') {
            void vscode.commands.executeCommand('workbench.action.openSettings', 'fractal.googleDrive.clientId');
            return;
        }
        this.openFractalS3Settings(folderPath ? this.globalSyncFor(folderPath).fractal?.file : undefined);
    }

    /** S3 の欄の状態を画面へ（notesS3Status — 保存したパス・既定の同期先・認証・リージョン） */
    private postS3Status(folderPath: string, sender: NotesSender, fileManager: NotesFileManager): void {
        // 認証: 設定のキー / AWS CLI と同じ探し方（キーが空）/ 設定のまちがい（キーが片方だけ）。ADRL-0141
        const cfg = vscode.workspace.getConfiguration('fractal');
        const aws = readAwsSettings((k) => cfg.get(k));
        const credentialSource = awsCredentialSource(aws);
        sender.postMessage({
            type: 'notesS3Status',
            // 保存したパス（そのまま — 今のパスは動かさない: D7）
            bucketPath: fileManager.getS3BucketPath() || '',
            // spec 20261214-0000-gdrive-sync D7: 同期先の無い note の既定（<置き場所>/Fractal/<ノートのフォルダ名> — 置き場所はそのノートの
            // Fractal の S3 の置き場所: 2026-12-15 の改め — 無ければ・どの Fractal にも入っていなければ既定は無い（手で入れる）。同じ名前のノートで
            // 「別のノート」を選んで最後まで同期した <名前>-N があればそれ — 2026-12-14 のレビュー）
            defaultBucketPath: defaultS3BucketPathFor(this.s3SettingOf(this.globalSyncFor(folderPath)), folderPath, (bp) => s3SyncBaseEstablished(folderPath, bp)),
            credentialSource,
            hasCredentials: credentialSource !== 'invalid',
            region: resolveAwsRegion(aws.region),
        });
    }

    /** 登録したノートのうち、その同期先を持つもの（このコンピューターにもうある — D7。except は数えない） */
    private findLocalNoteSyncedWith(loc: NoteSyncLocation, except?: string): string | null {
        const want = loc.kind === 's3' ? normalizeS3BucketPath(loc.bucketPath) : loc.folder.id;
        for (const note of this.folderProvider?.getAllFolders() || []) {
            if (except && path.resolve(note) === path.resolve(except)) { continue; }
            if (!fs.existsSync(note)) { continue; }
            const cur = readNoteSyncLocation(note);
            if (!cur || cur.kind !== loc.kind) { continue; }
            if (cur.kind === 's3' ? normalizeS3BucketPath(cur.bucketPath) === want : cur.folder.id === want) { return note; }
        }
        return null;
    }

    /** どこにあるノートを開くか（S3 = その Fractal の S3 の置き場所の Fractal/・Google Drive = マイドライブの Fractal/） */
    private async pickRemoteKind(fractal: GlobalSyncSettings): Promise<'s3' | 'gdrive' | undefined> {
        const root = fractalS3Root(this.s3SettingOf(fractal));
        let drive = '';
        try {
            const st = await this.googleDrive().status();
            drive = !st.available ? t('openRemoteNoteNotAvailable')
                : st.signedIn ? (st.account?.email || st.account?.name || '') : t('openRemoteNoteNotSignedIn');
        } catch { drive = ''; }
        // （QuickPickItem の kind は区切りの印 — 同期先は target に持つ）
        const items: Array<vscode.QuickPickItem & { target: 's3' | 'gdrive' }> = [
            { label: 'S3', description: root ? root.uri : t('openRemoteNoteS3NoBucketShort'), target: 's3' },
            { label: 'Google Drive', description: drive, target: 'gdrive' },
        ];
        const pick = await vscode.window.showQuickPick(items, { title: t('openRemoteNoteTitle'), placeHolder: t('openRemoteNotePickTarget') });
        return pick?.target;
    }

    /**
     * その Fractal の S3 の置き場所（2026-12-15 の改め — その Fractal の s3Location だけ）の Fractal/ の下のノートから選ぶ。置き場所が無い（使えない
     * 形も）ときは、その Fractal の設定の画面の S3 の場所の欄を開くかを聞く（Fractal が分からなければ今 Notes に出している Fractal の画面）
     */
    private async pickS3Note(fractal: GlobalSyncSettings): Promise<{ loc: NoteSyncLocation; name: string; where: string } | null> {
        const cfg = vscode.workspace.getConfiguration('fractal');
        const root = fractalS3Root(this.s3SettingOf(fractal));
        if (!root) {
            const open = t('openRemoteNoteOpenFractalSettings');
            if (await vscode.window.showWarningMessage(t('openRemoteNoteS3NoBucket'), open) === open) { this.openFractalS3Settings(fractal.fractal?.file); }
            return null;
        }
        const aws = readAwsSettings((k) => cfg.get(k));
        if (awsCredentialSource(aws) === 'invalid') {
            void vscode.window.showErrorMessage(t('awsKeysIncomplete'));
            return null;
        }
        const where = root.uri;
        let names: string[];
        try {
            names = await vscode.window.withProgress(
                { location: vscode.ProgressLocation.Notification, title: fillText(t('openRemoteNoteListing'), { where }) },
                () => listS3NoteNames(createS3(aws), root),
            );
        } catch (e) {
            void vscode.window.showErrorMessage(awsErrorMessage(e, awsErrorTexts()));
            return null;
        }
        if (names.length === 0) {
            void vscode.window.showInformationMessage(fillText(t('openRemoteNoteNone'), { where }));
            return null;
        }
        const pick = await vscode.window.showQuickPick(
            names.map((n) => ({ label: n, description: `${where}${n}/`, name: n })),
            { title: t('openRemoteNoteTitle'), placeHolder: fillText(t('openRemoteNotePickNote'), { where }) },
        );
        return pick ? { loc: { kind: 's3', bucketPath: fractalS3BucketPath(root, pick.name) }, name: pick.name, where } : null;
    }

    /** マイドライブの Fractal/ の下のノートから選ぶ（使えない版なら設定を開くか・ログインしていなければログインするかを聞く） */
    private async pickDriveNote(): Promise<{ loc: NoteSyncLocation; name: string; where: string } | null> {
        const account = this.googleDrive();
        if (!account.client()) {
            const open = t('openRemoteNoteOpenSettings');
            if (await vscode.window.showWarningMessage(t('gdriveNotAvailable'), open) === open) { this.openSyncSettings('gdrive'); }
            return null;
        }
        let st = await account.status();
        if (!st.signedIn) {
            const signIn = t('openRemoteNoteSignIn');
            if (await vscode.window.showInformationMessage(t('openRemoteNoteGDriveSignIn'), signIn) !== signIn) { return null; }
            st = await account.signIn();
            if (!st.signedIn) { return null; }
        }
        const where = t('openRemoteNoteGDriveWhere');
        let notes: DriveNoteFolder[];
        try {
            notes = await vscode.window.withProgress(
                { location: vscode.ProgressLocation.Notification, title: fillText(t('openRemoteNoteListing'), { where }) },
                async () => listDriveNotes(await account.api()),
            );
        } catch (e) {
            void vscode.window.showErrorMessage(gdriveErrorText(e, t));
            return null;
        }
        if (notes.length === 0) {
            void vscode.window.showInformationMessage(fillText(t('openRemoteNoteNone'), { where }));
            return null;
        }
        const when = (iso?: string) => {
            const d = iso ? new Date(iso) : null;
            return d && !isNaN(d.getTime()) ? d.toLocaleString() : '';
        };
        const pick = await vscode.window.showQuickPick(
            notes.map((n) => ({ label: n.name, description: when(n.modifiedTime), note: n })),
            { title: t('openRemoteNoteTitle'), placeHolder: fillText(t('openRemoteNotePickNote'), { where }) },
        );
        return pick ? { loc: { kind: 'gdrive', folder: { id: pick.note.id, name: pick.note.name } }, name: pick.note.name, where } : null;
    }

    /**
     * 「S3 / Google Drive にあるノートを開く」（D7 — コマンド fractal.openNoteFromRemote・Notes の一覧の見出し・デスクトップ版の File のメニュー）。
     * その Fractal の S3 の置き場所の `Fractal/` の下・マイドライブの `Fractal/` の下のノートから選び、新しいノート（もうある中身の無いフォルダでもよい — 登録する）に
     * 受け取り（Local Delete & Download — 同期の基準もできるので、そのまま自動同期できる）、ノートの同期先をそこにして開く。同期先は最後まで
     * 受け取れたときだけ書く（2026-12-14 のレビュー: 前は受け取りが途中で止まっても書き、そのノートの次の同期が、開いたときに項目の欠けた
     * outline.note を基準の無い同期で相手へ送った）。受け取りがそろわなければ手元は何も変わらない（Local Delete & Download は一時フォルダへ
     * 受け取ってから入れ替える）— そのときはノートを開かない（開くと Fractal の骨組みを書き、空のフォルダでなくなる: もう一度このコマンドで
     * 同じ空のフォルダを選べば受け取れる — newNoteFolder の allowEmptyExisting。2026-12-14 のレビュー: 前は開いて「そのノートの同期で
     * 同じノートを選ぶ」と案内したが、フォルダの名前を変えたノートでは同じ名前の確かめが出ない）。
     * このコンピューターにもうその同期先のノートがあれば、それを開くかを聞く。
     * 2026-12-14 の決定（spec 20261214-1335-sync-global-defaults の見直し）: ノートの道具ではなく Fractal の道具 — Tools タブのボタンと、Tools タブから
     * 開いたときだけの「このノートに受け取る」は外した（新しいノートとして受け取る・もうあれば開く、だけ）。o.registry = Fractal の設定の画面から
     * （受け取ったノートはその Fractal に足す — 無ければ今 Notes に出している Fractal）
     */
    public async openNoteFromRemote(o: { kind?: 's3' | 'gdrive'; registry?: string } = {}): Promise<void> {
        // その Fractal の S3 の置き場所の Fractal/ の下（2026-12-15 の改め — Fractal の設定の画面からはその Fractal・Notes の見出し・コマンドからは
        // 今 Notes に出している Fractal: 受け取ったノートを足すのと同じ Fractal）
        const fractal = this.fractalSyncFor(o.registry);
        const kind = o.kind === 's3' || o.kind === 'gdrive' ? o.kind : await this.pickRemoteKind(fractal);
        if (!kind) { return; }
        const picked = kind === 's3' ? await this.pickS3Note(fractal) : await this.pickDriveNote();
        if (!picked) { return; }
        const here = this.findLocalNoteSyncedWith(picked.loc);
        if (here) {
            const openIt = t('openRemoteNoteOpenIt');
            const copy = t('openRemoteNoteCopy');
            const ans = await vscode.window.showInformationMessage(fillText(t('openRemoteNoteAlreadyHere'), { name: picked.name, path: here }), { modal: true }, openIt, copy);
            if (ans === openIt) {
                await this.openNotesFolder(here);
                return;
            }
            if (ans !== copy) { return; }
        }
        const texts = kind === 's3' ? S3_SYNC_TEXTS : GDRIVE_SYNC_TEXTS;
        const location = syncLocationString(picked.loc);
        const folder = this.folderProvider?.newNoteFolder
            ? await this.folderProvider.newNoteFolder({
                defaultName: picked.name,
                allowEmptyExisting: true,
                // Fractal の設定の画面から — 受け取ったノートはその Fractal に足す（2026-12-14 の改め）
                ...(o.registry ? { registry: o.registry } : {}),
                parentTitle: t('openRemoteNoteParent'),
                parentLabel: t('openRemoteNoteParentButton'),
                nameTitle: t('openRemoteNoteName'),
                notEmpty: (n) => fillText(t('openRemoteNoteNotEmpty'), { name: n }),
            })
            : undefined;
        if (!folder) { return; }
        const target = this.syncTargetFor(folder, location);
        const out: { failure: string | null } = { failure: null };
        await vscode.window.withProgress(
            { location: vscode.ProgressLocation.Notification, title: fillText(t('openRemoteNoteDownloading'), { name: picked.name, where: picked.where }) },
            async (progress) => {
                try {
                    const problem = target.problem();
                    if (problem) {
                        out.failure = problem;
                        return;
                    }
                    const r = await target.localDeleteAndDownload(
                        (p) => { if (p.currentFile) { progress.report({ message: p.currentFile }); } },
                        { trash: (absPath) => NotesFileManager.moveToTrash(absPath, false), conflictLabel: t(texts.conflictLabel) },
                    );
                    const skipped = syncSkippedText(r, t, texts);
                    if (skipped.length > 0) { void vscode.window.showWarningMessage(skipped.join(' ')); }
                } catch (e) {
                    out.failure = target.errorText(e);
                }
            },
        );
        if (out.failure) {
            // 受け取れなかった — 同期先は書かない・開かない（手元は受け取る前のまま — 空のフォルダ。もう一度このコマンドで同じフォルダを選べる）
            void vscode.window.showErrorMessage(fillText(t('openRemoteNoteFailed'), { name: picked.name, reason: out.failure }));
            return;
        }
        try {
            this.saveNoteSyncLocationOf(folder, picked.loc);
        } catch (e) {
            console.warn('[Notes] could not save the sync location of the opened note:', e);
        }
        await this.openNotesFolder(folder);
    }

    /**
     * spec 20261211-1506-s3-auto-sync D4: 背景の同期（手動と同じ同期 — 写さない）。画面を止めない（sync-lock を出さない）・開き直さない
     * （revertAndReinitNotePanel を呼ばない）・聞かない（VS Code のエディタで保存していない文書は飛ばす・D5 の確かめは「そのまま」にして
     * 知らせる — ほかの変更は同期する）。同期の間に手元が変わったファイルは書かずに次へ（background — busySkipped）。取り込んだ変更は
     * 外からの変更（MCP が書いたとき）と同じ watcher の受け口で、同期が終わってから画面・ツリーへ（runEnded → flushAfterSync → applySyncedFiles）。
     * 同期の基準がまだ無ければ同期しない（数え方も確かめるが、念のため — 最初の同期はボタンで）。同期先（S3・Drive）での操作は syncTargetFor
     */
    private async runBackgroundNoteSync(folderPath: string, ctx: AutoSyncRunContext): Promise<AutoSyncOutcome> {
        const target = this.syncTargetFor(folderPath, ctx.bucketPath);
        if (!target.established()) { return { status: 'needs-manual' }; }
        const problem = target.problem();
        if (problem) { return { status: 'failed', reason: problem }; }
        const dirty = dirtyDocumentRelPaths(folderPath, vscode.workspace.textDocuments);
        const written: string[] = [];
        let held: HeldDeletes | null = null;
        const deps: SyncDeps = {
            trash: (absPath) => NotesFileManager.moveToTrash(absPath, false),
            conflictLabel: t(target.texts.conflictLabel),
            background: true,
            skip: dirty.size > 0 ? (rel) => dirty.has(autoSyncPathKey(rel)) : undefined,
            onLocalWrite: (rel) => { ctx.recordLocalWrite(rel); written.push(rel); },
            confirmDeletes: async (info) => {
                held = { goneLocally: info.goneLocally, goneOnS3: info.goneOnS3 };
                return 'skip';
            },
        };
        try {
            const result = await target.sync(() => { /* 背景の同期は進捗を画面に出さない（状態だけ — D6） */ }, deps);
            if (ctx.kind === 'open') { this.pruneSyncBasesAfterSync(folderPath); }
            return { status: 'ok', result, heldDeletes: held };
        } catch (e: unknown) {
            if (e instanceof SyncBaseBusyError) { return { status: 'busy' }; }
            return { status: 'failed', reason: target.errorText(e) };
        } finally {
            // 途中で止まっても、書いた分は画面へ — 同期が終わってから（runEnded → flushAfterSync。同期の途中で台帳を読み直さない）
            const deferred = this.openPanels.get(folderPath)?.syncDeferred;
            if (deferred) { for (const rel of written) { deferred.files.add(rel); } }
        }
    }

    // ────────────────────────────────────────────────
    // spec 20261214-1335-sync-global-defaults D1・D6・D7: 全体の同期先に合わせる・すべて同期・起動したときの背景の同期
    // ────────────────────────────────────────────────

    /**
     * 「全体の同期先に合わせる」（D1・D5 — このノートの明示の操作）: 全体の同期先（S3 = その Fractal の S3 の置き場所の Fractal/<名前> / Drive = マイドライブの
     * Fractal/<名前>）で、最初の同期と同じ道（同じ名前の確かめ・同期の基準）で同期し、最後まで同期できたらその同期先をノートに書く。前の同期先の
     * ファイルは消さない。全体を使っていない・全体の同期先が使えない（バケット未設定・Drive にログインしていない）なら同期せず、わけを出す。
     * もう全体の同期先の決まりの中なら何もしない
     */
    private async adoptGlobalLocation(folderPath: string, sender: NotesSender, fileManager: NotesFileManager): Promise<AutoSyncOutcome> {
        // fix = 直す所を開く（S3 の置き場所が無い — その Fractal の設定の画面のその欄へ: 2026-12-15 の改め）
        const stop = (message: string, fix?: () => void): AutoSyncOutcome => {
            try { sender.postMessage({ type: 'notesS3Progress', phase: 'error', message }); } catch { /* 閉じた panel */ }
            if (fix) {
                const open = t('openRemoteNoteOpenFractalSettings');
                void Promise.resolve(vscode.window.showErrorMessage(message, open)).then((a) => { if (a === open) { fix(); } });
            } else {
                void vscode.window.showErrorMessage(message);
            }
            return { status: 'failed', reason: message };
        };
        const global = this.globalSyncFor(folderPath);
        if (!global.enabled || !global.target) { return stop(t('syncGlobalNone')); }
        const loc = this.globalLocationOf(folderPath, global.target, global);
        const problem = await this.globalLocationProblem(loc);
        if (problem || !loc.usable) {
            const noS3 = !loc.usable && loc.kind === 's3' && loc.problem === 'noBucket';
            return stop(problem || t('syncGlobalNoBucket'), noS3 ? () => this.openFractalS3Settings(global.fractal?.file) : undefined);
        }
        const current = readNoteSyncLocation(folderPath);
        if (hasNoteSyncLocation(current) && matchesGlobalLocation(current, global.target, this.s3SettingOf(global))) {
            try { sender.postMessage({ type: 'notesS3Progress', phase: 'cancelled', message: '' }); } catch { /* 閉じた panel */ }
            return { status: 'cancelled' };
        }
        const outcome = loc.kind === 's3'
            ? await this.startS3ManualSync(loc.bucketPath, sender, fileManager, folderPath, { adoptGlobal: true })
            : await this.startGDriveSync(sender, fileManager, folderPath, { adoptGlobal: true });
        // 新しい同期先へ最後まで同期でき、ノートの同期先が変わった — 前の同期先にも新しい同期先を 1 回送る（2 回目のレビュー 2: D1 の
        // 「以後はどの PC でもそこ」— 前はこの PC だけが移り、ほかの PC は前の同期先と同期し続けてノートが 2 つに分かれた）
        const now = readNoteSyncLocation(folderPath);
        if (outcome.status === 'ok' && hasNoteSyncLocation(current) && hasNoteSyncLocation(now) && syncLocationString(now) !== syncLocationString(current)) {
            await this.announceMovedLocation(folderPath, current, now);
        }
        return outcome;
    }

    /**
     * 「Fractal の同期先に合わせる」のあと: 前の同期先の outline.note の同期先の欄だけを新しい同期先にする（NoteSyncTarget.updateLedger — ほかの欄・
     * ほかの PC が足した項目はそのまま）。ほかの PC は前の同期先との次の同期でそれを受け取り、新しい同期先との最初の同期（基準が無いので同じ
     * 名前の確かめ — 手で）に移る（自動同期は新しい同期先の基準ができるまで動かない — 今の決まりのまま）。送れなければ、わけと「ほかの
     * コンピューターでも合わせてください」を 1 回知らせる
     */
    private async announceMovedLocation(folderPath: string, previous: NoteSyncLocation, next: NoteSyncLocation): Promise<void> {
        const target = previous.kind === 's3' ? this.s3SyncTarget(previous.bucketPath, folderPath) : this.gdriveSyncTarget(previous.folder.id, folderPath);
        const where = previous.kind === 's3' ? `s3://${normalizeS3BucketPath(previous.bucketPath)}/` : fillText(t('syncAdoptDriveFolder'), { name: previous.folder.name });
        try {
            const problem = target.problem();
            if (problem) { throw new Error(problem); }
            await target.updateLedger((ledger) => {
                const out = { ...ledger };
                if (next.kind === 's3') {
                    out.s3BucketPath = next.bucketPath;
                    if (out.googleDriveFolder) { out.googleDriveFolder = null; }
                } else {
                    out.googleDriveFolder = { id: next.folder.id, name: next.folder.name };
                }
                return out;
            });
        } catch (e) {
            const reason = e instanceof RemoteLedgerMissingError ? t('syncAdoptPreviousGone') : target.errorText(e);
            void vscode.window.showWarningMessage(fillText(t('syncAdoptNotAnnounced'), { location: where, reason }));
        }
    }

    /** すべて同期が走っている（2 つ目は始めない） */
    private syncAllRunning = false;

    /** すべて同期が走っているか（Fractal の設定の画面のボタン） */
    public isSyncAllRunning(): boolean {
        return this.syncAllRunning;
    }

    /**
     * すべて同期を始めた（true）・終えた（false）— どの入口でも（Notes の見出し・コマンド・Fractal の設定の画面）。開いている Fractal の設定の
     * 画面がボタンを出し直す（2 回目のレビュー 8a: ほかの入口で始めたものの間に開いた画面が、終わっても押せなかった）
     */
    private readonly syncAllEvents = new vscode.EventEmitter<boolean>();
    public readonly onDidChangeSyncAll = this.syncAllEvents.event;

    /** ノートの名前（ノートの題 — 無ければフォルダの名前。開いていないノートは outline.note から読む） */
    private noteLabelOf(folderPath: string): string {
        try {
            const entry = this.openPanels.get(folderPath);
            if (entry) { return entry.fileManager.getNoteTitle() || path.basename(folderPath); }
            // eslint-disable-next-line @typescript-eslint/no-var-requires
            const { resolveNoteLabel } = require('./notesFolderProvider');
            return resolveNoteLabel(folderPath);
        } catch {
            return path.basename(folderPath);
        }
    }

    /** 古いフォルダの形のノート（移行の画面を出すもの — 開いても移行の前は書かない: 同期もしない）か。確かめられなければ違う（開くときと同じ） */
    private async needsFlatMigration(folderPath: string): Promise<boolean> {
        try {
            const flatMigrate = await import('./shared/flat-migrate');
            return flatMigrate.summarizePlan(flatMigrate.planMigration(folderPath)).total > 0;
        } catch {
            return false;
        }
    }

    /**
     * D6: すべて同期（コマンド fractal.syncAllNotes — Notes の一覧の見出しのボタン・デスクトップ版の左の一覧の見出しと File のメニュー）。渡された
     * ノート（コマンドは Notes に出ている一覧 — アクティブの .fractal — のノート。どの一覧にするかは呼ぶ側）を 1 つずつ順に、手動の同期と同じ道
     * （startS3ManualSync / startGDriveSync →
     * runManualNoteSync: 保存待ちの書き出し・保存していない文書の確かめ・同じ名前の確かめ・同期の基準・削除の確かめ・失敗の後始末 —
     * L-20261105-batch-path-invariants）で同期する。開いているノートは手動の同期と同じく画面を止め、開いていないノートは画面なしで（開かない）。
     * 同期先の無いノートは、全体が有効なら全体の同期先で最初の同期（同じ名前があれば 1 つずつ聞く・最後まで同期できたら outline.note に書く）、
     * 無効なら飛ばす。1 つの失敗で残りを止めない。途中でやめられる（進み具合の知らせの取り消し — 今のノートの同期は最後まで、残りは同期しない）。
     * 最後に結果（同期した・飛ばした・失敗 — 名前つき）を知らせ、返す。
     * spec 20261216-0102-mcp-remaining-parity D9: この PC から初めて送る行き先のノートは、始める前にまとめて 1 回聞く（一覧に名前と行き先 —
     * 同じ名前の確かめを出すノートは除く）。断ったら一覧のノートは送らずに飛ばし、結果に出す
     */
    public async syncAllNotes(targets: readonly string[], opts: { fractal?: string } = {}): Promise<SyncAllEntry[]> {
        if (this.syncAllRunning) {
            void vscode.window.showInformationMessage(t('syncAllAlreadyRunning'));
            return [];
        }
        // 同じノートを 2 回は同期しない（同じ一覧に 2 度・別の書き方の同じフォルダ）
        const seen = new Set<string>();
        const notes = (targets || []).filter((n) => {
            if (typeof n !== 'string' || !n) { return false; }
            const key = path.resolve(n);
            if (seen.has(key)) { return false; }
            seen.add(key);
            return true;
        });
        if (notes.length === 0) {
            void vscode.window.showInformationMessage(t('syncAllNoNotes'));
            return [];
        }
        this.syncAllRunning = true;
        try { this.syncAllEvents.fire(true); } catch { /* 画面は次に開いたときに出る */ }
        const results: SyncAllEntry[] = [];
        try {
            await vscode.window.withProgress(
                { location: vscode.ProgressLocation.Notification, title: t('syncAllTitle'), cancellable: true },
                async (progress, token) => {
                    // spec 20261216-0102 D9: この PC から初めて送る行き先のノートは、送る前にまとめて 1 回聞く（一覧に名前と行き先。同じ名前の確かめを
                    // 出すノートは除く — そのノートの同期の道で聞く）。断ったら一覧のノートは送らずに飛ばす（結果に出す）— ほかのノートは同期する
                    const firstSend: Array<{ note: string; name: string; where: string }> = [];
                    const cache: { driveNotes?: DriveNoteFolder[] } = {};
                    for (const note of notes) {
                        if (token && token.isCancellationRequested) { break; }
                        const where = await this.firstSendTargetFor(note, opts.fractal, cache);
                        if (where) { firstSend.push({ note, name: this.noteLabelOf(note), where }); }
                    }
                    let approved = false;
                    if (firstSend.length > 0 && !(token && token.isCancellationRequested)) { approved = await this.confirmFirstSendAll(firstSend); }
                    const asked = new Map(firstSend.map((x) => [x.note, x.where] as const));
                    for (let i = 0; i < notes.length; i++) {
                        const note = notes[i];
                        const name = this.noteLabelOf(note);
                        if (token && token.isCancellationRequested) {
                            results.push({ note, name, status: 'notRun' });
                            continue;
                        }
                        if (asked.has(note) && !approved) {
                            results.push({ note, name, status: 'skipped', reason: t('syncFirstSendDeclined') });
                            progress.report({ increment: 100 / notes.length });
                            continue;
                        }
                        progress.report({ message: fillText(t('syncAllProgress'), { index: String(i + 1), total: String(notes.length), name }) });
                        results.push(await this.syncOneOfAll(note, name, opts.fractal, asked.get(note)));
                        progress.report({ increment: 100 / notes.length });
                    }
                },
            );
        } finally {
            this.syncAllRunning = false;
            try { this.syncAllEvents.fire(false); } catch { /* 画面は次に開いたときに出る */ }
        }
        // S3 の置き場所が無くて同期できなかったノートがあれば、その Fractal の設定の画面の S3 の場所の欄へ案内する（2026-12-15 の改め）
        const noS3 = results.find((r) => r.status === 'failed' && r.reason === t('syncGlobalNoBucket'));
        const fixFile = noS3 ? (opts.fractal || this.globalSyncFor(noS3.note).fractal?.file) : undefined;
        this.showSyncAllResult(results, noS3 ? () => this.openFractalS3Settings(fixFile) : undefined);
        return results;
    }

    /**
     * すべて同期の 1 つのノート（投げない — 失敗は結果に）。その同期の知らせはその場で出さずに集め（report — 確かめにはノートの名前を出す）、
     * 結果に入れる（最後のまとめにノートの名前つきで — 2026-12-14 のレビュー）。消すのを止めた・確かめを閉じたノートは「止めた」（同期したに
     * 数えない）
     */
    private async syncOneOfAll(note: string, name: string, fractal?: string, firstSendApproved?: string): Promise<SyncAllEntry> {
        const report: SyncAllReport = { name, notices: [] };
        const entryOf = (status: SyncAllEntry['status'], reason?: string): SyncAllEntry => {
            const details = report.notices.filter((n) => n.text && n.text !== reason);
            return { note, name, status, ...(reason ? { reason } : {}), ...(details.length > 0 ? { details } : {}) };
        };
        try {
            let isDir = false;
            try { isDir = fs.statSync(note).isDirectory(); } catch { isDir = false; }
            // フォルダが見つからない（外付けのディスク・NAS を外している — 消したとは読まない: L-20261109-delete-before-remote-check）
            if (!isDir) { return entryOf('skipped', t('syncAllFolderMissing')); }
            if (await this.needsFlatMigration(note)) { return entryOf('skipped', t('syncAllNeedsMigration')); }
            const open = this.openPanels.get(note);
            const sender: NotesSender = open ? { postMessage: open.postMessage } : NO_SENDER;
            // 開いていないノートは正典の NotesFileManager で（同期先を読む・書く — 画面は無い）
            const own = open ? null : new NotesFileManager(note);
            const fileManager = open ? open.fileManager : own as NotesFileManager;
            try {
                const outcome = await this.syncNoteForAll(note, sender, fileManager, !!open, report, fractal, firstSendApproved);
                if ('skip' in outcome) { return entryOf('skipped', outcome.skip); }
                // 消すかどうかの確かめを閉じた（「そのまま」— 決めるまで消さずに止めた）— ほかは同期したが、まだ決めることがある
                if (outcome.status === 'ok') { return outcome.heldDeletes ? entryOf('held', t('syncAllHeldDeletes')) : entryOf('synced'); }
                if (outcome.status === 'failed') { return entryOf('failed', outcome.reason); }
                if (outcome.status === 'busy') { return entryOf('failed', t('s3SyncBusy')); }
                // 取り消した（同じ名前の確かめ・保存していない文書の確かめを閉じた・待っている間に閉じた）— 何もしていない
                return entryOf('held', t('syncAllCancelled'));
            } finally {
                if (own) { try { own.dispose(); } catch { /* 片付けだけ */ } }
            }
        } catch (e) {
            return entryOf('failed', e instanceof Error ? e.message : String(e));
        }
    }

    /**
     * すべて同期の 1 つのノートの同期（実効の同期先 — sync-settings の effectiveSyncLocation: ノートの同期先 → 全体が有効で同期先があれば全体の
     * 同期先 → 無し: D1）。全体の同期先が使えなければ同期しない（わけ）。同期先の無いノートは飛ばす
     */
    private async syncNoteForAll(
        note: string, sender: NotesSender, fileManager: NotesFileManager, isOpen: boolean, report: SyncAllReport, fractal?: string, firstSendApproved?: string,
    ): Promise<AutoSyncOutcome | { skip: string }> {
        // firstSendApproved = すべて同期の前にまとめて確かめた、初めて送る行き先（D9 — 同じ行き先なら 1 つずつは聞かない）
        const flush: StartSyncOptions = { ...(isOpen ? { flushWebview: true } : {}), report, ...(firstSendApproved !== undefined ? { firstSendApproved } : {}) };
        // Fractal の設定の画面から — その Fractal の設定で（Notes に出している Fractal にも入っているノートでも: 2 回目のレビュー 7）
        const global = this.globalSyncFor(note, fractal);
        const eff = effectiveSyncLocation(readNoteSyncLocation(note), global, (target) => this.globalLocationOf(note, target, global));
        if (eff.source === 'none') { return { skip: t('syncAllNoLocation') }; }
        if (eff.source === 'note') {
            const loc = eff.location;
            if (loc.kind === 's3') { return this.startS3ManualSync(loc.bucketPath, sender, fileManager, note, flush); }
            return this.startGDriveSync(sender, fileManager, note, flush);
        }
        const gl = eff.location;
        const problem = await this.globalLocationProblem(gl);
        if (problem || !gl.usable) { return { status: 'failed', reason: problem || t('syncGlobalNoBucket') }; }
        if (gl.kind === 's3') { return this.startS3ManualSync(gl.bucketPath, sender, fileManager, note, { ...flush, adoptGlobal: true }); }
        return this.startGDriveSync(sender, fileManager, note, { ...flush, adoptGlobal: true });
    }

    /**
     * すべて同期の結果を 1 つの知らせに（同期した・止めた・飛ばした・失敗・やめた — 名前つき。そのあとにノートごとの同期の知らせ — 両方残した・
     * 消せなかった・飛ばしたファイルなど — をノートの名前つきで: すべて同期の間はノートごとに出さない — 2026-12-14 のレビュー）。失敗・止めた・
     * 気をつける知らせがあれば warning
     */
    private showSyncAllResult(results: SyncAllEntry[], fixS3Location?: () => void): void {
        const MAX_NAMES = 8;
        const MAX_DETAILS = 8;
        const by = (st: SyncAllEntry['status']) => results.filter((r) => r.status === st);
        const names = (xs: SyncAllEntry[], withReason: boolean) => {
            const shown = xs.slice(0, MAX_NAMES).map((r) => (withReason && r.reason ? `${r.name} (${r.reason})` : r.name)).join(', ');
            return xs.length > MAX_NAMES ? `${shown}, … (+${xs.length - MAX_NAMES})` : shown;
        };
        const synced = by('synced');
        const held = by('held');
        const skipped = by('skipped');
        const failed = by('failed');
        const notRun = by('notRun');
        const parts = [fillText(t('syncAllSummary'), {
            synced: String(synced.length), held: String(held.length), skipped: String(skipped.length), failed: String(failed.length),
        })];
        if (synced.length > 0) { parts.push(fillText(t('syncAllSyncedList'), { names: names(synced, false) })); }
        if (held.length > 0) { parts.push(fillText(t('syncAllHeldList'), { names: names(held, true) })); }
        if (failed.length > 0) { parts.push(fillText(t('syncAllFailedList'), { names: names(failed, true) })); }
        if (skipped.length > 0) { parts.push(fillText(t('syncAllSkippedList'), { names: names(skipped, true) })); }
        if (notRun.length > 0) { parts.push(fillText(t('syncAllStoppedList'), { names: names(notRun, false) })); }
        const details = results.flatMap((r) => (r.details || []).map((d) => ({ level: d.level, text: fillText(t('syncAllAboutNote'), { name: r.name, text: d.text }) })));
        for (const d of details.slice(0, MAX_DETAILS)) { parts.push(d.text); }
        if (details.length > MAX_DETAILS) { parts.push(`… (+${details.length - MAX_DETAILS})`); }
        const text = parts.join(' ');
        const warn = failed.length > 0 || held.length > 0 || details.some((d) => d.level !== 'info');
        if (fixS3Location) {
            // S3 の置き場所が無くて同期できなかったノートがある — その Fractal の設定の画面の欄へ（2026-12-15 の改め）
            const open = t('openRemoteNoteOpenFractalSettings');
            void Promise.resolve(vscode.window.showWarningMessage(text, open)).then((a) => { if (a === open) { fixS3Location(); } });
            return;
        }
        if (warn) { void vscode.window.showWarningMessage(text); } else { void vscode.window.showInformationMessage(text); }
    }

    /**
     * D7: 起動したとき — 渡されたノート（extension はすべての一覧の登録したノート）のうち、実効の自動同期がオンで開いていないものを背景で 1 回ずつ
     * 順に同期する（自動同期と同じ
     * runBackgroundNoteSync: 画面を止めない・聞かない・ADR-0019 の削除の止め方）。この PC で一度も同期していないノート（基準なし）は飛ばし、
     * その状態を「最初の同期はボタンで」にする（開いたときに Tools タブに出る — 閉じている間は知らせない）。開いているノートは今のまま
     * （開いたときの同期と見張り）。フォルダが見つからない・古いフォルダの形・同期先の無いノートは何もしない。返り値は試したノートの結果。
     * 両方残した・消せなかった・消さずに止めた・失敗は、終わってからノートの名前つきでまとめて 1 回知らせ、その状態はノートに残す（開いたときに
     * 出す — もう一度は知らせない: 2026-12-14 のレビュー）。opts.keepGoing = ノートごとに続けてよいか（ウィンドウをまたいで 1 回の印 — extension）
     */
    public async syncNotesOnStartup(
        targets: readonly string[],
        opts: { keepGoing?: () => boolean | Promise<boolean> } = {},
    ): Promise<Array<{ note: string; outcome: AutoSyncOutcome }>> {
        const scheduler = this.getAutoSync();
        const done: Array<{ note: string; outcome: AutoSyncOutcome }> = [];
        const seen = new Set<string>();
        for (const note of targets || []) {
            if (typeof note !== 'string' || !note || seen.has(path.resolve(note))) { continue; }
            seen.add(path.resolve(note));
            try {
                if (this.openPanels.has(note) || !this.effectiveAutoFor(note).on) { continue; }
                // ほかのウィンドウが起動したときの同期を引き継いだ（このウィンドウの印が切れた）— 残りはしない（extension の印 — 2026-12-14 のレビュー）
                if (opts.keepGoing && !(await opts.keepGoing())) { break; }
                let isDir = false;
                try { isDir = fs.statSync(note).isDirectory(); } catch { isDir = false; }
                if (!isDir || await this.needsFlatMigration(note)) { continue; }
                const outcome = await scheduler.runInBackground(note);
                if (outcome) { done.push({ note, outcome }); }
            } catch (e) {
                console.warn('[Notes] startup sync of a note failed:', e);
            }
        }
        // 閉じているノートの知らせ（両方残した・消せなかった・消さずに止めた・失敗 — ノートの名前つき）は、終わってからまとめて 1 回
        // （ADR-0019 D4 — 2026-12-14 のレビュー: 前は閉じているノートでは知らせず、開いても出なかった）。その状態はノートに残り、開いたときに
        // 同期のボタンのそばに出る（もう一度は知らせない）
        let notices: AutoSyncNotice[] = [];
        try { notices = scheduler.takeBackgroundNotices(); } catch { notices = []; }
        if (notices.length > 0) {
            showAutoSyncNotice({ level: notices.some((n) => n.level === 'error') ? 'error' : 'warning', text: notices.map((n) => n.text).join(' ') });
        }
        return done;
    }

    /** 使われなくなったとはっきり分かる同期の基準を消す（spec 20261207-1238-s3-sync-merge D1 — 失敗しても同期は終わっている） */
    private pruneSyncBasesAfterSync(folderPath: string): void {
        try {
            const states = this.folderProvider?.getRegistryStates?.();
            pruneSyncBases(defaultSyncBaseRoot(), {
                registeredNotes: this.folderProvider?.getAllFolders() || [],
                registryComplete: !!states && states.every((s) => !s.error),
                keepNotes: [folderPath],
                // その note の同期先をはっきり空にした（'s3-unset'）— Drive のフォルダがあればそれ（S3 の s3BucketPath が空でも消さない）、
                // 無ければ s3BucketPath（note-sync-location.ts）
                readBucketPath: readNoteSyncLocationForPrune,
            });
        } catch (pruneErr) {
            console.warn('[Notes] could not prune the S3 sync bases:', pruneErr);
        }
    }

    /**
     * Notes webview の localResourceRoots を組む。
     * media/vendor（拡張同梱）+ 自 note（folderPath）+ homeDir。
     * 別 note の md を sidepanel で開いたときにその note の画像/添付がロードできるよう、
     * homeDir（ホームディレクトリ丸ごと）を許可範囲に含める。standalone md（editorProvider）が
     * 既に homeDir を許可している方針に揃える（note は任意パスに散らばりうるが通常はホーム配下）。
     */
    private buildLocalResourceRoots(folderPath: string): vscode.Uri[] {
        // FR-RR-03: homeDir ハードコードを settings 由来の許可範囲に置換（空なら [homedir]）。
        const cfg = vscode.workspace.getConfiguration('fractal');
        const roots = resolveResourceRoots(cfg.get<string[]>('resourceRoots', []));
        return [
            vscode.Uri.joinPath(this.context.extensionUri, 'media'),
            vscode.Uri.joinPath(this.context.extensionUri, 'vendor'),
            vscode.Uri.file(folderPath),
            ...roots.map(p => vscode.Uri.file(p)), // settings 由来（空なら [homedir]＝後方互換）
        ];
    }

    // sprint 20260723-233506: fractal:// ページリンクを絶対 md パスに解決（node リンク＝pageId 無しは null）。
    private resolveFractalPageToAbsPath(href: string): string | null {
        const m = href.match(/^fractal:\/\/note\/([^/]+)\/([^/]+)\/page\/([^/?]+)$/);
        if (!m) return null;
        const folderName = decodeURIComponent(m[1]);
        const outFileId = decodeURIComponent(m[2]);
        const pageId = decodeURIComponent(m[3]);
        // D10: リンクは登録した全一覧の Note で解決する
        const folders = this.folderProvider?.getAllFolders() || [];
        const folderPath = folders.find(f => path.basename(f) === folderName);
        if (!folderPath) return null;
        return this.resolvePagePath(folderPath, outFileId, pageId);
    }

    // sprint 20260723-233506: 他 note / note 外 md をタブで開く時、その dir を localResourceRoots に union
    //   （Webview.options は writable。FR-TAB-08）。既に含まれていれば no-op。
    private ensureResourceRootForFile(panel: vscode.WebviewPanel, filePath: string): void {
        try {
            const dir = path.dirname(filePath);
            const current = panel.webview.options.localResourceRoots || [];
            const already = current.some(u => {
                const r = u.fsPath;
                return dir === r || dir.startsWith(r + path.sep);
            });
            if (already) return;
            panel.webview.options = {
                ...panel.webview.options,
                localResourceRoots: [...current, vscode.Uri.file(dir)],
            };
        } catch (e) {
            console.error('[Notes] ensureResourceRootForFile failed:', e);
        }
    }

    constructor(private context: vscode.ExtensionContext) {}

    /**
     * FR-MV-01: Notes タブの item を別 Note へ移動する。
     * QuickPick で移動先 Note (現在の note を除く) を選ばせ、物理移動 + 両 outline.note 整合 +
     * 移動先の先頭に登録。移動後に src webview を更新し Notes Folder ツリーを refresh。
     */
    private async handleMoveItemToOtherNote(
        itemId: string,
        fm: NotesFileManager,
        sender: NotesSender
    ): Promise<void> {
        const srcFolder = fm.getMainFolderPath();
        const folders = (this.folderProvider?.getFolders() || []).filter(f => f !== srcFolder);
        if (folders.length === 0) {
            vscode.window.showInformationMessage(t('notesMoveNoOtherNote') || 'No other note to move to.');
            return;
        }
        // resolveNoteLabel で noteTitle 反映のラベルを出す
        const { resolveNoteLabel } = require('./notesFolderProvider');
        const picked = await vscode.window.showQuickPick(
            folders.map(f => ({ label: resolveNoteLabel(f), description: f, folderPath: f })),
            { placeHolder: t('notesMoveOtherNotePick') || 'Move to which note?' }
        );
        if (!picked) { return; } // キャンセル → 何もしない

        // spec 20261207-1323-cleanup-reference-safety D6: 開いている画面の保存待ちの編集を書き出してから写し・後始末を数える
        //（この経路は notes の message handler の外 — handler は待たずに呼ぶ — なので、画面の返事を待っても詰まらない）
        await this.flushPendingSaves();
        // spec 20261119-1746 N18 / D10: 運んだ HTML（ツリーの HTML・md の 📎・.out の添付）の参照先の結果を 1 回知らせる
        const movedHtml: HtmlAssetOutcome[] = [];
        const itemTitle = fm.getStructure().items[itemId]?.title || itemId;
        const cleanup = emptyCleanupReport();
        const newId = await fm.moveFileItemToOtherNote(itemId, picked.folderPath, { htmlResults: movedHtml, report: cleanup });
        if (!newId) {
            vscode.window.showErrorMessage(t('notesMoveFailed') || 'Move failed.');
            return;
        }
        notifyHtmlAssetResults(movedHtml);
        // 元の後始末で残したもの（数えきれなかった・ゴミ箱へ移せなかった — D4 / D6）を知らせる
        const cleanupWarnings = sourceCleanupWarnings('move', srcFolder, cleanup, itemTitle);
        for (const w of cleanupWarnings) { vscode.window.showWarningMessage(w); }
        // src webview 更新 + ツリー refresh (dst は次回開いた時に反映)
        sender.postMessage({
            type: 'notesFileListChanged',
            fileList: fm.listFiles(),
            structure: fm.getStructureForWebview(),
            currentFile: fm.getCurrentFilePath(),
            noteFolderName: path.basename(srcFolder),
        });
        this.folderProvider?.refresh();
        // 元をゴミ箱へ移せなかった（複製になった）ときは、上の知らせだけ（「移動しました」とは言わない）
        // md・ノードも持っていたキャンバス（本体を残してツリーからだけ外した — spec 20261208-1235 レビュー F11）も、上の知らせだけ
        if (!cleanup.subjectKept && !cleanup.kept.some((k) => k.reason === 'owned')) { vscode.window.showInformationMessage(t('notesMoveDone') || 'Moved to the selected note.'); }
    }

    async openNotesFolder(folderPath: string): Promise<void> {
        // 同じフォルダのパネルが既に存在する場合はrevealして再利用
        const existing = this.openPanels.get(folderPath);
        if (existing) {
            existing.panel.reveal(vscode.ViewColumn.One);
            return;
        }

        // フォルダ存在確認 (N-45)
        if (!fs.existsSync(folderPath) || !fs.statSync(folderPath).isDirectory()) {
            vscode.window.showErrorMessage(`Notes folder not found: ${folderPath}`);
            return;
        }

        // --- パネル固有の状態（全てローカル変数） ---
        // FR-DS-04: 抽出キャッシュは globalStorageUri 配下（note フォルダ外 — S3 sync / cleanup の
        // 走査対象に載せない。ADRL-0058）。string 注入で NotesFileManager の vscode 非依存を維持
        const docCacheDir = path.join(this.context.globalStorageUri.fsPath, 'doc-extract');
        const fileManager = new NotesFileManager(folderPath, docCacheDir);

        // FR-MG-01: 起動時フラット移行ゲート。★ loadStructure より前に old layout を判定する。
        //   loadStructure() は読むだけでなく開いた瞬間に .note→outline.note rename / 旧 md renameSync /
        //   saveStructure 上書き（notes-file-manager.ts:201-282）でディスクを書き換えるため、old layout の
        //   note でこれを先に走らせると flat-migrate が扱う前にフォルダが変わってしまう。
        //   planMigration は read-only（fs 書き込みゼロ）なので、判定だけでは何も書き換えない。
        const flatMigrate = await import('./shared/flat-migrate');
        let migrationSummary: { pages: number; images: number; files: number; total: number; conflicts: number; copies: number } | null = null;
        try {
            migrationSummary = flatMigrate.summarizePlan(flatMigrate.planMigration(folderPath));
        } catch {
            migrationSummary = null; // 判定に失敗しても通常経路で開く（安全側）
        }
        const needsMigration = !!migrationSummary && migrationSummary.total > 0;

        // 本体ロード（loadStructure / listFiles / createFile / openFile）は old layout では skip する。
        // ★ early-return せず、この if で本体ロードだけを条件 skip する（下流の onDidReceiveMessage 配線には
        //   線形に到達させる = Migrate ボタンを無反応にしないため）。
        let fileList: ReturnType<typeof fileManager.listFiles> = [];
        let currentFilePath: string | null = null;
        let jsonContent = '{"version":1,"rootIds":[],"nodes":{}}';
        // 初期ファイルが .md（ext:'md' item）の場合は outliner でなく md ペインで開く。
        // md 本文を jsonContent に入れると webview の JSON.parse が落ちて空 outliner になる（バグ）。
        let initialMdContent: string | null = null;
        // spec 20261201-1713-canvas D3: 初期ファイルが canvas なら canvas の面で開く（jsonContent に入れると outliner が壊れる）
        let initialCanvasContent: string | null = null;
        if (!needsMigration) {
            // .note構造をロード（自動マイグレーション含む）
            fileManager.loadStructure();

            // ファイル一覧取得（空フォルダなら default outliner を自動作成）
            fileList = fileManager.listFiles();
            if (fileList.length === 0) {
                fileManager.createFile('default');
                fileList = fileManager.listFiles();
            }

            // 構造のツリー順で最初のファイルを開く
            // TASK-77 / FR-OPF-01: 初回表示で開く 1 本目が壊れていた場合も無言にしない
            const reportOpenFailure = (fp: string) => {
                const reason = fileManager.getLastOpenError() || '';
                vscode.window.showErrorMessage(
                    `${t('noteOpenFailed')}: ${path.basename(fp)}${reason ? ' — ' + reason : ''}`
                );
            };
            const firstFileId = fileManager.findFirstFileId();
            if (firstFileId) {
                const fp = fileManager.getFilePathById(firstFileId);
                const content = fileManager.openFile(fp);
                if (content !== null) {
                    currentFilePath = fp;
                    if (fp.endsWith('.md')) { initialMdContent = content; } else if (fp.endsWith('.canvas')) { initialCanvasContent = content; } else { jsonContent = content; }
                } else {
                    reportOpenFailure(fp);
                }
            } else if (fileList.length > 0) {
                const content = fileManager.openFile(fileList[0].filePath);
                if (content !== null) {
                    currentFilePath = fileList[0].filePath;
                    if (currentFilePath.endsWith('.md')) { initialMdContent = content; } else if (currentFilePath.endsWith('.canvas')) { initialCanvasContent = content; } else { jsonContent = content; }
                } else {
                    reportOpenFailure(fileList[0].filePath);
                }
            }
        }

        // パネル折り畳み状態を復元
        const panelCollapsed = this.context.globalState.get<boolean>(
            `notesPanelCollapsed:${folderPath}`, false
        );

        // WebviewPanel 作成
        const panel = vscode.window.createWebviewPanel(
            'fractal.notes',
            `Notes: ${path.basename(folderPath)}`,
            vscode.ViewColumn.One,
            {
                enableScripts: true,
                retainContextWhenHidden: true,
                localResourceRoots: this.buildLocalResourceRoots(folderPath),
            }
        );

        // パネルをMapに登録、dispose時に除去
        this.openPanels.set(folderPath, {
            panel,
            postMessage: (msg: any) => panel.webview.postMessage(msg),
            fileManager,
        });
        panel.onDidDispose(() => {
            this.openPanels.delete(folderPath);
        });

        // 翻訳の言語は最後に選んだもの（globalState。translate-langs.ts）。ほかの画面で選び直したらそろえる
        const sendTranslateLangFromConfig = () => {
            panel.webview.postMessage({ type: 'translateLangSelected', ...getTranslateLangs() });
        };
        const translateLangsSub = onDidChangeTranslateLangs(() => sendTranslateLangFromConfig());
        panel.onDidDispose(() => translateLangsSub.dispose());

        // HTML 生成
        const config = vscode.workspace.getConfiguration('fractal');
        const folderBaseUri = panel.webview.asWebviewUri(vscode.Uri.file(folderPath)).toString();
        if (needsMigration && migrationSummary) {
            // FR-MG-02: old layout → 本体でなく移行ゲート画面を出す。
            //   ★ getNotesWebviewContent は initData で fileManager.getStructure()（loadStructure に
            //   フォールバックしてディスク書換する）を呼ぶため、gate 経路では**呼ばない**。
            panel.webview.html = getNotesMigrationGateContent(
                panel.webview,
                this.context.extensionUri,
                { pages: migrationSummary.pages, images: migrationSummary.images, files: migrationSummary.files, total: migrationSummary.total },
                path.basename(folderPath)
            );
        } else {
            panel.webview.html = getNotesWebviewContent(
                panel.webview,
                this.context.extensionUri,
                {
                    theme: getCurrentTheme(this.context),
                    fontSize: config.get<number>('fontSize', 12),
                    toolbarMode: config.get<string>('toolbarMode', 'simple'),
                    webviewMessages: getWebviewMessages() as unknown as Record<string, string>,
                    enableDebugLogging: config.get<boolean>('enableDebugLogging', false),
                    showTranslateButtons: config.get<boolean>('showTranslateButtons', false),
                    showOpenInTextEditor: config.get<boolean>('showOpenInTextEditor', true),
                    imageMaxWidth: config.get<number>('imageMaxWidth', 400),
                    documentBaseUri: folderBaseUri,
                    folderName: path.basename(folderPath),
                },
                {
                    jsonContent,
                    fileList,
                    currentFilePath,
                    panelCollapsed,
                    mdOutlineOpen: this.context.globalState.get<boolean>(`notesMdOutlineOpen:${folderPath}`, false),
                    structure: fileManager.getStructure(),
                    panelWidth: fileManager.getPanelWidth(),
                    noteSidePanelWidth: fileManager.getSidePanelWidth(),
                    noteSidePanelOutlineWidth: fileManager.getSidePanelOutlineWidth(),
                    fileChangeId: fileManager.getFileChangeId(),
                    noteFolderName: path.basename(folderPath),  // FR-NT-01: noteTitle 未設定時の既定表示
                    currentFileTitle: currentFilePath ? fileManager.resolveTitleForPath(currentFilePath) : '',  // FR-TP-04: 初期タブ名
                    history: fileManager.getHistoryWithFreshTitles(),  // FR-HP: 最近開いたファイル履歴（title は最新解決）
                    historyPanelHeight: fileManager.getHistoryPanelHeight(),
                    historyPanelCollapsed: fileManager.getHistoryPanelCollapsed(),
                    // ツリー先頭が md item の場合は md ペインで初期表示（空 outliner バグ是正）
                    initialMd: (initialMdContent !== null && currentFilePath) ? {
                        content: initialMdContent,
                        documentBaseUri: panel.webview.asWebviewUri(vscode.Uri.file(path.dirname(currentFilePath))).toString(),
                    } : null,
                    initialCanvas: (initialCanvasContent !== null && currentFilePath) ? {
                        content: initialCanvasContent,
                        imageBaseUri: panel.webview.asWebviewUri(vscode.Uri.file(path.dirname(currentFilePath))).toString(),
                    } : null,
                }
            );
        }
        sendTranslateLangFromConfig();

        // 初期ファイルが md の場合、外部変更 watcher を張る（notesOpenFile 経由の mdMainOpened と対称。
        // mdMain はこの後で生成されるため次 tick で張る）
        if (initialMdContent !== null && currentFilePath) {
            const initialMdPath = currentFilePath;
            setImmediate(() => {
                mdMain.setupFileWatcher(initialMdPath).catch(e => {
                    console.error('[Notes] initial md setupFileWatcher error:', e);
                });
            });
            // FR-XP-01 (sprint 20260808-000219): 初期 md は notesOpenFile (mdMainOpened) を
            // 通らないため、ここでも assetContext を配線（mdMainOpened と対称）。
            panel.webview.postMessage({
                type: 'mainMdAssetContext',
                imageDir: resolveImagesDirForMd(initialMdPath),
                fileDir: resolveFilesDirForMd(initialMdPath),
                mdDir: path.dirname(initialMdPath)
            });
        }

        // サイドパネル管理
        const sidePanel = new SidePanelManager(
            {
                postMessage: (msg: any) => panel.webview.postMessage(msg),
                asWebviewUri: (uri: vscode.Uri) => panel.webview.asWebviewUri(uri),
            },
            {
                logPrefix: '[Notes]',
                // spec 20261208-1235-canvas-as-attachment D7: サイドパネルの md の中のキャンバス = 今のタブ（メインペイン）で開く
                //（webview の notesNavigateInAppLink がサイドパネルを閉じてタブで開く — 戻るで元の画面へ）
                onOpenCanvas: (href: string, sidePanelFilePath: string): boolean => {
                    const folders = this.folderProvider?.getAllFolders() || [fileManager.getMainFolderPath()];
                    const target = resolveCanvasOpenTarget(fileManager, folders, { fromPath: sidePanelFilePath, href });
                    if (!target) { vscode.window.showWarningMessage(t('canvasAttachmentNotFound')); return true; }
                    openCanvasTarget(fileManager, sender, platform, target, false);
                    return true;
                },
                // FR-FLV-29（再オープン①）: 開いた md がフォルダリンク配下なら title を返す（🔗 ヘッダ表示用）。
                // 判定は guardFolderSelection と同じ realpath 正規化の包含（symlink 誤判定回避）
                resolveLinkedFolderTitle: (fp: string) => {
                    try {
                        const items = fileManager.getStructure()?.items || {};
                        const real = fs.realpathSync(fp);
                        for (const id of Object.keys(items)) {
                            const it: any = items[id];
                            if (!it || it.type !== 'file' || it.ext !== 'folder' || !it.folderPath) { continue; }
                            let rootReal: string;
                            try { rootReal = fs.realpathSync(it.folderPath); } catch { continue; }
                            const rel = path.relative(rootReal, real);
                            if (rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel))) {
                                return it.title || path.basename(it.folderPath);
                            }
                        }
                    } catch { /* 判定失敗 = 表示なし（best-effort） */ }
                    return undefined;
                },
                // FR-HP-08/09: sidepanel で開いた md（リンク/subpage 遷移・他 note / note 外を含む）を Recent に記録。
                // sidePanelManager.openFile が sidepanel open の単一 choke point なので、ここ 1 箇所で全経路を捕捉する。
                onFileOpened: (fp: string) => {
                    if (!fp) return;
                    // ★reopen 2026-07-23: page md も含め全て note-md（絶対パス）で記録する（page-md kind 廃止）。
                    //   Recent クリックは kind によらず bridge.openFile(絶対パス) でメインペインに開くため、
                    //   記録も 1 種（note-md・絶対パス）に統一する。cross-note でも id が絶対パスなので自己完結。
                    // spec 20261027-1142-recent-history-nav D2: sidepanel で開いた md = side。
                    //   D3 の Back / Forward で開き直したとき（noHistory）は sidePanel.openFile がここを呼ばない。
                    fileManager.recordFileHistory(fp, 'side');
                    postHistoryRefresh();
                },
                // spec 20261027-1142 D2: sidepanel の viewer で開いたファイル（outliner の 📎 等）= side
                onViewerOpened: (fp: string) => {
                    if (!fp) return;
                    fileManager.recordViewerFileHistory(fp, 'side');
                    postHistoryRefresh();
                },
            }
        );
        // 履歴パネル再描画（provider 既存の notesFileListChanged パターン）
        function postHistoryRefresh(): void {
            panel.webview.postMessage({
                type: 'notesFileListChanged',
                fileList: fileManager.listFiles(),
                structure: fileManager.getStructureForWebview(),
                currentFile: fileManager.getCurrentFilePath(),
                noteFolderName: path.basename(folderPath),
            });
        }

        // v0.207.82: Notes 内 .md メインペイン管理 (sidepanel と同じ
        // openTextDocument + FileSystemWatcher + WorkspaceEdit パターン)
        const mdMain = new NotesMdMainManager({
            postMessage: (msg: any) => panel.webview.postMessage(msg),
            asWebviewUri: (uri: vscode.Uri) => panel.webview.asWebviewUri(uri),
        }, (filePath: string, content: string) => {
            // FR-TH-02 (★MEDIUM-3): 外部編集で確定した md の先頭 H1 を tree title に反映。
            // NotesMdMainManager は fileManager/sender を持たないため、fileManager/webview に
            // 到達できるこの生成側で反映する（hybridWatcher / onDidChangeTextDocument 両 fire site から呼ばれる）。
            let needResend = fileManager.syncTitleFromH1(filePath, content);
            // FR-TP-04（再オープン③・兄弟経路）: syncTitleFromH1 は tree item 専用。open-new-tab で開いた
            //   tree 外 md（page md 等）を外部プロセスが H1 書換した場合も、Recent history に note-md（絶対パス）で
            //   在れば再送する（notesSaveCurrentMd / saveSidePanelFile と対称。これが無いと tree 外 md の外部編集が
            //   Recent/tab に反映されない）。
            if (!needResend) {
                const fp = path.resolve(filePath);
                needResend = (fileManager.getHistory() || []).some(
                    (e) => e.kind === 'note-md' && path.resolve(e.id) === fp);
            }
            if (needResend) {
                panel.webview.postMessage({
                    type: 'notesFileListChanged',
                    fileList: fileManager.listFiles(),
                    structure: fileManager.getStructureForWebview(),
                    currentFile: fileManager.getCurrentFilePath(),
                    noteFolderName: path.basename(folderPath),
                });
                this.folderProvider?.refresh();
            }
        });

        // --- drawio watcher (MD-48 / Notes 経路): 既存 sidePanelManager とは完全分離 ---
        // NT-14 / OL-22 / MD-24 を破壊しないため、sidePanelManager / fileManager の経路には触らない。
        // Notes mode では side panel で .md を開いた際に当該 MD の drawio 参照を抽出し watcher 登録する。
        const drawioWatcher = new DrawioWatcherRegistry({
            // BUG-FIX (drawio.svg 外部編集が一部反映されない症状):
            //   旧実装は vscode.workspace.createFileSystemWatcher のみ。drawio Desktop 等の
            //   atomic-rename 保存 (write tmp → rename) を取りこぼすケースがあった。
            //   createDrawioFileWatcher は fs.watchFile (1s polling) を fallback として併用し、
            //   FileSystemWatcher の取りこぼしを polling で確実に検知する。
            createFileSystemWatcher: (drawioPath: string) =>
                createDrawioFileWatcher(drawioPath, vscode, fs),
            debounceMs: 200,
            onChange: (drawioPath: string, mdPaths: string[]) => {
                // mdPaths のいずれかが現在開いている side panel の .md と一致する場合のみ通知
                const watched = sidePanel.watchedPath;
                if (!watched) return;
                if (mdPaths.indexOf(watched) === -1) return;
                try {
                    const stat = fs.statSync(drawioPath);
                    panel.webview.postMessage({
                        type: 'sidePanelMessage',
                        data: {
                            type: 'drawioFileChanged',
                            path: drawioPath,
                            mtime: stat.mtimeMs
                        }
                    });
                } catch {
                    // file removed etc.
                }
            }
        });

        const refreshDrawioRefsForMd = (mdPath: string) => {
            try {
                if (!fs.existsSync(mdPath)) {
                    drawioWatcher.removeMd(mdPath);
                    return;
                }
                const content = fs.readFileSync(mdPath, 'utf8');
                const refs = extractDrawioReferences(content, path.dirname(mdPath));
                drawioWatcher.setReferences(mdPath, refs);
            } catch (err) {
                console.warn('[Notes] refreshDrawioRefsForMd error:', err);
            }
        };

        // SidePanelManager の onDidChangeTextDocument を観測する独立 listener を追加
        // (sidePanelManager 自体には触らない — 並走 listener として動作)
        const sidePanelDocChangeSub = vscode.workspace.onDidChangeTextDocument(e => {
            const watched = sidePanel.watchedPath;
            if (!watched) return;
            if (e.document.uri.fsPath !== watched) return;
            // sidePanelManager の applyEdit 経路にも同じ event が流れるが、内容差し替えのみ
            // — ここでは drawio refs だけ更新（document 経路には書き込まない）
            try {
                const refs = extractDrawioReferences(e.document.getText(), path.dirname(watched));
                drawioWatcher.setReferences(watched, refs);
            } catch (err) {
                console.warn('[Notes] drawio refs update error:', err);
            }
        });

        // Register openPage function for external access (in-app page links)
        const panelEntry = this.openPanels.get(folderPath);
        if (panelEntry) {
            panelEntry.openPage = async (filePath: string) => {
                // External openPage call (e.g., user clicks a page) → fresh open (clear nav history)
                await sidePanel.openFile(filePath, true);
                // MD-48: drawio refs 再スキャン（独立 watcher）
                refreshDrawioRefsForMd(filePath);
            };
        }

        // Sender
        const sender: NotesSender = {
            postMessage: (msg: unknown) => {
                panel.webview.postMessage(msg);
            },
        };

        // TASK-14: 非 viewer file open の正典（desktop=OS アプリ / remote=ブラウザダウンロード縮退 —
        // openExternal(file://server-path) は remote で無反応になるため）
        const openLocalFileSmart = (absPath: string) => openFileExternalOrDownload({
            isRemote: !!vscode.env.remoteName,
            openExternal: (p) => { vscode.env.openExternal(vscode.Uri.file(p)); },
            toWebviewUri: (p) => panel.webview.asWebviewUri(vscode.Uri.file(p)).toString(),
            postMessage: (m) => { panel.webview.postMessage(m); },
            ensureResourceRoot: (dir) => { this.ensureResourceRootForFile(panel, path.join(dir, 'x')); },
        }, absPath);

        // FR-FLV-33（ADRL-FVR-1）: fv 自動リロード — fs.watch(recursive)。
        // VS Code FSW は workspace 外パスに fire しない（MD-48）ため使わない。縮退 = 契機リフレッシュ
        const fvAutoReload = createFolderViewAutoReload({
            fsNs: fs,
            listDir: (id: string, rel: string) => { void folderViewList(fileManager, id, rel, sender); },
        });

        // Notes-mode drop-import handler factory (DRY: dropFilesImport + dropVscodeUrisImport 共通骨格)
        // Close over fileManager / folderPath / panel / senderRef so the two dispatchers are one-liners
        const makeNotesDropHandler = <P>(
            senderRef: NotesSender,
            processor: (payload: P, ctx: import('./shared/drop-import').DropImportContext, opts?: import('./shared/drop-import').DropImportOpts) => Promise<import('./shared/drop-import').DropImportResult[]>
        ) => createDropImportHandler(processor, {
            resolveDirs: () => {
                const currentOutFilePath = fileManager.getCurrentFilePath();
                const pagesDir = fileManager.getPagesDirPath();
                return {
                    fileDir: fileManager.getOutlinerFileDirPath(),
                    pageDir: pagesDir,
                    imageDir: fileManager.getOutlinerImageDirPath(),
                    outDir: currentOutFilePath ? path.dirname(currentOutFilePath) : fileManager.getMainFolderPath()
                };
            },
            postMessage: (msg: Record<string, unknown>) => senderRef.postMessage(msg),
            getDisplayUri: (p: string) => panel.webview.asWebviewUri(vscode.Uri.file(p)).toString(),
            onFailed: () => {
                vscode.window.showWarningMessage(t('dropImportFailed'));
            },
            // spec 20261119-1746 A1 / A3: 運べなかった参照先（D2 外・失敗・上限）と、中身だけ届いた HTML・md の
            // ローカル参照（D4）を 1 回の drop で 1 回ずつ知らせる（createDropImportHandler が集めて呼ぶ）。
            // HTML の結果は待ち行列へ（F7: ファイルとフォルダを一緒に落とした drop は、フォルダ側の結果と合わせて 1 回）
            onHtmlAssets: queueHtmlAssetResults,
            onDropWithoutPath: notifyDropWithoutPath,
        });

        // v0.207.96: Streaming D&D sink for files > 50MB.
        // Mirrors the file/outDir resolution that makeNotesDropHandler uses.
        const dropStreamHost = new DropStreamHost({
            resolveDirs: () => {
                const currentOutFilePath = fileManager.getCurrentFilePath();
                return {
                    fileDir: fileManager.getOutlinerFileDirPath(),
                    outDir: currentOutFilePath ? path.dirname(currentOutFilePath) : fileManager.getMainFolderPath()
                };
            },
            postMessage: (msg) => sender.postMessage(msg),
            onFailed: () => {
                vscode.window.showWarningMessage(t('dropImportFailed'));
            }
        });

        // FR-FLV: folder link CRUD の VS Code 依存注入（folderLink* export 関数へ渡す）
        const folderLinkDeps: FolderLinkDeps = {
            showOpenDialog: (options) => vscode.window.showOpenDialog(options) as Promise<Array<{ fsPath: string }> | undefined>,
            showInputBox: (options) => Promise.resolve(vscode.window.showInputBox(options)),
            showErrorMessage: (message) => { vscode.window.showErrorMessage(message); },
            showInformationMessage: (message) => { vscode.window.showInformationMessage(message); },
            executeCommand: (command, arg) => { vscode.commands.executeCommand(command, arg); },
            clipboardWriteText: (text) => { vscode.env.clipboard.writeText(text); },
            uriFile: (p) => vscode.Uri.file(p),
            t: (key) => t(key as any),
        };

        // FR-FLV: folder view fs 操作の VS Code 依存注入（folderView* export 関数へ渡す）
        const folderViewDeps: FolderViewDeps = {
            showInputBox: (options) => Promise.resolve(vscode.window.showInputBox(options)),
            showErrorMessage: (message) => { vscode.window.showErrorMessage(message); },
            t: (key) => t(key as any),
            trashDelete: async (absPath, recursive) => {
                await vscode.workspace.fs.delete(vscode.Uri.file(absPath), { useTrash: true, recursive });
            },
            openMdInSidePanel: async (absPath) => {
                await sidePanel.openFile(absPath, true);
            },
            openViewerPanel: async (absPath) => {
                try {
                    if (await sidePanel.tryOpenViewerPanel(absPath)) { return; }
                } catch { /* 縮退 */ }
                await openLocalFileSmart(absPath); // viewer 不能時は外部起動（remote はダウンロード）に縮退
                postHistoryRefresh();   // spec 20261211-0047 D1: folderViewOpen が記録した Recent を画面へ（viewer で開けば onViewerOpened が送る）
            },
            openExternal: async (absPath) => {
                await openLocalFileSmart(absPath);
                postHistoryRefresh();   // spec 20261211-0047 D1（同上 — 外のアプリで開いたとき）
            },
            ensureResourceRoot: (rootAbs) => {
                // ensureResourceRootForFile は dirname(filePath) を union するため、
                // folderRoot 自体を root にするには「root 直下の仮ファイルパス」を渡す
                //（dirname(root/x) = root。root をそのまま渡すと親 dir が開いてしまう）
                this.ensureResourceRootForFile(panel, path.join(rootAbs, 'x'));
            },
            renameFs: (absSrc, absDst) => { fs.renameSync(absSrc, absDst); },
            revealInOS: (absPath) => { vscode.commands.executeCommand('revealFileInOS', vscode.Uri.file(absPath)); },
            clipboardWriteText: (text) => { vscode.env.clipboard.writeText(text); },
        };

        // 🔴 件数確認 modal の**唯一の実装**（TASK-39 = reviewer iteration 3 QUAL3-3）。
        // 以前は `folderMoveDeps` と `platformBatchDeps` に byte 一致の 7 行が複製されていた。
        //
        // 🔴 **ユーザーが読む文字列は全スロットを可変にする**（TASK-41 = reviewer iteration 4 DSN-15）:
        // TASK-39 は本文（bodyKey）だけを引数化し実行ボタンの key を Import 側に固定したため、
        // 「Transfer 201 items?」の modal に「取り込む」ボタンが出る非対称が残った
        // （= QUAL3-4「文言が操作と一致しない」の、対象を本文からボタンへ移した再発）。
        // 共有してよいのは **modal オプションと戻り値の一致判定だけ**で、
        // 本文・ボタンのラベルは操作ごとに変える。既存規約も
        // 「<action>Confirm と <action>ConfirmProceed を対で足す」形（importFolder / exportFolder とも）。
        //
        // ⚠️ この直下の 2 行に i18n key の字面を書かないこと: TC-MSEL-27 / 27b は
        // provider 全体の**出現回数**で重複を数えるため、コメント中の字面も 1 件として拾う
        // （iteration 5 で実際にこれで RED になった）。
        /**
         * modal を出す**唯一の実装**（TASK-14 / QUAL3-3 の番人が「複製されていない」ことを検査する）。
         * 件数確認（2 択）が使う。新たに modal が要る操作もここを共有して実装を 1 箇所に保つ
         * （同名衝突の 3 択は ADRL-0132 で廃止）。
         */
        const showModalChoice = async (body: string, ...items: string[]): Promise<string | undefined> =>
            await vscode.window.showWarningMessage(body, { modal: true }, ...items);

        const confirmLargeWith = (
            bodyKey: 'importFolderConfirm' | 'batchTransferConfirm',
            proceedKey: 'importFolderConfirmProceed' | 'batchTransferConfirmProceed'
        ) =>
            async (totalCount: number): Promise<boolean> => {
                const proceed = t(proceedKey);
                const answer = await showModalChoice(
                    t(bodyKey).replace('{count}', String(totalCount)), proceed);
                return answer === proceed;
            };

        // FR-FLV: 面間 D&D（複製成功 → 元 trash = INV-5）の VS Code 依存注入
        const folderMoveDeps: FolderMoveDeps = {
            showErrorMessage: (message) => { vscode.window.showErrorMessage(message); },
            // FR-FDP-09 / NFR-FDP-06（TASK-08）: フォルダを含む転送の内訳通知
            showInformationMessage: (message) => { vscode.window.showInformationMessage(message); },
            t: (key) => t(key as any),
            trashDelete: async (absPath, recursive) => {
                await vscode.workspace.fs.delete(vscode.Uri.file(absPath), { useTrash: true, recursive });
            },
            // FR-FLV-34: 移動系の trash 失敗フォールバック専用（trashSourceBestEffort のみが使う）
            deleteFile: async (absPath, recursive) => {
                await vscode.workspace.fs.delete(vscode.Uri.file(absPath), { useTrash: false, recursive });
            },
            toDisplayUri: (absPath) => panel.webview.asWebviewUri(vscode.Uri.file(absPath)).toString(),
            // FR-MSEL-02/04 / NFR-MSEL-02/03 (§4-3b / §4-4 / TASK-29): 複数選択 D&D の batch。
            // 🔴 文言・閾値は Import folder（FR-OIF-03）と**同一のものを共有**する
            //（第 3 の上限実装を書かない = checkBatchLimit が FOLDER_IMPORT_* 定数を使う）。
            // fv⇄tree は実際に linkedfd のフォルダが絡む経路なので Import 系の文言が正しい
            confirmLarge: confirmLargeWith('importFolderConfirm', 'importFolderConfirmProceed'),
            notifyLimitExceeded: () => { vscode.window.showWarningMessage(t('importFolderTooMany')); },
            // NFR-MSEL-03: 集計通知は 1 回だけ（batchDndSummary を消費）
            notifyOutcome: (outcome) => { notifyBatchOutcome(outcome); },
        };

        // FR-MSEL-04 / NFR-MSEL-02/03 (TASK-35 / TASK-39): note tree → outliner / md の batch 用 deps。
        //
        // 🔴 **`folderMoveDeps` から導出する**（TASK-39 = reviewer iteration 3 QUAL3-3）:
        // 元は独立リテラルで 3 プロパティを byte 一致で複製していた。本 sprint 自身が
        // `menu-placement.js` / `batch-payload.js` の冒頭で「同型の字面コピーは片方だけ fix が
        // 入って drift する」と警告している失敗クラスの 3 回目だったため導出に寄せた。
        //
        // 🔴 **閾値は共有のまま・文言だけ差し替える**（TASK-39 = QUAL3-4）:
        // この 4 経路は note ツリー内の既存 item をフラットに複数選択して D&D する操作で、
        // ディスク上のフォルダ走査も階層深度も無い。Import folder 文言の
        // "from this folder" / "20 levels deep" は事実に反するので `batchTransfer*` を使う。
        // 閾値定数（FOLDER_IMPORT_*）は `checkBatchLimit` 経由で共有し続ける
        //（第 3 の上限実装を書かない = 既存方針）。
        const platformBatchDeps = {
            ...folderMoveDeps,
            confirmLarge: confirmLargeWith('batchTransferConfirm', 'batchTransferConfirmProceed'),
            notifyLimitExceeded: () => { vscode.window.showWarningMessage(t('batchTransferTooMany')); },
        };

        /**
         * サイドパネル「Open in tab」/ 左ツリー右クリック「Open in new tab」→ webview 内タブ（FR-TAB-02・NFR-TAB-04）。
         * sprint 20260725: md/.out 両対応。sprint 20260906-024639（FR-FTB-02）: `kindHint='file'` で
         * **kind='file' タブ**（viewer 素材 `{viewerKind, viewerFileUri}` を extra に載せる）に拡張。
         *
         * - kind / サイズ判定は `resolveWebviewTabKind`（`isViewerTarget` / `VIEWER_SIZE_LIMIT` の唯一の判定点を使う）
         * - `localResourceRoots` の union は `ensureResourceRootForFile` に一本化（webview 側で URI を組まない）
         * - 戻り値 **false = タブを開いていない**（縮退すべき）。呼び出し側が OS 既定アプリへ落とす（FR-FTB-03）
         */
        const openFileInWebviewTabImpl = (filePath: string, kindHint?: 'file'): boolean => {
            if (!filePath || !fs.existsSync(filePath)) {
                vscode.window.showWarningMessage(`File not found: ${filePath}`);
                return false;
            }
            let statSize: number | null = null;
            if (kindHint === 'file') {
                try { statSize = fs.statSync(filePath).size; } catch { statSize = null; }
            }
            const res = resolveWebviewTabKind(filePath, kindHint, statSize);
            if ('degrade' in res) { return false; }   // viewer 非対象 / 50MB 超 → 呼び出し側が縮退
            this.ensureResourceRootForFile(panel, filePath);
            const msg: Record<string, unknown> = { type: 'openInWebviewTab', filePath, kind: res.kind };
            if (res.kind === 'file') {
                msg.title = path.basename(filePath);
                msg.extra = {
                    viewerKind: res.viewerKind,
                    viewerFileUri: panel.webview.asWebviewUri(vscode.Uri.file(filePath)).toString(),
                    // spec 20261119-1746 SEC-1: html の埋め込みの一覧（タブの state に残り、タブを開き直しても同じ一覧で開く）
                    ...(res.viewerKind === 'html' ? { viewerEmbedAllow: htmlEmbedAllowUris(panel.webview, filePath) } : {}),
                };
            }
            panel.webview.postMessage(msg);
            return true;
        };

        // Platform Actions (全てローカル変数 panel / fileManager / folderPath をキャプチャ)
        // md 本文リンクの解決（clamp）: md = mainFolder 配下 / file = その md の files dir 配下（copyLinkPath と同じ）
        const notesMdLinkResolvers = (mdFilePath: string): MdLinkResolvers => {
            // eslint-disable-next-line @typescript-eslint/no-var-requires
            const { resolveLinkTargetUnder } = require('./shared/path-safety');
            return {
                resolveMd: (url: string) => resolveLinkTargetUnder(fileManager.getMainFolderPath(), mdFilePath, url),
                resolveFile: (url: string) => resolveLinkTargetUnder(resolveFilesDirForMd(mdFilePath), mdFilePath, url),
                // spec 20261208-1235-canvas-as-attachment（レビュー F7）: md の中のキャンバス（md の note の直下）
                resolveCanvas: (url: string) => canvasLinkTargetForMenu(mdFilePath, url, fileManager.getMainFolderPath()),
            };
        };
        // W10: ツリーの項目 1 件分の転送（D&D の batch と clipboard の pasteTreeClip が**同じ関数**を回す）。
        // keepSource = ツリーの cmd+c を別の note・linkedfd の md へ貼るとき（正典が実体を複製するので台帳を残す）
        // asBlock = 複数件のとき（subpage を 1 行 1 リンクにする）。md の実体は台帳から引く（treeMdItemToMdEditor）
        // （outliner 宛ての 1 件分は CAA-AC-4 mixed-drop から notes-message-handler の treeItemDropResultIntoOut — D&D の batch と clipboard が
        //  同じ関数を回し、結果を 1 本の dropFilesResult にまとめる: importTreeItemsIntoOutBatch / pasteTreeClipIntoOut）
        // 種類ごとの振り分けは正典 notes-message-handler.treeItemToMdEditor（MCP の fractal_attach relink も同じ関数 — spec 20261216-0102-mcp-remaining-parity）。
        // md の subpage のリンクは panel へ直に送る（前と同じ）
        const treeItemToMdEditor = (it: TreeBatchItem, sidePanelFilePath: string | null, senderRef: NotesSender, keepSource?: boolean, asBlock?: boolean) =>
            treeItemToMdEditorCore(fileManager, senderRef, it, sidePanelFilePath, keepSource, asBlock, { postMessage: (m: unknown) => panel.webview.postMessage(m) });

        const platform: NotesPlatformActions = {
            openExternalLink: (href: string) => {
                vscode.env.openExternal(vscode.Uri.parse(href));
            },
            // FR-FV-07（SEC-2）: viewer「OS で開く」— fs パスなので Uri.file で開く
            openViewerFallback: (filePath: string) => {
                vscode.env.openExternal(vscode.Uri.file(filePath));
            },
            // FR-FV-08: viewer ツールバー 4 アクション（sprint 20260815-075428 再オープン / TASK-15）
            viewerOpenInNewTab: (filePath: string, kind?: string) => {
                vscode.commands.executeCommand('vscode.openWith', vscode.Uri.file(filePath), viewerViewType(kind));
            },
            viewerCopyPath: (filePath: string) => {
                vscode.env.clipboard.writeText(filePath);
            },
            viewerCopyInAppLink: (filePath: string) => {
                // 逆引きは共有ヘルパ（3 系統で同一手順 — src/shared/viewer-inapp-link.ts の判断コメント）
                const link = buildInAppFileLinkForFolder(folderPath, filePath);
                if (!link) {
                    // 通知キーは WebviewMessages 側（t() の Messages には無い — getWebviewMessages 経由）
                    vscode.window.showWarningMessage(getWebviewMessages().viewerCopyInAppLinkFailed);
                    return;
                }
                vscode.env.clipboard.writeText(link);
            },
            viewerExportFile: async (filePath: string) => {
                // 単品コピー DL（mindmap-export-host.ts:44-58 precedent 型）。spec 20261119-1746 F5: HTML は参照先ごと（3 面とも exportViewerFile）
                await exportViewerFile(filePath);
            },
            openResourceRootsSettings: () => {
                vscode.commands.executeCommand('workbench.action.openSettings', 'fractal.resourceRoots');
            },
            // FR-MG-03/05/07: 起動時移行ゲートの「移行する」→ backup → validate → execute → 成功で reopen。
            runFlatMigration: async () => {
                const flatMigrate = await import('./shared/flat-migrate');
                try {
                    const plan = flatMigrate.planMigration(folderPath); // 再計算（再試行対応）
                    const v = flatMigrate.validatePlan(plan);
                    if (!v.ok) {
                        sender.postMessage({ type: 'migrationFailed', reasons: v.reasons.slice(0, 5) });
                        return;
                    }
                    // ★ FR-MG-07: executePlan（実ファイル rename/copy/rmdir）の前に note フォルダを丸ごと backup。
                    //   backup 先は noteDir の「外」（planMigration/executePlan の走査対象外・自己参照回避）。
                    let backupPath: string;
                    try {
                        backupPath = this.backupNoteFolder(folderPath);
                    } catch (e) {
                        // backup に失敗したら破壊的操作を走らせない（保険が無い状態で executePlan しない）。
                        sender.postMessage({ type: 'migrationFailed', reasons: ['バックアップに失敗したため移行を中止しました: ' + String((e as Error).message || e)] });
                        return;
                    }
                    const res = flatMigrate.executePlan(plan);
                    if (res.rolledBack) {
                        // FR-MG-09: 移行中エラー → executePlan が自動で旧レイアウトに巻き戻し済み。復旧場所も明示。
                        sender.postMessage({ type: 'migrationFailed', reasons: [
                            '移行中にエラーが発生したため、旧レイアウトに自動復元しました: ' + (res.error ?? ''),
                            'バックアップ（移行前の完全な状態）: ' + backupPath,
                        ] });
                        return;
                    }
                    // ★ FR-MG-08/11/12: 成功（backup 済み + rolledBack=false）→ 旧 outliner サブフォルダを削除して
                    //   note 直下をクリーンに。実削除は flat-migrate.cleanupOldDirs に閉じ込め（DOD-24 allowlist）。
                    //   ★ FR-MG-12 で画像/添付も cross-outliner 横断探索するため、plan.unresolved に残るのは
                    //   「全候補を探しても実体がどこにも無い」= 真の元々壊れリンクだけ → 削除してよい（失うもの無し）。
                    //   掃除失敗は非致命（backup に原本あり）→ log のみ、移行は成功扱い。
                    try {
                        const cleaned = flatMigrate.cleanupOldDirs(plan);
                        if (cleaned.errors.length > 0) {
                            console.warn('[NotesMigration] cleanup errors (non-fatal, backup exists):', cleaned.errors);
                        }
                    } catch (e) {
                        console.warn('[NotesMigration] cleanupOldDirs failed (non-fatal):', e);
                    }
                    // 成功 → 開き直し（flat になったので次の open は本体が出る = FR-MG-04。backup は残す）。
                    await this.disposeAndReopenNotePanel(folderPath);
                    // FR-MG-09/11: backup 場所 + 復旧手順を明示。元々壊れリンク（unresolved）があれば併せて通知。
                    const broken = (plan.unresolved || []);
                    if (broken.length > 0) {
                        vscode.window.showWarningMessage(
                            t('migrationDoneUnresolved') + `${broken.slice(0, 5).join(' / ')}${broken.length > 5 ? ` (+${broken.length - 5})` : ''} — ` +
                            t('migrationDoneBackup') + backupPath
                        );
                    } else {
                        vscode.window.showInformationMessage(
                            t('migrationDoneBackup') + backupPath + t('migrationDoneRecovery')
                        );
                    }
                } catch (e) {
                    sender.postMessage({ type: 'migrationFailed', reasons: [String((e as Error).message || e)] });
                }
            },
            exportBundle: (rootMdAbs: string, options) => {
                void runExportBundle(rootMdAbs, options);
            },
            // FR-PDF-08 / TASK-11: Notes panel の PDF export。メッセージを受けた自 panel を
            // opts.panel で渡し getTargets 走査を省く（editorProvider / outlinerProvider の
            // case 'exportPdf' と同型）。targetHint は webview 側が付与:
            //   Notes md タブ（main pane bridge）='main-md' / .out タブ + sidepanel header='sidepanel-md'。
            // pdf-export-webview 側の resolvePdfTarget が hint に従って main/sidepanel md を解決する。
            exportPdf: (targetHint?: string) => {
                const deps = buildPdfExportDeps(() => [], (k) => t(k as any));
                void runExportMdToPdf(deps, {
                    panel: panel as unknown as PdfPanelLike,
                    targetHint: targetHint || 'main-md',
                });
            },
            exportOutlinerNodesBundle: (args) => {
                void runExportOutlinerNodesBundle(args as Parameters<typeof runExportOutlinerNodesBundle>[0]);
            },
            // FR-EXF-01: Export folder（node 木 → ディレクトリ木）。Notes 面は note 配下への出力を
            // 既存 guardFolderSelection で拒否する（duplicate は通す — design §C5）。
            exportOutlinerFolder: (args) => {
                void runFolderExportWithDialog({
                    tree: args.tree,
                    srcOutDir: args.srcOutDir,
                    srcPagesDir: args.srcPagesDir,
                    srcFileDir: args.srcFileDir,
                    srcImageDir: args.srcImageDir,
                    guard: (destPath: string) => fileManager.guardFolderSelection(destPath),
                });
            },
            navigateInAppLink: (href: string) => {
                vscode.commands.executeCommand('fractal.navigateInAppLink', href);
            },
            // ── spec 20261201-1713-canvas ──
            // D10: canvas のリンクカード・パスの貼り付けは登録した全一覧の和集合で解決する
            getAllNoteFolders: () => this.folderProvider?.getAllFolders() || [fileManager.getMainFolderPath()],
            // 画像の相対パス（item.src）の基点 = canvas の dir（note フォルダ = localResourceRoots に入っている）
            getCanvasImageBaseUri: (canvasFilePath: string): string => {
                if (!canvasFilePath) { return ''; }
                this.ensureResourceRootForFile(panel, canvasFilePath);
                return panel.webview.asWebviewUri(vscode.Uri.file(path.dirname(canvasFilePath))).toString();
            },
            // spec 20261207-1143-canvas-icon-libraries D1: アイコン集の並び（見本の画像は host が読んで data URL で渡す —
            // 集のフォルダを localResourceRoots に足さない: options を変えると VS Code は webview を読み込み直す）。spec 20261216-0347-icon-library-manager
            // D1 / D2: 置き場 ~/.fractal/icon-libraries.json の行（無ければ今の設定から 1 回だけ移す）・「アイコン集を足す…」「管理…」はアイコン集の画面
            getCanvasIconLibraries: () => hostIconLibraries(),
            openCanvasIconManager: () => {
                vscode.commands.executeCommand('fractal.manageIconLibraries');
            },
            // 右クリック「リンクを置く」は canvas の中のポップアップ（spec 20261207-0011-canvas-round2 D5 — 候補は
            // notes-message-handler の notesCanvasLinkCandidates が正典 listCanvasLinkCandidates で返す。QuickPick は使わない）
            requestInsertLink: async (text: string, sender: { postMessage(msg: unknown): void }) => {
                const linkUrl = await vscode.window.showInputBox({
                    prompt: t('enterUrl'),
                    placeHolder: 'https://example.com'
                });
                if (linkUrl) {
                    const linkText = text || await vscode.window.showInputBox({
                        prompt: t('enterLinkText'),
                        placeHolder: 'Link text',
                        value: 'link'
                    }) || 'link';
                    sender.postMessage({
                        type: 'insertLinkHtml',
                        url: linkUrl,
                        text: linkText
                    });
                }
            },
            openFileInEditor: (filePath: string) => {
                const uri = vscode.Uri.file(filePath);
                // spec 20261201-1713-canvas D3: .canvas は canvas の custom editor（タブの「Open in Standalone」）
                vscode.commands.executeCommand('vscode.openWith', uri, /\.canvas$/i.test(filePath) ? 'fractal.canvas' : 'fractal.editor');
            },
            openPageInSidePanel: async (filePath: string, lineNumber?: number, query?: string, occurrence?: number) => {
                if (!fs.existsSync(filePath)) {
                    vscode.window.showWarningMessage(`Page file not found: ${filePath}`);
                    return;
                }
                // Outliner → side panel = fresh open (clear nav history → back button starts disabled)
                await sidePanel.openFile(filePath, true);
                // MD-48: drawio refs 再スキャン
                refreshDrawioRefsForMd(filePath);
                // キーワードベースのジャンプを優先（行番号は表示HTMLとずれて失敗するため）
                if (query) {
                    setTimeout(() => {
                        panel.webview.postMessage({
                            type: 'scrollToText',
                            text: query,
                            occurrence: occurrence || 0,
                        });
                    }, 500);
                } else if (lineNumber !== undefined) {
                    setTimeout(() => {
                        panel.webview.postMessage({
                            type: 'scrollToLine',
                            lineNumber: lineNumber,
                        });
                    }, 500);
                }
            },
            openFileExternal: async (filePath: string) => {
                const uri = vscode.Uri.file(filePath);
                await vscode.commands.executeCommand('vscode.open', uri);
            },
            openInTextEditor: () => {
                const fp = fileManager.getCurrentFilePath();
                if (fp) {
                    vscode.commands.executeCommand('vscode.openWith', vscode.Uri.file(fp), 'default');
                }
            },
            copyFilePath: () => {
                const fp = fileManager.getCurrentFilePath();
                if (fp) {
                    vscode.env.clipboard.writeText(fp);
                }
            },
            copyPagePaths: (paths: string[]) => {
                vscode.env.clipboard.writeText(paths.join('\n'));
            },
            requestInsertImage: async (sidePanelFilePath: string) => {
                // FR: sidepanel で開いている md の場所を基準に保存（別 note / 非 note 対応）
                const imagesDir = resolveImagesDirForMd(sidePanelFilePath);
                if (!fs.existsSync(imagesDir)) fs.mkdirSync(imagesDir, { recursive: true });
                const options: vscode.OpenDialogOptions = {
                    canSelectMany: false,
                    filters: { 'Images': ['png', 'jpg', 'jpeg', 'gif', 'svg', 'webp'] },
                };
                const fileUris = await vscode.window.showOpenDialog(options);
                if (fileUris && fileUris[0]) {
                    const srcPath = fileUris[0].fsPath;
                    const imgFileName = path.basename(srcPath);
                    const destPath = path.join(imagesDir, imgFileName);
                    fs.copyFileSync(srcPath, destPath);
                    const spDir = path.dirname(sidePanelFilePath);
                    const relPath = path.relative(spDir, destPath).replace(/\\/g, '/');
                    const displayUri = panel.webview.asWebviewUri(vscode.Uri.file(destPath)).toString();
                    panel.webview.postMessage({
                        type: 'insertImageHtml',
                        markdownPath: relPath,
                        displayUri,
                        sidePanelFilePath, // FR: 宛先=sidepanel
                    });
                }
            },
            savePanelCollapsed: (collapsed: boolean) => {
                this.context.globalState.update(
                    `notesPanelCollapsed:${folderPath}`, collapsed
                );
            },
            saveMdOutlineOpen: (open: boolean) => {
                this.context.globalState.update(`notesMdOutlineOpen:${folderPath}`, open);
            },
            saveNoteSidePanelWidth: (width: number) => {
                fileManager.saveSidePanelWidth(width);
            },
            saveNoteSidePanelOutlineWidth: (width: number) => {
                fileManager.saveSidePanelOutlineWidth(width);
            },
            requestSetPageDir: async () => {
                if (!fileManager.getCurrentFilePath()) return;
                const currentDir = fileManager.getPagesDirPath();
                const outDir = path.dirname(fileManager.getCurrentFilePath()!);
                const relCurrent = path.relative(outDir, currentDir);
                const input = await vscode.window.showInputBox({
                    prompt: 'Enter page directory (relative to .out file or absolute)',
                    value: relCurrent || './pages',
                });
                if (input !== undefined) {
                    try {
                        const content = fs.readFileSync(fileManager.getCurrentFilePath()!, 'utf8');
                        const data = JSON.parse(content);
                        data.pageDir = input || undefined;
                        const jsonStr = JSON.stringify(data, null, 2);
                        fs.writeFileSync(fileManager.getCurrentFilePath()!, jsonStr, 'utf8');
                        panel.webview.postMessage({
                            type: 'pageDirChanged',
                            pageDir: input,
                        });
                    } catch {
                        vscode.window.showErrorMessage('Failed to update page directory setting');
                    }
                }
            },
            saveOutlinerImage: (nodeId: string, dataUrl: string, fileName: string) => {
                const pagesDir = fileManager.getPagesDirPath();
                const imagesDir = fileManager.getOutlinerImageDirPath();
                if (!fs.existsSync(imagesDir)) fs.mkdirSync(imagesDir, { recursive: true });
                const parsed = parseDataUrl(dataUrl);
                if (!parsed) return;
                let imgFileName = fileName;
                if (!imgFileName) {
                    imgFileName = `image_${Date.now()}.${parsed.ext}`;
                }
                const destPath = path.join(imagesDir, imgFileName);
                fs.writeFileSync(destPath, parsed.buffer);
                const outFilePath = fileManager.getCurrentFilePath();
                const outDir = outFilePath ? path.dirname(outFilePath) : fileManager.getMainFolderPath();
                const relativePath = path.relative(outDir, destPath).replace(/\\/g, '/');
                const displayUri = panel.webview.asWebviewUri(vscode.Uri.file(destPath)).toString();
                sender.postMessage({
                    type: 'outlinerImageSaved',
                    nodeId: nodeId,
                    imagePath: relativePath,
                    displayUri: displayUri
                });
            },
            importMdFilesDialog: async (targetNodeId: string | null, senderRef: NotesSender) => {
                const options: vscode.OpenDialogOptions = {
                    canSelectMany: true,
                    canSelectFiles: true,
                    canSelectFolders: false,
                    filters: { 'Markdown': ['md'] },
                    title: 'Import .md files'
                };
                const fileUris = await vscode.window.showOpenDialog(options);
                if (!fileUris || fileUris.length === 0) return;

                const filePaths = fileUris.map(u => u.fsPath).sort();
                const pagesDir = fileManager.getPagesDirPath();
                const imageDir = fileManager.getOutlinerImageDirPath();
                // spec 20261119-1746 D3（A8）: md の画像・📎・subpage を運ぶ（containment = その md のフォルダ）。📎 は files/
                const mdHtml: HtmlAssetOutcome[] = [];
                const results = importMdFiles(filePaths, pagesDir, imageDir, {
                    fileDir: fileManager.getOutlinerFileDirPath(),
                    htmlResults: mdHtml,
                });
                notifyHtmlAssetResults(mdHtml);

                senderRef.postMessage({
                    type: 'importMdFilesResult',
                    results,
                    targetNodeId,
                    position: 'after'
                });
            },
            importFilesDialog: async (targetNodeId: string | null, senderRef: NotesSender) => {
                const options: vscode.OpenDialogOptions = {
                    canSelectMany: true,
                    canSelectFiles: true,
                    canSelectFolders: false,
                    title: 'Import files'
                };
                const fileUris = await vscode.window.showOpenDialog(options);
                if (!fileUris || fileUris.length === 0) return;

                const filePaths = fileUris.map(u => u.fsPath).sort();
                // Notes mode: fileDir = 共有 files/ (flat-layout)
                const currentOutFilePath = fileManager.getCurrentFilePath();
                if (!currentOutFilePath) return;
                const fileDir = fileManager.getOutlinerFileDirPath();
                const outDir = path.dirname(currentOutFilePath);
                // spec 20261119-1746 A6: HTML は参照先ごと（HTML → files/、画像 → outliner の images/）。
                // 運べなかった分は 1 回知らせ、webview には絶対パス入りの html を送らない
                const results = importFiles(filePaths, fileDir, outDir, { imageDir: fileManager.getOutlinerImageDirPath() });
                notifyHtmlAssetResults(results.map((r) => (r.html ? { name: r.title, result: r.html } : null)));

                senderRef.postMessage({
                    type: 'importFilesResult',
                    results: results.map((r) => ({ title: r.title, filePath: r.filePath })),
                    targetNodeId,
                    position: 'after'
                });
            },
            // FR-OIF-01/02: Import folder（階層 entries を 1 message で返す。dialog/modal/通知は
            // runFolderImportWithDialog が持つ — standalone .out 側と同一実装を共有）
            importFolderDialog: async (targetNodeId: string | null, senderRef: NotesSender) => {
                const currentOutFilePath = fileManager.getCurrentFilePath();
                if (!currentOutFilePath) return;
                const outcome = await runFolderImportWithDialog({
                    pageDir: fileManager.getPagesDirPath(),
                    imageDir: fileManager.getOutlinerImageDirPath(),
                    fileDir: fileManager.getOutlinerFileDirPath(),
                    outDir: path.dirname(currentOutFilePath),
                });
                if (outcome.status !== 'imported') return;

                senderRef.postMessage({
                    type: 'importFolderResult',
                    targetNodeId,
                    entries: outcome.entries,
                    skipped: outcome.skipped
                });
            },
            // imageDrop: 画像の付き方（spec 20261207-0013 — ノードの上 = そのノードの images / 上下 = 📎 の兄弟。drop-import の DropImageMode）
            dropFilesImport: async (items: DropImportItem[], targetNodeId: string | null, position: string, senderRef: NotesSender, imageDrop?: unknown) => {
                if (!fileManager.getCurrentFilePath()) return;
                await makeNotesDropHandler(senderRef, processDropFilesImport)(items, targetNodeId, position, imageDrop);
            },
            dropVscodeUrisImport: async (uris: string[], targetNodeId: string | null, position: string, senderRef: NotesSender, imageDrop?: unknown) => {
                // v12 拡張: VSCode Explorer D&D (Notes mode)
                const currentOutFilePath = fileManager.getCurrentFilePath();
                if (!currentOutFilePath) return;
                // 2026-09-05 FR-DFI-01: Explorer からの**フォルダ** drop は Import folder 経路（closure 抑止・件数ゲート）へ。
                // ファイルは従来どおり。混在は両方（フォルダ = drop 位置に dir node 木 / ファイル = 同位置に flat）。
                const { dirs, others } = partitionDroppedUris(uris);
                if (others.length > 0) {
                    await makeNotesDropHandler(senderRef, processDropVscodeUrisImport)(others, targetNodeId, position, imageDrop);
                }
                if (dirs.length > 0) {
                    await importDroppedFoldersIntoOut({
                        pageDir: fileManager.getPagesDirPath(),
                        imageDir: fileManager.getOutlinerImageDirPath(),
                        fileDir: fileManager.getOutlinerFileDirPath(),
                        outDir: path.dirname(currentOutFilePath),
                    }, dirs, senderRef, targetNodeId, position);
                }
            },
            // 2026-09-05 FR-DFI-01: Finder からのフォルダ drop（webview が中身を読んで送る）→ tmp に実体化 → Import folder 経路
            dropFolderEntriesImport: async (payload: DroppedFolderPayload, targetNodeId: string | null, position: string, senderRef: NotesSender) => {
                const currentOutFilePath = fileManager.getCurrentFilePath();
                if (!currentOutFilePath) return;
                const mat = materializeDroppedFolder(payload);
                if (!mat) return;
                try {
                    await importDroppedFoldersIntoOut({
                        pageDir: fileManager.getPagesDirPath(),
                        imageDir: fileManager.getOutlinerImageDirPath(),
                        fileDir: fileManager.getOutlinerFileDirPath(),
                        outDir: path.dirname(currentOutFilePath),
                    }, [mat.root], senderRef, targetNodeId, position);
                } finally {
                    try { fs.rmSync(mat.tmpBase, { recursive: true, force: true }); } catch { /* best effort */ }
                }
            },
            notifyDropFolderRejected: () => {
                vscode.window.showWarningMessage(t('dropFolderRejected'));
            },
            notifyDropFileTooLarge: (fileName: string) => {
                vscode.window.showWarningMessage(`${t('dropFileTooLarge')}: ${fileName}`);
            },
            dropStreamMessage: (message) => dropStreamHost.handle(message),
            showInformationMessage: (text: string) => {
                vscode.window.showInformationMessage(text);
            },
            showErrorMessage: (text: string) => {
                vscode.window.showErrorMessage(text);
            },
            openAttachedFile: async (nodeId: string, outFilePath: string, senderRef: NotesSender) => {
                const content = fs.readFileSync(outFilePath, 'utf8');
                const data = JSON.parse(content);
                const node = data.nodes?.[nodeId];
                if (!node?.filePath) return;

                const outDir = path.dirname(outFilePath);
                const safeFilePath = safeResolveUnderDir(outDir, node.filePath);
                if (!safeFilePath) {
                    vscode.window.showErrorMessage(t('fileNotFoundOrUnsafe'));
                    return;
                }

                if (!fs.existsSync(safeFilePath)) {
                    vscode.window.showErrorMessage(t('fileNotFound'));
                    return;
                }

                // FR-FV-01 マトリクス行3: Notes 内 outliner の 📎 → viewer 対象は sidepanel 面
                // （md subpage の Side Panel と同格の UX — design §2）。例外は openExternal 縮退
                try {
                    if (await sidePanel.tryOpenViewerPanel(safeFilePath)) { return; }
                } catch { /* 縮退 — ARCH-5 */ }

                // Use openExternal to open with OS default app
                await vscode.env.openExternal(vscode.Uri.file(safeFilePath));
            },
            // FR-NT-03: note タイトル変更後に Notes Folder ツリーを更新
            refreshNotesFolderTree: () => {
                this.folderProvider?.refresh();
            },
            // FR-FR-01: file 添付ノードを OS ファイラ (Finder) で選択状態表示
            revealAttachedFileInOS: async (nodeId: string, outFilePath: string, _senderRef: NotesSender) => {
                const content = fs.readFileSync(outFilePath, 'utf8');
                const data = JSON.parse(content);
                const node = data.nodes?.[nodeId];
                if (!node?.filePath) return;
                const outDir = path.dirname(outFilePath);
                const safeFilePath = safeResolveUnderDir(outDir, node.filePath);
                if (!safeFilePath || !fs.existsSync(safeFilePath)) {
                    vscode.window.showErrorMessage(t('fileNotFound'));
                    return;
                }
                await vscode.commands.executeCommand('revealFileInOS', vscode.Uri.file(safeFilePath));
            },
            // FR-FR-02: md ページ実体を OS ファイラ (Finder) で選択状態表示
            revealPageInOS: async (nodeId: string, fm: NotesFileManager, _senderRef: NotesSender) => {
                const outFilePath = fm.getCurrentFilePath();
                if (!outFilePath) return;
                const content = fs.readFileSync(outFilePath, 'utf8');
                const data = JSON.parse(content);
                const node = data.nodes?.[nodeId];
                // spec 20261208-1235-canvas-as-attachment（レビュー F7）: キャンバスのノード = その .out の note の直下の <canvasId>.canvas
                const revealCanvasId = !(node?.isPage && node.pageId) ? nodeCanvasIdOf(node) : null;
                if (revealCanvasId) {
                    const cAbs = safeResolveUnderDir(path.dirname(outFilePath), `${revealCanvasId}.canvas`);
                    if (!cAbs || !fs.existsSync(cAbs)) { vscode.window.showErrorMessage(t('fileNotFound')); return; }
                    await vscode.commands.executeCommand('revealFileInOS', vscode.Uri.file(cAbs));
                    return;
                }
                if (!node?.isPage || !node.pageId) return;
                const pagesDir = fm.getPagesDirPath(data);
                const pagePath = path.join(pagesDir, `${node.pageId}.md`);
                if (!fs.existsSync(pagePath)) {
                    vscode.window.showErrorMessage(t('fileNotFound'));
                    return;
                }
                await vscode.commands.executeCommand('revealFileInOS', vscode.Uri.file(pagePath));
            },
            // FR-MV-01: Notes タブの項目を別 Note へ移動 (QuickPick で移動先選択)
            moveItemToOtherNote: async (itemId: string, fm: NotesFileManager, senderRef: NotesSender) => {
                await this.handleMoveItemToOtherNote(itemId, fm, senderRef);
            },
            copyImageToClipboard: async (absPath: string) => {
                await copyImageToClipboard(absPath);
            },
            openImageInNewTab: async (absPath: string) => {
                await openImageInNewTab(absPath);
            },
            openDrawioExternal: async (absPath: string) => {
                const { openDrawioExternal } = await import('./shared/drawio-external');
                await openDrawioExternal(absPath);
            },
            // FR-OL-COPYPATH-1: file 添付ノードの絶対 path を OS clipboard へコピー
            copyAttachedFilePath: async (nodeId: string, outFilePath: string, _senderRef: NotesSender) => {
                const content = fs.readFileSync(outFilePath, 'utf8');
                const data = JSON.parse(content);
                const node = data.nodes?.[nodeId];
                if (!node?.filePath) return;

                const outDir = path.dirname(outFilePath);
                const safeFilePath = safeResolveUnderDir(outDir, node.filePath);
                if (!safeFilePath) {
                    vscode.window.showWarningMessage(t('fileNotFoundOrUnsafe'));
                    return;
                }
                await vscode.env.clipboard.writeText(safeFilePath);
            },
            // v0.207.48: 複数ノードの添付 file path を改行区切りで OS clipboard へコピー
            copyAttachedFilePaths: async (nodeIds: string[], outFilePath: string, _senderRef: NotesSender) => {
                const content = fs.readFileSync(outFilePath, 'utf8');
                const data = JSON.parse(content);
                const outDir = path.dirname(outFilePath);
                const paths: string[] = [];
                for (const nid of nodeIds) {
                    const n = data.nodes?.[nid];
                    if (!n?.filePath) continue;
                    const safe = safeResolveUnderDir(outDir, n.filePath);
                    if (safe) paths.push(safe);
                }
                if (paths.length > 0) {
                    await vscode.env.clipboard.writeText(paths.join('\n'));
                }
            },
            // FR-MDM-01 (sprint 20260818-183407): md リンクの Copy Path。
            // normal = URL そのまま / md = mainFolder 配下 clamp / file = files dir 配下 clamp
            // （containment base は precedent と 1:1 — file リンクの base 拡大禁止 = generator_failures 2026-08-17）。
            copyLinkPath: async (href: string, kind: string, mdFilePath: string, _senderRef: NotesSender) => {
                if (kind === 'normal') {
                    await vscode.env.clipboard.writeText(href);
                    return;
                }
                // spec 20261208-1235-canvas-as-attachment（レビュー F7）: md の中のキャンバスは md の note の直下の絶対パス（相対の href を写さない）
                if (kind === 'canvas') {
                    const cAbs = canvasLinkTargetForMenu(mdFilePath, href, fileManager.getMainFolderPath());
                    if (!cAbs) { vscode.window.showWarningMessage(t('fileNotFoundOrUnsafe')); return; }
                    await vscode.env.clipboard.writeText(cAbs);
                    return;
                }
                // eslint-disable-next-line @typescript-eslint/no-var-requires
                const { resolveLinkTargetUnder } = require('./shared/path-safety');
                const clampRoot = kind === 'file'
                    ? resolveFilesDirForMd(mdFilePath)
                    : fileManager.getMainFolderPath();
                const abs = resolveLinkTargetUnder(clampRoot, mdFilePath, href);
                if (!abs) {
                    vscode.window.showWarningMessage(t('fileNotFoundOrUnsafe'));
                    return;
                }
                await vscode.env.clipboard.writeText(abs);
            },
            // FR-MDM-02 (sprint 20260818-183407): subpage/file リンクの Duplicate。
            // 実体複製は DuplicationCore（duplicateMdEntity / duplicateFileEntity — ADRL-0078・uniquify 正典）。
            // clamp は copyLinkPath と同一 base。応答は destination echo back（FR-PDB と同じ規律）。
            duplicateLinkEntity: async (href: string, kind: string, mdFilePath: string, destination: string | undefined, _senderRef: NotesSender) => {
                // spec 20261119-1746 N24: 複製した HTML（📎 の HTML・subpage の 📎 の HTML）の参照先の結果を 1 回知らせる
                const dupHtml: HtmlAssetOutcome[] = [];
                try {
                    // 実体の複製は正典 md-link-ops.duplicateMdLinkEntity（MCP の fractal_attach duplicate-link と同じ関数 — spec 20261216-0102-mcp-remaining-parity）。
                    // キャンバスは新しい id で写す（spec 20261208-1235 レビュー F7）。webview が元のリンクの直下に入れる
                    const r = duplicateMdLinkEntity(fileManager.getMainFolderPath(), mdFilePath, href, kind, { htmlResults: dupHtml });
                    if (!r) { vscode.window.showWarningMessage(t('fileNotFoundOrUnsafe')); return; }
                    if (kind === 'canvas') {
                        panel.webview.postMessage({ type: 'duplicateLinkEntityResult', newHref: r.newHref, kind, destination });
                        return;
                    }
                    if (kind === 'file') {
                        panel.webview.postMessage({
                            type: 'duplicateLinkEntityResult', newHref: r.newHref, newFileName: r.newFileName, kind, destination
                        });
                    } else {
                        panel.webview.postMessage({
                            type: 'duplicateLinkEntityResult', newHref: r.newHref, newStem: r.newStem, kind, destination
                        });
                    }
                    notifyHtmlAssetResults(dupHtml);
                } catch (err) {
                    console.error('[notes duplicateLinkEntity] failed:', err);
                    vscode.window.showWarningMessage(t('fileNotFoundOrUnsafe'));
                }
            },
            // md リンクの Reveal in Finder / 選択範囲の Export bundle・Export folder。clamp は copyLinkPath と同じ
            // （md = mainFolder / file = files dir）
            revealLinkTarget: (href: string, kind: string, mdFilePath: string) => {
                void revealMdLinkTarget(href, kind, notesMdLinkResolvers(mdFilePath));
            },
            exportMdSelectionBundle: (markdown: string, mdFilePath: string, options) => {
                void runExportMdSelectionBundle(mdFilePath, markdown, options);
            },
            exportMdSelectionFolder: (markdown: string, mdFilePath: string) => {
                void runExportMdSelectionFolder(markdown, notesMdLinkResolvers(mdFilePath),
                    (destPath: string) => fileManager.guardFolderSelection(destPath));
            },
            // FR-MDM-03 (sprint 20260818-183407): md/subpage/file リンクだけフルパス化して clipboard へ。
            // 変換 core = convertMdLinksToFullPaths（正典パーサ + whole-link-target 置換）。
            // clamp root は copyLinkPath と同一（md = mainFolder / file = files dir）。棄却リンクは不変。
            copyMdWithFullPaths: async (markdown: string, mdFilePath: string, _senderRef: NotesSender) => {
                // eslint-disable-next-line @typescript-eslint/no-var-requires
                const { convertMdLinksToFullPaths } = require('./shared/paste-asset-handler');
                // eslint-disable-next-line @typescript-eslint/no-var-requires
                const { resolveLinkTargetUnder } = require('./shared/path-safety');
                const mainFolder = fileManager.getMainFolderPath();
                const filesDir = resolveFilesDirForMd(mdFilePath);
                const converted = convertMdLinksToFullPaths(markdown, {
                    resolveMd: (url: string) => resolveLinkTargetUnder(mainFolder, mdFilePath, url),
                    resolveFile: (url: string) => resolveLinkTargetUnder(filesDir, mdFilePath, url),
                });
                await vscode.env.clipboard.writeText(converted);
            },
            // FR-OCM-01 (sprint 20260818-183407): page/file 混在の統合パスコピー。
            // page = page md 絶対パス（flat-layout 正典）/ file = node.filePath の clamp 済み絶対パス。
            // document order（webview が entries を整列済み）で改行結合（1 item = 1 行 — NFR-BAT-07）。
            copyNodePaths: async (entries: Array<{ kind: string; pageId?: string; nodeId?: string }>, outFilePath: string, _senderRef: NotesSender) => {
                // eslint-disable-next-line @typescript-eslint/no-var-requires
                const flatLayout = require('./shared/flat-layout');
                const content = fs.readFileSync(outFilePath, 'utf8');
                const data = JSON.parse(content);
                const outDir = path.dirname(outFilePath);
                const paths: string[] = [];
                for (const e of entries) {
                    if (e.kind === 'page' && e.pageId) {
                        const p = flatLayout.resolvePageFilePath(outFilePath, e.pageId, fileManager.getMainFolderPath(), data);
                        if (p && fs.existsSync(p)) paths.push(p);
                    } else if (e.kind === 'file' && e.nodeId) {
                        const n = data.nodes?.[e.nodeId];
                        if (!n?.filePath) continue;
                        const safe = safeResolveUnderDir(outDir, n.filePath);
                        if (safe) paths.push(safe);
                    } else if (e.kind === 'canvas' && e.nodeId) {
                        // spec 20261208-1235-canvas-as-attachment（レビュー F7）: ノードのキャンバス（.out の note の直下）
                        const cid = nodeCanvasIdOf(data.nodes?.[e.nodeId]);
                        const cAbs = cid ? safeResolveUnderDir(outDir, `${cid}.canvas`) : null;
                        if (cAbs && fs.existsSync(cAbs)) { paths.push(cAbs); }
                    }
                }
                if (paths.length > 0) {
                    await vscode.env.clipboard.writeText(paths.join('\n'));
                }
            },
            // llms.txt 風 subtree コピー (MD pages)
            copyLlmsTxtMdTree: async (tree: unknown, _outFilePath: string, _senderRef: NotesSender) => {
                if (!tree) return;
                const pagesDir = fileManager.getPagesDirPath();
                const md = buildLlmsTxt(tree as LlmsTxtTreeNode | LlmsTxtTreeNode[], 'md', {
                    resolveMdPath: (pageId: string) => {
                        const p = path.join(pagesDir, `${pageId}.md`);
                        return fs.existsSync(p) ? p : null;
                    },
                    resolveFilePath: () => null,
                });
                if (md.trim()) {
                    await vscode.env.clipboard.writeText(md);
                }
            },
            // llms.txt 風 subtree コピー (file attachments)
            copyLlmsTxtFileTree: async (tree: unknown, outFilePath: string, _senderRef: NotesSender) => {
                if (!tree) return;
                const outDir = path.dirname(outFilePath);
                const md = buildLlmsTxt(tree as LlmsTxtTreeNode | LlmsTxtTreeNode[], 'file', {
                    resolveMdPath: () => null,
                    resolveFilePath: (rel: string) => {
                        const safe = safeResolveUnderDir(outDir, rel);
                        if (!safe) return null;
                        return fs.existsSync(safe) ? safe : null;
                    },
                });
                if (md.trim()) {
                    await vscode.env.clipboard.writeText(md);
                }
            },
            // llms.txt 風 subtree コピー (MD pages + file attachments)
            copyLlmsTxtBothTree: async (tree: unknown, outFilePath: string, _senderRef: NotesSender) => {
                if (!tree) return;
                const pagesDir = fileManager.getPagesDirPath();
                const outDir = path.dirname(outFilePath);
                const md = buildLlmsTxt(tree as LlmsTxtTreeNode | LlmsTxtTreeNode[], 'both', {
                    resolveMdPath: (pageId: string) => {
                        const p = path.join(pagesDir, `${pageId}.md`);
                        return fs.existsSync(p) ? p : null;
                    },
                    resolveFilePath: (rel: string) => {
                        const safe = safeResolveUnderDir(outDir, rel);
                        if (!safe) return null;
                        return fs.existsSync(safe) ? safe : null;
                    },
                });
                if (md.trim()) {
                    await vscode.env.clipboard.writeText(md);
                }
            },
            saveImageToDir: (dataUrl: string, fileName: string, sidePanelFilePath: string) => {
                const imagesDir = resolveImagesDirForMd(sidePanelFilePath);
                if (!fs.existsSync(imagesDir)) fs.mkdirSync(imagesDir, { recursive: true });
                const parsed = parseDataUrl(dataUrl);
                if (!parsed) return;
                let imgFileName = fileName;
                if (!imgFileName) {
                    imgFileName = `image_${Date.now()}.${parsed.ext}`;
                }
                const destPath = path.join(imagesDir, imgFileName);
                fs.writeFileSync(destPath, parsed.buffer);
                const spDir = path.dirname(sidePanelFilePath);
                const relPath = path.relative(spDir, destPath).replace(/\\/g, '/');
                const displayUri = panel.webview.asWebviewUri(vscode.Uri.file(destPath)).toString();
                panel.webview.postMessage({
                    type: 'insertImageHtml',
                    markdownPath: relPath,
                    displayUri,
                    dataUri: dataUrl,
                    sidePanelFilePath, // FR: 宛先=sidepanel（受信側が自分宛か判定）
                });
            },
            readAndInsertImage: (filePath: string, sidePanelFilePath: string) => {
                const imagesDir = resolveImagesDirForMd(sidePanelFilePath);
                if (!fs.existsSync(imagesDir)) fs.mkdirSync(imagesDir, { recursive: true });
                const imgFileName = path.basename(filePath);
                const destPath = path.join(imagesDir, imgFileName);
                try {
                    fs.copyFileSync(filePath, destPath);
                    const spDir = path.dirname(sidePanelFilePath);
                    const relPath = path.relative(spDir, destPath).replace(/\\/g, '/');
                    const displayUri = panel.webview.asWebviewUri(vscode.Uri.file(destPath)).toString();
                    panel.webview.postMessage({
                        type: 'insertImageHtml',
                        markdownPath: relPath,
                        displayUri,
                        sidePanelFilePath, // FR: 宛先=sidepanel
                    });
                } catch (e) {
                    console.error('[Notes] readAndInsertImage error:', e);
                }
            },
            saveFileToDir: (dataUrl: string, fileName: string, sidePanelFilePath: string) => {
                // FR: sidepanel で開いている md の場所を基準に保存（別 note / 非 note 対応）
                const filesDir = resolveFilesDirForMd(sidePanelFilePath);
                if (!fs.existsSync(filesDir)) fs.mkdirSync(filesDir, { recursive: true });

                // Generate unique filename preserving original
                let destFileName = fileName;
                let destPath = path.join(filesDir, destFileName);
                let counter = 1;
                while (fs.existsSync(destPath)) {
                    const ext = path.extname(fileName);
                    const base = path.basename(fileName, ext);
                    destFileName = `${base}-${counter}${ext}`;
                    destPath = path.join(filesDir, destFileName);
                    counter++;
                }

                try {
                    const base64 = dataUrl.replace(/^data:[^;]+;base64,/, '');
                    const fileBytes = Buffer.from(base64, 'base64');
                    fs.writeFileSync(destPath, fileBytes);
                    const spDir = path.dirname(sidePanelFilePath);
                    const relPath = path.relative(spDir, destPath).replace(/\\/g, '/');
                    panel.webview.postMessage({
                        type: 'insertFileLink',
                        markdownPath: relPath,
                        fileName: destFileName,
                        sidePanelFilePath, // FR: 宛先=sidepanel
                    });
                    // spec 20261119-1746 D4（M1）: 中身だけ届いた HTML は本体だけ。ローカル参照があれば drop ぶんまとめて 1 回知らせる
                    if (isHtmlFileName(fileName)) { queueDropWithoutPath(fileName, fileBytes); }
                } catch (e) {
                    console.error('[Notes] saveFileToDir error:', e);
                }
            },
            readAndInsertFile: (filePath: string, sidePanelFilePath: string) => {
                const filesDir = resolveFilesDirForMd(sidePanelFilePath);
                if (!fs.existsSync(filesDir)) fs.mkdirSync(filesDir, { recursive: true });

                const originalName = path.basename(filePath);
                if (isHtmlFileName(originalName)) {
                    // spec 20261119-1746 M2: HTML は参照先ごと（HTML → files/、画像 → images/。containment = HTML のフォルダ）
                    const h = copyFileEntity(filePath, htmlDestForNote(resolveImagesDirForMd(sidePanelFilePath), filesDir), originalName);
                    if (!h) {
                        console.error('[Notes] readAndInsertFile error: HTML not copied:', filePath);
                        return;
                    }
                    panel.webview.postMessage({
                        type: 'insertFileLink',
                        markdownPath: path.relative(path.dirname(sidePanelFilePath), h.destAbs).replace(/\\/g, '/'),
                        fileName: h.newName,
                        sidePanelFilePath, // FR: 宛先=sidepanel
                    });
                    if (h.html) { queueHtmlAssetResults([{ name: originalName, result: h.html }]); }   // drop ぶんまとめて 1 回
                    return;
                }
                let destFileName = originalName;
                let destPath = path.join(filesDir, destFileName);
                let counter = 1;
                while (fs.existsSync(destPath)) {
                    const ext = path.extname(originalName);
                    const base = path.basename(originalName, ext);
                    destFileName = `${base}-${counter}${ext}`;
                    destPath = path.join(filesDir, destFileName);
                    counter++;
                }

                try {
                    fs.copyFileSync(filePath, destPath);
                    const spDir = path.dirname(sidePanelFilePath);
                    const relPath = path.relative(spDir, destPath).replace(/\\/g, '/');
                    panel.webview.postMessage({
                        type: 'insertFileLink',
                        markdownPath: relPath,
                        fileName: destFileName,
                        sidePanelFilePath, // FR: 宛先=sidepanel
                    });
                } catch (e) {
                    console.error('[Notes] readAndInsertFile error:', e);
                }
            },

            // ── ADR-008: Notes 内 .md メインペイン editor 用 ──
            // 保存先は常に <note>/images,files 固定・相対挿入（設定による上書きは廃止）。
            // md ファイルは <note>/<id>.md (フラット) にあり、getMdImagesDirPath() が
            // <note>/images/ を返すので images/<fileName> という相対 path を生成できる。
            saveMdImageToDir: (dataUrl: string, fileName: string) => {
                const cur = fileManager.getCurrentFilePath();
                if (!cur || !cur.endsWith('.md')) return;
                const parsed = parseDataUrl(dataUrl);
                if (!parsed) return;
                // Notes モードは常に <note>/images/ 固定・相対挿入。
                const imagesDir = fileManager.getMdImagesDirPath();
                ensureDirectoryExists(imagesDir);
                const useAbsolute = false;
                const forceRelative = false;
                const ext = parsed.ext || mimeToExt(parsed.ext) || 'png';
                const destFileName = fileName
                    ? generateUniqueFileNamePreserving(imagesDir, fileName)
                    : generateUniqueFileName(imagesDir, ext);
                const destPath = path.join(imagesDir, destFileName);
                try {
                    fs.writeFileSync(destPath, parsed.buffer);
                    const markdownPath = toMarkdownPath(destPath, cur, useAbsolute, forceRelative);
                    const displayUri = panel.webview.asWebviewUri(vscode.Uri.file(destPath)).toString();
                    panel.webview.postMessage({
                        type: 'insertImageHtml',
                        markdownPath,
                        displayUri,
                        dataUri: dataUrl,
                    });
                } catch (e) {
                    console.error('[Notes] saveMdImageToDir error:', e);
                }
            },
            readAndInsertMdImage: (filePath: string) => {
                const cur = fileManager.getCurrentFilePath();
                if (!cur || !cur.endsWith('.md')) return;
                // Notes モードは常に <note>/images/ 固定・相対挿入。
                const imagesDir = fileManager.getMdImagesDirPath();
                ensureDirectoryExists(imagesDir);
                const useAbsolute = false;
                const forceRelative = false;
                const destFileName = generateUniqueFileNamePreserving(imagesDir, path.basename(filePath));
                const destPath = path.join(imagesDir, destFileName);
                try {
                    fs.copyFileSync(filePath, destPath);
                    const markdownPath = toMarkdownPath(destPath, cur, useAbsolute, forceRelative);
                    const displayUri = panel.webview.asWebviewUri(vscode.Uri.file(destPath)).toString();
                    panel.webview.postMessage({
                        type: 'insertImageHtml',
                        markdownPath,
                        displayUri,
                    });
                } catch (e) {
                    console.error('[Notes] readAndInsertMdImage error:', e);
                }
            },
            saveMdFileToDir: (dataUrl: string, fileName: string) => {
                const cur = fileManager.getCurrentFilePath();
                if (!cur || !cur.endsWith('.md')) return;
                // Notes モードは常に <note>/files/ 固定・相対挿入。
                const filesDir = fileManager.getMdFilesDirPath();
                ensureDirectoryExists(filesDir);
                const useAbsolute = false;
                const forceRelative = false;
                const destFileName = generateUniqueFileNamePreserving(filesDir, fileName || `file_${Date.now()}`);
                const destPath = path.join(filesDir, destFileName);
                try {
                    const base64 = dataUrl.replace(/^data:[^;]+;base64,/, '');
                    const fileBytes = Buffer.from(base64, 'base64');
                    fs.writeFileSync(destPath, fileBytes);
                    const markdownPath = toMarkdownPath(destPath, cur, useAbsolute, forceRelative);
                    panel.webview.postMessage({
                        type: 'insertFileLink',
                        markdownPath,
                        fileName: destFileName,
                    });
                    // spec 20261119-1746 D4（M1）: 中身だけ届いた HTML は本体だけ。ローカル参照があれば drop ぶんまとめて 1 回知らせる
                    if (fileName && isHtmlFileName(fileName)) { queueDropWithoutPath(fileName, fileBytes); }
                } catch (e) {
                    console.error('[Notes] saveMdFileToDir error:', e);
                }
            },
            // FR-B07 (sprint 20260804-145603): Notes md メインペインへの .md D&D → subpage 登録。
            // 編集中 md と同階層（= note md ルート flat）に一意名コピー + insertSubpageLink 返信 +
            // ファイルツリーにも登録（ユーザー仕様「note フォルダに登録」）。
            saveMdAsSubpageForNotesMd: (dataUrl: string, fileName: string) => {
                const cur = fileManager.getCurrentFilePath();
                if (!cur || !cur.endsWith('.md')) return;
                try {
                    const mdName = fileName || 'untitled.md';
                    const mdBody = dataUrlToUtf8(dataUrl);
                    const r = saveDroppedMdAsSubpage(cur, mdBody, mdName);
                    panel.webview.postMessage({
                        type: 'insertSubpageLink',
                        markdownPath: r.relPath,
                        title: r.title,
                    });
                    // spec 20261119-1746 D4: 中身だけ届いた md の画像・📎・subpage は運べない（あれば 1 回知らせる）
                    queueDropWithoutPath(mdName, mdBody);
                } catch (e) {
                    console.error('[Notes] saveMdAsSubpageForNotesMd error:', e);
                }
            },
            readMdAsSubpageForNotesMd: (filePath: string) => {
                const cur = fileManager.getCurrentFilePath();
                if (!cur || !cur.endsWith('.md')) return;
                try {
                    // spec 20261119-1746 D3（M2）: 場所の分かる md は画像・📎・subpage も運ぶ（containment = その md のフォルダ）。
                    // 置き場は main md の添付と同じ <note>/images・files
                    const mdHtml: HtmlAssetOutcome[] = [];
                    const r = saveDroppedMdAsSubpageFromPath(cur, filePath, {
                        imageDir: fileManager.getMdImagesDirPath(),
                        fileDir: fileManager.getMdFilesDirPath(),
                        htmlResults: mdHtml,
                    });
                    panel.webview.postMessage({
                        type: 'insertSubpageLink',
                        markdownPath: r.relPath,
                        title: r.title,
                    });
                    queueHtmlAssetResults(mdHtml);   // md エディタは 1 ファイル 1 message — drop ぶんまとめて 1 回
                } catch (e) {
                    console.error('[Notes] readMdAsSubpageForNotesMd error:', e);
                }
            },
            // FR-B09 (TASK-08): ファイルツリー md → md editor D&D。ファイルは note 内に既存
            //（1:1 所有はツリー item が保持）なのでコピーせず、既存 md への subpage リンクのみ挿入
            linkMdAsSubpageForNotesMd: (filePath: string, mdFileId?: string | null) => {
                linkMdAsSubpageForNotesMdCore(
                    fileManager,
                    { postMessage: (m: unknown) => panel.webview.postMessage(m) } as NotesSender,
                    filePath, mdFileId ?? null
                );
            },
            // TASK-17 (US-09 sidepanel): ツリー md → sidepanel md への D&D。
            // sidepanel は別 note の md を開きうる（page link 遷移・Recent）ので同一 note 判定が必須:
            //   同一 note → コピーせずリンク + ツリー除去 / 別 note → sidepanel md の隣へ複製 +
            //   ツリー除去（FR-TF-18 = cmd+x source orphan 契約への統一。元 md 実体は温存 = orphan 化し
            //   元 note の Clean Notes が回収。旧挙動「元 tree item 温存」は 2026-08-10 再オープン⑤で変更）
            // FR-MSEL-04 / NFR-MSEL-02 (TASK-35): md 本文への複数 subpage リンク挿入。
            // sidePanelFilePath が null なら main md（host が currentFile 宛てに解決する既存経路へ委譲）。
            // 🔴 TASK-38: 委譲先の返り値を `return` する（捨てると集計通知が発火しない）。
            linkMdAsSubpageBatch: async (items: { filePath: string; id?: string | null }[], sidePanelFilePath: string | null, _senderRef: NotesSender) => {
                await runPlatformBatch(items, (item) =>
                    linkMdAsSubpageForSidePanelCore(
                        fileManager,
                        { postMessage: (m: unknown) => panel.webview.postMessage(m) },
                        item.filePath, item.id ?? null, sidePanelFilePath ?? fileManager.getCurrentFilePath() ?? ''
                    ),
                platformBatchDeps);
            },
            linkMdAsSubpageForSidePanel: (filePath: string, mdFileId: string | null, sidePanelFilePath: string) => {
                linkMdAsSubpageForSidePanelCore(
                    fileManager,
                    { postMessage: (m: unknown) => panel.webview.postMessage(m) },
                    filePath, mdFileId, sidePanelFilePath
                );
            },
            // FR-B07: Notes sidepanel md への .md D&D → subpage 登録（sidepanel md と同階層）
            saveMdAsSubpageForSidePanel: (dataUrl: string, fileName: string, sidePanelFilePath: string) => {
                try {
                    const mdName = fileName || 'untitled.md';
                    const mdBody = dataUrlToUtf8(dataUrl);
                    const r = saveDroppedMdAsSubpage(sidePanelFilePath, mdBody, mdName);
                    panel.webview.postMessage({
                        type: 'insertSubpageLink',
                        markdownPath: r.relPath,
                        title: r.title,
                        sidePanelFilePath,
                    });
                    // spec 20261119-1746 D4: 中身だけ届いた md の画像・📎・subpage は運べない（あれば 1 回知らせる）
                    queueDropWithoutPath(mdName, mdBody);
                } catch (e) {
                    console.error('[Notes] saveMdAsSubpageForSidePanel error:', e);
                }
            },
            readMdAsSubpageForSidePanel: (filePath: string, sidePanelFilePath: string) => {
                try {
                    // spec 20261119-1746 D3（M2）: 場所の分かる md は画像・📎・subpage も運ぶ（containment = その md のフォルダ）
                    const mdHtml: HtmlAssetOutcome[] = [];
                    const r = saveDroppedMdAsSubpageFromPath(sidePanelFilePath, filePath, {
                        imageDir: resolveImagesDirForMd(sidePanelFilePath),
                        fileDir: resolveFilesDirForMd(sidePanelFilePath),
                        htmlResults: mdHtml,
                    });
                    panel.webview.postMessage({
                        type: 'insertSubpageLink',
                        markdownPath: r.relPath,
                        title: r.title,
                        sidePanelFilePath,
                    });
                    queueHtmlAssetResults(mdHtml);   // md エディタは 1 ファイル 1 message — drop ぶんまとめて 1 回
                } catch (e) {
                    console.error('[Notes] readMdAsSubpageForSidePanel error:', e);
                }
            },
            readAndInsertMdFile: (filePath: string) => {
                const cur = fileManager.getCurrentFilePath();
                if (!cur || !cur.endsWith('.md')) return;
                // Notes モードは常に <note>/files/ 固定・相対挿入。
                const filesDir = fileManager.getMdFilesDirPath();
                ensureDirectoryExists(filesDir);
                const useAbsolute = false;
                const forceRelative = false;
                if (isHtmlFileName(filePath)) {
                    // spec 20261119-1746 M2: HTML は参照先ごと（HTML → files/、画像 → <note>/images。containment = HTML のフォルダ）
                    const h = copyFileEntity(filePath, htmlDestForNote(fileManager.getMdImagesDirPath(), filesDir), path.basename(filePath));
                    if (!h) {
                        console.error('[Notes] readAndInsertMdFile error: HTML not copied:', filePath);
                        return;
                    }
                    panel.webview.postMessage({
                        type: 'insertFileLink',
                        markdownPath: toMarkdownPath(h.destAbs, cur, useAbsolute, forceRelative),
                        fileName: h.newName,
                    });
                    if (h.html) { queueHtmlAssetResults([{ name: path.basename(filePath), result: h.html }]); }   // drop ぶんまとめて 1 回
                    return;
                }
                const destFileName = generateUniqueFileNamePreserving(filesDir, path.basename(filePath));
                const destPath = path.join(filesDir, destFileName);
                try {
                    fs.copyFileSync(filePath, destPath);
                    const markdownPath = toMarkdownPath(destPath, cur, useAbsolute, forceRelative);
                    panel.webview.postMessage({
                        type: 'insertFileLink',
                        markdownPath,
                        fileName: destFileName,
                    });
                } catch (e) {
                    console.error('[Notes] readAndInsertMdFile error:', e);
                }
            },
            // v0.207.82: Notes 内 .md メインペイン用 — 相対画像/ファイル URL の解決基準
            getMdDocumentBaseUri: (filePath: string): string => {
                if (!filePath) return '';
                const docDir = vscode.Uri.file(path.dirname(filePath));
                return panel.webview.asWebviewUri(docDir).toString();
            },
            // FR-RR-04: Notes 本体 md open 時、その md の画像に許可範囲外があればフッター案内を送る
            sendResourceAccessStatus: (filePath: string, mdBody: string): void => {
                try {
                    if (!filePath) return;
                    const config = vscode.workspace.getConfiguration('fractal');
                    const roots = resolveResourceRoots(config.get<string[]>('resourceRoots', []));
                    const outOfRange = findOutOfRangeImages(mdBody, path.dirname(filePath), roots);
                    panel.webview.postMessage({
                        type: 'resourceAccessStatus',
                        outOfRange: outOfRange.length > 0,
                        count: outOfRange.length,
                        samplePath: outOfRange[0],
                    });
                } catch { /* best-effort */ }
            },
            // v0.207.82: Notes 内 .md メインペイン用 — 画像/ファイル保存先をステータスバーに送出。
            // editorProvider の sendImageDirStatus / sendFileDirStatus と同じ shape で post。
            sendMdDirStatus: () => {
                const cur = fileManager.getCurrentFilePath();
                if (!cur || !cur.endsWith('.md')) return;
                const docDir = path.dirname(cur);

                // Notes モードは常に <note>/images,files 固定・相対表示。editable=false（保存先変更 UI は standalone md 限定）。
                const imgDisplay = path.relative(docDir, fileManager.getMdImagesDirPath()).replace(/\\/g, '/') || '.';
                panel.webview.postMessage({
                    type: 'imageDirStatus',
                    displayPath: imgDisplay,
                    source: 'default',
                    locked: false,
                    editable: false,
                });

                const fileDisplay = path.relative(docDir, fileManager.getMdFilesDirPath()).replace(/\\/g, '/') || '.';
                panel.webview.postMessage({
                    type: 'fileDirStatus',
                    displayPath: fileDisplay,
                    source: 'default',
                    locked: false,
                    editable: false,
                });
            },
            // v0.207.82: Notes 内 .md メインペインが開いた時 — TextDocument open +
            // FileSystemWatcher 起動（sidepanel と同じ pattern）。外部編集を検知して
            // webview に updateData kind:'md' を relay する。
            mdMainOpened: (filePath: string) => {
                mdMain.setupFileWatcher(filePath).catch(e => {
                    console.error('[Notes] mdMain.setupFileWatcher error:', e);
                });
                // FR-XP-01 (sprint 20260808-000219): main md の assetContext 配線。
                // md メインペイン open の単一 choke point。dir 解決は sidepanel 送信
                // (sendSidePanelImageDir :1698-1704) と同じ flat-layout ヘルパ（新規解決ロジック禁止）。
                panel.webview.postMessage({
                    type: 'mainMdAssetContext',
                    imageDir: resolveImagesDirForMd(filePath),
                    fileDir: resolveFilesDirForMd(filePath),
                    mdDir: path.dirname(filePath)
                });
            },
            // v0.207.82: Notes 内 .md 以外のファイル (.out) に切り替わった時 / md ファイルが
            // 削除された時 — TextDocument / watcher を破棄。
            mdMainClosed: () => {
                mdMain.disposeFileWatcher();
            },
            // v0.207.82: Notes 内 .md auto-save 経路 — sidepanel と同じく
            // TextDocument バッファ経由 (WorkspaceEdit) で書く。fileManager の debounced
            // fs.writeFile 経路は使わない (FileSystemWatcher との二重発火を避けるため)。
            mdMainSave: async (filePath: string, content: string) => {
                await mdMain.handleSave(filePath, content);
            },
            // v0.207.86: Notes 内 .md メインペインの cmd+/ → Add Page
            // standalone editor の createPageAuto と同じ semantics で
            // <md ファイルの dir>/pages/<unique>.md を作成し、md ファイルからの相対 path を
            // pageCreatedAtPath で返す。
            // Notes 構造では md ファイルは _notes_md/<id>.md にあるため、
            // pages dir は _notes_md/pages/ になり、相対 path は ./pages/<unique>.md。
            notesMdCreatePageAuto: (currentMdFilePath: string) => {
                if (!currentMdFilePath || !currentMdFilePath.endsWith('.md')) return;
                // Add Page (cmd+/) は「今の md と同じ階層」に作る。従来は pages/ サブフォルダに
                // 作っており、standalone/sidepanel (outliner page 検出で同階層に作る) と挙動が
                // 食い違っていた (ユーザー報告)。→ mdDir 直下に作成しリンクは [page](xxx.md)。
                const mdDir = path.dirname(currentMdFilePath);
                if (!fs.existsSync(mdDir)) {
                    try {
                        fs.mkdirSync(mdDir, { recursive: true });
                    } catch (e) {
                        console.error('[Notes] notesMdCreatePageAuto mkdir error:', e);
                        return;
                    }
                }
                const fileName = generateUniqueFileName(mdDir, 'md');
                const absPath = path.join(mdDir, fileName);
                try {
                    fs.writeFileSync(absPath, '# ', 'utf8');
                } catch (e) {
                    console.error('[Notes] notesMdCreatePageAuto write error:', e);
                    return;
                }
                const relPath = path.relative(mdDir, absPath).replace(/\\/g, '/');
                panel.webview.postMessage({
                    type: 'pageCreatedAtPath',
                    relativePath: relPath,
                });
            },
            notesMdUpdatePageH1: (currentMdFilePath: string, relativePath: string, h1Text: string) => {
                if (!currentMdFilePath || !relativePath || !h1Text) return;
                const mdDir = path.dirname(currentMdFilePath);
                const absPath = path.resolve(mdDir, relativePath);
                // safety: 解決後 path が _notes_md/ 配下に収まることを確認
                const mdRoot = fileManager.getMdRootDirPath();
                if (!absPath.startsWith(mdRoot + path.sep) && absPath !== mdRoot) {
                    console.warn('[Notes] notesMdUpdatePageH1 rejected (outside md root):', absPath);
                    return;
                }
                try {
                    if (fs.existsSync(absPath)) {
                        fs.writeFileSync(absPath, `# ${h1Text}\n`, 'utf8');
                    }
                } catch (e) {
                    console.error('[Notes] notesMdUpdatePageH1 write error:', e);
                }
            },
            // v0.207.86: Notes 内 .md からのリンククリック (plain) — sidepanel で開く
            notesMdOpenLink: async (currentMdFilePath: string, href: string) => {
                if (!href) return;
                if (href.startsWith('fractal://')) {
                    vscode.commands.executeCommand('fractal.navigateInAppLink', href);
                    return;
                }
                if (href.startsWith('http://') || href.startsWith('https://') || href.startsWith('mailto:')) {
                    vscode.env.openExternal(vscode.Uri.parse(href));
                    return;
                }
                if (href.startsWith('#')) {
                    // 同一 md 内の anchor — メインペイン editor へ scrollToAnchor を送る
                    panel.webview.postMessage({
                        type: 'scrollToAnchor',
                        anchor: href.substring(1),
                    });
                    return;
                }
                // spec 20261208-1235-canvas-as-attachment D7: md の中のキャンバス（`[[題]](x.canvas)`・ふつうのリンク）= 今のタブで開く
                //（サイドパネルでは開けない — 戻るで元の md へ）
                if (currentMdFilePath && isCanvasLinkUrl(href)) {
                    const target = resolveCanvasOpenTarget(fileManager, platform.getAllNoteFolders?.() || [folderPath], { fromPath: currentMdFilePath, href });
                    if (target) { openCanvasTarget(fileManager, sender, platform, target, false); }
                    else { vscode.window.showWarningMessage(t('canvasAttachmentNotFound')); }
                    return;
                }
                // 相対 / 絶対 file path
                const baseDir = currentMdFilePath ? path.dirname(currentMdFilePath) : fileManager.getMdRootDirPath();
                const resolvedUri = path.isAbsolute(href)
                    ? vscode.Uri.file(href)
                    : vscode.Uri.joinPath(vscode.Uri.file(baseDir), href);
                const lower = resolvedUri.fsPath.toLowerCase();
                if (lower.endsWith('.md') || lower.endsWith('.markdown')) {
                    if (!fs.existsSync(resolvedUri.fsPath)) {
                        vscode.window.showWarningMessage(`File not found: ${resolvedUri.fsPath}`);
                        return;
                    }
                    // sidepanel で開く (outliner → side panel と同様 freshOpen=true)
                    await sidePanel.openFile(resolvedUri.fsPath, true);
                } else {
                    // FR-VSP-01（sprint 20260822-051129）: Notes md 📎 → **sidepanel viewer**（md subpage と対称）。
                    // 旧 = note 面 viewer（FR-FV-01 行6）を改訂。viewer 不能は openExternal 縮退（ARCH-5 不変）
                    if (fs.existsSync(resolvedUri.fsPath)) {
                        fileManager.recordViewerFileHistory(resolvedUri.fsPath, 'side'); // FR-RCT-02/03（viewer sidepanel = side）
                    }
                    await openNotesMdAttachmentViaSidePanel({
                        tryOpenSidePanelViewer: (abs) => sidePanel.tryOpenViewerPanel(abs),
                        // spec 20261211-0047 D1: viewer で開けば onViewerOpened が画面へ送る。外のアプリで開いたときはここで送る
                        openExternal: (abs) => { void openLocalFileSmart(abs); postHistoryRefresh(); },
                    }, resolvedUri.fsPath);
                }
            },
            // v0.207.86: Notes 内 .md からのリンククリック (cmd/ctrl+click) — 新タブ standalone editor で開く
            notesMdOpenLinkInTab: async (currentMdFilePath: string, href: string) => {
                if (!href) return;
                // sprint 20260723-233506: fractal:// ページリンクは絶対 md に解決して webview 内タブで開く（vscode.openWith を使わない）
                if (href.startsWith('fractal://')) {
                    const abs = this.resolveFractalPageToAbsPath(href);
                    if (abs && fs.existsSync(abs)) {
                        panel.webview.postMessage({ type: 'openInWebviewTab', filePath: abs, kind: 'md' });
                        return;
                    }
                    // spec 20261208-1235-canvas-as-attachment D7（2026-12-13 の改め・レビュー）: この note のキャンバスへの In-App リンク = 新しいタブ
                    // （正典 resolveCanvasOpenTarget — ツリーに無いキャンバスも）。ほかの note のもの・無いものは今までどおり navigate
                    const cv = resolveCanvasOpenTarget(fileManager, platform.getAllNoteFolders?.() || [folderPath], { href });
                    if (cv && cv.where === 'this') {
                        openCanvasTarget(fileManager, sender, platform, cv, true);
                        return;
                    }
                    // node リンク等（pageId 無し）は従来どおり navigate（タブ化しない）
                    vscode.commands.executeCommand('fractal.navigateInAppLink', href);
                    return;
                }
                if (href.startsWith('http://') || href.startsWith('https://') || href.startsWith('mailto:')) {
                    vscode.env.openExternal(vscode.Uri.parse(href));
                    return;
                }
                if (href.startsWith('#')) {
                    // anchor は新タブで開く意味がないので sidepanel と同じ scroll 動作
                    panel.webview.postMessage({
                        type: 'scrollToAnchor',
                        anchor: href.substring(1),
                    });
                    return;
                }
                // spec 20261208-1235 D7: md の中のキャンバス = 新しいタブで開く（Cmd/Ctrl+Shift+クリック）
                if (currentMdFilePath && isCanvasLinkUrl(href)) {
                    const target = resolveCanvasOpenTarget(fileManager, platform.getAllNoteFolders?.() || [folderPath], { fromPath: currentMdFilePath, href });
                    if (target) { openCanvasTarget(fileManager, sender, platform, target, true); }
                    else { vscode.window.showWarningMessage(t('canvasAttachmentNotFound')); }
                    return;
                }
                const baseDir = currentMdFilePath ? path.dirname(currentMdFilePath) : fileManager.getMdRootDirPath();
                const resolvedUri = path.isAbsolute(href)
                    ? vscode.Uri.file(href)
                    : vscode.Uri.joinPath(vscode.Uri.file(baseDir), href);
                const lower = resolvedUri.fsPath.toLowerCase();
                if (lower.endsWith('.md') || lower.endsWith('.markdown')) {
                    if (!fs.existsSync(resolvedUri.fsPath)) {
                        vscode.window.showWarningMessage(`File not found: ${resolvedUri.fsPath}`);
                        return;
                    }
                    // sprint 20260723-233506: webview 内タブで開く（Electron 前方互換。vscode.openWith を使わない）
                    this.ensureResourceRootForFile(panel, resolvedUri.fsPath);
                    panel.webview.postMessage({ type: 'openInWebviewTab', filePath: resolvedUri.fsPath, kind: 'md' });
                } else {
                    vscode.env.openExternal(resolvedUri);
                }
            },
            // v0.207.88 → sprint 20260723-233506: 「新タブで開く」= webview 内タブで現在の .md を開く（VS Code 別タブでない）
            notesMdOpenSelfInNewTab: async (currentMdFilePath: string) => {
                if (!currentMdFilePath) return;
                if (!fs.existsSync(currentMdFilePath)) {
                    vscode.window.showWarningMessage(`File not found: ${currentMdFilePath}`);
                    return;
                }
                this.ensureResourceRootForFile(panel, currentMdFilePath);
                panel.webview.postMessage({ type: 'openInWebviewTab', filePath: currentMdFilePath, kind: 'md' });
            },
            // MD-45/46/47: drawio (.drawio.svg / .drawio.png / .drawio (XML))
            saveDrawioToDir: (dataUrl: string, fileName: string, sidePanelFilePath: string) => {
                // BUG-FIX (iter2): 判定基準は「drawio 要求元が sidepanel か」= sidePanelFilePath の有無。
                // SidePanelHostBridge（editor.js）は this.filePath(=sidepanel md) を渡すので sidepanel 由来なら non-empty。
                // メインペイン自身の cmd+/ は空 → 従来経路（getMdFilesDirPath / dirname(cur)）。
                // 旧: isMd（メインが md editor か）で分岐 → メインが md を開いた状態で sidepanel から drawio 挿入すると親に貼りついていた。
                const fromSidePanel = !!sidePanelFilePath;
                const cur = fileManager.getCurrentFilePath();
                const filesDir = fromSidePanel
                    ? resolveFilesDirForMd(sidePanelFilePath)
                    : fileManager.getMdFilesDirPath();
                if (!fs.existsSync(filesDir)) fs.mkdirSync(filesDir, { recursive: true });

                const safeName = fileName || 'diagram.drawio.svg';
                const destFileName = buildUniqueDrawioName(safeName, (n) => fs.existsSync(path.join(filesDir, n)));
                const destPath = path.join(filesDir, destFileName);

                try {
                    const base64 = dataUrl.replace(/^data:[^;]+;base64,/, '');
                    fs.writeFileSync(destPath, Buffer.from(base64, 'base64'));
                    const baseDir = fromSidePanel ? path.dirname(sidePanelFilePath) : path.dirname(cur!);
                    const relPath = path.relative(baseDir, destPath).replace(/\\/g, '/');
                    const displayUri = panel.webview.asWebviewUri(vscode.Uri.file(destPath)).toString();
                    panel.webview.postMessage({
                        type: 'insertImageHtml',
                        markdownPath: relPath,
                        displayUri: displayUri,
                        dataUri: dataUrl,
                        sidePanelFilePath: fromSidePanel ? sidePanelFilePath : undefined, // sidepanel 由来なら宛先を載せる（受信側が中継判定）
                    });
                } catch (e) {
                    console.error('[Notes] saveDrawioToDir error:', e);
                }
            },
            readAndInsertDrawio: (filePath: string, sidePanelFilePath: string) => {
                // BUG-FIX (iter2): saveDrawioToDir と同じく sidePanelFilePath の有無で要求元を判定。
                const fromSidePanel = !!sidePanelFilePath;
                const cur = fileManager.getCurrentFilePath();
                const filesDir = fromSidePanel
                    ? resolveFilesDirForMd(sidePanelFilePath)
                    : fileManager.getMdFilesDirPath();
                if (!fs.existsSync(filesDir)) fs.mkdirSync(filesDir, { recursive: true });

                if (!fs.existsSync(filePath)) {
                    vscode.window.showErrorMessage(`${t('fileNotFound')}: ${filePath}`);
                    return;
                }
                const originalName = path.basename(filePath);
                const destFileName = buildUniqueDrawioName(originalName, (n) => fs.existsSync(path.join(filesDir, n)));
                const destPath = path.join(filesDir, destFileName);
                try {
                    fs.copyFileSync(filePath, destPath);
                    const baseDir = fromSidePanel ? path.dirname(sidePanelFilePath) : path.dirname(cur!);
                    const relPath = path.relative(baseDir, destPath).replace(/\\/g, '/');
                    const displayUri = panel.webview.asWebviewUri(vscode.Uri.file(destPath)).toString();
                    panel.webview.postMessage({
                        type: 'insertImageHtml',
                        markdownPath: relPath,
                        displayUri: displayUri,
                        sidePanelFilePath: fromSidePanel ? sidePanelFilePath : undefined, // sidepanel 由来なら宛先を載せる
                    });
                } catch (e) {
                    console.error('[Notes] readAndInsertDrawio error:', e);
                }
            },
            requestCreateDrawio: async (sidePanelFilePath: string) => {
                // v15+ で InputBox 廃止 → diagram.drawio.svg を自動命名で生成
                // BUG-FIX (iter2): sidePanelFilePath の有無で要求元を判定（メイン自身の cmd+/ は空 → getMdFilesDirPath）。
                const fromSidePanel = !!sidePanelFilePath;
                const cur = fileManager.getCurrentFilePath();
                const filesDir = fromSidePanel
                    ? resolveFilesDirForMd(sidePanelFilePath)
                    : fileManager.getMdFilesDirPath();
                try {
                    // ひな形の作り方は正典 md-link-ops.createPlaceholderDrawio（MCP の fractal_attach drawio と同じ関数 — spec 20261216-0102-mcp-remaining-parity）
                    const destPath = createPlaceholderDrawio(filesDir);
                    const baseDir = fromSidePanel ? path.dirname(sidePanelFilePath) : path.dirname(cur!);
                    const relPath = path.relative(baseDir, destPath).replace(/\\/g, '/');
                    const displayUri = panel.webview.asWebviewUri(vscode.Uri.file(destPath)).toString();
                    panel.webview.postMessage({
                        type: 'insertImageHtml',
                        markdownPath: relPath,
                        displayUri: displayUri,
                        sidePanelFilePath: fromSidePanel ? sidePanelFilePath : undefined, // sidepanel 由来なら宛先を載せる
                    });
                } catch (e) {
                    console.error('[Notes] requestCreateDrawio error:', e);
                }
            },
            sidePanelNavigateBack: async (sidePanelFilePath: string) => {
                await sidePanel.navigateBack(sidePanelFilePath || '');
            },
            sidePanelNavigateForward: async (sidePanelFilePath: string) => {
                await sidePanel.navigateForward(sidePanelFilePath || '');
            },
            createPageAutoForSidePanel: (sidePanelFilePath: string) => {
                // v15+: side panel cmd+/ Add Page — サイドパネルで開いている md と同じ場所に subpage を作る。
                // FR: メイン document でなく開いている md（sidePanelFilePath）の dir 基準（別 note / 非 note 対応）。
                if (!sidePanelFilePath) return;
                const pagesDir = path.dirname(sidePanelFilePath);
                if (!fs.existsSync(pagesDir)) fs.mkdirSync(pagesDir, { recursive: true });
                const ts = Date.now();
                let fileName = `${ts}.md`;
                if (fs.existsSync(path.join(pagesDir, fileName))) {
                    let counter = 1;
                    // eslint-disable-next-line no-constant-condition
                    while (true) {
                        const cs = String(counter).padStart(4, '0');
                        fileName = `${ts}-${cs}.md`;
                        if (!fs.existsSync(path.join(pagesDir, fileName))) break;
                        counter++;
                    }
                }
                const absPath = path.join(pagesDir, fileName);
                try {
                    fs.writeFileSync(absPath, '# ', 'utf8');
                } catch (e) {
                    console.error('[Notes] createPageAutoForSidePanel write error:', e);
                    return;
                }
                const spDir = path.dirname(sidePanelFilePath);
                const relPath = path.relative(spDir, absPath).replace(/\\/g, '/');
                panel.webview.postMessage({
                    type: 'sidePanelMessage',
                    data: { type: 'pageCreatedAtPath', relativePath: relPath }
                });
            },
            sendSidePanelImageDir: (sidePanelFilePath: string) => {
                // FR: フッター表示・assetContext とも sidepanel で開いている md の場所を基準にする
                const spDir = path.dirname(sidePanelFilePath);
                const imagesDir = resolveImagesDirForMd(sidePanelFilePath);
                const displayPath = path.relative(spDir, imagesDir).replace(/\\/g, '/') || '.';
                panel.webview.postMessage({
                    type: 'sidePanelImageDirStatus',
                    displayPath,
                    source: 'default',
                });
                // Also send file dir status
                const fileDirPath = resolveFilesDirForMd(sidePanelFilePath);
                const fileDirDisplay = path.relative(spDir, fileDirPath).replace(/\\/g, '/') || '.';
                panel.webview.postMessage({
                    type: 'sidePanelFileDirStatus',
                    displayPath: fileDirDisplay,
                    source: 'default',
                });
                // v9: Send absolute paths for MD paste asset copy
                panel.webview.postMessage({
                    type: 'sidePanelAssetContext',
                    imageDir: imagesDir,
                    fileDir: fileDirPath,
                    mdDir: spDir
                });
            },
            saveSidePanelFile: async (filePath: string, content: string) => {
                await sidePanel.handleSave(filePath, content);
            },
            handleSidePanelOpenLink: (href: string, sidePanelFilePath: string) => {
                sidePanel.handleOpenLink(href, sidePanelFilePath);
            },
            // サイドパネルの md のリンクの Cmd/Ctrl+Shift+クリック = メインペインの md の新しいタブ（notesMdOpenLinkInTab — 正典）と同じ開き方で、
            // リンクはサイドパネルの md から解く（2026-12-13: 前は md のパスが付かず「File not found: 1797146601071.md」・別のファイル）。
            // 見出し（#…）だけはサイドパネルの中で動く（メインペインの md の新しいタブも自分の md の中を動く）
            handleSidePanelOpenLinkInTab: (href: string, sidePanelFilePath: string) => {
                if (href.startsWith('#')) { void sidePanel.handleOpenLink(href, sidePanelFilePath); return; }
                void platform.notesMdOpenLinkInTab?.(sidePanelFilePath, href);
            },
            handleSidePanelOpenInTextEditor: (sidePanelFilePath: string) => {
                if (sidePanelFilePath) {
                    const spTextUri = vscode.Uri.file(sidePanelFilePath);
                    vscode.commands.executeCommand('vscode.openWith', spTextUri, 'default');
                }
            },
            handleSidePanelClosed: () => {
                sidePanel.handleClose();
            },
            // sprint 20260723-233506: webview 内マルチタブの host 協調（NFR-TAB-03 / FR-TAB-06）
            flushActiveForTab: () => {
                fileManager.flushSave();
            },
            restoreSidePanelForTab: (filePath: string) => {
                // freshOpen=false（nav history 非汚染）+ restoreForTab=true（webview で scroll 復元 + auto-focus skip）
                void sidePanel.openFile(filePath, false, true);
            },
            openFileInWebviewTab: openFileInWebviewTabImpl,
            sendToChatFromSidePanel: async (sidePanelFilePath: string, startLine: number, endLine: number, selectedMarkdown: string) => {
                try {
                    await sidePanel.handleSendToChat(sidePanelFilePath, startLine, endLine, selectedMarkdown);
                } catch (err) {
                    console.error('[Notes] sendToChat error:', err);
                }
            },
            saveLastOpenedFile: (filePath: string) => {
                this.context.globalState.update(
                    `notesLastFile:${folderPath}`, filePath
                );
            },
            // spec 20261211-1506-s3-auto-sync D2: 手動の操作も自動同期と同時に 1 つ（待っている自動同期は取り消し、走っている同期のあとに）。
            // S3 の同期先は Tools タブの入力欄のパス（spec 20261214-0000-gdrive-sync D5: 操作の道は同期先に共通 — runManualNoteSync）。
            // 同期は、同じ名前のノートがもうある `…/Fractal/<名前>` なら先に聞く（D7 — startS3ManualSync）
            // spec 20261214-1335-sync-global-defaults D1: 同期先を持たないノートが全体の同期先（S3）で最初に同期したら、そのパスをノートに書く
            s3Sync: (bucketPath: string) => {
                void this.startS3ManualSync(bucketPath, sender, fileManager, folderPath, { adoptGlobal: this.isGlobalFirstS3Sync(folderPath, bucketPath) });
            },
            s3RemoteDeleteAndUpload: (bucketPath: string) => { void this.runManualNoteSync('remoteDeleteAndUpload', S3_SYNC_TEXTS, () => this.s3SyncTarget(bucketPath, folderPath), sender, fileManager, folderPath); },
            s3LocalDeleteAndDownload: (bucketPath: string) => { void this.runManualNoteSync('localDeleteAndDownload', S3_SYNC_TEXTS, () => this.s3SyncTarget(bucketPath, folderPath), sender, fileManager, folderPath); },
            s3GetStatus: () => {
                this.postS3Status(folderPath, sender, fileManager);
                // spec 20261211-1506-s3-auto-sync D6: Tools タブを開いたときにも自動同期の状態を出す
                this.postAutoSyncStatus(folderPath, this.getAutoSync().statusOf(folderPath));
            },
            // spec 20261214-1335-sync-global-defaults D2・D5: Tools タブの同期の欄の「このノート」（状態・このノートの自動同期の上書き — この PC だけ・
            // 全体の同期先に合わせる）
            syncGetSettings: () => { void this.postSyncSettings(folderPath, sender); },
            syncSetAutoOverride: (value: unknown) => { void this.setAutoOverride(folderPath, value); },
            syncAdoptGlobal: () => { void this.adoptGlobalLocation(folderPath, sender, fileManager); },
            // spec 20261214-0000-gdrive-sync: Google Drive（ログイン・同期先の Drive のフォルダ・手動の同期 — 画面は notesGDriveStatus を出す）
            gdriveGetStatus: () => {
                void this.postGDriveStatus(sender, fileManager);
                this.postAutoSyncStatus(folderPath, this.getAutoSync().statusOf(folderPath));
            },
            gdriveSignIn: () => {
                // 終わったら、この panel が押したときに立てた「待っている」を外す（signInFinished — ほかのパネルは状態の signingIn で）
                void this.googleDrive().signIn().then(() => this.postGDriveStatus(sender, fileManager, undefined, { signInFinished: true }));
            },
            gdriveSignOut: () => {
                void this.googleDrive().signOut().then(() => this.postGDriveStatus(sender, fileManager));
            },
            // Drive のフォルダを持つ note の同期も startGDriveSync を通す（2026-12-14 のレビュー: このコンピューターで同期したことが無く相手に中身が
            // あれば D7 の確かめ — 同期したことがあればそのまま runGDriveManual）
            gdriveSync: () => {
                // フォルダが無い（ほかのウィンドウで外した・古い画面）は今までどおり止める（勝手につなぎ直さない — gdriveNotLinked）
                if (!fileManager.getGoogleDriveFolder()) { this.runGDriveManual('sync', sender, fileManager, folderPath); return; }
                void this.startGDriveSync(sender, fileManager, folderPath);
            },
            // spec 20261214-0000-gdrive-sync D6・D7: Drive のフォルダがまだ無い note の「Google Drive 同期」— Fractal/<ノート> を作って（同じ名前があれば聞いて）同期する
            gdriveStart: () => { void this.startGDriveSync(sender, fileManager, folderPath); },
            gdriveRemoteDeleteAndUpload: () => { this.runGDriveManual('remoteDeleteAndUpload', sender, fileManager, folderPath); },
            gdriveLocalDeleteAndDownload: () => { this.runGDriveManual('localDeleteAndDownload', sender, fileManager, folderPath); },
            // 同期先の設定を開く（S3 = そのノートの Fractal の設定の画面の S3 の場所の欄・Drive = 自分のクライアント）。「S3 / Google Drive にあるノートを開く」は Tools タブから外した
            // （2026-12-14 の決定 — Fractal の道具: Notes の一覧の見出し・コマンド・デスクトップ版の File のメニュー）
            openSyncSettings: (kind?: string) => { this.openSyncSettings(kind === 'gdrive' ? 'gdrive' : 's3', folderPath); },
            gdriveListNotes: () => {
                void (async () => {
                    try {
                        const notes = await listDriveNotes(await this.googleDrive().api());
                        sender.postMessage({ type: 'notesGDriveNotes', notes });
                    } catch (e) {
                        sender.postMessage({ type: 'notesGDriveNotes', notes: [], error: gdriveErrorText(e, t) });
                    }
                })();
            },
            gdriveCreateNoteFolder: (name: string) => {
                this.gdriveAction(sender, fileManager, async () => {
                    // 名前（既定は note のフォルダの名前）— 使えない名前（/ を含む・長すぎる）は note のフォルダの名前
                    const asked = String(name || '').trim();
                    const wanted = asked && asked.length <= 200 && !/[/\\\0]/.test(asked) && asked !== '.' && asked !== '..' ? asked : path.basename(folderPath);
                    // 同じ名前のノートのフォルダがもうあれば <名前>-2…（同じ名前を作ると一覧で古いほうしか見えない。ほかの端末の同じノートと
                    // 同期するなら gdriveUseNoteFolder — どちらにするかを聞くのは画面の側: D7）
                    const api = await this.googleDrive().api();
                    const f = await createDriveNoteFolder(api, freeNoteFolderName(wanted, (await listDriveNotes(api)).map((n) => n.name)));
                    this.linkGDriveFolder(fileManager, folderPath, { id: f.id, name: f.name });
                    await this.postGDriveStatus(sender, fileManager);
                });
            },
            gdriveUseNoteFolder: (folderId: string) => {
                this.gdriveAction(sender, fileManager, async () => {
                    // Fractal の印のある、ゴミ箱の外のノートのフォルダだけ（画面から来た id をそのまま書かない）
                    const f = /^[A-Za-z0-9_-]{1,200}$/.test(folderId) ? await getDriveNoteFolder(await this.googleDrive().api(), folderId) : null;
                    if (!f) {
                        await this.postGDriveStatus(sender, fileManager, t('gdriveFolderMissing'));
                        return;
                    }
                    this.linkGDriveFolder(fileManager, folderPath, { id: f.id, name: f.name });
                    await this.postGDriveStatus(sender, fileManager);
                });
            },
            gdriveUnlink: () => {
                this.linkGDriveFolder(fileManager, folderPath, null);
                void this.postGDriveStatus(sender, fileManager);
            },
            // 2026-12-14 のレビュー: Drive のフォルダが見えない・ゴミ箱の中 — つなぎ直す（見えるならそのまま・見えなければ外して同期をはじめ直す）
            gdriveRelink: () => { void this.relinkGDrive(sender, fileManager, folderPath); },
            cleanupUnusedFilesAllNotes: async () => {
                // FR-7: 手動クリーンアップコマンド (全 note 一気モード)
                await vscode.commands.executeCommand('fractal.cleanUnusedFilesInNote');
            },
            cleanupUnusedFilesCurrentNote: async () => {
                // FR-7: 手動クリーンアップコマンド (自ノート限定モード)
                await vscode.commands.executeCommand('fractal.cleanUnusedFilesInCurrentNote');
            },
            // outliner node paste の添付複製 (sprint 20260727-124904 / ADRL-0001)
            pasteOutlinerNodesWithAssets: (plainText: string, nodes: unknown[], sidePanelFilePath: string, destination?: string, isCut?: boolean) => {
                // eslint-disable-next-line @typescript-eslint/no-var-requires
                const { runOutlinerNodesPaste } = require('./shared/paste-asset-handler');
                // eslint-disable-next-line @typescript-eslint/no-var-requires
                const { OutlinerClipboardStore } = require('./shared/outliner-clipboard-store');
                const result = runOutlinerNodesPaste({
                    plainText,
                    fallbackNodes: nodes as any[],
                    destMdPath: sidePanelFilePath,
                    getClipboard: (pt: string) => OutlinerClipboardStore.get(pt),
                    destFilesDir: resolveFilesDirForMd(sidePanelFilePath),
                    destImagesDir: resolveImagesDirForMd(sidePanelFilePath),
                    // W9: cut は同じ note の中なら移動（実体をそのまま指す）、別 note・linkedfd へは複製。判定は host
                    isCut: !!isCut,
                    canMove: (store: { sourceOutDir: string; sourceOutFilePath?: string }) =>
                        outlinerCutCanMoveToMd(fileManager, store, sidePanelFilePath),
                    onCutConsumed: () => OutlinerClipboardStore.markCutConsumed(),
                });
                notifyHtmlAssetResults(result.html || []);   // spec 20261119-1746 N7: 1 回の貼り付けで 1 回
                panel.webview.postMessage({
                    type: 'pasteWithAssetCopyResult',
                    markdown: result.markdown,
                    // FR-PDB-01: 宛先札の echo back（host は解釈しない — pasteWithAssetCopy と同型）
                    destination
                });
            },
            pasteWithAssetCopy: (markdown: string, sourceContext: any, sidePanelFilePath: string, destination?: string) => {
                // v9: MD paste with asset copy (cross-outliner/cross-note paste)
                // FR: 貼り付け先は開いている md（sidepanel または main md pane）の場所を基準にする
                const destImageDir = resolveImagesDirForMd(sidePanelFilePath);
                const destFileDir = resolveFilesDirForMd(sidePanelFilePath);
                const destMdDir = path.dirname(sidePanelFilePath);

                const pasteHtml: HtmlAssetOutcome[] = [];
                const result = copyMdPasteAssets({
                    markdown,
                    sourceMdDir: sourceContext.mdDir,
                    sourceImageDir: sourceContext.imageDir,
                    sourceFileDir: sourceContext.fileDir,
                    destImageDir,
                    destFileDir,
                    destMdDir,
                    htmlResults: pasteHtml,
                });
                notifyHtmlAssetResults(pasteHtml);   // spec 20261119-1746 N21: 📎 の HTML の結果を 1 回

                panel.webview.postMessage({
                    type: 'pasteWithAssetCopyResult',
                    markdown: result.rewrittenMarkdown,
                    // FR-XP-01: 宛先札の echo back（main-md なら outliner.js の転送 switch が
                    // sidepanel への転送を止め、md pane の EditorInstance が直接受信する）
                    destination
                });
            },
            extractDataUrlsInPastedMd: (markdown: string, sidePanelFilePath: string, destination?: string) => {
                // HTML paste で残った data:image/... を pagesDir/images に実体化
                try {
                    // eslint-disable-next-line @typescript-eslint/no-var-requires
                    const { processDataUrlsInContent } = require('./shared/data-url-image-extractor');
                    // FR: sidepanel で開いている md の場所を基準に保存
                    const imageDir = sidePanelFilePath
                        ? resolveImagesDirForMd(sidePanelFilePath)
                        : fileManager.getOutlinerImageDirPath();
                    const mdFileDir = sidePanelFilePath ? path.dirname(sidePanelFilePath) : fileManager.getPagesDirPath();
                    const { newContent, savedCount } = processDataUrlsInContent(markdown, imageDir, mdFileDir);
                    panel.webview.postMessage({
                        type: 'extractDataUrlsInPastedMdResult',
                        markdown: newContent,
                        savedCount,
                        // FR-PDB-02: 宛先札の echo back
                        destination
                    });
                } catch (err) {
                    console.error('[notes extractDataUrlsInPastedMd] failed:', err);
                    panel.webview.postMessage({
                        type: 'extractDataUrlsInPastedMdResult',
                        markdown,
                        savedCount: 0,
                        destination
                    });
                }
            },
            getWorkspaceConfig: (section: string) => {
                return vscode.workspace.getConfiguration(section);
            },
            postMessage: (message: any) => {
                panel.webview.postMessage(message);
            },
            showQuickPick: async (items: Array<{ label: string; description?: string }>, placeHolder: string) => {
                return await vscode.window.showQuickPick(items, { placeHolder });
            },
            updateWorkspaceConfig: async (section: string, key: string, value: unknown) => {
                await vscode.workspace.getConfiguration(section).update(key, value, vscode.ConfigurationTarget.Global);
            },
            executeCommand: async (command: string, ...args: unknown[]) => {
                return await vscode.commands.executeCommand(command, ...args);
            },
            saveTranslationToOutlinerNode: async (
                sidePanelFilePath: string,
                translatedMarkdown: string,
                h1Title: string,
                _sourceLang: string,
                _targetLang: string
            ) => {
                // v0.207.24: notes mode で sidepanel が属する outliner の親 node に子 page として attach
                // sidepanel filePath は ~/notes/<outlineId>/<pageId>.md という構造
                // → outline file: ~/notes/<outlineId>.out、 親 node = pageId に紐づく node
                const outFilePath = fileManager.getCurrentFilePath();
                if (!outFilePath || !fs.existsSync(outFilePath)) {
                    vscode.window.showErrorMessage(t('translateSaveNoOutFile'));
                    sender.postMessage({ type: 'translateSaveError', message: t('translateSaveNoOutFile') });
                    return;
                }
                const pagesDir = fileManager.getPagesDirPath();
                if (!pagesDir) {
                    vscode.window.showErrorMessage(t('translateSaveFailedPagesDir'));
                    sender.postMessage({ type: 'translateSaveError', message: t('translateSaveFailedPagesDir') });
                    return;
                }

                // 1. sidepanel pageId を取得 (filePath の basename)
                const currentPageId = path.basename(sidePanelFilePath, path.extname(sidePanelFilePath));

                // 2. .out JSON を読み、pageId に紐づく node を探す
                let outData: { rootIds?: string[]; nodes?: Record<string, any>; [k: string]: unknown };
                try {
                    // CAA-AC-4 flush: 保存待ちの .out を先に disk へ（古い中身に足して書き戻すと、直前の outliner の編集が消える）
                    outData = readOutForRewrite(fileManager, outFilePath);
                } catch (e) {
                    vscode.window.showErrorMessage(t('translateSaveFailedParse'));
                    sender.postMessage({ type: 'translateSaveError', message: 'Outliner JSON parse 失敗' });
                    return;
                }
                if (!outData || typeof outData !== 'object') {
                    sender.postMessage({ type: 'translateSaveError', message: 'Outliner JSON が空です' });
                    return;
                }
                outData.nodes = outData.nodes || {};

                let parentNodeId: string | null = null;
                for (const [nodeId, node] of Object.entries(outData.nodes)) {
                    if (node && (node as any).pageId === currentPageId) {
                        parentNodeId = nodeId;
                        break;
                    }
                }
                if (!parentNodeId) {
                    const msg = `翻訳元 page (${currentPageId}) を含む outliner node が見つかりません。outliner: ${path.basename(outFilePath)}`;
                    vscode.window.showErrorMessage(msg);
                    sender.postMessage({ type: 'translateSaveError', message: msg });
                    return;
                }

                // 3. 新 pageId 生成
                const newPageId = 'p' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
                const newPagePath = path.join(pagesDir, `${newPageId}.md`);
                if (!fs.existsSync(pagesDir)) fs.mkdirSync(pagesDir, { recursive: true });

                // 4. 翻訳結果 MD を保存
                fs.writeFileSync(newPagePath, translatedMarkdown, 'utf8');

                // 5. 新 node 生成 + parent.children に追加
                // v0.207.29: BUG FIX - OutlinerModel は `children` 配列を使う (childIds ではない)。
                // tags / isPage / subtext / images / filePath / parentId / checked も必須 (model.js:113)
                const newNodeId = 'n' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
                const safeTitle = (h1Title || 'Untitled (translated)').trim() || 'Untitled (translated)';
                outData.nodes[newNodeId] = {
                    id: newNodeId,
                    parentId: parentNodeId,
                    children: [],
                    text: safeTitle,
                    tags: [],
                    isPage: true,
                    pageId: newPageId,
                    collapsed: false,
                    checked: null,
                    subtext: '',
                    images: [],
                    filePath: null,
                };
                const parentNode = outData.nodes[parentNodeId];
                parentNode.children = parentNode.children || [];
                parentNode.children.push(newNodeId);
                if (parentNode.collapsed) parentNode.collapsed = false;

                // 6. .out 保存
                // v0.207.28: outliner.js の pending syncData (古い model) で上書きされないよう
                // fileManager.openFile(outFilePath) を呼んで lastJsonString 更新 + fileChangeId++
                // → webview 側の旧 fileChangeId 付き syncData は notes-message-handler:172 で reject
                const newJsonString = JSON.stringify(outData, null, 2);
                fs.writeFileSync(outFilePath, newJsonString, 'utf8');
                fileManager.openFile(outFilePath); // bump fileChangeId + sync lastJsonString
                vscode.window.showInformationMessage(t('translateSaved') + `${safeTitle} (${path.relative(path.dirname(outFilePath), newPagePath)})`);

                // 7. webview に直接 updateData を送って UI 即時反映 (新 fileChangeId 付き)
                sender.postMessage({
                    type: 'updateData',
                    data: outData,
                    fileChangeId: fileManager.getFileChangeId(),
                    outFileKey: outFilePath
                });

                // 8. webview に成功通知 (button text 反映用)
                sender.postMessage({
                    type: 'translateSaveOk',
                    newNodeId,
                    newPageId,
                    h1Title: safeTitle,
                    pagePath: newPagePath,
                    outPath: outFilePath
                });
            },

            // v0.207.77 (D&D Feature A): Notes 内 .md ファイルを別の .out item にドロップ →
            // 当該 .out の rootIds 先頭に page-node として追加 (md は .out の pageDir にコピーする)
            // FR-MSEL-04 / NFR-MSEL-02 (TASK-35): 複数選択は件数ゲート + 集計通知 1 回を通す。
            // 1 件の処理は**既存の単一 platform をそのまま呼ぶ**（意味論を二重実装しない）。
            // 🔴 TASK-38 (NFR-MSEL-03): 委譲先の**返り値を捨てない**（`return` する）。
            // 捨てると runPlatformBatch が常に成功扱いになり集計通知が発火しない
            // （reviewer iteration 3 QUAL3-1 / SEC-5）。`suppressToast=true` で個別 popup も抑止する。
            // CAA-AC-4 mixed-drop: 開いている outliner への何件もは 1 本の dropFilesResult（正典 importTreeItemsIntoOutBatch — 選択順・undo 1 回。
            // 1 件ずつ .out を書いて updateData を送ると 'after' が逆順になり、undo の履歴も消える。件数ゲート・集計通知・返り値の扱いは正典の中）
            notesImportMdIntoOutBatch: async (mdFileIds: string[], targetOutId: string, senderRef: NotesSender, targetNodeId?: string | null, position?: string | null) => {
                await importTreeItemsIntoOutBatch(fileManager, senderRef, (mdFileIds || []).map((id) => ({ kind: 'md' as const, id: String(id) })),
                    targetOutId, targetNodeId ?? null, position ?? null, platformBatchDeps);
            },
            notesImportMdIntoOut: async (mdFileId: string, targetOutId: string, senderRef: NotesSender, targetNodeId?: string | null, position?: string | null, suppressToast?: boolean) => {
                try {
                    // fs 部分（pageDir 解決 → md を page 化 → page node 挿入 → .out 保存 → md item をツリーから外す）は
                    // 正典 notes-ops-core.importMdItemIntoOutCore（MCP の md-to-page と同じ関数。spec 20261027-1700 D1）
                    const r = importMdItemIntoOutCore(fileManager, mdFileId, targetOutId, targetNodeId ?? null, position ?? null);
                    if (!r) return false;
                    const { outFilePath, outData } = r;

                    // 対象 .out が current file なら updateData で UI 即時反映
                    if (fileManager.getCurrentFilePath() === outFilePath) {
                        fileManager.openFile(outFilePath); // bump fileChangeId + sync lastJsonString
                        senderRef.postMessage({
                            type: 'updateData',
                            kind: 'out',
                            data: outData,
                            fileChangeId: fileManager.getFileChangeId(),
                            outFileKey: outFilePath,
                        });
                    }

                    // v0.207.78: コピー元 Notes panel エントリは core で除去済み → 一覧を再送
                    senderRef.postMessage({
                        type: 'notesFileListChanged',
                        fileList: fileManager.listFiles(),
                        structure: fileManager.getStructureForWebview(),
                        currentFile: fileManager.getCurrentFilePath(),
                    });
                    return true;
                } catch (e) {
                    console.error('[Notes] notesImportMdIntoOut error:', e);
                    // NFR-MSEL-03: batch 経路（suppressToast）では個別 popup を出さない
                    // — 通知は runPlatformBatch の集計 1 回に一本化する（N 回のトースト洪水を作らない）。
                    if (!suppressToast) { vscode.window.showErrorMessage(t('notesImportMdIntoOutFailed')); }
                    return false;
                }
            },

            // ── FR-TF: tree file item（ext:'file'）D&D 経路 — pure-fs は notes-message-handler の
            // seam 関数へ委譲（DI: fileManager + senderRef）。vscode 依存分（open/reveal/clipboard/delete/
            // notify）だけ provider に置く。既存 openAttachedFile / revealAttachedFileInOS / copyAttachedFilePath と同型。 ──

            // FR-TF click（§4）: file item を OS 既定アプリで開く（FR-FV-01: viewer 対象は note 面 viewer）
            openTreeFileExternal: async (id: string, senderRef: NotesSender) => {
                const p = fileManager.getTreeFilePath(id);
                if (!p || !fs.existsSync(p)) {
                    vscode.window.showErrorMessage(t('fileNotFound'));
                    return;
                }
                fileManager.recordViewerFileHistory(p, 'main'); // FR-RCT-02/03: tree file open を Recent に記録（note 面 viewer = main）
                postHistoryRefresh();   // spec 20261211-0047-back-forward-browser-like D1: 記録した Recent を画面へ（Back / Forward の道はこれで伸びる）
                if (this.tryShowNoteViewer(panel, senderRef, p)) { return; }
                await openLocalFileSmart(p);
            },
            // FR-CT-04 / FR-TF-10 rev (sprint 20260906-024639): tree の file item を kind='file' タブで開く。
            // webview からは **id のみ**受ける（絶対パスは getTreeFilePath = host が唯一の解決者）。
            // viewer 非対象 / 50MB 超は openFileInWebviewTabImpl が false を返すので OS 既定アプリへ縮退（FR-FTB-03）。
            openTreeFileInTab: async (id: string, _senderRef: NotesSender) => {
                const p = fileManager.getTreeFilePath(id);
                if (!p || !fs.existsSync(p)) {
                    vscode.window.showErrorMessage(t('fileNotFound'));
                    return;
                }
                fileManager.recordViewerFileHistory(p, 'main'); // 既存 openTreeFileExternal と同じ Recent 記録（file タブ = main）
                // spec 20261211-0047-back-forward-browser-like D4: 記録した Recent を画面へ送るのはタブを開いた後（webview は届いた Recent の
                // 新しい行をアクティブタブの道に足す — 先に送ると前のタブの道に入る）。外のアプリで開くもの（タブを作らない）は道に載らない（D3）
                const inTab = openFileInWebviewTabImpl(p, 'file');
                postHistoryRefresh();
                if (inTab) { return; }
                await openLocalFileSmart(p);
            },
            // FR-ONT-02: outliner node の 📎 file 添付を kind='file' タブで開く。
            // パス解決は既存 openAttachedFile と同型（.out を読んで safeResolveUnderDir で clamp）。
            openNodeFileInTab: async (nodeId: string, outFilePath: string, _senderRef: NotesSender) => {
                let node: { filePath?: string } | undefined;
                try {
                    const data = JSON.parse(fs.readFileSync(outFilePath, 'utf8'));
                    node = data.nodes?.[nodeId];
                } catch { node = undefined; }
                if (!node?.filePath) { return; }
                const safeFilePath = safeResolveUnderDir(path.dirname(outFilePath), node.filePath);
                if (!safeFilePath) {
                    vscode.window.showErrorMessage(t('fileNotFoundOrUnsafe'));
                    return;
                }
                if (!fs.existsSync(safeFilePath)) {
                    vscode.window.showErrorMessage(t('fileNotFound'));
                    return;
                }
                fileManager.recordViewerFileHistory(safeFilePath, 'main'); // openTreeFileInTab と同じ Recent 記録（file タブ = main）
                // spec 20261211-0047 D4（openTreeFileInTab と同じ: タブを開いてから画面へ送る。外のアプリで開くものは webview の道に載らない — D3）
                const inTab = openFileInWebviewTabImpl(safeFilePath, 'file');
                postHistoryRefresh();
                if (inTab) { return; }
                await openLocalFileSmart(safeFilePath);
            },
            // spec 20261211-0047-canvas-sidepanel-open D1 / D2: キャンバスのファイルのカード・ツリーの添付のリンクカードをサイドパネルの
            // ビューアで開く（outliner の 📎 と同じ tryOpenViewerPanel — Recent の記録は onViewerOpened の 1 か所）。見られないもの（対象外・
            // 50MB 超）・例外は OS の既定のアプリ（remote はダウンロード）。別の note の添付もあるので resource root を足してから
            //（historyOpenInSidePanel と同じ）。absPath は nmh が note の files/ の中の実体と確かめたもの
            openFileInSidePanel: async (absPath: string, _senderRef: NotesSender) => {
                if (!absPath || !fs.existsSync(absPath)) {
                    vscode.window.showErrorMessage(t('fileNotFound'));
                    return;
                }
                this.ensureResourceRootForFile(panel, absPath);
                try {
                    if (await sidePanel.tryOpenViewerPanel(absPath)) { return; }
                } catch { /* 縮退 — ARCH-5 */ }
                await openLocalFileSmart(absPath);
            },
            // FR-RCT-02/03: Recent click（kind='file'）— clamp は nmh 側（note/link root 配下のみ）
            historyOpenFile: async (absPath: string, senderRef: NotesSender) => {
                if (this.tryShowNoteViewer(panel, senderRef, absPath)) { return; }
                await openLocalFileSmart(absPath);
            },
            // spec 20261027-1142-recent-history-nav D4: Back / Forward で pane='side' の entry を sidepanel に開き直す。
            // D3: 記録しない（sidePanel.openFile の noHistory で onFileOpened を止める / viewer は記録経路を通らない）。
            // 他 note / note 外の md・file もあるので resource root を足してから開く（folderViewOpen と同じ）
            historyOpenInSidePanel: async (absPath: string, _senderRef: NotesSender) => {
                this.ensureResourceRootForFile(panel, absPath);
                if (/\.(md|markdown)$/i.test(absPath)) {
                    await sidePanel.openFile(absPath, true, false, { noHistory: true });
                    refreshDrawioRefsForMd(absPath);
                    return;
                }
                try {
                    if (await sidePanel.tryOpenViewerPanel(absPath, { noHistory: true })) { return; }
                } catch { /* 縮退 */ }
                await openLocalFileSmart(absPath);
            },
            // FR-DS-05 rev.2: 検索 Files ヒット click（files/ 相対パス — 台帳未登録の添付も開ける）。
            // relPath は webview 由来の外部入力なので safeResolveUnderDir で files/ 配下に clamp（NFR-DS-07）
            openNoteFilesExternal: async (relPath: string, senderRef: NotesSender, findQuery?: string, locHint?: string) => {
                const filesDir = resolveMdFilesDir(folderPath);
                const p = safeResolveUnderDir(filesDir, String(relPath || ''));
                if (!p || !fs.existsSync(p)) {
                    vscode.window.showErrorMessage(t('fileNotFound'));
                    return;
                }
                fileManager.recordViewerFileHistory(p, 'main'); // FR-RCT-02/03: 検索ヒット open を Recent に記録（note 面 viewer = main）
                postHistoryRefresh();   // spec 20261211-0047 D1（openTreeFileExternal と同じ。canvas のファイルのカードもここ）
                if (this.tryShowNoteViewer(panel, senderRef, p, { findQuery, locHint })) { return; }
                await openLocalFileSmart(p);
            },
            // FR-TF-03 (§4b): tree file → .out item
            notesImportFileIntoOut: (dragItemId: string, targetOutId: string, senderRef: NotesSender) => {
                treeFileImportIntoOut(fileManager, senderRef, dragItemId, targetOutId);
            },
            // FR-TF-04 (§4c): tree file → md item（末尾に 📎 リンク追記）
            notesAttachFileIntoMd: (dragItemId: string, targetMdId: string, senderRef: NotesSender) => {
                treeFileAttachIntoMd(fileManager, senderRef, dragItemId, targetMdId);
            },
            // FR-MSEL-04 rev3（2026-09-04 手動テスト (1)）: ツリー複数選択 → ツリー内 `.out` item（中央帯）。
            // md → notesImportMdIntoOut（.out JSON 直接更新・suppressToast）/ file → treeFileImportIntoOut。
            // runPlatformBatch を **1 回**（件数ゲートが合計で効く）。返り値を捨てない（TASK-38）。
            notesImportTreeItemsIntoOutItemBatch: async (items: TreeBatchItem[], targetOutId: string, senderRef: NotesSender) => {
                // FR-FDP-03 / FR-FDP-07（TASK-04）: kind を網羅する。folder は**この受け手が扱えない種別**
                // なので理由付き除外として集計通知に載せる（黙って file 扱いにしない = INV-2）。
                await runPlatformBatch(items, async (it) => {
                    switch (it.kind) {
                        case 'md': return await platform.notesImportMdIntoOut?.(it.id, targetOutId, senderRef, null, null, true);
                        case 'file': return treeFileImportIntoOut(fileManager, senderRef, it.id, targetOutId);
                        case 'folder': return { ok: false, reason: 'kind_unsupported' };
                        // spec 20261208-1235 D8: キャンバス → .out の root 先頭のキャンバスのノード（md → page node と同じ）
                        case 'canvas': return treeCanvasImportIntoOut(fileManager, senderRef, it.id, targetOutId, null, null);
                        default: return assertNeverKind(it);
                    }
                }, platformBatchDeps);
            },
            // FR-MSEL-04 rev3: ツリー複数選択 → ツリー内 md item（中央帯）。md → subpage リンク / file → 📎 リンクを
            // 対象 md 末尾へ disk 直書き（FR-TF-04 と同じ契約 = 対象 md が未オープンでも届く）。
            attachTreeItemsIntoMdItemBatch: async (items: TreeBatchItem[], targetMdId: string, senderRef: NotesSender) => {
                await runPlatformBatch(items, (it) => {
                    switch (it.kind) {
                        case 'md': return treeMdLinkIntoMd(fileManager, senderRef, it.id, targetMdId);
                        case 'file': return treeFileAttachIntoMd(fileManager, senderRef, it.id, targetMdId);
                        case 'folder': return { ok: false, reason: 'kind_unsupported' };
                        // spec 20261208-1235 D8: キャンバス → 対象 md の末尾に `[[題]](x.canvas)`（treeMdLinkIntoMd と同じ — disk 直書き）
                        case 'canvas': return treeCanvasLinkIntoMd(fileManager, senderRef, it.id, targetMdId);
                        default: return assertNeverKind(it);
                    }
                }, platformBatchDeps);
            },
            // FR-TF-06a (§4f): tree file → 開いている md editor（main=currentFile / sidepanel=sidePanelFilePath）
            // 🔴 TASK-38: 委譲先の返り値を `return` する（捨てると集計通知が発火しない）。
            attachTreeFileToMdBatch: async (ids: string[], sidePanelFilePath: string | null, senderRef: NotesSender) => {
                await runPlatformBatch(ids, (id) =>
                    treeFileAttachToMdEditor(fileManager, senderRef, id, sidePanelFilePath),
                platformBatchDeps);
            },
            attachTreeFileToMd: (id: string, sidePanelFilePath: string | null | undefined, senderRef: NotesSender) => {
                treeFileAttachToMdEditor(fileManager, senderRef, id, sidePanelFilePath);
            },
            // §4-2 rev2（TASK-45 / FR-MSEL-04 rev2）: 種別混在（md + file）の**結合 batch**（md 本文）。
            // webview が seq 順に結合した 1 本の配列を受け、runPlatformBatch を **1 回**通す（件数ゲートが合計で効く）。
            // transferOne は kind で既存の単一関数へ分岐し、返り値（boolean）をそのまま返す（TASK-38 契約）。
            attachTreeItemsToMdBatch: async (items: TreeBatchItem[], sidePanelFilePath: string | null, senderRef: NotesSender) => {
                const asBlock = Array.isArray(items) && items.length > 1;   // 複数は 1 行 1 リンク
                await runPlatformBatch(items, (it) => treeItemToMdEditor(it, sidePanelFilePath, senderRef, false, asBlock), platformBatchDeps);
            },
            // FR-TF-19 (§4m): md editor drop 受け 4 経路（seam は notes-message-handler の pure-fs 関数）
            attachOutNodeFileToMd: (payload: { outFileKey: string; nodeId: string }, sidePanelFilePath: string | null, senderRef: NotesSender) => {
                attachOutNodeFileToMd(fileManager, senderRef, payload, sidePanelFilePath);
            },
            importOutPageNodeToMd: (payload: { outFileKey: string; nodeId: string; pageId: string; title?: string }, sidePanelFilePath: string | null, senderRef: NotesSender) => {
                importOutPageNodeToMd(fileManager, senderRef, payload, sidePanelFilePath);
            },
            // W8: outliner の複数選択 / bullet → md editor。既存の単一の正典を添付 1 件ずつ回す（件数ゲート + 集計通知 1 回）
            attachOutNodeAssetsToMd: async (payload: OutNodeAssetsPayload, sidePanelFilePath: string | null, senderRef: NotesSender) => {
                await attachOutNodeAssetsToMd(fileManager, senderRef, payload, sidePanelFilePath, platformBatchDeps);
            },
            attachMdFileLinkToMd: (payload: { href: string; sourceMdPath: string }, sidePanelFilePath: string | null, senderRef: NotesSender) => {
                attachMdFileLinkToMd(fileManager, senderRef, payload, sidePanelFilePath);
            },
            linkMdSubpageToMd: (payload: { href: string; sourceMdPath: string; title?: string }, sidePanelFilePath: string | null, senderRef: NotesSender) => {
                linkMdSubpageToMd(fileManager, senderRef, payload, sidePanelFilePath);
            },
            // W3: md の 📎 / subpage リンクの複数ドラッグ。受け手ごとに 1 本の message を、既存の単一経路の
            // ループ（runPlatformBatch = 件数ゲート + 集計通知 1 回）で処理する。移動 / 複製は単一経路が 1 件ごとに決める
            attachMdLinksToMdBatch: async (payload: unknown, sidePanelFilePath: string | null, senderRef: NotesSender) => {
                await attachMdLinksToMdBatch(fileManager, senderRef, payload, sidePanelFilePath, platformBatchDeps);
            },
            importMdLinksIntoOutBatch: async (payload: unknown, outFileId: string, targetNodeId: string | null, position: string | null, senderRef: NotesSender) => {
                await importMdLinksIntoOutBatch(fileManager, senderRef, payload, outFileId, targetNodeId, position, platformBatchDeps);
            },
            notesRegisterFromMdLinksBatch: async (payload: unknown, parentId: string | null, index: number, senderRef: NotesSender) => {
                await registerMdLinksToTreeBatch(fileManager, senderRef, payload, parentId, index, platformBatchDeps);
            },
            linkMdLinksIntoMdItemBatch: async (payload: unknown, targetMdId: string, senderRef: NotesSender) => {
                await linkMdLinksIntoMdItemBatch(fileManager, senderRef, payload, targetMdId, platformBatchDeps);
            },
            importMdLinksIntoOutItemBatch: async (payload: unknown, targetOutId: string, senderRef: NotesSender) => {
                await importMdLinksIntoOutItemBatch(fileManager, senderRef, payload, targetOutId, platformBatchDeps);
            },
            // FR-TF-05a (§4d): tree file → outliner の node 位置（dropFilesResult 互換 postback）
            // CAA-AC-4 mixed-drop: 何件もは 1 本の dropFilesResult（正典 importTreeItemsIntoOutBatch — 1 件ずつ同じ位置へ送ると逆順・undo が件数分）
            notesImportTreeFileAtPositionBatch: async (ids: string[], outFileId: string, targetNodeId: string | null, position: string | null, senderRef: NotesSender) => {
                await importTreeItemsIntoOutBatch(fileManager, senderRef, (ids || []).map((id) => ({ kind: 'file' as const, id: String(id) })),
                    outFileId, targetNodeId, position, platformBatchDeps);
            },
            notesImportTreeFileAtPosition: (id: string, outFileId: string, targetNodeId: string | null, position: string | null, senderRef: NotesSender) =>
                treeFileImportAtPosition(fileManager, senderRef, id, outFileId, targetNodeId, position),
            // §4-2 rev2（TASK-45 / FR-MSEL-04 rev2）: 種別混在（md + file + キャンバス）の**結合 batch**（outliner）。件数ゲートは合計で 1 回。
            // CAA-AC-4 mixed-drop: 正典 importTreeItemsIntoOutBatch — 1 回の D&D = 1 本の dropFilesResult（前は添付 = webview の dropFilesResult・
            // md / キャンバス = host が .out を書いて updateData と道が分かれ、後の updateData が先に入った添付のノードを消していた）
            notesImportTreeItemsBatch: async (items: TreeBatchItem[], outFileId: string, targetNodeId: string | null, position: string | null, senderRef: NotesSender) => {
                await importTreeItemsIntoOutBatch(fileManager, senderRef, items, outFileId, targetNodeId, position, platformBatchDeps);
            },
            // W10/W11: ツリーの clipboard → md editor / outliner / ツリーの中 / キャンバス（リンクカード）。受け手ごとに 1 本、1 件ずつは D&D と同じ関数。
            // cut = そのまま（移動）。copy = 先に Duplicate した複製を渡す（別 note・linkedfd の md へは正典が複製するので台帳を残す）。
            // .out は md / outliner に落とす意味が無いので理由付きで飛ばす（ツリーの中では動く）。集計通知は 1 回
            pasteTreeClip: async (clip: unknown, target: unknown, senderRef: NotesSender) => {
                const c = (clip || {}) as { items?: unknown; isCut?: unknown };
                const tg = (target || {}) as Record<string, unknown>;
                const items = normalizeTreeClipItems(c.items);
                const copy = !c.isCut;
                if (items.length === 0) { return; }
                if (tg.kind === 'tree') {
                    await pasteTreeClipIntoTree(fileManager, senderRef, items, copy,
                        typeof tg.parentId === 'string' ? tg.parentId : null, Number(tg.index ?? 0), platformBatchDeps);
                    return;
                }
                // spec 20261207-0011 D11 / 20261207-0012 D2: キャンバスへ = リンクカード（実体は動かさない・複製しない。cut でも）
                if (tg.kind === 'canvas') {
                    await pasteTreeClipIntoCanvas(fileManager, senderRef, items, String(tg.filePath ?? ''), platformBatchDeps);
                    return;
                }
                const sidePanelFilePath = typeof tg.sidePanelFilePath === 'string' && tg.sidePanelFilePath ? tg.sidePanelFilePath : null;
                const mdTarget = tg.kind === 'md' ? (sidePanelFilePath ?? fileManager.getCurrentFilePath() ?? '') : null;
                const outFileId = String(tg.outFileId ?? '');
                const targetNodeId = typeof tg.targetNodeId === 'string' ? tg.targetNodeId : null;
                const position = typeof tg.position === 'string' ? tg.position : null;
                if (tg.kind !== 'md' && tg.kind !== 'outliner') { return; }
                // CAA-AC-4 mixed-drop: outliner へ = D&D の batch と同じ 1 件分で、結果を 1 本の dropFilesResult に（選択順・undo 1 回 —
                // 台帳の引き直し・copy の複製と失敗時の片付けは中の pasteTreeClipIntoEditor）
                if (tg.kind === 'outliner') {
                    await pasteTreeClipIntoOut(fileManager, senderRef, items, copy, outFileId, targetNodeId, position, platformBatchDeps);
                    return;
                }
                // 台帳の引き直し・copy の複製と失敗時の片付けは pasteTreeClipIntoEditor。1 件分は D&D と同じ関数
                const asBlock = tg.kind === 'md' && items.length > 1;   // 複数は 1 行 1 リンク
                await pasteTreeClipIntoEditor(fileManager, senderRef, items, copy, mdTarget, false,
                    (item, keepSource) => treeItemToMdEditor(item, sidePanelFilePath, senderRef, keepSource, asBlock),
                    platformBatchDeps);
            },
            // W11: md の範囲選択の clipboard → ツリー（root / フォルダ / 行の後ろ）/ linkedfd（view・ツリーの linkedfd 行）
            pasteMdClip: async (mdText: string, sourceContext: unknown, isCut: boolean, target: unknown, senderRef: NotesSender) => {
                const tg = (target || {}) as Record<string, unknown>;
                if (tg.kind === 'tree') {
                    await pasteMdClipToTree(fileManager, senderRef, mdText, sourceContext, isCut,
                        typeof tg.parentId === 'string' ? tg.parentId : null, Number(tg.index ?? 0), platformBatchDeps);
                } else if (tg.kind === 'fv') {
                    const linkId = String(tg.folderLinkId ?? '');
                    await runFolderViewTransfer(senderRef, linkId, () =>
                        pasteMdClipToFolderView(fileManager, mdText, sourceContext, isCut, linkId, String(tg.dstDirRelPath ?? ''),
                            folderViewDeps, platformBatchDeps, senderRef));
                }
            },
            // W11: outliner の clipboard → ツリー（Store の nodes から登録。cut は同じ note なら移動）
            pasteOutlinerClipToTree: async (plainText: string, isCut: boolean, parentId: string | null, index: number, senderRef: NotesSender) => {
                await pasteOutlinerClipToTree(fileManager, senderRef, plainText, isCut, parentId, index, platformBatchDeps);
            },
            // W12: linkedfd → 別の linkedfd（常に複製。フォルダも中身の実件数で件数ゲート）
            folderViewCopyAcrossLinks: async (srcLinkId: string, relPaths: string[], dstLinkId: string, dstDirRelPath: string, senderRef: NotesSender) => {
                await runFolderViewTransfer(senderRef, dstLinkId, () =>
                    folderViewCopyAcrossLinks(fileManager, srcLinkId, relPaths, dstLinkId, dstDirRelPath, folderMoveDeps, senderRef));
            },
            // FR-TF-05b (§4e): outliner の file 添付 node → tree（所有移し替え）
            notesRegisterFileFromOutNode: (payload: { outFileKey: string; nodeId: string }, parentId: string | null, index: number, senderRef: NotesSender) => {
                treeFileRegisterFromOutNode(fileManager, senderRef, payload, parentId, index);
            },
            // FR-SND-03 (§6-2): outliner の選択 node → linkedfd（Export folder と**同一経路**）。
            // 宛先だけ folder link root に固定し、レイアウト / 名前 / 資産コピー / uniquify / 上限 modal は
            // FR-EXF-02/03/04 の既存実装をそのまま使う（二重実装しない）。
            sendNodesToFolderLink: async (tree: ExportNode[], folderLinkId: string, _senderRef: NotesSender) => {
                const currentOutFilePath = fileManager.getCurrentFilePath();
                if (!currentOutFilePath || !currentOutFilePath.endsWith('.out')) { return; }
                const root = fileManager.resolveFolderRoot(folderLinkId);
                if (!root) {
                    vscode.window.showErrorMessage(t('folderLinkBroken') || 'Linked folder not found. Re-link it first.');
                    return;
                }
                const outcome = await runSendNodesToFolderLink({
                    tree,
                    srcOutDir: path.dirname(currentOutFilePath),
                    srcPagesDir: fileManager.getPagesDirPath(),
                    srcFileDir: fileManager.getOutlinerFileDirPath(),
                    srcImageDir: fileManager.getOutlinerImageDirPath(),
                    guard: (destPath: string) => fileManager.guardFolderSelection(destPath),
                    destRoot: root,
                });
                // NFR-I18N-01 / NFR-MSEL-03: 完了通知は 1 回だけ（アイテム毎に出さない）
                if (outcome.status === 'exported') {
                    vscode.window.showInformationMessage(
                        t('sendToLinkedfdDone')
                            .replace('{count}', String(outcome.files))
                            .replace('{name}', () => path.basename(root))
                            .replace('{skipped}', String(outcome.skipped)));
                }
            },
            // FR-SND-01 (§6-1): linkedfd の選択（ファイル / フォルダ）→ Outliner root 先頭へ送る。
            // closure 抑止・随伴転送・件数ゲートは Import folder と**同一経路**（runSendToOutliner が
            // 内部で runFolderImport を呼ぶ）。webview へは importFolderResult と同形の payload を返す。
            sendFolderViewToOutliner: async (folderLinkId: string, relPaths: string[], senderRef: NotesSender, outFileId?: string | null, targetNodeId?: string | null, position?: string | null) => {
                // FR-SND-02 rev2（2026-09-04 手動テスト (2)）: 送り先はサブメニューで選んだ `.out`（ツリー item id）。
                // 未指定（旧 webview / 後方互換）は従来どおりメインペインの `.out`。
                // FR-SND-01 段 0（TASK-46）: `.out` が無いときは**無反応にしない** — 通知 1 回・取り込み 0
                //（判定は vscode 非依存 helper。初版の無通知 early return は「壊れている」に見えた）
                const chosen = outFileId ? fileManager.getFilePathById(outFileId) : null;
                const target = resolveSendToOutlinerTarget(
                    chosen && fs.existsSync(chosen) ? chosen : (outFileId ? null : fileManager.getCurrentFilePath()));
                if (!target.ok) {
                    vscode.window.showWarningMessage(t('sendToOutlinerNoOutline'));
                    return;
                }
                const currentOutFilePath = target.outPath;
                const root = fileManager.resolveFolderRoot(folderLinkId);
                if (!root) {
                    vscode.window.showErrorMessage(t('folderLinkBroken') || 'Linked folder not found. Re-link it first.');
                    return;
                }
                // linkedfd root 配下に clamp（relPath は webview 由来なので必ず検証する）
                const roots: string[] = [];
                for (const rel of relPaths) {
                    const abs = safeResolveUnderFolderRoot(root, rel);
                    if (abs && fs.existsSync(abs)) { roots.push(abs); }
                }
                if (roots.length === 0) { return; }
                // page dir は対象 .out の正典解決（notesImportMdIntoOut と同じ resolvePagesDir。flat note = note 直下）
                let targetOutData: Record<string, unknown> | null = null;
                let pageDir = fileManager.getPagesDirPath();
                try {
                    targetOutData = JSON.parse(fs.readFileSync(currentOutFilePath, 'utf8'));
                    pageDir = resolvePagesDir(currentOutFilePath, fileManager.getMainFolderPath(), {
                        pageDir: targetOutData?.pageDir as string | undefined,
                        imageDir: targetOutData?.imageDir as string | undefined,
                        fileDir: targetOutData?.fileDir as string | undefined,
                    });
                } catch { targetOutData = null; }
                const outcome = await runSendToOutlinerWithDialogs({
                    pageDir,
                    imageDir: fileManager.getOutlinerImageDirPath(),
                    fileDir: fileManager.getOutlinerFileDirPath(),
                    outDir: path.dirname(currentOutFilePath),
                }, roots);
                if (outcome.status !== 'imported') { return; }
                if (position && fileManager.getCurrentFilePath() === currentOutFilePath) {
                    // 2026-09-05 R28: outliner 面への直接 drop = drop 位置へ（importFolderResult + position。FR-DFI-01 と同じ受け口）
                    senderRef.postMessage({
                        type: 'importFolderResult',
                        targetNodeId: targetNodeId ?? null,
                        position,
                        entries: outcome.entries,
                        skipped: outcome.skipped,
                    });
                } else if (fileManager.getCurrentFilePath() === currentOutFilePath || !targetOutData) {
                    // 開いている .out = webview の model に積む（undo snapshot 1 回・従来経路）
                    senderRef.postMessage({
                        type: 'sendToOutlinerResult',
                        entries: outcome.entries,
                        skipped: outcome.skipped,
                    });
                } else {
                    // 開いていない .out = host が JSON を直接更新（notesImportMdIntoOut / treeFileImportIntoOut と同じ契約）
                    prependImportEntriesToOutData(targetOutData as any, outcome.entries);
                    fs.writeFileSync(currentOutFilePath, JSON.stringify(targetOutData, null, 2), 'utf8');
                }
                // NFR-I18N-01 / NFR-MSEL-03: 完了通知は 1 回だけ
                vscode.window.showInformationMessage(
                    t('sendToOutlinerDone')
                        .replace('{count}', String(outcome.entries.length))
                        .replace('{skipped}', String(outcome.skipped)));
            },
            // 2026-09-05 R24: linkedfd の entry（file）→ tree の md 行 = 対象 md へ移す（disk 直書き）
            folderViewMoveIntoMdItem: async (folderLinkId: string, relPaths: string[], targetMdId: string, senderRef: NotesSender) => {
                const targetMdPath = fileManager.getFilePathById(targetMdId);
                if (!targetMdPath || !targetMdPath.endsWith('.md') || !fs.existsSync(targetMdPath)) return;
                // W7: md 本文宛てと同じ batch（件数ゲート + 集計通知 1 回）を通す。以前は for で回すだけでゲートが無かった
                // フォルダは webview が除外済み（ファイルだけ）なので文言は batchTransfer*（platformBatchDeps — folderViewMoveBatch と同じ理由）
                await folderViewMoveIntoMdBatch(fileManager, folderLinkId, relPaths, targetMdPath, platformBatchDeps, senderRef, { writeToDisk: true });
            },
            // 2026-09-05 R25/R26: outliner node（複数可）→ linkedfd（tree の行 = root / 面 = drop 先 dir）。「linkedfd に送る」と同一経路
            sendOutNodesToFolderLinkFromDrop: async (payload: { outFileKey: string; nodeId: string; nodeIds?: string[]; clip?: { isCut?: boolean; plainText?: string } }, folderLinkId: string, dstDirRelPath: string, senderRef: NotesSender) => {
                if (!payload || !payload.outFileKey || !payload.nodeId) return;
                // 🔴 TASK-27 (SEC-1 / NFR-CBD-04 / ADRL-0121): **clipboard 由来のパスを信じない**。
                // 旧実装は `endsWith('.out') && fs.existsSync(...)` だけで実在する任意の絶対 `.out` を
                // 受理していた。G の trigger は `text/html`（あらゆるアプリが populate する汎用 MIME）なので、
                // 外部由来の HTML に偽の `sourceOutFileKey` を仕込めば任意の `.out` を読ませられた。
                // コピー元の真実は `OutlinerClipboardStore` の `sourceOutDir`（copy ごとに extension が記録）。
                // 検査は**この sink 1 箇所だけ**に置く（呼び出し元は G 分岐と既存 D&D の 2 つ = 両方守られる）。
                // 受理できないときは **silent no-op**（既存 cross 経路 4 本の `if (!clipData) break;` と同型）。
                // ADRL-0121 rev2: 信頼源は「store に記録した正確な .out」∪「この面が現在開いている .out」の 2 つだけ。
                // rev1 は workspace 中の全 .out（openOutPaths）も信頼源にしていたが、偽造 clipboard にとっても
                // 有効な受理条件になり SEC-1 の脅威モデルを再拡大していた（reviewer iter3 SEC-7）。
                // D&D は payload が currentOutFileKey なので fileManager.getCurrentFilePath() で足りる。
                const outPath = resolveTrustedOutPath(payload.outFileKey, fileManager);
                if (!outPath || !fs.existsSync(outPath)) return;
                const root = fileManager.resolveFolderRoot(folderLinkId);
                if (!root) {
                    vscode.window.showErrorMessage(t('folderLinkBroken') || 'Linked folder not found. Re-link it first.');
                    return;
                }
                const dest = dstDirRelPath ? safeResolveUnderFolderRoot(root, dstDirRelPath) : root;
                if (!dest || !fs.existsSync(dest) || !fs.statSync(dest).isDirectory()) return;
                // CAA-AC-4 flush: 読むだけの道も保存待ちを先に disk へ（直前に変えたノードを古い中身で書き出さない）
                const outData = readOutForRewrite(fileManager, outPath);
                const ids = Array.isArray(payload.nodeIds) && payload.nodeIds.length > 0 ? payload.nodeIds : [payload.nodeId];
                // W9: outliner の cut を貼ったときは node が .out から消えている（単一 cut は空）ので、
                // Store が持つ cut の nodes から書き出す（境界をまたぐので常に複製。元の実体はそのまま）
                const cutNodes = cutClipNodesForOut(payload, outPath);
                const tree = cutNodes ? buildExportNodesFromClipNodes(cutNodes) : buildExportNodesFromOutData(outData, ids);
                if (tree.length === 0) return;
                const outcome = await runSendNodesToFolderLink({
                    tree,
                    // ADRL-0121: 兄弟 4 本（copyImagesCross / handleFileAssetCross 等）と同じく
                    // store の sourceOutDir を単一真実にする（clipboard 由来のパスから再導出しない）
                    srcOutDir: trustedSrcOutDir(outPath),
                    srcPagesDir: fileManager.getPagesDirPath(),
                    srcFileDir: fileManager.getOutlinerFileDirPath(),
                    srcImageDir: fileManager.getOutlinerImageDirPath(),
                    guard: (destPath: string) => fileManager.guardFolderSelection(destPath),
                    destRoot: dest,
                });
                if (outcome.status === 'exported') {
                    sendFolderViewList(fileManager, folderLinkId, dstDirRelPath || '', senderRef);
                    vscode.window.showInformationMessage(
                        t('sendToLinkedfdDone')
                            .replace('{count}', String(outcome.files))
                            .replace('{name}', () => path.basename(root))
                            .replace('{skipped}', String(outcome.skipped)));
                }
            },
            // 2026-09-05 R27: 外部フォルダ（Finder）→ note tree
            notesRegisterExternalFolder: (payload: DroppedFolderPayload, parentId: string | null, index: number, senderRef: NotesSender) => {
                // 裁定 R37: 上限超過（2000 件 / 深さ 20）は 0 件で中断 → 黙って何も起きないに見せず警告 1 回
                const outcome: { limit?: 'too_many' | 'too_deep' } = {};
                registerExternalDroppedFolder(fileManager, payload, parentId, index, senderRef, outcome);
                if (outcome.limit) { vscode.window.showWarningMessage(t('importFolderTooMany')); }
            },
            // FR-NDA-02 (§2-4): outliner node の添付集合 → tree（page / file / 直付き画像を一括）
            notesRegisterNodeAssets: (payload: OutNodeAssetsPayload, parentId: string | null, index: number, senderRef: NotesSender) => {
                treeNodeAssetsRegister(fileManager, senderRef, payload, parentId, index);
            },
            // FR-TF-06b (§4g): md editor 内 📎 file リンク → tree（元 md から removeFileLink）
            notesRegisterFileFromMdLink: (payload: { href: string; sourceMdPath: string }, parentId: string | null, index: number, senderRef: NotesSender) => {
                treeFileRegisterFromMdLink(fileManager, senderRef, payload, parentId, index);
            },
            // FR-TF-10 menu（§7）: Reveal in Finder
            // tree の md / .out item も同じ経路（id → 実体パスは host が structure から引く。webview の path は使わない）。
            // folder link は専用の revealFolderLink があり、getFilePathById も '' を返すのでここでは扱わない
            revealTreeFileInOS: async (id: string, _senderRef: NotesSender) => {
                const treeItem = fileManager.getStructure().items[id];
                const p = (treeItem && treeItem.type === 'file') ? (fileManager.getFilePathById(id) || null) : null;
                if (!p || !fs.existsSync(p)) {
                    vscode.window.showErrorMessage(t('fileNotFound'));
                    return;
                }
                await vscode.commands.executeCommand('revealFileInOS', vscode.Uri.file(p));
            },
            // FR-TF-10 menu（§7）: Copy Path（絶対パスを OS clipboard へ。host→webview 応答方向なので NFR-TF-02 非抵触）
            copyTreeFilePath: async (id: string, _senderRef: NotesSender) => {
                const p = fileManager.getTreeFilePath(id);
                if (!p) {
                    vscode.window.showWarningMessage(t('fileNotFoundOrUnsafe'));
                    return;
                }
                await vscode.env.clipboard.writeText(p);
            },
            // FR-TF-10 menu（§7）: Delete（実体 useTrash 削除 + structure 除去。既存 deleteFile には流さない）
            deleteTreeFile: async (id: string, senderRef: NotesSender) => {
                const title = fileManager.getStructure().items[id]?.title || id;
                await fileManager.deleteTreeFile(id);
                // spec 20261207-1323 D6: ゴミ箱へ移せなかった（項目が台帳に残った）なら、消していないことを知らせる
                if (fileManager.getStructure().items[id]) {
                    vscode.window.showErrorMessage(t('deleteSubjectKept').replace('{name}', () => title));
                }
                senderRef.postMessage({
                    type: 'notesFileListChanged',
                    fileList: fileManager.listFiles(),
                    structure: fileManager.getStructureForWebview(),
                    currentFile: fileManager.getCurrentFilePath(),
                });
            },
            // FR-TF-01 (§4a): 外部 D&D の明示通知（50MB 超 skip 等）
            notifyError: (message: string) => {
                if (message) { vscode.window.showErrorMessage(message); }
            },
            // ── FR-FLV: folder link CRUD（bridge 台帳 #1-5。ロジック本体 = notes-message-handler の
            //    folderLink* export 関数。VS Code 依存は folderLinkDeps で注入） ──
            addFolderLink: async (senderRef: NotesSender, parentId?: string | null) => {
                await folderLinkAdd(fileManager, folderLinkDeps, senderRef, parentId);
            },
            // FR-FTM-03 (sprint 20260818-183407): tree item（out/md/file）の Duplicate（実体複製 = DuplicationCore）
            duplicateTreeItem: (itemId: string, senderRef: NotesSender) => {
                // eslint-disable-next-line @typescript-eslint/no-var-requires
                const { duplicateTreeItemCore } = require('./shared/notes-message-handler');
                const ok = duplicateTreeItemCore(fileManager, itemId, senderRef);
                if (!ok) {
                    vscode.window.showWarningMessage(t('fileNotFoundOrUnsafe'));
                }
            },
            // FR-FTM-01 (sprint 20260818-183407): +file ボタン — showOpenDialog（複数・全拡張子）→
            // registerExternalDroppedUris と同じ振り分け（.md = md item / 他 = file item）。
            // host fs 直読み = 50MB cap なし（FR-TF-17 と同一裁定）。キャンセル = 副作用ゼロ。
            addTreeFilesViaDialog: async (senderRef: NotesSender) => {
                const fileUris = await vscode.window.showOpenDialog({
                    canSelectMany: true,
                    canSelectFiles: true,
                    canSelectFolders: false,
                });
                if (!fileUris || fileUris.length === 0) { return; }
                // eslint-disable-next-line @typescript-eslint/no-var-requires
                const { addTreeFilesFromPaths } = require('./shared/notes-message-handler');
                addTreeFilesFromPaths(fileManager, fileUris.map((u) => u.fsPath), senderRef);
            },
            relinkFolderLink: async (id: string, senderRef: NotesSender) => {
                await folderLinkRelink(fileManager, id, folderLinkDeps, senderRef);
            },
            removeFolderLink: (id: string, senderRef: NotesSender) => {
                folderLinkRemove(fileManager, id, senderRef);
            },
            renameFolderLink: async (id: string, senderRef: NotesSender) => {
                await folderLinkRename(fileManager, id, folderLinkDeps, senderRef);
            },
            revealFolderLink: (id: string) => {
                folderLinkReveal(fileManager, id, folderLinkDeps);
            },
            copyFolderLinkPath: (id: string) => {
                folderLinkCopyPath(fileManager, id, folderLinkDeps);
            },
            // ── FR-FLV: folder view fs 操作（bridge 台帳 #6-12。VS Code 依存は folderViewDeps 注入） ──
            folderViewList: async (id: string, relPath: string, senderRef: NotesSender) => {
                await folderViewList(fileManager, id, relPath, senderRef);
                // fv 表示（root list）を監視開始の契機にする（FR-FLV-33。root 解決失敗 = broken は張らない）
                if (relPath === '') {
                    const fvRoot = fileManager.resolveFolderRoot(id);
                    if (fvRoot) { fvAutoReload.ensure(id, fvRoot); }
                }
            },
            folderViewSearch: async (id: string, query: string, senderRef: NotesSender) => {
                await folderViewSearch(fileManager, id, query, senderRef);
            },
            folderViewOpen: async (id: string, relPath: string) => {
                await folderViewOpen(fileManager, id, relPath, folderViewDeps);
            },
            folderViewToggleHidden: async (id: string, senderRef: NotesSender) => {
                await folderViewToggleHidden(fileManager, id, senderRef);
            },
            folderViewClosed: (id: string) => {
                fvAutoReload.close(id);
            },
            folderViewCreate: async (id: string, parentRelPath: string, kind: string, senderRef: NotesSender) => {
                await folderViewCreate(fileManager, id, parentRelPath, kind === 'folder' ? 'folder' : 'md', folderViewDeps, senderRef);
            },
            folderViewRename: async (id: string, relPath: string, newName: string, senderRef: NotesSender) => {
                await folderViewRename(fileManager, id, relPath, newName, folderViewDeps, senderRef);
            },
            folderViewStateSave: async (id: string, expanded: string[], senderRef: NotesSender) => {
                await folderViewStateSave(fileManager, id, expanded, folderViewDeps, senderRef);
            },
            folderViewDelete: async (id: string, relPath: string, senderRef: NotesSender) => {
                await folderViewDelete(fileManager, id, relPath, folderViewDeps, senderRef);
            },
            folderViewDuplicate: async (id: string, relPath: string, senderRef: NotesSender) => {
                await folderViewDuplicate(fileManager, id, relPath, folderViewDeps, senderRef);
            },
            folderViewMove: async (id: string, srcRelPath: string, dstDirRelPath: string, senderRef: NotesSender, mode?: 'move' | 'copy') => {
                await runFolderViewTransfer(senderRef, id, () =>   // FR-FVT-01: 結末によらず完了通知 1 回
                    folderViewMove(fileManager, id, srcRelPath, dstDirRelPath, folderViewDeps, senderRef, folderMoveDeps, mode || 'move')); // ADRL-0102: md 分岐は随伴転送（FR-FLV-34 の deleteFile フォールバック込み）/ ADRL-0120: mode
            },
            // FR-FMV-01/03 / FR-CBD-07: linkedfd 内の一括移動 / 一括複製（件数ゲート + 集計通知 1 回は runBatchTransfer 経由）
            // 🔴 TASK-19 (SEC-3): batch deps は **`platformBatchDeps`**（`batchTransfer*` 文言）を渡す。
            // この経路は「同一 linkedfd 内で完結する move / copy」でフォルダ走査も階層深度も無いため、
            // `folderMoveDeps` の Import 文言（"Import {count} items from this folder?" / "20 levels deep"）は
            // 事実に反する（`platformBatchDeps` の定義コメントが同じ理由を既に書いている）。
            // linkedfd 側の fs 移動・複製は undo を持たないので、この modal が唯一の informed consent ゲート。
            // 閾値定数は `checkBatchLimit` 経由で共有のまま（第 3 の上限実装を書かない）。
            folderViewMoveBatch: async (id: string, srcRelPaths: string[], dstDirRelPath: string, mode: 'move' | 'copy', senderRef: NotesSender) => {
                await runFolderViewTransfer(senderRef, id, () =>   // FR-FVT-01: verdict 非 ok（件数ゲート拒否）でも完了通知 1 回
                    folderViewMoveBatch(fileManager, id, srcRelPaths, dstDirRelPath, mode, folderViewDeps, senderRef, platformBatchDeps));
            },
            folderViewRevealEntry: (id: string, relPath: string) => {
                folderViewRevealEntry(fileManager, id, relPath, folderViewDeps);
            },
            folderViewCopyEntryPath: (id: string, relPath: string) => {
                folderViewCopyEntryPath(fileManager, id, relPath, folderViewDeps);
            },
            // ── FR-FLV: 面間 D&D（bridge 台帳 #13-16） ──
            folderViewMoveIn: async (id: string, dstDirRelPath: string, srcKind: TreeBatchKind, srcItemId: string, senderRef: NotesSender) => {
                await folderViewMoveIn(fileManager, id, dstDirRelPath, srcKind, srcItemId, folderMoveDeps, senderRef);
            },
            // FR-MSEL-02 / NFR-MSEL-02 (§4-3b / TASK-29): 複数選択は batch 経路（件数ゲート + 集計通知 1 回）
            folderViewMoveToTreeBatch: async (id: string, items: { folderLinkId?: string; relPath: string }[], parentId: string | null, index: number, senderRef: NotesSender) => {
                await folderViewMoveToTreeBatch(fileManager, id, items, parentId, index, folderMoveDeps, senderRef);
            },
            // FR-MSEL-04 / NFR-MSEL-02 (§4-3b / TASK-29)
            folderViewMoveInBatch: async (id: string, dstDirRelPath: string, items: { srcKind: TreeBatchKind; srcItemId: string }[], senderRef: NotesSender) => {
                await folderViewMoveInBatch(fileManager, id, dstDirRelPath, items, folderMoveDeps, senderRef);
            },
            folderViewMoveToTree: async (id: string, relPath: string, parentId: string | null, index: number, senderRef: NotesSender) => {
                await folderViewMoveToTree(fileManager, id, relPath, parentId, index, folderMoveDeps, senderRef);
            },
            folderViewMoveIntoMd: async (id: string, relPath: string, targetMdPath: string, senderRef: NotesSender) => {
                await folderViewMoveIntoMd(fileManager, id, relPath, targetMdPath, folderMoveDeps, senderRef);
            },
            // W7: linkedfd の複数選択 → md 本文（main / sidepanel とも targetMdPath で宛先を一意化）
            folderViewMoveIntoMdBatch: async (id: string, relPaths: string[], targetMdPath: string, senderRef: NotesSender, mode?: 'move' | 'copy') => {
                await folderViewMoveIntoMdBatch(fileManager, id, relPaths, targetMdPath, platformBatchDeps, senderRef,
                    mode === 'copy' ? { mode: 'copy' } : undefined);
            },
            folderViewMoveFromMd: async (id: string, dstDirRelPath: string, payload: { href: string; sourceMdPath: string; isSubpage?: boolean }, senderRef: NotesSender) => {
                await folderViewMoveFromMd(fileManager, id, dstDirRelPath, payload, folderMoveDeps, senderRef);
            },
            // W3: md リンクの複数ドラッグ → linkedfd（フォルダは来ないので文言は batchTransfer* = platformBatchDeps）
            folderViewMoveFromMdBatch: async (id: string, dstDirRelPath: string, payload: unknown, senderRef: NotesSender) => {
                await folderViewMoveFromMdBatch(fileManager, id, dstDirRelPath, payload, platformBatchDeps, senderRef);
            },

            // md editor 内 subpage リンク → Notes ツリー D&D（実処理 = registerSubpageFromMdCore、
            // sprint 20260819-210558 TASK-01 で兄弟正典に合流）。
            //   同一 note（mainFolder 直下 flat）→ 既存ファイルをそのまま登録（コピー・リネームなし）
            //   別 note（source note 境界内）→ mainFolder 直下へ複製登録（元ファイルは不変）
            //   note 外・絶対パス抜け → safeResolveUnderDir clamp で拒否（登録も fs 書込もしない）
            // 登録成功後、元 md のアンカー除去 = removeMdAnchorFromFile（fs 正典）+ removeSubpageLink
            // エコーの 2 段（「所有」がツリーへ移る = 中途半端な二重参照を残さない）。
            notesRegisterSubpageFromMd: (payload: { href: string; sourceMdPath: string; title?: string }, parentId: string | null, index: number, senderRef: NotesSender) => {
                registerSubpageFromMdCore(fileManager, payload, parentId, index, senderRef);
            },

            // FR-T01 (sprint 20260805-124854): Finder / VS Code Explorer から .md をツリーに D&D。
            // FR-TF-01 (§4a): 同経路で非 md ファイル（kind:'file'）も受理。webview が
            // md → readAsText（content）/ その他 → readAsArrayBuffer（bytes base64）で読む。
            // md は各々新 id で mainFolder 直下（flat）へ複製登録（title は H1 / stem）。
            // file は bytes を files/ に byte 一致で保存（50MB 超は per-file skip + 明示通知）。
            // 元ファイルは OS 側なので不変。挿入位置は index から登録済み件数ぶんずらす。
            notesRegisterExternalMd: (
                items: { kind: string; name: string; content?: string; bytes?: string }[],
                parentId: string | null,
                index: number,
                senderRef: NotesSender
            ) => {
                try {
                    if (!Array.isArray(items) || items.length === 0) return;
                    let registered = 0;
                    for (let i = 0; i < items.length; i++) {
                        const item = items[i];
                        if (!item) continue;
                        if (item.kind === 'md') {
                            const content = typeof item.content === 'string' ? item.content : '';
                            const title = resolveSubpageTitle(content, item.name || 'untitled.md');
                            fileManager.registerMarkdownFile(content, title, parentId, index + registered);
                            registered++;
                        } else if (item.kind === 'file') {
                            const fid = registerExternalDroppedFileItem(
                                fileManager,
                                item,
                                parentId,
                                index + registered,
                                (name: string) => vscode.window.showWarningMessage(`${t('dropFileTooLarge')}: ${name}`)
                            );
                            if (fid) registered++;
                        }
                    }
                    if (registered === 0) return;
                    senderRef.postMessage({
                        type: 'notesFileListChanged',
                        fileList: fileManager.listFiles(),
                        structure: fileManager.getStructureForWebview(),
                        currentFile: fileManager.getCurrentFilePath(),
                    });
                } catch (e) {
                    console.error('[Notes] notesRegisterExternalMd error:', e);
                }
            },

            // FR-TF-17 (§4k): VS Code Explorer uri-list drop。webview は URI を送るだけで
            // host が fs 直読み → md/file 振り分け登録（50MB cap なし = ADRL-C Decision 2）。
            notesRegisterExternalUris: (
                uris: string[],
                parentId: string | null,
                index: number,
                senderRef: NotesSender
            ) => {
                try {
                    const r = registerExternalDroppedUris(fileManager, uris, parentId, index, senderRef);
                    if (r.failed.length > 0) {
                        // TASK-10: silent skip 撤廃 — 失敗ファイルと理由（not-found は解決後パス込み）を明示
                        vscode.window.showErrorMessage(
                            (t('notesExternalDropFailed') || 'Could not add: ') + r.failed.join(' / '));
                    }
                } catch (e) {
                    console.error('[Notes] notesRegisterExternalUris error:', e);
                }
            },

            // v0.207.77 (D&D Feature B): outliner page-node を Notes panel にドロップ →
            // 当該 page の .md を _notes_md/<newId>.md (v0.207.82: フラット) に複製し、独立 .md として構造へ登録
            notesImportOutPageNodeAsMd: async (
                payload: { outFileKey: string; nodeId: string; pageId: string; title: string },
                parentId: string | null,
                index: number,
                senderRef: NotesSender
            ) => {
                try {
                    if (!payload || !payload.outFileKey || !payload.pageId) return;
                    const srcOutPath = payload.outFileKey;
                    // fs 部分（pageDir 解決 → H1 でタイトル → ツリー登録 → 元 node を空にする）は
                    // 正典 notes-ops-core.importOutPageNodeAsMdCore（MCP の page-to-md と同じ関数。spec 20261027-1700 D1）。
                    // 元 node を空にするのは開いている .out のときだけ。従来と同じ条件。disk が最新なのは 2 段の flush:
                    // webview の未送信の編集は bridge.notesImportOutPageNodeAsMd が flushOutlinerSync で先に送り、host の保存待ちは
                    // 正典の中の readOutForRewrite が読む前に書き出す（CAA-AC-4 flush — bridge だけでは host の 1 秒の待ちの中の古い disk を読む）
                    const r = importOutPageNodeAsMdCore(fileManager, payload, parentId, index, {
                        clearSourceNode: srcOutPath === fileManager.getCurrentFilePath(),
                    });
                    if (!r) return;
                    if (r.clearedOutData) {
                        fileManager.openFile(srcOutPath); // bump fileChangeId + sync lastJsonString
                        senderRef.postMessage({
                            type: 'updateData',
                            kind: 'out',
                            data: r.clearedOutData,
                            fileChangeId: fileManager.getFileChangeId(),
                            outFileKey: srcOutPath,
                        });
                    }

                    // 6. webview に最新 fileList + structure を broadcast
                    senderRef.postMessage({
                        type: 'notesFileListChanged',
                        fileList: fileManager.listFiles(),
                        structure: fileManager.getStructureForWebview(),
                        currentFile: fileManager.getCurrentFilePath(),
                    });
                } catch (e) {
                    console.error('[Notes] notesImportOutPageNodeAsMd error:', e);
                    vscode.window.showErrorMessage('Failed to import outliner page into notes');
                }
            },

            // node-move-to-other-outliner: outliner node（サブツリー）を右パネルの別 .out に move（root 先頭挿入）
            // 2026-09-04（rc.7 手動テスト）: note tree の `.out` / md item を drop 先にする新経路 4 本
            notesLinkMdIntoMd: (dragItemId: string, targetMdId: string, senderRef: NotesSender) => {
                treeMdLinkIntoMd(fileManager, senderRef, dragItemId, targetMdId);
            },
            notesAttachOutNodeAssetsToMdItem: (payload: OutNodeAssetsPayload, targetMdId: string, senderRef: NotesSender) => {
                outNodeAssetsAttachToMdItem(fileManager, senderRef, payload, targetMdId);
            },
            notesImportMdLinkIntoOutItem: (payload: { href: string; sourceMdPath: string; title?: string }, kind: 'subpage' | 'file', targetOutId: string, senderRef: NotesSender) => {
                if (kind === 'subpage') {
                    importMdSubpageIntoOut(fileManager, senderRef, payload, targetOutId, null, null);   // 既存の disk 直書き経路（root 先頭）
                } else {
                    importMdFileLinkIntoOutFile(fileManager, senderRef, payload, targetOutId);
                }
            },
            notesLinkMdLinkIntoMdItem: (payload: { href: string; sourceMdPath: string; title?: string }, kind: 'subpage' | 'file', targetMdId: string, senderRef: NotesSender) => {
                linkMdLinkIntoMdItem(fileManager, senderRef, payload, kind, targetMdId);
            },
            notesMoveOutNodeSubtreeIntoOut: async (
                payload: { outFileKey: string; nodeId: string; nodeIds?: string[] },
                targetOutFilePath: string,
                senderRef: NotesSender
            ) => {
                try {
                    if (!payload || !payload.outFileKey || !payload.nodeId || !targetOutFilePath) return;
                    const srcOutPath = payload.outFileKey;
                    // 2026-09-04: 複数選択（nodeIds = 選択集合の root・表示順）。無ければ従来の 1 node
                    const moveIds = Array.isArray(payload.nodeIds) && payload.nodeIds.length > 0 ? payload.nodeIds : [payload.nodeId];

                    // fs 部分（両 .out 読込 → asset dir 共有の安全ガード → サブツリー転記 → 両 .out 保存）は
                    // 正典 notes-ops-core.moveOutNodesIntoOtherOutCore（MCP の別 .out への move と同じ関数。spec 20261027-1700 D1）。
                    // CAA-AC-4 flush: 正典はパスで読むので、開いている .out の保存待ちを先に disk へ（readOutForRewrite と同じ flush）
                    fileManager.flushSave();
                    const r = moveOutNodesIntoOtherOutCore(srcOutPath, targetOutFilePath, moveIds);
                    if (r.status === 'dirs-differ') {
                        // HIGH-2 安全ガード: dir が食い違う（legacy per-id .out 混在等）と参照引き継ぎが成立しない
                        vscode.window.showWarningMessage(
                            'Cannot move node: the source and target outliners use different asset folders (legacy layout). This move is not supported yet.'
                        );
                        return;
                    }
                    if (r.status !== 'moved') return;
                    const { srcData, targetData } = r;

                    // 4. currentFile 側は webview に即時反映（bump fileChangeId + updateData）
                    const currentPath = fileManager.getCurrentFilePath();
                    if (currentPath === srcOutPath) {
                        fileManager.openFile(srcOutPath);
                        senderRef.postMessage({
                            type: 'updateData', kind: 'out', data: srcData,
                            fileChangeId: fileManager.getFileChangeId(), outFileKey: srcOutPath,
                        });
                    } else if (currentPath === targetOutFilePath) {
                        fileManager.openFile(targetOutFilePath);
                        senderRef.postMessage({
                            type: 'updateData', kind: 'out', data: targetData,
                            fileChangeId: fileManager.getFileChangeId(), outFileKey: targetOutFilePath,
                        });
                    }

                    // 5. fileList/structure を broadcast（.out の内容変化 = ページ数等が変わりうる）
                    senderRef.postMessage({
                        type: 'notesFileListChanged',
                        fileList: fileManager.listFiles(),
                        structure: fileManager.getStructureForWebview(),
                        currentFile: fileManager.getCurrentFilePath(),
                    });
                } catch (e) {
                    console.error('[Notes] notesMoveOutNodeSubtreeIntoOut error:', e);
                    vscode.window.showErrorMessage('Failed to move node to another outliner');
                }
            },
        };

        // --- パネル固有の disposables ---
        const disposables: vscode.Disposable[] = [];
        // W9 / W11: Store の cut が md・ツリーへの移動で消費されたら、この panel の outliner の cut も解く
        //（解かないと outliner へ戻って貼ったとき、md・ツリーが持った page / 添付を指す node を cut のまま復元する）
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        disposables.push(require('./shared/outliner-clipboard-store').OutlinerClipboardStore.onCutConsumed((plainText: string) => {
            panel.webview.postMessage({ type: 'outlinerCutConsumed', plainText });
        }));

        // spec 20261207-1323-cleanup-reference-safety D6: Clean Unused Files の前に、この panel の保存待ちの編集を disk へ書き出す。
        // webview に debounce 中の編集を送らせ（notesFlushPendingSaves → 返事 notesPendingSavesFlushed）、返事より前に届いた message の
        // 処理（md の TextDocument 保存・canvas の保存など）が終わるのを待ってから、host の debounce（fileManager.flushSave）も書き出す。
        // 返事が来なければ待ちすぎない（FLUSH_ACK_TIMEOUT_MS）。移行の画面の panel は編集できないので host の分だけ
        const inflight = new Set<Promise<void>>();
        const flushWaiters = new Map<string, () => void>();
        let flushSeq = 0;
        const flushPendingSaves = async (): Promise<void> => {
            if (!needsMigration) {
                const requestId = `flush-${Date.now()}-${++flushSeq}`;
                const acked = new Promise<void>((resolve) => {
                    const timer = setTimeout(() => { flushWaiters.delete(requestId); resolve(); }, FLUSH_ACK_TIMEOUT_MS);
                    flushWaiters.set(requestId, () => { clearTimeout(timer); flushWaiters.delete(requestId); resolve(); });
                });
                try { await panel.webview.postMessage({ type: 'notesFlushPendingSaves', requestId }); } catch { /* 閉じた panel */ }
                await acked;
                // 返事より前に届いた message の処理を待つ（上限つき — 止まった処理を待ち続けない）
                let inflightTimer: NodeJS.Timeout | undefined;
                await Promise.race([
                    Promise.allSettled(Array.from(inflight)),
                    new Promise<void>((resolve) => { inflightTimer = setTimeout(resolve, FLUSH_INFLIGHT_TIMEOUT_MS); }),
                ]);
                if (inflightTimer) { clearTimeout(inflightTimer); }
            }
            fileManager.flushSave();
        };
        const flushEntry = this.openPanels.get(folderPath);
        if (flushEntry) { flushEntry.flushPendingSaves = flushPendingSaves; }

        // メッセージハンドラ登録
        disposables.push(
            panel.webview.onDidReceiveMessage(async (message) => {
                if (message && message.type === 'notesPendingSavesFlushed') {
                    flushWaiters.get(String(message.requestId))?.();
                    return;
                }
                const handling = handleNotesMessage(message, fileManager, sender, platform);
                inflight.add(handling);
                try { await handling; } finally { inflight.delete(handling); }
            })
        );

        // spec 20261216-0347-icon-library-manager D6: 置き場が変わった（アイコン集の画面・AI・ほかの窓）— 開いている canvas はアイコンの一覧を出していれば頼み直す
        disposables.push(onIconLibrariesChanged(() => { panel.webview.postMessage({ type: 'canvasIconsChanged' }); }));
        // テーマ変更対応 (N-50b)
        disposables.push(
            vscode.workspace.onDidChangeConfiguration((e) => {
                // spec 20261207-1143-canvas-icon-libraries: アイコン集の設定が変わった — 開いている canvas はアイコンの一覧を出していれば頼み直す
                // （spec 20261216-0347-icon-library-manager D2: 置き場がまだ無ければ、頼み直しで移る）
                if (e.affectsConfiguration('fractal.canvas.iconLibraries')) { panel.webview.postMessage({ type: 'canvasIconsChanged' }); }
                if (e.affectsConfiguration('fractal.language')) {
                    const langConfig = vscode.workspace.getConfiguration('fractal');
                    initLocale(langConfig.get<string>('language', 'default'), vscode.env.language);
                }
                // ★ FR-MG-01（SAFETY）: gate 経路では refresh を走らせない。listFiles()/getStructure() が
                //   loadStructure に到達して old layout フォルダを書き換え、かつ gate HTML を本体 HTML に
                //   差し替えて（移行前に）本体表示してしまう。gate 中の設定変更は無視でよい（移行後に再描画される）。
                if (!needsMigration && (e.affectsConfiguration('fractal.theme') ||
                    e.affectsConfiguration('fractal.fontSize') ||
                    e.affectsConfiguration('fractal.showTranslateButtons') ||
                    e.affectsConfiguration('fractal.showOpenInTextEditor') ||
                    e.affectsConfiguration('fractal.language'))) {
                    // refreshPanel inline (ローカル変数を使用)
                    const refreshConfig = vscode.workspace.getConfiguration('fractal');
                    const refreshFileList = fileManager.listFiles();
                    const refreshCurrentFile = fileManager.getCurrentFilePath();
                    let refreshJsonContent = '{"version":1,"rootIds":[],"nodes":{}}';
                    let refreshInitialMd: { content: string; documentBaseUri: string } | null = null;
                    let refreshInitialCanvas: { content: string; imageBaseUri: string } | null = null;
                    if (refreshCurrentFile) {
                        const refreshContent = fileManager.openFile(refreshCurrentFile);
                        if (refreshContent !== null) {
                            // 現ファイルが md の場合は md ペインで再表示（jsonContent に入れると空 outliner になる）
                            if (refreshCurrentFile.endsWith('.canvas')) {
                                // spec 20261201-1713-canvas: canvas は canvas の面で再表示
                                refreshInitialCanvas = {
                                    content: refreshContent,
                                    imageBaseUri: panel.webview.asWebviewUri(vscode.Uri.file(path.dirname(refreshCurrentFile))).toString(),
                                };
                            } else if (refreshCurrentFile.endsWith('.md')) {
                                refreshInitialMd = {
                                    content: refreshContent,
                                    documentBaseUri: panel.webview.asWebviewUri(vscode.Uri.file(path.dirname(refreshCurrentFile))).toString(),
                                };
                            } else {
                                refreshJsonContent = refreshContent;
                            }
                        }
                    }
                    const refreshPanelCollapsed = this.context.globalState.get<boolean>(
                        `notesPanelCollapsed:${folderPath}`, false
                    );
                    panel.webview.html = getNotesWebviewContent(
                        panel.webview,
                        this.context.extensionUri,
                        {
                            theme: getCurrentTheme(this.context),
                            fontSize: refreshConfig.get<number>('fontSize', 12),
                            webviewMessages: getWebviewMessages() as unknown as Record<string, string>,
                            enableDebugLogging: refreshConfig.get<boolean>('enableDebugLogging', false),
                            showTranslateButtons: refreshConfig.get<boolean>('showTranslateButtons', false),
                            showOpenInTextEditor: refreshConfig.get<boolean>('showOpenInTextEditor', true),
                            imageMaxWidth: refreshConfig.get<number>('imageMaxWidth', 400),
                            folderName: path.basename(folderPath),
                        },
                        { jsonContent: refreshJsonContent, fileList: refreshFileList, currentFilePath: refreshCurrentFile, panelCollapsed: refreshPanelCollapsed, structure: fileManager.getStructure(), panelWidth: fileManager.getPanelWidth(), noteSidePanelWidth: fileManager.getSidePanelWidth(), noteSidePanelOutlineWidth: fileManager.getSidePanelOutlineWidth(), fileChangeId: fileManager.getFileChangeId(), initialMd: refreshInitialMd, initialCanvas: refreshInitialCanvas }
                    );
                    sendTranslateLangFromConfig();
                }
            })
        );

        // --- パネル固有のフォルダ監視 ---
        // ★ FR-MG-01（SAFETY）: gate 経路（needsMigration）では watcher を一切張らない。
        //   watcher callback は getStructure()→loadStructure() に到達し、old layout フォルダで
        //   .note→outline.note rename / saveStructure 上書きを起こす。特に `*.out` watcher は Migrate ボタン→
        //   executePlan が .out を rename/copy する最中に発火し executePlan と loadStructure がフォルダを奪い合う
        //   （rollback も壊れうる）。gate は静的画面で watcher は不要。移行成功後 disposeAndReopenNotePanel が
        //   新 panel を作り直し、そこで（flat になった状態で）watcher が張られる。
        if (!needsMigration) {
        // AC-6（spec 20261027-1700-mcp-full-ops D3）: .out の外部変更（取り込み・保存直前の合成）を webview へ。
        // externalBase = data が何に対する変更か。webview は画面の未送信の編集と 3-way で合成し、
        // 入力中の古いモデルで外部の変更を上書きしない（fileChangeId を進めるので古い syncData は stale で落ちる）。
        fileManager.setExternalOutChangeListener((ev) => {
            panel.webview.postMessage({
                type: 'updateData', kind: 'out', data: ev.data, fileChangeId: ev.fileChangeId,
                outFileKey: fileManager.getCurrentFilePath(),
                externalBase: ev.base, externalContent: ev.content,
            });
        });
        // AC-6: outline.note を外部（MCP 等）の変更と合成して書いた → tree を描き直す（合成後の watcher イベントは
        // 自分の書き込みと区別できないため、ここから送る）
        fileManager.setStructureMergedListener(() => {
            try {
                panel.webview.postMessage({
                    type: 'notesFileListChanged',
                    fileList: fileManager.listFiles(),
                    structure: fileManager.getStructureForWebview(),
                    currentFile: fileManager.getCurrentFilePath(),
                });
            } catch { /* panel 破棄後等は無視 */ }
        });
        // spec 20261201-1713-canvas: 外（canvas を知らない古い版の Fractal — 同じ note を開いた desktop app・別のエディタ）が
        // 台帳から canvas を外した → NotesFileManager が元の場所へ戻した。理由を 1 回だけ知らせる（古い版は外し続ける）
        let canvasRestoredNotified = false;
        fileManager.setCanvasRestoredListener((titles) => {
            if (canvasRestoredNotified) { return; }
            canvasRestoredNotified = true;
            void vscode.window.showWarningMessage(`${t('canvasRestoredByOtherApp')} (${titles.join(', ')})`);
        });
        const watcherPattern = new vscode.RelativePattern(vscode.Uri.file(folderPath), '*.out');
        const folderWatcher = vscode.workspace.createFileSystemWatcher(watcherPattern);

        // spec 20261211-1506-s3-auto-sync D4（2026-12-11 のレビュー）: この note の同期（自動・手動）の途中は、watcher からの台帳（outline.note）の
        // 読み直しをしない — 読み直し（loadStructure → syncStructureWithDisk）は、まだ届いていない md・.out の項目を台帳から外して書き戻し、
        // 次の同期がそれを S3 とほかの端末へ送る。印だけ付けて、同期が終わってから 1 回出す（flushAfterSync — 数え方の runEnded から）
        const syncDeferred = { tree: false, note: false, files: new Set<string>() };
        const deferWhileSyncing = (kind: 'tree' | 'note'): boolean => {
            let running = false;
            try { running = !!this.autoSync && this.autoSync.isRunning(folderPath); } catch { running = false; }
            if (running) { syncDeferred[kind] = true; }
            return running;
        };
        const refreshFileListFromWatcher = () => {
            if (deferWhileSyncing('tree')) { return; }
            try {
                fileManager.invalidateStructureCache();
                const structure = fileManager.getStructureForWebview();
                const wFileList = fileManager.listFiles();
                const currentFile = fileManager.getCurrentFilePath();
                panel.webview.postMessage({
                    type: 'notesFileListChanged',
                    fileList: wFileList,
                    structure,
                    currentFile,
                });
            } catch {
                // ファイル読み込みエラーは無視
            }
        };

        // 現在開いている.outファイルの外部変更検知
        // AC-6: 自分の書き込み直後（isWriting の 300ms 窓）でもイベントを捨てない（ADRL-0045 — 捨てると
        // その外部変更は次のイベントまで拾われず、次の UI 保存が上書きする）。自分の書き込みのはね返りかは
        // reconcileExternalOutChange が中身（最後に読んだ / 書いた内容）で判定し、同じなら何もしない。
        const onCurrentOutChanged = (uri: vscode.Uri) => {
            const currentFile = fileManager.getCurrentFilePath();
            if (!currentFile) return;
            if (uri.fsPath !== currentFile) return;
            setTimeout(() => {
                try {
                    fileManager.reconcileExternalOutChange(); // 取り込んだら listener が webview へ送る
                } catch {
                    // JSONパースエラー or ファイル読み込みエラーは無視
                }
            }, 200);
        };
        // FR-LV-03 と同じ: tmp + rename（MCP / Claude Code の書き方）は onDidCreate で上がる
        disposables.push(folderWatcher.onDidCreate((uri) => { refreshFileListFromWatcher(); onCurrentOutChanged(uri); }));
        disposables.push(folderWatcher.onDidDelete(refreshFileListFromWatcher));
        disposables.push(folderWatcher.onDidChange(onCurrentOutChanged));
        // spec 20261207-1302-outliner-db-link D5: DB リンク列の相手（この note の .out）が変わった・できた・消えた → webview へ知らせる
        // （webview は覚えた stamp を付けて頼み直す — 中身が同じなら一覧は来ない。相手にしていない .out・自分自身は webview が無視する）
        const onDbLinkTargetChanged = (uri: vscode.Uri) => {
            const url = dbLinkUrlOf(folderPath, uri.fsPath);
            if (!url) { return; }
            setTimeout(() => {
                try { panel.webview.postMessage({ type: 'outlinerDbLinkChanged', urls: [url] }); } catch { /* 閉じた panel */ }
            }, 200);
        };
        disposables.push(folderWatcher.onDidChange(onDbLinkTargetChanged));
        disposables.push(folderWatcher.onDidCreate(onDbLinkTargetChanged));
        disposables.push(folderWatcher.onDidDelete(onDbLinkTargetChanged));

        // spec 20261211-1033-db-relations-two-way: DB リンクのつながり（outline.relations）が変わった → webview へ知らせる（webview は覚えた
        // stamp を付けて頼み直す — 同じなら組は来ない）。このプロセスで書いたもの（ほかの panel・VS Code 単体のエディタ・この panel）は
        // onRelationsChanged、ほかのプロセス（デスクトップ版・MCP・S3 の同期）が書いたものは watcher で拾う。
        // .out が変わった・できた・消えた → 見つからない組の印を確かめる（D5 — 少し待ってまとめて。変われば上の知らせが出る）
        let relationsNotifyTimer: ReturnType<typeof setTimeout> | null = null;
        const postRelationsChanged = () => {
            if (relationsNotifyTimer) { clearTimeout(relationsNotifyTimer); }
            relationsNotifyTimer = setTimeout(() => {
                relationsNotifyTimer = null;
                try { panel.webview.postMessage({ type: 'outlinerDbRelationsChanged' }); } catch { /* 閉じた panel */ }
            }, 150);
        };
        const relationsSub = onRelationsChanged((nf) => { if (path.resolve(nf) === path.resolve(folderPath)) { postRelationsChanged(); } });
        disposables.push({ dispose: () => { relationsSub.dispose(); if (relationsNotifyTimer) { clearTimeout(relationsNotifyTimer); } } });
        const relationsWatcher = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(vscode.Uri.file(folderPath), 'outline.relations'));
        disposables.push(relationsWatcher.onDidChange(postRelationsChanged), relationsWatcher.onDidCreate(postRelationsChanged), relationsWatcher.onDidDelete(postRelationsChanged), relationsWatcher);
        const onOutChangedForRelations = () => { scheduleMissingRefresh(folderPath); };
        disposables.push(folderWatcher.onDidChange(onOutChangedForRelations), folderWatcher.onDidCreate(onOutChangedForRelations), folderWatcher.onDidDelete(onOutChangedForRelations));

        disposables.push(folderWatcher);

        // --- spec 20261201-1713-canvas D6: *.canvas の外部変更検知（*.out と同じ）---
        // 新しい / 消えた canvas はツリーを描き直す（syncStructureWithDisk が孤児を足す・欠損を外す）。
        // 開いている canvas の変更は ledger（自分が最後に読んだ / 書いた中身）と比べ、違えば中身を webview へ
        // （自分の保存のはね返りは捨てる。壊れた JSON もそのまま渡し、canvas が「開けません」を出す — 上書きしない）
        const canvasWatcher = vscode.workspace.createFileSystemWatcher(
            new vscode.RelativePattern(vscode.Uri.file(folderPath), '*.canvas')
        );
        const onCanvasChanged = (uri: vscode.Uri) => {
            setTimeout(() => {
                // spec 20261208-1235-canvas-as-attachment D10: md の中のこのキャンバスの絵を描き直させる（外の変更・S3 同期・ほかの画面の編集 —
                // webview は表に出している絵のキャンバスのときだけ頼み直す）
                try { panel.webview.postMessage({ type: 'canvasFileChanged', filePath: uri.fsPath }); } catch { /* 閉じた panel */ }
                try {
                    const r = fileManager.reconcileExternalCanvasChange(uri.fsPath);
                    if (!r) { return; }
                    if (fileManager.getCurrentFilePath() === uri.fsPath) {
                        postCanvasExternalUpdate({ postMessage: (m: unknown) => panel.webview.postMessage(m) }, uri.fsPath, r.content, r.baseHash);
                    }
                    if (r.titleChanged) { refreshFileListFromWatcher(); }
                } catch {
                    // 読み込みエラーは無視
                }
            }, 200);
        };
        disposables.push(canvasWatcher.onDidCreate((uri) => { refreshFileListFromWatcher(); onCanvasChanged(uri); }));
        disposables.push(canvasWatcher.onDidDelete((uri) => {
            refreshFileListFromWatcher();
            // spec 20261208-1235 D10: 消えたキャンバスの md の中の絵は「開けません」のカードへ
            try { panel.webview.postMessage({ type: 'canvasFileChanged', filePath: uri.fsPath, deleted: true }); } catch { /* 閉じた panel */ }
        }));
        disposables.push(canvasWatcher.onDidChange(onCanvasChanged));
        disposables.push(canvasWatcher);

        // --- outline.note の外部変更検知 ---
        const noteFileWatcher = vscode.workspace.createFileSystemWatcher(
            new vscode.RelativePattern(vscode.Uri.file(folderPath), 'outline.note')
        );

        // AC-6: isWritingStructure の窓でもイベントを捨てない。自分の書き込みのはね返りかは中身
        // （最後に読んだ / 書いた内容 = getLastKnownStructureContent）で判定する。
        const onNoteFileChanged = () => {
            setTimeout(() => {
                // この note の同期の途中 — 台帳を読み直さない（同期が終わってから 1 回 — 上の deferWhileSyncing）
                if (deferWhileSyncing('note')) { return; }
                try {
                    // 内容比較: 同じなら何もしない（自分の書き込みのはね返り）
                    const noteFilePath = path.join(folderPath, 'outline.note');
                    const noteContent = fs.readFileSync(noteFilePath, 'utf8');
                    if (noteContent === fileManager.getLastKnownStructureContent()) return;

                    // 構造を再読み込みしてwebviewに送信
                    fileManager.invalidateStructureCache();
                    const structure = fileManager.getStructureForWebview();
                    const noteFileList = fileManager.listFiles();
                    const currentFile = fileManager.getCurrentFilePath();
                    panel.webview.postMessage({
                        type: 'notesFileListChanged',
                        fileList: noteFileList,
                        structure,
                        currentFile,
                    });
                } catch {
                    // 読み込みエラーは無視
                }
            }, 200);
        };
        disposables.push(noteFileWatcher.onDidChange(onNoteFileChanged));
        disposables.push(noteFileWatcher.onDidCreate(onNoteFileChanged)); // tmp + rename

        disposables.push(noteFileWatcher);

        // spec 20261211-1506-s3-auto-sync D4: 自動同期が手元に書いた・消したファイルを、外からの変更（MCP が書いたとき）と同じ watcher の
        // 受け口で画面・ツリーへ出す（VS Code の watcher が workspace の外で上がらないときも出る。どの受け口も中身が前と同じなら何もしない —
        // watcher からもう一度来ても同じ）。md はメインペイン・サイドパネルの hybrid watcher（polling）がそのまま拾う
        const syncedEntry = this.openPanels.get(folderPath);
        if (syncedEntry) {
            syncedEntry.applySyncedFiles = (relPaths: string[], alsoTree = false) => {
                let tree = alsoTree;
                for (const rel of relPaths) {
                    const top = !rel.includes('/');
                    const uri = vscode.Uri.file(path.join(folderPath, ...rel.split('/')));
                    if (top && rel.endsWith('.out')) {
                        onCurrentOutChanged(uri);
                        onDbLinkTargetChanged(uri);
                        onOutChangedForRelations();
                        tree = true;
                    } else if (top && rel.endsWith('.canvas')) {
                        onCanvasChanged(uri);
                        tree = true;
                    } else if (rel === 'outline.note') {
                        onNoteFileChanged();
                    } else if (rel === 'outline.relations') {
                        postRelationsChanged();
                    }
                }
                if (tree) { refreshFileListFromWatcher(); }
            };
            // 同期が終わった（数え方の runEnded — 走っている印を外したあと）: 止めていた読み直しと自動同期が書いたファイルを 1 回出す
            syncedEntry.syncDeferred = syncDeferred;
            syncedEntry.flushAfterSync = () => {
                const files = Array.from(syncDeferred.files);
                const tree = syncDeferred.tree;
                const note = syncDeferred.note && !syncDeferred.files.has('outline.note');
                syncDeferred.files.clear();
                syncDeferred.tree = false;
                syncDeferred.note = false;
                if (files.length > 0 || tree) { syncedEntry.applySyncedFiles?.(files, tree); }
                if (note) { onNoteFileChanged(); }
            };
        }
        } // end if (!needsMigration) — gate 経路では folderWatcher / noteFileWatcher を張らない

        // パネル破棄時のクリーンアップ
        panel.onDidDispose(() => {
            fvAutoReload.disposeAll(); // FR-FLV-33: fs.watch の残置防止（one-shot 対配線）
            fileManager.dispose();
            sidePanel.disposeFileWatcher();
            mdMain.disposeFileWatcher();
            dropStreamHost.disposeAll();
            // MD-48: drawio watcher dispose
            try { sidePanelDocChangeSub.dispose(); } catch { /* ignore */ }
            drawioWatcher.disposeAll();
            // folderWatcher, noteFileWatcher は disposables に含まれているため
            // disposables.forEach で一括dispose（二重disposeを避ける）
            disposables.forEach(d => d.dispose());
        });

        // spec 20261211-1506-s3-auto-sync: 自動同期 — 開いたら見張り、オンで S3 の場所があれば 1 回同期する（D3）。閉じるときは待たせない
        // （待っていた同期は取り消し、次に開いたときの同期で送る — D7）。移行の画面（gate）では数えない（移行の前の note を書かない）
        if (!needsMigration) {
            try {
                const autoSync = this.getAutoSync();
                autoSync.open(folderPath);
                panel.onDidDispose(() => autoSync.close(folderPath));
                // デスクトップ版: その note が作業中のウィンドウに出ていない間に持っておいた知らせを、出たときに出す（notifyAutoSync）
                const viewSub = panel.onDidChangeViewState(() => {
                    const entry = this.openPanels.get(folderPath);
                    if (!entry || entry.panel !== panel || !entry.heldNotices || entry.heldNotices.length === 0) { return; }
                    let active = false;
                    try { active = !!panel.active; } catch { active = false; }
                    if (!active) { return; }
                    const notices = entry.heldNotices.splice(0);
                    for (const n of notices) { showAutoSyncNotice(n); }
                });
                panel.onDidDispose(() => { try { viewSub.dispose(); } catch { /* もう無い */ } });
            } catch (e) {
                console.warn('[Notes] S3 auto sync is not available for this note:', e);   // 自動同期が張れなくても note は開く
            }
        }
    }

    /**
     * 手動の同期の操作（同期・Remote Delete & Upload・Local Delete & Download）を、自動同期の数え方の中で走らせる（spec 20261211-1506-s3-auto-sync
     * D2: 同時に 1 つ — 待っている自動同期は取り消し、走っている同期のあとに。待つ間は画面に「自動同期が終わるのを待っています」）。押した
     * panel が待っている間に閉じた・開き直された（別の panel になった）なら走らせない（閉じた webview へ送ると 'disposed' で止まり、続いている
     * 失敗になる — 2026-12-11 のレビュー）。同期先（S3・Drive）は makeTarget（走るときに作る — spec 20261214-0000-gdrive-sync D5）。
     * opts（ManualSyncOptions）: afterSuccess は最後まで終わったときだけ、開き直す前に呼ぶ（D7: 受け取った・同じノートとして同期した note の
     * 同期先を outline.note に書く）・sameNote・requireFresh・onError（D7 / 2026-12-14 のレビュー）
     */
    private async runManualNoteSync(
        op: 'sync' | 'remoteDeleteAndUpload' | 'localDeleteAndDownload',
        texts: SyncTexts,
        makeTarget: () => NoteSyncTarget,
        sender: NotesSender,
        fileManager: NotesFileManager,
        folderPath: string,
        opts: ManualSyncOptions = {},
    ): Promise<AutoSyncOutcome> {
        const requester = this.openPanels.get(folderPath);
        // 終わったら結果を返す（spec 20261214-1335-sync-global-defaults D6 — すべて同期が数える。待っている間に閉じた・開き直された = 走らせない）
        const box: { outcome: AutoSyncOutcome } = { outcome: { status: 'cancelled' } };
        await this.getAutoSync().runManual(folderPath, async (ctx) => {
            if (this.openPanels.get(folderPath) !== requester) { return box.outcome; }
            box.outcome = await this.runNoteSyncOperation(op, makeTarget, sender, fileManager, folderPath, ctx, opts);
            return box.outcome;
        }, {
            onWait: () => {
                try { sender.postMessage({ type: 'notesS3Progress', phase: 'syncing', message: t(texts.waitingForAutoSync) }); } catch { /* 閉じた panel */ }
            },
        });
        // 同期の基準ができた・同期先が決まった — Tools タブの自動同期の様子（まだ動かないわけ）を出し直す（開いていなければ何もしない）
        void this.postSyncSettings(folderPath);
        return box.outcome;
    }

    /**
     * 手動の同期の操作（Tools タブのボタン）。画面を止め（sync-lock）・保存していない文書を聞き・D5 の確かめはダイアログ・終わったら開き直す。
     * spec 20261211-1506-s3-auto-sync: 自動同期の数え方（runManual）の中で走る — ctx.recordLocalWrite で、この同期が書いたファイルを
     * 自動同期の変更として数えない。返り値は自動同期の状態（HH:MM に同期・失敗・消さずに止めた）に使う。同期先（S3・Drive）での操作・文・
     * 失敗の文は makeTarget の NoteSyncTarget（spec 20261214-0000-gdrive-sync D5 — この道は同期先に共通）
     */
    private async runNoteSyncOperation(
        op: 'sync' | 'remoteDeleteAndUpload' | 'localDeleteAndDownload',
        makeTarget: () => NoteSyncTarget,
        sender: NotesSender,
        fileManager: NotesFileManager,
        folderPath: string,
        ctx?: AutoSyncRunContext,
        opts: ManualSyncOptions = {},
    ): Promise<AutoSyncOutcome> {
        const afterSuccess = opts.afterSuccess;
        // すべて同期の間は、知らせを集めて最後のまとめに（report — 確かめにはノートの名前を出す。spec 20261214-1335-sync-global-defaults D6）
        const report = opts.report;
        // 最後まで終わったときの後始末（失敗しても同期は終わっている — 知らせずに残す）
        const runAfter = () => {
            if (!afterSuccess) { return; }
            try { afterSuccess(); } catch (e) { console.warn('[Notes] after the sync:', e); }
        };
        // D7 の作ったばかりの note に受け取る（requireFresh）・すべて同期（flushWebview — spec 20261214-1335-sync-global-defaults D6: ボタンの道は
        // 画面が送る前に書き出すが、すべて同期は画面を通らない）ときは webview の保存待ちも書き出す（ほかの操作は今までどおり host の保存待ちだけ）
        if (opts.requireFresh || opts.flushWebview) { await this.flushNoteSaves(folderPath, fileManager); } else { fileManager.flushSave(); }

        // notes folder 配下の dirty な TextDocument (.md / .out 等) を flush。
        // VSCode テキストエディタで `_notes_md/*.md` を編集中に S3 sync すると、
        // dirty buffer がディスクに反映されないまま古い内容が S3 に upload されて
        // 編集が失われるリスクがあるため、operation 前に必ず flush する。
        const dirtyDecision = await this.flushDirtyDocsUnderFolder(folderPath, report);
        if (dirtyDecision === 'cancel') {
            sender.postMessage({ type: 'notesS3Progress', phase: 'cancelled', message: 'Sync cancelled' });
            return { status: 'cancelled' };
        }
        // spec 20261214-0000-gdrive-sync D7（2026-12-14 のレビュー）: 作ったばかりの note に受け取る — 書き出したあとも作ったばかりのままか
        // （聞いている間・待っている間に書いたもの・外からの書き込みがあれば、何も消さずに止める）
        if (opts.requireFresh && op === 'localDeleteAndDownload' && !isFreshNoteFolder(folderPath)) {
            const message = t('syncReceiveNotEmpty');
            tellSync(report, 'warning', message);
            sender.postMessage({ type: 'notesS3Progress', phase: 'error', message });
            return { status: 'failed', reason: message };
        }

        // 同期先の設定のまちがい（S3 = キーが片方だけ — 設定 fractal.aws*。キーが空なら AWS CLI と同じ認証: ADRL-0141）
        const target = makeTarget();
        const problem = target.problem();
        if (problem) {
            tellSync(report, 'error', problem);
            sender.postMessage({ type: 'notesS3Progress', phase: 'error', message: problem });
            return { status: 'failed', reason: problem };
        }
        const k = target.texts;

        // 始めたときの panel（画面を止める・進み具合を出す — 終わってからの読み直しは、そのときの panel で: 下）
        const panel = this.openPanels.get(folderPath)?.panel;

        const postProgress = (p: { phase: string; message: string; currentFile?: string; filesProcessed?: number }) => {
            sender.postMessage({ type: 'notesS3Progress', ...p });
            // FR-OS3-08 / VSCode キャッシュ対策: webview overlay にも phase 表示
            if (panel) {
                panel.webview.postMessage({ type: 'sync-progress', phase: p.phase, message: p.message });
            }
        };
        // spec 20261207-1238-s3-sync-merge D5: 同期の進捗は i18n の文で。終わりの知らせ（件数）は同期のあとにここで出す
        // Remote Delete & Upload / Local Delete & Download の段も i18n の文で（2026-12-14: 前は英語の message のまま — syncProgressText の step）
        const onProgress = (p: SyncProgress) => {
            if (op === 'sync' && p.phase === 'complete') return;
            postProgress({ ...p, message: syncProgressText(p, t, k) });
        };
        // spec 20261207-1238-s3-sync-merge D4: 手元で消すのは OS のゴミ箱へ・競合の写しの名前。消す前に確かめるのは、基準の中身のファイルが
        // 片側で全部消えた・outline.note が消えた・前に「そのまま」にしたもの（決めるまで）を消すときだけ（spec 20261211-1506-s3-auto-sync D5 /
        // ADR-0019 — 件数での確かめはやめた）
        let manualHeld: HeldDeletes | null = null;
        const deps: SyncDeps = {
            trash: (absPath) => NotesFileManager.moveToTrash(absPath, false),
            conflictLabel: t(k.conflictLabel),
            onLocalWrite: ctx ? (rel) => ctx.recordLocalWrite(rel) : undefined,
            confirmDeletes: async ({ goneLocally, goneOnS3 }) => {
                const del = t(k.confirmDelete);
                const restore = t(k.confirmRestore);
                // すべて同期の間は、どのノートの話かを前に（開いていないノートも聞く — 2026-12-14 のレビュー）
                const pick = await vscode.window.showWarningMessage(
                    aboutNote(report, t(k.confirmDeletes).replace('{local}', String(goneLocally)).replace('{remote}', String(goneOnS3))),
                    { modal: true, detail: t(k.confirmDeletesDetail) },
                    del,
                    restore,
                );
                const answer = pick === del ? 'delete' : pick === restore ? 'restore' : 'skip';
                // 「そのまま」— 決めるまで消さずに止める（自動同期の状態「消すかどうかの確かめが要ります」）
                if (answer === 'skip') { manualHeld = { goneLocally, goneOnS3 }; }
                return answer;
            },
            // D7: 「ほかの端末の同じノート」と答えた中身のある note — 基準を空のまま「同期した」にしてから同期する（newer-wins にしない）
            ...(opts.sameNote && op === 'sync' ? { sameNote: true } : {}),
            // D7: 作ったばかりの note に受け取る — 手元を消す直前にもう一度確かめ（違えば何も消さずに止める）、手元のものは OS のゴミ箱へ
            ...(opts.requireFresh && op === 'localDeleteAndDownload' ? {
                beforeLocalDelete: () => { if (!isFreshNoteFolder(folderPath)) { throw new NoteNoLongerFreshError(folderPath); } },
                replaceToTrash: (absPath: string) => NotesFileManager.moveToTrash(absPath, true),
            } : {}),
        };

        // VSCode キャッシュ対策: 全 NT-09 操作中は webview を lock。画面の見出し・案内は同期先の文（2026-12-14: 前は webview の HTML の
        // 「Syncing with S3…」決め打ち — Google Drive の同期でも S3 と出た）
        if (panel) panel.webview.postMessage({ type: 'sync-lock', ...syncOverlayTexts(t, k) });

        let needsDisposeAndReopen = false;
        let needsReinit = false;
        let outcome: AutoSyncOutcome = { status: 'ok' };

        try {
            if (op === 'sync') {
                needsReinit = true;   // 双方向 sync で local が変わった可能性（途中で止まっても）→ revert + reinit
                const result = await target.sync(onProgress, deps);
                outcome = { status: 'ok', result, heldDeletes: manualHeld };
                const summary = syncSummaryText(result, t, k);
                postProgress({ phase: 'complete', message: summary });
                // 飛ばしたもの（名前・読めない・書き換わり続けた）は、前の通知と同じなら通知しない（パネルの文には毎回出る）
                const skipKey = [...result.unsafeSkipped, ...result.caseSkipped, ...result.unreadableSkipped, ...result.busySkipped].sort().join('\n');
                const skipChanged = skipKey !== '' && this.syncSkipNotice.get(folderPath) !== skipKey;
                this.syncSkipNotice.set(folderPath, skipKey);
                if (result.merged + result.keptBoth + result.deleted + result.deleteFailed + result.deletesDeclined > 0 || skipChanged) {
                    tellSync(report, result.keptBoth + result.deleteFailed + result.deletesDeclined > 0 || skipChanged ? 'warning' : 'info', summary);
                }
                // spec 20261214-0000-gdrive-sync D7: 同じノートとして同期した同期先を outline.note に書く（掃除の前 — 掃除は outline.note の同期先を見る）
                runAfter();
                // 使われなくなったとはっきり分かる同期の基準（登録から外した note — すべての一覧を読めたとき・S3 の設定をはっきり空にした
                // note）を消す（spec D1 — 失敗しても同期は終わっている）
                this.pruneSyncBasesAfterSync(folderPath);
            } else if (op === 'remoteDeleteAndUpload') {
                await target.remoteDeleteAndUpload(onProgress, deps);
                runAfter();
                // local 不変 → reinit 不要、lock 解除のみ
            } else {
                const ldd = await target.localDeleteAndDownload(onProgress, deps);
                // spec 20261214-0000-gdrive-sync D7: 受け取った note の同期先を outline.note に書く（開き直す前 — 相手の outline.note に無くても同期先が残る）
                runAfter();
                const skipped = syncSkippedText(ldd, t, k);
                if (skipped.length > 0) tellSync(report, 'warning', skipped.join(' '));
                sender.postMessage({ type: 'notesS3Progress', phase: 'complete', message: t('syncStepLddComplete') });   // 開き直すのは下（needsDisposeAndReopen）
                // local が完全置換 → panel を dispose して再生成
                needsDisposeAndReopen = true;
            }
        } catch (e: unknown) {
            const message = e instanceof NoteNoLongerFreshError ? t('syncReceiveNotEmpty') : target.errorText(e);
            sender.postMessage({ type: 'notesS3Progress', phase: 'error', message });
            if (op === 'sync' || e instanceof NoteNoLongerFreshError) tellSync(report, 'error', message);
            outcome = { status: 'failed', reason: message };
            if (opts.onError) {
                try { opts.onError(e); } catch (err) { console.warn('[Notes] after the failed sync:', err); }
            }
        }

        // 後処理 (cache invalidation)。開いているかは終わってから見直す（同期の間に開いた panel も読み直す・閉じた panel には送らない —
        // 2026-12-14 のレビュー: 前は始めたときの panel で決めたので、すべて同期の間に開いたノートの画面が古いままだった）
        const after = this.openPanels.get(folderPath);
        if (needsDisposeAndReopen) {
            // 開いている note だけ開き直す（すべて同期が受け取った開いていないノートは開かない — spec 20261214-1335-sync-global-defaults D6: 画面なしで）
            if (after) { await this.disposeAndReopenNotePanel(folderPath); }
            return outcome;
        }
        if (needsReinit && after) {
            await this.revertAndReinitNotePanel(folderPath, after.fileManager, after.panel);
        }
        // sync-applied で webview lock 解除 (revertAndReinit が send しなかった場合の保険)
        if (after) {
            after.panel.webview.postMessage({ type: 'sync-applied', data: null, fileChangeId: -1 });
        }
        return outcome;
    }

    /**
     * notes folder 配下の dirty TextDocument を flush。拡張子制限なしで `folderPath`
     * 配下の全 TextDocument を対象 (`.md` / `.out` / `_notes_md/files/*.drawio.svg`
     * / `pages/*.md` 等)。バイナリ系 (画像) は VSCode の TextDocument に含まれないため
     * 自然と対象外 (直接編集手段がないので問題なし)。
     *
     * VSCode テキストエディタで開いている未保存変更が S3 sync で上書き消失するのを
     * 防ぐ。outliner-s3-sync.flushDirtyDocs と同じ user 選択 dialog。
     * 2026-12-14 のレビュー（spec 20261214-1335-sync-global-defaults D6）: 文は i18n。すべて同期の間はノートの名前を前に（report）。
     * 「捨てて続ける」はその文書の変更を捨てる（ディスクの中身に戻す — 開いていないノートでも。前は panel のある note だけ、同期のあとに
     * 戻していた）
     */
    private async flushDirtyDocsUnderFolder(folderPath: string, report?: SyncAllReport): Promise<'continue' | 'cancel'> {
        const prefix = folderPath.endsWith(path.sep) ? folderPath : folderPath + path.sep;
        const dirtyDocs = vscode.workspace.textDocuments.filter((doc) => {
            if (!doc.isDirty) return false;
            const fp = doc.uri.fsPath;
            return fp === folderPath || fp.startsWith(prefix);
        });
        if (dirtyDocs.length === 0) return 'continue';

        const save = t('syncUnsavedSave');
        const discard = t('syncUnsavedDiscard');
        const cancel = t('syncUnsavedCancel');
        const result = await vscode.window.showWarningMessage(
            aboutNote(report, t('syncUnsavedChanges')),
            { modal: true, detail: fillText(t('syncUnsavedChangesDetail'), { count: String(dirtyDocs.length) }) },
            save,
            discard,
            cancel,
        );

        if (!result || result === cancel) return 'cancel';
        if (result === save) {
            for (const doc of dirtyDocs) {
                try { await doc.save(); } catch { /* ignore */ }
            }
            return 'continue';
        }
        await this.discardDocumentChanges(dirtyDocs);
        return 'continue';
    }

    /**
     * 保存していない文書の変更を捨てる（その文書だけディスクの中身に戻す）。'workbench.action.files.revert' は今のエディタを戻す command
     * （渡した文書ではない）— その文書を今のエディタにしてから、今のエディタがその文書のときだけ使う（ほかの文書の変更を捨てない）
     */
    private async discardDocumentChanges(docs: readonly vscode.TextDocument[]): Promise<void> {
        for (const doc of docs) {
            if (!doc.isDirty) { continue; }
            try {
                await vscode.commands.executeCommand('workbench.action.files.revertResource', doc.uri);
                continue;
            } catch { /* この command が無い — 下で */ }
            try {
                await vscode.window.showTextDocument(doc, { preview: false });
                if (vscode.window.activeTextEditor && vscode.window.activeTextEditor.document === doc) {
                    await vscode.commands.executeCommand('workbench.action.files.revert');
                }
            } catch (e) {
                console.warn('[Notes] could not discard the unsaved changes of', doc.uri.fsPath, e);
            }
        }
    }

    /**
     * note panel を dispose して再生成 (Local Delete & Download 後の cache 完全リセット用)
     */
    /**
     * FR-MG-07: note フォルダを丸ごとバックアップして backup パスを返す（executePlan の前の安全網）。
     * backup 先は noteDir の「外」（親ディレクトリ直下）に置く。noteDir 内に置くと
     * planMigration/executePlan の走査対象に入って二重コピー・自己参照を起こすため。コピーのみ（削除しない）。
     * ★ FR-MG-07 改訂: backup 名を `.` 開始にしない（`.` 開始は Finder/一部 mac ユーザーで不可視になり
     *   「バックアップ場所を明示」の意図が損なわれるため。可視名にする）。noteDir 外に置く点は不変
     *   （名前の `.` 有無は planMigration の走査対象性に無関係 = 走査は noteDir 内のみ）。
     * ★ timestamp は Date.now()（extension host = Node。webview 制約とは無関係）。
     */
    private backupNoteFolder(noteDir: string): string {
        const parent = path.dirname(noteDir);
        const base = path.basename(noteDir);
        const backupPath = path.join(parent, `${base}-backup-${Date.now()}`);
        if (fs.existsSync(backupPath)) {
            throw new Error(`backup path already exists: ${backupPath}`);
        }
        // fs.cpSync(recursive): 既存前例 notes-file-manager.ts:1196 と同パターン。削除 API を使わない（DOD-24 無関係）。
        fs.cpSync(noteDir, backupPath, { recursive: true });
        return backupPath;
    }

    private async disposeAndReopenNotePanel(folderPath: string): Promise<void> {
        const entry = this.openPanels.get(folderPath);
        if (entry) {
            try { entry.panel.dispose(); } catch { /* ignore */ }
            this.openPanels.delete(folderPath);
        }
        // dispose 後の race 回避のため少し待つ
        await new Promise((r) => setTimeout(r, 100));
        await this.openNotesFolder(folderPath);
    }

    /**
     * note panel の TextDocument を revert + outliner / file list を再 init
     * (Sync Backup 双方向で local が変わった後のキャッシュ整合用)
     */
    private async revertAndReinitNotePanel(
        folderPath: string,
        fileManager: NotesFileManager,
        panel: vscode.WebviewPanel,
    ): Promise<void> {
        // 関連 TextDocument を revert (page md / .out 等)
        const docs = vscode.workspace.textDocuments.filter((doc) => {
            const fp = doc.uri.fsPath;
            return fp === folderPath || fp.startsWith(folderPath + path.sep);
        });
        // 'workbench.action.files.revert' には戻さない — 渡した文書ではなく今のエディタを戻す command（すべて同期は Notes の一覧から走るので、
        // 今のエディタはほかのファイルのことがある — その変更を捨ててしまう。2026-12-14 のレビュー）。保存してある文書は、ファイルが
        // 変わると VS Code が読み直す
        for (const doc of docs) {
            try {
                await vscode.commands.executeCommand('workbench.action.files.revertResource', doc.uri);
            } catch {
                /* ignore */
            }
        }

        // 構造 + 現在の outliner を再ロードして webview に送信
        try {
            fileManager.invalidateStructureCache();
            const structure = fileManager.getStructureForWebview();
            const fileList = fileManager.listFiles();
            const currentFile = fileManager.getCurrentFilePath();

            panel.webview.postMessage({
                type: 'notesFileListChanged',
                fileList, structure, currentFile,
            });

            if (currentFile && fs.existsSync(currentFile) && /\.canvas$/i.test(currentFile)) {
                // spec 20261201-1713-canvas: canvas の中身を outliner の model に流さない（lock 解除だけ）。
                // canvas には外部変更として渡す（ledger と違えば読み直す）
                panel.webview.postMessage({ type: 'sync-applied', data: null });
                const r = fileManager.reconcileExternalCanvasChange(currentFile);
                if (r) { postCanvasExternalUpdate({ postMessage: (m: unknown) => panel.webview.postMessage(m) }, currentFile, r.content, r.baseHash); }
            } else if (currentFile && fs.existsSync(currentFile)) {
                const content = fs.readFileSync(currentFile, 'utf8');
                try {
                    const data = JSON.parse(content);
                    // sync-applied だけで model リセットには十分。
                    // updateData with fileChangeId を送ると bridge の currentFileChangeId が
                    // 不正な値で上書きされ、後続 syncData が host で stale 判定で破棄される
                    // (BUG: Date.now() を使うと host fileManager.fileChangeId と乖離)
                    panel.webview.postMessage({
                        type: 'sync-applied',
                        data,
                    });
                    fileManager.updateLastKnownContent(content);
                } catch (e) {
                    /* JSON parse エラー時は触らない */
                }
            } else {
                // 現在開いていた file が消えた可能性 → lock 解除のみ
                panel.webview.postMessage({ type: 'sync-applied', data: null });
            }
        } catch (e) {
            console.error('[NotesEditorProvider] revertAndReinitNotePanel error:', e);
            panel.webview.postMessage({ type: 'sync-applied', data: null, fileChangeId: -1 });
        }
    }

    /**
     * Resolve page md file path from note folder + outFileId + pageId.
     * Does not require the note to be open — reads .out file directly from disk.
     */
    resolvePagePath(noteFolderPath: string, outFileId: string, pageId: string): string | null {
        const outFilePath = path.join(noteFolderPath, `${outFileId}.out`);
        if (!fs.existsSync(outFilePath)) return null;
        let outData: Record<string, unknown> | undefined;
        try {
            outData = JSON.parse(fs.readFileSync(outFilePath, 'utf8'));
        } catch { /* ignore */ }
        // 読み取り正典 flat-layout で解決 (hint 最優先 → legacy 実在 → flat)。
        // 旧手書き解決 (hint → ./<basename> → ./pages) は flat (note 直下) を見ず、
        // hint 無し flat .out の page リンクが解決失敗していた (sprint 20260812-171126 TASK-03)。
        const pagePath = resolvePageFilePath(outFilePath, pageId, noteFolderPath, {
            pageDir: outData?.pageDir as string | undefined,
            imageDir: outData?.imageDir as string | undefined,
            fileDir: outData?.fileDir as string | undefined,
        });
        return fs.existsSync(pagePath) ? pagePath : null;
    }

    /**
     * Open a page md file in the currently visible (active) note panel's sidepanel.
     * No note switching or outliner navigation — just opens the md.
     */
    async openPageInCurrentPanel(filePath: string): Promise<void> {
        // Find the currently visible panel
        for (const [, entry] of this.openPanels) {
            if (entry.panel.visible && entry.openPage) {
                await entry.openPage(filePath);
                return;
            }
        }
        // Fallback: use the first panel with openPage
        for (const [, entry] of this.openPanels) {
            if (entry.openPage) {
                entry.panel.reveal(vscode.ViewColumn.One);
                await entry.openPage(filePath);
                return;
            }
        }
    }

    /**
     * spec 20261217-1248-desktop-standalone-files D5: a page md of THIS note (opened from Finder in the desktop app) in that
     * note's side panel — not the panel another window shows (openPageInCurrentPanel). Nothing when the note is not open.
     */
    async openPageInNote(folderPath: string, filePath: string): Promise<void> {
        const entry = this.openPanels.get(folderPath);
        if (!entry || !entry.openPage) { return; }
        entry.panel.reveal(vscode.ViewColumn.One);
        await entry.openPage(filePath);
    }

    async navigateToLink(folderPath: string, params: { outFileId?: string; nodeId?: string; pageId?: string; mdFileId?: string; fileId?: string; canvasId?: string }): Promise<void> {
        const entry = this.openPanels.get(folderPath);
        if (!entry) return;
        entry.panel.reveal(vscode.ViewColumn.One);
        if (params.canvasId) {
            // spec 20261201-1713-canvas D4: canvas link。path は getCanvasFilePath（note 直下に clamp — 外は null）で解決し、
            // 実体が無いものは開かない。開くのは webview の notesOpenFile 経路（md link と同じ受け口）。
            // spec 20261208-1235-canvas-as-attachment D7: ツリーに無いキャンバス（md・ノードのもの — note の直下）も開く
            const canvasPath = entry.fileManager.getCanvasFilePath(params.canvasId);
            if (!canvasPath || !fs.existsSync(canvasPath) || !entry.fileManager.isNoteCanvasPath(canvasPath)) {
                vscode.window.showWarningMessage('In-app link: canvas not found in this note');
                return;
            }
            entry.postMessage({
                type: 'notesNavigateInAppLink',
                mdFilePath: canvasPath,
            });
            return;
        }
        if (params.fileId) {
            // FR-FV-09 file link: path 解決は getTreeFilePath のみ（safeResolveUnderDir clamp 内蔵 —
            // 新分岐で path.join を直接書かない。不変条件 8 / generator_failures 2026-08-05）。
            const filePath = entry.fileManager.getTreeFilePath(params.fileId);
            if (!filePath || !fs.existsSync(filePath)) {
                vscode.window.showWarningMessage('In-app link: file not found in this note');
                return;
            }
            // md link 分岐と同型の belt-and-suspenders（clamp の二重防御）
            const mainFolder = entry.fileManager.getMainFolderPath();
            if (safeResolveUnderDir(mainFolder, path.relative(mainFolder, filePath)) === null) {
                vscode.window.showWarningMessage('Invalid in-app link (path outside note folder)');
                return;
            }
            // spec 20261211-0047-back-forward-browser-like D1: ツリーの添付の click（openTreeFileExternal）と同じく Recent に記録し（note 面の
            // viewer = main。外のアプリで開いても記録 — FR-RCT-03）、画面へ送る（webview の Back / Forward の道は Recent に積まれたもので伸びる）
            entry.fileManager.recordViewerFileHistory(filePath, 'main');
            // viewer 対象なら note 面 viewer（例外/50MB 超/対象外は openExternal に縮退 — FR-FV-07/ARCH-5）
            if (!this.tryShowNoteViewer(entry.panel, entry, filePath)) {
                await vscode.env.openExternal(vscode.Uri.file(filePath));
            }
            entry.postMessage({
                type: 'notesFileListChanged',
                fileList: entry.fileManager.listFiles(),
                structure: entry.fileManager.getStructureForWebview(),
                currentFile: entry.fileManager.getCurrentFilePath(),
                noteFolderName: path.basename(folderPath),
            });
            return;
        }
        if (params.mdFileId) {
            // FR-B11 md link: host 側で絶対パスに解決して渡す（webview は id → path を解決できない）。
            // webview 側で sidepanel を閉じてから notesOpenFile 経路（md は JSON.parse に流れない）で開く
            const mdFileId = params.mdFileId.replace(/\.md$/i, '');
            // TASK-09: mdFileId は外部入力（手貼りリンク）。note フォルダ外への traversal は
            // resolveMdFilePath 側で basename に clamp されるが、二重防御でここでも検証し
            // note 外に解決されたら開かない（belt-and-suspenders）。
            const mdFilePath = entry.fileManager.getMdFilePath(mdFileId);
            const mainFolder = entry.fileManager.getMainFolderPath();
            if (safeResolveUnderDir(mainFolder, path.relative(mainFolder, mdFilePath)) === null) {
                vscode.window.showWarningMessage('Invalid in-app link (path outside note folder)');
                return;
            }
            entry.postMessage({
                type: 'notesNavigateInAppLink',
                mdFilePath,
            });
            return;
        }
        entry.postMessage({
            type: 'notesNavigateInAppLink',
            outFileId: params.outFileId,
            nodeId: params.nodeId,
        });
    }

    /**
     * Get the main folder path of the active (visible) notes panel.
     * Used by fractal.cleanUnusedFilesInNote command.
     */
    getActiveMainFolderPath(): string | null {
        // Try to find the currently visible panel
        for (const [folderPath, entry] of this.openPanels) {
            if (entry.panel.visible) {
                return folderPath;
            }
        }
        // Fallback: if no panel is visible but panels exist, use the first one
        if (this.openPanels.size > 0) {
            return Array.from(this.openPanels.keys())[0];
        }
        return null;
    }
}

/**
 * md editor 内 subpage リンク → Notes ツリー D&D の host 実処理（sprint 20260819-210558 TASK-01 で seam 化）。
 * platform メソッド notesRegisterSubpageFromMd から委譲される（unit spec が直接駆動できる export seam —
 * inline closure は behavioral TC を書けない: designer_failures 2026-08-07 の教訓）。
 */
/**
 * tree md item → main pane md への subpage リンク化（sprint 20260820-063902 TASK-02 で seam 化）。
 * platform メソッド linkMdAsSubpageForNotesMd から委譲（inline closure は behavioral TC 不能）。
 * cur が this-note 外（Recent 経由の別 note md）なら cur の隣へ**随伴転送**（FR-ACC-03）。
 */
export function linkMdAsSubpageForNotesMdCore(
    fileManager: NotesFileManager,
    senderRef: NotesSender,
    filePath: string,
    mdFileId: string | null
): void {
    const cur = fileManager.getCurrentFilePath();
    if (!cur || !cur.endsWith('.md')) return;
    if (!fs.existsSync(filePath)) return;
    if (path.resolve(filePath) === path.resolve(cur)) return; // 自分自身へのリンクは無意味
    try {
        const content = fs.readFileSync(filePath, 'utf8');
        // TASK-16 (US-09 cross-note): main pane は Recent 履歴経由で別 note / note 外の
        // md を開きうる。cur が this-note（mainFolder）外なら、リンク + ツリー除去でなく
        // **cur の隣へ随伴転送**する（相手側に実体を渡す。this-note のツリーは触らない = 所有不変）
        const mainFolder = fileManager.getMainFolderPath();
        const curInThisNote = !path.relative(mainFolder, path.resolve(cur)).startsWith('..');
        // spec linkedfd-copy-only D1/D2（W13）: linkedfd の md へ送るなら境界をまたぐので複製（cur の隣へ随伴転送）。
        // 相対リンクにすると linkedfd の md が Fractal の md を指し、1 つの実体をツリーと linkedfd が共有してしまう
        const crossesBoundary = crossesLinkedfdBoundary(linkedfdRootsOf(fileManager), filePath, cur);
        if (!curInThisNote || crossesBoundary) {
            // spec 20261119-1746 N23: md の 📎 の HTML も参照先ごと運ばれる。運べなかった分は drop ぶんまとめて 1 回知らせる
            const mdHtml: HtmlAssetOutcome[] = [];
            const r = transferMdWithAssets(filePath, makeTransferCoords(mdCoords(filePath), mdCoords(cur)), undefined, { htmlResults: mdHtml });
            senderRef.postMessage({
                type: 'insertSubpageLink',
                markdownPath: r.newName,
                title: resolveSubpageTitle(content, r.newName),
            });
            queueHtmlAssetResults(mdHtml);
            return;
        }
        const relPath = path.relative(path.dirname(cur), filePath).replace(/\\/g, '/');
        senderRef.postMessage({
            type: 'insertSubpageLink',
            markdownPath: relPath,
            title: resolveSubpageTitle(content, path.basename(filePath)),
        });
        // US-09: subpage 化したらツリーから md エントリを除去（ファイル実体・ファイル名は不変。
        // notesImportMdIntoOut の「画面のエントリは消す・物理は消さない」と同じ方針）
        // （linkedfd の境界をまたぐ場合は上の複製の分岐で return 済み = 元のツリー項目は残る）
        if (mdFileId) {
            fileManager.unregisterMdFromStructureOnly(mdFileId);
            senderRef.postMessage({
                type: 'notesFileListChanged',
                fileList: fileManager.listFiles(),
                structure: fileManager.getStructureForWebview(),
                currentFile: fileManager.getCurrentFilePath(),
            });
        }
    } catch (e) {
        console.error('[Notes] linkMdAsSubpageForNotesMd error:', e);
    }
}

// spec 20261216-0102-mcp-remaining-parity D1: md の subpage リンク → ツリー（registerSubpageFromMdCore）と、その複数（registerMdLinksToTreeBatch）は
// 正典 notes-message-handler へ移した（MCP の fractal_attach relink も同じ関数）。ここは前の import 先を保つための再 export
export { registerSubpageFromMdCore, registerMdLinksToTreeBatch } from './shared/notes-message-handler';
