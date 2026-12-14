'use strict';

/**
 * 同期の欄の部品の CSS — ノートの Tools タブの同期の欄（notes-body-html.js）と「Fractal の設定」の画面（src/fractalSettingsHtml.ts）で同じもの
 * （spec 20261214-1335-sync-global-defaults の 2026-12-14 の改め: 見た目は同じ部品で）。色・角・文字は tokens.css の --fr-*（docs/design/modern-2026.md）
 *
 * BUTTON_CSS: 副ボタン .file-panel-btn（§7.4）
 * SYNC_SECTION_CSS: 同期の欄（.s3-* の見出し・状態・ボタン・自動同期の状態・進み具合 / .sync-target の pill / Google Drive のアカウント・フォルダ /
 *   .sync-line の文 / .sync-adopt）
 * TOOLS_SECTION_CSS: Tools タブの欄と見出し（.file-panel-tools-section / .file-panel-section-title）
 * INPUT_CSS: 入力欄 .file-panel-search-input（§7.5 — Notes の検索・Tools タブの S3 のパスの欄・「Fractal の設定」の画面の S3 の置き場所の欄:
 *   2026-12-15 の改め）
 */
var BUTTON_CSS = `        /* 副ボタン（§7.4）: 地 bg-elevated・縁 1px border-strong・文字 text-primary。hover で fill-hover を重ねる。
           icon だけのボタン（☰ / < >）と新規の行のボタンは下で枠のない形に上書きする */
        .file-panel-btn {
            background: var(--fr-color-bg-elevated, transparent);
            border: 1px solid var(--fr-color-border-strong, var(--outliner-border, #e0e0e0));
            border-radius: var(--fr-radius-sm, 6px);
            cursor: pointer;
            color: var(--fr-color-text-primary, inherit);
            padding: 6px 8px; line-height: 1; font-size: var(--fr-text-sm, 12px); font-weight: 500;
            font-family: inherit;
            display: flex; align-items: center; justify-content: center; gap: 6px;
        }
        .file-panel-btn:hover {
            background-image: linear-gradient(var(--fr-color-fill-hover), var(--fr-color-fill-hover));
        }
        .file-panel-btn:active {
            background-image: linear-gradient(var(--fr-color-fill-active), var(--fr-color-fill-active));
        }
        .file-panel-btn:focus-visible {
            outline: 2px solid var(--fr-color-focus-ring);
            outline-offset: 1px;
            box-shadow: none;
        }
        .file-panel-btn svg { stroke-width: 1.75; }
`;

