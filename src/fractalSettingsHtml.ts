/**
 * fractalSettingsHtml.ts — 「Fractal の設定」の画面の HTML（spec 20261214-1335-sync-global-defaults の 2026-12-14 の改め — D5）
 *
 * 1 つの Fractal（`<名前>.fractal`）の道具: 同期の設定（有効・同期先をまだ持たないノートの既定の同期先 S3 / Google Drive・この PC の自動同期・
 * 秒数の表示と設定へのリンク — 秒数はすべての Fractal で共通）・その Fractal のノートのすべて同期・S3 / Google Drive にあるノートを開く…。
 * 見た目はノートの Tools タブの同期の欄と同じ部品（src/shared/sync-section-css.js）。vscode に触らない（host は fractalSettingsPanel.ts —
 * VS Code とデスクトップ版で同じ。試験は文を渡してこの HTML を開く）。
 *
 * host → 画面: { type: 'fractalSettingsState', ... }（FractalSettingsState）・{ type: 'fractalSettingsS3Preview', value, valid, location, root }。
 * 画面 → host: fractalSettingsReady / fractalSettingsSet（patch — s3Location は入力欄の文字のまま: host が確かめる）/ fractalSettingsS3Preview（value）/
 * fractalSettingsSyncAll / fractalSettingsOpenRemote / fractalSettingsOpenSetting（key）/ fractalSettingsSignIn / fractalSettingsSignOut。
 * host から来た文字（名前・パス・アカウント・わけ）は textContent で入れる。
 * 2026-12-15 の改め（ユーザー確認）: S3 の置き場所の入力欄（保存のボタン・Enter で書く — 入れた値の例は host の答え。空なら共通の設定 fractal.s3Bucket
 * を使うと出し、その設定へのリンク）。同期がオフのときも同期先・S3 の置き場所・Google のログイン・自動同期の欄を薄く押せない形で出し、「オンに
 * すると使えます」と添える（押せないものは disabled — Tab でも入らない）。オンにしたらその場で押せる
 */
import * as fs from 'fs';
import * as path from 'path';

/**
 * 同期の欄の部品の CSS（ノートの画面と同じ out/shared/sync-section-css.js を実行時に読む — notes-body-html.js と同じ読み方。バンドルに 2 つ目の写しを
 * 入れない。src から動く試験では src/shared の同じファイル）
 */
function syncParts(): { BUTTON_CSS: string; SYNC_SECTION_CSS: string; TOOLS_SECTION_CSS: string; INPUT_CSS: string } {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    return require(path.join(__dirname, 'shared', 'sync-section-css.js'));
}

/** role="radio" の pill を ←→ で選ぶ（ノートの Tools タブと同じ src/shared/radio-pills.js — 2 回目のレビュー 8b）。読めなければ空 */
function radioPillsScript(): string {
    try {
        return fs.readFileSync(path.join(__dirname, 'shared', 'radio-pills.js'), 'utf8');
    } catch {
        return '';
    }
}

/** 画面の文（host が t() で決めて渡す — {…} は画面が埋める） */
export interface FractalSettingsTexts {
    title: string;
    syncSection: string;
    enabled: string;
    on: string;
    off: string;
    target: string;
    offNote: string;          // 同期がオフのとき: オンにすると使えます
    s3Location: string;       // S3 の置き場所の欄の名前
    s3Placeholder: string;
    s3Save: string;           // ボタン
    s3Where: string;          // {root}
    s3Empty: string;          // {setting}（共通の設定へのリンクに置き換える）
    s3Invalid: string;
    s3NoBucket: string;
    driveWhere: string;
    driveSignedIn: string;     // {account}
    driveSignedOut: string;
    driveSigningIn: string;
    driveNotAvailable: string;
    driveSettings: string;     // ボタン: Google のクライアントの設定
    signIn: string;
    signOut: string;
    auto: string;
    delay: string;             // {seconds}
    delayChange: string;
    hint: string;
    notesSection: string;
    notesCount: string;        // {count}
    syncAll: string;
    syncAllRunning: string;
    openRemote: string;
    unreadable: string;        // {error}
}

