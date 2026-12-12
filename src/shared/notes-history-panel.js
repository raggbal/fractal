// notes-history-panel.js — note sidepanel 下部の「最近開いたファイル履歴」パネル（FR-HP-01/04/05/06/07）
//
// 描画（最新順リスト）・開閉トグル（collapsed 小バー）・縦 D&D resize・クリック開き分け（kind 別）を担う。
// spec 20261027-1142-recent-history-nav（D3-D5）: Back / Forward（Notes パネル最上段の右端のボタン）も担う。
//   Back / Forward は entry の pane で開き直し、host には noHistory で頼む（移動は Recent に記録しない）。
// spec 20261211-0047-back-forward-browser-like（D1 – D3）: Back / Forward の道は Recent の一覧と分けて、ブラウザと同じにする。
//   道（trail）と今の位置（pos）はこの webview のメモリにだけ持つ。Recent の一覧は今までどおり開いた順に全部（タブに関係なく）。
//   D4 – D7: 道はタブごと（ブラウザのタブと同じ — Notes のタブの state の tab.nav に置く。タブの無い面はパネルに 1 本）。
// notesWebviewContent.ts（本番）と build-standalone-notes.js（standalone）の両方に inline される。
// 永続化は host（outline.note）が担い、本 JS は DOM 操作 + bridge 呼び出しのみ。
(function() {
    'use strict';

    var ICON = {
        'note-md': '<svg class="side-panel-history-item-icon" xmlns="http://www.w3.org/2000/svg" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M14 2v4a2 2 0 0 0 2 2h4"/><text x="8" y="19" font-size="8" font-weight="700" stroke="none" fill="currentColor">M</text></svg>',
        'out': '<svg class="side-panel-history-item-icon" xmlns="http://www.w3.org/2000/svg" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="8" y1="6" x2="21" y2="6"/><line x1="8" y1="12" x2="21" y2="12"/><line x1="8" y1="18" x2="21" y2="18"/><line x1="3" y1="6" x2="3.01" y2="6"/><line x1="3" y1="12" x2="3.01" y2="12"/><line x1="3" y1="18" x2="3.01" y2="18"/></svg>',
        // ★reopen 2026-07-23: page-md kind 廃止（page md も note-md で記録）。legacy page-md entry は note-md icon にフォールバック。
        // FR-RCT（sprint 20260822-051129）: folder link（🔗 相当の link アイコン）/ file（📎 相当のクリップ）
        'folder': '<svg class="side-panel-history-item-icon" xmlns="http://www.w3.org/2000/svg" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/></svg>',
        // spec 20261201-1713-canvas: canvas（ツリーと同じ「枠 + 付箋 2 枚と矢印」）
        'canvas': '<svg class="side-panel-history-item-icon" xmlns="http://www.w3.org/2000/svg" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="18" height="18" rx="2"/><rect x="6.5" y="6.5" width="4.5" height="4.5" rx="0.5"/><rect x="13" y="13" width="4.5" height="4.5" rx="0.5"/><path d="M11 9h3.5a1 1 0 0 1 1 1v3"/></svg>',
        'file': '<svg class="side-panel-history-item-icon" xmlns="http://www.w3.org/2000/svg" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m21.44 11.05-9.19 9.19a6 6 0 0 1-8.49-8.49l8.57-8.57A4 4 0 1 1 18 8.84l-8.59 8.57a2 2 0 0 1-2.83-2.83l8.49-8.48"/></svg>',
    };

    function escapeHtml(s) {
        return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    }

    /**
     * @param deps {
     *   panelEl, listEl, toggleEl, resizeHandleEl,  // DOM 要素
     *   backEl, forwardEl,                          // D3: Back / Forward ボタン（無ければ Back / Forward なし）
     *   bridge,                                     // { openFile(id, opts?), historyOpenFile(absPath, opts?),
     *                                               //   historyOpenInSidePanel(absPath),
     *                                               //   saveHistoryPanelCollapsed(bool), saveHistoryPanelHeight(px) }
     *                                               //   opts = { noHistory: true }（Back / Forward のときだけ）
     *   initialHistory, initialHeight, initialCollapsed,
     * }
     */
    /**
     * パネルを閉じたときに note 面のヘッダーへ出す Recent の < > を、ref の直後に入れる（viewer / folder view の JS で作る toolbar 用。
     * md / outliner は template に notes-body-html.js の generateNotesHistoryNavHtml で入っている）。
     * パネル最上段の #notesHistoryBack / Forward を写すので、アイコンと title はパネルと同じ。既にあれば何もしない
     */
    window.__mountNotesHeaderHistoryNav = function(ref, variant) {
        if (!ref || !ref.parentNode) return;
        if (ref.parentNode.querySelector('.notes-header-history-btn')) return;
        var srcs = [document.getElementById('notesHistoryBack'), document.getElementById('notesHistoryForward')];
        var after = ref;
        for (var i = 0; i < srcs.length; i++) {
            if (!srcs[i]) return;
            var b = srcs[i].cloneNode(true);
            b.removeAttribute('id');
            b.removeAttribute('disabled');
            b.className = 'notes-header-history-btn notes-header-history-btn--' + variant;
            b.setAttribute('data-notes-history-nav', i === 0 ? 'back' : 'forward');
            after.parentNode.insertBefore(b, after.nextSibling);
            after = b;
        }
    };

    window.__initNotesHistoryPanel = function(deps) {
        var panelEl = deps.panelEl;
        var listEl = deps.listEl;
        var toggleEl = deps.toggleEl;
        var resizeHandleEl = deps.resizeHandleEl;
        var bridge = deps.bridge || {};
        if (!panelEl || !listEl) return null;

        // 初期状態
        if (typeof deps.initialHeight === 'number' && deps.initialHeight > 0) {
            panelEl.style.height = deps.initialHeight + 'px';
        }
        if (deps.initialCollapsed) {
            panelEl.classList.add('collapsed');
        }

        var backEl = deps.backEl || null;
        var forwardEl = deps.forwardEl || null;

        // ── Back / Forward の道（spec 20261211-0047-back-forward-browser-like D1 / D2 / D4 / D5。webview のメモリだけ） ──
        // items = 最後に描画した Recent の一覧（最新が先頭・開いた順に全部 — 20261027-1142 D1。パネルに 1 つ・タブに関係なく全部）。
        // 道 nav = { trail: Back / Forward の道（古い → 新しい）, pos: 道の今の位置（trail の index）, seeded, expect }。道は Recent の一覧と分ける
        // （ブラウザと同じ）:
        //   - 新しく開いた（host が Recent の先頭に積んだ）: 今の位置より先（Forward の側）を道から外し、今の位置の後に足す
        //   - 今の位置と同じもの（kind・id）を開き直した: 道は変えない（同じものを 2 つ積まない）
        //   - Back / Forward の移動: host は Recent に記録しない（noHistory）ので、道も伸びない
        //   - 20261211-0047 D3: 道に足すのは、この画面で開いた行（host が openedHere を付けた行）だけ。同期・ほかの画面が足した行と、外のアプリで
        //     開いたもの（externalApp — Fractal のビューアで見られない file）は足さない（Recent の一覧には残る）
        // D4 / D5: 道はタブごと（ブラウザのタブと同じ）。Notes のタブの state（tab.nav — notes-tab-manager.js）に置き、新しく開いた行は
        //   アクティブタブの道に足す（サイドパネルで開いたものは、そのサイドパネルのあるタブの道 — D6）。新しいタブは開いたものだけから始まり
        //   （onTabLoad 'new'）、タブの切り替えは道の 1 歩にしない（onTabLoad 'activate' — 切り替えで host が Recent に記録する行を expect に
        //   覚えておき、届いたら足さない）。タブを閉じれば道は state ごと消える。タブの無い面（tab manager の無いハーネス）はパネルに 1 本。
        // パネルを開いた直後の最初のタブ（道がまだ無い — tab.nav が null）は Recent の一覧を古い順に並べたものを道にする（再起動の後も
        // Back で前に開いたものへ戻れる）。
        var items = [];
        var lastTop = null;      // 最後に描画した Recent の先頭（次の描画で、その後に開いたものを見分ける）
        var TRAIL_MAX = 50;      // Recent（HISTORY_MAX）と同じ。ブラウザ（Chromium）の 1 タブの戻る履歴の上限も 50

        // seeded = false: まだ道が無い（次の描画で Recent の一覧から作る）。expect = タブの切り替えで host が記録する行（D4）
        function newNav(seeded) { return { trail: [], pos: -1, seeded: !!seeded, expect: null }; }
        var panelNav = newNav(false);   // タブの無い面の道（パネルに 1 本）
        function tabManager() {
            var tm = window.__notesTabManager;
            return (tm && typeof tm.getActiveTab === 'function') ? tm : null;
        }
        function navOfTab(tab) {
            if (!tab.nav) { tab.nav = newNav(false); }
            return tab.nav;
        }
        // いまの道（アクティブタブの道。タブが無ければパネルの道）
        function curNav() {
            var tm = tabManager();
            var tab = tm ? tm.getActiveTab() : null;
            return tab ? navOfTab(tab) : panelNav;
        }
        // 道を全部（タブの道とパネルの道 — 描画のたびに Recent の missing・title をそろえる。後ろのタブに切り替えたときに古い印で押せる / 押せないを出さない）
        function allNavs() {
            var out = [panelNav];
            var tm = tabManager();
            var tabs = (tm && typeof tm.getTabs === 'function') ? tm.getTabs() : [];
            for (var i = 0; i < tabs.length; i++) { if (tabs[i] && tabs[i].nav) out.push(tabs[i].nav); }
            return out;
        }

        function sameItem(a, b) { return !!a && !!b && a.kind === b.kind && a.id === b.id; }
        // 20261211-0047 D3: 道に載せられる行か（外のアプリで開いたものは載せない — ブラウザのダウンロードと同じ）
        function onTrail(e) { return !!e && !e.externalApp; }
        function copyEntry(e) {
            var o = {};
            for (var k in e) { if (Object.prototype.hasOwnProperty.call(e, k)) o[k] = e[k]; }
            return o;
        }
        // D4: タブの中身を道の entry に（Recent の行と同じ kind・id: md のタブは note-md、ほかはタブの kind。id はタブの filePath —
        // md / .out / canvas / file は絶対パス、folder は folderLinkId）。中身の分からないタブ（filePath が無い・file タブの URL だけ）は null
        function entryOfTab(tab) {
            if (!tab || !tab.filePath) return null;
            var kind = tab.kind === 'md' ? 'note-md' : tab.kind;
            if (kind !== 'note-md' && kind !== 'out' && kind !== 'canvas' && kind !== 'folder' && kind !== 'file') return null;
            if (kind === 'file' && /^[a-z][a-z0-9+.-]*:\/\//i.test(String(tab.filePath))) return null;
            return { kind: kind, id: tab.filePath, title: tab.title || '', pane: 'main' };
        }

        // 前の描画の後に開いたもの（最新が先頭）。前の先頭（kind・id・ts）が一覧にあれば、その上が新しく開いたもの。
        // 前の先頭が無く、先頭が前の先頭と同じもの = 同じものを続けて開いた（host が直前と同じを 1 件にまとめた — 20261027-1142 D1）。
        // どちらでもない（外 — 同期・ほかの画面 — が一覧を入れ替えた）は、このパネルで開いたものではないので道に足さない。
        // 外が前の先頭の上に足した行は、ここでは返るが openedHere が無いので render が道に足さない（20261211-0047 D3）
        function openedSinceLastRender(list) {
            if (!lastTop) return list.slice();
            for (var i = 0; i < list.length; i++) {
                if (sameItem(list[i], lastTop) && list[i].ts === lastTop.ts) return list.slice(0, i);
            }
            if (list.length && sameItem(list[0], lastTop)) return [list[0]];
            return [];
        }

        function pushOpened(n, entry) {
            if (sameItem(n.trail[n.pos], entry)) {
                // 今の位置と同じものを開き直した → 道は変えない（ts・pane・title は Recent の新しい行にそろえる）
                n.trail[n.pos] = copyEntry(entry);
                return;
            }
            n.trail = n.trail.slice(0, n.pos + 1);   // 今の位置より先（Forward の側）を道から外す
            n.trail.push(copyEntry(entry));
            if (n.trail.length > TRAIL_MAX) n.trail = n.trail.slice(n.trail.length - TRAIL_MAX);
            n.pos = n.trail.length - 1;
        }

        // D4: タブの切り替えで host が記録した行か（onTabLoad が expect に覚えた kind・id・pane）。当たったら expect から外して true
        function takeExpected(n, row) {
            if (!n.expect || !n.expect.length) return false;
            var pane = row.pane === 'side' ? 'side' : 'main';
            for (var i = 0; i < n.expect.length; i++) {
                if (sameItem(n.expect[i], row) && n.expect[i].pane === pane) { n.expect.splice(i, 1); return true; }
            }
            return false;
        }

        // 道の entry の「開けない」（missing）・外のアプリ（externalApp）と title を、Recent の一覧の同じもの（kind・id）の一番新しい行に
        // そろえる。一覧に無い entry は前のまま
        function refreshTrail(n, list) {
            for (var t = 0; t < n.trail.length; t++) {
                for (var i = 0; i < list.length; i++) {
                    if (!sameItem(list[i], n.trail[t])) continue;
                    if (list[i].missing) { n.trail[t].missing = true; } else { delete n.trail[t].missing; }
                    if (list[i].externalApp) { n.trail[t].externalApp = true; } else { delete n.trail[t].externalApp; }
                    if (list[i].title) n.trail[t].title = list[i].title;
                    break;
                }
            }
        }

        // D5: step 方向（-1 = Back = 古い方 / +1 = Forward = 新しい方）で開ける道の位置。無ければ -1。
        // 開けない entry（host が missing を付けた = 消えたファイル等）・外のアプリで開くようになったもの（20261211-0047 D3）は飛ばす。
        function findTarget(n, step) {
            for (var i = n.pos + step; i >= 0 && i < n.trail.length; i += step) {
                if (n.trail[i] && !n.trail[i].missing && onTrail(n.trail[i])) return i;
            }
            return -1;
        }

        // 今の位置の Recent の行（同じ kind・id・ts。無ければ同じもの（kind・id）の一番新しい行。無ければ -1）
        function currentRow() {
            var n = curNav();
            var cur = n.trail[n.pos];
            if (!cur) return -1;
            var fallback = -1;
            for (var i = 0; i < items.length; i++) {
                if (!sameItem(items[i], cur)) continue;
                if (items[i].ts === cur.ts) return i;
                if (fallback < 0) fallback = i;
            }
            return fallback;
        }

        // D5: 端（開ける entry が無い方向）は押せない。現在位置を Recent で強調表示（20261211-0047 D4: いまのタブの道で）
        function updateNav() {
            var n = curNav();
            var canBack = findTarget(n, -1) >= 0;
            var canForward = findTarget(n, 1) >= 0;
            if (backEl) backEl.disabled = !canBack;
            if (forwardEl) forwardEl.disabled = !canForward;
            // パネルを閉じたときに note 面のヘッダーに出す < >（.notes-header-history-btn）は、作り直される DOM にあるので
            // <html> の属性で押せるかを伝える（CSS が薄くして押せなくする — notes-body-html.js）
            var root = document.documentElement;
            if (root) {
                root.setAttribute('data-notes-history-back', canBack ? '1' : '0');
                root.setAttribute('data-notes-history-forward', canForward ? '1' : '0');
            }
            var row = currentRow();
            var els = listEl.querySelectorAll('.side-panel-history-item');
            for (var i = 0; i < els.length; i++) {
                var cur = i === row;
                els[i].classList.toggle('is-current', cur);
                if (cur) { els[i].setAttribute('aria-current', 'true'); } else { els[i].removeAttribute('aria-current'); }
            }
        }

        // D4: entry の pane で開き直す（side → sidepanel、main → メイン）。noHistory = 記録しない（D3）
        function openForNav(entry) {
            var noRec = { noHistory: true };
            if (entry.pane === 'side' && (entry.kind === 'note-md' || entry.kind === 'file')) {
                if (typeof bridge.historyOpenInSidePanel === 'function') bridge.historyOpenInSidePanel(entry.id);
                return;
            }
            if (entry.kind === 'folder') {
                // 一覧 click と同じ webview 内 dispatcher（opts.noHistory は host への folderViewOpened に載る）
                if (window.__folderViewDispatcher && typeof window.__folderViewDispatcher.showFolderView === 'function') {
                    window.__folderViewDispatcher.showFolderView(entry.id, entry.title || 'Folder', noRec);
                }
                return;
            }
            if (entry.kind === 'file') {
                if (typeof bridge.historyOpenFile === 'function') bridge.historyOpenFile(entry.id, noRec);
                return;
            }
            if (typeof bridge.openFile === 'function') bridge.openFile(entry.absPath || entry.id, noRec);
        }

        // 20261211-0047 D4: いまのタブの道の中だけで動く（開き直すのもいまのタブ — md / .out / canvas は openInActiveTab）
        function navigate(step) {
            var n = curNav();
            var target = findTarget(n, step);
            if (target < 0) return false;
            n.pos = target;
            updateNav();
            openForNav(n.trail[target]);
            return true;
        }
        function back() { return navigate(-1); }
        function forward() { return navigate(1); }

        // D4 / D5: notes-tab-manager.js の loadTab が、タブを出すとき（host に頼む前）に呼ぶ。
        //   how 'new'（Cmd/Ctrl+Shift+クリック・新しいタブで開く・file タブ・リンクカードの新しいタブ・タブの複製）: 道は開いたものだけから始まる
        //     （このタブの中身 1 つ。host が記録して届く行は今の位置と同じなので道は変わらない — webview の中だけで開く file タブは届かない）
        //   how 'activate'（タブの切り替え・閉じたタブの隣）: 道の 1 歩にしない。この load で host が Recent に記録する行（loads.main = タブの
        //     中身・loads.side = 開き直すサイドパネルの md — Recent の一覧は今までどおり記録する）を expect に覚え、届いたら道に足さない
        function onTabLoad(how, tab, loads) {
            if (!tab) return;
            if (how === 'new') {
                tab.nav = newNav(true);
                var start = entryOfTab(tab);
                if (start) { tab.nav.trail.push(start); tab.nav.pos = 0; }
            } else if (how === 'activate') {
                var n = navOfTab(tab);
                n.expect = [];
                var main = (loads && loads.main) ? entryOfTab(tab) : null;
                if (main) n.expect.push(main);
                if (loads && loads.side) n.expect.push({ kind: 'note-md', id: loads.side, pane: 'side' });
            }
            updateNav();
        }
        if (backEl) backEl.addEventListener('click', function(e) { e.preventDefault(); back(); });
        if (forwardEl) forwardEl.addEventListener('click', function(e) { e.preventDefault(); forward(); });
        // ヘッダーの < >（パネルを閉じたとき）は、md の DOM が updateData で作り直されても効くよう document で拾う
        if (!window.__notesHeaderHistoryNavWired) {
            window.__notesHeaderHistoryNavWired = true;
            document.addEventListener('click', function(e) {
                var t = e.target;
                var btn = t && t.closest ? t.closest('.notes-header-history-btn') : null;
                if (!btn) return;
                e.preventDefault();
                var panel = window.__notesHistoryPanel;
                if (!panel) return;
                if (btn.getAttribute('data-notes-history-nav') === 'back') { panel.back(); } else { panel.forward(); }
            });
        }

        // ── 描画（最新順・FR-HP-04） ──
        function render(history) {
            listEl.innerHTML = '';
            items = Array.isArray(history) ? history : [];
            var n = curNav();   // 20261211-0047 D4: 新しく開いたものはアクティブタブの道へ
            if (!n.seeded) {
                // パネルを開いた直後（最初のタブ）: Recent の一覧（最新が先頭）を古い順に並べて道にし、今の位置は一番新しいもの（外のアプリで
                // 開いたものは載せない — 20261211-0047 D3）
                n.seeded = true;
                n.trail = items.filter(onTrail).slice(0, TRAIL_MAX).reverse().map(copyEntry);
                n.pos = n.trail.length - 1;
            } else {
                // D1: 前の描画の後に開いたものを古い順に道へ（今の位置より先は外れる）。Back / Forward の移動は Recent に無いので足さない。
                // 20261211-0047 D3: この画面で開いた行（openedHere）だけ。外のアプリで開いたものは足さない
                var opened = openedSinceLastRender(items);
                for (var k = opened.length - 1; k >= 0; k--) {
                    var row = opened[k];
                    if (!row.openedHere || !onTrail(row)) continue;
                    if (takeExpected(n, row)) {
                        // D4: タブの切り替えで host が記録した行（そのタブの中身・開き直したサイドパネル）は道の 1 歩にしない
                        if (sameItem(n.trail[n.pos], row)) n.trail[n.pos] = copyEntry(row);
                        continue;
                    }
                    n.expect = null;   // 切り替えの後にほかのものを開いた — 残った expect（届かなかった記録）は捨てる
                    pushOpened(n, row);
                }
            }
            lastTop = items.length ? copyEntry(items[0]) : null;
            var navs = allNavs();
            for (var r = 0; r < navs.length; r++) refreshTrail(navs[r], items);
            for (var i = 0; i < items.length; i++) {
                (function(entry) {
                    var el = document.createElement('div');
                    el.className = 'side-panel-history-item';
                    el.dataset.kind = entry.kind;
                    el.dataset.id = entry.id;
                    el.dataset.pane = entry.pane === 'side' ? 'side' : 'main';
                    if (entry.missing) el.classList.add('is-missing');
                    el.innerHTML = (ICON[entry.kind] || ICON['note-md'])
                        + '<span class="side-panel-history-item-title">' + escapeHtml(entry.title || entry.id) + '</span>';
                    el.title = entry.id;
                    el.addEventListener('click', function() {
                        // D4: 一覧から選んだときは pane によらず常にメイン（従来どおり・記録する = 新しく開いた扱い）。
                        // FR-RCT: kind 分岐（folder = webview 内 dispatcher / file = host clamp 付き open）。
                        if (entry.kind === 'folder') {
                            if (window.__folderViewDispatcher && typeof window.__folderViewDispatcher.showFolderView === 'function') {
                                window.__folderViewDispatcher.showFolderView(entry.id, entry.title || 'Folder');
                            }
                            return;
                        }
                        if (entry.kind === 'file') {
                            if (typeof bridge.historyOpenFile === 'function') bridge.historyOpenFile(entry.id);
                            return;
                        }
                        // ★reopen 2026-07-23: FR-HP-05 全メインペイン統一。md/out は openFile（絶対パス）で
                        //   メインペインに開く（legacy page-md entry は absPath 優先 — HISTORY_MAX で流れる）。
                        if (typeof bridge.openFile === 'function') bridge.openFile(entry.absPath || entry.id);
                    });
                    listEl.appendChild(el);
                })(items[i]);
            }
            updateNav();
        }
        render(deps.initialHistory);

        // ── 開閉トグル（FR-HP-06） ──
        if (toggleEl) {
            toggleEl.addEventListener('click', function() {
                var collapsed = panelEl.classList.toggle('collapsed');
                if (typeof bridge.saveHistoryPanelCollapsed === 'function') bridge.saveHistoryPanelCollapsed(collapsed);
            });
        }

        // ── 縦 D&D resize（FR-HP-07・横 setupSidePanelResize を縦に転用） ──
        if (resizeHandleEl) {
            var resizing = false, startY = 0, startH = 0;
            resizeHandleEl.addEventListener('mousedown', function(e) {
                if (panelEl.classList.contains('collapsed')) return;
                e.preventDefault();
                e.stopPropagation();
                resizing = true;
                startY = e.clientY;
                startH = panelEl.offsetHeight;
                document.body.style.cursor = 'ns-resize';
                document.body.style.userSelect = 'none';
                // ドラッグ中は sidepanel の iframe/editor がマウスを吸わないように
                var container = panelEl.parentElement;
                var iframes = container ? container.querySelectorAll('iframe') : [];
                iframes.forEach(function(f) { f.style.pointerEvents = 'none'; });
                document.addEventListener('mousemove', onMove);
                document.addEventListener('mouseup', onEnd);
            });
            function onMove(e) {
                if (!resizing) return;
                // 上へドラッグ = history を高く（clientY が小さくなる → newH 増）
                var newH = startH + (startY - e.clientY);
                var container = panelEl.parentElement;
                var maxH = container ? container.offsetHeight * 0.6 : 600;
                newH = Math.max(80, Math.min(newH, maxH));
                panelEl.style.height = newH + 'px';
            }
            function onEnd() {
                if (!resizing) return;
                resizing = false;
                document.body.style.cursor = '';
                document.body.style.userSelect = '';
                var container = panelEl.parentElement;
                var iframes = container ? container.querySelectorAll('iframe') : [];
                iframes.forEach(function(f) { f.style.pointerEvents = ''; });
                document.removeEventListener('mousemove', onMove);
                document.removeEventListener('mouseup', onEnd);
                if (typeof bridge.saveHistoryPanelHeight === 'function') bridge.saveHistoryPanelHeight(panelEl.offsetHeight);
            }
        }

        // structure 更新（notesFileListChanged）で history が来たら再描画するための外部 API。
        // getCursor = 今の位置の Recent の行（一覧の index。0 = 最新。無ければ -1 — 強調表示の行と同じ）
        // onTabLoad = notes-tab-manager.js がタブを出すときに呼ぶ（20261211-0047 D4 / D5）
        return { render: render, back: back, forward: forward, getCursor: currentRow, onTabLoad: onTabLoad };
    };
})();
