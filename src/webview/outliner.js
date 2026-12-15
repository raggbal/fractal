/**
 * Outliner — アウトライナUI本体
 *
 * DOM レンダリング、キーハンドラ、折りたたみ制御を担当。
 * ページノードクリック時はホストに openPage を送信し、
 * VSCode が fractal.editor を ViewColumn.Beside で開く。
 * window.outlinerHostBridge 経由でホスト通信。
 */

// eslint-disable-next-line no-unused-vars
var Outliner = (function() {
    'use strict';

    var model;          // OutlinerModel instance
    var searchEngine;   // OutlinerSearch.SearchEngine instance
    var host;           // window.outlinerHostBridge
    var treeEl;         // .outliner-tree DOM element
    var searchInput;    // .outliner-search-input element
    var breadcrumbEl;   // .outliner-breadcrumb element
    var pageTitleEl;     // .outliner-page-title container
    var pageTitleInput;  // .outliner-page-title-input element

    // sprint 20260801-232943 (TASK-01): drop highlight（水色枠）の解除を 1 ヘルパに集約。
    // shift なし D&D では drop が VS Code に横取りされ webview に届かず、従来の
    // 「drop or target===treeEl の dragleave」だけでは枠が残留した（症状 A）。
    // 全解除経路（treeEl drop / 関与判定 dragleave / node drop / window dragend / window drop capture）から呼ぶ。
    // sprint 20260802-010347 (FR-DII, TASK-04): indent 幅の単一真実。
    // renderTree の実 indent 幅と D&D インジケータの left の両方がこれを参照する
    //（リテラル 24 の二重化を禁止 — 値変更時に表示と実描画がズレるため）。
    var INDENT_PX = 24;
    // sprint 20260802-010347 再オープン (TASK-05): node の可視開始オフセット。
    // indentEl（depth×24）の直後に scope-btn（outliner.css .outliner-scope-btn width:18px）が
    // あり、bullet 列はその後から始まる。挿入バーの左端をこの位置に揃えることで
    // 「線の左端 = その depth の node の bullet」となり階層の誤認を防ぐ。
    var CONTENT_OFFSET = 18;

    function clearDropZoneHighlight() {
        if (treeEl) { treeEl.classList.remove('outliner-tree-drop-zone-active'); }
    }

    // sprint 20260801-232943 (TASK-04): drag 終了の安全網用 — highlight（水色枠）と
    // dropIndicator（node dragover が出す挿入位置インジケータ）の**両系統**を消す。
    // 片系統だけ消す安全網は「解除経路の片系統漏れ」（failure DB 頻出クラス）。
    function clearAllDropVisuals() {
        clearDropZoneHighlight();
        if (typeof removeDropIndicator === 'function') { removeDropIndicator(); }
    }

    // dragover で最後に解決した結果（drop が消費。ADRL-DII-1 の一致担保）。
    // reset 契機: consume / dragend（clearAllDropVisualsAndResolution）。
    var lastDropResolution = null;

    // sprint 20260802-010347: dragend（drop が来ない drag 終了）用 — visuals に加えて
    // depth 解決結果（lastDropResolution）も破棄する。window の drop capture では破棄しない
    //（in-tree drop の consume が後段の treeEl capture で走るため。targetId 一致チェックが
    // stale 消費を防ぐ二重ガード = TC-DII-06）。
    function clearAllDropVisualsAndResolution() {
        clearAllDropVisuals();
        lastDropResolution = null;
    }

    var focusedNodeId = null;
    var currentScope = { type: 'document' };
    // sprint 20260723-233506: タブ復帰の scroll 復元中は focusNode の自動スクロールを抑止（ADRL-TABS-SCROLL）。
    // focus 要素へのブラウザ自動スクロールが復元 scrollTop を上書きするのを防ぐ。
    var _suppressFocusScroll = false;
    var currentSearchResult = null;  // Set<string> or null
    var searchFocusMode = false;     // true: マッチノード頂点+子のみ, false: ルートまで表示
    var pageDir = null;              // outファイル個別のpageDir設定
    var currentOutFileKey = null;    // 同一性判定用の .out ファイル絶対パス (host から updateData で注入)
    var sidePanelWidthSetting = null; // outファイル個別のサイドパネル幅 (standalone) / fallback (notes)
    var sidePanelOutlineWidthSetting = null; // sidepanel TOC 幅 (px)
    /**
     * Notes mode 判定: .notes-layout 要素が存在すれば notes mode。
     * Notes mode 時は sidePanelWidth / sidePanelOutlineWidth を outline.note (note 共通) に保存。
     * Standalone 時は .out ファイルの JSON に保存 (data.sidePanelWidth / data.sidePanelOutlineWidth)。
     */
    function isNotesMode() {
        return !!document.querySelector('.notes-layout');
    }
    // Phase F1.5 (2026-05-04): flat DOM に単一化。hierarchical 描画は廃止。
    // 各 row は .outliner-tree 直下に並び、indent は createNodeElement の
    // .outliner-node-indent (width = depth * 24px) で表現する。
    // 旧 .outliner-children ラッパーは生成しない (CSS は legacy として残す)。

    // Phase F2.1 (2026-05-04): VIEW_MODE flag 追加。
    //   'outliner' (default): 既存 flat outliner DOM (1 列)
    //   'database'           : 列ヘッダー + 各 outliner row に列セルを並べる (table editor)
    // 列定義は model.columns で永続化、各 node の値は node.columnValues で保持。
    // F2.1 段階では 'database' は stub (= outliner と同じ描画)。F2.2 で実装。
    // Mindmap Mode (sprint 20260701-122355): 'outliner' | 'database' | 'mindmap' の 3 状態。
    // ガントチャート（spec 20261210-1832-gantt-in-database-view）はモードではなく、データベースビューの表の右に出す欄
    // （model.gantt.show。描くのは outliner-gantt.js の OutlinerGantt）。rc.13・rc.14 の 4 つ目のモード 'gantt' は読むときだけ受ける。
    var VIEW_MODE = 'outliner';
    function getViewMode() { return VIEW_MODE; }
    function setViewMode(mode) {
        if (mode === 'table') { mode = 'database'; } // 旧名（1.4.2-rc.4 より前の値・外から呼ぶ人のため）
        // 旧 'gantt'（rc.13・rc.14 の 4 つ目のモード）= データベースビュー + ガントチャートの欄（外から呼ぶ人・古いタブの状態のため）
        if (mode === 'gantt') {
            setViewMode('database');
            if (VIEW_MODE === 'database') { setGanttPaneShown(true); }
            return;
        }
        if (mode !== 'outliner' && mode !== 'database' && mode !== 'mindmap') return;
        if (VIEW_MODE === mode) return;
        var prev = VIEW_MODE;
        VIEW_MODE = mode;
        // model にも反映 → serialize で永続化 (#M6, decision-persistence)
        if (model) { model.viewMode = mode; }
        if (mode === 'database') ensureColumnsForTable();
        if (treeEl) {
            // table/mindmap → outliner に戻す時は inline grid/mindmap styles を解除
            if (mode !== 'database') {
                treeEl.style.display = '';
                treeEl.style.gridTemplateColumns = '';
                treeEl.style.width = '';
                treeEl.style.minWidth = '';
            }
            // mindmap から離れる時は mindmap DOM/リスナを破棄
            if (prev === 'mindmap' && mode !== 'mindmap' &&
                typeof MindmapRender !== 'undefined' && MindmapRender.destroy) {
                MindmapRender.destroy();
                // FR-MMC (sprint 20260812-110538): mindmap の focusNode は selectedNodeIds に
                // フォーカス node を add する(mindmap-interactions :142-144)。outliner に
                // 戻った後もこれが残ると、paste の「複数選択時: 選択ノードを置換」分岐が
                // 誤発動して選択残留 node の subtree が削除される(実測)。view を跨ぐ
                // selection は意味を持たないためクリアする。
                if (selectedNodeIds && selectedNodeIds.size > 0) {
                    _selTracePush('clear', '(leave-mindmap-view) ids=' + selectedNodeIds.size);
                    selectedNodeIds.clear();
                    // ADRL-0119: 生の .clear() を残すとここだけ is-select-mode が残り
                    // 「選択 0 件なのに caret 無し」= INV-1 の乖離になる
                    syncSelectionModeClass();
                }
            }
            // 20261106-1700: table を出るときはセル選択モードを終える（受け口の focus を外す = 以前と同じく focus 無し）
            if (prev === 'database') { endTableSelectMode(); }
            // データベースビューを出るときはガントチャートの欄を外す（表を包んだ入れ物・操作中のリスナー・右クリックのメニュー・
            // 知らせ・observer。renderTree の入口でも外す — L-20261109-view-mode-residue-on-switch）
            if (prev === 'database') { destroyGanttPane(); }
            renderTree();
            // 20261106-1700 D11: table に切り替えたら選択モード（focus のある行の outline の列を選ぶ）
            if (mode === 'database') { selectTableRowOutlineCell(focusedNodeId); }
        }
        updateViewToggleButton();
        updateHeaderForViewMode(); // [K] iteration 29 / TASK-77
        scheduleSyncToHost();
    }
    /** 表示モードの名前（画面の言い方は Outliner / Database / Mindmap。値も 'outliner' / 'database' / 'mindmap'） */
    function viewModeLabel(mode) {
        if (mode === 'database') { return i18n.outlinerModeDatabase || 'Database Mode'; }
        if (mode === 'mindmap') { return i18n.outlinerModeMindmap || 'Mindmap Mode'; }
        return i18n.outlinerModeOutliner || 'Outliner Mode';
    }
    function updateViewToggleButton() {
        updateGanttToggleButton();   // データベースビューだけに出す「ガントチャートを表示」のボタンも今のモードに合わせる
        if (!viewToggleBtn) return;
        // 今のモードを目立たないタグで出し（[Database Mode ⇄]）、押すと次へ: outliner → database → mindmap → outliner
        var label = document.createElement('span');
        label.className = 'outliner-mode-label';
        label.textContent = viewModeLabel(VIEW_MODE);
        viewToggleBtn.classList.add('outliner-mode-pill'); // どの HTML から来ても pill の形に（テンプレートの class に頼らない）
        viewToggleBtn.innerHTML = '';
        viewToggleBtn.appendChild(label);
        viewToggleBtn.insertAdjacentHTML('beforeend', ICON_SWITCH_MODE);
        viewToggleBtn.dataset.mode = VIEW_MODE;
        viewToggleBtn.title = (i18n.outlinerSwitchMode || 'Switch to {mode}').replace('{mode}', viewModeLabel(nextViewMode(VIEW_MODE)));
    }
    function nextViewMode(mode) {
        if (mode === 'outliner') { return 'database'; }
        if (mode === 'database') { return 'mindmap'; }
        return 'outliner';
    }

    /** [K] iteration 29 / TASK-77: mindmap モードでは使わないヘッダーボタンをグレーアウト
     *  (disabled) する。使うボタン: undo / redo / view-toggle / S3 sync / search box /
     *  task-mode / task-filter / archive (sprint 20260727-024112 FR-MT-05 / ADRL-0001 で
     *  task 系 3 個を有効化 = TASK-77 の部分 supersede)。
     *  使わないボタン: menu / nav-back / nav-forward / search-mode-toggle。
     *  mindmap を抜けると解除 (元の enabled 状態へ戻す)。
     *  undo/redo の disabled は履歴状態 (updateUndoRedoButtons) が管理するので触らない。
     *  S3 sync button は Note mode の HTML にのみ存在 (Single mode には無い) → 存在時のみ制御。 */
    function updateHeaderForViewMode() {
        var isMindmap = (VIEW_MODE === 'mindmap');
        // 「mindmap で使わない」ボタン群 → mindmap 時 disabled、それ以外は解除。
        var disableInMindmap = [
            menuBtn, navBackBtn, navForwardBtn, searchModeToggleBtn
        ];
        for (var i = 0; i < disableInMindmap.length; i++) {
            var b = disableInMindmap[i];
            if (!b) { continue; }
            if (isMindmap) {
                b.classList.add('is-mindmap-disabled');
                b.setAttribute('disabled', '');
            } else {
                b.classList.remove('is-mindmap-disabled');
                // nav-back/forward は履歴状態で別途 disabled 制御されるため、
                // mindmap 由来の disabled のみ外す (履歴側は updateNavButtons が再設定)。
                b.removeAttribute('disabled');
            }
        }
        // nav ボタンの履歴状態を復元 (mindmap 解除後)。
        if (!isMindmap && typeof updateNavButtons === 'function') {
            try { updateNavButtons(); } catch (e) { /* noop */ }
        }
        // 使うボタン (search / undo / redo / view-toggle) は触らない
        // (それぞれの状態管理に委ねる)。
    }


    /** タスクモード button 群の表示状態を更新。
     *  Filter / Archive button は taskMode 状態に依らず常時表示。 */
    function updateTaskModeButtons() {
        if (!model) return;
        var i18n = window.__outlinerMessages || {};
        var on = !!model.taskMode;
        if (taskModeToggleBtn) {
            taskModeToggleBtn.classList.toggle('is-active', on);
            taskModeToggleBtn.title = on
                ? (i18n.taskModeOff || 'Disable Task Mode')
                : (i18n.taskModeOn || 'Enable Task Mode');
        }
        if (taskFilterToggleBtn) {
            var filterIsAll = (model.taskFilter === 'all');
            taskFilterToggleBtn.innerHTML = filterIsAll ? ICON_FILTER_ALL : ICON_FILTER_ACTIVE;
            taskFilterToggleBtn.classList.toggle('is-active', !filterIsAll);
            taskFilterToggleBtn.title = filterIsAll
                ? (i18n.taskFilterAllShown || 'Showing all tasks (click to show only active)')
                : (i18n.taskFilterActiveShown || 'Showing active only (click to show all)');
        }
        if (archiveBtn) {
            archiveBtn.title = i18n.archiveCompleted || 'Archive completed tasks to Daily Notes';
        }
    }

    /**
     * タスクモード ON 時の scope 選択ポップアップ (FR-TS-01)。
     * 2 ボタン (「トップレベルのみ」「全てのノード」) の fixed 中央 dialog。
     * add-col-dialog の慣例を踏襲。3 view 共有ヘッダから開くので座標非依存 (fixed 中央) で
     * mindmap view 中でも同じ位置に出る (FR-TS-01 / §3.3)。
     *
     * @param {string} defaultScope - autofocus するボタン ('top' | 'all')。前回の taskScope。
     * @param {function(string)} onConfirm - 選択 scope ('top'|'all') で呼ばれる。
     * @param {function()} onCancel - Esc / 外側クリック / キャンセルで呼ばれる。
     */
    function showTaskScopePopup(defaultScope, onConfirm, onCancel) {
        var i18n = window.__outlinerMessages || {};
        // 二重表示防止
        var existing = document.querySelector('.outliner-task-scope-dialog');
        if (existing) { existing.remove(); }

        var settled = false; // onConfirm / onCancel は一度だけ
        var dialog = document.createElement('div');
        // add-col-dialog のスタイル慣例を共有しつつ、専用 class で識別可能に
        dialog.className = 'outliner-add-col-dialog outliner-task-scope-dialog';
        dialog.style.position = 'fixed';
        dialog.style.left = '50%';
        dialog.style.top = '40%';
        dialog.style.transform = 'translate(-50%, -50%)';
        dialog.addEventListener('contextmenu', function (ev) { ev.preventDefault(); });

        var label = document.createElement('div');
        label.className = 'outliner-add-col-label';
        label.textContent = i18n.taskScopePopupTitle || 'Enable Task Mode for…';
        dialog.appendChild(label);

        var btnRow = document.createElement('div');
        btnRow.className = 'outliner-add-col-buttons outliner-task-scope-buttons';

        var topBtn = document.createElement('button');
        topBtn.type = 'button';
        topBtn.className = 'outliner-task-scope-top';
        topBtn.setAttribute('data-scope', 'top');
        topBtn.textContent = i18n.taskScopeTopOnly || 'Top-level only';

        var allBtn = document.createElement('button');
        allBtn.type = 'button';
        allBtn.className = 'outliner-task-scope-all';
        allBtn.setAttribute('data-scope', 'all');
        allBtn.textContent = i18n.taskScopeAll || 'All nodes';

        btnRow.appendChild(topBtn);
        btnRow.appendChild(allBtn);
        dialog.appendChild(btnRow);

        function cleanup() {
            document.removeEventListener('mousedown', onOutside, true);
            document.removeEventListener('keydown', onKeydown, true);
            if (dialog.parentNode) { dialog.parentNode.removeChild(dialog); }
        }
        function confirm(scope) {
            if (settled) { return; }
            settled = true;
            cleanup();
            if (typeof onConfirm === 'function') { onConfirm(scope); }
        }
        function cancel() {
            if (settled) { return; }
            settled = true;
            cleanup();
            if (typeof onCancel === 'function') { onCancel(); }
        }

        topBtn.addEventListener('click', function () { confirm('top'); });
        allBtn.addEventListener('click', function () { confirm('all'); });

        // ←→ / Tab で 2 ボタン間を移動、Enter で確定、Esc でキャンセル。
        // document capture で拾う: 開いている間はモーダルとして全キーを横取りし、
        // フォーカスが（init の focusFirstVisibleNode 等で）ドリフトしても確実に効く。
        function onKeydown(e) {
            if (e.key === 'Escape') {
                e.preventDefault(); e.stopPropagation();
                cancel();
            } else if (e.key === 'Enter') {
                e.preventDefault(); e.stopPropagation();
                // フォーカスが allBtn ならそれ、それ以外は既定ボタン (defaultScope)
                if (document.activeElement === allBtn) { confirm('all'); }
                else if (document.activeElement === topBtn) { confirm('top'); }
                else { confirm(defaultScope === 'all' ? 'all' : 'top'); }
            } else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') {
                e.preventDefault(); e.stopPropagation();
                topBtn.focus();
            } else if (e.key === 'ArrowRight' || e.key === 'ArrowDown') {
                e.preventDefault(); e.stopPropagation();
                allBtn.focus();
            } else if (e.key === 'Tab') {
                // 2 ボタン間でトラップ
                e.preventDefault(); e.stopPropagation();
                if (document.activeElement === topBtn) { allBtn.focus(); }
                else { topBtn.focus(); }
            }
        }

        // 外側クリックでキャンセル (capture で dialog 内クリックを除外)
        function onOutside(ev) {
            if (!dialog.contains(ev.target)) {
                cancel();
            }
        }

        document.body.appendChild(dialog);
        document.addEventListener('keydown', onKeydown, true);
        // 前回 scope のボタンに autofocus (Enter 一発確定) — FR-TS-01 / TC-TS-07。
        // init の setTimeout(100) focusFirstVisibleNode がフォーカスを奪いうるので、
        // それより後 (120ms) に focus し直して確実にボタンへ乗せる。
        var focusTarget = (defaultScope === 'all') ? allBtn : topBtn;
        setTimeout(function () {
            if (settled) { return; }
            focusTarget.focus();
            document.addEventListener('mousedown', onOutside, true);
        }, 0);
        setTimeout(function () {
            if (settled) { return; }
            if (document.activeElement !== topBtn && document.activeElement !== allBtn) {
                focusTarget.focus();
            }
        }, 130);

        return dialog;
    }

    /** タスクモードを toggle。ON 時は scope 選択ポップアップ経由 (FR-TS-01)。 */
    function toggleTaskMode() {
        if (!model) return;
        if (!model.taskMode) {
            // ON: ポップアップで scope を選ばせる。確定するまで taskMode は変えず
            // saveSnapshot も呼ばない (キャンセル時に undo を汚染しない — TC-TS-01)。
            var prevScope = (model.taskScope === 'all') ? 'all' : 'top';
            showTaskScopePopup(prevScope, function (scope) {
                enableTaskModeWithScope(scope);
            }, function () {
                // キャンセル: model 不変・OFF のまま。何もしない。
            });
        } else {
            // OFF: scope 準拠で checkbox を解除 (FR-TS-03)。
            saveSnapshot();
            model.taskMode = false;
            if (model.taskScope === 'all') {
                // 全 node の checkbox を削除
                for (var nid in model.nodes) {
                    if (!Object.prototype.hasOwnProperty.call(model.nodes, nid)) { continue; }
                    var nn = model.nodes[nid];
                    if (nn && (nn.checked === false || nn.checked === true)) {
                        nn.checked = null;
                    }
                }
            } else {
                // 'top': 全 root node の checkbox のみ削除 (手動で付けた子 checkbox は温存)
                if (model.rootIds && model.rootIds.length > 0) {
                    for (var ri = 0; ri < model.rootIds.length; ri++) {
                        var rn2 = model.getNode(model.rootIds[ri]);
                        if (rn2 && (rn2.checked === false || rn2.checked === true)) {
                            rn2.checked = null;
                        }
                    }
                }
            }
            updateTaskModeButtons();
            renderTree();
            scheduleSyncToHost();
        }
    }

    /**
     * scope 確定後にタスクモードを ON にする (ポップアップ confirm から呼ぶ)。
     * ここで初めて saveSnapshot する (キャンセル時に undo 汚染しない — TC-TS-01)。
     * backfill: 'top' = root のみ / 'all' = 全 node。既に checked が bool の node は不変。
     */
    function enableTaskModeWithScope(scope) {
        if (!model) return;
        saveSnapshot();
        model.taskScope = (scope === 'all') ? 'all' : 'top';
        model.taskMode = true;
        if (model.taskScope === 'all') {
            // 全 node に checkbox backfill (既に bool の node は触らない)
            for (var nid in model.nodes) {
                if (!Object.prototype.hasOwnProperty.call(model.nodes, nid)) { continue; }
                var nn = model.nodes[nid];
                if (nn && (nn.checked === null || nn.checked === undefined)) {
                    nn.checked = false;
                }
            }
        } else {
            // 'top': root のみ backfill
            if (model.rootIds && model.rootIds.length > 0) {
                for (var i = 0; i < model.rootIds.length; i++) {
                    var rn = model.getNode(model.rootIds[i]);
                    if (rn && (rn.checked === null || rn.checked === undefined)) {
                        rn.checked = false;
                    }
                }
            }
        }
        // タスクモード ON 時はフィルタを 'active' に (未完了のみ表示)
        model.taskFilter = 'active';
        updateTaskModeButtons();
        renderTree();
        scheduleSyncToHost();
    }

    /** タスクフィルタを toggle (active ⇄ all)。taskMode 状態に依らず常時動作。 */
    function toggleTaskFilter() {
        if (!model) return;
        saveSnapshot();
        model.taskFilter = (model.taskFilter === 'active') ? 'all' : 'active';
        updateTaskModeButtons();
        renderTree();
        scheduleSyncToHost();
    }

    /** node が「タスクフィルタ active で隠すべき」か判定。
     *  taskFilter === 'active' の時、checked === true なら隠す。
     *  taskMode に関係なく動作 (任意の checkbox で filter が効く)。 */
    function isHiddenByTaskFilter(nodeId) {
        if (!model || model.taskFilter !== 'active') return false;
        var n = model.getNode(nodeId);
        if (!n) return false;
        return n.checked === true;
    }

    /** 完了 (checked=true) のルートタスクを Daily Notes へ archive。
     *  Notes mode (host が notesArchiveTasks をサポート) でのみ動作。 */
    function archiveCompletedTasks() {
        if (!model || !host) return;
        var i18n = window.__outlinerMessages || {};
        // ツリー全体を root から walk し、checked=true を発見したらその nodeId を target に
        // 追加。target に追加したらその枝の子孫は降りない (子孫は subtree として一緒に
        // 移動するため、同じ枝で重複 target を作らない)。
        // 結果: 「祖先がいずれも checked != true で、自身が checked === true のノード」
        // のみが target になる。
        var targets = [];
        function walkArchive(nodeId) {
            var n = model.getNode(nodeId);
            if (!n) return;
            if (n.checked === true) {
                targets.push(nodeId);
                return; // 子孫は subtree として含まれる
            }
            if (n.children && n.children.length > 0) {
                for (var k = 0; k < n.children.length; k++) {
                    walkArchive(n.children[k]);
                }
            }
        }
        if (model.rootIds && model.rootIds.length > 0) {
            for (var i = 0; i < model.rootIds.length; i++) {
                walkArchive(model.rootIds[i]);
            }
        }
        if (targets.length === 0) {
            if (typeof host.showInfoMessage === 'function') {
                host.showInfoMessage(i18n.archiveNoneFound || 'No completed tasks to archive');
            }
            return;
        }
        // 各 root + 子孫を JSON 化 (host へ送信)
        var subtrees = targets.map(function (id) {
            return serializeSubtree(id);
        });
        // host へ送信 (Notes mode のみ実装あり)
        if (typeof host.archiveTasks === 'function') {
            saveSnapshot();
            host.archiveTasks(subtrees);
            // 楽観的に local からも削除
            for (var j = 0; j < targets.length; j++) {
                model.removeNode(targets[j]);
            }
            renderTree();
            scheduleSyncToHost();
        } else {
            if (typeof host.showInfoMessage === 'function') {
                host.showInfoMessage(i18n.archiveNotSupported || 'Archive is only available in Notes mode');
            }
        }
    }

    /** 指定 nodeId 配下の subtree (自分 + 子孫) を deep clone した dict 形式で返す。
     *  Daily Notes へ送る用。 */
    function serializeSubtree(rootId) {
        var nodes = {};
        function walk(id) {
            var n = model.getNode(id);
            if (!n) return;
            nodes[id] = JSON.parse(JSON.stringify(n));
            if (n.children && n.children.length > 0) {
                for (var i = 0; i < n.children.length; i++) walk(n.children[i]);
            }
        }
        walk(rootId);
        return { rootId: rootId, nodes: nodes };
    }

    var pinnedTags = [];             // 固定タグ配列 (例: ['#TASK', '#TODO'])
    var searchModeToggleBtn = null;  // toggle button element
    var menuBtn = null;              // menu button element
    var undoBtn = null;              // undo button element
    var redoBtn = null;              // redo button element
    var viewToggleBtn = null;        // Phase F3: outliner ⇄ table view toggle
    var ganttToggleBtn = null;       // spec 20261210-1832: データベースビューの「ガントチャートを表示」（欄を出す・隠す）
    var taskModeToggleBtn = null;    // タスクモード ON/OFF
    var taskFilterToggleBtn = null;  // 全て / 処理中 切替 (タスクモード ON 時のみ表示)
    var archiveBtn = null;           // 完了タスクを Daily Notes に archive
    var contextMenuEl = null;
    // sprint 20260724-160000: 右クリック文字色メニュー用の選択保存
    // 再オープン②(TASK-13): Range でなく source-offset 数値で保持（focus 再レンダーに強い）
    var _contextTextEl = null;
    var _contextColorOffsets = null;   // { start, end } source offsets, or null (=node 全体)

    var syncDebounceTimer = null;
    /** v0.207.40: 最後に host に送った serialize 結果。flushSync が「実編集ありか」を
     *  content-based に判定するための baseline。
     *  - syncToHostImmediate 末尾で更新 (= 今送った)
     *  - init / applyExternalUpdate / applySyncedData / fileChangeId 付き updateData で更新
     *    (= disk と一致する状態に reset)
     *  - flushSync は serializeForSave() == lastSentJson なら skip (mtime preserve) */
    var lastSentJson = null;
    var SYNC_DEBOUNCE_MS = 1000;

    // --- 外部変更検知用 ---
    var isActivelyEditing = false;
    var editingIdleTimer = null;
    var queuedExternalUpdate = null;
    // AC-6（spec 20261027-1700-mcp-full-ops D3）: 最後に host へ送った内容と、そのときの画面のモデル。
    // 入力中は「外部の変更を重ねた内容」を送るので sent と ours が違う。host が次の外部変更の基準として
    // sent を返してきたら、画面にとっての基準は ours（画面はまだ外部の変更を取り込んでいない）。
    var lastSyncPair = null;
    var EDITING_IDLE_TIMEOUT = 1500;

    // --- Navigation history (Back/Forward) ---
    var navBackStack = [];
    var navForwardStack = [];
    var isNavigating = false;
    var MAX_NAV_HISTORY = 50;
    var navBackBtn = null;
    var navForwardBtn = null;

    // --- Daily Notes ---
    var isDailyNotes = false;
    var dailyNavBar = null;
    var dailyCurrentDate = null;  // YYYY-MM-DD

    // --- 複数ノード選択 ---
    var selectedNodeIds = new Set();    // 選択中のノードIDセット
    var selectionAnchorId = null;       // Shift選択の起点ノードID

    // --- 内部クリップボード（ページメタデータ保持用） ---
    var internalClipboard = null;  // { plainText, isCut, nodes: [{text, level, isPage, pageId}] }
    // W9 / W11: md・ツリーへの移動で host の Store の cut が消費された cut の copyId（host の outlinerCutConsumed で入る）。
    // OS clipboard の cut メタは書き換えられないので、同じ copyId の貼り付けはここを見て複製に倒す
    var consumedCutCopyId = null;
    /** 選んだ clipboard 源の cut を、host で消費済みなら外す（outliner へ戻って貼っても同じ page / 添付を 2 か所が持たない） */
    function clipCutAfterConsumed(sel, crossMeta) {
        if (!sel || !sel.isCut) { return false; }
        if (sel.source === 'cross' && consumedCutCopyId && crossMeta && crossMeta.copyId === consumedCutCopyId) { return false; }
        return true;
    }

    // --- ドラッグ&ドロップ ---
    var dragState = null;       // { nodeId, nodeEl } or null
    var dropIndicator = null;   // DOM element for drop indicator

    // --- 画像 ---
    var imageDir = null;           // .out JSON の imageDir フィールド
    var fileDir = null;            // .out JSON の fileDir フィールド
    var selectedImageInfo = null;  // { nodeId, index, element } or null
    var imageDragState = null;     // { nodeId, fromIndex } or null

    // --- rawDataExtras: 未知 top-level fields を passthrough するための保持領域 (TBE-03 / TASK-A6)
    // outliner editor は columns / 将来追加 fields を直接表示・編集しないが、
    // save 時に破壊しないため raw data から「既知でない」 top-level fields を保持しておき、
    // syncToHostImmediate で merge する。
    // schemaVersion は v7.3 で撤回された field のため knownKeys 扱い (passthrough しない = drop)。
    var rawDataExtras = {};
    var RAW_DATA_KNOWN_KEYS = [
        'title', 'pageDir', 'fileDir', 'imageDir', 'rootIds', 'nodes',
        'pinnedTags', 'searchFocusMode', 'sidePanelWidth', 'sidePanelOutlineWidth',
        'schemaVersion',
        // Phase F2: 列定義は model 側で serialize されるので known
        'columns',
        // タスクモード関連 (model 経由で serialize)
        'taskMode', 'taskFilter',
        // Mindmap Mode (sprint 20260701-122355): model 側で serialize されるので known
        // (rawDataExtras に二重取り込みしない #M6)
        'viewMode', 'mindmap',
        // ガントチャート（spec 20261207-1301 / 20261210-1832）の設定（列の割り当て・目盛り・欄を出すか）も model 側で serialize する
        'gantt'
    ];

    function captureRawDataExtras(data) {
        var extras = {};
        if (data && typeof data === 'object') {
            for (var k in data) {
                if (Object.prototype.hasOwnProperty.call(data, k) &&
                    RAW_DATA_KNOWN_KEYS.indexOf(k) === -1) {
                    extras[k] = data[k];
                }
            }
        }
        return extras;
    }

    // --- Undo/Redo ---
    //
    // 設計:
    // - baselineSnapshot: 「これ以上戻れない」初期状態。init/updateData/外部変更時に設定。
    //   undoStack には入れない（ボタンが不必要に active にならないため）。
    // - undoStack: 編集前の状態を積む。saveSnapshot() は編集操作の直前に呼ばれる。
    // - redoStack: undo時に現在の状態を積む。
    // - saveSnapshotDebounced(): テキスト入力用。500ms debounce で入力後の状態を積む。
    //
    // フロー:
    //   初期化: baselineSnapshot = serialize() → undo disabled
    //   最初の編集: saveSnapshot() → undoStack が空なので baselineSnapshot を push → 編集実行
    //   undo: current → redo, pop undo → restore (skip if top === current)
    //
    var undoStack = [];
    var redoStack = [];
    // 並列 focus 配列: undoStack[i] / redoStack[i] と同じ index で
    // snapshot 時点の { nodeId, offset } を保持する。undo/redo 後の cursor 復帰に使用。
    var undoFocusStack = [];
    var redoFocusStack = [];
    // 並列 type 配列: 'initial' (baseline) / 'action' (pre-action saveSnapshot) /
    // 'edit' (post-edit saveSnapshotDebounced)
    // 'action' を pop した場合 → savedFocus (操作開始位置) 優先
    // 'edit' / 'initial' を pop した場合 → dedupFocus (直前 edit 位置) 優先
    var undoTypeStack = [];
    var redoTypeStack = [];
    var MAX_UNDO = 200;
    var isUndoRedo = false;
    var snapshotDebounceTimer = null;
    var SNAPSHOT_DEBOUNCE_MS = 500;
    var baselineSnapshot = null; // 初期状態（undoStackには入れない）
    var baselineFocus = null;

    /** 現在 active な outliner-text 要素から { nodeId, offset } を取得。
     *  active な outliner-text が無ければ focusedNodeId のみ返す (offset=null)。 */
    function captureCurrentFocus() {
        var ae = document.activeElement;
        if (ae && ae.classList && ae.classList.contains('outliner-text')) {
            var nodeEl = ae.closest('.outliner-node');
            var nid = nodeEl ? nodeEl.dataset.id : null;
            if (nid) {
                try {
                    return { nodeId: nid, offset: getCursorOffset(ae) };
                } catch (e) {
                    return { nodeId: nid, offset: null };
                }
            }
        }
        if (focusedNodeId) {
            return { nodeId: focusedNodeId, offset: null };
        }
        return null;
    }

    function saveSnapshot(focusOverride, typeOverride) {
        if (isUndoRedo) { return; }
        // spec 20261211-1033: DB リンクの付け外しの通し番号も持つ（snapshotString — 付け外しだけの操作も 1 回の undo になる）
        var snapshot = snapshotString();
        // focusOverride が指定された場合 (= saveSnapshotDebounced 経由) はそれを使う。
        // それ以外 (= action ops の事前 saveSnapshot) は現在の focus を取得。
        var focusSnap = (focusOverride !== undefined && focusOverride !== null)
            ? focusOverride
            : captureCurrentFocus();
        // type 推定: typeOverride 指定時はそれを使う。
        // 指定なし → focusOverride が指定されていれば 'edit' (debounced)、それ以外は 'action' (pre-action)
        var snapType = typeOverride
            || ((focusOverride !== undefined && focusOverride !== null) ? 'edit' : 'action');
        // 完全 dedup: 配列内のいずれかと同じならスキップ (二重 push を完全防止)
        // 通常 push は末尾だが、何らかの経路で同じ snapshot が再 push されないか念のため。
        if (undoStack.length > 0 && undoStack[undoStack.length - 1] === snapshot) { return; }
        if (undoStack.length === 0 && baselineSnapshot && baselineSnapshot !== snapshot) {
            undoStack.push(baselineSnapshot);
            undoFocusStack.push(baselineFocus);
            undoTypeStack.push('initial');
        }
        // 仮に baseline === snapshot だった場合も「現状」として 1 件は積む必要があるので push
        if (undoStack.length === 0 || undoStack[undoStack.length - 1] !== snapshot) {
            undoStack.push(snapshot);
            undoFocusStack.push(focusSnap);
            undoTypeStack.push(snapType);
        }
        if (undoStack.length > MAX_UNDO) {
            undoStack.shift();
            undoFocusStack.shift();
            undoTypeStack.shift();
        }
        redoStack.length = 0;
        redoFocusStack.length = 0;
        redoTypeStack.length = 0;
        updateUndoRedoButtons();
    }

    /** 初期状態を記録（undoStackには入れない） */
    function saveBaseline() {
        baselineSnapshot = snapshotString();
        dbRelJournal = Object.create(null);   // spec 20261211-1033: これより前の DB リンクの付け外しには戻らない（undo を空にする）
        baselineFocus = captureCurrentFocus();
        undoStack.length = 0;
        redoStack.length = 0;
        undoFocusStack.length = 0;
        redoFocusStack.length = 0;
        undoTypeStack.length = 0;
        redoTypeStack.length = 0;
        updateUndoRedoButtons();
    }

    /** テキスト入力用デバウンス付きスナップショット（500ms後に保存）
     *  focus 情報は **入力時 (= 関数呼び出し時)** にキャプチャして保持する。
     *  saveSnapshot 発火時 (debounce 終了 / undo flush) では既に focus が別の場所に
     *  移っている可能性があるため。 */
    var pendingDebounceFocus = null;
    function saveSnapshotDebounced() {
        if (isUndoRedo) { return; }
        // 入力時の focus を pendingDebounceFocus に保持。
        // 同じ debounce 周期内は最初の focus を維持しても OK だが、
        // 連続入力時はその時点の focus に更新する (= 最後の入力時の focus)。
        pendingDebounceFocus = captureCurrentFocus();
        clearTimeout(snapshotDebounceTimer);
        snapshotDebounceTimer = setTimeout(function() {
            snapshotDebounceTimer = null;
            saveSnapshot(pendingDebounceFocus, 'edit');
            pendingDebounceFocus = null;
        }, SNAPSHOT_DEBOUNCE_MS);
    }

    /**
     * 2 つのモデルスナップショットを比較し、targetSnap に存在する「変更があった or 関連する」
     * ノード ID を返す。undo/redo 後のカーソル復帰先として使う。
     * @param targetSnap 移動先 (undo なら old / redo なら new) — 移動後の model に対応
     * @param otherSnap 移動元 (undo なら new / redo なら old)
     * @returns {string|null} target に存在するノード ID。見つからなければ null
     */
    function findDiffNodeIdInTarget(targetSnap, otherSnap) {
        try {
            var t = typeof targetSnap === 'string' ? JSON.parse(targetSnap) : targetSnap;
            var o = typeof otherSnap === 'string' ? JSON.parse(otherSnap) : otherSnap;
            var tNodes = t.nodes || {};
            var oNodes = o.nodes || {};
            // Phase 1: target に存在 + テキスト系内容が異なる (text/collapsed/subtext/isPage/pageId/filePath)
            // ★ children 配列 diff より優先。子ノード追加/削除で parent.children が変わっても
            //    text 編集ノードがあればそちらを優先返す (cursor が parent に飛ぶバグの根本対策)
            for (var idT in tNodes) {
                if (!Object.prototype.hasOwnProperty.call(tNodes, idT)) continue;
                var on = oNodes[idT];
                var tn = tNodes[idT];
                if (!on) continue; // target だけに存在 → Phase 2 で扱う
                if ((tn.text || '') !== (on.text || '')) return idT;
                if ((tn.subtext || '') !== (on.subtext || '')) return idT;
                if (!!tn.collapsed !== !!on.collapsed) return idT;
                if (!!tn.isPage !== !!on.isPage) return idT;
                if ((tn.pageId || null) !== (on.pageId || null)) return idT;
                if ((tn.filePath || null) !== (on.filePath || null)) return idT;
                // ★ parentId 差分 = indent / outdent / move。moved node 自身を返す
                //   (Phase 4 だと parent 側の children diff にヒットして親が返る不具合の対策)
                if ((tn.parentId || null) !== (on.parentId || null)) return idT;
            }
            // Phase 2: target だけに存在するノード (= undo で復活 / redo で新規追加)
            for (var idT2 in tNodes) {
                if (!Object.prototype.hasOwnProperty.call(tNodes, idT2)) continue;
                if (!oNodes[idT2]) return idT2;
            }
            // Phase 3: other に存在 + target から消滅 (undo で削除 / redo で削除実行)
            //          削除ノードの **前兄弟** を優先、無ければ親、無ければ後続兄弟
            for (var idO in oNodes) {
                if (!Object.prototype.hasOwnProperty.call(oNodes, idO)) continue;
                if (tNodes[idO]) continue;
                var deleted = oNodes[idO];
                // 削除ノードの兄弟リストを other 側で取得
                var sibList = null;
                if (deleted.parentId && oNodes[deleted.parentId]) {
                    sibList = oNodes[deleted.parentId].children || [];
                } else if (o.rootIds) {
                    sibList = o.rootIds;
                }
                if (sibList) {
                    var idxO = sibList.indexOf(idO);
                    // 前兄弟 (target に存在する最初のもの)
                    for (var k1 = idxO - 1; k1 >= 0; k1--) {
                        if (tNodes[sibList[k1]]) return sibList[k1];
                    }
                    // 後続兄弟
                    for (var k2 = idxO + 1; k2 < sibList.length; k2++) {
                        if (tNodes[sibList[k2]]) return sibList[k2];
                    }
                }
                // 最終 fallback: 親 (text 編集と区別したいので Phase 3 末尾)
                if (deleted.parentId && tNodes[deleted.parentId]) return deleted.parentId;
            }
            // Phase 4: 最終手段 — target で children 配列が異なる (移動/順序変更)
            for (var idT3 in tNodes) {
                if (!Object.prototype.hasOwnProperty.call(tNodes, idT3)) continue;
                var on3 = oNodes[idT3];
                var tn3 = tNodes[idT3];
                if (!on3) continue;
                var tc = (tn3.children || []).join(',');
                var oc = (on3.children || []).join(',');
                if (tc !== oc) return idT3;
            }
        } catch (e) { /* fall through */ }
        return null;
    }

    /**
     * 折りたたまれた親をすべて展開してから対象ノードを focus する。
     * (undo/redo 後に diff ノードが collapse 配下で DOM に存在しない場合の対策)
     */
    function expandAncestorsAndFocus(nodeId) {
        var nodeForLog = model.getNode(nodeId);
        console.log('[Fractal:expandAncestorsAndFocus] nodeId=', nodeId, 'exists=', !!nodeForLog, 'text=', nodeForLog && nodeForLog.text, 'parentId=', nodeForLog && nodeForLog.parentId);
        if (!nodeForLog) return false;
        var changed = false;
        var current = model.getParent(nodeId);
        while (current) {
            console.log('[Fractal:expandAncestorsAndFocus]   ancestor', current.id, 'collapsed=', !!current.collapsed);
            if (current.collapsed) {
                current.collapsed = false;
                changed = true;
            }
            current = model.getParent(current.id);
        }
        if (changed) {
            console.log('[Fractal:expandAncestorsAndFocus] re-render due to expansion');
            renderTree();
        }
        focusNode(nodeId);
        var ae = document.activeElement;
        var ok = !!(ae && ae.classList && ae.classList.contains('outliner-text') &&
                  ae.dataset && ae.dataset.nodeId === nodeId);
        console.log('[Fractal:expandAncestorsAndFocus] focusNode result OK=', ok, 'activeEl=', ae && ae.tagName, ae && ae.className, 'data-node-id=', ae && ae.dataset && ae.dataset.nodeId);
        return ok;
    }

    function focusAfterUndoRedo(diffNodeId, savedFocus) {
        console.log('[Fractal:focusAfterUndoRedo] diffNodeId=', diffNodeId, 'savedFocus=', savedFocus, 'focusedNodeId=', focusedNodeId, 'rootIds=', model.rootIds);
        // ガントチャートの欄で Cmd+Z / Cmd+Shift+Z を押した（spec 20261210-1832）: focus は欄に残し、表示中の行の中から選び直す。
        // expandAncestorsAndFocus を通すと候補の祖先を全部開き、畳んだ状態まで保存し、focus を表の文字の編集へ移してしまう
        if (VIEW_MODE === 'database' && typeof OutlinerGantt !== 'undefined' && OutlinerGantt.isActive() && OutlinerGantt.hasFocus()) {
            var ganttCands = [savedFocus && savedFocus.nodeId, diffNodeId, focusedNodeId];
            for (var gc = 0; gc < ganttCands.length; gc++) {
                if (ganttCands[gc] && model.getNode(ganttCands[gc]) && OutlinerGantt.revealRow(ganttCands[gc], { focus: true })) { return; }
            }
            OutlinerGantt.focus();
            return;
        }
        // 最優先: snapshot 時点で記録した focus (nodeId + offset)。
        //   - target 復帰後のモデルにそのノードが存在することが条件。
        //   - これにより Enter / Opt+Enter の undo で「操作前にカーソルがあったノード」へ戻る。
        if (savedFocus && savedFocus.nodeId && model.getNode(savedFocus.nodeId)) {
            if (expandAncestorsAndFocus(savedFocus.nodeId)) {
                if (savedFocus.offset !== null && savedFocus.offset !== undefined) {
                    var nodeEl = treeEl.querySelector('.outliner-node[data-id="' + savedFocus.nodeId + '"]');
                    if (nodeEl) {
                        var textEl = nodeEl.querySelector('.outliner-text');
                        if (textEl) {
                            try { setCursorAtOffset(textEl, savedFocus.offset); } catch (e) {}
                        }
                    }
                }
                console.log('[Fractal:focusAfterUndoRedo] → success via savedFocus');
                return;
            }
        }
        if (diffNodeId && model.getNode(diffNodeId)) {
            if (expandAncestorsAndFocus(diffNodeId)) {
                console.log('[Fractal:focusAfterUndoRedo] → success via diffNodeId');
                return;
            }
        }
        if (focusedNodeId && model.getNode(focusedNodeId)) {
            if (expandAncestorsAndFocus(focusedNodeId)) {
                console.log('[Fractal:focusAfterUndoRedo] → success via focusedNodeId fallback');
                return;
            }
        }
        var flat = model.getFlattenedIds(true);
        console.log('[Fractal:focusAfterUndoRedo] → final fallback to first node:', flat[0]);
        if (flat.length > 0) { focusNode(flat[0]); }
    }

    /**
     * 新しい model（undo / redo の snapshot・外の変更・S3 同期の結果）に、今の表示の設定（表示モード・ガントチャートの目盛り）を
     * 残す。どれも undo・取り込みの対象にしない: 画面は今のモードのままなので、入ってきた viewMode（別のモードのときに取った
     * snapshot・古い版が保存して viewMode が落ちた内容）を model に入れると、次の保存で画面と違うモードが書かれる
     * （spec 20261207-1301 / L-20261109-view-mode-residue-on-switch）。呼ぶのは model を差し替える直前（今の model から読む）。
     * ガントチャートの欄を出すか（gantt.show）は、外の変更・S3 同期では今のまま（ほかの機械で出した・隠したのを、開いている画面に
     * 当てない）、undo / redo では snapshot のとおり（出す操作は列を足すので 1 回の undo — 列と一緒に戻す。spec 20261210-1832）
     * = opts.fromSnapshot
     */
    function keepViewSettings(next, opts) {
        var prevScale = (model && model.gantt) ? model.gantt.scale : undefined;
        var prevShow = (model && model.gantt) ? model.gantt.show : undefined;
        next.viewMode = VIEW_MODE;
        if (!next.gantt || typeof next.gantt !== 'object' || Array.isArray(next.gantt)) { next.gantt = {}; }
        if (prevScale) { next.gantt.scale = prevScale; } else { delete next.gantt.scale; }
        if (!(opts && opts.fromSnapshot)) {
            if (prevShow !== undefined) { next.gantt.show = prevShow; } else { delete next.gantt.show; }
        }
        return next;
    }
    function modelFromSnapshotKeepingView(snapshot) {
        return keepViewSettings(new OutlinerModel(JSON.parse(snapshot)), { fromSnapshot: true });
    }

    function undo() {
        // デバウンス中のスナップショットをフラッシュ。
        // pendingDebounceFocus を引き継いで、入力時の focus を保持したまま snapshot を取る。
        if (snapshotDebounceTimer) {
            clearTimeout(snapshotDebounceTimer);
            snapshotDebounceTimer = null;
            saveSnapshot(pendingDebounceFocus, 'edit');
            pendingDebounceFocus = null;
        }
        if (undoStack.length === 0) { console.log('[Fractal:undo] STACK EMPTY → return'); return; }
        isUndoRedo = true;
        // Bug fix: undo の syncToHostImmediate → host file write → file watcher echo →
        // applyExternalUpdate → saveBaseline で undoStack/redoStack が消える + DOM 焦点喪失。
        // markActivelyEditing で 1.5s の編集中扱いにし、echo を queue させる (連続 cmd+z 中の割り込み防止)。
        markActivelyEditing();
        var savedSearchValue = searchInput ? searchInput.value : '';
        var currentSnapshot = snapshotString();
        console.log('[Fractal:undo] start. stackLen=', undoStack.length, 'redoLen=', redoStack.length);
        try {
            var cur = JSON.parse(currentSnapshot);
            var nodeIds = Object.keys(cur.nodes || {});
            console.log('[Fractal:undo]   current nodes:', nodeIds.map(function(k){return k+'="'+(cur.nodes[k].text||'')+'"';}).join(' | '));
            for (var dbgI = undoStack.length - 1; dbgI >= 0 && dbgI >= undoStack.length - 5; dbgI--) {
                var sp = JSON.parse(undoStack[dbgI]);
                var nids = Object.keys(sp.nodes || {});
                console.log('[Fractal:undo]   stack['+dbgI+']:', nids.map(function(k){return k+'="'+(sp.nodes[k].text||'')+'"'+(sp.nodes[k].collapsed?'[c]':'');}).join(' | '));
            }
        } catch (e) {}
        // dedup loop: top === currentSnapshot を全部 pop。
        // dedup で **最後に消えた focus** を「直前の編集場所」として記録する。
        var dedupFocus = null;
        while (undoStack.length > 0 && undoStack[undoStack.length - 1] === currentSnapshot) {
            undoStack.pop();
            dedupFocus = undoFocusStack.pop() || dedupFocus;
            undoTypeStack.pop();
            console.log('[Fractal:undo] dedup pop, len=', undoStack.length);
        }
        if (undoStack.length === 0) {
            // 実 undo できる対象なし。focus を維持して、cursor 移動を発生させない。
            isUndoRedo = false;
            updateUndoRedoButtons();
            if (searchInput && searchInput.value !== savedSearchValue) {
                searchInput.value = savedSearchValue;
            }
            var aeKeep = document.activeElement;
            var stillOnNode = aeKeep && aeKeep.classList && aeKeep.classList.contains('outliner-text');
            if (!stillOnNode && focusedNodeId && model.getNode(focusedNodeId)) {
                focusNode(focusedNodeId);
            }
            return;
        }
        var currentFocusSnap = captureCurrentFocus();
        redoStack.push(currentSnapshot);
        redoFocusStack.push(currentFocusSnap);
        redoTypeStack.push('current');
        // spec 20261211-1033: 戻しても undo の外の列（DB リンク列を作った・消した）しか違わない snapshot は飛ばす（dbRelRestoreTarget）
        var dbrPrevCols = model.columns;
        var dbrTarget = dbRelRestoreTarget({ snapshot: undoStack.pop(), focus: undoFocusStack.pop(), type: undoTypeStack.pop() },
            undoStack, undoFocusStack, undoTypeStack, currentSnapshot, dbrPrevCols);
        var snapshot = dbrTarget.snapshot;
        var savedFocus = dbrTarget.focus;
        var savedType = dbrTarget.type;
        // 焦点復帰の優先度:
        //   - popped snapshot が 'action' (= 操作の事前 saveSnapshot) → savedFocus を使う
        //     (ユーザー期待: 操作前にカーソルがあったノードに戻る)
        //   - 'edit' / 'initial' → dedupFocus を優先 (= 直前 edit の入力位置)
        //     fallback として savedFocus
        var preferredFocus;
        if (savedType === 'action') {
            preferredFocus = savedFocus || dedupFocus;
        } else {
            preferredFocus = dedupFocus || savedFocus;
        }
        var diffNodeId = findDiffNodeIdInTarget(JSON.parse(snapshot), JSON.parse(currentSnapshot));
        console.log('[Fractal:undo] popped snapshot, will restore. diffNodeId=', diffNodeId, 'savedType=', savedType, 'preferredFocus=', preferredFocus);
        try {
            var snp = JSON.parse(snapshot);
            var sids = Object.keys(snp.nodes || {});
            console.log('[Fractal:undo]   restore-to nodes:', sids.map(function(k){return k+'="'+(snp.nodes[k].text||'')+'"'+(snp.nodes[k].collapsed?'[c]':'');}).join(' | '));
        } catch (e) {}
        model = dbrTarget.model;   // spec 20261211-1033: DB リンクの列を作った・消したのは undo の外（当て直してある）
        searchEngine = new OutlinerSearch.SearchEngine(model);
        renderTree();
        updateGanttToggleButton();   // spec 20261210-1832: ガントチャートの欄を出すかは snapshot のとおり（ボタンも合わせる）
        focusAfterUndoRedo(diffNodeId, preferredFocus);
        syncToHostImmediate();
        dbRelMoveTo(dbRelSeqOfSnapshot(snapshot));   // spec 20261211-1033: 戻した操作の DB リンクの付け外しを逆に送る
        isUndoRedo = false;
        updateUndoRedoButtons();
        // 検索ボックスの値を強制復元 (undo/redo の対象から外す)
        if (searchInput && searchInput.value !== savedSearchValue) {
            searchInput.value = savedSearchValue;
            updateSearchClearButton();
        }
    }

    function redo() {
        if (redoStack.length === 0) { return; }
        isUndoRedo = true;
        // Bug fix: undo() と同じく markActivelyEditing で echo applyExternalUpdate を 1.5s 遅延
        markActivelyEditing();
        // 検索ボックスは undo/redo 対象から外す: 値を保存して終了時に強制復元
        var savedSearchValue = searchInput ? searchInput.value : '';
        var currentSnapshot = snapshotString();
        // top が現在と同じ snapshot は冗長 → 全部捨てる (連続 dedup)
        while (redoStack.length > 0 && redoStack[redoStack.length - 1] === currentSnapshot) {
            redoStack.pop();
            redoFocusStack.pop();
            redoTypeStack.pop();
        }
        if (redoStack.length === 0) {
            isUndoRedo = false;
            updateUndoRedoButtons();
            if (searchInput && searchInput.value !== savedSearchValue) {
                searchInput.value = savedSearchValue;
            }
            return;
        }
        var currentFocusSnap = captureCurrentFocus();
        undoStack.push(currentSnapshot);
        undoFocusStack.push(currentFocusSnap);
        undoTypeStack.push('current'); // redo 操作の現在状態 (後で undo でも可逆)
        // stack 整合のため focus・種類も pop だけはする (redo では savedFocus 使わない)。spec 20261211-1033: undo と同じく、
        // 進めても undo の外の列しか違わない snapshot は飛ばす
        var dbrPrevCols = model.columns;
        var dbrTarget = dbRelRestoreTarget({ snapshot: redoStack.pop(), focus: redoFocusStack.pop(), type: redoTypeStack.pop() },
            redoStack, redoFocusStack, redoTypeStack, currentSnapshot, dbrPrevCols);
        var snapshot = dbrTarget.snapshot;
        // 差分検出: redo 進む先 (snapshot) と 進む前 (currentSnapshot) の diff
        // diff: target = snapshot (移動先), other = currentSnapshot (移動元)
        // redo では「アクション後の自然な focus」が欲しいので diff ベースに戻す
        // (snapshot 時点の focus = 操作前の focus なので redo には合わない)
        var diffNodeId = findDiffNodeIdInTarget(JSON.parse(snapshot), JSON.parse(currentSnapshot));
        model = dbrTarget.model;   // spec 20261211-1033: undo と同じ（undo の外の列を当て直してある）
        searchEngine = new OutlinerSearch.SearchEngine(model);
        renderTree();
        updateGanttToggleButton();   // spec 20261210-1832: undo と同じ
        focusAfterUndoRedo(diffNodeId, null);
        syncToHostImmediate();
        dbRelMoveTo(dbRelSeqOfSnapshot(snapshot));   // spec 20261211-1033: やり直した操作の DB リンクの付け外しをもう一度送る
        isUndoRedo = false;
        updateUndoRedoButtons();
        // 検索ボックスの値を強制復元
        if (searchInput && searchInput.value !== savedSearchValue) {
            searchInput.value = savedSearchValue;
            updateSearchClearButton();
        }
    }

    // --- 初期化 ---

    var i18n = window.__outlinerMessages || {};

    // 検索モードアイコン (Lucide風SVG)
    var ICON_TREE_MODE = '<svg xmlns="http://www.w3.org/2000/svg" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12h-8"/><path d="M21 6H8"/><path d="M21 18h-8"/><path d="M3 6v4c0 1.1.9 2 2 2h3"/><path d="M3 10v6c0 1.1.9 2 2 2h3"/></svg>';
    var ICON_FOCUS_MODE = '<svg xmlns="http://www.w3.org/2000/svg" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><circle cx="12" cy="12" r="6"/><circle cx="12" cy="12" r="2"/></svg>';
    var ICON_COL_MENU = '<svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>';
    var ICON_MENU = '<svg xmlns="http://www.w3.org/2000/svg" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="5" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="12" cy="19" r="1"/></svg>';
    // outliner の表示の履歴（スコープ・検索）の Back / Forward。Notes パネルの Recent の Back / Forward（< >）と見分けるため ← →（Lucide arrow-left / right）
    var ICON_NAV_BACK = '<svg xmlns="http://www.w3.org/2000/svg" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m12 19-7-7 7-7"/><path d="M19 12H5"/></svg>';
    var ICON_NAV_FORWARD = '<svg xmlns="http://www.w3.org/2000/svg" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12h14"/><path d="m12 5 7 7-7 7"/></svg>';
    // Phase F3: outliner / table view 切替アイコン
    // 表示モードのタグのボタン（[Database Mode ⇄]）の切替アイコン。モードごとに替えず 1 つ（lucide arrow-left-right）
    var ICON_SWITCH_MODE = '<svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 3 4 7l4 4"/><path d="M4 7h16"/><path d="m16 21 4-4-4-4"/><path d="M20 17H4"/></svg>';
    // タスクモード: チェックボックス square + check
    var ICON_TASK_MODE = '<svg xmlns="http://www.w3.org/2000/svg" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="9 11 12 14 22 4"/><path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11"/></svg>';
    // フィルタ: 漏斗 (active 時 fill あり)
    var ICON_FILTER_ALL = '<svg xmlns="http://www.w3.org/2000/svg" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="22 3 2 3 10 12.46 10 19 14 21 14 12.46 22 3"/></svg>';
    var ICON_FILTER_ACTIVE = '<svg xmlns="http://www.w3.org/2000/svg" width="13" height="13" viewBox="0 0 24 24" fill="currentColor" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="22 3 2 3 10 12.46 10 19 14 21 14 12.46 22 3"/></svg>';
    // アーカイブ: 箱
    var ICON_ARCHIVE = '<svg xmlns="http://www.w3.org/2000/svg" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="3" width="20" height="5" rx="1"/><path d="M4 8v11a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8"/><line x1="10" y1="12" x2="14" y2="12"/></svg>';

    function init(data, outFileKey) {
        host = window.outlinerHostBridge;
        model = new OutlinerModel(data);
        searchEngine = new OutlinerSearch.SearchEngine(model);
        rawDataExtras = captureRawDataExtras(data);
        if (outFileKey) {
            currentOutFileKey = outFileKey;
        }
        // Mindmap Mode (sprint 20260701-122355): model が復元した viewMode を runtime に同期。
        // 旧 .out は 'outliner'。table/mindmap を永続化していれば復元する (decision-persistence)。
        VIEW_MODE = OutlinerModel.normalizeViewMode(model.viewMode);
        // spec 20261210-1832: 開いたファイルの欄の列は、次のデータベースビューの描画で足す（ensureGanttColumns）
        ganttColumnsDue = true;
        // 20261106-1700: 前の model のセル選択は持ち越さない（table の初期化の focus = D11 で選び直す）
        tableSel = null;
        tableSelEl = null;

        // JSONから検索モードを復元
        if (data && data.searchFocusMode) {
            searchFocusMode = true;
        }
        // JSONからpageDirを復元
        if (data && data.pageDir) {
            pageDir = data.pageDir;
        }
        // JSONからimageDirを復元
        if (data && data.imageDir) {
            imageDir = data.imageDir;
        }
        // JSONからfileDirを復元
        if (data && data.fileDir) {
            fileDir = data.fileDir;
        }
        // JSONからpinnedTagsを復元
        if (data && data.pinnedTags) {
            pinnedTags = data.pinnedTags;
        }
        // JSONからサイドパネル幅を復元
        // Notes mode: outline.note の note-level 値を最優先、無ければ .out の値、それも無ければ default
        // Standalone: .out の値のみ
        if (isNotesMode() && typeof window.__noteSidePanelWidth === 'number' && window.__noteSidePanelWidth > 0) {
            sidePanelWidthSetting = window.__noteSidePanelWidth;
        } else if (data && data.sidePanelWidth) {
            sidePanelWidthSetting = data.sidePanelWidth;
        }
        if (isNotesMode() && typeof window.__noteSidePanelOutlineWidth === 'number' && window.__noteSidePanelOutlineWidth > 0) {
            sidePanelOutlineWidthSetting = window.__noteSidePanelOutlineWidth;
        } else if (data && data.sidePanelOutlineWidth) {
            sidePanelOutlineWidthSetting = data.sidePanelOutlineWidth;
        }

        treeEl = document.querySelector('.outliner-tree');

        searchInput = document.querySelector('.outliner-search-input');
        breadcrumbEl = document.querySelector('.outliner-breadcrumb');
        if (searchInput) { defaultSearchPlaceholder = searchInput.placeholder; }
        searchModeToggleBtn = document.querySelector('.outliner-search-mode-toggle');
        menuBtn = document.querySelector('.outliner-menu-btn');
        undoBtn = document.querySelector('.outliner-undo-btn');
        redoBtn = document.querySelector('.outliner-redo-btn');
        navBackBtn = document.querySelector('.outliner-nav-back-btn');
        navForwardBtn = document.querySelector('.outliner-nav-forward-btn');
        viewToggleBtn = document.querySelector('.outliner-view-toggle-btn');
        taskModeToggleBtn = document.querySelector('.outliner-task-mode-toggle-btn');
        taskFilterToggleBtn = document.querySelector('.outliner-task-filter-toggle-btn');
        archiveBtn = document.querySelector('.outliner-archive-btn');

        // ページタイトル
        pageTitleEl = document.querySelector('.outliner-page-title');
        pageTitleInput = document.querySelector('.outliner-page-title-input');
        if (pageTitleInput) {
            pageTitleInput.value = model.title || '';
            setupPageTitle();
        }

        // ボタンアイコン初期化
        if (searchModeToggleBtn) {
            updateSearchModeButton();
        }
        if (menuBtn) {
            menuBtn.innerHTML = ICON_MENU;
        }
        if (navBackBtn) {
            navBackBtn.innerHTML = ICON_NAV_BACK;
        }
        if (navForwardBtn) {
            navForwardBtn.innerHTML = ICON_NAV_FORWARD;
        }
        // undo / redo のアイコンは md の toolbar と同じ（LUCIDE_ICONS。editor-utils.js は outliner.js より先に読む）
        var mdIcons = window.__editorUtils ? window.__editorUtils.LUCIDE_ICONS : {};
        if (undoBtn) {
            undoBtn.innerHTML = mdIcons.undo || '';
        }
        if (redoBtn) {
            redoBtn.innerHTML = mdIcons.redo || '';
        }
        // spec 20261210-1832: データベースビューの「ガントチャートを表示」のボタン（表示モードのタグの右。テンプレートには置かず
        // ここで足す — 拡張・Notes・デスクトップ版・テストのハーネスのどの HTML でも同じ 1 つ。init が 2 回走っても 1 つ）
        ganttToggleBtn = ensureGanttToggleButton();
        if (viewToggleBtn) {
            updateViewToggleButton();
            // onclick 代入で冪等に（init が 2 回走ると addEventListener は二重になり、1 click で 2 つ先のモードへ進んでいた。
            // 下の task 3 ボタンと同じ扱い）
            viewToggleBtn.onclick = function () {
                setViewMode(nextViewMode(VIEW_MODE));
                updateViewToggleButton();
            };
        }
        updateGanttToggleButton();
        // task 3 ボタンは onclick 代入で冪等に配線する (sprint 20260727-024112 TASK-07)。
        // init() が複数回呼ばれる環境 (standalone test harness は build 時 + spec の initOutliner(data)
        // で 2 回) だと addEventListener は二重登録され、1 click で toggle が 2 回発火して元に戻る。
        // onclick は再 init で上書きされ常に 1 本 (production は init 1 回なので挙動不変)。
        // viewToggleBtn 等の他ボタンは本 sprint スコープ外 (mindmap で新規有効化する task 3 ボタン
        // のみ冪等化。既存挙動維持 — TASK-09)。
        if (taskModeToggleBtn) {
            taskModeToggleBtn.innerHTML = ICON_TASK_MODE;
            updateTaskModeButtons();
            taskModeToggleBtn.onclick = function () {
                toggleTaskMode();
            };
        }
        if (taskFilterToggleBtn) {
            taskFilterToggleBtn.onclick = function () {
                toggleTaskFilter();
            };
        }
        if (archiveBtn) {
            archiveBtn.innerHTML = ICON_ARCHIVE;
            archiveBtn.onclick = function () {
                archiveCompletedTasks();
            };
        }

        renderTree();
        setupSearchBar();
        setupDailyNavBar();
        setupPinnedSettingsButton();
        updatePinnedTagBar();
        setupKeyHandlers();
        setupContextMenu();
        setupHostMessages();
        setupTextSearchReplace();
        initSidePanel();
        setupResourceRootsFooter();

        // [K] iteration 29 / TASK-77: 初期 VIEW_MODE (mindmap で開いた場合) のヘッダー状態を反映。
        updateHeaderForViewMode();

        // 初期ベースライン（undoStackには入れない → ボタンdisabled）
        saveBaseline();
        // spec 20261211-1033-db-relations-two-way: この .out の DB リンクのつながりを頼む・古い形の列を移す（D7）
        dbRelOnModelLoaded(true);

        // FR-B06b: cmd 長押しショートカット HUD（outliner 面）。init() が複数回呼ばれても
        // ShortcutHud.init 内の window.__shortcutHudInitialized ガードで 1 個だけ。
        // notes は editor.js も 'md' で init を試みるが、二重 init ガードで先勝ちの 1 個になる
        //（outliner.js が先に init される順序なので notes/outliner では 'outliner' リストが出る）。
        if (typeof ShortcutHud !== 'undefined') {
            ShortcutHud.init(document, 'outliner');
        }
        // US-6b (TASK-12): HUD の mode を表示時に動的解決する resolver。
        // 優先順: sidepanel md open / notes md main pane 可視 → md、mindmap / table ビュー、
        // それ以外 → outliner。resolver は showHud() のたびに呼ばれる（切替に追随）。
        if (typeof window !== 'undefined') {
            window.__shortcutHudModeResolver = function() {
                try {
                    if (sidePanelEl && sidePanelEl.classList.contains('open')) { return 'md'; }
                    var mdPane = document.querySelector('.markdown-container');
                    if (mdPane && mdPane.style.display !== 'none' && mdPane.offsetParent !== null) { return 'md'; }
                    if (VIEW_MODE === 'mindmap') { return 'mindmap'; }
                    // データベースビューのガントチャートの欄に focus があるときは欄のキー（spec 20261210-1832）
                    if (VIEW_MODE === 'database' && typeof OutlinerGantt !== 'undefined' && OutlinerGantt.isActive() && OutlinerGantt.hasFocus()) { return 'gantt'; }
                    if (VIEW_MODE === 'database') { return 'database'; }
                } catch (err) { /* fallthrough */ }
                return 'outliner';
            };
        }

        // sprint 20260801-232943 (TASK-01): drag セッション終了の安全網。drop が webview に
        // 届かない終わり方（shift なし D&D・webview 外への drop・ESC キャンセル）でも
        // highlight を必ず解除する（clearDropZoneHighlight はモジュールスコープに定義）。
        // 冪等配線: init() が複数回呼ばれる環境（standalone harness）で二重登録しない
        //（taskModeToggleBtn の onclick 冪等化と同じ理由。production は init 1 回で挙動不変）。
        if (!window.__fractalDropSafetyWired) {
            window.__fractalDropSafetyWired = true;
            // TASK-04: highlight + dropIndicator の両系統を消す（片系統漏れの対称化）
            window.addEventListener('dragend', clearAllDropVisualsAndResolution);
            window.addEventListener('drop', clearAllDropVisuals, true);
        }

        // sprint 20260801-232943 (TASK-02, 症状 B): files drop の capture 先取り。
        // node 内の contenteditable テキスト要素上に drop すると、ブラウザの contenteditable
        // 既定処理や stopPropagation 系のリスナーに吸われて node/tree の bubble drop handler に
        // 届かないことがある（shift+D&D の低成功率の一因）。capture phase で files drop を
        // 一元処理し、最も近い node（.outliner-node）を target として handleFilesDrop へ委譲する。
        // 既存 node reorder（dragState あり）と非 files drop は従来経路のまま（ここでは触らない）。
        // 冪等配線（element フラグ）: 二重登録すると 1 drop で import が 2 回飛ぶ。
        if (!treeEl.__fractalDropCaptureWired) {
            treeEl.__fractalDropCaptureWired = true;
            treeEl.addEventListener('drop', function(e) {
                if (VIEW_MODE === 'mindmap') { return; }
                if (dragState) { return; } // node reorder は既存経路
                // FR-TF-14 (§4i(3) 2026-08-10): tree md item も files drop と同じ位置解決経路で受ける
                //（旧: rootIds 先頭固定。node 上に補助線を出す以上、drop もその位置に従う）。
                var isTreeMdDrop = isTreeMdDragEvent(e);
                // FR-TF-05a (§4d): ツリー file item drop も files drop と同じ位置解決経路で受ける。
                var isTreeFileDrop = isTreeFileDragEvent(e);
                var isTreeCanvasDrop = isTreeCanvasDragEvent(e);   // spec 20261208-1235-canvas-as-attachment D8
                // FR-TF-20 (§4n): md 📎 file リンク / subpage リンクの drop も同じ位置解決経路で受ける。
                var isMdFlDrop = isMdFileLinkDragEvent(e);
                var isMdSpDrop = !isMdFlDrop && isMdSubpageDragEvent(e);
                var isFvDrop = isFolderViewEntryDragEvent(e);   // 2026-09-05 R28: linkedfd の entry → outliner 面
                var isLinkOnlyDrop = isLinkOnlyDragEvent(e);   // spec 20261207-0012: リンクだけの D&D（検索結果のファイル名）
                if (!isAnyFilesDragEvent(e) && !isTreeFileDrop && !isTreeMdDrop && !isTreeCanvasDrop && !isMdFlDrop && !isMdSpDrop && !isFvDrop && !isLinkOnlyDrop) { return; }
                e.preventDefault();
                e.stopPropagation(); // bubble 段の既存 handler との重複処理を防ぐ（本 handler が一元処理点）
                clearDropZoneHighlight();
                // 注: removeDropIndicator は lastDropResolution も破棄するため、
                // resolution の consume（下）より後に呼ぶ（順序契約）
                var nodeEl = e.target && e.target.closest ? e.target.closest('.outliner-node') : null;
                var targetId = null;
                var pos = 'root-end';
                var imageDrop = null;   // spec 20261207-0013: 画像の付き方（余白 = root の末尾は null = 今までどおり新しいノード）
                var linkInto = false;   // spec 20261207-0012: リンクをそのノードの文字に入れるか（中央の帯。画像の付き方と同じく射影の前に決める）
                if (nodeEl && nodeEl.dataset && nodeEl.dataset.id) {
                    targetId = nodeEl.dataset.id;
                    var rect = nodeEl.getBoundingClientRect();
                    var y = e.clientY - rect.top;
                    var h = rect.height;
                    pos = (y < h * 0.25) ? 'before' : (y > h * 0.60) ? 'after' : 'child';
                    // ノードの上（中央）= そのノードに付ける（D1）/ 上下（あいだ）= 📎 の兄弟（D2）。
                    // 下の after の射影（先頭の子の位置 = 'child'）より前の帯で決める（あいだに落としたのはノードに付けない）
                    imageDrop = fileDropImageMode(pos);
                    linkInto = pos === 'child';
                    // sprint 20260802-010347 (FR-DII-02/03): after の depth 選択結果を
                    // targetNodeId/position へ射影（bridge/host シグネチャ不変）。
                    // 例: 祖先 anc の直後 = targetId=anc, pos='after' / target の子 = pos='child'
                    if (pos === 'after') {
                        var resolvedF = consumeDropResolution(targetId, 'after');
                        if (resolvedF && resolvedF.asChildOfTarget) {
                            pos = 'child';
                        } else if (resolvedF && resolvedF.beforeId) {
                            targetId = resolvedF.beforeId;
                            pos = 'after';
                        }
                    }
                }
                removeDropIndicator();
                // §4-2 rev2（TASK-45）: md + file の**混在**は両 MIME を seq 順に結合して結合 bridge を 1 回
                //（先勝ち分岐は file を無音で落とし、per-kind 2 回は件数ゲートが種別ごとに割れる）
                // spec 20261207-0012: リンクだけの印があれば先に（ファイルは動かさない — 取り込み・所有の移し替えへ落とさない）
                if (isLinkOnlyDrop) {
                    handleLinkOnlyDrop(e, targetId, pos, linkInto);
                } else if (isFvDrop) {
                    handleFolderViewEntriesDrop(e, targetId, pos);
                } else if (isTreeCanvasDrop) {
                    handleTreeCanvasDrop(e, targetId, pos);   // キャンバスが入っていれば md / 添付と混ざっても結合 batch 1 回
                } else if (isTreeMdDrop && isTreeFileDrop) {
                    handleTreeItemsMixedDrop(e, targetId, pos);
                } else if (isTreeMdDrop) {
                    handleTreeMdDrop(e, targetId, pos);
                } else if (isTreeFileDrop) {
                    handleTreeFileDrop(e, targetId, pos);
                } else if (isMdFlDrop) {
                    handleMdFileLinkDrop(e, targetId, pos);
                } else if (isMdSpDrop) {
                    handleMdSubpageDrop(e, targetId, pos);
                } else if (isFilesDragEvent(e)) {
                    handleFilesDrop(e, targetId, pos, imageDrop);
                } else {
                    handleVscodeUrisDrop(e, targetId, pos, imageDrop);
                }
            }, true);
        }

        // D&D: treeEl全体のdragover/drop（空エリアへのドロップ対応）
        treeEl.addEventListener('dragover', function(e) {
            // FR-MM-FD: mindmap モードでは同じ treeEl に mindmap-interactions の drop リスナーが付き、
            //   node ターゲット + before/after/child で扱う。outliner の tree-level（root-end）は
            //   mindmap では発火させない（二重発火 → targetNodeId=null で誤ノード化を防ぐ）。
            if (VIEW_MODE === 'mindmap') { return; }
            // FR-B08: ファイルツリー md item のドラッグを受理（preventDefault しないと drop が発火しない）
            // spec 20261208-1235-canvas-as-attachment D8: ツリーのキャンバスも
            if (isTreeMdDragEvent(e) || isTreeCanvasDragEvent(e)) {
                e.preventDefault();
                e.dataTransfer.dropEffect = 'copy';
                treeEl.classList.add('outliner-tree-drop-zone-active');
                return;
            }
            // FR-TF-05a (§4d): ファイルツリー file item のドラッグも受理（同上・drop 発火のため）
            if (isTreeFileDragEvent(e)) {
                e.preventDefault();
                e.dataTransfer.dropEffect = 'copy';
                treeEl.classList.add('outliner-tree-drop-zone-active');
                return;
            }
            // FR-TF-20 (§4n): md 📎 file リンク / subpage リンクのドラッグも受理（同上）
            // spec 20261207-0012: リンクだけの D&D（検索結果のファイル名）も受理
            if (isMdFileLinkDragEvent(e) || isMdSubpageDragEvent(e) || isFolderViewEntryDragEvent(e) || isLinkOnlyDragEvent(e)) {   // 2026-09-05 R28: linkedfd entry も受理
                e.preventDefault();
                e.dataTransfer.dropEffect = 'copy';
                treeEl.classList.add('outliner-tree-drop-zone-active');
                return;
            }
            // Files D&D (Finder or VSCode Explorer) has priority
            if (isAnyFilesDragEvent(e)) {
                e.preventDefault();
                treeEl.classList.add('outliner-tree-drop-zone-active');
                return;
            }
            // Existing node reorder D&D
            if (!dragState) { return; }
            e.preventDefault();
        });
        treeEl.addEventListener('drop', function(e) {
            // FR-MM-FD: mindmap では mindmap-interactions の drop リスナーが扱う（上記 dragover と同理由）。
            if (VIEW_MODE === 'mindmap') { return; }
            // 2026-09-05 R28: linkedfd の entry → 余白 = root 末尾
            if (isFolderViewEntryDragEvent(e)) {
                e.preventDefault();
                clearDropZoneHighlight();
                removeDropIndicator();
                handleFolderViewEntriesDrop(e, null, 'root-end');
                return;
            }
            // Files D&D: distinguish Finder (Files type) vs VSCode Explorer (uri-list type)
            if (isFilesDragEvent(e)) {
                // Finder path
                e.preventDefault();
                clearDropZoneHighlight();
                removeDropIndicator();
                handleFilesDrop(e, null, 'root-end');
                return;
            }
            if (isVscodeUriDragEvent(e)) {
                // VSCode Explorer path (v12 拡張)
                e.preventDefault();
                clearDropZoneHighlight();
                removeDropIndicator();
                handleVscodeUrisDrop(e, null, 'root-end');
                return;
            }
            // Existing node reorder D&D
            if (!dragState) { return; }
            if (e.target === treeEl) {
                e.preventDefault();
                var lastRootId = model.rootIds.length > 0 ? model.rootIds[model.rootIds.length - 1] : null;
                var movedId = dragState.nodeId;
                // FR-OMV-01: 余白 drop（root 末尾）も複数選択を全件移動する（node 行 drop と同型の 4 セル目）。
                var rootMoveIds = internalMoveIds(movedId);
                // ★ reviewer iteration 1 FINDING-DC-1: この経路には node 側の拒否ガード（targetId 基準）が
                //   存在しない。**既に rootIds の末尾に同じ順で並んでいる集合**の drop は結果が完全に同じ
                //   （視覚も model も no-op）なので、`saveSnapshot()` も `moveNode` も行わず終了する。
                //   Cmd+A 全選択（FR-MSEL-06）の drop がその典型 — 無駄な N 回 splice と
                //   無駄な undo エントリを作らない（NFR-OMV-02）。
                if (isAlreadyRootTail(rootMoveIds)) {
                    dragState.nodeEl.classList.remove('is-dragging');
                    dragState = null;
                    removeDropIndicator();
                    return;
                }
                saveSnapshot();
                for (var mi = 0; mi < rootMoveIds.length; mi++) {
                    model.moveNode(rootMoveIds[mi], null, mi === 0 ? lastRootId : rootMoveIds[mi - 1]);
                }
                dragState.nodeEl.classList.remove('is-dragging');
                dragState = null;
                removeDropIndicator();
                renderTree();
                focusNode(movedId);
                scheduleSyncToHost();
            }
        });
        treeEl.addEventListener('dragleave', function(e) {
            // sprint 20260801-232943 (TASK-01): 旧 `e.target === treeEl` 限定だと、カーソルが
            // node 子要素上にあるまま tree 外へ出たとき解除されない（症状 A の一因）。
            // 「tree の外に出た」= relatedTarget が tree に含まれない（null = webview 外も含む）で判定。
            if (!e.relatedTarget || !treeEl.contains(e.relatedTarget)) {
                clearDropZoneHighlight();
            }
        });

        // ---------------------------------------------------------------------
        // FR-MSC-01 (sprint 20260901-075849 / 裁定 R30): Cmd/Ctrl+Click の複数選択を
        // **行のどこを掴んでも** 効かせる。
        //
        // 従来は `.outliner-text` の mousedown だけが toggleNodeSelection() を呼んでいたため、
        // bullet / checkbox / subtext / scope ボタン / 画像サムネ / table の非 outline cell を
        // cmd+click すると
        //   - 選択トグルが走らない（選択色が付かない = ユーザー報告「色がつかない」）
        //   - 代わりに widget 側の click が発火して focus が移り is-focused（水色）になる
        //     （報告「青色になることもある」。checkbox なら値まで変わってしまう）
        // という取りこぼしがあった。mousedown / click の **capture 段階**で先取りし、
        // 行 widget に届く前に選択トグルへ振る（click も止めないと collapse / checkbox /
        // scope が後追いで発火する）。
        //
        // 除外（cmd+click に既存の別意味があるもの・裁定 R30）:
        //   - `.outliner-page-icon` … FR-CT-03「cmd+click = page md を新規タブで開く」
        //   - `.outliner-file-icon` … 添付ファイルを外部アプリで開く
        //   - `a[href]`            … リンクを開く（通常 click と同じ）
        //   - mindmap view          … 独自の選択系（mindmap-interactions）が持つ
        if (!treeEl.__fractalCmdSelectWired) {
            treeEl.__fractalCmdSelectWired = true;
            var _cmdSelectTargetId = function (e) {
                if (!(e.metaKey || e.ctrlKey) || e.shiftKey || e.altKey) { return null; }
                if (typeof e.button === 'number' && e.button !== 0) { return null; }
                if (VIEW_MODE === 'mindmap') { return null; }
                var t = e.target;
                if (!t || t.nodeType !== 1 || !t.closest) { return null; }
                if (t.closest('.outliner-page-icon, .outliner-canvas-icon, .outliner-file-icon, a[href]')) { return null; }   // canvas: spec 20261208-1235 D7
                // spec 20261211-1033 D8: 選んだ DB リンクのセルの chip の Cmd/Ctrl+クリック = 相手の行を新しいタブで（行の選択にしない）
                if (t.closest('.outliner-dblink-chip') && dbLinkChipJumpTarget(e)) { return null; }
                var nodeEl = t.closest('.outliner-node[data-id]');
                if (nodeEl && nodeEl.dataset.id) { return nodeEl.dataset.id; }
                var cellEl = t.closest('[data-node-id]');
                if (cellEl && cellEl.dataset.nodeId) { return cellEl.dataset.nodeId; }
                return null;
            };
            treeEl.addEventListener('mousedown', function (e) {
                var id = _cmdSelectTargetId(e);
                if (!id) { return; }
                // preventDefault: caret / focus を動かさない（編集位置は cmd+click で移らない）
                e.preventDefault();
                e.stopPropagation();
                toggleNodeSelection(id);
            }, true);
            treeEl.addEventListener('click', function (e) {
                if (!_cmdSelectTargetId(e)) { return; }
                // mousedown で選択トグル済み。後続の click（bullet=collapse / checkbox /
                // scope ボタン等）を行 widget に渡さない。
                e.preventDefault();
                e.stopPropagation();
                if (e.stopImmediatePropagation) { e.stopImmediatePropagation(); }
            }, true);
        }

        // 20261106-1700 D2: table のセル選択モード — 1 回のクリック = 選択（カーソルを置かない）/ ダブルクリック = 編集。
        // mousedown は capture 段で先取りする（セルの contenteditable に caret が入る前に止める）。修飾クリックは上の
        // Cmd/Ctrl+Click（行の選択）や Shift+Click（範囲）に任せる。冪等配線（init が複数回呼ばれる harness で二重登録しない）
        if (!treeEl.__fractalTableSelWired) {
            treeEl.__fractalTableSelWired = true;
            treeEl.addEventListener('mousedown', onTableCellMousedown, true);
            treeEl.addEventListener('dblclick', onTableCellDblclick);
            treeEl.addEventListener('focusin', onTableCellFocusin);
        }

        // FR-MSC-02（裁定 R31）: 選択トレースの入力側 hook。**選択が非空のときだけ** keydown / keyup /
        // mousedown を記録する（「cmd を離した瞬間に消える」の実機機序を webview 内で捕まえるため。
        // 記録は document capture 段で、他リスナーの stopPropagation に負けない位置に置く）。
        // オーバーレイ表示は Cmd/Ctrl+Shift+Alt+S でトグル（既定は非表示）。
        if (!window.__fractalSelTraceWired) {
            window.__fractalSelTraceWired = true;
            var _mods = function (e) {
                var m = [];
                if (e.metaKey) { m.push('meta'); }
                if (e.ctrlKey) { m.push('ctrl'); }
                if (e.shiftKey) { m.push('shift'); }
                if (e.altKey) { m.push('alt'); }
                return m.length ? '[' + m.join('+') + ']' : '[]';
            };
            var _short = function (el) {
                if (!el || el.nodeType !== 1) { return String(el); }
                var cls = (el.className && String(el.className).split(/\s+/)[0]) || '';
                return el.tagName.toLowerCase() + (cls ? '.' + cls : '');
            };
            document.addEventListener('keydown', function (e) {
                if ((e.metaKey || e.ctrlKey) && e.shiftKey && e.altKey
                    && (e.key === 's' || e.key === 'S' || e.code === 'KeyS')) {
                    e.preventDefault();
                    e.stopPropagation();
                    _selTracePush('trace', _selTraceToggle() ? 'overlay ON' : 'overlay OFF');
                    return;
                }
                if (selectedNodeIds.size > 0 || _selTraceEl) {
                    _selTracePush('keydown', "'" + e.key + "' " + _mods(e) + ' on ' + _short(document.activeElement));
                }
            }, true);
            document.addEventListener('keyup', function (e) {
                if (selectedNodeIds.size > 0 || _selTraceEl) {
                    _selTracePush('keyup', "'" + e.key + "' " + _mods(e));
                }
            }, true);
            document.addEventListener('mousedown', function (e) {
                if (selectedNodeIds.size > 0 || _selTraceEl) {
                    _selTracePush('mousedown', 'btn=' + e.button + ' ' + _mods(e) + ' on ' + _short(e.target));
                }
            }, true);
            window.addEventListener('blur', function () {
                if (selectedNodeIds.size > 0 || _selTraceEl) { _selTracePush('window', 'blur'); }
            });
            window.addEventListener('focus', function () {
                if (selectedNodeIds.size > 0 || _selTraceEl) { _selTracePush('window', 'focus'); }
            });
            document.addEventListener('visibilitychange', function () {
                if (selectedNodeIds.size > 0 || _selTraceEl) {
                    _selTracePush('document', document.hidden ? 'hidden' : 'visible');
                }
            });
            // テスト / 実機調査用のフック（overlay を開かなくても中身が読める）
            window.__fractalSelTrace = {
                get: function () { return _selTrace.slice(); },
                clear: function () { _selTrace.length = 0; _selTraceRender(); },
                toggleOverlay: function () { return _selTraceToggle(); },
                selectedIds: function () { var a = []; selectedNodeIds.forEach(function (i) { a.push(i); }); return a; }
            };
        }

        // v0.207.32: cursor 行 highlight - cell に focus 入った時に row 全体を is-focused にする
        // outline 列以外 (text / multiselect / date / datetime) からも setFocusedNode を呼ぶ
        treeEl.addEventListener('focusin', function(e) {
            var t = e.target;
            if (!t || t.nodeType !== 1) return;
            // outline cell の text は既存経路 (focusNodeEl 等) で setFocusedNode 済 → 重複ガード
            // それ以外の cell (text / multiselect / date) で focus 入った時に row 全体を highlight
            var cellEl = t.closest && t.closest('.outliner-cell-text, .outliner-cell-multiselect, .outliner-cell-date, .outliner-cell-dblink');
            if (cellEl) {
                var nodeId = cellEl.dataset.nodeId;
                if (nodeId) setFocusedNode(nodeId);
                return;
            }
            // outline 列内の text element に focus 入った時は既存 path で OK だが、
            // bullet click 等で .outliner-node 自体に focus が向く ed-case を保護
            var nodeEl = t.closest && t.closest('.outliner-node');
            if (nodeEl) {
                var nodeId2 = nodeEl.dataset.id;
                if (nodeId2) setFocusedNode(nodeId2);
            }
        });

        // 空の場合、最初のノードを追加
        if (model.rootIds.length === 0) {
            var firstNode = model.addNode(null, null, '');
            renderTree();
            focusNode(firstNode.id);
        } else {
            // 非空の場合、最初のノードにフォーカス
            // webviewが完全にレンダリングされるまで待つ
            setTimeout(function() {
                // 待つ 100ms の間にユーザーが node へ focus していたら奪わない（click した直後に先頭 node へ
                // カーソルが飛ぶ競走 — lesson L-20260829-g20。旧 DOM の node は renderTree で外れるので対象外）
                var ae = document.activeElement;
                if (ae && ae.closest && ae.closest('.outliner-node') && treeEl.contains(ae)) { return; }
                // 20261106-1700 D11: table は選択モード（最初の行の outline の列を選ぶ）。待つ間にセルを選んだ・
                // 編集を始めていたら奪わない
                if (VIEW_MODE === 'database') {
                    if (tableSel || (ae && treeEl.contains(ae))) { return; }
                    // ガントチャートの欄を押していた（バー・矢印を選んだ）ときも奪わない（spec 20261210-1832）
                    if (typeof OutlinerGantt !== 'undefined' && OutlinerGantt.isActive() && OutlinerGantt.hasFocus()) { return; }
                    selectTableRowOutlineCell(null);
                    return;
                }
                focusFirstVisibleNode();
            }, 100);
        }

        // v0.207.40: 初期 load 完了 = 現 model state は host/disk と一致 → flushSync の baseline 設定
        lastSentJson = serializeForSave();
    }

    // --- ドラッグ&ドロップ ヘルパー ---

    /** Check if drag event contains Files (OS file drop / Finder) */
    function isFilesDragEvent(e) {
        if (!e.dataTransfer) { return false; }
        if (Array.from(e.dataTransfer.types || []).indexOf('Files') >= 0) { return true; }
        // sprint 20260801-232943 (TASK-02): drop 時は環境により types に 'Files' が
        // 乗らないことがある（症状 B の一因）→ files 実体でフォールバック判定。
        // dragover 中は files が空のため従来どおり types 判定が効く（挙動不変）。
        return !!(e.dataTransfer.files && e.dataTransfer.files.length > 0);
    }

    /** Check if drag event contains VSCode Explorer URI list (v12 拡張) */
    function isVscodeUriDragEvent(e) {
        return e.dataTransfer && Array.from(e.dataTransfer.types || []).indexOf('application/vnd.code.uri-list') >= 0;
    }

    /** Check if drag event is any file drop (Finder OR VSCode Explorer) */
    function isAnyFilesDragEvent(e) {
        return isFilesDragEvent(e) || isVscodeUriDragEvent(e);
    }

    /**
     * spec 20261207-0013: ノードへのファイルの D&D で、画像の付き方（host の DropImageMode）を落とした帯から決める。
     * 中央（'child'）= 'attach'（そのノードの images に付ける — D1）/ 上下（'before' / 'after'）= 'file'（📎 の兄弟 — D2）。
     * mindmap・余白（root の末尾）はこれを使わない（imageDrop 無し = 今までどおり）。
     */
    function fileDropImageMode(pos) {
        return pos === 'child' ? 'attach' : 'file';
    }

    /** spec 20261207-0012-search-result-links: リンクだけの D&D（検索結果のファイル名 — batch-payload の LINK_ONLY_MIME） */
    function isLinkOnlyDragEvent(e) {
        var bp = window.__batchPayload;
        return !!(e && bp && typeof bp.hasLinkOnlyDrag === 'function' && bp.hasLinkOnlyDrag(e.dataTransfer));
    }

    /**
     * spec 20261207-0012 D1: リンクだけの D&D → In-App リンクを貼ったときと同じ形（node の文字の `[title](fractal://…)`）。
     * - ノードの上（中央の帯 = intoNode）: そのノードの文字の末尾に足す（貼り付けと同じく文字の中のリンク。前に空白 1 つ）
     * - ノードの上下（あいだ）・余白: リンクだけを文字にした新しいノード（位置は dropFilesResult と同じ規約 = applyFolderImportResultAt）
     * ファイルは動かさない・複製しない（host へは何も送らない）。1 回の D&D = undo 1 回
     */
    function handleLinkOnlyDrop(e, targetNodeId, position, intoNode) {
        var bp = window.__batchPayload;
        var links = (bp && typeof bp.readLinkOnlyDrag === 'function') ? (bp.readLinkOnlyDrag(e.dataTransfer) || []) : [];
        if (links.length === 0) { return; }
        var linkMds = links.map(function(l) { return bp.inAppLinkMarkdown(l.title, l.url); });
        var target = targetNodeId ? model.getNode(targetNodeId) : null;
        saveSnapshot();
        var focusId;
        if (intoNode && target) {
            var cur = target.text || '';
            model.updateText(target.id, cur + (cur && !/\s$/.test(cur) ? ' ' : '') + linkMds.join(' '));
            focusId = target.id;
        } else {
            focusId = applyFolderImportResultAt(target ? target.id : null, target ? position : 'root-end',
                linkMds.map(function(md) { return { kind: 'text', name: md }; }));
        }
        renderTree();
        if (focusId) { focusNode(focusId); }
        scheduleSyncToHost();
    }

    /** 2026-09-05 R28: linkedfd（folder view）の entry drag（payload = linkedfd 面の dragstart が積む `x-fractal-folderview-entry`） */
    function isFolderViewEntryDragEvent(e) {
        return !!(e && e.dataTransfer && Array.from(e.dataTransfer.types || []).indexOf('application/x-fractal-folderview-entry') >= 0);
    }

    /**
     * 2026-09-05 R28: linkedfd の entry（file / dir・複数可）→ outliner 面の drop 位置へ。
     * 「Outliner に送る」と同一経路（host `sendFolderViewToOutliner`。closure 抑止・件数ゲート・随伴転送）で、
     * outFileId は null（= 開いている .out）、targetNodeId / position で drop 位置に入る（host は importFolderResult + position を返す）。
     * bridge は同一 document の notesHostBridge（notes 面限定。standalone .out に linkedfd は無い）。
     */
    function handleFolderViewEntriesDrop(e, targetNodeId, position) {
        var raw = '';
        try { raw = e.dataTransfer.getData('application/x-fractal-folderview-entry') || ''; } catch (err) { raw = ''; }
        if (!raw) { return; }
        var payload = null;
        try { payload = JSON.parse(raw); } catch (err) { return; }
        applyFolderViewEntries(payload, targetNodeId, position);
    }

    /**
     * linkedfd の entry payload を outliner に取り込む（DataTransfer 非依存の seam）。
     *
     * FR-CBD-02（sprint 20260906-095357）で **D&D と clipboard の共有点**として切り出した。
     * 元の `handleFolderViewEntriesDrop` の DataTransfer 依存は `getData` の 2 行だけだったので、
     * payload オブジェクトを受け取る形にして両経路から呼ぶ（規則を複製しない）。
     *
     * 受ける payload の形は 2 系統:
     *   - D&D（`x-fractal-folderview-entry`）: 単一 `{relPath}` / 複数 `{v:1, items:[{relPath}]}`
     *   - clipboard（`data-fractal-fv-clip`）: `{v:1, folderLinkId, relPaths:[string]}`
     *
     * 🔴 **host 入口 `sendFolderViewToOutliner` は 1 行も変えない**（HM-8）。
     *    件数ゲート・確認 modal・集計通知 1 回・closure 抑止・随伴転送は既存入口の共有で自動継承する。
     */
    function applyFolderViewEntries(payload, targetNodeId, position) {
        if (!payload) { return false; }
        var rels = [];
        var linkId = payload.folderLinkId;
        if (Array.isArray(payload.relPaths)) {
            // clipboard 形式（識別子のみ）
            for (var k = 0; k < payload.relPaths.length; k++) {
                if (typeof payload.relPaths[k] === 'string') { rels.push(payload.relPaths[k]); }
            }
        } else {
            var items = (window.__batchPayload && typeof window.__batchPayload.extractBatchItems === 'function')
                ? window.__batchPayload.extractBatchItems(payload) : [payload];
            linkId = linkId || (items[0] && items[0].folderLinkId);
            for (var i = 0; i < items.length; i++) {
                if (items[i] && items[i].relPath !== undefined) { rels.push(items[i].relPath); }
            }
        }
        var nb = window.notesHostBridge;
        if (!linkId || rels.length === 0 || !nb || typeof nb.sendFolderViewToOutliner !== 'function') { return false; }
        nb.sendFolderViewToOutliner(linkId, rels, null, targetNodeId, position);
        return true;
    }

    /**
     * clipboard に linkedfd の payload（F）が載っているか（FR-CBD-02 / DOM-ClipPayload）。
     *
     * 🔴 `e.clipboardData.getData()` を **await の前に同期で読み切る**（HM-6）。
     *    `navigator.clipboard.readText()` は使わない — ハーネス（素の Chromium）では通るが
     *    実 VS Code webview では `clipboard-read` が下りず「TC green / 実機で無反応」になる。
     */
    function hasFvClipPayload(clipboardData) {
        if (!clipboardData) { return null; }
        var html = '';
        try { html = clipboardData.getData('text/html') || ''; } catch (err) { return null; }
        if (!html) { return null; }
        var m = html.match(/data-fractal-fv-clip="([^"]*)"/);
        if (!m) { return null; }
        try {
            var meta = JSON.parse(decodeURIComponent(m[1]));
            return (meta && Array.isArray(meta.relPaths) && meta.relPaths.length > 0 && meta.folderLinkId) ? meta : null;
        } catch (err) { return null; }
    }

    /** FR-B08 (sprint 20260804-145603): Notes ファイルツリーの md item ドラッグ
     *  （notes-file-panel.js dragstart が application/x-fractal-tree-md を setData）。
     *  drop 受理は notesImportMdIntoOut（既存 v0.207.77 経路 = h1→node text・page 添付・
     *  ツリーから md エントリ除去）へ委譲する。 */

    var TREE_MD_MIME = 'application/x-fractal-tree-md';
    function isTreeMdDragEvent(e) {
        return !!(e.dataTransfer && Array.from(e.dataTransfer.types || []).indexOf(TREE_MD_MIME) >= 0);
    }
    function handleTreeMdDrop(e, targetNodeId, position) {
        var raw = '';
        try { raw = e.dataTransfer.getData(TREE_MD_MIME) || ''; } catch (err) { /* ignore */ }
        if (!raw) return;
        var payload = null;
        try { payload = JSON.parse(raw); } catch (err) { return; }
        // FR-MSEL-04 (§4-1): 複数選択（`{v:1,items:[…]}`）と単一（`{id}`）の両方を読む
        var mdIds = window.__batchPayload.extractBatchIds(payload);
        if (mdIds.length === 0) return;
        var notesBridgeForMd = window.notesHostBridge;
        var outFileId = (typeof notesFilePanel !== 'undefined' && notesFilePanel.getCurrentOutFileId)
            ? notesFilePanel.getCurrentOutFileId() : null;
        if (!notesBridgeForMd || !notesBridgeForMd.notesImportMdIntoOut || !outFileId) return;
        // FR-TF-14 (§4i(3) 2026-08-10): drop 位置（補助線の位置）を渡す。省略時は host 側が
        // 従来どおり rootIds 先頭 unshift（後方互換 — tree 内 md→out item の中央 50% 経路）。
        // 複数は **選択順に平らな兄弟 node ×N**（まとめ役 node を作らない = FR-MSEL-04 の裁定）。
        //
        // 🔴 NFR-MSEL-02 (TASK-35): 複数は **配列 bridge を 1 回**呼ぶ。ここで N 回ループすると
        // host 側の件数ゲート（checkBatchLimit）を構造的に迂回する（reviewer iteration 2 SEC-3）。
        // outliner 宛ては host が 1 件ごとに .out 全体を read→parse→write するので N 件で O(N²) I/O。
        var mdTargets = mdIds.filter(function(id) { return id !== outFileId; }); // 自分自身へは無意味
        if (mdTargets.length === 0) return;
        if (mdTargets.length === 1) {
            notesBridgeForMd.notesImportMdIntoOut(mdTargets[0], outFileId, targetNodeId || null, position || null);
            return;
        }
        if (typeof notesBridgeForMd.notesImportMdIntoOutBatch === 'function') {
            notesBridgeForMd.notesImportMdIntoOutBatch(mdTargets, outFileId, targetNodeId || null, position || null);
        }
    }

    /** FR-TF-05a (sprint 20260809-031217, §4d :92): Notes ファイルツリーの file item ドラッグ
     *  （notes-file-panel.js dragstart が application/x-fractal-tree-file を setData・payload {id}）。
     *  drop 受理は tree-md と対称で notesImportTreeFileAtPosition へ委譲する。ただし md（rootIds 先頭固定）
     *  と違い file は挿入位置を持つため、files drop と同じ before/after/child 解決結果
     *  （targetNodeId / position）を bridge へ渡す（host が dropFilesResult 互換で node 化する）。 */
    var TREE_FILE_MIME = 'application/x-fractal-tree-file';
    function isTreeFileDragEvent(e) {
        return !!(e.dataTransfer && Array.from(e.dataTransfer.types || []).indexOf(TREE_FILE_MIME) >= 0);
    }
    function handleTreeFileDrop(e, targetNodeId, position) {
        var raw = '';
        try { raw = e.dataTransfer.getData(TREE_FILE_MIME) || ''; } catch (err) { /* ignore */ }
        if (!raw) return;
        var payload = null;
        try { payload = JSON.parse(raw); } catch (err) { return; }
        // FR-MSEL-04 (§4-1): 複数選択と単一の両方を読む
        var fileIds = window.__batchPayload.extractBatchIds(payload);
        if (fileIds.length === 0) return;
        var notesBridgeForFile = window.notesHostBridge;
        var outFileId = (typeof notesFilePanel !== 'undefined' && notesFilePanel.getCurrentOutFileId)
            ? notesFilePanel.getCurrentOutFileId() : null;
        if (!notesBridgeForFile || !notesBridgeForFile.notesImportTreeFileAtPosition || !outFileId) return;
        // 🔴 NFR-MSEL-02 (TASK-35): 複数は配列 bridge を 1 回（件数ゲートは host 側）
        if (fileIds.length === 1) {
            notesBridgeForFile.notesImportTreeFileAtPosition(
                fileIds[0], outFileId, targetNodeId || null, position || null);
            return;
        }
        if (typeof notesBridgeForFile.notesImportTreeFileAtPositionBatch === 'function') {
            notesBridgeForFile.notesImportTreeFileAtPositionBatch(
                fileIds, outFileId, targetNodeId || null, position || null);
        }
    }

    /** spec 20261208-1235-canvas-as-attachment D8: Notes ファイルツリーのキャンバスのドラッグ（notes-file-panel.js の dragstart が
     *  application/x-fractal-tree-canvas を setData — `{id}` / `{v:1, items}`）。drop は md の項目（→ page node）と同じ規則で、
     *  同じ note = ノードのキャンバスにしてツリーから外す（移動）/ 別の note = 複製（host — treeCanvasImportIntoOut）。
     *  1 件 = notesImportCanvasIntoOut、複数・md / 添付と混ざった = 結合 batch（notesImportTreeItemsBatch — 件数ゲートを合計で 1 回） */
    var TREE_CANVAS_MIME = 'application/x-fractal-tree-canvas';
    function isTreeCanvasDragEvent(e) {
        return !!(e.dataTransfer && Array.from(e.dataTransfer.types || []).indexOf(TREE_CANVAS_MIME) >= 0);
    }
    function handleTreeCanvasDrop(e, targetNodeId, position) {
        var rawC = '', rawMd = '', rawF = '';
        try { rawC = e.dataTransfer.getData(TREE_CANVAS_MIME) || ''; } catch (err) { /* ignore */ }
        try { rawMd = e.dataTransfer.getData(TREE_MD_MIME) || ''; } catch (err) { /* ignore */ }
        try { rawF = e.dataTransfer.getData(TREE_FILE_MIME) || ''; } catch (err) { /* ignore */ }
        var pC = null, pMd = null, pF = null;
        try { pC = rawC ? JSON.parse(rawC) : null; } catch (err) { pC = null; }
        try { pMd = rawMd ? JSON.parse(rawMd) : null; } catch (err) { pMd = null; }
        try { pF = rawF ? JSON.parse(rawF) : null; } catch (err) { pF = null; }
        window.__notesTreeCanvasDropConsumed = true;   // ツリーの dragend:「キャンバスを外した」の知らせを出さない（受け取った）
        var notesBridgeCv = window.notesHostBridge;
        var outFileIdCv = (typeof notesFilePanel !== 'undefined' && notesFilePanel.getCurrentOutFileId)
            ? notesFilePanel.getCurrentOutFileId() : null;
        if (!notesBridgeCv || !outFileIdCv) return;
        var bp = window.__batchPayload;
        var items = bp.mergeTreeItemsBySeq(bp.extractBatchItems(pMd), bp.extractBatchItems(pF), null, null, bp.extractBatchItems(pC))
            .filter(function(it) { return !(it.kind === 'md' && it.id === outFileIdCv); });
        if (items.length === 0) return;
        if (items.length === 1 && items[0].kind === 'canvas' && typeof notesBridgeCv.notesImportCanvasIntoOut === 'function') {
            notesBridgeCv.notesImportCanvasIntoOut(items[0].id, outFileIdCv, targetNodeId || null, position || null);
            return;
        }
        if (typeof notesBridgeCv.notesImportTreeItemsBatch === 'function') {
            notesBridgeCv.notesImportTreeItemsBatch(items, outFileIdCv, targetNodeId || null, position || null);
        }
    }

    /**
     * §4-2 rev2（TASK-45 / FR-MSEL-04 rev2）: note ツリーの**種別混在**選択（tree-md + tree-file が同じ
     * DataTransfer に載る）を受ける。両 payload を**同期で**読み（await を挟むと drag data store が
     * read-only mode を失う = NFR-NDA-03）、送り手が付けた `seq` で 1 本に結合して
     * **結合 bridge `notesImportTreeItemsBatch` を 1 回**呼ぶ。
     *   - 件数ゲート（NFR-MSEL-02）が **合計**に対して 1 回効く（per-kind 2 回だと 150 + 150 が素通り）
     *   - 選択順が種別を跨いで保たれる（md 群 → file 群 に分かれない）
     * 単一種別の複数選択は従来の per-kind batch（handleTreeMdDrop / handleTreeFileDrop）のまま。
     */
    function handleTreeItemsMixedDrop(e, targetNodeId, position) {
        var rawMd = '', rawFile = '';
        try { rawMd = e.dataTransfer.getData(TREE_MD_MIME) || ''; } catch (err) { /* ignore */ }
        try { rawFile = e.dataTransfer.getData(TREE_FILE_MIME) || ''; } catch (err) { /* ignore */ }
        var pMd = null, pFile = null;
        try { pMd = rawMd ? JSON.parse(rawMd) : null; } catch (err) { pMd = null; }
        try { pFile = rawFile ? JSON.parse(rawFile) : null; } catch (err) { pFile = null; }
        var notesBridgeMixed = window.notesHostBridge;
        var outFileIdMixed = (typeof notesFilePanel !== 'undefined' && notesFilePanel.getCurrentOutFileId)
            ? notesFilePanel.getCurrentOutFileId() : null;
        if (!notesBridgeMixed || typeof notesBridgeMixed.notesImportTreeItemsBatch !== 'function' || !outFileIdMixed) return;
        var items = window.__batchPayload.mergeTreeItemsBySeq(
            window.__batchPayload.extractBatchItems(pMd),
            window.__batchPayload.extractBatchItems(pFile)
        ).filter(function(it) { return !(it.kind === 'md' && it.id === outFileIdMixed); }); // 自分自身へは無意味
        if (items.length === 0) return;
        notesBridgeMixed.notesImportTreeItemsBatch(items, outFileIdMixed, targetNodeId || null, position || null);
    }

    /**
     * W11: ツリーの clipboard（`data-fractal-tree-clip`）を outliner へ貼る（D&D の handleTreeItemsMixedDrop と同じ宛先解決）。
     * 開いている .out 自身（kind 'md' でなく .out の id）が入っていても host が理由付きで数える。
     * @returns 処理した（= preventDefault 済み）か
     */
    function handleTreeClipPaste(e, nodeId) {
        var bp = window.__batchPayload;
        var notesBridgeClip = window.notesHostBridge;
        if (!e.clipboardData || !bp || typeof bp.readHtmlClipMeta !== 'function' || !notesBridgeClip
            || typeof notesBridgeClip.pasteTreeClip !== 'function') { return false; }
        var html = '';
        try { html = e.clipboardData.getData('text/html') || ''; } catch (err) { return false; }
        var meta = bp.readHtmlClipMeta(html, bp.TREE_CLIP_ATTR);
        if (!meta || !Array.isArray(meta.items) || meta.items.length === 0) { return false; }
        var outFileIdClip = (typeof notesFilePanel !== 'undefined' && notesFilePanel.getCurrentOutFileId)
            ? notesFilePanel.getCurrentOutFileId() : null;
        if (!outFileIdClip) { return false; }
        e.preventDefault();
        notesBridgeClip.pasteTreeClip({ items: meta.items, isCut: !!meta.isCut },
            { kind: 'outliner', outFileId: outFileIdClip, targetNodeId: nodeId, position: 'after' });
        return true;
    }

    /** FR-TF-20 (§4n 2026-08-10 再オープン⑤): md editor 内の 📎 file リンク / subpage リンクの
     *  drag を outliner でも受ける（従来は tree panel のみ受理 = マトリクス未実装セル）。
     *  drop 位置は tree-md/file と同じ before/after/child 解決に合流。cross-note は host §4l。 */
    var MD_FILELINK_MIME = 'application/x-fractal-md-filelink';
    var MD_SUBPAGE_MIME = 'application/x-fractal-md-subpage';
    function isMdFileLinkDragEvent(e) {
        return !!(e.dataTransfer && Array.from(e.dataTransfer.types || []).indexOf(MD_FILELINK_MIME) >= 0);
    }
    function isMdSubpageDragEvent(e) {
        return !!(e.dataTransfer && Array.from(e.dataTransfer.types || []).indexOf(MD_SUBPAGE_MIME) >= 0);
    }
    // W4: md の範囲選択から運んだ複数リンク（📎 / subpage 混在可）は seq 順に 1 本にして
    // importMdLinksIntoOutBatch を 1 回（host が 1 本の dropFilesResult にまとめる = 選択順に並ぶ）。
    // 1 件だけなら false（= 従来の単一経路）。mindmap 面も ctx 経由で同じ handler を通る
    function handleMdLinksBatchDrop(e, targetNodeId, position) {
        if (!window.__batchPayload || typeof window.__batchPayload.mergeMdLinksBySeq !== 'function') return false;
        var rawF = '', rawS = '';
        try { rawF = e.dataTransfer.getData(MD_FILELINK_MIME) || ''; } catch (err) { /* ignore */ }
        try { rawS = e.dataTransfer.getData(MD_SUBPAGE_MIME) || ''; } catch (err) { /* ignore */ }
        var pF = null, pS = null;
        try { pF = rawF ? JSON.parse(rawF) : null; } catch (err) { pF = null; }
        try { pS = rawS ? JSON.parse(rawS) : null; } catch (err) { pS = null; }
        var batch = window.__batchPayload.mergeMdLinksBySeq(pF, pS);
        if (batch.items.length < 2) return false;
        var bridgeB = window.notesHostBridge;
        var outFileIdB = (typeof notesFilePanel !== 'undefined' && notesFilePanel.getCurrentOutFileId)
            ? notesFilePanel.getCurrentOutFileId() : null;
        if (bridgeB && bridgeB.importMdLinksIntoOutBatch && outFileIdB && batch.sourceMdPath) {
            bridgeB.importMdLinksIntoOutBatch(batch, outFileIdB, targetNodeId || null, position || null);
        }
        return true;
    }
    function handleMdFileLinkDrop(e, targetNodeId, position) {
        if (handleMdLinksBatchDrop(e, targetNodeId, position)) return;
        var raw = '';
        try { raw = e.dataTransfer.getData(MD_FILELINK_MIME) || ''; } catch (err) { /* ignore */ }
        if (!raw) return;
        var payload = null;
        try { payload = JSON.parse(raw); } catch (err) { return; }
        if (!payload || !payload.href || !payload.sourceMdPath) return;
        var bridgeFL = window.notesHostBridge;
        var outFileIdFL = (typeof notesFilePanel !== 'undefined' && notesFilePanel.getCurrentOutFileId)
            ? notesFilePanel.getCurrentOutFileId() : null;
        if (!bridgeFL || !bridgeFL.importMdFileLinkIntoOut || !outFileIdFL) return;
        bridgeFL.importMdFileLinkIntoOut(payload, outFileIdFL, targetNodeId || null, position || null);
    }
    function handleMdSubpageDrop(e, targetNodeId, position) {
        if (handleMdLinksBatchDrop(e, targetNodeId, position)) return;
        var raw = '';
        try { raw = e.dataTransfer.getData(MD_SUBPAGE_MIME) || ''; } catch (err) { /* ignore */ }
        if (!raw) return;
        var payload = null;
        try { payload = JSON.parse(raw); } catch (err) { return; }
        if (!payload || !payload.href || !payload.sourceMdPath) return;
        var bridgeSP = window.notesHostBridge;
        var outFileIdSP = (typeof notesFilePanel !== 'undefined' && notesFilePanel.getCurrentOutFileId)
            ? notesFilePanel.getCurrentOutFileId() : null;
        if (!bridgeSP || !bridgeSP.importMdSubpageIntoOut || !outFileIdSP) return;
        bridgeSP.importMdSubpageIntoOut(payload, outFileIdSP, targetNodeId || null, position || null);
    }

    /** Classify dropped file by extension */
    function classifyDroppedFile(file) {
        // OL-19B 拡張: drawio 多重拡張子は前置判定で 'file' に丸める（filePath 添付経路へ）
        // outliner では .drawio (XML) も棄却ではなく filePath 添付として受け入れる（既存 OL-19B 「Import any files」原則）
        var lower = ((file && file.name) || '').toLowerCase();
        if (lower.endsWith('.drawio.svg') || lower.endsWith('.drawio.png')) return 'file';
        if (lower.endsWith('.drawio')) return 'file';
        var ext = (file.name.split('.').pop() || '').toLowerCase();
        if (ext === 'md') return 'md';
        if (['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'bmp'].indexOf(ext) >= 0) return 'image';
        return 'file';
    }

    /** Read file content by kind */
    function readFileByKind(file, kind) {
        return new Promise(function(resolve, reject) {
            var reader = new FileReader();
            reader.onerror = function() { reject(reader.error); };
            if (kind === 'md') {
                reader.onload = function() { resolve({ content: reader.result }); };
                reader.readAsText(file);
            } else if (kind === 'image') {
                reader.onload = function() { resolve({ dataUrl: reader.result }); };
                reader.readAsDataURL(file);
            } else {
                reader.onload = function() { resolve({ bytes: new Uint8Array(reader.result) }); };
                reader.readAsArrayBuffer(file);
            }
        });
    }

    /**
     * Handle Files D&D drop event.
     *
     * Two paths depending on size:
     *   - Buffered (≤ 50MB): existing FileReader path → host.dropFilesImport
     *   - Streamed (50MB < size ≤ 1GB): chunked transfer via dropStream*
     *
     * Limits (large path): 1GB per file, 1GB total per drop, max 10 files.
     *
     * spec 20261119-1746 D4: 落とした全項目の場所が取れた（Electron 版の preload が出す）ときは、エクスプローラーからの
     * D&D と同じ経路（dropVscodeUrisImport = host が場所から読む。HTML・md が参照するファイルも運べる / フォルダは
     * host が Import folder の経路へ）で送り、上の 2 つは通らない（50MB 超も同じ）。mindmap の Finder drop もここを通る。
     *
     * imageDrop（spec 20261207-0013 — fileDropImageMode）: 画像の付き方を host へ（50MB 超の streaming はファイル扱いのまま）。
     */
    async function handleFilesDrop(e, targetNodeId, position, imageDrop) {
        var dt = e.dataTransfer;
        // 場所は drop の最中（最初の await より前）に読む。取れない（VS Code 版）ときは null = 下の従来の中身の経路
        var finderUris = (window.__fractalFinderDrop && typeof host.dropVscodeUrisImport === 'function')
            ? window.__fractalFinderDrop.uris(dt) : null;
        if (finderUris) {
            importDroppedUris(finderUris, targetNodeId, position, imageDrop);
            return;
        }
        var bufferedItems = [];   // ≤ 50MB → existing buffered import
        var streamItems = [];     // > 50MB → streaming import (only "file" kind)
        var rejectedFolders = [];
        var BUFFER_THRESHOLD = 50 * 1024 * 1024;        // 50MB → existing path boundary
        var MAX_PER_FILE     = 1024 * 1024 * 1024;      // 1GB hard cap (per file)
        var MAX_TOTAL        = 1024 * 1024 * 1024;      // 1GB hard cap (per drop)
        var MAX_STREAM_FILES = 10;
        var streamTotal = 0;

        // 1. Triage items
        var dirEntries = [];      // 2026-09-05 FR-DFI-01: フォルダは Import folder 経路（中身を読んで host へ）
        for (var i = 0; i < dt.items.length; i++) {
            var item = dt.items[i];
            var entry = item.webkitGetAsEntry && item.webkitGetAsEntry();
            if (entry && entry.isDirectory) {
                if (typeof host.dropFolderEntriesImport === 'function') { dirEntries.push(entry); }
                else { rejectedFolders.push(entry.name); }   // 旧 host（未対応）は従来どおり通知
                continue;
            }
            var file = item.getAsFile();
            if (!file) continue;

            if (file.size <= BUFFER_THRESHOLD) {
                bufferedItems.push(file);
                continue;
            }

            if (file.size > MAX_PER_FILE) {
                host.notifyDropFileTooLarge(file.name + ' (>1GB)');
                continue;
            }
            if (streamItems.length >= MAX_STREAM_FILES) {
                host.notifyDropFileTooLarge(file.name + ' (max 10 large files per drop)');
                continue;
            }
            if (streamTotal + file.size > MAX_TOTAL) {
                host.notifyDropFileTooLarge(file.name + ' (drop exceeds 1GB total)');
                continue;
            }
            streamTotal += file.size;
            streamItems.push(file);
        }

        if (rejectedFolders.length > 0) {
            host.notifyDropFolderRejected(rejectedFolders);
        }
        // 2026-09-05 FR-DFI-01: フォルダ → FileSystem API で再帰読み取り → host が tmp に実体化して Import folder 経路へ
        //（closure 抑止 / 件数ゲート / 随伴転送は host 側の runSendToOutliner が担う）。フォルダごとに 1 message。
        for (var di = 0; di < dirEntries.length; di++) {
            try {
                var folderPayload = await readDirectoryEntryFiles(dirEntries[di]);
                if (folderPayload) { host.dropFolderEntriesImport(folderPayload, targetNodeId, position); }
            } catch (dirErr) {
                console.warn('Failed to read dropped folder:', dirEntries[di] && dirEntries[di].name, dirErr);
                host.notifyDropFolderRejected([dirEntries[di] && dirEntries[di].name]);
            }
        }
        if (bufferedItems.length === 0 && streamItems.length === 0) return;

        // 2. Buffered path (existing): read via FileReader → dropFilesImport
        if (bufferedItems.length > 0) {
            var imports = [];
            for (var j = 0; j < bufferedItems.length; j++) {
                var bf = bufferedItems[j];
                var kind = classifyDroppedFile(bf);
                try {
                    var content = await readFileByKind(bf, kind);
                    imports.push({ kind: kind, name: bf.name, ...content });
                } catch (err) {
                    console.warn('Failed to read file:', bf.name, err);
                }
            }
            if (imports.length > 0) {
                host.dropFilesImport(imports, targetNodeId, position, imageDrop);
            }
        }

        // 3. Streaming path: chunk over postMessage with ack-based back-pressure
        if (streamItems.length > 0) {
            await streamLargeFiles(streamItems, targetNodeId, position);
        }
    }

    /**
     * Stream a list of large files to the host one chunk at a time.
     * Uses postMessage ACK as back-pressure (next chunk only after dropStreamAck).
     */
    async function streamLargeFiles(files, targetNodeId, position) {
        var CHUNK_SIZE = 4 * 1024 * 1024; // 4MiB
        var sessionId = 'ds-' + Date.now() + '-' + Math.random().toString(36).slice(2, 10);

        // Per-session reply router. Each fileId has pending begin/ack/fail/end resolvers.
        var pending = new Map();

        function getPending(fileId) {
            var p = pending.get(fileId);
            if (p) return p;
            p = {
                ackSeq: -1,
                ackResolvers: [],   // { seq, resolve }
                readyResolve: null,
                failed: null
            };
            pending.set(fileId, p);
            return p;
        }

        function onAck(fileId, seq) {
            var p = getPending(fileId);
            p.ackSeq = Math.max(p.ackSeq, seq);
            for (var k = p.ackResolvers.length - 1; k >= 0; k--) {
                if (p.ackResolvers[k].seq <= p.ackSeq) {
                    var r = p.ackResolvers.splice(k, 1)[0];
                    r.resolve();
                }
            }
        }

        var sessionListener = function(ev) {
            var msg = ev.data;
            if (!msg || msg.sessionId !== sessionId) return;
            switch (msg.type) {
                case 'dropStreamReady': {
                    var pr = getPending(msg.fileId);
                    if (pr.readyResolve) { pr.readyResolve(); pr.readyResolve = null; }
                    break;
                }
                case 'dropStreamAck':
                    onAck(msg.fileId, msg.seq);
                    break;
                case 'dropStreamFailed': {
                    var pf = getPending(msg.fileId);
                    pf.failed = msg.error || 'unknown';
                    if (pf.readyResolve) { pf.readyResolve(); pf.readyResolve = null; }
                    // Wake any pending ack waiters so they fail fast
                    while (pf.ackResolvers.length) pf.ackResolvers.pop().resolve();
                    break;
                }
                case 'dropStreamCancel':
                    // Host-initiated cancel (notification cancel button). Abort all.
                    pending.forEach(function(pp) {
                        pp.failed = pp.failed || 'cancelled';
                        if (pp.readyResolve) { pp.readyResolve(); pp.readyResolve = null; }
                        while (pp.ackResolvers.length) pp.ackResolvers.pop().resolve();
                    });
                    break;
            }
        };
        window.addEventListener('message', sessionListener);

        try {
            for (var fi = 0; fi < files.length; fi++) {
                var f = files[fi];
                var fileId = 'f-' + fi + '-' + Math.random().toString(36).slice(2, 8);
                var pr = getPending(fileId);

                // Begin → wait for Ready
                var readyPromise = new Promise(function(resolve) { pr.readyResolve = resolve; });
                host.dropStreamBegin({
                    sessionId: sessionId,
                    fileId: fileId,
                    name: f.name,
                    size: f.size,
                    targetNodeId: targetNodeId,
                    position: position,
                    totalFiles: files.length,
                    isFirst: fi === 0
                });
                await readyPromise;
                if (pr.failed) {
                    console.warn('Stream begin failed:', f.name, pr.failed);
                    continue;
                }

                // Pump chunks with ack-based back-pressure
                var seq = 0;
                var offset = 0;
                var aborted = false;
                while (offset < f.size) {
                    if (pr.failed) { aborted = true; break; }
                    var end = Math.min(offset + CHUNK_SIZE, f.size);
                    var slice = f.slice(offset, end);
                    var arrBuf = await slice.arrayBuffer();
                    var b64 = arrayBufferToBase64(arrBuf);

                    var thisSeq = seq++;
                    var ackPromise = new Promise(function(resolve) {
                        pr.ackResolvers.push({ seq: thisSeq, resolve: resolve });
                    });

                    host.dropStreamChunk({
                        sessionId: sessionId,
                        fileId: fileId,
                        seq: thisSeq,
                        bytesB64: b64
                    });

                    await ackPromise;
                    offset = end;
                }

                if (!aborted && !pr.failed) {
                    host.dropStreamFileEnd({ sessionId: sessionId, fileId: fileId });
                }
            }
        } finally {
            host.dropStreamSessionEnd({ sessionId: sessionId });
            window.removeEventListener('message', sessionListener);
        }
    }

    /** Encode an ArrayBuffer to base64 in chunks (avoids "argument list too long" on big buffers). */
    function arrayBufferToBase64(buf) {
        var bytes = new Uint8Array(buf);
        var CHUNK = 0x8000; // 32KB worth of char codes per fromCharCode call
        var binary = '';
        for (var i = 0; i < bytes.length; i += CHUNK) {
            binary += String.fromCharCode.apply(null, bytes.subarray(i, i + CHUNK));
        }
        return btoa(binary);
    }

    /**
     * 2026-09-05 FR-DFI-01: Finder から drop されたフォルダ（DirectoryEntry）を FileSystem API で再帰読み取りし、
     * host へ渡す payload `{ name, files: [{ relPath, kind, content | dataUrl | bytesBase64 }] }` を作る。
     * webview sandbox では実パスが取れないため中身を運ぶ（host が tmp に実体化 → Import folder と同じ経路）。
     * 50MB 超のファイルは skip して通知（既存 FR-T01 の buffered 境界と同じ）。
     */
    function readDirectoryEntryFiles(dirEntry) {
        var FOLDER_FILE_CAP = 50 * 1024 * 1024;
        var files = [];
        function readAll(reader) {
            return new Promise(function(resolve, reject) {
                var acc = [];
                (function step() {
                    reader.readEntries(function(batch) {
                        if (!batch || batch.length === 0) { resolve(acc); return; }
                        acc = acc.concat(Array.prototype.slice.call(batch));
                        step();   // readEntries は 100 件ずつ返るので空になるまで回す
                    }, reject);
                })();
            });
        }
        function fileOf(fileEntry) {
            return new Promise(function(resolve, reject) { fileEntry.file(resolve, reject); });
        }
        function walk(entry, rel) {
            if (entry.isDirectory) {
                return readAll(entry.createReader()).then(function(children) {
                    var chain = Promise.resolve();
                    children.forEach(function(c) {
                        chain = chain.then(function() { return walk(c, rel ? rel + '/' + c.name : c.name); });
                    });
                    return chain;
                });
            }
            return fileOf(entry).then(function(file) {
                if (file.size > FOLDER_FILE_CAP) {
                    if (typeof host.notifyDropFileTooLarge === 'function') { host.notifyDropFileTooLarge(rel + ' (>50MB, skipped in folder drop)'); }
                    return;
                }
                var kind = classifyDroppedFile(file);
                return readFileByKind(file, kind).then(function(content) {
                    var rec = { relPath: rel, kind: kind };
                    if (kind === 'md') { rec.content = content.content; }
                    else if (kind === 'image') { rec.dataUrl = content.dataUrl; }
                    else { rec.bytesBase64 = arrayBufferToBase64(content.bytes.buffer || content.bytes); }
                    files.push(rec);
                });
            });
        }
        return walk(dirEntry, '').then(function() { return { name: dirEntry.name, files: files }; });
    }
    // テスト seam: 合成 DirectoryEntry を渡して payload を検証できるよう公開
    window.__outlinerReadDirectoryEntry = readDirectoryEntryFiles;

    /**
     * Handle VSCode Explorer D&D drop event (v12 拡張)
     * Unlike Finder path, this sends URIs directly to host without FileReader.
     * No 50MB limit (webview memory not involved).
     */
    function handleVscodeUrisDrop(e, targetNodeId, position, imageDrop) {
        var raw = e.dataTransfer.getData('application/vnd.code.uri-list') || '';
        var uris = raw.split(/\r?\n/).map(function(s) { return s.trim(); }).filter(Boolean);
        importDroppedUris(uris, targetNodeId, position, imageDrop);
    }
    /** URI の列を host へ（エクスプローラーの uri-list と、場所の取れた Finder の D&D — spec 20261119-1746 D4 — が共用） */
    function importDroppedUris(uris, targetNodeId, position, imageDrop) {
        if (uris.length === 0) { return; }
        host.dropVscodeUrisImport(uris, targetNodeId, position, imageDrop);
    }

    // sprint 20260802-010347 (ADRL-DII-1): D&D 挿入 depth 解決の単一真実（純関数）。
    // dragover（表示）と drop（挿入）の両方がこれを使い、表示と挿入の一致（FR-DII-03）を
    // 構造で担保する。after のみ複数の親候補がありうる（ファイルツリー型 escalation）。
    // 返り値: { depth, parentId, beforeId } — 挿入に必要な完全な解決結果。
    function resolveDropDepth(targetEl, position, clientX) {
        var targetId = targetEl.dataset.id;
        var targetDepth = parseInt(targetEl.dataset.depth || '0', 10);
        var targetNode = model.getNode(targetId);
        if (!targetNode) { return null; }

        if (position === 'before') {
            var infoB = model._getSiblingInfo(targetId);
            var afterIdB = infoB && infoB.index > 0 ? infoB.siblings[infoB.index - 1] : null;
            return { depth: targetDepth, parentId: targetNode.parentId, beforeId: afterIdB };
        }
        if (position === 'child') {
            return { depth: targetDepth + 1, parentId: targetId, beforeId: null };
        }

        // after: depth 範囲 = [次の表示 node の depth（無ければ 0）, targetDepth]
        // sprint 20260802-010347 再オープン (TASK-05): 上限は target と同階層まで。
        // 「対象の子（depth+1）」は範囲から除外 — 子への drop は node 本体 hover の
        // child position（青点線囲み）に一本化（after 線からの子選択は 1 段ズレ誤認の温床）。
        // 対象に可視の子がいる場合は minDepth = d+1 > maxDepth となるため、その隙間の
        // 自然な意味（先頭の子の位置）へ minDepth 側に収束させる。
        var flat = model.getFlattenedIds(true); // 表示順（collapsed 考慮）
        var idx = flat.indexOf(targetId);
        var minDepth = 0;
        if (idx >= 0 && idx + 1 < flat.length) {
            minDepth = model.getDepth(flat[idx + 1]);
        }
        var maxDepth = Math.max(minDepth, targetDepth);

        // clientX → 希望 depth。CONTENT_OFFSET を引いて bullet 列の真下 = その depth に対応
        //（indent 境界基準だと 1 段浅い bullet に揃って見える視覚ズレ = TASK-05 気付き）
        // 行の左端 = 表の左端 − 横のスクロール（ガントチャートの欄を出している間は表そのものが横にスクロールする — spec 20261210-1832。
        // ふつうは外側がスクロールして treeEl の rect が一緒に動くので scrollLeft は 0）
        var treeLeft = treeEl.getBoundingClientRect().left - (treeEl.scrollLeft || 0);
        var wanted = Math.floor((clientX - treeLeft - CONTENT_OFFSET) / INDENT_PX);
        var depth = Math.max(minDepth, Math.min(maxDepth, wanted));

        if (depth === targetDepth + 1) {
            // 対象に可視の子がいて minDepth=d+1 に収束したケース = 先頭の子の位置
            return { depth: depth, parentId: targetId, beforeId: null, asChildOfTarget: true };
        }
        // depth d に入る = target から祖先を遡り depth d の祖先 anc を特定し「anc の直後の兄弟」
        var anc = targetId;
        var ancDepth = targetDepth;
        while (ancDepth > depth) {
            var ancNode = model.getNode(anc);
            if (!ancNode || !ancNode.parentId) { ancDepth = 0; break; }
            anc = ancNode.parentId;
            ancDepth = model.getDepth(anc);
        }
        var ancNode2 = model.getNode(anc);
        return { depth: depth, parentId: ancNode2 ? ancNode2.parentId : null, beforeId: anc };
    }


    function showDropIndicator(targetEl, position, clientX) {
        removeDropIndicator();
        dropIndicator = document.createElement('div');
        dropIndicator.className = 'outliner-drop-indicator';

        var rect = targetEl.getBoundingClientRect();
        var treeRect = treeEl.getBoundingClientRect();

        dropIndicator.style.position = 'absolute';
        dropIndicator.style.right = '0';

        // sprint 20260802-010347 (FR-DII-01/02): before/after バーは挿入先 depth の位置から描く。
        // clientX 未指定（旧呼び出し互換）は target depth ベースの一意解決。
        var resolution = resolveDropDepth(targetEl, position,
            typeof clientX === 'number' ? clientX : targetEl.getBoundingClientRect().left);
        lastDropResolution = resolution ? {
            targetId: targetEl.dataset.id, position: position, resolution: resolution
        } : null;
        var indentLeft = resolution ? (resolution.depth * INDENT_PX + CONTENT_OFFSET) : 0;

        if (position === 'before') {
            dropIndicator.style.left = indentLeft + 'px';
            dropIndicator.style.top = (rect.top - treeRect.top + treeEl.scrollTop) + 'px';
            dropIndicator.style.height = '2px';
        } else if (position === 'after') {
            dropIndicator.style.left = indentLeft + 'px';
            dropIndicator.style.top = (rect.bottom - treeRect.top + treeEl.scrollTop) + 'px';
            dropIndicator.style.height = '2px';
        } else {
            // child: ターゲット全体をハイライト（従来どおり全幅）
            dropIndicator.style.left = '0';
            dropIndicator.style.top = (rect.top - treeRect.top + treeEl.scrollTop) + 'px';
            dropIndicator.style.height = rect.height + 'px';
            dropIndicator.style.background = 'rgba(var(--fr-accent-rgb), 0.1)'; // 行の文字が透けるよう半透明（selection-bg は不透明）
            dropIndicator.style.border = '1px dashed var(--fr-color-primary)';
            dropIndicator.style.borderRadius = '6px';
        }

        treeEl.style.position = 'relative';
        treeEl.appendChild(dropIndicator);
    }

    function removeDropIndicator() {
        if (dropIndicator) {
            dropIndicator.remove();
            dropIndicator = null;
        }
        // 注意: lastDropResolution はここでは破棄しない。window の drop capture 安全網
        // （clearAllDropVisuals）は treeEl の capture handler より先に走るため、ここで
        // 破棄すると in-tree drop の消費（consumeDropResolution）が常に空振りする。
        // 破棄は clearAllDropVisuals（dragend / tree 外 drop）と consume が担う。
    }

    // drop 時に lastDropResolution を消費する（targetId/position が一致するときのみ有効。
    // null や不一致なら null を返し、呼び出し側は従来ロジックにフォールバック）
    function consumeDropResolution(targetId, position) {
        var r = lastDropResolution;
        lastDropResolution = null;
        if (r && r.targetId === targetId && r.position === position) { return r.resolution; }
        return null;
    }

    // --- レンダリング ---

    function renderTree() {
        // 消えた node の選択 id を落とす（再描画で `.is-selected` を付け直すため、stale id を残さない）
        if (selectedNodeIds && selectedNodeIds.size > 0 && model) {
            var _pruned = [];
            selectedNodeIds.forEach(function (sid) { if (!model.getNode(sid)) { _pruned.push(sid); selectedNodeIds.delete(sid); } });
            if (_pruned.length > 0) { _selTracePush('prune', '(renderTree: model に無い id) ' + _pruned.join(',')); }
        }
        // 20261106-1700: table 以外を描くときにセル選択モードが残っていたら終える（ファイル切替・再 init で
        // VIEW_MODE が setViewMode を通らずに変わったとき。受け口に focus が残るとキーが行き場を失う）
        if (VIEW_MODE !== 'database' && (tableSel || (tableSelProxy && document.activeElement === tableSelProxy))) {
            endTableSelectMode();
        }
        // 選択肢の一覧（document.body 直下 — 描き直しで消えない）も table 以外では閉じる（spec 20261207-1300 / L-20261109-view-mode-residue-on-switch）
        if (VIEW_MODE !== 'database' && activeDropdownEl) { closeMultiselectDropdown({ refocus: false }); }
        // 「列を追加」のダイアログ（DB リンクの相手の候補を host に頼んでいる — spec 20261207-1302）も table 以外・開いたときと
        // 違うファイルでは閉じる（同じ失敗）
        closeStaleAddColumnDialog();
        // table 以外を描くときは、table の格子（renderTableMode が treeEl に付ける inline の display:grid と列の幅）を外す。
        // VIEW_MODE が setViewMode を通らずに変わったとき（table の .out から新規 outliner へのファイル切替など）に残ると、
        // 行が格子のマスになって横に並び、Enter で右のマスに増えていた（2026-11-09）
        if (VIEW_MODE !== 'database' && (treeEl.style.display === 'grid' || treeEl.style.gridTemplateColumns)) {
            treeEl.style.display = '';
            treeEl.style.gridTemplateColumns = '';
            treeEl.style.width = '';
            treeEl.style.minWidth = '';
        }
        // ガントチャートの欄を出さないとき（データベースビュー以外・欄を隠した .out）は、欄を外す: 表を包んだ入れ物から表を元の
        // 場所へ戻し、操作中のリスナー（document）・右クリックのメニュー（document.body 直下）・observer を片付ける。
        // VIEW_MODE や model が setViewMode を通らずに変わったとき（ファイル切替・再 init・undo・外の変更）にも残さない
        // （L-20261109-view-mode-residue-on-switch — どの経路でも通るここで外す）。開いたファイルで列を足す予定（ganttColumnsDue）も
        // 欄を出さない描画で終わり（あとでデータベースビューへ切り替えたときは、欄が出てくるときの決まりで足す）
        if (!ganttPaneWanted()) { ganttColumnsDue = false; destroyGanttPane(); }
        treeEl.innerHTML = '';
        // Phase F2.1: data-view-mode 属性を treeEl に反映 (CSS / 列ヘッダー描画判定で使用)
        treeEl.dataset.viewMode = VIEW_MODE;
        // 20261018-1512 D7: scope ノードが消えていたら document に戻す（全モード共通。outliner の各削除経路と同じ扱い）
        if (currentScope.type === 'subtree' && model && !model.getNode(currentScope.rootId)) {
            currentScope = { type: 'document' };
            updateBreadcrumb();
            updateScopeSearchIndicator();
            // D6: mindmap は中心が変わるので title を画面中央へ
            if (VIEW_MODE === 'mindmap' && typeof MindmapInteractions !== 'undefined' && MindmapInteractions.requestOpenCenter) {
                MindmapInteractions.requestOpenCenter();
            }
        }
        // table mode は F2.2 以降で列ヘッダー + grid layout を追加。F2.1 は stub。
        // ガントチャートの欄（spec 20261210-1832）は renderTableMode が表を描いたあとに右へ出す
        if (VIEW_MODE === 'database') {
            renderTableMode();
            return;
        }
        // Mindmap Mode (sprint 20260701-122355): SVG マインドマップ描画に委譲。
        if (VIEW_MODE === 'mindmap') {
            if (typeof MindmapRender !== 'undefined' && MindmapRender.render) {
                MindmapRender.render(model, model.mindmap, treeEl, window.outlinerHostBridge, {
                    i18n: i18n,
                    imageBaseUri: (typeof window !== 'undefined' && window.__outlinerImageBaseUri) || '',
                    scheduleSync: scheduleSyncToHost,
                    focusedNodeId: focusedNodeId,
                    selectedNodeIds: selectedNodeIds,
                    // title 中心ノード (FR-021-B6)
                    titleText: model.title || '',
                    // 20261018-1512 D2/D3/D4: scope 中は scope ノードを唯一の root として描く（layout の第 7 引数へ）。
                    // 右クリックメニューは outliner の setScope（正典）を呼ぶ。Cmd+] / Cmd+Shift+] は document の
                    // グローバル keydown（focusedNodeId = mindmap の選択ノード）がそのまま効く
                    scopeRootId: (currentScope.type === 'subtree' && currentScope.rootId && model.getNode(currentScope.rootId))
                        ? currentScope.rootId : null,
                    setScope: function (rootId) {
                        setScope(rootId ? { type: 'subtree', rootId: rootId } : { type: 'document' });
                    },
                    setTitle: function (t) {
                        model.title = t;
                        if (pageTitleInput) { pageTitleInput.value = t; }
                    },
                    // Mindmap interactions が使う outliner 内部フック
                    pushUndo: function () { try { saveSnapshot(null, 'action'); } catch (e) { /* noop */ } },
                    // FR-OIP-01: stale listener ガード用(paste listener が現 view を確認する)
                    getViewMode: function () { return VIEW_MODE; },
                    // FR-MMI-01: mindmap 画像の click 選択が outliner の selectedImageInfo
                    // state を共有するための host adapter(削除は既存 document keydown が担う)
                    imageSelectHost: function () { return _outlinerImageHost(); },
                    // FR-MDD-01/03: 📄/📎 アイコン dragstart の payload 素材
                    getOutFileKey: function () { return currentOutFileKey; },
                    isNotesMode: function () { return isNotesMode(); },
                    // FR-MDD-02/04: 受け 4 経路(判定 + handler を outliner から共有)
                    isTreeMdDragEvent: function (e) { return isTreeMdDragEvent(e); },
                    isTreeFileDragEvent: function (e) { return isTreeFileDragEvent(e); },
                    isMdFileLinkDrag: function (e) { return isMdFileLinkDragEvent(e); },
                    isMdSubpageDrag: function (e) { return isMdSubpageDragEvent(e); },
                    handleTreeMdDrop: function (e, targetNodeId, position) { return handleTreeMdDrop(e, targetNodeId, position); },
                    handleTreeFileDrop: function (e, targetNodeId, position) { return handleTreeFileDrop(e, targetNodeId, position); },
                    // §4-2 rev2（TASK-45）: 種別混在の結合 drop（mindmap 面も同じ 1 回の結合 bridge へ）
                    handleTreeItemsMixedDrop: function (e, targetNodeId, position) { return handleTreeItemsMixedDrop(e, targetNodeId, position); },
                    // spec 20261208-1235-canvas-as-attachment D8: ツリーのキャンバス（mindmap 面も outliner と同じ口）
                    isTreeCanvasDragEvent: function (e) { return isTreeCanvasDragEvent(e); },
                    handleTreeCanvasDrop: function (e, targetNodeId, position) { return handleTreeCanvasDrop(e, targetNodeId, position); },
                    handleMdFileLinkDrop: function (e, targetNodeId, position) { return handleMdFileLinkDrop(e, targetNodeId, position); },
                    handleMdSubpageDrop: function (e, targetNodeId, position) { return handleMdSubpageDrop(e, targetNodeId, position); },
                    // FR-MMC (sprint 20260812-110538, ADRL-0056): mindmap の cmd+c/x/v は
                    // outliner の正典 3 点セット(writeClipboardWithHtml + internalClipboard +
                    // host.saveOutlinerClipboard)と pasteNodesFromText(資産契約内蔵)を
                    // ctx フックで共有する(再実装禁止 — Store 非消費/resolveCrossPasteCut の
                    // 契約重複実装 = consumeIfCut クラス再発リスク)。
                    copySubtreeToClipboard: function (nodeId, isCut) {
                        var nodes = getSubtreeNodesData(nodeId);
                        if (!nodes.length) { return false; }
                        // plain text = tab インデント形式(getSelectedText と同じ規約・\n は空白潰し)
                        var lines = [];
                        for (var i = 0; i < nodes.length; i++) {
                            var indent = new Array(nodes[i].level + 1).join('\t');
                            lines.push(indent + String(nodes[i].text || '').replace(/\n/g, ' '));
                        }
                        var plainText = lines.join('\n');
                        var copyId = Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
                        // W9: どの経路の copy / cut にも nodeIds を載せる（linkedfd の cmd+v が読む）
                        writeClipboardWithHtml(plainText, nodes, !!isCut, copyId, [nodeId]);
                        internalClipboard = {
                            plainText: plainText,
                            isCut: !!isCut,
                            nodes: nodes,
                            sourceOutFileKey: currentOutFileKey,
                            copyId: copyId,
                            nodeIds: [nodeId]
                        };
                        host.saveOutlinerClipboard(plainText, !!isCut, nodes);
                        return true;
                    },
                    // cut の後始末(subtree 削除)。copy とは分離(mindmap 側が copy 成功後に呼ぶ)
                    removeSubtree: function (nodeId) {
                        try { saveSnapshot(null, 'action'); } catch (e) { /* noop */ }
                        var parent = model.getNode(nodeId) ? model.getNode(nodeId).parentId : null;
                        model.removeNode(nodeId);
                        if (focusedNodeId === nodeId) { focusedNodeId = parent || null; }
                        scheduleSyncToHost();
                        renderTree();
                    },
                    // paste イベントから「targetNodeId の子末尾」へ挿入(handleNodePaste の
                    // 源選定〜pasteNodesFromText と同じ経路。挿入位置だけ子固定)
                    pasteIntoNodeFromEvent: function (e, targetNodeId) {
                        var clipText = e.clipboardData ? e.clipboardData.getData('text/plain') : '';
                        if (!clipText) { return false; }
                        e.preventDefault();
                        var htmlData = e.clipboardData ? e.clipboardData.getData('text/html') : '';
                        var crossMeta = extractOutlinerClipboardMeta(htmlData);
                        var sel = OutlinerClipSelect.selectClipSource(internalClipboard, crossMeta, clipText);
                        if (!sel) { sel = { source: 'external', nodes: null, isCut: false, sourceOutFileKey: null }; }
                        if (sel.source === 'internal' && internalClipboard && internalClipboard.isCut) {
                            internalClipboard = null;
                        }
                        try { saveSnapshot(null, 'action'); } catch (e2) { /* noop */ }
                        var target = model.getNode(targetNodeId);
                        var kids = target && target.children ? target.children : [];
                        var afterId = kids.length ? kids[kids.length - 1] : null;
                        pasteNodesFromText(clipText, targetNodeId, afterId,
                            sel.nodes, clipCutAfterConsumed(sel, crossMeta), sel.sourceOutFileKey || null, false);
                        scheduleSyncToHost();
                        renderTree();
                        return true;
                    },
                    // FR-MT-04 (ADRL-0002): task filter 述語。render が layout compute の第 5 引数に橋渡し。
                    // layout は意味論 (taskFilter/checked) を知らず nodeId→bool の述語として消費するだけ。
                    isHiddenByTaskFilter: function (id) { return isHiddenByTaskFilter(id); },
                    setFocusedNodeId: function (id) { focusedNodeId = id; },
                    getFocusedNodeId: function () { return focusedNodeId; },
                    openPage: function (nodeId) { if (typeof openPage === 'function') openPage(nodeId); },
                    // spec 20261211-0047-canvas-sidepanel-open: 添付のファイルを開く（📎・Cmd+Enter・Cmd+/）= アウトライナーの 📎 と同じ
                    // openAttachedFileFromNode（開いた元のノードを覚え、ビューアを ✗ / Esc で閉じたらそのノードへ focus を戻す — focusOriginNode）
                    openAttachedFile: function (nodeId) { openAttachedFileFromNode(nodeId); },
                    // cmd+enter で md 未添付 node を @page 相当で md 作成+添付する（sidepanel は openPage で開く）
                    makePage: function (nodeId) { if (typeof makePage === 'function') makePage(nodeId); },
                    // spec 20261208-1235-canvas-as-attachment D5 / D7: ノードのキャンバス（アイコンのクリック・Cmd/Ctrl 単独のクリック・ダブルクリック =
                    // 今のタブ / Cmd/Ctrl+Shift+クリック・中ボタン・Cmd+/ = 新しいタブ — 2026-12-13 の改め。outliner と同じ openNodeCanvas）。
                    // canvasIdOf = 欄の読み方（正典 OutlinerModel.canvasIdOf）
                    openCanvas: function (nodeId, newTab) { openNodeCanvas(nodeId, !!newTab); },
                    canvasIdOf: function (node) { return OutlinerModel.canvasIdOf(node); },
                    canvasIconSvg: function () { return CANVAS_ICON_SVG; },
                    // FR-MM-FD: mindmap の外部ファイル D&D は outliner の drop 機構を ctx フックで共有する
                    //   （ADRL-0001: 重い drop ロジック= FileReader/triage/サイズ制限/streaming を複製しない）。
                    //   これらは Outliner IIFE 内 module-local なので、closure を ctx 経由で mindmap に渡す。
                    isFilesDragEvent: function (e) { return isFilesDragEvent(e); },
                    isVscodeUriDragEvent: function (e) { return isVscodeUriDragEvent(e); },
                    isAnyFilesDragEvent: function (e) { return isAnyFilesDragEvent(e); },
                    handleFilesDrop: function (e, targetNodeId, position) { return handleFilesDrop(e, targetNodeId, position); },
                    handleVscodeUrisDrop: function (e, targetNodeId, position) { return handleVscodeUrisDrop(e, targetNodeId, position); },
                    // FR-021-A4: 空状態の "+ Add" から最初の root を作成
                    addRootAndEdit: function () {
                        try { saveSnapshot(null, 'action'); } catch (e) { /* noop */ }
                        var n = model.addNode(null, null, '');
                        focusedNodeId = n.id;
                        scheduleSyncToHost();
                        renderTree();
                        // 再描画後、新規ノードのテキストを編集状態にフォーカス
                        var textEl = treeEl.querySelector('.mindmap-node-text[data-node-id="' + n.id + '"]');
                        if (textEl) {
                            textEl.setAttribute('contenteditable', 'true');
                            // preventScroll: mindmap 空状態の初回 root 追加。native focus
                            // scroll による中央寄せを止める (iteration 17 / TASK-51)。
                            try { textEl.focus({ preventScroll: true }); }
                            catch (e) { textEl.focus(); }
                        }
                    }
                });
            } else {
                treeEl.innerHTML = '<div class="outliner-empty"><div>Mindmap renderer not loaded</div></div>';
            }
            return;
        }
        updateBreadcrumb();

        if (model.rootIds.length === 0) {
            treeEl.innerHTML = '<div class="outliner-empty">' +
                '<div>' + (i18n.outlinerNoItems || 'No items yet') + '</div>' +
                '<div class="outliner-empty-hint">' + (i18n.outlinerAddHint || 'Press Enter to add an item') + '</div>' +
                '</div>';
            return;
        }

        // スコープ内で子ノードが0個の場合: ヘッダー + 空表示
        if (currentScope.type === 'subtree' && currentScope.rootId) {
            var scopeRootNode = model.getNode(currentScope.rootId);
            if (scopeRootNode && (!scopeRootNode.children || scopeRootNode.children.length === 0)) {
                // スコープヘッダーは表示
                var emptyHeaderEl = createNodeElement(scopeRootNode, 0, null);
                emptyHeaderEl.classList.add('outliner-scope-header');
                treeEl.appendChild(emptyHeaderEl);
                // 空メッセージ
                var emptyDiv = document.createElement('div');
                emptyDiv.className = 'outliner-empty outliner-scope-empty';
                emptyDiv.innerHTML = '<div>' + (i18n.outlinerNoItems || 'No items yet') + '</div>' +
                    '<div class="outliner-empty-hint">' + (i18n.outlinerAddHint || 'Press Enter to add an item') + '</div>';
                emptyDiv.tabIndex = 0;
                emptyDiv.addEventListener('keydown', function(ev) {
                    if (ev.key === 'Enter') {
                        ev.preventDefault();
                        var newNode = model.addNodeAtStart(currentScope.rootId, '');
                        renderTree();
                        focusNodeAtStart(newNode.id);
                        scheduleSyncToHost();
                    }
                });
                emptyDiv.addEventListener('click', function() {
                    var newNode = model.addNodeAtStart(currentScope.rootId, '');
                    renderTree();
                    focusNodeAtStart(newNode.id);
                    scheduleSyncToHost();
                });
                treeEl.appendChild(emptyDiv);
                emptyDiv.focus();
                return;
            }
        }

        // 検索時のマッチIDをキャッシュ (renderInlineText内での再計算を避ける)
        var searchQuery = null;
        if (currentSearchResult && searchInput) {
            searchQuery = OutlinerSearch.parseQuery(searchInput.value || '');
        }

        var fragment = document.createDocumentFragment();

        if (searchFocusMode && currentSearchResult) {
            // フォーカスモード: マッチノードをフラットに頂点として表示
            renderFocusNodes(fragment, searchQuery);
        } else {
            var rootIds;
            if (currentScope.type === 'subtree' && currentScope.rootId) {
                // スコープヘッダー: スコープ対象ノードをバレットなしで表示
                var scopeNode = model.getNode(currentScope.rootId);
                if (scopeNode) {
                    var headerEl = createNodeElement(scopeNode, 0, searchQuery);
                    headerEl.classList.add('outliner-scope-header');
                    fragment.appendChild(headerEl);
                }
                // スコープ対象の子ノードをトップレベルとして表示
                rootIds = (scopeNode && scopeNode.children && scopeNode.children.length > 0)
                    ? scopeNode.children
                    : [];
            } else {
                rootIds = model.rootIds;
            }
            renderNodes(rootIds, fragment, 0, searchQuery);
        }
        treeEl.appendChild(fragment);
        // ADRL-0119: prune で選択が減った場合もモード表示を選択集合に追従させる（INV-1）
        syncSelectionModeClass();
    }

    // ========================================================================
    // ガントチャートの欄（spec 20261210-1832-gantt-in-database-view）— データベースビューの表の右。描画と操作は outliner-gantt.js
    //   表はデータベースビューの表そのもの（treeEl の格子。列幅の D&D・列の追加・Tab のインデント・ノードの D&D も同じ）。
    //   欄の行はこの表の行（outline の列のセル）を測って同じ高さ・位置に並べる（OutlinerGantt が表を包んで右に欄を出す）
    // ========================================================================

    /** この .out でガントチャートの欄を出すか（model.gantt.show — .out ごとに覚える。spec 20261210-1832 D1） */
    function isGanttShownInModel() {
        return !!(model && model.gantt && typeof model.gantt === 'object' && model.gantt.show === true);
    }
    /** 今の画面で欄を出すか: データベースビューで、出す印のある .out */
    function ganttPaneWanted() {
        return VIEW_MODE === 'database' && isGanttShownInModel() && typeof OutlinerGantt !== 'undefined' && !!treeEl;
    }
    /** 欄を外す（表を元の場所へ戻す・リスナー・メニュー・observer を片付ける）。何度呼んでもよい */
    function destroyGanttPane() {
        if (typeof OutlinerGantt !== 'undefined' && OutlinerGantt.isActive()) { OutlinerGantt.destroy(); }
    }

    // ガントチャートのボタンのアイコン（lucide gantt-chart の形: ずらした横の棒 3 本）
    var ICON_GANTT = '<svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 3v16a2 2 0 0 0 2 2h16"/><path d="M7 7h8"/><path d="M11 12h7"/><path d="M9 17h5"/></svg>';

    /** 「ガントチャートを表示」のボタン（検索の行の、表示モードのタグの右）。無ければ作る。データベースビューのときだけ見せる */
    function ensureGanttToggleButton() {
        var bar = (viewToggleBtn && viewToggleBtn.parentNode) || document.querySelector('.outliner-search-bar');
        if (!bar) { return null; }
        var btn = bar.querySelector('.outliner-gantt-toggle-btn');
        if (!btn) {
            btn = document.createElement('button');
            btn.type = 'button';
            btn.className = 'outliner-gantt-toggle-btn';
            if (viewToggleBtn && viewToggleBtn.parentNode === bar) { bar.insertBefore(btn, viewToggleBtn.nextSibling); }
            else { bar.appendChild(btn); }
        }
        // onclick 代入で冪等に（init が 2 回走っても 1 click = 1 回）
        btn.onclick = function () { setGanttPaneShown(!isGanttShownInModel()); };
        return btn;
    }
    function updateGanttToggleButton() {
        var btn = ganttToggleBtn;
        if (!btn) { return; }
        var inDb = (VIEW_MODE === 'database');
        var on = inDb && isGanttShownInModel();
        btn.style.display = inDb ? '' : 'none';
        btn.classList.toggle('is-active', on);
        btn.setAttribute('aria-pressed', on ? 'true' : 'false');
        var title = on ? (i18n.outlinerGanttHide || 'Hide the Gantt chart') : (i18n.outlinerGanttShow || 'Show the Gantt chart');
        btn.title = title;
        btn.setAttribute('aria-label', title);
        btn.innerHTML = ICON_GANTT;
        var label = document.createElement('span');
        label.className = 'outliner-gantt-toggle-label';
        label.textContent = i18n.outlinerGanttToggle || 'Show Gantt chart';   // 「ガントチャートを表示」— 出している間は押した形（aria-pressed）
        btn.appendChild(label);
    }

    /**
     * ガントチャートの欄を出す・隠す（データベースビューのボタン — D1）。.out ごとに覚える（model.gantt.show）。
     * 出すと開始日・終了日（Date）と担当者（マルチセレクト）の列を表の右に足す（同じ名前の列があればそれを使う — 描くときの
     * ensureGanttColumns）。足した列と一緒に戻せるよう、出す・隠すは 1 回の操作 = 1 回の undo（undo は gantt.show も戻す —
     * keepViewSettings の fromSnapshot）
     */
    function setGanttPaneShown(on) {
        if (!model || VIEW_MODE !== 'database' || typeof OutlinerGantt === 'undefined') { return; }
        on = !!on;
        if (isGanttShownInModel() === on) { return; }
        saveSnapshot();
        if (!model.gantt || typeof model.gantt !== 'object' || Array.isArray(model.gantt)) { model.gantt = {}; }
        if (on) { model.gantt.show = true; } else { delete model.gantt.show; }
        renderTree();
        updateGanttToggleButton();
        scheduleSyncToHost();
    }

    /**
     * 欄が画面に出てくるときは、開始日・終了日の列（と、まだ決めていなければ担当者の列）を表に足す（D1・D2。前にガントが足した列 →
     * 同じ名前の列 → 新しい列。OutlinerGantt.prepareColumns）。renderTableMode が表を描く前に呼ぶ。
     *  - 足すのは: 欄を出す操作（setGanttPaneShown — その操作と同じ undo）・ファイルを開いた（init / ファイル切替 — 開いた中身に入る。
     *    rc.13・rc.14 の 'gantt' の .out も。保存すると列ごと書く）・データベースビューへ切り替えた / undo・redo で欄が戻った
     *    （= 欄がまだ出ていない）。ほかは日付を書く操作の中（OutlinerGantt の materialize — その操作と同じ undo）
     *  - 欄を出したままの描き直し（外の変更・S3 同期・undo / redo・表の操作）では足さない: ほかの機械（欄を隠していた）や MCP が消した
     *    列を黙って作り直し、次の関係ない編集で disk に書き戻さない。足すまでは planColumns の「まだ無い列」で描く
     * 戻り値 = prepareColumns の結果（使う既にある列の名前 — 知らせる）/ null
     */
    var ganttColumnsDue = false;   // ファイルを開いた: 次のデータベースビューの描画で足す（欄を出したまま別のファイルに替わったときも）
    function ensureGanttColumns() {
        var due = ganttColumnsDue;
        ganttColumnsDue = false;
        if (!ganttPaneWanted() || !OutlinerGantt.prepareColumns) { return null; }
        if (!due && OutlinerGantt.isActive()) { return null; }
        var r = OutlinerGantt.prepareColumns(model, { labels: OutlinerGantt.columnLabels(i18n) });
        if (r && r.changed) { ensureColumnsForTable(); }
        return r;
    }

    /**
     * 欄を出している間（表そのものが横にスクロールする）: セルが表の見えている所の外なら、表を横にスクロールして見せる
     * （欄の Enter / F2 で、見えない outline の列のセルで打たせない）
     */
    function revealTableCellInTree(cellEl) {
        if (!treeEl || !cellEl) { return; }
        var tr = treeEl.getBoundingClientRect(), cr = cellEl.getBoundingClientRect();
        var viewL = tr.left + treeEl.clientLeft, viewR = viewL + treeEl.clientWidth;
        if (cr.left < viewL - 0.5) { treeEl.scrollLeft -= (viewL - cr.left); }
        else if (cr.right > viewR + 0.5) { treeEl.scrollLeft += Math.min(cr.right - viewR, cr.left - viewL); }
    }

    /** 表を描いたあと（renderTableMode の末尾）: 欄を出す .out なら右に描き、出さないなら外す */
    function syncGanttPane(prepared) {
        if (!ganttPaneWanted()) { destroyGanttPane(); return; }
        OutlinerGantt.render(model, treeEl, ganttCtx());
        if (prepared && prepared.reused && prepared.reused.length) {
            // 値の入っている既にある列を使うときは、初めて使ったときに 1 回知らせる（取り違えていれば「使う列」で変えられる）
            OutlinerGantt.notify((i18n.outlinerGanttUsingColumns || 'Using the existing columns ({columns}). Change them with Columns.')
                .replace('{columns}', function () { return prepared.reused.join(' / '); }));
        }
    }

    /**
     * D3 を Database Mode にも（spec 20261207-1301）: Gantt の開始日・終了日の列の Date のセルを打ち直した・貼り付けたら、
     * 後ろのタスクを重ならないようにずらす（Gantt のドラッグと同じ OutlinerGantt の計算。呼ぶ側の undo の中）。
     * ずらしたノードのセルの表示も描き直す（打っている欄は描き直さない — 表ごと描き直すと入力が切れる）
     */
    function pushGanttSuccessorsAfterCellEdit(nodeId, colId) {
        if (!model || typeof OutlinerGantt === 'undefined' || !OutlinerGantt.pushAfterDateEdit) { return; }
        var r = OutlinerGantt.pushAfterDateEdit(model, nodeId, colId);
        var ids = (r && r.ids) ? r.ids : [];
        if (VIEW_MODE !== 'database') { invalidateGanttTableView(); return; }
        for (var i = 0; i < ids.length; i++) {
            [r.start, r.end].forEach(function (cid) {
                var cellEl = findTableCellEl({ nodeId: ids[i], colId: cid });
                if (cellEl && cellEl._tableCellApi && cellEl._tableCellApi.refresh) { cellEl._tableCellApi.refresh(); }
            });
        }
        ganttDateCellWritten([nodeId].concat(ids), colId);
    }

    // ── spec 20261211-1109-gantt-parent-frame: 表の親の開始日・終了日（D1 / D2 / D3）。計算は OutlinerModel.GanttCore（保存の書き直し・
    //    ガントチャートと同じ）。自動の親は子から計算した値を少し薄い字で（保存の前でも）、独立の親は開始日のセルの頭に 📌 ──
    var ganttTableViewCache = null;   // { model, cols, modes, spans }（表を描くたび・日付のセルを書いたら作り直す）
    function ganttCoreOrNull() {
        return (typeof OutlinerModel !== 'undefined' && OutlinerModel.GanttCore) ? OutlinerModel.GanttCore : null;
    }
    function invalidateGanttTableView() { ganttTableViewCache = null; }
    function ganttTableView() {
        if (ganttTableViewCache && ganttTableViewCache.model === model) { return ganttTableViewCache; }
        var C = ganttCoreOrNull();
        var v = (C && model) ? C.viewOf(model) : { cols: null, modes: Object.create(null), spans: Object.create(null) };
        v.model = model;
        ganttTableViewCache = v;
        return v;
    }
    /** その列が Gantt の開始日（'start'）・終了日（'end'）の列か（どちらでもなければ null） */
    function ganttDateRole(v, col) {
        if (!v.cols || !col) { return null; }
        return (col.id === v.cols.start.id) ? 'start' : ((col.id === v.cols.end.id) ? 'end' : null);
    }
    /**
     * 親の Gantt の日付のセルに出す値: 自動の親 = 子の最初〜最後（auto: true）・独立の親 = 自分の値（開始日は pin: true）。
     * Gantt の列でない・親でない・印の無い自動の親で子に日付が無い（保存しても変えない）ときは null（自分の値をそのまま出す）
     */
    function ganttDateCellView(nodeId, col) {
        var v = ganttTableView();
        var which = ganttDateRole(v, col);
        var pd = which ? ganttCoreOrNull().parentDates(model, v, nodeId) : null;   // 正典（MCP の fractal_get と同じ値）
        if (!pd) { return null; }
        return { value: pd[which], auto: pd.mode === 'auto', pin: pd.mode === 'independent' && which === 'start' };
    }
    /** 親の Gantt の開始日・終了日のセルか（打っている途中は書かない — 確定してから独立にする。spec 20261211-1109 D3） */
    function isGanttParentDateCell(nodeId, col) {
        var v = ganttTableView();
        return !!(ganttDateRole(v, col) && v.modes && Object.prototype.hasOwnProperty.call(v.modes, nodeId));
    }
    /**
     * 表で親の開始日・終了日を打った・選んだ・貼った（呼ぶ側の undo の中・後ろを押す前 — D3）: その親を独立にする。印を外し、打った
     * 日付・もう片方は今の値（自動なら子から計算した値）のまま。逆さになるときは今の長さを保ってもう片方を動かす（独立は開始 ≤ 終了の
     * 枠 — 逆さのままだと描けない）。空にした（Delete・欄を空にして確定）: 独立の親は自動に戻す — 「子に合わせる」と同じ（印を付け、
     * 開始日・終了日に子の最初〜最後。子に日付が無ければ空。後ろは呼ぶ側の pushGanttSuccessorsAfterCellEdit が押す）。自動の親は
     * 子から計算した値を出しているので何もしない（自分の値を出している — 印の無い自動の親で子に日付が無い — ならその値を消す）。
     * Gantt の列でない・親でなければ false（呼ぶ側がふつうに書く）
     */
    function writeGanttParentDate(node, col, value) {
        var v = ganttTableView();
        var C = ganttCoreOrNull();
        var which = ganttDateRole(v, col);
        if (!C || !which || !node || !Object.prototype.hasOwnProperty.call(v.modes, node.id)) { return false; }
        if (!value) {
            if (v.modes[node.id] === 'independent') {
                var modes = Object.create(null);
                for (var mk in v.modes) { modes[mk] = v.modes[mk]; }
                modes[node.id] = 'auto';
                var dates = C.collectOwnDates(model, v.cols);
                delete dates[node.id];
                var sp = C.computeSpans(model, dates, modes)[node.id];
                C.setAutoMark(node, true);
                [['start', v.cols.start], ['end', v.cols.end]].forEach(function (rc) {
                    var old = getCellValue(node.id, rc[1].id, rc[1].type) || '';
                    var nv = sp ? C.valueForColumn(rc[1], sp[rc[0]], old) : '';
                    if (nv !== old) { setCellValue(node.id, rc[1].id, nv); }
                });
            } else if (!ganttDateCellView(node.id, col)) {
                setCellValue(node.id, col.id, '');
            }
            invalidateGanttTableView();
            return true;
        }
        var otherCol = (which === 'start') ? v.cols.end : v.cols.start;
        var curView = ganttDateCellView(node.id, col);
        var cur = curView ? curView.value : (getCellValue(node.id, col.id, col.type) || '');
        var otherView = ganttDateCellView(node.id, otherCol);
        var otherVal = otherView ? otherView.value : (getCellValue(node.id, otherCol.id, otherCol.type) || '');
        var mine = C.parseDay(value), other = C.parseDay(otherVal);
        if (mine !== null && other !== null && (which === 'start' ? mine > other : mine < other)) {
            var a = C.parseDay(cur);
            var len = (a !== null) ? Math.abs(other - a) : 0;
            otherVal = C.valueForColumn(otherCol, (which === 'start') ? mine + len : mine - len, otherVal);
        }
        C.setAutoMark(node, false);
        setCellValue(node.id, col.id, value);
        if (otherVal !== (getCellValue(node.id, otherCol.id, otherCol.type) || '')) { setCellValue(node.id, otherCol.id, otherVal); }
        invalidateGanttTableView();
        return true;
    }
    /**
     * 日付のセルを書いたあと（呼ぶ側が書いて、そのセルを描き直す）: Gantt の開始日・終了日の列なら、書いたノード（・ずらしたノード）と
     * その祖先の親の日付のセルを描き直す（自動の親は子から — 保存の前でも表とガントチャートが食い違わない。書いた親自身の 📌・薄い字も）
     */
    function ganttDateCellWritten(ids, colId) {
        invalidateGanttTableView();
        var v = ganttTableView();
        if (!v.cols || (colId !== v.cols.start.id && colId !== v.cols.end.id) || VIEW_MODE !== 'database') { return; }
        var seen = Object.create(null);
        for (var i = 0; i < ids.length; i++) {
            var cur = ids[i], guard = 0;
            while (cur && !seen[cur] && model.getNode(cur) && guard++ < 10000) {
                seen[cur] = true;
                if (Object.prototype.hasOwnProperty.call(v.modes, cur)) {
                    [v.cols.start.id, v.cols.end.id].forEach(function (cid) {
                        var cellEl = findTableCellEl({ nodeId: cur, colId: cid });
                        if (cellEl && cellEl._tableCellApi && cellEl._tableCellApi.refresh) { cellEl._tableCellApi.refresh(); }
                    });
                }
                cur = model.getNode(cur).parentId;
            }
        }
    }

    function ganttCtx() {
        return {
            i18n: i18n,
            fileKey: currentOutFileKey,
            getModel: function () { return model; },
            getFocusedNodeId: function () { return focusedNodeId; },
            // 欄で行を選んだ: 表のその行にも focus の色（setFocusedNode — 表のセルの枠は、欄に focus が移ると外れる）
            setFocusedNodeId: function (id) { if (id && model && model.getNode(id)) { setFocusedNode(id); } },
            // 表の行（outline の列のセル）を上から順に。欄はこれを測って行の高さ・位置をそろえる（D3）
            tableRows: function () {
                var out = [];
                var kids = treeEl ? treeEl.children : [];
                for (var i = 0; i < kids.length; i++) {
                    var c = kids[i];
                    if (c.classList && c.classList.contains('outliner-cell-outliner') && c.dataset && c.dataset.id) { out.push({ id: c.dataset.id, el: c }); }
                }
                return out;
            },
            // 表の見出しの行（列の名前）。欄の目盛りの見出しを同じ高さにする
            tableHeader: function () {
                var kids = treeEl ? treeEl.children : [];
                for (var i = 0; i < kids.length; i++) {
                    if (kids[i].classList && kids[i].classList.contains('outliner-col-header')) { return kids[i]; }
                }
                return null;
            },
            // 1 回の操作 = 1 回の undo（OutlinerGantt が確定の直前に呼ぶ）
            pushUndo: function () { saveSnapshot(null, 'action'); },
            scheduleSync: scheduleSyncToHost,
            // ドラッグの間は外の変更（同じファイルの書き換え）の取り込みを待たせる（描き直すと操作が切れる）
            markEditing: function () { markActivelyEditing(); },
            rerender: function () { renderTree(); },
            // 列を足すとき（materialize）、outline の列も Database Mode と同じ形に
            ensureOutlineColumn: function () { ensureColumnsForTable(); },
            // 欄で Enter / F2 / ダブルクリック: 表のその行の outline の列を編集する（表の編集と同じ道 — 名前の書き換え）。
            // 表を横にスクロールしてその列が見えていなければ、見える所まで表をスクロールしてから（見えないセルで打たせない —
            // beginTableCellEdit は preventScroll で focus する）
            editRow: function (id) {
                var cellEl = findTableCellEl({ nodeId: id, colId: tableOutlinerColId() });
                if (!cellEl) { return; }
                revealTableCellInTree(cellEl);
                beginTableCellEdit(cellEl, {});
            }
        };
    }

    // ========================================================================
    // Phase F2: Table mode (table editor)
    // ========================================================================

    // 列幅 / 列タイプ defaults
    var DEFAULT_OUTLINER_COL_WIDTH = 320;
    var DEFAULT_OTHER_COL_WIDTH = 200;
    var MIN_COLUMN_WIDTH = 120;

    /** 列定義が空でも outliner 列だけは常に存在する。table mode 切替時に補完。 */
    function ensureColumnsForTable() {
        if (!model.columns || !Array.isArray(model.columns) || model.columns.length === 0) {
            model.columns = [
                {
                    id: 'col_outliner',
                    type: 'outliner',
                    name: 'Outline',
                    width: DEFAULT_OUTLINER_COL_WIDTH
                }
            ];
        }
        // outliner 列は常に存在し、必ず先頭。無ければ insert、ずれていたら sort
        var hasOutliner = model.columns.some(function (c) { return c.type === 'outliner'; });
        if (!hasOutliner) {
            model.columns.unshift({
                id: 'col_outliner',
                type: 'outliner',
                name: 'Outline',
                width: DEFAULT_OUTLINER_COL_WIDTH
            });
        }
        // outliner 列を強制的に先頭に
        model.columns.sort(function (a, b) {
            if (a.type === 'outliner' && b.type !== 'outliner') return -1;
            if (a.type !== 'outliner' && b.type === 'outliner') return 1;
            return 0;
        });
        // 各列に width 補完
        for (var i = 0; i < model.columns.length; i++) {
            var col = model.columns[i];
            if (typeof col.width !== 'number' || col.width < MIN_COLUMN_WIDTH) {
                col.width = (col.type === 'outliner')
                    ? DEFAULT_OUTLINER_COL_WIDTH
                    : DEFAULT_OTHER_COL_WIDTH;
            }
        }
    }

    /** node.columnValues[colId] を読む。値が無ければ default を返す（multiselect・dblink は配列）。 */
    function getCellValue(nodeId, colId, colType) {
        var isArr = (colType === 'multiselect' || colType === 'dblink');
        var node = model.getNode(nodeId);
        if (!node || !node.columnValues) {
            return isArr ? [] : '';
        }
        var v = node.columnValues[colId];
        if (v === undefined || v === null) {
            return isArr ? [] : '';
        }
        return v;
    }

    /** node.columnValues[colId] に値を書く。 */
    function setCellValue(nodeId, colId, value) {
        var node = model.getNode(nodeId);
        if (!node) return;
        if (!node.columnValues) node.columnValues = {};
        node.columnValues[colId] = value;
    }

    /** table mode の renderTree。
     *  注意: renderTree() 経由で呼ばれる時は innerHTML が既にクリア済だが、
     *  操作ハンドラから直接呼ばれる場合があるので、この関数自身で必ずクリアする。 */
    function renderTableMode() {
        ensureColumnsForTable();
        // spec 20261210-1832: ガントチャートの欄を出す .out は、開始日・終了日（・担当者）の列を表に足してから描く
        var ganttPrepared = ensureGanttColumns();
        invalidateGanttTableView();   // spec 20261211-1109: 親の日付のセル（自動は子から）は今の model で計算し直す（描く間は 1 回だけ）
        // 欄を出している間は表（treeEl）そのものが縦横にスクロールする: 描き直しの前の位置を覚え、描いたあとに戻す
        // （中身を空にしたあとに位置を読む処理が入ると 0 に詰められるため）
        var ganttKeepScroll = (ganttPaneWanted() && OutlinerGantt.isActive())
            ? { top: treeEl.scrollTop, left: treeEl.scrollLeft } : null;
        // 20261106-1700 D10: 選択肢の編集中（セルの中の入力欄）に描き直すと入力欄が消えるので閉じ、
        // 打っていた所なら描き直したあと選択モードの同じセルへ戻す
        var reselectKey = null;
        if (activeDropdownEl) {
            var editingKey = activeDropdownReturnFocusEl ? tableCellKey(activeDropdownReturnFocusEl) : null;
            var typing = !!(activeDropdownInput && document.activeElement === activeDropdownInput);
            closeMultiselectDropdown({ refocus: false });
            if (typing) { reselectKey = editingKey; }
        }
        treeEl.innerHTML = '';
        treeEl.dataset.viewMode = 'database';
        updateBreadcrumb();

        // spec 20261211-1033 D3: 隠した列（DB リンク列の「表示しない」）は描かない（列の並び・幅・セルの隣は描く列で数える）
        var cols = visibleTableColumns();
        // grid-template-columns: 各列の width を px で並べる
        var widthSpec = cols.map(function (c) { return c.width + 'px'; }).join(' ');
        treeEl.style.display = 'grid';
        treeEl.style.gridTemplateColumns = widthSpec;
        // width / min-width は inline で書かない (CSS で overflow-x: auto を効かせる)
        treeEl.style.width = '';
        treeEl.style.minWidth = '';

        // 列ヘッダー row
        var headerFragment = document.createDocumentFragment();
        for (var ci = 0; ci < cols.length; ci++) {
            var col = cols[ci];
            var headerEl = createColumnHeaderElement(col, ci);
            headerFragment.appendChild(headerEl);
        }
        treeEl.appendChild(headerFragment);

        // 各 visible node の row + 各列セル
        var searchQuery = null;
        if (currentSearchResult && searchInput) {
            searchQuery = OutlinerSearch.parseQuery(searchInput.value || '');
        }

        var rowFragment = document.createDocumentFragment();
        if (searchFocusMode && currentSearchResult) {
            // フォーカスモード: マッチした node を全部 (どの階層でも) flat に並べ、
            // 各マッチの直下に子孫を depth+1 以降で並べる
            renderTableFocusRows(rowFragment, searchQuery, cols);
        } else {
            var rootIds;
            if (currentScope.type === 'subtree' && currentScope.rootId) {
                var scopeNode = model.getNode(currentScope.rootId);
                // 20261018-1512 D1: outliner mode（renderTree のスコープヘッダー）と同じく、scope ノード自身を
                // 先頭行（depth 0・バレットなし）に出し、その子を depth 0 から並べる（旧: 子だけ = 頂点が消えていた）
                if (scopeNode) {
                    var headerStart = rowFragment.childNodes.length;
                    renderTableRowSingle(scopeNode, 0, searchQuery, cols, rowFragment);
                    // 先頭列が outliner 列とは限らないので、この行のセルから outliner 列のセルを選ぶ
                    for (var hi = headerStart; hi < rowFragment.childNodes.length; hi++) {
                        var hc = rowFragment.childNodes[hi];
                        if (hc.classList && hc.classList.contains('outliner-cell-outliner')) { hc.classList.add('outliner-scope-header'); break; }
                    }
                }
                rootIds = (scopeNode && scopeNode.children) ? scopeNode.children : [];
            } else {
                rootIds = model.rootIds;
            }
            renderTableRows(rootIds, rowFragment, 0, searchQuery, cols);
        }
        treeEl.appendChild(rowFragment);
        if (ganttKeepScroll) {
            if (treeEl.scrollTop !== ganttKeepScroll.top) { treeEl.scrollTop = ganttKeepScroll.top; }
            if (treeEl.scrollLeft !== ganttKeepScroll.left) { treeEl.scrollLeft = ganttKeepScroll.left; }
        }
        // 20261106-1700: セル選択モードの枠を描き直したセルに付け直す（受け口は treeEl の外なので focus は残っている）
        var reselectEl = reselectKey ? findTableCellEl(reselectKey) : null;
        if (reselectEl) { selectTableCell(reselectEl); } else { reapplyTableSel(); }
        // spec 20261210-1832: ガントチャートの欄（表を包んで右に出す。出さない .out なら外す）
        syncGanttPane(ganttPrepared);
        // spec 20261211-1033: DB リンク列のヘッダーの印（読めない・つながりの切れた・古い形の列）
        dbRelPaintHeaders();
    }

    /** table mode フォーカス検索: マッチ node を depth=0 として並べ、子孫は depth+1 以降 */
    function renderTableFocusRows(parentEl, searchQuery, cols) {
        var query = OutlinerSearch.parseQuery(searchInput.value || '');
        if (!query) return;
        var allNodeIds = (currentScope.type === 'subtree' && currentScope.rootId)
            ? [currentScope.rootId].concat(model.getDescendantIds(currentScope.rootId))
            : Object.keys(model.nodes);
        var directMatches = [];
        for (var i = 0; i < allNodeIds.length; i++) {
            var nid = allNodeIds[i];
            if (searchEngine._matches(nid, query)) {
                directMatches.push(nid);
            }
        }
        for (var m = 0; m < directMatches.length; m++) {
            var matchId = directMatches[m];
            var node = model.getNode(matchId);
            if (!node) continue;
            // 親 chain がある match には breadcrumb (祖先パンくず) を表示。
            // grid-column: 1 / -1 で全列分の幅を占有。
            var ancestryEl = createFocusAncestryBreadcrumb(matchId);
            if (ancestryEl) {
                ancestryEl.style.gridColumn = '1 / -1';
                parentEl.appendChild(ancestryEl);
            }
            // この match を depth=0 として 1 row 描画 + 子孫を depth+1 で並べる
            renderTableRowSingle(node, 0, searchQuery, cols, parentEl);
            if (node.children && node.children.length > 0 && !node.collapsed) {
                renderTableFocusDescendants(node.children, parentEl, 1, searchQuery, cols);
            }
        }
    }

    /** focus mode: 子孫を全描画 (検索フィルタなし、ただし collapsed を尊重) */
    function renderTableFocusDescendants(nodeIds, parentEl, depth, searchQuery, cols) {
        for (var i = 0; i < nodeIds.length; i++) {
            var node = model.getNode(nodeIds[i]);
            if (!node) continue;
            renderTableRowSingle(node, depth, searchQuery, cols, parentEl);
            if (node.children && node.children.length > 0 && !node.collapsed) {
                renderTableFocusDescendants(node.children, parentEl, depth + 1, searchQuery, cols);
            }
        }
    }

    /** 1 node = 1 row (col 個の grid item) を append する内部 helper */
    function renderTableRowSingle(node, depth, searchQuery, cols, parentEl) {
        for (var c = 0; c < cols.length; c++) {
            var col = cols[c];
            var cellEl;
            if (col.type === 'outliner') {
                cellEl = createNodeElement(node, depth, searchQuery);
                cellEl.classList.add('outliner-cell-outliner');
            } else if (col.type === 'text') {
                cellEl = createTextCellElement(node, col, searchQuery);
            } else if (col.type === 'multiselect') {
                cellEl = createMultiselectCellElement(node, col, searchQuery);
            } else if (col.type === 'date' || col.type === 'datetime') {
                cellEl = createDateCellElement(node, col, searchQuery);
            } else if (col.type === 'dblink') {
                cellEl = createDbLinkCellElement(node, col, searchQuery);
            } else {
                cellEl = document.createElement('div');
                cellEl.className = 'outliner-cell-unknown';
            }
            parentEl.appendChild(cellEl);
        }
    }

    function renderTableRows(nodeIds, parentEl, depth, searchQuery, cols) {
        if (!nodeIds || nodeIds.length === 0) return;
        for (var i = 0; i < nodeIds.length; i++) {
            var nodeId = nodeIds[i];
            var node = model.getNode(nodeId);
            if (!node) continue;
            if (currentSearchResult && !currentSearchResult.has(nodeId)) continue;
            // タスクモード active filter: checked=true の node は枝ごと描画スキップ
            if (isHiddenByTaskFilter(nodeId)) continue;

            // 各 row につき col 個の grid item を append
            for (var c = 0; c < cols.length; c++) {
                var col = cols[c];
                var cellEl;
                if (col.type === 'outliner') {
                    // Outliner 列: 既存の outliner-node 構造をそのまま grid item に
                    cellEl = createNodeElement(node, depth, searchQuery);
                    cellEl.classList.add('outliner-cell-outliner');
                } else if (col.type === 'text') {
                    cellEl = createTextCellElement(node, col, searchQuery);
                } else if (col.type === 'multiselect') {
                    cellEl = createMultiselectCellElement(node, col, searchQuery);
                } else if (col.type === 'date' || col.type === 'datetime') {
                    cellEl = createDateCellElement(node, col, searchQuery);
                } else if (col.type === 'dblink') {
                    cellEl = createDbLinkCellElement(node, col, searchQuery);
                } else {
                    cellEl = document.createElement('div');
                    cellEl.className = 'outliner-cell-unknown';
                    cellEl.textContent = '';
                }
                parentEl.appendChild(cellEl);
            }

            // 子: collapsed なら描画しない
            if (node.children && node.children.length > 0 && !node.collapsed) {
                renderTableRows(node.children, parentEl, depth + 1, searchQuery, cols);
            }
        }
    }

    function createColumnHeaderElement(col, index) {
        var el = document.createElement('div');
        el.className = 'outliner-col-header';
        el.dataset.colId = col.id;
        el.dataset.colType = col.type;
        el.dataset.colIndex = String(index);
        var label = document.createElement('span');
        label.className = 'outliner-col-header-label';
        label.textContent = col.name || '';
        el.appendChild(label);
        // 右端のメニューボタン: 右クリックと同じメニューを出す（右クリックに気づかなくても列の操作が分かるように）
        el.appendChild(createColumnMenuButton(col));

        // outliner 列以外: D&D 並べ替え + 右クリック menu (rename / insert / remove)
        // outliner 列: D&D 不可、右クリック menu のみ (rename / insert right)
        if (col.type !== 'outliner') {
            el.draggable = true;
            el.title = 'Drag to reorder. Right-click for menu.';
            attachColumnHeaderHandlers(el, col);
        } else {
            el.title = 'Right-click for menu';
            attachColumnHeaderContextOnly(el, col);
        }
        // resize handle (右端 6px、F2.3 で実装)
        var resizeHandle = document.createElement('div');
        resizeHandle.className = 'outliner-col-resize-handle';
        attachColumnResizeHandler(resizeHandle, col);
        el.appendChild(resizeHandle);

        // 右端「+ Add column」ボタンは最後の列のヘッダー右に置く (renderTableMode 終端で追加)
        return el;
    }

    /** 列ヘッダー右端のメニューボタン。押すとボタンの下に右クリックと同じメニュー。開いているときにもう一度押すと閉じる */
    function createColumnMenuButton(col) {
        var btn = document.createElement('button');
        btn.className = 'outliner-col-menu-btn';
        btn.type = 'button';
        btn.draggable = false;
        btn.title = 'Column menu';
        btn.setAttribute('aria-label', 'Column menu');
        btn.setAttribute('aria-haspopup', 'menu');
        btn.innerHTML = ICON_COL_MENU;
        // ヘッダーの D&D（並べ替え）を始めない: dragstart はヘッダー（draggable の親）に来るので、押している間だけ親を draggable から外す
        btn.addEventListener('mousedown', function (e) {
            e.stopPropagation();
            var headerEl = btn.parentNode;
            if (!headerEl || !headerEl.draggable) return;
            headerEl.draggable = false;
            window.addEventListener('mouseup', function () { headerEl.draggable = true; }, { once: true, capture: true });
        });
        btn.addEventListener('click', function (e) {
            e.preventDefault();
            e.stopPropagation();
            var existing = document.querySelector('.outliner-col-ctx-menu');
            if (existing && existing.__anchorEl === btn) {
                existing.__close();
                return;
            }
            var r = btn.getBoundingClientRect();
            openColumnContextMenu({ clientX: r.left, clientY: r.bottom + 2 }, col, { anchorEl: btn });
        });
        return btn;
    }

    /** Add column ボタン (一番右の列の resize handle 横に置く想定。F2.3 で full impl) */
    function createAddColumnButton() {
        var btn = document.createElement('button');
        btn.className = 'outliner-col-add-btn';
        btn.type = 'button';
        btn.textContent = '+';
        btn.title = 'Add column';
        btn.addEventListener('click', function (e) {
            e.preventDefault();
            e.stopPropagation();
            openAddColumnDialog();
        });
        return btn;
    }

    /** 隣のセル（treeEl の直下に行 × 列の順で並ぶ grid item）。無ければ null。
     *  el = 今のセル要素 (.outliner-node もしくは .outliner-cell-text/.outliner-cell-multiselect/.outliner-cell-date)
     *  dir = 'up' | 'down' | 'left' | 'right'
     *  編集のまま移る moveTableCell と、セル選択モードの移動（20261106-1700 D3）で共用する */
    function tableCellNeighbor(el, dir) {
        if (!treeEl || VIEW_MODE !== 'database') return null;
        var cells = Array.prototype.slice.call(treeEl.children).filter(function (c) {
            return c.classList && (
                c.classList.contains('outliner-node') ||
                c.classList.contains('outliner-cell-text') ||
                c.classList.contains('outliner-cell-multiselect') ||
                c.classList.contains('outliner-cell-date') ||
                c.classList.contains('outliner-cell-dblink')
            );
        });
        var cols = visibleTableColumns();   // 描いた列（隠した列を除く — spec 20261211-1033 D3）
        var ncols = cols.length;
        if (ncols === 0) return null;
        var idx = cells.indexOf(el);
        if (idx < 0) return null;
        var rowIdx = Math.floor(idx / ncols);
        var colIdx = idx % ncols;
        var targetIdx = -1;
        if (dir === 'left' && colIdx > 0) targetIdx = idx - 1;
        else if (dir === 'right' && colIdx < ncols - 1) targetIdx = idx + 1;
        else if (dir === 'up' && rowIdx > 0) targetIdx = idx - ncols;
        else if (dir === 'down' && rowIdx < Math.floor((cells.length - 1) / ncols)) targetIdx = idx + ncols;
        if (targetIdx < 0 || targetIdx >= cells.length) return null;
        return cells[targetIdx];
    }

    /** table cell 間の移動（編集モードのまま隣のセルへ — 移った先も編集モード。20261106-1700 D9）
     *  return: focus 移動できたら true
     */
    function moveTableCell(el, dir) {
        var targetEl = tableCellNeighbor(el, dir);
        if (!targetEl) return false;
        focusTableCell(targetEl, dir);
        return true;
    }

    /** 隣のセルを編集モードにする。dir（来た向き）でカーソルの置き場を決める: → で来たら先頭 / ← で来たら末尾 /
     *  ↓ で来たら先頭 / ↑ で来たら末尾。dir が無い（Tab 等）ときは従来どおり末尾 */
    function focusTableCell(cellEl, dir) {
        if (!cellEl) return;
        var toStart = (dir === 'right' || dir === 'down');
        function place(el) {
            try { if (toStart) { setCursorToStart(el); } else { setCursorToEnd(el); } } catch (e) {}
        }
        if (cellEl.classList.contains('outliner-node')) {
            var textEl = cellEl.querySelector('.outliner-text');
            if (textEl) {
                textEl.focus();
                place(textEl);
            }
        } else if (cellEl.classList.contains('outliner-cell-text')) {
            cellEl.focus();
            place(cellEl);
        } else if (cellEl.classList.contains('outliner-cell-multiselect') || cellEl.classList.contains('outliner-cell-dblink')) {
            // 20261106-1700 D9 / D10: 編集のまま来たら選択肢もセルの中のカーソル（一覧は文字を打つまで出さない）。DB リンクも同じ
            if (cellEl._tableCellApi) { cellEl._tableCellApi.beginEdit({}); }
        } else if (cellEl.classList.contains('outliner-cell-date')) {
            // 20261106-1700 D9: 編集のまま来たら Date / Date & Time も入力欄（カレンダーは開かない）。
            // カーソルは来た向きで先頭 / 末尾（文字のセルと同じ）
            if (cellEl._tableCellApi) { cellEl._tableCellApi.beginEdit({ caret: toStart ? 'start' : 'end' }); }
        }
    }

    /** contenteditable のセル（.outliner-cell-text / outline 列の .outliner-text）で、カーソルが
     *  1 行目（top）・最後の行（bottom）にいるか。折り返しも見た目の行で判定する。
     *  Selection が範囲選択なら null（矢印は native に任せる）。矩形が取れないときは文字位置（先頭 / 末尾）で代用 */
    function caretVisualEdges(el) {
        var sel = window.getSelection ? window.getSelection() : null;
        if (!sel || sel.rangeCount === 0) return null;
        var r = sel.getRangeAt(0);
        if (!r.collapsed || !el.contains(r.startContainer)) return null;
        var text = el.textContent || '';
        if (!text.length) return { top: true, bottom: true };
        var caretRects = r.getClientRects();
        var caret = caretRects.length ? caretRects[caretRects.length - 1] : null;
        var all = document.createRange();
        all.selectNodeContents(el);
        var rects = all.getClientRects();
        if (!caret || !rects.length) {
            var off = getCursorOffset(el);
            return { top: off === 0, bottom: off >= text.length };
        }
        var minTop = Infinity, maxBottom = -Infinity;
        for (var i = 0; i < rects.length; i++) {
            if (rects[i].width === 0 && rects[i].height === 0) continue;
            if (rects[i].top < minTop) minTop = rects[i].top;
            if (rects[i].bottom > maxBottom) maxBottom = rects[i].bottom;
        }
        var cs = getComputedStyle(el);
        var lh = parseFloat(cs.lineHeight);
        if (!(lh > 0)) lh = (parseFloat(cs.fontSize) || 13) * 1.3;
        return { top: caret.top - minTop < lh * 0.5, bottom: maxBottom - caret.bottom < lh * 0.5 };
    }

    /** table のセル間の矢印キー（編集モード。移った先も編集モード — 20261106-1700 D9）。
     *  - Cmd/Ctrl + 矢印: 常にセル移動（従来）
     *  - 素の矢印（2026-11-06 ユーザー依頼）:
     *      文字のセル・outline 列 … ↑ = 1 行目にいるとき上のセル / ↓ = 最後の行にいるとき下のセル /
     *                                ← = 先頭（1 行目の左端）のとき左のセル / → = 末尾（最後の行の右端）のとき右のセル。
     *                                それ以外はカーソルを動かす（'native'）
     *      date / datetime・選択肢の入力欄 … ↑↓ = 年月日・時刻の数字を変えずにセル移動 / ← は先頭・→ は末尾で隣のセル
     *      カーソルの無い要素 … 4 方向ともセル移動（date / 選択肢のセルそのものの focus は選択モードに替わるので、通常は来ない）
     *  セル選択モードの矢印は受け口（onTableSelKeydown）が扱う。
     *  返り値: true = 移動した（呼び出し側で preventDefault）/ 'native' = カーソルを動かすので他の処理をしない /
     *          false = 扱わない（呼び出し側の従来の処理へ） */
    function handleTableCellArrowKey(el, e) {
        if (VIEW_MODE !== 'database') return false;
        if (e.shiftKey || e.altKey) return false;
        if (e.isComposing || e.keyCode === 229) return false;
        var dir = null;
        if (e.key === 'ArrowLeft') dir = 'left';
        else if (e.key === 'ArrowRight') dir = 'right';
        else if (e.key === 'ArrowUp') dir = 'up';
        else if (e.key === 'ArrowDown') dir = 'down';
        if (!dir) return false;
        // セル要素を引き当て: el が 4 種類 cell のどれかなら自身、descendant (input, .outliner-text 等) なら closest を walk up
        var cellEl = el;
        if (!cellEl.classList.contains('outliner-cell-text') &&
            !cellEl.classList.contains('outliner-cell-multiselect') &&
            !cellEl.classList.contains('outliner-cell-date') &&
            !cellEl.classList.contains('outliner-cell-dblink')) {
            cellEl = el.closest(
                '.outliner-cell-text, .outliner-cell-multiselect, .outliner-cell-date, .outliner-cell-dblink, .outliner-node'
            );
        }
        if (!cellEl) return false;
        if (e.metaKey || e.ctrlKey) return moveTableCell(cellEl, dir);

        // 素の矢印
        if (el.tagName === 'INPUT') {
            // date / datetime の入力欄（1 行の文字の欄）: ↑↓ は数字を変えずにセル移動（隣が無くても数字は変えない）。
            // ← は先頭・→ は末尾のときだけ隣のセル、それ以外は欄の中でカーソルを動かす
            if (dir === 'up' || dir === 'down') return moveTableCell(cellEl, dir) || true;
            var ss = el.selectionStart, se = el.selectionEnd;
            if (ss !== se) return 'native';
            if (dir === 'left' && ss === 0) return moveTableCell(cellEl, dir) || 'native';
            if (dir === 'right' && ss >= (el.value || '').length) return moveTableCell(cellEl, dir) || 'native';
            return 'native';
        }
        var editable = el.isContentEditable ? el : null;
        if (!editable) {
            // カーソルの無い要素: 4 方向ともセル移動
            return moveTableCell(cellEl, dir);
        }
        var edges = caretVisualEdges(editable);
        if (!edges) return false;
        var text = editable.textContent || '';
        var off = getCursorOffset(editable);
        var atEdge = (dir === 'up') ? edges.top
            : (dir === 'down') ? edges.bottom
            : (dir === 'left') ? (off === 0)
            : (off >= text.length);
        if (!atEdge) return (dir === 'up' || dir === 'down') ? 'native' : false;
        return moveTableCell(cellEl, dir);
    }

    // ========================================================================
    // table のセル選択モード（spec 20261106-1700-table-cell-select-mode / D1〜D11）
    // ========================================================================
    // どのセル（outline の列・文字・Date・Date & Time・選択肢）も、既定は「選択モード」（カーソル無し・セルに枠）、
    // 編集モード = カーソルがセルの中にある状態（contenteditable / date の入力欄 / 選択肢のセルの中の入力欄に focus）。
    // 選択モードの間は、キーボードの focus を見えない受け口（tableSelProxy）1 つに置き、選んだセルに is-cell-selected を付ける。
    //  - 受け口は treeEl の外（.outliner-container）に置く: 表を描き直しても（renderTableMode）消えず、focus を失わない
    //  - 受け口は contenteditable にする: 編集できない要素に focus があると IME が働かず（ローマ字がそのまま来る）、
    //    copy / cut / paste のイベントも届かない（Chromium は clipboard のイベントを selection のある所へ配る）
    //  - 受け口の中身は選んだセルの文字（全選択）。Cmd+C / Cmd+X で copy / cut のイベントが来る。書く値は model から作る
    // outliner（非 table）のノードの選択モード（ADRL-0114 / 0119 = selectedNodeIds・Cmd+click / Shift+↑↓）とは別物で、
    // 両方が同時に立つこともある（そのときの Delete / Cmd+C / Cmd+X / Cmd+V は選んだノード（行）に今どおり効く）。
    var tableSel = null;        // { nodeId, colId } = 選択モードのセル（null = 選択モードでない）
    var tableSelEl = null;      // 選んだセルの要素（検索の focus モードで同じ行が 2 回出るとき、選んだ方を覚える）
    var tableSelProxy = null;   // キーボードの受け口（contenteditable の div）

    var TABLE_CELL_SELECTOR = '.outliner-node.outliner-cell-outliner, .outliner-cell-text, .outliner-cell-date, .outliner-cell-multiselect, .outliner-cell-dblink';

    /** table の outline 列の id */
    function tableOutlinerColId() {
        var cols = (model && model.columns) || [];
        for (var i = 0; i < cols.length; i++) { if (cols[i].type === 'outliner') return cols[i].id; }
        return null;
    }

    function tableColumnById(colId) {
        var cols = (model && model.columns) || [];
        for (var i = 0; i < cols.length; i++) { if (cols[i].id === colId) return cols[i]; }
        return null;
    }

    /** 要素 → それを含む table のセル（treeEl の直下の grid item）。セルの外なら null */
    function tableCellOf(t) {
        if (!t || t.nodeType !== 1 || !t.closest || !treeEl) return null;
        var c = t.closest(TABLE_CELL_SELECTOR);
        return (c && c.parentNode === treeEl) ? c : null;
    }

    /** セルの種類: 'outline' | 'text' | 'date' | 'multiselect' | 'dblink' | null */
    function tableCellKind(cellEl) {
        if (!cellEl || !cellEl.classList) return null;
        if (cellEl.classList.contains('outliner-cell-outliner')) return 'outline';
        if (cellEl.classList.contains('outliner-cell-text')) return 'text';
        if (cellEl.classList.contains('outliner-cell-date')) return 'date';
        if (cellEl.classList.contains('outliner-cell-multiselect')) return 'multiselect';
        if (cellEl.classList.contains('outliner-cell-dblink')) return 'dblink';
        return null;
    }

    /** セル → { nodeId, colId }（描き直しても同じセルを引き当てる鍵） */
    function tableCellKey(cellEl) {
        var kind = tableCellKind(cellEl);
        if (!kind) return null;
        if (kind === 'outline') {
            return cellEl.dataset.id ? { nodeId: cellEl.dataset.id, colId: tableOutlinerColId() } : null;
        }
        return (cellEl.dataset.nodeId && cellEl.dataset.colId)
            ? { nodeId: cellEl.dataset.nodeId, colId: cellEl.dataset.colId } : null;
    }

    function findTableCellEl(key) {
        if (!key || !key.nodeId || !treeEl || VIEW_MODE !== 'database') return null;
        var el = (key.colId && key.colId === tableOutlinerColId())
            ? treeEl.querySelector('.outliner-node.outliner-cell-outliner[data-id="' + key.nodeId + '"]')
            : treeEl.querySelector('[data-node-id="' + key.nodeId + '"][data-col-id="' + key.colId + '"]');
        return (el && el.parentNode === treeEl) ? el : null;
    }

    /** いま選んでいるセルの要素（描き直したあとは鍵で引き当て直す） */
    function currentTableSelCell() {
        if (!tableSel) return null;
        if (tableSelEl && tableSelEl.parentNode === treeEl) {
            var k = tableCellKey(tableSelEl);
            if (k && k.nodeId === tableSel.nodeId && k.colId === tableSel.colId) return tableSelEl;
        }
        tableSelEl = findTableCellEl(tableSel);
        return tableSelEl;
    }

    /** 先頭の行の colId の列のセル（無ければ先頭の行の outline の列） */
    function firstTableRowCell(colId) {
        var first = treeEl ? treeEl.querySelector('.outliner-node.outliner-cell-outliner') : null;
        if (!first || first.parentNode !== treeEl) return null;
        return findTableCellEl({ nodeId: first.dataset.id, colId: colId }) || first;
    }

    /** セルが編集モードか（カーソルがセルの中にある / date・選択肢の入力欄が開いている） */
    function isTableCellEditing(cellEl) {
        if (!cellEl) return false;
        if (cellEl.classList.contains('is-editing')) return true;
        var ae = document.activeElement;
        if (!ae || !cellEl.contains(ae)) return false;
        // date / 選択肢のセルそのものの focus は「表示のまま」（編集ではない）
        return ae !== cellEl || !!cellEl.isContentEditable;
    }

    /** 文字を打つ所（contenteditable・入力欄・date の picker）か */
    function isTableEditableTarget(t) {
        if (!t || t.nodeType !== 1) return false;
        return !!(t.isContentEditable || t.tagName === 'INPUT' || (t.closest && t.closest('.outliner-cell-date-picker')));
    }

    /** セルの中のボタン類（D2: 今どおり押せる）。{ el, drag?, link? } / null。
     *  drag = D&D の掴み: mousedown を止めると drag が始まらない（Chromium で実測）ので止めない */
    function tableCellControlOf(t, cellEl) {
        if (!t || !t.closest) return null;
        var c = t.closest('.outliner-bullet, .outliner-page-icon, .outliner-canvas-icon, .outliner-file-icon, .outliner-images');
        if (c && cellEl.contains(c)) return { el: c, drag: true };
        // spec 20261207-1300: 右端のボタン（カレンダー・時刻・▾）も。選択モードで押しても focus は受け口のまま（mousedown を止める）。
        // 止めても click は届き、native の picker は開く（Chromium で実測。showPicker() は使わない — L-20261106-native-date-input）
        c = t.closest('.outliner-checkbox, .outliner-scope-btn, .outliner-chip-remove, .outliner-cell-date-picker, .outliner-cell-multiselect-btn, .outliner-dblink-chip-remove, .outliner-cell-dblink-btn');
        if (c && cellEl.contains(c)) return { el: c, drag: false };
        c = t.closest('a[href]');
        if (c && cellEl.contains(c)) return { el: c, link: true };
        return null;
    }

    function ensureTableSelProxy() {
        if (tableSelProxy && tableSelProxy.isConnected) return tableSelProxy;
        var p = document.createElement('div');
        p.className = 'outliner-table-sel-proxy';
        p.contentEditable = 'true';
        p.tabIndex = -1;
        p.spellcheck = false;
        p.setAttribute('autocapitalize', 'off');
        p.setAttribute('autocorrect', 'off');
        p.setAttribute('aria-label', 'table cell');
        p.addEventListener('keydown', onTableSelKeydown);
        p.addEventListener('copy', function (e) { onTableSelClipboard(e, false); });
        p.addEventListener('cut', function (e) { onTableSelClipboard(e, true); });
        p.addEventListener('paste', onTableSelPaste);
        p.addEventListener('beforeinput', onTableSelBeforeInput);
        p.addEventListener('compositionend', onTableSelCompositionEnd);
        p.addEventListener('blur', onTableSelProxyBlur);
        // outliner の画面と一緒に隠れる所に置く（notes でほかの面に替わったら focus も外れる）
        var holder = (treeEl && treeEl.closest && treeEl.closest('.outliner-container')) || document.body;
        holder.appendChild(p);
        tableSelProxy = p;
        return p;
    }

    /** 受け口の中身を選んだセルの文字にして全選択する（空のセルでも copy / cut のイベントが来るように 1 文字は置く）。
     *  受け口は選んだセルの左上に置く（IME の候補の窓がセルの近くに出る） */
    function syncTableSelProxy(cellEl) {
        var p = tableSelProxy;
        if (!p || !cellEl) return;
        var txt = tableCellCopyText(cellEl);
        p.textContent = txt ? txt : ' ';
        var rc = cellEl.getBoundingClientRect();
        p.style.left = Math.max(0, Math.round(rc.left)) + 'px';
        p.style.top = Math.max(0, Math.round(rc.top)) + 'px';
        if (document.activeElement === p) {
            try {
                var r = document.createRange();
                r.selectNodeContents(p);
                var s = window.getSelection();
                s.removeAllRanges();
                s.addRange(r);
            } catch (e) { /* noop */ }
        }
    }

    function paintTableSel(cellEl) {
        if (!treeEl) return;
        var olds = treeEl.querySelectorAll('.is-cell-selected');
        for (var i = 0; i < olds.length; i++) {
            if (olds[i] !== cellEl) { olds[i].classList.remove('is-cell-selected'); setTableCellSelTools(olds[i], false); }
        }
        if (cellEl) { cellEl.classList.add('is-cell-selected'); setTableCellSelTools(cellEl, true); }
    }

    /** spec 20261207-1300 D1: 選択モードのセルの右端のボタン（Date・Date & Time = カレンダー・時刻 / 選択肢 = ▾）。
     *  枠と同じ所（paintTableSel）で付け外しする = 枠の無いセル・編集中のセルには残らない */
    function setTableCellSelTools(cellEl, on) {
        var api = cellEl && cellEl._tableCellApi;
        if (api && typeof api.selTools === 'function') api.selTools(on);
    }

    /** 選択モードを抜ける（枠を外す）。focus は動かさない */
    function clearTableSel() {
        tableSel = null;
        tableSelEl = null;
        paintTableSel(null);
    }

    /** セルを選ぶ（選択モード）。opts.scroll = 見える所までスクロール（キーボードで動かしたとき） */
    function selectTableCell(cellEl, opts) {
        if (VIEW_MODE !== 'database' || !cellEl || cellEl.parentNode !== treeEl) return;
        var key = tableCellKey(cellEl);
        if (!key) return;
        opts = opts || {};
        var p = ensureTableSelProxy();
        tableSel = key;
        tableSelEl = cellEl;
        paintTableSel(cellEl);
        setFocusedNode(key.nodeId);
        // 画像を選んでいたら外す（outline の列の文字に focus したときと同じ。残すと Delete が画像を消す）
        if (selectedImageInfo) { clearImageSelection(); }
        if (document.activeElement !== p) {
            try { p.focus({ preventScroll: true }); } catch (e) { p.focus(); }
        }
        syncTableSelProxy(cellEl);
        if (opts.scroll && !_suppressFocusScroll) {
            try { cellEl.scrollIntoView({ block: 'nearest', inline: 'nearest' }); } catch (e2) { /* noop */ }
        }
    }

    /** D11: table に切り替えたとき・初期化の「最初のノードに focus」= 選択モード（nodeId の行の outline の列。無ければ先頭の行） */
    function selectTableRowOutlineCell(nodeId) {
        if (VIEW_MODE !== 'database' || !treeEl) return;
        var el = (nodeId && findTableCellEl({ nodeId: nodeId, colId: tableOutlinerColId() })) || firstTableRowCell(tableOutlinerColId());
        if (el) selectTableCell(el);
    }

    /** table を出るとき: 選択モードを終え、受け口の focus を外す */
    function endTableSelectMode() {
        clearTableSel();
        if (tableSelProxy && document.activeElement === tableSelProxy) {
            try { tableSelProxy.blur(); } catch (e) { /* noop */ }
        }
    }

    /** 描き直したあと（renderTableMode の末尾）: 選んでいたセルに枠を付け直す。そのセルが消えていたら
     *  focus のある行 → 先頭の行の同じ列へ。focus は奪わない（外部の変更で描き直したときに VS Code の panel を取らない） */
    function reapplyTableSel() {
        if (!tableSel) return;
        var el = currentTableSelCell();
        if (!el) {
            el = (focusedNodeId && findTableCellEl({ nodeId: focusedNodeId, colId: tableSel.colId })) || firstTableRowCell(tableSel.colId);
            if (!el) { clearTableSel(); return; }
            tableSel = tableCellKey(el);
            tableSelEl = el;
            if (tableSel) { setFocusedNode(tableSel.nodeId); }
        }
        paintTableSel(el);
        if (tableSelProxy && document.activeElement === tableSelProxy) { syncTableSelProxy(el); }
    }

    /** fn（undo / redo・行の削除や移動など、描き直して outline の列に focus を戻す既存の処理）のあと、選択モードに戻す。
     *  fn がほかの所（subtext・side panel・検索欄など）へ focus を移したときは戻さない */
    function runKeepingTableSel(fn) {
        var keep = tableSel ? { nodeId: tableSel.nodeId, colId: tableSel.colId } : null;
        fn();
        if (VIEW_MODE !== 'database' || !keep) return;
        var ae = document.activeElement;
        var back = !ae || ae === document.body || ae === tableSelProxy
            || !!(ae.classList && ae.classList.contains('outliner-text') && treeEl.contains(ae));
        if (!back) return;
        var el = findTableCellEl(keep)
            || (focusedNodeId && (findTableCellEl({ nodeId: focusedNodeId, colId: keep.colId })
                || findTableCellEl({ nodeId: focusedNodeId, colId: tableOutlinerColId() })))
            || firstTableRowCell(keep.colId);
        if (el) { selectTableCell(el); } else { clearTableSel(); }
    }

    function caretRangeAtPoint(x, y) {
        try {
            if (document.caretRangeFromPoint) return document.caretRangeFromPoint(x, y);
            if (document.caretPositionFromPoint) {
                var pos = document.caretPositionFromPoint(x, y);
                if (pos && pos.offsetNode) {
                    var r = document.createRange();
                    r.setStart(pos.offsetNode, pos.offset);
                    r.collapse(true);
                    return r;
                }
            }
        } catch (e) { /* noop */ }
        return null;
    }

    /** 全角の数字を半角に（IME で打った数字を date に入れる） */
    function toHalfWidthDigits(s) {
        return String(s || '').replace(/[０-９]/g, function (ch) { return String.fromCharCode(ch.charCodeAt(0) - 0xFEE0); });
    }

    /** 編集モードへ（D2 ダブルクリック / D3 Enter・F2 / D4 文字を打つ / IME の打ち始め）。
     *  opts.point = ダブルクリックの位置にカーソル / opts.text = 末尾に足す文字（outline の列・文字）・入力欄に入れる文字（選択肢）/
     *  opts.digits = 打った数字から入れ直す（Date）。どれも無ければカーソルは末尾 */
    function beginTableCellEdit(cellEl, opts) {
        if (!cellEl) return;
        opts = opts || {};
        var kind = tableCellKind(cellEl);
        clearTableSel();   // 枠を外す（受け口の blur で選択モードへ戻さない）
        // ノードの選択（Cmd+click / Shift+↑↓）が残ると、outline の文字の入力が止まる（ADRL-0114）。編集を始める = 外す
        if (selectedNodeIds.size > 0) { clearSelection('table-cell-edit'); }
        if (kind === 'outline' || kind === 'text') {
            var ed = (kind === 'outline') ? cellEl.querySelector('.outliner-text') : cellEl;
            if (!ed) return;
            var r = opts.point ? caretRangeAtPoint(opts.point.x, opts.point.y) : null;
            if (r && ed.contains(r.startContainer)) {
                // クリックした位置にカーソル。contenteditable の中に selection を置くとそこへ focus が移る（Chromium）。
                // focus の描き直し（マーカーを出す）は selection の位置を引き継ぐ
                var s = window.getSelection();
                s.removeAllRanges();
                s.addRange(r);
                if (document.activeElement !== ed) { try { ed.focus({ preventScroll: true }); } catch (e1) { ed.focus(); } }
            } else {
                try { setCursorToEnd(ed); } catch (e2) { /* noop */ }
                if (document.activeElement !== ed) { try { ed.focus({ preventScroll: true }); } catch (e3) { ed.focus(); } }
                try { setCursorToEnd(ed); } catch (e4) { /* noop */ }   // 描き直し（マーカーを出す）のあとも末尾
            }
            // 打った文字は既存の input ハンドラを通して model へ（insertText = input イベント）
            if (opts.text) { try { document.execCommand('insertText', false, opts.text); } catch (e5) { /* noop */ } }
            return;
        }
        if (cellEl._tableCellApi && typeof cellEl._tableCellApi.beginEdit === 'function') {
            cellEl._tableCellApi.beginEdit(opts);
        }
    }

    /** D4: 選択モードで打った文字。outline の列・文字 = 編集を始めて末尾に足す / Date・Date & Time = 打った数字から入れ直す
     *  （数字以外は何もしない。Space は入力を始めるだけ）/ 選択肢 = セルの中のカーソルに入れて一覧を出す */
    function typeIntoTableCell(cellEl, text) {
        var kind = tableCellKind(cellEl);
        if (kind === 'date') {
            var dg = toHalfWidthDigits(text).replace(/[^0-9]/g, '');
            if (dg) { beginTableCellEdit(cellEl, { digits: dg }); }
            else if (text === ' ') { beginTableCellEdit(cellEl, {}); }
            return;
        }
        if (kind === 'multiselect' || kind === 'dblink') {
            beginTableCellEdit(cellEl, { text: text.trim() ? text : '' });
            return;
        }
        beginTableCellEdit(cellEl, { text: text });
    }

    /** セルの中身（文字）: D6 の copy と受け口の中身。outline の列 = ノードの文字（マーカー込みの元の文字）/
     *  date = 表示と同じ形（YYYY-MM-DD / YYYY-MM-DD HH:MM）/ 選択肢 = ラベルを空白でつなぐ */
    function tableCellCopyText(cellEl) {
        var kind = tableCellKind(cellEl);
        var key = tableCellKey(cellEl);
        if (!kind || !key || !model) return '';
        var node = model.getNode(key.nodeId);
        if (!node) return '';
        if (kind === 'outline') return node.text || '';
        var col = tableColumnById(key.colId);
        if (!col) return '';
        if (kind === 'text') return getCellValue(node.id, col.id, 'text') || '';
        if (kind === 'date') {
            var gdv = ganttDateCellView(node.id, col);   // 自動の親は出している値（子から — spec 20261211-1109）
            return String((gdv ? gdv.value : getCellValue(node.id, col.id, col.type)) || '').replace('T', ' ');
        }
        if (kind === 'multiselect') {
            var ids = getCellValue(node.id, col.id, 'multiselect') || [];
            var labels = [];
            for (var i = 0; i < ids.length; i++) {
                for (var j = 0; j < (col.options || []).length; j++) {
                    if (col.options[j].id === ids[i]) { labels.push(col.options[j].label); break; }
                }
            }
            return labels.join(' ');
        }
        if (kind === 'dblink') {
            // DB リンク: 今の相手の文字を「, 」でつなぐ。読み込み中・見つからないもの（「…」「見つかりません」は相手の文字でない）は
            // 入れない。id は copy のときに別に持たせる（dbLinkClipboardMeta — 貼り付けで文字から合わせ直さない）
            return dbLinkCopyLabels(node, col).join(', ');
        }
        return '';
    }

    /** 値を変えたセルの表示を描き直す（選択モードのまま） */
    function refreshTableCellDisplay(cellEl) {
        var kind = tableCellKind(cellEl);
        var key = tableCellKey(cellEl);
        if (!kind || !key) return;
        if (kind === 'outline') {
            var node = model.getNode(key.nodeId);
            var te = cellEl.querySelector('.outliner-text');
            if (te && node) te.innerHTML = renderInlineText(node.text || '');
        } else if (kind === 'text') {
            cellEl.innerHTML = renderInlineText(getCellValue(key.nodeId, key.colId, 'text') || '');
        } else if (cellEl._tableCellApi && cellEl._tableCellApi.refresh) {
            cellEl._tableCellApi.refresh();
        }
        if (tableSelProxy && document.activeElement === tableSelProxy) syncTableSelProxy(cellEl);
    }

    /** D5: セルを空にする（outline の列は文字だけ空にして行（ノード）は残す）。Cmd+Z で戻せる（先に snapshot） */
    function clearTableCellValue(cellEl) {
        var kind = tableCellKind(cellEl);
        var key = tableCellKey(cellEl);
        if (!kind || !key) return;
        var node = model.getNode(key.nodeId);
        if (!node) return;
        if (kind === 'outline') {
            if (!node.text) return;
            saveSnapshot();
            model.updateText(node.id, '');
        } else {
            var col = tableColumnById(key.colId);
            if (!col) return;
            if (kind === 'dblink') {
                // DB リンク（spec 20261211-1033）: セルの組を全部外す（見つからない組も — 空にしたセルに後から戻ってこない）。
                // 書くのは outline.relations だけ（.out は変えない — D1）。読むだけの列（古い形・切れた・読めない）は何もしない
                if (dbRelSetCellIds(node, col, [])) refreshTableCellDisplay(cellEl);
                return;
            }
            // spec 20261211-1109: 自動の親の Gantt の日付は子から（消すものが無い — 何もしない）
            var gcv = (kind === 'date') ? ganttDateCellView(node.id, col) : null;
            if (gcv && gcv.auto) return;
            var cur = getCellValue(node.id, col.id, col.type);
            var isArr = (kind === 'multiselect');
            if (isArr ? !(cur && cur.length) : !cur) return;
            saveSnapshot();
            if (kind === 'date' && writeGanttParentDate(node, col, '')) {
                // 独立の親の Gantt の日付を消した: 自動に戻す（子に合わせる — spec 20261211-1109 D3）。バーが変わるので後ろのタスクも
                // 押す（同じ undo。祖先・自分の親の日付のセルも描き直す — ganttDateCellWritten）
                pushGanttSuccessorsAfterCellEdit(node.id, col.id);
            } else {
                setCellValue(node.id, col.id, isArr ? [] : '');
                if (kind === 'date') ganttDateCellWritten([node.id], col.id);   // 祖先の自動の親の日付も
            }
        }
        refreshTableCellDisplay(cellEl);
        scheduleSyncToHost();
    }

    /** D6: 貼り付け = セルの中身を置き換える。Date は日付として読めるときだけ、選択肢は名前で既存の選択肢に合わせる
     *  （合うものが無ければ何もしない）。Cmd+Z で戻せる（先に snapshot）。dblMeta = DB リンクのセルを copy したときの id
     *  （readDbLinkClipboardMeta — 相手が同じ列ならその id をそのまま入れる） */
    function pasteIntoTableCell(cellEl, text, dblMeta) {
        var kind = tableCellKind(cellEl);
        var key = tableCellKey(cellEl);
        if (!kind || !key) return;
        var node = model.getNode(key.nodeId);
        if (!node) return;
        var col = (kind === 'outline') ? null : tableColumnById(key.colId);
        if (kind !== 'outline' && !col) return;
        if (kind === 'outline' || kind === 'text') {
            // 改行は残す（outline の文字・文字のセルとも \n を持てる）。末尾の改行だけ落とす。URL はリンクに（編集中の貼り付けと同じ）
            var v = convertUrlsToMarkdownLinks(String(text).replace(/\r\n?/g, '\n').replace(/\n+$/, ''));
            if (kind === 'outline') {
                if (v === (node.text || '')) return;
                saveSnapshot();
                model.updateText(node.id, v);
                syncPageH1FromNodeText(node.id);
            } else {
                if (v === (getCellValue(node.id, col.id, 'text') || '')) return;
                saveSnapshot();
                setCellValue(node.id, col.id, v);
            }
        } else if (kind === 'date') {
            var parsed = (cellEl._tableCellApi && cellEl._tableCellApi.parse) ? cellEl._tableCellApi.parse(text) : null;
            var gpv = ganttDateCellView(node.id, col);   // 親の Gantt の日付は今出している値と比べる（自動の親は子から — spec 20261211-1109）
            if (parsed === null || parsed === (gpv ? gpv.value : (getCellValue(node.id, col.id, col.type) || ''))) return;
            saveSnapshot();
            if (!writeGanttParentDate(node, col, parsed)) setCellValue(node.id, col.id, parsed);   // 親なら独立に（D3）
            pushGanttSuccessorsAfterCellEdit(node.id, col.id);   // Gantt の開始日・終了日なら後ろのタスクも（同じ undo）
        } else if (kind === 'multiselect') {
            var toks = String(text).split(/[\s,、，]+/);
            var ids = [];
            for (var i = 0; i < toks.length; i++) {
                if (!toks[i]) continue;
                var opt = findOptionByLabel(col, toks[i]);
                if (opt && ids.indexOf(opt.id) < 0) ids.push(opt.id);
            }
            if (ids.length === 0) return;
            saveSnapshot();
            setCellValue(node.id, col.id, ids);
        } else if (kind === 'dblink') {
            // DB リンク: 同じ相手の列のセルを copy したもの → その id をそのまま。ほかの文字は相手のノードの文字に合わせる
            // （dbLinkIdsFromText）。合うものが無ければ何もしない。セルの値 = 組（spec 20261211-1033 — outline.relations だけを書く。
            // 読むだけの列は何もしない）
            if (!dbRelEditable(col)) return;
            var linkIds = (dblMeta && dblMeta.target === dbLinkTargetOf(col)) ? dblMeta.ids.slice() : dbLinkIdsFromText(col, text);
            if (!linkIds || linkIds.length === 0) return;
            if (JSON.stringify(linkIds) === JSON.stringify(dbLinkIdsOf(node.id, col.id))) return;
            // 画面に出ていない組（相手のノードが見つからない — D5。ほかの画面の undo で戻るかもしれない）は外さない
            if (dbRelSetCellIds(node, col, linkIds, { keepHidden: true })) refreshTableCellDisplay(cellEl);
            return;
        } else {
            return;
        }
        refreshTableCellDisplay(cellEl);
        scheduleSyncToHost();
    }

    /** 行（ノード）に効くショートカット（Cmd+Shift+↑↓ の移動・Cmd+. の折りたたみ・Cmd+Shift+X のチェック・Cmd+Enter の page 等）は
     *  その行の outline の列の handleNodeKeydown に渡す（今どおり）。終わったら選択モードに戻す */
    function forwardTableSelKeyToRow(e) {
        var nid = tableSel ? tableSel.nodeId : null;
        var rowEl = nid ? findTableCellEl({ nodeId: nid, colId: tableOutlinerColId() }) : null;
        var te = rowEl ? rowEl.querySelector('.outliner-text') : null;
        if (!te) return;
        runKeepingTableSel(function () { handleNodeKeydown(e, nid, te); });
    }

    /** Shift+↑↓: 行（ノード）の範囲選択を広げる（outline の列の Shift+↑↓ と同じ。1 回目は今の行だけ）。選ぶセルも上下へ */
    function extendTableRowSelection(cellEl, dir) {
        var nid = tableSel.nodeId;
        if (!selectionAnchorId) {
            selectionAnchorId = nid;
            selectRange(nid, nid);
            return;
        }
        var next = tableCellNeighbor(cellEl, dir);
        var nk = next ? tableCellKey(next) : null;
        if (!nk) return;
        selectRange(selectionAnchorId, nk.nodeId);
        selectTableCell(next, { scroll: true });
    }

    /** 選択モードのキー（受け口の keydown） */
    function onTableSelKeydown(e) {
        if (VIEW_MODE !== 'database' || !tableSel) return;
        if (e.isComposing) return;   // 受け口で IME の変換中（Date の数字など。確定は compositionend）
        var cellEl = currentTableSelCell();
        if (!cellEl) { clearTableSel(); return; }
        // spec 20261207-1300 D1: ▾ で開いた一覧（選択モードのまま）: ↑↓ で一覧の中・Enter で付け外し・Esc で閉じる。
        // ほかのキーは一覧を閉じて今どおり（文字 = 編集を始めて絞る・←→ = 隣のセル など）
        if (activeDropdownCtl && activeDropdownCtl.selKey && activeDropdownReturnFocusEl === cellEl
            && !NON_TEXT_KEYS[e.key || ''] && activeDropdownCtl.selKey(e)) return;
        var kind = tableCellKind(cellEl);
        var key = e.key || '';
        var mod = e.metaKey || e.ctrlKey;
        // IME の打ち始め（keyCode 229）・dead key: outline の列・文字・選択肢は keydown の中で編集モードへ移す
        //（focus を移すと続く変換はセルの中で始まる — CDP の IME で確認）。Date は受け口で変換し、確定した数字で入れ直す
        if (e.keyCode === 229 || key === 'Process' || key === 'Dead') {
            if (kind !== 'date') beginTableCellEdit(cellEl, {});
            return;
        }
        if (NON_TEXT_KEYS[key]) return;   // 修飾キー単体・lock・IME のモードキー
        var dir = (key === 'ArrowUp') ? 'up' : (key === 'ArrowDown') ? 'down'
            : (key === 'ArrowLeft') ? 'left' : (key === 'ArrowRight') ? 'right' : null;
        if (dir) {
            if (e.altKey) return;   // Opt+←→ = Back / Forward（document の keydown）
            if (mod && e.shiftKey) {
                // Cmd+Shift+↑↓ = 行の移動（今どおり）
                if (dir === 'up' || dir === 'down') { forwardTableSelKeyToRow(e); } else { e.preventDefault(); }
                return;
            }
            e.preventDefault();
            if (e.shiftKey) {
                if (dir === 'up' || dir === 'down') extendTableRowSelection(cellEl, dir);
                return;
            }
            // D3: 矢印 1 回（Cmd+矢印も同じ）で上下左右のセルへ。端では動かない。単なる矢印はノードの選択を外す（outline と同じ）
            if (selectedNodeIds.size > 0) clearSelection('table-cell-arrow');
            var next = tableCellNeighbor(cellEl, dir);
            if (next) selectTableCell(next, { scroll: true });
            return;
        }
        if (key === 'Tab') {
            if (mod || e.altKey) return;
            e.preventDefault();
            // D3: Tab / Shift+Tab で右 / 左
            var side = tableCellNeighbor(cellEl, e.shiftKey ? 'left' : 'right');
            if (side) selectTableCell(side, { scroll: true });
            return;
        }
        if (key === 'Enter') {
            if (mod) { forwardTableSelKeyToRow(e); return; }   // Cmd+Enter = page を開く / Shift+Cmd+Enter = subtext（今どおり）
            e.preventDefault();
            if (!e.shiftKey && !e.altKey) beginTableCellEdit(cellEl, {});   // D3: Enter で編集（カーソルは末尾）
            return;
        }
        if (key === 'F2' && !mod && !e.altKey) {
            e.preventDefault();
            beginTableCellEdit(cellEl, {});
            return;
        }
        if (key === 'Escape') {
            // D8: 選択モードの Esc は今どおり（検索・ノードの選択を外す）。セルは選んだまま
            e.preventDefault();
            if (isSelectMode()) clearSelection('Escape');
            if (currentSearchResult) clearSearch();
            return;
        }
        if ((key === 'Delete' || key === 'Backspace') && !mod && !e.altKey) {
            if (selectedImageInfo) return;   // 選んだ画像の削除（document の keydown が扱う）
            e.preventDefault();
            if (selectedNodeIds.size > 0) { runKeepingTableSel(deleteSelectedNodes); return; }   // 選んだノード（行）の削除は今どおり
            clearTableCellValue(cellEl);   // D5
            return;
        }
        if (mod) {
            var k = key.length === 1 ? key.toLowerCase() : key;
            var code = e.code || '';
            if (!e.altKey && k === 'z') { e.preventDefault(); runKeepingTableSel(e.shiftKey ? redo : undo); return; }
            if (!e.altKey && !e.shiftKey && k === 'y') { e.preventDefault(); runKeepingTableSel(redo); return; }
            if (!e.altKey && !e.shiftKey && (k === 'c' || k === 'x')) {
                // 選んだノード（行）の copy / cut は今どおり。そうでなければセルの中身（受け口の copy / cut イベント = D6）
                if (selectedNodeIds.size > 0) { forwardTableSelKeyToRow(e); }
                return;
            }
            if (!e.altKey && !e.shiftKey && k === 'v') return;   // 受け口の paste イベント（D6）
            if (!e.altKey && !e.shiftKey && k === 'a') { e.preventDefault(); selectAllNodes(); return; }   // 全ノード（行）を選ぶ
            // 書式（Cmd+B / I / E / Shift+S）は編集モードで。VS Code に渡さない
            if (!e.altKey && ((!e.shiftKey && (k === 'b' || k === 'i' || k === 'e')) || (e.shiftKey && k === 's'))) { e.preventDefault(); return; }
            // 行のショートカット: Cmd+. / Cmd+S / Cmd+Shift+X・C / Cmd+Shift+Opt+X・C
            if ((!e.altKey && !e.shiftKey && (k === '.' || k === 's'))
                || (e.shiftKey && (code === 'KeyX' || code === 'KeyC' || k === 'x' || k === 'c'))) {
                forwardTableSelKeyToRow(e);
                return;
            }
            // outline の列の Cmd+/（Windows・Linux は Ctrl+/ — e.key の '/' だけで見る。通常の outliner と同じ）: 編集中と同じく行の
            // handleNodeKeydown へ（通常の outliner と同じ — page・添付 = サイドパネル / キャンバス = 新しいタブ / どれも無い node は何もしない:
            // page を作らない・キーはそこが外へ通す — ユーザー依頼 2026-12-13）。ほかの列の Cmd+/ は今どおり document へ
            if (kind === 'outline' && !e.altKey && !e.shiftKey && key === '/') { forwardTableSelKeyToRow(e); return; }
            return;   // ほか（Cmd+] / Cmd+F / Cmd+N など）は document の keydown へ
        }
        if (e.altKey) return;
        if (key.length === 1) {
            // D4: 文字を打つ → 編集を始める
            e.preventDefault();
            typeIntoTableCell(cellEl, key);
        }
    }

    /** D6: Cmd+C / Cmd+X = セルの中身（文字）のコピー / 切り取り（受け口の copy / cut イベント） */
    function onTableSelClipboard(e, isCut) {
        if (VIEW_MODE !== 'database' || !tableSel) return;
        var cellEl = currentTableSelCell();
        if (!cellEl || !e.clipboardData) return;
        e.preventDefault();
        // DB リンク（spec 20261207-1302）: 文字と一緒に相手と id も持たせる（貼り付けは同じ相手の列ならその id — 文字から合わせ直すと
        // 「、」「, 」を含む文字・同じ文字のノード・見つからない id が落ちる）
        var dblMeta = dbLinkClipboardMeta(cellEl);
        e.clipboardData.setData('text/plain', dblMeta ? dblMeta.text : tableCellCopyText(cellEl));
        if (dblMeta) { try { e.clipboardData.setData(DBLINK_CLIP_MIME, JSON.stringify(dblMeta)); } catch (er) { /* 文字だけ */ } }
        dbLinkLastCopy = dblMeta;
        // OS の clipboard を最新の真実にする（古い内部 clipboard（ノードの copy）が同じ文字で貼り付けを乗っ取らないように）
        internalClipboard = null;
        if (isCut) clearTableCellValue(cellEl);
    }

    /** D6: Cmd+V = セルの中身を置き換える（受け口の paste イベント）。選んだノードがあるとき・outline の列への画像は今どおり */
    function onTableSelPaste(e) {
        if (VIEW_MODE !== 'database' || !tableSel) return;
        var cellEl = currentTableSelCell();
        if (!cellEl) return;
        var nid = tableSel.nodeId;
        var hasImage = false;
        if (e.clipboardData && e.clipboardData.items) {
            for (var i = 0; i < e.clipboardData.items.length; i++) {
                var it = e.clipboardData.items[i];
                if (it.kind === 'file' && it.type && it.type.indexOf('image/') === 0) { hasImage = true; break; }
            }
        }
        if (selectedNodeIds.size > 0 || (hasImage && tableCellKind(cellEl) === 'outline')) {
            var rowEl = findTableCellEl({ nodeId: nid, colId: tableOutlinerColId() });
            var te = rowEl ? rowEl.querySelector('.outliner-text') : null;
            if (te) {
                runKeepingTableSel(function () { handleNodePaste(e, nid, te); });
                return;
            }
        }
        e.preventDefault();
        var text = e.clipboardData ? e.clipboardData.getData('text/plain') : '';
        var dblMeta = (tableCellKind(cellEl) === 'dblink') ? readDbLinkClipboardMeta(e.clipboardData, text) : null;
        if (text || dblMeta) pasteIntoTableCell(cellEl, text, dblMeta);
    }

    /** 受け口に文字が入る経路の安全網（keydown で扱わなかった入力）。受け口の中身は変えず、セルへ回す */
    function onTableSelBeforeInput(e) {
        var t = e.inputType || '';
        if (t === 'insertCompositionText') return;   // IME の変換中（受け口で組み立て、確定 = compositionend でセルへ移す）
        e.preventDefault();
        if (VIEW_MODE !== 'database' || !tableSel) return;
        if ((t === 'insertText' || t === 'insertReplacementText') && e.data) {
            var cellEl = currentTableSelCell();
            if (cellEl) typeIntoTableCell(cellEl, e.data);
        }
    }

    /** 受け口で IME の変換が確定した（Date への数字。ほかのセルは打ち始めに編集モードへ移っているので普通は来ない） */
    function onTableSelCompositionEnd(e) {
        var data = e.data || '';
        if (VIEW_MODE !== 'database' || !tableSel) return;
        var cellEl = currentTableSelCell();
        if (!cellEl) return;
        // 受け口の中身は変換の文字のまま残さない（確定の処理が終わってから戻す）
        setTimeout(function () {
            if (!tableSelProxy) return;
            var cur = (tableSel && document.activeElement === tableSelProxy) ? currentTableSelCell() : null;
            if (cur) { syncTableSelProxy(cur); } else { tableSelProxy.textContent = ' '; }
        }, 0);
        if (data) typeIntoTableCell(cellEl, data);
    }

    /** 受け口が focus を失った: ほかの要素へ移った = 選択モードを抜ける。移り先が無い（余白・bullet 等の focus できない所を
     *  押した）ときは選択モードのまま受け口に戻す。ウィンドウ / webview ごと focus を失ったときは何もしない（戻れば受け口に戻る） */
    function onTableSelProxyBlur(e) {
        if (e.relatedTarget) { clearTableSel(); return; }
        setTimeout(function () {
            if (!tableSel || VIEW_MODE !== 'database') return;
            var ae = document.activeElement;
            if (ae === tableSelProxy) return;
            if (!document.hasFocus()) return;
            if (!ae || ae === document.body || ae === document.documentElement) {
                try { tableSelProxy.focus({ preventScroll: true }); } catch (er) { /* noop */ }
                var cur = currentTableSelCell();
                if (cur) { syncTableSelProxy(cur); }
                return;
            }
            clearTableSel();
        }, 0);
    }

    /** D2: 1 回のクリック = 選択（カーソルを置かない）。treeEl の capture 段の mousedown */
    function onTableCellMousedown(e) {
        if (VIEW_MODE !== 'database') return;
        // spec 20261211-1033 D8: 選んだ DB リンクのセルの chip を押す = 相手の行へ（In-App のノードのリンク。Cmd/Ctrl+クリック = 新しいタブ）。
        // 選んでいないセルの chip の 1 回目はセルを選ぶだけ（今どおり）。修飾なしのクリックは少し待ってから飛ぶ（DBLINK_JUMP_DELAY_MS —
        // その間に 2 回目が来たら = ダブルクリックで編集を始める操作。飛ばずに onTableCellDblclick が編集を開く）
        dbLinkCancelPendingJump();
        var jump = dbLinkChipJumpTarget(e);
        if (jump) {
            e.preventDefault();
            e.stopPropagation();
            if (e.detail > 1) return;
            if (e.metaKey || e.ctrlKey) { dbLinkJump(jump.col, jump.id, true); return; }
            var jkey = currentOutFileKey || null;
            var jsel = { nodeId: tableSel.nodeId, colId: tableSel.colId };
            dbLinkPendingJumpTimer = setTimeout(function () {
                dbLinkPendingJumpTimer = null;
                // 待つ間にファイル・表示が替わった・選んだセルが替わった（編集を始めた = 選択の枠は外れる）: 飛ばない
                if ((currentOutFileKey || null) !== jkey || VIEW_MODE !== 'database' || !model) return;
                if (!tableSel || tableSel.nodeId !== jsel.nodeId || tableSel.colId !== jsel.colId) return;
                dbLinkJump(jump.col, jump.id, false);
            }, DBLINK_JUMP_DELAY_MS);
            return;
        }
        // 右クリック・修飾クリック（Cmd/Ctrl+Click = 行の選択 / Shift+Click = 範囲）は今どおり
        if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
        var cellEl = tableCellOf(e.target);
        if (!cellEl) return;   // 列ヘッダー・余白など
        var ctl = tableCellControlOf(e.target, cellEl);
        if (isTableCellEditing(cellEl)) {
            // 編集中のセル: 文字の欄の中はカーソル移動、ボタン類はそのまま。余白は focus を動かさない（編集を続ける）
            if (ctl || isTableEditableTarget(e.target)) return;
            e.preventDefault();
            return;
        }
        if (ctl && ctl.link) {
            // リンク: 開く（ダブルクリックの 2 回目では開き直さない）。セルは選ぶ
            e.preventDefault();
            e.stopPropagation();
            selectTableCell(cellEl);
            if (e.detail <= 1 && host && typeof host.openLink === 'function') { host.openLink(ctl.el.getAttribute('href')); }
            return;
        }
        if (ctl) {
            // bullet・checkbox・page / file のアイコン・chip の × 等: 今どおり押せる（click は各要素が扱う）。セルは選ぶ。
            // D&D の掴みは mousedown を止めない（focus は body へ移るが、受け口の blur で取り戻す）
            selectTableCell(cellEl);
            if (!ctl.drag) e.preventDefault();
            return;
        }
        // セルの中身: カーソルを置かず（focus も動かさず）選ぶ。単なるクリックはノードの選択を外す（outline と同じ）
        e.preventDefault();
        if (selectedNodeIds.size > 0) clearSelection('table-cell-click');
        selectTableCell(cellEl);
    }

    /** D2: ダブルクリック = 編集（クリックした位置にカーソル）。タグ・chip のダブルクリック（検索）・ボタン類は今どおり */
    function onTableCellDblclick(e) {
        if (VIEW_MODE !== 'database') return;
        if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
        var cellEl = tableCellOf(e.target);
        if (!cellEl || isTableCellEditing(cellEl)) return;
        if (tableCellControlOf(e.target, cellEl)) return;
        if (e.target.closest && e.target.closest('.outliner-tag, .outliner-chip')) return;
        e.preventDefault();
        beginTableCellEdit(cellEl, { point: { x: e.clientX, y: e.clientY } });
    }

    /** date / 選択肢のセルそのもの（入力欄でない所）に focus が来た（Tab 移動・プログラムの focus 等）= 表示のまま → 選択モード */
    function onTableCellFocusin(e) {
        if (VIEW_MODE !== 'database') return;
        var t = e.target;
        if (!t || t.parentNode !== treeEl) return;
        var kind = tableCellKind(t);
        if (kind === 'date' || kind === 'multiselect' || kind === 'dblink') selectTableCell(t);
    }

    /** Phase F2: 行の状態 (focus/selected/search-match) を non-outline cell に反映 */
    function applyRowStateClasses(cellEl, node, searchQuery) {
        if (focusedNodeId === node.id) cellEl.classList.add('is-focused');
        if (selectedNodeIds && selectedNodeIds.has(node.id)) cellEl.classList.add('is-selected');
        if (searchQuery && currentSearchResult && searchEngine._matches(node.id, searchQuery)) {
            cellEl.classList.add('is-search-match');
        }
    }

    // ----- F2.2: Text cell -----
    function createTextCellElement(node, col, searchQuery) {
        var el = document.createElement('div');
        el.className = 'outliner-cell-text';
        el.dataset.nodeId = node.id;
        el.dataset.colId = col.id;
        el.contentEditable = 'true';
        el.spellcheck = false;
        var rawValue = getCellValue(node.id, col.id, 'text') || '';
        el.innerHTML = renderInlineText(rawValue);
        applyRowStateClasses(el, node, searchQuery);

        // タグダブルクリック → 検索ボックスに反映 (outline 列と同じ挙動)
        el.addEventListener('dblclick', function (e) {
            var tag = e.target.closest && e.target.closest('.outliner-tag');
            if (!tag) return;
            e.preventDefault();
            e.stopPropagation();
            if (searchInput) {
                if (typeof pushNavState === 'function') pushNavState();
                searchInput.value = tag.textContent;
                if (typeof executeSearch === 'function') executeSearch();
                if (typeof updateSearchClearButton === 'function') updateSearchClearButton();
                searchInput.focus();
            }
        });

        // リンククリック → 外部ブラウザで開く (blur 状態 / 非編集時のみ)
        el.addEventListener('mousedown', function (e) {
            // セルがフォーカス中 (編集中) は contenteditable のテキスト操作を優先
            if (document.activeElement === el) return;
            if (e.shiftKey) return;
            var a = e.target.closest && e.target.closest('a');
            if (a && a.getAttribute('href')) {
                e.preventDefault();
                e.stopPropagation();
                host.openLink(a.getAttribute('href'));
            }
        });

        var isComposing = false;

        el.addEventListener('focus', function () {
            // 編集モード: マーカー表示
            var sourceText = (typeof getCellValue === 'function') ? (getCellValue(node.id, col.id, 'text') || '') : '';
            var renderedOff = 0;
            try { renderedOff = getCursorOffset(el); } catch (e) {}
            el.innerHTML = renderEditingText(sourceText);
            if (renderedOff > 0) {
                var sourceOff = renderedOffsetToSource(sourceText, renderedOff);
                try { setCursorAtOffset(el, sourceOff); } catch (e) {}
            }
        });

        el.addEventListener('blur', function () {
            var v = getCellValue(node.id, col.id, 'text') || '';
            el.innerHTML = renderInlineText(v);
        });

        el.addEventListener('compositionstart', function () { isComposing = true; });
        el.addEventListener('compositionend', function () {
            isComposing = false;
            var plain = getPlainText(el);
            setCellValue(node.id, col.id, plain);
            var off = 0;
            try { off = getCursorOffset(el); } catch (e) {}
            el.innerHTML = renderEditingText(plain);
            try { setCursorAtOffset(el, off); } catch (e) {}
            scheduleSyncToHost();
        });

        el.addEventListener('input', function () {
            var plain = getPlainText(el);
            setCellValue(node.id, col.id, plain);
            if (!isComposing) {
                var off = 0;
                try { off = getCursorOffset(el); } catch (e) {}
                el.innerHTML = renderEditingText(plain);
                try { setCursorAtOffset(el, off); } catch (e) {}
            }
            saveSnapshotDebounced();
            scheduleSyncToHost();
        });

        // Cmd+B / Cmd+I / Cmd+E / Cmd+Shift+S - applyInlineFormat に委譲
        el.addEventListener('keydown', function (e) {
            // 20261106-1700 D8: Esc で編集モードを抜けて選択モードの同じセルへ（打った内容は残す）。IME の変換中の Esc は IME に任せる
            if (e.key === 'Escape' && !e.isComposing && e.keyCode !== 229) {
                e.preventDefault();
                selectTableCell(el);
                return;
            }
            // Cmd/Ctrl + 矢印キー: テーブル内セル移動
            var tableArrow = handleTableCellArrowKey(el, e);
            if (tableArrow === true) {
                e.preventDefault();
                e.stopPropagation();
                return;
            }
            if (tableArrow === 'native') { e.stopPropagation(); return; }
            // 20261106-1700 D7: 編集モードの Enter = 改行（model に \n を入れる）。contenteditable 任せだと <div> が入り、
            // input の描き直し（textContent）で改行が消えていた。outline の列の Shift+Enter（handleNodeTextLineBreak）と同じ形
            if (e.key === 'Enter' && !e.shiftKey && !e.metaKey && !e.ctrlKey && !e.altKey && !e.isComposing && e.keyCode !== 229) {
                e.preventDefault();
                var lbSel = window.getSelection();
                if (lbSel && lbSel.rangeCount && !lbSel.isCollapsed) {
                    var lbRange = lbSel.getRangeAt(0);
                    if (el.contains(lbRange.commonAncestorContainer)) { lbRange.deleteContents(); }
                }
                var lbOff = 0;
                try { lbOff = getCursorOffset(el); } catch (er) {}
                var lbCur = getPlainText(el);
                var lbNext = lbCur.slice(0, lbOff) + '\n' + lbCur.slice(lbOff);
                setCellValue(node.id, col.id, lbNext);
                el.innerHTML = renderEditingText(lbNext);
                try { setCursorAtOffset(el, lbOff + 1); } catch (er2) {}
                saveSnapshotDebounced();
                scheduleSyncToHost();
                return;
            }
            // Tab で次セル / Shift+Tab で前セル (簡易)
            if (e.key === 'Tab') {
                e.preventDefault();
                var rowCells = Array.prototype.slice.call(
                    treeEl.querySelectorAll('[data-node-id="' + node.id + '"]')
                );
                var ci = rowCells.indexOf(el);
                var next = e.shiftKey ? rowCells[ci - 1] : rowCells[ci + 1];
                if (next) {
                    var focusable = next.querySelector('.outliner-text') || next;
                    if (focusable && typeof focusable.focus === 'function') focusable.focus();
                }
                return;
            }
            if ((e.metaKey || e.ctrlKey) && !e.shiftKey) {
                if (e.key === 'b') {
                    e.preventDefault();
                    saveSnapshot();
                    applyInlineFormatToCell(node, col, el, '**');
                    return;
                }
                if (e.key === 'i') {
                    e.preventDefault();
                    saveSnapshot();
                    applyInlineFormatToCell(node, col, el, '*');
                    return;
                }
                if (e.key === 'e') {
                    e.preventDefault();
                    saveSnapshot();
                    applyInlineFormatToCell(node, col, el, '`');
                    return;
                }
                if (e.key === 'z') {
                    // 通常 undo / redo は document handler で処理されるので break しない
                }
            }
            if ((e.metaKey || e.ctrlKey) && e.shiftKey && (e.key === 's' || e.key === 'S')) {
                e.preventDefault();
                saveSnapshot();
                applyInlineFormatToCell(node, col, el, '~~');
                return;
            }
        });

        // paste: plaintext 変換 + URL は markdown link 化 (outline 列と同じ挙動)
        el.addEventListener('paste', function (e) {
            e.preventDefault();
            var text = (e.clipboardData || window.clipboardData).getData('text/plain') || '';
            if (!text) return;
            saveSnapshot();
            // URL を [URL](URL) 形式に変換 (outline 列と同じ helper)
            var insertText = (typeof convertUrlsToMarkdownLinks === 'function')
                ? convertUrlsToMarkdownLinks(text)
                : text;
            var current = getCellValue(node.id, col.id, 'text') || '';
            var off = 0;
            try { off = getCursorOffset(el); } catch (e2) {}
            var sourceOff = renderedOffsetToSource(current, off);
            var newText = current.slice(0, sourceOff) + insertText + current.slice(sourceOff);
            setCellValue(node.id, col.id, newText);
            el.innerHTML = renderEditingText(newText);
            try { setCursorAtOffset(el, sourceOff + insertText.length); } catch (e2) {}
            scheduleSyncToHost();
        });

        return el;
    }

    /** text cell に対する inline format toggle (cmd+B/I/E/shift+S)。
     *  outliner.js の applyInlineFormat は node.text 用なので、cell 用に簡易実装。 */
    function applyInlineFormatToCell(node, col, el, marker) {
        var sourceText = getCellValue(node.id, col.id, 'text') || '';
        var off = 0;
        try { off = getCursorOffset(el); } catch (e) {}
        // 簡略実装: 選択範囲があればそれを marker で囲む。なければカーソル位置に marker ペア挿入
        var winSel = window.getSelection();
        if (winSel && winSel.rangeCount > 0 && !winSel.isCollapsed) {
            var range = winSel.getRangeAt(0);
            var selectedText = range.toString();
            if (!selectedText) return;
            // 単純: source 文字列を再構築 (renderedOffsetToSource を用いて position を変換)
            var startRendered = off - selectedText.length;
            var startSource = renderedOffsetToSource(sourceText, startRendered);
            var endSource = renderedOffsetToSource(sourceText, off);
            var pre = sourceText.slice(0, startSource);
            var mid = sourceText.slice(startSource, endSource);
            var post = sourceText.slice(endSource);
            var newText = pre + marker + mid + marker + post;
            setCellValue(node.id, col.id, newText);
            el.innerHTML = renderEditingText(newText);
            try { setCursorAtOffset(el, startSource + marker.length + mid.length + marker.length); } catch (e) {}
        } else {
            var sourceOff = renderedOffsetToSource(sourceText, off);
            var newText2 = sourceText.slice(0, sourceOff) + marker + marker + sourceText.slice(sourceOff);
            setCellValue(node.id, col.id, newText2);
            el.innerHTML = renderEditingText(newText2);
            try { setCursorAtOffset(el, sourceOff + marker.length); } catch (e) {}
        }
        scheduleSyncToHost();
    }

    // ----- F2.4: multiselect cell (tag-based) -----
    // 各 option = タグ。label は "#tag" または "@tag" 形式 (prefix なしなら # を自動付与)。
    // セルのクリック → 選択、ダブルクリック → 編集（セルの中のカーソル + 打つと一覧 — 20261106-1700 D2 / D10）、
    // chip ダブルクリック → 検索ボックスに反映 (outline タグと同じ)。
    var MULTISELECT_PALETTE = ['red', 'orange', 'yellow', 'green', 'blue', 'purple', 'pink', 'zinc'];

    function ensureColumnOptions(col) {
        if (!col.options) col.options = [];
    }

    /** タグ形式に正規化:
     *  - 先頭 # / @ がなければ # を付与
     *  - 内部の whitespace は - に変換 (検索は whitespace で token 分割するため
     *    "#AWS Service" だと #AWS と Service の AND query になり機能しない) */
    function normalizeTagLabel(label) {
        var s = (label || '').trim();
        if (!s) return s;
        // すべての空白文字 (半角・全角・タブ等) を - に変換
        s = s.replace(/[\s　]+/g, '-');
        var first = s.charAt(0);
        if (first === '#' || first === '@') return s;
        return '#' + s;
    }

    /** option のラベル正規化 (case-insensitive) で重複検出 */
    function findOptionByLabel(col, label) {
        ensureColumnOptions(col);
        var norm = normalizeTagLabel(label).toLowerCase();
        for (var i = 0; i < col.options.length; i++) {
            if (normalizeTagLabel(col.options[i].label).toLowerCase() === norm) {
                return col.options[i];
            }
        }
        return null;
    }

    function createMultiselectOption(col, label) {
        ensureColumnOptions(col);
        var existing = findOptionByLabel(col, label);
        if (existing) return existing;
        var color = MULTISELECT_PALETTE[col.options.length % MULTISELECT_PALETTE.length];
        var newOpt = {
            id: 'opt_' + Math.random().toString(36).slice(2, 10),
            label: normalizeTagLabel(label),
            color: color
        };
        col.options.push(newOpt);
        return newOpt;
    }

    /** column からタグ option を削除し、全 node の columnValues からも該当 option id を削除 */
    function deleteMultiselectOption(col, optId) {
        ensureColumnOptions(col);
        col.options = col.options.filter(function (o) { return o.id !== optId; });
        for (var nid in model.nodes) {
            var n = model.nodes[nid];
            if (n.columnValues && Array.isArray(n.columnValues[col.id])) {
                n.columnValues[col.id] = n.columnValues[col.id].filter(function (id) { return id !== optId; });
            }
        }
    }

    /** date / datetime 列セル: 値あり → text 表示、編集モード（ダブルクリック / Enter / 数字 / 編集のまま矢印で来た）→ 入力欄
     *  値は ISO-ish (YYYY-MM-DD or YYYY-MM-DDTHH:mm) を columnValues に保存。
     *  デフォルト (空 + 非 active): 何も表示しない。年/月/日 placeholder を出さない。 */
    function createDateCellElement(node, col, searchQuery) {
        var el = document.createElement('div');
        el.className = 'outliner-cell-date';
        el.dataset.nodeId = node.id;
        el.dataset.colId = col.id;
        el.dataset.colType = col.type;
        el.tabIndex = 0; // focus 可能に（セルそのものの focus は選択モードに替わる — onTableCellFocusin）
        applyRowStateClasses(el, node, searchQuery);

        var isDateTime = (col.type === 'datetime');
        var rawValue = getCellValue(node.id, col.id, col.type) || '';

        // 表示用 span (非 active 時)
        var display = document.createElement('span');
        display.className = 'outliner-cell-date-display';
        var ganttPin = null;   // spec 20261211-1109 D2: 独立の親の開始日のセルの頭の 📌（display の外 — クリックの位置からカーソルを決めるのに数えない）
        /** 今の値（親の Gantt の日付は ganttDateCellView — 自動の親は子から計算した値） */
        function curValue() {
            var gv = ganttDateCellView(node.id, col);
            return gv ? gv.value : (getCellValue(node.id, col.id, col.type) || '');
        }
        function refreshDisplay() {
            var gv = ganttDateCellView(node.id, col);
            var v = gv ? gv.value : (getCellValue(node.id, col.id, col.type) || '');
            if (!v) {
                display.textContent = '';
                display.classList.add('is-empty');
            } else {
                display.classList.remove('is-empty');
                // ISO 形式 → 読みやすい表示
                if (isDateTime && v.indexOf('T') > 0) {
                    display.textContent = v.replace('T', ' ');
                } else {
                    display.textContent = v;
                }
            }
            // 自動の親（子から）は少し薄い字・独立の親は開始日の頭に 📌（spec 20261211-1109 D2）
            display.classList.toggle('is-gantt-auto', !!(gv && gv.auto));
            display.title = gv ? (gv.auto ? (i18n.outlinerGanttAutoCellHint || 'Set from its children')
                : (i18n.outlinerGanttIndependentCellHint || 'Its own dates (not set from its children)')) : '';
            if (gv && gv.pin && !ganttPin) {
                ganttPin = document.createElement('span');
                ganttPin.className = 'outliner-cell-date-pin';
                ganttPin.textContent = '📌';
                ganttPin.setAttribute('aria-hidden', 'true');
                el.insertBefore(ganttPin, display.parentNode === el ? display : el.firstChild);
            } else if (!(gv && gv.pin) && ganttPin) {
                if (ganttPin.parentNode) { ganttPin.parentNode.removeChild(ganttPin); }
                ganttPin = null;
            }
        }
        refreshDisplay();
        el.appendChild(display);
        if (ganttPin) { el.insertBefore(ganttPin, display); }

        // ── 入力（2026-11-06 ユーザー依頼）──
        // 数字は文字の欄で打ち、YYYY-MM-DD（datetime は YYYY-MM-DD HH:MM）に自動で区切る。年は 4 桁で止めて月へ進む
        //（Chromium の type=date は年に 6 桁まで入り、max を付けても月へ進まない — 実測）。
        // カレンダー / 時刻はボタンで隠した native の date / time の picker を開き、選んだ時点で保存する
        //（datetime-local は日付だけ・時刻だけの途中では value が空で、閉じると空が保存されて消えていた）。
        // datetime で時刻が無ければ 00:00。途中・不正な値のまま欄を離れたら元の値に戻す（消さない・壊れた値を書かない）。
        var textInput = null;
        var nativeDate = null;
        var nativeTime = null;
        var inputActive = false;
        var activating = false; // 入力欄を出してから focus するまで（その間の focusout では閉じない）
        var DIGITS = isDateTime ? 12 : 8;

        function pad2(n) { return (n < 10 ? '0' : '') + n; }
        function todayStr() { var d = new Date(); return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()); }
        /** 数字の並び → 表示の形（打っている途中も区切る） */
        function formatDigits(dg) {
            dg = dg.slice(0, DIGITS);
            var out = dg.slice(0, 4);
            if (dg.length > 4) out += '-' + dg.slice(4, 6);
            if (dg.length > 6) out += '-' + dg.slice(6, 8);
            if (isDateTime && dg.length > 8) out += ' ' + dg.slice(8, 10);
            if (isDateTime && dg.length > 10) out += ':' + dg.slice(10, 12);
            return out;
        }
        /** 保存している値 → 欄の文字 */
        function valueToText(v) {
            if (!v) return '';
            return formatDigits(String(v).replace(/[^0-9]/g, ''));
        }
        /** 欄の文字 → 保存する値。空なら ''、途中・不正なら null（保存しない） */
        function textToValue(txt) {
            var dg = String(txt || '').replace(/[^0-9]/g, '');
            if (!dg) return '';
            if (dg.length < 8) return null;
            var y = +dg.slice(0, 4), mo = +dg.slice(4, 6), d = +dg.slice(6, 8);
            if (y < 1 || mo < 1 || mo > 12 || d < 1) return null;
            var dim = new Date(y, mo, 0).getDate();
            if (d > dim) return null;
            var date = dg.slice(0, 4) + '-' + dg.slice(4, 6) + '-' + dg.slice(6, 8);
            if (!isDateTime) return date;
            if (dg.length === 8) return date + 'T00:00';
            if (dg.length < 12) return null;
            var h = +dg.slice(8, 10), mi = +dg.slice(10, 12);
            if (h > 23 || mi > 59) return null;
            return date + 'T' + dg.slice(8, 10) + ':' + dg.slice(10, 12);
        }
        function store(v) {
            var cur = curValue();
            if (v === cur) return;
            // 親の Gantt の日付を打った: その親を独立に（もう片方は今の値 — spec 20261211-1109 D3）。それ以外はふつうに書く
            if (!writeGanttParentDate(node, col, v)) setCellValue(node.id, col.id, v);
            refreshDisplay();
            pushGanttSuccessorsAfterCellEdit(node.id, col.id);   // Gantt の開始日・終了日なら後ろのタスクも（同じ undo）
            saveSnapshotDebounced();
            scheduleSyncToHost();
        }
        /** 打っている途中: そろった・正しい値だけ保存する（途中は保存しない）。親の Gantt の日付のセルは確定（Enter・欄を離れる・
         *  矢印で隣へ・カレンダーで選ぶ）まで書かない — 打つと独立になり（印を外す）、空にした途中で書くと自動に戻ってもう片方が子の
         *  値になる。Escape でやめると元のまま（spec 20261211-1109 D3） */
        function commitIfComplete() {
            if (!textInput) return;
            if (isGanttParentDateCell(node.id, col)) return;
            var dg = textInput.value.replace(/[^0-9]/g, '');
            if (dg.length === DIGITS || dg.length === 0) {
                var v = textToValue(textInput.value);
                if (v !== null) store(v);
            }
        }
        function deactivate(focusCell, revert) {
            if (!inputActive) return;
            if (textInput && !revert) {
                var v = textToValue(textInput.value);
                if (v !== null) store(v); // 途中・不正なら元の値のまま
            }
            inputActive = false;
            while (el.lastChild && el.lastChild !== display) { el.removeChild(el.lastChild); }
            textInput = null; nativeDate = null; nativeTime = null;
            el.classList.remove('is-editing');
            display.style.display = '';
            refreshDisplay();
            // 20261106-1700 D7 / D8: Enter（確定）・Esc（抜ける）は選択モードの同じセルへ
            if (focusCell) { selectTableCell(el); }
        }
        /** 打った数字を区切り直し、カーソルを同じ数字の後ろに置く */
        function reformat() {
            var v = textInput.value;
            var caret = textInput.selectionStart || 0;
            var digitsBefore = v.slice(0, caret).replace(/[^0-9]/g, '').length;
            var dg = v.replace(/[^0-9]/g, '').slice(0, DIGITS);
            var f = formatDigits(dg);
            if (f !== v) {
                textInput.value = f;
                var pos = 0, seen = 0;
                while (pos < f.length && seen < digitsBefore) { if (/[0-9]/.test(f[pos])) seen++; pos++; }
                try { textInput.setSelectionRange(pos, pos); } catch (e) {}
            }
        }
        /** カレンダー / 時刻の picker。ボタンの上に透明の native の date / time を重ね、その picker の印（indicator）を
         *  ボタン全体に広げる。クリックするとブラウザが自分で picker を開く（VS Code の webview は cross-origin の iframe なので
         *  input.showPicker() は SecurityError で開けない — 実機 2026-11-06）。選んだ時点で保存し、文字の欄へ focus を戻す。
         *  sel = 選択モードのボタン（spec 20261207-1300 D1）: 文字の欄は無く、focus は受け口のまま。選んだら保存して選択モードを続ける */
        function makePicker(kind, sel) {
            var wrap = document.createElement('span');
            wrap.className = 'outliner-cell-date-picker outliner-cell-date-picker--' + kind;
            var btn = document.createElement('span');
            btn.className = 'outliner-cell-date-picker-btn';
            btn.setAttribute('aria-hidden', 'true');
            btn.innerHTML = kind === 'date'
                ? '<svg xmlns="http://www.w3.org/2000/svg" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="18" rx="2" ry="2"/><line x1="16" y1="2" x2="16" y2="6"/><line x1="8" y1="2" x2="8" y2="6"/><line x1="3" y1="10" x2="21" y2="10"/></svg>'
                : '<svg xmlns="http://www.w3.org/2000/svg" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></svg>';
            var nat = document.createElement('input');
            nat.type = kind;
            nat.tabIndex = -1;
            nat.className = 'outliner-cell-date-native';
            nat.title = kind === 'date' ? (i18n.outlinerPickDate || 'Pick a date') : (i18n.outlinerPickTime || 'Pick a time');
            if (kind === 'date') { nat.min = '0001-01-01'; nat.max = '9999-12-31'; }
            if (kind === 'time') { nat.step = '60'; }
            /** picker を開く前に、今の値を native に入れておく（picker が今の日付・時刻から始まる） */
            function syncFromText() {
                var cur = textToValue(textInput ? textInput.value : '') || curValue();
                nat.value = kind === 'date' ? (cur ? cur.slice(0, 10) : '') : ((isDateTime && cur && cur.indexOf('T') > 0) ? cur.slice(11, 16) : '');
            }
            function backToText() {
                setTimeout(function () {
                    // 選択モードのボタン: 選択モードのまま（受け口の中身を新しい値にする）。picker の外を押して閉じたときは
                    // 押した所の処理が先に走る（ほかのセルを選んだ・検索欄へ移った）ので、このセルが選ばれたままのときだけ
                    if (sel) {
                        if (!inputActive && VIEW_MODE === 'database' && tableSel && currentTableSelCell() === el) selectTableCell(el);
                        return;
                    }
                    if (!textInput) return;
                    textInput.focus();
                    try { textInput.setSelectionRange(textInput.value.length, textInput.value.length); } catch (e) {}
                }, 0);
            }
            function apply() {
                if (!nat.value || (!textInput && !sel)) return;
                var cur = textInput ? textToValue(textInput.value) : null;
                var curStr = cur ? cur : curValue();
                var datePart = curStr ? curStr.slice(0, 10) : '';
                var timePart = (isDateTime && curStr && curStr.indexOf('T') > 0) ? curStr.slice(11, 16) : '';
                var v;
                if (kind === 'date') { v = isDateTime ? nat.value + 'T' + (timePart || '00:00') : nat.value; }
                else { v = (datePart || todayStr()) + 'T' + nat.value.slice(0, 5); }   // 時刻は HH:MM（step=60。秒は持たない）
                // native の値も自前の欄と同じ検証を通す（6 桁の年など、欄で打てない値は保存しない — L-20261106-native-date-input）
                if (textToValue(valueToText(v)) !== v) return;
                if (textInput) textInput.value = valueToText(v);
                store(v);
            }
            nat.addEventListener('pointerdown', syncFromText);
            // 選択モードは確定（change = Enter・日を押す・外を押して閉じる）だけで保存する。picker の中の ←→↑↓ は下見の input が来て、
            // Esc で元に戻る（Chromium で実測）— 下見は保存しない（文字の欄が無いので、閉じ方によって下見の値が残らないように）。
            // 親の Gantt の日付のセルも下見は書かない（書くと独立になり、Esc で値が戻っても印は戻らない — spec 20261211-1109 D3）
            if (!sel) nat.addEventListener('input', function () { if (!isGanttParentDateCell(node.id, col)) apply(); });
            nat.addEventListener('change', function () { apply(); backToText(); });
            wrap.appendChild(btn);
            wrap.appendChild(nat);
            if (sel) return wrap;   // 選択モードのボタンは focus を受けない（押しても mousedown を止める — tableCellControlOf）
            // picker を閉じたあと native に focus が残ったとき: ↑↓ はセル移動（数字を変えない）、ほかのキーは文字の欄へ戻す
            nat.addEventListener('keydown', function (e) {
                var tableArrow = handleTableCellArrowKey(nat, e);
                if (tableArrow === true) {
                    e.preventDefault();
                    e.stopPropagation();
                    if (inputActive && !el.contains(document.activeElement)) { deactivate(false); }
                    return;
                }
                e.preventDefault();
                e.stopPropagation();
                if (e.key === 'Enter') { deactivate(true); return; }
                if (e.key === 'Escape') { backToText(); return; }
                backToText();
            });
            if (kind === 'date') nativeDate = nat; else nativeTime = nat;
            return wrap;
        }

        /** spec 20261207-1300 D1: 選択モードの右端のカレンダー（と時刻）のボタン（paintTableSel が付け外し）。編集中は入力欄の横のボタンのまま */
        var selTools = [];
        function showSelTools(on) {
            if (on && !inputActive) {
                if (selTools.length && selTools[0].parentNode === el) return;   // 付いている（押した mousedown の間に作り直さない）
                selTools = [makePicker('date', true)];
                if (isDateTime) selTools.push(makePicker('time', true));
                for (var i = 0; i < selTools.length; i++) el.appendChild(selTools[i]);
                return;
            }
            for (var j = 0; j < selTools.length; j++) { if (selTools[j].parentNode) selTools[j].parentNode.removeChild(selTools[j]); }
            selTools = [];
        }

        function activateInput() {
            if (inputActive) return;
            showSelTools(false);
            inputActive = true;
            activating = true;
            textInput = document.createElement('input');
            textInput.type = 'text';
            textInput.className = 'outliner-cell-date-input';
            textInput.inputMode = 'numeric';
            textInput.autocomplete = 'off';
            textInput.spellcheck = false;
            textInput.placeholder = isDateTime ? 'YYYY-MM-DD HH:MM' : 'YYYY-MM-DD';
            textInput.value = valueToText(curValue());
            textInput.addEventListener('input', function () { reformat(); commitIfComplete(); });
            textInput.addEventListener('keydown', function (e) {
                if (e.isComposing || e.keyCode === 229) return;   // IME の変換中の Enter / Esc は IME に任せる
                // ↑↓ はセル移動（数字は変えない）。← は先頭・→ は末尾のときだけ隣のセル（(1) と同じ）
                var tableArrow = handleTableCellArrowKey(textInput, e);
                if (tableArrow === true) {
                    e.preventDefault();
                    e.stopPropagation();
                    if (inputActive && !el.contains(document.activeElement)) { deactivate(false); }
                    return;
                }
                if (tableArrow === 'native') { e.stopPropagation(); return; }
                if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); deactivate(true); return; }
                if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); deactivate(true, true); return; }   // 確定していない値は書かない
            });
            el.appendChild(textInput);
            el.appendChild(makePicker('date'));
            if (isDateTime) el.appendChild(makePicker('time'));
            el.classList.add('is-editing');
            display.style.display = 'none';
            // すぐ focus する（続けて打った数字・Enter が欄に入るように）。初期化の focus 等に取られたら次の tick で取り戻す
            textInput.focus();
            try { textInput.setSelectionRange(textInput.value.length, textInput.value.length); } catch (e) {}
            setTimeout(function () {
                activating = false;
                if (!textInput || el.contains(document.activeElement)) return;
                textInput.focus();
                try { textInput.setSelectionRange(textInput.value.length, textInput.value.length); } catch (e) {}
            }, 0);
        }

        // セルの外へフォーカスが移ったら閉じる。picker でウィンドウ / webview ごとフォーカスを失ったとき
        //（relatedTarget なし + document が focus を持たない）は閉じない
        el.addEventListener('focusout', function (e) {
            if (!inputActive) return;
            var to = e.relatedTarget;
            if (to && el.contains(to)) return;
            setTimeout(function () {
                if (!inputActive || activating) return;
                if (el.contains(document.activeElement)) return;
                if (!document.hasFocus()) return;
                deactivate(false);
            }, 0);
        });

        // 20261106-1700 D2: 1 回のクリック = 選択（セル選択モード）、ダブルクリック = 入力欄（treeEl の mousedown / dblclick）。
        // 選択モードのキー（Enter / F2 / Space / 数字 / Delete / Cmd+C 等）は受け口（onTableSelKeydown）が扱い、ここの口を呼ぶ
        el._tableCellApi = {
            /** 入力欄を開く（編集モード）。opts.digits = 打った数字から入れ直す（D4）/ opts.caret = 'start'（→↓ で来た — D9）/
             *  opts.point = ダブルクリックの位置（表示の文字と入力欄の文字は同じ形なので、同じ位置にカーソル）/ 無ければ末尾 */
            beginEdit: function (opts) {
                opts = opts || {};
                var off = null;
                if (opts.point && !inputActive) {
                    var pr = caretRangeAtPoint(opts.point.x, opts.point.y);
                    if (pr && display.contains(pr.startContainer)) {
                        var pre = document.createRange();
                        pre.selectNodeContents(display);
                        pre.setEnd(pr.startContainer, pr.startOffset);
                        off = pre.toString().length;
                    }
                }
                activateInput();
                if (!textInput) return;
                if (opts.digits) {
                    // 打った数字から始める（今の値は置き換え）
                    textInput.value = formatDigits(String(opts.digits).replace(/[^0-9]/g, ''));
                    try { textInput.setSelectionRange(textInput.value.length, textInput.value.length); } catch (er) {}
                    commitIfComplete();
                } else if (opts.caret === 'start') {
                    try { textInput.setSelectionRange(0, 0); } catch (er2) {}
                } else if (off !== null) {
                    var o = Math.min(off, textInput.value.length);
                    try { textInput.setSelectionRange(o, o); } catch (er3) {}
                }
            },
            /** D6 の貼り付け: 日付として読めれば保存する値、読めなければ null（数字の無い文字は読まない = 消さない） */
            parse: function (txt) {
                var s = toHalfWidthDigits(txt);
                if (!/[0-9]/.test(s)) return null;
                return textToValue(s);
            },
            refresh: refreshDisplay,
            selTools: showSelTools
        };

        return el;
    }

    function createMultiselectCellElement(node, col, searchQuery) {
        ensureColumnOptions(col);
        var el = document.createElement('div');
        el.className = 'outliner-cell-multiselect';
        el.dataset.nodeId = node.id;
        el.dataset.colId = col.id;
        el.tabIndex = 0;   // focus 可能に（セルそのものの focus は選択モードに替わる — onTableCellFocusin）
        applyRowStateClasses(el, node, searchQuery);
        var optsBtn = null;   // spec 20261207-1300: 右端の ▾（候補をすべて出す）。選択モードのアクティブなセル・編集中のセルにだけ付ける

        /** chip を描き直す（編集中のセルの中の入力欄 = カーソル・右端の ▾ は残し、その前に並べる） */
        function renderChips() {
            var olds = el.querySelectorAll('.outliner-chip');
            for (var oi = 0; oi < olds.length; oi++) { olds[oi].parentNode.removeChild(olds[oi]); }
            var before = el.querySelector('.outliner-multiselect-input') || ((optsBtn && optsBtn.parentNode === el) ? optsBtn : null);
            var selectedOptIds = (getCellValue(node.id, col.id, 'multiselect') || []).slice();
            // 空セル: 何も表示しない (placeholder 廃止)
            for (var i = 0; i < selectedOptIds.length; i++) {
                var optId = selectedOptIds[i];
                var opt = (col.options || []).find(function (o) { return o.id === optId; });
                if (!opt) continue;
                el.insertBefore(createChip(opt, function (removeOptId) {
                    var current = (getCellValue(node.id, col.id, 'multiselect') || []).slice();
                    var idx = current.indexOf(removeOptId);
                    if (idx >= 0) {
                        saveSnapshot();
                        current.splice(idx, 1);
                        setCellValue(node.id, col.id, current);
                        // このセルだけ描き直す（選択モード・編集中の入力欄を保つ）
                        renderChips();
                        if (activeDropdownCtl && activeDropdownReturnFocusEl === el) activeDropdownCtl.refresh();   // 一覧の ☑ も合わせる
                        scheduleSyncToHost();
                    }
                }), before);
            }
        }
        renderChips();

        /** ▾ を付ける（いつも右端 = 最後）/ 外す */
        function showOptsBtn(on) {
            if (!on) { if (optsBtn && optsBtn.parentNode) optsBtn.parentNode.removeChild(optsBtn); return; }
            if (!optsBtn) optsBtn = createMultiselectOptionsButton(el, node, col);
            if (el.lastChild !== optsBtn) el.appendChild(optsBtn);
        }

        // 20261106-1700 D2: 1 回のクリック = 選択（セル選択モード）、ダブルクリック = 編集（treeEl の mousedown / dblclick）。
        // 選択モードのキー（Enter / F2 / 文字 / Delete / Cmd+C 等）は受け口（onTableSelKeydown）が扱い、ここの口を呼ぶ
        el._tableCellApi = {
            /** 編集モード（D10: セルの中のカーソル。opts.text = 打った文字を入れて一覧を出す） */
            beginEdit: function (opts) { openMultiselectDropdown(el, node, col, opts); },
            refresh: renderChips,
            /** 選択モードの右端の ▾（paintTableSel が付け外し）。外すときは ▾ で開いた一覧も閉じる。編集中は編集の ▾ のまま */
            selTools: function (on) {
                if (el.classList.contains('is-editing')) return;
                if (!on && activeDropdownReturnFocusEl === el) closeMultiselectDropdown({ refocus: false });
                showOptsBtn(on);
            },
            optsBtn: showOptsBtn
        };

        return el;
    }

    /** spec 20261207-1300 D1 / D2: 選択肢のセルの右端の ▾。押すと何も打っていなくても全部の候補を出す（もう一度押すと閉じる）。
     *  押しても focus は動かさない（選択モードは受け口・編集中はセルの中の入力欄のまま） */
    function createMultiselectOptionsButton(cellEl, node, col) {
        var btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'outliner-cell-multiselect-btn';
        btn.tabIndex = -1;
        btn.title = i18n.outlinerShowOptions || 'Show all options';
        btn.setAttribute('aria-label', btn.title);
        btn.setAttribute('aria-haspopup', 'listbox');
        btn.setAttribute('aria-expanded', 'false');
        btn.innerHTML = ICON_COL_MENU;
        btn.addEventListener('mousedown', function (e) { e.preventDefault(); });
        btn.addEventListener('click', function (e) {
            e.preventDefault();
            e.stopPropagation();
            if (VIEW_MODE !== 'database' || !cellEl.isConnected) return;
            // 開いている一覧（このセルの）: 編集中は全部の候補を出す / 隠す。選択モードの一覧は閉じる
            if (activeDropdownCtl && activeDropdownReturnFocusEl === cellEl) { activeDropdownCtl.toggleAll(); return; }
            if (isTableCellEditing(cellEl)) return;
            // 選択モード: 入力欄を出さずに一覧だけ（選択モードのまま — D1）
            selectTableCell(cellEl);
            openMultiselectDropdown(cellEl, node, col, { listOnly: true, showAll: true });
        });
        return btn;
    }

    function createChip(opt, onRemove) {
        var span = document.createElement('span');
        span.className = 'outliner-chip outliner-chip-color-' + opt.color;
        span.dataset.optId = opt.id;
        // タグラベル本体は textContent で別 span に入れる (× ボタンと分離)
        var labelEl = document.createElement('span');
        labelEl.className = 'outliner-chip-label';
        labelEl.textContent = opt.label;
        span.appendChild(labelEl);
        // ダブルクリック → 検索ボックスに反映
        span.addEventListener('dblclick', function (e) {
            e.preventDefault();
            e.stopPropagation();
            if (searchInput) {
                if (typeof pushNavState === 'function') pushNavState();
                searchInput.value = opt.label;
                if (typeof executeSearch === 'function') executeSearch();
                if (typeof updateSearchClearButton === 'function') updateSearchClearButton();
                searchInput.focus();
            }
        });
        var remove = document.createElement('span');
        remove.className = 'outliner-chip-remove';
        remove.textContent = '×';
        remove.title = 'Remove from this cell';
        remove.addEventListener('click', function (e) {
            e.preventDefault();
            e.stopPropagation();
            onRemove(opt.id);
        });
        span.appendChild(remove);
        return span;
    }

    // 選択肢の編集モード（20261106-1700 D10）: セルの中の入力欄（= カーソル）+ その下の一覧（文字を打つまで出さない）。
    // spec 20261207-1300 D1 / D2: 右端の ▾ で、何も打っていなくても全部の候補を出す（打つと今までどおり絞る）。選択モードで ▾ を
    // 押したときは入力欄を出さない（選択モードのまま。キーは受け口から selKey へ）— 選ぶと付け外しを保存して一覧を閉じる
    var activeDropdownEl = null;              // 一覧（document.body 直下の fixed）
    var activeDropdownReturnFocusEl = null;   // 編集しているセル（選択モードの一覧では選んでいるセル）
    var activeDropdownInput = null;           // セルの中の入力欄（選択モードの一覧では null）
    var activeDropdownCtl = null;             // { toggleAll, refresh, selKey } — ▾・chip の ×・受け口のキーから一覧を動かす口
    function closeMultiselectDropdown(opts) {
        var dd = activeDropdownEl;
        var input = activeDropdownInput;
        var cellEl = activeDropdownReturnFocusEl;
        activeDropdownEl = null;
        activeDropdownInput = null;
        activeDropdownReturnFocusEl = null;
        activeDropdownCtl = null;
        if (dd && dd.__outsideHandler) { document.removeEventListener('mousedown', dd.__outsideHandler, true); }
        if (dd && dd.parentNode) { dd.parentNode.removeChild(dd); }
        if (input && input.parentNode) { input.parentNode.removeChild(input); }
        if (cellEl) {
            cellEl.classList.remove('is-editing');
            markMultiselectOptionsOpen(cellEl, false);
            // 編集を終えたら ▾ も外す（選択モードの同じセルへ戻るときは選択モードの ▾ として付け直る）。選択モードの一覧は ▾ を残す
            if (input && cellEl._tableCellApi && cellEl._tableCellApi.optsBtn) cellEl._tableCellApi.optsBtn(false);
            // DB リンクのセル（spec 20261211-1033）: 編集を終えたら chip の × も外す（選択モードへ戻るときは selTools が付け直す）
            if (input && cellEl._tableCellApi && cellEl._tableCellApi.setActive && !cellEl.classList.contains('is-cell-selected')) cellEl._tableCellApi.setActive(false);
        }
        // 抜けたら選択モードの同じセルへ（Esc / Enter — D7 / D10）。外側のクリック等（refocus: false）は戻さない
        if (cellEl && (!opts || opts.refocus !== false)) {
            var target = cellEl.isConnected ? cellEl : findTableCellEl(tableCellKey(cellEl));
            if (target) { selectTableCell(target); }
        }
    }

    /** ▾ の「開いている」の印（一覧が出ている間） */
    function markMultiselectOptionsOpen(cellEl, on) {
        var btn = cellEl && cellEl.querySelector(':scope > .outliner-cell-multiselect-btn, :scope > .outliner-cell-dblink-btn');
        if (!btn) return;
        btn.classList.toggle('is-open', !!on);
        btn.setAttribute('aria-expanded', on ? 'true' : 'false');
    }

    /** 選択肢のセルを編集モードにする（D10）。opts.text = 打った文字（D4: 入力欄に入れて一覧を出す）/
     *  opts.showAll = 何も打っていなくても全部の候補を出す（▾ — spec 20261207-1300 D2）/
     *  opts.listOnly = 選択モードのまま一覧だけ出す（入力欄を出さない・focus は受け口のまま — D1） */
    function openMultiselectDropdown(cellEl, node, col, opts) {
        opts = opts || {};
        closeMultiselectDropdown({ refocus: false });
        ensureColumnOptions(col);
        var listOnly = !!opts.listOnly;
        var showAll = !!opts.showAll;
        if (tableSel && !listOnly) { clearTableSel(); }   // 編集モード = 選択の枠は出さない
        activeDropdownReturnFocusEl = cellEl;

        // セルの中のカーソル: chip の後ろに枠なしの入力欄を置く（右端の ▾ はその後ろ）
        var input = null;
        if (!listOnly) {
            input = document.createElement('input');
            input.type = 'text';
            input.className = 'outliner-multiselect-input';
            input.autocomplete = 'off';
            input.spellcheck = false;
            cellEl.appendChild(input);
            cellEl.classList.add('is-editing');
            if (cellEl._tableCellApi && cellEl._tableCellApi.optsBtn) cellEl._tableCellApi.optsBtn(true);
            activeDropdownInput = input;
        }

        // 一覧: セルの下に出す。文字を打つまで出さない
        var dropdown = document.createElement('div');
        dropdown.className = 'outliner-multiselect-dropdown';
        dropdown.style.position = 'fixed';
        dropdown.style.display = 'none';
        dropdown.addEventListener('contextmenu', function (ev) { ev.preventDefault(); });

        var list = document.createElement('div');
        list.className = 'outliner-multiselect-list';
        dropdown.appendChild(list);

        function placeDropdown() {
            var rect = cellEl.getBoundingClientRect();
            dropdown.style.left = rect.left + 'px';
            dropdown.style.top = rect.bottom + 'px';
            dropdown.style.minWidth = Math.max(rect.width, 200) + 'px';
        }
        function listShown() { return dropdown.style.display !== 'none'; }
        /** 付け外しのあと: chip をこのセルの中で描き直す（入力欄 = カーソルは残す） */
        function refreshCell() {
            if (cellEl._tableCellApi && cellEl._tableCellApi.refresh) { cellEl._tableCellApi.refresh(); }
        }

        function refreshList() {
            list.innerHTML = '';
            // refreshList で items が再生成されるので highlight index リセット
            highlightedIdx = -1;
            var filterRaw = input ? (input.value || '').trim() : '';
            // 文字を打つまで一覧は出さない（D10）。▾ を押したら何も打っていなくても全部の候補（spec 20261207-1300 D2）
            if (!filterRaw && !showAll) {
                dropdown.style.display = 'none';
                markMultiselectOptionsOpen(cellEl, false);
                return;
            }
            dropdown.style.display = '';
            placeDropdown();
            markMultiselectOptionsOpen(cellEl, true);
            var filter = filterRaw.toLowerCase();
            // フィルタは prefix # / @ を無視して match
            var filterCore = filter.replace(/^[#@]/, '');
            var current = (getCellValue(node.id, col.id, 'multiselect') || []).slice();
            var matched = (col.options || []).filter(function (o) {
                var labLower = (o.label || '').toLowerCase();
                return labLower.indexOf(filter) >= 0 || labLower.indexOf(filterCore) >= 0;
            });
            for (var i = 0; i < matched.length; i++) {
                (function (opt) {
                    var item = document.createElement('div');
                    item.className = 'outliner-multiselect-item';
                    var checked = current.indexOf(opt.id) >= 0;
                    item.dataset.checked = checked ? 'true' : 'false';
                    var box = document.createElement('span');
                    box.className = 'outliner-multiselect-checkbox';
                    box.textContent = checked ? '☑' : '☐';
                    item.appendChild(box);
                    var chip = document.createElement('span');
                    chip.className = 'outliner-chip outliner-chip-color-' + opt.color;
                    chip.textContent = opt.label;
                    item.appendChild(chip);
                    // tag master からの削除ボタン
                    var del = document.createElement('span');
                    del.className = 'outliner-multiselect-item-delete';
                    del.textContent = '🗑';
                    del.title = 'Delete this tag from all cells';
                    del.addEventListener('mousedown', function (e) {
                        e.preventDefault();
                        e.stopPropagation();
                        saveSnapshot();
                        deleteMultiselectOption(col, opt.id);
                        scheduleSyncToHost();
                        // この dropdown は閉じて全 row 再描画 (他 cell も影響)
                        closeMultiselectDropdown();
                        renderTableMode();
                    });
                    item.appendChild(del);
                    item.addEventListener('mousedown', function (e) {
                        // 削除ボタン以外のクリックで toggle
                        if (e.target === del || del.contains(e.target)) return;
                        e.preventDefault();
                        e.stopPropagation();
                        saveSnapshot();
                        var arr = (getCellValue(node.id, col.id, 'multiselect') || []).slice();
                        var idx = arr.indexOf(opt.id);
                        if (idx >= 0) arr.splice(idx, 1);
                        else arr.push(opt.id);
                        setCellValue(node.id, col.id, arr);
                        scheduleSyncToHost();
                        refreshCell();
                        // 選択モードの一覧（▾）: 選んだら保存して閉じ、選択モードを続ける（spec 20261207-1300 D1）
                        if (listOnly) { closeMultiselectDropdown(); return; }
                        refreshList();
                    });
                    list.appendChild(item);
                })(matched[i]);
            }

            // ▾ を押したが選択肢がまだ 1 つも無い: 打てば作れる（空の箱を出さない）
            if (!filterRaw && matched.length === 0) {
                var empty = document.createElement('div');
                empty.className = 'outliner-multiselect-empty';
                empty.textContent = i18n.outlinerNoOptions || 'No options yet — type to add one';
                list.appendChild(empty);
            }
            // フィルタにマッチする option が無い時のみ「+ Create」を表示（何も打っていないときは出さない）
            if (filterRaw && !findOptionByLabel(col, filterRaw)) {
                var willBe = normalizeTagLabel(filterRaw);
                var createItem = document.createElement('div');
                createItem.className = 'outliner-multiselect-create';
                createItem.textContent = '+ Create ' + willBe;
                createItem.addEventListener('mousedown', function (e) {
                    e.preventDefault();
                    e.stopPropagation();
                    saveSnapshot();
                    var newOpt = createMultiselectOption(col, filterRaw);
                    var arr = (getCellValue(node.id, col.id, 'multiselect') || []).slice();
                    arr.push(newOpt.id);
                    setCellValue(node.id, col.id, arr);
                    scheduleSyncToHost();
                    input.value = '';
                    refreshCell();
                    refreshList();
                });
                list.appendChild(createItem);
            }
        }

        // ↓↑Enter キーボードナビ用
        var highlightedIdx = -1;
        function getNavItems() {
            return list.querySelectorAll('.outliner-multiselect-item, .outliner-multiselect-create');
        }
        function setHighlight(idx) {
            var items = getNavItems();
            for (var i = 0; i < items.length; i++) {
                if (i === idx) items[i].classList.add('is-highlighted');
                else items[i].classList.remove('is-highlighted');
            }
            if (idx >= 0 && items[idx]) {
                try { items[idx].scrollIntoView({ block: 'nearest' }); } catch (e) {}
            }
            highlightedIdx = idx;
        }
        /** 選んでいる（↑↓ で光らせた）項目の付け外し（項目の mousedown の処理を使う）。項目が無ければ false */
        function pickHighlighted() {
            var navItems = getNavItems();
            if (!listShown() || highlightedIdx < 0 || !navItems[highlightedIdx]) return false;
            var evt;
            try {
                evt = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
            } catch (err) {
                evt = document.createEvent('MouseEvents');
                evt.initMouseEvent('mousedown', true, true, window, 0, 0, 0, 0, 0, false, false, false, false, 0, null);
            }
            navItems[highlightedIdx].dispatchEvent(evt);
            return true;
        }
        /** 選択モードの一覧（▾）のキー（受け口の keydown = onTableSelKeydown から）。扱ったら true。
         *  ↑↓ = 一覧の中 / Enter = 付け外し（保存して閉じる）/ Esc = 閉じる。ほかのキーは一覧を閉じて false（受け口が今どおり扱う） */
        function onListOnlyKeydown(e) {
            var plain = !(e.metaKey || e.ctrlKey || e.altKey || e.shiftKey);
            if (plain && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
                e.preventDefault();
                var n = getNavItems().length;
                if (n) setHighlight(e.key === 'ArrowDown' ? Math.min(highlightedIdx + 1, n - 1) : Math.max(highlightedIdx - 1, -1));
                return true;
            }
            if (plain && e.key === 'Enter') {
                e.preventDefault();
                if (!pickHighlighted()) closeMultiselectDropdown();
                return true;
            }
            if (e.key === 'Escape') {
                e.preventDefault();
                e.stopPropagation();   // 一覧を閉じるだけ（検索・サイドパネルは閉じない）
                closeMultiselectDropdown();
                return true;
            }
            closeMultiselectDropdown({ refocus: false });
            return false;
        }

        function onInputKeydown(e) {
            if (e.isComposing || e.keyCode === 229) return;   // IME の変換中は IME に任せる
            if (e.key === 'Escape') {
                // D10: Esc で抜ける（選択モードの同じセルへ）
                e.preventDefault();
                closeMultiselectDropdown();
                return;
            }
            if (listShown()) {
                // 一覧が出ている間: ↑↓ で一覧の中・Enter で付け外し（今どおり）
                if (e.key === 'ArrowDown') {
                    e.preventDefault();
                    var items = getNavItems();
                    if (items.length === 0) return;
                    var next = highlightedIdx + 1;
                    if (next >= items.length) next = items.length - 1;
                    setHighlight(next);
                    return;
                }
                if (e.key === 'ArrowUp') {
                    e.preventDefault();
                    var prev = highlightedIdx - 1;
                    if (prev < -1) prev = -1;
                    setHighlight(prev);
                    return;
                }
            } else {
                // 一覧が出ていないときの矢印はほかのセルと同じ（↑↓ は隣のセル、← は先頭・→ は末尾で隣。移った先も編集 — D9）
                var tableArrow = handleTableCellArrowKey(input, e);
                if (tableArrow === true) {
                    e.preventDefault();
                    e.stopPropagation();
                    return;
                }
                if (tableArrow === 'native') { e.stopPropagation(); return; }
            }
            if (e.key === 'Enter') {
                e.preventDefault();
                // mousedown を dispatch して既存 toggle / create logic を再利用
                pickHighlighted();
                // 閉じて選択モードの同じセルへ（D7）
                closeMultiselectDropdown();
                return;
            }
            if (e.key === 'Tab') {
                // 抜けて選択モードで右 / 左のセルへ（D3 と同じ向き）
                e.preventDefault();
                var side = tableCellNeighbor(cellEl, e.shiftKey ? 'left' : 'right');
                closeMultiselectDropdown({ refocus: false });
                selectTableCell((side && side.isConnected) ? side : cellEl);
            }
        }
        // focus がほかへ移ったら閉じる（一覧の項目の mousedown は preventDefault なので入力欄の focus は残る）。
        // ウィンドウ / webview ごと focus を失ったときは閉じない（date の入力欄と同じ。戻れば続けられる）
        function onInputBlur() {
            setTimeout(function () {
                if (activeDropdownInput !== input || document.activeElement === input) return;
                if (!document.hasFocus()) return;
                closeMultiselectDropdown({ refocus: false });
            }, 0);
        }

        document.body.appendChild(dropdown);
        activeDropdownEl = dropdown;
        activeDropdownCtl = {
            /** ▾: 編集中は全部の候補を出す / 隠す（入力欄のまま）。選択モードの一覧は閉じる */
            toggleAll: function () {
                if (listOnly) { closeMultiselectDropdown(); return; }
                if (listShown()) {
                    showAll = false;
                    dropdown.style.display = 'none';
                    highlightedIdx = -1;
                    markMultiselectOptionsOpen(cellEl, false);
                } else {
                    showAll = true;
                    refreshList();
                }
            },
            /** セルの値が一覧の外で変わった（chip の ×）: 出ている一覧の ☑ を合わせる */
            refresh: function () { if (listShown()) refreshList(); },
            selKey: listOnly ? onListOnlyKeydown : null
        };
        if (input) {
            input.addEventListener('input', refreshList);
            input.addEventListener('keydown', onInputKeydown);
            input.addEventListener('blur', onInputBlur);
            if (opts.text) { input.value = opts.text; }
            // すぐ focus する（IME の打ち始めで呼ばれたとき、続く変換がこの入力欄で始まるように）
            try { input.focus({ preventScroll: true }); } catch (e1) { input.focus(); }
            try { input.setSelectionRange(input.value.length, input.value.length); } catch (e2) {}
        }
        refreshList();

        // 外側クリックで close（このセル・一覧の中のクリックは閉じない）。外側 click は cell に focus 戻さない
        function outsideHandler(ev) {
            if (dropdown.contains(ev.target) || cellEl.contains(ev.target)) return;
            closeMultiselectDropdown({ refocus: false });
        }
        dropdown.__outsideHandler = outsideHandler;
        setTimeout(function () {
            if (activeDropdownEl === dropdown) { document.addEventListener('mousedown', outsideHandler, true); }
        }, 0);
    }

    // ----- DB リンク列（spec 20261207-1302-outliner-db-link / 20261211-1033-db-relations-two-way — 双方向）-----
    // 列 = { id, type: 'dblink', name, width, relation, side: 'a' | 'b', hidden? }（20261211-1033 D1）。つながり（どの .out のどの列どうしか・
    // つながったノードの組）は note の直下の outline.relations に持ち（host の正典 outline-relations / outline-relations-host）、セルの値は
    // .out に持たない。セルの値 = この列の側のノードの組の相手側のノード（正典 OutlineRelationsCore.valuesForSide — host・MCP と同じ関数）。
    // セルの編集は組の付け外しだけを host へ送る（outlinerDbRelationEdit — 書くのは outline.relations だけ）。下の「つながり」の塊を参照。
    // rc.14〜17 の一方向の列 { id, type: 'dblink', name, width, target } + セルの id（columnValues）は開いたときに移す（D7 — 移すまでは
    // 読むだけ）。
    // 相手のノードの文字（chip・候補）は今までどおり相手の .out の In-App リンク（= つながりの反対側の .out — host が送る url）で引く:
    // 相手のノードの一覧（id・文字・深さ）は host が読む（resolveDbLinkTargets → outlinerDbLinkResolved）。ここで相手ごとに
    // stamp（中身の hash）で覚え、頼み直すときに渡す（同じなら一覧は来ない — D5）。頼み直すのは: 相手の .out が変わった
    // （outlinerDbLinkChanged — note の *.out の watcher）・セルの候補を開くとき・ほかのファイルから頼んだ答えを使うとき。
    // 自分自身が相手（self）なら画面の model を引く（保存を待たない）。相手・ノードが無い → 「見つかりません」（D2: id は残す）。
    // セルの選択モード・編集モード・一覧（document.body 直下）は選択肢の列と同じ口（activeDropdown* / closeMultiselectDropdown）を
    // 使う = 表示の切り替え・描き直しで一覧が残らない（L-20261109-view-mode-residue-on-switch）
    // host が答えないとき: 読み込み中の相手は「読み込めませんでした」（見つからないのではない — D2 の「見つかりません」と分ける）にし、
    // 覚えた答えはそのまま使う。遅れて来た答えも受ける（後から頼んだ答えより古ければ捨てる — appliedSeq）。頼み直しは間を空ける
    // （DBLINK_RETRY_MS から倍々・DBLINK_RETRY_MAX 回まで。ほかは次のきっかけ = 候補を開く・相手が変わった知らせ）
    var DBLINK_REQUEST_TIMEOUT_MS = 10000;
    var DBLINK_RETRY_MS = 10000;
    var DBLINK_RETRY_MAX = 3;
    var DBLINK_LATE_KEEP_MS = 300000;        // 時間切れの頼みの答えを待つ長さ（過ぎたら捨てる）
    var DBLINK_PICKER_MAX_ITEMS = 200;       // 一覧に一度に出す数（超えた分は「ほかに N 件」— 打って絞る）
    // url → { state: 'pending'|'ok'|'missing'|'error', reason, self, stamp, title, byId, list, items, truncated, forKey, appliedSeq,
    //         inflight, stale, retries, retryTimer }。'missing' = 相手・ノードが無い・壊れて読めない（D2 — 「見つかりません」）/
    //         'error' = 大きすぎる・host が答えない（「読み込めませんでした」— 理由は chip の title）
    var dbLinkCache = Object.create(null);
    var dbLinkInflight = Object.create(null);     // requestId → { seq, urls, forKey, timer, timedOut }
    var dbLinkSeq = 0;
    var dbLinkQueue = null;      // 次の tick にまとめて頼む url
    var dbLinkSelfRefreshTimer = null;
    var dbLinkCandidatePicker = null;   // 開いている「列を追加」の相手の欄（host の候補を渡す先）
    // 選択モードの copy（Cmd+C / Cmd+X）: 文字と一緒に { v, target, ids, text } を持たせる（貼り付けは同じ相手の列ならその id）
    var DBLINK_CLIP_MIME = 'application/x-fractal-dblink';
    var DBLINK_PASTE_MAX_IDS = 10000;      // 貼り付けで受ける id の数の上限（外から来た clipboard で model を太らせない）
    var DBLINK_PASTE_MAX_CHARS = 100000;   // 文字で合わせるときに見る長さ
    var dbLinkLastCopy = null;             // この webview で最後に copy したもの（独自の形が clipboard を通らない環境の代わり）

    function isDbLinkColumn(col) { return !!col && col.type === 'dblink'; }
    /** 列の相手（相手の .out の In-App リンク — ノードの一覧を引く鍵）: つながりのある列 = つながりの反対側の .out（host が送る url）/
     *  古い形の列 = target / ほか（つながりの切れた列・読めない・まだ読んでいない）= '' */
    function dbLinkTargetOf(col) {
        if (!isDbLinkColumn(col)) return '';
        var info = dbRelColumnInfo(col);
        if (info.state === 'connected') return info.other ? (info.other.url || '') : '';
        if (info.state === 'legacy') return (typeof col.target === 'string') ? col.target : '';
        return '';
    }
    function dbLinkMissingText() { return i18n.outlinerDbLinkMissing || 'Not found'; }

    /** 絞り込みの比べ方（全角・半角と大文字小文字をそろえる） */
    function dbLinkNorm(s) {
        s = String(s || '');
        try { s = s.normalize('NFKC'); } catch (e) { /* noop */ }
        return s.toLowerCase();
    }

    /** セルの相手の node の id（重複なし）。つながりのある列・相手の .out が無い列 = つながりの組から（見つからない組も入る — 描くときに
     *  出さない。組は残す）/ 古い形の列 = 保存されている配列（知らない値も消さない）/ ほか = 無し */
    function dbLinkIdsOf(nodeId, colId) {
        var col = tableColumnById(colId);
        if (col && isDbLinkColumn(col) && !(RelCore && RelCore.isLegacyColumn(col))) {
            var info = dbRelColumnInfo(col);
            if (info.state !== 'connected' && info.state !== 'target-missing') return [];
            var vals = dbRelIndexOf(col);
            return vals[nodeId] ? vals[nodeId].slice() : [];
        }
        var v = getCellValue(nodeId, colId, 'dblink');
        var out = [];
        if (!Array.isArray(v)) return out;
        var seen = Object.create(null);   // id は中身から来る文字（'constructor' 等でも取りこぼさない）
        for (var i = 0; i < v.length; i++) {
            var id = v[i];
            if (typeof id !== 'string' || !id || seen[id]) continue;
            seen[id] = true;
            out.push(id);
        }
        return out;
    }

    // ===== つながり（spec 20261211-1033-db-relations-two-way）=====
    // host の答え（outlinerDbRelationsResult ほか — 正典 outline-relations-host）= この .out が片側のつながり
    //   { relId: { a, b, pairs: [{ a, b }] } }（a / b = { outId, columnId, url, path, name?, title?, exists }。組は [a, b] で届く）。
    // 送ったがまだ答えの無い付け外し（pending）を答えの上に重ねたもの（view）からセルの値を引く（送ってすぐ chip が出る。答えが来たら
    // 答えに替え、まだ答えの無いものだけ重ね直す。書けなかった付け外しは外す — host が知らせる）。
    // undo: 付け外しは .out の model に無いので、snapshot に通し番号（__dbrSeq）を持たせ、undo / redo で番号が戻った・進んだ分の
    // 付け外しを逆に・もう一度送る（dbRelMoveTo — ほかの画面の付け外しは戻さない）。つながりの列を作る・消す・足し直す・ほかの画面から
    // 渡されたのは undo の外（作った列は undo で消えない・消した列は戻らない — dbRelKeepColumnsAcrossRestore）
    var RelCore = (typeof window !== 'undefined' && window.OutlineRelationsCore) ? window.OutlineRelationsCore : null;
    var DBREL_HEAL_DELAY_MS = 1500;            // つながりにあるのに列の無い .out に列を足し直すまで待つ長さ（作っている途中の列と重ねない）
    var dbRel = dbRelEmptyState(null);
    var dbRelReqSeq = 0;
    var dbRelSeq = 0;                              // undo の通し番号（snapshot に __dbrSeq で持つ）
    var dbRelJournal = Object.create(null);        // 通し番号 → その操作の付け外し
    var dbRelAddedCols = Object.create(null);      // undo の外で足した列の id
    var dbRelRemovedCols = Object.create(null);    // undo の外で消した列の id
    var dbRelMigrateAsked = Object.create(null);   // ファイル → 古い形の列を移す頼みを出した（開くたびに 1 回 — D7）
    var dbRelMigrateSkipped = Object.create(null); // 今のファイルの、移せなかった古い形の列の id → 理由（host の答えの skipped）
    var dbRelHealTimer = null;
    var dbRelCreateReq = null;                     // 列を作る頼み（答えで列を足す）
    var dbRelDeleteReq = null;                     // 列を消す頼み
    var dbLinkPendingJump = null;                  // { outFileKey, nodeId, at }（新しいタブで開いたら飛ぶ — D8）
    // D8: 選んだセルの chip の修飾なしのクリックで飛ぶまで待つ長さ（その間に 2 回目のクリックが来たら飛ばない = ダブルクリックは編集）
    var DBLINK_JUMP_DELAY_MS = 250;
    var dbLinkPendingJumpTimer = null;
    function dbLinkCancelPendingJump() {
        if (dbLinkPendingJumpTimer) { clearTimeout(dbLinkPendingJumpTimer); dbLinkPendingJumpTimer = null; }
    }

    function dbRelEmptyState(forKey) {
        return {
            forKey: forKey, status: 'none', stamp: null, outId: null, relations: Object.create(null),
            pending: [], view: null, index: Object.create(null), inflight: null, again: false, forceFull: false
        };
    }

    function dbRelHostOk() { return !!(host && typeof host.dbRelations === 'function' && RelCore); }
    function dbRelIsCurrent() { return dbRel.forKey !== null && dbRel.forKey === (currentOutFileKey || null); }

    /** host の答えの組（[a, b] の配列）→ 正典が読む形 { relId: { a, b, pairs: [{ a, b }] } } */
    function dbRelFromReply(rels) {
        var out = Object.create(null);
        if (!rels || typeof rels !== 'object') return out;
        for (var id in rels) {
            if (!Object.prototype.hasOwnProperty.call(rels, id)) continue;
            var r = rels[id];
            if (!r || !r.a || !r.b) continue;
            var src = Array.isArray(r.pairs) ? r.pairs : [];
            var pairs = new Array(src.length);
            var n = 0;
            for (var i = 0; i < src.length; i++) {
                var p = src[i];
                if (Array.isArray(p) && typeof p[0] === 'string' && typeof p[1] === 'string') pairs[n++] = { a: p[0], b: p[1] };
            }
            pairs.length = n;
            out[id] = { a: r.a, b: r.b, pairs: pairs };
        }
        return out;
    }

    /** 答えの中身に、まだ答えの無い付け外しを重ねる（view）。列ごとの値（index）は使うときに作り直す */
    function dbRelRebuildView() {
        var view = Object.create(null);
        for (var id in dbRel.relations) {
            var r = dbRel.relations[id];
            view[id] = { a: r.a, b: r.b, pairs: r.pairs };
        }
        if (RelCore && dbRel.pending.length) {
            var data = { relations: view };
            for (var i = 0; i < dbRel.pending.length; i++) RelCore.applyOps(data, dbRel.pending[i].ops);
        }
        dbRel.view = view;
        dbRel.index = Object.create(null);
    }

    /**
     * 列の状態と相手: { state, rel, relId, side, other }。state = 'connected'（つながりのある列）/ 'target-missing'（つながりはあるが相手の
     * .out がこの note に無い — 別の note へ移した・ゴミ箱へ入れた・まだ同期されていない。読むだけ・消すとつながりごと）/ 'legacy'（古い形 —
     * 移すまで読むだけ）/ 'pending'（まだ読んでいない）/ 'broken'（中間のファイルが壊れて読めない — 「読めません」）/ 'disconnected'
     * （つながりの切れた列 — 写した・移した列・消したつながり・note の外の .out）/ 'none'（DB リンク列でない）
     */
    function dbRelColumnInfo(col) {
        if (!isDbLinkColumn(col)) return { state: 'none' };
        if (!RelCore) return { state: 'disconnected' };
        if (RelCore.isLegacyColumn(col)) return { state: 'legacy' };
        if (!dbRelIsCurrent() || dbRel.status === 'none' || dbRel.status === 'pending') return { state: 'pending' };
        if (dbRel.status === 'broken') return { state: 'broken' };
        if (dbRel.status !== 'ok' || !dbRel.view) return { state: 'disconnected' };
        if (RelCore.columnState(col, dbRel.outId, { relations: dbRel.view }) !== 'connected') return { state: 'disconnected' };
        var rel = dbRel.view[col.relation];
        var other = rel[RelCore.otherSide(col.side)];
        return { state: (other && other.exists === false) ? 'target-missing' : 'connected', rel: rel, relId: col.relation, side: col.side, other: other };
    }

    /** つながりごと消せる列か（D4 の確かめるダイアログ — つながりのある列・相手の .out が無い列） */
    function dbRelCanDeleteRelation(info) { return !!info && (info.state === 'connected' || info.state === 'target-missing'); }
    /** つながりを指す列か（古い形でなく relation を持つ DB リンク列 — 中間のファイルが読めない・まだ読んでいない間も） */
    function isRelationColumn(col) { return isDbLinkColumn(col) && !(RelCore && RelCore.isLegacyColumn(col)) && typeof col.relation === 'string' && !!col.relation; }
    /** 人に知らせる（Notes・VS Code 単体の host の知らせ。無ければ console） */
    function dbRelNotify(text) {
        if (host && typeof host.showInfoMessage === 'function') { host.showInfoMessage(text); }
        else { console.warn('[Outliner] ' + text); }
    }

    /** つながりのある列のセルの値 { 行のノード id: [相手のノード id, …] }（view が変わるまで覚える） */
    function dbRelIndexOf(col) {
        var ix = dbRel.index[col.id];
        if (ix) return ix;
        var info = dbRelColumnInfo(col);
        ix = (info.state === 'connected' || info.state === 'target-missing') ? RelCore.valuesForSide(info.rel, info.side) : Object.create(null);
        dbRel.index[col.id] = ix;
        return ix;
    }

    /** セルを編集できる列か（つながりのある列だけ。古い形・切れた・読めない・読み込み中の列は読むだけ） */
    function dbRelEditable(col) { return dbRelColumnInfo(col).state === 'connected'; }

    /** この .out のつながりを頼む（頼んでいる間なら答えのあとにもう 1 回）。覚えた stamp を渡す（同じなら組は来ない） */
    function dbRelRequest() {
        var key = currentOutFileKey || null;
        if (!dbRelIsCurrent()) { dbRel = dbRelEmptyState(key); }
        if (!dbRelHostOk() || !key) { dbRel.status = 'unavailable'; dbLinkPruneIfDue(); return; }
        if (dbRel.inflight) { dbRel.again = true; return; }
        if (dbRel.status === 'none') dbRel.status = 'pending';
        var requestId = 'dbr-' + (++dbRelReqSeq);
        dbRel.inflight = requestId;
        // 覚えた stamp は「読めた」ときのものだけ渡す（host は同じなら parse せずに unchanged と答える — 読めなかった中身の印は渡さない）。
        // forceFull = 相手の .out ができた・消えた（つながりの中身は同じでも、両側の exists・名前が変わる — 全部を頼む）
        var known = (dbRel.status === 'ok' && dbRel.stamp && !dbRel.forceFull) ? dbRel.stamp : null;
        dbRel.forceFull = false;
        host.dbRelations('outlinerDbRelations', { requestId: requestId, selfPath: key, known: known });
    }

    /** host の答え（読む・付け外し・作る・消す・移す — どれも同じ形）を今の中身にする（描き直さない）。中身が変わったら true */
    function dbRelTakeReply(msg) {
        if (!msg || msg.selfPath !== (currentOutFileKey || null) || !dbRelIsCurrent()) return false;
        var prevStatus = dbRel.status;
        var prevStamp = dbRel.stamp;
        if (msg.status === 'broken') {
            dbRel.status = 'broken';
            dbRel.stamp = msg.stamp || null;
            dbRel.relations = Object.create(null);
        } else if (msg.status === 'unavailable') {
            dbRel.status = 'unavailable';
            dbRel.relations = Object.create(null);
        } else if (msg.status === 'ok') {
            if (typeof msg.outId === 'string' && msg.outId) dbRel.outId = msg.outId;
            if (!msg.unchanged && msg.relations) dbRel.relations = dbRelFromReply(msg.relations);
            dbRel.status = 'ok';
            dbRel.stamp = msg.stamp || null;
        } else {
            return false;
        }
        if (msg.unchanged && prevStatus === dbRel.status && prevStamp === dbRel.stamp) { dbLinkPruneIfDue(); return false; }
        dbRelRebuildView();
        dbLinkPruneIfDue();
        return true;
    }

    /** 答えを受けて、DB リンクのセル（とヘッダーの印）だけ描き直す（表全体は描き直さない — DBR-AC-4）。待っていた「Remove column」も続ける */
    function dbRelAcceptReply(msg) {
        if (dbRelTakeReply(msg)) {
            dbRelRefreshAll();
            dbRelScheduleHeal();
        }
        dbRelResumeDelete();
    }

    function onDbRelationsResult(msg) {
        if (!msg || !dbRelIsCurrent() || msg.requestId !== dbRel.inflight) return;
        dbRel.inflight = null;
        dbRelAcceptReply(msg);
        if (dbRel.again) { dbRel.again = false; dbRelRequest(); }
    }

    /** つながりのある列（古い形でない DB リンク列）のセル・ヘッダーの印・開いている一覧を描き直す */
    function dbRelRefreshAll() {
        if (!model) return;
        dbRelPaintHeaders();
        var colIds = Object.create(null);
        var any = false;
        (model.columns || []).forEach(function (c) {
            if (isDbLinkColumn(c) && !(RelCore && RelCore.isLegacyColumn(c))) { colIds[c.id] = true; any = true; }
        });
        if (any) refreshDbLinkColumns(colIds, null, true);
    }

    /** ヘッダーの印（読めない・つながりの切れた・古い形の列）: class と title だけ替える（表は描き直さない） */
    function dbRelPaintHeaders() {
        if (!treeEl || VIEW_MODE !== 'database' || !model) return;
        var heads = treeEl.querySelectorAll(':scope > .outliner-col-header[data-col-type="dblink"]');
        for (var i = 0; i < heads.length; i++) {
            var h = heads[i];
            var col = tableColumnById(h.dataset.colId);
            if (!col) continue;
            var st = dbRelColumnInfo(col).state;
            h.classList.toggle('is-dblink-broken', st === 'broken');
            h.classList.toggle('is-dblink-disconnected', st === 'disconnected');
            h.classList.toggle('is-dblink-legacy', st === 'legacy');
            h.classList.toggle('is-dblink-target-missing', st === 'target-missing');
            var note = st === 'broken' ? (i18n.outlinerDbRelUnreadableTitle || 'The DB link file (outline.relations) cannot be read.')
                : st === 'disconnected' ? (i18n.outlinerDbRelDisconnected || 'Not linked (a copied or moved column).')
                : st === 'target-missing' ? (i18n.outlinerDbRelTargetMissing || 'The linked outline is not in this note.')
                : st === 'legacy' ? dbRelLegacyNote(col.id)
                : '';
            var label = h.querySelector('.outliner-col-header-label');
            if (label) { if (note) label.title = note; else label.removeAttribute('title'); }
        }
    }

    /** 付け外しが触るつながりの id */
    function dbRelOpsRelIds(ops) {
        var out = Object.create(null);
        for (var i = 0; i < ops.length; i++) { if (ops[i] && ops[i].rel) out[ops[i].rel] = true; }
        return out;
    }

    /** relIds（{ relId: true }）のつながりの列のセルだけ描き直す */
    function dbRelRefreshRelations(relIds) {
        if (!model) return;
        var colIds = Object.create(null);
        var any = false;
        (model.columns || []).forEach(function (c) {
            if (isDbLinkColumn(c) && typeof c.relation === 'string' && relIds[c.relation]) { colIds[c.id] = true; any = true; }
        });
        if (any) refreshDbLinkColumns(colIds, null, true);
    }

    /**
     * 組の付け外しを host へ（書くのは outline.relations だけ — D1）。ops = [{ op: 'add' | 'remove', rel, a, b }]。送ってすぐ画面に出す
     * （pending）。opts.undo === false = undo / redo の中（積まない）。opts.joinUndo = 呼ぶ側の操作と同じ 1 回の undo（snapshot は呼ぶ側が
     * 取った — 貼り付けのつながりの付け替え）。送れない（読めない・まだ読んでいない）ときは何もしないで false
     */
    function dbRelEdit(ops, opts) {
        if (!ops || !ops.length || !dbRelHostOk() || !dbRelIsCurrent() || dbRel.status !== 'ok') return false;
        if (!(opts && opts.undo === false)) {
            if (!(opts && opts.joinUndo)) saveSnapshot();
            dbRelSeq++;
            dbRelJournal[dbRelSeq] = ops.slice();
        }
        var requestId = 'dbre-' + (++dbRelReqSeq);
        dbRel.pending.push({ requestId: requestId, ops: ops.slice() });
        dbRelRebuildView();
        dbRelRefreshRelations(dbRelOpsRelIds(ops));
        host.dbRelations('outlinerDbRelationEdit', { requestId: requestId, selfPath: currentOutFileKey || null, ops: ops });
        return true;
    }

    /** host が理由を知らせる書けなかった理由（outline-relations-host の relationFailureNeedsNotice と同じ — 二重に知らせない） */
    var DBREL_HOST_NOTICE = { broken: true, io: true, conflict: true, invalid: true, 'too-large': true };

    function onDbRelationEditResult(msg) {
        if (!msg || !dbRelIsCurrent()) return;
        var at = -1;
        for (var i = 0; i < dbRel.pending.length; i++) { if (dbRel.pending[i].requestId === msg.requestId) { at = i; break; } }
        if (at < 0) return;   // 前のファイルの頼み（切り替えで捨てた）
        var sent = dbRel.pending.splice(at, 1)[0];
        if (msg.ok && msg.delta) {
            // 差分だけの返事（host が書いた中身 = 読んだ中身 baseStamp + この付け外しだけ）: 覚えた答えが同じ中身なら、送った付け外しを同じ
            // 正典で重ねて stamp を進める（組を全部送らせない — 1 回の付け外しの重さがつながりの大きさに比例しない）。違えば頼み直す
            if (msg.selfPath === (currentOutFileKey || null) && dbRel.status === 'ok' && typeof msg.baseStamp === 'string'
                && msg.baseStamp === dbRel.stamp && !msg.rejected && RelCore) {
                RelCore.applyOps({ relations: dbRel.relations }, sent.ops);
                if (typeof msg.stamp === 'string' && msg.stamp) dbRel.stamp = msg.stamp;
                dbRelRebuildView();
                dbRelRefreshRelations(dbRelOpsRelIds(sent.ops));
            } else {
                dbRelRebuildView();
                dbRelRefreshAll();
                dbRelRequest();
            }
        } else {
            // 書けた → 答え（書いた後の中身）に替える。書けなかった → 送った付け外しを外す（host が理由を知らせる）
            if (!dbRelTakeReply(msg)) dbRelRebuildView();
            dbRelRefreshAll();
            if (msg.ok === false && sent) dbRelRefreshRelations(dbRelOpsRelIds(sent.ops));
        }
        // 書けなかった・外された（ほかの画面がつながりを消した直後の付け外し等 — rejected）: 黙って chip を消さずに知らせる
        // （中間のファイルが読めない・書けない等は host が知らせる）
        if ((msg.ok === false && !DBREL_HOST_NOTICE[msg.error]) || (msg.ok !== false && msg.rejected)) {
            dbRelNotify(i18n.outlinerDbRelSaveFailed || 'Could not save the DB link. The change was undone.');
        }
        dbRelScheduleHeal();
    }

    /** セルの相手を ids にする（その順に — 貼り付け・Delete）。足す・外す組を送る（並びだけが違うときは、残す組を外して ids の順に足し直す —
     *  セルの chip の順 = 組の順）。外す組は後ろの chip から積む（undo は正典 invertOps が列を逆にたどる = 外した順の逆に足し直す —
     *  元の chip の並びに戻る）。opts.keepHidden = 画面に出ていない組（相手のノードが見つからない — D5）は外さない・足さない（貼り付け —
     *  見えないものを黙って外さない。Delete・切り取りは全部外す — 空にしたセルに後から戻ってこない）。変わらなければ false */
    function dbRelSetCellIds(node, col, ids, opts) {
        var info = dbRelColumnInfo(col);
        if (info.state !== 'connected' || !node) return false;
        var all = dbLinkIdsOf(node.id, col.id);
        var hidden = Object.create(null);
        var h;
        if (opts && opts.keepHidden) {
            for (h = 0; h < all.length; h++) { if (dbLinkLabelFor(col, all[h]).missing) hidden[all[h]] = true; }
        }
        var cur = all.filter(function (id) { return !hidden[id]; });
        var want = [];
        var wantSet = Object.create(null);
        var i;
        for (i = 0; i < ids.length; i++) {
            if (typeof ids[i] === 'string' && ids[i] && !wantSet[ids[i]] && !hidden[ids[i]]) { wantSet[ids[i]] = true; want.push(ids[i]); }
        }
        var kept = cur.filter(function (id) { return wantSet[id]; });
        var keptSet = Object.create(null);
        kept.forEach(function (id) { keptSet[id] = true; });
        // 残す組の並びが ids の並びのとおりか（足す組は後ろに付くので、ids の先頭から残す組が同じ順で並んでいればよい）
        var inOrder = true;
        var wantKept = want.filter(function (id) { return keptSet[id]; });
        for (i = 0; i < wantKept.length; i++) { if (wantKept[i] !== kept[i]) { inOrder = false; break; } }
        if (inOrder) {
            var firstNew = -1;
            for (i = 0; i < want.length; i++) { if (!keptSet[want[i]]) { firstNew = i; break; } }
            if (firstNew >= 0) { for (i = firstNew; i < want.length; i++) { if (keptSet[want[i]]) { inOrder = false; break; } } }
        }
        var ops = [];
        var pr;
        for (i = cur.length - 1; i >= 0; i--) {
            if (wantSet[cur[i]] && inOrder) continue;
            pr = RelCore.pairFromCell(info.side, node.id, cur[i]);
            ops.push({ op: 'remove', rel: info.relId, a: pr.a, b: pr.b });
        }
        for (i = 0; i < want.length; i++) {
            if (inOrder && keptSet[want[i]]) continue;
            pr = RelCore.pairFromCell(info.side, node.id, want[i]);
            ops.push({ op: 'add', rel: info.relId, a: pr.a, b: pr.b });
        }
        return dbRelEdit(ops);
    }

    /** undo / redo の snapshot（model + つながりの通し番号）。通し番号は末尾に付く（dbRelSeqOfSnapshot が末尾だけを読む） */
    function snapshotString() {
        var d = model.serialize();
        if (dbRelSeq) d.__dbrSeq = dbRelSeq;
        return JSON.stringify(d);
    }
    function dbRelSeqOfSnapshot(s) {
        var m = /"__dbrSeq":(\d+)\}$/.exec(String(s || ''));
        return m ? parseInt(m[1], 10) : 0;
    }

    /** undo / redo で通し番号が seq に戻った・進んだ: その間の付け外しを逆に・もう一度送る（積まない）。送れなかった（中間のファイルが
     *  読めない・まだ読んでいない）ときは通し番号を動かさない（組は変わっていない — 次の undo / redo・読めるようになってから、まとめて送る） */
    function dbRelMoveTo(seq) {
        if (!RelCore || seq === dbRelSeq) return;
        var ops = [];
        var s;
        if (seq < dbRelSeq) {
            for (s = dbRelSeq; s > seq; s--) { if (dbRelJournal[s]) ops = ops.concat(RelCore.invertOps(dbRelJournal[s])); }
        } else {
            for (s = dbRelSeq + 1; s <= seq; s++) { if (dbRelJournal[s]) ops = ops.concat(dbRelJournal[s]); }
        }
        if (ops.length && !dbRelEdit(ops, { undo: false })) return;
        dbRelSeq = seq;
    }

    /** undo / redo で model を snapshot に戻したあと: undo の外で足した列は残し、外で消した列は戻さない（prevCols = 戻す前の列。
     *  target = 戻した model — 省略 = 今の model） */
    function dbRelKeepColumnsAcrossRestore(prevCols, target) {
        var m = target || model;
        if (!m) return;
        var cols = Array.isArray(m.columns) ? m.columns.slice() : [];
        var changed = false;
        var kept = cols.filter(function (c) { return !(c && dbRelRemovedCols[c.id]); });
        if (kept.length !== cols.length) { cols = kept; changed = true; }
        var list = Array.isArray(prevCols) ? prevCols : [];
        for (var i = 0; i < list.length; i++) {
            var pc = list[i];
            if (!pc || !dbRelAddedCols[pc.id]) continue;
            var has = false;
            for (var j = 0; j < cols.length; j++) { if (cols[j] && cols[j].id === pc.id) { has = true; break; } }
            if (has) continue;
            cols.splice(Math.min(i, cols.length), 0, JSON.parse(JSON.stringify(pc)));
            changed = true;
        }
        if (changed) { m.columns = cols; dbRel.index = Object.create(null); }
    }

    /**
     * undo / redo で戻す先の model（snapshot に戻し、undo の外の列を当て直したもの）。当て直すと今と同じになる snapshot（違いが undo の外の
     * 列 — DB リンク列を作った・消した・足し直した・渡された — だけで、つながりの通し番号も同じ）は飛ばして次へ（1 回の Cmd+Z が何もしない
     * ことにならない）。stack = undoStack / redoStack（focus・種類の stack も一緒に pop する）。{ snapshot, model, focus, type }
     */
    function dbRelRestoreTarget(first, stack, focusStack, typeStack, currentSnapshot, prevCols) {
        var cur = { snapshot: first.snapshot, focus: first.focus, type: first.type, model: null };
        for (;;) {
            var m = modelFromSnapshotKeepingView(cur.snapshot);
            dbRelKeepColumnsAcrossRestore(prevCols, m);
            cur.model = m;
            if (stack.length === 0 || dbRelSeqOfSnapshot(cur.snapshot) !== dbRelSeq) return cur;
            var d = m.serialize();
            if (dbRelSeq) d.__dbrSeq = dbRelSeq;
            if (JSON.stringify(d) !== currentSnapshot) return cur;
            cur = { snapshot: stack.pop(), focus: focusStack.pop(), type: typeStack.pop(), model: null };
        }
    }

    function dbRelHasColumn(id) {
        var cols = (model && model.columns) || [];
        for (var i = 0; i < cols.length; i++) { if (cols[i] && cols[i].id === id) return true; }
        return false;
    }

    /** undo の外で列を足す（作った列・足し直した列・ほかの画面から渡された列）。表を描き直して保存する */
    function dbRelAddColumns(cols, atIndex) {
        if (!model) return false;
        var list = (cols || []).filter(function (c) { return c && typeof c.id === 'string' && c.id && !dbRelHasColumn(c.id); });
        if (!list.length) return false;
        ensureColumnsForTable();
        model.columns = model.columns.slice();
        var at = (typeof atIndex === 'number' && atIndex >= 0 && atIndex <= model.columns.length) ? atIndex : model.columns.length;
        for (var i = 0; i < list.length; i++) {
            model.columns.splice(at + i, 0, JSON.parse(JSON.stringify(list[i])));
            dbRelAddedCols[list[i].id] = true;
            delete dbRelRemovedCols[list[i].id];
        }
        ensureColumnsForTable();
        dbRel.index = Object.create(null);
        if (VIEW_MODE === 'database') renderTableMode();
        scheduleSyncToHost();
        return true;
    }

    /** undo の外で列を消す（つながりごと消した列・ほかの画面から消された列）。entries = [{ id, relation, side? }] — 消すのはその id の
     *  DB リンク列で、つながり（と side）が合うものだけ（同じ id のほかの種類の列・別のつながりの列は残す — 前の版で種類を替えた列の値を消さない） */
    function dbRelRemoveColumns(entries) {
        if (!model || !entries || !entries.length) return false;
        var want = Object.create(null);
        entries.forEach(function (e) {
            if (e && typeof e.id === 'string' && e.id && typeof e.relation === 'string' && e.relation) want[e.id] = e;
        });
        var rm = Object.create(null);
        (model.columns || []).forEach(function (c) {
            var w = c ? want[c.id] : null;
            if (w && c.type === 'dblink' && c.relation === w.relation && (!w.side || c.side === w.side)) rm[c.id] = true;
        });
        var before = (model.columns || []).length;
        model.columns = (model.columns || []).filter(function (c) { return !(c && rm[c.id]); });
        for (var id in rm) { dbRelRemovedCols[id] = true; delete dbRelAddedCols[id]; }
        if (model.columns.length === before) return false;
        for (var nid in model.nodes) {
            var cv = model.nodes[nid] && model.nodes[nid].columnValues;
            if (cv) { for (var cid in rm) { if (Object.prototype.hasOwnProperty.call(cv, cid)) delete cv[cid]; } }
        }
        if (activeDropdownEl && activeDropdownReturnFocusEl && rm[activeDropdownReturnFocusEl.dataset.colId]) closeMultiselectDropdown({ refocus: false });
        dbRel.index = Object.create(null);
        if (VIEW_MODE === 'database') renderTableMode();
        scheduleSyncToHost();
        return true;
    }

    /** つながりにあるのに、この .out に列の無い側（足し直す列 — 外で消えた・保存しないで閉じた等）。名前は相手側の列の名前（D3） */
    function dbRelMissingColumns() {
        var out = [];
        if (!model || !RelCore || !dbRelIsCurrent() || dbRel.status !== 'ok' || !dbRel.view || !dbRel.outId) return out;
        var have = Object.create(null);
        (model.columns || []).forEach(function (c) { if (c && c.id) have[c.id] = true; });
        for (var id in dbRel.view) {
            var r = dbRel.view[id];
            for (var k = 0; k < 2; k++) {
                var s = k === 0 ? 'a' : 'b';
                var side = r[s];
                if (!side || side.outId !== dbRel.outId || have[side.columnId]) continue;
                var other = r[RelCore.otherSide(s)] || {};
                out.push({ id: side.columnId, type: 'dblink', name: other.name || other.title || side.name || (i18n.outlinerDbLinkTarget || 'Linked outline'), width: DEFAULT_OTHER_COL_WIDTH, relation: id, side: s });
                have[side.columnId] = true;
            }
        }
        return out;
    }

    function dbRelScheduleHeal() {
        if (dbRelHealTimer || !dbRelMissingColumns().length) return;
        var key = currentOutFileKey || null;
        dbRelHealTimer = setTimeout(function () {
            dbRelHealTimer = null;
            if ((currentOutFileKey || null) !== key) return;
            dbRelAddColumns(dbRelMissingColumns());
        }, DBREL_HEAL_DELAY_MS);
    }

    /** ほかの画面がこの .out の列を足した・消した（outlinerDbRelationColumns — 保存していない編集を残すため host は .out を書かずにここへ） */
    function onDbRelationColumns(msg) {
        if (!msg || !model || msg.outPath !== (currentOutFileKey || null)) return;
        // 消す列は { id, relation, side }（そのつながりの DB リンク列だけ — dbRelRemoveColumns が確かめる）
        var rm = (Array.isArray(msg.remove) ? msg.remove : []).filter(function (e) { return e && typeof e.id === 'string' && e.id; });
        var add = (Array.isArray(msg.add) ? msg.add : []).filter(function (c) { return c && typeof c.id === 'string' && c.id && c.type === 'dblink'; });
        if (rm.length) dbRelRemoveColumns(rm);
        if (add.length) dbRelAddColumns(add);
    }

    /** 列を作る（「列を追加」の DB リンク — D3）: host がつながりと相手の逆向きの列を書き、答えでこの .out に列を足す（自分自身なら 2 本） */
    function dbRelCreateColumn(target, name, insertAtIndex, onDone) {
        if (!dbRelHostOk() || !currentOutFileKey) { if (onDone) onDone({ ok: false, error: 'unavailable' }); return; }
        var rnd = function (p) { return p + Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4); };
        var req = {
            requestId: 'dbrc-' + (++dbRelReqSeq), relId: rnd('rel_'), columnId: rnd('col_'), reverseColumnId: rnd('col_'),
            name: name, insertAtIndex: insertAtIndex, key: currentOutFileKey, onDone: onDone
        };
        dbRelCreateReq = req;
        host.dbRelations('outlinerDbRelationCreate', {
            requestId: req.requestId, selfPath: req.key, relId: req.relId, columnId: req.columnId,
            reverseColumnId: req.reverseColumnId, targetUrl: target.url, name: name
        });
    }

    function onDbRelationCreateResult(msg) {
        var req = dbRelCreateReq;
        if (!req || !msg || msg.requestId !== req.requestId) return;
        dbRelCreateReq = null;
        var same = msg.selfPath === (currentOutFileKey || null) && req.key === msg.selfPath;
        if (msg.ok && same) {
            dbRelTakeReply(msg);
            var cols = [{ id: req.columnId, type: 'dblink', name: req.name, width: DEFAULT_OTHER_COL_WIDTH, relation: req.relId, side: 'a' }];
            if (msg.self) cols.push({ id: req.reverseColumnId, type: 'dblink', name: req.name, width: DEFAULT_OTHER_COL_WIDTH, relation: req.relId, side: 'b' });
            dbRelAddColumns(cols, req.insertAtIndex);
        } else if (same && msg.status) {
            dbRelAcceptReply(msg);
        }
        if (req.onDone) req.onDone(msg);
    }

    /**
     * 列のメニューの「Remove column」（DB リンク列）: つながりのある列・相手の .out が無い列 = 確かめたうえでつながりごと（D4）/ つながりを
     * 指す列で中間のファイルが読めない = 消さずに知らせる（この .out の列だけ消すと、つながりと相手の列が残り、読めるようになると足し直す）/
     * まだ読んでいない = 答えを待ってからもう一度 / つながりの切れた列・古い形の列 = ほかの列と同じ（この .out だけ・Cmd+Z で戻る）
     */
    var dbRelDeleteWanted = null;   // { key, colId }（つながりの答えを待ってから消す列）
    function dbRelRemoveColumnFromMenu(col) {
        if (!isDbLinkColumn(col)) { removeTableColumn(col.id); return; }
        var info = dbRelColumnInfo(col);
        if (dbRelCanDeleteRelation(info) && dbRelHostOk()) { openDbRelDeleteDialog(col); return; }
        if (isRelationColumn(col) && info.state === 'broken') {
            dbRelNotify(i18n.outlinerDbRelCannotDelete || 'This DB link column cannot be deleted while the DB link file (outline.relations) cannot be read.');
            return;
        }
        if (isRelationColumn(col) && info.state === 'pending' && dbRelHostOk()) {
            dbRelDeleteWanted = { key: currentOutFileKey || null, colId: col.id };
            dbRelRequest();
            return;
        }
        removeTableColumn(col.id);
    }
    /** つながりの答えが来た: 待っていた「Remove column」を続ける */
    function dbRelResumeDelete() {
        var w = dbRelDeleteWanted;
        if (!w) return;
        if (w.key !== (currentOutFileKey || null) || VIEW_MODE !== 'database') { dbRelDeleteWanted = null; return; }
        var col = tableColumnById(w.colId);
        if (!col) { dbRelDeleteWanted = null; return; }
        if (dbRelColumnInfo(col).state === 'pending') return;   // まだ（次の答えで）
        dbRelDeleteWanted = null;
        dbRelRemoveColumnFromMenu(col);
    }

    /** つながりのある列を消す（確かめたあと — D4）: host がつながりごと（組の全部・相手の列も）消し、答えでこの .out の列を消す */
    function dbRelDeleteColumn(col) {
        var info = dbRelColumnInfo(col);
        if (!dbRelCanDeleteRelation(info) || !dbRelHostOk()) { dbRelRemoveColumnFromMenu(col); return; }
        var req = { requestId: 'dbrd-' + (++dbRelReqSeq), relId: info.relId, key: currentOutFileKey || null };
        dbRelDeleteReq = req;
        host.dbRelations('outlinerDbRelationDelete', { requestId: req.requestId, selfPath: req.key, relId: req.relId });
    }

    function onDbRelationDeleteResult(msg) {
        var req = dbRelDeleteReq;
        if (!req || !msg || msg.requestId !== req.requestId) return;
        dbRelDeleteReq = null;
        if (msg.selfPath !== (currentOutFileKey || null)) return;
        if (!msg.ok) { if (msg.status) dbRelAcceptReply(msg); return; }
        dbRelTakeReply(msg);
        // 消すのはそのつながりの列だけ（同じ id のほかの種類の列は残す）
        var rm = (Array.isArray(msg.removedColumnIds) ? msg.removedColumnIds : []).map(function (id) { return { id: id, relation: req.relId }; });
        if (!dbRelRemoveColumns(rm)) dbRelRefreshAll();
    }

    /** 古い形のまま移せなかった列のヘッダーの説明（移す頼みの答えの理由ごと。答えの前は出さない） */
    function dbRelLegacyNote(colId) {
        var reason = dbRelMigrateSkipped[colId];
        if (!reason) return '';
        if (reason === 'target-not-in-note') return i18n.outlinerDbRelLegacy || 'Older DB link column. It could not be converted because the linked outline is not in this note.';
        if (reason === 'target-not-found' || reason === 'target-unreadable') return i18n.outlinerDbRelLegacyMissing || 'Older DB link column. It could not be converted because the linked outline was not found or cannot be read.';
        return i18n.outlinerDbRelLegacyFailed || 'Older DB link column. It could not be converted this time; it is tried again when the outline is opened.';
    }

    /** D7: 古い形の列（rc.14〜17 — target とセルの id）があれば移す頼みを出す（ファイルを開くたびに 1 回） */
    function dbRelMaybeMigrate() {
        if (!model || !RelCore || !dbRelHostOk()) return;
        var key = currentOutFileKey || null;
        if (!key || dbRelMigrateAsked[key]) return;
        var legacy = (model.columns || []).filter(function (c) { return RelCore.isLegacyColumn(c); });
        if (!legacy.length) return;
        dbRelMigrateAsked[key] = true;
        var cols = legacy.map(function (c) {
            var cells = {};
            for (var nid in model.nodes) {
                var n = model.nodes[nid];
                var v = (n && n.columnValues) ? n.columnValues[c.id] : undefined;
                if (Array.isArray(v) && v.length) cells[nid] = v.filter(function (x) { return typeof x === 'string'; });
            }
            return { id: c.id, target: c.target, name: c.name || '', width: c.width, cells: cells };
        });
        host.dbRelations('outlinerDbRelationMigrate', { requestId: 'dbrm-' + (++dbRelReqSeq), selfPath: key, columns: cols });
    }

    /** 移した列を新しい形にする（列は同じ id で side 'a'・セルの id を外す・自分自身が相手なら逆向きの列を隠して足す）。undo の外 */
    function onDbRelationMigrateResult(msg) {
        if (!msg || !model || msg.selfPath !== (currentOutFileKey || null)) return;
        var changed = false;
        (Array.isArray(msg.results) ? msg.results : []).forEach(function (r) {
            // 移せなかった列: 理由を覚える（ヘッダーの説明 — 答えが来てから・理由に合った文で）
            if (r && typeof r.id === 'string' && typeof r.skipped === 'string' && r.skipped) { dbRelMigrateSkipped[r.id] = r.skipped; return; }
            if (!r || typeof r.id !== 'string' || typeof r.relId !== 'string' || !r.relId) return;
            var cols = model.columns || [];
            var idx = -1;
            for (var i = 0; i < cols.length; i++) { if (cols[i] && cols[i].id === r.id) { idx = i; break; } }
            if (idx < 0 || !RelCore.isLegacyColumn(cols[idx])) return;
            var col = cols[idx];
            delete col.target;
            col.relation = r.relId;
            col.side = 'a';
            for (var nid in model.nodes) {
                var cv = model.nodes[nid] && model.nodes[nid].columnValues;
                if (cv && Object.prototype.hasOwnProperty.call(cv, r.id)) delete cv[r.id];
            }
            if (r.reverseColumn && typeof r.reverseColumn.id === 'string' && !dbRelHasColumn(r.reverseColumn.id)) {
                cols.splice(idx + 1, 0, JSON.parse(JSON.stringify(r.reverseColumn)));
                dbRelAddedCols[r.reverseColumn.id] = true;
            }
            changed = true;
        });
        dbRelTakeReply(msg);
        if (!changed) { dbRelRefreshAll(); return; }
        // 移す前の形の snapshot へ戻さない（移すのは開いたときの 1 回 — D7）
        saveBaseline();
        dbRel.index = Object.create(null);
        if (VIEW_MODE === 'database') renderTableMode();
        scheduleSyncToHost();
    }

    /** model を読み直したとき（開いた・ファイルを替えた・外からの変更）: つながりを頼み直し、古い形の列を移す */
    function dbRelOnModelLoaded(newFile) {
        if (newFile) {
            // 開くたびに古い形の列を移す（前に開いたときに移した中身を保存せずに閉じた・ほかの画面が古い中身を書き戻した — D7）
            if (currentOutFileKey) delete dbRelMigrateAsked[currentOutFileKey];
            clearTimeout(dbRelHealTimer);
            dbRelHealTimer = null;
            dbLinkCancelPendingJump();
            dbRelMigrateSkipped = Object.create(null);
            dbRelDeleteWanted = null;
            dbRel = dbRelEmptyState(null);
            dbRelAddedCols = Object.create(null);
            dbRelRemovedCols = Object.create(null);
            dbRelJournal = Object.create(null);
            dbRelCreateReq = null;
            dbRelDeleteReq = null;
        } else {
            dbRel.index = Object.create(null);   // 列が変わったかもしれない
        }
        dbRelRequest();
        dbRelMaybeMigrate();
    }

    /** D8: 選んだセルの chip（相手のノード）→ 相手の行へ。自分自身が相手ならこの画面で（Notes の Cmd+クリックは新しいタブ）。
     *  ほかの .out は node の In-App リンク（host が開いて飛ぶ — newTab = Cmd/Ctrl+クリックは新しいタブ） */
    function dbLinkJump(col, nodeId, newTab) {
        var url = dbLinkTargetOf(col);
        if (!url || !nodeId) return;
        var selfTarget = dbLinkIsSelfTarget(url);
        if (selfTarget && (!newTab || !isNotesMode())) {
            if (model && model.getNode(nodeId)) jumpToAndHighlightNode(nodeId);
            return;
        }
        var L = window.InAppLinkUtils;
        var p = null;
        try { p = (L && L.parseFractalLink) ? L.parseFractalLink(url) : null; } catch (er) { p = null; }
        if (!p || !p.outFileId || typeof L.buildNodeLink !== 'function') return;
        var href = L.buildNodeLink(p.noteFolderName, p.outFileId, nodeId);
        if (host && typeof host.openDbLink === 'function') { host.openDbLink(href, !!newTab, currentOutFileKey || null); }
        else if (host && typeof host.openLink === 'function') { host.openLink(href); }
    }

    /** mousedown が、選んだ DB リンクのセル（選択モードの枠のあるセル）の chip（相手の文字が出ているもの）の上か → { col, id } / null */
    function dbLinkChipJumpTarget(e) {
        if (!e || e.button !== 0 || e.shiftKey || e.altKey || VIEW_MODE !== 'database' || !tableSel) return null;
        var t = e.target;
        if (!t || t.nodeType !== 1 || !t.closest || t.closest('.outliner-dblink-chip-remove')) return null;
        var chip = t.closest('.outliner-dblink-chip');
        if (!chip || chip.classList.contains('is-loading') || chip.classList.contains('is-missing') || chip.classList.contains('is-error')) return null;
        var cellEl = tableCellOf(chip);
        if (!cellEl || tableCellKind(cellEl) !== 'dblink' || isTableCellEditing(cellEl)) return null;
        var key = tableCellKey(cellEl);
        if (!key || tableSel.nodeId !== key.nodeId || tableSel.colId !== key.colId) return null;
        var col = tableColumnById(key.colId);
        var id = chip.dataset.dblinkId;
        return (col && id) ? { col: col, id: id } : null;
    }

    /** ノードの文字 → 表示の文字（マーカーを外し、改行・続く空白は 1 つの空白）。空なら「（空のノード）」 */
    function dbLinkLabelOf(rawText) {
        var s = stripInlineMarkers(String(rawText || '')).replace(/\s+/g, ' ').trim();
        return s || (i18n.outlinerDbLinkEmptyNode || '(empty node)');
    }

    /** 相手を頼む（次の tick にまとめて 1 回）。force = 覚えていても頼み直す（覚えた stamp を渡す — 同じなら一覧は来ない） */
    function dbLinkRequest(url, force) {
        if (!url) return;
        var e = dbLinkCache[url];
        if (!e) {
            e = dbLinkCache[url] = {
                state: 'pending', reason: null, self: false, stamp: null, title: '', byId: null, list: null, items: null, truncated: false,
                forKey: null, appliedSeq: 0, inflight: 0, stale: false, retries: 0, retryTimer: null
            };
        } else if (!force && !e.stale) {
            return;
        }
        if (e.inflight && !force) return;
        e.stale = false;
        if (e.retryTimer) { clearTimeout(e.retryTimer); e.retryTimer = null; }
        if (!dbLinkQueue) {
            dbLinkQueue = Object.create(null);
            setTimeout(flushDbLinkQueue, 0);
        }
        dbLinkQueue[url] = true;
    }

    function flushDbLinkQueue() {
        var q = dbLinkQueue;
        dbLinkQueue = null;
        var urls = q ? Object.keys(q) : [];
        if (urls.length === 0) return;
        var seq = ++dbLinkSeq;
        var requestId = 'dbl-' + seq;
        var known = Object.create(null);
        for (var i = 0; i < urls.length; i++) {
            var e = dbLinkCache[urls[i]];
            if (!e) continue;
            e.inflight = seq;
            if (e.stamp && !e.self) known[urls[i]] = e.stamp;
        }
        var req = { seq: seq, urls: urls, forKey: currentOutFileKey || null, timer: null, timedOut: false };
        if (!host || typeof host.resolveDbLinkTargets !== 'function') {
            // この host では引けない（ハーネス等）: 「読み込めませんでした」— id は残す
            applyDbLinkResults(req, urls.map(function (u) { return { url: u, missing: true, reason: 'no-host' }; }));
            return;
        }
        dbLinkInflight[requestId] = req;
        req.timer = setTimeout(function () { onDbLinkTimeout(requestId); }, DBLINK_REQUEST_TIMEOUT_MS);
        try {
            host.resolveDbLinkTargets(requestId, urls, known, currentOutFileKey || null);
        } catch (err) {
            console.error('[Outliner] resolveDbLinkTargets failed:', err);
            onDbLinkTimeout(requestId);
        }
    }

    /** host の答え（outlinerDbLinkResolved）。時間切れのあとに届いた答えも受ける（後から頼んだ答えがもう入っている相手は
     *  applyDbLinkResults が捨てる — appliedSeq）。知らない頼み（古い webview の頼み等）は捨てる */
    function onDbLinkResolved(msg) {
        var req = msg && msg.requestId ? dbLinkInflight[msg.requestId] : null;
        if (!req) return;
        clearTimeout(req.timer);
        delete dbLinkInflight[msg.requestId];
        applyDbLinkResults(req, Array.isArray(msg.results) ? msg.results : []);
    }

    /** 「見つかりません」（D2 — 相手・ノードが無い・壊れて読めない）でなく「読み込めませんでした」にする理由（大きすぎる・host が
     *  答えない・この画面では引けない）。覚えた一覧があればそれを使い続ける */
    var DBLINK_ERROR_REASONS = { 'too-large': true, 'timeout': true, 'no-host': true };

    /** 答えの形に入れ直す（一覧・覚えた候補を捨てる）。見つかった・見つからないと決まったら頼み直しの回数も戻す */
    function dbLinkSetEntry(e, state, reason) {
        e.state = state;
        e.reason = reason || null;
        e.self = false; e.stamp = null; e.byId = null; e.list = null; e.items = null; e.truncated = false;
        if (state !== 'error') {
            e.retries = 0;
            if (e.retryTimer) { clearTimeout(e.retryTimer); e.retryTimer = null; }
        }
    }

    /** 答えが来なかった相手を頼み直す（時間切れ = DBLINK_RETRY_MS から倍々で間を空ける / host が上限で切った = 次の tick。
     *  どちらも DBLINK_RETRY_MAX 回まで — ほかは次のきっかけ） */
    function dbLinkScheduleRetry(url, e, timedOut) {
        if (e.retryTimer || e.retries >= DBLINK_RETRY_MAX) return;
        var wait = timedOut ? DBLINK_RETRY_MS * Math.pow(2, e.retries) : 0;
        e.retries++;
        e.retryTimer = setTimeout(function () {
            e.retryTimer = null;
            if (dbLinkCache[url] === e && !e.inflight) dbLinkRequest(url, true);
        }, wait);
    }

    function applyDbLinkResults(req, results) {
        var changed = Object.create(null);
        var answered = Object.create(null);
        for (var i = 0; i < results.length; i++) {
            var r = results[i];
            if (!r || typeof r.url !== 'string') continue;
            var e = dbLinkCache[r.url];
            if (!e || req.seq < e.appliedSeq) continue;   // 後から頼んだ答えがもう入っている
            answered[r.url] = true;
            e.appliedSeq = req.seq;
            if (e.inflight === req.seq) e.inflight = 0;
            e.forKey = req.forKey;
            var reason = (r.missing && typeof r.reason === 'string') ? r.reason : null;
            // つながりの相手の .out が無くなった（host の答えは「ある」— 別の note へ移した・ゴミ箱）: つながりを頼み直して「相手が無い」列に
            if (reason === 'not-found' && dbRelSideExistsOf(r.url) === true) dbRelForceRefresh();
            if (r.self) {
                dbLinkSetEntry(e, 'ok', null);
                e.self = true;
                dbLinkSelfDiff();   // 画面の model の文字の控え（保存の送信のたびに、変わった id のセルだけ描き直す）
            } else if (r.missing && DBLINK_ERROR_REASONS[reason] && e.state === 'ok' && !e.self && e.byId) {
                e.reason = reason;   // 読み込めないだけ: 覚えた一覧を使い続ける（表示は変えない — 次のきっかけで頼み直す）
                continue;
            } else if (r.missing) {
                dbLinkSetEntry(e, DBLINK_ERROR_REASONS[reason] ? 'error' : 'missing', reason);
            } else if (r.unchanged && e.state === 'ok' && !e.self && e.byId) {
                if (typeof r.title === 'string') e.title = r.title;
                e.reason = null;
                e.retries = 0;
                continue;   // 中身が同じ — 描き直さない
            } else if (Array.isArray(r.nodes)) {
                var byId = Object.create(null);
                var list = [];
                for (var j = 0; j < r.nodes.length; j++) {
                    var n = r.nodes[j];
                    if (!n || typeof n.id !== 'string' || byId[n.id]) continue;
                    var item = { id: n.id, text: typeof n.text === 'string' ? n.text : '', depth: Math.max(0, n.depth | 0) };
                    byId[n.id] = item;
                    list.push(item);
                }
                dbLinkSetEntry(e, 'ok', null);
                e.stamp = typeof r.stamp === 'string' ? r.stamp : null;
                e.title = typeof r.title === 'string' ? r.title : '';
                e.byId = byId; e.list = list; e.truncated = !!r.truncated;
            } else {
                // 覚えていない stamp で「同じ」と言われた（頼み方のずれ）: 覚えたものを捨てて頼み直す（stamp を渡さない = 一覧が来る）
                e.stamp = null; e.stale = true;
                if (e.state !== 'ok') { e.state = 'pending'; }
            }
            changed[r.url] = true;
        }
        // 答えが無かった相手: 時間切れ — 読み込み中なら「読み込めませんでした」（覚えた答えはそのまま）にして、間を空けて頼み直す /
        // host が上限で切った — 次の頼みに回す（まとめる数が減るので答えが来る）
        for (var k = 0; k < req.urls.length; k++) {
            var u = req.urls[k];
            var e2 = dbLinkCache[u];
            if (answered[u] || !e2 || e2.inflight !== req.seq) continue;
            e2.inflight = 0;
            if (req.timedOut && e2.state === 'pending') {
                dbLinkSetEntry(e2, 'error', 'timeout');
                e2.forKey = req.forKey;   // このファイルで頼んだ答え（描き直しのたびに頼み直さない — 頼み直しは間を空けて）
                changed[u] = true;
            }
            dbLinkScheduleRetry(u, e2, req.timedOut);
        }
        refreshDbLinkCells(changed);
    }

    /** 時間切れ: 答えを待つのはやめずに（遅れて来た答えも受ける — DBLINK_LATE_KEEP_MS まで）、読み込み中の相手を「読み込めませんでした」に */
    function onDbLinkTimeout(requestId) {
        var req = dbLinkInflight[requestId];
        if (!req || req.timedOut) return;
        clearTimeout(req.timer);
        req.timer = null;
        req.timedOut = true;
        applyDbLinkResults(req, []);
        setTimeout(function () { if (dbLinkInflight[requestId] === req) delete dbLinkInflight[requestId]; }, DBLINK_LATE_KEEP_MS);
    }

    /** host の知らせ（outlinerDbLinkChanged）: 相手の .out が変わった・できた・消えた — 覚えている相手だけ頼み直す（自分自身は画面の model）。
     *  無かった相手の .out（つながりの片側の exists が false — 別の note へ移した・ゴミ箱・同期の途中）の知らせなら、つながりを全部頼み直す
     *  （戻ったかもしれない — 「相手が無い」列を戻す） */
    function onDbLinkChanged(msg) {
        var urls = (msg && Array.isArray(msg.urls)) ? msg.urls : [];
        for (var i = 0; i < urls.length; i++) {
            var e = dbLinkCache[urls[i]];
            if (e && !(e.self && e.forKey === (currentOutFileKey || null))) { e.retries = 0; dbLinkRequest(urls[i], true); }
            if (dbRelSideExistsOf(urls[i]) === false) dbRelForceRefresh();
        }
    }

    /** つながりの片側（ほかの .out）の url が u の側の exists（host の答え）: true / false / 無い = undefined */
    function dbRelSideExistsOf(u) {
        if (!u || !dbRelIsCurrent() || dbRel.status !== 'ok') return undefined;
        var found;
        for (var id in dbRel.relations) {
            var r = dbRel.relations[id];
            for (var k = 0; k < 2; k++) {
                var sd = r && (k === 0 ? r.a : r.b);
                if (!sd || sd.outId === dbRel.outId || sd.url !== u) continue;
                if (sd.exists === false) return false;
                found = true;
            }
        }
        return found;
    }

    /** つながりを全部頼み直す（覚えた stamp を渡さない — 両側の exists・名前も新しく） */
    function dbRelForceRefresh() {
        if (!dbRelIsCurrent()) return;
        dbRel.forceFull = true;
        dbRelRequest();
    }

    /** ファイルを切り替えた（dbLinkPruneDue）: 捨てるかどうかは、新しいファイルのつながりの答えが来てから（列の相手 = つながりの反対側の
     *  .out は答えで分かる — 前に決めると、つながりのある列の相手が全部 '' に見えて、指している相手の答えまで捨ててしまう） */
    var dbLinkPruneDue = false;
    function dbLinkPruneIfDue() {
        if (!dbLinkPruneDue) return;
        dbLinkPruneDue = false;
        pruneDbLinkCache();
    }

    /** ファイルを切り替えたら、今の model の列が指していない相手の答えを捨てる（相手ごとにノードの一覧を丸ごと持つので溜めない）。
     *  指している相手は dbLinkState が頼み直す（D5 — 覚えた stamp を渡す） */
    function pruneDbLinkCache() {
        var keep = Object.create(null);
        ((model && model.columns) || []).forEach(function (c) { if (isDbLinkColumn(c)) keep[dbLinkTargetOf(c)] = true; });
        for (var url in dbLinkCache) {
            var e = dbLinkCache[url];
            if (keep[url] || e.inflight) continue;
            if (e.retryTimer) clearTimeout(e.retryTimer);
            delete dbLinkCache[url];
        }
        dbLinkSelfSnap = null;
    }

    /** 相手の今の答え（無ければ頼む）。ほかのファイルから頼んだ答えは頼み直す（自分自身かどうかが変わる — その間 self の答えは使わない） */
    function dbLinkState(url) {
        if (!url) return null;
        var e = dbLinkCache[url];
        if (!e) { dbLinkRequest(url); return dbLinkCache[url]; }
        if (e.state !== 'pending' && e.forKey !== (currentOutFileKey || null) && !e.inflight) {
            if (e.self) { e.state = 'pending'; e.self = false; }
            dbLinkRequest(url, true);
        } else if (e.stale && !e.inflight) {
            dbLinkRequest(url, true);
        }
        return e;
    }

    /** 今の .out の In-App リンク（fractal://note/{note}/{outId} — 正典 InAppLinkUtils.buildOutLink）。note の名前は .out のあるフォルダの
     *  名前（Notes では .notes-layout の note の名前と同じときだけ — note の直下の .out でなければ相手の候補にならない）。作れなければ '' */
    function dbLinkOwnUrl() {
        var L = window.InAppLinkUtils;
        var m = /([^\/\\]+)[\/\\]([^\/\\]+)\.out$/i.exec(String(currentOutFileKey || ''));
        if (!L || typeof L.buildOutLink !== 'function' || !m) return '';
        var layout = document.querySelector('.notes-layout');
        var noteName = layout && layout.dataset ? layout.dataset.noteFolderName : '';
        if (noteName && noteName !== m[1]) return '';
        return L.buildOutLink(m[1], m[2]);
    }

    /** 列の相手（url）が今の .out 自身か。今のファイルで頼んだ host の答え（dbLinkCache の self）があればそれ、無ければ（表を
     *  まだ出していない等）今の .out の In-App リンクと同じか */
    function dbLinkIsSelfTarget(url) {
        if (!url) return false;
        var e = dbLinkCache[url];
        if (e && e.state !== 'pending' && e.forKey === (currentOutFileKey || null)) return !!e.self;
        var own = dbLinkOwnUrl();
        return !!own && own === url;
    }

    /** 自分自身が相手のとき: 画面の model のノード（ツリーの順・深さ — host の一覧と同じ並び） */
    function dbLinkSelfList() {
        var out = [];
        var seen = Object.create(null);
        function visit(ids, depth) {
            if (!ids || depth > 200) return;
            for (var i = 0; i < ids.length; i++) {
                var n = model.getNode(ids[i]);
                if (!n || seen[n.id]) continue;
                seen[n.id] = true;
                out.push({ id: n.id, text: n.text || '', depth: depth });
                visit(n.children, depth + 1);
            }
        }
        if (model) visit(model.rootIds, 0);
        return out;
    }

    function dbLinkUnavailableText() { return i18n.outlinerDbLinkUnavailable || 'Could not load'; }
    /** 読み込めない理由（chip の title・一覧の知らせ）。理由の文が無いものは '' */
    function dbLinkReasonText(reason) {
        if (reason === 'too-large') return i18n.outlinerDbLinkTooLarge || 'The linked outline is too large to load';
        if (reason === 'timeout') return i18n.outlinerDbLinkTimeout || 'No response from the extension. Trying again later';
        if (reason === 'truncated') return i18n.outlinerDbLinkTruncated || 'The linked outline has too many nodes to load them all';
        return '';
    }

    /** セルの 1 つの id の表示: { text, missing?, loading?, error?, reason? } */
    function dbLinkLabelFor(col, id) {
        var e = dbLinkState(dbLinkTargetOf(col));
        if (!e || e.state === 'missing') return { text: dbLinkMissingText(), missing: true };
        if (e.state === 'error') return { text: dbLinkUnavailableText(), error: true, reason: e.reason };
        if (e.state === 'pending') return { text: '…', loading: true };
        if (e.self) {
            var n = model ? model.getNode(id) : null;
            return n ? { text: dbLinkLabelOf(n.text) } : { text: dbLinkMissingText(), missing: true };
        }
        var item = e.byId ? e.byId[id] : null;
        if (item) {
            if (item.label === undefined) item.label = dbLinkLabelOf(item.text);   // 答えごとに 1 回（描き直すたびにマーカーを外さない）
            return { text: item.label };
        }
        // 相手のノードが多すぎて host が送っていない所（DBLINK_MAX_NODES より後ろ）にあるかもしれない: 無いとは言わない
        if (e.truncated) return { text: dbLinkUnavailableText(), error: true, reason: 'truncated' };
        return { text: dbLinkMissingText(), missing: true };
    }

    /** 一覧の候補 [{ id, label, depth, path, hay }]（ツリーの順。path = 祖先の名前・hay = 絞り込みの文字 — 一覧が初めて使うときに作る）。
     *  読み込み中 = null / 相手が無い = 'missing' / 読み込めない = 'error'。相手がほかの .out なら答えごとに 1 回だけ作って覚える
     *  （打つたびに相手の全ノードの文字を作り直さない）。自分自身は画面の model から（一覧を開くたびに作る） */
    function dbLinkPickerItems(col) {
        var e = dbLinkState(dbLinkTargetOf(col));
        if (!e || e.state === 'missing') return 'missing';
        if (e.state === 'error') return 'error';
        if (e.state === 'pending') return null;
        if (!e.self && e.items) return e.items;
        var src = e.self ? dbLinkSelfList() : (e.list || []);
        var out = [];
        var stack = [];
        for (var i = 0; i < src.length; i++) {
            var d = Math.max(0, src[i].depth | 0);
            var label;
            if (e.self) { label = dbLinkLabelOf(src[i].text); }
            else { if (src[i].label === undefined) src[i].label = dbLinkLabelOf(src[i].text); label = src[i].label; }
            while (stack.length > d) stack.pop();
            out.push({ id: src[i].id, label: label, depth: d, path: stack.join(' › '), hay: undefined });
            stack.push(label);
        }
        if (!e.self) e.items = out;
        return out;
    }

    /** 貼った文字（外から来た文字）→ 相手の node の id。区切り（改行・「,」・「、」）で割らずに、相手のノードの文字のうち
     *  いちばん長いものから先頭に当てて切り出す（「設計、実装」「Tokyo, Japan」のように区切りを含む文字も合う。当てた文字の後ろは
     *  区切りか終わり）。同じ文字のノードが 2 つ以上あるものは合わせない（どれか分からない — 同じ相手の列のセルの copy は id で写る）。
     *  合わない所は次の区切りまで飛ばす */
    function dbLinkIdsFromText(col, text) {
        var items = dbLinkPickerItems(col);
        if (!items || items === 'missing' || items === 'error') return null;
        var byLabel = Object.create(null);   // 正規化した文字 → id（同じ文字のノードが 2 つ以上 = ''）
        var maxLen = 0;
        for (var i = 0; i < items.length; i++) {
            var k = dbLinkNorm(items[i].label);
            if (!k) continue;
            byLabel[k] = (byLabel[k] === undefined) ? items[i].id : '';
            if (k.length > maxLen) maxLen = k.length;
        }
        var s = dbLinkNorm(String(text || '').slice(0, DBLINK_PASTE_MAX_CHARS)).replace(/\r\n?/g, '\n').replace(/[^\S\n]+/g, ' ');
        function isSep(ch) { return ch === '\n' || ch === ',' || ch === '、'; }
        var out = [];
        var n = s.length;
        var pos = 0;
        while (pos < n) {
            while (pos < n && (isSep(s[pos]) || s[pos] === ' ')) pos++;
            if (pos >= n) break;
            var hitEnd = -1;
            var hit = '';
            var ends = [];
            for (var q = pos; q <= n && q - pos <= maxLen + 1; q++) { if (q === n || isSep(s[q])) ends.push(q); }
            for (var ei = ends.length - 1; ei >= 0; ei--) {
                var cand = s.slice(pos, ends[ei]).replace(/ +$/, '');
                if (cand && byLabel[cand] !== undefined) { hit = byLabel[cand]; hitEnd = ends[ei]; break; }
            }
            if (hitEnd < 0) { while (pos < n && !isSep(s[pos])) pos++; continue; }
            if (hit && out.indexOf(hit) < 0) out.push(hit);
            pos = hitEnd;
        }
        return out;
    }

    /** copy する文字: セルの id のうち、今の相手の文字が引けるもの（読み込み中・見つからない・読み込めないものは入れない） */
    function dbLinkCopyLabels(node, col) {
        var out = [];
        var ids = dbLinkIdsOf(node.id, col.id);
        for (var i = 0; i < ids.length; i++) {
            var lab = dbLinkLabelFor(col, ids[i]);
            if (lab.missing || lab.loading || lab.error) continue;
            out.push(lab.text);
        }
        return out;
    }

    /** DB リンクのセルの copy に持たせる { v, target, ids, text }（ids は見つからないものも — D2）。DB リンクのセルでなければ null */
    function dbLinkClipboardMeta(cellEl) {
        if (tableCellKind(cellEl) !== 'dblink' || !model) return null;
        var key = tableCellKey(cellEl);
        var node = key ? model.getNode(key.nodeId) : null;
        var col = key ? tableColumnById(key.colId) : null;
        if (!node || !isDbLinkColumn(col)) return null;
        return { v: 1, target: dbLinkTargetOf(col), ids: dbLinkIdsOf(node.id, col.id), text: dbLinkCopyLabels(node, col).join(', ') };
    }

    /** 貼り付けの clipboard から DB リンクの copy（{ target, ids, text }）を読む。独自の形（DBLINK_CLIP_MIME）が無ければ、この webview で
     *  最後に copy したもの。どちらも clipboard の文字が copy したときの文字と同じときだけ（違えば、あとで別のものを copy した） */
    function readDbLinkClipboardMeta(cd, text) {
        var m = null;
        var raw = '';
        try { raw = cd ? (cd.getData(DBLINK_CLIP_MIME) || '') : ''; } catch (e) { raw = ''; }
        if (raw) { try { m = JSON.parse(raw); } catch (e2) { m = null; } }
        if (!m) m = dbLinkLastCopy;
        if (!m || typeof m !== 'object' || typeof m.target !== 'string' || !m.target || !Array.isArray(m.ids)) return null;
        if (String(m.text || '') !== String(text || '')) return null;
        var ids = [];
        var seen = Object.create(null);
        for (var i = 0; i < m.ids.length && ids.length < DBLINK_PASTE_MAX_IDS; i++) {
            var id = m.ids[i];
            if (typeof id !== 'string' || !id || seen[id]) continue;
            seen[id] = true;
            ids.push(id);
        }
        return { target: m.target, ids: ids, text: String(m.text || '') };
    }

    /** 答えが変わった相手（changed = { url: true }）の列のセルだけ描き直す（表全体は描き直さない）。onlyIds（{ id: true }）を渡せば
     *  その id を持つセルだけ（自分自身の文字が変わったとき）。開いている一覧・受け口の文字も合わせる（listToo === false なら一覧はそのまま） */
    function refreshDbLinkCells(changed, onlyIds, listToo) {
        if (!treeEl || VIEW_MODE !== 'database' || !model) return;
        var colIds = Object.create(null);
        var any = false;
        (model.columns || []).forEach(function (c) {
            if (isDbLinkColumn(c) && changed[dbLinkTargetOf(c)]) { colIds[c.id] = true; any = true; }
        });
        if (!any) return;
        refreshDbLinkColumns(colIds, onlyIds, listToo);
    }

    /** colIds（{ 列の id: true }）の DB リンクのセルだけ描き直す（中身の変わらないセルは触らない — renderChips の印）。
     *  onlyIds・listToo は refreshDbLinkCells と同じ */
    function refreshDbLinkColumns(colIds, onlyIds, listToo) {
        if (!treeEl || VIEW_MODE !== 'database' || !model) return;
        var cells = treeEl.querySelectorAll(':scope > .outliner-cell-dblink');
        for (var i = 0; i < cells.length; i++) {
            var c = cells[i];
            if (!colIds[c.dataset.colId] || !c._tableCellApi) continue;
            if (onlyIds && !dbLinkCellHasAny(c, onlyIds)) continue;
            c._tableCellApi.refresh();
        }
        if (listToo !== false && activeDropdownCtl && activeDropdownReturnFocusEl && colIds[activeDropdownReturnFocusEl.dataset.colId]) activeDropdownCtl.refresh();
        var sel = tableSel ? currentTableSelCell() : null;
        if (sel && tableSelProxy && document.activeElement === tableSelProxy) syncTableSelProxy(sel);
    }

    /** セルの id のどれかが ids（{ id: true }）にあるか */
    function dbLinkCellHasAny(cellEl, ids) {
        var cur = dbLinkIdsOf(cellEl.dataset.nodeId, cellEl.dataset.colId);
        for (var i = 0; i < cur.length; i++) { if (ids[cur[i]]) return true; }
        return false;
    }

    var dbLinkSelfSnap = null;   // 自分自身の model の文字の控え { forKey, texts: { id: 文字 }, shape: 並びと深さ }

    /** 自分自身の model の文字を控えと比べて控えを取り直す。控えが無い（初めて・ほかのファイル）= { all }。文字も並びも変わらない = null /
     *  { ids: 文字が変わった・消えた id, listChanged: 一覧（並び・深さ・文字）が変わった } */
    function dbLinkSelfDiff() {
        var key = currentOutFileKey || null;
        var list = dbLinkSelfList();
        var texts = Object.create(null);
        var shape = new Array(list.length);
        for (var i = 0; i < list.length; i++) { texts[list[i].id] = list[i].text; shape[i] = list[i].id + ':' + list[i].depth; }
        var shapeStr = shape.join('\n');
        var prev = dbLinkSelfSnap;
        dbLinkSelfSnap = { forKey: key, texts: texts, shape: shapeStr };
        if (!prev || prev.forKey !== key) return { all: true };
        var ids = Object.create(null);
        var anyText = false;
        for (var id in texts) { if (prev.texts[id] !== texts[id]) { ids[id] = true; anyText = true; } }
        for (var id2 in prev.texts) { if (texts[id2] === undefined) { ids[id2] = true; anyText = true; } }
        var listChanged = anyText || prev.shape !== shapeStr;
        if (!listChanged) return null;
        return { ids: ids, listChanged: listChanged };
    }

    /** 自分自身が相手の列: 画面の model の文字が変わったら（保存の送信のたび）、文字が変わった id を持つセルだけ描き直す（AC-2: 表示は
     *  そのつど相手から）。文字も並びも変わらない送信（列の値だけ・行の付け外し等）では何も描き直さない（開いている一覧の光り・
     *  スクロールを崩さない） */
    function scheduleDbLinkSelfRefresh() {
        if (VIEW_MODE !== 'database' || !model) return;
        var urls = Object.create(null);
        var any = false;
        (model.columns || []).forEach(function (c) {
            if (!isDbLinkColumn(c)) return;
            var e = dbLinkCache[dbLinkTargetOf(c)];
            if (e && e.self && e.forKey === (currentOutFileKey || null)) { urls[dbLinkTargetOf(c)] = true; any = true; }
        });
        if (!any) return;
        clearTimeout(dbLinkSelfRefreshTimer);
        dbLinkSelfRefreshTimer = setTimeout(function () {
            var diff = dbLinkSelfDiff();
            if (!diff) return;
            refreshDbLinkCells(urls, diff.all ? null : diff.ids, !!(diff.all || diff.listChanged));
        }, 0);
    }

    /** セルの相手の付け外し（undo 1 回）: つながりのある列 = 組を足す・外す（host へ — outline.relations だけを書く — D1）。
     *  ほかの列（古い形・切れた・読めない）は読むだけ（何もしない）。変えたら true */
    function toggleDbLinkId(node, col, id) {
        if (!dbRelEditable(col)) return false;
        var info = dbRelColumnInfo(col);
        var has = dbLinkIdsOf(node.id, col.id).indexOf(id) >= 0;
        var pr = RelCore.pairFromCell(info.side, node.id, id);
        return dbRelEdit([{ op: has ? 'remove' : 'add', rel: info.relId, a: pr.a, b: pr.b }]);
    }

    /** 中間のファイルが読めないときのセルの文字（「読めません」— ほかの列はそのまま） */
    function dbRelUnreadableEl() {
        var u = document.createElement('span');
        u.className = 'outliner-dblink-unreadable';
        u.textContent = i18n.outlinerDbRelUnreadable || 'Cannot read';
        u.title = i18n.outlinerDbRelUnreadableTitle || 'The DB link file (outline.relations) cannot be read.';
        return u;
    }

    function createDbLinkCellElement(node, col, searchQuery) {
        var el = document.createElement('div');
        el.className = 'outliner-cell-dblink';
        el.dataset.nodeId = node.id;
        el.dataset.colId = col.id;
        el.tabIndex = 0;   // focus 可能に（セルそのものの focus は選択モードに替わる — onTableCellFocusin）
        applyRowStateClasses(el, node, searchQuery);
        var pickBtn = null;   // 右端の ▾（ノードをすべて出す）。選択モードのアクティブなセル・編集中のセルにだけ付ける
        var active = false;   // 選択モードの枠のあるセル・編集中のセル（chip に × と飛び先の説明を付ける）
        var sig = null;       // 前に描いた中身の印（同じなら DOM を触らない — 届いた値でセルだけ書き換えるとき・DBR-AC-4）

        /**
         * chip を描き直す（編集中のセルの中の入力欄・右端の ▾ は残し、その前に並べる）。軽く描く（spec 20261211-1033 D8 / 20261207-1302 D3 の ①②）:
         * ふつうのセルの chip は文字だけの span 1 つ・× はアクティブなセルだけ。つながりのある列の、相手のノードが見つからない組は出さない（D5）
         */
        function renderChips() {
            var info = dbRelColumnInfo(col);
            var parts = [];
            var loading = false;
            var ids = (info.state === 'connected' || info.state === 'legacy') ? dbLinkIdsOf(node.id, col.id) : [];
            for (var i = 0; i < ids.length; i++) {
                var lab = dbLinkLabelFor(col, ids[i]);
                if (lab.missing && info.state === 'connected') continue;   // D5: 見つからない組は出さない（missingSince は host が付ける）
                // 相手のノードの一覧を待っている chip は作らない（届いたら 1 回で描く — 1000 行 × 10 列で「…」を作ってすぐ捨てない。
                // 待っている間はセルの印だけ）
                if (lab.loading) { loading = true; continue; }
                parts.push({ id: ids[i], lab: lab });
            }
            // つながりの答えを待っている間も「…」（セルの印だけ — CSS の ::after。空のセル = つながりが無い、と見せない）
            if (info.state === 'pending' && isRelationColumn(col)) loading = true;
            if (el.classList.contains('is-dblink-loading') !== loading) el.classList.toggle('is-dblink-loading', loading);
            var next = info.state + '|' + (active ? 1 : 0) + '|' + parts.map(function (p) {
                return p.id + '\u0001' + p.lab.text + '\u0001' + (p.lab.missing ? 'm' : '') + (p.lab.loading ? 'l' : '') + (p.lab.error ? 'e' + (p.lab.reason || '') : '');
            }).join('\u0002');
            if (next === sig) return;
            sig = next;
            var olds = el.querySelectorAll(':scope > .outliner-dblink-chip, :scope > .outliner-dblink-unreadable');
            for (var oi = 0; oi < olds.length; oi++) { el.removeChild(olds[oi]); }
            var before = el.querySelector(':scope > .outliner-dblink-input') || ((pickBtn && pickBtn.parentNode === el) ? pickBtn : null);
            if (info.state === 'broken') { el.insertBefore(dbRelUnreadableEl(), before); return; }
            var removeTitle = parts.length ? (i18n.outlinerDbLinkRemove || 'Remove from this cell') : '';
            var canEdit = info.state === 'connected';
            for (var j = 0; j < parts.length; j++) {
                var lb = parts[j].lab;
                var chip = document.createElement('span');
                chip.className = 'outliner-dblink-chip' + (lb.missing ? ' is-missing' : '') + (lb.loading ? ' is-loading' : '') + (lb.error ? ' is-error' : '');
                chip.dataset.dblinkId = parts[j].id;
                if (lb.missing) chip.title = dbLinkMissingText() + ' (' + parts[j].id + ')';
                else if (lb.error) chip.title = (dbLinkReasonText(lb.reason) || dbLinkUnavailableText()) + ' (' + parts[j].id + ')';
                if (!active) {
                    chip.textContent = lb.text;
                } else {
                    // アクティブなセル: 文字（押すと相手の行へ — D8）と ×
                    chip.classList.add('has-remove');
                    if (!lb.missing && !lb.loading && !lb.error) chip.title = i18n.outlinerDbLinkJumpHint || 'Click: go to the row / Cmd or Ctrl+click: open in a new tab';
                    var label = document.createElement('span');
                    label.className = 'outliner-dblink-chip-label';
                    label.textContent = lb.text;
                    chip.appendChild(label);
                    if (canEdit) {
                        var rm = document.createElement('span');
                        rm.className = 'outliner-dblink-chip-remove';
                        rm.textContent = '×';
                        rm.title = removeTitle;
                        chip.appendChild(rm);
                    }
                }
                el.insertBefore(chip, before);
            }
        }
        renderChips();
        // chip の ×（このセルから外す）。chip ごとに listener を付けない（1000 行で数が増える）
        el.addEventListener('click', function (e) {
            var rm = e.target && e.target.closest ? e.target.closest('.outliner-dblink-chip-remove') : null;
            if (!rm || !el.contains(rm)) return;
            e.preventDefault();
            e.stopPropagation();
            var chip = rm.closest('.outliner-dblink-chip');
            var id = chip ? chip.dataset.dblinkId : '';
            if (!id || dbLinkIdsOf(node.id, col.id).indexOf(id) < 0) return;
            toggleDbLinkId(node, col, id);
            renderChips();
            if (activeDropdownCtl && activeDropdownReturnFocusEl === el) activeDropdownCtl.refresh();   // 一覧の ☑ も合わせる
            if (tableSelProxy && document.activeElement === tableSelProxy && tableSelEl === el) syncTableSelProxy(el);
        });

        /** ▾ を付ける（いつも右端 = 最後）/ 外す。編集できない列（古い形・切れた・読めない）には付けない */
        function showPickBtn(on) {
            if (!on || !dbRelEditable(col)) { if (pickBtn && pickBtn.parentNode) pickBtn.parentNode.removeChild(pickBtn); return; }
            if (!pickBtn) pickBtn = createDbLinkPickButton(el, node, col);
            if (el.lastChild !== pickBtn) el.appendChild(pickBtn);
        }
        function setActive(on) {
            if (active === !!on) return;
            active = !!on;
            renderChips();
        }

        // 1 回のクリック = 選択（セル選択モード）、ダブルクリック・Enter・文字 = 編集（セルの中のカーソル + 打つと一覧）— 選択肢の列と同じ
        el._tableCellApi = {
            beginEdit: function (opts) {
                if (!dbRelEditable(col)) return;   // 読むだけの列（古い形・切れた・読めない・読み込み中）
                setActive(true);
                openDbLinkDropdown(el, node, col, opts);
            },
            refresh: renderChips,
            selTools: function (on) {
                if (el.classList.contains('is-editing')) return;
                if (!on && activeDropdownReturnFocusEl === el) closeMultiselectDropdown({ refocus: false });
                setActive(on);
                showPickBtn(on);
            },
            optsBtn: showPickBtn,
            setActive: setActive
        };
        return el;
    }

    /** DB リンクのセルの右端の ▾: 押すと何も打っていなくても相手のノードをすべて出す（もう一度押すと閉じる）。focus は動かさない */
    function createDbLinkPickButton(cellEl, node, col) {
        var btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'outliner-cell-dblink-btn';
        btn.tabIndex = -1;
        btn.title = i18n.outlinerDbLinkShowNodes || 'Show all nodes';
        btn.setAttribute('aria-label', btn.title);
        btn.setAttribute('aria-haspopup', 'listbox');
        btn.setAttribute('aria-expanded', 'false');
        btn.innerHTML = ICON_COL_MENU;
        btn.addEventListener('mousedown', function (e) { e.preventDefault(); });
        btn.addEventListener('click', function (e) {
            e.preventDefault();
            e.stopPropagation();
            if (VIEW_MODE !== 'database' || !cellEl.isConnected) return;
            if (activeDropdownCtl && activeDropdownReturnFocusEl === cellEl) { activeDropdownCtl.toggleAll(); return; }
            if (isTableCellEditing(cellEl)) return;
            selectTableCell(cellEl);
            openDbLinkDropdown(cellEl, node, col, { listOnly: true, showAll: true });
        });
        return btn;
    }

    /** DB リンクのセルの編集（選択肢の openMultiselectDropdown と同じ形）: セルの中の入力欄（= カーソル）+ その下の相手のノードの一覧
     *  （文字を打つまで出さない。▾ = 何も打っていなくても全部）。選ぶ = 付け外し（いくつでも）。opts.text / showAll / listOnly は選択肢と同じ */
    function openDbLinkDropdown(cellEl, node, col, opts) {
        opts = opts || {};
        closeMultiselectDropdown({ refocus: false });
        var listOnly = !!opts.listOnly;
        var showAll = !!opts.showAll;
        if (tableSel && !listOnly) { clearTableSel(); }   // 編集モード = 選択の枠は出さない
        activeDropdownReturnFocusEl = cellEl;
        // D5: 候補を開くときは頼み直す（覚えた stamp を渡す — 同じなら一覧は来ない）。自分自身は画面の model なので頼まない
        var url = dbLinkTargetOf(col);
        var e0 = url ? dbLinkCache[url] : null;
        if (url && !(e0 && e0.self && e0.forKey === (currentOutFileKey || null))) {
            if (e0) e0.retries = 0;   // 開いた = 今すぐ頼み直す（時間切れの間を空けた頼み直しを待たない）
            dbLinkRequest(url, true);
        }
        // 一覧の候補は開いている間 1 回だけ作る（打つたびには絞り込むだけ）。host の答え・自分自身の文字が変わったら作り直す（refresh）
        var pickerItems;
        function currentItems() {
            if (pickerItems === undefined) pickerItems = dbLinkPickerItems(col);
            return pickerItems;
        }

        var input = null;
        if (!listOnly) {
            input = document.createElement('input');
            input.type = 'text';
            input.className = 'outliner-dblink-input';
            input.autocomplete = 'off';
            input.spellcheck = false;
            input.setAttribute('aria-label', col.name || '');
            cellEl.appendChild(input);
            cellEl.classList.add('is-editing');
            if (cellEl._tableCellApi && cellEl._tableCellApi.optsBtn) cellEl._tableCellApi.optsBtn(true);
            activeDropdownInput = input;
        }

        var dropdown = document.createElement('div');
        dropdown.className = 'outliner-multiselect-dropdown outliner-dblink-dropdown';
        dropdown.style.position = 'fixed';
        dropdown.style.display = 'none';
        dropdown.addEventListener('contextmenu', function (ev) { ev.preventDefault(); });
        var list = document.createElement('div');
        list.className = 'outliner-multiselect-list';
        list.setAttribute('role', 'listbox');
        dropdown.appendChild(list);

        function placeDropdown() {
            var rect = cellEl.getBoundingClientRect();
            dropdown.style.left = rect.left + 'px';
            dropdown.style.top = rect.bottom + 'px';
            dropdown.style.minWidth = Math.max(rect.width, 240) + 'px';
        }
        function listShown() { return dropdown.style.display !== 'none'; }
        function refreshCell() { if (cellEl._tableCellApi && cellEl._tableCellApi.refresh) cellEl._tableCellApi.refresh(); }
        function addNote(text) {
            var d = document.createElement('div');
            d.className = 'outliner-multiselect-empty outliner-dblink-note';
            d.textContent = text;
            list.appendChild(d);
        }

        var highlightedIdx = -1;
        function getNavItems() { return list.querySelectorAll('.outliner-dblink-item'); }
        function setHighlight(idx) {
            var items = getNavItems();
            for (var i = 0; i < items.length; i++) {
                if (i === idx) items[i].classList.add('is-highlighted');
                else items[i].classList.remove('is-highlighted');
            }
            if (idx >= 0 && items[idx]) { try { items[idx].scrollIntoView({ block: 'nearest' }); } catch (e) {} }
            highlightedIdx = idx;
        }

        function makeItem(it, checked, filtering) {
            var item = document.createElement('div');
            item.className = 'outliner-multiselect-item outliner-dblink-item';
            item.setAttribute('role', 'option');
            item.setAttribute('aria-selected', checked ? 'true' : 'false');
            item.dataset.checked = checked ? 'true' : 'false';
            item.dataset.dblinkId = it.id;
            var box = document.createElement('span');
            box.className = 'outliner-multiselect-checkbox';
            box.textContent = checked ? '☑' : '☐';
            item.appendChild(box);
            var body = document.createElement('span');
            body.className = 'outliner-dblink-item-body';
            // 階層: 絞っていないときは深さで字下げ、絞ったときは祖先の名前を添える
            if (!filtering && it.depth > 0) body.style.paddingLeft = (Math.min(it.depth, 12) * 12) + 'px';
            var label = document.createElement('span');
            label.className = 'outliner-dblink-item-label';
            label.textContent = it.label;
            body.appendChild(label);
            if (filtering && it.path) {
                var p = document.createElement('span');
                p.className = 'outliner-dblink-item-path';
                p.textContent = it.path;
                body.appendChild(p);
            }
            item.appendChild(body);
            item.addEventListener('mousedown', function (ev) {
                ev.preventDefault();
                ev.stopPropagation();
                toggleDbLinkId(node, col, it.id);
                refreshCell();
                // 選択モードの一覧（▾）: 選んだら保存して閉じ、選択モードを続ける（選択肢の列と同じ）
                if (listOnly) { closeMultiselectDropdown(); return; }
                refreshList(true);   // 続けて選べるように、スクロールと光らせた項目はそのまま
            });
            return item;
        }

        /** 一覧を作り直す。keep = スクロールの位置と光らせた項目（id で覚える）を戻す（付け外し・host の答え・自分自身の文字が
         *  変わったとき）。打った文字が変わったときは先頭から（keep なし） */
        function refreshList(keep) {
            var prevScroll = keep ? dropdown.scrollTop : 0;
            var navBefore = keep ? getNavItems() : null;
            var prevHlId = (keep && highlightedIdx >= 0 && navBefore[highlightedIdx]) ? navBefore[highlightedIdx].dataset.dblinkId : null;
            list.innerHTML = '';
            highlightedIdx = -1;
            var filterRaw = input ? (input.value || '').trim() : '';
            if (!filterRaw && !showAll) {
                dropdown.style.display = 'none';
                markMultiselectOptionsOpen(cellEl, false);
                return;
            }
            dropdown.style.display = '';
            placeDropdown();
            markMultiselectOptionsOpen(cellEl, true);
            var items = currentItems();
            if (items === null) { addNote(i18n.outlinerDbLinkLoading || 'Loading…'); return; }
            if (items === 'missing') { addNote(i18n.outlinerDbLinkTargetMissing || 'The linked outline was not found'); return; }
            if (items === 'error') {
                var ent = url ? dbLinkCache[url] : null;
                addNote(dbLinkReasonText(ent ? ent.reason : null) || dbLinkUnavailableText());
                return;
            }
            if (items.length === 0) { addNote(i18n.outlinerDbLinkNoNodes || 'No nodes'); return; }
            var tokens = filterRaw ? dbLinkNorm(filterRaw).split(/\s+/).filter(Boolean) : [];
            var cur = Object.create(null);
            dbLinkIdsOf(node.id, col.id).forEach(function (id) { cur[id] = true; });
            var shown = 0;
            var more = 0;
            for (var i = 0; i < items.length; i++) {
                var it = items[i];
                if (tokens.length) {
                    if (it.hay === undefined) it.hay = dbLinkNorm(it.label + ' ' + it.path);   // 項目ごとに 1 回
                    var ok = true;
                    for (var t = 0; t < tokens.length; t++) { if (it.hay.indexOf(tokens[t]) < 0) { ok = false; break; } }
                    if (!ok) continue;
                }
                if (shown >= DBLINK_PICKER_MAX_ITEMS) { more++; continue; }
                shown++;
                list.appendChild(makeItem(it, !!cur[it.id], tokens.length > 0));
            }
            if (shown === 0) addNote(i18n.outlinerDbLinkNoMatch || 'No matches');
            if (more > 0) addNote((i18n.outlinerDbLinkMore || '{count} more — type to narrow down').replace('{count}', String(more)));
            if (keep) {
                if (prevHlId !== null) {
                    var navAfter = getNavItems();
                    for (var hi = 0; hi < navAfter.length; hi++) {
                        if (navAfter[hi].dataset.dblinkId === prevHlId) { navAfter[hi].classList.add('is-highlighted'); highlightedIdx = hi; break; }
                    }
                }
                dropdown.scrollTop = prevScroll;
            }
        }

        /** 選んでいる（↑↓ で光らせた）項目の付け外し（項目の mousedown の処理を使う）。項目が無ければ false */
        function pickHighlighted() {
            var navItems = getNavItems();
            if (!listShown() || highlightedIdx < 0 || !navItems[highlightedIdx]) return false;
            var evt;
            try {
                evt = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
            } catch (err) {
                evt = document.createEvent('MouseEvents');
                evt.initMouseEvent('mousedown', true, true, window, 0, 0, 0, 0, 0, false, false, false, false, 0, null);
            }
            navItems[highlightedIdx].dispatchEvent(evt);
            return true;
        }
        /** 選択モードの一覧（▾）のキー（受け口の keydown から）。↑↓ = 一覧の中 / Enter = 付け外し / Esc = 閉じる。ほかは閉じて false */
        function onListOnlyKeydown(e) {
            var plain = !(e.metaKey || e.ctrlKey || e.altKey || e.shiftKey);
            if (plain && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
                e.preventDefault();
                var n = getNavItems().length;
                if (n) setHighlight(e.key === 'ArrowDown' ? Math.min(highlightedIdx + 1, n - 1) : Math.max(highlightedIdx - 1, -1));
                return true;
            }
            if (plain && e.key === 'Enter') {
                e.preventDefault();
                if (!pickHighlighted()) closeMultiselectDropdown();
                return true;
            }
            if (e.key === 'Escape') {
                e.preventDefault();
                e.stopPropagation();
                closeMultiselectDropdown();
                return true;
            }
            closeMultiselectDropdown({ refocus: false });
            return false;
        }
        function onInputKeydown(e) {
            if (e.isComposing || e.keyCode === 229) return;   // IME の変換中は IME に任せる
            if (e.key === 'Escape') {
                e.preventDefault();
                closeMultiselectDropdown();
                return;
            }
            if (listShown()) {
                if (e.key === 'ArrowDown') {
                    e.preventDefault();
                    var items = getNavItems();
                    if (items.length === 0) return;
                    setHighlight(Math.min(highlightedIdx + 1, items.length - 1));
                    return;
                }
                if (e.key === 'ArrowUp') {
                    e.preventDefault();
                    setHighlight(Math.max(highlightedIdx - 1, -1));
                    return;
                }
            } else {
                // 一覧が出ていないときの矢印はほかのセルと同じ（↑↓ は隣のセル、← は先頭・→ は末尾で隣。移った先も編集）
                var tableArrow = handleTableCellArrowKey(input, e);
                if (tableArrow === true) { e.preventDefault(); e.stopPropagation(); return; }
                if (tableArrow === 'native') { e.stopPropagation(); return; }
            }
            if (e.key === 'Enter') {
                e.preventDefault();
                pickHighlighted();
                closeMultiselectDropdown();   // 閉じて選択モードの同じセルへ
                return;
            }
            if (e.key === 'Tab') {
                e.preventDefault();
                var side = tableCellNeighbor(cellEl, e.shiftKey ? 'left' : 'right');
                closeMultiselectDropdown({ refocus: false });
                selectTableCell((side && side.isConnected) ? side : cellEl);
            }
        }
        function onInputBlur() {
            setTimeout(function () {
                if (activeDropdownInput !== input || document.activeElement === input) return;
                if (!document.hasFocus()) return;
                closeMultiselectDropdown({ refocus: false });
            }, 0);
        }

        document.body.appendChild(dropdown);
        activeDropdownEl = dropdown;
        activeDropdownCtl = {
            toggleAll: function () {
                if (listOnly) { closeMultiselectDropdown(); return; }
                if (listShown()) {
                    showAll = false;
                    dropdown.style.display = 'none';
                    highlightedIdx = -1;
                    markMultiselectOptionsOpen(cellEl, false);
                } else {
                    showAll = true;
                    refreshList();
                }
            },
            /** セルの値・相手の答えが一覧の外で変わった（chip の ×・host の答え・自分自身の文字）: 候補を作り直し、出ている一覧を合わせる
             *  （スクロールと光らせた項目はそのまま） */
            refresh: function () { pickerItems = undefined; if (listShown()) refreshList(true); },
            selKey: listOnly ? onListOnlyKeydown : null
        };
        if (input) {
            input.addEventListener('input', function () { refreshList(false); });
            input.addEventListener('keydown', onInputKeydown);
            input.addEventListener('blur', onInputBlur);
            if (opts.text) { input.value = opts.text; }
            try { input.focus({ preventScroll: true }); } catch (e1) { input.focus(); }
            try { input.setSelectionRange(input.value.length, input.value.length); } catch (e2) {}
        }
        refreshList();

        function outsideHandler(ev) {
            if (dropdown.contains(ev.target) || cellEl.contains(ev.target)) return;
            closeMultiselectDropdown({ refocus: false });
        }
        dropdown.__outsideHandler = outsideHandler;
        setTimeout(function () {
            if (activeDropdownEl === dropdown) { document.addEventListener('mousedown', outsideHandler, true); }
        }, 0);
    }

    /** 「列を追加」の DB リンクの相手の欄: 検索欄 + この note の .out の一覧（host: requestDbLinkCandidates → outlinerDbLinkCandidatesResult —
     *  リンクが解けて読めるものだけ）。絞るのは名前の文字の一致。選ぶと名前が空なら相手の名前を入れる */
    function createDbLinkTargetPicker(nameInput) {
        var wrap = document.createElement('div');
        wrap.className = 'outliner-add-col-dblink';
        wrap.style.display = 'none';
        var head = document.createElement('div');
        head.className = 'outliner-add-col-dblink-label';
        head.textContent = i18n.outlinerDbLinkTarget || 'Linked outline';
        wrap.appendChild(head);
        var search = document.createElement('input');
        search.type = 'text';
        search.className = 'outliner-add-col-dblink-search';
        search.placeholder = i18n.outlinerDbLinkTargetSearch || 'Search outlines by name';
        search.autocomplete = 'off';
        search.spellcheck = false;
        wrap.appendChild(search);
        var listEl = document.createElement('div');
        listEl.className = 'outliner-add-col-dblink-list';
        listEl.setAttribute('role', 'listbox');
        listEl.setAttribute('aria-label', head.textContent);
        wrap.appendChild(listEl);
        var status = document.createElement('div');
        status.className = 'outliner-add-col-dblink-status';
        wrap.appendChild(status);
        var st = { requestId: null, candidates: null, inNote: true, chosen: null, highlighted: -1, shown: [], autoName: null };

        function setStatus(text, warn) {
            status.textContent = text || '';
            status.classList.toggle('is-warning', !!warn);
            status.style.display = text ? '' : 'none';
        }
        function render() {
            listEl.innerHTML = '';
            st.shown = [];
            if (st.candidates === null) { setStatus(i18n.outlinerDbLinkLoading || 'Loading…'); listEl.style.display = 'none'; return; }
            var noChoice = noChoiceReason();
            if (noChoice) { setStatus(noChoice, status.classList.contains('is-warning')); listEl.style.display = 'none'; return; }
            var tokens = dbLinkNorm((search.value || '').trim()).split(/\s+/).filter(Boolean);
            for (var i = 0; i < st.candidates.length; i++) {
                var c = st.candidates[i];
                var hay = dbLinkNorm(c.title);
                var ok = true;
                for (var t = 0; t < tokens.length; t++) { if (hay.indexOf(tokens[t]) < 0) { ok = false; break; } }
                if (ok) st.shown.push(c);
            }
            if (st.highlighted >= st.shown.length) st.highlighted = st.shown.length - 1;
            listEl.style.display = st.shown.length ? '' : 'none';
            st.shown.forEach(function (c, idx) {
                var row = document.createElement('div');
                row.className = 'outliner-add-col-dblink-item' + (idx === st.highlighted ? ' is-highlighted' : '');
                row.setAttribute('role', 'option');
                var chosen = !!(st.chosen && st.chosen.url === c.url);
                row.setAttribute('aria-selected', chosen ? 'true' : 'false');
                if (chosen) row.classList.add('is-chosen');
                var title = document.createElement('span');
                title.className = 'outliner-add-col-dblink-title';
                title.textContent = c.title;
                row.appendChild(title);
                if (c.self) {
                    var self = document.createElement('span');
                    self.className = 'outliner-add-col-dblink-self';
                    self.textContent = i18n.outlinerDbLinkSelf || '(this outline)';
                    row.appendChild(self);
                }
                row.addEventListener('mousedown', function (ev) { ev.preventDefault(); });
                row.addEventListener('click', function (ev) { ev.preventDefault(); choose(c); });
                listEl.appendChild(row);
            });
            if (st.shown.length === 0) { setStatus(i18n.outlinerDbLinkNoMatch || 'No matches'); }
            else if (!status.classList.contains('is-warning') || st.chosen) { setStatus(''); }
        }
        function choose(c) {
            st.chosen = { url: c.url, title: c.title };
            // 名前が空、または前に相手の名前を入れたまま（書き換えていない）なら、選んだ相手の名前にする
            var curName = (nameInput.value || '').trim();
            if (!curName || (st.autoName !== null && curName === st.autoName)) {
                nameInput.value = c.title;
                st.autoName = c.title;
            }
            status.classList.remove('is-warning');
            render();
        }
        /** 選べるものが無い理由（note の外の .out・選べる .out が無い）。読み込み中・選べるものがあるときは '' */
        function noChoiceReason() {
            if (st.candidates === null) return '';
            if (!st.inNote) return i18n.outlinerDbLinkNotInNote || 'DB links work only for outlines in a note';
            if (st.candidates.length === 0) return i18n.outlinerDbLinkNoTargets || 'No outlines to link in this note';
            return '';
        }
        function request() {
            if (st.requestId) return;
            if (!host || typeof host.requestDbLinkCandidates !== 'function') {
                st.candidates = [];
                st.inNote = false;
                render();
                return;
            }
            st.requestId = 'dblc-' + (++dbLinkSeq);
            render();
            host.requestDbLinkCandidates(st.requestId, currentOutFileKey || null);
        }
        search.addEventListener('input', function () { st.highlighted = st.shown.length ? 0 : -1; render(); });
        search.addEventListener('keydown', function (e) {
            if (e.isComposing || e.keyCode === 229) return;
            if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                e.preventDefault();
                if (!st.shown.length) return;
                st.highlighted = (e.key === 'ArrowDown') ? Math.min(st.highlighted + 1, st.shown.length - 1) : Math.max(st.highlighted - 1, 0);
                render();
                var hl = listEl.querySelector('.is-highlighted');
                if (hl) { try { hl.scrollIntoView({ block: 'nearest' }); } catch (er) {} }
            } else if (e.key === 'Enter') {
                // Enter = 光らせた（無ければ先頭の）相手を選ぶ（列は作らない — 「追加」で作る）
                e.preventDefault();
                e.stopPropagation();
                var c = st.shown[st.highlighted >= 0 ? st.highlighted : 0];
                if (c) choose(c);
            } else if (e.key === 'Escape') {
                e.preventDefault();
                var dlg = wrap.closest('.outliner-add-col-dialog');
                if (dlg) dlg.remove();
            }
        });
        setStatus('');
        var api = {
            el: wrap,
            show: function (on) {
                wrap.style.display = on ? '' : 'none';
                if (on) request();
            },
            getTarget: function () { return st.chosen; },
            /** 「追加」を押したが相手を選んでいない */
            hint: function () {
                // 選べるものが無いのに「選んでください」とは言わない（理由の文を警告として出し直す）。読み込み中はそのまま待つ
                if (st.candidates === null) return;
                var reason = noChoiceReason();
                if (reason) { setStatus(reason, true); return; }
                setStatus(i18n.outlinerDbLinkPickTarget || 'Choose the outline to link', true);
                try { search.focus(); } catch (er) { /* noop */ }
            },
            /** 「追加」を押して host の答えを待っている間（spec 20261211-1033 — 列を作る頼み） */
            busy: function (on) {
                search.disabled = !!on;
                if (on) setStatus(i18n.outlinerDbLinkLoading || 'Loading…');
                else if (!status.classList.contains('is-warning')) setStatus('');
            },
            /** 列を作れなかった理由（相手が同じ note に無い・読めない・中間のファイルが読めない） */
            fail: function (text) { setStatus(text, true); },
            /** host の候補（outlinerDbLinkCandidatesResult）。この欄の頼みへの返事だけを受ける。fractal:// でないものは捨てる */
            onResult: function (msg) {
                if (!msg || msg.requestId !== st.requestId) return;
                var raw = Array.isArray(msg.candidates) ? msg.candidates : [];
                st.candidates = raw.filter(function (c) {
                    return c && typeof c.url === 'string' && c.url.indexOf('fractal://note/') === 0 && typeof c.title === 'string';
                }).map(function (c) { return { url: c.url, title: c.title || c.url, self: !!c.self }; });
                st.inNote = msg.inNote !== false;
                st.highlighted = st.candidates.length ? 0 : -1;
                render();
            }
        };
        dbLinkCandidatePicker = api;
        return api;
    }

    // ----- F2.3: column header drag (reorder) / right-click menu / resize -----
    var columnDragState = null;

    /** outliner 列ヘッダー専用: 右クリック menu だけ取り付ける (D&D / drop は無効) */
    function attachColumnHeaderContextOnly(el, col) {
        el.addEventListener('contextmenu', function (e) {
            e.preventDefault();
            e.stopPropagation();
            openColumnContextMenu(e, col);
        });
    }

    function attachColumnHeaderHandlers(el, col) {
        el.addEventListener('dragstart', function (e) {
            columnDragState = { colId: col.id };
            e.dataTransfer.effectAllowed = 'move';
            try { e.dataTransfer.setData('text/plain', col.id); } catch (er) {}
        });
        el.addEventListener('dragover', function (e) {
            if (!columnDragState) return;
            // outliner 列はドロップ対象外
            if (col.type === 'outliner') return;
            e.preventDefault();
            e.dataTransfer.dropEffect = 'move';
        });
        el.addEventListener('drop', function (e) {
            if (!columnDragState) return;
            e.preventDefault();
            var srcId = columnDragState.colId;
            columnDragState = null;
            if (col.type === 'outliner') return;
            if (srcId === col.id) return;
            saveSnapshot();
            var cols = model.columns;
            var srcIdx = cols.findIndex(function (c) { return c.id === srcId; });
            var destIdx = cols.findIndex(function (c) { return c.id === col.id; });
            if (srcIdx < 0 || destIdx < 0) return;
            var moved = cols.splice(srcIdx, 1)[0];
            cols.splice(destIdx, 0, moved);
            // outliner 列を必ず先頭に
            ensureColumnsForTable();
            renderTableMode();
            scheduleSyncToHost();
        });
        el.addEventListener('contextmenu', function (e) {
            e.preventDefault();
            e.stopPropagation();
            openColumnContextMenu(e, col);
        });
    }

    /**
     * spec 20261210-1832 D2: ガントチャートの欄を出している間、消せない列か（欄が使っている開始日・終了日の列。担当者はいつでも
     * 消せる。欄を隠せばふつうの列）
     */
    function isGanttProtectedColumn(colId) {
        if (!ganttPaneWanted() || !OutlinerGantt.resolveColumns) { return false; }
        var r = OutlinerGantt.resolveColumns(model);
        return !!((r.start && r.start.id === colId) || (r.end && r.end.id === colId));
    }

    /**
     * 列を消す（列の定義と、どのノードの値も）。1 回の操作 = 1 回の undo。outline の列・ガントチャートの欄が使っている開始日・
     * 終了日の列（isGanttProtectedColumn）は消さない — 列を消す道はここだけにして、メニュー・ほかの呼び口のどこからでも同じ決まり
     * にする。消したら true
     */
    function removeTableColumn(colId) {
        var col = tableColumnById(colId);
        if (!col || col.type === 'outliner' || isGanttProtectedColumn(colId)) { return false; }
        saveSnapshot();
        model.columns = model.columns.filter(function (c) { return c.id !== colId; });
        for (var nid in model.nodes) {
            if (model.nodes[nid].columnValues) {
                delete model.nodes[nid].columnValues[colId];
            }
        }
        renderTableMode();
        scheduleSyncToHost();
        return true;
    }

    /** spec 20261211-1033 D3: 隠した列か（表に描かない）。隠せるのは DB リンク列だけ */
    function isHiddenTableColumn(c) { return !!c && c.type === 'dblink' && !!c.hidden; }
    /** 表に描く列（隠した列を除く — 列の並び・幅・セルの隣はこの並びで数える） */
    function visibleTableColumns() {
        var cols = (model && model.columns) || [];
        var out = [];
        for (var i = 0; i < cols.length; i++) { if (!isHiddenTableColumn(cols[i])) out.push(cols[i]); }
        return out;
    }
    /** 列を隠す・出す（1 回の undo）。DB リンク列だけ（D3） */
    function setTableColumnHidden(colId, hidden) {
        var col = tableColumnById(colId);
        if (!col || col.type !== 'dblink' || !!col.hidden === !!hidden) return false;
        saveSnapshot();
        if (hidden) { col.hidden = true; } else { delete col.hidden; }
        if (hidden && tableSel && tableSel.colId === colId) { clearTableSel(); }
        if (hidden && activeDropdownEl && activeDropdownReturnFocusEl && activeDropdownReturnFocusEl.dataset.colId === colId) { closeMultiselectDropdown({ refocus: false }); }
        renderTableMode();
        scheduleSyncToHost();
        return true;
    }

    /**
     * spec 20261211-1033 D4: つながりのある DB リンク列を消す前に確かめる（window.confirm は webview で止められることがあるので使わない —
     * 列の名前を変えるダイアログと同じ形）。消す = つながりごと（相手側の列・組の全部）
     */
    function openDbRelDeleteDialog(col) {
        var info = dbRelColumnInfo(col);
        if (!dbRelCanDeleteRelation(info)) { dbRelRemoveColumnFromMenu(col); return; }
        var existing = document.querySelector('.outliner-add-col-dialog');
        if (existing) existing.remove();
        var dialog = document.createElement('div');
        dialog.className = 'outliner-add-col-dialog outliner-dbrel-delete-dialog';
        dialog.dataset.outFileKey = String(currentOutFileKey || '');   // 開いたときのファイル（切り替え・隠れたら閉じる — closeStaleAddColumnDialog）
        watchOutlinerHidden();
        dialog.style.position = 'fixed';
        dialog.style.left = '50%';
        dialog.style.top = '40%';
        dialog.style.transform = 'translate(-50%, -50%)';
        dialog.setAttribute('role', 'alertdialog');
        dialog.addEventListener('contextmenu', function (ev) { ev.preventDefault(); });
        var title = document.createElement('div');
        title.className = 'outliner-add-col-label';
        title.textContent = i18n.outlinerDbRelDeleteTitle || 'Delete this DB link column?';
        dialog.appendChild(title);
        var count = (info.rel && Array.isArray(info.rel.pairs)) ? info.rel.pairs.length : 0;
        var selfRel = !!(info.rel && info.rel.a && info.rel.b && info.rel.a.outId === info.rel.b.outId);
        var other = info.other || {};
        var cached = other.url ? dbLinkCache[other.url] : null;
        var targetName = other.title || (cached && cached.title) || other.outId || '';
        var body = document.createElement('div');
        body.className = 'outliner-dbrel-delete-body';
        body.textContent = selfRel
            ? (i18n.outlinerDbRelDeleteSelfBody || 'Both linked columns in this outline and all {count} links are deleted.').replace('{count}', String(count))
            : (i18n.outlinerDbRelDeleteBody || 'The linked column in "{target}" and all {count} links are deleted too.').replace('{target}', function () { return targetName; }).replace('{count}', String(count));
        dialog.appendChild(body);
        var btnRow = document.createElement('div');
        btnRow.className = 'outliner-add-col-buttons';
        var cancelBtn = document.createElement('button');
        cancelBtn.type = 'button';
        cancelBtn.className = 'outliner-add-col-cancel';
        cancelBtn.textContent = i18n.tableAddColumnCancel || 'Cancel';
        cancelBtn.addEventListener('click', function () { dialog.remove(); });
        var okBtn = document.createElement('button');
        okBtn.type = 'button';
        okBtn.className = 'outliner-dbrel-delete-confirm';
        okBtn.textContent = i18n.outlinerDbRelDeleteConfirm || 'Delete';
        okBtn.addEventListener('click', function () {
            dialog.remove();
            // 開いたときと違うファイル・表でない: 消さない（前のファイルの列で頼まない）
            if (dialog.dataset.outFileKey !== String(currentOutFileKey || '') || VIEW_MODE !== 'database') return;
            dbRelDeleteColumn(col);
        });
        btnRow.appendChild(cancelBtn);
        btnRow.appendChild(okBtn);
        dialog.appendChild(btnRow);
        dialog.addEventListener('keydown', function (e) {
            if (e.key === 'Escape' && !e.isComposing) { e.preventDefault(); dialog.remove(); }
        });
        document.body.appendChild(dialog);
        setTimeout(function () { try { cancelBtn.focus(); } catch (er) { /* noop */ } }, 0);
    }

    /** e = 置く位置（clientX / clientY）。opts.anchorEl = 開いたボタン（その mousedown では閉じない — ボタンの click で開閉する） */
    function openColumnContextMenu(e, col, opts) {
        var anchorEl = (opts && opts.anchorEl) || null;
        // 既存 menu があれば消す
        var existing = document.querySelector('.outliner-col-ctx-menu');
        if (existing) existing.__close();
        var menu = document.createElement('div');
        menu.className = 'outliner-col-ctx-menu';
        menu.setAttribute('role', 'menu');
        menu.__anchorEl = anchorEl;
        menu.__close = closeMenu;
        if (anchorEl) anchorEl.classList.add('is-open');
        function closeMenu() {
            if (menu.parentNode) menu.parentNode.removeChild(menu);
            document.removeEventListener('mousedown', outside, true);
            if (anchorEl) anchorEl.classList.remove('is-open');
        }
        menu.style.position = 'fixed';
        menu.style.left = e.clientX + 'px';
        menu.style.top = e.clientY + 'px';
        // popup 内での右クリック (Copy/Cut/Paste system menu) を抑制
        menu.addEventListener('contextmenu', function (ev) { ev.preventDefault(); });

        function addItem(label, handler, opts) {
            var item = document.createElement('div');
            item.className = 'outliner-col-ctx-item' + ((opts && opts.className) ? (' ' + opts.className) : '');
            item.textContent = label;
            // mousedown を止めて outside-handler の close 競合を防ぐ
            item.addEventListener('mousedown', function (ev) { ev.stopPropagation(); });
            item.addEventListener('click', function (ev) {
                ev.stopPropagation();
                closeMenu();
                handler();
            });
            menu.appendChild(item);
        }

        function addSeparator() {
            var sep = document.createElement('div');
            sep.className = 'outliner-col-ctx-sep';
            menu.appendChild(sep);
        }

        // Rename
        addItem('Rename column', function () {
            openRenameColumnDialog(col);
        });

        // Insert column left / right (outliner 列の左には入れない)
        addSeparator();
        var idx = (model.columns || []).findIndex(function (c) { return c.id === col.id; });
        if (col.type !== 'outliner') {
            addItem('Insert column to the left', function () {
                openAddColumnDialog({ insertAtIndex: idx });
            });
        }
        addItem('Insert column to the right', function () {
            openAddColumnDialog({ insertAtIndex: idx + 1 });
        });

        // spec 20261211-1033-db-relations-two-way D3: DB リンク列は「表示しない」で隠せる（相手側の逆向きの列も）。隠した列はどの列の
        // メニューからでも「表示する」で戻す（隠した列のヘッダーは出ないので）。表示するか・しないかは undo の対象（列の欄）
        if (isDbLinkColumn(col)) {
            addSeparator();
            addItem(i18n.outlinerColumnHide || 'Hide column', function () {
                setTableColumnHidden(col.id, true);
            }, { className: 'outliner-col-ctx-hide' });
        }
        var hiddenCols = (model.columns || []).filter(function (c) { return isHiddenTableColumn(c); });
        if (hiddenCols.length) {
            addSeparator();
            hiddenCols.forEach(function (hc) {
                addItem((i18n.outlinerColumnShow || 'Show "{name}"').replace('{name}', function () { return hc.name || ''; }), function () {
                    setTableColumnHidden(hc.id, false);
                }, { className: 'outliner-col-ctx-show' });
            });
        }

        // spec 20261210-1832 D2: ガントチャートの欄を出している間は、開始日・終了日の列は消せない（メニューに出さない。担当者は消せる）
        if (col.type !== 'outliner' && !isGanttProtectedColumn(col.id)) {
            addSeparator();
            // 確認ダイアログは webview で window.confirm がブロックされる場合があるので使わない。
            // 操作は saveSnapshot 済なので Cmd+Z で復元可能。
            // spec 20261211-1033 D4: つながりのある DB リンク列は、確かめたうえでつながりごと（相手側の列・組の全部）消す（undo の外 —
            // 相手の .out も変わる）。中間のファイルが読めない間は消さずに知らせ、まだ読んでいなければ答えを待つ。つながりの切れた列・
            // 古い形の列はほかの列と同じ（Cmd+Z で戻る）— dbRelRemoveColumnFromMenu
            addItem('Remove column', function () {
                dbRelRemoveColumnFromMenu(col);
            }, { className: 'outliner-col-ctx-remove' });
        }

        document.body.appendChild(menu);
        // FR-MFIT-01/02/03: viewport 収め（flip → clamp → max-height）を共有ヘルパへ委譲。
        // typeof ガードは登録漏れ時に silent no-op になるため使わず、未登録は即座に分かる形にする。
        window.__menuPlacement.place(menu, { x: e.clientX, y: e.clientY });
        function outside(ev) {
            if (menu.contains(ev.target)) return;
            if (anchorEl && anchorEl.contains(ev.target)) return;
            closeMenu();
        }
        setTimeout(function () { if (menu.parentNode) document.addEventListener('mousedown', outside, true); }, 0);
    }

    /** 列名 rename 用ダイアログ (window.prompt を避けてカスタム実装、blur 競合回避) */
    function openRenameColumnDialog(col) {
        var existing = document.querySelector('.outliner-add-col-dialog');
        if (existing) existing.remove();
        var dialog = document.createElement('div');
        dialog.className = 'outliner-add-col-dialog';
        dialog.style.position = 'fixed';
        dialog.style.left = '50%';
        dialog.style.top = '40%';
        dialog.style.transform = 'translate(-50%, -50%)';
        dialog.addEventListener('contextmenu', function (ev) { ev.preventDefault(); });

        var label = document.createElement('div');
        label.className = 'outliner-add-col-label';
        label.textContent = 'Rename column';
        dialog.appendChild(label);

        var nameInput = document.createElement('input');
        nameInput.type = 'text';
        nameInput.className = 'outliner-add-col-name';
        nameInput.value = col.name || '';
        dialog.appendChild(nameInput);

        var btnRow = document.createElement('div');
        btnRow.className = 'outliner-add-col-buttons';
        var cancelBtn = document.createElement('button');
        cancelBtn.type = 'button';
        cancelBtn.textContent = 'Cancel';
        cancelBtn.addEventListener('click', function () { dialog.remove(); });
        var okBtn = document.createElement('button');
        okBtn.type = 'button';
        okBtn.textContent = 'Save';
        okBtn.addEventListener('click', function () {
            var v = (nameInput.value || '').trim();
            if (!v) { nameInput.focus(); return; }
            saveSnapshot();
            col.name = v;
            renderTableMode();
            scheduleSyncToHost();
            dialog.remove();
        });
        btnRow.appendChild(cancelBtn);
        btnRow.appendChild(okBtn);
        dialog.appendChild(btnRow);

        document.body.appendChild(dialog);
        setTimeout(function () { nameInput.focus(); nameInput.select(); }, 0);

        nameInput.addEventListener('keydown', function (e) {
            if (e.key === 'Enter') { okBtn.click(); }
            else if (e.key === 'Escape') { dialog.remove(); }
        });
    }

    function attachColumnResizeHandler(handle, col) {
        handle.addEventListener('mousedown', function (e) {
            e.preventDefault();
            e.stopPropagation();
            var startX = e.clientX;
            var startWidth = col.width;
            saveSnapshot();
            function onMove(ev) {
                var dx = ev.clientX - startX;
                var newW = Math.max(MIN_COLUMN_WIDTH, startWidth + dx);
                col.width = newW;
                // grid-template-columns を更新 (全 row が同時 reflow)
                var spec = visibleTableColumns().map(function (c) { return c.width + 'px'; }).join(' ');
                treeEl.style.gridTemplateColumns = spec;
                // spec 20261210-1832: ガントチャートの欄を出していれば、表と欄の境目も列の幅の合計に合わせる（次の画面の更新で。
                // 境目を手で動かしていなければ — あとの関係ない操作で境目が急に飛ばない）
                if (typeof OutlinerGantt !== 'undefined' && OutlinerGantt.isActive()) { OutlinerGantt.requestRefresh(); }
            }
            function onUp() {
                document.removeEventListener('mousemove', onMove);
                document.removeEventListener('mouseup', onUp);
                scheduleSyncToHost();
            }
            document.addEventListener('mousemove', onMove);
            document.addEventListener('mouseup', onUp);
        });
    }

    /** 「列を追加」のダイアログ（document.body 直下）は、開いたときのファイル（currentOutFileKey）と outliner の画面に結び付ける
     *  （spec 20261207-1302）: table 以外を描く・ほかのファイルに切り替えた・Notes が outliner を隠した（md・canvas・viewer・
     *  フォルダの表示）ら閉じる。残すと前のファイルの候補と「（このアウトライン）」の印のまま、切り替え先の model に列ができる */
    function closeStaleAddColumnDialog() {
        var oc = (treeEl && treeEl.closest) ? treeEl.closest('.outliner-container') : null;
        var hidden = !!(oc && oc.style.display === 'none');
        // 一覧（選択肢・DB リンク — document.body 直下）も、outliner が隠れたら閉じる（同じ失敗）
        if (hidden && activeDropdownEl) { closeMultiselectDropdown({ refocus: false }); }
        // spec 20261211-1033 D4: DB リンク列を消す前に確かめるダイアログも（同じく開いたときのファイルを持つ — 残すと切り替えた先で浮いたまま）
        var dlgs = document.querySelectorAll('.outliner-add-col-dialog[data-add-column], .outliner-dbrel-delete-dialog');
        for (var di = 0; di < dlgs.length; di++) {
            var dlg = dlgs[di];
            if (VIEW_MODE !== 'database' || hidden || dlg.dataset.outFileKey !== String(currentOutFileKey || '')) { dlg.remove(); }
        }
    }
    var addColumnHideObserver = null;
    /** Notes の各面（md・canvas・viewer・フォルダの表示）は .outliner-container の style.display を none にして outliner を隠す */
    function watchOutlinerHidden() {
        if (addColumnHideObserver || typeof MutationObserver === 'undefined') return;
        var oc = (treeEl && treeEl.closest) ? treeEl.closest('.outliner-container') : null;
        if (!oc) return;
        addColumnHideObserver = new MutationObserver(function () { closeStaleAddColumnDialog(); });
        addColumnHideObserver.observe(oc, { attributes: true, attributeFilter: ['style'] });
    }

    function openAddColumnDialog(opts) {
        var insertAtIndex = (opts && typeof opts.insertAtIndex === 'number') ? opts.insertAtIndex : -1;
        var existing = document.querySelector('.outliner-add-col-dialog');
        if (existing) existing.parentNode.removeChild(existing);
        var dialog = document.createElement('div');
        dialog.className = 'outliner-add-col-dialog';
        dialog.dataset.addColumn = '1';
        dialog.dataset.outFileKey = String(currentOutFileKey || '');   // 開いたときのファイル（切り替えたら閉じる）
        watchOutlinerHidden();
        dialog.style.position = 'fixed';
        dialog.style.left = '50%';
        dialog.style.top = '40%';
        dialog.style.transform = 'translate(-50%, -50%)';
        dialog.addEventListener('contextmenu', function (ev) { ev.preventDefault(); });

        var label = document.createElement('div');
        label.className = 'outliner-add-col-label';
        // 文字は画面の言葉で（spec 20261207-1302 で DB リンクの文字を足したとき、英語と混ざらないように揃えた）
        label.textContent = i18n.tableAddColumn || 'Add column';
        dialog.appendChild(label);

        var nameInput = document.createElement('input');
        nameInput.type = 'text';
        nameInput.placeholder = i18n.tableColumnNameLabel || 'Column name';
        nameInput.className = 'outliner-add-col-name';
        dialog.appendChild(nameInput);

        var typeSelect = document.createElement('select');
        typeSelect.className = 'outliner-add-col-type';
        var optText = document.createElement('option'); optText.value = 'text'; optText.textContent = i18n.tableColumnTypeText || 'Text';
        var optMs = document.createElement('option'); optMs.value = 'multiselect'; optMs.textContent = i18n.tableColumnTypeMultiselect || 'Multi-select';
        var optDate = document.createElement('option'); optDate.value = 'date'; optDate.textContent = i18n.tableColumnTypeDate || 'Date';
        var optDt = document.createElement('option'); optDt.value = 'datetime'; optDt.textContent = i18n.tableColumnTypeDateTime || 'Date & Time';
        typeSelect.appendChild(optText);
        typeSelect.appendChild(optMs);
        typeSelect.appendChild(optDate);
        typeSelect.appendChild(optDt);
        // spec 20261207-1302-outliner-db-link: DB リンク（実験）— 選ぶと相手のアウトライン（この note の .out）の欄が出る
        var optDbl = document.createElement('option'); optDbl.value = 'dblink'; optDbl.textContent = i18n.outlinerDbLinkType || 'DB link (experimental)';
        typeSelect.appendChild(optDbl);
        dialog.appendChild(typeSelect);
        var dblPicker = createDbLinkTargetPicker(nameInput);
        dialog.appendChild(dblPicker.el);
        typeSelect.addEventListener('change', function () { dblPicker.show(typeSelect.value === 'dblink'); });

        var btnRow = document.createElement('div');
        btnRow.className = 'outliner-add-col-buttons';
        var cancelBtn = document.createElement('button');
        cancelBtn.type = 'button';
        cancelBtn.className = 'outliner-add-col-cancel';
        cancelBtn.textContent = i18n.tableAddColumnCancel || 'Cancel';
        cancelBtn.addEventListener('click', function () { dialog.remove(); });
        var addBtn = document.createElement('button');
        addBtn.type = 'button';
        addBtn.className = 'outliner-add-col-submit';
        addBtn.textContent = i18n.tableAddColumnSubmit || 'Add';
        addBtn.addEventListener('click', function () {
            // 開いたときと違うファイル・table でない・outliner が隠れている: 列は作らずに閉じる（前のファイルの候補で作らない）
            closeStaleAddColumnDialog();
            if (!dialog.isConnected) return;
            var type = typeSelect.value;
            var dblTarget = (type === 'dblink') ? dblPicker.getTarget() : null;
            if (type === 'dblink' && !dblTarget) { dblPicker.hint(); return; }   // 相手を選ぶまで作らない
            var name = (nameInput.value || '').trim();
            if (!name) { nameInput.focus(); return; }
            if (type === 'dblink') {
                // spec 20261211-1033-db-relations-two-way D3: host がつながりと相手の逆向きの列（名前 = この列の名前・最初から表示）を書き、
                // 答えでこの .out に列を足す（自分自身なら行きと帰りの 2 列）。列を作るのは undo の外（相手の .out も変わる — 消すのは列の
                // メニューの「Remove column」で、つながりごと）
                if (addBtn.disabled) return;
                addBtn.disabled = true;
                dblPicker.busy(true);
                dbRelCreateColumn(dblTarget, name, insertAtIndex, function (res) {
                    addBtn.disabled = false;
                    dblPicker.busy(false);
                    if (res && res.ok) { if (dialog.isConnected) dialog.remove(); return; }
                    if (!dialog.isConnected) return;
                    var err = res && res.error;
                    dblPicker.fail(err === 'target-not-in-note' ? (i18n.outlinerDbRelTargetNotInNote || 'You can only link outlines in the same note')
                        : (err === 'target-not-found' || err === 'target-unreadable') ? (i18n.outlinerDbLinkTargetMissing || 'The linked outline was not found')
                        : err === 'broken' ? (i18n.outlinerDbRelUnreadableTitle || 'The DB link file (outline.relations) cannot be read.')
                        : err === 'unavailable' ? (i18n.outlinerDbLinkNotInNote || 'DB links work only for outlines in a note')
                        : (i18n.outlinerDbRelCreateFailed || 'Could not create the DB link column'));
                });
                return;
            }
            saveSnapshot();
            var newCol = {
                id: 'col_' + Math.random().toString(36).slice(2, 10),
                type: type,
                name: name,
                width: DEFAULT_OTHER_COL_WIDTH
            };
            if (type === 'multiselect') newCol.options = [];
            model.columns = (model.columns || []).slice();
            if (insertAtIndex >= 0 && insertAtIndex <= model.columns.length) {
                model.columns.splice(insertAtIndex, 0, newCol);
            } else {
                model.columns.push(newCol);
            }
            ensureColumnsForTable();
            renderTableMode();
            scheduleSyncToHost();
            dialog.remove();
        });
        btnRow.appendChild(cancelBtn);
        btnRow.appendChild(addBtn);
        dialog.appendChild(btnRow);

        document.body.appendChild(dialog);
        setTimeout(function () { nameInput.focus(); }, 0);

        nameInput.addEventListener('keydown', function (e) {
            if (e.key === 'Enter') { addBtn.click(); }
            else if (e.key === 'Escape') { dialog.remove(); }
        });
        // Esc はダイアログのどこに focus があっても閉じる（選べる相手が無いときの「追加」は focus を動かさない）
        dialog.addEventListener('keydown', function (e) {
            if (e.key === 'Escape' && !e.isComposing) { e.preventDefault(); dialog.remove(); }
        });
    }

    /**
     * Phase F1.5: flat DOM 単一描画パス
     *
     * 各 visible node を parentEl (= .outliner-tree もしくは fragment) の直接子として配置。
     * indent は createNodeElement 内の .outliner-node-indent (width: depth * 24px) で表現。
     *
     * - 検索結果フィルタを尊重 (currentSearchResult があれば該当 node のみ描画)
     * - node.collapsed は **子を再帰しない** ことで実現 (子 row が DOM に存在しない)
     */
    function renderNodes(nodeIds, parentEl, depth, searchQuery) {
        if (!nodeIds || nodeIds.length === 0) return;
        for (var i = 0; i < nodeIds.length; i++) {
            var nodeId = nodeIds[i];
            var node = model.getNode(nodeId);
            if (!node) continue;

            // 検索結果フィルタ
            if (currentSearchResult && !currentSearchResult.has(nodeId)) {
                continue;
            }
            // タスクモード active filter: checked=true 行は枝ごとスキップ
            if (isHiddenByTaskFilter(nodeId)) continue;

            var nodeEl = createNodeElement(node, depth, searchQuery);
            parentEl.appendChild(nodeEl);

            // 子: collapsed なら描画しない、検索結果フィルタ中はそのままフィルタを通す
            if (node.children && node.children.length > 0 && !node.collapsed) {
                renderNodes(node.children, parentEl, depth + 1, searchQuery);
            }
        }
    }

    /** フォーカスモード用: マッチノードの祖先パンくずを生成 */
    function createFocusAncestryBreadcrumb(nodeId) {
        var node = model.getNode(nodeId);
        if (!node || !node.parentId) return null;
        var ancestors = [];
        var cur = model.getNode(node.parentId);
        var stopId = (currentScope.type === 'subtree') ? currentScope.rootId : null;
        while (cur) {
            ancestors.unshift(cur);
            if (stopId && cur.id === stopId) break;
            cur = cur.parentId ? model.getNode(cur.parentId) : null;
        }
        if (ancestors.length === 0) return null;
        var breadcrumbEl = document.createElement('div');
        breadcrumbEl.className = 'outliner-focus-ancestry';
        for (var i = 0; i < ancestors.length; i++) {
            if (i > 0) {
                var sep = document.createElement('span');
                sep.className = 'outliner-focus-ancestry-sep';
                sep.textContent = ' \u203A ';
                breadcrumbEl.appendChild(sep);
            }
            var item = document.createElement('span');
            item.className = 'outliner-focus-ancestry-item';
            var text = (ancestors[i].text || '').replace(/[*_~`]+/g, '').slice(0, 30);
            item.textContent = text || '(empty)';
            item.title = ancestors[i].text || '';
            breadcrumbEl.appendChild(item);
        }
        return breadcrumbEl;
    }

    /** フォーカスモード: マッチノードを頂点として、その子孫のみ表示 (flat) */
    function renderFocusNodes(parentEl, searchQuery) {
        // マッチノード（子孫でも祖先でもなく、直接マッチしたもの）を検索で再判定
        var query = OutlinerSearch.parseQuery(searchInput.value || '');
        if (!query) { return; }
        // スコープを考慮した候補ノード（scope-in時はスコープ内のみ）
        var allNodeIds = (currentScope.type === 'subtree' && currentScope.rootId)
            ? [currentScope.rootId].concat(model.getDescendantIds(currentScope.rootId))
            : Object.keys(model.nodes);
        var directMatches = [];
        for (var i = 0; i < allNodeIds.length; i++) {
            var nid = allNodeIds[i];
            if (searchEngine._matches(nid, query)) {
                directMatches.push(nid);
            }
        }
        // 各マッチノードを頂点 (depth=0) として描画 + 子孫を parentEl 直下に並べる (flat)
        for (var m = 0; m < directMatches.length; m++) {
            var matchId = directMatches[m];
            var node = model.getNode(matchId);
            if (!node) { continue; }
            // 祖先パンくず表示（ノード要素の前）
            var ancestryEl = createFocusAncestryBreadcrumb(matchId);
            if (ancestryEl) {
                parentEl.appendChild(ancestryEl);
            }
            var nodeEl = createNodeElement(node, 0, searchQuery);
            parentEl.appendChild(nodeEl);
            // 子孫を通常描画 (フィルタなし、全子を表示)
            if (node.children && node.children.length > 0) {
                renderFocusChildren(node.children, parentEl, 1, searchQuery);
            }
        }
    }

    /** フォーカスモード用: 子孫を全て表示 (検索フィルタなし、flat) */
    function renderFocusChildren(nodeIds, parentEl, depth, searchQuery) {
        for (var i = 0; i < nodeIds.length; i++) {
            var nodeId = nodeIds[i];
            var node = model.getNode(nodeId);
            if (!node) { continue; }
            var nodeEl = createNodeElement(node, depth, searchQuery);
            parentEl.appendChild(nodeEl);
            // collapsed 親の子は描画しない
            if (node.children && node.children.length > 0 && !node.collapsed) {
                renderFocusChildren(node.children, parentEl, depth + 1, searchQuery);
            }
        }
    }

    function createNodeElement(node, depth, searchQuery) {
        var el = document.createElement('div');
        el.className = 'outliner-node';
        el.dataset.id = node.id;
        el.dataset.depth = depth;
        if (node.checked !== null && node.checked !== undefined) {
            el.dataset.checked = String(node.checked);
        }
        if (focusedNodeId === node.id) {
            el.classList.add('is-focused');
        }
        // 2026-09-04（ユーザー実機 rc.4）: 再描画で選択ハイライトを落とさない。selectedNodeIds は残るのに
        // `.is-selected` は付け直されず、host の updateData 等で renderTree が走ると cmd+click の選択が
        // 見えなくなっていた（table cell 側 :2506 は既に付け直していた = 面差）。
        if (selectedNodeIds && selectedNodeIds.has(node.id)) {
            el.classList.add('is-selected');
        }
        // 直接マッチしたノードのみハイライト
        if (searchQuery && currentSearchResult && searchEngine._matches(node.id, searchQuery)) {
            el.classList.add('is-search-match');
        }

        // インデント
        var indentEl = document.createElement('div');
        indentEl.className = 'outliner-node-indent';
        indentEl.style.width = (depth * INDENT_PX) + 'px';
        el.appendChild(indentEl);

        // Scope Inボタン（ホバー時に表示）
        var scopeBtn = document.createElement('div');
        scopeBtn.className = 'outliner-scope-btn';
        scopeBtn.innerHTML = '<svg xmlns="http://www.w3.org/2000/svg" width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="8"/><line x1="12" y1="2" x2="12" y2="6"/><line x1="12" y1="18" x2="12" y2="22"/><line x1="2" y1="12" x2="6" y2="12"/><line x1="18" y1="12" x2="22" y2="12"/></svg>';
        scopeBtn.addEventListener('click', function(e) {
            e.stopPropagation();
            setScope({ type: 'subtree', rootId: node.id });
        });
        el.appendChild(scopeBtn);

        // バレット
        var bulletEl = document.createElement('div');
        bulletEl.className = 'outliner-bullet';
        var hasChildren = (node.children && node.children.length > 0);
        bulletEl.dataset.hasChildren = hasChildren;
        if (node.collapsed) {
            bulletEl.dataset.collapsed = 'true';
            if (hasChildren) {
                var countEl = document.createElement('span');
                countEl.className = 'outliner-child-count';
                countEl.textContent = String(node.children.length);
                bulletEl.appendChild(countEl);
            }
        }
        bulletEl.addEventListener('click', function(e) {
            if (e.altKey) {
                setScope({ type: 'subtree', rootId: node.id });
            } else {
                toggleCollapse(node.id);
            }
        });
        // D&D: バレットからドラッグ開始
        bulletEl.draggable = true;
        bulletEl.style.cursor = 'grab';
        bulletEl.addEventListener('dragstart', function(e) {
            e.stopPropagation();
            dragState = { nodeId: node.id, nodeEl: el };
            el.classList.add('is-dragging');
            // v0.207.77: Notes panel への drop (Feature B) は 'copy' を使うため
            // 'copyMove' にしないと dropEffect 不一致で drop がキャンセルされる
            e.dataTransfer.effectAllowed = 'copyMove';
            e.dataTransfer.setData('text/plain', node.id);
            // 2026-08-05 の「bullet はノード並べ替え + subtree 移動専用」という分離は
            // **ADRL-0107（sprint 20260901-075849）で撤廃した**（FR-NDA-01）。
            // bullet drag でも node 自身の添付（md page / file / 直付き画像）を運ぶ:
            // 小さなアイコンを狙わないと添付を動かせないのが不便というユーザー要望。
            // 意味論は **drop 先で決まる**（note ツリー = 添付優先 / outliner 内 = subtree 優先）ので、
            // 送り手は subtree payload と添付 payload の**両方を常に積む**。
            // node-move-to-other-outliner: notes モードなら全 node（page 有無問わず）で
            // サブツリー移動用 MIME を載せる。実体は host が src .out（flush 済み disk）から解決（案B）。
            // FR-MMD-01（裁定 R36）: subtree payload（複数選択なら nodeIds 併載）と
            // 添付 payload（FR-NDA-01/03 / ADRL-0107: node 自身のみ・子孫は含めない）を
            // mindmap の node box drag と**同じ関数**で作る。
            var dragPayloads = buildNodeDragPayloads(node);
            for (var dpi = 0; dpi < dragPayloads.length; dpi++) {
                try { e.dataTransfer.setData(dragPayloads[dpi].mime, dragPayloads[dpi].data); } catch (err) { /* ignore */ }
            }
        });
        bulletEl.addEventListener('dragend', function() {
            if (dragState) {
                dragState.nodeEl.classList.remove('is-dragging');
                dragState = null;
            }
            removeDropIndicator();
        });
        el.appendChild(bulletEl);

        // チェックボックス (タスクノード)
        if (node.checked !== null && node.checked !== undefined) {
            var cbWrap = document.createElement('div');
            cbWrap.className = 'outliner-checkbox';
            var cb = document.createElement('input');
            cb.type = 'checkbox';
            cb.checked = !!node.checked;
            cb.addEventListener('change', function() {
                saveSnapshot();
                node.checked = cb.checked;
                el.dataset.checked = String(cb.checked);
                // active filter で checked=true なら即非表示 (枝ごと)
                if (model.taskFilter === 'active' && cb.checked) {
                    renderTree();
                }
                scheduleSyncToHost();
            });
            cbWrap.appendChild(cb);
            el.appendChild(cbWrap);
        }

        // ページアイコン
        if (node.isPage) {
            var pageIcon = document.createElement('div');
            pageIcon.className = 'outliner-page-icon';
            pageIcon.textContent = '\uD83D\uDCC4'; // 📄
            pageIcon.addEventListener('click', function(e) {
                e.stopPropagation();
                // FR-CT-03 rev2（ADRL-0112）: **cmd/ctrl+shift+click** → 新規タブ（pageId のみ送る。パス解決は host）。
                // cmd/ctrl 単独は下の通常 open（sidepanel）へ落ちる（裁定 R13 — 何も起きない面を作らない）。
                if ((e.metaKey || e.ctrlKey) && e.shiftKey) {
                    if (node.isPage && node.pageId && host.openPageInTab) {
                        host.openPageInTab(node.id, node.pageId);
                    }
                    return;
                }
                openPage(node.id);
            });
            // 2026-08-05: page md → Notes tree D&D（Feature B）は 📄 アイコンを掴む
            //（md editor の subpage アイコン D&D と同 UX。bullet は並べ替え/subtree 移動専用に分離）。
            if (isNotesMode() && node.pageId) {
                pageIcon.draggable = true;
                pageIcon.style.cursor = 'grab';
                pageIcon.addEventListener('dragstart', function(e) {
                    e.stopPropagation(); // bullet/node の dragstart（並べ替え）に流さない
                    // dragState は張らない（ツリー内並べ替えの indicator を出さない）
                    e.dataTransfer.effectAllowed = 'copyMove';
                    try {
                        e.dataTransfer.setData('application/x-fractal-out-node-page', JSON.stringify({
                            outFileKey: currentOutFileKey,
                            nodeId: node.id,
                            pageId: node.pageId,
                            title: node.text || '',
                        }));
                    } catch (err) { /* ignore */ }
                    // 2026-09-04: 複数選択中の icon drag は選択集合全体の添付も運ぶ（受け手は添付 payload を最優先）
                    setMultiSelectAssetsPayload(e, node);
                });
                pageIcon.addEventListener('dragend', function() {
                    removeDropIndicator();
                });
            }
            el.appendChild(pageIcon);
        }

        // キャンバスのアイコン（spec 20261208-1235-canvas-as-attachment D5 / D7 — ページのノードと同じ形。欄 canvasId）。
        // クリック・Cmd(Ctrl) 単独のクリック = 今のタブ（戻るで outliner へ）/ Cmd(Ctrl)+Shift+クリック・中ボタン = 新しいタブ
        // （2026-12-13 の改め — 📄・📎 のアイコンと同じ FR-CT-03 rev2 / ADRL-0112 の修飾）。
        // アイコンを掴む D&D = x-fractal-out-node-canvas（ツリー・md へ — page の 📄 と同じ）
        var nodeCanvasId = OutlinerModel.canvasIdOf(node);
        if (nodeCanvasId && !node.isPage) {
            var canvasIcon = document.createElement('div');
            canvasIcon.className = 'outliner-canvas-icon';
            canvasIcon.innerHTML = CANVAS_ICON_SVG;   // 固定の svg（中身の文字を入れない）
            canvasIcon.setAttribute('title', i18n.outlinerOpenCanvas || 'Open Canvas');
            canvasIcon.addEventListener('click', function(e) {
                e.stopPropagation();
                e.preventDefault();
                openNodeCanvas(node.id, (e.metaKey || e.ctrlKey) && e.shiftKey);
            });
            canvasIcon.addEventListener('mousedown', function(e) { if (e.button === 1) { e.preventDefault(); } });
            canvasIcon.addEventListener('auxclick', function(e) {
                if (e.button !== 1) { return; }
                e.stopPropagation();
                e.preventDefault();
                openNodeCanvas(node.id, true);
            });
            if (isNotesMode()) {
                canvasIcon.draggable = true;
                canvasIcon.style.cursor = 'grab';
                canvasIcon.addEventListener('dragstart', function(e) {
                    e.stopPropagation(); // bullet/node の dragstart（並べ替え）に流さない
                    e.dataTransfer.effectAllowed = 'copyMove';
                    try {
                        e.dataTransfer.setData('application/x-fractal-out-node-canvas', JSON.stringify({
                            outFileKey: currentOutFileKey,
                            nodeId: node.id,
                            canvasId: OutlinerModel.canvasIdOf(node),
                            title: node.text || '',
                        }));
                    } catch (err) { /* ignore */ }
                    // 添付 payload（kind 'canvas'）も積む — ツリーの行・余白・フォルダの中は添付の道（notesRegisterNodeAssets）で受ける。
                    // 複数選択中は選択集合全体（page の 📄 と同じ関数）
                    setIconAssetsPayload(e, node);
                });
                canvasIcon.addEventListener('dragend', function() {
                    removeDropIndicator();
                });
            }
            el.appendChild(canvasIcon);
        }

        // ファイルアイコン
        if (node.filePath) {
            var fileIcon = document.createElement('div');
            fileIcon.className = 'outliner-file-icon';
            // 拡張子別アイコン（2026-08-23 — 表示のみ。写像は MarkdownLinkParser.fileIconGlyph が単一真実）
            fileIcon.textContent = (typeof MarkdownLinkParser !== 'undefined' && MarkdownLinkParser.fileIconGlyph)
                ? MarkdownLinkParser.fileIconGlyph(node.filePath) : '\uD83D\uDCCE'; // 📎
            fileIcon.addEventListener('click', function(e) {
                e.stopPropagation();
                // FR-ONT-02 / FR-CT-03 rev2（ADRL-0112）: cmd/ctrl+shift+click → 新規タブ（nodeId のみ送る）。
                // cmd/ctrl 単独は従来どおり通常 open（viewer / OS 既定アプリ）。
                if ((e.metaKey || e.ctrlKey) && e.shiftKey) {
                    if (host && typeof host.openNodeFileInTab === 'function') {
                        host.openNodeFileInTab(node.id);
                        return;
                    }
                }
                openAttachedFileFromNode(node.id);
            });
            // FR-TF-05b (§4e :96): file 添付 node の 📎 アイコン → Notes ツリーへ D&D（所有移し替え）。
            //   掴みは bullet（並べ替え/subtree 移動）と分離し、📎 は file 専用 MIME のみ載せる。
            //   payload は outFileKey + nodeId のみ（NFR-TF-02: 絶対パス/実体パスを載せない。
            //   host が src .out（flush 済み disk）から filePath を解決する）。
            if (isNotesMode()) {
                fileIcon.draggable = true;
                fileIcon.style.cursor = 'grab';
                fileIcon.addEventListener('dragstart', function(e) {
                    e.stopPropagation(); // bullet/node の dragstart（並べ替え）に流さない
                    e.dataTransfer.effectAllowed = 'copyMove';
                    try {
                        e.dataTransfer.setData('application/x-fractal-out-node-file', JSON.stringify({
                            outFileKey: currentOutFileKey,
                            nodeId: node.id,
                        }));
                    } catch (err) { /* ignore */ }
                    // 2026-09-04: 複数選択中の icon drag は選択集合全体の添付も運ぶ（受け手は添付 payload を最優先）
                    setMultiSelectAssetsPayload(e, node);
                    // §4h: one-shot drag-session state（bullet の is-dragging と対称）。dragend で必ず clear。
                    fileIcon.classList.add('outliner-file-icon-dragging');
                });
                fileIcon.addEventListener('dragend', function() {
                    fileIcon.classList.remove('outliner-file-icon-dragging');
                    removeDropIndicator();
                });
            }
            el.appendChild(fileIcon);
        }

        // テキスト
        var textEl = document.createElement('div');
        textEl.className = 'outliner-text';
        textEl.contentEditable = 'true';
        textEl.spellcheck = false;
        textEl.innerHTML = renderInlineText(node.text);
        textEl.dataset.nodeId = node.id;

        // FR-TH-04（★手動テスト起因 code_fix）: この focus セッションで text が実編集されたか。
        // Cmd+Enter/クリック等で「編集せず blur」した時に page md H1 を上書きしないためのガード。
        var _textDirty = false;

        textEl.addEventListener('focus', function() {
            _textDirty = false; // focus のたびにリセット（未編集で blur したら同期しない）
            clearImageSelection();
            setFocusedNode(node.id);
            // 編集モードに切替: マーカーを生テキストで表示 (フォーマットは非適用)
            var sourceText = node.text || '';
            var renderedOff = getCursorOffset(textEl);
            textEl.innerHTML = renderEditingText(sourceText);
            if (renderedOff > 0) {
                var sourceOff = renderedOffsetToSource(sourceText, renderedOff);
                setCursorAtOffset(textEl, sourceOff);
            }
        });
        textEl.addEventListener('blur', function() {
            // 表示モードに切替: フルフォーマット適用
            textEl.innerHTML = renderInlineText(node.text || '');
            // FR-TH-04: page node の text を「実編集した時だけ」確定として H1 に同期。
            // 未編集の blur（Cmd+Enter で開く / クリックで外す等）では上書きしない。
            if (_textDirty) {
                _textDirty = false;
                syncPageH1FromNodeText(node.id);
            }
        });

        textEl.addEventListener('mousedown', function(e) {
            // リンククリック: blur状態のノードの<a>タグをクリックでリンクを開く
            if (focusedNodeId !== node.id && !e.shiftKey) {
                var a = e.target.closest ? e.target.closest('a') : null;
                if (a && a.getAttribute('href')) {
                    e.preventDefault();
                    e.stopPropagation();
                    host.openLink(a.getAttribute('href'));
                    return;
                }
            }
            if ((e.metaKey || e.ctrlKey) && !e.shiftKey && e.button === 0) {
                // Cmd/Ctrl+Click: 単品トグル選択（2026-09-04 ユーザー裁定 — note tree / linkedfd と同型・ADRL-0111）。
                // 編集フォーカスは動かさない（preventDefault で caret 移動を止める）。anchor はトグルした node へ。
                // 注: 通常はここへ来ない — FR-MSC-01 で treeEl の capture mousedown が先に
                // 同じトグルを行い stopPropagation する（行のどこでも効かせるため）。
                // ここは treeEl 経路を通らない場合（旧経路 / 単体テスト）の fallback。
                e.preventDefault();
                toggleNodeSelection(node.id);
                return;
            }
            if (e.shiftKey && focusedNodeId && focusedNodeId !== node.id) {
                // Shift+Click: 範囲選択
                e.preventDefault();
                if (!selectionAnchorId) { selectionAnchorId = focusedNodeId; }
                selectRange(selectionAnchorId, node.id);
            } else if (!e.shiftKey) {
                // 通常クリック: 選択クリア（右クリック時は選択を維持）
                if (e.button !== 2 || selectedNodeIds.size === 0) {
                    clearSelection('plain-mousedown-on-text');
                }
            }
        });

        // リンクのデフォルト動作を防止（VSCode webviewがリンクを二重に開くのを防ぐ）
        textEl.addEventListener('click', function(e) {
            var a = e.target.closest ? e.target.closest('a') : null;
            if (a) {
                e.preventDefault();
                e.stopPropagation();
            }
        });

        // タグダブルクリック検索
        textEl.addEventListener('dblclick', function(e) {
            var tag = e.target.closest('.outliner-tag');
            if (tag) {
                e.preventDefault();
                e.stopPropagation();
                pushNavState();
                isNavigating = true;
                searchInput.value = tag.textContent;
                executeSearch();
                isNavigating = false;
                updateNavButtons();
                // searchInput.value を直接代入した時は input event が発火しないため、
                // クリアボタンの表示更新を明示的に呼ぶ
                updateSearchClearButton();
                searchInput.focus();
            }
        });

        // FR-OSM-04 / ADRL-0114: 選択モードでは **text を挿入する入力をすべて抑止**する。
        // keydown の printable ゲートだけでは **IME 合成が止まらない**（合成確定のテキストは
        // keydown ではなく composition / beforeinput 経路で入る）。
        // `insertFromPaste` は除外する — cmd+v は既存の paste ハンドラ（選択 node の置換 = `:5061` 系）が
        // 担う契約なので、ここで潰すと選択モードの cmd+v が無反応になる（HM-1 と対）。
        textEl.addEventListener('beforeinput', function (e) {
            if (!isSelectMode()) { return; }
            var t = e.inputType || '';
            if (t === 'insertFromPaste' || t === 'insertFromPasteAsQuotation') { return; }
            if (t.indexOf('insert') === 0 || t === 'insertCompositionText') {
                e.preventDefault();
            }
        });

        var isComposing = false;
        textEl.addEventListener('compositionstart', function() { isComposing = true; });
        textEl.addEventListener('compositionend', function() {
            isComposing = false;
            // IME確定後に編集モード再描画 (タグのみ)
            var plainText = getPlainText(textEl);
            model.updateText(node.id, plainText);
            var off = getCursorOffset(textEl);
            textEl.innerHTML = renderEditingText(plainText);
            setCursorAtOffset(textEl, off);
            scheduleSyncToHost();
            // FR-TH-04: IME 確定は実編集 → page node なら page md H1 に同期
            _textDirty = true;
            syncPageH1FromNodeText(node.id);
        });
        textEl.addEventListener('input', function() {
            _textDirty = true; // 実編集フラグ（blur で H1 同期の可否を決める）
            var plainText = getPlainText(textEl);
            model.updateText(node.id, plainText);
            if (!isComposing) {
                // 編集モード再描画 (タグのみハイライト、マーカーは生表示)
                var off = getCursorOffset(textEl);
                textEl.innerHTML = renderEditingText(plainText);
                setCursorAtOffset(textEl, off);
            }
            saveSnapshotDebounced();
            scheduleSyncToHost(isComposing ? { composing: true } : undefined);
        });

        textEl.addEventListener('paste', function(e) {
            handleNodePaste(e, node.id, textEl);
        });

        textEl.addEventListener('keydown', function(e) {
            handleNodeKeydown(e, node.id, textEl);
        });

        // コンテンツラッパー (テキスト + サブテキスト)
        var contentEl = document.createElement('div');
        contentEl.className = 'outliner-node-content';
        contentEl.appendChild(textEl);

        // サブテキスト
        var subtextEl = document.createElement('div');
        subtextEl.className = 'outliner-subtext';
        subtextEl.dataset.nodeId = node.id;
        if (node.subtext) {
            subtextEl.classList.add('has-content');
            subtextEl.textContent = getSubtextPreview(node.subtext);
        }

        subtextEl.addEventListener('focus', function() {
            // 編集モード: 全文表示
            subtextEl.classList.add('is-editing');
            subtextEl.classList.add('has-content');
            subtextEl.textContent = node.subtext || '';
        });

        subtextEl.addEventListener('blur', function() {
            // モデル更新
            var raw = getSubtextPlainText(subtextEl);
            model.updateSubtext(node.id, raw);
            // 省略表示に切替
            subtextEl.classList.remove('is-editing');
            if (raw) {
                subtextEl.classList.add('has-content');
                subtextEl.textContent = getSubtextPreview(raw);
            } else {
                subtextEl.classList.remove('has-content');
                subtextEl.textContent = '';
            }
            scheduleSyncToHost();
        });

        subtextEl.addEventListener('input', function() {
            // リアルタイムでモデル更新
            var raw = getSubtextPlainText(subtextEl);
            model.updateSubtext(node.id, raw);
            saveSnapshotDebounced();
            scheduleSyncToHost();
        });

        subtextEl.addEventListener('keydown', function(e) {
            handleSubtextKeydown(e, node.id, subtextEl, textEl);
        });

        contentEl.appendChild(subtextEl);

        // 画像サムネイル行
        var imagesEl = document.createElement('div');
        imagesEl.className = 'outliner-images';
        imagesEl.dataset.nodeId = node.id;
        if (node.images && node.images.length > 0) {
            renderNodeImages(imagesEl, node);
        }
        contentEl.appendChild(imagesEl);

        el.appendChild(contentEl);

        // D&D: ノード要素にドロップターゲットイベント
        el.addEventListener('dragover', function(e) {
            // FR-TF-14 (§4i(3) 2026-08-10): ツリー md/file item の drag も node 上では
            // Files D&D と同じ補助線（before/after/child）を出す（zone 点線と共存）。
            // drop 側（capture handler :1197）が同じしきい値で位置解決する = 表示=挿入の一致。
            // spec 20261207-0012: リンクだけの D&D（検索結果のファイル名）も同じ補助線（中央 = そのノードの文字へ）
            if (isTreeMdDragEvent(e) || isTreeFileDragEvent(e) || isTreeCanvasDragEvent(e) || isMdFileLinkDragEvent(e) || isMdSubpageDragEvent(e) || isLinkOnlyDragEvent(e)) {
                e.preventDefault();
                e.dataTransfer.dropEffect = 'copy';
                var rectT = el.getBoundingClientRect();
                var yT = e.clientY - rectT.top;
                var hT = rectT.height;
                if (yT < hT * 0.25) showDropIndicator(el, 'before', e.clientX);
                else if (yT > hT * 0.60) showDropIndicator(el, 'after', e.clientX);
                else showDropIndicator(el, 'child', e.clientX);
                return;
            }
            // Files D&D (Finder or VSCode Explorer) has priority
            if (isAnyFilesDragEvent(e) || isFolderViewEntryDragEvent(e)) {   // 2026-09-05 R28: linkedfd entry も同じ位置 UX
                e.preventDefault();
                e.dataTransfer.dropEffect = 'copy';
                var rect = el.getBoundingClientRect();
                var y = e.clientY - rect.top;
                var h = rect.height;
                // sprint 20260802-010347 再オープン② (TASK-06): clientX による depth 選択が効く
                // after 帯を「下端 25%」→「下端 40%」(y>h*0.60) に拡大。純粋な左右移動で薄い帯から
                // 外れ clientX が無視される反応性問題を緩和。before(<0.25)/child は帯境界のみ移動。
                // dragover と drop で同じしきい値（0.60）を全経路対称に使う（表示=挿入の一致）。
                if (y < h * 0.25) showDropIndicator(el, 'before', e.clientX);
                else if (y > h * 0.60) showDropIndicator(el, 'after', e.clientX);
                else showDropIndicator(el, 'child', e.clientX);
                return;
            }
            // Existing node reorder D&D
            if (!dragState) { return; }
            e.preventDefault();
            e.dataTransfer.dropEffect = 'move';

            var targetId = el.dataset.id;
            // FR-OMV-02.3: 複数選択なら**全 root**に対して判定する（1 件でも不正なら受け付けない）
            if (internalMoveRejected(targetId, internalMoveIds(dragState.nodeId))) {
                e.dataTransfer.dropEffect = 'none';
                removeDropIndicator();
                return;
            }

            var rect = el.getBoundingClientRect();
            var y = e.clientY - rect.top;
            var h = rect.height;
            if (y < h * 0.25) {
                showDropIndicator(el, 'before', e.clientX);
            } else if (y > h * 0.60) {
                showDropIndicator(el, 'after', e.clientX);
            } else {
                showDropIndicator(el, 'child', e.clientX);
            }
        });
        el.addEventListener('dragleave', function(e) {
            if (el.contains(e.relatedTarget)) { return; }
            removeDropIndicator();
        });
        el.addEventListener('drop', function(e) {
            e.preventDefault();
            e.stopPropagation();
            // Files D&D: distinguish Finder vs VSCode Explorer
            if (isFilesDragEvent(e)) {
                // Finder path
                clearDropZoneHighlight();
                var rect = el.getBoundingClientRect();
                var y = e.clientY - rect.top;
                var h = rect.height;
                var pos = (y < h * 0.25) ? 'before' : (y > h * 0.60) ? 'after' : 'child';
                var targetId = el.dataset.id;
                removeDropIndicator();
                handleFilesDrop(e, targetId, pos, fileDropImageMode(pos));   // spec 20261207-0013（capture の経路と同じ）
                return;
            }
            if (isVscodeUriDragEvent(e)) {
                // VSCode Explorer path (v12 拡張)
                clearDropZoneHighlight();
                var rect = el.getBoundingClientRect();
                var y = e.clientY - rect.top;
                var h = rect.height;
                var pos = (y < h * 0.25) ? 'before' : (y > h * 0.60) ? 'after' : 'child';
                var targetId = el.dataset.id;
                removeDropIndicator();
                handleVscodeUrisDrop(e, targetId, pos, fileDropImageMode(pos));
                return;
            }
            // Existing node reorder D&D
            if (!dragState) { return; }

            var targetId = el.dataset.id;
            // FR-OMV-01: 複数選択中（掴んだ node が選択に含まれる）なら選択集合の全 root を動かす。
            var moveIds = internalMoveIds(dragState.nodeId);
            // FR-OMV-02.3: 1 件でも「drop 先が自身 or その子孫」なら **drop 全体を拒否**（部分適用を作らない）
            if (internalMoveRejected(targetId, moveIds)) {
                removeDropIndicator();
                return;
            }

            var rect = el.getBoundingClientRect();
            var y = e.clientY - rect.top;
            var h = rect.height;

            // FR-OMV-02.4: snapshot は**ループの外で 1 回**（Cmd+Z 1 回で全件が戻る）
            saveSnapshot();
            var movedNodeId = dragState.nodeId;
            var targetNode = model.getNode(targetId);

            // FR-OMV-02.2: 挿入は「1 件目 = 従来の単一移動と同じ引数 / 2 件目以降 = afterId が直前に置いた id」。
            // これで選択時の可視順（selectionExportRoots の順）が保たれる。
            if (y < h * 0.25) {
                // before: targetの前に兄弟として挿入
                var info = model._getSiblingInfo(targetId);
                var afterId = info && info.index > 0 ? info.siblings[info.index - 1] : null;
                for (var bi = 0; bi < moveIds.length; bi++) {
                    model.moveNode(moveIds[bi], targetNode.parentId, bi === 0 ? afterId : moveIds[bi - 1]);
                }
            } else if (y > h * 0.60) {
                // after: sprint 20260802-010347 (FR-DII-02/03): dragover で解決済みの
                // depth 選択結果（lastDropResolution）を消費。null なら従来の一意解決。
                var resolved = consumeDropResolution(targetId, 'after');
                if (resolved && resolved.asChildOfTarget) {
                    for (var ai = 0; ai < moveIds.length; ai++) {
                        model.moveNode(moveIds[ai], targetId, ai === 0 ? null : moveIds[ai - 1]);
                    }
                    targetNode.collapsed = false;
                } else if (resolved) {
                    for (var ri = 0; ri < moveIds.length; ri++) {
                        model.moveNode(moveIds[ri], resolved.parentId, ri === 0 ? resolved.beforeId : moveIds[ri - 1]);
                    }
                } else {
                    for (var si = 0; si < moveIds.length; si++) {
                        model.moveNode(moveIds[si], targetNode.parentId, si === 0 ? targetId : moveIds[si - 1]);
                    }
                }
            } else {
                // child: targetの子の先頭に挿入
                for (var ci = 0; ci < moveIds.length; ci++) {
                    model.moveNode(moveIds[ci], targetId, ci === 0 ? null : moveIds[ci - 1]);
                }
                targetNode.collapsed = false;
            }

            dragState.nodeEl.classList.remove('is-dragging');
            dragState = null;
            removeDropIndicator();

            // FR-OMV-02.5: 選択集合は**クリアしない**（移動後も続けて D&D できる）。
            // renderTree / scheduleSyncToHost はループの外で 1 回だけ（TC-OMV-12）。
            renderTree();
            focusNode(movedNodeId);
            scheduleSyncToHost();
        });

        return el;
    }

    /** contenteditable要素から改行を正規化してプレーンテキストを取得 */
    function getSubtextPlainText(element) {
        return OutlinerCell.getSubtextPlainText(element);
    }

    /** サブテキストの省略表示テキストを生成
     * 実装は outliner-cell.js (OutlinerCell.getSubtextPreview) に分離 (TASK-A3, Phase 3 split)。
     */
    function getSubtextPreview(subtext) {
        return OutlinerCell.getSubtextPreview(subtext);
    }

    // --- 画像サムネイル (TASK-A4, Phase 4 split → OutlinerCell) ---
    // outliner.js は OutlinerCell の image helpers を host inject pattern で呼ぶ。
    // host adapter は outliner.js のローカル状態 (selectedImageInfo / imageDragState /
    // model / saveSnapshot / scheduleSyncToHost / window.__outlinerImageBaseUri) を bridge する。

    function _outlinerImageHost() {
        return {
            getImageBaseUri: function() { return window.__outlinerImageBaseUri || null; },
            getModel: function() { return model; },
            saveSnapshot: function() { saveSnapshot(); },
            scheduleSyncToHost: function() { scheduleSyncToHost(); },
            getImageDragState: function() { return imageDragState; },
            setImageDragState: function(s) { imageDragState = s; },
            getSelectedImageInfo: function() { return selectedImageInfo; },
            setSelectedImageInfo: function(s) { selectedImageInfo = s; },
            isReadOnly: function() { return false; }
        };
    }

    function resolveImageSrc(imagePath) {
        return OutlinerCell.resolveImageSrc(imagePath, window.__outlinerImageBaseUri || null);
    }

    function getImageDropIndex(container, clientX, clientY) {
        return OutlinerCell.getImageDropIndex(container, clientX, clientY);
    }

    function showImageDropIndicator(container, dropIdx) {
        return OutlinerCell.showImageDropIndicator(container, dropIdx);
    }

    function clearImageDropIndicators(container) {
        return OutlinerCell.clearImageDropIndicators(container);
    }

    function renderNodeImages(container, node) {
        return OutlinerCell.renderNodeImages(container, node, _outlinerImageHost());
    }

    function clearImageSelection() {
        return OutlinerCell.clearImageSelection(_outlinerImageHost());
    }

    function showImageOverlay(src) {
        return OutlinerCell.showImageOverlay(src);
    }

    /**
     * テキスト中のURLをMarkdownリンク形式 [URL](URL) に変換する。
     * 実装は outliner-cell.js (OutlinerCell.convertUrlsToMarkdownLinks) に分離 (TASK-A2, Phase 2 split)。
     */
    function convertUrlsToMarkdownLinks(text) {
        return OutlinerCell.convertUrlsToMarkdownLinks(text);
    }

    /**
     * リンクhrefからリンク種別のCSSクラスを返す。
     * 実装は outliner-cell.js (OutlinerCell.classifyLinkHref) に分離 (TASK-A1, Phase 1 split)。
     * この wrapper を残して既存 callsite (renderInlineText 内, ensureLinkSpans 等) は無変更。
     */
    function classifyLinkHref(href) {
        return OutlinerCell.classifyLinkHref(href);
    }

    /**
     * プレーンテキストからインラインMarkdownをHTMLに変換。
     * 実装は outliner-cell.js (OutlinerCell.renderInlineText) に分離 (TASK-A1, Phase 1 split)。
     * MarkdownLinkParser global は outliner-cell.js が直接参照する。
     */
    function renderInlineText(text) {
        return OutlinerCell.renderInlineText(text);
    }

    /**
     * ソーステキスト（マーカー付き）からマーカーを除去してレンダリング後テキストを返す。
     * 実装は outliner-cell.js (OutlinerCell.stripInlineMarkers) に分離 (TASK-A2, Phase 2 split)。
     */
    function stripInlineMarkers(text) {
        return OutlinerCell.stripInlineMarkers(text);
    }

    /**
     * 編集モード用のテキストレンダリング。
     * 実装は outliner-cell.js (OutlinerCell.renderEditingText) に分離 (TASK-A2, Phase 2 split)。
     */
    function renderEditingText(text) {
        return OutlinerCell.renderEditingText(text);
    }

/* legacy body removed in TASK-A2 (Phase 2 split → OutlinerCell)
    function _LEGACY_REMOVED_renderEditingText(text) {
        // 末尾スペースをNBSPに変換 (' ' replacement)
        // legacy NBSP replace removed
        return html;
    }
*/

    /**
     * レンダリング後テキストのオフセットをソーステキストのオフセットに変換する。
     * 実装は outliner-cell.js (OutlinerCell.renderedOffsetToSource) に分離 (TASK-A2, Phase 2 split)。
     */
    function renderedOffsetToSource(sourceText, renderedOffset) {
        return OutlinerCell.renderedOffsetToSource(sourceText, renderedOffset);
    }

    /**
     * ソーステキストのオフセットをレンダリング後テキストのオフセットに変換する。
     * 実装は outliner-cell.js (OutlinerCell.sourceOffsetToRendered) に分離 (TASK-A2, Phase 2 split)。
     */
    function sourceOffsetToRendered(sourceText, sourceOffset) {
        return OutlinerCell.sourceOffsetToRendered(sourceText, sourceOffset);
    }

    /**
     * レンダリング後テキストの各位置がソーステキストのどの位置に対応するかのマップを構築。
     * 実装は outliner-cell.js (OutlinerCell.buildRenderedToSourceMap) に分離 (TASK-A2, Phase 2 split)。
     */
    function buildRenderedToSourceMap(sourceText, renderedText) {
        return OutlinerCell.buildRenderedToSourceMap(sourceText, renderedText);
    }

    /** contenteditable からプレーンテキストを取得
     * 実装は outliner-cell.js (OutlinerCell.getPlainText) に分離 (TASK-A3, Phase 3 split)。
     */
    function getPlainText(el) {
        return OutlinerCell.getPlainText(el);
    }

    /** インラインフォーマット適用 (Cmd+B/I/E, Cmd+Shift+S)
     * 実装は outliner-cell.js (OutlinerCell.applyInlineFormat) に分離 (TASK-A5, Phase 5 split)。
     */
    function applyInlineFormat(nodeId, textEl, marker) {
        return OutlinerCell.applyInlineFormat({
            nodeId: nodeId,
            textEl: textEl,
            marker: marker,
            model: model,
            host: { scheduleSyncToHost: function() { scheduleSyncToHost(); } }
        });
    }

    // sprint 20260724-160000: node text の選択に文字色を適用 / 除去（hex=null で除去）。
    // 再オープン②(TASK-13): offsets = { start, end }（source offset）が渡されればその範囲だけ着色、
    // null なら node text 全体（選択なし右クリック経路）。
    function applyTextColor(nodeId, textEl, hex, offsets) {
        return OutlinerCell.applyTextColor({
            nodeId: nodeId,
            textEl: textEl,
            hex: hex,
            offsets: (offsets && typeof offsets.start === 'number') ? offsets : null,
            model: model,
            host: { scheduleSyncToHost: function() { scheduleSyncToHost(); } }
        });
    }

    // --- カーソル操作 (TASK-A3, Phase 3 split → OutlinerCell.setCursor / getCursor) ---

    function setCursorToEnd(el) {
        return OutlinerCell.setCursorToEnd(el);
    }

    function setCursorToStart(el) {
        return OutlinerCell.setCursorToStart(el);
    }

    function setCursorAtOffset(el, offset) {
        return OutlinerCell.setCursorAtOffset(el, offset);
    }

    function getCursorOffset(el) {
        return OutlinerCell.getCursorOffset(el);
    }

    /** el (contenteditable) 内の現在の Selection の範囲を { start, end } で返す。
     * 実装は outliner-cell.js (OutlinerCell.getCursorRange) に分離 (TASK-A3, Phase 3 split)。
     */
    function getCursorRange(el) {
        return OutlinerCell.getCursorRange(el);
    }

    // --- フォーカス管理 ---

    /** Phase F2: table mode で row 全体 (text/multiselect/date cell) に class を toggle */
    function toggleRowCellsClass(nodeId, cls, add) {
        if (!treeEl || !nodeId) return;
        var cells = treeEl.querySelectorAll(
            '.outliner-cell-text[data-node-id="' + nodeId + '"], ' +
            '.outliner-cell-multiselect[data-node-id="' + nodeId + '"], ' +
            '.outliner-cell-date[data-node-id="' + nodeId + '"], ' +
            '.outliner-cell-dblink[data-node-id="' + nodeId + '"]'
        );
        for (var i = 0; i < cells.length; i++) {
            if (add) cells[i].classList.add(cls);
            else cells[i].classList.remove(cls);
        }
    }

    function setFocusedNode(nodeId) {
        if (focusedNodeId === nodeId) { return; }
        if (focusedNodeId) {
            var prevEl = treeEl.querySelector('.outliner-node[data-id="' + focusedNodeId + '"]');
            if (prevEl) {
                prevEl.classList.remove('is-focused');
                // 前ノードのsubtextをプレビュー表示に戻す
                var prevSubtext = prevEl.querySelector('.outliner-subtext');
                if (prevSubtext && !prevSubtext.classList.contains('is-editing')) {
                    var prevNode = model.getNode(focusedNodeId);
                    if (prevNode && prevNode.subtext) {
                        prevSubtext.textContent = getSubtextPreview(prevNode.subtext);
                    }
                }
            }
            toggleRowCellsClass(focusedNodeId, 'is-focused', false);
        }
        focusedNodeId = nodeId;
        var el = treeEl.querySelector('.outliner-node[data-id="' + nodeId + '"]');
        if (el) {
            el.classList.add('is-focused');
            // フォーカスしたノードのsubtextを全文表示
            var subtextEl = el.querySelector('.outliner-subtext');
            if (subtextEl && !subtextEl.classList.contains('is-editing')) {
                var focusNode = model.getNode(nodeId);
                if (focusNode && focusNode.subtext) {
                    subtextEl.textContent = focusNode.subtext;
                }
            }
        }
        toggleRowCellsClass(nodeId, 'is-focused', true);
        // spec 20261210-1832: ガントチャートの欄も同じ行（バー・行の帯）を選んだ色に
        if (typeof OutlinerGantt !== 'undefined' && OutlinerGantt.isActive()) { OutlinerGantt.setSelectedRow(nodeId); }
    }

    // --- 選択トレース（FR-MSC-02 / 裁定 R31・sprint 20260901-075849）---
    //
    // 「cmd を離すと複数選択が解除される」というユーザー報告の**機序を実機で特定**するための
    // 常時リング bufferとオーバーレイ。webview 内のどのコードが選択を落としたかを理由付きで残す。
    // 表示トグルは Cmd/Ctrl+Shift+Alt+S（既定は非表示。通常運用では見えない）。
    // 選択が空のときは keydown / keyup / mousedown を記録しない（常時 log の負荷を避ける）。
    var _selTrace = [];
    var _selTraceEl = null;
    var SEL_TRACE_MAX = 60;

    function _selTracePush(kind, detail) {
        _selTrace.push({
            t: Date.now(),
            kind: kind,
            detail: detail === undefined ? '' : String(detail),
            n: selectedNodeIds ? selectedNodeIds.size : -1
        });
        if (_selTrace.length > SEL_TRACE_MAX) { _selTrace.splice(0, _selTrace.length - SEL_TRACE_MAX); }
        _selTraceRender();
    }

    function _selTraceLine(rec) {
        var d = new Date(rec.t);
        var hh = String(d.getHours()).padStart(2, '0');
        var mm = String(d.getMinutes()).padStart(2, '0');
        var ss = String(d.getSeconds()).padStart(2, '0');
        var ms = String(d.getMilliseconds()).padStart(3, '0');
        return hh + ':' + mm + ':' + ss + '.' + ms + '  ' + rec.kind +
            (rec.detail ? ' ' + rec.detail : '') + '  → n=' + rec.n;
    }

    function _selTraceRender() {
        if (!_selTraceEl) { return; }
        var lines = _selTrace.slice(-14).map(_selTraceLine);
        _selTraceEl.textContent = 'selection trace (Cmd+Shift+Alt+S で閉じる)\n' + lines.join('\n');
    }

    function _selTraceToggle() {
        if (_selTraceEl) {
            if (_selTraceEl.parentNode) { _selTraceEl.parentNode.removeChild(_selTraceEl); }
            _selTraceEl = null;
            return false;
        }
        _selTraceEl = document.createElement('pre');
        _selTraceEl.id = 'fr-sel-trace';
        _selTraceEl.style.cssText = 'position:fixed;top:4px;right:4px;z-index:99999;margin:0;padding:6px 8px;' +
            'max-width:52ch;max-height:60vh;overflow:hidden;pointer-events:none;' +
            'font:10px/1.35 var(--fr-font-mono, monospace);white-space:pre;' +
            'background:rgba(0,0,0,0.78);color:#8ef;border:1px solid #8ef;border-radius:4px;';
        (document.body || document.documentElement).appendChild(_selTraceEl);
        _selTraceRender();
        return true;
    }

    // 文字も移動も生まない key（修飾キー単独 / lock / IME モード切替 / dead key）。
    // これらの keydown で複数選択を落とすと「cmd を離した / 英数キーを叩いた瞬間に選択が消える」に見える。
    var NON_TEXT_KEYS = {
        Meta: 1, Control: 1, Shift: 1, Alt: 1, AltGraph: 1, Super: 1, Hyper: 1, Symbol: 1, SymbolLock: 1,
        CapsLock: 1, Fn: 1, FnLock: 1, NumLock: 1, ScrollLock: 1,
        Dead: 1, Process: 1, Unidentified: 1,
        Eisu: 1, Alphanumeric: 1, KanaMode: 1, Hiragana: 1, Katakana: 1, HiraganaKatakana: 1,
        Romaji: 1, Convert: 1, NonConvert: 1, Zenkaku: 1, Hankaku: 1, ZenkakuHankaku: 1,
        Accept: 1, ModeChange: 1, GroupNext: 1, GroupPrevious: 1
    };

    /** 修飾キー / IME モードキー / lock キーの keydown か（= 選択を落としてはいけない key） */
    function isNonTextKeyEvent(e) {
        if (!e) { return false; }
        if (e.isComposing) { return true; }
        return !!NON_TEXT_KEYS[e.key];
    }

    // --- 複数ノード選択管理 ---

    /**
     * 選択モードか（ADRL-0119: 独立変数を持たず選択集合から**派生**させる純関数）。
     *
     * outliner のモードは 2 状態で全域かつ排他で、その 2 状態は選択集合の空/非空と 1:1 に対応する。
     * 派生にすることで NFR-OSM-01（選択 0 件 ⇔ caret 表示）は「維持すべき不変条件」ではなく
     * **恒真式**になる（守り忘れる余地が消える）。md エディタの表（`editor.js` の `tableSel.mode`）が
     * 独立変数なのは 3 状態 + 所属情報を持つ必然があるためで、こちらには当たらない。
     */
    function isSelectMode() {
        return !!selectedNodeIds && selectedNodeIds.size > 0;
    }

    /**
     * モードを CSS へ投影する単一関数（ADRL-0119）。コンテナ 1 クラスなので再描画に強い。
     * precedent = md 表の `table.classList.add('tbl-select-mode')`（`editor.js:4857`）。
     *
     * 🔴 呼び出し点は **3 種類**（design/system/mode-state-machine.md §1）:
     *   1. 選択集合を変える既存関数の末尾（clearSelection / clearSelectionVisual / selectRange / toggleNodeSelection）
     *   2. `selectAllNodes()` の末尾 — bulk 追加 / Set 再代入は
     *      `selectedNodeIds\.(clear|delete|add)` の grep に掛からないので明示的に呼ぶ（design-review SYS-3）
     *   3. `renderTree` の末尾（prune で選択が減るため）
     * 冪等なので余分に呼んでも害はない。
     */
    function syncSelectionModeClass() {
        if (!treeEl) { return; }
        treeEl.classList.toggle('is-select-mode', isSelectMode());
    }

    /**
     * 全 node を選択する（FR-MSEL-06 rev3 の 2 段目 / 選択モードの Cmd+A）。
     *
     * 従来は `case 'a'` にインラインで書かれていた（= `DOM-SelectAllNodes`）。named 関数に切ることで
     * 呼び出し元（Cmd+A の 3 分岐 / 将来のメニュー等）が増えても投影の配線が 1 箇所に閉じる。
     *
     * 🔴 末尾で `syncSelectionModeClass()` を**明示的に呼ぶ**（design-review SYS-3）。
     *    `selectRange` 経由で既に呼ばれてはいるが、bulk 追加や `selectedNodeIds = new Set(allIds)` 型の
     *    再代入に実装が変わると `.clear()/.delete()/.add()` の grep に掛からず
     *    「選択件数 > 0 なのに caret が見える」（INV-1 の破れ）が静かに入る。冪等なので二重呼びは無害。
     */
    function selectAllNodes() {
        var allIds = model.getFlattenedIds(true);
        if (allIds.length === 0) { return; }
        selectionAnchorId = allIds[0];
        selectRange(allIds[0], allIds[allIds.length - 1]);
        syncSelectionModeClass();
    }

    /**
     * その node の text が**すでに全選択されているか**（FR-MSEL-06 rev3 の段階判定）。
     *
     * 🔴 `textContent` の長さ比較で判定する。Range の start/end offset 比較にすると
     *    inline 要素（`<b>` / `<code>` / `<a>`）で節点が分かれた瞬間に誤判定する（TC-OSM-25 が番人）。
     * 🔴 空 node は **true**（1 段目をスキップして即 2 段目へ昇格）。さもないと
     *    `selectNodeTextAll` が何も選択できず「何回押しても昇格しない」状態になる（TC-OSM-24 が番人）。
     */
    function isNodeTextFullySelected(textEl) {
        if (!textEl) { return false; }
        var len = (textEl.textContent || '').length;
        if (len === 0) { return true; }
        var sel = window.getSelection();
        if (!sel || sel.rangeCount !== 1 || sel.isCollapsed) { return false; }
        if (!textEl.contains(sel.anchorNode) || !textEl.contains(sel.focusNode)) { return false; }
        return sel.toString().length === len;
    }

    /**
     * その node の text を全選択する（FR-MSEL-06 rev3 の 1 段目）。
     * **`removeAllRanges()` だけを呼んで終わってはいけない** — 直後に `addRange` して
     * text 範囲を残すのが 1 段目の成果物（2 段目はこれを捨てる）。
     */
    function selectNodeTextAll(textEl) {
        if (!textEl) { return; }
        var sel = window.getSelection();
        if (!sel) { return; }
        var r = document.createRange();
        r.selectNodeContents(textEl);
        sel.removeAllRanges();
        sel.addRange(r);
    }

    /**
     * 選択モードで keydown をゲートする（FR-OSM-04 / ADRL-0114）。
     * **true を返したら呼び出し元（handleNodeKeydown）は即 return** する。
     * precedent = md エディタの表の `tslHandleKeydown`（`editor.js`）と同じ「true で終了」の形。
     *
     * 🔴 printable の帰結だけが precedent と**逆**（表 = 編集へ昇格 + 内容置換 / ここ = no-op）。
     *    根拠 = ADRL-0114: **outliner は既定が編集モード**（↑↓ 1 つで戻れる）ので選択モード中に
     *    文字を打つ意図がほぼ存在せず、no-op が非破壊で正しい。表は既定が選択モードなので逆になる。
     */
    function handleSelectModeKeydown(e) {
        if (!isSelectMode()) { return false; }
        // 修飾キー単体 / IME モードキー / lock キー → 素通し（選択維持 = FR-MSC-02 / 裁定 R31 の本体）
        if (isNonTextKeyEvent(e)) { return false; }
        // 修飾キー併用（cmd+c / cmd+x / cmd+v / Cmd+A / cmd+z 等）は既存経路に委譲する。
        // ここで奪うと選択モードの clipboard が全滅する（HM-1 と対）。
        if (e.metaKey || e.ctrlKey || e.altKey) { return false; }
        // printable（修飾なしの 1 文字）= **no-op**。選択も解除しない。
        if (e.key && e.key.length === 1) {
            e.preventDefault();
            return true;
        }
        return false;
    }

    /** 選択をクリアしてDOM反映（reason = 選択トレースに残す契機のラベル） */
    function clearSelection(reason) {
        if (selectedNodeIds.size > 0) { _selTracePush('clear', '(' + (reason || 'unknown') + ') ids=' + selectedNodeIds.size); }
        selectedNodeIds.forEach(function(id) {
            var el = treeEl.querySelector('.outliner-node[data-id="' + id + '"]');
            if (el) { el.classList.remove('is-selected'); }
            toggleRowCellsClass(id, 'is-selected', false);
        });
        selectedNodeIds.clear();
        selectionAnchorId = null;
        syncSelectionModeClass();
    }

    /** DOMの選択ハイライトだけクリア (anchorはリセットしない) */
    function clearSelectionVisual(reason) {
        if (selectedNodeIds.size > 0) { _selTracePush('clearVisual', '(' + (reason || 'unknown') + ') ids=' + selectedNodeIds.size); }
        selectedNodeIds.forEach(function(id) {
            var el = treeEl.querySelector('.outliner-node[data-id="' + id + '"]');
            if (el) { el.classList.remove('is-selected'); }
            toggleRowCellsClass(id, 'is-selected', false);
        });
        selectedNodeIds.clear();
        syncSelectionModeClass();
    }

    /**
     * Cmd/Ctrl+Click の単品トグル（2026-09-04・ADRL-0111）。選択に無ければ加算 / あれば除外。
     * anchor はこの node へ移す（直後の Shift+Click はここを起点に範囲を取る）。
     * テキスト範囲選択は捨てる（selectRange と同じ理由 — 残ると cmd+c がブラウザ標準に奪われる）。
     */
    function toggleNodeSelection(nodeId) {
        if (!nodeId || !model.getNode(nodeId)) { return; }
        var winSel = window.getSelection();
        if (winSel && winSel.rangeCount > 0 && !winSel.isCollapsed) { winSel.removeAllRanges(); }
        var el = treeEl.querySelector('.outliner-node[data-id="' + nodeId + '"]');
        if (selectedNodeIds.has(nodeId)) {
            selectedNodeIds.delete(nodeId);
            if (el) { el.classList.remove('is-selected'); }
            toggleRowCellsClass(nodeId, 'is-selected', false);
        } else {
            selectedNodeIds.add(nodeId);
            if (el) { el.classList.add('is-selected'); }
            toggleRowCellsClass(nodeId, 'is-selected', true);
        }
        selectionAnchorId = nodeId;
        syncSelectionModeClass();
        _selTracePush('toggle', nodeId);
    }

    /** 指定範囲のノードを選択 (fromId〜toId の表示順) */
    function selectRange(fromId, toId) {
        clearSelectionVisual('selectRange');  // anchorを維持したままビジュアルだけクリア
        // Bug 5 fix: 複数行選択モードに入る時点で contenteditable のテキスト範囲選択を解除する。
        // (テキスト範囲が残ったまま cmd+c するとブラウザ標準が走り選択テキストだけコピー
        // されてしまい、本来コピーされるべき複数ノードが clipboard に入らない症状を防ぐ)
        var winSel = window.getSelection();
        if (winSel && winSel.rangeCount > 0 && !winSel.isCollapsed) {
            winSel.removeAllRanges();
        }
        var flat = model.getFlattenedIds(true);
        var i1 = flat.indexOf(fromId);
        var i2 = flat.indexOf(toId);
        if (i1 < 0 || i2 < 0) { return; }
        var start = Math.min(i1, i2);
        var end = Math.max(i1, i2);
        for (var i = start; i <= end; i++) {
            selectedNodeIds.add(flat[i]);
            var el = treeEl.querySelector('.outliner-node[data-id="' + flat[i] + '"]');
            if (el) { el.classList.add('is-selected'); }
            toggleRowCellsClass(flat[i], 'is-selected', true);
        }
        syncSelectionModeClass();
        _selTracePush('selectRange', fromId + '..' + toId);
    }

    /**
     * 選択範囲を「子孫を含めた全ノード ID 集合」に拡張する内部ヘルパー。
     *
     * Bug fix: 折りたたまれた子ノードは visible flat list に出ないため、
     * `selectedNodeIds` には含まれていない。cut/copy で子ノードを取りこぼさない
     * ように、選択された各ノードの descendants を ID set に追加する。
     */
    function expandSelectionWithDescendants() {
        var expanded = new Set(selectedNodeIds);
        selectedNodeIds.forEach(function(id) {
            var desc = model.getDescendantIds(id);
            for (var i = 0; i < desc.length; i++) { expanded.add(desc[i]); }
        });
        return expanded;
    }

    /** 選択中ノード (子孫含む) のテキストをインデント付きで取得 (DFS 順) */
    function getSelectedText() {
        var expandedSet = expandSelectionWithDescendants();
        // skipCollapsed=false で全ノードを DFS 順に取得 → 折りたたみ子も対象
        var flat = model.getFlattenedIds(false);
        var minDepth = Infinity;
        var selectedFlat = [];
        for (var i = 0; i < flat.length; i++) {
            if (expandedSet.has(flat[i])) {
                var depth = model.getDepth(flat[i]);
                if (depth < minDepth) { minDepth = depth; }
                selectedFlat.push(flat[i]);
            }
        }
        var lines = [];
        for (var j = 0; j < selectedFlat.length; j++) {
            var node = model.getNode(selectedFlat[j]);
            if (!node) { continue; }
            var relDepth = model.getDepth(selectedFlat[j]) - minDepth;
            var indent = '';
            for (var k = 0; k < relDepth; k++) { indent += '\t'; }
            // FR-SE-03: node text 内改行（\n）は空白に潰して 1 node = 1 行を保つ
            //（この plain text は行ベースで往復する。改行を残すと外部 paste で別ノードに分裂する）
            lines.push(indent + String(node.text || '').replace(/\n/g, ' '));
        }
        return lines.join('\n');
    }

    /** 選択中ノード (子孫含む) のテキスト+ページメタデータ+collapsed 状態を取得 (DFS 順) */
    function getSelectedNodesData() {
        var expandedSet = expandSelectionWithDescendants();
        var flat = model.getFlattenedIds(false);
        var minDepth = Infinity;
        var selectedFlat = [];
        for (var i = 0; i < flat.length; i++) {
            if (expandedSet.has(flat[i])) {
                var depth = model.getDepth(flat[i]);
                if (depth < minDepth) { minDepth = depth; }
                selectedFlat.push(flat[i]);
            }
        }
        var nodes = [];
        for (var j = 0; j < selectedFlat.length; j++) {
            var nd = model.getNode(selectedFlat[j]);
            if (!nd) { continue; }
            var relDepth = model.getDepth(selectedFlat[j]) - minDepth;
            nodes.push({
                text: nd.text,
                level: relDepth,
                isPage: nd.isPage || false,
                pageId: nd.pageId || null,
                images: (nd.images && nd.images.length > 0) ? nd.images.slice() : [],
                filePath: nd.filePath || null,
                canvasId: OutlinerModel.canvasIdOf(nd),   // spec 20261208-1235-canvas-as-attachment D5 / D8
                collapsed: !!nd.collapsed,
                // Phase F2: 列値も保持 (paste 時に同一 outliner なら復元)
                columnValues: nd.columnValues ? JSON.parse(JSON.stringify(nd.columnValues)) : null,
                // spec 20261207-1301: 元の id と Gantt の依存関係（貼り付けで id が変わる — pasteNodesFromText が付け替える）
                id: nd.id,
                gantt: (nd.gantt && typeof nd.gantt === 'object') ? JSON.parse(JSON.stringify(nd.gantt)) : null
            });
        }
        return nodes;
    }

    /** 右クリック node + 全子孫を OutlinerPasteNode[] で取得 (DFS 順, root=level 0)。Export bundle 用 (FR-EB-06) */
    function getSubtreeNodesData(nodeId) {
        var expandedSet = new Set([nodeId]);
        var desc = model.getDescendantIds(nodeId);
        for (var i = 0; i < desc.length; i++) { expandedSet.add(desc[i]); }
        var flat = model.getFlattenedIds(false);
        var minDepth = Infinity;
        var selectedFlat = [];
        for (var j = 0; j < flat.length; j++) {
            if (expandedSet.has(flat[j])) {
                var d = model.getDepth(flat[j]);
                if (d < minDepth) { minDepth = d; }
                selectedFlat.push(flat[j]);
            }
        }
        var nodes = [];
        for (var k = 0; k < selectedFlat.length; k++) {
            var nd = model.getNode(selectedFlat[k]);
            if (!nd) { continue; }
            nodes.push({
                text: nd.text,
                level: model.getDepth(selectedFlat[k]) - minDepth,
                isPage: nd.isPage || false,
                pageId: nd.pageId || null,
                images: (nd.images && nd.images.length > 0) ? nd.images.slice() : [],
                filePath: nd.filePath || null,
                canvasId: OutlinerModel.canvasIdOf(nd),   // spec 20261208-1235-canvas-as-attachment D5 / D8
                // Mindmap の copy / cut・複製もこの形: 列の値（Gantt の日付）と依存関係を getSelectedNodesData と同じく運ぶ
                columnValues: nd.columnValues ? JSON.parse(JSON.stringify(nd.columnValues)) : null,
                id: nd.id,
                gantt: (nd.gantt && typeof nd.gantt === 'object') ? JSON.parse(JSON.stringify(nd.gantt)) : null
            });
        }
        return nodes;
    }

    /** HTMLクリップボードからcross-outlinerメタデータを抽出 */
    function extractOutlinerClipboardMeta(html) {
        if (!html) { return null; }
        var match = html.match(/data-outliner-clipboard="([^"]*)"/);
        if (!match) { return null; }
        try {
            return JSON.parse(decodeURIComponent(match[1]));
        } catch (e) { return null; }
    }

    /** 選択ノードデータからネストされた <ul>/<li> HTML を生成（clipboard text/html 用） */
    function buildSelectedNodesHtml(nodesData) {
        if (!nodesData || nodesData.length === 0) { return ''; }
        var esc = function(s) {
            return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
        };
        var html = '';
        var prevLevel = -1;
        for (var i = 0; i < nodesData.length; i++) {
            var level = nodesData[i].level;
            if (level > prevLevel) {
                // ネスト深化: 新しい <ul> を開く
                for (var j = prevLevel; j < level; j++) {
                    html += '<ul>';
                }
            } else if (level < prevLevel) {
                // ネスト浅化: 現在の </li> を閉じ、差分の </ul></li> を閉じる
                html += '</li>';
                for (var j = prevLevel; j > level; j--) {
                    html += '</ul></li>';
                }
            } else if (i > 0) {
                // 同レベル: 前の </li> を閉じる
                html += '</li>';
            }
            html += '<li>' + esc(nodesData[i].text);
            prevLevel = level;
        }
        // 残りのタグを閉じる
        html += '</li>';
        for (var j = prevLevel; j > 0; j--) {
            html += '</ul></li>';
        }
        html += '</ul>';
        return html;
    }

    /** クリップボードに text/plain + text/html を書き込む (cross-outlinerメタデータ埋め込み) */
    function writeClipboardWithHtml(plainText, nodesData, isCut, copyId, nodeIds) {
        var htmlText = buildSelectedNodesHtml(nodesData);
        // メタデータをHTMLに埋め込み (cross-webview paste用)。copyId(nonce) で同一コピー操作を識別。
        //
        // FR-CBD-03（sprint 20260906-095357 / DOM-ClipPayload）: `nodeIds` を **additive** に足す。
        // G（outliner → linkedfd の clipboard 複写）の受け手がこれを読んで既存 host 入口
        // `sendOutNodesToFolderLinkFromDrop` に渡す（実体は載せず識別子だけ = host が disk から解決する）。
        // 🔴 既存の paste 判定（`OutlinerClipSelect.selectClipSource`）は `copyId` + `plainText` の一致だけを
        //    見るので **このフィールドは既存経路に対して inert**（OS clipboard の text/plain は byte 不変）。
        var metaJson = JSON.stringify({
            nodes: nodesData, sourceOutFileKey: currentOutFileKey, isCut: !!isCut, copyId: copyId,
            nodeIds: Array.isArray(nodeIds) ? nodeIds : undefined,
        });
        htmlText = htmlText.replace(/^<ul>/, '<ul data-outliner-clipboard="' + encodeURIComponent(metaJson) + '">');
        // sprint 20260728-200503: write() は async — 従来の try/catch は同期例外しか捕まえず、
        // 書き込み失敗時に OS クリップボードへ「過去の cut/copy の HTML メタ」が残り、
        // 次の paste が stale メタ（isCut 等）を拾う誤判定源になっていた。
        // reject 時は writeText（プレーンのみ = メタ無し）へフォールバックし、
        // 「新メタ付き」か「新テキストのみ」のどちらかを必ず OS クリップボードに置く。
        try {
            navigator.clipboard.write([
                new ClipboardItem({
                    'text/plain': new Blob([plainText], { type: 'text/plain' }),
                    'text/html': new Blob([htmlText], { type: 'text/html' })
                })
            ]).catch(function(err) {
                console.warn('[Outliner] clipboard.write failed, falling back to plain text:', err);
                try { navigator.clipboard.writeText(plainText); } catch (e2) { /* ignore */ }
            });
        } catch (err) {
            navigator.clipboard.writeText(plainText);
        }
    }

    /** 選択中ノード (子孫含む) を削除 */
    function deleteSelectedNodes() {
        if (selectedNodeIds.size === 0) { return; }
        saveSnapshot();
        // Bug fix: 削除も descendants まで明示的に対象にして、collapsed 子の取り
        // こぼしを防ぐ。model.removeNode は内部でカスケード削除するので、本来は
        // 親だけ removeNode すれば子も消えるが、明示的に同じ拡張集合を使うこと
        // で getSelectedText/Data と挙動を完全揃える。
        var expandedSet = expandSelectionWithDescendants();
        var flat = model.getFlattenedIds(false);
        // 最初の選択ノードの前のノード (visible) にフォーカスを戻す
        var visibleFlat = model.getFlattenedIds(true);
        var firstVisibleIdx = -1;
        for (var fv = 0; fv < visibleFlat.length; fv++) {
            if (expandedSet.has(visibleFlat[fv])) { firstVisibleIdx = fv; break; }
        }
        var focusTarget = firstVisibleIdx > 0 ? visibleFlat[firstVisibleIdx - 1] : null;
        // 逆順で削除 (子→親の順)
        for (var j = flat.length - 1; j >= 0; j--) {
            if (expandedSet.has(flat[j]) && model.getNode(flat[j])) {
                model.removeNode(flat[j]);
            }
        }
        clearSelection('delete-selected-nodes');
        // スコープ対象ノードが削除された場合、ドキュメントスコープに戻す
        if (currentScope.type === 'subtree' && !model.getNode(currentScope.rootId)) {
            setScope({ type: 'document' });
        }
        renderTree();
        if (focusTarget && model.getNode(focusTarget)) {
            focusNode(focusTarget);
        } else if (model.rootIds.length > 0) {
            focusNode(model.rootIds[0]);
        }
        scheduleSyncToHost();
    }

    /** paste イベントハンドラ (keydownではなくpasteイベントで処理) */
    function handleNodePaste(e, nodeId, textEl) {
        // 画像ペースト判定（テキストより先に判定）
        if (e.clipboardData && e.clipboardData.items) {
            for (var ci = 0; ci < e.clipboardData.items.length; ci++) {
                var clipItem = e.clipboardData.items[ci];
                if (clipItem.kind === 'file' && clipItem.type.startsWith('image/')) {
                    e.preventDefault();
                    // FR-OIP-01: バブリング先の listener(stale mindmap paste 等)への防波堤
                    e.stopPropagation();
                    var imgFile = clipItem.getAsFile();
                    if (imgFile) {
                        var reader = new FileReader();
                        var capturedNodeId = nodeId;
                        reader.onload = function(ev) {
                            host.saveOutlinerImage(capturedNodeId, ev.target.result, null);
                        };
                        reader.readAsDataURL(imgFile);
                    }
                    return;
                }
            }
        }

        // ── F: linkedfd → outliner の clipboard 複写（FR-CBD-02 / DOM-OutlinerClipPaste）──
        //
        // 🔴 挿入位置は **ここ以外に無い**（HM-2）:
        //    ・上の画像分岐（stopPropagation 付き）より**後ろ** = 画像 paste は最優先で維持する
        //    ・下の `if (!clipText) { return; }` より**前** = text/plain を持たない payload が
        //      preventDefault されず生テキストとして流入するのを防ぐ
        //    ・`if (selectedNodeIds.size > 0)`（選択置換）より**前**。ただし選択モードでは
        //      **発火させない**（下記ガード）— 後ろに置くと複製要件が「選択 node 全削除」に化ける（データロス）
        // 🔴 `!isSelectMode()` ガードが必須（design-review SYS-4）: これが無いと選択モード中でも
        //    ここで発火し、FR-CBD-02 の「選択モードでは既存の選択置換が走る」（TC-CBD-08）に反する。
        // 🔴 条件不成立時は **1 行も副作用を出さない**（HM-3。preventDefault は成立時のみ）
        if (!isSelectMode()) {
            var fvClip = hasFvClipPayload(e.clipboardData);
            if (fvClip) {
                // 挿入位置は 'after'（対象 node の直後の兄弟）に固定 = D11。
                // clipboard には座標が無いので D&D の 3 帯から 1 値に固定するしかなく、
                // 既存 paste（現ノードの直後に兄弟として挿入）と一致する 'after' が唯一の整合解。
                if (applyFolderViewEntries(fvClip, nodeId, 'after')) {
                    e.preventDefault();
                    return;
                }
            }
            // W11: ツリーの cmd+c（複製）/ cmd+x（移動）→ 対象 node の直後（'after' = 上の linkedfd と同じ理由で固定）。
            // 1 回の貼り付け = notes bridge 1 回（host が Duplicate / 移動を決め、1 本の dropFilesResult で選択順に並べる）
            if (handleTreeClipPaste(e, nodeId)) { return; }
        }

        var clipText = e.clipboardData ? e.clipboardData.getData('text/plain') : '';
        if (!clipText) { return; }

        e.preventDefault();

        var node = model.getNode(nodeId);
        if (!node) { return; }

        // クリップボード源の選定 (copyId nonce による同一コピー操作判定)
        // internalClipboard は「copyId が OS crossMeta の copyId と一致する時だけ」勝つ。
        // 不一致（別のコピー操作 = OS クリップボードが新しい）なら crossMeta を優先し、
        // round-trip の stale internalClipboard シャドウを防ぐ。
        var htmlData = e.clipboardData ? e.clipboardData.getData('text/html') : '';
        var crossMeta = extractOutlinerClipboardMeta(htmlData);
        var sel = OutlinerClipSelect.selectClipSource(internalClipboard, crossMeta, clipText);
        // sel===null = クリップボードに outliner メタが無い（純粋な外部プレーンテキスト
        // paste、または plainText 不一致で内部 clip を無視）ケース。旧コードは clipNodes=null
        // のまま **早期 return せず** fall-through して pasteNodesFromText で行分割していた。
        // 早期 return は外部プレーンテキスト貼り付けを殺すので、external sentinel にフォールバック。
        if (!sel) { sel = { source: 'external', nodes: null, isCut: false, sourceOutFileKey: null }; }
        var clipNodes = sel.nodes;   // null → 下流のプレーンテキスト行分割経路へ
        var isCutPaste = clipCutAfterConsumed(sel, crossMeta);
        var clipSourceKey = sel.sourceOutFileKey || null;

        // FR-XP-02 (sprint 20260808-000219): md エディタ範囲選択 copy 由来の paste。
        // 従来 external 経路はバレット除去 + URL 変換だけで、md リンク構文
        // (![](images/x.png) / [📎 y](files/y.pdf) / [[t]](z.md)) が生テキスト node になり
        // 相対パスが dest note で解決できずリンク切れだった（handler 不在）。
        // text/x-any-md-context (source note の dir 情報) がある場合のみ host に一括解決を
        // 依頼し、pasteMdIntoOutlinerResult (確定 node 配列) を待つ。
        // context の無い純粋外部テキスト paste は従来経路のまま (NFR-XP-03)。
        if (sel.source === 'external' && e.clipboardData && typeof host.pasteMdIntoOutliner === 'function') {
            var xpMd = e.clipboardData.getData('text/x-any-md');
            var xpCtxRaw = e.clipboardData.getData('text/x-any-md-context');
            if (xpMd && xpCtxRaw) {
                var xpCtx = null;
                try { xpCtx = JSON.parse(xpCtxRaw); } catch (xpErr) { xpCtx = null; }
                if (xpCtx && xpCtx.imageDir && xpCtx.fileDir && xpCtx.mdDir) {
                    var xpIsCut = e.clipboardData.getData('text/x-any-md-iscut') === '1';
                    host.pasteMdIntoOutliner(xpMd, xpCtx, nodeId, xpIsCut);
                    return; // pasteMdIntoOutlinerResult 受信で挿入（画像 paste と同じ非同期パターン）
                }
            }
        }

        // カット消費: internalClip が採用され かつ cut の時のみ (従来と同一)
        if (sel.source === 'internal' && internalClipboard && internalClipboard.isCut) {
            internalClipboard = null;
        }

        // 複数選択時: 選択ノードを置換
        if (selectedNodeIds.size > 0) {
            saveSnapshot();
            var flat = model.getFlattenedIds(true);
            var firstIdx = -1;
            for (var fi = 0; fi < flat.length; fi++) {
                if (selectedNodeIds.has(flat[fi])) { firstIdx = fi; break; }
            }
            var insertParentId = null;
            var insertAfter = firstIdx > 0 ? flat[firstIdx - 1] : null;
            var firstSelected = flat[firstIdx];
            var firstSelNode = model.getNode(firstSelected);
            if (firstSelNode) { insertParentId = firstSelNode.parentId; }
            for (var di = flat.length - 1; di >= 0; di--) {
                if (selectedNodeIds.has(flat[di])) { model.removeNode(flat[di]); }
            }
            clearSelection('paste-replaces-selection');
            pasteNodesFromText(clipText, insertParentId, insertAfter, clipNodes, isCutPaste, clipSourceKey);
            return;
        }

        // 内部クリップボードにページノードまたは画像が含まれるか判定
        var hasMetadataInClipboard = clipNodes && clipNodes.some(function(cn) {
            return cn.isPage || (cn.images && cn.images.length > 0) || cn.filePath || !!OutlinerModel.canvasIdOf(cn);   // canvas: spec 20261208-1235
        });

        // 単一行かつメタデータなし: 現在ノードの選択範囲を置換 (or カーソル位置に挿入)
        if (!clipText.includes('\n') && !hasMetadataInClipboard) {
            saveSnapshot();
            // URLペースト自動変換: テキスト中のURLを[URL](URL)形式に変換
            var insertText = convertUrlsToMarkdownLinks(clipText);
            var curText = node.text || '';
            // Bug fix: 範囲選択 (例: ダブルクリックで全選択) があれば置換、なければカーソル位置に挿入
            var rng = getCursorRange(textEl);
            var startOff, endOff;
            if (rng) {
                startOff = rng.start;
                endOff = rng.end;
            } else {
                startOff = endOff = getCursorOffset(textEl);
            }
            var newSingleText = curText.slice(0, startOff) + insertText + curText.slice(endOff);
            model.updateText(nodeId, newSingleText);
            textEl.innerHTML = renderEditingText(newSingleText);
            setCursorAtOffset(textEl, startOff + insertText.length);
            scheduleSyncToHost();
            return;
        }

        // 複数行: インデント構造を保持して一括挿入
        saveSnapshot();
        var currentText = (node.text || '').trim();

        // Bug fix: 空ノードでも **children を持つ** 場合は除去せず、テキストありノードと
        // 同じ「直後に paste」挙動にする。removeNode は cascade 削除なので子孫が全消失する。
        var hasChildren = !!(node.children && node.children.length > 0);
        if (currentText === '' && !hasChildren) {
            // 空 leaf ノード: 現在ノードを削除して、全行を pasteNodesFromText で挿入
            var parentId = node.parentId;
            // 同じ親の兄弟リストから直前のノードを探す
            var siblings = parentId ? (model.getNode(parentId).children || []) : model.rootIds;
            var sibIdx = siblings.indexOf(nodeId);
            var insertAfterForEmpty = sibIdx > 0 ? siblings[sibIdx - 1] : null;
            // Bug 6 fix: 空ノードが兄弟リストの先頭 (sibIdx=0) の時、削除後に
            // afterId=null で paste すると model.addNode は children 末尾に append してしまう。
            // insertAtStart フラグで pasteNodesFromText 側で addNodeAtStart を使ってもらう。
            var insertAtStartForEmpty = sibIdx === 0;
            model.removeNode(nodeId);
            pasteNodesFromText(clipText, parentId, insertAfterForEmpty, clipNodes, isCutPaste, clipSourceKey, insertAtStartForEmpty);
        } else {
            // テキストありノード or 子持ちノード: 現在ノードの後に全行を挿入 (兄弟として)
            pasteNodesFromText(clipText, node.parentId, nodeId, clipNodes, isCutPaste, clipSourceKey);
        }
    }

    /**
     * インデント付きテキストからノード階層を構築してモデルに追加。
     * @param insertAtStart - true の時、最初の level=0 ノードを baseParentId の
     *   children 先頭 (`addNodeAtStart`) に挿入する。Bug 6 fix: 空の先頭兄弟ノード
     *   位置で paste した時、貼り付けが parent.children 末尾に飛ぶ症状の回避。
     */
    function pasteNodesFromText(text, baseParentId, afterId, clipboardNodes, isCut, clipSourceKey, insertAtStart) {
        var parsed = [];
        var clipNodeIndexMap = []; // parsed[n] → clipboardNodes[originalIndex] のマッピング

        if (clipboardNodes && clipboardNodes.length > 0) {
            // 内部 copy/cut: clipboardNodes が authoritative。text の行ベースパースは行わない。
            // これにより**空ノード (text === '') も保持される** (Bug fix: empty node drop on paste)。
            // node.text が改行を含む場合も正しく扱える。
            for (var i = 0; i < clipboardNodes.length; i++) {
                parsed.push({
                    level: clipboardNodes[i].level || 0,
                    text: clipboardNodes[i].text || ''
                });
                clipNodeIndexMap.push(i);
            }
        } else {
            // 外部 paste (MD editor / TextEdit / 任意 source): text をパースする。
            // 空行 = 段落区切りや末尾改行であることが多いため**スキップ**する従来挙動。
            // 内部コピー形式はタブ区切り。外部ペースト(スペースのみ)にも対応。
            var lines = text.split('\n');
            if (lines.length === 0) { return; }
            for (var i = 0; i < lines.length; i++) {
                var line = lines[i];
                var tabs = 0;
                var j = 0;
                var sawTab = false;
                while (j < line.length) {
                    if (line[j] === '\t') { tabs++; j++; sawTab = true; }
                    else if (line[j] === ' ' && !sawTab) {
                        // スペースのみの行（外部ペースト）: 2〜4スペースを1レベルとして扱う
                        var spaceCount = 0;
                        while (j < line.length && line[j] === ' ') { spaceCount++; j++; }
                        tabs += Math.max(1, Math.round(spaceCount / 2));
                    }
                    else { break; }
                }
                var content = line.substring(j);
                // 外部ペーストから来たリスト: 先頭の `- ` / `* ` / `+ ` / `1.` バレットを除去
                content = content.replace(/^(?:[-*+]|\d+\.)[ \t]+/, '');
                if (content === '') { continue; } // 外部 paste のみ空行スキップ
                parsed.push({ level: tabs, text: content });
                clipNodeIndexMap.push(i);
            }
        }
        if (parsed.length === 0) { return; }

        // 最小レベルを0に正規化
        var minLevel = Infinity;
        for (var p = 0; p < parsed.length; p++) {
            if (parsed[p].level < minLevel) { minLevel = parsed[p].level; }
        }
        for (var q = 0; q < parsed.length; q++) {
            parsed[q].level -= minLevel;
        }

        // ツリー構造の正規化: 先頭行はlevel 0、各行は前行+1以下に制約
        // (先頭行がlevel 0でない場合、有効な親がなくツリーが壊れるため)
        if (parsed.length > 0 && parsed[0].level > 0) {
            var cap = 0;
            for (var r = 0; r < parsed.length; r++) {
                if (parsed[r].level > cap) {
                    parsed[r].level = cap;
                }
                cap = parsed[r].level + 1;
            }
        }

        // ノード作成 (レベルに応じて親子関係を設定)
        // levelToLastId[level] = そのレベルで最後に作成されたノードID
        var levelToLastId = {};
        var lastId = null;
        // spec 20261207-1301: 元の id → 貼ったノード（Gantt の依存関係を付け替える）
        var pastedIdMap = Object.create(null);
        var pastedGantt = [];

        for (var n = 0; n < parsed.length; n++) {
            var level = parsed[n].level;
            var parentId = null;
            var after = null;

            if (level === 0) {
                // ベースレベル: 指定された親の子として追加
                parentId = baseParentId;
                after = (n === 0) ? afterId : levelToLastId[0] || afterId;
            } else {
                // 子レベル: 直近の (level-1) ノードの子として追加
                parentId = levelToLastId[level - 1] || baseParentId;
                after = null; // 親の子リスト末尾に追加
            }

            // URLテキストをMarkdownリンク形式に変換（内部クリップボード経由でない場合のみ）
            var nodeText = parsed[n].text;
            if (!clipboardNodes) {
                nodeText = convertUrlsToMarkdownLinks(nodeText);
            }

            var newNode;
            // Bug 6 fix: 最初の level=0 ノードのみ insertAtStart で先頭に挿入。
            // 以降の level=0 は levelToLastId[0] (= 直前に追加した自身) の後に追加される
            // (上の after = levelToLastId[0] || afterId 経路) ため、自然に [first, second, ..., 既存兄弟] の順に挿入される。
            if (n === 0 && level === 0 && insertAtStart && !after) {
                newNode = model.addNodeAtStart(parentId, nodeText);
            } else {
                newNode = model.addNode(parentId, after, nodeText);
            }

            // ページメタデータ・画像・collapsed 状態復元
            if (clipboardNodes && clipboardNodes[clipNodeIndexMap[n]]) {
                var clipNode = clipboardNodes[clipNodeIndexMap[n]];
                // Bug fix: 折りたたみ状態を維持して貼り付ける (cmd+x/cmd+c 共通)
                if (clipNode.collapsed) {
                    newNode.collapsed = true;
                }
                // 同一性判定は outFileKey (絶対パス) で確実に行う。
                // 相対パス文字列での同一性比較は偶然一致しうるため使わない (retro 教訓①)。
                var isCrossFile = !!clipSourceKey && clipSourceKey !== currentOutFileKey;
                // Phase F2: 列値は同一 outliner の時のみ復元 (列定義 / option id が共有のため)。
                // 別 outliner は列構成が違う → outline 列のみで OK
                if (!isCrossFile && clipNode.columnValues) {
                    newNode.columnValues = JSON.parse(JSON.stringify(clipNode.columnValues));
                }
                if (typeof clipNode.id === 'string' && clipNode.id) { pastedIdMap[clipNode.id] = newNode.id; }
                if (clipNode.gantt) { pastedGantt.push({ node: newNode, gantt: clipNode.gantt }); }
                var clipImages = clipNode.images || [];
                // 画像配列はまず placeholder として流用。host からの updateNodeImages postback で上書きされる。
                if (clipImages.length > 0) {
                    newNode.images = clipImages.slice();
                }
                if (clipNode.isPage && clipNode.pageId) {
                    if (isCut) {
                        // cut: 元の pageId をそのまま使う (移動扱い)
                        newNode.isPage = true;
                        newNode.pageId = clipNode.pageId;
                        if (isCrossFile) {
                            // cross-file: .md と画像を物理移動、新 path を postback で受け取る
                            host.handlePageAssetsCross(clipNode.pageId, null, text, newNode.id, clipImages, true);
                        }
                        // same-file cut: 何もしない (同じ pagesDir なので file 位置不変)
                    } else {
                        // copy: 新 pageId + .md と画像を新 filename で実体コピー (常に host 経由)
                        var newPageId = model.generatePageId();
                        newNode.isPage = true;
                        newNode.pageId = newPageId;
                        host.handlePageAssetsCross(clipNode.pageId, newPageId, text, newNode.id, clipImages, false);
                    }
                } else if (clipImages.length > 0) {
                    // 非 isPage + images のみのケース
                    if (isCut) {
                        if (isCrossFile) {
                            host.copyImagesCross(clipImages, text, newNode.id, true);
                        }
                        // same-file cut: no-op
                    } else {
                        // copy: 常に新 filename で実体コピー
                        host.copyImagesCross(clipImages, text, newNode.id, false);
                    }
                }
                // spec 20261208-1235-canvas-as-attachment D5 / D8: ノードのキャンバス（page と同じ規則 — 1 つのノードにはどちらか 1 つ）。
                // cut = 同じ id（別のファイルなら host が運ぶ — 別の note へは写す）/ copy・Duplicate = 新しい id で写す（画像・ファイルも）。
                // host が決めた id が違えば updateNodeCanvasId（null = 写せない — ノードから外す）。写す口の無い面（単体の outliner）の
                // copy はキャンバスを付けない（2 つのノードが 1 つのキャンバスを持たない — 1:1）
                var clipCanvasId = !(clipNode.isPage && clipNode.pageId) ? OutlinerModel.canvasIdOf(clipNode) : null;
                if (clipCanvasId) {
                    var canCarryCanvas = typeof host.handleCanvasAssetCross === 'function';
                    if (isCut) {
                        newNode.canvasId = clipCanvasId;
                        if (isCrossFile && canCarryCanvas) { host.handleCanvasAssetCross(clipCanvasId, null, text, newNode.id, true); }
                    } else if (canCarryCanvas) {
                        var newCanvasId = OutlinerModel.generateCanvasId();
                        newNode.canvasId = newCanvasId;
                        host.handleCanvasAssetCross(clipCanvasId, newCanvasId, text, newNode.id, false);
                    }
                }
                // filePath 処理 (isPage と filePath は相互排他的なので独立分岐)
                if (clipNode.filePath) {
                    // page コピーと同じパターン: まず filePath を即座に設定
                    newNode.filePath = clipNode.filePath;
                    if (isCut) {
                        if (isCrossFile) {
                            // cross-file cut: ファイルを物理移動
                            host.handleFileAssetCross(clipNode.filePath, text, newNode.id, true);
                        }
                        // same-file cut: filePath はそのまま有効 (同じ fileDir)
                    } else {
                        // copy: ファイルを新 filename で実体コピー (常に host 経由)
                        // host からの updateNodeFilePath postback で新パスに上書きされる
                        host.handleFileAssetCross(clipNode.filePath, text, newNode.id, false);
                    }
                }
            }

            levelToLastId[level] = newNode.id;
            lastId = newNode.id;
            // 深いレベルをクリア (新しい親が変わったため)
            for (var cl = level + 1; cl <= 10; cl++) {
                delete levelToLastId[cl];
            }
        }
        remapPastedGanttDeps(pastedIdMap, pastedGantt, !!isCut, !!clipSourceKey && clipSourceKey !== currentOutFileKey);
        // spec 20261211-1033: 同じファイルへの貼り付けでは、貼ったノードの DB リンクのつながりも新しい id へ（貼り付けと同じ 1 回の undo）
        dbRelRemapPasted(pastedIdMap, !!isCut, !!clipSourceKey && clipSourceKey !== currentOutFileKey);

        renderTree();
        if (lastId) { focusNode(lastId); }
        scheduleSyncToHost();
    }

    /**
     * spec 20261211-1033: 同じファイルへの貼り付けで、貼ったノード（idMap = 元の id → 貼ったノードの id）の DB リンクのつながりを新しい id へ:
     * 切り取り（移動）= 前の id の組を外して新しい id の組を足す / 写し（Cmd+C・Duplicate）= 新しい id の組を足す（rc.17 の「同じファイルの
     * 貼り付けはセルの値が付いてくる」と同じ — 文字・日付・選択肢の列の値も付いてくる）。見るのはこの .out が片側のつながりの、この側の
     * ノード（自分自身とのつながりは両側）。呼ぶ側の undo の中（snapshot は呼ぶ側が取った — dbRelEdit の joinUndo）。ほかのファイルへの
     * 貼り付け・つながりをまだ読んでいない・読めないときは何もしない（そのつながりは見つからない組になる）
     */
    function dbRelRemapPasted(idMap, isCut, crossFile) {
        if (crossFile || !RelCore || !dbRelIsCurrent() || dbRel.status !== 'ok' || !dbRel.view || !dbRel.outId) return;
        var any = false;
        for (var k in idMap) { if (Object.prototype.hasOwnProperty.call(idMap, k)) { any = true; break; } }
        if (!any) return;
        var changes = [];   // { rel, a, b, na, nb }（組の順）
        for (var relId in dbRel.view) {
            var r = dbRel.view[relId];
            if (!r || !r.a || !r.b) continue;
            var mapA = r.a.outId === dbRel.outId;
            var mapB = r.b.outId === dbRel.outId;
            if (!mapA && !mapB) continue;
            var pairs = r.pairs || [];
            for (var i = 0; i < pairs.length; i++) {
                var p = pairs[i];
                var na = (mapA && idMap[p.a] !== undefined) ? idMap[p.a] : p.a;
                var nb = (mapB && idMap[p.b] !== undefined) ? idMap[p.b] : p.b;
                if (na === p.a && nb === p.b) continue;
                changes.push({ rel: relId, a: p.a, b: p.b, na: na, nb: nb });
            }
        }
        // 外す組は後ろから（undo = 正典 invertOps が逆にたどって、外した組を元の順に足し直す — dbRelSetCellIds と同じ）、足す組は前から
        var ops = [];
        var j;
        if (isCut) { for (j = changes.length - 1; j >= 0; j--) ops.push({ op: 'remove', rel: changes[j].rel, a: changes[j].a, b: changes[j].b }); }
        for (j = 0; j < changes.length; j++) ops.push({ op: 'add', rel: changes[j].rel, a: changes[j].na, b: changes[j].nb });
        if (ops.length) dbRelEdit(ops, { joinUndo: true });
    }

    /**
     * spec 20261207-1301: 貼ったノードの Gantt の依存関係（node.gantt.deps）を新しい id に付け替える（呼ぶ側の undo の中）。
     *  - 貼ったノードどうし: 新しい id へ。同じファイルなら、貼った外の前のタスクもそのまま（別のファイルでは貼った中どうしだけ）
     *  - 同じファイルの中の切り取り（移動）: 残ったノードの deps のうち、切り取ったノードを指すものも新しい id へ
     */
    function remapPastedGanttDeps(idMap, pasted, isCut, crossFile) {
        if (typeof OutlinerGantt === 'undefined' || !OutlinerGantt.remapGantt) { return; }
        for (var i = 0; i < pasted.length; i++) {
            var g = OutlinerGantt.remapGantt(pasted[i].gantt, idMap, !crossFile);
            if (g) { pasted[i].node.gantt = g; } else { delete pasted[i].node.gantt; }
        }
        if (!isCut || crossFile) { return; }
        var newIds = Object.create(null);
        for (var k in idMap) { if (Object.prototype.hasOwnProperty.call(idMap, k)) { newIds[idMap[k]] = true; } }
        for (var id in model.nodes) {
            if (!Object.prototype.hasOwnProperty.call(model.nodes, id) || newIds[id]) { continue; }
            OutlinerGantt.renameDepsIn(model.nodes[id], idMap);
        }
    }

    /**
     * FR-XP-02 (sprint 20260808-000219): pasteMdIntoOutlinerResult の確定 node 配列を挿入。
     * host が複製・変換済みの {text, level, images?, filePath?, isPage?, pageId?} を
     * pasteNodesFromText と同じ規則（levelToLastId 親子構築・挿入位置）でモデルに追加する。
     * host 確定値をそのまま採用（placeholder 上書き postback は無い = 単一 postback 方式）。
     */
    function insertMdPasteNodes(targetNodeId, pasteNodes) {
        if (!pasteNodes || pasteNodes.length === 0) { return; }
        var anchor = model.getNode(targetNodeId);
        if (!anchor) { return; }
        saveSnapshot();

        // 挿入位置は handleNodePaste の複数行経路と同じ:
        // 空 leaf ノード → 置換 / それ以外 → 直後に兄弟として挿入
        var baseParentId, afterId, insertAtStart = false;
        var anchorText = (anchor.text || '').trim();
        var anchorHasChildren = !!(anchor.children && anchor.children.length > 0);
        if (anchorText === '' && !anchorHasChildren) {
            baseParentId = anchor.parentId;
            var xpSiblings = baseParentId ? (model.getNode(baseParentId).children || []) : model.rootIds;
            var xpIdx = xpSiblings.indexOf(targetNodeId);
            afterId = xpIdx > 0 ? xpSiblings[xpIdx - 1] : null;
            insertAtStart = xpIdx === 0;
            model.removeNode(targetNodeId);
        } else {
            baseParentId = anchor.parentId;
            afterId = targetNodeId;
        }

        // 最小レベルを 0 に正規化（pasteNodesFromText と同じ）
        var minLv = Infinity;
        for (var i = 0; i < pasteNodes.length; i++) {
            if (pasteNodes[i].level < minLv) { minLv = pasteNodes[i].level; }
        }
        if (!isFinite(minLv)) { minLv = 0; }

        var levelToLastId = {};
        var lastId = null;
        for (var n = 0; n < pasteNodes.length; n++) {
            var pn = pasteNodes[n];
            var level = Math.max(0, (pn.level || 0) - minLv);
            var parentId, after;
            if (level === 0) {
                parentId = baseParentId;
                after = (n === 0) ? afterId : levelToLastId[0] || afterId;
            } else {
                parentId = levelToLastId[level - 1] || baseParentId;
                after = null;
            }
            var newNode;
            if (n === 0 && level === 0 && insertAtStart && !after) {
                newNode = model.addNodeAtStart(parentId, pn.text || '');
            } else {
                newNode = model.addNode(parentId, after, pn.text || '');
            }
            if (pn.images && pn.images.length > 0) { newNode.images = pn.images.slice(); }
            if (pn.filePath) { newNode.filePath = pn.filePath; }
            if (pn.isPage && pn.pageId) { newNode.isPage = true; newNode.pageId = pn.pageId; }
            // spec 20261208-1235-canvas-as-attachment D8: md のキャンバスの行 → キャンバスのノード（host が写した id — note の直下）
            else if (OutlinerModel.canvasIdOf(pn)) { newNode.canvasId = OutlinerModel.canvasIdOf(pn); }
            levelToLastId[level] = newNode.id;
            lastId = newNode.id;
            for (var cl = level + 1; cl <= 10; cl++) { delete levelToLastId[cl]; }
        }

        renderTree();
        if (lastId) { focusNode(lastId); }
        scheduleSyncToHost();
    }

    function focusNode(nodeId) {
        var nodeEl = treeEl.querySelector('.outliner-node[data-id="' + nodeId + '"]');
        console.log('[Fractal:focusNode] nodeId=', nodeId, 'DOM exists=', !!nodeEl);
        if (!nodeEl) { return; }
        var textEl = nodeEl.querySelector('.outliner-text');
        if (textEl) {
            setFocusedNode(nodeId);
            // sprint 20260723-233506: タブ復帰の scroll 復元中は preventScroll で自動スクロールを抑止
            if (_suppressFocusScroll) { try { textEl.focus({ preventScroll: true }); } catch (e) { textEl.focus(); } }
            else { textEl.focus(); }
            setCursorToEnd(textEl);
            var aeAfter = document.activeElement;
            console.log('[Fractal:focusNode] AFTER focus: activeEl=', aeAfter && aeAfter.tagName, aeAfter && aeAfter.className, 'data-node-id=', aeAfter && aeAfter.dataset && aeAfter.dataset.nodeId, 'isHidden=', getComputedStyle(textEl).display === 'none');
        }
    }

    function focusNodeAtStart(nodeId) {
        var nodeEl = treeEl.querySelector('.outliner-node[data-id="' + nodeId + '"]');
        if (!nodeEl) { return; }
        var textEl = nodeEl.querySelector('.outliner-text');
        if (textEl) {
            setFocusedNode(nodeId);
            textEl.focus();
            setCursorToStart(textEl);
        }
    }

    /** 表示されている最初のノードにフォーカス（先頭にカーソル） */
    function focusFirstVisibleNode() {
        var firstNodeEl = treeEl.querySelector('.outliner-node');
        if (firstNodeEl) {
            focusNodeElAtStart(firstNodeEl);
        }
    }

    /** DOM上で前のノード要素を取得（現在のDOM要素から探索、重複ID・collapsed対応） */
    function getDomPrevNodeEl(currentTextEl) {
        var currentNodeEl = currentTextEl.closest('.outliner-node');
        if (!currentNodeEl) { return null; }
        var allNodes = treeEl.querySelectorAll('.outliner-node');
        for (var i = 0; i < allNodes.length; i++) {
            if (allNodes[i] === currentNodeEl) {
                for (var j = i - 1; j >= 0; j--) {
                    if (!allNodes[j].closest('.is-collapsed')) { return allNodes[j]; }
                }
                return null;
            }
        }
        return null;
    }

    /** DOM上で次のノード要素を取得（現在のDOM要素から探索、重複ID・collapsed対応） */
    function getDomNextNodeEl(currentTextEl) {
        var currentNodeEl = currentTextEl.closest('.outliner-node');
        if (!currentNodeEl) { return null; }
        var allNodes = treeEl.querySelectorAll('.outliner-node');
        for (var i = 0; i < allNodes.length; i++) {
            if (allNodes[i] === currentNodeEl) {
                for (var j = i + 1; j < allNodes.length; j++) {
                    if (!allNodes[j].closest('.is-collapsed')) { return allNodes[j]; }
                }
                return null;
            }
        }
        return null;
    }

    /** DOM要素を直接フォーカス（重複ID問題を回避） */
    function focusNodeEl(nodeEl) {
        if (!nodeEl) { return; }
        var textEl = nodeEl.querySelector('.outliner-text');
        if (textEl) {
            var nodeId = nodeEl.dataset.id;
            if (nodeId) { setFocusedNode(nodeId); }
            textEl.focus();
            setCursorToEnd(textEl);
        }
    }

    /** DOM要素を直接フォーカス（先頭にカーソル、重複ID問題を回避） */
    function focusNodeElAtStart(nodeEl) {
        if (!nodeEl) { return; }
        var textEl = nodeEl.querySelector('.outliner-text');
        if (textEl) {
            var nodeId = nodeEl.dataset.id;
            if (nodeId) { setFocusedNode(nodeId); }
            textEl.focus();
            setCursorToStart(textEl);
        }
    }

    // --- キーハンドラ ---

    function handleNodeKeydown(e, nodeId, textEl) {
        // IME composing中は全てのキー操作を無視
        if (e.isComposing || e.keyCode === 229) { return; }

        var node = model.getNode(nodeId);
        if (!node) { return; }

        // Phase F2/F3: table mode の矢印 → セル移動（Cmd/Ctrl + 矢印は常に、素の矢印はセルの端にいるとき）。
        // 'native' = 端でないのでカーソルを動かす（outline の ↑↓ のノード移動はしない）
        if (VIEW_MODE === 'database') {
            var tableArrowNode = handleTableCellArrowKey(textEl, e);
            if (tableArrowNode === true) {
                e.preventDefault();
                e.stopPropagation();
                return;
            }
            if (tableArrowNode === 'native') { return; }
        }

        // FR-OSM-04 / ADRL-0114: 選択モードのゲート。printable は no-op（本文を変えない）。
        // 🔴 位置は「既存の『選択状態で文字キーが来たら clearSelection』ブロック（下記）より前」。
        //    後ろに置くと先に選択が消えて no-op にならない。
        if (handleSelectModeKeydown(e)) { return; }

        // スコープヘッダーノードかどうか判定
        var isScopeHeader = (currentScope.type === 'subtree' && currentScope.rootId === nodeId);

        var offset = getCursorOffset(textEl);
        var textLen = (textEl.textContent || '').length;
        var isAtStart = (offset === 0);
        var isAtEnd = (offset >= textLen);

        // 選択状態でShift/Ctrl/Meta以外のキーが押されたら選択をクリア
        // (ただし Shift+Arrow, Cmd+C/X/V/A, Backspace/Delete は除く)
        //
        // FR-MSC-02（裁定 R31）: **修飾キー / IME モードキー / lock キーの keydown では落とさない**。
        // 従来は `!e.metaKey` の判定だけだったため、修飾キー自身の keydown が「押下フラグ無し」で
        // 届くケース（Electron/webview で focus 変化を挟むと Meta の keydown が metaKey=false で来る）
        // や、Option / CapsLock / 英数・かな（IME モード切替）を叩いた瞬間に複数選択が消えていた。
        // = ユーザー報告「cmd を離すと複数選択が解除される」の候補機序。文字も移動も生まない key は
        // 選択に触らない（実際に文字が入るのは keydown 後の input で、そこは既存経路が扱う）。
        // 🔴 TASK-21 (QUAL-4 / FR-OSM-03): **Escape はこのブロックから除外する**。
        // このブロックは `switch (e.key)` より前にあるため、除外しないと `clearSelection('keydown:Escape')` が
        // 先に走って選択が空になり、`case 'Escape'` の明示分岐（`if (isSelectMode()) clearSelection('Escape')`）が
        // **到達不能な dead code** になる。FR-OSM-03 が要求したのは「副作用依存を明示分岐へ昇格させる」ことなので、
        // 分岐を足すだけでは要件が満たされない（最終状態は同じなので既存 TC では区別できない = TC-OSM-14 が番人）。
        if (selectedNodeIds.size > 0 && !e.shiftKey && !e.metaKey && !e.ctrlKey
            && !isNonTextKeyEvent(e)
            && e.key !== 'Escape'
            && e.key !== 'Backspace' && e.key !== 'Delete' && e.key !== 'Tab') {
            clearSelection('keydown:' + e.key);
        }

        switch (e.key) {
            case 'Enter':
                // FR-SE-01: Shift+Cmd+Enter = subtext を開く（従来 Shift+Enter から移動）。
                // 下の Cmd+Enter 分岐は shiftKey を区別しない（Shift+Cmd+Enter を吸収する）ため、
                // 必ずこの位置（Cmd+Enter より前）で分岐する。
                if ((e.metaKey || e.ctrlKey) && e.shiftKey) {
                    e.preventDefault();
                    e.stopPropagation();
                    saveSnapshot();
                    openSubtext(nodeId);
                    return;
                }
                // Cmd+Enter: ノード種別に応じてアクション
                //   isPage  → side panel で page MD を開く (既存挙動)
                //   filePath → 外部アプリで添付ファイルを開く (FR-OL-CMDENTER-1, sprint v14)
                //   それ以外 → 何もしない (preventDefault のみ)
                // 注: isPage と filePath は data-model.md §4.2 で「相互排他」が
                //     保証されており、else if で順次判定して安全 (排他性に依存)
                if (e.metaKey || e.ctrlKey) {
                    e.preventDefault();
                    e.stopPropagation();
                    var pageNode = model.getNode(nodeId);
                    if (!pageNode) return;
                    if (pageNode.isPage) {
                        openPage(nodeId);
                    } else if (OutlinerModel.canvasIdOf(pageNode)) {
                        // spec 20261208-1235-canvas-as-attachment D7: キャンバスのノード = キャンバスを開く（今のタブ — ページを作らない）
                        openNodeCanvas(nodeId, false);
                    } else if (pageNode.filePath) {
                        // FR-OL-CMDENTER-1: file 添付ノードを外部アプリで開く
                        openAttachedFileFromNode(nodeId);
                    } else {
                        // md もファイルも添付なし → @page 相当で md を作成+添付し sidepanel で開く。
                        // 画像だけの node でも md 化する（images は node に残る）。
                        // makePage は model を同期更新(isPage=true,pageId) + host.makePage で md を同期作成し
                        // renderTree/scheduleSyncToHost まで行う。host メッセージは FIFO なので直後の
                        // openPage(host.openPageInSidePanel) は md 作成後に届く（レースなし）。
                        makePage(nodeId);
                        openPage(nodeId);
                    }
                    return;
                }
                e.preventDefault();
                // @page チェック (Enter確定時)
                if (model.checkPageTrigger(nodeId)) {
                    makePage(nodeId);
                    renderTree();
                    focusNode(nodeId);
                    scheduleSyncToHost();
                    return;
                }
                // spec 20261208-1235-canvas-as-attachment D6: @canvas（@page と同じ打ち方 — 文字を外してキャンバスを付ける）
                if (canMakeCanvas(node) && model.checkCanvasTrigger(nodeId)) {
                    makeCanvas(nodeId);
                    renderTree();
                    focusNode(nodeId);
                    scheduleSyncToHost();
                    return;
                }
                saveSnapshot();
                if (e.altKey) {
                    // Option+Enter: 子ノードとして追加 (既に子がいれば先頭に)
                    handleShiftEnter(node, textEl, offset);
                } else if (e.shiftKey) {
                    // FR-SE-02: Shift+Enter = node text 内改行（従来の subtext は Shift+Cmd+Enter へ）。
                    // pre-wrap + 生 \n 方式: model.text に \n を挿入 → 編集ビュー再描画 → カーソル復元。
                    // contenteditable の DOM を直接手術しない（mindmap と同じ「\n が真実」）。
                    handleNodeTextLineBreak(node, textEl, offset);
                } else if (isScopeHeader) {
                    // スコープヘッダー: Enterで子ノード追加（兄弟追加はスコープ外になるため）
                    handleScopeHeaderEnter(node, textEl, offset);
                } else {
                    handleEnter(node, textEl, offset);
                }
                break;

            case ' ':
                // タグspan内でSpaceを押した場合、spanの外に脱出+スペース挿入
                var sel = window.getSelection();
                if (sel.rangeCount) {
                    var r = sel.getRangeAt(0);
                    var tagSpan = r.startContainer.parentElement;
                    if (!tagSpan) { tagSpan = r.startContainer; }
                    if (tagSpan.classList && tagSpan.classList.contains('outliner-tag')) {
                        e.preventDefault();
                        // spanの直後にNBSP+通常スペースを挿入
                        // (末尾空白が描画されない問題を回避するためNBSPを使用)
                        var spaceNode = document.createTextNode('\u00A0');
                        tagSpan.parentNode.insertBefore(spaceNode, tagSpan.nextSibling);
                        var newRange = document.createRange();
                        newRange.setStart(spaceNode, 1);
                        newRange.collapse(true);
                        sel.removeAllRanges();
                        sel.addRange(newRange);
                        // モデルはNBSPを通常スペースとして保存
                        var updatedText = getPlainText(textEl).replace(/\u00A0/g, ' ');
                        model.updateText(nodeId, updatedText);
                        scheduleSyncToHost();
                        return;
                    }
                }
                // `[ ]` / `[x]` + space → チェックボックス変換 (MD task list と同じ)
                // 条件: text 先頭 3 文字が `[ ]` / `[]` / `[x]` / `[X]` で、
                //   cursor が ] の直後 (offset === 3 もしくは [] なら 2)
                // 後続テキスト (' [ ] something' の途中など) は無視。先頭で発火のみ。
                var checkboxPreText = getPlainText(textEl);
                var cbMatch = checkboxPreText.match(/^\[([ xX]?)\]/);
                if (cbMatch && offset === cbMatch[0].length) {
                    e.preventDefault();
                    saveSnapshot();
                    var isChecked = (cbMatch[1] === 'x' || cbMatch[1] === 'X');
                    node.checked = isChecked;
                    // 残りのテキスト (`[ ]残り` の `残り`) を保持。先頭の空白も除去
                    var remaining = checkboxPreText.slice(cbMatch[0].length).replace(/^\s+/, '');
                    model.updateText(nodeId, remaining);
                    renderTree();
                    focusNode(nodeId);
                    scheduleSyncToHost();
                    return;
                }
                // Space 確定時に @page チェック
                // デフォルト動作は許可 (preventDefault しない)
                setTimeout(function() {
                    var currentText = getPlainText(textEl);
                    model.updateText(nodeId, currentText);
                    if (model.checkPageTrigger(nodeId)) {
                        makePage(nodeId);
                        renderTree();
                        focusNode(nodeId);
                        scheduleSyncToHost();
                    } else if (canMakeCanvas(model.getNode(nodeId)) && model.checkCanvasTrigger(nodeId)) {
                        // spec 20261208-1235-canvas-as-attachment D6: @canvas（Space 確定 — @page と同じ）
                        makeCanvas(nodeId);
                        renderTree();
                        focusNode(nodeId);
                        scheduleSyncToHost();
                    }
                }, 0);
                break;

            case 'Backspace': {
                var bsSel = window.getSelection();
                var hasSelection = bsSel && !bsSel.isCollapsed;
                // スコープヘッダー: 先頭でのBackspace（親合流・削除）を禁止（選択範囲がある場合はテキスト削除を許可）
                if (isScopeHeader && isAtStart && !hasSelection) {
                    e.preventDefault();
                    break;
                }
                // 選択範囲がある場合: ブラウザのデフォルト動作（選択テキスト削除）に任せる
                // input イベントハンドラで getPlainText → model.updateText が自動同期
                if (hasSelection) {
                    saveSnapshot();
                    break;
                }
                // 以下は既存ロジック（カーソルのみの場合）
                // 先頭に空白がある場合: contenteditableでは先頭空白をBackspaceで消せないため
                // カーソルが先頭空白内(offset ≤ 空白長)にいればtrim処理
                var nodeText = node.text || '';
                var leadingSpaceLen = nodeText.length - nodeText.replace(/^\s+/, '').length;
                if (leadingSpaceLen > 0 && offset <= leadingSpaceLen) {
                    e.preventDefault();
                    saveSnapshot();
                    var trimmed = nodeText.replace(/^\s+/, '');
                    model.updateText(nodeId, trimmed);
                    textEl.innerHTML = renderEditingText(trimmed);
                    setCursorAtOffset(textEl, 0);
                    scheduleSyncToHost();
                } else if (isAtStart) {
                    e.preventDefault();
                    saveSnapshot();
                    handleBackspaceAtStart(node, textEl);
                }
                break;
            }

            case 'Tab':
                // スコープヘッダー: インデント変更を禁止
                if (isScopeHeader) {
                    e.preventDefault();
                    break;
                }
                e.preventDefault();
                // 複数ノード選択時: 全選択ノードを一括インデント/デインデント
                if (selectedNodeIds.size > 0) {
                    var flat = model.getFlattenedIds(true);
                    var sortedIds = flat.filter(function(id) { return selectedNodeIds.has(id); });
                    if (sortedIds.length > 0) {
                        saveSnapshot();
                        var anyMoved = false;
                        if (e.shiftKey) {
                            // 選択ルート（親が選択外のノード）のみoutdent。子は親に追従
                            var selRootIds = [];
                            var selRootSet = new Set();
                            for (var si = 0; si < sortedIds.length; si++) {
                                var sn = model.getNode(sortedIds[si]);
                                if (!sn) { continue; }
                                if (currentScope.type === 'subtree' && currentScope.rootId && sn.parentId === currentScope.rootId) {
                                    continue;
                                }
                                if (!sn.parentId || !selectedNodeIds.has(sn.parentId)) {
                                    selRootIds.push(sortedIds[si]);
                                    selRootSet.add(sortedIds[si]);
                                }
                            }
                            // 一番上の選択ルートがoutdent不可ならスキップ
                            var topRoot = selRootIds.length > 0 ? model.getNode(selRootIds[0]) : null;
                            if (topRoot && topRoot.parentId) {
                                // 逆順で処理（挿入位置の正確性を保つため）
                                for (var ri = selRootIds.length - 1; ri >= 0; ri--) {
                                    if (model.outdentNode(selRootIds[ri], selRootSet)) { anyMoved = true; }
                                }
                            }
                        } else {
                            // Tab: 選択ルート（親が選択外のノード）のみindent。子は親に追従。
                            // Shift+Tab (outdent) 側と対称な挙動にして、兄弟が連続indentで
                            // 深くネストされていく問題を防ぐ。
                            var indentRootIds = [];
                            for (var si2 = 0; si2 < sortedIds.length; si2++) {
                                var sn2 = model.getNode(sortedIds[si2]);
                                if (!sn2) { continue; }
                                if (!sn2.parentId || !selectedNodeIds.has(sn2.parentId)) {
                                    indentRootIds.push(sortedIds[si2]);
                                }
                            }
                            // 一番上の選択ルートがindent不可（前に兄弟なし）ならスキップ
                            var topRootNode = indentRootIds.length > 0 ? model.getNode(indentRootIds[0]) : null;
                            var topRootInfo = topRootNode ? model._getSiblingInfo(indentRootIds[0]) : null;
                            if (topRootInfo && topRootInfo.index > 0) {
                                for (var ti = 0; ti < indentRootIds.length; ti++) {
                                    if (model.indentNode(indentRootIds[ti])) { anyMoved = true; }
                                }
                            }
                        }
                        if (anyMoved) {
                            renderTree();
                            // 選択状態をDOMに復元
                            sortedIds.forEach(function(id) {
                                var nodeEl = treeEl.querySelector('.outliner-node[data-id="' + id + '"]');
                                if (nodeEl) { nodeEl.classList.add('is-selected'); }
                            });
                            // フォーカスを元のノードに戻す（連続Tab操作を可能にする）
                            var focusTargetEl = treeEl.querySelector('.outliner-node[data-id="' + nodeId + '"] .outliner-text');
                            if (focusTargetEl) {
                                focusTargetEl.focus();
                            }
                            scheduleSyncToHost();
                        }
                    }
                    break;
                }
                if (e.shiftKey) {
                    // スコープルートの直接の子: デインデントするとスコープ外になるため禁止
                    if (currentScope.type === 'subtree' && currentScope.rootId && node.parentId === currentScope.rootId) {
                        break;
                    }
                    saveSnapshot();
                    handleShiftTab(node, textEl);
                } else {
                    saveSnapshot();
                    handleTab(node, textEl);
                }
                break;

            case 'ArrowUp':
                if ((e.metaKey || e.ctrlKey) && e.shiftKey) {
                    // スコープヘッダー: 移動を禁止
                    if (isScopeHeader) { e.preventDefault(); break; }
                    e.preventDefault();
                    saveSnapshot();
                    if (model.moveUp(nodeId)) {
                        renderTree();
                        focusNode(nodeId);
                        scheduleSyncToHost();
                    }
                } else if (e.shiftKey) {
                    // Shift+↑: 複数ノード選択を上に拡張
                    e.preventDefault();
                    if (!selectionAnchorId) {
                        // 初回: 自行のみ選択、フォーカス移動なし
                        selectionAnchorId = nodeId;
                        selectRange(selectionAnchorId, nodeId);
                    } else {
                        // 2回目以降: 従来通り拡張
                        var prevEl = getDomPrevNodeEl(textEl);
                        if (prevEl) {
                            var prevElId = prevEl.dataset.id;
                            if (prevElId) { selectRange(selectionAnchorId, prevElId); }
                            focusNodeEl(prevEl);
                        }
                    }
                } else {
                    e.preventDefault();
                    clearSelection('ArrowUp');
                    var prevEl2 = getDomPrevNodeEl(textEl);
                    if (prevEl2) { focusNodeEl(prevEl2); }
                }
                break;

            case 'ArrowDown':
                if ((e.metaKey || e.ctrlKey) && e.shiftKey) {
                    // スコープヘッダー: 移動を禁止
                    if (isScopeHeader) { e.preventDefault(); break; }
                    e.preventDefault();
                    saveSnapshot();
                    if (model.moveDown(nodeId)) {
                        renderTree();
                        focusNode(nodeId);
                        scheduleSyncToHost();
                    }
                } else if (e.shiftKey) {
                    // Shift+↓: 複数ノード選択を下に拡張
                    e.preventDefault();
                    if (!selectionAnchorId) {
                        // 初回: 自行のみ選択、フォーカス移動なし
                        selectionAnchorId = nodeId;
                        selectRange(selectionAnchorId, nodeId);
                    } else {
                        // 2回目以降: 従来通り拡張
                        var nextEl = getDomNextNodeEl(textEl);
                        if (nextEl) {
                            var nextElId = nextEl.dataset.id;
                            if (nextElId) { selectRange(selectionAnchorId, nextElId); }
                            focusNodeEl(nextEl);
                        }
                    }
                } else {
                    e.preventDefault();
                    clearSelection('ArrowDown');
                    var nextEl2 = getDomNextNodeEl(textEl);
                    if (nextEl2) { focusNodeEl(nextEl2); }
                }
                break;

            case 'ArrowLeft':
                // Opt+Left は outliner Back に予約 (document keydown で処理)。collapse 無効化。
                if (e.altKey) { break; }
                if (isAtStart && node.children && node.children.length > 0 && !node.collapsed) {
                    e.preventDefault();
                    var leftOffset = getCursorOffset(textEl);
                    toggleCollapse(nodeId);
                    // toggleCollapse は renderTree() を呼ぶので textEl が stale。
                    // 同じ node に focus を戻し、cursor 位置 (先頭) を維持する。
                    var leftNodeEl = treeEl.querySelector('.outliner-node[data-id="' + nodeId + '"]');
                    if (leftNodeEl) {
                        var leftNewTextEl = leftNodeEl.querySelector('.outliner-text');
                        if (leftNewTextEl) {
                            leftNewTextEl.focus();
                            setCursorAtOffset(leftNewTextEl, leftOffset);
                        }
                    }
                }
                break;

            case 'ArrowRight':
                // Opt+Right は outliner Forward に予約。collapse 解除無効化。
                if (e.altKey) { break; }
                if (isAtEnd && node.collapsed) {
                    e.preventDefault();
                    var rightOffset = getCursorOffset(textEl);
                    toggleCollapse(nodeId);
                    // 同じ node に focus を戻し、cursor 位置 (末尾) を維持する。
                    var rightNodeEl = treeEl.querySelector('.outliner-node[data-id="' + nodeId + '"]');
                    if (rightNodeEl) {
                        var rightNewTextEl = rightNodeEl.querySelector('.outliner-text');
                        if (rightNewTextEl) {
                            rightNewTextEl.focus();
                            setCursorAtOffset(rightNewTextEl, rightOffset);
                        }
                    }
                }
                break;

            case 'Escape':
                // 20261106-1700 D8: table の編集モードの Esc = 選択モードの同じセルへ（打った内容は残す）。
                // 検索・ノードの選択を外すのは選択モードの Esc（受け口の onTableSelKeydown）
                if (VIEW_MODE === 'database') {
                    e.preventDefault();
                    var escCell = textEl.closest('.outliner-node');
                    if (escCell) { selectTableCell(escCell); }
                    break;
                }
                // FR-OSM-03（出口 X1）: 選択モードの解除を**明示分岐に昇格**する。
                // 従来は上記「選択状態で文字キー等が来たら clearSelection」ブロックの**副作用**で
                // 消えていただけで、入退出条件が実装上どこにも書かれていなかった（番人も書けない）。
                // 検索クリアとは**両立**させる（副作用経路でも両方走っていたので byte 互換）。
                e.preventDefault();
                if (isSelectMode()) {
                    clearSelection('Escape');
                }
                if (currentSearchResult) {
                    clearSearch();
                }
                break;

            case 'z':
                if ((e.metaKey || e.ctrlKey) && !e.shiftKey) {
                    console.log('[Fractal:cmd+z] handleNodeKeydown.case-z fires. nodeId=', nodeId, 'isAtStart=', isAtStart, 'isAtEnd=', isAtEnd);
                    e.preventDefault();
                    undo();
                    return;
                }
                if ((e.metaKey || e.ctrlKey) && e.shiftKey) {
                    console.log('[Fractal:cmd+shift+z] handleNodeKeydown.case-z fires. nodeId=', nodeId);
                    e.preventDefault();
                    redo();
                    return;
                }
                break;

            case 'y':
                if (e.metaKey || e.ctrlKey) {
                    e.preventDefault();
                    redo();
                    return;
                }
                break;
        }

        // 複数選択時の Backspace/Delete で選択ノードを削除
        if ((e.key === 'Backspace' || e.key === 'Delete') && selectedNodeIds.size > 0) {
            e.preventDefault();
            deleteSelectedNodes();
            return;
        }

        // Cmd+] スコープイン / Cmd+Shift+] スコープアウト (e.code で判定 — JISキーボード等で e.key が異なるため)
        if ((e.metaKey || e.ctrlKey) && (e.key === ']' || e.code === 'BracketRight')) {
            e.preventDefault();
            e.stopPropagation();
            if (e.shiftKey) {
                setScope({ type: 'document' });
            } else {
                if (focusedNodeId) { setScope({ type: 'subtree', rootId: focusedNodeId }); }
            }
            return;
        }

        // Cmd+Shift+F: ヘッダフィルタ検索にフォーカス（以前の Cmd+F の役割）
        if ((e.metaKey || e.ctrlKey) && e.shiftKey && (e.key === 'f' || e.key === 'F')) {
            e.preventDefault();
            e.stopPropagation();
            if (searchInput) { searchInput.focus(); searchInput.select(); }
            return;
        }

        // Cmd+H: テキスト検索/置換ボックス（置換行展開）
        if ((e.metaKey || e.ctrlKey) && !e.shiftKey && (e.key === 'h' || e.key === 'H')) {
            e.preventDefault();
            e.stopPropagation();
            openTextSearchBox(true);
            return;
        }

        // Cmd+Shift+Option+X: チェックボックスを削除 (checked → null)
        if ((e.metaKey || e.ctrlKey) && e.shiftKey && e.altKey && e.code === 'KeyX') {
            e.preventDefault();
            e.stopPropagation();
            saveSnapshot();
            node.checked = null;
            renderTree();
            focusNode(nodeId);
            scheduleSyncToHost();
            return;
        }

        // Cmd+Shift+X: チェックボックスのトグル (なければ追加、あれば true ⇄ false)
        // (Option キー押下時は前段の handler に譲る)
        if ((e.metaKey || e.ctrlKey) && e.shiftKey && !e.altKey && (e.key === 'x' || e.key === 'X' || e.code === 'KeyX')) {
            e.preventDefault();
            e.stopPropagation();
            saveSnapshot();
            if (node.checked === null || node.checked === undefined) {
                node.checked = false;
            } else {
                node.checked = !node.checked;
            }
            renderTree();
            focusNode(nodeId);
            scheduleSyncToHost();
            return;
        }

        // Cmd+Shift+C: ページパスをコピー
        if ((e.metaKey || e.ctrlKey) && e.shiftKey && !e.altKey && (e.key === 'c' || e.key === 'C' || e.code === 'KeyC')) {
            e.preventDefault();
            e.stopPropagation();
            if (selectedNodeIds.size > 0) {
                var pageIds = [];
                var sortedIds = model.getFlattenedIds(true).filter(function(id) {
                    return selectedNodeIds.has(id);
                });
                sortedIds.forEach(function(id) {
                    var n = model.getNode(id);
                    if (n && n.isPage && n.pageId) {
                        pageIds.push(n.pageId);
                    }
                });
                if (pageIds.length > 0) {
                    host.copyPagePaths(pageIds);
                }
            } else {
                if (node.isPage && node.pageId) {
                    host.copyPagePaths([node.pageId]);
                }
            }
            return;
        }

        // Cmd+Shift+Opt+C: 添付ファイルパスをコピー (v0.207.48)
        // mac で Opt 押下時は e.key が "ç" 等になるので e.code === 'KeyC' を fallback に使う
        if ((e.metaKey || e.ctrlKey) && e.shiftKey && e.altKey && (e.key === 'c' || e.key === 'C' || e.code === 'KeyC')) {
            e.preventDefault();
            e.stopPropagation();
            var fileNodeIds = [];
            if (selectedNodeIds.size > 0) {
                var sortedIds2 = model.getFlattenedIds(true).filter(function(id) {
                    return selectedNodeIds.has(id);
                });
                sortedIds2.forEach(function(id) {
                    var n = model.getNode(id);
                    if (n && n.filePath) {
                        fileNodeIds.push(id);
                    }
                });
            } else {
                if (node.filePath) {
                    fileNodeIds.push(nodeId);
                }
            }
            if (fileNodeIds.length > 0 && host.copyAttachedFilePaths) {
                host.copyAttachedFilePaths(fileNodeIds);
            }
            return;
        }

        // spec 20261211-0047-canvas-sidepanel-open D3: Cmd+/（Windows・Linux は Ctrl+/）= この node の page（md）・添付のファイルをサイドパネルで
        // 開く（マインドマップ・キャンバスの Cmd+/ と同じキー。page = openPage = サイドパネルの md・ファイル = openAttachedFileFromNode = Fractal の
        // ビューアで見られるものはサイドパネルのビューア — Cmd+Enter と同じ開き方）。Cmd+Enter と違って page を作らない。どちらも無い node では
        // 何もしない（キーは外へ通す — L-20261202-key-routing-across-panes）。押し続けた repeat はキーを止めるだけで開き直さない（開くたびに
        // サイドパネルの md を読み直して作り直し、戻る履歴を消していた）。データベースモードの outline の列も同じ（編集中 = この keydown・
        // 選択モード = 受け口の onTableSelKeydown から forwardTableSelKeyToRow でここへ — ユーザー依頼 2026-12-13）
        if ((e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && e.key === '/') {   // e.key だけ（md のアクションパレットと同じ — e.code は配列で別の字）
            // spec 20261208-1235-canvas-as-attachment D7: キャンバスのノード = 新しいタブで開く（キャンバスはサイドパネルで開けない — 今の画面を
            // 残して開く代わり）。page と同じく repeat は開き直さない
            var slashCanvas = !(node.isPage && node.pageId) ? OutlinerModel.canvasIdOf(node) : null;
            if ((node.isPage && node.pageId) || node.filePath || slashCanvas) {
                e.preventDefault();
                e.stopPropagation();
                if (e.repeat) { return; }
                if (node.isPage && node.pageId) { openPage(nodeId); } else if (slashCanvas) { openNodeCanvas(nodeId, true); } else { openAttachedFileFromNode(nodeId); }
            }
            return;
        }

        // その他ショートカット
        if ((e.metaKey || e.ctrlKey) && !e.shiftKey) {
            switch (e.key) {
                case 's':
                    e.preventDefault();
                    syncToHostImmediate();
                    host.save();
                    break;
                case 'f':
                    e.preventDefault();
                    e.stopPropagation();
                    openTextSearchBox(false);
                    break;
                case '.':
                    e.preventDefault();
                    toggleCollapse(nodeId);
                    break;
                case 'c':
                    if (selectedNodeIds.size > 0) {
                        // 複数選択時はノードテキスト+ページメタデータをコピー（text/html付き）
                        e.preventDefault();
                        var copyText = getSelectedText();
                        var copyNodesData = getSelectedNodesData();
                        var copyIdC = Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
                        // FR-CBD-03 / HM-9: **生の selectedNodeIds を渡さない**。
                        // host の `buildExportNodesFromOutData` に祖先-子孫の重複排除が無いため、
                        // 生集合だと子孫が「祖先の children」と「トップレベル entry」の 2 箇所に出力され
                        // linkedfd に二重書き出しされる。既存 D&D / メニューと同じ
                        // `selectionExportRoots()`（可視順 + 最上位のみ）を必ず通す。
                        var copyNodeIdsC = selectionExportRoots();
                        writeClipboardWithHtml(copyText, copyNodesData, false, copyIdC, copyNodeIdsC);
                        internalClipboard = {
                            plainText: copyText,
                            isCut: false,
                            nodes: copyNodesData,
                            sourceOutFileKey: currentOutFileKey,
                            copyId: copyIdC,
                            nodeIds: copyNodeIdsC
                        };
                        host.saveOutlinerClipboard(copyText, false, copyNodesData);
                    } else {
                        // 単一ノード: テキスト選択があればブラウザデフォルト、
                        // なければノード全体のテキストをコピー
                        var selC = window.getSelection();
                        if (!selC || selC.isCollapsed) {
                            e.preventDefault();
                            // FR-SE-03 (TASK-03): plain text は \n を空白潰し（外部 paste の行分裂防止）。
                            // nodesData は raw（\n 保持 = 内部/cross paste の往復忠実度）— multi-select と同じ分離
                            var singleText = String(node.text || '').replace(/\n/g, ' ');
                            var singleNodesData = [{
                                text: node.text || '', level: 0,
                                isPage: node.isPage || false,
                                pageId: node.pageId || null,
                                images: (node.images && node.images.length > 0) ? node.images.slice() : [],
                                filePath: node.filePath || null,
                                canvasId: OutlinerModel.canvasIdOf(node)   // spec 20261208-1235 D8: キャンバスも（複数選択の getSelectedNodesData と同じ）
                            }];
                            var copyIdCS = Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
                            // W9: カーソルを置いただけの単一 copy にも nodeIds を載せる（無いと linkedfd の cmd+v が何もしない）
                            writeClipboardWithHtml(singleText, singleNodesData, false, copyIdCS, [nodeId]);
                            internalClipboard = {
                                plainText: singleText,
                                isCut: false,
                                nodes: singleNodesData,
                                sourceOutFileKey: currentOutFileKey,
                                copyId: copyIdCS,
                                nodeIds: [nodeId]
                            };
                            host.saveOutlinerClipboard(singleText, false, singleNodesData);
                        }
                    }
                    break;
                case 'x':
                    if (selectedNodeIds.size > 0) {
                        // 複数選択時はカット（ページメタデータ付き、text/html付き）
                        e.preventDefault();
                        var cutText = getSelectedText();
                        var cutNodesData = getSelectedNodesData();
                        var copyIdX = Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
                        // W9: cut にも nodeIds を載せる（copy と同じ selectionExportRoots。削除の前に取る）。
                        // node は cut で .out から消えるので、host は disk ではなく OutlinerClipboardStore の nodes から書き出す
                        var cutNodeIdsX = selectionExportRoots();
                        writeClipboardWithHtml(cutText, cutNodesData, true, copyIdX, cutNodeIdsX);
                        internalClipboard = {
                            plainText: cutText,
                            isCut: true,
                            nodes: cutNodesData,
                            sourceOutFileKey: currentOutFileKey,
                            copyId: copyIdX,
                            nodeIds: cutNodeIdsX
                        };
                        host.saveOutlinerClipboard(cutText, true, cutNodesData);
                        deleteSelectedNodes();
                    } else {
                        // 単一ノード: テキスト選択があればブラウザデフォルト、
                        // なければノード全体をカット（空にする）
                        var selX = window.getSelection();
                        if (!selX || selX.isCollapsed) {
                            e.preventDefault();
                            // FR-SE-03 (TASK-03): copy 側と同じ分離（plain=潰し / nodesData=raw）
                            var cutSingleText = String(node.text || '').replace(/\n/g, ' ');
                            var cutSingleNodesData = [{
                                text: node.text || '', level: 0,
                                isPage: node.isPage || false,
                                pageId: node.pageId || null,
                                images: (node.images && node.images.length > 0) ? node.images.slice() : [],
                                filePath: node.filePath || null,
                                canvasId: OutlinerModel.canvasIdOf(node)   // spec 20261208-1235 D8: キャンバスも（copy と同じ）
                            }];
                            var copyIdXS = Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
                            writeClipboardWithHtml(cutSingleText, cutSingleNodesData, true, copyIdXS, [nodeId]);
                            internalClipboard = {
                                plainText: cutSingleText,
                                isCut: true,
                                nodes: cutSingleNodesData,
                                sourceOutFileKey: currentOutFileKey,
                                copyId: copyIdXS,
                                nodeIds: [nodeId]
                            };
                            host.saveOutlinerClipboard(cutSingleText, true, cutSingleNodesData);
                            saveSnapshot();
                            // W9: 添付（page / 画像 / ファイル）を外したらアイコンを描き直す（残すと元に添付が見えたまま）
                            var hadAssetXS = !!(node.isPage || node.filePath || (node.images && node.images.length > 0) || OutlinerModel.canvasIdOf(node));
                            // カット: ページ属性とテキストを除去（ノード自体は残す）
                            if (node.isPage) {
                                node.isPage = false;
                                node.pageId = null;
                            }
                            // spec 20261208-1235 D8: キャンバスもページと同じく外す（貼り付け先へ運ぶ — 残すと 2 か所が同じキャンバスを指す）
                            model.removeCanvas(nodeId);
                            if (node.images && node.images.length > 0) {
                                node.images = [];
                            }
                            // W9: 添付ファイルも外す。残すと元 node に 📎 が残り、paste 先と同じ実体を 2 か所が指す（実質複製）
                            if (node.filePath) {
                                node.filePath = null;
                            }
                            model.updateText(nodeId, '');
                            textEl.innerHTML = '';
                            scheduleSyncToHost();
                            if (hadAssetXS) {
                                renderTree();
                                focusNode(nodeId);
                            }
                        }
                    }
                    break;
                // case 'v': paste イベントで処理するため keydown では不要
                case 'a':
                    // Cmd+A: モード分岐 + 2 段階 escalation（FR-MSEL-06 rev3 / ADRL-0116）
                    //
                    // ① 選択モード           → 常に全 node 選択（モード維持）
                    // ② 編集モード・全選択済み → 全 node 選択へ**昇格**（removeAllRanges は selectRange 内で必須実施）
                    // ③ 編集モード・それ以外   → その node の text 全選択（**removeAllRanges を呼ばない**）
                    // ④ 全 node 選択済みで再押下 → ① に落ちて冪等（= no-op）
                    //
                    // 🔴 全分岐で preventDefault（native の全選択が走ると webview のツールバー/パネルまで
                    //    選択される = GitHub issue #2 の症状。outliner-select-all.spec.ts:102 が番人）
                    e.preventDefault();
                    // 🔴 FR-OSM-06 rev1: この case は **mindmap と共有**（handler は 1 箇所）。
                    //    mindmap 面はモード二態を導入しない（本 sprint のスコープ外）ので 2 段階から免除し
                    //    従来どおり 1 段階にする。免除しないと focusNodeText 直後（選択 0 件）に 1 回押す
                    //    既存 TC（mindmap-keyboard TC-168 / outliner-select-all:165）が 1 段目に落ちて壊れる。
                    if (VIEW_MODE === 'mindmap') { selectAllNodes(); break; }
                    if (isSelectMode() || isNodeTextFullySelected(textEl)) {
                        selectAllNodes();
                    } else {
                        selectNodeTextAll(textEl);
                    }
                    break;
                case 'b':
                    // Cmd+B: 太字 (stopPropagationでVSCodeのサイドバー切替を防止)
                    e.preventDefault();
                    e.stopPropagation();
                    applyInlineFormat(nodeId, textEl, '**');
                    return;
                case 'i':
                    // Cmd+I: 斜体
                    e.preventDefault();
                    e.stopPropagation();
                    applyInlineFormat(nodeId, textEl, '*');
                    return;
                case 'e':
                    // Cmd+E: インラインコード
                    e.preventDefault();
                    e.stopPropagation();
                    applyInlineFormat(nodeId, textEl, '`');
                    return;
            }
        }

        // Cmd+Shift ショートカット
        if ((e.metaKey || e.ctrlKey) && e.shiftKey) {
            if (e.key === 's' || e.key === 'S') {
                // Cmd+Shift+S: 取り消し線
                e.preventDefault();
                e.stopPropagation();
                applyInlineFormat(nodeId, textEl, '~~');
                return;
            }
        }
    }

    function handleEnter(node, textEl, offset) {
        var text = node.text;
        var beforeText = text.slice(0, offset);
        var afterText = text.slice(offset);

        // タスクパターン検出: "- [ ] " or "- [x] "
        if (text.match(/^[-*+] \[[ xX]\] /)) {
            var taskText = text.replace(/^[-*+] \[[ xX]\] /, '');
            var isChecked = /^[-*+] \[[xX]\] /.test(text);
            model.updateText(node.id, taskText);
            node.checked = isChecked;
            renderTree();
            focusNode(node.id);
            scheduleSyncToHost();
            return;
        }

        // Enter は常に兄弟として挿入する（子ノードが存在しても）。
        // カーソル先頭 (offset===0) かつ現ノードに text がある場合は、
        // 「空ノードを前に挿入し、現ノード(テキスト+子)はそのまま」の挙動にする。
        // これにより `|a` / `- b(child)` で Enter すると
        //   - ↵
        //   - a
        //     - b
        // となり、a が子ノードに追い出される旧バグを回避。
        var newNode;
        if (offset === 0 && text.length > 0) {
            // 現ノードは変更せず、前に空ノードを挿入
            var siblings = node.parentId
                ? (model.getNode(node.parentId) || {}).children || []
                : model.rootIds;
            var idxInSiblings = siblings.indexOf(node.id);
            if (idxInSiblings <= 0) {
                newNode = model.addNodeAtStart(node.parentId, '');
            } else {
                newNode = model.addNode(node.parentId, siblings[idxInSiblings - 1], '');
            }
        } else {
            // 通常: 現テキストを beforeText に更新し、afterText で兄弟を後ろに作成
            model.updateText(node.id, beforeText);
            newNode = model.addNode(node.parentId, node.id, afterText);
            // 現ノードが展開された子を持っていたら、その子を新兄弟へ移す。
            // これで新ノードは「視覚的にすぐ下の行」に挿入される。
            //   - a|           - a
            //     - b    →     - |
            //                    - b
            if (node.children && node.children.length > 0 && !node.collapsed) {
                var movingChildren = node.children.slice();
                for (var mc = 0; mc < movingChildren.length; mc++) {
                    var childNode = model.getNode(movingChildren[mc]);
                    if (childNode) { childNode.parentId = newNode.id; }
                }
                newNode.children = movingChildren;
                node.children = [];
            }
        }

        // タスクノードの継承
        if (node.checked !== null && node.checked !== undefined) {
            newNode.checked = false;
        }

        renderTree();
        focusNodeAtStart(newNode.id);
        scheduleSyncToHost();
    }

    /** スコープヘッダーでのEnter: 子ノードとして追加（兄弟追加はスコープ外になるため） */
    function handleScopeHeaderEnter(node, textEl, offset) {
        var text = node.text;
        var afterText = text.slice(offset);
        // ヘッダーテキストはカーソル位置までに更新
        model.updateText(node.id, text.slice(0, offset));
        // 子ノードの先頭に新ノード追加
        var newNode = model.addNodeAtStart(node.id, afterText);
        // タスクノード継承
        if (node.checked !== null && node.checked !== undefined) {
            newNode.checked = false;
        }
        renderTree();
        focusNodeAtStart(newNode.id);
        scheduleSyncToHost();
    }

    function handleShiftEnter(node, textEl, offset) {
        var text = node.text;
        var beforeText = text.slice(0, offset);
        var afterText = text.slice(offset);

        // 現在のテキストを前半に更新
        model.updateText(node.id, beforeText);

        // 子ノードとして先頭に追加
        var newNode = model.addNodeAtStart(node.id, afterText);

        // タスクノードの継承
        if (node.checked !== null && node.checked !== undefined) {
            newNode.checked = false;
        }

        // 折りたたまれている場合は展開
        if (node.collapsed) {
            node.collapsed = false;
        }

        renderTree();
        focusNodeAtStart(newNode.id);
        scheduleSyncToHost();
    }

    function _outlinerSubtextHost() {
        return {
            scheduleSyncToHost: function() { scheduleSyncToHost(); },
            syncToHostImmediate: function() { syncToHostImmediate(); },
            focusNode: function(id) { focusNode(id); },
            save: function() { host.save(); }
        };
    }

    /** サブテキストを開いてフォーカス
     * 実装は outliner-cell.js (OutlinerCell.openSubtext) に分離 (TASK-A5, Phase 5 split)。
     */
    // FR-SE-02: node text 内改行（Shift+Enter）。カーソル位置に \n を挿入する。
    // ⚠️ handleShiftEnter（:5510 = Option+Enter の子ノード追加。命名は歴史的経緯）とは別物。
    // 方式: model.text を更新 → renderEditingText で再描画 → カーソルを \n の直後へ復元。
    // getPlainText は textContent ベースで \n を保持し、offset 系も \n を 1 文字として数える
    // （テキストノード内の生文字）ため、cursor/render の共有関数は無変更で成立する。
    function handleNodeTextLineBreak(node, textEl, offset) {
        // 選択範囲があれば削除してから挿入（contenteditable の通常の置換挿入と同じ意味論）
        var sel = window.getSelection();
        if (sel && sel.rangeCount && !sel.isCollapsed) {
            var r = sel.getRangeAt(0);
            if (textEl.contains(r.commonAncestorContainer)) {
                r.deleteContents();
                offset = getCursorOffset(textEl);
            }
        }
        var cur = getPlainText(textEl);
        var next = cur.slice(0, offset) + '\n' + cur.slice(offset);
        model.updateText(node.id, next);
        textEl.innerHTML = renderEditingText(next);
        setCursorAtOffset(textEl, offset + 1);
        saveSnapshotDebounced();
        scheduleSyncToHost();
        // FR-SE-04 (TASK-04): 改行挿入は先頭行を変えうる text 変異なので、input/compositionend
        // 経路と対称に H1 同期を発火（内部で isPage/pageId/_applyingH1ToNode を自己ガード）。
        // 先頭行が変わらない場合も host 側 writeFileIfChanged で no-op。
        syncPageH1FromNodeText(node.id);
    }

    function openSubtext(nodeId) {
        return OutlinerCell.openSubtext({ nodeId: nodeId, treeEl: treeEl, model: model });
    }

    /** サブテキストから抜ける
     * 実装は outliner-cell.js (OutlinerCell.closeSubtext) に分離 (TASK-A5, Phase 5 split)。
     */
    function closeSubtext(nodeId, subtextEl) {
        return OutlinerCell.closeSubtext({
            nodeId: nodeId,
            subtextEl: subtextEl,
            model: model,
            host: _outlinerSubtextHost()
        });
    }

    /** サブテキスト用キーハンドラ
     * 実装は outliner-cell.js (OutlinerCell.handleSubtextKeydown) に分離 (TASK-A5, Phase 5 split)。
     */
    function handleSubtextKeydown(e, nodeId, subtextEl, textEl) {
        return OutlinerCell.handleSubtextKeydown({
            event: e,
            nodeId: nodeId,
            subtextEl: subtextEl,
            model: model,
            host: _outlinerSubtextHost()
        });
    }

    function handleBackspaceAtStart(node, textEl) {
        // チェックボックスがあるノード: backspace で先にチェックボックスを削除
        // (削除後に再度 backspace でテキスト先頭の通常挙動)
        if (node.checked === true || node.checked === false) {
            node.checked = null;
            renderTree();
            // 同 nodeId の textEl を取り直して focus を先頭に
            var nEl = treeEl.querySelector('.outliner-node[data-id="' + node.id + '"]');
            if (nEl) {
                var nTxt = nEl.querySelector('.outliner-text');
                if (nTxt) {
                    nTxt.focus();
                    setCursorAtOffset(nTxt, 0);
                }
            }
            scheduleSyncToHost();
            return;
        }

        var prevId = model.getPreviousVisibleId(node.id);

        if (!prevId) {
            if ((node.text || '').length === 0 && model.rootIds.length > 1) {
                var nextId = model.getNextVisibleId(node.id);
                model.removeNode(node.id);
                if (currentScope.type === 'subtree' && !model.getNode(currentScope.rootId)) {
                    setScope({ type: 'document' });
                }
                renderTree();
                if (nextId) { focusNodeAtStart(nextId); }
                scheduleSyncToHost();
            }
            return;
        }

        var prevNode = model.getNode(prevId);
        if (!prevNode) { return; }

        if ((node.text || '').length === 0 && (!node.children || node.children.length === 0)) {
            // 空ノード+子なし: 単純削除
            model.removeNode(node.id);
            if (currentScope.type === 'subtree' && !model.getNode(currentScope.rootId)) {
                setScope({ type: 'document' });
            }
            renderTree();
            focusNode(prevId);
            scheduleSyncToHost();
        } else if ((node.text || '').length === 0 && node.children && node.children.length > 0) {
            // 空ノード+子あり: 子を親レベルに昇格（デインデント）して空ノード削除
            var emptyParentId = node.parentId;
            var parentSiblings = emptyParentId ? model.getNode(emptyParentId).children : model.rootIds;
            var emptyIndex = parentSiblings.indexOf(node.id);
            // 子ノードのIDをコピーし、nodeのchildrenをクリア（removeNodeの再帰削除を防ぐ）
            var promotedIds = node.children.slice();
            node.children = [];
            // 親のchildren/rootIdsから空ノードを除去してノード削除
            parentSiblings.splice(emptyIndex, 1);
            delete model.nodes[node.id];
            // 子ノードを元の位置に挿入（デインデント）
            for (var ci = 0; ci < promotedIds.length; ci++) {
                var promotedNode = model.nodes[promotedIds[ci]];
                if (promotedNode) {
                    promotedNode.parentId = emptyParentId;
                    parentSiblings.splice(emptyIndex + ci, 0, promotedIds[ci]);
                }
            }
            if (currentScope.type === 'subtree' && !model.getNode(currentScope.rootId)) {
                setScope({ type: 'document' });
            }
            renderTree();
            focusNode(prevId);
            scheduleSyncToHost();
        } else {
            var prevText = prevNode.text || '';
            var curText = node.text || '';
            var cursorPos = prevText.length;

            model.updateText(prevId, prevText + curText);

            // 子ノードを前のノードに移動。
            // 注意: node.children を空配列にしてから removeNode を呼ばないと、
            // removeNode は再帰的に子も削除するため、移動済みの子が消える (bug fix)
            if (node.children && node.children.length > 0) {
                for (var i = 0; i < node.children.length; i++) {
                    var childId = node.children[i];
                    model.nodes[childId].parentId = prevId;
                    prevNode.children.push(childId);
                }
                node.children = [];
            }

            model.removeNode(node.id);
            if (currentScope.type === 'subtree' && !model.getNode(currentScope.rootId)) {
                setScope({ type: 'document' });
            }
            renderTree();

            var prevNodeEl = treeEl.querySelector('.outliner-node[data-id="' + prevId + '"]');
            if (prevNodeEl) {
                var prevTextEl = prevNodeEl.querySelector('.outliner-text');
                if (prevTextEl) {
                    prevTextEl.focus();
                    setCursorAtOffset(prevTextEl, cursorPos);
                }
            }
            scheduleSyncToHost();
        }
    }

    function handleTab(node, textEl) {
        if (model.indentNode(node.id)) {
            var offset = getCursorOffset(textEl);
            renderTree();
            var nodeEl = treeEl.querySelector('.outliner-node[data-id="' + node.id + '"]');
            if (nodeEl) {
                var newTextEl = nodeEl.querySelector('.outliner-text');
                if (newTextEl) {
                    newTextEl.focus();
                    setCursorAtOffset(newTextEl, offset);
                }
            }
            scheduleSyncToHost();
        }
    }

    function handleShiftTab(node, textEl) {
        if (model.outdentNode(node.id)) {
            var offset = getCursorOffset(textEl);
            renderTree();
            var nodeEl = treeEl.querySelector('.outliner-node[data-id="' + node.id + '"]');
            if (nodeEl) {
                var newTextEl = nodeEl.querySelector('.outliner-text');
                if (newTextEl) {
                    newTextEl.focus();
                    setCursorAtOffset(newTextEl, offset);
                }
            }
            scheduleSyncToHost();
        }
    }

    // --- 折りたたみ (Phase F1.5: flat 単一化) ---

    function toggleCollapse(nodeId) {
        var node = model.getNode(nodeId);
        if (!node || !node.children || node.children.length === 0) { return; }

        node.collapsed = !node.collapsed;

        // flat mode: collapsed parent の子は DOM から消える/再表示されるので renderTree で再描画
        renderTree();
        scheduleSyncToHost();
    }

    // --- ページ機能 ---

    function makePage(nodeId) {
        saveSnapshot();
        var node = model.getNode(nodeId);
        if (!node) { return; }
        // Clear filePath when making page (mutual exclusion)
        node.filePath = null;
        var pageId = model.makePage(nodeId);
        if (!pageId) { return; }

        // FR-SE-04 (TASK-05): H1 は 1 行のみ — 先頭行だけ渡す（syncPageH1FromNodeText と同じ規則）。
        // node.text 自体は不変（tree は複数行のまま）。raw を渡すと継続行が page md の本文に漏れる
        host.makePage(nodeId, pageId, String(node.text || '').split('\n')[0].trim());
        renderTree();
        scheduleSyncToHost();
    }

    function removePage(nodeId) {
        saveSnapshot();
        var pageId = model.removePage(nodeId);
        if (pageId) {
            host.removePage(nodeId, pageId);
        }
        renderTree();
        scheduleSyncToHost();
    }

    // --- キャンバス（spec 20261208-1235-canvas-as-attachment D5 / D6 / D7）---
    //   欄 canvasId（ページとは別の欄 — 1 つのノードにはどちらか 1 つ）。作る・外すは makePage / removePage と同じ順（webview がノードの欄を
    //   書き、host が note の直下に <canvasId>.canvas を作る — 外すはノードから外すだけでファイルは残す）。1 操作 = undo 1 回

    /** ツリーのキャンバスと同じアイコン（固定の svg） */
    var CANVAS_ICON_SVG = '<svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="3" width="18" height="18" rx="2"/><rect x="6.5" y="6.5" width="4.5" height="4.5" rx="0.5"/><rect x="13" y="13" width="4.5" height="4.5" rx="0.5"/><path d="M11 9h3.5a1 1 0 0 1 1 1v3"/></svg>';

    /** このノードにキャンバスを付けられるか（ページ・キャンバスが無く、host に作る口がある — 単体の outliner では出さない） */
    function canMakeCanvas(node) {
        return !!(node && !node.isPage && !node.pageId && !OutlinerModel.canvasIdOf(node) && host && typeof host.makeCanvas === 'function');
    }

    function makeCanvas(nodeId) {
        var node = model.getNode(nodeId);
        if (!canMakeCanvas(node)) { return; }
        saveSnapshot();
        var canvasId = model.makeCanvas(nodeId);
        if (!canvasId) { return; }
        host.makeCanvas(nodeId, canvasId, String(node.text || '').split('\n')[0].trim());
        renderTree();
        scheduleSyncToHost();
    }

    function removeCanvas(nodeId) {
        var node = model.getNode(nodeId);
        var canvasId = node ? OutlinerModel.canvasIdOf(node) : null;
        if (!canvasId) { return; }
        saveSnapshot();
        model.removeCanvas(nodeId);
        if (typeof host.removeCanvas === 'function') { host.removeCanvas(nodeId, canvasId); }
        renderTree();
        scheduleSyncToHost();
    }

    /** D7: ノードのキャンバスを開く（newTab = 新しいタブ / 今のタブ = 戻るで outliner へ）。パスは host が開いている .out の場所から解く */
    function openNodeCanvas(nodeId, newTab) {
        var node = model.getNode(nodeId);
        var canvasId = node ? OutlinerModel.canvasIdOf(node) : null;
        if (!canvasId || !host || typeof host.openNodeCanvas !== 'function') { return; }
        host.openNodeCanvas(nodeId, canvasId, !!newTab);
    }

    /** ファイル添付ノード → ホストに開くよう要求（viewer で開いたら ✗ / Esc の close でこのノードへ戻す） */
    function openAttachedFileFromNode(nodeId) {
        viewerOriginNodeId = nodeId;
        host.openAttachedFile(nodeId);
    }

    /** ページノードクリック → ホストにサイドパネルで開くよう要求 */
    function openPage(nodeId) {
        var node = model.getNode(nodeId);
        if (!node || !node.isPage || !node.pageId) { return; }
        sidePanelOriginNodeId = nodeId;
        viewerOriginNodeId = null;
        host.openPageInSidePanel(nodeId, node.pageId);
    }

    // --- ページタイトル ---

    function setupPageTitle() {
        var isComposing = false;
        pageTitleInput.addEventListener('compositionstart', function() {
            isComposing = true;
        });
        pageTitleInput.addEventListener('compositionend', function() {
            isComposing = false;
            // ★1テンポ遅れバグ修正: 実ブラウザ（Chromium）では compositionend 発火時点で
            // input.value に確定文字がまだ反映されていないことがある（compositionend→input の順で
            // value が更新される）。ここで同期的に読むと「1つ前の確定値」を送ってしまい 1 テンポ遅れる。
            // 次 tick（value 反映後）に読んで flush することで最新の確定値を即 tree へ反映する。
            setTimeout(function() {
                model.title = pageTitleInput.value;
                syncToHostImmediate(); // pending debounce を clear して即送信
            }, 0);
        });
        pageTitleInput.addEventListener('input', function() {
            if (!isComposing) {
                model.title = pageTitleInput.value;
                // 非 IME の通常入力は debounce（連続打鍵で送信を間引く）。確定は blur/Enter で flush。
                scheduleSyncToHost();
            }
        });
        // blur（フォーカスを外す = 確定）で tree へ即反映
        pageTitleInput.addEventListener('blur', function() {
            model.title = pageTitleInput.value;
            syncToHostImmediate();
        });
        // Enterでツリーにフォーカス移動（確定として即送信してから移動）
        pageTitleInput.addEventListener('keydown', function(e) {
            if (e.isComposing || e.keyCode === 229) { return; }
            if (e.key === 'Enter') {
                e.preventDefault();
                e.stopPropagation();
                model.title = pageTitleInput.value;
                syncToHostImmediate();
                focusFirstVisibleNode();
            }
        });
    }

    // --- 検索 ---

    var searchClearBtn = null;

    function updateSearchClearButton() {
        if (searchClearBtn) {
            searchClearBtn.style.display = (searchInput && searchInput.value.length > 0) ? '' : 'none';
        }
    }

    /** 全 node の tags + multiselect option label を集計し、頻度降順で配列を返す */
    function computeAllTagsSorted() {
        var counts = {};
        if (!model || !model.nodes) return [];
        // text 列値内の literal タグ抽出用 (parseTags と同じパターン)
        var textTagRegex = /(?:^|[^&#\w\p{L}])([#@][\w\p{L}][\w\p{L}-]*)/gu;
        for (var nid in model.nodes) {
            var n = model.nodes[nid];
            if (n.tags && n.tags.length) {
                for (var i = 0; i < n.tags.length; i++) {
                    var t = n.tags[i];
                    counts[t] = (counts[t] || 0) + 1;
                }
            }
            // 列値からタグ集計
            if (n.columnValues && model.columns) {
                for (var ci = 0; ci < model.columns.length; ci++) {
                    var col = model.columns[ci];
                    var v = n.columnValues[col.id];
                    if (v === undefined || v === null) continue;
                    if (col.type === 'multiselect' && Array.isArray(v) && col.options) {
                        // multiselect: 選択された option label
                        for (var vi = 0; vi < v.length; vi++) {
                            for (var oi = 0; oi < col.options.length; oi++) {
                                if (col.options[oi].id === v[vi]) {
                                    var lbl = col.options[oi].label || '';
                                    if (lbl) counts[lbl] = (counts[lbl] || 0) + 1;
                                }
                            }
                        }
                    } else if (col.type === 'text' && typeof v === 'string') {
                        // text 列: 値内の #xxx / @xxx (インラインコード/URL内は除外)
                        var cleaned = v.replace(/`[^`]*`/g, '').replace(/https?:\/\/\S+/g, '');
                        textTagRegex.lastIndex = 0;
                        var m;
                        while ((m = textTagRegex.exec(cleaned)) !== null) {
                            var tt = m[1];
                            if (tt) counts[tt] = (counts[tt] || 0) + 1;
                        }
                    }
                }
            }
        }
        var arr = Object.keys(counts).map(function (t) { return { tag: t, count: counts[t] }; });
        arr.sort(function (a, b) {
            if (b.count !== a.count) return b.count - a.count;
            return a.tag.localeCompare(b.tag);
        });
        return arr;
    }

    var tagSuggestBar = null;
    // FR-TK-01: tag サジェストのキーボード roving。-1 = 非選択。
    // one-shot state: renderTagSuggestBar 再描画 / hideTagSuggestBar / input blur で必ず -1 にリセット。
    var tagSuggestKbdIndex = -1;

    /**
     * FR-TK-01: 選択中の tag を Search box へ反映する共通処理（click と Enter で共有・二重実装禁止）。
     * 既存 click と同じ規則 = 既存値に空白区切りで追記 + executeSearch。
     */
    function applyTagToSearch(tag) {
        if (!searchInput || !tag) return;
        var current = (searchInput.value || '').trim();
        var newVal = current ? (current + ' ' + tag) : tag;
        searchInput.value = newVal;
        if (typeof executeSearch === 'function') executeSearch();
        if (typeof updateSearchClearButton === 'function') updateSearchClearButton();
        searchInput.focus();
    }

    /** roving ハイライトを DOM に反映（.kbd-active 付け替え + scrollIntoView）。 */
    function updateTagSuggestKbdHighlight() {
        if (!tagSuggestBar) return;
        var items = tagSuggestBar.querySelectorAll('.outliner-tag-suggest-item');
        for (var i = 0; i < items.length; i++) {
            if (i === tagSuggestKbdIndex) {
                items[i].classList.add('kbd-active');
                if (typeof items[i].scrollIntoView === 'function') {
                    items[i].scrollIntoView({ inline: 'nearest', block: 'nearest' });
                }
            } else {
                items[i].classList.remove('kbd-active');
            }
        }
    }

    /** roving 選択を解除（index=-1 + ハイライト消去）。 */
    function resetTagSuggestKbd() {
        tagSuggestKbdIndex = -1;
        if (tagSuggestBar) {
            var items = tagSuggestBar.querySelectorAll('.outliner-tag-suggest-item.kbd-active');
            for (var i = 0; i < items.length; i++) items[i].classList.remove('kbd-active');
        }
    }

    /** サジェストバーが現在表示中か（roving の前提）。 */
    function isTagSuggestBarVisible() {
        return !!(tagSuggestBar && tagSuggestBar.style.display !== 'none' &&
            tagSuggestBar.querySelectorAll('.outliner-tag-suggest-item').length > 0);
    }

    function renderTagSuggestBar() {
        if (!tagSuggestBar) tagSuggestBar = document.querySelector('.outliner-tag-suggest-bar');
        if (!tagSuggestBar) return;
        // 再描画は roving state をリセット（stale ハイライト防止・one-shot clear 契機）
        tagSuggestKbdIndex = -1;
        var tags = computeAllTagsSorted();
        if (tags.length === 0) {
            tagSuggestBar.innerHTML = '';
            tagSuggestBar.style.display = 'none';
            return;
        }
        tagSuggestBar.innerHTML = '';
        for (var i = 0; i < tags.length; i++) {
            (function (t) {
                var btn = document.createElement('span');
                btn.className = 'outliner-tag-suggest-item';
                btn.textContent = t.tag;
                btn.title = t.tag + ' (' + t.count + ')';
                btn.addEventListener('mousedown', function (ev) {
                    // input の blur を阻止して click を成立させる
                    ev.preventDefault();
                });
                btn.addEventListener('click', function (ev) {
                    ev.preventDefault();
                    ev.stopPropagation();
                    applyTagToSearch(t.tag);
                    resetTagSuggestKbd();
                });
                tagSuggestBar.appendChild(btn);
            })(tags[i]);
        }
        tagSuggestBar.style.display = 'flex';
    }

    function hideTagSuggestBar() {
        if (!tagSuggestBar) tagSuggestBar = document.querySelector('.outliner-tag-suggest-bar');
        // one-shot clear 契機: バー非表示時に roving state を必ずリセット
        tagSuggestKbdIndex = -1;
        if (tagSuggestBar) tagSuggestBar.style.display = 'none';
    }

    function setupSearchBar() {
        if (!searchInput) { return; }

        // タグ候補バー: focus で表示、blur で非表示 (click を成立させるため少し遅延)
        searchInput.addEventListener('focus', function () {
            renderTagSuggestBar();
        });
        searchInput.addEventListener('blur', function () {
            // chip の mousedown で preventDefault してるので focus は失われない。
            // 他の場所をクリックしたら即座に hide。
            hideTagSuggestBar();
        });

        // 検索ボックスを undo/redo 対象から完全に外す:
        // 1. beforeinput で historyUndo/Redo を block (capture phase)
        // 2. input イベント時に inputType=historyUndo/Redo を検出 → 即座に value を消す
        //    (beforeinput の preventDefault が一部ブラウザで無効な場合の fallback)
        searchInput.addEventListener('beforeinput', function(e) {
            if (e.inputType === 'historyUndo' || e.inputType === 'historyRedo') {
                e.preventDefault();
                e.stopPropagation();
            }
        }, true); // capture phase
        var lastUserValue = '';
        searchInput.addEventListener('input', function(e) {
            // 通常の入力時は記録
            if (e.inputType !== 'historyUndo' && e.inputType !== 'historyRedo') {
                lastUserValue = searchInput.value;
                return;
            }
            // native undo/redo が走った場合: 即座に lastUserValue へ revert
            searchInput.value = lastUserValue;
            updateSearchClearButton();
            e.stopImmediatePropagation();
        }, true); // capture phase

        // クリアボタン
        searchClearBtn = document.querySelector('.outliner-search-clear-btn');
        if (searchClearBtn) {
            searchClearBtn.addEventListener('mousedown', function(e) { e.preventDefault(); });
            searchClearBtn.addEventListener('click', function() {
                clearSearch();
                updatePinnedTagBar();
                updateSearchClearButton();
                if (focusedNodeId) { focusNode(focusedNodeId); }
            });
        }

        var debounceTimer = null;
        var isSearchComposing = false;

        searchInput.addEventListener('compositionstart', function() {
            isSearchComposing = true;
        });
        searchInput.addEventListener('compositionend', function() {
            isSearchComposing = false;
            clearTimeout(debounceTimer);
            executeSearch();
            updateSearchClearButton();
        });

        searchInput.addEventListener('input', function() {
            // FR-TK-01: ユーザー入力で roving 選択をリセット（stale ハイライト防止・one-shot clear 契機）。
            // ※ applyTagToSearch の value 代入は input event を発火しないので、ここは実ユーザー入力のみ通る。
            resetTagSuggestKbd();
            if (isSearchComposing) return;
            updatePinnedTagBar();
            updateSearchClearButton();
            clearTimeout(debounceTimer);
            debounceTimer = setTimeout(function() {
                executeSearch();
            }, 200);
        });

        searchInput.addEventListener('keydown', function(e) {
            // FR-TK-01: tag サジェストのキーボード roving。フォーカスは input のまま・視覚ハイライトのみ。
            // 3 view 共通ヘッダなので mindmap 分岐より前に処理し全 view で効かせる（NFR-TK/TS-01）。
            // handler が二重登録された環境でも同一イベントで roving を 2 回進めないよう dedup
            // （既存 __mmSearchNextHandled と同型。ArrowRight/Enter は非冪等なので必須）。
            if (e.__tagRovingHandled) { e.preventDefault(); return; }
            var barVisible = isTagSuggestBarVisible();
            if (e.key === 'ArrowDown') {
                // バー表示中 && 未選択 → 1 個目を選択。表示中でなければ素通し。
                if (barVisible && tagSuggestKbdIndex === -1) {
                    var itemsD = tagSuggestBar.querySelectorAll('.outliner-tag-suggest-item');
                    if (itemsD.length > 0) {
                        tagSuggestKbdIndex = 0;
                        updateTagSuggestKbdHighlight();
                        e.__tagRovingHandled = true;
                        e.preventDefault();
                        return;
                    }
                }
            } else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
                // roving 選択中のみ移動（端で停止・循環しない）+ preventDefault。
                // index=-1 は素通し（input 内カーソル移動・Opt+Arrow の既存挙動も維持）。
                if (barVisible && tagSuggestKbdIndex >= 0 && !e.altKey && !e.metaKey && !e.ctrlKey) {
                    var itemsLR = tagSuggestBar.querySelectorAll('.outliner-tag-suggest-item');
                    var last = itemsLR.length - 1;
                    if (e.key === 'ArrowRight') {
                        if (tagSuggestKbdIndex < last) tagSuggestKbdIndex++;
                    } else {
                        if (tagSuggestKbdIndex > 0) tagSuggestKbdIndex--;
                    }
                    updateTagSuggestKbdHighlight();
                    e.__tagRovingHandled = true;
                    e.preventDefault();
                    return;
                }
            } else if (e.key === 'Enter') {
                // roving 選択中 → 該当 tag を反映（click と同規則）+ 選択解除。
                if (barVisible && tagSuggestKbdIndex >= 0) {
                    var itemsE = tagSuggestBar.querySelectorAll('.outliner-tag-suggest-item');
                    if (tagSuggestKbdIndex < itemsE.length) {
                        applyTagToSearch(itemsE[tagSuggestKbdIndex].textContent);
                    }
                    resetTagSuggestKbd();
                    e.__tagRovingHandled = true;
                    e.preventDefault();
                    return;
                }
                // index=-1 → 従来（検索実行）へ落ちる
            } else if (e.key === 'ArrowUp' || e.key === 'Escape') {
                // roving 選択中 → 選択解除のみ（Esc の既存挙動は横取りせず、選択中のみ抜ける）。
                if (tagSuggestKbdIndex >= 0) {
                    resetTagSuggestKbd();
                    e.__tagRovingHandled = true;
                    e.preventDefault();
                    return;
                }
                // index=-1 → Esc は従来（検索クリア）へ落ちる
            }

            // [M] iteration 29 / TASK-79: mindmap モードの検索は「Enter で次の一致へ巡回中央化」。
            // Escape でハイライト解除。絞り込み系 (currentSearchResult) は使わない。
            if (VIEW_MODE === 'mindmap') {
                if (e.key === 'Escape') {
                    e.preventDefault();
                    if (typeof MindmapInteractions !== 'undefined') { MindmapInteractions.clearSearch(); }
                    return;
                } else if (e.key === 'Enter') {
                    e.preventDefault();
                    // 同一 Enter イベントで handler が二重登録環境でも 1 回だけ進める (dedupe)。
                    if (e.__mmSearchNextHandled) { return; }
                    e.__mmSearchNextHandled = true;
                    if (typeof MindmapInteractions !== 'undefined') {
                        // 未検索 (ハイライトなし) なら現在の入力で検索、既に検索済みなら次へ巡回。
                        if (searchInput.value.trim()) { MindmapInteractions.searchNext(); }
                    }
                    return;
                }
                // それ以外のキーは通常の入力処理 (debounce → executeSearch) に委ねる。
            }
            if (e.key === 'Escape') {
                e.preventDefault();
                clearSearch();
                if (focusedNodeId) { focusNode(focusedNodeId); }
            } else if (e.key === 'Enter') {
                e.preventDefault();
                if (currentSearchResult && currentSearchResult.size > 0) {
                    var firstMatch = currentSearchResult.values().next().value;
                    focusNode(firstMatch);
                }
            } else if ((e.metaKey || e.ctrlKey) && e.key === 'z') {
                // Bug fix: 検索ボックスフォーカス時に cmd+z すると input 要素の native undo が
                // 走り、削除した検索文字が復活していた (めちゃ分かりづらい)。
                // 検索ボックスは undo/redo 対象から外す方針: 状態戻しは Back/Forward ボタン経由のみ。
                // 当 handler で preventDefault することで native undo を無効化し、cmd+z 自体を無動作にする。
                e.preventDefault();
                e.stopPropagation();
            } else if (e.altKey && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
                // 検索ボックスフォーカス時の Opt+Left/Right は outliner Back/Forward に委譲
                // (input 要素の native cursor word-jump を抑制)
                e.preventDefault();
                e.stopPropagation();
                if (e.key === 'ArrowLeft') { navigateBack(); }
                else { navigateForward(); }
            }
        });

        // 検索モード切替ボタン
        if (searchModeToggleBtn) {
            searchModeToggleBtn.addEventListener('click', function() {
                pushNavState();
                isNavigating = true;
                searchFocusMode = !searchFocusMode;
                updateSearchModeButton();
                if (searchInput.value.trim()) {
                    executeSearch();
                }
                isNavigating = false;
                updateNavButtons();
                scheduleSyncToHost();
            });
        }

        // メニューボタン
        if (menuBtn) {
            menuBtn.addEventListener('click', function(e) {
                e.stopPropagation();
                toggleMenuDropdown();
            });
        }

        // Undo/Redo ボタン
        if (undoBtn) {
            undoBtn.addEventListener('mousedown', function(e) { e.preventDefault(); });
            undoBtn.addEventListener('click', function() { undo(); });
        }
        if (redoBtn) {
            redoBtn.addEventListener('mousedown', function(e) { e.preventDefault(); });
            redoBtn.addEventListener('click', function() { redo(); });
        }

        // Navigation Back/Forward ボタン
        if (navBackBtn) {
            navBackBtn.addEventListener('mousedown', function(e) { e.preventDefault(); });
            navBackBtn.addEventListener('click', function() { navigateBack(); });
        }
        if (navForwardBtn) {
            navForwardBtn.addEventListener('mousedown', function(e) { e.preventDefault(); });
            navForwardBtn.addEventListener('click', function() { navigateForward(); });
        }
    }

    function toggleMenuDropdown() {
        var existing = document.querySelector('.outliner-menu-dropdown');
        if (existing) {
            existing.remove();
            return;
        }
        var dropdown = document.createElement('div');
        dropdown.className = 'outliner-menu-dropdown';

        // Open in Text Editor
        var openTextEditorItem = document.createElement('button');
        openTextEditorItem.className = 'menu-item';
        openTextEditorItem.setAttribute('data-action', 'openInTextEditor'); // showOpenInTextEditor=false で CSS 非表示
        openTextEditorItem.textContent = i18n.openInTextEditor || 'Open in Text Editor';
        openTextEditorItem.title = i18n.openInTextEditor || 'Open in Text Editor';
        openTextEditorItem.addEventListener('click', function() {
            dropdown.remove();
            host.openInTextEditor();
        });
        dropdown.appendChild(openTextEditorItem);

        // Copy File Path
        var copyPathItem = document.createElement('button');
        copyPathItem.className = 'menu-item';
        copyPathItem.textContent = i18n.copyPath || 'Copy File Path';
        copyPathItem.addEventListener('click', function() {
            dropdown.remove();
            host.copyFilePath();
        });
        dropdown.appendChild(copyPathItem);

        // Notes mode ではpageDirが自動管理のため Set page directory を非表示
        if (!document.querySelector('.notes-layout')) {
            var setPageDirItem = document.createElement('button');
            setPageDirItem.className = 'menu-item';
            setPageDirItem.textContent = i18n.outlinerSetPageDir || 'Set page directory...';
            setPageDirItem.addEventListener('click', function() {
                dropdown.remove();
                host.setPageDir();
            });
            dropdown.appendChild(setPageDirItem);

            // 画像フォルダ設定
            var setImageDirItem = document.createElement('button');
            setImageDirItem.className = 'menu-item';
            setImageDirItem.textContent = i18n.outlinerSetImageDir || 'Set image directory...';
            setImageDirItem.addEventListener('click', function() {
                dropdown.remove();
                host.setOutlinerImageDir();
            });
            dropdown.appendChild(setImageDirItem);

            // ファイルフォルダ設定
            var setFileDirItem = document.createElement('button');
            setFileDirItem.className = 'menu-item';
            setFileDirItem.textContent = i18n.outlinerSetFileDir || 'Set file directory...';
            setFileDirItem.addEventListener('click', function() {
                dropdown.remove();
                host.setFileDir();
            });
            dropdown.appendChild(setFileDirItem);
        }

        // .mdファイルインポート
        var importMdItem = document.createElement('button');
        importMdItem.className = 'menu-item';
        importMdItem.textContent = i18n.importMdFilesMenu || 'Import .md files...';
        importMdItem.addEventListener('click', function() {
            dropdown.remove();
            host.importMdFilesDialog(focusedNodeId);
        });
        dropdown.appendChild(importMdItem);

        // 任意ファイルインポート
        var importFileItem = document.createElement('button');
        importFileItem.className = 'menu-item';
        importFileItem.textContent = i18n.importFilesMenu || 'Import any files...';
        importFileItem.addEventListener('click', function() {
            dropdown.remove();
            host.importFilesDialog(focusedNodeId);
        });
        dropdown.appendChild(importFileItem);

        // FR-OIF-01: フォルダインポート（選んだフォルダの中身を階層 node で再現）
        var importFolderItem = document.createElement('button');
        importFolderItem.className = 'menu-item';
        importFolderItem.textContent = i18n.importFolderMenu || 'Import folder...';
        importFolderItem.addEventListener('click', function() {
            dropdown.remove();
            host.importFolderDialog(focusedNodeId);
        });
        dropdown.appendChild(importFolderItem);

        // FR-EXF-01: フォルダ書き出し（node 木をフォルダ＆ファイル構成で出力）。
        // 対象 = focus 中 node の subtree（focus 無しは outline 全体）
        var exportFolderItem = document.createElement('button');
        exportFolderItem.className = 'menu-item';
        exportFolderItem.textContent = i18n.exportFolderMenu || 'Export folder...';
        exportFolderItem.addEventListener('click', function() {
            dropdown.remove();
            if (typeof host.exportOutlinerFolder !== 'function') { return; }
            // focus が無い / stale（updateData 後に消えた id）なら outline 全体にフォールバック。
            // ここで node の実在を確認しないと payload に null が混ざる（TC-EXF-08 が番人）
            var exTarget = (focusedNodeId && model && model.getNode(focusedNodeId)) ? focusedNodeId : null;
            var tree = buildExportTree(exTarget);
            host.exportOutlinerFolder(Array.isArray(tree) ? tree : [tree]);
        });
        dropdown.appendChild(exportFolderItem);

        // FR-B05: アプリ内リンクをコピー (Notes mode のみ)。
        // OUT link = fractal://note/{folder}/{outFileId}（nodeId なし・md/page セグメントなし）を
        // src/shared/inapp-link-utils.js（唯一の生成元）で組み立て、表示テキストは outliner タイトル
        // （model.title）。title の [] は markdown link ラベルを壊さないよう除去する。
        var menuNotesLayoutEl = document.querySelector('.notes-layout');
        if (menuNotesLayoutEl && typeof window.InAppLinkUtils !== 'undefined') {
            var copyInAppItem = document.createElement('button');
            copyInAppItem.className = 'menu-item';
            copyInAppItem.textContent = i18n.copyInAppLink || 'Copy In-App Link';
            copyInAppItem.addEventListener('click', function() {
                dropdown.remove();
                var folderName = menuNotesLayoutEl.dataset.noteFolderName;
                var outFileId = (typeof notesFilePanel !== 'undefined' && notesFilePanel.getCurrentOutFileId)
                    ? notesFilePanel.getCurrentOutFileId() : null;
                if (!folderName || !outFileId) { return; }
                var title = (model && model.title ? model.title : '') || 'Untitled';
                var link = window.InAppLinkUtils.buildOutLink(folderName, outFileId);
                var mdLink = '[' + title.replace(/[\[\]]/g, '') + '](' + link + ')';
                navigator.clipboard.writeText(mdLink);
            });
            dropdown.appendChild(copyInAppItem);
        }

        // 検索バーを基準に配置（メニューボタンの直下に表示）
        var searchBar = document.querySelector('.outliner-search-bar');
        // スクロールの中の検索バーは sticky（top: 36px で 1 行目の直下に止める）。relative で上書きすると top の 36px だけ
        // 下へずれ、1 行目との間に空白の行ができる（閉じても戻らない）。sticky も absolute の子の基準になるので、static のときだけ足す
        if (window.getComputedStyle(searchBar).position === 'static') {
            searchBar.style.position = 'relative';
        }
        searchBar.appendChild(dropdown);

        // メニューボタンの位置を基準にright値を計算
        var barRect = searchBar.getBoundingClientRect();
        var btnRect = menuBtn.getBoundingClientRect();
        var rightOffset = barRect.right - btnRect.right;
        dropdown.style.right = rightOffset + 'px';

        // 画面端はみ出し防止
        var dropRect = dropdown.getBoundingClientRect();
        if (dropRect.right > window.innerWidth) {
            dropdown.style.right = (barRect.right - window.innerWidth + 8) + 'px';
        }
        if (dropRect.left < 0) {
            dropdown.style.right = 'auto';
            dropdown.style.left = '0';
        }

        // 外側クリックで閉じる
        setTimeout(function() {
            document.addEventListener('click', function closeMenu() {
                dropdown.remove();
                document.removeEventListener('click', closeMenu);
            }, { once: true });
        }, 0);
    }

    // --- 固定タグ設定ダイアログ ---

    function openPinnedTagsDialog() {
        // オーバーレイ
        var overlay = document.createElement('div');
        overlay.className = 'pinned-tags-overlay';

        // ダイアログ
        var dialog = document.createElement('div');
        dialog.className = 'pinned-tags-dialog';

        // ヘッダー
        var header = document.createElement('div');
        header.className = 'pinned-tags-dialog-header';
        var title = document.createElement('span');
        title.textContent = i18n.outlinerPinnedTags || 'Pinned Tags';
        var closeBtn = document.createElement('button');
        closeBtn.className = 'pinned-tags-close';
        closeBtn.textContent = '\u00d7';
        closeBtn.addEventListener('click', function() { overlay.remove(); });
        header.appendChild(title);
        header.appendChild(closeBtn);
        dialog.appendChild(header);

        // タグリスト
        var listEl = document.createElement('div');
        listEl.className = 'pinned-tags-list';
        dialog.appendChild(listEl);

        var dragSrcIdx = null;

        function renderTagList() {
            listEl.innerHTML = '';
            for (var i = 0; i < pinnedTags.length; i++) {
                (function(idx) {
                    var row = document.createElement('div');
                    row.className = 'pinned-tag-row';
                    row.draggable = true;
                    row.dataset.idx = idx;

                    // ドラッグハンドル
                    var handle = document.createElement('span');
                    handle.className = 'pinned-tag-drag-handle';
                    handle.textContent = '\u2261'; // ≡ (hamburger)

                    var input = document.createElement('input');
                    input.type = 'text';
                    input.className = 'pinned-tag-input';
                    input.value = pinnedTags[idx];
                    input.addEventListener('change', function() {
                        var val = input.value.trim();
                        if (!val) {
                            pinnedTags.splice(idx, 1);
                            renderTagList();
                        } else {
                            if (val.charAt(0) !== '#') { val = '#' + val; }
                            pinnedTags[idx] = val;
                        }
                        updatePinnedTagBar();
                        syncToHostImmediate();
                    });
                    var delBtn = document.createElement('button');
                    delBtn.className = 'pinned-tag-delete';
                    delBtn.textContent = '\u00d7';
                    delBtn.addEventListener('click', function() {
                        pinnedTags.splice(idx, 1);
                        renderTagList();
                        updatePinnedTagBar();
                        syncToHostImmediate();
                    });

                    // D&D イベント
                    row.addEventListener('dragstart', function(e) {
                        dragSrcIdx = idx;
                        row.classList.add('is-dragging');
                        e.dataTransfer.effectAllowed = 'move';
                    });
                    row.addEventListener('dragend', function() {
                        row.classList.remove('is-dragging');
                        dragSrcIdx = null;
                        // ドロップインジケーターを全クリア
                        var rows = listEl.querySelectorAll('.pinned-tag-row');
                        for (var r = 0; r < rows.length; r++) {
                            rows[r].classList.remove('drag-over-above', 'drag-over-below');
                        }
                    });
                    row.addEventListener('dragover', function(e) {
                        e.preventDefault();
                        e.dataTransfer.dropEffect = 'move';
                        // ドロップ位置インジケーター
                        var rect = row.getBoundingClientRect();
                        var midY = rect.top + rect.height / 2;
                        var rows = listEl.querySelectorAll('.pinned-tag-row');
                        for (var r = 0; r < rows.length; r++) {
                            rows[r].classList.remove('drag-over-above', 'drag-over-below');
                        }
                        if (e.clientY < midY) {
                            row.classList.add('drag-over-above');
                        } else {
                            row.classList.add('drag-over-below');
                        }
                    });
                    row.addEventListener('dragleave', function() {
                        row.classList.remove('drag-over-above', 'drag-over-below');
                    });
                    row.addEventListener('drop', function(e) {
                        e.preventDefault();
                        row.classList.remove('drag-over-above', 'drag-over-below');
                        if (dragSrcIdx === null || dragSrcIdx === idx) return;
                        // 挿入位置を計算
                        var rect = row.getBoundingClientRect();
                        var midY = rect.top + rect.height / 2;
                        var targetIdx = e.clientY < midY ? idx : idx + 1;
                        // 配列を並べ替え
                        var tag = pinnedTags.splice(dragSrcIdx, 1)[0];
                        if (dragSrcIdx < targetIdx) { targetIdx--; }
                        pinnedTags.splice(targetIdx, 0, tag);
                        dragSrcIdx = null;
                        renderTagList();
                        updatePinnedTagBar();
                        syncToHostImmediate();
                    });

                    row.appendChild(handle);
                    row.appendChild(input);
                    row.appendChild(delBtn);
                    listEl.appendChild(row);
                })(i);
            }
        }
        renderTagList();

        // 追加行
        var addRow = document.createElement('div');
        addRow.className = 'pinned-tags-add-row';
        var addInput = document.createElement('input');
        addInput.type = 'text';
        addInput.className = 'pinned-tag-add-input';
        addInput.placeholder = '#tagname';
        var addBtn = document.createElement('button');
        addBtn.className = 'pinned-tag-add-btn';
        addBtn.textContent = 'Add';

        function addTag() {
            var val = addInput.value.trim();
            if (!val) { return; }
            if (val.charAt(0) !== '#') { val = '#' + val; }
            // 重複チェック
            for (var j = 0; j < pinnedTags.length; j++) {
                if (pinnedTags[j] === val) { addInput.value = ''; return; }
            }
            pinnedTags.push(val);
            addInput.value = '';
            renderTagList();
            updatePinnedTagBar();
            syncToHostImmediate();
        }

        addBtn.addEventListener('click', addTag);
        addInput.addEventListener('keydown', function(e) {
            if (e.key === 'Enter') { e.preventDefault(); addTag(); }
        });
        addRow.appendChild(addInput);
        addRow.appendChild(addBtn);
        dialog.appendChild(addRow);

        // オーバーレイクリックで閉じる
        overlay.addEventListener('click', function(e) {
            if (e.target === overlay) { overlay.remove(); }
        });

        overlay.appendChild(dialog);
        document.body.appendChild(overlay);
        addInput.focus();
    }

    function executeSearch() {
        var queryStr = searchInput.value.trim();
        // [M] iteration 29 / TASK-79: mindmap モードは絞り込み (filter) ではなく
        // 「該当テキストを含むノードをハイライト + 最初の一致を画面中央へ」。renderTree はしない。
        if (VIEW_MODE === 'mindmap') {
            if (typeof MindmapInteractions !== 'undefined') {
                if (!queryStr) { MindmapInteractions.clearSearch(); }
                else { MindmapInteractions.search(model, queryStr); }
            }
            return;
        }
        pushNavState();
        if (!queryStr) {
            clearSearch();
            return;
        }
        var query = OutlinerSearch.parseQuery(queryStr);
        currentSearchResult = searchEngine.search(query, currentScope, { focusMode: searchFocusMode });
        expandCollapsedParentsForSearch();
        renderTree();
    }

    /** 検索結果にマッチした子孫を持つ折り畳み親を自動展開（展開しっぱなし） */
    function expandCollapsedParentsForSearch() {
        if (!currentSearchResult) return;
        currentSearchResult.forEach(function(nodeId) {
            var node = model.getNode(nodeId);
            if (!node) return;
            var current = node;
            while (current && current.parentId) {
                var parent = model.getNode(current.parentId);
                if (parent && parent.collapsed) {
                    parent.collapsed = false;
                }
                current = parent;
            }
        });
    }

    function clearSearch() {
        pushNavState();
        searchInput.value = '';
        currentSearchResult = null;
        renderTree();
        updateSearchClearButton();
    }

    function updateSearchModeButton() {
        if (!searchModeToggleBtn) { return; }
        searchModeToggleBtn.innerHTML = searchFocusMode ? ICON_FOCUS_MODE : ICON_TREE_MODE;
        searchModeToggleBtn.title = searchFocusMode
            ? (i18n.outlinerFocusMode || 'Focus mode: matched node + children only')
            : (i18n.outlinerTreeMode || 'Tree mode: show ancestors to root');
    }

    function updateUndoRedoButtons() {
        if (undoBtn) {
            undoBtn.disabled = (undoStack.length === 0);
        }
        if (redoBtn) {
            redoBtn.disabled = (redoStack.length === 0);
        }
    }

    // --- Navigation history ---
    function getCurrentNavState() {
        return {
            searchText: searchInput ? searchInput.value : '',
            searchFocusMode: searchFocusMode,
            scope: currentScope.type === 'subtree'
                ? { type: 'subtree', rootId: currentScope.rootId }
                : { type: 'document' }
        };
    }

    function pushNavState() {
        if (isNavigating) return;
        var entry = getCurrentNavState();
        if (navBackStack.length > 0) {
            var last = navBackStack[navBackStack.length - 1];
            if (last.searchText === entry.searchText &&
                last.searchFocusMode === entry.searchFocusMode &&
                last.scope.type === entry.scope.type &&
                last.scope.rootId === entry.scope.rootId) {
                return;
            }
        }
        navBackStack.push(entry);
        if (navBackStack.length > MAX_NAV_HISTORY) {
            navBackStack.shift();
        }
        navForwardStack.length = 0;
        updateNavButtons();
    }

    function navigateBack() {
        if (navBackStack.length === 0) return;
        navForwardStack.push(getCurrentNavState());
        var entry = navBackStack.pop();
        isNavigating = true;
        restoreNavState(entry);
        isNavigating = false;
        updateNavButtons();
    }

    function navigateForward() {
        if (navForwardStack.length === 0) return;
        navBackStack.push(getCurrentNavState());
        var entry = navForwardStack.pop();
        isNavigating = true;
        restoreNavState(entry);
        isNavigating = false;
        updateNavButtons();
    }

    function restoreNavState(entry) {
        // 1. スコープ復元
        if (entry.scope.type === 'subtree' && entry.scope.rootId) {
            if (model.getNode(entry.scope.rootId)) {
                currentScope = { type: 'subtree', rootId: entry.scope.rootId };
            } else {
                currentScope = { type: 'document' };
            }
        } else {
            currentScope = { type: 'document' };
        }
        updateBreadcrumb();
        // 2. 検索モード復元
        searchFocusMode = entry.searchFocusMode;
        updateSearchModeButton();
        // 3. 検索テキスト復元
        if (searchInput) {
            searchInput.value = entry.searchText;
        }
        // 4. 検索実行 or クリア
        if (entry.searchText.trim()) {
            var query = OutlinerSearch.parseQuery(entry.searchText);
            currentSearchResult = searchEngine.search(query, currentScope, { focusMode: searchFocusMode });
            expandCollapsedParentsForSearch();
        } else {
            currentSearchResult = null;
        }
        // 5. ツリー再描画
        renderTree();
        updatePinnedTagBar();
        updateSearchClearButton();
    }

    function updateNavButtons() {
        if (navBackBtn) { navBackBtn.disabled = (navBackStack.length === 0); }
        if (navForwardBtn) { navForwardBtn.disabled = (navForwardStack.length === 0); }
    }

    var defaultSearchPlaceholder = '';
    function updateScopeSearchIndicator() {
        if (!searchInput) { return; }
        if (currentScope.type === 'subtree') {
            searchInput.placeholder = i18n.outlinerSearchInScope || 'Search in scope';
        } else {
            searchInput.placeholder = defaultSearchPlaceholder;
        }
    }

    function setScope(scope) {
        pushNavState();
        var previousRootId = (currentScope.type === 'subtree') ? currentScope.rootId : null;
        currentScope = scope;
        updateBreadcrumb();
        updateScopeSearchIndicator();
        // 20261018-1512 D6: mindmap は scope を変えたら新しい中心（scope ノード / title）を画面中央へ
        if (VIEW_MODE === 'mindmap' && typeof MindmapInteractions !== 'undefined' && MindmapInteractions.requestOpenCenter) {
            MindmapInteractions.requestOpenCenter();
        }
        if (searchInput.value.trim()) { executeSearch(); }
        renderTree();
        // scope out時は直前のscopeノードにカーソルを移動
        if (previousRootId && previousRootId !== scope.rootId) {
            var targetEl = treeEl.querySelector('.outliner-node[data-id="' + previousRootId + '"]');
            if (targetEl) {
                focusNodeElAtStart(targetEl);
                targetEl.scrollIntoView({ block: 'nearest' });
                return;
            }
        }
        // scope-in時: スコープヘッダーの末尾にカーソル
        if (currentScope.type === 'subtree' && currentScope.rootId) {
            focusNode(currentScope.rootId);
        } else {
            focusFirstVisibleNode();
        }
    }

    function jumpToAndHighlightNode(nodeId) {
        var node = model.getNode(nodeId);
        if (!node) return;

        // scope をリセット
        if (currentScope.type === 'subtree') {
            currentScope = { type: 'document' };
            updateBreadcrumb();
        }

        // 親ノードを展開
        var parent = model.getParent(nodeId);
        while (parent) {
            if (parent.collapsed) {
                parent.collapsed = false;
            }
            parent = model.getParent(parent.id);
        }

        renderTree();

        var el = treeEl.querySelector('.outliner-node[data-id="' + nodeId + '"]');
        // ガントチャートの欄（spec 20261210-1832）: その行のバーも横に見える所へ（縦は表のスクロールに欄がそろう）
        if (el && typeof OutlinerGantt !== 'undefined' && OutlinerGantt.isActive()) { OutlinerGantt.revealRow(nodeId, { horizontalOnly: true }); }
        if (el) {
            el.scrollIntoView({ behavior: 'smooth', block: 'center' });
            el.classList.add('outliner-search-jump-highlight');
            setTimeout(function() {
                el.classList.remove('outliner-search-jump-highlight');
            }, 2000);
            // focus without re-scrolling (preserve scrollIntoView center position,
            // important for image-heavy nodes where focus target ≠ visual center)
            var textEl = el.querySelector('.outliner-text');
            if (textEl) {
                setFocusedNode(nodeId);
                try { textEl.focus({ preventScroll: true }); }
                catch (e) { textEl.focus(); }
                setCursorToEnd(textEl);
            }
        } else {
            focusNode(nodeId);
        }
    }

    function updateBreadcrumb() {
        if (!breadcrumbEl) { return; }
        breadcrumbEl.innerHTML = '';
        if (currentScope.type === 'document') {
            breadcrumbEl.classList.remove('is-visible');
            return;
        }
        breadcrumbEl.classList.add('is-visible');

        // 祖先チェーンを構築 (rootから現在のスコープノードまで)
        var ancestors = [];
        var cur = model.getNode(currentScope.rootId);
        while (cur) {
            ancestors.unshift(cur);
            cur = cur.parentId ? model.getNode(cur.parentId) : null;
        }

        // TOP ボタン（先頭）
        var topBtn = document.createElement('span');
        topBtn.className = 'outliner-breadcrumb-top';
        topBtn.textContent = i18n.outlinerTop || 'TOP';
        topBtn.addEventListener('click', function() {
            setScope({ type: 'document' });
        });
        breadcrumbEl.appendChild(topBtn);

        // パンくずアイテムを生成
        for (var i = 0; i < ancestors.length; i++) {
            var sep = document.createElement('span');
            sep.className = 'outliner-breadcrumb-separator';
            sep.textContent = '›';
            breadcrumbEl.appendChild(sep);
            var item = document.createElement('span');
            item.className = 'outliner-breadcrumb-item';
            var nodeText = ancestors[i].text || '';
            // インラインマーカーを除去して表示
            item.textContent = nodeText.replace(/[*_~`]+/g, '').slice(0, 30) || '(empty)';
            item.title = nodeText;
            item.dataset.nodeId = ancestors[i].id;
            item.addEventListener('click', (function(nid) {
                return function() {
                    setScope({ type: 'subtree', rootId: nid });
                };
            })(ancestors[i].id));
            breadcrumbEl.appendChild(item);
        }
    }

    // --- コンテキストメニュー ---

    function setupContextMenu() {
        document.addEventListener('contextmenu', function(e) {
            // Skip if right-click is inside side panel editor (editor.js handles it)
            if (e.target.closest && e.target.closest('.side-panel-editor-root')) {
                return;
            }
            var nodeEl = e.target.closest('.outliner-node');
            if (!nodeEl) {
                hideContextMenu();
                return;
            }
            // Detect right-click on a #tag / @tag span (.outliner-tag).
            // The tag literal text becomes a candidate for the pinned-tag menu item.
            var tagEl = e.target.closest && e.target.closest('.outliner-tag');
            var clickedTag = tagEl ? (tagEl.textContent || '').trim() : null;
            // sprint 20260724-160000: 文字色メニュー用に、右クリック時の選択（.outliner-text 内）を保存。
            // ★ 再オープン②(TASK-13): Range clone は onPick の focus() 再レンダーで detached になり
            //   選択が collapse → 全体着色に化ける。DOM 再構築に強い **source-offset の数値**で捕捉する。
            //   選択があればその source 範囲 {start,end}、無ければ null（＝node 全体対象）。
            _contextTextEl = nodeEl.querySelector('.outliner-text');
            _contextColorOffsets = null;
            var csel = window.getSelection();
            var hasSel = !!(csel && !csel.isCollapsed && _contextTextEl &&
                _contextTextEl.contains(csel.anchorNode) && _contextTextEl.contains(csel.focusNode));
            if (hasSel) {
                try {
                    var cnode = model.getNode(nodeEl.dataset.id);
                    var srcText = cnode ? (cnode.text || '') : '';
                    var rng = csel.getRangeAt(0);
                    var preRange = rng.cloneRange();
                    preRange.selectNodeContents(_contextTextEl);
                    preRange.setEnd(rng.startContainer, rng.startOffset);
                    var startDom = preRange.toString().length;
                    var endDom = startDom + rng.toString().length;
                    // ★ TASK-16 fix: edit mode（focus 済み）は renderEditingText で textContent===source
                    //   （marker が literal 表示）なので DOM offset は既に source offset。renderedOffsetToSource に
                    //   通すと marker 長だけ前方シフトする（**hi** world で "world" 選択→"d" だけ着色）。
                    //   edit mode は raw offset を使う。display mode（未 focus・renderInlineText で marker 圧縮）
                    //   のみ rendered→source 変換する。
                    var isEditMode = (document.activeElement === _contextTextEl);
                    var startSrc, endSrc;
                    if (isEditMode) {
                        startSrc = startDom; endSrc = endDom;
                    } else {
                        startSrc = renderedOffsetToSource(srcText, startDom);
                        endSrc = renderedOffsetToSource(srcText, endDom);
                    }
                    if (endSrc > startSrc) { _contextColorOffsets = { start: startSrc, end: endSrc }; }
                } catch (err) { _contextColorOffsets = null; }
            }
            e.preventDefault();
            showContextMenu(nodeEl.dataset.id, e.clientX, e.clientY, clickedTag);
        });

        document.addEventListener('click', function(e) {
            if (contextMenuEl && !contextMenuEl.contains(e.target)) {
                hideContextMenu();
            }
        });

        // FR-OIP-02 (sprint 20260812-110538): 画像選択の解除契機を追加 — 画像以外の
        // クリックで選択解除(従来は別画像 click / text focus / 削除後のみで選択が残存)
        document.addEventListener('click', function(e) {
            if (!selectedImageInfo) { return; }
            var t = e.target;
            if (t && t.closest && (t.closest('.outliner-image-thumb')
                || t.closest('.mindmap-node-images'))) { return; } // 画像自身は選択処理に委ねる
            if (typeof OutlinerCell !== 'undefined' && OutlinerCell.clearImageSelection) {
                OutlinerCell.clearImageSelection(_outlinerImageHost());
            }
        });
    }

    // llms.txt 風 subtree コピー用に model から軽量 tree を組み立てる
    // FR-OCM-03 (sprint 20260818-183407): node の Duplicate。意味論 = 「選択 node（複数可・
    // 無選択なら右クリック対象）を cmd+c → cmd+v」と同一 — 既存収集（getSelectedNodesData /
    // getSubtreeNodesData）+ 既存 paste 経路（pasteNodesFromText の same-note copy 契約 =
    // page md / file / images の複製）に合流し、新規複製ロジックは書かない。
    // 資産複製は host の OutlinerClipboardStore 前提（store miss = silent no-op）のため
    // Duplicate 専用キーで Store へ一時保存し、直後に既存の内部コピー（internalClipboard）を
    // 再保存して復元する（webview の internalClipboard / OS clipboard は一切触らない —
    // cmd+c → Duplicate → cmd+v で事前コピーが貼れる契約は TC-OCM-08 が番人）。
    function duplicateSelectedNodes(nodeId) {
        var targetIds;
        if (selectedNodeIds.size > 0) {
            targetIds = model.getFlattenedIds(true).filter(function(id) {
                return selectedNodeIds.has(id);
            });
        } else {
            targetIds = [nodeId];
        }
        if (targetIds.length === 0) { return; }
        var nodesData = (selectedNodeIds.size > 0) ? getSelectedNodesData() : getSubtreeNodesData(nodeId);
        if (!nodesData || nodesData.length === 0) { return; }
        var lastId = targetIds[targetIds.length - 1];
        var lastNode = model.getNode(lastId);
        if (!lastNode) { return; }
        // Store キー（内部 paste では行パース非使用 — キー + fallback 用途のみ。FR-SE-03 潰し準拠）
        var dupKey = nodesData.map(function(n) {
            return new Array((n.level || 0) + 1).join('\t') + String(n.text || '').replace(/\n/g, ' ');
        }).join('\n');
        var prevClip = internalClipboard; // 参照のみ（非破壊）
        try { saveSnapshot(null, 'action'); } catch (e) { /* noop */ }
        if (host.saveOutlinerClipboard) {
            host.saveOutlinerClipboard(dupKey, false, nodesData);
        }
        pasteNodesFromText(dupKey, lastNode.parentId, lastId, nodesData, /*isCut*/false, /*clipSourceKey*/null, false);
        // Store 復元（同一 webview の事前 cmd+c/x を温存。cross-outliner の pending Store は
        // internalClipboard が無く復元不能 — 既知の縮退: 以後の cross paste はリストのみ貼付に落ちる）
        if (prevClip && prevClip.plainText && host.saveOutlinerClipboard) {
            host.saveOutlinerClipboard(prevClip.plainText, !!prevClip.isCut, prevClip.nodes || []);
        }
        scheduleSyncToHost();
        renderTree();
    }

    // FR-OCM-02 (sprint 20260818-183407 / ADRL-0077): 選択集合の forest 化。
    // 収集 = Export bundle 裁定踏襲（選択集合優先・document order・Set 重複排除）+
    // 祖先包含重複排除（既採用 root の子孫は独立 root にしない — flat Set では子孫 subtree が
    // 祖先の中と独立 root の 2 回出力される）。選択なしは右クリック node 単体（従来互換・要素 1）。
    function buildLlmsTxtForest(nodeId) {
        var rootIds;
        if (selectedNodeIds.size > 0) {
            var sorted = model.getFlattenedIds(true).filter(function(id) {
                return selectedNodeIds.has(id);
            });
            var accepted = [];
            var acceptedSet = {};
            sorted.forEach(function(id) {
                var cur = model.getNode(id);
                var p = cur ? cur.parentId : null;
                var contained = false;
                while (p) {
                    if (acceptedSet[p]) { contained = true; break; }
                    var pn = model.getNode(p);
                    p = pn ? pn.parentId : null;
                }
                if (!contained) { accepted.push(id); acceptedSet[id] = true; }
            });
            rootIds = accepted;
        } else {
            rootIds = [nodeId];
        }
        var forest = [];
        rootIds.forEach(function(id) {
            var t = buildLlmsTxtTree(id);
            if (t) { forest.push(t); }
        });
        return forest;
    }

    /** FR-EXF-01/02: Export folder の payload（DOM-ExportPayload）。
     *  buildLlmsTxtTree（下）と同じ n.children 直接再帰（= collapsed 配下も含む）に、
     *  Export folder が要る images / subtext を足した形。既存 buildLlmsTxtTree は llms.txt 用途で
     *  消費側があるため改変せず、別関数として置く（design §C1-b）。
     *  rootNodeId=null は outline 全体（root 群の配列）を返す。 */
    /**
     * node **自身**が持つ添付集合を返す（FR-NDA-01 / ADRL-0107）。
     *
     * - md page 添付（isPage + pageId）/ file 添付（filePath）/ 直付き画像（images）を
     *   **併持していれば全部**入れる
     * - **子孫は含まない**（ユーザー裁定 2026-09-01）
     * - 🔴 各 kind の有無は**独立に**判定する。`!hasMd && !hasFile` のような
     *   「他属性の不在」を条件に混ぜない（generator_failures 2026-08-29 の無音欠落クラス）
     * - パスは note 相対（絶対パスを webview から渡さない = ADRL-0071 と整合）
     */
    function collectNodeAssets(node) {
        var out = [];
        if (!node) { return out; }
        if (node.isPage && node.pageId) { out.push({ kind: 'page', pageId: node.pageId }); }
        // spec 20261208-1235-canvas-as-attachment D5 / D8: ノードのキャンバス（page → canvas → file の順 — host の attachOutNodeAssetsToMd と同じ）
        var assetCanvasId = !(node.isPage && node.pageId) ? OutlinerModel.canvasIdOf(node) : null;
        if (assetCanvasId) { out.push({ kind: 'canvas', canvasId: assetCanvasId }); }
        if (node.filePath) { out.push({ kind: 'file', filePath: node.filePath }); }
        // 2026-09-04（ユーザー裁定 R22）: **直付き画像は D&D の転送対象外**（node に残す）。
        // 旧 FR-NDA-01/03 は画像も運び、tree 側は files/ へ複製していた（§2-5）— note 内の「移動」で
        // 実体が 2 つになる唯一の経路だったため、仕様として画像を外した。
        return out;
    }

    // 受け手（note ツリー）が使えるよう公開する（4 層配線の webview 側）
    window.__outlinerCollectNodeAssets = collectNodeAssets;

    /**
     * バレット / page アイコン / file アイコンの dragstart が積む添付 payload（`application/x-fractal-out-node-assets`）。
     *
     * 2026-09-04（ユーザー実機 rc.4 / rc.6）: **複数選択中に選択内の node を drag したら選択集合全体**の添付を運ぶ
     *（旧: drag した 1 node の添付だけ → note tree に 1 件しか移らなかった）。各 node の添付は node 自身のみ
     *（子孫は含めない = ADRL-0107）。順序 = 表示順。payload は後方互換: `nodeId` / `assets` = drag した node、
     * `items` = 選択集合。添付が 1 つも無ければ null（MIME を積まない）。
     * 🔴 3 つの送り手で**同じ関数**を使う（バレットだけに実装して icon drag で 1 件しか移らなかった rc.5 の再発防止）。
     */
    function buildNodeAssetsPayload(node) {
        if (!node) { return null; }
        var assets = collectNodeAssets(node);
        var multiItems = null;
        if (selectedNodeIds.size > 1 && selectedNodeIds.has(node.id)) {
            multiItems = [];
            var flatSel = model.getFlattenedIds(true);
            for (var si = 0; si < flatSel.length; si++) {
                if (!selectedNodeIds.has(flatSel[si])) { continue; }
                var selAssets = collectNodeAssets(model.getNode(flatSel[si]));
                if (selAssets.length > 0) { multiItems.push({ nodeId: flatSel[si], assets: selAssets }); }
            }
        }
        if (assets.length === 0 && !(multiItems && multiItems.length > 0)) { return null; }
        var payload = { v: 1, outFileKey: currentOutFileKey, nodeId: node.id, assets: assets };
        if (multiItems && multiItems.length > 0) { payload.items = multiItems; }
        return payload;
    }

    /**
     * FR-MMD-01（2026-09-05 / 裁定 R36）: **node 1 個を掴んで note ツリーへ運ぶ D&D の payload 集合**を作る。
     *
     * バレット drag（outliner）と mindmap の node box drag が **この 1 関数**を共有する。
     * 送り手を 2 実装に分けると「複数選択なのに 1 件しか移らない」面差が再発する
     *（rc.5 = icon drag / rc.16 = 受け手条件 の 2 回やった。3 度目を構造的に防ぐ）。
     *
     * - `application/x-fractal-out-node-subtree`: subtree 移動用。複数選択中に選択内の node を掴んだら
     *   `nodeIds` に選択集合の **root**（祖先包含の重複排除・表示順 = `selectionExportRoots()`）を載せる。
     * - `application/x-fractal-out-node-assets`: node 自身の添付（md page / file）。無ければ積まない。
     *
     * notes モード以外は空配列（payload の `outFileKey` が cross 解決の前提）。
     *
     * @returns {Array<{mime:string, data:string}>}
     */
    function buildNodeDragPayloads(node) {
        var out = [];
        if (!node || !isNotesMode()) { return out; }
        try {
            out.push({ mime: 'application/x-fractal-out-node-subtree', data: JSON.stringify(buildNodeSubtreePayload(node)) });
        } catch (err) { /* ignore */ }
        try {
            var assetsPayload = buildNodeAssetsPayload(node);
            if (assetsPayload) {
                out.push({ mime: 'application/x-fractal-out-node-assets', data: JSON.stringify(assetsPayload) });
            }
        } catch (err2) { /* ignore */ }
        return out;
    }

    // 受け手ではなく **もう 1 つの送り手**（mindmap-render.js）が使うため公開する
    window.__outlinerBuildNodeDragPayloads = buildNodeDragPayloads;

    // 裁定 R36 / FR-MMD-01: mindmap の node box を「外へ運ぶ」drag 用に draggable にするかの判定材料。
    // mindmap の複数選択は outliner と同じ selectedNodeIds を共有しているので、判定はここに置く。
    function isNodeMultiSelected(nodeId) {
        return !!(nodeId && selectedNodeIds.size > 1 && selectedNodeIds.has(nodeId));
    }
    window.__outlinerIsNodeMultiSelected = isNodeMultiSelected;

    /**
     * subtree 移動用 payload（`application/x-fractal-out-node-subtree`）。複数選択中に選択内の node を掴んだら
     * `nodeIds` に選択の根（`selectionExportRoots()`）を載せる。bullet / mindmap の node box / icon drag が共有する。
     */
    function buildNodeSubtreePayload(node) {
        var subtreeObj = { outFileKey: currentOutFileKey, nodeId: node.id };
        if (selectedNodeIds.size > 1 && selectedNodeIds.has(node.id)) {
            var subtreeRoots = selectionExportRoots();
            if (subtreeRoots.length > 1) { subtreeObj.nodeIds = subtreeRoots; }
        }
        return subtreeObj;
    }

    /**
     * icon drag（page / file）用: 複数選択中なら添付 payload も併載する（単一は従来の page/file MIME のみ）。
     * W8: 選択の根（`nodeIds`）を載せた subtree payload も併載する。ツリーの `.out` 行・linkedfd 行 / linkedfd view は
     * subtree の `nodeIds` を最優先で読むので、bullet を掴んだときと同じ集合（選択の根 + 子孫）が動く
     *（旧: icon だと添付のある node だけが動き、bullet と動く集合が違った）。根が 1 つなら従来どおり載せない。
     * outliner の page / file アイコンと mindmap の icon が**同じ関数**を使う（送り手の面差を作らない）。
     */
    function setMultiSelectAssetsPayload(e, node) {
        if (!node || !(selectedNodeIds.size > 1 && selectedNodeIds.has(node.id))) { return; }
        try {
            var payload = buildNodeAssetsPayload(node);
            if (payload) { e.dataTransfer.setData('application/x-fractal-out-node-assets', JSON.stringify(payload)); }
        } catch (err) { /* ignore */ }
        try {
            var sub = buildNodeSubtreePayload(node);
            if (sub.nodeIds) { e.dataTransfer.setData('application/x-fractal-out-node-subtree', JSON.stringify(sub)); }
        } catch (err2) { /* ignore */ }
    }
    // もう 1 つの送り手（mindmap-render.js の page / file icon）が使うため公開する
    window.__outlinerSetMultiSelectAssetsPayload = setMultiSelectAssetsPayload;

    /**
     * spec 20261208-1235-canvas-as-attachment D8: キャンバスのアイコンの drag は 1 つでも添付 payload（kind 'canvas'）を積む（ツリーの行・余白・
     * フォルダの中への登録は添付の道 — notesRegisterNodeAssets。.out 行・md 行・md editor は x-fractal-out-node-canvas を読む）。
     * 複数選択中は setMultiSelectAssetsPayload（選択集合全体 + 選択の根）。outliner と mindmap のアイコンが同じ関数を使う
     */
    function setIconAssetsPayload(e, node) {
        if (!node) { return; }
        if (selectedNodeIds.size > 1 && selectedNodeIds.has(node.id)) { setMultiSelectAssetsPayload(e, node); return; }
        try {
            var ap = buildNodeAssetsPayload(node);
            if (ap) { e.dataTransfer.setData('application/x-fractal-out-node-assets', JSON.stringify(ap)); }
        } catch (err) { /* ignore */ }
    }
    window.__outlinerSetIconAssetsPayload = setIconAssetsPayload;

    function buildExportTree(rootNodeId) {
        function build(id) {
            var n = model.getNode(id);
            if (!n) { return null; }
            var children = [];
            if (n.children) {
                for (var i = 0; i < n.children.length; i++) {
                    var c = build(n.children[i]);
                    if (c) { children.push(c); }
                }
            }
            return {
                id: n.id,
                text: n.text || '',
                subtext: n.subtext || '',
                pageId: (n.isPage && n.pageId) ? n.pageId : null,
                filePath: n.filePath || null,
                images: (n.images || []).slice(),
                children: children
            };
        }
        if (!rootNodeId) {
            var roots = [];
            for (var r = 0; r < model.rootIds.length; r++) {
                var built = build(model.rootIds[r]);
                if (built) { roots.push(built); }
            }
            return roots;
        }
        return build(rootNodeId);
    }

    /**
     * FR-SND-03 (§6-2 段 1): 選択集合から **最上位の node のみ**を抽出する（祖先包含の重複排除）。
     *
     * 判定は既存パターン（`Tab` / `Shift+Tab` の選択ルート抽出）と同一:
     * `!n.parentId || !selectedNodeIds.has(n.parentId)`。祖先と子孫を同時に選んだ場合、
     * 子孫は祖先の subtree に含まれるので root から除く（= ADRL-0077 の重複排除規約）。
     *
     * 🔴 `expandSelectionWithDescendants()` は **逆方向**（子孫を足す）なので使わない。
     *
     * 順序は `model.getFlattenedIds(true)`（可視順）に従う — 新規の順序計算を書かない。
     *
     * @returns 最上位 node の id 配列（描画順）
     */
    function selectionExportRoots() {
        var flat = model.getFlattenedIds(true);
        var sorted = flat.filter(function(id) { return selectedNodeIds.has(id); });
        var roots = [];
        for (var i = 0; i < sorted.length; i++) {
            var n = model.getNode(sorted[i]);
            if (!n) { continue; }
            if (!n.parentId || !selectedNodeIds.has(n.parentId)) { roots.push(sorted[i]); }
        }
        return roots;
    }

    /**
     * FR-OMV-01（sprint 20260906-024639 / 裁定 D）: outliner **内部**の D&D で動かす node id 群。
     *
     * 掴んだ node が複数選択に含まれていれば `selectionExportRoots()`（可視順 + 最上位のみ）を返す。
     * **新しい順序計算・新しい root 抽出を書かない** — 「linkedfd に送る」（FR-SND-03/04）と同じ関数を使う
     * （親と子孫が同時に選択されていても最上位だけが動き、子孫は subtree として随伴する）。
     * 選択外の node を掴んだ場合は従来どおり 1 件（契約不変 = TC-OMV-11）。
     */
    function internalMoveIds(draggedId) {
        if (!draggedId) { return []; }
        if (!(selectedNodeIds.size > 1 && selectedNodeIds.has(draggedId))) { return [draggedId]; }
        var roots = selectionExportRoots();
        return roots.length ? roots : [draggedId];
    }

    /**
     * FR-OMV-02.3: drop 先が **移動対象のいずれか自身 / その子孫**なら drop 全体を拒否する。
     * 1 件でも不正なら全体拒否（部分適用の中間状態を作らない = NFR-OMV-01）。
     */
    function internalMoveRejected(targetId, ids) {
        for (var i = 0; i < ids.length; i++) {
            if (targetId === ids[i] || model.isDescendant(targetId, ids[i])) { return true; }
        }
        return false;
    }

    /**
     * FR-OMV-02 / NFR-OMV-02（reviewer iteration 1 FINDING-DC-1）: `ids` が **既に `rootIds` の末尾に
     * 同じ順で並んでいる**か。true なら root 末尾 drop は結果が変わらない（no-op）ので何もしない。
     * 新しい状態を持たず、配列比較だけで判定する。
     */
    function isAlreadyRootTail(ids) {
        if (!ids || !ids.length) { return true; }
        var roots = model.rootIds;
        if (ids.length > roots.length) { return false; }
        var offset = roots.length - ids.length;
        for (var i = 0; i < ids.length; i++) {
            if (roots[offset + i] !== ids[i]) { return false; }
        }
        return true;
    }

    /**
     * FR-SND-03 (§6-2 段 2): 選択集合を `ExportNode[]` に変換する。
     *
     * 抽出した root **ごとに** `buildExportTree(rootId)` を呼んで配列化する
     * （`buildExportTree(null)` は全 root を返すので選択を無視してしまう）。
     * host 側の契約（`folder-export.ts` の `ExportNode[]`）は**変更なし**。
     */
    function buildExportTreeForSelection() {
        var roots = selectionExportRoots();
        var out = [];
        for (var i = 0; i < roots.length; i++) {
            var built = buildExportTree(roots[i]);
            if (built) { out.push(built); }
        }
        return out;
    }

    function buildLlmsTxtTree(rootNodeId) {
        function build(id) {
            var n = model.getNode(id);
            if (!n) { return null; }
            var children = [];
            if (n.children) {
                for (var i = 0; i < n.children.length; i++) {
                    var c = build(n.children[i]);
                    if (c) { children.push(c); }
                }
            }
            return {
                id: n.id,
                text: n.text || '',
                pageId: (n.isPage && n.pageId) ? n.pageId : null,
                filePath: n.filePath || null,
                children: children
            };
        }
        return build(rootNodeId);
    }

    function showContextMenu(nodeId, x, y, clickedTag) {
        hideContextMenu();
        var node = model.getNode(nodeId);
        if (!node) { return; }

        contextMenuEl = document.createElement('div');
        contextMenuEl.className = 'outliner-context-menu';
        contextMenuEl.style.left = x + 'px';
        contextMenuEl.style.top = y + 'px';

        // --- 固定タグ追加 (右クリック対象が #tag / @tag span だった場合のみ) ---
        if (clickedTag && /^[#@]\S/.test(clickedTag)) {
            var alreadyPinned = pinnedTags.indexOf(clickedTag) !== -1;
            var label = (i18n.outlinerAddToPinnedTags || 'Add to Pinned Tags') + ' (' + clickedTag + ')';
            addMenuItem(contextMenuEl, label, function() {
                if (alreadyPinned) { hideContextMenu(); return; }
                pinnedTags.push(clickedTag);
                updatePinnedTagBar();
                syncToHostImmediate();
                hideContextMenu();
            }, null, alreadyPinned);
            addMenuSeparator(contextMenuEl);
        }

        // --- sprint 20260724-160000: 文字色（node text があれば常に表示） ---
        // 再オープン②(TASK-13): 部分選択は source-offset {start,end} で適用（focus 再レンダーに強い）、
        // 選択なしは node text 全体。offset があれば wholeText 昇格しない（部分着色を保証）。
        if (_contextTextEl && node.text && typeof window.showInlineColorPicker === 'function') {
            var colorTextEl = _contextTextEl;
            var colorOffsets = _contextColorOffsets;   // 数値 offset（DOM 再構築で失われない）
            addMenuItem(contextMenuEl, i18n.textColor || 'Text Color', function(ev) {
                var px = ev && ev.clientX ? ev.clientX : x;
                var py = ev && ev.clientY ? ev.clientY : y;
                window.showInlineColorPicker({
                    x: px, y: py,
                    noneLabel: i18n.textColorNone || 'None',
                    onPick: function(hex) {
                        // 数値 offset を直接渡す（focus/選択復元に依存しない）。
                        applyTextColor(nodeId, colorTextEl, hex, colorOffsets);
                    }
                });
                hideContextMenu();
            });
            addMenuSeparator(contextMenuEl);
        }

        // --- 複数選択時のパスコピー（FR-OCM-01・sprint 20260818-183407） ---
        // Copy Md Path（旧 Copy Page Path の改名・挙動不変）/ Copy File Path（複数対応）/
        // Copy Path（page→page md パス・file→file パスの統合）。
        // 表示条件は requirement FR-OCM-01 の全列挙が正: 条件を満たさない項目は非表示
        // （既存 Copy Page Path の「無ければ非表示」流儀。FR-MDM-03 のディムとは意図的非対称）。
        if (selectedNodeIds.size > 0) {
            var selectedPageIds = [];
            var selectedFileNodeIds = [];
            var selectedPathEntries = []; // document order の {kind:'page',pageId}|{kind:'file',nodeId}
            var sortedSelectedIds = model.getFlattenedIds(true).filter(function(id) {
                return selectedNodeIds.has(id);
            });
            sortedSelectedIds.forEach(function(id) {
                var n = model.getNode(id);
                if (n && n.isPage && n.pageId) {
                    selectedPageIds.push(n.pageId);
                    selectedPathEntries.push({ kind: 'page', pageId: n.pageId });
                } else if (n && OutlinerModel.canvasIdOf(n)) {
                    // spec 20261208-1235-canvas-as-attachment（レビュー F7）: キャンバスのノードも Copy Path に（host がノードの欄から解く）
                    selectedPathEntries.push({ kind: 'canvas', nodeId: id });
                } else if (n && n.filePath) {
                    selectedFileNodeIds.push(id);
                    selectedPathEntries.push({ kind: 'file', nodeId: id });
                }
            });
            var addedCopyGroup = false;
            if (selectedPageIds.length > 0) {
                addMenuItem(contextMenuEl, i18n.outlinerCopyPagePath || 'Copy Md Path', function() {
                    host.copyPagePaths(selectedPageIds);
                    hideContextMenu();
                }, modLabel + '+Shift+C');
                addedCopyGroup = true;
            }
            if (selectedFileNodeIds.length > 0) {
                addMenuItem(contextMenuEl, i18n.outlinerCopyFilePath || 'Copy File Path', function() {
                    host.copyAttachedFilePaths(selectedFileNodeIds);
                    hideContextMenu();
                });
                addedCopyGroup = true;
            }
            if (selectedPathEntries.length > 0 && host.copyNodePaths) {
                addMenuItem(contextMenuEl, i18n.outlinerCopyPath || 'Copy Path', function() {
                    host.copyNodePaths(selectedPathEntries);
                    hideContextMenu();
                });
                addedCopyGroup = true;
            }
            if (addedCopyGroup) {
                addMenuSeparator(contextMenuEl);
            }
        }

        // --- ページ操作 ---
        if (node.isPage) {
            addMenuItem(contextMenuEl, i18n.outlinerOpenPage || 'Open Page', function() {
                openPage(nodeId);
                hideContextMenu();
            }, modLabel + '+Enter');
            // FR-ONT-01 (sprint 20260906-024639): page md を**新規タブ**で開く。
            // Notes = webview 内タブ / Single = VS Code タブ（分岐は host 側 = ADRL-0008。webview に面判定を持たせない）。
            // shortcut ラベルで新しい修飾（ADRL-0112）を発見可能にする。
            addMenuItem(contextMenuEl, i18n.outlinerOpenPageInNewTab || 'Open page in new tab', function() {
                if (node.pageId && host.openPageInTab) { host.openPageInTab(nodeId, node.pageId); }
                hideContextMenu();
            }, modLabel + '+Shift+Click');
            // FR-FR-02: md ページ実体を Finder (OS ファイラ) で選択状態表示
            addMenuItem(contextMenuEl, i18n.outlinerRevealInFinder || 'Reveal in Finder', function() {
                if (host.revealPageInOS) { host.revealPageInOS(nodeId); }
                hideContextMenu();
            });
            if (selectedNodeIds.size === 0) {
                addMenuItem(contextMenuEl, i18n.outlinerCopyPagePath || 'Copy Md Path', function() {
                    host.copyPagePaths([node.pageId]);
                    hideContextMenu();
                }, modLabel + '+Shift+C');
                // FR-OCM-01: 単一 node でも Copy Path（page → page md パス）
                if (host.copyNodePaths) {
                    addMenuItem(contextMenuEl, i18n.outlinerCopyPath || 'Copy Path', function() {
                        host.copyNodePaths([{ kind: 'page', pageId: node.pageId }]);
                        hideContextMenu();
                    });
                }
            }
            markDangerMenuItem(addMenuItem(contextMenuEl, i18n.outlinerDeletePage || 'Delete Page', function() {
                removePage(nodeId);
                hideContextMenu();
            }));
        } else if (OutlinerModel.canvasIdOf(node)) {
            // spec 20261208-1235-canvas-as-attachment D6 / D7: キャンバスのノード（ページにはしない — 1 つのノードにはどちらか 1 つ）
            addMenuItem(contextMenuEl, i18n.outlinerOpenCanvas || 'Open Canvas', function() {
                openNodeCanvas(nodeId, false);
                hideContextMenu();
            });
            // 2026-12-13 の改め: shortcut ラベルは 📄・📎 の「新しいタブで開く」と同じ Cmd(Ctrl)+Shift+Click（ADRL-0112 D3 — 新しい修飾を見せる）。
            // ノードを選んで Cmd(Ctrl)+/ も新しいタブ（キーの一覧 — shortcut-list.js）
            addMenuItem(contextMenuEl, i18n.outlinerOpenCanvasInNewTab || 'Open canvas in new tab', function() {
                openNodeCanvas(nodeId, true);
                hideContextMenu();
            }, modLabel + '+Shift+Click');
            // レビュー F7: ページのノードと同じく Reveal in Finder・Copy Path（host がノードの欄 canvasId と .out の場所から解く —
            // Reveal は page と同じ revealPageInOS の口）
            addMenuItem(contextMenuEl, i18n.outlinerRevealInFinder || 'Reveal in Finder', function() {
                if (host.revealPageInOS) { host.revealPageInOS(nodeId); }
                hideContextMenu();
            });
            if (selectedNodeIds.size === 0 && host.copyNodePaths) {
                addMenuItem(contextMenuEl, i18n.outlinerCopyPath || 'Copy Path', function() {
                    host.copyNodePaths([{ kind: 'canvas', nodeId: nodeId }]);
                    hideContextMenu();
                });
            }
            markDangerMenuItem(addMenuItem(contextMenuEl, i18n.outlinerRemoveCanvas || 'Remove Canvas', function() {
                removeCanvas(nodeId);
                hideContextMenu();
            }));
        } else {
            addMenuItem(contextMenuEl, i18n.outlinerMakePage || 'Make Page', function() {
                makePage(nodeId);
                hideContextMenu();
            }, '@page');
            // spec 20261208-1235 D6:「キャンバスにする」（Make Page の隣・@canvas の近道）
            if (canMakeCanvas(node)) {
                addMenuItem(contextMenuEl, i18n.outlinerMakeCanvas || 'Make Canvas', function() {
                    makeCanvas(nodeId);
                    hideContextMenu();
                }, '@canvas');
            }
        }

        // --- ファイル操作 ---
        if (node.filePath) {
            addMenuItem(contextMenuEl, i18n.outlinerOpenFile || 'Open File', function() {
                openAttachedFileFromNode(nodeId);
                hideContextMenu();
            });
            // FR-ONT-02: 📎 file 添付を**新規タブ**で開く（FR-FTB の経路。nodeId のみ送る）。
            // ★ page と file は排他でないので、両方持つ node ではこの項目と上の page 項目が**並ぶ**。
            //   ラベルは別キーで分ける（同名 2 項目にしない = FR-ONT-03）。
            // FR-FTB-03: viewer 非対象 / 50MB 超は host 側で OS 既定アプリへ縮退するので、
            //   **項目は常に表示**する（addMenuItem の disabled 引数は使わない）。
            addMenuItem(contextMenuEl, i18n.outlinerOpenFileInNewTab || 'Open file in new tab', function() {
                if (host.openNodeFileInTab) { host.openNodeFileInTab(nodeId); }
                hideContextMenu();
            }, modLabel + '+Shift+Click');
            // FR-FR-01: 添付ファイルを Finder (OS ファイラ) で選択状態表示
            addMenuItem(contextMenuEl, i18n.outlinerRevealInFinder || 'Reveal in Finder', function() {
                if (host.revealAttachedFileInOS) { host.revealAttachedFileInOS(nodeId); }
                hideContextMenu();
            });
            // FR-OL-COPYPATH-1: file 添付ノードの絶対 path を clipboard へコピー
            addMenuItem(contextMenuEl, i18n.outlinerCopyFilePath || 'Copy File Path', function() {
                host.copyAttachedFilePath(nodeId);
                hideContextMenu();
            });
            // FR-OCM-01: 単一 node でも Copy Path（file → file パス）
            if (selectedNodeIds.size === 0 && host.copyNodePaths) {
                addMenuItem(contextMenuEl, i18n.outlinerCopyPath || 'Copy Path', function() {
                    host.copyNodePaths([{ kind: 'file', nodeId: nodeId }]);
                    hideContextMenu();
                });
            }
            markDangerMenuItem(addMenuItem(contextMenuEl, i18n.outlinerRemoveFile || 'Remove File', function() {
                saveSnapshot();
                node.filePath = null;
                renderTree();
                scheduleSyncToHost();
                hideContextMenu();
            }));
        }

        // --- llms.txt 風に配下を再帰コピー ---
        // FR-OCM-02 (sprint 20260818-183407 / ADRL-0077): 複数選択時は選択全 root の forest を送る
        // （従来は右クリック node 単体 subtree のみ = 複数選択が無視されるバグ）。新規送出は常に配列。
        addMenuItem(contextMenuEl, i18n.outlinerCopyLlmsTxtMd || 'Copy subtree as llms.txt (MD pages)', function() {
            var forest = buildLlmsTxtForest(nodeId);
            if (forest.length > 0 && host.copyLlmsTxtMdTree) {
                host.copyLlmsTxtMdTree(forest);
            }
            hideContextMenu();
        });
        addMenuItem(contextMenuEl, i18n.outlinerCopyLlmsTxtFile || 'Copy subtree as llms.txt (files)', function() {
            var forest = buildLlmsTxtForest(nodeId);
            if (forest.length > 0 && host.copyLlmsTxtFileTree) {
                host.copyLlmsTxtFileTree(forest);
            }
            hideContextMenu();
        });
        addMenuItem(contextMenuEl, i18n.outlinerCopyLlmsTxtBoth || 'Copy subtree as llms.txt (MD + files)', function() {
            var forest = buildLlmsTxtForest(nodeId);
            if (forest.length > 0 && host.copyLlmsTxtBothTree) {
                host.copyLlmsTxtBothTree(forest);
            }
            hideContextMenu();
        });

        // FR-OCM-03 (sprint 20260818-183407): Duplicate（cmd+c → cmd+v と同一意味論）
        addMenuItem(contextMenuEl, i18n.outlinerDuplicate || 'Duplicate', function() {
            duplicateSelectedNodes(nodeId);
            hideContextMenu();
        });

        // --- Export bundle (FR-EB-01): node subtree を md リスト + 添付複製で出力 ---
        // sprint 20260801-200307 (FR-EBM-01/03, ADRL-EBM-1): 複数選択中は copy/cut と同じ
        // 収集器 getSelectedNodesData()（Set 重複排除 + 最浅基準相対 level）で全選択 node を
        // 1 bundle に。右クリック対象が選択集合外でも選択集合を優先（確定裁定）。
        // bundle 名の種 = document order（flattened 順）先頭の選択 nodeId。
        addMenuItem(contextMenuEl, i18n.outlinerExportBundle || 'Export bundle', function() {
            var nodes, baseNodeId;
            if (selectedNodeIds.size > 0) {
                nodes = getSelectedNodesData();
                var flatIds = model.getFlattenedIds(false);
                baseNodeId = nodeId;
                for (var ei = 0; ei < flatIds.length; ei++) {
                    if (selectedNodeIds.has(flatIds[ei])) { baseNodeId = flatIds[ei]; break; }
                }
            } else {
                nodes = getSubtreeNodesData(nodeId);
                baseNodeId = nodeId;
            }
            if (nodes.length && host.exportOutlinerNodesBundle) {
                host.exportOutlinerNodesBundle(baseNodeId, nodes);
            }
            hideContextMenu();
        });

        addMenuSeparator(contextMenuEl);

        // --- ノード追加 ---
        addMenuItem(contextMenuEl, i18n.outlinerAddSibling || 'Add Sibling Node', function() {
            hideContextMenu();
            var textEl = document.querySelector('.outliner-node[data-id="' + nodeId + '"] .outliner-text');
            if (textEl) {
                var len = textEl.textContent.length;
                handleEnter(node, textEl, len);
            }
        }, 'Enter');
        addMenuItem(contextMenuEl, i18n.outlinerAddChild || 'Add Child Node', function() {
            hideContextMenu();
            var textEl = document.querySelector('.outliner-node[data-id="' + nodeId + '"] .outliner-text');
            if (textEl) {
                var len = textEl.textContent.length;
                handleShiftEnter(node, textEl, len);
            }
        }, isMacPlatform ? 'Option+Enter' : 'Alt+Enter');

        addMenuSeparator(contextMenuEl);

        // --- インデント ---
        addMenuItem(contextMenuEl, i18n.outlinerIndent || 'Indent', function() {
            var textEl = document.querySelector('.outliner-node[data-id="' + nodeId + '"] .outliner-text');
            if (textEl) {
                handleTab(node, textEl);
            }
            hideContextMenu();
        }, 'Tab');
        addMenuItem(contextMenuEl, i18n.outlinerDedent || 'Dedent', function() {
            var textEl = document.querySelector('.outliner-node[data-id="' + nodeId + '"] .outliner-text');
            if (textEl) {
                handleShiftTab(node, textEl);
            }
            hideContextMenu();
        }, 'Shift+Tab');

        addMenuSeparator(contextMenuEl);

        // --- チェックボックス ---
        if (node.checked !== null && node.checked !== undefined) {
            addMenuItem(contextMenuEl, i18n.outlinerRemoveCheckbox || 'Remove Checkbox', function() {
                saveSnapshot();
                node.checked = null;
                renderTree();
                focusNode(nodeId);
                scheduleSyncToHost();
                hideContextMenu();
            });
        } else {
            addMenuItem(contextMenuEl, i18n.outlinerAddCheckbox || 'Add Checkbox', function() {
                saveSnapshot();
                node.checked = false;
                renderTree();
                focusNode(nodeId);
                scheduleSyncToHost();
                hideContextMenu();
            });
        }

        // --- サブテキスト ---
        var subtextLabel = (node.subtext) ? (i18n.outlinerEditSubtext || 'Edit Subtext') : (i18n.outlinerAddSubtext || 'Add Subtext');
        addMenuItem(contextMenuEl, subtextLabel, function() {
            hideContextMenu();
            openSubtext(nodeId);
        }, isMacPlatform ? 'Shift+Cmd+Enter' : 'Shift+Ctrl+Enter');

        addMenuSeparator(contextMenuEl);

        // --- スコープ ---
        addMenuItem(contextMenuEl, i18n.outlinerScope || 'Scope', function() {
            setScope({ type: 'subtree', rootId: nodeId });
            hideContextMenu();
        }, modLabel + '+]');
        if (currentScope.type !== 'document') {
            addMenuItem(contextMenuEl, i18n.outlinerClearScope || 'Clear Scope', function() {
                setScope({ type: 'document' });
                hideContextMenu();
            }, modLabel + '+Shift+]');
        }

        addMenuSeparator(contextMenuEl);

        // --- 移動 ---
        addMenuItem(contextMenuEl, i18n.outlinerMoveUp || 'Move Up', function() {
            saveSnapshot();
            if (model.moveUp(nodeId)) {
                renderTree();
                focusNode(nodeId);
                scheduleSyncToHost();
            }
            hideContextMenu();
        }, modLabel + '+Shift+↑');
        addMenuItem(contextMenuEl, i18n.outlinerMoveDown || 'Move Down', function() {
            saveSnapshot();
            if (model.moveDown(nodeId)) {
                renderTree();
                focusNode(nodeId);
                scheduleSyncToHost();
            }
            hideContextMenu();
        }, modLabel + '+Shift+↓');

        addMenuSeparator(contextMenuEl);

        // --- 削除 (スコープヘッダーノードは削除不可) ---
        var isCtxScopeHeader = (currentScope.type === 'subtree' && currentScope.rootId === nodeId);
        if (!isCtxScopeHeader) {
            markDangerMenuItem(addMenuItem(contextMenuEl, i18n.outlinerDeleteNode || 'Delete Node', function() {
                saveSnapshot();
                var nextId = model.getNextVisibleId(nodeId) || model.getPreviousVisibleId(nodeId);
                model.removeNode(nodeId);
                if (currentScope.type === 'subtree' && !model.getNode(currentScope.rootId)) {
                    setScope({ type: 'document' });
                }
                renderTree();
                if (nextId && model.getNode(nextId)) { focusNode(nextId); }
                scheduleSyncToHost();
                hideContextMenu();
            }, 'Backspace'));
        }

        // --- アプリ内リンクをコピー (Notes mode のみ) ---
        var notesLayoutEl = document.querySelector('.notes-layout');
        if (notesLayoutEl && selectedNodeIds.size <= 1) {
            addMenuSeparator(contextMenuEl);
            addMenuItem(contextMenuEl, i18n.copyInAppLink || 'Copy In-App Link', function() {
                var folderName = notesLayoutEl.dataset.noteFolderName;
                var outFileId = (typeof notesFilePanel !== 'undefined' && notesFilePanel.getCurrentOutFileId)
                    ? notesFilePanel.getCurrentOutFileId() : null;
                if (!folderName || !outFileId) { hideContextMenu(); return; }
                var node = model.getNode(nodeId);
                var text = stripInlineMarkers(node ? node.text : '') || 'Untitled';
                // Remove #tag and @tag from display text
                text = text.replace(/\s*[#@]\S+/g, '').trim() || 'Untitled';
                var link = 'fractal://note/' +
                    encodeURIComponent(folderName) + '/' +
                    encodeURIComponent(outFileId) + '/' +
                    encodeURIComponent(nodeId);
                var mdLink = '[' + text.replace(/[\[\]]/g, '') + '](' + link + ')';
                navigator.clipboard.writeText(mdLink);
                hideContextMenu();
            });
        }

        // --- FR-NCM-01: Import / Export 系（≡ メニューと同じ 4 項目。対象は**右クリックした node**）---
        // FR-NCM-02: focus / 選択集合は参照しない（既存 Export bundle 項目の「選択集合優先」とは
        // 意図的に非対称 — design/system/outliner-node-context-menu.md §D3 の受容事項）。
        addMenuSeparator(contextMenuEl);
        addMenuItem(contextMenuEl, i18n.importMdFilesMenu || 'Import .md files...', function() {
            hideContextMenu();
            if (typeof host.importMdFilesDialog === 'function') { host.importMdFilesDialog(nodeId); }
        });
        addMenuItem(contextMenuEl, i18n.importFilesMenu || 'Import any files...', function() {
            hideContextMenu();
            if (typeof host.importFilesDialog === 'function') { host.importFilesDialog(nodeId); }
        });
        addMenuItem(contextMenuEl, i18n.importFolderMenu || 'Import folder...', function() {
            hideContextMenu();
            if (typeof host.importFolderDialog === 'function') { host.importFolderDialog(nodeId); }
        });
        addMenuItem(contextMenuEl, i18n.exportFolderMenu || 'Export folder...', function() {
            hideContextMenu();
            if (typeof host.exportOutlinerFolder !== 'function') { return; }
            var ncmTree = buildExportTree(model.getNode(nodeId) ? nodeId : null);
            host.exportOutlinerFolder(Array.isArray(ncmTree) ? ncmTree : [ncmTree]);
        });
        // FR-SND-03/04 (§6-2/§6-3 / sprint 20260901-075849): 選択 node を linkedfd へ送る。
        // 登録済み folder link をサブメニューで選ぶ（0 件 = disabled + 通知 / broken = 項目 disabled）。
        addSendToLinkedfdItem(contextMenuEl, nodeId);

        document.body.appendChild(contextMenuEl);

        // FR-MFIT-01/02/03: viewport 収め（flip → clamp → max-height）を共有ヘルパへ委譲。
        // typeof ガードは登録漏れ時に silent no-op になるため使わず、未登録は即座に分かる形にする。
        window.__menuPlacement.place(contextMenuEl, { x: x, y: y });
    }

    var isMacPlatform = navigator.platform.indexOf('Mac') !== -1;
    var modLabel = isMacPlatform ? 'Cmd' : 'Ctrl';

    /** FR-SND-04: 開いているサブメニュー（body 直下・position:fixed）。one-shot で閉じる。 */
    var sendToLinkedfdSubmenuEl = null;

    function closeSendToLinkedfdSubmenu() {
        if (sendToLinkedfdSubmenuEl && sendToLinkedfdSubmenuEl.parentNode) {
            sendToLinkedfdSubmenuEl.parentNode.removeChild(sendToLinkedfdSubmenuEl);
        }
        sendToLinkedfdSubmenuEl = null;
    }

    /**
     * FR-SND-03/04 (§6-2/§6-3): node 右クリック →「linkedfd に送る」+ folder link サブメニュー。
     *
     * 🔴 **サブメニューは親 menu の子孫 DOM に置かず `position:fixed` で body 直下に出す**
     * （親の `overflow-y:auto`（FR-MFIT-03 の max-height）でクリップされるため — §6-3 の絶対条項）。
     * 配置は本体メニューと同じ `__menuPlacement.place` に委譲する（viewport 収めを二重実装しない）。
     *
     * 対象 node は **選択集合の最上位のみ**（`selectionExportRoots`。祖先包含の重複排除）。
     * 選択が無い / 右クリック node が選択外なら**その node 単体**を送る（ADRL-0029「選択集合優先」）。
     */
    function addSendToLinkedfdItem(parent, nodeId) {
        // 一覧は同一 document の notesFilePanel が持つ structure から読む（bridge 往復を作らない）
        var links = (typeof notesFilePanel !== 'undefined' && typeof notesFilePanel.getFolderLinks === 'function')
            ? (notesFilePanel.getFolderLinks() || []) : [];
        var label = i18n.sendToLinkedfdMenu || 'Send to linkedfd';

        if (links.length === 0) {
            // 0 件 = **見た目は disabled だが click で通知する**（無反応だと「壊れている」に見える）。
            // ⚠️ addMenuItem(..., disabled=true) は handler を呼ばずに return するので使えない
            // （`if (disabled) { e.stopPropagation(); return; }`）。disabled 引数は渡さず class だけ後付けする。
            addMenuItem(parent, label, function() {
                hideContextMenu();
                var nb = window.notesHostBridge;
                if (nb && typeof nb.notifyError === 'function') {
                    nb.notifyError(i18n.sendToLinkedfdNoLinks || 'No linked folders. Add one from the notes tree first.');
                }
            }, '\u25B6');
            var lastItem = parent.lastElementChild;
            if (lastItem) { lastItem.classList.add('disabled'); }
            return;
        }

        addMenuItem(parent, label, function(e) {
            openSendToLinkedfdSubmenu(e, nodeId, links);
        }, '\u25B6');
    }

    /** FR-SND-04: folder link サブメニューを開く（登録順・broken は disabled）。 */
    function openSendToLinkedfdSubmenu(e, nodeId, links) {
        closeSendToLinkedfdSubmenu();
        var sub = document.createElement('div');
        // 本体メニューと同じ class を使う（見た目・CSS・spec のセレクタを揃える）
        sub.className = 'outliner-context-menu outliner-context-submenu';
        sub.style.position = 'fixed';

        for (var i = 0; i < links.length; i++) {
            (function(link) {
                var name = link.name || link.title || '';
                addMenuItem(sub, '\uD83D\uDCC1 ' + name, function() {
                    hideContextMenu();
                    closeSendToLinkedfdSubmenu();
                    sendSelectedNodesToFolderLink(nodeId, link.id);
                }, null, !!link.broken);
            })(links[i]);
        }

        // ★ 親 menu の子孫にせず body 直下（親の overflow でクリップされない）
        document.body.appendChild(sub);
        sendToLinkedfdSubmenuEl = sub;

        // 親項目の右隣を起点に、viewport 収めは共有ヘルパへ委譲
        var anchorRect = (e && e.currentTarget && e.currentTarget.getBoundingClientRect)
            ? e.currentTarget.getBoundingClientRect() : null;
        var at = anchorRect
            ? { x: anchorRect.right, y: anchorRect.top }
            : { x: (e && e.clientX) || 0, y: (e && e.clientY) || 0 };
        window.__menuPlacement.place(sub, at);

        setTimeout(function() {
            document.addEventListener('click', closeSendToLinkedfdSubmenu, { once: true });
        }, 0);
    }

    /**
     * FR-SND-03 (§6-2): 選択集合（最上位のみ）を `ExportNode[]` にして folder link へ送る。
     * 選択が無い / 右クリック node が選択外なら **その node 単体**（ADRL-0029）。
     */
    function sendSelectedNodesToFolderLink(nodeId, folderLinkId) {
        var nb = window.notesHostBridge;
        if (!nb || typeof nb.sendNodesToFolderLink !== 'function') { return; }
        var trees;
        if (selectedNodeIds.size > 0 && selectedNodeIds.has(nodeId)) {
            trees = buildExportTreeForSelection();
        } else {
            var single = buildExportTree(model.getNode(nodeId) ? nodeId : null);
            trees = Array.isArray(single) ? single : (single ? [single] : []);
        }
        if (trees.length === 0) { return; }
        nb.sendNodesToFolderLink(trees, folderLinkId);
    }

    function addMenuItem(parent, text, handler, shortcut, disabled) {
        var item = document.createElement('div');
        item.className = 'outliner-context-menu-item';
        if (disabled) { item.classList.add('disabled'); }
        var labelSpan = document.createElement('span');
        labelSpan.className = 'context-menu-label';
        labelSpan.textContent = text;
        item.appendChild(labelSpan);
        if (shortcut) {
            var kbdSpan = document.createElement('span');
            kbdSpan.className = 'context-menu-shortcut';
            kbdSpan.textContent = shortcut;
            item.appendChild(kbdSpan);
        }
        item.addEventListener('click', function(e) {
            if (disabled) { e.stopPropagation(); return; }
            handler(e);
        });
        parent.appendChild(item);
        return item;
    }

    /** 危険な項目（削除・取り外し）の見た目: 文字 danger・hover danger-soft（menu の共通の形 — docs/design/modern-2026.md §7.6） */
    function markDangerMenuItem(item) {
        if (item && item.classList) { item.classList.add('danger'); }
        return item;
    }

    function addMenuSeparator(parent) {
        var sep = document.createElement('div');
        sep.className = 'outliner-context-menu-separator';
        parent.appendChild(sep);
    }

    function hideContextMenu() {
        closeSendToLinkedfdSubmenu();   // 片肺禁止: 本体を閉じたらサブメニューも閉じる
        if (contextMenuEl) {
            contextMenuEl.remove();
            contextMenuEl = null;
        }
    }

    // --- サイドパネル (editor.js の EditorInstance / SidePanelHostBridge を使用) ---

    var sidePanelEl = null;
    var sidePanelFilename = null;
    var sidePanelClose = null;
    // sprint 20260724-042927: sidePanelOverlay 廃止（シャドー + 外側クリック close を全廃）。
    var sidePanelIframeContainer = null;
    var sidePanelSidebar = null;
    var sidePanelTocEl = null;
    var sidePanelOpenOutlineBtn = null;
    var sidePanelSidebarCloseBtn = null;
    var sidePanelImageDirEl = null;
    var sidePanelImageDirPath = null;
    var sidePanelImageDirSource = null;
    var sidePanelImageDirBtn = null;
    var sidePanelFileDirEl = null;
    var sidePanelFileDirPath = null;
    var sidePanelFileDirSource = null;
    var sidePanelFileDirBtn = null;
    var sidePanelInstance = null;
    var sidePanelHostBridge = null;
    var sidePanelFilePath = null;
    // sprint 20260723-233506: タブ復帰でサイドパネルを開く時、400ms auto-focus の自動スクロールを抑止し
    // 保存 scrollTop を復元する（ADRL-TABS-SIDEPANEL-PER-TAB）。通常の openPageInSidePanel では false。
    var _sidePanelRestorePending = false;
    // FR-TH-07: md→node 反映中は node→md 送信をスキップ（双方向連鎖の belt-and-suspenders）。
    var _applyingH1ToNode = false;
    // FR-TH-05: sidepanel md の先頭 H1 の前回反映値（IME 中間文字での過剰反映を避け確定値のみ反映）。
    var _lastSidePanelH1 = null;
    // v15+: side panel navigation history (back/forward) state
    var outerSidePanelNavBackBtn = null;
    var outerSidePanelNavForwardBtn = null;
    var outerSidePanelCanGoBack = false;
    var outerSidePanelCanGoForward = false;
    function applyOuterSidePanelNavButtonState() {
        // disabled でも chevron icon を視認できるよう opacity を 0.5 に引き上げる
        if (outerSidePanelNavBackBtn) {
            outerSidePanelNavBackBtn.disabled = !outerSidePanelCanGoBack;
            outerSidePanelNavBackBtn.style.opacity = outerSidePanelCanGoBack ? '1' : '0.5';
        }
        if (outerSidePanelNavForwardBtn) {
            outerSidePanelNavForwardBtn.disabled = !outerSidePanelCanGoForward;
            outerSidePanelNavForwardBtn.style.opacity = outerSidePanelCanGoForward ? '1' : '0.5';
        }
    }
    var sidePanelOriginNodeId = null;  // サイドパネルを開いたノードID（閉じた時にフォーカスを戻す）
    var viewerOriginNodeId = null;     // viewer sidepanel でファイルを開いたノードID（✗ / Esc で閉じた時にフォーカスを戻す）
    var sidePanelTocVisible = true;
    var sidePanelExpanded = false;
    var sidePanelImagePending = false;

    // v10: Translation state for side panel
    var sidePanelTranslateSourceLang = 'en';
    var sidePanelTranslateTargetLang = 'ja';
    var sidePanelPreTranslationState = null; // saved original MD state for "back" restore
    var translateLoadingOverlay = null;

    function showTranslateLoading() {
        if (!translateLoadingOverlay) {
            translateLoadingOverlay = document.createElement('div');
            translateLoadingOverlay.className = 'translate-loading-overlay';
            translateLoadingOverlay.innerHTML = '<div class="translate-loading-spinner"></div><div class="translate-loading-text">Translating...</div>';
            document.body.appendChild(translateLoadingOverlay);
        }
        translateLoadingOverlay.style.display = 'flex';
    }

    function hideTranslateLoading() {
        if (translateLoadingOverlay) {
            translateLoadingOverlay.style.display = 'none';
        }
    }

    function updateSidePanelTranslateLangBtn() {
        if (!sidePanelEl) return;
        var btn = sidePanelEl.querySelector('[data-action="translateLang"]');
        if (btn) {
            btn.textContent = sidePanelTranslateTargetLang;
            btn.title = 'Translate to ' + sidePanelTranslateTargetLang + ' (from ' + sidePanelTranslateSourceLang + ')';
        }
    }

    // v0.207.26: sidepanel 用 翻訳 popup (source/target lang select + Execute)
    var SP_TRANSLATE_LANGS = [
        { code: 'auto', label: 'Auto-detect' },
        { code: 'ja', label: '日本語' },
        { code: 'en', label: 'English' },
        { code: 'zh', label: '中文' },
        { code: 'ko', label: '한국어' },
        { code: 'fr', label: 'Français' },
        { code: 'de', label: 'Deutsch' },
        { code: 'es', label: 'Español' },
        { code: 'pt', label: 'Português' },
        { code: 'it', label: 'Italiano' },
        { code: 'ru', label: 'Русский' },
        { code: 'ar', label: 'العربية' },
        { code: 'hi', label: 'हिन्दी' },
        { code: 'th', label: 'ไทย' },
        { code: 'vi', label: 'Tiếng Việt' },
    ];
    var activeSidePanelTranslatePopup = null;
    function closeSidePanelTranslatePopup() {
        if (activeSidePanelTranslatePopup && activeSidePanelTranslatePopup.parentNode) {
            activeSidePanelTranslatePopup.parentNode.removeChild(activeSidePanelTranslatePopup);
        }
        activeSidePanelTranslatePopup = null;
    }
    function openSidePanelTranslatePopup(buttonEl) {
        closeSidePanelTranslatePopup();
        if (!buttonEl) return;

        var popup = document.createElement('div');
        popup.className = 'fractal-translate-popup';

        var row = document.createElement('div');
        row.className = 'ftp-row';

        var srcSelect = document.createElement('select');
        srcSelect.className = 'ftp-source';
        SP_TRANSLATE_LANGS.forEach(function(L) {
            var opt = document.createElement('option');
            opt.value = L.code; opt.textContent = L.label;
            srcSelect.appendChild(opt);
        });
        srcSelect.value = sidePanelTranslateSourceLang || 'auto';

        var arrow = document.createElement('span');
        arrow.className = 'ftp-arrow';
        arrow.textContent = '→';

        var tgtSelect = document.createElement('select');
        tgtSelect.className = 'ftp-target';
        SP_TRANSLATE_LANGS.filter(function(L) { return L.code !== 'auto'; }).forEach(function(L) {
            var opt = document.createElement('option');
            opt.value = L.code; opt.textContent = L.label;
            tgtSelect.appendChild(opt);
        });
        tgtSelect.value = sidePanelTranslateTargetLang || 'ja';

        row.appendChild(srcSelect);
        row.appendChild(arrow);
        row.appendChild(tgtSelect);
        popup.appendChild(row);

        var execBtn = document.createElement('button');
        execBtn.className = 'ftp-execute';
        execBtn.type = 'button';
        execBtn.textContent = 'Translate';
        execBtn.addEventListener('click', function(ev) {
            ev.preventDefault();
            ev.stopPropagation();
            var srcLang = srcSelect.value;
            var tgtLang = tgtSelect.value;
            sidePanelTranslateSourceLang = srcLang;
            sidePanelTranslateTargetLang = tgtLang;
            // 永続化 (settings)
            try { host.saveTranslateLangs && host.saveTranslateLangs(srcLang, tgtLang); } catch (_e) {}
            closeSidePanelTranslatePopup();

            // 翻訳実行 (旧 translateBtn click と同じロジック)
            if (!sidePanelInstance) return;
            var selectionText = sidePanelInstance._getSelectionText ? sidePanelInstance._getSelectionText() : '';
            var text = selectionText || (sidePanelInstance._getMarkdown ? sidePanelInstance._getMarkdown() : '');
            if (text) {
                sidePanelPreTranslationState = {
                    markdown: sidePanelInstance._getMarkdown ? sidePanelInstance._getMarkdown() : '',
                    filePath: sidePanelFilePath,
                    fileName: sidePanelFilename ? sidePanelFilename.textContent : '',
                    toc: null,
                    documentBaseUri: sidePanelInstance.options ? sidePanelInstance.options.documentBaseUri : ''
                };
                showTranslateLoading();
                host.translateContent(text, srcLang, tgtLang, sidePanelFilePath);
            }
        });
        popup.appendChild(execBtn);

        document.body.appendChild(popup);
        var rect = buttonEl.getBoundingClientRect();
        popup.style.position = 'fixed';
        popup.style.top = (rect.bottom + 4) + 'px';
        var leftPos = rect.left;
        var popupWidth = popup.offsetWidth;
        if (leftPos + popupWidth > window.innerWidth - 8) {
            leftPos = Math.max(8, window.innerWidth - popupWidth - 8);
        }
        popup.style.left = leftPos + 'px';

        activeSidePanelTranslatePopup = popup;

        function outsideHandler(ev) {
            if (!popup.contains(ev.target) && ev.target !== buttonEl && !buttonEl.contains(ev.target)) {
                document.removeEventListener('mousedown', outsideHandler, true);
                closeSidePanelTranslatePopup();
            }
        }
        function escHandler(ev) {
            if (ev.key === 'Escape') {
                document.removeEventListener('keydown', escHandler, true);
                closeSidePanelTranslatePopup();
            }
        }
        setTimeout(function() {
            document.addEventListener('mousedown', outsideHandler, true);
            document.addEventListener('keydown', escHandler, true);
            srcSelect.focus();
        }, 0);
    }

    function initSidePanel() {
        sidePanelEl = document.querySelector('.side-panel');
        sidePanelFilename = document.querySelector('.side-panel-filename');
        sidePanelClose = document.querySelector('.side-panel-close');
        sidePanelIframeContainer = document.querySelector('.side-panel-iframe-container');
        sidePanelSidebar = document.querySelector('.side-panel-sidebar');
        sidePanelTocEl = document.querySelector('.side-panel-toc');
        sidePanelOpenOutlineBtn = document.querySelector('.side-panel-outline-btn');
        sidePanelSidebarCloseBtn = document.querySelector('#sidePanelSidebarClose');
        sidePanelImageDirEl = document.querySelector('.side-panel-imagedir');
        sidePanelImageDirPath = document.querySelector('#sidePanelImageDirPath');
        sidePanelImageDirSource = document.querySelector('#sidePanelImageDirSource');
        sidePanelImageDirBtn = document.querySelector('#sidePanelImageDirBtn');
        sidePanelFileDirEl = document.querySelector('.side-panel-filedir');
        sidePanelFileDirPath = document.querySelector('#sidePanelFileDirPath');
        sidePanelFileDirSource = document.querySelector('#sidePanelFileDirSource');
        sidePanelFileDirBtn = document.querySelector('#sidePanelFileDirBtn');

        if (sidePanelClose) {
            sidePanelClose.addEventListener('click', closeSidePanel);
        }
        // sprint 20260724-042927 (FR-SPC-03): 外側クリックで閉じる listener（overlay click）を廃止。
        // 閉じるは ✗（.side-panel-close）+ Esc（keydown listener）のみ。

        // Expand toggle — delegated on sidePanelEl so it survives
        // .side-panel-header-actions innerHTML rebuilds from the translate flow.
        if (sidePanelEl) {
            sidePanelEl.addEventListener('click', function(e) {
                var expandBtn = e.target && e.target.closest ? e.target.closest('.side-panel-expand') : null;
                if (!expandBtn || !sidePanelEl.contains(expandBtn)) return;
                sidePanelExpanded = !sidePanelExpanded;
                if (sidePanelExpanded) {
                    sidePanelEl.classList.add('expanded');
                    expandBtn.classList.add('active');
                    sidePanelEl.style.width = '';
                    sidePanelEl.style.maxWidth = '';
                } else {
                    sidePanelEl.classList.remove('expanded');
                    expandBtn.classList.remove('active');
                    if (sidePanelWidthSetting) {
                        applySidePanelWidthClamped(); // FR-WC-01: 表示領域内にクランプ
                    } else {
                        sidePanelEl.style.width = '';
                        sidePanelEl.style.maxWidth = '';
                    }
                }
            });
        }

        // Side panel resize (overall + TOC sidebar)
        setupSidePanelResize();
        setupSidePanelSidebarResize();

        // Open in tab
        var sidePanelOpenTabBtn = document.querySelector('.side-panel-open-tab');
        if (sidePanelOpenTabBtn) {
            sidePanelOpenTabBtn.addEventListener('click', function() {
                if (sidePanelFilePath) {
                    host.openLinkInTab(sidePanelFilePath);
                    closeSidePanelImmediate();
                }
            });
        }

        // Copy path
        // アイコンは md toolbar の Copy Path と同じ LUCIDE_ICONS.copyPath（テンプレには SVG を持たない）。
        // ✓ 表示からの戻し先は「押した時点の innerHTML」ではなくこの正典アイコン — 2 秒以内に 2 回押すと
        // 2 回目が ✓ を「元の見た目」として覚えてしまい、✓ のまま戻らなくなっていた
        var spIcons = window.__editorUtils ? window.__editorUtils.LUCIDE_ICONS : {};
        var sidePanelCopyPathBtn = document.querySelector('.side-panel-copy-path');
        if (sidePanelCopyPathBtn) {
            if (spIcons.copyPath) { sidePanelCopyPathBtn.innerHTML = spIcons.copyPath; }
            var sidePanelCopyPathTimer = null;
            sidePanelCopyPathBtn.addEventListener('click', function() {
                if (!sidePanelFilePath) return;
                navigator.clipboard.writeText(sidePanelFilePath).then(function() {
                    sidePanelCopyPathBtn.innerHTML = spIcons.copied || '';
                    if (sidePanelCopyPathTimer) { clearTimeout(sidePanelCopyPathTimer); }
                    sidePanelCopyPathTimer = setTimeout(function() {
                        sidePanelCopyPathTimer = null;
                        sidePanelCopyPathBtn.innerHTML = spIcons.copyPath || '';
                    }, 2000);
                }).catch(function(err) {
                    console.error('Failed to copy path:', err);
                });
            });
        }

        // Copy In-App Link button (Notes mode only)
        var sidePanelCopyInAppLinkBtn = document.querySelector('.side-panel-copy-inapp-link');
        if (sidePanelCopyInAppLinkBtn) {
            // Show only in Notes mode
            var notesLayoutForBtn = document.querySelector('.notes-layout');
            if (notesLayoutForBtn) {
                sidePanelCopyInAppLinkBtn.style.display = '';
                // copy-path と同じく、✓ からの戻し先は配線時点のアイコンに固定する（連打で ✓ のまま残らない）
                var sidePanelCopyInAppLinkIcon = sidePanelCopyInAppLinkBtn.innerHTML;
                var sidePanelCopyInAppLinkTimer = null;
                sidePanelCopyInAppLinkBtn.addEventListener('click', function() {
                    if (!sidePanelOriginNodeId) return;
                    var folderName = notesLayoutForBtn.dataset.noteFolderName;
                    var outFileId = (typeof notesFilePanel !== 'undefined' && notesFilePanel.getCurrentOutFileId)
                        ? notesFilePanel.getCurrentOutFileId() : null;
                    if (!folderName || !outFileId) return;
                    var originNode = model.getNode(sidePanelOriginNodeId);
                    var pageId = originNode ? originNode.pageId : null;
                    if (!pageId) return;
                    // Display text: prefer H1 from sidepanel md, fallback to node text
                    var linkDisplayText = '';
                    if (sidePanelInstance && sidePanelInstance.container) {
                        var spH1 = sidePanelInstance.container.querySelector('.editor h1');
                        if (spH1) { linkDisplayText = (spH1.textContent || '').trim(); }
                    }
                    if (!linkDisplayText) {
                        linkDisplayText = stripInlineMarkers(originNode.text || '') || 'Untitled';
                    }
                    // Page link: fractal://note/{folder}/{outFileId}/page/{pageId}
                    var link = 'fractal://note/' +
                        encodeURIComponent(folderName) + '/' +
                        encodeURIComponent(outFileId) + '/page/' +
                        encodeURIComponent(pageId);
                    var mdLink = '[' + linkDisplayText.replace(/[\[\]]/g, '') + '](' + link + ')';
                    navigator.clipboard.writeText(mdLink).then(function() {
                        sidePanelCopyInAppLinkBtn.innerHTML = spIcons.copied || '';
                        if (sidePanelCopyInAppLinkTimer) { clearTimeout(sidePanelCopyInAppLinkTimer); }
                        sidePanelCopyInAppLinkTimer = setTimeout(function() {
                            sidePanelCopyInAppLinkTimer = null;
                            sidePanelCopyInAppLinkBtn.innerHTML = sidePanelCopyInAppLinkIcon;
                        }, 2000);
                    });
                });
            }
        }

        // Outline sidebar open/close
        if (sidePanelOpenOutlineBtn) {
            sidePanelOpenOutlineBtn.addEventListener('click', function() {
                if (!sidePanelTocEl || sidePanelTocEl.children.length === 0) { return; }
                sidePanelTocVisible = true;
                openSidePanelSidebar();
            });
        }
        if (sidePanelSidebarCloseBtn) {
            sidePanelSidebarCloseBtn.addEventListener('click', function() {
                sidePanelTocVisible = false;
                closeSidePanelSidebar();
            });
        }

        // ESC to close side panel (but not if action panel, command palette, or image lightbox is open)
        document.addEventListener('keydown', function(e) {
            if (e.key === 'Escape' && sidePanelEl && sidePanelEl.classList.contains('open')) {
                // Don't close side panel if a modal panel (action panel, command palette) is handling ESC
                var ap = document.querySelector('.action-panel');
                var cp = document.querySelector('.command-palette');
                if ((ap && ap.style.display !== 'none') || (cp && cp.style.display !== 'none')) return;
                // v11: Don't close side panel if image lightbox is open — lightbox handles ESC separately
                if (document.querySelector('.outliner-image-overlay')) return;
                e.preventDefault();
                e.stopPropagation();
                closeSidePanel();
            }
        });

        // v0.207.34: Cmd+\ は VSCode keybinding 経路 (`fractal.toggleSidebar` command) で実装
        // (VSCode が webview keydown より先に Cmd+\ を intercept するため、document keydown では catch 不可)
        // → setupHostMessages の `case 'toggleSidebar'` で処理される
    }

    function setupSidePanelResize() {
        var spResizeHandle = document.getElementById('sidePanelResizeHandle');
        if (!spResizeHandle || !sidePanelEl) return;

        var spResizing = false;
        var spStartX = 0;
        var spStartWidth = 0;

        spResizeHandle.addEventListener('mousedown', function(e) {
            e.preventDefault();
            e.stopPropagation();
            spResizing = true;
            spStartX = e.clientX;
            spStartWidth = sidePanelEl.offsetWidth;
            spResizeHandle.classList.add('active');
            document.body.style.cursor = 'col-resize';
            document.body.style.userSelect = 'none';
            sidePanelEl.classList.remove('expanded');
            sidePanelExpanded = false;
            var iframes = sidePanelEl.querySelectorAll('iframe');
            iframes.forEach(function(f) { f.style.pointerEvents = 'none'; });

            document.addEventListener('mousemove', onMove);
            document.addEventListener('mouseup', onEnd);
        });

        function onMove(e) {
            if (!spResizing) return;
            var delta = spStartX - e.clientX;
            var newWidth = spStartWidth + delta;
            var maxW = (sidePanelEl.parentElement || document.body).offsetWidth * 0.95;
            newWidth = Math.max(320, Math.min(newWidth, maxW));
            sidePanelEl.style.width = newWidth + 'px';
            sidePanelEl.style.maxWidth = newWidth + 'px';
        }

        function onEnd() {
            if (!spResizing) return;
            spResizing = false;
            spResizeHandle.classList.remove('active');
            document.body.style.cursor = '';
            document.body.style.userSelect = '';
            document.removeEventListener('mousemove', onMove);
            document.removeEventListener('mouseup', onEnd);
            var iframes = sidePanelEl.querySelectorAll('iframe');
            iframes.forEach(function(f) { f.style.pointerEvents = ''; });
            sidePanelWidthSetting = sidePanelEl.offsetWidth;
            // Notes mode: note-level に保存 (outline.note 共通)。Standalone: .out に保存。
            if (isNotesMode()) {
                window.__noteSidePanelWidth = sidePanelWidthSetting;
                if (host && host.notesSaveSidePanelWidth) {
                    host.notesSaveSidePanelWidth(sidePanelWidthSetting);
                }
            } else {
                syncToHostImmediate();
            }
        }
    }

    // FR-WC-01: 保存幅 sidePanelWidthSetting を表示領域内（親の 95%）にクランプして適用する。
    // 無条件に保存幅を px 適用すると、表示領域より大きい保存幅で sidepanel がタブ領域を溢れる。
    // resize（onMove）と同じ maxW=parentOffsetWidth*0.95 で頭打ちにする。
    // 親の offsetWidth が未確定（show 前で 0）のときは保存幅そのまま（次描画/resize で是正）。
    function applySidePanelWidthClamped() {
        if (!sidePanelWidthSetting || !sidePanelEl) return;
        var parentW = (sidePanelEl.parentElement || document.body).offsetWidth || 0;
        var w = parentW > 0 ? Math.min(sidePanelWidthSetting, parentW * 0.95) : sidePanelWidthSetting;
        sidePanelEl.style.width = w + 'px';
        sidePanelEl.style.maxWidth = w + 'px';
    }

    // FR-WC-02: sidepanel を開いた後に表示領域（window）が縮むと、inline style(px) で固定された幅が
    // 表示領域を超えて溢れる。window resize で visible かつ非 expanded の sidepanel を再クランプする。
    // 1 回だけ登録（editor.js:427 の window resize 前例と同パターン）。
    var _sidePanelResizeWired = false;
    function ensureSidePanelWindowResizeHandler() {
        if (_sidePanelResizeWired) return;
        _sidePanelResizeWired = true;
        window.addEventListener('resize', function() {
            if (!sidePanelEl || !sidePanelWidthSetting) return;
            if (sidePanelEl.style.display === 'none') return;          // 非表示時は何もしない
            if (sidePanelEl.classList.contains('expanded')) return;    // 全画面時はクランプ対象外
            applySidePanelWidthClamped();
        });
    }

    // sprint 20260724-063158 (FR-TP-01): サイドパネルの containing block（.notes-main-wrapper）の幅が
    // 左ファイルパネル開閉等で変わっても px 固定幅が追従せず editor 領域を超えるバグ。ResizeObserver で
    // 幅変化を検知し、visible かつ非 expanded 時に再クランプする（window resize 経路を包含）。
    // ★ .side-panel は position:absolute（flow 外）なので、幅を触っても観測対象 wrapper のサイズに
    //   フィードバックせず無限ループしない。1 回だけ登録。
    var _sidePanelResizeObserverWired = false;
    var _sidePanelResizeObserverDisabled = false;                      // TC-TP-01 counterfactual 用（テストのみ）
    function ensureSidePanelResizeObserver() {
        if (_sidePanelResizeObserverWired) return;
        if (typeof ResizeObserver === 'undefined') return;             // 念のためガード（webview は native 対応）
        if (!sidePanelEl) return;
        var container = sidePanelEl.parentElement;                     // = .notes-main-wrapper
        if (!container) return;
        _sidePanelResizeObserverWired = true;
        var ro = new ResizeObserver(function() {
            if (_sidePanelResizeObserverDisabled) return;              // counterfactual: 無効化すると px 据え置き
            if (!sidePanelEl || !sidePanelWidthSetting) return;
            if (sidePanelEl.style.display === 'none') return;          // 非表示時は何もしない
            if (sidePanelEl.classList.contains('expanded')) return;    // 全画面時はクランプ対象外
            applySidePanelWidthClamped();                              // .side-panel 幅のみ触る（wrapper は不変）
        });
        ro.observe(container);
    }

    // sidepanel TOC (sidebar) drag-resize
    function setupSidePanelSidebarResize() {
        var sidebar = document.querySelector('.side-panel-sidebar');
        var handle = document.getElementById('sidePanelSidebarResizeHandle');
        if (!sidebar || !handle) return;

        // Initial width restore
        if (sidePanelOutlineWidthSetting) {
            sidebar.style.width = sidePanelOutlineWidthSetting + 'px';
        }

        var resizing = false, startX = 0, startW = 0;

        handle.addEventListener('mousedown', function(e) {
            // 表示されている時のみ反応
            if (!sidebar.classList.contains('visible')) return;
            e.preventDefault();
            e.stopPropagation();
            resizing = true;
            startX = e.clientX;
            startW = sidebar.offsetWidth;
            handle.classList.add('active');
            document.body.style.cursor = 'col-resize';
            document.body.style.userSelect = 'none';
            var iframes = sidePanelEl ? sidePanelEl.querySelectorAll('iframe') : [];
            iframes.forEach(function(f) { f.style.pointerEvents = 'none'; });
            document.addEventListener('mousemove', onMove);
            document.addEventListener('mouseup', onEnd);
        });

        function onMove(e) {
            if (!resizing) return;
            var delta = e.clientX - startX;
            var maxW = (sidePanelEl ? sidePanelEl.offsetWidth : window.innerWidth) * 0.5;
            var newW = Math.max(100, Math.min(startW + delta, maxW));
            sidebar.style.width = newW + 'px';
        }

        function onEnd() {
            if (!resizing) return;
            resizing = false;
            handle.classList.remove('active');
            document.body.style.cursor = '';
            document.body.style.userSelect = '';
            document.removeEventListener('mousemove', onMove);
            document.removeEventListener('mouseup', onEnd);
            var iframes = sidePanelEl ? sidePanelEl.querySelectorAll('iframe') : [];
            iframes.forEach(function(f) { f.style.pointerEvents = ''; });
            sidePanelOutlineWidthSetting = sidebar.offsetWidth;
            // Notes mode: note-level (outline.note 共通)、Standalone: .out
            if (isNotesMode()) {
                window.__noteSidePanelOutlineWidth = sidePanelOutlineWidthSetting;
                if (host && host.notesSaveSidePanelOutlineWidth) {
                    host.notesSaveSidePanelOutlineWidth(sidePanelOutlineWidthSetting);
                }
            } else {
                syncToHostImmediate();
            }
        }
    }

    // v10: Show translation result by reopening side panel with translated markdown (readonly)
    function showTranslationInSidePanel(translatedMarkdown, sourceLang, targetLang) {
        // AWS Translate mangles MD syntax — normalize before rendering
        if (window.__editorUtils && window.__editorUtils.normalizeTranslatedMarkdown) {
            translatedMarkdown = window.__editorUtils.normalizeTranslatedMarkdown(translatedMarkdown);
        }
        console.log('[Translate] Result received. Length:', (translatedMarkdown || '').length, 'Preview:', (translatedMarkdown || '').substring(0, 200));
        // Capture the current (pre-translation) header actions HTML BEFORE closing the panel,
        // because closeSidePanelImmediate clears sidePanelPreTranslationState.
        var preservedState = sidePanelPreTranslationState;
        if (preservedState && sidePanelEl) {
            var preHeader = sidePanelEl.querySelector('.side-panel-header');
            if (preHeader) {
                var preActions = preHeader.querySelector('.side-panel-header-actions');
                if (preActions && !preservedState.actionsHtml) {
                    preservedState.actionsHtml = preActions.innerHTML;
                }
            }
        }
        // Close current side panel MD (this nulls sidePanelPreTranslationState)
        if (sidePanelInstance) {
            closeSidePanelImmediate();
        }
        // Restore preserved state so later close handlers can rebuild default header actions
        sidePanelPreTranslationState = preservedState;

        // Reopen as translation result panel
        var spContainer = window.EditorInstance.createSidePanelContainer();
        if (sidePanelIframeContainer) {
            sidePanelIframeContainer.innerHTML = '';
            sidePanelIframeContainer.appendChild(spContainer);
        }

        // Minimal bridge (no host operations for readonly result)
        sidePanelHostBridge = {
            _sendMessage: function() {},
            onMessage: function() {},
            sidePanelOpenInTextEditor: function() {},
            requestInsertImage: function() {},
            requestInsertFile: function() {},
            requestInsertLink: function() {},
            syncContent: function() {},
            reportEditingState: function() {},
            reportFocus: function() {},
            reportBlur: function() {}
        };

        sidePanelInstance = new window.EditorInstance(spContainer, sidePanelHostBridge, {
            initialContent: translatedMarkdown,
            documentBaseUri: '',
            isSidePanel: true,
            readonly: true
        });

        // Update filename label
        if (sidePanelFilename) {
            sidePanelFilename.textContent = 'Translation (' + sourceLang + ' → ' + targetLang + ')';
        }

        // 翻訳結果は read-only の一時ビューなので、app link / Open in new tab は非表示にする
        // （復元は ← Back の openSidePanel 経路 / close 経路の両方で明示的に行う）。
        var trInAppBtn = document.querySelector('.side-panel-copy-inapp-link');
        var trOpenTabBtn = document.querySelector('.side-panel-open-tab');
        if (trInAppBtn) { trInAppBtn.style.display = 'none'; }
        if (trOpenTabBtn) { trOpenTabBtn.style.display = 'none'; }

        // Inject "← Back" button into header, replacing action buttons (read-only panel).
        // Save original actions HTML so openSidePanel on restore can rebuild default buttons.
        if (sidePanelEl) {
            var header = sidePanelEl.querySelector('.side-panel-header');
            if (header) {
                var actions = header.querySelector('.side-panel-header-actions');
                if (actions) {
                    if (sidePanelPreTranslationState && !sidePanelPreTranslationState.actionsHtml) {
                        sidePanelPreTranslationState.actionsHtml = actions.innerHTML;
                    }
                    // v0.207.26: 「← Back」+「翻訳結果を保存」ボタン追加 (sidepanel only)
                    actions.innerHTML =
                        '<button class="side-panel-header-btn" data-action="translateBack" title="Back to original">← Back</button>' +
                        '<button class="side-panel-header-btn fractal-translation-save" data-action="translateSave" title="Save translation as child page in outliner">翻訳結果を保存</button>';
                    // FR-SPM-01: 差し替えで格納状態が stale になるので明示再計算（暗黙監視より決定論）
                    if (window.SidePanelOverflow) { window.SidePanelOverflow.recalc(); }
                    var backBtn = actions.querySelector('[data-action="translateBack"]');
                    if (backBtn) {
                        backBtn.addEventListener('click', function() {
                            var s = sidePanelPreTranslationState;
                            if (s && s.filePath) {
                                // Restore original header actions HTML before reopening
                                if (s.actionsHtml) { actions.innerHTML = s.actionsHtml; }
                                sidePanelPreTranslationState = null;
                                openSidePanel(s.markdown, s.filePath, s.fileName, s.toc, s.documentBaseUri);
                            } else {
                                closeSidePanel();
                            }
                        });
                    }
                    var saveBtn = actions.querySelector('[data-action="translateSave"]');
                    if (saveBtn) {
                        // v0.207.27: provider からの translateSaveOk / translateSaveError をリスニング
                        var saveResponseHandler = function(e) {
                            var msg = e.data;
                            if (!msg) return;
                            if (msg.type === 'translateSaveOk') {
                                console.log('[Translate] save OK:', msg);
                                saveBtn.disabled = false;
                                saveBtn.textContent = '✓ 保存しました: ' + (msg.h1Title || '');
                                setTimeout(function() { saveBtn.textContent = '翻訳結果を保存'; }, 3000);
                            } else if (msg.type === 'translateSaveError') {
                                console.error('[Translate] save error:', msg);
                                saveBtn.disabled = false;
                                saveBtn.textContent = '✗ 失敗: ' + (msg.message || 'unknown');
                                setTimeout(function() { saveBtn.textContent = '翻訳結果を保存'; }, 5000);
                            }
                        };
                        window.addEventListener('message', saveResponseHandler);

                        saveBtn.addEventListener('click', function() {
                            var translatedMd = sidePanelInstance && sidePanelInstance._getMarkdown
                                ? sidePanelInstance._getMarkdown() : translatedMarkdown;
                            var h1Match = translatedMd.match(/^#\s+(.+?)$/m);
                            // 題は見出しの文字（書式の印を外す — md の見出しは書式ごと保存する）
                            var h1Title = (h1Match ? mdHeadingText(h1Match[1]) : '') || 'Untitled (translated)';
                            var srcFilePath = (sidePanelPreTranslationState && sidePanelPreTranslationState.filePath) || sidePanelFilePath || '';
                            console.log('[Translate] Save clicked. srcFilePath:', srcFilePath, 'h1Title:', h1Title, 'mdLen:', translatedMd.length);
                            if (!srcFilePath) {
                                saveBtn.textContent = '✗ 翻訳元 path 未取得';
                                setTimeout(function() { saveBtn.textContent = '翻訳結果を保存'; }, 5000);
                                return;
                            }
                            if (!host || typeof host.saveTranslationToOutlinerNode !== 'function') {
                                console.error('[Translate] host.saveTranslationToOutlinerNode not available');
                                saveBtn.textContent = '✗ host bridge 未対応';
                                setTimeout(function() { saveBtn.textContent = '翻訳結果を保存'; }, 5000);
                                return;
                            }
                            try {
                                host.saveTranslationToOutlinerNode(srcFilePath, translatedMd, h1Title, sourceLang, targetLang);
                                saveBtn.disabled = true;
                                saveBtn.textContent = '保存中…';
                            } catch (e) {
                                console.error('[Translate] save throw:', e);
                                saveBtn.textContent = '✗ ' + (e && e.message || 'error');
                                setTimeout(function() { saveBtn.textContent = '翻訳結果を保存'; }, 5000);
                            }
                        });
                    }
                }
            }
        }

        // Show side panel
        if (sidePanelEl) {
            sidePanelEl.style.display = 'flex';
            requestAnimationFrame(function() { sidePanelEl.classList.add('open'); });
        }
        // sprint 20260724-042927: overlay 廃止（表示操作なし）。
    }

    // sprint 20260724-042927: サイドパネルの現在状態 {open, filePath, scrollTop}（Tab Manager per-tab 追随用）。
    // return object の captureSidePanelState と同一実体（内部関数化して openSidePanel/close からも呼べるように）。
    function _captureSidePanelState() {
        var open = !!(sidePanelEl && sidePanelEl.classList.contains('open'));
        var scrollTop = 0;
        if (open && sidePanelInstance && sidePanelInstance.container) {
            var wrap = sidePanelInstance.container.querySelector('.editor-wrapper');
            if (wrap) scrollTop = wrap.scrollTop;
        }
        return { open: open, filePath: open ? sidePanelFilePath : null, scrollTop: scrollTop };
    }
    // アクティブタブの sidePanel 状態を追随させる（開閉の瞬間に呼ぶ・FR-SPC-05）。
    function _syncActiveTabSidePanel(state) {
        if (window.__notesTabManager && typeof window.__notesTabManager.updateActiveSidePanel === 'function') {
            window.__notesTabManager.updateActiveSidePanel(state);
        }
    }

    function openSidePanel(markdown, filePath, fileName, toc, spDocumentBaseUri) {
        if (window.__viewerSidePanel) { window.__viewerSidePanel.close(); }   // viewer と排他（FR-FV-05 / sprint 20260815-075428）
        viewerOriginNodeId = null; // md を開いた = 以前ファイルを開いたノードは viewer の戻り先ではない
        if (sidePanelInstance) {
            closeSidePanelImmediate(true /* isSwitch */);
        }
        sidePanelFilePath = filePath;
        // 翻訳結果ビュー（showTranslationInSidePanel）が非表示にした app link / open-tab を復元する。
        // app link は Notes モード限定表示（初期 setup :7121 の判定と同じ条件で戻す）。
        var spInAppBtnRestore = document.querySelector('.side-panel-copy-inapp-link');
        if (spInAppBtnRestore) {
            spInAppBtnRestore.style.display = document.querySelector('.notes-layout') ? '' : 'none';
        }
        var spOpenTabBtnRestore = document.querySelector('.side-panel-open-tab');
        if (spOpenTabBtnRestore) { spOpenTabBtnRestore.style.display = ''; }
        // FR-TH-05: 別 md に切り替わったら H1 前回値をリセット（新 md の初回 H1 を stale 値で抑止しない）。
        // 開いた時点では反映しない（FR: 編集時のみ）ため、現在の先頭 H1 で初期化して差分検知の基準にする。
        _lastSidePanelH1 = (function() {
            var lines = String(markdown || '').split('\n');
            var inCode = false;
            for (var i = 0; i < lines.length; i++) {
                if (lines[i].startsWith('```')) { inCode = !inCode; continue; }
                if (inCode) { continue; }
                var m = lines[i].match(/^#\s+(.+)$/);
                // updateSidePanelTocFromMarkdown の firstH1 と同じ読み方（閉じ # ・書式の印を外した文字）。
                // 違う読み方だと、開いただけで差分ありとみなして node の文字を書き換える
                if (m) { return parseH1TextCommonMark(m[1]); }
            }
            return null;
        })();
        if (sidePanelFilename) { sidePanelFilename.textContent = fileName; }

        // Create EditorInstance container and instance
        var spContainer = window.EditorInstance.createSidePanelContainer();
        if (sidePanelIframeContainer) {
            sidePanelIframeContainer.innerHTML = '';
            sidePanelIframeContainer.appendChild(spContainer);
        }

        var LUCIDE_ICONS = window.__editorUtils ? window.__editorUtils.LUCIDE_ICONS : {};
        var escapeHtml = window.__editorUtils ? window.__editorUtils.escapeHtml : function(s) { return s; };

        sidePanelHostBridge = new window.SidePanelHostBridge(host, filePath, {
            onTocUpdate: updateSidePanelTocFromMarkdown,
            onImageRequest: function() { sidePanelImagePending = true; }
        });

        sidePanelInstance = new window.EditorInstance(spContainer, sidePanelHostBridge, {
            initialContent: markdown,
            documentBaseUri: spDocumentBaseUri || '',
            isSidePanel: true
        });

        // Setup header buttons (undo/redo/source)
        if (sidePanelEl) {
            var header = sidePanelEl.querySelector('.side-panel-header');
            if (header) {
                header.querySelectorAll('button[data-action]').forEach(function(btn) {
                    // translateLang shows text label (ja → en), not an icon
                    if (btn.dataset.action === 'translateLang') return;
                    var icon = LUCIDE_ICONS[btn.dataset.action];
                    if (icon) { btn.innerHTML = icon; }
                });
                // v15+: side panel navigation history (back/forward)
                // 既存 button と同様 cloneNode で旧 listener を破棄してから attach
                function freshSpHeaderBtn(action) {
                    var ex = header.querySelector('[data-action="' + action + '"]');
                    if (!ex) return null;
                    var fresh = ex.cloneNode(true);
                    ex.parentNode.replaceChild(fresh, ex);
                    return fresh;
                }
                var navBackBtn = freshSpHeaderBtn('navigateBack');
                var navForwardBtn = freshSpHeaderBtn('navigateForward');
                var undoBtn = freshSpHeaderBtn('undo');
                var redoBtn = freshSpHeaderBtn('redo');
                var openTextEditorBtn = freshSpHeaderBtn('openInTextEditor');
                var exportPdfBtn = freshSpHeaderBtn('exportPdf');
                var exportBtn = freshSpHeaderBtn('exportBundle');
                var sourceBtn = freshSpHeaderBtn('source');
                var translateLangBtn = freshSpHeaderBtn('translateLang');
                var translateBtn = freshSpHeaderBtn('translate');
                var attachmentsBtn = freshSpHeaderBtn('attachments');
                var revealBtn = freshSpHeaderBtn('revealInFinder');

                // Reveal in Finder: md リンク右クリックと同じ host 経路（revealLinkTarget）で sidepanel の md 自身を選択表示
                if (revealBtn) revealBtn.addEventListener('click', function() {
                    if (sidePanelFilePath && typeof host.revealLinkTarget === 'function') {
                        host.revealLinkTarget(sidePanelFilePath, 'md', sidePanelFilePath);
                    }
                });

                if (navBackBtn) navBackBtn.addEventListener('click', function() {
                    if (sidePanelFilePath && typeof host.sidePanelNavigateBack === 'function') {
                        host.sidePanelNavigateBack(sidePanelFilePath);
                    }
                });
                if (navForwardBtn) navForwardBtn.addEventListener('click', function() {
                    if (sidePanelFilePath && typeof host.sidePanelNavigateForward === 'function') {
                        host.sidePanelNavigateForward(sidePanelFilePath);
                    }
                });
                if (undoBtn) { undoBtn.addEventListener('click', function() { if (sidePanelInstance) sidePanelInstance._undo(); }); }
                if (redoBtn) { redoBtn.addEventListener('click', function() { if (sidePanelInstance) sidePanelInstance._redo(); }); }
                if (openTextEditorBtn) { openTextEditorBtn.addEventListener('click', function() { if (sidePanelFilePath) host.sidePanelOpenInTextEditor(sidePanelFilePath); }); }
                // md → PDF export (FR-PDF-08 / TASK-11): notes モードの sidepanel header は
                // outliner.js 所有なので exportBundle と同じくここで配線する。
                // host=window.outlinerHostBridge の exportPdf は共有 factory 既定（targetHint 'sidepanel-md'）。
                if (exportPdfBtn) {
                    exportPdfBtn.addEventListener('click', function() {
                        if (typeof host.exportPdf === 'function') host.exportPdf();
                    });
                }
                // md export bundle (FR-EX-01): notes モードの sidepanel は outliner.js 所有なのでここで配線する。
                // ダイアログは editor.js が window.openExportDialog で公開（同一 document ロード）。
                if (exportBtn) {
                    exportBtn.addEventListener('click', function() {
                        if (!sidePanelFilePath || typeof host.exportBundle !== 'function') return;
                        if (typeof window.openExportDialog === 'function') {
                            window.openExportDialog(function(options) {
                                host.exportBundle(options, sidePanelFilePath);
                            });
                        } else {
                            // フォールバック（editor.js 未ロード時）: 既定オプションで実行
                            host.exportBundle(
                                { includeChildren: true, recurseChildren: true, includeLinks: false, recurseLinks: false },
                                sidePanelFilePath);
                        }
                    });
                }
                if (sourceBtn) { sourceBtn.addEventListener('click', function() { if (sidePanelInstance) sidePanelInstance._toggleSourceMode(); }); }
                if (attachmentsBtn) {
                    attachmentsBtn.addEventListener('click', function() {
                        if (sidePanelInstance && typeof sidePanelInstance._showAttachmentsPanel === 'function') {
                            sidePanelInstance._showAttachmentsPanel(attachmentsBtn);
                        }
                    });
                }
                // navigation button state を保持
                outerSidePanelNavBackBtn = navBackBtn;
                outerSidePanelNavForwardBtn = navForwardBtn;
                applyOuterSidePanelNavButtonState();
                if (translateLangBtn) {
                    translateLangBtn.textContent = sidePanelTranslateTargetLang;
                    translateLangBtn.title = 'Translate to ' + sidePanelTranslateTargetLang + ' (from ' + sidePanelTranslateSourceLang + ')';
                    translateLangBtn.addEventListener('click', function() {
                        host.translateSelectLang(sidePanelTranslateSourceLang, sidePanelTranslateTargetLang, sidePanelFilePath);
                    });
                }
                if (translateBtn) {
                    // v0.207.26: click で popup 表示 (source/target select + Execute)。
                    // 旧: 即翻訳 → 新: popup 経由
                    translateBtn.addEventListener('click', function() {
                        openSidePanelTranslatePopup(translateBtn);
                    });
                }

                sidePanelInstance._setUndoUpdateCallback(function(undoDisabled, redoDisabled) {
                    if (undoBtn) { undoBtn.disabled = undoDisabled; undoBtn.style.opacity = undoDisabled ? '0.3' : '1'; }
                    if (redoBtn) { redoBtn.disabled = redoDisabled; redoBtn.style.opacity = redoDisabled ? '0.3' : '1'; }
                });
                if (undoBtn) { undoBtn.disabled = true; undoBtn.style.opacity = '0.3'; }
                if (redoBtn) { redoBtn.disabled = true; redoBtn.style.opacity = '0.3'; }
            }
        }

        // Render TOC
        renderSidePanelToc(toc);

        // Setup image dir display
        setupSidePanelImageDir();

        // Apply saved width（FR-WC-01: 表示領域内にクランプ）
        applySidePanelWidthClamped();
        // FR-WC-02: window resize でも再クランプ（開いた後の表示領域縮小に追従）
        ensureSidePanelWindowResizeHandler();
        // FR-TP-01: .notes-main-wrapper 幅変化（左ファイルパネル開閉等）にも追従して再クランプ
        ensureSidePanelResizeObserver();

        // Show panel with animation（sprint 20260724-042927: overlay 廃止）
        if (sidePanelEl) { sidePanelEl.style.display = 'flex'; }
        // sprint 20260724-063158 (FR-TP-02): タブ復帰（_sidePanelRestorePending）はスライドアニメを再生せず即 open。
        //   ★ フラグはここで読むだけ（clear は下の consume :7340 付近に任せる）。else は通常 open（現行同一・回帰なし）。
        if (_sidePanelRestorePending && sidePanelEl) {
            sidePanelEl.classList.add('no-transition');
            sidePanelEl.classList.add('open');                 // 同期付与＝transition:none で即 translateX(0)（スライドなし）
            requestAnimationFrame(function() {
                requestAnimationFrame(function() {
                    if (sidePanelEl) { sidePanelEl.classList.remove('no-transition'); } // 以降の開閉アニメは復活
                });
            });
        } else {
            requestAnimationFrame(function() {
                if (sidePanelEl) { sidePanelEl.classList.add('open'); }
            });
        }

        // FR-SPM-01 (sprint 20260808-000219): sidepanel open のたびに overflow メニューを初期化
        //（init は idempotent。ResizeObserver 配線 + 初回 recalc）
        if (window.SidePanelOverflow) { window.SidePanelOverflow.init(); }

        // sprint 20260723-233506: タブ復帰でのサイドパネル復元。
        // openSidePanel は EditorInstance を同期構築（:7171）しパネルを同期表示するので、この末尾が
        // scroll 復元の同期アンカー（§5・ADRL-TABS-SCROLL）。復元中は下の 400ms auto-focus を skip。
        if (_sidePanelRestorePending) {
            _sidePanelRestorePending = false;
            if (window.__notesTabManager && typeof window.__notesTabManager.consumePendingSidePanelRestore === 'function') {
                window.__notesTabManager.consumePendingSidePanelRestore();
            }
            return; // 復元経路では auto-focus しない（focus 自動スクロールが復元 scrollTop を上書きするため）
        }

        // sprint 20260724-042927 (FR-SPC-05・TASK-05): fresh-open の瞬間にアクティブタブの sidePanel 状態を追随。
        //   ★ `.side-panel.open` は上の rAF（次フレーム）で付与されるため、この同期時点では未付与。
        //   よって _captureSidePanelState() を呼ばず、fresh-open は定義上 open=true・filePath は上で同期設定済み
        //   （sidePanelFilePath）なので明示構築する（rAF 待ちの誤 open:false を避ける）。
        _syncActiveTabSidePanel({ open: true, filePath: sidePanelFilePath, scrollTop: 0 });

        // アニメーション完了後にエディタに自動フォーカス。ただし開いてから使う人がサイドパネルの外を押した・打った（キャンバスのカードを
        // 選んだ など）なら奪わない（2026-12-14: 重い機械では 400ms 後の focus が、そのあとに選んだキャンバスの focus を奪い、打ったキーが
        // サイドパネルの md に入った — canvas-sidepanel-open CSP-AC-1 が混んだときだけ落ちた。VS Code 単体の md の editor.js も同じ）
        var spUserActed = false;
        var spOnUserAct = function(e) {
            if (e.type === 'keydown' && /^(Meta|Control|Alt|Shift)$/.test(e.key)) { return; }
            if (!sidePanelEl || !e.target || !sidePanelEl.contains(e.target)) { spUserActed = true; }
        };
        document.addEventListener('pointerdown', spOnUserAct, true);
        document.addEventListener('keydown', spOnUserAct, true);
        setTimeout(function() {
            requestAnimationFrame(function() {
                document.removeEventListener('pointerdown', spOnUserAct, true);
                document.removeEventListener('keydown', spOnUserAct, true);
                if (spUserActed) { return; }
                if (sidePanelInstance && sidePanelInstance.container) {
                    var spEditor = sidePanelInstance.container.querySelector('.editor');
                    if (spEditor) {
                        spEditor.focus();
                        // カーソルを先頭に設定
                        try {
                            var firstBlock = spEditor.querySelector(':scope > *');
                            if (firstBlock) {
                                var range = document.createRange();
                                var sel = window.getSelection();
                                range.setStart(firstBlock, 0);
                                range.collapse(true);
                                sel.removeAllRanges();
                                sel.addRange(range);
                            }
                        } catch (e) { /* ignore */ }
                    }
                }
            });
        }, 400);
    }

    function closeSidePanel() {
        restoreHeaderActionsFromTranslation();
        sidePanelPreTranslationState = null;
        // viewer sidepanel との入れ替えで閉じた（outliner 側の操作で開いた）ときは元ノードへ戻さない。
        // ✗ / Esc で閉じたときだけ戻す（viewer-side-panel.js が data-close-reason="replaced" を付ける）
        if (sidePanelEl && sidePanelEl.dataset.closeReason === 'replaced') {
            delete sidePanelEl.dataset.closeReason;
            sidePanelOriginNodeId = null;
        }
        if (sidePanelEl) { sidePanelEl.classList.remove('open'); }
        // sprint 20260724-042927: overlay 廃止（remove('open') 不要）。
        setTimeout(function() { closeSidePanelImmediate(); }, 200);
    }

    // v10: If a translation panel is currently shown, restore the default header action
    // buttons (undo/redo/translateLang/...) before the panel is destroyed. Otherwise the
    // next openSidePanel() would reuse the same DOM with only the "← Back" button left.
    function restoreHeaderActionsFromTranslation() {
        // TASK-03 (sprint 20260803-013547): 翻訳ビューが隠した app link / open-tab を close 経路でも復元する。
        // pre-translation state の有無に依存させない（translateResult 直接受信で state 無しの翻訳ビューもある）。
        var inAppBtn = document.querySelector('.side-panel-copy-inapp-link');
        if (inAppBtn) {
            inAppBtn.style.display = document.querySelector('.notes-layout') ? '' : 'none';
        }
        var openTabBtn = document.querySelector('.side-panel-open-tab');
        if (openTabBtn) { openTabBtn.style.display = ''; }
        if (!sidePanelPreTranslationState || !sidePanelPreTranslationState.actionsHtml) return;
        if (!sidePanelEl) return;
        var header = sidePanelEl.querySelector('.side-panel-header');
        if (!header) return;
        var actions = header.querySelector('.side-panel-header-actions');
        if (actions) {
            actions.innerHTML = sidePanelPreTranslationState.actionsHtml;
        }
        // FR-SPM-01: 復元直後に overflow 格納状態を再計算
        if (window.SidePanelOverflow) { window.SidePanelOverflow.recalc(); }
    }

    function closeSidePanelImmediate(isSwitch) {
        // BUG-FIX (sidepanel back/forward が動かない):
        //   isSwitch=true (=openSidePanel が別 MD に切替) の時は notifySidePanelClosed を発火しない。
        //   発火すると extension が SidePanelManager.handleClose → clearNavigationHistory を実行し、
        //   handleOpenLink で push されたばかりの back stack が消える。
        restoreHeaderActionsFromTranslation();
        sidePanelPreTranslationState = null;
        if (!isSwitch) {
            if (sidePanelEl) { sidePanelEl.style.display = 'none'; }
            // sprint 20260724-042927: overlay 廃止（display:none 不要）。
        }
        if (sidePanelExpanded) {
            if (sidePanelEl) { sidePanelEl.classList.remove('expanded'); }
            sidePanelExpanded = false;
            var expandBtn = document.querySelector('.side-panel-expand');
            if (expandBtn) { expandBtn.classList.remove('active'); }
        }
        if (sidePanelInstance) {
            sidePanelInstance.destroy();
            sidePanelInstance = null;
        }
        sidePanelHostBridge = null;
        if (sidePanelIframeContainer) { sidePanelIframeContainer.innerHTML = ''; }
        if (!isSwitch) {
            sidePanelFilePath = null;
            // sprint 20260724-042927 (FR-SPC-05): 実 close の瞬間にアクティブタブの sidePanel 状態を閉に追随。
            //   isSwitch=true（別 md 切替）は実 close でないので呼ばない（#3c）。
            _syncActiveTabSidePanel({ open: false, filePath: null, scrollTop: 0 });
            host.notifySidePanelClosed();
            if (sidePanelOriginNodeId) {
                focusOriginNode(sidePanelOriginNodeId);
                sidePanelOriginNodeId = null;
            }
        }
        // else: サイドパネルを開いた経緯が不明な場合（検索ジャンプ等）は
        // 現在のフォーカスを保持する。先頭ノードへ戻すと検索結果からの
        // ジャンプ位置が失われるため。
    }

    // sidepanel（md / viewer）を ✗ / Esc で閉じたとき、開いた元ノードへカーソルを戻す
    function focusOriginNode(originId) {
        if (VIEW_MODE === 'mindmap') {
            // mindmap は focusNode（.outliner-node 前提）が効かない。focusedNodeId + renderTree で
            // is-focused クラスを付けるだけでは keydown が届かない（treeEl 配線のキー処理は
            // .mindmap-node-text に real DOM focus が無いと発火しない）。renderTree 後に
            // origin node の text 要素へ実 focus を当て、↑↓/Enter を即受け付けられるようにする。
            if (model && model.getNode && model.getNode(originId)) {
                focusedNodeId = originId;
                renderTree();
                var mmText = treeEl.querySelector('.mindmap-node-text[data-node-id="' + originId + '"]');
                if (mmText) {
                    mmText.setAttribute('contenteditable', 'true'); // committed active（編集開始はしない）
                    mmText.classList.remove('is-editing');
                    try { mmText.focus({ preventScroll: true }); } catch (e) { mmText.focus(); }
                }
            }
        } else {
            focusNode(originId);
        }
    }

    // viewer sidepanel の close 通知（viewer-side-panel.js）。✗ / Esc のときだけ元ノードへ戻す。
    // md や別ファイルを開いたことによる close では何もしない（元ノードは忘れる）
    window.addEventListener('fractal:viewerPanelClosed', function(e) {
        var originId = viewerOriginNodeId;
        viewerOriginNodeId = null;
        if (!e.detail || !e.detail.byUser || !originId || !model || !model.getNode || !model.getNode(originId)) { return; }
        focusOriginNode(originId);
        e.preventDefault();
    });

    function renderSidePanelToc(toc) {
        if (!sidePanelTocEl) { return; }
        var escapeHtml = window.__editorUtils ? window.__editorUtils.escapeHtml : function(s) { return s; };
        // 仕様: heading が無くても outline は default ON で表示する。
        if (toc && toc.length > 0) {
            sidePanelTocEl.innerHTML = toc.map(function(item, i) {
                return '<a class="side-panel-toc-item" data-level="' + item.level +
                    '" data-heading-index="' + i +
                    '" data-anchor="' + escapeHtml(item.anchor) + '" title="' + escapeHtml(item.text) + '">' +
                    escapeHtml(item.text) + '</a>';
            }).join('');
            bindSidePanelTocClicks();
        } else {
            sidePanelTocEl.innerHTML = '<div class="side-panel-toc-empty" style="padding:12px 16px;color:var(--fr-color-text-tertiary,#888);font-size:12px;font-style:italic;">' +
                escapeHtml(i18n.outlineEmpty || 'No headings') + '</div>';
        }
        if (sidePanelTocVisible) { openSidePanelSidebar(); }
    }

    function bindSidePanelTocClicks() {
        if (!sidePanelTocEl) { return; }
        sidePanelTocEl.querySelectorAll('.side-panel-toc-item').forEach(function(item) {
            item.addEventListener('click', function() {
                var anchor = item.dataset.anchor;
                var headingIndex = item.dataset.headingIndex;
                if (sidePanelHostBridge) {
                    sidePanelHostBridge._sendMessage({
                        type: 'scrollToAnchor',
                        anchor: anchor,
                        headingIndex: headingIndex != null ? parseInt(headingIndex, 10) : undefined,
                    });
                }
                sidePanelTocEl.querySelectorAll('.side-panel-toc-item').forEach(function(i) {
                    i.classList.remove('active');
                });
                item.classList.add('active');
            });
        });
    }

    // FR-TH-04: page node の text 確定 → 添付 page md の先頭 H1 を text に同期。
    // page node（isPage + pageId）のときだけ host へ送る。冪等: text 未変化なら送らない。
    // md→node 反映中（_applyingH1ToNode）は送らない（双方向連鎖ガード, FR-TH-07）。
    function syncPageH1FromNodeText(nodeId) {
        if (_applyingH1ToNode) { return; }
        var node = model.getNode(nodeId);
        if (!node) { return; }
        // spec 20261208-1235-canvas-as-attachment（レビュー F5）: キャンバスのノードは、同じ時（文字の確定）にそのキャンバスの題を同じ規則
        // （先頭の行）で変える（page の H1 と同じ — ツリー・md へ動かしたとき・タブ・Recent・リンクカードの題がノードの文字と同じになる）
        var canvasIdForTitle = !(node.isPage && node.pageId) ? OutlinerModel.canvasIdOf(node) : null;
        if (canvasIdForTitle) {
            var ctext = String(node.text || '').split('\n')[0].trim();
            if (ctext && host && typeof host.syncNodeTextToCanvasTitle === 'function') { host.syncNodeTextToCanvasTitle(canvasIdForTitle, ctext); }
            return;
        }
        if (!node.isPage || !node.pageId) { return; }
        // FR-SE-04: H1 は 1 行しか表現できないため、text の先頭行のみを送る（先頭行同期）。
        // 改行入り text をそのまま送ると setFirstH1 が H1 行を破壊する。
        var text = String(node.text || '').split('\n')[0].trim();
        if (!text) { return; }
        if (host && typeof host.syncNodeTextToPageH1 === 'function') {
            host.syncNodeTextToPageH1(node.pageId, text);
        }
    }

    // 見出しの中身（インラインの md）→ 見出しの文字（正典 MarkdownLinkParser.headingText — host の md-h1-utils.headingTextOf と
    // 同じ関数。md の見出しは書式ごと保存するので、文字を使う所はこれで太字・リンク・コード・文字色・画像の印を外す）
    function mdHeadingText(inline) {
        if (typeof MarkdownLinkParser !== 'undefined' && MarkdownLinkParser.headingText) {
            return MarkdownLinkParser.headingText(inline);
        }
        return String(inline || '').trim();
    }

    // FR-TH-05 (★review it.2): H1 テキスト抽出を md-h1-utils.parseAtxH1Text と同一ポリシーにする。
    // 末尾の閉じ `#` 列は「直前に空白がある時だけ」剥がす（`# C#`→`C#` 保持 / `# Title #`→`Title` 剥がし）。
    // 書式の印も外した見出しの文字を返す（md-h1-utils と同じ — node の文字に印を混ぜない）。
    // host（md-h1-utils）と webview で同一入力→同一結果にし、双方向同期で値がブレないようにする。
    function parseH1TextCommonMark(headingBody) {
        var text = String(headingBody).replace(/\r$/, '').replace(/[ \t]+$/, '');
        var closing = text.match(/^(.*?)[ \t]+#+$/);
        if (closing) { text = closing[1]; }
        return mdHeadingText(text.replace(/[ \t]+$/, '').replace(/^[ \t]+/, ''));
    }

    // node の文字の先頭行が H1 の文字と同じか（md-h1-utils.titleMatchesHeadingText と同じ規則）。書式だけが違う・
    // node の文字をそのまま H1 に書いた形（node `**重要** 会議` → `# **重要** 会議`）なら同じ = node の文字と書式を書き換えない
    function nodeLineMatchesH1Text(line, h1Text) {
        return line === h1Text || mdHeadingText(line) === h1Text;
    }

    function updateSidePanelTocFromMarkdown(markdown) {
        var toc = [];
        var firstH1 = null;
        var lines = markdown.split('\n');
        var inCodeBlock = false;
        for (var k = 0; k < lines.length; k++) {
            var line = lines[k];
            if (line.startsWith('```')) { inCodeBlock = !inCodeBlock; continue; }
            if (inCodeBlock) { continue; }
            var match = line.match(/^(#{1,6})\s+(.+)$/);
            if (match) {
                // TOC 表示は見出しの文字（書式の印を外す — toc-utils.ts extractToc と同じ正典）。
                // firstH1（node 同期用）は CommonMark ポリシーで抽出（閉じ # も外す）。
                var text = mdHeadingText(match[2]);
                if (firstH1 === null && match[1].length === 1) { firstH1 = parseH1TextCommonMark(match[2]); }
                var anchor = text.toLowerCase()
                    // FR-MLG-01: toc-utils.ts extractToc とミラー（4 サイト対称 — 片側更新禁止）
                    .replace(/[^\p{L}\p{N}_\s\-]/gu, '')
                    .replace(/\s+/g, '-');
                toc.push({ level: match[1].length, text: text, anchor: anchor });
            }
        }
        // FR-TH-05/06: sidepanel md（outliner node 由来）の先頭 H1 → 呼び出し元 node の text に反映。
        // origin=構造逆引き（ADRL-0001）: 今開いている md の basename=pageId が現 .out の node に一致する時だけ。
        // リンク/履歴/検索/外部 md は findNodeByPageId が null で自然に弾かれる（FR-TH-06）。
        // 文字の無い H1（画像だけ等）は H1 が無いのと同じ扱い（node の文字を空にしない — host の syncTitleFromH1 と同じ）。
        if (firstH1 !== null && firstH1 !== '' && sidePanelFilePath && firstH1 !== _lastSidePanelH1) {
            _lastSidePanelH1 = firstH1;
            var pageId = basenameNoExt(sidePanelFilePath);
            var node = model.findNodeByPageId(pageId);
            // FR-SE-04: 先頭行同期 — H1 は node.text の先頭行だけを置換し、
            // 2 行目以降（Shift+Enter の継続行）は保持する。比較も先頭行同士で行う。
            var curText = node ? String(node.text || '') : '';
            var nlIdx = curText.indexOf('\n');
            var curFirstLine = nlIdx >= 0 ? curText.slice(0, nlIdx) : curText;
            if (node && !nodeLineMatchesH1Text(curFirstLine, firstH1)) {
                var nextText = nlIdx >= 0 ? firstH1 + curText.slice(nlIdx) : firstH1;
                _applyingH1ToNode = true; // FR-TH-07: この間 node→md 送信をスキップ
                try {
                    model.updateText(node.id, nextText);
                    renderTree();
                    scheduleSyncToHost();
                } finally {
                    _applyingH1ToNode = false;
                }
            }
        }
        if (!sidePanelTocEl) { return; }
        renderSidePanelToc(toc);
    }

    // sidePanelFilePath の basename から拡張子を除いた pageId を返す。
    function basenameNoExt(filePath) {
        if (!filePath) { return ''; }
        var base = String(filePath).replace(/\\/g, '/').split('/').pop() || '';
        var dot = base.lastIndexOf('.');
        return dot > 0 ? base.slice(0, dot) : base;
    }

    function setupSidePanelImageDir() {
        if (sidePanelImageDirBtn) {
            sidePanelImageDirBtn.onclick = function() {
                if (sidePanelHostBridge) { sidePanelHostBridge.requestSetImageDir(); }
            };
        }
        host.getSidePanelImageDir(sidePanelFilePath);
    }

    function updateSidePanelImageDir(displayPath, source) {
        if (sidePanelImageDirPath) {
            sidePanelImageDirPath.textContent = displayPath || '';
            sidePanelImageDirPath.title = displayPath || '';
        }
        if (sidePanelImageDirSource) {
            var labels = {
                file: i18n.imageDirSourceFile || 'File',
                settings: i18n.imageDirSourceSettings || 'Settings',
                'default': i18n.imageDirSourceDefault || 'Default'
            };
            sidePanelImageDirSource.textContent = labels[source] || source || '';
        }
    }

    function updateSidePanelFileDir(displayPath, source) {
        if (sidePanelFileDirPath) {
            sidePanelFileDirPath.textContent = displayPath || '';
            sidePanelFileDirPath.title = displayPath || '';
        }
        if (sidePanelFileDirSource) {
            var labels = {
                file: i18n.fileDirSourceFile || 'File',
                settings: i18n.fileDirSourceSettings || 'Settings',
                'default': i18n.fileDirSourceDefault || 'Default'
            };
            sidePanelFileDirSource.textContent = labels[source] || source || '';
        }
    }

    function openSidePanelSidebar() {
        if (sidePanelSidebar) { sidePanelSidebar.classList.add('visible'); }
        if (sidePanelOpenOutlineBtn) { sidePanelOpenOutlineBtn.classList.add('hidden'); }
    }

    function closeSidePanelSidebar() {
        if (sidePanelSidebar) { sidePanelSidebar.classList.remove('visible'); }
        if (sidePanelOpenOutlineBtn) { sidePanelOpenOutlineBtn.classList.remove('hidden'); }
    }

    // --- 外部変更の編集中ガード ---

    function markActivelyEditing() {
        isActivelyEditing = true;
        clearTimeout(editingIdleTimer);
        editingIdleTimer = setTimeout(function() {
            isActivelyEditing = false;
            applyQueuedExternalUpdate();
        }, EDITING_IDLE_TIMEOUT);
    }

    function applyExternalUpdate(data) {
        var savedFocus = focusedNodeId;

        // 画面は今の表示モードのまま（入ってきた viewMode・目盛りは取り込まない — undo と同じ。keepViewSettings）
        model = keepViewSettings(new OutlinerModel(data));
        searchEngine = new OutlinerSearch.SearchEngine(model);
        // TBE-03 / TASK-A6 シナリオ C: rawDataExtras を必ず再構築する。
        // (Table editor が columns 等を変更 → external update の時点で新 snapshot に合わせる)
        rawDataExtras = captureRawDataExtras(data);
        pageDir = data.pageDir || null;
        // Notes mode は note-level 値を維持。Standalone は .out から復元。
        if (isNotesMode()) {
            if (typeof window.__noteSidePanelWidth === 'number' && window.__noteSidePanelWidth > 0) {
                sidePanelWidthSetting = window.__noteSidePanelWidth;
            } else {
                sidePanelWidthSetting = data.sidePanelWidth || null;
            }
            if (typeof window.__noteSidePanelOutlineWidth === 'number' && window.__noteSidePanelOutlineWidth > 0) {
                sidePanelOutlineWidthSetting = window.__noteSidePanelOutlineWidth;
            } else {
                sidePanelOutlineWidthSetting = data.sidePanelOutlineWidth || null;
            }
        } else {
            sidePanelWidthSetting = data.sidePanelWidth || null;
            sidePanelOutlineWidthSetting = data.sidePanelOutlineWidth || null;
        }
        pinnedTags = data.pinnedTags || [];
        // isDailyNotes は変更しない（外部変更はファイル切替ではない）
        // currentScope も変更しない（スコープ保持）

        updatePinnedTagBar();
        updateTaskModeButtons();

        if (pageTitleInput && document.activeElement !== pageTitleInput) {
            pageTitleInput.value = model.title || '';
        }

        renderTree();

        // フォーカス復元: focusNode() は textEl.focus() を呼ぶためVSCodeが
        // このパネルをアクティブにしてしまう。外部変更時はCSSクラスのみ設定し
        // DOMフォーカスは奪わない。
        if (savedFocus && model.getNode(savedFocus)) {
            setFocusedNode(savedFocus);
        }
        // 初期ベースライン（undoStackには入れない → ボタンdisabled）
        saveBaseline();
        // v0.207.40: 外部変更で model = disk と一致したので flushSync baseline 更新
        lastSentJson = serializeForSave();
        // spec 20261211-1033: 列が外で変わったかもしれない（逆向きの列を足した等）— つながりを確かめ直し、古い形の列を移す
        dbRelOnModelLoaded(false);
    }

    function applyQueuedExternalUpdate() {
        if (queuedExternalUpdate === null) return;
        var q = queuedExternalUpdate;
        queuedExternalUpdate = null;
        if (q.base === undefined || !getExternalMerge()) {
            applyExternalUpdate(q.data);
            return;
        }
        applyMergedExternalUpdate(q);
    }

    // --- AC-6: 外部変更の 3-way 取り込み（src/shared/external-merge.js が正典） ---

    function getExternalMerge() {
        return (typeof window !== 'undefined' && window.ExternalMerge) ? window.ExternalMerge : null;
    }

    function parseJsonOrNull(s) {
        if (typeof s !== 'string') return null;
        try { return JSON.parse(s); } catch (e) { return null; }
    }

    /** host の基準（externalBase）を、画面にとっての基準に読み替える */
    function effectiveExternalBase(baseStr) {
        // 取り込み待ちの外部変更の上にさらに外部変更が来た → 画面の基準は最初のもののまま
        if (queuedExternalUpdate && queuedExternalUpdate.base !== undefined && baseStr === queuedExternalUpdate.content) {
            return queuedExternalUpdate.base;
        }
        // host の基準 = 入力中に送った「外部の変更を重ねた内容」→ 画面の基準はそのときのモデル
        if (lastSyncPair && baseStr === lastSyncPair.sent) {
            return lastSyncPair.ours;
        }
        return baseStr;
    }

    /** 画面のモデル（ours）に外部変更（q.data・基準 q.base）を重ねた .out データ */
    function mergeQueuedExternal(q, oursData) {
        var em = getExternalMerge();
        var baseData = parseJsonOrNull(q.base);
        if (!em || !baseData) return q.data;
        return em.mergeOutData(baseData, oursData, q.data).data;
    }

    function handleExternalOutUpdate(msg) {
        var content = (typeof msg.externalContent === 'string') ? msg.externalContent : JSON.stringify(msg.data, null, 2);
        var base = effectiveExternalBase(msg.externalBase);
        queuedExternalUpdate = { data: msg.data, content: content, base: base };
        // 入力中は画面を書き換えない（caret / IME を壊さない）。送る内容には syncToHostImmediate で重ねる
        if (isActivelyEditing) return;
        applyQueuedExternalUpdate();
    }

    function applyMergedExternalUpdate(q) {
        var em = getExternalMerge();
        var oursJson = serializeForSave();
        var ours = parseJsonOrNull(oursJson) || {};
        var merged = mergeQueuedExternal(q, ours);
        // 画面が既に同じ（自分の書き込みのはね返り等）→ 何もしない（再描画も undo の消去もしない）
        if (em.sameOutData(merged, ours)) {
            lastSyncPair = { sent: q.content, ours: oursJson };
            return;
        }
        // 画面の未送信の編集が入ったかは取り込む前に決める（取り込むと model が merged のノードを共有し、保存の書き直し — 自動の親の
        // 日付・印 — spec 20261211-1109 D1 — が merged も書き換える。それを「画面の編集」と取り違えて、何も編集していないのに書き戻さない）
        var hasOurs = !em.sameOutData(merged, q.data);
        applyExternalUpdate(merged);
        var after = serializeForSave();
        if (hasOurs) {
            // 画面の未送信の編集が入った → 合成した内容を disk へ
            syncToHostImmediate();
        } else {
            lastSyncPair = { sent: q.content, ours: after };
        }
    }

    // --- ホスト通信 ---

    /** opts.composing = IME の変換中の入力（ガントチャートの欄は合わせない — 確定の compositionend でもう一度呼ばれる） */
    function scheduleSyncToHost(opts) {
        markActivelyEditing();
        // spec 20261210-1832: 表のセルで日付・文字などを変えた（表ごとは描き直さない操作）ら、ガントチャートの欄も合わせる
        // （次の画面の更新で 1 回。変わった分だけ — 文字だけならそのバーの文字だけ書き換える）
        if (!(opts && opts.composing === true) && typeof OutlinerGantt !== 'undefined' && OutlinerGantt.isActive()) { OutlinerGantt.requestRefresh(); }
        clearTimeout(syncDebounceTimer);
        syncDebounceTimer = setTimeout(function() {
            syncToHostImmediate();
        }, SYNC_DEBOUNCE_MS);
    }

    /** FR-OIF-02: importFolderResult の階層 entries を node 木として再現する（DOM-FolderImportNodes）。
     *
     *  entries = [{kind:'dir', name, children} | {kind:'md', name, pageId} | {kind:'file', name, filePath}]
     *  - dir  → 通常 node（text = フォルダ名）+ children を再帰で子に積む
     *  - md   → md 添付 node（isPage/pageId・text = 拡張子を落としたファイル名）
     *  - file → ファイル添付 node（filePath・text = ファイル名）
     *  挿入は「対象 node の子末尾」。addNode(parentId, null) が末尾 append（outliner-model.js:199）で、
     *  parentId=null は root 末尾になるため targetNodeId 無しもそのまま扱える。
     *  saveSnapshot は呼び出し側で 1 回だけ（undo 1 回で木ごと戻る — NFR-OIF-01）。
     *  戻り値 = 最後に作った node の id（focus 用・1 つも作らなければ null）。 */
    /**
     * FR-OIF-02 / FR-SND-01: import / send-to の entry から node の kind 属性を設定する。
     *
     * 🔴 **3 箇所で同じ 3 行を書かない**（reviewer iteration 2 QUAL2-1b）:
     * `applyFolderImportResult` の `addEntries` / `applySendToOutlinerResult` の子再帰 /
     * 同関数のトップレベルループが同一の代入をしていた（`diff` で byte 一致を実測）。
     * 本 sprint は `menu-placement.js` / `batch-payload.js` の冒頭で「同型の字面コピーは
     * 片方だけ fix が入って drift する」と 2 度警告しているので、その方針に揃える。
     *
     * `isPage` と `filePath` は**相互排他**（この関数が唯一の設定点なので破れない）。
     */
    function applyEntryKindToNode(node, entry) {
        if (entry.kind === 'md') {
            node.isPage = true;
            node.pageId = entry.pageId;
            node.filePath = null;
        } else if (entry.kind === 'file') {
            node.isPage = false;
            node.pageId = null;
            node.filePath = entry.filePath;
        }
        return node;
    }

    function applyFolderImportResult(targetNodeId, entries) {
        var lastId = null;
        var targetNode = targetNodeId ? model.getNode(targetNodeId) : null;
        // 折りたたみ中の node に入れると取り込み結果が見えない（dropFilesResult の child 分岐と同方針）
        if (targetNode && targetNode.collapsed) { targetNode.collapsed = false; }

        // 🔴 属性設定は共有 `applyEntryKindToNode` に寄せる（reviewer iteration 2 QUAL2-1b）
        var addEntries = function(parentId, list) {
            for (var i = 0; i < list.length; i++) {
                var e = list[i];
                if (!e || !e.kind) { continue; }
                var text = (e.kind === 'md') ? String(e.name || '').replace(/\.md$/i, '') : (e.name || '');
                var node = applyEntryKindToNode(model.addNode(parentId, null, text), e);
                lastId = node.id;
                if (e.kind === 'dir') { addEntries(node.id, e.children || []); }
            }
        };
        addEntries(targetNode ? targetNode.id : null, entries);
        return lastId;
    }

    /**
     * FR-SND-01/02 (§6-1 段 5/6): 「Outliner に送る」の結果を **root 先頭**へ挿入する。
     *
     * 🔴 **`addNodeAtStart` を N 回呼んではいけない**（呼ぶたび先頭に積まれるので**順序が反転する**）。
     * 1 件目だけ `addNodeAtStart(null, text)` で先頭に作り、2 件目以降は
     * `addNode(null, 直前に作った id)` で後ろへ繋ぐ（反転バグを構造的に排除）。
     *
     * 子（dir 配下）は従来の `applyFolderImportResult` と同じ「末尾 append」でよい
     * （親を先頭に置いた時点で全体の位置は決まっている）。
     *
     * @returns 最後に作った node の id（focus 用）
     */
    /**
     * 2026-09-05 FR-DFI-01: Import folder の entries を **drop 位置**へ挿入する（dropFilesResult と同じ位置規約）。
     * - 'before' → target の直前 / 'after' → target の直後 / 'child' → target の子先頭 / 'root-end' or target 無し → root 末尾
     * - 2 件目以降は直前に作った node の後ろ（順序反転を作らない = applySendToOutlinerResult と同型）
     * - 子（dir 配下）は末尾 append（親の位置で全体が決まる）。属性設定は共有 applyEntryKindToNode
     */
    function applyFolderImportResultAt(targetNodeId, position, entries) {
        var lastId = null;
        var prevTopId = null;
        var addChildren = function(parentId, list) {
            for (var i = 0; i < list.length; i++) {
                var e = list[i];
                if (!e || !e.kind) { continue; }
                var text = (e.kind === 'md') ? String(e.name || '').replace(/\.md$/i, '') : (e.name || '');
                var node = applyEntryKindToNode(model.addNode(parentId, null, text), e);
                lastId = node.id;
                if (e.kind === 'dir') { addChildren(node.id, e.children || []); }
            }
        };
        var target = targetNodeId ? model.getNode(targetNodeId) : null;
        if (target && position === 'child' && target.collapsed) { target.collapsed = false; }
        for (var i = 0; i < entries.length; i++) {
            var e = entries[i];
            if (!e || !e.kind) { continue; }
            var text = (e.kind === 'md') ? String(e.name || '').replace(/\.md$/i, '') : (e.name || '');
            var top;
            if (prevTopId !== null) {
                top = model.addNode(model.getNode(prevTopId).parentId, prevTopId, text);
            } else if (!target || position === 'root-end') {
                var lastRoot = model.rootIds.length > 0 ? model.rootIds[model.rootIds.length - 1] : null;
                top = model.addNode(null, lastRoot, text);
            } else if (position === 'before') {
                top = model.addNodeBefore(target.parentId, target.id, text);
            } else if (position === 'child') {
                top = model.addNodeAtStart(target.id, text);
            } else {   // 'after'
                top = model.addNode(target.parentId, target.id, text);
            }
            prevTopId = top.id;
            lastId = top.id;
            applyEntryKindToNode(top, e);
            if (e.kind === 'dir') { addChildren(top.id, e.children || []); }
        }
        return lastId;
    }

    function applySendToOutlinerResult(entries) {
        var lastId = null;
        var prevTopId = null;   // 直前に作った **root 直下** node の id

        // 🔴 `applyFolderImportResult` の子再帰と**同一の動作**なので同じ形で書く
        //（属性設定は共有 `applyEntryKindToNode`。reviewer iteration 2 QUAL2-1b）
        var addChildren = function(parentId, list) {
            for (var i = 0; i < list.length; i++) {
                var e = list[i];
                if (!e || !e.kind) { continue; }
                var text = (e.kind === 'md') ? String(e.name || '').replace(/\.md$/i, '') : (e.name || '');
                var node = applyEntryKindToNode(model.addNode(parentId, null, text), e);
                lastId = node.id;
                if (e.kind === 'dir') { addChildren(node.id, e.children || []); }
            }
        };

        for (var i = 0; i < entries.length; i++) {
            var e = entries[i];
            if (!e || !e.kind) { continue; }
            var text = (e.kind === 'md') ? String(e.name || '').replace(/\.md$/i, '') : (e.name || '');
            // ★ 1 件目 = 先頭 / 2 件目以降 = 直前の後ろ（addNodeAtStart の N 回呼びは順序反転）
            var top = (prevTopId === null)
                ? model.addNodeAtStart(null, text)
                : model.addNode(null, prevTopId, text);
            prevTopId = top.id;
            lastId = top.id;
            applyEntryKindToNode(top, e);   // 3 回目の複製を作らない（QUAL2-1b）
            if (e.kind === 'dir') { addChildren(top.id, e.children || []); }
        }
        return lastId;
    }

    /** v0.207.40: 現状の model state + 環境設定を 1 つの JSON 文字列に serialize するヘルパー。
     *  syncToHostImmediate の送信内容と完全一致するので、flushSync の content-based skip 判定にも使える。 */
    function serializeForSave() {
        if (!model) return '';
        var data = model.serialize();
        data.searchFocusMode = searchFocusMode;
        if (pageDir) { data.pageDir = pageDir; }
        if (imageDir) { data.imageDir = imageDir; }
        if (fileDir) { data.fileDir = fileDir; }
        // Notes mode: 幅は outline.note (note-level) で管理するため .out には書かない。
        // Standalone: 幅は .out に書く (従来通り)。
        if (!isNotesMode()) {
            if (sidePanelWidthSetting) { data.sidePanelWidth = sidePanelWidthSetting; }
            if (sidePanelOutlineWidthSetting) { data.sidePanelOutlineWidth = sidePanelOutlineWidthSetting; }
        }
        if (pinnedTags && pinnedTags.length > 0) { data.pinnedTags = pinnedTags; }
        // TBE-03 / TASK-A6: 未知 top-level fields (columns 等) を passthrough。
        // 既知 fields と被るキーは上書きしない (rawDataExtras はあくまで未知 fields の保持領域)。
        for (var rk in rawDataExtras) {
            if (Object.prototype.hasOwnProperty.call(rawDataExtras, rk) && !(rk in data)) {
                data[rk] = rawDataExtras[rk];
            }
        }
        return JSON.stringify(data, null, 2);
    }

    function syncToHostImmediate() {
        clearTimeout(syncDebounceTimer);
        syncDebounceTimer = null;
        var jsonString = serializeForSave();
        // AC-6: 取り込み待ちの外部変更がある（入力中）→ 画面のモデルをそのまま送ると外部の変更を消す。
        // 外部の変更を重ねた内容を送る（画面は idle / blur で取り込む）
        var oursData = (queuedExternalUpdate && queuedExternalUpdate.base !== undefined && getExternalMerge())
            ? parseJsonOrNull(jsonString) : null;
        if (oursData) {
            var mergedJson = JSON.stringify(mergeQueuedExternal(queuedExternalUpdate, oursData), null, 2);
            host.syncData(mergedJson);
            lastSyncPair = { sent: mergedJson, ours: jsonString };
        } else {
            host.syncData(jsonString);
            lastSyncPair = { sent: jsonString, ours: jsonString };
        }
        lastSentJson = jsonString;  // v0.207.40: 送った内容を記録 (= host が disk に書く予定の内容)
        scheduleDbLinkSelfRefresh();   // spec 20261207-1302: 自分自身が相手の DB リンク列は、画面の文字が変わったら表示も合わせる
    }

    // --- 固定タグバー & Daily Notes ナビバー (統合) ---

    function updatePinnedTagBar() {
        // pinned-nav-bar は header redesign で廃止。pinned tags 機能も削除済。
        // 残存責務は daily-nav-area の表示制御のみ。
        var dailyArea = document.querySelector('.outliner-daily-nav-area');
        if (dailyArea) {
            dailyArea.style.display = isDailyNotes ? 'flex' : 'none';
        }

        // 旧 tagsArea は DOM に存在しないが、念のためクリア (互換)
        var tagsArea = document.querySelector('.outliner-pinned-tags-area');
        if (tagsArea) tagsArea.innerHTML = '';
    }

    /** 検索テキスト内にタグがトークンとして含まれているか判定 */
    function isTagInSearchText(text, tag) {
        if (!text || !tag) return false;
        var tokens = text.split(/\s+/);
        for (var i = 0; i < tokens.length; i++) {
            if (tokens[i] === tag) return true;
        }
        return false;
    }

    /** 検索テキストからタグトークンを除去（前後のスペースも整理） */
    function removeTagFromSearchText(text, tag) {
        if (!text || !tag) return '';
        var tokens = text.split(/\s+/);
        var result = [];
        for (var i = 0; i < tokens.length; i++) {
            if (tokens[i] !== tag) {
                result.push(tokens[i]);
            }
        }
        return result.join(' ');
    }

    function handlePinnedTagClick(e) {
        var tag = e.currentTarget.dataset.tag;

        pushNavState();
        isNavigating = true;

        var currentText = searchInput ? searchInput.value.trim() : '';
        var isActive = isTagInSearchText(currentText, tag);

        if (isActive) {
            // OFF: 検索テキストからタグを除去
            var newText = removeTagFromSearchText(currentText, tag);
            searchInput.value = newText;
            if (newText.trim()) {
                executeSearch();
            } else {
                clearSearch();
            }
        } else {
            // ON: scope out + フォーカスモード + タグ追記
            if (currentScope.type === 'subtree') {
                currentScope = { type: 'document' };
                updateBreadcrumb();
            }
            if (!searchFocusMode) {
                searchFocusMode = true;
                updateSearchModeButton();
            }
            if (currentText) {
                searchInput.value = currentText + ' ' + tag;
            } else {
                searchInput.value = tag;
            }
            executeSearch();
        }

        updatePinnedTagBar();
        updateSearchClearButton();
        isNavigating = false;
        updateNavButtons();
    }

    function setupPinnedSettingsButton() {
        var pinnedSettingsBtn = document.querySelector('.outliner-pinned-settings-btn');
        if (pinnedSettingsBtn) {
            pinnedSettingsBtn.addEventListener('mousedown', function(e) { e.preventDefault(); });
            pinnedSettingsBtn.addEventListener('click', function() {
                openPinnedTagsDialog();
            });
        }
    }

    function setupDailyNavBar() {
        // header redesign で daily-nav-area は search-bar 内に直接配置されている
        dailyNavBar = document.querySelector('.outliner-daily-nav-area');
        if (!dailyNavBar) return;

        var todayBtn = document.getElementById('dailyNavToday');
        var prevBtn = document.getElementById('dailyNavPrev');
        var nextBtn = document.getElementById('dailyNavNext');
        var calendarBtn = document.getElementById('dailyNavCalendar');
        var pickerEl = document.getElementById('dailyNavPicker');
        var pickerMonth = new Date();

        if (todayBtn) todayBtn.addEventListener('click', function() {
            dailyCurrentDate = null;
            host.postDailyNotes('notesOpenDailyNotes');
        });
        if (prevBtn) prevBtn.addEventListener('click', function() {
            host.postDailyNotes('notesNavigateDailyNotes', -1, dailyCurrentDate);
        });
        if (nextBtn) nextBtn.addEventListener('click', function() {
            host.postDailyNotes('notesNavigateDailyNotes', 1, dailyCurrentDate);
        });

        if (calendarBtn && pickerEl) {
            calendarBtn.addEventListener('click', function(e) {
                e.stopPropagation();
                pickerEl.style.display = pickerEl.style.display === 'none' ? '' : 'none';
                if (pickerEl.style.display !== 'none') {
                    if (dailyCurrentDate) {
                        pickerMonth = new Date(dailyCurrentDate);
                    } else {
                        pickerMonth = new Date();
                    }
                    renderDailyPicker();
                }
            });

            document.addEventListener('click', function() {
                if (pickerEl) pickerEl.style.display = 'none';
            });
            pickerEl.addEventListener('click', function(e) { e.stopPropagation(); });

            var prevMonthBtn = document.getElementById('dailyPickerPrevMonth');
            var nextMonthBtn = document.getElementById('dailyPickerNextMonth');
            if (prevMonthBtn) prevMonthBtn.addEventListener('click', function() {
                pickerMonth.setMonth(pickerMonth.getMonth() - 1);
                renderDailyPicker();
            });
            if (nextMonthBtn) nextMonthBtn.addEventListener('click', function() {
                pickerMonth.setMonth(pickerMonth.getMonth() + 1);
                renderDailyPicker();
            });
        }

        function renderDailyPicker() {
            var titleEl = document.getElementById('dailyPickerTitle');
            var gridEl = document.getElementById('dailyPickerGrid');
            if (!titleEl || !gridEl) return;

            var y = pickerMonth.getFullYear();
            var m = pickerMonth.getMonth();
            titleEl.textContent = y + '-' + String(m + 1).padStart(2, '0');
            gridEl.innerHTML = '';

            var firstDay = new Date(y, m, 1).getDay();
            var daysInMonth = new Date(y, m + 1, 0).getDate();
            var today = new Date();

            for (var i = 0; i < firstDay; i++) {
                var empty = document.createElement('span');
                empty.className = 'outliner-daily-picker-empty';
                gridEl.appendChild(empty);
            }
            for (var d = 1; d <= daysInMonth; d++) {
                var cell = document.createElement('button');
                cell.className = 'outliner-daily-picker-day';
                cell.textContent = String(d);
                var dateStr = y + '-' + String(m + 1).padStart(2, '0') + '-' + String(d).padStart(2, '0');
                if (dateStr === dailyCurrentDate) cell.classList.add('selected');
                if (y === today.getFullYear() && m === today.getMonth() && d === today.getDate()) {
                    cell.classList.add('today');
                }
                cell.dataset.date = dateStr;
                cell.addEventListener('click', function() {
                    pickerEl.style.display = 'none';
                    host.postDailyNotes('notesNavigateToDate', this.dataset.date);
                });
                gridEl.appendChild(cell);
            }
        }
    }

    // FR-OS3-01 / D-08 / D-09: outliner-toolbar-s3-sync 関連
    // 左サイドパネル S3 sync（notes 全体 sync）中のロック/再描画。
    // ※ outliner ヘッダーの per-outliner sync ボタンは廃止したが、これらの受信ハンドラは
    //   左サイドパネル sync（runS3Operation / revertAndReinitNotePanel）が送出する
    //   sync-lock / sync-progress / sync-applied を処理するため残す。
    /**
     * texts = host の sync-lock の文（同期先の見出し — 「Google Drive と同期しています…」・案内・最初の段。i18n 済み）。無ければ HTML の文のまま
     * （2026-12-14: 前は見出しが HTML の「Syncing with S3…」決め打ちで、Google Drive の同期でも S3 と出た）
     */
    function enterSyncLock(texts) {
        // 編集中フラグ強制 false + timer clear
        isActivelyEditing = false;
        if (editingIdleTimer) { clearTimeout(editingIdleTimer); editingIdleTimer = null; }
        if (typeof syncDebounceTimer !== 'undefined' && syncDebounceTimer) {
            clearTimeout(syncDebounceTimer); syncDebounceTimer = null;
        }
        queuedExternalUpdate = null;
        var t = texts || {};
        var titleEl = document.querySelector('.outliner-s3-sync-overlay-title');
        var hintEl = document.querySelector('.outliner-s3-sync-overlay-hint');
        if (titleEl && typeof t.title === 'string' && t.title) { titleEl.textContent = t.title; }
        if (hintEl && typeof t.hint === 'string' && t.hint) { hintEl.textContent = t.hint; }
        document.body.classList.add('outliner-sync-locked');
        updateSyncOverlayPhase(typeof t.preparing === 'string' && t.preparing ? t.preparing : 'Preparing…');
    }

    function updateSyncOverlayPhase(message) {
        var el = document.querySelector('.outliner-s3-sync-overlay-phase');
        if (el) el.textContent = message || '';
    }

    function applySyncedData(newData) {
        // Notes ファイル切替 path と同等処理（listener teardown せず init 再呼び出ししない）
        if (newData) {
            // FR-OIP-01: updateData 経路と同じ stale mindmap listener 封鎖(冪等 destroy)
            if (VIEW_MODE === 'mindmap' && typeof MindmapRender !== 'undefined' && MindmapRender.destroy) {
                try { MindmapRender.destroy(); } catch (eD) { /* noop */ }
            }
            selectedImageInfo = null; // FR-MMI-01: stale 画像選択の対クリア
            // 同じファイルの中身の差し替え: 画面の表示モード・目盛りは今のまま（applyExternalUpdate と同じ。keepViewSettings）
            model = keepViewSettings(new OutlinerModel(newData));
            searchEngine = new OutlinerSearch.SearchEngine(model);
            rawDataExtras = captureRawDataExtras(newData);
            pageDir = newData.pageDir || null;
            pinnedTags = newData.pinnedTags || [];
            updatePinnedTagBar();
            navBackStack.length = 0;
            navForwardStack.length = 0;
            updateNavButtons();
            currentSearchResult = null;
            currentScope = { type: 'document' };
            updateBreadcrumb();
            renderTree();
            saveBaseline();
            // sync 後 model = disk と一致したので flushSync baseline 更新
            lastSentJson = serializeForSave();
        }
        try { if (typeof vscode !== 'undefined' && vscode && vscode.setState) vscode.setState(undefined); } catch (e) { /* ignore */ }
        document.body.classList.remove('outliner-sync-locked');
        isActivelyEditing = false;
    }

    // FR-RR-05: リソースアクセス範囲外フッターの表示/クリア（全 .fractal-resource-footer を更新）
    // count/samplePath があれば data-rrf-template を textContent で動的表示（XSS 回避で innerHTML 不使用）。
    function updateResourceAccessFooter(outOfRange, count, samplePath) {
        var footers = document.querySelectorAll('.fractal-resource-footer');
        for (var i = 0; i < footers.length; i++) {
            var footer = footers[i];
            if (outOfRange && count > 0) {
                footer.style.display = '';
                var msgEl = footer.querySelector('.rrf-msg');
                var tmpl = footer.getAttribute('data-rrf-template');
                if (msgEl && tmpl) {
                    // 関数置換で samplePath の $&/$1 等の特殊置換パターンによる意図せぬ展開を防ぐ。
                    msgEl.textContent = tmpl
                        .replace('{count}', function() { return String(count); })
                        .replace('{sample}', function() { return samplePath || ''; });
                }
            } else {
                footer.style.display = 'none';
            }
        }
    }

    // FR-RR-06: フッター「設定を開く」ボタン → host.openResourceRootsSettings()。
    // init が複数回呼ばれても listener を 1 回だけ登録する（_resourceRootsFooterWired）。
    // さらに notes モードは editor.js と outliner.js を同一 document に両ロードするため、
    // 共有グローバルフラグ window.__rrfClickWired で cross-script 二重登録も先勝ち 1 回に抑える。
    var _resourceRootsFooterWired = false;
    function setupResourceRootsFooter() {
        if (_resourceRootsFooterWired) return;
        if (window.__rrfClickWired) { _resourceRootsFooterWired = true; return; }
        _resourceRootsFooterWired = true;
        window.__rrfClickWired = true;
        document.addEventListener('click', function(e) {
            var btn = e.target && e.target.closest && e.target.closest('.rrf-open-settings');
            if (btn && host && typeof host.openResourceRootsSettings === 'function') {
                host.openResourceRootsSettings();
            }
        });
    }

    function setupHostMessages() {
        host.onMessage(function(msg) {
            switch (msg.type) {
                // FR-RR-05: リソースアクセス範囲外フッターの表示/クリア
                case 'resourceAccessStatus':
                    updateResourceAccessFooter(!!msg.outOfRange, msg.count || 0, msg.samplePath);
                    break;

                // 左サイドパネル S3 sync（notes 全体 sync）経路の webview lock / 再描画
                case 'sync-lock':
                    enterSyncLock(msg);
                    break;
                case 'sync-progress':
                    updateSyncOverlayPhase(msg.message || '');
                    break;
                case 'sync-applied':
                    applySyncedData(msg.data);
                    break;

                case 'updateNodeImages': {
                    // host が paste asset (copy/move) 完了後に新 images path を返してくる
                    if (!msg.nodeId) break;
                    var tNode = model.getNode(msg.nodeId);
                    if (!tNode) break;
                    tNode.images = Array.isArray(msg.newImages) ? msg.newImages.slice() : [];
                    renderTree();
                    scheduleSyncToHost();
                    break;
                }

                case 'updateNodePageId': {
                    // sprint 20260728-200503: host が stale cut メタを copy に矯正して
                    // 新 pageId を発行した際の postback（旧 pageId のままだとソース md を共有してしまう）
                    if (!msg.nodeId || !msg.newPageId) break;
                    var pgNode = model.getNode(msg.nodeId);
                    if (!pgNode) break;
                    pgNode.isPage = true;
                    pgNode.pageId = msg.newPageId;
                    renderTree();
                    scheduleSyncToHost();
                    break;
                }

                case 'canvasCreated': {
                    // spec 20261208-1235-canvas-as-attachment D6: host がキャンバスを作れなかった（ok=false）→ ノードから外す（無いファイルを指さない）
                    if (msg.ok || !msg.nodeId) break;
                    if (!model.getNode(msg.nodeId) || !OutlinerModel.canvasIdOf(model.getNode(msg.nodeId))) break;
                    model.removeCanvas(msg.nodeId);
                    renderTree();
                    scheduleSyncToHost();
                    break;
                }

                case 'updateNodeCanvasId': {
                    // spec 20261208-1235 D8: 貼り付けで host が決めたキャンバスの id（webview の id と違ったとき）。null = 元が無い・写せない → 外す
                    if (!msg.nodeId) break;
                    var ucNode = model.getNode(msg.nodeId);
                    if (!ucNode) break;
                    if (msg.newCanvasId && OutlinerModel.canvasIdOf({ canvasId: msg.newCanvasId })) {
                        ucNode.canvasId = String(msg.newCanvasId);
                    } else {
                        model.removeCanvas(msg.nodeId);
                    }
                    renderTree();
                    scheduleSyncToHost();
                    break;
                }

                case 'updateNodeFilePath': {
                    // host が file asset copy/move 完了後に新 filePath を返してくる
                    if (!msg.nodeId) break;
                    var fNode = model.getNode(msg.nodeId);
                    if (!fNode) break;
                    fNode.filePath = msg.newFilePath || null;
                    renderTree();
                    scheduleSyncToHost();
                    break;
                }

                case 'outlinerCutConsumed': {
                    // W9 / W11: この outliner の cut が md・ツリーへ移動として貼られた（host の Store で消費済み）。
                    // 以降の outliner への貼り付けは複製にする（cut のまま復元すると同じ page / 添付を 2 か所が持つ）
                    if (internalClipboard && internalClipboard.isCut &&
                        (typeof msg.plainText !== 'string' || internalClipboard.plainText === msg.plainText)) {
                        internalClipboard.isCut = false;
                        consumedCutCopyId = internalClipboard.copyId || null;
                    }
                    break;
                }

                case 'pasteMdIntoOutlinerResult': {
                    // FR-XP-02 (sprint 20260808-000219): host が md 行→node 変換 + asset 複製を
                    // 一括実行した確定 node 配列（単一 postback。placeholder 上書き不要）。
                    insertMdPasteNodes(msg.targetNodeId, msg.nodes || []);
                    break;
                }

                // spec 20261207-1302-outliner-db-link: DB リンク列の相手のノードの一覧・相手が変わった知らせ・列を作るときの相手の候補
                case 'outlinerDbLinkResolved':
                    onDbLinkResolved(msg);
                    break;
                case 'outlinerDbLinkChanged':
                    onDbLinkChanged(msg);
                    break;
                case 'outlinerDbLinkCandidatesResult':
                    if (dbLinkCandidatePicker && dbLinkCandidatePicker.el.isConnected) { dbLinkCandidatePicker.onResult(msg); }
                    break;
                // spec 20261211-1033-db-relations-two-way: DB リンク（双方向）のつながりの答え・知らせ
                case 'outlinerDbRelationsResult':
                    onDbRelationsResult(msg);
                    break;
                case 'outlinerDbRelationEditResult':
                    onDbRelationEditResult(msg);
                    break;
                case 'outlinerDbRelationCreateResult':
                    onDbRelationCreateResult(msg);
                    break;
                case 'outlinerDbRelationDeleteResult':
                    onDbRelationDeleteResult(msg);
                    break;
                case 'outlinerDbRelationMigrateResult':
                    onDbRelationMigrateResult(msg);
                    break;
                case 'outlinerDbRelationsChanged':
                    // つながりが変わった（ほかの画面・外）: 覚えた stamp を付けて頼み直す（同じなら組は来ない）
                    if (model && currentOutFileKey) { dbRelRequest(); }
                    break;
                case 'outlinerDbRelationColumns':
                    onDbRelationColumns(msg);
                    break;
                case 'outlinerDbLinkPendingJump':
                    // D8: Cmd/Ctrl+クリックで新しいタブに開く .out — 開いたら（updateData）その行へ
                    if (msg && typeof msg.outFileKey === 'string' && typeof msg.nodeId === 'string') {
                        dbLinkPendingJump = { outFileKey: msg.outFileKey, nodeId: msg.nodeId, at: Date.now() };
                    }
                    break;
                case 'outlinerJumpToNode':
                    // D8（VS Code 単体）: 新しいタブで開いた・開いていた .out の行へ
                    if (model && msg && typeof msg.nodeId === 'string' && model.getNode(msg.nodeId)) { jumpToAndHighlightNode(msg.nodeId); }
                    break;

                case 'updateData':
                    // ADR-008: kind === 'md' の updateData は notes webview の markdown
                    // dispatcher が処理する。outliner はノータッチ。
                    // spec 20261201-1713-canvas D3: kind === 'canvas' も notes-canvas-dispatcher.js が処理する（同上）
                    if (msg.kind === 'md' || msg.kind === 'canvas') {
                        break;
                    }
                    // --- AC-6: 同じファイルの外部変更（基準付き）→ 画面の未送信の編集と 3-way で取り込む ---
                    // host（NotesFileManager.reconcileExternalOutChange / 保存直前の合成）が送る。fileChangeId は
                    // 古い syncData を host で落とすためのもので、ファイル切替ではない（undo / 検索 / スコープを保つ）。
                    if (typeof msg.externalBase === 'string' && model && getExternalMerge()
                        && (msg.outFileKey === undefined || msg.outFileKey === null || !currentOutFileKey
                            || msg.outFileKey === currentOutFileKey)) {
                        if (msg.outFileKey) { currentOutFileKey = msg.outFileKey; }
                        handleExternalOutUpdate(msg);
                        break;
                    }
                    // file identity を先に反映 (同一性判定の唯一の根拠)
                    var dbLinkPrevKey = currentOutFileKey;   // spec 20261207-1302: ほかのファイルへの切り替えか（DB リンクの答えの後片付け）
                    if (msg.outFileKey !== undefined) {
                        currentOutFileKey = msg.outFileKey;
                    }
                    // --- Notes ファイル切替（fileChangeIdあり）は従来通り即時適用 ---
                    if (msg.fileChangeId !== undefined) {
                        // 編集中ガード状態をリセット（ファイル切替は最優先）
                        isActivelyEditing = false;
                        clearTimeout(editingIdleTimer);
                        queuedExternalUpdate = null;
                        closeStaleAddColumnDialog();   // spec 20261207-1302: 前のファイルで開いた「列を追加」は残さない（model を替える前に）

                        var savedFocus = focusedNodeId;
                        // FR-OIP-01 (sprint 20260812-110538): ファイル切替は mindmap の treeEl
                        // listener を teardown しない(leak)ため、旧ファイルが mindmap だった場合
                        // stale paste/keydown listener が新ファイル(outliner view)でも発火し
                        // 画像 paste の二重貼付になる。切替前に必ず destroy(冪等・mindmap を
                        // 再表示する場合は renderTree 内の attach が再配線するので安全)。
                        // 再オープン①(3): **同一ファイルの updateData**(D&D 取込等の host 直接
                        // 書換の反映)では viewport(zoom/pan)を保存し renderTree 後に復元する
                        // (destroy → render で viewport が初期化され「drop すると画面が飛ぶ」
                        // = 最重要報告の機序。別ファイル切替は初期 viewport が正なので復元しない)
                        var _sameFileUpdate = (msg.outFileKey !== undefined
                            && currentOutFileKey && msg.outFileKey === currentOutFileKey);
                        var _savedViewport = null;
                        if (VIEW_MODE === 'mindmap' && typeof MindmapRender !== 'undefined') {
                            if (_sameFileUpdate && MindmapRender.getViewport) {
                                var _vp = MindmapRender.getViewport();
                                _savedViewport = { scale: _vp.scale, translateX: _vp.translateX, translateY: _vp.translateY };
                            }
                            if (MindmapRender.destroy) {
                                try { MindmapRender.destroy(); } catch (eD) { /* noop */ }
                            }
                        }
                        // FR-MMI-01: 旧ファイルの画像選択 state(selectedImageInfo)が残ると
                        // 新ファイルで Delete が誤削除する(one-shot 対クリア — TC-MMI-03)
                        selectedImageInfo = null;
                        model = new OutlinerModel(msg.data);
                        // spec 20261207-1302: ほかのファイルへ切り替えたら、今の列が指していない DB リンクの相手の答えを捨てる（溜めない）。
                        // 20261211-1033: 列の相手はつながりの答えで分かるので、捨てるのは答えが来てから（dbLinkPruneIfDue）
                        if (dbLinkPrevKey !== currentOutFileKey) { dbLinkPruneDue = true; dbLinkSelfSnap = null; }
                        // sprint 20260724-063158 (FR-TP-03): VIEW_MODE residual 是正。ファイル切替で model が
                        //   変わったら VIEW_MODE を新 model の viewMode から再読込する（従来は再読込されず前タブの
                        //   view mode が残っていた）。renderTree より前に設定。init(:814) と同ロジック。
                        VIEW_MODE = OutlinerModel.normalizeViewMode(model.viewMode);
                        // spec 20261210-1832: 開いたファイルの欄の列は、次のデータベースビューの描画で足す（ensureGanttColumns —
                        // 欄を出したまま別のファイルに替わったときも）
                        ganttColumnsDue = true;
                        // ヘッダーの表示切替ボタンと mindmap 用の disabled も新しいファイルの view mode に合わせる
                        // （前のファイルの table / mindmap のままだった）
                        updateViewToggleButton();
                        updateHeaderForViewMode();
                        searchEngine = new OutlinerSearch.SearchEngine(model);
                        // TBE-03 / TASK-A6: ファイル切替でも rawDataExtras を再構築
                        rawDataExtras = captureRawDataExtras(msg.data);
                        pageDir = msg.data.pageDir || null;
                        // sprint 20260725-120000: Notes モードはサイドパネル幅を note 単位（outline.note =
                        //   window.__noteSidePanelWidth）に保存する。updateData（ファイル/outliner 切替・note 再オープン）で
                        //   .out 個別値のみ読むと note 値を null 上書きしデフォルト幅に戻る（init :844-847 と同じ
                        //   notes-mode 優先分岐に揃える）。Standalone は従来どおり .out の data 値。
                        if (isNotesMode() && typeof window.__noteSidePanelWidth === 'number' && window.__noteSidePanelWidth > 0) {
                            sidePanelWidthSetting = window.__noteSidePanelWidth;
                        } else {
                            sidePanelWidthSetting = msg.data.sidePanelWidth || null;
                        }
                        pinnedTags = msg.data.pinnedTags || [];
                        isDailyNotes = !!msg.isDailyNotes;
                        updatePinnedTagBar();
                        // 新しい model に合わせて toggle buttons の状態を再描画
                        updateTaskModeButtons();
                        // Notes ファイル切替: 検索・スコープを全リセット
                        navBackStack.length = 0;
                        navForwardStack.length = 0;
                        updateNavButtons();
                        if (searchInput) {
                            searchInput.value = '';
                        }
                        currentSearchResult = null;
                        currentScope = { type: 'document' };
                        if (msg.scopeToNodeId) {
                            var preScopeTarget = model.getNode(msg.scopeToNodeId);
                            if (preScopeTarget) {
                                currentScope = { type: 'subtree', rootId: msg.scopeToNodeId };
                            }
                        }
                        updateBreadcrumb();
                        updatePinnedTagBar();
                        if (pageTitleInput && document.activeElement !== pageTitleInput) {
                            pageTitleInput.value = model.title || '';
                        }
                        if (model.rootIds.length === 0) {
                            var firstNode = model.addNode(null, null, '');
                            renderTree();
                            focusNode(firstNode.id);
                            scheduleSyncToHost();
                        } else {
                            renderTree();
                            if (msg.scopeToNodeId && currentScope.type === 'subtree') {
                                focusNode(msg.scopeToNodeId);
                            } else if (savedFocus && model.getNode(savedFocus)) {
                                focusNode(savedFocus);
                            }
                        }
                        // 再オープン①(3): 同一ファイル updateData(D&D 取込反映等)では
                        // 保存した mindmap viewport(zoom/pan)を復元 — drop で画面が飛ばない
                        if (_savedViewport && VIEW_MODE === 'mindmap'
                            && typeof MindmapRender !== 'undefined' && MindmapRender.updateViewport) {
                            try { MindmapRender.updateViewport(_savedViewport); } catch (eV) { /* noop */ }
                        }
                        if (msg.scopeToNodeId && isDailyNotes) {
                            var dayNode = model.getNode(msg.scopeToNodeId);
                            if (dayNode) {
                                var monthNode = model.getParent(msg.scopeToNodeId);
                                var yearNode = monthNode ? model.getParent(monthNode.id) : null;
                                if (yearNode && monthNode) {
                                    dailyCurrentDate = yearNode.text + '-' +
                                        String(monthNode.text).padStart(2, '0') + '-' +
                                        String(dayNode.text).padStart(2, '0');
                                }
                            }
                        }
                        if (msg.jumpToNodeId) {
                            setTimeout(function() {
                                jumpToAndHighlightNode(msg.jumpToNodeId);
                            }, 300);
                        }
                        // spec 20261211-1033 D8: DB リンクの chip の Cmd/Ctrl+クリックで新しいタブに開いた .out → その行へ
                        if (dbLinkPendingJump && dbLinkPendingJump.outFileKey === currentOutFileKey) {
                            var pendJump = dbLinkPendingJump;
                            dbLinkPendingJump = null;
                            if (Date.now() - pendJump.at < 30000) {
                                setTimeout(function() { if (model && model.getNode(pendJump.nodeId)) { jumpToAndHighlightNode(pendJump.nodeId); } }, 300);
                            }
                        }
                        // 新データの初期ベースライン（undoStackクリア → ボタンdisabled）
                        saveBaseline();
                        // spec 20261211-1033: このファイルの DB リンクのつながりを頼む・古い形の列を移す（ほかのファイルなら前の答えは捨てる）
                        dbRelOnModelLoaded(dbLinkPrevKey !== currentOutFileKey);
                        updateScopeSearchIndicator();
                        // v0.207.40: ファイル切替後 model = disk と一致 → flushSync baseline 更新
                        lastSentJson = serializeForSave();
                        // sprint 20260723-233506: タブ復帰の main scroll 復元（§3b・ADRL-TABS-SCROLL）。
                        // DOM 構築（renderTree/focusNode）が同期完了したこの末尾で、同一同期タスク内に
                        // scrollTop を代入する（paint 前確定＝チラつき無し）。focusNode の後に置くことで
                        // focus 自動スクロールとの競合を回避（focusNode は _suppressFocusScroll で preventScroll 済み）。
                        if (window.__notesTabManager && typeof window.__notesTabManager.consumePendingMainRestore === 'function') {
                            _suppressFocusScroll = true;
                            try { window.__notesTabManager.consumePendingMainRestore(); }
                            finally { _suppressFocusScroll = false; }
                        }
                        break;
                    }

                    // --- 外部変更（fileChangeIdなし）→ 編集中ガード ---
                    if (isActivelyEditing) {
                        queuedExternalUpdate = { data: msg.data };
                        break;
                    }

                    // アイドル状態 → 即時適用（フォーカス・スコープ・isDailyNotes保持）
                    applyExternalUpdate(msg.data);
                    break;

                case 'pageCreated':
                    var pageNode = model.getNode(msg.nodeId);
                    if (pageNode) {
                        renderTree();
                        focusNode(msg.nodeId);
                    }
                    break;

                case 'importMdFilesResult': {
                    var results = msg.results;
                    var impTargetId = msg.targetNodeId;
                    var impPosition = msg.position;

                    if (!results || results.length === 0) break;

                    var lastInsertedId = null;

                    for (var ri = 0; ri < results.length; ri++) {
                        var r = results[ri];
                        var newNode;

                        if (ri === 0) {
                            // 最初のファイル: ドロップ位置に従う
                            if (!impTargetId) {
                                // ルート末尾
                                var lastRootId2 = model.rootIds.length > 0 ? model.rootIds[model.rootIds.length - 1] : null;
                                newNode = model.addNode(null, lastRootId2, r.title);
                            } else if (impPosition === 'before') {
                                // TC-MX-07 (2026-08-10): dropFilesResult と同型 — addNodeBefore で先頭 target でも正位置
                                newNode = model.addNodeBefore(model.getNode(impTargetId).parentId, impTargetId, r.title);
                            } else if (impPosition === 'child') {
                                newNode = model.addNodeAtStart(impTargetId, r.title);
                                model.getNode(impTargetId).collapsed = false;
                            } else {
                                // after
                                newNode = model.addNode(model.getNode(impTargetId).parentId, impTargetId, r.title);
                            }
                        } else {
                            // 2番目以降: 前のノードの直後に兄弟として挿入
                            var prevNode2 = model.getNode(lastInsertedId);
                            newNode = model.addNode(prevNode2.parentId, lastInsertedId, r.title);
                        }

                        newNode.isPage = true;
                        newNode.pageId = r.pageId;
                        lastInsertedId = newNode.id;
                    }

                    renderTree();
                    if (lastInsertedId) focusNode(lastInsertedId);
                    scheduleSyncToHost();
                    break;
                }

                case 'importFilesResult': {
                    var results = msg.results;
                    var impTargetId = msg.targetNodeId;
                    var impPosition = msg.position;

                    if (!results || results.length === 0) break;

                    saveSnapshot();
                    var lastInsertedId = null;

                    for (var ri = 0; ri < results.length; ri++) {
                        var r = results[ri];
                        var newNode;

                        if (ri === 0) {
                            // 最初のファイル: ドロップ位置に従う
                            if (!impTargetId) {
                                // ルート末尾
                                var lastRootId3 = model.rootIds.length > 0 ? model.rootIds[model.rootIds.length - 1] : null;
                                newNode = model.addNode(null, lastRootId3, r.title);
                            } else if (impPosition === 'before') {
                                // TC-MX-07 (review iter3 QUAL-1): 3 番目の同型ブロックにも addNodeBefore を配線
                                //（現状 host は 'after' 固定送信で dead code だが、旧「前兄弟 afterId + addNode」は
                                // 先頭 target で末尾 append に化ける同型バグ — N 経路の一部にだけ配線の防止）
                                newNode = model.addNodeBefore(model.getNode(impTargetId).parentId, impTargetId, r.title);
                            } else if (impPosition === 'child') {
                                newNode = model.addNodeAtStart(impTargetId, r.title);
                                model.getNode(impTargetId).collapsed = false;
                            } else {
                                // after
                                newNode = model.addNode(model.getNode(impTargetId).parentId, impTargetId, r.title);
                            }
                        } else {
                            // 2番目以降: 前のノードの直後に兄弟として挿入
                            var prevNode3 = model.getNode(lastInsertedId);
                            newNode = model.addNode(prevNode3.parentId, lastInsertedId, r.title);
                        }

                        // Set filePath instead of isPage/pageId (mutual exclusion)
                        newNode.isPage = false;
                        newNode.pageId = null;
                        newNode.filePath = r.filePath;
                        lastInsertedId = newNode.id;
                    }

                    renderTree();
                    if (lastInsertedId) focusNode(lastInsertedId);
                    scheduleSyncToHost();
                    break;
                }

                // FR-OIF-02: Import folder の結果（階層 entries）。dropFilesResult の flat 契約に対し
                // こちらは children を持つ再帰形で、対象 node の子末尾に木ごと再現する。
                case 'importFolderResult': {
                    var fiEntries = msg.entries || [];
                    // 全件 skip（entries 空）なら node も snapshot も作らない
                    if (fiEntries.length === 0) break;

                    saveSnapshot();  // 1 取り込み = 1 snapshot（undo 1 回で木ごと戻る — NFR-OIF-01）
                    // 2026-09-05 FR-DFI-01: D&D 由来は drop 位置（before / after / child / root-end）に入れる。
                    // メニュー由来（position 無し）は従来どおり対象 node の子末尾。
                    var fiLastId = msg.position
                        ? applyFolderImportResultAt(msg.targetNodeId, msg.position, fiEntries)
                        : applyFolderImportResult(msg.targetNodeId, fiEntries);

                    renderTree();
                    if (fiLastId) focusNode(fiLastId);
                    scheduleSyncToHost();
                    break;
                }

                // FR-SND-01/02 (§6-1): linkedfd →「Outliner に送る」の結果を root 先頭へ
                case 'sendToOutlinerResult': {
                    var stEntries = msg.entries || [];
                    if (stEntries.length === 0) break;
                    saveSnapshot();   // 全体で 1 回（undo 1 回で木ごと戻る — NFR-OIF-01）
                    var stLastId = applySendToOutlinerResult(stEntries);
                    renderTree();
                    if (stLastId) focusNode(stLastId);
                    scheduleSyncToHost();
                    break;
                }

                case 'dropFilesResult': {
                    // D&D file import result (mixed md/image/file)
                    var results = msg.results || [];
                    var targetId = msg.targetNodeId;
                    var position = msg.position;
                    // CAA-AC-4 mixed-drop: 落とした所のノードが返事の前に無くなった（外の変更・同期で消えた）ら root の末尾へ入れる。host は
                    // ツリー・元の md から外し終えているので、入れないと添付・ページ・キャンバスがどこからも指されなくなる
                    if (targetId && !model.getNode(targetId)) { targetId = null; position = 'root-end'; }
                    // spec 20261207-0013 D1: ノードの上（中央）に落とした画像（imageDrop 'attach'）はそのノードの images に足し、
                    // 子ノードを作らない（page・📎 のノードでも）。画像以外は今までどおり子ノード。上下（'file'）の画像は host が 📎 にして返す
                    var attachNode = (msg.imageDrop === 'attach' && targetId) ? model.getNode(targetId) : null;

                    // Check if any results are ok
                    var anyOk = results.some(function(r) { return r.ok; });
                    if (!anyOk) break;

                    saveSnapshot();  // 1 D&D = 1 snapshot（D3: 付けた画像も作ったノードも undo 1 回で戻る）

                    var lastInsertedId = null;

                    for (var ri = 0; ri < results.length; ri++) {
                        var r = results[ri];
                        if (!r.ok) continue;  // Skip failed items
                        if (attachNode && r.kind === 'image') {
                            model.addImage(attachNode.id, r.imagePath);
                            continue;
                        }

                        var newNode;
                        var insertParentId, insertAfterId;

                        if (lastInsertedId === null) {
                            // First node: use position
                            if (position === 'root-end' || !targetId) {
                                var lastRootId4 = model.rootIds.length > 0 ? model.rootIds[model.rootIds.length - 1] : null;
                                newNode = model.addNode(null, lastRootId4, '');
                            } else if (position === 'before') {
                                // TC-MX-07 (2026-08-10): addNodeBefore で正位置挿入。旧「前兄弟 afterId + addNode」は
                                // target が先頭兄弟のとき afterId=null が「null=末尾 append」に化けるバグ
                                var beforeNode = model.getNode(targetId);
                                newNode = model.addNodeBefore(beforeNode.parentId, targetId, '');
                            } else if (position === 'child') {
                                newNode = model.addNodeAtStart(targetId, '');
                                var t = model.getNode(targetId);
                                if (t.collapsed) t.collapsed = false;
                            } else { // 'after'
                                var afterNode = model.getNode(targetId);
                                newNode = model.addNode(afterNode.parentId, targetId, '');
                            }
                        } else {
                            // Subsequent nodes: sibling after previous
                            var prev = model.getNode(lastInsertedId);
                            newNode = model.addNode(prev.parentId, lastInsertedId, '');
                        }
                        lastInsertedId = newNode.id;

                        // Kind-specific node setup
                        if (r.kind === 'md') {
                            newNode.text = r.title;
                            newNode.isPage = true;
                            newNode.pageId = r.pageId;
                            newNode.filePath = null;
                        } else if (r.kind === 'image') {
                            newNode.text = '';
                            newNode.isPage = false;
                            newNode.pageId = null;
                            newNode.filePath = null;
                            model.addImage(newNode.id, r.imagePath);
                        } else if (r.kind === 'canvas') {
                            // spec 20261208-1235-canvas-as-attachment D8: md のキャンバスのリンク → キャンバスのノード（host が置いた id）
                            newNode.text = r.title || '';
                            newNode.isPage = false;
                            newNode.pageId = null;
                            newNode.filePath = null;
                            if (r.canvasId) { newNode.canvasId = String(r.canvasId); }
                        } else { // 'file'
                            newNode.text = r.title;
                            newNode.isPage = false;
                            newNode.pageId = null;
                            newNode.filePath = r.filePath;
                        }
                    }

                    renderTree();
                    if (lastInsertedId) focusNode(lastInsertedId);
                    else if (attachNode) focusNode(attachNode.id);
                    scheduleSyncToHost();
                    break;
                }

                case 'pageDirChanged':
                    pageDir = msg.pageDir || null;
                    break;

                case 'outlinerImageSaved':
                    if (msg.nodeId && msg.imagePath) {
                        saveSnapshot();
                        model.addImage(msg.nodeId, msg.imagePath);
                        // FR-MM-IP: mindmap モードには .outliner-images コンテナが無い（別描画）。
                        //   incremental 更新（renderNodeImages）は outliner モード専用なので、
                        //   mindmap では renderTree() にフォールバックして画像を反映する
                        //   （これが無いと paste 画像が model に入っても mindmap に描画されない = silent drop）。
                        if (model.viewMode === 'mindmap') {
                            renderTree();
                        } else {
                            var imgContainer = document.querySelector('.outliner-images[data-node-id="' + msg.nodeId + '"]');
                            if (imgContainer) {
                                renderNodeImages(imgContainer, model.getNode(msg.nodeId));
                            }
                        }
                        scheduleSyncToHost();
                    }
                    break;

                case 'outlinerImageDirChanged':
                    imageDir = msg.imageDir || null;
                    scheduleSyncToHost();
                    break;

                case 'outlinerFileDirChanged':
                    fileDir = msg.fileDir || null;
                    scheduleSyncToHost();
                    break;

                case 'outlinerImageDirStatus':
                    break;

                case 'notesNavigateInAppLink':
                    // Node/out link: close sidepanel + jump（out link は nodeId なし = 開くだけ）
                    // FR-B11 md link: mdFilePath（host 解決済み絶対パス）を notesOpenFile 経路で開く
                    var notesBridge = window.notesHostBridge;
                    if (notesBridge) {
                        // Close sidepanel immediately if open
                        if (sidePanelEl && sidePanelEl.classList.contains('open')) {
                            closeSidePanelImmediate();
                        }
                        if (msg.mdFilePath) {
                            notesBridge.openFile(msg.mdFilePath);
                        } else {
                            notesBridge.jumpToNode(msg.outFileId, msg.nodeId);
                        }
                    }
                    break;


                // --- サイドパネル関連メッセージ ---
                case 'openSidePanel':
                    // sprint 20260723-233506: msg.restoreScrollTop 付きはタブ復帰の復元経路
                    // （openSidePanel 末尾で scroll 同期復元 + auto-focus skip）。
                    if (msg.restoreForTab) { _sidePanelRestorePending = true; }
                    openSidePanel(msg.markdown, msg.filePath, msg.fileName, msg.toc, msg.documentBaseUri);
                    break;

                case 'sidePanelMessage':
                    // sidePanelNavStateUpdate は side panel header (outer scope) の button 制御なので吸収
                    var spdata = msg.data || {};
                    if (spdata.type === 'sidePanelNavStateUpdate') {
                        outerSidePanelCanGoBack = !!spdata.canGoBack;
                        outerSidePanelCanGoForward = !!spdata.canGoForward;
                        applyOuterSidePanelNavButtonState();
                        break;
                    }
                    // Race guard: drop stale 'update' targeting a file that the side
                    // panel has already navigated away from (back button overwrite fix).
                    if (spdata.type === 'update' && spdata.filePath
                        && sidePanelFilePath && spdata.filePath !== sidePanelFilePath) {
                        break;
                    }
                    // TASK-04 (sprint 20260806-165116): 外部更新でも目次を更新する（editor.js と対称）。
                    // updateSidePanelTocFromMarkdown は H1→node 同期も担うが、_lastSidePanelH1 の
                    // dedup + _applyingH1ToNode ガード済みで安全（外部編集の H1 を tree に反映する
                    // 正しい経路でもある）。
                    if (spdata.type === 'update' && typeof spdata.content === 'string') {
                        updateSidePanelTocFromMarkdown(spdata.content);
                    }
                    if (sidePanelHostBridge) {
                        sidePanelHostBridge._sendMessage(msg.data);
                    }
                    break;

                case 'scrollToLine':
                    if (sidePanelHostBridge) {
                        sidePanelHostBridge._sendMessage({ type: 'scrollToLine', lineNumber: msg.lineNumber });
                    }
                    break;

                case 'scrollToText':
                    if (sidePanelHostBridge) {
                        sidePanelHostBridge._sendMessage({ type: 'scrollToText', text: msg.text, occurrence: msg.occurrence });
                    }
                    break;

                case 'sidePanelImageDirStatus':
                    updateSidePanelImageDir(msg.displayPath, msg.source);
                    break;

                case 'sidePanelFileDirStatus':
                    updateSidePanelFileDir(msg.displayPath, msg.source);
                    break;

                case 'insertImageHtml':
                    // FR (cross-instance): sidepanel 宛（sidePanelFilePath あり）かつ管理中の sidepanel と filePath 一致のときだけ転送。
                    // sidePanelFilePath 無し（メイン宛）は outliner は何もしない。stale broadcast も filePath 一致で弾く。
                    if (sidePanelInstance && sidePanelHostBridge && msg.sidePanelFilePath && sidePanelHostBridge.filePath === msg.sidePanelFilePath) {
                        sidePanelHostBridge._sendMessage({
                            type: 'insertImageHtml',
                            markdownPath: msg.markdownPath,
                            displayUri: msg.displayUri,
                            dataUri: msg.dataUri
                        });
                    }
                    break;

                case 'insertLinkHtml':
                    if (sidePanelInstance && sidePanelHostBridge) {
                        sidePanelHostBridge._sendMessage({
                            type: 'insertLinkHtml',
                            url: msg.url,
                            text: msg.text
                        });
                    }
                    break;

                case 'insertFileLink':
                    // FR (cross-instance): insertImageHtml と同じ宛先 + filePath 一致条件
                    if (sidePanelInstance && sidePanelHostBridge && msg.sidePanelFilePath && sidePanelHostBridge.filePath === msg.sidePanelFilePath) {
                        sidePanelHostBridge._sendMessage({
                            type: 'insertFileLink',
                            markdownPath: msg.markdownPath,
                            fileName: msg.fileName
                        });
                    }
                    break;

                case 'insertSubpageLink':
                    // FR-B07: sidepanel md への .md D&D subpage 登録（insertFileLink と同じ宛先判定）
                    if (sidePanelInstance && sidePanelHostBridge && msg.sidePanelFilePath && sidePanelHostBridge.filePath === msg.sidePanelFilePath) {
                        sidePanelHostBridge._sendMessage({
                            type: 'insertSubpageLink',
                            markdownPath: msg.markdownPath,
                            title: msg.title,
                            asBlock: !!msg.asBlock   // W3: 複数リンクの batch は 1 行 1 リンク（editor.js の中継と同じ）
                        });
                    }
                    break;

                case 'removeSubpageLink':
                    // TASK-19: subpage → ツリー D&D 登録後の元アンカー除去。
                    // sidepanel md が発生源なら sidepanel instance に中継（editor.js 側が除去 + sync）。
                    if (sidePanelInstance && sidePanelHostBridge && msg.sourceMdPath && sidePanelHostBridge.filePath === msg.sourceMdPath) {
                        sidePanelHostBridge._sendMessage({
                            type: 'removeSubpageLink',
                            href: msg.href,
                            sourceMdPath: msg.sourceMdPath
                        });
                    }
                    break;

                case 'sidePanelAssetContext':
                    if (sidePanelHostBridge) {
                        sidePanelHostBridge._assetContext = {
                            imageDir: msg.imageDir,
                            fileDir: msg.fileDir,
                            mdDir: msg.mdDir
                        };
                    }
                    break;

                case 'pasteWithAssetCopyResult':
                    // FR-XP-01 (sprint 20260808-000219): destination='main-md' は Notes md
                    // メインペイン宛（notesMarkdownHostBridge の window listener 経由で
                    // md EditorInstance が直接受信する）。sidepanel へ転送すると二重挿入になる
                    // ため転送しない。destination 無し（旧形式）と 'sidepanel' は従来どおり転送。
                    if (msg.destination === 'main-md') { break; }
                    if (sidePanelInstance && sidePanelHostBridge) {
                        sidePanelHostBridge._sendMessage({
                            type: 'pasteWithAssetCopyResult',
                            markdown: msg.markdown
                        });
                    }
                    break;

                case 'duplicateLinkEntityResult':
                    // FR-MDM-02 (sprint 20260818-183407): pasteWithAssetCopyResult と同型の転送 switch
                    if (msg.destination === 'main-md') { break; }
                    if (sidePanelInstance && sidePanelHostBridge) {
                        sidePanelHostBridge._sendMessage(msg);
                    }
                    break;

                case 'extractDataUrlsInPastedMdResult':
                    // FR-PDB-02 (sprint 20260818-183407): destination='main-md' は Notes md
                    // メインペイン宛 — sidepanel へ転送すると二重挿入になるため転送しない
                    // （pasteWithAssetCopyResult の :9719 分岐と同型。宛先無し=旧形式は従来どおり転送）。
                    if (msg.destination === 'main-md') { break; }
                    if (sidePanelInstance && sidePanelHostBridge) {
                        sidePanelHostBridge._sendMessage({
                            type: 'extractDataUrlsInPastedMdResult',
                            markdown: msg.markdown,
                            savedCount: msg.savedCount,
                            error: msg.error
                        });
                    }
                    break;

                case 'translateResult':
                    // v10: Show translation result by replacing side panel MD content in readonly mode.
                    // Re-opens side panel with translated markdown, but in readonly display.
                    // FR-TR-02 reverse-case guard (sprint 20260803-013547): この outliner が所有する
                    //   sidepanel md の翻訳応答（msg.sidePanelFilePath = 現 sidePanelFilePath と一致）だけを
                    //   翻訳ビュー化する。main md 由来（sidePanelFilePath 無し）は editor.js の main 経路が
                    //   処理するので outliner は無視（sidepanel を汚染しない）。別ファイル宛（不一致）も無視。
                    //   insertImageHtml(:8828)/insertFileLink(:8850) と同じ宛先判定パターン。
                    if (msg.sidePanelFilePath && sidePanelInstance && sidePanelFilePath === msg.sidePanelFilePath) {
                        hideTranslateLoading();
                        showTranslationInSidePanel(msg.translatedMarkdown, msg.sourceLang, msg.targetLang);
                    }
                    break;

                case 'translateError':
                    // FR-TR-02 reverse-case guard: translateResult と同じ宛先判定。sidepanel 要求の
                    //   エラーだけ sidepanel 側で処理し、main 宛（sidePanelFilePath 無し）は無視して
                    //   main の翻訳 UI 状態を汚さない。
                    if (msg.sidePanelFilePath && sidePanelInstance && sidePanelFilePath === msg.sidePanelFilePath) {
                        hideTranslateLoading();
                        alert('Translation Error: ' + (msg.message || 'Failed'));
                    }
                    break;

                case 'translateLangSelected':
                    // v10: Update outliner-level side panel translation state
                    sidePanelTranslateSourceLang = msg.sourceLang || 'en';
                    sidePanelTranslateTargetLang = msg.targetLang || 'ja';
                    updateSidePanelTranslateLangBtn();
                    break;

                case 'scopeIn':
                    if (focusedNodeId) { setScope({ type: 'subtree', rootId: focusedNodeId }); }
                    break;

                case 'scopeOut':
                    setScope({ type: 'document' });
                    break;

                case 'toggleSidebar': {
                    // v0.207.34: Cmd+\ 経路。focus が sidepanel MD inner instance 内なら
                    // 内側 sidePanelSidebar (TOC) のみ toggle。それ以外 (主 outliner active) は
                    // notes 左 file panel を toggle (#filePanelCollapse / #notesPanelToggleBtn を click)。
                    var ae = document.activeElement;
                    var inSidepanelInner = !!(sidePanelEl && ae && sidePanelEl.contains(ae));
                    if (inSidepanelInner) {
                        if (sidePanelSidebar && sidePanelSidebar.classList.contains('visible')) {
                            closeSidePanelSidebar();
                        } else {
                            var tocEl = document.querySelector('.side-panel-toc');
                            if (tocEl && tocEl.children.length > 0) {
                                openSidePanelSidebar();
                            }
                        }
                        break;
                    }
                    // Notes mode 左 file panel toggle (notes-file-panel.js の click handler を流用)
                    var filePanel = document.querySelector('.notes-file-panel');
                    if (!filePanel) break;
                    if (filePanel.classList.contains('collapsed')) {
                        var openBtn = document.querySelector('.notes-panel-toggle-btn');
                        if (openBtn) openBtn.click();
                    } else {
                        var closeBtn = document.getElementById('filePanelCollapse');
                        if (closeBtn) closeBtn.click();
                    }
                    break;
                }
            }
        });
    }

    // --- テキスト検索 & 置換ボックス (MDエディタの機能を踏襲) ---

    var textSearchBox = null;
    var textSearchInput = null;
    var textReplaceInput = null;
    var textSearchCountEl = null;
    var textSearchReplaceRow = null;
    var textSearchCaseEl = null;
    var textSearchWordEl = null;
    var textSearchRegexEl = null;
    // マッチエントリ: { nodeId, field: 'text'|'subtext', sourceStart, sourceEnd, renderedStart, renderedEnd }
    var textSearchMatches = [];
    var textSearchCurrentIndex = -1;

    function setupTextSearchReplace() {
        if (textSearchBox) { return; }
        var box = document.createElement('div');
        box.className = 'search-replace-box outliner-search-replace-box';
        box.style.display = 'none';
        box.innerHTML =
            '<div class="search-row">' +
              '<input type="text" class="search-input" placeholder="Search..." />' +
              '<span class="search-count">0/0</span>' +
              '<button class="search-prev" title="Previous">\u25B2</button>' +
              '<button class="search-next" title="Next">\u25BC</button>' +
              '<button class="toggle-replace" title="Toggle Replace">\u21A9</button>' +
              '<button class="close-search" title="Close">\u2715</button>' +
            '</div>' +
            '<div class="replace-row" style="display:none">' +
              '<input type="text" class="replace-input" placeholder="Replace..." />' +
              '<button class="replace-one" title="Replace">Replace</button>' +
              '<button class="replace-all" title="Replace All">All</button>' +
            '</div>' +
            '<div class="search-options">' +
              '<label><input type="checkbox" class="search-case-sensitive" /> Aa</label>' +
              '<label><input type="checkbox" class="search-whole-word" /> Ab|</label>' +
              '<label><input type="checkbox" class="search-regex" /> .*</label>' +
            '</div>';
        document.body.appendChild(box);

        textSearchBox = box;
        textSearchInput = box.querySelector('.search-input');
        textReplaceInput = box.querySelector('.replace-input');
        textSearchCountEl = box.querySelector('.search-count');
        textSearchReplaceRow = box.querySelector('.replace-row');
        textSearchCaseEl = box.querySelector('.search-case-sensitive');
        textSearchWordEl = box.querySelector('.search-whole-word');
        textSearchRegexEl = box.querySelector('.search-regex');

        textSearchInput.addEventListener('input', performTextSearch);
        textSearchInput.addEventListener('keydown', function(e) {
            if (e.key === 'Enter') {
                e.preventDefault();
                goToTextMatch(textSearchCurrentIndex + (e.shiftKey ? -1 : 1));
            } else if (e.key === 'Escape') {
                e.preventDefault();
                e.stopPropagation();
                closeTextSearchBox();
            }
        });
        textReplaceInput.addEventListener('keydown', function(e) {
            if (e.key === 'Enter') {
                e.preventDefault();
                replaceCurrentTextMatch();
            } else if (e.key === 'Escape') {
                e.preventDefault();
                e.stopPropagation();
                closeTextSearchBox();
            }
        });

        box.querySelector('.search-prev').addEventListener('click', function() {
            goToTextMatch(textSearchCurrentIndex - 1);
        });
        box.querySelector('.search-next').addEventListener('click', function() {
            goToTextMatch(textSearchCurrentIndex + 1);
        });
        box.querySelector('.close-search').addEventListener('click', closeTextSearchBox);
        box.querySelector('.toggle-replace').addEventListener('click', function() {
            if (textSearchReplaceRow.style.display === 'none') {
                textSearchReplaceRow.style.display = 'flex';
                textReplaceInput.focus();
            } else {
                textSearchReplaceRow.style.display = 'none';
                textSearchInput.focus();
            }
        });
        box.querySelector('.replace-one').addEventListener('click', replaceCurrentTextMatch);
        box.querySelector('.replace-all').addEventListener('click', replaceAllTextMatches);
        textSearchCaseEl.addEventListener('change', performTextSearch);
        textSearchWordEl.addEventListener('change', performTextSearch);
        textSearchRegexEl.addEventListener('change', performTextSearch);

        // ボックス内キーイベントが外に漏れないようにする（ノードハンドラ等の誤発火防止）
        box.addEventListener('keydown', function(e) {
            e.stopPropagation();
        });
    }

    function openTextSearchBox(showReplace) {
        setupTextSearchReplace();
        textSearchBox.style.display = 'block';
        textSearchReplaceRow.style.display = showReplace ? 'flex' : 'none';

        // 選択テキストがあれば検索ワードに反映
        var sel = window.getSelection();
        if (sel && !sel.isCollapsed) {
            var sText = sel.toString();
            if (sText && sText.length < 100 && sText.indexOf('\n') < 0) {
                textSearchInput.value = sText;
            }
        }
        textSearchInput.focus();
        textSearchInput.select();
        performTextSearch();
    }

    function closeTextSearchBox() {
        if (!textSearchBox) { return; }
        textSearchBox.style.display = 'none';
        clearTextSearchHighlights();
        textSearchMatches = [];
        textSearchCurrentIndex = -1;
        if (textSearchCountEl) { textSearchCountEl.textContent = '0/0'; }
    }

    function isTextSearchOpen() {
        return !!(textSearchBox && textSearchBox.style.display !== 'none');
    }

    /** 現在のスコープに属するノードIDリストをDFS順で返す */
    function getScopedNodeIds() {
        if (currentScope.type === 'subtree' && currentScope.rootId && model.getNode(currentScope.rootId)) {
            return [currentScope.rootId].concat(model.getDescendantIds(currentScope.rootId));
        }
        return model.getFlattenedIds(false);
    }

    /** 正規表現生成 (検索ワードとオプションから) */
    function buildTextSearchRegex() {
        var term = textSearchInput.value;
        if (!term) { return null; }
        var pattern = term;
        if (!textSearchRegexEl.checked) {
            pattern = pattern.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        }
        if (textSearchWordEl.checked) {
            pattern = '\\b' + pattern + '\\b';
        }
        try {
            return new RegExp(pattern, textSearchCaseEl.checked ? 'g' : 'gi');
        } catch (e) {
            return 'invalid';
        }
    }

    function performTextSearch() {
        if (!textSearchBox) { return; }
        clearTextSearchHighlights();
        textSearchMatches = [];
        textSearchCurrentIndex = -1;

        var regex = buildTextSearchRegex();
        if (regex === null) {
            textSearchCountEl.textContent = '0/0';
            return;
        }
        if (regex === 'invalid') {
            textSearchCountEl.textContent = 'Invalid';
            return;
        }

        var ids = getScopedNodeIds();
        for (var i = 0; i < ids.length; i++) {
            var node = model.getNode(ids[i]);
            if (!node) { continue; }

            // text フィールド: rendered text (markers除去後) で検索
            var srcText = node.text || '';
            if (srcText) {
                var renderedText = stripInlineMarkers(srcText);
                collectMatches(regex, renderedText, node.id, 'text', srcText);
            }

            // subtext フィールド: markersなし → rendered = source
            var sub = node.subtext || '';
            if (sub) {
                collectMatches(regex, sub, node.id, 'subtext', sub);
            }
        }

        if (textSearchMatches.length > 0) {
            goToTextMatch(0);
        } else {
            textSearchCountEl.textContent = '0/0';
        }
    }

    function collectMatches(regex, rendered, nodeId, field, sourceText) {
        regex.lastIndex = 0;
        var m;
        while ((m = regex.exec(rendered)) !== null) {
            if (m[0].length === 0) { regex.lastIndex++; continue; } // ゼロ幅マッチ回避
            var rs = m.index;
            var re = m.index + m[0].length;
            var ss, se;
            if (field === 'text') {
                ss = renderedOffsetToSource(sourceText, rs);
                se = renderedOffsetToSource(sourceText, re);
            } else {
                ss = rs;
                se = re;
            }
            textSearchMatches.push({
                nodeId: nodeId,
                field: field,
                sourceStart: ss,
                sourceEnd: se,
                renderedStart: rs,
                renderedEnd: re
            });
        }
    }

    function clearTextSearchHighlights() {
        var hits = treeEl ? treeEl.querySelectorAll('.outliner-search-hit, .outliner-search-hit-current') : [];
        for (var i = 0; i < hits.length; i++) {
            var el = hits[i];
            var parent = el.parentNode;
            if (!parent) { continue; }
            while (el.firstChild) { parent.insertBefore(el.firstChild, el); }
            parent.removeChild(el);
            parent.normalize();
        }
    }

    /** 指定ノードの指定フィールドDOM要素を取得 (描画モードのみ対象) */
    function getFieldElement(nodeId, field) {
        if (!treeEl) { return null; }
        var nodeEl = treeEl.querySelector('.outliner-node[data-id="' + nodeId + '"]');
        if (!nodeEl) { return null; }
        if (field === 'text') {
            return nodeEl.querySelector('.outliner-text');
        }
        return nodeEl.querySelector('.outliner-subtext');
    }

    /**
     * 要素内のレンダリング後オフセット範囲 [rStart, rEnd] をラップして <span> 化する。
     * 複数のテキストノードにまたがる場合は分割してそれぞれをラップする。
     */
    function wrapRenderedRange(el, rStart, rEnd, cls) {
        if (!el || rStart >= rEnd) { return; }
        var walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT, null, false);
        var pos = 0;
        var node;
        var ops = [];
        while ((node = walker.nextNode())) {
            var txt = node.nodeValue || '';
            var nodeStart = pos;
            var nodeEnd = pos + txt.length;
            if (nodeEnd <= rStart) { pos = nodeEnd; continue; }
            if (nodeStart >= rEnd) { break; }
            var localStart = Math.max(0, rStart - nodeStart);
            var localEnd = Math.min(txt.length, rEnd - nodeStart);
            if (localStart < localEnd) {
                ops.push({ node: node, start: localStart, end: localEnd });
            }
            pos = nodeEnd;
        }
        // 逆順に処理 (splitText によるオフセットずれを回避)
        for (var i = ops.length - 1; i >= 0; i--) {
            var op = ops[i];
            try {
                var textNode = op.node;
                if (op.end < (textNode.nodeValue || '').length) {
                    textNode.splitText(op.end);
                }
                if (op.start > 0) {
                    textNode = textNode.splitText(op.start);
                }
                var span = document.createElement('span');
                span.className = cls;
                textNode.parentNode.insertBefore(span, textNode);
                span.appendChild(textNode);
            } catch (e) {
                // 失敗時はスキップ (編集モード遷移中等の稀なケース)
            }
        }
    }

    function paintTextSearchHighlights() {
        clearTextSearchHighlights();
        if (textSearchMatches.length === 0) { return; }
        for (var i = 0; i < textSearchMatches.length; i++) {
            var m = textSearchMatches[i];
            var el = getFieldElement(m.nodeId, m.field);
            if (!el) { continue; }
            // 編集中の要素はスキップ (innerHTMLが書き換わるため)
            if (document.activeElement === el) { continue; }
            var cls = (i === textSearchCurrentIndex) ? 'outliner-search-hit-current' : 'outliner-search-hit';
            wrapRenderedRange(el, m.renderedStart, m.renderedEnd, cls);
        }
    }

    /** ノードの祖先 collapsed を全て解除してツリーを再描画 (必要な場合のみ) */
    function ensureNodeExpanded(nodeId) {
        var changed = false;
        var n = model.getNode(nodeId);
        if (!n) { return false; }
        var cur = n.parentId ? model.getNode(n.parentId) : null;
        while (cur) {
            if (cur.collapsed) { cur.collapsed = false; changed = true; }
            cur = cur.parentId ? model.getNode(cur.parentId) : null;
        }
        if (changed) { renderTree(); }
        return changed;
    }

    function goToTextMatch(index) {
        if (textSearchMatches.length === 0) {
            textSearchCountEl.textContent = '0/0';
            return;
        }
        if (index < 0) { index = textSearchMatches.length - 1; }
        if (index >= textSearchMatches.length) { index = 0; }
        textSearchCurrentIndex = index;
        var m = textSearchMatches[index];

        // 折畳みされていれば展開
        ensureNodeExpanded(m.nodeId);

        // ハイライト再描画 (current を区別)
        paintTextSearchHighlights();

        // スクロール
        var el = getFieldElement(m.nodeId, m.field);
        if (el) {
            var hit = el.querySelector('.outliner-search-hit-current');
            var target = hit || el;
            if (target.scrollIntoView) {
                target.scrollIntoView({ behavior: 'smooth', block: 'center' });
            }
        }

        textSearchCountEl.textContent = (index + 1) + '/' + textSearchMatches.length;
    }

    /** 1ノードの text または subtext を再描画 (blur 状態のみ) */
    function rerenderNodeField(nodeId, field) {
        var el = getFieldElement(nodeId, field);
        if (!el) { return; }
        if (document.activeElement === el) { return; } // 編集中は触らない
        var node = model.getNode(nodeId);
        if (!node) { return; }
        if (field === 'text') {
            el.innerHTML = renderInlineText(node.text || '');
        } else {
            var sub = node.subtext || '';
            if (sub) {
                el.classList.add('has-content');
                el.textContent = getSubtextPreview(sub);
            } else {
                el.classList.remove('has-content');
                el.textContent = '';
            }
        }
    }

    function replaceCurrentTextMatch() {
        if (textSearchCurrentIndex < 0 || textSearchCurrentIndex >= textSearchMatches.length) { return; }
        var m = textSearchMatches[textSearchCurrentIndex];
        var node = model.getNode(m.nodeId);
        if (!node) { return; }

        saveSnapshot();
        var replaceValue = textReplaceInput.value;
        var src = (m.field === 'text') ? (node.text || '') : (node.subtext || '');
        var newSrc = src.slice(0, m.sourceStart) + replaceValue + src.slice(m.sourceEnd);
        if (m.field === 'text') {
            model.updateText(node.id, newSrc);
        } else {
            model.updateSubtext(node.id, newSrc);
        }
        rerenderNodeField(m.nodeId, m.field);
        scheduleSyncToHost();

        // 再検索して次のマッチへ
        var preferIndex = textSearchCurrentIndex;
        performTextSearch();
        if (textSearchMatches.length > 0) {
            goToTextMatch(Math.min(preferIndex, textSearchMatches.length - 1));
        }
    }

    function replaceAllTextMatches() {
        if (textSearchMatches.length === 0) { return; }
        saveSnapshot();
        var replaceValue = textReplaceInput.value;

        // (nodeId, field) でグループ化
        var groups = {};
        for (var i = 0; i < textSearchMatches.length; i++) {
            var m = textSearchMatches[i];
            var key = m.nodeId + '\u0000' + m.field;
            if (!groups[key]) { groups[key] = { nodeId: m.nodeId, field: m.field, items: [] }; }
            groups[key].items.push(m);
        }
        var keys = Object.keys(groups);
        for (var k = 0; k < keys.length; k++) {
            var g = groups[keys[k]];
            var node = model.getNode(g.nodeId);
            if (!node) { continue; }
            // sourceStart 降順 (後ろから置換してオフセットを壊さない)
            g.items.sort(function(a, b) { return b.sourceStart - a.sourceStart; });
            var src = (g.field === 'text') ? (node.text || '') : (node.subtext || '');
            for (var j = 0; j < g.items.length; j++) {
                var it = g.items[j];
                src = src.slice(0, it.sourceStart) + replaceValue + src.slice(it.sourceEnd);
            }
            if (g.field === 'text') {
                model.updateText(node.id, src);
            } else {
                model.updateSubtext(node.id, src);
            }
            rerenderNodeField(g.nodeId, g.field);
        }
        scheduleSyncToHost();

        // 再検索 (通常は 0 件になる)
        performTextSearch();
    }

    // --- グローバルキーハンドラ ---

    /**
     * Notes で outliner の面を隠しているか（md / canvas / フォルダビューを出している間 — 各 dispatcher が display:none にする）。
     * 隠れている間の document レベルのショートカット（検索・新規ノード）は不可視の outliner に効くだけなので受けない
     */
    function isOutlinerPaneHidden() {
        var oc = document.querySelector('.outliner-container');
        return !!(oc && oc.style.display === 'none');
    }

    function setupKeyHandlers() {
        // 左サイドパネル S3 sync 中は全キー入力を swallow（sync-lock 中の編集を防ぐ）
        document.addEventListener('keydown', function(e) {
            if (document.body.classList.contains('outliner-sync-locked')) {
                e.preventDefault();
                e.stopPropagation();
                return;
            }
        }, true);  // capture 段階で先取り

        // 検索ボックスを undo/redo 対象から完全に外すための **多段防御層**:
        // - cmd+z / cmd+shift+z / cmd+y で、searchInput.value を保存し
        //   イベント処理完了後に強制復元する。
        // - これにより、handleNodeKeydown / 他の分岐 / ブラウザ native input undo の
        //   いずれの経路を通っても searchInput.value は変わらない。
        // 直近の cmd+z 発火時刻と当時のフォーカス要素を保持
        // (search input が focusin 受信した時に、これを参照して revert する)
        document.addEventListener('keydown', function(e) {
            if (!searchInput) return;
            var isUndoRedoKey = (e.metaKey || e.ctrlKey) &&
                (e.key === 'z' || e.key === 'Z' || e.key === 'y' || e.key === 'Y');
            if (!isUndoRedoKey) return;
            window.__lastUndoRedoFiredAt = Date.now();
            window.__lastUndoRedoSavedFocus = document.activeElement;
            var savedValue = searchInput.value;
            var savedActiveEl = window.__lastUndoRedoSavedFocus;
            var checkpoints = [0, 4, 16, 64, 200];
            checkpoints.forEach(function(ms) {
                setTimeout(function() {
                    if (searchInput && searchInput.value !== savedValue) {
                        searchInput.value = savedValue;
                        updateSearchClearButton();
                    }
                    if (document.activeElement === searchInput &&
                        savedActiveEl && savedActiveEl !== searchInput &&
                        document.contains(savedActiveEl)) {
                        try { savedActiveEl.focus({ preventScroll: true }); }
                        catch (err) { try { savedActiveEl.focus(); } catch (e2) {} }
                    }
                }, ms);
            });
        }, true);

        // searchInput の focusin event をリッスンし、直近 (~300ms 以内) に
        // cmd+z が走っていたら、native fc によるフォーカス移動とみなして元に戻す。
        if (searchInput) {
            searchInput.addEventListener('focusin', function(ev) {
                var since = Date.now() - (window.__lastUndoRedoFiredAt || 0);
                if (since < 300) {
                    var prev = window.__lastUndoRedoSavedFocus;
                    if (prev && prev !== searchInput && document.contains(prev)) {
                        try { prev.focus({ preventScroll: true }); }
                        catch (err) { try { prev.focus(); } catch (e2) {} }
                    } else {
                        // 元 focus が消えていたら少なくとも searchInput からは外す
                        searchInput.blur();
                    }
                }
            });
        }

        document.addEventListener('keydown', function(e) {
            // Cmd+F / Cmd+H / Cmd+Shift+F グローバルフォールバック
            //   (ノード編集中は textEl の handleNodeKeydown 側で stopPropagation 済み)
            //   (サイドパネル MD エディタにフォーカスがある場合は editor.js 側に委譲)
            //   (Notes md メインペイン .markdown-container フォーカスも editor.js 側に委譲 —
            //    ここで先取りすると不可視の outliner 検索が開くだけで md 内検索が死ぬ)
            //   (Notes canvas .canvas-container フォーカス・outliner の面を隠している間も同型 — 先取りすると不可視の
            //    outliner 検索が開くだけで VS Code の検索にも届かない。spec 20261201-1713-canvas)
            if ((e.metaKey || e.ctrlKey) && !e.altKey) {
                var ae = document.activeElement;
                var inBox = !!(textSearchBox && ae && textSearchBox.contains(ae));
                var inSidePanel = !!(ae && ae.closest && ae.closest('.side-panel-editor-root'));
                var inMdPane = !!(ae && ae.closest && ae.closest('.markdown-container'));
                var inCanvasPane = !!(ae && ae.closest && ae.closest('.canvas-container'));
                if (!inBox && !inSidePanel && !inMdPane && !inCanvasPane && !isOutlinerPaneHidden()) {
                    if (!e.shiftKey && (e.key === 'f' || e.key === 'F')) {
                        e.preventDefault();
                        e.stopPropagation();
                        if (e.stopImmediatePropagation) { e.stopImmediatePropagation(); }
                        openTextSearchBox(false);
                        return;
                    }
                    if (!e.shiftKey && (e.key === 'h' || e.key === 'H')) {
                        e.preventDefault();
                        e.stopPropagation();
                        if (e.stopImmediatePropagation) { e.stopImmediatePropagation(); }
                        openTextSearchBox(true);
                        return;
                    }
                    if (e.shiftKey && (e.key === 'f' || e.key === 'F')) {
                        e.preventDefault();
                        e.stopPropagation();
                        if (e.stopImmediatePropagation) { e.stopImmediatePropagation(); }
                        if (searchInput) { searchInput.focus(); searchInput.select(); }
                        return;
                    }
                }
            }

            // 画像選択中の Delete/Backspace
            if ((e.key === 'Delete' || e.key === 'Backspace') && selectedImageInfo) {
                e.preventDefault();
                saveSnapshot();
                var imgNodeId = selectedImageInfo.nodeId;
                model.removeImage(imgNodeId, selectedImageInfo.index);
                // FR-MMI-01: mindmap には .outliner-images コンテナが無い(別描画)ため
                // renderTree で全再描画(outlinerImageSaved の mindmap フォールバックと同型)
                if (VIEW_MODE === 'mindmap') {
                    clearImageSelection();
                    scheduleSyncToHost();
                    renderTree();
                    return;
                }
                var imgC = document.querySelector('.outliner-images[data-node-id="' + imgNodeId + '"]');
                if (imgC) { renderNodeImages(imgC, model.getNode(imgNodeId)); }
                clearImageSelection();
                scheduleSyncToHost();
                return;
            }

            // グローバル Cmd+] スコープイン / Cmd+Shift+] スコープアウト (ノード内keydownで未処理の場合)。outliner の面を隠している間・Notes の
            // canvas に focus があるとき（canvas が処理しなかった Cmd+] / Cmd+[ — 何も選んでいない重なり順のキー: spec 20261212-1730-canvas-zorder-step-frame-fill
            // D3 — は外へ通る。JIS の配列の [ の字のキーは code が BracketRight）は処理しない（不可視の outliner の scope を変えて focus を奪っていた —
            // L-20261202-key-routing-across-panes）
            var aeScope = document.activeElement;
            var inCanvasScope = !!(aeScope && aeScope.closest && aeScope.closest('.canvas-container'));
            if ((e.metaKey || e.ctrlKey) && (e.key === ']' || e.code === 'BracketRight') && !inCanvasScope && !isOutlinerPaneHidden()) {
                e.preventDefault();
                e.stopPropagation();
                if (e.shiftKey) {
                    setScope({ type: 'document' });
                } else {
                    if (focusedNodeId) { setScope({ type: 'subtree', rootId: focusedNodeId }); }
                }
                return;
            }
            // Ctrl/Cmd+N: 新規ノード（outliner の面を隠している間 — Notes の md / canvas / フォルダビュー — は作らない。
            // 作ると不可視の outliner に node が足され、focus も奪う）
            if ((e.metaKey || e.ctrlKey) && e.key === 'n' && !isOutlinerPaneHidden()) {
                e.preventDefault();
                saveSnapshot();
                var newNode = model.addNode(null, model.rootIds[model.rootIds.length - 1], '');
                renderTree();
                focusNode(newNode.id);
                scheduleSyncToHost();
            }
            // グローバル Undo/Redo (検索バーフォーカス時も動作)
            if ((e.metaKey || e.ctrlKey) && e.key === 'z' && !e.shiftKey) {
                console.log('[Fractal:cmd+z] document-level handler fires. activeEl=', document.activeElement && document.activeElement.tagName, document.activeElement && document.activeElement.className, 'defaultPrevented=', e.defaultPrevented);
                if (document.activeElement && document.activeElement.classList.contains('outliner-text')) { console.log('[Fractal:cmd+z] document-level: skip (outliner-text already handled)'); return; }
                if (document.activeElement && document.activeElement.classList.contains('outliner-search-input')) { console.log('[Fractal:cmd+z] document-level: skip (search-input)'); return; }
                if (e.defaultPrevented) { console.log('[Fractal:cmd+z] document-level: skip (defaultPrevented)'); return; }
                console.log('[Fractal:cmd+z] document-level: calling undo()');
                e.preventDefault();
                undo();
            }
            if ((e.metaKey || e.ctrlKey) && ((e.key === 'z' && e.shiftKey) || e.key === 'y')) {
                if (document.activeElement && document.activeElement.classList.contains('outliner-text')) { return; }
                if (document.activeElement && document.activeElement.classList.contains('outliner-search-input')) { return; }
                // editor.js capture handler で sidepanel markdown の redo が処理済みならスキップ
                if (e.defaultPrevented) { return; }
                e.preventDefault();
                redo();
            }
            // Opt+Left / Opt+Right で outliner Back/Forward
            // sidepanel md editor 内では editor.js の handler が処理する → 当 handler は skip
            if (e.altKey && (e.key === 'ArrowLeft' || e.key === 'ArrowRight') &&
                !e.shiftKey && !e.metaKey && !e.ctrlKey) {
                // sidepanel md フォーカス中なら無視 (editor.js が独自にハンドル)
                if (e.defaultPrevented) { return; }
                if (document.activeElement && document.activeElement.closest &&
                    document.activeElement.closest('.side-panel-editor-root')) { return; }
                // outliner の面を隠している間（Notes の canvas・md・フォルダビュー）は戻らない・進まない — 見えない outliner の
                // 検索・スコープを変えない（Cmd+N と同じ。L-20261202-key-routing-across-panes。canvas は処理しないキーを外へ通す）
                if (isOutlinerPaneHidden()) { return; }
                // ノード内 contenteditable フォーカス中の場合: input 要素の native word-jump を抑制
                // (outliner ノードのテキスト編集は contenteditable で word-jump はそもそも単一行用途)
                e.preventDefault();
                if (e.key === 'ArrowLeft') { navigateBack(); }
                else { navigateForward(); }
            }
        });
    }

    // --- Public API ---

    return {
        init: init,
        getModel: function() { return model; },
        // spec 20261211-1033-db-relations-two-way: DB リンクのセルの相手のノード（つながりの組から — .out には持たない）・つながりの状態
        // （画面に出ているもの = host の答え + 送ったがまだ答えの無い付け外し）。spec が値と状態を確かめるため公開
        getDbLinkIds: function(nodeId, colId) { return dbLinkIdsOf(nodeId, colId); },
        getDbRelationState: function() {
            return JSON.parse(JSON.stringify({ forKey: dbRel.forKey, status: dbRel.status, outId: dbRel.outId, stamp: dbRel.stamp, pending: dbRel.pending.length, relations: dbRel.view || {}, seq: dbRelSeq }));
        },
        // FR-EXF-01: Export folder の payload builder（spec が payload 形を直接検証するため公開）
        buildExportTree: function(rootNodeId) { return buildExportTree(rootNodeId); },
        // FR-SND-03 (TASK-25): 選択集合 → ExportNode[]（祖先包含の重複排除込み）
        // FR-SND-01 (TASK-26): 送る系の結果適用（spec が順序を直接検証するため公開）
        applySendToOutlinerResult: function(entries) { return applySendToOutlinerResult(entries); },
        selectionExportRoots: function() { return selectionExportRoots(); },
        buildExportTreeForSelection: function() { return buildExportTreeForSelection(); },
        getFocusedNodeId: function() { return focusedNodeId || null; },
        flushSync: function() {
            // v0.207.40: 実編集 (= 現 model state が「最後に送った state」と違う) の時だけ送る。
            // 旧実装は無条件で syncToHostImmediate を呼んでいたが、その結果 host が
            // 整形差で毎回 _writeFile して mtime を更新 → S3 sync で誤判定する事象が
            // 多発したため content-based に変更。
            if (!model) return;
            var current = serializeForSave();
            if (current !== lastSentJson) {
                syncToHostImmediate();
            }
        },
        // spec 20261207-1323-cleanup-reference-safety D6: サイドパネルの md の保存待ちの編集をすぐ host へ送る（Clean Unused Files の前）
        flushSidePanelSync: function() {
            if (sidePanelInstance && typeof sidePanelInstance.flushPendingSync === 'function') {
                sidePanelInstance.flushPendingSync();
            }
        },
        resetSearchAndScope: function() {
            if (searchInput) searchInput.value = '';
            currentSearchResult = null;
            currentScope = { type: 'document' };
            if (typeof updateBreadcrumb === 'function') updateBreadcrumb();
            if (typeof renderTree === 'function') renderTree();
        },
        // Phase F2/F3: view mode 切替 API (テスト + 外部から)
        getViewMode: getViewMode,
        setViewMode: setViewMode,
        // spec 20261210-1832: データベースビューのガントチャートの欄（ヘッダーの「ガントチャートを表示」のボタンと同じ道）
        isGanttPaneShown: function () { return ganttPaneWanted(); },
        setGanttPaneShown: function (on) { setGanttPaneShown(on); },
        // 今の縦のスクロールの持ち主（Notes のタブが位置を覚える・戻す — notesWebviewContent.ts の getActiveMainScrollEl）。
        // ガントチャートの欄を出している間は表そのもの（外側の .outliner-scroll-content は overflow: clip で動かない）
        getMainScrollEl: function () {
            if (treeEl && typeof OutlinerGantt !== 'undefined' && OutlinerGantt.isActive() && treeEl.closest && treeEl.closest('.outliner-gantt-split')) {
                return treeEl;
            }
            return (treeEl && treeEl.closest && treeEl.closest('.outliner-scroll-content')) || document.querySelector('.outliner-scroll-content');
        },
        // sprint 20260723-233506 + 20260724-063158 (FR-TP-03): Tab Manager 用の画面状態 capture/apply。
        //   focus/scope に加え、検索状態（テキスト + Tree/Focus モード）と view mode を per-tab 復元する
        //   （outliner/table/mindmap 全モード。updateData でリセットされる module singleton を復元）。
        captureView: function() {
            return {
                focusedNodeId: focusedNodeId,
                currentScope: currentScope,
                searchQuery: (searchInput ? searchInput.value : ''),
                searchFocusMode: searchFocusMode,
                viewMode: VIEW_MODE,
            };
        },
        applyView: function(view) {
            if (!view) return;
            // view mode を復元（per-tab。VIEW_MODE と異なれば切替。setViewMode は同一なら :57 ガードで no-op）。
            if (view.viewMode && view.viewMode !== VIEW_MODE && typeof setViewMode === 'function') {
                setViewMode(view.viewMode);
            }
            // scope を復元（document/subtree）。best-effort（node が消えていれば document）。
            if (view.currentScope && view.currentScope.type === 'subtree' && view.currentScope.rootId
                && model && model.getNode(view.currentScope.rootId)) {
                currentScope = view.currentScope;
            } else {
                currentScope = { type: 'document' };
            }
            if (typeof updateBreadcrumb === 'function') updateBreadcrumb();
            // FR-TP-03: 検索状態を復元（テキスト + モード）。updateData がクリアした後に走るので上書きになる。
            searchFocusMode = !!view.searchFocusMode;
            if (searchInput) { searchInput.value = view.searchQuery || ''; }
            if (typeof updateSearchModeButton === 'function') updateSearchModeButton();
            if (typeof executeSearch === 'function') executeSearch();          // currentSearchResult 再計算（空なら clear 相当・全モード分岐）
            if (typeof updateSearchClearButton === 'function') updateSearchClearButton();
            // focus を復元（preventScroll は呼び出し側 _suppressFocusScroll で担保）。
            if (view.focusedNodeId && model && model.getNode(view.focusedNodeId)) {
                focusNode(view.focusedNodeId);
            }
        },
        // サイドパネルの現在状態（open/filePath/scrollTop）を返す（タブ切替 capture 用）。
        captureSidePanelState: function() { return _captureSidePanelState(); },
        // sprint 20260724-042927 (#3d): タブ切替で「サイドパネル無しタブ」へ移る時、webview 内で直接閉じる
        //   （host 往復の handleClose は watcher dispose のみで .side-panel.open を閉じない）。isSwitch=true で
        //   notifySidePanelClosed/refocus を出さず静かに閉じる。
        closeSidePanelForTab: function() {
            if (sidePanelEl && sidePanelEl.classList.contains('open')) {
                closeSidePanelImmediate(true /* isSwitch */);
                sidePanelEl.classList.remove('open');
                sidePanelEl.style.display = 'none';
            }
        },
        // FR-TH-05 テスト用: 現在開いている sidepanel md の編集をシミュレートする。
        // 実 editor が編集ごとに呼ぶ SidePanelHostBridge.syncContent と同じ経路
        // （saveSidePanelFile + onTocUpdate=updateSidePanelTocFromMarkdown）を通す＝本番反映コードを実行する。
        __editSidePanelMarkdownForTest: function(md) {
            if (sidePanelHostBridge && typeof sidePanelHostBridge.syncContent === 'function') {
                sidePanelHostBridge.syncContent(md);
                return true;
            }
            return false;
        },
        // TC-TP-01（FR-TP-01）テスト用フック。保存幅 px を注入 + ResizeObserver を張り + クランプを同期発火。
        //   RO は非同期発火なので、テストの決定性のため clamp を直接叩ける口も出す。
        __setSidePanelWidthForTest: function(px) { sidePanelWidthSetting = px; },
        __getSidePanelWidthSettingForTest: function() { return sidePanelWidthSetting; },  // sprint 20260725-120000: note 復元検証用
        __wireSidePanelResizeObserverForTest: function() { ensureSidePanelResizeObserver(); },
        __applySidePanelWidthClampedForTest: function() { applySidePanelWidthClamped(); },
        // counterfactual: RO を無効化すると再クランプが起きず px 据え置き（→ wrapper 縮小ではみ出す = RED）。
        __setSidePanelResizeObserverDisabledForTest: function(v) { _sidePanelResizeObserverDisabled = !!v; },
        // TC-TS-* テスト用: scope 確定後の ON 経路を直接叩く（ポップアップの confirm 相当）。
        __enableTaskModeWithScopeForTest: function(scope) { enableTaskModeWithScope(scope); },
    };
})();
