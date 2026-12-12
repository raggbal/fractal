/**
 * viewer-dispatcher.js — file viewer の note 面（Notes メインペインの viewer 表示切替）
 *
 * sprint 20260815-075428-file-viewer-3panes / FR-FV-06 / ADRL-0066 決定 3。
 * notes-md-dispatcher の第 3 状態ではなく**並列の新設モジュール**（md 分離制約）。
 * 双方向連携（design §6 — SYS-1 裁定）:
 *   viewer→他: showViewer が outliner/md コンテナを隠す
 *   他→viewer: notes-md-dispatcher の showOutliner/showMarkdown 冒頭の
 *              window.__viewerDispatcher?.hideViewer() hook（md 側 1 行 × 2）
 * stale 対策: hideViewer は viewer DOM を破棄する（display:none だけにしない —
 * notes-md-dispatcher の「innerHTML 非クリア」既知性質を踏襲しない。TC-FV-22 counterfactual）。
 *
 * 表示実体は window.__fileViewer（file-viewer.js — 1 実装 3 マウント）。
 */
(function () {
    'use strict';

    let viewerContainer = null;

    function ensureContainer() {
        if (viewerContainer && document.body.contains(viewerContainer)) { return viewerContainer; }
        viewerContainer = document.createElement('div');
        viewerContainer.id = 'viewerContainer';
        // 第 7 ラウンド③: .notes-main-wrapper は [tab-bar | container] の縦 flex のため inset:0 は
        // タブ strip ごと覆う（file タブが「開かない」ように見える）。md .side-panel と同じく
        // top はタブバー変数（strip 非表示時は 0px で従来どおり全高 — TC-FV-73 が番人）
        viewerContainer.style.cssText = 'display:none; position:absolute; ' +
            'top: var(--notes-tab-bar-height, 0px); left:0; right:0; bottom:0; z-index:50; ' +
            'background: var(--fr-color-bg-app, #fff); flex-direction: column;';
        // メインペイン内（outliner/markdown コンテナの兄弟）にマウントする — body 直下だと
        // タブバー・ファイルパネルまで覆う全画面被りになる（実機検収 2026-08-15）。
        // .notes-main-wrapper は position:relative（notes-body-html.js:215）なので inset:0 が
        // メインペインにだけ効く。wrapper が無いハーネス等では body に縮退
        const wrapper = document.querySelector('.notes-main-wrapper')
            || document.querySelector('.outliner-container')?.parentElement
            || document.body;
        wrapper.appendChild(viewerContainer);
        return viewerContainer;
    }

    function setPaneDisplay(id, value) {
        const el = document.getElementById(id);
        if (el) { el.style.display = value; }
    }

    // file panel 折り畳み時の再表示ボタン（≡）を viewer ツールバーにも置く。
    // 既存の #notesPanelToggleBtn は outliner pane 内にあり viewer 表示中は隠れるため、
    // panel を閉じると二度と開けなくなる（実機検収 2026-08-15）。クリック処理は
    // notes-file-panel.js の document delegation（.notes-panel-toggle-btn を closest 判定）に相乗り
    function ensureToggleStyle() {
        if (document.getElementById('viewer-panel-toggle-style')) { return; }
        const style = document.createElement('style');
        style.id = 'viewer-panel-toggle-style';
        style.textContent = [
            // 大きさ・余白・間隔は notes-body-html.js の note 面のヘッダーの共通の値（--notes-hdr-*）。ここは見た目の地と出し分け・並び順だけ
            '.viewer-toolbar .notes-panel-toggle-btn { display: none; background: transparent; border: none;',
            '  cursor: pointer; opacity: 0.7; order: -1; }',
            '.viewer-toolbar .notes-panel-toggle-btn:hover { opacity: 1; }',
            '.notes-file-panel.collapsed ~ .notes-main-wrapper .viewer-toolbar .notes-panel-toggle-btn { display: flex; }',
        ].join('\n');
        document.head.appendChild(style);
    }

    /** note 面に viewer を表示（outliner/md を隠す） */
    function showViewer(kind, fileUri, fileName, filePath, opts) {
        // md sidepanel（.side-panel.open = z-index:100）が開いていると viewer（z-index:50）に被さるため
        // 排他で閉じる。DOM 直参照でなく既存 close ボタンの click = md 側コードへの直接依存を持たない
        // 弱結合（viewer-side-panel.js:72-79 の既存 precedent と同型）。全 note 面 viewer 表示経路
        // （In-App file link / file panel クリック / 検索ヒット）が showViewer を通るのでここ 1 箇所で効く。
        try {
            const mdCloseBtn = document.querySelector('.side-panel.open .side-panel-close');
            if (mdCloseBtn) { mdCloseBtn.click(); }
        } catch { /* md sidepanel 不在は正常 */ }
        // folder view と排他（FR-FLV-10 / sprint 20260817-053313）
        try {
            if (window.__folderViewDispatcher) { window.__folderViewDispatcher.hideFolderView(); }
        } catch { /* folder view 不在は正常 */ }
        // canvas と排他（spec 20261201-1713-canvas D3 — destroy で canvas の未送信の保存を flush してから隠す）
        try {
            if (window.__notesCanvasDispatcher) { window.__notesCanvasDispatcher.hideCanvas(); }
        } catch { /* canvas 不在は正常 */ }
        const container = ensureContainer();
        ensureToggleStyle();
        // 表示前に必ず再構築（stale 表示の構造的防止 — 前回の内容を持ち越さない）
        container.textContent = '';
        setPaneDisplay('outlinerContainer', 'none');
        setPaneDisplay('markdownContainer', 'none');
        container.style.display = 'flex';
        if (window.__fileViewer) {
            // FR-FV-13: opts.inTab（file タブ経由の表示 — loadTab が渡す）を buildToolbar の
            // 面別出し分けへ伝搬（findQuery/locHint = FR-VFB-04 の自動 find）
            window.__fileViewer.open(kind, fileUri, container, filePath, {
                inTab: !!(opts && opts.inTab),
                findQuery: (opts && opts.findQuery) || '',
                locHint: (opts && opts.locHint) || '',
                // html の埋め込みの一覧（host が実体で確かめたもの — spec 20261119-1746 SEC-1。無ければ埋め込まない）
                embedAllow: (opts && Array.isArray(opts.embedAllow)) ? opts.embedAllow : undefined,
            });
            // open は toolbar を同期構築する（最初の await より前）— ≡ ボタンを先頭に追加
            const bar = container.querySelector('.viewer-toolbar');
            if (bar && !bar.querySelector('.notes-panel-toggle-btn')) {
                const toggle = document.createElement('button');
                toggle.className = 'notes-panel-toggle-btn';
                toggle.title = 'Show file panel (Cmd+\\)';
                toggle.innerHTML = '&#9776;';
                bar.insertBefore(toggle, bar.firstChild);
                // パネルを閉じたときは ≡ の右に Recent の < >（notes-history-panel.js。表示の出し分けは notes-body-html.js の CSS）
                if (typeof window.__mountNotesHeaderHistoryNav === 'function') { window.__mountNotesHeaderHistoryNav(toggle, 'viewer'); }
            }
        }
        // spec 20261211-0047-back-forward-browser-like D7: note 面の viewer はアクティブタブの中身 — タブを kind 'file' に差し替える
        //（folder-view-dispatcher の FR-FLV-25 と同じ。タブを切り替えて戻るとこのファイルが出て、そのタブの道の今の位置と合う）。
        // loadTab 経由（opts.inTab）はタブ状態を tab manager が持っているので差し替えない（re-entrancy 回避）
        if (!(opts && opts.inTab) && filePath && window.__notesTabManager
            && typeof window.__notesTabManager.syncActiveViewer === 'function') {
            window.__notesTabManager.syncActiveViewer(filePath, fileName, {
                viewerKind: kind,
                viewerFileUri: fileUri,
                viewerEmbedAllow: (opts && Array.isArray(opts.embedAllow)) ? opts.embedAllow : undefined,
            });
        }
    }

    /** viewer を隠し DOM を破棄（既存タブ切替の hook からも呼ばれる — 復帰は呼び出し側の責務） */
    function hideViewer() {
        if (!viewerContainer) { return; }
        viewerContainer.style.display = 'none';
        // stale 対策の核: iframe/canvas を DOM から破棄（counterfactual: 破棄しないと TC-FV-22 RED）
        if (window.__fileViewer) { window.__fileViewer.destroy(viewerContainer); }
        viewerContainer.textContent = '';
    }

    function isViewerShown() {
        return !!(viewerContainer && viewerContainer.style.display !== 'none');
    }

    window.__viewerDispatcher = { showViewer, hideViewer, isViewerShown };

    // host からの message（notesEditorProvider の sink 分岐が送る）
    window.addEventListener('message', (event) => {
        const msg = event.data;
        if (msg && msg.type === 'showNoteViewer') {
            // FR-VFB-04: findQuery/locHint を viewer へ透過（検索ヒット → 自動 find）。embedAllow も透過（spec 20261119-1746 SEC-1）
            showViewer(msg.kind, msg.fileUri, msg.fileName, msg.filePath, { findQuery: msg.findQuery || '', locHint: msg.locHint || '', embedAllow: msg.embedAllow });
        } else if (msg && msg.type === 'hideNoteViewer') {
            hideViewer();
        }
    });
})();
