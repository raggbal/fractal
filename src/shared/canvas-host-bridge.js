/**
 * Canvas HostBridge（spec 20261201-1713-canvas）— canvas.js（window.FractalCanvas）が使う host の口。
 *
 * window.__createCanvasHostBridge(post, opts) が bridge を返す。
 *   post(msg)        : host へメッセージを送る（VS Code 単体なら acquireVsCodeApi().postMessage）
 *   opts.saveView    : 表示位置の保存（任意。D1 — ファイルには入れず webview の状態に持つ）
 *   opts.subscribe   : host → webview の受け口の登録（既定は window の 'message'）
 *
 * メッセージの形は canvas.js の HOST BRIDGE の節と、src/canvasProvider.ts の受け口と揃える。
 */
(function () {
    'use strict';

    function createCanvasHostBridge(post, opts) {
        opts = opts || {};
        return {
            // baseHash = 元にした中身の指紋（canvas-model.hashText）。host は今の文書と違えば書かずに読み直させる
            saveCanvas: function (jsonText, baseHash) {
                post({ type: 'saveCanvas', content: jsonText, baseHash: typeof baseHash === 'string' ? baseHash : null });
            },
            resolveCanvasLinks: function (urls) {
                post({ type: 'resolveCanvasLinks', urls: (urls || []).slice() });
            },
            openLink: function (href) {
                post({ type: 'openLink', href: href });
            },
            openLinkInNewTab: function (href) {
                post({ type: 'openCanvasLinkInNewTab', href: href });
            },
            // opts.asFile（spec 20261207-0011-canvas-round2 D1）= 画像でないファイル — host が files/ へ写してファイルのカードにする
            saveCanvasImage: function (requestId, dataUrl, fileName, opts) {
                var m = { type: 'saveCanvasImage', requestId: requestId, dataUrl: dataUrl, fileName: fileName };
                if (opts && opts.asFile) { m.asFile = true; }
                post(m);
            },
            resolveCanvasPastePaths: function (requestId, paths) {
                post({ type: 'resolveCanvasPastePaths', requestId: requestId, paths: (paths || []).slice() });
            },
            // round2 D3: ファイルのカードのダブルクリック（host が src を files/ の中か確かめてから開く）
            openCanvasFile: function (src) {
                post({ type: 'openCanvasFile', src: String(src || '') });
            },
            // spec 20261211-0047-canvas-sidepanel-open D1: ファイルのカードの「新しいタブで開く」（VS Code のタブ — 単体の canvas の「開く」と同じ
            // 開き方）。サイドパネルの口（openLinkInSidePanel / openCanvasFileInSidePanel）は無い — 単体の画面にサイドパネルは無いので、
            // canvas.js は「サイドパネルで開く」と Cmd/Ctrl+/ を出さない
            openCanvasFileInNewTab: function (src) {
                post({ type: 'openCanvasFileInNewTab', src: String(src || '') });
            },
            resolveCanvasFiles: function (srcs) {
                post({ type: 'resolveCanvasFiles', srcs: (srcs || []).slice() });
            },
            // round2 D5:「リンクを置く」のポップアップの候補（返事は canvasLinkCandidates { requestId, candidates }）
            requestCanvasLinkCandidates: function (requestId) {
                post({ type: 'requestCanvasLinkCandidates', requestId: requestId });
            },
            // spec 20261207-1143-canvas-icon-libraries: パレットの「アイコン」の一覧（返事は canvasIcons）・選んだアイコンを images/ へ写す
            //（返事は canvasIconPlaced { requestId, src, label, icon } | { requestId, error }）・アイコン集の画面を開く（spec 20261216-0347-icon-library-manager D6）
            requestCanvasIcons: function (requestId) {
                post({ type: 'requestCanvasIcons', requestId: requestId });
            },
            // 一覧の見本の画像（items = [{ library, path }] — 返事は canvasIconThumbs { requestId, thumbs:[{ library, path, url }] }）
            requestCanvasIconThumbs: function (requestId, items) {
                post({ type: 'requestCanvasIconThumbs', requestId: requestId, items: (items || []).slice() });
            },
            placeCanvasIcon: function (requestId, library, iconPath) {
                post({ type: 'placeCanvasIcon', requestId: requestId, library: String(library || ''), path: String(iconPath || '') });
            },
            openCanvasIconManager: function () {
                post({ type: 'openCanvasIconManager' });
            },
            // spec 20261208-1211-canvas-selection-image: 書き出しに埋め込む画像（返事は canvasExportImages）・選んだもの・全体の画像のコピー / 保存
            //（payload = { mode: 'copy' | 'save' | 'pdf', png?, svg?, name } — 返事は canvasImageExported { requestId, mode, ok, error?, fileName? }。
            // 'pdf' = PDF として保存（spec 20261213-2155-canvas-export-whole D4 — svg だけ。error 'browser' / 'pdf-failed' / 'pdf-timeout' / 'busy'）
            requestCanvasExportImages: function (requestId, srcs) {
                post({ type: 'requestCanvasExportImages', requestId: requestId, srcs: (srcs || []).slice() });
            },
            exportCanvasImage: function (requestId, payload) {
                var p = payload || {};
                post({ type: 'exportCanvasImage', requestId: requestId, mode: p.mode, png: p.png, svg: p.svg, name: p.name });
            },
            setCanvasViewState: function (view) {
                if (typeof opts.saveView === 'function') { opts.saveView(view); }
            },
            onMessage: function (handler) {
                if (typeof opts.subscribe === 'function') { opts.subscribe(handler); return; }
                window.addEventListener('message', function (e) {
                    var m = e && e.data;
                    if (m && typeof m === 'object' && typeof m.type === 'string') { handler(m); }
                });
            }
        };
    }

    window.__createCanvasHostBridge = createCanvasHostBridge;
})();
