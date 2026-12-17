import * as vscode from 'vscode';
import * as fs from 'fs';
import * as crypto from 'crypto';
import * as path from 'path';
import { getOutlinerWebviewContent, getBrokenOutlinerHtml, classifyOutlinerContent } from './outlinerWebviewContent';
import { runExportBundle, runExportOutlinerNodesBundle } from './shared/export-bundle-host';
import { revealMdLinkTarget, runExportMdSelectionBundle, runExportMdSelectionFolder, openMdLinkInVscodeTab } from './shared/md-link-actions-host';
import { t, getWebviewMessages, initLocale } from './i18n/messages';
import { SidePanelManager } from './shared/sidePanelManager';
import { recordSelfWrite, isRecentSelfWrite, clearSelfWrites } from './shared/self-write-registry';
import { writeFileAtomicSync } from './shared/atomic-write';
// 外の変更の 3-way（.out — Notes の NotesFileManager・画面の outliner.js と同じ正典。spec 20261215-2351-mcp-database-gantt D6）
// eslint-disable-next-line @typescript-eslint/no-var-requires
const externalMerge = require('./shared/external-merge');
import { resolveResourceRoots } from './shared/resource-roots';
import { importMdFiles } from './shared/markdown-import';
import { saveDroppedMdAsSubpage, saveDroppedMdAsSubpageFromPath, dataUrlToUtf8 } from './shared/md-subpage-utils';
import { importFiles } from './shared/file-import';
import { runFolderImportWithDialog, importDroppedFoldersIntoOut } from './shared/folder-import-host';
import { runFolderExportWithDialog } from './shared/folder-export-host';
import { ExportNode } from './shared/folder-export';
import { processDropFilesImport, processDropVscodeUrisImport, createDropImportHandler, DropImportItem, partitionDroppedUris, materializeDroppedFolder, DroppedFolderPayload, expandDroppedPathsToFiles } from './shared/drop-import';
import { OutlinerClipboardStore } from './shared/outliner-clipboard-store';
import { handlePageAssets, handleImageAssets, handleFileAsset, copyImageAssets, moveImageAssets, copyMdPasteAssets, resolveCrossPasteCut, runMdIntoOutlinerPaste, copyFileEntity, HtmlAssetOutcome } from './shared/paste-asset-handler';
import { isHtmlFileName, htmlDestForNote } from './shared/html-asset-transfer';
import { notifyHtmlAssetResults, notifyDropWithoutPath, queueHtmlAssetResults, queueDropWithoutPath } from './shared/html-asset-notify';
import { setFirstH1, writeFileIfChanged } from './shared/md-h1-utils';
import { safeResolveUnderDir } from './shared/path-safety';
import {
    nodeCanvasIdOf, resolvePastedNodeCanvas, isCanvasIdSegment, setCanvasTitleAt, syncNodeTextToCanvasTitleAt, resolveCanvasLinkFromMd, isCanvasLinkUrl, canvasLinkTargetForMenu,
    duplicateCanvasLinkTarget,
} from './shared/canvas-attachment';
import * as flatLayout from './shared/flat-layout';
import { handleExportMindmap } from './shared/mindmap-export-host';
import { translateText, TRANSLATE_LANGUAGES } from './shared/aws-translate';
import { handleTranslateRequest } from './shared/translate-host';
import { getTranslateLangs, onDidChangeTranslateLangs, setTranslateLangs } from './shared/translate-langs';
import { getCurrentTheme } from './shared/vscode-settings-provider';
import { hostCapabilities } from './shared/host-capabilities';
import { parseDataUrl } from './shared/data-url-image-extractor';
import { buildLlmsTxt, LlmsTxtTreeNode } from './shared/llms-txt-builder';
import { copyImageToClipboard, openImageInNewTab } from './shared/image-clipboard';
import { DropStreamHost } from './shared/drop-stream-host';
import { isViewerTarget, VIEWER_SIZE_LIMIT, viewerViewType } from './shared/viewer-target';
import { buildInAppFileLinkForFolder } from './shared/viewer-inapp-link';
import { exportViewerFile } from './fileViewerProvider';
import { listDbLinkCandidates, resolveDbLinkTargets, noteFolderOfOut, dbLinkNoteFolderOf, dbLinkUrlOf } from './shared/outliner-dblink-host';
import {
    handleRelationsMessage, relationFailureNeedsNotice, deliverColumnChange, registerOutPeer, onRelationsChanged, scheduleMissingRefresh,
    resolveNodeLinkInNote,
} from './shared/outline-relations-host';
import { runExportMdToPdf, PdfExportDeps, PdfPanelLike, nodeExecFile } from './shared/pdf-export-host';

/**
 * VS Code の .out のエディタ 1 枚の、文書・disk・画面のあいだの外の変更の取り込みの状態（spec 20261215-2351-mcp-database-gantt D6 / AC-5 —
 * L-20261027-stale-model-overwrites-external の VS Code 版）
 */
export interface OutExternalState {
    /** disk にあると分かっている中身（開いた・保存した・取り込んだ・照合で書いた中身）— 照合の 3-way の基準 */
    diskBase?: string;
    /** 文書の直前の中身（外の変更の知らせの基準 externalBase） */
    docShadow: string;
    /**
     * 画面へ送った外の変更の知らせ（updateData { externalBase }）の通し番号。画面は見た番号を syncData に付ける（extSeq）。古い番号の
     * syncData は、画面がまだ取り込んでいない外の変更の前の画面から作った中身 — 当てない（applyOutSyncData）
     */
    seq: number;
    /** 画面を開いた（HTML を作った）ときの seq（syncData に extSeq が無い = まだ知らせを見ていない画面 = この番号） */
    initSeq: number;
}

/**
 * FR-PDF-08: md → PDF export の VS Code 依存 deps を組み立てる共有ビルダ。
 *
 * extension.ts のコマンドパレット経路（fractal.exportToPdf）と 3 provider の
 * webview ボタン経路（case 'exportPdf'）で同一の deps 生成を使うため、ここに集約する。
 * pdf-export-host.ts は vscode-free に保つ必要があるため deps 生成はここ（vscode を import
 * する provider ファイル）に置く。extension.ts のコマンド登録は不変のまま、この関数を
 * import して deps を得る（design/system.md §8）。
 *
 * getTargets は呼び出し側が渡す（コマンドパレット経路は 3 provider の getActivePanelForPdf、
 * ボタン経路は opts.panel を使うため未使用でも空でよい）。
 */
export function buildPdfExportDeps(
    getTargets: () => Array<{ panel: PdfPanelLike; filePath?: string } | undefined>,
    tFn: (key: string) => string
): PdfExportDeps {
    return {
        getTargets,
        showSaveDialog: async (opts) => {
            const uri = await vscode.window.showSaveDialog({
                defaultUri: opts.defaultPath ? vscode.Uri.file(opts.defaultPath) : undefined,
                filters: opts.filters,
            });
            return uri ? { fsPath: uri.fsPath } : undefined;
        },
        withProgress: (opts, task) =>
            vscode.window.withProgress(
                {
                    location: vscode.ProgressLocation.Notification,
                    title: opts.title,
                    cancellable: opts.cancellable,
                },
                (progress, token) =>
                    task(progress as any, {
                        get isCancellationRequested() {
                            return token.isCancellationRequested;
                        },
                        onCancellationRequested: (cb: () => void) =>
                            token.onCancellationRequested(cb),
                    })
            ),
        getConfig: (key) => vscode.workspace.getConfiguration('fractal').get(key),
        notify: {
            info: (m) => vscode.window.showInformationMessage(m),
            warn: (m) => vscode.window.showWarningMessage(m),
            error: (m) => vscode.window.showErrorMessage(m),
        },
        t: tFn,
        // child_process.execFile のラッパ（キャンバスの「PDF として保存…」と同じもの — spec 20261213-2155-canvas-export-whole D4）
        execFile: nodeExecFile,
        workspaceRoot: vscode.workspace.workspaceFolders?.[0]?.uri.fsPath,
        debugLog: (s) => console.log('[PDF export]', s),
    };
}

/**
 * OutlinerProvider — .out ファイル用 Custom Text Editor Provider
 *
 * JSON ベースのアウトライナデータを管理し、
 * ページ機能（pages/{pageId}.md）とサイドパネル連携を提供する。
 */
export class OutlinerProvider implements vscode.CustomTextEditorProvider {
    private readonly context: vscode.ExtensionContext;

    // アクティブな webview パネルを追跡（undo/redo forwarding用）
    private activeWebviewPanel: vscode.WebviewPanel | undefined;

    // outlinerから開いたページファイルの追跡 (key: ファイルパス, value: ページディレクトリパス)
    static outlinerPagePaths: Map<string, string> = new Map();

    /** spec 20261211-1033-db-relations-two-way D8: 開いている .out の panel（DB リンクの chip の Cmd+クリック — 開いていればその panel で飛ぶ） */
    private static openOutPanels: Map<string, Set<vscode.WebviewPanel>> = new Map();
    /** 〃 新しいタブで開いた .out の、開いたら飛ぶノード（その .out の webview が最初につながりを頼んだとき = 読み終えたときに送る） */
    private static pendingDbLinkJumps: Map<string, { nodeId: string; at: number }> = new Map();


    /** spec 20261207-1302-outliner-db-link: DB リンク列の相手を解く note（登録した全一覧の和集合 — 開くときと同じ）。無ければ [] */
    private readonly getNoteFolders: () => string[];

    constructor(context: vscode.ExtensionContext, deps?: { getNoteFolders?: () => string[] }) {
        this.context = context;
        this.getNoteFolders = () => { try { return (deps && deps.getNoteFolders) ? deps.getNoteFolders() : []; } catch { return []; } };
    }

    public sendScopeIn(): void {
        this.activeWebviewPanel?.webview.postMessage({ type: 'scopeIn' });
    }

    public sendScopeOut(): void {
        this.activeWebviewPanel?.webview.postMessage({ type: 'scopeOut' });
    }

    public sendToggleSidebar(): void {
        this.activeWebviewPanel?.webview.postMessage({ type: 'toggleSidebar' });
    }

    /**
     * FR-PDF-01: PDF エクスポートの対象 panel（Single Outliner + sidepanel md）。
     * activeWebviewPanel が truthy かつ .active ならその panel を返す。
     * sidepanel md の filePath は webview 返信を正とする（design §2）ため返さない。
     */
    public getActivePanelForPdf(): { panel: vscode.WebviewPanel; filePath?: string } | undefined {
        if (this.activeWebviewPanel && this.activeWebviewPanel.active) {
            return { panel: this.activeWebviewPanel };
        }
        return undefined;
    }

