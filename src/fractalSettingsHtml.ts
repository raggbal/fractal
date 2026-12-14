/**
 * fractalSettingsHtml.ts — 「Fractal の設定」の画面の HTML（spec 20261214-1335-sync-global-defaults の 2026-12-14 の改め — D5）
 *
 * 1 つの Fractal（`<名前>.fractal`）の道具: 同期の設定（有効・同期先をまだ持たないノートの既定の同期先 S3 / Google Drive・この PC の自動同期・
 * 秒数の表示と設定へのリンク — 秒数はすべての Fractal で共通）・その Fractal のノートのすべて同期・S3 / Google Drive にあるノートを開く…。
 * 見た目はノートの Tools タブの同期の欄と同じ部品（src/shared/sync-section-css.js）。vscode に触らない（host は fractalSettingsPanel.ts —
 * VS Code とデスクトップ版で同じ。試験は文を渡してこの HTML を開く）。
 *
 * host → 画面: { type: 'fractalSettingsState', ... }（FractalSettingsState）。画面 → host: fractalSettingsReady / fractalSettingsSet（patch）/
 * fractalSettingsSyncAll / fractalSettingsOpenRemote / fractalSettingsOpenSetting（key）/ fractalSettingsSignIn / fractalSettingsSignOut。
 * host から来た文字（名前・パス・アカウント・わけ）は textContent で入れる。
 */
import * as fs from 'fs';
import * as path from 'path';

/**
 * 同期の欄の部品の CSS（ノートの画面と同じ out/shared/sync-section-css.js を実行時に読む — notes-body-html.js と同じ読み方。バンドルに 2 つ目の写しを
 * 入れない。src から動く試験では src/shared の同じファイル）
 */