/** host が画面へ送る状態 */
export interface FractalSettingsState {
    type: 'fractalSettingsState';
    name: string;
    file: string;
    /** 読めない（壊れた・消えた）.fractal — わけ（変えられない） */
    error: string;
    sync: { enabled: boolean; target: 's3' | 'gdrive'; autoSync: boolean };
    delaySeconds: number;
    /** その Fractal の S3 の置き場所の Fractal/（s3://…/Fractal/ — その Fractal の s3Location・空なら既定のバケット。無い・使えない形なら ''） */
    s3Root: string;
    /** その Fractal の S3 の置き場所（.fractal の sync.s3Location — 無ければ ''）・その形が使えるか・共通の設定 fractal.s3Bucket の Fractal/（無ければ ''） */
    s3: { location: string; valid: boolean; commonRoot: string };
    gdrive: { available: boolean; signedIn: boolean; signingIn: boolean; account: string };
    notes: number;
    syncAllRunning: boolean;
    /** 開いたときに focus する欄（1 回だけ） */
    focus?: 's3Location';
}

const PAGE_CSS = `
html, body { margin: 0; }
body { font-family: var(--fr-font-sans, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif); font-size: var(--fr-text-base, 13px);
  color: var(--fr-color-text-primary); background: var(--fr-color-bg-app); }
.fs-page { max-width: 460px; padding: 18px 20px 28px; }
.fs-page [hidden] { display: none !important; }
.fs-name { margin: 0; font-size: var(--fr-text-md, 15px); font-weight: 600; overflow-wrap: anywhere; }
.fs-file { margin-top: 2px; font-size: var(--fr-text-xs, 11px); color: var(--fr-color-text-tertiary); overflow-wrap: anywhere; }
.fs-page .file-panel-tools-section { margin: 16px 0 0; padding: 10px 0 0; border-top: 1px solid var(--fr-color-divider, rgba(128,128,128,.2)); }
.fs-page .s3-panel-section { padding: 7px 0; }
.fs-link { appearance: none; border: 0; padding: 0; background: none; font: inherit; color: var(--fr-color-primary-strong, #0256c3); cursor: pointer; }
.fs-link:hover { text-decoration: underline; }
.fs-row { display: flex; gap: 4px; flex-wrap: wrap; margin-top: 5px; }
.fs-page .s3-input-row { margin-top: 2px; }
.fs-page .file-panel-search-input.invalid { border-color: var(--fr-color-danger, #e55); }
.fs-page .s3-label.fs-field { margin-top: 8px; }
.fs-details.fs-disabled { opacity: .5; }
.fs-link:disabled { cursor: default; text-decoration: none; }
.file-panel-btn:disabled { cursor: default; }
`;

