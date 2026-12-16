/**
 * iconLibraryManagerHtml.ts — アイコン集の画面の HTML（spec 20261216-0347-icon-library-manager D6 / D5）。vscode に触らない（host は
 * iconLibraryPanel.ts — VS Code・デスクトップ版で同じ。中身の決まりは iconLibraryManager.ts。試験は文を渡してこの HTML を開く）。
 *
 * - 名前・フォルダ・↑↓・× の一覧（名前は欄で直す — Enter / 欄を離れたときに書く・Esc で戻す。空にすると今の決め方の名前に戻る）・「フォルダを足す…」・
 *   「zip から取り込む…」・各社の行（ページを開く・ダウンロードして取り込む・利用規約 — 開くのは host。URL は見せるだけ: title）
 * - D8: host が聞いた会社（state.confirmTerms）の行に、利用規約の確かめ（文・「利用規約を読む」・「利用規約に同意して取り込む」・「やめる」 — Esc でも
 *   やめる）を出す。開いたときの focus は「利用規約を読む」（同意のボタンに置かない — Enter の打ち間違いで同意しない）
 * - host から来た文字（名前・パス・わけ）は textContent で入れる。CSP は自分の nonce の style と script だけ（外へは何も読まない・画像も無い）
 * - 置き場が壊れている・読めない・新しい版のときは上にわけを出し、変える部品を押せない形にする（ページ・利用規約は開ける）
 */
import * as path from 'path';
import type { IconLibraryManagerTexts } from './iconLibraryManager';

/** ボタン・入力欄・見出しの部品の CSS（ノートの Tools タブ・「Fractal の設定」の画面と同じ out/shared/sync-section-css.js — 2 つ目の写しを持たない） */
function sharedParts(): { BUTTON_CSS: string; TOOLS_SECTION_CSS: string; INPUT_CSS: string } {
    try {
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        return require(path.join(__dirname, 'shared', 'sync-section-css.js'));
    } catch {
        return { BUTTON_CSS: '', TOOLS_SECTION_CSS: '', INPUT_CSS: '' };
    }
}