var SYNC_SECTION_CSS = `        /* ── S3 Tab ── */
        .s3-panel-section { padding: 7px 11px; }
        .s3-label { font-size: var(--fr-text-xs, 11px); color: var(--fr-color-text-secondary); margin-bottom: 4px; display: block; }
        .s3-input-row { display: flex; gap: 4px; }
        .s3-input-row .file-panel-search-input { flex: 1; }
        .s3-status { font-size: var(--fr-text-xs, 11px); margin-top: 5px; color: var(--fr-color-text-tertiary); }
        .s3-status.ok { color: var(--fr-color-success-text, #3a3); }
        .s3-status.error { color: var(--fr-color-danger, #e55); }
        .s3-actions { display: flex; flex-direction: column; gap: 5px; padding-top: 4px; }
        .s3-action-btn {
            width: 100%; text-align: center; padding: 7px 11px;
            font-size: var(--fr-text-xs, 11px); border-radius: var(--fr-radius-sm, 6px);
        }
        /* 一覧の中の危険なボタン（§7.4）: ghost の文字 danger + hover danger-soft */
        .s3-action-btn.s3-danger {
            border-color: var(--fr-color-border-strong);
            color: var(--fr-color-danger, #c44);
        }
        .s3-action-btn.s3-danger:hover {
            background: var(--fr-color-danger-soft, rgba(204, 68, 68, 0.1));
        }
        .s3-action-btn:disabled { opacity: 0.4; cursor: not-allowed; }
        .s3-action-btn:disabled:hover { background-image: none; }
        /* spec 20261211-1506-s3-auto-sync D6: 自動同期の状態（同期ボタンのすぐ下の文字だけ — focus は取らない。失敗は title に理由） */
        .s3-auto-status { font-size: var(--fr-text-xs, 11px); color: var(--fr-color-text-tertiary); margin-top: -2px; text-align: center; }
        .s3-auto-status.failed { color: var(--fr-color-danger, #e55); cursor: help; }
        .s3-auto-status.attention { color: var(--fr-color-warning-text, #b26b00); cursor: help; }
        .s3-progress { padding: 7px 11px; }
        .s3-progress-message { font-size: var(--fr-text-xs, 11px); font-weight: 500; }
        .s3-progress-detail { font-size: 10px; color: var(--fr-color-text-tertiary); margin-top: 2px; word-break: break-all; }
        /* spec 20261214-0000-gdrive-sync D6: note ごとの同期先（S3 / Google Drive）— タブと同じ pill の 2 択（選んだほうは bg-elevated + 影 1）。
           Google Drive のログイン・アカウント・note の Drive のフォルダ。文字は textContent で入れる（アカウント・フォルダの名前は相手から来る） */
        .sync-target { display: flex; gap: 2px; padding: 2px; border-radius: var(--fr-radius-sm, 6px); background: var(--fr-color-fill-subtle, rgba(128, 128, 128, 0.08)); }
        .sync-target-btn {
            flex: 1; min-width: 0; height: 24px; padding: 0 6px; border: none; background: transparent; cursor: pointer;
            border-radius: var(--fr-radius-xs, 4px); font: inherit; font-size: var(--fr-text-xs, 11px); color: var(--fr-color-text-secondary);
            white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
        }
        .sync-target-btn:hover { background: var(--fr-color-fill-hover, rgba(128, 128, 128, 0.12)); color: var(--fr-color-text-primary); }
        .sync-target-btn[aria-checked="true"] {
            background: var(--fr-color-bg-elevated, #fff); color: var(--fr-color-text-primary); font-weight: 500;
            box-shadow: var(--fr-shadow-1, 0 1px 2px rgba(0, 0, 0, 0.08));
        }
        .sync-target-btn:focus-visible { outline: 2px solid var(--fr-color-focus-ring, #0A68E6); outline-offset: 1px; }
        .gdrive-account { font-size: var(--fr-text-xs, 11px); color: var(--fr-color-text-secondary); margin-bottom: 5px; overflow-wrap: anywhere; }
        .gdrive-account-row { display: flex; gap: 4px; flex-wrap: wrap; }
        .gdrive-folder { font-size: var(--fr-text-xs, 11px); color: var(--fr-color-text-primary); overflow-wrap: anywhere; }
        .gdrive-folder.none { color: var(--fr-color-text-tertiary); }
        /* spec 20261214-1335-sync-global-defaults D2・D5: このノートの自動同期の上書き（同じ pill の 3 択）と実効の値・全体の同期先で同期する・
           全体の同期先に合わせる。文字は textContent で入れる（同期先の名前・わけは host から来る） */
        .sync-line { font-size: var(--fr-text-xs, 11px); color: var(--fr-color-text-secondary); margin-top: 5px; overflow-wrap: anywhere; }
        .sync-line.attention { color: var(--fr-color-warning-text, #b26b00); }
        .sync-adopt { margin-top: 5px; }
`;

var TOOLS_SECTION_CSS = `        .file-panel-tools-section {
            margin: 9px 0; padding: 0;
        }
        .file-panel-section-title {
            font-weight: 600; font-size: var(--fr-text-sm, 12px); margin-bottom: 5px;
            color: var(--fr-color-text-secondary);
        }

`;

var INPUT_CSS = `        /* 共通の入力欄（Tools の S3 bucket 欄も使う） */
        /* 入力欄（§7.5）: 休みは地 fill-subtle + 透明の縁（縁で囲まない）。focus で地 bg-app + 縁 focus-ring + halo */
        .file-panel-search-input {
            width: 100%; padding: 4px 8px; font-size: var(--fr-text-sm, 12px);
            border: 1px solid transparent;
            border-radius: var(--fr-radius-sm, 6px);
            background: var(--fr-color-fill-subtle, var(--outliner-bg, #fff));
            color: var(--fr-color-text-primary, inherit); outline: none;
            font-family: inherit;
            box-sizing: border-box;
        }
        .file-panel-search-input:hover:not(:focus) { background: var(--fr-color-fill-hover); }
        .file-panel-search-input:focus {
            background: var(--fr-color-bg-app);
            border-color: var(--fr-color-focus-ring);
            box-shadow: var(--fr-shadow-focus, 0 0 0 3px rgba(79, 107, 255, 0.25));
        }
        .file-panel-search-input::placeholder { color: var(--fr-color-text-tertiary); opacity: 1; }
`;

module.exports = { BUTTON_CSS, SYNC_SECTION_CSS, TOOLS_SECTION_CSS, INPUT_CSS };
