/**
 * Outliner VSCode HostBridge — acquireVsCodeApi() をラップし、
 * outliner.js が使う window.outlinerHostBridge インターフェースを提供する。
 *
 * outlinerWebviewContent.ts により outliner.js の前に注入される。
 * 共通メソッドは sidepanel-bridge-methods.js の __createSidePanelBridgeMethods() から取得。
 */
(function() {
    var api = acquireVsCodeApi();
    var postFn = function(msg) { api.postMessage(msg); };
    // 外の変更の知らせの番号（host の updateData { externalBase, extSeq } — outlinerProvider.ts）: 受け取ったら覚え、syncData に付ける。
    // host はより新しい知らせを画面がまだ見ていない syncData を当てない（spec 20261215-2351-mcp-database-gantt D6 / AC-5 — Notes の
    // notes-host-bridge.js の fileChangeId と同じ形）。outliner.js の listener より先に登録する（知らせを取り込む前に番号を進める）
    var currentExtSeq = null;
    window.addEventListener('message', function(e) {
        if (e.data && typeof e.data.extSeq === 'number') { currentExtSeq = e.data.extSeq; }
    });
    window.__pdfExportPost = postFn;   // pdf-export-webview.js が pdfHtmlResult 返信に使う

    // 共通メソッド（サイドパネル・画像・リンク・フォーカス等）
    var shared = window.__createSidePanelBridgeMethods(postFn);

    window.outlinerHostBridge = Object.assign(shared, {
        // データ同期（見た外の変更の知らせの番号を付ける — 上の currentExtSeq）
        syncData: function(jsonString) {
            var msg = { type: 'syncData', content: jsonString };
            if (currentExtSeq !== null) { msg.extSeq = currentExtSeq; }
            api.postMessage(msg);
        },

        // Mindmap Mode (sprint 20260701-122355): PNG/SVG/OPML/MD エクスポート
        exportMindmap: function(format, payload, suggestedName) {
            api.postMessage({ type: 'exportMindmap', format: format, payload: payload, suggestedName: suggestedName });
        },

        // ページ操作
        makePage: function(nodeId, pageId, title) {
            api.postMessage({ type: 'makePage', nodeId: nodeId, pageId: pageId, title: title });
        },
        openPage: function(nodeId, pageId) {
            api.postMessage({ type: 'openPage', nodeId: nodeId, pageId: pageId });
        },
        removePage: function(nodeId, pageId) {
            api.postMessage({ type: 'removePage', nodeId: nodeId, pageId: pageId });
        },
        handlePageAssetsCross: function(pageId, newPageId, clipboardPlainText, targetNodeId, nodeImages, isCut) {
            api.postMessage({ type: 'handlePageAssetsCross', pageId: pageId, newPageId: newPageId, clipboardPlainText: clipboardPlainText, targetNodeId: targetNodeId, nodeImages: nodeImages || [], isCut: !!isCut });
        },
        copyImagesCross: function(images, clipboardPlainText, targetNodeId, isCut) {
            api.postMessage({ type: 'copyImagesCross', images: images, clipboardPlainText: clipboardPlainText, targetNodeId: targetNodeId, isCut: !!isCut });
        },
        // FR-XP-02 (sprint 20260808-000219): md 範囲選択 copy → outliner paste の一括解決依頼。
        // host が複製 + 行→node 変換して pasteMdIntoOutlinerResult を返す（単一 postback）。
        // notes-host-bridge.js と対称配線（片肺禁止）。
        pasteMdIntoOutliner: function(mdText, sourceContext, targetNodeId, isCut) {
            api.postMessage({ type: 'pasteMdIntoOutliner', mdText: mdText, sourceContext: sourceContext, targetNodeId: targetNodeId, isCut: !!isCut });
        },
        saveOutlinerClipboard: function(plainText, isCut, nodes) {
            api.postMessage({ type: 'saveOutlinerClipboard', plainText: plainText, isCut: isCut, nodes: nodes });
        },
        showInfoMessage: function(text) {
            api.postMessage({ type: 'showInfoMessage', text: text });
        },
        setPageDir: function() {
            api.postMessage({ type: 'setPageDir' });
        },
        // spec 20261207-1302-outliner-db-link: DB リンク列の相手の候補（返事は outlinerDbLinkCandidatesResult）と、列の相手のノードの一覧
        // （known = 覚えた stamp。返事は outlinerDbLinkResolved）。notes-host-bridge.js と同じ口（自分自身は host が document で決める）
        requestDbLinkCandidates: function(requestId, selfPath) {
            api.postMessage({ type: 'outlinerDbLinkCandidates', requestId: requestId, selfPath: selfPath || null });
        },
        resolveDbLinkTargets: function(requestId, urls, known, selfPath) {
            api.postMessage({ type: 'outlinerDbLinkResolve', requestId: requestId, urls: urls || [], known: known || {}, selfPath: selfPath || null });
        },
        // spec 20261211-1033-db-relations-two-way: DB リンク（双方向）のつながりの頼み（type は outlinerDbRelations / outlinerDbRelationEdit /
        // outlinerDbRelationCreate / outlinerDbRelationDelete / outlinerDbRelationMigrate — 返事は type + 'Result'）。notes-host-bridge.js と同じ口
        dbRelations: function(type, payload) {
            if (!/^outlinerDbRelation(s|Edit|Create|Delete|Migrate)$/.test(String(type || ''))) { return; }
            api.postMessage(Object.assign({}, payload || {}, { type: type }));
        },
        // 〃 D8: 選んだセルの chip のリンク（node の In-App リンク）。newTab = Cmd/Ctrl+クリック
        openDbLink: function(href, newTab, selfPath) {
            api.postMessage({ type: 'outlinerDbLinkOpen', href: String(href || ''), newTab: !!newTab, selfPath: selfPath || null });
        },

        requestInsertLink: function(text) {
            api.postMessage({ type: 'insertLink', text: text });
        },

        // サイドパネル (ページ表示用)
        openPageInSidePanel: function(nodeId, pageId) {
            api.postMessage({ type: 'openPageInSidePanel', nodeId: nodeId, pageId: pageId });
        },

        // .outファイル操作
        openInTextEditor: function() {
            api.postMessage({ type: 'openInTextEditor' });
        },
        copyFilePath: function() {
            api.postMessage({ type: 'copyFilePath' });
        },
        copyPagePaths: function(pageIds) {
            api.postMessage({ type: 'copyPagePaths', pageIds: pageIds });
        },
        // FR-OL-COPYPATH-1: file 添付ノードの絶対 path を OS clipboard にコピー
        copyAttachedFilePath: function(nodeId) {
            api.postMessage({ type: 'copyAttachedFilePath', nodeId: nodeId });
        },
        // v0.207.48: 複数ノードの添付ファイル絶対 path を改行区切りでコピー
        copyAttachedFilePaths: function(nodeIds) {
            api.postMessage({ type: 'copyAttachedFilePaths', nodeIds: nodeIds });
        },
        // FR-OCM-01 (sprint 20260818-183407): page/file 混在の統合パスコピー
        // entries = [{kind:'page',pageId}|{kind:'file',nodeId}]（document order）
        copyNodePaths: function(entries) {
            api.postMessage({ type: 'copyNodePaths', entries: entries });
        },
        // キャンバスのノードの「キャンバスのパスをコピー」（2026-12-17 ユーザー依頼 — host は copyNodePaths の canvas の道）
        copyCanvasPaths: function(nodeIds) {
            api.postMessage({ type: 'copyNodePaths', entries: (nodeIds || []).map(function(id) { return { kind: 'canvas', nodeId: id }; }) });
        },
        // llms.txt 風 subtree コピー (MD pages)
        copyLlmsTxtMdTree: function(tree) {
            api.postMessage({ type: 'copyLlmsTxtMdTree', tree: tree });
        },
        // llms.txt 風 subtree コピー (file attachments)
        copyLlmsTxtFileTree: function(tree) {
            api.postMessage({ type: 'copyLlmsTxtFileTree', tree: tree });
        },
        // llms.txt 風 subtree コピー (MD pages + file attachments)
        copyLlmsTxtBothTree: function(tree) {
            api.postMessage({ type: 'copyLlmsTxtBothTree', tree: tree });
        },

        // ページ管理 (サイドパネル内EditorInstanceから呼ばれる — outlinerでは未使用)
        createPageAtPath: function() { /* no-op in outliner */ },
        createPageAuto: function() { /* no-op in outliner */ },
        updatePageH1: function() { /* no-op in outliner */ },

        // .mdファイルインポート（ファイルピッカー）
        importMdFilesDialog: function(targetNodeId) {
            api.postMessage({ type: 'importMdFilesDialog', targetNodeId: targetNodeId });
        },

        // 任意ファイルインポート（ファイルピッカー）
        importFilesDialog: function(targetNodeId) {
            api.postMessage({ type: 'importFilesDialog', targetNodeId: targetNodeId });
        },

        // FR-OIF-01: フォルダインポート（フォルダピッカー → 階層 node で再現）
        importFolderDialog: function(targetNodeId) {
            api.postMessage({ type: 'importFolderDialog', targetNodeId: targetNodeId });
        },

        // D&D ファイルインポート（imageDrop: 画像の付き方 'attach' / 'file' — spec 20261207-0013。無ければ今までどおり）
        dropFilesImport: function(items, targetNodeId, position, imageDrop) {
            api.postMessage({ type: 'dropFilesImport', items: items, targetNodeId: targetNodeId, position: position, imageDrop: imageDrop });
        },
        // v12 拡張: VSCode Explorer D&D
        dropVscodeUrisImport: function(uris, targetNodeId, position, imageDrop) {
            api.postMessage({ type: 'dropVscodeUrisImport', uris: uris, targetNodeId: targetNodeId, position: position, imageDrop: imageDrop });
        },
        notifyDropFolderRejected: function(folders) {
            api.postMessage({ type: 'notifyDropFolderRejected', folders: folders });
        },
        // 2026-09-05 FR-DFI-01: Finder からのフォルダ drop（webview が FileSystem API で読んだ中身）→ Import folder 経路で drop 位置へ
        dropFolderEntriesImport: function(payload, targetNodeId, position) {
            api.postMessage({ type: 'dropFolderEntriesImport', payload: payload, targetNodeId: targetNodeId, position: position });
        },
        notifyDropFileTooLarge: function(fileName) {
            api.postMessage({ type: 'notifyDropFileTooLarge', fileName: fileName });
        },
        // v0.207.96: Streaming D&D for files > 50MB. The outliner.js sender awaits
        // dropStreamReady before pumping chunks and dropStreamAck between chunks
        // to maintain back-pressure with the host-side fs.WriteStream.
        dropStreamBegin: function(payload) {
            api.postMessage(Object.assign({ type: 'dropStreamBegin' }, payload));
        },
        dropStreamChunk: function(payload) {
            api.postMessage(Object.assign({ type: 'dropStreamChunk' }, payload));
        },
        dropStreamFileEnd: function(payload) {
            api.postMessage(Object.assign({ type: 'dropStreamFileEnd' }, payload));
        },
        dropStreamSessionEnd: function(payload) {
            api.postMessage(Object.assign({ type: 'dropStreamSessionEnd' }, payload));
        },
        dropStreamCancel: function(payload) {
            api.postMessage(Object.assign({ type: 'dropStreamCancel' }, payload));
        },

        // ファイル添付操作
        openAttachedFile: function(nodeId) {
            api.postMessage({ type: 'openAttachedFile', nodeId: nodeId });
        },
        // spec 20261208-1235-canvas-as-attachment D7: ノードのキャンバスを開く（単体の outliner は VS Code のタブ — 値は host が disk のノードから解く）
        openNodeCanvas: function(nodeId, canvasId, newTab) {
            api.postMessage({ type: 'openNodeCanvas', nodeId: nodeId, canvasId: canvasId, newTab: !!newTab });
        },
        // FR-FR-01/02: Finder (OS ファイラ) で選択状態表示
        revealAttachedFileInOS: function(nodeId) {
            api.postMessage({ type: 'revealAttachedFileInOS', nodeId: nodeId });
        },
        revealPageInOS: function(nodeId) {
            api.postMessage({ type: 'revealPageInOS', nodeId: nodeId });
        },
        handleFileAssetCross: function(filePath, clipboardPlainText, nodeId, isCut) {
            api.postMessage({ type: 'handleFileAssetCross', filePath: filePath, clipboardPlainText: clipboardPlainText, nodeId: nodeId, isCut: !!isCut });
        },
        // spec 20261208-1235-canvas-as-attachment D8（レビュー F17）: ノードのキャンバスの貼り付け（Notes の notes-host-bridge と同じ形 —
        // 別のフォルダの .out へは host が写す。無いと cut で付けたままの canvasId が貼った先で壊れた参照になる）
        handleCanvasAssetCross: function(canvasId, newCanvasId, clipboardPlainText, targetNodeId, isCut) {
            api.postMessage({ type: 'handleCanvasAssetCross', canvasId: canvasId, newCanvasId: newCanvasId || null, clipboardPlainText: clipboardPlainText, targetNodeId: targetNodeId, isCut: !!isCut });
        },

        // Outlinerノード画像操作
        saveOutlinerImage: function(nodeId, dataUrl, fileName) {
            api.postMessage({ type: 'saveOutlinerImage', nodeId: nodeId, dataUrl: dataUrl, fileName: fileName });
        },
        setOutlinerImageDir: function() {
            api.postMessage({ type: 'setOutlinerImageDir' });
        },
        getOutlinerImageDir: function() {
            api.postMessage({ type: 'getOutlinerImageDir' });
        },
        setFileDir: function() {
            api.postMessage({ type: 'setOutlinerFileDir' });
        },
        // standalone outliner: note-level methods are no-ops (width is per-.out via syncData)
        notesSaveSidePanelWidth: function() { /* no-op for standalone */ },
        notesSaveSidePanelOutlineWidth: function() { /* no-op for standalone */ },

    });
})();
