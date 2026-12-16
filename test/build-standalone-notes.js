/**
 * Notes スタンドアロンテスト用HTMLを生成するビルドスクリプト
 *
 * 使用方法:
 *   node test/build-standalone-notes.js
 *
 * outliner.js + notes-file-panel.js を読み込んで
 * test/html/standalone-notes.html に出力
 */

const fs = require('fs');
const path = require('path');

// --- ソースファイルパス ---
const editorJsPath = path.join(__dirname, '../src/webview/editor.js');
const editorUtilsJsPath = path.join(__dirname, '../src/webview/editor-utils.js');
const outlinerJsPath = path.join(__dirname, '../src/webview/outliner.js');
const outlinerCellJsPath = path.join(__dirname, '../src/webview/outliner-cell.js');
const outlinerModelJsPath = path.join(__dirname, '../src/webview/outliner-model.js');
const outlinerSearchJsPath = path.join(__dirname, '../src/webview/outliner-search.js');
const outlinerCssPath = path.join(__dirname, '../src/webview/outliner.css');
const stylesPath = path.join(__dirname, '../src/webview/styles.css');
// sprint 20260509-185557-minimal-settings-foundation: tokens / fr-base / fr-components
const tokensCssPath = path.join(__dirname, '../src/webview/tokens.css');
const frBaseCssPath = path.join(__dirname, '../src/webview/fr-base.css');
const frComponentsCssPath = path.join(__dirname, '../src/webview/fr-components.css');
const sidePanelBridgePath = path.join(__dirname, '../src/shared/sidepanel-bridge-methods.js');
const linkParserPath = path.join(__dirname, '../src/shared/markdown-link-parser.js');
const clipSelectPath = path.join(__dirname, '../src/webview/outliner-clip-select.js');
const editorBodyHtmlPath = path.join(__dirname, '../src/shared/editor-body-html.js');
const notesBodyHtmlPath = path.join(__dirname, '../src/shared/notes-body-html.js');
const notesFilePanelJsPath = path.join(__dirname, '../src/shared/notes-file-panel.js');
const notesColorPaletteJsPath = path.join(__dirname, '../src/shared/notes-color-palette.js');
const outputPath = path.join(__dirname, 'html/standalone-notes.html');

// vendor/ → test/html/vendor/ にコピー（テストサーバー用）
const vendorSrc = path.join(__dirname, '../vendor');
const vendorDest = path.join(__dirname, 'html/vendor');
if (fs.existsSync(vendorSrc)) {
    fs.mkdirSync(vendorDest, { recursive: true });
    for (const file of fs.readdirSync(vendorSrc)) {
        const srcPath = path.join(vendorSrc, file);
        if (fs.statSync(srcPath).isDirectory()) {
            const destDir = path.join(vendorDest, file);
            fs.mkdirSync(destDir, { recursive: true });
            for (const f of fs.readdirSync(srcPath)) {
                fs.copyFileSync(path.join(srcPath, f), path.join(destDir, f));
            }
        } else {
            fs.copyFileSync(srcPath, path.join(vendorDest, file));
        }
    }
}

// --- CSS読み込み ---
const stylesContent = fs.readFileSync(stylesPath, 'utf-8')
    .replace('__FONT_SIZE__', '14');
const outlinerCss = fs.readFileSync(outlinerCssPath, 'utf-8')
    .replace('__FONT_SIZE__', '14');
// ガントチャートの欄（spec 20261210-1832 / 20261207-1301）: 本番 notesWebviewContent.ts と同じく outliner.js より前に読む
const ganttCss = fs.readFileSync(path.join(__dirname, '../src/webview/outliner-gantt.css'), 'utf-8');
const ganttScript = fs.readFileSync(path.join(__dirname, '../src/webview/outliner-gantt.js'), 'utf-8');
// マインドマップ（本番 notesWebviewContent.ts と同じく outliner-model の後・gantt の前に読む — spec 20261211-0047-canvas-sidepanel-open の
// Notes のマインドマップの Cmd+/ を本物の host まで通すため）
const mindmapScripts = ['mindmap-model', 'mindmap-layout', 'mindmap-render', 'mindmap-export', 'mindmap-interactions']
    .map((n) => fs.readFileSync(path.join(__dirname, '../src/webview/' + n + '.js'), 'utf-8')).join('\n;\n');
const mindmapCss = fs.readFileSync(path.join(__dirname, '../src/webview/mindmap.css'), 'utf-8');
const tokensCss = fs.existsSync(tokensCssPath) ? fs.readFileSync(tokensCssPath, 'utf-8') : '';
const frBaseCss = fs.existsSync(frBaseCssPath) ? fs.readFileSync(frBaseCssPath, 'utf-8') : '';
const frComponentsCss = fs.existsSync(frComponentsCssPath) ? fs.readFileSync(frComponentsCssPath, 'utf-8') : '';

// Notes左パネルCSS+HTML
const notesBodyHtml = require(notesBodyHtmlPath);
const { css: notesCss, html: notesHtml } = notesBodyHtml.generateNotesFilePanelHtml({
    collapsed: false,
    messages: {},
});

// --- スクリプト読み込み ---
const editorUtilsScript = fs.readFileSync(editorUtilsJsPath, 'utf-8');
// harness gap fix (sprint 20260727-102631): production (webviewContent.ts:121-124) と同じく
// html-md-converter bundle (turndown + GFM + Fractal rule) を inline。旧 vendor/turndown*.js は
// bundle に含まれる (かつ test/html/vendor に実体が無く 404 だった) ため script src を置換。
const htmlMdConverterScript = fs.readFileSync(path.join(__dirname, '../src/webview/html-md-converter.js'), 'utf-8');

let editorScript = fs.readFileSync(editorJsPath, 'utf-8');
editorScript = editorScript
    .replace('__DEBUG_MODE__', 'false')
    .replace('__I18N__', '{}')
    .replace('__DOCUMENT_BASE_URI__', '')
    .replace('__IS_OUTLINER_PAGE__', 'true')
    .replace('__CONTENT__', `'(unused)'`);

const sidePanelBridgeScript = fs.readFileSync(sidePanelBridgePath, 'utf-8');
const linkParserScript = fs.readFileSync(linkParserPath, 'utf-8');
const clipSelectScript = fs.readFileSync(clipSelectPath, 'utf-8');
const outlinerCellScript = fs.readFileSync(outlinerCellJsPath, 'utf-8');
// AC-6: 外部変更の 3-way マージ（window.ExternalMerge）。本番 notesWebviewContent.ts と同じく outliner-model の前に注入
// spec 20261211-1033-db-relations-two-way: DB リンクのつながりの正典（window.OutlineRelationsCore）も本番と同じく outliner-model の前に
const outlinerModelScript = fs.readFileSync(path.join(__dirname, '../src/shared/external-merge.js'), 'utf-8')
    + '\n' + fs.readFileSync(path.join(__dirname, '../src/shared/outline-relations-core.js'), 'utf-8')
    + '\n' + fs.readFileSync(outlinerModelJsPath, 'utf-8');
const outlinerSearchScript = fs.readFileSync(outlinerSearchJsPath, 'utf-8');
const outlinerScript = fs.readFileSync(outlinerJsPath, 'utf-8');
const notesColorPaletteScript = fs.readFileSync(notesColorPaletteJsPath, 'utf-8');
// sprint 20260724-160000: インライン文字色 共有 core + ピッカー
const inlineColorScript = fs.readFileSync(path.join(__dirname, '../src/shared/inline-color.js'), 'utf-8');
const inlineColorPickerScript = fs.readFileSync(path.join(__dirname, '../src/shared/inline-color-picker.js'), 'utf-8');
// FR-B04 / FR-B06: In-App link 生成の共有純関数（window.InAppLinkUtils）。notes-file-panel / editor / outliner が消費するため前に注入。
const inAppLinkUtilsScript = fs.readFileSync(path.join(__dirname, '../src/shared/inapp-link-utils.js'), 'utf-8');
// FR-MLG-02 (sprint 20260818-183407): wholeWord 多言語境界（window.WholeWord）。notes-file-panel より前に注入。
// FR-MFIT (sprint 20260901-075849 / ADRL-0109): menu-placement を本番 inline と対で登録する
// （4 点登録: 本番 notesWebviewContent.ts / 本番 outlinerWebviewContent.ts / 本ハーネス /
//  build-standalone-outliner.js。片方だけだと面単位で silent no-op）
// 外から来た D&D を dragenter でも受け付ける（src/shared/drag-enter-accept.js）。本番 inline と対で登録する
const dragEnterAcceptScript = fs.readFileSync(path.join(__dirname, '../src/shared/drag-enter-accept.js'), 'utf-8');
const menuPlacementScript = fs.readFileSync(path.join(__dirname, '../src/shared/menu-placement.js'), 'utf-8');
// FR-MSEL-02/04 (TASK-30): 複数選択 payload の正規化（本番 inline と対で 6 点登録）
const batchPayloadScript = fs.readFileSync(path.join(__dirname, '../src/shared/batch-payload.js'), 'utf-8');
const wholeWordScript = fs.readFileSync(path.join(__dirname, '../src/shared/whole-word.js'), 'utf-8');
// FR-SEF-01 (sprint 20260822-203347): ext: クエリ構文の正典（window.SearchExtFilter）。notes-file-panel より前に注入。
const searchExtFilterScript = fs.readFileSync(path.join(__dirname, '../src/shared/search-ext-filter.js'), 'utf-8');
// FR-B06b: cmd 長押しショートカット HUD（静的リスト + 表示ロジック。editor.js/outliner.js より前）
const shortcutListScript = fs.readFileSync(path.join(__dirname, '../src/shared/shortcut-list.js'), 'utf-8');
const shortcutHudScript = fs.readFileSync(path.join(__dirname, '../src/shared/shortcut-hud.js'), 'utf-8');
const notesFilePanelScript = fs.readFileSync(notesFilePanelJsPath, 'utf-8');
// spec 20261214-1335-sync-global-defaults（2 回目のレビュー 8b）: role="radio" の pill を ←→ で選ぶ（本番の notesWebviewContent.ts も notes-file-panel の前に入れる）
const radioPillsScript = fs.readFileSync(path.join(__dirname, '../src/shared/radio-pills.js'), 'utf-8');
// FR-LR-03: md メインペイン dispatcher（externalUpdate in-place）。本番 notesWebviewContent と同じ実体を inline
// （standalone build は body/script をハードコードするため src 変更だけでは反映されない — designer_failures 2026-07-12）
const notesMdDispatcherScript = fs.readFileSync(path.join(__dirname, '../src/shared/notes-md-dispatcher.js'), 'utf-8');
const fileViewerScript2 = fs.readFileSync(path.join(__dirname, '../src/webview/file-viewer.js'), 'utf-8');
const viewerDispatcherScript = fs.readFileSync(path.join(__dirname, '../src/shared/viewer-dispatcher.js'), 'utf-8');
// FR-FLV (sprint 20260817-053313): folder link のフォルダビュー（dispatcher + 本体）。
// standalone build は body/script をハードコードするため src 変更だけでは反映されない — 明示 inline 必須
const folderViewDispatcherScript = fs.readFileSync(path.join(__dirname, '../src/shared/folder-view-dispatcher.js'), 'utf-8');
const notesFolderViewScript = fs.readFileSync(path.join(__dirname, '../src/shared/notes-folder-view.js'), 'utf-8');
const notesFolderSidepanelBadgeScript = fs.readFileSync(path.join(__dirname, '../src/shared/notes-folder-sidepanel-badge.js'), 'utf8');
// FR-SPM-01 (sprint 20260808-000219): sidepanel overflow menu
const sidePanelOverflowScript = fs.readFileSync(path.join(__dirname, '../src/webview/sidepanel-overflow.js'), 'utf-8');
// FR-HP: 最近開いたファイル履歴パネル（本番 notesWebviewContent と同じ実体を inline）
const notesHistoryPanelScript = fs.readFileSync(path.join(__dirname, '../src/shared/notes-history-panel.js'), 'utf-8');
// sprint 20260723-233506: webview 内マルチタブ Tab Manager（本番 notesWebviewContent と同じ実体を inline）
const notesTabManagerScript = fs.readFileSync(path.join(__dirname, '../src/shared/notes-tab-manager.js'), 'utf-8');
// spec 20261201-1713-canvas D3: キャンバスの面（正典 canvas-model → 描画 → 本体 → Notes の面の切替）。
// 本番 notesWebviewContent.ts と同じ実体・同じ順で inline（standalone build は src 変更だけでは反映されない）
const canvasModelScript = fs.readFileSync(path.join(__dirname, '../src/shared/canvas-model.js'), 'utf-8');
// spec 20261215-1541-mcp-canvas-write D4 / D5: キャンバスの 3-way の正典（window.CanvasMerge — 外の変更の取り込み・undo / redo。
// external-merge.js は上の outlinerModelScript で先に読む）
const canvasMergeScript = fs.readFileSync(path.join(__dirname, '../src/shared/canvas-merge.js'), 'utf-8');
const canvasRenderScript = fs.readFileSync(path.join(__dirname, '../src/webview/canvas-render.js'), 'utf-8');
const canvasScript = fs.readFileSync(path.join(__dirname, '../src/webview/canvas.js'), 'utf-8');
const canvasCss = fs.readFileSync(path.join(__dirname, '../src/webview/canvas.css'), 'utf-8');
const notesCanvasDispatcherScript = fs.readFileSync(path.join(__dirname, '../src/shared/notes-canvas-dispatcher.js'), 'utf-8');

