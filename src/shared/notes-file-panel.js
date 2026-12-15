'use strict';

/**
 * Notes 左ファイルパネル — webview 内で動作する UI コントローラ
 * VSCode / Electron 共通
 *
 * ツリー表示（フォルダ + ファイル）、D&D による並び替え・移動をサポート
 *
 * 使い方:
 *   notesFilePanel.init(bridge, fileList, currentFile, structure)
 *
 * bridge インターフェース:
 *   openFile(filePath), createFile(title, parentId), deleteFile(filePath),
 *   renameTitle(filePath, newTitle), togglePanel(collapsed),
 *   createFolder(title, parentId), deleteFolder(folderId),
 *   renameFolder(folderId, newTitle), toggleFolder(folderId),
 *   moveItem(itemId, targetParentId, index),
 *   onFileListChanged(handler)
 */
var notesFilePanel = (function() {
    var bridge = null;

    // TASK-14b: remote（vscode server）では OS アプリ起動が不能 → host からの triggerFileDownload で
    // ブラウザダウンロードに縮退する。**<a download> は cross-origin（webview リソース URI）で無効 =
    // ナビゲーションになり webview がブロック画面に潰れる**（ユーザー実測 2026-08-23）ため、
    // fetch → blob → same-origin blob URL 経由でダウンロードする（viewer の fetch 経路と同じ到達性）
    window.addEventListener('message', function (e) {
        var m = e.data;
        // FR-TKN-08 / NFR-TKN-02: Enter で開いた直後の host 応答で **1 回だけ**ツリーへフォーカスを戻す。
        // 開いた先（メインペイン / sidepanel / viewer）が focus を奪う実機挙動への対処で、
        // **固定 setTimeout で「当たること」を期待する実装にしない**（イベント駆動の one-shot）。
        if (m && _navRefocusPending && (m.type === 'updateData' || m.type === 'showNoteViewer' || m.type === 'showFolderView')) {
            _navRefocusPending = false;
            if (listEl && typeof listEl.focus === 'function') { listEl.focus(); }
        }
        if (!m || m.type !== 'triggerFileDownload' || !m.fileUri) { return; }
        fetch(m.fileUri).then(function (resp) {
            if (!resp.ok) { throw new Error('fetch ' + resp.status); }
            return resp.blob();
        }).then(function (blob) {
            var url = URL.createObjectURL(blob);
            var a = document.createElement('a');
            a.href = url;
            a.download = m.fileName || 'download';
            document.body.appendChild(a);
            a.click();
            a.remove();
            setTimeout(function () { try { URL.revokeObjectURL(url); } catch (err) { /* noop */ } }, 10000);
        }).catch(function (err) {
            try {
                if (bridge && typeof bridge.notifyError === 'function') {
                    bridge.notifyError('Download failed: ' + (m.fileName || '') + ' (' + err + ')');
                }
            } catch (e2) { /* 縮退 */ }
        });
    });
    var fileList = [];
    var currentFile = null;
    var structure = null;
    var noteFolderName = '';       // FR-NT-01: noteTitle 未設定時の既定表示 (フォルダ名)
    var titleLabelEl = null;       // FR-NT-01: #notesTitleLabel
    var _titleEditing = false;     // 二重編集ガード
    var listEl = null;
    var panelEl = null;
    var contextMenu = null;
    var i18n = window.__outlinerMessages || {};
    var favoritesEl = null; // v0.207.37: Notes タブ直下のお気に入り section container

    // spec 20261216-0102-mcp-remaining-parity（見直し 3 回目 b の 6 / MRP-AC-6）: ツリーの名前の入力欄（改名・新しい項目・フォルダ）を出している間は、
    // 外（AI の fractal_tree・同期・ほかのウィンドウ — host の watcher の notesFileListChanged）から届いたツリーの描き直しを待たせる。描き直すと
    // 入力欄が消え、打っている途中の名前が確定され（blur）、続きのキーはツリーの外へ行っていた。入力が終わったら待たせた最後の 1 つを描く
    var openTreeInputs = [];
    var pendingTreeUpdate = null;
    function treeInputActive() {
        openTreeInputs = openTreeInputs.filter(function (el) { return el && el.isConnected; });
        return openTreeInputs.length > 0;
    }
    /** 入力欄を出した（返す関数 = 入力が終わった — 何度呼んでも 1 回） */
    function beginTreeInput(input) {
        openTreeInputs.push(input);
        var ended = false;
        return function endTreeInput() {
            if (ended) { return; }
            ended = true;
            openTreeInputs = openTreeInputs.filter(function (el) { return el !== input; });
            if (!treeInputActive() && pendingTreeUpdate) {
                var u = pendingTreeUpdate;
                pendingTreeUpdate = null;
                applyTreeUpdate(u);
            }
        };
    }
    function applyTreeUpdate(u) {
        fileList = u.list;
        if (u.currentFile) currentFile = u.currentFile;
        if (u.structure) structure = u.structure;
        if (typeof u.folderName === 'string') noteFolderName = u.folderName;
        renderNoteTitle();  // FR-NT-01: タイトル更新
        renderTree();
    }

    // D&D state (module-scope, VSCode webview の dataTransfer 制限回避)
    var dragItemId = null;
    var dragItemType = null; // 'file' or 'folder'
    var dragSourceFileExt = null; // 'md' | 'out' | null  (file の場合のみ)
    // FR-MSEL-04 R3（TASK-45）: 複数選択 drag から除外した .out の件数。dragstart で set / dragend で通知して clear（one-shot 対配線）
    var dragExcludedOut = 0;
    // W13: 複数選択 drag から外れるフォルダ（folder link・仮想フォルダ）の件数。.out と同じ対配線
    //（dragstart で set / dragend で通知して clear）。ツリー内の受け手は自分でフォルダを扱うのでそこで clear する
    var dragExcludedFolder = 0;
    // spec 20261201-1713-canvas: 複数選択 drag から外した canvas の件数（.out と同じ: dragstart で set / dragend で通知して clear）。
    // 開いている canvas へ落としたときはリンクカードとして置かれるので数えない（notes-canvas-dispatcher.js が印を付ける）
    var dragExcludedCanvas = 0;
    // 開いている canvas へ落としたとき、リンクカードにできない行（添付・フォルダ）の件数（dragstart で set / dragend で通知して clear）
    var dragExcludedForCanvas = 0;
    var dropIndicator = null;
    // bug-fix 2026-08-05: renderTree の全再構築が click 合成を殺すのを補う pointerup 保険の状態
    var _pointerDownItemId = null;

    // click / pointerup の両経路から呼ぶ単一の開閉口（currentFile ガードで二重送信防止）
    function openItemFile(filePath) {
        // sprint 20260815-075428: file viewer 表示中は currentFile ガードを外す。
        // viewer（html/pdf）を開いても currentFile は前の md/.out のままなので、同じ item を
        // 再クリックすると early return して viewer が閉じず戻れなくなる（実機検収 2026-08-15）
        var viewerShown = !!(window.__viewerDispatcher && window.__viewerDispatcher.isViewerShown
            && window.__viewerDispatcher.isViewerShown());
        // 2026-08-18 バグ修正: folder view 表示中も currentFile ガードを外す（viewer と同型 —
        // folder view を開いても currentFile は前の md/.out のままなので、同じ item の再クリックが
        // early return して folder view から戻れなくなる）
        var fvShown = !!(window.__folderViewDispatcher && window.__folderViewDispatcher.isFolderViewShown
            && window.__folderViewDispatcher.isFolderViewShown());
        if (filePath === currentFile && !viewerShown && !fvShown) return;
        currentFile = filePath;  // 即時更新で二重送信防止
        if (viewerShown && window.__viewerDispatcher.hideViewer) {
            window.__viewerDispatcher.hideViewer();   // 先に viewer を畳んでから開く
        }
        if (fvShown && window.__folderViewDispatcher.hideFolderView) {
            window.__folderViewDispatcher.hideFolderView(); // 先に folder view を畳んでから開く（タブ側の #16 ガードも解除される）
        }
        bridge.openFile(filePath);
    }

    // FR-TF-02 (sprint 20260809): kind==='file' item を OS 既定アプリで開く（openFile/openFileInTab は
    // .md/.out stem 前提で file に不達なので専用 bridge へ分岐）。click と pointerup 保険の両経路から
    // 呼ばれるため短時間の二重呼び出しを id + 時刻でデデュープ（openItemFile の currentFile ガード相当）。
    var _lastAttachOpenId = null;
    var _lastAttachOpenTs = 0;
    function openAttachExternal(id) {
        if (!id) return;
        var now = Date.now();
        if (_lastAttachOpenId === id && (now - _lastAttachOpenTs) < 400) return;
        _lastAttachOpenId = id;
        _lastAttachOpenTs = now;
        if (bridge && typeof bridge.openTreeFileExternal === 'function') {
            bridge.openTreeFileExternal(id);
        }
    }

    // Resize state
    var resizeHandle = null;
    var isResizing = false;
    var resizeStartX = 0;
    var resizeStartWidth = 0;
    var PANEL_MIN_WIDTH = 140;
    var PANEL_MAX_WIDTH_RATIO = 0.5;
    var lastSavedPanelWidth = null;

    // Tab state
    // 20261016 (D2): Search タブは廃止。検索 BOX はタブの外に常設し、検索すると 'results' タブが現れる
    var currentTab = 'notes'; // 'notes' | 'tools' | 'results'

    // Search state
    var searchInputEl = null;
    var searchResultsEl = null;
    var searchCountEl = null;
    var searchOptions = { caseSensitive: false, wholeWord: false, useRegex: false };
    var currentSearchId = 0;
    var searchTotalCount = 0;
    var resultsTabEl = null;            // #filePanelTabResults（検索するまで hidden）
    // D7: BOX を空にして Results を畳んだ後は、後着の検索開始通知（onSearchStart）で勝手に再表示しない。
    // 次に Enter で検索を投げた時点で解除する
    var resultsDismissed = false;
    // D8: Cmd+K 直前の focus 先 { el, range, offsets, inputSel }。検索 BOX の Esc で戻す / BOX の blur で捨てる
    var searchFocusOrigin = null;
    // D4: Cmd+K（mac）/ Ctrl+K（非 mac）の判定に使う
    var IS_MAC_PLATFORM = /Mac|iPhone|iPad|iPod/.test(navigator.platform || navigator.userAgent);

    // SVG icons
    var ICON_FILE = '<svg class="file-panel-item-icon" xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M14 2v4a2 2 0 0 0 2 2h4"/></svg>';
    // 2026-08-24 ユーザー選定: .out 専用アイコン = ドキュメント枠 + 箇条書き 3 行
    //（md の「枠 + M」と同族の見た目でアウトライナーを表す。従来は無印 ICON_FILE と共用だった）
    var ICON_FILE_OUT = '<svg class="file-panel-item-icon" xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M14 2v4a2 2 0 0 0 2 2h4"/><line x1="8" y1="11" x2="8.01" y2="11"/><line x1="11.5" y1="11" x2="16" y2="11"/><line x1="8" y1="14.5" x2="8.01" y2="14.5"/><line x1="11.5" y1="14.5" x2="16" y2="14.5"/><line x1="8" y1="18" x2="8.01" y2="18"/><line x1="11.5" y1="18" x2="16" y2="18"/></svg>';
    // ADR-008: Notes 内 .md ファイル識別用アイコン (file の右下に "M" ラベル)
    var ICON_FILE_MD = '<svg class="file-panel-item-icon" xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M14 2v4a2 2 0 0 0 2 2h4"/><text x="8" y="19" font-size="8" font-weight="700" stroke="none" fill="currentColor">M</text></svg>';
    // FR-TF-02 (sprint 20260809): tree に登録された添付ファイル (kind:'file') 識別用の専用アイコン (paperclip)。
    // .out (ICON_FILE) / .md (ICON_FILE_MD) と視覚的に区別し、is-attach class + 専用 marker class を持つ。
    var ICON_FILE_ATTACH = '<svg class="file-panel-item-icon file-panel-attach-icon" xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m21.44 11.05-9.19 9.19a6 6 0 0 1-8.49-8.49l8.57-8.57A4 4 0 1 1 18 8.84l-8.59 8.57a2 2 0 0 1-2.83-2.83l8.49-8.48"/></svg>';
    // spec 20261201-1713-canvas: キャンバス（.canvas）— 枠の中に付箋 2 枚と矢印（md の「枠 + M」/ .out の「枠 + 箇条書き」と同族）
    var ICON_FILE_CANVAS = '<svg class="file-panel-item-icon file-panel-canvas-icon" xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="18" height="18" rx="2"/><rect x="6.5" y="6.5" width="4.5" height="4.5" rx="0.5"/><rect x="13" y="13" width="4.5" height="4.5" rx="0.5"/><path d="M11 9h3.5a1 1 0 0 1 1 1v3"/></svg>';
    var ICON_FOLDER = '<svg class="file-panel-folder-icon" xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"/></svg>';
    // FR-FLV: folder link 用アイコン（既存 ICON_FOLDER と同一 glyph・item 用 class）
    // FR-FLV-03 再オープン①: フォルダ形は通常 tree フォルダと識別不能 — 🔗 チェーンリンク（lucide link 風）に変更
    var ICON_FOLDER_LINK = '<svg class="file-panel-item-icon file-panel-folderlink-icon" xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/></svg>';
    var ICON_CHEVRON = '<svg class="file-panel-folder-chevron" xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="6 9 12 15 18 9"/></svg>';

    // ── ファイルマップ構築 ──

    /**
     * AC-5 前方互換（spec 20261201-1713-canvas）: この版のツリーが知っている項目の種類（outline.note の ext / listFiles の kind。
     * 省略 = .out）。ほかは新しい版の Fractal が足した種類 — ツリー・お気に入り・Explore の検索に出さない・開かない
     * （host も列挙しない — NotesFileManager.listFiles。台帳には残る）
     */
    var KNOWN_ITEM_KINDS = { out: true, md: true, file: true, folder: true, canvas: true };
    function isKnownItemKind(kind) { return kind === undefined || kind === null || KNOWN_ITEM_KINDS.hasOwnProperty(kind); }

    function buildFileMap(files) {
        var map = {};
        files.forEach(function(f) {
            if (!isKnownItemKind(rowKindOf(f))) { return; }   // AC-5: 知らない種類は出さない
            var id = f.id || f.filePath.replace(/^.*[/\\]/, '').replace(/\.out$/, '');
            map[id] = f;
        });
        return map;
    }

    // ── FR-NT-01/02: note フォルダタイトル (見出し) の表示と inline 編集 ──

    function currentNoteTitleText() {
        var t = structure && structure.noteTitle;
        return (t && String(t).trim()) ? String(t).trim() : (noteFolderName || '');
    }

    function renderNoteTitle() {
        if (!titleLabelEl) { titleLabelEl = document.getElementById('notesTitleLabel'); }
        if (!titleLabelEl || _titleEditing) { return; }
        titleLabelEl.textContent = currentNoteTitleText();
    }

    function beginNoteTitleEdit() {
        if (!titleLabelEl || _titleEditing) { return; }
        _titleEditing = true;
        var original = currentNoteTitleText();
        titleLabelEl.setAttribute('contenteditable', 'true');
        titleLabelEl.classList.add('editing');
        titleLabelEl.focus();
        // 全選択
        try {
            var range = document.createRange();
            range.selectNodeContents(titleLabelEl);
            var sel = window.getSelection();
            sel.removeAllRanges(); sel.addRange(range);
        } catch (e) { /* noop */ }

        var finish = function(commit) {
            if (!_titleEditing) { return; }
            _titleEditing = false;
            titleLabelEl.removeAttribute('contenteditable');
            titleLabelEl.classList.remove('editing');
            titleLabelEl.removeEventListener('keydown', onKey);
            titleLabelEl.removeEventListener('blur', onBlur);
            if (commit) {
                var val = (titleLabelEl.textContent || '').trim();
                if (val !== original && bridge && bridge.setNoteTitle) {
                    bridge.setNoteTitle(val); // 空文字なら host 側でクリア (フォルダ名表示に戻る)
                }
            }
            renderNoteTitle(); // 表示を確定値 (or 元) に戻す
        };
        var onKey = function(e) {
            if (e.key === 'Enter' && !e.isComposing && e.keyCode !== 229) { e.preventDefault(); finish(true); }
            else if (e.key === 'Escape') { e.preventDefault(); titleLabelEl.textContent = original; finish(false); }
        };
        var onBlur = function() { finish(true); };
        titleLabelEl.addEventListener('keydown', onKey);
        titleLabelEl.addEventListener('blur', onBlur);
    }

    // ── ツリーレンダリング ──

    // ── 連続範囲選択（FR-MSEL-03/05 / NFR-MSEL-01 / ADRL-0108・sprint 20260901-075849）──
    // note ツリーには選択の概念が無かった（currentFile は「開いている」の意）。
    // 描画順配列も存在しなかったので新設する。
    //
    // ⚠️ **renderIds の走行中に記録してはいけない**（実装中に判明）:
    //    createFolderElement は collapsed でも renderIds(folder.childIds, ...) を**常に呼び**、
    //    折りたたみは CSS（.file-panel-folder.collapsed）で隠すだけ。走行中に記録すると
    //    非表示の子が選択範囲に混ざる。
    // ⚠️ Favorites セクション（createFileElement を別経路から呼ぶ）も除外する —
    //    同一 id が 2 回入ると範囲選択の区間計算が壊れる。
    // → **描画後に DOM から「実際に可視な .file-panel-item」を拾って作る**
    //   （可視性ルールを再実装せず CSS の結果をそのまま採る）。
    var visibleItemIds = [];
    var treeSelection = [];   // 選択集合（描画順に正規化）
    var treeAnchorId = null;  // 範囲の起点
    var treeFocusId = null;   // キーボードの現在位置
    // FR-TKN-03 / ADRL-0113: **ナビ専用の第 2 行順配列**。
    //   `visibleItemIds` = 選択集合と D&D の順序の単一真実（`.file-panel-item` のみ・不変）
    //   `navRowIds`      = キーボード移動の行順の単一真実（**仮想フォルダのヘッダ行を含む**）
    // 走査根はどちらも `listEl`（`#notesFileList`）。Favorites（`#notesFavoritesList`）と
    // 検索結果（`#notesSearchResults`）は listEl の**兄弟**なので構造的に混入しない（TC-TKN-07 / TC-TKN-19）。
    // folder 行は `'folder:' + id` の prefix 付きで持つ（file item の id 空間と衝突させない）。
    var navRowIds = [];
    // FR-TKN-08: Enter で開いた直後の 1 回だけ、host 応答（updateData 等）でツリーへフォーカスを戻す。
    // **固定 setTimeout に依存しない**（NFR-TKN-02）— イベント駆動の one-shot フラグ。
    var _navRefocusPending = false;

    /** Hard MUST（NFR-MSEL-01）: テキスト範囲を捨てる（clipboard / D&D を奪われないため）。 */
    function dropTextSelection() {
        try {
            var sel = window.getSelection();
            if (sel && sel.rangeCount > 0) { sel.removeAllRanges(); }
        } catch (e) { /* 一部環境で throw する */ }
    }

    /**
     * 描画順配列を DOM から作り直す（FR-MSEL-03）。
     * - Favorites セクション（data-fav-section）は除外
     * - 折りたたみ配下（.file-panel-folder.collapsed の子孫）は除外
     */
    function rebuildVisibleItemIds() {
        visibleItemIds = [];
        if (!listEl) { return; }
        Array.prototype.forEach.call(listEl.querySelectorAll('.file-panel-item'), function (el) {
            if (el.dataset && el.dataset.favSection === '1') { return; }
            if (el.closest && el.closest('.file-panel-folder.collapsed')) { return; }
            var id = el.dataset && el.dataset.fileId;
            if (id) { visibleItemIds.push(id); }
        });
    }

    /**
     * FR-TKN-03: ナビ行順配列を作り直す（`rebuildVisibleItemIds` と**必ず対で呼ぶ** = ADRL-0113 Consequences）。
     * `visibleItemIds` と同じ DOM 走査順・同じ除外規則（Favorites / collapsed 配下）に
     * **仮想フォルダのヘッダ行**を加えるだけ。したがって `visibleItemIds` は常に `navRowIds` の部分列。
     */
    function rebuildNavRowIds() {
        navRowIds = [];
        if (!listEl) { return; }
        var rows = listEl.querySelectorAll('.file-panel-item, .file-panel-folder > .file-panel-folder-header');
        Array.prototype.forEach.call(rows, function (el) {
            if (el.classList.contains('file-panel-folder-header')) {
                var wrap = el.parentElement;
                if (!wrap || !wrap.dataset || !wrap.dataset.folderId) { return; }
                // 親が collapsed のフォルダの中にあるヘッダ（= 入れ子）は非表示なので除外。
                // 自分自身が collapsed でも**ヘッダは見えている**ので除外しない。
                var ancestor = wrap.parentElement && wrap.parentElement.closest
                    ? wrap.parentElement.closest('.file-panel-folder.collapsed') : null;
                if (ancestor) { return; }
                navRowIds.push('folder:' + wrap.dataset.folderId);
                return;
            }
            if (el.dataset && el.dataset.favSection === '1') { return; }
            if (el.closest && el.closest('.file-panel-folder.collapsed')) { return; }
            var id = el.dataset && el.dataset.fileId;
            if (id) { navRowIds.push(id); }
        });
    }

    /** ナビ行 id → { el, kind, id }（`jumpToExploreItem` と同じセレクタ規約）。 */
    function resolveNavRow(navId) {
        if (!navId || !listEl) { return null; }
        if (navId.indexOf('folder:') === 0) {
            var fid = navId.slice('folder:'.length);
            var fel = listEl.querySelector('[data-folder-id="' + CSS.escape(fid) + '"] > .file-panel-folder-header');
            return fel ? { el: fel, kind: 'folder', id: fid } : null;
        }
        var iel = listEl.querySelector('[data-item-id="' + CSS.escape(navId) + '"]');
        return iel ? { el: iel, kind: 'item', id: navId } : null;
    }

    function paintTreeSelection() {
        if (!listEl) { return; }
        Array.prototype.forEach.call(listEl.querySelectorAll('.file-panel-item'), function (el) {
            var id = el.dataset && el.dataset.fileId;
            el.classList.toggle('file-panel-selected', !!id && treeSelection.indexOf(id) >= 0);
        });
        // FR-TKN-06: folder header に focus が乗るケースだけは選択集合に入らない（FR-MSEL-05 優先 = ADRL-0113 の例外）。
        // 見た目は既存の選択色を流用する（新しい CSS クラス・新色は追加しない）。
        var focusFolderId = (treeFocusId && treeFocusId.indexOf('folder:') === 0)
            ? treeFocusId.slice('folder:'.length) : null;
        Array.prototype.forEach.call(listEl.querySelectorAll('.file-panel-folder > .file-panel-folder-header'), function (el) {
            var wrap = el.parentElement;
            var fid = wrap && wrap.dataset ? wrap.dataset.folderId : null;
            el.classList.toggle('file-panel-selected', !!fid && fid === focusFolderId);
        });
    }

    function selectTreeItem(id) {
        treeFocusId = id; treeAnchorId = id;
        treeSelection = id ? [id] : [];
        dropTextSelection(); paintTreeSelection();
    }

    /** anchor..id の連続範囲（順序は visibleItemIds = 描画順が単一真実）。 */
    function selectTreeRange(id) {
        if (!treeAnchorId) { selectTreeItem(id); return; }
        var a = visibleItemIds.indexOf(treeAnchorId);
        var b = visibleItemIds.indexOf(id);
        if (a < 0 || b < 0) { selectTreeItem(id); return; }
        treeSelection = visibleItemIds.slice(Math.min(a, b), Math.max(a, b) + 1);
        treeFocusId = id;   // focus は移るが anchor は動かさない
        dropTextSelection(); paintTreeSelection();
    }

    /**
     * FR-MSEL-03 rev2: cmd/ctrl+click の単品トグル（不連続選択）。
     * 集合は常に **描画順（visibleItemIds）に正規化**して持つ（D&D payload の `seq` = 選択順が
     * 描画順と一致し、範囲選択との混在でも順序の単一真実が崩れない）。anchor / focus はトグルした行へ移す
     *（直後の shift+click はここを起点に範囲を取る）。
     */
    function toggleTreeItem(id) {
        if (!id) { return; }
        var at = treeSelection.indexOf(id);
        if (at >= 0) { treeSelection.splice(at, 1); }
        else { treeSelection.push(id); }
        treeSelection = visibleItemIds.filter(function (vid) { return treeSelection.indexOf(vid) >= 0; });
        treeAnchorId = id; treeFocusId = id;
        dropTextSelection(); paintTreeSelection();
    }

    function clearTreeSelection() {
        treeSelection = []; treeAnchorId = null; treeFocusId = null;
        paintTreeSelection();
    }

    /** 選択集合（後続 TASK-24 の複数選択 D&D が使う）。 */
    function getTreeSelection() { return treeSelection.slice(); }

    /**
     * FR-MSEL-03: 描画のあとに描画順配列を作り直し、選択ハイライトを塗り直す。
     * renderTreeInner は return パスが複数あるため、**ラッパで一元化**する
     * （各 return 直前に散らすと「N 経路の一部にだけ配線」になる）。
     */
    function renderTree() {
        renderTreeInner();
        rebuildVisibleItemIds();
        rebuildNavRowIds();   // ★ ADRL-0113: 2 本の行順配列は**必ず同時に**更新する（片方だけの地点を作らない）
        // 再描画で消えた item の選択を落とす（折りたたみ / 削除 / フィルタ）
        treeSelection = treeSelection.filter(function (id) { return visibleItemIds.indexOf(id) >= 0; });
        if (treeAnchorId && visibleItemIds.indexOf(treeAnchorId) < 0) { treeAnchorId = null; }
        // FR-TKN-07: focus id の生存確認（index はキャッシュせず毎回引き直す）。消えていたら null に落とし、
        // 次の ↑↓ が先頭/末尾から再開できるようにする（例外にしない）。
        if (treeFocusId && navRowIds.indexOf(treeFocusId) < 0) { treeFocusId = null; }
        paintTreeSelection();
    }

    function renderTreeInner() {
        if (!listEl) return;
        listEl.innerHTML = '';

        // v0.207.37: お気に入り section を Notes タブ直下に常時表示 (空なら非表示)
        renderFavoritesSection();

        if (!structure || !structure.rootIds || structure.rootIds.length === 0) {
            // フラットリストフォールバック
            if (fileList.length === 0) {
                listEl.innerHTML = '<div class="file-panel-empty">No outlines yet.<br>Click + to create one.</div>';
                return;
            }
            fileList.forEach(function(f) {
                if (!isKnownItemKind(rowKindOf(f))) { return; }   // AC-5: 知らない種類は出さない
                listEl.appendChild(createFileElement(f, null));
            });
            return;
        }

        var fileMap = buildFileMap(fileList);
        renderIds(structure.rootIds, listEl, fileMap, null);

        if (listEl.children.length === 0) {
            listEl.innerHTML = '<div class="file-panel-empty">No outlines yet.<br>Click + to create one.</div>';
        }
    }

    /** v0.207.37: お気に入り section を Notes タブ直下に flat list 表示 (folder 階層なし)。
     *  空なら section を display:none で完全非表示 (旧版と全く同じ見た目)。 */
    function renderFavoritesSection() {
        if (!favoritesEl) return;
        favoritesEl.innerHTML = '';
        var favIds = (structure && Array.isArray(structure.favorites)) ? structure.favorites : [];
        if (favIds.length === 0) {
            favoritesEl.style.display = 'none';
            return;
        }
        var fileMap = buildFileMap(fileList);
        var rendered = [];
        favIds.forEach(function(fileId) {
            var f = fileMap[fileId];
            if (!f) return; // 削除済等は skip
            var item = structure && structure.items ? structure.items[fileId] : null;
            var displayTitle = (item && item.title) || f.title || fileId;
            var fileEntry = Object.assign({}, f, { title: displayTitle });
            var el = createFileElement(fileEntry, null);
            el.dataset.favSection = '1';  // 右クリック menu で簡素 menu を出す marker
            rendered.push(el);
        });
        if (rendered.length === 0) {
            favoritesEl.style.display = 'none';
            return;
        }
        // header + list (★ icon は外し、text label のみ)
        var header = document.createElement('div');
        header.className = 'file-panel-favorites-header';
        header.innerHTML = '<span>' + (i18n.notesFavorites || 'Favorites') + '</span>';
        favoritesEl.appendChild(header);
        rendered.forEach(function(el) { favoritesEl.appendChild(el); });
        favoritesEl.style.display = '';
    }

    function renderIds(ids, containerEl, fileMap, parentId) {
        ids.forEach(function(id) {
            var item = structure.items[id];
            if (!item) return;

            if (item.type === 'folder') {
                containerEl.appendChild(createFolderElement(item, fileMap, parentId));
            } else if (item.type === 'file') {
                var fileEntry = fileMap[id];
                if (fileEntry) {
                    containerEl.appendChild(createFileElement(fileEntry, parentId));
                }
            }
        });
    }

    // FR-FLV-10: folder link click → folder view 表示（dispatcher は TASK-07 実装。
    // typeof ガード付き — 不在時は no-op。broken は呼び出し側で relink に分岐）
    /** 行の kind を **file 記述子から**判定する純述語（createFileElement の closure を持たない Enter 経路でも使う）。 */
    function rowKindOf(f) {
        if (!f) { return 'out'; }
        if (f.kind) { return f.kind; }
        if (/\.canvas$/i.test(f.filePath || '')) { return 'canvas'; }   // spec 20261201-1713-canvas
        return /\.md$/i.test(f.filePath || '') ? 'md' : 'out';
    }
    function isFolderLinkRow(f) { return rowKindOf(f) === 'folder'; }
    function isAttachRow(f) { return rowKindOf(f) === 'file'; }

    /**
     * FR-TKN-04: 行を「開く」（kind 別の既存 3 経路）。**click / pointerup 保険 / Enter の共有**。
     * 選択の更新は呼び出し側が済ませておく（この関数は open だけを担う）。
     * 3 kind 分岐が click と pointerup に二重に書かれていたのを 1 本に寄せた（3 箇所目 = Enter を足す前に解消）。
     */
    function openTreeRow(f) {
        if (!f) { return; }
        if (!isKnownItemKind(rowKindOf(f))) { return; }   // AC-5: 知らない種類は開かない（.out として開いて上書きしない）
        if (isFolderLinkRow(f)) {
            if (f.broken) {
                if (bridge.relinkFolderLink) { bridge.relinkFolderLink(f.id); }
            } else {
                openFolderView(f.id, f.title || 'Folder');
            }
            return;
        }
        if (isAttachRow(f)) { openAttachExternal(f.id); return; }
        openItemFile(f.filePath);
    }

    /** ナビ行 id → 記述子（folder は structure.items / item は fileList から引く）。 */
    function navRowDescriptor(navId) {
        if (!navId) { return null; }
        if (navId.indexOf('folder:') === 0) {
            var fid = navId.slice('folder:'.length);
            var folder = (structure && structure.items) ? structure.items[fid] : null;
            return folder ? { kind: 'folder', id: fid, folder: folder } : { kind: 'folder', id: fid, folder: { id: fid } };
        }
        for (var i = 0; i < fileList.length; i++) {
            if (fileList[i] && fileList[i].id === navId) { return { kind: 'item', id: navId, f: fileList[i] }; }
        }
        return null;
    }

    /** FR-TKN-05: focus 行を可視範囲に入れる（↑↓ 連打で画面が跳ねないよう `nearest`）。 */
    function revealNavRow(navId) {
        var r = resolveNavRow(navId);
        if (!r || !r.el || typeof r.el.scrollIntoView !== 'function') { return; }
        r.el.scrollIntoView({ block: 'nearest' });
    }

    /**
     * FR-TKN-02: focus を navId へ移す。**focus ≡ selection**（選択も 1 件に置き換える）。
     * 例外: folder header は選択集合に入れない（FR-MSEL-05 優先 = ADRL-0113）。
     * **open 系を 1 つも呼ばない**（右コンテンツは変わらない）。
     */
    function setNavFocus(navId) {
        if (!navId) { return; }
        if (navId.indexOf('folder:') === 0) {
            treeFocusId = navId;
            treeSelection = [];
            treeAnchorId = null;
            dropTextSelection();
            paintTreeSelection();
        } else {
            selectTreeItem(navId);   // focus = anchor = id / selection = [id]（既存関数と意味論が一致）
        }
        revealNavRow(navId);
    }

    /** ↑↓ の 1 行移動（端で留まる = 循環しない。focus が無ければ先頭/末尾から）。 */
    function moveNavFocus(delta) {
        if (!navRowIds.length) { return; }
        var cur = treeFocusId ? navRowIds.indexOf(treeFocusId) : -1;
        var next;
        if (cur < 0) {
            next = delta > 0 ? 0 : navRowIds.length - 1;
        } else {
            next = cur + delta;
            if (next < 0) { next = 0; }
            if (next > navRowIds.length - 1) { next = navRowIds.length - 1; }
        }
        setNavFocus(navRowIds[next]);
    }

    /** FR-TKN-04: Enter = 決定（item は kind 別に開く / 仮想フォルダは展開トグル）。 */
    function activateNavFocus() {
        if (!treeFocusId) { return; }
        var d = navRowDescriptor(treeFocusId);
        if (!d) { return; }
        if (d.kind === 'folder') {
            if (bridge && typeof bridge.toggleFolder === 'function') { bridge.toggleFolder(d.id); }
            return;
        }
        // FR-TKN-08: 開いた先がフォーカスを奪う実機挙動に備え、host 応答で 1 回だけツリーへ戻す
        //（固定 timer は使わない = NFR-TKN-02）。
        _navRefocusPending = true;
        openTreeRow(d.f);
        if (listEl && typeof listEl.focus === 'function') { listEl.focus(); }
    }

    /** FR-TKN-01: 要素ローカル keydown（document レベルにしない — 既存の入力欄 keydown と競合させない）。 */
    function onNavKeyDown(e) {
        if (!e) { return; }
        // 入力欄・contenteditable（rename / タイトル編集）が起点なら何もしない
        var t = e.target;
        if (t && t !== listEl) {
            var tag = t.tagName ? String(t.tagName).toUpperCase() : '';
            if (tag === 'INPUT' || tag === 'TEXTAREA' || t.isContentEditable) { return; }
        }
        // NFR-TKN-03: IME 変換中の Enter は変換確定が正（open に使わない）
        if (e.isComposing || e.keyCode === 229) { return; }
        if (e.key === 'ArrowDown') { e.preventDefault(); moveNavFocus(1); return; }
        if (e.key === 'ArrowUp') { e.preventDefault(); moveNavFocus(-1); return; }
        if (e.key === 'Enter') { e.preventDefault(); activateNavFocus(); return; }
        // W10: cmd+c（複製）/ cmd+x（移動）。ツリーはテキスト選択を毎回捨てる（dropTextSelection）ので
        // ブラウザの copy / cut イベントは来ない → keydown で OS clipboard に書く（linkedfd の writeFvClipboard と同じ理由）。
        // `metaKey || ctrlKey` の両受け（Linux / CI の Chromium は Control に束ねる）。選択 0 件なら何もしない（clipboard を上書きしない）
        if ((e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && (e.key === 'c' || e.key === 'x')) {
            if (treeSelection.length === 0) { return; }
            e.preventDefault();
            writeTreeClipboard(e.key === 'x');
            return;
        }
    }

    /**
     * W10: ツリーの選択を clipboard に書く（cmd+c / cmd+x）。
     * - text/plain = 選択した項目のパス（外部アプリへの degrade）
     * - text/html  = `<div data-fractal-tree-clip="…">` に `{ v:1, items:[{kind,id,filePath?,seq}], isCut, copyId }`
     *   （kind = 'md' | 'file' | 'out' | 'folder'(folder link) | 'canvas'。並びは選択順 = 描画順。実体は載せず id だけ = host が台帳から解決）
     * 🔴 cut はここでは何も消さない（Finder と同じく、貼った先で host が移動する）。移動か複製かの最終判定は host
     *    （linkedfd へ貼るものは常に複製）。
     * @param ids 省略 = ツリーの選択。spec 20261207-0012 D2: 検索結果の「ファイルをコピー」はその行の id 1 件（選んでコピーしたのと同じ中身）
     */
    function writeTreeClipboard(isCut, ids) {
        var byExt = ids ? treeItemsByExt(ids) : treeSelectionByExt();
        // spec 20261201-1713-canvas: canvas も載せる（host の Duplicate / 移動と同じ経路 — 載せないと canvas だけの選択で
        // 何も書かず、次の cmd+v が前の clipboard を貼る）
        var items = window.__batchPayload.mergeTreeItemsBySeq(byExt.md, byExt.file, byExt.folder, byExt.out, byExt.canvas)
            .map(function (it, i) { return { kind: it.kind, id: it.id, filePath: it.filePath || null, seq: i }; });
        if (items.length === 0) { return false; }
        var copyId = Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
        var meta = { v: 1, items: items, isCut: !!isCut, copyId: copyId };
        var lines = [];
        for (var i = 0; i < items.length; i++) {
            var el2 = listEl ? listEl.querySelector('[data-item-id="' + CSS.escape(items[i].id) + '"]') : null;
            lines.push((el2 && el2.dataset.filePath) || items[i].id);
        }
        var plain = lines.join('\n');
        var html = window.__batchPayload.buildHtmlClip(window.__batchPayload.TREE_CLIP_ATTR, meta, lines);
        var fallback = function () { try { navigator.clipboard.writeText(plain); } catch (e2) { /* ignore */ } };
        try {
            navigator.clipboard.write([
                new ClipboardItem({
                    'text/plain': new Blob([plain], { type: 'text/plain' }),
                    'text/html': new Blob([html], { type: 'text/html' }),
                }),
            ]).catch(function (err) {
                console.warn('[Notes] tree clipboard.write failed, falling back to plain text:', err);
                fallback();
            });
        } catch (err) { fallback(); }
        return true;
    }

    /** W11: ツリーにフォーカスがあるか（linkedfd の paste 受け口がツリー宛ての paste を横取りしないための判定にも使う） */
    function treeHasFocus() {
        var ae = document.activeElement;
        return !!(listEl && ae && (ae === listEl || listEl.contains(ae)));
    }

    /**
     * W11: ツリーの cmd+v の貼り付け先（フォーカス行で決める）。
     * - フォーカス無し = root の末尾 / 仮想フォルダの行 = そのフォルダの末尾
     * - linkedfd の行 = その linkedfd の root（`{ linkId }`。clipboard の元にその行が入っていれば下の「後ろ」）
     * - それ以外の行 = その行のすぐ後ろ（兄弟）。Finder と同じく、選んだ行の中ではなく隣に置く
     * index は親の childIds 上の位置（host は anchor で覚えるので移動元を抜く前の位置でよい）。
     * @param inClip その行が clipboard の元に入っているか（入っていれば linkedfd 行でも「後ろ」= その場複製）
     */
    function treePasteTarget(inClip) {
        var navId = treeFocusId;
        if (!navId) { return { parentId: null, index: getChildIdsOfParent(null).length }; }
        var d = navRowDescriptor(navId);
        if (!d) { return { parentId: null, index: getChildIdsOfParent(null).length }; }
        if (d.kind === 'folder') { return { parentId: d.id, index: getChildIdsOfParent(d.id).length }; }
        if (d.f && isFolderLinkRow(d.f) && !d.f.broken && !(inClip && inClip(d.id))) { return { linkId: d.id }; }
        var parentId = findParentIdOf(d.id);
        var sibs = getChildIdsOfParent(parentId);
        var at = sibs.indexOf(d.id);
        return { parentId: parentId, index: at >= 0 ? at + 1 : sibs.length };
    }

    /**
     * W11: ツリーの cmd+v 受け口（4 種の clipboard を受ける）。
     * 🔴 document レベルで受ける: ツリーはテキスト選択を持たないので Chromium は paste を document.body に配る
     *    （linkedfd の onDocumentPaste と同じ理由 = ADRL-0118）。ツリーにフォーカスがあるときだけ動き、
     *    linkedfd 側はツリーにフォーカスがある間は受けない（誤配送を作らない）。
     * 🔴 fractal の payload が無ければ何もしない（preventDefault もしない）。getData は同期で読み切る。
     * 1 回の貼り付け = bridge 1 回（件数ゲート・集計通知・移動 / 複製の判定は host）。
     */
    function onTreeDocumentPaste(e) {
        if (!treeHasFocus()) { return; }
        var t = e.target;
        if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) { return; }
        if (e.defaultPrevented || !e.clipboardData || !bridge) { return; }
        var html = '', plain = '', md = '', ctxRaw = '', mdCut = false;
        try {
            html = e.clipboardData.getData('text/html') || '';
            plain = e.clipboardData.getData('text/plain') || '';
            md = e.clipboardData.getData('text/x-any-md') || '';
            ctxRaw = e.clipboardData.getData('text/x-any-md-context') || '';
            mdCut = e.clipboardData.getData('text/x-any-md-iscut') === '1';
        } catch (err) { return; }
        var bp = window.__batchPayload;
        if (!bp || typeof bp.readHtmlClipMeta !== 'function') { return; }

        // ── ツリーの clipboard（W10）──
        var tmeta = bp.readHtmlClipMeta(html, bp.TREE_CLIP_ATTR);
        if (tmeta && Array.isArray(tmeta.items) && tmeta.items.length > 0) {
            e.preventDefault();
            var tTarget = treePasteTarget(function (id) {
                return tmeta.items.some(function (it) { return it && it.id === id; });
            });
            if (tTarget.linkId) {
                // linkedfd へは常に複製（tree → linkedfd の D&D と同じ host 入口。.out・フォルダは host が理由付きで数える）
                if (typeof bridge.folderViewMoveInBatch === 'function') {
                    bridge.folderViewMoveInBatch(tTarget.linkId, '', tmeta.items.map(function (it) {
                        return { srcKind: it.kind, srcItemId: it.id };
                    }));
                }
            } else if (typeof bridge.pasteTreeClip === 'function') {
                bridge.pasteTreeClip({ items: tmeta.items, isCut: !!tmeta.isCut },
                    { kind: 'tree', parentId: tTarget.parentId, index: tTarget.index });
            }
            return;
        }
        var target = treePasteTarget(null);

        // ── linkedfd の clipboard（cmd+c だけ = 常に複製）──
        var fmeta = bp.readHtmlClipMeta(html, 'data-fractal-fv-clip');
        if (fmeta && fmeta.folderLinkId && Array.isArray(fmeta.relPaths) && fmeta.relPaths.length > 0) {
            e.preventDefault();
            if (target.linkId) {
                if (target.linkId === fmeta.folderLinkId) {
                    if (typeof bridge.folderViewMoveBatch === 'function') { bridge.folderViewMoveBatch(target.linkId, fmeta.relPaths, '', 'copy'); }
                } else if (typeof bridge.folderViewCopyAcrossLinks === 'function') {
                    // W12: 別の linkedfd へ = 常に複製
                    bridge.folderViewCopyAcrossLinks(fmeta.folderLinkId, fmeta.relPaths, target.linkId, '');
                }
                return;
            }
            // linkedfd → ツリー（D&D と同じ dispatch。host が note へ複製して登録する）
            dispatchFolderViewEntryDrop({
                v: 1, folderLinkId: fmeta.folderLinkId,
                items: fmeta.relPaths.map(function (r) { return { folderLinkId: fmeta.folderLinkId, relPath: r }; }),
            }, target.parentId, target.index);
            return;
        }

        // ── outliner の clipboard ──
        var ometa = bp.readHtmlClipMeta(html, 'data-outliner-clipboard');
        if (ometa && Array.isArray(ometa.nodes)) {
            if (target.linkId) {
                if (!Array.isArray(ometa.nodeIds) || ometa.nodeIds.length === 0 || !ometa.sourceOutFileKey) { return; }
                e.preventDefault();
                var mv = { outFileKey: ometa.sourceOutFileKey, nodeId: ometa.nodeIds[0] };
                if (ometa.nodeIds.length > 1) { mv.nodeIds = ometa.nodeIds; }
                if (ometa.isCut) { mv.clip = { isCut: true, plainText: plain }; }   // W9: cut は host が Store の nodes から書き出す
                if (typeof bridge.sendOutNodesToFolderLinkFromDrop === 'function') { bridge.sendOutNodesToFolderLinkFromDrop(mv, target.linkId, ''); }
                return;
            }
            e.preventDefault();
            if (typeof bridge.pasteOutlinerClipToTree === 'function') {
                bridge.pasteOutlinerClipToTree(plain, !!ometa.isCut, target.parentId, target.index);
            }
            return;
        }

        // ── md の範囲選択の clipboard（選択の中の 📎 / subpage リンクを全部）──
        if (md && ctxRaw) {
            var ctx = null;
            try { ctx = JSON.parse(ctxRaw); } catch (err) { ctx = null; }
            if (!ctx || typeof bridge.pasteMdClip !== 'function') { return; }
            e.preventDefault();
            bridge.pasteMdClip(md, ctx, mdCut, target.linkId
                ? { kind: 'fv', folderLinkId: target.linkId, dstDirRelPath: '' }
                : { kind: 'tree', parentId: target.parentId, index: target.index });
        }
    }

    function openFolderView(folderLinkId, title) {
        var d = window.__folderViewDispatcher;
        if (d && typeof d.showFolderView === 'function') {
            d.showFolderView(folderLinkId, title);
        }
    }

    function createFileElement(f, parentId) {
        var item = document.createElement('div');
        // FR-TF-02 (sprint 20260809): listFiles が付与する kind ('out'|'md'|'file') で 3 値描画。
        // 拡張子推測 (/\.md$/i) をやめる — 添付 file が `a.md` という名でも file として扱う (誤判定防止)。
        // 後方互換: kind 未付与の旧 entry は従来どおり拡張子で md/out を推測 (file 扱いにはしない)。
        // ★ reviewer iteration 1 QUAL-2: 判定式は `rowKindOf(f)` に一本化（Enter 経路と同じ 1 箇所）。
        //   kind の新値を足すときに片側だけ直る drift を構造的に消す。
        var kind = rowKindOf(f);
        var isMd = kind === 'md';
        var isAttach = kind === 'file';
        // FR-FLV-03: folder link（第 4 kind）。broken = リンク切れ表示（listFiles の派生フラグ）
        var isFolderLink = kind === 'folder';
        var isBrokenLink = isFolderLink && !!f.broken;
        var isCanvas = kind === 'canvas';   // spec 20261201-1713-canvas D3
        var itemClass = 'file-panel-item' + (f.filePath === currentFile ? ' active' : '');
        // v11: color class 反映
        var itemColor = getItemColor(f.id || f.filePath.replace(/^.*[/\\]/, '').replace(/\.(out|md|canvas)$/, ''));
        if (itemColor) {
            itemClass += ' notes-item-color-' + itemColor;
        }
        if (isMd) itemClass += ' is-md';
        if (isAttach) itemClass += ' is-attach';
        if (isFolderLink) itemClass += ' is-folder-link';
        if (isCanvas) itemClass += ' is-canvas';
        if (isBrokenLink) itemClass += ' is-broken';
        item.className = itemClass;
        // FR-MSEL-03: 選択ハイライトの塗り直し（paintTreeSelection）が id で引けるようにする。
        // 既存の描画・D&D は itemType / filePath を使うのでこの dataset は選択専用の追加。
        if (f.id) { item.dataset.fileId = f.id; }
        item.dataset.filePath = f.filePath;
        item.dataset.itemId = f.id || f.filePath.replace(/^.*[/\\]/, '').replace(/\.(out|md|canvas)$/, '');
        item.dataset.itemType = 'file';
        item.dataset.fileExt = kind;
        if (parentId) item.dataset.parentId = parentId;
        item.draggable = true;

        // 拡張子別アイコン（2026-08-23 — 表示のみ。office/pdf/html は emoji glyph、それ以外の添付は
        // 従来クリップ SVG に縮退。写像は MarkdownLinkParser.fileIconGlyph が単一真実）
        var attachGlyph = (isAttach && typeof MarkdownLinkParser !== 'undefined' && MarkdownLinkParser.fileIconGlyph)
            ? MarkdownLinkParser.fileIconGlyph(f.filePath) : '📎';
        var attachIcon = attachGlyph !== '📎'
            ? '<span class="file-panel-item-icon file-panel-glyph-icon" style="font-size:12px;line-height:1;">' + attachGlyph + '</span>'
            : ICON_FILE_ATTACH;
        var icon = isFolderLink ? ICON_FOLDER_LINK : (isAttach ? attachIcon : (isMd ? ICON_FILE_MD : (isCanvas ? ICON_FILE_CANVAS : (kind === 'out' ? ICON_FILE_OUT : ICON_FILE))));
        item.innerHTML = icon + '<span class="file-panel-item-title">' + escapeHtml(f.title || 'Untitled') + '</span>';

        item.addEventListener('click', function(e) {
            // FR-CT-01/02 rev2 + FR-CT-04（ADRL-0112 / 裁定 R1・R13）: **cmd(ctrl)+shift+click = 新規タブ**。
            // 掴む場所は行のどこでもよい（アイコンに限定しない = FR-MSC-01 と同じ思想）。
            // ★ この分岐は shift 範囲選択・cmd トグルより**前**に置く（後ろだと修飾の組合せが先に食われる）。
            if (e && (e.metaKey || e.ctrlKey) && e.shiftKey) {
                e.preventDefault();
                selectTreeItem(f.id);        // 選択は 1 件に（focus も移す）
                if (isFolderLink) {
                    // linkedfd は既存の folder タブ経路（host 往復なしの webview 完結）
                    var tmNew = window.__notesTabManager;
                    if (!isBrokenLink && tmNew && typeof tmNew.openInNewTab === 'function') {
                        tmNew.openInNewTab(f.id, 'folder', f.title || 'Folder');
                    }
                    return;
                }
                if (isAttach) {
                    // FR-CT-04 / FR-FTB: file item は id ベースの新 bridge（絶対パスは送らない）
                    if (bridge && typeof bridge.openTreeFileInTab === 'function') { bridge.openTreeFileInTab(f.id); }
                    return;
                }
                // md / .out は既存の webview 内タブ経路
                if (bridge && typeof bridge.openFileInTab === 'function') { bridge.openFileInTab(f.filePath); }
                return;
            }
            // FR-MSEL-03: shift+click = 連続範囲選択（**開かない**）。
            if (e && e.shiftKey && !(e.metaKey || e.ctrlKey)) {
                e.preventDefault();
                selectTreeRange(f.id);
                return;
            }
            // FR-MSEL-03 rev2（ユーザー裁定 2026-09-04・手動テスト (1)）: cmd/ctrl+click = **不連続の単品トグル選択**
            //（**開かない**）。旧 FR-CT-01 の「cmd+click = webview 内タブで開く」は右クリック
            // 「Open in new tab」に一本化する（ADRL-0108「不連続選択は非対応」を supersede）。
            // ★ rev3（ADRL-0112）: cmd+shift は上の新規タブ分岐が処理済みなので `!e.shiftKey` で絞る。
            if (e && (e.metaKey || e.ctrlKey) && !e.shiftKey) {
                e.preventDefault();
                toggleTreeItem(f.id);
                return;
            }
            // 修飾なし click: 従来どおり開く + 選択を 1 件にリセットして anchor を移す
            selectTreeItem(f.id);
            if (listEl && typeof listEl.focus === 'function') { listEl.focus(); }   // FR-TKN-01: 以降の ↑↓ をツリーで受ける
            // FR-FLV-10/25 / FR-TF-02: kind 別の open は openTreeRow に一本化（click / pointerup / Enter で共有）
            openTreeRow(f);
        });
        // bug-fix 2026-08-05: D&D 直後の 1 回目 click が無視される件。
        // D&D 応答の notesFileListChanged → renderTree() が item を全再構築するため、
        // ユーザーの mousedown〜mouseup の間に要素が差し替わると click 合成イベントが
        // 発火しない（mousedown/mouseup が別要素）。pointerup ベースの保険を張り、
        // 「直近の pointerdown と同じ item 上で pointerup」なら click 相当として openFile する。
        // click も発火した場合は openItemFile 内の currentFile ガードで二重送信されない。
        // ★ FR-CT-06（ADRL-0112 決定 5）: `e.shiftKey` を early return に加える。
        //   shift 単独 click は範囲選択のみで **open を発火させない**（従来は保険経路が open を
        //   二重発火しうる既存の潜在バグだった）。cmd/ctrl（トグル・新規タブ）も従来どおり除外。
        item.addEventListener('pointerdown', function(e) {
            if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey) { _pointerDownItemId = null; return; }
            _pointerDownItemId = f.id || f.filePath;
        });
        item.addEventListener('pointerup', function(e) {
            if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey) { return; }
            if (_pointerDownItemId !== (f.id || f.filePath)) { return; }
            _pointerDownItemId = null;
            if (dragItemId) { return; } // drag セッション中（dragend 前）は発火しない
            // FR-FLV-10: folder link も pointerup 保険（renderTree 全再構築で click 合成が死ぬ既知 race）。
            // 分岐は click / Enter と同じ openTreeRow を共有する（二重記述を作らない）。
            openTreeRow(f);
        });
        item.addEventListener('dblclick', function(e) {
            e.stopPropagation();
            // FR-FLV-06: folder link の Rename は host InputBox（title のみ・実フォルダ名不変）
            if (isFolderLink) {
                if (bridge.renameFolderLink) bridge.renameFolderLink(f.id);
                return;
            }
            startRenameFile(item, f);
        });
        item.addEventListener('contextmenu', function(e) {
            e.preventDefault();
            showFileContextMenu(e, f);
        });

        // D&D
        setupDragSource(item);
        setupDropTarget(item);

        return item;
    }

    function createFolderElement(folder, fileMap, parentId) {
        var wrapper = document.createElement('div');
        wrapper.className = 'file-panel-folder' + (folder.collapsed ? ' collapsed' : '');
        wrapper.dataset.folderId = folder.id;
        wrapper.dataset.itemId = folder.id;
        wrapper.dataset.itemType = 'folder';
        if (parentId) wrapper.dataset.parentId = parentId;

        var header = document.createElement('div');
        // v11: color class は header に付与 (wrapper ではない — 直下セレクタが効くため)
        var headerClass = 'file-panel-folder-header';
        if (folder.color) {
            headerClass += ' notes-item-color-' + folder.color;
        }
        header.className = headerClass;
        header.draggable = true;
        header.innerHTML = ICON_CHEVRON + ICON_FOLDER +
            '<span class="file-panel-folder-title">' + escapeHtml(folder.title || (i18n.notesUntitled || 'Untitled')) + '</span>';

        // クリックで展開/折りたたみ
        header.addEventListener('click', function() {
            bridge.toggleFolder(folder.id);
        });
        header.addEventListener('dblclick', function(e) {
            e.stopPropagation();
            startRenameFolder(header, folder);
        });
        header.addEventListener('contextmenu', function(e) {
            e.preventDefault();
            showFolderContextMenu(e, folder);
        });

        // D&D（ヘッダーがドラッグソース、フォルダ全体がドロップターゲット）
        setupDragSource(header);
        setupDropTarget(header);

        wrapper.appendChild(header);

        var children = document.createElement('div');
        children.className = 'file-panel-folder-children';
        renderIds(folder.childIds || [], children, fileMap, folder.id);
        wrapper.appendChild(children);

        // フォルダの子エリアもドロップターゲット
        setupFolderChildrenDrop(children, folder.id);

        return wrapper;
    }

    // ── リネーム ──

    function startRenameFile(itemEl, file) {
        var titleSpan = itemEl.querySelector('.file-panel-item-title');
        if (!titleSpan) { startRenameLegacy(itemEl, file); return; }

        var input = document.createElement('input');
        input.className = 'file-panel-rename-input';
        input.value = file.title || '';
        input.type = 'text';

        var originalHtml = titleSpan.innerHTML;
        titleSpan.innerHTML = '';
        titleSpan.appendChild(input);
        input.focus();
        input.select();
        var endInput = beginTreeInput(input);

        var done = false;
        function finish() {
            if (done) return;
            done = true;
            var val = input.value.trim();
            if (val && val !== file.title) {
                bridge.renameTitle(file.filePath, val);
            } else {
                titleSpan.innerHTML = originalHtml;
            }
            endInput();
        }
        input.addEventListener('blur', finish);
        input.addEventListener('keydown', function(e) {
            if (e.key === 'Enter' && !e.isComposing && e.keyCode !== 229) { finish(); }
            if (e.key === 'Escape') { done = true; titleSpan.innerHTML = originalHtml; endInput(); }
        });
    }

    function startRenameLegacy(itemEl, file) {
        var input = document.createElement('input');
        input.className = 'file-panel-rename-input';
        input.value = file.title || '';
        input.type = 'text';
        itemEl.textContent = '';
        itemEl.appendChild(input);
        input.focus();
        input.select();
        var endInput = beginTreeInput(input);
        var done = false;
        function finish() {
            if (done) return;
            done = true;
            var val = input.value.trim();
            if (val && val !== file.title) {
                bridge.renameTitle(file.filePath, val);
            } else {
                itemEl.textContent = file.title || (i18n.notesUntitled || 'Untitled');
            }
            endInput();
        }
        input.addEventListener('blur', finish);
        input.addEventListener('keydown', function(e) {
            if (e.key === 'Enter' && !e.isComposing && e.keyCode !== 229) { finish(); }
            if (e.key === 'Escape') { done = true; itemEl.textContent = file.title || (i18n.notesUntitled || 'Untitled'); endInput(); }
        });
    }

    function startRenameFolder(headerEl, folder) {
        var titleSpan = headerEl.querySelector('.file-panel-folder-title');
        if (!titleSpan) return;

        var input = document.createElement('input');
        input.className = 'file-panel-rename-input';
        input.value = folder.title || '';
        input.type = 'text';

        var originalHtml = titleSpan.innerHTML;
        titleSpan.innerHTML = '';
        titleSpan.appendChild(input);
        input.focus();
        input.select();
        var endInput = beginTreeInput(input);

        var done = false;
        function finish() {
            if (done) return;
            done = true;
            var val = input.value.trim();
            if (val && val !== folder.title) {
                bridge.renameFolder(folder.id, val);
            } else {
                titleSpan.innerHTML = originalHtml;
            }
            endInput();
        }
        input.addEventListener('blur', finish);
        input.addEventListener('keydown', function(e) {
            e.stopPropagation();
            if (e.key === 'Enter' && !e.isComposing && e.keyCode !== 229) { finish(); }
            if (e.key === 'Escape') { done = true; titleSpan.innerHTML = originalHtml; endInput(); }
        });
    }

    // ── コンテキストメニュー ──

    function showFileContextMenu(e, file) {
        closeContextMenu();
        contextMenu = document.createElement('div');
        contextMenu.className = 'file-panel-context-menu';
        contextMenu.style.left = e.clientX + 'px';
        contextMenu.style.top = e.clientY + 'px';

        var fileId = file.id || file.filePath.replace(/^.*[/\\]/, '').replace(/\.out$/, '');
        var currentColor = getItemColor(fileId);
        var isFav = isFavorite(fileId);

        // v0.207.37: お気に入り section 内 item は「★ Unfavorite」のみのシンプル menu
        // (e.target から最近接の .file-panel-item を辿って data-fav-section 判定)
        var clickedItem = e.target && e.target.closest ? e.target.closest('.file-panel-item') : null;
        var fromFavSection = !!(clickedItem && clickedItem.dataset && clickedItem.dataset.favSection === '1');
        if (fromFavSection) {
            addContextItem(contextMenu, i18n.notesUnfavorite || '★ Unfavorite', function() {
                closeContextMenu();
                bridge.toggleFavorite(fileId);
            });
            document.body.appendChild(contextMenu);
            // FR-MFIT-01/02/03: viewport 収め（flip → clamp → max-height）を共有ヘルパへ委譲。
            // typeof ガードは登録漏れ時に silent no-op になるため使わず、未登録は即座に分かる形にする。
            window.__menuPlacement.place(contextMenu, { x: e.clientX, y: e.clientY });
            setTimeout(function() { document.addEventListener('click', closeContextMenu, { once: true }); }, 0);
            return;
        }

        // クリックされた file 要素の親フォルダ ID を取得（ルート直下なら null）
        var fileItemEl = clickedItem || (listEl ? listEl.querySelector('[data-file-path="' + CSS.escape(file.filePath) + '"]') : null);
        var fileParentId = (fileItemEl && fileItemEl.dataset && fileItemEl.dataset.parentId) ? fileItemEl.dataset.parentId : null;

        // FR-TF-10 (sprint 20260809): kind==='file' の添付ファイルは専用メニュー集合。
        // 表示: Open（OS 既定アプリ）/ **Open in new tab**（FR-TF-10/11 rev・sprint 20260906-024639）/
        //       Reveal in Finder / Rename（title のみ）/ Favorite /
        //       Copy Path（絶対パスは host→webview 応答で NFR-TF-02 非抵触）/ Set Color / Move Other Note / Delete。
        // 非表示: Copy In-App Link（アプリ内リンクは .md/.out の stem 前提で、この前提は失効していない）。
        // ★ 旧記述「file はタブ化不可」は **撤回**（sprint 20260906-024639 / ADRL-0112 / FR-FTB）:
        //   id ベースの新 bridge `openTreeFileInTab` → host が kind='file' タブ（viewer 素材つき）を作る。
        //   viewer 非対象 / 50MB 超は host が OS 既定アプリへ縮退する。
        // 実体パスは .md/.out stem 前提の既存経路（deleteFile(filePath) 等）に流さず、id ベースの新 bridge を使う。
        var menuKind = file.kind || (/\.md$/i.test(file.filePath || '') ? 'md' : 'out');
        // FR-FLV-06: folder link の専用メニュー集合（requirement FR-FLV-06 表が唯一の正）。
        // 表示 8: Open / Open in new tab / Rename / Re-link / Reveal in Finder / Copy Path / Set Color / Remove Link
        // + 共通 3（New Outline here / New Markdown here / New Subfolder は従来どおり）。
        // 非表示: Favorite / Move Other Note / Copy In-App Link / Delete（実体削除は提供しない）/ Open in Standalone。
        if (menuKind === 'folder') {
            var folderLinkId = file.id || fileId;
            var folderBroken = !!file.broken;
            addContextItem(contextMenu, i18n.notesOpen || 'Open', function() {
                closeContextMenu();
                if (folderBroken) {
                    if (bridge.relinkFolderLink) bridge.relinkFolderLink(folderLinkId);
                } else {
                    openFolderView(folderLinkId, file.title || 'Folder');
                }
            });
            addContextItem(contextMenu, i18n.notesOpenInNewTab || 'Open in new tab', function() {
                closeContextMenu();
                var tm = window.__notesTabManager;
                if (!folderBroken && tm && typeof tm.openInNewTab === 'function') {
                    tm.openInNewTab(folderLinkId, 'folder', file.title || 'Folder');
                }
            });
            addContextItem(contextMenu, i18n.notesRename || 'Rename', function() {
                closeContextMenu();
                if (bridge.renameFolderLink) bridge.renameFolderLink(folderLinkId);
            });
            addContextItem(contextMenu, i18n.folderLinkRelink || 'Re-link', function() {
                closeContextMenu();
                if (bridge.relinkFolderLink) bridge.relinkFolderLink(folderLinkId);
            });
            addContextItem(contextMenu, i18n.notesRevealInFinder || 'Reveal in Finder', function() {
                closeContextMenu();
                if (bridge.revealFolderLink) bridge.revealFolderLink(folderLinkId);
            });
            addContextItem(contextMenu, i18n.copyPath || 'Copy Path', function() {
                closeContextMenu();
                if (bridge.copyFolderLinkPath) bridge.copyFolderLinkPath(folderLinkId);
            });
            addContextItem(contextMenu, i18n.notesSetColor || 'Set Color', function() {
                renderColorPalette(contextMenu, currentColor, function(colorName) {
                    bridge.setItemColor(fileId, colorName);
                    closeContextMenu();
                }, function() {
                    showFileContextMenu(e, file);
                });
            }, false, true);
            // 共通項目（従来どおり表示 — 早期 return 分岐でも落とさない: designer_failures 2026-08-09）
            addContextItem(contextMenu, i18n.notesNewOutline || 'New Outline here', function() {
                closeContextMenu();
                promptNewFile(fileParentId, fileId);
            });
            addContextItem(contextMenu, i18n.notesNewMarkdownHere || 'New Markdown here', function() {
                closeContextMenu();
                promptNewMarkdownFile(fileParentId, fileId);
            });
            // spec 20261201-1713-canvas D3: 同じ場所にキャンバスを新規作成
            addContextItem(contextMenu, i18n.notesNewCanvasHere || 'New Canvas here', function() {
                closeContextMenu();
                promptNewCanvasFile(fileParentId, fileId);
            });
            addContextItem(contextMenu, i18n.notesNewFolder || 'New Subfolder', function() {
                closeContextMenu();
                promptNewFolder(fileParentId, fileId);
            });
            // FR-FTM-02 (sprint 20260818-183407): 共通 4 項目目 New link folder（その場所へ登録）
            addContextItem(contextMenu, i18n.notesNewLinkFolder || 'New link folder', function() {
                closeContextMenu();
                if (bridge.addFolderLink) bridge.addFolderLink(fileParentId || null);
            });
            // Remove Link = 台帳のみ除去（実フォルダに触れない — Delete と誤認しない文言）
            addContextItem(contextMenu, i18n.folderLinkRemove || 'Remove Link', function() {
                closeContextMenu();
                if (bridge.removeFolderLink) bridge.removeFolderLink(folderLinkId);
            }, true);
            document.body.appendChild(contextMenu);
            // FR-MFIT-01/02/03: viewport 収め（flip → clamp → max-height）を共有ヘルパへ委譲。
            // typeof ガードは登録漏れ時に silent no-op になるため使わず、未登録は即座に分かる形にする。
            window.__menuPlacement.place(contextMenu, { x: e.clientX, y: e.clientY });
            setTimeout(function() { document.addEventListener('click', closeContextMenu, { once: true }); }, 0);
            return;
        }
        if (menuKind === 'file') {
            var treeFileId = file.id || fileId;
            addContextItem(contextMenu, i18n.notesOpen || 'Open', function() {
                closeContextMenu();
                openAttachExternal(treeFileId);
            });
            // FR-TF-10/11 rev (sprint 20260906-024639): file item も**新規タブ**で開ける。
            // 実処理は id ベースの新 bridge（FR-FTB）。viewer 非対象 / 50MB 超は host 側で
            // OS 既定アプリへ縮退するので**項目は常に表示**する（FR-FTB-03）。
            // i18n は tree 面の既存キー `notesOpenInNewTab` を再利用（新規キーを増やさない）。
            addContextItem(contextMenu, i18n.notesOpenInNewTab || 'Open in new tab', function() {
                closeContextMenu();
                if (bridge && typeof bridge.openTreeFileInTab === 'function') { bridge.openTreeFileInTab(treeFileId); }
            });
            addContextItem(contextMenu, i18n.notesRevealInFinder || 'Reveal in Finder', function() {
                closeContextMenu();
                if (bridge && bridge.revealTreeFileInOS) { bridge.revealTreeFileInOS(treeFileId); }
            });
            addContextItem(contextMenu, i18n.notesRename || 'Rename', function() {
                closeContextMenu();
                var itemElF = listEl ? listEl.querySelector('[data-file-path="' + CSS.escape(file.filePath) + '"]') : null;
                if (itemElF) startRenameFile(itemElF, file);
            });
            addContextItem(contextMenu, isFav ? (i18n.notesUnfavorite || '★ Unfavorite') : (i18n.notesFavorite || '☆ Add to Favorites'), function() {
                closeContextMenu();
                bridge.toggleFavorite(fileId);
            });
            addContextItem(contextMenu, i18n.copyPath || 'Copy Path', function() {
                closeContextMenu();
                if (bridge && bridge.copyTreeFilePath) { bridge.copyTreeFilePath(treeFileId); }
            });
            // FR-FTM-03 (sprint 20260818-183407): file item の Duplicate（実体複製 — DuplicationCore）
            addContextItem(contextMenu, i18n.notesDuplicateItem || 'Duplicate', function() {
                closeContextMenu();
                if (bridge.duplicateTreeItem) bridge.duplicateTreeItem(fileId);
            });
            addContextItem(contextMenu, i18n.notesSetColor || 'Set Color', function() {
                renderColorPalette(contextMenu, currentColor, function(colorName) {
                    bridge.setItemColor(fileId, colorName);
                    closeContextMenu();
                }, function() {
                    showFileContextMenu(e, file);
                });
            }, false, true);
            addContextItem(contextMenu, i18n.notesMoveOtherNote || 'Move Other Note', function() {
                closeContextMenu();
                if (bridge.moveToOtherNote) { bridge.moveToOtherNote(treeFileId); }
            });
            // FR-TF-10: 共通項目（その位置に新規作成）は file item でも従来どおり表示（design §7 / SYS-1 裁定 2026-08-10）
            addContextItem(contextMenu, i18n.notesNewOutline || 'New Outline here', function() {
                closeContextMenu();
                promptNewFile(fileParentId, fileId);
            });
            addContextItem(contextMenu, i18n.notesNewMarkdownHere || 'New Markdown here', function() {
                closeContextMenu();
                promptNewMarkdownFile(fileParentId, fileId);
            });
            // spec 20261201-1713-canvas D3: 同じ場所にキャンバスを新規作成
            addContextItem(contextMenu, i18n.notesNewCanvasHere || 'New Canvas here', function() {
                closeContextMenu();
                promptNewCanvasFile(fileParentId, fileId);
            });
            addContextItem(contextMenu, i18n.notesNewFolder || 'New Subfolder', function() {
                closeContextMenu();
                promptNewFolder(fileParentId, fileId);
            });
            // FR-FTM-02 (sprint 20260818-183407): 共通 4 項目目 New link folder（その場所へ登録）
            addContextItem(contextMenu, i18n.notesNewLinkFolder || 'New link folder', function() {
                closeContextMenu();
                if (bridge.addFolderLink) bridge.addFolderLink(fileParentId || null);
            });
            addContextItem(contextMenu, i18n.notesDelete || 'Delete', function() {
                closeContextMenu();
                if (bridge && bridge.deleteTreeFile) { bridge.deleteTreeFile(treeFileId); }
            }, true);
            document.body.appendChild(contextMenu);
            // FR-MFIT-01/02/03: viewport 収め（flip → clamp → max-height）を共有ヘルパへ委譲。
            // typeof ガードは登録漏れ時に silent no-op になるため使わず、未登録は即座に分かる形にする。
            window.__menuPlacement.place(contextMenu, { x: e.clientX, y: e.clientY });
            setTimeout(function() { document.addEventListener('click', closeContextMenu, { once: true }); }, 0);
            return;
        }

        // sprint 20260725: md/.out を webview 内の新しいタブで開く（file-tree 右クリック）
        addContextItem(contextMenu, i18n.notesOpenInNewTab || 'Open in new tab', function() {
            closeContextMenu();
            if (bridge && bridge.openFileInTab) { bridge.openFileInTab(file.filePath); }
        });
        // md / .out item の Reveal in Finder。file item（上の FR-TF-10 分岐）と同じ id ベースの bridge
        // （revealTreeFileInOS — 実体パスは host が structure から引く）。位置も file item と同じ Open in new tab の直後
        addContextItem(contextMenu, i18n.notesRevealInFinder || 'Reveal in Finder', function() {
            closeContextMenu();
            if (bridge && bridge.revealTreeFileInOS) { bridge.revealTreeFileInOS(file.id || fileId); }
        });
        addContextItem(contextMenu, i18n.notesNewOutline || 'New Outline here', function() {
            closeContextMenu();
            promptNewFile(fileParentId, fileId);
        });
        // ADR-008: 同階層に Markdown ファイルを新規作成
        addContextItem(contextMenu, i18n.notesNewMarkdownHere || 'New Markdown here', function() {
            closeContextMenu();
            promptNewMarkdownFile(fileParentId, fileId);
        });
        // spec 20261201-1713-canvas D3: 同じ場所にキャンバスを新規作成
        addContextItem(contextMenu, i18n.notesNewCanvasHere || 'New Canvas here', function() {
            closeContextMenu();
            promptNewCanvasFile(fileParentId, fileId);
        });
        addContextItem(contextMenu, i18n.notesNewFolder || 'New Subfolder', function() {
            closeContextMenu();
            promptNewFolder(fileParentId, fileId);
        });
        // FR-FTM-02 (sprint 20260818-183407): 共通 4 項目目 New link folder（その場所へ登録）
        addContextItem(contextMenu, i18n.notesNewLinkFolder || 'New link folder', function() {
            closeContextMenu();
            if (bridge.addFolderLink) bridge.addFolderLink(fileParentId || null);
        });
        addContextItem(contextMenu, i18n.notesRename || 'Rename', function() {
            closeContextMenu();
            var itemEl = listEl.querySelector('[data-file-path="' + CSS.escape(file.filePath) + '"]');
            if (itemEl) startRenameFile(itemEl, file);
        });
        // v0.207.36: お気に入りの追加 / 解除 toggle
        addContextItem(contextMenu, isFav ? (i18n.notesUnfavorite || '★ Unfavorite') : (i18n.notesFavorite || '☆ Add to Favorites'), function() {
            closeContextMenu();
            bridge.toggleFavorite(fileId);
        });
        // file.filePath は notesFileManager.listFiles() で path.join(mainFolderPath, entry)
        // を渡してくる絶対パス。OS clipboard へ直接コピー
        addContextItem(contextMenu, i18n.copyPath || 'Copy Path', function() {
            closeContextMenu();
            try { navigator.clipboard.writeText(file.filePath); } catch (err) { /* ignore */ }
        });
        // FR-FTM-03 (sprint 20260818-183407): out/md item の Duplicate（実体複製 — DuplicationCore）
        addContextItem(contextMenu, i18n.notesDuplicateItem || 'Duplicate', function() {
            closeContextMenu();
            if (bridge.duplicateTreeItem) bridge.duplicateTreeItem(fileId);
        });
        // FR-B04: アプリ内リンクをコピー（file item = .out / .md のみ。folder は showFolderContextMenu で別扱い）。
        // out → InAppLinkUtils.buildOutLink(folder, id) / md → InAppLinkUtils.buildMdLink(folder, id)。
        // clipboard は outliner.js:7054 / :7427 と同じ [title](link) markdown（title の [] を除去）。
        if (typeof window !== 'undefined' && window.InAppLinkUtils) {
            var isMdFileForLink = /\.md$/i.test(file.filePath);
            var isCanvasForLink = rowKindOf(file) === 'canvas';   // spec 20261201-1713-canvas D4
            var linkFileId = file.id || file.filePath.replace(/^.*[/\\]/, '').replace(/\.(out|md|canvas)$/i, '');
            addContextItem(contextMenu, i18n.copyInAppLink || 'Copy In-App Link', function() {
                closeContextMenu();
                if (!noteFolderName) return;
                var link = isCanvasForLink
                    ? window.InAppLinkUtils.buildCanvasLink(noteFolderName, linkFileId)
                    : isMdFileForLink
                    ? window.InAppLinkUtils.buildMdLink(noteFolderName, linkFileId)
                    : window.InAppLinkUtils.buildOutLink(noteFolderName, linkFileId);
                // md のリンクの形は正典 InAppLinkUtils.buildInAppLinkMarkdown（MCP の fractal_attach inapp-link と同じ — spec 20261216-0102-mcp-remaining-parity）
                try { navigator.clipboard.writeText(window.InAppLinkUtils.buildInAppLinkMarkdown(file.title, link)); } catch (err) { /* ignore */ }
            });
        }
        // FR-MV-01: 別 Note へ移動 (QuickPick は host 側)。file item のみ (outliner/md)。
        addContextItem(contextMenu, i18n.notesMoveOtherNote || 'Move Other Note', function() {
            closeContextMenu();
            if (bridge.moveToOtherNote) { bridge.moveToOtherNote(file.id || fileId); }
        });
        // v11: Set Color メニュー項目 (stopProp=true でメニュー内での遷移を維持)
        addContextItem(contextMenu, i18n.notesSetColor || 'Set Color', function() {
            renderColorPalette(contextMenu, currentColor, function(colorName) {
                bridge.setItemColor(fileId, colorName);
                closeContextMenu();
            }, function() {
                // Back: 元のメニューを再構築
                showFileContextMenu(e, file);
            });
        }, false, true);
        addContextItem(contextMenu, i18n.notesDelete || 'Delete', async function() {
            closeContextMenu();
            await bridge.deleteFile(file.filePath);
        }, true);

        document.body.appendChild(contextMenu);
        // FR-MFIT-01/02/03: viewport 収め（flip → clamp → max-height）を共有ヘルパへ委譲。
        // typeof ガードは登録漏れ時に silent no-op になるため使わず、未登録は即座に分かる形にする。
        window.__menuPlacement.place(contextMenu, { x: e.clientX, y: e.clientY });
        setTimeout(function() { document.addEventListener('click', closeContextMenu, { once: true }); }, 0);
    }

    /** v0.207.36: 指定 file id がお気に入り登録済みかどうか */
    function isFavorite(fileId) {
        return !!(structure && Array.isArray(structure.favorites) && structure.favorites.indexOf(fileId) >= 0);
    }

    function showFolderContextMenu(e, folder) {
        closeContextMenu();
        contextMenu = document.createElement('div');
        contextMenu.className = 'file-panel-context-menu';
        contextMenu.style.left = e.clientX + 'px';
        contextMenu.style.top = e.clientY + 'px';

        var currentColor = folder.color || null;

        addContextItem(contextMenu, i18n.notesNewOutline || 'New Outline here', function() {
            closeContextMenu();
            promptNewFile(folder.id);
        });
        // ADR-008: フォルダ内に Markdown ファイルを新規作成
        addContextItem(contextMenu, i18n.notesNewMarkdownHere || 'New Markdown here', function() {
            closeContextMenu();
            promptNewMarkdownFile(folder.id);
        });
        // spec 20261201-1713-canvas D3: 同じ場所にキャンバスを新規作成
        addContextItem(contextMenu, i18n.notesNewCanvasHere || 'New Canvas here', function() {
            closeContextMenu();
            promptNewCanvasFile(folder.id);
        });
        addContextItem(contextMenu, i18n.notesNewFolder || 'New Subfolder', function() {
            closeContextMenu();
            promptNewFolder(folder.id);
        });
        // FR-FTM-02 (sprint 20260818-183407): 共通 4 項目目 New link folder（このフォルダ内へ登録）
        addContextItem(contextMenu, i18n.notesNewLinkFolder || 'New link folder', function() {
            closeContextMenu();
            if (bridge.addFolderLink) bridge.addFolderLink(folder.id);
        });
        addContextItem(contextMenu, i18n.notesRename || 'Rename', function() {
            closeContextMenu();
            var folderEl = listEl.querySelector('[data-folder-id="' + CSS.escape(folder.id) + '"]');
            if (folderEl) {
                var header = folderEl.querySelector('.file-panel-folder-header');
                if (header) startRenameFolder(header, folder);
            }
        });
        // v11: Set Color メニュー項目 (stopProp=true でメニュー内での遷移を維持)
        addContextItem(contextMenu, i18n.notesSetColor || 'Set Color', function() {
            renderColorPalette(contextMenu, currentColor, function(colorName) {
                bridge.setItemColor(folder.id, colorName);
                closeContextMenu();
            }, function() {
                // Back: 元のメニューを再構築
                showFolderContextMenu(e, folder);
            });
        }, false, true);
        addContextItem(contextMenu, i18n.notesDeleteFolder || 'Delete Folder', function() {
            closeContextMenu();
            bridge.deleteFolder(folder.id);
        }, true);

        document.body.appendChild(contextMenu);
        // FR-MFIT-01/02/03: viewport 収め（flip → clamp → max-height）を共有ヘルパへ委譲。
        // typeof ガードは登録漏れ時に silent no-op になるため使わず、未登録は即座に分かる形にする。
        window.__menuPlacement.place(contextMenu, { x: e.clientX, y: e.clientY });
        setTimeout(function() { document.addEventListener('click', closeContextMenu, { once: true }); }, 0);
    }

    function addContextItem(menu, label, onClick, danger, stopProp) {
        var item = document.createElement('div');
        item.className = 'file-panel-context-item' + (danger ? ' danger' : '');
        item.textContent = label;
        item.addEventListener('click', function(e) {
            if (stopProp) e.stopPropagation();
            onClick(e);
        });
        menu.appendChild(item);
    }

    function closeContextMenu() {
        if (contextMenu && contextMenu.parentNode) {
            contextMenu.parentNode.removeChild(contextMenu);
            contextMenu = null;
        }
    }

    // v11: カラーパレット UI をコンテキストメニュー内に描画
    function renderColorPalette(menu, currentColor, onPick, onBack) {
        // menu の innerHTML をクリアしてパレット UI に置換
        menu.innerHTML = '';

        // ← Set Color (Back ボタン)
        var backBtn = document.createElement('div');
        backBtn.className = 'file-panel-color-back';
        backBtn.textContent = '← ' + (i18n.notesSetColor || 'Set Color');
        backBtn.addEventListener('click', function(e) {
            e.stopPropagation();
            onBack();
        });
        menu.appendChild(backBtn);

        // カラーグリッド (5x4 = 20色)
        var grid = document.createElement('div');
        grid.className = 'file-panel-color-grid';

        // NOTES_COLOR_PALETTE を参照 (グローバル window または require)
        var palette = (typeof NOTES_COLOR_PALETTE !== 'undefined')
            ? NOTES_COLOR_PALETTE
            : (typeof window !== 'undefined' && window.NOTES_COLOR_PALETTE)
                ? window.NOTES_COLOR_PALETTE
                : [];

        palette.forEach(function(c) {
            var swatch = document.createElement('div');
            swatch.className = 'file-panel-color-swatch' + (currentColor === c.name ? ' active' : '');
            swatch.style.backgroundColor = c.hex;
            swatch.dataset.color = c.name;
            swatch.title = c.name;
            swatch.addEventListener('click', function(e) {
                e.stopPropagation();
                onPick(c.name);
            });
            grid.appendChild(swatch);
        });

        menu.appendChild(grid);

        // None ボタン
        var noneBtn = document.createElement('div');
        noneBtn.className = 'file-panel-color-none';
        noneBtn.textContent = i18n.notesColorNone || 'None';
        noneBtn.addEventListener('click', function(e) {
            e.stopPropagation();
            onPick(null);
        });
        menu.appendChild(noneBtn);
    }

    // ── Drag & Drop ──

    // v0.207.77 (D&D Feature B): outliner page-node からの drag 判定。
    // dragstart で application/x-fractal-out-node-page を setData している経路。
    var OUT_NODE_PAGE_MIME = 'application/x-fractal-out-node-page';

    function isOutNodePageDrag(e) {
        if (!e || !e.dataTransfer) return false;
        var types = Array.from(e.dataTransfer.types || []);
        return types.indexOf(OUT_NODE_PAGE_MIME) !== -1;
    }

    // TASK-19 (sprint 20260804-145603): md editor 内 subpage リンク → ツリー D&D。
    // editor.js の dragstart（a[data-subpage] のみ）が setData する。Link は積まれない。
    var MD_SUBPAGE_MIME = 'application/x-fractal-md-subpage';
    function isMdSubpageDrag(e) {
        if (!e || !e.dataTransfer) return false;
        var types = Array.from(e.dataTransfer.types || []);
        return types.indexOf(MD_SUBPAGE_MIME) !== -1;
    }
    function readMdSubpagePayload(e) {
        try {
            var raw = e.dataTransfer.getData(MD_SUBPAGE_MIME);
            if (!raw) return null;
            var p = JSON.parse(raw);
            return (p && p.href && p.sourceMdPath) ? p : null;
        } catch (err) { return null; }
    }

    // FR-TF-05b (sprint 20260809): Outliner の file node（📎 アイコン）→ tree への drag。
    // outliner.js dragstart が application/x-fractal-out-node-file を setData（payload {outFileKey, nodeId}・絶対パス不含）。
    var OUT_NODE_FILE_MIME = 'application/x-fractal-out-node-file';
    function isOutNodeFileDrag(e) {
        if (!e || !e.dataTransfer) return false;
        var types = Array.from(e.dataTransfer.types || []);
        return types.indexOf(OUT_NODE_FILE_MIME) !== -1;
    }
    function readOutNodeFilePayload(e) {
        try {
            var raw = e.dataTransfer.getData(OUT_NODE_FILE_MIME);
            if (!raw) return null;
            var p = JSON.parse(raw);
            return (p && p.outFileKey && p.nodeId) ? p : null;
        } catch (err) { return null; }
    }

    // spec 20261208-1235-canvas-as-attachment D8: outliner / mindmap のキャンバスのノードのアイコン → tree への drag（payload
    // {outFileKey, nodeId, canvasId, title}）。添付 payload（x-fractal-out-node-assets — kind 'canvas'）も一緒に積まれるので、ツリーの
    // 行・余白・フォルダの中への登録は添付の道（tryDispatchNodeAssetsDrop → notesRegisterNodeAssets）。ここは .out 行・md 行の受け手が使う
    var OUT_NODE_CANVAS_MIME = 'application/x-fractal-out-node-canvas';
    function isOutNodeCanvasDrag(e) {
        if (!e || !e.dataTransfer) return false;
        var types = Array.from(e.dataTransfer.types || []);
        return types.indexOf(OUT_NODE_CANVAS_MIME) !== -1;
    }
    function readOutNodeCanvasPayload(e) {
        try {
            var raw = e.dataTransfer.getData(OUT_NODE_CANVAS_MIME);
            if (!raw) return null;
            var p = JSON.parse(raw);
            return (p && p.outFileKey && p.nodeId) ? p : null;
        } catch (err) { return null; }
    }

    // FR-TF-06b (sprint 20260809): md editor 内の file リンク（📎 アンカー）→ tree への drag。
    // editor.js dragstart が application/x-fractal-md-filelink を setData（payload {href, sourceMdPath}）。
    // 重要: md-subpage と payload shape（href/sourceMdPath）が同一のため、必ず MIME 種別で判別する
    // （payload 形状で分岐すると subpage/filelink を取り違える — designer_failures「2 端配線」の教訓）。
    var MD_FILELINK_MIME = 'application/x-fractal-md-filelink';
    function isMdFileLinkDrag(e) {
        if (!e || !e.dataTransfer) return false;
        var types = Array.from(e.dataTransfer.types || []);
        return types.indexOf(MD_FILELINK_MIME) !== -1;
    }
    function readMdFileLinkPayload(e) {
        try {
            var raw = e.dataTransfer.getData(MD_FILELINK_MIME);
            if (!raw) return null;
            var p = JSON.parse(raw);
            return (p && p.href && p.sourceMdPath) ? p : null;
        } catch (err) { return null; }
    }

    // W4: md の範囲選択から運んだ複数リンク（📎 / subpage 混在可）を選択順の 1 本にして返す
    //（受け手 1 つにつき bridge 1 回の材料）。1 件だけ / どちらの MIME も無いときは null = 従来の単一経路。
    // getData は drop 時にしか読めないので drop handler からだけ呼ぶ
    function readMdLinksBatch(e) {
        if (!isMdSubpageDrag(e) && !isMdFileLinkDrag(e)) return null;
        // batch-payload.js が無い面（単体で組んだハーネス等）は従来の単一経路のまま
        if (!window.__batchPayload || typeof window.__batchPayload.mergeMdLinksBySeq !== 'function') return null;
        var pF = null, pS = null;
        try { pF = JSON.parse(e.dataTransfer.getData(MD_FILELINK_MIME) || 'null'); } catch (err) { pF = null; }
        try { pS = JSON.parse(e.dataTransfer.getData(MD_SUBPAGE_MIME) || 'null'); } catch (err) { pS = null; }
        var batch = window.__batchPayload.mergeMdLinksBySeq(pF, pS);
        return (batch.items.length > 1 && batch.sourceMdPath) ? batch : null;
    }
    // W4: 複数リンクをツリーへ登録（root / 余白 / folder 行 / 行の前後）。複数でなければ false（呼び出し側が単一経路へ）。
    // 挿入位置は insFn で遅延評価する（resolveGapInsert は lastDropLine を消費するので、単一経路に落ちるときは呼ばない）
    function dispatchMdLinksRegisterBatch(e, insFn) {
        var batch = readMdLinksBatch(e);
        if (!batch) return false;
        var ins = insFn();
        clearAllDragOver();
        removeDropIndicator();
        if (typeof bridge.notesRegisterFromMdLinksBatch === 'function') {
            bridge.notesRegisterFromMdLinksBatch(batch, ins.parentId, ins.index);
        }
        return true;
    }

    /**
     * 2026-12-13（ツリーの D&D の対応表の監査）: 行の上・中・下の帯を測る要素。仮想フォルダは**見出しの行**
     *（drop の相手 = `[data-item-id]` の wrapper は開いていると子の行も含むので、子の数で帯がずれ、開いたフォルダの見出しの真ん中が
     * 「フォルダの前」の線になっていた — 子が 3 つ以上なら見出しのどこでもフォルダの中へ入れられなかった）
     */
    function dropZoneElOf(targetEl) {
        if (targetEl && targetEl.classList && targetEl.classList.contains('file-panel-folder')) {
            return targetEl.querySelector(':scope > .file-panel-folder-header') || targetEl;
        }
        return targetEl;
    }
    /** 帯の位置（0 = 行の上端 / 1 = 下端）。仮想フォルダは見出しの行で測る（dropZoneElOf） */
    function dropZoneRatio(targetEl, clientY) {
        var rect = dropZoneElOf(targetEl).getBoundingClientRect();
        return rect.height ? (clientY - rect.top) / rect.height : 0;
    }
    /**
     * 開いていて子のある仮想フォルダの最初の子の行（無ければ null）。その見出しの下の帯（> 0.60）= 見出しと最初の子の間なので、
     * 線は「最初の子の前」（フォルダの中の先頭）。旧: 「フォルダの後ろ」の線が子をすべて越えたフォルダの下端に出ていた
     */
    function firstChildOfOpenFolder(targetEl) {
        if (!targetEl || !targetEl.classList || !targetEl.classList.contains('file-panel-folder') || targetEl.classList.contains('collapsed')) { return null; }
        var ch = targetEl.querySelector(':scope > .file-panel-folder-children');
        for (var c = ch ? ch.firstElementChild : null; c; c = c.nextElementSibling) {
            if (c.classList && c.classList.contains('file-panel-drop-line')) { continue; }
            if (c.dataset && c.dataset.itemId) { return c; }
        }
        return null;
    }

    // 外部 drop / subpage / out-node-file / md-filelink の drop 位置 → 兄弟挿入 {parentId, index} 解決。
    function computeSiblingInsert(targetEl, e) {
        var ratio = dropZoneRatio(targetEl, e.clientY);
        // 2026-12-13: 開いたフォルダの見出しの下の帯 = 最初の子の前（dragover の線と同じ — firstChildOfOpenFolder）
        if (ratio >= 0.5) {
            var firstKid = firstChildOfOpenFolder(targetEl);
            if (firstKid) { return { parentId: targetEl.dataset.folderId || targetEl.dataset.itemId, index: 0 }; }
        }
        var parentId = targetEl.dataset.parentId || null;
        var sib = getChildIdsOfParent(parentId);
        var idx = sib.indexOf(targetEl.dataset.itemId);
        if (idx === -1) idx = sib.length;
        return { parentId: parentId, index: ratio < 0.5 ? idx : idx + 1 };
    }

    /**
     * W5: 外部 payload（md の subpage / 📎、outliner の file / 添付、linkedfd のエントリ、外部ファイル）の
     * item 上 drop 位置。仮想フォルダ行の中央帯（0.25-0.60 — dragover の「フォルダの中」表示と同じ帯）=
     * フォルダ内末尾、それ以外 = 兄弟挿入（computeSiblingInsert）。全ての外部 payload がこの 1 つを通る
     *（2026-12-13: outliner の 📄 アイコン = Feature B もここを通す — 旧はフォルダの中の先頭で、ほかの外部 payload と食い違っていた）。
     */
    function computeExternalDropInsert(targetEl, e) {
        if (targetEl.dataset.itemType === 'folder' || targetEl.classList.contains('file-panel-folder-header')) {
            var ratio = dropZoneRatio(targetEl, e.clientY);
            if (ratio >= 0.25 && ratio <= 0.60) {
                var folderId = targetEl.dataset.folderId || targetEl.dataset.itemId;
                return { parentId: folderId, index: getChildIdsOfParent(folderId).length };
            }
        }
        return computeSiblingInsert(targetEl, e);
    }

    function readOutNodePagePayload(e) {
        try {
            var raw = e.dataTransfer.getData(OUT_NODE_PAGE_MIME);
            if (!raw) return null;
            return JSON.parse(raw);
        } catch (err) {
            return null;
        }
    }

    // node-move-to-other-outliner: outliner node（サブツリー）→ 別 .out への move 用 MIME。
    // dragstart（outliner.js）で notes モードの全 node に載る（page 有無問わず）。payload {outFileKey, nodeId}。
    // FR-FLV-20 (W2 受信 — sprint 20260817-053313): フォルダビューのエントリ → Note ツリー移動。
    // payload = { folderLinkId, relPath, isDir }（絶対パス不含 = INV-4）。isDir=true は不受理通知。
    var FOLDER_VIEW_ENTRY_MIME = 'application/x-fractal-folderview-entry';

    function isFolderViewEntryDrag(e) {
        if (!e || !e.dataTransfer) return false;
        var types = Array.from(e.dataTransfer.types || []);
        return types.indexOf(FOLDER_VIEW_ENTRY_MIME) !== -1;
    }

    function readFolderViewEntryPayload(e) {
        try {
            var raw = e.dataTransfer.getData(FOLDER_VIEW_ENTRY_MIME);
            if (!raw) return null;
            return JSON.parse(raw);
        } catch (err) {
            return null;
        }
    }

    /** W2 の共通 dispatch: isDir 不受理通知 or bridge.folderViewMoveToTree（#14） */
    /**
     * FR-MSEL-02 (§4-1): fv エントリ drop の dispatch。**新旧両形式**を受ける。
     *   旧（単一）: `{ folderLinkId, relPath, isDir }`
     *   新（複数）: `{ v:1, folderLinkId, items:[{…}], excludedDirs }`
     * 旧形式を 1 件として扱うので、既存の単一 drop TC は無変更で green のまま。
     *
     * 複数件は **選択順に index を進めて N 回**呼ぶ（既存の単一 drop の意味論を N 回適用）。
     * host 側で 1 件ずつ独立に処理され（`runBatchTransfer` と同じ規約）、
     * ある 1 件の失敗が他の source を消すことはない。
     */
    function dispatchFolderViewEntryDrop(payload, parentId, index) {
        if (!payload) return;
        // 🔴 正規化は共有ヘルパ 1 箇所（reviewer iteration 1 QUAL-3）
        var list = window.__batchPayload.extractBatchItems(payload);
        var linkId = payload.folderLinkId;
        var files = [];
        var dirCount = (typeof payload.excludedDirs === 'number') ? payload.excludedDirs : 0;
        for (var i = 0; i < list.length; i++) {
            var it = list[i];
            if (!it) { continue; }
            var lid = it.folderLinkId || linkId;
            if (!lid || it.relPath === undefined) { continue; }
            // FR-FDP-05 / ADRL-0122（TASK-10）: **フォルダも通す**（旧実装は isDir を dirCount に
            // 振り替えて捨てていた = ユーザー観測 2 件目「linkedfd → note ツリーに複数フォルダを落とせない」の
            // webview 側の実体）。host は `registerFolderTreeFromFs` で走査 + 台帳登録を行う。
            files.push({ folderLinkId: lid, relPath: it.relPath });
        }
        // 受け手が扱えない種別が payload に載っていた場合の除外通知（フォルダは通るので通常 0 件）
        if (dirCount > 0 && typeof bridge.notifyError === 'function') {
            var tpl = i18n.folderTransferExcluded || '{count} item(s) were excluded.';
            bridge.notifyError(String(tpl).replace('{count}', String(dirCount)));
        }
        if (files.length === 0) { return; }
        // 🔴 NFR-MSEL-02 (§4-3b / TASK-29): **複数は配列 bridge を 1 回**呼ぶ。
        // ここで N 回ループすると host 側の件数ゲート（checkBatchLimit）を構造的に迂回する
        //（reviewer iteration 1 SEC-1 の実害 — 2001 件が無確認で逐次処理された）。
        // 単一は従来の単一 bridge のまま（既存 TC を 1 本も壊さない）。
        if (files.length === 1) {
            if (typeof bridge.folderViewMoveToTree === 'function') {
                bridge.folderViewMoveToTree(files[0].folderLinkId, files[0].relPath, parentId, index);
            }
            return;
        }
        if (typeof bridge.folderViewMoveToTreeBatch === 'function') {
            bridge.folderViewMoveToTreeBatch(linkId, files, parentId, index);
        }
    }

    var OUT_NODE_SUBTREE_MIME = 'application/x-fractal-out-node-subtree';

    // FR-NDA-01/02（sprint 20260901-075849 / ADRL-0107）: node 添付集合の payload。
    // バレット drag / mindmap node box drag が積む（送り手 = outliner.js / mindmap-render.js）。
    var OUT_NODE_ASSETS_MIME = 'application/x-fractal-out-node-assets';

    function isOutNodeAssetsDrag(e) {
        if (!e || !e.dataTransfer) return false;
        return Array.from(e.dataTransfer.types || []).indexOf(OUT_NODE_ASSETS_MIME) !== -1;
    }

    /**
     * 2026-09-05（rc.15 実機・裁定 R32）: **`items`（複数選択）だけの payload を捨てていた**。
     * 送り手（outliner.js `buildNodeAssetsPayload`）は「drag した node 自身の添付」を `assets`、
     * 「選択集合全体の添付」を `items` に積むので、掴んだ node が素の text node（添付なし）だと
     * `assets: []` + `items: [...]` になる。旧条件（`assets.length === 0` で null）はこれを
     * **選択集合ごと無視**していたため、複数選択中の note tree への drop が無反応だった
     *（FR-NDA-05 / FR-MSEL の穴。テストが payload を手書きしていたため露出しなかった）。
     * 受理条件は「`assets` か `items` の**どちらか**に添付が 1 つ以上あること」。
     */
    function readOutNodeAssetsPayload(e) {
        try {
            var raw = e.dataTransfer.getData(OUT_NODE_ASSETS_MIME);
            if (!raw) return null;
            var p = JSON.parse(raw);
            if (!p || p.v !== 1) { return null; }   // v 不一致は無視（前方互換）
            var hasOwn = Array.isArray(p.assets) && p.assets.length > 0;
            var hasItems = false;
            if (Array.isArray(p.items)) {
                for (var ai = 0; ai < p.items.length; ai++) {
                    var it = p.items[ai];
                    if (it && it.nodeId && Array.isArray(it.assets) && it.assets.length > 0) { hasItems = true; break; }
                }
            }
            if (!hasOwn && !hasItems) { return null; }   // 添付が 1 つもなければ「添付 drag」ではない
            return p;
        } catch (err) {
            return null;
        }
    }

    /**
     * FR-NDA-02: 添付 payload を最優先で受ける共通 dispatch（3 つの drop 面から呼ぶ）。
     *
     * 意味論は **drop 先で決まる**（ADRL-0107）— note ツリーでは添付 payload を
     * subtree payload より優先する。outliner 内の drop は従来どおり subtree 優先で不変。
     *
     * @returns true = 処理した（呼び出し側は return する）
     */
    function tryDispatchNodeAssetsDrop(e, resolveInsert) {
        var payload = isOutNodeAssetsDrag(e) ? readOutNodeAssetsPayload(e) : null;
        if (!payload) { return false; }
        clearAllDragOver();
        removeDropIndicator();
        var ins = resolveInsert();
        if (typeof bridge.notesRegisterNodeAssets === 'function') {
            bridge.notesRegisterNodeAssets(payload, ins.parentId, ins.index);
        }
        return true;
    }

    function isOutNodeSubtreeDrag(e) {
        if (!e || !e.dataTransfer) return false;
        var types = Array.from(e.dataTransfer.types || []);
        return types.indexOf(OUT_NODE_SUBTREE_MIME) !== -1;
    }

    function readOutNodeSubtreePayload(e) {
        try {
            var raw = e.dataTransfer.getData(OUT_NODE_SUBTREE_MIME);
            if (!raw) return null;
            return JSON.parse(raw);
        } catch (err) {
            return null;
        }
    }

    /**
     * 2026-12-13: 外から来た drag がツリーに置ける物を運ぶか（ツリーの行の前後・余白・フォルダの中へ兄弟として登録できる）。
     * outliner の添付 payload / 📄・📎 アイコン、md のリンク（subpage・📎・キャンバスの絵のカード・範囲選択の複数）、linkedfd view のエントリ。
     * 置けないのは outliner の添付の無い node の subtree だけの drag（文字だけの node — 余白・md 行の上下帯に落としても何も起きない）
     */
    function carriesTreeItem(e) {
        return isOutNodeAssetsDrag(e) || isOutNodePageDrag(e) || isOutNodeFileDrag(e)
            || isMdSubpageDrag(e) || isMdFileLinkDrag(e) || isFolderViewEntryDrag(e);
    }
    /**
     * 2026-12-13: ツリーに置ける物の無い outliner の drag（添付の無い node の subtree だけ・複数選択でも添付が 1 つも無い）。
     * 受け手は `.out` 行（その outliner へ移す）と linkedfd 行（書き出す）だけ — ほかの行では受け付けない（線・青・黄色を出さない）。
     * 旧: md・file・キャンバスの行の上下帯に線、フォルダの中に青、md 行の中央に黄色が出るのに、落としても何も起きなかった
     *（host は添付の無い node から何も集めない）。キャンバスのアイコンの payload は添付 payload と一緒に積まれる（outliner.js setIconAssetsPayload）
     */
    function isPlainOutlinerDrag(e) {
        return !dragItemId && isOutNodeSubtreeDrag(e) && !carriesTreeItem(e) && !isOutNodeCanvasDrag(e)
            && !isExternalFilesDrag(e) && !isVscodeUriListDrag(e);
    }
    /**
     * 2026-12-13（ユーザー報告: outliner のノードのファイルをツリーへ運ぶと、隣り合う 2 つの `.out` 行の間に線が出ず、そこへ落とせない）:
     * 外から来た drag（outliner のノード・md のリンク・linkedfd view のエントリ）を `.out` 行・linkedfd 行に落としたとき、「行の中」
     *（その outliner へ移す・取り込む / その linkedfd へ送る）の帯か。dragover の受け手ゾーン（黄色）と drop（dispatchExternalPayloadOnOutOrMdItem）が
     * **この 1 つ**を使う（線 = 実 drop）。
     * - ツリーに置ける物を運ぶ drag（carriesTreeItem）→ 中央帯（0.25–0.75）だけ。上下帯は行の前後の線 → 兄弟として登録（md の行と同じ帯）
     * - 置ける物が無い drag（isPlainOutlinerDrag）→ 行の全域のまま（前後に置く物が無い）
     * 旧: outliner 発は `.out` 行・linkedfd 行の全域（FR-TGT-01 / 裁定 R20・R25）、md のリンクは linkedfd 行の全域（R26）、linkedfd view の
     * エントリは `.out` 行の全域（R24 / R28）。隣り合う 2 行の境目がどちらかの行の中になり、線が出ず、その間に置けなかった
     */
    function isRowIntoZone(e, ratio) {
        return !carriesTreeItem(e) || (ratio >= 0.25 && ratio <= 0.75);
    }

    // FR-T01 (sprint 20260805-124854): Finder / VS Code Explorer からの外部ファイル D&D 判定。
    // outliner.js:1357 isFilesDragEvent の二段構え（dragover 中は types に 'Files'・drop 時は
    // 環境により types に載らないので files 実体でフォールバック）を file-panel 内に移植。
    function isExternalFilesDrag(e) {
        if (!e || !e.dataTransfer) return false;
        var types = Array.from(e.dataTransfer.types || []);
        if (types.indexOf('Files') !== -1) return true;
        // drop 時フォールバック（症状 B 対策 / dragover 中は files が空なので types 判定が効く）
        return !!(e.dataTransfer.files && e.dataTransfer.files.length > 0);
    }

    // FR-TF-17 (§4k): VS Code Explorer からの drag は files が空で application/vnd.code.uri-list
    // のみ載る（isExternalFilesDrag では構造的に受理不能）。outliner.js isVscodeUriDragEvent の字面移植。
    // text/uri-list は受けない（md editor の URL drag 用 — tree では登録意味論が未定義。ADRL-C）。
    function isVscodeUriListDrag(e) {
        return !!(e && e.dataTransfer && Array.from(e.dataTransfer.types || []).indexOf('application/vnd.code.uri-list') >= 0);
    }

    // FR-TF-17 (§4k): uri-list drop → uris[] を host へ送るだけ（FileReader 非使用・host fs 直読み）。
    // 50MB cap なし（ADRL-C Decision 2 = outliner v12 前例の既決踏襲）。0 件なら bridge を呼ばない。
    function registerVscodeUriDrop(e, parentId, index) {
        var raw = '';
        try { raw = e.dataTransfer.getData('application/vnd.code.uri-list') || ''; } catch (err) { raw = ''; }
        var uris = raw.split(/\r?\n/).map(function(s) { return s.trim(); }).filter(Boolean);
        registerDroppedUris(uris, parentId, index);
    }
    // URI の列を host へ（host が場所から読んで登録。フォルダは tree フォルダ + 中身）。
    // エクスプローラーの uri-list と、場所の取れた Finder の D&D（spec 20261119-1746 D4）が共用する
    function registerDroppedUris(uris, parentId, index) {
        if (uris.length === 0) { return; }
        if (typeof bridge.notesRegisterExternalUris === 'function') {
            bridge.notesRegisterExternalUris(uris, parentId, index);
        }
    }

    // ArrayBuffer → base64（添付 file の bytes 転送用。VS Code webview↔host は文字列が確実）。
    function arrayBufferToBase64(buffer) {
        try {
            var bytes = new Uint8Array(buffer || new ArrayBuffer(0));
            var binary = '';
            var chunk = 0x8000; // apply の引数上限を避けて分割
            for (var i = 0; i < bytes.length; i += chunk) {
                binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
            }
            if (typeof btoa === 'function') return btoa(binary);
            if (typeof Buffer !== 'undefined') return Buffer.from(bytes).toString('base64');
            return '';
        } catch (err) { return ''; }
    }

    var MAX_ATTACH_BYTES = 50 * 1024 * 1024; // FR-TF-01: 50MB 超の添付は per-file skip

    // FR-TF-01 (sprint 20260809): 外部 files を FileReader で読み bridge.notesRegisterExternalMd を 1 回呼ぶ。
    // 振り分け: .md → readAsText → {kind:'md', name, content}（従来経路 不変） /
    //          その他 → readAsArrayBuffer → base64 → {kind:'file', name, bytes}（添付 file 経路 新設）。
    // 50MB 超の file は per-file で skip し bridge.notifyError で明示通知（旧 registerExternalMdFiles の
    // 「非 md を silent skip」は撤廃）。md/file が 0 件なら bridge を呼ばない。挿入位置は呼び出し側が決定。
    // spec 20261119-1746 D4: 落とした全項目の場所が取れた（Electron 版の preload が出す）ときは、エクスプローラーからの
    // D&D と同じ registerDroppedUris（host が場所から読む。HTML・md が参照するファイルも運べる / フォルダもそのまま /
    // 50MB の上限なし）。取れない（VS Code 版）ときは下の従来の中身の経路。場所は drop の最中に同期で読む
    function registerExternalDroppedFiles(e, parentId, index) {
        var finderUris = (window.__fractalFinderDrop && typeof bridge.notesRegisterExternalUris === 'function')
            ? window.__fractalFinderDrop.uris(e.dataTransfer) : null;
        if (finderUris) {
            registerDroppedUris(finderUris, parentId, index);
            return;
        }
        var files = [];
        // 2026-09-05 R27: Finder のフォルダ（DirectoryEntry）は中身を読んで tree フォルダとして登録
        //（reader は outliner.js の __outlinerReadDirectoryEntry を共用 — notes は常に同 document）
        var dirEntriesX = [];
        var plainFromItems = null;
        try {
            if (e.dataTransfer && e.dataTransfer.items) {
                plainFromItems = [];
                for (var xi = 0; xi < e.dataTransfer.items.length; xi++) {
                    var xit = e.dataTransfer.items[xi];
                    var xent = xit.webkitGetAsEntry && xit.webkitGetAsEntry();
                    if (xent && xent.isDirectory) { dirEntriesX.push(xent); continue; }
                    if (xit.kind === 'file') { var xf = xit.getAsFile(); if (xf) { plainFromItems.push(xf); } }
                }
            }
        } catch (xerr) { dirEntriesX = []; plainFromItems = null; }
        if (dirEntriesX.length > 0) {
            var dirReader = window.__outlinerReadDirectoryEntry;
            if (typeof dirReader === 'function' && typeof bridge.notesRegisterExternalFolder === 'function') {
                var baseIndex = index;   // 非同期 callback が下の index += を見ないよう固定
                dirEntriesX.forEach(function (de, di) {
                    dirReader(de).then(function (payload) {
                        if (payload) { bridge.notesRegisterExternalFolder(payload, parentId, baseIndex + di); }
                    }).catch(function () {
                        if (typeof bridge.notifyError === 'function') { bridge.notifyError(i18n.folderViewNoFolderDrop || 'Folders cannot be dropped here.'); }
                    });
                });
                index += dirEntriesX.length;   // 続くファイル群はフォルダの後ろに
            } else if (typeof bridge.notifyError === 'function') {
                bridge.notifyError(i18n.folderViewNoFolderDrop || 'Folders cannot be dropped here.');
            }
            files = plainFromItems || [];
        } else if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files.length > 0) {
            files = Array.prototype.slice.call(e.dataTransfer.files);
        } else if (e.dataTransfer && e.dataTransfer.items) {
            // 環境により files が空で items のみ載る場合のフォールバック
            var items = Array.prototype.slice.call(e.dataTransfer.items);
            for (var k = 0; k < items.length; k++) {
                if (items[k].kind === 'file') {
                    var gf = items[k].getAsFile();
                    if (gf) files.push(gf);
                }
            }
        }
        if (files.length === 0) return;
        var readOne = function(file) {
            return new Promise(function(resolve) {
                var name = file.name || '';
                if (/\.md$/i.test(name)) {
                    var tr = new FileReader();
                    tr.onload = function() { resolve({ kind: 'md', name: name, content: String(tr.result || '') }); };
                    tr.onerror = function() { resolve(null); };
                    tr.readAsText(file);
                    return;
                }
                // 非 md = 添付 file。50MB 超は skip + 明示通知（silent skip しない）。
                if (typeof file.size === 'number' && file.size > MAX_ATTACH_BYTES) {
                    if (bridge && typeof bridge.notifyError === 'function') {
                        bridge.notifyError((i18n.notesAttachTooLarge || 'File too large (skipped, max 50MB): ') + name);
                    }
                    resolve(null);
                    return;
                }
                var br = new FileReader();
                br.onload = function() { resolve({ kind: 'file', name: name, bytes: arrayBufferToBase64(br.result) }); };
                br.onerror = function() { resolve(null); };
                br.readAsArrayBuffer(file);
            });
        };
        Promise.all(files.map(readOne)).then(function(results) {
            var itemsPayload = results.filter(function(r) { return r; });
            if (itemsPayload.length === 0) return;
            if (typeof bridge.notesRegisterExternalMd === 'function') {
                bridge.notesRegisterExternalMd(itemsPayload, parentId, index);
            }
        });
    }

    /**
     * FR-MSEL-04 (§4-2): 複数選択 drag のときに運ぶ item を種別ごとに分けて返す。
     *
     * **種別ごとに別 MIME を積む**設計（§4-2）なので、ここで種別ごとの配列を作る。
     * `dragover` では payload が読めず `types` しか見えないため、種別を別 type にしておくと
     * **受け手が dragover の時点で「自分が扱える種別が 1 つでもあるか」を判定できる**。
     *
     * @returns `{ md: [ids], file: [ids], out: [ids], folder: [ids] }`（すべて描画順）
     */
    function treeSelectionByExt() {
        return treeItemsByExt(treeSelection);
    }

    /**
     * treeSelectionByExt の本体（ids = 描画順の id の列）。spec 20261207-0012 D2: 検索結果の「ファイルをコピー」は
     * その 1 件の列で呼ぶ（ツリーの行を選んでコピーしたのと同じ関数 — L-20261105-batch-path-invariants）
     */
    function treeItemsByExt(ids) {
        var res = { md: [], file: [], out: [], folder: [], canvas: [] };
        for (var i = 0; i < ids.length; i++) {
            var id = ids[i];
            var el2 = listEl ? listEl.querySelector('[data-item-id="' + id + '"]') : null;
            if (!el2) { continue; }
            var ext = el2.dataset.fileExt || (el2.dataset.itemType === 'folder' ? 'folder' : null);
            // §4-2 rev2（TASK-45）: `seq` = 選択順 index。受け手が両 MIME を結合するときの並べ替えキー
            // （種別ごとに別 MIME で運ぶため、これが無いと種別を跨いだ選択順が復元できない）
            if (ext === 'md') { res.md.push({ id: id, filePath: el2.dataset.filePath || null, seq: i }); }
            else if (ext === 'file') { res.file.push({ id: id, seq: i }); }
            else if (ext === 'out') { res.out.push({ id: id, seq: i }); }   // ★ payload には載せない（R3）
            else if (ext === 'folder') { res.folder.push({ id: id, seq: i }); }   // FR-FDP-01 / DOM-SelectionSeqParity（TASK-03）: 他 3 種と対称に seq を持つ
            else if (ext === 'canvas') { res.canvas.push({ id: id, seq: i }); }   // spec 20261201-1713-canvas: payload には載せない（.out と同じ）
        }
        return res;
    }

    /**
     * FR-MSEL-04 rev3（ユーザー裁定 2026-09-04・手動テスト (1)）: ツリー**内**の複数選択 D&D で運ぶ item 配列。
     * md + file を `seq`（選択順 = 描画順）で 1 本に結合する（§4-2 rev2 と同じ結合 = 件数ゲートが合計で 1 回効く）。
     * `.out` / folder link は載せない（R3。除外件数の通知は dragend の既存経路）。
     * @returns {{kind:'md'|'file', id:string, filePath:string|null}[]}
     */
    function treeSelectionTransferItems() {
        var byExt = treeSelectionByExt();
        // FR-FDP-01（TASK-03）: folder を第 3 の種別として結合する（選択順は seq で復元）。
        // spec 20261208-1235-canvas-as-attachment D8: キャンバスも（.out 行 = ノードのキャンバス・md 行 = md のキャンバス — host の batch が受ける）
        return window.__batchPayload.mergeTreeItemsBySeq(byExt.md, byExt.file, byExt.folder, null, byExt.canvas);
    }

    /** 複数選択 drag 中か（drag した行が選択集合に含まれ、集合が 2 件以上）。 */
    function isMultiTreeDrag() {
        return !!dragItemId && treeSelection.length > 1 && treeSelection.indexOf(dragItemId) >= 0;
    }

    /**
     * FR-MSEL-05（TASK-87 / 裁定 R24）: ツリー**内**の移動で実際に動かす id 群（描画順）。
     *
     * 単一 drag は `[dragItemId]`（従来経路と同一）。複数選択 drag は選択集合そのものだが、
     * **祖先も選択されている子孫は落とす** — フォルダは子を連れて動くため、親子を別々に
     * 動かすと子が親の外へ出てしまう（親の移動に付いて動くのが期待動作）。
     */
    function treeMoveIds() {
        if (!dragItemId) { return []; }
        if (!isMultiTreeDrag()) { return [dragItemId]; }
        var ids = treeSelection.slice();   // treeSelection は描画順に正規化済み
        return ids.filter(function (id) {
            for (var p = findParentIdOf(id); p; p = findParentIdOf(p)) {
                if (ids.indexOf(p) >= 0) { return false; }
            }
            return true;
        });
    }

    /**
     * FR-MSEL-05（TASK-87）: ツリー内移動の dispatch を 1 点に集約する。
     *
     * @param parentId    移動先の親（null = ルート）
     * @param indexSingle 単一移動用の挿入位置（同一親内の前方移動で -1 調整済み）
     * @param indexRaw    一括移動用の挿入位置（**調整前** = 移動元を抜く前の兄弟配列上の位置。
     *                    host は index ではなく anchor で覚えるため調整を掛けてはいけない）
     *
     * 🔴 複数は配列 bridge を **1 回**だけ呼ぶ（N 回ループすると保存も postback も N 回走り、
     * 2 件目以降の index が崩れる — reviewer iteration 1 SEC-1 と同じ規律）。
     */
    function dispatchTreeMove(parentId, indexSingle, indexRaw) {
        var ids = treeMoveIds();
        if (ids.length === 0) { return; }
        // FR-MSEL-04 R3 との差: ツリー内移動では `.out` も**実際に動く**（除外していない）ので、
        // dragend の「N outline file(s) skipped」通知を出してはならない（set = dragstart と対の clear）。
        // フォルダも同じく実際に動くので、フォルダの通知も出さない（W13）。
        // spec 20261208-1235（レビュー F4）: 1 件の移動でも先に外す（1 つのキャンバスを掴むと dragstart が数える — 並べ替え・フォルダへ
        // 入れるたびに「キャンバスを外した」と誤って知らせていた）
        dragExcludedOut = 0;
        dragExcludedFolder = 0;
        dragExcludedCanvas = 0;   // canvas もツリー内では実際に動く
        if (ids.length === 1) { bridge.moveItem(ids[0], parentId, indexSingle); return; }
        if (typeof bridge.moveItems === 'function') {
            bridge.moveItems(ids, parentId, indexRaw);
            return;
        }
        bridge.moveItem(ids[0], parentId, indexSingle);   // moveItems 未実装 host へのフォールバック
    }

    /**
     * FR-MSEL-04 rev3: ツリー item（`.out` / md / linkedfd）の**中央帯**へ落とされたツリー item 群を host へ渡す。
     *
     * 手動テスト (1) の裁定: ツリーで複数選択するとメインペインの内容が選択に追従して変わるため、
     * 「コンテンツ領域の 3 面へ複数 D&D」は成立しない。代わりに**ツリー内の受け手 item** へ落とす。
     *
     * - `.out` item: md → page node / file → file node を **1 batch**（`notesImportTreeItemsIntoOutItemBatch`。
     *   対象 `.out` が開いていなくても host が JSON を直接更新する = 既存 `notesImportMdIntoOut` と同じ契約）
     * - md item: md → subpage リンク追記 / file → 📎 リンク追記を **1 batch**（`attachTreeItemsIntoMdItemBatch`）
     * - linkedfd item: root 直下へ**複製**（FR-DCP-02 と同一経路 `folderViewMoveIn(Batch)`、dst = ''）
     *
     * 🔴 単一（1 件）は既存の単一 bridge を呼ぶ（既存 TC を壊さない）。複数は配列 bridge を **1 回**
     *（N 回ループすると host の件数ゲートを迂回する — reviewer iteration 1 SEC-1）。
     */
    function dispatchTreeItemsOnTreeItem(targetExt, targetId, items) {
        // W13: ここへ渡す items にはフォルダも入り、host が「扱えない」を集計して通知する。
        // dragend の「フォルダを外した」通知と二重にしない
        dragExcludedFolder = 0;
        dragExcludedCanvas = 0;   // spec 20261208-1235 D8: キャンバスも（.out・md 行は運ぶ・linkedfd 行は host が理由付きで数える）
        if (!items || items.length === 0) { return; }
        var single = items.length === 1 ? items[0] : null;
        if (targetExt === 'out') {
            if (single && single.kind === 'md' && typeof bridge.notesImportMdIntoOut === 'function') {
                bridge.notesImportMdIntoOut(single.id, targetId); return;
            }
            if (single && single.kind === 'file' && typeof bridge.notesImportFileIntoOut === 'function') {
                bridge.notesImportFileIntoOut(single.id, targetId); return;
            }
            if (typeof bridge.notesImportTreeItemsIntoOutItemBatch === 'function') {
                bridge.notesImportTreeItemsIntoOutItemBatch(items, targetId);
            }
            return;
        }
        if (targetExt === 'md') {
            if (single && single.kind === 'file' && typeof bridge.notesAttachFileIntoMd === 'function') {
                bridge.notesAttachFileIntoMd(single.id, targetId); return;
            }
            if (typeof bridge.attachTreeItemsIntoMdItemBatch === 'function') {
                bridge.attachTreeItemsIntoMdItemBatch(items, targetId);
            }
            return;
        }
        if (targetExt === 'folder') {
            if (single && typeof bridge.folderViewMoveIn === 'function') {
                bridge.folderViewMoveIn(targetId, '', single.kind, single.id); return;
            }
            if (typeof bridge.folderViewMoveInBatch === 'function') {
                bridge.folderViewMoveInBatch(targetId, '', items.map(function (it) {
                    return { srcKind: it.kind, srcItemId: it.id };
                }));
            }
        }
    }

    /**
     * 2026-09-04（rc.7 手動テスト (2)(3)）: note tree の **`.out` item / md item を drop 先**にする外部 payload の dispatch。
     *
     * | 送り手 | → `.out` item | → md item（中央帯 25–75%） |
     * |---|---|---|
     * | outliner node（subtree / page アイコン / file アイコン。複数可） | node（subtree）ごとその outliner へ move（isRowIntoZone の帯 = ツリーに置ける物を運ぶ drag は中央帯・添付の無い subtree だけの drag は item 全域 = TC-NM-11） | 添付を md へリンク化（page → subpage / file → 📎 / 画像）+ node から外す |
     * | md editor の subpage / 📎 リンク | 中央帯: page / file node として root 先頭へ | リンクを対象 md へ移す |
     *
     * 上記に当たらないとき（`.out` / md item の上下帯 / 中央帯以外の md リンク 等）は false を返し、従来の経路
     *（添付 → 兄弟 item 登録 / Feature B / 兄弟挿入）に落ちる。
     * @returns handled
     */
    function dispatchExternalPayloadOnOutOrMdItem(e, tEl) {
        var ext = tEl.dataset.fileExt;
        if (tEl.dataset.itemType !== 'file' || (ext !== 'out' && ext !== 'md' && ext !== 'folder')) { return false; }
        var targetId = tEl.dataset.itemId;
        var targetOutPath = tEl.dataset.filePath;
        var rect = tEl.getBoundingClientRect();
        var ratio = rect.height ? (e.clientY - rect.top) / rect.height : 0;
        var center = ratio >= 0.25 && ratio <= 0.75;
        var subtree = isOutNodeSubtreeDrag(e) ? readOutNodeSubtreePayload(e) : null;
        var assetsP = isOutNodeAssetsDrag(e) ? readOutNodeAssetsPayload(e) : null;
        var pageP = isOutNodePageDrag(e) ? readOutNodePagePayload(e) : null;
        var fileP = isOutNodeFileDrag(e) ? readOutNodeFilePayload(e) : null;
        var canvasP = isOutNodeCanvasDrag(e) ? readOutNodeCanvasPayload(e) : null;   // spec 20261208-1235 D8
        var nodeRef = subtree || pageP || fileP || canvasP;   // outliner 発（{ outFileKey, nodeId }）
        // ── 2026-09-05 R24/R28: linkedfd の entry → tree の .out 行 = その outliner へ / md 行（中央帯）= その md へ移す ──
        //（2026-12-13: .out 行も中央帯だけ — isRowIntoZone。旧は全域で、隣り合う .out 行の間に線が出ず置けなかった。上下帯は兄弟として登録）
        var fvP = isFolderViewEntryDrag(e) ? readFolderViewEntryPayload(e) : null;
        if (fvP && fvP.folderLinkId !== undefined) {
            var fvItems = window.__batchPayload.extractBatchItems(fvP);
            var fvLink = fvP.folderLinkId || (fvItems[0] && fvItems[0].folderLinkId);
            if (ext === 'out' && isRowIntoZone(e, ratio) && fvLink) {
                clearAllDragOver(); removeDropIndicator();
                var relAll = fvItems.filter(function (it) { return it && it.relPath !== undefined; }).map(function (it) { return it.relPath; });
                if (relAll.length > 0 && typeof bridge.sendFolderViewToOutliner === 'function') {
                    bridge.sendFolderViewToOutliner(fvLink, relAll, targetId);   // フォルダも可（Import folder と同経路 = 「Outliner に送る」）
                }
                return true;
            }
            if (ext === 'md' && center && fvLink) {
                clearAllDragOver(); removeDropIndicator();
                var relFiles = fvItems.filter(function (it) { return it && it.relPath !== undefined && !it.isDir; }).map(function (it) { return it.relPath; });
                var dirN = fvItems.filter(function (it) { return it && it.isDir; }).length;
                if (dirN > 0 && typeof bridge.notifyError === 'function') {
                    bridge.notifyError(i18n.folderViewNoFolderDrop || 'Folders cannot be dropped here.');
                }
                if (relFiles.length > 0 && typeof bridge.folderViewMoveIntoMdItem === 'function') {
                    bridge.folderViewMoveIntoMdItem(fvLink, relFiles, targetId);
                }
                return true;
            }
            // W12: linkedfd の行の中央帯 = その linkedfd の root へ。別の linkedfd からは常に複製（境界をまたぐ）、
            // 同じ linkedfd からは root への移動（linkedfd の中の D&D と同じ）。旧実装は note ツリーの兄弟として複製していた
            if (ext === 'folder' && center && fvLink) {
                clearAllDragOver(); removeDropIndicator();
                var relLink = fvItems.filter(function (it) { return it && it.relPath !== undefined; }).map(function (it) { return it.relPath; });
                if (relLink.length === 0) { return true; }
                if (fvLink === targetId) {
                    if (typeof bridge.folderViewMoveBatch === 'function') { bridge.folderViewMoveBatch(targetId, relLink, '', 'move'); }
                } else if (typeof bridge.folderViewCopyAcrossLinks === 'function') {
                    bridge.folderViewCopyAcrossLinks(fvLink, relLink, targetId, '');
                }
                return true;
            }
            return false;   // linkedfd 行の上下帯は従来（FR-FLV-20 の tree 登録）
        }
        if (nodeRef && nodeRef.outFileKey && nodeRef.nodeId) {
            // ── 2026-09-05 R25: outliner node → tree の linkedfd 行 = 「linkedfd に送る」（root へ export） ──
            //（2026-12-13: 帯は isRowIntoZone — ツリーに置ける物を運ぶ drag は中央帯だけ。添付の無い subtree だけの drag は全域のまま）
            if (ext === 'folder' && isRowIntoZone(e, ratio)) {
                clearAllDragOver(); removeDropIndicator();
                var mvF = { outFileKey: nodeRef.outFileKey, nodeId: nodeRef.nodeId };
                var idsF = (subtree && Array.isArray(subtree.nodeIds)) ? subtree.nodeIds
                    : (assetsP && Array.isArray(assetsP.items) ? assetsP.items.map(function (it) { return it.nodeId; }) : null);
                if (idsF && idsF.length > 1) { mvF.nodeIds = idsF; }
                if (typeof bridge.sendOutNodesToFolderLinkFromDrop === 'function') { bridge.sendOutNodesToFolderLinkFromDrop(mvF, targetId, ''); }
                return true;
            }
            // 2026-12-13: 帯は isRowIntoZone（ツリーに置ける物を運ぶ drag は中央帯だけ。上下帯は false で返し、
            // 呼び出し側の兄弟登録（添付の道 / Feature B / file アイコンの道）へ — dragover の前後の線と同じ位置）
            if (ext === 'out' && isRowIntoZone(e, ratio)) {
                clearAllDragOver(); removeDropIndicator();
                // 自分自身の .out への drop は no-op（同一 outliner 内は tree D&D が担う）
                if (!targetOutPath || nodeRef.outFileKey === targetOutPath) { return true; }
                var mv = { outFileKey: nodeRef.outFileKey, nodeId: nodeRef.nodeId };
                var ids = (subtree && Array.isArray(subtree.nodeIds)) ? subtree.nodeIds
                    : (assetsP && Array.isArray(assetsP.items) ? assetsP.items.map(function (it) { return it.nodeId; }) : null);
                if (ids && ids.length > 1) { mv.nodeIds = ids; }
                if (typeof bridge.notesMoveOutNodeSubtreeIntoOut === 'function') { bridge.notesMoveOutNodeSubtreeIntoOut(mv, targetOutPath); }
                return true;
            }
            // 2026-12-13: 添付の無い node の drag（isPlainOutlinerDrag）は md 行に運ぶ物が無い（dragover も受け付けない — 対で外す）
            if (ext === 'md' && center && !isPlainOutlinerDrag(e)) {
                clearAllDragOver(); removeDropIndicator();
                var ap = assetsP || { v: 1, outFileKey: nodeRef.outFileKey, nodeId: nodeRef.nodeId, assets: [] };
                if (!assetsP && pageP && pageP.pageId) { ap.assets = [{ kind: 'page', pageId: pageP.pageId }]; }
                if (!assetsP && canvasP && canvasP.canvasId) { ap.assets = [{ kind: 'canvas', canvasId: canvasP.canvasId }]; }   // spec 20261208-1235 D8
                // file アイコン単一 drag は assets 空 → host が .out から node の添付を集める
                if (typeof bridge.notesAttachOutNodeAssetsToMdItem === 'function') { bridge.notesAttachOutNodeAssetsToMdItem(ap, targetId); }
                return true;
            }
            return false;
        }
        // W4: 範囲選択から運んだ複数リンクは種類が混ざっても seq 順に 1 本にして bridge を 1 回
        var mdBatch = readMdLinksBatch(e);
        //（2026-12-13: linkedfd 行も中央帯だけ — isRowIntoZone。上下帯は兄弟として登録（notesRegisterFromMdLinksBatch））
        if (mdBatch && ext === 'folder' && isRowIntoZone(e, ratio)) {
            clearAllDragOver(); removeDropIndicator();
            if (typeof bridge.folderViewMoveFromMdBatch === 'function') { bridge.folderViewMoveFromMdBatch(targetId, '', mdBatch); }
            return true;
        }
        if (mdBatch && ext !== 'folder' && center) {
            clearAllDragOver(); removeDropIndicator();
            if (ext === 'out') {
                if (typeof bridge.importMdLinksIntoOutItemBatch === 'function') { bridge.importMdLinksIntoOutItemBatch(mdBatch, targetId); }
            } else if (typeof bridge.linkMdLinksIntoMdItemBatch === 'function') {
                bridge.linkMdLinksIntoMdItemBatch(mdBatch, targetId);
            }
            return true;
        }
        var spP = isMdSubpageDrag(e) ? readMdSubpagePayload(e) : null;
        var flP = (!spP && isMdFileLinkDrag(e)) ? readMdFileLinkPayload(e) : null;
        var mdLink = spP || flP;
        // ── 2026-09-05 R26: md 内リンク → tree の linkedfd 行 = linkedfd root へ移す（FR-FLV-24 と同経路） ──
        //（2026-12-13: 中央帯だけ — isRowIntoZone。旧は全域で、隣り合う linkedfd 行の間に線が出ず置けなかった。上下帯は兄弟として登録）
        if (mdLink && mdLink.href && ext === 'folder' && isRowIntoZone(e, ratio)) {
            clearAllDragOver(); removeDropIndicator();
            if (typeof bridge.folderViewMoveFromMd === 'function') {
                bridge.folderViewMoveFromMd(targetId, '', mdLink.href, mdLink.sourceMdPath || '', !!spP);
            }
            return true;
        }
        if (ext === 'folder') { return false; }
        if (mdLink && mdLink.href && center) {
            var kind = spP ? 'subpage' : 'file';
            clearAllDragOver(); removeDropIndicator();
            if (ext === 'out') {
                if (typeof bridge.notesImportMdLinkIntoOutItem === 'function') { bridge.notesImportMdLinkIntoOutItem(mdLink, kind, targetId); }
            } else if (typeof bridge.notesLinkMdLinkIntoMdItem === 'function') {
                bridge.notesLinkMdLinkIntoMdItem(mdLink, kind, targetId);
            }
            return true;
        }
        return false;
    }

    /**
     * spec 20261201-1713-canvas D4: ツリーの 1 行（data-item-id / data-file-ext）の In-App リンク。md / .out / canvas / 添付（file の
     * In-App リンク — 20261207-0011 D11・20261207-0012 D1 の貼り付け・検索結果の D&D と同じリンクカード）以外（フォルダ）は null
     */
    function inAppLinkOfRowEl(rowEl) {
        if (!rowEl || !rowEl.dataset || !noteFolderName || !window.InAppLinkUtils) { return null; }
        var id = rowEl.dataset.itemId;
        var ext = rowEl.dataset.fileExt;
        if (!id || rowEl.dataset.itemType !== 'file') { return null; }
        if (ext === 'md') { return window.InAppLinkUtils.buildMdLink(noteFolderName, id); }
        if (ext === 'out') { return window.InAppLinkUtils.buildOutLink(noteFolderName, id); }
        if (ext === 'canvas') { return window.InAppLinkUtils.buildCanvasLink(noteFolderName, id); }
        if (ext === 'file') { return window.InAppLinkUtils.buildFileLink(noteFolderName, id); }
        return null;
    }

    /** D8: drag した行（複数選択なら選択全体・選択順）の In-App リンク */
    function treeDragInAppLinks(target, multi) {
        var urls = [];
        if (multi) {
            for (var i = 0; i < treeSelection.length; i++) {
                var rowEl = listEl ? listEl.querySelector('[data-item-id="' + CSS.escape(treeSelection[i]) + '"]') : null;
                var u = inAppLinkOfRowEl(rowEl);
                if (u && urls.indexOf(u) < 0) { urls.push(u); }
            }
            return urls;
        }
        var one = inAppLinkOfRowEl(target);
        return one ? [one] : [];
    }

    function setupDragSource(el) {
        el.addEventListener('dragstart', function(e) {
            var target = el.closest('[data-item-id]') || el;
            dragItemId = target.dataset.itemId;
            dragItemType = target.dataset.itemType;
            dragSourceFileExt = target.dataset.fileExt || null;
            // FR-FLV (W3 不受理判定 — sprint 20260817-053313): tree 内部 drag の種別を同一 document の
            // フォルダビューへ伝える one-shot グローバル（.out/folder item は text/plain しか積まず
            // MIME 判別不能。body.fr-drag-active はパネル外 dragleave で clear されるため使えない）。
            // set = ここ / clear = 下の dragend（対配線 — one-shot state の原則）
            window.__notesTreeDragKind = dragSourceFileExt || dragItemType || 'item';
            // FR-TF-16: 内部 drag の開始時点から hover 抑止（dragover を待たない）
            setDragHoverSuppression();
            // v0.207.77: 'copyMove' にしないと、dropEffect='copy' (Feature A/B) との不一致で
            // ブラウザが drop event をキャンセルする (HTML5 D&D 仕様)。
            e.dataTransfer.effectAllowed = 'copyMove';
            // テキストを設定（VSCode webview互換）
            try { e.dataTransfer.setData('text/plain', dragItemId); } catch(err) { /* ignore */ }
            // FR-B08 (sprint 20260804-145603): md item は Note Outliner tree へも drop できるよう
            // 内部 MIME を積む（受け側 = outliner.js の isTreeMdDragEvent → notesImportMdIntoOut）。
            // panel 内 D&D は module 変数（dragItemId 等）で動くため setData 追加は既存挙動に非干渉。
            // FR-MSEL-04 (§4-1/§4-2): 複数選択中に選択内の行を drag したら **選択全体**を運ぶ。
            // 単一 drag（選択外 / 選択 1 件）は**従来形式のまま**（既存の受け手 TC を 1 本も壊さない）。
            var multiSel = (treeSelection.length > 1 && treeSelection.indexOf(dragItemId) >= 0)
                ? treeSelectionByExt() : null;
            // FR-MSEL-04 R3（TASK-45）: `.out` はどの MIME にも積まない（単一でも linkedfd / outliner / md への
            // drop 意味論が無い）。除外件数は dragend で drop 成立時にだけ 1 回通知する（フォルダの
            // `excludedDirs` = 受け手集計とは経路が違う: 受け手が 3 面に分かれるため送り手側で数える）。
            dragExcludedOut = multiSel ? multiSel.out.length : 0;
            // W13: folder link・仮想フォルダもどの MIME にも積まない（md / outliner / linkedfd に落とす意味論が無い）。
            // 黙って外さず、drop が成立したら dragend で 1 回通知する（.out と同じ）
            dragExcludedFolder = multiSel ? multiSel.folder.length : 0;
            // spec 20261208-1235-canvas-as-attachment D8: キャンバスは outliner・md へ運ぶ（受け手が __notesTreeCanvasDropConsumed を立てる）。
            // 受け取らない所（linkedfd など）へ落としたときだけ「外した」と知らせる（単一のキャンバスも数える）
            dragExcludedCanvas = multiSel ? multiSel.canvas.length : (dragSourceFileExt === 'canvas' ? 1 : 0);
            window.__notesTreeCanvasDropConsumed = false;   // one-shot（set = outliner・md の受け手 / clear = ここと dragend）
            window.__notesCanvasConsumedTreeDrop = false;   // one-shot（set = canvas の drop / clear = ここと dragend）

            if (multiSel && multiSel.md.length > 0) {
                try {
                    e.dataTransfer.setData('application/x-fractal-tree-md', JSON.stringify({
                        v: 1, items: multiSel.md,
                    }));
                } catch(err) { /* ignore */ }
            } else if (dragSourceFileExt === 'md') {
                try {
                    e.dataTransfer.setData('application/x-fractal-tree-md', JSON.stringify({
                        id: dragItemId,
                        filePath: target.dataset.filePath || null,
                    }));
                } catch(err) { /* ignore */ }
            }
            // FR-TF-05a/06a (sprint 20260809): 添付 file item を Outliner / Markdown Editor へ drop できるよう
            // 内部 MIME を積む（受け側 = outliner.js handleTreeFileDrop / editor.js tree-file 分岐）。
            // payload は {id} のみ（絶対パス・filename を webview 間に流さない = NFR-TF-02）。md 経路とは別 MIME で不干渉。
            if (multiSel && multiSel.file.length > 0) {
                try {
                    e.dataTransfer.setData('application/x-fractal-tree-file', JSON.stringify({
                        v: 1, items: multiSel.file,
                    }));
                } catch(err) { /* ignore */ }
            } else if (dragSourceFileExt === 'file') {
                try {
                    e.dataTransfer.setData('application/x-fractal-tree-file', JSON.stringify({ id: dragItemId }));
                } catch(err) { /* ignore */ }
            }
            // spec 20261208-1235-canvas-as-attachment D8: キャンバスの行は x-fractal-tree-canvas も積む（受け手 = outliner の drop 位置・md editor —
            // md の項目と同じ規則で、同じ note = ノード / md のキャンバスに・別の note = 複製）。複数選択は選択全体のキャンバス（seq = 選択順）
            if (multiSel && multiSel.canvas.length > 0) {
                try {
                    e.dataTransfer.setData('application/x-fractal-tree-canvas', JSON.stringify({ v: 1, items: multiSel.canvas }));
                } catch(err) { /* ignore */ }
            } else if (!multiSel && dragSourceFileExt === 'canvas') {
                try {
                    e.dataTransfer.setData('application/x-fractal-tree-canvas', JSON.stringify({ id: dragItemId }));
                } catch(err) { /* ignore */ }
            }
            // spec 20261201-1713-canvas D8: md / .out / canvas / 添付の行は In-App リンクも積む（受け側 = 開いている canvas の
            // notes-canvas-dispatcher.js extractDropLinks → リンクカード）。payload は fractal:// だけ（絶対パスを流さない）。
            // 複数選択は選択全体の md / .out / canvas / 添付（選択順）。ほかの受け手は知らない MIME なので不干渉
            var linkUrls = [];
            try {
                linkUrls = treeDragInAppLinks(target, multiSel ? true : false);
                if (linkUrls.length > 0) {
                    e.dataTransfer.setData('application/x-fractal-tree-links', JSON.stringify({ v: 1, urls: linkUrls }));
                }
            } catch(err) { /* ignore */ }
            // canvas に落としたときリンクカードにできない行（フォルダ）の数（dragend で 1 回知らせる — 黙って落とさない）
            dragExcludedForCanvas = Math.max(0, (multiSel ? treeSelection.length : 1) - linkUrls.length);
            // ドラッグ中のスタイル
            setTimeout(function() { target.style.opacity = '0.4'; }, 0);
        });

        el.addEventListener('dragend', function(e) {
            var target = el.closest('[data-item-id]') || el;
            target.style.opacity = '';
            // FR-MSEL-04 R3（TASK-45）: 複数選択から除外した .out があり、drop が成立した（dropEffect !== 'none'）
            // ときだけ 1 回通知する。キャンセル（'none'）では通知しない（dragstart 時点では成否が分からない）。
            // W13: 外したフォルダ（folder link・仮想フォルダ）も同じ条件で数え、.out と合わせて**1 回の通知**にまとめる
            // spec 20261201-1713-canvas D8: 開いている canvas に落とした = md / .out / canvas はリンクカードとして置かれた（外していない）
            var droppedOnCanvas = !!window.__notesCanvasConsumedTreeDrop;
            window.__notesCanvasConsumedTreeDrop = false;
            // spec 20261208-1235 D8: outliner・md がキャンバスを受け取った（運んだ）→ 外したとは知らせない
            if (window.__notesTreeCanvasDropConsumed) { dragExcludedCanvas = 0; }
            window.__notesTreeCanvasDropConsumed = false;
            if (droppedOnCanvas && dragExcludedForCanvas > 0 && bridge && typeof bridge.notifyError === 'function') {
                var tplForCanvas = i18n.canvasDropSkipped || '{count} item(s) skipped — folders cannot be placed on a canvas.';
                bridge.notifyError(String(tplForCanvas).replace('{count}', String(dragExcludedForCanvas)));
            }
            if (!droppedOnCanvas && (dragExcludedOut > 0 || dragExcludedFolder > 0 || dragExcludedCanvas > 0) && e && e.dataTransfer && e.dataTransfer.dropEffect !== 'none'
                && bridge && typeof bridge.notifyError === 'function') {
                var skippedParts = [];
                if (dragExcludedOut > 0) {
                    var tplOut = i18n.batchDndOutSkipped || '{count} outline file(s) skipped — .out items cannot be dropped here.';
                    skippedParts.push(String(tplOut).replace('{count}', String(dragExcludedOut)));
                }
                if (dragExcludedFolder > 0) {
                    var tplFolder = i18n.batchDndTreeFoldersSkipped || '{count} folder(s) skipped — folders and folder links cannot be dropped here.';
                    skippedParts.push(String(tplFolder).replace('{count}', String(dragExcludedFolder)));
                }
                if (dragExcludedCanvas > 0) {
                    var tplCanvas = i18n.batchDndCanvasSkipped || '{count} canvas file(s) skipped — canvases cannot be dropped here.';
                    skippedParts.push(String(tplCanvas).replace('{count}', String(dragExcludedCanvas)));
                }
                bridge.notifyError(skippedParts.join(' '));
            }
            dragExcludedOut = 0;   // one-shot clear（set = dragstart と対）
            dragExcludedFolder = 0;   // one-shot clear（set = dragstart と対）
            dragExcludedCanvas = 0;   // one-shot clear（set = dragstart と対）
            dragExcludedForCanvas = 0;   // one-shot clear（set = dragstart と対）
            dragItemId = null;
            dragItemType = null;
            dragSourceFileExt = null;
            window.__notesTreeDragKind = null; // one-shot clear（set = dragstart と対）
            removeDropIndicator();
            lastDropLine = null; // TASK-A2: 谷間フォールバック状態もリセット
            clearAllDragOver();
            clearDragHoverSuppression(); // FR-TF-16: 内部 drag 終了で hover 抑止解除
        });
    }

    function setupDropTarget(el) {
        el.addEventListener('dragover', function(e) {
            // v0.207.77 (Feature B): outliner page-node からの drag を最優先で処理
            var fromOutliner = isOutNodePageDrag(e);
            // node-move-to-other-outliner: 通常 node（page なし）は subtree MIME のみ持つため、
            // ここで preventDefault しないと HTML5 D&D 仕様で drop が発火しない（HIGH-1 修正）。
            var fromOutlinerSubtree = isOutNodeSubtreeDrag(e);
            // TASK-19: md editor 内 subpage リンクからの drag も受理。
            // 早期 return せず通常の line 表示ロジック（下の before/after/into-folder）へ流す
            //（Outliner page → ツリーと同じ補助線 UX。md-into-out 分岐は dragSourceFileExt
            //  が null なので発火しない = 誤 highlight なし）
            var fromMdSubpage = isMdSubpageDrag(e);
            // FR-TF-05b/06b (sprint 20260809): Outliner file node / md file リンクからの drag（別 webview 由来）。
            // dragItemId は載らない外部 MIME 経路。subpage と同じく補助線 UX で受理する。
            var fromOutNodeFile = isOutNodeFileDrag(e);
            var fromMdFileLink = isMdFileLinkDrag(e);
            // FR-FLV-20 (W2): フォルダビューのエントリ drag（custom MIME 群と同列で受理）
            var fromFolderView = isFolderViewEntryDrag(e);
            // FR-T01: 外部 files（Finder / VS Code Explorer）は最後に判定（内部 drag / outliner /
            // subpage が最優先。内部 drag は tree-md MIME 等も積むので dragItemId 非 null を先に弾く）。
            // FR-TF-17: Explorer drag は files が空で vnd.code.uri-list のみ載るため OR で受理
            //（これが無いと dragover 非 preventDefault で drop 自体が不発 = Explorer D&D 不能の主因）。
            // FR-NDA-02: node 添付 payload も受理する。**dragover で preventDefault しないと
            // drop 自体が発火しない**（synthetic drop のテストでは露出しない穴 — 実機で無反応になる）
            var fromNodeAssets = isOutNodeAssetsDrag(e);
            var fromExternal = !dragItemId && !fromOutliner && !fromOutlinerSubtree && !fromMdSubpage && !fromOutNodeFile && !fromMdFileLink && !fromFolderView && !fromNodeAssets && (isExternalFilesDrag(e) || isVscodeUriListDrag(e));
            if (!dragItemId && !fromOutliner && !fromOutlinerSubtree && !fromMdSubpage && !fromOutNodeFile && !fromMdFileLink && !fromFolderView && !fromNodeAssets && !fromExternal) return;

            var target = el.closest('[data-item-id]') || el;
            // 2026-12-13: ツリーに置ける物の無い outliner の drag（添付の無い node）は `.out` 行・linkedfd 行だけが受け手。ほかの行は受け付けない
            //（preventDefault しない = drop しても何も起きない所に線・青・黄色を出さない — isPlainOutlinerDrag）
            if (isPlainOutlinerDrag(e) && !(target.dataset.itemType === 'file' && (target.dataset.fileExt === 'out' || target.dataset.fileExt === 'folder'))) {
                clearAllDragOver();
                removeDropIndicator();
                return;
            }
            e.preventDefault();
            e.dataTransfer.dropEffect = 'copy';

            clearAllDragOver();
            removeDropIndicator();

            if (!fromOutliner && !fromOutlinerSubtree && target.dataset.itemId === dragItemId) return;

            // フォルダヘッダーの場合: 上半分=前に挿入、中央=中に入れる、下半分=後に挿入
            // ファイルの場合: 上半分=前に挿入、下半分=後に挿入
            // 2026-12-13: 仮想フォルダは見出しの行で測る（dropZoneRatio — wrapper は開いていると子を含み、帯がずれていた）
            var ratio = dropZoneRatio(target, e.clientY);

            // node-move-to-other-outliner: outliner node（サブツリー）を .out item にドロップ → 別 outliner へ move
            // （page 付き node は Feature B の -out-node-page も持つが、.out item が drop 先のときは本経路を優先）。
            // 2026-12-13: 帯は isRowIntoZone（drop 側と同じ 1 つ）— ツリーに置ける物を運ぶ drag は中央帯だけ、上下帯は下の前後の線へ
            if (
                fromOutlinerSubtree &&
                target.dataset.itemType === 'file' &&
                target.dataset.fileExt === 'out' &&
                isRowIntoZone(e, ratio)
            ) {
                target.classList.add('file-panel-drag-over-md-into-out');
                return;
            }

            // FR-MSEL-04 rev3: 複数選択 drag → `.out` / md / linkedfd item の中央帯 = 受け手ゾーン。
            // 単一 md / file → linkedfd item の中央帯も同じ（root へ複製）。選択集合内の item 上は no-op（線も出さない）。
            if (!fromOutliner && dragItemId && target.dataset.itemType === 'file' && ratio >= 0.25 && ratio <= 0.75) {
                var tExtOv = target.dataset.fileExt;
                var multiOv = isMultiTreeDrag();
                if (multiOv && treeSelection.indexOf(target.dataset.itemId) >= 0) { return; }
                if ((multiOv && (tExtOv === 'out' || tExtOv === 'md' || tExtOv === 'folder'))
                    || (!multiOv && tExtOv === 'folder' && (dragSourceFileExt === 'md' || dragSourceFileExt === 'file'))
                    || (!multiOv && dragSourceFileExt === 'canvas' && (tExtOv === 'out' || tExtOv === 'md'))) {   // spec 20261208-1235 D8
                    target.classList.add('file-panel-drag-over-md-into-out');
                    return;
                }
            }

            // 2026-09-04: 外部 payload の `.out` / md item 宛て受け手ゾーン（drop 側 dispatchExternalPayloadOnOutOrMdItem と対）。
            // 2026-12-13: `.out` 行・linkedfd 行は isRowIntoZone（ツリーに置ける物を運ぶ drag = outliner の添付 / アイコン・md のリンク・
            // linkedfd view のエントリは中央帯だけ。上下帯は md の行と同じく前後の線。添付の無い node の drag は行の全域）/ md 行 = 中央帯。
            // 旧: outliner 発は .out・linkedfd 行の全域、md リンクは linkedfd 行の全域、linkedfd view は .out 行の全域で、隣り合う 2 行の間に線が出なかった
            if (!dragItemId && target.dataset.itemType === 'file') {
                var extOv = target.dataset.fileExt;
                var centerOv = ratio >= 0.25 && ratio <= 0.75;
                var nodeOrigin = fromOutlinerSubtree || fromOutliner || fromOutNodeFile || isOutNodeCanvasDrag(e);   // canvas: spec 20261208-1235 D8
                var mdLinkOrigin = fromMdSubpage || fromMdFileLink;
                var rowInto = (nodeOrigin || mdLinkOrigin || fromFolderView) && isRowIntoZone(e, ratio);
                if (((extOv === 'out' || extOv === 'folder') && rowInto)   // folder = linkedfd（2026-09-05 R24..R26 / W12）
                    || (extOv === 'md' && centerOv && (nodeOrigin || mdLinkOrigin || fromFolderView))) {
                    target.classList.add('file-panel-drag-over-md-into-out');
                    return;
                }
            }

            // Feature A: md ファイルを .out item にドロップ → import (中央のみ、黄色 highlight)。
            // FR-DD-01 (sprint 20260727-124904): 従来は ratio を見ず item 全域が import 扱いになり
            // 兄弟ドロップ (上/下) が不可能だったバグを、folder と同じ 0.25/0.75 の 3 ゾーンに是正
            // (ADRL-0002)。上/下 25% は fall-through して既存 before/after (兄弟挿入) を使う。
            // FR-TF-03 (sprint 20260809): tree file → .out item も同じ中央ゾーンで import 対象（md と対称）。
            if (
                !fromOutliner &&
                (dragSourceFileExt === 'md' || dragSourceFileExt === 'file') &&
                target.dataset.itemType === 'file' &&
                target.dataset.fileExt === 'out' &&
                ratio >= 0.25 && ratio <= 0.75
            ) {
                target.classList.add('file-panel-drag-over-md-into-out');
                return;
            }

            // FR-TF-04 (sprint 20260809): tree file → md item 中央 → md 本文へ 📎 添付ゾーン（新設）。
            // 2026-09-04: tree md → md item 中央も同ゾーン（subpage 登録）。
            if (
                !fromOutliner &&
                (dragSourceFileExt === 'file' || dragSourceFileExt === 'md') &&
                target.dataset.itemType === 'file' &&
                target.dataset.fileExt === 'md' &&
                ratio >= 0.25 && ratio <= 0.75
            ) {
                target.classList.add('file-panel-drag-over-md-into-out');
                return;
            }

            if (target.dataset.itemType === 'folder' || target.classList.contains('file-panel-folder-header')) {
                var folderWrapper = target.closest('.file-panel-folder') || target;
                // sprint 20260802-010347 再オープン② (TASK-06): フォルダ行の after 帯を
                // 「下端 25%」→「下端 40%」(ratio>0.60) に拡大（outliner と対称）。純粋な左右移動で
                // clientX escalation が効く帯を広げ反応性を改善。before(<0.25)/into-folder は帯境界のみ移動。
                // ファイル行（下記 else）は child 概念が無く after 帯が既に 50% と広いため 0.5 のまま。
                if (ratio < 0.25) {
                    showDropLine(target, 'before');
                } else if (ratio > 0.60) {
                    // 2026-12-13: 開いていて子のあるフォルダの見出しの下 = 見出しと最初の子の間 → 最初の子の前（フォルダの中の先頭）
                    //（旧: 「フォルダの後ろ」の線が子をすべて越えた下端に出ていた。drop 側の firstChildOfOpenFolder と対）
                    var firstKidOv = firstChildOfOpenFolder(target);
                    if (firstKidOv) { showDropLine(firstKidOv, 'before'); }
                    // 改善1: 最終子なら X 座標で「この階層の後ろ / 親フォルダの後ろ」を選ぶ
                    else { showDropLine(resolveAfterEscalation(target, e.clientX), 'after'); }
                } else {
                    // フォルダの中にドロップ
                    target.classList.add('file-panel-drag-over');
                }
            } else {
                if (ratio < 0.5) {
                    showDropLine(target, 'before');
                } else {
                    showDropLine(resolveAfterEscalation(target, e.clientX), 'after');
                }
            }
        });

        el.addEventListener('dragleave', function(e) {
            var target = el.closest('[data-item-id]') || el;
            target.classList.remove('file-panel-drag-over');
            target.classList.remove('file-panel-drag-over-md-into-out');
        });

        el.addEventListener('drop', function(e) {
            // spec 20261208-1235（レビュー F4）: 1 つのキャンバスをツリーの中に落とした = ツリーの中の操作（移動・何もしない）。「外した」とは知らせない
            if (dragItemId && dragSourceFileExt === 'canvas' && !isMultiTreeDrag()) { dragExcludedCanvas = 0; }
            // 2026-09-04: `.out` / md item を drop 先にする外部 payload は最優先（添付の兄弟登録より前）
            if (!dragItemId && dispatchExternalPayloadOnOutOrMdItem(e, el.closest('[data-item-id]') || el)) {
                e.preventDefault();
                return;
            }
            // FR-NDA-02: 添付 payload が最優先（subtree より先。他 payload の不在を条件にしない）
            if (!dragItemId && tryDispatchNodeAssetsDrop(e, function() {
                return computeExternalDropInsert(el.closest('[data-item-id]') || el, e);   // W5: フォルダ行の中央帯 = 中へ
            })) {
                e.preventDefault();
                return;
            }
            // v0.207.77 (Feature B): outliner page-node からの drop を最優先処理
            var outPayload = isOutNodePageDrag(e) ? readOutNodePagePayload(e) : null;
            // node-move-to-other-outliner: サブツリー move payload（notes 全 node に載る）
            var subtreePayload = isOutNodeSubtreeDrag(e) ? readOutNodeSubtreePayload(e) : null;
            // TASK-19: md editor 内 subpage リンク → ツリー item 上に drop（挿入位置 = target の前後）
            var mdSubpagePayload = (!outPayload && !subtreePayload) && isMdSubpageDrag(e) ? readMdSubpagePayload(e) : null;
            // FR-TF-05b/06b (sprint 20260809): Outliner file node / md file リンク → tree item 上に drop。
            // md-filelink は md-subpage と payload shape が同一のため、必ず自分の MIME で判別する
            // （isMdFileLinkDrag は x-fractal-md-filelink・isMdSubpageDrag は x-fractal-md-subpage で不干渉）。
            var outNodeFilePayload = isOutNodeFileDrag(e) ? readOutNodeFilePayload(e) : null;
            var mdFileLinkPayload = (!outPayload && !subtreePayload && !mdSubpagePayload) && isMdFileLinkDrag(e) ? readMdFileLinkPayload(e) : null;
            // FR-FLV-20 (W2 受信): フォルダビューのエントリ → target item の前/後に移動登録
            var folderViewPayload = (!outPayload && !subtreePayload && !mdSubpagePayload && !outNodeFilePayload && !mdFileLinkPayload)
                && isFolderViewEntryDrag(e) ? readFolderViewEntryPayload(e) : null;
            e.preventDefault();
            if (folderViewPayload && !dragItemId) {
                clearAllDragOver();
                removeDropIndicator();
                // フォルダ中央帯（0.25-0.60 — Feature B と同帯）= フォルダ内末尾。上下帯 = 兄弟挿入
                var insFV = computeExternalDropInsert(el.closest('[data-item-id]') || el, e);
                dispatchFolderViewEntryDrop(folderViewPayload, insFV.parentId, insFV.index);
                return;
            }
            // W4: md の範囲選択から運んだ複数リンク（📎 / subpage 混在）→ 選択順に登録（bridge 1 回）
            if ((mdSubpagePayload || mdFileLinkPayload) && !dragItemId &&
                dispatchMdLinksRegisterBatch(e, function() { return computeExternalDropInsert(el.closest('[data-item-id]') || el, e); })) {
                return;
            }
            if (mdSubpagePayload && !dragItemId) {
                clearAllDragOver();
                removeDropIndicator();
                // W5: フォルダ行の中央帯 = フォルダの中（以前は常に兄弟に入っていた）
                var insSp = computeExternalDropInsert(el.closest('[data-item-id]') || el, e);
                if (typeof bridge.notesRegisterSubpageFromMd === 'function') {
                    bridge.notesRegisterSubpageFromMd(mdSubpagePayload, insSp.parentId, insSp.index);
                }
                return;
            }
            // FR-TF-05b (受信): Outliner file node → tree item 上に drop → structure 登録（挿入位置 = target 前後）。
            if (outNodeFilePayload && !dragItemId) {
                clearAllDragOver();
                removeDropIndicator();
                var insOF = computeExternalDropInsert(el.closest('[data-item-id]') || el, e);   // W5
                if (typeof bridge.notesRegisterFileFromOutNode === 'function') {
                    bridge.notesRegisterFileFromOutNode(outNodeFilePayload, insOF.parentId, insOF.index);
                }
                return;
            }
            // FR-TF-06b (受信): md editor 内 file リンク → tree item 上に drop → structure 登録。
            // MIME 種別で判別済みのため subpage 経路（notesRegisterSubpageFromMd）へ流入しない。
            if (mdFileLinkPayload && !dragItemId) {
                clearAllDragOver();
                removeDropIndicator();
                var insFL = computeExternalDropInsert(el.closest('[data-item-id]') || el, e);   // W5
                if (typeof bridge.notesRegisterFileFromMdLink === 'function') {
                    bridge.notesRegisterFileFromMdLink(mdFileLinkPayload, insFL.parentId, insFL.index);
                }
                return;
            }
            // FR-T01: 外部 files（.md）を item 上に drop → その item の前/後（ratio<0.5=前）に登録。
            // 内部 drag / outliner / subpage / out-node-file / md-filelink が全て無いときのみ（内部 drag 最優先を保つ）。
            if (!dragItemId && !outPayload && !subtreePayload && !mdSubpagePayload && !outNodeFilePayload && !mdFileLinkPayload && isExternalFilesDrag(e)) {
                clearAllDragOver();
                removeDropIndicator();
                var insEx = computeExternalDropInsert(el.closest('[data-item-id]') || el, e);   // W5
                registerExternalDroppedFiles(e, insEx.parentId, insEx.index);
                return;
            }
            // FR-TF-17: VS Code Explorer uri-list → item の前/後に登録（Files 分岐の後 = Files 優先の
            // dispatch 順は outliner.js の Finder→uri-list 順と対称）。
            if (!dragItemId && !outPayload && !subtreePayload && !mdSubpagePayload && !outNodeFilePayload && !mdFileLinkPayload && isVscodeUriListDrag(e)) {
                clearAllDragOver();
                removeDropIndicator();
                var insUl = computeExternalDropInsert(el.closest('[data-item-id]') || el, e);   // W5
                registerVscodeUriDrop(e, insUl.parentId, insUl.index);
                return;
            }
            // 2026-09-05（裁定 R32）: subtree payload をここで通してもこの先に担う分岐は無い
            //（.out item への move は dispatchExternalPayloadOnOutOrMdItem で既に処理済み）。
            // 通すと末尾の内部移動経路まで落ちて `moveItem(null, ...)` という偽の message を送っていたので、
            // 外部 payload（dragItemId なし）の subtree はここで打ち切る。
            if (!dragItemId && !outPayload) return;

            clearAllDragOver();
            removeDropIndicator();

            var target = el.closest('[data-item-id]') || el;
            if (!outPayload && !subtreePayload && target.dataset.itemId === dragItemId) return;

            var targetId = target.dataset.itemId;
            var targetType = target.dataset.itemType;
            var targetParentId = target.dataset.parentId || null;

            // node-move-to-other-outliner: node（サブツリー）→ 別 .out item への move は
            // 2026-09-04 に dispatchExternalPayloadOnOutOrMdItem（handler 先頭）へ移動（添付 payload より先に判定する）。

            // Feature B: outliner page-node → Notes panel
            // 2026-12-13: 置く位置はほかの外部 payload と同じ computeExternalDropInsert（W5 — フォルダ行の中央帯 = フォルダ内の末尾・
            // 開いたフォルダの見出しの下 = 最初の子の前）。旧はここだけ自前で、フォルダの中は先頭・帯は wrapper（開いたフォルダは子を含む）で測っていた
            if (outPayload) {
                var insB = computeExternalDropInsert(target, e);
                if (typeof bridge.notesImportOutPageNodeAsMd === 'function') {
                    bridge.notesImportOutPageNodeAsMd(outPayload, insB.parentId, insB.index);
                }
                return;
            }

            // 2026-12-13: 仮想フォルダは見出しの行で測る（dropZoneRatio — dragover と同じ）
            var ratio = dropZoneRatio(target, e.clientY);

            // FR-MSEL-04 rev3（手動テスト (1)）: 複数選択 → `.out` / md / linkedfd item の中央帯、
            // 単一 md / file → linkedfd item の中央帯。dispatch は dispatchTreeItemsOnTreeItem に集約。
            if (targetType === 'file' && ratio >= 0.25 && ratio <= 0.75) {
                var tExtDp = target.dataset.fileExt;
                var multiDp = isMultiTreeDrag();
                if (multiDp && treeSelection.indexOf(targetId) >= 0) { return; }   // 選択集合の上には落とせない
                if (multiDp && (tExtDp === 'out' || tExtDp === 'md' || tExtDp === 'folder')) {
                    dispatchTreeItemsOnTreeItem(tExtDp, targetId, treeSelectionTransferItems());
                    return;
                }
                if (!multiDp && tExtDp === 'folder' && (dragSourceFileExt === 'md' || dragSourceFileExt === 'file')) {
                    dispatchTreeItemsOnTreeItem('folder', targetId,
                        [{ kind: dragSourceFileExt, id: dragItemId, filePath: null }]);
                    return;
                }
                // spec 20261208-1235-canvas-as-attachment D8: 1 つのキャンバス → .out 行 = ノードのキャンバス / md 行 = md のキャンバス
                //（md の項目と同じ帯。host の batch の 1 件 — 同じ note = 移動）
                if (!multiDp && dragSourceFileExt === 'canvas' && (tExtDp === 'out' || tExtDp === 'md')) {
                    dispatchTreeItemsOnTreeItem(tExtDp, targetId, [{ kind: 'canvas', id: dragItemId, filePath: null }]);
                    return;
                }
            }

            // 2026-09-04（rc.7 手動テスト (1)）: tree md → tree md item の中央帯 = subpage として登録
            //（対象 md 末尾に [[title]](rel.md) を disk 直書き + 元 md を tree から除去。複数選択は上の結合 batch）。
            if (
                dragSourceFileExt === 'md' &&
                targetType === 'file' &&
                target.dataset.fileExt === 'md' &&
                ratio >= 0.25 && ratio <= 0.75
            ) {
                if (typeof bridge.notesLinkMdIntoMd === 'function') {
                    bridge.notesLinkMdIntoMd(dragItemId, targetId);
                }
                return;
            }

            // Feature A: md ファイル → .out item ドロップ → import。
            // FR-DD-01 (sprint 20260727-124904 / ADRL-0002): 中央 50% (ratio 0.25-0.75) のみ import。
            // 上/下 25% は fall-through して既存の兄弟挿入 (bridge.moveItem) — dragover 側の
            // 3 ゾーン表示と対で、従来「全域 import で兄弟ドロップ不可」だったバグの是正。
            if (
                dragSourceFileExt === 'md' &&
                targetType === 'file' &&
                target.dataset.fileExt === 'out' &&
                ratio >= 0.25 && ratio <= 0.75
            ) {
                if (typeof bridge.notesImportMdIntoOut === 'function') {
                    bridge.notesImportMdIntoOut(dragItemId, targetId);
                }
                return;
            }

            // FR-TF-03 (sprint 20260809): tree file → .out item 中央 → .out に file node 取込（md と対称）。
            if (
                dragSourceFileExt === 'file' &&
                targetType === 'file' &&
                target.dataset.fileExt === 'out' &&
                ratio >= 0.25 && ratio <= 0.75
            ) {
                if (typeof bridge.notesImportFileIntoOut === 'function') {
                    bridge.notesImportFileIntoOut(dragItemId, targetId);
                }
                return;
            }

            // FR-TF-04 (sprint 20260809): tree file → md item 中央 → md 本文に 📎 リンク添付（新設ゾーン）。
            if (
                dragSourceFileExt === 'file' &&
                targetType === 'file' &&
                target.dataset.fileExt === 'md' &&
                ratio >= 0.25 && ratio <= 0.75
            ) {
                if (typeof bridge.notesAttachFileIntoMd === 'function') {
                    bridge.notesAttachFileIntoMd(dragItemId, targetId);
                }
                return;
            }

            // フォルダヘッダーの中央にドロップ → フォルダ内に移動
            // sprint 20260802-010347 再オープン② (TASK-06): dragover の after 帯拡大(>0.60)と対称に
            // into-folder 帯を 0.25–0.60 に。下端 40% は after（兄弟挿入）へ fall-through。
            if ((targetType === 'folder' || target.classList.contains('file-panel-folder-header')) && ratio >= 0.25 && ratio <= 0.60) {
                var folderId = target.dataset.folderId || targetId;
                // 循環チェック: 自分自身のフォルダの中にはドロップしない
                if (dragItemType === 'folder' && folderId === dragItemId) return;
                dispatchTreeMove(folderId, 0, 0);   // FR-TMV-01: 複数選択はまとめて先頭へ
                return;
            }

            // 前/後に挿入
            var isBefore = (targetType === 'folder' || target.classList.contains('file-panel-folder-header')) ? ratio < 0.25 : ratio < 0.5;
            // 2026-12-13: 開いていて子のあるフォルダの見出しの下 = 最初の子の前（dragover の線と同じ — firstChildOfOpenFolder）
            var firstKidDp = !isBefore ? firstChildOfOpenFolder(target) : null;
            if (firstKidDp) {
                target = firstKidDp;
                targetId = firstKidDp.dataset.itemId;
                targetParentId = firstKidDp.dataset.parentId || null;
                isBefore = true;
            }
            // 改善1: after は dragover の線と同じ escalation を適用 (線 = 実 drop の一致)
            if (!isBefore) {
                var esc = resolveAfterEscalation(target, e.clientX);
                if (esc !== target && esc.dataset && esc.dataset.itemId) {
                    target = esc;
                    targetId = esc.dataset.itemId;
                    targetParentId = esc.dataset.parentId || null;
                }
            }
            var parentId = targetParentId;
            var siblingIds = getChildIdsOfParent(parentId);
            var targetIndex = siblingIds.indexOf(targetId);
            if (targetIndex === -1) targetIndex = siblingIds.length;

            var insertIndex;
            if (isBefore) {
                insertIndex = targetIndex;
            } else {
                insertIndex = targetIndex + 1;
            }

            // 同じ親内の移動でドラッグ元が前にある場合、インデックス調整
            // FR-MSEL-05: 調整前の値も残す（一括移動は anchor で位置を覚えるので調整不要）
            var insertIndexRaw = insertIndex;
            var dragCurrentParent = findParentIdOf(dragItemId);
            if (dragCurrentParent === parentId) {
                var dragCurrentIndex = siblingIds.indexOf(dragItemId);
                if (dragCurrentIndex !== -1 && dragCurrentIndex < insertIndex) {
                    insertIndex--;
                }
            }

            dispatchTreeMove(parentId, insertIndex, insertIndexRaw);
        });
    }

    /** children 内に drop-line 以外の要素があるか (空フォルダ判定) */
    function childrenHasItems(childrenEl) {
        for (var c = childrenEl.firstElementChild; c; c = c.nextElementSibling) {
            if (!c.classList || !c.classList.contains('file-panel-drop-line')) return true;
        }
        return false;
    }

    function setupFolderChildrenDrop(childrenEl, folderId) {
        childrenEl.addEventListener('dragover', function(e) {
            var fromOutliner = isOutNodePageDrag(e);
            // FR-FLV-20 (W2): フォルダビューのエントリ → フォルダ内末尾
            var fromFolderView = isFolderViewEntryDrag(e);
            // FR-T01: 外部 files（.md）— 内部 drag / outliner が無いときのみ
            // FR-TF-17: Explorer uri-list も同列で受理（files が空のため OR が必須）
            // FR-NDA-02: node 添付 payload も受理（3 面同型）
            var fromNodeAssetsC = isOutNodeAssetsDrag(e);
            // W5: outliner の file アイコン・md の subpage / 📎 もフォルダの隙間（= フォルダの中）へ落とせるようにする
            //（item 行・listEl の余白と同じ受け口。以前はここだけ preventDefault せず drop が発火しなかった）
            var fromMdLinkOrFileC = isOutNodeFileDrag(e) || isMdSubpageDrag(e) || isMdFileLinkDrag(e);
            var fromExternal = !dragItemId && !fromOutliner && !fromFolderView && !fromNodeAssetsC && !fromMdLinkOrFileC && (isExternalFilesDrag(e) || isVscodeUriListDrag(e));
            if (!dragItemId && !fromOutliner && !fromFolderView && !fromNodeAssetsC && !fromMdLinkOrFileC && !fromExternal) return;
            // 子要素がハンドルしない空エリアのみ
            if (e.target === childrenEl || e.target.className === 'file-panel-folder-children') {
                e.preventDefault();
                e.dataTransfer.dropEffect = (fromOutliner || fromFolderView || fromNodeAssetsC || fromMdLinkOrFileC || fromExternal) ? 'copy' : 'move';
                clearAllDragOver();
                // 改善1: 子を持つフォルダの隙間では「children 全域ハイライト → 末尾追加」を廃止
                // (っっd+w が丸ごと選択される分かりづらい挙動)。直近の線を復元して線基準にする。
                // 2026-12-13: outliner の 📄 アイコン（fromOutliner）も同じ（旧 `!fromOutliner` は page の隙間 drop がフォルダ末尾だった頃の名残 —
                // drop は FR-TF-21 から線の位置（resolveGapInsert）なのに、隙間ではフォルダ全体が青くなり、隣り合う行の間で線と食い違っていた）
                if (childrenHasItems(childrenEl)) {
                    if (lastDropLine && lastDropLine.refItemId) {
                        restoreDropLineAt(e.clientX); // after は escalation 再評価 (改善1)
                    }
                    return;
                }
                childrenEl.classList.add('file-panel-drag-over');
            }
        });
        childrenEl.addEventListener('dragleave', function() {
            childrenEl.classList.remove('file-panel-drag-over');
        });
        childrenEl.addEventListener('drop', function(e) {
            if (e.target !== childrenEl && e.target.className !== 'file-panel-folder-children') return;
            // spec 20261208-1235（レビュー F4）: 1 つのキャンバスをツリーの中に落とした = ツリーの中の操作（移動・何もしない）。「外した」とは知らせない
            if (dragItemId && dragSourceFileExt === 'canvas' && !isMultiTreeDrag()) { dragExcludedCanvas = 0; }
            // FR-NDA-02: 3 面で同一の優先順位（添付 payload が最優先）
            if (!dragItemId && tryDispatchNodeAssetsDrop(e, function() {
                // 2026-09-04: children の谷間も直近の線（そのフォルダ内の線のみ採用）へ。線が無ければフォルダ末尾
                return resolveGapInsert(folderId, getChildIdsOfParent(folderId).length, folderId);
            })) {
                e.preventDefault();
                return;
            }
            var outPayload = isOutNodePageDrag(e) ? readOutNodePagePayload(e) : null;
            // W5: item 行と同じ優先順（page → subpage → out-node-file → md 📎）。挿入位置はそのフォルダ内の線 / 末尾
            var mdSubpagePayloadC = !outPayload && isMdSubpageDrag(e) ? readMdSubpagePayload(e) : null;
            var outNodeFilePayloadC = (!outPayload && !mdSubpagePayloadC) && isOutNodeFileDrag(e) ? readOutNodeFilePayload(e) : null;
            var mdFileLinkPayloadC = (!outPayload && !mdSubpagePayloadC && !outNodeFilePayloadC) && isMdFileLinkDrag(e) ? readMdFileLinkPayload(e) : null;
            e.preventDefault();
            if (!dragItemId && (mdSubpagePayloadC || outNodeFilePayloadC || mdFileLinkPayloadC)) {
                var gLkC = resolveGapInsert(folderId, getChildIdsOfParent(folderId).length, folderId);
                // W4: md の複数リンク → このフォルダの中へ選択順に（bridge 1 回）
                if (!outNodeFilePayloadC && dispatchMdLinksRegisterBatch(e, function() { return gLkC; })) { return; }
                clearAllDragOver();
                removeDropIndicator();
                if (mdSubpagePayloadC && typeof bridge.notesRegisterSubpageFromMd === 'function') {
                    bridge.notesRegisterSubpageFromMd(mdSubpagePayloadC, gLkC.parentId, gLkC.index);
                } else if (outNodeFilePayloadC && typeof bridge.notesRegisterFileFromOutNode === 'function') {
                    bridge.notesRegisterFileFromOutNode(outNodeFilePayloadC, gLkC.parentId, gLkC.index);
                } else if (mdFileLinkPayloadC && typeof bridge.notesRegisterFileFromMdLink === 'function') {
                    bridge.notesRegisterFileFromMdLink(mdFileLinkPayloadC, gLkC.parentId, gLkC.index);
                }
                return;
            }
            // FR-FLV-20 (W2 受信): フォルダビューのエントリ → フォルダ内末尾に移動登録
            if (!dragItemId && !outPayload && isFolderViewEntryDrag(e)) {
                clearAllDragOver();
                removeDropIndicator();
                var gFvC = resolveGapInsert(folderId, getChildIdsOfParent(folderId).length, folderId);
                dispatchFolderViewEntryDrop(readFolderViewEntryPayload(e), gFvC.parentId, gFvC.index);
                return;
            }
            // FR-T01: 外部 files（.md）→ フォルダ内末尾に登録（内部 drag / outliner が無いときのみ）
            if (!dragItemId && !outPayload && isExternalFilesDrag(e)) {
                clearAllDragOver();
                removeDropIndicator();
                var gExC = resolveGapInsert(folderId, getChildIdsOfParent(folderId).length, folderId);
                registerExternalDroppedFiles(e, gExC.parentId, gExC.index);
                return;
            }
            // FR-TF-17: Explorer uri-list → フォルダ内末尾に登録（Files 分岐の後 = Files 優先）
            if (!dragItemId && !outPayload && isVscodeUriListDrag(e)) {
                clearAllDragOver();
                removeDropIndicator();
                var gUlC = resolveGapInsert(folderId, getChildIdsOfParent(folderId).length, folderId);
                registerVscodeUriDrop(e, gUlC.parentId, gUlC.index);
                return;
            }
            if (!dragItemId && !outPayload) return;
            clearAllDragOver();
            removeDropIndicator();
            var childIds = getChildIdsOfParent(folderId);
            if (outPayload) {
                var gPgC = resolveGapInsert(folderId, childIds.length, folderId);
                if (typeof bridge.notesImportOutPageNodeAsMd === 'function') {
                    bridge.notesImportOutPageNodeAsMd(outPayload, gPgC.parentId, gPgC.index);
                }
                return;
            }
            // 改善1: 子を持つフォルダの隙間 drop は直近の線位置に挿入 (listEl フォールバックと同じ)
            if (childrenHasItems(childrenEl) && lastDropLine && lastDropLine.refItemId) {
                var refEl3 = listEl.querySelector('[data-item-id="' + lastDropLine.refItemId + '"]');
                if (refEl3 && refEl3.dataset.itemId !== dragItemId) {
                    var parentId3 = refEl3.dataset.parentId || null;
                    var sib3 = getChildIdsOfParent(parentId3);
                    var tIdx3 = sib3.indexOf(refEl3.dataset.itemId);
                    if (tIdx3 === -1) tIdx3 = sib3.length;
                    var idx3 = lastDropLine.position === 'before' ? tIdx3 : tIdx3 + 1;
                    var idx3Raw = idx3;   // FR-MSEL-05: 一括移動へ渡す調整前の位置
                    var curParent3 = findParentIdOf(dragItemId);
                    if (curParent3 === parentId3) {
                        var curIdx3 = sib3.indexOf(dragItemId);
                        if (curIdx3 !== -1 && curIdx3 < idx3) idx3--;
                    }
                    lastDropLine = null;
                    dispatchTreeMove(parentId3, idx3, idx3Raw);
                    return;
                }
            }
            // 空フォルダ (or 線なし): フォルダ末尾に追加
            lastDropLine = null;
            dispatchTreeMove(folderId, childIds.length, childIds.length);
        });
    }

    // TASK-A2 (sprint 20260727-124904): 直近の drop-line 状態。item 間の谷間 (margin 1px +
    // line 2px) では dragover の target が item から listEl に切り替わり、旧実装は
    // e.target!==listEl guard で preventDefault されず drop 不発 (線は残るのに失敗する =
    // 「線が嘘をつく」)。listEl 側のフォールバックがこの状態を参照して線どおりに drop させる。
    var lastDropLine = null; // { refItemId, position: 'before'|'after' } | null

    /**
     * 2026-09-04（ユーザー実機 rc.6「md が一番最後の行に落ちることがある」）: 谷間（listEl / children の隙間）への
     * **外部 payload**（node 添付 / page / file / md リンク / fv entry / 外部ファイル）の drop 位置を、
     * 内部並べ替えと同じく **直近に表示していた線（lastDropLine）** に合わせる。
     * 旧実装は外部 payload だけ `rootIds.length`（末尾）に固定していたため、行の間で離すと末尾へ落ちた。
     *
     * @param defaultParentId 線が無いときの親（listEl = null / children = folderId）
     * @param defaultIndex    線が無いときの index（末尾）
     * @param requireParentId children の谷間では「そのフォルダ内の線」だけを採用する（他階層の線は無視）。listEl は undefined
     */
    function resolveGapInsert(defaultParentId, defaultIndex, requireParentId) {
        var out = { parentId: defaultParentId, index: defaultIndex };
        if (lastDropLine && lastDropLine.refItemId && listEl) {
            var refEl = listEl.querySelector('[data-item-id="' + lastDropLine.refItemId + '"]');
            if (refEl) {
                var parentId = refEl.dataset.parentId || null;
                if (requireParentId === undefined || parentId === requireParentId) {
                    var sib = getChildIdsOfParent(parentId);
                    var tIdx = sib.indexOf(refEl.dataset.itemId);
                    if (tIdx === -1) tIdx = sib.length;
                    out = { parentId: parentId, index: lastDropLine.position === 'before' ? tIdx : tIdx + 1 };
                }
            }
        }
        lastDropLine = null;
        return out;
    }

    /**
     * 2026-12-13（ツリーの D&D の対応表の監査）: ツリーの余白のうち、いちばん上の行より上（listEl の上の余白）・最後の行より下（空き）の線。
     * 直近の線（lastDropLine）を引き継がず、その場所の線にする — 上の余白へ直に入って離す（VS Code の Explorer + Shift で止めて離す =
     * dragenter → drop）と線が出ないまま root の末尾へ入り、下の空きでは遠くの古い線の位置へ入っていた。行と行の間（谷間）は従来どおり
     * 直近の線（TASK-A2）。showDropLine が lastDropLine を更新するので、drop（resolveGapInsert / 内部の並べ替え）はこの線の位置へ入る。
     * clientX は使わない（下の空きは root の末尾 — X で階層を選ぶ改善1 は行の上・フォルダの子の余白で効く）
     * @returns { el, position } | null（行と行の間・行が無い）
     */
    function listEdgeDropLine(clientX, clientY) {
        if (!listEl) { return null; }
        var first = null, last = null;
        for (var c = listEl.firstElementChild; c; c = c.nextElementSibling) {
            if (c.classList && c.classList.contains('file-panel-drop-line')) { continue; }
            if (!c.dataset || !c.dataset.itemId) { continue; }
            if (!first) { first = c; }
            last = c;
        }
        if (!first) { return null; }
        // 座標の無い合成イベント（clientY = 0 — ツリーの外）は対象にしない（従来どおり直近の線 / 末尾）
        var lr = listEl.getBoundingClientRect();
        if (clientY < lr.top || clientY > lr.bottom) { return null; }
        if (clientY < first.getBoundingClientRect().top) { return { el: first, position: 'before' }; }
        // 最後の行より下の空き = root の末尾（FR-T01「root 空白 drop → ルート末尾」— 開いたフォルダが最後でも、その中へは入れない）
        if (clientY > last.getBoundingClientRect().bottom) { return { el: last, position: 'after' }; }
        return null;
    }

    /** 谷間 (listEl / children の隙間) での線復元。after 線は X 座標の escalation を
     *  毎回再評価する — 「D の下の左寄り」は item 矩形の外に落ちることが多く、
     *  item 上の dragover を経由しないため、ここで評価しないと浅い階層 (B の後ろ) を
     *  選べない (手動検収 2026-07-27)。showDropLine が lastDropLine も更新するので
     *  drop は常に「表示中の線」どおりに落ちる。 */
    function restoreDropLineAt(clientX) {
        if (!lastDropLine || !lastDropLine.refItemId) return;
        var refEl = listEl.querySelector('[data-item-id="' + lastDropLine.refItemId + '"]');
        if (!refEl) return;
        if (lastDropLine.position === 'after') {
            refEl = resolveAfterEscalation(refEl, clientX);
        }
        showDropLine(refEl, lastDropLine.position);
    }

    // 改善1 (sprint 20260727-124904): 「フォルダ最終子の後ろ」と「フォルダ自身の後ろ (兄弟)」の
    // 曖昧さを、マウス X 座標 = インデント階層で解決する (標準的なツリー D&D の UX)。
    // hovered item がコンテナの最終子なら祖先フォルダへ escalate 候補を積み、
    // clientX が浅いインデント (左) なら浅い階層の「後ろ」を選ぶ。
    function lastRealChild(containerEl) {
        for (var c = containerEl.lastElementChild; c; c = c.previousElementSibling) {
            if (c.classList && c.classList.contains('file-panel-drop-line')) continue;
            if (c.dataset && c.dataset.itemId) return c;
        }
        return null;
    }

    function resolveAfterEscalation(targetEl, clientX) {
        // まず「展開中フォルダの最終子孫」まで下る (lastDropLine が浅い階層 = B を指した後、
        // 右へ動かして深い階層 = D の後ろに戻れるように。チェーンを両方向に張る)
        var deepest = targetEl;
        while (deepest && deepest.classList && deepest.classList.contains('file-panel-folder') &&
               !deepest.classList.contains('collapsed')) {
            var childrenEl0 = deepest.querySelector(':scope > .file-panel-folder-children');
            var lastChild = childrenEl0 ? lastRealChild(childrenEl0) : null;
            if (!lastChild) break;
            deepest = lastChild;
        }
        // deepest から祖先へ「最終子である限り」escalate 候補を積む
        var chain = [deepest];
        var cur = deepest;
        while (true) {
            // drop-line を無視して「コンテナの最終要素か」を判定
            var next = cur.nextElementSibling;
            while (next && next.classList && next.classList.contains('file-panel-drop-line')) {
                next = next.nextElementSibling;
            }
            if (next) break; // 最終子でない → これ以上 escalate しない
            var wrapper = cur.parentElement && cur.parentElement.closest
                ? cur.parentElement.closest('.file-panel-folder') : null;
            if (!wrapper || wrapper === cur || !wrapper.dataset || !wrapper.dataset.itemId) break;
            chain.push(wrapper);
            cur = wrapper;
        }
        if (chain.length === 1) return chain[0];
        // 深い方 (インデント大 = left 大) から見て、cursor X がその左端以上なら採用。
        // item は block 幅いっぱいなので左端 = children padding の開始位置 = 階層の視覚境界
        for (var i = 0; i < chain.length; i++) {
            if (clientX >= chain[i].getBoundingClientRect().left) return chain[i];
        }
        return chain[chain.length - 1]; // 最も左でも届かなければ最浅
    }

    function showDropLine(refEl, position) {
        removeDropIndicator();
        dropIndicator = document.createElement('div');
        dropIndicator.className = 'file-panel-drop-line';
        if (position === 'before') {
            refEl.parentNode.insertBefore(dropIndicator, refEl);
        } else {
            refEl.parentNode.insertBefore(dropIndicator, refEl.nextSibling);
        }
        var refItem = refEl.closest ? (refEl.closest('[data-item-id]') || refEl) : refEl;
        lastDropLine = refItem && refItem.dataset ? { refItemId: refItem.dataset.itemId, position: position } : null;
    }

    function removeDropIndicator() {
        if (dropIndicator && dropIndicator.parentNode) {
            dropIndicator.parentNode.removeChild(dropIndicator);
        }
        dropIndicator = null;
        // lastDropLine は消さない (谷間フォールバックの参照用。dragend / 実 drop でリセット)
    }

    function clearAllDragOver() {
        var els = listEl.querySelectorAll('.file-panel-drag-over');
        for (var i = 0; i < els.length; i++) {
            els[i].classList.remove('file-panel-drag-over');
        }
        var els2 = listEl.querySelectorAll('.file-panel-drag-over-md-into-out');
        for (var j = 0; j < els2.length; j++) {
            els2[j].classList.remove('file-panel-drag-over-md-into-out');
        }
    }

    // FR-TF-16 (sprint 20260809 再オープン③): drag セッション中の hover 色抑止フラグ。
    // CSS 側（notes-body-html.js）が body.fr-drag-active 下の item/folder :hover を transparent にする。
    // set/clear は受け側完結（外部/cross-webview drag では drag 元の dragend がこの webview に
    // 届かない — HTML5 仕様）: set = dragenter/dragover capture（冪等）+ 内部 dragstart、
    // clear = relaxed dragleave（panel 外へ）+ drop + dragend + window 安全網。
    function setDragHoverSuppression() {
        document.body.classList.add('fr-drag-active');
    }
    function clearDragHoverSuppression() {
        document.body.classList.remove('fr-drag-active');
    }
    // drag セッション終了の一括掃除（hover 抑止 + highlight + 補助線を 1 ラッパに束ねる —
    // 片系統だけ消す掃除経路を作らない: generator_failures 2026-08-02「掃除の片肺化」回避）。
    // lastDropLine は触らない（listEl 谷間 drop が挿入位置の参照に使う。dragend/実 drop でリセット済み）。
    function clearDragSessionVisuals() {
        clearDragHoverSuppression();
        if (listEl) clearAllDragOver();
        removeDropIndicator();
    }

    // ── ヘルパー ──

    // v11: item の color を structure から取得
    function getItemColor(itemId) {
        if (!structure || !structure.items || !structure.items[itemId]) return null;
        return structure.items[itemId].color || null;
    }

    function getChildIdsOfParent(parentId) {
        if (!structure) return [];
        if (!parentId) return structure.rootIds || [];
        var item = structure.items[parentId];
        if (item && item.type === 'folder') return item.childIds || [];
        return [];
    }

    function findParentIdOf(itemId) {
        if (!structure) return null;
        if (structure.rootIds && structure.rootIds.indexOf(itemId) !== -1) return null;
        for (var id in structure.items) {
            var item = structure.items[id];
            if (item.type === 'folder' && item.childIds && item.childIds.indexOf(itemId) !== -1) {
                return id;
            }
        }
        return null;
    }

    function escapeHtml(str) {
        var div = document.createElement('div');
        div.textContent = str;
        return div.innerHTML;
    }

    // ── 新規作成プロンプト ──

    // afterId が渡された場合、そのアイテムの直後に input row を表示し、
    // 確定時には bridge.createFile に afterId を渡してその直後に挿入させる。
    function promptNewFile(parentId, afterId) {
        var inputRow = document.createElement('div');
        inputRow.className = 'file-panel-item active';
        var input = document.createElement('input');
        input.className = 'file-panel-rename-input';
        input.type = 'text';
        input.value = '';
        input.placeholder = 'Enter title...';
        inputRow.appendChild(input);

        insertPromptRow(inputRow, parentId, afterId);
        input.focus();
        var endInput = beginTreeInput(input);

        var done = false;
        function finish() {
            if (done) return;
            done = true;
            var val = input.value.trim();
            if (inputRow.parentNode) inputRow.parentNode.removeChild(inputRow);
            endInput();
            if (val) {
                bridge.createFile(val, parentId || null, afterId || null);
            }
        }
        input.addEventListener('blur', finish);
        input.addEventListener('keydown', function(e) {
            if (e.key === 'Enter' && !e.isComposing && e.keyCode !== 229) { finish(); }
            if (e.key === 'Escape') { done = true; if (inputRow.parentNode) inputRow.parentNode.removeChild(inputRow); endInput(); }
        });
    }

    // ADR-008: Markdown ファイル新規作成プロンプト
    function promptNewMarkdownFile(parentId, afterId) {
        if (!bridge.createMarkdownFile) {
            // 古い host bridge への安全弁
            return;
        }
        var inputRow = document.createElement('div');
        inputRow.className = 'file-panel-item active is-md';
        var iconWrap = document.createElement('span');
        iconWrap.innerHTML = ICON_FILE_MD;
        inputRow.appendChild(iconWrap.firstChild);
        var input = document.createElement('input');
        input.className = 'file-panel-rename-input';
        input.type = 'text';
        input.value = '';
        input.placeholder = 'Markdown title...';
        inputRow.appendChild(input);

        insertPromptRow(inputRow, parentId, afterId);
        input.focus();
        var endInput = beginTreeInput(input);

        var done = false;
        function finish() {
            if (done) return;
            done = true;
            var val = input.value.trim();
            if (inputRow.parentNode) inputRow.parentNode.removeChild(inputRow);
            endInput();
            if (val) {
                bridge.createMarkdownFile(val, parentId || null, afterId || null);
            }
        }
        input.addEventListener('blur', finish);
        input.addEventListener('keydown', function(e) {
            if (e.key === 'Enter' && !e.isComposing && e.keyCode !== 229) { finish(); }
            if (e.key === 'Escape') { done = true; if (inputRow.parentNode) inputRow.parentNode.removeChild(inputRow); endInput(); }
        });
    }

    // spec 20261201-1713-canvas D3: キャンバス新規作成プロンプト（md と同じ inline の新規行）
    function promptNewCanvasFile(parentId, afterId) {
        if (!bridge.createCanvasFile) {
            // 古い host bridge への安全弁
            return;
        }
        var inputRow = document.createElement('div');
        inputRow.className = 'file-panel-item active is-canvas';
        var iconWrap = document.createElement('span');
        iconWrap.innerHTML = ICON_FILE_CANVAS;
        inputRow.appendChild(iconWrap.firstChild);
        var input = document.createElement('input');
        input.className = 'file-panel-rename-input';
        input.type = 'text';
        input.value = '';
        input.placeholder = i18n.notesCanvasTitlePlaceholder || 'Canvas title...';
        inputRow.appendChild(input);

        insertPromptRow(inputRow, parentId, afterId);
        input.focus();
        var endInput = beginTreeInput(input);

        var done = false;
        function finish() {
            if (done) return;
            done = true;
            var val = input.value.trim();
            if (inputRow.parentNode) inputRow.parentNode.removeChild(inputRow);
            endInput();
            if (val) {
                bridge.createCanvasFile(val, parentId || null, afterId || null);
            }
        }
        input.addEventListener('blur', finish);
        input.addEventListener('keydown', function(e) {
            if (e.key === 'Enter' && !e.isComposing && e.keyCode !== 229) { finish(); }
            if (e.key === 'Escape') { done = true; if (inputRow.parentNode) inputRow.parentNode.removeChild(inputRow); endInput(); }
        });
    }

    function promptNewFolder(parentId, afterId) {
        var inputRow = document.createElement('div');
        inputRow.className = 'file-panel-folder-header';
        inputRow.style.margin = '1px 4px';
        var input = document.createElement('input');
        input.className = 'file-panel-rename-input';
        input.type = 'text';
        input.value = '';
        input.placeholder = 'Folder name...';
        inputRow.appendChild(input);

        insertPromptRow(inputRow, parentId, afterId);
        input.focus();
        var endInput = beginTreeInput(input);

        var done = false;
        function finish() {
            if (done) return;
            done = true;
            var val = input.value.trim();
            if (inputRow.parentNode) inputRow.parentNode.removeChild(inputRow);
            endInput();
            if (val) {
                bridge.createFolder(val, parentId || null, afterId || null);
            }
        }
        input.addEventListener('blur', finish);
        input.addEventListener('keydown', function(e) {
            if (e.key === 'Enter' && !e.isComposing && e.keyCode !== 229) { finish(); }
            if (e.key === 'Escape') { done = true; if (inputRow.parentNode) inputRow.parentNode.removeChild(inputRow); endInput(); }
        });
    }

    // 入力行を DOM に挿入する位置決定ロジック:
    //   afterId 指定 → そのアイテム要素の直後
    //   parentId 指定 → そのフォルダの children 先頭
    //   どちらも null → ルートリストの先頭
    function insertPromptRow(inputRow, parentId, afterId) {
        if (afterId) {
            var anchor = listEl.querySelector('[data-item-id="' + CSS.escape(afterId) + '"]');
            if (anchor && anchor.parentNode) {
                anchor.parentNode.insertBefore(inputRow, anchor.nextSibling);
                return;
            }
        }
        if (parentId) {
            var folderEl = listEl.querySelector('[data-folder-id="' + CSS.escape(parentId) + '"]');
            if (folderEl) {
                var childrenEl = folderEl.querySelector('.file-panel-folder-children');
                if (childrenEl) {
                    childrenEl.insertBefore(inputRow, childrenEl.firstChild);
                    return;
                }
            }
        }
        listEl.insertBefore(inputRow, listEl.firstChild);
    }

    // ── 検索 ──

    function escapeHtml(str) {
        return str.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    }

    function switchTab(tabName) {
        currentTab = tabName;
        // タブボタンのactive切替
        if (panelEl) {
            var tabs = panelEl.querySelectorAll('.file-panel-tab');
            for (var i = 0; i < tabs.length; i++) {
                if (tabs[i].dataset.tab === tabName) {
                    tabs[i].classList.add('active');
                } else {
                    tabs[i].classList.remove('active');
                }
            }
        }
        // コンテンツ表示切替（D11: Results タブの中身は旧 Search タブの #filePanelContentSearch = 件数 + 結果）
        var notesContent = document.getElementById('filePanelContentNotes');
        var searchContent = document.getElementById('filePanelContentSearch');
        var toolsContent = document.getElementById('filePanelContentTools');
        if (notesContent) notesContent.style.display = tabName === 'notes' ? '' : 'none';
        if (searchContent) searchContent.style.display = tabName === 'results' ? '' : 'none';
        if (toolsContent) toolsContent.style.display = tabName === 'tools' ? '' : 'none';
        if (tabName === 'tools' && bridge.s3GetStatus) bridge.s3GetStatus();
        // spec 20261214-0000-gdrive-sync D6: Google Drive の状態（使えるか・ログイン・アカウント・note の Drive のフォルダ）も
        if (tabName === 'tools' && bridge.gdriveGetStatus) bridge.gdriveGetStatus();
        // spec 20261214-1335-sync-global-defaults D2・D5: このノートの自動同期の上書きと実効の値・全体の同期先の状態も
        if (tabName === 'tools' && bridge.syncGetSettings) bridge.syncGetSettings();
    }

    /** D2: 検索を投げたら Results タブを出してアクティブにする（Enter と onSearchStart の両方から呼ぶ = 冪等）。 */
    function showResultsTab() {
        if (resultsTabEl) resultsTabEl.hidden = false;
        switchTab('results');
    }

    /** D7: 検索 BOX が空になったら Results タブを消す（表示中だったなら Notes へ戻す）。 */
    function hideResultsTab() {
        if (resultsTabEl) resultsTabEl.hidden = true;
        if (currentTab === 'results') switchTab('notes');
    }

    /**
     * FR-SEF-01 (sprint 20260822-203347): ext: クエリ構文の stateless parse。
     * input.value の pure 関数 — module 状態を持たない（executeSearch 非経由で
     * 駆動される既存 spec を壊さないための裁定 = design-review iteration 1 TDD-1）。
     * 正典（window.SearchExtFilter = search-ext-filter.js）不在時は従来挙動に縮退。
     */
    function currentSearch() {
        var raw = searchInputEl ? searchInputEl.value : '';
        return (window.SearchExtFilter && window.SearchExtFilter.parseExtQuery)
            ? window.SearchExtFilter.parseExtQuery(raw)
            : { body: String(raw).trim(), exts: null };
    }

    function executeSearch() {
        if (!searchInputEl || !bridge.search) return;
        var q = currentSearch();
        if (!q.body) return;   // ext: 単独（本文空）も既存の空クエリ挙動 = 検索非実行（FR-SEF-01）
        bridge.search(q.body, Object.assign({}, searchOptions, { exts: q.exts }));
        // D2: 実際に検索を投げたときだけ Results タブを出す（0 件でも出る — 件数 0 は onSearchEnd が表示）
        resultsDismissed = false;
        showResultsTab();
    }

    var searchSectionOut = null;
    var searchSectionMd = null;
    var searchSectionExplore = null;
    var searchSectionFiles = null;
    var searchSectionCanvas = null;   // spec 20261201-1713-canvas: canvas の文字のヒット（fileType:'canvas'）
    var searchSectionOutBody = null;
    var searchSectionMdBody = null;
    var searchSectionExploreBody = null;
    var searchSectionFilesBody = null;
    var searchSectionCanvasBody = null;
    var searchSectionOutTitle = null;
    var searchSectionMdTitle = null;
    var searchSectionExploreTitle = null;
    var searchSectionFilesTitle = null;
    var searchSectionCanvasTitle = null;
    var searchCountOut = 0;
    var searchCountMd = 0;
    var searchCountExplore = 0;
    var searchCountFiles = 0;
    var searchCountCanvas = 0;
    var searchJumpEl = null;

    /** 拡張子別アイコン（ツリーと同じ MarkdownLinkParser.fileIconGlyph）。汎用クリップ 📎 しかない種類は出さない */
    function searchFileGlyph(nameOrPath) {
        if (typeof MarkdownLinkParser === 'undefined' || !MarkdownLinkParser.fileIconGlyph) return '';
        var g = MarkdownLinkParser.fileIconGlyph(nameOrPath || '');
        return g && g !== '📎' ? g : '';
    }
    /** md / .out の結果見出しの前にツリーと同じ種別アイコン（SVG は定数のみ — 外の文字列は入らない） */
    function prependSearchKindIcon(el, kind) {
        var svg = kind === 'md' ? ICON_FILE_MD : (kind === 'out' ? ICON_FILE_OUT : (kind === 'canvas' ? ICON_FILE_CANVAS : ''));
        if (!svg) return;
        // ツリー用の class を検索用に差し替える（canvas のアイコンは file-panel-canvas-icon も持つので、先頭の class だけを替える）
        el.insertAdjacentHTML('afterbegin', svg.replace(/class="file-panel-item-icon(?=[ "])/, 'class="file-panel-search-file-icon'));
    }
    function prependSearchGlyph(el, glyph) {
        if (!glyph) return;
        var g = document.createElement('span');
        g.className = 'file-panel-search-file-glyph';
        g.textContent = glyph;
        el.insertBefore(g, el.firstChild);
    }

    /** 結果の一番上の「種別へ飛ぶ」リンク。結果のあるセクションだけ出す（件数つき） */
    function updateSearchJumpNav() {
        if (!searchJumpEl) return;
        var entries = [
            { label: 'Notes', section: searchSectionExplore, count: searchCountExplore },
            { label: 'Outliner', section: searchSectionOut, count: searchCountOut },
            { label: 'Markdown', section: searchSectionMd, count: searchCountMd },
            { label: 'Canvas', section: searchSectionCanvas, count: searchCountCanvas },
            { label: 'Files', section: searchSectionFiles, count: searchCountFiles },
        ];
        searchJumpEl.innerHTML = '';
        var shown = 0;
        entries.forEach(function(en) {
            if (!en.section || en.count <= 0) return;
            var a = document.createElement('a');
            a.className = 'file-panel-search-jump-link';
            a.textContent = en.label + ' (' + en.count + ')';
            a.addEventListener('click', function(e) {
                e.preventDefault();
                // sticky のリンク行の下にセクション見出しが来るように合わせる
                if (searchResultsEl) {
                    var delta = en.section.getBoundingClientRect().top - searchJumpEl.getBoundingClientRect().bottom;
                    searchResultsEl.scrollTop = Math.max(0, searchResultsEl.scrollTop + delta);
                }
            });
            searchJumpEl.appendChild(a);
            shown++;
        });
        searchJumpEl.style.display = shown > 0 ? '' : 'none';
    }

    function buildSearchSection(label) {
        var section = document.createElement('div');
        section.className = 'file-panel-search-section';
        section.style.display = 'none';
        var title = document.createElement('div');
        title.className = 'file-panel-search-section-title';
        title.textContent = label;
        var body = document.createElement('div');
        section.appendChild(title);
        section.appendChild(body);
        return { section: section, body: body, title: title };
    }

    function onSearchStart(searchId) {
        currentSearchId = searchId;
        searchTotalCount = 0;
        searchCountOut = 0;
        searchCountMd = 0;
        searchCountExplore = 0;
        searchCountFiles = 0;
        searchCountCanvas = 0;
        if (searchResultsEl) {
            searchResultsEl.innerHTML = '';
            searchJumpEl = document.createElement('div');
            searchJumpEl.className = 'file-panel-search-jump';
            searchJumpEl.style.display = 'none';
            searchResultsEl.appendChild(searchJumpEl);
            var exploreSec = buildSearchSection((i18n.notesSearchExploreResults || 'Notes Exploreの検索結果'));
            var outSec = buildSearchSection((i18n.notesSearchOutlinerResults || 'Outlinerの検索結果'));
            var mdSec = buildSearchSection((i18n.notesSearchMarkdownResults || 'Markdownの検索結果'));
            // spec 20261201-1713-canvas: キャンバスの文字のヒット（fileType:'canvas'）。Markdown と Files の間
            var canvasSec = buildSearchSection((i18n.notesSearchCanvasResults || 'Canvasの検索結果'));
            // FR-DS-05: 第 4 セクション（tree file 添付の中身ヒット — fileType:'file'）
            var filesSec = buildSearchSection((i18n.notesSearchFilesResults || 'Filesの検索結果'));
            searchSectionExplore = exploreSec.section;
            searchSectionExploreBody = exploreSec.body;
            searchSectionExploreTitle = exploreSec.title;
            searchSectionOut = outSec.section;
            searchSectionOutBody = outSec.body;
            searchSectionOutTitle = outSec.title;
            searchSectionMd = mdSec.section;
            searchSectionMdBody = mdSec.body;
            searchSectionMdTitle = mdSec.title;
            searchSectionCanvas = canvasSec.section;
            searchSectionCanvasBody = canvasSec.body;
            searchSectionCanvasTitle = canvasSec.title;
            searchSectionFiles = filesSec.section;
            searchSectionFilesBody = filesSec.body;
            searchSectionFilesTitle = filesSec.title;
            searchResultsEl.appendChild(searchSectionExplore);
            searchResultsEl.appendChild(searchSectionOut);
            searchResultsEl.appendChild(searchSectionMd);
            searchResultsEl.appendChild(searchSectionCanvas);
            searchResultsEl.appendChild(searchSectionFiles);

            // Render explore (file/folder name) results immediately (client-side).
            // The backend streaming search covers content; this section covers names only.
            renderExploreResults();
        }
        if (searchCountEl) searchCountEl.textContent = i18n.notesSearching || 'Searching...';
        // D2: host の検索開始でも Results を出す（Enter 経路と冪等）。BOX を空にして畳んだ後の後着分では出さない
        if (!resultsDismissed) showResultsTab();
    }

    /** Collect file/folder name matches against searchInputEl.value, render into
     *  the Explore section. Respects searchOptions (caseSensitive / wholeWord / useRegex). */
    function renderExploreResults() {
        if (!searchInputEl || !structure || !searchSectionExploreBody) return;
        // FR-SEF-02: ext: を strip した本文で照合（stateless — currentSearch() を都度適用）
        var q = currentSearch();
        var query = q.body;
        if (!query) return;

        var matcher = buildNameMatcher(query);
        if (!matcher) return;

        var matches = []; // [{ id, type: 'file'|'folder', title, filePath?, fileExt? }]
        var fileMap = buildFileMap(fileList);

        Object.keys(structure.items || {}).forEach(function(id) {
            var item = structure.items[id];
            if (!item) return;
            if (item.type === 'folder') {
                // FR-SEF-02: exts 指定時はフォルダ名マッチ非表示（フォルダに拡張子はない）
                var t = item.title || '';
                if (!q.exts && matcher(t)) {
                    matches.push({ id: id, type: 'folder', title: t });
                }
            } else if (item.type === 'file') {
                if (!isKnownItemKind(item.ext)) { return; }   // AC-5: 知らない種類はツリーに無いので出さない
                var fileEntry = fileMap[id];
                var title = (item.title) || (fileEntry && fileEntry.title) || '';
                var fp = fileEntry ? fileEntry.filePath : null;
                // FR-TF-12 (sprint 20260809): kind は listFiles 付与値を優先（無ければ拡張子推測。file 扱いにはしない）。
                var fkind = (fileEntry && fileEntry.kind) || (fp ? (/\.md$/i.test(fp) ? 'md' : 'out') : 'out');
                // 添付 file はタイトルに加えファイル名（basename）部分一致でもヒットさせる。
                var basename = fp ? fp.replace(/^.*[/\\]/, '') : '';
                var hit = matcher(title) || (fkind === 'file' && basename && matcher(basename));
                // FR-SEF-02: exts 指定時は kind 別拡張子で絞り込む（md→'md' / out→'out' /
                // 添付 file→実 extname）。q.exts 非 null は正典存在を含意（currentSearch の縮退契約）
                if (hit && q.exts) {
                    var extKey = fkind === 'file'
                        ? window.SearchExtFilter.extOfName(basename || title)
                        : fkind;
                    hit = window.SearchExtFilter.matchesExt(extKey, q.exts);
                }
                if (hit) {
                    matches.push({
                        id: id, type: 'file', title: title, filePath: fp,
                        fileExt: fkind,
                    });
                }
            }
        });

        if (matches.length === 0) {
            updateExploreSectionTitle();
            return;
        }

        searchSectionExplore.style.display = '';
        matches.forEach(function(m) {
            var matchEl = document.createElement('div');
            matchEl.className = 'file-panel-search-match';
            // Title (highlighted) + small badge for type
            matchEl.innerHTML = highlightSearchText(m.title || (i18n.notesUntitled || 'Untitled'), query);
            if (m.type === 'file' && m.fileExt === 'file') prependSearchGlyph(matchEl, searchFileGlyph(m.filePath || m.title));
            else if (m.type === 'file') prependSearchKindIcon(matchEl, m.fileExt);
            var badge = document.createElement('span');
            badge.className = 'file-panel-search-badge';   // 11px tertiary（notes-body-html.js — 不透明度で薄めると 3.35:1）
            badge.textContent = '[' + (m.type === 'folder' ? 'folder' : (m.fileExt || 'file')) + ']';
            matchEl.appendChild(badge);
            // spec 20261207-0012 D1 / D2: ファイル名の行（md・.out・canvas・添付）はリンクの D&D と右クリック（描き直すたびに付く）
            if (m.type === 'file') { attachSearchResultLink(matchEl, { kind: m.fileExt, id: m.id, title: m.title }); }
            matchEl.addEventListener('click', function() {
                jumpToExploreItem(m);
            });
            searchSectionExploreBody.appendChild(matchEl);
            searchCountExplore++;
            searchTotalCount++;
        });
        updateExploreSectionTitle();
    }

    function updateExploreSectionTitle() {
        var base = i18n.notesSearchExploreResults || 'Notes Exploreの検索結果';
        if (searchSectionExploreTitle) {
            searchSectionExploreTitle.textContent = base + ' (' + searchCountExplore + ')';
        }
        updateSearchJumpNav();
    }

    function buildNameMatcher(query) {
        try {
            var pattern = searchOptions.useRegex ? query : query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
            var flags = searchOptions.caseSensitive ? '' : 'i';
            var re;
            if (searchOptions.wholeWord && window.WholeWord) {
                // FR-MLG-02 (sprint 20260818-183407): CJK 素通し + Unicode lookaround（whole-word.js 単一真実）
                re = window.WholeWord.buildWholeWordRegex(pattern, query, flags);
            } else {
                if (searchOptions.wholeWord) pattern = '\\b' + pattern + '\\b'; // helper 未ロード時の従来 fallback
                re = new RegExp(pattern, flags);
            }
            return function(text) { return re.test(text || ''); };
        } catch (e) {
            return null;
        }
    }

    /** Switch to Notes tab, expand ancestor folders, scroll target into view, flash yellow. */
    function jumpToExploreItem(m) {
        switchTab('notes');
        if (!m || !m.id) return;
        // Expand ancestor folders (collapsed=false) so the target is visible
        expandAncestorFolders(m.id);
        // Defer to next frame so renderTree() has propagated any collapse state changes
        setTimeout(function() {
            var sel = m.type === 'folder'
                ? '[data-folder-id="' + CSS.escape(m.id) + '"] > .file-panel-folder-header'
                : '[data-item-id="' + CSS.escape(m.id) + '"]';
            var el = listEl ? listEl.querySelector(sel) : null;
            if (!el) return;
            if (typeof el.scrollIntoView === 'function') {
                el.scrollIntoView({ block: 'center', behavior: 'smooth' });
            }
            el.classList.remove('file-panel-explore-flash');
            // Force reflow so re-adding the class restarts the animation
            void el.offsetWidth;
            el.classList.add('file-panel-explore-flash');
            setTimeout(function() {
                el.classList.remove('file-panel-explore-flash');
            }, 2200);
        }, 50);
    }

    function expandAncestorFolders(itemId) {
        if (!structure) return;
        var changed = false;
        var cursor = findParentIdOf(itemId);
        var safety = 0;
        while (cursor && safety++ < 100) {
            var folder = structure.items ? structure.items[cursor] : null;
            if (folder && folder.collapsed) {
                folder.collapsed = false;
                changed = true;
                // Notify host so the toggled state is persisted
                if (bridge && bridge.toggleFolder) bridge.toggleFolder(cursor);
            }
            cursor = findParentIdOf(cursor);
        }
        if (changed) renderTree();
    }

    // ── spec 20261207-0012-search-result-links: 検索結果のファイル名から、リンクを入れる・コピーする ──

    /**
     * 中身の当たり（onSearchPartial の fileResult）→ ファイル名の行が指すもの（searchResultLinkOf の入力）。
     * - md: ツリーの md は台帳の id（fileId は 'xxx.md'）。.out の page の md（ツリーに無い md）は kind 'page'
     * - 添付: fileId は files/ からの相対パス → 台帳の添付の id（D3）。ツリーに無い添付（node・md の 📎）は id 無し = リンクにしない
     */
    function searchResultDescOf(fr) {
        var title = fr.fileTitle || '';
        if (fr.fileType === 'md' && fr.parentOutFileId && fr.pageId) {
            return { kind: 'page', outFileId: fr.parentOutFileId, pageId: fr.pageId, title: fr.parentNodeText || title };
        }
        if (fr.fileType === 'md') { return { kind: 'md', id: String(fr.fileId || '').replace(/\.md$/i, ''), title: title }; }
        if (fr.fileType === 'file') { return { kind: 'file', id: treeFileIdOfFilesRel(String(fr.fileId || '').replace(/^files[\/\\]/, '')), title: title }; }
        return { kind: fr.fileType === 'canvas' ? 'canvas' : 'out', id: fr.fileId || null, title: title };
    }

    /** files/ からの相対パス → 台帳の添付（ext:'file' の filename が同じ）の id。無ければ null（区切りは / と \ を同じに見る） */
    function treeFileIdOfFilesRel(rel) {
        var key = String(rel || '').replace(/\\/g, '/');
        var items = (structure && structure.items) || {};
        if (!key) { return null; }
        var ids = Object.keys(items);
        for (var i = 0; i < ids.length; i++) {
            var it = items[ids[i]];
            if (it && it.type === 'file' && it.ext === 'file' && typeof it.filename === 'string'
                && it.filename.replace(/\\/g, '/') === key) { return ids[i]; }
        }
        return null;
    }

    /**
     * ファイル名の行が指すもの → { url, title, clipId } | null（リンクにできない: フォルダ・ツリーに無い添付）。
     * url = In-App リンク（ツリーの Copy In-App Link と同じ組み方。添付は file の In-App リンク — ADRL-0068）。
     * .out の page の md は page の In-App リンク（サイドパネルの Copy In-App Link と同じ形。md のリンクにすると
     * ツリーに無い md はキャンバスのリンクカードで「見つかりません」になり、古い配置の pages/ も開けない）。
     * title = ツリーの行の題（Copy In-App Link と同じ文字）、無ければ結果の題。
     * clipId = 「ファイルをコピー」に使うツリーの行の id（ツリーに行が無いもの — page の md — は null = メニューに出さない）
     */
    function searchResultLinkOf(desc) {
        var url = searchResultUrlOf(desc);
        if (!url) { return null; }
        if (desc.kind === 'page') { return { url: url, title: desc.title || 'Untitled', clipId: null }; }
        var row = listEl ? listEl.querySelector('[data-item-id="' + CSS.escape(desc.id) + '"]') : null;
        var entry = buildFileMap(fileList)[desc.id];
        return { url: url, title: (entry && entry.title) || desc.title || 'Untitled', clipId: row ? desc.id : null };
    }

    /** searchResultLinkOf の url だけ（行を描くたびに呼ぶので、ツリーの DOM・一覧は引かない） */
    function searchResultUrlOf(desc) {
        var L = window.InAppLinkUtils;
        if (!desc || !L || !noteFolderName) { return null; }
        if (desc.kind === 'page') {
            return (desc.outFileId && desc.pageId) ? L.buildPageLink(noteFolderName, desc.outFileId, desc.pageId) : null;
        }
        if (!desc.id) { return null; }
        return desc.kind === 'md' ? L.buildMdLink(noteFolderName, desc.id)
            : desc.kind === 'out' ? L.buildOutLink(noteFolderName, desc.id)
            : desc.kind === 'canvas' ? L.buildCanvasLink(noteFolderName, desc.id)
            : desc.kind === 'file' ? L.buildFileLink(noteFolderName, desc.id)
            : null;
    }

    /**
     * ファイル名の行にリンクの D&D と右クリックを付ける（行を作るたびに呼ぶ — 入力のたびに描き直しても効く）。
     * D&D はリンクだけ（所有を移さない・複製しない — ツリーの行の D&D = ADRL-0049 とは別）:
     * LINK_ONLY_MIME（md editor・outliner が読む）+ application/x-fractal-tree-links（canvas がリンクカードにする —
     * ツリーの D&D と同じ MIME）+ text/uri-list + text/plain（`[title](url)`）
     */
    function attachSearchResultLink(el, desc) {
        if (!el || !window.__batchPayload || !searchResultUrlOf(desc)) { return; }
        el.draggable = true;
        el.addEventListener('dragstart', function(e) {
            var bp = window.__batchPayload;
            var t = searchResultLinkOf(desc);   // 描いた後に台帳が変わっていても今の値で
            if (!t || !e.dataTransfer || !bp) { if (e) { e.preventDefault(); } return; }
            e.dataTransfer.effectAllowed = 'copy';
            try {
                e.dataTransfer.setData(bp.LINK_ONLY_MIME, JSON.stringify({ v: 1, links: [{ url: t.url, title: t.title }] }));
                e.dataTransfer.setData('application/x-fractal-tree-links', JSON.stringify({ v: 1, urls: [t.url] }));
                e.dataTransfer.setData('text/uri-list', t.url);
                e.dataTransfer.setData('text/plain', bp.inAppLinkMarkdown(t.title, t.url));
            } catch (err) { /* ignore */ }
        });
        // canvas の extractDropLinks が立てる one-shot（ツリーの dragend が片付ける印）を残さない
        el.addEventListener('dragend', function() { window.__notesCanvasConsumedTreeDrop = false; });
        el.addEventListener('contextmenu', function(e) { showSearchResultContextMenu(e, desc); });
    }

    /** 右クリック: 「リンクをコピー」（ツリーの Copy In-App Link と同じ文字）・「ファイルをコピー」（ツリーの行のコピーと同じ clipboard — D2） */
    function showSearchResultContextMenu(e, desc) {
        var t = searchResultLinkOf(desc);
        if (!t) { return; }
        e.preventDefault();
        closeContextMenu();
        contextMenu = document.createElement('div');
        contextMenu.className = 'file-panel-context-menu';
        contextMenu.style.left = e.clientX + 'px';
        contextMenu.style.top = e.clientY + 'px';
        addContextItem(contextMenu, i18n.notesSearchCopyLink || 'Copy Link', function() {
            closeContextMenu();
            try { navigator.clipboard.writeText(window.__batchPayload.inAppLinkMarkdown(t.title, t.url)); } catch (err) { /* ignore */ }
        });
        if (t.clipId) {
            addContextItem(contextMenu, i18n.notesSearchCopyFile || 'Copy File', function() {
                closeContextMenu();
                writeTreeClipboard(false, [t.clipId]);   // cmd+c と同じ（貼った先で複製。linkedfd へも複製だけ）
            });
        }
        document.body.appendChild(contextMenu);
        window.__menuPlacement.place(contextMenu, { x: e.clientX, y: e.clientY });
        setTimeout(function() { document.addEventListener('click', closeContextMenu, { once: true }); }, 0);
    }

    function onSearchPartial(searchId, fileResult) {
        if (searchId !== currentSearchId) return;
        if (!searchResultsEl || !searchInputEl) return;

        // 四値分岐（FR-DS-05 + spec 20261201-1713-canvas）: 'md' / 'file'（添付中身ヒット）/ 'canvas'（キャンバスの文字）/
        // それ以外 = 'out'。'file'・'canvas' を md/out に流すと誤セクション + クリック no-op になる（research 統合結論 #1）
        var isMd = fileResult.fileType === 'md';
        var isFile = fileResult.fileType === 'file';
        var isCanvas = fileResult.fileType === 'canvas';
        var parentBody = isFile ? searchSectionFilesBody : (isCanvas ? searchSectionCanvasBody : (isMd ? searchSectionMdBody : searchSectionOutBody));
        var parentSection = isFile ? searchSectionFiles : (isCanvas ? searchSectionCanvas : (isMd ? searchSectionMd : searchSectionOut));
        if (!parentBody) return;
        parentSection.style.display = '';

        var groupEl = document.createElement('div');
        groupEl.className = 'file-panel-search-file-group';

        var headerEl = document.createElement('div');
        headerEl.className = 'file-panel-search-file-header' + (isMd ? ' is-md' : '');
        headerEl.textContent = fileResult.fileTitle + ' (' + fileResult.matches.length + ')';
        if (isFile) prependSearchGlyph(headerEl, searchFileGlyph(fileResult.fileId || fileResult.fileTitle));
        else prependSearchKindIcon(headerEl, isCanvas ? 'canvas' : (isMd ? 'md' : 'out'));
        // spec 20261207-0012 D1 / D2: ファイル名の見出しはリンクの D&D と右クリック（当たった行は対象外 — スコープ）
        attachSearchResultLink(headerEl, searchResultDescOf(fileResult));
        groupEl.appendChild(headerEl);

        var query = currentSearch().body;   // FR-SEF-01: ハイライトは本文クエリ（ext: 非混入）
        fileResult.matches.forEach(function(match, matchIdx) {
            var matchEl = document.createElement('div');
            matchEl.className = 'file-panel-search-match';
            matchEl.innerHTML = highlightSearchText(match.lineText, query);
            // FR-DS-09: 添付ヒットの位置（p.5 / slide 3 / シート名!B12）— docx は loc なし
            if (isFile && match.loc) {
                var locBadge = document.createElement('span');
                locBadge.className = 'file-panel-search-badge file-panel-search-loc';
                locBadge.textContent = '[' + match.loc + ']';
                matchEl.appendChild(locBadge);
            }
            if (match.field !== 'text') {
                var badge = document.createElement('span');
                badge.className = 'file-panel-search-badge';
                badge.textContent = '[' + match.field + ']';
                matchEl.appendChild(badge);
            }
            matchEl.addEventListener('click', function() {
                if (fileResult.fileType === 'file') {
                    // rev.2: fileId は `files/<rel>` — prefix を剥いた相対パスで path ベース起動
                    // （台帳未登録の node📎/md📎 添付も開けるよう openTreeFileExternal(id) から改訂）
                    if (bridge && typeof bridge.openNoteFilesExternal === 'function') {
                        var rel = String(fileResult.fileId || '').replace(/^files\//, '');
                        // FR-VFB-04: 検索語 + 位置ヒント（loc = p.N 等）を viewer へ引き渡す（open + 自動 find）
                        bridge.openNoteFilesExternal(rel, currentSearch().body, match.loc || '');
                    }
                } else if (fileResult.fileType === 'out' && match.nodeId && bridge.jumpToNode) {
                    bridge.jumpToNode(fileResult.fileId, match.nodeId);
                } else if (isCanvas && bridge.jumpToNode) {
                    // spec 20261201-1713-canvas: fileId = canvas の id。host の notesJumpToNode が台帳の ext で
                    // canvas と見て main pane（今のタブ）に canvas を開く（.out の検索ヒットと同じ口）
                    bridge.jumpToNode(fileResult.fileId, match.nodeId || null);
                } else if (fileResult.fileType === 'md') {
                    if (fileResult.parentOutFileId && fileResult.pageId && bridge.jumpToMdPage) {
                        bridge.jumpToMdPage(fileResult.parentOutFileId, fileResult.pageId, match.lineNumber || 0, query, matchIdx);
                    } else if (fileResult.mdFilePath && bridge.openFile) {
                        // root-level .md は notes editor 内の markdown pane で開く
                        // (旧実装は openMdFileExternal で VSCode 標準エディタ起動だったが、
                        //  notes editor の content として表示するのが期待動作)。
                        // query/occurrence を渡すと、ロード後にヒット箇所へジャンプ + 黄色ハイライト。
                        if (fileResult.mdFilePath !== currentFile) {
                            currentFile = fileResult.mdFilePath;
                        }
                        bridge.openFile(fileResult.mdFilePath, query, matchIdx);
                    }
                }
            });
            groupEl.appendChild(matchEl);
            searchTotalCount++;
            if (isFile) searchCountFiles++; else if (isCanvas) searchCountCanvas++; else if (isMd) searchCountMd++; else searchCountOut++;
        });

        // FR-DS-10: 逆参照（後追い notesSearchBacklinks）の後付け先マーカー
        if (isFile) { groupEl.setAttribute('data-file-id', fileResult.fileId); }
        parentBody.appendChild(groupEl);

        // セクションタイトルに件数反映
        var outBase = i18n.notesSearchOutlinerResults || 'Outlinerの検索結果';
        var mdBase = i18n.notesSearchMarkdownResults || 'Markdownの検索結果';
        var filesBase = i18n.notesSearchFilesResults || 'Filesの検索結果';
        var canvasBase = i18n.notesSearchCanvasResults || 'Canvasの検索結果';
        if (searchSectionOutTitle) searchSectionOutTitle.textContent = outBase + ' (' + searchCountOut + ')';
        if (searchSectionMdTitle) searchSectionMdTitle.textContent = mdBase + ' (' + searchCountMd + ')';
        if (searchSectionCanvasTitle) searchSectionCanvasTitle.textContent = canvasBase + ' (' + searchCountCanvas + ')';
        if (searchSectionFilesTitle) searchSectionFilesTitle.textContent = filesBase + ' (' + searchCountFiles + ')';
        updateSearchJumpNav();
    }

    function onSearchEnd(searchId) {
        if (searchId !== currentSearchId) return;
        if (searchCountEl) {
            searchCountEl.textContent = searchTotalCount + ' ' + (i18n.notesResults || 'results');
        }
    }

    function highlightSearchText(text, query) {
        var escaped = escapeHtml(text);
        if (!query) return escaped;
        try {
            var pattern = searchOptions.useRegex ? query : query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
            var flags = searchOptions.caseSensitive ? 'g' : 'gi';
            var re;
            if (searchOptions.wholeWord && window.WholeWord) {
                // FR-MLG-02: capture group を含めて helper に渡す（境界は group の外側に付く）
                re = window.WholeWord.buildWholeWordRegex('(' + pattern + ')', query, flags);
            } else {
                if (searchOptions.wholeWord) pattern = '\\b' + pattern + '\\b'; // helper 未ロード時の従来 fallback
                re = new RegExp('(' + pattern + ')', flags);
            }
            return escaped.replace(re, '<span class="file-panel-search-highlight">$1</span>');
        } catch (e) {
            return escaped;
        }
    }

    function setupSearch() {
        searchInputEl = document.getElementById('notesSearchInput');
        searchResultsEl = document.getElementById('notesSearchResults');
        searchCountEl = document.getElementById('notesSearchCount');
        resultsTabEl = document.getElementById('filePanelTabResults');

        // standalone harness は init が 2 回走る（build 時 + spec）。検索行の DOM listener は要素フラグで 1 回だけ張る
        //（2 重だと Enter 1 回で bridge.search が 2 回飛び、Aa/W/.* は 2 回 toggle されて効かない）
        if (searchInputEl && !searchInputEl.__searchWired) {
            searchInputEl.__searchWired = true;
            searchInputEl.addEventListener('keydown', function(e) {
                // IME 変換中の Enter / Esc は変換の確定・取消（検索も focus 移動もしない）
                if (e.isComposing || e.keyCode === 229) return;
                if (e.key === 'Enter') {
                    executeSearch();
                } else if (e.key === 'Escape') {
                    // D8: タブは切り替えない（BOX がタブの外に出たため）。Cmd+K で来たなら元の focus へ戻し、それ以外は blur。
                    // 伝播は止める — document の Esc（sidepanel md を閉じる等）まで同時に走らせない
                    e.preventDefault();
                    e.stopPropagation();
                    if (!restoreSearchFocusOrigin()) searchInputEl.blur();
                }
            });
            // D7: BOX が空になったら Results タブを畳む。後着の結果は currentSearchId の既存判定に従い
            // 非表示のコンテナへ描かれるだけ（Results タブは resultsDismissed で再表示しない）
            searchInputEl.addEventListener('input', function() {
                if (String(searchInputEl.value || '').trim() !== '') return;
                resultsDismissed = true;
                hideResultsTab();
            });
            // D12: ✕ = BOX を空にする（空にしたときの扱いは手入力で消したのと同じ — D7 で Results タブを消す）。
            // mousedown を止めて BOX の focus を保つ（outliner の clear ボタンと同じ）
            var clearBtn = document.getElementById('notesSearchClear');
            if (clearBtn) {
                clearBtn.addEventListener('mousedown', function(e) { e.preventDefault(); });
                clearBtn.addEventListener('click', function() {
                    searchInputEl.value = '';
                    resultsDismissed = true;
                    hideResultsTab();
                    searchInputEl.focus();
                });
            }
            // D8: Cmd+K の戻り先は BOX に居る間だけ有効（クリックで他所へ出たら捨てる）
            searchInputEl.addEventListener('blur', function() { searchFocusOrigin = null; });
        }

        // Option toggles
        var caseBtn = document.getElementById('notesSearchCase');
        var wordBtn = document.getElementById('notesSearchWord');
        var regexBtn = document.getElementById('notesSearchRegex');

        function toggleOpt(btn, key) {
            if (!btn || btn.__optWired) return;
            btn.__optWired = true;
            // D13: BOX の中のボタン — 押しても BOX の focus を保つ（外れるとボタンごと隠れる）
            btn.addEventListener('mousedown', function(e) { e.preventDefault(); });
            btn.addEventListener('click', function() {
                searchOptions[key] = !searchOptions[key];
                btn.classList.toggle('active', searchOptions[key]);
            });
        }
        toggleOpt(caseBtn, 'caseSensitive');
        toggleOpt(wordBtn, 'wholeWord');
        toggleOpt(regexBtn, 'useRegex');

        // Search result listeners
        if (bridge.onSearchStart) {
            bridge.onSearchStart(onSearchStart);
        }
        if (bridge.onSearchPartial) {
            bridge.onSearchPartial(onSearchPartial);
        }
        if (bridge.onSearchEnd) {
            bridge.onSearchEnd(onSearchEnd);
        }
        if (bridge.onSearchBacklinks) {
            bridge.onSearchBacklinks(onSearchBacklinks);
        }
    }

    // FR-DS-10 / ADRL-0061: 逆参照の後追い受信 — 該当 file ヒットの group に参照元リンクを追加描画。
    // クリック: node 参照元 = jumpToNode（検索 out ヒットと同じ）/ md 参照元 = note md ダイレクト表示（openFile）
    function onSearchBacklinks(searchId, fileId, backlinks) {
        if (searchId !== currentSearchId) return;
        if (!searchResultsEl || !backlinks || backlinks.length === 0) return;
        var groupEl = searchResultsEl.querySelector('[data-file-id="' + (window.CSS && CSS.escape ? CSS.escape(fileId) : fileId) + '"]');
        if (!groupEl) return;
        var refsEl = document.createElement('div');
        refsEl.className = 'file-panel-search-backlinks';
        refsEl.style.cssText = 'margin:2px 0 4px 12px;font-size:11px;opacity:0.85;';
        var labelSpan = document.createElement('span');
        labelSpan.textContent = (i18n.notesSearchReferencedBy || '参照元') + ': ';
        labelSpan.style.opacity = '0.7';
        refsEl.appendChild(labelSpan);
        backlinks.forEach(function(ref, i) {
            if (i > 0) { refsEl.appendChild(document.createTextNode('  ')); }
            var linkEl = document.createElement('a');
            linkEl.className = 'file-panel-search-backlink';
            linkEl.style.cssText = 'cursor:pointer;text-decoration:underline;';
            linkEl.textContent = (ref.kind === 'node' ? '📓 ' : '📄 ') + ref.label;
            linkEl.addEventListener('click', function(e) {
                e.stopPropagation();
                if (ref.kind === 'node' && ref.outFileId && ref.nodeId && bridge.jumpToNode) {
                    bridge.jumpToNode(ref.outFileId, ref.nodeId);
                } else if (ref.kind === 'md' && ref.mdPath && bridge.openFile) {
                    // md 参照元は note md ダイレクト表示（親 outliner / sidepanel 解決はしない — ユーザー裁定）
                    if (ref.mdPath !== currentFile) { currentFile = ref.mdPath; }
                    bridge.openFile(ref.mdPath, '', 0);
                }
            });
            refsEl.appendChild(linkEl);
        });
        groupEl.appendChild(refsEl);
    }

    // ── Cmd+K: Notes webview のどこからでも検索 BOX へ（D4）/ Esc で元の場所へ戻る（D8） ──

    /** root 内の選択範囲を「root の text 先頭からの文字 offset」で返す（root 外なら null）。 */
    function selectionOffsetsIn(root, range) {
        if (!root.contains(range.startContainer) || !root.contains(range.endContainer)) return null;
        var pre = document.createRange();
        pre.selectNodeContents(root);
        pre.setEnd(range.startContainer, range.startOffset);
        var start = pre.toString().length;
        pre.setEnd(range.endContainer, range.endOffset);
        return { start: start, end: pre.toString().length };
    }

    /** selectionOffsetsIn の逆写像。範囲外の offset は root の末尾に丸める。 */
    function setSelectionOffsetsIn(root, start, end) {
        var walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, null);
        var range = document.createRange();
        range.selectNodeContents(root);
        range.collapse(false);
        var pos = 0;
        var startSet = false;
        var node;
        while ((node = walker.nextNode())) {
            var len = node.data.length;
            if (!startSet && start <= pos + len) { range.setStart(node, start - pos); startSet = true; }
            if (startSet && end <= pos + len) { range.setEnd(node, end - pos); break; }
            pos += len;
        }
        var sel = window.getSelection();
        sel.removeAllRanges();
        sel.addRange(range);
    }

    /**
     * Cmd+K 直前の focus 先を覚える（BOX / Aa W .* に居る間の再押下では上書きしない）。
     * 選択範囲は contenteditable なら「文字 offset」で持つ — outliner の node は blur / focus のたびに innerHTML を
     * 描き直すため、DOM Range（live）は戻る頃には (node, 0) へ潰れている（切り離されずに残るので検出もできない）。
     */
    function saveSearchFocusOrigin() {
        var bar = document.getElementById('notesSearchBar');
        var active = document.activeElement;
        if (active && bar && bar.contains(active)) return;
        searchFocusOrigin = null;
        if (!active || active === document.body || active === document.documentElement) return;
        var origin = { el: active, range: null, offsets: null, inputSel: null };
        var tag = active.tagName ? String(active.tagName).toUpperCase() : '';
        try {
            if (tag === 'INPUT' || tag === 'TEXTAREA') {
                origin.inputSel = { start: active.selectionStart, end: active.selectionEnd, dir: active.selectionDirection };
            } else {
                var sel = window.getSelection();
                var r = (sel && sel.rangeCount > 0) ? sel.getRangeAt(0) : null;
                if (r && active.contains(r.commonAncestorContainer)) {
                    if (active.isContentEditable) { origin.offsets = selectionOffsetsIn(active, r); }
                    else { origin.range = r.cloneRange(); }
                }
            }
        } catch (e) { /* 選択を持たない input type 等 — focus だけ戻す */ }
        searchFocusOrigin = origin;
    }

    /** D8: Cmd+K の戻り先へ focus（と選択範囲）を戻す。戻せなければ false（呼び出し側が blur する）。 */
    function restoreSearchFocusOrigin() {
        var o = searchFocusOrigin;
        searchFocusOrigin = null;
        if (!o || !o.el || !o.el.isConnected || typeof o.el.focus !== 'function') return false;
        try { o.el.focus({ preventScroll: true }); } catch (e) { return false; }
        if (document.activeElement !== o.el) return false;
        try {
            if (o.inputSel && typeof o.el.setSelectionRange === 'function' && o.inputSel.start !== null) {
                o.el.setSelectionRange(o.inputSel.start, o.inputSel.end, o.inputSel.dir || 'none');
            } else if (o.offsets) {
                setSelectionOffsetsIn(o.el, o.offsets.start, o.offsets.end);
            } else if (o.range && o.range.startContainer.isConnected && o.range.endContainer.isConnected) {
                var sel = window.getSelection();
                sel.removeAllRanges();
                sel.addRange(o.range);
            }
        } catch (e2) { /* 選択の復元は best-effort（focus は戻っている） */ }
        return true;
    }

    /**
     * mac = Cmd+K / 非 mac = Ctrl+K（mac の Ctrl+K・Shift / Alt 付き・IME 変換中は対象外）。
     * 物理キー（code）は e.key が非ラテン文字の配列（ロシア語等）でだけ使う — Dvorak の Cmd+T 等を奪わない。
     */
    function isSearchFocusShortcut(e) {
        if (!e || e.isComposing || e.keyCode === 229) return false;
        if (e.shiftKey || e.altKey) return false;
        if (IS_MAC_PLATFORM ? !(e.metaKey && !e.ctrlKey) : !(e.ctrlKey && !e.metaKey)) return false;
        if (e.key === 'k' || e.key === 'K') return true;
        return e.code === 'KeyK' && !/^[a-zA-Z]$/.test(String(e.key || ''));
    }

    /**
     * window の capture で拾う（init で 1 回だけ登録）: md / outliner の keydown にも、VS Code の chord 転送
     *（「(⌘K) was pressed. Waiting for second key...」）にも届かせない。単体 md / outliner には本ファイルが載らない。
     */
    function onSearchFocusShortcut(e) {
        if (!isSearchFocusShortcut(e)) return;
        var input = document.getElementById('notesSearchInput');
        if (!input) return;
        e.preventDefault();
        e.stopPropagation();
        saveSearchFocusOrigin();
        if (panelEl && panelEl.classList.contains('collapsed')) expandPanel();
        input.focus();
        input.select();
    }

    // ── 初期化 ──

    // ── Panel Resize ──

    function setupPanelResize() {
        resizeHandle = document.getElementById('notesResizeHandle');
        if (!resizeHandle || !panelEl) return;

        resizeHandle.addEventListener('mousedown', function(e) {
            e.preventDefault();
            isResizing = true;
            resizeStartX = e.clientX;
            resizeStartWidth = panelEl.offsetWidth;
            resizeHandle.classList.add('active');
            document.body.style.cursor = 'col-resize';
            document.body.style.userSelect = 'none';
            document.addEventListener('mousemove', onPanelResizeMove);
            document.addEventListener('mouseup', onPanelResizeEnd);
        });
    }

    function onPanelResizeMove(e) {
        if (!isResizing || !panelEl) return;
        var newWidth = resizeStartWidth + (e.clientX - resizeStartX);
        var maxWidth = window.innerWidth * PANEL_MAX_WIDTH_RATIO;

        if (newWidth < PANEL_MIN_WIDTH - 40) {
            panelEl.style.opacity = '0.5';
            return;
        }
        panelEl.style.opacity = '';
        newWidth = Math.max(PANEL_MIN_WIDTH, Math.min(newWidth, maxWidth));
        panelEl.style.width = newWidth + 'px';
    }

    function onPanelResizeEnd() {
        if (!isResizing) return;
        isResizing = false;
        if (resizeHandle) resizeHandle.classList.remove('active');
        document.body.style.cursor = '';
        document.body.style.userSelect = '';
        document.removeEventListener('mousemove', onPanelResizeMove);
        document.removeEventListener('mouseup', onPanelResizeEnd);

        if (!panelEl) return;
        panelEl.style.opacity = '';
        var finalWidth = panelEl.offsetWidth;
        if (finalWidth < PANEL_MIN_WIDTH) {
            panelEl.style.width = '';  // インラインstyleクリア
            bridge.togglePanel(true);
            panelEl.classList.add('collapsed');
        } else {
            lastSavedPanelWidth = finalWidth;
            if (bridge.savePanelWidth) {
                bridge.savePanelWidth(finalWidth);
            }
        }
    }

    /**
     * 閉じたパネルを開く単一の口（main pane の ☰ 再表示ボタン 3 個の delegated click と Cmd+K で共用）。
     * collapsed を外し、最後に保存した幅を戻し、host に開いたことを伝える。
     */
    function expandPanel() {
        if (panelEl) {
            panelEl.classList.remove('collapsed');
            if (lastSavedPanelWidth) {
                panelEl.style.width = lastSavedPanelWidth + 'px';
            }
        }
        bridge.togglePanel(false);
    }

    function init(noteBridge, initialFileList, initialCurrentFile, initialStructure, initialPanelWidth, initialNoteFolderName) {
        bridge = noteBridge;
        fileList = initialFileList || [];
        currentFile = initialCurrentFile || null;
        structure = initialStructure || null;
        noteFolderName = initialNoteFolderName || '';  // FR-NT-01

        listEl = document.getElementById('notesFileList');
        panelEl = document.getElementById('notesFilePanel');

        // FR-TKN-01: ナビの keydown は **listEl 要素ローカル**に 1 本だけ張る（standalone harness は init が
        // 2 回走ることがあるので __navWired で冪等化）。tabindex は notes-body-html 側で静的に付与済み。
        if (listEl && !listEl.__navWired) {
            listEl.__navWired = true;
            listEl.addEventListener('keydown', onNavKeyDown);
        }
        // W11: ツリーの cmd+v。**プロセス内で 1 回だけ**登録する（document の listener は destroy で外れないので、
        // open ごとに張ると「N 回貼られる」= linkedfd の __fvClipboardBound と同じ規律）
        if (!window.__treeClipboardBound) {
            window.__treeClipboardBound = true;
            document.addEventListener('paste', function (e) { onTreeDocumentPaste(e); });
        }
        window.__notesTreeHasFocus = treeHasFocus;

        // FR-TF-16: drag 中 hover 抑止の set/clear 配線（受け側完結ライフサイクル）。
        // capture で拾う: 個別 handler（setupDropTarget 等）が preventDefault/return しても
        // フラグ管理は必ず走る。__hoverSupWired で冪等化（standalone harness は init が 2 回走る）。
        if (panelEl && !panelEl.__hoverSupWired) {
            panelEl.__hoverSupWired = true;
            // set: panel 内に drag が入った/動いた（外部 Files / uri-list / cross-webview MIME / 内部すべて）
            panelEl.addEventListener('dragenter', setDragHoverSuppression, true);
            panelEl.addEventListener('dragover', setDragHoverSuppression, true);
            // clear①: panel の外へ出た（relaxed 判定 — relatedTarget が panel 外 or null。
            // panel 内の要素間移動では clear しない = 抑止が途切れて hover が明滅するのを防ぐ）
            panelEl.addEventListener('dragleave', function(e) {
                var rt = e.relatedTarget;
                if (!rt || !panelEl.contains(rt)) clearDragHoverSuppression();
            });
            // clear②③④: drop / dragend の window capture 安全網（panel 内 drop・内部 drag の
            // dragend・panel 外 drop での終了をすべて拾う。既存の highlight/補助線掃除も束ねる）
            window.addEventListener('drop', clearDragSessionVisuals, true);
            // 2026-09-05 (R18 補・TC-UL-01/02): 外部 payload の drop は dragend が来ないので、drop 完了後に
            // 谷間フォールバック用の lastDropLine を必ず消す（bubble 段 = item / listEl / children の handler が
            // 線の位置を使い終わった後）。残すと次の外部 drag が item を経ずに余白へ落ちたとき古い線の位置へ入る。
            window.addEventListener('drop', function() { lastDropLine = null; }, false);
            window.addEventListener('dragend', clearDragSessionVisuals, true);
        }
        var addBtn = document.getElementById('filePanelAdd');
        var addMdBtn = document.getElementById('filePanelAddMarkdown');
        var addCanvasBtn = document.getElementById('filePanelAddCanvas');   // spec 20261201-1713-canvas D3
        var addFolderBtn = document.getElementById('filePanelAddFolder');
        var collapseBtn = document.getElementById('filePanelCollapse');

        // 初期パネル幅復元
        if (initialPanelWidth) {
            lastSavedPanelWidth = initialPanelWidth;
            if (panelEl && !panelEl.classList.contains('collapsed')) {
                panelEl.style.width = initialPanelWidth + 'px';
            }
        }

        if (addBtn) {
            addBtn.addEventListener('click', function() {
                promptNewFile(null);
            });
        }

        if (addMdBtn) {
            addMdBtn.addEventListener('click', function() {
                promptNewMarkdownFile(null);
            });
        }

        if (addCanvasBtn) {
            addCanvasBtn.addEventListener('click', function() {
                promptNewCanvasFile(null);
            });
        }

        if (addFolderBtn) {
            addFolderBtn.addEventListener('click', function() {
                promptNewFolder(null);
            });
        }

        // FR-FTM-01 (sprint 20260818-183407): +file（ファイル選択ダイアログ → tree 登録）
        var addFileEntityBtn = document.getElementById('filePanelAddFileEntity');
        if (addFileEntityBtn) {
            addFileEntityBtn.addEventListener('click', function() {
                if (bridge.addTreeFilesViaDialog) bridge.addTreeFilesViaDialog();
            });
        }

        // FR-FLV-01: +folder（ローカルフォルダリンク追加 — host showOpenDialog）
        var addFolderLinkBtn = document.getElementById('filePanelAddFolderLink');
        if (addFolderLinkBtn) {
            addFolderLinkBtn.addEventListener('click', function() {
                if (bridge.addFolderLink) bridge.addFolderLink();
            });
        }

        var todayBtn = document.getElementById('filePanelToday');
        if (todayBtn) {
            todayBtn.addEventListener('click', function() {
                if (bridge.openDailyNotes) bridge.openDailyNotes();
            });
        }

        // v0.207.37: お気に入り section ref (Notes タブ直下、空なら hidden)
        favoritesEl = document.getElementById('notesFavoritesList');

        var cleanupCurrentBtn = document.getElementById('filePanelCleanupCurrent');
        if (cleanupCurrentBtn) {
            cleanupCurrentBtn.addEventListener('click', function() {
                if (bridge.cleanupUnusedFilesCurrentNote) bridge.cleanupUnusedFilesCurrentNote();
            });
        }

        var cleanupToolsBtn = document.getElementById('filePanelCleanupTools');
        if (cleanupToolsBtn) {
            cleanupToolsBtn.addEventListener('click', function() {
                if (bridge.cleanupUnusedFilesAllNotes) bridge.cleanupUnusedFilesAllNotes();
            });
        }

        // v0.207.25: Custom Terminology を Amazon Translate に upload
        var updateTermBtn = document.getElementById('filePanelUpdateTranslateTerminology');
        if (updateTermBtn) {
            updateTermBtn.addEventListener('click', function() {
                if (bridge.updateTranslateTerminology) bridge.updateTranslateTerminology();
            });
        }

        if (collapseBtn) {
            collapseBtn.addEventListener('click', function() {
                if (panelEl) {
                    panelEl.style.width = '';  // インラインstyleクリア（CSS classが効くように）
                    panelEl.classList.add('collapsed');
                }
                bridge.togglePanel(true);
            });
        }

        // markdown pane の DOM は updateData で再生成されるため、
        // 個別 button.addEventListener では listener が剥がれる。
        // document に event delegation で張って、再生成後の button も拾う。
        document.addEventListener('click', function(e) {
            var t = e.target;
            if (!t) return;
            var btn = t.closest ? t.closest('.notes-panel-toggle-btn') : null;
            if (!btn) return;
            expandPanel();
        });

        // D4: Cmd+K（非 mac は Ctrl+K）で Notes のどこからでも検索 BOX へ。window の capture に 1 回だけ張る
        //（standalone harness は init が 2 回走る。handler は module 状態を参照するので再登録は不要）
        if (!window.__notesSearchShortcutWired) {
            window.__notesSearchShortcutWired = true;
            window.addEventListener('keydown', onSearchFocusShortcut, true);
        }

        // FR-NT-01/02: note タイトル見出しの初期化 + inline 編集バインド
        titleLabelEl = document.getElementById('notesTitleLabel');
        if (titleLabelEl) {
            titleLabelEl.addEventListener('click', function() { beginNoteTitleEdit(); });
        }
        renderNoteTitle();

        // Listen for file list + structure updates
        if (bridge.onFileListChanged) {
            bridge.onFileListChanged(function(newList, newCurrentFile, newStructure, newNoteFolderName) {
                var u = {
                    list: newList,
                    currentFile: newCurrentFile || (pendingTreeUpdate && pendingTreeUpdate.currentFile) || null,
                    structure: newStructure || (pendingTreeUpdate && pendingTreeUpdate.structure) || null,
                    folderName: typeof newNoteFolderName === 'string' ? newNoteFolderName : (pendingTreeUpdate ? pendingTreeUpdate.folderName : undefined),
                };
                if (treeInputActive()) { pendingTreeUpdate = u; return; }   // 名前を打っている間は待たせる（入力が終わったら描く）
                pendingTreeUpdate = null;
                applyTreeUpdate(u);
            });
        }

        // ルートエリアへのD&D（アイテム間の空白部分）
        // TASK-A2: init が複数回呼ばれる環境 (standalone harness は build 時 + spec で 2 回) で
        // listEl リスナーが二重登録され moveItem が 2 発火するため冪等化 (要素フラグで 1 回だけ。
        // v1.1.0 TASK-07 の task ボタン onclick 化と同族の対処)。
        if (listEl && !listEl.__rootDropWired) {
            listEl.__rootDropWired = true;
            listEl.addEventListener('dragover', function(e) {
                var fromOutliner = isOutNodePageDrag(e);
                var fromMdSubpageR = isMdSubpageDrag(e);
                // FR-TF-05b/06b 信頼性 (§4i(2) 2026-08-10): file 系 MIME も余白 dragover で受理する。
                // これが無いと谷間/余白 drop が非 preventDefault で不発（「補助線だけ出て移動しない」）。
                var fromOutNodeFileR = isOutNodeFileDrag(e);
                var fromMdFileLinkR = isMdFileLinkDrag(e);
                // FR-FLV-20 (W2): フォルダビューのエントリ — 余白 drop（ルート末尾）も受理
                var fromFolderViewR = isFolderViewEntryDrag(e);
                // FR-T01: 外部 files（.md）— 内部 drag / outliner / subpage / file 系が無いときのみ
                // FR-TF-17: Explorer uri-list も同列で受理（files が空のため OR が必須）
                // FR-NDA-02: node 添付 payload も受理（3 面同型）
                var fromNodeAssetsR = isOutNodeAssetsDrag(e);
                var fromExternalR = !dragItemId && !fromOutliner && !fromMdSubpageR && !fromOutNodeFileR && !fromMdFileLinkR && !fromFolderViewR && !fromNodeAssetsR && (isExternalFilesDrag(e) || isVscodeUriListDrag(e));
                if (!dragItemId && !fromOutliner && !fromMdSubpageR && !fromOutNodeFileR && !fromMdFileLinkR && !fromFolderViewR && !fromNodeAssetsR && !fromExternalR) return;
                // 子要素が既にハンドルしている場合はスキップ
                if (e.target !== listEl) return;
                e.preventDefault();
                e.dataTransfer.dropEffect = (fromOutliner || fromMdSubpageR || fromOutNodeFileR || fromMdFileLinkR || fromFolderViewR || fromNodeAssetsR || fromExternalR) ? 'copy' : 'move';
                // 2026-12-13: いちばん上の行より上・最後の行より下の空きは、その場所の線（listEdgeDropLine — 直近の線を引き継がない）
                var edgeLine = listEdgeDropLine(e.clientX, e.clientY);
                if (edgeLine) {
                    showDropLine(edgeLine.el, edgeLine.position);
                    return;
                }
                // TASK-A2: item 間の谷間では直近の drop-line を復元表示 (線と drop 可否を一致させる)。
                // after 線は X 座標の escalation を毎回再評価 (改善1: 谷間でも階層を選べる)。
                // 2026-12-13: outliner の 📄 アイコン（fromOutliner）も同じ（谷間の drop は FR-TF-21 から線の位置 — 旧 `!fromOutliner` は
                // ルート末尾へ落としていた頃の名残。線を出さないと、drop が使う位置と表示が食い違う）
                if (lastDropLine && lastDropLine.refItemId) {
                    restoreDropLineAt(e.clientX);
                }
            });
            listEl.addEventListener('drop', function(e) {
                if (e.target !== listEl) return;
                // spec 20261208-1235（レビュー F4）: 1 つのキャンバスをツリーの中に落とした = ツリーの中の操作（移動・何もしない）。「外した」とは知らせない
                if (dragItemId && dragSourceFileExt === 'canvas' && !isMultiTreeDrag()) { dragExcludedCanvas = 0; }
                // FR-NDA-02: 3 面で同一の優先順位（添付 payload が最優先）
                if (!dragItemId && tryDispatchNodeAssetsDrop(e, function() {
                    // 2026-09-04: 谷間 drop は直近の線の位置へ（線が無ければ末尾）
                    return resolveGapInsert(null, (structure && structure.rootIds ? structure.rootIds.length : 0));
                })) {
                    e.preventDefault();
                    return;
                }
                var outPayload = isOutNodePageDrag(e) ? readOutNodePagePayload(e) : null;
                var mdSubpagePayloadR = !outPayload && isMdSubpageDrag(e) ? readMdSubpagePayload(e) : null;
                // FR-TF-05b/06b 信頼性 (§4i(2)): file 系 MIME の余白 drop → ルート末尾に登録
                var outNodeFilePayloadR = (!outPayload && !mdSubpagePayloadR) && isOutNodeFileDrag(e) ? readOutNodeFilePayload(e) : null;
                var mdFileLinkPayloadR = (!outPayload && !mdSubpagePayloadR && !outNodeFilePayloadR) && isMdFileLinkDrag(e) ? readMdFileLinkPayload(e) : null;
                e.preventDefault();
                var rootIdsF = structure ? structure.rootIds : [];
                // W4: md の複数リンク → 線の位置（無ければ末尾）へ選択順に（bridge 1 回）
                if (!dragItemId && !outPayload && (mdSubpagePayloadR || mdFileLinkPayloadR) &&
                    dispatchMdLinksRegisterBatch(e, function() { return resolveGapInsert(null, rootIdsF.length); })) {
                    return;
                }
                // FR-FLV-20 (W2 受信): フォルダビューのエントリ → ルート末尾に移動登録
                if (!dragItemId && !outPayload && !mdSubpagePayloadR && !outNodeFilePayloadR && !mdFileLinkPayloadR && isFolderViewEntryDrag(e)) {
                    clearAllDragOver();
                    removeDropIndicator();
                    var gFv = resolveGapInsert(null, rootIdsF.length);
                    dispatchFolderViewEntryDrop(readFolderViewEntryPayload(e), gFv.parentId, gFv.index);
                    return;
                }
                if (outNodeFilePayloadR && !dragItemId) {
                    clearAllDragOver();
                    removeDropIndicator();
                    var gOf = resolveGapInsert(null, rootIdsF.length);
                    if (typeof bridge.notesRegisterFileFromOutNode === 'function') {
                        bridge.notesRegisterFileFromOutNode(outNodeFilePayloadR, gOf.parentId, gOf.index);
                    }
                    return;
                }
                if (mdFileLinkPayloadR && !dragItemId) {
                    clearAllDragOver();
                    removeDropIndicator();
                    var gFl = resolveGapInsert(null, rootIdsF.length);
                    if (typeof bridge.notesRegisterFileFromMdLink === 'function') {
                        bridge.notesRegisterFileFromMdLink(mdFileLinkPayloadR, gFl.parentId, gFl.index);
                    }
                    return;
                }
                // FR-T01: 外部 files（.md）→ ルート末尾に登録（内部 drag / outliner / subpage が無いとき）
                if (!dragItemId && !outPayload && !mdSubpagePayloadR && isExternalFilesDrag(e)) {
                    clearAllDragOver();
                    removeDropIndicator();
                    var gEx = resolveGapInsert(null, structure ? structure.rootIds.length : 0);
                    registerExternalDroppedFiles(e, gEx.parentId, gEx.index);
                    return;
                }
                // FR-TF-17: Explorer uri-list → ルート末尾に登録（Files 分岐の後 = Files 優先）
                if (!dragItemId && !outPayload && !mdSubpagePayloadR && isVscodeUriListDrag(e)) {
                    clearAllDragOver();
                    removeDropIndicator();
                    var gUl = resolveGapInsert(null, structure ? structure.rootIds.length : 0);
                    registerVscodeUriDrop(e, gUl.parentId, gUl.index);
                    return;
                }
                if (!dragItemId && !outPayload && !mdSubpagePayloadR) return;
                clearAllDragOver();
                removeDropIndicator();
                var rootIds = structure ? structure.rootIds : [];
                if (outPayload) {
                    var gPg = resolveGapInsert(null, rootIds.length);
                    if (typeof bridge.notesImportOutPageNodeAsMd === 'function') {
                        bridge.notesImportOutPageNodeAsMd(outPayload, gPg.parentId, gPg.index);
                    }
                    return;
                }
                // TASK-19: subpage → ルート末尾へ
                if (mdSubpagePayloadR && !dragItemId) {
                    var gSp = resolveGapInsert(null, rootIds.length);
                    if (typeof bridge.notesRegisterSubpageFromMd === 'function') {
                        bridge.notesRegisterSubpageFromMd(mdSubpagePayloadR, gSp.parentId, gSp.index);
                    }
                    return;
                }
                // TASK-A2: 谷間 drop は「表示中だった線」の位置に挿入する (線と実 drop の一致)。
                if (lastDropLine && lastDropLine.refItemId) {
                    var refEl1 = listEl.querySelector('[data-item-id="' + lastDropLine.refItemId + '"]');
                    if (refEl1 && refEl1.dataset.itemId !== dragItemId) {
                        var parentId1 = refEl1.dataset.parentId || null;
                        var sib1 = getChildIdsOfParent(parentId1);
                        var tIdx1 = sib1.indexOf(refEl1.dataset.itemId);
                        if (tIdx1 === -1) tIdx1 = sib1.length;
                        var idx1 = lastDropLine.position === 'before' ? tIdx1 : tIdx1 + 1;
                        var idx1Raw = idx1;   // FR-MSEL-05: 一括移動へ渡す調整前の位置
                        var curParent1 = findParentIdOf(dragItemId);
                        if (curParent1 === parentId1) {
                            var curIdx1 = sib1.indexOf(dragItemId);
                            if (curIdx1 !== -1 && curIdx1 < idx1) idx1--;
                        }
                        lastDropLine = null;
                        dispatchTreeMove(parentId1, idx1, idx1Raw);
                        return;
                    }
                }
                lastDropLine = null;
                // ルート末尾に追加
                dispatchTreeMove(null, rootIds.length, rootIds.length);
            });
        }

        // Tab navigation
        var tabBtns = panelEl ? panelEl.querySelectorAll('.file-panel-tab') : [];
        for (var ti = 0; ti < tabBtns.length; ti++) {
            (function(btn) {
                btn.addEventListener('click', function() {
                    switchTab(btn.dataset.tab);
                });
            })(tabBtns[ti]);
        }

        // Search
        setupSearch();

        // S3
        setupS3();

        // Panel resize
        setupPanelResize();

        // Initial render
        renderTree();
    }

    // ── S3 Confirm Dialog (confirm() は VSCode webview sandbox で使えない) ──

    function showS3ConfirmDialog(title, message, onConfirm, opts) {
        // opts.confirmLabel = 実行のボタンの文字・opts.danger === false = 危険でない確かめ（主ボタン — spec 20261214-0000-gdrive-sync D6:
        // Drive をやめて S3 にする。Drive のファイルは消さない）
        var o = opts || {};
        var danger = o.danger !== false;
        // 既存ダイアログがあれば削除
        var existing = document.getElementById('s3ConfirmOverlay');
        if (existing) existing.remove();

        var overlay = document.createElement('div');
        overlay.id = 's3ConfirmOverlay';
        // dialog の共通の形（docs/design/modern-2026.md §7.8）: 下は overlay、板は bg-elevated・角 14px・影 4。
        // 実行は危険ボタン（danger-solid の塗り + 白文字）、並びは 副 → 主
        overlay.style.cssText = 'position:fixed;top:0;left:0;right:0;bottom:0;background:var(--fr-color-overlay, rgba(0,0,0,0.5));z-index:9999;display:flex;align-items:center;justify-content:center;';

        var dialog = document.createElement('div');
        dialog.style.cssText = 'background:var(--fr-color-bg-elevated,#fff);color:var(--fr-color-text-primary,inherit);border:1px solid var(--fr-color-border,#ccc);border-radius:var(--fr-radius-xl,14px);padding:20px;max-width:400px;width:90%;box-shadow:var(--fr-shadow-4,0 4px 20px rgba(0,0,0,0.3));';

        var titleEl = document.createElement('div');
        titleEl.style.cssText = 'font-size:14px;font-weight:600;margin-bottom:8px;color:' + (danger ? 'var(--fr-color-danger,#c44)' : 'var(--fr-color-text-primary,inherit)') + ';';
        titleEl.textContent = title;

        var msgEl = document.createElement('div');
        msgEl.style.cssText = 'font-size:13px;margin-bottom:16px;line-height:1.5;color:var(--fr-color-text-secondary,inherit);';
        msgEl.textContent = message;

        var btnRow = document.createElement('div');
        btnRow.style.cssText = 'display:flex;gap:8px;justify-content:flex-end;';

        var cancelBtn = document.createElement('button');
        cancelBtn.textContent = i18n.notesS3Cancel || 'Cancel';
        cancelBtn.style.cssText = 'height:28px;padding:0 14px;border:1px solid var(--fr-color-border-strong,#ccc);border-radius:var(--fr-radius-sm,6px);background:var(--fr-color-bg-elevated,transparent);color:inherit;cursor:pointer;font-size:13px;font-weight:500;font-family:inherit;';
        cancelBtn.addEventListener('click', function() { overlay.remove(); });

        var confirmBtn = document.createElement('button');
        confirmBtn.id = 's3ConfirmOk';
        confirmBtn.textContent = o.confirmLabel || i18n.notesS3Continue || 'Continue';
        confirmBtn.style.cssText = 'height:28px;padding:0 14px;border:none;border-radius:var(--fr-radius-sm,6px);'
            + (danger ? 'background:var(--fr-color-danger-solid,#c44);color:#fff;' : 'background:var(--fr-color-primary,#0A68E6);color:var(--fr-color-primary-fg,#fff);')
            + 'cursor:pointer;font-size:13px;font-weight:500;font-family:inherit;';
        confirmBtn.addEventListener('click', function() { overlay.remove(); onConfirm(); });

        btnRow.appendChild(cancelBtn);
        btnRow.appendChild(confirmBtn);
        dialog.appendChild(titleEl);
        dialog.appendChild(msgEl);
        dialog.appendChild(btnRow);
        overlay.appendChild(dialog);
        document.body.appendChild(overlay);

        // Escキーでキャンセル
        overlay.addEventListener('keydown', function(e) {
            if (e.key === 'Escape') overlay.remove();
        });
        cancelBtn.focus();
    }

    // ── Sync Tab（S3 / Google Drive） ──

    var s3Operating = false;

    // spec 20261214-0000-gdrive-sync D6: note ごとの同期先（S3 / Google Drive）。stored = 保存した同期先の種類（outline.note に Drive のフォルダが
    // あれば 'gdrive' — host の notesGDriveStatus の folder）、view = 出している欄（ラジオ。Drive をつなぐ前でも Drive の欄を見られる — つなぐ・
    // 外すのは host が outline.note に書き、状態が来たら合わせる）。S3 の欄（保存したパス・既定のパス・認証）と Drive の欄（使えるか・ログイン・
    // アカウント・フォルダ）の値。画面に出す文字はすべて textContent（アカウント・フォルダの名前は Google から来る）
    var syncState = {
        stored: 's3',
        view: 's3',
        // 利用者がラジオで欄を選んだ（最初の状態が来ても見ている欄を戻さない）
        viewChosen: false,
        s3: { savedPath: '', defaultPath: '', allowed: false },
        // signInRequested = この panel で「Google でログイン」を押して、host がまだ答えていない（その間に来た状態で「待っている」を外さない）。
        // folderMissing = note の Drive のフォルダが見えない・ゴミ箱の中（「つなぎ直す」を出す）
        gdrive: { known: false, available: false, signedIn: false, account: null, folder: null, signingIn: false, signInRequested: false, folderMissing: false, error: '', message: '', messageOk: false },
        autoStatus: null,
        // spec 20261214-1335-sync-global-defaults D2・D5: host の notesSyncSettings（global = 全体の有効・同期先・自動同期 / note = 同期先・自動同期の
        // 上書きと実効の値・全体の同期先とそれが使えないわけ・全体の同期先の決まりの中か）。まだ来ていなければ null
        settings: null,
    };

    /** 文の {key} を埋める（$ を含む値でも崩れないように関数で置く） */
    function syncFill(template, key, value) {
        return String(template).split('{' + key + '}').join(String(value));
    }

    // spec 20261211-1506-s3-auto-sync D6: 自動同期の状態（host の notesS3AutoSyncStatus — あと N 秒・同期中・HH:MM に同期・失敗・消すかどうかの
    // 確かめが要る・最初の同期はボタンで）を
    // 同期ボタンのすぐ下に出す。文字を書き換えるだけで focus は取らない（L-20261202-key-routing-across-panes）。オフ・S3 の場所が無い
    // （off）・まだ何も無い（idle）ときは何も出さない。あと N 秒は host が送った残りの時間から、この画面で 1 秒ごとに数える。
    // spec 20261214-0000-gdrive-sync D6: 状態は保存した同期先のもの — 文は同期先の種類で（Drive の note は「Google Drive 同期」）、ほかの欄を
    // 見ている間（Drive をつなぐ前に Drive の欄を見ている・S3 の欄を見ている）は出さない
    var s3AutoSyncTimer = null;
    function s3AutoSyncTime(at) {
        var d = new Date(Number(at) || Date.now());
        var two = function(n) { return (n < 10 ? '0' : '') + n; };
        return two(d.getHours()) + ':' + two(d.getMinutes());
    }
    function renderS3AutoSyncStatus(st) {
        if (s3AutoSyncTimer) { clearInterval(s3AutoSyncTimer); s3AutoSyncTimer = null; }
        var el = document.getElementById('s3AutoSyncStatus');
        if (!el) return;
        var state = st && st.state;
        var drive = syncState.stored === 'gdrive';
        el.classList.remove('failed');
        el.classList.remove('attention');
        el.removeAttribute('title');
        el.dataset.state = state || 'off';
        if (state === 'pending') {
            var deadline = Number(st.deadline) || Date.now();
            var tick = function() {
                var sec = Math.max(0, Math.ceil((deadline - Date.now()) / 1000));
                el.textContent = (i18n.notesS3AutoSyncPending || 'Auto sync in {seconds} s').replace('{seconds}', String(sec));
                if (sec <= 0 && s3AutoSyncTimer) { clearInterval(s3AutoSyncTimer); s3AutoSyncTimer = null; }
            };
            tick();
            s3AutoSyncTimer = setInterval(tick, 1000);
        } else if (state === 'syncing') {
            el.textContent = i18n.notesS3AutoSyncSyncing || 'Syncing…';
        } else if (state === 'synced') {
            el.textContent = (i18n.notesS3AutoSyncSynced || 'Synced at {time}').replace('{time}', s3AutoSyncTime(st.at));
            // 閉じている間の同期（起動したとき）で知らせたこと（両方残した・消せなかった — 2026-12-14 のレビュー。中身は title）
            if (st.detail) {
                el.title = String(st.detail);
                el.classList.add('attention');
            }
        } else if (state === 'failed') {
            el.textContent = i18n.notesS3AutoSyncFailed || 'Sync failed';
            el.title = String(st.reason || '');
            el.classList.add('failed');
        } else if (state === 'held') {
            // 2026-12-11 のレビュー: D5 で消さずに止めたもの — 消すかどうかを同期のボタンで決めるまで（中身は title）
            el.textContent = drive ? (i18n.notesGDriveAutoSyncHeld || 'Deletes held — press Google Drive Sync to decide')
                : (i18n.notesS3AutoSyncHeld || 'Deletes held — press S3 Sync to decide');
            el.title = String(st.reason || '');
            el.classList.add('attention');
        } else if (state === 'needs-manual') {
            // 同期の基準がまだ無い — 自動同期は最初の同期（ボタン）のあとから（中身は title）
            el.textContent = drive ? (i18n.notesGDriveAutoSyncNeedsFirstSync || 'Press Google Drive Sync once to start auto sync')
                : (i18n.notesS3AutoSyncNeedsFirstSync || 'Press S3 Sync once to start auto sync');
            el.title = String(st.reason || '');
            el.classList.add('attention');
        } else {
            el.textContent = '';
        }
        el.hidden = !el.textContent || syncState.view !== syncState.stored;
    }
    window.addEventListener('message', function(e) {
        var d = e.data;
        if (!d) return;
        if (d.type === 'notesSyncSettings') {
            onSyncSettings(d);
        } else if (d.type === 'notesS3AutoSyncStatus') {
            // あと N 秒は受け取った時から数える（欄を切り替えて出し直しても数え直さない）
            var st = {};
            for (var k in d) { if (Object.prototype.hasOwnProperty.call(d, k)) st[k] = d[k]; }
            if (st.state === 'pending') { st.deadline = Date.now() + Math.max(0, Number(st.remainingMs) || 0); }
            syncState.autoStatus = st;
            renderS3AutoSyncStatus(st);
        } else if (d.type === 'notesGDriveStatus') {
            onGDriveStatus(d);
        } else if (d.type === 'notesS3UseBucketPath') {
            // D7: 同じ名前のノートが S3 にあり「別のノート」を選んだ — 入力欄をそのパスに（保存はしない — 「保存」で決める: ADR-0017）
            var input = document.getElementById('s3BucketPathInput');
            if (input && typeof d.bucketPath === 'string') { input.value = d.bucketPath; }
            updateS3PathHint();
        }
    });

    /** S3 のパスの比べる形（s3:// と末尾の / を外す — host の normalizeS3BucketPath と同じ） */
    function normalizeS3Path(p) {
        return String(p || '').trim().replace(/^s3:\/\//, '').replace(/\/+$/, '');
    }

    /** 入力欄のパスが保存したものと違えば「未保存」を出す（既定の同期先・別のノートの名前 — 自動同期とほかの端末は保存したパスを使う） */
    function updateS3PathHint() {
        var hint = document.getElementById('s3PathHint');
        var input = document.getElementById('s3BucketPathInput');
        if (!hint || !input) return;
        var v = normalizeS3Path(input.value);
        var show = !!v && v !== normalizeS3Path(syncState.s3.savedPath);
        hint.textContent = show ? (i18n.notesS3PathNotSaved || 'Not saved — Save makes it this note’s sync location (auto sync and other computers use the saved path)') : '';
        hint.hidden = !show;
    }

    /** ボタンを押せるか（S3 = 認証の確かめ済み・パスあり / Drive = 使える・ログイン済み — Remote / Local Delete はフォルダがあるときだけ） */
    function updateSyncButtons() {
        var syncBtn = document.getElementById('s3BtnSync');
        var remoteDeleteBtn = document.getElementById('s3BtnRemoteDeleteUpload');
        var localDeleteBtn = document.getElementById('s3BtnLocalDeleteDownload');
        var signOutBtn = document.getElementById('gdriveSignOut');
        var on, both;
        if (syncState.view === 'gdrive') {
            var g = syncState.gdrive;
            on = !s3Operating && g.available && g.signedIn && !g.signingIn;
            both = on && !!g.folder;
        } else {
            var input = document.getElementById('s3BucketPathInput');
            var hasBucket = !!input && input.value.trim().length > 0;
            on = !s3Operating && syncState.s3.allowed && hasBucket;
            both = on;
        }
        if (syncBtn) syncBtn.disabled = !on;
        if (remoteDeleteBtn) remoteDeleteBtn.disabled = !both;
        if (localDeleteBtn) localDeleteBtn.disabled = !both;
        if (signOutBtn) signOutBtn.disabled = s3Operating;
        var relinkBtn = document.getElementById('gdriveRelink');
        if (relinkBtn) relinkBtn.disabled = s3Operating;
        // spec 20261214-1335-sync-global-defaults D5: 全体の同期先に合わせるも、同期の間は押せない
        var adoptBtn = document.getElementById('syncAdoptGlobal');
        if (adoptBtn) adoptBtn.disabled = s3Operating;
    }

    /** Google Drive の欄（ログイン・アカウント・note の Drive のフォルダ・失敗の文） */
    function renderGDrive() {
        var g = syncState.gdrive;
        var accountEl = document.getElementById('gdriveAccount');
        var signIn = document.getElementById('gdriveSignIn');
        var signOut = document.getElementById('gdriveSignOut');
        var openSettings = document.getElementById('gdriveOpenSettings');
        var folderEl = document.getElementById('gdriveFolder');
        var statusEl = document.getElementById('gdriveStatus');
        var relink = document.getElementById('gdriveRelink');
        if (!accountEl || !signIn || !signOut || !openSettings || !folderEl || !statusEl) return;
        signIn.disabled = false;
        if (relink) {
            // note の Drive のフォルダが見えない・ゴミ箱の中のときだけ（使える・ログインしている — host が確かめて作り直す・同じ名前なら聞く）
            relink.hidden = !(g.known && g.available && g.signedIn && !g.signingIn && g.folder && g.folderMissing);
            relink.disabled = s3Operating;
        }
        if (!g.known) {
            accountEl.textContent = '';
            signIn.hidden = true;
            signOut.hidden = true;
            openSettings.hidden = true;
        } else if (!g.available) {
            // この版にクライアントが入っていない — 自分のクライアントを設定に入れると使える
            accountEl.textContent = i18n.notesGDriveNotAvailable || 'Google Drive sync is not available in this build. To use it, set your own Google OAuth client in Settings.';
            signIn.hidden = true;
            signOut.hidden = true;
            openSettings.hidden = false;
        } else if (g.signingIn) {
            accountEl.textContent = i18n.notesGDriveSigningIn || 'Finish signing in in your browser…';
            signIn.hidden = false;
            signIn.disabled = true;
            signOut.hidden = true;
            openSettings.hidden = true;
        } else if (g.signedIn) {
            var who = (g.account && (g.account.email || g.account.name)) || '';
            accountEl.textContent = who ? syncFill(i18n.notesGDriveSignedInAs || 'Signed in as {account}', 'account', who)
                : (i18n.notesGDriveSignedIn || 'Signed in to Google Drive');
            signIn.hidden = true;
            signOut.hidden = false;
            openSettings.hidden = true;
        } else {
            accountEl.textContent = i18n.notesGDriveNotSignedIn || 'Not signed in to Google Drive';
            signIn.hidden = false;
            signOut.hidden = true;
            openSettings.hidden = true;
        }
        var name = g.folder ? String(g.folder.name || '') : String(noteFolderName || '');
        folderEl.textContent = g.folder
            ? syncFill(i18n.notesGDriveFolderPath || 'My Drive › Fractal › {name}', 'name', name)
            : syncFill(i18n.notesGDriveFolderNone || 'Not synced yet — Google Drive Sync creates My Drive › Fractal › {name}', 'name', name);
        folderEl.classList.toggle('none', !g.folder);
        var text = g.error || g.message || '';
        statusEl.textContent = text;
        statusEl.className = 's3-status' + (g.error ? ' error' : (text && g.messageOk ? ' ok' : (text ? ' error' : '')));
    }

    // ── spec 20261214-1335-sync-global-defaults D1・D2・D5: このノートの自動同期の上書きと実効の値・全体の同期先（2026-12-14 の改め: 全体 = その
    //    ノートの Fractal — 文に Fractal の名前を出す。全体の切り替えは置かない — Fractal の設定の画面） ──

    /** 同期先の画面の文（S3 = s3://…/・Drive = マイドライブ › Fractal › <名前> — host の { kind, uri / name }） */
    function syncLocationText(loc) {
        if (!loc || typeof loc !== 'object') return '';
        if (loc.kind === 'gdrive') return syncFill(i18n.notesGDriveFolderPath || 'My Drive › Fractal › {name}', 'name', String(loc.name || ''));
        return String(loc.uri || '');
    }

    /**
     * 保存した同期先の種類（Drive のフォルダがあれば Drive・無ければ S3）。同期先がまだ無く、全体が有効で全体の同期先があれば、その種類（D1 —
     * その欄を出す: 最初の同期はその同期先で）
     */
    function computeStoredSync() {
        if (syncState.gdrive.folder) return 'gdrive';
        var st = syncState.settings;
        if (st && !st.note.hasLocation && !syncState.s3.savedPath && st.global.enabled && st.global.target) {
            return st.global.target === 'gdrive' ? 'gdrive' : 's3';
        }
        return 's3';
    }

    /** pill の 2 択・3 択（role="radio"）の選んだほう */
    function setSyncRadio(ids, checkedId) {
        for (var i = 0; i < ids.length; i++) {
            var b = document.getElementById(ids[i]);
            if (b) b.setAttribute('aria-checked', ids[i] === checkedId ? 'true' : 'false');
        }
    }

    /** このノートの欄の付け足し（全体の同期先で同期する・全体の同期先に合わせる・自動同期の上書きと実効の値） */
    function renderSyncNoteDefaults() {
        var st = syncState.settings;
        var hint = document.getElementById('syncNoteGlobalHint');
        var adopt = document.getElementById('syncAdoptGlobal');
        var effective = document.getElementById('syncNoteAutoEffective');
        var g = st ? st.global : null;
        var n = st ? st.note : null;
        var fractal = g && g.fractal ? g.fractal : '';
        var text = '';
        var showAdopt = false;
        if (g && n && g.enabled && g.target) {
            if (n.globalProblem && (!n.hasLocation || !n.matchesGlobal)) {
                // その Fractal の同期先が使えない（バケット未設定・Drive にログインしていない）— 同期しない・わけを出す（D1）
                text = syncFill(syncFill(i18n.notesSyncGlobalUnavailable || 'The sync location of Fractal “{fractal}” cannot be used now: {reason}', 'reason', String(n.globalProblem)), 'fractal', fractal);
            } else if (!n.hasLocation) {
                text = syncFill(syncFill(i18n.notesSyncUsesGlobal || 'This note has no sync location yet. It syncs with the sync location of Fractal “{fractal}”: {location}', 'location', syncLocationText(n.globalLocation)), 'fractal', fractal);
            } else if (!n.matchesGlobal) {
                showAdopt = true;
            }
        }
        if (hint) {
            hint.textContent = text;
            hint.hidden = !text;
            hint.classList.toggle('attention', !!(n && n.globalProblem && text));
        }
        if (adopt) { adopt.hidden = !showAdopt; adopt.disabled = s3Operating; }
        var override = n && (n.autoOverride === 'on' || n.autoOverride === 'off') ? n.autoOverride : 'inherit';
        setSyncRadio(['syncNoteAutoInherit', 'syncNoteAutoOn', 'syncNoteAutoOff'],
            override === 'on' ? 'syncNoteAutoOn' : override === 'off' ? 'syncNoteAutoOff' : 'syncNoteAutoInherit');
        if (effective) {
            var et = '';
            if (n) {
                if (n.autoSource === 'note') {
                    et = n.autoEffective ? (i18n.notesSyncAutoEffectiveOnNote || 'Now on (this note, on this computer)') : (i18n.notesSyncAutoEffectiveOffNote || 'Now off (this note, on this computer)');
                } else if (n.autoSource === 'global') {
                    // どの Fractal の設定から来たか
                    et = syncFill(n.autoEffective ? (i18n.notesSyncAutoEffectiveOnGlobal || 'Now on (Fractal “{fractal}”)') : (i18n.notesSyncAutoEffectiveOffGlobal || 'Now off (Fractal “{fractal}”)'), 'fractal', fractal);
                } else {
                    // その Fractal は同期しない設定・どの Fractal にも入っていない
                    et = fractal ? syncFill(i18n.notesSyncAutoEffectiveOffFractalOff || 'Now off (Fractal “{fractal}” does not sync)', 'fractal', fractal)
                        : (i18n.notesSyncAutoEffectiveOffNoFractal || 'Now off (this note is not in a Fractal)');
                }
            }
            effective.textContent = et;
            effective.hidden = !et;
        }
        // 実効の自動同期がオンでも、このノートでまだ動かないわけ（同期先が無い・この PC でまだ同期していない — 2026-12-14 のレビュー）
        var blocked = document.getElementById('syncNoteAutoBlocked');
        if (blocked) {
            var why = n && n.autoEffective && st.autoBlocked === 'noLocation' ? (i18n.notesSyncAutoNoLocation || 'this note has no sync location yet — sync it once with the sync button.')
                : n && n.autoEffective && st.autoBlocked === 'needsFirstSync' ? (i18n.notesSyncAutoNeedsFirstSync || 'this note has not been synced on this computer yet — sync it once with the sync button.')
                : '';
            blocked.textContent = why ? syncFill(i18n.notesSyncAutoNotRunning || 'Not running yet: {reason}', 'reason', why) : '';
            blocked.hidden = !why;
        }
    }

    /** host の同期の欄の状態（notesSyncSettings）。最初の状態・保存した同期先の種類が変わったら、その欄を出す（選んだ欄はそのまま） */
    function onSyncSettings(d) {
        var first = !syncState.settings;
        var g = d.global && typeof d.global === 'object' ? d.global : {};
        var n = d.note && typeof d.note === 'object' ? d.note : {};
        syncState.settings = {
            global: {
                enabled: !!g.enabled,
                target: g.target === 'gdrive' || g.target === 's3' ? g.target : null,
                autoSync: !!g.autoSync,
                // どの Fractal の設定か（名前 — 無ければ Fractal に入っていない）
                fractal: typeof g.fractal === 'string' ? g.fractal : '',
            },
            note: {
                hasLocation: !!n.hasLocation,
                location: n.location && typeof n.location === 'object' ? n.location : null,
                matchesGlobal: !!n.matchesGlobal,
                autoOverride: n.autoOverride === 'on' || n.autoOverride === 'off' ? n.autoOverride : 'inherit',
                autoEffective: !!n.autoEffective,
                autoSource: n.autoSource === 'note' || n.autoSource === 'global' ? n.autoSource : 'off',
                globalLocation: n.globalLocation && typeof n.globalLocation === 'object' ? n.globalLocation : null,
                globalProblem: typeof n.globalProblem === 'string' ? n.globalProblem : '',
            },
            autoBlocked: d.autoBlocked === 'noLocation' || d.autoBlocked === 'needsFirstSync' ? d.autoBlocked : null,
        };
        var prevStored = syncState.stored;
        syncState.stored = computeStoredSync();
        if (!syncState.viewChosen && (first || prevStored !== syncState.stored)) { syncState.view = syncState.stored; }
        renderSync();
    }

    /** 同期の欄を出し直す（ラジオ・欄・ボタンの文字と押せるか・自動同期の状態・このノートの自動同期と全体の同期先） */
    function renderSync() {
        renderSyncNoteDefaults();
        var view = syncState.view;
        var s3Btn = document.getElementById('syncTargetS3');
        var gdBtn = document.getElementById('syncTargetGDrive');
        if (s3Btn) s3Btn.setAttribute('aria-checked', view === 's3' ? 'true' : 'false');
        if (gdBtn) gdBtn.setAttribute('aria-checked', view === 'gdrive' ? 'true' : 'false');
        var paneS3 = document.getElementById('syncPaneS3');
        var paneGD = document.getElementById('syncPaneGDrive');
        if (paneS3) paneS3.hidden = view !== 's3';
        if (paneGD) paneGD.hidden = view !== 'gdrive';
        var syncBtn = document.getElementById('s3BtnSync');
        if (syncBtn) syncBtn.textContent = view === 'gdrive' ? (i18n.notesGDriveSync || 'Google Drive Sync') : (i18n.notesS3Sync || 'Sync (Backup)');
        renderGDrive();
        updateSyncButtons();
        renderS3AutoSyncStatus(syncState.autoStatus);
    }

    /**
     * host の Google Drive の状態（notesGDriveStatus）。保存した同期先は Drive のフォルダがあれば Drive。最初の状態・フォルダをつないだ・外した
     * ときは、その同期先の欄を出す（それ以外 — ログイン・ログアウト — では見ている欄を変えない）
     */
    function onGDriveStatus(d) {
        var g = syncState.gdrive;
        var hadFolder = !!g.folder;
        var first = !g.known;
        g.known = true;
        g.available = !!d.available;
        g.signedIn = !!d.signedIn;
        g.account = d.account && typeof d.account === 'object' ? { email: d.account.email ? String(d.account.email) : '', name: d.account.name ? String(d.account.name) : '' } : null;
        var prevFolderId = hadFolder ? g.folder.id : '';
        g.folder = d.folder && typeof d.folder === 'object' && d.folder.id ? { id: String(d.folder.id), name: String(d.folder.name || '') } : null;
        // ログインを待っている: host の状態（どのパネルから始めたものでも）。押したあと host が答えるまでは、その前に出た状態が来ても外さない
        // （2026-12-14 のレビュー: 前はどの状態でも外し、待っている間に「Google でログイン」がまた押せた）
        if (d.signingIn || d.signInFinished || d.signedIn) { g.signInRequested = false; }
        g.signingIn = !!d.signingIn || g.signInRequested;
        // フォルダが見えない（つなぎ直す）は、その失敗の状態が来たときだけ。ほかの状態ではそのまま（フォルダが変わったら外す）
        if (d.folderMissing) { g.folderMissing = true; } else if (!g.folder || g.folder.id !== prevFolderId) { g.folderMissing = false; }
        g.error = typeof d.error === 'string' ? d.error : '';
        // 保存した同期先（同期先がまだ無く全体が有効なら全体の同期先の種類 — spec 20261214-1335-sync-global-defaults D1）
        syncState.stored = computeStoredSync();
        if ((first && !syncState.viewChosen) || hadFolder !== !!g.folder) { syncState.view = syncState.stored; }
        renderSync();
    }

    function setupS3() {
        var bucketInput = document.getElementById('s3BucketPathInput');
        var savePathBtn = document.getElementById('s3SavePath');
        var statusEl = document.getElementById('s3CredentialStatus');
        var syncBtn = document.getElementById('s3BtnSync');
        var remoteDeleteBtn = document.getElementById('s3BtnRemoteDeleteUpload');
        var localDeleteBtn = document.getElementById('s3BtnLocalDeleteDownload');
        var progressEl = document.getElementById('s3Progress');
        var progressMsg = document.getElementById('s3ProgressMessage');
        var progressDetail = document.getElementById('s3ProgressDetail');

        if (!bucketInput || !bridge) return;
        // init が 2 回呼ばれても（テストのハーネス）押したときの処理・進捗の受け口を 2 重に張らない（ボタンの処理は今の bridge を使う）
        if (bucketInput.dataset.syncWired === '1') {
            renderSync();
            return;
        }
        bucketInput.dataset.syncWired = '1';

        /** S3 の欄のボタン（認証の確かめの前は押せない — 前のまま: 状態が来たら認証で、入力・保存したら押せる） */
        function setS3ButtonsEnabled(enabled) {
            syncState.s3.allowed = !!enabled;
            updateSyncButtons();
        }

        function startOperation(message) {
            s3Operating = true;
            syncState.gdrive.message = '';
            updateSyncButtons();
            renderGDrive();
            if (progressEl) progressEl.style.display = '';
            if (progressMsg) progressMsg.textContent = message;
            if (progressDetail) progressDetail.textContent = '';
        }

        // 同期先の選択（S3 / Google Drive — D6）
        var targetS3 = document.getElementById('syncTargetS3');
        var targetGDrive = document.getElementById('syncTargetGDrive');
        if (targetS3) {
            targetS3.addEventListener('click', function() {
                if (syncState.view === 's3' || s3Operating) return;
                if (syncState.stored === 'gdrive') {
                    // Drive とつないだ note を S3 に戻す（Drive のファイルは消さない — host が outline.note の googleDriveFolder を外す）
                    var folderName = syncState.gdrive.folder ? syncState.gdrive.folder.name : '';
                    showS3ConfirmDialog(
                        i18n.notesGDriveSwitchToS3 || 'Sync with S3 instead',
                        syncFill(i18n.notesGDriveSwitchToS3Confirm || 'This note stops syncing with Google Drive (My Drive › Fractal › {name}). The files in Google Drive are not deleted.', 'name', folderName),
                        function() { if (bridge.gdriveUnlink) bridge.gdriveUnlink(); },
                        { confirmLabel: i18n.notesGDriveSwitch || 'Switch to S3', danger: false }
                    );
                    return;
                }
                syncState.view = 's3';
                syncState.viewChosen = true;
                renderSync();
            });
        }
        if (targetGDrive) {
            targetGDrive.addEventListener('click', function() {
                if (syncState.view === 'gdrive' || s3Operating) return;
                syncState.view = 'gdrive';
                syncState.viewChosen = true;
                renderSync();
                if (bridge.gdriveGetStatus) bridge.gdriveGetStatus();
            });
        }

        // spec 20261214-1335-sync-global-defaults D2: このノートの自動同期（全体に従う / オン / オフ — この PC だけ。実効の値は host が返す）
        var noteAutoIds = { syncNoteAutoInherit: 'inherit', syncNoteAutoOn: 'on', syncNoteAutoOff: 'off' };
        Object.keys(noteAutoIds).forEach(function(id) {
            var b = document.getElementById(id);
            if (!b) return;
            b.addEventListener('click', function() {
                var st = syncState.settings;
                if (!st || st.note.autoOverride === noteAutoIds[id]) return;
                st.note.autoOverride = noteAutoIds[id];
                renderSync();
                if (bridge.syncSetAutoOverride) bridge.syncSetAutoOverride(noteAutoIds[id]);
            });
        });
        // D1・D5: 全体の同期先に合わせる（このノートの明示の操作 — 確かめてから。最初の同期と同じ道: 同じ名前の確かめ・基準。前の同期先は消さない）
        var adoptBtn = document.getElementById('syncAdoptGlobal');
        if (adoptBtn) {
            adoptBtn.addEventListener('click', function() {
                var st = syncState.settings;
                if (s3Operating || !st || !st.note.hasLocation || st.note.matchesGlobal) return;
                var where = syncLocationText(st.note.globalLocation);
                var current = syncLocationText(st.note.location);
                showS3ConfirmDialog(
                    i18n.notesSyncAdoptGlobal || 'Use the Default Sync Location',
                    syncFill(syncFill(i18n.notesSyncAdoptGlobalConfirm || 'This note will sync with {location} instead of {current}. Nothing at {current} is deleted. If a note with this name is already there, Fractal asks first.', 'location', where), 'current', current),
                    function() {
                        startOperation('Starting sync...');
                        if (bridge.syncAdoptGlobal) bridge.syncAdoptGlobal();
                    },
                    { confirmLabel: i18n.notesSyncAdopt || 'Switch', danger: false }
                );
            });
        }

        // Google Drive: ログイン（ブラウザで Google の画面 — host が 127.0.0.1 の受け口で待つ）・ログアウト（Google に取り消しを送る）・設定
        var signInBtn = document.getElementById('gdriveSignIn');
        var signOutBtn = document.getElementById('gdriveSignOut');
        var openSettingsBtn = document.getElementById('gdriveOpenSettings');
        if (signInBtn) {
            signInBtn.addEventListener('click', function() {
                if (syncState.gdrive.signingIn) return;
                syncState.gdrive.signingIn = true;
                syncState.gdrive.signInRequested = true;
                syncState.gdrive.error = '';
                renderSync();
                if (bridge.gdriveSignIn) bridge.gdriveSignIn();
            });
        }
        // Drive のフォルダが見えない・ゴミ箱の中 — つなぎ直す（host が確かめて、見えなければ外して同期をはじめ直す — 進捗は同期と同じ）
        var relinkBtn = document.getElementById('gdriveRelink');
        if (relinkBtn) {
            relinkBtn.addEventListener('click', function() {
                if (s3Operating || !syncState.gdrive.folderMissing) return;
                startOperation('Starting sync...');
                if (bridge.gdriveRelink) bridge.gdriveRelink();
            });
        }
        if (signOutBtn) {
            signOutBtn.addEventListener('click', function() {
                if (s3Operating) return;
                if (bridge.gdriveSignOut) bridge.gdriveSignOut();
            });
        }
        if (openSettingsBtn) {
            openSettingsBtn.addEventListener('click', function() {
                if (bridge.openSyncSettings) bridge.openSyncSettings('gdrive');
            });
        }

        // Save bucket path
        if (savePathBtn) {
            savePathBtn.addEventListener('click', function() {
                var val = bucketInput.value.trim();
                if (val && bridge.s3SaveBucketPath) {
                    bridge.s3SaveBucketPath(val);
                    syncState.s3.savedPath = val;
                    updateS3PathHint();
                    // spec 20261214-1335-sync-global-defaults D5: 同期先ができた — 「全体の同期先で同期します」・「全体の同期先に合わせる」を出し直す
                    if (bridge.syncGetSettings) bridge.syncGetSettings();
                    if (statusEl) {
                        statusEl.textContent = 'Bucket path saved.';
                        statusEl.className = 's3-status ok';
                    }
                    setS3ButtonsEnabled(true);
                }
            });
        }

        // Enable/disable buttons on input change
        bucketInput.addEventListener('input', function() {
            updateS3PathHint();
            if (!s3Operating) setS3ButtonsEnabled(true);
        });

        // Sync button（S3 = 入力欄のパス / Drive = note の Drive のフォルダ — まだ無ければ Fractal/<ノート> を作って同期をはじめる）
        if (syncBtn) {
            syncBtn.addEventListener('click', function() {
                if (s3Operating) return;
                if (syncState.view === 'gdrive') {
                    var g = syncState.gdrive;
                    if (!g.available || !g.signedIn) return;
                    startOperation('Starting sync...');
                    if (g.folder) { if (bridge.gdriveSync) bridge.gdriveSync(); }
                    else if (bridge.gdriveStart) { bridge.gdriveStart(); }
                    return;
                }
                var bp = bucketInput.value.trim();
                if (!bp) return;
                startOperation('Starting sync...');
                if (bridge.s3Sync) bridge.s3Sync(bp);
            });
        }

        // Remote Delete & Upload button
        if (remoteDeleteBtn) {
            remoteDeleteBtn.addEventListener('click', function() {
                if (s3Operating) return;
                if (syncState.view === 'gdrive') {
                    var folder = syncState.gdrive.folder;
                    if (!folder) return;
                    showS3ConfirmDialog(
                        i18n.notesS3RemoteDeleteUpload || 'Remote Delete & Upload',
                        syncFill(i18n.notesGDriveRemoteDeleteUploadConfirm || 'This DELETES all files in My Drive › Fractal › {name} (they go to the Google Drive trash) and then uploads the files on this computer. On other computers, the next sync moves files that exist only there to the trash.', 'name', folder.name),
                        function() {
                            startOperation('Starting remote delete & upload...');
                            if (bridge.gdriveRemoteDeleteAndUpload) bridge.gdriveRemoteDeleteAndUpload();
                        }
                    );
                    return;
                }
                var bp = bucketInput.value.trim();
                if (!bp) return;
                // spec 20261207-1238-s3-sync-merge: ほかのコンピューターの次の同期では、そのコンピューターにしか無いファイルがゴミ箱へ移る
                showS3ConfirmDialog(
                    i18n.notesS3RemoteDeleteUpload || 'Remote Delete & Upload',
                    (i18n.notesS3RemoteDeleteUploadConfirm || 'This DELETES all data in s3://{path} and then uploads the files on this computer. On other computers, the next sync moves files that exist only there to the trash.').replace('{path}', function() { return bp; }),
                    function() {
                        startOperation('Starting remote delete & upload...');
                        if (bridge.s3RemoteDeleteAndUpload) bridge.s3RemoteDeleteAndUpload(bp);
                    }
                );
            });
        }

        // Local Delete & Download button
        if (localDeleteBtn) {
            localDeleteBtn.addEventListener('click', function() {
                if (s3Operating) return;
                if (syncState.view === 'gdrive') {
                    var folder = syncState.gdrive.folder;
                    if (!folder) return;
                    showS3ConfirmDialog(
                        i18n.notesS3LocalDeleteDownload || 'Local Delete & Download',
                        syncFill(i18n.notesGDriveLocalDeleteDownloadConfirm || 'This DELETES all files of this note on this computer and then downloads My Drive › Fractal › {name}.', 'name', folder.name),
                        function() {
                            startOperation('Starting local delete & download...');
                            if (bridge.gdriveLocalDeleteAndDownload) bridge.gdriveLocalDeleteAndDownload();
                        }
                    );
                    return;
                }
                var bp = bucketInput.value.trim();
                if (!bp) return;
                showS3ConfirmDialog(
                    i18n.notesS3LocalDeleteDownload || 'Local Delete & Download',
                    (i18n.notesS3LocalDeleteDownloadConfirm || 'This DELETES all files of this note on this computer and then downloads s3://{path}.').replace('{path}', function() { return bp; }),
                    function() {
                        startOperation('Starting local delete & download...');
                        if (bridge.s3LocalDeleteAndDownload) bridge.s3LocalDeleteAndDownload(bp);
                    }
                );
            });
        }

        // 「S3 / Google Drive にあるノートを開く…」は Tools タブから外した（2026-12-14 の決定 — Fractal の道具: Notes の一覧の見出し・コマンド・
        // デスクトップ版の File のメニュー）

        // Progress listener（同期先に共通 — 終わり・失敗・取り消しで押せるように戻す）
        if (bridge.onS3Progress) {
            bridge.onS3Progress(function(data) {
                if (progressMsg) progressMsg.textContent = data.message || '';
                if (progressDetail) progressDetail.textContent = data.currentFile || '';
                if (data.phase === 'complete' || data.phase === 'error' || data.phase === 'cancelled') {
                    s3Operating = false;
                    updateSyncButtons();
                    var ok = data.phase === 'complete';
                    // 同期できた — Drive のフォルダはまた見える（「つなぎ直す」を外す）
                    if (ok && syncState.view === 'gdrive') syncState.gdrive.folderMissing = false;
                    if (data.phase === 'cancelled') {
                        // 取り消した（保存していない文書の確かめ・同じ名前のノートの確かめで閉じた）— 前は押せないまま残っていた
                        if (progressEl) progressEl.style.display = 'none';
                    } else if (syncState.view === 'gdrive') {
                        syncState.gdrive.message = data.message || '';
                        syncState.gdrive.messageOk = ok;
                        renderGDrive();
                    } else if (statusEl) {
                        statusEl.textContent = data.message;
                        statusEl.className = ok ? 's3-status ok' : 's3-status error';
                    }
                    if (ok) {
                        // 進捗を3秒後に隠す
                        setTimeout(function() {
                            if (progressEl && !s3Operating) progressEl.style.display = 'none';
                        }, 3000);
                    }
                }
            });
        }

        // Status listener (receives bucket path and credential info)
        if (bridge.onS3Status) {
            bridge.onS3Status(function(data) {
                // 保存したパス（そのまま — D7: 今のパスは変えない）。無ければ既定の同期先（<その Fractal の S3 の置き場所>/Fractal/<ノートのフォルダ名>）を
                // 入力欄に出す（保存はしない — 「未保存」と出す）
                syncState.s3.savedPath = typeof data.bucketPath === 'string' ? data.bucketPath : '';
                var previousDefault = syncState.s3.defaultPath;
                syncState.s3.defaultPath = typeof data.defaultBucketPath === 'string' ? data.defaultBucketPath : '';
                if (bucketInput && data.bucketPath) {
                    bucketInput.value = data.bucketPath;
                } else if (bucketInput && (!bucketInput.value.trim() || (previousDefault && bucketInput.value === previousDefault))) {
                    // 空の欄・前の既定のまま（手で書き換えていない）の欄は今の既定に（その Fractal の S3 の置き場所を変えた・外した —
                    // spec 20261214-1335-sync-global-defaults の 2026-12-15 の改め）
                    bucketInput.value = syncState.s3.defaultPath;
                }
                updateS3PathHint();
                if (statusEl) {
                    // 認証: 設定のキー / AWS CLI と同じ探し方（キーが空）/ キーが片方だけ（ADRL-0141）
                    var region = data.region || 'us-east-1';
                    if (data.credentialSource === 'invalid' || !data.hasCredentials) {
                        statusEl.textContent = i18n.notesS3CredInvalid || 'Set both the access key ID and the secret access key in Settings, or leave both empty to use your AWS CLI credentials.';
                        statusEl.className = 's3-status error';
                    } else if (data.credentialSource === 'settings') {
                        statusEl.textContent = (i18n.notesS3CredSettings || 'Using the access key in Settings ({region})').replace('{region}', function () { return region; });
                        statusEl.className = 's3-status ok';
                    } else {
                        statusEl.textContent = (i18n.notesS3CredAwsCli || 'Using your AWS CLI credentials ({region})').replace('{region}', function () { return region; });
                        statusEl.className = 's3-status ok';
                    }
                }
                if (!s3Operating) setS3ButtonsEnabled(data.hasCredentials);
            });
        }

        renderSync();
    }
    function getCurrentOutFileId() {
        if (!currentFile) return null;
        for (var i = 0; i < fileList.length; i++) {
            if (fileList[i].filePath === currentFile) {
                return fileList[i].id;
            }
        }
        // Fallback: extract from file path
        return currentFile.replace(/^.*[/\\]/, '').replace(/\.out$/, '');
    }

    /**
     * FR-SND-04 (§6-3): 登録済み folder link（linkedfd）の一覧を**登録順**で返す。
     *
     * structure / fileList は既に webview 側にあるので **bridge 往復を作らない**
     * （設計 §8 は `listFolderLinks()` bridge を挙げていたが、同一 document の
     *  notesFilePanel から直接読めるため往復が無駄 — 逸脱を generator-log に記録済み）。
     *
     * @returns `[{ id, name, broken }]`（表示名は folderPath の basename = title）
     */
    function getFolderLinks() {
        var out = [];
        var st = structure;
        // 登録順 = structure の走査順（rootIds → folder の childIds）を再帰で辿る
        var walk = function(ids) {
            for (var i = 0; i < ids.length; i++) {
                var it = st && st.items ? st.items[ids[i]] : null;
                if (!it) { continue; }
                if (it.type === 'folder') { walk(it.childIds || []); continue; }
                if (it.ext === 'folder') {
                    var meta = null;
                    for (var j = 0; j < fileList.length; j++) {
                        if (fileList[j] && fileList[j].id === it.id) { meta = fileList[j]; break; }
                    }
                    out.push({
                        id: it.id,
                        name: it.title || (meta && meta.title) || '',
                        broken: !!(meta && meta.broken),
                    });
                }
            }
        };
        if (st && st.rootIds) { walk(st.rootIds); }
        return out;
    }

    /**
     * FR-SND-02 rev2（ユーザー裁定 2026-09-04・手動テスト (2)）: 「Outliner に送る」の**送り先サブメニュー**用に、
     * ツリー内の `.out` を登録順（structure 走査順）で返す。`getFolderLinks` と対称（linkedfd に送る ⇄ Outliner に送る）。
     * @returns {{id:string, name:string}[]}
     */
    function getOutFiles() {
        var out = [];
        var st = structure;
        var walk = function(ids) {
            for (var i = 0; i < ids.length; i++) {
                var it = st && st.items ? st.items[ids[i]] : null;
                if (!it) { continue; }
                if (it.type === 'folder') { walk(it.childIds || []); continue; }
                var ext = it.ext || 'out';   // 旧 entry（ext 未付与）は .out
                if (ext !== 'out') { continue; }
                var meta = null;
                for (var j = 0; j < fileList.length; j++) {
                    if (fileList[j] && fileList[j].id === it.id) { meta = fileList[j]; break; }
                }
                out.push({ id: it.id, name: it.title || (meta && meta.title) || '' });
            }
        };
        if (st && st.rootIds) { walk(st.rootIds); }
        return out;
    }

    return {
        init: init, getCurrentOutFileId: getCurrentOutFileId, getFolderLinks: getFolderLinks,
        getOutFiles: getOutFiles, getTreeSelection: getTreeSelection,
    };
})();

// Export for both browser (global) and CommonJS
if (typeof module !== 'undefined' && module.exports) {
    module.exports = { notesFilePanel: notesFilePanel };
}