const PAGE_JS = `(function () {
  var vscode = acquireVsCodeApi();
  var T = JSON.parse(document.getElementById('fsTexts').textContent);
  var state = null;
  // S3 の置き場所の欄: host の答え（value・valid・location・root — 今の欄の文字と同じときだけ使う）・書き換えている（状態が来ても上書きしない）・
  // 保存を頼んだ（次の状態で欄を保存した形にする）
  var preview = null;
  var edited = false;
  var saving = false;
  function $(id) { return document.getElementById(id); }
  var input = $('fsS3Location');
  function fill(s, k, v) { return String(s).split('{' + k + '}').join(String(v)); }
  function send(m) { vscode.postMessage(m); }
  function pills(id, value, disabled) {
    var bs = $(id).querySelectorAll('.sync-target-btn');
    for (var i = 0; i < bs.length; i++) { bs[i].setAttribute('aria-checked', bs[i].dataset.value === value ? 'true' : 'false'); bs[i].disabled = !!disabled; }
  }
  /** 同期先・S3 の置き場所・Google のログイン・自動同期の欄を押せるか（同期がオン・読める .fractal） */
  function detailsOn() { return !!state && !state.error && !!state.sync.enabled; }
  function s3() { return (state && state.s3) || { location: '', valid: true, commonRoot: (state && state.s3Root) || '' }; }
  function wire(id, key, map) {
    $(id).addEventListener('click', function (e) {
      var b = e.target && e.target.closest ? e.target.closest('.sync-target-btn') : null;
      if (!b || !state || b.disabled || b.getAttribute('aria-checked') === 'true') return;
      var patch = {}; patch[key] = map(b.dataset.value);
      // その場で出し直す（オンにしたらすぐ押せる・S3 / Google Drive の欄もすぐ替わる — host の状態が来たらそれで出し直す）
      state.sync[key] = patch[key];
      render();
      send({ type: 'fractalSettingsSet', patch: patch });
    });
  }
  wire('fsEnabled', 'enabled', function (v) { return v === 'on'; });
  wire('fsTarget', 'target', function (v) { return v === 'gdrive' ? 'gdrive' : 's3'; });
  wire('fsAuto', 'autoSync', function (v) { return v === 'on'; });
  $('fsBucket').addEventListener('click', function () { send({ type: 'fractalSettingsOpenSetting', key: 's3Bucket' }); });
  $('fsDriveSettings').addEventListener('click', function () { send({ type: 'fractalSettingsOpenSetting', key: 'googleDrive.clientId' }); });
  $('fsDelayChange').addEventListener('click', function () { send({ type: 'fractalSettingsOpenSetting', key: 's3AutoSyncDelay' }); });
  $('fsSignIn').addEventListener('click', function () { $('fsSignIn').disabled = true; send({ type: 'fractalSettingsSignIn' }); });
  $('fsSignOut').addEventListener('click', function () { send({ type: 'fractalSettingsSignOut' }); });
  $('fsSyncAll').addEventListener('click', function () { $('fsSyncAll').disabled = true; send({ type: 'fractalSettingsSyncAll' }); });
  $('fsOpenRemote').addEventListener('click', function () { send({ type: 'fractalSettingsOpenRemote' }); });
  // S3 の置き場所: 入れたら host に確かめと例を頼む（確かめは host の 1 か所 — fractal.s3Bucket と同じ）。保存のボタン・Enter で書く・Esc で戻す
  input.addEventListener('input', function () {
    edited = input.value !== s3().location;
    preview = null;
    renderS3();
    send({ type: 'fractalSettingsS3Preview', value: input.value });
  });
  input.addEventListener('keydown', function (e) {
    if (e.key === 'Enter') { e.preventDefault(); save(); }
    else if (e.key === 'Escape' && edited) { e.preventDefault(); input.value = s3().location; edited = false; preview = null; renderS3(); }
  });
  $('fsS3Save').addEventListener('click', save);
  function save() {
    if ($('fsS3Save').disabled) return;
    saving = true;
    $('fsS3Save').disabled = true;
    send({ type: 'fractalSettingsSet', patch: { s3Location: input.value } });
  }
  /** 今の欄の文字の確かめ（空 = 共通の設定・host の答え・保存した値のままなら状態から。答えを待っている間は null） */
  function current() {
    var v = input.value;
    if (v.trim() === '') return { empty: true, valid: true, location: '', root: '' };
    if (preview && preview.value === v) return { empty: false, valid: !!preview.valid, location: String(preview.location || ''), root: String(preview.root || '') };
    if (!edited && state && v === s3().location) return { empty: false, valid: !!s3().valid, location: v, root: state.s3Root || '' };
    return null;
  }
  function renderS3() {
    if (!state) return;
    var on = detailsOn();
    var c = current();
    var where = '';
    var bad = false;
    if (c && c.empty) { where = s3().commonRoot ? fill(T.s3Where, 'root', s3().commonRoot) : T.s3NoBucket; bad = !s3().commonRoot; }
    else if (c && c.valid) { where = fill(T.s3Where, 'root', c.root); }
    else if (c) { where = T.s3Invalid; bad = true; }
    $('fsS3Where').textContent = where;
    $('fsS3Where').hidden = !where;
    $('fsS3Where').classList.toggle('attention', bad);
    input.classList.toggle('invalid', !!c && !c.empty && !c.valid);
    input.setAttribute('aria-invalid', !!c && !c.empty && !c.valid ? 'true' : 'false');
    $('fsS3Empty').hidden = !(c && c.empty);
    input.disabled = !on;
    $('fsBucket').disabled = !on;
    $('fsS3Save').disabled = !on || saving || !c || !c.valid || c.location === s3().location;
  }
  function focusAsked() {
    // S3 にあるノートを開く — 置き場所が無いときの案内から: S3 の置き場所の欄へ（押せなければ、まずオンの切り替え・S3 の欄が出ていなければ S3 へ）
    var b;
    if (!detailsOn()) { b = $('fsEnabled').querySelector('[data-value="on"]'); if (b && !b.disabled) b.focus(); return; }
    if (state.sync.target === 'gdrive') { b = $('fsTarget').querySelector('[data-value="s3"]'); if (b) b.focus(); return; }
    input.focus();
  }
  function render() {
    var s = state;
    var broken = !!s.error;
    var on = detailsOn();
    $('fsName').textContent = s.name;
    $('fsFile').textContent = s.file;
    $('fsError').textContent = broken ? fill(T.unreadable, 'error', s.error) : '';
    $('fsError').hidden = !broken;
    pills('fsEnabled', s.sync.enabled ? 'on' : 'off', broken);
    // オフのときも欄を見せる（薄く・押せない — 2026-12-15 の改め: 何も出ないと設定が無いように見えた）
    $('fsOffNote').hidden = on || broken;
    $('fsDetails').classList.toggle('fs-disabled', !on);
    $('fsDetails').setAttribute('aria-disabled', on ? 'false' : 'true');
    pills('fsTarget', s.sync.target, !on);
    pills('fsAuto', s.sync.autoSync ? 'on' : 'off', !on);
    var drive = s.sync.target === 'gdrive';
    $('fsS3Pane').hidden = drive;
    $('fsDrivePane').hidden = !drive;
    // S3 の置き場所（書き換えている間は状態で上書きしない — 保存を頼んだあとの状態は保存した形）
    if (saving || !edited) { input.value = s3().location; edited = false; saving = false; preview = null; }
    renderS3();
    var g = s.gdrive;
    $('fsDriveAccount').textContent = !g.available ? T.driveNotAvailable : g.signingIn ? T.driveSigningIn : g.signedIn ? fill(T.driveSignedIn, 'account', g.account) : T.driveSignedOut;
    $('fsDriveAccount').classList.toggle('attention', !g.available || (!g.signedIn && !g.signingIn));
    $('fsSignIn').hidden = !g.available || g.signedIn;
    $('fsSignIn').disabled = !on || g.signingIn;
    $('fsSignOut').hidden = !g.available || !g.signedIn;
    $('fsSignOut').disabled = !on;
    $('fsDriveSettings').hidden = g.available;
    $('fsDriveSettings').disabled = !on;
    $('fsDelay').textContent = fill(T.delay, 'seconds', s.delaySeconds);
    $('fsDelayChange').disabled = !on;
    $('fsCount').textContent = fill(T.notesCount, 'count', s.notes);
    $('fsSyncAll').disabled = broken || s.syncAllRunning || s.notes === 0;
    $('fsSyncAll').textContent = s.syncAllRunning ? T.syncAllRunning : T.syncAll;
    $('fsOpenRemote').disabled = broken;
    if (s.focus === 's3Location') { s.focus = undefined; focusAsked(); }
  }
  window.addEventListener('message', function (e) {
    var d = e.data;
    if (d && d.type === 'fractalSettingsState') { state = d; render(); }
    else if (d && d.type === 'fractalSettingsS3Preview' && state && d.value === input.value) { preview = d; renderS3(); }
  });
  send({ type: 'fractalSettingsReady' });
})();`;

