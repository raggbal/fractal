// notes-tab-manager.js — Notes webview 内マルチタブ（sprint 20260723-233506-notes-webview-tabs）
//
// unload/load 方式（ADRL-TABS-UNLOAD-LOAD）: アクティブタブのみ実 DOM を持ち、非アクティブタブは
// 軽量 Tab State（filePath/scrollTop/outlinerView/sidePanel）のみ保持する。切替時に flush（webview 二段）→
// 既存 openFile 経路で load → 受信ハンドラ末尾で scroll を同期復元（ADRL-TABS-SCROLL）。
// spec 20261211-0047-back-forward-browser-like D4 / D5: Tab State には Back / Forward の道（nav）も載る（中身は notes-history-panel.js が持つ。
// タブを開く・切り替えるときは notifyHistoryNav で history panel に知らせる）。
//
// 純 DOM + bridge 呼び出しのみ（vscode 非依存 = Electron 前方互換 / testable）。
// 本番 notesWebviewContent.ts と standalone build 両方から window.__initNotesTabManager(deps) で初期化。
// （standalone build は body/script をハードコードするため build-standalone-notes.js にも 4 点登録が要る）
(function() {
    'use strict';

    var _tabSeq = 0;
    function nextTabId() { _tabSeq += 1; return 'tab-' + _tabSeq; }

    /**
     * @param deps {
     *   tabBarEl,                // #notesTabBar（container。中に .notes-tab-bar-scroll と ＋ ボタン）
     *   getActiveMainScrollEl,   // () => アクティブ main の scroll owner（kind で .outliner-scroll-content / .editor-wrapper）
     *   bridge,                  // { openFile(fp), flushActive(), restoreSidePanel(fp), closeSidePanel() }
     *   flushActiveWebview,      // () => void（webview 側強制 flush。syncToHostImmediate/notifyChangeImmediate。§3a）
     *   captureOutlinerView,     // () => {focusedNodeId,currentScope}|null（アクティブが outliner のとき）
     *   applyOutlinerView,       // (view) => void（load 後・focusNode は preventScroll）
     *   captureSidePanel,        // () => {open,filePath,scrollTop}（現アクティブのサイドパネル状態）
     *   getSidePanelScrollEl,    // () => サイドパネルの scroll owner|null
     * }
     * @returns { openInNewTab, activateTab, closeTab, openInActiveTab, getTabs, getActiveId, getActiveTab,
     *            consumePendingMainRestore, consumePendingSidePanelRestore, updateActiveSidePanel,
     *            syncActiveFile, syncActiveViewer }
     */
    window.__initNotesTabManager = function(deps) {
        // FR-MLG-03 (sprint 20260818-183407): タブ menu / aria の i18n。供給は notes-file-panel と
        // 同じ window.__outlinerMessages（メニュー構築時に遅延読み — 後注入にも追従）。
        // `|| '英語'` フォールバックは既存規約（キー登録 = interface + 7 locale は TC-MLG-05b が番人）。
        function tmsg(key, fallback) {
            var m = window.__outlinerMessages || {};
            return m[key] || fallback;
        }
        deps = deps || {};
        var tabBarEl = deps.tabBarEl || null;
        var getActiveMainScrollEl = deps.getActiveMainScrollEl || function() { return null; };
        var bridge = deps.bridge || {};
        var flushActiveWebview = deps.flushActiveWebview || function() {};
        var captureOutlinerView = deps.captureOutlinerView || function() { return null; };
        var applyOutlinerView = deps.applyOutlinerView || function() {};
        var captureSidePanel = deps.captureSidePanel || function() { return { open: false, filePath: null, scrollTop: 0 }; };
        var getSidePanelScrollEl = deps.getSidePanelScrollEl || function() { return null; };
        // sprint 20260724-042927 (#3d): 「サイドパネル無しタブ」へ切替時に webview 内で直接閉じる。
        var closeSidePanelInWebview = deps.closeSidePanelInWebview || function() {};

        var tabs = [];              // TabState[]（順序 = タブバー並び）
        var activeId = null;
        // load は非同期（bridge.openFile → host → updateData message）なので、受信ハンドラ末尾で
        // 復元する内容をここに予約しておく（§3b）。scroll 代入はハンドラ側が consume で取り出して同期実行。
        var pendingMainRestore = null;   // { mainScrollTop, outlinerView, kind }
        var pendingSidePanelRestore = null; // { filePath, scrollTop }

        function findIndex(id) {
            for (var i = 0; i < tabs.length; i++) { if (tabs[i].id === id) return i; }
            return -1;
        }
        function getActive() { var i = findIndex(activeId); return i >= 0 ? tabs[i] : null; }

        function makeTabState(filePath, kind, title) {
            return {
                id: nextTabId(),
                filePath: filePath,
                // kind 推定サイト 1/3（FR-FV-13 / ADRL-0069 決定 3）: 拡張子導出は 'out'|'md' の
                // 2 値のみ。kind='file'（viewer タブ）/ kind='folder'（フォルダビュータブ —
                // FR-FLV-25。filePath 欄には folderLinkId が載る規約 = extra 非依存）は
                // **呼び出し側の明示必須** — この導出に通すと 'md' に化けて bridge.openFile が
                // md エディタで開く事故になる
                kind: kind || kindOfPath(filePath),
                title: title || basenameNoExt(filePath),
                mainScrollTop: 0,
                outlinerView: null,
                sidePanel: { open: false, filePath: null, scrollTop: 0 },
                // spec 20261211-0047-back-forward-browser-like D4 / D5: このタブの Back / Forward の道（notes-history-panel.js が持つ
                // { trail, pos, ... }。webview のメモリだけ・保存しない）。タブを切り替えても残り、タブを閉じれば state ごと消える。
                // null = まだ無い（パネルを開いた最初のタブ — history panel が Recent の一覧から作る）
                nav: null,
            };
        }
        /**
         * file タブを複製するとき（Duplicate Tab・＋）に引き継ぐ viewer の表示素材（FR-FV-13 の extra と同じ形）。
         * 無いと複製したタブは kind も URL も無く開けず、html の埋め込みの一覧も落ちる（spec 20261119-1746 SEC-1）
         */
        function viewerExtraOf(tab) {
            if (!tab || tab.kind !== 'file') return undefined;
            return { viewerKind: tab.viewerKind, viewerFileUri: tab.viewerFileUri, viewerEmbedAllow: tab.viewerEmbedAllow };
        }
        /**
         * 拡張子からタブの kind を導く（kind 推定サイト 3 か所の共通）。'out' | 'canvas' | 'md' の 3 値のみ。
         * kind='file' / 'folder' は呼び出し側の明示必須（ここに通すと 'md' に化ける — makeTabState のコメント）
         */
        function kindOfPath(fp) {
            var s = String(fp || '');
            if (/\.out$/i.test(s)) return 'out';
            if (/\.canvas$/i.test(s)) return 'canvas';   // spec 20261201-1713-canvas D3
            return 'md';
        }
        function basenameNoExt(fp) {
            if (!fp) return tmsg('tabUntitled', 'Untitled');
            var base = String(fp).replace(/^.*[\/\\]/, '');
            return base.replace(/\.(md|out|canvas)$/i, '');
        }

        // ── capture: 現アクティブタブの画面状態を Tab State に退避 ──
        function captureActive() {
            var cur = getActive();
            if (!cur) return;
            // FR-FV-13: file タブ（viewer）は scroll/outlinerView の Tab State を持たない
            //（getActiveMainScrollEl は 'out'/'md' 前提 — 再活性化は常に先頭から再表示 = 受容）
            // FR-FLV-25: folder タブも同様（状態非保持 = 受容 — folder-view.md §4）
            if (cur.kind === 'file' || cur.kind === 'folder') { return; }
            // canvas の表示位置は canvas 自身が webview の状態に持つ（D1）。サイドパネルだけ退避する
            if (cur.kind === 'canvas') { cur.sidePanel = captureSidePanel() || cur.sidePanel; return; }
            var el = getActiveMainScrollEl();
            cur.mainScrollTop = (el && typeof el.scrollTop === 'number') ? el.scrollTop : cur.mainScrollTop;
            if (cur.kind === 'out') {
                cur.outlinerView = captureOutlinerView() || cur.outlinerView;
            }
            cur.sidePanel = captureSidePanel() || cur.sidePanel;
        }

        // ── flush 二段（NFR-TAB-03・§3a）: unload/destroy の前に必ず ──
        function flushBeforeUnload() {
            // 1. webview 側強制 flush（debounce 未送信を即送信。destroy の前に同期実行）
            try { flushActiveWebview(); } catch (e) { /* ignore */ }
            // 2. host 側 flushSave
            if (typeof bridge.flushActive === 'function') { try { bridge.flushActive(); } catch (e) {} }
        }

        // ── spec 20261211-0047-back-forward-browser-like D4 / D5: Back / Forward の道はタブごと（notes-history-panel.js が tab.nav に持つ）。
        //   タブを出すとき（host に頼む前）に history panel へ知らせる。how = 'new'（新しいタブ — 開いたものだけから道が始まる）/
        //   'activate'（切り替え・閉じたタブの隣 — 道の 1 歩にしない）。loads = この load で host が Recent に記録するもの
        //   { main: タブの中身（md / .out / canvas = notesOpenFile・folder = folderViewOpened。file タブは webview の中だけ）,
        //     side: 開き直すサイドパネルの md の絶対パス | null（restoreSidePanel → host の sidePanel.openFile が記録する） } ──
        function notifyHistoryNav(how, tab, loads) {
            var hp = window.__notesHistoryPanel;
            if (!how || !hp || typeof hp.onTabLoad !== 'function') { return; }
            try { hp.onTabLoad(how, tab, loads); } catch (e) { /* 道が作れなくてもタブは開く */ }
        }

        // ── load: host に openFile を依頼（既存経路）。scroll 復元は受信ハンドラ末尾で consume ──
        // how: notifyHistoryNav の how（'new' | 'activate'）
        function loadTab(tab, how) {
            // FR-FV-13（再オープン③ / ADRL-0069 決定 3 の到達ガード）: file タブは bridge.openFile を
            // 呼ばず viewer 表示へ dispatch（.pdf/.html を md エディタ経路に流さない）。
            if (tab.kind === 'file') {
                notifyHistoryNav(how, tab, { main: false, side: null });   // webview の中だけ（host は Recent に記録しない）
                // viewer に scroll 復元は無い — pending を張らない（張ると updateData が来ない file タブでは
                // 消費されず残留し、**次の md/out タブ切替が stale な復元値を誤消費**する = one-shot 事故）
                pendingMainRestore = null;
                pendingSidePanelRestore = null;
                // md sidepanel / viewer sidepanel とも閉じる（タブ面との排他 — §14-2）
                if (typeof closeSidePanelInWebview === 'function') closeSidePanelInWebview();
                if (typeof bridge.closeSidePanel === 'function') bridge.closeSidePanel();
                if (window.__viewerSidePanel && typeof window.__viewerSidePanel.close === 'function') {
                    window.__viewerSidePanel.close();
                }
                if (window.__viewerDispatcher && typeof window.__viewerDispatcher.showViewer === 'function') {
                    // viewerEmbedAllow: タブを開いたときに host が実体で確かめた html の埋め込みの一覧（spec 20261119-1746 SEC-1）。
                    // 再活性化でも同じ一覧で開く（無いタブは埋め込まない）
                    window.__viewerDispatcher.showViewer(tab.viewerKind, tab.viewerFileUri, tab.title, tab.filePath,
                        { inTab: true, embedAllow: tab.viewerEmbedAllow });
                }
                return;
            }
            // FR-FLV-25（第 4 分岐 — file 分岐同型）: folder タブは webview 完結。bridge.openFile を
            // 呼ばない（folderLinkId は fs パスではない — md エディタで開く事故の番人 TC-FLV-38）。
            // filePath 欄 = folderLinkId 規約（makeTabState コメント参照）
            if (tab.kind === 'folder') {
                notifyHistoryNav(how, tab, { main: true, side: null });    // showFolderView → folderViewOpened（host が記録）
                pendingMainRestore = null;      // updateData が来ない — 残留は次の md/out 切替が誤消費する
                pendingSidePanelRestore = null;
                if (typeof closeSidePanelInWebview === 'function') closeSidePanelInWebview();
                if (typeof bridge.closeSidePanel === 'function') bridge.closeSidePanel();
                if (window.__viewerSidePanel && typeof window.__viewerSidePanel.close === 'function') {
                    window.__viewerSidePanel.close();
                }
                if (window.__folderViewDispatcher && typeof window.__folderViewDispatcher.showFolderView === 'function') {
                    window.__folderViewDispatcher.showFolderView(tab.filePath /* = folderLinkId */, tab.title, { inTab: true });
                }
                return;
            }
            var restoreSide = (tab.sidePanel && tab.sidePanel.open && tab.sidePanel.filePath) ? tab.sidePanel.filePath : null;
            notifyHistoryNav(how, tab, { main: true, side: restoreSide });
            pendingMainRestore = { mainScrollTop: tab.mainScrollTop, outlinerView: tab.outlinerView, kind: tab.kind };
            // サイドパネル復元/クローズの予約
            if (restoreSide) {
                pendingSidePanelRestore = { filePath: tab.sidePanel.filePath, scrollTop: tab.sidePanel.scrollTop || 0 };
                if (typeof bridge.restoreSidePanel === 'function') bridge.restoreSidePanel(tab.sidePanel.filePath);
            } else {
                pendingSidePanelRestore = null;
                // sprint 20260724-042927 (#3d): webview 内で直接サイドパネルを閉じる（host 往復の handleClose は
                //   watcher dispose のみで .side-panel.open を閉じないため、これが無いと切替で前タブのパネルが残る）。
                if (typeof closeSidePanelInWebview === 'function') closeSidePanelInWebview();
                if (typeof bridge.closeSidePanel === 'function') bridge.closeSidePanel(); // host: watcher dispose 用に残す
            }
            if (typeof bridge.openFile === 'function') bridge.openFile(tab.filePath);
        }

        // ── タブ右クリックメニュー（sprint 20260724-063158 FR-TP-06 → 20260728-100501 FR-TB-04/05/06 で複数項目化） ──
        //   notes-file-panel.js の showFileContextMenu は IIFE-private で import 不可 → 自前で最小メニュー DOM を
        //   組む（.file-panel-context-menu / .file-panel-context-item CSS は document-global で流用可）。
        var _tabContextMenuEl = null;
        function closeTabContextMenu() {
            if (_tabContextMenuEl && _tabContextMenuEl.parentNode) {
                _tabContextMenuEl.parentNode.removeChild(_tabContextMenuEl);
            }
            _tabContextMenuEl = null;
            document.removeEventListener('mousedown', _tabMenuOutside, true);
        }
        function _tabMenuOutside(ev) {
            if (_tabContextMenuEl && !_tabContextMenuEl.contains(ev.target)) closeTabContextMenu();
        }
        function addTabMenuItem(menu, label, onClick) {
            var item = document.createElement('div');
            item.className = 'file-panel-context-item';
            item.textContent = label;
            item.addEventListener('click', function() {
                onClick();
                closeTabContextMenu();
            });
            menu.appendChild(item);
        }
        function showTabContextMenu(ev, tab) {
            closeTabContextMenu();
            var menu = document.createElement('div');
            menu.className = 'file-panel-context-menu';
            menu.style.position = 'fixed';
            menu.style.left = ev.clientX + 'px';
            menu.style.top = ev.clientY + 'px';
            // FR-TB-01: standalone（fractal.editor の VS Code タブ）で開く。md のみ
            // spec 20261201-1713-canvas D3: canvas も（host が fractal.canvas の custom editor で開く）
            if (tab.kind === 'md' || tab.kind === 'canvas') {
                addTabMenuItem(menu, tmsg('tabOpenInStandalone', 'Open in Standalone'), function() {
                    if (typeof bridge.openInVscodeTab === 'function') bridge.openInVscodeTab(tab.filePath);
                });
            }
            // 第 8 ラウンド②（FR-FV-13 追補）: file タブ（viewer）にも standalone / OS で開くを出す。
            // 配線はツールバーと同じ既存 host case を流用（viewerOpenInNewTab = openWith viewer viewType /
            // openExternalFallback = OS 既定アプリ）— 新 message type を発明しない（ADRL-0069 決定 2）
            if (tab.kind === 'file') {
                addTabMenuItem(menu, tmsg('tabOpenInStandalone', 'Open in Standalone'), function() {
                    if (typeof window.__pdfExportPost === 'function') {
                        window.__pdfExportPost({ type: 'viewerOpenInNewTab', fileUri: tab.viewerFileUri, filePath: tab.filePath, kind: tab.viewerKind });
                    }
                });
                addTabMenuItem(menu, tmsg('tabOpenInOsDefaultApp', 'Open in OS default app'), function() {
                    if (typeof window.__pdfExportPost === 'function') {
                        window.__pdfExportPost({ type: 'openExternalFallback', fileUri: tab.viewerFileUri, filePath: tab.filePath });
                    }
                });
            }
            // FR-TB-05: 同じファイルを完全独立の新タブで開く（+ ボタンと同ロジック）。
            // folder タブは updateData（syncActiveFile での title 補正）が来ないため title を明示継承
            addTabMenuItem(menu, tmsg('tabDuplicate', 'Duplicate Tab'), function() {
                openInNewTab(tab.filePath, tab.kind, tab.kind === 'folder' ? tab.title : undefined, viewerExtraOf(tab));
            });
            // FR-TB-04: このタブだけ残して他を全部閉じる
            addTabMenuItem(menu, tmsg('tabCloseOthers', 'Close Other Tabs'), function() {
                closeOtherTabs(tab.id);
            });
            document.body.appendChild(menu);
            _tabContextMenuEl = menu;
            // 次フレームで outside click 監視（この contextmenu イベント自身で閉じないように）
            requestAnimationFrame(function() {
                document.addEventListener('mousedown', _tabMenuOutside, true);
            });
        }

        // ── タブ D&D 並べ替え（FR-TB-03） ──
        var _dragTabId = null;
        var _tabDropLineEl = null;
        function removeTabDropLine() {
            if (_tabDropLineEl && _tabDropLineEl.parentNode) _tabDropLineEl.parentNode.removeChild(_tabDropLineEl);
            _tabDropLineEl = null;
        }
        function showTabDropLine(targetEl, before) {
            removeTabDropLine();
            var line = document.createElement('div');
            line.className = 'notes-tab-drop-line';
            var parent = targetEl.parentNode;
            if (!parent) return;
            parent.insertBefore(line, before ? targetEl : targetEl.nextSibling);
            _tabDropLineEl = line;
        }
        // tabs 配列の splice のみ（state は要素ごと保持されるので scroll/sidepanel は不変・NFR-TB-02）
        function moveTab(dragId, targetId, before) {
            if (dragId === targetId) return;
            var from = findIndex(dragId);
            if (from < 0) return;
            var moved = tabs.splice(from, 1)[0];
            var to = findIndex(targetId);   // splice 後に再計算
            if (to < 0) { tabs.splice(from, 0, moved); return; }
            tabs.splice(before ? to : to + 1, 0, moved);
            renderTabBar();
        }

        // ── tab bar 描画（tabs>=2 で表示・FR-TAB-01/05） ──
        function renderTabBar() {
            if (!tabBarEl) return;
            var show = tabs.length >= 2;
            tabBarEl.style.display = show ? 'flex' : 'none';
            // sprint 20260724-042927 (FR-SPC-01): サイドパネルの上端をタブバー下端に合わせるため、
            //   .notes-main-wrapper に --notes-tab-bar-height を set（非表示時 0px）。★early-return より前に置く
            //   （hide 経路でも 0px を確実に set する）。mainWrapper は tabBarEl.parentElement で導出（新 dep 不要）。
            var mw = tabBarEl.parentElement;
            if (mw && mw.style) {
                mw.style.setProperty('--notes-tab-bar-height', show ? (tabBarEl.offsetHeight + 'px') : '0px');
            }
            if (!show) { return; }
            var scrollEl = tabBarEl.querySelector('.notes-tab-bar-scroll');
            if (!scrollEl) {
                scrollEl = document.createElement('div');
                scrollEl.className = 'notes-tab-bar-scroll';
                tabBarEl.insertBefore(scrollEl, tabBarEl.firstChild);
            }
            scrollEl.innerHTML = '';
            for (var i = 0; i < tabs.length; i++) {
                (function(tab) {
                    var el = document.createElement('div');
                    el.className = 'notes-tab';
                    el.dataset.tabId = tab.id;
                    el.dataset.id = tab.filePath || '';
                    if (tab.id === activeId) el.dataset.active = 'true';
                    var titleEl = document.createElement('span');
                    titleEl.className = 'notes-tab-title';
                    titleEl.textContent = tab.title || basenameNoExt(tab.filePath);
                    titleEl.title = tab.filePath || '';
                    el.appendChild(titleEl);
                    var closeBtn = document.createElement('button');
                    closeBtn.className = 'notes-tab-close';
                    closeBtn.type = 'button';
                    closeBtn.innerHTML = '&times;';
                    closeBtn.setAttribute('aria-label', tmsg('tabCloseAria', 'Close tab'));
                    el.appendChild(closeBtn);
                    titleEl.addEventListener('click', function() { activateTab(tab.id); });
                    el.addEventListener('click', function(ev) {
                        if (ev.target === closeBtn) return;
                        activateTab(tab.id);
                    });
                    closeBtn.addEventListener('click', function(ev) {
                        ev.stopPropagation();
                        closeTab(tab.id);
                    });
                    // FR-TB-06: 全タブで右クリックメニュー（Open in Standalone は menu 内で md 限定）
                    el.addEventListener('contextmenu', function(ev) {
                        ev.preventDefault();
                        showTabContextMenu(ev, tab);
                    });
                    // FR-TB-03: タブ D&D 並べ替え
                    el.draggable = true;
                    el.addEventListener('dragstart', function(dev) {
                        _dragTabId = tab.id;
                        if (dev.dataTransfer) {
                            dev.dataTransfer.effectAllowed = 'move';
                            try { dev.dataTransfer.setData('text/plain', tab.id); } catch (e) {}
                        }
                    });
                    el.addEventListener('dragover', function(dev) {
                        if (!_dragTabId || _dragTabId === tab.id) return;
                        dev.preventDefault();
                        if (dev.dataTransfer) dev.dataTransfer.dropEffect = 'move';
                        var r = el.getBoundingClientRect();
                        showTabDropLine(el, dev.clientX < r.left + r.width / 2);
                    });
                    el.addEventListener('drop', function(dev) {
                        if (!_dragTabId || _dragTabId === tab.id) return;
                        dev.preventDefault();
                        var r = el.getBoundingClientRect();
                        moveTab(_dragTabId, tab.id, dev.clientX < r.left + r.width / 2);
                        _dragTabId = null;
                        removeTabDropLine();
                    });
                    el.addEventListener('dragend', function() {
                        _dragTabId = null;
                        removeTabDropLine();
                    });
                    scrollEl.appendChild(el);
                })(tabs[i]);
            }
            // ＋ ボタン（scroll の外・右端）
            var addBtn = tabBarEl.querySelector('.notes-tab-add');
            if (!addBtn) {
                addBtn = document.createElement('button');
                addBtn.className = 'notes-tab-add';
                addBtn.type = 'button';
                addBtn.innerHTML = '+';
                addBtn.setAttribute('aria-label', tmsg('tabNewAria', 'New tab (duplicate current)'));
                addBtn.addEventListener('click', function() {
                    var cur = getActive();
                    if (cur) openInNewTab(cur.filePath, cur.kind, cur.kind === 'folder' ? cur.title : undefined, viewerExtraOf(cur));
                });
                tabBarEl.appendChild(addBtn);
            }
            // アクティブタブを可視域へ（FR-TAB-05）
            var activeEl = scrollEl.querySelector('.notes-tab[data-active="true"]');
            if (activeEl && typeof activeEl.scrollIntoView === 'function') {
                try { activeEl.scrollIntoView({ inline: 'nearest', block: 'nearest' }); } catch (e) {}
            }
        }

        // ── 公開: 新タブを開く（FR-TAB-02。extra は FR-FV-13 — file タブの viewer 表示素材
        //   { viewerKind: 'pdf'|'html', viewerFileUri, viewerEmbedAllow? } を TabState にマージ。既存呼び出しは不変。
        //   viewerEmbedAllow = html の埋め込みの一覧 — spec 20261119-1746 SEC-1） ──
        function openInNewTab(filePath, kind, title, extra) {
            if (!filePath) return null;
            // 現アクティブの状態を退避 + flush（unload 前）
            if (getActive()) { captureActive(); flushBeforeUnload(); }
            var tab = makeTabState(filePath, kind, title);
            if (extra) { for (var k in extra) { if (Object.prototype.hasOwnProperty.call(extra, k)) tab[k] = extra[k]; } }
            tabs.push(tab);
            activeId = tab.id;
            loadTab(tab, 'new');   // 20261211-0047 D4: 新しいタブの道は開いたものだけから始まる
            renderTabBar();
            return tab.id;
        }

        // ── 公開: タブ切替（FR-TAB-03） ──
        function activateTab(id) {
            if (id === activeId) return;
            var idx = findIndex(id);
            if (idx < 0) return;
            captureActive();          // 1. 現アクティブを退避
            flushBeforeUnload();      // 2. flush 二段
            activeId = id;            // 3. load 予約 → openFile（updateData は非同期で返る）
            loadTab(tabs[idx], 'activate');   // 20261211-0047 D4: 切り替えは道の 1 歩にしない
            renderTabBar();
            // ★ scroll 復元は activateTab では行わない（DOM 未到達）。受信ハンドラ末尾で consume（§3b）。
        }

        // ── 公開: タブを閉じる（FR-TAB-04・最後の 1 タブは閉じない） ──
        function closeTab(id) {
            if (tabs.length <= 1) return; // 最後の 1 タブは閉じない
            var idx = findIndex(id);
            if (idx < 0) return;
            var wasActive = (id === activeId);
            if (wasActive) { captureActive(); flushBeforeUnload(); }
            else {
                // 非アクティブを閉じる: そのタブ自体に未送信編集は無い（アクティブのみ DOM）。flush 不要。
            }
            tabs.splice(idx, 1);
            if (wasActive) {
                // 隣（右優先・無ければ左）をアクティブ化
                var nextIdx = idx < tabs.length ? idx : tabs.length - 1;
                activeId = tabs[nextIdx].id;
                loadTab(tabs[nextIdx], 'activate');   // 20261211-0047 D4: 隣のタブの道のまま（閉じたタブの道は state ごと消える）
            }
            renderTabBar();
        }

        // ── 公開: このタブだけ残して他を全部閉じる（FR-TB-04） ──
        //   残すタブが非アクティブなら activateTab で正規経路（capture + flush 二段 + load）を通してから
        //   絞る。closeTab ループは「閉じるたびに隣へ切替 → loadTab」で無駄な host load が多発するため不可。
        function closeOtherTabs(id) {
            if (tabs.length <= 1) return;
            var idx = findIndex(id);
            if (idx < 0) return;
            if (id !== activeId) activateTab(id);
            tabs = [tabs[findIndex(id)]];
            renderTabBar();   // 1 タブ → tab bar 非表示
        }

        // ── cmd/ctrl+W: アクティブタブを閉じる（FR-TB-02） ──
        //   タブ 1 つのときは preventDefault しない = VS Code に流れて VS Code タブが閉じる（NFR-TB-01。
        //   webview keydown は preventDefault しなければ workbench keybinding に転送される — cmd+shift+x 先例）。
        if (!window.__notesTabCmdWWired) {
            window.__notesTabCmdWWired = true;
            document.addEventListener('keydown', function(e) {
                if (!(e.metaKey || e.ctrlKey) || e.shiftKey || e.altKey) return;
                if (e.key !== 'w' && e.key !== 'W') return;
                if (e.isComposing) return;
                if (tabs.length <= 1) return;   // 素通し（VS Code が閉じる）
                e.preventDefault();
                e.stopPropagation();
                closeTab(activeId);
            });
        }

        // ── 公開: 現タブで開く（Recent・FR-TAB-07。新タブを増やさない） ──
        // opts.noHistory: Recent の Back / Forward（host は Recent に記録しない — spec 20261027-1142 D3）。
        //   bridge.openFile の第 2 引数で host bridge まで通す。
        function openInActiveTab(filePath, kind, opts) {
            if (!filePath) return;
            var cur = getActive();
            if (!cur) { openInNewTab(filePath, kind); return; }
            // 2026-08-18 バグ修正（#16 ガードの精緻化）: 本経路は常にユーザー起点（Recent click 等）なので
            // folder タブでも遮断しない — folder view を畳んでから通常の差し替えに続行する
            //（旧: 早期 return で Recent が無反応になっていた。stray updateData の防御は syncActiveFile 側に残る）
            if (cur.kind === 'folder' && window.__folderViewDispatcher
                && typeof window.__folderViewDispatcher.hideFolderView === 'function') {
                window.__folderViewDispatcher.hideFolderView();
            }
            // 現アクティブを flush（内容差し替え前）
            flushBeforeUnload();
            cur.filePath = filePath;
            // kind 推定サイト 2/3（FR-FV-13）: 本経路は md/out 専用（file panel click / Recent 等）。
            // file タブが active でも md/out へ変換されるのは意図どおり（メインペインの実内容に同期）。
            // viewer（kind='file'）はこの経路を使わない — openInNewTab の明示 kind のみ
            cur.kind = kind || kindOfPath(filePath);
            cur.title = basenameNoExt(filePath);
            cur.mainScrollTop = 0;         // 別ファイルに切替＝スクロールは先頭
            cur.outlinerView = null;
            // サイドパネルは現タブのものを維持（Recent はメインペインのみ差し替え）
            pendingMainRestore = { mainScrollTop: 0, outlinerView: null, kind: cur.kind };
            pendingSidePanelRestore = null;
            if (typeof bridge.openFile === 'function') bridge.openFile(filePath, opts && opts.noHistory ? { noHistory: true } : undefined);
            renderTabBar();
        }

        // ── 受信ハンドラが末尾で呼ぶ: main scroll/outlinerView を同期復元して pending を消費（§3b） ──
        function consumePendingMainRestore() {
            var p = pendingMainRestore;
            pendingMainRestore = null;
            if (!p) return;
            if (p.kind === 'out' && p.outlinerView) {
                try { applyOutlinerView(p.outlinerView); } catch (e) {}
            }
            var el = getActiveMainScrollEl();
            if (el && typeof p.mainScrollTop === 'number') {
                el.scrollTop = p.mainScrollTop;   // 同期代入（paint 前確定・ADRL-SCROLL）
            }
        }

        // ── サイドパネル描画完了時に呼ぶ: scroll 同期復元（§5） ──
        function consumePendingSidePanelRestore() {
            var p = pendingSidePanelRestore;
            pendingSidePanelRestore = null;
            if (!p) return;
            var el = getSidePanelScrollEl();
            if (el && typeof p.scrollTop === 'number') { el.scrollTop = p.scrollTop; }
        }

        // ── node クリック等で現アクティブタブのサイドパネル状態を追随（§5） ──
        function updateActiveSidePanel(state) {
            var cur = getActive();
            if (cur) cur.sidePanel = state || cur.sidePanel;
        }

        // ── TASK-12（バグ修正）: メインペインの実ファイルが tab manager 非経由で変わった時
        //   （左ファイルパネル click / 検索ジャンプ等 → bridge.openFile → updateData）、アクティブタブの
        //   filePath/kind/title を実ファイルと同期する。これが無いと tab.filePath が stale のままになり、
        //   タブ再アクティブ化で loadTab→bridge.openFile(stale) が「1つ前のページ」を再オープンする。
        //   ★ bridge.openFile は呼ばない（re-entrancy 回避）。同一 filePath は no-op（scroll/view 温存）。
        //   sprint 20260724-063158 (FR-TP-04): 第3引数 title を受け、tab 名を実 title（Outliner title / md H1）にする。
        //   ★ title 更新は early-return より前に必ず行う（openInNewTab/openInActiveTab は cur.filePath を先に
        //     同期設定するので、後続 updateData→syncActiveFile が early-return しても title は反映される）。
        function syncActiveFile(filePath, kind, title) {
            var cur = getActive();
            if (!cur || !filePath) return;
            // kind 裁定 #16 防御（FR-FLV-25 / TC-FLV-38 ②b・2026-08-18 精緻化）: **folder view が実際に
            // 表示中**に来た md/out の updateData（= stray。外部 S3 リフレッシュ等）だけ遮断する。
            // folder view が畳まれた後（= ユーザーが tree click 等で md/out を開いた正規遷移）は通し、
            // タブの kind/filePath を実内容に同期する（旧: 無条件遮断で「タブは folder のまま面だけ md」の
            // 不整合と、tree click 後のタブ再 activate が folder view に巻き戻る問題があった）
            if (cur.kind === 'folder' && kind !== 'folder'
                && window.__folderViewDispatcher
                && typeof window.__folderViewDispatcher.isFolderViewShown === 'function'
                && window.__folderViewDispatcher.isFolderViewShown()) { return; }
            if (title) { cur.title = title; renderTabBar(); }   // ★ filePath 同一でも title は更新（early-return より前）
            if (cur.filePath === filePath) return;   // 同一ファイルの再 render → scroll/outlinerView を温存
            cur.filePath = filePath;
            // kind 推定サイト 3/3（FR-FV-13）: updateData は md/out の openFile 応答のみ（file タブは
            // bridge.openFile を呼ばないため file パスはここへ来ない）。file タブ active 中に md/out の
            // updateData が来た場合の md/out への変換は「メインペインの実内容への同期」で意図どおり
            cur.kind = kind || kindOfPath(filePath);
            if (!title) { cur.title = basenameNoExt(filePath); }  // title 未提供時のみ basename フォールバック
            cur.mainScrollTop = 0;                    // 別ファイルに変わった → scroll は先頭
            cur.outlinerView = null;
            renderTabBar();
        }

        // ── spec 20261211-0047-back-forward-browser-like D7: note 面の viewer（host の showNoteViewer — ツリーの添付・検索のヒット・
        //   In-App の file リンク・Recent の file・Back / Forward）が出たら、アクティブタブを kind 'file' に差し替える
        //   （folder view の FR-FLV-25 と同じ。kind は明示 — 拡張子の導出に通さない）。差し替えないと、タブを切り替えて戻ったときに
        //   前の md / .out を開き直し、そのタブの Back / Forward の道の今の位置（このファイル）とずれて Back が何もしないように見える。
        //   extra = { viewerKind, viewerFileUri, viewerEmbedAllow? }（openInNewTab の file タブと同じ形）。loadTab 経由（inTab）は呼ばない ──
        function syncActiveViewer(filePath, title, extra) {
            var cur = getActive();
            if (!cur || !filePath || !extra || !extra.viewerKind || !extra.viewerFileUri) return;
            cur.filePath = filePath;
            cur.kind = 'file';
            cur.title = title || String(filePath).replace(/^.*[\/\\]/, '');
            cur.viewerKind = extra.viewerKind;
            cur.viewerFileUri = extra.viewerFileUri;
            cur.viewerEmbedAllow = extra.viewerEmbedAllow;
            cur.mainScrollTop = 0;
            cur.outlinerView = null;
            renderTabBar();
        }

        // sprint 20260724-063158 (FR-TP-04): title/H1 変更の即時反映用。アクティブタブの title を更新。
        function updateActiveTabTitle(title) {
            var cur = getActive();
            if (!cur || !title) return;
            if (cur.title === title) return;
            cur.title = title;
            renderTabBar();
        }

        // ── 初期化: 初期タブ（開いているファイル）を登録 ──
        function initFirstTab(filePath, kind, title) {
            _tabSeq = 0;
            tabs = [];
            var tab = makeTabState(filePath, kind, title);
            tabs.push(tab);
            activeId = tab.id;
            renderTabBar(); // 1 タブなので display:none
            return tab.id;
        }

        var api = {
            openInNewTab: openInNewTab,
            activateTab: activateTab,
            closeTab: closeTab,
            closeOtherTabs: closeOtherTabs,
            moveTab: moveTab,
            openInActiveTab: openInActiveTab,
            initFirstTab: initFirstTab,
            getTabs: function() { return tabs.slice(); },
            getActiveId: function() { return activeId; },
            // spec 20261211-0047 D5: アクティブタブの state そのもの（history panel が tab.nav に道を持つ）
            getActiveTab: function() { return getActive(); },
            consumePendingMainRestore: consumePendingMainRestore,
            consumePendingSidePanelRestore: consumePendingSidePanelRestore,
            updateActiveSidePanel: updateActiveSidePanel,
            syncActiveFile: syncActiveFile,
            syncActiveViewer: syncActiveViewer,
            updateActiveTabTitle: updateActiveTabTitle,
        };
        window.__notesTabManager = api;
        return api;
    };
})();
