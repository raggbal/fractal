/**
 * スタンドアロンテスト用HTMLを生成するビルドスクリプト
 * 
 * 使用方法:
 *   node test/build-standalone.js
 * 
 * src/webview/editor.jsを読み込んでtest/html/に出力
 */

const fs = require('fs');
const path = require('path');

const editorJsPath = path.join(__dirname, '../src/webview/editor.js');
const editorUtilsJsPath = path.join(__dirname, '../src/webview/editor-utils.js');
const sidePanelBridgePath = path.join(__dirname, '../src/shared/sidepanel-bridge-methods.js');
const linkParserPath = path.join(__dirname, '../src/shared/markdown-link-parser.js');
const testHostBridgePath = path.join(__dirname, '../src/shared/test-host-bridge.js');
const outputPath = path.join(__dirname, 'html/standalone-editor.html');

// vendor/ → test/html/vendor/ にコピー（テストサーバー用）
const vendorSrc = path.join(__dirname, '../vendor');
const vendorDest = path.join(__dirname, 'html/vendor');
if (fs.existsSync(vendorSrc)) {
    fs.mkdirSync(vendorDest, { recursive: true });
    for (const file of fs.readdirSync(vendorSrc)) {
        const srcPath = path.join(vendorSrc, file);
        if (fs.statSync(srcPath).isDirectory()) {
            // fonts/ ディレクトリ
            const destDir = path.join(vendorDest, file);
            fs.mkdirSync(destDir, { recursive: true });
            for (const f of fs.readdirSync(srcPath)) {
                fs.copyFileSync(path.join(srcPath, f), path.join(destDir, f));
            }
        } else {
            fs.copyFileSync(srcPath, path.join(vendorDest, file));
        }
    }
}

// styles.css を読み込み（テーマCSS変数・hljsカラー等を含む）
const stylesPath = path.join(__dirname, '../src/webview/styles.css');
const tokensCssPath = path.join(__dirname, '../src/webview/tokens.css');
const frBaseCssPath = path.join(__dirname, '../src/webview/fr-base.css');
const frComponentsCssPath = path.join(__dirname, '../src/webview/fr-components.css');
const tokensCss = fs.existsSync(tokensCssPath) ? fs.readFileSync(tokensCssPath, 'utf-8') : '';
const frBaseCss = fs.existsSync(frBaseCssPath) ? fs.readFileSync(frBaseCssPath, 'utf-8') : '';
const frComponentsCss = fs.existsSync(frComponentsCssPath) ? fs.readFileSync(frComponentsCssPath, 'utf-8') : '';
const stylesContent = fs.readFileSync(stylesPath, 'utf-8')
    .replace('__FONT_SIZE__', '14');

