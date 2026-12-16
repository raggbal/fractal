/**
 * Notes VSCode HostBridge — acquireVsCodeApi() をラップし、
 * outliner.js が使う window.outlinerHostBridge と
 * notes-file-panel.js が使う window.notesHostBridge の両方を提供する。
 *
 * notesWebviewContent.ts により outliner.js の前に注入される。
 * 共通メソッドは sidepanel-bridge-methods.js の __createSidePanelBridgeMethods() から取得。
 */
(function() {
    var api = acquireVsCodeApi();
    var postFn = function(msg) { api.postMessage(msg); };
    window.__pdfExportPost = postFn;   // pdf-export-webview.js が pdfHtmlResult 返信に使う

    // ファイル切替カウンター: stale syncData を防止
    var currentFileChangeId = window.__initialFileChangeId || 0;
    window.addEventListener('message', function(e) {
        if (e.data && e.data.type === 'updateData' && e.data.fileChangeId !== undefined) {
            currentFileChangeId = e.data.fileChangeId;
        }
    });

    // spec 20261208-1235-canvas-as-attachment D10: md の中のキャンバスの絵の返事・キャンバスのファイルの変化を editor.js の絵の口へ渡す
    //（editor.js は message の listener を持たない — notesWebviewContent の "null" origin の capture 遮断の後ろのここで聞く）
    window.addEventListener('message', function(e) {
        var m = e.data;
        if (!m || (m.type !== 'canvasPreviewData' && m.type !== 'canvasFileChanged')) { return; }
        if (window.__mdCanvasHub && typeof window.__mdCanvasHub.receive === 'function') { window.__mdCanvasHub.receive(m); }
    });

    // spec 20261207-1323-cleanup-reference-safety D6: Clean Unused Files が数える前・消す前に、保存待ちの編集（outliner・md・canvas・
    // サイドパネルの md — どれも debounce で host へ送る）をすぐ送り、送り終えたことを返す（host はこの返事のあとで disk を数える）。
    // 送るのは今の画面の編集だけ（stale は host が fileChangeId で捨てる）。どれかが失敗しても返事は返す（host は待ちすぎない）
    window.addEventListener('message', function(e) {
        var m = e.data;
        if (!m || m.type !== 'notesFlushPendingSaves') { return; }
        try {
            if (window.__notesCanvasDispatcher && window.__notesCanvasDispatcher.isCanvasShown && window.__notesCanvasDispatcher.isCanvasShown()) {
                window.__notesCanvasDispatcher.flushSave();
            }
        } catch (err) { console.error('[notesFlushPendingSaves] canvas', err); }
        try { if (window.Outliner && window.Outliner.flushSync) { window.Outliner.flushSync(); } } catch (err) { console.error('[notesFlushPendingSaves] outliner', err); }
        try {
            var inst = window.__notesMdDispatcher && window.__notesMdDispatcher.getMdInstance ? window.__notesMdDispatcher.getMdInstance() : null;
            if (inst && typeof inst.flushPendingSync === 'function') { inst.flushPendingSync(); }
        } catch (err) { console.error('[notesFlushPendingSaves] md', err); }
        try { if (window.Outliner && window.Outliner.flushSidePanelSync) { window.Outliner.flushSidePanelSync(); } } catch (err) { console.error('[notesFlushPendingSaves] side panel', err); }
        api.postMessage({ type: 'notesPendingSavesFlushed', requestId: m.requestId });
    });

    // 共通メソッド（サイドパネル・画像・リンク・フォーカス等）
    var shared = window.__createSidePanelBridgeMethods(postFn);

    // ── outliner.js 用ブリッジ (既存 outliner-host-bridge.js と同一インターフェース) ──
    window.outlinerHostBridge = Object.assign(shared, {
        // TASK-17: ツリー md → sidepanel md D&D（SidePanelHostBridge.linkMdAsSubpage の _mainHost 経由）
        linkMdAsSubpageForSidePanel: function(filePath, mdFileId, sidePanelFilePath) {
            api.postMessage({ type: 'linkMdAsSubpage', filePath: filePath, mdFileId: mdFileId || null, sidePanelFilePath: sidePanelFilePath });
        },
        // FR-TF-06a + 追報①修正 (§4m 2026-08-10): ツリー file item → sidepanel md 添付。
        // Notes の sidepanel は面によって _mainHost が別物（outliner ページ = このブロック /
        // main md = notesMarkdownHostBridge ブロック）のため、md editor 系委譲メソッドは
        // **両ブロックに対で定義する**（片方だけだと SidePanelHostBridge の typeof ガードで
        // silent no-op — 追報①の根本原因。TC-RG-02 がブロック単位で番人）。
        // FR-MSEL-04 / NFR-MSEL-02 (TASK-35): 複数選択は **1 回の呼び出しで items 配列**を渡す
        // （N 回呼ぶと host 側の件数ゲートを構造的に迂回する — reviewer iteration 2 SEC-3）。
        // 🔴 両ブロック（outlinerHostBridge / notesMarkdownHostBridge）に**対で定義**する
        //（片方だけだと SidePanelHostBridge の typeof ガードで silent no-op — TC-RG-02 が番人）。
        linkMdAsSubpageBatch: function(items, sidePanelFilePath) {
            api.postMessage({ type: 'linkMdAsSubpageBatch', items: items || [], sidePanelFilePath: sidePanelFilePath || null });
        },
        attachTreeFileToMdBatch: function(ids, sidePanelFilePath) {
            api.postMessage({ type: 'attachTreeFileToMdBatch', ids: ids || [], sidePanelFilePath: sidePanelFilePath || null });
        },
        // §4-2 rev2（TASK-45）: 種別混在（md + file）の結合 batch — 件数ゲートを合計で 1 回効かせる
        attachTreeItemsToMdBatch: function(items, sidePanelFilePath) {
            api.postMessage({ type: 'attachTreeItemsToMdBatch', items: items || [], sidePanelFilePath: sidePanelFilePath || null });
        },
        attachTreeFileToMd: function(id, sidePanelFilePath) {
            api.postMessage({ type: 'attachTreeFileToMd', id: id, sidePanelFilePath: sidePanelFilePath || null });
        },
        // FR-TF-19 (§4m 2026-08-10): outliner 📎/page node・md 📎/subpage リンク → md editor D&D の
        // 受け 4 メソッド。sidePanelFilePath 省略 = main md（host が currentFile 宛て解決）。
        // 両ブロック（outlinerHostBridge / notesMarkdownHostBridge）に対で定義（TC-RG-02 番人）。
        attachOutNodeFileToMd: function(payload, sidePanelFilePath) {
            flushOutlinerSync();   // host は src .out を disk から読んで書き戻す（忘れると 1 操作前の状態を読む）
            api.postMessage({ type: 'attachOutNodeFileToMd', payload: payload, sidePanelFilePath: sidePanelFilePath || null });
        },
        importOutPageNodeToMd: function(payload, sidePanelFilePath) {
            flushOutlinerSync();   // host は src .out を disk から読んで書き戻す（忘れると 1 操作前の状態を読む）
            api.postMessage({ type: 'importOutPageNodeToMd', payload: payload, sidePanelFilePath: sidePanelFilePath || null });
        },
        attachMdFileLinkToMd: function(payload, sidePanelFilePath) {
            api.postMessage({ type: 'attachMdFileLinkToMd', payload: payload, sidePanelFilePath: sidePanelFilePath || null });
        },
        linkMdSubpageToMd: function(payload, sidePanelFilePath) {
            api.postMessage({ type: 'linkMdSubpageToMd', payload: payload, sidePanelFilePath: sidePanelFilePath || null });
        },
        // W3: md の 📎 / subpage リンクの複数ドラッグ → md editor（payload = { sourceMdPath, items:[{kind,href,title?}] }）。
        // 配列 1 回（N 回呼ぶと host の件数ゲートを迂回する）。両ブロックに対で定義（TC-RG-02 番人）
        attachMdLinksToMdBatch: function(payload, sidePanelFilePath) {
            api.postMessage({ type: 'attachMdLinksToMdBatch', payload: payload, sidePanelFilePath: sidePanelFilePath || null });
        },
        // W8: outliner の複数選択 / bullet → md editor（payload = x-fractal-out-node-assets そのまま）。
        // 配列 1 回（件数ゲート + 集計通知は host）。両ブロックに対で定義（TC-RG-02 番人）
        attachOutNodeAssetsToMd: function(payload, sidePanelFilePath) {
            flushOutlinerSync();   // host は src .out を disk から読んで書き戻す（忘れると 1 操作前の状態を読む）
            api.postMessage({ type: 'attachOutNodeAssetsToMd', payload: payload, sidePanelFilePath: sidePanelFilePath || null });
        },

        // ── spec 20261208-1235-canvas-as-attachment: md のキャンバス（サイドパネルの md の _mainHost — notesMarkdownHostBridge ブロックと対で定義） ──
        // D6: サイドパネルの md の Cmd+/「キャンバスを足す」（返事は sidePanelMessage で包んだ canvasCreatedAtPath）
        createCanvasAutoForSidePanel: function(sidePanelFilePath, title) {
            api.postMessage({ type: 'createCanvasAutoForSidePanel', sidePanelFilePath: sidePanelFilePath || '', title: title || '' });
        },
        // D10: md の中のキャンバスの絵の材料（fromPath = その md・hrefs = 本文の URL。返事は canvasPreviewData — requestId で受ける）
        requestCanvasPreview: function(requestId, fromPath, hrefs) {
            api.postMessage({ type: 'notesCanvasPreview', requestId: requestId, fromPath: fromPath || '', hrefs: (hrefs || []).slice() });
        },
        // D7: md の中のキャンバスを開く（newTab = Cmd/Ctrl+Shift+クリック・中ボタン — 2026-12-13 の改め。Cmd/Ctrl 単独のクリック・ダブルクリック =
        // 今のタブ = 戻るで md へ）
        openCanvasAttachment: function(href, newTab, fromPath) {
            api.postMessage({ type: 'notesOpenCanvasAttachment', fromPath: fromPath || '', href: String(href || ''), newTab: !!newTab });
        },
        // D8: outliner のキャンバスのノード（アイコンの D&D）→ md editor（sidePanelFilePath 省略 = メインペインの md）
        importOutCanvasNodeToMd: function(payload, sidePanelFilePath) {
            flushOutlinerSync();   // host は src .out を disk から読んで書き戻す（忘れると 1 操作前の状態を読む）
            api.postMessage({ type: 'importOutCanvasNodeToMd', payload: payload, sidePanelFilePath: sidePanelFilePath || null });
        },

        // 翻訳の保存（サイドパネルの md の「翻訳結果を保存」→ 開いている .out の page node の子）。CAA-AC-4 flush: host は .out を disk から
        // 読んで書き戻す — 未送信の outliner の編集を先に送る（送る中身は共通のメソッドのまま）
        saveTranslationToOutlinerNode: (function(sharedSave) {
            return function() {
                flushOutlinerSync();
                return sharedSave.apply(this, arguments);
            };
        })(shared.saveTranslationToOutlinerNode),

        // データ同期
        syncData: function(jsonString) {
            api.postMessage({ type: 'syncData', content: jsonString, fileChangeId: currentFileChangeId });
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
        // ── spec 20261208-1235-canvas-as-attachment D5 / D6 / D7 / D8: ノードのキャンバス（欄 canvasId — note の直下の <canvasId>.canvas） ──
        // makePage と同じ順: webview がノードに canvasId を書いてから host が作る（返事 canvasCreated — ok=false ならノードから外す）
        makeCanvas: function(nodeId, canvasId, title) {
            api.postMessage({ type: 'makeCanvas', nodeId: nodeId, canvasId: canvasId, title: title || '' });
        },
        // 「キャンバスを外す」= ノードから外すだけ（ファイルは残す — removePage と同じ）
        removeCanvas: function(nodeId, canvasId) {
            api.postMessage({ type: 'removeCanvas', nodeId: nodeId, canvasId: canvasId });
        },
        // 開く: newTab = Cmd/Ctrl+Shift+クリック・中ボタン・Cmd+/（2026-12-13 の改め。クリック・Cmd/Ctrl 単独のクリック = 今のタブ = 戻るで
        // outliner へ）。パスは host が開いている .out の場所から解く
        openNodeCanvas: function(nodeId, canvasId, newTab) {
            flushOutlinerSync();
            api.postMessage({ type: 'notesOpenCanvasAttachment', nodeId: nodeId, canvasId: canvasId, newTab: !!newTab });
        },
        // 貼り付け（handlePageAssetsCross のキャンバス版）: copy = newCanvasId で写す / cut = 同じ note ならそのまま・別の note なら写す。
        // 決まった id が違えば updateNodeCanvasId が返る（null = ノードから外す）
        handleCanvasAssetCross: function(canvasId, newCanvasId, clipboardPlainText, targetNodeId, isCut) {
            api.postMessage({ type: 'handleCanvasAssetCross', canvasId: canvasId, newCanvasId: newCanvasId || null, clipboardPlainText: clipboardPlainText, targetNodeId: targetNodeId, isCut: !!isCut });
        },
        copyImagesCross: function(images, clipboardPlainText, targetNodeId, isCut) {
            api.postMessage({ type: 'copyImagesCross', images: images, clipboardPlainText: clipboardPlainText, targetNodeId: targetNodeId, isCut: !!isCut });
        },
        // FR-XP-02 (sprint 20260808-000219): md 範囲選択 copy → outliner paste の一括解決依頼。
        // host が複製 + 行→node 変換して pasteMdIntoOutlinerResult を返す（単一 postback）。
        pasteMdIntoOutliner: function(mdText, sourceContext, targetNodeId, isCut) {
            api.postMessage({ type: 'pasteMdIntoOutliner', mdText: mdText, sourceContext: sourceContext, targetNodeId: targetNodeId, isCut: !!isCut });
        },
        saveOutlinerClipboard: function(plainText, isCut, nodes) {
            api.postMessage({ type: 'saveOutlinerClipboard', plainText: plainText, isCut: isCut, nodes: nodes });
        },
        setPageDir: function() {
            api.postMessage({ type: 'setPageDir' });
        },
        // spec 20261207-1302-outliner-db-link: DB リンク列の相手の候補（返事は outlinerDbLinkCandidatesResult）と、列の相手のノードの一覧
        // （known = 覚えた stamp・selfPath = この outliner の .out。返事は outlinerDbLinkResolved）。outliner-host-bridge.js と同じ口
        requestDbLinkCandidates: function(requestId, selfPath) {
            api.postMessage({ type: 'outlinerDbLinkCandidates', requestId: requestId, selfPath: selfPath || null });
        },
        resolveDbLinkTargets: function(requestId, urls, known, selfPath) {
            api.postMessage({ type: 'outlinerDbLinkResolve', requestId: requestId, urls: urls || [], known: known || {}, selfPath: selfPath || null });
        },
        // spec 20261211-1033-db-relations-two-way: DB リンク（双方向）のつながりの頼み（type は outlinerDbRelations / outlinerDbRelationEdit /
        // outlinerDbRelationCreate / outlinerDbRelationDelete / outlinerDbRelationMigrate — 返事は type + 'Result'）。outliner-host-bridge.js と同じ口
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
        // v0.207.96: Streaming D&D for files > 50MB.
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

        // Outlinerノード画像操作
        saveOutlinerImage: function(nodeId, dataUrl, fileName) {
            api.postMessage({ type: 'saveOutlinerImage', nodeId: nodeId, dataUrl: dataUrl, fileName: fileName });
        },
        setOutlinerImageDir: function() { /* no-op in notes — auto-managed */ },
        getOutlinerImageDir: function() { /* no-op in notes — auto-managed */ },

        // Daily Notes ナビゲーション（outliner.jsから呼び出し）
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
        // FR-OL-COPYPATH-1: file 添付ノードの絶対 path を OS clipboard にコピー (Notes mode)
        copyAttachedFilePath: function(nodeId) {
            api.postMessage({ type: 'copyAttachedFilePath', nodeId: nodeId });
        },
        // v0.207.48: 複数ノードの添付ファイル絶対 path を改行区切りでコピー (Notes mode)
        copyAttachedFilePaths: function(nodeIds) {
            api.postMessage({ type: 'copyAttachedFilePaths', nodeIds: nodeIds });
        },
        // キャンバスのノードの「キャンバスのパスをコピー」（2026-12-17 ユーザー依頼 — .canvas の絶対パス。host は copyNodePaths の canvas の道）。
        // Notes には page / file の混ざった「パスをコピー」（copyNodePaths の口）は出さない — md パス・ファイルパスのコピーがある（ユーザーの判断 2026-12-17）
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

        // Note-level sidepanel md width / TOC width 永続化 (outline.note 共通)
        notesSaveSidePanelWidth: function(width) {
            api.postMessage({ type: 'notesSetSidePanelWidth', width: width });
        },
        notesSaveSidePanelOutlineWidth: function(width) {
            api.postMessage({ type: 'notesSetSidePanelOutlineWidth', width: width });
        },

        // タスクモード: 完了タスクを Daily Notes へ archive (今日の date node 配下に追加)
        archiveTasks: function(subtrees) {
            flushOutlinerSync();
            api.postMessage({ type: 'notesArchiveTasks', subtrees: subtrees });
        },

        showInfoMessage: function(text) {
            api.postMessage({ type: 'showInfoMessage', text: text });
        },

        postDailyNotes: function(type, dayOffset, currentDate) {
            if (window.Outliner && window.Outliner.flushSync) {
                window.Outliner.flushSync();
            }
            if (type === 'notesNavigateToDate') {
                api.postMessage({ type: 'notesNavigateToDate', targetDate: dayOffset }); // dayOffset = date string
            } else {
                api.postMessage({ type: type, dayOffset: dayOffset || 0, currentDate: currentDate || null });
            }
        }
    });

    // ── Outliner即時同期ヘルパー ──
    // ファイル切替前に未保存のoutlinerデータを即座にsyncする
    function flushOutlinerSync() {
        if (window.Outliner && window.Outliner.flushSync) {
            window.Outliner.flushSync();
        }
    }

    // ── ADR-008: Notes メインペイン Markdown 用ブリッジ ──
    // editor.js (EditorInstance) と互換のインターフェース。
    // 既存の outliner / sidepanel 経路には触らない。
    // 画像/ファイル保存先は _notes_md/{images,files}/ で共通管理。
    window.notesMarkdownHostBridge = Object.assign({}, shared, {
        // §4m (2026-08-10 TC-RG-02): sidepanel 委譲メソッドは outlinerHostBridge ブロックと**対で定義**
        // （Notes の _mainHost は面によって別物。片方欠落 = typeof ガード silent no-op — 追報①クラス）。
        // main md 画面の sidepanel への tree-md D&D はこの定義が無く不達だった（TC-RG-02 が検出）。
        linkMdAsSubpageForSidePanel: function(filePath, mdFileId, sidePanelFilePath) {
            api.postMessage({ type: 'linkMdAsSubpage', filePath: filePath, mdFileId: mdFileId || null, sidePanelFilePath: sidePanelFilePath });
        },
        // Markdown 編集の auto-save: outline.note 構造内の現在の .md ファイルへ書き込み
        syncContent: function(markdown) {
            api.postMessage({
                type: 'notesSaveCurrentMd',
                content: markdown,
                fileChangeId: currentFileChangeId,
            });
        },
        save: function() {
            api.postMessage({ type: 'save' });
        },
        reportEditingState: function(editing) {
            api.postMessage({ type: 'editingStateChanged', editing: editing });
        },
        requestInsertLink: function(text) {
            api.postMessage({ type: 'insertLink', text: text });
        },
        openInTextEditor: function() {
            api.postMessage({ type: 'openInTextEditor' });
        },
        copyFilePath: function() {
            api.postMessage({ type: 'copyFilePath' });
        },
        // FR-PDF-08: Notes メインペイン md の PDF export。既定 targetHint 'main-md'（shared factory の
        // 'sidepanel-md' を override）。sidepanel header 経路は host.exportPdf('sidepanel-md') で明示上書き。
        exportPdf: function(targetHint) {
            api.postMessage({ type: 'exportPdf', targetHint: targetHint || 'main-md' });
        },
        // v0.207.86: cmd+/ → Add Page を Notes 内 .md でも有効化。
        // standalone editor の createPageAuto と同じ semantics で
        // <_notes_md>/pages/<unique>.md を作成して相対 path を返す。
        createPageAtPath: function() { /* no-op (legacy action panel flow) */ },
        createPageAuto: function() {
            api.postMessage({
                type: 'notesMdCreatePageAuto',
                filePath: window.notesMarkdownHostBridge.filePath || '',
            });
        },
        updatePageH1: function(relativePath, h1Text) {
            api.postMessage({
                type: 'notesMdUpdatePageH1',
                filePath: window.notesMarkdownHostBridge.filePath || '',
                relativePath: relativePath,
                h1Text: h1Text,
            });
        },

        // v0.207.86: Notes 内 .md からのリンククリック動作を override。
        // shared.openLink (= openExternalLink → vscode.env.openExternal) は相対 path を URL として
        // 解釈しようとして「No application found to open URL」になるため、
        // notes md 専用のメッセージで filePath コンテキストを backend に渡し、
        // - plain click  → sidepanel で開く
        // - cmd/ctrl+click → 新タブ standalone editor で開く
        // で route する。http / fractal:// / # anchor 等の特殊 href は backend で個別処理。
        // outliner node paste の添付複製 (sprint 20260727-124904 TASK-B5): factory shared 版は
        // sidePanelFilePath 引数前提で、note md メインペインでは undefined になり
        // notes-message-handler の guard で silent no-op だった (paste 不能バグ)。
        // note md では自分の filePath を宛先として畳む (openLink 等と同型の override)。
        // FR-MDM-01 (sprint 20260818-183407): note md メインペインは自分の filePath を宛先として畳む
        // （shared factory 版は sidePanelFilePath 引数前提 — pasteOutlinerNodesWithAssets と同型の override）。
        copyLinkPath: function(href, kind) {
            api.postMessage({
                type: 'copyLinkPath',
                href: href,
                kind: kind,
                sidePanelFilePath: window.notesMarkdownHostBridge.filePath || '',
            });
        },
        // FR-MDM-03 (sprint 20260818-183407): 同上 — 自 filePath 畳み override
        copyMdWithFullPaths: function(markdown) {
            api.postMessage({
                type: 'copyMdWithFullPaths',
                markdown: markdown,
                sidePanelFilePath: window.notesMarkdownHostBridge.filePath || '',
            });
        },
        // md リンクの Reveal in Finder / 選択範囲の Export — 同上（自 filePath 畳み override）
        // 第 3 引数（SidePanelHostBridge 経由の sidepanel md）があればそれを宛先にする
        revealLinkTarget: function(href, kind, sidePanelFilePath) {
            api.postMessage({
                type: 'revealLinkTarget', href: href, kind: kind,
                sidePanelFilePath: sidePanelFilePath || window.notesMarkdownHostBridge.filePath || '',
            });
        },
        exportMdSelectionBundle: function(markdown, options, sidePanelFilePath) {
            api.postMessage({
                type: 'exportMdSelectionBundle', markdown: markdown, options: options,
                sidePanelFilePath: sidePanelFilePath || window.notesMarkdownHostBridge.filePath || '',
            });
        },
        exportMdSelectionFolder: function(markdown, sidePanelFilePath) {
            api.postMessage({
                type: 'exportMdSelectionFolder', markdown: markdown,
                sidePanelFilePath: sidePanelFilePath || window.notesMarkdownHostBridge.filePath || '',
            });
        },
        // FR-MDM-02 (sprint 20260818-183407): 同上 — destination='main-md'（sidepanel へ転送させない）
        duplicateLinkEntity: function(href, kind) {
            api.postMessage({
                type: 'duplicateLinkEntity',
                href: href,
                kind: kind,
                sidePanelFilePath: window.notesMarkdownHostBridge.filePath || '',
                destination: 'main-md',
            });
        },
        pasteOutlinerNodesWithAssets: function(plainText, nodes, _sidePanelFilePath, isCut) {
            api.postMessage({
                type: 'pasteOutlinerNodesWithAssets',
                plainText: plainText,
                nodes: nodes,
                isCut: !!isCut,   // W9
                sidePanelFilePath: window.notesMarkdownHostBridge.filePath || '',
                // FR-PDB-01 (sprint 20260818-183407): 結果の宛先札 = main-md
                // （sidepanel へ転送させない。下の pasteWithAssetCopy と同型）。
                destination: 'main-md',
            });
        },
        // FR-XP-01 (sprint 20260808-000219): md-copy paste の添付複製。上の
        // pasteOutlinerNodesWithAssets と同型の穴 — shared factory 版は sidePanelFilePath
        // 引数前提で、note md メインペインでは undefined → notes-message-handler の guard で
        // silent no-op だった。自分の filePath を宛先として畳み、結果の宛先札は main-md
        // （sidepanel へ転送させない。outliner.js の pasteWithAssetCopyResult 転送 switch が見る）。
        pasteWithAssetCopy: function(markdown, sourceContext) {
            api.postMessage({
                type: 'pasteWithAssetCopy',
                markdown: markdown,
                sourceContext: sourceContext,
                sidePanelFilePath: window.notesMarkdownHostBridge.filePath || '',
                destination: 'main-md',
            });
        },
        openLink: function(href) {
            api.postMessage({
                type: 'notesMdOpenLink',
                filePath: window.notesMarkdownHostBridge.filePath || '',
                href: href,
            });
        },
        openLinkInTab: function(href) {
            api.postMessage({
                type: 'notesMdOpenLinkInTab',
                filePath: window.notesMarkdownHostBridge.filePath || '',
                href: href,
            });
        },
        // v0.207.88: notes md ヘッダーの「新タブで開く」ボタン → 現在編集中の .md を
        // standalone customEditor で開き直す。sidepanel の side-panel-open-tab と同じ semantics。
        openInNewTab: function() {
            api.postMessage({
                type: 'notesMdOpenSelfInNewTab',
                filePath: window.notesMarkdownHostBridge.filePath || '',
            });
        },

        // 画像保存: _notes_md/images/ に保存する (v0.207.82: md ファイルは _notes_md/ 直下にあるため
        // 相対パスは images/<fileName>)
        // v0.207.80: editor.js は cmd+v / D&D 等で host.saveImageAndInsert(dataUrl[, fileName])
        // を呼ぶため、これも notesMd 経路へ転送する (sidepanel 共通版は sidePanelFilePath
        // 必須で undefined だと message-handler が silent no-op になっていた)。
        saveImage: function(dataUrl, fileName) {
            api.postMessage({ type: 'notesMdSaveImage', dataUrl: dataUrl, fileName: fileName });
        },
        saveImageAndInsert: function(dataUrl, fileName) {
            api.postMessage({ type: 'notesMdSaveImage', dataUrl: dataUrl, fileName: fileName });
        },
        readAndInsertImage: function(filePath) {
            api.postMessage({ type: 'notesMdReadAndInsertImage', filePath: filePath });
        },
        saveFileToDir: function(dataUrl, fileName) {
            api.postMessage({ type: 'notesMdSaveFile', dataUrl: dataUrl, fileName: fileName });
        },
        saveFileAndInsert: function(dataUrl, fileName) {
            api.postMessage({ type: 'notesMdSaveFile', dataUrl: dataUrl, fileName: fileName });
        },
        readAndInsertFile: function(filePath) {
            api.postMessage({ type: 'notesMdReadAndInsertFile', filePath: filePath });
        },
        // FR-B07: Notes md メインペインの .md D&D → subpage 登録（files/ 添付にしない）
        saveMdAsSubpage: function(dataUrl, fileName) {
            api.postMessage({ type: 'notesMdSaveMdAsSubpage', dataUrl: dataUrl, fileName: fileName });
        },
        readAndInsertMdAsSubpage: function(filePath) {
            api.postMessage({ type: 'notesMdReadMdAsSubpage', filePath: filePath });
        },
        // 2026-09-05 FR-DFI-02: md 面へのフォルダ drop（Explorer）— host がディレクトリを展開して droppedPathsResolved で返す
        resolveDroppedPaths: function(paths, requestId) {
            api.postMessage({ type: 'resolveDroppedPaths', paths: paths || [], requestId: requestId });
        },
        // FR-B09 (TASK-08): ファイルツリー md item → md editor D&D。既存 md へコピーせずリンクのみ。
        // US-09: mdFileId も渡し、host がツリーから md エントリを除去（真の subpage 化・ファイル実体不変）
        linkMdAsSubpage: function(filePath, mdFileId) {
            api.postMessage({ type: 'notesMdLinkMdAsSubpage', filePath: filePath, mdFileId: mdFileId || null });
        },
        // FR-TF-06a (§4f): ツリー file item → 開いている md editor 本文へ添付（コピーなし・リンクのみ）。
        // editor.js の tree-file drop 分岐が targetHost.attachTreeFileToMd(id) で呼ぶ。
        // main md 経路は sidePanelFilePath 省略 → host は currentFile 宛てに解決。
        // sidepanel 経路は SidePanelHostBridge の委譲が第 2 引数に this.filePath を渡す。
        // FR-MSEL-04 / NFR-MSEL-02 (TASK-35): 複数選択は **1 回の呼び出しで items 配列**を渡す
        // （N 回呼ぶと host 側の件数ゲートを構造的に迂回する — reviewer iteration 2 SEC-3）。
        // 🔴 両ブロック（outlinerHostBridge / notesMarkdownHostBridge）に**対で定義**する
        //（片方だけだと SidePanelHostBridge の typeof ガードで silent no-op — TC-RG-02 が番人）。
        linkMdAsSubpageBatch: function(items, sidePanelFilePath) {
            api.postMessage({ type: 'linkMdAsSubpageBatch', items: items || [], sidePanelFilePath: sidePanelFilePath || null });
        },
        attachTreeFileToMdBatch: function(ids, sidePanelFilePath) {
            api.postMessage({ type: 'attachTreeFileToMdBatch', ids: ids || [], sidePanelFilePath: sidePanelFilePath || null });
        },
        // §4-2 rev2（TASK-45）: 種別混在（md + file）の結合 batch — 件数ゲートを合計で 1 回効かせる
        attachTreeItemsToMdBatch: function(items, sidePanelFilePath) {
            api.postMessage({ type: 'attachTreeItemsToMdBatch', items: items || [], sidePanelFilePath: sidePanelFilePath || null });
        },
        attachTreeFileToMd: function(id, sidePanelFilePath) {
            api.postMessage({ type: 'attachTreeFileToMd', id: id, sidePanelFilePath: sidePanelFilePath || null });
        },
        // FR-TF-19 (§4m 2026-08-10): outliner 📎/page node・md 📎/subpage リンク → md editor D&D の
        // 受け 4 メソッド。sidePanelFilePath 省略 = main md（host が currentFile 宛て解決）。
        // 両ブロック（outlinerHostBridge / notesMarkdownHostBridge）に対で定義（TC-RG-02 番人）。
        attachOutNodeFileToMd: function(payload, sidePanelFilePath) {
            flushOutlinerSync();   // host は src .out を disk から読んで書き戻す（忘れると 1 操作前の状態を読む）
            api.postMessage({ type: 'attachOutNodeFileToMd', payload: payload, sidePanelFilePath: sidePanelFilePath || null });
        },
        importOutPageNodeToMd: function(payload, sidePanelFilePath) {
            flushOutlinerSync();   // host は src .out を disk から読んで書き戻す（忘れると 1 操作前の状態を読む）
            api.postMessage({ type: 'importOutPageNodeToMd', payload: payload, sidePanelFilePath: sidePanelFilePath || null });
        },
        attachMdFileLinkToMd: function(payload, sidePanelFilePath) {
            api.postMessage({ type: 'attachMdFileLinkToMd', payload: payload, sidePanelFilePath: sidePanelFilePath || null });
        },
        linkMdSubpageToMd: function(payload, sidePanelFilePath) {
            api.postMessage({ type: 'linkMdSubpageToMd', payload: payload, sidePanelFilePath: sidePanelFilePath || null });
        },
        // W3: md の 📎 / subpage リンクの複数ドラッグ → md editor（payload = { sourceMdPath, items:[{kind,href,title?}] }）。
        // 配列 1 回（N 回呼ぶと host の件数ゲートを迂回する）。両ブロックに対で定義（TC-RG-02 番人）
        attachMdLinksToMdBatch: function(payload, sidePanelFilePath) {
            api.postMessage({ type: 'attachMdLinksToMdBatch', payload: payload, sidePanelFilePath: sidePanelFilePath || null });
        },
        // W8: outliner の複数選択 / bullet → md editor（payload = x-fractal-out-node-assets そのまま）。
        // 配列 1 回（件数ゲート + 集計通知は host）。両ブロックに対で定義（TC-RG-02 番人）
        attachOutNodeAssetsToMd: function(payload, sidePanelFilePath) {
            flushOutlinerSync();   // host は src .out を disk から読んで書き戻す（忘れると 1 操作前の状態を読む）
            api.postMessage({ type: 'attachOutNodeAssetsToMd', payload: payload, sidePanelFilePath: sidePanelFilePath || null });
        },

        // ── spec 20261208-1235-canvas-as-attachment: md のキャンバス（outlinerHostBridge ブロックと対で定義 — サイドパネルの md の _mainHost） ──
        // D6: メインペインの md の Cmd+/「キャンバスを足す」（返事は canvasCreatedAtPath）
        createCanvasAuto: function(title) {
            api.postMessage({ type: 'notesMdCreateCanvasAuto', filePath: window.notesMarkdownHostBridge.filePath || '', title: title || '' });
        },
        createCanvasAutoForSidePanel: function(sidePanelFilePath, title) {
            api.postMessage({ type: 'createCanvasAutoForSidePanel', sidePanelFilePath: sidePanelFilePath || '', title: title || '' });
        },
        requestCanvasPreview: function(requestId, fromPath, hrefs) {
            api.postMessage({ type: 'notesCanvasPreview', requestId: requestId, fromPath: fromPath || window.notesMarkdownHostBridge.filePath || '', hrefs: (hrefs || []).slice() });
        },
        openCanvasAttachment: function(href, newTab, fromPath) {
            api.postMessage({ type: 'notesOpenCanvasAttachment', fromPath: fromPath || window.notesMarkdownHostBridge.filePath || '', href: String(href || ''), newTab: !!newTab });
        },
        importOutCanvasNodeToMd: function(payload, sidePanelFilePath) {
            flushOutlinerSync();   // host は src .out を disk から読んで書き戻す（忘れると 1 操作前の状態を読む）
            api.postMessage({ type: 'importOutCanvasNodeToMd', payload: payload, sidePanelFilePath: sidePanelFilePath || null });
        },

        // v0.207.81: 画像 cmd+v が複数枚同時挿入されるバグの修正。
        // sidepanel-bridge-methods.js の onMessage は呼ばれるたびに
        // window.addEventListener('message') を新規登録する。Notes は .md ファイルを切替えるたび
        // EditorInstance を destroy → new EditorInstance するため、_legacyInit() 内の
        // host.onMessage(...) で listener が累積し、insertImageHtml broadcast を N 個のハンドラが
        // 同時受信して同じ画像を N 回挿入してしまう。
        // 解決: onMessage は単一 window listener + 最新 handler だけを保持する形に上書き。
        onMessage: (function() {
            var current = null;
            window.addEventListener('message', function(e) {
                if (current) current(e.data);
            });
            return function(handler) { current = handler; };
        })(),
    });

    // ── notes-file-panel.js 用ブリッジ ──
    window.notesHostBridge = {
        // ファイル操作
        // opts.noHistory: Recent の Back / Forward からの open（host は Recent に記録しない — spec 20261027-1142 D3）
        openFile: function(filePath, searchQuery, searchOccurrence, opts) {
            flushOutlinerSync();
            api.postMessage({
                type: 'notesOpenFile',
                filePath: filePath,
                searchQuery: searchQuery || null,
                searchOccurrence: typeof searchOccurrence === 'number' ? searchOccurrence : null,
                noHistory: (opts && opts.noHistory) ? true : undefined,
            });
        },
        // sprint 20260725: 左ツリー右クリック「Open in new tab」→ webview 内タブで開く（md/.out 両対応）
        openFileInTab: function(filePath) {
            api.postMessage({ type: 'notesOpenFileInTab', filePath: filePath });
        },
        // FR-FTB-01 / FR-CT-04 / FR-TF-10 rev (sprint 20260906-024639): tree の file item を
        // 新規タブ（kind='file'）で開く。**id のみ送る**（絶対パスは host が唯一の解決者 = ADRL-0021 Decision 2）。
        // 置き場は note tree bridge（ADRL-0021 Decision 5 の factory は sidepanel/outliner bridge family が
        // 対象で tree bridge は別系統 — 既存 openFileInTab と同じ 2 点登録の precedent）。
        openTreeFileInTab: function(id) {
            api.postMessage({ type: 'notesOpenTreeFileInTab', id: id });
        },
        // sprint 20260724-063158 (FR-TP-06): タブ右クリック「Open in VS Code Tab」→ standalone で開く
        openInVscodeTab: function(filePath) {
            api.postMessage({ type: 'notesOpenInVscodeTab', filePath: filePath });
        },
        // sprint 20260723-233506: webview 内マルチタブの host 協調（named bridge・NFR-TAB-04）
        flushActive: function() {
            api.postMessage({ type: 'notesFlushActive' });
        },
        restoreSidePanel: function(filePath) {
            api.postMessage({ type: 'notesRestoreSidePanel', filePath: filePath });
        },
        closeSidePanelForTab: function() {
            api.postMessage({ type: 'sidePanelClosed' });
        },
        createFile: function(title, parentId, afterId) {
            api.postMessage({ type: 'notesCreateFile', title: title, parentId: parentId || null, afterId: afterId || null });
        },
        // ADR-008: 新規 Markdown ファイル作成
        createMarkdownFile: function(title, parentId, afterId) {
            api.postMessage({ type: 'notesCreateMarkdownFile', title: title, parentId: parentId || null, afterId: afterId || null });
        },
        // ── spec 20261201-1713-canvas: キャンバス（notes-canvas-dispatcher.js が使う。filePath = 開いている canvas） ──
        createCanvasFile: function(title, parentId, afterId) {
            api.postMessage({ type: 'notesCreateCanvasFile', title: title, parentId: parentId || null, afterId: afterId || null });
        },
        // baseHash = webview が元にした中身の指紋（canvas-model.hashText）。host は今の中身と違えば書かずに読み直させる
        saveCanvas: function(filePath, content, baseHash) {
            api.postMessage({ type: 'notesSaveCanvas', filePath: filePath, content: content, baseHash: typeof baseHash === 'string' ? baseHash : null });
        },
        resolveCanvasLinks: function(filePath, urls) {
            api.postMessage({ type: 'notesResolveCanvasLinks', filePath: filePath, urls: (urls || []).slice() });
        },
        // D7: ダブルクリック = 既存の openLink（fractal:// は In-App リンクの解決へ）。
        // D2: リンクカードは In-App リンクだけ — 汎用の openLink はほかの scheme を OS で開くので fractal:// 以外は送らない
        openCanvasLink: function(href) {
            if (!/^fractal:\/\//.test(String(href || ''))) { return; }
            api.postMessage({ type: 'openLink', href: href });
        },
        // D7: Cmd/Ctrl+クリック = webview 内の新しいタブ
        openCanvasLinkInNewTab: function(href) {
            api.postMessage({ type: 'notesOpenCanvasLinkInNewTab', href: href });
        },
        // spec 20261211-0047-canvas-sidepanel-open D1 / D2: リンクカードの「サイドパネルで開く」・Cmd/Ctrl+/（md = サイドパネルの md・
        // ツリーの添付 = サイドパネルのビューア — host が実体を引く）。fractal:// だけ（D2 と同じ）
        openCanvasLinkInSidePanel: function(href) {
            if (!/^fractal:\/\//.test(String(href || ''))) { return; }
            api.postMessage({ type: 'notesOpenCanvasLinkInSidePanel', href: href });
        },
        // opts.asFile（spec 20261207-0011-canvas-round2 D1）= 画像でないファイル — host が note の files/ へ写してファイルのカードにする
        saveCanvasImage: function(filePath, requestId, dataUrl, fileName, opts) {
            var m = { type: 'notesSaveCanvasImage', filePath: filePath, requestId: requestId, dataUrl: dataUrl, fileName: fileName };
            if (opts && opts.asFile) { m.asFile = true; }
            api.postMessage(m);
        },
        resolveCanvasPastePaths: function(filePath, requestId, paths) {
            api.postMessage({ type: 'notesResolveCanvasPastePaths', filePath: filePath, requestId: requestId, paths: (paths || []).slice() });
        },
        // round2 D3: ファイルのカードのダブルクリック（src は canvas の中身 — host が note の files/ の中か確かめてから開く）
        openCanvasFile: function(filePath, src) {
            api.postMessage({ type: 'notesOpenCanvasFile', filePath: filePath, src: String(src || '') });
        },
        // spec 20261211-0047-canvas-sidepanel-open D1 / D2: ファイルのカードの「新しいタブで開く」（webview 内のタブ）・「サイドパネルで開く」・
        // Cmd/Ctrl+/（サイドパネルのビューア）。src の検査は notesOpenCanvasFile と同じ（host — canvasFileCardTarget）
        openCanvasFileInNewTab: function(filePath, src) {
            api.postMessage({ type: 'notesOpenCanvasFileInNewTab', filePath: filePath, src: String(src || '') });
        },
        openCanvasFileInSidePanel: function(filePath, src) {
            api.postMessage({ type: 'notesOpenCanvasFileInSidePanel', filePath: filePath, src: String(src || '') });
        },
        // round2: ファイルのカードの実体があるか（返事は canvasFilesResolved）
        resolveCanvasFiles: function(filePath, srcs) {
            api.postMessage({ type: 'notesResolveCanvasFiles', filePath: filePath, srcs: (srcs || []).slice() });
        },
        // round2 D5: 右クリック・つなぐ候補の「リンクを置く」のポップアップの候補（選ぶ・置くのは canvas。返事は canvasLinkCandidates）
        requestCanvasLinkCandidates: function(filePath, requestId) {
            api.postMessage({ type: 'notesCanvasLinkCandidates', filePath: filePath, requestId: requestId });
        },
        // spec 20261207-1143-canvas-icon-libraries: パレットの「アイコン」の一覧（返事は canvasIcons）・選んだアイコンを note の images/ へ写す
        //（返事は canvasIconPlaced）・アイコン集の画面を開く（spec 20261216-0347-icon-library-manager D6）
        requestCanvasIcons: function(filePath, requestId) {
            api.postMessage({ type: 'notesCanvasIcons', filePath: filePath, requestId: requestId });
        },
        // 一覧の見本の画像（返事は canvasIconThumbs）
        requestCanvasIconThumbs: function(filePath, requestId, items) {
            api.postMessage({ type: 'notesCanvasIconThumbs', filePath: filePath, requestId: requestId, items: (items || []).slice() });
        },
        placeCanvasIcon: function(filePath, requestId, library, iconPath) {
            api.postMessage({ type: 'notesPlaceCanvasIcon', filePath: filePath, requestId: requestId, library: String(library || ''), path: String(iconPath || '') });
        },
        openCanvasIconManager: function() {
            api.postMessage({ type: 'notesOpenCanvasIconManager' });
        },
        // spec 20261208-1211-canvas-selection-image: 書き出しに埋め込む画像（返事は canvasExportImages）・選んだもの・全体の画像のコピー / 保存（返事は canvasImageExported）。
        // payload の mode は 'copy' | 'save' | 'pdf'（spec 20261213-2155-canvas-export-whole D4 — PDF として保存: svg だけ。error 'browser' / 'pdf-failed' /
        // 'pdf-timeout' / 'busy'）
        requestCanvasExportImages: function(filePath, requestId, srcs) {
            api.postMessage({ type: 'notesCanvasExportImages', filePath: filePath, requestId: requestId, srcs: (srcs || []).slice() });
        },
        exportCanvasImage: function(filePath, requestId, payload) {
            var p = payload || {};
            api.postMessage({ type: 'notesExportCanvasImage', filePath: filePath, requestId: requestId, mode: p.mode, png: p.png, svg: p.svg, name: p.name });
        },
        deleteFile: function(filePath) {
            api.postMessage({ type: 'notesDeleteFile', filePath: filePath });
        },
        renameTitle: function(filePath, newTitle) {
            api.postMessage({ type: 'notesRenameTitle', filePath: filePath, newTitle: newTitle });
        },
        // FR-NT-02: note フォルダ全体のタイトルを保存
        setNoteTitle: function(title) {
            api.postMessage({ type: 'notesSetNoteTitle', title: title });
        },
        // FR-MV-01: Notes タブの項目を別 Note へ移動 (QuickPick は host 側)
        moveToOtherNote: function(itemId) {
            api.postMessage({ type: 'notesMoveToOtherNote', itemId: itemId });
        },
        togglePanel: function(collapsed) {
            api.postMessage({ type: 'notesTogglePanel', collapsed: collapsed });
        },
        // spec 20261027-1142 D6: main md の outline 開閉を note ごとに覚える
        saveMdOutlineOpen: function(open) {
            api.postMessage({ type: 'notesSaveMdOutlineOpen', open: !!open });
        },

        // フォルダ操作
        createFolder: function(title, parentId, afterId) {
            api.postMessage({ type: 'notesCreateFolder', title: title, parentId: parentId || null, afterId: afterId || null });
        },
        deleteFolder: function(folderId) {
            api.postMessage({ type: 'notesDeleteFolder', folderId: folderId });
        },
        renameFolder: function(folderId, newTitle) {
            api.postMessage({ type: 'notesRenameFolder', folderId: folderId, newTitle: newTitle });
        },
        toggleFolder: function(folderId) {
            api.postMessage({ type: 'notesToggleFolder', folderId: folderId });
        },

        // D&D 移動
        moveItem: function(itemId, targetParentId, index) {
            api.postMessage({ type: 'notesMoveItem', itemId: itemId, targetParentId: targetParentId, index: index });
        },

        // FR-TMV-01 (TASK-87): 複数選択の一括移動（1 メッセージ = 1 保存）
        moveItems: function(itemIds, targetParentId, index) {
            api.postMessage({ type: 'notesMoveItems', itemIds: itemIds, targetParentId: targetParentId, index: index });
        },

        // v11: アイテム色設定
        setItemColor: function(itemId, color) {
            api.postMessage({ type: 'notesSetItemColor', itemId: itemId, color: color });
        },

        // v0.207.36: お気に入り toggle
        toggleFavorite: function(fileId) {
            api.postMessage({ type: 'notesToggleFavorite', fileId: fileId });
        },

        // v0.207.77: D&D — Notes 内 .md を .out item にドロップして import
        // FR-MSEL-04 / NFR-MSEL-02 (TASK-35): 複数選択は配列 1 回（host 側で件数ゲート）
        notesImportMdIntoOutBatch: function(mdFileIds, targetOutId, targetNodeId, position) {
            flushOutlinerSync();   // CAA-AC-4 flush: host はこの .out を disk から読んで書き戻す（未送信の編集を先に送る — 忘れると直前の編集が消える）
            api.postMessage({
                type: 'notesImportMdIntoOutBatch', mdFileIds: mdFileIds || [], targetOutId: targetOutId,
                targetNodeId: targetNodeId || null, position: position || null,
            });
        },
        // §4-2 rev2（TASK-45）: 種別混在（md + file）の結合 batch — items = [{kind, id, filePath}]（seq 順）
        notesImportTreeItemsBatch: function(items, outFileId, targetNodeId, position) {
            flushOutlinerSync();   // CAA-AC-4 flush: host はこの .out を disk から読んで書き戻す（未送信の編集を先に送る — 忘れると直前の編集が消える）
            api.postMessage({
                type: 'notesImportTreeItemsBatch', items: items || [], outFileId: outFileId,
                targetNodeId: targetNodeId || null, position: position || null,
            });
        },
        notesImportMdIntoOut: function(mdFileId, targetOutId, targetNodeId, position) {
            // FR-TF-14 (2026-08-10): targetNodeId/position は任意（省略時 = 従来の rootIds 先頭 unshift）
            flushOutlinerSync();   // CAA-AC-4 flush: host はこの .out を disk から読んで書き戻す（未送信の編集を先に送る — 忘れると直前の編集が消える）
            api.postMessage({ type: 'notesImportMdIntoOut', mdFileId: mdFileId, targetOutId: targetOutId, targetNodeId: targetNodeId ?? null, position: position ?? null });
        },
        // spec 20261208-1235-canvas-as-attachment D8: ツリーのキャンバス → outliner の drop 位置 / ツリーの .out 行（notesImportMdIntoOut の
        // キャンバス版 — 同じ note = ノードのキャンバスにしてツリーから外す。複数・md と混ざったときは notesImportTreeItemsBatch）
        notesImportCanvasIntoOut: function(canvasId, targetOutId, targetNodeId, position) {
            flushOutlinerSync();
            api.postMessage({ type: 'notesImportCanvasIntoOut', canvasId: canvasId, targetOutId: targetOutId, targetNodeId: targetNodeId ?? null, position: position ?? null });
        },
        // D8: outliner のキャンバスのノード → ツリー（notesImportOutPageNodeAsMd のキャンバス版。値は host が disk のノードから読む）
        notesImportOutCanvasNodeToTree: function(payload, parentId, index) {
            flushOutlinerSync();
            api.postMessage({ type: 'notesImportOutCanvasNodeToTree', payload: payload, parentId: parentId || null, index: index || 0 });
        },

        // TASK-19: md editor 内 subpage リンク → ツリー D&D（host が href を sourceMd 基準で解決）
        notesRegisterSubpageFromMd: function(payload, parentId, index) {
            api.postMessage({ type: 'notesRegisterSubpageFromMd', payload: payload, parentId: parentId, index: index });
        },

        // FR-T01: Finder / VS Code Explorer から .md をツリーに D&D → 新 id で複製登録。
        // items = 種別付き配列 [{kind:'md', name, content}]（webview が FileReader で読み込み済み）。
        notesRegisterExternalMd: function(items, parentId, index) {
            api.postMessage({ type: 'notesRegisterExternalMd', items: items, parentId: parentId || null, index: index || 0 });
        },

        // FR-TF-17 (§4k): VS Code Explorer uri-list drop — uris[] を host へ送り fs 直読みで登録
        // （FileReader 非経由 = 50MB cap なし。md/file 振り分けは host 側）。
        notesRegisterExternalUris: function(uris, parentId, index) {
            api.postMessage({ type: 'notesRegisterExternalUris', uris: uris, parentId: parentId || null, index: index || 0 });
        },

        // v0.207.77: D&D — outliner page-node を Notes panel にドロップして .md として登録
        notesImportOutPageNodeAsMd: function(payload, parentId, index) {
            flushOutlinerSync();
            api.postMessage({
                type: 'notesImportOutPageNodeAsMd',
                payload: payload,
                parentId: parentId || null,
                index: index || 0,
            });
        },

        // node-move-to-other-outliner: outliner node（サブツリー）を別 .out に move。
        // flushOutlinerSync で src .out の disk を最新化してから host に依頼（host は disk を権威に解決）。
        notesMoveOutNodeSubtreeIntoOut: function(payload, targetOutFilePath) {
            flushOutlinerSync();
            api.postMessage({
                type: 'notesMoveOutNodeSubtreeIntoOut',
                payload: payload,
                targetOutFilePath: targetOutFilePath,
            });
        },
        // 2026-09-04（rc.7 手動テスト）: note tree の `.out` / md item を drop 先にする新経路
        // tree md item → tree md item（中央帯）: subpage リンク（disk 直書き）+ tree 除去
        notesLinkMdIntoMd: function(dragItemId, targetMdId) {
            api.postMessage({ type: 'notesLinkMdIntoMd', dragItemId: dragItemId, targetMdId: targetMdId });
        },
        // outliner node（複数可）→ tree md item（中央帯）: 添付を対象 md へリンク化 + node から外す
        notesAttachOutNodeAssetsToMdItem: function(payload, targetMdId) {
            flushOutlinerSync();
            api.postMessage({ type: 'notesAttachOutNodeAssetsToMdItem', payload: payload, targetMdId: targetMdId });
        },
        // md editor の subpage / 📎 リンク → tree `.out` item（中央帯）: page / file node を root 先頭へ
        notesImportMdLinkIntoOutItem: function(payload, kind, targetOutId) {
            flushOutlinerSync();   // CAA-AC-4 flush: host はこの .out を disk から読んで書き戻す（未送信の編集を先に送る — 忘れると直前の編集が消える）
            api.postMessage({ type: 'notesImportMdLinkIntoOutItem', payload: payload, kind: kind, targetOutId: targetOutId });
        },
        // md editor の subpage / 📎 リンク → tree md item（中央帯）: 対象 md へリンクを移す
        notesLinkMdLinkIntoMdItem: function(payload, kind, targetMdId) {
            api.postMessage({ type: 'notesLinkMdLinkIntoMdItem', payload: payload, kind: kind, targetMdId: targetMdId });
        },
        // W3: md リンクの複数ドラッグ → ツリー（root / 余白 / 行の前後）・md 行・.out 行（どれも配列 1 回）
        notesRegisterFromMdLinksBatch: function(payload, parentId, index) {
            api.postMessage({ type: 'notesRegisterFromMdLinksBatch', payload: payload, parentId: parentId, index: index });
        },
        linkMdLinksIntoMdItemBatch: function(payload, targetMdId) {
            api.postMessage({ type: 'linkMdLinksIntoMdItemBatch', payload: payload, targetMdId: targetMdId });
        },
        importMdLinksIntoOutItemBatch: function(payload, targetOutId) {
            flushOutlinerSync();   // CAA-AC-4 flush: host はこの .out を disk から読んで書き戻す（未送信の編集を先に送る — 忘れると直前の編集が消える）
            api.postMessage({ type: 'importMdLinksIntoOutItemBatch', payload: payload, targetOutId: targetOutId });
        },

        // ── FR-TF: tree file item（ext:'file'）D&D 経路（host 側 4 層配線。§8 の 11 個中 panel 側 10 個） ──
        // FR-TF click（§4 :59）: kind==='file' の click → 外部アプリで開く
        openTreeFileExternal: function(id) {
            api.postMessage({ type: 'openTreeFileExternal', id: id });
        },
        // FR-DS-05 rev.2: 検索 Files セクションの click → files/ 相対パスで外部アプリ起動
        // （台帳未登録の添付 = node📎/md📎 も開けるよう path ベース。host 側で clamp）
        openNoteFilesExternal: function(relPath, findQuery, locHint) {
            api.postMessage({ type: 'openNoteFilesExternal', relPath: relPath, findQuery: findQuery || '', locHint: locHint || '' });
        },
        // FR-TF-03 (§4b :82): ツリー file → .out item ドロップ（.out root 先頭に file node）
        notesImportFileIntoOut: function(dragItemId, targetOutId) {
            flushOutlinerSync();   // CAA-AC-4 flush: host はこの .out を disk から読んで書き戻す（未送信の編集を先に送る — 忘れると直前の編集が消える）
            api.postMessage({ type: 'notesImportFileIntoOut', dragItemId: dragItemId, targetOutId: targetOutId });
        },
        // FR-TF-04 (§4c :86): ツリー file → md item ドロップ（md 末尾に 📎 リンク追記）
        notesAttachFileIntoMd: function(dragItemId, targetMdId) {
            api.postMessage({ type: 'notesAttachFileIntoMd', dragItemId: dragItemId, targetMdId: targetMdId });
        },
        // FR-MSEL-04 rev3（2026-09-04 手動テスト (1)）: ツリー複数選択 → ツリー内 `.out` item の中央帯。
        // md → page node / file → file node を **結合 batch 1 回**（対象 .out は未オープンでも host が JSON を直接更新）。
        notesImportTreeItemsIntoOutItemBatch: function(items, targetOutId) {
            flushOutlinerSync();   // CAA-AC-4 flush: host はこの .out を disk から読んで書き戻す（未送信の編集を先に送る — 忘れると直前の編集が消える）
            api.postMessage({ type: 'notesImportTreeItemsIntoOutItemBatch', items: items || [], targetOutId: targetOutId });
        },
        // FR-MSEL-04 rev3: ツリー複数選択 → ツリー内 md item の中央帯。md → subpage リンク / file → 📎 リンクを
        // 対象 md 末尾へ追記（結合 batch 1 回・対象 md は未オープンでも disk へ直接追記 = FR-TF-04 と同じ契約）。
        attachTreeItemsIntoMdItemBatch: function(items, targetMdId) {
            api.postMessage({ type: 'attachTreeItemsIntoMdItemBatch', items: items || [], targetMdId: targetMdId });
        },
        // FR-TF-05a (§4d :92): ツリー file → outliner の node 位置に D&D（dropFilesResult 互換 postback）
        notesImportTreeFileAtPositionBatch: function(ids, outFileId, targetNodeId, position) {
            api.postMessage({
                type: 'notesImportTreeFileAtPositionBatch', ids: ids || [], outFileId: outFileId,
                targetNodeId: targetNodeId || null, position: position || null,
            });
        },
        notesImportTreeFileAtPosition: function(id, outFileId, targetNodeId, position) {
            api.postMessage({
                type: 'notesImportTreeFileAtPosition',
                id: id,
                outFileId: outFileId,
                targetNodeId: targetNodeId || null,
                position: position || null,
            });
        },
        // FR-TF-20 (§4n 2026-08-10): md 📎 file リンク / subpage リンク → outliner drop 位置に取込
        importMdFileLinkIntoOut: function(payload, outFileId, targetNodeId, position) {
            api.postMessage({ type: 'importMdFileLinkIntoOut', payload: payload, outFileId: outFileId, targetNodeId: targetNodeId || null, position: position || null });
        },
        importMdSubpageIntoOut: function(payload, outFileId, targetNodeId, position) {
            flushOutlinerSync();   // CAA-AC-4 flush: host はこの .out を disk から読んで書き戻す（未送信の編集を先に送る — 忘れると直前の編集が消える）
            api.postMessage({ type: 'importMdSubpageIntoOut', payload: payload, outFileId: outFileId, targetNodeId: targetNodeId || null, position: position || null });
        },
        // W3: md リンクの複数ドラッグ → outliner の drop 位置（配列 1 回。host が 1 本の dropFilesResult にまとめる）
        importMdLinksIntoOutBatch: function(payload, outFileId, targetNodeId, position) {
            api.postMessage({ type: 'importMdLinksIntoOutBatch', payload: payload, outFileId: outFileId, targetNodeId: targetNodeId || null, position: position || null });
        },
        // FR-TF-05b (§4e :97): outliner の file 添付 node → ツリーへ D&D（所有移し替え）。
        // node.filePath を disk から読むため flushOutlinerSync で src .out を最新化してから依頼。
        notesRegisterFileFromOutNode: function(payload, parentId, index) {
            flushOutlinerSync();
            api.postMessage({
                type: 'notesRegisterFileFromOutNode',
                payload: payload,
                parentId: parentId || null,
                index: index || 0,
            });
        },
        // FR-SND-03 (§6-2 / sprint 20260901-075849): outliner の選択 node を linkedfd へ送る。
        // レイアウト / 名前 / 資産コピーは Export folder と同一（host が runFolderExport を通す）。
        sendNodesToFolderLink: function(exportNodes, folderLinkId) {
            flushOutlinerSync();
            api.postMessage({
                type: 'sendNodesToFolderLink',
                tree: exportNodes || [],
                folderLinkId: folderLinkId,
            });
        },
        // FR-SND-01 (§6-1 / sprint 20260901-075849): linkedfd の選択（ファイル / フォルダ）を
        // Outliner の root 先頭へ送る。closure 抑止・随伴転送は Import folder と同一経路（host 側）。
        // FR-SND-02 rev2（2026-09-04 手動テスト (2)）: `outFileId` = サブメニューで選んだ送り先 `.out`（ツリー item id）。
        // 省略時は従来どおりメインペインで開いている `.out`（後方互換）。
        // 2026-09-05 R28: `targetNodeId` / `position` = outliner 面へ直接 drop したときの位置（省略 = root 先頭）
        sendFolderViewToOutliner: function(folderLinkId, relPaths, outFileId, targetNodeId, position) {
            api.postMessage({
                type: 'sendFolderViewToOutliner',
                folderLinkId: folderLinkId,
                relPaths: relPaths || [],
                outFileId: outFileId || null,
                targetNodeId: targetNodeId || null,
                position: position || null,
            });
        },
        // 2026-09-05 R24: linkedfd の entry（file）→ tree の md 行（対象 md へ移す・disk 直書き）
        folderViewMoveIntoMdItem: function(folderLinkId, relPaths, targetMdId) {
            api.postMessage({ type: 'folderViewMoveIntoMdItem', folderLinkId: folderLinkId, relPaths: relPaths || [], targetMdId: targetMdId });
        },
        // 2026-09-05 R25/R26: outliner node（複数可）→ linkedfd（tree の行 / 面）
        sendOutNodesToFolderLinkFromDrop: function(payload, folderLinkId, dstDirRelPath) {
            flushOutlinerSync();
            api.postMessage({ type: 'sendOutNodesToFolderLinkFromDrop', payload: payload, folderLinkId: folderLinkId, dstDirRelPath: dstDirRelPath || '' });
        },
        // 2026-09-05 R27: 外部フォルダ（Finder）→ note tree
        notesRegisterExternalFolder: function(payload, parentId, index) {
            api.postMessage({ type: 'notesRegisterExternalFolder', payload: payload, parentId: parentId || null, index: index || 0 });
        },
        // FR-NDA-02 (§2-4 / sprint 20260901-075849): outliner node の添付集合 → ツリーへ D&D。
        // node.images / filePath / pageId を disk から読むため flushOutlinerSync で src .out を最新化する
        // （notesRegisterFileFromOutNode と同一規約 — 忘れると 1 操作前の状態を読む）。
        notesRegisterNodeAssets: function(payload, parentId, index) {
            flushOutlinerSync();
            api.postMessage({
                type: 'notesRegisterNodeAssets',
                payload: payload,
                parentId: parentId || null,
                index: index || 0,
            });
        },
        // FR-TF-06b (§4g :106): md editor 内 📎 file リンク → ツリーへ D&D（元 md から removeFileLink）
        notesRegisterFileFromMdLink: function(payload, parentId, index) {
            api.postMessage({
                type: 'notesRegisterFileFromMdLink',
                payload: payload,
                parentId: parentId || null,
                index: index || 0,
            });
        },
        // FR-TF-10 menu（§7 :121）: Reveal in Finder（OS ファイラで選択表示）
        revealTreeFileInOS: function(id) {
            api.postMessage({ type: 'revealTreeFileInOS', id: id });
        },
        // FR-TF-10 menu（§7 :121）: Copy Path（getTreeFilePath の絶対パスを OS clipboard へ）
        copyTreeFilePath: function(id) {
            api.postMessage({ type: 'copyTreeFilePath', id: id });
        },
        // FR-TF-10 menu（§7 :122）: Delete（実体 useTrash 削除 + structure 除去）
        deleteTreeFile: function(id) {
            api.postMessage({ type: 'deleteTreeFile', id: id });
        },
        // ── FR-FLV: folder link CRUD（bridge 台帳 #1-5） ──
        // FR-FTM-01 (sprint 20260818-183407): +file ボタン
        addTreeFilesViaDialog: function() {
            api.postMessage({ type: 'addTreeFilesViaDialog' });
        },
        // FR-FTM-03 (sprint 20260818-183407): tree item の Duplicate
        duplicateTreeItem: function(id) {
            flushOutlinerSync();   // CAA-AC-4 duplicate-flush: host は .out の写しを disk から作る（未送信の編集を先に送る — 忘れると直前の編集の無い写しになる）
            api.postMessage({ type: 'duplicateTreeItem', id: id });
        },
        addFolderLink: function(parentId) {
            api.postMessage({ type: 'addFolderLink', parentId: parentId || null });
        },
        relinkFolderLink: function(id) {
            api.postMessage({ type: 'relinkFolderLink', id: id });
        },
        removeFolderLink: function(id) {
            api.postMessage({ type: 'removeFolderLink', id: id });
        },
        renameFolderLink: function(id) {
            api.postMessage({ type: 'renameFolderLink', id: id });
        },
        revealFolderLink: function(id) {
            api.postMessage({ type: 'revealFolderLink', id: id });
        },
        copyFolderLinkPath: function(id) {
            api.postMessage({ type: 'copyFolderLinkPath', id: id });
        },
        // ── FR-FLV: folder view fs 操作（bridge 台帳 #6-12） ──
        folderViewList: function(id, relPath) {
            api.postMessage({ type: 'folderViewList', id: id, relPath: relPath || '' });
        },
        folderViewClosed: function(id) {
            api.postMessage({ type: 'folderViewClosed', id: id });
        },
        folderViewOpened: function(id, opts) {
            api.postMessage({ type: 'folderViewOpened', id: id, noHistory: (opts && opts.noHistory) ? true : undefined });
        },
        historyOpenFile: function(absPath, opts) {
            api.postMessage({ type: 'historyOpenFile', filePath: absPath, noHistory: (opts && opts.noHistory) ? true : undefined });
        },
        // spec 20261027-1142-recent-history-nav D4: Back / Forward で pane='side' の entry を sidepanel に開き直す（記録しない）
        historyOpenInSidePanel: function(absPath) {
            api.postMessage({ type: 'historyOpenInSidePanel', filePath: absPath });
        },
        folderViewToggleHidden: function(id) {
            api.postMessage({ type: 'folderViewToggleHidden', id: id });
        },
        folderViewSearch: function(id, query) {
            api.postMessage({ type: 'folderViewSearch', id: id, query: query || '' });
        },
        folderViewOpen: function(id, relPath) {
            api.postMessage({ type: 'folderViewOpen', id: id, relPath: relPath || '' });
        },
        folderViewCreate: function(id, parentRelPath, kind) {
            api.postMessage({ type: 'folderViewCreate', id: id, parentRelPath: parentRelPath || '', kind: kind || 'md' });
        },
        folderViewRename: function(id, relPath, newName) {
            api.postMessage({ type: 'folderViewRename', id: id, relPath: relPath || '', newName: newName || '' });
        },
        // FR-FLV-26 (#19): 開閉状態の保存（再オープン① — webview から debounce 送信）
        folderViewStateSave: function(id, expanded) {
            api.postMessage({ type: 'folderViewStateSave', id: id, expanded: Array.isArray(expanded) ? expanded : [] });
        },
        folderViewDelete: function(id, relPath) {
            api.postMessage({ type: 'folderViewDelete', id: id, relPath: relPath || '' });
        },
        folderViewDuplicate: function(id, relPath) {
            api.postMessage({ type: 'folderViewDuplicate', id: id, relPath: relPath || '' });
        },
        folderViewMove: function(id, srcRelPath, dstDirRelPath, mode) {
            api.postMessage({
                type: 'folderViewMove', id: id, srcRelPath: srcRelPath || '', dstDirRelPath: dstDirRelPath || '',
                // ADRL-0120: 'copy' は clipboard 経路（H）だけ。未指定 = 'move'（既存呼び出しと byte 互換）
                mode: mode === 'copy' ? 'copy' : 'move',
            });
        },
        // FR-FMV-01/03 / FR-CBD-07: linkedfd 内の一括移動 / 一括複製。
        // 🔴 **配列を 1 回**渡す（webview から N 回呼ぶと host の件数ゲート checkBatchLimit を
        //    構造的に迂回する — SEC-1。既存 folderViewMoveToTreeBatch / folderViewMoveInBatch と同じ規律）。
        folderViewMoveBatch: function(id, srcRelPaths, dstDirRelPath, mode) {
            api.postMessage({
                type: 'folderViewMoveBatch', id: id,
                srcRelPaths: srcRelPaths || [], dstDirRelPath: dstDirRelPath || '',
                mode: mode === 'copy' ? 'copy' : 'move',
            });
        },
        folderViewRevealEntry: function(id, relPath) {
            api.postMessage({ type: 'folderViewRevealEntry', id: id, relPath: relPath || '' });
        },
        folderViewCopyEntryPath: function(id, relPath) {
            api.postMessage({ type: 'folderViewCopyEntryPath', id: id, relPath: relPath || '' });
        },
        // ── FR-FLV: 面間 D&D（bridge 台帳 #13-16） ──
        folderViewMoveIn: function(id, dstDirRelPath, srcKind, srcItemId) {
            api.postMessage({ type: 'folderViewMoveIn', id: id, dstDirRelPath: dstDirRelPath || '', srcKind: srcKind || '', srcItemId: srcItemId || '' });
        },
        folderViewMoveToTree: function(id, relPath, parentId, index) {
            api.postMessage({ type: 'folderViewMoveToTree', id: id, relPath: relPath || '', parentId: parentId || null, index: index || 0 });
        },
        // FR-MSEL-02/04 / NFR-MSEL-02 (§4-3b / sprint 20260901-075849 TASK-29):
        // 複数選択は **1 回の呼び出しで items 配列を渡す**（webview が N 回呼ぶと host 側の
        // 件数ゲート checkBatchLimit を構造的に迂回する — reviewer iteration 1 SEC-1）。
        // 単一版（上の 2 本）は既存 TC のため温存する。
        folderViewMoveToTreeBatch: function(id, items, parentId, index) {
            api.postMessage({
                type: 'folderViewMoveToTreeBatch', id: id,
                items: items || [], parentId: parentId || null, index: index || 0,
            });
        },
        folderViewMoveInBatch: function(id, dstDirRelPath, items) {
            api.postMessage({
                type: 'folderViewMoveInBatch', id: id,
                dstDirRelPath: dstDirRelPath || '', items: items || [],
            });
        },
        folderViewMoveIntoMd: function(id, relPath, targetMdPath) {
            api.postMessage({ type: 'folderViewMoveIntoMd', id: id, relPath: relPath || '', targetMdPath: targetMdPath || '' });
        },
        // W7: linkedfd の複数選択 → md 本文（配列 1 回。件数ゲート + 集計通知 1 回は host の runBatchTransfer）
        // W11: mode 'copy' = linkedfd の cmd+c → md の cmd+v（同じ linkedfd の md 宛てでも元を消さない）。D&D は渡さない（= 移動）
        folderViewMoveIntoMdBatch: function(id, relPaths, targetMdPath, mode) {
            var msg = { type: 'folderViewMoveIntoMdBatch', id: id, relPaths: relPaths || [], targetMdPath: targetMdPath || '' };
            if (mode === 'copy') { msg.mode = 'copy'; }
            api.postMessage(msg);
        },
        // W10/W11: ツリーの clipboard（data-fractal-tree-clip）→ md editor / outliner / ツリーの中。
        // target = { kind:'md', sidePanelFilePath } | { kind:'outliner', outFileId, targetNodeId, position } | { kind:'tree', parentId, index }
        pasteTreeClip: function(clip, target) {
            // CAA-AC-4 flush: outliner へ貼るとき — host は貼り先の .out を disk から読む（md・キャンバスへは .out を読まない）。
            // CAA-AC-4 duplicate-flush: ツリーへの Cmd+C → Cmd+V で .out を写すときも（host は写しを disk の .out から作る — Duplicate と同じ）
            var copiesOut = !!(target && target.kind === 'tree' && clip && !clip.isCut && Array.isArray(clip.items)
                && clip.items.some(function(it) { return it && it.kind === 'out'; }));
            if ((target && target.kind === 'outliner') || copiesOut) { flushOutlinerSync(); }
            api.postMessage({ type: 'pasteTreeClip', clip: clip || null, target: target || null });
        },
        // W11: md の範囲選択の clipboard → ツリー / linkedfd。target = { kind:'tree', parentId, index } | { kind:'fv', folderLinkId, dstDirRelPath }
        pasteMdClip: function(mdText, sourceContext, isCut, target) {
            api.postMessage({ type: 'pasteMdClip', mdText: mdText || '', sourceContext: sourceContext || null, isCut: !!isCut, target: target || null });
        },
        // W11: outliner の clipboard → ツリー（nodes の真実は host の OutlinerClipboardStore）
        pasteOutlinerClipToTree: function(plainText, isCut, parentId, index) {
            api.postMessage({ type: 'pasteOutlinerClipToTree', plainText: plainText || '', isCut: !!isCut, parentId: parentId || null, index: index || 0 });
        },
        // W12: linkedfd → 別の linkedfd（常に複製）
        folderViewCopyAcrossLinks: function(srcLinkId, relPaths, dstLinkId, dstDirRelPath) {
            api.postMessage({ type: 'folderViewCopyAcrossLinks', srcLinkId: srcLinkId, relPaths: relPaths || [], dstLinkId: dstLinkId, dstDirRelPath: dstDirRelPath || '' });
        },
        folderViewMoveFromMd: function(id, dstDirRelPath, href, sourceMdPath, isSubpage) {
            api.postMessage({ type: 'folderViewMoveFromMd', id: id, dstDirRelPath: dstDirRelPath || '', href: href || '', sourceMdPath: sourceMdPath || '', isSubpage: !!isSubpage });
        },
        // W3: md リンクの複数ドラッグ → linkedfd（配列 1 回。1 件ごとの移動 / 複製は host が決める）
        folderViewMoveFromMdBatch: function(id, dstDirRelPath, payload) {
            api.postMessage({ type: 'folderViewMoveFromMdBatch', id: id, dstDirRelPath: dstDirRelPath || '', payload: payload });
        },
        // FR-TF-01 (§4a :65): 外部 D&D の per-file skip（50MB 超）等の明示通知
        notifyError: function(message) {
            api.postMessage({ type: 'notifyError', message: message });
        },

        // Daily Notes
        openDailyNotes: function() {
            flushOutlinerSync();
            api.postMessage({ type: 'notesOpenDailyNotes' });
        },
        navigateDailyNotes: function(dayOffset, currentDate) {
            flushOutlinerSync();
            api.postMessage({ type: 'notesNavigateDailyNotes', dayOffset: dayOffset, currentDate: currentDate || null });
        },

        // パネル幅保存
        savePanelWidth: function(width) {
            api.postMessage({ type: 'notesSavePanelWidth', width: width });
        },

        // FR-HP: 最近開いたファイル履歴パネル（★reopen 2026-07-23: openPageFromHistory 廃止・クリックは openFile に統一）
        saveHistoryPanelCollapsed: function(collapsed) {
            api.postMessage({ type: 'notesSaveHistoryPanelCollapsed', collapsed: !!collapsed });
        },
        saveHistoryPanelHeight: function(height) {
            api.postMessage({ type: 'notesSaveHistoryPanelHeight', height: height });
        },

        // 検索
        search: function(query, options) {
            flushOutlinerSync();
            // outlinerの検索・スコープをリセット (RQ-1-2)
            if (window.Outliner && window.Outliner.resetSearchAndScope) {
                window.Outliner.resetSearchAndScope();
            }
            api.postMessage({
                type: 'notesSearch',
                query: query,
                caseSensitive: options.caseSensitive,
                wholeWord: options.wholeWord,
                useRegex: options.useRegex,
                // FR-SEF-02 (sprint 20260822-203347): ext: フィルタ（正典 parse 済み）。未指定は null = 従来不変
                exts: options.exts || null,
            });
        },
        jumpToNode: function(fileId, nodeId) {
            flushOutlinerSync();
            api.postMessage({ type: 'notesJumpToNode', fileId: fileId, nodeId: nodeId });
        },
        jumpToMdPage: function(outFileId, pageId, lineNumber, query, occurrence) {
            flushOutlinerSync();
            api.postMessage({
                type: 'notesJumpToMdPage',
                outFileId: outFileId,
                pageId: pageId,
                lineNumber: lineNumber,
                query: query,
                occurrence: occurrence,
            });
        },
        openMdFileExternal: function(filePath) {
            api.postMessage({ type: 'notesOpenMdExternal', filePath: filePath });
        },
        onSearchStart: function(handler) {
            window.addEventListener('message', function(e) {
                if (e.data && e.data.type === 'notesSearchStart') {
                    handler(e.data.searchId, e.data.query);
                }
            });
        },
        onSearchPartial: function(handler) {
            window.addEventListener('message', function(e) {
                if (e.data && e.data.type === 'notesSearchPartial') {
                    handler(e.data.searchId, e.data.result);
                }
            });
        },
        onSearchEnd: function(handler) {
            window.addEventListener('message', function(e) {
                if (e.data && e.data.type === 'notesSearchEnd') {
                    handler(e.data.searchId);
                }
            });
        },
        // FR-DS-10: 逆参照（参照元 md / node）— End 後に非同期で後追い配信される
        onSearchBacklinks: function(handler) {
            window.addEventListener('message', function(e) {
                if (e.data && e.data.type === 'notesSearchBacklinks') {
                    handler(e.data.searchId, e.data.fileId, e.data.backlinks);
                }
            });
        },

        // イベントリスナー
        onFileListChanged: function(handler) {
            window.addEventListener('message', function(e) {
                if (e.data && e.data.type === 'notesFileListChanged') {
                    // FR-NT-01: noteFolderName を第4引数で渡す (noteTitle 未設定時の既定表示)
                    handler(e.data.fileList, e.data.currentFile, e.data.structure, e.data.noteFolderName);
                }
            });
        },

        // ── S3 Sync ──

        s3Sync: function(bucketPath) {
            flushOutlinerSync();
            api.postMessage({ type: 'notesS3Sync', bucketPath: bucketPath });
        },
        s3RemoteDeleteAndUpload: function(bucketPath) {
            flushOutlinerSync();
            api.postMessage({ type: 'notesS3RemoteDeleteUpload', bucketPath: bucketPath });
        },
        s3LocalDeleteAndDownload: function(bucketPath) {
            flushOutlinerSync();
            api.postMessage({ type: 'notesS3LocalDeleteDownload', bucketPath: bucketPath });
        },
        s3SaveBucketPath: function(bucketPath) {
            api.postMessage({ type: 'notesS3SaveBucketPath', bucketPath: bucketPath });
        },
        s3GetStatus: function() {
            api.postMessage({ type: 'notesS3GetStatus' });
        },
        onS3Progress: function(handler) {
            window.addEventListener('message', function(e) {
                if (e.data && e.data.type === 'notesS3Progress') {
                    handler(e.data);
                }
            });
        },
        onS3Status: function(handler) {
            window.addEventListener('message', function(e) {
                if (e.data && e.data.type === 'notesS3Status') {
                    handler(e.data);
                }
            });
        },

        // ── Google Drive Sync（spec 20261214-0000-gdrive-sync D6・D7 — 状態は host の notesGDriveStatus・進捗は S3 と同じ notesS3Progress） ──

        gdriveGetStatus: function() {
            api.postMessage({ type: 'notesGDriveGetStatus' });
        },
        gdriveSignIn: function() {
            api.postMessage({ type: 'notesGDriveSignIn' });
        },
        gdriveSignOut: function() {
            api.postMessage({ type: 'notesGDriveSignOut' });
        },
        gdriveSync: function() {
            flushOutlinerSync();
            api.postMessage({ type: 'notesGDriveSync' });
        },
        // note に Drive のフォルダがまだ無い — Fractal/<ノート> を作って（同じ名前のノートがあれば host が聞いて）同期をはじめる
        gdriveStart: function() {
            flushOutlinerSync();
            api.postMessage({ type: 'notesGDriveStart' });
        },
        gdriveRemoteDeleteAndUpload: function() {
            flushOutlinerSync();
            api.postMessage({ type: 'notesGDriveRemoteDeleteUpload' });
        },
        gdriveLocalDeleteAndDownload: function() {
            flushOutlinerSync();
            api.postMessage({ type: 'notesGDriveLocalDeleteDownload' });
        },
        gdriveUnlink: function() {
            api.postMessage({ type: 'notesGDriveUnlink' });
        },
        // Drive のフォルダが見えない・ゴミ箱の中 — つなぎ直す（host が確かめて、見えなければ同期をはじめ直す）
        gdriveRelink: function() {
            flushOutlinerSync();
            api.postMessage({ type: 'notesGDriveRelink' });
        },
        // 同期先の設定を開く（「S3 / Google Drive にあるノートを開く」は Tools タブから外した — 2026-12-14 の決定: Fractal の道具）
        openSyncSettings: function(kind) {
            api.postMessage({ type: 'notesOpenSyncSettings', kind: kind === 'gdrive' ? 'gdrive' : 's3' });
        },
        // spec 20261214-1335-sync-global-defaults D2・D5: 同期の欄の「このノート」（状態は host の notesSyncSettings）・このノートの自動同期の上書き
        // （'inherit' / 'on' / 'off' — この PC だけ）・全体の同期先に合わせる
        syncGetSettings: function() {
            api.postMessage({ type: 'notesSyncGetSettings' });
        },
        syncSetAutoOverride: function(value) {
            api.postMessage({ type: 'notesSyncSetAutoOverride', value: value === 'on' || value === 'off' ? value : 'inherit' });
        },
        syncAdoptGlobal: function() {
            flushOutlinerSync();
            api.postMessage({ type: 'notesSyncAdoptGlobal' });
        },

        // ── Cleanup ──

        cleanupUnusedFilesAllNotes: function() {
            flushOutlinerSync();
            api.postMessage({ type: 'cleanupUnusedFilesAllNotes' });
        },

        cleanupUnusedFilesCurrentNote: function() {
            flushOutlinerSync();
            api.postMessage({ type: 'cleanupUnusedFilesCurrentNote' });
        },

        // v0.207.25: Custom Terminology を Amazon Translate に upload
        updateTranslateTerminology: function() {
            api.postMessage({ type: 'updateTranslateTerminology' });
        }
    };
})();
