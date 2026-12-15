import * as vscode from 'vscode';
import * as fs from 'fs';
import * as path from 'path';
import { getNonce } from './webviewContent';

interface NotesConfig {
    theme: string;
    fontSize: number;
    toolbarMode?: string;
    webviewMessages?: Record<string, string>;
    enableDebugLogging?: boolean;
    documentBaseUri?: string;
    folderName?: string;
    showTranslateButtons?: boolean;
    showOpenInTextEditor?: boolean;
    imageMaxWidth?: number;
}

interface NotesInitData {
    jsonContent: string;
    fileList: Array<{ filePath: string; title: string; id: string }>;
    currentFilePath: string | null;
    panelCollapsed: boolean;
    /** spec 20261027-1142 D6: main md の outline を開いているか（note ごと。既定は閉） */
    mdOutlineOpen?: boolean;
    structure?: any;
    panelWidth?: number;
    noteSidePanelWidth?: number;
    noteSidePanelOutlineWidth?: number;
    fileChangeId?: number;
    /** FR-NT-01: note フォルダ名 (noteTitle 未設定時の既定表示) */
    noteFolderName?: string;
    /** FR-TP-04: 初期タブ名用の現ファイル title（Outliner title / md H1・host 解決） */
    currentFileTitle?: string;
    /** FR-HP: 最近開いたファイル履歴 + パネル状態 */
    history?: Array<{ kind: string; id: string; title: string; ts: number }>;
    historyPanelHeight?: number;
    historyPanelCollapsed?: boolean;
    /** 初期ファイルが .md（ext:'md' item）の場合の本文 + baseUri。
     *  jsonContent に md を入れると JSON.parse が落ちて空 outliner になるバグの是正。 */
    initialMd?: { content: string; documentBaseUri: string } | null;
    /** spec 20261201-1713-canvas D3: 初期ファイルが .canvas の場合の中身（文字列のまま — 壊れていても canvas が「開けません」を出す） */
    initialCanvas?: { content: string; imageBaseUri: string } | null;
}