// editor-utils.js を読み込み（editor.jsより前にロードされる）
// FR-MFIT (sprint 20260901-075849 / ADRL-0109): menu-placement を本番 inline と対で登録する
// 外から来た D&D を dragenter でも受け付ける（src/shared/drag-enter-accept.js）。本番 inline と対で登録する
const dragEnterAcceptScript = fs.readFileSync(path.join(__dirname, '../src/shared/drag-enter-accept.js'), 'utf-8');
const menuPlacementScript = fs.readFileSync(path.join(__dirname, '../src/shared/menu-placement.js'), 'utf-8');
// FR-MSEL-02/04 (TASK-30): 複数選択 payload の正規化（本番 inline と対で 6 点登録）
const batchPayloadScript = fs.readFileSync(path.join(__dirname, '../src/shared/batch-payload.js'), 'utf-8');
const editorUtilsScript = fs.readFileSync(editorUtilsJsPath, 'utf-8');
// harness gap fix (sprint 20260727-102631): production (webviewContent.ts:121-124) と同じく
// html-md-converter bundle (turndown + GFM + Fractal rule) を inline。旧 vendor/turndown*.js は
// bundle に含まれる (かつ test/html/vendor に実体が無く 404 だった) ため script src を置換。
const htmlMdConverterScript = fs.readFileSync(path.join(__dirname, '../src/webview/html-md-converter.js'), 'utf-8');
// sprint 20260724-160000: インライン文字色 共有 core + パレット + ピッカー（editor.js より前）
const inlineColorScript = fs.readFileSync(path.join(__dirname, '../src/shared/inline-color.js'), 'utf-8');
const colorPaletteScript = fs.readFileSync(path.join(__dirname, '../src/shared/notes-color-palette.js'), 'utf-8');
const inlineColorPickerScript = fs.readFileSync(path.join(__dirname, '../src/shared/inline-color-picker.js'), 'utf-8');
// sprint 20260802-075012: PDF エクスポート webview 清書（window.PdfExport seam を露出。editor.js より前にロード）
const pdfExportScript = fs.readFileSync(path.join(__dirname, '../src/webview/pdf-export-webview.js'), 'utf-8');
// FR-SPM-01 (sprint 20260808-000219): sidepanel overflow menu
const sidePanelOverflowScript = fs.readFileSync(path.join(__dirname, '../src/webview/sidepanel-overflow.js'), 'utf-8');
// FR-B06b: cmd 長押しショートカット HUD（静的リスト + 表示ロジック。editor.js より前にロード）
const shortcutListScript = fs.readFileSync(path.join(__dirname, '../src/shared/shortcut-list.js'), 'utf-8');
const shortcutHudScript = fs.readFileSync(path.join(__dirname, '../src/shared/shortcut-hud.js'), 'utf-8');

// editor.jsを読み込み
let editorScript = fs.readFileSync(editorJsPath, 'utf-8');

// 共通ブリッジメソッドを読み込み
const sidePanelBridgeScript = fs.readFileSync(sidePanelBridgePath, 'utf-8');
const linkParserScript = fs.readFileSync(linkParserPath, 'utf-8');

// テスト用HostBridgeを読み込み
const testHostBridgeScript = fs.readFileSync(testHostBridgePath, 'utf-8');

// プレースホルダーを置換
editorScript = editorScript
    .replace('__DEBUG_MODE__', 'false')
    .replace('__I18N__', '{}')
    .replace('__DOCUMENT_BASE_URI__', '')
    .replace('__IS_OUTLINER_PAGE__', 'false')
    .replace('__CONTENT__', '``');

