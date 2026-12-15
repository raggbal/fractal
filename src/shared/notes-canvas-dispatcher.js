// notes-canvas-dispatcher.js — Notes のメインペインの canvas（kind 'canvas'）表示切替（spec 20261201-1713-canvas D3）
//
// notes-md-dispatcher（md）・viewer-dispatcher（file）と並ぶ第 3 の面。updateData (kind='canvas') を受けて
// outliner / md のコンテナを隠し、.canvas-container に window.FractalCanvas（src/webview/canvas.js）を開く。
// 双方向の排他:
//   canvas→他: showCanvas が outliner / md / viewer / folder view を隠す
//   他→canvas: notes-md-dispatcher の showOutliner / showMarkdown・viewer-dispatcher の showViewer・
//              folder-view-dispatcher の showFolderView の冒頭の window.__notesCanvasDispatcher?.hideCanvas()
//              （hide は FractalCanvas.destroy = 編集中の文字も含めて未送信の保存を flush）
// 保存・リンクの解決・画像の保存は開いた canvas の filePath を付けて host に送る（main pane が別のファイルに
// 切り替わった後に遅れて届いても、その canvas にだけ書く — D6）。
// 本番 webview と standalone-notes build の両方から __initNotesCanvasDispatcher(deps) で初期化する
// （standalone build は body/script をハードコードするため build-standalone-notes.js にも inline すること）。
(function() {
    'use strict';

    /** ツリーの md / .out / canvas の D&D で積む In-App リンク（notes-file-panel.js の dragstart と対） */
    var TREE_LINKS_MIME = 'application/x-fractal-tree-links';
    var FRACTAL_LINK_RE = /^fractal:\/\//;

    /** パスのファイル名（拡張子 .canvas を除く）= 台帳の item id = In-App リンクの canvasId */
    function canvasIdOfPath(fp) {
        var base = String(fp || '').replace(/^.*[\/\\]/, '');
        return base.replace(/\.canvas$/i, '');
    }

    /**
     * @param deps {
     *   mainWrapper?: Element,        // .notes-main-wrapper（省略時は document から探す）
     *   bridge: object,               // window.notesHostBridge（saveCanvas / resolveCanvasLinks / ... — notes-host-bridge.js）
     *   subscribe?: (handler) => void // host → webview の受け口（省略時は window 'message'。standalone は __hostMessageHandlers）
     *   messages?: object             // i18n（省略時は window.__outlinerMessages）
     * }
     * @returns { showCanvas, hideCanvas, isCanvasShown, getFilePath, flushSave }
     */
    window.__initNotesCanvasDispatcher = function(deps) {
        deps = deps || {};
        var bridge = deps.bridge || window.notesHostBridge || {};
        var subscribe = deps.subscribe || function(handler) {
            window.addEventListener('message', function(e) { handler(e.data); });
        };
        function messages() { return deps.messages || window.__outlinerMessages || {}; }

        var container = null;      // .canvas-container（FractalCanvas の root はこの中の .canvas-host）
        var filePath = null;       // 今開いている canvas（null = 隠している）
        var hostHandler = null;    // FractalCanvas が host.onMessage で登録した受け口
        // D1: 表示位置はファイルに入れず webview の状態に持つ（タブを切り替えて戻ったら同じ位置）
        var viewStates = {};

        function ensureContainer() {
            if (container && document.body.contains(container)) { return container; }
            container = document.querySelector('.canvas-container');
            if (!container) {
                container = document.createElement('div');
                container.className = 'canvas-container';
                var wrapper = deps.mainWrapper || document.querySelector('.notes-main-wrapper')
                    || (document.querySelector('.outliner-container') || {}).parentElement || document.body;
                var md = wrapper.querySelector ? wrapper.querySelector(':scope > .markdown-container') : null;
                if (md && md.nextSibling) { wrapper.insertBefore(container, md.nextSibling); } else { wrapper.appendChild(container); }
            }
            container.style.display = 'none';
            return container;
        }

        function setPaneDisplay(selector, value) {
            var el = document.querySelector(selector);
            if (el) { el.style.display = value; }
        }

        // file panel を畳んだときの ≡（viewer-dispatcher と同じ: クリックは notes-file-panel.js の document delegation）
        function ensureToggleStyle() {
            if (document.getElementById('notes-canvas-toggle-style')) { return; }
            var style = document.createElement('style');
            style.id = 'notes-canvas-toggle-style';
            style.textContent = [
                '.canvas-container { flex: 1 1 auto; min-height: 0; position: relative; flex-direction: column; overflow: hidden; }',
                '.canvas-container > .canvas-host { flex: 1 1 auto; min-height: 0; }',
                '.canvas-toolbar .notes-panel-toggle-btn { display: none; background: transparent; border: none;',
                '  cursor: pointer; opacity: 0.7; order: -1; }',
                '.canvas-toolbar .notes-panel-toggle-btn:hover { opacity: 1; }',
                '.notes-file-panel.collapsed ~ .notes-main-wrapper .canvas-toolbar .notes-panel-toggle-btn { display: flex; }',
                // パネルを閉じたときの Recent < >（≡ の右 — notes-body-html.js の viewer と同じ出し分け）
                '.canvas-toolbar .notes-header-history-btn { order: -1; }',
                '.notes-file-panel.collapsed ~ .notes-main-wrapper .canvas-toolbar .notes-header-history-btn--canvas { display: flex; }',
            ].join('\n');
            document.head.appendChild(style);
        }

        function mountToggle(root) {
            var bar = root.querySelector('.canvas-toolbar');
            if (!bar || bar.querySelector('.notes-panel-toggle-btn')) { return; }
            var toggle = document.createElement('button');
            toggle.type = 'button';
            toggle.className = 'notes-panel-toggle-btn';
            toggle.title = 'Show file panel (Cmd+\\)';
            toggle.textContent = '☰';
            bar.insertBefore(toggle, bar.firstChild);
            if (typeof window.__mountNotesHeaderHistoryNav === 'function') { window.__mountNotesHeaderHistoryNav(toggle, 'canvas'); }
        }

        /** host への口（開いた canvas の filePath を閉じ込める — 切り替えた後の遅れた保存を別のファイルに書かない） */
        function makeHost(fp) {
            return {
                saveCanvas: function(text, baseHash) {
                    if (typeof bridge.saveCanvas === 'function') { bridge.saveCanvas(fp, text, baseHash); }
                },
                resolveCanvasLinks: function(urls) {
                    if (typeof bridge.resolveCanvasLinks === 'function') { bridge.resolveCanvasLinks(fp, urls); }
                },
                // D2: In-App リンクだけを host へ（bridge.openCanvasLink は汎用の openLink — ほかの scheme は OS で開いてしまう）
                openLink: function(url) {
                    if (!FRACTAL_LINK_RE.test(String(url || ''))) { return; }
                    if (typeof bridge.openCanvasLink === 'function') { bridge.openCanvasLink(url); }
                },
                openLinkInNewTab: function(url) {
                    if (!FRACTAL_LINK_RE.test(String(url || ''))) { return; }
                    if (typeof bridge.openCanvasLinkInNewTab === 'function') { bridge.openCanvasLinkInNewTab(url); }
                    else if (typeof bridge.openCanvasLink === 'function') { bridge.openCanvasLink(url); }
                },
                // spec 20261211-0047-canvas-sidepanel-open D1 / D2: サイドパネルで開く（リンクカード = md・ツリーの添付 / ファイルのカード）・
                // ファイルのカードの新しいタブ（webview 内のタブ）。サイドパネルは Notes にだけある — canvas.js はこの口のある面にだけ
                // 「サイドパネルで開く」と Cmd/Ctrl+/ を出す（VS Code 単体の canvas の bridge には無い）
                openLinkInSidePanel: function(url) {
                    if (!FRACTAL_LINK_RE.test(String(url || ''))) { return; }
                    if (typeof bridge.openCanvasLinkInSidePanel === 'function') { bridge.openCanvasLinkInSidePanel(url); }
                },
                openCanvasFileInNewTab: function(src) {
                    if (typeof bridge.openCanvasFileInNewTab === 'function') { bridge.openCanvasFileInNewTab(fp, src); }
                },
                openCanvasFileInSidePanel: function(src) {
                    if (typeof bridge.openCanvasFileInSidePanel === 'function') { bridge.openCanvasFileInSidePanel(fp, src); }
                },
                // opts.asFile = 画像でないファイル（round2 D1: host が note の files/ へ写してファイルのカードの src を返す）
                saveCanvasImage: function(requestId, dataUrl, fileName, opts) {
                    if (typeof bridge.saveCanvasImage === 'function') { bridge.saveCanvasImage(fp, requestId, dataUrl, fileName, opts); }
                },
                resolveCanvasPastePaths: function(requestId, paths) {
                    if (typeof bridge.resolveCanvasPastePaths === 'function') { bridge.resolveCanvasPastePaths(fp, requestId, paths); }
                },
                // round2 D3: ファイルのカードを開く（host が src を note の files/ の中か確かめてから、ツリーの添付と同じ開き方で）
                openCanvasFile: function(src) {
                    if (typeof bridge.openCanvasFile === 'function') { bridge.openCanvasFile(fp, src); }
                },
                resolveCanvasFiles: function(srcs) {
                    if (typeof bridge.resolveCanvasFiles === 'function') { bridge.resolveCanvasFiles(fp, srcs); }
                },
                // round2 D5:「リンクを置く」のポップアップの候補（host がこの note のツリーから返す。選ぶ・置くのは canvas.js）
                requestCanvasLinkCandidates: function(requestId) {
                    if (typeof bridge.requestCanvasLinkCandidates === 'function') { bridge.requestCanvasLinkCandidates(fp, requestId); }
                },
                // spec 20261207-1143-canvas-icon-libraries: パレットの「アイコン」の一覧・選んだアイコンを note の images/ へ写す・アイコン集の画面を開く
                //（spec 20261216-0347-icon-library-manager D6）
                requestCanvasIcons: function(requestId) {
                    if (typeof bridge.requestCanvasIcons === 'function') { bridge.requestCanvasIcons(fp, requestId); }
                },
                requestCanvasIconThumbs: function(requestId, items) {
                    if (typeof bridge.requestCanvasIconThumbs === 'function') { bridge.requestCanvasIconThumbs(fp, requestId, items); }
                },
                placeCanvasIcon: function(requestId, library, iconPath) {
                    if (typeof bridge.placeCanvasIcon === 'function') { bridge.placeCanvasIcon(fp, requestId, library, iconPath); }
                },
                openCanvasIconManager: function() {
                    if (typeof bridge.openCanvasIconManager === 'function') { bridge.openCanvasIconManager(); }
                },
                // spec 20261208-1211-canvas-selection-image: 書き出しに埋め込む画像（host がこの note の canvas のフォルダの中から読む）・
                // 選んだもの・全体の画像のコピー / 保存・PDF として保存（host の画像のクリップボードの口・保存の画面・md の PDF と同じエンジン —
                // spec 20261213-2155-canvas-export-whole）
                requestCanvasExportImages: function(requestId, srcs) {
                    if (typeof bridge.requestCanvasExportImages === 'function') { bridge.requestCanvasExportImages(fp, requestId, srcs); }
                },
                exportCanvasImage: function(requestId, payload) {
                    if (typeof bridge.exportCanvasImage === 'function') { bridge.exportCanvasImage(fp, requestId, payload); }
                },
                setCanvasViewState: function(view) {
                    if (view) { viewStates[fp] = { x: view.x, y: view.y, scale: view.scale }; }
                },
                onMessage: function(handler) { hostHandler = handler; },
            };
        }

        /**
         * D8: ツリーからの D&D（notes-file-panel.js が積む In-App リンク）→ リンクカード。ツリー以外（外のファイル・文字）は null =
         * canvas の既定の処理。ツリーの行でリンクにできないもの（フォルダだけ）は true = 何も置かない（text/plain に積まれた
         * 行の id を付箋にしない）。置けなかった行の数はツリーの dragend が 1 回知らせる（__notesCanvasConsumedTreeDrop）
         */
        function extractDropLinks(dt) {
            if (!dt || typeof dt.getData !== 'function') { return null; }
            var fromTree = !!window.__notesTreeDragKind;   // notes-file-panel.js の dragstart で set / dragend で clear
            var raw = '';
            try { raw = dt.getData(TREE_LINKS_MIME); } catch (e) { raw = ''; }
            if (!raw && !fromTree) { return null; }
            var urls = [];
            if (raw) {
                try {
                    var p = JSON.parse(raw);
                    urls = ((p && Array.isArray(p.urls)) ? p.urls : []).map(String).filter(function(u) { return FRACTAL_LINK_RE.test(u); });
                } catch (e) { urls = []; }
            }
            // ツリーの dragend に「canvas が受け取った」と知らせる（複数選択から外した .out 等の通知の代わりに、置けなかった行を数える）
            window.__notesCanvasConsumedTreeDrop = true;
            return urls.length ? urls : true;
        }

        /**
         * spec 20261207-0011-canvas-round2 D11 / 20261207-0012 D2: ツリーのコピー（検索結果の「ファイルをコピー」も同じ）の Cmd+V →
         * リンクカード（md・.out・canvas・添付）。clipboard の text/html の data-fractal-tree-clip を host へ渡す（host が 1 件ずつ台帳から
         * 引き直して In-App リンクにし canvasInsertLinks で返す。実体は動かさない・複製しない — cut でも）。ツリーの clipboard で
         * なければ null = canvas の既定（text/plain のパスの解決）。getData は paste の中で同期で読む
         */
        function extractPasteLinks(cd) {
            var bp = window.__batchPayload;
            if (!cd || !filePath || !bp || typeof bp.readHtmlClipMeta !== 'function' || typeof bridge.pasteTreeClip !== 'function') { return null; }
            var html = '';
            try { html = cd.getData('text/html') || ''; } catch (e) { return null; }
            var meta = bp.readHtmlClipMeta(html, bp.TREE_CLIP_ATTR);
            if (!meta || !Array.isArray(meta.items) || meta.items.length === 0) { return null; }
            bridge.pasteTreeClip({ items: meta.items, isCut: !!meta.isCut }, { kind: 'canvas', filePath: filePath });
            return true;
        }

        // 右クリック（線のメニュー・「リンクを置く」）は canvas.js が持つ（round2 D4 / D5 — VS Code 単体の custom editor と同じ）

        /**
         * canvas を開く（updateData kind='canvas'）。同じ canvas でも作り直す（中身は host が読んだ最新）。
         * 前の canvas は destroy で未送信の保存を flush してから（保存は前の filePath に届く）。
         */
        function showCanvas(msg) {
            msg = msg || {};
            if (!window.FractalCanvas) { console.error('[NotesCanvas] FractalCanvas is not loaded'); return; }
            // 排他: viewer / folder view / md sidepanel 以外のメインペイン
            if (window.__viewerDispatcher && typeof window.__viewerDispatcher.hideViewer === 'function') { window.__viewerDispatcher.hideViewer(); }
            if (window.__folderViewDispatcher && typeof window.__folderViewDispatcher.hideFolderView === 'function') { window.__folderViewDispatcher.hideFolderView(); }
            if (filePath) { try { window.FractalCanvas.destroy(); } catch (e) { console.error(e); } }
            var c = ensureContainer();
            ensureToggleStyle();
            setPaneDisplay('.outliner-container', 'none');
            setPaneDisplay('.markdown-container', 'none');
            c.textContent = '';
            var host = document.createElement('div');
            host.className = 'canvas-host';
            c.appendChild(host);
            c.style.display = 'flex';
            filePath = msg.filePath || null;
            hostHandler = null;
            window.FractalCanvas.init({
                container: host,
                host: makeHost(filePath),
                content: typeof msg.content === 'string' ? msg.content : (msg.data || ''),
                messages: messages(),
                imageBaseUri: msg.imageBaseUri || '',
                initialView: filePath ? viewStates[filePath] : undefined,
                extractDropLinks: extractDropLinks,
                extractPasteLinks: extractPasteLinks,
                // 空のファイル・id の無い中身の id はファイル名（= 台帳の id = In-App リンクの canvasId — D4）
                newCanvasDefaults: filePath ? { id: canvasIdOfPath(filePath), title: typeof msg.title === 'string' ? msg.title : '' } : null,
            });
            mountToggle(host);
            // 検索の結果から開いた（host の notesJumpToNode が当たった item / 矢印の id を focusItemId に付ける）:
            // その item を選んで真ん中に出す。toolbar の ≡ を足した後（viewport の大きさが決まってから）
            if (typeof msg.focusItemId === 'string' && msg.focusItemId && typeof window.FractalCanvas.focusItem === 'function') {
                window.FractalCanvas.focusItem(msg.focusItemId);
            }
            // タブ復帰の pending を消費（canvas は scroll を持たない — 残すと次の md/out が誤消費する）
            if (window.__notesTabManager && typeof window.__notesTabManager.consumePendingMainRestore === 'function') {
                window.__notesTabManager.consumePendingMainRestore();
            }
        }

        /** canvas を隠す（destroy = 未送信の保存を flush）。他の面を出すのは呼び出し側 */
        function hideCanvas() {
            if (filePath && window.FractalCanvas) {
                try { window.FractalCanvas.destroy(); } catch (e) { console.error(e); }
            }
            filePath = null;
            hostHandler = null;
            if (container) {
                container.style.display = 'none';
                container.textContent = '';
            }
        }

        function isCanvasShown() { return !!filePath; }

        subscribe(function(msg) {
            if (!msg || typeof msg.type !== 'string') { return; }
            if (msg.type === 'updateData') {
                if (msg.kind === 'canvas') {
                    if (msg.externalUpdate) {
                        // D6: 外部変更 — 開いている同じ canvas にだけ渡す（canvas は自分が送った内容と同じなら無視する）。spec 20261215-1541-mcp-canvas-write
                        // D4: baseHash（host がその前に持っていた中身の指紋）も渡す — canvas はそれを基準に、まだ送っていない編集と混ぜる
                        if (filePath && msg.filePath === filePath && hostHandler) {
                            hostHandler({
                                type: 'updateData', content: typeof msg.content === 'string' ? msg.content : '',
                                baseHash: typeof msg.baseHash === 'string' ? msg.baseHash : undefined
                            });
                        }
                        return;
                    }
                    showCanvas(msg);
                    return;
                }
                // ほかのファイルへの切り替え（fileChangeId あり・外部の in-place 更新は除く）→ canvas を畳む
                if (filePath && msg.fileChangeId !== undefined && !msg.externalUpdate && typeof msg.externalBase !== 'string') {
                    hideCanvas();
                }
                return;
            }
            if (msg.type === 'canvasLinksResolved' || msg.type === 'canvasPastePathsResolved' || msg.type === 'canvasImageSaved' || msg.type === 'canvasFilesResolved'
                || msg.type === 'canvasInsertLinks' || msg.type === 'canvasRefreshLinks' || msg.type === 'canvasImageBaseUri'
                || msg.type === 'canvasLinkCandidates' || msg.type === 'canvasIcons' || msg.type === 'canvasIconThumbs' || msg.type === 'canvasIconPlaced'
                || msg.type === 'canvasExportImages' || msg.type === 'canvasImageExported'   // spec 20261208-1211-canvas-selection-image
                || msg.type === 'canvasIconsChanged') {   // アイコン集の設定が変わった（filePath なし — 開いている canvas へ）
                if (!filePath || !hostHandler) { return; }
                if (msg.filePath && msg.filePath !== filePath) { return; }   // 前に開いていた canvas 宛ての返事
                hostHandler(msg);
            }
        });

        var api = {
            showCanvas: showCanvas,
            hideCanvas: hideCanvas,
            isCanvasShown: isCanvasShown,
            getFilePath: function() { return filePath; },
            flushSave: function() { if (filePath && window.FractalCanvas) { window.FractalCanvas.flushSave(); } },
        };
        window.__notesCanvasDispatcher = api;
        return api;
    };
})();