export function getNotesWebviewContent(
    webview: vscode.Webview,
    extensionUri: vscode.Uri,
    config: NotesConfig,
    initData: NotesInitData
): string {
    const nonce = getNonce();
    const msg = config.webviewMessages || {};

    // Load CSS
    // Minimal redesign foundation (sprint 20260509-185557): tokens.css / fr-base.css / fr-components.css
    // Inject BEFORE editor styles / outliner css so existing rules can reference --fr-* variables.
    const tokensCssPath = path.join(__dirname, 'webview', 'tokens.css');
    const tokensCss = fs.existsSync(tokensCssPath) ? fs.readFileSync(tokensCssPath, 'utf8') : '';
    const frBaseCssPath = path.join(__dirname, 'webview', 'fr-base.css');
    const frBaseCss = fs.existsSync(frBaseCssPath) ? fs.readFileSync(frBaseCssPath, 'utf8') : '';
    const frComponentsCssPath = path.join(__dirname, 'webview', 'fr-components.css');
    const frComponentsCss = fs.existsSync(frComponentsCssPath) ? fs.readFileSync(frComponentsCssPath, 'utf8') : '';

    const outlinerCssPath = path.join(__dirname, 'webview', 'outliner.css');
    const outlinerCss = fs.readFileSync(outlinerCssPath, 'utf8')
        .replace('__FONT_SIZE__', String(config.fontSize));

    const stylesPath = path.join(__dirname, 'webview', 'styles.css');
    const editorStyles = fs.readFileSync(stylesPath, 'utf8')
        .replace('__FONT_SIZE__', String(config.fontSize));

    // Load Notes shared CSS/HTML
    const notesBodyHtml = require(path.join(__dirname, 'shared', 'notes-body-html.js'));
    const { css: notesCss, html: notesHtml } = notesBodyHtml.generateNotesFilePanelHtml({
        collapsed: initData.panelCollapsed,
        messages: config.webviewMessages || {},
    });

    // Load Notes color palette (must load before notes-file-panel.js)
    const notesColorPaletteScript = fs.readFileSync(
        path.join(__dirname, 'shared', 'notes-color-palette.js'), 'utf8');
    // sprint 20260724-160000: インライン文字色 共有 core + ピッカー（editor.js/outliner.js より前）
    const inlineColorScript = fs.readFileSync(
        path.join(__dirname, 'shared', 'inline-color.js'), 'utf8');
    const inlineColorPickerScript = fs.readFileSync(
        path.join(__dirname, 'shared', 'inline-color-picker.js'), 'utf8');
    // FR-B06b: cmd 長押しショートカット HUD（静的リスト + 表示ロジック。editor.js/outliner.js より前）
    const shortcutListScript = fs.readFileSync(
        path.join(__dirname, 'shared', 'shortcut-list.js'), 'utf8');
    const shortcutHudScript = fs.readFileSync(
        path.join(__dirname, 'shared', 'shortcut-hud.js'), 'utf8');
    // sprint 20260802-075012: md → PDF エクスポートの webview 側清書（editor.js/outliner.js より前）
    const pdfExportScript = fs.readFileSync(
        path.join(__dirname, 'webview', 'pdf-export-webview.js'), 'utf8');
    // FR-SPM-01 (sprint 20260808-000219): sidepanel header overflow menu（editor.js/outliner.js より前に window.SidePanelOverflow を用意）
    const sidePanelOverflowScript = fs.readFileSync(
        path.join(__dirname, 'webview', 'sidepanel-overflow.js'), 'utf8');

    // Load Notes file panel JS
    const notesFilePanelScript = fs.readFileSync(
        path.join(__dirname, 'shared', 'notes-file-panel.js'), 'utf8');
    // spec 20261214-1335-sync-global-defaults（2 回目のレビュー 8b）: role="radio" の pill を ←→ で選ぶ（Fractal の設定の画面と同じもの）
    const radioPillsScript = fs.readFileSync(
        path.join(__dirname, 'shared', 'radio-pills.js'), 'utf8');

    // FR-B04 / FR-B06: In-App link (fractal://) 生成の共有純関数（window.InAppLinkUtils）。
    // notes-file-panel.js / editor.js / outliner.js が消費するため、それらより前に注入する。
    const inAppLinkUtilsScript = fs.readFileSync(
        path.join(__dirname, 'shared', 'inapp-link-utils.js'), 'utf8');

    // FR-MFIT (sprint 20260901-075849 / ADRL-0109): 右クリックメニューの viewport 収め
    // （window.__menuPlacement）。7 サイトが消費するため、それらより前に注入する。
    // 本番 inline はここ + ハーネス build-standalone-notes.js の両方に要登録
    // （片方だけだと実機 silent no-op: generator_failures 2026-08-17 / TC-MFIT-16 が番人）
    // 外から来た D&D を dragenter でも受け付ける（window.__dragEnterAccept）。VS Code の Explorer + Shift で
    // dragenter のすぐあとに drop が来るとき用。受け口の処理より前に注入する。本番 inline はここ + ハーネス build の両方に要登録
    const dragEnterAcceptScript = fs.readFileSync(
        path.join(__dirname, 'shared', 'drag-enter-accept.js'), 'utf8');
    const menuPlacementScript = fs.readFileSync(
        path.join(__dirname, 'shared', 'menu-placement.js'), 'utf8');
    // FR-MSEL-02/04 (sprint 20260901-075849 / TASK-30): 複数選択 payload の正規化を共有する
    // （window.__batchPayload）。notes-file-panel / notes-folder-view / outliner が消費するため前に注入。
    const batchPayloadScript = fs.readFileSync(
        path.join(__dirname, 'shared', 'batch-payload.js'), 'utf8');

    // FR-MLG-02 (sprint 20260818-183407): wholeWord 検索の多言語境界（window.WholeWord）。
    // notes-file-panel.js が消費するため、それより前に注入する（inapp-link-utils と同方式）。
    const wholeWordScript = fs.readFileSync(
        path.join(__dirname, 'shared', 'whole-word.js'), 'utf8');

    // FR-SEF-01 (sprint 20260822-203347): ext: クエリ構文の正典 parse（window.SearchExtFilter）。
    // notes-file-panel.js が消費するため、それより前に注入する（whole-word と同方式）。
    const searchExtFilterScript = fs.readFileSync(
        path.join(__dirname, 'shared', 'search-ext-filter.js'), 'utf8');

    // Load shared markdown link parser (used by outliner.js and editor.js)
    const linkParserScript = fs.readFileSync(
        path.join(__dirname, 'shared', 'markdown-link-parser.js'), 'utf8');

    // Load clip-source selector (paste 時のクリップボード源判定, outliner.js の前に注入)
    const clipSelectScript = fs.readFileSync(
        path.join(__dirname, 'webview', 'outliner-clip-select.js'), 'utf8');

    // Load HostBridge (shared + notes)
    const sidePanelBridgeScript = fs.readFileSync(
        path.join(__dirname, 'shared', 'sidepanel-bridge-methods.js'), 'utf8');
    const notesHostBridgeScript = fs.readFileSync(
        path.join(__dirname, 'shared', 'notes-host-bridge.js'), 'utf8');
    // FR-LR-03: md メインペイン dispatcher（externalUpdate in-place 対応）
    const notesMdDispatcherScript = fs.readFileSync(
        path.join(__dirname, 'shared', 'notes-md-dispatcher.js'), 'utf8');
    // FR-FV-05/06（sprint 20260815-075428）: file viewer（note 面 dispatcher + sidepanel ペイン + 本体）
    // QUAL-1: PDFViewer のレイアウトは pdf_viewer.css に依存 — 3 面すべてに配線（standalone は fileViewerContent）
    const pdfViewerCssPath = path.join(__dirname, '..', 'media', 'pdfjs-viewer', 'pdf_viewer.css');
    const pdfViewerCss = fs.existsSync(pdfViewerCssPath) ? fs.readFileSync(pdfViewerCssPath, 'utf8') : '';
    const fileViewerScript = fs.readFileSync(
        path.join(__dirname, 'webview', 'file-viewer.js'), 'utf8');
    const viewerDispatcherScript = fs.readFileSync(
        path.join(__dirname, 'shared', 'viewer-dispatcher.js'), 'utf8');
    const viewerSidePanelScript = fs.readFileSync(
        path.join(__dirname, 'webview', 'viewer-side-panel.js'), 'utf8');
    // spec 20261201-1713-canvas D3: キャンバス（正典 canvas-model → 描画 → 本体 → Notes の面の切替）。
    // notes-color-palette.js（下で先に読む）の後に読む。本番 inline はここ + ハーネス build-standalone-notes.js の両方に要登録
    const canvasModelScript = fs.readFileSync(path.join(__dirname, 'shared', 'canvas-model.js'), 'utf8');
    // spec 20261215-1541-mcp-canvas-write D4 / D5: キャンバスの 3-way の正典（window.CanvasMerge — 外の変更の取り込み・undo / redo。
    // external-merge.js は outlinerModelScript で先に読む）。ハーネス build-standalone-notes.js と対
    const canvasMergeScript = fs.readFileSync(path.join(__dirname, 'shared', 'canvas-merge.js'), 'utf8');
    const canvasRenderScript = fs.readFileSync(path.join(__dirname, 'webview', 'canvas-render.js'), 'utf8');
    const canvasScript = fs.readFileSync(path.join(__dirname, 'webview', 'canvas.js'), 'utf8');
    const canvasCssPath = path.join(__dirname, 'webview', 'canvas.css');
    const canvasCss = fs.existsSync(canvasCssPath) ? fs.readFileSync(canvasCssPath, 'utf8') : '';
    const notesCanvasDispatcherScript = fs.readFileSync(path.join(__dirname, 'shared', 'notes-canvas-dispatcher.js'), 'utf8');
    // FR-HP: 最近開いたファイル履歴パネル
    const notesHistoryPanelScript = fs.readFileSync(
        path.join(__dirname, 'shared', 'notes-history-panel.js'), 'utf8');
    // sprint 20260723-233506: webview 内マルチタブ Tab Manager
    const notesTabManagerScript = fs.readFileSync(
        path.join(__dirname, 'shared', 'notes-tab-manager.js'), 'utf8');
    // FR-FLV（sprint 20260817-053313）: フォルダビュー（folder link の第 4 面）。
    // 本番 inline はここ + 埋め込みリストの両方に要登録（ハーネス build-standalone-notes.js と対 —
    // 片方だけだと実機 silent no-op: generator_failures 2026-08-17 / TC-FLV-50 が番人）
    const folderViewDispatcherScript = fs.readFileSync(
        path.join(__dirname, 'shared', 'folder-view-dispatcher.js'), 'utf8');
    const notesFolderViewScript = fs.readFileSync(
        path.join(__dirname, 'shared', 'notes-folder-view.js'), 'utf8');
    // FR-FLV-29（再オープン①）: sidepanel md の 🔗 バッジ（outliner.js 非変更の独立モジュール）
    const notesFolderSidepanelBadgeScript = fs.readFileSync(
        path.join(__dirname, 'shared', 'notes-folder-sidepanel-badge.js'), 'utf8');

    // Load outliner scripts
    const outlinerCellScript = fs.readFileSync(
        path.join(__dirname, 'webview', 'outliner-cell.js'), 'utf8');
    // AC-6（spec 20261027-1700-mcp-full-ops D3）: 外部変更の 3-way マージ（window.ExternalMerge）。
    // outliner.js / editor.js が使うので outliner-model.js と一緒に先に読む（ハーネス build-standalone-notes.js と対）
    // spec 20261211-1033-db-relations-two-way: DB リンク（双方向）のつながりの正典（window.OutlineRelationsCore — host・MCP と同じ関数）も一緒に
    const outlinerModelScript = fs.readFileSync(
        path.join(__dirname, 'shared', 'external-merge.js'), 'utf8') + '\n' + fs.readFileSync(
        path.join(__dirname, 'shared', 'outline-relations-core.js'), 'utf8') + '\n' + fs.readFileSync(
        path.join(__dirname, 'webview', 'outliner-model.js'), 'utf8');
    const outlinerSearchScript = fs.readFileSync(
        path.join(__dirname, 'webview', 'outliner-search.js'), 'utf8');
    const outlinerScript = fs.readFileSync(
        path.join(__dirname, 'webview', 'outliner.js'), 'utf8');

    // Load editor scripts (for side panel EditorInstance)
    const editorUtilsScript = fs.readFileSync(
        path.join(__dirname, 'webview', 'editor-utils.js'), 'utf8');
    const editorScript = fs.readFileSync(
        path.join(__dirname, 'webview', 'editor.js'), 'utf8')
        .replace('__DEBUG_MODE__', String(config.enableDebugLogging ?? false))
        // 中身は関数で渡す（文字列で渡すと、訳の文字の $& $$ $' などを replace が置き換えの印として読む）
        .replace('__I18N__', () => JSON.stringify(msg))
        .replace('__DOCUMENT_BASE_URI__', '')
        .replace('__IS_OUTLINER_PAGE__', 'true')
        .replace('__CONTENT__', `'(unused)'`);

    // Vendor library URIs
    const vendorDir = path.join(__dirname, '..', 'vendor');
    const vendorUri = (file: string) => webview.asWebviewUri(
        vscode.Uri.file(path.join(vendorDir, file))
    );
    // v0.207.50: html-md-converter bundle で turndown + GFM + Fractal rule を統合
    const htmlMdConverterScript = fs.readFileSync(
        path.join(__dirname, 'webview', 'html-md-converter.js'), 'utf8');
    const mermaidUri = vendorUri('mermaid.min.js');
    const katexJsUri = vendorUri('katex.min.js');
    const katexCssUri = vendorUri('katex.min.css');
    // Mindmap Mode (sprint 20260701-122355): d3 layout engine + mindmap scripts/css.
    // Notes mode uses this generator (NOT outlinerWebviewContent.ts) — must inject here too
    // for 4-mode coverage (Hard MUST). See design-review #H3.
    const d3HierarchyUri = vendorUri('d3-hierarchy.min.js');
    const d3FlextreeUri = vendorUri('d3-flextree.min.js');
    const mindmapModelScript = fs.readFileSync(
        path.join(__dirname, 'webview', 'mindmap-model.js'), 'utf8');
    const mindmapLayoutScript = fs.readFileSync(
        path.join(__dirname, 'webview', 'mindmap-layout.js'), 'utf8');
    const mindmapRenderScript = fs.readFileSync(
        path.join(__dirname, 'webview', 'mindmap-render.js'), 'utf8');
    const mindmapExportScript = fs.readFileSync(
        path.join(__dirname, 'webview', 'mindmap-export.js'), 'utf8');
    const mindmapInteractionsScript = fs.readFileSync(
        path.join(__dirname, 'webview', 'mindmap-interactions.js'), 'utf8');
    const mindmapCssPath = path.join(__dirname, 'webview', 'mindmap.css');
    const mindmapCss = fs.existsSync(mindmapCssPath) ? fs.readFileSync(mindmapCssPath, 'utf8') : '';
    // データベースビューのガントチャートの欄（spec 20261210-1832 / 20261207-1301）: outliner.js より前に OutlinerGantt を用意（outlinerWebviewContent.ts と対）
    const ganttScript = fs.readFileSync(path.join(__dirname, 'webview', 'outliner-gantt.js'), 'utf8');
    const ganttCss = fs.readFileSync(path.join(__dirname, 'webview', 'outliner-gantt.css'), 'utf8');

    // Base64 encode JSON content
    const jsonToEncode = initData.jsonContent || '{"version":1,"rootIds":[],"nodes":{}}';
    const base64Content = Buffer.from(jsonToEncode, 'utf8').toString('base64');
    // 初期ファイルが .md の場合の本文（base64。空なら初期 md なし）
    const initialMdB64 = initData.initialMd
        ? Buffer.from(initData.initialMd.content, 'utf8').toString('base64') : '';
    // 初期ファイルが .canvas の場合の中身（base64。空なら初期 canvas なし）
    const initialCanvasB64 = initData.initialCanvas
        ? Buffer.from(initData.initialCanvas.content, 'utf8').toString('base64') : '';

    // Side panel HTML (shared with all editors)
    const { generateSidePanelHtml, generateEditorBodyHtml } = require(path.join(__dirname, 'shared', 'editor-body-html.js'));
    const sidePanelHtml = generateSidePanelHtml(msg);
    // ADR-008: Notes 内 .md 用メインペイン (standalone と同じ body HTML)。
    // ただし side-panel は notes-layout 側で別途出力するため、ここでは含めない
    // (DOM 内 `.side-panel` 重複を避けるため。outliner.js が
    // `document.querySelector('.side-panel')` で最初の要素を掴む仕様のため、
    // 重複すると markdown-container 内側の hidden パネルを掴んでしまう)
    // パネルを閉じたときに ≡ の右へ出す Recent の < >（パネル最上段のボタンと同じものを notes-body-html.js で作る）
    const historyNav = (variant: string) => notesBodyHtml.generateNotesHistoryNavHtml(config.webviewMessages || {}, variant);
    const markdownPaneHtml = generateEditorBodyHtml(msg, process.platform, {
        includeSidePanel: false, showOpenInNewTab: true, showNotesPanelToggle: true,
        notesHistoryNavHtml: { toolbar: historyNav('toolbar'), outline: historyNav('outline') },
    });

    return `<!DOCTYPE html>
<html lang="en" data-theme="${config.theme}" data-fr-theme="${config.theme}" data-toolbar-mode="${config.toolbarMode || 'full'}" data-show-translate-buttons="${String(config.showTranslateButtons ?? false)}" data-show-open-in-text-editor="${String(config.showOpenInTextEditor ?? true)}">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${webview.cspSource} 'unsafe-inline' https://fonts.googleapis.com; script-src 'nonce-${nonce}' ${webview.cspSource}; img-src ${webview.cspSource} https: http: data: file: blob:; font-src ${webview.cspSource} https: https://fonts.gstatic.com data: blob:; frame-src ${webview.cspSource} blob:; worker-src ${webview.cspSource} blob:; connect-src ${webview.cspSource}; form-action 'none';">
    <link rel="preconnect" href="https://fonts.googleapis.com">
    <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
    <link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Inter:wght@300;400;500;600;700&display=swap">
    <title>Fractal Notes</title>
    <style>${tokensCss}</style>
    <style>${frBaseCss}</style>
    <style>${frComponentsCss}</style>
    <style>${editorStyles}</style>
    <style>${outlinerCss}</style>
    <style>${mindmapCss}</style>
    <style>${ganttCss}</style>
    <style>${canvasCss}</style>
    <link rel="stylesheet" href="${katexCssUri}">
    <style>${notesCss}</style>
    <style>:root { --image-max-width: ${typeof (config as any).imageMaxWidth === 'number' && (config as any).imageMaxWidth >= 100 ? (config as any).imageMaxWidth : 600}px; }</style>
</head>
<body>
    <!-- 左サイドパネル S3 sync（notes 全体 sync）中の進捗 overlay -->
    <div class="outliner-s3-sync-overlay" role="status" aria-live="polite">
        <div class="outliner-s3-sync-overlay-spinner"></div>
        <p class="outliner-s3-sync-overlay-title">Syncing with S3…</p>
        <p class="outliner-s3-sync-overlay-phase">Preparing…</p>
        <p class="outliner-s3-sync-overlay-hint">Editor is locked during sync. Please wait.</p>
    </div>
    <div class="notes-layout" data-note-folder-name="${config.folderName || ''}">
        ${notesHtml}
        <div class="notes-main-wrapper">
            <!-- sprint 20260723-233506: webview 内タブ bar（tabs>=2 で表示・FR-TAB-01）。Tab Manager が描画 -->
            <div class="notes-tab-bar" id="notesTabBar" style="display:none;"></div>
            <div class="outliner-container">
                <div class="outliner-scroll-content">
                    <div class="outliner-page-title">
                        <button class="notes-panel-toggle-btn" id="notesPanelToggleBtn" title="Show file panel (Cmd+\\)">&#9776;</button>
                        ${historyNav('outliner')}
                        <input type="text" class="outliner-page-title-input" placeholder="Untitled" />
                        <div class="outliner-title-actions">
                            <button class="outliner-undo-btn" title="Undo (Cmd+Z)" disabled></button>
                            <button class="outliner-redo-btn" title="Redo (Cmd+Shift+Z)" disabled></button>
                        </div>
                    </div>
                    <div class="outliner-scope-search-indicator" style="display:none"><span class="outliner-scope-search-tag"></span></div>
                    <div class="outliner-search-bar">
                        <div class="outliner-daily-nav-area" style="display:none">
                            <button class="outliner-daily-btn" id="dailyNavToday">Today</button>
                            <button class="outliner-daily-btn outliner-daily-btn-sm" id="dailyNavPrev">&lt;</button>
                            <button class="outliner-daily-btn outliner-daily-btn-sm" id="dailyNavNext">&gt;</button>
                            <button class="outliner-daily-btn outliner-daily-btn-sm" id="dailyNavCalendar"><svg xmlns="http://www.w3.org/2000/svg" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="16" height="16" rx="2" ry="2"/><line x1="16" y1="2" x2="16" y2="6"/><line x1="8" y1="2" x2="8" y2="6"/><line x1="3" y1="10" x2="21" y2="10"/></svg></button>
                            <div class="outliner-daily-picker" id="dailyNavPicker" style="display:none">
                                <div class="outliner-daily-picker-header">
                                    <button class="outliner-daily-picker-nav" id="dailyPickerPrevMonth">&lt;</button>
                                    <span class="outliner-daily-picker-title" id="dailyPickerTitle"></span>
                                    <button class="outliner-daily-picker-nav" id="dailyPickerNextMonth">&gt;</button>
                                </div>
                                <div class="outliner-daily-picker-weekdays"><span>Su</span><span>Mo</span><span>Tu</span><span>We</span><span>Th</span><span>Fr</span><span>Sa</span></div>
                                <div class="outliner-daily-picker-grid" id="dailyPickerGrid"></div>
                            </div>
                        </div>
                        <button class="outliner-search-mode-toggle" title="Toggle search mode: Tree / Focus"></button>
                        <div class="outliner-search-input-wrapper"><input type="text" class="outliner-search-input" placeholder="${msg.outlinerSearchPlaceholder || 'Search... (e.g. #tag, keyword, is:page)'}" /><button class="outliner-search-clear-btn" style="display:none" title="${msg.outlinerClearSearch || 'Clear search'}"><svg xmlns="http://www.w3.org/2000/svg" width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg></button><div class="outliner-tag-suggest-bar" style="display:none"></div></div>
                        <button class="outliner-nav-back-btn" title="Back" disabled></button>
                        <button class="outliner-nav-forward-btn" title="Forward" disabled></button>
                        <button class="outliner-view-toggle-btn outliner-mode-pill" title="Switch mode (Outliner / Database / Mindmap)"></button>
                        <button class="outliner-task-mode-toggle-btn" title="Task Mode"></button>
                        <button class="outliner-task-filter-toggle-btn" title="Filter: Active / All"></button>
                        <button class="outliner-archive-btn" title="Archive completed tasks"></button>
                        <button class="outliner-menu-btn" title="Menu"></button>
                    </div>
                    <div class="outliner-breadcrumb"></div>
                    <div class="outliner-tree" role="tree"></div>
                </div>
                <div class="fractal-resource-footer" style="display:none" data-rrf-template="${msg.resourceAccessOutOfRangeCount || '{count} image(s) are outside the allowed folders and cannot be shown (e.g. {sample}).'}">
                    <span class="rrf-msg">${msg.resourceAccessOutOfRange || 'Some images are outside the allowed folders and cannot be shown.'}</span>
                    <button class="rrf-open-settings" data-action="openResourceRootsSettings">${msg.resourceAccessOpenSettings || 'Change allowed folders'}</button>
                </div>
            </div>
            <div class="markdown-container" style="display:none">
                ${markdownPaneHtml}
            </div>
            <!-- spec 20261201-1713-canvas D3: キャンバスの面（notes-canvas-dispatcher.js が FractalCanvas を開く） -->
            <div class="canvas-container" style="display:none"></div>
            <!-- sprint 20260724-042927 (FR-SPC-01): サイドパネルを .notes-main-wrapper 内に配置し、
                 タブ内領域（top=--notes-tab-bar-height, bottom=0）に収める。body 直下から移動。 -->
            ${sidePanelHtml}
        </div>
    </div>

    <script nonce="${nonce}">
        // sprint 20260815 TASK-13（ADRL-0067 決定4② / 不変条件7）: viewer iframe（sandbox=allow-scripts・
        // opaque origin）発の postMessage 偽装を capture-phase で一括遮断する。個別 listener への配線は
        // 「一部経路にだけ配線」の失敗クラスになるため、bootstrap 最初期（全 message listener 登録より前 —
        // capture リスナーは登録順発火のためこの位置が不変条件）に 1 本だけ置く。
        // host（extension）発 message の origin は webview 自身の origin なので誤爆しない。
        window.addEventListener('message', function (e) {
            if (e.origin === 'null') { e.stopImmediatePropagation(); }
        }, true);
        window.__webviewNonce = "${nonce}";
    </script>
    <script nonce="${nonce}">${htmlMdConverterScript}</script>
    <script src="${mermaidUri}" nonce="${nonce}"></script>
    <script src="${katexJsUri}" nonce="${nonce}"></script>
    <script src="${d3HierarchyUri}" nonce="${nonce}"></script>
    <script src="${d3FlextreeUri}" nonce="${nonce}"></script>

    <script nonce="${nonce}">
        window.__SKIP_EDITOR_AUTO_INIT__ = true;
        window.__outlinerMessages = ${JSON.stringify(config.webviewMessages || {})};
        window.__outlinerImageBaseUri = "${config.documentBaseUri || ''}";
        window.__initialFileChangeId = ${initData.fileChangeId || 0};
        window.__notesMdOutlineOpen = ${initData.mdOutlineOpen ? 'true' : 'false'};
        window.__noteSidePanelWidth = ${JSON.stringify(initData.noteSidePanelWidth ?? null)};
        window.__noteSidePanelOutlineWidth = ${JSON.stringify(initData.noteSidePanelOutlineWidth ?? null)};
    </script>
    <script nonce="${nonce}">${linkParserScript}</script>
    <script nonce="${nonce}">${sidePanelBridgeScript}</script>
    <script nonce="${nonce}">${notesHostBridgeScript}</script>
    <script nonce="${nonce}">${editorUtilsScript}</script>
    <script nonce="${nonce}">${notesColorPaletteScript}</script>
    <script nonce="${nonce}">${inlineColorScript}</script>
    <script nonce="${nonce}">${inlineColorPickerScript}</script>
    <script nonce="${nonce}">${inAppLinkUtilsScript}</script>
    <script nonce="${nonce}">${dragEnterAcceptScript}</script>
    <script nonce="${nonce}">${menuPlacementScript}</script>
    <script nonce="${nonce}">${batchPayloadScript}</script>
    <script nonce="${nonce}">${wholeWordScript}</script>
    <script nonce="${nonce}">${searchExtFilterScript}</script>
    <script nonce="${nonce}">${pdfExportScript}</script>
    <script nonce="${nonce}">${sidePanelOverflowScript}</script>
    <script nonce="${nonce}">${shortcutListScript}</script>
    <script nonce="${nonce}">${shortcutHudScript}</script>
    <script nonce="${nonce}">${editorScript}</script>
    <script nonce="${nonce}">${outlinerCellScript}</script>
    <script nonce="${nonce}">${outlinerModelScript}</script>
    <script nonce="${nonce}">${mindmapModelScript}</script>
    <script nonce="${nonce}">${mindmapLayoutScript}</script>
    <script nonce="${nonce}">${mindmapRenderScript}</script>
    <script nonce="${nonce}">${mindmapExportScript}</script>
    <script nonce="${nonce}">${mindmapInteractionsScript}</script>
    <script nonce="${nonce}">${ganttScript}</script>
    <script nonce="${nonce}">${outlinerSearchScript}</script>
    <script nonce="${nonce}">${clipSelectScript}</script>
    <script nonce="${nonce}">${outlinerScript}</script>
    <script nonce="${nonce}">${radioPillsScript}</script>
    <script nonce="${nonce}">${notesFilePanelScript}</script>
    <script nonce="${nonce}">${notesMdDispatcherScript}</script>
    <script nonce="${nonce}">${canvasModelScript}</script>
    <script nonce="${nonce}">${canvasMergeScript}</script>
    <script nonce="${nonce}">${canvasRenderScript}</script>
    <script nonce="${nonce}">${canvasScript}</script>
    <script nonce="${nonce}">${notesCanvasDispatcherScript}</script>
    <style>${pdfViewerCss}</style>
    <script nonce="${nonce}">window.__viewerConfig = {
        // 2026-10-27: html viewer の script 既定（設定 fractal.viewerHtmlAllowScripts・既定 ON）
        htmlScriptsDefault: ${vscode.workspace.getConfiguration('fractal').get<boolean>('viewerHtmlAllowScripts', true) ? 'true' : 'false'},
        pdfjsLibUri: '${webview.asWebviewUri(vscode.Uri.joinPath(extensionUri, 'media', 'pdfjs-viewer', 'pdfjs-lib.mjs'))}',
        workerUri: '${webview.asWebviewUri(vscode.Uri.joinPath(extensionUri, 'media', 'pdfjs-viewer', 'pdf.worker.min.mjs'))}',
        cMapUrl: '${webview.asWebviewUri(vscode.Uri.joinPath(extensionUri, 'media', 'pdfjs-viewer'))}/cmaps/',
        standardFontDataUrl: '${webview.asWebviewUri(vscode.Uri.joinPath(extensionUri, 'media', 'pdfjs-viewer'))}/standard_fonts/',
        // sprint 20260823-165314 / FR-FV-17（ADRL-0092）: kind 別 ESM モジュール（lazy import）
        viewerModuleUris: {
            text: '${webview.asWebviewUri(vscode.Uri.joinPath(extensionUri, 'out', 'webview', 'viewer-text.mjs'))}',
            image: '${webview.asWebviewUri(vscode.Uri.joinPath(extensionUri, 'out', 'webview', 'viewer-image.mjs'))}',
            docx: '${webview.asWebviewUri(vscode.Uri.joinPath(extensionUri, 'out', 'webview', 'viewer-docx.mjs'))}',
            xlsx: '${webview.asWebviewUri(vscode.Uri.joinPath(extensionUri, 'out', 'webview', 'viewer-xlsx.mjs'))}',
            pptx: '${webview.asWebviewUri(vscode.Uri.joinPath(extensionUri, 'out', 'webview', 'viewer-pptx.mjs'))}',
            drawio: '${webview.asWebviewUri(vscode.Uri.joinPath(extensionUri, 'out', 'webview', 'viewer-drawio.mjs'))}',
            // spec 20261119-1746 D6: html の隣の画像・CSS・フォント・script の埋め込み（openHtml が読む）
            html: '${webview.asWebviewUri(vscode.Uri.joinPath(extensionUri, 'out', 'webview', 'viewer-html.mjs'))}'
        },
        // sprint 20261009-130815 / ADRL-0135: drawio の描画ライブラリ（viewer-drawio が fetch して隔離 iframe に埋め込む）
        drawioAssetUris: {
            viewerStatic: '${webview.asWebviewUri(vscode.Uri.joinPath(extensionUri, 'media', 'drawio-viewer', 'viewer-static.min.js'))}',
            stencils: '${webview.asWebviewUri(vscode.Uri.joinPath(extensionUri, 'media', 'drawio-viewer', 'stencils.min.js'))}'
        }
    };${fileViewerScript}</script>
    <script nonce="${nonce}">${viewerDispatcherScript}</script>
    <script nonce="${nonce}">${folderViewDispatcherScript}</script>
    <script nonce="${nonce}">${notesFolderViewScript}</script>
    <script nonce="${nonce}">${notesFolderSidepanelBadgeScript}</script>
    <script nonce="${nonce}">${viewerSidePanelScript}</script>
    <script nonce="${nonce}">${notesHistoryPanelScript}</script>
    <script nonce="${nonce}">${notesTabManagerScript}</script>
    <script nonce="${nonce}">
        try {
            var initialData = JSON.parse(decodeURIComponent(escape(atob('${base64Content}'))));
            Outliner.init(initialData, ${JSON.stringify(initData.currentFilePath)});
        } catch(e) {
            console.error('[Notes] Failed to initialize outliner:', e);
            Outliner.init({ version: 1, rootIds: [], nodes: {} }, ${JSON.stringify(initData.currentFilePath)});
        }
        // Initialize notes file panel
        notesFilePanel.init(
            window.notesHostBridge,
            ${JSON.stringify(initData.fileList)},
            ${JSON.stringify(initData.currentFilePath)},
            ${JSON.stringify(initData.structure || null)},
            ${JSON.stringify(initData.panelWidth || null)},
            ${JSON.stringify(initData.noteFolderName || '')}
        );

        // ─── ADR-008: Notes 内 .md ファイル用のメインペイン dispatcher ───
        // 実装は shared/notes-md-dispatcher.js（FR-LR-03: externalUpdate は in-place 更新）。
        window.__notesMdDispatcher = window.__initNotesMdDispatcher({
            outlinerContainer: document.querySelector('.outliner-container'),
            markdownContainer: document.querySelector('.markdown-container'),
            bridge: window.notesMarkdownHostBridge,
        });

        // ─── spec 20261201-1713-canvas D3: キャンバスの面（kind 'canvas'） ───
        window.__notesCanvasDispatcher = window.__initNotesCanvasDispatcher({
            bridge: window.notesHostBridge,
        });
        var __initialCanvasB64 = '${initialCanvasB64}';
        if (__initialCanvasB64) {
            try {
                window.__notesCanvasDispatcher.showCanvas({
                    content: decodeURIComponent(escape(atob(__initialCanvasB64))),
                    filePath: ${JSON.stringify(initData.currentFilePath)},
                    imageBaseUri: ${JSON.stringify(initData.initialCanvas ? initData.initialCanvas.imageBaseUri : '')},
                });
            } catch(e) { console.error('[Notes] initial canvas load failed:', e); }
        }

        // 初期ファイルが .md（ツリー先頭が md item）→ outliner でなく md ペインで開く
        var __initialMdB64 = '${initialMdB64}';
        if (__initialMdB64) {
            try {
                var __mdText = decodeURIComponent(escape(atob(__initialMdB64)));
                window.__notesMdDispatcher.loadMarkdown(
                    __mdText,
                    ${JSON.stringify(initData.currentFilePath)},
                    ${JSON.stringify(initData.initialMd ? initData.initialMd.documentBaseUri : '')}
                );
            } catch(e) { console.error('[Notes] initial md load failed:', e); }
        }

        // ─── sprint 20260723-233506: webview 内マルチタブ Tab Manager（FR-TAB-*） ───
        (function() {
            function activeKind() {
                if (window.__notesCanvasDispatcher && window.__notesCanvasDispatcher.isCanvasShown()) return 'canvas';
                var oc = document.querySelector('.outliner-container');
                return (oc && oc.style.display !== 'none') ? 'out' : 'md';
            }
            window.__notesTabManager = window.__initNotesTabManager({
                tabBarEl: document.getElementById('notesTabBar'),
                getActiveMainScrollEl: function() {
                    var k = activeKind();
                    if (k === 'canvas') return null;   // canvas の表示位置は canvas が持つ（D1）
                    // .out: outliner が今のスクロールの持ち主を返す（ガントチャートの欄を出している間は表 — spec 20261210-1832）
                    return k === 'out'
                        ? ((window.Outliner && window.Outliner.getMainScrollEl && window.Outliner.getMainScrollEl())
                            || document.querySelector('.outliner-scroll-content'))
                        : document.querySelector('.markdown-container .editor-wrapper');
                },
                bridge: {
                    // opts.noHistory = Recent の Back / Forward（spec 20261027-1142 D3）
                    openFile: function(fp, opts) { window.notesHostBridge.openFile(fp, null, null, opts); },
                    flushActive: function() { if (window.notesHostBridge.flushActive) window.notesHostBridge.flushActive(); },
                    restoreSidePanel: function(fp) { window.notesHostBridge.restoreSidePanel(fp); },
                    closeSidePanel: function() { if (window.notesHostBridge.closeSidePanelForTab) window.notesHostBridge.closeSidePanelForTab(); },
                    openInVscodeTab: function(fp) { if (window.notesHostBridge.openInVscodeTab) window.notesHostBridge.openInVscodeTab(fp); },
                },
                // ★ flush 二段（NFR-TAB-03）: webview 側の debounce 未送信を destroy 前に即送信
                flushActiveWebview: function() {
                    if (activeKind() === 'canvas') {
                        window.__notesCanvasDispatcher.flushSave();
                    } else if (activeKind() === 'out') {
                        if (window.Outliner && window.Outliner.flushSync) window.Outliner.flushSync();
                    } else {
                        var inst = window.__notesMdDispatcher && window.__notesMdDispatcher.getMdInstance
                            ? window.__notesMdDispatcher.getMdInstance() : null;
                        if (inst && typeof inst.flushPendingSync === 'function') inst.flushPendingSync();
                    }
                },
                captureOutlinerView: function() {
                    return (window.Outliner && window.Outliner.captureView) ? window.Outliner.captureView() : null;
                },
                applyOutlinerView: function(v) {
                    if (window.Outliner && window.Outliner.applyView) window.Outliner.applyView(v);
                },
                captureSidePanel: function() {
                    return (window.Outliner && window.Outliner.captureSidePanelState)
                        ? window.Outliner.captureSidePanelState() : { open: false, filePath: null, scrollTop: 0 };
                },
                getSidePanelScrollEl: function() { return document.querySelector('.side-panel .editor-wrapper'); },
                closeSidePanelInWebview: function() {
                    if (window.Outliner && window.Outliner.closeSidePanelForTab) window.Outliner.closeSidePanelForTab();
                },
            });
            // 初期タブ（開いているファイル）を登録（FR-TP-04: title は host 解決の currentFileTitle）。
            // kind は初期ファイルが md なら 'md'（ツリー先頭 md item の初期表示バグ是正）
            window.__notesTabManager.initFirstTab(${JSON.stringify(initData.currentFilePath)}, ${initData.initialCanvas ? "'canvas'" : `${initData.initialMd ? "'md'" : "'out'"}`}, ${JSON.stringify(initData.currentFileTitle || '')} || undefined);
            // host からの「webview 内タブで開く」指示（open new tab 置換・リンク cmd+click・FR-TAB-02）
            window.addEventListener('message', function(e) {
                var m = e.data;
                if (!m || !window.__notesTabManager) return;
                if (m.type === 'openInWebviewTab' && m.filePath) {
                    // FR-FTB-02: kind='file' のタブは title と extra（{viewerKind, viewerFileUri}）を伴う。
                    // 旧 message 形（md/.out）は両方 undefined なので openInNewTab(filePath, kind) と等価。
                    window.__notesTabManager.openInNewTab(m.filePath, m.kind || 'md', m.title || undefined, m.extra || undefined);
                }
                // TASK-12（バグ修正）: メインペインの実ファイル切替（左ファイルパネル click / 検索ジャンプ等
                //   → notesOpenFile → updateData）をアクティブタブの filePath に同期。fileChangeId!==undefined
                //   は「実ファイル切替」（外部 in-place update を除外）。これが無いと tab.filePath が stale になり
                //   タブ再アクティブ化で「1つ前のページ」に戻る。
                //   FR-TP-04: m.title（host 解決の Outliner title / md H1）を渡し tab 名を実 title に。
                if (m.type === 'updateData' && m.fileChangeId !== undefined) {
                    var fp = (m.kind === 'md' || m.kind === 'canvas') ? m.filePath : m.outFileKey;
                    if (fp) window.__notesTabManager.syncActiveFile(fp, m.kind === 'md' ? 'md' : (m.kind === 'canvas' ? 'canvas' : 'out'), m.title || undefined);
                }
            });
        })();

        // ─── FR-HP: 最近開いたファイル履歴パネル ───
        window.__notesHistoryPanel = window.__initNotesHistoryPanel({
            panelEl: document.getElementById('sidePanelHistory'),
            listEl: document.getElementById('sidePanelHistoryList'),
            toggleEl: document.getElementById('sidePanelHistoryToggle'),
            resizeHandleEl: document.getElementById('sidePanelHistoryResizeHandle'),
            // spec 20261027-1142-recent-history-nav D3: Notes パネル最上段の右端の Back / Forward
            backEl: document.getElementById('notesHistoryBack'),
            forwardEl: document.getElementById('notesHistoryForward'),
            bridge: {
                // FR-TAB-07: Recent クリックは新タブを増やさず現アクティブタブで開く（openInActiveTab 経由）。
                // opts.noHistory = Back / Forward（host は記録しない — D3）
                openFile: function(id, opts) {
                    if (window.__notesTabManager && typeof window.__notesTabManager.openInActiveTab === 'function') {
                        var kind = /\\.out$/i.test(id) ? 'out' : (/\\.canvas$/i.test(id) ? 'canvas' : 'md');
                        window.__notesTabManager.openInActiveTab(id, kind, opts);
                    } else {
                        window.notesHostBridge.openFile(id, null, null, opts);
                    }
                },
                saveHistoryPanelCollapsed: function(c) { window.notesHostBridge.saveHistoryPanelCollapsed(c); },
                saveHistoryPanelHeight: function(h) { window.notesHostBridge.saveHistoryPanelHeight(h); },
                // FR-RCT-02/03（TASK-13）: kind='file' entry の click（手書き subset のため個別追加が必要 —
                // generator_failures 2026-08-09 の SidePanelHostBridge クラスと同じ追加漏れが起きていた）
                historyOpenFile: function(absPath, opts) { window.notesHostBridge.historyOpenFile(absPath, opts); },
                // D4: Back / Forward で pane='side' の entry を sidepanel に開き直す（記録しない）
                historyOpenInSidePanel: function(absPath) { window.notesHostBridge.historyOpenInSidePanel(absPath); },
            },
            initialHistory: ${JSON.stringify(initData.history || [])},
            initialHeight: ${JSON.stringify(initData.historyPanelHeight ?? null)},
            initialCollapsed: ${JSON.stringify(initData.historyPanelCollapsed ?? false)},
        });
        // structure 更新（notesFileListChanged）で history 再描画
        window.addEventListener('message', function(e) {
            var m = e.data;
            if (m && m.type === 'notesFileListChanged' && m.structure && window.__notesHistoryPanel) {
                window.__notesHistoryPanel.render(m.structure.history || []);
            }
            // FR-TP-04（即時反映）: Outliner title / md H1 変更で notesFileListChanged が broadcast される。
            //   アクティブタブの filePath に対応する title を structure.items から再解決して tab 名を更新。
            if (m && m.type === 'notesFileListChanged' && m.structure && window.__notesTabManager
                && typeof window.__notesTabManager.updateActiveTabTitle === 'function') {
                try {
                    var tabs = window.__notesTabManager.getTabs();
                    var activeId = window.__notesTabManager.getActiveId();
                    var active = tabs.filter(function(t) { return t.id === activeId; })[0];
                    if (active && active.filePath) {
                        var id = active.filePath.replace(/^.*[\\/\\\\]/, '').replace(/\\.(md|out|canvas)$/i, '');
                        var item = m.structure.items && m.structure.items[id];
                        if (item && item.title) {
                            window.__notesTabManager.updateActiveTabTitle(item.title);
                        } else {
                            // FR-TP-04（再オープン③）: tree 外 md（open-new-tab の page md 等）は items に無い。
                            //   fresh history（getHistoryWithFreshTitles が tree 外 md も H1 解決済み）から
                            //   絶対パス一致の note-md エントリの title を fallback に使う（tab 名 即反映）。
                            var norm = function(p) { return String(p).replace(/\\\\/g, '/'); };
                            var hist = (m.structure.history || []);
                            for (var hi = 0; hi < hist.length; hi++) {
                                var he = hist[hi];
                                if (he && he.kind === 'note-md' && norm(he.id) === norm(active.filePath) && he.title) {
                                    window.__notesTabManager.updateActiveTabTitle(he.title);
                                    break;
                                }
                            }
                        }
                    }
                } catch (err) { /* ignore */ }
            }
        });
    </script>
</body>
</html>`;
}