function esc(s: string): string {
    return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/**
 * 画面の HTML。designCss = 拡張機能の tokens.css + fr-base.css（out/webview — 読めなければ空: 各規則の既定の色）。theme = fractal.theme
 * （auto / light / dark — tokens.css の data-fr-theme）。CSP は自分の nonce の style と script だけ（外へは何も読まない）
 */
export function buildFractalSettingsHtml(o: { nonce: string; lang: string; theme: string; designCss: string; texts: FractalSettingsTexts }): string {
    const t = o.texts;
    const SYNC_PARTS = syncParts();
    const theme = o.theme === 'light' || o.theme === 'dark' ? o.theme : 'auto';
    const json = JSON.stringify(t).replace(/</g, '\\u003c');
    // 欄の部品は状態が来るまで押せない形（同期の欄 — 状態が来たら render が決める）
    const pill = (value: string, label: string, off = false) => `<button type="button" class="sync-target-btn" role="radio" data-value="${value}" aria-checked="false"${off ? ' disabled' : ''}>${esc(label)}</button>`;
    // 「空なら共通の設定 {setting} を使います」— {setting} を設定を開くリンクに（無い言語の文なら後ろに足す）
    const settingLink = '<button type="button" class="fs-link" id="fsBucket" disabled>fractal.s3Bucket</button>';
    const emptyParts = t.s3Empty.split('{setting}');
    const emptyLine = emptyParts.length >= 2 ? `${esc(emptyParts[0])}${settingLink}${esc(emptyParts.slice(1).join(''))}` : `${esc(t.s3Empty)} ${settingLink}`;
    return `<!DOCTYPE html>
<html lang="${esc(o.lang)}" data-fr-theme="${theme}">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'nonce-${o.nonce}'; script-src 'nonce-${o.nonce}'; img-src 'none'; connect-src 'none'; form-action 'none';">
<title>${esc(t.title)}</title>
<style nonce="${o.nonce}">${o.designCss}
${SYNC_PARTS.BUTTON_CSS}${SYNC_PARTS.SYNC_SECTION_CSS}${SYNC_PARTS.TOOLS_SECTION_CSS}${SYNC_PARTS.INPUT_CSS}${PAGE_CSS}</style>
</head>
<body>
<main class="fs-page">
  <h1 class="fs-name" id="fsName"></h1>
  <div class="fs-file" id="fsFile"></div>
  <div class="s3-status error" id="fsError" hidden></div>
  <section class="file-panel-tools-section">
    <div class="file-panel-section-title">${esc(t.syncSection)}</div>
    <div class="s3-panel-section">
      <span class="s3-label">${esc(t.enabled)}</span>
      <div class="sync-target" id="fsEnabled" role="radiogroup" aria-label="${esc(t.enabled)}">${pill('on', t.on)}${pill('off', t.off)}</div>
      <div class="sync-line" id="fsOffNote" hidden>${esc(t.offNote)}</div>
    </div>
    <div class="fs-details fs-disabled" id="fsDetails" aria-disabled="true">
      <div class="s3-panel-section" id="fsTargetRow">
        <span class="s3-label">${esc(t.target)}</span>
        <div class="sync-target" id="fsTarget" role="radiogroup" aria-label="${esc(t.target)}">${pill('s3', 'S3', true)}${pill('gdrive', 'Google Drive', true)}</div>
        <div id="fsS3Pane">
          <label class="s3-label fs-field" for="fsS3Location">${esc(t.s3Location)}</label>
          <div class="s3-input-row">
            <input type="text" class="file-panel-search-input" id="fsS3Location" placeholder="${esc(t.s3Placeholder)}" spellcheck="false" autocomplete="off" autocapitalize="off" disabled>
            <button type="button" class="file-panel-btn" id="fsS3Save" disabled>${esc(t.s3Save)}</button>
          </div>
          <div class="sync-line" id="fsS3Empty">${emptyLine}</div>
          <div class="sync-line" id="fsS3Where"></div>
        </div>
        <div id="fsDrivePane" hidden>
          <div class="sync-line" id="fsDriveAccount"></div>
          <div class="fs-row">
            <button type="button" class="file-panel-btn" id="fsSignIn" disabled>${esc(t.signIn)}</button>
            <button type="button" class="file-panel-btn" id="fsSignOut" disabled>${esc(t.signOut)}</button>
            <button type="button" class="file-panel-btn" id="fsDriveSettings" disabled>${esc(t.driveSettings)}</button>
          </div>
          <div class="sync-line">${esc(t.driveWhere)}</div>
        </div>
      </div>
      <div class="s3-panel-section" id="fsAutoRow">
        <span class="s3-label">${esc(t.auto)}</span>
        <div class="sync-target" id="fsAuto" role="radiogroup" aria-label="${esc(t.auto)}">${pill('on', t.on, true)}${pill('off', t.off, true)}</div>
        <div class="sync-line"><span id="fsDelay"></span> <button type="button" class="fs-link" id="fsDelayChange" disabled>${esc(t.delayChange)}</button></div>
      </div>
    </div>
    <div class="sync-line">${esc(t.hint)}</div>
  </section>
  <section class="file-panel-tools-section">
    <div class="file-panel-section-title">${esc(t.notesSection)} <span id="fsCount"></span></div>
    <div class="s3-actions">
      <button type="button" class="file-panel-btn s3-action-btn" id="fsSyncAll">${esc(t.syncAll)}</button>
      <button type="button" class="file-panel-btn s3-action-btn" id="fsOpenRemote">${esc(t.openRemote)}</button>
    </div>
  </section>
</main>
<script type="application/json" id="fsTexts" nonce="${o.nonce}">${json}</script>
<script nonce="${o.nonce}">${radioPillsScript()}</script>
<script nonce="${o.nonce}">${PAGE_JS}</script>
</body>
</html>`;
}