const PAGE_CSS = `
html, body { margin: 0; }
body { font-family: var(--fr-font-sans, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif); font-size: var(--fr-text-base, 13px);
  color: var(--fr-color-text-primary); background: var(--fr-color-bg-app); }
.il-page { max-width: 760px; padding: 18px 20px 28px; }
.il-page [hidden] { display: none !important; }
.il-head { display: flex; align-items: center; justify-content: space-between; gap: 12px; }
.il-title { margin: 0; font-size: var(--fr-text-md, 15px); font-weight: 600; }
.il-close { flex: none; }
.il-intro, .il-hint { margin: 4px 0 0; font-size: var(--fr-text-xs, 11px); color: var(--fr-color-text-secondary); overflow-wrap: anywhere; }
.il-banner { margin-top: 10px; padding: 8px 10px; border-radius: var(--fr-radius-sm, 6px); background: var(--fr-color-danger-soft, rgba(204,68,68,.1));
  color: var(--fr-color-danger, #c44); font-size: var(--fr-text-sm, 12px); overflow-wrap: anywhere; }
.il-banner.info { background: var(--fr-color-fill-subtle, rgba(128,128,128,.08)); color: var(--fr-color-text-secondary); }
.il-notice { margin-top: 10px; font-size: var(--fr-text-sm, 12px); overflow-wrap: anywhere; color: var(--fr-color-text-secondary); }
.il-notice.error { color: var(--fr-color-danger, #c44); }
.il-notice.ok { color: var(--fr-color-success-text, #2a7a2a); }
.il-page .file-panel-tools-section { margin: 16px 0 0; padding: 10px 0 0; border-top: 1px solid var(--fr-color-divider, rgba(128,128,128,.2)); }
.il-list { list-style: none; margin: 6px 0 0; padding: 0; display: flex; flex-direction: column; gap: 4px; }
.il-row { display: grid; grid-template-columns: minmax(120px, 200px) 1fr auto; align-items: center; gap: 8px; padding: 4px 6px;
  border-radius: var(--fr-radius-sm, 6px); background: var(--fr-color-fill-subtle, rgba(128,128,128,.06)); }
.il-row .file-panel-search-input { width: 100%; box-sizing: border-box; }
.il-folder { min-width: 0; }
.il-path { font-family: var(--fr-font-mono, ui-monospace, monospace); font-size: var(--fr-text-xs, 11px); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.il-status { font-size: var(--fr-text-xs, 11px); color: var(--fr-color-text-tertiary); }
.il-status.attention { color: var(--fr-color-danger, #c44); }
.il-row-buttons { display: flex; gap: 2px; }
.il-icon-btn { min-width: 26px; height: 26px; padding: 0 6px; }
.il-actions { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 8px; }
.il-empty, .il-max { margin-top: 6px; font-size: var(--fr-text-xs, 11px); color: var(--fr-color-text-tertiary); }
.il-vendors { display: flex; flex-direction: column; gap: 6px; margin-top: 8px; }
.il-vendor { display: grid; grid-template-columns: 110px 1fr; align-items: center; gap: 4px 10px; padding: 6px 8px;
  border-radius: var(--fr-radius-sm, 6px); background: var(--fr-color-fill-subtle, rgba(128,128,128,.06)); }
.il-vendor-name { font-weight: 600; }
.il-vendor-status { font-size: var(--fr-text-xs, 11px); color: var(--fr-color-text-tertiary); }
.il-vendor-buttons { grid-column: 1 / -1; display: flex; flex-wrap: wrap; gap: 6px; }
.il-terms-confirm { grid-column: 1 / -1; margin-top: 4px; padding: 8px 10px; border-radius: var(--fr-radius-sm, 6px);
  border: 1px solid var(--fr-color-border-strong, rgba(128,128,128,.35)); background: var(--fr-color-bg-elevated, transparent); }
.il-terms-text { margin: 0 0 8px; font-size: var(--fr-text-sm, 12px); overflow-wrap: anywhere; }
.il-terms-accept { font-weight: 600; }
.il-progress { margin-top: 8px; font-size: var(--fr-text-xs, 11px); color: var(--fr-color-text-secondary); }
.file-panel-btn:disabled, .file-panel-search-input:disabled { opacity: .5; cursor: default; }
.file-panel-btn:disabled:hover { background-image: none; }
`;

