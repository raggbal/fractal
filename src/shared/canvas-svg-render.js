// canvas-svg-render — キャンバスの中身から AI 用の絵の SVG の文字を作る（spec 20261215-2337-canvas-diagram D2 / D7 — DOM に頼らない）
//
// plugin（MCP）が resvg で PNG にして AI に見せる絵の元（agent-capability/server-src/src/canvas-png.ts）。画面の書き出し（webview の canvas-render.js
// の exportSvg — 画面の要素から写す）・md の中の止まった絵（renderStaticSvg — 文字は foreignObject）とは別のもの（置き換えない — spec
// 20261208-1211-canvas-selection-image D5）。resvg は foreignObject・CSS を描かないので、文字は折り返しを見積もって行ごとの <text> にする。
//
// 画面と同じにするもの（正典 canvas-model.js — 写さない: L-20261027-mcp-mirror-drift）:
//   - 重なり（paintOrderedItems — レイヤーの順 → 同じレイヤーの中はフレームが下。線はそのレイヤーの item の後）・非表示のレイヤーは描かない
//   - 図形の形と文字の入れ物（shapeGeometry）・クラスの区画（classSections）・生存線の名前の箱（LIFELINE_HEAD）・アイコンの名前の帯（iconLabelBand）
//   - 線の形（edgeGeometries — 両端・線に付く端・曲がり点・手動の形・束のずらし）・path（edgePathD）・矢じり（edgeEnds / headMarker）・種類と太さ
//     （edgeStroke / EDGE_STROKE_PX / edgeDashArray）・ラベルの位置（edgeLabelPoint）
//   - 色（paletteHex — キャンバスの 20 色の名前 / #hex。それ以外は既定の色）・フレームの見た目（frameStyle / frameColorHex / frameFillMix /
//     frameDefaultFillMix）・ファイルのカード（fileKindOf / fileIcon / formatFileSize）・リンクカードの種類（linkKindLabel / linkKindOfUrl）
// 近い形にするもの（データを書かない絵なので少しの違いは許す — spec D2）: 色・大きさ・余白は画面の明るいテーマの CSS の値（LIGHT — tokens.css の
//   light と canvas.css）。影は半透明の角丸の四角 2 枚・破線の縁（CSS の dashed）は線の太さの 2 倍の長さと間隔（Chromium の見た目に合わせた値）。
//   文字の折り返しは見積もり（estimateTextWidth — 1 つの関数。字の形は測らない。opts.measureText で替えられる）、行の高さ・基準線は CSS の決まり
//   （lineBox — 書体の上下は opts.textRuns / fontMetrics から）。地は canvas の地の色（点の模様は描かない）。
// 🔴 文字・名前・ラベル・URL・フォントの名前は escXmlText / escXmlAttr を通す。色は検査した hex かここで決めた色だけ。画像は base64 の画像の
//    data URL だけ（isSafeImageHref — 読むのは呼ぶ側: note の中の画像だけ）。
//
// 共有の仕方（canvas-merge.js と同じ UMD）: host・MCP は require('./canvas-svg-render')（esbuild がバンドルに畳み込む）。webview では
// canvas-model.js・notes-color-palette.js の後に読めば window.CanvasSvgRender（今は webview では読まない）
(function (root, factory) {
    var cjs = typeof module !== 'undefined' && module.exports;
    var resolved = null;
    var api = factory(function () {
        if (resolved) { return resolved; }
        var CM = root && root.CanvasModel;
        var P = root && root.NOTES_COLOR_PALETTE;
        if ((!CM || !P) && typeof require === 'function') {
            if (!CM) { CM = require('./canvas-model'); }
            if (!P) { P = require('./notes-color-palette').NOTES_COLOR_PALETTE; }
        }
        var d = { CM: CM, palette: Array.isArray(P) ? P : [] };
        if (CM && P) { resolved = d; }
        return d;
    });
    if (cjs) { module.exports = api; }
    if (root) { root.CanvasSvgRender = api; }
})(typeof window !== 'undefined' ? window : null, function (deps) {
    'use strict';

    function CMod() { return deps().CM; }
    function palette() { return deps().palette; }

    var SVG_NS = 'http://www.w3.org/2000/svg';

    /** 画面の明るいテーマの色（tokens.css の light の --fr-color-* と canvas.css の値） */
    var LIGHT = {
        bg: '#f2f2f4',            // --fr-color-bg-canvas（canvas の地 — .canvas-root の --canvas-bg）
        elevated: '#ffffff',      // --fr-color-bg-elevated（図形の中の色を混ぜる地・カードの地）
        text: '#18181b',          // --fr-color-text-primary
        text2: '#52525b',         // --fr-color-text-secondary
        text3: '#64646c',         // --fr-color-text-tertiary
        border: '#e2e2e6',        // --fr-color-border
        borderStrong: '#d1d1d6',  // --fr-color-border-strong（フレームの既定の縁）
        connector: '#8e8e96',     // --fr-color-connector（線の既定の色）
        accent: '#0a68e6',        // --fr-color-primary（--canvas-accent — リンクカードの左の縁）
        danger: '#c21d1d',        // --fr-color-danger（見つからないリンク・ファイル）
        stickyText: '#1f2328',    // .canvas-item--sticky の文字
        subtle: '#18181b',        // --fr-color-fill-subtle（rgba(24, 24, 27, 0.04) — 画像の地・知らない種類の地）
        subtleOpacity: 0.04,
        itemColor: '#eab308',     // .canvas-item の --canvas-item-color の既定（色の欄が無い・知らない色の item）
        shadow: '#000000',
        shadowCard: '#111114'     // --fr-shadow-1 の rgba(17, 17, 20, …)
    };
    var WHITE = { r: 255, g: 255, b: 255 };
    /** --fr-radius-sm / --fr-radius-md（画像・カード・フレームの角） */
    var RADIUS_SM = 6;
    var RADIUS_MD = 8;
    /** tokens.css の --fr-font-sans（フォントの名前を渡されないときの font-family） */
    var FONT_STACK = "-apple-system, BlinkMacSystemFont, 'Segoe UI', 'Hiragino Sans', 'Hiragino Kaku Gothic ProN', 'Yu Gothic UI', Meiryo, 'Noto Sans JP', 'Noto Sans', system-ui, sans-serif";
    var MONO_STACK = "ui-monospace, 'SF Mono', Menlo, Consolas, 'Liberation Mono', monospace";
    /** 書体の上下の割合を渡されないときの値（画面の font-family の最初の書体 — macOS の SF の hhea: 上 0.967・下 0.211・行間 0） */
    var DEFAULT_METRICS = { ascent: 0.967, descent: 0.211, lineGap: 0 };
    /** .canvas-item-text の line-height */
    var TEXT_LINE = 1.4;
    /** 範囲を決める余白（world px — 中身の範囲・フレームの範囲のまわり） */
    var REGION_PAD = 16;
    /** 空のキャンバスの絵の大きさ（world px） */
    var EMPTY_SIZE = { w: 320, h: 200 };
    /** 1 つの文字の箱で描く行の上限（長い文を全部折り返さない — 見えない行は描かない） */
    var MAX_LINES = 400;
    /** フレームの名前の帯（canvas.css の .canvas-frame-label — 箱の上 4px・13px の 1 行・左の余白 2px + 縁 1.5px） */
    var FRAME_LABEL = { px: 13, weight: 600, gap: 4, border: 1.5, padX: 2 };
    /**
     * 縮めた絵の省き方（読めない・見えない細かさは描かない — 大きなキャンバスでも D7 の 3 秒に収める）: 字の大きさが絵の上でこれより小さい（px）
     * 文字は字の形でなく行ごとの薄い帯（字の形を作らない — 読めない大きさ）。破線の 1 つの長さが絵の上でこれより短いものは薄い実線（点に
     * ならない）。影はこれより縮めた絵では描かない（1px に満たない）
     */
    var GREEK_PX = 4;
    var DASH_MIN_PX = 1.5;
    var SHADOW_MIN_SCALE = 0.5;

    // ── 文字の幅の見積もり（spec D6 の正典ができるまでの仮 — この 1 つの関数だけを差し替える）──

    /** 全角の字か（漢字・かな・ハングル・全角の記号 — 字の大きさと同じ幅） */
    function isWideCode(c) {
        return (c >= 0x1100 && c <= 0x115f) || (c >= 0x2e80 && c <= 0xa4cf) || (c >= 0xac00 && c <= 0xd7a3) || (c >= 0xf900 && c <= 0xfaff) ||
            (c >= 0xfe30 && c <= 0xfe4f) || (c >= 0xff00 && c <= 0xff60) || (c >= 0xffe0 && c <= 0xffe6) || c >= 0x1f000;
    }

    /**
     * 1 行の文字の幅の見積もり（world px）: 全角の字・絵文字は字の大きさ、ほか（英数字・記号・空白）は字の大きさ × 0.55、太字は 1.05 倍。
     * 文字の幅の正典（spec 20261215-2337-canvas-diagram D6 — 別の担当）ができたらここをそれに替える（opts.measureText で外から渡すこともできる）
     */
    function estimateTextWidth(text, px, weight) {
        var s = String(text || ''), w = 0;
        for (var i = 0; i < s.length; i++) {
            var c = s.codePointAt(i);
            if (c > 0xffff) { i++; }
            w += isWideCode(c) ? px : px * 0.55;
        }
        return Number(weight) >= 600 ? w * 1.05 : w;
    }

    // ── 折り返し（white-space: pre-wrap・overflow-wrap: anywhere — .canvas-item-text と同じ決まり）──

    /** 行の頭に来ない字（閉じ括弧・句読点・小さい仮名・長音 — 前の字と一緒に送る） */
    var NO_START = /^[)\]}>»、。，．・：；？！ー）」』】〕〉》〙〗｝］〟’”‐゠–〜～ヽヾゝゞ々〻ぁぃぅぇぉっゃゅょゎゕゖァィゥェォッャュョヮヵヶㇰ-ㇿ…‥%％,.!?:;]/;
    /** 行の末に来ない字（開き括弧 — 次の字と一緒に送る） */
    var NO_END = /^[(\[{<«（「『【〔〈《〘〖｛［〝‘“]$/;

    /** 字の並びを折り返しの単位に（英数字の語・空白の並び・全角の字 1 つずつ — 行の頭 / 末の禁則の字はとなりと一緒） */
    function tokensOf(text) {
        var CM = CMod(), gs = CM.graphemeSpans(text), out = [], cur = null, glue = false;
        for (var i = 0; i < gs.length; i++) {
            var g = gs[i].s, code = g.codePointAt(0);
            // 空白（折り返せる所 — ノーブレークスペースは語の一部）・全角の字（どこでも折り返せる）・ほか（語）
            var kind = /^\s+$/.test(g) && !/[\u00a0\u2007\u202f]/.test(g) ? 'space' : (isWideCode(code) ? 'wide' : 'word');
            if (cur && NO_START.test(g) && cur.kind !== 'space') { cur.s += g; continue; }   // 行の頭に来ない字は前と一緒
            if (cur && glue && kind !== 'space') { cur.s += g; cur.kind = kind === 'wide' ? cur.kind : 'word'; glue = NO_END.test(g); continue; }
            if (cur && kind === cur.kind && kind !== 'wide') { cur.s += g; glue = false; continue; }
            cur = { s: g, kind: kind };
            out.push(cur);
            glue = kind !== 'space' && NO_END.test(g);
        }
        return out;
    }

    /** 1 つの塊を幅 maxW に収まる所で切る（overflow-wrap: anywhere — 書記素の境で） */
    function splitLong(X, s, maxW, st) {
        var gs = CMod().graphemeSpans(s), parts = [], cur = '';
        for (var i = 0; i < gs.length; i++) {
            var next = cur + gs[i].s;
            if (cur && X.measure(next, st.px, st.weight) > maxW) { parts.push(cur); cur = gs[i].s; } else { cur = next; }
        }
        if (cur) { parts.push(cur); }
        return parts;
    }

    /**
     * 文字を幅 maxW（world px）で折り返した行の並び（改行はそのまま行を分ける・行の末の空白は描かない・語は空白の所で、全角の字はどこでも、
     * 1 語が幅より長ければ字の所で切る）。maxW が Infinity なら折り返さない（white-space: pre）。行は maxLines まで
     */
    function wrapLines(X, text, maxW, st, maxLines) {
        var lim = maxLines || MAX_LINES, lines = [];
        var paras = String(text === undefined || text === null ? '' : text).replace(/\r\n?/g, '\n').split('\n');
        for (var p = 0; p < paras.length && lines.length < lim; p++) {
            var para = paras[p];
            if (!isFinite(maxW)) { lines.push(para.replace(/\s+$/, '')); continue; }
            var toks = tokensOf(para), cur = '', curW = 0;
            if (!toks.length) { lines.push(''); continue; }
            for (var t = 0; t < toks.length && lines.length < lim; t++) {
                var tk = toks[t], w = X.measure(tk.s, st.px, st.weight);
                if (tk.kind === 'space') { cur += tk.s; curW += w; continue; }   // 空白は行の末にぶら下がる（はみ出しても次の行へ送らない）
                if (!cur.replace(/\s+/g, '') || curW + w <= maxW + 0.01) {
                    if (!cur.replace(/\s+/g, '') && w > maxW + 0.01) {
                        // 行の頭から入らない長い語: 字の所で切る（最後の切れ端は続きの行の頭）
                        var parts = splitLong(X, tk.s, maxW, st);
                        for (var k = 0; k < parts.length - 1 && lines.length < lim; k++) { lines.push((cur + parts[k]).replace(/\s+$/, '')); cur = ''; }
                        cur += parts[parts.length - 1];
                        curW = X.measure(cur, st.px, st.weight);
                        continue;
                    }
                    cur += tk.s;
                    curW += w;
                    continue;
                }
                lines.push(cur.replace(/\s+$/, ''));
                if (w > maxW + 0.01) {
                    var parts2 = splitLong(X, tk.s, maxW, st);
                    for (var k2 = 0; k2 < parts2.length - 1 && lines.length < lim; k2++) { lines.push(parts2[k2]); }
                    cur = parts2[parts2.length - 1];
                } else {
                    cur = tk.s;
                }
                curW = X.measure(cur, st.px, st.weight);
            }
            if (lines.length < lim) { lines.push(cur.replace(/\s+$/, '')); }
        }
        return lines;
    }

    /** 1 行に収める（text-overflow: ellipsis — 幅を超えたら … が入る所まで） */
    function ellipsize(X, s, maxW, st) {
        if (X.measure(s, st.px, st.weight) <= maxW + 0.01) { return s; }
        var gs = CMod().graphemeSpans(s), out = '', ell = X.measure('…', st.px, st.weight);
        for (var i = 0; i < gs.length; i++) {
            if (X.measure(out + gs[i].s, st.px, st.weight) + ell > maxW + 0.01) { break; }
            out += gs[i].s;
        }
        return out.replace(/\s+$/, '') + '…';
    }

    // ── SVG の部品 ──

    function num(v) { return CMod().svgNum(v); }
    function esc(v) { return CMod().escXmlText(v); }
    function attr(v) { return CMod().escXmlAttr(v); }
    function hexOf(color) { return CMod().paletteHex(color, palette()); }
    function bgRgb(X) { return CMod().hexRgb(X.bg) || WHITE; }

    function nextId(X, kind) { return X.prefix + kind + (X.seq++); }

    /** 角を丸めた四角の path（角ごとの丸み r = [左上, 右上, 右下, 左下] か 1 つの数） */
    function roundRect(x, y, w, h, r) {
        if (!(w > 0) || !(h > 0)) { return ''; }
        var rs = Array.isArray(r) ? r : [r, r, r, r];
        rs = rs.map(function (v) { return Math.max(0, Math.min(Number(v) || 0, w / 2, h / 2)); });
        var a = function (k, ex, ey) { return k ? 'A' + num(k) + ',' + num(k) + ' 0 0 1 ' + num(ex) + ',' + num(ey) : ''; };
        return 'M' + num(x + rs[0]) + ',' + num(y) + 'H' + num(x + w - rs[1]) + a(rs[1], x + w, y + rs[1]) +
            'V' + num(y + h - rs[2]) + a(rs[2], x + w - rs[2], y + h) + 'H' + num(x + rs[3]) + a(rs[3], x, y + h - rs[3]) +
            'V' + num(y + rs[0]) + a(rs[0], x + rs[0], y) + 'Z';
    }

    function pathEl(d, paint) { return d ? '<path d="' + d + '"' + paint + '/>' : ''; }

    function fill(hex, opacity) { return ' fill="' + hex + '"' + (opacity !== undefined && opacity < 1 ? ' fill-opacity="' + num(opacity) + '"' : ''); }
    function stroke(hex, w, dash) {
        return ' stroke="' + hex + '" stroke-width="' + num(w) + '"' + (dash ? ' stroke-dasharray="' + dash + '"' : '');
    }
    /** 破線（dash — 'a b' の並び）を縮めた絵で描く形: 1 つの長さが絵の上で DASH_MIN_PX より短ければ薄い実線（stroke-opacity — 線の部分の割合） */
    function dashedStroke(X, hex, w, dash) {
        if (!dash) { return stroke(hex, w, ''); }
        var parts = String(dash).split(/[\s,]+/).map(Number).filter(function (v) { return isFinite(v); });
        var period = parts.reduce(function (a, v) { return a + v; }, 0);
        if (!(period > 0) || period * X.scale >= DASH_MIN_PX * 2) { return stroke(hex, w, dash); }
        var on = parts.filter(function (v, i) { return i % 2 === 0; }).reduce(function (a, v) { return a + v; }, 0);
        var share = Math.max(0.35, Math.min(1, (on + (parts[0] === 0 ? w : 0)) / period));
        return stroke(hex, w, '') + ' stroke-opacity="' + num(share) + '"';
    }

    /**
     * 箱の影（box-shadow — 近い形: 影ごとに、ぼかしの半分だけ縮めた濃い四角と広げた薄い四角）。shadows = [[dx, dy, blur, 色, 濃さ]]。
     * 最初の影がいちばん上（CSS と同じ — 後ろの影から描く）
     */
    function shadowRects(X, x, y, w, h, r, shadows) {
        if (X.scale < SHADOW_MIN_SCALE) { return ''; }
        var s = '';
        for (var i = shadows.length - 1; i >= 0; i--) {
            var sh = shadows[i], q = sh[2] / 4;
            s += pathEl(roundRect(x + sh[0] - q, y + sh[1] - q, w + 2 * q, h + 2 * q, r + q), fill(sh[3], sh[4] / 2));
            if (w - 2 * q > 0 && h - 2 * q > 0) { s += pathEl(roundRect(x + sh[0] + q, y + sh[1] + q, w - 2 * q, h - 2 * q, Math.max(0, r - q)), fill(sh[3], sh[4] / 2)); }
        }
        return s;
    }
    /** .canvas-item--sticky の影 */
    var STICKY_SHADOW = [[0, 1, 2, LIGHT.shadow, 0.12], [0, 4, 10, LIGHT.shadow, 0.06]];
    /** --fr-shadow-1（リンクカード・ファイルのカード） */
    var CARD_SHADOW = [[0, 1, 2, LIGHT.shadowCard, 0.06]];

    /** 切り抜き（overflow: hidden の箱）の id */
    function clipRect(X, x, y, w, h, r) {
        var id = nextId(X, 'c');
        X.defs.push('<clipPath id="' + id + '"><path d="' + (roundRect(x, y, Math.max(0, w), Math.max(0, h), r || 0) || 'M0,0Z') + '"/></clipPath>');
        return id;
    }

    /** 1 行の書体ごとの塊（opts.textRuns — 無ければ null: 1 つの font-family で描く） */
    function runsOf(X, s, st) {
        return !st.mono && X.textRuns ? X.textRuns(s, st.px, st.weight || 400) : null;
    }

    /**
     * 1 行の行の箱 { h, base }（base = 行の箱の上端から基準線まで）— CSS の決まり: 行の高さが数（st.lh px）なら書体ごとに半分の行間を上下に
     * 足した箱、normal（st.normal）なら書体ごとの上下 + 行間（lineGap）の箱の、基準線をそろえた外側。字の無い行も親の書体（X.metrics — 画面の
     * font-family の最初の書体）の箱を持つ（strut）。書体ごとの塊（runs）にはその書体の上下（ascent / descent / lineGap — 字の大きさに対する割合）
     */
    function lineBox(X, runs, st) {
        var px = st.px, list = [X.metrics];
        if (runs) { runs.forEach(function (r) { if (isFinite(r.ascent) && isFinite(r.descent)) { list.push(r); } }); }
        var A = 0, D = 0;
        list.forEach(function (m) {
            var a = m.ascent * px, d = m.descent * px, g = (m.lineGap || 0) * px;
            if (st.normal) { A = Math.max(A, a + g / 2); D = Math.max(D, d + g / 2); return; }
            var lh = st.lh || px * TEXT_LINE;
            A = Math.max(A, (lh + a - d) / 2);
            D = Math.max(D, (lh - a + d) / 2);
        });
        return { h: A + D, base: A };
    }

    /**
     * 1 行の文字を描く（anchor: 'start' | 'middle' | 'end' — x がその位置）。runs（書体ごとの塊）があれば塊ごとに幅を測って並べる（resvg は 1 つの
     * 文字の塊に書体を混ぜると、足りない字の代わりの書体で塊全体を描き直す — 英字も和文の書体になり、太字も消える）
     */
    function textLine(X, s, x, baseline, st, anchor, runs) {
        if (!s) { return; }
        var color = st.color || LIGHT.text;
        if (st.px * X.scale < GREEK_PX) { greekLine(X, s, x, baseline, st, anchor, runs, color); return; }
        var w = st.weight && Number(st.weight) !== 400 ? ' font-weight="' + attr(st.weight) + '"' : '';
        var ls = st.letterSpacing ? ' letter-spacing="' + num(st.letterSpacing) + '"' : '';
        var common = ' y="' + num(baseline) + '" font-size="' + num(st.px) + '"' + w + ls + fill(color, st.opacity) + ' xml:space="preserve"';
        var rs = runs === undefined ? runsOf(X, s, st) : runs;
        if (rs && rs.length) {
            var spacing = function (r) { return st.letterSpacing ? st.letterSpacing * CMod().graphemeSpans(r.text).length : 0; };
            var total = 0;
            rs.forEach(function (r) { total += r.width + spacing(r); });
            var cx = anchor === 'middle' ? x - total / 2 : (anchor === 'end' ? x - total : x);
            rs.forEach(function (r) {
                if (/\S/.test(r.text)) { X.out.push('<text x="' + num(cx) + '"' + common + ' font-family="' + attr(r.family) + '">' + esc(r.text) + '</text>'); }
                cx += r.width + spacing(r);
            });
            X.texts++;
            return;
        }
        X.out.push('<text x="' + num(x) + '"' + common + ' font-family="' + attr(st.mono ? MONO_STACK : X.fontFamily) + '"' +
            (anchor !== 'start' ? ' text-anchor="' + anchor + '"' : '') + '>' + esc(s) + '</text>');
        X.texts++;
    }

    /** 読めない大きさの 1 行: 字の形の代わりに行の幅の薄い帯（字の高さの真ん中あたり — 行の並び・長さは見える） */
    function greekLine(X, s, x, baseline, st, anchor, runs, color) {
        var t = String(s).replace(/\s+$/, ''), lead = t.length - t.replace(/^\s+/, '').length;
        if (!t.replace(/\s+/g, '')) { return; }
        var w = runs && runs.length ? runs.reduce(function (a, r) { return a + r.width; }, 0) : X.measure(t, st.px, st.weight);
        var l = anchor === 'middle' ? x - w / 2 : (anchor === 'end' ? x - w : x);
        if (lead && anchor === 'start') { var lw = X.measure(t.slice(0, lead), st.px, st.weight); l += lw; w -= lw; }
        var h = st.px * 0.5, halo = color === X.bg;
        X.out.push('<rect x="' + num(l) + '" y="' + num(baseline - st.px * 0.62) + '" width="' + num(Math.max(0, w)) + '" height="' + num(halo ? st.px * 0.8 : h) + '"' +
            fill(color, (st.opacity === undefined ? 1 : st.opacity) * (halo ? 1 : 0.45)) + '/>');
        X.texts++;
        if (!halo) { X.greeked++; }
    }

    /** 文字を行に分けた並び（折り返し・1 行に切る・行数の制限 — textBlock と範囲の見積もりで同じ） */
    function blockLines(X, s, box, st) {
        if (st.ellipsis) { return [ellipsize(X, s.replace(/\s+/g, ' ').trim(), Math.max(1, box.w), st)]; }   // white-space: nowrap（空白の並びは 1 つ）
        var lines = wrapLines(X, s, st.wrap === false ? Infinity : Math.max(1, box.w), st, st.maxLines ? st.maxLines + 1 : MAX_LINES);
        if (st.maxLines && lines.length > st.maxLines) {
            lines = lines.slice(0, st.maxLines);
            lines[lines.length - 1] = ellipsize(X, lines[lines.length - 1] + '…', Math.max(1, box.w), st);
        }
        return lines;
    }

    /**
     * 文字の箱を描く: box = { x, y, w, h }（文字を置く所 — 余白の内側）。st = { px, lh（行の高さ px — 無ければ 1.4 倍）| normal: true
     * （line-height: normal）, weight, color, align: 'left'|'center', valign: 'top'|'middle', wrap: false（折り返さない）, ellipsis（1 行に切る）,
     * maxLines（行数の制限 — 最後の行に …）, clip: { x, y, w, h, r }（overflow: hidden の箱 — はみ出すときだけ切る）}。返り値 = 行の高さの合計
     */
    function textBlock(X, text, box, st) {
        var s = String(text === undefined || text === null ? '' : text);
        if (!s.replace(/\s+/g, '')) { return 0; }
        var lines = blockLines(X, s, box, st);
        var anchor = st.align === 'center' ? 'middle' : (st.align === 'right' ? 'end' : 'start');
        var items = lines.map(function (ln) {
            var t = st.upper ? ln.toUpperCase() : ln;
            if (anchor !== 'start') { t = t.replace(/^\s+/, ''); }
            var runs = t ? runsOf(X, t, st) : null;
            return { s: t, runs: runs, box: lineBox(X, runs, st) };
        });
        var height = 0;
        items.forEach(function (o) { height += o.box.h; });
        var top = st.valign === 'middle' ? box.y + (box.h - height) / 2 : box.y;
        var clip = st.clip, open = false;
        if (clip) {
            var widest = 0;
            items.forEach(function (o) { widest = Math.max(widest, o.runs ? o.runs.reduce(function (a, r) { return a + r.width; }, 0) : X.measure(o.s, st.px, st.weight)); });
            var left = anchor === 'middle' ? box.x + (box.w - widest) / 2 : (anchor === 'end' ? box.x + box.w - widest : box.x);
            var over = top < clip.y - 0.01 || top + height > clip.y + clip.h + 0.01 || left < clip.x - 0.01 || left + widest > clip.x + clip.w + 0.01;
            if (over) { X.out.push('<g clip-path="url(#' + clipRect(X, clip.x, clip.y, clip.w, clip.h, clip.r) + ')">'); open = true; }
        }
        var ax = anchor === 'middle' ? box.x + box.w / 2 : (anchor === 'end' ? box.x + box.w : box.x);
        var lt = top;
        items.forEach(function (o) {
            var h = o.box.h;
            if (!(clip && (lt >= clip.y + clip.h || lt + h <= clip.y))) {   // 切られて見えない行は描かない
                textLine(X, o.s, ax, lt + o.box.base, st, anchor, o.runs);
            }
            lt += h;
        });
        if (open) { X.out.push('</g>'); }
        return height;
    }

    /** 文字の箱の高さ（描かずに — 縦に並べる部品の位置: リンクカード・ファイルのカード・知らない種類） */
    function blockHeight(X, text, box, st) {
        var s = String(text === undefined || text === null ? '' : text);
        if (!s.replace(/\s+/g, '')) { return 0; }
        var h = 0;
        blockLines(X, s, box, st).forEach(function (ln) { h += lineBox(X, ln ? runsOf(X, st.upper ? ln.toUpperCase() : ln, st) : null, st).h; });
        return h;
    }

    /** 文字の行の数と、いちばん長い行の幅（範囲・帯の大きさ — 折り返さない文字） */
    function plainExtent(X, text, st) {
        var lines = String(text || '').replace(/\r\n?/g, '\n').split('\n'), w = 0;
        lines.forEach(function (ln) { w = Math.max(w, X.measure(ln, st.px, st.weight)); });
        return { lines: lines.length, width: w };
    }

    // ── item ──

    function itemColor(it) { return hexOf(it.color) || LIGHT.itemColor; }

    function drawSticky(X, it) {
        var hex = itemColor(it);
        var r = 2;
        X.out.push(shadowRects(X, it.x, it.y, it.w, it.h, r, STICKY_SHADOW));
        X.out.push(pathEl(roundRect(it.x, it.y, it.w, it.h, r), fill(CMod().mixHex(hex, WHITE, 32) || '#fef3c7')));
        textBlock(X, it.text, { x: it.x + 12, y: it.y + 12, w: it.w - 24, h: it.h - 24 },
            { px: 14, color: LIGHT.stickyText, align: 'left', valign: 'top', clip: { x: it.x, y: it.y, w: it.w, h: it.h, r: r } });
    }

    function drawText(X, it) {
        textBlock(X, it.text, { x: it.x + 4, y: it.y + 4, w: it.w - 8, h: it.h - 8 },
            { px: 16, color: LIGHT.text, align: 'left', valign: 'top', clip: { x: it.x, y: it.y, w: it.w, h: it.h } });
    }

    /** 図形の形（正典 shapeGeometry の path）を item の箱へ */
    function shapePaths(X, it, geo, hex) {
        var body = CMod().mixHex(hex, CMod().hexRgb(LIGHT.elevated) || WHITE, 22) || LIGHT.elevated;
        var s = '<g transform="translate(' + num(it.x) + ',' + num(it.y) + ')">';
        geo.paths.forEach(function (p) {
            var paint = p.kind === 'solid' ? fill(hex) : (p.kind === 'line' || p.kind === 'dash' ? ' fill="none"' : fill(body));
            var st = p.kind === 'dash' ? dashedStroke(X, hex, 1.5, '6 5') : stroke(hex, 2);
            s += p.points ? '<polygon points="' + attr(p.points) + '"' + paint + st + '/>' : '<path d="' + attr(p.d) + '"' + paint + st + '/>';
        });
        X.out.push(s + '</g>');
    }

    function edgeOf(v, fallback) { return v === null || v === undefined ? fallback : v; }

    function drawShape(X, it) {
        var CM = CMod(), hex = itemColor(it);
        var geo = CM.shapeGeometry(it.shape, it.w, it.h);
        shapePaths(X, it, geo, hex);
        var t = geo.text || { l: 8, t: 8, r: 8, b: 8 };
        if (geo.label === 'class') { drawClassSections(X, it, hex); return; }
        if (geo.label === 'below') {
            var bl = edgeOf(t.l, 0), br = edgeOf(t.r, 0);
            textBlock(X, it.text, { x: it.x + bl, y: it.y + edgeOf(t.t, it.h + 4), w: it.w - bl - br, h: 0 }, { px: 12, color: LIGHT.text2, align: 'center', valign: 'top' });
            return;
        }
        if (geo.label === 'beside') {
            textBlock(X, it.text, { x: it.x + edgeOf(t.l, it.w + 6), y: it.y + edgeOf(t.t, 0), w: 0, h: 0 }, { px: 12, color: LIGHT.text2, align: 'left', valign: 'top', wrap: false });
            return;
        }
        var L = edgeOf(t.l, 0), T = edgeOf(t.t, 0), R = edgeOf(t.r, 0), B = edgeOf(t.b, 0);
        var area = { x: it.x + L, y: it.y + T, w: it.w - L - R, h: it.h - T - B };
        if (geo.label === 'lifeline') { area = { x: area.x + 6, y: area.y, w: area.w - 12, h: area.h }; }   // .canvas-shape-label--lifeline の余白
        var note = geo.label === 'note';
        textBlock(X, it.text, area, { px: 14, color: LIGHT.text, align: note ? 'left' : 'center', valign: note ? 'top' : 'middle' });
    }

    /** クラスの 3 つの区画（canvas.css の .canvas-class-section — 名前 13px 太字・真ん中、属性・操作は左から・区画の間は図形の色の 1.5px の線） */
    function drawClassSections(X, it, hex) {
        var secs = CMod().classSections(it), px = 13, lh = px * TEXT_LINE;
        var nameSt = { px: px, weight: 600, color: LIGHT.text, align: 'center', valign: 'top' };
        // 名前の区画の高さ = 文字の行 + 余白（上下 6）。空でも 1.4em（min-height）
        var h0 = Math.min(it.h, Math.max(lh, blockHeight(X, secs[0], { w: Math.max(1, it.w - 16) }, nameSt) + 12));
        textBlock(X, secs[0], { x: it.x + 8, y: it.y + 6, w: it.w - 16, h: h0 - 12 }, Object.assign({}, nameSt, { clip: { x: it.x, y: it.y, w: it.w, h: h0 } }));
        // 属性・操作は残りの高さを半分ずつ（flex: 1 1 0）。区画の上の縁（1.5px）と余白（上下 4・左右 8）の内側に左から・区画の箱で切る
        var rest = Math.max(0, it.h - h0), half = rest / 2;
        [1, 2].forEach(function (i) {
            var y0 = it.y + h0 + (i - 1) * half;
            if (y0 >= it.y + it.h) { return; }
            X.out.push('<rect x="' + num(it.x) + '" y="' + num(y0) + '" width="' + num(it.w) + '" height="' + num(Math.min(1.5, it.y + it.h - y0)) + '"' + fill(hex) + '/>');
            textBlock(X, secs[i], { x: it.x + 8, y: y0 + 1.5 + 4, w: it.w - 16, h: Math.max(0, half - 9.5) },
                { px: px, color: LIGHT.text, align: 'left', valign: 'top', clip: { x: it.x, y: y0, w: it.w, h: Math.min(half, it.y + it.h - y0) } });
        });
    }

    /** フレームの名前の行の箱（canvas.css の .canvas-frame-label — 縁の内側の左上の外・4px 上・13px の 1 行） */
    function frameLabelBox(it) {
        var lh = FRAME_LABEL.px * TEXT_LINE;
        return { x: it.x + FRAME_LABEL.border + FRAME_LABEL.padX, y: it.y + FRAME_LABEL.border - FRAME_LABEL.gap - lh, h: lh };
    }

    function frameLabelText(it) { return String(it.text || '').replace(/\s+/g, ' ').trim(); }

    function drawFrame(X, it) {
        var CM = CMod();
        var st = CM.frameStyle(it);
        var sh = CM.frameColorHex(st.stroke, it, palette()), fh = CM.frameColorHex(st.fill, it, palette());
        var r = st.corner === 'square' ? 0 : RADIUS_MD;
        var paint = fh === 'none' ? ' fill="none"' : fill(fh ? (CM.frameFillMix(fh, bgRgb(X)) || LIGHT.bg) : (CM.frameDefaultFillMix(bgRgb(X)) || LIGHT.bg));
        var line = sh === 'none' ? '' : dashedStroke(X, sh || LIGHT.borderStrong, 1.5, st.lineStyle === 'solid' ? '' : '3 3');
        X.out.push(pathEl(roundRect(it.x + 0.75, it.y + 0.75, it.w - 1.5, it.h - 1.5, Math.max(0, r - 0.75)), paint + (line || ' stroke="none"')));
        if (st.icon) {
            // 左上の角のアイコン（.canvas-frame-badge — 縁の内側の 32 × 32。小さなフレームでは中に収まる大きさ）
            var href = X.imageHref ? X.imageHref(st.icon.src) : null;
            var side = Math.max(0, Math.min(32, it.w - 3, it.h - 3));
            if (side > 0 && CM.isSafeImageHref(href)) {
                X.out.push('<image x="' + num(it.x + 1.5) + '" y="' + num(it.y + 1.5) + '" width="' + num(side) + '" height="' + num(side) +
                    '" preserveAspectRatio="xMidYMid meet" xlink:href="' + href + '"/>');
            } else if (side > 0) {
                X.missing.push(st.icon.src);
            }
        }
        var label = frameLabelText(it);
        if (label) {
            var b = frameLabelBox(it);
            textBlock(X, label, { x: b.x, y: b.y, w: 0, h: b.h }, { px: FRAME_LABEL.px, weight: FRAME_LABEL.weight, color: LIGHT.text2, align: 'left', valign: 'top', wrap: false });
        }
    }

    function drawImage(X, it) {
        var CM = CMod();
        var isIcon = CM.isIconImage(it);
        var href = X.imageHref ? X.imageHref(it.src) : null;
        var ok = CM.isSafeImageHref(href);
        if (!isIcon) { X.out.push(pathEl(roundRect(it.x, it.y, it.w, it.h, RADIUS_SM), fill(LIGHT.subtle, LIGHT.subtleOpacity))); }
        if (ok) {
            X.out.push('<image x="' + num(it.x) + '" y="' + num(it.y) + '" width="' + num(Math.max(1, it.w)) + '" height="' + num(Math.max(1, it.h)) +
                '" preserveAspectRatio="xMidYMid meet" xlink:href="' + href + '"/>');
        } else {
            // 読めない画像（note の外・無い・画像でない・この絵で描けない形）: 枠と「画像を表示できません」（画面の .canvas-image-missing の文字）
            X.missing.push(it.src);
            X.out.push(pathEl(roundRect(it.x + 0.5, it.y + 0.5, it.w - 1, it.h - 1, isIcon ? 0 : RADIUS_SM), ' fill="none"' + dashedStroke(X, LIGHT.borderStrong, 1, '4 3')));
            textBlock(X, X.msgs.canvasImageMissing || '', { x: it.x + 8, y: it.y + 8, w: it.w - 16, h: it.h - 16 },
                { px: 12, normal: true, color: LIGHT.text3, align: 'left', valign: 'top', clip: { x: it.x, y: it.y, w: it.w, h: it.h } });
        }
        if (isIcon && typeof it.label === 'string' && it.label) {
            // アイコンの名前（.canvas-icon-label — 箱の下 4px・12px・1 行 16px・折り返さない・真ん中。行の数は正典 iconLabelBand と同じ）
            var lines = it.label.split('\n').slice(0, 50);
            var labelSt = { px: 12, lh: 16, color: LIGHT.text };
            lines.forEach(function (ln, i) {
                var t = ln.replace(/\s+$/, '').replace(/^\s+/, ''), runs = t ? runsOf(X, t, labelSt) : null;
                textLine(X, t, it.x + it.w / 2, it.y + it.h + 4 + i * 16 + lineBox(X, runs, labelSt).base, labelSt, 'middle', runs);
            });
        }
    }

    function drawLink(X, it) {
        var CM = CMod();
        var info = X.linkInfo ? X.linkInfo[it.link] : null;
        var missing = !!(info && info.missing), pending = !info;
        var kind = (info && info.kind) || CM.linkKindOfUrl(it.link);
        var title = pending ? (it.link || '') : (missing ? (X.msgs.canvasLinkNotFound || 'Not found') : (info.title || it.link || ''));
        var excerpt = pending ? '' : (missing ? (it.link || '') : (info.excerpt || ''));
        var r = RADIUS_MD;
        if (missing) { X.out.push('<g opacity="0.8">'); }
        X.out.push(shadowRects(X, it.x, it.y, it.w, it.h, r, CARD_SHADOW));
        X.out.push(pathEl(roundRect(it.x, it.y, it.w, it.h, r), fill(LIGHT.border)));
        // 左の太い縁（4px — 角の丸みの左側）と、縁の内側（左 4px・ほか 1px — 内側の丸み）
        X.out.push(pathEl('M' + num(it.x + r) + ',' + num(it.y) + 'A' + r + ',' + r + ' 0 0 0 ' + num(it.x) + ',' + num(it.y + r) + 'V' + num(it.y + it.h - r) +
            'A' + r + ',' + r + ' 0 0 0 ' + num(it.x + r) + ',' + num(it.y + it.h) + 'Z', fill(missing ? LIGHT.danger : LIGHT.accent)));
        X.out.push(pathEl(roundRect(it.x + 4, it.y + 1, it.w - 5, it.h - 2, [r - 4, r - 1, r - 1, r - 4]), fill(LIGHT.elevated)));
        // 縁の内側の余白（上下 10・左右 12）の中に縦に並べる（gap 4・行の高さ normal）。冒頭は 3 行まで・余白の内側で切る（flex で縮む）
        var cx = it.x + 16, cw = it.w - 29, top = it.y + 11, bottom = it.y + it.h - 11;
        var clip = { x: it.x + 4, y: it.y + 1, w: it.w - 5, h: it.h - 2 };
        var kindSt = { px: 11, normal: true, color: LIGHT.text3, align: 'left', valign: 'top', ellipsis: true, upper: true, letterSpacing: 0.44, clip: clip };
        top += textBlock(X, CM.linkKindLabel(kind, X.msgs), { x: cx, y: top, w: cw, h: 0 }, kindSt) + 4;
        var titleSt = { px: 14, normal: true, weight: pending ? 400 : 600, color: missing ? LIGHT.danger : (pending ? LIGHT.text3 : LIGHT.text), align: 'left', valign: 'top', ellipsis: true, clip: clip };
        top += textBlock(X, title, { x: cx, y: top, w: cw, h: 0 }, titleSt) + 4;
        if (excerpt && top < bottom) {
            textBlock(X, excerpt, { x: cx, y: top, w: cw, h: bottom - top },
                { px: 12, normal: true, color: LIGHT.text2, align: 'left', valign: 'top', maxLines: 3, clip: { x: clip.x, y: top, w: clip.w, h: bottom - top } });
        }
        if (missing) { X.out.push('</g>'); }
    }

    /** ファイルのカードのアイコンの色（canvas.css の .canvas-item--file[data-file-kind] .canvas-file-icon） */
    var FILE_ICON_COLOR = { pdf: '#dc2626', doc: '#2563eb', sheet: '#16a34a', slides: '#ea580c' };

    function drawFile(X, it) {
        var CM = CMod();
        var finfo = X.fileInfo ? X.fileInfo[it.src] : null;
        var missing = !!(finfo && finfo.missing);
        var srcName = CM.srcBaseName(it.src);
        var fname = it.name || srcName;
        var kindName = srcName || fname;
        var fkind = CM.fileKindOf(kindName);
        var nameDiffers = !!(it.name && srcName && CM.fileExtOf(it.name) !== CM.fileExtOf(srcName));
        var r = RADIUS_MD;
        if (missing) { X.out.push('<g opacity="0.8">'); }
        X.out.push(shadowRects(X, it.x, it.y, it.w, it.h, r, CARD_SHADOW));
        X.out.push(pathEl(roundRect(it.x + 0.5, it.y + 0.5, it.w - 1, it.h - 1, r - 0.5), fill(LIGHT.elevated) + stroke(missing ? LIGHT.danger : LIGHT.border, 1)));
        var clip = { x: it.x + 1, y: it.y + 1, w: it.w - 2, h: it.h - 2, r: r - 1 };
        var open = false;
        if (it.h < 26 || it.w < 40) { X.out.push('<g clip-path="url(#' + clipRect(X, clip.x, clip.y, clip.w, clip.h, clip.r) + ')">'); open = true; }
        var color = Object.prototype.hasOwnProperty.call(FILE_ICON_COLOR, fkind) ? FILE_ICON_COLOR[fkind] : LIGHT.text2;
        var iy = it.y + (it.h - 24) / 2;
        var g = '<g transform="translate(' + num(it.x + 13) + ',' + num(iy) + ')" fill="none" stroke="' + color + '" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round">';
        CM.fileIcon(fkind).forEach(function (p) {
            var a = p[1], at = '';
            Object.keys(a).forEach(function (k) { if (/^[a-z]+$/.test(k)) { at += ' ' + k + '="' + attr(a[k]) + '"'; } });
            g += '<' + p[0] + at + '/>';
        });
        X.out.push(g + '</g>');
        var tx = it.x + 47, tw = Math.max(1, it.w - 60);
        var nameSt = { px: 13, normal: true, weight: 600, color: LIGHT.text, align: 'left', valign: 'top', ellipsis: true, clip: clip };
        var metaSt = { px: 11, normal: true, color: missing ? LIGHT.danger : LIGHT.text3, align: 'left', valign: 'top', ellipsis: true, clip: clip };
        var meta;
        if (missing) { meta = X.msgs.canvasFileMissing || ''; } else {
            var ext = CM.fileExtOf(kindName);
            var size = CM.formatFileSize(finfo && typeof finfo.size === 'number' ? finfo.size : it.size);
            meta = [ext ? ext.toUpperCase() : '', size, nameDiffers ? srcName : ''].filter(function (x) { return !!x; }).join(' · ');
        }
        // 名前と大きさの列（gap 2）をカードの縦の真ん中に（align-items: center）
        var nh = blockHeight(X, fname, { w: tw }, nameSt), mh = blockHeight(X, meta, { w: tw }, metaSt);
        var top = it.y + (it.h - (nh + (nh && mh ? 2 : 0) + mh)) / 2;
        textBlock(X, fname, { x: tx, y: top, w: tw, h: nh }, nameSt);
        textBlock(X, meta, { x: tx, y: top + nh + (nh && mh ? 2 : 0), w: tw, h: mh }, metaSt);
        if (open) { X.out.push('</g>'); }
        if (missing) { X.out.push('</g>'); }
    }

    function drawUnknown(X, it) {
        X.out.push(pathEl(roundRect(it.x + 0.75, it.y + 0.75, it.w - 1.5, it.h - 1.5, RADIUS_MD - 0.75),
            fill(LIGHT.subtle, LIGHT.subtleOpacity) + dashedStroke(X, LIGHT.borderStrong, 1.5, '3 3')));
        var clip = { x: it.x, y: it.y, w: it.w, h: it.h };
        var labelSt = { px: 12, normal: true, color: LIGHT.text3, align: 'center', valign: 'top', clip: clip };
        var typeSt = { px: 11, normal: true, color: LIGHT.text3, opacity: 0.8, align: 'center', valign: 'top', mono: true, clip: clip };
        var label = X.msgs.canvasItemUnsupported || '', type = String(it.type || '');
        var h1 = blockHeight(X, label, { w: it.w - 12 }, labelSt), h2 = blockHeight(X, type, { w: it.w - 12 }, typeSt);
        var top = it.y + (it.h - (h1 + (h1 && h2 ? 2 : 0) + h2)) / 2;
        textBlock(X, label, { x: it.x + 6, y: top, w: it.w - 12, h: h1 }, labelSt);
        textBlock(X, type, { x: it.x + 6, y: top + h1 + (h1 && h2 ? 2 : 0), w: it.w - 12, h: h2 }, typeSt);
    }

    function drawItem(X, it) {
        if (it.type === 'sticky') { drawSticky(X, it); } else if (it.type === 'text') { drawText(X, it); } else if (it.type === 'shape') { drawShape(X, it); } else if (it.type === 'frame') { drawFrame(X, it); } else if (it.type === 'image') { drawImage(X, it); } else if (it.type === 'link') { drawLink(X, it); } else if (it.type === 'file') { drawFile(X, it); } else { drawUnknown(X, it); }
    }

    // ── 線 ──

    /**
     * 矢じりの marker（形 × 太さ × 色 × 始点 / 終点 — 正典 headMarker の形・大きさ）。画面の orient="auto-start-reverse" は resvg が知らないので、
     * 始点の marker は中身を先の点で 180° 回して orient="auto"（向きは同じ）。白抜きは地の色で塗って縁は線の色（canvas.css の .canvas-head-hollow）
     */
    function markerId(X, kind, width, color, which) {
        var CM = CMod(), m = CM.headMarker(kind);
        var w = width === 'thin' || width === 'thick' ? width : 'normal';
        var key = kind + '|' + w + '|' + color + '|' + which;
        if (X.markers[key]) { return X.markers[key]; }
        var id = nextId(X, 'm');
        var body = '<path d="' + m.d + '"' + (m.hollow ? fill(X.bg) + stroke(color, CM.HEAD_HOLLOW_STROKE) + ' stroke-linejoin="miter"' : fill(color)) + '/>';
        if (which === 'start') { body = '<g transform="rotate(180 ' + m.refX + ' ' + m.refY + ')">' + body + '</g>'; }
        // overflow="visible": 回した中身・白抜きの縁が viewBox の外に出ても切らない
        X.defs.push('<marker id="' + id + '" viewBox="' + m.viewBox + '" refX="' + m.refX + '" refY="' + m.refY + '" markerWidth="' + m.size[w][0] +
            '" markerHeight="' + m.size[w][1] + '" orient="auto" markerUnits="strokeWidth" overflow="visible">' + body + '</marker>');
        X.markers[key] = id;
        return id;
    }

    /** 線のラベルの文字（SVG の 1 つの text — 画面の .canvas-edge-label と同じく改行・続く空白は 1 つの空白） */
    function edgeLabelText(e) { return typeof e.label === 'string' ? e.label.replace(/\s+/g, ' ').trim() : ''; }

    /** 線のラベルの文字の大きさ（.canvas-edge-label） */
    var EDGE_LABEL_PX = 12;

    function drawEdge(X, e, geo) {
        var CM = CMod();
        var ends = CM.edgeEnds(e), st = CM.edgeStroke(e);
        var color = hexOf(e.color) || LIGHT.connector;
        var sw = CM.EDGE_STROKE_PX[st.width] || 2;
        var dash = CM.edgeDashArray(st.style, st.width);
        X.out.push('<path d="' + attr(CM.edgePathD(geo)) + '" fill="none"' + dashedStroke(X, color, sw, dash) + (st.style === 'dotted' ? ' stroke-linecap="round"' : '') +
            (ends.fromEnd !== 'none' ? ' marker-start="url(#' + markerId(X, ends.fromEnd, st.width, color, 'start') + ')"' : '') +
            (ends.toEnd !== 'none' ? ' marker-end="url(#' + markerId(X, ends.toEnd, st.width, color, 'end') + ')"' : '') + '/>');
        X.edges++;
        var label = edgeLabelText(e);
        if (label) {
            var p = CM.edgeLabelPoint(geo);
            // 縁取り（paint-order: stroke — 地の色の太い線）を先に、上に文字
            var halo = { px: EDGE_LABEL_PX, color: X.bg }, ink = { px: EDGE_LABEL_PX, color: LIGHT.text };
            X.out.push('<g stroke="' + X.bg + '" stroke-width="4" stroke-linejoin="round">');
            textLine(X, label, p.x, p.y, halo, 'middle');
            X.out.push('</g>');
            textLine(X, label, p.x, p.y, ink, 'middle');
        }
    }

    // ── 範囲 ──

    function finiteBox(it) {
        var x = Number(it.x), y = Number(it.y), w = Number(it.w), h = Number(it.h);
        return isFinite(x) && isFinite(y) && isFinite(w) && isFinite(h) ? { x: x, y: y, w: Math.max(0, w), h: Math.max(0, h) } : null;
    }

    function grow(b, x1, y1, x2, y2) {
        if (!b) { return { x1: x1, y1: y1, x2: x2, y2: y2 }; }
        b.x1 = Math.min(b.x1, x1); b.y1 = Math.min(b.y1, y1); b.x2 = Math.max(b.x2, x2); b.y2 = Math.max(b.y2, y2);
        return b;
    }

    /** item の描く範囲（箱 + 箱の外に描く文字: フレームの名前・アイコンの名前・図形の下 / 横の文字）{ x1, y1, x2, y2 } */
    function itemExtent(X, it) {
        var b = finiteBox(it);
        if (!b) { return null; }
        var e = { x1: b.x, y1: b.y, x2: b.x + b.w, y2: b.y + b.h };
        if (it.type === 'frame') {
            var label = frameLabelText(it);
            if (label) {
                var lb = frameLabelBox(it);
                grow(e, b.x, lb.y, lb.x + X.measure(label, FRAME_LABEL.px, FRAME_LABEL.weight) + FRAME_LABEL.padX, b.y);
            }
        } else if (it.type === 'image') {
            var band = CMod().iconLabelBand(it);
            if (band) {
                var ext = plainExtent(X, it.label.split('\n').slice(0, 50).join('\n'), { px: 12 });
                grow(e, b.x + b.w / 2 - ext.width / 2, b.y, b.x + b.w / 2 + ext.width / 2, b.y + b.h + band);
            }
        } else if (it.type === 'shape') {
            var geo = CMod().shapeGeometry(it.shape, b.w, b.h);
            var t = geo.text || {};
            if (geo.label === 'below' && it.text) {
                var n = wrapLines(X, it.text, Math.max(1, b.w - edgeOf(t.l, 0) - edgeOf(t.r, 0)), { px: 12 }).length;
                grow(e, b.x + edgeOf(t.l, 0), b.y, b.x + b.w - edgeOf(t.r, 0), b.y + edgeOf(t.t, b.h + 4) + n * 12 * TEXT_LINE);
            } else if (geo.label === 'beside' && it.text) {
                var ex = plainExtent(X, it.text, { px: 12 });
                grow(e, b.x, b.y, b.x + edgeOf(t.l, b.w + 6) + ex.width, b.y + Math.max(b.h, ex.lines * 12 * TEXT_LINE));
            }
        }
        return e;
    }

    /** 線の描く範囲（形 + 矢じり・太さの分 + ラベル） */
    function edgeExtent(X, e, geo) {
        var CM = CMod(), bnd = CM.edgeBounds(geo);
        if (!bnd) { return null; }
        var sw = CM.EDGE_STROKE_PX[CM.edgeStroke(e).width] || 2, pad = sw * 6;
        var x = { x1: bnd.minX - pad, y1: bnd.minY - pad, x2: bnd.maxX + pad, y2: bnd.maxY + pad };
        var label = edgeLabelText(e);
        if (label) {
            var p = CM.edgeLabelPoint(geo), w = X.measure(label, EDGE_LABEL_PX, 400) + 4;
            grow(x, p.x - w / 2, p.y - EDGE_LABEL_PX - 2, p.x + w / 2, p.y + 4);
        }
        return x;
    }

    function overlaps(a, r) { return !!a && a.x1 <= r.x + r.w && a.x2 >= r.x && a.y1 <= r.y + r.h && a.y2 >= r.y; }

    /** 描く順の item・線（レイヤーごと — 非表示のレイヤーを除く）と範囲 */
    function collect(X, doc) {
        var CM = CMod(), info = CM.layerInfo(doc);
        var geoms = CM.edgeGeometries(doc, { visibleOnly: true });
        var slots = [], bounds = null;
        var slot = function (k) { return slots[k] || (slots[k] = { items: [], edges: [] }); };
        CM.paintOrderedItems(doc).forEach(function (it) {
            if (!it) { return; }
            var li = CM.layerIndexOf(info, it);
            if (info.list[li] && info.list[li].hidden) { return; }
            var ext = itemExtent(X, it);
            if (!ext) { return; }
            bounds = grow(bounds, ext.x1, ext.y1, ext.x2, ext.y2);
            slot(li).items.push({ it: it, ext: ext });
        });
        (doc.edges || []).forEach(function (e) {
            var g = e ? geoms[e.id] : null;
            if (!g) { return; }
            var ext = edgeExtent(X, e, g);
            if (!ext) { return; }
            bounds = grow(bounds, ext.x1, ext.y1, ext.x2, ext.y2);
            slot(CM.layerIndexOf(info, e)).edges.push({ e: e, geo: g, ext: ext });
        });
        return { slots: slots, bounds: bounds };
    }

    function newCtx(o) {
        var CM = CMod();
        var fm = o.fontMetrics;
        var metrics = fm && isFinite(fm.ascent) && isFinite(fm.descent) ? { ascent: fm.ascent, descent: fm.descent, lineGap: isFinite(fm.lineGap) ? fm.lineGap : 0 } : DEFAULT_METRICS;
        return {
            out: [], defs: [], markers: Object.create(null), seq: 0, missing: [], texts: 0, greeked: 0, items: 0, edges: 0,
            prefix: 'p',
            bg: CM.paletteHex(o.background, []) || LIGHT.bg,
            imageHref: typeof o.imageHref === 'function' ? o.imageHref : null,
            linkInfo: o.linkInfo || null,
            fileInfo: o.fileInfo || null,
            msgs: o.messages || {},
            fontFamily: typeof o.fontFamily === 'string' && o.fontFamily ? o.fontFamily : FONT_STACK,
            textRuns: typeof o.textRuns === 'function' ? o.textRuns : null,
            measure: typeof o.measureText === 'function' ? o.measureText : estimateTextWidth,
            metrics: metrics,
            scale: typeof o.scale === 'number' && isFinite(o.scale) && o.scale > 0 ? o.scale : 1
        };
    }

    function isRect(r) {
        return !!r && typeof r === 'object' && [r.x, r.y, r.w, r.h].every(function (v) { return typeof v === 'number' && isFinite(v); }) && r.w > 0 && r.h > 0;
    }

    /**
     * 描く範囲（world px — { x, y, w, h }）を決める: opts.rect（そのまま）> opts.frameId（そのフレームの箱と上の名前 + 余白 pad）> 中身の範囲
     * （見えている item・線・箱の外の文字 + 余白 pad）。返り値 { rect, empty?, frame? } か { error: 'invalid-rect' | 'frame-not-found' |
     * 'not-a-frame' }。見えるものが無い（空のキャンバス・全部が非表示のレイヤー）なら empty: true の小さな範囲
     */
    function previewRegion(doc, opts) {
        if (!doc || typeof doc !== 'object' || !Array.isArray(doc.items)) { return { error: 'invalid-doc' }; }
        return regionOf(doc, opts || {}, newCtx(opts || {}), null);
    }

    /** previewRegion の中身（c = collect の結果 — 中身の範囲を数え直さない。無ければここで数える） */
    function regionOf(doc, o, X, c) {
        var pad = typeof o.pad === 'number' && isFinite(o.pad) && o.pad >= 0 ? o.pad : REGION_PAD;
        if (o.rect !== undefined && o.rect !== null) {
            if (!isRect(o.rect)) { return { error: 'invalid-rect' }; }
            return { rect: { x: o.rect.x, y: o.rect.y, w: o.rect.w, h: o.rect.h } };
        }
        if (o.frameId !== undefined && o.frameId !== null) {
            var fr = CMod().findItem(doc, String(o.frameId));
            if (!fr) { return { error: 'frame-not-found' }; }
            if (fr.type !== 'frame') { return { error: 'not-a-frame' }; }
            var fe = itemExtent(X, fr);
            if (!fe) { return { error: 'frame-not-found' }; }
            var info = CMod().layerInfo(doc), ly = info.list[CMod().layerIndexOf(info, fr)];
            return { rect: { x: Math.floor(fe.x1) - pad, y: Math.floor(fe.y1) - pad, w: Math.ceil(fe.x2) - Math.floor(fe.x1) + 2 * pad, h: Math.ceil(fe.y2) - Math.floor(fe.y1) + 2 * pad },
                frame: { id: fr.id, hidden: !!(ly && ly.hidden) } };
        }
        if (!c) { c = collect(X, doc); }
        if (!c.bounds) { return { rect: { x: 0, y: 0, w: EMPTY_SIZE.w, h: EMPTY_SIZE.h }, empty: true }; }
        var b = c.bounds;
        var x0 = Math.floor(b.x1) - pad, y0 = Math.floor(b.y1) - pad;
        return { rect: { x: x0, y: y0, w: Math.max(1, Math.ceil(b.x2) + pad - x0), h: Math.max(1, Math.ceil(b.y2) + pad - y0) } };
    }

    /**
     * キャンバスの中身（正典 CanvasModel.parseCanvas の canvas）の絵の SVG の文字。
     * @param {object} doc canvas
     * @param {object} [opts] {
     *   rect: 描く範囲 { x, y, w, h }（world px — 無ければ previewRegion: frameId / 中身の範囲）, frameId, pad,
     *   scale: 1 world px の画素の数（既定 1 — width / height = 範囲 × scale）,
     *   imageHref(src) → base64 の画像の data URL | null（無い・読めない画像は枠と文字で描いて missingImages に入れる）,
     *   linkInfo: { url → { kind, title, excerpt, missing } }（無い url は種類と URL だけ — 題を引けない）, fileInfo: { src → { missing, size } },
     *   messages: webview の i18n の表（canvas* — 画像を表示できません・見つかりません など）, background: 地の色（#hex — 既定は canvas の地の色）,
     *   fontFamily: 文字の font-family（既定は tokens.css の --fr-font-sans）, fontMetrics: { ascent, descent }（字の大きさに対する割合 — 行の基準線）,
     *   textRuns(text, px, weight) → [{ text, family, width }]（書体ごとの塊と幅 — 渡せばその書体の名前で塊ごとに並べる）,
     *   measureText(text, px, weight) → 幅（折り返しの見積もり — 既定 estimateTextWidth） }
     * @returns {{ svg, rect, width, height, scale, empty, items, edges, texts, greekedTexts（読めない大きさなので帯で描いた行の数）, missingImages: string[],
     *   frame?: { id, hidden } } | { error }}
     */
    function renderSvg(doc, opts) {
        var CM = CMod();
        if (!doc || typeof doc !== 'object' || !Array.isArray(doc.items)) { return { error: 'invalid-doc' }; }
        var o = opts || {};
        var X = newCtx(o);
        var c = collect(X, doc);
        var region = regionOf(doc, o, X, c);
        if (region.error) { return { error: region.error }; }
        var rect = region.rect;
        var scale = typeof o.scale === 'number' && isFinite(o.scale) && o.scale > 0 ? o.scale : 1;
        c.slots.forEach(function (L) {
            if (!L) { return; }
            L.items.forEach(function (p) {
                if (!overlaps(p.ext, rect)) { return; }
                X.items++;
                var b = finiteBox(p.it);
                drawItem(X, Object.assign({}, p.it, { x: b.x, y: b.y, w: b.w, h: b.h }));
            });
            L.edges.forEach(function (p) { if (overlaps(p.ext, rect)) { drawEdge(X, p.e, p.geo); } });
        });
        var width = Math.max(1, Math.round(rect.w * scale)), height = Math.max(1, Math.round(rect.h * scale));
        var vb = num(rect.x) + ' ' + num(rect.y) + ' ' + num(rect.w) + ' ' + num(rect.h);
        var svg = '<svg xmlns="' + SVG_NS + '" xmlns:xlink="http://www.w3.org/1999/xlink" version="1.1" width="' + width + '" height="' + height + '" viewBox="' + vb + '">' +
            (X.defs.length ? '<defs>' + X.defs.join('') + '</defs>' : '') +
            '<rect x="' + num(rect.x) + '" y="' + num(rect.y) + '" width="' + num(rect.w) + '" height="' + num(rect.h) + '" fill="' + X.bg + '"/>' +
            X.out.join('') + '</svg>';
        var seen = Object.create(null), missing = [];
        X.missing.forEach(function (s) { var k = String(s); if (!seen[k]) { seen[k] = true; missing.push(k); } });
        var out = { svg: svg, rect: rect, width: width, height: height, scale: scale, empty: !!region.empty, items: X.items, edges: X.edges, texts: X.texts,
            greekedTexts: X.greeked, missingImages: missing };
        if (region.frame) { out.frame = region.frame; }
        return out;
    }

    /**
     * 範囲 rect（world px）に描く item（見えるレイヤー・範囲に掛かるもの — renderSvg と同じ選び方）が使う、読む物の一覧（重複なし・並び順）:
     * images = 画像の src とフレームの角のアイコンの src・links = リンクカードの URL・files = ファイルのカードの src。呼ぶ側はこれだけを読む
     * （範囲の外の画像を読まない）
     */
    function regionAssets(doc, rect, opts) {
        var out = { images: [], links: [], files: [] };
        if (!doc || typeof doc !== 'object' || !Array.isArray(doc.items) || !isRect(rect)) { return out; }
        var CM = CMod(), X = newCtx(opts || {}), c = collect(X, doc), seen = Object.create(null);
        var add = function (list, kind, v) {
            if (typeof v !== 'string' || !v || seen[kind + '\n' + v]) { return; }
            seen[kind + '\n' + v] = true;
            list.push(v);
        };
        c.slots.forEach(function (L) {
            if (!L) { return; }
            L.items.forEach(function (p) {
                if (!overlaps(p.ext, rect)) { return; }
                var it = p.it;
                if (it.type === 'image') { add(out.images, 'i', it.src); }
                if (it.type === 'frame') { var st = CM.frameStyle(it); if (st.icon) { add(out.images, 'i', st.icon.src); } }
                if (it.type === 'link') { add(out.links, 'l', it.link); }
                if (it.type === 'file') { add(out.files, 'f', it.src); }
            });
        });
        return out;
    }

    return {
        LIGHT: Object.assign({}, LIGHT),
        FONT_STACK: FONT_STACK,
        REGION_PAD: REGION_PAD,
        estimateTextWidth: estimateTextWidth,
        regionAssets: regionAssets,
        wrapLines: function (text, maxW, px, weight, measure) {
            return wrapLines({ measure: typeof measure === 'function' ? measure : estimateTextWidth }, text, maxW, { px: px, weight: weight || 400 });
        },
        previewRegion: previewRegion,
        renderSvg: renderSvg
    };
});
