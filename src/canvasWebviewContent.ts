import * as vscode from 'vscode';
import * as fs from 'fs';
import * as path from 'path';
import { getNonce } from './webviewContent';

/**
 * キャンバス（.canvas）の VS Code 単体用 webview HTML（spec 20261201-1713-canvas D3）。
 *
 * out/webview・out/shared の canvas の JS / CSS を nonce 付きで inline する（outlinerWebviewContent.ts と同じ作り）。
 * 読み込む順: notes-color-palette.js → canvas-model.js → external-merge.js → canvas-merge.js → canvas-render.js → canvas.js →
 * canvas-host-bridge.js → init（external-merge.js・canvas-merge.js = 外の変更を混ぜる 3-way の正典 — spec 20261215-1541-mcp-canvas-write D4 / D5）。
 * 本番 inline はここと test/build-standalone-canvas.js の両方に要登録（片方だけだと実機で黙って動かない）。
 */

interface CanvasConfig {
    theme: string;
    /** i18n（canvas* のキー）。足りないキーは canvas.js の英語の既定の文言になる */
    webviewMessages?: Record<string, string>;
    /** item.src（相対パス）の基点 URL = .canvas のあるフォルダの webview URI */
    imageBaseUri: string;
    /** 空のファイル・id の無い中身の既定値（id = ファイル名 = In-App リンクの canvasId — D4） */
    newCanvasDefaults?: { id: string; title: string };
}

/** .canvas の中身を「空 / 正常 / 壊れている」に分ける（D6: 壊れていれば webview を起こさず上書きしない） */
export function classifyCanvasContent(content: string): { kind: 'empty' | 'ok' | 'broken'; error?: string } {
    if (!content || !content.trim()) { return { kind: 'empty' }; }
    try {
        JSON.parse(content);
        return { kind: 'ok' };
    } catch (e) {
        return { kind: 'broken', error: e instanceof Error ? e.message : String(e) };
    }
}

const esc = (v: string) => String(v)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

/**
 * 壊れた .canvas（JSON として読めない）を開いたときの表示（D6 / AC-10）。
 * script を一切含まない — FractalCanvas.init を呼ばないので saveCanvas も飛ばず、ファイルは書かれない。
 */
export function getBrokenCanvasHtml(fileName: string, detail: string, msg: Record<string, string> = {}): string {
    const title = msg.canvasCannotOpen || 'This canvas cannot be opened.';
    return `<!DOCTYPE html>
<html><head><meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline';">
<title>Broken canvas</title></head>
<body style="padding:24px;font-family:sans-serif;line-height:1.7;">
<h2 style="margin-top:0;">${esc(title)}</h2>
<p><code>${esc(fileName)}</code> is not valid JSON, so it was <b>not</b> loaded.</p>
<p>Editing is disabled to protect what is left: <b>this file has not been modified</b>.
Make a copy first, then open it with the plain text editor to inspect or repair it.</p>
<details><summary>Parse error</summary><pre style="white-space:pre-wrap;">${esc(detail)}</pre></details>
</body></html>`;
}

export function getCanvasWebviewContent(
    webview: vscode.Webview,
    content: string,
    config: CanvasConfig
): string {
    const nonce = getNonce();
    const read = (...p: string[]) => fs.readFileSync(path.join(__dirname, ...p), 'utf8');
    const readOpt = (...p: string[]) => {
        const f = path.join(__dirname, ...p);
        return fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : '';
    };

    const tokensCss = readOpt('webview', 'tokens.css');
    const frBaseCss = readOpt('webview', 'fr-base.css');
    const canvasCss = read('webview', 'canvas.css');

    const paletteScript = read('shared', 'notes-color-palette.js');
    const modelScript = read('shared', 'canvas-model.js');
    const externalMergeScript = read('shared', 'external-merge.js');
    const canvasMergeScript = read('shared', 'canvas-merge.js');
    const renderScript = read('webview', 'canvas-render.js');
    const canvasScript = read('webview', 'canvas.js');
    const bridgeScript = read('shared', 'canvas-host-bridge.js');

    // 中身は base64 で渡す（</script> などを含む文字列で HTML が壊れないように — outliner と同じ）
    const base64Content = Buffer.from(content || '', 'utf8').toString('base64');
    const messagesJson = JSON.stringify(config.webviewMessages || {}).replace(/</g, '\\u003c');
    const imageBaseJson = JSON.stringify(config.imageBaseUri || '').replace(/</g, '\\u003c');
    const defaultsJson = JSON.stringify(config.newCanvasDefaults || null).replace(/</g, '\\u003c');

    return `<!DOCTYPE html>
<html lang="en" data-theme="${esc(config.theme)}" data-fr-theme="${esc(config.theme)}">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${webview.cspSource} 'unsafe-inline'; script-src 'nonce-${nonce}'; img-src ${webview.cspSource} data: blob:; font-src ${webview.cspSource} data:; connect-src 'none'; form-action 'none';">
    <title>Fractal Canvas</title>
    <style>${tokensCss}</style>
    <style>${frBaseCss}</style>
    <style>${canvasCss}</style>
    <style>html, body { margin: 0; height: 100%; overflow: hidden; } #canvasHost { position: absolute; inset: 0; }</style>
</head>
<body>
    <div id="canvasHost"></div>
    <script nonce="${nonce}">${paletteScript}</script>
    <script nonce="${nonce}">${modelScript}</script>
    <script nonce="${nonce}">${externalMergeScript}</script>
    <script nonce="${nonce}">${canvasMergeScript}</script>
    <script nonce="${nonce}">${renderScript}</script>
    <script nonce="${nonce}">${canvasScript}</script>
    <script nonce="${nonce}">${bridgeScript}</script>
    <script nonce="${nonce}">
    (function () {
        var vscodeApi = acquireVsCodeApi();
        var state = vscodeApi.getState() || {};
        var bridge = window.__createCanvasHostBridge(function (m) { vscodeApi.postMessage(m); }, {
            // D1: 表示位置はファイルに入れず webview の状態に持つ（タブを閉じるまで / 再起動後の復元）
            saveView: function (view) {
                var s = vscodeApi.getState() || {};
                s.canvasView = view;
                vscodeApi.setState(s);
            }
        });
        window.hostBridge = bridge;
        var content = decodeURIComponent(escape(atob('${base64Content}')));
        FractalCanvas.init({
            container: document.getElementById('canvasHost'),
            host: bridge,
            content: content,
            messages: ${messagesJson},
            imageBaseUri: ${imageBaseJson},
            newCanvasDefaults: ${defaultsJson},
            initialView: state.canvasView && typeof state.canvasView.scale === 'number' ? state.canvasView : undefined
        });
    })();
    </script>
</body>
</html>`;
}
