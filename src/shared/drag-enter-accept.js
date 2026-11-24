/**
 * drag-enter-accept — 外から来た D&D を、dragenter でも dragover と同じに受け付ける共有ヘルパ
 *
 * VS Code は Explorer からのドラッグを、Shift を押したときだけ webview に渡す。Fractal の上でマウスを止めて Shift を押し、
 * そのまま離すと、webview には dragenter と drop だけが来て、間に dragover が来ない（2026-11-24 実機: VS Code 1.147）。
 * Chromium は、最後の dragenter / dragover で受け付けていない drop を dragleave に変える。Fractal の受け口
 * （ツリー・outliner・mindmap・md・linkedfd ほか）は、受け付けるかの判定と落とす位置の線を dragover の処理で決めているので、
 * dragenter のときにも同じ処理を 1 回走らせる: 同じ要素へ同じ中身の dragover を送り、受け付けられたら dragenter も受け付ける。
 * 受け口ごとに dragenter の処理を書き足さず、ここ 1 か所で全部の面に効かせる。
 *
 * - 対象は外から来たドラッグだけ（Finder のファイル = 'Files'・VS Code の Explorer = 'application/vnd.code.uri-list'）
 * - 送った dragover は document で止め、window には届けない。VS Code の webview は window で全部の dragover を受け付ける
 *   （Finder のときは VS Code に drag を知らせる）ので、届けると受け口でない所まで受け付けたことになる
 * - 本番 inline 3 か所（notesWebviewContent / outlinerWebviewContent / webviewContent）+ ハーネス build 3 か所に登録する
 *   （片方だけだと実機で効かない — lessons harness-only-reg / 番人 test/unit/drag-enter-accept-wiring.spec.ts）
 */
(function () {
    'use strict';

    if (typeof window === 'undefined' || typeof document === 'undefined' || window.__dragEnterAccept) {
        return;
    }

    var EXTERNAL_TYPES = ['Files', 'application/vnd.code.uri-list'];
    var relaying = null;

    function isExternalDrag(dt) {
        if (!dt || !dt.types) {
            return false;
        }
        var types = Array.prototype.slice.call(dt.types);
        return EXTERNAL_TYPES.some(function (t) { return types.indexOf(t) !== -1; });
    }

    function relayAsDragOver(e) {
        var target = e.target;
        if (!target || typeof target.dispatchEvent !== 'function') {
            return false;
        }
        var relay;
        try {
            relay = new DragEvent('dragover', {
                bubbles: true, cancelable: true, composed: true, view: window, detail: e.detail,
                screenX: e.screenX, screenY: e.screenY, clientX: e.clientX, clientY: e.clientY,
                ctrlKey: e.ctrlKey, shiftKey: e.shiftKey, altKey: e.altKey, metaKey: e.metaKey,
                button: e.button, buttons: e.buttons, relatedTarget: e.relatedTarget,
                dataTransfer: e.dataTransfer,
            });
        } catch (err) {
            return false;
        }
        relaying = relay;
        try {
            target.dispatchEvent(relay);
        } finally {
            relaying = null;
        }
        return relay.defaultPrevented;
    }

    window.addEventListener('dragenter', function (e) {
        if (relaying || !isExternalDrag(e.dataTransfer)) {
            return;
        }
        if (relayAsDragOver(e)) {
            e.preventDefault();
        }
    }, true);

    // 送った dragover は document で止める（同じ document の処理は全部走る。window の処理だけ飛ばす）
    document.addEventListener('dragover', function (e) {
        if (e === relaying) {
            e.stopPropagation();
        }
    });

    window.__dragEnterAccept = { isExternalDrag: isExternalDrag };
})();
