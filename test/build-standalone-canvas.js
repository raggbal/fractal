/**
 * Canvas スタンドアロンテスト用 HTML を生成するビルドスクリプト（spec 20261201-1713-canvas）
 *
 * 使用方法:
 *   node test/build-standalone-canvas.js
 *
 * canvas-model.js（正典）+ external-merge.js・canvas-merge.js（3-way の正典 — spec 20261215-1541-mcp-canvas-write）+ canvas-render.js +
 * canvas.js + canvas.css を読み込んで
 * test/html/standalone-canvas.html に出力する。
 *
 * テスト API（window.__testApi）:
 *   ready                       初期化済み
 *   initCanvas(data, opts?)     data = 文字列（ファイルの中身）かオブジェクト。opts.messages / opts.imageBaseUri / opts.newCanvasDefaults
 *                               （messages の既定は本物の ja の webviewMessages — src/i18n/locales/ja.ts）
 *   getSaved()                  最後に saveCanvas で送られた JSON（parse 済み）/ 無ければ null
 *   getSavedText()              同じく文字列
 *   saves                       saveCanvas の全履歴（文字列）
 *   messages                    host へ送られたメッセージ（{ type, ... }）
 *   setLinkStubs(map)           url → { title, excerpt, kind } | { missing:true }（未登録は missing）
 *   setPathStubs(map)           path → fractal://（未登録は null）| { imageSrc } | { imageError }（画像のファイルのパス — D8）
 *                               | { fileSrc, fileName, fileSize } | { fileError }（画像でないファイルのパス — round2 D1）
 *   setFileStubs(map)           ファイルのカード（round2）: src → { missing, size? }（resolveCanvasFiles の返事。未登録は missing:false）。
 *                               map.__save = { error } なら画像でないファイルの保存（saveCanvasImage の asFile）は失敗を返す
 *   setLinkCandidates(list, opts?) 「リンクを置く」のポップアップの候補（round2 D5 — requestCanvasLinkCandidates の返事
 *                               canvasLinkCandidates { requestId, candidates: list }）。opts.hold = true なら返事を返さない
 *                               （test が __testApi.replyLinkCandidates() で返す — 読み込み中の表示・遅れて届いた返事）
 *   sendHostMessage(msg)        host → webview のメッセージを送る
 *   setIconStubs(data, opts?)   パレットの「アイコン」の一覧（spec 20261207-1143 — requestCanvasIcons の返事 canvasIcons の { libraries, icons }）。
 *                               opts.hold = true なら返事を返さない（replyIcons() で返す — 読み込み中の表示）。icons[].thumb = 見本の画像の
 *                               data URL（requestCanvasIconThumbs の返事 canvasIconThumbs — setHoldThumbs(true) / releaseThumbs() で止める・返す）
 *   setThumbBudget(n)           見本の画像の 1 回の返事で返す数（超えた分は deferred — host の返事の大きさの上限の代わり。null = 上限なし）
 *   setIconPlaceStubs(map, opts?) 置く頼み（placeCanvasIcon）の返事: path → { src, label, icon } | { error }。無い path は一覧から
 *                               images/<ファイル名>（host の代わり: 同じアイコン — 同じ集・同じ path — は前に返した名前を使い回し（D8）、
 *                               ほかのアイコンが使った名前なら -1, -2 … の空いた名前）。opts.hold = releaseIconPlace() まで返さない
 *   setExportImageStubs(map, opts?) 書き出しに埋め込む画像（spec 20261208-1211-canvas-selection-image — requestCanvasExportImages の返事）:
 *                               src → data URL | { error }（無い src は missing）。opts.hold = releaseExportImages() まで返さない
 *   setExportReply(r)           コピー / 保存（exportCanvasImage）の返事 canvasImageExported に重ねる値（関数なら payload から。既定 { ok: true }）
 */

const fs = require('fs');
const path = require('path');

const read = (p) => fs.readFileSync(path.join(__dirname, p), 'utf-8');
const outputPath = path.join(__dirname, 'html/standalone-canvas.html');