// サイドパネルHTML生成
const { generateSidePanelHtml, generateEditorBodyHtml } = require(editorBodyHtmlPath);
const sidePanelHtml = generateSidePanelHtml({});
// TC-RR-46: notes md ペイン（EditorInstance を構築して editor.js の click listener を document に登録させ、
// cross-script 二重発火の load-bearing 条件を成立させるため）。production notesWebviewContent と同じ markdownPaneHtml。
// 本番（notesWebviewContent.ts）と同じく、パネルを閉じたときの ≡ と Recent の < > を md の toolbar / Outline ヘッダに入れる
const markdownPaneHtml = generateEditorBodyHtml({}, process.platform, {
    includeSidePanel: false, showNotesPanelToggle: true,
    notesHistoryNavHtml: { toolbar: notesBodyHtml.generateNotesHistoryNavHtml({}, 'toolbar'), outline: notesBodyHtml.generateNotesHistoryNavHtml({}, 'outline') },
});

// --- テスト用 HostBridge モック (notes-host-bridge.js 相当) ---
const testNotesHostBridge = `
(function() {
    window.__testApi = {
        messages: [],
        ready: false,
        lastSyncData: null,
        notesMessages: []
    };

    var currentFileChangeId = 0;

    // spec 20261208-1235-canvas-as-attachment D10: 本番 notes-host-bridge.js と同じく、md の中のキャンバスの絵の返事・キャンバスの
    // ファイルの変化を editor.js の絵の口（__mdCanvasHub.receive）へ渡す（editor.js は message の listener を持たない）
    window.addEventListener('message', function(e) {
        var m = e.data;
        if (!m || (m.type !== 'canvasPreviewData' && m.type !== 'canvasFileChanged')) { return; }
        if (window.__mdCanvasHub && typeof window.__mdCanvasHub.receive === 'function') { window.__mdCanvasHub.receive(m); }
    });

    // spec 20261207-0012: host の notesSearchStart / Partial / End を本番 notes-host-bridge.js と同じく window の message で受ける。
    // このハーネスは init が 2 回走る（読み込み時 + テストの initNotesPanel）ので、受け口は 1 つにして最後に登録された handler を呼ぶ
    var searchHandlers = {};
    window.addEventListener('message', function(e) {
        var d = e.data;
        if (!d) { return; }
        if (d.type === 'notesSearchStart' && searchHandlers.start) { searchHandlers.start(d.searchId, d.query); }
        else if (d.type === 'notesSearchPartial' && searchHandlers.partial) { searchHandlers.partial(d.searchId, d.result); }
        else if (d.type === 'notesSearchEnd' && searchHandlers.end) { searchHandlers.end(d.searchId); }
    });

    var postFn = function(msg) { window.__testApi.messages.push(msg); };

    // 共通メソッド
    var shared = window.__createSidePanelBridgeMethods(postFn);

    // outliner.js 用ブリッジ
    window.outlinerHostBridge = Object.assign(shared, {
        // W3: md リンクの複数ドラッグ → md editor（本番 notes-host-bridge.js の両ブロックのミラー。
        // notesMarkdownHostBridge はこのブリッジを Object.assign で引き継ぐ）
        attachMdLinksToMdBatch: function(payload, sidePanelFilePath) {
            window.__testApi.notesMessages.push({ type: 'attachMdLinksToMdBatch', payload: payload, sidePanelFilePath: sidePanelFilePath || null });
        },
        // FR-TF-19 / W8: outliner の page / file アイコンの単一 drag → md editor（本番 notes-host-bridge.js のミラー。
        // 複数選択との経路の分かれ目をテストで観測するため）
        attachOutNodeFileToMd: function(payload, sidePanelFilePath) {
            if (window.Outliner && window.Outliner.flushSync) { window.Outliner.flushSync(); }   // CAA-AC-4 flush（本番 notes-host-bridge.js と同じ）
            window.__testApi.notesMessages.push({ type: 'attachOutNodeFileToMd', payload: payload, sidePanelFilePath: sidePanelFilePath || null });
        },
        importOutPageNodeToMd: function(payload, sidePanelFilePath) {
            if (window.Outliner && window.Outliner.flushSync) { window.Outliner.flushSync(); }   // CAA-AC-4 flush（本番 notes-host-bridge.js と同じ）
            window.__testApi.notesMessages.push({ type: 'importOutPageNodeToMd', payload: payload, sidePanelFilePath: sidePanelFilePath || null });
        },
        // W8: outliner の複数選択 / bullet → md editor（本番 notes-host-bridge.js の両ブロックのミラー）
        attachOutNodeAssetsToMd: function(payload, sidePanelFilePath) {
            if (window.Outliner && window.Outliner.flushSync) { window.Outliner.flushSync(); }   // CAA-AC-4 flush（本番 notes-host-bridge.js と同じ）
            window.__testApi.notesMessages.push({ type: 'attachOutNodeAssetsToMd', payload: payload, sidePanelFilePath: sidePanelFilePath || null });
        },
        // TASK-17: ツリー md → sidepanel md D&D（SidePanelHostBridge の _mainHost = このブリッジ）
        linkMdAsSubpageForSidePanel: function(filePath, mdFileId, sidePanelFilePath) {
            window.__testApi.notesMessages.push({ type: 'linkMdAsSubpage', filePath: filePath, mdFileId: mdFileId, sidePanelFilePath: sidePanelFilePath });
        },
        // CAA-AC-4 flush（本番 notes-host-bridge.js と同じ）: 翻訳の保存は送る前に未送信の outliner の編集を送る
        saveTranslationToOutlinerNode: (function(sharedSave) {
            return function() {
                if (window.Outliner && window.Outliner.flushSync) { window.Outliner.flushSync(); }
                return sharedSave.apply(this, arguments);
            };
        })(shared.saveTranslationToOutlinerNode),
        syncData: function(jsonString) {
            var msg = { type: 'syncData', content: jsonString, fileChangeId: currentFileChangeId };
            window.__testApi.messages.push(msg);
            window.__testApi.lastSyncData = jsonString;
        },
        makePage: function(nodeId, pageId, title) {
            window.__testApi.messages.push({ type: 'makePage', nodeId: nodeId, pageId: pageId, title: title });
        },
        openPage: function(nodeId, pageId) {
            window.__testApi.messages.push({ type: 'openPage', nodeId: nodeId, pageId: pageId });
        },
        removePage: function(nodeId, pageId) {
            window.__testApi.messages.push({ type: 'removePage', nodeId: nodeId, pageId: pageId });
        },
        copyPageFile: function(sourcePageId, newPageId) {
            window.__testApi.messages.push({ type: 'copyPageFile', sourcePageId: sourcePageId, newPageId: newPageId });
        },
        copyPageFileCross: function(sourcePageId, newPageId, clipboardPlainText) {
            window.__testApi.messages.push({ type: 'copyPageFileCross', sourcePageId: sourcePageId, newPageId: newPageId, clipboardPlainText: clipboardPlainText });
        },
        movePageFileCross: function(pageId, clipboardPlainText) {
            window.__testApi.messages.push({ type: 'movePageFileCross', pageId: pageId, clipboardPlainText: clipboardPlainText });
        },
        // FR-OCM-03 (sprint 20260818-183407): page/file 資産複製の本番 bridge ミラー
        // （Duplicate = pasteNodesFromText 流用が page node で呼ぶ。従来 mock 不在で TypeError）
        handlePageAssetsCross: function(pageId, newPageId, clipboardPlainText, targetNodeId, nodeImages, isCut) {
            window.__testApi.messages.push({ type: 'handlePageAssetsCross', pageId: pageId, newPageId: newPageId, clipboardPlainText: clipboardPlainText, targetNodeId: targetNodeId, nodeImages: nodeImages, isCut: isCut });
        },
        // spec 20261208-1235-canvas-as-attachment: ノードのキャンバス・md のキャンバス（本番 notes-host-bridge.js の outlinerHostBridge ブロックと
        // 同じ type。notesMessages に積む — spec が node 側の本物の handleNotesMessage に渡し、返事を __testApi.emitHostMessage で返す）
        makeCanvas: function(nodeId, canvasId, title) {
            window.__testApi.notesMessages.push({ type: 'makeCanvas', nodeId: nodeId, canvasId: canvasId, title: title || '' });
        },
        removeCanvas: function(nodeId, canvasId) {
            window.__testApi.notesMessages.push({ type: 'removeCanvas', nodeId: nodeId, canvasId: canvasId });
        },
        openNodeCanvas: function(nodeId, canvasId, newTab) {
            if (window.Outliner && window.Outliner.flushSync) { window.Outliner.flushSync(); }
            window.__testApi.notesMessages.push({ type: 'notesOpenCanvasAttachment', nodeId: nodeId, canvasId: canvasId, newTab: !!newTab });
        },
        // FR-FR-02（本番 notes-host-bridge.js と同じ type）: ページ・キャンバスのノードの Reveal in Finder（spec 20261208-1235 レビュー F7 — 本物の host まで往復させる）
        revealPageInOS: function(nodeId) {
            window.__testApi.notesMessages.push({ type: 'revealPageInOS', nodeId: nodeId });
        },
        handleCanvasAssetCross: function(canvasId, newCanvasId, clipboardPlainText, targetNodeId, isCut) {
            window.__testApi.notesMessages.push({ type: 'handleCanvasAssetCross', canvasId: canvasId, newCanvasId: newCanvasId || null, clipboardPlainText: clipboardPlainText, targetNodeId: targetNodeId, isCut: !!isCut });
        },
        createCanvasAutoForSidePanel: function(sidePanelFilePath, title) {
            window.__testApi.notesMessages.push({ type: 'createCanvasAutoForSidePanel', sidePanelFilePath: sidePanelFilePath || '', title: title || '' });
        },
        requestCanvasPreview: function(requestId, fromPath, hrefs) {
            window.__testApi.notesMessages.push({ type: 'notesCanvasPreview', requestId: requestId, fromPath: fromPath || '', hrefs: (hrefs || []).slice() });
        },
        openCanvasAttachment: function(href, newTab, fromPath) {
            window.__testApi.notesMessages.push({ type: 'notesOpenCanvasAttachment', fromPath: fromPath || '', href: String(href || ''), newTab: !!newTab });
        },
        importOutCanvasNodeToMd: function(payload, sidePanelFilePath) {
            if (window.Outliner && window.Outliner.flushSync) { window.Outliner.flushSync(); }
            window.__testApi.notesMessages.push({ type: 'importOutCanvasNodeToMd', payload: payload, sidePanelFilePath: sidePanelFilePath || null });
        },
        // spec 20261216-0102-mcp-remaining-parity: 本番 notes-host-bridge.js と同じ欄も送る（handleFileAssetCross の nodeId・copyImagesCross の
        // targetNodeId / isCut — host の返事 updateNodeFilePath / updateNodeImages がどのノードかを決める。spec が本物の handleNotesMessage へ渡す）
        handleFileAssetCross: function(filePath, clipboardPlainText, targetNodeId, isCut) {
            window.__testApi.messages.push({ type: 'handleFileAssetCross', filePath: filePath, clipboardPlainText: clipboardPlainText, targetNodeId: targetNodeId, nodeId: targetNodeId, isCut: isCut });
        },
        copyImagesCross: function(images, clipboardPlainText, targetNodeId, isCut) {
            window.__testApi.messages.push({ type: 'copyImagesCross', images: images, clipboardPlainText: clipboardPlainText, targetNodeId: targetNodeId, isCut: !!isCut });
        },
        // spec 20261216-0102: タスクモードの「完了を Daily Notes へ」（本番 notes-host-bridge.js と同じ type。spec が本物の handleNotesMessage へ渡す）
        archiveTasks: function(subtrees) {
            if (window.Outliner && window.Outliner.flushSync) { window.Outliner.flushSync(); }
            window.__testApi.notesMessages.push({ type: 'notesArchiveTasks', subtrees: subtrees });
        },
        // FR-XP-02 (sprint 20260808-000219): md 範囲選択 copy → outliner paste の一括解決依頼
        pasteMdIntoOutliner: function(mdText, sourceContext, targetNodeId, isCut) {
            window.__testApi.messages.push({ type: 'pasteMdIntoOutliner', mdText: mdText, sourceContext: sourceContext, targetNodeId: targetNodeId, isCut: !!isCut });
        },
        saveOutlinerClipboard: function(plainText, isCut, nodes) {
            window.__testApi.messages.push({ type: 'saveOutlinerClipboard', plainText: plainText, isCut: isCut, nodes: nodes });
        },
        setPageDir: function() {
            window.__testApi.messages.push({ type: 'setPageDir' });
        },
        // spec 20261207-1302-outliner-db-link: 本番 notes-host-bridge.js と同じ type。notesMessages に積む（spec が node 側の本物の
        // handleNotesMessage に渡し、返事を __testApi.emitHostMessage で返す）
        requestDbLinkCandidates: function(requestId, selfPath) {
            window.__testApi.notesMessages.push({ type: 'outlinerDbLinkCandidates', requestId: requestId, selfPath: selfPath || null });
        },
        resolveDbLinkTargets: function(requestId, urls, known, selfPath) {
            window.__testApi.notesMessages.push({ type: 'outlinerDbLinkResolve', requestId: requestId, urls: (urls || []).slice(), known: JSON.parse(JSON.stringify(known || {})), selfPath: selfPath || null });
        },
        // spec 20261211-1033-db-relations-two-way: 本番 notes-host-bridge.js と同じ type。notesMessages に積む（spec が node 側の本物の
        // handleNotesMessage に渡し、返事を __testApi.emitHostMessage で返す）
        dbRelations: function(type, payload) {
            if (!/^outlinerDbRelation(s|Edit|Create|Delete|Migrate)$/.test(String(type || ''))) { return; }
            window.__testApi.notesMessages.push(Object.assign(JSON.parse(JSON.stringify(payload || {})), { type: type }));
        },
        openDbLink: function(href, newTab, selfPath) {
            window.__testApi.notesMessages.push({ type: 'outlinerDbLinkOpen', href: String(href || ''), newTab: !!newTab, selfPath: selfPath || null });
        },
        // 本番 notes-host-bridge.js の showInfoMessage と同じ（spec が handleNotesMessage に渡す — platform.showInformationMessage）
        showInfoMessage: function(text) {
            window.__testApi.notesMessages.push({ type: 'showInfoMessage', text: text });
        },
        openPageInSidePanel: function(nodeId, pageId) {
            window.__testApi.messages.push({ type: 'openPageInSidePanel', nodeId: nodeId, pageId: pageId });
        },
        // sprint 20260906-024639 (TASK-06 で発見したハーネス欠落): 本番 outliner-host-bridge.js:162 の
        // openAttachedFile が mock に無く、📎 アイコンの**通常 open** 経路が harness で検証できなかった
        // （cmd 単独 click が「何も起きない」になっていないことの番人 = TC-CT-13 が要求する）。
        openAttachedFile: function(nodeId) {
            window.__testApi.messages.push({ type: 'openAttachedFile', nodeId: nodeId });
        },
        openInTextEditor: function() {
            window.__testApi.messages.push({ type: 'openInTextEditor' });
        },
        copyFilePath: function() {
            window.__testApi.messages.push({ type: 'copyFilePath' });
        },
        copyPagePaths: function(pageIds) {
            window.__testApi.messages.push({ type: 'copyPagePaths', pageIds: pageIds });
        },
        // FR-OCM-01 (sprint 20260818-183407): 本番 outliner-host-bridge.js のミラー
        copyAttachedFilePath: function(nodeId) {
            window.__testApi.messages.push({ type: 'copyAttachedFilePath', nodeId: nodeId });
        },
        copyAttachedFilePaths: function(nodeIds) {
            window.__testApi.messages.push({ type: 'copyAttachedFilePaths', nodeIds: nodeIds });
        },
        // 本番の Notes の口（notes-host-bridge.js）と同じ: page / file の混ざった「パスをコピー」の口（copyNodePaths）は無い（2026-12-17 — 写しにだけ
        // あって、本番の Notes に無い項目を試験していた）。キャンバスのノードの「キャンバスのパスをコピー」の口
        copyCanvasPaths: function(nodeIds) {
            window.__testApi.messages.push({ type: 'copyNodePaths', entries: (nodeIds || []).map(function(id) { return { kind: 'canvas', nodeId: id }; }) });
        },
        // FR-OCM-02 (sprint 20260818-183407): llms 3 種（本番 outliner-host-bridge.js のミラー）
        copyLlmsTxtMdTree: function(tree) {
            window.__testApi.messages.push({ type: 'copyLlmsTxtMdTree', tree: tree });
        },
        copyLlmsTxtFileTree: function(tree) {
            window.__testApi.messages.push({ type: 'copyLlmsTxtFileTree', tree: tree });
        },
        copyLlmsTxtBothTree: function(tree) {
            window.__testApi.messages.push({ type: 'copyLlmsTxtBothTree', tree: tree });
        },
        createPageAtPath: function() {},
        createPageAuto: function() {},
        updatePageH1: function() {},
        postDailyNotes: function(type, dayOffset, currentDate) {
            window.__testApi.messages.push({ type: 'postDailyNotes', subType: type, dayOffset: dayOffset, currentDate: currentDate });
        },
        importMdFilesDialog: function(targetNodeId) {
            window.__testApi.messages.push({ type: 'importMdFilesDialog', targetNodeId: targetNodeId });
        },
        // FR-OIF-01: Import folder（Notes mode の ≡ メニューも同じ項目を出すため、outliner ハーネスと対で置く）
        importFolderDialog: function(targetNodeId) {
            window.__testApi.messages.push({ type: 'importFolderDialog', targetNodeId: targetNodeId });
        },
        showConfirm: function(id, message) {
            window.__testApi.messages.push({ type: 'showConfirm', id: id, message: message });
        },
        onMessage: function(handler) {
            // FR (cross-instance E2E): 本番は複数 instance（md pane + outliner/sidepanel）が各々 window message を
            // 受信する（2 系統受信）。singleton だと後勝ちで 1 本しか残らず 2 系統受信を再現できない（tautology）。
            // → 配列に push して全 handler へ配送する。後方互換: 既存 25+ spec が window.__hostMessageHandler(msg) を
            // callable として直接呼ぶため、__hostMessageHandler は「全 handler へ配送する関数」として残す（undefined にしない）。
            window.__hostMessageHandlers = window.__hostMessageHandlers || [];
            window.__hostMessageHandlers.push(handler);
            window.__hostMessageHandler = function(msg) {
                if (msg && msg.type === 'updateData' && msg.fileChangeId !== undefined) {
                    currentFileChangeId = msg.fileChangeId;
                }
                window.__hostMessageHandlers.forEach(function(h) { h(msg); });
            };
        }
    });

    // notes-file-panel.js 用ブリッジ
    window.notesHostBridge = {
        openFile: function(filePath) {
            if (window.Outliner && window.Outliner.flushSync) {
                window.Outliner.flushSync();
            }
            window.__testApi.notesMessages.push({ type: 'openFile', filePath: filePath });
        },
        // sprint 20260725: 左ツリー右クリック「Open in new tab」用モック
        openFileInTab: function(filePath) {
            window.__testApi.notesMessages.push({ type: 'openFileInTab', filePath: filePath });
        },
        // FR-FTB-01 (sprint 20260906-024639): tree の file item を新規タブで開く。
        // 本番は notes-host-bridge.js 側に定義（ADRL-0021 Decision 5 の factory は sidepanel/outliner
        // bridge family が対象で note tree bridge は別系統 — 既存 openFileInTab と同じ 2 点登録）。
        // **payload は id のみ**（絶対パスは送らない = NFR-TF-02 / NFR-FTB-01）。
        openTreeFileInTab: function(id) {
            window.__testApi.notesMessages.push({ type: 'openTreeFileInTab', id: id });
        },
        // FR-TF-10 + md/.out item: ツリー右クリック Reveal in Finder（本番 notes-host-bridge.js のミラー。payload は id のみ）
        revealTreeFileInOS: function(id) {
            window.__testApi.notesMessages.push({ type: 'revealTreeFileInOS', id: id });
        },
        createFile: function(title, parentId) {
            window.__testApi.notesMessages.push({ type: 'createFile', title: title, parentId: parentId });
        },
        // FR-FTM-01/02 (sprint 20260818-183407): +file / New link folder（本番 notes-host-bridge のミラー）
        addTreeFilesViaDialog: function() {
            window.__testApi.notesMessages.push({ type: 'addTreeFilesViaDialog' });
        },
        addFolderLink: function(parentId) {
            window.__testApi.notesMessages.push({ type: 'addFolderLink', parentId: parentId || null });
        },
        duplicateTreeItem: function(id) {
            if (window.Outliner && window.Outliner.flushSync) { window.Outliner.flushSync(); }   // CAA-AC-4 duplicate-flush（本番 notes-host-bridge.js と同じ）
            window.__testApi.notesMessages.push({ type: 'duplicateTreeItem', id: id });
        },
        deleteFile: function(filePath) {
            window.__testApi.notesMessages.push({ type: 'deleteFile', filePath: filePath });
        },
        renameTitle: function(filePath, newTitle) {
            window.__testApi.notesMessages.push({ type: 'renameTitle', filePath: filePath, newTitle: newTitle });
        },
        togglePanel: function(collapsed) {
            window.__testApi.notesMessages.push({ type: 'togglePanel', collapsed: collapsed });
        },
        // spec 20261027-1142 D6: main md の outline 開閉（本番 notes-host-bridge.js のミラー）
        saveMdOutlineOpen: function(open) {
            window.__testApi.notesMessages.push({ type: 'saveMdOutlineOpen', open: !!open });
        },
        createFolder: function(title, parentId) {
            window.__testApi.notesMessages.push({ type: 'createFolder', title: title, parentId: parentId });
        },
        deleteFolder: function(folderId) {
            window.__testApi.notesMessages.push({ type: 'deleteFolder', folderId: folderId });
        },
        renameFolder: function(folderId, newTitle) {
            window.__testApi.notesMessages.push({ type: 'renameFolder', folderId: folderId, newTitle: newTitle });
        },
        toggleFolder: function(folderId) {
            window.__testApi.notesMessages.push({ type: 'toggleFolder', folderId: folderId });
        },
        moveItem: function(itemId, targetParentId, index) {
            window.__testApi.notesMessages.push({ type: 'moveItem', itemId: itemId, targetParentId: targetParentId, index: index });
        },
        moveItems: function(itemIds, targetParentId, index) {
            window.__testApi.notesMessages.push({ type: 'moveItems', itemIds: itemIds, targetParentId: targetParentId, index: index });
        },
        // node-move-to-other-outliner: E2E 用モック（file-panel drop が呼ぶ）
        notesImportOutPageNodeAsMd: function(payload, parentId, index) {
            if (window.Outliner && window.Outliner.flushSync) { window.Outliner.flushSync(); }   // CAA-AC-4 flush（本番 notes-host-bridge.js と同じ）
            window.__testApi.notesMessages.push({ type: 'notesImportOutPageNodeAsMd', payload: payload, parentId: parentId, index: index });
        },
        notesImportMdIntoOut: function(mdFileId, targetOutId, targetNodeId, position) {
            if (window.Outliner && window.Outliner.flushSync) { window.Outliner.flushSync(); }   // CAA-AC-4 flush（本番 notes-host-bridge.js と同じ）
            window.__testApi.notesMessages.push({ type: 'notesImportMdIntoOut', mdFileId: mdFileId, targetOutId: targetOutId, targetNodeId: targetNodeId || null, position: position || null });
        },
        // spec 20261208-1235-canvas-as-attachment D8（本番 notes-host-bridge.js の notesHostBridge と同じ type）
        notesImportCanvasIntoOut: function(canvasId, targetOutId, targetNodeId, position) {
            if (window.Outliner && window.Outliner.flushSync) { window.Outliner.flushSync(); }
            window.__testApi.notesMessages.push({ type: 'notesImportCanvasIntoOut', canvasId: canvasId, targetOutId: targetOutId, targetNodeId: targetNodeId || null, position: position || null });
        },
        notesImportOutCanvasNodeToTree: function(payload, parentId, index) {
            if (window.Outliner && window.Outliner.flushSync) { window.Outliner.flushSync(); }
            window.__testApi.notesMessages.push({ type: 'notesImportOutCanvasNodeToTree', payload: payload, parentId: parentId || null, index: index || 0 });
        },
        // FR-TF-20: md の subpage リンク（キャンバスの絵のカードも — spec 20261208-1235 D8）→ outliner の drop 位置（本番と同じ type）
        importMdSubpageIntoOut: function(payload, outFileId, targetNodeId, position) {
            if (window.Outliner && window.Outliner.flushSync) { window.Outliner.flushSync(); }   // CAA-AC-4 flush（本番 notes-host-bridge.js と同じ）
            window.__testApi.notesMessages.push({ type: 'importMdSubpageIntoOut', payload: payload, outFileId: outFileId, targetNodeId: targetNodeId || null, position: position || null });
        },
        // FR-TF-05a / FR-MSEL-04: ツリー file item → outliner node 位置（複数選択では N 回）
        notesImportTreeFileAtPosition: function(id, outFileId, targetNodeId, position) {
            window.__testApi.notesMessages.push({ type: 'notesImportTreeFileAtPosition', id: id, outFileId: outFileId, targetNodeId: targetNodeId || null, position: position || null });
        },
        // TASK-19: md editor 内 subpage リンク → ツリー D&D
        notesRegisterSubpageFromMd: function(payload, parentId, index) {
            window.__testApi.notesMessages.push({ type: 'notesRegisterSubpageFromMd', payload: payload, parentId: parentId, index: index });
        },
        // FR-T01: Finder / VS Code Explorer から .md をツリーに D&D
        notesRegisterExternalMd: function(items, parentId, index) {
            window.__testApi.notesMessages.push({ type: 'notesRegisterExternalMd', items: items, parentId: parentId, index: index });
        },
        // FR-TF-17: エクスプローラーの uri-list / spec 20261119-1746 D4: 場所の取れた Finder の D&D（本番 notes-host-bridge.js のミラー）
        notesRegisterExternalUris: function(uris, parentId, index) {
            window.__testApi.notesMessages.push({ type: 'notesRegisterExternalUris', uris: uris, parentId: parentId, index: index });
        },
        // FR-TF-05b: Outliner file node → ツリー D&D（既存経路。回帰番人 TC-NDA-10c が観測する）
        notesRegisterFileFromOutNode: function(payload, parentId, index) {
            if (window.Outliner && window.Outliner.flushSync) { window.Outliner.flushSync(); }   // CAA-AC-4 flush（本番 notes-host-bridge.js と同じ）
            window.__testApi.notesMessages.push({ type: 'notesRegisterFileFromOutNode', payload: payload, parentId: parentId, index: index });
        },
        // FR-TF-06b: md editor 内 📎 file リンク → ツリー D&D（既存経路）
        notesRegisterFileFromMdLink: function(payload, parentId, index) {
            window.__testApi.notesMessages.push({ type: 'notesRegisterFileFromMdLink', payload: payload, parentId: parentId, index: index });
        },
        // FR-SND-03 (§6-2): outliner の選択 node → linkedfd（Export folder と同一経路）
        sendNodesToFolderLink: function(tree, folderLinkId) {
            window.__testApi.notesMessages.push({ type: 'sendNodesToFolderLink', tree: tree, folderLinkId: folderLinkId });
        },
        // FR-EXF-01: Export folder（回帰番人 TC-SND-13 が観測する）
        exportOutlinerFolder: function(tree) {
            window.__testApi.notesMessages.push({ type: 'exportOutlinerFolder', tree: tree });
        },
        // FR-MSEL-04 / NFR-MSEL-02 (TASK-35): note tree 複数選択 → outliner（配列 1 回）
        notesImportMdIntoOutBatch: function(mdFileIds, targetOutId, targetNodeId, position) {
            if (window.Outliner && window.Outliner.flushSync) { window.Outliner.flushSync(); }   // CAA-AC-4 flush（本番 notes-host-bridge.js と同じ）
            window.__testApi.notesMessages.push({ type: 'notesImportMdIntoOutBatch', mdFileIds: mdFileIds, targetOutId: targetOutId, targetNodeId: targetNodeId || null, position: position || null });
        },
        notesImportTreeFileAtPositionBatch: function(ids, outFileId, targetNodeId, position) {
            window.__testApi.notesMessages.push({ type: 'notesImportTreeFileAtPositionBatch', ids: ids, outFileId: outFileId, targetNodeId: targetNodeId || null, position: position || null });
        },
        // §4-2 rev2（TASK-45）: 種別混在の結合 batch（本番 notes-host-bridge.js のミラー）
        notesImportTreeItemsBatch: function(items, outFileId, targetNodeId, position) {
            if (window.Outliner && window.Outliner.flushSync) { window.Outliner.flushSync(); }   // CAA-AC-4 flush（本番 notes-host-bridge.js と同じ）
            window.__testApi.notesMessages.push({ type: 'notesImportTreeItemsBatch', items: items, outFileId: outFileId, targetNodeId: targetNodeId || null, position: position || null });
        },
        // FR-MSEL-02 / NFR-MSEL-02 (TASK-29): 複数選択は配列 bridge を 1 回（件数ゲートは host 側）
        // FR-RCT-01 / spec 20261027-1142-recent-history-nav D3: fv 表示の通知（本番 notes-host-bridge.js のミラー）
        folderViewOpened: function(id, opts) {
            window.__testApi.notesMessages.push({ type: 'folderViewOpened', id: id, noHistory: (opts && opts.noHistory) ? true : undefined });
        },
        folderViewMoveToTreeBatch: function(id, items, parentId, index) {
            window.__testApi.notesMessages.push({ type: 'folderViewMoveToTreeBatch', id: id, items: items, parentId: parentId, index: index });
        },
        folderViewMoveInBatch: function(id, dstDirRelPath, items) {
            window.__testApi.notesMessages.push({ type: 'folderViewMoveInBatch', id: id, dstDirRelPath: dstDirRelPath, items: items });
        },
        // FR-FMV-01/03 / FR-CBD-07 (sprint 20260906-095357): linkedfd 内の一括移動 / 一括複製。
        // 🔴 **このモックはソースから自動生成されない**（build-standalone-notes.js 内の手書きリテラル）。
        //    本番 bridge（notes-host-bridge.js）に新 API を足したらここも足す必要がある。
        folderViewMoveBatch: function(id, srcRelPaths, dstDirRelPath, mode) {
            window.__testApi.notesMessages.push({
                type: 'folderViewMoveBatch', id: id,
                srcRelPaths: srcRelPaths, dstDirRelPath: dstDirRelPath, mode: mode || 'move',
            });
        },
        // FR-MSEL-04 rev3（2026-09-04）: ツリー内 .out / md item 宛ての結合 batch（本番 notes-host-bridge.js のミラー）
        notesImportTreeItemsIntoOutItemBatch: function(items, targetOutId) {
            if (window.Outliner && window.Outliner.flushSync) { window.Outliner.flushSync(); }   // CAA-AC-4 flush（本番 notes-host-bridge.js と同じ）
            window.__testApi.notesMessages.push({ type: 'notesImportTreeItemsIntoOutItemBatch', items: items, targetOutId: targetOutId });
        },
        attachTreeItemsIntoMdItemBatch: function(items, targetMdId) {
            window.__testApi.notesMessages.push({ type: 'attachTreeItemsIntoMdItemBatch', items: items, targetMdId: targetMdId });
        },
        // FR-TF-03 / FR-TF-04: 単一 tree item → .out / md item（既存経路の単一 bridge）
        notesImportFileIntoOut: function(dragItemId, targetOutId) {
            if (window.Outliner && window.Outliner.flushSync) { window.Outliner.flushSync(); }   // CAA-AC-4 flush（本番 notes-host-bridge.js と同じ）
            window.__testApi.notesMessages.push({ type: 'notesImportFileIntoOut', dragItemId: dragItemId, targetOutId: targetOutId });
        },
        notesAttachFileIntoMd: function(dragItemId, targetMdId) {
            window.__testApi.notesMessages.push({ type: 'notesAttachFileIntoMd', dragItemId: dragItemId, targetMdId: targetMdId });
        },
        // FR-SND-01/02 rev2: linkedfd →「Outliner に送る」（outFileId = サブメニューで選んだ送り先）
        sendFolderViewToOutliner: function(folderLinkId, relPaths, outFileId, targetNodeId, position) {
            window.__testApi.notesMessages.push({ type: 'sendFolderViewToOutliner', folderLinkId: folderLinkId, relPaths: relPaths, outFileId: outFileId || null, targetNodeId: targetNodeId || null, position: position || null });
        },
        // 2026-09-05 R24..R27
        folderViewMoveIntoMdItem: function(folderLinkId, relPaths, targetMdId) {
            window.__testApi.notesMessages.push({ type: 'folderViewMoveIntoMdItem', folderLinkId: folderLinkId, relPaths: relPaths, targetMdId: targetMdId });
        },
        // W7: linkedfd の複数選択 → md 本文（本番 notes-host-bridge.js のミラー）
        folderViewMoveIntoMdBatch: function(id, relPaths, targetMdPath, mode) {
            var msg = { type: 'folderViewMoveIntoMdBatch', id: id, relPaths: relPaths, targetMdPath: targetMdPath };
            if (mode === 'copy') { msg.mode = 'copy'; }
            window.__testApi.notesMessages.push(msg);
        },
        // W10/W11/W12: clipboard の貼り付け（本番 notes-host-bridge.js のミラー）
        pasteTreeClip: function(clip, target) {
            // CAA-AC-4 flush（本番 notes-host-bridge.js と同じ）: outliner へ貼るとき・ツリーへの Cmd+V で .out を写すとき（duplicate-flush）
            // だけ未送信の編集を先に送る
            var copiesOut = !!(target && target.kind === 'tree' && clip && !clip.isCut && Array.isArray(clip.items)
                && clip.items.some(function(it) { return it && it.kind === 'out'; }));
            if (((target && target.kind === 'outliner') || copiesOut) && window.Outliner && window.Outliner.flushSync) { window.Outliner.flushSync(); }
            window.__testApi.notesMessages.push({ type: 'pasteTreeClip', clip: clip, target: target });
        },
        pasteMdClip: function(mdText, sourceContext, isCut, target) {
            window.__testApi.notesMessages.push({ type: 'pasteMdClip', mdText: mdText, sourceContext: sourceContext, isCut: !!isCut, target: target });
        },
        pasteOutlinerClipToTree: function(plainText, isCut, parentId, index) {
            window.__testApi.notesMessages.push({ type: 'pasteOutlinerClipToTree', plainText: plainText, isCut: !!isCut, parentId: parentId || null, index: index || 0 });
        },
        folderViewCopyAcrossLinks: function(srcLinkId, relPaths, dstLinkId, dstDirRelPath) {
            window.__testApi.notesMessages.push({ type: 'folderViewCopyAcrossLinks', srcLinkId: srcLinkId, relPaths: relPaths, dstLinkId: dstLinkId, dstDirRelPath: dstDirRelPath || '' });
        },
        sendOutNodesToFolderLinkFromDrop: function(payload, folderLinkId, dstDirRelPath) {
            if (window.Outliner && window.Outliner.flushSync) { window.Outliner.flushSync(); }   // CAA-AC-4 flush（本番 notes-host-bridge.js と同じ）
            window.__testApi.notesMessages.push({ type: 'sendOutNodesToFolderLinkFromDrop', payload: payload, folderLinkId: folderLinkId, dstDirRelPath: dstDirRelPath });
        },
        notesRegisterExternalFolder: function(payload, parentId, index) {
            window.__testApi.notesMessages.push({ type: 'notesRegisterExternalFolder', payload: payload, parentId: parentId, index: index });
        },
        folderViewMoveFromMd: function(id, dstDirRelPath, href, sourceMdPath, isSubpage) {
            window.__testApi.notesMessages.push({ type: 'folderViewMoveFromMd', id: id, dstDirRelPath: dstDirRelPath, href: href, sourceMdPath: sourceMdPath, isSubpage: !!isSubpage });
        },
        // FR-FLV-21 / FR-MSEL-04: note ツリー item → フォルダビュー（複数選択も同経路）
        folderViewMoveIn: function(folderLinkId, dstDirRelPath, srcKind, srcItemId) {
            window.__testApi.notesMessages.push({ type: 'folderViewMoveIn', folderLinkId: folderLinkId, dstDirRelPath: dstDirRelPath, srcKind: srcKind, srcItemId: srcItemId });
        },
        // FR-FLV-20 / FR-MSEL-02: フォルダビューのエントリ → note ツリー（複数選択も同経路）
        folderViewMoveToTree: function(folderLinkId, relPath, parentId, index) {
            window.__testApi.notesMessages.push({ type: 'folderViewMoveToTree', folderLinkId: folderLinkId, relPath: relPath, parentId: parentId, index: index });
        },
        // FR-MSEL-05: 除外通知（集計 1 回）
        notifyError: function(message) {
            window.__testApi.notesMessages.push({ type: 'notifyError', message: message });
        },
        // FR-NDA-02 (sprint 20260901-075849): outliner node の添付集合 → ツリー D&D
        notesRegisterNodeAssets: function(payload, parentId, index) {
            if (window.Outliner && window.Outliner.flushSync) { window.Outliner.flushSync(); }   // CAA-AC-4 flush（本番 notes-host-bridge.js と同じ）
            window.__testApi.notesMessages.push({ type: 'notesRegisterNodeAssets', payload: payload, parentId: parentId, index: index });
        },
        notesMoveOutNodeSubtreeIntoOut: function(payload, targetOutFilePath) {
            if (window.Outliner && window.Outliner.flushSync) { window.Outliner.flushSync(); }   // CAA-AC-4 flush（本番 notes-host-bridge.js と同じ）
            window.__testApi.notesMessages.push({ type: 'notesMoveOutNodeSubtreeIntoOut', payload: payload, targetOutFilePath: targetOutFilePath });
        },
        // 2026-09-04: note tree の .out / md item を drop 先にする新経路（本番 notes-host-bridge.js のミラー）
        notesLinkMdIntoMd: function(dragItemId, targetMdId) {
            window.__testApi.notesMessages.push({ type: 'notesLinkMdIntoMd', dragItemId: dragItemId, targetMdId: targetMdId });
        },
        notesAttachOutNodeAssetsToMdItem: function(payload, targetMdId) {
            if (window.Outliner && window.Outliner.flushSync) { window.Outliner.flushSync(); }   // CAA-AC-4 flush（本番 notes-host-bridge.js と同じ）
            window.__testApi.notesMessages.push({ type: 'notesAttachOutNodeAssetsToMdItem', payload: payload, targetMdId: targetMdId });
        },
        notesImportMdLinkIntoOutItem: function(payload, kind, targetOutId) {
            if (window.Outliner && window.Outliner.flushSync) { window.Outliner.flushSync(); }   // CAA-AC-4 flush（本番 notes-host-bridge.js と同じ）
            window.__testApi.notesMessages.push({ type: 'notesImportMdLinkIntoOutItem', payload: payload, kind: kind, targetOutId: targetOutId });
        },
        notesLinkMdLinkIntoMdItem: function(payload, kind, targetMdId) {
            window.__testApi.notesMessages.push({ type: 'notesLinkMdLinkIntoMdItem', payload: payload, kind: kind, targetMdId: targetMdId });
        },
        // W3: md リンクの複数ドラッグ（本番 notes-host-bridge.js のミラー。どれも配列 1 回）
        importMdLinksIntoOutBatch: function(payload, outFileId, targetNodeId, position) {
            window.__testApi.notesMessages.push({ type: 'importMdLinksIntoOutBatch', payload: payload, outFileId: outFileId, targetNodeId: targetNodeId || null, position: position || null });
        },
        notesRegisterFromMdLinksBatch: function(payload, parentId, index) {
            window.__testApi.notesMessages.push({ type: 'notesRegisterFromMdLinksBatch', payload: payload, parentId: parentId, index: index });
        },
        linkMdLinksIntoMdItemBatch: function(payload, targetMdId) {
            window.__testApi.notesMessages.push({ type: 'linkMdLinksIntoMdItemBatch', payload: payload, targetMdId: targetMdId });
        },
        importMdLinksIntoOutItemBatch: function(payload, targetOutId) {
            if (window.Outliner && window.Outliner.flushSync) { window.Outliner.flushSync(); }   // CAA-AC-4 flush（本番 notes-host-bridge.js と同じ）
            window.__testApi.notesMessages.push({ type: 'importMdLinksIntoOutItemBatch', payload: payload, targetOutId: targetOutId });
        },
        folderViewMoveFromMdBatch: function(id, dstDirRelPath, payload) {
            window.__testApi.notesMessages.push({ type: 'folderViewMoveFromMdBatch', id: id, dstDirRelPath: dstDirRelPath || '', payload: payload });
        },
        openDailyNotes: function() {
            window.__testApi.notesMessages.push({ type: 'openDailyNotes' });
        },
        navigateDailyNotes: function(dayOffset, currentDate) {
            window.__testApi.notesMessages.push({ type: 'navigateDailyNotes', dayOffset: dayOffset, currentDate: currentDate });
        },
        savePanelWidth: function(width) {
            window.__testApi.notesMessages.push({ type: 'savePanelWidth', width: width });
        },
        setItemColor: function(itemId, color) {
            window.__testApi.notesMessages.push({ type: 'setItemColor', itemId: itemId, color: color });
        },
        // spec 20261216-0102-mcp-remaining-parity（MRP-AC-2）: ツリーの ☆ / ★ とノートの名前の欄（本番 notes-host-bridge.js と同じ type — 前は
        // このモックに無く、押すと bridge の関数が無くて落ちた）
        toggleFavorite: function(fileId) {
            window.__testApi.notesMessages.push({ type: 'notesToggleFavorite', fileId: fileId });
        },
        setNoteTitle: function(title) {
            window.__testApi.notesMessages.push({ type: 'notesSetNoteTitle', title: title });
        },
        search: function() {},
        jumpToNode: function() {},
        jumpToMdPage: function() {},
        openMdFileExternal: function() {},
        // spec 20261207-0012: 受け口は上の searchHandlers（search は no-op のまま — spec は host の検索を node 側で回して
        // __testApi.emitHostMessage で返す）
        onSearchStart: function(handler) { searchHandlers.start = handler; },
        onSearchPartial: function(handler) { searchHandlers.partial = handler; },
        onSearchEnd: function(handler) { searchHandlers.end = handler; },
        onFileListChanged: function(handler) {
            window.__notesFileListHandler = handler;
        },
        // spec 20261201-1713-canvas: キャンバスの口（本番 notes-host-bridge.js のミラー。type は本番の host message と同じ —
        // spec が node 側の handleNotesMessage にそのまま渡して往復させられる）
        createCanvasFile: function(title, parentId, afterId) {
            window.__testApi.notesMessages.push({ type: 'notesCreateCanvasFile', title: title, parentId: parentId || null, afterId: afterId || null });
        },
        saveCanvas: function(filePath, content, baseHash) {
            window.__testApi.notesMessages.push({ type: 'notesSaveCanvas', filePath: filePath, content: content, baseHash: typeof baseHash === 'string' ? baseHash : null });
        },
        resolveCanvasLinks: function(filePath, urls) {
            window.__testApi.notesMessages.push({ type: 'notesResolveCanvasLinks', filePath: filePath, urls: (urls || []).slice() });
        },
        openCanvasLink: function(href) {
            if (String(href || '').indexOf('fractal://') !== 0) { return; }   // 本番と同じ（D2: fractal:// だけ）
            window.__testApi.notesMessages.push({ type: 'openLink', href: href });
        },
        openCanvasLinkInNewTab: function(href) {
            window.__testApi.notesMessages.push({ type: 'notesOpenCanvasLinkInNewTab', href: href });
        },
        // spec 20261211-0047-canvas-sidepanel-open（本番 notes-host-bridge.js と同じ — fractal:// だけ）
        openCanvasLinkInSidePanel: function(href) {
            if (String(href || '').indexOf('fractal://') !== 0) { return; }
            window.__testApi.notesMessages.push({ type: 'notesOpenCanvasLinkInSidePanel', href: href });
        },
        saveCanvasImage: function(filePath, requestId, dataUrl, fileName, opts) {
            var m = { type: 'notesSaveCanvasImage', filePath: filePath, requestId: requestId, dataUrl: dataUrl, fileName: fileName };
            if (opts && opts.asFile) { m.asFile = true; }   // round2 D1（本番 notes-host-bridge.js と同じ）
            window.__testApi.notesMessages.push(m);
        },
        resolveCanvasPastePaths: function(filePath, requestId, paths) {
            window.__testApi.notesMessages.push({ type: 'notesResolveCanvasPastePaths', filePath: filePath, requestId: requestId, paths: (paths || []).slice() });
        },
        openCanvasFile: function(filePath, src) {
            window.__testApi.notesMessages.push({ type: 'notesOpenCanvasFile', filePath: filePath, src: String(src || '') });
        },
        // spec 20261211-0047-canvas-sidepanel-open（本番 notes-host-bridge.js と同じ）
        openCanvasFileInNewTab: function(filePath, src) {
            window.__testApi.notesMessages.push({ type: 'notesOpenCanvasFileInNewTab', filePath: filePath, src: String(src || '') });
        },
        openCanvasFileInSidePanel: function(filePath, src) {
            window.__testApi.notesMessages.push({ type: 'notesOpenCanvasFileInSidePanel', filePath: filePath, src: String(src || '') });
        },
        resolveCanvasFiles: function(filePath, srcs) {
            window.__testApi.notesMessages.push({ type: 'notesResolveCanvasFiles', filePath: filePath, srcs: (srcs || []).slice() });
        },
        // round2 D5: 「リンクを置く」のポップアップの候補（本番 notes-host-bridge.js と同じ）
        requestCanvasLinkCandidates: function(filePath, requestId) {
            window.__testApi.notesMessages.push({ type: 'notesCanvasLinkCandidates', filePath: filePath, requestId: requestId });
        },
        // spec 20261207-1143-canvas-icon-libraries: パレットの「アイコン」（本番 notes-host-bridge.js と同じ）
        requestCanvasIcons: function(filePath, requestId) {
            window.__testApi.notesMessages.push({ type: 'notesCanvasIcons', filePath: filePath, requestId: requestId });
        },
        requestCanvasIconThumbs: function(filePath, requestId, items) {
            window.__testApi.notesMessages.push({ type: 'notesCanvasIconThumbs', filePath: filePath, requestId: requestId, items: (items || []).slice() });
        },
        placeCanvasIcon: function(filePath, requestId, library, iconPath) {
            window.__testApi.notesMessages.push({ type: 'notesPlaceCanvasIcon', filePath: filePath, requestId: requestId, library: String(library || ''), path: String(iconPath || '') });
        },
        // spec 20261216-0347-icon-library-manager D6: 「アイコン集を足す…」「管理…」（本番 notes-host-bridge.js と同じ）
        openCanvasIconManager: function() {
            window.__testApi.notesMessages.push({ type: 'notesOpenCanvasIconManager' });
        },
        // spec 20261208-1211-canvas-selection-image（本番 notes-host-bridge.js と同じ）
        requestCanvasExportImages: function(filePath, requestId, srcs) {
            window.__testApi.notesMessages.push({ type: 'notesCanvasExportImages', filePath: filePath, requestId: requestId, srcs: (srcs || []).slice() });
        },
        exportCanvasImage: function(filePath, requestId, payload) {
            var p = payload || {};
            window.__testApi.notesMessages.push({ type: 'notesExportCanvasImage', filePath: filePath, requestId: requestId, mode: p.mode, png: p.png, svg: p.svg, name: p.name });
        },
        // spec 20261214-0000-gdrive-sync GDS-AC-4: 同期の欄の操作（本番 notes-host-bridge.js と同じ type を notesMessages に積む）。S3 の進捗・状態は
        // 本番と同じく window の message で受ける（init が 2 回走ることがあるので、受け口は 1 つにして最後に登録された handler を呼ぶ）
        s3Sync: function(bucketPath) {
            window.__testApi.notesMessages.push({ type: 'notesS3Sync', bucketPath: bucketPath });
        },
        s3RemoteDeleteAndUpload: function(bucketPath) {
            window.__testApi.notesMessages.push({ type: 'notesS3RemoteDeleteUpload', bucketPath: bucketPath });
        },
        s3LocalDeleteAndDownload: function(bucketPath) {
            window.__testApi.notesMessages.push({ type: 'notesS3LocalDeleteDownload', bucketPath: bucketPath });
        },
        s3SaveBucketPath: function(bucketPath) {
            window.__testApi.notesMessages.push({ type: 'notesS3SaveBucketPath', bucketPath: bucketPath });
        },
        s3GetStatus: function() {},
        onS3Progress: function(handler) { syncHandlers.progress = handler; },
        onS3Status: function(handler) { syncHandlers.status = handler; },
        gdriveGetStatus: function() {
            window.__testApi.notesMessages.push({ type: 'notesGDriveGetStatus' });
        },
        gdriveSignIn: function() {
            window.__testApi.notesMessages.push({ type: 'notesGDriveSignIn' });
        },
        gdriveSignOut: function() {
            window.__testApi.notesMessages.push({ type: 'notesGDriveSignOut' });
        },
        gdriveSync: function() {
            window.__testApi.notesMessages.push({ type: 'notesGDriveSync' });
        },
        gdriveStart: function() {
            window.__testApi.notesMessages.push({ type: 'notesGDriveStart' });
        },
        gdriveRemoteDeleteAndUpload: function() {
            window.__testApi.notesMessages.push({ type: 'notesGDriveRemoteDeleteUpload' });
        },
        gdriveLocalDeleteAndDownload: function() {
            window.__testApi.notesMessages.push({ type: 'notesGDriveLocalDeleteDownload' });
        },
        gdriveUnlink: function() {
            window.__testApi.notesMessages.push({ type: 'notesGDriveUnlink' });
        },
        gdriveRelink: function() {
            window.__testApi.notesMessages.push({ type: 'notesGDriveRelink' });
        },
        openSyncSettings: function(kind) {
            window.__testApi.notesMessages.push({ type: 'notesOpenSyncSettings', kind: kind === 'gdrive' ? 'gdrive' : 's3' });
        },
        // spec 20261214-1335-sync-global-defaults SGD-AC-4: 同期の欄の「このノート」（本番 notes-host-bridge.js と同じ type）
        syncGetSettings: function() {
            window.__testApi.notesMessages.push({ type: 'notesSyncGetSettings' });
        },
        syncSetAutoOverride: function(value) {
            window.__testApi.notesMessages.push({ type: 'notesSyncSetAutoOverride', value: value === 'on' || value === 'off' ? value : 'inherit' });
        },
        syncAdoptGlobal: function() {
            window.__testApi.notesMessages.push({ type: 'notesSyncAdoptGlobal' });
        }
    };
    var syncHandlers = {};
    window.addEventListener('message', function(e) {
        var d = e.data;
        if (!d) { return; }
        if (d.type === 'notesS3Progress' && syncHandlers.progress) { syncHandlers.progress(d); }
        else if (d.type === 'notesS3Status' && syncHandlers.status) { syncHandlers.status(d); }
    });

    // テスト用ヘルパー: fileChangeId更新シミュレーション
    window.__testApi.setFileChangeId = function(id) {
        currentFileChangeId = id;
    };
})();
`;

