/**
 * file-viewer.js — file viewer webview 本体（PDF レンダ + HTML sandbox 表示 + 読み込み失敗 UI）
 *
 * sprint 20260815-075428-file-viewer-3panes / FR-FV-03（PDF）/ FR-FV-04（HTML）/ FR-FV-07（失敗 UI）
 * + FR-FV-10（既定でコピー可）/ FR-FV-11（script は明示オプトイン）。
 * ADRL-0064（HTML = iframe 方式 B・blob + base 注入）→ 一部 supersede: ADRL-0067（sandbox は既定
 * 'allow-scripts'、防御の実体は blob が継承する CSP script-src 'nonce-…' — 手動テスト⑤で
 * sandbox="" ではコピーすらできないと判明したため）/
 * ADRL-0065（PDF = pdfjs 4.10.38 browser バンドル + pdf_viewer.mjs）。
 *
 * md 実装（editor.js / EditorInstance / SidePanelHostBridge / notes-md-dispatcher）への
 * import / window 参照は禁止（NFR-FV-02 — TC-FV-31 が番人）。
 *
 * 設定は window.__viewerConfig（host の fileViewerContent.ts / テストハーネスが注入）:
 *   { pdfjsLibUri, workerUri, cMapUrl, standardFontDataUrl, kind?, fileUri?, nonce?, embedAllow? }
 *   （embedAllow = html の埋め込みの一覧。sidepanel/note 面は open の opts.embedAllow で渡す — spec 20261119-1746 SEC-1）
 * kind/fileUri があれば自動オープン（standalone 面）。sidepanel/note 面は
 * window.__fileViewer.open(kind, uri, mountEl) で任意の要素にマウントする（1 実装 3 マウント）。
 */