    public async resolveCustomTextEditor(
        document: vscode.TextDocument,
        webviewPanel: vscode.WebviewPanel,
        _token: vscode.CancellationToken
    ): Promise<void> {
        // Clear cached webview state
        webviewPanel.webview.html = '';

        const documentDir = vscode.Uri.joinPath(document.uri, '..');
        const outlinerImageDir = vscode.Uri.file(this.getOutlinerImageDirPath(document));
        // notes-flat-storage (2026-07-07): 共有 files/ も明示（画像 dir は documentDir 配下だが念のため）。
        const outlinerFileDir = vscode.Uri.file(this.getFileDirPath(document));

        // FR-RR-03: homeDir ハードコードを settings 由来の許可範囲に置換（空なら [homedir]）。
        const cfg = vscode.workspace.getConfiguration('fractal');
        const resourceRoots = resolveResourceRoots(cfg.get<string[]>('resourceRoots', []));

        webviewPanel.webview.options = {
            enableScripts: true,
            localResourceRoots: [
                vscode.Uri.joinPath(this.context.extensionUri, 'media'),
                documentDir,
                outlinerImageDir,
                outlinerFileDir,
                // standalone outliner の sidepanel md から別フォルダ md リンクを開いた際に
                // その md の画像/添付を解決できるよう settings 由来の許可範囲を追加
                // （editorProvider / notesEditorProvider と揃える。空なら [homedir]＝後方互換）
                ...resourceRoots.map(p => vscode.Uri.file(p))
            ]
        };

        this.activeWebviewPanel = webviewPanel;

        // 翻訳の言語は最後に選んだもの（globalState。translate-langs.ts）。ほかの画面で選び直したらそろえる
        const sendTranslateLangFromConfig = () => {
            webviewPanel.webview.postMessage({ type: 'translateLangSelected', ...getTranslateLangs() });
        };
        const translateLangsSub = onDidChangeTranslateLangs(() => sendTranslateLangFromConfig());
        webviewPanel.onDidDispose(() => translateLangsSub.dispose());

        // --- 外の変更の 3-way（spec 20261215-2351-mcp-database-gantt D6 / AC-5 — L-20261027-stale-model-overwrites-external の .out の VS Code の
        //     エディタ版）: diskBase = disk にあると分かっている中身（開いたとき・保存したとき・外の変更を取り込んだとき）。文書（document — 画面が
        //     送った保存していない編集）が diskBase から進んでいる間に外（AI の plugin・別の画面・同期）が .out を書いたら、外の中身で文書を
        //     置き換えずに 3-way（正典 external-merge.js の mergeOutJson）で混ぜる。docShadow = 文書の直前の中身（画面へ送る外の変更の基準
        //     externalBase — 画面は送っていない編集とそれで混ぜる）。seq = 画面へ送った外の変更の知らせの通し番号（古い番号の syncData は当てない —
        //     applyOutSyncData）。画面を作る updateWebview より前に作る（作った画面の番号を覚える）
        const extState: OutExternalState = { docShadow: document.getText(), seq: 0, initSeq: 0 };
        if (!document.isDirty) {
            extState.diskBase = document.getText();
        } else {
            vscode.workspace.fs.readFile(document.uri).then(
                (buf) => { if (extState.diskBase === undefined) { extState.diskBase = new TextDecoder().decode(buf); } },
                () => { /* 読めなければ混ぜない（今までどおり） */ });
        }
        // 文書を書き換える処理（画面の syncData・外の変更の照合）は 1 つずつ（照合が読んでから書くまでの間に syncData が文書を書き換えると、
        // 照合が古い文書で混ぜた中身で画面の新しい編集を消す）
        let outQueue: Promise<unknown> = Promise.resolve();
        const runOutQueued = <T>(fn: () => Promise<T>): Promise<T> => {
            const p = outQueue.then(fn, fn);
            outQueue = p.then(() => undefined, () => undefined);
            return p;
        };

        // --- updateWebview ---
        const updateWebview = () => {
            try {
                const config = vscode.workspace.getConfiguration('fractal');
                const content = document.getText();
                // sprint 20260901-075849 TASK-77 / FR-OPF-02: 壊れた .out を「空の outliner」として開かない。
                // 従来は webview 側 catch で init({version:1,rootIds:[],nodes:{}}) に縮退しており、
                // 画面は空・以後の 1 編集で salvage 可能な原本が空データで上書きされる恐れがあった。
                // 空ファイル（新規作成直後）は従来どおり既定 JSON で開く — 非空かつ parse 不能のときだけ止める。
                const verdict = classifyOutlinerContent(content);
                if (verdict.kind === 'broken') {
                    const base = path.basename(document.uri.fsPath);
                    vscode.window.showErrorMessage(`${t('noteOpenFailed')}: ${base} — ${verdict.error}`);
                    webviewPanel.webview.html = getBrokenOutlinerHtml(base, verdict.error || '');
                    return;
                }
                const docBaseUri = webviewPanel.webview.asWebviewUri(documentDir).toString();
                // 作り直した画面はこの中身から始まる（まだ外の変更の知らせを見ていない画面の syncData は extSeq 無し = 今の番号 — applyOutSyncData）
                extState.initSeq = extState.seq;
                webviewPanel.webview.html = getOutlinerWebviewContent(
                    webviewPanel.webview,
                    this.context.extensionUri,
                    content,
                    {
                        theme: getCurrentTheme(this.context),
                        fontSize: config.get<number>('fontSize', 12),
                        toolbarMode: config.get<string>('toolbarMode', 'simple'),
                        webviewMessages: getWebviewMessages() as unknown as Record<string, string>,
                        enableDebugLogging: config.get<boolean>('enableDebugLogging', false),
                        imageMaxWidth: config.get<number>('imageMaxWidth', 400),
                        // spec 20261217-1248-desktop-standalone-files D7: only what this host can do (the desktop app has no text editor / chat)
                        showOpenInTextEditor: hostCapabilities(vscode).textEditor && config.get<boolean>('showOpenInTextEditor', true),
                        hostChat: hostCapabilities(vscode).textEditor,
                        documentBaseUri: docBaseUri
                    },
                    document.uri.fsPath
                );
                sendTranslateLangFromConfig();
            } catch (error) {
                console.error('[Outliner] Error updating webview:', error);
                webviewPanel.webview.html = `<!DOCTYPE html>
<html><head><meta charset="UTF-8"><title>Error</title></head>
<body style="padding:20px;font-family:sans-serif;">
<h2>Failed to load outliner</h2>
<p>Please try closing and reopening this file.</p>
<details><summary>Error details</summary><pre>${String(error)}</pre></details>
</body></html>`;
            }
        };

        // Initial content
        updateWebview();

        // --- 自己編集フラグ (editorProvider.tsと同じパターン) ---
        let isApplyingOwnEdit = false;

        // --- サイドパネル管理 (SidePanelManager で共通化) ---
        const sidePanel = new SidePanelManager(
            {
                postMessage: (msg: any) => webviewPanel.webview.postMessage(msg),
                asWebviewUri: (uri: vscode.Uri) => webviewPanel.webview.asWebviewUri(uri)
            },
            { logPrefix: '[Outliner]' }
        );

        // 画像ディレクトリ状態送信 (MDファイルからの相対パスで表示 — toMarkdownPath と同じロジック)
        const sendSidePanelImageDirStatus = (spFilePath: string) => {
            // FR: sidepanel で開いている md の場所を基準にフッター表示
            const imagesDir = flatLayout.resolveImagesDirForMd(spFilePath);
            const spDir = path.dirname(spFilePath);
            const displayPath = path.relative(spDir, imagesDir).replace(/\\/g, '/') || '.';
            webviewPanel.webview.postMessage({
                type: 'sidePanelImageDirStatus',
                displayPath,
                source: 'default'
            });
        };

        // ファイルディレクトリ状態送信 (開いている md の場所基準 — 画像と同じパターン)
        const sendSidePanelFileDirStatus = (spFilePath: string) => {
            const filesDir = flatLayout.resolveFilesDirForMd(spFilePath);
            const spDir = path.dirname(spFilePath);
            const displayPath = path.relative(spDir, filesDir).replace(/\\/g, '/') || '.';
            webviewPanel.webview.postMessage({
                type: 'sidePanelFileDirStatus',
                displayPath,
                source: 'default'
            });
        };

        // --- メッセージハンドラ ---
        const disposables: vscode.Disposable[] = [];
        // W9 / W11: Store の cut が md・ツリーへの移動で消費されたら、この outliner の cut も解く（notesEditorProvider と同じ）
        disposables.push(OutlinerClipboardStore.onCutConsumed((plainText: string) => {
            webviewPanel.webview.postMessage({ type: 'outlinerCutConsumed', plainText });
        }));
        // spec 20261207-1302-outliner-db-link D5: DB リンク列の相手の note の *.out を見張り、変わった・できた・消えたら webview に知らせる
        // （webview は覚えた stamp を付けて頼み直す）。張るのは相手を引いた note だけ（初めて引いたとき。数に上限）
        const dbLinkWatched = new Set<string>();
        const watchDbLinkNote = (noteFolder: string | null) => {
            if (!noteFolder || dbLinkWatched.size >= 16) { return; }
            const key = path.resolve(noteFolder);
            if (dbLinkWatched.has(key)) { return; }
            dbLinkWatched.add(key);
            const w = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(vscode.Uri.file(key), '*.out'));
            const notify = (uri: vscode.Uri) => {
                const url = dbLinkUrlOf(key, uri.fsPath);
                if (!url) { return; }
                // spec 20261211-1033 D5: この .out の note の .out が変わった → 見つからない組の印を確かめる（少し待ってまとめて）
                if (relationsNote && path.resolve(relationsNote) === key) { scheduleMissingRefresh(key); }
                setTimeout(() => {
                    try { webviewPanel.webview.postMessage({ type: 'outlinerDbLinkChanged', urls: [url] }); } catch { /* 閉じた panel */ }
                }, 200);
            };
            disposables.push(w.onDidChange(notify), w.onDidCreate(notify), w.onDidDelete(notify), w);
        };
        // spec 20261211-1033-db-relations-two-way: DB リンクのつながり（この .out が直下にある note の outline.relations）。初めて頼まれたときに
        // その note の outline.relations と *.out を見張る（変わった → webview が頼み直す。このプロセスで書いたものは onRelationsChanged）。
        // ほかの画面がこの .out の列を足す・消すときは、この webview に渡す（保存していない編集があるかもしれない — 外で書かない）
        let relationsNote: string | null = null;
        let relationsNotifyTimer: ReturnType<typeof setTimeout> | null = null;
        const postRelationsChanged = () => {
            if (relationsNotifyTimer) { clearTimeout(relationsNotifyTimer); }
            relationsNotifyTimer = setTimeout(() => {
                relationsNotifyTimer = null;
                try { webviewPanel.webview.postMessage({ type: 'outlinerDbRelationsChanged' }); } catch { /* 閉じた panel */ }
            }, 150);
        };
        const watchRelationsNote = (noteFolder: string | null) => {
            if (!noteFolder || relationsNote) { return; }
            relationsNote = path.resolve(noteFolder);
            const rw = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(vscode.Uri.file(relationsNote), 'outline.relations'));
            disposables.push(rw.onDidChange(postRelationsChanged), rw.onDidCreate(postRelationsChanged), rw.onDidDelete(postRelationsChanged), rw);
            watchDbLinkNote(relationsNote);
        };
        const relationsSub = onRelationsChanged((nf) => { if (relationsNote && path.resolve(nf) === relationsNote) { postRelationsChanged(); } });
        const outPeer = registerOutPeer({ getOutPath: () => document.uri.fsPath, post: (m: unknown) => { void webviewPanel.webview.postMessage(m); } });
        disposables.push({ dispose: () => { relationsSub.dispose(); outPeer.dispose(); if (relationsNotifyTimer) { clearTimeout(relationsNotifyTimer); } } });
        const panelKey = path.resolve(document.uri.fsPath);
        const panelSet = OutlinerProvider.openOutPanels.get(panelKey) || new Set<vscode.WebviewPanel>();
        panelSet.add(webviewPanel);
        OutlinerProvider.openOutPanels.set(panelKey, panelSet);
        disposables.push({ dispose: () => {
            const set = OutlinerProvider.openOutPanels.get(panelKey);
            if (set) { set.delete(webviewPanel); if (set.size === 0) { OutlinerProvider.openOutPanels.delete(panelKey); } }
        } });

        // Shared factory setup for Finder + Explorer drop import (DRY: removes 4 duplicated case bodies)
        const dropHandlerDeps = {
            resolveDirs: () => ({
                fileDir: this.getFileDirPath(document),
                pageDir: this.getPagesDirPath(document),
                imageDir: this.getOutlinerImageDirPath(document),
                outDir: path.dirname(document.uri.fsPath)
            }),
            postMessage: (msg: Record<string, unknown>) => webviewPanel.webview.postMessage(msg),
            getDisplayUri: (p: string) => webviewPanel.webview.asWebviewUri(vscode.Uri.file(p)).toString(),
            onFailed: (names: string[]) => {
                const head = names.slice(0, 3).join(', ');
                vscode.window.showWarningMessage(`${t('dropImportFailed')}: ${head}${names.length > 3 ? '...' : ''}`);
            },
            // spec 20261119-1746 A1 / A3: 運べなかった参照先（D2 外・失敗・上限）と、中身だけ届いた HTML・md の
            // ローカル参照（D4）を 1 回の drop で 1 回ずつ知らせる（createDropImportHandler が集めて呼ぶ）。
            // HTML の結果は待ち行列へ（F7: ファイルとフォルダを一緒に落とした drop は、フォルダ側の結果と合わせて 1 回）
            onHtmlAssets: queueHtmlAssetResults,
            onDropWithoutPath: notifyDropWithoutPath,
        };
        const handleFinderDrop = createDropImportHandler(processDropFilesImport, dropHandlerDeps);
        const handleExplorerDrop = createDropImportHandler(processDropVscodeUrisImport, dropHandlerDeps);

        // v0.207.96: Streaming D&D sink for files > 50MB.
        const dropStreamHost = new DropStreamHost({
            resolveDirs: () => ({
                fileDir: this.getFileDirPath(document),
                outDir: path.dirname(document.uri.fsPath)
            }),
            postMessage: (msg) => webviewPanel.webview.postMessage(msg),
            onFailed: (names) => {
                const head = names.slice(0, 3).join(', ');
                vscode.window.showWarningMessage(`${t('dropImportFailed')}: ${head}${names.length > 3 ? '...' : ''}`);
            }
        });

        disposables.push(
            webviewPanel.webview.onDidReceiveMessage(async (message) => {
                switch (message.type) {
                    case 'syncData':
                        // 画面がまだ取り込んでいない外の変更がある（古い extSeq）なら当てない — applyOutSyncData
                        await runOutQueued(() => this.applyOutSyncData(document, webviewPanel, message, (b: boolean) => { isApplyingOwnEdit = b; }, extState));
                        break;

                    case 'save':
                        await document.save();
                        break;

                    case 'openResourceRootsSettings':
                        await vscode.commands.executeCommand('workbench.action.openSettings', 'fractal.resourceRoots');
                        break;

                    // FR-EX-01/03: md export bundle。outliner では .out 自体でなく
                    // sidepanel で開いている md（message.sidePanelFilePath）が root。
                    case 'exportBundle': {
                        if (message.sidePanelFilePath && message.options) {
                            await runExportBundle(message.sidePanelFilePath, message.options);
                        }
                        break;
                    }

                    // FR-PDF-08: sidepanel md の PDF export。outliner には main md pane が
                    // 無いため targetHint は常に 'sidepanel-md'（既定でも sidepanel を解決）。
                    // メッセージを受けた自 panel を opts.panel で渡す（getTargets 走査不要）。
                    case 'exportPdf': {
                        const deps = buildPdfExportDeps(() => [], (k) => t(k as any));
                        await runExportMdToPdf(deps, {
                            panel: webviewPanel as unknown as PdfPanelLike,
                            targetHint: message.targetHint || 'sidepanel-md',
                        });
                        break;
                    }

                    case 'openInTextEditor':
                        await vscode.commands.executeCommand('vscode.openWith', document.uri, 'default');
                        break;

                    case 'copyFilePath':
                        await vscode.env.clipboard.writeText(document.uri.fsPath);
                        break;

                    case 'copyPagePaths': {
                        const pageIds: string[] = message.pageIds || [];
                        const paths = pageIds
                            .map((pid: string) => this.getPageFilePath(document, pid))
                            .filter((p: string) => fs.existsSync(p));
                        if (paths.length > 0) {
                            await vscode.env.clipboard.writeText(paths.join('\n'));
                        }
                        break;
                    }

                    case 'importMdFilesDialog': {
                        const options: vscode.OpenDialogOptions = {
                            canSelectMany: true,
                            canSelectFiles: true,
                            canSelectFolders: false,
                            filters: { 'Markdown': ['md'] },
                            title: 'Import .md files'
                        };
                        const fileUris = await vscode.window.showOpenDialog(options);
                        if (!fileUris || fileUris.length === 0) break;

                        const filePaths = fileUris.map(u => u.fsPath).sort();
                        const pageDir = this.getPagesDirPath(document);
                        // spec 20261119-1746 D3（A8）: md の画像・📎・subpage を運ぶ（containment = その md のフォルダ）。
                        // 画像は outliner の images/（D&D の取り込み = resolveDirs と同じ置き場）、📎 は files/
                        const mdHtml: HtmlAssetOutcome[] = [];
                        const results = importMdFiles(filePaths, pageDir, this.getOutlinerImageDirPath(document), {
                            fileDir: this.getFileDirPath(document),
                            htmlResults: mdHtml,
                        });
                        notifyHtmlAssetResults(mdHtml);

                        webviewPanel.webview.postMessage({
                            type: 'importMdFilesResult',
                            results,
                            targetNodeId: message.targetNodeId,
                            position: 'after'
                        });
                        break;
                    }

                    case 'importFilesDialog': {
                        const options: vscode.OpenDialogOptions = {
                            canSelectMany: true,
                            canSelectFiles: true,
                            canSelectFolders: false,
                            title: 'Import files'
                        };
                        const fileUris = await vscode.window.showOpenDialog(options);
                        if (!fileUris || fileUris.length === 0) break;

                        const filePaths = fileUris.map(u => u.fsPath).sort();
                        const fileDir = this.getFileDirPath(document);
                        const outDir = path.dirname(document.uri.fsPath);
                        // spec 20261119-1746 A6: HTML は参照先ごと（HTML → files/、画像 → outliner の images/）。
                        // 運べなかった分は 1 回知らせ、webview には絶対パス入りの html を送らない
                        const results = importFiles(filePaths, fileDir, outDir, { imageDir: this.getOutlinerImageDirPath(document) });
                        notifyHtmlAssetResults(results.map((r) => (r.html ? { name: r.title, result: r.html } : null)));

                        webviewPanel.webview.postMessage({
                            type: 'importFilesResult',
                            results: results.map((r) => ({ title: r.title, filePath: r.filePath })),
                            targetNodeId: message.targetNodeId,
                            position: 'after'
                        });
                        break;
                    }

                    // FR-EXF-01: Export folder（node 木 → ディレクトリ木）。standalone .out 面は
                    // guardFolderSelection 相当の機構が無いため出力先ガードなし（面差は受容事項 — design §C5）
                    case 'exportOutlinerFolder': {
                        if (!Array.isArray(message.tree)) { break; }
                        const exPageDir = this.getPagesDirPath(document);
                        await runFolderExportWithDialog({
                            tree: message.tree as ExportNode[],
                            srcOutDir: path.dirname(document.uri.fsPath),
                            srcPagesDir: exPageDir,
                            srcFileDir: this.getFileDirPath(document),
                            srcImageDir: this.getOutlinerImageDirPath(document),
                        });
                        break;
                    }

                    // FR-OIF-01/02: Import folder（フォルダ選択 → 階層 entries を 1 message で返す。
                    // dialog/modal/通知は Notes mode 側と同一の runFolderImportWithDialog）
                    case 'importFolderDialog': {
                        const pageDir = this.getPagesDirPath(document);
                        const outcome = await runFolderImportWithDialog({
                            pageDir,
                            // spec 20261119-1746 D1（A7）: 画像は outliner の images/（files/ の HTML の隣。viewer・cleanup が見る所）
                            imageDir: this.getOutlinerImageDirPath(document),
                            fileDir: this.getFileDirPath(document),
                            outDir: path.dirname(document.uri.fsPath),
                        });
                        if (outcome.status !== 'imported') break;

                        webviewPanel.webview.postMessage({
                            type: 'importFolderResult',
                            targetNodeId: message.targetNodeId,
                            entries: outcome.entries,
                            skipped: outcome.skipped
                        });
                        break;
                    }

                    case 'exportMindmap': {
                        // Mindmap Mode (sprint 20260701-122355): PNG/SVG/OPML/MD 書き出し。
                        const baseDir = path.dirname(document.uri.fsPath);
                        const result = await handleExportMindmap(message as any, baseDir);
                        webviewPanel.webview.postMessage({ type: 'mindmapExportDone', ...result });
                        break;
                    }

                    case 'dropFilesImport':
                        // imageDrop: 画像の付き方（spec 20261207-0013 — ノードの上 = そのノードの images / 上下 = 📎 の兄弟）
                        await handleFinderDrop(message.items as DropImportItem[], message.targetNodeId, message.position, message.imageDrop);
                        break;

                    case 'dropVscodeUrisImport': {
                        // v12 拡張: VSCode Explorer D&D
                        // 2026-09-05 FR-DFI-01: フォルダは Import folder 経路（drop 位置へ dir node 木）、ファイルは従来どおり
                        const { dirs, others } = partitionDroppedUris(message.uris as string[]);
                        if (others.length > 0) {
                            await handleExplorerDrop(others, message.targetNodeId, message.position, message.imageDrop);
                        }
                        if (dirs.length > 0) {
                            const pageDirD = this.getPagesDirPath(document);
                            await importDroppedFoldersIntoOut({
                                pageDir: pageDirD,
                                imageDir: this.getOutlinerImageDirPath(document),   // spec 20261119-1746 D1（A4）: Import folder と同じ
                                fileDir: this.getFileDirPath(document),
                                outDir: path.dirname(document.uri.fsPath),
                            }, dirs, { postMessage: (m: unknown) => webviewPanel.webview.postMessage(m) }, message.targetNodeId ?? null, message.position ?? null);
                        }
                        break;
                    }

                    case 'dropFolderEntriesImport': {
                        // 2026-09-05 FR-DFI-01: Finder フォルダ drop → tmp に実体化 → Import folder 経路
                        const mat = materializeDroppedFolder(message.payload as DroppedFolderPayload);
                        if (!mat) break;
                        try {
                            const pageDirF = this.getPagesDirPath(document);
                            await importDroppedFoldersIntoOut({
                                pageDir: pageDirF,
                                imageDir: this.getOutlinerImageDirPath(document),   // spec 20261119-1746 D1（A5）: Import folder と同じ
                                fileDir: this.getFileDirPath(document),
                                outDir: path.dirname(document.uri.fsPath),
                            }, [mat.root], { postMessage: (m: unknown) => webviewPanel.webview.postMessage(m) }, message.targetNodeId ?? null, message.position ?? null);
                        } finally {
                            try { fs.rmSync(mat.tmpBase, { recursive: true, force: true }); } catch { /* best effort */ }
                        }
                        break;
                    }

                    case 'notifyDropFolderRejected': {
                        vscode.window.showWarningMessage(t('dropFolderRejected'));
                        break;
                    }

                    case 'notifyDropFileTooLarge': {
                        vscode.window.showWarningMessage(`${t('dropFileTooLarge')}: ${message.fileName}`);
                        break;
                    }

                    case 'dropStreamBegin':
                    case 'dropStreamChunk':
                    case 'dropStreamFileEnd':
                    case 'dropStreamSessionEnd':
                    case 'dropStreamCancel':
                        await dropStreamHost.handle(message);
                        break;

                    // FR-FV-07（sprint 20260815-075428 SEC-2）: viewer「OS で開く」フォールバック
                    case 'openExternalFallback': {
                        if (message.filePath) {
                            await vscode.env.openExternal(vscode.Uri.file(String(message.filePath)));
                        }
                        break;
                    }

                    // FR-FV-08（sprint 20260815-075428 再オープン / TASK-15）: viewer ツールバー 4 アクション
                    case 'viewerOpenInNewTab': {
                        if (message.filePath) {
                            await vscode.commands.executeCommand('vscode.openWith',
                                vscode.Uri.file(String(message.filePath)), viewerViewType(message.kind));
                        }
                        break;
                    }

                    case 'viewerCopyPath': {
                        if (message.filePath) {
                            await vscode.env.clipboard.writeText(String(message.filePath));
                        }
                        break;
                    }

                    case 'viewerCopyInAppLink': {
                        if (!message.filePath) break;
                        // .out の親ディレクトリが note フォルダ（= mainFolder）。単体 .out（note 外）なら
                        // どの files/ にも属さないので逆引きは自然に不成立 → 警告。
                        const noteFolder = path.dirname(document.uri.fsPath);
                        const link = buildInAppFileLinkForFolder(noteFolder, String(message.filePath));
                        if (!link) {
                            vscode.window.showWarningMessage(getWebviewMessages().viewerCopyInAppLinkFailed);
                            break;
                        }
                        await vscode.env.clipboard.writeText(link);
                        break;
                    }

                    case 'viewerExportFile': {
                        if (!message.filePath) break;
                        // spec 20261119-1746 F5: HTML は参照先ごと（3 面とも exportViewerFile）
                        await exportViewerFile(String(message.filePath));
                        break;
                    }

                    // FR-ONT-02 / FR-FTB-04 (sprint 20260906-024639): node の 📎 file を「新規タブ」で開く。
                    // standalone はタブ strip を持たない（ADRL-0008）ので **VS Code タブ**（既存
                    // case 'viewerOpenInNewTab' と同じ到達点 = viewerViewType(kind) の customEditor）。
                    // viewer 非対象 / 50MB 超は OS 既定アプリへ縮退（FR-FTB-03 — Notes 面と同一裁定）。
                    case 'openNodeFileInTab': {
                        const data = JSON.parse(document.getText());
                        const node = data.nodes?.[message.nodeId];
                        if (!node?.filePath) { break; }
                        const outDir = path.dirname(document.uri.fsPath);
                        const safeFilePath = safeResolveUnderDir(outDir, node.filePath);
                        if (!safeFilePath) {
                            vscode.window.showErrorMessage(t('fileNotFoundOrUnsafe'));
                            break;
                        }
                        if (!fs.existsSync(safeFilePath)) {
                            vscode.window.showErrorMessage(t('fileNotFound'));
                            break;
                        }
                        const vk = isViewerTarget(path.basename(safeFilePath));
                        let tooLarge = false;
                        try { tooLarge = fs.statSync(safeFilePath).size > VIEWER_SIZE_LIMIT; } catch { tooLarge = false; }
                        if (vk && !tooLarge) {
                            await vscode.commands.executeCommand(
                                'vscode.openWith', vscode.Uri.file(safeFilePath), viewerViewType(vk));
                            break;
                        }
                        await vscode.env.openExternal(vscode.Uri.file(safeFilePath));
                        break;
                    }

                    // spec 20261208-1235-canvas-as-attachment D7: ノードのキャンバス（単体の .out — Notes の外）を Fractal の canvas エディタで
                    // 開く。単体はタブの戻る / 進むを持たない（ADRL-0008）ので、今のタブ・新しいタブとも VS Code のタブ（openNodeFileInTab と
                    // 同じ到達点）。値は disk のノードから（webview の canvasId を信じない）・場所は .out と同じフォルダの <canvasId>.canvas
                    case 'openNodeCanvas': {
                        const data = JSON.parse(document.getText());
                        const cid = nodeCanvasIdOf(data.nodes?.[message.nodeId]);
                        if (!cid) { break; }
                        const canvasAbs = safeResolveUnderDir(path.dirname(document.uri.fsPath), cid + '.canvas');
                        let isFile = false;
                        try { isFile = !!canvasAbs && fs.statSync(canvasAbs).isFile(); } catch { isFile = false; }
                        if (!canvasAbs || !isFile) {
                            vscode.window.showErrorMessage(t('fileNotFound'));
                            break;
                        }
                        await vscode.commands.executeCommand('vscode.openWith', vscode.Uri.file(canvasAbs), 'fractal.canvas');
                        break;
                    }

                    case 'openAttachedFile': {
                        const data = JSON.parse(document.getText());
                        const node = data.nodes?.[message.nodeId];
                        if (!node?.filePath) break;

                        const outDir = path.dirname(document.uri.fsPath);
                        const safeFilePath = safeResolveUnderDir(outDir, node.filePath);
                        if (!safeFilePath) {
                            vscode.window.showErrorMessage(t('fileNotFoundOrUnsafe'));
                            break;
                        }

                        if (!fs.existsSync(safeFilePath)) {
                            vscode.window.showErrorMessage(t('fileNotFound'));
                            break;
                        }

                        // FR-FV-01 マトリクス行4: .out の 📎 → viewer 対象は sidepanel 面。
                        // 例外は openExternal 縮退（ARCH-5 — viewer 障害が従来経路を壊さない）
                        try {
                            if (await sidePanel.tryOpenViewerPanel(safeFilePath)) { break; }
                        } catch { /* 縮退 */ }

                        // Use openExternal to open with OS default app
                        await vscode.env.openExternal(vscode.Uri.file(safeFilePath));
                        break;
                    }

                    // FR-FR-01: file 添付ノードを OS ファイラ (Finder) で選択状態表示
                    case 'revealAttachedFileInOS': {
                        const data = JSON.parse(document.getText());
                        const node = data.nodes?.[message.nodeId];
                        if (!node?.filePath) break;
                        const outDir = path.dirname(document.uri.fsPath);
                        const safeFilePath = safeResolveUnderDir(outDir, node.filePath);
                        if (!safeFilePath || !fs.existsSync(safeFilePath)) {
                            vscode.window.showErrorMessage(t('fileNotFound'));
                            break;
                        }
                        await vscode.commands.executeCommand('revealFileInOS', vscode.Uri.file(safeFilePath));
                        break;
                    }

                    // FR-FR-02: md ページ実体を OS ファイラ (Finder) で選択状態表示
                    case 'revealPageInOS': {
                        const data = JSON.parse(document.getText());
                        const node = data.nodes?.[message.nodeId];
                        // spec 20261208-1235-canvas-as-attachment（レビュー F7）: キャンバスのノード = .out と同じフォルダの <canvasId>.canvas
                        const revealCanvasId = !(node?.isPage && node.pageId) ? nodeCanvasIdOf(node) : null;
                        if (revealCanvasId) {
                            const cAbs = safeResolveUnderDir(path.dirname(document.uri.fsPath), `${revealCanvasId}.canvas`);
                            if (!cAbs || !fs.existsSync(cAbs)) { vscode.window.showErrorMessage(t('fileNotFound')); break; }
                            await vscode.commands.executeCommand('revealFileInOS', vscode.Uri.file(cAbs));
                            break;
                        }
                        if (!node?.isPage || !node.pageId) break;
                        const pageDir = this.getPagesDirPath(document);
                        const pagePath = path.join(pageDir, `${node.pageId}.md`);
                        if (!fs.existsSync(pagePath)) {
                            vscode.window.showErrorMessage(t('fileNotFound'));
                            break;
                        }
                        await vscode.commands.executeCommand('revealFileInOS', vscode.Uri.file(pagePath));
                        break;
                    }

                    // FR-OL-COPYPATH-1: file 添付ノードの絶対 path を OS clipboard へコピー
                    case 'copyAttachedFilePath': {
                        const data = JSON.parse(document.getText());
                        const node = data.nodes?.[message.nodeId];
                        if (!node?.filePath) break;

                        const outDir = path.dirname(document.uri.fsPath);
                        const safeFilePath = safeResolveUnderDir(outDir, node.filePath);
                        if (!safeFilePath) {
                            vscode.window.showWarningMessage(t('fileNotFoundOrUnsafe'));
                            break;
                        }
                        await vscode.env.clipboard.writeText(safeFilePath);
                        break;
                    }

                    // v0.207.48: 複数ノードの添付 file path を改行区切りで OS clipboard へコピー
                    case 'copyAttachedFilePaths': {
                        const nodeIds: string[] = message.nodeIds || [];
                        const data = JSON.parse(document.getText());
                        const outDir = path.dirname(document.uri.fsPath);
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
                        break;
                    }

                    // FR-OCM-01 (sprint 20260818-183407): page/file 混在の統合パスコピー
                    case 'copyNodePaths': {
                        const entries: Array<{ kind: string; pageId?: string; nodeId?: string }> = message.entries || [];
                        const data = JSON.parse(document.getText());
                        const outDir = path.dirname(document.uri.fsPath);
                        const paths: string[] = [];
                        for (const e of entries) {
                            if (e.kind === 'page' && e.pageId) {
                                const p = this.getPageFilePath(document, e.pageId);
                                if (p && fs.existsSync(p)) paths.push(p);
                            } else if (e.kind === 'file' && e.nodeId) {
                                const n = data.nodes?.[e.nodeId];
                                if (!n?.filePath) continue;
                                const safe = safeResolveUnderDir(outDir, n.filePath);
                                if (safe) paths.push(safe);
                            } else if (e.kind === 'canvas' && e.nodeId) {
                                // spec 20261208-1235-canvas-as-attachment（レビュー F7）: ノードのキャンバス（.out と同じフォルダ）
                                const cid = nodeCanvasIdOf(data.nodes?.[e.nodeId]);
                                const cAbs = cid ? safeResolveUnderDir(outDir, `${cid}.canvas`) : null;
                                if (cAbs && fs.existsSync(cAbs)) { paths.push(cAbs); }
                            }
                        }
                        if (paths.length > 0) {
                            await vscode.env.clipboard.writeText(paths.join('\n'));
                        }
                        break;
                    }

                    case 'copyLlmsTxtMdTree': {
                        const tree = message.tree as LlmsTxtTreeNode | LlmsTxtTreeNode[] | undefined;
                        if (!tree) break;
                        const md = buildLlmsTxt(tree, 'md', {
                            resolveMdPath: (pageId: string) => {
                                const p = this.getPageFilePath(document, pageId);
                                return fs.existsSync(p) ? p : null;
                            },
                            resolveFilePath: () => null,
                        });
                        if (md.trim()) {
                            await vscode.env.clipboard.writeText(md);
                        }
                        break;
                    }

                    case 'copyLlmsTxtFileTree': {
                        const tree = message.tree as LlmsTxtTreeNode | LlmsTxtTreeNode[] | undefined;
                        if (!tree) break;
                        const outDir = path.dirname(document.uri.fsPath);
                        const md = buildLlmsTxt(tree, 'file', {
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
                        break;
                    }

                    case 'copyLlmsTxtBothTree': {
                        const tree = message.tree as LlmsTxtTreeNode | LlmsTxtTreeNode[] | undefined;
                        if (!tree) break;
                        const outDir = path.dirname(document.uri.fsPath);
                        const md = buildLlmsTxt(tree, 'both', {
                            resolveMdPath: (pageId: string) => {
                                const p = this.getPageFilePath(document, pageId);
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
                        break;
                    }

                    case 'makePage':
                        await this.handleMakePage(document, webviewPanel, message);
                        break;

                    // FR-TH-04: page node text 確定 → 添付 page md の先頭 H1 を text に同期。
                    // standalone は document 基準の getPageFilePath(document, pageId)（2引数）。
                    case 'syncNodeTextToPageH1': {
                        if (message.pageId && typeof message.text === 'string') {
                            const pagePath = this.getPageFilePath(document, message.pageId);
                            if (pagePath && fs.existsSync(pagePath)) {
                                const body = fs.readFileSync(pagePath, 'utf8');
                                writeFileIfChanged(pagePath, setFirstH1(body, message.text));
                            }
                        }
                        break;
                    }

                    // spec 20261208-1235-canvas-as-attachment（レビュー F5）: キャンバスのノードの文字の確定 → そのキャンバスの題（page の H1 と同じ —
                    // キャンバスは .out と同じフォルダの <canvasId>.canvas）/ サイドパネルの md のキャンバスのカードの名前の変更 → そのキャンバスの題
                    case 'syncNodeTextToCanvasTitle': {
                        // spec 20261215-1541-mcp-canvas-write D7: 正典 syncNodeTextToCanvasTitleAt（Notes・MCP の fractal_modify set-text と同じ決まり）
                        if (typeof message.text === 'string' && isCanvasIdSegment(message.canvasId)) {
                            syncNodeTextToCanvasTitleAt(path.dirname(document.uri.fsPath), message.canvasId, message.text);
                        }
                        break;
                    }
                    case 'syncCanvasLinkTitle': {
                        const ctMd = String(message.mdFilePath || message.sidePanelFilePath || '');
                        if (ctMd && typeof message.href === 'string' && typeof message.title === 'string' && isCanvasLinkUrl(message.href)) {
                            const ctAbs = resolveCanvasLinkFromMd(ctMd, message.href);
                            if (ctAbs) { setCanvasTitleAt(ctAbs, message.title); }
                        }
                        break;
                    }

                    case 'removePage':
                        await this.handleRemovePage(document, sidePanel, message);
                        break;

                    case 'openPage':
                        await this.handleOpenPage(document, webviewPanel, message);
                        break;

                    // spec 20261207-1302-outliner-db-link: DB リンク列を作るときの相手の候補（この .out が直下にある登録した note のツリーから —
                    // 正典 listDbLinkCandidates。note の外の .out は候補なし）と、列の相手のノードの一覧（resolveDbLinkTargets — Notes と同じ関数）
                    case 'outlinerDbLinkCandidates': {
                        const folders = this.getNoteFolders();
                        const noteFolder = noteFolderOfOut(folders, document.uri.fsPath);
                        let candidates: unknown[] = [];
                        try {
                            candidates = noteFolder ? listDbLinkCandidates(noteFolder, folders, { selfPath: document.uri.fsPath }) : [];
                        } catch (e) {
                            console.error('[Outliner] outlinerDbLinkCandidates failed:', e);
                        }
                        webviewPanel.webview.postMessage({ type: 'outlinerDbLinkCandidatesResult', requestId: message.requestId ?? null, candidates, inNote: !!noteFolder });
                        break;
                    }
                    case 'outlinerDbLinkResolve': {
                        const folders = this.getNoteFolders();
                        const urls: unknown[] = Array.isArray(message.urls) ? message.urls : [];
                        let results: unknown[];
                        try {
                            results = resolveDbLinkTargets(folders, urls, { known: message.known, selfPath: document.uri.fsPath });
                        } catch (e) {
                            console.error('[Outliner] outlinerDbLinkResolve failed:', e);
                            results = urls.map((u) => ({ url: String(u || ''), missing: true, reason: 'unreadable' }));
                        }
                        webviewPanel.webview.postMessage({ type: 'outlinerDbLinkResolved', requestId: message.requestId ?? null, results });
                        for (const u of urls) { watchDbLinkNote(dbLinkNoteFolderOf(folders, String(u || ''))); }
                        break;
                    }

                    // spec 20261211-1033-db-relations-two-way: DB リンク（双方向）のつながり — Notes と同じ正典 handleRelationsMessage（頼んだ .out は
                    // document。note の外の .out は「使えない」）。相手の .out をほかの VS Code 単体のエディタで開いていれば、列はそのエディタへ
                    case 'outlinerDbRelations':
                    case 'outlinerDbRelationEdit':
                    case 'outlinerDbRelationCreate':
                    case 'outlinerDbRelationDelete':
                    case 'outlinerDbRelationMigrate': {
                        const folders = this.getNoteFolders();
                        const noteFolder = noteFolderOfOut(folders, document.uri.fsPath);
                        watchRelationsNote(noteFolder);
                        const reply = handleRelationsMessage(message, { noteFolder, selfPath: document.uri.fsPath, folders }, deliverColumnChange);
                        webviewPanel.webview.postMessage(reply);
                        if (reply.ok === false && relationFailureNeedsNotice(reply.error)) {
                            vscode.window.showErrorMessage(reply.error === 'broken' ? t('dbRelationsUnreadable') : t('dbRelationsWriteFailed'));
                        }
                        // D8: Cmd+クリックの新しいタブで開いた .out — 読み終えた（最初につながりを頼んだ）ら、その行へ
                        if (message.type === 'outlinerDbRelations') {
                            const pend = OutlinerProvider.pendingDbLinkJumps.get(panelKey);
                            if (pend) {
                                OutlinerProvider.pendingDbLinkJumps.delete(panelKey);
                                if (Date.now() - pend.at < 30000) { webviewPanel.webview.postMessage({ type: 'outlinerJumpToNode', nodeId: pend.nodeId }); }
                            }
                        }
                        break;
                    }

                    // webview の知らせ（spec 20261211-1033: DB リンク列を消せない・付け外しを保存できなかった等 — Notes の handleNotesMessage の
                    // showInfoMessage と同じ口。前はここに無く、VS Code 単体では黙って捨てていた）
                    case 'showInfoMessage': {
                        const text = typeof message.text === 'string' ? message.text.slice(0, 1000) : '';
                        if (text) { vscode.window.showInformationMessage(text); }
                        break;
                    }

                    // spec 20261211-1033 D8: 選んだ DB リンクのセルの chip — 相手の行へ。ふつうのクリック = In-App リンク（Notes の画面で開いて飛ぶ）/
                    // Cmd/Ctrl+クリック = 相手の .out を VS Code の新しいタブで開いて（開いていればそのタブ）その行へ。fractal:// 以外は開かない
                    case 'outlinerDbLinkOpen': {
                        const href = String(message.href || '');
                        if (!href.startsWith('fractal://')) { break; }
                        if (message.newTab) {
                            const folders = this.getNoteFolders();
                            const target = resolveNodeLinkInNote(folders, noteFolderOfOut(folders, document.uri.fsPath), href);
                            if (target) {
                                const key = path.resolve(target.outPath);
                                const open = OutlinerProvider.openOutPanels.get(key);
                                if (open && open.size > 0) {
                                    for (const p of open) { void p.webview.postMessage({ type: 'outlinerJumpToNode', nodeId: target.nodeId }); }
                                } else {
                                    OutlinerProvider.pendingDbLinkJumps.set(key, { nodeId: target.nodeId, at: Date.now() });
                                }
                                await vscode.commands.executeCommand('vscode.openWith', vscode.Uri.file(target.outPath), 'fractal.outliner', { preview: false });
                                break;
                            }
                        }
                        await vscode.commands.executeCommand('fractal.navigateInAppLink', href);
                        break;
                    }

                    // FR-EB: outliner node subtree の Export bundle（src dir 解決は saveOutlinerClipboard と同一）
                    case 'exportOutlinerNodesBundle': {
                        if (typeof message.nodeId !== 'string' || !message.nodeId || !Array.isArray(message.nodes)) break;
                        await runExportOutlinerNodesBundle({
                            nodeId: message.nodeId,
                            nodes: message.nodes,
                            srcOutDir: path.dirname(document.uri.fsPath),
                            srcPagesDir: this.getPagesDirPath(document),
                            srcFileDir: this.getFileDirPath(document),
                        });
                        break;
                    }

                    case 'saveOutlinerClipboard': {
                        const clipPagesDir = this.getPagesDirPath(document);
                        const clipImagesDir = this.getOutlinerImageDirPath(document);
                        const clipFileDir = this.getFileDirPath(document);
                        OutlinerClipboardStore.save({
                            plainText: message.plainText,
                            isCut: message.isCut,
                            nodes: message.nodes,
                            sourcePagesDirPath: clipPagesDir,
                            sourceImagesDirPath: clipImagesDir,
                            sourceFileDirPath: clipFileDir,
                            sourceOutDir: path.dirname(document.uri.fsPath),
                            sourceOutFilePath: document.uri.fsPath,   // ADRL-0121 rev1: containment をファイル単位にする
                        });
                        break;
                    }

                    case 'handlePageAssetsCross': {
                        const clipData = OutlinerClipboardStore.get(message.clipboardPlainText);
                        if (clipData) {
                            // sprint 20260728-200503: stale cut メタ矯正（Store の isCut が真実）
                            const pgCut = resolveCrossPasteCut(!!message.isCut, clipData.isCut);
                            let effNewPageId = message.newPageId as string | null;
                            if (pgCut.staleCutCorrected && !effNewPageId && message.pageId) {
                                effNewPageId = crypto.randomUUID();
                                console.warn('[Outliner] stale cut meta corrected to copy (pageId re-issued):', message.pageId, '->', effNewPageId);
                                webviewPanel.webview.postMessage({
                                    type: 'updateNodePageId',
                                    nodeId: message.targetNodeId,
                                    newPageId: effNewPageId
                                });
                            }
                            await this.ensurePagesDir(document);
                            const pgHtml: HtmlAssetOutcome[] = [];
                            const result = handlePageAssets({
                                srcOutDir: clipData.sourceOutDir,
                                srcPagesDir: clipData.sourcePagesDirPath,
                                destOutDir: path.dirname(document.uri.fsPath),
                                destPagesDir: this.getPagesDirPath(document),
                                pageId: message.pageId,
                                newPageId: pgCut.effectiveIsCut ? null : effNewPageId,
                                nodeImages: message.nodeImages || [],
                                sameDirSkip: pgCut.effectiveIsCut,
                                htmlResults: pgHtml,
                            });
                            // spec 20261119-1746 N25: page md の 📎 の HTML の結果。貼り付けは node ごとに届くのでまとめて 1 回
                            queueHtmlAssetResults(pgHtml);
                            webviewPanel.webview.postMessage({
                                type: 'updateNodeImages',
                                nodeId: message.targetNodeId,
                                newImages: result.newNodeImages
                            });
                        }
                        break;
                    }

                    case 'copyImagesCross': {
                        const imgClipData = OutlinerClipboardStore.get(message.clipboardPlainText);
                        if (imgClipData && message.images) {
                            const imgCut = resolveCrossPasteCut(!!message.isCut, imgClipData.isCut);
                            if (imgCut.staleCutCorrected) console.warn('[Outliner] stale cut meta corrected to copy (images)');
                            await this.ensurePagesDir(document);
                            const result = imgCut.effectiveIsCut
                                ? moveImageAssets({
                                    srcOutDir: imgClipData.sourceOutDir,
                                    srcPagesDir: imgClipData.sourcePagesDirPath,
                                    destOutDir: path.dirname(document.uri.fsPath),
                                    destPagesDir: this.getPagesDirPath(document),
                                    nodeImages: message.images
                                })
                                : copyImageAssets({
                                    srcOutDir: imgClipData.sourceOutDir,
                                    srcPagesDir: imgClipData.sourcePagesDirPath,
                                    destOutDir: path.dirname(document.uri.fsPath),
                                    destPagesDir: this.getPagesDirPath(document),
                                    newNodeId: message.targetNodeId,
                                    nodeImages: message.images
                                });
                            webviewPanel.webview.postMessage({
                                type: 'updateNodeImages',
                                nodeId: message.targetNodeId,
                                newImages: result.newNodeImages
                            });
                        }
                        break;
                    }

                    case 'pasteMdIntoOutliner': {
                        // FR-XP-02 (sprint 20260808-000219): md 範囲選択 copy → outliner paste。
                        // notes-message-handler.ts の同 case と対称（片肺禁止）。
                        if (message.mdText && message.sourceContext && message.targetNodeId) {
                            const xpHtml: HtmlAssetOutcome[] = [];
                            const xpResult = runMdIntoOutlinerPaste({
                                mdText: message.mdText,
                                sourceContext: message.sourceContext,
                                isCut: !!message.isCut,
                                destOutDir: path.dirname(document.uri.fsPath),
                                destPagesDir: this.getPagesDirPath(document),
                                destImagesDir: this.getOutlinerImageDirPath(document),
                                destFilesDir: this.getFileDirPath(document),
                                htmlResults: xpHtml,
                            });
                            notifyHtmlAssetResults(xpHtml);   // spec 20261119-1746 N9: 1 回の貼り付けで 1 回
                            webviewPanel.webview.postMessage({
                                type: 'pasteMdIntoOutlinerResult',
                                targetNodeId: message.targetNodeId,
                                nodes: xpResult.nodes,
                            });
                        }
                        break;
                    }

                    // spec 20261208-1235-canvas-as-attachment D8（レビュー F17）: ノードのキャンバスの貼り付け（Notes の handleCanvasAssetCross と同じ
                    // 正典 resolvePastedNodeCanvas）。キャンバスは .out のフォルダの直下の <canvasId>.canvas — 別のフォルダの .out へは写す
                    //（cut = 空いていれば同じ id / copy = 新しい id。画像・ファイルも）。決まった id が webview と違えば updateNodeCanvasId
                    case 'handleCanvasAssetCross': {
                        const cvClipData = OutlinerClipboardStore.get(message.clipboardPlainText);
                        if (!cvClipData) { break; }
                        const cvCut = resolveCrossPasteCut(!!message.isCut, cvClipData.isCut);
                        const r = resolvePastedNodeCanvas({
                            srcOutDir: cvClipData.sourceOutDir, dstOutDir: path.dirname(document.uri.fsPath),
                            canvasId: message.canvasId, newCanvasId: message.newCanvasId, isCut: cvCut.effectiveIsCut,
                        });
                        if (r.changed) {
                            webviewPanel.webview.postMessage({ type: 'updateNodeCanvasId', nodeId: message.targetNodeId ?? null, newCanvasId: r.canvasId });
                        }
                        break;
                    }

                    case 'handleFileAssetCross': {
                        const fileClipData = OutlinerClipboardStore.get(message.clipboardPlainText);
                        if (fileClipData && message.filePath) {
                            const faCut = resolveCrossPasteCut(!!message.isCut, fileClipData.isCut);
                            if (faCut.staleCutCorrected) console.warn('[Outliner] stale cut meta corrected to copy (file)');
                            const result = handleFileAsset({
                                srcOutDir: fileClipData.sourceOutDir,
                                srcFileDir: fileClipData.sourceFileDirPath || path.join(fileClipData.sourceOutDir, 'files'),
                                destOutDir: path.dirname(document.uri.fsPath),
                                destFileDir: this.getFileDirPath(document),
                                // spec 20261119-1746 N1 / N2: HTML の参照する画像は outliner の images/（containment は既定 = 元の .out のフォルダ）
                                destImageDir: this.getOutlinerImageDirPath(document),
                                filePath: message.filePath,
                                useCollisionSuffix: !faCut.effectiveIsCut,
                                sameDirSkip: faCut.effectiveIsCut
                            });
                            // 貼り付けは node ごとに届くのでまとめて 1 回
                            if (result.html) { queueHtmlAssetResults([{ name: path.basename(String(message.filePath)), result: result.html }]); }
                            webviewPanel.webview.postMessage({
                                type: 'updateNodeFilePath',
                                nodeId: message.nodeId,
                                newFilePath: result.newFilePath
                            });
                        }
                        break;
                    }

                    case 'insertLink': {
                        const linkUrl = await vscode.window.showInputBox({
                            prompt: t('enterUrl'),
                            placeHolder: 'https://example.com'
                        });
                        if (linkUrl) {
                            const linkText = message.text || await vscode.window.showInputBox({
                                prompt: t('enterLinkText'),
                                placeHolder: 'Link text',
                                value: 'link'
                            }) || 'link';
                            webviewPanel.webview.postMessage({
                                type: 'insertLinkHtml',
                                url: linkUrl,
                                text: linkText
                            });
                        }
                        break;
                    }

                    case 'openLink':
                        if (message.href) {
                            if (message.href.startsWith('fractal://')) {
                                vscode.commands.executeCommand('fractal.navigateInAppLink', message.href);
                            } else {
                                vscode.env.openExternal(vscode.Uri.parse(message.href));
                            }
                        }
                        break;

                    case 'setPageDir': {
                        const currentDir = this.getPagesDirPath(document);
                        const relCurrent = path.relative(path.dirname(document.uri.fsPath), currentDir);
                        const input = await vscode.window.showInputBox({
                            prompt: 'Enter page directory (relative to .out file or absolute)',
                            value: relCurrent || './pages'
                        });
                        if (input !== undefined) {
                            try {
                                const data = JSON.parse(document.getText());
                                data.pageDir = input || undefined;
                                const jsonStr = JSON.stringify(data, null, 2);
                                isApplyingOwnEdit = true;
                                await this.applyEdit(document, jsonStr);
                                isApplyingOwnEdit = false;
                                webviewPanel.webview.postMessage({
                                    type: 'pageDirChanged',
                                    pageDir: input
                                });
                            } catch {
                                vscode.window.showErrorMessage('Failed to update page directory setting');
                            }
                        }
                        break;
                    }

                    // --- サイドパネル関連メッセージ ---

                    case 'openPageInSidePanel': {
                        const filePath = this.getPageFilePath(document, message.pageId);
                        if (!fs.existsSync(filePath)) {
                            vscode.window.showWarningMessage(`Page file not found: ${filePath}`);
                            break;
                        }
                        await sidePanel.openFile(filePath, true /* freshOpen — clear nav history */);
                        break;
                    }

                    // FR-CT-03: page アイコン cmd+click。webview 内タブは Notes 限定（ADRL-0008）
                    // のため Single では VS Code タブ（openLinkInTab と同形）
                    case 'openPageInTab': {
                        const filePath = this.getPageFilePath(document, message.pageId);
                        if (!fs.existsSync(filePath)) {
                            vscode.window.showWarningMessage(`Page file not found: ${filePath}`);
                            break;
                        }
                        await vscode.commands.executeCommand('vscode.openWith', vscode.Uri.file(filePath), 'fractal.editor');
                        break;
                    }

                    case 'saveSidePanelFile':
                        await sidePanel.handleSave(message.filePath, message.content);
                        break;

                    case 'sidePanelClosed':
                        sidePanel.handleClose();
                        break;

                    case 'sidePanelOpenLink':
                        await sidePanel.handleOpenLink(message.href, message.sidePanelFilePath);
                        break;

                    // サイドパネルの md のリンクの Cmd/Ctrl+Shift+クリック（SidePanelHostBridge.openLinkInTab）: VS Code の md エディタのリンクと同じ
                    // 開き方（正典 openMdLinkInVscodeTab — md = Fractal の md エディタのタブ・📎 = ビューアのタブ / OS）で、リンクはサイドパネルの md から
                    // 解く（前は openLinkInTab = ヘッダーの「タブで開く」の絶対パスの口に落ち、相対の href を Uri.file(href) で開いていた — 2026-12-13）
                    case 'sidePanelOpenLinkInTab': {
                        const spFrom = typeof message.sidePanelFilePath === 'string' ? message.sidePanelFilePath : '';
                        if (!spFrom || typeof message.href !== 'string') { break; }
                        openMdLinkInVscodeTab(message.href, vscode.Uri.file(spFrom), (anchor) => {
                            webviewPanel.webview.postMessage({ type: 'sidePanelMessage', data: { type: 'scrollToAnchor', anchor } });
                        });
                        break;
                    }

                    case 'sidePanelNavigateBack':
                        await sidePanel.navigateBack(message.sidePanelFilePath || '');
                        break;

                    case 'sidePanelNavigateForward':
                        await sidePanel.navigateForward(message.sidePanelFilePath || '');
                        break;

                    case 'sidePanelOpenInTextEditor':
                        if (message.sidePanelFilePath) {
                            const spTextUri = vscode.Uri.file(message.sidePanelFilePath);
                            await vscode.commands.executeCommand('vscode.openWith', spTextUri, 'default');
                        }
                        break;

                    case 'sendToChat': {
                        const spFilePath = message.sidePanelFilePath as string;
                        if (spFilePath && message.startLine != null && message.endLine != null) {
                            try {
                                await sidePanel.handleSendToChat(
                                    spFilePath, message.startLine, message.endLine, message.selectedMarkdown || ''
                                );
                            } catch (err) {
                                console.error('[Outliner] sendToChat error:', err);
                            }
                        }
                        break;
                    }

                    case 'openLinkInTab': {
                        const uri = vscode.Uri.file(message.href);
                        vscode.commands.executeCommand('vscode.openWith', uri, 'fractal.editor');
                        break;
                    }

                    case 'copyImageToClipboard':
                        await copyImageToClipboard(message.absPath);
                        break;

                    case 'openImageInNewTab':
                        await openImageInNewTab(message.absPath);
                        break;

                    case 'openDrawioExternal': {
                        const { openDrawioExternal } = await import('./shared/drawio-external');
                        await openDrawioExternal(message.absPath);
                        break;
                    }

                    case 'getSidePanelImageDir':
                        if (message.sidePanelFilePath) {
                            sendSidePanelImageDirStatus(message.sidePanelFilePath);
                            sendSidePanelFileDirStatus(message.sidePanelFilePath);
                            // v9: Send absolute paths for MD paste asset copy（開いている md の場所基準）
                            const spDir = path.dirname(message.sidePanelFilePath);
                            webviewPanel.webview.postMessage({
                                type: 'sidePanelAssetContext',
                                imageDir: flatLayout.resolveImagesDirForMd(message.sidePanelFilePath),
                                fileDir: flatLayout.resolveFilesDirForMd(message.sidePanelFilePath),
                                mdDir: spDir
                            });
                        }
                        break;

                    // FR-MDM-01 (sprint 20260818-183407): sidepanel md リンクの Copy Path。
                    // Single Outliner の clamp root = .out の dir（page md + files が住む note dir）。
                    case 'copyLinkPath': {
                        const href: string = message.href || '';
                        const kind: string = message.kind || 'normal';
                        if (!href || !message.sidePanelFilePath) break;
                        if (kind === 'normal') {
                            await vscode.env.clipboard.writeText(href);
                            break;
                        }
                        // spec 20261208-1235-canvas-as-attachment（レビュー F7）: md の中のキャンバスは md の note の直下の絶対パス
                        if (kind === 'canvas') {
                            const cAbs = canvasLinkTargetForMenu(message.sidePanelFilePath, href);
                            if (!cAbs) { vscode.window.showWarningMessage(t('fileNotFoundOrUnsafe')); break; }
                            await vscode.env.clipboard.writeText(cAbs);
                            break;
                        }
                        // eslint-disable-next-line @typescript-eslint/no-var-requires
                        const { resolveLinkTargetUnder } = require('./shared/path-safety');
                        const outDir = path.dirname(document.uri.fsPath);
                        const abs = resolveLinkTargetUnder(outDir, message.sidePanelFilePath, href);
                        if (!abs) {
                            vscode.window.showWarningMessage(t('fileNotFoundOrUnsafe'));
                            break;
                        }
                        await vscode.env.clipboard.writeText(abs);
                        break;
                    }

                    // FR-MDM-02 (sprint 20260818-183407): subpage/file リンクの Duplicate（DuplicationCore）。
                    // clamp root = .out の dir。応答は destination echo back。
                    case 'duplicateLinkEntity': {
                        const dHref: string = message.href || '';
                        const dKind: string = message.kind || 'md';
                        if (!dHref || !message.sidePanelFilePath) break;
                        // eslint-disable-next-line @typescript-eslint/no-var-requires
                        const { resolveLinkTargetUnder } = require('./shared/path-safety');
                        // eslint-disable-next-line @typescript-eslint/no-var-requires
                        const { duplicateMdEntity, duplicateFileEntity } = require('./shared/paste-asset-handler');
                        const dOutDir = path.dirname(document.uri.fsPath);
                        const dMdDir = path.dirname(message.sidePanelFilePath);
                        // spec 20261119-1746 N24: 複製した HTML（📎 の HTML・subpage の 📎 の HTML）の参照先の結果を 1 回知らせる
                        const dHtml: HtmlAssetOutcome[] = [];
                        // spec 20261208-1235-canvas-as-attachment（レビュー F7）: md の中のキャンバスは新しい id で写す（画像・ファイルも）
                        if (dKind === 'canvas') {
                            const cd = duplicateCanvasLinkTarget(message.sidePanelFilePath, dHref);
                            if (!cd) { vscode.window.showWarningMessage(t('fileNotFoundOrUnsafe')); break; }
                            webviewPanel.webview.postMessage({ type: 'duplicateLinkEntityResult', newHref: cd.newHref, kind: dKind, destination: message.destination });
                            break;
                        }
                        try {
                            const dAbs = resolveLinkTargetUnder(dOutDir, message.sidePanelFilePath, dHref);
                            if (!dAbs || !fs.existsSync(dAbs)) {
                                vscode.window.showWarningMessage(t('fileNotFoundOrUnsafe'));
                                break;
                            }
                            if (dKind === 'file') {
                                const newName = duplicateFileEntity(path.dirname(dAbs), path.basename(dAbs), { htmlResults: dHtml });
                                webviewPanel.webview.postMessage({
                                    type: 'duplicateLinkEntityResult',
                                    newHref: path.relative(dMdDir, path.join(path.dirname(dAbs), newName)).replace(/\\/g, '/'),
                                    newFileName: newName, kind: dKind, destination: message.destination
                                });
                            } else {
                                const r = duplicateMdEntity(dAbs, dOutDir, { htmlResults: dHtml });
                                webviewPanel.webview.postMessage({
                                    type: 'duplicateLinkEntityResult',
                                    newHref: path.relative(dMdDir, r.newMdPath).replace(/\\/g, '/'),
                                    newStem: r.newStem, kind: dKind, destination: message.destination
                                });
                            }
                            notifyHtmlAssetResults(dHtml);
                        } catch (err) {
                            console.error('[outliner duplicateLinkEntity] failed:', err);
                            vscode.window.showWarningMessage(t('fileNotFoundOrUnsafe'));
                        }
                        break;
                    }

                    // sidepanel md リンクの Reveal in Finder / 選択範囲の Export bundle・Export folder。
                    // clamp root = .out の dir（copyLinkPath と同じ）
                    case 'revealLinkTarget':
                    case 'exportMdSelectionBundle':
                    case 'exportMdSelectionFolder': {
                        const spMd: string = message.sidePanelFilePath || '';
                        if (!spMd) break;
                        // eslint-disable-next-line @typescript-eslint/no-var-requires
                        const { resolveLinkTargetUnder } = require('./shared/path-safety');
                        const outDir3 = path.dirname(document.uri.fsPath);
                        const resolvers = {
                            resolveMd: (url: string) => resolveLinkTargetUnder(outDir3, spMd, url),
                            resolveFile: (url: string) => resolveLinkTargetUnder(outDir3, spMd, url),
                            resolveCanvas: (url: string) => canvasLinkTargetForMenu(spMd, url),   // spec 20261208-1235（レビュー F7）
                        };
                        if (message.type === 'revealLinkTarget') {
                            if (message.href) await revealMdLinkTarget(message.href, message.kind || 'md', resolvers);
                        } else if (message.type === 'exportMdSelectionBundle') {
                            if (message.markdown && message.options) await runExportMdSelectionBundle(spMd, message.markdown, message.options);
                        } else if (message.markdown) {
                            await runExportMdSelectionFolder(message.markdown, resolvers);
                        }
                        break;
                    }

                    // FR-MDM-03 (sprint 20260818-183407): Copy (file link full path)。clamp root = .out の dir
                    case 'copyMdWithFullPaths': {
                        if (!message.markdown || !message.sidePanelFilePath) break;
                        // eslint-disable-next-line @typescript-eslint/no-var-requires
                        const { convertMdLinksToFullPaths } = require('./shared/paste-asset-handler');
                        // eslint-disable-next-line @typescript-eslint/no-var-requires
                        const { resolveLinkTargetUnder } = require('./shared/path-safety');
                        const outDir2 = path.dirname(document.uri.fsPath);
                        const converted = convertMdLinksToFullPaths(message.markdown, {
                            resolveMd: (url: string) => resolveLinkTargetUnder(outDir2, message.sidePanelFilePath, url),
                            resolveFile: (url: string) => resolveLinkTargetUnder(outDir2, message.sidePanelFilePath, url),
                        });
                        await vscode.env.clipboard.writeText(converted);
                        break;
                    }

                    case 'pasteOutlinerNodesWithAssets': {
                        // outliner node paste の添付複製 (sprint 20260727-124904 / ADRL-0001)
                        if (message.sidePanelFilePath) {
                            // eslint-disable-next-line @typescript-eslint/no-var-requires
                            const { runOutlinerNodesPaste } = require('./shared/paste-asset-handler');
                            const result = runOutlinerNodesPaste({
                                plainText: message.plainText || '',
                                fallbackNodes: message.nodes || [],
                                destMdPath: message.sidePanelFilePath,
                                getClipboard: (pt: string) => OutlinerClipboardStore.get(pt),
                                destFilesDir: flatLayout.resolveFilesDirForMd(message.sidePanelFilePath),
                                destImagesDir: flatLayout.resolveImagesDirForMd(message.sidePanelFilePath),
                                // W9: standalone では「.out と貼り付け先 md が同じフォルダ」を同じ note とみなして移動、それ以外は複製
                                isCut: !!message.isCut,
                                canMove: (store: { sourceOutDir: string }) =>
                                    path.resolve(store.sourceOutDir) === path.resolve(path.dirname(message.sidePanelFilePath)),
                                onCutConsumed: () => OutlinerClipboardStore.markCutConsumed(),
                            });
                            notifyHtmlAssetResults(result.html || []);   // spec 20261119-1746 N7: 1 回の貼り付けで 1 回
                            webviewPanel.webview.postMessage({
                                type: 'pasteWithAssetCopyResult',
                                markdown: result.markdown,
                                // FR-PDB-01 (sprint 20260818-183407): 宛先札の echo back（host は解釈しない）
                                destination: message.destination
                            });
                        }
                        break;
                    }

                    case 'pasteWithAssetCopy': {
                        // v9: MD paste with asset copy (cross-outliner/cross-note paste)
                        if (message.sidePanelFilePath && message.markdown && message.sourceContext) {
                            // FR: 貼り付け先は sidepanel で開いている md の場所を基準にする
                            const destImageDir = flatLayout.resolveImagesDirForMd(message.sidePanelFilePath);
                            const destFileDir = flatLayout.resolveFilesDirForMd(message.sidePanelFilePath);
                            const destMdDir = path.dirname(message.sidePanelFilePath);

                            const pasteHtml: HtmlAssetOutcome[] = [];
                            const result = copyMdPasteAssets({
                                markdown: message.markdown,
                                sourceMdDir: message.sourceContext.mdDir,
                                sourceImageDir: message.sourceContext.imageDir,
                                sourceFileDir: message.sourceContext.fileDir,
                                destImageDir,
                                destFileDir,
                                destMdDir,
                                htmlResults: pasteHtml,
                            });
                            notifyHtmlAssetResults(pasteHtml);   // spec 20261119-1746 N21: 📎 の HTML の結果を 1 回

                            webviewPanel.webview.postMessage({
                                type: 'pasteWithAssetCopyResult',
                                markdown: result.rewrittenMarkdown,
                                // destination echo back（解釈しない往復札 — FR-PDB 規律。他 provider と同型）
                                destination: message.destination
                            });
                        }
                        break;
                    }

                    case 'extractDataUrlsInPastedMd': {
                        // HTML paste で残った data:image/... を pagesDir/images に実体化
                        if (!message.markdown) break;
                        try {
                            // eslint-disable-next-line @typescript-eslint/no-var-requires
                            const { processDataUrlsInContent } = require('./shared/data-url-image-extractor');
                            // FR: sidepanel で開いている md の場所を基準に保存
                            const imageDir = message.sidePanelFilePath
                                ? flatLayout.resolveImagesDirForMd(message.sidePanelFilePath)
                                : path.join(this.getPagesDirPath(document), 'images');
                            const mdFileDir = message.sidePanelFilePath
                                ? path.dirname(message.sidePanelFilePath)
                                : this.getPagesDirPath(document);
                            const { newContent, savedCount } = processDataUrlsInContent(message.markdown, imageDir, mdFileDir);
                            webviewPanel.webview.postMessage({
                                type: 'extractDataUrlsInPastedMdResult',
                                markdown: newContent,
                                savedCount,
                                // FR-PDB-02 (sprint 20260818-183407): 宛先札の echo back
                                destination: message.destination
                            });
                        } catch (err) {
                            console.error('[outliner extractDataUrlsInPastedMd] failed:', err);
                            webviewPanel.webview.postMessage({
                                type: 'extractDataUrlsInPastedMdResult',
                                markdown: message.markdown,
                                savedCount: 0,
                                destination: message.destination
                            });
                        }
                        break;
                    }

                    case 'createPageAutoForSidePanel': {
                        // v15+: side panel cmd+/ Add Page — サイドパネルで開いている md と同じ場所に subpage を作る。
                        // FR: メイン document でなく開いている md（sidePanelFilePath）の dir 基準（別 note / 非 note 対応）。
                        const sidePanelFilePath: string = message.sidePanelFilePath || '';
                        if (!sidePanelFilePath) break;
                        const pagesDir = path.dirname(sidePanelFilePath);
                        if (!fs.existsSync(pagesDir)) fs.mkdirSync(pagesDir, { recursive: true });
                        // unique <timestamp>.md (衝突時 -0001 等)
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
                        fs.writeFileSync(absPath, '# ', 'utf8');
                        const spDir = path.dirname(sidePanelFilePath);
                        const relPath = path.relative(spDir, absPath).replace(/\\/g, '/');
                        webviewPanel.webview.postMessage({
                            type: 'sidePanelMessage',
                            data: { type: 'pageCreatedAtPath', relativePath: relPath }
                        });
                        break;
                    }

                    case 'insertImage': {
                        // 画像挿入 (サイドパネル用: 開いている md の場所基準 images/)
                        if (message.sidePanelFilePath) {
                            const imagesDir = flatLayout.resolveImagesDirForMd(message.sidePanelFilePath);
                            if (!fs.existsSync(imagesDir)) {
                                fs.mkdirSync(imagesDir, { recursive: true });
                            }
                            const options: vscode.OpenDialogOptions = {
                                canSelectMany: false,
                                filters: { 'Images': ['png', 'jpg', 'jpeg', 'gif', 'svg', 'webp'] }
                            };
                            const fileUris = await vscode.window.showOpenDialog(options);
                            if (fileUris && fileUris[0]) {
                                const srcPath = fileUris[0].fsPath;
                                const imgFileName = path.basename(srcPath);
                                const destPath = path.join(imagesDir, imgFileName);
                                fs.copyFileSync(srcPath, destPath);
                                const spDir = path.dirname(message.sidePanelFilePath);
                                const relPath = path.relative(spDir, destPath).replace(/\\/g, '/');
                                const displayUri = webviewPanel.webview.asWebviewUri(vscode.Uri.file(destPath)).toString();
                                webviewPanel.webview.postMessage({
                                    type: 'insertImageHtml',
                                    markdownPath: relPath,
                                    displayUri: displayUri,
                                    sidePanelFilePath: message.sidePanelFilePath // FR: 宛先=sidepanel
                                });
                            }
                        }
                        break;
                    }

                    case 'saveImageAndInsert': {
                        // ペースト/ドロップ画像の保存 (サイドパネル用: 開いている md の場所基準 images/)
                        if (message.sidePanelFilePath && message.dataUrl) {
                            const imagesDir = flatLayout.resolveImagesDirForMd(message.sidePanelFilePath);
                            if (!fs.existsSync(imagesDir)) {
                                fs.mkdirSync(imagesDir, { recursive: true });
                            }
                            // Generate filename: use provided name or auto-generate from dataUrl
                            const parsed = parseDataUrl(message.dataUrl);
                            if (!parsed) break;
                            let imgFileName = message.fileName;
                            if (!imgFileName) {
                                imgFileName = `image_${Date.now()}.${parsed.ext}`;
                            }
                            const destPath = path.join(imagesDir, imgFileName);
                            fs.writeFileSync(destPath, parsed.buffer);
                            const spDir = path.dirname(message.sidePanelFilePath);
                            const relPath = path.relative(spDir, destPath).replace(/\\/g, '/');
                            const displayUri = webviewPanel.webview.asWebviewUri(vscode.Uri.file(destPath)).toString();
                            webviewPanel.webview.postMessage({
                                type: 'insertImageHtml',
                                markdownPath: relPath,
                                displayUri: displayUri,
                                dataUri: message.dataUrl,
                                sidePanelFilePath: message.sidePanelFilePath // FR: 宛先=sidepanel
                            });
                        }
                        break;
                    }

                    case 'readAndInsertImage': {
                        // ドロップされたローカルファイル画像の読み取り+挿入 (サイドパネル用: 開いている md の場所基準 images/)
                        if (message.sidePanelFilePath && message.filePath) {
                            const imagesDir = flatLayout.resolveImagesDirForMd(message.sidePanelFilePath);
                            if (!fs.existsSync(imagesDir)) {
                                fs.mkdirSync(imagesDir, { recursive: true });
                            }
                            const srcPath = message.filePath;
                            const imgFileName = path.basename(srcPath);
                            const destPath = path.join(imagesDir, imgFileName);
                            try {
                                fs.copyFileSync(srcPath, destPath);
                                const spDir = path.dirname(message.sidePanelFilePath);
                                const relPath = path.relative(spDir, destPath).replace(/\\/g, '/');
                                const displayUri = webviewPanel.webview.asWebviewUri(vscode.Uri.file(destPath)).toString();
                                webviewPanel.webview.postMessage({
                                    type: 'insertImageHtml',
                                    markdownPath: relPath,
                                    displayUri: displayUri,
                                    sidePanelFilePath: message.sidePanelFilePath // FR: 宛先=sidepanel
                                });
                            } catch (e) {
                                console.error('[Outliner] readAndInsertImage error:', e);
                            }
                        }
                        break;
                    }

                    case 'saveFileAndInsert': {
                        // ペースト/ドロップファイルの保存 (サイドパネル用: 開いている md の場所基準 files/ に保存)
                        if (message.sidePanelFilePath && message.dataUrl) {
                            const filesDir = flatLayout.resolveFilesDirForMd(message.sidePanelFilePath);
                            if (!fs.existsSync(filesDir)) {
                                fs.mkdirSync(filesDir, { recursive: true });
                            }
                            const originalName = message.fileName || `file_${Date.now()}`;
                            // Collision suffix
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
                            const base64Data = message.dataUrl.replace(/^data:[^;]+;base64,/, '');
                            const fileBytes = Buffer.from(base64Data, 'base64');
                            fs.writeFileSync(destPath, fileBytes);
                            const spDir = path.dirname(message.sidePanelFilePath);
                            const relPath = path.relative(spDir, destPath).replace(/\\/g, '/');
                            webviewPanel.webview.postMessage({
                                type: 'insertFileLink',
                                markdownPath: relPath,
                                fileName: destFileName,
                                sidePanelFilePath: message.sidePanelFilePath // FR: 宛先=sidepanel
                            });
                            // spec 20261119-1746 D4（M1）: 中身だけ届いた HTML は本体だけ。ローカル参照があれば drop ぶんまとめて 1 回知らせる
                            if (isHtmlFileName(originalName)) { queueDropWithoutPath(originalName, fileBytes); }
                        }
                        break;
                    }

                    // FR-B07 (sprint 20260804-145603): outliner page md（sidepanel）への .md D&D → subpage 登録
                    case 'saveMdAsSubpage': {
                        if (message.sidePanelFilePath && message.dataUrl) {
                            try {
                                const mdName = message.fileName || 'untitled.md';
                                const mdBody = dataUrlToUtf8(message.dataUrl);
                                const r = saveDroppedMdAsSubpage(message.sidePanelFilePath, mdBody, mdName);
                                webviewPanel.webview.postMessage({
                                    type: 'insertSubpageLink',
                                    markdownPath: r.relPath,
                                    title: r.title,
                                    sidePanelFilePath: message.sidePanelFilePath,
                                });
                                // spec 20261119-1746 D4: 中身だけ届いた md の画像・📎・subpage は運べない（あれば 1 回知らせる）
                                queueDropWithoutPath(mdName, mdBody);
                            } catch (e) {
                                console.error('[Outliner] saveMdAsSubpage error:', e);
                            }
                        }
                        break;
                    }
                    case 'readAndInsertMdAsSubpage': {
                        if (message.sidePanelFilePath && message.filePath) {
                            try {
                                // spec 20261119-1746 D3（M2）: 場所の分かる md は画像・📎・subpage も運ぶ（containment = その md のフォルダ）
                                const mdHtml: HtmlAssetOutcome[] = [];
                                const r = saveDroppedMdAsSubpageFromPath(message.sidePanelFilePath, message.filePath, {
                                    imageDir: flatLayout.resolveImagesDirForMd(message.sidePanelFilePath),
                                    fileDir: flatLayout.resolveFilesDirForMd(message.sidePanelFilePath),
                                    htmlResults: mdHtml,
                                });
                                webviewPanel.webview.postMessage({
                                    type: 'insertSubpageLink',
                                    markdownPath: r.relPath,
                                    title: r.title,
                                    sidePanelFilePath: message.sidePanelFilePath,
                                });
                                queueHtmlAssetResults(mdHtml);   // md エディタは 1 ファイル 1 message — drop ぶんまとめて 1 回
                            } catch (e) {
                                console.error('[Outliner] readAndInsertMdAsSubpage error:', e);
                            }
                        }
                        break;
                    }

                    // 2026-09-05 FR-DFI-02 / spec 20261119-1746 M3: sidepanel md へのフォルダの D&D（エクスプローラー・
                    // 場所の取れた Finder）。dir を展開して返す（webview は 1 ファイルの経路を順に呼ぶ）。editorProvider /
                    // notes と同じ展開。standalone outliner の md の EditorInstance は sidepanel だけなので sidePanelMessage で届ける
                    case 'resolveDroppedPaths': {
                        // 裁定 R37: 上限（2000 件 / 深さ 20）に当たったら黙って切り捨てず警告 1 回（Import folder と同じ文言）
                        const expandLimit: { truncated?: boolean; tooDeep?: boolean } = {};
                        const files = expandDroppedPathsToFiles(
                            Array.isArray(message.paths) ? (message.paths as unknown[]).map(String) : [],
                            undefined, undefined, expandLimit);
                        if (expandLimit.truncated || expandLimit.tooDeep) {
                            vscode.window.showWarningMessage(t('importFolderTooMany'));
                        }
                        webviewPanel.webview.postMessage({
                            type: 'sidePanelMessage',
                            data: { type: 'droppedPathsResolved', requestId: message.requestId ?? null, files, sidePanelFilePath: message.sidePanelFilePath ?? null },
                        });
                        break;
                    }

                    case 'readAndInsertFile': {
                        // ドロップされたローカルファイルの読み取り+挿入 (サイドパネル用: 開いている md の場所基準 files/)
                        if (message.sidePanelFilePath && message.filePath) {
                            const filesDir = flatLayout.resolveFilesDirForMd(message.sidePanelFilePath);
                            if (!fs.existsSync(filesDir)) {
                                fs.mkdirSync(filesDir, { recursive: true });
                            }
                            const srcPath = message.filePath;
                            const originalName = path.basename(srcPath);
                            if (isHtmlFileName(originalName)) {
                                // spec 20261119-1746 M2: HTML は参照先ごと（HTML → files/、画像 → images/。containment = HTML のフォルダ）
                                const h = copyFileEntity(srcPath,
                                    htmlDestForNote(flatLayout.resolveImagesDirForMd(message.sidePanelFilePath), filesDir), originalName);
                                if (!h) {
                                    console.error('[Outliner] readAndInsertFile error: HTML not copied:', srcPath);
                                    break;
                                }
                                webviewPanel.webview.postMessage({
                                    type: 'insertFileLink',
                                    markdownPath: path.relative(path.dirname(message.sidePanelFilePath), h.destAbs).replace(/\\/g, '/'),
                                    fileName: h.newName,
                                    sidePanelFilePath: message.sidePanelFilePath // FR: 宛先=sidepanel
                                });
                                if (h.html) { queueHtmlAssetResults([{ name: originalName, result: h.html }]); }   // drop ぶんまとめて 1 回
                                break;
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
                                fs.copyFileSync(srcPath, destPath);
                                const spDir = path.dirname(message.sidePanelFilePath);
                                const relPath = path.relative(spDir, destPath).replace(/\\/g, '/');
                                webviewPanel.webview.postMessage({
                                    type: 'insertFileLink',
                                    markdownPath: relPath,
                                    fileName: destFileName,
                                    sidePanelFilePath: message.sidePanelFilePath // FR: 宛先=sidepanel
                                });
                            } catch (e) {
                                console.error('[Outliner] readAndInsertFile error:', e);
                            }
                        }
                        break;
                    }

                    case 'setImageDir':
                        // outlinerページでは画像ディレクトリ変更不可 (要件PC-2)
                        break;

                    case 'saveOutlinerImage': {
                        // Outlinerノード用画像保存
                        if (message.nodeId && message.dataUrl) {
                            const imageDir = this.getOutlinerImageDirPath(document);
                            if (!fs.existsSync(imageDir)) {
                                fs.mkdirSync(imageDir, { recursive: true });
                            }
                            const parsed = parseDataUrl(message.dataUrl);
                            if (!parsed) break;
                            let imgFileName = message.fileName;
                            if (!imgFileName) {
                                imgFileName = `image_${Date.now()}.${parsed.ext}`;
                            }
                            const destPath = path.join(imageDir, imgFileName);
                            fs.writeFileSync(destPath, parsed.buffer);

                            const outDir = path.dirname(document.uri.fsPath);
                            const relativePath = path.relative(outDir, destPath).replace(/\\/g, '/');
                            const displayUri = webviewPanel.webview.asWebviewUri(vscode.Uri.file(destPath)).toString();

                            webviewPanel.webview.postMessage({
                                type: 'outlinerImageSaved',
                                nodeId: message.nodeId,
                                imagePath: relativePath,
                                displayUri: displayUri
                            });
                        }
                        break;
                    }

                    case 'setOutlinerImageDir': {
                        const currentImgDir = this.getOutlinerImageDirPath(document);
                        const outDir = path.dirname(document.uri.fsPath);
                        const relCurrent = path.relative(outDir, currentImgDir).replace(/\\/g, '/') || './images';
                        const input = await vscode.window.showInputBox({
                            prompt: 'Image directory path (relative to .out file or absolute)',
                            value: relCurrent
                        });
                        if (input !== undefined) {
                            webviewPanel.webview.postMessage({
                                type: 'outlinerImageDirChanged',
                                imageDir: input,
                                displayPath: input || './images',
                                source: 'file'
                            });
                        }
                        break;
                    }

                    case 'setOutlinerFileDir': {
                        const currentFileDir = this.getFileDirPath(document);
                        const outDirF = path.dirname(document.uri.fsPath);
                        const relCurrentF = path.relative(outDirF, currentFileDir).replace(/\\/g, '/') || './files';
                        const inputF = await vscode.window.showInputBox({
                            prompt: 'File directory path (relative to .out file or absolute)',
                            value: relCurrentF
                        });
                        if (inputF !== undefined) {
                            webviewPanel.webview.postMessage({
                                type: 'outlinerFileDirChanged',
                                fileDir: inputF,
                                displayPath: inputF || './files',
                                source: 'file'
                            });
                        }
                        break;
                    }

                    case 'getOutlinerImageDir': {
                        const imgDir = this.getOutlinerImageDirPath(document);
                        const outDir2 = path.dirname(document.uri.fsPath);
                        const displayPath = path.relative(outDir2, imgDir).replace(/\\/g, '/') || '.';
                        webviewPanel.webview.postMessage({
                            type: 'outlinerImageDirStatus',
                            displayPath: displayPath,
                            source: 'settings'
                        });
                        break;
                    }

                    case 'translateContent': {
                        await handleTranslateRequest(message, {
                            getConfig: (k) => vscode.workspace.getConfiguration('fractal').get(k),
                            workspaceRoot: vscode.workspace.workspaceFolders?.[0]?.uri.fsPath,
                            translate: translateText,
                            post: (m) => webviewPanel.webview.postMessage(m),
                            notifyError: (m) => vscode.window.showErrorMessage(m),
                            notifyInfo: (m) => vscode.window.showInformationMessage(m),
                        });
                        break;
                    }

                    case 'translateSelectLang': {
                        const sourcePick = await vscode.window.showQuickPick(
                            TRANSLATE_LANGUAGES.map(l => ({ label: l.label, description: l.code })),
                            { placeHolder: 'Source language' }
                        );
                        if (!sourcePick) break;
                        const targetPick = await vscode.window.showQuickPick(
                            TRANSLATE_LANGUAGES.map(l => ({ label: l.label, description: l.code })),
                            { placeHolder: 'Target language' }
                        );
                        if (!targetPick) break;
                        webviewPanel.webview.postMessage({
                            type: 'translateLangSelected',
                            sourceLang: sourcePick.description,
                            targetLang: targetPick.description
                        });
                        break;
                    }

                    case 'saveTranslateLangs': {
                        // v0.207.24: popup の select で選んだ言語を覚える（globalState。設定には書かない）
                        try {
                            await setTranslateLangs({ sourceLang: message.sourceLang, targetLang: message.targetLang });
                        } catch (err: any) {
                            console.error('[Translate] saveTranslateLangs error:', err);
                        }
                        break;
                    }

                    case 'saveTranslationToOutlinerNode': {
                        // v0.207.24: standalone outliner mode で sidepanel から翻訳結果を保存
                        try {
                            const sidePanelFilePath = message.sidePanelFilePath;
                            const translatedMarkdown = message.translatedMarkdown;
                            const h1Title = (message.h1Title || 'Untitled (translated)').toString().trim() || 'Untitled (translated)';

                            // 1. 現在の standalone outliner document の pageDir を取得
                            const pagesDir = this.getPagesDirPath(document);
                            if (!fs.existsSync(pagesDir)) fs.mkdirSync(pagesDir, { recursive: true });

                            // 2. sidepanel filePath から currentPageId を導出 (basename without ext)
                            const currentPageId = path.basename(sidePanelFilePath, path.extname(sidePanelFilePath));

                            // 3. .out JSON 読 + 該当 node 探す
                            let outData: any;
                            try {
                                outData = JSON.parse(document.getText());
                            } catch {
                                vscode.window.showErrorMessage('Outliner JSON parse 失敗');
                                webviewPanel.webview.postMessage({ type: 'translateSaveError', message: 'Outliner JSON parse 失敗' });
                                break;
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
                                const msg = `翻訳元 page (${currentPageId}) を含む outliner node が見つかりません。outliner: ${path.basename(document.uri.fsPath)}`;
                                vscode.window.showErrorMessage(msg);
                                webviewPanel.webview.postMessage({ type: 'translateSaveError', message: msg });
                                break;
                            }

                            // 4. 新 pageId + 新 MD 保存
                            const newPageId = 'p' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
                            const newPagePath = path.join(pagesDir, `${newPageId}.md`);
                            fs.writeFileSync(newPagePath, translatedMarkdown, 'utf8');

                            // 5. 新 node 追加
                            // v0.207.29: BUG FIX - OutlinerModel は `children` 配列を使う (childIds ではない)。
                            // tags / isPage / subtext / images / filePath / parentId / checked も必須 (model.js:113)
                            const newNodeId = 'n' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
                            outData.nodes[newNodeId] = {
                                id: newNodeId,
                                parentId: parentNodeId,
                                children: [],
                                text: h1Title,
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

                            // 6. document を WorkspaceEdit で更新
                            const newJson = JSON.stringify(outData, null, 2);
                            // FR-LV-06: choke point（applyEdit メソッド）を経由しない直接書き込みサイト — 対で記録
                            recordSelfWrite(document.uri.fsPath, newJson);
                            const edit = new vscode.WorkspaceEdit();
                            const fullRange = new vscode.Range(
                                document.positionAt(0),
                                document.positionAt(document.getText().length)
                            );
                            edit.replace(document.uri, fullRange, newJson);
                            await vscode.workspace.applyEdit(edit);
                            await document.save();

                            vscode.window.showInformationMessage(t('translateSaved') + `${h1Title} (${path.relative(path.dirname(document.uri.fsPath), newPagePath)})`);
                            webviewPanel.webview.postMessage({
                                type: 'translateSaveOk',
                                newNodeId,
                                newPageId,
                                h1Title,
                                pagePath: newPagePath,
                                outPath: document.uri.fsPath
                            });
                        } catch (err: any) {
                            console.error('[Translate] saveTranslationToOutlinerNode error:', err);
                            vscode.window.showErrorMessage(t('translateSaveFailed') + (err?.message || String(err)));
                            webviewPanel.webview.postMessage({ type: 'translateSaveError', message: err?.message || String(err) });
                        }
                        break;
                    }
                }
            })
        );

        // --- 外部変更検知 ---
        disposables.push(
            vscode.workspace.onDidChangeTextDocument((e) => {
                if (e.document.uri.toString() === document.uri.toString()) {
                    if (e.contentChanges.length === 0) return;
                    // 文書の直前の中身を進め、自分の編集でなければ外の変更として画面へ（handleOutDocumentChange）
                    this.handleOutDocumentChange(document, webviewPanel, extState, isApplyingOwnEdit);
                }
            })
        );
        // 保存した中身 = disk の中身（次の外の変更の 3-way の基準 — handleOutDocumentSaved）
        disposables.push(
            vscode.workspace.onDidSaveTextDocument((d) => {
                if (d.uri.toString() === document.uri.toString()) { this.handleOutDocumentSaved(extState, d.getText()); }
            })
        );

        // --- FileSystemWatcher（外部プロセスからの変更検知） ---
        const fileWatcher = vscode.workspace.createFileSystemWatcher(
            new vscode.RelativePattern(
                vscode.Uri.joinPath(document.uri, '..'),
                path.basename(document.uri.fsPath)
            )
        );
        // FR-LV-06 (sprint 20260825-055613): 照合ボディは reconcileOutExternal（seam）へ抽出。
        // 自己保存の残響（自分が直近に書いた内容の遅延イベント）は台帳照合で no-op になる。
        const fileChangeSubscription = fileWatcher.onDidChange(async (uri) => {
            if (uri.toString() === document.uri.toString()) {
                setTimeout(() => {
                    void runOutQueued(() => this.reconcileOutExternal(document, webviewPanel, (b: boolean) => { isApplyingOwnEdit = b; }, extState));
                }, 100);
            }
        });
        disposables.push(fileWatcher);
        disposables.push(fileChangeSubscription);

        // --- 設定変更 ---
        disposables.push(
            vscode.workspace.onDidChangeConfiguration((e) => {
                if (e.affectsConfiguration('fractal.language')) {
                    const langConfig = vscode.workspace.getConfiguration('fractal');
                    initLocale(langConfig.get<string>('language', 'default'), vscode.env.language);
                }
                if (e.affectsConfiguration('fractal.theme') ||
                    e.affectsConfiguration('fractal.fontSize') ||
                    e.affectsConfiguration('fractal.language') ||
                    e.affectsConfiguration('fractal.showOpenInTextEditor')) {
                    updateWebview();
                }
            })
        );

        // --- Cleanup ---
        webviewPanel.onDidDispose(() => {
            if (this.activeWebviewPanel === webviewPanel) {
                this.activeWebviewPanel = undefined;
            }
            // FR-LV-06: 台帳のメモリ解放（watcher dispose と同所）
            clearSelfWrites(document.uri.fsPath);
            sidePanel.disposeFileWatcher();
            dropStreamHost.disposeAll();
            disposables.forEach(d => d.dispose());
        });

        // Track active panel
        webviewPanel.onDidChangeViewState(() => {
            if (webviewPanel.active) {
                this.activeWebviewPanel = webviewPanel;
            }
        });
    }

    // --- Edit 適用 ---

    private async applyEdit(document: vscode.TextDocument, jsonString: string): Promise<void> {
        // FR-LV-06: 自分が document に書く内容を台帳に記録（choke point — syncData / pageDir 変更の
        // 両呼び出し元を包含。save 後の残響イベントを reconcileOutExternal が no-op にする）
        recordSelfWrite(document.uri.fsPath, jsonString);
        const edit = new vscode.WorkspaceEdit();
        edit.replace(
            document.uri,
            new vscode.Range(0, 0, document.lineCount, 0),
            jsonString
        );
        await vscode.workspace.applyEdit(edit);
    }

    /**
     * 画面の syncData を文書に当てる（spec 20261215-2351-mcp-database-gantt D6 / AC-5 — 2026-12-16 の見直し）。画面は、見た外の変更の知らせの
     * 番号（extSeq — 開いてからまだ知らせを見ていなければ無し = 開いたときの番号 state.initSeq）を付けて送る。今の番号（state.seq）より古い
     * syncData は、画面がまだ取り込んでいない外の変更（VS Code が disk から読み直した中身・照合で混ぜた中身 — AI の plugin・別の画面・同期）の
     * 前の画面から作った中身なので、文書を置き換えると外の変更を消す — 当てずに、当てなかったことを画面へ知らせる（syncDataStale）。画面は
     * その知らせを自分の編集と 3-way で混ぜた中身を、新しい番号で送り直す（outliner.js — Notes の fileChangeId の守りと同じ形。host の側で
     * 混ぜると、画面があとで同じ知らせを混ぜたときに画面の編集を 2 回重ね、本文の衝突の写しを作る）。state が無ければ今までどおり当てる。
     * 当てたら true
     */
    private async applyOutSyncData(
        document: vscode.TextDocument,
        webviewPanel: { webview: { postMessage(msg: any): Thenable<boolean> } },
        message: { content?: unknown; extSeq?: unknown },
        setApplying: (b: boolean) => void,
        state?: OutExternalState
    ): Promise<boolean> {
        if (typeof message.content !== 'string') { return false; }
        if (state) {
            const seen = (typeof message.extSeq === 'number') ? message.extSeq : state.initSeq;
            if (seen !== state.seq) {
                console.log('[Outliner] syncData REJECTED stale extSeq got=', seen, 'expected=', state.seq);
                webviewPanel.webview.postMessage({ type: 'syncDataStale', extSeq: state.seq });
                return false;
            }
        }
        setApplying(true);
        try {
            await this.applyEdit(document, message.content);
        } finally {
            setApplying(false);
        }
        return true;
    }

    /**
     * 文書が変わった（onDidChangeTextDocument — 中身が変わったとき）。直前の中身（docShadow）を進め、自分の編集でなければ外の変更（VS Code が
     * disk から読み直した中身・翻訳の保存など host が書いた中身・ほかの拡張機能）として画面へ知らせる — 基準 externalBase = 変わる前の文書・
     * 通し番号を進める（これより前の番号の syncData は当てない — applyOutSyncData）。保存していない編集の無い文書が変わった = disk の中身
     * （照合の 3-way の基準 diskBase）
     */
    private handleOutDocumentChange(
        document: vscode.TextDocument,
        webviewPanel: { webview: { postMessage(msg: any): Thenable<boolean> } },
        state: OutExternalState,
        ownEdit: boolean
    ): void {
        const prevText = state.docShadow;
        state.docShadow = document.getText();
        // 自分の編集（画面の syncData・照合で混ぜた中身）は画面に反映済み
        if (ownEdit) { return; }
        if (!document.isDirty) { state.diskBase = state.docShadow; }
        let data: unknown;
        try { data = JSON.parse(state.docShadow); } catch { return; }   // 読めない JSON は知らせない（今までどおり）
        state.seq++;
        webviewPanel.webview.postMessage({
            type: 'updateData',
            data,
            outFileKey: document.uri.fsPath,
            externalBase: prevText,
            externalContent: state.docShadow,
            extSeq: state.seq,
        });
    }

    /** 文書を保存した（onDidSaveTextDocument）: 保存した中身 = disk の中身（照合の 3-way の基準 diskBase） */
    private handleOutDocumentSaved(state: OutExternalState, text: string): void {
        state.diskBase = text;
    }

    /**
     * FR-LV-06 (sprint 20260825-055613 / ADRL-0098): .out の外部変更照合ボディ。
     * FSW onDidChange の inline クロージャから 1:1 抽出した seam（unit 検証用 — instance 状態には
     * 依存しない）。挙動差分は自己書き込み台帳の照合/記録の追加のみ:
     * - disk 内容が台帳にあれば no-op（自己保存の残響 — doc 比較より先に判定。編集中は doc が
     *   disk より先行するため、差分チェックだけだと自己保存を外部編集と誤認して巻き戻す）
     * - 適用に成功した外部内容は記録（直後に自分が save する = 残響イベントも自己書き込み扱い）
     * spec 20261215-2351-mcp-database-gantt D6 / AC-5（state あり — 本番のエディタ）:
     * - 文書が基準（state.diskBase — disk にあった中身）から進んでいる = 画面の保存していない編集がある: 外の中身で置き換えずに 3-way で混ぜる
     *   （正典 external-merge.js — Notes の NotesFileManager と同じ関数。同じノードの本文を両方が変えたら画面の文を残し、外の文は直後の兄弟に）。
     *   混ぜられない（読めない JSON）ときは今までどおり外の中身
     * - 混ぜた中身は先に disk へ（tmp + rename）書いてから保存する。VS Code は保存していない編集のある文書を disk から読み直さず、disk の方が
     *   新しいと保存を断る（document.save() は投げずに false — 知らせだけ出す）。disk を文書と同じ中身にしておくと保存が通る（VS Code は
     *   中身が同じなら書く — workbench の validateWriteFile）。2026-12-16 の見直し: 前は保存が断られたまま基準だけを混ぜた中身にしていて、
     *   次の外の書き込みで画面の編集が消えた。保存できなかったときの基準は disk に実際にある中身
     * - 文書が変わったら画面へ知らせる（基準 = 混ぜる前の文書 = 画面が最後に送った中身・通し番号を進める）
     */
    private async reconcileOutExternal(
        document: vscode.TextDocument,
        webviewPanel: { webview: { postMessage(msg: any): Thenable<boolean> } },
        setApplying: (b: boolean) => void,
        state?: OutExternalState
    ): Promise<void> {
        try {
            const fileContent = await vscode.workspace.fs.readFile(document.uri);
            const newContent = new TextDecoder().decode(fileContent);
            if (isRecentSelfWrite(document.uri.fsPath, newContent)) { if (state) { state.diskBase = newContent; } return; }
            const currentContent = document.getText();
            if (newContent === currentContent) { if (state) { state.diskBase = newContent; } return; }

            let applied = newContent;
            const base = state ? state.diskBase : undefined;
            if (base !== undefined && currentContent !== base) {
                const m = externalMerge.mergeOutJson(base, currentContent, newContent);
                if (m && typeof m.json === 'string') { applied = m.json; }
            }
            setApplying(true);
            try {
                const fullRange = new vscode.Range(
                    document.positionAt(0),
                    document.positionAt(currentContent.length)
                );
                const edit = new vscode.WorkspaceEdit();
                edit.replace(document.uri, fullRange, applied);
                await vscode.workspace.applyEdit(edit);
                // applyEdit 成功「後」に記録（throw 時に未適用内容が台帳に残ると外部編集が反映されない）
                recordSelfWrite(document.uri.fsPath, applied);
            } finally {
                setApplying(false);
            }
            // 文書の中身（VS Code が持つ形 — 行末など）。disk と違う（混ぜた）なら先に disk へ — 保存が衝突しないように
            const text = document.getText();
            let onDisk = newContent;
            if (state && text !== newContent) {
                try {
                    recordSelfWrite(document.uri.fsPath, text);
                    writeFileAtomicSync(document.uri.fsPath, text);
                    onDisk = text;
                } catch (e) {
                    console.error('[Outliner] could not write the merged .out before saving:', e);
                }
            }
            const saved = await document.save();
            if (state) { state.diskBase = saved ? document.getText() : onDisk; }

            if (!state) {
                try {
                    webviewPanel.webview.postMessage({ type: 'updateData', data: JSON.parse(applied), outFileKey: document.uri.fsPath });
                } catch { /* JSON parse error ignored */ }
                return;
            }
            // 文書が変わっていない（外の中身はもう文書にある）なら知らせることは無い（番号も進めない — 画面の送った中身はまだ新しい）
            if (text === currentContent) { return; }
            let data: unknown;
            try { data = JSON.parse(text); } catch { return; }
            state.seq++;
            webviewPanel.webview.postMessage({
                type: 'updateData',
                data,
                outFileKey: document.uri.fsPath,
                // 基準（画面が最後に送った中身 = 混ぜる前の文書）— 画面はまだ送っていない編集と 3-way で混ぜる
                externalBase: currentContent,
                externalContent: text,
                extSeq: state.seq,
            });
        } catch (error) {
            setApplying(false);
            console.error('[Outliner] Error reading file after external change:', error);
        }
    }

    // --- ページ管理 ---

    // notes-flat-storage (2026-07-07): .out ページ/画像/添付のパスは flat-layout に一元化。
    // md=basedir(=.out と同階層) 直下、images/files=共有サブフォルダ。
    // .out JSON の pageDir/imageDir/fileDir ヒントを優先、新 wins + legacy fallback。
    private readOutHints(document: vscode.TextDocument): flatLayout.OutDirHints {
        try {
            const data = JSON.parse(document.getText());
            return { pageDir: data.pageDir, imageDir: data.imageDir, fileDir: data.fileDir };
        } catch { return {}; }
    }

    private getOutlinerImageDirPath(document: vscode.TextDocument): string {
        return flatLayout.resolveImagesDir(document.uri.fsPath, undefined, this.readOutHints(document));
    }

    private getPagesDirPath(document: vscode.TextDocument): string {
        return flatLayout.resolvePagesDir(document.uri.fsPath, undefined, this.readOutHints(document));
    }

    private getFileDirPath(document: vscode.TextDocument): string {
        return flatLayout.resolveFilesDir(document.uri.fsPath, undefined, this.readOutHints(document));
    }

    private getPageFilePath(document: vscode.TextDocument, pageId: string): string {
        return flatLayout.resolvePageFilePath(document.uri.fsPath, pageId, undefined, this.readOutHints(document));
    }

    private async ensurePagesDir(document: vscode.TextDocument): Promise<void> {
        const pagesDir = this.getPagesDirPath(document);
        if (!fs.existsSync(pagesDir)) {
            fs.mkdirSync(pagesDir, { recursive: true });
        }
    }

    private async handleMakePage(
        document: vscode.TextDocument,
        webviewPanel: vscode.WebviewPanel,
        message: { nodeId: string; pageId: string; title: string }
    ): Promise<void> {
        await this.ensurePagesDir(document);

        const filePath = this.getPageFilePath(document, message.pageId);
        const title = message.title || 'Untitled';
        const initialContent = `# ${title}\n\n`;

        fs.writeFileSync(filePath, initialContent, 'utf-8');

        webviewPanel.webview.postMessage({
            type: 'pageCreated',
            nodeId: message.nodeId,
            pageId: message.pageId
        });
    }

    private async handleRemovePage(
        document: vscode.TextDocument,
        sidePanel: SidePanelManager,
        message: { nodeId: string; pageId: string }
    ): Promise<void> {
        if (!message.pageId) { return; }
        const filePath = this.getPageFilePath(document, message.pageId);
        if (!fs.existsSync(filePath)) { return; }

        // サイドパネルで開いている場合は先に閉じる
        if (sidePanel.watchedPath === filePath) {
            sidePanel.handleClose();
        }

        // .md ファイルは削除しない (オーファンとして残す)
        // → cleanup コマンドで掃除する
    }

    private async handleOpenPage(
        document: vscode.TextDocument,
        _webviewPanel: vscode.WebviewPanel,
        message: { nodeId: string; pageId: string }
    ): Promise<void> {
        const filePath = this.getPageFilePath(document, message.pageId);

        if (!fs.existsSync(filePath)) {
            vscode.window.showWarningMessage(`Page file not found: ${filePath}`);
            return;
        }

        // outlinerページとして登録 (editorProviderで制約適用のため)
        const pagesDir = this.getPagesDirPath(document);
        OutlinerProvider.outlinerPagePaths.set(filePath, pagesDir);

        // fractal エディタでサイドに開く
        const fileUri = vscode.Uri.file(filePath);
        await vscode.commands.executeCommand(
            'vscode.openWith',
            fileUri,
            'fractal.editor',
            vscode.ViewColumn.Beside
        );
    }

}