// HTMLテンプレート
const html = `<!DOCTYPE html>
<html lang="en" data-theme="github" data-fr-theme="auto" data-toolbar-mode="full">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>Standalone Editor Test</title>
    <style>${tokensCss}</style>
    <style>${frBaseCss}</style>
    <style>${frComponentsCss}</style>
    <style>
        :root {
            --font-size: 14px;
            --font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif;
            --font-mono: 'SF Mono', Consolas, monospace;
            --bg-color: #ffffff;
            --text-color: #24292f;
            --heading-color: #1f2328;
            --link-color: #0969da;
            --code-bg: #f6f8fa;
            --border-color: #d0d7de;
            --blockquote-color: #57606a;
            --selection-bg: #b6d7ff;
        }
        * { margin: 0; padding: 0; box-sizing: border-box; }
        body {
            font-family: var(--font-family);
            font-size: var(--font-size);
            line-height: 1.6;
            color: var(--text-color);
            background: var(--bg-color);
        }
        .editor {
            max-width: 860px;
            margin: 40px auto;
            padding: 20px 40px;
            min-height: 400px;
            outline: none;
            white-space: pre-wrap;
        }
        .editor h1, .editor h2, .editor h3, .editor h4, .editor h5, .editor h6 {
            color: var(--heading-color);
            margin: 0.5em 0;
            font-weight: 600;
        }
        .editor h1 { font-size: 2em; border-bottom: 1px solid var(--border-color); }
        .editor h2 { font-size: 1.5em; border-bottom: 1px solid var(--border-color); }
        .editor h3 { font-size: 1.25em; }
        .editor p { margin: 0.5em 0; min-height: 1.6em; }
        .editor strong { font-weight: 600; }
        .editor em { font-style: italic; }
        .editor del { text-decoration: line-through; }
        .editor code {
            font-family: var(--font-mono);
            background: var(--code-bg);
            padding: 0.2em 0.4em;
            border-radius: 4px;
        }
        .editor pre {
            background: var(--code-bg);
            padding: 16px;
            border-radius: 6px;
            margin: 1em 0;
            white-space: pre-wrap;
        }
        .editor blockquote {
            margin: 0.5em 0;
            padding: 0 1em;
            color: var(--blockquote-color);
            border-left: 4px solid var(--border-color);
        }
        .editor ul, .editor ol { margin: 0.5em 0; padding-left: 2em; }
        .editor li { margin: 0.25em 0; }
        .editor hr { border: none; border-top: 2px solid var(--border-color); margin: 1em 0; }
        .editor table { border-collapse: collapse; width: 100%; margin: 1em 0; }
        .editor th, .editor td { border: 1px solid var(--border-color); padding: 8px 12px; }
        .editor th { background: var(--code-bg); font-weight: 600; }
        /* Code block header styles */
        .code-block-header {
            display: flex;
            justify-content: space-between;
            align-items: center;
            padding: 4px 8px;
            background: rgba(0,0,0,0.05);
            border-radius: 6px 6px 0 0;
            margin: -16px -16px 8px -16px;
        }
        .code-lang-tag {
            font-size: 12px;
            color: var(--blockquote-color);
            cursor: pointer;
        }
        .code-copy-btn, .code-expand-btn {
            background: none;
            border: none;
            cursor: pointer;
            font-size: 12px;
            color: var(--blockquote-color);
        }
        /* Language selector styles */
        .lang-selector {
            position: fixed;
            background: var(--bg-color);
            border: 1px solid var(--border-color);
            border-radius: 4px;
            box-shadow: 0 4px 12px rgba(0,0,0,0.2);
            max-height: 250px;
            overflow-y: auto;
            z-index: 10000;
            min-width: 140px;
        }
        .lang-selector-item {
            padding: 6px 12px;
            cursor: pointer;
            font-size: 12px;
        }
        .lang-selector-item:hover {
            background: var(--selection-bg);
        }
    </style>
    <style>
        /* Full styles.css for theme support and syntax highlighting */
        ${stylesContent}
    </style>
</head>
<body>
    <div class="sidebar" id="sidebar" style="display:none;"><div class="outline" id="outline"></div></div>
    <div class="sidebar-resizer" id="sidebarResizer" style="display:none;"></div>
    <div class="toolbar" id="toolbar" style="display:none;"></div>
    <div id="statusLeft" style="display:none;"></div>
    <!-- 保存先表示は本番 editor-body-html と同 DOM（.imagedir-path/.filedir-path 子 + 可視）。
         standalone md の保存先クリック UI (FR-MD-02) の E2E を成立させるため。 -->
    <div class="sidebar-status-imagedir" id="statusImageDir">
        <span class="imagedir-label">Image save directory:</span> <span class="imagedir-path" id="imageDirPath"></span>
    </div>
    <div class="sidebar-status-filedir" id="statusFileDir">
        <span class="filedir-label">File save directory:</span> <span class="filedir-path" id="fileDirPath"></span>
    </div>
    <div class="word-count" id="wordCount" style="display:none;"></div>
    <div class="source-editor" id="sourceEditor" style="display:none;"></div>
    <button class="sidebar-toggle" id="closeSidebar" style="display:none;"></button>
    <button data-action="openOutline" id="openSidebarBtn" style="display:none;"></button>
    <!-- Search & Replace elements (hidden, required by script) -->
    <div class="search-replace-box" id="searchReplaceBox" style="display:none;">
        <input class="search-input" id="searchInput" type="text">
        <input class="replace-input" id="replaceInput" type="text">
        <span class="search-count" id="searchCount"></span>
        <button class="search-prev" id="searchPrev"></button>
        <button class="search-next" id="searchNext"></button>
        <button class="toggle-replace" id="toggleReplace"></button>
        <button class="close-search" id="closeSearch"></button>
        <div class="replace-row" id="replaceRow">
            <button class="replace-one" id="replaceOne"></button>
            <button class="replace-all" id="replaceAll"></button>
        </div>
        <input class="search-case-sensitive" id="searchCaseSensitive" type="checkbox">
        <input class="search-whole-word" id="searchWholeWord" type="checkbox">
        <input class="search-regex" id="searchRegex" type="checkbox">
    </div>
    <div class="editor" id="editor" contenteditable="true" spellcheck="false"></div>
    <div class="fractal-resource-footer" style="display:none" data-rrf-template="{count} image(s) are outside the allowed folders and cannot be shown (e.g. {sample}).">
        <span class="rrf-msg">Some images are outside the allowed folders and cannot be shown.</span>
        <button class="rrf-open-settings" data-action="openResourceRootsSettings">Change allowed folders</button>
    </div>

    <script>
    __HTML_MD_CONVERTER_SCRIPT__
    </script>
    <script src="vendor/mermaid.min.js"></script>
    <script src="vendor/katex.min.js"></script>
    <script>
    __LINK_PARSER_SCRIPT__
    </script>
    <script>
    __SIDEPANEL_BRIDGE__
    </script>
    <script>
    __TEST_HOST_BRIDGE__
    </script>
    <script>
    __EDITOR_UTILS_SCRIPT__
    </script>
    <script>
    __COLOR_PALETTE_SCRIPT__
    </script>
    <script>
    __INLINE_COLOR_SCRIPT__
    </script>
    <script>
    __INLINE_COLOR_PICKER_SCRIPT__
    </script>
    <script>
    __PDF_EXPORT_SCRIPT__
    </script>
    <script>
    __SIDEPANEL_OVERFLOW_SCRIPT__
    </script>
    <script>
    __SHORTCUT_LIST_SCRIPT__
    </script>
    <script>
    __SHORTCUT_HUD_SCRIPT__
    </script>
    <script>
    __EDITOR_SCRIPT__
    </script>
</body>
</html>`;

