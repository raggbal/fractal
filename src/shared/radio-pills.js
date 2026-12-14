'use strict';

/**
 * radio-pills.js — role="radiogroup" の pill（同期の欄の 2 択・3 択 — .sync-target）を ← → ↑ ↓・Home・End で選べるようにする
 * （spec 20261214-1335-sync-global-defaults の 2 回目のレビュー 8b）。ノートの Tools タブ（notes-file-panel.js の画面）と「Fractal の設定」の
 * 画面（fractalSettingsHtml.ts）で同じもの: document に keydown を 1 つ（部品ごとに張らない）。動いた先を focus して、選んでいなければ
 * click する（それぞれの画面の click の受け口が、今までどおり選んだものを host に頼む）。押せない（disabled）・隠した pill は飛ばす
 */
(function () {
    if (typeof document === 'undefined' || typeof window === 'undefined' || window.__fractalRadioPills) { return; }
    window.__fractalRadioPills = true;
    document.addEventListener('keydown', function (e) {
        var key = e.key;
        var back = key === 'ArrowLeft' || key === 'ArrowUp';
        var forward = key === 'ArrowRight' || key === 'ArrowDown';
        if (!back && !forward && key !== 'Home' && key !== 'End') { return; }
        if (e.altKey || e.ctrlKey || e.metaKey) { return; }
        var target = e.target;
        var radio = target && target.closest ? target.closest('[role="radio"]') : null;
        var group = radio ? radio.closest('[role="radiogroup"]') : null;
        if (!group) { return; }
        var radios = Array.prototype.filter.call(group.querySelectorAll('[role="radio"]'), function (r) { return !r.disabled && !r.hidden; });
        var i = radios.indexOf(radio);
        if (i < 0) { return; }
        var j = key === 'Home' ? 0 : key === 'End' ? radios.length - 1 : (i + (forward ? 1 : -1) + radios.length) % radios.length;
        e.preventDefault();
        var next = radios[j];
        next.focus();
        if (next.getAttribute('aria-checked') !== 'true') { next.click(); }
    });
})();
