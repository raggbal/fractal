/**
 * fileViewerContent.ts — file viewer webview の HTML 生成
 *
 * sprint 20260815-075428-file-viewer-3panes / design §1。
 * CSP は design 確定形: form-action 'none'（ARCH-1）+ worker-src cspSource blob:（ARCH-2）。
 * md 系モジュール（editor.js 等）は一切読み込まない（NFR-FV-02）。
 */
import * as vscode from 'vscode';
import { ViewerKind } from './shared/viewer-target';
import { getNonce } from './webviewContent';
import { migrateLegacyTheme } from './shared/settings-provider';
import { isHtmlFileName, htmlEmbedAllowList } from './shared/html-asset-transfer';

/**
 * spec 20261119-1746 SEC-1: viewer が HTML に埋め込んでよいファイルの webview の URL（3 面の host が同じものを渡す）。
 * 中身は host が実体（realpath）で範囲の中と確かめた htmlEmbedAllowList。HTML の fileUri と同じ asWebviewUri で URL にする
 * （viewer は参照の URL と一覧の URL の復号した path を完全一致で比べる — OS ごとの path の形を viewer に持ち込まない）。
 * HTML でない・読めないときは空（viewer は何も埋め込まない）
 */
export function htmlEmbedAllowUris(webview: { asWebviewUri(uri: vscode.Uri): vscode.Uri }, htmlAbs: string): string[] {
    if (!isHtmlFileName(htmlAbs)) { return []; }
    return htmlEmbedAllowList(htmlAbs).map((p) => webview.asWebviewUri(vscode.Uri.file(p)).toString());
}

