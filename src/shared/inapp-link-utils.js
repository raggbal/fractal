// In-App link (fractal://) の生成・解析の共有純関数（FR-B11 / sprint 20260804-145603）
//
// 文法の単一真実（生成と parse を同一ファイルに置き 2 実装非対称を防ぐ）:
//   page link: fractal://note/{folder}/{outFileId}/page/{pageId}
//   md   link: fractal://note/{folder}/md/{mdFileId}          （FR-B11 追加）
//   file link: fractal://note/{folder}/file/{fileId}          （FR-FV-09 追加）
//   canvas link: fractal://note/{folder}/canvas/{canvasId}    （canvas D4 追加）
//   node link: fractal://note/{folder}/{outFileId}/{nodeId}
//   out  link: fractal://note/{folder}/{outFileId}            （FR-B11 追加・2 セグメント）
//
// parse は最長一致順 page → md → file → canvas → node → out。md/file/canvas link は node link と同じ
// 3 セグメント形（outFileId 位置がリテラル 'md'/'file'）なので、md/file を node より先に
// 判定する（この順を崩すと md/file link が outFileId='md'/'file' の node link に誤解釈される）。
// outFileId は生成 id なので 'md'/'file' と衝突する現実的リンクは存在しない
// （FR-B11 で許容済み・FR-FV-09 も同前提 — design §11 / ADRL-0068）。
//
// encode 規則: セグメントごとの encodeURIComponent（outliner.js:7054/:7427 の既存生成と同一）。

function buildNodeLink(folderName, outFileId, nodeId) {
    return 'fractal://note/' +
        encodeURIComponent(folderName) + '/' +
        encodeURIComponent(outFileId) + '/' +
        encodeURIComponent(nodeId);
}

function buildPageLink(folderName, outFileId, pageId) {
    return 'fractal://note/' +
        encodeURIComponent(folderName) + '/' +
        encodeURIComponent(outFileId) + '/page/' +
        encodeURIComponent(pageId);
}

function buildOutLink(folderName, outFileId) {
    return 'fractal://note/' +
        encodeURIComponent(folderName) + '/' +
        encodeURIComponent(outFileId);
}

function buildMdLink(folderName, mdFileId) {
    return 'fractal://note/' +
        encodeURIComponent(folderName) + '/md/' +
        encodeURIComponent(mdFileId);
}

function buildFileLink(folderName, fileId) {
    return 'fractal://note/' +
        encodeURIComponent(folderName) + '/file/' +
        encodeURIComponent(fileId);
}

function buildCanvasLink(folderName, canvasId) {
    return 'fractal://note/' +
        encodeURIComponent(folderName) + '/canvas/' +
        encodeURIComponent(canvasId);
}

function parseFractalLink(url) {
    // Page link: fractal://note/{folder}/{outFileId}/page/{pageId}
    var pageMatch = url.match(/^fractal:\/\/note\/([^/]+)\/([^/]+)\/page\/([^/?]+)$/);
    if (pageMatch) {
        return {
            noteFolderName: decodeURIComponent(pageMatch[1]),
            outFileId: decodeURIComponent(pageMatch[2]),
            pageId: decodeURIComponent(pageMatch[3]),
        };
    }
    // Md link: fractal://note/{folder}/md/{mdFileId}（node link より先に判定）
    var mdMatch = url.match(/^fractal:\/\/note\/([^/]+)\/md\/([^/?]+)$/);
    if (mdMatch) {
        return {
            noteFolderName: decodeURIComponent(mdMatch[1]),
            mdFileId: decodeURIComponent(mdMatch[2]),
        };
    }
    // File link: fractal://note/{folder}/file/{fileId}（FR-FV-09 — node link より先に判定。
    // md 分岐と同前提: outFileId は生成 id なので 'file' と衝突する現実的リンクは存在しない）
    var fileMatch = url.match(/^fractal:\/\/note\/([^/]+)\/file\/([^/?]+)$/);
    if (fileMatch) {
        return {
            noteFolderName: decodeURIComponent(fileMatch[1]),
            fileId: decodeURIComponent(fileMatch[2]),
        };
    }
    // Canvas link: fractal://note/{folder}/canvas/{canvasId}（canvas D4 — node link より先に判定。
    // md / file 分岐と同前提: outFileId は生成 id なので 'canvas' と衝突しない）
    var canvasMatch = url.match(/^fractal:\/\/note\/([^/]+)\/canvas\/([^/?]+)$/);
    if (canvasMatch) {
        return {
            noteFolderName: decodeURIComponent(canvasMatch[1]),
            canvasId: decodeURIComponent(canvasMatch[2]),
        };
    }
    // Node link: fractal://note/{folder}/{outFileId}/{nodeId}
    var nodeMatch = url.match(/^fractal:\/\/note\/([^/]+)\/([^/]+)\/([^/?]+)$/);
    if (nodeMatch) {
        return {
            noteFolderName: decodeURIComponent(nodeMatch[1]),
            outFileId: decodeURIComponent(nodeMatch[2]),
            nodeId: decodeURIComponent(nodeMatch[3]),
        };
    }
    // Out link: fractal://note/{folder}/{outFileId}（2 セグメント・jump なし）
    var outMatch = url.match(/^fractal:\/\/note\/([^/]+)\/([^/?]+)$/);
    if (outMatch) {
        return {
            noteFolderName: decodeURIComponent(outMatch[1]),
            outFileId: decodeURIComponent(outMatch[2]),
        };
    }
    return null;
}

/**
 * Copy In-App Link が clipboard に書く md のリンク `[title](url)`（title の [] は md のリンクを壊すので除く。空なら Untitled）。
 * spec 20261216-0102-mcp-remaining-parity D1: ツリー（notes-file-panel）・outliner のノード / ページ / .out・md の editor の Copy In-App Link と、
 * MCP の fractal_attach inapp-link が同じ関数で組む（前は画面の 5 か所が同じ式を書いていた）
 */
function buildInAppLinkMarkdown(title, url) {
    return '[' + String(title || 'Untitled').replace(/[\[\]]/g, '') + '](' + url + ')';
}

/**
 * ノードの In-App リンクに出す文字（outliner のノードの Copy In-App Link と同じ）: 書式の印を外した本文（OutlinerCell.stripInlineMarkers）から
 * `#tag`・`@tag` を除く。空なら Untitled
 */
function nodeLinkDisplayText(plainText) {
    var t = String(plainText || '') || 'Untitled';
    return t.replace(/\s*[#@]\S+/g, '').trim() || 'Untitled';
}

var _api = {
    buildNodeLink: buildNodeLink,
    buildPageLink: buildPageLink,
    buildOutLink: buildOutLink,
    buildMdLink: buildMdLink,
    buildFileLink: buildFileLink,
    buildCanvasLink: buildCanvasLink,
    parseFractalLink: parseFractalLink,
    buildInAppLinkMarkdown: buildInAppLinkMarkdown,
    nodeLinkDisplayText: nodeLinkDisplayText,
};

// CommonJS + global 両対応（webview では window.InAppLinkUtils として使用）
if (typeof module !== 'undefined' && module.exports) {
    module.exports = _api;
}
if (typeof window !== 'undefined') {
    window.InAppLinkUtils = _api;
}