const tokensCss = read('../src/webview/tokens.css');
const frBaseCss = read('../src/webview/fr-base.css');
const canvasCss = read('../src/webview/canvas.css');
const paletteScript = read('../src/shared/notes-color-palette.js');
const modelScript = read('../src/shared/canvas-model.js');
// spec 20261215-1541-mcp-canvas-write D4 / D5: キャンバスの 3-way の正典（window.CanvasMerge — 外の変更の取り込み・undo / redo）と、
// それが使う比べ方・並びの 3-way（window.ExternalMerge）。本番 src/canvasWebviewContent.ts と同じ順
const externalMergeScript = read('../src/shared/external-merge.js');
const canvasMergeScript = read('../src/shared/canvas-merge.js');
const renderScript = read('../src/webview/canvas-render.js');
const canvasScript = read('../src/webview/canvas.js');

// i18n: 本番は host が locale の webviewMessages（src/i18n/locales/*.ts）を渡す。テストも本物の ja の表を渡す
//（手書きの表だと、本番の表にキーが無くても通ってしまう）。TS のまま読む（out/ の build を待たない）
function loadLocaleWebviewMessages(locale) {
    const ts = require('typescript');
    const vm = require('vm');
    const src = read(`../src/i18n/locales/${locale}.ts`);
    const js = ts.transpileModule(src, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText;
    const mod = { exports: {} };
    vm.runInNewContext(js, { module: mod, exports: mod.exports, require: () => ({}) });
    return mod.exports.webviewMessages || {};
}
const jaMessages = loadLocaleWebviewMessages('ja');

// --- テスト用 HostBridge（canvas 専用・明示メソッド集合 — Proxy は使わない） ---
const testCanvasHostBridge = `
(function() {
    var api = window.__testApi = {
        ready: false,
        messages: [],
        saves: [],
        linkStubs: {},
        pathStubs: {},
        imageSeq: 0
    };
    function post(m) { api.messages.push(m); }
    function deliver(m) {
        setTimeout(function() { if (window.__hostMessageHandler) { window.__hostMessageHandler(m); } }, 0);
    }
    window.hostBridge = {
        saveCanvas: function(json, baseHash) {
            api.saves.push(json);
            post({ type: 'saveCanvas', content: json, baseHash: baseHash });
        },
        resolveCanvasLinks: function(urls) {
            post({ type: 'resolveCanvasLinks', urls: urls.slice() });
            deliver({ type: 'canvasLinksResolved', results: urls.map(function(u) {
                var s = api.linkStubs[u];
                if (!s || s.missing) { return { url: u, title: '', excerpt: '', kind: (s && s.kind) || '', missing: true }; }
                return { url: u, title: s.title || '', excerpt: s.excerpt || '', kind: s.kind || '', missing: false };
            }) });
        },
        openLink: function(href) { post({ type: 'openLink', href: href }); },
        openLinkInNewTab: function(href) { post({ type: 'openCanvasLinkInNewTab', href: href }); },
        saveCanvasImage: function(requestId, dataUrl, fileName, opts) {
            if (opts && opts.asFile) {
                // round2 D1: 画像でないファイル — host は files/ へ写して { src, name, size } を返す（大きさは data URL の中身から）
                post({ type: 'saveCanvasImage', requestId: requestId, dataUrl: dataUrl, fileName: fileName, asFile: true });
                var fail = api.fileStubs && api.fileStubs.__save;
                if (fail && fail.error) { deliver({ type: 'canvasImageSaved', requestId: requestId, asFile: true, error: fail.error }); return; }
                var b64 = String(dataUrl || '').replace(/^[^,]*,/, '');
                var size = Math.max(0, Math.floor(b64.length * 3 / 4) - (/==$/.test(b64) ? 2 : (/=$/.test(b64) ? 1 : 0)));
                deliver({ type: 'canvasImageSaved', requestId: requestId, asFile: true, src: 'files/' + fileName, name: fileName, size: size });
                return;
            }
            post({ type: 'saveCanvasImage', requestId: requestId, dataUrl: dataUrl, fileName: fileName });
            api.imageSeq++;
            deliver({ type: 'canvasImageSaved', requestId: requestId, src: 'images/pasted-' + api.imageSeq + '.png' });
        },
        // round2 D3: ファイルのカードを開く（host が files/ の中か確かめる — ここは記録だけ）
        openCanvasFile: function(src) { post({ type: 'openCanvasFile', src: src }); },
        // spec 20261211-0047-canvas-sidepanel-open D1: 新しいタブ（本番 canvas-host-bridge.js と同じ — VS Code 単体にサイドパネルの口は無い）
        openCanvasFileInNewTab: function(src) { post({ type: 'openCanvasFileInNewTab', src: src }); },
        resolveCanvasFiles: function(srcs) {
            post({ type: 'resolveCanvasFiles', srcs: srcs.slice() });
            deliver({ type: 'canvasFilesResolved', results: srcs.map(function(s) {
                var st = api.fileStubs && api.fileStubs[s];
                return st ? Object.assign({ src: s }, st) : { src: s, missing: false };
            }) });
        },
        resolveCanvasPastePaths: function(requestId, paths) {
            post({ type: 'resolveCanvasPastePaths', requestId: requestId, paths: paths.slice() });
            deliver({ type: 'canvasPastePathsResolved', requestId: requestId, results: paths.map(function(p) {
                var s = api.pathStubs[p];
                // 文字 = In-App リンク / { imageSrc } / { imageError } = 画像のファイル（host が images/ へ写した結果）
                if (s && typeof s === 'object') { return Object.assign({ path: p, link: null }, s); }
                return { path: p, link: s || null };
            }) });
        },
        // round2 D5: 「リンクを置く」のポップアップの候補（host の listCanvasLinkCandidates の代わり — setLinkCandidates の一覧を返す）
        requestCanvasLinkCandidates: function(requestId) {
            post({ type: 'requestCanvasLinkCandidates', requestId: requestId });
            api.pendingCandidateRequests = (api.pendingCandidateRequests || []).concat([requestId]);
            if (!api.holdCandidates) { api.replyLinkCandidates(); }
        },
        setCanvasViewState: function(view) { post({ type: 'setCanvasViewState', view: view }); },
        // spec 20261207-1143-canvas-icon-libraries: パレットの「アイコン」（host の listCanvasIconLibraries / placeCanvasIcon の代わり —
        // setIconStubs の一覧を返し、置く頼みは host と同じく images/ の名前（同じアイコンは前の名前を使い回す — D8。ほかのアイコンと
        // 同じ名前は -1, -2 …）か setIconPlaceStubs の返事）
        requestCanvasIcons: function(requestId) {
            post({ type: 'requestCanvasIcons', requestId: requestId });
            api.pendingIconRequests = (api.pendingIconRequests || []).concat([requestId]);
            if (!api.holdIcons) { api.replyIcons(); }
        },
        // 見本の画像: 一覧の stub の thumb（data URL）を返す（無ければ url ''）。holdThumbs = releaseThumbs() まで返さない
        requestCanvasIconThumbs: function(requestId, items) {
            post({ type: 'requestCanvasIconThumbs', requestId: requestId, items: (items || []).slice() });
            var data = api.iconStubs || { libraries: [], icons: [] };
            var thumbs = (items || []).map(function(it) {
                var url = '';
                (data.icons || []).forEach(function(ic) {
                    var l = (data.libraries || [])[ic.lib];
                    if (!url && l && l.key === it.library && ic.path === it.path) { url = ic.thumb || ''; }
                });
                return { library: it.library, path: it.path, url: url };
            });
            // host の 1 回の返事の大きさの上限（ICON_THUMBS_MAX_TOTAL）の代わり: thumbBudget 件を超えた分は読まずに deferred
            if (typeof api.thumbBudget === 'number') {
                thumbs.forEach(function(th, i) { if (i >= api.thumbBudget) { th.url = ''; th.deferred = true; } });
            }
            var reply = { type: 'canvasIconThumbs', requestId: requestId, thumbs: thumbs };
            if (api.holdThumbs) { api.pendingThumbs = (api.pendingThumbs || []).concat([reply]); return; }
            deliver(reply);
        },
        placeCanvasIcon: function(requestId, library, iconPath) {
            post({ type: 'placeCanvasIcon', requestId: requestId, library: library, path: iconPath });
            var r = api.iconPlaceStubs && api.iconPlaceStubs[iconPath];
            if (!r) {
                var data = api.iconStubs || { libraries: [], icons: [] };
                var lib = null, icon = null;
                (data.icons || []).forEach(function(ic) {
                    var l = (data.libraries || [])[ic.lib];
                    if (!icon && l && l.key === library && ic.path === iconPath) { icon = ic; lib = l; }
                });
                if (!icon) { r = { error: 'not-found' }; }
                else {
                    var base = iconPath.split('/').pop(), dot = base.lastIndexOf('.');
                    var stem = dot > 0 ? base.slice(0, dot) : base, ext = dot > 0 ? base.slice(dot) : '';
                    // 名前 → その名前で写したアイコン（集の key と path — stub のアイコンは path ごとに中身が決まっている）
                    var used = api.iconSrcsUsed = api.iconSrcsUsed || {};
                    var who = JSON.stringify([library, iconPath]);
                    var name = base, i = 0;
                    while (used[name] && used[name] !== who) { i++; name = stem + '-' + i + ext; }
                    used[name] = who;
                    r = { src: 'images/' + name, label: icon.name, icon: { library: lib.name, path: iconPath } };
                }
            }
            var reply = Object.assign({ type: 'canvasIconPlaced', requestId: requestId }, r);
            if (api.holdIconPlace) { api.pendingIconPlace = (api.pendingIconPlace || []).concat([reply]); return; }
            deliver(reply);
        },
        // spec 20261216-0347-icon-library-manager D6: 「アイコン集を足す…」「管理…」（本番 canvas-host-bridge.js と同じ — host がアイコン集の画面を開く）
        openCanvasIconManager: function() { post({ type: 'openCanvasIconManager' }); },
        // spec 20261208-1211-canvas-selection-image: 書き出しに埋め込む画像（setExportImageStubs の src → data URL | { error }。無い src は
        // missing。opts.hold = releaseExportImages() まで返さない）・選んだものの画像のコピー / 保存（setExportReply の結果 — 既定は ok）
        requestCanvasExportImages: function(requestId, srcs) {
            post({ type: 'requestCanvasExportImages', requestId: requestId, srcs: (srcs || []).slice() });
            var stubs = api.exportImageStubs || {};
            var reply = { type: 'canvasExportImages', requestId: requestId, images: (srcs || []).map(function(s) {
                var v = stubs[s];
                return typeof v === 'string' ? { src: s, dataUrl: v } : { src: s, error: (v && v.error) || 'missing' };
            }) };
            if (api.holdExportImages) { api.pendingExportImages = (api.pendingExportImages || []).concat([reply]); return; }
            deliver(reply);
        },
        exportCanvasImage: function(requestId, payload) {
            var p = payload || {};
            post({ type: 'exportCanvasImage', requestId: requestId, mode: p.mode, png: p.png, svg: p.svg, name: p.name });
            var r = typeof api.exportReply === 'function' ? api.exportReply(p) : (api.exportReply || {});
            deliver(Object.assign({ type: 'canvasImageExported', requestId: requestId, mode: p.mode, ok: true }, p.mode === 'save' ? { fileName: 'canvas.png' } : {}, r));
        },
        onMessage: function(handler) { window.__hostMessageHandler = handler; }
    };
    api.setExportImageStubs = function(map, opts) { api.exportImageStubs = map || {}; api.holdExportImages = !!(opts && opts.hold); };
    api.releaseExportImages = function() { var list = api.pendingExportImages || []; api.pendingExportImages = []; list.forEach(deliver); };
    api.setExportReply = function(r) { api.exportReply = r || null; };
    api.iconStubs = { libraries: [], icons: [] };
    /** アイコン集の一覧（canvasIcons の libraries / icons）。opts.hold = 返事を返さない（test が replyIcons() で返す — 読み込み中） */
    api.setIconStubs = function(data, opts) { api.iconStubs = data || { libraries: [], icons: [] }; api.holdIcons = !!(opts && opts.hold); };
    /** 見本の画像の返事を止める / 返す（読み込みの途中の見本） */
    api.setHoldThumbs = function(hold) { api.holdThumbs = !!hold; };
    /** 見本の画像の 1 回の返事で返す数（それを超えた分は deferred — host の返事の大きさの上限の代わり。null = 上限なし） */
    api.setThumbBudget = function(n) { api.thumbBudget = typeof n === 'number' ? n : null; };
    api.releaseThumbs = function() { var list = api.pendingThumbs || []; api.pendingThumbs = []; list.forEach(deliver); };
    api.replyIcons = function() {
        var ids = api.pendingIconRequests || [];
        api.pendingIconRequests = [];
        ids.forEach(function(id) {
            var d = api.iconStubs || {};
            deliver({ type: 'canvasIcons', requestId: id, libraries: (d.libraries || []).slice(), icons: (d.icons || []).slice(), omittedLibraries: d.omittedLibraries || 0 });
        });
    };
    /** 置く頼みの返事（path → { src, label, icon } | { error }）。opts.hold = 返事を止める（releaseIconPlace() で返す） */
    api.setIconPlaceStubs = function(map, opts) { api.iconPlaceStubs = map || {}; api.holdIconPlace = !!(opts && opts.hold); };
    api.releaseIconPlace = function() { var list = api.pendingIconPlace || []; api.pendingIconPlace = []; list.forEach(deliver); };
    api.setLinkStubs = function(map) { api.linkStubs = map || {}; };
    api.setPathStubs = function(map) { api.pathStubs = map || {}; };
    api.setFileStubs = function(map) { api.fileStubs = map || {}; };
    api.setLinkCandidates = function(list, opts) { api.linkCandidates = list || []; api.holdCandidates = !!(opts && opts.hold); };
    api.replyLinkCandidates = function() {
        var ids = api.pendingCandidateRequests || [];
        api.pendingCandidateRequests = [];
        ids.forEach(function(id) { deliver({ type: 'canvasLinkCandidates', requestId: id, candidates: (api.linkCandidates || []).slice() }); });
    };
    api.sendHostMessage = function(m) { if (window.__hostMessageHandler) { window.__hostMessageHandler(m); } };
    api.getSavedText = function() { return api.saves.length ? api.saves[api.saves.length - 1] : null; };
    api.getSaved = function() { var t = api.getSavedText(); return t ? JSON.parse(t) : null; };
})();
`;

const html = `<!DOCTYPE html>
<html lang="ja" data-theme="github" data-fr-theme="auto">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>Standalone Canvas Test</title>
    <style>__TOKENS_CSS__</style>
    <style>__FR_BASE_CSS__</style>
    <style>__CANVAS_CSS__</style>
    <style>html, body { margin: 0; height: 100%; overflow: hidden; } #canvasHost { position: absolute; inset: 0; }</style>
</head>
<body>
    <div id="canvasHost"></div>
    <script>__TEST_HOST_BRIDGE__</script>
    <script>__PALETTE_SCRIPT__</script>
    <script>__MODEL_SCRIPT__</script>
    <script>__EXTERNAL_MERGE_SCRIPT__</script>
    <script>__CANVAS_MERGE_SCRIPT__</script>
    <script>__RENDER_SCRIPT__</script>
    <script>__CANVAS_SCRIPT__</script>
    <script>
    window.__testApi.initCanvas = function(data, opts) {
        opts = opts || {};
        window.__testApi.ready = false;
        FractalCanvas.destroy();
        window.__testApi.messages = [];
        window.__testApi.saves = [];
        FractalCanvas.init({
            container: document.getElementById('canvasHost'),
            host: window.hostBridge,
            content: data === undefined ? '' : data,
            messages: opts.messages || __JA_MESSAGES__,
            imageBaseUri: opts.imageBaseUri || 'https://canvas.test/base',
            initialView: opts.initialView || { x: 0, y: 0, scale: 1 },
            newCanvasDefaults: opts.newCanvasDefaults || null
        });
        window.__testApi.ready = true;
    };
    window.__testApi.getDoc = function() { return FractalCanvas.getDoc(); };
    window.__testApi.getView = function() { return FractalCanvas.getView(); };
    window.__testApi.flushSave = function() { FractalCanvas.flushSave(); };
    window.__testApi.initCanvas('');
    </script>
</body>
</html>`;

// $ を含む JS が置換パターンとして解釈されないよう関数で置換する
const safeReplace = (str, token, value) => str.replace(token, () => value);
let result = html;
result = safeReplace(result, '__TOKENS_CSS__', tokensCss);
result = safeReplace(result, '__FR_BASE_CSS__', frBaseCss);
result = safeReplace(result, '__CANVAS_CSS__', canvasCss);
result = safeReplace(result, '__TEST_HOST_BRIDGE__', testCanvasHostBridge);
result = safeReplace(result, '__PALETTE_SCRIPT__', paletteScript);
result = safeReplace(result, '__MODEL_SCRIPT__', modelScript);
result = safeReplace(result, '__EXTERNAL_MERGE_SCRIPT__', externalMergeScript);
result = safeReplace(result, '__CANVAS_MERGE_SCRIPT__', canvasMergeScript);
result = safeReplace(result, '__RENDER_SCRIPT__', renderScript);
result = safeReplace(result, '__CANVAS_SCRIPT__', canvasScript);
result = safeReplace(result, '__JA_MESSAGES__', JSON.stringify(jaMessages).replace(/</g, '\\u003c'));
fs.mkdirSync(path.dirname(outputPath), { recursive: true });
fs.writeFileSync(outputPath, result);

console.log('Generated:', outputPath);