export function getFileViewerHtml(
    webview: vscode.Webview,
    extensionUri: vscode.Uri,
    fileUri: vscode.Uri,
    kind: ViewerKind,
    opts?: { embedAllow?: string[] }
): string {
    const pdfjsDir = vscode.Uri.joinPath(extensionUri, 'media', 'pdfjs-viewer');
    const asUri = (u: vscode.Uri): string => webview.asWebviewUri(u).toString();
    const viewerJs = asUri(vscode.Uri.joinPath(extensionUri, 'out', 'webview', 'file-viewer.js'));
    const viewerCss = asUri(vscode.Uri.joinPath(pdfjsDir, 'pdf_viewer.css'));
    // modern-2026（docs/design/modern-2026.md §7.14）: standalone の viewer のタブも Fractal の token（tokens.css）と
    // テーマ（data-fr-theme）で描く。読まないと VS Code のテーマの色で描かれ、note 面の viewer と見た目が分かれる
    const tokensCss = asUri(vscode.Uri.joinPath(extensionUri, 'out', 'webview', 'tokens.css'));
    const frTheme = migrateLegacyTheme(vscode.workspace.getConfiguration('fractal').get<string>('theme', 'auto'));
    // SEC-1（reviewer iter1）: inline script（__viewerConfig 注入）には nonce が必須 —
    // script-src に nonce/'unsafe-inline' が無いと本番 CSP でブロックされ standalone 面が空白になる
    // （既存 3 provider = webviewContent.ts:152 等と同じ nonce パターン）
    const nonce = getNonce();
    const csp = [
        `default-src 'none'`,
        // sprint 20260823-165314 / FR-FV-18: blob:（zip 内画像・image viewer の objectURL）を追加
        `img-src ${webview.cspSource} data: blob:`,
        `style-src ${webview.cspSource} 'unsafe-inline'`,
        `script-src 'nonce-${nonce}' ${webview.cspSource}`,
        `frame-src ${webview.cspSource} blob:`,
        `worker-src ${webview.cspSource} blob:`,
        `connect-src ${webview.cspSource}`,
        // FR-FV-18: docx 埋め込みフォント等（blob/data URL 化した @font-face）用に新設
        `font-src ${webview.cspSource} blob: data:`,
        `form-action 'none'`,
    ].join('; ');
    const modulesDir = vscode.Uri.joinPath(extensionUri, 'out', 'webview');
    const config = {
        pdfjsLibUri: asUri(vscode.Uri.joinPath(pdfjsDir, 'pdfjs-lib.mjs')),
        workerUri: asUri(vscode.Uri.joinPath(pdfjsDir, 'pdf.worker.min.mjs')),
        cMapUrl: `${asUri(pdfjsDir)}/cmaps/`,
        standardFontDataUrl: `${asUri(pdfjsDir)}/standard_fonts/`,
        // sprint 20260823-165314 / FR-FV-17（ADRL-0092）: kind 別 ESM モジュール（lazy import）
        viewerModuleUris: {
            text: asUri(vscode.Uri.joinPath(modulesDir, 'viewer-text.mjs')),
            image: asUri(vscode.Uri.joinPath(modulesDir, 'viewer-image.mjs')),
            docx: asUri(vscode.Uri.joinPath(modulesDir, 'viewer-docx.mjs')),
            xlsx: asUri(vscode.Uri.joinPath(modulesDir, 'viewer-xlsx.mjs')),
            pptx: asUri(vscode.Uri.joinPath(modulesDir, 'viewer-pptx.mjs')),
            drawio: asUri(vscode.Uri.joinPath(modulesDir, 'viewer-drawio.mjs')),
            // spec 20261119-1746 D6: html の隣の画像・CSS・フォント・script の埋め込み（openHtml が読む）
            html: asUri(vscode.Uri.joinPath(modulesDir, 'viewer-html.mjs')),
        },
        // sprint 20261009-130815 / ADRL-0135: drawio の描画ライブラリ（viewer-drawio が fetch して隔離 iframe に埋め込む）
        drawioAssetUris: {
            viewerStatic: asUri(vscode.Uri.joinPath(extensionUri, 'media', 'drawio-viewer', 'viewer-static.min.js')),
            stencils: asUri(vscode.Uri.joinPath(extensionUri, 'media', 'drawio-viewer', 'stencils.min.js')),
        },
        kind,
        fileUri: asUri(fileUri),
        // spec 20261119-1746 SEC-1: html の埋め込みの一覧（htmlEmbedAllowUris。無い = 埋め込まない）
        ...(opts && Array.isArray(opts.embedAllow) ? { embedAllow: opts.embedAllow } : {}),
        // 2026-10-27: html viewer の script 既定（設定 fractal.viewerHtmlAllowScripts・既定 ON）
        htmlScriptsDefault: vscode.workspace.getConfiguration('fractal').get<boolean>('viewerHtmlAllowScripts', true),
        // ADRL-0067: html 面の copy ヘルパー注入とオプトイン rewrite が使う nonce。
        // blob iframe は生成時の policy container（= この CSP）を継承するため、
        // この nonce を持つ script だけが blob 内で実行できる（防御の実体）。
        nonce,
    };
    return `<!DOCTYPE html>
<html data-fr-theme="${frTheme}">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${csp}">
<link rel="stylesheet" href="${tokensCss}">
<link rel="stylesheet" href="${viewerCss}">
<style>
html, body { margin: 0; height: 100%; }
body { background: var(--fr-color-bg-app, #fff); color: var(--fr-color-text-primary, #18181B); font-family: var(--fr-font-sans, sans-serif); }
#viewer-root { height: 100%; display: flex; flex-direction: column; }
.viewer-body { flex: 1 1 auto; position: relative; overflow: auto; }
.viewer-error { padding: 16px; color: var(--fr-color-danger, #b00); }
</style>
</head>
<body>
<div id="viewer-root"></div>
<script nonce="${nonce}">
// sprint 20260815 TASK-13（ADRL-0067 決定4② / 不変条件7）: viewer iframe（opaque origin）発の
// postMessage 偽装を capture-phase で一括遮断（bootstrap 最初期 = 他の全 listener 登録より前）。
window.addEventListener('message', function (e) {
    if (e.origin === 'null') { e.stopImmediatePropagation(); }
}, true);
// fractal.theme を開いたまま変えたら、拡張機能（fileViewerProvider.ts）から来る値で data-fr-theme だけを差し替える
// （HTML を作り直さないので拡大率・位置はそのまま）。値は 3 つのどれかだけを受ける
window.addEventListener('message', function (e) {
    var m = e.data;
    if (m && m.type === 'fractalTheme' && (m.theme === 'light' || m.theme === 'dark' || m.theme === 'auto')) {
        document.documentElement.setAttribute('data-fr-theme', m.theme);
    }
});
window.__viewerConfig = ${JSON.stringify(config)};</script>
<script type="module" nonce="${nonce}" src="${viewerJs}"></script>
</body>
</html>`;
}