const PAGE_JS = `(function () {
  var vscode = acquireVsCodeApi();
  var T = JSON.parse(document.getElementById('ilTexts').textContent);
  var state = null;
  var rows = Object.create(null);     // id -> { li, input, path, status, up, down, rm }
  var pendingFocus = null;            // 外した後に focus する行の番号
  function $(id) { return document.getElementById(id); }
  function fill(s, vars) { return String(s).replace(/\\{([a-z]+)\\}/gi, function (m, k) { return Object.prototype.hasOwnProperty.call(vars, k) ? String(vars[k]) : m; }); }
  function send(m) { vscode.postMessage(m); }
  function el(tag, cls, attrs) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (attrs) for (var k in attrs) e.setAttribute(k, attrs[k]);
    return e;
  }
  function button(cls, text, attrs) { var b = el('button', 'file-panel-btn ' + (cls || ''), attrs); b.type = 'button'; b.textContent = text; return b; }
  function locked() { return !state || state.store.status === 'invalid' || state.store.status === 'unreadable' || !!state.store.readOnly; }
  function busy() { return !!state && (!!state.busy.vendor || !!state.busy.zip); }
  function statusText(l) {
    if (l.status === 'missing') return [T.statusMissing, true];
    if (l.status === 'not-folder') return [T.statusNotFolder, true];
    if (l.status === 'unreadable') return [T.statusUnreadable, true];
    if (l.status === 'invalid') return [T.statusInvalid, true];
    if (!l.count) return [T.statusEmpty, true];
    var s = fill(T.count, { count: l.count });
    if (l.truncated) s += ' · ' + T.statusTruncated;
    if (l.source && l.source.version) s += ' · ' + fill(T.importedAt, { version: l.source.vendor === 'zip' ? l.source.version.slice(0, 8) : l.source.version, date: l.source.importedAt });
    return [s, false];
  }
  function makeRow(l) {
    var li = el('li', 'il-row', { 'data-id': l.id });
    var input = el('input', 'file-panel-search-input il-name', { type: 'text', spellcheck: 'false', autocomplete: 'off', maxlength: '100' });
    input.addEventListener('keydown', function (e) {
      if (e.key === 'Enter') { e.preventDefault(); commit(li.getAttribute('data-id'), input); }
      else if (e.key === 'Escape') { e.preventDefault(); var r = state && state.libraries.find(function (x) { return x.id === li.getAttribute('data-id'); }); input.value = r ? r.name : input.value; input.dataset.editing = ''; }
    });
    input.addEventListener('input', function () { input.dataset.editing = '1'; });
    input.addEventListener('change', function () { commit(li.getAttribute('data-id'), input); });
    var folder = el('div', 'il-folder');
    var p = el('div', 'il-path');
    var st = el('div', 'il-status');
    folder.appendChild(p); folder.appendChild(st);
    var bs = el('div', 'il-row-buttons');
    var up = button('il-icon-btn il-up', '↑', { 'data-action': 'up', title: T.moveUp, 'aria-label': T.moveUp });
    var down = button('il-icon-btn il-down', '↓', { 'data-action': 'down', title: T.moveDown, 'aria-label': T.moveDown });
    var rm = button('il-icon-btn il-remove', '×', { 'data-action': 'remove', title: T.remove, 'aria-label': T.remove });
    up.addEventListener('click', function () { send({ type: 'iconLibrariesMove', id: li.getAttribute('data-id'), delta: -1 }); });
    down.addEventListener('click', function () { send({ type: 'iconLibrariesMove', id: li.getAttribute('data-id'), delta: 1 }); });
    rm.addEventListener('click', function () {
      var ids = state ? state.libraries.map(function (x) { return x.id; }) : [];
      pendingFocus = ids.indexOf(li.getAttribute('data-id'));
      send({ type: 'iconLibrariesRemove', id: li.getAttribute('data-id') });
    });
    bs.appendChild(up); bs.appendChild(down); bs.appendChild(rm);
    li.appendChild(input); li.appendChild(folder); li.appendChild(bs);
    return { li: li, input: input, path: p, status: st, up: up, down: down, rm: rm };
  }
  function commit(id, input) {
    if (!state) return;
    var r = state.libraries.find(function (x) { return x.id === id; });
    input.dataset.editing = '';
    if (!r || input.value === r.name) return;
    send({ type: 'iconLibrariesRename', id: id, name: input.value });
  }
  function renderLibraries() {
    var list = $('ilList');
    var seen = Object.create(null);
    var off = locked();
    state.libraries.forEach(function (l, i) {
      seen[l.id] = true;
      var r = rows[l.id] || (rows[l.id] = makeRow(l));
      if (list.children[i] !== r.li) list.insertBefore(r.li, list.children[i] || null);
      // 書いている欄は上書きしない（来た状態で消さない）
      if (document.activeElement !== r.input || !r.input.dataset.editing) { r.input.value = l.name; r.input.dataset.editing = ''; }
      r.input.setAttribute('aria-label', fill(T.nameAria, { folder: l.displayPath }));
      r.input.title = l.name;
      r.input.disabled = off;
      r.path.textContent = l.displayPath;
      r.path.title = l.path;
      var s = statusText(l);
      r.status.textContent = s[0];
      r.status.classList.toggle('attention', !!s[1]);
      r.up.disabled = off || i === 0;
      r.down.disabled = off || i === state.libraries.length - 1;
      r.rm.disabled = off;
    });
    Object.keys(rows).forEach(function (id) { if (!seen[id]) { rows[id].li.remove(); delete rows[id]; } });
    $('ilEmpty').hidden = state.libraries.length > 0;
    if (pendingFocus !== null) {
      var n = state.libraries.length;
      var target = n ? rows[state.libraries[Math.min(pendingFocus, n - 1)].id].rm : $('ilAddFolder');
      pendingFocus = null;
      if (target && !target.disabled) target.focus(); else $('ilAddFolder').focus();
    }
  }
  function renderVendors() {
    var box = $('ilVendors');
    var off = locked() || busy();
    state.vendors.forEach(function (v) {
      var row = box.querySelector('[data-vendor="' + v.id + '"]');
      if (!row) {
        row = el('div', 'il-vendor', { 'data-vendor': v.id });
        var name = el('div', 'il-vendor-name'); name.textContent = v.name;
        var st = el('div', 'il-vendor-status');
        var bs = el('div', 'il-vendor-buttons');
        [['page', T.openPage], ['import', T.download], ['terms', T.terms]].forEach(function (x) {
          var b = button('il-vendor-' + x[0], x[1], { 'data-action': x[0] });
          b.addEventListener('click', function () { send({ type: 'iconLibrariesVendor', vendor: v.id, action: x[0] }); });
          bs.appendChild(b);
        });
        // D8: 利用規約の確かめ（host が聞いたときだけ出す）
        var conf = el('div', 'il-terms-confirm', { role: 'group' });
        conf.hidden = true;
        var ct = el('p', 'il-terms-text');
        var cb = el('div', 'il-vendor-buttons');
        [['read-terms', 'terms', 'il-terms-read', T.termsRead], ['accept', 'accept', 'il-terms-accept', T.termsAccept], ['decline', 'decline', 'il-terms-decline', T.termsDecline]].forEach(function (x) {
          var b = button(x[2], x[3], { 'data-action': x[0] });
          b.addEventListener('click', function () { send({ type: 'iconLibrariesVendor', vendor: v.id, action: x[1] }); });
          cb.appendChild(b);
        });
        conf.addEventListener('keydown', function (e) {
          if (e.key === 'Escape') { e.preventDefault(); send({ type: 'iconLibrariesVendor', vendor: v.id, action: 'decline' }); }
        });
        conf.appendChild(ct); conf.appendChild(cb);
        row.appendChild(name); row.appendChild(st); row.appendChild(bs); row.appendChild(conf);
        box.appendChild(row);
      }
      var stText = v.imported ? fill(T.importedAt, { version: v.imported.version, date: v.imported.importedAt }) : T.notImported;
      if (v.termsAcceptedAt) stText += ' · ' + fill(T.termsAcceptedAt, { date: v.termsAcceptedAt });
      row.querySelector('.il-vendor-status').textContent = stText;
      // 開く先（host がこの会社の決まった URL を開く — 見せるだけ）
      row.querySelector('.il-vendor-page').title = v.page;
      row.querySelector('.il-vendor-terms').title = v.terms;
      var imp = row.querySelector('.il-vendor-import');
      imp.disabled = off;
      imp.setAttribute('aria-busy', state.busy.vendor === v.id ? 'true' : 'false');
      // D8: この会社の利用規約を聞いている（開いたときだけ「利用規約を読む」に focus — 同意のボタンには置かない）
      var conf2 = row.querySelector('.il-terms-confirm');
      var asking = state.confirmTerms === v.id;
      var opened = asking && conf2.hidden;
      var closed = !asking && !conf2.hidden;
      var hadFocus = conf2.contains(document.activeElement);
      conf2.hidden = !asking;
      conf2.setAttribute('aria-label', fill(T.termsAccept, {}) + ' — ' + v.name);
      conf2.querySelector('.il-terms-text').textContent = fill(T.termsConfirm, { vendor: v.name });
      conf2.querySelector('.il-terms-read').title = v.terms;
      conf2.querySelector('.il-terms-accept').disabled = off;
      if (opened) conf2.querySelector('.il-terms-read').focus();
      if (closed && hadFocus) imp.focus();
    });
  }
  function render() {
    var s = state;
    $('ilIntro').textContent = fill(T.intro, { file: s.store.displayFile });
    var banner = $('ilStore');
    banner.textContent = s.store.message || '';
    banner.hidden = !s.store.message;
    banner.classList.toggle('info', s.store.status === 'ok' && !s.store.readOnly);
    var n = $('ilNotice');
    n.textContent = s.notice ? s.notice.text : '';
    n.hidden = !(s.notice && s.notice.text);
    n.className = 'il-notice' + (s.notice ? ' ' + s.notice.kind : '');
    renderLibraries();
    var full = s.libraries.length >= s.max;
    $('ilAddFolder').disabled = locked() || full;
    $('ilImportZip').disabled = locked() || full || busy();
    $('ilMax').textContent = full ? fill(T.max, { max: s.max }) : '';
    $('ilMax').hidden = !full;
    renderVendors();
    if (!busy()) { $('ilProgress').textContent = ''; $('ilProgress').hidden = true; }
  }
  $('ilClose').addEventListener('click', function () { send({ type: 'iconLibrariesClose' }); });
  $('ilAddFolder').addEventListener('click', function () { send({ type: 'iconLibrariesAddFolder' }); });
  $('ilImportZip').addEventListener('click', function () { send({ type: 'iconLibrariesImportZip' }); });
  window.addEventListener('message', function (e) {
    var d = e.data;
    if (d && d.type === 'iconLibrariesState') { state = d; render(); }
    else if (d && d.type === 'iconLibrariesProgress' && typeof d.text === 'string') { $('ilProgress').textContent = d.text; $('ilProgress').hidden = false; }
  });
  send({ type: 'iconLibrariesReady' });
})();`;