// --- HTMLテンプレート ---
const html = `<!DOCTYPE html>
<html lang="en" data-theme="github" data-fr-theme="auto">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>Standalone Notes Test</title>
    <style>${tokensCss}</style>
    <style>${frBaseCss}</style>
    <style>${frComponentsCss}</style>
    <style>${stylesContent}</style>
    <style>${outlinerCss}</style>
    <style>${ganttCss}</style>
    <style>${mindmapCss}</style>
    <style>${notesCss}</style>
    <style>${canvasCss}</style>
</head>
<body>
    <div class="notes-layout" data-note-folder-name="">
        ${notesHtml}
        <div class="notes-main-wrapper">
            <!-- sprint 20260723-233506: webview 内タブ bar（本番 notesWebviewContent.ts:193 と同位置。tabs>=2 で表示） -->
            <div class="notes-tab-bar" id="notesTabBar" style="display:none;"></div>
            <div class="outliner-container">
                <!-- ★本番と同じ 3 段（container > scroll-content > tree）。scroll owner = .outliner-scroll-content -->
                <div class="outliner-scroll-content">
                    <div class="outliner-page-title">
                        <button class="notes-panel-toggle-btn" id="notesPanelToggleBtn" title="Show file panel"></button>
                        ${notesBodyHtml.generateNotesHistoryNavHtml({}, 'outliner')}
                        <input type="text" class="outliner-page-title-input" placeholder="Untitled" />
                        <div class="outliner-title-actions">
                            <button class="outliner-undo-btn" title="Undo" disabled></button>
                            <button class="outliner-redo-btn" title="Redo" disabled></button>
                        </div>
                    </div>
                    <div class="outliner-scope-search-indicator" style="display:none"><span class="outliner-scope-search-tag"></span></div>
                    <div class="outliner-search-bar">
                        <button class="outliner-search-mode-toggle" title="Toggle search mode: Tree / Focus"></button>
                        <div class="outliner-search-input-wrapper">
                            <input type="text" class="outliner-search-input" placeholder="Search..." />
                            <button class="outliner-search-clear-btn" style="display:none" title="Clear search"></button>
                        </div>
                        <button class="outliner-nav-back-btn" title="Back" disabled></button>
                        <button class="outliner-nav-forward-btn" title="Forward" disabled></button>
                        <button class="outliner-menu-btn" title="Menu"></button>
                    </div>
                    <div class="outliner-pinned-nav-bar">
                        <div class="outliner-daily-nav-area" style="display:none">
                            <button class="outliner-daily-btn" id="dailyNavToday">Today</button>
                            <button class="outliner-daily-btn outliner-daily-btn-sm" id="dailyNavPrev">&lt;</button>
                            <button class="outliner-daily-btn outliner-daily-btn-sm" id="dailyNavNext">&gt;</button>
                            <button class="outliner-daily-btn outliner-daily-btn-sm" id="dailyNavCalendar"></button>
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
                        <div class="outliner-pinned-tags-area"></div>
                        <div class="outliner-pinned-nav-spacer"></div>
                        <button class="outliner-pinned-settings-btn" title="Pinned tag settings"></button>
                    </div>
                    <div class="outliner-breadcrumb"></div>
                    <div class="outliner-tree" role="tree"></div>
                </div>
                <div class="fractal-resource-footer" style="display:none" data-rrf-template="{count} image(s) are outside the allowed folders and cannot be shown (e.g. {sample}).">
                    <span class="rrf-msg">Some images are outside the allowed folders and cannot be shown.</span>
                    <button class="rrf-open-settings" data-action="openResourceRootsSettings">Change allowed folders</button>
                </div>
            </div>
            <div class="markdown-container" style="display:none">
                ${markdownPaneHtml}
            </div>
            <!-- spec 20261201-1713-canvas D3: キャンバスの面（本番 notesWebviewContent.ts と同位置） -->
            <div class="canvas-container" style="display:none"></div>
            <!-- sprint 20260724-042927 (FR-SPC-01): サイドパネルを .notes-main-wrapper 内に配置（本番と同位置） -->
            ${sidePanelHtml}
        </div>
    </div>

    <!-- editor.js のサイドパネル用に必要な隠しDOM要素 -->
    <div class="sidebar" id="sidebar" style="display:none;"><div class="outline" id="outline"></div></div>
    <div class="sidebar-resizer" id="sidebarResizer" style="display:none;"></div>
    <div class="toolbar" id="toolbar" style="display:none;"></div>
    <div id="statusLeft" style="display:none;"></div>
    <div class="sidebar-status-imagedir" id="statusImageDir" style="display:none;"></div>
    <div class="word-count" id="wordCount" style="display:none;"></div>
    <div class="source-editor" id="sourceEditor" style="display:none;"></div>
    <button class="sidebar-toggle" id="closeSidebar" style="display:none;"></button>
    <button data-action="openOutline" id="openSidebarBtn" style="display:none;"></button>
    <div class="search-replace-box" id="searchReplaceBox" style="display:none;">
        <input class="search-input" id="searchInput" type="text">
        <input class="replace-input" id="replaceInput" type="text">
        <span class="search-count" id="searchCount"></span>
        <button class="search-prev" id="searchPrev"></button>
        <button class="search-next" id="searchNext"></button>
        <button class="toggle-replace" id="toggleReplace"></button>
        <button class="close-search" id="closeSearch"></button>
        <div class="replace-row" id="replaceRow">
            <button class="replace-one" id="replaceOne"></button>
            <button class="replace-all" id="replaceAll"></button>
        </div>
        <input class="search-case-sensitive" id="searchCaseSensitive" type="checkbox">
        <input class="search-whole-word" id="searchWholeWord" type="checkbox">
        <input class="search-regex" id="searchRegex" type="checkbox">
    </div>
    <div class="editor" id="editor" contenteditable="true" spellcheck="false" style="display:none;"></div>

    <script>
    // TASK-13（不変条件7）: 本番 notesWebviewContent.ts と同じ "null" origin capture 遮断を
    // bootstrap 最初期（全 message listener 登録より前）に再現 — TC-FV-47 の検証対象
    window.addEventListener('message', function (e) {
        if (e.origin === 'null') { e.stopImmediatePropagation(); }
    }, true);
    </script>
    <script>
    __HTML_MD_CONVERTER_SCRIPT__
    </script>
    <script src="vendor/mermaid.min.js"></script>
    <script src="vendor/katex.min.js"></script>

    <script>
    window.__SKIP_EDITOR_AUTO_INIT__ = true;
    window.__outlinerMessages = {};
    window.__initialFileChangeId = 0;
    </script>
    <script>
    __LINK_PARSER_SCRIPT__
    </script>
    <script>
    __SIDEPANEL_BRIDGE__
    </script>
    <script>
    __TEST_HOST_BRIDGE__
    </script>
    <script>
    __EDITOR_UTILS_SCRIPT__
    </script>
    <script>
    __NOTES_COLOR_PALETTE_SCRIPT__
    </script>
    <script>
    __INLINE_COLOR_SCRIPT__
    </script>
    <script>
    __INLINE_COLOR_PICKER_SCRIPT__
    </script>
    <script>
    __INAPP_LINK_UTILS_SCRIPT__
    </script>
    <script>
    __SHORTCUT_LIST_SCRIPT__
    </script>
    <script>
    __SHORTCUT_HUD_SCRIPT__
    </script>
    <script>
    __EDITOR_SCRIPT__
    </script>
    <script>
    __OUTLINER_CELL_SCRIPT__
    </script>
    <script>
    __OUTLINER_MODEL_SCRIPT__
    </script>
    <script src="vendor/d3-hierarchy.min.js"></script>
    <script src="vendor/d3-flextree.min.js"></script>
    <script>
    __MINDMAP_SCRIPTS__
    </script>
    <script>
    __GANTT_SCRIPT__
    </script>
    <script>
    __OUTLINER_SEARCH_SCRIPT__
    </script>
    <script>
    __CLIP_SELECT_SCRIPT__
    </script>
    <script>
    __OUTLINER_SCRIPT__
    </script>
    <script>
    __NOTES_FILE_PANEL_SCRIPT__
    </script>
    <script>
    __NOTES_MD_DISPATCHER_SCRIPT__
    </script>
    <script>
    __CANVAS_MODEL_SCRIPT__
    </script>
    <script>
    __CANVAS_MERGE_SCRIPT__
    </script>
    <script>
    __CANVAS_RENDER_SCRIPT__
    </script>
    <script>
    __CANVAS_SCRIPT__
    </script>
    <script>
    __NOTES_CANVAS_DISPATCHER_SCRIPT__
    </script>
    <style>__PDF_VIEWER_CSS2__</style>
    <script>
    // file viewer note 面（sprint 20260815-075428）— __pdfExportPost は outliner ハーネスと同じくモック
    window.__pdfExportPost = window.__pdfExportPost || function(msg) { window.__testApi.messages.push(msg); };
    window.__viewerConfig = {
        pdfjsLibUri: './pdfjs-viewer/pdfjs-lib.mjs',
        workerUri: './pdfjs-viewer/pdf.worker.min.mjs',
        cMapUrl: './pdfjs-viewer/cmaps/',
        standardFontDataUrl: './pdfjs-viewer/standard_fonts/',
        // spec 20261119-1746-html-asset-import D6: note 面の openHtml も HTML の隣の画像・CSS・フォント・script を埋め込む
        // （本番 notesWebviewContent.ts の viewerModuleUris.html のミラー。実体は build-standalone-viewer.js が
        // test/html/viewer-modules/ へ供給する — test:build:all の順）
        viewerModuleUris: {
            html: './viewer-modules/viewer-html.mjs'
        }
    };
    __FILE_VIEWER_SCRIPT2__
    </script>
    <script>
    __VIEWER_DISPATCHER_SCRIPT__
    </script>
    <script>
    __FOLDER_VIEW_DISPATCHER_SCRIPT__
    </script>
    <script>
    __NOTES_FOLDER_VIEW_SCRIPT__
    __NOTES_FOLDER_SIDEPANEL_BADGE_SCRIPT__
    </script>
    <script>
    __SIDEPANEL_OVERFLOW_SCRIPT__
    </script>
    <script>
    __NOTES_HISTORY_PANEL_SCRIPT__
    </script>
    <script>
    __NOTES_TAB_MANAGER_SCRIPT__
    </script>
    <script>
    // テストAPI公開
    window.__testApi.ready = false;
    window.__testApi.initOutliner = function(data) {
        var defaultData = { version: 1, rootIds: [], nodes: {} };
        Outliner.init(data || defaultData);
        window.__testApi.ready = true;
    };
    window.__testApi.initNotesPanel = function(fileList, currentFile, structure, panelWidth, noteFolderName) {
        // FR-B04/FR-B06: 本番 notesWebviewContent と同じく noteFolderName を file-panel と
        // .notes-layout dataset の双方へ渡す（両者とも path.basename(folderPath) = 同値）。
        var folderName = noteFolderName || '';
        var layoutEl = document.querySelector('.notes-layout');
        if (layoutEl) layoutEl.dataset.noteFolderName = folderName;
        notesFilePanel.init(
            window.notesHostBridge,
            fileList || [],
            currentFile || null,
            structure || null,
            panelWidth || null,
            folderName
        );
    };
    // FR-TKN-08 / TC-TKN-13 (sprint 20260906-024639): host からの「open 完了応答」をテストから発火する。
    // 本番では webview が host の postMessage を window 'message' で受け、
    // notes-file-panel.js の window listener（:27）と bridge.onMessage 登録 handler の**両系統**が受信する。
    // どちらの受け口でも駆動できるように 2 系統へ配送する（片方だけだと配線の片側を検証できない）。
    // 固定 setTimeout に依存しない実装（NFR-TKN-02）を検証するため、**同期**の MessageEvent を使う。
    window.__testApi.emitHostMessage = function(msg) {
        var delivered = 0;
        try {
            window.dispatchEvent(new MessageEvent('message', { data: msg }));
            delivered++;
        } catch (e) { /* 環境差 — 下の handler 経路で代替 */ }
        if (typeof window.__hostMessageHandler === 'function') {
            window.__hostMessageHandler(msg);
            delivered++;
        }
        return delivered;
    };
    /** open 応答の定型（メインペインのファイル切替 = fileChangeId 付き updateData）。 */
    window.__testApi.emitUpdateData = function(fileChangeId, extra) {
        var msg = { type: 'updateData', fileChangeId: (fileChangeId === undefined ? 1 : fileChangeId) };
        if (extra) { Object.keys(extra).forEach(function(k) { msg[k] = extra[k]; }); }
        return window.__testApi.emitHostMessage(msg);
    };
    window.__testApi.getSerializedData = function() {
        if (window.__testApi.lastSyncData) {
            return JSON.parse(window.__testApi.lastSyncData);
        }
        return null;
    };
    // TC-RR-46: md ペインの EditorInstance を構築して editor.js の document click listener を
    // 登録させる（production notes モードと同じ「outliner.js + editor.js を同一 document に両ロード」状態を
    // 再現）。これで .rrf-open-settings の cross-script 二重発火の load-bearing 条件が成立する。
    window.__testApi.loadMarkdownPane = function(text) {
        var mc = document.querySelector('.markdown-container');
        if (!mc || !window.EditorInstance) return;
        mc.style.display = '';
        new window.EditorInstance(mc, window.outlinerHostBridge, {
            initialContent: text || '',
            filePath: null,
            documentBaseUri: '',
            sidebarHidden: true,
        });
    };
    // FR-LR-03: production notesWebviewContent と同じ md dispatcher を初期化。
    // bridge は production の notesMarkdownHostBridge 相当（onMessage は test bridge の配列登録を共有）。
    // standalone の message 配送は window event 非経由（__hostMessageHandler → handlers 配列直呼び）のため、
    // subscribe / deliverUpdate とも配列経由を注入する（本番は既定の window listener / window.postMessage）。
    window.notesMarkdownHostBridge = Object.assign({}, window.outlinerHostBridge, {
        // 本番 notes-host-bridge.js の notesMarkdownHostBridge 相当（editor.js の編集/idle 経路が呼ぶ）
        syncContent: function(markdown) {
            // fileChangeId は test bridge IIFE のクロージャ内なのでここでは 0 固定（テストで参照しない）
            window.__testApi.messages.push({ type: 'notesSaveCurrentMd', content: markdown, fileChangeId: 0 });
        },
        save: function() { window.__testApi.messages.push({ type: 'save' }); },
        reportEditingState: function(editing) {
            window.__testApi.messages.push({ type: 'editingStateChanged', editing: editing });
        },
        // 本番 notes-host-bridge.js の notesMarkdownHostBridge の openLink / openLinkInTab override のミラー（v0.207.86 — メインペインの md の
        // リンクのクリック / Cmd(Ctrl)+Shift+クリックは自分の filePath を付けて notesMdOpenLink / notesMdOpenLinkInTab）。無いと共有 factory の
        // openLink / openLinkInTab（href だけ — サイドパネルの「タブで開く」の絶対パスの口）に落ち、本番と違う道を通った（sidepanel-md-links-matrix.spec.ts）
        openLink: function(href) {
            window.__testApi.messages.push({ type: 'notesMdOpenLink', filePath: window.notesMarkdownHostBridge.filePath || '', href: href });
        },
        openLinkInTab: function(href) {
            window.__testApi.messages.push({ type: 'notesMdOpenLinkInTab', filePath: window.notesMarkdownHostBridge.filePath || '', href: href });
        },
        // FR-B09 (TASK-08): ツリー md → md editor D&D（本番 notes-host-bridge.js と同名メソッド）
        // FR-MSEL-04: 複数選択では N 回呼ばれる（mdFileId も記録して枚数対応を数えられるようにする）
        linkMdAsSubpage: function(filePath, mdFileId) {
            window.__testApi.messages.push({ type: 'notesMdLinkMdAsSubpage', filePath: filePath, mdFileId: mdFileId || null });
        },
        // FR-MSEL-04 / NFR-MSEL-02 (TASK-35): md 本文への複数リンク挿入（配列 1 回）
        linkMdAsSubpageBatch: function(items, sidePanelFilePath) {
            window.__testApi.messages.push({ type: 'notesMdLinkMdAsSubpageBatch', items: items, sidePanelFilePath: sidePanelFilePath || null });
        },
        attachTreeFileToMdBatch: function(ids, sidePanelFilePath) {
            window.__testApi.messages.push({ type: 'attachTreeFileToMdBatch', ids: ids, sidePanelFilePath: sidePanelFilePath || null });
        },
        // §4-2 rev2（TASK-45）: 種別混在の結合 batch（本番 notes-host-bridge.js のミラー）
        attachTreeItemsToMdBatch: function(items, sidePanelFilePath) {
            window.__testApi.messages.push({ type: 'attachTreeItemsToMdBatch', items: items, sidePanelFilePath: sidePanelFilePath || null });
        },
        // FR-TF-06a / FR-MSEL-04: ツリー file item → md 本文へ 📎 添付（複数選択では N 回）
        attachTreeFileToMd: function(id) {
            window.__testApi.messages.push({ type: 'attachTreeFileToMd', id: id });
        },
        // spec 20261208-1235-canvas-as-attachment D6: メインペインの md の「キャンバスを足す」（本番 notes-host-bridge.js の notesMarkdownHostBridge と同じ）
        createCanvasAuto: function(title) {
            window.__testApi.notesMessages.push({ type: 'notesMdCreateCanvasAuto', filePath: window.notesMarkdownHostBridge.filePath || '', title: title || '' });
        },
        requestCanvasPreview: function(requestId, fromPath, hrefs) {
            window.__testApi.notesMessages.push({ type: 'notesCanvasPreview', requestId: requestId, fromPath: fromPath || window.notesMarkdownHostBridge.filePath || '', hrefs: (hrefs || []).slice() });
        },
        openCanvasAttachment: function(href, newTab, fromPath) {
            window.__testApi.notesMessages.push({ type: 'notesOpenCanvasAttachment', fromPath: fromPath || window.notesMarkdownHostBridge.filePath || '', href: String(href || ''), newTab: !!newTab });
        },
        // FR-MDM-01 / 02・md リンクの Reveal in Finder: 本番 notes-host-bridge.js の notesMarkdownHostBridge の override をミラー（メインペインの md は
        // 自分の filePath を宛先として畳む — 共有 factory 版は sidePanelFilePath 引数前提で、メインペインでは宛先が無く host が受けない）。
        // spec 20261208-1235（レビュー F7）: md のキャンバスのカードの Copy Path・Duplicate・Reveal in Finder を本物の host まで往復させる
        copyLinkPath: function(href, kind) {
            window.__testApi.messages.push({ type: 'copyLinkPath', href: href, kind: kind, sidePanelFilePath: window.notesMarkdownHostBridge.filePath || '' });
        },
        revealLinkTarget: function(href, kind, sidePanelFilePath) {
            window.__testApi.messages.push({ type: 'revealLinkTarget', href: href, kind: kind, sidePanelFilePath: sidePanelFilePath || window.notesMarkdownHostBridge.filePath || '' });
        },
        duplicateLinkEntity: function(href, kind) {
            window.__testApi.messages.push({ type: 'duplicateLinkEntity', href: href, kind: kind, sidePanelFilePath: window.notesMarkdownHostBridge.filePath || '', destination: 'main-md' });
        },
        // W3 / spec 20261208-1235 D8: md の 1 件 / 複数のリンクの D&D → md（本番と同じ type — 往復させるため notesMessages へ）
        linkMdSubpageToMd: function(payload, sidePanelFilePath) {
            window.__testApi.notesMessages.push({ type: 'linkMdSubpageToMd', payload: payload, sidePanelFilePath: sidePanelFilePath || null });
        },
        // FR-XP-01 (sprint 20260808-000219): 本番 notes-host-bridge.js の pasteWithAssetCopy
        // override をミラー（自 filePath を宛先として畳む + destination='main-md'）。
        pasteWithAssetCopy: function(markdown, sourceContext) {
            window.__testApi.messages.push({
                type: 'pasteWithAssetCopy',
                markdown: markdown,
                sourceContext: sourceContext,
                sidePanelFilePath: window.notesMarkdownHostBridge.filePath || '',
                destination: 'main-md',
            });
        },
        // FR-PDB-01 (sprint 20260818-183407): 本番 notes-host-bridge.js の
        // pasteOutlinerNodesWithAssets override をミラー（自 filePath 畳み + destination='main-md'）。
        pasteOutlinerNodesWithAssets: function(plainText, nodes, _sidePanelFilePath, isCut) {
            window.__testApi.messages.push({
                type: 'pasteOutlinerNodesWithAssets',
                plainText: plainText,
                nodes: nodes,
                isCut: !!isCut,
                sidePanelFilePath: window.notesMarkdownHostBridge.filePath || '',
                destination: 'main-md',
            });
        },
    });
    window.__testApi.mdDispatcher = window.__initNotesMdDispatcher({
        outlinerContainer: document.querySelector('.outliner-container'),
        markdownContainer: document.querySelector('.markdown-container'),
        bridge: window.notesMarkdownHostBridge,
        subscribe: function(handler) {
            window.__hostMessageHandlers = window.__hostMessageHandlers || [];
            window.__hostMessageHandlers.push(handler);
        },
        deliverUpdate: function(msg) { window.__hostMessageHandler(msg); },
    });
    // spec 20261201-1713-canvas D3: 本番 notesWebviewContent と同じ canvas dispatcher（受け口は md dispatcher と同じく配列経由）
    window.__testApi.canvasDispatcher = window.__initNotesCanvasDispatcher({
        bridge: window.notesHostBridge,
        subscribe: function(handler) {
            window.__hostMessageHandlers = window.__hostMessageHandlers || [];
            window.__hostMessageHandlers.push(handler);
        },
    });
    // FR-HP: 最近開いたファイル履歴パネル（test bridge は messages 記録）。
    // 履歴データは __testApi.loadHistory で注入可能。
    window.__testApi.initHistoryPanel = function(history, height, collapsed) {
        window.__notesHistoryPanel = window.__initNotesHistoryPanel({
            panelEl: document.getElementById('sidePanelHistory'),
            listEl: document.getElementById('sidePanelHistoryList'),
            toggleEl: document.getElementById('sidePanelHistoryToggle'),
            resizeHandleEl: document.getElementById('sidePanelHistoryResizeHandle'),
            // spec 20261027-1142-recent-history-nav D3: 最上段の Back / Forward（本番 notesWebviewContent.ts と同じ id）
            backEl: document.getElementById('notesHistoryBack'),
            forwardEl: document.getElementById('notesHistoryForward'),
            bridge: {
                // 本番の bridge（notesWebviewContent.ts）のミラー。noHistory = Back / Forward（host は記録しない）
                openFile: function(id, opts) { window.__testApi.messages.push({ type: 'notesOpenFile', filePath: id, noHistory: (opts && opts.noHistory) ? true : undefined }); },
                historyOpenFile: function(absPath, opts) { window.__testApi.messages.push({ type: 'historyOpenFile', filePath: absPath, noHistory: (opts && opts.noHistory) ? true : undefined }); },
                historyOpenInSidePanel: function(absPath) { window.__testApi.messages.push({ type: 'historyOpenInSidePanel', filePath: absPath }); },
                saveHistoryPanelCollapsed: function(c) { window.__testApi.messages.push({ type: 'notesSaveHistoryPanelCollapsed', collapsed: c }); },
                saveHistoryPanelHeight: function(h) { window.__testApi.messages.push({ type: 'notesSaveHistoryPanelHeight', height: h }); },
            },
            initialHistory: history || [],
            initialHeight: (typeof height === 'number' ? height : null),
            initialCollapsed: !!collapsed,
        });
        return window.__notesHistoryPanel;
    };
    // sprint 20260723-233506: Tab Manager（webview 内マルチタブ）。E2E から driveできるよう __testApi に露出。
    // scroll owner は本番同様 kind で .outliner-scroll-content / .editor-wrapper を返す。
    window.__testApi.initTabManager = function(opts) {
        function activeKind() {
            if (window.__notesCanvasDispatcher && window.__notesCanvasDispatcher.isCanvasShown()) return 'canvas';
            var oc = document.querySelector('.outliner-container');
            return (oc && oc.style.display !== 'none') ? 'out' : 'md';
        }
        // opts.syncFromHost: 本番 notesWebviewContent.ts の「updateData（fileChangeId あり）→ syncActiveFile」配線のミラー
        // （既存 spec は自分で syncActiveFile を呼ぶので既定は off）
        if (opts && opts.syncFromHost) {
            window.__hostMessageHandlers = window.__hostMessageHandlers || [];
            window.__hostMessageHandlers.push(function(m) {
                if (!m || !window.__testApi.tabManager) return;
                // host からの「webview 内タブで開く」（本番の openInWebviewTab の受け口のミラー）
                if (m.type === 'openInWebviewTab' && m.filePath) {
                    window.__testApi.tabManager.openInNewTab(m.filePath, m.kind || 'md', m.title || undefined, m.extra || undefined);
                    return;
                }
                if (m.type !== 'updateData' || m.fileChangeId === undefined) return;
                var fp = (m.kind === 'md' || m.kind === 'canvas') ? m.filePath : m.outFileKey;
                if (fp) window.__testApi.tabManager.syncActiveFile(fp, m.kind === 'md' ? 'md' : (m.kind === 'canvas' ? 'canvas' : 'out'), m.title || undefined);
            });
        }
        window.__testApi.tabManager = window.__initNotesTabManager({
            tabBarEl: document.getElementById('notesTabBar'),
            getActiveMainScrollEl: function() {
                // 本番（notesWebviewContent.ts）と同じ: .out は outliner が今のスクロールの持ち主を返す（ガントチャートの欄を出して
                // いる間は表 — spec 20261210-1832）
                return activeKind() === 'out'
                    ? ((window.Outliner && window.Outliner.getMainScrollEl && window.Outliner.getMainScrollEl())
                        || document.querySelector('.outliner-scroll-content'))
                    : document.querySelector('.markdown-container .editor-wrapper');
            },
            bridge: {
                // 本番（notesWebviewContent.ts）と同じく opts を host まで通す（opts.noHistory = Recent の Back / Forward — 記録しない）
                openFile: function(fp, opts) { window.__testApi.messages.push({ type: 'notesOpenFile', filePath: fp, noHistory: (opts && opts.noHistory) ? true : undefined }); },
                flushActive: function() { window.__testApi.messages.push({ type: 'notesFlushActive' }); },
                restoreSidePanel: function(fp) { window.__testApi.messages.push({ type: 'notesRestoreSidePanel', filePath: fp }); },
                closeSidePanel: function() { window.__testApi.messages.push({ type: 'sidePanelClosed' }); },
                openInVscodeTab: function(fp) { window.__testApi.messages.push({ type: 'notesOpenInVscodeTab', filePath: fp }); },
            },
            flushActiveWebview: function() { window.__testApi.messages.push({ type: 'flushActiveWebview' }); },
            captureOutlinerView: function() {
                return (window.Outliner && window.Outliner.captureView) ? window.Outliner.captureView() : null;
            },
            applyOutlinerView: function(v) {
                if (window.Outliner && window.Outliner.applyView) window.Outliner.applyView(v);
            },
            captureSidePanel: function() {
                // opts.outlinerSidePanel: 本番（notesWebviewContent.ts）と同じく outliner のサイドパネルの実際の状態を capture する
                //（既定は __testApi.sidePanelState — 既存 spec が手で与える）
                if (opts && opts.outlinerSidePanel && window.Outliner && window.Outliner.captureSidePanelState) {
                    return window.Outliner.captureSidePanelState();
                }
                return window.__testApi.sidePanelState || { open: false, filePath: null, scrollTop: 0 };
            },
            getSidePanelScrollEl: function() { return document.querySelector('.side-panel .editor-wrapper'); },
            closeSidePanelInWebview: function() {
                window.__testApi.messages.push({ type: 'closeSidePanelInWebview' });
                // opts.outlinerSidePanel: 本番と同じく outliner のサイドパネルを実際に閉じる
                if (opts && opts.outlinerSidePanel && window.Outliner && window.Outliner.closeSidePanelForTab) { window.Outliner.closeSidePanelForTab(); }
            },
        });
        return window.__testApi.tabManager;
    };
    // 空データで初期化
    window.__testApi.initOutliner();
    window.__testApi.initNotesPanel();
    </script>
</body>
</html>`;

