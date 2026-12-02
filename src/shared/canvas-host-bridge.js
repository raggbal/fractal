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
            saveCanvasImage: function (requestId, dataUrl, fileName) {
                post({ type: 'saveCanvasImage', requestId: requestId, dataUrl: dataUrl, fileName: fileName });
            },
            resolveCanvasPastePaths: function (requestId, paths) {
                post({ type: 'resolveCanvasPastePaths', requestId: requestId, paths: (paths || []).slice() });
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