function esc(s: string): string {
    return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/**
 * 画面の HTML。designCss = 拡張機能の tokens.css + fr-base.css（out/webview — 読めなければ空）。theme = fractal.theme（auto / light / dark）。
 * CSP は自分の nonce の style と script だけ
 */
export function buildIconLibraryManagerHtml(o: { nonce: string; lang: string; theme: string; designCss: string; texts: IconLibraryManagerTexts }): string {
    const t = o.texts;
    const parts = sharedParts();
    const theme = o.theme === 'light' || o.theme === 'dark' ? o.theme : 'auto';
    const json = JSON.stringify(t).replace(/</g, '\\u003c');
    return `<!DOCTYPE html>
<html lang="${esc(o.lang)}" data-fr-theme="${theme}">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'nonce-${o.nonce}'; script-src 'nonce-${o.nonce}'; img-src 'none'; connect-src 'none'; form-action 'none';">
<title>${esc(t.title)}</title>
<style nonce="${o.nonce}">${o.designCss}
${parts.BUTTON_CSS}${parts.TOOLS_SECTION_CSS}${parts.INPUT_CSS}${PAGE_CSS}</style>
</head>
<body>
<main class="il-page">
  <div class="il-head">
    <h1 class="il-title" id="ilTitle">${esc(t.title)}</h1>
    <button type="button" class="file-panel-btn il-close" id="ilClose">${esc(t.close)}</button>
  </div>
  <p class="il-intro" id="ilIntro"></p>
  <div class="il-banner" id="ilStore" role="alert" hidden></div>
  <div class="il-notice" id="ilNotice" role="status" aria-live="polite" hidden></div>
  <section class="file-panel-tools-section" aria-labelledby="ilMine">
    <div class="file-panel-section-title" id="ilMine">${esc(t.mine)}</div>
    <div class="il-empty" id="ilEmpty" hidden>${esc(t.empty)}</div>
    <ul class="il-list" id="ilList"></ul>
    <div class="il-actions">
      <button type="button" class="file-panel-btn" id="ilAddFolder" disabled>${esc(t.addFolder)}</button>
      <button type="button" class="file-panel-btn" id="ilImportZip" disabled>${esc(t.importZip)}</button>
    </div>
    <div class="il-max" id="ilMax" hidden></div>
  </section>
  <section class="file-panel-tools-section" aria-labelledby="ilVendorsTitle">
    <div class="file-panel-section-title" id="ilVendorsTitle">${esc(t.vendors)}</div>
    <p class="il-hint">${esc(t.vendorsHint)}</p>
    <div class="il-vendors" id="ilVendors"></div>
    <div class="il-progress" id="ilProgress" role="status" aria-live="polite" hidden></div>
  </section>
</main>
<script type="application/json" id="ilTexts" nonce="${o.nonce}">${json}</script>
<script nonce="${o.nonce}">${PAGE_JS}</script>
</body>
</html>`;
}