var safeReplace = function(str, token, value) { return str.replace(token, function() { return value; }); };
var result = html;
result = safeReplace(result, '__HTML_MD_CONVERTER_SCRIPT__', htmlMdConverterScript);
result = safeReplace(result, '__LINK_PARSER_SCRIPT__', linkParserScript);
result = safeReplace(result, '__SIDEPANEL_BRIDGE__', sidePanelBridgeScript);
result = safeReplace(result, '__TEST_HOST_BRIDGE__', testNotesHostBridge);
result = safeReplace(result, '__EDITOR_UTILS_SCRIPT__', editorUtilsScript);
result = safeReplace(result, '__EDITOR_SCRIPT__', editorScript);
result = safeReplace(result, '__OUTLINER_CELL_SCRIPT__', outlinerCellScript);
result = safeReplace(result, '__OUTLINER_MODEL_SCRIPT__', outlinerModelScript);
result = safeReplace(result, '__MINDMAP_SCRIPTS__', mindmapScripts);
result = safeReplace(result, '__GANTT_SCRIPT__', ganttScript);
result = safeReplace(result, '__OUTLINER_SEARCH_SCRIPT__', outlinerSearchScript);
result = safeReplace(result, '__CLIP_SELECT_SCRIPT__', clipSelectScript);
result = safeReplace(result, '__OUTLINER_SCRIPT__', outlinerScript);
result = safeReplace(result, '__NOTES_COLOR_PALETTE_SCRIPT__', notesColorPaletteScript);
result = safeReplace(result, '__INLINE_COLOR_SCRIPT__', inlineColorScript);
result = safeReplace(result, '__INLINE_COLOR_PICKER_SCRIPT__', inlineColorPickerScript);
result = safeReplace(result, '__INAPP_LINK_UTILS_SCRIPT__', dragEnterAcceptScript + '\n' + menuPlacementScript + '\n' + batchPayloadScript + '\n' + inAppLinkUtilsScript + '\n' + wholeWordScript + '\n' + searchExtFilterScript);
result = safeReplace(result, '__SHORTCUT_LIST_SCRIPT__', shortcutListScript);
result = safeReplace(result, '__SHORTCUT_HUD_SCRIPT__', shortcutHudScript);
result = safeReplace(result, '__NOTES_FILE_PANEL_SCRIPT__', radioPillsScript + '\n' + notesFilePanelScript);
result = safeReplace(result, '__NOTES_MD_DISPATCHER_SCRIPT__', notesMdDispatcherScript);
result = safeReplace(result, '__CANVAS_MODEL_SCRIPT__', canvasModelScript);
result = safeReplace(result, '__CANVAS_MERGE_SCRIPT__', canvasMergeScript);
result = safeReplace(result, '__CANVAS_RENDER_SCRIPT__', canvasRenderScript);
result = safeReplace(result, '__CANVAS_SCRIPT__', canvasScript);
result = safeReplace(result, '__NOTES_CANVAS_DISPATCHER_SCRIPT__', notesCanvasDispatcherScript);
result = safeReplace(result, '__PDF_VIEWER_CSS2__', fs.existsSync(path.join(__dirname, '../media/pdfjs-viewer/pdf_viewer.css')) ? fs.readFileSync(path.join(__dirname, '../media/pdfjs-viewer/pdf_viewer.css'), 'utf-8') : '');
result = safeReplace(result, '__FILE_VIEWER_SCRIPT2__', fileViewerScript2);
result = safeReplace(result, '__VIEWER_DISPATCHER_SCRIPT__', viewerDispatcherScript);
result = safeReplace(result, '__FOLDER_VIEW_DISPATCHER_SCRIPT__', folderViewDispatcherScript);
result = safeReplace(result, '__NOTES_FOLDER_VIEW_SCRIPT__', notesFolderViewScript);
result = safeReplace(result, '__NOTES_FOLDER_SIDEPANEL_BADGE_SCRIPT__', notesFolderSidepanelBadgeScript);
result = safeReplace(result, '__SIDEPANEL_OVERFLOW_SCRIPT__', sidePanelOverflowScript);
result = safeReplace(result, '__NOTES_HISTORY_PANEL_SCRIPT__', notesHistoryPanelScript);
result = safeReplace(result, '__NOTES_TAB_MANAGER_SCRIPT__', notesTabManagerScript);
fs.writeFileSync(outputPath, result);

console.log('Generated:', outputPath);