var safeReplace = function(str, token, value) { return str.replace(token, function() { return value; }); };
var result = html;
result = safeReplace(result, '__HTML_MD_CONVERTER_SCRIPT__', htmlMdConverterScript);
result = safeReplace(result, '__LINK_PARSER_SCRIPT__', linkParserScript);
result = safeReplace(result, '__SIDEPANEL_BRIDGE__', sidePanelBridgeScript);
result = safeReplace(result, '__TEST_HOST_BRIDGE__', testHostBridgeScript);
result = safeReplace(result, '__EDITOR_UTILS_SCRIPT__', dragEnterAcceptScript + '\n' + menuPlacementScript + '\n' + batchPayloadScript + '\n' + editorUtilsScript);
result = safeReplace(result, '__COLOR_PALETTE_SCRIPT__', colorPaletteScript);
result = safeReplace(result, '__INLINE_COLOR_SCRIPT__', inlineColorScript);
result = safeReplace(result, '__INLINE_COLOR_PICKER_SCRIPT__', inlineColorPickerScript);
result = safeReplace(result, '__PDF_EXPORT_SCRIPT__', pdfExportScript);
result = safeReplace(result, '__SIDEPANEL_OVERFLOW_SCRIPT__', sidePanelOverflowScript);
result = safeReplace(result, '__SHORTCUT_LIST_SCRIPT__', shortcutListScript);
result = safeReplace(result, '__SHORTCUT_HUD_SCRIPT__', shortcutHudScript);
result = safeReplace(result, '__EDITOR_SCRIPT__', editorScript);
fs.writeFileSync(outputPath, result);
console.log('Generated:', outputPath);
