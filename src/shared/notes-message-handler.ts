import * as fs from 'fs';
import * as path from 'path';
import { ExportNode } from './folder-export';
import { NotesFileManager, parseCanvasText } from './notes-file-manager';
import { historyPaneOf } from './history-store';
import { resolveSubpageTitle, saveDroppedMdAsSubpage } from './md-subpage-utils';
import { importMdFiles } from './markdown-import';
import { OutlinerClipboardStore, ClipboardNodeData } from './outliner-clipboard-store';
import * as crypto from 'crypto';
import { walkFolderCount, walkFolderEntries, copyFolderRecursive, DirWalkEntry } from './folder-copy-engine';
import { handlePageAssets, handleImageAssets, handleFileAsset, copyImageAssets, moveImageAssets, resolveCrossPasteCut, runMdIntoOutlinerPaste, generateUniqueFileNamePreserving, copyEntityWithUniquify, copyFileEntity, HtmlAssetOutcome, transferMdWithAssets, noteCoords, adjacentCoords, mdCoords, makeTransferCoords, TransferCoords, MdPasteAssetReport, duplicateMdEntity, extractMdClipFileLinks, mdOutsideOutcome } from './paste-asset-handler';
import { isHtmlFileName, htmlDestAdjacent, htmlDestForNote, transferHtmlWithAssets, HtmlTransferResult, HtmlDest, countLocalRefsInContent } from './html-asset-transfer';
import { notifyHtmlAssetResults, queueHtmlAssetResults, notifyDropWithoutPath } from './html-asset-notify';
import { emptyCleanupReport, planSourceCleanup } from './notes-asset-mover';
import { verifyMovedCopy } from './moved-copy-check';
import type { BodyDigest, MovedCopy } from './moved-copy-check';
import { sourceCleanupWarnings } from './cleanup-reasons';
import { checkBatchLimit, BatchLimitVerdict, FOLDER_IMPORT_MAX_FILES, FOLDER_IMPORT_MAX_DEPTH, computeHtmlClosure, hasNonClosureDescendant, FolderImportEntry, walkFolderForImport } from './folder-import';
import { safeResolveUnderDir, safeResolveUnderFolderRoot } from './path-safety';
import { readFolderViewExpanded, saveFolderViewExpanded, readFolderViewShowHidden, saveFolderViewShowHidden } from './folderview-state';
import { classifyRenameTarget, renameThroughFreeName } from './case-only-rename';
import { isViewerTarget } from './viewer-target';
import { resolveFilesDir, resolveFilesDirForMd, resolveImagesDir, resolveImagesDirForMd, resolvePagesDir } from './flat-layout';
import { handleExportMindmap } from './mindmap-export-host';
import { translateText, TRANSLATE_LANGUAGES } from './aws-translate';
import { handleTranslateRequest } from './translate-host';
import { setTranslateLangs } from './translate-langs';
import { processDropFilesImport, processDropVscodeUrisImport, DropImportItem, droppedUriToFsPath, DroppedFolderPayload, materializeDroppedFolder, expandDroppedPathsToFiles } from './drop-import';
import { setFirstH1, writeFileIfChanged, extractFirstH1 } from './md-h1-utils';
import { buildFileLinkMarkdown, insertNodeAtDropPosition, createPageMdFile, syncPageH1FromNodeText, duplicateTreeItemEntity, importCanvasItemIntoOutCore, importOutCanvasNodeAsTreeItemCore, buildCanvasNode, readOutForRewrite, importMdItemAsPageCore, importCanvasItemAsNodeCore, insertDropResultsIntoOutData } from './notes-ops-core';
// spec 20261208-1235-canvas-as-attachment: md・ノードのキャンバスの正典（作る・読む・解決・写す）
import {
    isNewCanvasId, isCanvasIdSegment, isCanvasLinkUrl, canvasNoteDirForMd, resolveCanvasLinkFromMd, canvasIdInNoteRoot, canvasSubpageLabel,
    buildCanvasSubpageLink, relCanvasUrl, readCanvasTitle, nodeCanvasIdOf, createAttachedCanvasFileAt, copyCanvasAsAttachment, resolvePastedNodeCanvas,
    setCanvasTitleAt,
} from './canvas-attachment';
// spec 20261027-1700-mcp-full-ops D1: 正典は notes-ops-core（MCP も同じ関数を呼ぶ）。既存の import 先を保つため re-export する
export { buildFileLinkMarkdown, insertNodeAtDropPosition };
// spec 20261215-1541-mcp-canvas-write D7: md のキャンバスを作る・ノードのキャンバスの題の正典は canvas-attachment（MCP の fractal_canvas /
// fractal_modify も同じ関数を通す）。createCanvasForMd は前の import 先も保つ
import { createCanvasForMd, nodeCanvasFileAt } from './canvas-attachment';
export { createCanvasForMd };
import { removeMdAnchorAndEcho } from './md-anchor-remove';
import { linkedfdRootsOf, linkedfdRootOf, crossesLinkedfdBoundary } from './linkedfd-boundary';
import { ExportOptions } from './md-export-core';
import { t } from '../i18n/messages';
import {
    resolveCanvasLinks, resolveCanvasPastePaths, resolveCanvasLinkTargetPath, saveCanvasImageFile,
    saveCanvasFileData, resolveCanvasFileSrc, resolveCanvasFiles, listCanvasLinkCandidates,
    CanvasPasteImageTarget, CanvasPathLink, CanvasLinkCandidate, readCanvasExportImages,
    resolveCanvasFileLinkPath, resolveCanvasPageLinkPath,
} from './notes-canvas-host';
// spec 20261208-1211-canvas-selection-image: 選んだもの・全体の画像のコピー / 保存・PDF として保存（spec 20261213-2155-canvas-export-whole —
// VS Code 単体の canvas と同じ関数）
import { handleCanvasImageExport, defaultNotesExportDir } from './canvas-image-export-host';
// spec 20261207-1143-canvas-icon-libraries: アイコン集の正典（VS Code 単体の canvas と同じ関数）
import { listCanvasIconLibraries, readCanvasIconThumbs, placeCanvasIcon } from './canvas-icon-libraries';
// spec 20261207-1302-outliner-db-link: DB リンク列の相手の候補・ノードの一覧の正典（VS Code 単体の .out と同じ関数）
import { listDbLinkCandidates, resolveDbLinkTargets } from './outliner-dblink-host';
// spec 20261211-1033-db-relations-two-way: DB リンク（双方向）のつながり（中間のファイル outline.relations）の正典（VS Code 単体の .out と同じ関数）
import { handleRelationsMessage, relationFailureNeedsNotice, deliverColumnChange, resolveNodeLinkInNote, RelationsHostCtx } from './outline-relations-host';
// spec 20261201-1713-canvas: canvas の正典（画像の src の一覧 — 中身だけ届いた D&D の件数）
// eslint-disable-next-line @typescript-eslint/no-var-requires
const canvasModelCjs = require('./canvas-model');
// In-App リンクの正典（spec 20261207-0011 D11: ツリーのコピー → キャンバスのリンクカード。ツリーの Copy In-App Link と同じ組み方）
// eslint-disable-next-line @typescript-eslint/no-var-requires
const InAppLinkCjs = require('./inapp-link-utils');

/**
 * Webview へのメッセージ送信インターフェース
 * VSCode: panel.webview.postMessage()
 * Electron: win.webContents.send('host-message', ...)
 */
export interface NotesSender {
    postMessage(message: unknown): void;
}

/**
 * プラットフォーム固有アクションのインターフェース
 */
/**
 * §4-2 rev2（TASK-45）: 種別混在の結合 batch の 1 item（webview が `seq` 順に結合済み）。
 *
 * FR-FDP-03 / ADRL-0125（TASK-04）: **判別可能 union** にした。旧実装は単一 interface +
 * allowlist で、未知 kind を `continue` で黙って捨てる構造だった（B-6 の host 側実体）。
 * union にすると新しい kind を足したときの分岐漏れが**コンパイル時に落ちる**。
 * md / file 枝の既存フィールドは 1 つも縮めない（NFR-FDP-07 / TC-KIND-3）。
 */
export type TreeBatchKind = 'md' | 'file' | 'folder' | 'canvas';
export type TreeBatchItem =
    | { kind: 'md'; id: string; /** md のみ（subpage リンク挿入に必要） */ filePath?: string | null }
    | { kind: 'file'; id: string; filePath?: string | null }
    | { kind: 'folder'; id: string; filePath?: string | null }
    // spec 20261201-1713-canvas（ADRL-0125）: canvas の枝。ツリーの中の移動・複製は 1 件と同じ経路（L-20261105）。
    // spec 20261208-1235-canvas-as-attachment D8: outliner・md へも md の項目と同じ規則で動く（同じ note = 移動 / 別の note = 複製）。
    // linkedfd へは運ばない（受け手が kind_unsupported として集計に数える）
    | { kind: 'canvas'; id: string; filePath?: string | null };

/** 網羅検査（union に kind を足して分岐を書き忘れるとここで型エラーになる）。 */
export function assertNeverKind(x: never): never {
    throw new Error(`unhandled TreeBatchItem kind: ${JSON.stringify(x)}`);
}

/**
 * webview 境界の未検証入力を union に落とす（FR-FDP-03 / TASK-04）。
 * **境界で 1 回だけ検証する**のが正しい置き場所で、以降は型が保証する。
 * 不正なら `null` を返し、呼び出し側が不受理として扱う（黙って既定値に倒さない）。
 */
export function asTreeBatchKind(raw: unknown): TreeBatchKind | null {
    return (raw === 'md' || raw === 'file' || raw === 'folder' || raw === 'canvas') ? raw : null;
}

export interface NotesPlatformActions {
    /** 外部リンクをブラウザで開く */
    openExternalLink(href: string): void;
    /** FR-FV-07: viewer「OS で開く」フォールバック（fs パスを openExternal）— sprint 20260815-075428 */
    openViewerFallback?(filePath: string): void;
    // FR-FV-08: viewer ツールバー 4 アクション（sprint 20260815-075428 再オープン）。
    // 実 vscode API（openWith / clipboard / showSaveDialog）依存のため provider 側で実装する。
    /** 新しいタブで開く（kind → viewerViewType で customEditor を選択） */
    viewerOpenInNewTab?(filePath: string, kind?: string): void;
    /** ファイルの絶対パスをクリップボードへ */
    viewerCopyPath?(filePath: string): void;
    /** In-App link（fractal://note/{folder}/file/{id}）を md リンク形式でクリップボードへ */
    viewerCopyInAppLink?(filePath: string): void;
    /** 単品エクスポート（保存ダイアログ → コピー） */
    viewerExportFile?(filePath: string): void;
    /** FR-RR-06: fractal.resourceRoots の settings を開く */
    openResourceRootsSettings?(): void;
    /** FR-MG-03/05/07: 起動時移行ゲートで移行を実行（backup→validate→execute→成功で reopen / 失敗で通知） */
    runFlatMigration?(): void;

    // FR-EX-01/03: md export bundle。フォルダ選択ダイアログ + fs 書き出し（VS Code 依存）。
    exportBundle?(rootMdAbs: string, options: ExportOptions): void;
    // FR-PDF-08: md → PDF export。VS Code 依存（deps 生成 + panel 供給）は provider 実装側。
    // optional（exportBundle と同型）: 未実装 provider では case で no-op になり落ちない。
    exportPdf?(targetHint?: string): void;
    /** FR-RR-04: notes 本体 md open 時、その md の画像に許可範囲外があればフッター案内を送る */
    sendResourceAccessStatus?(filePath: string, mdBody: string): void;
    /** .md ファイルをエディタで開く (Electron: createWindow, VSCode: vscode.openWith) */
    openFileInEditor(filePath: string): void;
    /** サイドパネルでページを開く (lineNumber指定時はスクロール) */
    openPageInSidePanel(filePath: string, lineNumber?: number, query?: string, occurrence?: number): void;
    /** 画像挿入ダイアログ表示 */
    requestInsertImage(sidePanelFilePath: string): void;
    /** パネル折り畳み状態を永続化 */
    savePanelCollapsed(collapsed: boolean): void;
    /** spec 20261027-1142 D6: main md の outline を開いているかを note ごとに永続化 */
    saveMdOutlineOpen?(open: boolean): void;
    /** ノート共通の sidepanel md 幅を outline.note に保存 */
    saveNoteSidePanelWidth?(width: number): void;
    /** ノート共通の sidepanel TOC 幅を outline.note に保存 */
    saveNoteSidePanelOutlineWidth?(width: number): void;
    /** ページディレクトリ変更ダイアログ */
    requestSetPageDir(): void;
    /** 画像をディレクトリに保存してマークダウン挿入 */
    saveImageToDir(dataUrl: string, fileName: string, sidePanelFilePath: string): void;
    /** ファイルを画像ディレクトリにコピーしてマークダウン挿入 */
    readAndInsertImage(filePath: string, sidePanelFilePath: string): void;
    /** ファイル添付をディレクトリに保存してマークダウンリンク挿入 */
    saveFileToDir?(dataUrl: string, fileName: string, sidePanelFilePath: string): void;
    /** ファイル添付をコピーしてマークダウンリンク挿入 */
    readAndInsertFile?(filePath: string, sidePanelFilePath: string): void;
    /** FR-B07: sidepanel md への .md D&D → subpage 登録 */
    saveMdAsSubpageForSidePanel?(dataUrl: string, fileName: string, sidePanelFilePath: string): void;
    readMdAsSubpageForSidePanel?(filePath: string, sidePanelFilePath: string): void;
    /** ADR-008: Notes 内 .md エディタ用 — _notes_md/images/ に保存して挿入 */
    saveMdImageToDir?(dataUrl: string, fileName: string): void;
    /** ADR-008: Notes 内 .md エディタ用 — _notes_md/images/ にコピーして挿入 */
    readAndInsertMdImage?(filePath: string): void;
    /** ADR-008: Notes 内 .md エディタ用 — _notes_md/files/ に保存して挿入 */
    saveMdFileToDir?(dataUrl: string, fileName: string): void;
    /** FR-B07: Notes md メインペインの .md D&D → subpage 登録（同階層コピー + insertSubpageLink 返信） */
    saveMdAsSubpageForNotesMd?(dataUrl: string, fileName: string): void;
    readMdAsSubpageForNotesMd?(filePath: string): void;
    /** FR-B09: ファイルツリー md → md editor D&D（コピーせず既存 md への subpage リンクを返信。
     *  US-09: mdFileId 指定時はツリーから md エントリを除去 = 真の subpage 化） */
    linkMdAsSubpageForNotesMd?(filePath: string, mdFileId?: string | null): void;
    /** TASK-17: ツリー md → sidepanel md D&D（同一 note = リンク+除去 / 別 note = 複製） */
    linkMdAsSubpageForSidePanel?(filePath: string, mdFileId: string | null, sidePanelFilePath: string): void;
    /** ADR-008: Notes 内 .md エディタ用 — _notes_md/files/ にコピーして挿入 */
    readAndInsertMdFile?(filePath: string): void;
    /** v0.207.82: Notes 内 .md エディタ用 — メインペインステータスバーへ画像/ファイル保存先を送出 */
    sendMdDirStatus?(): void;
    /** v0.207.82: Notes 内 .md エディタ用 — webview 内で相対画像 URL を解決するための base URI */
    getMdDocumentBaseUri?(filePath: string): string;
    /** v0.207.86: Notes 内 .md メインペインの cmd+/ → Add Page — <_notes_md>/pages/<unique>.md を作成 */
    notesMdCreatePageAuto?(currentMdFilePath: string): void;
    /** v0.207.86: Notes 内 .md メインペインの cmd+/ → Add Page で linkName を H1 に同期 */
    notesMdUpdatePageH1?(currentMdFilePath: string, relativePath: string, h1Text: string): void;
    /** v0.207.86: Notes 内 .md メインペインからのリンククリック (plain) — sidepanel で開く */
    notesMdOpenLink?(currentMdFilePath: string, href: string): void;
    /** v0.207.86: Notes 内 .md メインペインからのリンククリック (cmd/ctrl+click) — 新タブ standalone で開く */
    notesMdOpenLinkInTab?(currentMdFilePath: string, href: string): void;
    /** v0.207.88: Notes 内 .md メインペインヘッダーの「新タブで開く」ボタン — 自身を standalone editor で開く */
    notesMdOpenSelfInNewTab?(currentMdFilePath: string): void;
    /** v0.207.82: Notes 内 .md メインペインの open hook — sidepanel パターンで TextDocument 開き + FileSystemWatcher 起動 */
    mdMainOpened?(filePath: string): void;
    /** v0.207.82: Notes 内 .md メインペインの close hook — TextDocument / watcher を破棄 */
    mdMainClosed?(): void;
    /** v0.207.82: Notes 内 .md auto-save 経路 — TextDocument バッファ経由で書く (sidepanel と同じ) */
    mdMainSave?(filePath: string, content: string): Promise<void> | void;
    /** MD-45: drawio dataUrl を fileDir に保存して `![]()` 挿入 */
    saveDrawioToDir?(dataUrl: string, fileName: string, sidePanelFilePath: string): void;
    /** MD-45 (URI 経路): drawio ファイルを fileDir にコピーして `![]()` 挿入 */
    readAndInsertDrawio?(filePath: string, sidePanelFilePath: string): void;
    /** MD-47: Cmd+/ → Insert Drawio Diagram → InputBox → fileDir/<name>.drawio.svg 生成 + 挿入 */
    requestCreateDrawio?(sidePanelFilePath: string): void;
    createPageAutoForSidePanel?(sidePanelFilePath: string): void;
    sidePanelNavigateBack?(sidePanelFilePath: string): void;
    sidePanelNavigateForward?(sidePanelFilePath: string): void;
    /** サイドパネルの画像ディレクトリ情報を送信 */
    sendSidePanelImageDir(sidePanelFilePath: string): void;
    /** サイドパネルファイルを保存 */
    saveSidePanelFile(filePath: string, content: string): Promise<void>;
    /** サイドパネルのリンクを処理 */
    handleSidePanelOpenLink(href: string, sidePanelFilePath: string): void;
    /**
     * サイドパネルの md のリンクの Cmd/Ctrl+Shift+クリック（新しいタブ）。リンクは sidePanelFilePath（その md）から解き、メインペインの md の
     * 新しいタブ（notesMdOpenLinkInTab）と同じ開き方をする（見出し `#…` だけはサイドパネルの中で動く）
     */
    handleSidePanelOpenLinkInTab?(href: string, sidePanelFilePath: string): void;
    /** サイドパネルファイルをテキストエディタで開く */
    handleSidePanelOpenInTextEditor?(sidePanelFilePath: string): void;
    /** サイドパネルが閉じられた */
    handleSidePanelClosed(): void;
    /** sprint 20260723-233506: タブ切替の flush（fileManager.flushSave）。NFR-TAB-03 */
    flushActiveForTab?(): void;
    /** sprint 20260723-233506: タブ復帰でサイドパネルを復元（sidePanel.openFile(fp,false,true)）。FR-TAB-06 */
    restoreSidePanelForTab?(filePath: string): void;
    /**
     * sprint 20260723-233506: サイドパネル「Open in tab」等から .md を webview 内タブで開く（FR-TAB-02）。
     * sprint 20260906-024639 (FR-FTB-02): `kindHint='file'` で **kind='file' のタブ**（viewer 素材つき）を要求できる。
     * 省略時は従来どおり拡張子で md/.out に落ちる（既存 3 呼び出し元の挙動は不変）。
     * 戻り値 = タブを開いたか（false = viewer 非対象 / 50MB 超で縮退すべき → 呼び出し側が OS 既定アプリへ）。
     */
    openFileInWebviewTab?(filePath: string, kindHint?: 'file'): boolean | void;
    /** FR-CT-04 / FR-TF-10 rev: tree の file item を kind='file' タブで開く（id のみ受ける・解決は host）。 */
    openTreeFileInTab?(id: string, sender: NotesSender): void | Promise<void>;
    /** FR-ONT-02: outliner node の 📎 file 添付を kind='file' タブで開く（nodeId のみ受ける）。 */
    openNodeFileInTab?(nodeId: string, outFilePath: string, sender: NotesSender): void | Promise<void>;
    /**
     * spec 20261211-0047-canvas-sidepanel-open D1 / D2: ファイル（絶対パス — 呼ぶ側が note の中の実体か確かめたもの）をサイドパネルの
     * ビューアで開く（outliner の 📎 と同じ sidePanel.tryOpenViewerPanel。見られないもの・50MB 超は OS の既定のアプリ）
     */
    openFileInSidePanel?(absPath: string, sender: NotesSender): void | Promise<void>;
    /** outliner node subtree の Export bundle（FR-EB）。dialog + 出力は export-bundle-host */
    exportOutlinerNodesBundle?(args: { nodeId: string; nodes: unknown[]; srcOutDir: string; srcPagesDir: string; srcFileDir: string }): void;
    /** サイドパネルの sendToChat を処理（テキストエディタで開いて行選択） */
    sendToChatFromSidePanel?(sidePanelFilePath: string, startLine: number, endLine: number, selectedMarkdown: string): Promise<void>;
    /** .outファイルをテキストエディタで開く */
    openInTextEditor?(): void;
    /** .outファイルパスをクリップボードにコピー */
    copyFilePath?(): void;
    /** ページファイルパスをクリップボードにコピー */
    copyPagePaths?(paths: string[]): void;
    /** 外部エディタでファイルを開く */
    openFileExternal?(filePath: string): void;
    /** 最後に開いたファイルを記録 */
    saveLastOpenedFile?(filePath: string): void;
    /** ファイル検索 */
    searchFiles?(query: string): void;
    /** S3同期（バックアップ） */
    s3Sync?(bucketPath: string): void;
    /** S3リモート全削除＋アップロード */
    s3RemoteDeleteAndUpload?(bucketPath: string): void;
    /** S3ローカル全削除＋ダウンロード */
    s3LocalDeleteAndDownload?(bucketPath: string): void;
    /** S3ステータス取得（認証情報の有無、バケットパス） */
    s3GetStatus?(): void;
    /**
     * spec 20261214-0000-gdrive-sync: Google Drive（host が notesGDriveStatus で状態を返す — 使えるか・ログイン・アカウント・note の Drive のフォルダ）。
     * 同期・Remote Delete & Upload・Local Delete & Download は note の Drive のフォルダ（outline.note の googleDriveFolder）で、進捗は S3 と同じ
     * notesS3Progress
     */
    gdriveGetStatus?(): void;
    gdriveSignIn?(): void;
    gdriveSignOut?(): void;
    gdriveSync?(): void;
    /** Drive のフォルダがまだ無い note の同期をはじめる（Fractal/<ノート> を作る — 同じ名前のノートがもうあれば聞く: D7） */
    gdriveStart?(): void;
    gdriveRemoteDeleteAndUpload?(): void;
    gdriveLocalDeleteAndDownload?(): void;
    /** 同期先の設定を開く（'s3' = そのノートの Fractal の設定の画面の S3 の場所の欄 / 'gdrive' = 自分の Google のクライアント） */
    openSyncSettings?(kind?: string): void;
    /**
     * spec 20261214-1335-sync-global-defaults D2・D5: Tools タブの同期の欄の「このノート」（host が notesSyncSettings で状態を返す）。このノートの
     * 自動同期の上書き（'inherit' / 'on' / 'off' — この PC だけ）・全体の同期先に合わせる。「S3 / Google Drive にあるノートを開く」は Tools タブから
     * 外した（2026-12-14 の決定 — Fractal の道具: Notes の一覧の見出し・コマンド・デスクトップ版の File のメニュー）
     */
    syncGetSettings?(): void;
    syncSetAutoOverride?(value: unknown): void;
    syncAdoptGlobal?(): void;
    /** Fractal/ の下のノートのフォルダの一覧（notesGDriveNotes で返す） */
    gdriveListNotes?(): void;
    /** Fractal/<name>/ を作って、この note の同期先にする */
    gdriveCreateNoteFolder?(name: string): void;
    /** Fractal/ の下のある（ほかの端末の同じ note の）フォルダを、この note の同期先にする */
    gdriveUseNoteFolder?(folderId: string): void;
    /** この note の同期先を Drive から外す（S3 の s3BucketPath に戻る） */
    gdriveUnlink?(): void;
    /** この note の Drive のフォルダが見えない・ゴミ箱の中 — つなぎ直す（見えればそのまま・見えなければ外して同期をはじめ直す） */
    gdriveRelink?(): void;
    /** Outlinerノード画像保存 */
    saveOutlinerImage?(nodeId: string, dataUrl: string, fileName: string): void;
    /** .mdファイルインポートダイアログ表示 */
    importMdFilesDialog?(targetNodeId: string | null, sender: NotesSender): void;
    /** 任意ファイルインポートダイアログ表示 */
    importFilesDialog?(targetNodeId: string | null, sender: NotesSender): void;
    /** FR-OIF-01: フォルダインポートダイアログ表示（階層 node で再現） */
    importFolderDialog?(targetNodeId: string | null, sender: NotesSender): void;
    /** FR-EXF-01: node 木をフォルダ＆ファイル構成で書き出す（出力先 dialog + 出力は host 側） */
    exportOutlinerFolder?(args: {
        tree: ExportNode[];
        srcOutDir: string;
        srcPagesDir: string;
        srcFileDir: string;
        srcImageDir: string;
    }): void;
    /** ファイル添付を開く */
    openAttachedFile?(nodeId: string, outFilePath: string, sender: NotesSender): void;
    /** FR-NT-03: note タイトル変更後に Notes Folder ツリービューを更新する */
    refreshNotesFolderTree?(): void;
    /** FR-FR-01: ファイル添付を OS ファイラ (Finder) で選択状態表示する */
    revealAttachedFileInOS?(nodeId: string, outFilePath: string, sender: NotesSender): void;
    /** FR-FR-02: md ページ実体を OS ファイラ (Finder) で選択状態表示する */
    revealPageInOS?(nodeId: string, fileManager: NotesFileManager, sender: NotesSender): void;
    /** FR-MV-01: Notes タブの項目を別 Note へ移動 (QuickPick で移動先選択) */
    moveItemToOtherNote?(itemId: string, fileManager: NotesFileManager, sender: NotesSender): void;
    /** FR-OL-COPYPATH-1: ファイル添付ノードの絶対 path を OS clipboard へコピー */
    copyAttachedFilePath?(nodeId: string, outFilePath: string, sender: NotesSender): void;
    /** 画像 fullscreen overlay: 画像をピクセルとして OS clipboard へコピー */
    copyImageToClipboard?(absPath: string): void;
    /** 画像 fullscreen overlay: 画像を新規タブで開く */
    openImageInNewTab?(absPath: string): void;
    /** .drawio.svg/.png を外部アプリで開く（mac: draw.io Desktop 優先 → OS デフォルト fallback） */
    openDrawioExternal?(absPath: string): void;
    /** v0.207.48: 複数ノードの添付 file path を改行区切りで OS clipboard へコピー */
    copyAttachedFilePaths?(nodeIds: string[], outFilePath: string, sender: NotesSender): void;
    /** FR-OCM-01 (sprint 20260818-183407): page/file 混在の統合パスコピー（entries = document order） */
    copyNodePaths?(entries: Array<{ kind: 'page'; pageId: string } | { kind: 'file'; nodeId: string } | { kind: 'canvas'; nodeId: string }>, outFilePath: string, sender: NotesSender): void;
    /** FR-MDM-01 (sprint 20260818-183407): md リンクの Copy Path（normal=URL そのまま / md・file=絶対化 + clamp） */
    copyLinkPath?(href: string, kind: string, mdFilePath: string, sender: NotesSender): void;
    /** FR-MDM-03 (sprint 20260818-183407): md/subpage/file リンクだけフルパス化した md を clipboard へ */
    copyMdWithFullPaths?(markdown: string, mdFilePath: string, sender: NotesSender): void;
    /** FR-MDM-02 (sprint 20260818-183407): subpage/file リンクの実体複製（DuplicationCore）。結果は duplicateLinkEntityResult（destination echo back） */
    duplicateLinkEntity?(href: string, kind: string, mdFilePath: string, destination: string | undefined, sender: NotesSender): void;
    /** md / subpage / file リンクのリンク先を Reveal in Finder（clamp は copyLinkPath と同じ） */
    revealLinkTarget?(href: string, kind: string, mdFilePath: string): void;
    /** md の選択範囲（リンクを含む）を Export bundle（選択範囲を 1 本の md に）/ Export folder（入れ子 = フォルダ木） */
    exportMdSelectionBundle?(markdown: string, mdFilePath: string, options: ExportOptions): void;
    exportMdSelectionFolder?(markdown: string, mdFilePath: string): void;
    /** llms.txt 風 subtree コピー (MD pages) — tree.children を再帰し pageId→絶対パスを解決 */
    copyLlmsTxtMdTree?(tree: unknown, outFilePath: string, sender: NotesSender): void;
    /** llms.txt 風 subtree コピー (file attachments) — tree.children を再帰し filePath→絶対パスを解決 */
    copyLlmsTxtFileTree?(tree: unknown, outFilePath: string, sender: NotesSender): void;
    /** llms.txt 風 subtree コピー (MD pages + file attachments) — 同一ノードに両方ある場合は 2 本 bullet */
    copyLlmsTxtBothTree?(tree: unknown, outFilePath: string, sender: NotesSender): void;
    /** アプリ内リンクナビゲーション */
    navigateInAppLink?(href: string): void;
    // ── spec 20261201-1713-canvas ──
    /** 登録した全 Notes フォルダ（D10: canvas のリンクカード・パスの貼り付けは全一覧の和集合で解決）。無ければこの note だけ */
    getAllNoteFolders?(): string[];
    /** canvas の画像の相対パス（item.src）の基点 URL（webview から見た canvas の dir。末尾 / なし） */
    getCanvasImageBaseUri?(canvasFilePath: string): string;
    /** spec 20261207-1143-canvas-icon-libraries D1: 設定 fractal.canvas.iconLibraries の値（中身の検査は正典 canvas-icon-libraries） */
    getCanvasIconLibraries?(): unknown;
    /** アイコンの一覧の「設定を開く」（設定 fractal.canvas.iconLibraries を開く） */
    openCanvasIconSettings?(): void;
    // 「リンクを置く」の選択は canvas の中のポップアップ（round2 D5 — 候補は notesCanvasLinkCandidates。host の QuickPick は無い）
    /** リンク挿入ダイアログ表示 (サイドパネル editor 用) */
    requestInsertLink?(text: string, sender: NotesSender): void;
    /** FR-7: 手動クリーンアップコマンド (全 note 一気モード) */
    cleanupUnusedFilesAllNotes?(): Promise<void>;
    /** FR-7: 手動クリーンアップコマンド (自ノート限定モード) */
    cleanupUnusedFilesCurrentNote?(): Promise<void>;
    /** v9: MD paste with asset copy (cross-outliner/cross-note paste) */
    pasteWithAssetCopy?(markdown: string, sourceContext: any, sidePanelFilePath: string, destination?: string): void;
    /** outliner node paste の添付複製 (sprint 20260727-124904)。nodes は Store が真実 (message.nodes は Store miss 時の fallback リスト用)。destination は結果の宛先札 (FR-PDB-01) */
    pasteOutlinerNodesWithAssets?(plainText: string, nodes: unknown[], sidePanelFilePath: string, destination?: string, isCut?: boolean): void;
    /** HTML paste で MD に残った data:image/... を images/ に実体化し相対 path 化。destination は結果の宛先札 (FR-PDB-02) */
    extractDataUrlsInPastedMd?(markdown: string, sidePanelFilePath: string, destination?: string): void;
    /** v10: Get workspace config (for translate AWS credentials) */
    getWorkspaceConfig?(section: string): any;
    /** v10: Post message to webview (used in translate handler) */
    postMessage?(message: any): void;
    /** v10: Show quick pick for language selection */
    showQuickPick?(items: Array<{ label: string; description?: string }>, placeHolder: string): Promise<{ label: string; description?: string } | undefined>;
    /** v0.207.24: Update workspace config (for saving translate lang preferences) */
    updateWorkspaceConfig?(section: string, key: string, value: unknown): Promise<void>;
    /** v0.207.24: 翻訳結果を sidepanel の所属 outliner node に子 page として attach */
    saveTranslationToOutlinerNode?(sidePanelFilePath: string, translatedMarkdown: string, h1Title: string, sourceLang: string, targetLang: string): Promise<void>;
    /** v0.207.25: 任意の VSCode command を実行 (Tools tab → fractal.updateTranslateTerminology 等) */
    executeCommand?(command: string, ...args: unknown[]): Promise<unknown>;
    /** v12: D&D ファイルインポート（imageDrop = 画像の付き方 — spec 20261207-0013・drop-import の DropImageMode） */
    dropFilesImport?(items: DropImportItem[], targetNodeId: string | null, position: string, sender: NotesSender, imageDrop?: unknown): void;
    /** v12 拡張: VSCode Explorer D&D */
    dropVscodeUrisImport?(uris: string[], targetNodeId: string | null, position: string, sender: NotesSender, imageDrop?: unknown): void;
    /** v12: フォルダ D&D 拒否通知 */
    notifyDropFolderRejected?(folders: string[]): void;
    /** 2026-09-05 FR-DFI-01: Finder からのフォルダ drop（webview が中身を読んだ payload）→ Import folder 経路で drop 位置へ */
    dropFolderEntriesImport?(payload: DroppedFolderPayload, targetNodeId: string | null, position: string, sender: NotesSender): Promise<void> | void;
    /** v12: ファイルサイズ超過通知 */
    notifyDropFileTooLarge?(fileName: string): void;
    /** v0.207.96: Streaming D&D pipeline (files > 50MB). Routes all 5 dropStream* messages
     *  to a per-panel DropStreamHost on the platform side. */
    dropStreamMessage?(message: { type: string } & Record<string, unknown>): Promise<boolean> | boolean;
    /** タスクモード archive: 情報メッセージ表示 */
    showInformationMessage?(text: string): void;
    /** タスクモード archive: エラーメッセージ表示 */
    showErrorMessage?(text: string): void;
    /**
     * v0.207.77 (D&D Feature A): Notes 内 .md を別の .out item にドロップ → 当該 .out のトップに page-node を追加。
     *
     * 🔴 TASK-38（NFR-MSEL-03）: **成否を `boolean` で返す**（batch から呼ばれた時に失敗を集計へ届けるため）。
     * `suppressToast` = true なら失敗時の個別 popup を出さない（batch 経路は集計通知 1 回に一本化する）。
     */
    notesImportMdIntoOut?(mdFileId: string, targetOutId: string, sender: NotesSender, targetNodeId?: string | null, position?: string | null, suppressToast?: boolean): Promise<boolean> | boolean;
    /** TASK-19: md editor 内 subpage リンク → ツリー D&D（同一 note = 既存登録+アンカー除去 / 別 note = 複製登録） */
    notesRegisterSubpageFromMd?(payload: { href: string; sourceMdPath: string; title?: string }, parentId: string | null, index: number, sender: NotesSender): Promise<void> | void;
    /**
     * FR-T01 / FR-TF-01: Finder / VS Code Explorer から D&D。
     * kind:'md' = 各 md を新 id で複製登録 / kind:'file'（§4a）= bytes(base64) を files/ に tree file item 登録。
     */
    notesRegisterExternalMd?(
        items: { kind: string; name: string; content?: string; bytes?: string }[],
        parentId: string | null,
        index: number,
        sender: NotesSender
    ): Promise<void> | void;
    /** FR-TF-19 (§4m): outliner 📎 file node → md editor 添付（cross-note は §4l source orphan 契約） */
    attachOutNodeFileToMd?(payload: { outFileKey: string; nodeId: string }, sidePanelFilePath: string | null, sender: NotesSender): Promise<void> | void;
    /** FR-TF-19 (§4m): outliner page node → md editor subpage リンク */
    importOutPageNodeToMd?(payload: { outFileKey: string; nodeId: string; pageId: string; title?: string }, sidePanelFilePath: string | null, sender: NotesSender): Promise<void> | void;
    /** W8: outliner の複数選択 / bullet（x-fractal-out-node-assets）→ md editor。添付 1 件ごとに 1 行 1 リンク */
    attachOutNodeAssetsToMd?(payload: OutNodeAssetsPayload, sidePanelFilePath: string | null, sender: NotesSender): Promise<void> | void;
    /** FR-TF-19 (§4m): md 📎 リンク → 別 md editor へ添付移動 */
    attachMdFileLinkToMd?(payload: { href: string; sourceMdPath: string }, sidePanelFilePath: string | null, sender: NotesSender): Promise<void> | void;
    /** FR-TF-19 (§4m): md subpage リンク → 別 md editor へ移動 */
    linkMdSubpageToMd?(payload: { href: string; sourceMdPath: string; title?: string }, sidePanelFilePath: string | null, sender: NotesSender): Promise<void> | void;
    // ── W3: md の 📎 / subpage リンクの複数ドラッグ（payload = { sourceMdPath, items:[{kind,href,title?}] }。
    //    受け手 1 つにつき message 1 本。件数ゲート + 集計通知 1 回は provider の runPlatformBatch） ──
    /** W3: → 開いている md editor（main = currentFile / sidepanel = sidePanelFilePath） */
    attachMdLinksToMdBatch?(payload: unknown, sidePanelFilePath: string | null, sender: NotesSender): Promise<void> | void;
    /** W3: → 開いている outliner の drop 位置 */
    importMdLinksIntoOutBatch?(payload: unknown, outFileId: string, targetNodeId: string | null, position: string | null, sender: NotesSender): Promise<void> | void;
    /** W3: → ツリー（root / 余白 / folder 行 / file 行の前後） */
    notesRegisterFromMdLinksBatch?(payload: unknown, parentId: string | null, index: number, sender: NotesSender): Promise<void> | void;
    /** W3: → ツリーの md 行（末尾へ追記） */
    linkMdLinksIntoMdItemBatch?(payload: unknown, targetMdId: string, sender: NotesSender): Promise<void> | void;
    /** W3: → ツリーの `.out` 行（root 先頭へ） */
    importMdLinksIntoOutItemBatch?(payload: unknown, targetOutId: string, sender: NotesSender): Promise<void> | void;
    /** FR-TF-17 (§4k): VS Code Explorer uri-list drop — uris[] を host fs 直読みで登録（50MB cap なし） */
    notesRegisterExternalUris?(
        uris: string[],
        parentId: string | null,
        index: number,
        sender: NotesSender
    ): Promise<void> | void;
    /** v0.207.77 (D&D Feature B): outliner page-node を Notes panel にドロップ → そのページを独立 .md として登録 */
    notesImportOutPageNodeAsMd?(
        payload: { outFileKey: string; nodeId: string; pageId: string; title: string },
        parentId: string | null,
        index: number,
        sender: NotesSender
    ): Promise<void> | void;
    /** node-move-to-other-outliner: outliner node（サブツリー）を右パネルの別 .out に move（root 先頭挿入） */
    notesMoveOutNodeSubtreeIntoOut?(
        payload: { outFileKey: string; nodeId: string; nodeIds?: string[] },   // nodeIds = 複数選択の root（2026-09-04）
        targetOutFilePath: string,
        sender: NotesSender
    ): Promise<void> | void;
    // 2026-09-04（rc.7 手動テスト）: note tree の `.out` / md item を drop 先にする新経路
    /** tree md item → tree md item（中央帯）: subpage リンクを対象 md 末尾へ（disk 直書き）+ tree 除去 */
    notesLinkMdIntoMd?(dragItemId: string, targetMdId: string, sender: NotesSender): Promise<void> | void;
    /** outliner node（複数可）→ tree md item（中央帯）: page → subpage リンク / file → 📎 / 画像 → ![]() を対象 md 末尾へ + node から添付を外す */
    notesAttachOutNodeAssetsToMdItem?(payload: OutNodeAssetsPayload, targetMdId: string, sender: NotesSender): Promise<void> | void;
    /** md editor の subpage / 📎 リンク → tree `.out` item（中央帯）: page node / file node を root 先頭へ + 元 md からリンク除去 */
    notesImportMdLinkIntoOutItem?(payload: { href: string; sourceMdPath: string; title?: string }, kind: 'subpage' | 'file', targetOutId: string, sender: NotesSender): Promise<void> | void;
    /** md editor の subpage / 📎 リンク → tree md item（中央帯）: 対象 md 末尾へリンクを移す（元 md からは除去） */
    notesLinkMdLinkIntoMdItem?(payload: { href: string; sourceMdPath: string; title?: string }, kind: 'subpage' | 'file', targetMdId: string, sender: NotesSender): Promise<void> | void;

    // ── FR-TF: tree file item（ext:'file'）D&D 経路（8 経路 + menu/click）——————————
    /** click: tree file を外部アプリで開く（getTreeFilePath → openExternal） */
    openTreeFileExternal?(id: string, sender: NotesSender): Promise<void> | void;
    /** FR-DS-05 rev.2: 検索 Files ヒット click — files/ 相対パスで外部起動（host 側 clamp 必須） */
    openNoteFilesExternal?(relPath: string, sender: NotesSender, findQuery?: string, locHint?: string): Promise<void> | void;
    /** FR-TF-03 (§4b): tree file を .out item にドロップ → 当該 .out root 先頭に file node 追加 + tree 除去 */
    notesImportFileIntoOut?(dragItemId: string, targetOutId: string, sender: NotesSender): Promise<void> | void;
    /** FR-TF-04 (§4c): tree file を md item にドロップ → 対象 md 末尾に 📎 リンク追記 + tree 除去 */
    notesAttachFileIntoMd?(dragItemId: string, targetMdId: string, sender: NotesSender): Promise<void> | void;
    /** FR-TF-06a (§4f): tree file を開いている md editor（main=currentFile / sidepanel=sidePanelFilePath）へ添付 */
    attachTreeFileToMd?(id: string, sidePanelFilePath: string | null | undefined, sender: NotesSender): Promise<void> | void;
    /** FR-TF-05a (§4d): tree file を outliner の node 位置に D&D → dropFilesResult 互換 postback + tree 除去 */
    /** 🔴 TASK-38 (NFR-MSEL-03): 成否を `boolean` で返す（batch から呼ばれた時に失敗を集計へ届けるため）。 */
    notesImportTreeFileAtPosition?(id: string, outFileId: string, targetNodeId: string | null, position: string | null, sender: NotesSender): Promise<boolean> | boolean;
    /** FR-TF-05b (§4e): outliner の file 添付 node をツリーへ D&D → files/ 登録（共有配下は無コピー）+ node.filePath null 化 */
    // FR-MSEL-04 / NFR-MSEL-02 (TASK-35): note tree 複数選択 → outliner / md の batch
    notesImportMdIntoOutBatch?(mdFileIds: string[], targetOutId: string, sender: NotesSender, targetNodeId?: string | null, position?: string | null): Promise<void> | void;
    notesImportTreeFileAtPositionBatch?(ids: string[], outFileId: string, targetNodeId: string | null, position: string | null, sender: NotesSender): Promise<void> | void;
    attachTreeFileToMdBatch?(ids: string[], sidePanelFilePath: string | null, sender: NotesSender): Promise<void> | void;
    linkMdAsSubpageBatch?(items: { filePath: string; id?: string | null }[], sidePanelFilePath: string | null, sender: NotesSender): Promise<void> | void;
    // §4-2 rev2（TASK-45 / FR-MSEL-04 rev2）: 種別混在（md + file）の**結合 batch**。webview が seq 順に結合した
    // 1 本の配列を 1 回で渡す → 件数ゲート（NFR-MSEL-02）が**合計**に対して 1 回効く。1 件の意味論は既存の単一関数。
    notesImportTreeItemsBatch?(items: TreeBatchItem[], outFileId: string, targetNodeId: string | null, position: string | null, sender: NotesSender): Promise<void> | void;
    attachTreeItemsToMdBatch?(items: TreeBatchItem[], sidePanelFilePath: string | null, sender: NotesSender): Promise<void> | void;
    // FR-MSEL-04 rev3（2026-09-04 手動テスト (1)）: ツリー**内**の受け手 item への結合 batch。
    // `.out` item 宛て = md → page node / file → file node（対象 .out が未オープンでも JSON を直接更新）。
    // md item 宛て = md → subpage リンク / file → 📎 リンクを対象 md 末尾へ追記（disk 直書き = FR-TF-04 契約）。
    notesImportTreeItemsIntoOutItemBatch?(items: TreeBatchItem[], targetOutId: string, sender: NotesSender): Promise<void> | void;
    attachTreeItemsIntoMdItemBatch?(items: TreeBatchItem[], targetMdId: string, sender: NotesSender): Promise<void> | void;
    // FR-MSEL-02/04 / NFR-MSEL-02 (§4-3b): 複数選択 D&D の batch（件数ゲートは host 側にしか置けない）
    folderViewMoveToTreeBatch?(folderLinkId: string, items: { folderLinkId?: string; relPath: string }[], parentId: string | null, index: number, sender: NotesSender): Promise<void> | void;
    folderViewMoveInBatch?(folderLinkId: string, dstDirRelPath: string, items: { srcKind: TreeBatchKind; srcItemId: string }[], sender: NotesSender): Promise<void> | void;
    notesRegisterFileFromOutNode?(payload: { outFileKey: string; nodeId: string }, parentId: string | null, index: number, sender: NotesSender): Promise<void> | void;
    // FR-SND-03 (§6-2): outliner の選択 node → linkedfd へ送る（Export folder と同一経路）
    sendNodesToFolderLink?(tree: ExportNode[], folderLinkId: string, sender: NotesSender): Promise<void> | void;
    // FR-SND-01 (§6-1): linkedfd の選択 → Outliner root 先頭へ送る。
    // FR-SND-02 rev2（2026-09-04）: `outFileId` = サブメニューで選んだ送り先 `.out`（省略 = メインペインの .out）
    sendFolderViewToOutliner?(folderLinkId: string, relPaths: string[], sender: NotesSender, outFileId?: string | null, targetNodeId?: string | null, position?: string | null): Promise<void> | void;
    // 2026-09-05（移動系の残セル R24..R28）
    /** linkedfd の entry（file のみ）→ tree の md 行: 対象 md へ移す（disk 直書き = 開いていなくてよい） */
    folderViewMoveIntoMdItem?(folderLinkId: string, relPaths: string[], targetMdId: string, sender: NotesSender): Promise<void> | void;
    /** outliner node（複数可）→ linkedfd（tree の行 = root / 面 = drop 先 dir）: 「linkedfd に送る」と同一経路 */
    sendOutNodesToFolderLinkFromDrop?(payload: { outFileKey: string; nodeId: string; nodeIds?: string[] }, folderLinkId: string, dstDirRelPath: string, sender: NotesSender): Promise<void> | void;
    /** 外部フォルダ（Finder）→ note tree: tree フォルダ + md / file item として登録 */
    notesRegisterExternalFolder?(payload: DroppedFolderPayload, parentId: string | null, index: number, sender: NotesSender): Promise<void> | void;
    // FR-NDA-02 (§2-4): outliner node の添付集合 → note ツリー登録
    notesRegisterNodeAssets?(payload: OutNodeAssetsPayload, parentId: string | null, index: number, sender: NotesSender): Promise<void> | void;
    /** FR-TF-06b (§4g): md editor 内の 📎 file リンクをツリーへ D&D → files/ 登録 + 元 md からアンカー除去 */
    notesRegisterFileFromMdLink?(payload: { href: string; sourceMdPath: string }, parentId: string | null, index: number, sender: NotesSender): Promise<void> | void;
    /** FR-TF-10 menu: Reveal in Finder（getTreeFilePath → revealFileInOS command） */
    revealTreeFileInOS?(id: string, sender: NotesSender): Promise<void> | void;
    /** FR-TF-10 menu: Copy Path（getTreeFilePath の絶対パスを OS clipboard へ） */
    copyTreeFilePath?(id: string, sender: NotesSender): Promise<void> | void;
    /** FR-TF-10 menu: Delete（getTreeFilePath → workspace.fs.delete useTrash → structure 除去） */
    deleteTreeFile?(id: string, sender: NotesSender): Promise<void> | void;
    /** FR-TF-01 (§4a): 外部 D&D の 50MB 超 skip 等をユーザーに明示通知 */
    notifyError?(message: string): void;

    // ── FR-FLV: folder link CRUD（bridge 台帳 #1-5。実装本体は folderLink* export 関数） ──
    /** FR-FLV-01 (#1): showOpenDialog（フォルダ選択）→ ガード → 登録 */
    addFolderLink?(sender: NotesSender, parentId?: string | null): Promise<void> | void;
    /** FR-FTM-01 (sprint 20260818-183407): +file ボタン — showOpenDialog（複数・全拡張子）→ tree 登録 */
    addTreeFilesViaDialog?(sender: NotesSender): Promise<void> | void;
    /** FR-FTM-03 (sprint 20260818-183407): tree item（out/md/file）の Duplicate（DuplicationCore） */
    duplicateTreeItem?(itemId: string, sender: NotesSender): void;
    /** FR-FLV-04 (#2): リンク切れ再指定（showOpenDialog → ガード → folderPath 更新 → showFolderView 指示） */
    relinkFolderLink?(id: string, sender: NotesSender): Promise<void> | void;
    /** FR-FLV-06 (#3): Remove Link（台帳のみ除去・fs 一切非接触） */
    removeFolderLink?(id: string, sender: NotesSender): Promise<void> | void;
    /** FR-FLV-06 (#4): Rename（title のみ・実フォルダ名不変） */
    renameFolderLink?(id: string, sender: NotesSender): Promise<void> | void;
    /** FR-FLV-06 (#5a): Reveal in Finder（リンク先実フォルダ） */
    revealFolderLink?(id: string, sender: NotesSender): Promise<void> | void;
    /** FR-FLV-06 (#5b): Copy Path（folderPath を OS clipboard へ — webview に返さない） */
    copyFolderLinkPath?(id: string, sender: NotesSender): Promise<void> | void;

    // ── FR-FLV: folder view fs 操作（bridge 台帳 #6-12。実装本体は folderView* export 関数） ──
    /** FR-FLV-11 (#6): 1 階層 list */
    folderViewList?(id: string, relPath: string, sender: NotesSender): Promise<void> | void;
    /** FR-FLV-12 (#7): 名前検索（cap + truncated） */
    folderViewSearch?(id: string, query: string, sender: NotesSender): Promise<void> | void;
    /** FR-FLV-14/23 (#8): open 分岐（md/viewer/外部） */
    folderViewOpen?(id: string, relPath: string, sender: NotesSender): Promise<void> | void;
    folderViewToggleHidden?(id: string, sender: NotesSender): Promise<void> | void;
    folderViewClosed?(id: string): void;
    historyOpenFile?(absPath: string, sender: NotesSender): Promise<void> | void;
    /**
     * spec 20261027-1142-recent-history-nav D4: Back / Forward で pane='side' の entry を sidepanel に開き直す
     * （md → md sidepanel / 他 → viewer sidepanel、viewer 不能は外部起動）。Recent に記録しないこと（D3）。
     * absPath は nmh が history 内の side entry + 実在で clamp 済み。
     */
    historyOpenInSidePanel?(absPath: string, sender: NotesSender): Promise<void> | void;
    /** FR-FLV-15 (#9): New Markdown / New Folder */
    folderViewCreate?(id: string, parentRelPath: string, kind: string, sender: NotesSender): Promise<void> | void;
    /** FR-FLV-15 (#10): rename */
    folderViewRename?(id: string, relPath: string, newName: string, sender: NotesSender): Promise<void> | void;
    /** FR-FLV-26 (#19): 開閉状態の保存（再オープン①） */
    folderViewStateSave?(id: string, expanded: string[], sender: NotesSender): Promise<void> | void;
    /** FR-FLV-15 (#11): delete（常に trash） */
    folderViewDelete?(id: string, relPath: string, sender: NotesSender): Promise<void> | void;
    folderViewDuplicate?(id: string, relPath: string, sender: NotesSender): Promise<void> | void;
    /** FR-FLV-16 (#12): ビュー内移動（fs.rename）。`mode:'copy'` は複製（ADRL-0120。既定 'move'） */
    folderViewMove?(id: string, srcRelPath: string, dstDirRelPath: string, sender: NotesSender, mode?: 'move' | 'copy'): Promise<void> | void;
    /** FR-FMV-01/03 / FR-CBD-07: ビュー内の**一括**移動 / 一括複製（配列 1 回。件数ゲートは runBatchTransfer 経由） */
    folderViewMoveBatch?(id: string, srcRelPaths: string[], dstDirRelPath: string, mode: 'move' | 'copy', sender: NotesSender): Promise<void> | void;
    /** FR-FLV-15 (#17): エントリの Reveal in Finder */
    folderViewRevealEntry?(id: string, relPath: string, sender: NotesSender): Promise<void> | void;
    /** FR-FLV-15 (#18): エントリの Copy Path */
    folderViewCopyEntryPath?(id: string, relPath: string, sender: NotesSender): Promise<void> | void;

    // ── FR-FLV: 面間 D&D（bridge 台帳 #13-16。実装本体は folderViewMove* export 関数） ──
    /** FR-FLV-21 (#13): Note ツリー item → フォルダビュー移動 */
    folderViewMoveIn?(id: string, dstDirRelPath: string, srcKind: TreeBatchKind, srcItemId: string, sender: NotesSender): Promise<void> | void;
    /** FR-FLV-20 (#14): フォルダビュー → Note ツリー移動 */
    folderViewMoveToTree?(id: string, relPath: string, parentId: string | null, index: number, sender: NotesSender): Promise<void> | void;
    /** FR-FLV-22 (#15): フォルダビュー → sidepanel md 移動 + リンク挿入 */
    folderViewMoveIntoMd?(id: string, relPath: string, targetMdPath: string, sender: NotesSender): Promise<void> | void;
    /** W7: フォルダビューの複数選択 → md 本文（配列 1 回。件数ゲート + 集計通知 1 回は runBatchTransfer） */
    folderViewMoveIntoMdBatch?(id: string, relPaths: string[], targetMdPath: string, sender: NotesSender, mode?: 'move' | 'copy'): Promise<void> | void;
    /** FR-FLV-24 (#16): sidepanel md アンカー → フォルダビュー移動 + リンク除去 */
    folderViewMoveFromMd?(id: string, dstDirRelPath: string, payload: { href: string; sourceMdPath: string; isSubpage?: boolean }, sender: NotesSender): Promise<void> | void;
    /** W3: md リンクの複数ドラッグ → linkedfd（配列 1 回。1 件ごとの移動 / 複製は folderViewMoveFromMd が決める） */
    folderViewMoveFromMdBatch?(id: string, dstDirRelPath: string, payload: unknown, sender: NotesSender): Promise<void> | void;
    /** W10/W11: ツリーの clipboard → md editor / outliner / ツリーの中（受け手ごとに 1 本。copy は Duplicate してから既存の移動の正典） */
    pasteTreeClip?(clip: unknown, target: unknown, sender: NotesSender): Promise<void> | void;
    /** W11: md の範囲選択の clipboard → ツリー / linkedfd（受け手ごとに 1 本） */
    pasteMdClip?(mdText: string, sourceContext: unknown, isCut: boolean, target: unknown, sender: NotesSender): Promise<void> | void;
    /** W11: outliner の clipboard → ツリー（Store の nodes から登録） */
    pasteOutlinerClipToTree?(plainText: string, isCut: boolean, parentId: string | null, index: number, sender: NotesSender): Promise<void> | void;
    /** W12: linkedfd → 別の linkedfd（常に複製） */
    folderViewCopyAcrossLinks?(srcLinkId: string, relPaths: string[], dstLinkId: string, dstDirRelPath: string, sender: NotesSender): Promise<void> | void;
}

/**
 * FR-FLV: folder link CRUD の VS Code 依存を注入する deps（unit テストは明示 recorder を渡す）。
 */
export interface FolderLinkDeps {
    showOpenDialog(options: any): Promise<Array<{ fsPath: string }> | undefined>;
    showInputBox(options: any): Promise<string | undefined>;
    showErrorMessage(message: string): void;
    showInformationMessage(message: string): void;
    executeCommand(command: string, arg: any): void;
    clipboardWriteText(text: string): void;
    uriFile(p: string): any;
    /** i18n 解決（未登録キーは undefined → 英語フォールバック） */
    t(key: string): string | undefined;
}

/**
 * 構造付きファイルリスト更新メッセージを送信するヘルパー
 */
function sendFileListWithStructure(
    fileManager: NotesFileManager,
    sender: NotesSender,
    currentFile?: string | null
): void {
    const fileList = fileManager.listFiles();
    // FR-HP: 履歴 title を送出時に最新解決（保存値は非破壊。stale title の 1テンポ遅れ解消）。
    // 全 notesFileListChanged 送出経路で getStructureForWebview() に統一（送出経路の取りこぼし防止）。
    const structure = fileManager.getStructureForWebview();
    sender.postMessage({
        type: 'notesFileListChanged',
        fileList,
        structure,
        currentFile: currentFile !== undefined ? currentFile : fileManager.getCurrentFilePath(),
        // FR-NT-01: note フォルダ名 (noteTitle 未設定時の既定表示に webview 側で使う)
        noteFolderName: path.basename(fileManager.getMainFolderPath()),
    });
}

// ─────────────────────────────────────────────────────────────────────────────
// spec 20261201-1713-canvas: Notes のタブで開いた canvas（kind 'canvas'）
// ─────────────────────────────────────────────────────────────────────────────

/** i18n のキーが locale に無ければ fallback（t は無いキーをそのまま返す） */
function tOr(key: string, fallback: string): string {
    const v = t(key as any);
    return v && v !== key ? v : fallback;
}

/**
 * canvas の保存・画像の保存を受けなかったことを知らせる（console.warn だけにしない — 編集が黙って消えない）。
 * webview は編集のたびに保存を送るので、同じ canvas・同じ理由は CANVAS_NOTICE_INTERVAL_MS に 1 回だけ知らせる
 */
const CANVAS_NOTICE_INTERVAL_MS = 15000;
const canvasNoticeAt = new Map<string, number>();
function notifyCanvasNotSaved(platform: NotesPlatformActions, filePath: string, reason: string): void {
    const key = reason + '|' + filePath;
    const now = Date.now();
    const last = canvasNoticeAt.get(key);
    if (last !== undefined && now - last < CANVAS_NOTICE_INTERVAL_MS) { return; }
    if (canvasNoticeAt.size > 200) { canvasNoticeAt.clear(); }
    canvasNoticeAt.set(key, now);
    const text = reason === 'not_registered'
        ? tOr('canvasNotSavedMissing', 'This canvas is no longer in this note (it was deleted or moved), so the change was not saved.')
        : tOr('canvasNotSaved', 'Could not save the canvas. The last change is not on disk.');
    platform.showErrorMessage?.(text + ' (' + path.basename(filePath) + ')');
}

/** canvas のパスか（拡張子だけ。台帳の検査は NotesFileManager.isRegisteredCanvasPath） */
export function isCanvasFilePath(filePath: unknown): boolean {
    return typeof filePath === 'string' && /\.canvas$/i.test(filePath);
}

/**
 * spec 20261207-0011-canvas-round2 D3: fp がこの note の直下の canvas のパスか（台帳は触らない — ファイルのカードを開く・実体を確かめる
 * だけの口の検査。書く口は ensureCanvasRegistered）。note の外・サブフォルダの .canvas の src は解かない
 */
function canvasInThisNote(fileManager: NotesFileManager, fp: string): boolean {
    if (!isCanvasFilePath(fp)) { return false; }
    const p = fileManager.getCanvasFilePath(path.basename(fp).replace(/\.canvas$/i, ''));
    return !!p && p === path.resolve(fp);
}

/**
 * spec 20261211-1033-db-relations-two-way: Notes の DB リンクの頼みの文脈。頼んだ .out = webview の言う selfPath（note の直下の .out か
 * を正典 selfOutIdOf が確かめる — 違えば「使えない」と答える）、無ければ開いている .out
 */
function notesRelationsCtx(fileManager: NotesFileManager, platform: NotesPlatformActions, message: any): RelationsHostCtx {
    const sp = typeof message.selfPath === 'string' && message.selfPath ? message.selfPath : (fileManager.getCurrentFilePath() || '');
    return { noteFolder: fileManager.getMainFolderPath(), selfPath: sp, folders: canvasNoteFolders(fileManager, platform) };
}

/** DB リンクを書けなかった（中間のファイルが壊れた・書けない）ことを知らせる（画面は元に戻す — 黙って消えない）。同じ理由は 15 秒に 1 回 */
const relationNoticeAt = new Map<string, number>();
function notifyRelationFailure(platform: NotesPlatformActions, reply: Record<string, unknown>): void {
    if (reply.ok !== false || !relationFailureNeedsNotice(reply.error)) { return; }
    const key = String(reply.error);
    const now = Date.now();
    const last = relationNoticeAt.get(key);
    if (last !== undefined && now - last < 15000) { return; }
    relationNoticeAt.set(key, now);
    platform.showErrorMessage?.(reply.error === 'broken'
        ? tOr('dbRelationsUnreadable', 'The DB link file (outline.relations) cannot be read, so the DB link was not saved. Fix the file, or restore it from a backup or an S3 conflict copy. Removing it deletes every DB link in this note (with S3 sync, on your other machines too).')
        : tOr('dbRelationsWriteFailed', 'Could not save the DB link (outline.relations).'));
}

/**
 * spec 20261208-1235-canvas-as-attachment（レビュー F5）: キャンバスの題を変える（この note の直下 = NotesFileManager.setCanvasTitle — ledger・
 * 台帳も / ほか = 正典 setCanvasTitleAt）。変わったら、開いているキャンバスへ中身を渡し（古い題で上書きさせない — notesRenameTitle と同じ）、
 * md の中の絵を描き直させる（canvasFileChanged）。台帳にもあればツリーを描き直す
 */
function applyCanvasTitle(fileManager: NotesFileManager, sender: NotesSender, abs: string, title: string): void {
    const inNote = fileManager.isNoteCanvasPath(abs);
    // spec 20261215-1541-mcp-canvas-write D4: 開いているキャンバスにとっては外の変更（サイドパネルの md・ノードの文字から題を変えた）— 書く前に
    // エディタが元にしていた中身の指紋を取り、それを基準に混ぜさせる（まだ送っていない編集・送った途中の保存を消さない）
    const prevHash = inNote ? fileManager.canvasEditorBaseHash(abs) : null;
    const r = inNote ? fileManager.setCanvasTitle(abs, title) : setCanvasTitleAt(abs, title);
    if (!r || !r.changed) { return; }
    const cur = fileManager.getCurrentFilePath();
    if (cur && path.resolve(cur) === path.resolve(abs)) { postCanvasExternalUpdate(sender, abs, r.text, prevHash); }
    sender.postMessage({ type: 'canvasFileChanged', filePath: abs });
    if (inNote && fileManager.isRegisteredCanvasPath(abs)) { sendFileListWithStructure(fileManager, sender); }
}

/** D10: canvas のリンクを引く Notes フォルダ（全一覧の和集合。この note は必ず含める） */
function canvasNoteFolders(fileManager: NotesFileManager, platform: NotesPlatformActions): string[] {
    const all = (platform.getAllNoteFolders?.() || []).slice();
    const self = fileManager.getMainFolderPath();
    if (!all.some((f) => path.resolve(f) === path.resolve(self))) { all.unshift(self); }
    return all;
}

/**
 * spec 20261207-0011-canvas-round2 D3（spec 20261211-0047-canvas-sidepanel-open D1 の新しいタブ・サイドパネルも同じ検査）: ファイルの
 * カードの src を開ける実体にする。src は canvas の中身（外から作れる — L-20261202-content-links-open-external）なので、この note の直下の
 * canvas の src が note の files/ の中の普通のファイルのときだけ（`..`・絶対パス・スキームは開かない — resolveCanvasFileSrc）。
 * 開けなければログ・知らせて null。rel = files/ からの相対パス（'/' 区切り）
 */
function canvasFileCardTarget(fileManager: NotesFileManager, platform: NotesPlatformActions, message: any): { abs: string; rel: string } | null {
    const fp = String(message.filePath || '');
    const filesDir = fileManager.getMdFilesDirPath();
    const abs = canvasInThisNote(fileManager, fp) ? resolveCanvasFileSrc(fp, [filesDir], message.src) : null;
    const rel = abs ? path.relative(filesDir, abs) : '';
    if (!abs || !rel || rel.startsWith('..') || path.isAbsolute(rel)) {
        // src は中身から来る文字 — 改行などはそのままログに入れない（JSON の文字列にして短く）
        console.warn(`[NotesMessageHandler] ${String(message.type)} refused (not in the note files/ or missing):`, JSON.stringify(String(message.src ?? '').slice(0, 200)));
        platform.showErrorMessage?.(tOr('fileNotFoundOrUnsafe', 'File not found or path is unsafe'));
        return null;
    }
    return { abs, rel: rel.split(path.sep).join('/') };
}

/**
 * D6: 開いている canvas の外部変更を webview に知らせる（fileChangeId を付けない = ファイル切替ではない。
 * canvas は自分が送った内容と同じなら無視する）。壊れた JSON もそのまま渡す（「開けません」）。
 * spec 20261215-1541-mcp-canvas-write D4: baseHash = それまでエディタが元にしていた中身の指紋（NotesFileManager.canvasEditorBaseHash・保存の衝突を
 * 混ぜたときは保存の中身）— canvas はそれを基準に、まだ送っていない編集と 3-way で混ぜる（入力中・ドラッグ中は画面を書き換えずに待つ。undo は
 * 消さない）。無ければ canvas は最後に送った / 受けた中身を基準にする
 */
export function postCanvasExternalUpdate(sender: NotesSender, filePath: string, content: string, baseHash?: string | null): void {
    sender.postMessage({ type: 'updateData', kind: 'canvas', externalUpdate: true, content, filePath, ...(typeof baseHash === 'string' && baseHash ? { baseHash } : {}) });
}

/**
 * canvas を開いたことを webview に知らせる（notes-canvas-dispatcher.js が受ける）。
 * content は文字列のまま渡す（壊れた JSON は webview の canvas-model が「開けません」を出す — D6）。
 * opts.focusItemId: 開いたら選んで真ん中に出す item / 矢印の id（検索の結果から開いたとき — 当たった付箋など）
 */
export function postCanvasUpdate(
    fileManager: NotesFileManager,
    sender: NotesSender,
    platform: NotesPlatformActions,
    filePath: string,
    content: string,
    opts?: { focusItemId?: string | null }
): void {
    const focusItemId = typeof opts?.focusItemId === 'string' && opts.focusItemId ? opts.focusItemId : undefined;
    sender.postMessage({
        type: 'updateData',
        kind: 'canvas',
        content,
        filePath,
        imageBaseUri: platform.getCanvasImageBaseUri?.(filePath) || '',
        fileChangeId: fileManager.getFileChangeId(),
        outFileKey: fileManager.getCurrentFilePath(),
        title: fileManager.resolveTitleForPath(filePath, content),
        ...(focusItemId ? { focusItemId } : {}),
    });
}

/** canvas を main pane に開く（notesOpenFile・削除後の開き直し・作成・検索の結果の共通。openFile 済みの content を渡す） */
function openCanvasInMainPane(
    fileManager: NotesFileManager,
    sender: NotesSender,
    platform: NotesPlatformActions,
    filePath: string,
    content: string,
    opts?: { focusItemId?: string | null }
): void {
    platform.mdMainClosed?.();
    platform.saveLastOpenedFile?.(filePath);
    sendFileListWithStructure(fileManager, sender, filePath);
    postCanvasUpdate(fileManager, sender, platform, filePath, content, opts);
}

/**
 * Notes メッセージハンドラ
 * webview からのメッセージを処理する共通ロジック
 */
export async function handleNotesMessage(
    message: any,
    fileManager: NotesFileManager,
    sender: NotesSender,
    platform: NotesPlatformActions
): Promise<void> {
    switch (message.type) {
        // ── Core Data ──

        case 'openResourceRootsSettings':
            platform.openResourceRootsSettings?.();
            break;

        // FR-MG-03: 起動時移行ゲートの「移行する」ボタン。backup→validate→execute→成功で reopen。
        case 'runFlatMigration':
            platform.runFlatMigration?.();
            break;

        // FR-EX-01/03: md export bundle。root md 解決は
        //   sidepanel から開いた md = message.sidePanelFilePath / メインペイン = 現在の md。
        // dialog + fs 書き出しは VS Code 依存なので platform に委譲。
        case 'exportBundle': {
            const rootMd = (message.sidePanelFilePath as string) || fileManager.getCurrentFilePath();
            if (rootMd && message.options) {
                platform.exportBundle?.(rootMd, message.options as ExportOptions);
            }
            break;
        }

        // FR-PDF-08: md → PDF export。deps 生成 + 対象 panel の供給は VS Code 依存なので
        // platform に委譲（未実装 provider では no-op = 落ちない）。targetHint は
        // Notes md タブ='main-md' / .out タブ + sidepanel='sidepanel-md'（webview 側で付与）。
        case 'exportPdf': {
            platform.exportPdf?.(message.targetHint as string | undefined);
            break;
        }

        // FR-EB: outliner node subtree の Export bundle。src dir 解決は saveOutlinerClipboard と同一。
        // dialog + fs 書き出しは VS Code 依存なので platform に委譲。
        case 'exportOutlinerNodesBundle': {
            if (typeof message.nodeId !== 'string' || !message.nodeId || !Array.isArray(message.nodes)) break;
            const ebPagesDir = fileManager.getPagesDirPath();
            const ebCur = fileManager.getCurrentFilePath();
            platform.exportOutlinerNodesBundle?.({
                nodeId: message.nodeId,
                nodes: message.nodes as unknown[],
                srcOutDir: ebCur ? path.dirname(ebCur) : ebPagesDir,
                srcPagesDir: ebPagesDir,
                srcFileDir: fileManager.getFileDirPath(),
            });
            break;
        }

        case 'syncData':
            // stale sync（ファイル切替前のデータ）を無視
            if (message.fileChangeId !== undefined && message.fileChangeId !== fileManager.getFileChangeId()) {
                console.log('[NotesMessageHandler] syncData REJECTED stale fileChangeId got=', message.fileChangeId, 'expected=', fileManager.getFileChangeId());
                break;
            }
            // spec 20261201-1713-canvas D6: canvas を開いている間の outliner の syncData は捨てる（canvas は notesSaveCanvas だけで書く）
            if (isCanvasFilePath(fileManager.getCurrentFilePath())) {
                console.log('[NotesMessageHandler] syncData REJECTED: current file is a canvas');
                break;
            }
            console.log('[NotesMessageHandler] syncData received from webview at', new Date().toISOString(), 'size=', (message.content || '').length, 'B fileChangeId=', message.fileChangeId);
            fileManager.saveCurrentFile(message.content);
            // .out の title 変更を tree（items[id].title）へ即反映（md の syncTitleFromH1 と対称）。
            // 変化時のみ再描画。tree の .out title は items[id].title を優先表示するため即時反映される。
            if (fileManager.syncOutTitleToTree(message.content)) {
                sendFileListWithStructure(fileManager, sender);
            }
            break;

        // ADR-008: Notes メインペイン Markdown editor からの auto-save
        case 'notesSaveCurrentMd': {
            if (message.fileChangeId !== undefined && message.fileChangeId !== fileManager.getFileChangeId()) {
                break;
            }
            const cur = fileManager.getCurrentFilePath();
            if (!cur || !cur.endsWith('.md')) break;
            // v0.207.82: sidepanel と同じく TextDocument バッファ経由で保存。
            // mdMainSave が無い場合は従来の fileManager.saveCurrentFile (debounced fs.writeFile) に fallback。
            // ★再オープン③ fix2: disk 書込を await してから title 再解決する（getHistoryWithFreshTitles は
            //   tree 外 md の title を disk から読むため、await しないと新 H1 が disk 反映前に読まれて stale
            //   になる = レース）。saveSidePanelFile:643 と同じ理由で await する。
            if (platform.mdMainSave) {
                try {
                    await platform.mdMainSave(cur, message.content);
                } catch (e) {
                    console.error('[NotesMessageHandler] mdMainSave error:', e);
                }
            } else {
                fileManager.saveCurrentFile(message.content);
            }
            // FR-TH-02: 先頭 H1 を tree title に反映（変化時のみ再描画）
            let mdNeedResend = fileManager.syncTitleFromH1(cur, message.content);
            // FR-TP-04（再オープン③）: tree 外 md（open-new-tab で開いた page md 等、items に無い md）は
            //   syncTitleFromH1 が false を返す（tree item 専用）。この場合でも現 md が Recent history に
            //   note-md（絶対パス）で存在するなら、H1 編集を Recent/tab に即反映するため再送する
            //   （saveSidePanelFile の history フォールバックと対称。これが無いと tree 外 md の H1 変更が
            //    別 md に移動するまで反映されない）。
            if (!mdNeedResend) {
                const fp = path.resolve(cur);
                const hasHistory = (fileManager.getHistory() || []).some(
                    (e) => e.kind === 'note-md' && path.resolve(e.id) === fp);
                if (hasHistory) { mdNeedResend = true; }
            }
            if (mdNeedResend) {
                sendFileListWithStructure(fileManager, sender);
            }
            break;
        }

        case 'save':
            fileManager.flushSave();
            break;

        case 'exportMindmap': {
            // Mindmap Mode (sprint 20260701-122355): Note モードの PNG/SVG/OPML/MD 書き出し (#M2, 4-mode)。
            const cur = fileManager.getCurrentFilePath();
            const baseDir = cur ? path.dirname(cur) : '';
            const result = await handleExportMindmap(message, baseDir);
            sender.postMessage({ type: 'mindmapExportDone', ...result });
            break;
        }

        case 'openInTextEditor':
            platform.openInTextEditor?.();
            break;


        case 'copyFilePath':
            platform.copyFilePath?.();
            break;

        case 'copyPagePaths': {
            const pageIds: string[] = message.pageIds || [];
            const paths = pageIds
                .map((pid: string) => fileManager.getPageFilePath(pid))
                .filter((p: string) => fs.existsSync(p));
            if (paths.length > 0) {
                platform.copyPagePaths?.(paths);
            }
            break;
        }

        // ── Page Operations ──

        case 'importMdFilesDialog':
            platform.importMdFilesDialog?.(message.targetNodeId, sender);
            break;

        case 'importFilesDialog':
            platform.importFilesDialog?.(message.targetNodeId, sender);
            break;

        // FR-OIF-01: Import folder（dialog + 列挙 + コピーは platform 側 = VS Code 依存）
        case 'importFolderDialog':
            platform.importFolderDialog?.(message.targetNodeId, sender);
            break;

        // FR-EXF-01: Export folder（node 木 → ディレクトリ木）。src 側のパス 4 本はここで解決して
        // platform に渡す（host glue は解決済みパスを受け取るだけ — design §C5）。
        case 'exportOutlinerFolder': {
            if (!Array.isArray(message.tree)) { break; }
            const exPagesDir = fileManager.getPagesDirPath();
            const exCur = fileManager.getCurrentFilePath();
            platform.exportOutlinerFolder?.({
                // Array.isArray で検証済み。webview 由来の生 payload をここで 1 度だけ型付けする
                // （interface は ExportNode[] を宣言 — reviewer iter4 QUAL-2）
                tree: message.tree as ExportNode[],
                srcOutDir: exCur ? path.dirname(exCur) : exPagesDir,
                srcPagesDir: exPagesDir,
                srcFileDir: fileManager.getOutlinerFileDirPath(),
                srcImageDir: fileManager.getOutlinerImageDirPath(),
            });
            break;
        }

        case 'dropFilesImport':
            platform.dropFilesImport?.(message.items, message.targetNodeId, message.position, sender, message.imageDrop);
            break;

        case 'dropVscodeUrisImport':
            platform.dropVscodeUrisImport?.(message.uris, message.targetNodeId, message.position, sender, message.imageDrop);
            break;

        case 'dropFolderEntriesImport':
            await platform.dropFolderEntriesImport?.(message.payload, message.targetNodeId ?? null, String(message.position ?? 'root-end'), sender);
            break;
        case 'notifyDropFolderRejected':
            platform.notifyDropFolderRejected?.(message.folders);
            break;

        case 'notifyDropFileTooLarge':
            platform.notifyDropFileTooLarge?.(message.fileName);
            break;

        case 'dropStreamBegin':
        case 'dropStreamChunk':
        case 'dropStreamFileEnd':
        case 'dropStreamSessionEnd':
        case 'dropStreamCancel':
            await platform.dropStreamMessage?.(message);
            break;

        case 'openAttachedFile': {
            const currentFilePath = fileManager.getCurrentFilePath();
            if (currentFilePath) {
                platform.openAttachedFile?.(message.nodeId, currentFilePath, sender);
            }
            break;
        }

        // FR-FR-01: file 添付ノードを OS ファイラ (Finder) で選択状態表示 (Notes mode)
        case 'revealAttachedFileInOS': {
            const currentFilePath = fileManager.getCurrentFilePath();
            if (currentFilePath) {
                platform.revealAttachedFileInOS?.(message.nodeId, currentFilePath, sender);
            }
            break;
        }

        // FR-FR-02: md ページ実体を OS ファイラ (Finder) で選択状態表示 (Notes mode)
        case 'revealPageInOS': {
            platform.revealPageInOS?.(message.nodeId, fileManager, sender);
            break;
        }

        // FR-MV-01: Notes タブの項目を別 Note へ移動 (QuickPick で移動先選択)
        case 'notesMoveToOtherNote': {
            platform.moveItemToOtherNote?.(message.itemId, fileManager, sender);
            break;
        }

        // FR-OL-COPYPATH-1: file 添付の Copy File Path (Notes mode)
        case 'copyAttachedFilePath': {
            const currentFilePath = fileManager.getCurrentFilePath();
            if (currentFilePath) {
                platform.copyAttachedFilePath?.(message.nodeId, currentFilePath, sender);
            }
            break;
        }

        // v0.207.48: 複数ノードの Copy File Paths (Notes mode)
        case 'copyAttachedFilePaths': {
            const currentFilePath = fileManager.getCurrentFilePath();
            if (currentFilePath) {
                platform.copyAttachedFilePaths?.(message.nodeIds || [], currentFilePath, sender);
            }
            break;
        }

        // FR-MDM-01 (sprint 20260818-183407): md リンクの Copy Path
        case 'copyLinkPath': {
            if (message.sidePanelFilePath && message.href) {
                platform.copyLinkPath?.(message.href, message.kind || 'normal', message.sidePanelFilePath, sender);
            }
            break;
        }

        // FR-MDM-03 (sprint 20260818-183407): Copy (file link full path)
        case 'copyMdWithFullPaths': {
            if (message.sidePanelFilePath && message.markdown) {
                platform.copyMdWithFullPaths?.(message.markdown, message.sidePanelFilePath, sender);
            }
            break;
        }

        // FR-MDM-02 (sprint 20260818-183407): subpage/file リンクの Duplicate（実体複製）
        case 'duplicateLinkEntity': {
            if (message.sidePanelFilePath && message.href) {
                platform.duplicateLinkEntity?.(message.href, message.kind || 'md', message.sidePanelFilePath, message.destination, sender);
            }
            break;
        }

        // md リンクの Reveal in Finder / 選択範囲の Export bundle・Export folder（宛先 md は copyLinkPath と同じ畳み方）
        case 'revealLinkTarget': {
            if (message.sidePanelFilePath && message.href) {
                platform.revealLinkTarget?.(message.href, message.kind || 'md', message.sidePanelFilePath);
            }
            break;
        }
        case 'exportMdSelectionBundle': {
            if (message.sidePanelFilePath && message.markdown && message.options) {
                platform.exportMdSelectionBundle?.(message.markdown, message.sidePanelFilePath, message.options as ExportOptions);
            }
            break;
        }
        case 'exportMdSelectionFolder': {
            if (message.sidePanelFilePath && message.markdown) {
                platform.exportMdSelectionFolder?.(message.markdown, message.sidePanelFilePath);
            }
            break;
        }

        // FR-OCM-01 (sprint 20260818-183407): page/file 混在の統合パスコピー
        case 'copyNodePaths': {
            const currentFilePath = fileManager.getCurrentFilePath();
            if (currentFilePath) {
                platform.copyNodePaths?.(message.entries || [], currentFilePath, sender);
            }
            break;
        }

        // llms.txt 風 subtree コピー (Notes mode)
        case 'copyLlmsTxtMdTree': {
            const currentFilePath = fileManager.getCurrentFilePath();
            if (currentFilePath) {
                platform.copyLlmsTxtMdTree?.(message.tree, currentFilePath, sender);
            }
            break;
        }
        case 'copyLlmsTxtFileTree': {
            const currentFilePath = fileManager.getCurrentFilePath();
            if (currentFilePath) {
                platform.copyLlmsTxtFileTree?.(message.tree, currentFilePath, sender);
            }
            break;
        }
        case 'copyLlmsTxtBothTree': {
            const currentFilePath = fileManager.getCurrentFilePath();
            if (currentFilePath) {
                platform.copyLlmsTxtBothTree?.(message.tree, currentFilePath, sender);
            }
            break;
        }

        case 'makePage': {
            // page md の作成は正典 notes-ops-core.createPageMdFile（MCP の make-page と同じ関数）
            try {
                createPageMdFile(fileManager.getPagesDirPath(), message.pageId, message.title);
                sender.postMessage({ type: 'pageCreated', nodeId: message.nodeId, pageId: message.pageId });
            } catch (e) {
                console.error('[Notes] makePage error:', e);
            }
            break;
        }

        case 'openPage': {
            const pagePath = fileManager.getPageFilePath(message.pageId);
            if (fs.existsSync(pagePath)) {
                platform.openFileInEditor(pagePath);
            }
            break;
        }

        case 'removePage': {
            // .md ファイルは削除しない (オーファンとして残す)
            // → cleanup コマンドで掃除する
            break;
        }

        // ── spec 20261208-1235-canvas-as-attachment: md・ノードのキャンバス（D6 / D7 / D8 / D10） ──

        // D6: ノードの「キャンバスにする」・`@canvas`（makePage と同じ順: webview がノードに canvasId を書いてから頼む）。
        // キャンバスは .out の note の直下（台帳には入れない — D1）。返事 canvasCreated（ok=false なら webview はノードから外す）
        case 'makeCanvas': {
            const created = createCanvasForNode(fileManager, message.canvasId, message.title);
            if (!created) {
                console.warn('[NotesMessageHandler] makeCanvas refused:', JSON.stringify(String(message.canvasId ?? '').slice(0, 80)));
                // md の「キャンバスを足す」と同じ文言で知らせる（webview はノードから外す — アイコンが黙って消えない。レビュー F8）
                platform.showErrorMessage?.(tOr('canvasAttachmentCreateFailed', 'Could not create the canvas.'));
            }
            sender.postMessage({ type: 'canvasCreated', nodeId: message.nodeId ?? null, canvasId: created ? created.id : null, ok: !!created });
            break;
        }

        // D6:「キャンバスを外す」— ノードから外すだけ（removePage と同じ。.canvas は消さない — 掃除の候補 D9）
        case 'removeCanvas':
            break;

        // D8: outliner の node の貼り付け（handlePageAssetsCross のキャンバス版）。copy = webview が先に決めた newCanvasId で写す（画像・
        // ファイルも）/ cut = 同じ note ならそのまま・別の note なら写す（空いていれば同じ id）。決まった id が webview の id と違えば
        // updateNodeCanvasId（null = 元が無い・写せない — webview はノードからキャンバスを外す）
        case 'handleCanvasAssetCross': {
            const clipData = OutlinerClipboardStore.get(message.clipboardPlainText);
            if (!clipData || !isCanvasIdSegment(message.canvasId)) { break; }
            const cvCut = resolveCrossPasteCut(!!message.isCut, clipData.isCut);
            const curOut = fileManager.getCurrentFilePath();
            const dstNote = curOut && curOut.endsWith('.out') ? path.dirname(curOut) : fileManager.getMainFolderPath();
            // 正典 resolvePastedNodeCanvas（VS Code 単体の OutlinerProvider も同じ関数 — レビュー F17）
            const r = resolvePastedNodeCanvas({
                srcOutDir: clipData.sourceOutDir, dstOutDir: dstNote, canvasId: message.canvasId, newCanvasId: message.newCanvasId,
                isCut: cvCut.effectiveIsCut, items: fileManager.getStructure().items,
            });
            if (r.changed) {
                sender.postMessage({ type: 'updateNodeCanvasId', nodeId: message.targetNodeId ?? null, newCanvasId: r.canvasId });
            }
            break;
        }

        // D7: md の中のキャンバス（fromPath + href）・ノードのキャンバス（canvasId）を開く。newTab = Cmd/Ctrl+Shift+クリック・中ボタン・
        // （outliner の）Cmd+/（2026-12-13 の改め — ADRL-0112。Cmd/Ctrl 単独のクリックは今のタブ）。今のタブ = webview の notesNavigateInAppLink
        // （タブの戻る / 進むに載る）
        // レビュー F5: ノードの文字の確定 → そのノードのキャンバスの題（page の syncNodeTextToPageH1 と同じ — 先頭の行。outliner.js の
        // syncPageH1FromNodeText が page かキャンバスかで送り分ける）。キャンバスは開いている .out の note の直下（webview のパスは使わない）
        case 'syncNodeTextToCanvasTitle': {
            if (!isCanvasIdSegment(message.canvasId) || typeof message.text !== 'string') { break; }
            // spec 20261215-1541-mcp-canvas-write D7: ノードのキャンバスの実体は正典 nodeCanvasFileAt（.out と同じフォルダ — MCP の fractal_modify
            // set-text も同じ）。開いている .out の dir（webview のパスは使わない）
            const cvOut = fileManager.getCurrentFilePath();
            const cvAbs = nodeCanvasFileAt(cvOut && cvOut.endsWith('.out') ? path.dirname(path.resolve(cvOut)) : fileManager.getMainFolderPath(), message.canvasId);
            if (cvAbs) { applyCanvasTitle(fileManager, sender, cvAbs, message.text); }
            break;
        }

        // レビュー F5: md のキャンバスのカード（`[[題]](x.canvas)`）の「名前の変更」→ そのキャンバスの題（Add Page のリンクの名前 → page の
        // H1 と同じ）。md は mdFilePath（main / サイドパネル — SidePanelHostBridge が自分の md を付ける）
        case 'syncCanvasLinkTitle': {
            const md = String(message.mdFilePath || '');
            if (!md || typeof message.href !== 'string' || typeof message.title !== 'string' || !isCanvasLinkUrl(message.href)) { break; }
            const target = resolveCanvasOpenTarget(fileManager, canvasNoteFolders(fileManager, platform), { fromPath: md, href: message.href });
            if (target) { applyCanvasTitle(fileManager, sender, target.abs, message.title); }
            break;
        }

        case 'notesOpenCanvasAttachment': {
            const target = resolveCanvasOpenTarget(fileManager, canvasNoteFolders(fileManager, platform), message);
            if (!target) {
                // In-App のキャンバスのリンク（md の Cmd/Ctrl+Shift+クリック — 2026-12-13 レビュー）で、この note に無い・登録していない note のものは
                // In-App リンクの道へ（今までと同じ知らせ — その note が無い・キャンバスが無い）
                if (typeof message.href === 'string' && /^fractal:\/\//i.test(message.href) && platform.navigateInAppLink) {
                    platform.navigateInAppLink(message.href);
                    break;
                }
                platform.showErrorMessage?.(tOr('canvasAttachmentNotFound', 'The canvas was not found.'));
                break;
            }
            openCanvasTarget(fileManager, sender, platform, target, !!message.newTab);
            break;
        }

        // D6: Notes の md（メインペイン）の Cmd+/「キャンバス: キャンバスを足す」。返事 canvasCreatedAtPath（webview がカーソルの所に
        // `[[題]](relativePath)` を入れて絵を出す — Add Page の pageCreatedAtPath と同じ形）
        case 'notesMdCreateCanvasAuto': {
            const r = createCanvasForMd(fileManager, String(message.filePath || ''), String(message.title || ''));
            if (!r) {
                platform.showErrorMessage?.(tOr('canvasAttachmentCreateFailed', 'Could not create the canvas.'));
                break;
            }
            sender.postMessage({ type: 'canvasCreatedAtPath', ...r });
            break;
        }

        // D6: サイドパネルの md の Cmd+/「キャンバスを足す」（createPageAutoForSidePanel と同じ — 返事は sidePanelMessage で包む）
        case 'createCanvasAutoForSidePanel': {
            const r = createCanvasForMd(fileManager, String(message.sidePanelFilePath || ''), String(message.title || ''));
            if (!r) {
                platform.showErrorMessage?.(tOr('canvasAttachmentCreateFailed', 'Could not create the canvas.'));
                break;
            }
            sender.postMessage({ type: 'sidePanelMessage', data: { type: 'canvasCreatedAtPath', ...r } });
            break;
        }

        // D8: outliner のキャンバスのノード → md editor（importOutPageNodeToMd のキャンバス版）
        case 'importOutCanvasNodeToMd':
            importOutCanvasNodeToMd(fileManager, sender, message.payload || {}, message.sidePanelFilePath ?? null);
            break;

        // D8: outliner のキャンバスのノード → ツリー（notesImportOutPageNodeAsMd のキャンバス版）
        case 'notesImportOutCanvasNodeToTree':
            importOutCanvasNodeToTree(fileManager, sender, message.payload || {}, message.parentId ?? null, Number(message.index ?? 0));
            break;

        // D8: ツリーのキャンバス → outliner の drop 位置（notesImportMdIntoOut のキャンバス版。複数は notesImportTreeItemsBatch）
        case 'notesImportCanvasIntoOut':
            treeCanvasImportIntoOut(fileManager, sender, String(message.canvasId || ''), String(message.targetOutId || ''),
                message.targetNodeId ?? null, message.position ?? null);
            break;

        // D10: md の中のキャンバスの絵の材料（中身・題・画像の data URL）。返事 canvasPreviewData
        case 'notesCanvasPreview': {
            let results: unknown[] = [];
            try {
                results = await readCanvasPreviews(fileManager, canvasNoteFolders(fileManager, platform), String(message.fromPath || ''), Array.isArray(message.hrefs) ? message.hrefs : []);
            } catch (e) {
                console.error('[NotesMessageHandler] notesCanvasPreview failed:', e);
            }
            sender.postMessage({
                type: 'canvasPreviewData',
                requestId: typeof message.requestId === 'string' ? message.requestId : null,
                fromPath: message.fromPath || null,
                results,
            });
            break;
        }

        // spec 20261207-1302-outliner-db-link: DB リンク列を作るときの相手の候補（この note のツリーの .out のうち、リンクが解けて
        // 読めるもの — 正典 listDbLinkCandidates）と、列の相手のノードの一覧（stamp が同じなら送らない — resolveDbLinkTargets）
        case 'outlinerDbLinkCandidates': {
            let candidates: unknown[] = [];
            try {
                candidates = listDbLinkCandidates(fileManager.getMainFolderPath(), canvasNoteFolders(fileManager, platform), {
                    structure: fileManager.getStructure(),
                    selfPath: typeof message.selfPath === 'string' ? message.selfPath : fileManager.getCurrentFilePath(),
                });
            } catch (e) {
                console.error('[NotesMessageHandler] outlinerDbLinkCandidates failed:', e);
            }
            sender.postMessage({ type: 'outlinerDbLinkCandidatesResult', requestId: message.requestId ?? null, candidates, inNote: true });
            break;
        }
        case 'outlinerDbLinkResolve': {
            const urls: unknown[] = Array.isArray(message.urls) ? message.urls : [];
            let results: unknown[];
            try {
                results = resolveDbLinkTargets(canvasNoteFolders(fileManager, platform), urls, {
                    known: message.known, selfPath: typeof message.selfPath === 'string' ? message.selfPath : null,
                });
            } catch (e) {
                console.error('[NotesMessageHandler] outlinerDbLinkResolve failed:', e);
                results = urls.map((u) => ({ url: String(u || ''), missing: true, reason: 'unreadable' }));
            }
            sender.postMessage({ type: 'outlinerDbLinkResolved', requestId: message.requestId ?? null, results });
            break;
        }

        // spec 20261211-1033-db-relations-two-way: DB リンク（双方向）のつながりを読む・組を付け外す・列を作る / 消す・古い形の列を移す
        // （正典 handleRelationsMessage — VS Code 単体の .out と同じ関数）。頼んだ .out は webview の言う path を確かめてから
        // （note の直下の .out だけ — selfOutIdOf）。相手の .out を VS Code 単体のエディタで開いていれば、列はそのエディタへ渡す
        case 'outlinerDbRelations':
        case 'outlinerDbRelationEdit':
        case 'outlinerDbRelationCreate':
        case 'outlinerDbRelationDelete':
        case 'outlinerDbRelationMigrate': {
            const reply = handleRelationsMessage(message, notesRelationsCtx(fileManager, platform, message), deliverColumnChange);
            sender.postMessage(reply);
            notifyRelationFailure(platform, reply);
            break;
        }

        // spec 20261211-1033 D8: 選んだ DB リンクのセルの chip — 相手の行へ（In-App リンクの解決と同じ道）。newTab = Cmd/Ctrl+クリック:
        // webview 内の新しいタブで相手の .out を開き、開いたらその行へ（outlinerDbLinkPendingJump を先に送る — タブの updateData で飛ぶ）。
        // fractal:// 以外は開かない（chip のリンクは host が作った node のリンクだけ）
        case 'outlinerDbLinkOpen': {
            const href = String(message.href || '');
            if (!href.startsWith('fractal://')) { break; }
            if (message.newTab) {
                const t = resolveNodeLinkInNote(canvasNoteFolders(fileManager, platform), fileManager.getMainFolderPath(), href);
                if (t) {
                    fileManager.flushSave();
                    sender.postMessage({ type: 'outlinerDbLinkPendingJump', outFileKey: t.outPath, nodeId: t.nodeId });
                    sender.postMessage({ type: 'openInWebviewTab', filePath: t.outPath, kind: 'out' });
                    break;
                }
            }
            platform.navigateInAppLink?.(href);
            break;
        }

        case 'saveOutlinerClipboard': {
            const clipPagesDir = fileManager.getPagesDirPath();
            const clipFileDir = fileManager.getFileDirPath();
            const currentFilePath = fileManager.getCurrentFilePath();
            OutlinerClipboardStore.save({
                plainText: message.plainText,
                isCut: message.isCut,
                nodes: message.nodes,
                sourcePagesDirPath: clipPagesDir,
                sourceImagesDirPath: path.join(clipPagesDir, 'images'),
                sourceFileDirPath: clipFileDir,
                sourceOutDir: currentFilePath ? path.dirname(currentFilePath) : clipPagesDir,
                sourceOutFilePath: currentFilePath || undefined,   // ADRL-0121 rev1: containment をファイル単位にする
            });
            break;
        }

        case 'handlePageAssetsCross': {
            const clipData = OutlinerClipboardStore.get(message.clipboardPlainText);
            if (!clipData) break;
            // sprint 20260728-200503: stale cut メタ矯正（Store の isCut が真実）
            const pgCut = resolveCrossPasteCut(!!message.isCut, clipData.isCut);
            let effNewPageId = message.newPageId as string | null;
            if (pgCut.staleCutCorrected && !effNewPageId && message.pageId) {
                // webview は cut 分岐で旧 pageId を保持している → copy として新 id を発行し postback
                effNewPageId = crypto.randomUUID();
                console.warn('[NotesMessageHandler] stale cut meta corrected to copy (pageId re-issued):', message.pageId, '->', effNewPageId);
                sender.postMessage({
                    type: 'updateNodePageId',
                    nodeId: message.targetNodeId,
                    newPageId: effNewPageId
                });
            }
            const currentFilePath = fileManager.getCurrentFilePath();
            const destPagesDir = fileManager.getPagesDirPath();
            const pgHtml: HtmlAssetOutcome[] = [];   // spec 20261119-1746 N25: page md の 📎 の HTML を運んだ結果
            const result = handlePageAssets({
                srcOutDir: clipData.sourceOutDir,
                srcPagesDir: clipData.sourcePagesDirPath,
                destOutDir: currentFilePath ? path.dirname(currentFilePath) : destPagesDir,
                destPagesDir,
                pageId: message.pageId,
                newPageId: pgCut.effectiveIsCut ? null : effNewPageId,
                nodeImages: message.nodeImages || [],
                sameDirSkip: pgCut.effectiveIsCut,
                htmlResults: pgHtml,
            });
            // 複数 node の貼り付けは node ごとに message が来る → まとめて 1 回知らせる
            queueHtmlAssetResults(pgHtml);
            sender.postMessage({
                type: 'updateNodeImages',
                nodeId: message.targetNodeId,
                newImages: result.newNodeImages
            });
            break;
        }

        case 'copyImagesCross': {
            const imgClipData = OutlinerClipboardStore.get(message.clipboardPlainText);
            if (!imgClipData || !message.images) break;
            const imgCut = resolveCrossPasteCut(!!message.isCut, imgClipData.isCut);
            if (imgCut.staleCutCorrected) console.warn('[NotesMessageHandler] stale cut meta corrected to copy (images)');
            const currentFilePath = fileManager.getCurrentFilePath();
            const destPagesDir = fileManager.getPagesDirPath();
            const result = imgCut.effectiveIsCut
                ? moveImageAssets({
                    srcOutDir: imgClipData.sourceOutDir,
                    srcPagesDir: imgClipData.sourcePagesDirPath,
                    destOutDir: currentFilePath ? path.dirname(currentFilePath) : destPagesDir,
                    destPagesDir,
                    nodeImages: message.images
                })
                : copyImageAssets({
                    srcOutDir: imgClipData.sourceOutDir,
                    srcPagesDir: imgClipData.sourcePagesDirPath,
                    destOutDir: currentFilePath ? path.dirname(currentFilePath) : destPagesDir,
                    destPagesDir,
                    newNodeId: message.targetNodeId,
                    nodeImages: message.images
                });
            sender.postMessage({
                type: 'updateNodeImages',
                nodeId: message.targetNodeId,
                newImages: result.newNodeImages
            });
            break;
        }

        case 'pasteMdIntoOutliner': {
            // FR-XP-02 (sprint 20260808-000219): md 範囲選択 copy → outliner paste。
            // sourceContext (text/x-any-md-context 由来) を使い、複製 + 行→node 変換を一括実行。
            if (!message.mdText || !message.sourceContext || !message.targetNodeId) break;
            const xpCurrentFile = fileManager.getCurrentFilePath();
            const xpDestPagesDir = fileManager.getPagesDirPath();
            const xpHtml: HtmlAssetOutcome[] = [];   // spec 20261119-1746 N9: 📎 の HTML を運んだ結果（1 回の貼り付け = message 1 本）
            const xpResult = runMdIntoOutlinerPaste({
                mdText: message.mdText,
                sourceContext: message.sourceContext,
                isCut: !!message.isCut,
                destOutDir: xpCurrentFile ? path.dirname(xpCurrentFile) : xpDestPagesDir,
                destPagesDir: xpDestPagesDir,
                destImagesDir: fileManager.getOutlinerImageDirPath(),
                destFilesDir: fileManager.getFileDirPath(),
                htmlResults: xpHtml,
            });
            notifyHtmlAssetResults(xpHtml);
            sender.postMessage({
                type: 'pasteMdIntoOutlinerResult',
                targetNodeId: message.targetNodeId,
                nodes: xpResult.nodes,
            });
            break;
        }

        case 'handleFileAssetCross': {
            const fileClipData = OutlinerClipboardStore.get(message.clipboardPlainText);
            if (!fileClipData || !message.filePath) break;
            const faCut = resolveCrossPasteCut(!!message.isCut, fileClipData.isCut);
            if (faCut.staleCutCorrected) console.warn('[NotesMessageHandler] stale cut meta corrected to copy (file)');
            const currentFilePathFA = fileManager.getCurrentFilePath();
            const destFileDirFA = fileManager.getFileDirPath();
            const resultFA = handleFileAsset({
                srcOutDir: fileClipData.sourceOutDir,
                srcFileDir: fileClipData.sourceFileDirPath || path.join(fileClipData.sourceOutDir, 'files'),
                destOutDir: currentFilePathFA ? path.dirname(currentFilePathFA) : destFileDirFA,
                destFileDir: destFileDirFA,
                filePath: message.filePath,
                useCollisionSuffix: !faCut.effectiveIsCut,
                sameDirSkip: faCut.effectiveIsCut,
                // spec 20261119-1746 N1〜N3 / D1: HTML の参照先の画像は貼り付け先 .out の images dir（hint のある .out は files/ の隣と限らない）
                destImageDir: fileManager.getOutlinerImageDirPath(),
            });
            // 複数 node の貼り付けは node ごとに message が来る → まとめて 1 回知らせる
            if (resultFA.html) { queueHtmlAssetResults([{ name: path.basename(String(message.filePath)), result: resultFA.html }]); }
            sender.postMessage({
                type: 'updateNodeFilePath',
                nodeId: message.nodeId,
                newFilePath: resultFA.newFilePath
            });
            break;
        }

        case 'insertLink':
            if (platform.requestInsertLink) {
                platform.requestInsertLink(message.text || '', sender);
            }
            break;

        case 'setPageDir':
            platform.requestSetPageDir();
            break;

        case 'saveOutlinerImage': {
            if (platform.saveOutlinerImage && message.nodeId && message.dataUrl) {
                platform.saveOutlinerImage(message.nodeId, message.dataUrl, message.fileName);
            }
            break;
        }

        // ── Side Panel ──

        case 'openPageInSidePanel': {
            const pagePath = fileManager.getPageFilePath(message.pageId);
            if (fs.existsSync(pagePath)) {
                // FR-HP-08: 履歴記録は sidePanelManager.onFileOpened（sidepanel open の単一記録点）が担う。
                //   platform.openPageInSidePanel → sidePanel.openFile → onFileOpened で recordFileHistory される。
                //   ここで記録すると二重記録になるため呼ばない。
                platform.openPageInSidePanel(pagePath);
                sendFileListWithStructure(fileManager, sender);
            }
            break;
        }

        // FR-CT-03: page アイコン cmd+click → page md を webview 内タブで開く
        case 'openPageInTab': {
            const pagePath = fileManager.getPageFilePath(message.pageId);
            if (fs.existsSync(pagePath)) {
                if (platform.openFileInWebviewTab) {
                    platform.openFileInWebviewTab(pagePath);
                } else {
                    platform.openPageInSidePanel(pagePath); // タブ非対応環境フォールバック
                }
            }
            break;
        }

        // sprint 20260723-233506: webview 内マルチタブの host 協調
        case 'notesFlushActive':
            platform.flushActiveForTab?.();
            break;
        case 'notesRestoreSidePanel':
            if (typeof message.filePath === 'string' && message.filePath) {
                platform.restoreSidePanelForTab?.(message.filePath);
            }
            break;
        // sprint 20260724-063158 (FR-TP-06): タブ右クリック → standalone（VS Code 別タブ）で開く。
        case 'notesOpenInVscodeTab':
            if (typeof message.filePath === 'string' && message.filePath) {
                platform.openFileInEditor(message.filePath);  // 既存: vscode.openWith 'fractal.editor'
            }
            break;

        // sprint 20260725: 左ツリー右クリック「Open in new tab」→ webview 内タブ（md/.out 両対応・kind は host が拡張子で決定）
        case 'notesOpenFileInTab':
            if (typeof message.filePath === 'string' && message.filePath && platform.openFileInWebviewTab) {
                platform.openFileInWebviewTab(message.filePath);
            }
            break;

        // FR-CT-04 / FR-TF-10 rev (sprint 20260906-024639): tree の file item を kind='file' タブで開く。
        // webview は **id のみ**送る（絶対パスの解決・viewer 判定・縮退は platform 側）。
        case 'notesOpenTreeFileInTab':
            if (typeof platform.openTreeFileInTab === 'function' && typeof message.id === 'string' && message.id) {
                await platform.openTreeFileInTab(message.id, sender);
            }
            break;

        // FR-ONT-02 (sprint 20260906-024639): outliner node の 📎 file 添付を kind='file' タブで開く。
        // 現在開いている .out のパスは host が持つ（既存 openAttachedFile と同型の DI）。
        case 'openNodeFileInTab': {
            if (typeof platform.openNodeFileInTab === 'function' && typeof message.nodeId === 'string' && message.nodeId) {
                const currentFilePath = fileManager.getCurrentFilePath();
                if (currentFilePath) {
                    await platform.openNodeFileInTab(message.nodeId, currentFilePath, sender);
                }
            }
            break;
        }

        // ★reopen 2026-07-23: openPageFromHistory は廃止（Recent の page md も note-md・絶対パスで記録し
        //   bridge.openFile → notesOpenFile でメインペインに開くため、sidepanel 専用の page 開き経路は不要）。

        // FR-HP-06/07: history パネルの開閉状態・高さを永続化。
        case 'notesSaveHistoryPanelCollapsed':
            fileManager.saveHistoryPanelCollapsed(!!message.collapsed);
            break;

        case 'notesSaveHistoryPanelHeight':
            if (typeof message.height === 'number') {
                fileManager.saveHistoryPanelHeight(message.height);
            }
            break;

        case 'saveSidePanelFile': {
            // disk 書込を await してから履歴を再解決する（getHistoryWithFreshTitles は disk を読むため、
            // await しないと page md の新 H1 が disk 反映前に読まれて stale になる = レース）。
            await platform.saveSidePanelFile(message.filePath, message.content);
            // FR-TH-02: sidepanel md（tree item = note md の場合）の先頭 H1 を tree title に反映。
            let needFileListResend = fileManager.syncTitleFromH1(message.filePath, message.content);
            // FR-HP（sidepanel で開いた md の Recent title 反映）: sidepanel で開いた md が
            // Recent 履歴に note-md（絶対パス）として存在するなら、その H1 編集を Recent に反映するため
            // history を再送する。syncTitleFromH1 は tree item（items）専用で items 外 md（page md / 他 note md）を
            // 拾わないため、これが無いと items 外 md の H1 変更が Recent に永久に反映されない（別ファイルを開いても
            // notesOpenFile を通らない sidepanel-only 操作では再送されない）。
            // ★reopen 2026-07-23: page-md kind 廃止に伴い、旧「basename=pageId が page-md 履歴」判定を
            //   「絶対パス一致の note-md 履歴」判定に置換（統一後 page md も note-md・絶対パスで記録される）。
            if (!needFileListResend) {
                const fp = path.resolve(message.filePath);
                const hasHistory = (fileManager.getHistory() || []).some(
                    (e) => e.kind === 'note-md' && path.resolve(e.id) === fp);
                if (hasHistory) { needFileListResend = true; }
            }
            if (needFileListResend) {
                sendFileListWithStructure(fileManager, sender);
            }
            break;
        }

        // FR-TH-04: outliner の page node text 確定 → 添付 page md の先頭 H1 を text に同期。
        // notes モードは fileManager.getPageFilePath(pageId)（1引数）で解決。
        case 'syncNodeTextToPageH1': {
            if (!message.pageId || typeof message.text !== 'string') break;
            // 正典 notes-ops-core.syncPageH1FromNodeText（MCP の set-text も同じ関数で H1 を同期する）
            syncPageH1FromNodeText(fileManager.getPageFilePath(message.pageId), message.text); // 冪等・byte skip
            break;
        }

        case 'sidePanelClosed':
            platform.handleSidePanelClosed();
            break;

        case 'sidePanelOpenLink':
            platform.handleSidePanelOpenLink(message.href, message.sidePanelFilePath);
            break;

        // サイドパネルの md のリンクの Cmd/Ctrl+Shift+クリック（SidePanelHostBridge.openLinkInTab → 共有 factory）。
        // その md（sidePanelFilePath）が無ければ解く基準が無いので開かない（openLinkInTab の絶対パスの口へは落とさない）
        case 'sidePanelOpenLinkInTab':
            if (typeof message.href === 'string' && message.href && typeof message.sidePanelFilePath === 'string' && message.sidePanelFilePath) {
                platform.handleSidePanelOpenLinkInTab?.(message.href, message.sidePanelFilePath);
            }
            break;

        case 'sidePanelOpenInTextEditor':
            platform.handleSidePanelOpenInTextEditor?.(message.sidePanelFilePath);
            break;

        case 'sendToChat':
            if (message.sidePanelFilePath && message.startLine != null && message.endLine != null) {
                platform.sendToChatFromSidePanel?.(
                    message.sidePanelFilePath, message.startLine, message.endLine, message.selectedMarkdown || ''
                );
            }
            break;

        case 'getSidePanelImageDir':
            if (message.sidePanelFilePath) {
                platform.sendSidePanelImageDir(message.sidePanelFilePath);
            }
            break;

        case 'pasteWithAssetCopy':
            if (message.sidePanelFilePath && message.markdown && message.sourceContext && platform.pasteWithAssetCopy) {
                // FR-XP-01 (sprint 20260808-000219): destination は結果の宛先札（main-md /
                // sidepanel / 旧形式 undefined）。host は解釈せず echo back するだけ。
                platform.pasteWithAssetCopy(message.markdown, message.sourceContext, message.sidePanelFilePath, message.destination);
            }
            break;

        // outliner node リスト paste の添付複製 (sprint 20260727-124904 / ADRL-0001)。
        // 宛先 = sidepanel の md (sidePanelFilePath)。nodes の真実は OutlinerClipboardStore
        // (cmd+c 時に保存済み・ソース dir 込み) — message.nodes は検知用 (NFR-NP-03)。
        case 'pasteOutlinerNodesWithAssets':
            if (message.sidePanelFilePath && platform.pasteOutlinerNodesWithAssets) {
                // FR-PDB-01 (sprint 20260818-183407): destination 札を platform（echo 側）へ貫通
                platform.pasteOutlinerNodesWithAssets(message.plainText || '', message.nodes || [], message.sidePanelFilePath, message.destination, !!message.isCut);
            } else {
                // TASK-B5 防御: 宛先 md が特定できない場合でも paste 自体は成立させる
                // (添付複製なしのリストのみ md を返す。silent no-op で「貼れない」にしない)
                const fallbackLines = ((message.nodes || []) as Array<{ text?: string; level?: number }>).map(
                    (n) => `${'  '.repeat(Math.max(0, n.level || 0))}- ${String(n.text || '').replace(/\n/g, ' ')}`);
                sender.postMessage({
                    type: 'pasteWithAssetCopyResult',
                    markdown: fallbackLines.join('\n') + '\n',
                    destination: message.destination,
                });
            }
            break;

        case 'extractDataUrlsInPastedMd':
            if (message.markdown && platform.extractDataUrlsInPastedMd) {
                // FR-PDB-02 (sprint 20260818-183407): destination 札を platform（echo 側）へ貫通
                platform.extractDataUrlsInPastedMd(message.markdown, message.sidePanelFilePath, message.destination);
            }
            break;

        case 'insertImage':
            if (message.sidePanelFilePath) {
                platform.requestInsertImage(message.sidePanelFilePath);
            }
            break;

        case 'saveImageAndInsert':
            if (message.sidePanelFilePath && message.dataUrl) {
                platform.saveImageToDir(message.dataUrl, message.fileName, message.sidePanelFilePath);
            }
            break;

        case 'readAndInsertImage':
            if (message.sidePanelFilePath && message.filePath) {
                platform.readAndInsertImage(message.filePath, message.sidePanelFilePath);
            }
            break;

        case 'saveFileAndInsert':
            if (message.sidePanelFilePath && message.dataUrl && platform.saveFileToDir) {
                platform.saveFileToDir(message.dataUrl, message.fileName, message.sidePanelFilePath);
            }
            break;

        case 'readAndInsertFile':
            if (message.sidePanelFilePath && message.filePath && platform.readAndInsertFile) {
                platform.readAndInsertFile(message.filePath, message.sidePanelFilePath);
            }
            break;

        // FR-B07: Notes sidepanel md への .md D&D → subpage 登録（sidepanel md と同階層）
        case 'saveMdAsSubpage':
            if (message.sidePanelFilePath && message.dataUrl && platform.saveMdAsSubpageForSidePanel) {
                platform.saveMdAsSubpageForSidePanel(message.dataUrl, message.fileName, message.sidePanelFilePath);
            }
            break;

        case 'readAndInsertMdAsSubpage':
            if (message.sidePanelFilePath && message.filePath && platform.readMdAsSubpageForSidePanel) {
                platform.readMdAsSubpageForSidePanel(message.filePath, message.sidePanelFilePath);
            }
            break;

        case 'saveDrawioAndInsert':
            if (message.sidePanelFilePath && message.dataUrl && platform.saveDrawioToDir) {
                platform.saveDrawioToDir(message.dataUrl, message.fileName, message.sidePanelFilePath);
            }
            break;

        // ── ADR-008: Notes 内 .md メインペイン editor 用 ──
        case 'notesMdSaveImage':
            if (message.dataUrl && platform.saveMdImageToDir) {
                platform.saveMdImageToDir(message.dataUrl, message.fileName);
            }
            break;

        case 'notesMdReadAndInsertImage':
            if (message.filePath && platform.readAndInsertMdImage) {
                platform.readAndInsertMdImage(message.filePath);
            }
            break;

        case 'notesMdSaveFile':
            if (message.dataUrl && platform.saveMdFileToDir) {
                platform.saveMdFileToDir(message.dataUrl, message.fileName);
            }
            break;

        case 'notesMdReadAndInsertFile':
            if (message.filePath && platform.readAndInsertMdFile) {
                platform.readAndInsertMdFile(message.filePath);
            }
            break;

        // FR-B07 (sprint 20260804-145603): Notes md メインペインの .md D&D → subpage 登録
        case 'notesMdSaveMdAsSubpage':
            if (message.dataUrl && platform.saveMdAsSubpageForNotesMd) {
                platform.saveMdAsSubpageForNotesMd(message.dataUrl, message.fileName);
            }
            break;

        case 'notesMdReadMdAsSubpage':
            if (message.filePath && platform.readMdAsSubpageForNotesMd) {
                platform.readMdAsSubpageForNotesMd(message.filePath);
            }
            break;

        // FR-B09 (TASK-08): ファイルツリー md → md editor D&D（コピーせず既存 md へ subpage リンク）
        case 'notesMdLinkMdAsSubpage':
            if (message.filePath && platform.linkMdAsSubpageForNotesMd) {
                platform.linkMdAsSubpageForNotesMd(message.filePath, message.mdFileId || null);
            }
            break;

        // TASK-17: ファイルツリー md → sidepanel md D&D（同一 note 判定は host 側）
        // FR-MSEL-04 / NFR-MSEL-02 (TASK-35): note tree 複数選択 → md 本文（subpage リンク）
        case 'linkMdAsSubpageBatch': {
            if (typeof platform.linkMdAsSubpageBatch === 'function') {
                await platform.linkMdAsSubpageBatch(
                    Array.isArray(message.items) ? message.items : [],
                    message.sidePanelFilePath ?? null, sender);
            }
            break;
        }
        case 'linkMdAsSubpage':
            if (message.filePath && message.sidePanelFilePath && platform.linkMdAsSubpageForSidePanel) {
                platform.linkMdAsSubpageForSidePanel(message.filePath, message.mdFileId || null, message.sidePanelFilePath);
            }
            break;

        // v0.207.86: Notes 内 .md メインペインの cmd+/ → Add Page
        case 'notesMdCreatePageAuto':
            if (platform.notesMdCreatePageAuto) {
                platform.notesMdCreatePageAuto(message.filePath || '');
            }
            break;

        case 'notesMdUpdatePageH1':
            if (platform.notesMdUpdatePageH1) {
                platform.notesMdUpdatePageH1(
                    message.filePath || '',
                    message.relativePath || '',
                    message.h1Text || ''
                );
            }
            break;

        // v0.207.86: Notes 内 .md からのリンククリック route
        case 'notesMdOpenLink':
            if (platform.notesMdOpenLink) {
                platform.notesMdOpenLink(message.filePath || '', message.href || '');
            }
            break;

        case 'notesMdOpenLinkInTab':
            if (platform.notesMdOpenLinkInTab) {
                platform.notesMdOpenLinkInTab(message.filePath || '', message.href || '');
            }
            break;

        // v0.207.88: notes md ヘッダーの「新タブで開く」ボタン
        case 'notesMdOpenSelfInNewTab':
            if (platform.notesMdOpenSelfInNewTab) {
                platform.notesMdOpenSelfInNewTab(message.filePath || '');
            }
            break;

        case 'readAndInsertDrawio':
            if (message.sidePanelFilePath && message.filePath && platform.readAndInsertDrawio) {
                platform.readAndInsertDrawio(message.filePath, message.sidePanelFilePath);
            }
            break;

        case 'requestCreateDrawio':
            if (platform.requestCreateDrawio) {
                platform.requestCreateDrawio(message.sidePanelFilePath || '');
            }
            break;

        case 'createPageAutoForSidePanel':
            if (platform.createPageAutoForSidePanel) {
                platform.createPageAutoForSidePanel(message.sidePanelFilePath || '');
            }
            break;

        case 'sidePanelNavigateBack':
            if (platform.sidePanelNavigateBack) {
                platform.sidePanelNavigateBack(message.sidePanelFilePath || '');
            }
            break;

        case 'sidePanelNavigateForward':
            if (platform.sidePanelNavigateForward) {
                platform.sidePanelNavigateForward(message.sidePanelFilePath || '');
            }
            break;

        // ── Links ──

        case 'openLink':
            if (message.href) {
                if (message.href.startsWith('fractal://')) {
                    if (platform.navigateInAppLink) {
                        platform.navigateInAppLink(message.href);
                    }
                } else {
                    platform.openExternalLink(message.href);
                }
            }
            break;

        // FR-FV-07（sprint 20260815-075428 SEC-2）: viewer「OS で開く」フォールバック。
        // sidepanel/note 面の file-viewer.js が送る（standalone 面は fileViewerProvider が直接処理）
        case 'openExternalFallback':
            if (message.filePath && platform.openViewerFallback) {
                platform.openViewerFallback(String(message.filePath));
            }
            break;

        // FR-FV-08: viewer ツールバー 4 アクション → provider（platform）へ委譲。
        // optional メソッドなので未実装の面では no-op（openViewerFallback と同じ契約）。
        case 'viewerOpenInNewTab':
            if (message.filePath) {
                platform.viewerOpenInNewTab?.(String(message.filePath), message.kind ? String(message.kind) : undefined);
            }
            break;

        case 'viewerCopyPath':
            if (message.filePath) {
                platform.viewerCopyPath?.(String(message.filePath));
            }
            break;

        case 'viewerCopyInAppLink':
            if (message.filePath) {
                platform.viewerCopyInAppLink?.(String(message.filePath));
            }
            break;

        case 'viewerExportFile':
            if (message.filePath) {
                platform.viewerExportFile?.(String(message.filePath));
            }
            break;

        case 'openLinkInTab':
            // sprint 20260723-233506: Notes サイドパネル「Open in tab」（outliner.js の side-panel-open-tab）は
            // ここに落ちる（host=outlinerHostBridge → shared openLinkInTab → type:'openLinkInTab'）。
            // .md は VS Code 別タブでなく webview 内タブで開く（FR-TAB-02 / NFR-TAB-04）。
            if (message.href) {
                const lower = String(message.href).toLowerCase();
                if ((lower.endsWith('.md') || lower.endsWith('.markdown')) && platform.openFileInWebviewTab) {
                    platform.openFileInWebviewTab(message.href);
                } else {
                    platform.openFileInEditor(message.href);
                }
            }
            break;

        case 'copyImageToClipboard':
            if (message.absPath) {
                platform.copyImageToClipboard?.(message.absPath);
            }
            break;

        case 'openImageInNewTab':
            if (message.absPath) {
                platform.openImageInNewTab?.(message.absPath);
            }
            break;

        case 'openDrawioExternal':
            if (message.absPath) {
                platform.openDrawioExternal?.(message.absPath);
            }
            break;

        // ── Left File Panel Operations ──

        case 'notesOpenFile': {
            fileManager.flushSave();
            let content = fileManager.openFile(message.filePath);
            if (content !== null) {
                if (platform.saveLastOpenedFile) {
                    platform.saveLastOpenedFile(message.filePath);
                }

                const isMd = message.filePath.endsWith('.md');
                // FR-HP-03: 履歴に記録（sendFileListWithStructure が structure ごと送るので、その前に）。
                // spec 20261027-1142-recent-history-nav D3: Back / Forward からの open（noHistory）は記録しない。
                if (!message.noHistory) { fileManager.recordFileHistory(message.filePath, 'main'); }
                if (isCanvasFilePath(message.filePath)) {
                    // spec 20261201-1713-canvas D3: canvas は main pane の canvas で開く（JSON.parse に流さない — 壊れていても開く）
                    openCanvasInMainPane(fileManager, sender, platform, message.filePath, content);
                } else if (isMd) {
                    sendFileListWithStructure(fileManager, sender, message.filePath);
                    sender.postMessage({
                        type: 'updateData',
                        kind: 'md',
                        markdown: content,
                        filePath: message.filePath,
                        documentBaseUri: platform.getMdDocumentBaseUri?.(message.filePath) || '',
                        fileChangeId: fileManager.getFileChangeId(),
                        outFileKey: fileManager.getCurrentFilePath(),
                        // FR-TP-04: tab 名用 title（items 優先 → 先頭 H1 → basename）
                        title: fileManager.resolveTitleForPath(message.filePath, content),
                    });
                    platform.sendMdDirStatus?.();
                    platform.sendResourceAccessStatus?.(message.filePath, content);
                    platform.mdMainOpened?.(message.filePath);
                    // search hit からの open の場合、markdown pane が rebuild された後に
                    // ヒット箇所へジャンプ + 黄色ハイライト (scrollToText)。
                    // EditorInstance の構築 & DOM レンダリング完了を待つため delay。
                    if (message.searchQuery) {
                        const sq = message.searchQuery;
                        const so = typeof message.searchOccurrence === 'number'
                            ? message.searchOccurrence : 0;
                        setTimeout(() => {
                            sender.postMessage({
                                type: 'scrollToText',
                                text: sq,
                                occurrence: so,
                            });
                        }, 500);
                    }
                } else {
                    platform.mdMainClosed?.();
                    const data = JSON.parse(content);
                    sendFileListWithStructure(fileManager, sender, message.filePath);
                    const isDailyNotes = path.basename(message.filePath) === 'dailynotes.out';
                    sender.postMessage({ type: 'updateData', kind: 'out', data, fileChangeId: fileManager.getFileChangeId(), outFileKey: fileManager.getCurrentFilePath(), isDailyNotes, title: (typeof data.title === 'string' && data.title) ? data.title : fileManager.resolveTitleForPath(message.filePath, content) });
                }
            } else {
                // ファイル読み込み失敗: 元のファイルリストを再送信してUI状態を復元
                // sprint 20260901-075849 TASK-77 / FR-OPF-01: 失敗を無言にしない。
                // .out の JSON が壊れていると openFile が null を返すだけで、
                // tree の item を click しても「何も起きない = 開かない」状態になっていた
                // （実例: 転送事故で 2 世代が byte 単位で混ざった .out）。理由を添えて提示する。
                const reason = fileManager.getLastOpenError() || '';
                const label = path.basename(String(message.filePath || ''));
                platform.showErrorMessage?.(
                    (t('noteOpenFailed') || 'Failed to open this file')
                    + ': ' + label + (reason ? ' — ' + reason : '')
                );
                sendFileListWithStructure(fileManager, sender);
            }
            break;
        }

        case 'notesCreateFile': {
            fileManager.flushSave();
            const filePath = fileManager.createFile(message.title || 'Untitled', message.parentId || null, message.afterId || null);
            const content = fileManager.openFile(filePath);
            if (content !== null) {
                if (platform.saveLastOpenedFile) {
                    platform.saveLastOpenedFile(filePath);
                }
                const data = JSON.parse(content);
                // spec 20261211-0047-back-forward-browser-like D3: 作ったものもメインペインに開いたものとして Recent に記録する
                //（notesCreateCanvasFile と同じ。Back / Forward の道はこれで伸びる）
                fileManager.recordFileHistory(filePath, 'main');
                sendFileListWithStructure(fileManager, sender, filePath);
                sender.postMessage({ type: 'updateData', kind: 'out', data, fileChangeId: fileManager.getFileChangeId(), outFileKey: fileManager.getCurrentFilePath() });
            }
            break;
        }

        case 'notesCreateMarkdownFile': {
            fileManager.flushSave();
            const filePath = fileManager.createMarkdownFile(message.title || 'Untitled', message.parentId || null, message.afterId || null);
            const content = fileManager.openFile(filePath);
            if (content !== null) {
                if (platform.saveLastOpenedFile) {
                    platform.saveLastOpenedFile(filePath);
                }
                fileManager.recordFileHistory(filePath, 'main');   // spec 20261211-0047 D3（notesCreateFile と同じ）
                sendFileListWithStructure(fileManager, sender, filePath);
                sender.postMessage({
                    type: 'updateData',
                    kind: 'md',
                    markdown: content,
                    filePath,
                    documentBaseUri: platform.getMdDocumentBaseUri?.(filePath) || '',
                    fileChangeId: fileManager.getFileChangeId(),
                    outFileKey: fileManager.getCurrentFilePath(),
                });
                platform.sendMdDirStatus?.();
                platform.sendResourceAccessStatus?.(filePath, content);
                platform.mdMainOpened?.(filePath);
            }
            break;
        }

        // spec 20261201-1713-canvas D3: ツリーの新規からキャンバスを作る（作る形は正典 canvas-model — NotesFileManager.createCanvasFile）
        case 'notesCreateCanvasFile': {
            fileManager.flushSave();
            const filePath = fileManager.createCanvasFile(message.title || 'Untitled', message.parentId || null, message.afterId || null);
            const content = fileManager.openFile(filePath);
            if (content !== null) {
                fileManager.recordFileHistory(filePath, 'main');
                openCanvasInMainPane(fileManager, sender, platform, filePath, content);
            }
            break;
        }

        // D6: canvas の保存（編集のたび — webview が 300ms まとめる）。宛先は filePath で決める（main pane が別のファイルに
        // 切り替わった後に遅れて届いた保存でも、その canvas にだけ書く）。中身は正典で検査（壊れた・未知の version は書かない）
        case 'notesSaveCanvas': {
            const fp = String(message.filePath || '');
            const content = typeof message.content === 'string' ? message.content : '';
            const baseHash = typeof message.baseHash === 'string' ? message.baseHash : null;
            // 台帳に無くても note の直下に実体があれば台帳に戻して書く（外 — canvas を知らない古い版の Fractal 等 — が台帳から
            // 外しただけ。r.reregistered → ツリーを描き直す）
            const r = fileManager.saveCanvasFile(fp, content, { baseHash });
            if (!r.ok) {
                console.warn('[NotesMessageHandler] notesSaveCanvas rejected:', r.reason, fp);
                if (r.reason === 'disk_broken' || r.reason === 'disk_read_only') {
                    // 外が読めない中身・この版より新しい version にした — 混ぜられない（spec 20261215-1541 D4 の例外）: webview をその中身で読み直させ
                    //（「開けません」・読み取り専用）、知らせる
                    if (typeof r.disk === 'string' && fileManager.getCurrentFilePath() === fp) { postCanvasExternalUpdate(sender, fp, r.disk, r.baseHash); }
                    platform.showErrorMessage?.(tOr('canvasCannotOpen', 'This canvas cannot be opened') + ': ' + path.basename(fp));
                } else if (r.reason === 'conflict' && typeof r.disk === 'string') {
                    // 楽観ロックで混ぜられなかった（混ぜる途中の失敗 — spec 20261215-1541 D4 の例外）: 外（MCP・別の画面・同期）が先に書いた中身を
                    // 消さない。webview はその中身で読み直す（この保存の編集は残らないので知らせる）。開いている canvas が別のファイルへ移っていれば知らせるだけ
                    if (fileManager.getCurrentFilePath() === fp) { postCanvasExternalUpdate(sender, fp, r.disk, r.baseHash); }
                    platform.showInformationMessage?.(tOr('canvasReloadedExternal', 'The canvas was changed outside this editor, so it was reloaded. Your last change was not saved.') + ' (' + path.basename(fp) + ')');
                } else {
                    // 受けなかった（消した・移した canvas / 読めない中身 / 実体が消えた後の古い編集）— 編集が黙って消えないように知らせる
                    notifyCanvasNotSaved(platform, fp, r.reason || 'unknown');
                }
                if (r.titleChanged || r.reregistered) { sendFileListWithStructure(fileManager, sender); }
                break;
            }
            // spec 20261215-1541-mcp-canvas-write D4: 外（MCP・AI の plugin・別の画面・同期）が先に書いていた — 正典で混ぜて書いた（衝突の数は
            // NotesFileManager がログに残す）。webview に混ぜた中身を送る（基準 = この保存の中身 — webview はまだ送っていない編集と混ぜる）。
            // 開いている canvas が別のファイルへ移っていれば送らない（次に開いたときに読む）
            if (r.merged && fileManager.getCurrentFilePath() === fp) { postCanvasExternalUpdate(sender, fp, r.merged.text, r.merged.baseHash); }
            if (r.titleChanged || r.reregistered) { sendFileListWithStructure(fileManager, sender); }
            // spec 20261208-1235-canvas-as-attachment D10: md の中のこのキャンバスの絵を描き直させる（ほかのタブの md・サイドパネルの md）
            sender.postMessage({ type: 'canvasFileChanged', filePath: fp });
            break;
        }

        // D2 / D7: リンクカードのタイトル・冒頭を元から引く（ファイルには持たない）。元が無ければ missing
        case 'notesResolveCanvasLinks': {
            const urls = (Array.isArray(message.urls) ? message.urls : []).map(String);
            let results: unknown[] = [];
            try {
                results = resolveCanvasLinks(canvasNoteFolders(fileManager, platform), urls);
            } catch (e) {
                console.error('[NotesMessageHandler] notesResolveCanvasLinks failed:', e);
                results = urls.map((url: string) => ({ url, title: '', excerpt: '', kind: '', missing: true }));
            }
            sender.postMessage({ type: 'canvasLinksResolved', filePath: message.filePath || null, results });
            break;
        }

        // D8: 貼った / 落としたファイルパス — md・.out は登録済みの note から引いて In-App リンクに、画像のファイルはこの note の
        // images/ へ写して item.src を返す（2026-12-03 追加。保存先は notesSaveCanvasImage と同じ — D5）。ほかは null = 文字の付箋
        case 'notesResolveCanvasPastePaths': {
            const fp = String(message.filePath || '');
            const paths = (Array.isArray(message.paths) ? message.paths : []).map(String);
            let restored = false;
            let unregistered = false;
            // 画像を写すのは開いている canvas の宛先だけ。台帳に無くても note の直下に実体があれば戻して続ける
            //（notesSaveCanvasImage と同じ — ensureCanvasRegistered。画像の行が無ければ呼ばない = 台帳を触らない）
            const images: CanvasPasteImageTarget | null = isCanvasFilePath(fp) ? {
                canvasPath: fp,
                imageDir: fileManager.getMdImagesDirPath(),
                // spec 20261207-0011-canvas-round2 D1: 画像でないファイルは note の files/ へ写してファイルのカード（ツリーの添付と同じ置き場）
                fileDir: fileManager.getMdFilesDirPath(),
                prepare: () => {
                    const reg = fileManager.ensureCanvasRegistered(fp);
                    restored = reg === 'restored';
                    unregistered = !reg;
                    return !!reg;
                },
            } : null;
            let results: CanvasPathLink[] = [];
            try {
                results = resolveCanvasPastePaths(canvasNoteFolders(fileManager, platform), paths, images);
            } catch (e) {
                console.error('[NotesMessageHandler] notesResolveCanvasPastePaths failed:', e);
                results = paths.map((p: string) => ({ path: p, link: null }));
            }
            if (restored) { sendFileListWithStructure(fileManager, sender); }
            // 写せなかった画像は webview が置かずに「保存できませんでした」を出す。理由は host が知らせる（notesSaveCanvasImage と同じ）
            if (unregistered) { notifyCanvasNotSaved(platform, fp, 'not_registered'); }
            if (results.some((r) => r.imageError === 'too-large')) {
                platform.showErrorMessage?.(tOr('canvasImageTooLarge', 'The image is too large.'));
            }
            if (results.some((r) => r.imageError === 'read-failed' || r.imageError === 'write-failed')) {
                platform.showErrorMessage?.(tOr('canvasImageSaveFailed', 'Could not save the image.'));
            }
            // round2 D9: 写せなかったファイル（ツリーの添付の取り込みと同じ上限を超えた・読めない・書けない）は置かずに知らせる
            if (results.some((r) => r.fileError === 'too-large')) {
                platform.showErrorMessage?.(tOr('canvasFileTooLarge', 'The file is too large (max 50 MB).'));
            }
            if (results.some((r) => r.fileError === 'read-failed' || r.fileError === 'write-failed')) {
                platform.showErrorMessage?.(tOr('canvasFileSaveFailed', 'Could not save the file.'));
            }
            sender.postMessage({ type: 'canvasPastePathsResolved', filePath: message.filePath || null, requestId: message.requestId, results });
            break;
        }

        // D5: 画像の貼り付け・D&D・ツールバー → note の images/ に保存して item.src（canvas からの相対パス）を返す
        case 'notesSaveCanvasImage': {
            const fp = String(message.filePath || '');
            // 台帳に無くても note の直下に実体があれば台帳に戻して続ける（notesSaveCanvas と同じ — ensureCanvasRegistered）
            const reg = fileManager.ensureCanvasRegistered(fp);
            if (!reg) {
                // webview は「画像を保存できませんでした」を出す。理由（canvas がもう note に無い）は host が知らせる
                notifyCanvasNotSaved(platform, fp, 'not_registered');
                sender.postMessage({ type: 'canvasImageSaved', filePath: fp, requestId: message.requestId, error: 'not-registered' });
                break;
            }
            if (reg === 'restored') { sendFileListWithStructure(fileManager, sender); }
            if (message.asFile === true) {
                // spec 20261207-0011-canvas-round2 D1 / D9: 画像でないファイル → note の files/（ツリーの添付と同じ置き場）へ写して
                // ファイルのカードの { src, name, size }。上限はツリーの添付の取り込みと同じ（超えたら置かずに知らせる）
                const fr = saveCanvasFileData(fp, fileManager.getMdFilesDirPath(), message.dataUrl, message.fileName);
                if ('src' in fr) {
                    sender.postMessage({ type: 'canvasImageSaved', filePath: fp, requestId: message.requestId, asFile: true, src: fr.src, name: fr.name, size: fr.size });
                } else {
                    if (fr.error === 'too-large') {
                        platform.showErrorMessage?.(tOr('canvasFileTooLarge', 'The file is too large (max 50 MB).'));
                    } else {
                        platform.showErrorMessage?.(tOr('canvasFileSaveFailed', 'Could not save the file.') + (fr.detail ? ' ' + fr.detail : ''));
                    }
                    sender.postMessage({ type: 'canvasImageSaved', filePath: fp, requestId: message.requestId, asFile: true, error: fr.error });
                }
                break;
            }
            const r = saveCanvasImageFile(fp, fileManager.getMdImagesDirPath(), message.dataUrl, message.fileName);
            if ('src' in r) {
                sender.postMessage({ type: 'canvasImageSaved', filePath: fp, requestId: message.requestId, src: r.src });
            } else {
                if (r.error === 'too-large') {
                    platform.showErrorMessage?.(tOr('canvasImageTooLarge', 'The image is too large.'));
                } else if (r.error === 'write-failed') {
                    platform.showErrorMessage?.(tOr('canvasImageSaveFailed', 'Could not save the image.') + (r.detail ? ' ' + r.detail : ''));
                }
                sender.postMessage({ type: 'canvasImageSaved', filePath: fp, requestId: message.requestId, error: r.error });
            }
            break;
        }

        // spec 20261207-0011-canvas-round2 D3: ファイルのカードのダブルクリック。src は canvas の中身（外から作れる —
        // L-20261202-content-links-open-external）なので、この note の直下の canvas の src が note の files/ の中の普通のファイルのときだけ
        //（`..`・絶対パス・スキームは開かない — resolveCanvasFileSrc）、ツリーの添付と同じ開き方（Fractal のビューア / それ以外は OS の既定）で開く
        case 'notesOpenCanvasFile': {
            const target = canvasFileCardTarget(fileManager, platform, message);
            if (!target) { break; }
            if (typeof platform.openNoteFilesExternal === 'function') {
                await platform.openNoteFilesExternal(target.rel, sender);
            }
            break;
        }

        // spec 20261211-0047-canvas-sidepanel-open D1: ファイルのカードの「新しいタブで開く」= ツリーの添付の「新しいタブで開く」と同じ
        //（webview 内の kind 'file' のタブ — openFileInWebviewTab。Recent は main — openTreeFileInTab と同じ）。タブで見られないもの（ビューアの
        // 対象外・50MB 超 — openFileInWebviewTab が false）は「開く」と同じ開き方（OS の既定）。どちらも canvas は今のタブに残る
        case 'notesOpenCanvasFileInNewTab': {
            const target = canvasFileCardTarget(fileManager, platform, message);
            if (!target) { break; }
            fileManager.flushSave();
            if (platform.openFileInWebviewTab?.(target.abs, 'file') === true) {
                fileManager.recordViewerFileHistory(target.abs, 'main');
                sendFileListWithStructure(fileManager, sender);
                break;
            }
            if (typeof platform.openNoteFilesExternal === 'function') {
                await platform.openNoteFilesExternal(target.rel, sender);
            }
            break;
        }

        // spec 20261211-0047-canvas-sidepanel-open D1 / D2: ファイルのカードの「サイドパネルで開く」・Cmd/Ctrl+/ = サイドパネルのビューア
        //（outliner の 📎 と同じ — openFileInSidePanel。Recent は side — sidePanel の記録の 1 か所）。canvas はメインペインに残る
        case 'notesOpenCanvasFileInSidePanel': {
            const target = canvasFileCardTarget(fileManager, platform, message);
            if (!target) { break; }
            if (typeof platform.openFileInSidePanel === 'function') {
                await platform.openFileInSidePanel(target.abs, sender);
            } else if (typeof platform.openNoteFilesExternal === 'function') {
                await platform.openNoteFilesExternal(target.rel, sender);   // サイドパネルの無い面: 「開く」と同じ
            }
            break;
        }

        // round2 D1: ファイルのカードの実体があるか（無い・開けない src は missing — webview は「見つかりません」）
        case 'notesResolveCanvasFiles': {
            const fp = String(message.filePath || '');
            const srcs: unknown[] = Array.isArray(message.srcs) ? message.srcs : [];
            const results = canvasInThisNote(fileManager, fp)
                ? resolveCanvasFiles(fp, [fileManager.getMdFilesDirPath()], srcs)
                : srcs.filter((s): s is string => typeof s === 'string').map((src) => ({ src, missing: true }));
            sender.postMessage({ type: 'canvasFilesResolved', filePath: message.filePath || null, results });
            break;
        }

        // D7: リンクカードの Cmd/Ctrl+クリック = webview 内の新しいタブで開く（md / .out / canvas。node・page はその .out）。
        // spec 20261211-0047-canvas-sidepanel-open D1: この note のツリーの添付のリンクは kind 'file' のタブ（ファイルのカードと同じ —
        // 今までは通常の開き方 = canvas の今のタブに出していた）。開けないもの（タブで見られない添付・別の note・見つからない）は
        // 通常の openLink（In-App リンクの解決）に回す
        case 'notesOpenCanvasLinkInNewTab': {
            const href = String(message.href || '');
            // D2: リンクカードは In-App リンクだけ。ほかの scheme（file:// の .app・vscode:// など）は OS に渡さない
            //（中身は canvas のファイル・貼った clip から来る — 外から作れる）
            if (!href.startsWith('fractal://')) { break; }
            const folders = canvasNoteFolders(fileManager, platform);
            const target = resolveCanvasLinkTargetPath(folders, href);
            const sameNote = !!target && path.resolve(path.dirname(target.filePath)) === path.resolve(fileManager.getMainFolderPath());
            const fileTarget = target ? null : resolveCanvasFileLinkPath(folders, href);
            const sameNoteFile = !!fileTarget && path.resolve(fileTarget.folder) === path.resolve(fileManager.getMainFolderPath());
            if (target && sameNote) {
                fileManager.flushSave();
                sender.postMessage({ type: 'openInWebviewTab', filePath: target.filePath, kind: target.kind });
                break;
            }
            if (fileTarget && sameNoteFile) {
                fileManager.flushSave();
                if (platform.openFileInWebviewTab?.(fileTarget.filePath, 'file') === true) {
                    fileManager.recordViewerFileHistory(fileTarget.filePath, 'main');   // ファイルのカードの新しいタブと同じ
                    sendFileListWithStructure(fileManager, sender);
                    break;
                }
            }
            platform.navigateInAppLink?.(href);
            break;
        }

        // spec 20261211-0047-canvas-sidepanel-open D1 / D2: リンクカードの「サイドパネルで開く」・Cmd/Ctrl+/ = 送ってきた panel のサイドパネル
        //（canvas はメインペインに残る）。登録したどの note のものも。md・page = サイドパネルの md（アウトライナーの page と同じ
        // openPageInSidePanel — page も host の navigateInAppLink には回さない: あれは見えている最初の panel に開く）・ツリーの添付 = サイドパネルの
        // ビューア（openFileInSidePanel）。見つからないもの（登録していない note も）は知らせるだけ（navigateInAppLink に回すと、知らせる前に
        // サイドパネルを閉じてメインペインで開こうとし、別の note なら画面をその note に切り替えていた）。.out・node・canvas はサイドパネルに
        // 出せない（webview は出さない）— 何もしない
        case 'notesOpenCanvasLinkInSidePanel': {
            const href = String(message.href || '');
            if (!href.startsWith('fractal://')) { break; }   // D2（L-20261202-content-links-open-external）
            let parsed: any = null;
            try { parsed = InAppLinkCjs.parseFractalLink(href); } catch { parsed = null; }
            const folders = canvasNoteFolders(fileManager, platform);
            if (parsed && parsed.fileId) {
                const fileTarget = resolveCanvasFileLinkPath(folders, href);
                if (fileTarget && typeof platform.openFileInSidePanel === 'function') {
                    await platform.openFileInSidePanel(fileTarget.filePath, sender);
                } else if (fileTarget) {
                    platform.navigateInAppLink?.(href);   // サイドパネルの無い面: 通常の開き方（実体はある）
                } else {
                    platform.showErrorMessage?.(tOr('fileNotFound', 'File not found'));
                }
                break;
            }
            if (!parsed || (!parsed.mdFileId && !parsed.pageId)) {
                console.warn('[NotesMessageHandler] notesOpenCanvasLinkInSidePanel ignored (not an md / page / file link):', JSON.stringify(href.slice(0, 200)));
                break;
            }
            const target = parsed.mdFileId ? resolveCanvasLinkTargetPath(folders, href) : null;
            const mdPath = parsed.mdFileId ? (target && target.kind === 'md' ? target.filePath : null) : resolveCanvasPageLinkPath(folders, href);
            if (mdPath) {
                platform.openPageInSidePanel(mdPath);
            } else {
                platform.showErrorMessage?.(tOr('fileNotFound', 'File not found'));
            }
            break;
        }

        // spec 20261207-0011-canvas-round2 D5:「リンクを置く」のポップアップの候補（この note のツリーの md・.out・canvas・添付 +
        // .out の page + md のサブページ — 正典 listCanvasLinkCandidates。絞る・置くのは webview）。開いている canvas 自身は出さない
        case 'notesCanvasLinkCandidates': {
            const fp = String(message.filePath || '');
            let candidates: CanvasLinkCandidate[] = [];
            try {
                candidates = listCanvasLinkCandidates(fileManager.getMainFolderPath(), {
                    structure: fileManager.getStructure(),
                    excludePath: isCanvasFilePath(fp) ? fp : null,
                });
            } catch (e) {
                console.error('[NotesMessageHandler] notesCanvasLinkCandidates failed:', e);
            }
            sender.postMessage({
                type: 'canvasLinkCandidates',
                filePath: message.filePath || null,
                requestId: typeof message.requestId === 'string' ? message.requestId : null,
                candidates,
            });
            break;
        }

        // spec 20261207-1143-canvas-icon-libraries D1 / D4: パレットの「アイコン」の一覧（設定のアイコン集を正典 listCanvasIconLibraries で
        // 拾う — 覚えた一覧はフォルダの更新時刻が変わるまで使う）
        case 'notesCanvasIcons': {
            let reply: { libraries: unknown[]; icons: unknown[] } = { libraries: [], icons: [] };
            try {
                reply = await listCanvasIconLibraries(platform.getCanvasIconLibraries?.());
            } catch (e) {
                console.error('[NotesMessageHandler] notesCanvasIcons failed:', e);
            }
            sender.postMessage({ type: 'canvasIcons', filePath: message.filePath || null, requestId: typeof message.requestId === 'string' ? message.requestId : null, ...reply });
            break;
        }

        // D4 / D5: 一覧の見本の画像（webview が描く見本の分だけ — data URL。集のフォルダを webview の localResourceRoots に足さない:
        // VS Code は options を変えると webview を読み込み直す）。読むのは今の設定の集の一覧にあるものだけ（正典 readCanvasIconThumbs）
        case 'notesCanvasIconThumbs': {
            let thumbs: unknown[] = [];
            try {
                thumbs = await readCanvasIconThumbs(platform.getCanvasIconLibraries?.(), message.items);
            } catch (e) {
                console.error('[NotesMessageHandler] notesCanvasIconThumbs failed:', e);
            }
            sender.postMessage({ type: 'canvasIconThumbs', filePath: message.filePath || null, requestId: typeof message.requestId === 'string' ? message.requestId : null, thumbs });
            break;
        }

        // D2 / D5: 選んだアイコンを note の images/ へ写して item.src・label・icon を返す（集の検査・写し方は正典 placeCanvasIcon —
        // 画像の貼り付けと同じ書き方。D8: 同じ名前で中身が同じ写しがあれば使い回す）。台帳に無くても note の直下に実体があれば戻して
        // 続ける（notesSaveCanvasImage と同じ）
        case 'notesPlaceCanvasIcon': {
            const fp = String(message.filePath || '');
            const requestId = typeof message.requestId === 'string' ? message.requestId : null;
            const reg = isCanvasFilePath(fp) ? fileManager.ensureCanvasRegistered(fp) : null;
            if (!reg) {
                notifyCanvasNotSaved(platform, fp, 'not_registered');
                sender.postMessage({ type: 'canvasIconPlaced', filePath: fp, requestId, error: 'not-registered' });
                break;
            }
            if (reg === 'restored') { sendFileListWithStructure(fileManager, sender); }
            let r: Awaited<ReturnType<typeof placeCanvasIcon>>;
            try {
                r = await placeCanvasIcon(platform.getCanvasIconLibraries?.(), { library: message.library, path: message.path },
                    { canvasPath: fp, imageDir: fileManager.getMdImagesDirPath() });
            } catch (e) {
                console.error('[NotesMessageHandler] notesPlaceCanvasIcon failed:', e);
                r = { error: 'write-failed', detail: e instanceof Error ? e.message : String(e) };
            }
            if ('error' in r) {
                console.warn('[NotesMessageHandler] notesPlaceCanvasIcon refused:', r.error, r.detail || '');
                // 読めない・書けない（権限・空き容量・空いた名前が無い・集が応答しない）: notesSaveCanvasImage と同じ文で理由を知らせる
                if (r.error === 'write-failed' || r.error === 'read-failed') {
                    platform.showErrorMessage?.(tOr('canvasImageSaveFailed', 'Could not save the image.') + (r.detail ? ' ' + r.detail : ''));
                }
            }
            sender.postMessage({ type: 'canvasIconPlaced', filePath: fp, requestId, ...r });
            break;
        }

        case 'notesOpenCanvasIconSettings':
            platform.openCanvasIconSettings?.();
            break;

        // spec 20261208-1211-canvas-selection-image D6: 書き出しに埋め込む画像。この note の直下の canvas のときだけ、note のフォルダ・
        // images/ の中の実体で中身が画像の形のものを読む（正典 readCanvasExportImages — 外を指す symlink・画像でない中身は読まない）
        case 'notesCanvasExportImages': {
            const fp = String(message.filePath || '');
            const srcs: unknown[] = Array.isArray(message.srcs) ? message.srcs : [];
            let images: unknown[] = srcs.filter((s): s is string => typeof s === 'string').map((src) => ({ src, error: 'outside' }));
            if (canvasInThisNote(fileManager, fp)) {
                try {
                    images = await readCanvasExportImages(fp, [fileManager.getMainFolderPath(), fileManager.getMdImagesDirPath()], srcs);
                } catch (e) {
                    console.error('[NotesMessageHandler] notesCanvasExportImages failed:', e);
                }
            }
            sender.postMessage({ type: 'canvasExportImages', filePath: message.filePath || null, requestId: typeof message.requestId === 'string' ? message.requestId : null, images });
            break;
        }

        // D2 / D4 / D8: 選んだもの・全体の画像のコピー（OS の clipboard）・保存（保存の画面 — 既定は ~/Downloads。note のフォルダには書かない）・
        // PDF として保存（mode 'pdf' — spec 20261213-2155-canvas-export-whole D4。この canvas の PDF を作っている間の 2 つ目は busy — key は canvas のパス）
        case 'notesExportCanvasImage': {
            const result = await handleCanvasImageExport(message, {
                defaultDir: defaultNotesExportDir(), fallbackName: 'canvas', key: typeof message.filePath === 'string' ? message.filePath : '',
            });
            sender.postMessage({ type: 'canvasImageExported', filePath: message.filePath || null, requestId: typeof message.requestId === 'string' ? message.requestId : null, ...result });
            break;
        }

        case 'notesDeleteFile': {
            const wasCurrent = fileManager.getCurrentFilePath() === message.filePath;
            const deletedTitle = (() => {
                try { return fileManager.resolveTitleForPath(String(message.filePath)); } catch { return path.basename(String(message.filePath || '')); }
            })();
            const deleteReport = await fileManager.deleteFile(message.filePath);
            // spec 20261207-1323-cleanup-reference-safety D4 / D6: ゴミ箱へ移せなかった・数えきれなかったので残したものを知らせる
            for (const w of sourceCleanupWarnings('delete', fileManager.getMainFolderPath(), deleteReport, deletedTitle || path.basename(String(message.filePath || '')))) {
                platform.notifyError?.(w);
            }
            if (wasCurrent) {
                const firstId = fileManager.findFirstFileId();
                if (firstId) {
                    const fp = fileManager.getFilePathById(firstId);
                    const content = fileManager.openFile(fp);
                    if (content !== null) {
                        if (platform.saveLastOpenedFile) {
                            platform.saveLastOpenedFile(fp);
                        }
                        const isMd = fp.endsWith('.md');
                        if (isCanvasFilePath(fp)) {
                            openCanvasInMainPane(fileManager, sender, platform, fp, content);
                            break;
                        }
                        sendFileListWithStructure(fileManager, sender, fp);
                        if (isMd) {
                            sender.postMessage({
                                type: 'updateData',
                                kind: 'md',
                                markdown: content,
                                filePath: fp,
                                documentBaseUri: platform.getMdDocumentBaseUri?.(fp) || '',
                                fileChangeId: fileManager.getFileChangeId(),
                                outFileKey: fileManager.getCurrentFilePath(),
                            });
                            platform.sendMdDirStatus?.();
                            platform.sendResourceAccessStatus?.(fp, content);
                            platform.mdMainOpened?.(fp);
                        } else {
                            platform.mdMainClosed?.();
                            const data = JSON.parse(content);
                            sender.postMessage({ type: 'updateData', kind: 'out', data, fileChangeId: fileManager.getFileChangeId(), outFileKey: fileManager.getCurrentFilePath() });
                        }
                    }
                } else {
                    sendFileListWithStructure(fileManager, sender);
                    sender.postMessage({ type: 'updateData', kind: 'out', data: { title: '', rootIds: [], nodes: {} }, fileChangeId: fileManager.getFileChangeId(), outFileKey: fileManager.getCurrentFilePath() });
                }
            } else {
                sendFileListWithStructure(fileManager, sender);
            }
            break;
        }

        case 'notesRenameTitle': {
            // spec 20261215-1541 D4: 開いている canvas にとっては外の変更 — 書く前にエディタが元にしていた中身の指紋（それを基準に混ぜさせる）
            const canvasBaseHash = isCanvasFilePath(message.filePath) ? fileManager.canvasEditorBaseHash(String(message.filePath)) : null;
            fileManager.renameTitle(message.filePath, message.newTitle);
            sendFileListWithStructure(fileManager, sender);
            // spec 20261201-1713-canvas: 開いている canvas の名前を変えたら、書き換えた中身を canvas に渡す（古い title で上書きさせない）
            if (isCanvasFilePath(message.filePath) && fileManager.getCurrentFilePath() === message.filePath) {
                try {
                    postCanvasExternalUpdate(sender, message.filePath, fs.readFileSync(message.filePath, 'utf8'), canvasBaseHash);
                } catch { /* 読めない — 次の外部変更で */ }
            }
            break;
        }

        // FR-NT-02: note フォルダ全体のタイトルを outline.note に保存し、webview 再描画 +
        // Notes Folder ツリーの表示名を更新する。
        case 'notesSetNoteTitle': {
            fileManager.setNoteTitle(message.title || '');
            sendFileListWithStructure(fileManager, sender);
            platform.refreshNotesFolderTree?.();
            break;
        }

        case 'notesTogglePanel':
            platform.savePanelCollapsed(message.collapsed);
            break;

        case 'notesSaveMdOutlineOpen':
            platform.saveMdOutlineOpen?.(!!message.open);
            break;

        case 'notesSetSidePanelWidth':
            if (typeof message.width === 'number' && platform.saveNoteSidePanelWidth) {
                platform.saveNoteSidePanelWidth(message.width);
            }
            break;

        case 'notesSetSidePanelOutlineWidth':
            if (typeof message.width === 'number' && platform.saveNoteSidePanelOutlineWidth) {
                platform.saveNoteSidePanelOutlineWidth(message.width);
            }
            break;

        // ── Folder Operations ──

        case 'notesCreateFolder': {
            fileManager.createFolder(message.title || 'New Folder', message.parentId || null, message.afterId || null);
            sendFileListWithStructure(fileManager, sender);
            break;
        }

        case 'notesDeleteFolder': {
            fileManager.deleteFolder(message.folderId);
            sendFileListWithStructure(fileManager, sender);
            break;
        }

        case 'notesRenameFolder': {
            fileManager.renameFolder(message.folderId, message.newTitle);
            sendFileListWithStructure(fileManager, sender);
            break;
        }

        case 'notesToggleFolder': {
            fileManager.toggleFolderCollapsed(message.folderId);
            sendFileListWithStructure(fileManager, sender);
            break;
        }

        case 'notesMoveItem': {
            fileManager.moveItem(message.itemId, message.targetParentId, message.index);
            sendFileListWithStructure(fileManager, sender);
            break;
        }

        // FR-TMV-01 (TASK-87): ツリー内の複数選択移動。moveItem を N 回呼ぶと
        // 1 件ごとに保存 + postback が走り webview 側の index が崩れるため 1 メッセージで受ける。
        case 'notesMoveItems': {
            const ids: string[] = Array.isArray(message.itemIds) ? message.itemIds : [];
            fileManager.moveItems(ids, message.targetParentId, message.index);
            sendFileListWithStructure(fileManager, sender);
            break;
        }

        // v0.207.77 (D&D Feature A): Notes 内 .md を別の .out item にドロップ → 当該 .out のトップに page-node を追加
        // TASK-19: md editor 内 subpage リンク → ツリー D&D
        case 'notesRegisterSubpageFromMd':
            if (message.payload && platform.notesRegisterSubpageFromMd) {
                await platform.notesRegisterSubpageFromMd(message.payload, message.parentId ?? null, message.index ?? 0, sender);
            }
            break;

        // FR-T01: Finder / VS Code Explorer から .md をツリーに D&D → 各 md を新 id で複製登録
        case 'notesRegisterExternalMd':
            if (Array.isArray(message.items) && platform.notesRegisterExternalMd) {
                await platform.notesRegisterExternalMd(message.items, message.parentId ?? null, message.index ?? 0, sender);
                // spec 20261119-1746 D4（paths.md T1）: 中身だけ届いた drop（1 drop = この message 1 本）。本体だけ入るので、
                // ローカル参照のある HTML・md があれば件数入りの案内を 1 回出す（参照の無いものだけなら出さない）
                notifyDropWithoutPath(treeDropWithoutPathItems(message.items));
            }
            break;

        // FR-TF-17 (§4k): VS Code Explorer uri-list drop → host fs 直読みで md/file 振り分け登録
        case 'notesRegisterExternalUris':
            if (Array.isArray(message.uris) && platform.notesRegisterExternalUris) {
                await platform.notesRegisterExternalUris(message.uris, message.parentId ?? null, message.index ?? 0, sender);
            }
            break;

        // FR-MSEL-04 / NFR-MSEL-02 (TASK-35): note tree 複数選択 → outliner（md）
        case 'notesImportMdIntoOutBatch': {
            if (typeof platform.notesImportMdIntoOutBatch === 'function') {
                await platform.notesImportMdIntoOutBatch(
                    Array.isArray(message.mdFileIds) ? message.mdFileIds.map(String) : [],
                    message.targetOutId, sender, message.targetNodeId ?? null, message.position ?? null);
            }
            break;
        }
        case 'notesImportMdIntoOut': {
            if (typeof platform.notesImportMdIntoOut === 'function') {
                // FR-TF-14: targetNodeId/position は任意（旧 webview からは undefined = 従来挙動）
                await platform.notesImportMdIntoOut(message.mdFileId, message.targetOutId, sender, message.targetNodeId ?? null, message.position ?? null);
            }
            break;
        }

        // v0.207.77 (D&D Feature B): outliner page-node を Notes panel にドロップ → 独立 .md として登録
        case 'notesImportOutPageNodeAsMd': {
            if (typeof platform.notesImportOutPageNodeAsMd === 'function') {
                await platform.notesImportOutPageNodeAsMd(
                    message.payload,
                    message.parentId ?? null,
                    typeof message.index === 'number' ? message.index : 0,
                    sender
                );
            }
            break;
        }

        // node-move-to-other-outliner: outliner node（サブツリー）を別 .out に move
        case 'notesMoveOutNodeSubtreeIntoOut': {
            if (typeof platform.notesMoveOutNodeSubtreeIntoOut === 'function') {
                await platform.notesMoveOutNodeSubtreeIntoOut(
                    message.payload,
                    message.targetOutFilePath,
                    sender
                );
            }
            break;
        }
        // 2026-09-04: note tree の `.out` / md item を drop 先にする新経路
        case 'notesLinkMdIntoMd': {
            if (typeof platform.notesLinkMdIntoMd === 'function') {
                await platform.notesLinkMdIntoMd(String(message.dragItemId ?? ''), String(message.targetMdId ?? ''), sender);
            }
            break;
        }
        case 'notesAttachOutNodeAssetsToMdItem': {
            if (typeof platform.notesAttachOutNodeAssetsToMdItem === 'function') {
                await platform.notesAttachOutNodeAssetsToMdItem(message.payload, String(message.targetMdId ?? ''), sender);
            }
            break;
        }
        case 'notesImportMdLinkIntoOutItem': {
            if (typeof platform.notesImportMdLinkIntoOutItem === 'function') {
                await platform.notesImportMdLinkIntoOutItem(message.payload, message.kind === 'subpage' ? 'subpage' : 'file', String(message.targetOutId ?? ''), sender);
            }
            break;
        }
        case 'notesLinkMdLinkIntoMdItem': {
            if (typeof platform.notesLinkMdLinkIntoMdItem === 'function') {
                await platform.notesLinkMdLinkIntoMdItem(message.payload, message.kind === 'subpage' ? 'subpage' : 'file', String(message.targetMdId ?? ''), sender);
            }
            break;
        }

        // ── FR-TF: tree file item（ext:'file'）D&D 経路 ──
        case 'openTreeFileExternal': {
            if (typeof platform.openTreeFileExternal === 'function') {
                await platform.openTreeFileExternal(message.id, sender);
            }
            break;
        }
        // FR-DS-05 rev.2: 検索 Files ヒットの click（files/ 相対パス — 台帳未登録の添付も開ける）
        case 'openNoteFilesExternal': {
            if (typeof platform.openNoteFilesExternal === 'function') {
                // FR-VFB-04: findQuery/locHint を透過（検索ヒット → viewer 自動 find）
                await platform.openNoteFilesExternal(message.relPath, sender, String(message.findQuery ?? ''), String(message.locHint ?? ''));
            }
            break;
        }
        // FR-TF-03 (§4b)
        case 'notesImportFileIntoOut': {
            if (typeof platform.notesImportFileIntoOut === 'function') {
                await platform.notesImportFileIntoOut(message.dragItemId, message.targetOutId, sender);
            }
            break;
        }
        // FR-TF-04 (§4c)
        case 'notesAttachFileIntoMd': {
            if (typeof platform.notesAttachFileIntoMd === 'function') {
                await platform.notesAttachFileIntoMd(message.dragItemId, message.targetMdId, sender);
            }
            break;
        }
        // FR-TF-06a (§4f)
        // FR-MSEL-04 / NFR-MSEL-02 (TASK-35): note tree 複数選択 → md 本文（📎 添付）
        case 'attachTreeFileToMdBatch': {
            if (typeof platform.attachTreeFileToMdBatch === 'function') {
                await platform.attachTreeFileToMdBatch(
                    Array.isArray(message.ids) ? message.ids.map(String) : [],
                    message.sidePanelFilePath ?? null, sender);
            }
            break;
        }
        // §4-2 rev2（TASK-45）: 種別混在の結合 batch（md 本文）
        case 'attachTreeItemsToMdBatch': {
            if (typeof platform.attachTreeItemsToMdBatch === 'function') {
                await platform.attachTreeItemsToMdBatch(
                    normalizeTreeBatchItems(message.items), message.sidePanelFilePath ?? null, sender);
            }
            break;
        }
        case 'attachTreeFileToMd': {
            if (typeof platform.attachTreeFileToMd === 'function') {
                await platform.attachTreeFileToMd(message.id, message.sidePanelFilePath ?? null, sender);
            }
            break;
        }

        // FR-TF-19 (§4m): md editor drop 受け 4 経路（main = sidePanelFilePath null / sidepanel = 実パス）
        case 'attachOutNodeFileToMd': {
            if (typeof platform.attachOutNodeFileToMd === 'function') {
                await platform.attachOutNodeFileToMd(message.payload, message.sidePanelFilePath ?? null, sender);
            }
            break;
        }
        case 'importOutPageNodeToMd': {
            if (typeof platform.importOutPageNodeToMd === 'function') {
                await platform.importOutPageNodeToMd(message.payload, message.sidePanelFilePath ?? null, sender);
            }
            break;
        }
        // W8: outliner の複数選択 / bullet → md editor（受け手 1 つにつき 1 本。中身の検証は host 側）
        case 'attachOutNodeAssetsToMd': {
            await platform.attachOutNodeAssetsToMd?.(message.payload, message.sidePanelFilePath ?? null, sender);
            break;
        }
        case 'attachMdFileLinkToMd': {
            if (typeof platform.attachMdFileLinkToMd === 'function') {
                await platform.attachMdFileLinkToMd(message.payload, message.sidePanelFilePath ?? null, sender);
            }
            break;
        }
        case 'linkMdSubpageToMd': {
            if (typeof platform.linkMdSubpageToMd === 'function') {
                await platform.linkMdSubpageToMd(message.payload, message.sidePanelFilePath ?? null, sender);
            }
            break;
        }
        // W3: md リンクの複数ドラッグ（受け手ごとに 1 本。payload の検証は batch 側の normalizeMdLinkBatch）
        case 'attachMdLinksToMdBatch': {
            await platform.attachMdLinksToMdBatch?.(message.payload, message.sidePanelFilePath ?? null, sender);
            break;
        }
        case 'importMdLinksIntoOutBatch': {
            await platform.importMdLinksIntoOutBatch?.(message.payload, String(message.outFileId ?? ''),
                message.targetNodeId ?? null, message.position ?? null, sender);
            break;
        }
        case 'notesRegisterFromMdLinksBatch': {
            await platform.notesRegisterFromMdLinksBatch?.(message.payload, message.parentId ?? null, message.index ?? 0, sender);
            break;
        }
        case 'linkMdLinksIntoMdItemBatch': {
            await platform.linkMdLinksIntoMdItemBatch?.(message.payload, String(message.targetMdId ?? ''), sender);
            break;
        }
        case 'importMdLinksIntoOutItemBatch': {
            await platform.importMdLinksIntoOutItemBatch?.(message.payload, String(message.targetOutId ?? ''), sender);
            break;
        }
        // FR-TF-05a (§4d)
        // FR-TF-20 (§4n): md リンク → outliner drop 位置に取込
        case 'importMdFileLinkIntoOut': {
            importMdFileLinkIntoOut(fileManager, sender, message.payload, message.outFileId, message.targetNodeId ?? null, message.position ?? null);
            break;
        }
        case 'importMdSubpageIntoOut': {
            importMdSubpageIntoOut(fileManager, sender, message.payload, message.outFileId, message.targetNodeId ?? null, message.position ?? null);
            break;
        }
        // FR-MSEL-04 / NFR-MSEL-02 (TASK-35): note tree 複数選択 → outliner（file）
        case 'notesImportTreeFileAtPositionBatch': {
            if (typeof platform.notesImportTreeFileAtPositionBatch === 'function') {
                await platform.notesImportTreeFileAtPositionBatch(
                    Array.isArray(message.ids) ? message.ids.map(String) : [],
                    message.outFileId, message.targetNodeId ?? null, message.position ?? null, sender);
            }
            break;
        }
        // §4-2 rev2（TASK-45）: 種別混在の結合 batch（outliner）
        case 'notesImportTreeItemsBatch': {
            if (typeof platform.notesImportTreeItemsBatch === 'function') {
                await platform.notesImportTreeItemsBatch(
                    normalizeTreeBatchItems(message.items), String(message.outFileId ?? ''),
                    message.targetNodeId ?? null, message.position ?? null, sender);
            }
            break;
        }
        case 'notesImportTreeFileAtPosition': {
            if (typeof platform.notesImportTreeFileAtPosition === 'function') {
                await platform.notesImportTreeFileAtPosition(
                    message.id,
                    message.outFileId,
                    message.targetNodeId ?? null,
                    message.position ?? null,
                    sender
                );
            }
            break;
        }
        // FR-TF-05b (§4e)
        case 'notesRegisterFileFromOutNode': {
            if (typeof platform.notesRegisterFileFromOutNode === 'function') {
                await platform.notesRegisterFileFromOutNode(message.payload, message.parentId ?? null, message.index ?? 0, sender);
            }
            break;
        }
        // FR-SND-03 (§6-2): outliner の選択 node → linkedfd
        case 'sendNodesToFolderLink': {
            if (typeof platform.sendNodesToFolderLink === 'function') {
                await platform.sendNodesToFolderLink(
                    (message.tree as ExportNode[]) ?? [],
                    String(message.folderLinkId ?? ''),
                    sender);
            }
            break;
        }
        // FR-SND-01 (§6-1): linkedfd の選択 → Outliner root 先頭
        case 'sendFolderViewToOutliner': {
            if (typeof platform.sendFolderViewToOutliner === 'function') {
                await platform.sendFolderViewToOutliner(
                    String(message.folderLinkId ?? ''),
                    Array.isArray(message.relPaths) ? message.relPaths.map(String) : [],
                    sender,
                    message.outFileId ? String(message.outFileId) : null,
                    message.targetNodeId ? String(message.targetNodeId) : null,
                    message.position ? String(message.position) : null);
            }
            break;
        }
        // 2026-09-05 移動系の残セル（R24..R28）
        case 'folderViewMoveIntoMdItem': {
            if (typeof platform.folderViewMoveIntoMdItem === 'function') {
                await platform.folderViewMoveIntoMdItem(String(message.folderLinkId ?? ''),
                    Array.isArray(message.relPaths) ? message.relPaths.map(String) : [], String(message.targetMdId ?? ''), sender);
            }
            break;
        }
        case 'sendOutNodesToFolderLinkFromDrop': {
            if (typeof platform.sendOutNodesToFolderLinkFromDrop === 'function') {
                await platform.sendOutNodesToFolderLinkFromDrop(message.payload, String(message.folderLinkId ?? ''), String(message.dstDirRelPath ?? ''), sender);
            }
            break;
        }
        case 'notesRegisterExternalFolder': {
            if (typeof platform.notesRegisterExternalFolder === 'function') {
                await platform.notesRegisterExternalFolder(message.payload, message.parentId ?? null, Number(message.index ?? 0), sender);
            }
            break;
        }
        // md 面へのフォルダ drop（Explorer）: host がディレクトリを展開して返す（platform 不要の純 fs）
        case 'resolveDroppedPaths': {
            // 裁定 R37: 上限に当たったら理由を出す（旧実装は 2000 件目以降を無告知で落としていた）
            const expandLimit: { truncated?: boolean; tooDeep?: boolean } = {};
            const files = expandDroppedPathsToFiles(
                Array.isArray(message.paths) ? message.paths.map(String) : [], undefined, undefined, expandLimit);
            if (expandLimit.truncated || expandLimit.tooDeep) {
                platform.showErrorMessage?.(t('importFolderTooMany'));
            }
            const resolved = { type: 'droppedPathsResolved', requestId: message.requestId ?? null, files, sidePanelFilePath: message.sidePanelFilePath ?? null };
            // sidepanel の md から来たら sidePanelMessage で包む（main が .out のとき、sidepanel の EditorInstance へは
            // outliner.js が sidePanelMessage しか回さない。standalone outliner の OP と同じ形 — spec 20261119-1746 M3）
            sender.postMessage(message.sidePanelFilePath ? { type: 'sidePanelMessage', data: resolved } : resolved);
            break;
        }
        // FR-MSEL-04 rev3: ツリー内 `.out` / md item 宛ての結合 batch
        case 'notesImportTreeItemsIntoOutItemBatch': {
            if (typeof platform.notesImportTreeItemsIntoOutItemBatch === 'function') {
                await platform.notesImportTreeItemsIntoOutItemBatch(
                    normalizeTreeBatchItems(message.items), String(message.targetOutId ?? ''), sender);
            }
            break;
        }
        case 'attachTreeItemsIntoMdItemBatch': {
            if (typeof platform.attachTreeItemsIntoMdItemBatch === 'function') {
                await platform.attachTreeItemsIntoMdItemBatch(
                    normalizeTreeBatchItems(message.items), String(message.targetMdId ?? ''), sender);
            }
            break;
        }
        // FR-NDA-02 (§2-4): node 添付の一括転送
        case 'notesRegisterNodeAssets': {
            if (typeof platform.notesRegisterNodeAssets === 'function') {
                await platform.notesRegisterNodeAssets(message.payload, message.parentId ?? null, message.index ?? 0, sender);
            }
            break;
        }
        // FR-TF-06b (§4g)
        case 'notesRegisterFileFromMdLink': {
            if (typeof platform.notesRegisterFileFromMdLink === 'function') {
                await platform.notesRegisterFileFromMdLink(message.payload, message.parentId ?? null, message.index ?? 0, sender);
            }
            break;
        }
        // FR-TF-10 menu
        case 'revealTreeFileInOS': {
            if (typeof platform.revealTreeFileInOS === 'function') {
                await platform.revealTreeFileInOS(message.id, sender);
            }
            break;
        }
        case 'copyTreeFilePath': {
            if (typeof platform.copyTreeFilePath === 'function') {
                await platform.copyTreeFilePath(message.id, sender);
            }
            break;
        }
        case 'deleteTreeFile': {
            if (typeof platform.deleteTreeFile === 'function') {
                await platform.deleteTreeFile(message.id, sender);
            }
            break;
        }
        // FR-TF-01 (§4a): 外部 D&D の明示通知
        case 'notifyError': {
            platform.notifyError?.(String(message.message ?? ''));
            break;
        }
        // ── FR-FLV: folder link CRUD（bridge 台帳 #1-5） ──
        case 'addFolderLink': {
            // FR-FTM-02 (sprint 20260818-183407): メニュー起点はその場所へ登録（parentId 省略 = root）
            await platform.addFolderLink?.(sender, message.parentId || null);
            break;
        }
        // FR-FTM-01 (sprint 20260818-183407): +file ボタン
        case 'addTreeFilesViaDialog': {
            await platform.addTreeFilesViaDialog?.(sender);
            break;
        }
        // FR-FTM-03 (sprint 20260818-183407): tree item の Duplicate
        case 'duplicateTreeItem': {
            if (message.id) {
                platform.duplicateTreeItem?.(String(message.id), sender);
            }
            break;
        }
        case 'relinkFolderLink': {
            await platform.relinkFolderLink?.(String(message.id ?? ''), sender);
            break;
        }
        case 'removeFolderLink': {
            await platform.removeFolderLink?.(String(message.id ?? ''), sender);
            break;
        }
        case 'renameFolderLink': {
            await platform.renameFolderLink?.(String(message.id ?? ''), sender);
            break;
        }
        case 'revealFolderLink': {
            await platform.revealFolderLink?.(String(message.id ?? ''), sender);
            break;
        }
        case 'copyFolderLinkPath': {
            await platform.copyFolderLinkPath?.(String(message.id ?? ''), sender);
            break;
        }
        // ── FR-FLV: folder view fs 操作（bridge 台帳 #6-12） ──
        case 'folderViewList': {
            await platform.folderViewList?.(String(message.id ?? ''), String(message.relPath ?? ''), sender);
            break;
        }
        case 'folderViewSearch': {
            await platform.folderViewSearch?.(String(message.id ?? ''), String(message.query ?? ''), sender);
            break;
        }
        case 'folderViewToggleHidden': {
            await platform.folderViewToggleHidden?.(String(message.id ?? ''), sender);
            break;
        }
        case 'folderViewClosed': {
            platform.folderViewClosed?.(String(message.id ?? ''));
            break;
        }
        case 'folderViewOpened': {
            // FR-RCT-01: fv 表示（dispatcher showFolderView）を Recent に記録（id = folderLinkId）
            // D3: Back / Forward からの表示（noHistory）は記録しない
            if (!message.noHistory) { fileManager.recordFolderLinkHistory(String(message.id ?? '')); }
            sendFileListWithStructure(fileManager, sender);
            break;
        }
        case 'historyOpenFile': {
            // FR-RCT-02/03: Recent click（kind='file'）。webview 由来の絶対パス = clamp 必須
            //（note フォルダ or 登録済み folder link root の配下のみ許可）
            const histAbs = String(message.filePath ?? '');
            if (!histAbs || !fileManager.isUnderNoteOrFolderLinkRoots(histAbs) || !fs.existsSync(histAbs)) {
                sendFileListWithStructure(fileManager, sender);
                break;
            }
            // Recent click はメインで開く（D4）。D3: Back / Forward からの open（noHistory）は記録しない
            if (!message.noHistory) { fileManager.recordViewerFileHistory(histAbs, 'main'); }
            await platform.historyOpenFile?.(histAbs, sender);
            // spec 20261211-0047-back-forward-browser-like D1: 記録した Recent を画面へ（webview の Back / Forward の道はこれで伸びる）
            if (!message.noHistory) { sendFileListWithStructure(fileManager, sender); }
            break;
        }
        case 'historyOpenInSidePanel': {
            // spec 20261027-1142-recent-history-nav D4: Back / Forward で pane='side' の entry を sidepanel に開き直す。
            // 記録しない（D3 — platform 側が sidePanel.openFile の記録を止める）。webview 由来の絶対パスなので
            // 「この note の history に side で載っている md / file」だけを許す（任意パスを開かせない）
            const sideAbs = String(message.filePath ?? '');
            const known = !!sideAbs && fileManager.getHistory().some((e) =>
                e.id === sideAbs && (e.kind === 'note-md' || e.kind === 'file') && historyPaneOf(e) === 'side');
            if (!known || !fs.existsSync(sideAbs)) {
                sendFileListWithStructure(fileManager, sender);
                break;
            }
            await platform.historyOpenInSidePanel?.(sideAbs, sender);
            break;
        }
        case 'folderViewOpen': {
            await platform.folderViewOpen?.(String(message.id ?? ''), String(message.relPath ?? ''), sender);
            break;
        }
        case 'folderViewCreate': {
            await platform.folderViewCreate?.(String(message.id ?? ''), String(message.parentRelPath ?? ''), String(message.kind ?? 'md'), sender);
            break;
        }
        case 'folderViewRename': {
            await platform.folderViewRename?.(String(message.id ?? ''), String(message.relPath ?? ''), String(message.newName ?? ''), sender);
            break;
        }
        case 'folderViewStateSave': {
            const exp = Array.isArray(message.expanded) ? message.expanded.map((v: unknown) => String(v)) : [];
            await platform.folderViewStateSave?.(String(message.id ?? ''), exp, sender);
            break;
        }
        case 'folderViewDuplicate': {
            await platform.folderViewDuplicate?.(String(message.id ?? ''), String(message.relPath ?? ''), sender);
            break;
        }
        case 'folderViewDelete': {
            await platform.folderViewDelete?.(String(message.id ?? ''), String(message.relPath ?? ''), sender);
            break;
        }
        case 'folderViewMove': {
            // ADRL-0120: mode は未指定なら 'move'（既存の webview 呼び出しと byte 互換）
            await platform.folderViewMove?.(
                String(message.id ?? ''), String(message.srcRelPath ?? ''), String(message.dstDirRelPath ?? ''),
                sender, message.mode === 'copy' ? 'copy' : 'move');
            break;
        }
        case 'folderViewRevealEntry': {
            await platform.folderViewRevealEntry?.(String(message.id ?? ''), String(message.relPath ?? ''), sender);
            break;
        }
        case 'folderViewCopyEntryPath': {
            await platform.folderViewCopyEntryPath?.(String(message.id ?? ''), String(message.relPath ?? ''), sender);
            break;
        }
        // ── FR-FLV: 面間 D&D（bridge 台帳 #13-16） ──
        case 'folderViewMoveIn': {
            // FR-FDP-03（TASK-04）: 境界で kind を union に検証する。不正なら**黙って既定値に倒さず**不受理
            const mvKind = asTreeBatchKind(message.srcKind);
            if (!mvKind) { break; }
            await platform.folderViewMoveIn?.(String(message.id ?? ''), String(message.dstDirRelPath ?? ''), mvKind, String(message.srcItemId ?? ''), sender);
            break;
        }
        case 'folderViewMoveToTree': {
            await platform.folderViewMoveToTree?.(String(message.id ?? ''), String(message.relPath ?? ''), message.parentId ?? null, Number(message.index ?? 0), sender);
            break;
        }
        // FR-MSEL-02 / NFR-MSEL-02 (§4-3b): 複数選択 D&D（件数ゲート + 集計通知 1 回）
        case 'folderViewMoveToTreeBatch': {
            await platform.folderViewMoveToTreeBatch?.(
                String(message.id ?? ''),
                Array.isArray(message.items) ? message.items : [],
                message.parentId ?? null, Number(message.index ?? 0), sender);
            break;
        }
        // FR-FMV-01/03 / FR-CBD-07: linkedfd 内の一括移動 / 一括複製
        case 'folderViewMoveBatch': {
            await platform.folderViewMoveBatch?.(
                String(message.id ?? ''),
                Array.isArray(message.srcRelPaths) ? message.srcRelPaths.map((x: unknown) => String(x ?? '')) : [],
                String(message.dstDirRelPath ?? ''),
                message.mode === 'copy' ? 'copy' : 'move',
                sender);
            break;
        }
        // FR-MSEL-04 / NFR-MSEL-02 (§4-3b)
        case 'folderViewMoveInBatch': {
            await platform.folderViewMoveInBatch?.(
                String(message.id ?? ''), String(message.dstDirRelPath ?? ''),
                Array.isArray(message.items) ? message.items : [], sender);
            break;
        }
        case 'folderViewMoveIntoMd': {
            await platform.folderViewMoveIntoMd?.(String(message.id ?? ''), String(message.relPath ?? ''), String(message.targetMdPath ?? ''), sender);
            break;
        }
        case 'folderViewMoveIntoMdBatch': {
            // W11: mode 'copy' = linkedfd の cmd+c → md の cmd+v（文字列はこの 2 値だけを通す）
            await platform.folderViewMoveIntoMdBatch?.(String(message.id ?? ''),
                Array.isArray(message.relPaths) ? message.relPaths.map(String) : [], String(message.targetMdPath ?? ''), sender,
                message.mode === 'copy' ? 'copy' : 'move');
            break;
        }
        case 'folderViewMoveFromMdBatch': {
            await platform.folderViewMoveFromMdBatch?.(String(message.id ?? ''), String(message.dstDirRelPath ?? ''), message.payload, sender);
            break;
        }
        // W10/W11/W12: clipboard の貼り付け（受け手ごとに 1 本。中身の検証と移動 / 複製の判定は host 側）
        case 'pasteTreeClip': {
            await platform.pasteTreeClip?.(message.clip, message.target, sender);
            break;
        }
        case 'pasteMdClip': {
            await platform.pasteMdClip?.(String(message.mdText ?? ''), message.sourceContext, !!message.isCut, message.target, sender);
            break;
        }
        case 'pasteOutlinerClipToTree': {
            await platform.pasteOutlinerClipToTree?.(String(message.plainText ?? ''), !!message.isCut,
                message.parentId ?? null, Number(message.index ?? 0), sender);
            break;
        }
        case 'folderViewCopyAcrossLinks': {
            await platform.folderViewCopyAcrossLinks?.(String(message.srcLinkId ?? ''),
                Array.isArray(message.relPaths) ? message.relPaths.map((x: unknown) => String(x ?? '')) : [],
                String(message.dstLinkId ?? ''), String(message.dstDirRelPath ?? ''), sender);
            break;
        }
        case 'folderViewMoveFromMd': {
            await platform.folderViewMoveFromMd?.(String(message.id ?? ''), String(message.dstDirRelPath ?? ''), {
                href: String(message.href ?? ''),
                sourceMdPath: String(message.sourceMdPath ?? ''),
                isSubpage: !!message.isSubpage,
            }, sender);
            break;
        }

        // v11: アイテム色設定
        case 'notesToggleFavorite': {
            // v0.207.36: お気に入り toggle (outline.note の favorites array を更新)
            const fileId = String(message.fileId || '');
            if (!fileId) break;
            fileManager.toggleFavorite(fileId);
            sendFileListWithStructure(fileManager, sender);
            break;
        }

        case 'notesSetItemColor': {
            const structure = fileManager.getStructure();
            if (structure && structure.items && structure.items[message.itemId]) {
                const item = structure.items[message.itemId];
                if (message.color === null || message.color === undefined) {
                    // color クリア: delete で undefined 化 (後方互換)
                    delete item.color;
                } else {
                    // v11 セキュリティ: パレット登録済み色名のみ許可
                    const { NOTES_COLOR_PALETTE } = require('./notes-color-palette') as { NOTES_COLOR_PALETTE: Array<{ name: string; hex: string }> };
                    const validNames = NOTES_COLOR_PALETTE.map(c => c.name);
                    if (!validNames.includes(message.color)) {
                        console.warn('[notes-message-handler] Invalid color name rejected:', message.color);
                        return;
                    }
                    item.color = message.color;
                }
                fileManager.saveStructure();
                sendFileListWithStructure(fileManager, sender);
            }
            break;
        }

        // ── Daily Notes ──

        case 'notesOpenDailyNotes': {
            fileManager.flushSave();
            const dailyFilePath = fileManager.ensureDailyNotesFile();
            const dailyContent = fileManager.openFile(dailyFilePath);
            if (dailyContent === null) break;
            fileManager.recordFileHistory(dailyFilePath, 'main'); // FR-HP-03

            const dailyData = JSON.parse(dailyContent);
            const today = new Date();
            const year = String(today.getFullYear());
            const month = String(today.getMonth() + 1).padStart(2, '0');
            const day = String(today.getDate()).padStart(2, '0');

            const { dayNodeId, modified } = fileManager.ensureDailyNode(dailyData, year, month, day);
            let dailyDidModify = modified;
            if (dailyDidModify) {
                fileManager.saveCurrentFileImmediate(JSON.stringify(dailyData));
            }

            if (platform.saveLastOpenedFile) {
                platform.saveLastOpenedFile(dailyFilePath);
            }
            sendFileListWithStructure(fileManager, sender, dailyFilePath);
            sender.postMessage({
                type: 'updateData',
                data: dailyData,
                fileChangeId: fileManager.getFileChangeId(),
                outFileKey: fileManager.getCurrentFilePath(),
                scopeToNodeId: dayNodeId,
                isDailyNotes: true,
            });
            break;
        }

        case 'notesNavigateDailyNotes': {
            fileManager.flushSave();
            const navDailyFilePath = fileManager.ensureDailyNotesFile();
            const navContent = fileManager.openFile(navDailyFilePath);
            if (navContent === null) break;
            fileManager.recordFileHistory(navDailyFilePath, 'main'); // FR-HP-03

            const navData = JSON.parse(navContent);

            // currentDate が送られてきた場合はそこからの相対、なければ今日から
            let baseDate: Date;
            if (message.currentDate) {
                baseDate = new Date(message.currentDate);
            } else {
                baseDate = new Date();
            }
            baseDate.setDate(baseDate.getDate() + (message.dayOffset || 0));

            const navYear = String(baseDate.getFullYear());
            const navMonth = String(baseDate.getMonth() + 1).padStart(2, '0');
            const navDay = String(baseDate.getDate()).padStart(2, '0');

            const navResult = fileManager.ensureDailyNode(navData, navYear, navMonth, navDay);
            let navDidModify = navResult.modified;
            if (navDidModify) {
                fileManager.saveCurrentFileImmediate(JSON.stringify(navData));
            }

            if (platform.saveLastOpenedFile) {
                platform.saveLastOpenedFile(navDailyFilePath);
            }
            sendFileListWithStructure(fileManager, sender, navDailyFilePath);
            sender.postMessage({
                type: 'updateData',
                data: navData,
                fileChangeId: fileManager.getFileChangeId(),
                outFileKey: fileManager.getCurrentFilePath(),
                scopeToNodeId: navResult.dayNodeId,
                isDailyNotes: true,
            });
            break;
        }

        case 'notesNavigateToDate': {
            fileManager.flushSave();
            const navDateFilePath = fileManager.ensureDailyNotesFile();
            const navDateContent = fileManager.openFile(navDateFilePath);
            if (navDateContent === null) break;
            fileManager.recordFileHistory(navDateFilePath, 'main'); // FR-HP-03

            const navDateData = JSON.parse(navDateContent);
            const targetDate = new Date(message.targetDate);
            const targetYear = String(targetDate.getFullYear());
            const targetMonth = String(targetDate.getMonth() + 1).padStart(2, '0');
            const targetDay = String(targetDate.getDate()).padStart(2, '0');

            const dateResult = fileManager.ensureDailyNode(navDateData, targetYear, targetMonth, targetDay);
            let dateDidModify = dateResult.modified;
            if (dateDidModify) {
                fileManager.saveCurrentFileImmediate(JSON.stringify(navDateData));
            }

            if (platform.saveLastOpenedFile) {
                platform.saveLastOpenedFile(navDateFilePath);
            }
            sendFileListWithStructure(fileManager, sender, navDateFilePath);
            sender.postMessage({
                type: 'updateData',
                data: navDateData,
                fileChangeId: fileManager.getFileChangeId(),
                outFileKey: fileManager.getCurrentFilePath(),
                scopeToNodeId: dateResult.dayNodeId,
                isDailyNotes: true,
            });
            break;
        }

        // ── タスクモード: 完了タスクを Daily Notes へ archive ──
        // メッセージ: { type: 'notesArchiveTasks', subtrees: [{ rootId, nodes: { id: nodeObj, ... } }] }
        // 動作: dailynotes.out を fs 直接書き込み (openFile しないので current view は変わらない)
        // アセット (page MD / 画像 / 添付ファイル) は dailynotes 側の pageDir/fileDir/imageDir に
        // コピーする。MD 内の画像・ファイル参照も copy + 名前 rewrite で追従。
        case 'notesArchiveTasks': {
            try {
                fileManager.flushSave();
                const sourceFilePath = fileManager.getCurrentFilePath();
                const archiveFilePath = fileManager.ensureDailyNotesFile();
                if (!sourceFilePath) break;

                // Source dirs (current file)
                const srcOutDir = path.dirname(sourceFilePath);
                const srcPagesDir = fileManager.getPagesDirPath();
                const srcFileDir = fileManager.getFileDirPath();

                // Read dailynotes.out
                const archiveContent = fs.readFileSync(archiveFilePath, 'utf8');
                const archiveData = JSON.parse(archiveContent);
                if (!archiveData.nodes) archiveData.nodes = {};
                if (!archiveData.rootIds) archiveData.rootIds = [];

                // Dest dirs (dailynotes.out) — 読み取り正典 flat-layout で解決する
                // (hint 最優先 → legacy 実在 → flat)。旧 `./${basename}` フォールバックは
                // hint 無し .out に対して旧 per-outliner レイアウトを新規に作ってしまい
                // 移行ゲートが再発する (sprint 20260812-171126)。本体が読む場所に書く。
                const destOutDir = path.dirname(archiveFilePath);
                const archiveHints = {
                    pageDir: archiveData.pageDir as string | undefined,
                    imageDir: archiveData.imageDir as string | undefined,
                    fileDir: archiveData.fileDir as string | undefined,
                };
                const destPagesDir = resolvePagesDir(archiveFilePath, destOutDir, archiveHints);
                const destFileDir = resolveFilesDir(archiveFilePath, destOutDir, archiveHints);

                const today = new Date();
                const archYear = String(today.getFullYear());
                const archMonth = String(today.getMonth() + 1).padStart(2, '0');
                const archDay = String(today.getDate()).padStart(2, '0');
                const { dayNodeId } = fileManager.ensureDailyNode(archiveData, archYear, archMonth, archDay);

                const dayNode = archiveData.nodes[dayNodeId];
                if (!dayNode) break;
                if (!dayNode.children) dayNode.children = [];

                const subtrees: Array<{ rootId: string; nodes: Record<string, any> }> = message.subtrees || [];
                let archivedCount = 0;
                for (const st of subtrees) {
                    if (!st || !st.nodes || !st.rootId) continue;
                    // 各 node のアセットをコピー + パス rewrite
                    for (const nid in st.nodes) {
                        if (!Object.prototype.hasOwnProperty.call(st.nodes, nid)) continue;
                        const node = st.nodes[nid];
                        try {
                            // page MD (isPage + pageId)
                            if (node.isPage && node.pageId) {
                                const result = handlePageAssets({
                                    srcOutDir, srcPagesDir,
                                    destOutDir, destPagesDir,
                                    pageId: node.pageId,
                                    newPageId: null, // cut セマンティクス: pageId 維持
                                    nodeImages: Array.isArray(node.images) ? node.images : [],
                                    sameDirSkip: true
                                });
                                node.images = result.newNodeImages;
                            }
                            // 非 page node の images[]
                            else if (Array.isArray(node.images) && node.images.length > 0) {
                                const result = handleImageAssets({
                                    srcOutDir, srcPagesDir,
                                    destOutDir, destPagesDir,
                                    renamePrefix: null, // cut: 名前維持
                                    nodeImages: node.images,
                                    sameDirSkip: true
                                });
                                node.images = result.newNodeImages;
                            }
                            // file 添付 (filePath)
                            if (node.filePath) {
                                const result = handleFileAsset({
                                    srcOutDir, srcFileDir,
                                    destOutDir, destFileDir,
                                    filePath: node.filePath,
                                    useCollisionSuffix: false, // cut: 名前維持
                                    sameDirSkip: true
                                });
                                if (result.newFilePath) node.filePath = result.newFilePath;
                            }
                        } catch (assetErr) {
                            // 個別アセット失敗は archive 全体を止めない (元ノード参照のまま継続)
                            console.error('[archive] asset copy failed for node', nid, assetErr);
                        }
                        // dailynotes.out にノード追加
                        if (!archiveData.nodes[nid]) {
                            archiveData.nodes[nid] = node;
                        }
                    }
                    const rootCopy = archiveData.nodes[st.rootId];
                    if (!rootCopy) continue;
                    // #TASK / #DONE タグを末尾追加 (重複しない場合のみ)
                    const existingTags: string[] = Array.isArray(rootCopy.tags) ? rootCopy.tags : [];
                    const tagsToAdd: string[] = [];
                    if (existingTags.indexOf('#TASK') === -1) tagsToAdd.push('#TASK');
                    if (existingTags.indexOf('#DONE') === -1) tagsToAdd.push('#DONE');
                    if (tagsToAdd.length > 0) {
                        rootCopy.text = (rootCopy.text || '') + ' ' + tagsToAdd.join(' ');
                        rootCopy.tags = existingTags.concat(tagsToAdd);
                    }
                    // parent を dayNode に変更 + dayNode の children に追加
                    rootCopy.parentId = dayNodeId;
                    dayNode.children.push(st.rootId);
                    archivedCount++;
                }

                fs.writeFileSync(archiveFilePath, JSON.stringify(archiveData, null, 2), 'utf8');

                if (platform.showInformationMessage) {
                    platform.showInformationMessage(`Archived ${archivedCount} task(s) to Daily Notes`);
                }
            } catch (err) {
                if (platform.showErrorMessage) {
                    platform.showErrorMessage('Archive failed: ' + (err instanceof Error ? err.message : String(err)));
                }
            }
            break;
        }

        case 'showInfoMessage': {
            if (platform.showInformationMessage) {
                platform.showInformationMessage(message.text || '');
            }
            break;
        }

        // ── Panel Width ──

        case 'notesSavePanelWidth': {
            fileManager.savePanelWidth(message.width);
            break;
        }

        // ── S3 Sync ──

        case 'notesS3Sync': {
            if (platform.s3Sync) platform.s3Sync(message.bucketPath);
            break;
        }
        case 'notesS3RemoteDeleteUpload': {
            if (platform.s3RemoteDeleteAndUpload) platform.s3RemoteDeleteAndUpload(message.bucketPath);
            break;
        }
        case 'notesS3LocalDeleteDownload': {
            if (platform.s3LocalDeleteAndDownload) platform.s3LocalDeleteAndDownload(message.bucketPath);
            break;
        }
        case 'notesS3SaveBucketPath': {
            fileManager.saveS3BucketPath(message.bucketPath);
            break;
        }
        case 'notesS3GetStatus': {
            if (platform.s3GetStatus) platform.s3GetStatus();
            break;
        }

        // ── Google Drive Sync（spec 20261214-0000-gdrive-sync） ──

        case 'notesGDriveGetStatus': {
            if (platform.gdriveGetStatus) { platform.gdriveGetStatus(); }
            break;
        }
        case 'notesGDriveSignIn': {
            if (platform.gdriveSignIn) { platform.gdriveSignIn(); }
            break;
        }
        case 'notesGDriveSignOut': {
            if (platform.gdriveSignOut) { platform.gdriveSignOut(); }
            break;
        }
        case 'notesGDriveSync': {
            if (platform.gdriveSync) { platform.gdriveSync(); }
            break;
        }
        case 'notesGDriveStart': {
            if (platform.gdriveStart) { platform.gdriveStart(); }
            break;
        }
        case 'notesOpenSyncSettings': {
            if (platform.openSyncSettings) { platform.openSyncSettings(message.kind === 'gdrive' ? 'gdrive' : 's3'); }
            break;
        }
        // spec 20261214-1335-sync-global-defaults D2・D5: 同期の欄の「このノート」（状態・自動同期の上書き・全体の同期先に合わせる）
        case 'notesSyncGetSettings': {
            if (platform.syncGetSettings) { platform.syncGetSettings(); }
            break;
        }
        case 'notesSyncSetAutoOverride': {
            if (platform.syncSetAutoOverride) { platform.syncSetAutoOverride(message.value); }
            break;
        }
        case 'notesSyncAdoptGlobal': {
            if (platform.syncAdoptGlobal) { platform.syncAdoptGlobal(); }
            break;
        }
        case 'notesGDriveRemoteDeleteUpload': {
            if (platform.gdriveRemoteDeleteAndUpload) { platform.gdriveRemoteDeleteAndUpload(); }
            break;
        }
        case 'notesGDriveLocalDeleteDownload': {
            if (platform.gdriveLocalDeleteAndDownload) { platform.gdriveLocalDeleteAndDownload(); }
            break;
        }
        case 'notesGDriveListNotes': {
            if (platform.gdriveListNotes) { platform.gdriveListNotes(); }
            break;
        }
        case 'notesGDriveCreateNoteFolder': {
            if (platform.gdriveCreateNoteFolder && typeof message.name === 'string') { platform.gdriveCreateNoteFolder(message.name); }
            break;
        }
        case 'notesGDriveUseNoteFolder': {
            if (platform.gdriveUseNoteFolder && typeof message.folderId === 'string') { platform.gdriveUseNoteFolder(message.folderId); }
            break;
        }
        case 'notesGDriveUnlink': {
            if (platform.gdriveUnlink) { platform.gdriveUnlink(); }
            break;
        }
        case 'notesGDriveRelink': {
            if (platform.gdriveRelink) { platform.gdriveRelink(); }
            break;
        }

        // ── Focus (no-op in shared, platforms handle if needed) ──
        case 'webviewFocus':
        case 'webviewBlur':
            break;

        // ── Notes Search ──

        case 'notesSearch': {
            fileManager.flushSave();
            const searchOpts = {
                caseSensitive: message.caseSensitive || false,
                wholeWord: message.wholeWord || false,
                useRegex: message.useRegex || false,
                // FR-SEF-02: ext: フィルタ（webview が正典 parse 済み）。型検証のみ・再正規化しない
                // （正規化は search-ext-filter.js の責務）。旧 webview の exts なし message でも null = 従来不変
                exts: Array.isArray(message.exts)
                    ? message.exts.filter((s: unknown): s is string => typeof s === 'string')
                    : null,
            };
            const searchId = Date.now();

            sender.postMessage({ type: 'notesSearchStart', searchId, query: message.query });

            // FR-DS-01: 添付中身検索（第 4 段）を含むため async。notesSearchEnd は完了後に送出
            // （Start→Partial*→End の順序契約 — design/system.md §8）。旧検索の中断は
            // fileManager 内の generation カウンタが行う（webview 側は既存 searchId フィルタ）。
            const fileHitIds: string[] = [];
            await fileManager.searchFilesStreaming(message.query, searchOpts, (partialResult) => {
                if (partialResult.fileType === 'file') { fileHitIds.push(partialResult.fileId); }
                sender.postMessage({
                    type: 'notesSearchPartial',
                    searchId,
                    result: partialResult,
                });
            });

            sender.postMessage({ type: 'notesSearchEnd', searchId });

            // FR-DS-10 / ADRL-0061: 逆参照は End 送出後に非同期で後追い配信（検索表示を遅くしない）。
            // setImmediate でイベントループに譲ってから解決（初回はフル走査・2 回目以降 mtime キャッシュ）
            if (fileHitIds.length > 0) {
                setImmediate(() => {
                    try {
                        const backlinks = fileManager.resolveFileBacklinks(fileHitIds);
                        for (const [fileId, refs] of backlinks) {
                            if (refs.length === 0) { continue; }   // 孤児 file は配信しない
                            sender.postMessage({ type: 'notesSearchBacklinks', searchId, fileId, backlinks: refs });
                        }
                    } catch { /* 逆参照の失敗は検索結果に影響させない */ }
                });
            }
            break;
        }

        case 'notesJumpToNode': {
            fileManager.flushSave();
            const jumpFilePath = fileManager.getFilePathById(message.fileId);
            const jumpContent = fileManager.openFile(jumpFilePath);
            if (jumpContent !== null && isCanvasFilePath(jumpFilePath)) {
                // spec 20261201-1713-canvas: canvas の検索ヒットからの open は canvas で開く（JSON を outliner に流さない）。
                // nodeId = 当たった item / 矢印の id（searchFilesStreaming の canvas の段）→ webview がその item を選んで真ん中に出す
                fileManager.recordFileHistory(jumpFilePath, 'main');
                openCanvasInMainPane(fileManager, sender, platform, jumpFilePath, jumpContent,
                    { focusItemId: typeof message.nodeId === 'string' ? message.nodeId : null });
            } else if (jumpContent !== null) {
                fileManager.recordFileHistory(jumpFilePath, 'main'); // FR-HP-03（検索から .out へジャンプ）
                if (platform.saveLastOpenedFile) {
                    platform.saveLastOpenedFile(jumpFilePath);
                }
                const jumpData = JSON.parse(jumpContent);
                sendFileListWithStructure(fileManager, sender, jumpFilePath);
                sender.postMessage({
                    type: 'updateData',
                    data: jumpData,
                    fileChangeId: fileManager.getFileChangeId(),
                    outFileKey: fileManager.getCurrentFilePath(),
                    jumpToNodeId: message.nodeId,
                });
            }
            break;
        }

        case 'notesJumpToMdPage': {
            fileManager.flushSave();
            const mdOutFilePath = fileManager.getFilePathById(message.outFileId);
            const mdOutContent = fileManager.openFile(mdOutFilePath);
            if (mdOutContent === null) break;
            // FR-HP-03: 検索から md page を開く経路。ユーザーが見るのは page md（sidepanel）なので
            // .out ではなく page md を履歴に記録する（下の openPageInSidePanel 箇所で recordFileHistory・note-md 絶対パス）。

            const mdOutData = JSON.parse(mdOutContent);

            // pageIdからnodeIdを逆引き
            let pageNodeId: string | null = null;
            for (const [nodeId, node] of Object.entries(mdOutData.nodes || {})) {
                if ((node as any).pageId === message.pageId) {
                    pageNodeId = nodeId;
                    break;
                }
            }

            if (platform.saveLastOpenedFile) {
                platform.saveLastOpenedFile(mdOutFilePath);
            }
            sendFileListWithStructure(fileManager, sender, mdOutFilePath);

            // .outをアウトライナに表示し、該当ノードへジャンプ
            sender.postMessage({
                type: 'updateData',
                data: mdOutData,
                fileChangeId: fileManager.getFileChangeId(),
                outFileKey: fileManager.getCurrentFilePath(),
                jumpToNodeId: pageNodeId,
            });

            // サイドパネルでページを開く（lineNumber付き）
            if (pageNodeId) {
                const pagePath = fileManager.getPageFilePath(message.pageId);
                if (platform.openPageInSidePanel) {
                    platform.openPageInSidePanel(pagePath, message.lineNumber, message.query, message.occurrence);
                    // ★reopen 2026-07-23: page md も note-md（絶対パス）で統一記録。sidepanel で開くので side（D2）
                    //   （sidePanel.openFile の onFileOpened も side で記録する — 直前と同じなので 1 件にまとまる = D1）
                    fileManager.recordFileHistory(pagePath, 'side');
                }
            }
            break;
        }

        case 'notesOpenMdExternal': {
            if (platform.openFileExternal) {
                platform.openFileExternal(message.filePath);
            }
            break;
        }

        case 'notesNavigateInAppLink': {
            // Node/out link — navigate to note + outliner (+ node if nodeId)
            fileManager.flushSave();
            const navFilePath = fileManager.getFilePathById(message.outFileId);
            if (!navFilePath) break;
            // FR-B11: md link は navigateToLink が mdFilePath 解決 → webview の notesOpenFile 経路で
            // 開くためここには来ない。万一 md id が流れても JSON.parse に落とさないガード
            if (navFilePath.endsWith('.md')) break;
            const navContent = fileManager.openFile(navFilePath);
            if (navContent === null) break;
            fileManager.recordFileHistory(navFilePath, 'main'); // FR-HP-03（アプリ内リンク）

            if (platform.saveLastOpenedFile) {
                platform.saveLastOpenedFile(navFilePath);
            }

            const navData = JSON.parse(navContent);
            sendFileListWithStructure(fileManager, sender, navFilePath);

            sender.postMessage({
                type: 'updateData',
                data: navData,
                fileChangeId: fileManager.getFileChangeId(),
                outFileKey: fileManager.getCurrentFilePath(),
                jumpToNodeId: message.nodeId,
            });
            break;
        }

        // ── Search (legacy) ──
        case 'searchFiles':
            if (platform.searchFiles) {
                platform.searchFiles(message.query);
            }
            break;

        // ── Cleanup (FR-7) ──
        // spec 20261207-1323-cleanup-reference-safety D6: 待たない（notesMoveToOtherNote と同じ）。Clean Unused Files は数える前に開いている
        // 画面の保存待ちの編集を書き出し、その panel が処理中の message を待つ（NotesEditorProvider.flushPendingSaves）。ここで待つと、
        // 自分自身（このボタンの message の処理）を待ち続けて止まる
        case 'cleanupUnusedFilesAllNotes':
            if (platform.cleanupUnusedFilesAllNotes) {
                void platform.cleanupUnusedFilesAllNotes().catch((e) => console.error('[Fractal] Clean Unused Files failed:', e));
            }
            break;

        case 'cleanupUnusedFilesCurrentNote':
            if (platform.cleanupUnusedFilesCurrentNote) {
                void platform.cleanupUnusedFilesCurrentNote().catch((e) => console.error('[Fractal] Clean Unused Files failed:', e));
            }
            break;

        case 'translateContent': {
            if (platform.getWorkspaceConfig && platform.postMessage) {
                const config = platform.getWorkspaceConfig('fractal');
                await handleTranslateRequest(message, {
                    getConfig: (k) => config.get(k),
                    translate: translateText,
                    post: (m) => sender.postMessage(m),
                    notifyInfo: (m) => platform.showInformationMessage?.(m),
                });
            }
            break;
        }

        case 'translateSelectLang': {
            if (platform.showQuickPick) {
                const sourcePick = await platform.showQuickPick(
                    TRANSLATE_LANGUAGES.map(l => ({ label: l.label, description: l.code })),
                    'Source language'
                );
                if (!sourcePick) break;
                const targetPick = await platform.showQuickPick(
                    TRANSLATE_LANGUAGES.map(l => ({ label: l.label, description: l.code })),
                    'Target language'
                );
                if (!targetPick) break;
                sender.postMessage({
                    type: 'translateLangSelected',
                    sourceLang: sourcePick.description,
                    targetLang: targetPick.description
                });
            }
            break;
        }

        case 'saveTranslateLangs': {
            // v0.207.24: popup の select で選んだ言語を覚える（globalState。設定には書かない。translate-langs.ts）
            try {
                await setTranslateLangs({ sourceLang: message.sourceLang, targetLang: message.targetLang });
            } catch (err: any) {
                console.error('[Translate] saveTranslateLangs error:', err);
            }
            break;
        }

        case 'updateTranslateTerminology': {
            // v0.207.25: Tools tab 「翻訳辞書を更新」 button
            if (platform.executeCommand) {
                try {
                    await platform.executeCommand('fractal.updateTranslateTerminology');
                } catch (err: any) {
                    console.error('[Translate] updateTranslateTerminology error:', err);
                }
            }
            break;
        }

        case 'saveTranslationToOutlinerNode': {
            // v0.207.24: 翻訳結果を sidepanel が属する outliner の親 node に子 page として attach
            // platform 側 (notesEditorProvider / outlinerProvider) で実装
            if (platform.saveTranslationToOutlinerNode) {
                try {
                    await platform.saveTranslationToOutlinerNode(
                        message.sidePanelFilePath,
                        message.translatedMarkdown,
                        message.h1Title,
                        message.sourceLang,
                        message.targetLang
                    );
                } catch (err: any) {
                    console.error('[Translate] saveTranslationToOutlinerNode error:', err);
                    sender.postMessage({
                        type: 'translateSaveError',
                        message: err?.message || String(err)
                    });
                }
            }
            break;
        }
    }
}

// ═══════════════════════════════════════════════════════════════════════════
// FR-TF: tree file item（ext:'file'）D&D の pure-fs seam 関数群
//
// notesEditorProvider.ts の platform ハンドラ（openNotesFolder() 内の巨大クロージャ）は
// provider+webviewPanel+document なしに直接 unit 起動できない（designer_failures 2026-08-07
// の seam 抽出方針）。ここに DI（fileManager / sender を引数）で pure-fs ロジックを export し、
// provider の薄い wrapper がこれを呼ぶ。unit（notetree-file-dnd-host.spec.ts）はこの seam を直接叩く。
//
// 契約（ADRL-B / 所有移し替え・§4y/§4z）:
//  - files/ 実体は「不動」が既定（.out import / md attach = リンク/相対パスで指すだけ・コピーしない）
//  - 衝突解決は必ず shared generateUniqueFileNamePreserving（§4z。local shadow / global replace 禁止）
//  - リンク生成時の title は `]`→`］`・改行→空白（§4y。filename 側は NotesFileManager.sanitizeTreeFileName）
// ═══════════════════════════════════════════════════════════════════════════

// §4y: files/ 添付の markdown リンク書式 buildFileLinkMarkdown は notes-ops-core へ移した（上で re-export）。

/**
 * spec 20261119-1746-html-asset-import: ツリー・md・outliner の経路（paths.md の T / N）で運んだ HTML の結果の受け皿。
 * 知らせるのは 1 回の操作で 1 回: NMH の batch が受け皿（outer）を渡したらそこへ積むだけ（batch がループの後に
 * notifyHtmlAssetResults を 1 回呼ぶ）。渡されない 1 件の経路は queueHtmlAssetResults に積む（provider の batch が
 * 1 件ずつ呼んでも 1 回にまとまる）。commit は運び終えたときだけ呼ぶ。
 */
function treeHtmlSink(outer?: HtmlAssetOutcome[]): { items: HtmlAssetOutcome[]; commit(): void } {
    const items: HtmlAssetOutcome[] = [];
    return {
        items,
        commit: () => {
            if (outer) { outer.push(...items); } else { queueHtmlAssetResults(items); }
            items.length = 0;
        },
    };
}

/**
 * spec 20261119-1746 D2: 別の場所から運ぶ実体（HTML）の参照先を運んでよい範囲。実体が linkedfd の中ならその linkedfd root、
 * それ以外は undefined（copyTreeFileEntityTo の既定 = 実体の files/ の 1 つ上 = note・standalone outliner・md の添付の置き場）
 */
function htmlSourceRootsOf(fileManager: NotesFileManager, entityAbs: string): string[] | undefined {
    const root = linkedfdRootOf(linkedfdRootsOf(fileManager), entityAbs);
    return root ? [root] : undefined;
}

/** file item id → .out の絶対パス解決（id / path のどちらで渡されても解決する） */
function resolveOutPathRef(fileManager: NotesFileManager, ref: string): string | null {
    if (typeof ref === 'string' && ref.endsWith('.out') && fs.existsSync(ref)) { return ref; }
    try {
        const p = fileManager.getFilePathById(ref);
        if (p && p.endsWith('.out') && fs.existsSync(p)) { return p; }
    } catch { /* ignore */ }
    return null;
}

/**
 * raw structure insert（コピーなしで既存 files/ 実体を tree file item として登録する）。
 * NotesFileManager.registerTreeFile は必ず sanitize+uniquify+実体 write するため無コピー登録に使えない
 * （registerExistingMdFile :1742 と同型の raw insert precedent をミラー）。§4e branch A / §4g で使用。
 */
function rawInsertTreeFileEntry(
    fileManager: NotesFileManager,
    filename: string,
    title: string,
    parentId: string | null,
    index: number
): string {
    const id = NotesFileManager.generateOutlineId();
    const structure: any = fileManager.getStructure();
    structure.items[id] = { type: 'file', id, title: title || filename, ext: 'file', filename };
    const parent = parentId ? structure.items[parentId] : null;
    const siblings: string[] = parent && parent.type === 'folder' ? parent.childIds : structure.rootIds;
    const safeIndex = Math.max(0, Math.min(index, siblings.length));
    siblings.splice(safeIndex, 0, id);
    fileManager.saveStructure();
    return id;
}

/**
 * FR-TF-05b / FR-NDA-01: outliner node の添付をツリー項目にするときの実体名。この note の files/ にあればそのまま
 * （無コピー = 所有の移し替え）、ほか（legacy per-id dir・別 note の .out 等）は files/ へ複製した名前。
 * spec 20261119-1746 B1: 複製は正典 copyTreeFileEntityTo（§4y sanitize + §4z uniquify。HTML は参照先ごと note の
 * images/ files/ へ。containment = 実体の files/ の 1 つ上、linkedfd の中ならその root）。結果は htmlResults に積む
 * @returns 登録する files/ の実体名 / null = 複製できなかった
 */
function registerableTreeFileName(fileManager: NotesFileManager, abs: string, htmlResults?: HtmlAssetOutcome[]): string | null {
    const filesDir = fileManager.getMdFilesDirPath();
    const relToFiles = path.relative(filesDir, abs);
    const underFiles = !!relToFiles && !relToFiles.startsWith('..') && !path.isAbsolute(relToFiles);
    if (underFiles) { return path.basename(abs); }
    return NotesFileManager.copyTreeFileEntityTo(abs, fileManager.getMainFolderPath(), { sourceRoots: htmlSourceRootsOf(fileManager, abs), htmlResults });
}

/**
 * §4y: attach 時（§4c/§4f = リンク文法を通す経路）に、違反名の実体を sanitize 名へリネームする。
 * tree item は排他所有中なのでリネーム安全。sanitize で変化が無ければ何もしない。
 * @returns 安全化後の filename / null（item が file でない）
 */
function ensureSafeTreeFileName(fileManager: NotesFileManager, id: string): string | null {
    const item: any = fileManager.getStructure().items[id];
    if (!item || item.type !== 'file' || item.ext !== 'file' || !item.filename) { return null; }
    const safe = NotesFileManager.sanitizeTreeFileName(item.filename);
    if (safe === item.filename) { return item.filename; }
    const filesDir = fileManager.getMdFilesDirPath();
    const oldPath = fileManager.getTreeFilePath(id);
    const uniqueSafe = generateUniqueFileNamePreserving(filesDir, safe);
    const newPath = path.join(filesDir, uniqueSafe);
    if (oldPath && fs.existsSync(oldPath) && path.resolve(oldPath) !== path.resolve(newPath)) {
        try { fs.mkdirSync(filesDir, { recursive: true }); } catch { /* ignore */ }
        try { fs.renameSync(oldPath, newPath); } catch { /* ignore */ }
    }
    item.filename = uniqueSafe;
    fileManager.saveStructure();
    return uniqueSafe;
}

/**
 * FR-TF-03 (§4b): tree file を .out item にドロップ。
 * .out root 先頭に file node（filePath=outDir 相対）を unshift し、tree エントリを除去（実体不動）。
 */
export function treeFileImportIntoOut(
    fileManager: NotesFileManager,
    sender: NotesSender,
    dragItemId: string,
    targetOutId: string
): boolean {
    // 🔴 成否を返す（NFR-MSEL-03）: FR-MSEL-04 rev3 の結合 batch から呼ばれた時に失敗を集計へ届けるため。
    // 単一経路の既存呼び出し元は返り値を無視するだけなので後方互換。
    try {
        const item: any = fileManager.getStructure().items[dragItemId];
        if (!item || item.type !== 'file' || item.ext !== 'file') { return false; }
        const title = String(item.title || item.filename || 'file');
        const outPath = resolveOutPathRef(fileManager, targetOutId);
        if (!outPath) { return false; }
        const fileAbs = fileManager.getTreeFilePath(dragItemId);
        if (!fileAbs || !fs.existsSync(fileAbs)) { return false; }
        const relPath = path.relative(path.dirname(outPath), fileAbs).replace(/\\/g, '/');

        const outData = readOutForRewrite(fileManager, outPath);   // CAA-AC-4 flush: 保存待ちの .out を先に disk へ
        outData.nodes = outData.nodes || {};
        outData.rootIds = outData.rootIds || [];
        const newNodeId = 'n' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
        outData.nodes[newNodeId] = {
            id: newNodeId, parentId: null, children: [], text: title, tags: [],
            isPage: false, pageId: null, collapsed: false, checked: null, subtext: '', images: [], filePath: relPath,
        };
        outData.rootIds.unshift(newNodeId);
        fs.writeFileSync(outPath, JSON.stringify(outData, null, 2), 'utf8');

        if (fileManager.getCurrentFilePath() === outPath) {
            fileManager.openFile(outPath);
            sender.postMessage({ type: 'updateData', kind: 'out', data: outData, fileChangeId: fileManager.getFileChangeId(), outFileKey: outPath });
        }
        fileManager.unregisterTreeFileFromStructureOnly(dragItemId);
        sendFileListWithStructure(fileManager, sender);
        return true;
    } catch (e) {
        console.error('[Notes] treeFileImportIntoOut error:', e);
        return false;
    }
}

/**
 * FR-TF-04 (§4c): tree file を md item にドロップ。対象 md 末尾に 📎 リンクを追記し tree 除去（実体不動）。
 * 違反名実体は attach 前に sanitize 名へリネーム（§4y）。
 */
export function treeFileAttachIntoMd(
    fileManager: NotesFileManager,
    sender: NotesSender,
    dragItemId: string,
    targetMdId: string
): boolean {
    // 🔴 成否を返す（NFR-MSEL-03）: FR-MSEL-04 rev3 の結合 batch から呼ばれた時に失敗を集計へ届けるため。
    try {
        const safeName = ensureSafeTreeFileName(fileManager, dragItemId);
        if (!safeName) { return false; }
        const fileAbs = fileManager.getTreeFilePath(dragItemId);
        if (!fileAbs || !fs.existsSync(fileAbs)) { return false; }
        const mdPath = fileManager.getFilePathById(targetMdId);
        if (!mdPath || !mdPath.endsWith('.md') || !fs.existsSync(mdPath)) { return false; }
        const item: any = fileManager.getStructure().items[dragItemId];
        const title = String((item && item.title) || safeName);
        const relPath = path.relative(path.dirname(mdPath), fileAbs).replace(/\\/g, '/');
        const link = buildFileLinkMarkdown(title, relPath);
        appendLineToMd(mdPath, link);
        fileManager.unregisterTreeFileFromStructureOnly(dragItemId);
        sendFileListWithStructure(fileManager, sender);
        return true;
    } catch (e) {
        console.error('[Notes] treeFileAttachIntoMd error:', e);
        return false;
    }
}

/** 対象 md の末尾に 1 行を追記する（末尾改行の有無を吸収。FR-TF-04 / FR-MSEL-04 rev3 共通） */
function appendLineToMd(mdPath: string, line: string): void {
    const cur = fs.readFileSync(mdPath, 'utf8');
    writeFileIfChanged(mdPath, cur + (cur.endsWith('\n') ? '' : '\n') + line + '\n');
}

/**
 * FR-MSEL-04 rev3（2026-09-04 手動テスト (1)）: tree md item を**ツリー内の md item** にドロップ →
 * 対象 md 末尾に subpage リンク `[[title]](rel.md)` を追記し、元 md を tree から除去（実体不動 = 所有の移し替え）。
 *
 * `linkMdAsSubpageForSidePanelCore` は **開いている editor** に `insertSubpageLink` を post する経路で、
 * 対象 md が開いていないと届かない。本関数は `treeFileAttachIntoMd`（FR-TF-04）と同じく **disk へ直接追記**する。
 * 同一 note 内なので随伴転送（cross-note）は起きない（tree item は必ず note 内）。
 * 自分自身へのリンク（同一ファイル）は false。
 */
export function treeMdLinkIntoMd(
    fileManager: NotesFileManager,
    sender: NotesSender,
    mdItemId: string,
    targetMdId: string
): boolean {
    try {
        const srcMd = fileManager.getMdFilePath(mdItemId);
        const dstMd = fileManager.getFilePathById(targetMdId);
        if (!srcMd || !fs.existsSync(srcMd)) { return false; }
        if (!dstMd || !dstMd.endsWith('.md') || !fs.existsSync(dstMd)) { return false; }
        if (path.resolve(srcMd) === path.resolve(dstMd)) { return false; }
        const content = fs.readFileSync(srcMd, 'utf8');
        const title = resolveSubpageTitle(content, path.basename(srcMd));
        const rel = path.relative(path.dirname(dstMd), srcMd).replace(/\\/g, '/');
        appendLineToMd(dstMd, `[[${title}]](${rel})`);
        fileManager.unregisterMdFromStructureOnly(mdItemId);
        sendFileListWithStructure(fileManager, sender);
        return true;
    } catch (e) {
        console.error('[Notes] treeMdLinkIntoMd error:', e);
        return false;
    }
}

/**
 * FR-TF-06a (§4f): tree file を開いている md editor へ添付。
 * main=currentFile / sidepanel=sidePanelFilePath 宛て。insertFileLink（markdownPath 相対・fileName=title）
 * を送り、webview 既存ハンドラが 📎 アンカーを挿入。main は sidePanelFilePath を付けない（誤送出防止）。
 */
/**
 * FR-TF-18 (§4l): drop 先 md が drag 元 note（fileManager の mainFolder）の外か判定する。
 * cross-note なら「dest note へ実体コピー + dest 相対リンク + 元台帳除去 + 元実体温存」
 * （= cmd+x cross 貼りの source orphan 契約。ADRL-D）。跨ぎ ../ リンクは cleanup の
 * safeResolveUnderDir が棄却して実体を保護できないため絶対に書かない。
 */
export function isCrossNoteDrop(srcMainFolder: string, destMdAbsPath: string): boolean {
    const rel = path.relative(path.resolve(srcMainFolder), path.resolve(destMdAbsPath));
    return rel.startsWith('..') || path.isAbsolute(rel);
}

/**
 * FR-TF-18 (§4l): file 実体を dest md の note へ必要ならコピーし、dest md からの相対リンクパスを返す。
 * 同一 note なら実体不動で従来の相対化のみ（所有の移し替え）。
 * spec 20261119-1746 N8 / N13: cross-note の HTML は参照先ごと dest md の添付先（HTML・ほか → files/、画像 → images/）へ。
 * 運んだ結果は htmlResults に積む（知らせるのは呼ぶ側）。
 * @returns insertFileLink に使う markdownPath（cross-note でコピー失敗なら null = 中断）
 */
function resolveAttachTargetPath(
    fileManager: NotesFileManager,
    fileAbs: string,
    destMdAbs: string,
    htmlResults?: HtmlAssetOutcome[]
): string | null {
    if (!isCrossNoteDrop(fileManager.getMainFolderPath(), destMdAbs)) {
        return path.relative(path.dirname(destMdAbs), fileAbs).replace(/\\/g, '/');
    }
    // cross-note: dest note の files/ へコピー（§4y/§4z 合流 — copyTreeFileEntityTo）
    const destMainFolder = path.dirname(resolveFilesDirForMd(destMdAbs));
    const dstName = NotesFileManager.copyTreeFileEntityTo(fileAbs, destMainFolder, { sourceRoots: htmlSourceRootsOf(fileManager, fileAbs), htmlResults });
    if (!dstName) { return null; }
    const dstAbs = path.join(resolveFilesDirForMd(destMdAbs), dstName);
    return path.relative(path.dirname(destMdAbs), dstAbs).replace(/\\/g, '/');
}

/**
 * FR-B09/TASK-17 + FR-TF-18 (§4l): tree md item → sidepanel md D&D の解決 seam（provider クロージャから抽出）。
 * 同一 note → コピーせず相対リンク + tree 除去（所有の移し替え）。
 * 別 note → sidepanel md の隣へ複製 + **tree 除去**（FR-TF-18 = cmd+x source orphan 契約。
 * 元 md 実体は温存 = orphan 化し元 note の Clean Notes が回収。旧挙動「元 tree item 温存」は再オープン⑤で変更）。
 */
/** 随伴転送の md 基準座標（source/dest とも resolve*ForMd 正典の隣接解決 — FR-ACC-01。
 *  flat note では note 共有 dir と一致し、legacy pages/ 配置でも正しく親共有 dir に解決される）。 */
function transferCoordsForMd(srcMdAbs: string, destMdAbs: string): TransferCoords {
    return makeTransferCoords(mdCoords(srcMdAbs), mdCoords(destMdAbs));
}

export function linkMdAsSubpageForSidePanelCore(
    fileManager: NotesFileManager,
    sender: NotesSender,
    filePath: string,
    mdFileId: string | null,
    sidePanelFilePath: string,
    // W10: ツリーの cmd+c（複製）で別の note の md へ貼るとき。正典が実体を複製するので台帳の項目を残す
    keepSource?: boolean,
    // spec 20261119-1746 N23: md の 📎 の HTML を運んだ結果の受け皿（無ければこの 1 件で知らせる）
    opts?: { htmlResults?: HtmlAssetOutcome[] }
): boolean {
    // 🔴 成否を返す（TASK-38 = NFR-MSEL-03）: batch から呼ばれた時に失敗を集計へ届けるため。
    // 単一経路の既存呼び出し元は返り値を無視するだけなので後方互換。
    if (!sidePanelFilePath || !sidePanelFilePath.endsWith('.md')) { return false; }
    if (!fs.existsSync(filePath)) { return false; }
    if (path.resolve(filePath) === path.resolve(sidePanelFilePath)) { return false; }
    const html = treeHtmlSink(opts?.htmlResults);
    try {
        const content = fs.readFileSync(filePath, 'utf8');
        // cross 判定は source md の note 基準（FR-ACC-03 — target/source どちらが外でも随伴転送に倒す）
        const crossNote = isCrossNoteDrop(path.dirname(resolveFilesDirForMd(filePath)), sidePanelFilePath);
        // spec linkedfd-copy-only D1/D2（W13）: linkedfd の境界をまたぐなら（note の中に置いた linkedfd の md 宛てを含む）
        // 別 note と同じく複製する。相対リンクにすると 1 つの実体をツリーと linkedfd の md が共有してしまう
        const crossBoundary = crossesLinkedfd(fileManager, [filePath], sidePanelFilePath);
        let markdownPath: string;
        let title: string;
        if (crossNote || crossBoundary) {
            // 随伴転送（FR-ACC-03 — 画像/📎/subpage 再帰を dest note 座標へ。source は温存 = orphan 契約）
            const r = transferMdWithAssets(filePath, transferCoordsForMd(filePath, sidePanelFilePath), undefined, { htmlResults: html.items });
            markdownPath = r.newName;
            title = resolveSubpageTitle(content, r.newName);
        } else {
            markdownPath = path.relative(path.dirname(sidePanelFilePath), filePath).replace(/\\/g, '/');
            title = resolveSubpageTitle(content, path.basename(filePath));
        }
        sender.postMessage({ type: 'insertSubpageLink', markdownPath, title, sidePanelFilePath });
        html.commit();
        // FR-TF-18: 同一 note / 別 note とも元 tree item を除去（別 note の md 実体は温存 = orphan）
        // spec linkedfd-copy-only D1/D2: linkedfd と Fractal の境界をまたぐなら元を残す（複製）
        if (mdFileId && !keepSource && !crossBoundary) {
            fileManager.unregisterMdFromStructureOnly(mdFileId);
            sendFileListWithStructure(fileManager, sender);
        }
        return true;
    } catch (e) {
        console.error('[Notes] linkMdAsSubpageForSidePanelCore error:', e);
        return false;
    }
}

/**
 * W10: ツリーの md 項目 1 件 → 開いている md editor（D&D の attachTreeItemsToMdBatch と clipboard の pasteTreeClip が共有）。
 * md の実体は webview の filePath ではなく**台帳から引く**（drag / clipboard の filePath は非信頼入力。
 * 台帳に無い = cut を貼り終えて外れた項目は not_found で飛ばす = 2 つの md が同じ subpage を指さない）。
 * asBlock = 複数件のとき（subpageAsBlockSender で 1 行 1 リンク）。1 件分は linkMdAsSubpageForSidePanelCore
 */
export function treeMdItemToMdEditor(
    fileManager: NotesFileManager,
    sender: NotesSender,
    mdItemId: string,
    targetMdPath: string,
    keepSource?: boolean,
    asBlock?: boolean
): boolean | { ok: false; reason: string } {
    const item: any = fileManager.getStructure().items[mdItemId];
    if (!item || item.type !== 'file' || item.ext !== 'md') { return { ok: false, reason: 'not_found' }; }
    return linkMdAsSubpageForSidePanelCore(fileManager, asBlock ? subpageAsBlockSender(sender) : sender,
        fileManager.getMdFilePath(mdItemId), mdItemId, targetMdPath, keepSource);
}

/**
 * FR-TF-19 (§4m) / W8: outliner の file 添付 1 件 → md editor へ 📎 リンクの挿入指示を送る（.out は触らない）。
 * node.filePath を outDir 基準で clamp → cross-note なら dest note へ複製（§4l）→ insertFileLink。
 * 単一経路（attachOutNodeFileToMd）と複数経路（attachOutNodeAssetsToMd）が共有する正典。
 * spec 20261119-1746 N8: cross-note の HTML は参照先ごと（resolveAttachTargetPath）。結果は htmlResults に積む。
 * @returns 解決した実体の絶対パス（境界判定に使う）。解決できなければ null（何も送らない）
 */
function postOutNodeFileLinkToMd(
    fileManager: NotesFileManager,
    sender: NotesSender,
    outDir: string,
    node: { text?: string; filePath?: string | null },
    target: string,
    sidePanelFilePath: string | null | undefined,
    htmlResults?: HtmlAssetOutcome[]
): string | null {
    if (!node || !node.filePath) { return null; }
    const fileAbs = safeResolveUnderDir(outDir, node.filePath);
    if (!fileAbs || !fs.existsSync(fileAbs)) { return null; }
    const title = String(node.text || path.basename(fileAbs));
    const markdownPath = resolveAttachTargetPath(fileManager, fileAbs, target, htmlResults);
    if (markdownPath === null) { return null; }
    const msg: Record<string, unknown> = { type: 'insertFileLink', markdownPath, fileName: title };
    if (sidePanelFilePath) { msg.sidePanelFilePath = sidePanelFilePath; }
    sender.postMessage(msg);
    return fileAbs;
}

/**
 * FR-TF-19 (§4m) / W8: outliner の page 添付 1 件 → md editor へ subpage リンクの挿入指示を送る（.out は触らない）。
 * page md を resolvePagesDir + clamp で解決 → cross-note なら dest 隣へ随伴転送（FR-ACC-03）→ insertSubpageLink。
 * 開いている md 自身の page は自分へのリンクになるので送らない（W8: 複数で混ざったら飛ばす）。
 * spec 20261119-1746: page md の 📎 の HTML は随伴転送（C2）が参照先ごと運ぶ。結果は htmlResults に積む。
 * @returns 解決した page md の絶対パス。解決できなければ null
 */
function postOutPageLinkToMd(
    fileManager: NotesFileManager,
    sender: NotesSender,
    outPath: string,
    outData: { pageDir?: string; imageDir?: string; fileDir?: string },
    pageId: string,
    titleHint: string | undefined,
    target: string,
    sidePanelFilePath: string | null | undefined,
    asBlock: boolean,
    htmlResults?: HtmlAssetOutcome[]
): string | null {
    const pagesDir = resolvePagesDir(outPath, fileManager.getMainFolderPath(), {
        pageDir: outData.pageDir, imageDir: outData.imageDir, fileDir: outData.fileDir,
    });
    const srcMdPath = safeResolveUnderDir(pagesDir, `${pageId}.md`);
    if (!srcMdPath || !fs.existsSync(srcMdPath)) { return null; }
    if (path.resolve(srcMdPath) === path.resolve(target)) { return null; }
    const content = fs.readFileSync(srcMdPath, 'utf8');
    const h1 = extractFirstH1(content); // CommonMark 準拠（inline 正規表現は `# C#` を切り捨てる既知バグクラス — extractFirstH1 が正典）
    const title = (h1 || titleHint || 'Untitled').trim();
    let markdownPath: string;
    // cross 判定は source md の note 基準（従来の「target が note 外」判定では source が別 note の
    // ケースで跨ぎ ../ 相対リンクが挿入されていた = FR-TF-18 禁止形。FR-ACC-03 で是正）
    const srcNoteFolder = path.dirname(resolveFilesDirForMd(srcMdPath));
    if (isCrossNoteDrop(srcNoteFolder, target)) {
        // 随伴転送（FR-ACC-03）
        const r = transferMdWithAssets(srcMdPath, transferCoordsForMd(srcMdPath, target), undefined, { htmlResults });
        markdownPath = r.newName;
    } else {
        markdownPath = path.relative(path.dirname(target), srcMdPath).replace(/\\/g, '/');
    }
    const msg: Record<string, unknown> = { type: 'insertSubpageLink', markdownPath, title };
    if (sidePanelFilePath) { msg.sidePanelFilePath = sidePanelFilePath; }
    // W8: 複数は 1 行 1 リンク（📎 の insertFileLink と同じ段落の形）。単一は従来どおり caret の位置へ inline
    if (asBlock) { msg.asBlock = true; }
    sender.postMessage(msg);
    return srcMdPath;
}

/** .out を書き戻し、main pane で開いていれば outliner へ反映する（node の後始末の共通末尾） */
function writeOutAndEcho(fileManager: NotesFileManager, sender: NotesSender, outPath: string, outData: unknown): void {
    fs.writeFileSync(outPath, JSON.stringify(outData, null, 2), 'utf8');
    if (fileManager.getCurrentFilePath() === outPath) {
        fileManager.openFile(outPath);
        sender.postMessage({ type: 'updateData', kind: 'out', data: outData, fileChangeId: fileManager.getFileChangeId(), outFileKey: outPath });
    }
}

/**
 * FR-TF-19 (§4m): outliner 📎 file node → md editor 添付。
 * node.filePath を outDir 基準 clamp → dest md へ 📎 リンク挿入（cross-note は §4l = dest コピー）→
 * 元 node の後始末（FR-TF-05b 規約: 子なし削除 / 子あり filePath null 化）。元実体は温存（source orphan 契約）。
 * spec 20261119-1746 N8: cross-note の HTML は参照先ごと（運んだ結果は 1 回知らせる）。
 */
export function attachOutNodeFileToMd(
    fileManager: NotesFileManager,
    sender: NotesSender,
    payload: { outFileKey: string; nodeId: string },
    sidePanelFilePath?: string | null
): void {
    try {
        if (!payload || !payload.outFileKey || !payload.nodeId) { return; }
        const target = sidePanelFilePath ? sidePanelFilePath : fileManager.getCurrentFilePath();
        if (!target || !target.endsWith('.md')) { return; }
        const outPath = resolveOutPathRef(fileManager, payload.outFileKey);
        if (!outPath) { return; }
        const outData = readOutForRewrite(fileManager, outPath);   // CAA-AC-4 flush: 保存待ちの .out を先に disk へ
        const node = outData.nodes && outData.nodes[payload.nodeId];
        const html = treeHtmlSink();
        const fileAbs = postOutNodeFileLinkToMd(fileManager, sender, path.dirname(outPath), node, target, sidePanelFilePath, html.items);
        if (!fileAbs) { return; }
        html.commit();
        // 元 node の後始末（treeFileRegisterFromOutNode と同一規約）
        // spec linkedfd-copy-only D1/D2: linkedfd と Fractal の境界をまたぐなら元を残す（複製）
        if (crossesLinkedfd(fileManager, [fileAbs, outPath], target)) { return; }
        detachOutNodeFileOwnership(outData, payload.nodeId);
        writeOutAndEcho(fileManager, sender, outPath, outData);
    } catch (e) {
        console.error('[Notes] attachOutNodeFileToMd error:', e);
    }
}

/**
 * FR-TF-19 (§4m): outliner page node → md editor に subpage リンク挿入。
 * page md を解決（resolvePagesDir + clamp）→ dest md へ insertSubpageLink（cross-note = dest 隣へ複製 = §4l。
 * 同一 note = 相対リンク）→ 元 page node は notesImportOutPageNodeAsMd と同じ「page 属性クリア・node 温存」。
 * 元 page md 実体は温存（source orphan 契約）。
 */
export function importOutPageNodeToMd(
    fileManager: NotesFileManager,
    sender: NotesSender,
    payload: { outFileKey: string; nodeId: string; pageId: string; title?: string },
    sidePanelFilePath?: string | null
): void {
    try {
        if (!payload || !payload.outFileKey || !payload.pageId || !payload.nodeId) { return; }
        const target = sidePanelFilePath ? sidePanelFilePath : fileManager.getCurrentFilePath();
        if (!target || !target.endsWith('.md')) { return; }
        const outPath = resolveOutPathRef(fileManager, payload.outFileKey);
        if (!outPath) { return; }
        const outData = readOutForRewrite(fileManager, outPath);   // CAA-AC-4 flush: 保存待ちの .out を先に disk へ
        const html = treeHtmlSink();   // spec 20261119-1746: page md の 📎 の HTML を運んだ結果
        const srcMdPath = postOutPageLinkToMd(fileManager, sender, outPath, outData, payload.pageId, payload.title, target, sidePanelFilePath, false, html.items);
        if (!srcMdPath) { return; }
        html.commit();
        // 元 page node の後始末（notesImportOutPageNodeAsMd と同一: page 属性クリア・node/children 温存）
        // spec linkedfd-copy-only D1/D2: linkedfd と Fractal の境界をまたぐなら元を残す（複製）
        const node = outData.nodes && outData.nodes[payload.nodeId];
        if (node && !crossesLinkedfd(fileManager, [srcMdPath, outPath], target)) {
            node.isPage = false;
            node.pageId = null;
            node.text = '';
            node.images = [];
            writeOutAndEcho(fileManager, sender, outPath, outData);
        }
    } catch (e) {
        console.error('[Notes] importOutPageNodeToMd error:', e);
    }
}

/**
 * W8: outliner の複数選択（bullet / page / file アイコンのどこを掴んでも）→ 開いている md editor
 *（main = currentFile / sidepanel = sidePanelFilePath）。payload は `x-fractal-out-node-assets` そのまま。
 *
 * - 選択順（payload.items の順）に、添付 1 件ごとに上の単一の正典（postOutPageLinkToMd / postOutNodeFileLinkToMd）
 *   で caret の位置へ 1 行 1 リンクを挿入させる（webview は挿入ごとに caret を進める = 選択順に並ぶ）
 * - 移動 / 複製は添付 1 件ごとに host が決める: linkedfd の境界をまたぐなら node に添付を残す（複製）。
 *   webview の flag は見ない（spec linkedfd-copy-only D2）
 * - node の後始末は tree / md 行と同じ detachOutNodeAssetsOwnership（添付が全部外れた子なし node は消える）
 * - 動かせない添付（実体が無い / 開いている md 自身の page）は飛ばし、集計通知は 1 回（runPlatformBatch）
 * - .out の書き戻し・updateData は全件の後に 1 回
 */
export async function attachOutNodeAssetsToMd(
    fileManager: NotesFileManager,
    sender: NotesSender,
    payload: OutNodeAssetsPayload,
    sidePanelFilePath: string | null,
    deps: MdLinkBatchDeps
): Promise<{ verdict: BatchLimitVerdict; outcome: BatchOutcome } | null> {
    try {
        if (!payload || !payload.outFileKey || !payload.nodeId) { return null; }
        const target = sidePanelFilePath ? sidePanelFilePath : fileManager.getCurrentFilePath();
        if (!target || !target.endsWith('.md')) { return null; }
        const outPath = resolveOutPathRef(fileManager, payload.outFileKey);
        if (!outPath) { return null; }
        const outDir = path.dirname(outPath);
        const outData = readOutForRewrite(fileManager, outPath);   // CAA-AC-4 flush: 保存待ちの .out を先に disk へ
        const rawItems: { nodeId: string; assets: OutNodeAsset[] }[] =
            (Array.isArray(payload.items) && payload.items.length > 0)
                ? payload.items
                : [{ nodeId: payload.nodeId, assets: Array.isArray(payload.assets) ? payload.assets : [] }];
        // 添付 1 件 = batch 1 件（件数ゲートも添付の数で数える）。assets が空なら disk の node から集める
        // （outNodeAssetsAttachToMdItem と同じ）。直付き画像は転送対象外（R22）
        const entries: { nodeId: string; kind: 'page' | 'file' | 'canvas' }[] = [];
        for (const it of rawItems) {
            if (!it || typeof it.nodeId !== 'string') { continue; }
            const node = outData.nodes && outData.nodes[it.nodeId];
            if (!node) { continue; }
            const kinds = (Array.isArray(it.assets) && it.assets.length > 0) ? it.assets.map((a) => a && a.kind) : [];
            const hasPage = kinds.length > 0 ? kinds.indexOf('page') >= 0 : !!(node.isPage && node.pageId);
            // spec 20261208-1235-canvas-as-attachment D8: ノードのキャンバスも page と同じく md のキャンバスにする
            const hasCanvas = kinds.length > 0 ? kinds.indexOf('canvas') >= 0 : !!nodeCanvasIdOf(node);
            const hasFile = kinds.length > 0 ? kinds.indexOf('file') >= 0 : !!node.filePath;
            // page → canvas → file の順（node 上の並びと同じ。outliner の collectNodeAssets と一致）
            if (hasPage) { entries.push({ nodeId: it.nodeId, kind: 'page' }); }
            if (hasCanvas) { entries.push({ nodeId: it.nodeId, kind: 'canvas' }); }
            if (hasFile) { entries.push({ nodeId: it.nodeId, kind: 'file' }); }
        }
        const touchedNodes: string[] = [];
        const htmlResults: HtmlAssetOutcome[] = [];   // spec 20261119-1746 N8: batch = 1 回の操作。HTML の通知はループの後に 1 回
        const r = await runPlatformBatch(entries, (en) => {
            const node = outData.nodes && outData.nodes[en.nodeId];
            if (!node) { return { ok: false, reason: 'not_found' }; }
            // 値は payload でなく disk の node から読む（webview の pageId / filePath を信じない）
            if (en.kind === 'page') {
                if (!(node.isPage && node.pageId)) { return { ok: false, reason: 'not_found' }; }
                const src = postOutPageLinkToMd(fileManager, sender, outPath, outData, String(node.pageId), node.text, target, sidePanelFilePath, true, htmlResults);
                if (!src) { return { ok: false, reason: 'skipped' }; }
                if (!crossesLinkedfd(fileManager, [src, outPath], target)) {
                    node.isPage = false; node.pageId = null;
                    if (touchedNodes.indexOf(en.nodeId) < 0) { touchedNodes.push(en.nodeId); }
                }
                return true;
            }
            if (en.kind === 'canvas') {
                const cid = nodeCanvasIdOf(node);
                if (!cid) { return { ok: false, reason: 'not_found' }; }
                const src = postOutCanvasLinkToMd(fileManager, sender, outPath, cid, node.text, target, sidePanelFilePath, true);
                if (!src) { return { ok: false, reason: 'skipped' }; }
                if (!crossesLinkedfd(fileManager, [src, outPath], target)) {
                    delete node.canvasId;
                    if (touchedNodes.indexOf(en.nodeId) < 0) { touchedNodes.push(en.nodeId); }
                }
                return true;
            }
            const abs = postOutNodeFileLinkToMd(fileManager, sender, outDir, node, target, sidePanelFilePath, htmlResults);
            if (!abs) { return { ok: false, reason: 'skipped' }; }
            if (!crossesLinkedfd(fileManager, [abs, outPath], target)) {
                node.filePath = null;
                if (touchedNodes.indexOf(en.nodeId) < 0) { touchedNodes.push(en.nodeId); }
            }
            return true;
        }, deps);
        notifyHtmlAssetResults(htmlResults);
        if (touchedNodes.length > 0) {
            for (const id of touchedNodes) { detachOutNodeAssetsOwnership(outData, id); }
            writeOutAndEcho(fileManager, sender, outPath, outData);
        }
        return r;
    } catch (e) {
        console.error('[Notes] attachOutNodeAssetsToMd error:', e);
        return null;
    }
}

/**
 * FR-TF-19 (§4m): md 📎 file リンク → 別の md editor へ添付移動。
 * href を resolveFilesDirForMd(sourceMdPath) 基準 clamp → dest md へ 📎 リンク挿入
 * （cross-note = dest コピー §4l）→ 元 md からアンカー除去（removeFileLink）。元実体は温存。
 * spec 20261119-1746 N12: cross-note の HTML は参照先ごと（containment = 元 md の note、linkedfd の中ならその root）。
 * @param opts.htmlResults batch の受け皿（無ければこの 1 件で知らせる — treeHtmlSink）
 */
export function attachMdFileLinkToMd(
    fileManager: NotesFileManager,
    sender: NotesSender,
    payload: { href: string; sourceMdPath: string },
    sidePanelFilePath?: string | null,
    opts?: { htmlResults?: HtmlAssetOutcome[] }
): boolean {
    const html = treeHtmlSink(opts?.htmlResults);
    try {
        if (!payload || !payload.href || !payload.sourceMdPath) { return false; }
        const target = sidePanelFilePath ? sidePanelFilePath : fileManager.getCurrentFilePath();
        if (!target || !target.endsWith('.md')) { return false; }
        if (path.resolve(payload.sourceMdPath) === path.resolve(target)) { return false; } // self-drop 防御（webview と二重）
        const filesDir = resolveFilesDirForMd(payload.sourceMdPath);
        let decoded: string;
        try { decoded = decodeURIComponent(payload.href); } catch { decoded = payload.href; }
        const abs = path.resolve(path.dirname(payload.sourceMdPath), decoded);
        const rel = path.relative(filesDir, abs);
        if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) { return false; }
        if (!fs.existsSync(abs)) { return false; }
        const title = path.basename(abs);
        // cross-note 判定は source md の note 基準（fileManager は drag 元 note を持つとは限らないため
        // src md の位置から note を導出して比較する）
        const srcMainFolder = path.dirname(filesDir);
        let markdownPath: string;
        if (isCrossNoteDrop(srcMainFolder, target)) {
            const destMainFolder = path.dirname(resolveFilesDirForMd(target));
            const dstName = NotesFileManager.copyTreeFileEntityTo(abs, destMainFolder, { sourceRoots: htmlSourceRootsOf(fileManager, abs), htmlResults: html.items });
            if (!dstName) { return false; }
            const dstAbs = path.join(resolveFilesDirForMd(target), dstName);
            markdownPath = path.relative(path.dirname(target), dstAbs).replace(/\\/g, '/');
        } else {
            markdownPath = path.relative(path.dirname(target), abs).replace(/\\/g, '/');
        }
        const msg: Record<string, unknown> = { type: 'insertFileLink', markdownPath, fileName: title };
        if (sidePanelFilePath) { msg.sidePanelFilePath = sidePanelFilePath; }
        sender.postMessage(msg);
        html.commit();
        // spec linkedfd-copy-only D1/D2: linkedfd と Fractal の境界をまたぐなら元を残す（複製）
        if (crossesLinkedfd(fileManager, [payload.sourceMdPath, abs], target)) { return true; }
        removeMdAnchorAndEcho(payload.sourceMdPath, payload.href, sender, 'file'); // fs 正典 + エコーの 2 段（TASK-03 集約）
        return true;
    } catch (e) {
        console.error('[Notes] attachMdFileLinkToMd error:', e);
        return false;
    }
}

/**
 * FR-TF-19 (§4m): md subpage リンク → 別の md editor へ移動。
 * href を source md 基準で解決 → dest md へ insertSubpageLink（cross-note = dest 隣へ複製 §4l）→
 * 元 md からアンカー除去（removeSubpageLink）。元 md 実体は温存（source orphan 契約）。
 * spec 20261119-1746 N23: subpage の 📎 の HTML は随伴転送（C2 / C3）が参照先ごと運ぶ。
 * @param opts.htmlResults batch の受け皿（無ければこの 1 件で知らせる — treeHtmlSink）
 */
export function linkMdSubpageToMd(
    fileManager: NotesFileManager,
    sender: NotesSender,
    payload: { href: string; sourceMdPath: string; title?: string },
    sidePanelFilePath?: string | null,
    opts?: { htmlResults?: HtmlAssetOutcome[] }
): boolean {
    const html = treeHtmlSink(opts?.htmlResults);
    try {
        if (!payload || !payload.href || !payload.sourceMdPath) { return false; }
        const target = sidePanelFilePath ? sidePanelFilePath : fileManager.getCurrentFilePath();
        if (!target || !target.endsWith('.md')) { return false; }
        if (path.resolve(payload.sourceMdPath) === path.resolve(target)) { return false; }
        // spec 20261208-1235-canvas-as-attachment D8: md のキャンバス（`[[題]](x.canvas)`）も md のサブページと同じ道で動かす
        if (isCanvasLinkUrl(payload.href)) { return linkMdCanvasToMd(fileManager, sender, payload, target, sidePanelFilePath); }
        let decoded: string;
        try { decoded = decodeURIComponent(payload.href); } catch { decoded = payload.href; }
        // subpage md は source md の note 内に限る（note 外への相対 href は拒否）
        const srcMainFolder = path.dirname(resolveFilesDirForMd(payload.sourceMdPath));
        const abs = safeResolveUnderDir(srcMainFolder, path.relative(srcMainFolder, path.resolve(path.dirname(payload.sourceMdPath), decoded)));
        if (!abs || !abs.endsWith('.md') || !fs.existsSync(abs)) { return false; }
        if (path.resolve(abs) === path.resolve(target)) { return false; } // リンク先 = drop 先 md の自己参照防止
        const content = fs.readFileSync(abs, 'utf8');
        const h1 = extractFirstH1(content); // CommonMark 準拠（inline 正規表現は `# C#` を切り捨てる既知バグクラス — extractFirstH1 が正典）
        const title = (h1 || payload.title || path.basename(abs)).trim();
        let markdownPath: string;
        if (isCrossNoteDrop(srcMainFolder, target)) {
            // 随伴転送（FR-ACC-03）
            const r = transferMdWithAssets(abs, transferCoordsForMd(abs, target), undefined, { htmlResults: html.items });
            markdownPath = r.newName;
        } else {
            markdownPath = path.relative(path.dirname(target), abs).replace(/\\/g, '/');
        }
        const msg: Record<string, unknown> = { type: 'insertSubpageLink', markdownPath, title };
        if (sidePanelFilePath) { msg.sidePanelFilePath = sidePanelFilePath; }
        sender.postMessage(msg);
        html.commit();
        // spec linkedfd-copy-only D1/D2: linkedfd と Fractal の境界をまたぐなら元を残す（複製）
        if (crossesLinkedfd(fileManager, [payload.sourceMdPath, abs], target)) { return true; }
        removeMdAnchorAndEcho(payload.sourceMdPath, payload.href, sender, 'subpage'); // fs 正典 + エコーの 2 段（TASK-03 集約）
        return true;
    } catch (e) {
        console.error('[Notes] linkMdSubpageToMd error:', e);
        return false;
    }
}

export function treeFileAttachToMdEditor(
    fileManager: NotesFileManager,
    sender: NotesSender,
    id: string,
    sidePanelFilePath?: string | null,
    // W10: ツリーの cmd+c（複製）で別の note の md へ貼るとき。正典が実体を複製するので台帳の項目を残す
    keepSource?: boolean,
    // spec 20261119-1746 N13: batch の受け皿（無ければこの 1 件で知らせる — provider の batch も 1 回にまとまる）
    opts?: { htmlResults?: HtmlAssetOutcome[] }
): boolean {
    // 🔴 成否を返す（TASK-38 = NFR-MSEL-03）: batch から呼ばれた時に失敗を集計へ届けるため。
    const html = treeHtmlSink(opts?.htmlResults);
    try {
        const safeName = ensureSafeTreeFileName(fileManager, id);
        if (!safeName) { return false; }
        const fileAbs = fileManager.getTreeFilePath(id);
        if (!fileAbs || !fs.existsSync(fileAbs)) { return false; }
        const target = sidePanelFilePath ? sidePanelFilePath : fileManager.getCurrentFilePath();
        if (!target) { return false; }
        const item: any = fileManager.getStructure().items[id];
        const title = String((item && item.title) || safeName);
        // FR-TF-18: cross-note は dest note へ実体コピー（元実体は温存 = source orphan 契約）。
        // spec 20261119-1746 N13: HTML は参照先ごと dest md の添付先へ
        const markdownPath = resolveAttachTargetPath(fileManager, fileAbs, target, html.items);
        if (markdownPath === null) { return false; } // コピー失敗 — 台帳を触らず中断
        const msg: Record<string, unknown> = { type: 'insertFileLink', markdownPath, fileName: title };
        if (sidePanelFilePath) { msg.sidePanelFilePath = sidePanelFilePath; }
        sender.postMessage(msg);
        html.commit();
        // spec linkedfd-copy-only D1/D2: linkedfd と Fractal の境界をまたぐなら元を残す（複製）
        if (keepSource || crossesLinkedfd(fileManager, [fileAbs], target)) { return true; }
        fileManager.unregisterTreeFileFromStructureOnly(id);
        sendFileListWithStructure(fileManager, sender);
        return true;
    } catch (e) {
        console.error('[Notes] treeFileAttachToMdEditor error:', e);
        return false;
    }
}

// FR-TF-14: insertNodeAtDropPosition（.out へ drop 位置で node 挿入）は notes-ops-core へ移した（上で re-export）。

/**
 * FR-TF-05a (§4d): tree file を outliner の node 位置に D&D。
 * getTreeFilePath → outDir 相対化 → dropFilesResult 互換 shape を単一 postback（既存 file kind 処理が node 化）。
 * 挿入位置は webview が解決した targetNodeId/position をそのまま返す。tree エントリ除去（実体不動）。
 */
export function treeFileImportAtPosition(
    fileManager: NotesFileManager,
    sender: NotesSender,
    id: string,
    outFileId: string,
    targetNodeId: string | null,
    position: string | null
): boolean {
    // 🔴 成否を返す（TASK-38 = NFR-MSEL-03）: batch から呼ばれた時に失敗を集計へ届けるため。
    try {
        const item: any = fileManager.getStructure().items[id];
        if (!item || item.type !== 'file' || item.ext !== 'file') { return false; }
        const title = String(item.title || item.filename || 'file');
        const fileAbs = fileManager.getTreeFilePath(id);
        if (!fileAbs || !fs.existsSync(fileAbs)) { return false; }
        const outPath = resolveOutPathRef(fileManager, outFileId);
        const baseDir = outPath ? path.dirname(outPath) : fileManager.getMainFolderPath();
        const relPath = path.relative(baseDir, fileAbs).replace(/\\/g, '/');
        sender.postMessage({
            type: 'dropFilesResult',
            results: [{ kind: 'file', ok: true, title, filePath: relPath }],
            targetNodeId: targetNodeId ?? null,
            position: position ?? null,
        });
        fileManager.unregisterTreeFileFromStructureOnly(id);
        sendFileListWithStructure(fileManager, sender);
        return true;
    } catch (e) {
        console.error('[Notes] treeFileImportAtPosition error:', e);
        return false;
    }
}

/**
 * FR-TF-20 (§4n): md 📎 file リンク → outliner の drop 位置に file 添付 node として取込。
 * href を source md 基準 clamp → cross-note なら dest note（.out の note = fileManager）の files/ へコピー（§4l）→
 * dropFilesResult 互換 postback（webview 既存処理が node 化）→ 元 md からアンカー除去。元実体温存。
 */
/**
 * md 📎 file リンク（href / sourceMdPath）→ この note 内の実体 abs を解決する（FR-TF-20 の共通部）。
 * source md の files/ 配下に限る（clamp）。cross-note なら dest note の files/ へコピーして dest 側 abs を返す。
 * spec 20261119-1746 N10 / N11 / N12: cross-note の HTML は参照先ごと note の images/ files/ へ（containment = 元 md の
 * note、linkedfd の中ならその root）。結果は htmlResults に積む（渡されなければこの 1 件で知らせる）。
 */
export function resolveMdFileLinkEntityForNote(
    fileManager: NotesFileManager,
    payload: { href: string; sourceMdPath: string },
    htmlResults?: HtmlAssetOutcome[]
): string | null {
    if (!payload || !payload.href || !payload.sourceMdPath) { return null; }
    const filesDir = resolveFilesDirForMd(payload.sourceMdPath);
    let decoded: string;
    try { decoded = decodeURIComponent(payload.href); } catch { decoded = payload.href; }
    const abs = path.resolve(path.dirname(payload.sourceMdPath), decoded);
    const rel = path.relative(filesDir, abs);
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) { return null; }
    if (!fs.existsSync(abs)) { return null; }
    const srcMainFolder = path.dirname(filesDir);
    // cross-note（drop 先 .out / md の note ≠ src md の note）なら dest note の files/ へコピー
    if (isCrossNoteDrop(srcMainFolder, path.join(fileManager.getMainFolderPath(), '__dest__.md'))) {
        const html = treeHtmlSink(htmlResults);
        const dstName = NotesFileManager.copyTreeFileEntityTo(abs, fileManager.getMainFolderPath(), { sourceRoots: htmlSourceRootsOf(fileManager, abs), htmlResults: html.items });
        if (!dstName) { return null; }
        html.commit();
        return path.join(fileManager.getMdFilesDirPath(), dstName);
    }
    return abs;
}

export function importMdFileLinkIntoOut(
    fileManager: NotesFileManager,
    sender: NotesSender,
    payload: { href: string; sourceMdPath: string },
    outFileId: string,
    targetNodeId: string | null,
    position: string | null,
    // spec 20261119-1746 N10: batch の受け皿（無ければこの 1 件で知らせる）
    opts?: { htmlResults?: HtmlAssetOutcome[] }
): boolean {
    try {
        const entityAbs = resolveMdFileLinkEntityForNote(fileManager, payload, opts?.htmlResults);
        if (!entityAbs) { return false; }
        const outPath = resolveOutPathRef(fileManager, outFileId);
        const baseDir = outPath ? path.dirname(outPath) : fileManager.getMainFolderPath();
        const relPath = path.relative(baseDir, entityAbs).replace(/\\/g, '/');
        sender.postMessage({
            type: 'dropFilesResult',
            results: [{ kind: 'file', ok: true, title: path.basename(entityAbs), filePath: relPath }],
            targetNodeId: targetNodeId ?? null,
            position: position ?? null,
        });
        // spec linkedfd-copy-only D1/D2: linkedfd と Fractal の境界をまたぐなら元を残す（複製）
        if (crossesLinkedfd(fileManager, [payload.sourceMdPath], outPath || fileManager.getMainFolderPath())) { return true; }
        removeMdAnchorAndEcho(payload.sourceMdPath, payload.href, sender, 'file'); // fs 正典 + エコーの 2 段（TASK-03 集約）
        return true;
    } catch (e) {
        console.error('[Notes] importMdFileLinkIntoOut error:', e);
        return false;
    }
}

/**
 * FR-TF-20 (§4n): md subpage リンク → outliner の drop 位置に page node として取込。
 * 取込は既存 notesImportMdIntoOut と同じ「md → page node」だが、対象 md は tree item でなく
 * source md からの相対 href で解決する。同一 note = md をそのまま page 化（コピーなし・md は
 * mainFolder 直下 flat 前提）/ cross-note = dest note へ複製してから page 化。元 md からアンカー除去。
 */
export function importMdSubpageIntoOut(
    fileManager: NotesFileManager,
    sender: NotesSender,
    payload: { href: string; sourceMdPath: string; title?: string },
    outFileId: string,
    targetNodeId: string | null,
    position: string | null,
    // W3: 複数リンクの batch（importMdLinksIntoOutBatch）用。true なら .out を直書きせず
    // dropFilesResult（kind 'md'）を post する。📎 側（importMdFileLinkIntoOut）と同じ受け口にそろえ、
    // batch が 1 本の dropFilesResult にまとめて選択順に並べられるようにする（.out 直書き + updateData と
    // webview の dropFilesResult が混ざると、後の updateData が webview 側で入れた node を上書きする）
    // spec 20261119-1746 N23: htmlResults = md の 📎 の HTML を運んだ結果の受け皿（無ければこの 1 件で知らせる）
    opts?: { asDropResult?: boolean; htmlResults?: HtmlAssetOutcome[] }
): boolean {
    const html = treeHtmlSink(opts?.htmlResults);
    try {
        if (!payload || !payload.href || !payload.sourceMdPath) { return false; }
        // spec 20261208-1235-canvas-as-attachment D8: md のキャンバス → キャンバスのノード（md のサブページ → page node と同じ道）
        if (isCanvasLinkUrl(payload.href)) {
            return importMdCanvasIntoOut(fileManager, sender, payload, outFileId, targetNodeId, position, !!(opts && opts.asDropResult));
        }
        let decoded: string;
        try { decoded = decodeURIComponent(payload.href); } catch { decoded = payload.href; }
        const srcMainFolder = path.dirname(resolveFilesDirForMd(payload.sourceMdPath));
        const abs = safeResolveUnderDir(srcMainFolder, path.relative(srcMainFolder, path.resolve(path.dirname(payload.sourceMdPath), decoded)));
        if (!abs || !abs.endsWith('.md') || !fs.existsSync(abs)) { return false; }
        const outPath = resolveOutPathRef(fileManager, outFileId);
        if (!outPath) { return false; }
        const content = fs.readFileSync(abs, 'utf8');
        const h1 = extractFirstH1(content); // CommonMark 準拠（inline 正規表現は `# C#` を切り捨てる既知バグクラス — extractFirstH1 が正典）
        const title = (h1 || payload.title || path.basename(abs, '.md')).trim();
        // page md を dest note に確定（同一 note = 既存 md をそのまま / cross-note = 複製）
        let pageMdAbs = abs;
        if (isCrossNoteDrop(srcMainFolder, outPath)) {
            // 随伴転送（FR-ACC-03 — dest note フラット座標。throw は外側 catch = 従来の診断ログ経路）
            const r = transferMdWithAssets(abs, makeTransferCoords(mdCoords(abs), noteCoords(fileManager.getMainFolderPath())), undefined, { htmlResults: html.items });
            pageMdAbs = r.destMdPath;
            html.commit();
        }
        const pageId = path.basename(pageMdAbs, '.md');
        if (opts && opts.asDropResult) {
            sender.postMessage({
                type: 'dropFilesResult',
                results: [{ kind: 'md', ok: true, title, pageId }],
                targetNodeId: targetNodeId ?? null,
                position: position ?? null,
            });
        } else {
            // .out へ page node 挿入（insertNodeAtDropPosition seam = FR-TF-14 と同じ）。CAA-AC-4 flush: 保存待ちの .out を先に disk へ
            const outData = readOutForRewrite(fileManager, outPath);
            const newNodeId = `node-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
            outData.nodes = outData.nodes || {};
            outData.nodes[newNodeId] = {
                id: newNodeId, parentId: null, children: [], text: title, tags: [],
                isPage: true, pageId, collapsed: false, checked: null, subtext: '', images: [], filePath: null,
            };
            insertNodeAtDropPosition(outData, newNodeId, targetNodeId, position);
            fs.writeFileSync(outPath, JSON.stringify(outData, null, 2), 'utf8');
            if (fileManager.getCurrentFilePath() === outPath) {
                fileManager.openFile(outPath);
                sender.postMessage({ type: 'updateData', kind: 'out', data: outData, fileChangeId: fileManager.getFileChangeId(), outFileKey: outPath });
            }
        }
        // spec linkedfd-copy-only D1/D2: linkedfd と Fractal の境界をまたぐなら元を残す（複製）
        if (crossesLinkedfd(fileManager, [payload.sourceMdPath, abs], outPath)) { return true; }
        removeMdAnchorAndEcho(payload.sourceMdPath, payload.href, sender, 'subpage'); // fs 正典 + エコーの 2 段（TASK-03 集約）
        return true;
    } catch (e) {
        console.error('[Notes] importMdSubpageIntoOut error:', e);
        return false;
    }
}

/**
 * .out node の file 所有解除（sprint 20260819-210558 TASK-04 — 字面重複 2 サイトの集約）。
 * 子なし node = node ごと削除（rootIds / 親 children からも除去 — 「添付が外れたファイル名テキスト
 * node」の残留防止 = FR-TF-05b 改訂 2026-08-10）/ 子あり node = filePath null 化のみ（子の喪失防止）。
 * fs 書込は呼び出し側の責務（データ変異のみ — unit 直駆動可能な pure 関数）。
 */
/**
 * 2026-09-04（rc.7 手動テスト (3)）: md editor の 📎 file リンク → note tree の `.out` item（**開いていなくてよい**）。
 * `importMdFileLinkIntoOut` は開いている outliner へ `dropFilesResult` を post する経路なので、ここでは
 * `.out` JSON に file node を root 先頭へ直接書く（`treeFileImportIntoOut` と同じ契約）。元 md からリンクを除去。
 */
export function importMdFileLinkIntoOutFile(
    fileManager: NotesFileManager,
    sender: NotesSender,
    payload: { href: string; sourceMdPath: string },
    outFileId: string,
    // spec 20261119-1746 N10: batch の受け皿（無ければこの 1 件で知らせる）
    opts?: { htmlResults?: HtmlAssetOutcome[] }
): boolean {
    try {
        const entityAbs = resolveMdFileLinkEntityForNote(fileManager, payload, opts?.htmlResults);
        if (!entityAbs) { return false; }
        const outPath = resolveOutPathRef(fileManager, outFileId);
        if (!outPath) { return false; }
        const relPath = path.relative(path.dirname(outPath), entityAbs).replace(/\\/g, '/');
        const outData = readOutForRewrite(fileManager, outPath);   // CAA-AC-4 flush: 保存待ちの .out を先に disk へ
        outData.nodes = outData.nodes || {};
        outData.rootIds = outData.rootIds || [];
        const newNodeId = 'n' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
        outData.nodes[newNodeId] = {
            id: newNodeId, parentId: null, children: [], text: path.basename(entityAbs), tags: [],
            isPage: false, pageId: null, collapsed: false, checked: null, subtext: '', images: [], filePath: relPath,
        };
        outData.rootIds.unshift(newNodeId);
        fs.writeFileSync(outPath, JSON.stringify(outData, null, 2), 'utf8');
        if (fileManager.getCurrentFilePath() === outPath) {
            fileManager.openFile(outPath);
            sender.postMessage({ type: 'updateData', kind: 'out', data: outData, fileChangeId: fileManager.getFileChangeId(), outFileKey: outPath });
        }
        // spec linkedfd-copy-only D1/D2: linkedfd と Fractal の境界をまたぐなら元を残す（複製）
        if (crossesLinkedfd(fileManager, [payload.sourceMdPath], outPath)) { return true; }
        removeMdAnchorAndEcho(payload.sourceMdPath, payload.href, sender, 'file');
        return true;
    } catch (e) {
        console.error('[Notes] importMdFileLinkIntoOutFile error:', e);
        return false;
    }
}

/**
 * 2026-09-04（rc.7 手動テスト (3)）: md editor の subpage / 📎 リンク → note tree の md item（**開いていなくてよい**）。
 * 対象 md 末尾へリンク行を追記（disk 直書き = FR-TF-04 契約）し、元 md からリンクを除去（移動意味論）。
 * 自分自身（source === target / リンク先 === target）は no-op。
 * spec 20261119-1746 N12: cross-note の 📎 の HTML（と subpage の 📎 の HTML）は参照先ごと運ぶ。
 * @param opts.htmlResults batch の受け皿（無ければこの 1 件で知らせる）
 */
export function linkMdLinkIntoMdItem(
    fileManager: NotesFileManager,
    sender: NotesSender,
    payload: { href: string; sourceMdPath: string; title?: string },
    kind: 'subpage' | 'file',
    targetMdId: string,
    opts?: { htmlResults?: HtmlAssetOutcome[] }
): boolean {
    const html = treeHtmlSink(opts?.htmlResults);
    try {
        if (!payload || !payload.href || !payload.sourceMdPath) { return false; }
        const dstMd = fileManager.getFilePathById(targetMdId);
        if (!dstMd || !dstMd.endsWith('.md') || !fs.existsSync(dstMd)) { return false; }
        if (path.resolve(dstMd) === path.resolve(payload.sourceMdPath)) { return false; }
        // spec 20261208-1235-canvas-as-attachment D8: md のキャンバスもサブページと同じ道（対象 md の末尾へ・元のリンクを外す）
        if (kind === 'subpage' && isCanvasLinkUrl(payload.href)) { return linkMdCanvasIntoMdItem(fileManager, sender, payload, dstMd); }
        let line: string;
        if (kind === 'subpage') {
            let decoded: string;
            try { decoded = decodeURIComponent(payload.href); } catch { decoded = payload.href; }
            const srcMainFolder = path.dirname(resolveFilesDirForMd(payload.sourceMdPath));
            const abs = safeResolveUnderDir(srcMainFolder, path.relative(srcMainFolder, path.resolve(path.dirname(payload.sourceMdPath), decoded)));
            if (!abs || !abs.endsWith('.md') || !fs.existsSync(abs)) { return false; }
            if (path.resolve(abs) === path.resolve(dstMd)) { return false; }
            let pageAbs = abs;
            if (isCrossNoteDrop(srcMainFolder, dstMd)) {
                const r = transferMdWithAssets(abs, transferCoordsForMd(abs, dstMd), undefined, { htmlResults: html.items });
                pageAbs = path.join(path.dirname(dstMd), r.newName);
            }
            const title = resolveSubpageTitle(fs.readFileSync(pageAbs, 'utf8'), path.basename(pageAbs));
            line = `[[${title}]](${path.relative(path.dirname(dstMd), pageAbs).replace(/\\/g, '/')})`;
        } else {
            const entityAbs = resolveMdFileLinkEntityForNote(fileManager, payload, html.items);
            if (!entityAbs) { return false; }
            line = buildFileLinkMarkdown(path.basename(entityAbs), path.relative(path.dirname(dstMd), entityAbs).replace(/\\/g, '/'));
        }
        appendLineToMd(dstMd, line);
        html.commit();
        // spec linkedfd-copy-only D1/D2: linkedfd と Fractal の境界をまたぐなら元を残す（複製）
        if (crossesLinkedfd(fileManager, [payload.sourceMdPath], dstMd)) { return true; }
        removeMdAnchorAndEcho(payload.sourceMdPath, payload.href, sender, kind);
        return true;
    } catch (e) {
        console.error('[Notes] linkMdLinkIntoMdItem error:', e);
        return false;
    }
}

// ─────────────────────────────────────────────────────────────────────────────
// spec 20261208-1235-canvas-as-attachment: キャンバスを md のサブページ・ノードのページと同じ道で作る・開く・動かす（D6 / D7 / D8）
//
// 決まり（md のサブページ・ノードのページの道と同じ規則 — 「参照」の表）:
//   - 同じ note の中・linkedfd の境界をまたがない = 移動（キャンバスのファイルはそのまま。ツリーの項目・md のリンク・ノードの欄を付け替える）
//   - 別の note = 写す（D3: 画像・ファイルも。複製 = 新しい id / 移動 = 移動先で空いていれば同じ id）。元はそのまま（Clean Unused Files が回収）
//   - linkedfd の境界をまたぐ = 複製（元を消さない — L-20261027-linkedfd-dnd-deleted-source）
//   - 値は webview の payload でなく disk（.out のノード・md の本文・台帳）から読む
// ─────────────────────────────────────────────────────────────────────────────

/** 2 つのフォルダが同じか（字面が違っても実体が同じなら同じ） */
function sameDirAbs(a: string, b: string): boolean {
    if (path.resolve(a) === path.resolve(b)) { return true; }
    try { return fs.realpathSync.native(a) === fs.realpathSync.native(b); } catch { return false; }
}

/** 普通のファイルか */
function isPlainFile(p: string | null | undefined): p is string {
    try { return !!p && fs.statSync(p).isFile(); } catch { return false; }
}

/**
 * md（targetMd）に置くキャンバスを決める。キャンバス（srcAbs — srcNoteDir の直下）が md の note にあり、linkedfd の境界もまたがなければ
 * そのまま（inPlace）。ほかは md の note の直下へ写す（mode 'copy' = 新しい id / 'move' = 空いていれば同じ id。linkedfd をまたぐときは
 * いつも複製）。写せなければ null
 */
function placeCanvasForMd(
    fileManager: NotesFileManager,
    srcAbs: string,
    srcNoteDir: string,
    targetMd: string,
    mode: 'copy' | 'move',
    boundarySrcs: Array<string | null | undefined>,
): { abs: string; inPlace: boolean; crossBoundary: boolean } | null {
    const dstNote = canvasNoteDirForMd(targetMd, fileManager.getMainFolderPath());
    const crossBoundary = crossesLinkedfd(fileManager, boundarySrcs, targetMd);
    if (sameDirAbs(dstNote, srcNoteDir) && !crossBoundary) { return { abs: srcAbs, inPlace: true, crossBoundary }; }
    const r = copyCanvasAsAttachment(srcAbs, dstNote, { keepId: mode === 'move' && !crossBoundary, srcNoteDir });
    return r ? { abs: r.abs, inPlace: false, crossBoundary } : null;
}

/** insertSubpageLink（md のサブページのリンクを入れる指示 — webview の受け口は同じ）のキャンバス版 */
function postCanvasSubpageLink(sender: NotesSender, targetMd: string, canvasAbs: string, title: string, sidePanelFilePath: string | null | undefined, asBlock?: boolean): void {
    const msg: Record<string, unknown> = {
        type: 'insertSubpageLink',
        markdownPath: relCanvasUrl(path.dirname(targetMd), canvasAbs),
        title: canvasSubpageLabel(title),
        // webview への合図: md の中でキャンバスの絵を出す（markdownPath の .canvas でも分かる）
        canvas: true,
    };
    if (sidePanelFilePath) { msg.sidePanelFilePath = sidePanelFilePath; }
    if (asBlock) { msg.asBlock = true; }
    sender.postMessage(msg);
}

/**
 * D6: ノードの「キャンバスにする」・`@canvas` — webview がノードに書いた canvasId のキャンバスを .out の note の直下に作る
 * （makePage → createPageMdFile と同じ順）。id は新しく作る形でまだ無いものだけ
 */
export function createCanvasForNode(fileManager: NotesFileManager, canvasId: unknown, title: unknown): { id: string; filePath: string } | null {
    if (!isNewCanvasId(canvasId)) { return null; }
    const cur = fileManager.getCurrentFilePath();
    const outDir = cur && cur.endsWith('.out') ? path.dirname(cur) : fileManager.getMainFolderPath();
    const t = String(title || '').split('\n')[0].trim() || 'Untitled';
    if (sameDirAbs(outDir, fileManager.getMainFolderPath())) { return fileManager.createAttachedCanvasFile(t, canvasId); }
    const r = createAttachedCanvasFileAt(outDir, t, canvasId);
    return r ? { id: r.id, filePath: r.abs } : null;
}

/** 開くキャンバス（D7）: 絶対パスと、どの note のものか（この note / 登録した別の note / どこでもない） */
export interface CanvasOpenTarget {
    abs: string;
    canvasId: string;
    /** 'this' = この note の直下 / 'other' = 登録した別の note の直下（その note の画面で開く） / 'outside' = note の外 */
    where: 'this' | 'other' | 'outside';
    noteFolder: string | null;
}

/**
 * D7: 開くキャンバスを決める（md の中のキャンバス — fromPath = md・href / ノードのキャンバス — canvasId・.out の dir）。
 * 外から来る値（href・canvasId）は note の直下に収める。無い・形が違うものは null。
 * href が In-App のキャンバスのリンク（fractal://note/{folder}/canvas/{id} — 正典 parseFractalLink。2026-12-13 レビュー: md の In-App のキャンバスの
 * リンクの新しいタブ）なら fromPath は使わない。note は fractal.navigateInAppLink と同じ決め方（folders の最初の同じ名前のフォルダ）で、この note なら
 * その直下のキャンバス（getCanvasFilePath — 直下に収める・実体のあるものだけ）/ ほかの note なら 'other'（その note の画面で開く — 今までどおり navigate）
 */
export function resolveCanvasOpenTarget(
    fileManager: NotesFileManager,
    folders: string[],
    msg: { fromPath?: unknown; href?: unknown; canvasId?: unknown; outFileKey?: unknown },
): CanvasOpenTarget | null {
    const main = path.resolve(fileManager.getMainFolderPath());
    let abs: string | null = null;
    if (typeof msg.href === 'string' && /^fractal:\/\//i.test(msg.href)) {
        let parsed: { noteFolderName?: string; canvasId?: string } | null = null;
        try { parsed = InAppLinkCjs.parseFractalLink(msg.href); } catch { parsed = null; }
        if (!parsed || !isCanvasIdSegment(parsed.canvasId) || typeof parsed.noteFolderName !== 'string') { return null; }
        const name = parsed.noteFolderName;
        const folder = folders.find((f) => path.basename(path.resolve(f)) === name) || (path.basename(main) === name ? main : null);
        if (!folder) { return null; }
        if (sameDirAbs(folder, main)) {
            const p = fileManager.getCanvasFilePath(parsed.canvasId);
            if (!p || !isPlainFile(p) || !fileManager.isNoteCanvasPath(p)) { return null; }
            return { abs: p, canvasId: parsed.canvasId, where: 'this', noteFolder: main };
        }
        return { abs: path.join(path.resolve(folder), `${parsed.canvasId}.canvas`), canvasId: parsed.canvasId, where: 'other', noteFolder: path.resolve(folder) };
    }
    if (typeof msg.href === 'string' && msg.href && typeof msg.fromPath === 'string' && msg.fromPath) {
        abs = resolveCanvasLinkFromMd(msg.fromPath, msg.href, canvasNoteDirForMd(msg.fromPath, main));
    } else if (isCanvasIdSegment(msg.canvasId)) {
        // ノードのキャンバスは .out の dir の直下（開いている .out — webview の言うパスは使わない）
        const cur = fileManager.getCurrentFilePath();
        const outDir = cur && cur.endsWith('.out') ? path.dirname(path.resolve(cur)) : main;
        const p = path.join(outDir, `${msg.canvasId}.canvas`);
        abs = isPlainFile(p) ? p : null;
    }
    if (!abs || !isPlainFile(abs)) { return null; }
    const dir = path.dirname(path.resolve(abs));
    const canvasId = path.basename(abs).replace(/\.canvas$/i, '');
    if (sameDirAbs(dir, main) && fileManager.isNoteCanvasPath(path.join(main, path.basename(abs)))) {
        return { abs: path.join(main, path.basename(abs)), canvasId, where: 'this', noteFolder: main };
    }
    const other = folders.find((f) => sameDirAbs(f, dir));
    if (other) { return { abs, canvasId, where: 'other', noteFolder: path.resolve(other) }; }
    return { abs, canvasId, where: 'outside', noteFolder: null };
}

/**
 * D7: キャンバスを開く。この note のもの: 今のタブ（webview の notesNavigateInAppLink → タブの openFile — 戻るで元の md・outliner へ）/
 * 新しいタブ（openInWebviewTab kind 'canvas'）。登録した別の note のもの: その note の画面で開く（In-App リンク — この画面では
 * 保存できない）。note の外: VS Code の canvas のエディタ（openFileInEditor）
 */
export function openCanvasTarget(
    fileManager: NotesFileManager,
    sender: NotesSender,
    platform: NotesPlatformActions,
    target: CanvasOpenTarget,
    newTab: boolean,
): void {
    if (target.where === 'this') {
        fileManager.flushSave();
        if (newTab) {
            if (!platform.openFileInWebviewTab || platform.openFileInWebviewTab(target.abs) === false) {
                sender.postMessage({ type: 'openInWebviewTab', filePath: target.abs, kind: 'canvas' });
            }
        } else {
            sender.postMessage({ type: 'notesNavigateInAppLink', mdFilePath: target.abs });
        }
        return;
    }
    if (target.where === 'other' && target.noteFolder) {
        platform.navigateInAppLink?.(InAppLinkCjs.buildCanvasLink(path.basename(target.noteFolder), target.canvasId));
        return;
    }
    platform.openFileInEditor(target.abs);
}

/**
 * D8: ツリーのキャンバス 1 件 → 開いている md editor（main / sidepanel）。treeMdItemToMdEditor と同じ受け口（insertSubpageLink）。
 * 同じ note = その md のキャンバスにしてツリーから外す（移動）/ 別の note・linkedfd = 新しい id で写して入れ、ツリーは残す（D8）。
 * keepSource = ツリーの cmd+c（複製したものを渡す側が決める）。asBlock = 複数件（1 行 1 リンク）
 */
export function treeCanvasItemToMdEditor(
    fileManager: NotesFileManager,
    sender: NotesSender,
    canvasItemId: string,
    targetMdPath: string,
    keepSource?: boolean,
    asBlock?: boolean,
): boolean | { ok: false; reason: string } {
    const item: any = fileManager.getStructure().items[canvasItemId];
    if (!item || item.type !== 'file' || item.ext !== 'canvas') { return { ok: false, reason: 'not_found' }; }
    const srcAbs = fileManager.getCanvasFilePath(canvasItemId);
    if (!isPlainFile(srcAbs)) { return { ok: false, reason: 'not_found' }; }
    if (!targetMdPath || !/\.(md|markdown)$/i.test(targetMdPath)) { return false; }
    try {
        const placed = placeCanvasForMd(fileManager, srcAbs, fileManager.getMainFolderPath(), targetMdPath, 'copy', [srcAbs]);
        if (!placed) { return { ok: false, reason: 'transfer_failed' }; }
        postCanvasSubpageLink(sender, targetMdPath, placed.abs, String(item.title || readCanvasTitle(srcAbs) || ''), targetMdPath, asBlock);
        // 同じ note: ツリーから外す（md のキャンバスになる — ファイルはそのまま）。別の note・linkedfd: 写したのでツリーは残す
        if (placed.inPlace && !keepSource) {
            fileManager.unregisterCanvasFromStructureOnly(canvasItemId);
            sendFileListWithStructure(fileManager, sender);
        }
        return true;
    } catch (e) {
        console.error('[Notes] treeCanvasItemToMdEditor error:', e);
        return false;
    }
}

/**
 * D8: ツリーのキャンバス → ツリーの md 行（中央帯）。対象 md の末尾に `[[題]](rel)` を書き足し（disk 直書き — treeMdLinkIntoMd と同じ）、
 * ツリーから外す（同じ note の中の移動）
 */
export function treeCanvasLinkIntoMd(fileManager: NotesFileManager, sender: NotesSender, canvasItemId: string, targetMdId: string): boolean {
    try {
        const item: any = fileManager.getStructure().items[canvasItemId];
        if (!item || item.type !== 'file' || item.ext !== 'canvas') { return false; }
        const srcAbs = fileManager.getCanvasFilePath(canvasItemId);
        const dstMd = fileManager.getFilePathById(targetMdId);
        if (!isPlainFile(srcAbs) || !dstMd || !dstMd.endsWith('.md') || !isPlainFile(dstMd)) { return false; }
        const title = String(item.title || readCanvasTitle(srcAbs) || '');
        appendLineToMd(dstMd, buildCanvasSubpageLink(title, relCanvasUrl(path.dirname(dstMd), srcAbs)));
        fileManager.unregisterCanvasFromStructureOnly(canvasItemId);
        sendFileListWithStructure(fileManager, sender);
        return true;
    } catch (e) {
        console.error('[Notes] treeCanvasLinkIntoMd error:', e);
        return false;
    }
}

/**
 * D8: ツリーのキャンバス → outliner の drop 位置 / ツリーの .out 行（位置なし = root 先頭）。正典 importCanvasItemIntoOutCore
 * （同じ note = ノードのキャンバスにしてツリーから外す — 移動）。開いている .out なら updateData（md → page node と同じ — notesImportMdIntoOut）
 */
export function treeCanvasImportIntoOut(
    fileManager: NotesFileManager,
    sender: NotesSender,
    canvasItemId: string,
    targetOutId: string,
    targetNodeId?: string | null,
    position?: string | null,
): boolean {
    try {
        const r = importCanvasItemIntoOutCore(fileManager, canvasItemId, targetOutId, targetNodeId ?? null, position ?? null);
        if (!r) { return false; }
        if (fileManager.getCurrentFilePath() === r.outFilePath) {
            fileManager.openFile(r.outFilePath);
            sender.postMessage({ type: 'updateData', kind: 'out', data: r.outData, fileChangeId: fileManager.getFileChangeId(), outFileKey: r.outFilePath });
        }
        sendFileListWithStructure(fileManager, sender);
        return true;
    } catch (e) {
        console.error('[Notes] treeCanvasImportIntoOut error:', e);
        return false;
    }
}

/**
 * D8: ノードのキャンバス 1 件 → md editor へ `[[題]](rel)` の挿入指示（postOutPageLinkToMd のキャンバス版。.out は触らない）。
 * 同じ note = そのキャンバスを指す / 別の note = 写す（移動 — 空いていれば同じ id）/ linkedfd = 複製。
 * 開いている md 自身は除く必要が無い（キャンバスは md ではない）
 * @returns 元のキャンバスの絶対パス（境界の判定に使う）/ null = 無い・写せない
 */
function postOutCanvasLinkToMd(
    fileManager: NotesFileManager,
    sender: NotesSender,
    outPath: string,
    canvasId: string,
    titleHint: unknown,
    target: string,
    sidePanelFilePath: string | null | undefined,
    asBlock: boolean,
): string | null {
    const outDir = path.dirname(path.resolve(outPath));
    const srcAbs = path.join(outDir, `${canvasId}.canvas`);
    if (!isCanvasIdSegment(canvasId) || !isPlainFile(srcAbs)) { return null; }
    const placed = placeCanvasForMd(fileManager, srcAbs, outDir, target, 'move', [srcAbs, outPath]);
    if (!placed) { return null; }
    const title = readCanvasTitle(srcAbs) || String(titleHint || '').split('\n')[0];
    postCanvasSubpageLink(sender, target, placed.abs, title, sidePanelFilePath, asBlock);
    return srcAbs;
}

/**
 * D8: outliner のキャンバスのノード → md editor（main / sidepanel）。importOutPageNodeToMd と同じ: md へリンクを入れ、元のノードからは
 * キャンバスを外す（canvasId と文字を外す — ノード・子は残す）。linkedfd の境界をまたぐなら元を残す（複製）
 */
export function importOutCanvasNodeToMd(
    fileManager: NotesFileManager,
    sender: NotesSender,
    payload: { outFileKey: string; nodeId: string; canvasId?: string; title?: string },
    sidePanelFilePath?: string | null,
): boolean {
    try {
        if (!payload || !payload.outFileKey || !payload.nodeId) { return false; }
        const target = sidePanelFilePath ? sidePanelFilePath : fileManager.getCurrentFilePath();
        if (!target || !target.endsWith('.md')) { return false; }
        const outPath = resolveOutPathRef(fileManager, payload.outFileKey);
        if (!outPath) { return false; }
        const outData = readOutForRewrite(fileManager, outPath);   // CAA-AC-4 flush: 保存待ちの .out を先に disk へ
        const node = outData.nodes && outData.nodes[payload.nodeId];
        const cid = nodeCanvasIdOf(node);   // disk の node から（webview の canvasId を信じない）
        if (!cid) { return false; }
        const src = postOutCanvasLinkToMd(fileManager, sender, outPath, cid, node.text, target, sidePanelFilePath, false);
        if (!src) { return false; }
        if (!crossesLinkedfd(fileManager, [src, outPath], target)) {
            delete node.canvasId;
            node.text = '';
            writeOutAndEcho(fileManager, sender, outPath, outData);
        }
        return true;
    } catch (e) {
        console.error('[Notes] importOutCanvasNodeToMd error:', e);
        return false;
    }
}

/**
 * D8: outliner のキャンバスのノード → ツリー（root / フォルダ / 行の前後）。正典 importOutCanvasNodeAsTreeItemCore（page node → md item の
 * notesImportOutPageNodeAsMd と同じ: 同じ note = そのままツリーの項目に・元のノードの canvasId と文字を外す）
 */
export function importOutCanvasNodeToTree(
    fileManager: NotesFileManager,
    sender: NotesSender,
    payload: { outFileKey: string; nodeId: string; canvasId?: string; title?: string },
    parentId: string | null,
    index: number,
): boolean {
    try {
        const outPath = payload && payload.outFileKey ? resolveOutPathRef(fileManager, payload.outFileKey) : null;
        if (!outPath) { return false; }
        const r = importOutCanvasNodeAsTreeItemCore(fileManager, { ...payload, outFileKey: outPath }, parentId, index, { clearSourceNode: true });
        if (!r) { return false; }
        if (r.clearedOutData && fileManager.getCurrentFilePath() === outPath) {
            fileManager.openFile(outPath);
            sender.postMessage({ type: 'updateData', kind: 'out', data: r.clearedOutData, fileChangeId: fileManager.getFileChangeId(), outFileKey: outPath });
        }
        sendFileListWithStructure(fileManager, sender);
        return true;
    } catch (e) {
        console.error('[Notes] importOutCanvasNodeToTree error:', e);
        return false;
    }
}

/**
 * D8: md のキャンバスのリンクの先（元の md の note の直下のキャンバス — note の外・無いものは null）と、その note
 */
function resolveMdCanvasLink(fileManager: NotesFileManager, payload: { href: string; sourceMdPath: string }): { abs: string; srcNote: string } | null {
    if (!payload || !payload.href || !payload.sourceMdPath || !isCanvasLinkUrl(payload.href)) { return null; }
    const srcNote = canvasNoteDirForMd(payload.sourceMdPath, fileManager.getMainFolderPath());
    const abs = resolveCanvasLinkFromMd(payload.sourceMdPath, payload.href, srcNote);
    return abs ? { abs, srcNote } : null;
}

/**
 * D8: ツリーへキャンバスの実体を 1 件足す（registerMdEntityIntoTree のキャンバス版）。移動 = この note の直下のキャンバスをそのまま台帳へ /
 * それ以外 = この note の直下へ写して足す（複製 = 新しい id）
 */
function registerCanvasEntityIntoTree(
    fileManager: NotesFileManager,
    abs: string,
    titleHint: string,
    parentId: string | null,
    index: number,
    move: boolean,
    srcNoteDir?: string | null,
): { ok: boolean; reason?: string } {
    if (!isPlainFile(abs)) { return { ok: false, reason: 'not_found' }; }
    const main = fileManager.getMainFolderPath();
    const title = readCanvasTitle(abs) || titleHint || 'Untitled';
    const id = canvasIdInNoteRoot(abs, main);
    if (move && id && !fileManager.getStructure().items[id]) {
        return fileManager.registerExistingCanvasFile(id, title, parentId, index) ? { ok: true } : { ok: false, reason: 'already_registered' };
    }
    const r = copyCanvasAsAttachment(abs, main, { srcNoteDir: srcNoteDir || path.dirname(abs), items: fileManager.getStructure().items });
    if (!r) { return { ok: false, reason: 'transfer_failed' }; }
    return fileManager.registerExistingCanvasFile(r.id, title, parentId, index) ? { ok: true } : { ok: false, reason: 'transfer_failed' };
}

/**
 * D8: md のキャンバスのリンク（`[[題]](x.canvas)`）→ ツリー（registerSubpageFromMdCore のキャンバス版）。同じ note = そのキャンバスを
 * ツリーの項目にして元の md からリンクを外す（移動）/ 別の note = 写して足し、元の md からリンクを外す / linkedfd の中の md = 写して足し、
 * リンクは残す（複製）
 */
export function registerCanvasFromMdLinkCore(
    fileManager: NotesFileManager,
    payload: { href: string; sourceMdPath: string; title?: string },
    parentId: string | null,
    index: number,
    sender: NotesSender,
): boolean {
    try {
        const src = resolveMdCanvasLink(fileManager, payload);
        if (!src) { return false; }
        const main = fileManager.getMainFolderPath();
        const crossBoundary = crossesLinkedfdBoundary(linkedfdRootsOf(fileManager), payload.sourceMdPath, main);
        const sameNote = sameDirAbs(src.srcNote, main) && !crossBoundary;
        const r = registerCanvasEntityIntoTree(fileManager, src.abs, String(payload.title || ''), parentId, index, sameNote, src.srcNote);
        if (!r.ok) { return false; }
        sendFileListWithStructure(fileManager, sender);
        if (crossBoundary) { return true; }
        removeMdAnchorAndEcho(payload.sourceMdPath, payload.href, sender, 'subpage');
        return true;
    } catch (e) {
        console.error('[Notes] registerCanvasFromMdLinkCore error:', e);
        return false;
    }
}

/**
 * D8: md のキャンバスのリンク → 別の md editor（linkMdSubpageToMd のキャンバス版 — insertSubpageLink）。同じ note = そのキャンバスを指して
 * 元の md からリンクを外す（移動）/ 別の note = 写して（空いていれば同じ id）元のリンクを外す / linkedfd をまたぐ = 複製（元のリンクを残す）
 */
function linkMdCanvasToMd(
    fileManager: NotesFileManager,
    sender: NotesSender,
    payload: { href: string; sourceMdPath: string; title?: string },
    target: string,
    sidePanelFilePath: string | null | undefined,
): boolean {
    const src = resolveMdCanvasLink(fileManager, payload);
    if (!src) { return false; }
    const placed = placeCanvasForMd(fileManager, src.abs, src.srcNote, target, 'move', [payload.sourceMdPath, src.abs]);
    if (!placed) { return false; }
    postCanvasSubpageLink(sender, target, placed.abs, readCanvasTitle(src.abs) || String(payload.title || ''), sidePanelFilePath);
    if (placed.crossBoundary) { return true; }
    removeMdAnchorAndEcho(payload.sourceMdPath, payload.href, sender, 'subpage');
    return true;
}

/**
 * D8: md のキャンバスのリンク → outliner の drop 位置 / ツリーの .out 行（importMdSubpageIntoOut のキャンバス版）。キャンバスが .out の note
 * の直下にあればそのまま指すノード（移動）、ほかは .out の note の直下へ写す（別の note = 空いていれば同じ id / linkedfd = 複製）。
 * asDropResult = dropFilesResult（kind 'canvas'）を返す（webview がノードを入れる — 複数のリンクの batch）
 */
function importMdCanvasIntoOut(
    fileManager: NotesFileManager,
    sender: NotesSender,
    payload: { href: string; sourceMdPath: string; title?: string },
    outFileId: string,
    targetNodeId: string | null,
    position: string | null,
    asDropResult: boolean,
): boolean {
    const src = resolveMdCanvasLink(fileManager, payload);
    if (!src) { return false; }
    const outPath = resolveOutPathRef(fileManager, outFileId);
    if (!outPath) { return false; }
    const outDir = path.dirname(path.resolve(outPath));
    const crossBoundary = crossesLinkedfd(fileManager, [payload.sourceMdPath, src.abs], outPath);
    let canvasId = canvasIdInNoteRoot(src.abs, outDir);
    if (!canvasId || crossBoundary) {
        const r = copyCanvasAsAttachment(src.abs, outDir, { keepId: !crossBoundary, srcNoteDir: src.srcNote });
        if (!r) { return false; }
        canvasId = r.id;
    }
    const title = (readCanvasTitle(src.abs) || String(payload.title || '') || canvasId).trim();
    if (asDropResult) {
        sender.postMessage({
            type: 'dropFilesResult',
            results: [{ kind: 'canvas', ok: true, title, canvasId }],
            targetNodeId: targetNodeId ?? null,
            position: position ?? null,
        });
    } else {
        const outData = readOutForRewrite(fileManager, outPath);   // CAA-AC-4 flush: 保存待ちの .out を先に disk へ
        const newNodeId = `node-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
        outData.nodes = outData.nodes || {};
        outData.rootIds = outData.rootIds || [];
        outData.nodes[newNodeId] = buildCanvasNode(newNodeId, canvasId, title);
        insertNodeAtDropPosition(outData, newNodeId, targetNodeId, position);
        fs.writeFileSync(outPath, JSON.stringify(outData, null, 2), 'utf8');
        if (fileManager.getCurrentFilePath() === outPath) {
            fileManager.openFile(outPath);
            sender.postMessage({ type: 'updateData', kind: 'out', data: outData, fileChangeId: fileManager.getFileChangeId(), outFileKey: outPath });
        }
    }
    if (crossBoundary) { return true; }
    removeMdAnchorAndEcho(payload.sourceMdPath, payload.href, sender, 'subpage');
    return true;
}

/**
 * D8: md のキャンバスのリンク → ツリーの md 行（linkMdLinkIntoMdItem の subpage のキャンバス版 — 末尾へ disk 直書き）。
 * 別の note から = 写す（移動 — 空いていれば同じ id）。linkedfd をまたぐ = 複製（元のリンクを残す）
 */
function linkMdCanvasIntoMdItem(
    fileManager: NotesFileManager,
    sender: NotesSender,
    payload: { href: string; sourceMdPath: string; title?: string },
    dstMd: string,
): boolean {
    const src = resolveMdCanvasLink(fileManager, payload);
    if (!src) { return false; }
    const placed = placeCanvasForMd(fileManager, src.abs, src.srcNote, dstMd, 'move', [payload.sourceMdPath, src.abs]);
    if (!placed) { return false; }
    appendLineToMd(dstMd, buildCanvasSubpageLink(readCanvasTitle(src.abs) || String(payload.title || ''), relCanvasUrl(path.dirname(dstMd), placed.abs)));
    if (placed.crossBoundary) { return true; }
    removeMdAnchorAndEcho(payload.sourceMdPath, payload.href, sender, 'subpage');
    return true;
}

/** D10: md の中の絵（止まった SVG）に要るキャンバスの中身の上限（超えたものは「開けません」のカード） */
const CANVAS_PREVIEW_MAX_BYTES = 8 * 1024 * 1024;
/** D10: 1 回の頼みで返すキャンバスの数の上限（md の中の絵が多くても一度に読み過ぎない） */
const CANVAS_PREVIEW_MAX_ITEMS = 50;
/** D10: 1 枚の絵で題を引くリンクカードの数の上限（多い分は種類だけで描く — webview の renderStaticSvg） */
const CANVAS_PREVIEW_MAX_LINKS = 200;

/**
 * D10: md の中のキャンバスの絵の材料（webview の canvas-render が正典 canvas-model で読んで止まった SVG に描く）。
 * href = md の本文の URL（fromPath = その md）。この note・登録した note の直下のキャンバスだけ。画像は data URL（正典
 * readCanvasExportImages — キャンバスのフォルダ・note の images/ の中の画像の形のものだけ）
 * @returns href ごとに { status: 'ok' | 'missing' | 'unreadable' | 'too-large', content?, title, filePath?, images }
 */
export async function readCanvasPreviews(
    fileManager: NotesFileManager,
    folders: string[],
    fromPath: string,
    hrefs: unknown[],
): Promise<Array<{ href: string; status: 'ok' | 'missing' | 'unreadable' | 'too-large'; filePath?: string; title: string; content?: string; images: Array<{ src: string; dataUrl?: string; error?: string }>; links?: unknown[] }>> {
    const out: Array<{ href: string; status: 'ok' | 'missing' | 'unreadable' | 'too-large'; filePath?: string; title: string; content?: string; images: Array<{ src: string; dataUrl?: string; error?: string }>; links?: unknown[] }> = [];
    const list = (Array.isArray(hrefs) ? hrefs : []).filter((h): h is string => typeof h === 'string' && !!h).slice(0, CANVAS_PREVIEW_MAX_ITEMS);
    for (const href of list) {
        const target = resolveCanvasOpenTarget(fileManager, folders, { fromPath, href });
        if (!target || target.where === 'outside') { out.push({ href, status: 'missing', title: '', images: [] }); continue; }
        let st: fs.Stats;
        try { st = fs.statSync(target.abs); } catch { out.push({ href, status: 'missing', title: '', images: [] }); continue; }
        if (st.size > CANVAS_PREVIEW_MAX_BYTES) { out.push({ href, status: 'too-large', filePath: target.abs, title: '', images: [] }); continue; }
        let content: string;
        try { content = fs.readFileSync(target.abs, 'utf8'); } catch { out.push({ href, status: 'unreadable', filePath: target.abs, title: '', images: [] }); continue; }
        const parsed = parseCanvasText(content);
        if (!parsed.ok || !parsed.canvas) { out.push({ href, status: 'unreadable', filePath: target.abs, title: '', images: [] }); continue; }
        const title = typeof parsed.canvas.title === 'string' ? parsed.canvas.title : '';
        let images: Array<{ src: string; dataUrl?: string; error?: string }> = [];
        try {
            const srcs = canvasModelCjs.listImageSrcs(parsed.canvas) as unknown[];
            if (srcs.length > 0) {
                const noteDir = target.noteFolder || path.dirname(target.abs);
                images = await readCanvasExportImages(target.abs, [noteDir, path.join(noteDir, 'images')], srcs);
            }
        } catch (e) {
            console.error('[NotesMessageHandler] readCanvasPreviews images failed:', e);
        }
        // リンクカードの題・種類（正典 resolveCanvasLinks — キャンバスの画面のリンクカードと同じ引き方。webview の絵が「リンクの題」を描く）
        let links: unknown[] = [];
        try {
            const urls = (canvasModelCjs.listLinks(parsed.canvas) as string[]).slice(0, CANVAS_PREVIEW_MAX_LINKS);
            if (urls.length > 0) { links = resolveCanvasLinks(folders, urls); }
        } catch (e) {
            console.error('[NotesMessageHandler] readCanvasPreviews links failed:', e);
        }
        out.push({ href, status: 'ok', filePath: target.abs, title, content, images, links });
    }
    return out;
}

// ── W3: md の 📎 / subpage リンクの複数ドラッグ（1 回の drop = host への message 1 本） ──
// webview の dragstart（editor.js）が範囲選択の中のリンクを全部積み、受け手が mergeMdLinksBySeq で選択順に
// 並べた `{ sourceMdPath, items:[{kind,href,title?}] }` を 1 回だけ送ってくる。ここでは**既存の単一経路を
// 1 件ずつ呼ぶだけ**（移動 / 複製・cross-note・linkedfd の境界はすべて単一経路の中で 1 件ごとに host が決める）。
// 件数ゲート + 集計通知 1 回は runPlatformBatch（= runBatchTransfer）。元リンクを外すのも単一経路の中なので、
// 動かせなかった項目（自分自身・同じ場所・note 外の href）のリンクは残る。

/** W3: md リンクの batch 1 件（選択順） */
export interface MdLinkBatchItem { kind: 'file' | 'subpage'; href: string; title?: string }

/** batch 実行の deps（runPlatformBatch と同じ。未注入なら安全側 = 201 件超は中断） */
type MdLinkBatchDeps = Parameters<typeof runPlatformBatch>[2];

/**
 * W3: webview 由来の md リンク batch を検証・正規化する（非信頼入力）。
 * kind は 'file' / 'subpage' だけ、href は空でない文字列だけを通す（href の containment は単一経路が持つ）。
 */
export function normalizeMdLinkBatch(raw: unknown): { sourceMdPath: string; items: MdLinkBatchItem[] } {
    const p = (raw && typeof raw === 'object') ? raw as { sourceMdPath?: unknown; items?: unknown } : {};
    const sourceMdPath = typeof p.sourceMdPath === 'string' ? p.sourceMdPath : '';
    const items: MdLinkBatchItem[] = [];
    if (sourceMdPath && Array.isArray(p.items)) {
        for (const x of p.items as Array<Record<string, unknown>>) {
            // spec 20261208-1235-canvas-as-attachment D4: md のキャンバス（`[[題]](x.canvas)`）はサブページと同じ形 — 'canvas' と書いて来ても subpage
            if (!x || (x.kind !== 'file' && x.kind !== 'subpage' && x.kind !== 'canvas')) { continue; }
            if (typeof x.href !== 'string' || !x.href) { continue; }
            const it: MdLinkBatchItem = { kind: x.kind === 'canvas' ? 'subpage' : x.kind, href: x.href };
            if (typeof x.title === 'string') { it.title = x.title; }
            items.push(it);
        }
    }
    return { sourceMdPath, items };
}

/**
 * 複数件を md editor へ入れる batch の共通の包み: insertSubpageLink に `asBlock` を付けて 1 行 1 リンクにする。
 * subpage は既定だと caret の位置へ inline に入り N 件が 1 行に連結されるため（📎 の insertFileLink は元から段落）。
 * md 本文へ複数件を入れる受け手（md リンク・linkedfd・ツリーの D&D / clipboard）はすべてこれを通す。
 */
export function subpageAsBlockSender(sender: NotesSender): NotesSender {
    return {
        postMessage: (m: unknown) => {
            const msg = m as { type?: string } | null;
            sender.postMessage(msg && msg.type === 'insertSubpageLink' ? Object.assign({}, msg, { asBlock: true }) : m);
        },
    };
}

/**
 * W3: md リンク（複数）→ 開いている md editor（main = currentFile / sidepanel = sidePanelFilePath）。
 * 1 件は attachMdFileLinkToMd / linkMdSubpageToMd。subpage は既定だと caret の位置へ inline に入り
 * N 件が 1 行に連結されるので、batch では `asBlock`（1 行 1 リンク。📎 の insertFileLink と同じ段落の形）を付ける。
 */
export async function attachMdLinksToMdBatch(
    fileManager: NotesFileManager,
    sender: NotesSender,
    batch: unknown,
    sidePanelFilePath: string | null,
    deps: MdLinkBatchDeps
): Promise<{ verdict: BatchLimitVerdict; outcome: BatchOutcome }> {
    const { sourceMdPath, items } = normalizeMdLinkBatch(batch);
    const blockSender = subpageAsBlockSender(sender);
    const htmlResults: HtmlAssetOutcome[] = [];   // spec 20261119-1746: batch = 1 回の操作。HTML の通知はループの後に 1 回
    const r = await runPlatformBatch(items, (it) => (it.kind === 'file'
        ? attachMdFileLinkToMd(fileManager, blockSender, { href: it.href, sourceMdPath }, sidePanelFilePath, { htmlResults })
        : linkMdSubpageToMd(fileManager, blockSender, { href: it.href, sourceMdPath, title: it.title }, sidePanelFilePath, { htmlResults })), deps);
    notifyHtmlAssetResults(htmlResults);
    return r;
}

/**
 * W3: md リンク（複数）→ 開いている outliner の drop 位置。
 * 単一経路は 1 件ごとに dropFilesResult を post するが、同じ targetNodeId / position で N 回送ると
 * 'after' が毎回 target の直後に入って**逆順**になる。ここで捕まえて **1 本の dropFilesResult** にまとめる
 *（webview は 2 件目以降を直前の node の後ろへ置く = 選択順）。subpage も asDropResult で同じ受け口へ寄せる。
 */
export async function importMdLinksIntoOutBatch(
    fileManager: NotesFileManager,
    sender: NotesSender,
    batch: unknown,
    outFileId: string,
    targetNodeId: string | null,
    position: string | null,
    deps: MdLinkBatchDeps
): Promise<{ verdict: BatchLimitVerdict; outcome: BatchOutcome }> {
    const { sourceMdPath, items } = normalizeMdLinkBatch(batch);
    const collect = dropResultCollector(sender);   // 元リンクの除去エコー（removeFileLink 等）はそのまま通す
    const htmlResults: HtmlAssetOutcome[] = [];   // spec 20261119-1746: batch = 1 回の操作。HTML の通知はループの後に 1 回
    try {
        const r = await runPlatformBatch(items, (it) => (it.kind === 'file'
            ? importMdFileLinkIntoOut(fileManager, collect.sender, { href: it.href, sourceMdPath }, outFileId, null, null, { htmlResults })
            : importMdSubpageIntoOut(fileManager, collect.sender, { href: it.href, sourceMdPath, title: it.title }, outFileId, null, null, { asDropResult: true, htmlResults })), deps);
        notifyHtmlAssetResults(htmlResults);
        return r;
    } finally {
        deliverDropResults(fileManager, sender, outFileId, collect.results, targetNodeId, position);
    }
}

// ── CAA-AC-4 mixed-drop: 開いている outliner の drop 位置へ 1 回の操作で何件も入れる道の受け皿（1 本の dropFilesResult） ──

/**
 * CAA-AC-4 mixed-drop: 1 件ずつの道が post する dropFilesResult の結果を捕まえる sender（ほかの message — ツリーの一覧の再送・元リンクの
 * 除去エコー — はそのまま通す）。集めた結果は deliverDropResults で 1 本にして届ける
 */
function dropResultCollector(sender: NotesSender): { sender: NotesSender; results: unknown[] } {
    const results: unknown[] = [];
    return {
        results,
        sender: {
            postMessage: (m: unknown) => {
                const msg = m as { type?: string; results?: unknown[] } | null;
                if (msg && msg.type === 'dropFilesResult') { results.push(...(msg.results || [])); return; }
                sender.postMessage(m);
            },
        },
    };
}

/**
 * CAA-AC-4 mixed-drop: 集めた結果を 1 本の dropFilesResult で開いている outliner へ届ける（webview が選択順に 1 回の model の変更で
 * 入れる = undo 1 回。1 件目は落とした所、2 件目からは前の 1 件のすぐ後ろ）。
 * 届け先の .out がもう開いていないとき（件数の確かめの間にほかのファイルへ切り替えた等）は、webview へ送らずに host がその .out へ
 * 同じ並びで書く（正典 insertDropResultsIntoOutData）— 1 件ずつの道はツリー・元の md から外し終えているので、入れないとどこからも
 * 指されなくなる（ほかのファイルの model に入れてもいけない）
 */
function deliverDropResults(
    fileManager: NotesFileManager,
    sender: NotesSender,
    outFileId: string,
    results: unknown[],
    targetNodeId: string | null | undefined,
    position: string | null | undefined,
): void {
    if (results.length === 0) { return; }
    const outPath = resolveOutPathRef(fileManager, outFileId);
    if (outPath && fileManager.getCurrentFilePath() !== outPath) {
        try {
            const outData = readOutForRewrite(fileManager, outPath);
            insertDropResultsIntoOutData(outData, results, targetNodeId, position);
            fs.writeFileSync(outPath, JSON.stringify(outData, null, 2), 'utf8');
        } catch (e) {
            console.error('[Notes] deliverDropResults: could not write the drop into the closed .out:', outPath, e);
        }
        return;
    }
    sender.postMessage({ type: 'dropFilesResult', results, targetNodeId: targetNodeId ?? null, position: position ?? null });
}

/**
 * CAA-AC-4 mixed-drop: ツリーの項目 1 件 → 開いている outliner の drop 位置の dropFilesResult 1 件（.out は書かない — webview がノードを入れる）。
 * md = page node（importMdItemAsPageCore）/ 添付 = 📎 のノード（treeFileImportAtPosition）/ キャンバス = キャンバスのノード
 * （importCanvasItemAsNodeCore — 同じ note = ツリーから外す・別の note = 写す）/ フォルダ = 受けない（理由付き）。
 * ツリーから外すのは結果を返す（= 入る）ものだけ。集める sender（dropResultCollector）を渡す — 位置は batch の 1 本が持つ
 */
function treeItemDropResultIntoOut(
    fileManager: NotesFileManager,
    collectSender: NotesSender,
    it: TreeBatchItem,
    outFileId: string,
): boolean | { ok: boolean; reason?: string } {
    switch (it.kind) {
        case 'md': {
            const r = importMdItemAsPageCore(fileManager, it.id, outFileId);
            if (!r) { return false; }
            collectSender.postMessage({ type: 'dropFilesResult', results: [{ kind: 'md', ok: true, title: r.title, pageId: r.pageId }] });
            sendFileListWithStructure(fileManager, collectSender);
            return true;
        }
        case 'file': return treeFileImportAtPosition(fileManager, collectSender, it.id, outFileId, null, null);
        case 'folder': return { ok: false, reason: 'kind_unsupported' };
        case 'canvas': {
            const r = importCanvasItemAsNodeCore(fileManager, it.id, outFileId);
            if (!r) { return false; }
            collectSender.postMessage({ type: 'dropFilesResult', results: [{ kind: 'canvas', ok: true, title: r.title, canvasId: r.canvasId }] });
            sendFileListWithStructure(fileManager, collectSender);
            return true;
        }
        default: return assertNeverKind(it);
    }
}

/**
 * CAA-AC-4 mixed-drop（spec 20261208-1235-canvas-as-attachment のレビュー 2026-12-12）: ツリーの項目の複数選択（md・添付・キャンバス —
 * 1 種類の何件でも・混ざっていても）→ 開いている outliner の drop 位置（D&D の batch 3 本 — notesImportTreeItemsBatch・
 * notesImportTreeFileAtPositionBatch・notesImportMdIntoOutBatch）。1 回の D&D = 1 本の dropFilesResult（importMdLinksIntoOutBatch と同じ —
 * webview が選択順に 1 回の model の変更で入れる = undo 1 回）。
 * 前は種類ごとに別の道で入れていた: 添付 = webview への dropFilesResult、md・キャンバス = host が .out を disk から読んで書いて updateData。
 * 添付の dropFilesResult を webview が入れた後（まだ保存していない）に md・キャンバスの updateData が disk の中身で model を置き換え、
 * 添付のノードが消えた（添付はツリーから外れたまま — どこからも指されないファイル）。1 件ずつ同じ位置へ送る 'after' は逆順になり、
 * updateData は undo の履歴も消していた。
 * 件数ゲート + 集計通知 1 回は runPlatformBatch。ツリーから外すのは入れる（結果に載る）ものだけ — 入れられないもの（無い・読めない・
 * フォルダ）はツリーに残る（集計に数える）
 */
export async function importTreeItemsIntoOutBatch(
    fileManager: NotesFileManager,
    sender: NotesSender,
    items: TreeBatchItem[],
    outFileId: string,
    targetNodeId: string | null,
    position: string | null,
    deps: Parameters<typeof runPlatformBatch>[2],
): Promise<{ verdict: BatchLimitVerdict; outcome: BatchOutcome }> {
    const collect = dropResultCollector(sender);
    try {
        return await runPlatformBatch(items, (it) => treeItemDropResultIntoOut(fileManager, collect.sender, it, outFileId), deps);
    } finally {
        deliverDropResults(fileManager, sender, outFileId, collect.results, targetNodeId, position);
    }
}

/**
 * W3: md リンク（複数）→ ツリーの `.out` 行（開いていなくてよい）。
 * 単一経路（importMdSubpageIntoOut / importMdFileLinkIntoOutFile）はどちらも root の**先頭**へ入れるので、
 * 選択順に並べるには**後ろから**処理する。
 */
export async function importMdLinksIntoOutItemBatch(
    fileManager: NotesFileManager,
    sender: NotesSender,
    batch: unknown,
    targetOutId: string,
    deps: MdLinkBatchDeps
): Promise<{ verdict: BatchLimitVerdict; outcome: BatchOutcome }> {
    const { sourceMdPath, items } = normalizeMdLinkBatch(batch);
    const htmlResults: HtmlAssetOutcome[] = [];   // spec 20261119-1746: batch = 1 回の操作。HTML の通知はループの後に 1 回
    const r = await runPlatformBatch(items.slice().reverse(), (it) => (it.kind === 'subpage'
        ? importMdSubpageIntoOut(fileManager, sender, { href: it.href, sourceMdPath, title: it.title }, targetOutId, null, null, { htmlResults })
        : importMdFileLinkIntoOutFile(fileManager, sender, { href: it.href, sourceMdPath }, targetOutId, { htmlResults })), deps);
    notifyHtmlAssetResults(htmlResults);
    return r;
}

/** W3: md リンク（複数）→ ツリーの md 行（末尾へ 1 行ずつ追記 = 選択順）。1 件は linkMdLinkIntoMdItem */
export async function linkMdLinksIntoMdItemBatch(
    fileManager: NotesFileManager,
    sender: NotesSender,
    batch: unknown,
    targetMdId: string,
    deps: MdLinkBatchDeps
): Promise<{ verdict: BatchLimitVerdict; outcome: BatchOutcome }> {
    const { sourceMdPath, items } = normalizeMdLinkBatch(batch);
    const htmlResults: HtmlAssetOutcome[] = [];   // spec 20261119-1746: batch = 1 回の操作。HTML の通知はループの後に 1 回
    const r = await runPlatformBatch(items, (it) =>
        linkMdLinkIntoMdItem(fileManager, sender, { href: it.href, sourceMdPath, title: it.title }, it.kind, targetMdId, { htmlResults }), deps);
    notifyHtmlAssetResults(htmlResults);
    return r;
}

/**
 * 2026-09-04（rc.7 手動テスト (2)）: outliner node（複数可）の添付 → note tree の md item（**開いていなくてよい**）。
 * page → `[[title]](rel.md)` / file → `[📎 name](rel)` / 直付き画像 → `![](rel)` を対象 md 末尾へ追記し、
 * node から添付を外す（`treeNodeAssetsRegister` と同じ所有の移し替え。添付ゼロになった子なし node は削除）。
 * `items` が無く `assets` も空なら node の添付を disk（.out）から集める（page / file アイコンの単一 drag 用）。
 */
export function outNodeAssetsAttachToMdItem(
    fileManager: NotesFileManager,
    sender: NotesSender,
    payload: OutNodeAssetsPayload,
    targetMdId: string
): boolean {
    try {
        if (!payload || !payload.outFileKey || !payload.nodeId) { return false; }
        const dstMd = fileManager.getFilePathById(targetMdId);
        if (!dstMd || !dstMd.endsWith('.md') || !fs.existsSync(dstMd)) { return false; }
        const outPath = resolveOutPathRef(fileManager, payload.outFileKey);
        if (!outPath) { return false; }
        const outDir = path.dirname(outPath);
        const outData = readOutForRewrite(fileManager, outPath);   // CAA-AC-4 flush: 保存待ちの .out を先に disk へ
        // spec 20261208-1235（レビュー F16）: 書く前の形（linkedfd の .out は写すだけで変えない — 変わっていなければ書き戻さない）
        const outBefore = JSON.stringify(outData);
        const mainFolder = fileManager.getMainFolderPath();
        const hints = { pageDir: outData.pageDir, imageDir: outData.imageDir, fileDir: outData.fileDir };
        // 直付き画像は転送対象外（R22。node に残す）
        const collect = (node: any): OutNodeAsset[] => {
            const out: OutNodeAsset[] = [];
            if (node.isPage && node.pageId) { out.push({ kind: 'page', pageId: String(node.pageId) }); }
            const cid = nodeCanvasIdOf(node);   // spec 20261208-1235 D8
            if (cid) { out.push({ kind: 'canvas', canvasId: cid }); }
            if (node.filePath) { out.push({ kind: 'file', filePath: String(node.filePath) }); }
            return out;
        };
        const items: { nodeId: string; assets: OutNodeAsset[] }[] =
            (Array.isArray(payload.items) && payload.items.length > 0)
                ? payload.items
                : [{ nodeId: payload.nodeId, assets: Array.isArray(payload.assets) ? payload.assets : [] }];
        const lines: string[] = [];
        let touched = 0;
        for (const item of items) {
            const node = outData.nodes && outData.nodes[item.nodeId];
            if (!node) { continue; }
            const assets = item.assets && item.assets.length > 0 ? item.assets : collect(node);
            for (const asset of assets) {
                if (!asset || !asset.kind) { continue; }
                if (asset.kind === 'page' && asset.pageId) {
                    const pagesDir = resolvePagesDir(outPath, mainFolder, hints);
                    const src = safeResolveUnderDir(pagesDir, `${asset.pageId}.md`);
                    if (!src || !fs.existsSync(src) || path.resolve(src) === path.resolve(dstMd)) { continue; }
                    const title = resolveSubpageTitle(fs.readFileSync(src, 'utf8'), path.basename(src));
                    lines.push(`[[${title}]](${path.relative(path.dirname(dstMd), src).replace(/\\/g, '/')})`);
                    node.isPage = false; node.pageId = null; touched++;
                    continue;
                }
                if (asset.kind === 'file' && asset.filePath) {
                    const abs = safeResolveUnderDir(outDir, asset.filePath);
                    if (!abs || !fs.existsSync(abs)) { continue; }
                    lines.push(buildFileLinkMarkdown(String(node.text || path.basename(abs)), path.relative(path.dirname(dstMd), abs).replace(/\\/g, '/')));
                    node.filePath = null; touched++;
                    continue;
                }
                // spec 20261208-1235 D8: キャンバス → 対象 md のキャンバス（同じ note の中の移動 — キャンバスのファイルはそのまま）
                if (asset.kind === 'canvas') {
                    const cid = nodeCanvasIdOf(node);
                    if (!cid || (asset.canvasId && asset.canvasId !== cid)) { continue; }
                    const placed = placeCanvasForMd(fileManager, path.join(outDir, `${cid}.canvas`), outDir, dstMd, 'move', [outPath]);
                    if (!placed || !isPlainFile(path.join(outDir, `${cid}.canvas`))) { continue; }
                    const ctitle = readCanvasTitle(placed.abs) || String(node.text || '');
                    lines.push(buildCanvasSubpageLink(ctitle, relCanvasUrl(path.dirname(dstMd), placed.abs)));
                    // linkedfd の .out のノードは写すだけ（元のノードの canvasId を外さない — L-20261027-linkedfd-dnd-deleted-source。
                    // md editor へ落とす attachOutNodeAssetsToMd・importOutCanvasNodeToMd と同じ。レビュー F16）
                    if (!placed.crossBoundary) { delete node.canvasId; }
                    touched++;
                    continue;
                }
                // image は対象外（R22）— 旧 payload が届いても無視

            }
            detachOutNodeAssetsOwnership(outData, item.nodeId);
        }
        if (touched === 0) { return false; }
        appendLineToMd(dstMd, lines.join('\n'));
        if (JSON.stringify(outData) !== outBefore) {
            fs.writeFileSync(outPath, JSON.stringify(outData, null, 2), 'utf8');
            if (fileManager.getCurrentFilePath() === outPath) {
                fileManager.openFile(outPath);
                sender.postMessage({ type: 'updateData', kind: 'out', data: outData, fileChangeId: fileManager.getFileChangeId(), outFileKey: outPath });
            }
        }
        return true;
    } catch (e) {
        console.error('[Notes] outNodeAssetsAttachToMdItem error:', e);
        return false;
    }
}

export function detachOutNodeFileOwnership(
    outData: { rootIds?: string[]; nodes: Record<string, { parentId?: string | null; children?: string[]; filePath?: string | null } | undefined> },
    nodeId: string
): void {
    const node = outData.nodes ? outData.nodes[nodeId] : undefined;
    if (!node) { return; }
    if (!node.children || node.children.length === 0) {
        delete outData.nodes[nodeId];
        if (Array.isArray(outData.rootIds)) {
            outData.rootIds = outData.rootIds.filter((id: string) => id !== nodeId);
        }
        const parentNode = node.parentId ? outData.nodes[node.parentId] : null;
        if (parentNode && Array.isArray(parentNode.children)) {
            parentNode.children = parentNode.children.filter((id: string) => id !== nodeId);
        }
    } else {
        node.filePath = null;
    }
}

/**
 * FR-TF-05b (§4e): outliner の file 添付 node をツリーへ D&D。
 * node.filePath を outDir 基準で clamp 解決 → 共有 files/ 配下なら無コピー登録（basename）/
 * legacy 配下なら files/ へ copy + §4z uniquify 登録 → 元 node.filePath を null 化（所有移し替え）。
 * spec 20261119-1746 B1（paths.md N15）: copy は正典 copyTreeFileEntityTo（HTML は参照先ごと note の images/ files/ へ）。
 */
export function treeFileRegisterFromOutNode(
    fileManager: NotesFileManager,
    sender: NotesSender,
    payload: { outFileKey: string; nodeId: string },
    parentId: string | null,
    index: number
): void {
    try {
        if (!payload || !payload.outFileKey || !payload.nodeId) { return; }
        const outPath = resolveOutPathRef(fileManager, payload.outFileKey);
        if (!outPath) { return; }
        const outDir = path.dirname(outPath);
        const outData = readOutForRewrite(fileManager, outPath);   // CAA-AC-4 flush: 保存待ちの .out を先に disk へ
        const node = outData.nodes && outData.nodes[payload.nodeId];
        if (!node || !node.filePath) { return; }
        // node.filePath は outDir 基準の相対（or 絶対）→ traversal clamp（files/ 外 escape 防御）
        const abs = safeResolveUnderDir(outDir, node.filePath);
        if (!abs || !fs.existsSync(abs)) { return; }
        const html = treeHtmlSink();
        const filename = registerableTreeFileName(fileManager, abs, html.items);
        if (!filename) { return; }   // コピーできない — 登録も node の後始末もしない
        html.commit();
        const title = String(node.text || filename);
        rawInsertTreeFileEntry(fileManager, filename, title, parentId, index);

        // FR-TF-05b 改訂（2026-08-10）: 子なし node は node ごと削除（「添付が外れたファイル名テキスト node」の残留防止）。
        // 子を持つ node のみ filePath null 化で温存（子の喪失防止）。
        detachOutNodeFileOwnership(outData, payload.nodeId);
        fs.writeFileSync(outPath, JSON.stringify(outData, null, 2), 'utf8');
        if (fileManager.getCurrentFilePath() === outPath) {
            fileManager.openFile(outPath);
            sender.postMessage({ type: 'updateData', kind: 'out', data: outData, fileChangeId: fileManager.getFileChangeId(), outFileKey: outPath });
        }
        sendFileListWithStructure(fileManager, sender);
    } catch (e) {
        console.error('[Notes] treeFileRegisterFromOutNode error:', e);
    }
}

/** FR-NDA-01: node が持つ添付 1 件。kind ごとに独立（他 kind の有無に依存しない）。 */
export type OutNodeAsset =
    | { kind: 'page'; pageId: string }
    | { kind: 'file'; filePath: string }
    | { kind: 'image'; src: string }
    // spec 20261208-1235-canvas-as-attachment D5 / D8: ノードのキャンバス（.out の dir の直下の `<canvasId>.canvas`）
    | { kind: 'canvas'; canvasId: string };

/**
 * outliner バレット drag の添付 payload（`application/x-fractal-out-node-assets`）。
 * `nodeId` / `assets` = drag した node（後方互換）。`items` = 複数選択時の**選択集合全体**（表示順・2026-09-04）。
 * items があれば host はそれを正とし、無ければ `{ nodeId, assets }` 1 件として扱う。
 */
export interface OutNodeAssetsPayload {
    v?: number;
    outFileKey: string;
    nodeId: string;
    assets: OutNodeAsset[];
    items?: { nodeId: string; assets: OutNodeAsset[] }[];
}

/**
 * FR-NDA-01/03 (§2-2 / §2-5): node の添付集合をまとめてツリーへ移し替える。
 *
 * 分岐は **「その属性を持つこと」だけ**で書く（`!hasMd && !hasFile` 型を書かない = ADRL-0107）。
 * kind ごとの precedent:
 *   - `page`  → `notesImportOutPageNodeAsMd`（notesEditorProvider.ts:2651）と同型
 *   - `file`  → `treeFileRegisterFromOutNode`（:3087）と同型
 *   - `image` → **`files/` へ複製**してから `rawInsertTreeFileEntry`（§2-5 分岐 B）。
 *     tree file item は `resolveTreeFileEntity` が必ず `files/` 配下へ clamp するため
 *     `images/` を指す item は構造的に作れない。**`images/` の元実体は削除しない**
 *     （note の他の md が同じ画像を参照している可能性がある = データロス経路を作らない）。
 *
 * node 自体の後処理は全 kind 共通で `detachOutNodeAssetsOwnership`。
 */
export function treeNodeAssetsRegister(
    fileManager: NotesFileManager,
    sender: NotesSender,
    payload: OutNodeAssetsPayload,
    parentId: string | null,
    index: number
): void {
    try {
        if (!payload || !payload.outFileKey || !payload.nodeId) { return; }
        // 2026-09-04: 複数選択（items）は選択集合の各 node を順に処理する。無ければ従来の 1 node
        const items: { nodeId: string; assets: OutNodeAsset[] }[] =
            (Array.isArray(payload.items) && payload.items.length > 0)
                ? payload.items.filter((it) => it && it.nodeId && Array.isArray(it.assets) && it.assets.length > 0)
                : (Array.isArray(payload.assets) && payload.assets.length > 0 ? [{ nodeId: payload.nodeId, assets: payload.assets }] : []);
        if (items.length === 0) { return; }
        const outPath = resolveOutPathRef(fileManager, payload.outFileKey);
        if (!outPath) { return; }
        const outDir = path.dirname(outPath);
        const outData = readOutForRewrite(fileManager, outPath);   // CAA-AC-4 flush: 保存待ちの .out を先に disk へ
        // spec 20261208-1235（レビュー F16）: 書く前の形（linkedfd の .out のキャンバスは写すだけ — 変わっていなければ書き戻さない）
        const outBefore = JSON.stringify(outData);
        // linkedfd の .out → ツリー = 境界をまたぐ（写すだけ・元のノードのキャンバスを外さない）
        const outCrossesLinkedfd = crossesLinkedfd(fileManager, [outPath], fileManager.getMainFolderPath());

        const mainFolder = fileManager.getMainFolderPath();
        const hints = { pageDir: outData.pageDir, imageDir: outData.imageDir, fileDir: outData.fileDir };
        const htmlResults: HtmlAssetOutcome[] = [];   // spec 20261119-1746 B1: 1 回の D&D = 1 回の通知（全 node の後）
        let cursor = index;
        let touched = 0;

        for (const item of items) {
        const node = outData.nodes && outData.nodes[item.nodeId];
        if (!node) { continue; }
        touched += 1;

        for (const asset of item.assets) {
            if (!asset || !asset.kind) { continue; }

            // ── page 添付 → md item（notesImportOutPageNodeAsMd と同型） ──
            if (asset.kind === 'page' && asset.pageId) {
                const pagesDir = resolvePagesDir(outPath, mainFolder, hints);
                const srcMd = safeResolveUnderDir(pagesDir, `${asset.pageId}.md`);
                if (!srcMd || !fs.existsSync(srcMd)) { continue; }
                const content = fs.readFileSync(srcMd, 'utf8');
                const title = extractFirstH1(content) || String(node.text || '').trim() || 'Untitled';
                const isFlatInNote = path.resolve(path.dirname(srcMd)) === path.resolve(mainFolder);
                if (isFlatInNote) {
                    fileManager.registerExistingMdFile(asset.pageId, title, parentId, cursor);
                } else {
                    fileManager.registerMarkdownFile(content, title, parentId, cursor);
                }
                node.isPage = false;
                node.pageId = null;
                cursor += 1;
                continue;
            }

            // ── file 添付 → file item（treeFileRegisterFromOutNode と同型） ──
            if (asset.kind === 'file' && asset.filePath) {
                const abs = safeResolveUnderDir(outDir, asset.filePath);
                if (!abs || !fs.existsSync(abs)) { continue; }
                // spec 20261119-1746 B1: copy は正典 copyTreeFileEntityTo（HTML は参照先ごと）。運べなければ node に残す
                const filename = registerableTreeFileName(fileManager, abs, htmlResults);
                if (!filename) { continue; }
                rawInsertTreeFileEntry(fileManager, filename, String(node.text || filename), parentId, cursor);
                node.filePath = null;
                cursor += 1;
                continue;
            }

            // ── spec 20261208-1235 D8: キャンバス → ツリーのキャンバス（page → md item と同じ: 同じ note = そのまま台帳へ・ノードから外す）。
            //    値は disk のノードから（webview の canvasId を信じない）
            if (asset.kind === 'canvas') {
                const cid = nodeCanvasIdOf(node);
                if (!cid || (asset.canvasId && asset.canvasId !== cid)) { continue; }
                const res = registerCanvasEntityIntoTree(fileManager, path.join(outDir, `${cid}.canvas`), String(node.text || ''), parentId, cursor,
                    sameDirAbs(outDir, mainFolder) && !outCrossesLinkedfd, outDir);
                if (!res.ok) { continue; }
                // linkedfd の .out のノードは写すだけ（canvasId を外さない — L-20261027-linkedfd-dnd-deleted-source。レビュー F16）
                if (!outCrossesLinkedfd) { delete node.canvasId; }
                cursor += 1;
                continue;
            }

            // ── 直付き画像 → files/ へ複製して file item（§2-5 分岐 B） ──
            // 2026-09-04（ユーザー裁定 R22）: 直付き画像は tree へ移さない（node に残す）。旧 payload（v1 の image asset）が
            // 届いても無視する。旧 §2-5「files/ へ複製」は note 内移動で実体が 2 つになる唯一の経路だったため撤回。
            if (asset.kind === 'image') { continue; }
        }
        detachOutNodeAssetsOwnership(outData, item.nodeId);
        }   // for items

        notifyHtmlAssetResults(htmlResults);
        if (touched === 0) { return; }
        // .out の保存・UI 反映・ツリー再描画は**全 node 処理後に 1 回**（N 回の updateData / 通知を作らない）
        if (JSON.stringify(outData) !== outBefore) {
            fs.writeFileSync(outPath, JSON.stringify(outData, null, 2), 'utf8');
            if (fileManager.getCurrentFilePath() === outPath) {
                fileManager.openFile(outPath);
                sender.postMessage({ type: 'updateData', kind: 'out', data: outData, fileChangeId: fileManager.getFileChangeId(), outFileKey: outPath });
            }
        }
        sendFileListWithStructure(fileManager, sender);
    } catch (e) {
        console.error('[Notes] treeNodeAssetsRegister error:', e);
    }
}

/**
 * FR-NDA-01 (§2-2 末尾): 全添付を失った node の後始末。
 * 子なし → node ごと削除 / 子あり → text だけ残して温存（`detachOutNodeFileOwnership` と同一規約）。
 * **添付がまだ残っているなら何もしない**（部分的に失敗した asset を silent に捨てない）。
 */
export function detachOutNodeAssetsOwnership(
    outData: { rootIds?: string[]; nodes: Record<string, { parentId?: string | null; children?: string[]; filePath?: string | null; isPage?: boolean; pageId?: string | null; images?: string[] } | undefined> },
    nodeId: string
): void {
    const node = outData.nodes ? outData.nodes[nodeId] : undefined;
    if (!node) { return; }
    // spec 20261208-1235-canvas-as-attachment D5: キャンバスもノードの添付（まだ持っていればノードを残す）
    const stillHasAsset = !!(node.isPage && node.pageId) || !!node.filePath
        || (Array.isArray(node.images) && node.images.length > 0) || !!nodeCanvasIdOf(node);
    if (stillHasAsset) { return; }
    if (!node.children || node.children.length === 0) {
        delete outData.nodes[nodeId];
        if (Array.isArray(outData.rootIds)) {
            outData.rootIds = outData.rootIds.filter((id: string) => id !== nodeId);
        }
        const parentNode = node.parentId ? outData.nodes[node.parentId] : null;
        if (parentNode && Array.isArray(parentNode.children)) {
            parentNode.children = parentNode.children.filter((id: string) => id !== nodeId);
        }
    }
}

/**
 * FR-TF-06b (§4g): md editor 内の 📎 file リンクをツリーへ D&D。
 * href を resolveFilesDirForMd(sourceMdPath) 基準で clamp（traversal は登録も removeFileLink もせず中断）→
 * 同じ note = 無コピー登録 / 別 note = この note の files/ へ複製して登録（W6）→ 元 md の該当アンカー除去（removeFileLink）。
 * spec 20261119-1746 N11: 複製する HTML は参照先ごと note の images/ files/ へ（containment = 元 md の note、linkedfd の中ならその root）。
 * @param opts.htmlResults batch の受け皿（無ければこの 1 件で知らせる — provider の batch も 1 回にまとまる）
 */
export function treeFileRegisterFromMdLink(
    fileManager: NotesFileManager,
    sender: NotesSender,
    payload: { href: string; sourceMdPath: string },
    parentId: string | null,
    index: number,
    opts?: { htmlResults?: HtmlAssetOutcome[] }
): boolean {
    const html = treeHtmlSink(opts?.htmlResults);
    try {
        if (!payload || !payload.href || !payload.sourceMdPath) { return false; }
        const filesDir = resolveFilesDirForMd(payload.sourceMdPath);
        // href は md 隣 files/ への相対（`files/<name>`）。decode 後に clamp（%2F traversal を復号後に弾く）
        let decoded: string;
        try { decoded = decodeURIComponent(payload.href); } catch { decoded = payload.href; }
        const abs = path.resolve(path.dirname(payload.sourceMdPath), decoded);
        // filesDir 配下に収まるかを path.relative で判定（.. / 絶対化は拒否）
        const rel = path.relative(filesDir, abs);
        if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) { return false; }
        if (!fs.existsSync(abs)) { return false; }
        // spec linkedfd-copy-only D1/D2: linkedfd の中の md（sidepanel で開いたもの）から来たら境界をまたぐ。
        // 無コピー登録だと note の files/ に実体が無い項目になるので、note へ複製して登録し、元 md のリンクも残す
        if (crossesLinkedfd(fileManager, [payload.sourceMdPath, abs], fileManager.getMainFolderPath())) {
            const copiedName = NotesFileManager.copyTreeFileEntityTo(abs, fileManager.getMainFolderPath(), { sourceRoots: htmlSourceRootsOf(fileManager, abs), htmlResults: html.items });
            if (!copiedName) { return false; }
            rawInsertTreeFileEntry(fileManager, copiedName, copiedName, parentId, index);
            html.commit();
            sendFileListWithStructure(fileManager, sender);
            return true;
        }
        // W6: 別 note の md（sidepanel）から来たら、この note の files/ へ実体を複製してから登録する
        // （無コピーだと名前だけの項目になる）。同じ note なら実体不動。解決は md → outliner / md 行と同じ正典を使う
        const entityAbs = resolveMdFileLinkEntityForNote(fileManager, payload, html.items);
        if (!entityAbs) { return false; }
        const filename = path.basename(entityAbs);
        rawInsertTreeFileEntry(fileManager, filename, filename, parentId, index);
        html.commit();
        // 元リンクは実体の確保（複製）と登録が済んでから外す（移動）
        removeMdAnchorAndEcho(payload.sourceMdPath, payload.href, sender, 'file'); // fs 正典 + エコーの 2 段（TASK-03 集約）
        sendFileListWithStructure(fileManager, sender);
        return true;
    } catch (e) {
        console.error('[Notes] treeFileRegisterFromMdLink error:', e);
        return false;
    }
}

// ── FR-FLV: 面間 D&D host 端のロジック本体（bridge 台帳 #13-16 — ADRL-0073 rev 2） ──

/** FR-FLV: 面間移動（複製成功 → 元 trash = INV-5）の VS Code 依存注入。 */
export interface FolderMoveDeps {
    showErrorMessage(message: string): void;
    t(key: string): string | undefined;
    /** trash 削除（workspace.fs.delete {useTrash:true}） */
    trashDelete(absPath: string, recursive: boolean): Promise<void>;
    /** 完全削除（useTrash:false）— FR-FLV-34: 移動系の trash 失敗フォールバック専用（純削除には使わない） */
    deleteFile?(absPath: string, recursive: boolean): Promise<void>;
    /** 画像 insert 用の表示 URI（asWebviewUri） */
    toDisplayUri(absPath: string): string;
    // ── FR-MSEL-02/04 / NFR-MSEL-02/03 (§4-3b / §4-4): 複数選択 D&D の batch 実行 ──
    // 🔴 optional にしているのは既存の単一経路の呼び出しを壊さないため。**batch 経路では必須**
    //（未注入なら `runBatchTransfer` の既定に落ちず ゲートを迂回するので、batch 関数の冒頭で検査する）
    /** 201〜2000 件の確認 modal（false = 取り込まない） */
    confirmLarge?(totalCount: number): Promise<boolean> | boolean;
    /**
     * FR-FDP-09 / NFR-FDP-06（TASK-08）: 「何が動いたか」の集計内訳通知。
     * undo が無い面なので、これがユーザーの唯一の手がかりになる（optional = 既存の単一経路を壊さない）。
     */
    showInformationMessage?(message: string): void;
    /** 2000 件超の上限通知（1 回だけ） */
    notifyLimitExceeded?(error: 'too_many' | 'too_deep'): void;
    /** 集計通知（**1 回だけ**。全成功なら呼ばれない） */
    notifyOutcome?(outcome: BatchOutcome): void;
}

const FOLDER_VIEW_IMAGE_EXT = /\.(png|jpe?g|gif|svg|webp)$/i;

/** 元実体を trash（best-effort — 失敗しても複製済みなのでデータ損失なし。ログのみ）。@returns 消せたか（ゴミ箱か完全削除のフォールバック） */
/** relPath（'' = root）の親 dir 相対を返す（notes-folder-view.js の parentRelOf と同義の host 版） */
function parentRelOf(relPath: string): string {
    return relPath.indexOf('/') >= 0 ? relPath.slice(0, relPath.lastIndexOf('/')) : '';
}

/** folder view fs 操作の失敗通知（例外は message のみ整形して埋め込む — 生 `${e}` を出さない） */
function notifyOperationFailed(
    deps: { showErrorMessage: (m: string) => void; t: (k: string) => string | undefined },
    e: unknown
): void {
    const detail = e instanceof Error ? e.message : String(e);
    deps.showErrorMessage(deps.t('folderViewOperationFailed') || `Operation failed: ${detail}`);
}

/**
 * 動かした本体（移動先への複製を確かめた md・HTML・ファイル）をゴミ箱へ。ゴミ箱が使えなければ FR-FLV-34 / ADRL-FVR-2 の完全削除へ
 * 切り替える（本体だけ — 移動先に写しがある）。一緒に運んだ資産には使わない（spec 20261207-1323 D6 — 資産はゴミ箱だけ。
 * 残る参照の数え違いで消すと戻せない — CV-1）
 * spec 20261207-1323（2026-12-08 追記 / CRS-AC-7）: 完全に消す前に、移動先の写し（copy）が (1) 元と別の実体で (2) 中身が元と同じかを
 * 確かめる（verifyMovedCopy）。どちらかが合わない・確かめられない・写しを渡されていないなら消さずに元を残して知らせる。
 * ゴミ箱へ移す経路は今までどおり（確かめない — 戻せる）。
 * export はテスト（cleanup-delete-paths の CRS-AC-7 — 移動の経路からは作れない「写しが元そのもの」を直に渡す）のため。
 * 呼ぶのは移動の後始末（cleanupFvMoveSource・finalizeSourceSide）だけ
 */
export async function trashSourceBestEffort(deps: FolderMoveDeps, absPath: string, copy: MovedCopy | null): Promise<boolean> {
    try {
        await deps.trashDelete(absPath, false);
        return true;
    } catch (e) {
        // FR-FLV-34 / ADRL-FVR-2（ユーザー裁定 2026-08-21 — W2 裁定の部分改訂）: 本関数の呼び出し面は
        // 制御フロー上すべて「dest への複製成功後」= 完全削除してもデータは dest に実在。trash 不能環境
        //（vscode server 等）で「移動が複製になる」縮退を解消する。純削除（Delete/Rename）は対象外。
        if (deps.deleteFile) {
            // spec 20261207-1323（2026-12-08 追記）: 「データは dest に実在」を消す直前に確かめる。大文字小文字だけ違う名前・symlink・
            // hard link の先が元そのもの（消すと何も残らない）、写しが切れている・書き換わった・元が写したあとに書き換わった、のどれでも消さない
            const check = await verifyMovedCopy(absPath, copy);
            if (!check.ok) {
                console.warn('[Notes] folder view move: trash unavailable and the copy at the destination could not be verified — original kept:',
                    check.reason, absPath, copy ? copy.absPath : '(no copy)');
                try {
                    deps.showErrorMessage(
                        (deps.t('folderViewMoveCopyUnverified')
                            || 'Moved copy created, but Trash is unavailable and the copy could not be verified as a separate file with the same content, so the original was kept: ')
                        + path.basename(absPath)
                    );
                } catch { /* 通知自体の失敗は握る（元は残っている） */ }
                return false;
            }
            try {
                await deps.deleteFile(absPath, false);
                console.warn('[Notes] folder view move: trash unavailable — source removed permanently (copy verified at dest):', absPath);
                return true; // 移動成立（通知不要）
            } catch (e2) {
                console.error('[Notes] folder view move: permanent-delete fallback also failed:', e2);
            }
        }
        // W2（2026-08-18）: silent 握り禁止 — 「コピーは作成済み・元の削除に失敗」を可視化して元は残す
        console.error('[Notes] folder view move: source trash failed (copy already done, no data loss):', e);
        try {
            deps.showErrorMessage(
                (deps.t('folderViewTrashFailed') || 'Moved copy created, but failed to move the original to Trash: ')
                + path.basename(absPath)
            );
        } catch { /* 通知自体の失敗は握る（本体は既に完了） */ }
        return false;
    }
}

/**
 * FR-ACD-01（sprint 20260822-051129 — ユーザー裁定）: fv 起点 md 移動の source 側削除フェーズ。
 * - 全成功条件: copyFailed が 1 件でもあれば **md 含め何も削除しない**（部分成功での削除はデータ不整合）
 * - 削除対象 = 実際に複製された資産（report.copied）のみ。missing/containment-skip（skipped）は対象外
 * - spec 20261207-1323-cleanup-reference-safety D1 / D4 / D6（CV-1）: 残る参照は正典 census（notes-asset-mover.planSourceCleanup —
 *   linkedfd の中の md・HTML・canvas・.out を全部読む。md の生の HTML・canvas の画像とカード・.out の node の画像・添付も数える）で数え、
 *   どれも使っていない資産だけをゴミ箱へ。今までは md と HTML しか読まず、同じフォルダの canvas・.out が使う画像を消していた。
 *   数えきれない（読めない文書・大きすぎるフォルダ）ときは資産を全部残して知らせる。
 * - 資産はゴミ箱だけ（ゴミ箱が使えなければ残して知らせる — D6。完全に消すフォールバックは使わない）。動かした md・HTML 本体は
 *   今までどおり trashSourceBestEffort（ADRL-FVR-2: 移動先に写しを確かめた本体だけ、ゴミ箱が無い環境では完全に消す）。本体を
 *   消せなかったら資産には触らない（本体がまだ資産を使っている）
 * - note 起点（MoveIn/MoveFromMd）・cross-note は従来どおり温存（本関数を呼ばない）
 * - spec 20261119-1746-html-asset-import D8: HTML の移動も同じ形（srcAbs = 動かす HTML・report = transferHtmlWithAssets の report）。
 *   一緒に運んだ md・HTML（report.copied の md・HTML）は残る参照の起点にしない（ほかの md・HTML・canvas・.out が指していれば残す）
 * - spec 20261119-1746（data-safety F2 / regressions F4）: 同じ linkedfd の中の移動は followLinks: 'embedded' で運ぶので、
 *   report.copied は埋め込まれるもの（画像・CSS・script・フォント・iframe）だけ。`<a href>` の先のページは運ばず・消さない。
 *   htmlOutcomes（この移動で運んだ HTML の結果 — md の 📎 の HTML を含む）に failed・truncated があれば部分失敗 = 何も消さない
 * - spec 20261207-1323（2026-12-08 追記 / CRS-AC-7）: copy = 移動先に作った本体の写し（ゴミ箱が使えないとき、完全に消す前に
 *   trashSourceBestEffort が確かめる。md・HTML はリンクを書き換えて写すので、写す関数が残した BodyDigest と比べる）
 */
async function cleanupFvMoveSource(
    deps: FolderMoveDeps,
    rootAbs: string,
    srcAbs: string,
    copy: MovedCopy | null,
    report: MdPasteAssetReport,
    htmlOutcomes?: HtmlAssetOutcome[]
): Promise<{ partialFail: boolean }> {
    if (report.copyFailed.length > 0 || htmlOutcomesIncomplete(htmlOutcomes)) {
        console.error('[Notes] fv move: partial attachment copy failure — source untouched:', report.copyFailed);
        deps.showErrorMessage(
            (deps.t('folderViewMovePartialFail') || 'Moved copy created, but some attachments failed to copy — original files were kept: ')
            + path.basename(srcAbs)
        );
        // TASK-18 (QUAL-6): batch 経路が「成功」に数えないよう部分失敗を戻り値でも伝える
        // （通知の抑止だけでは集計に穴が残り、利用者が失敗を検知できない）
        return { partialFail: true };
    }
    // md・HTML 本体（残る参照を数える前 — 上の data-safety F2）。本体を消せなかった（知らせ済み）なら資産はそのまま（本体がまだ使っている）
    if (!(await trashSourceBestEffort(deps, srcAbs, copy))) { return { partialFail: false }; }
    const plan = planSourceCleanup({ root: rootAbs, kind: 'folder', subjects: [srcAbs], candidates: report.copied.map((p) => ({ absPath: p })) });
    if (plan.problems.length > 0) {
        console.warn('[Notes] fv move: the linked folder could not be checked completely — accompanied assets kept (safe side):', plan.problems);
        deps.showErrorMessage(sourceCleanupWarnings('folder-move', rootAbs, { ...emptyCleanupReport(), problems: plan.problems }, path.basename(srcAbs)).join(' '));
        return { partialFail: false };
    }
    const failed: string[] = [];
    for (const c of plan.remove) {
        try {
            await deps.trashDelete(c.absPath, false);
        } catch (e) {
            console.error('[Notes] fv move: an accompanied asset could not be moved to the trash (kept):', c.absPath, e);
            failed.push(c.absPath);
        }
    }
    if (failed.length > 0) {
        deps.showErrorMessage((deps.t('folderViewTrashFailed') || 'Moved copy created, but failed to move the original to Trash: ')
            + failed.map((p) => path.relative(rootAbs, p) || path.basename(p)).join(', '));
    }
    return { partialFail: false };
}

/** spec 20261119-1746（data-safety F2）: 運んだ HTML の結果に、コピーできなかった・上限で運ばなかった参照があるか */
function htmlOutcomesIncomplete(items?: HtmlAssetOutcome[]): boolean {
    return (items || []).some((o) => !!o && !!o.result && (o.result.truncated || o.result.failed.length > 0));
}

/**
 * spec 20261119-1746（data-safety F2 / regressions F4）: 元と先がどれも同じ linkedfd（root）の中なら 'embedded'
 * （`<a href>` の先のページは運ばず元のファイルを指す — 移動の後始末でリンク先のページを巻き込まない）。
 * linkedfd をまたぐ・Fractal との間は 'all'（D7: リンク先も運ぶ）。判定は host が実パスで行う（linkedfdRootOf）
 */
function fvFollowLinks(root: string, paths: Array<string | null | undefined>): 'all' | 'embedded' {
    const r = linkedfdRootOf([root], root);
    if (!r) { return 'all'; }
    return paths.every((p) => !!p && linkedfdRootOf([root], p) === r) ? 'embedded' : 'all';
}

/**
 * spec 20261119-1746（data-safety F2）: linkedfd の経路で file 実体を 1 つ運ぶ。copyFileEntity と同じ契約（成功 = 運んだ先 /
 * 失敗 = null・元は無傷）で、HTML のときだけ followLinks を渡す（'all' は copyFileEntity そのもの）
 * bodyDigest = HTML 本体を書き換えて写したときの「読んだ元」「書いた写し」（CRS-AC-7 — 完全に消す前の確かめに使う。opt-in）
 */
function copyFvFileEntity(
    srcAbs: string,
    dest: HtmlDest,
    preferredName: string,
    opts: { sourceRoots: string[]; report?: MdPasteAssetReport; followLinks: 'all' | 'embedded'; bodyDigest?: BodyDigest }
): { destAbs: string; newName: string; html: HtmlTransferResult | null } | null {
    if (opts.followLinks === 'all' || !(isHtmlFileName(preferredName || srcAbs) || isHtmlFileName(srcAbs))) {
        return copyFileEntity(srcAbs, dest, preferredName, { sourceRoots: opts.sourceRoots, report: opts.report, bodyDigest: opts.bodyDigest });
    }
    try {
        const r = transferHtmlWithAssets(srcAbs, dest, {
            preferredName, sourceRoots: opts.sourceRoots, report: opts.report, followLinks: 'embedded', bodyDigest: opts.bodyDigest,
        });
        return { destAbs: r.destHtmlPath, newName: r.newName, html: r };
    } catch {
        return null;
    }
}

/**
 * spec 20261119-1746-html-asset-import: linkedfd の経路（paths.md の L1〜L11）で運んだ HTML の結果の受け皿。
 * 知らせるのは 1 回の操作で 1 回: batch が受け皿（outer）を渡したら成功した分をそこへ積むだけ（batch がループの後に
 * notifyHtmlAssetResults を 1 回呼ぶ）、渡されない単発の操作は commit で自分の分を 1 回知らせる。
 * commit は成功したときだけ呼ぶ（失敗した操作は失敗の通知が別に出ている）。
 */
function fvHtmlSink(outer?: HtmlAssetOutcome[]): { items: HtmlAssetOutcome[]; commit(): void } {
    const items: HtmlAssetOutcome[] = [];
    return {
        items,
        commit: () => {
            if (outer) { outer.push(...items); } else { notifyHtmlAssetResults(items); }
            items.length = 0;
        },
    };
}

// ── FR-MSEL: 複数選択 D&D の batch 基盤（§4-1 / §4-3b / §4-4） ──

/** FR-MSEL-02 (§4-1): batch payload。旧形式（単一オブジェクト）も 1 件として読む。 */
export interface BatchPayload<T> {
    v?: number;
    items?: T[];
}

/**
 * FR-MSEL-02 / NFR-NDA-03 (§4-1): batch payload を後方互換で読む。
 *
 * `{ v:1, items:[…] }`（新）と `{ id:'abc' }`（旧・単一）の両方を受ける。
 * これにより**既存の単一 drop の TC が無変更で green のまま**になる（破壊半径の最小化）。
 *
 * ⚠️ 呼び出し側は `getData` + `JSON.parse` を **`await` の前に同期で終える**こと
 * （drag data store が read-only mode を失い getData が空になる — NFR-NDA-03）。
 */
export function readBatchItems<T>(parsed: BatchPayload<T> | T | null | undefined): T[] {
    if (!parsed) { return []; }
    const p = parsed as BatchPayload<T>;
    if (Array.isArray(p.items)) { return p.items.filter((x) => !!x); }
    return [parsed as T];
}

/** FR-MSEL-04 / NFR-MSEL-03 (§4-4): batch 実行の集計結果（通知は 1 回だけ）。 */
export interface BatchOutcome {
    succeeded: number;
    failed: number;
    skipped: number;
    /** skip / fail の理由ごとの件数（通知文の材料）。 */
    reasons: Record<string, number>;
}

/**
 * FR-MSEL-04 / NFR-MSEL-02 / NFR-MSEL-03 (§4-3b / §4-4): batch を **アイテム毎独立**に実行する。
 *
 * - 件数ゲート（`checkBatchLimit`）を**実行前**に通す。`'abort'` / `'cancel'` は **0 件処理**
 * - 1 件の失敗は他に波及しない（**rollback なし**）。`transferOne` 内の全成功ゲート
 *   （FR-ACD-01 の md 1 本単位）は**そのまま維持**する
 * - 通知は最後に **1 回だけ**（`notifyOutcome`）
 *
 * 🔴 **禁止パターンを実装していない**（generator_failures 2026-08-22）:
 * ```
 * let allOk = true;
 * for (…) { if (!copy(item)) allOk = false; }
 * for (…) { if (allOk) del(item); }    // ← #2 の copy 失敗で #2 が消える
 * ```
 * 本実装は copy と delete を **同じ 1 件のイテレーション内**で完結させるので、
 * ある item の失敗が別の item の source を消すことは構造的に起こらない。
 */
/**
 * FR-CBD-04 rev1 / NFR-CBD-04 / ADRL-0121（reviewer iteration 1 SEC-1）:
 * **clipboard 由来の `.out` パスを host のファイル読取に直接渡さないための containment。**
 *
 * G（outliner clip → linkedfd cmd+v）は `data-outliner-clipboard` を **OS clipboard の `text/html`**
 * から正規表現で拾う。`text/html` はブラウザ / Office / メール等ほぼ全アプリがリッチテキストコピー時に
 * populate する**汎用 MIME** なので、外部由来の HTML に偽の `sourceOutFileKey` を仕込める。
 * 旧実装（`outFileKey.endsWith('.out') && fs.existsSync(...)`）は**実在する任意の絶対 `.out`** を
 * 受理していたため、paste 1 回で任意の `.out` を読んで linkedfd に書き出せた。
 *
 * コピー元の真実は **`OutlinerClipboardStore` の `sourceOutDir`**（outliner の copy/cut ごとに
 * extension 自身が `saveOutlinerClipboard` 経由で記録している）。既存の cross 経路 4 本
 * （`handlePageAssetsCross` / `copyImagesCross` / `handleFileAssetCross` / `copyPageFileCross`）が
 * すべて `clipData.sourceOutDir` を使い、store が空なら `break`（silent no-op）しているのと**同じ型**に揃える。
 * G だけが 5 本目として `path.dirname(outPath)` で再導出していた不整合の解消も兼ねる。
 *
 * @param outFileKey webview から来た値。`.out` で終わる絶対パス or fileManager の id
 * @param fm `getFilePathById` を持つもの（id 指定の従来分岐用）。不要なら null
 * @returns 信頼できる絶対パス / 受理できなければ `null`（**呼び出し元は silent no-op**）
 */
/**
 * realpath を解決して同一実体かを比較する（QUAL3-1: `resolveTrustedOutPath` と
 * `trustedSrcOutDir` が同じ比較を 2 回実装していたのを 1 本に寄せた）。
 * 解決不能（不在 / broken symlink）は **false** = 遮断側に倒す。
 */
function sameRealPath(a: string, b: string): boolean {
    try { return fs.realpathSync(a) === fs.realpathSync(b); } catch { return false; }
}

export function resolveTrustedOutPath(
    outFileKey: string,
    fm: { getFilePathById(id: string): string; getCurrentFilePath?(): string | null } | null,
): string | null {
    if (!outFileKey) { return null; }

    // ── id 指定（`.out` で終わらない）= 従来の正規経路。fileManager の解決に委ねる ──
    if (!/\.out$/i.test(outFileKey)) {
        const byId = fm ? fm.getFilePathById(outFileKey) : '';
        return byId || null;
    }

    // ── 絶対パス指定 = clipboard 由来の可能性がある経路 ──
    // 信頼できる `.out` の集合を作り、**厳密一致（realpath 比較）**で照合する。
    // ディレクトリ単位の clamp では同一フォルダ内の無関係な別 `.out` を読めてしまう（SEC-6）。
    let target: string;
    try { target = fs.realpathSync(outFileKey); } catch { return null; }   // 不在 / broken symlink → 遮断

    // 信頼源は **2 つだけ**（rev2 / reviewer iteration 3 SEC-7）:
    //   ① store が記録した「copy / cut の対象だった `.out` そのもの」
    //   ② **この面が現在開いている `.out`**（`fileManager.getCurrentFilePath()`）
    //
    // 🔴 rev1 は第 3 の信頼源として「workspace 中で開いている全 `.out`」（`openOutPaths`）を受けていたが、
    //    これは **偽造 clipboard trigger にとっても有効な受理条件**になり SEC-1 の脅威モデルを再拡大していた
    //    （victim が別タブで `secret.out` を開いているだけで偽造 paste が通る）。
    //    D&D（DESIGN-4）を閉じるのに必要なのは ② だけ — D&D の payload は `outFileKey: currentOutFileKey` で、
    //    それは定義上「この面が開いている `.out`」なので ② に一致する。よって第 3 の信頼源は撤去した。
    const trusted: string[] = [];
    const clip = OutlinerClipboardStore.peek();
    if (clip && clip.sourceOutFilePath) { trusted.push(clip.sourceOutFilePath); }
    if (fm && typeof fm.getCurrentFilePath === 'function') {
        const cur = fm.getCurrentFilePath();
        if (cur) { trusted.push(cur); }        // 拡張子判定は上の `/\.out$/i` 分岐で既に済んでいる（QUAL3-2）
    }
    for (const cand of trusted) {
        if (sameRealPath(cand, target)) { return target; }
    }
    return null;
}

/**
 * ADRL-0121: G / D&D が使う `srcOutDir` は **store の `sourceOutDir`** を優先する
 * （clipboard 由来のパスから `path.dirname` で再導出しない）。store が無い trigger（D&D 単体）では
 * 呼び出し元が既に `resolveTrustedOutPath` で信頼済みの `outPath` を持っているので、その親で足りる。
 */
export function trustedSrcOutDir(outPath: string): string {
    const clip = OutlinerClipboardStore.peek();
    if (clip && clip.sourceOutFilePath && sameRealPath(clip.sourceOutFilePath, outPath)) {
        return clip.sourceOutDir || path.dirname(outPath);
    }
    return path.dirname(outPath);
}

export async function runBatchTransfer<T>(
    items: T[],
    transferOne: (item: T) => Promise<{ ok: boolean; reason?: string }>,
    deps: {
        confirmLarge(totalCount: number): Promise<boolean> | boolean;
        notifyLimitExceeded(error: 'too_many' | 'too_deep'): void;
        /** 集計通知（**1 回だけ**呼ばれる。succeeded === items.length なら呼ばない実装でもよい） */
        notifyOutcome(outcome: BatchOutcome): void;
        limits?: { maxFiles?: number; confirmThreshold?: number };
        /**
         * FR-FDP-08（TASK-08）: ゲートに渡す**実件数**。フォルダ item は「1 件」ではなく
         * 中身の実ファイル数で数える必要がある（フォルダ 1 個に 5000 ファイルあると
         * `items.length` は 1 で 2000 件の中断ゲートを素通りしてしまう）。
         * 走査は呼び出し側が `walkFolderCount`（純関数）で行い、その合算をここへ渡す。
         * **`checkBatchLimit` の呼び出し箇所は増やさない**（既存の配線 2 箇所を守る = TC-CON-2）。
         */
        totalCountOverride?: number;
    }
): Promise<{ verdict: BatchLimitVerdict; outcome: BatchOutcome }> {
    const outcome: BatchOutcome = { succeeded: 0, failed: 0, skipped: 0, reasons: {} };
    if (items.length === 0) { return { verdict: 'ok', outcome }; }

    const gateCount = typeof deps.totalCountOverride === 'number' && deps.totalCountOverride > 0
        ? deps.totalCountOverride : items.length;
    const verdict = await checkBatchLimit(gateCount, deps);
    // 'abort' / 'cancel' = **1 件も処理しない**（部分実行しない = FR-MSEL-04 の受け入れ条件）
    if (verdict !== 'ok') { return { verdict, outcome }; }

    for (const item of items) {
        try {
            const r = await transferOne(item);
            if (r.ok) {
                outcome.succeeded += 1;
            } else {
                outcome.skipped += 1;
                const key = r.reason || 'unknown';
                outcome.reasons[key] = (outcome.reasons[key] || 0) + 1;
            }
        } catch (e) {
            outcome.failed += 1;
            const key = e instanceof Error ? e.message : 'error';
            outcome.reasons[key] = (outcome.reasons[key] || 0) + 1;
            console.warn('[Notes] batch transfer item failed:', e);
        }
    }
    // NFR-MSEL-03: 通知は 1 回だけ（アイテム毎に通知を出さない）
    if (outcome.failed > 0 || outcome.skipped > 0) { deps.notifyOutcome(outcome); }
    return { verdict, outcome };
}

/**
 * FR-DCP-01/02/03 (§1-2 / ADRL-0106): 面間転送の source 側後処理を**唯一の分岐点**に集める。
 *
 * `mode` は**呼び出し面のリテラルで固定**する（設定・引数で可変にしない）。可変にすると
 * どの方向が複製かが実行時にしか分からず、番人 TC が意味論を pin できなくなる。
 *
 * - `'duplicate'` … 何もしない（fv⇄note ツリーの 2 方向。両面に実体が残る）
 * - `'move'`      … 複製成功後に source を trash（fv 内 / fv⇄sidepanel md。ADRL-0102 / FR-DCP-03）。
 *   ただし spec 20261027-1556-linkedfd-copy-only D1/D2 により、**linkedfd と Fractal の境界をまたぐなら
 *   `'move'` でも何もしない**（`sourceSideCrossesLinkedfd`）。'move' が効くのは同じ linkedfd の中だけ
 *
 * @returns `removed` = source 側から取り除いた実体の件数（0 = 複製）
 */
/**
 * spec 20261027-1556-linkedfd-copy-only D2: `finalizeSourceSide` の境界判定。
 * - fvSource: 転送先（`dstAbs`）が同じ linkedfd root の中なら linkedfd 内の移動。外（note / 別 linkedfd /
 *   不明）なら境界をまたぐ
 * - mdAnchorSource: 転送先 = `root`（linkedfd）。リンク先の実体と元 md の両方が同じ root の中なら
 *   linkedfd 内の移動。どちらかが外（= Fractal 側の md）なら境界をまたぐ
 * - noteSource: note 側の項目を linkedfd へ渡す経路だけなので、常に境界をまたぐ
 */
function sourceSideCrossesLinkedfd(ctx: {
    fvSource?: { root: string; srcAbs: string };
    noteSource?: unknown;
    mdAnchorSource?: { root: string; srcAbs: string; sourceMdPath: string };
    dstAbs?: string;
}): boolean {
    if (ctx.noteSource) { return true; }
    if (ctx.fvSource && crossesLinkedfdBoundary([ctx.fvSource.root], ctx.fvSource.srcAbs, ctx.dstAbs)) { return true; }
    if (ctx.mdAnchorSource) {
        const a = ctx.mdAnchorSource;
        if (crossesLinkedfdBoundary([a.root], a.srcAbs, a.root)) { return true; }
        if (crossesLinkedfdBoundary([a.root], a.sourceMdPath, a.root)) { return true; }
    }
    return false;
}

/**
 * spec 20261027-1556-linkedfd-copy-only D2: note の構造に登録された全 linkedfd を見て、
 * srcs のどれかと dst が境界の別の側にあるかを返す（またぐなら source 側の後処理 = リンク除去 /
 * ツリー項目の除去 / node の添付外しをしない）。webview の経路名や dropEffect は見ない。
 */
function crossesLinkedfd(fileManager: NotesFileManager, srcs: (string | null | undefined)[], dstAbs: string | null | undefined): boolean {
    const roots = linkedfdRootsOf(fileManager);
    if (roots.length === 0) { return false; }   // linkedfd が無い note = 境界が存在しない
    return srcs.some((s) => !!s && crossesLinkedfdBoundary(roots, s, dstAbs));
}

/**
 * W9: outliner の cut を md へ貼るとき「移動」にしてよいか（host が決める。webview の isCut は入口の合図だけ）。
 * 同じ note の中（.out の dir と貼り付け先 md がどちらもこの note の中）で、linkedfd の境界もまたがないときだけ真。
 * 別の note・linkedfd の md へは複製（元の node は cut で消えているので、元の実体は orphan として Clean Notes が回収）。
 */
export function outlinerCutCanMoveToMd(
    fileManager: NotesFileManager,
    store: { sourceOutDir: string; sourceOutFilePath?: string },
    destMdPath: string
): boolean {
    if (!store || !store.sourceOutDir || !destMdPath) { return false; }
    const mainFolder = fileManager.getMainFolderPath();
    if (isCrossNoteDrop(mainFolder, destMdPath)) { return false; }
    if (isCrossNoteDrop(mainFolder, store.sourceOutFilePath || path.join(store.sourceOutDir, '_.out'))) { return false; }
    return !crossesLinkedfd(fileManager, [store.sourceOutFilePath || store.sourceOutDir], destMdPath);
}

async function finalizeSourceSide(
    mode: 'duplicate' | 'move',
    ctx: {
        deps: FolderMoveDeps;
        /**
         * fv 側 source（fv→tree / fv 内 / fv→md）。md なら随伴資産も対象。
         * spec 20261119-1746 D8: HTML も report を渡せば同じ（md・HTML の report。null = 本体だけ）。
         * htmlOutcomes = この転送で運んだ HTML の結果（failed・truncated があれば何も消さない — data-safety F2）
         */
        fvSource?: { root: string; srcAbs: string; mdReport: MdPasteAssetReport | null; htmlOutcomes?: HtmlAssetOutcome[] };
        /** note 側 source（tree→fv）。台帳除去 + 実体 trash */
        noteSource?: { fileManager: NotesFileManager; srcItemId: string; srcKind: TreeBatchKind; srcAbs: string };
        /** md の 📎 / subpage リンク source（md → fv）。リンク除去 + 実体 trash。root = 転送先 linkedfd */
        mdAnchorSource?: {
            root: string; srcAbs: string; sourceMdPath: string; href: string; isSubpage: boolean; sender: NotesSender;
        };
        /** fvSource の転送先（境界判定に使う）。未指定は「境界をまたぐ」扱い（安全側） */
        dstAbs?: string;
        /**
         * spec 20261207-1323（2026-12-08 追記 / CRS-AC-7）: 動かした本体の移動先の写し（ゴミ箱が使えないとき、完全に消す前に
         * trashSourceBestEffort が確かめる）。md・HTML を書き換えて写したら BodyDigest を付ける。無ければ dstAbs をバイトのコピーとして
         * 確かめ、どちらも無ければ（写しの場所が 1 つに決まらない）完全には消さない
         */
        dstCopy?: MovedCopy;
    }
): Promise<{ removed: number }> {
    if (mode === 'duplicate') { return { removed: 0 }; }   // ← 唯一の分岐点
    // spec 20261027-1556-linkedfd-copy-only D1/D2: linkedfd と Fractal の境界をまたぐ転送は、
    // 呼び出し側（webview の経路・mode の字面）が 'move' と言っても複製に倒す。判定は host のここで持つ
    if (sourceSideCrossesLinkedfd(ctx)) { return { removed: 0 }; }

    const copy: MovedCopy | null = ctx.dstCopy || (ctx.dstAbs ? { absPath: ctx.dstAbs } : null);
    let removed = 0;
    if (ctx.mdAnchorSource) {
        const a = ctx.mdAnchorSource;
        // fs 正典でリンク除去 + 表示同期エコー（エコーだけで済ませない — generator_failures 2026-08-14）
        removeMdAnchorAndEcho(a.sourceMdPath, a.href, a.sender, a.isSubpage ? 'subpage' : 'file');
        // spec 20261207-1323-cleanup-reference-safety D1 / D4: リンクを外したあとも、同じ linkedfd の中のほかの md・HTML・canvas・.out が
        // 使っている実体は残す（複製 — 正典 census で数える）。数えきれなければ残して知らせる
        const plan = planSourceCleanup({ root: a.root, kind: 'folder', subjects: [], candidates: [{ absPath: a.srcAbs }] });
        if (plan.remove.length > 0) {
            await trashSourceBestEffort(ctx.deps, a.srcAbs, copy);
        } else if (plan.problems.length > 0) {
            ctx.deps.showErrorMessage(sourceCleanupWarnings('folder-move', a.root, { ...emptyCleanupReport(), problems: plan.problems }, path.basename(a.srcAbs)).join(' '));
        }
        removed += 1;
    }
    if (ctx.fvSource) {
        if (ctx.fvSource.mdReport) {
            // FR-ACD-01: md 本体 + 随伴資産の削除フェーズ（spec 20261119-1746 D8: HTML も同じ）
            await cleanupFvMoveSource(ctx.deps, ctx.fvSource.root, ctx.fvSource.srcAbs, copy, ctx.fvSource.mdReport, ctx.fvSource.htmlOutcomes);
        } else {
            await trashSourceBestEffort(ctx.deps, ctx.fvSource.srcAbs, copy);   // 非 md・非 HTML = 本体のみ
        }
        removed += 1;
    }
    if (ctx.noteSource) {
        const { fileManager, srcItemId, srcKind, srcAbs } = ctx.noteSource;
        if (srcKind === 'md') {
            fileManager.unregisterMdFromStructureOnly(srcItemId);
        } else {
            fileManager.unregisterTreeFileFromStructureOnly(srcItemId);
        }
        await trashSourceBestEffort(ctx.deps, srcAbs, copy);
        removed += 1;
    }
    return { removed };
}

/**
 * FR-FLV-20 (#14) / FR-DCP-01 (ADRL-0106): フォルダビュー → Note ツリーへの**複製**。
 * .md = registerMarkdownFile / 他 = registerTreeFile（sanitize+uniquify 合流）。
 * linkedfd 側の実体・随伴資産はそのまま残る（`finalizeSourceSide('duplicate')`）。
 */
/**
 * FR-MSEL-02 / NFR-MSEL-02/03 (§4-3b / §4-4): **linkedfd 複数選択 → note ツリー**の batch 実行。
 *
 * 🔴 **webview は 1 回だけこれを呼ぶ**（N 回ループしない）。件数ゲートは host 側にしか置けないので
 * webview が N 回呼ぶ形だとゲートを構造的に迂回する（reviewer iteration 1 SEC-1 の実害）。
 *
 * 1 件の意味論は既存 `folderViewMoveToTree` と**完全に同一**（複製 = FR-DCP-01）。
 * batch は「上限ゲート → アイテム毎独立実行 → 集計通知 1 回」だけを足す。
 */
export async function folderViewMoveToTreeBatch(
    fileManager: NotesFileManager,
    folderLinkId: string,
    items: { folderLinkId?: string; relPath: string }[],
    parentId: string | null,
    index: number,
    deps: FolderMoveDeps,
    sender: NotesSender
): Promise<{ verdict: BatchLimitVerdict; outcome: BatchOutcome }> {
    const list = Array.isArray(items) ? items.filter((x) => x && x.relPath !== undefined) : [];
    let cursor = index;
    // NFR-MSEL-03 / B-5 / INV-9（TASK-10）: **通知抑止 3 点セット**を適用する（正典 = `folderViewMoveBatch`）。
    // これで batch 3 本すべてが同じ形（per-item トーストを出さない + 一覧再送はループ後 1 回）になる。
    const quietDeps: FolderMoveDeps = Object.assign({}, deps, { showErrorMessage: () => { /* 集計通知 1 回に委ねる */ } });
    let listResent = false;
    const parents = new Set<string>();
    const quietSender: NotesSender = {
        postMessage: (message: unknown) => {
            const t = (message as { type?: string } | null)?.type;
            if (t === 'folderViewListResult') { listResent = true; return; }
            sender.postMessage(message);
        },
    };
    const htmlResults: HtmlAssetOutcome[] = [];   // spec 20261119-1746: batch = 1 回の操作。HTML の通知はループの後に 1 回
    const r = await runBatchTransfer(list, async (item) => {
        const lid = item.folderLinkId || folderLinkId;
        parents.add(parentRelOf(item.relPath));
        // ★ 1 件の処理は既存の単一経路をそのまま呼ぶ（意味論を二重実装しない）
        const ok = await folderViewMoveToTree(fileManager, lid, item.relPath, parentId, cursor, quietDeps, quietSender, { htmlResults });
        if (ok) { cursor += 1; }
        return { ok, reason: ok ? undefined : 'transfer_failed' };
    }, batchDepsOf(deps));
    notifyHtmlAssetResults(htmlResults);
    if (listResent) {
        parents.forEach((rel) => { sendFolderViewList(fileManager, folderLinkId, rel, sender); });
    }
    return r;
}

/**
 * FR-MSEL-04 / NFR-MSEL-02/03 (§4-3b / §4-4): **note ツリー複数選択 → linkedfd**の batch 実行。
 * 1 件の意味論は既存 `folderViewMoveIn` と同一（複製 = FR-DCP-02）。
 */
export async function folderViewMoveInBatch(
    fileManager: NotesFileManager,
    folderLinkId: string,
    dstDirRelPath: string,
    // FR-FDP-03 / ADRL-0125（TASK-04）: 無検証の文字列種別を union の kind に寄せ、
    // 型 2 系統の併存を解消した（旧実装だけが `TreeBatchItem` を使っていなかった）。
    items: { srcKind: TreeBatchKind; srcItemId: string }[],
    deps: FolderMoveDeps,
    sender: NotesSender
): Promise<{ verdict: BatchLimitVerdict; outcome: BatchOutcome }> {
    // W11: 扱えない種類（ツリーの clipboard から来る `.out` 等）は黙って落とさず、理由付きで集計通知に載せる
    //（D&D は送り手が .out を外すので従来どおり届かない）
    const list = (Array.isArray(items) ? items : []).filter((x) => x && x.srcItemId);
    // NFR-MSEL-03 / B-5（TASK-04）: **通知抑止 3 点セット**を適用する。
    // 正典は `folderViewMoveBatch`（同ファイル）で、この関数は deps / sender を素通ししていたため
    // per-item トーストと一覧再送が件数ぶん出ていた。新方式は発明せず既存の形をそのまま流用する。
    const quietDeps: FolderMoveDeps = Object.assign({}, deps, { showErrorMessage: () => { /* 集計通知 1 回に委ねる */ } });
    let listResent = false;
    const quietSender: NotesSender = {
        postMessage: (message: unknown) => {
            const t = (message as { type?: string } | null)?.type;
            if (t === 'folderViewListResult') { listResent = true; return; }   // ループ後に 1 回だけ送る
            sender.postMessage(message);
        },
    };
    const htmlResults: HtmlAssetOutcome[] = [];   // spec 20261119-1746: batch = 1 回の操作。HTML の通知はループの後に 1 回
    const r = await runBatchTransfer(list, async (item) => {
        const kind = asTreeBatchKind(item.srcKind);
        if (!kind) { return { ok: false, reason: 'kind_unsupported' }; }
        // spec 20261201-1713-canvas: canvas は linkedfd へ運ばない（ツリーの clipboard から来る。失敗ではなく理由付きで外す）
        if (kind === 'canvas') { return { ok: false, reason: 'kind_unsupported' }; }
        const ok = await folderViewMoveIn(fileManager, folderLinkId, dstDirRelPath, kind, item.srcItemId, quietDeps, quietSender, { htmlResults });
        return { ok, reason: ok ? undefined : 'transfer_failed' };
    }, batchDepsOf(deps));
    notifyHtmlAssetResults(htmlResults);
    if (listResent) { sendFolderViewList(fileManager, folderLinkId, dstDirRelPath, sender); }
    return r;
}

/**
 * §4-3b: `FolderMoveDeps` から batch 用 deps を取り出す。
 *
 * 🔴 未注入なら**そのまま throw させず、安全側（= 上限で中断）に倒す**:
 * `confirmLarge` が無いと 201 件超が無確認で走ってしまうため、`false` を返す実装で埋める
 * （= キャンセル扱い = 0 件処理）。`notifyLimitExceeded` / `notifyOutcome` は no-op で埋める。
 * provider 側は 3 つとも注入するので、この既定に落ちるのは配線漏れのサイン。
 */
/**
 * FR-MSEL-04 / NFR-MSEL-02/03 (§4-3b / §4-4 / TASK-35): **note tree → outliner / md** の batch 実行。
 *
 * 🔴 TASK-29 は fv⇄tree の 2 方向しか直さず、FR-MSEL-04 が定義する残り 2 面
 * （outliner / md）は N 回ループのままだった（reviewer iteration 2 SEC-3）。
 * この runner を通すことで **3 面すべて**が同じ「上限ゲート → アイテム毎独立 → 集計通知 1 回」に揃う。
 *
 * `transferOne` には**既存の単一経路の platform 呼び出しをそのまま**渡す（意味論を二重実装しない）。
 *
 * 🔴 **`transferOne` は成否（`boolean`）を返さなければ集計が成立しない**
 * （reviewer iteration 3 QUAL3-1 / SEC-5 = TASK-38）。委譲先が `void` 返し + 内部 try/catch で
 * 失敗を握り潰す実装だと、ここで例外を観測できず常に成功扱いになり `outcome.failed` が
 * 恒久的に 0 になる → 通知条件（`runBatchTransfer` の `failed > 0 || skipped > 0`）が
 * 構造的に真にならず **NFR-MSEL-03 の集計通知が 1 度も発火しない**。
 * `false` を返した item は失敗として数える（`undefined` = 旧 void 契約は成功扱い = 後方互換）。
 *
 * ⚠️ outliner 宛ての `notesImportMdIntoOut` は 1 回ごとに `.out` 全体を read → parse → write するため
 * N 件で **O(N²) の I/O** になる。上限ゲートはここで特に重要。
 */
/**
 * §4-2 rev2（TASK-45）: webview 由来の結合 batch items を検証・正規化する。
 *
 * FR-FDP-03 / INV-2 / ADRL-0125（TASK-04）: kind は **md / file / folder** の 3 種。
 * 旧実装は allowlist の `continue` で未知 kind を**黙って捨てて**いた（入力 N に対して
 * 処理 + 通知の合計が N に届かない = B-6 の host 側実体）。
 * 未知 kind は捨てるが `onRejected` で**必ず検出させる**（呼び出し側が集計通知に載せる）。
 */
export function normalizeTreeBatchItems(
    raw: unknown,
    onRejected?: (raw: unknown, reason: 'unknown_kind' | 'missing_id') => void
): TreeBatchItem[] {
    if (!Array.isArray(raw)) { return []; }
    const out: TreeBatchItem[] = [];
    for (const x of raw as Array<Record<string, unknown>>) {
        if (!x) { onRejected?.(x, 'unknown_kind'); continue; }
        const kind = x.kind;
        if (kind !== 'md' && kind !== 'file' && kind !== 'folder' && kind !== 'canvas') { onRejected?.(x, 'unknown_kind'); continue; }
        if (!x.id) { onRejected?.(x, 'missing_id'); continue; }
        const filePath = typeof x.filePath === 'string' ? x.filePath : null;
        const id = String(x.id);
        switch (kind) {
            case 'md': out.push({ kind: 'md', id, filePath }); break;
            case 'file': out.push({ kind: 'file', id, filePath }); break;
            case 'folder': out.push({ kind: 'folder', id, filePath }); break;
            case 'canvas': out.push({ kind: 'canvas', id, filePath }); break;
            default: return assertNeverKind(kind);   // 網羅検査（kind を足したらここで落ちる）
        }
    }
    return out;
}

export async function runPlatformBatch<T>(
    items: T[],
    // FR-FDP-07（TASK-04）: `{ ok:false, reason }` を返せるようにした（additive）。
    // 「受け手が扱えない種別」を **失敗ではなく理由付き除外**として集計通知に載せるため。
    transferOne: (item: T) => Promise<void | boolean | { ok: boolean; reason?: string }> | void | boolean | { ok: boolean; reason?: string },
    deps: {
        confirmLarge?(totalCount: number): Promise<boolean> | boolean;
        notifyLimitExceeded?(error: 'too_many' | 'too_deep'): void;
        notifyOutcome?(outcome: BatchOutcome): void;
    }
): Promise<{ verdict: BatchLimitVerdict; outcome: BatchOutcome }> {
    return runBatchTransfer(items, async (item) => {
        const r = await transferOne(item);
        // 委譲先が明示的に false を返したら失敗として集計する（throw しない握り潰し型への対応）
        if (r && typeof r === 'object' && typeof (r as { ok?: unknown }).ok === 'boolean') {
            const o = r as { ok: boolean; reason?: string };
            return o.ok ? { ok: true } : { ok: false, reason: o.reason || 'transfer_failed' };
        }
        return r === false ? { ok: false, reason: 'transfer_failed' } : { ok: true };
    }, {
        // 未注入なら安全側（= 上限で中断）に倒す（batchDepsOf と同じ方針）
        confirmLarge: (n: number) => (typeof deps.confirmLarge === 'function' ? deps.confirmLarge(n) : false),
        notifyLimitExceeded: (e) => { deps.notifyLimitExceeded?.(e); },
        notifyOutcome: (o) => { deps.notifyOutcome?.(o); },
    });
}

function batchDepsOf(deps: FolderMoveDeps): {
    confirmLarge(totalCount: number): Promise<boolean> | boolean;
    notifyLimitExceeded(error: 'too_many' | 'too_deep'): void;
    notifyOutcome(outcome: BatchOutcome): void;
} {
    return {
        confirmLarge: (n: number) => (typeof deps.confirmLarge === 'function' ? deps.confirmLarge(n) : false),
        notifyLimitExceeded: (e) => { deps.notifyLimitExceeded?.(e); },
        notifyOutcome: (o) => { deps.notifyOutcome?.(o); },
    };
}

/** spec 20261119-1746 D9: walkFolderEntries の平らな列 → folder-import の木（並びは walk の順。親フォルダは子より先に出る） */
function folderImportTreeOf(entries: DirWalkEntry[]): { roots: FolderImportEntry[]; dirs: Map<string, FolderImportEntry> } {
    const roots: FolderImportEntry[] = [];
    const kids = new Map<string, FolderImportEntry[]>([['.', roots]]);
    const dirs = new Map<string, FolderImportEntry>();
    for (const e of entries) {
        const list = kids.get(path.dirname(e.rel));
        if (!list) { continue; }
        const name = path.basename(e.rel);
        if (e.kind === 'dir') {
            const children: FolderImportEntry[] = [];
            const node: FolderImportEntry = { kind: 'dir', name, children };
            kids.set(e.rel, children);
            dirs.set(e.rel, node);
            list.push(node);
        } else {
            list.push(/\.md$/i.test(name) ? { kind: 'md', name, absPath: e.abs } : { kind: 'file', name, absPath: e.abs });
        }
    }
    return { roots, dirs };
}

/**
 * FR-FDP-05 / ADRL-0128（TASK-10）: linkedfd のフォルダを **note ツリーへ複製**する正典。
 *
 * 責務を 2 層に分ける:
 * - **層 1（走査）** = `walkFolderEntries`（エンジン）。symlink skip / `showHidden` 追従 /
 *   フォルダ先行の昇順を複製・件数と**共有**する。walk が root を出ないので containment（NFR-FDP-02）が成立。
 * - **層 2（台帳登録）** = 既存 API（`createFolder` / `registerExistingMdFile` / `registerTreeFile`）。
 *   台帳の形は変えない（既存の登録テストが生きる）。
 *
 * 旧 `registerFolderIntoTreeAt` の 3 欠陥をここで同時に塞ぐ:
 *   ① `statSync` 追従 + 入口 1 回だけの clamp → linkedfd root 外へ脱出しうる
 *   ② `registerMarkdownFile(content)` で本文をそのまま登録 → **フォルダ内 md の資産随伴が無い**
 *   ③ `.filter(n => !n.startsWith('.'))` が無条件 → `showHidden` ON で dotfile が黙って消える
 *
 * spec 20261119-1746-html-asset-import（paths.md L4 / D9）: HTML は registerTreeFileFromPath で参照先ごと note の
 * images/ files/ へ（containment = linkedfd root）。HTML が参照するファイル（computeHtmlClosure）は別の項目にせず
 * （HTML と一緒に運ぶ = 二重にコピーしない）、それだけが入ったフォルダも作らない（Import folder と同じ hasNonClosureDescendant）。
 * opts.htmlResults = 運んだ HTML の結果の受け皿（知らせるのは呼ぶ側）。
 */
export async function registerFolderTreeFromFs(
    fileManager: NotesFileManager,
    root: string,
    srcAbs: string,
    parentId: string | null,
    index: number,
    deps: FolderMoveDeps,
    opts?: { showHidden?: boolean; accompanyMd?: boolean; htmlResults?: HtmlAssetOutcome[] }
): Promise<{ ok: boolean; folders: number; files: number; skipped: number }> {
    const showHidden = opts?.showHidden === true;
    const accompanyMd = opts?.accompanyMd !== false;   // 既定で随伴（FR-FDP-05 の受け入れ条件）
    const { plan, entries } = await walkFolderEntries(srcAbs, { showHidden });
    if (!plan.ok) {
        // 上限超過・深すぎ・読めない → **0 件処理**（台帳に何も作らない = 既存 canon の 1 段目）
        if (plan.abort === 'too_many_files' || plan.abort === 'too_deep') {
            deps.notifyLimitExceeded?.(plan.abort === 'too_deep' ? 'too_deep' : 'too_many');
        }
        return { ok: false, folders: 0, files: 0, skipped: plan.skipped.length };
    }

    /** rel（src root 相対）→ 作った仮想フォルダ item id。'' は drop 先の親。 */
    const dirIds = new Map<string, string | null>();
    dirIds.set('', parentId);
    const cursors = new Map<string, number>();
    cursors.set('', index);

    const nextIndex = (dirRel: string): number => {
        const c = cursors.get(dirRel) ?? 0;
        cursors.set(dirRel, c + 1);
        return c;
    };
    const createFolderUnder = (dirRel: string, name: string): string | null => {
        const pid = dirIds.get(dirRel) ?? null;
        const st = fileManager.getStructure();
        const siblings = pid && st.items[pid] && (st.items[pid] as { type?: string }).type === 'folder'
            ? ((st.items[pid] as unknown as { childIds: string[] }).childIds) : st.rootIds;
        const at = nextIndex(dirRel);
        const safeIndex = Math.max(0, Math.min(at, siblings.length));
        const afterId = safeIndex > 0 ? siblings[safeIndex - 1] : null;
        const before = new Set(Object.keys(st.items));
        const after = fileManager.createFolder(name || 'folder', pid, afterId);
        const made = Object.keys(after.items).find(
            (id) => !before.has(id) && (after.items[id] as unknown as { type?: string }).type === 'folder');
        return made ?? null;
    };

    // src root 自身のフォルダを作る（`docs` を落としたら note 側に `docs` ができる）
    const rootId = createFolderUnder('', path.basename(srcAbs) || 'folder');
    if (!rootId) { return { ok: false, folders: 0, files: 0, skipped: plan.skipped.length }; }
    dirIds.set('.', rootId);
    cursors.set('.', 0);

    // spec 20261119-1746 D9: HTML が運ぶ参照先（closure ≡ 転送が運ぶ集合）。HTML が無ければ空 = 今までどおり
    const tree = folderImportTreeOf(entries);
    const htmlClosure = computeHtmlClosure(tree.roots, srcAbs);
    const onlyHtmlClosure = (dirRel: string): boolean => {
        const node = tree.dirs.get(dirRel);
        return htmlClosure.size > 0 && !!node && !hasNonClosureDescendant(node, htmlClosure);
    };

    let folders = 1; let files = 0;
    for (const e of entries) {
        const parentRel = path.dirname(e.rel) === '.' ? '.' : path.dirname(e.rel);
        const pid = dirIds.get(parentRel);
        if (pid === undefined) { continue; }   // 親が作れていない（0 件処理の残骸を作らない）
        const name = path.basename(e.rel);
        if (e.kind === 'dir') {
            if (onlyHtmlClosure(e.rel)) { continue; }   // 中身は全部 HTML の参照先（HTML と一緒に note の images/ files/ へ）
            const id = createFolderUnder(parentRel, name);
            if (id) { dirIds.set(e.rel, id); cursors.set(e.rel, 0); folders++; }
            continue;
        }
        if (htmlClosure.has(path.resolve(e.abs))) { continue; }   // D9: HTML の参照先は別の項目にしない
        try {
            if (/\.md$/i.test(name)) {
                if (accompanyMd) {
                    // ② の解消: 画像 / 📎 / subpage 閉包を note 座標へ複製しリンクを書換える。
                    // フォルダ外を指す参照は containment（`extraSourceRoots` = linkedfd root）で
                    // 複製せず原文温存（FR-FDP-05 / NFR-ACC-02b rev2）。
                    const content = fs.readFileSync(e.abs, 'utf8');
                    const title = extractFirstH1(content) || name.replace(/\.md$/i, '');
                    const r = transferMdWithAssets(
                        e.abs,
                        makeTransferCoords(mdCoords(e.abs), noteCoords(fileManager.getMainFolderPath())),
                        undefined,
                        { extraSourceRoots: [root], htmlResults: opts?.htmlResults });
                    fileManager.registerExistingMdFile(path.basename(r.newName, '.md'), title, pid, nextIndex(parentRel));
                } else {
                    const content = fs.readFileSync(e.abs, 'utf8');
                    fileManager.registerMarkdownFile(content, resolveSubpageTitle(content, name), pid, nextIndex(parentRel));
                }
            } else if (isCanvasFilePath(name)) {
                // spec 20261201-1713-canvas: .md と同じく canvas の項目に（画像は note の images/ へ写して src を書き換える。
                // containment = linkedfd root）。読めない canvas（壊れた JSON・未知の version）は今までどおり添付（同じ位置）
                const at = nextIndex(parentRel);
                if (!fileManager.importCanvasFileFromPath(e.abs, pid, at, { sourceRoots: [root] })) {
                    fileManager.registerTreeFile(name, name, pid, at, fs.readFileSync(e.abs));
                }
            } else if (isHtmlFileName(name)) {
                // spec 20261119-1746 L4: HTML は参照先ごと note の images/ files/ へ（containment = linkedfd root）。運べなければ飛ばす
                const reg = fileManager.registerTreeFileFromPath(e.abs, name, pid, nextIndex(parentRel), { sourceRoots: [root] });
                if (!reg) { continue; }
                if (reg.html) { opts?.htmlResults?.push({ name, result: reg.html }); }
            } else {
                fileManager.registerTreeFile(name, name, pid, nextIndex(parentRel), fs.readFileSync(e.abs));
            }
            files++;
        } catch (e2) {
            console.error('[Notes] registerFolderTreeFromFs skip:', e.abs, e2);
        }
    }
    return { ok: true, folders, files, skipped: plan.skipped.length };
}

export async function folderViewMoveToTree(
    fileManager: NotesFileManager,
    folderLinkId: string,
    relPath: string,
    parentId: string | null,
    index: number,
    deps: FolderMoveDeps,
    sender: NotesSender,
    // spec 20261119-1746: batch が渡す HTML の結果の受け皿（無ければこの 1 回の操作で知らせる）
    opts?: { htmlResults?: HtmlAssetOutcome[] }
): Promise<boolean> {
    const html = fvHtmlSink(opts?.htmlResults);
    const root = fileManager.resolveFolderRoot(folderLinkId);
    if (!root) {
        deps.showErrorMessage(deps.t('folderLinkBroken') || 'Linked folder not found. Re-link it first.');
        return false;
    }
    const srcAbs = safeResolveUnderFolderRoot(root, relPath);
    if (!srcAbs || !fs.existsSync(srcAbs)) { return false; }
    // FR-FDP-05 / ADRL-0128（TASK-10）: **フォルダも受理する**（旧実装はここで拒否していた）。
    // 走査 + 台帳登録は正典 `registerFolderTreeFromFs` に委譲し、意味論は複製（linkedfd 側は残す）。
    if (fs.lstatSync(srcAbs).isDirectory()) {
        const r = await registerFolderTreeFromFs(
            fileManager, root, srcAbs, parentId, index, deps,
            { showHidden: readFolderViewShowHidden(root), accompanyMd: true, htmlResults: html.items });
        if (!r.ok) { return false; }
        html.commit();
        sendFileListWithStructure(fileManager, sender);
        sendFolderViewList(fileManager, folderLinkId, parentRelOf(relPath), sender);
        return true;
    }
    const base = path.basename(srcAbs);
    let mdMoveReport: MdPasteAssetReport | null = null; // FR-ACD-01: md 分岐の複製結果（file 分岐は従来経路）
    try {
        if (/\.md$/i.test(base)) {
            const content = fs.readFileSync(srcAbs, 'utf8');
            const title = extractFirstH1(content) || base.replace(/\.md$/i, '');
            // 随伴転送（FR-ACC-02: fv 隣接座標 → note フラット座標へ変換）。台帳登録は新 md 1 件のみ
            //（closure md は台帳外 = liveness は md-link closure）。throw は外側 catch = 従来の失敗経路
            const report: MdPasteAssetReport = { copied: [], copyFailed: [], skipped: [] };
            const r = transferMdWithAssets(srcAbs, makeTransferCoords(mdCoords(srcAbs), noteCoords(fileManager.getMainFolderPath())), undefined, { extraSourceRoots: [root], report, htmlResults: html.items }); // NFR-ACC-02b rev2: linkedfd root 境界
            fileManager.registerExistingMdFile(path.basename(r.newName, '.md'), title, parentId, index);
            mdMoveReport = report;
        } else {
            // spec 20261201-1713-canvas: .canvas は .md と同じく note の canvas の項目にする（importCanvasFileFromPath — 画像は
            // note の images/ へ空いた名前で写して src を書き換える。containment = linkedfd root。リンクカードの先は運ばない）。
            // 読めない canvas（壊れた JSON・未知の version）は null → 下の添付（今までどおり）
            const canvasId = isCanvasFilePath(base)
                ? fileManager.importCanvasFileFromPath(srcAbs, parentId, index, { sourceRoots: [root] })
                : null;
            if (!canvasId) {
                // spec 20261119-1746 L4: 場所が分かるので registerTreeFileFromPath（HTML は参照先ごと note の images/ files/ へ。
                // containment = linkedfd root）。ほかは今までどおり files/ へ sanitize + uniquify してコピー。運べなければ失敗の経路へ
                const reg = fileManager.registerTreeFileFromPath(srcAbs, base, parentId, index, { sourceRoots: [root] });
                if (!reg) { throw new Error(`copy failed: ${base}`); }
                if (reg.html) { html.items.push({ name: base, result: reg.html }); }
            }
        }
    } catch (e) {
        notifyOperationFailed(deps, e);
        return false; // 登録失敗 → 元不変（INV-5）
    }
    // FR-DCP-01: linkedfd 側は残す（'duplicate'）。分岐は finalizeSourceSide の 1 箇所だけ
    await finalizeSourceSide('duplicate', { deps, fvSource: { root, srcAbs, mdReport: mdMoveReport } });
    html.commit();
    sendFileListWithStructure(fileManager, sender);
    const parentRel = parentRelOf(relPath);
    sendFolderViewList(fileManager, folderLinkId, parentRel, sender);
    return true;
}

/**
 * FR-FLV-21 (#13) / FR-DCP-02 (ADRL-0106): Note ツリー item → フォルダビューへの**複製**。
 * note 実体を dst へ複製（uniquify）。note 側の台帳 item と実体はそのまま残る
 * （`finalizeSourceSide('duplicate')`）。複製が失敗したら note 側は完全に不変（INV-5）。
 */
export async function folderViewMoveIn(
    fileManager: NotesFileManager,
    folderLinkId: string,
    dstDirRelPath: string,
    // FR-FDP-03 / ADRL-0125（TASK-04）: 単数経路も union の kind に寄せる（型 2 系統の完全解消）
    srcKind: TreeBatchKind,
    srcItemId: string,
    deps: FolderMoveDeps,
    sender: NotesSender,
    // spec 20261119-1746: batch が渡す HTML の結果の受け皿（無ければこの 1 回の操作で知らせる）
    opts?: { htmlResults?: HtmlAssetOutcome[] }
): Promise<boolean> {
    const html = fvHtmlSink(opts?.htmlResults);
    if (srcKind !== 'md' && srcKind !== 'file') {
        // folder は TASK-11（Duplicate / clipboard）と TASK-10 の経路で扱う。
        // ここ（tree → linkedfd の単数移動）は本 sprint のスコープ外なので明示的に不受理のまま。
        deps.showErrorMessage(deps.t('folderViewMoveInUnsupported') || 'Only markdown and file items can be moved here.');
        return false;
    }
    const root = fileManager.resolveFolderRoot(folderLinkId);
    if (!root) {
        deps.showErrorMessage(deps.t('folderLinkBroken') || 'Linked folder not found. Re-link it first.');
        return false;
    }
    const dstDirAbs = safeResolveUnderFolderRoot(root, dstDirRelPath);
    if (!dstDirAbs || !fs.existsSync(dstDirAbs) || !fs.statSync(dstDirAbs).isDirectory()) { return false; }
    const item: any = fileManager.getStructure().items[srcItemId];
    if (!item || item.type !== 'file') { return false; }

    let srcAbs: string | null = null;
    let preferredName = '';
    if (srcKind === 'md') {
        if (item.ext !== 'md') { return false; }
        srcAbs = fileManager.getMdFilePath(srcItemId);
        preferredName = `${NotesFileManager.sanitizeTreeFileName(String(item.title || srcItemId))}.md`;
    } else {
        if (item.ext !== 'file') { return false; }
        srcAbs = fileManager.getTreeFilePath(srcItemId);
        preferredName = item.filename || path.basename(String(srcAbs || 'file'));
    }
    if (!srcAbs || !fs.existsSync(srcAbs)) { return false; }

    let dstAbs: string | null = null;
    if (srcKind === 'md') {
        // 随伴転送（FR-ACC-02: note フラット → fv 隣接座標へ変換。images//files/ は資産がある時のみ作成）
        try {
            const r = transferMdWithAssets(srcAbs, makeTransferCoords(mdCoords(srcAbs), adjacentCoords(dstDirAbs)), preferredName, { htmlResults: html.items });
            dstAbs = r.destMdPath;
        } catch (e) {
            console.error('[fractal] transferMdWithAssets failed (folderViewMoveIn):', e); // reviewer iter1 QUAL-2 — W2 規範
            dstAbs = null;
        }
    } else {
        // spec 20261119-1746 L1: HTML は参照先ごと（HTML の隣に images/ files/。containment = note）。ほかは今までどおり uniquify コピー
        const r = copyFileEntity(srcAbs, htmlDestAdjacent(dstDirAbs), preferredName, { sourceRoots: [fileManager.getMainFolderPath()] });
        dstAbs = r ? r.destAbs : null;
        if (r && r.html) { html.items.push({ name: path.basename(srcAbs), result: r.html }); }
    }
    if (!dstAbs) {
        deps.showErrorMessage(deps.t('folderViewOperationFailed') || 'Move failed.');
        return false; // 複製失敗 → note 側不変（INV-5）
    }
    // FR-DCP-02: note 側は台帳 item も実体も残す（'duplicate'）
    await finalizeSourceSide('duplicate', { deps, noteSource: { fileManager, srcItemId, srcKind, srcAbs } });
    html.commit();
    sendFileListWithStructure(fileManager, sender);
    sendFolderViewList(fileManager, folderLinkId, dstDirRelPath, sender);
    return true;
}

/**
 * FR-FLV-22 (#15): フォルダビュー → sidepanel md 移動 + リンク挿入。
 * 種別分岐: md = 対象 md の dir へ + subpage リンク / 画像 = 保存先 images/ + 画像挿入 / 他 = files/ + 📎。
 * 保存先解決は flat-layout の正典（note md = note 共有 / note 外 md = md の隣 — FR-SD-03 合流）。
 * 順序 = 複製 → source 側後処理（finalizeSourceSide）→ リンク挿入指示（INV-3）。
 * spec 20261027-1556-linkedfd-copy-only: 対象 md が同じ linkedfd の中なら移動（元 trash）、
 * note の md など linkedfd の外なら複製（linkedfd 側の元は残る）。
 */
export async function folderViewMoveIntoMd(
    fileManager: NotesFileManager,
    folderLinkId: string,
    relPath: string,
    targetMdPath: string,
    deps: FolderMoveDeps,
    sender: NotesSender,
    // 2026-09-05 R24: 対象 md が開いていない（tree の md 行）→ editor へ post せず末尾へ追記
    // W11: mode 'copy' = linkedfd の cmd+c → md の cmd+v。同じ linkedfd の md 宛てでも元を消さない（D&D だけが移動）
    // spec 20261119-1746: htmlResults = batch が渡す HTML の結果の受け皿（無ければこの 1 回の操作で知らせる）
    opts?: { writeToDisk?: boolean; mode?: 'move' | 'copy'; htmlResults?: HtmlAssetOutcome[] }
): Promise<boolean> {
    const html = fvHtmlSink(opts?.htmlResults);
    // W11: source 側後処理の分岐は finalizeSourceSide の 1 か所のまま（copy は 'duplicate' = 何もしない）
    const finalizeMode: 'duplicate' | 'move' = (opts && opts.mode === 'copy') ? 'duplicate' : 'move';
    const emit = (line: string, msg: Record<string, unknown>): void => {
        if (opts && opts.writeToDisk) { appendLineToMd(targetMdPath, line); }
        else { sender.postMessage(msg); }
    };
    const root = fileManager.resolveFolderRoot(folderLinkId);
    if (!root) {
        deps.showErrorMessage(deps.t('folderLinkBroken') || 'Linked folder not found. Re-link it first.');
        return false;
    }
    const srcAbs = safeResolveUnderFolderRoot(root, relPath);
    if (!srcAbs || !targetMdPath || !fs.existsSync(srcAbs) || !fs.statSync(srcAbs).isFile()) { return false; }
    if (path.resolve(srcAbs) === path.resolve(targetMdPath)) { return false; } // 自分自身への drop = no-op
    const base = path.basename(srcAbs);
    const targetDir = path.dirname(targetMdPath);

    if (/\.md$/i.test(base)) {
        // md → 対象 md と同じフォルダへ移動 + subpage リンク。
        // 再オープン① W4（FR-FLV-22 / folder-view.md §6-7）: note md 宛ては cross-note 取り込みの正典
        // saveDroppedMdAsSubpage（linkMdSubpageToMd :2701-2706 と同一関数 — 隣接 uniquify 配置 +
        // resolveSubpageTitle。liveness は subpage リンクの md-link closure が担保 = TC-FLV-59 ③）に字面合流
        if (!isCrossNoteDrop(fileManager.getMainFolderPath(), targetMdPath)) {
            let content = '';
            try { content = fs.readFileSync(srcAbs, 'utf8'); } catch {
                deps.showErrorMessage(deps.t('folderViewOperationFailed') || 'Move failed.');
                return false;
            }
            // reviewer iter3 QUAL-1: saveDroppedMdAsSubpage は fs 失敗（EACCES/ENOSPC）で throw する契約 —
            // 同関数の他 3 分岐と同じ「失敗検知 → 通知 + false」パターンで囲む（unhandled rejection 禁止）
            let newName: string;
            const noteReport: MdPasteAssetReport = { copied: [], copyFailed: [], skipped: [] };
            const noteDigest: BodyDigest = {};   // CRS-AC-7: 書き換えて写した md 本体の「読んだ元」「書いた写し」
            try {
                // 随伴転送（FR-ACC-02: fv 隣接 → target md の座標〔note md = 共有 dir〕へ変換）
                const r = transferMdWithAssets(srcAbs, makeTransferCoords(mdCoords(srcAbs), mdCoords(targetMdPath)), base, { extraSourceRoots: [root], report: noteReport, htmlResults: html.items, bodyDigest: noteDigest }); // NFR-ACC-02b rev2
                newName = r.newName;
            } catch (e) {
                notifyOperationFailed(deps, e);
                return false; // 配置失敗 → 元実体・md 本文とも不変（INV-3/INV-5）
            }
            // spec linkedfd-copy-only D1/D2: note md 宛て = 境界をまたぐので複製（元は残る）。判定は finalizeSourceSide
            const noteDst = path.join(targetDir, newName);
            await finalizeSourceSide(finalizeMode, { deps, fvSource: { root, srcAbs, mdReport: noteReport }, dstAbs: noteDst, dstCopy: { absPath: noteDst, digest: noteDigest } });
            const spTitle = resolveSubpageTitle(content, newName);
            emit(`[[${spTitle}]](${newName})`, { type: 'insertSubpageLink', markdownPath: newName, title: spTitle, sidePanelFilePath: targetMdPath });
        } else {
            // linked-folder md 宛て（folderRoot 内で完結）: 従来どおり（同一 dir なら移動なし・相対リンク）
            let dstAbs = srcAbs;
            // W11: 複製（cmd+c）は同じ dir でも別の実体を作る（同じ md を 2 か所が指さない）
            const sameDir = finalizeMode === 'move' && path.resolve(path.dirname(srcAbs)) === path.resolve(targetDir);
            if (!sameDir) {
                // 随伴転送（FR-ACC-02 fv→fv 変種: source md 隣接 → target md 隣接座標）。
                // spec 20261119-1746（data-safety F2）: 同じ linkedfd の md 宛ては 📎 の HTML の `<a href>` の先を運ばない（'embedded'）
                let copied: string | null = null;
                const fvReport: MdPasteAssetReport = { copied: [], copyFailed: [], skipped: [] };
                const fvDigest: BodyDigest = {};   // CRS-AC-7: 書き換えて写した md 本体の「読んだ元」「書いた写し」
                try {
                    const r = transferMdWithAssets(srcAbs, makeTransferCoords(mdCoords(srcAbs), adjacentCoords(targetDir)), base, {
                        extraSourceRoots: [root], report: fvReport, htmlResults: html.items, // NFR-ACC-02b rev2
                        htmlFollowLinks: fvFollowLinks(root, [srcAbs, targetMdPath]), bodyDigest: fvDigest,
                    });
                    copied = r.destMdPath;
                } catch (e) {
                    console.error('[fractal] transferMdWithAssets failed (folderViewMoveIntoMd fv):', e); // reviewer iter1 QUAL-2
                    copied = null;
                }
                if (!copied) {
                    deps.showErrorMessage(deps.t('folderViewOperationFailed') || 'Move failed.');
                    return false;
                }
                dstAbs = copied;
                // FR-ACD-01（同じ linkedfd の中の md 宛て = 移動）/ それ以外の場所の md 宛て = 複製（spec linkedfd-copy-only D2）
                await finalizeSourceSide(finalizeMode, {
                    deps, fvSource: { root, srcAbs, mdReport: fvReport, htmlOutcomes: html.items }, dstAbs: copied, dstCopy: { absPath: copied, digest: fvDigest },
                });
            }
            let title = '';
            try { title = extractFirstH1(fs.readFileSync(dstAbs, 'utf8')) || ''; } catch { /* fallback */ }
            if (!title) { title = path.basename(dstAbs).replace(/\.md$/i, ''); }
            const markdownPath = path.relative(targetDir, dstAbs).replace(/\\/g, '/');
            emit(`[[${title}]](${markdownPath})`, { type: 'insertSubpageLink', markdownPath, title, sidePanelFilePath: targetMdPath });
        }
    } else if (FOLDER_VIEW_IMAGE_EXT.test(base)) {
        // 画像 → 対象 md の保存先 images/（正典 resolver — note md = 共有 / 外 md = 隣）
        const imagesDir = resolveImagesDirForMd(targetMdPath);
        try { fs.mkdirSync(imagesDir, { recursive: true }); } catch { /* ignore */ }
        const dstAbs = copyEntityWithUniquify(srcAbs, imagesDir, base);
        if (!dstAbs) {
            deps.showErrorMessage(deps.t('folderViewOperationFailed') || 'Move failed.');
            return false;
        }
        await finalizeSourceSide(finalizeMode, { deps, fvSource: { root, srcAbs, mdReport: null }, dstAbs }); // 境界をまたぐなら複製（D2）
        const markdownPath = path.relative(targetDir, dstAbs).replace(/\\/g, '/');
        emit(`![](${markdownPath})`, {
            type: 'insertImageHtml',
            markdownPath,
            displayUri: deps.toDisplayUri(dstAbs),
            sidePanelFilePath: targetMdPath,
        });
    } else {
        // その他 → 保存先 files/ + 📎 リンク
        // spec 20261119-1746 L6: HTML は参照先ごと md の添付先の座標へ（HTML・ほか → files/、画像 → images/。containment = linkedfd root）。
        // 同じ linkedfd の md へ動かすときは md と同じ後始末（D8: 全部運べたら元の HTML と、ほかが使わない参照先を trash）。
        // 同じ linkedfd の md 宛ては `<a href>` の先のページを運ばず元を指す（'embedded' — data-safety F2）
        const report: MdPasteAssetReport = { copied: [], copyFailed: [], skipped: [] };
        const fileDigest: BodyDigest = {};   // CRS-AC-7: HTML を書き換えて写したときだけ埋まる（ほかはバイトのコピー）
        const r = copyFvFileEntity(srcAbs, htmlDestForNote(resolveImagesDirForMd(targetMdPath), resolveFilesDirForMd(targetMdPath)), base, {
            sourceRoots: [root], report, followLinks: fvFollowLinks(root, [srcAbs, targetMdPath]), bodyDigest: fileDigest,
        });
        const dstAbs = r ? r.destAbs : null;
        if (!dstAbs) {
            deps.showErrorMessage(deps.t('folderViewOperationFailed') || 'Move failed.');
            return false;
        }
        if (r && r.html) { html.items.push({ name: base, result: r.html }); }
        await finalizeSourceSide(finalizeMode, {
            deps, fvSource: { root, srcAbs, mdReport: r && r.html ? report : null, htmlOutcomes: html.items }, dstAbs, dstCopy: { absPath: dstAbs, digest: fileDigest },
        }); // 境界をまたぐなら複製（D2）
        const markdownPath = path.relative(targetDir, dstAbs).replace(/\\/g, '/');
        emit(buildFileLinkMarkdown(path.basename(dstAbs), markdownPath), {
            type: 'insertFileLink',
            markdownPath,
            fileName: path.basename(dstAbs),
            sidePanelFilePath: targetMdPath,
        });
    }
    html.commit();
    const parentRel = parentRelOf(relPath);
    sendFolderViewList(fileManager, folderLinkId, parentRel, sender);
    return true;
}

/**
 * W7: linkedfd の複数選択 → md（md 本文 = editor へ挿入指示 / tree の md 行 = `writeToDisk` で末尾へ追記）の batch。
 * 1 件の処理は単一経路 `folderViewMoveIntoMd` をそのまま呼ぶ（移動か複製かは中の `finalizeSourceSide` →
 * `sourceSideCrossesLinkedfd` が host で決める = 同じ linkedfd の中の md なら移動、それ以外は複製）。
 * 件数ゲート + 集計通知 1 回は `runBatchTransfer`。通知抑止 3 点セットは `folderViewMoveToTreeBatch` と同じ形
 *（per-item トーストを出さない・fv の一覧再送はループ後に 1 回）。並びは relPaths の順（= 選択順）。
 */
export async function folderViewMoveIntoMdBatch(
    fileManager: NotesFileManager,
    folderLinkId: string,
    relPaths: string[],
    targetMdPath: string,
    deps: FolderMoveDeps,
    sender: NotesSender,
    opts?: { writeToDisk?: boolean; mode?: 'move' | 'copy' }   // W11: mode は単一経路へそのまま渡す
): Promise<{ verdict: BatchLimitVerdict; outcome: BatchOutcome }> {
    const list = (Array.isArray(relPaths) ? relPaths : []).filter((r) => typeof r === 'string' && r.length > 0);
    const quietDeps: FolderMoveDeps = Object.assign({}, deps, { showErrorMessage: () => { /* 集計通知 1 回に委ねる */ } });
    let listResent = false;
    const parents = new Set<string>();
    // 複数件は 1 行 1 リンク（subpage が caret の位置へ inline に連結されないよう asBlock を付ける）
    const editorSender = list.length > 1 ? subpageAsBlockSender(sender) : sender;
    const quietSender: NotesSender = {
        postMessage: (message: unknown) => {
            const t = (message as { type?: string } | null)?.type;
            if (t === 'folderViewListResult') { listResent = true; return; }   // ループ後に 1 回だけ送る
            editorSender.postMessage(message);   // リンク挿入指示（insertSubpageLink 等）は editor へ
        },
    };
    const htmlResults: HtmlAssetOutcome[] = [];   // spec 20261119-1746: batch = 1 回の操作。HTML の通知はループの後に 1 回
    const oneOpts = Object.assign({}, opts, { htmlResults });
    const r = await runBatchTransfer(list, async (rel) => {
        parents.add(parentRelOf(rel));
        // ★ 1 件の処理は既存の単一経路をそのまま呼ぶ（意味論を二重実装しない）
        const ok = await folderViewMoveIntoMd(fileManager, folderLinkId, rel, targetMdPath, quietDeps, quietSender, oneOpts);
        return { ok, reason: ok ? undefined : 'transfer_failed' };
    }, batchDepsOf(deps));
    notifyHtmlAssetResults(htmlResults);
    if (listResent) {
        parents.forEach((rel) => { sendFolderViewList(fileManager, folderLinkId, rel, sender); });
    }
    return r;
}

/**
 * FR-FLV-24 (#16): sidepanel md の 📎/subpage アンカー → フォルダビュー移動 + リンク除去。
 * 実体解決は source md 基準（treeFileRegisterFromMdLink 同型の containment）。
 * 複製成功 → source 側後処理（finalizeSourceSide）。
 * spec 20261027-1556-linkedfd-copy-only: 元 md が note 側（Fractal）なら境界をまたぐので複製
 * （元 md のリンクも実体も残す）。元 md が同じ linkedfd の中のときだけ移動（リンク除去 + 元 trash）。
 */
export async function folderViewMoveFromMd(
    fileManager: NotesFileManager,
    folderLinkId: string,
    dstDirRelPath: string,
    payload: { href: string; sourceMdPath: string; isSubpage?: boolean },
    deps: FolderMoveDeps,
    sender: NotesSender,
    // spec 20261119-1746: batch が渡す HTML の結果の受け皿（無ければこの 1 回の操作で知らせる）
    opts?: { htmlResults?: HtmlAssetOutcome[] }
): Promise<boolean> {
    const html = fvHtmlSink(opts?.htmlResults);
    if (!payload || !payload.href || !payload.sourceMdPath) { return false; }
    const root = fileManager.resolveFolderRoot(folderLinkId);
    if (!root) {
        deps.showErrorMessage(deps.t('folderLinkBroken') || 'Linked folder not found. Re-link it first.');
        return false;
    }
    const dstDirAbs = safeResolveUnderFolderRoot(root, dstDirRelPath);
    if (!dstDirAbs || !fs.existsSync(dstDirAbs) || !fs.statSync(dstDirAbs).isDirectory()) { return false; }
    // href → 実体解決。href はレンダラ無検証の非信頼入力（📎 ラベルだけで data-is-file-attachment が
    // 付く）ため、containment は precedent と字面 1:1 で揃える（reviewer iter1 SEC-1 / TC-FLV-51）:
    //   📎 filelink = resolveFilesDirForMd(sourceMd) 配下のみ（attachMdFileLinkToMd :2643-2648 同型 —
    //   treeFileRegisterFromMdLink も同パターン）
    //   subpage    = note 配下 clamp + .md 拡張子必須（linkMdSubpageToMd :2692-2695 同型）
    // dirname(md) 全体を base にすると files/ 外の任意兄弟が [📎 x](secret.txt) で exfiltrate+trash 可能
    let decoded: string;
    try { decoded = decodeURIComponent(payload.href); } catch { decoded = payload.href; }
    const resolvedFromMd = path.resolve(path.dirname(payload.sourceMdPath), decoded);
    let srcAbs: string | null = null;
    if (payload.isSubpage) {
        const srcMainFolder = path.dirname(resolveFilesDirForMd(payload.sourceMdPath));
        const abs = safeResolveUnderDir(srcMainFolder, path.relative(srcMainFolder, resolvedFromMd));
        srcAbs = abs && abs.endsWith('.md') ? abs : null; // case-sensitive（linkMdSubpageToMd :2695 と字面 1:1）
    } else {
        const filesDir = resolveFilesDirForMd(payload.sourceMdPath);
        const rel = path.relative(filesDir, resolvedFromMd);
        srcAbs = (!rel || rel.startsWith('..') || path.isAbsolute(rel)) ? null : resolvedFromMd;
    }
    if (!srcAbs || !fs.existsSync(srcAbs) || !fs.statSync(srcAbs).isFile()) {
        // 再オープン① W6（FR-FLV-24 / folder-view.md §6-8）: silent return 廃止 — 実体不在 /
        // containment 棄却 / 拡張子棄却は通知する（silent は self drop のみ）
        deps.showErrorMessage(deps.t('folderViewOperationFailed') || 'Cannot move: link target not found or not allowed.');
        return false;
    }
    if (path.resolve(path.dirname(srcAbs)) === path.resolve(dstDirAbs)) { return false; } // 実体の現在地への drop = no-op（唯一の silent）

    let dstAbs: string | null = null;
    // spec 20261119-1746（data-safety F2）: 元の md とリンク先がどちらも同じ linkedfd の中（= 移動）なら、📎 の HTML の
    // `<a href>` の先のページは運ばず元を指す（'embedded'）。Fractal の md から来た（= 境界をまたぐ複製）なら 'all'（D7）
    const followLinks = fvFollowLinks(root, [srcAbs, payload.sourceMdPath]);
    const bodyDigest: BodyDigest = {};   // CRS-AC-7: md・HTML 本体を書き換えて写したときの「読んだ元」「書いた写し」（ほかはバイトのコピー）
    if (payload.isSubpage) {
        // 随伴転送（FR-ACC-02: note 共有 → fv 隣接座標へ変換）
        try {
            const r = transferMdWithAssets(srcAbs, makeTransferCoords(mdCoords(srcAbs), adjacentCoords(dstDirAbs)), undefined, { htmlResults: html.items, htmlFollowLinks: followLinks, bodyDigest });
            dstAbs = r.destMdPath;
        } catch (e) {
            console.error('[fractal] transferMdWithAssets failed (folderViewMoveFromMd):', e); // reviewer iter1 QUAL-2
            dstAbs = null;
        }
    } else {
        // spec 20261119-1746 L3: 📎 の HTML は参照先ごと（HTML の隣に images/ files/）。containment = 元の md の note、
        // 元の md が linkedfd の中ならその linkedfd root（D2）。ほかは今までどおり uniquify コピー
        const mdLinkedRoot = linkedfdRootOf(linkedfdRootsOf(fileManager), payload.sourceMdPath);
        const r = copyFvFileEntity(srcAbs, htmlDestAdjacent(dstDirAbs), path.basename(srcAbs), {
            sourceRoots: [mdLinkedRoot || path.dirname(resolveFilesDirForMd(payload.sourceMdPath))], followLinks, bodyDigest,
        });
        dstAbs = r ? r.destAbs : null;
        if (r && r.html) { html.items.push({ name: path.basename(srcAbs), result: r.html }); }
    }
    if (!dstAbs) {
        deps.showErrorMessage(deps.t('folderViewOperationFailed') || 'Move failed.');
        return false; // 複製失敗 → md 本文・元実体とも不変（INV-3/INV-5）
    }
    if (followLinks === 'embedded' && htmlOutcomesIncomplete(html.items)) {
        // spec 20261119-1746（data-safety F2 / エッジケース「linkedfd の中の移動は全部成功したときだけ元を消す」）: 同じ linkedfd の中
        // （'embedded' = 下の finalizeSourceSide が移動にする場合）で HTML の参照先を運びきれなかった（failed・truncated）ら移動にしない
        // = リンクも元の HTML も残す（運んだ先のコピーは残る）。境界をまたぐ複製は元を消さないので HTML の通知だけ
        deps.showErrorMessage(
            (deps.t('folderViewMovePartialFail') || 'Moved copy created, but some attachments failed to copy — original files were kept: ')
            + path.basename(srcAbs)
        );
    } else {
        // spec linkedfd-copy-only D1/D2: Fractal の md（note 側）から来たら境界をまたぐので複製 = リンクも実体も残す。
        // 同じ linkedfd の中の md から来たときだけ従来どおり移動（リンク除去 + 元 trash）。判定は finalizeSourceSide
        await finalizeSourceSide('move', {
            deps,
            mdAnchorSource: { root, srcAbs, sourceMdPath: payload.sourceMdPath, href: payload.href, isSubpage: !!payload.isSubpage, sender },
            dstCopy: { absPath: dstAbs, digest: bodyDigest },
        });
    }
    html.commit();
    sendFolderViewList(fileManager, folderLinkId, dstDirRelPath, sender);
    return true;
}

/**
 * W3: md リンク（複数）→ linkedfd（view の dir 行 / 余白・ツリーの linkedfd 行）。1 件は folderViewMoveFromMd
 *（移動か複製かは中の finalizeSourceSide → sourceSideCrossesLinkedfd が 1 件ごとに決める = Fractal の md からは
 * 常に複製、同じ linkedfd の中の md からだけ移動）。通知抑止 3 点セットは folderViewMoveIntoMdBatch と同じ形
 *（per-item のエラー通知を出さず集計 1 回、fv の一覧再送はループ後に 1 回）。
 */
export async function folderViewMoveFromMdBatch(
    fileManager: NotesFileManager,
    folderLinkId: string,
    dstDirRelPath: string,
    batch: unknown,
    deps: FolderMoveDeps,
    sender: NotesSender
): Promise<{ verdict: BatchLimitVerdict; outcome: BatchOutcome }> {
    const { sourceMdPath, items } = normalizeMdLinkBatch(batch);
    const quietDeps: FolderMoveDeps = Object.assign({}, deps, { showErrorMessage: () => { /* 集計通知 1 回に委ねる */ } });
    let listResent = false;
    const quietSender: NotesSender = {
        postMessage: (message: unknown) => {
            const t = (message as { type?: string } | null)?.type;
            if (t === 'folderViewListResult') { listResent = true; return; }   // ループ後に 1 回だけ送る
            sender.postMessage(message);
        },
    };
    const htmlResults: HtmlAssetOutcome[] = [];   // spec 20261119-1746: batch = 1 回の操作。HTML の通知はループの後に 1 回
    const r = await runBatchTransfer(items, async (it) => {
        const ok = await folderViewMoveFromMd(fileManager, folderLinkId, dstDirRelPath,
            { href: it.href, sourceMdPath, isSubpage: it.kind === 'subpage' }, quietDeps, quietSender, { htmlResults });
        return { ok, reason: ok ? undefined : 'transfer_failed' };
    }, batchDepsOf(deps));
    notifyHtmlAssetResults(htmlResults);
    if (listResent) { sendFolderViewList(fileManager, folderLinkId, dstDirRelPath, sender); }
    return r;
}

// ── FR-FLV: folder link CRUD のロジック本体（bridge 台帳 #1-5。provider は deps を注入して呼ぶ） ──

/** FR-FLV: notesFileListChanged を strip 済み payload（getStructureForWebview）で送る共通ヘルパ。 */
function broadcastFolderLinkChange(fileManager: NotesFileManager, sender: NotesSender): void {
    sender.postMessage({
        type: 'notesFileListChanged',
        fileList: fileManager.listFiles(),
        structure: fileManager.getStructureForWebview(),
    });
}

/** FR-FLV: guard reject 理由 → ユーザー通知（duplicate は info・他は error）。 */
function notifyGuardReject(
    deps: FolderLinkDeps,
    reason: 'invalid' | 'self' | 'ancestor' | 'descendant' | 'duplicate' | undefined
): void {
    if (reason === 'duplicate') {
        deps.showInformationMessage(deps.t('folderLinkDuplicate') || 'This folder is already linked.');
        return;
    }
    if (reason === 'self' || reason === 'ancestor' || reason === 'descendant') {
        deps.showErrorMessage(deps.t('folderLinkSelfReference')
            || 'Cannot link the note folder itself, its parent, or a folder inside it.');
        return;
    }
    deps.showErrorMessage(deps.t('folderLinkInvalid') || 'The selected folder cannot be linked.');
}

/**
 * FR-FLV-01 (#1): フォルダ選択ダイアログ → 自己参照/重複ガード（ADRL-0072）→ 登録 → broadcast。
 * @returns 登録した item id / null（キャンセル・ガード reject）
 */
export async function folderLinkAdd(
    fileManager: NotesFileManager,
    deps: FolderLinkDeps,
    sender: NotesSender,
    parentId?: string | null
): Promise<string | null> {
    const uris = await deps.showOpenDialog({
        canSelectFolders: true,
        canSelectFiles: false,
        canSelectMany: false,
        openLabel: deps.t('folderLinkAddLabel') || 'Link Folder',
    });
    if (!uris || !uris[0]) { return null; } // キャンセル = 副作用ゼロ
    const selected = uris[0].fsPath;
    const guard = fileManager.guardFolderSelection(selected);
    if (!guard.ok) {
        notifyGuardReject(deps, guard.reason);
        return null;
    }
    const id = fileManager.registerFolderLink(selected, parentId);
    broadcastFolderLinkChange(fileManager, sender);
    return id;
}

/**
 * FR-FTM-01 (sprint 20260818-183407): +file ボタン（showOpenDialog 確定）で選択したファイル群を
 * tree に登録する。振り分けは registerExternalDroppedUris と同一（.md = md item / 他 = file item）。
 * host fs 直読みのため 50MB cap なし（FR-TF-17 と同一裁定）。空配列（キャンセル）= 副作用ゼロ。
 * spec 20261119-1746（paths.md T5）: 1 件は registerExternalFileIntoTree（HTML は参照先ごと・md は D3 で画像・📎・subpage も）。
 * 運べなかった HTML の参照先は 1 回知らせる。
 */
export function addTreeFilesFromPaths(
    fileManager: NotesFileManager,
    fsPaths: string[],
    sender: NotesSender
): void {
    if (!Array.isArray(fsPaths) || fsPaths.length === 0) { return; }
    let registered = 0;
    const htmlResults: HtmlAssetOutcome[] = [];
    for (const fsPath of fsPaths) {
        try {
            if (!fs.existsSync(fsPath) || !fs.statSync(fsPath).isFile()) { continue; }
            if (registerExternalFileIntoTree(fileManager, fsPath, null, registered, htmlResults)) { registered++; }
        } catch (e) {
            console.error('[Notes] addTreeFilesFromPaths skip:', fsPath, e);
        }
    }
    notifyHtmlAssetResults(htmlResults);
    if (registered > 0) {
        sendFileListWithStructure(fileManager, sender);
    }
}

/**
 * FR-FLV-04 (#2): リンク先の再指定。成功時は folderPath 更新 + broadcast + showFolderView 指示
 * （payload は id/title のみ — 絶対パス不含）。
 */
export async function folderLinkRelink(
    fileManager: NotesFileManager,
    itemId: string,
    deps: FolderLinkDeps,
    sender: NotesSender
): Promise<boolean> {
    const item = fileManager.getStructure().items[itemId];
    if (!item || item.type !== 'file' || item.ext !== 'folder') { return false; }
    const defaultUri = item.folderPath ? deps.uriFile(path.dirname(item.folderPath)) : undefined;
    const uris = await deps.showOpenDialog({
        canSelectFolders: true,
        canSelectFiles: false,
        canSelectMany: false,
        defaultUri,
        openLabel: deps.t('folderLinkRelinkLabel') || 'Re-link Folder',
    });
    if (!uris || !uris[0]) { return false; }
    const selected = uris[0].fsPath;
    const guard = fileManager.guardFolderSelection(selected, itemId);
    if (!guard.ok) {
        notifyGuardReject(deps, guard.reason);
        return false;
    }
    fileManager.setFolderLinkPath(itemId, selected);
    broadcastFolderLinkChange(fileManager, sender);
    sender.postMessage({ type: 'showFolderView', folderLinkId: itemId, title: item.title });
    return true;
}

/** FR-FLV-06 (#3): Remove Link — 台帳のみ除去（fs 一切非接触 — TC-FLV-49 counterfactual）。 */
export function folderLinkRemove(
    fileManager: NotesFileManager,
    itemId: string,
    sender: NotesSender
): boolean {
    const removed = fileManager.removeFolderLink(itemId);
    if (removed) { broadcastFolderLinkChange(fileManager, sender); }
    return removed;
}

/** FR-FLV-06 (#4): Rename — title のみ変更（folderPath・実フォルダ名は不変）。 */
export async function folderLinkRename(
    fileManager: NotesFileManager,
    itemId: string,
    deps: FolderLinkDeps,
    sender: NotesSender
): Promise<boolean> {
    const item = fileManager.getStructure().items[itemId];
    if (!item || item.type !== 'file' || item.ext !== 'folder') { return false; }
    const next = await deps.showInputBox({
        value: item.title,
        prompt: deps.t('folderLinkRenamePrompt') || 'Rename folder link (display name only)',
    });
    if (next === undefined || next === null || String(next).trim() === '') { return false; }
    fileManager.setFolderLinkTitle(itemId, String(next).trim());
    broadcastFolderLinkChange(fileManager, sender);
    return true;
}

/** FR-FLV-06 (#5a): Reveal in Finder — リンク先実フォルダ。broken はエラー通知。 */
export function folderLinkReveal(
    fileManager: NotesFileManager,
    itemId: string,
    deps: FolderLinkDeps
): void {
    const root = fileManager.resolveFolderRoot(itemId);
    if (!root) {
        deps.showErrorMessage(deps.t('folderLinkBroken') || 'Linked folder not found. Re-link it first.');
        return;
    }
    deps.executeCommand('revealFileInOS', deps.uriFile(root));
}

/** FR-FLV-06 (#5b): Copy Path — folderPath を OS clipboard へ（webview へは返さない = INV-4）。 */
export function folderLinkCopyPath(
    fileManager: NotesFileManager,
    itemId: string,
    deps: FolderLinkDeps
): void {
    const item = fileManager.getStructure().items[itemId];
    if (!item || item.type !== 'file' || item.ext !== 'folder' || !item.folderPath) { return; }
    deps.clipboardWriteText(item.folderPath);
}

// ── FR-FLV: folder view fs 操作のロジック本体（bridge 台帳 #6-12） ──

/**
 * FR-FLV: folder view fs 操作の VS Code 依存注入（unit テストは明示 recorder）。
 */
export interface FolderViewDeps {
    showInputBox(options: any): Promise<string | undefined>;
    showErrorMessage(message: string): void;
    t(key: string): string | undefined;
    /** trash 削除（workspace.fs.delete {useTrash:true, recursive} — 恒久削除 API は使わない） */
    trashDelete(absPath: string, recursive: boolean): Promise<void>;
    /** md → md sidepanel（SidePanelManager.openFile） */
    openMdInSidePanel(absPath: string): void | Promise<void>;
    /** pdf/html → viewer sidepanel（tryOpenViewerPanel） */
    openViewerPanel(absPath: string): void | Promise<void>;
    /** その他 → OS 既定アプリ */
    openExternal(absPath: string): void | Promise<void>;
    /** folderRoot を webview localResourceRoots へ union（ensureResourceRootForFile precedent） */
    ensureResourceRoot(rootAbs: string): void;
    /** fs.rename の注入 seam（unit で EXDEV 等を再現するため。provider は fs.renameSync を渡す） */
    renameFs(absSrc: string, absDst: string): void;
    /** FR-FLV-15 (#17): エントリを OS ファイラで表示（revealFileInOS） */
    revealInOS(absPath: string): void;
    /** FR-FLV-15 (#18): エントリ絶対パスを OS clipboard へ（webview に返さない） */
    clipboardWriteText(text: string): void;
}

const FOLDER_VIEW_SEARCH_VISIT_CAP = 10000;
const FOLDER_VIEW_SEARCH_HIT_CAP = 500;
const FOLDER_VIEW_SEARCH_CHUNK = 500;

interface FolderViewEntry { name: string; relPath: string; isDir: boolean; }

/** relPath は webview 向けに常に '/' 区切り。 */
function joinRel(parentRel: string, name: string): string {
    return parentRel ? `${parentRel}/${name}` : name;
}

/**
 * FR-FLV-11: 1 階層の readdir（lstat 意味論 = withFileTypes の dirent flags。symlink 非追従・隠し除外・
 * フォルダ先行名前昇順）。folderRoot 配下 clamp 済みの絶対 dir を受ける内部ヘルパ。
 */
function readFolderEntriesAt(absDir: string, parentRel: string, showHidden?: boolean): FolderViewEntry[] {
    const entries: FolderViewEntry[] = [];
    const dirents = fs.readdirSync(absDir, { withFileTypes: true });
    for (const d of dirents) {
        const name = String(d.name);
        if (!showHidden && name.startsWith('.')) { continue; } // 隠しエントリ非表示（FR-FLV-11 既定 / FR-FLV-31 トグルで opt-in）
        if (d.isSymbolicLink()) { continue; }                  // symlink 非追従（NFR-FLV-01）
        if (!d.isDirectory() && !d.isFile()) { continue; }     // socket/fifo 等は対象外
        entries.push({ name, relPath: joinRel(parentRel, name), isDir: d.isDirectory() });
    }
    entries.sort((a, b) => {
        if (a.isDir !== b.isDir) { return a.isDir ? -1 : 1; }  // フォルダ先行
        return a.name.toLowerCase() < b.name.toLowerCase() ? -1 : (a.name.toLowerCase() > b.name.toLowerCase() ? 1 : 0);
    });
    return entries;
}

/** 操作後のリフレッシュ用: 対象 dir の list 結果を送る（clamp 失敗・読めない場合は送らない）。 */
export function sendFolderViewList(fileManager: NotesFileManager, folderLinkId: string, relPath: string, sender: NotesSender): void {
    const root = fileManager.resolveFolderRoot(folderLinkId);
    if (!root) { return; }
    const absDir = safeResolveUnderFolderRoot(root, relPath);
    if (!absDir) { return; }
    const showHidden = readFolderViewShowHidden(root);
    let entries: FolderViewEntry[] = [];
    try { entries = readFolderEntriesAt(absDir, relPath, showHidden); } catch { return; }
    sender.postMessage({ type: 'folderViewListResult', folderLinkId, relPath, entries, showHidden });
}

/** FR-FLV-11 (#6): 1 階層 list。broken/clamp 違反は error 付き応答（entries 空）。 */
export async function folderViewList(
    fileManager: NotesFileManager,
    folderLinkId: string,
    relPath: string,
    sender: NotesSender
): Promise<boolean> {
    const root = fileManager.resolveFolderRoot(folderLinkId);
    if (!root) {
        sender.postMessage({ type: 'folderViewListResult', folderLinkId, relPath, entries: [], error: 'broken' });
        return false;
    }
    const absDir = safeResolveUnderFolderRoot(root, relPath);
    if (!absDir) {
        sender.postMessage({ type: 'folderViewListResult', folderLinkId, relPath, entries: [], error: 'clamp' });
        return false;
    }
    const showHidden = readFolderViewShowHidden(root);
    let entries: FolderViewEntry[] = [];
    try {
        entries = readFolderEntriesAt(absDir, relPath, showHidden);
    } catch {
        sender.postMessage({ type: 'folderViewListResult', folderLinkId, relPath, entries: [], error: 'read' });
        return false;
    }
    // FR-FLV-26 (#6 改訂): root の list に開閉状態を同梱（現状 fs 優先 — 実在する dir のみ。
    // 消滅分は sidecar からも prune 保存 = 「読み込んだときの食い違いは現状優先・無ければ隠しファイルからも削除」）
    if (relPath === '') {
        const saved = readFolderViewExpanded(root);
        const alive = saved.filter((rel) => {
            const abs = safeResolveUnderFolderRoot(root, rel);
            try { return !!abs && fs.existsSync(abs) && fs.statSync(abs).isDirectory(); } catch { return false; }
        });
        if (alive.length !== saved.length) { saveFolderViewExpanded(root, alive); }
        sender.postMessage({ type: 'folderViewListResult', folderLinkId, relPath, entries, savedExpanded: alive, showHidden });
        return true;
    }
    sender.postMessage({ type: 'folderViewListResult', folderLinkId, relPath, entries, showHidden });
    return true;
}

/**
 * FR-FLV-12 (#7): 名前部分一致検索（case-insensitive）。非同期チャンク走査 +
 * 上限（累計 10,000 走査 or 500 ヒットで truncated 打ち切り — NFR-FLV-02）。
 */
export async function folderViewSearch(
    fileManager: NotesFileManager,
    folderLinkId: string,
    query: string,
    sender: NotesSender
): Promise<boolean> {
    const root = fileManager.resolveFolderRoot(folderLinkId);
    if (!root) {
        sender.postMessage({ type: 'folderViewSearchResult', folderLinkId, query, hits: [], truncated: false, error: 'broken' });
        return false;
    }
    const q = String(query || '').toLowerCase();
    const hits: FolderViewEntry[] = [];
    let visited = 0;
    let truncated = false;
    // BFS（root から）。symlink 非追従・隠し除外は readFolderEntriesAt と同一規律
    //（QUAL-2 = FR-FLV-31: dotfile 除外は showHidden トグルに追従 — list に見えるのに検索で見つからない非対称を作らない）。
    const showHidden = readFolderViewShowHidden(root);
    const queue: string[] = [''];
    outer: while (queue.length > 0) {
        const rel = queue.shift() as string;
        const absDir = safeResolveUnderFolderRoot(root, rel);
        if (!absDir) { continue; }
        let dirents: fs.Dirent[];
        try { dirents = fs.readdirSync(absDir, { withFileTypes: true }); } catch { continue; }
        for (const d of dirents) {
            const name = String(d.name);
            if ((!showHidden && name.startsWith('.')) || d.isSymbolicLink()) { continue; }
            if (!d.isDirectory() && !d.isFile()) { continue; }
            visited++;
            if (q && name.toLowerCase().includes(q)) {
                hits.push({ name, relPath: joinRel(rel, name), isDir: d.isDirectory() });
                if (hits.length >= FOLDER_VIEW_SEARCH_HIT_CAP) { truncated = true; break outer; }
            }
            if (d.isDirectory()) { queue.push(joinRel(rel, name)); }
            if (visited >= FOLDER_VIEW_SEARCH_VISIT_CAP) { truncated = true; break outer; }
            if (visited % FOLDER_VIEW_SEARCH_CHUNK === 0) {
                await new Promise<void>((resolve) => setImmediate(resolve)); // UI ブロック禁止（非同期チャンク）
            }
        }
    }
    sender.postMessage({ type: 'folderViewSearchResult', folderLinkId, query, hits, truncated });
    return true;
}

/** FR-FLV-14/23 (#8): open 分岐 — md=sidepanel / viewer 対象=viewer sidepanel / 他=外部起動。 */
export async function folderViewOpen(
    fileManager: NotesFileManager,
    folderLinkId: string,
    relPath: string,
    deps: FolderViewDeps
): Promise<boolean> {
    const root = fileManager.resolveFolderRoot(folderLinkId);
    if (!root) {
        deps.showErrorMessage(deps.t('folderLinkBroken') || 'Linked folder not found. Re-link it first.');
        return false;
    }
    const abs = safeResolveUnderFolderRoot(root, relPath);
    if (!abs || !fs.existsSync(abs) || !fs.statSync(abs).isFile()) {
        deps.showErrorMessage(deps.t('folderViewOpenFailed') || 'Cannot open the selected file.');
        return false;
    }
    deps.ensureResourceRoot(root); // note 外パスの webview 到達（ensureResourceRootForFile precedent）
    const base = path.basename(abs);
    const isMdOpen = /\.md$/i.test(base);
    if (!isMdOpen) {
        // FR-RCT-02: fv からの file open を Recent に記録。viewer sidepanel / 外部起動 = side（D2。md は
        // openMdInSidePanel → sidePanel.openFile の onFileOpened が side で記録する）
        fileManager.recordViewerFileHistory(abs, 'side');
    }
    if (isMdOpen) {
        await deps.openMdInSidePanel(abs);
    } else if (isViewerTarget(base)) {
        await deps.openViewerPanel(abs);
    } else {
        await deps.openExternal(abs);
    }
    return true;
}

/** FR-FLV-31: 隠しファイル表示トグル（sidecar upsert → root list 再送。filter は list 生成の一点共有）。 */
export async function folderViewToggleHidden(
    fileManager: NotesFileManager,
    folderLinkId: string,
    sender: NotesSender
): Promise<boolean> {
    const root = fileManager.resolveFolderRoot(folderLinkId);
    if (!root) {
        sender.postMessage({ type: 'folderViewListResult', folderLinkId, relPath: '', entries: [], error: 'broken' });
        return false;
    }
    saveFolderViewShowHidden(root, !readFolderViewShowHidden(root));
    return folderViewList(fileManager, folderLinkId, '', sender);
}

/** FR-FLV-15 (#9): New Markdown / New Folder（showInputBox → 同名エラー中断）。 */
export async function folderViewCreate(
    fileManager: NotesFileManager,
    folderLinkId: string,
    parentRelPath: string,
    kind: 'md' | 'folder',
    deps: FolderViewDeps,
    sender: NotesSender
): Promise<boolean> {
    const root = fileManager.resolveFolderRoot(folderLinkId);
    if (!root) {
        deps.showErrorMessage(deps.t('folderLinkBroken') || 'Linked folder not found. Re-link it first.');
        return false;
    }
    const name = await deps.showInputBox({
        prompt: kind === 'md'
            ? (deps.t('folderViewNewMarkdownPrompt') || 'New Markdown file name')
            : (deps.t('folderViewNewFolderPrompt') || 'New folder name'),
    });
    if (name === undefined || name === null || String(name).trim() === '') { return false; } // キャンセル = 副作用ゼロ
    let entryName = String(name).trim();
    if (kind === 'md' && !/\.md$/i.test(entryName)) { entryName += '.md'; }
    const abs = safeResolveUnderFolderRoot(root, joinRel(parentRelPath, entryName));
    if (!abs) {
        deps.showErrorMessage(deps.t('folderViewInvalidName') || 'Invalid name.');
        return false;
    }
    if (fs.existsSync(abs)) {
        deps.showErrorMessage(deps.t('folderViewNameConflict') || 'An entry with the same name already exists.');
        return false;
    }
    try {
        if (kind === 'md') {
            // FR-FLV-15 再オープン①: 入力名を H1 として初期内容に書く（空ファイル禁止）。stem = .md strip 後
            const stem = entryName.replace(/\.md$/i, '');
            fs.writeFileSync(abs, `# ${stem}\n`);
        } else {
            fs.mkdirSync(abs);
        }
    } catch (e) {
        notifyOperationFailed(deps, e);
        return false;
    }
    sendFolderViewList(fileManager, folderLinkId, parentRelPath, sender);
    return true;
}

/** FR-FLV-15/28 (#10): rename（同名エラー中断・元名維持）。newName は webview インライン編集で確定済み
 *（FR-FLV-28 再オープン① — showInputBox 方式は廃止。空・不変は no-op）。
 * spec 20261208-1354-fv-case-only-rename: 大文字小文字（と NFC / NFD）だけを変える付け直し（Memo.md → memo.md）は同名衝突に数えない。 */
export async function folderViewRename(
    fileManager: NotesFileManager,
    folderLinkId: string,
    relPath: string,
    newName: string,
    deps: FolderViewDeps,
    sender: NotesSender
): Promise<boolean> {
    const root = fileManager.resolveFolderRoot(folderLinkId);
    if (!root) {
        deps.showErrorMessage(deps.t('folderLinkBroken') || 'Linked folder not found. Re-link it first.');
        return false;
    }
    const absSrc = safeResolveUnderFolderRoot(root, relPath);
    if (!absSrc || !fs.existsSync(absSrc)) { return false; }
    const next = newName;
    if (next === undefined || next === null || String(next).trim() === '') { return false; }
    if (String(next).trim() === path.basename(absSrc)) { return false; } // 不変 = no-op
    const parentRel = parentRelOf(relPath);
    const absDst = safeResolveUnderFolderRoot(root, joinRel(parentRel, String(next).trim()));
    if (!absDst) {
        deps.showErrorMessage(deps.t('folderViewInvalidName') || 'Invalid name.');
        return false;
    }
    // spec 20261208-1354 D1: 新しい名前の空きは lstat で見る（symlink はたどらない。壊れた symlink は上の clamp が先に断る）。
    // 'alias' = 大文字小文字（と NFC / NFD）だけ違う綴りで元の項目そのものに当たる（大文字小文字を区別しない APFS・NTFS など）→ 断らず、
    // 同じフォルダの空いている一時の名前を経由して 2 回 rename する（2 回目が失敗したら元の名前に戻す）。
    // 'taken' = 別の実体がある → 今までどおり断る。'free'（大文字小文字を区別する Linux などの Memo.md → memo.md も）→ 今までどおり 1 回
    const target = classifyRenameTarget(absSrc, absDst);
    if (target === 'taken') {
        deps.showErrorMessage(deps.t('folderViewNameConflict') || 'An entry with the same name already exists.');
        return false;
    }
    if (target === 'alias') {
        const moved = renameThroughFreeName(absSrc, absDst, (from, to) => deps.renameFs(from, to));
        if (!moved.ok) {
            if (moved.strandedAt) {
                // 元の名前にも戻せなかった（ほとんど起きない）: 中身は一時の名前で残っている。その名前を知らせ、一覧も今の名前に合わせる
                const stranded = path.basename(moved.strandedAt);
                deps.showErrorMessage((deps.t('folderViewRenameStranded') || 'Could not finish renaming. The item is now named "{name}". Rename it back by hand.')
                    .replace('{name}', () => stranded));
                sendFolderViewList(fileManager, folderLinkId, parentRel, sender);
            } else {
                notifyOperationFailed(deps, moved.error);   // 元の名前のまま
            }
            return false;
        }
    } else {
        try {
            deps.renameFs(absSrc, absDst);
        } catch (e) {
            notifyOperationFailed(deps, e);
            return false;
        }
    }
    // D2: 付け直しの後は 1 回の rename と同じ（一覧を送り直す。フォルダビューの rename が書き換えるものはこれだけ —
    // md の中のリンク・ツリーの台帳・開閉の状態は 1 回の rename でも書き換えていない）
    sendFolderViewList(fileManager, folderLinkId, parentRel, sender);
    return true;
}

/** FR-FLV-26 (#19): 開閉状態の保存。相対パス検証のみ（絶対 / `..` 開始は除外）— fs 実在チェックは
 * 復元側（folderViewList('') — 同梱前フィルタ + prune）の一元責務。書込失敗は sidecar util が silent skip。 */
export async function folderViewStateSave(
    fileManager: NotesFileManager,
    folderLinkId: string,
    expanded: string[],
    _deps: FolderViewDeps,
    _sender: NotesSender
): Promise<boolean> {
    const root = fileManager.resolveFolderRoot(folderLinkId);
    if (!root) { return false; }
    const cleaned = (Array.isArray(expanded) ? expanded : [])
        .filter((v) => typeof v === 'string' && v.trim() !== '')
        .map((v) => String(v))
        .filter((v) => !path.isAbsolute(v) && !v.split(/[\\/]/).some((seg) => seg === '..'));
    saveFolderViewExpanded(root, cleaned);
    return true;
}

/** FR-FLV-15 (#11): delete = 常に trash（恒久削除 API 不使用 — TC-FLV-13 番人）。 */
export async function folderViewDelete(
    fileManager: NotesFileManager,
    folderLinkId: string,
    relPath: string,
    deps: FolderViewDeps,
    sender: NotesSender
): Promise<boolean> {
    const root = fileManager.resolveFolderRoot(folderLinkId);
    if (!root) {
        deps.showErrorMessage(deps.t('folderLinkBroken') || 'Linked folder not found. Re-link it first.');
        return false;
    }
    const abs = safeResolveUnderFolderRoot(root, relPath);
    if (!abs || abs === path.resolve(root)) { return false; } // ルート自身は削除不可
    let isDir = false;
    try { isDir = fs.lstatSync(abs).isDirectory(); } catch { return false; }
    try {
        await deps.trashDelete(abs, isDir);
    } catch (e) {
        notifyOperationFailed(deps, e);
        return false;
    }
    const parentRel = parentRelOf(relPath);
    sendFolderViewList(fileManager, folderLinkId, parentRel, sender);
    return true;
}

/** FR-ACC-04: エントリの Duplicate（md = 資産随伴の同 dir 複製〔duplicateMdEntity・boundary = folderRoot〕
 *  / file = 単体複製 / dir = 非対応通知。clamp 経由・folderRoot 外は不発 — ADRL-ACC-3）。
 *  spec 20261119-1746 L9: HTML は参照先ごと複製（copyFileEntity — 隣に images/ files/、boundary = folderRoot）。 */
export async function folderViewDuplicate(
    fileManager: NotesFileManager,
    folderLinkId: string,
    relPath: string,
    deps: FolderViewDeps,
    sender: NotesSender
): Promise<boolean> {
    const root = fileManager.resolveFolderRoot(folderLinkId);
    if (!root) {
        deps.showErrorMessage(deps.t('folderLinkBroken') || 'Linked folder not found. Re-link it first.');
        return false;
    }
    const abs = safeResolveUnderFolderRoot(root, relPath);
    if (!abs || abs === path.resolve(root) || !fs.existsSync(abs)) { return false; }
    let isDir = false;
    try { isDir = fs.lstatSync(abs).isDirectory(); } catch { return false; }
    // FR-FLV-15 rev3（TASK-11 / ADRL-0132）: **フォルダも Duplicate 対象**。同じ階層に連番で複製する。
    // フォルダはドットを拡張子と見ない（FR-FNM-01: `assets.bak` → `assets.bak-1`）。
    if (isDir) {
        const destName = generateUniqueFileNamePreserving(path.dirname(abs), path.basename(abs), { treatAsDir: true });
        const outcome = await copyFolderRecursive(abs, path.dirname(abs), {
            destName,
            showHidden: readFolderViewShowHidden(root),
        });
        if (!outcome.ok || outcome.dstAbs === null) {
            deps.showErrorMessage(deps.t('folderViewOperationFailed') || 'Duplicate failed.');
            return false;
        }
        sendFolderViewList(fileManager, folderLinkId, parentRelOf(relPath), sender);
        return true;
    }
    const html = fvHtmlSink();   // spec 20261119-1746: Duplicate 1 回 = 1 回の操作
    try {
        if (/\.md$/i.test(abs)) {
            duplicateMdEntity(abs, path.resolve(root), { htmlResults: html.items, htmlFollowLinks: 'embedded' }); // 同 dir 複製 + 隣接資産 + subpage 再帰（ADRL-0078 改訂版）。同じ linkedfd の中なので 📎 の HTML の <a href> の先は複製しない（spec 20261119-1746 D7）
        } else {
            // spec 20261119-1746 L9: HTML は参照先も複製（1:1 — 複製は自分の画像・CSS を持つ。HTML の隣に images/ files/、
            // containment = linkedfd root）。ほかは今までどおり同じ dir へ uniquify コピー。
            // 同じ linkedfd の中なので `<a href>` の先のページは複製せず元を指す（'embedded' — data-safety F2）
            const r = copyFvFileEntity(abs, htmlDestAdjacent(path.dirname(abs)), path.basename(abs), { sourceRoots: [root], followLinks: 'embedded' });
            if (!r) {
                deps.showErrorMessage(deps.t('folderViewOperationFailed') || 'Duplicate failed.');
                return false;
            }
            if (r.html) { html.items.push({ name: path.basename(abs), result: r.html }); }
        }
    } catch (e) {
        notifyOperationFailed(deps, e);
        return false;
    }
    html.commit();
    sendFolderViewList(fileManager, folderLinkId, parentRelOf(relPath), sender);
    return true;
}

/**
 * FR-FDP-08（TASK-08）: linkedfd のエントリ群の件数ゲートに渡す**実件数**を数える（walk → 実件数 → 既存ゲートの 2 段）。
 * フォルダ item は `walkFolderCount`（純関数・書き込み 0）で中身の実ファイル数を数える。
 * folderViewMoveBatch と W12 の folderViewCopyAcrossLinks が共有する（数え方を 2 か所に書かない）。
 */
async function countFvBatchGate(
    root: string | null,
    list: string[]
): Promise<{ gateTotal: number; folderCount: number; innerFileCount: number }> {
    let gateTotal = 0;
    let folderCount = 0; let innerFileCount = 0;
    for (const rel of list) {
        const abs = root ? safeResolveUnderFolderRoot(root, rel) : null;
        let isDir = false;
        try { isDir = !!abs && fs.lstatSync(abs).isDirectory(); } catch { isDir = false; }
        if (!isDir) { gateTotal += 1; continue; }
        folderCount += 1;
        // 🔴 走査は**上限を掛けずに数える**（判定はゲートの仕事）。
        // エンジン既定の maxFiles で走査を打ち切ると `ok:false` になり、そこで 1 件に
        // フォールバックすると**ゲートを甘くする**（2500 ファイルのフォルダが「1 件」で素通りする）。
        const plan = await walkFolderCount(abs as string, {
            showHidden: root ? readFolderViewShowHidden(root) : false,
            maxFiles: Number.MAX_SAFE_INTEGER,
        });
        if (plan.ok) {
            gateTotal += Math.max(1, plan.totalFiles);
            innerFileCount += plan.totalFiles;
        } else {
            // 深さ超過・読めない等で実件数が確定しない → **安全側**に倒してゲートを必ず作動させる
            gateTotal += Number.MAX_SAFE_INTEGER;
        }
    }
    return { gateTotal, folderCount, innerFileCount };
}

/**
 * linkedfd 内一括移動 / 一括複製（FR-FMV-01/03 / FR-CBD-07 / DOM-FvMoveBatchRoute）。
 *
 * 既存 batch 2 本（`folderViewMoveToTreeBatch` / `folderViewMoveInBatch`）と**同じ構造**で書く:
 * `runBatchTransfer` を通すことで **件数ゲート（checkBatchLimit）・確認 modal・集計通知 1 回**が
 * 自動で乗る（NFR-FMV-01 / NFR-FMV-02）。webview から N 回呼ぶのは SEC-1 として禁止済み。
 *
 * 🔴 **per-item 通知を抑止する**（NFR-FMV-02）: 委譲先 `folderViewMove` は内部に
 *    `showErrorMessage` / `notifyOperationFailed` による per-item のエラー通知を持ち、そのまま N 件回すと
 *    トースト洪水になる。`showErrorMessage` を no-op に差し替えた deps を渡し、
 *    理由は戻り値側で集計して `runBatchTransfer` の集計通知 1 回に委ねる。
 * 🔴 **`sendFolderViewList` を uniq して 1 回ずつ**送る: `folderViewMove` は src 親と dst の両方へ
 *    送るので N 件回すと最大 2N 回の再描画メッセージが飛ぶ。per-item の送信を捨て、
 *    ループ後に「src 親の集合 ∪ dst」を uniq して送る。
 * 🔴 `mode` は呼び出し元から**そのまま forward**（`'copy'` は H = clipboard 複製経路のみ）。
 */
export async function folderViewMoveBatch(
    fileManager: NotesFileManager,
    folderLinkId: string,
    srcRelPaths: string[],
    dstDirRelPath: string,
    mode: 'move' | 'copy',
    deps: FolderViewDeps,
    sender: NotesSender,
    moveDeps: FolderMoveDeps
): Promise<{ verdict: BatchLimitVerdict; outcome: BatchOutcome }> {
    const list = (Array.isArray(srcRelPaths) ? srcRelPaths : []).filter((r) => typeof r === 'string' && r.length > 0);
    // per-item の通知と再描画メッセージを飲み込む deps / sender
    const quietDeps: FolderViewDeps = Object.assign({}, deps, { showErrorMessage: () => { /* 集計通知 1 回に委ねる */ } });
    // 🔴 TASK-18 (QUAL-6 / NFR-FMV-02): **`moveDeps` も wrap する**。
    // `FolderMoveDeps` は `FolderViewDeps` とは別インターフェースで独自に `showErrorMessage` を持ち、
    // md 分岐の随伴資産の部分失敗は `cleanupFvMoveSource(moveDeps, ...)` 経由で通知される。
    // `quietDeps` だけを wrap していた iteration 1 は、この経路で per-item トーストが漏れていた。
    // `confirmLarge` / `notifyLimitExceeded` / `notifyOutcome` は**元の `moveDeps` のまま**
    //（件数ゲートと集計通知 1 回は出さなければならない）= 下の `batchDepsOf(moveDeps)` が担う。
    const quietMoveDeps: FolderMoveDeps = Object.assign({}, moveDeps, { showErrorMessage: () => { /* 同上 */ } });
    const parents = new Set<string>();
    const quietSender: NotesSender = {
        postMessage: (message: unknown) => {
            const t = (message as { type?: string } | null)?.type;
            if (t === 'folderViewListResult') { return; }   // ループ後に uniq して送る
            sender.postMessage(message);
        },
    };
    // ADRL-0132: 同名衝突は folderViewMove が常に連番で解決する（3 択・事前衝突判定・全体中止は廃止）。
    // 衝突で失敗・中止しないので、旧 ADRL-0129 の「部分適用」問題は構造的に起きない。

    // FR-FDP-08（TASK-08）: **walk → 実件数 → 既存ゲート**の 2 段（数え方は countFvBatchGate に 1 本化 = W12 と共有）。
    const root = fileManager.resolveFolderRoot(folderLinkId);
    const { gateTotal, folderCount, innerFileCount } = await countFvBatchGate(root, list);
    const htmlResults: HtmlAssetOutcome[] = [];   // spec 20261119-1746: batch = 1 回の操作。HTML の通知はループの後に 1 回
    const r = await runBatchTransfer(list, async (rel) => {
        parents.add(parentRelOf(rel));
        const flags: { partialFail?: boolean; htmlResults?: HtmlAssetOutcome[] } = { htmlResults };
        const ok = await folderViewMove(fileManager, folderLinkId, rel, dstDirRelPath, quietDeps, quietSender, quietMoveDeps, mode, flags);
        // 部分失敗（md・HTML の随伴資産が一部コピーできず source を温存した）は **成功に数えない**。
        // iteration 1 は `folderViewMove` が true を返すため succeeded に入り、失敗が集計に現れなかった。
        if (ok && flags.partialFail) { return { ok: false, reason: 'partial_attachment' }; }
        return { ok, reason: ok ? undefined : 'transfer_failed' };
    }, Object.assign({}, batchDepsOf(moveDeps), { totalCountOverride: gateTotal }));
    notifyHtmlAssetResults(htmlResults);
    if (r.verdict === 'ok') {
        // NFR-FDP-06 / FR-FDP-09（TASK-08）: **何が動いたか**を集計通知に載せる（undo が無いため唯一の手がかり）。
        // フォルダを含む操作は 1 件でも通知する（ファイルのみ 1 件は従来どおり無通知 = 既存 UX 不変）。
        if (folderCount > 0 && typeof moveDeps.showInformationMessage === 'function') {
            moveDeps.showInformationMessage(
                (moveDeps.t('folderTransferSummary') || '{folders} folder(s) ({files} file(s)).')
                    .replace('{folders}', String(folderCount))
                    .replace('{files}', String(innerFileCount)));
        }
        parents.add(dstDirRelPath);
        parents.forEach((rel) => { sendFolderViewList(fileManager, folderLinkId, rel, sender); });
    }
    return r;
}

/** FR-FLV-15 (#17): エントリの Reveal in Finder（clamp 経由・folderRoot 外は不発）。 */
export function folderViewRevealEntry(
    fileManager: NotesFileManager,
    folderLinkId: string,
    relPath: string,
    deps: FolderViewDeps
): boolean {
    const root = fileManager.resolveFolderRoot(folderLinkId);
    if (!root) { return false; }
    const abs = safeResolveUnderFolderRoot(root, relPath);
    if (!abs || !fs.existsSync(abs)) { return false; }
    deps.revealInOS(abs);
    return true;
}

/** FR-FLV-15 (#18): エントリの Copy Path（host→OS clipboard 直 — webview 応答なし = INV-4）。 */
export function folderViewCopyEntryPath(
    fileManager: NotesFileManager,
    folderLinkId: string,
    relPath: string,
    deps: FolderViewDeps
): boolean {
    const root = fileManager.resolveFolderRoot(folderLinkId);
    if (!root) { return false; }
    const abs = safeResolveUnderFolderRoot(root, relPath);
    if (!abs) { return false; }
    deps.clipboardWriteText(abs);
    return true;
}

/**
 * linkedfd のエントリ 1 件（md 以外のファイル / フォルダ）を dst dir へ複製する正典。元は触らない。
 * - フォルダ = folder-copy-engine で再帰（FR-FNM-01: フォルダはドットを拡張子と見ない uniquify）
 * - ファイル = uniquify コピー（`folderViewDuplicate` と同じ関数）
 * - md = 随伴資産ごと（`transferMdWithAssets`。srcRoot を追加 root として許容 = NFR-ACC-02b rev2）
 * - HTML = 参照先ごと（spec 20261119-1746 L8 / L11: HTML の隣に images/ files/、containment = srcRoot）
 * folderViewMove の copy（同じ linkedfd の中）と W12 の folderViewCopyAcrossLinks（別の linkedfd へ）が共有する。
 * spec 20261119-1746（data-safety F2）: 先が srcRoot の中（同じ linkedfd）なら HTML・md の 📎 の HTML の `<a href>` の先は
 * 複製せず元を指す（'embedded'）。別の linkedfd へは 'all'（D7: リンク先も運ぶ）
 * @param htmlResults 運んだ HTML の結果の受け皿（md の 📎 の HTML も。知らせるのは呼ぶ側）
 * @returns 複製先の絶対パス / 失敗なら null
 */
async function copyFvEntryInto(srcRoot: string, absSrc: string, absDstDir: string, htmlResults?: HtmlAssetOutcome[]): Promise<string | null> {
    try {
        if (fs.lstatSync(absSrc).isDirectory()) {
            const destName = generateUniqueFileNamePreserving(absDstDir, path.basename(absSrc), { treatAsDir: true });
            const outcome = await copyFolderRecursive(absSrc, absDstDir, {
                destName,
                showHidden: readFolderViewShowHidden(srcRoot),
            });
            return (outcome.ok && outcome.dstAbs !== null) ? outcome.dstAbs : null;
        }
        const followLinks = fvFollowLinks(srcRoot, [absSrc, absDstDir]);
        if (/\.md$/i.test(path.basename(absSrc))) {
            const r = transferMdWithAssets(absSrc, makeTransferCoords(mdCoords(absSrc), adjacentCoords(absDstDir)), undefined, {
                extraSourceRoots: [srcRoot], htmlResults, htmlFollowLinks: followLinks,
            });
            return r.destMdPath;
        }
        const r = copyFvFileEntity(absSrc, htmlDestAdjacent(absDstDir), path.basename(absSrc), { sourceRoots: [srcRoot], followLinks });
        if (r && r.html) { htmlResults?.push({ name: path.basename(absSrc), result: r.html }); }
        return r ? r.destAbs : null;
    } catch (e) {
        console.error('[Notes] copyFvEntryInto failed:', absSrc, e);
        return null;
    }
}

/**
 * FR-FLV-16 (#12, v1.3.12 改訂 = ADRL-0102): ビュー内移動。
 * - md は随伴転送（transferMdWithAssets + cleanupFvMoveSource — fv 起点 MoveToTree/MoveIntoMd と
 *   同型の第 3 適用先。copy→全成功検証→残留参照温存 trash・同名は uniquify 共存）
 * - 非 md（ファイル/フォルダ）は従来どおり fs.rename（同名/自己子孫/EXDEV は中断・copy+delete 禁止 — 不変）
 * - spec 20261119-1746-html-asset-import D8（paths.md L7）: HTML の移動は md と同じ形（transferHtmlWithAssets +
 *   cleanupFvMoveSource。rename だと隣の images/ files/ が置いていかれる）。HTML の複製（copy）は copyFvEntryInto
 * moveDeps は必須（md 分岐の trash/通知に使う）。唯一の呼び出し元 notesEditorProvider.ts が常に
 * folderMoveDeps を渡す（FR-FLV-34 の deleteFile フォールバック込み）。
 */
export async function folderViewMove(
    fileManager: NotesFileManager,
    folderLinkId: string,
    srcRelPath: string,
    dstDirRelPath: string,
    deps: FolderViewDeps,
    sender: NotesSender,
    moveDeps: FolderMoveDeps,  // md 分岐（ADRL-0102）の随伴転送で必須。呼び出し元は常に渡す
    /**
     * `'copy'` = 複製（source を残す。FR-CBD-07 = linkedfd 内 clipboard 複製 / ADRL-0120）。
     *
     * 🔴 **既定は `'move'`** なので既存の呼び出し元は引数を足さなくてよい（byte 不変）。
     *    `'copy'` を渡すのは **clipboard 経路（H）だけ** — **D&D の fv 内移動は `'move'` のまま**
     *    （ADRL-0106 の「fv 内移動には触れない」条項を維持。ADRL-0117 が明記した
     *    「同一面でも D&D = 移動 / clipboard = 複製」の非対称がここで実装として現れる）。
     * 🔴 新関数 `folderViewCopy` を作らないのは、root 解決 / `safeResolveUnderFolderRoot` /
     *    自己子孫ガード / md 判定 / `sendFolderViewList` の src・dst 両側送信 を丸ごと複製することになり、
     *    **path safety のガードが 2 実装に分かれる**ため（ADRL-0120 の Considered Options 2 を却下）。
     */
    mode: 'move' | 'copy' = 'move',
    /**
     * TASK-18 (QUAL-6): md 分岐の随伴資産が部分失敗したことを呼び出し元へ surface する out-param。
     * 単一経路（既存 2 呼び出し元）は渡さない = 戻り値の意味論は byte 不変。
     * batch 経路だけがこれを見て `runBatchTransfer` の集計に載せる。
     * spec 20261119-1746: htmlResults = batch が渡す HTML の結果の受け皿（無ければこの 1 回の操作で知らせる）
     */
    outFlags?: { partialFail?: boolean; htmlResults?: HtmlAssetOutcome[] }
): Promise<boolean> {
    const html = fvHtmlSink(outFlags?.htmlResults);
    const root = fileManager.resolveFolderRoot(folderLinkId);
    if (!root) {
        deps.showErrorMessage(deps.t('folderLinkBroken') || 'Linked folder not found. Re-link it first.');
        return false;
    }
    const absSrc = safeResolveUnderFolderRoot(root, srcRelPath);
    const absDstDir = safeResolveUnderFolderRoot(root, dstDirRelPath);
    if (!absSrc || !absDstDir || !fs.existsSync(absSrc)) { return false; }
    let dstIsDir = false;
    try { dstIsDir = fs.statSync(absDstDir).isDirectory(); } catch { return false; }
    if (!dstIsDir) { return false; }
    // フォルダを自分自身/自分の子孫へ → no-op エラー
    if (absDstDir === absSrc || absDstDir.startsWith(absSrc + path.sep)) {
        deps.showErrorMessage(deps.t('folderViewMoveIntoSelf') || 'Cannot move a folder into itself.');
        return false;
    }
    let absDst = path.join(absDstDir, path.basename(absSrc));
    // 同一位置 no-op は **move だけ**（ADRL-0133 / INV-FNM-2）。copy は同一位置でも
    // 下の md 分岐 / copy 分岐の uniquify で連番複製に進む（Cmd+C → そのまま Cmd+V = その場複製）。
    if (mode === 'move' && absDst === absSrc) { return false; }

    if (/\.md$/i.test(path.basename(absSrc)) && fs.statSync(absSrc).isFile()) {
        // ── md 分岐（ADRL-0102）: 同名は engine の uniquify に委ねるため衝突チェックしない ──
        // spec 20261119-1746（data-safety F2 / regressions F4）: 同じ linkedfd の中なので 📎 の HTML は埋め込まれるものだけ運び、
        // `<a href>` の先のページ（HTML・md）は運ばず元を指す（'embedded'）= 後始末でリンク先のページを消さない
        const report: MdPasteAssetReport = { copied: [], copyFailed: [], skipped: [] };
        // CRS-AC-7: 移動先の写し（ゴミ箱が使えないとき、元を完全に消す前に確かめる — 書き換えて写すので「読んだ元」「書いた写し」も）
        const mdDigest: BodyDigest = {};
        let mdCopy: MovedCopy;
        try {
            const r = transferMdWithAssets(absSrc, makeTransferCoords(mdCoords(absSrc), adjacentCoords(absDstDir)), undefined, {
                extraSourceRoots: [root], report, htmlResults: html.items, htmlFollowLinks: 'embedded', // NFR-ACC-02b rev2: linkedfd root 境界
                bodyDigest: mdDigest,
            });
            mdCopy = { absPath: r.destMdPath, digest: mdDigest };
        } catch (e) {
            notifyOperationFailed(deps, e);
            return false; // 複製失敗 → 元不変（INV-5）
        }
        // ADRL-0120: `transferMdWithAssets` は元から copy。**削除フェーズを呼ばなければ複製**になる
        //（ADRL-0106 が面間複製で採った「source 側処理だけ止める」形と同型）。
        if (mode === 'move') {
            const cleanup = await cleanupFvMoveSource(moveDeps, root, absSrc, mdCopy, report, html.items); // 全成功時のみ削除・残留参照温存
            if (cleanup.partialFail && outFlags) { outFlags.partialFail = true; } // TASK-18: batch の集計へ
        }
        html.commit();
        const srcParentRelMd = parentRelOf(srcRelPath);
        sendFolderViewList(fileManager, folderLinkId, srcParentRelMd, sender);
        if (dstDirRelPath !== srcParentRelMd) {
            sendFolderViewList(fileManager, folderLinkId, dstDirRelPath, sender);
        }
        return true;
    }

    if (mode === 'move' && isHtmlFileName(path.basename(absSrc)) && fs.statSync(absSrc).isFile()) {
        // ── HTML 分岐（spec 20261119-1746 D8 / paths.md L7）: md 分岐と同じ形。参照先ごと移動先へコピー（HTML の隣に
        // images/ files/・containment = linkedfd root・同名は engine の uniquify）→ 全部運べたときだけ元の HTML と、
        // ほかの md・HTML が使わない参照先を trash（cleanupFvMoveSource）。複製（copy）は下の copyFvEntryInto。
        // 同じ linkedfd の中なので埋め込まれるもの（画像・CSS・script・フォント・iframe）だけ運び、`<a href>` の先のページは
        // 運ばず元を指す（'embedded' — data-safety F2: リンクでつながったページとその資産を後始末で消さない） ──
        const report: MdPasteAssetReport = { copied: [], copyFailed: [], skipped: [] };
        const htmlDigest: BodyDigest = {};   // CRS-AC-7: URL を書き換えて写したときだけ埋まる（書き換えなければバイトのコピー）
        let moved: HtmlTransferResult;
        try {
            moved = transferHtmlWithAssets(absSrc, htmlDestAdjacent(absDstDir), {
                sourceRoots: [root], report, preferredName: path.basename(absSrc), followLinks: 'embedded', bodyDigest: htmlDigest,
            });
        } catch (e) {
            notifyOperationFailed(deps, e);
            return false; // 複製失敗 → 元不変（INV-5）
        }
        html.items.push({ name: path.basename(absSrc), result: moved });
        const htmlCopy: MovedCopy = { absPath: moved.destHtmlPath, digest: htmlDigest };
        const cleanup = await cleanupFvMoveSource(moveDeps, root, absSrc, htmlCopy, report, html.items); // 全成功時のみ削除・残留参照温存
        if (cleanup.partialFail && outFlags) { outFlags.partialFail = true; } // TASK-18: batch の集計へ
        html.commit();
        const srcParentRelHtml = parentRelOf(srcRelPath);
        sendFolderViewList(fileManager, folderLinkId, srcParentRelHtml, sender);
        if (dstDirRelPath !== srcParentRelHtml) {
            sendFolderViewList(fileManager, folderLinkId, dstDirRelPath, sender);
        }
        return true;
    }

    // ADRL-0120（非 md 分岐の copy）: rename の代わりに **既存の uniquify コピー**を使う。
    // `folderViewDuplicate` が既に使っている関数なので新規のコピー経路を書かない。
    // 同名衝突は uniquify する（move も ADRL-0132 で連番に統一）。
    if (mode === 'copy') {
        // FR-FDP-06 / ADRL-0124（TASK-11）: **フォルダも複製する**。
        // 旧実装はここで拒否通知を出して return していたが、webview 側が先に dir を捨てていたため
        // **到達不能な dead branch** だった（CHANGELOG の記載と実挙動が矛盾していた）。
        // 新エンジンに委譲し、同名は uniquify。複製の本体は copyFvEntryInto（W12 の別 linkedfd への複製と共有）
        const copied = await copyFvEntryInto(root, absSrc, absDstDir, html.items);
        if (!copied) {
            deps.showErrorMessage(deps.t('folderViewOperationFailed') || 'Copy failed.');
            return false;
        }
        html.commit();
        const srcParentRelCopy = parentRelOf(srcRelPath);
        sendFolderViewList(fileManager, folderLinkId, srcParentRelCopy, sender);
        if (dstDirRelPath !== srcParentRelCopy) {
            sendFolderViewList(fileManager, folderLinkId, dstDirRelPath, sender);
        }
        return true;
    }
    if (fs.existsSync(absDst)) {
        // FR-FLV-16 rev4 / FR-FNM-01 / ADRL-0132: 同名衝突は**常に連番の別名**で移動する
        // （3 択・拒否・上書きは廃止。種別・件数で分岐しない。改名は通知しない = ユーザー裁定 2026-09-30）。
        // 既存エントリは置き換えない（NFR-FNM-01）。フォルダはドットを拡張子と見ない。
        let isDirSrc = false;
        try { isDirSrc = fs.lstatSync(absSrc).isDirectory(); } catch { isDirSrc = false; }
        const alt = generateUniqueFileNamePreserving(absDstDir, path.basename(absSrc), { treatAsDir: isDirSrc });
        absDst = path.join(absDstDir, alt);
    }
    try {
        deps.renameFs(absSrc, absDst);
    } catch (e: any) {
        // EXDEV 含めエラー中断（copy+delete フォールバック禁止 — 受容事項 5）
        if (e && e.code === 'EXDEV') {
            deps.showErrorMessage(deps.t('folderViewMoveExdev') || 'Cannot move across devices.');
        } else {
            notifyOperationFailed(deps, e);
        }
        return false;
    }
    const srcParentRel = parentRelOf(srcRelPath);
    sendFolderViewList(fileManager, folderLinkId, srcParentRel, sender);
    if (dstDirRelPath !== srcParentRel) {
        sendFolderViewList(fileManager, folderLinkId, dstDirRelPath, sender);
    }
    return true;
}

/**
 * FR-TF-01 (§4a): 外部 D&D の 1 ファイルを tree file item として登録する。
 * bytes は base64。50MB 超は decode 前に長さから推定して skip + notify（巨大 Buffer alloc を避ける）。
 * kind!=='file' は従来 md 経路が扱うため null を返す。衝突解決は registerTreeFile 内の shared uniquify。
 * @returns 登録した item id / null（md・skip・不正）
 */
export function registerExternalDroppedFileItem(
    fileManager: NotesFileManager,
    item: { kind: string; name: string; bytes?: string },
    parentId: string | null,
    index: number,
    notify?: (name: string) => void
): string | null {
    if (!item || item.kind !== 'file') { return null; }
    const b64 = typeof item.bytes === 'string' ? item.bytes : '';
    if (externalDropTooLarge(b64)) {
        if (typeof notify === 'function') { notify(item.name); }
        return null;
    }
    const buf = Buffer.from(b64, 'base64');
    // spec 20261201-1713-canvas: .canvas は md（registerMarkdownFile）と同じく中身から canvas の項目に。場所が分からないので画像は
    // 運べない（件数は treeDropWithoutPathItems が知らせる）。読めない canvas（壊れた JSON・未知の version）は今までどおり添付
    if (isCanvasFilePath(item.name)) {
        const canvasId = fileManager.importCanvasFromText(buf.toString('utf8'), item.name, parentId, index);
        if (canvasId) { return canvasId; }
    }
    return fileManager.registerTreeFile(item.name, item.name, parentId, index, buf);
}

/**
 * spec 20261201-1713-canvas: canvas の中身が参照するローカルの画像（相対パスの src）の数。読めない canvas（添付で入る）は 0。
 * 画像の src の一覧は正典 canvas-model.listImageSrcs（URL 形・絶対パスは数えない — 運ぶ対象ではない）。
 * round2 D10: ファイルのカードの実体（listFileSrcs）も同じく運べないので数える。D2: この版が知らない種類の item・欄の src も（listUnknownSrcsLoose）
 */
function canvasLocalImageCount(text: string): number {
    const parsed = parseCanvasText(text);
    if (!parsed.ok || parsed.readOnly || !parsed.canvas) { return 0; }
    return (canvasModelCjs.listImageSrcs(parsed.canvas) as string[]).concat(canvasModelCjs.listFileSrcs(parsed.canvas) as string[])
        .concat(canvasModelCjs.listUnknownSrcsLoose(parsed.canvas) as string[])
        .filter((src) => !/^[a-z][a-z0-9+.-]*:/i.test(src) && !path.isAbsolute(src) && !/^[a-zA-Z]:[\\/]/.test(src)).length;
}

/** FR-TF-01 (§4a): 外部 D&D の 1 ファイルの上限（webview の MAX_ATTACH_BYTES と同じ 50MB）。base64 の長さから推定（decode 前） */
function externalDropTooLarge(b64: string): boolean {
    return Math.floor(b64.length * 3 / 4) > 50 * 1024 * 1024;
}

/**
 * spec 20261119-1746 D4（paths.md T1）: 中身だけ届いたツリーへの D&D（notesRegisterExternalMd の items）のうち、
 * ローカルの画像・ファイルを参照している HTML・md の名前と件数（notifyDropWithoutPath にそのまま渡す。0 件は入れない）。
 * 名前は md = 登録したタイトル（outliner の A1 = dropUnresolvedRefsOf と同じ）、HTML = ファイル名。
 * 登録されない項目（50MB 超 — registerExternalDroppedFileItem と同じ上限）は数えない。
 */
export function treeDropWithoutPathItems(
    items: Array<{ kind?: string; name?: string; content?: string; bytes?: string } | null | undefined>
): Array<{ name: string; count: number }> {
    const out: Array<{ name: string; count: number }> = [];
    for (const it of Array.isArray(items) ? items : []) {
        if (!it) { continue; }
        if (it.kind === 'md') {
            const name = it.name || 'untitled.md';
            const content = typeof it.content === 'string' ? it.content : '';
            const count = countLocalRefsInContent(name, content);
            if (count > 0) { out.push({ name: resolveSubpageTitle(content, name), count }); }
        } else if (it.kind === 'file' && typeof it.name === 'string' && isHtmlFileName(it.name)) {
            const b64 = typeof it.bytes === 'string' ? it.bytes : '';
            if (externalDropTooLarge(b64)) { continue; }
            const count = countLocalRefsInContent(it.name, Buffer.from(b64, 'base64'));
            if (count > 0) { out.push({ name: it.name, count }); }
        } else if (it.kind === 'file' && typeof it.name === 'string' && isCanvasFilePath(it.name)) {
            // spec 20261201-1713-canvas: canvas の画像（相対パスの src）は運べない（registerExternalDroppedFileItem）
            const b64 = typeof it.bytes === 'string' ? it.bytes : '';
            if (externalDropTooLarge(b64)) { continue; }
            const count = canvasLocalImageCount(Buffer.from(b64, 'base64').toString('utf8'));
            if (count > 0) { out.push({ name: it.name, count }); }
        }
    }
    return out;
}

/**
 * spec 20261119-1746（paths.md T2 / T5）: 場所の分かる外のファイル 1 件をツリーへ登録する（エクスプローラーの D&D・
 * Electron で場所の取れた Finder の D&D・+file）。
 * - md（D3）: md のフォルダの中の画像・📎・subpage を運ぶ（registerFolderIntoTreeAt の md と同じ transferMdWithAssets。
 *   containment = md の座標 = md のフォルダ。外を指すものは運ばずリンクも元のまま）
 * - ほか: registerTreeFileFromPath（HTML は参照先ごと note の images/ files/ へ。containment = HTML のフォルダだけ）
 * - spec 20261119-1746 D2 / D3（coverage F2 / regressions F5）: md が外を指して運ばなかった参照も HTML と同じ通知で件数を知らせる
 *   （htmlResults に mdOwnOutsideOutcome を積む。知らせるのは呼ぶ側 = 1 回の操作で 1 回）
 * @returns 登録できたか（false = 実体を運べなかった。台帳は触らない）
 */
function registerExternalFileIntoTree(
    fileManager: NotesFileManager,
    fsPath: string,
    parentId: string | null,
    index: number,
    htmlResults: HtmlAssetOutcome[]
): boolean {
    const name = path.basename(fsPath);
    if (/\.md$/i.test(name)) {
        const content = fs.readFileSync(fsPath, 'utf8');
        const title = resolveSubpageTitle(content, name);
        const report: MdPasteAssetReport = { copied: [], copyFailed: [], skipped: [] };
        const htmlBefore = htmlResults.length;
        // 名前は今までの registerMarkdownFile と同じ新しい id（<id>.md。元の名前だと .out の id と重なると登録できない）
        const r = transferMdWithAssets(fsPath, makeTransferCoords(mdCoords(fsPath), noteCoords(fileManager.getMainFolderPath())),
            `${NotesFileManager.generateOutlineId()}.md`, { htmlResults, report });
        const outside = mdOwnOutsideOutcome(name, report, htmlResults.slice(htmlBefore));
        if (outside) { htmlResults.push(outside); }
        return fileManager.registerExistingMdFile(path.basename(r.newName, '.md'), title, parentId, index);
    }
    // spec 20261201-1713-canvas: .canvas は md と同じく canvas の項目に（画像は canvas のフォルダの中のものを note の images/ へ写す —
    // md の containment と同じ）。読めない canvas（壊れた JSON・未知の version）は下の添付（今までどおり）
    if (isCanvasFilePath(name) && fileManager.importCanvasFileFromPath(fsPath, parentId, index, { sourceRoots: [path.dirname(fsPath)] })) {
        return true;
    }
    const reg = fileManager.registerTreeFileFromPath(fsPath, name, parentId, index);
    if (!reg) { return false; }
    if (reg.html) { htmlResults.push({ name, result: reg.html }); }
    return true;
}

/**
 * spec 20261119-1746 D2 / D3: md の 1 枚取り込みで、md（と subpage）自身の参照のうち外を指して運ばなかったものの通知
 * （mdOutsideOutcome = report.skipped のうち実在するもの）。report.skipped には 📎 の HTML の外・無い参照も入る
 * （その HTML の結果 fromHtml で別に知らせる）ので、その分を 1 件ずつ引いてから渡す（同じ参照を 2 回数えない）
 */
function mdOwnOutsideOutcome(name: string, report: MdPasteAssetReport, fromHtml: HtmlAssetOutcome[]): HtmlAssetOutcome | null {
    const left = new Map<string, number>();
    for (const o of fromHtml) {
        for (const p of [...o.result.outside, ...o.result.missing]) { left.set(p, (left.get(p) || 0) + 1); }
    }
    const own = report.skipped.filter((p) => {
        const n = left.get(p) || 0;
        if (n > 0) { left.set(p, n - 1); return false; }
        return true;
    });
    return mdOutsideOutcome(name, { copied: [], copyFailed: [], skipped: own });
}

/**
 * FR-TF-17 (§4k): VS Code Explorer uri-list drop の uris[] を host fs 直読みで tree に登録する。
 * webview は URI を送るだけ（FileReader 非経由 → 50MB cap なし = ADRL-C Decision 2。
 * buffered 経路の cap は webview メモリ保護が根拠で、host 直読みには該当しない）。
 * - file: / vscode-remote: scheme を受理（droppedUriToFsPath 正典 — FR-RMT-01。他 scheme は silent skip）
 * - 不存在 / ディレクトリは skip
 * - `.md`（case-insensitive）→ 随伴転送で note 直下へ（title は H1 / stem = 既存 md 経路と同一。spec 20261119-1746 D3:
 *   md のフォルダの中の画像・📎・subpage も運ぶ）
 * - その他 → registerTreeFileFromPath（sanitize §4y + uniquify §4z。HTML は参照先ごと — spec 20261119-1746 T2）
 * - 挿入は uri 列挙順に index 連番（skip は index を消費しない）・postback は登録 ≥1 件で 1 回
 */
/**
 * 2026-09-05 裁定 R37（reviewer iteration 8 / SEC-9）: 登録前の**上限プリフライト**。
 * `registerFolderIntoTree` の再帰は `fs.statSync`（= symlink 追従）で降りるため、
 * **祖先を指す symlink** を含むフォルダで無限再帰になり得た。また件数上限が無いため、
 * 数万ファイルのフォルダ 1 個の drop で extension host が同期 read/write で固まり得た。
 * ここで **register walk と同じ意味論（statSync 追従・dotfile 除外）**で先に数え、
 * `'too_many'`（ファイル > maxFiles）/ `'too_deep'`（深さ > maxDepth）なら**1 件も作らずに中断**する
 * （NFR-MSEL-02 / NFR-OIF-03 の「列挙段階で中断 = コピー 0」と同じ契約）。symlink 循環は
 * 深さが単調増加するので必ず `'too_deep'` で有限停止する。
 *
 * `walkFolderForImport`（outliner 側）は `withFileTypes` で symlink を**除外**するため、
 * あちらの結果でこちらの walk を縛ることはできない（意味論が違う = 別実装が必要な理由）。
 */
export function checkFolderRegisterLimits(
    dirAbs: string,
    limits?: { maxFiles?: number; maxDepth?: number }
): 'ok' | 'too_many' | 'too_deep' {
    const maxFiles = limits?.maxFiles ?? FOLDER_IMPORT_MAX_FILES;
    const maxDepth = limits?.maxDepth ?? FOLDER_IMPORT_MAX_DEPTH;
    let files = 0;
    const walk = (abs: string, depth: number): 'ok' | 'too_many' | 'too_deep' => {
        if (depth > maxDepth) { return 'too_deep'; }
        // 🔴 2026-09-16 訂正: **symlink 非追従**（`withFileTypes` + `isSymbolicLink()` skip）。
        // 旧実装は `statSync`（追従）で降りていたため、祖先を指す symlink で無限再帰になり得た
        // （深さ上限で有限停止はするが、意図しないツリーを取り込む）。既存 3 engine
        // （walkFolderForImport / fv-residual-refs / readFolderEntriesAt）と dirent 意味論を揃える。
        // 登録側（registerFolderIntoTreeAt）と**同じ規則**で数えないとプリフライトと実登録がズレる。
        let dirents: fs.Dirent[] = [];
        try { dirents = fs.readdirSync(abs, { withFileTypes: true }); } catch { return 'ok'; }
        const visible = dirents
            .filter((d) => !d.name.startsWith('.') && !d.isSymbolicLink())
            .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
        for (const d of visible) {
            const child = path.join(abs, d.name);
            if (d.isDirectory()) {
                const r = walk(child, depth + 1);
                if (r !== 'ok') { return r; }
            } else if (d.isFile()) {
                files++;
                if (files > maxFiles) { return 'too_many'; }
            }
        }
        return 'ok';
    };
    return walk(dirAbs, 1);
}

/**
 * 2026-09-05 R27: 外部フォルダ → note tree。tree に**フォルダ item**を作り、中身を md item（内容コピー）/ file item（実体コピー）として
 * 再帰登録する（サブフォルダは tree フォルダ）。dotfile は除外。戻り値 = 登録した item 数（フォルダ含む・0 = 何も作らず）。
 * `createFolder(title, parentId, afterId)` は afterId 無しで先頭 unshift するため、index 位置に置くには前兄弟を afterId に渡す。
 *
 * 裁定 R37: 呼び出し（トップレベル）で `checkFolderRegisterLimits` を通し、上限超過なら **0 件で中断**して
 * `out.limit` に理由を立てる（呼び出し側が通知 1 回）。プリフライト後も内側に深さ上限を残すのは
 * TOCTOU（プリフライトと登録の間に symlink が張られる）に対する二重防御。
 *
 * spec 20261119-1746-html-asset-import（paths.md T3 / T4・D9）: HTML は registerTreeFileFromPath で参照先ごと note の
 * images/ files/ へ（containment = 落としたフォルダ）。HTML が参照するファイル（computeHtmlClosure）は別の項目にせず
 * （HTML と一緒に運ぶ = 二重にコピーしない）、それだけが入ったフォルダも作らない（Import folder・linkedfd → ツリーと同じ）。
 * HTML の無いフォルダは今までどおり。htmlResults = 運んだ HTML の結果の受け皿（知らせるのは呼ぶ側）。
 */
export function registerFolderIntoTree(
    fileManager: NotesFileManager,
    dirAbs: string,
    parentId: string | null,
    index: number,
    out?: FolderRegisterOutcome,
    htmlResults?: HtmlAssetOutcome[]
): number {
    const verdict = checkFolderRegisterLimits(dirAbs);
    if (verdict !== 'ok') {
        if (out) { out.limit = verdict; }
        console.warn('[Notes] registerFolderIntoTree aborted (%s): %s', verdict, dirAbs);
        return 0;
    }
    return registerFolderIntoTreeAt(fileManager, dirAbs, parentId, index, 1, out, dirAbs, treeFolderHtmlPlan(dirAbs), htmlResults);
}

/** 裁定 R37: 上限超過の理由チャネル（i18n key は Import folder と共用 = `importFolderTooMany`） */
export type FolderRegisterOutcome = { limit?: 'too_many' | 'too_deep' };

/** spec 20261119-1746 D9: フォルダの HTML が運ぶ参照先（closure ≡ 転送が運ぶ集合）と、中身が全部それのフォルダ（path.resolve 済み） */
interface TreeFolderHtmlPlan { closure: Set<string>; closureOnlyDirs: Set<string> }

/**
 * spec 20261119-1746 D9: 落としたフォルダの HTML の closure を、Import folder と同じ walk（walkFolderForImport — dotfile と
 * symlink を除く = 登録の walk と同じ集合）と同じ規則（computeHtmlClosure・hasNonClosureDescendant）で求める。
 * HTML が無ければ空 = 今までどおり。walk が上限で止まったら（プリフライト後に増えた = TOCTOU）空にする（今までどおり全部登録）
 */
function treeFolderHtmlPlan(dirAbs: string): TreeFolderHtmlPlan {
    const plan: TreeFolderHtmlPlan = { closure: new Set(), closureOnlyDirs: new Set() };
    const walked = walkFolderForImport(dirAbs);
    if (!walked.ok) { return plan; }
    plan.closure = computeHtmlClosure(walked.entries, dirAbs);
    if (plan.closure.size === 0) { return plan; }
    const visit = (list: FolderImportEntry[], base: string): void => {
        for (const e of list) {
            if (e.kind !== 'dir') { continue; }
            const abs = path.resolve(base, e.name);
            if (!hasNonClosureDescendant(e, plan.closure)) { plan.closureOnlyDirs.add(abs); continue; }
            visit(e.children, abs);
        }
    };
    visit(walked.entries, dirAbs);
    return plan;
}

function registerFolderIntoTreeAt(
    fileManager: NotesFileManager,
    dirAbs: string,
    parentId: string | null,
    index: number,
    depth: number,
    out?: FolderRegisterOutcome,
    /** 資産随伴の探索根（= 落としたフォルダ自身）。それより外は複製せずリンク原文を温存する。 */
    srcRoot: string = dirAbs,
    /** spec 20261119-1746 D9: HTML の closure（別の項目にしないファイル・フォルダ） */
    plan: TreeFolderHtmlPlan = { closure: new Set(), closureOnlyDirs: new Set() },
    htmlResults?: HtmlAssetOutcome[]
): number {
    if (depth > FOLDER_IMPORT_MAX_DEPTH) {
        if (out) { out.limit = 'too_deep'; }
        console.warn('[Notes] registerFolderIntoTree depth cap:', dirAbs);
        return 0;
    }
    // 🔴 2026-09-16 訂正: **symlink 非追従**（プリフライトと同一規則）。
    let dirents: fs.Dirent[] = [];
    try { dirents = fs.readdirSync(dirAbs, { withFileTypes: true }); } catch { return 0; }
    const visibleDirents = dirents
        .filter((d) => !d.name.startsWith('.') && !d.isSymbolicLink())
        .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    const st = fileManager.getStructure();
    const siblings = parentId && st.items[parentId] && (st.items[parentId] as any).type === 'folder'
        ? ((st.items[parentId] as any).childIds as string[]) : st.rootIds;
    const safeIndex = Math.max(0, Math.min(index, siblings.length));
    const afterId = safeIndex > 0 ? siblings[safeIndex - 1] : null;
    const before = new Set(Object.keys(st.items));
    const after = fileManager.createFolder(path.basename(dirAbs) || 'folder', parentId, afterId);
    const folderId = Object.keys(after.items).find((id) => !before.has(id) && (after.items[id] as any).type === 'folder');
    if (!folderId) { return 0; }
    let made = 1;
    let cursor = 0;
    for (const d of visibleDirents) {
        const abs = path.join(dirAbs, d.name);
        const n = d.name;
        if (d.isDirectory()) {
            if (plan.closureOnlyDirs.has(path.resolve(abs))) { continue; }   // D9: 中身は全部 HTML の参照先（HTML と一緒に運ぶ）
            const sub = registerFolderIntoTreeAt(fileManager, abs, folderId, cursor, depth + 1, out, srcRoot, plan, htmlResults);
            if (sub > 0) { made += sub; cursor++; }
            continue;
        }
        if (!d.isFile()) { continue; }
        if (plan.closure.has(path.resolve(abs))) { continue; }   // D9: HTML の参照先は別の項目にしない
        try {
            if (/\.md$/i.test(n)) {
                // 🔴 2026-09-16 訂正（FR-ACC-01 / FR-FDP-05 と同じ扱い）: **資産随伴を通す**。
                // 旧実装は `registerMarkdownFile(content)` で本文をそのまま登録していたため、
                // フォルダ内 md が参照する画像 / 📎 / subpage が複製されず note 側で解決できなかった
                // （linkedfd 経由の A-2 は `transferMdWithAssets` を通しているのに外部経路だけ非対称だった）。
                // 探索根は**落としたフォルダ自身**（`srcRoot`）= それより外は複製せずリンク原文を温存する。
                const content = fs.readFileSync(abs, 'utf8');
                const title = extractFirstH1(content) || n.replace(/\.md$/i, '');
                const r = transferMdWithAssets(
                    abs,
                    makeTransferCoords(mdCoords(abs), noteCoords(fileManager.getMainFolderPath())),
                    undefined,
                    { extraSourceRoots: [srcRoot], htmlResults });
                fileManager.registerExistingMdFile(path.basename(r.newName, '.md'), title, folderId, cursor);
            } else if (isCanvasFilePath(n)) {
                // spec 20261201-1713-canvas: md と同じく canvas の項目に（画像は note の images/ へ写して src を書き換える。
                // containment = 落としたフォルダ）。読めない canvas（壊れた JSON・未知の version）は今までどおり添付
                if (!fileManager.importCanvasFileFromPath(abs, folderId, cursor, { sourceRoots: [srcRoot] })) {
                    fileManager.registerTreeFile(n, n, folderId, cursor, fs.readFileSync(abs));
                }
            } else if (isHtmlFileName(n)) {
                // spec 20261119-1746 T3 / T4: HTML は参照先ごと note の images/ files/ へ（containment = 落としたフォルダ）。運べなければ飛ばす
                const reg = fileManager.registerTreeFileFromPath(abs, n, folderId, cursor, { sourceRoots: [srcRoot] });
                if (!reg) { continue; }
                if (reg.html) { htmlResults?.push({ name: n, result: reg.html }); }
            } else {
                fileManager.registerTreeFile(n, n, folderId, cursor, fs.readFileSync(abs));
            }
            made++; cursor++;
        } catch (e) {
            console.error('[Notes] registerFolderIntoTree skip:', abs, e);
        }
    }
    return made;
}

/**
 * 2026-09-05 R27（Finder 経路）: webview が FileSystem API で読んだフォルダ payload → tmp に実体化 → registerFolderIntoTree。
 * spec 20261119-1746 T4: 一時フォルダの中を指す HTML の参照先は運ぶ（containment = そのフォルダ）。
 * フォルダ 1 つごとに message が来る（複数のフォルダの drop は複数本）ので、運べなかった分はまとめて 1 回知らせる。
 */
export function registerExternalDroppedFolder(
    fileManager: NotesFileManager,
    payload: DroppedFolderPayload,
    parentId: string | null,
    index: number,
    sender: NotesSender,
    out?: FolderRegisterOutcome
): number {
    const mat = materializeDroppedFolder(payload);
    if (!mat) { return 0; }
    try {
        // 裁定 R37: 上限超過は 0 件で中断し、理由を out 経由で呼び出し側（provider）へ返す
        const htmlResults: HtmlAssetOutcome[] = [];
        const made = registerFolderIntoTree(fileManager, mat.root, parentId, index, out, htmlResults);
        queueHtmlAssetResults(htmlResults);
        if (made > 0) { sendFileListWithStructure(fileManager, sender); }
        return made;
    } finally {
        try { fs.rmSync(mat.tmpBase, { recursive: true, force: true }); } catch { /* best effort */ }
    }
}

/**
 * 2026-09-05 R25: outliner node 群（.out JSON から）→ Export folder の `ExportNode[]`（webview `buildExportTree` と同じ写像）。
 * `nodeIds` は選択集合の root（無ければ `nodeId` 1 件）。存在しない id は落とす。
 */
export function buildExportNodesFromOutData(
    outData: { nodes?: Record<string, any> },
    nodeIds: string[]
): ExportNode[] {
    const nodes = outData.nodes || {};
    const build = (id: string): ExportNode | null => {
        const n = nodes[id];
        if (!n) { return null; }
        const children: ExportNode[] = [];
        for (const c of (Array.isArray(n.children) ? n.children : [])) { const b = build(c); if (b) { children.push(b); } }
        return {
            id: n.id, text: String(n.text || ''), subtext: String(n.subtext || ''),
            pageId: (n.isPage && n.pageId) ? String(n.pageId) : null,
            filePath: n.filePath ? String(n.filePath) : null,
            images: Array.isArray(n.images) ? n.images.slice() : [],
            children,
        };
    };
    const out: ExportNode[] = [];
    for (const id of nodeIds) { const b = build(id); if (b) { out.push(b); } }
    return out;
}

/**
 * W9: outliner の clipboard の nodes（平らな `{text, level, ...}` の列 = getSelectedNodesData の形）を
 * Export folder の `ExportNode[]` にする（level で親子を戻す。buildExportNodesFromOutData と同じ写像）。
 */
export function buildExportNodesFromClipNodes(
    nodes: Array<{ text?: string; level?: number; isPage?: boolean; pageId?: string | null; filePath?: string | null; images?: string[] }>
): ExportNode[] {
    const roots: ExportNode[] = [];
    const stack: { level: number; node: ExportNode }[] = [];
    for (const n of Array.isArray(nodes) ? nodes : []) {
        if (!n) { continue; }
        const level = Math.max(0, Number(n.level) || 0);
        const en: ExportNode = {
            text: String(n.text || ''), subtext: '',
            pageId: (n.isPage && n.pageId) ? String(n.pageId) : null,
            filePath: n.filePath ? String(n.filePath) : null,
            images: Array.isArray(n.images) ? n.images.slice() : [],
            children: [],
        };
        while (stack.length > 0 && stack[stack.length - 1].level >= level) { stack.pop(); }
        if (stack.length === 0) { roots.push(en); } else { stack[stack.length - 1].node.children!.push(en); }
        stack.push({ level, node: en });
    }
    return roots;
}

/**
 * W9: outliner の cut を linkedfd へ貼るときの書き出し元。cut の node は .out から消えている
 * （単一 cut は中身が空になっている）ので disk からは作れない。payload に clipboard の印（`clip`）があり、
 * Store が同じ cut（同じ .out・同じ text/plain）を持っているときだけ Store の nodes を返す。
 * それ以外（D&D・copy・別の操作の Store）は null = 従来どおり disk の .out から作る。
 */
export function cutClipNodesForOut(
    payload: { clip?: { isCut?: boolean; plainText?: string } } | null | undefined,
    outPath: string
): ClipboardNodeData[] | null {
    const clip = payload && payload.clip;
    if (!clip || !clip.isCut) { return null; }
    const store = OutlinerClipboardStore.peek();
    if (!store || !store.isCut || !store.sourceOutFilePath || !sameRealPath(store.sourceOutFilePath, outPath)) { return null; }
    if (String(store.plainText || '').trim() !== String(clip.plainText || '').trim()) { return null; }
    return Array.isArray(store.nodes) ? store.nodes : null;
}

export function registerExternalDroppedUris(
    fileManager: NotesFileManager,
    uris: string[],
    parentId: string | null,
    index: number,
    sender: NotesSender
): { registered: number; failed: string[] } {
    if (!Array.isArray(uris) || uris.length === 0) { return { registered: 0, failed: [] }; }
    let registered = 0;
    // TASK-10（sprint 20260822-051129 — ユーザー報告）: silent skip 撤廃。「黙って弾くと反応しないに
    // 見える」既存裁定と同型 — 失敗は理由付きで返し、呼び出し側（provider）が明示エラー表示する。
    // not-found は**解決後パス**を含める（server 環境の URI decode 不一致をそのまま可視化する診断値）
    const failed: string[] = [];
    const uriName = (u: string) => {
        try { return decodeURIComponent(String(u).split(/[?#]/)[0].split('/').pop() || u); } catch { return u; }
    };
    // spec 20261119-1746 T2 / T3: 1 回の drop = message 1 本。運べなかった HTML の参照先はループの後に 1 回知らせる
    const htmlResults: HtmlAssetOutcome[] = [];
    for (const uri of uris) {
        try {
            // URI → fs パス変換は正典 droppedUriToFsPath（file: / vscode-remote: 受理 — FR-RMT-01）
            const fsPath = droppedUriToFsPath(uri);
            if (fsPath === null) { failed.push(`${uriName(uri)} (unsupported scheme)`); continue; }
            if (!fs.existsSync(fsPath)) { failed.push(`${path.basename(fsPath)} (not found: ${fsPath})`); continue; }
            if (fs.statSync(fsPath).isDirectory()) {
                // 2026-09-05 R27: フォルダ → tree フォルダ + 中身（md / file）を再帰登録
                // 裁定 R37: 上限超過（2000 件 / 深さ 20）は 0 件中断 → 理由を failed[] に載せる（provider が表示）
                const outcome: FolderRegisterOutcome = {};
                const made = registerFolderIntoTree(fileManager, fsPath, parentId, index + registered, outcome, htmlResults);
                if (made > 0) { registered++; } else if (outcome.limit === 'too_many') {
                    failed.push(`${path.basename(fsPath)} (too many files: limit ${FOLDER_IMPORT_MAX_FILES})`);
                } else if (outcome.limit === 'too_deep') {
                    failed.push(`${path.basename(fsPath)} (too deep: limit ${FOLDER_IMPORT_MAX_DEPTH})`);
                } else { failed.push(`${path.basename(fsPath)} (empty folder)`); }
                continue;
            }
            if (!fs.statSync(fsPath).isFile()) { failed.push(`${path.basename(fsPath)} (unsupported entry)`); continue; }
            // spec 20261119-1746 T2: 場所が分かるので HTML は参照先ごと、md（D3）は画像・📎・subpage ごと
            if (registerExternalFileIntoTree(fileManager, fsPath, parentId, index + registered, htmlResults)) {
                registered++;
            } else {
                failed.push(`${path.basename(fsPath)} (read error)`);
            }
        } catch (e) {
            console.error('[Notes] registerExternalDroppedUris skip:', uri, e);
            failed.push(`${uriName(uri)} (read error)`);
        }
    }
    notifyHtmlAssetResults(htmlResults);
    if (registered > 0) {
        sendFileListWithStructure(fileManager, sender);
    }
    return { registered, failed };
}

/**
 * FR-FTM-03 (sprint 20260818-183407): tree item（out/md/file）の Duplicate。
 * 実体複製は DuplicationCore（paste-asset-handler の duplicate*Entity — ADRL-0078・uniquify 正典）。
 * 台帳は元 item の直後に新 item を挿入（title は uniquify サフィックス追従 — 名前の発明なし）。
 * 複製後の 2 item は資産を一切共有しない（1:1 所有維持）。folder link / 実フォルダは対象外
 * （メニュー非表示 — requirement の裁定）。
 * spec 20261119-1746 N20: HTML（file・md の 📎・.out の node の添付）は参照先も複製する。運べなかった参照先は 1 回知らせる。
 */
export function duplicateTreeItemCore(
    fileManager: NotesFileManager,
    itemId: string,
    sender: NotesSender
): boolean {
    // 実体複製 + 台帳挿入は正典 notes-ops-core.duplicateTreeItemEntity（MCP の fractal_tree duplicate と同じ関数）
    const htmlResults: HtmlAssetOutcome[] = [];
    const newId = duplicateTreeItemEntity(fileManager, itemId, { htmlResults });
    if (!newId) { return false; }
    notifyHtmlAssetResults(htmlResults);
    sendFileListWithStructure(fileManager, sender);
    return true;
}

// ─────────────────────────────────────────────────────────────────────────────
// W10 / W11 / W12: clipboard の貼り付け（ツリー・linkedfd・md・outliner の受け手）
//
// 方針（multi-file-dnd-clipboard-matrix）:
// - 1 回の貼り付け = 受け手ごとに host message 1 本。1 件ずつの処理は D&D と同じ既存の単一経路を回す
//   （runPlatformBatch / runBatchTransfer = 件数ゲート + 集計通知 1 回）。新しいコピー経路は書かない。
// - Fractal の中では cmd+x → v = 移動、cmd+c → v = 複製。linkedfd の境界をまたぐものは常に複製で、
//   判定は host（crossesLinkedfd / crossesLinkedfdBoundary）。webview の isCut は「どちらを頼まれたか」の合図だけ。
// ─────────────────────────────────────────────────────────────────────────────

/** W10: ツリーの clipboard の 1 件。D&D の TreeBatchItem に `.out` を足したもの（ツリーの中への貼り付けでは .out も動く） */
export type TreeClipItem = TreeBatchItem | { kind: 'out'; id: string; filePath?: string | null };

/**
 * W10: ツリーの clipboard（`data-fractal-tree-clip`）の items を境界で 1 回だけ検証する。
 * 種類・id が無いものは落とす。並びは `seq`（選択順）があればそれ、無ければ配列順。
 */
export function normalizeTreeClipItems(raw: unknown): TreeClipItem[] {
    if (!Array.isArray(raw)) { return []; }
    const buf: { it: TreeClipItem; seq: number; ord: number }[] = [];
    for (const x of raw as Array<Record<string, unknown>>) {
        if (!x || typeof x !== 'object') { continue; }
        const kind = x.kind;
        if (kind !== 'md' && kind !== 'file' && kind !== 'folder' && kind !== 'out' && kind !== 'canvas') { continue; }
        if (!x.id) { continue; }
        const filePath = typeof x.filePath === 'string' ? x.filePath : null;
        const seq = typeof x.seq === 'number' ? x.seq : Number.MAX_SAFE_INTEGER;
        buf.push({ it: { kind, id: String(x.id), filePath } as TreeClipItem, seq, ord: buf.length });
    }
    buf.sort((a, b) => (a.seq !== b.seq ? a.seq - b.seq : a.ord - b.ord));
    return buf.map((b) => b.it);
}

/**
 * W10: ツリーの cmd+c（複製）を、D&D と同じ「移動」の正典に通すための前処理（1 件分）。
 * - 同じ note の中への貼り付け: 正典はその実体を指して台帳から外す（= 移動）ので、
 *   先に Duplicate（`duplicateTreeItemEntity` = 右クリックの Duplicate と同じ関数）した複製の方を渡す
 * - 別の note・linkedfd の md へ: 正典が実体を複製するので、元をそのまま渡して台帳の項目を残す（keepSource）
 * - フォルダ（folder link）: そのまま渡す（受け手が kind_unsupported として集計に数える）
 * - キャンバス（spec 20261208-1235-canvas-as-attachment D8）: md・添付と同じ（同じ note = Duplicate の複製を渡す / 別の note の md = keepSource）
 * @param mdTarget md editor 宛てのときの md の絶対パス（それ以外の受け手 = 常に同じ note なので null）
 * @param opts.htmlResults 複製した HTML の結果の受け皿（spec 20261119-1746 N19。無ければこの 1 件で知らせる —
 *   転送の側が積む結果とも 1 回にまとまる）
 * @returns 複製に失敗したら null（集計で duplicate_failed に数える）
 */
export function prepareTreeClipCopy(
    fileManager: NotesFileManager,
    it: TreeBatchItem,
    mdTarget: string | null,
    opts?: { htmlResults?: HtmlAssetOutcome[] }
): { item: TreeBatchItem; keepSource: boolean } | null {
    if (it.kind === 'folder') { return { item: it, keepSource: true }; }
    if (mdTarget) {
        // spec 20261208-1235-canvas-as-attachment D8: キャンバスも md・添付と同じ（別の note・linkedfd の md へは正典が写すので台帳を残す）
        const srcAbs = it.kind === 'md' ? fileManager.getMdFilePath(it.id)
            : it.kind === 'canvas' ? fileManager.getCanvasFilePath(it.id) : fileManager.getTreeFilePath(it.id);
        if (srcAbs && (isCrossNoteDrop(fileManager.getMainFolderPath(), mdTarget) || crossesLinkedfd(fileManager, [srcAbs], mdTarget))) {
            return { item: it, keepSource: true };
        }
    }
    const html = treeHtmlSink(opts?.htmlResults);
    const newId = duplicateTreeItemEntity(fileManager, it.id, { htmlResults: html.items });
    if (!newId) { return null; }
    html.commit();
    if (it.kind === 'md') { return { item: { kind: 'md', id: newId, filePath: fileManager.getMdFilePath(newId) }, keepSource: false }; }
    if (it.kind === 'canvas') { return { item: { kind: 'canvas', id: newId, filePath: null }, keepSource: false }; }
    return { item: { kind: 'file', id: newId, filePath: null }, keepSource: false };
}

/**
 * W10: clipboard の 1 件を台帳から引き直す（clipboard の `filePath` は text/html から来た非信頼入力なので使わない）。
 * 台帳に無い（= cut を貼り終えて外れた・別の操作で消えた）か、種類が台帳と合わなければ null。
 */
function resolveTreeClipItemFromLedger(fileManager: NotesFileManager, raw: TreeBatchItem): TreeBatchItem | null {
    const item: any = fileManager.getStructure().items[raw.id];
    if (!item) { return null; }
    if (raw.kind === 'md') {
        return item.type === 'file' && item.ext === 'md' ? { kind: 'md', id: raw.id, filePath: fileManager.getMdFilePath(raw.id) } : null;
    }
    if (raw.kind === 'file') {
        return item.type === 'file' && item.ext === 'file' ? { kind: 'file', id: raw.id, filePath: null } : null;
    }
    if (raw.kind === 'canvas') {
        return item.type === 'file' && item.ext === 'canvas' ? { kind: 'canvas', id: raw.id, filePath: null } : null;
    }
    return { kind: 'folder', id: raw.id, filePath: null };
}

/**
 * W10/W11: ツリーの clipboard → md editor / outliner（受け手ごとに 1 本。provider の pasteTreeClip から呼ぶ）。
 * 1 件ずつの転送は D&D と同じ関数（transferOne）。ここが持つのは clipboard 固有の 3 点だけ:
 * - 1 件ごとに台帳を引き直す（cut を貼り終えた項目は台帳から外れているので not_found で飛ばす =
 *   同じ cut を 2 回貼っても 2 つの md が同じ subpage を指さない）
 * - copy は prepareTreeClipCopy の複製を渡し、転送が失敗したら複製を片付ける（ツリーに余分な項目を残さない）
 * - reverse = 1 件ずつ「対象のすぐ後ろ」に入れる受け手のとき、後ろから処理して選択順に並べる（outliner は CAA-AC-4 mixed-drop から
 *   pasteTreeClipIntoOut — 結果を 1 本の dropFilesResult にまとめるので reverse は使わない）
 * @param mdTarget md editor 宛てのときの md の絶対パス（outliner 宛ては null）
 */
export async function pasteTreeClipIntoEditor(
    fileManager: NotesFileManager,
    sender: NotesSender,
    items: TreeClipItem[],
    copy: boolean,
    mdTarget: string | null,
    reverse: boolean,
    transferOne: (item: TreeBatchItem, keepSource: boolean) => Promise<void | boolean | { ok: boolean; reason?: string }> | void | boolean | { ok: boolean; reason?: string },
    deps: Parameters<typeof runPlatformBatch>[2]
): Promise<{ verdict: BatchLimitVerdict; outcome: BatchOutcome }> {
    const ordered = reverse ? items.slice().reverse() : items;
    const okOf = (r: unknown): boolean => (r && typeof r === 'object' && typeof (r as { ok?: unknown }).ok === 'boolean'
        ? (r as { ok: boolean }).ok : r !== false);
    /** 転送に失敗した複製を片付ける。転送が途中で台帳から外した（= 使われた）ものは触らない */
    const discardDuplicate = async (dup: TreeBatchItem): Promise<void> => {
        if (!fileManager.getStructure().items[dup.id]) { return; }
        try {
            if (dup.kind === 'md') { await fileManager.deleteFile(fileManager.getMdFilePath(dup.id)); }
            else if (dup.kind === 'file') { await fileManager.deleteTreeFile(dup.id); }
            else if (dup.kind === 'canvas') {
                const cp = fileManager.getCanvasFilePath(dup.id);
                if (cp) { await fileManager.deleteFile(cp); }
            }
        } catch (e) {
            console.error('[Notes] pasteTreeClipIntoEditor: discard duplicate failed:', dup.id, e);
        }
        sendFileListWithStructure(fileManager, sender);
    };
    return runPlatformBatch(ordered, async (raw) => {
        // .out は md / outliner に落とす意味論が無い。spec 20261208-1235-canvas-as-attachment D8: キャンバスは md のサブページ・
        // ノードのページと同じく md・outliner へ動く（1 件は transferOne — D&D と同じ関数）
        if (raw.kind === 'out') { return { ok: false, reason: 'kind_unsupported' }; }
        const it = resolveTreeClipItemFromLedger(fileManager, raw);
        if (!it) { return { ok: false, reason: 'not_found' }; }
        const prep = copy ? prepareTreeClipCopy(fileManager, it, mdTarget) : { item: it, keepSource: false };
        if (!prep) { return { ok: false, reason: 'duplicate_failed' }; }
        const isDup = prep.item.id !== it.id;
        try {
            const r = await transferOne(prep.item, prep.keepSource);
            if (isDup && !okOf(r)) { await discardDuplicate(prep.item); }
            return r;
        } catch (e) {
            if (isDup) { await discardDuplicate(prep.item); }
            throw e;
        }
    }, deps);
}

/**
 * CAA-AC-4 mixed-drop: ツリーの clipboard → 開いている outliner（provider の pasteTreeClip の outliner の枝）。1 件ずつは D&D の batch と
 * 同じ treeItemDropResultIntoOut、台帳の引き直し・copy の複製と失敗時の片付けは pasteTreeClipIntoEditor。結果は 1 本の dropFilesResult
 * （選択順 — D&D の importTreeItemsIntoOutBatch と同じ。前の「'after' は後ろから処理」は 1 件ずつ同じ位置へ入れていたときのもの）
 */
export async function pasteTreeClipIntoOut(
    fileManager: NotesFileManager,
    sender: NotesSender,
    items: TreeClipItem[],
    copy: boolean,
    outFileId: string,
    targetNodeId: string | null,
    position: string | null,
    deps: Parameters<typeof runPlatformBatch>[2]
): Promise<{ verdict: BatchLimitVerdict; outcome: BatchOutcome }> {
    const collect = dropResultCollector(sender);
    try {
        return await pasteTreeClipIntoEditor(fileManager, collect.sender, items, copy, null, false,
            (item) => treeItemDropResultIntoOut(fileManager, collect.sender, item, outFileId), deps);
    } finally {
        deliverDropResults(fileManager, sender, outFileId, collect.results, targetNodeId, position);
    }
}

/**
 * W10: ツリーの clipboard → ツリーの中（root / フォルダ / 行の後ろ）。
 * cut = 移動（`moveItems` = D&D のツリー内移動と同じ関数）。copy = 1 件ずつ Duplicate してから、複製をまとめて移動。
 * 挿入位置は index ではなく **その位置にあった項目（anchor）** で覚える（Duplicate が元の直後に入れても位置がずれない）。
 * folder link・仮想フォルダは Duplicate できないので、copy では理由付きで飛ばす（集計通知 1 回）。
 */
export async function pasteTreeClipIntoTree(
    fileManager: NotesFileManager,
    sender: NotesSender,
    items: TreeClipItem[],
    copy: boolean,
    parentId: string | null,
    index: number,
    deps: Parameters<typeof runPlatformBatch>[2]
): Promise<{ verdict: BatchLimitVerdict; outcome: BatchOutcome }> {
    const structure: any = fileManager.getStructure();
    const parent = parentId ? structure.items[parentId] : null;
    const dstOf = (): string[] => (parent && parent.type === 'folder' ? parent.childIds : structure.rootIds);
    const before = dstOf();
    const anchor = index >= 0 && index < before.length ? before[index] : null;
    const ids: string[] = [];
    const htmlResults: HtmlAssetOutcome[] = [];   // spec 20261119-1746 N19: 複製の HTML は参照先も 1:1。通知はループの後に 1 回
    const r = await runPlatformBatch(items, (it) => {
        if (!structure.items[it.id]) { return { ok: false, reason: 'not_found' }; }
        if (!copy) { ids.push(it.id); return true; }
        if (it.kind === 'folder') { return { ok: false, reason: 'kind_unsupported' }; }
        const newId = duplicateTreeItemEntity(fileManager, it.id, { htmlResults });
        if (!newId) { return { ok: false, reason: 'duplicate_failed' }; }
        ids.push(newId);
        return true;
    }, deps);
    notifyHtmlAssetResults(htmlResults);
    if (ids.length > 0) {
        const now = dstOf();
        const at = anchor ? now.indexOf(anchor) : -1;
        fileManager.moveItems(ids, parentId, at >= 0 ? at : now.length);
        sendFileListWithStructure(fileManager, sender);
    }
    return r;
}

/**
 * spec 20261207-0011-canvas-round2 D11 / 20261207-0012-search-result-links D2: ツリーの clipboard（検索結果の「ファイルをコピー」も
 * 同じ）→ キャンバス = リンクカード（md・.out・canvas・添付）。実体は動かさない・複製しない（cut でも — キャンバスが持つのはリンクだけ）。
 * 1 件ずつ台帳から引き直す（clipboard は text/html から来た非信頼入力 — 種類が台帳と合わない・台帳に無いものは not_found）。
 * フォルダ（folder link・仮想フォルダ）はリンクにならないので理由付きで飛ばす（集計通知 1 回・件数ゲート = runPlatformBatch）。
 * リンクはまとめて canvasInsertLinks 1 回（キャンバスの変更 1 回 = undo 1 回。置く場所はキャンバスの真ん中 — 文字の貼り付けと同じ）
 */
export async function pasteTreeClipIntoCanvas(
    fileManager: NotesFileManager,
    sender: NotesSender,
    items: TreeClipItem[],
    canvasFilePath: string,
    deps: Parameters<typeof runPlatformBatch>[2]
): Promise<{ verdict: BatchLimitVerdict; outcome: BatchOutcome; urls: string[] }> {
    const folderName = path.basename(fileManager.getMainFolderPath());
    const ledger: Record<string, any> = fileManager.getStructure().items || {};
    const urls: string[] = [];
    const r = await runPlatformBatch(items, (it) => {
        if (it.kind === 'folder') { return { ok: false, reason: 'kind_unsupported' }; }
        const item = ledger[it.id];
        const ext = item && item.type === 'file' ? (item.ext || 'out') : null;   // .out の項目は ext を持たないことがある
        if (ext !== it.kind) { return { ok: false, reason: 'not_found' }; }
        const url: string = it.kind === 'md' ? InAppLinkCjs.buildMdLink(folderName, it.id)
            : it.kind === 'out' ? InAppLinkCjs.buildOutLink(folderName, it.id)
            : it.kind === 'canvas' ? InAppLinkCjs.buildCanvasLink(folderName, it.id)
            : InAppLinkCjs.buildFileLink(folderName, it.id);   // 添付 = file の In-App リンク（ADRL-0068）
        if (urls.indexOf(url) < 0) { urls.push(url); }
        return true;
    }, deps);
    if (urls.length > 0) {
        sender.postMessage({ type: 'canvasInsertLinks', filePath: canvasFilePath || null, urls });
    }
    return { ...r, urls };
}

/**
 * W11: ツリーへ md の実体を 1 件登録する。移動 = note 直下の md をそのまま台帳へ / それ以外 = 随伴資産ごと note 直下へ複製して登録。
 * spec 20261119-1746 N16 / N22: 複製では md の 📎 の HTML も参照先ごと（C2）。結果は htmlResults に積む
 */
function registerMdEntityIntoTree(
    fileManager: NotesFileManager,
    srcMd: string,
    parentId: string | null,
    index: number,
    move: boolean,
    htmlResults?: HtmlAssetOutcome[]
): { ok: boolean; reason?: string } {
    if (!srcMd || !fs.existsSync(srcMd) || !fs.statSync(srcMd).isFile()) { return { ok: false, reason: 'not_found' }; }
    const mainFolder = fileManager.getMainFolderPath();
    const content = fs.readFileSync(srcMd, 'utf8');
    const title = resolveSubpageTitle(content, path.basename(srcMd));
    if (move && path.resolve(path.dirname(srcMd)) === path.resolve(mainFolder)) {
        // registerSubpageFromMdCore（md リンク → ツリーの D&D）の同じ note の分岐と同じ: 実体はそのまま、台帳だけ足す
        const ok = fileManager.registerExistingMdFile(path.basename(srcMd, '.md'), title, parentId, index);
        return ok ? { ok: true } : { ok: false, reason: 'already_registered' };
    }
    // 随伴転送（FR-ACC-03 — registerSubpageFromMdCore の別 note 分岐と同じ呼び方）
    const r = transferMdWithAssets(srcMd, makeTransferCoords(mdCoords(srcMd), noteCoords(mainFolder)), undefined, { htmlResults });
    const ok = fileManager.registerExistingMdFile(path.basename(r.newName, '.md'), title, parentId, index);
    return ok ? { ok: true } : { ok: false, reason: 'transfer_failed' };
}

/**
 * W11: ツリーへ添付ファイルを 1 件登録する。移動 = この note の files/ の実体をそのまま台帳へ / それ以外 = files/ へ複製して登録。
 * spec 20261119-1746 N16 / N22: 複製は正典 copyTreeFileEntityTo（HTML は参照先ごと note の images/ files/ へ。containment =
 * 実体の files/ の 1 つ上、linkedfd の中ならその root）。移動（同じ note の files/）は実体を動かさない。結果は htmlResults に積む
 */
function registerFileEntityIntoTree(
    fileManager: NotesFileManager,
    abs: string,
    title: string,
    parentId: string | null,
    index: number,
    move: boolean,
    htmlResults?: HtmlAssetOutcome[]
): { ok: boolean; reason?: string } {
    if (!abs || !fs.existsSync(abs) || !fs.statSync(abs).isFile()) { return { ok: false, reason: 'not_found' }; }
    const filesDir = fileManager.getMdFilesDirPath();
    const rel = path.relative(filesDir, abs);
    const underFiles = !!rel && !rel.startsWith('..') && !path.isAbsolute(rel);
    let filename: string | null;
    if (move && underFiles) {
        filename = path.basename(abs);
        // 同じ実体を指す項目が既にあるなら足さない（1 つの実体を 2 項目が持たない）
        const items: Record<string, any> = fileManager.getStructure().items || {};
        if (Object.keys(items).some((k) => items[k] && items[k].ext === 'file' && items[k].filename === filename)) {
            return { ok: false, reason: 'already_registered' };
        }
    } else {
        filename = NotesFileManager.copyTreeFileEntityTo(abs, fileManager.getMainFolderPath(), { sourceRoots: htmlSourceRootsOf(fileManager, abs), htmlResults });
    }
    if (!filename) { return { ok: false, reason: 'transfer_failed' }; }
    rawInsertTreeFileEntry(fileManager, filename, title || filename, parentId, index);
    return { ok: true };
}

/** W11: md の clipboard の asset context（text/x-any-md-context）を検証する。3 つとも string でなければ null */
function asMdClipContext(raw: unknown): { imageDir: string; fileDir: string; mdDir: string } | null {
    const c = raw as { imageDir?: unknown; fileDir?: unknown; mdDir?: unknown } | null;
    if (!c || typeof c.imageDir !== 'string' || typeof c.fileDir !== 'string' || typeof c.mdDir !== 'string') { return null; }
    if (!c.mdDir) { return null; }
    return { imageDir: c.imageDir, fileDir: c.fileDir, mdDir: c.mdDir };
}

/** W11: md の clipboard のリンク 1 件を実体の絶対パスに解決する（D&D の同じ種類のリンクと同じ containment）。解決できなければ null */
function resolveMdClipLinkEntity(
    ctx: { fileDir: string; mdDir: string },
    link: { kind: 'file' | 'subpage'; href: string }
): string | null {
    let decoded: string;
    try { decoded = decodeURIComponent(link.href); } catch { decoded = link.href; }
    const resolved = path.resolve(ctx.mdDir, decoded);
    if (link.kind === 'subpage') {
        // subpage = 元 md の note 配下 clamp + .md（registerSubpageFromMdCore / folderViewMoveFromMd と同型）
        const srcMainFolder = path.dirname(resolveFilesDirForMd(path.join(ctx.mdDir, '_.md')));
        const abs = safeResolveUnderDir(srcMainFolder, path.relative(srcMainFolder, resolved));
        return abs && abs.endsWith('.md') ? abs : null;
    }
    // 📎 = 元 md の files/ 配下だけ（treeFileRegisterFromMdLink と同型）
    const rel = path.relative(ctx.fileDir, resolved);
    return (!rel || rel.startsWith('..') || path.isAbsolute(rel)) ? null : resolved;
}

/**
 * W11: md の範囲選択の cmd+c / cmd+x → ツリー（root / フォルダ / 行の後ろ）。
 * 選択の中の 📎 / subpage リンクを文書順に 1 件 1 項目で登録する（間の文字は運ばない）。
 * - cut で同じ note の md から = 移動（実体をそのまま台帳へ。リンクは cut で既に md から消えている）
 * - copy / 別 note / linkedfd の中の md から = 複製して登録（元の md・実体は触らない）
 */
export async function pasteMdClipToTree(
    fileManager: NotesFileManager,
    sender: NotesSender,
    mdText: string,
    sourceContext: unknown,
    isCut: boolean,
    parentId: string | null,
    index: number,
    deps: Parameters<typeof runPlatformBatch>[2]
): Promise<{ verdict: BatchLimitVerdict; outcome: BatchOutcome } | null> {
    const ctx = asMdClipContext(sourceContext);
    if (!ctx) { return null; }
    const links = extractMdClipFileLinks(mdText);
    if (links.length === 0) { return null; }
    const mainFolder = fileManager.getMainFolderPath();
    const srcMdProbe = path.join(ctx.mdDir, '_.md');
    // 移動にしてよいのは「cut・同じ note の中の md・linkedfd の境界をまたがない」ときだけ
    const move = !!isCut && !isCrossNoteDrop(mainFolder, srcMdProbe) && !crossesLinkedfd(fileManager, [srcMdProbe], mainFolder);
    let cursor = index;
    const htmlResults: HtmlAssetOutcome[] = [];   // spec 20261119-1746 N22: 1 回の貼り付け = 1 回の通知（ループの後）
    const r = await runPlatformBatch(links, (lk) => {
        // spec 20261208-1235-canvas-as-attachment D8: md のキャンバス（`[[題]](x.canvas)`）→ ツリーのキャンバス（移動 = そのまま台帳へ /
        // ほか = この note の直下へ写して足す）。元の md の note の中のものだけ
        if (lk.kind === 'canvas') {
            const srcNote = canvasNoteDirForMd(srcMdProbe, mainFolder);
            const cabs = resolveCanvasLinkFromMd(srcMdProbe, lk.href, srcNote);
            if (!cabs) { return { ok: false, reason: 'not_found' }; }
            const cres = registerCanvasEntityIntoTree(fileManager, cabs, lk.title, parentId, cursor, move, srcNote);
            if (cres.ok) { cursor += 1; }
            return cres;
        }
        const abs = resolveMdClipLinkEntity(ctx, { kind: lk.kind, href: lk.href });
        if (!abs) { return { ok: false, reason: 'not_found' }; }
        const res = lk.kind === 'subpage'
            ? registerMdEntityIntoTree(fileManager, abs, parentId, cursor, move, htmlResults)
            : registerFileEntityIntoTree(fileManager, abs, lk.title, parentId, cursor, move, htmlResults);
        if (res.ok) { cursor += 1; }
        return res;
    }, deps);
    notifyHtmlAssetResults(htmlResults);
    if (cursor > index) { sendFileListWithStructure(fileManager, sender); }
    return r;
}

/**
 * W11: md の範囲選択の cmd+c / cmd+x → linkedfd（view のフォーカス行・ツリーの linkedfd 行）。
 * - 同じ linkedfd の中の md から: cut = 移動 / copy = 複製（どちらも fv の正典 `folderViewMoveBatch`）
 * - Fractal の md・別の linkedfd の md から: 境界をまたぐので常に複製（`folderViewMoveFromMdBatch` →
 *   中の finalizeSourceSide が決める。元の md・実体は残る）
 */
export async function pasteMdClipToFolderView(
    fileManager: NotesFileManager,
    mdText: string,
    sourceContext: unknown,
    isCut: boolean,
    folderLinkId: string,
    dstDirRelPath: string,
    viewDeps: FolderViewDeps,
    moveDeps: FolderMoveDeps,
    sender: NotesSender
): Promise<{ verdict: BatchLimitVerdict; outcome: BatchOutcome } | null> {
    const ctx = asMdClipContext(sourceContext);
    if (!ctx) { return null; }
    // spec 20261208-1235-canvas-as-attachment: md のキャンバスは linkedfd へ運ばない（キャンバスは note の直下のもの — 送るのは 📎・サブページの md）
    const links = extractMdClipFileLinks(mdText).filter((l): l is { kind: 'file' | 'subpage'; href: string; title: string } => l.kind !== 'canvas');
    if (links.length === 0) { return null; }
    const root = fileManager.resolveFolderRoot(folderLinkId);
    if (!root) {
        moveDeps.showErrorMessage(moveDeps.t('folderLinkBroken') || 'Linked folder not found. Re-link it first.');
        return null;
    }
    const srcMdProbe = path.join(ctx.mdDir, '_.md');
    const srcRoot = linkedfdRootOf(linkedfdRootsOf(fileManager), srcMdProbe);
    if (srcRoot && sameRealPath(srcRoot, root)) {
        const rels: string[] = [];
        for (const lk of links) {
            const abs = resolveMdClipLinkEntity(ctx, lk);
            if (!abs) { continue; }
            const rel = path.relative(fs.realpathSync(root), fs.existsSync(abs) ? fs.realpathSync(abs) : abs).replace(/\\/g, '/');
            if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) { rels.push(rel); }
        }
        return folderViewMoveBatch(fileManager, folderLinkId, rels, dstDirRelPath, isCut ? 'move' : 'copy', viewDeps, sender, moveDeps);
    }
    return folderViewMoveFromMdBatch(fileManager, folderLinkId, dstDirRelPath,
        { sourceMdPath: srcMdProbe, items: links.map((l) => ({ kind: l.kind, href: l.href, title: l.title })) }, moveDeps, sender);
}

/**
 * W11: outliner の cmd+c / cmd+x → ツリー（root / フォルダ / 行の後ろ）。
 * 書き出し元は OutlinerClipboardStore の nodes（cut の node は .out から消えているので disk からは作れない）。
 * page / 添付ファイルを持つ node を表示順に 1 件 1 項目で登録する（文字だけの node は運ばない）。
 * - cut で同じ note の outliner から = 移動（実体をそのまま台帳へ。node は cut で既に外れている）→ Store の cut を消費
 * - copy / 別 note / linkedfd = 複製して登録（node は自分の実体を持ったまま）
 */
export async function pasteOutlinerClipToTree(
    fileManager: NotesFileManager,
    sender: NotesSender,
    plainText: string,
    isCut: boolean,
    parentId: string | null,
    index: number,
    deps: Parameters<typeof runPlatformBatch>[2]
): Promise<{ verdict: BatchLimitVerdict; outcome: BatchOutcome } | null> {
    const store = OutlinerClipboardStore.get(plainText);
    if (!store) { return null; }
    const mainFolder = fileManager.getMainFolderPath();
    const srcOut = store.sourceOutFilePath || path.join(store.sourceOutDir, '_.out');
    const move = resolveCrossPasteCut(!!isCut, !!store.isCut).effectiveIsCut
        && !isCrossNoteDrop(mainFolder, srcOut) && !crossesLinkedfd(fileManager, [srcOut], mainFolder);
    const assets: { kind: 'page' | 'file' | 'canvas'; ref: string; text: string }[] = [];
    for (const n of Array.isArray(store.nodes) ? store.nodes : []) {
        if (!n) { continue; }
        if (n.isPage && n.pageId) { assets.push({ kind: 'page', ref: String(n.pageId), text: String(n.text || '') }); }
        // spec 20261208-1235-canvas-as-attachment D8: ノードのキャンバス → ツリーのキャンバス（page と同じ — 1 つのノードにはどちらか 1 つ）
        const cid = !(n.isPage && n.pageId) ? nodeCanvasIdOf(n) : null;
        if (cid) { assets.push({ kind: 'canvas', ref: cid, text: String(n.text || '') }); }
        if (n.filePath) { assets.push({ kind: 'file', ref: String(n.filePath), text: String(n.text || '') }); }
    }
    if (assets.length === 0) { return null; }
    let cursor = index;
    const htmlResults: HtmlAssetOutcome[] = [];   // spec 20261119-1746 N16: 1 回の貼り付け = 1 回の通知（ループの後）
    const r = await runPlatformBatch(assets, (a) => {
        const res = a.kind === 'page'
            ? registerMdEntityIntoTree(fileManager, safeResolveUnderDir(store.sourcePagesDirPath, `${a.ref}.md`) || '', parentId, cursor, move, htmlResults)
            : a.kind === 'canvas'
                ? registerCanvasEntityIntoTree(fileManager, isCanvasIdSegment(a.ref) ? path.join(store.sourceOutDir, `${a.ref}.canvas`) : '', a.text, parentId, cursor, move, store.sourceOutDir)
                : registerFileEntityIntoTree(fileManager, safeResolveUnderDir(store.sourceOutDir, a.ref) || '', a.text, parentId, cursor, move, htmlResults);
        if (res.ok) { cursor += 1; }
        return res;
    }, deps);
    notifyHtmlAssetResults(htmlResults);
    if (cursor > index) { sendFileListWithStructure(fileManager, sender); }
    if (move && cursor > index) { OutlinerClipboardStore.markCutConsumed(); }
    return r;
}

/**
 * W12: linkedfd のエントリ群を**別の linkedfd** へ複製する（D&D = ツリーの linkedfd 行の中央帯 / clipboard = view の cmd+v）。
 * 境界をまたぐので常に複製（元は消さない）。フォルダも再帰で複製し、同名は uniquify。
 * 1 件ずつの複製は folderViewMove の copy と同じ `copyFvEntryInto`。件数ゲート（フォルダは中身の実件数）+ 集計通知 1 回。
 * 自分のフォルダの中（dst がその中にある）へは複製しない（理由付きで飛ばす）。
 */
export async function folderViewCopyAcrossLinks(
    fileManager: NotesFileManager,
    srcLinkId: string,
    relPaths: string[],
    dstLinkId: string,
    dstDirRelPath: string,
    deps: FolderMoveDeps,
    sender: NotesSender
): Promise<{ verdict: BatchLimitVerdict; outcome: BatchOutcome } | null> {
    const srcRoot = fileManager.resolveFolderRoot(srcLinkId);
    const dstRoot = fileManager.resolveFolderRoot(dstLinkId);
    if (!srcRoot || !dstRoot) {
        deps.showErrorMessage(deps.t('folderLinkBroken') || 'Linked folder not found. Re-link it first.');
        return null;
    }
    const absDstDir = safeResolveUnderFolderRoot(dstRoot, dstDirRelPath || '');
    if (!absDstDir || !fs.existsSync(absDstDir) || !fs.statSync(absDstDir).isDirectory()) { return null; }
    const list = (Array.isArray(relPaths) ? relPaths : []).filter((r) => typeof r === 'string' && r.length > 0);
    const { gateTotal, folderCount, innerFileCount } = await countFvBatchGate(srcRoot, list);
    let dstReal = absDstDir;
    try { dstReal = fs.realpathSync(absDstDir); } catch { /* そのまま */ }
    const htmlResults: HtmlAssetOutcome[] = [];   // spec 20261119-1746 L11: batch = 1 回の操作。HTML の通知はループの後に 1 回
    const r = await runBatchTransfer(list, async (rel) => {
        const absSrc = safeResolveUnderFolderRoot(srcRoot, rel);
        if (!absSrc || !fs.existsSync(absSrc)) { return { ok: false, reason: 'not_found' }; }
        let srcReal = absSrc;
        try { srcReal = fs.realpathSync(absSrc); } catch { /* そのまま */ }
        if (dstReal === srcReal || dstReal.startsWith(srcReal + path.sep)) { return { ok: false, reason: 'into_self' }; }
        const copied = await copyFvEntryInto(srcRoot, absSrc, absDstDir, htmlResults);
        return copied ? { ok: true } : { ok: false, reason: 'transfer_failed' };
    }, Object.assign({}, batchDepsOf(deps), { totalCountOverride: gateTotal }));
    notifyHtmlAssetResults(htmlResults);
    if (r.verdict === 'ok') {
        if (folderCount > 0 && typeof deps.showInformationMessage === 'function') {
            deps.showInformationMessage(
                (deps.t('folderTransferSummary') || '{folders} folder(s) ({files} file(s)).')
                    .replace('{folders}', String(folderCount))
                    .replace('{files}', String(innerFileCount)));
        }
        sendFolderViewList(fileManager, dstLinkId, dstDirRelPath || '', sender);
    }
    return r;
}