function syncParts(): { BUTTON_CSS: string; SYNC_SECTION_CSS: string; TOOLS_SECTION_CSS: string } {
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
    s3Where: string;          // {root}
    s3NoBucket: string;
    s3Bucket: string;          // ボタン: 既定の S3 バケットの設定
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
    /** 既定のバケットの Fractal/（s3://…/Fractal/ — 無ければ ''） */
    s3Root: string;
    gdrive: { available: boolean; signedIn: boolean; signingIn: boolean; account: string };
    notes: number;
    syncAllRunning: boolean;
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
`;

const PAGE_JS = `(function () {
  var vscode = acquireVsCodeApi();
  var T = JSON.parse(document.getElementById('fsTexts').textContent);
  var state = null;
  function $(id) { return document.getElementById(id); }
  function fill(s, k, v) { return String(s).split('{' + k + '}').join(String(v)); }
  function send(m) { vscode.postMessage(m); }
  function pills(id, value, disabled) {
    var bs = $(id).querySelectorAll('.sync-target-btn');
    for (var i = 0; i < bs.length; i++) { bs[i].setAttribute('aria-checked', bs[i].dataset.value === value ? 'true' : 'false'); bs[i].disabled = !!disabled; }
  }
  function wire(id, key, map) {
    $(id).addEventListener('click', function (e) {
      var b = e.target && e.target.closest ? e.target.closest('.sync-target-btn') : null;
      if (!b || !state || b.disabled || b.getAttribute('aria-checked') === 'true') return;
      var patch = {}; patch[key] = map(b.dataset.value);
      pills(id, b.dataset.value, false);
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
  function render() {
    var s = state;
    var broken = !!s.error;
    $('fsName').textContent = s.name;
    $('fsFile').textContent = s.file;
    $('fsError').textContent = broken ? fill(T.unreadable, 'error', s.error) : '';
    $('fsError').hidden = !broken;
    pills('fsEnabled', s.sync.enabled ? 'on' : 'off', broken);
    var on = s.sync.enabled && !broken;
    $('fsTargetRow').hidden = !on;
    $('fsAutoRow').hidden = !on;
    pills('fsTarget', s.sync.target, broken);
    pills('fsAuto', s.sync.autoSync ? 'on' : 'off', broken);
    var drive = s.sync.target === 'gdrive';
    $('fsS3Pane').hidden = drive;
    $('fsDrivePane').hidden = !drive;
    $('fsS3Where').textContent = s.s3Root ? fill(T.s3Where, 'root', s.s3Root) : T.s3NoBucket;
    $('fsS3Where').classList.toggle('attention', !s.s3Root);
    var g = s.gdrive;
    $('fsDriveAccount').textContent = !g.available ? T.driveNotAvailable : g.signingIn ? T.driveSigningIn : g.signedIn ? fill(T.driveSignedIn, 'account', g.account) : T.driveSignedOut;
    $('fsDriveAccount').classList.toggle('attention', !g.available || (!g.signedIn && !g.signingIn));
    $('fsSignIn').hidden = !g.available || g.signedIn;
    $('fsSignIn').disabled = g.signingIn;
    $('fsSignOut').hidden = !g.available || !g.signedIn;
    $('fsDriveSettings').hidden = g.available;
    $('fsDelay').textContent = fill(T.delay, 'seconds', s.delaySeconds);
    $('fsCount').textContent = fill(T.notesCount, 'count', s.notes);
    $('fsSyncAll').disabled = broken || s.syncAllRunning || s.notes === 0;
    $('fsSyncAll').textContent = s.syncAllRunning ? T.syncAllRunning : T.syncAll;
    $('fsOpenRemote').disabled = broken;
  }
  window.addEventListener('message', function (e) {
    var d = e.data;
    if (d && d.type === 'fractalSettingsState') { state = d; render(); }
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
    const pill = (value: string, label: string) => `<button type="button" class="sync-target-btn" role="radio" data-value="${value}" aria-checked="false">${esc(label)}</button>`;
    return `<!DOCTYPE html>
<html lang="${esc(o.lang)}" data-fr-theme="${theme}">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'nonce-${o.nonce}'; script-src 'nonce-${o.nonce}'; img-src 'none'; connect-src 'none'; form-action 'none';">
<title>${esc(t.title)}</title>
<style nonce="${o.nonce}">${o.designCss}
${SYNC_PARTS.BUTTON_CSS}${SYNC_PARTS.SYNC_SECTION_CSS}${SYNC_PARTS.TOOLS_SECTION_CSS}${PAGE_CSS}</style>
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
    </div>
    <div class="s3-panel-section" id="fsTargetRow" hidden>
      <span class="s3-label">${esc(t.target)}</span>
      <div class="sync-target" id="fsTarget" role="radiogroup" aria-label="${esc(t.target)}">${pill('s3', 'S3')}${pill('gdrive', 'Google Drive')}</div>
      <div id="fsS3Pane">
        <div class="sync-line" id="fsS3Where"></div>
        <div class="fs-row"><button type="button" class="file-panel-btn" id="fsBucket">${esc(t.s3Bucket)}</button></div>
      </div>
      <div id="fsDrivePane" hidden>
        <div class="sync-line" id="fsDriveAccount"></div>
        <div class="fs-row">
          <button type="button" class="file-panel-btn" id="fsSignIn">${esc(t.signIn)}</button>
          <button type="button" class="file-panel-btn" id="fsSignOut">${esc(t.signOut)}</button>
          <button type="button" class="file-panel-btn" id="fsDriveSettings">${esc(t.driveSettings)}</button>
        </div>
        <div class="sync-line">${esc(t.driveWhere)}</div>
      </div>
    </div>
    <div class="s3-panel-section" id="fsAutoRow" hidden>
      <span class="s3-label">${esc(t.auto)}</span>
      <div class="sync-target" id="fsAuto" role="radiogroup" aria-label="${esc(t.auto)}">${pill('on', t.on)}${pill('off', t.off)}</div>
      <div class="sync-line"><span id="fsDelay"></span> <button type="button" class="fs-link" id="fsDelayChange">${esc(t.delayChange)}</button></div>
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