(function () {
    'use strict';

    // acquireVsCodeApi は webview につき 1 回しか呼べない — notes/outliner webview では
    // host-bridge が取得済みで 2 回目は throw する（SEC-2 修正で実測）。try/catch + 既存
    // bridge の post 関数（__pdfExportPost = notes/outliner 両 bridge が公開済み）に縮退する
    let vscode = null;
    try {
        vscode = typeof window.acquireVsCodeApi === 'function' ? window.acquireVsCodeApi() : null;
    } catch (e) { vscode = null; }
    const config = window.__viewerConfig || {};

    /** テスト観測用: 最後に getDocument へ渡した主要パラメータ（TC-FV-06） */
    window.__lastGetDocumentParams = null;

    function postMessage(msg) {
        if (vscode) { vscode.postMessage(msg); return; }
        if (typeof window.__pdfExportPost === 'function') { window.__pdfExportPost(msg); }
    }

    // mount → cleanup（pdfDocument.destroy 等）の対応（TASK-10 — destroy でリソースも解放）
    const cleanupRegistry = new WeakMap();

    // ── 新 viewer kind（sprint 20260823-165314 / FR-FV-17 = ADRL-0092） ─────────────────
    // kind 別 ESM モジュールを初回 open 時に動的 import（pdfjs の import(config.pdfjsLibUri) precedent）。
    // Promise キャッシュで単一飛行（同 kind 連続 open で二重 import しない）。失敗はキャッシュしない。
    // drawio: sprint 20261009-130815（ADRL-0135 — 隔離 iframe 描画のモジュール）
    const VIEWER_MODULE_KINDS = ['text', 'image', 'docx', 'xlsx', 'pptx', 'drawio'];
    const viewerModulePromises = new Map();
    function loadViewerModule(kind) {
        const cached = viewerModulePromises.get(kind);
        if (cached) { return cached; }
        const uri = (config.viewerModuleUris || {})[kind];
        if (!uri) { return Promise.reject(new Error('viewer module uri not configured: ' + kind)); }
        const p = import(uri);
        viewerModulePromises.set(kind, p);
        p.catch(() => { viewerModulePromises.delete(kind); });
        return p;
    }

    /**
     * locHint（添付中身検索の位置ヒント）の kind 別 parse（FR-FV-22）。
     * 書式の正典 = doc-text-extract.ts（pdf=`p.N` / xlsx=`シート名!セル` / pptx=`slide N`。
     * docx/text は loc なし = null → findQuery のみで着地）。
     */
    function parseLocHint(kind, locHint) {
        if (!locHint) { return null; }
        const s = String(locHint);
        if (kind === 'pdf') {
            const m = /p\.?\s*(\d+)/.exec(s);
            return m ? { page: parseInt(m[1], 10) } : null;
        }
        if (kind === 'xlsx') {
            // シート名に '!' を含みうるため最後の '!' で分割
            const i = s.lastIndexOf('!');
            if (i > 0) {
                const cell = s.slice(i + 1);
                if (/^[A-Za-z]+[0-9]+$/.test(cell)) { return { sheet: s.slice(0, i), cell: cell.toUpperCase() }; }
            }
            return null;
        }
        if (kind === 'pptx') {
            const m = /slide\s*(\d+)/i.exec(s);
            return m ? { slide: parseInt(m[1], 10) } : null;
        }
        return null;
    }

    // viewer の見た目は 3 面（standalone/sidepanel/note）どこでも同一になるよう自己完結で注入する。
    // 色は Fractal のテーマトークン（--fr-*）だけを使う。standalone viewer webview も tokens.css を読み
    // data-fr-theme を持つ（fileViewerContent.ts）。token が無い面ではライト既定にフォールバック
    //（実機検収 2026-08-15: --vscode-* 直参照だとダーク VS Code で viewer だけ真っ黒になり、ライト基調のアプリ UI と乖離した）
    // TASK-12: 開いている viewer mount → find state（Cmd+F の一元先取り用。destroy で解除）
    const findRegistry = new Map();
    function activeFindState() {
        const ae = document.activeElement;
        // 優先 1: activeElement を含む mount（複数 viewer 共存時の一意化）
        for (const [mount, st] of findRegistry) {
            if (!mount.isConnected) { findRegistry.delete(mount); continue; }
            if (ae && mount.contains(ae)) { return st; }
        }
        // 優先 2: viewer 外の**可視の**入力/編集面にフォーカスがある時は奪わない（md editor 等）。
        // 注: note 面 viewer 表示中は隠れた md contenteditable に focus が残ることがある
        //（display:none でも activeElement のまま — ユーザー実測 2026-08-23）→ 不可視ならガードしない
        if (ae && (ae.tagName === 'INPUT' || ae.tagName === 'TEXTAREA' || ae.isContentEditable)
            && ae.offsetParent !== null) { return null; }
        // 優先 3: 可視の mount（フォーカスが body 等 = 開いた直後の Cmd+F）
        for (const [mount, st] of findRegistry) {
            if (mount.isConnected && mount.offsetParent !== null) { return st; }
        }
        return null;
    }
    if (!window.__fvFindKeyHooked) {
        window.__fvFindKeyHooked = true;
        window.addEventListener('keydown', (e) => {
            if (!((e.metaKey || e.ctrlKey) && !e.altKey && String(e.key).toLowerCase() === 'f')) { return; }
            const st = activeFindState();
            if (!st || !st.findUi) { return; } // viewer 対象外 → 既存挙動（外部 find）に委ねる
            e.preventDefault();
            e.stopImmediatePropagation();
            st.findUi.open();
        }, true);
    }

    function ensureViewerStyle() {
        if (document.getElementById('file-viewer-style')) { return; }
        const style = document.createElement('style');
        style.id = 'file-viewer-style';
        style.textContent = [
            // modern-2026（docs/design/modern-2026.md §7.14）: viewer の chrome は本文の面（toolbar も本体も bg-app）、
            // 線は divider 1 本、PDF / docx / pptx の紙面の後ろだけ bg-canvas（白い紙面の縁が見える最小の灰）。
            // 色は Fractal の token だけを読む（VS Code のテーマの色 --vscode-* は読まない — P7）。fallback は light の値
            ':root { --fv-bg-bar: var(--fr-color-bg-app, #FFFFFF);',
            '  --fv-bg-body: var(--fr-color-bg-app, #FFFFFF);',
            '  --fv-bg-canvas: var(--fr-color-bg-canvas, #F2F2F4);',
            '  --fv-border: var(--fr-color-divider, #E7E7EA);',
            // 第 7 ラウンド①: 実在トークンは --fr-color-text-primary（md の --text-color の実体）。
            // 旧 --fr-color-text は存在せず fallback へ落下して md より大幅に薄くなっていた（TC-FV-74 が実色を pin）
            '  --fv-text: var(--fr-color-text-primary, #18181B);',
            '  --fv-text-muted: var(--fr-color-text-secondary, #52525B);',
            // 検索欄の地（TC-VFB-08 は「検索欄の地 = --fv-btn-bg」を見る）・hover の塗り
            '  --fv-btn-bg: var(--fr-color-fill-subtle, rgba(24, 24, 27, 0.04));',
            '  --fv-btn-hover: var(--fr-color-fill-hover, rgba(24, 24, 27, 0.055)); }',
            // FR-FV-12（再オープン③）: ボタン chrome は md sidepanel の .side-panel-header-btn
            //（styles.css）の値を自己完結で複製（アイコンボタン化 — 枠付きテキストボタン廃止）
            // 36px の行（5 + ボタン 25 + 5 + 下の線 1 — md の toolbar と同じ。note 面では notes-body-html.js が 36px に固定する）
            '.viewer-toolbar { flex: 0 0 auto; display: flex; gap: 2px; align-items: center;',
            '  padding: 5px 10px; border-bottom: 1px solid var(--fv-border);',
            '  background: var(--fv-bg-bar); color: var(--fv-text);',
            '  font-family: var(--fr-font-sans, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif); }',
            '.viewer-title { flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis;',
            '  white-space: nowrap; font-size: var(--fr-text-base, 13px); font-weight: 500; color: var(--fv-text-muted); margin-right: 6px; }',
            // 休み = 色 text-primary × 不透明度 .62（TC-FV-74 は色が text-primary であることを pin）、hover で 1 + fill-hover
            // 箱は md の toolbar・outliner・sidepanel のヘッダーと同じ 26 × 25（並びの間隔 28px — §7.4）
            '.viewer-toolbar button { flex: 0 0 auto; background: none; border: none; color: var(--fv-text);',
            '  cursor: pointer; padding: 4px; border-radius: var(--fr-radius-sm, 6px); opacity: 0.62;',
            '  box-sizing: border-box; min-width: 26px; min-height: 25px; justify-content: center;',
            '  display: flex; align-items: center; font-size: 12px; line-height: 1; font-family: inherit; }',
            '.viewer-toolbar button:hover { opacity: 1; background: var(--fv-btn-hover); }',
            '.viewer-toolbar button svg { width: 14px; height: 14px; }',
            '.viewer-toolbar button svg[fill="none"] { stroke-width: 1.75; }',
            '.viewer-find-bar { flex: 0 0 auto; display: flex; gap: 4px; align-items: center; padding: 3px 8px;',
            '  background: var(--fv-bg-bar); border-bottom: 1px solid var(--fv-border); }',
            '.viewer-find-bar input { flex: 0 1 220px; min-width: 80px; font-size: 12px; padding: 3px 8px;',
            // 入力欄は viewer の chrome と同じ fractal トークン（--vscode-input-* は VS Code が暗いテーマだと
            // fractal が白でも黒い箱になっていた — 2026-10-23）。休みは地だけ（縁で囲まない）、focus で縁 + halo
            '  background: var(--fv-btn-bg); color: var(--fv-text); font-family: inherit;',
            '  border: 1px solid transparent; border-radius: var(--fr-radius-sm, 6px); outline: none; }',
            '.viewer-find-bar input:focus { border-color: var(--fr-color-focus-ring, #0A68E6);',
            '  box-shadow: var(--fr-shadow-focus, none); }',
            '.viewer-find-count { font-size: 11px; color: var(--fr-color-text-tertiary, #64646C); font-variant-numeric: tabular-nums;',
            '  min-width: 40px; text-align: center; }',
            '.viewer-find-bar button { background: none; border: none; cursor: pointer; opacity: 0.7; padding: 2px 4px;',
            '  color: var(--fv-text); border-radius: var(--fr-radius-sm, 6px); }',
            '.viewer-find-bar button:hover { opacity: 1; background: var(--fv-btn-hover); }',
            // ON = primary-soft + primary-strong（不透明度 1）
            '.viewer-script-toggle[aria-pressed="true"] { opacity: 1; background: var(--fr-color-primary-soft, #E3EEFF);',
            '  color: var(--fr-color-primary-strong, #0256C3); }',
            '.viewer-zoom-in, .viewer-zoom-out, .viewer-zoom-reset { min-width: 26px; font-weight: 600; font-size: 13px;',
            '  justify-content: center; }',
            '.viewer-body { flex: 1 1 auto; position: relative; overflow: auto; min-height: 0;',
            '  background: var(--fv-bg-body); }',
            // html は「ブラウザで見た時」が正 — iframe は常に白ベース
            '.viewer-html-frame { width: 100%; height: 100%; border: none; background: #fff; }',
            // pdf はページ紙面が浮くニュートラル背景（bg-canvas）。紙面の縁は 1px の divider + 段 1 の影
            //（.page は 9px の透明な border を持つので、影は中の .canvasWrapper に付ける）
            '.viewer-pdf-container { background: var(--fv-bg-canvas); }',
            '.viewer-pdf-container .pdfViewer .canvasWrapper { box-shadow: 0 0 0 1px var(--fr-color-divider, #E7E7EA), var(--fr-shadow-1, none); }',
            // FR-VZP-03: ドラッグパンのカーソル（text span 上は選択カーソルを維持）
            '.viewer-pdf-container { cursor: grab; }',
            '.viewer-pdf-container.fv-panning { cursor: grabbing; }',
            '.viewer-pdf-container .textLayer span { cursor: text; }',
            '.viewer-pdf-container .pdfViewer { padding: 12px 0; }',
            // pdfjs は .page の width/height を「内容領域 = scale × ページ寸法」として算出する
            // （pdf.mjs setLayerDimensions）。だが .page は 9px の透明 border を持つため、
            // ホスト webview の `* { box-sizing: border-box }`（src/webview/styles.css:17。note /
            // sidepanel 面はこれを読む）が効くと内容領域が縦横 18px 縮み、canvas（100%）と
            // textLayer（inset:0）だけが縮んで、% 配置の span と inline の絶対 font-size が
            // 食い違う → 選択・コピー用テキストが実描画とズレる（実機検収 2026-08-15）。
            // pdfjs の前提（content-box）を viewer 配下だけで復元する
            '.viewer-pdf-container .pdfViewer .page,',
            '.viewer-pdf-container .pdfViewer .page * { box-sizing: content-box; }',
            // textLayer span は継承で崩れうる字送り系だけリセット（font-size/font-family は
            // pdfjs が span ごとに inline 指定するのでここでは触らない）
            '.viewer-pdf-container .textLayer :is(span, br) { letter-spacing: normal;',
            '  word-spacing: normal; text-transform: none; font-weight: normal; font-style: normal;',
            '  padding: 0; margin: 0; }',
            '.viewer-error { padding: 20px; color: var(--fr-color-danger, #C81E1E);',
            '  font-family: var(--fr-font-sans, sans-serif); font-size: 13px; white-space: pre-wrap; }',
        ].join('\n');
        document.head.appendChild(style);
    }

    /**
     * ツールバーのグリフ（FR-FV-12 / 裁定 18 — 再オープン③）。
     * **md 正典からの verbatim 複製**（TC-FV-61 が字面一致を pin — 独自グリフの発明防止）:
     *   - export/copyPath/copyInAppLink/openInNewTab/expand = editor-body-html.js の
     *     md sidepanel テンプレ SVG（:186-:217）
     *   - openInStandalone/allowScripts = editor-utils.js の LUCIDE_ICONS
     *     （openInTextEditor = VS Code ロゴ / code = `</>`）
     *   - copyPath/copyCheck/revealInFinder = editor-utils.js の LUCIDE_ICONS（copyPath / copied / revealInFinder。
     *     md toolbar の Copy Path・Reveal in Finder と同じグリフ — sidepanel テンプレは SVG を持たなくなった）
     *   - openExternal のみ md analog 不在の新規最小（lucide screen-share — openTab ↗ との識別性）
     * 自己完結コピーの理由: standalone 面は editor-utils.js を読み込まない + NFR-FV-02
     * （md グローバル window.__editorUtils への参照禁止）。表示サイズは CSS（svg 14×14）が正規化する。
     */
    const VIEWER_ICONS = {
        expand: '<svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="15 3 21 3 21 9"/><polyline points="9 21 3 21 3 15"/><line x1="21" y1="3" x2="14" y2="10"/><line x1="3" y1="21" x2="10" y2="14"/></svg>',
        export: '<svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>',
        copyPath: '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="13" height="13" rx="2" ry="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>',
        copyCheck: '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>',
        revealInFinder: '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M10.7 20H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h3.9a2 2 0 0 1 1.69.9l.81 1.2a2 2 0 0 0 1.67.9H20a2 2 0 0 1 2 2v4.1"/><path d="m21 21-1.9-1.9"/><circle cx="17" cy="17" r="3"/></svg>',
        copyInAppLink: '<svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 17H7A5 5 0 0 1 7 7h2"/><path d="M15 7h2a5 5 0 1 1 0 10h-2"/><line x1="8" y1="12" x2="16" y2="12"/></svg>',
        openInNewTab: '<svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/><polyline points="15 3 21 3 21 9"/><line x1="10" y1="14" x2="21" y2="3"/></svg>',
        openInStandalone: '<svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor"><path d="M23.15 2.587L18.21.21a1.494 1.494 0 0 0-1.705.29l-9.46 8.63-4.12-3.128a.999.999 0 0 0-1.276.057L.327 7.261A1 1 0 0 0 .326 8.74L3.899 12 .326 15.26a1 1 0 0 0 .001 1.479L1.65 17.94a.999.999 0 0 0 1.276.057l4.12-3.128 9.46 8.63a1.492 1.492 0 0 0 1.704.29l4.942-2.377A1.5 1.5 0 0 0 24 20.06V3.939a1.5 1.5 0 0 0-.85-1.352zm-5.146 14.861L10.826 12l7.178-5.448v10.896z"/></svg>',
        allowScripts: '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m16 18 6-6-6-6"/><path d="m8 6-6 6 6 6"/></svg>',
        openExternal: '<svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M13 3H4a2 2 0 0 0-2 2v10a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-3"/><path d="M8 21h8"/><path d="M12 17v4"/><path d="m17 8 5-5"/><path d="M17 3h5v5"/></svg>',
        // image viewer 用（sprint 20260823-165314 / FR-FV-19。md analog 不在の新規最小 —
        // fit = lucide maximize / actualSize = 数字 1:1 の最小表現。TC-FV-61 が字面 pin）
        fit: '<svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M8 3H5a2 2 0 0 0-2 2v3"/><path d="M21 8V5a2 2 0 0 0-2-2h-3"/><path d="M3 16v3a2 2 0 0 0 2 2h3"/><path d="M16 21h3a2 2 0 0 0 2-2v-3"/></svg>',
        // drawio viewer のレイヤー（sprint 20261009-130815 / ADRL-0137。md analog 不在の新規 — lucide layers）
        layers: '<svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m12.83 2.18a2 2 0 0 0-1.66 0L2.6 6.08a1 1 0 0 0 0 1.83l8.58 3.91a2 2 0 0 0 1.66 0l8.58-3.9a1 1 0 0 0 0-1.83Z"/><path d="m22 17.65-9.17 4.16a2 2 0 0 1-1.66 0L2 17.65"/><path d="m22 12.65-9.17 4.16a2 2 0 0 1-1.66 0L2 12.65"/></svg>',
        actualSize: '<svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M7 8v8"/><path d="M5 10l2-2"/><path d="M17 8v8"/><path d="M15 10l2-2"/><line x1="11" y1="10" x2="11" y2="10.01"/><line x1="11" y1="14" x2="11" y2="14.01"/></svg>',
    };

    /**
     * ツールバーのラベル（FR-FV-08 の i18n）。note / sidepanel 面は各 webviewContent が
     * window.__outlinerMessages（WebviewMessages）を注入済み。standalone 面（fileViewerContent.ts）は
     * 注入が無いので既定文言（英語）に落ちる。キー自身は messages.ts の interface + 7 locale に登録済み
     * （TC-FV-54 / TC-FV-54c が番人 — フォールバックだけで済ませる silent i18n 債務を防ぐ）
     */
    function label(key, fallback) {
        const msgs = window.__outlinerMessages || {};
        return msgs[key] || fallback;
    }

    /**
     * standalone 面か（= host の fileViewerContent.ts が専用タブに開いた面）。
     * 判別は **live な** window.__viewerConfig の kind/fileUri 有無で行う（design §10 は
     * 「__viewerConfig が存在する面」と書くが、note/sidepanel 面のハーネスや他 webview も
     * __viewerConfig を持ちうるため、自動オープンの条件（下部 :388 と同一）を判別に使う）。
     */
    function isStandaloneFace() {
        const c = window.__viewerConfig;
        return !!(c && c.kind && c.fileUri);
    }

    /** ツールバーにアイコンボタンを 1 つ足す（click で msgFactory() の message を host へ送る） */
    function addAction(bar, className, iconSvg, labelText, msgFactory) {
        const btn = document.createElement('button');
        btn.className = className;
        btn.innerHTML = iconSvg;
        btn.title = labelText;
        btn.setAttribute('aria-label', labelText);
        btn.addEventListener('click', () => { postMessage(msgFactory()); });
        bar.appendChild(btn);
        return btn;
    }

    /**
     * FR-FV-12（再オープン③・裁定 19）: 並び順は requirement FR-FV-12 = design §13 の同一文字列で pin —
     * `[filename] [script 許可](html) [−][+](pdf) [OS で開く][Open in Standalone][Export]
     *  [Copy Path][Copy In-App Link][Open in new tab]`
     * md 正典順（openInTextEditor→export→copyPath→copyInAppLink→openTab→close）の鏡映:
     * OS で開く = アクション群左端 / Open in Standalone = openInTextEditor スロット /
     * Open in new tab = openTab スロット（最右端・sidepanel 面では × の直前）。TC-FV-62 が全順序を pin。
     */
    function buildToolbar(mount, fileUri, kind, filePath, state, opts) {
        const bar = document.createElement('div');
        bar.className = 'viewer-toolbar';
        // 左: ファイル名（何を見ているかの手掛かり）/ 右: 操作ボタン群
        const title = document.createElement('span');
        title.className = 'viewer-title';
        const name = String(filePath || fileUri || '').split(/[/\\]/).pop() || '';
        title.textContent = decodeURIComponentSafe(name);
        bar.appendChild(title);
        // FR-FV-14: sidepanel 面は ⤢ expand を actions 先頭に差し込む（md 正典: expand が
        // header-actions の先頭 = editor-body-html.js:185。呼び出し元が opts.onExpand を渡す）
        if (opts && typeof opts.onExpand === 'function') {
            const ex = document.createElement('button');
            ex.className = 'viewer-expand';
            const exLabel = label('viewerExpand', 'Expand');
            ex.title = exLabel;
            ex.setAttribute('aria-label', exLabel);
            ex.innerHTML = VIEWER_ICONS.expand;
            ex.addEventListener('click', () => { opts.onExpand(); });
            bar.appendChild(ex);
        }
        if (kind === 'html') {
            // FR-FV-11: script は既定で不実行（継承 CSP の nonce ゲート）。ここでユーザーが
            // 明示的にオプトインしたときだけ nonce を付けて再生成する（state は open 呼び出し
            // ローカル = 非永続。別ファイル / 再オープンで必ず静的から始まる）
            const scriptBtn = document.createElement('button');
            scriptBtn.className = 'viewer-script-toggle';
            const scriptLabel = label('viewerAllowScripts', 'Allow scripts (this file only)');
            scriptBtn.title = scriptLabel;
            scriptBtn.setAttribute('aria-label', scriptLabel);
            scriptBtn.innerHTML = VIEWER_ICONS.allowScripts;
            scriptBtn.setAttribute('aria-pressed', state && state.allowScripts ? 'true' : 'false');
            scriptBtn.addEventListener('click', () => {
                if (!state || typeof state.onToggleScripts !== 'function') { return; }
                state.onToggleScripts();
            });
            bar.appendChild(scriptBtn);
        }
        // drawio（sprint 20261009-130815 / ADRL-0137）: ページ選択とレイヤーは [−][+] の直前。
        // DOM 生成だけを行い（非表示で生成）、表示・中身・click 配線は viewer-drawio モジュールが行う
        if (kind === 'drawio') {
            const pageSel = document.createElement('select');
            pageSel.className = 'viewer-drawio-page';
            const pageLabel = label('viewerDrawioPage', 'Page');
            pageSel.title = pageLabel;
            pageSel.setAttribute('aria-label', pageLabel);
            pageSel.style.display = 'none';
            bar.appendChild(pageSel);
            const layersBtn = document.createElement('button');
            layersBtn.className = 'viewer-drawio-layers';
            const layersLabel = label('viewerDrawioLayers', 'Layers');
            layersBtn.title = layersLabel;
            layersBtn.setAttribute('aria-label', layersLabel);
            layersBtn.setAttribute('aria-haspopup', 'true');
            layersBtn.innerHTML = VIEWER_ICONS.layers;
            layersBtn.style.display = 'none';
            bar.appendChild(layersBtn);
        }
        // FR-VZP-02（sprint 20260825-224210 / ADRL-0100 — FR-FV-19 の SYS-1 裁定を supersede）:
        // [−][+] は全 kind に生成する。click 配線は従来どおり kind 側（openPdf / 各 kind モジュール）
        // が querySelector で行う（ここは DOM 生成のみ）
        {
            const zoomOut = document.createElement('button');
            zoomOut.className = 'viewer-zoom-out';
            const zoomOutLabel = label('viewerZoomOut', 'Zoom out');
            zoomOut.title = zoomOutLabel;
            zoomOut.setAttribute('aria-label', zoomOutLabel);
            zoomOut.textContent = '−';
            const zoomIn = document.createElement('button');
            zoomIn.className = 'viewer-zoom-in';
            const zoomInLabel = label('viewerZoomIn', 'Zoom in');
            zoomIn.title = zoomInLabel;
            zoomIn.setAttribute('aria-label', zoomInLabel);
            zoomIn.textContent = '+';
            bar.appendChild(zoomOut);
            bar.appendChild(zoomIn);
            // FR-VZP-06（再オープン①）: ⟲ リセット（image は既存 [フィット] が同機能のため非表示）
            if (kind !== 'image') {
                const zoomReset = document.createElement('button');
                zoomReset.className = 'viewer-zoom-reset';
                const zoomResetLabel = label('viewerZoomReset', 'Reset zoom');
                zoomReset.title = zoomResetLabel;
                zoomReset.setAttribute('aria-label', zoomResetLabel);
                zoomReset.textContent = '⟲';
                bar.appendChild(zoomReset);
            }
        }
        // FR-FV-19: image のみ [フィット][等倍]（[+] の直後 — requirement 全順序表が正）
        if (kind === 'image') {
            const fit = document.createElement('button');
            fit.className = 'viewer-fit';
            const fitLabel = label('viewerFit', 'Fit');
            fit.title = fitLabel;
            fit.setAttribute('aria-label', fitLabel);
            fit.innerHTML = VIEWER_ICONS.fit;
            const actual = document.createElement('button');
            actual.className = 'viewer-actual-size';
            const actualLabel = label('viewerActualSize', 'Actual size');
            actual.title = actualLabel;
            actual.setAttribute('aria-label', actualLabel);
            actual.innerHTML = VIEWER_ICONS.actualSize;
            bar.appendChild(fit);
            bar.appendChild(actual);
        }
        // FR-FV-08（ADRL-0068 / design §10）: message 形は openExternalFallback と同形
        // `{type, fileUri, filePath: filePath || null}`（host 側 case は filePath を fs パスとして使う）
        const standalone = isStandaloneFace();
        // FR-FV-13（§14-6）: 面判別 — notes タブ strip の有無 × file タブ内か（loadTab 経由の表示）
        const hasTabStrip = !!window.__notesTabManager;
        const inTab = !!(opts && opts.inTab);

        // OS で開く（アクション群左端 — 裁定 19）
        addAction(bar, 'viewer-open-external', VIEWER_ICONS.openExternal,
            label('viewerOpenExternal', 'Open in OS default app'),
            // filePath（fs パス）は sidepanel/note 面の host 側 case が openExternal に使う（SEC-2）
            () => ({ type: 'openExternalFallback', fileUri, filePath: filePath || null }));

        // Open in Standalone（vscode タブ — ADRL-0069 決定 2: 既存 viewerOpenInNewTab case を流用・
        // 新 message type を発明しない）。standalone 面は自身 / タブ strip の無い面は
        // Open in new tab（従来どおり vscode タブ）と重複するため非表示
        if (!standalone && hasTabStrip) {
            addAction(bar, 'viewer-open-in-standalone', VIEWER_ICONS.openInStandalone,
                label('viewerOpenInStandalone', 'Open in Standalone'),
                () => ({ type: 'viewerOpenInNewTab', fileUri, filePath: filePath || null, kind }));
        }
        addAction(bar, 'viewer-export-file', VIEWER_ICONS.export, label('viewerExportFile', 'Export'),
            () => ({ type: 'viewerExportFile', fileUri, filePath: filePath || null }));
        // Reveal in Finder（md toolbar と同じ位置 = Copy Path の左）。host 経路は md リンク右クリックの
        // Reveal in Finder と同じ revealLinkTarget（新しい message は作らない）: href = 自分の絶対パス・
        // 基準 md = 自分。kind 'md' は host の clamp root の選択（notes = note フォルダ / outliner = .out の dir）。
        // standalone 面は host（fileViewerProvider）が document.uri を使うので filePath 不要。
        // filePath の無い非 standalone 面は宛先が無いので出さない（copy-inapp-link と同じ条件）
        if (filePath || standalone) {
            addAction(bar, 'viewer-reveal-in-finder', VIEWER_ICONS.revealInFinder,
                label('notesRevealInFinder', 'Reveal in Finder'),
                () => ({ type: 'revealLinkTarget', href: filePath || null, kind: 'md', sidePanelFilePath: filePath || null }));
        }
        const copyBtn = addAction(bar, 'viewer-copy-path', VIEWER_ICONS.copyPath,
            label('viewerCopyPath', 'Copy Path'),
            () => ({ type: 'viewerCopyPath', fileUri, filePath: filePath || null }));
        // クリック後 2 秒チェックマーク遷移（md sidepanel copy-path と同形 — outliner.js precedent）
        copyBtn.addEventListener('click', () => {
            copyBtn.innerHTML = VIEWER_ICONS.copyCheck;
            setTimeout(() => { copyBtn.innerHTML = VIEWER_ICONS.copyPath; }, 2000);
        });
        // filePath が無い面は folder/id 逆引きの起点が無いので非表示。standalone は host が
        // document.uri を持つので filePath 不要（逆引き不成立なら host が warning で no-op）
        if (filePath || standalone) {
            addAction(bar, 'viewer-copy-inapp-link', VIEWER_ICONS.copyInAppLink,
                label('viewerCopyInAppLink', 'Copy In-App Link'),
                () => ({ type: 'viewerCopyInAppLink', fileUri, filePath: filePath || null }));
        }
        // Open in new tab（openTab スロット = 最右端。standalone 面 / file タブ内は自身がタブなので出さない）
        if (!standalone && !inTab) {
            if (hasTabStrip) {
                // FR-FV-13 / ADRL-0069: notes 面は **fractal タブ**（notes タブ strip の kind='file'）で
                // 開く — host 往復ゼロの webview 完結（md sidepanel の openTab = fractal タブと同格）。
                // viewer 表示素材（kind/fileUri）は closure が持つので extra でタブ state に渡す
                const btn = document.createElement('button');
                btn.className = 'viewer-open-in-new-tab';
                const ontLabel = label('viewerOpenInNewTab', 'Open in new tab');
                btn.title = ontLabel;
                btn.setAttribute('aria-label', ontLabel);
                btn.innerHTML = VIEWER_ICONS.openInNewTab;
                btn.addEventListener('click', () => {
                    // viewerEmbedAllow: タブを開き直しても host が確かめた埋め込みの一覧を使う（spec 20261119-1746 SEC-1）
                    window.__notesTabManager.openInNewTab(
                        filePath || fileUri, 'file', decodeURIComponentSafe(name),
                        { viewerKind: kind, viewerFileUri: fileUri, viewerEmbedAllow: (opts && opts.embedAllow) || undefined });
                    // sidepanel 発ならペインを閉じる（md precedent: openTab 後の closeSidePanelImmediate
                    // — outliner.js:7833。loadTab 側の close は「タブ切替時」の排他で、初回 open 時の
                    // 対はここ）※ loadTab too — 二重 close は no-op なので安全
                    if (opts && typeof opts.onClose === 'function') { opts.onClose(); }
                });
                bar.appendChild(btn);
            } else {
                // タブ strip の無い面（outliner 単独面）は従来どおり vscode タブ（standalone viewer）
                addAction(bar, 'viewer-open-in-new-tab', VIEWER_ICONS.openInNewTab,
                    label('viewerOpenInNewTab', 'Open in new tab'),
                    // host が viewType（fractal.fileViewer / fractal.fileViewerHtml）を選ぶために kind を送る
                    () => ({ type: 'viewerOpenInNewTab', fileUri, filePath: filePath || null, kind }));
            }
        }
        // FR-FV-14: sidepanel 面は × close を最右端に差し込む（md 正典: close が最右端 = :219。
        // className は既存 TC/排他経路が参照する viewer-side-panel-close を維持）
        if (opts && typeof opts.onClose === 'function') {
            const closeBtn = document.createElement('button');
            closeBtn.className = 'viewer-side-panel-close';
            const closeLabel = label('viewerClose', 'Close');
            closeBtn.title = closeLabel;
            closeBtn.setAttribute('aria-label', closeLabel);
            closeBtn.textContent = '×';   // md 正典と同形（&times; のテキストボタン）
            closeBtn.addEventListener('click', () => { opts.onClose(); });
            bar.appendChild(closeBtn);
        }
        mount.appendChild(bar);
        return bar;
    }

    function decodeURIComponentSafe(s) {
        try { return decodeURIComponent(s); } catch { return s; }
    }

    function showError(mount, fileUri, message) {
        const body = mount.querySelector('.viewer-body');
        if (body) { body.textContent = ''; }
        const err = document.createElement('div');
        err.className = 'viewer-error';
        err.textContent = message;
        (body || mount).appendChild(err);
    }

    /** FR-VFB-03: 3 面共通 find bar（toolbar と body の間。既定非表示） */
    function buildFindBar(mount, state) {
        const bar = document.createElement('div');
        bar.className = 'viewer-find-bar';
        bar.style.display = 'none';
        const input = document.createElement('input');
        input.type = 'text';
        input.placeholder = label('viewerFind', 'Find');
        input.setAttribute('aria-label', label('viewerFind', 'Find'));
        const count = document.createElement('span');
        count.className = 'viewer-find-count';
        count.textContent = '0/0';
        const prev = document.createElement('button');
        prev.className = 'viewer-find-prev';
        prev.title = label('viewerFind', 'Find') + ' ↑';
        prev.textContent = '↑';
        const next = document.createElement('button');
        next.className = 'viewer-find-next';
        next.title = label('viewerFind', 'Find') + ' ↓';
        next.textContent = '↓';
        const close = document.createElement('button');
        close.className = 'viewer-find-close';
        close.textContent = '✕';
        bar.appendChild(input); bar.appendChild(count); bar.appendChild(prev); bar.appendChild(next); bar.appendChild(close);
        let debounce = null;
        input.addEventListener('input', () => {
            if (debounce) { clearTimeout(debounce); }
            debounce = setTimeout(() => { if (state.findExec) { state.findExec(input.value); } }, 200);
        });
        input.addEventListener('keydown', (e) => {
            if (e.key === 'Enter') { e.preventDefault(); if (state.findStep) { state.findStep(e.shiftKey ? -1 : 1); } }
        });
        // Escape は bar 全体で拾う（prev/next ボタンにフォーカスがある時も閉じる）
        bar.addEventListener('keydown', (e) => {
            if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); state.findUi.close(); }
        });
        prev.addEventListener('click', () => { if (state.findStep) { state.findStep(-1); } });
        next.addEventListener('click', () => { if (state.findStep) { state.findStep(1); } });
        close.addEventListener('click', () => { state.findUi.close(); });
        state.findUi = {
            open() { bar.style.display = 'flex'; try { input.focus(); input.select(); } catch (e) { /* noop */ } },
            openWith(q) { input.value = String(q || ''); this.open(); if (state.findExec) { state.findExec(input.value); } },
            close() {
                bar.style.display = 'none';
                count.textContent = '0/0';
                if (state.findClear) { state.findClear(); }
            },
            onCount(c, t) { count.textContent = String(c) + '/' + String(t); },
            query() { return input.value; },
        };
        mount.appendChild(bar);
    }

    function buildBody(mount) {
        const body = document.createElement('div');
        body.className = 'viewer-body';
        // 3 面のどのマウント先でも高さが立つよう最小スタイルを自己完結で持つ
        // （ホスト側 CSS への依存で iframe/canvas が 0 高さになる事故の防止 — 実環境検収 2026-08-15）
        body.style.flex = '1 1 auto';
        body.style.position = 'relative';
        body.style.overflow = 'auto';
        body.style.minHeight = '0';
        if (!mount.style.display) { mount.style.display = 'flex'; }
        if (!mount.style.flexDirection) { mount.style.flexDirection = 'column'; }
        mount.appendChild(body);
        return body;
    }

    // ── HTML 面（FR-FV-04 — 方式 B: blob + <base> 注入 + sandbox='allow-scripts'） ──────
    // 実環境検収（2026-08-15）で方式 A（iframe src=vscode-resource 直指定）は vscode-webview scheme で
    // 不成立（真っ黒 — service worker が opaque origin iframe の navigation を serve しない）と判明。
    // ADRL-0064 が計画済みのフォールバック方式 B に切替: html テキストを fetch（connect-src で許可済み）→
    // <base href=親dir 絶対URL> を注入して Blob 化 → objectURL を src に。
    //
    // ADRL-0067（手動テスト⑤ — sandbox="" では cmd+c すら効かない）で sandbox は既定
    // 'allow-scripts' になった。**防御の実体は blob が継承する CSP の script-src 'nonce-…'**:
    // blob document は createObjectURL 時点の生成元の policy container を複製するため、
    // ホスト webview の CSP がそのまま効き、nonce を持たないユーザー script は実行されない
    // （FR-FV-10 = 自前注入した nonce 付き copy ヘルパーだけが動く / FR-FV-11 = 明示オプトイン時のみ
    // ユーザー script に同じ nonce を付ける）。allow-same-origin は**絶対に併記しない**
    // （allow-scripts と併記すると自前で sandbox 属性を外せる = 脱出。不変条件 6 / TC-FV-42 が番人）。
    function viewerNonce() {
        // standalone 面は fileViewerContent.ts が config.nonce を注入、
        // note/outliner 面は各 webviewContent が window.__webviewNonce を公開している
        return config.nonce || window.__webviewNonce || '';
    }

    /**
     * cmd+c / cmd+a を execCommand で処理するヘルパーを html に注入する（FR-FV-10）。
     * VS Code webview は nested iframe の native copy キーを殺すため（vscode#129178）、
     * これが無いと選択したテキストをコピーできない（手動テスト⑤で実機確認）。
     * 注入は常時（既定でコピー可）。cut / paste は扱わない（viewer は read-only）。
     */
    function injectCopyHelper(html, nonce) {
        if (!nonce) { return html; }
        const helper = `<script nonce="${nonce}">(function(){document.addEventListener('keydown',function(e){`
            + `if(!(e.metaKey||e.ctrlKey)||e.altKey){return;}`
            + `if(e.key==='c'){try{document.execCommand('copy');}catch(err){}e.preventDefault();}`
            + `else if(e.key==='a'){try{document.execCommand('selectAll');}catch(err){}e.preventDefault();}`
            + `});})();</` + `script>`;
        if (/<\/head\s*>/i.test(html)) { return html.replace(/<\/head\s*>/i, helper + '$&'); }
        // head が無い html は <base> 注入直後に置く（base は必ず先頭側にある）
        const baseIdx = html.search(/<base[^>]*>/i);
        if (baseIdx >= 0) {
            const end = html.indexOf('>', baseIdx) + 1;
            return html.slice(0, end) + helper + html.slice(end);
        }
        return helper + html;
    }

    /**
     * FR-VFB-02: iframe 内検索ヘルパーの注入（injectCopyHelper 同型）。
     * 親との通信は MessageChannel（fvFindInit で port を受け取る）— iframe → 親 window の
     * postMessage は不変条件 7（origin 'null' capture 遮断）で届かないため、port 経由が唯一経路。
     * ハイライトは span ラップ方式（テキストノード単位・case-insensitive・上限 1,000）。
     */
    function injectFindHelper(html, nonce) {
        const nonceAttr = nonce ? ` nonce="${nonce}"` : '';
        const helper = `<script${nonceAttr}>(function(){`
            + `var port=null,spans=[],cur=-1,LIMIT=1000;`
            + `function clearHl(){for(var i=0;i<spans.length;i++){var sp=spans[i];if(!sp.parentNode){continue;}var t=document.createTextNode(sp.textContent);sp.parentNode.replaceChild(t,sp);}spans=[];cur=-1;}`
            + `function rendered(el){try{return !!(el&&el.getClientRects&&el.getClientRects().length);}catch(e){return true;}}`
            + `function collect(){var w=document.createTreeWalker(document.body,NodeFilter.SHOW_TEXT,null);var n,out=[];while((n=w.nextNode())){var pt=n.parentNode;if(!pt){continue;}var tag=pt.nodeName;if(tag==='SCRIPT'||tag==='STYLE'||tag==='NOSCRIPT'){continue;}if(!rendered(pt)){continue;}out.push(n);}return out;}`
            + `function exec(q){clearHl();if(!q){send();return;}var lq=q.toLowerCase();var nodes=collect();`
            + `for(var i=0;i<nodes.length&&spans.length<LIMIT;i++){var node=nodes[i];`
            + `var idx=(node.nodeValue||'').toLowerCase().indexOf(lq);`
            + `while(idx>=0&&spans.length<LIMIT){var match=node.splitText(idx);node=match.splitText(q.length);`
            + `var sp=document.createElement('span');sp.setAttribute('data-fv-find','1');sp.style.backgroundColor='rgba(255,213,79,0.6)';`
            + `match.parentNode.replaceChild(sp,match);sp.appendChild(match);spans.push(sp);`
            + `idx=(node.nodeValue||'').toLowerCase().indexOf(lq);}}`
            + `if(spans.length>0){cur=0;mark();}send();}`
            + `function mark(){for(var i=0;i<spans.length;i++){spans[i].style.backgroundColor=(i===cur)?'rgba(255,150,50,0.95)':'rgba(255,213,79,0.6)';}`
            + `if(cur>=0&&spans[cur]){try{spans[cur].scrollIntoView({block:'center'});}catch(e){}}}`
            + `function step(dir){if(spans.length===0){send();return;}cur=(cur+dir+spans.length)%spans.length;mark();send();}`
            + `function send(){if(port){port.postMessage({current:spans.length?cur+1:0,total:spans.length});}}`
            + `function onCmd(e){var d=(e&&e.data)||{};if(d.type==='fvFind'){exec(String(d.query||''));}`
            + `else if(d.type==='fvFindStep'){step(d.dir===-1?-1:1);}else if(d.type==='fvFindClear'){clearHl();send();}}`
            + `window.addEventListener('message',function(e){var d=e.data||{};if(d.type==='fvFindInit'&&e.ports&&e.ports[0]){port=e.ports[0];port.onmessage=onCmd;}});`
            + `document.addEventListener('keydown',function(e){if((e.metaKey||e.ctrlKey)&&!e.altKey&&String(e.key).toLowerCase()==='f'){e.preventDefault();if(port){port.postMessage({openFind:true});}}});`
            + `})();</` + `script>`;
        if (/<\/head\s*>/i.test(html)) { return html.replace(/<\/head\s*>/i, helper + '$&'); }
        const baseIdx = html.search(/<base[^>]*>/i);
        if (baseIdx >= 0) {
            const end = html.indexOf('>', baseIdx) + 1;
            return html.slice(0, end) + helper + html.slice(end);
        }
        return helper + html;
    }

    /**
     * FR-VZP-01/02b (ADRL-0101 — v2): iframe 内ズームヘルパーの注入（injectFindHelper 同型）。
     * (ctrl||meta)+wheel は iframe 内に閉じる（外側では取れない）ため、iframe 内では
     * preventDefault（VS Code ズーム抑止の穴を塞ぐ — 役割不変）+ ピンチ係数の親への転送
     * だけを行う。倍率の適用は親側 applyHtmlZoom（iframe width(100/z)% + scale(z)）が担い、
     * iframe 内 CSS zoom は使わない（100vh レイアウトで余白が出る v1 機構の廃止）。
     * 係数は viewer-common/pinch-zoom.mjs と同一（exp(-deltaY*0.003) — 4 箇所同時変更の対象:
     * pinch-zoom.mjs / 本注入ヘルパ / 本ファイルの openPdf 系 / viewer-drawio/frame-boot.js）。
     */
    function injectZoomHelper(html, nonce) {
        const nonceAttr = nonce ? ` nonce="${nonce}"` : '';
        const helper = `<script${nonceAttr}>(function(){`
            + `var port=null;`
            + `window.addEventListener('message',function(e){var d=e.data||{};if(d.type==='fvZoomInit'&&e.ports&&e.ports[0]){port=e.ports[0];}});`
            + `window.addEventListener('wheel',function(e){if(!(e.ctrlKey||e.metaKey)){return;}e.preventDefault();e.stopPropagation();`
            + `if(port){port.postMessage({pinch:Math.exp(-e.deltaY*0.003)});}},{passive:false});`
            + `})();</` + `script>`;
        if (/<\/head\s*>/i.test(html)) { return html.replace(/<\/head\s*>/i, helper + '$&'); }
        const baseIdx = html.search(/<base[^>]*>/i);
        if (baseIdx >= 0) {
            const end = html.indexOf('>', baseIdx) + 1;
            return html.slice(0, end) + helper + html.slice(end);
        }
        return helper + html;
    }

    /** オプトイン ON: ユーザー script に同じ nonce を与えて実行可能にする（FR-FV-11） */
    function allowUserScripts(html, nonce) {
        if (!nonce) { return html; }
        // 既に nonce 属性を持つタグには先勝ちで重複するが、対象は自前注入ヘルパーだけなので実害なし
        return html.replace(/<script(?=[\s>])/gi, `<script nonce="${nonce}"`);
    }

    /**
     * spec 20261119-1746-html-asset-import D6（paths.md V1）: HTML が参照する画像・CSS・フォント・script を親で読み、
     * data: / inline にして HTML に埋め込む（viewer-html モジュール）。
     * sandbox の iframe（opaque origin）からはローカルの資源が読めない（Electron は request guard — ADR-0014）。
     * 埋め込むのは host が実体で確かめた一覧（embedAllow — htmlEmbedAllowList の URL）に載っているものだけ（SEC-1）。
     * 一覧の無い面（古い host）・モジュールの無い面・失敗は元の HTML のまま（今までどおり base だけ）
     */
    async function inlineHtmlLocalAssets(html, htmlUrl, embedAllow) {
        if (!Array.isArray(embedAllow) || embedAllow.length === 0) { return html; }
        try {
            const mod = await loadViewerModule('html');
            const r = await mod.default.inlineHtmlAssets(html, htmlUrl, { fetch: (u) => fetch(u), embedAllow });
            return (r && typeof r.html === 'string') ? r.html : html;
        } catch (e) {
            return html;
        }
    }

    async function openHtml(mount, fileUri, state, embedAllow) {
        const body = mount.querySelector('.viewer-body') || buildBody(mount);
        const resp = await fetch(fileUri);
        if (!resp.ok) { throw new Error(`fetch failed: ${resp.status}`); }
        // 相対参照の基底 = html の親 dir の絶対 URL（blob iframe 内の相対 base は解決不能のため必ず絶対化）
        const absUrl = new URL(fileUri, (typeof location !== 'undefined' && location.href) || undefined).href;
        // 埋め込みは開くたびに 1 回だけ（script のトグルの再描画 render() はこれを使い回す — spec 20261119-1746 D6）
        const raw = await inlineHtmlLocalAssets(await resp.text(), absUrl, embedAllow);
        // 埋め込みを待つ間に閉じた・別のファイルを開いた（destroy で body が mount から外れた）なら作らない
        if (!mount.contains(body)) { return null; }
        const baseHref = absUrl.replace(/[^/]*$/, '');
        const baseTag = `<base href="${baseHref}">`;
        const nonce = viewerNonce();
        const iframe = document.createElement('iframe');
        iframe.className = 'viewer-html-frame';
        iframe.style.width = '100%';
        iframe.style.height = '100%';
        iframe.style.border = 'none';
        // リテラル固定（変数結合で allow-same-origin が混入する経路を作らない — 不変条件 6）
        iframe.setAttribute('sandbox', 'allow-scripts');

        let currentBlobUrl = null;
        /** 現在の state（allowScripts）で blob を作り直して src を差し替える */
        function render() {
            let html = raw;
            if (/<head[^>]*>/i.test(html)) {
                html = html.replace(/<head[^>]*>/i, (m) => m + baseTag);
            } else {
                html = baseTag + html;
            }
            // オプトインが ON のときだけユーザー script に nonce を与える。
            // 順序が重要: rewrite を先に済ませてから copy ヘルパーを注入する
            // （逆順だとヘルパーが二重 nonce になるうえ、ヘルパー自身が rewrite 対象になる）
            if (state && state.allowScripts) { html = allowUserScripts(html, nonce); }
            html = injectCopyHelper(html, nonce);
            html = injectFindHelper(html, nonce); // FR-VFB-02（rerender 時も再注入 — 状態は親側 find bar が保持）
            html = injectZoomHelper(html, nonce); // FR-VZP-01/02（倍率は親が保持し fvZoomSet で復元）
            const next = URL.createObjectURL(new Blob([html], { type: 'text/html;charset=utf-8' }));
            const stale = currentBlobUrl;
            currentBlobUrl = next;
            iframe.src = next;
            // 差し替えた旧 objectURL は即 revoke（one-shot の set/clear 対 — リーク防止）
            if (stale) { try { URL.revokeObjectURL(stale); } catch { /* best-effort */ } }
        }
        render();
        if (state) { state.rerenderHtml = render; }
        // FR-VFB-02: 親 ⇄ iframe の find チャネル（MessageChannel — origin 'null' 遮断と非干渉）。
        // rerender（src 差し替え）ごとに load で張り直す（one-shot の set/clear 対）
        let findPort = null;
        let pendingFindQuery = null; // チャネル init 前に findExec された query（one-shot — init 時に flush）
        function initFindChannel() {
            try {
                if (findPort) { try { findPort.close(); } catch (e) { /* best-effort */ } }
                const ch = new MessageChannel();
                findPort = ch.port1;
                findPort.onmessage = (ev) => {
                    const d = (ev && ev.data) || {};
                    if (d.openFind) { if (state && state.findUi) { state.findUi.open(); } return; }
                    if (state && state.findUi) { state.findUi.onCount(d.current || 0, d.total || 0); }
                };
                iframe.contentWindow.postMessage({ type: 'fvFindInit' }, '*', [ch.port2]);
                if (pendingFindQuery != null) {
                    findPort.postMessage({ type: 'fvFind', query: pendingFindQuery });
                    pendingFindQuery = null;
                }
            } catch (e) { /* 縮退: find 不能でも表示は継続 */ }
        }
        iframe.addEventListener('load', initFindChannel);

        // FR-VZP-02b (ADRL-0101 — v2): 倍率は完全に親（htmlZoom）が保持し、iframe 要素へ
        // width/height=(100/z)% + transform scale(z) で適用する（ブラウザズーム同等 —
        // iframe 内部ビューポートが CSS px で拡縮され 100vh レイアウトも reflow する）。
        // rerenderHtml（script トグル）後は load 時の再適用で復元。
        // fvZoomInit チャネルは iframe 内ピンチ（{pinch: 係数} 転送）の受信専用
        let htmlZoom = 1;
        function applyHtmlZoom(z) {
            htmlZoom = Math.min(8, Math.max(0.25, z));
            if (htmlZoom === 1) {
                iframe.style.width = ''; iframe.style.height = '';
                iframe.style.transform = ''; iframe.style.transformOrigin = '';
            } else {
                const pct = (100 / htmlZoom) + '%';
                iframe.style.width = pct; iframe.style.height = pct;
                iframe.style.transform = 'scale(' + htmlZoom + ')';
                iframe.style.transformOrigin = '0 0';
            }
        }
        let zoomPort = null;
        function initZoomChannel() {
            try {
                // rerenderHtml ごとに再実行される — 旧 port は明示 close（findPort と対称 — reviewer iter3 SEC-1）
                if (zoomPort) { try { zoomPort.close(); } catch (e) { /* best-effort */ } }
                const ch = new MessageChannel();
                zoomPort = ch.port1;
                ch.port1.onmessage = (ev) => {
                    const d = (ev && ev.data) || {};
                    if (typeof d.pinch === 'number' && d.pinch > 0) { applyHtmlZoom(htmlZoom * d.pinch); }
                };
                iframe.contentWindow.postMessage({ type: 'fvZoomInit' }, '*', [ch.port2]);
                applyHtmlZoom(htmlZoom);   // rerender 復元（z=1 なら no-op 相当の素戻し）
            } catch (e) { /* 縮退: zoom 不能でも表示は継続 */ }
        }
        iframe.addEventListener('load', initZoomChannel);
        {
            const bar = mount.querySelector('.viewer-toolbar');
            const wireZoom = (sel, mul) => {
                const b = bar && bar.querySelector(sel);
                if (b) { b.addEventListener('click', () => { applyHtmlZoom(htmlZoom * mul); }); }
            };
            wireZoom('.viewer-zoom-in', 1.25);
            wireZoom('.viewer-zoom-out', 1 / 1.25);
            const zr = bar && bar.querySelector('.viewer-zoom-reset');
            if (zr) { zr.addEventListener('click', () => { applyHtmlZoom(1); }); }   // FR-VZP-06
        }
        if (state) {
            state.findExec = (q) => {
                const query = String(q || '');
                if (findPort) { findPort.postMessage({ type: 'fvFind', query }); } else { pendingFindQuery = query; }
            };
            state.findStep = (dir) => { if (findPort) { findPort.postMessage({ type: 'fvFindStep', dir: dir }); } };
            state.findClear = () => { if (findPort) { findPort.postMessage({ type: 'fvFindClear' }); } else { pendingFindQuery = null; } };
        }
        body.appendChild(iframe);
        // 最後の objectURL は destroy 時に revoke（one-shot の set/clear 対）
        const prev = cleanupRegistry.get(mount);
        cleanupRegistry.set(mount, () => {
            if (prev) { prev(); }
            try { if (currentBlobUrl) { URL.revokeObjectURL(currentBlobUrl); } } catch { /* best-effort */ }
        });
        return iframe;
    }

    // ── PDF 面（FR-FV-03 — pdfjs browser バンドル + PDFViewer） ───────────────
    let workerBlobUrl = null;   // 全 open で共有（worker スクリプトは不変）
    async function openPdf(mount, fileUri, state) {
        const body = mount.querySelector('.viewer-body') || buildBody(mount);
        const lib = await import(config.pdfjsLibUri);
        const pdfjsLib = lib.pdfjsLib;
        const pdfjsViewer = lib.pdfjsViewer;
        // 実機検収（2026-08-15）: vscode-resource URL は webview と別 origin のため
        // new Worker(url) が SecurityError になり getDocument が進まない（真っ黒）。
        // worker スクリプトを fetch → blob URL 化して same-origin worker にする
        // （CSP worker-src blob: は 3 面とも許可済み。pdf.worker.min.mjs は単一バンドル = 内部 import なし）
        if (!workerBlobUrl) {
            const wResp = await fetch(config.workerUri);
            if (!wResp.ok) { throw new Error(`worker fetch failed: ${wResp.status}`); }
            workerBlobUrl = URL.createObjectURL(new Blob([await wResp.text()], { type: 'text/javascript' }));
        }
        pdfjsLib.GlobalWorkerOptions.workerSrc = workerBlobUrl;

        // PDF 供給は URL fetch（postMessage ArrayBuffer は pdf.js が detach するため不可 — design §3）
        const resp = await fetch(fileUri);
        if (!resp.ok) { throw new Error(`fetch failed: ${resp.status}`); }
        const data = await resp.arrayBuffer();

        // NFR-FV-06（表示速度の絶対優先 — 第 7 ラウンド②の回帰の教訓）: wasmUrl/iccUrl は**配線しない**
        // + useWasm:false を明示する。配線すると pdfjs 5.x worker が ICC 色空間で
        // `fetchSync(qcms_bg.wasm)` を**同期実行**し、blob worker → vscode-resource の同期 fetch が
        // タイムアウト（実機 ≈30 秒の白画面）する。未配線なら "missing wasmUrl" warn で即 fallback =
        // 4.10 と同等の即時表示（ICC 色管理/JPX wasm は非対応 = 受容。選択品質 #19785/#20492 は
        // DOM/CSS 機構で wasm 非依存 — 影響なし）。TC-FV-72 が番人
        const params = {
            data,
            cMapUrl: config.cMapUrl,
            cMapPacked: true,
            standardFontDataUrl: config.standardFontDataUrl,
            useWasm: false,
            isEvalSupported: false,     // CVE-2024-4367 defense-in-depth（ADRL-0065 決定 5）
        };
        window.__lastGetDocumentParams = {
            cMapUrl: params.cMapUrl,
            useWasm: params.useWasm,
            wasmUrl: params.wasmUrl,    // undefined（不在の pin — TC-FV-72）
            iccUrl: params.iccUrl,      // undefined（同上）
            isEvalSupported: params.isEvalSupported,
        };
        const pdf = await pdfjsLib.getDocument(params).promise;

        // PDFViewer は container: position absolute + 内側 .pdfViewer を要求する
        const container = document.createElement('div');
        container.className = 'viewer-pdf-container';
        container.style.position = 'absolute';
        container.style.inset = '0';
        container.style.overflow = 'auto';
        const inner = document.createElement('div');
        inner.className = 'pdfViewer';
        container.appendChild(inner);
        body.style.position = 'relative';
        body.appendChild(container);

        const eventBus = new pdfjsViewer.EventBus();
        const linkService = new pdfjsViewer.PDFLinkService({ eventBus });
        // FR-VFB-01: PDFFindController はバンドル済み（5.5.207 — 版更新なし = CVE pin 不変・配線のみ）
        const findController = new pdfjsViewer.PDFFindController({ eventBus, linkService });
        const viewer = new pdfjsViewer.PDFViewer({ container, eventBus, linkService, findController });
        linkService.setViewer(viewer);
        eventBus.on('pagesinit', () => { viewer.currentScaleValue = 'page-width'; });
        linkService.setDocument(pdf, null);
        viewer.setDocument(pdf);

        // FR-FV-23 (ADRL-0099): コンテナ幅の変化（ペインリサイズ・レイアウト確定の遅れ・
        // スクロールバー出現・非表示→表示）に page-width を追従させる。page-width は
        // 「代入した瞬間の clientWidth」で決まるため、pagesinit 一度きりだと開いた瞬間だけ
        // 幅が広い場合に PDF がはみ出したまま残る（初期表示はみ出しの間欠バグ）。
        // preset（isNaN = 'page-width' 等）の間だけ再代入 — 手動ズーム（currentScale 数値代入）後は
        // currentScaleValue が数値文字列になり isNaN=false → 追従が構造的に止まる（pdf.js の
        // _updateScrollMode と同じ preset 判定イディオム）。幅 0（非表示中）はスキップ
        // （pdfjs の #setScale は幅 0 の負スケールを未ガード — 表示復帰時の発火でフィットする）。
        const refitObserver = new ResizeObserver(() => {
            const v = viewer.currentScaleValue;
            if (container.clientWidth > 0 && v && isNaN(v)) {
                viewer.currentScaleValue = v;
            }
        });
        refitObserver.observe(container);

        // FR-VZP-01 (ADRL-0100): (ctrl||meta)+wheel = トラックパッドピンチをカーソル不動点ズームに。
        // {passive:false}+preventDefault で viewer 上の VS Code 全体ズームを抑止。係数は
        // viewer-common/pinch-zoom.mjs と同一（exp(-deltaY*0.003) — file-viewer.js は非 ESM のため
        // 直書き複製。変更時は 4 箇所同時 = pinch-zoom.mjs / ここ / html 注入ヘルパ / viewer-drawio/frame-boot.js）。
        // updateScale は数値 scale 化するため refit（上の RO）は手動ズーム後に停止（FR-FV-23 整合）。
        // リスナーは mount 配下 DOM = destroy の DOM 破棄で消滅（NFR-VZP-04・cleanupRegistry 不使用）。
        container.addEventListener('wheel', (e) => {
            if (!(e.ctrlKey || e.metaKey)) { return; }
            e.preventDefault();
            e.stopPropagation();
            viewer.updateScale({
                scaleFactor: Math.exp(-e.deltaY * 0.003),
                origin: [e.clientX, e.clientY],
                drawingDelay: 400,
            });
        }, { passive: false });

        // FR-VZP-03 (ADRL-0100): ドラッグパン。textLayer の text span / annotation 上からの
        // 左ドラッグは従来どおり選択/リンクに委譲（closest('.textLayer') はページ全面を覆うため
        // span 単位で判定 — research-risk 実測）。それ以外はパン。3px 閾値までは click 候補
        //（リンク click を殺さない）。中ボタンはどこからでもパン。
        const isSelectableStart = (t) => !!(t && t.closest && (
            (t.closest('.textLayer') && t.tagName === 'SPAN' && t.textContent) ||
            t.closest('.annotationLayer')));
        container.addEventListener('pointerdown', (e) => {
            if (e.button === 0 && isSelectableStart(e.target)) { return; }
            if (e.button !== 0 && e.button !== 1) { return; }
            if (e.button === 1) { e.preventDefault(); }   // 中ボタンの autoscroll を抑止
            const start = { x: e.clientX, y: e.clientY, sl: container.scrollLeft, st: container.scrollTop };
            let panning = false;
            const move = (ev) => {
                if (!panning && Math.hypot(ev.clientX - start.x, ev.clientY - start.y) < 3) { return; }
                if (!panning) {
                    panning = true;
                    try { container.setPointerCapture(e.pointerId); } catch (eCap) { /* best-effort */ }
                    container.classList.add('fv-panning');
                }
                container.scrollLeft = start.sl - (ev.clientX - start.x);
                container.scrollTop = start.st - (ev.clientY - start.y);
            };
            const up = () => {
                container.removeEventListener('pointermove', move);
                container.removeEventListener('pointerup', up);
                container.removeEventListener('pointercancel', up);
                container.classList.remove('fv-panning');
            };
            container.addEventListener('pointermove', move);
            container.addEventListener('pointerup', up);
            container.addEventListener('pointercancel', up);
        });
        const prevCleanup = cleanupRegistry.get(mount);
        cleanupRegistry.set(mount, () => {
            // QUAL-1: prev が throw しても後続の disconnect を必ず実行（他 2 サイトと同型の guard）
            if (prevCleanup) { try { prevCleanup(); } catch (e6) { /* best-effort */ } }
            try { refitObserver.disconnect(); } catch (e) { /* best-effort */ }
        });

        // 第 8 ラウンド①: cmd/ctrl+A を viewer 内の PDF テキストに限定する。
        // note/sidepanel 面はアプリ UI と同一 document のため、素の select-all だと outliner や
        // ツリーまで選択がはみ出す。container を focus 可能（tabindex=-1）にして viewer 内クリックで
        // focus を取り、cmd+A は .pdfViewer（全ページ textLayer）への selectNodeContents に置換する
        container.tabIndex = -1;
        container.style.outline = 'none';
        const focusViewer = () => { try { container.focus({ preventScroll: true }); } catch { /* noop */ } };
        container.addEventListener('mousedown', focusViewer);
        // 開いた直後の cmd+A も viewer に閉じる（ただし開いている間に使う人がビューアの外を押した・打ったなら奪わない — open の mayAutoFocus）
        eventBus.on('pagesinit', () => { if (!state || typeof state.mayAutoFocus !== 'function' || state.mayAutoFocus()) { focusViewer(); } });
        container.addEventListener('keydown', (e) => {
            if ((e.metaKey || e.ctrlKey) && String(e.key).toLowerCase() === 'a') {
                e.preventDefault();
                e.stopPropagation();
                const sel = window.getSelection();
                if (!sel) { return; }
                const range = document.createRange();
                range.selectNodeContents(inner);
                sel.removeAllRanges();
                sel.addRange(range);
            }
        });

        // FR-VFB-01: find bar 連携（件数は pdfjs のイベント購読・実行は eventBus dispatch）
        if (state) {
            const onCount = (e) => {
                const m = (e && e.matchesCount) || {};
                if (state.findUi) { state.findUi.onCount(m.current || 0, m.total || 0); }
            };
            eventBus.on('updatefindmatchescount', onCount);
            eventBus.on('updatefindcontrolstate', onCount);
            state.findExec = (q) => {
                eventBus.dispatch('find', {
                    source: null, type: '', query: String(q || ''), caseSensitive: false,
                    entireWord: false, highlightAll: true, findPrevious: false, matchDiacritics: false,
                });
            };
            state.findStep = (dir) => {
                eventBus.dispatch('find', {
                    source: null, type: 'again', query: state.findUi ? state.findUi.query() : '', caseSensitive: false,
                    entireWord: false, highlightAll: true, findPrevious: dir === -1, matchDiacritics: false,
                });
            };
            state.findClear = () => { try { eventBus.dispatch('findbarclose', { source: null }); } catch (e) { /* noop */ } };
            // FR-VFB-04 / TASK-12d: locHint（p.N）のページ移動 — pagesinit 前の指定は pending で保持。
            // PDFFindController は**現在ページから**検索を開始するため、ページ移動 → find の順序が本質
            //（find が先だと page 1 の最初のマッチに着地してヒントが無効化される — ユーザー報告）
            let pendingFindPage = null;
            let pagesReady = false;
            const pagesReadyQueue = [];
            state.findGotoPage = (n) => {
                pendingFindPage = n;
                // PDFViewer の setter は pages 初期化前だと **throw せず silent no-op** する（rc.7 の敗因）—
                // 設定後に実値を読み戻して成功を実測検証し、未達なら pagesinit まで pending を保持する
                try { viewer.currentPageNumber = n; } catch (e) { /* pagesinit 待ち */ }
                if (viewer.currentPageNumber === n) { pendingFindPage = null; }
            };
            state.runWhenPagesReady = (fn) => { if (pagesReady) { fn(); } else { pagesReadyQueue.push(fn); } };
            eventBus.on('pagesinit', () => {
                if (pendingFindPage != null) {
                    try { viewer.currentPageNumber = pendingFindPage; } catch (e) { /* noop */ }
                    pendingFindPage = null;
                }
                pagesReady = true;
                while (pagesReadyQueue.length) { try { pagesReadyQueue.shift()(); } catch (e) { /* noop */ } }
            });
        }

        const bar = mount.querySelector('.viewer-toolbar');
        if (bar) {
            const zi = bar.querySelector('.viewer-zoom-in');
            const zo = bar.querySelector('.viewer-zoom-out');
            // FR-VZP-02 (ADRL-0100): pdf.js の increaseScale/decreaseScale へ（内部 clamp 0.1-10・
            // 数値 scale 化で FR-FV-23 refit が停止する性質は currentScale 直接代入時代と同じ）。
            // 旧 currentScale*1.25 直接代入は置換（master pdf-width-refit.md の「不変」宣言は
            // ADRL-0100 で改訂 — close 時に master 側も訂正）
            if (zi) { zi.addEventListener('click', () => { viewer.increaseScale(); }); }
            if (zo) { zo.addEventListener('click', () => { viewer.decreaseScale(); }); }
            // FR-VZP-06: ⟲ = 'page-width' preset 復帰（FR-FV-23 の幅追従 refit も再開する — 意図した挙動）
            const zr = bar.querySelector('.viewer-zoom-reset');
            if (zr) { zr.addEventListener('click', () => { try { viewer.currentScaleValue = 'page-width'; } catch (e) { /* noop */ } }); }
        }
        return { pdf, viewer };
    }

    /**
     * viewer を mountEl に開く（1 実装 3 マウント — standalone/sidepanel/note 共用）。
     * 失敗時は throw せず読み込み失敗 UI に落とす（FR-FV-07）。
     */
    async function open(kind, fileUri, mountEl, filePath, opts) {
        const mount = mountEl || document.getElementById('viewer-root');
        if (!mount) { return; }
        ensureViewerStyle();               // 3 面共通の見た目を自己完結で保証
        destroy(mount);                    // 前回分のリソースを解放してから再構築
        // script の state（FR-FV-11）は open 呼び出しローカル = 非永続。開くたびに既定値から始まる。
        // 既定値は設定 fractal.viewerHtmlAllowScripts（既定 ON — 2026-10-27 ユーザー要望で ADRL-0067 決定 3 の
        // 「明示オプトイン」を上書き）。host が __viewerConfig.htmlScriptsDefault で渡す。false のときだけ従来どおり OFF。
        // ON でも防御は変わらない: sandbox=allow-scripts のみ（allow-same-origin なし = opaque origin）+ 継承 CSP の connect-src
        const liveConfig = window.__viewerConfig || config;
        const state = { allowScripts: kind === 'html' && liveConfig.htmlScriptsDefault !== false, rerenderHtml: null, onToggleScripts: null };
        // 開き終わり・PDF のページができたときの自動の focus（TASK-12・第 8 ラウンド①）は、開いている間に使う人がビューアの外を押した・打った
        // （サイドパネルのビューアを開いてからキャンバスのカードを選んだ など）なら奪わない（2026-12-14: 読み込みが遅いと、あとから選んだ所の
        // focus を奪い、打ったキーがビューアに入った — canvas-sidepanel-open CSP-AC-1 が混んだときだけ落ちた）。30 秒で見張りをやめる
        let userActedElsewhere = false;
        const stopWatchingUser = () => {
            document.removeEventListener('pointerdown', onUserAct, true);
            document.removeEventListener('keydown', onUserAct, true);
        };
        const onUserAct = (e) => {
            if (e.type === 'keydown' && /^(Meta|Control|Alt|Shift)$/.test(e.key)) { return; }
            if (!e.target || !mount.contains(e.target)) { userActedElsewhere = true; stopWatchingUser(); }
        };
        document.addEventListener('pointerdown', onUserAct, true);
        document.addEventListener('keydown', onUserAct, true);
        setTimeout(stopWatchingUser, 30000);
        state.mayAutoFocus = () => !userActedElsewhere;
        state.onToggleScripts = () => {
            if (typeof state.rerenderHtml !== 'function') { return; }
            state.allowScripts = !state.allowScripts;
            state.rerenderHtml();
            const btn = mount.querySelector('.viewer-script-toggle');
            if (btn) { btn.setAttribute('aria-pressed', state.allowScripts ? 'true' : 'false'); }
        };
        buildToolbar(mount, fileUri, kind, filePath, state, opts);
        // FR-VFB-03: ツールバー末尾に 🔍（find bar トグル）。image / drawio は find 対象外のため非表示（FR-FV-19/21・FR-FV-08/12）
        const tb = (kind === 'image' || kind === 'drawio') ? null : mount.querySelector('.viewer-toolbar');
        if (tb) {
            const fbtn = document.createElement('button');
            fbtn.className = 'viewer-find-toggle';
            fbtn.title = label('viewerFind', 'Find');
            fbtn.innerHTML = '<svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>';
            fbtn.setAttribute('aria-label', label('viewerFind', 'Find'));
            fbtn.addEventListener('click', () => { if (state.findUi) { state.findUi.open(); } });
            // 順序 contract（TC-FV-62 / FR-FV-12 改訂）: 表示系（script-toggle）の隣・アクション群（OS で開く〜）の前
            tb.insertBefore(fbtn, tb.querySelector('.viewer-open-external'));
        }
        // drawio は find 非対応（FR-FV-08/12）: find bar を作らない = state.findUi 無し → Cmd+F は先取りしない
        if (kind !== 'drawio') { buildFindBar(mount, state); }
        buildBody(mount);
        // TASK-12（ユーザー報告 2026-08-23）: Cmd+F は window capture で一元先取り（下の
        // __fvFindKeyHook）— フォーカスが webview body にあっても外部 find（VS Code/ブラウザ）に
        // 奪われず当方の find bar が開く。mount は focus 可能にしておく（クリック後の操作性）
        findRegistry.set(mount, state);
        mount.tabIndex = -1;
        mount.style.outline = 'none';
        mount.addEventListener('mousedown', (e) => {
            const t = e.target;
            if (t && t.closest && (t.closest('.viewer-find-bar') || t.closest('input'))) { return; }
            try { mount.focus({ preventScroll: true }); } catch (err) { /* noop */ }
        });
        try {
            if (kind === 'pdf') {
                const { pdf } = await openPdf(mount, fileUri, state);
                // TASK-10: destroy(mount) で pdfDocument（worker / ArrayBuffer）も解放する。
                // FR-FV-23 (DSN-1): openPdf が refitObserver.disconnect を登録済みのため、
                // ここは prev 連鎖形（module-kind 分岐と同型）— 非連鎖 set は先行登録を破棄する
                const prevPdfCleanup = cleanupRegistry.get(mount);
                cleanupRegistry.set(mount, () => {
                    if (prevPdfCleanup) { try { prevPdfCleanup(); } catch (e5) { /* best-effort */ } }
                    try { pdf.destroy(); window.__lastPdfDocDestroyed = true; } catch { /* best-effort */ }
                });
            } else if (kind === 'html') {
                // opts.embedAllow = host が実体で確かめた埋め込みの一覧（spec 20261119-1746 SEC-1。無ければ埋め込まない）
                await openHtml(mount, fileUri, state, opts && opts.embedAllow);
            } else if (VIEWER_MODULE_KINDS.indexOf(kind) !== -1) {
                // sprint 20260823-165314 / FR-FV-17: kind 別 ESM モジュールへ委譲（汎用 mount 契約）。
                // locHint/findQuery はモジュールが one-shot 消費する（open() 側の :findQuery 自動 find
                // ブロックは pdf/html 専用のまま — 下の gate 参照）
                const body = mount.querySelector('.viewer-body');
                const loading = document.createElement('div');
                loading.className = 'viewer-loading';
                loading.textContent = '…';
                body.appendChild(loading);
                const mod = await loadViewerModule(kind);
                const instance = await mod.default.mount({
                    body, mount, state, config, postMessage, label,
                    fileUri, filePath,
                    locHint: parseLocHint(kind, opts && opts.locHint),
                    findQuery: (opts && opts.findQuery) ? String(opts.findQuery) : null,
                });
                try { loading.remove(); } catch (eRm) { /* モジュールが body を作り直した場合 */ }
                if (instance && typeof instance.destroy === 'function') {
                    const prevCleanup = cleanupRegistry.get(mount);
                    cleanupRegistry.set(mount, () => {
                        if (prevCleanup) { try { prevCleanup(); } catch (e3) { /* best-effort */ } }
                        try { instance.destroy(); } catch (e4) { /* best-effort */ }
                    });
                }
            } else {
                showError(mount, fileUri, `unsupported kind: ${kind}`);
            }
            // TASK-12: open 完了時に viewer へ focus（隠れた md editor に focus が残ったままだと
            // Cmd+F の対象が曖昧になる — 開いた直後の Cmd+F を viewer に確定させる）。開いている間にビューアの外を押した・打ったなら奪わない
            if (state.mayAutoFocus()) {
                try { mount.focus({ preventScroll: true }); } catch (e2) { /* noop */ }
            }
            // FR-VFB-04 / TASK-12d: 検索ヒット経由の open は自動 find。pdf はページ移動 **完了後** に
            // find を発行（FindController が現在ページ起点のため — ヒントページのマッチに着地する）
            // module kind（text/image/docx/xlsx/pptx）は mount ctx 経由でモジュール自身が消費するため除外
            if (opts && opts.findQuery && state.findUi && VIEWER_MODULE_KINDS.indexOf(kind) === -1) {
                const fq = String(opts.findQuery);
                const pd = (kind === 'pdf') ? parseLocHint('pdf', opts.locHint) : null;
                if (pd && state.findGotoPage && state.runWhenPagesReady) {
                    state.findGotoPage(pd.page);
                    state.runWhenPagesReady(() => { state.findUi.openWith(fq); });
                } else {
                    state.findUi.openWith(fq);
                }
            }
        } catch (e) {
            showError(mount, fileUri, `このファイルを表示できませんでした（${e && e.message ? e.message : e}）`);
        }
    }

    /** mount の viewer DOM とリソース（pdfDocument 等）を破棄する（note 面の stale 対策） */
    function destroy(mountEl) {
        const mount = mountEl || document.getElementById('viewer-root');
        if (!mount) { return; }
        const cleanup = cleanupRegistry.get(mount);
        if (cleanup) { cleanup(); cleanupRegistry.delete(mount); }
        findRegistry.delete(mount); // TASK-12: Cmd+F 先取り対象から除外（one-shot 対配線）
        mount.textContent = '';
    }

    window.__fileViewer = { open, destroy, parseLocHint };

    // standalone 面: config に kind/fileUri が来ていれば自動オープン
    // （embedAllow = fileViewerProvider が実体で確かめた埋め込みの一覧 — spec 20261119-1746 SEC-1）
    if (config.kind && config.fileUri) {
        open(config.kind, config.fileUri, document.getElementById('viewer-root'), undefined,
            Array.isArray(config.embedAllow) ? { embedAllow: config.embedAllow } : undefined);
    }
})();
