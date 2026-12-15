// canvas-text-metrics — キャンバスの文字の幅・折り返し・文字が描かれる所の見積もり（spec 20261215-2337-canvas-diagram D6 / D8 / ADR-0023）
//
// 正典: 図を並べる（canvas-diagram.js — 文字に合わせた大きさ）・確かめる（canvas-diagram-check.js — はみ出し・重なり）が同じ見積もりを使う。
// AI 用の絵（canvas-svg-render.js の estimateTextWidth・wrapLines — 字の幅と折り返し）・あとで足す画面の「整える」も同じものを使う（写しを作らない —
// 並べた大きさと絵の折り返しがずれない）。DOM に頼らない（MCP の bundle・webview の両方で動く）。
//
// - 字の幅: 日本語・中国語・韓国語の字・全角の記号は 1 字分（字の大きさ px）。英数字・記号（0x20〜0x7E）は字ごとの幅の表 CHAR_EM（1em あたり）。
//   表は 2026-12-16 に Chromium（headless）の DOM で、画面で使う大きさで測った値: 画面の字（canvas.css の --fr-font-sans — macOS は -apple-system）と
//   Arial（Windows の Segoe UI・Linux の Noto Sans の代わり — どの OS でもはみ出さないよう、字ごとに広い方）。全体に SAFETY を掛ける（少し広めに見積もる —
//   実際より狭く見積もると画面ではみ出す）。太字（600 — フレームの名前・クラスの名前）は CHAR_EM_BOLD。ほかの字（アクセントの付いた字など）は
//   OTHER_EM、絵文字（絵文字の並び・肌の色・旗も 1 つ — 書記素）は EMOJI_EM
// - 折り返し: 画面の .canvas-item-text と同じ white-space: pre-wrap・overflow-wrap: anywhere（改行で段落・空白の後・全角の字と半角カナの間・語の
//   途中のハイフンの後で折る・行の終わりの空白は数えない・1 語が入らなければ字の途中（書記素の境）で折る）。行の始めに来ない記号（、。」など）は
//   前の字に付け、開きの括弧は次の字に付ける。2026-12-16 に Chromium の DOM の折り返しと比べた（見積もりの行の数 ≥ 画面 — 試験 DGM-AC-1・DGM-AC-3）
// - 文字が描かれる所: item の種類ごとの文字の箱（canvas.css の字の大きさ・余白 — test/unit/canvas-diagram.spec.ts が本物の画面の値と比べる）・
//   図形の形ごとの文字の入れ物（正典 canvas-model の shapeGeometry — 画面も AI 用の絵も同じ関数）・フレームの名前（枠の上）・アイコンの名前
//   （箱の下）・線のラベル（正典 canvas-model の edgeLabelPoint）
//
// 🔴 canvas.css の文字の大きさ・余白を変えたら、ここの FONT・余白も変える（試験が落ちる）。

(function () {
    'use strict';

    /**
     * 0x20〜0x7E の字の幅（1em あたり — ふつうの太さ 400）。2026-12-16 に Chromium の DOM で、画面で使う大きさ（12・13・14・16px — macOS の字は
     * 大きさで字の形が変わるので、大きな字では測らない）の字の並びの幅を測った値の大きい方（画面の字と Arial）
     */
    var CHAR_EM = [
        0.282, 0.312, 0.478, 0.63, 0.63, 0.926, 0.712, 0.297, 0.382, 0.382, 0.472, 0.63, 0.297, 0.472, 0.297, 0.305,
        0.63, 0.486, 0.604, 0.627, 0.644, 0.619, 0.637, 0.588, 0.639, 0.637, 0.297, 0.297, 0.63, 0.63, 0.63, 0.557,
        1.016, 0.674, 0.668, 0.723, 0.727, 0.668, 0.611, 0.778, 0.743, 0.278, 0.539, 0.668, 0.568, 0.875, 0.743, 0.778,
        0.668, 0.778, 0.723, 0.668, 0.634, 0.738, 0.674, 0.968, 0.679, 0.668, 0.662, 0.382, 0.305, 0.382, 0.63, 0.557,
        0.5, 0.557, 0.615, 0.56, 0.615, 0.572, 0.362, 0.61, 0.589, 0.248, 0.247, 0.543, 0.253, 0.871, 0.584, 0.591,
        0.611, 0.61, 0.391, 0.515, 0.364, 0.584, 0.542, 0.775, 0.525, 0.543, 0.54, 0.382, 0.26, 0.382, 0.63
    ];
    /** 0x20〜0x7E の字の幅（太字 600 — フレームの名前・クラスの名前。測り方は CHAR_EM と同じ） */
    var CHAR_EM_BOLD = [
        0.278, 0.342, 0.539, 0.658, 0.658, 1, 0.734, 0.331, 0.414, 0.414, 0.481, 0.658, 0.331, 0.481, 0.331, 0.325,
        0.667, 0.504, 0.63, 0.655, 0.673, 0.649, 0.668, 0.612, 0.676, 0.668, 0.334, 0.334, 0.658, 0.658, 0.658, 0.611,
        0.976, 0.723, 0.723, 0.733, 0.741, 0.668, 0.611, 0.778, 0.77, 0.302, 0.581, 0.723, 0.611, 0.896, 0.76, 0.782,
        0.668, 0.782, 0.723, 0.668, 0.652, 0.753, 0.706, 0.996, 0.713, 0.691, 0.671, 0.414, 0.325, 0.414, 0.658, 0.576,
        0.5, 0.578, 0.64, 0.579, 0.64, 0.591, 0.396, 0.634, 0.618, 0.278, 0.278, 0.583, 0.281, 0.912, 0.613, 0.611,
        0.635, 0.635, 0.424, 0.557, 0.4, 0.613, 0.57, 0.823, 0.563, 0.58, 0.558, 0.414, 0.286, 0.414, 0.658
    ];
    /**
     * 記号・ラテン文字の補い・ギリシャ文字・キリル文字の字の幅（1em あたり）: 2026-12-16 に Chromium の DOM で画面の字（.canvas-item-text — macOS は
     * -apple-system と、字の無い記号は和文の代わりの字ヒラギノ）を 12・13・14・16px・太さ 400 / 600 で 1 字ずつ測った大きい方を 1/32em で切り上げた値。
     * [最初の字, 字ごとの幅の並び（SYMBOL_EM_ALPHA の 1 字 = その番号 / 32 em）]。① ※ → ● ■ ★ ◆ — ℃ ✓ などは和文の字と同じくらいの幅で描かれる
     * （前は表に無い字の幅 OTHER_EM 0.62 — 26〜45% 狭く見積もっていた: 2026-12-16 の見直し 13）
     */
    var SYMBOL_EM_ALPHA = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
    var SYMBOL_EM_RANGES = [
        [0x00a0, 'JLWWWWKVQdOWWAXQQWMNQVVLQKPWcdfSXXXXXXgYUUUUKKKKZZZZZZZWZZZZZXWWTTTTTTeTTTTTJJJJUUUUUUUWUUUUUTVT'],
        [0x0370, 'OLVRIJYTggFSSSLLggggQQYLZePgcgceLXWTXUWZaKXXdZWZZWgWVXdXcaKXVSVLTVVSTSQVULUTVSQUXUSVSTZTYaLTUTaTggWeWgfSbVXgTQTSWbgdXUXUWWVUYTRPSUSJZRRWUYbZXYYY'],
        [0x0400, 'UUaTYWKKTklbXZWZYWXTaUiVZZXYdZaZWYWWdYaYhiZfWYiXTVTQWUbSVVTUaVUUVTRTaTVUcdUaSTcTUUVQTSKKKddVTVTUfXaUhYYShagajbVSbYaUZUaUrmbVfXfXWQVAAAAAAAaVWSWVTQURXUjcVSYUZWYUaVcVibkfgbYTWRXTXTYUeYYUZVYVdYdYKibWTZVZVbVYUebKYTYTgeUUZUZUibVSVTZVZVaUaUaUYTWTWTWTYUTQfaUSYTYT'],
        [0x2010, 'QQWUdgQLLLLJRRRQRRQQLgdLJJAAAAAFuuLRXLUcUPPggSQUgUeQILLgggUSSSNLggdXUaakaagaagL'],
        [0x2070, 'NHggNNNMNNMMMKKPNKMNNNNMNNMMMKKgOOPOJPOHWPPNKggg'],
        [0x20a0, 'SWWWWWWWieZWWWWmgWWWWWWfWWWgWWZWg'],
        [0x2100, 'eeYnWfgVVjgdVYRVSUXgbUnXUWZYYUXXdgdXURabRJXXXWZQUWUdSYUPTWZgXSRTUZUUXTQQRMYYacPm'],
        [0x2150, 'dendgdgghehehhdbKSbdXdmudXdlTYYdJRZYTYfnYTYfJTVejapYTVTgghgggggg'],
        [0x2190, 'eaeagSaaaaeeUUUUUUUUUUUUUhhUUUgUcccccgccggbbcUUUcUUUglgUUUUggdUcgcgcgUUUUUUUUUYYccccggghgggUUUUUcUUUUgUUUUUUUUUU'],
        [0x2200, 'aQVaSeXXWWVWTRRabVWWUGXWWWYYYWeWWUUIQWWWWWWTVcNemUVUWWLTTTTSWWSTNWTWWWVUWWUWSUUTSVWVZZTUTUUVVTTTWWWTWWWWUTWWMSWWWWWWTTWWSTTTUTTTUTWWWWWWWVWWTTUVVVVUUfffeZYXffeZeXZZZWLLUYUZZZcbVVYYXXYYUWQXXWYWWWVVgWPVZYYYYTVVVVTTSUUUffWWVVWWWVWWWWWWYXYZZZOeefVTRTTRTVVTRTRR'],
        [0x2300, 'WUUdUdWgUUUUUUUUUUgUcUeWeUqqUUUUUUccagheUgghWkYRcfVVYUXUUUUUUgUSSUUUUWWUUUXUUUXWUXUUUXWUUUUUUSUUUXUUUUSTUUKUUUUUUWWUUUUUUUUXSLcKUUUUeWdggUUfYhVYYYYYZUOTTZZgggggggggggggggggggUgggccbbbWJJSSSSgggggggggggggggWifUSSShhfgggggbbbbbbfWliTVYqqqqhhcqZZqRRQQVVVffKcY'],
        [0x2400, 'bcaZbccZRSQTPRTMaZcccdbadTaZQSRSRaTgSVNggggggggggggggggggggggggg'],
        [0x2460, 'fffffffffgggggggggfggggggggggggggggggggggggggggggeeeeeeeeeeeggggggggggggggggggggggggggffffffffffffffffffffffffffggggggggggggggggggggggggggfggggggggfgggggggggggf'],
        [0x2500, 'ggKgggggggggggggggggggggggggggggggggggggggggggggggggggggggggggggggggggggggggUUUUgeeeeeeeeeeeeegeegeeeeeeeegeeggggggggUUUUUUUUUUU'],
        [0x2580, 'UgggggggggggggggUcceggUUUUUUUUUU'],
        [0x25a0, 'eegcccccccggUcUUUgZaQcabQcdUZaQcabQcUUggcgUfgUgfggggUUUUUUUUUUUUUUggggQUUUUUUUUgUUUUUUUUUUUggqqU'],
        [0x2600, 'ggggUiiUUeUUUUgcbeeUqqggUUUUggggUUUUUUUUUUUUaUUcdccddeeeUYYYUUeUgUgUUUUUqqqqqqqqqqqqUUUUUUUUUUUUdgaddgaegggggPQRUUggggggggggggUqUUUUUUUUUUUUdccdUUUqUUUUUUUUUdVVgqdddVYeSeggWZikUUXRRRXRPVWXVqgbYYYYqqaXaYYgXhqZcaZYqYZZXXbZZbbpZZXVaaaaZbqeaYcYedqqkqbZYqqYaqbW'],
        [0x2700, 'gggggqUUhUqqqqeeefgdcZZbWZgZZQSSTXaaaaaaqbabbbbbeYYYaaXZZaZXXWXggaaXWXXaaXaaqcqZZZZqqqgqFJOUUhhggYSSeWZZNNLLJJRROOIILLfffffffffgfffffffffafffffffffadqqqYeYeeeebcgeebeePdbbccXXcqcZfZcZdfdbcegeq'],
        [0x27c0, 'SfXTTUUUeeLcLcggYUUSSddkXXcciccNSXddffOOMMPPPPJJ'],
        [0x27f0, 'VVWWjjjjjjljjjji'],
        [0x2900, 'aaWWaaWWOOSSYYYYcbaaWZbbeXXYYccddSSRRRRSSSSSSSSSSSSWbbeeLcUUUUSSSSWWWWWYZOZZOOZKZKXXOOXXOOXXOOXXOOccccWWWWWWWWSSaWWWWWRYRaaaPPRR'],
        [0x2980, 'MWLMMPPLLNNKKKKKKMMWWXXVVIJUTTWSUUSSSSZZUUUUUUUUXXXXXcXXYXXXXXXgXXccYYYYYaYYYfVZZWWWVVZZJJOOVVVWYVWWWWXVYYXQddUUXXXXbLTRRRggSSQQ'],
        [0x2a00, 'dddSSUUZZWcVxUUUWYWWXWUWUUUVUWNLaLSSSSSVVSSSSZZPRSRaXXdddYYYRRLUSSSSSSNNSSRRYYUUYUUVVZZVVUVVYYUUUSUUWWSSSSSSSSQSSSSScgvSUWWRRSSSSSSSSSSSTSSSSSSSSSSSSSSSSSSSSSSSSWWaSeUUUURRSSSSSSSSSSSSSSSddTTPPPPPPPPSSSSPPffTTTTPPPPccUUUUUNXXXWWWbWXXXXXRRLKKKNSMQIggSSQMOKK'],
        [0x2b00, 'UUUUXgggUUUUXRXXXXUUUUUUUUgqqIIeXWWZoggSSgMMccUUffo0fffvfffffffffffffffffffffgggqbXddqggfgggggggggggggggggggggggggggggggggggggggggggggggggggggggnngggggggggggggggggggggggggggggggggggggggggggggggggggggggggggggggggggggggggggggggggggggggggggggggggggggggggggggg']
    ];
    var symbolRanges = null;
    /** 表の字の幅（1em あたり — 表に無い字は null） */
    function symbolEm(cp) {
        if (cp < 0x00a0 || cp > 0x2bff) { return null; }
        if (!symbolRanges) {
            symbolRanges = SYMBOL_EM_RANGES.map(function (r) { return { a: r[0], b: r[0] + r[1].length - 1, s: r[1] }; });
        }
        for (var i = 0; i < symbolRanges.length; i++) {
            var r = symbolRanges[i];
            if (cp >= r.a && cp <= r.b) { return SYMBOL_EM_ALPHA.indexOf(r.s.charAt(cp - r.a)) / 32; }
        }
        return null;
    }
    /** 全角の字（日本語・中国語・韓国語・全角の記号）の幅 */
    var WIDE_EM = 1;
    /** 絵文字など（surrogate の対）の幅 */
    var EMOJI_EM = 1.25;
    /** 表に無いほかの字（アクセントの付いた字・ギリシャ文字など）の幅（表の小文字より少し広め） */
    var OTHER_EM = 0.62;
    /** 見積もりに掛ける余裕（OS・字の違いで、画面の字が見積もりより広くならないように） */
    var SAFETY = 1.04;

    /** 行の始めに来ない字（前の字に付ける — 閉じ括弧・句読点・小さいかな・長音・ハイフン・半角カナの句読点と濁点。画面の折り返しの禁則と同じ向き） */
    var NO_LINE_START = '、。，．・：；？！ー－…‥〜～」』）］｝〉》】〕〙〗〟’”ゝゞヽヾ々〻゠ぁぃぅぇぉっゃゅょゎゕゖァィゥェォッャュョヮヵヶㇰㇱㇲㇳㇴㇵㇶㇷㇸㇹㇺㇻㇼㇽㇾㇿ％%).,:;!?]}>»‐–-｡､･｣ｧｨｩｪｫｬｭｮｯｰﾞﾟ';
    /** 行の終わりに来ない字（開きの括弧 — 次の字に付ける。全角の括弧の前では折れる・ASCII の括弧は語の中） */
    var NO_LINE_END = '「『（［｛〈《【〔〘〖〝‘“｢([{<«';

    // ── 画面の文字の決まり（canvas.css — .canvas-item-text とその種類ごとの値）──

    /** 文字の行の高さ（.canvas-item-text の line-height: 1.4） */
    var LINE_HEIGHT = 1.4;
    /**
     * 種類ごとの文字（px・太字か）: 付箋・図形 14px / テキスト 16px / フレームの名前 13px 太字（枠の上・折り返さない）/ クラスの名前 13px 太字・
     * 区画 13px / 図形の下・横の名前（開始・終了・同期バー・実行中の箱）12px / アイコンの名前 12px（行の高さ 16px・折り返さない）/ 線のラベル 12px
     */
    var FONT = {
        sticky: { px: 14 },
        shape: { px: 14 },
        text: { px: 16 },
        frameLabel: { px: 13, bold: true },
        className: { px: 13, bold: true },
        classSection: { px: 13 },
        shapeCaption: { px: 12 },
        iconLabel: { px: 12, lineHeight: 16 },
        edgeLabel: { px: 12 }
    };
    /** 付箋の内側の余白（.canvas-item--sticky の padding）・テキストの余白（.canvas-item--text）・生存線の名前の左右（.canvas-shape-label--lifeline） */
    var STICKY_PAD = 12;
    var TEXT_PAD = 4;
    var LIFELINE_LABEL_PAD = 6;
    /** フレームの名前: 枠の上の 1 行（.canvas-frame-label — bottom: 100%・margin-bottom 4px・padding 0 2px） */
    var FRAME_LABEL_GAP = 4;
    var FRAME_LABEL_PAD_X = 2;
    /** クラスの区画（.canvas-class-section — 名前は padding 6px 8px・ほかは 4px 8px と上の線 1.5px。属性と操作は残りを半分ずつ — flex: 1 1 0） */
    var CLASS_NAME_PAD = { x: 8, y: 6 };
    var CLASS_SECTION_PAD = { x: 8, y: 4 };
    var CLASS_SECTION_RULE = 1.5;
    /** アイコンの名前: 箱の下 4px（.canvas-icon-label の margin-top） */
    var ICON_LABEL_GAP = 4;
    /** 線のラベルの縁取り 4px（canvas.css の .canvas-edge-label の stroke-width — 半分ずつ外へ）。基準線の高さは正典 canvas-model の edgeLabelPoint */
    var EDGE_LABEL_HALO = 2;

    /** 正典 canvas-model（図形の形と文字の入れ物 shapeGeometry・線のラベルの点 edgeLabelPoint・生存線の名前の箱 LIFELINE_HEAD）— 使うときに読む */
    var cmCache = null;
    function CMx() {
        if (cmCache) { return cmCache; }
        // eslint-disable-next-line no-undef
        cmCache = typeof module !== 'undefined' && module.exports ? require('./canvas-model.js') : (typeof window !== 'undefined' ? window.CanvasModel : null);
        return cmCache;
    }

    // ── 字の幅 ──

    /** 全角の字か（漢字・かな・ハングル・全角の記号・CJK の記号と句読点 — 字の大きさと同じ幅） */
    function isWideCode(c) {
        return (c >= 0x1100 && c <= 0x115f) || (c >= 0x2e80 && c <= 0x303e) || (c >= 0x3041 && c <= 0x33ff) || (c >= 0x3400 && c <= 0x4dbf) ||
            (c >= 0x4e00 && c <= 0x9fff) || (c >= 0xa000 && c <= 0xa4cf) || (c >= 0xac00 && c <= 0xd7a3) || (c >= 0xf900 && c <= 0xfaff) ||
            (c >= 0xfe30 && c <= 0xfe4f) || (c >= 0xff00 && c <= 0xff60) || (c >= 0xffe0 && c <= 0xffe6);
    }

    /** 半角カナ・半角の句読点（U+FF61〜U+FF9F — 幅は表に無い字の幅。全角の字と同じく字の間で折れる） */
    function isHalfwidthKana(c) { return c >= 0xff61 && c <= 0xff9f; }

    /** 1 字（code point）の幅（1em あたり） */
    function charEm(cp, bold) {
        if (cp >= 0x20 && cp <= 0x7e) { return (bold ? CHAR_EM_BOLD : CHAR_EM)[cp - 0x20]; }
        if (cp === 0x09) { return (bold ? CHAR_EM_BOLD : CHAR_EM)[0] * 4; }
        if (cp > 0xffff) { return EMOJI_EM; }
        if (isWideCode(cp)) { return WIDE_EM; }
        // 幅の無い字（幅の無い空白・つなぎ・異体字の選び）・合わせる記号
        if ((cp >= 0x200b && cp <= 0x200d) || cp === 0xfeff || (cp >= 0xfe00 && cp <= 0xfe0f) || (cp >= 0x0300 && cp <= 0x036f)) { return 0; }
        var se = symbolEm(cp);
        if (se !== null) { return se; }
        return OTHER_EM;
    }

    /** 文字の並び（code point の配列） */
    function codePoints(s) {
        var out = [];
        var str = String(s === undefined || s === null ? '' : s);
        for (var i = 0; i < str.length; i++) {
            var c = str.charCodeAt(i);
            if (c >= 0xd800 && c <= 0xdbff && i + 1 < str.length) {
                var d = str.charCodeAt(i + 1);
                if (d >= 0xdc00 && d <= 0xdfff) { out.push(((c - 0xd800) << 10) + (d - 0xdc00) + 0x10000); i++; continue; }
            }
            out.push(c);
        }
        return out;
    }

    /** 書記素の並び（正典 canvas-model の graphemeSpans — 絵文字の並び・肌の色・旗・結合文字・半角カナの濁点を割らない。無ければ code point ごと） */
    function graphemes(s) {
        var str = String(s === undefined || s === null ? '' : s);
        var cm = CMx();
        if (cm && typeof cm.graphemeSpans === 'function') { return cm.graphemeSpans(str).map(function (g) { return g.s; }); }
        return codePoints(str).map(function (cp) { return String.fromCodePoint(cp); });
    }

    /** 書記素で数える字（絵文字の並び・異体字の選び・キーキャップ — これがあるときだけ書記素で分ける。ほかは字ごとの方が速い） */
    var CLUSTERED = /[\ud800-\udfff\u200d\ufe0e\ufe0f\u20e3]/;

    /** 1 つの書記素の幅（1em あたり）: 絵文字の並び（ZWJ・肌の色・旗・キーキャップ・絵文字の異体字）は絵文字 1 つの幅 */
    function graphemeEm(g, bold) {
        var cps = codePoints(g);
        if (cps.length > 1 && (cps[0] > 0xffff || cps.indexOf(0xfe0f) >= 0 || cps.indexOf(0x20e3) >= 0 || cps.indexOf(0x200d) >= 0)) { return EMOJI_EM; }
        var em = 0;
        for (var i = 0; i < cps.length; i++) { if (cps[i] !== 0x0a && cps[i] !== 0x0d) { em += charEm(cps[i], bold); } }
        return em;
    }

    /** 1 行の文字の幅（world px — 字の大きさ px・太字か。改行は数えない）。AI 用の絵（canvas-svg-render の estimateTextWidth）も同じ関数 */
    function textWidth(s, px, bold) {
        var str = String(s === undefined || s === null ? '' : s), em = 0;
        if (CLUSTERED.test(str)) {
            var gs = graphemes(str);
            for (var i = 0; i < gs.length; i++) { em += graphemeEm(gs[i], bold); }
        } else {
            for (var j = 0; j < str.length; j++) { var c = str.charCodeAt(j); if (c !== 0x0a && c !== 0x0d) { em += charEm(c, bold); } }
        }
        return em * px * SAFETY;
    }

    // ── 折り返し（white-space: pre-wrap・overflow-wrap: anywhere — 図を並べる側も AI 用の絵も同じ関数）──

    /** 空白か（折り返せる所 — 空白の後。ノーブレークスペース U+00A0・U+2007・U+202F は語の一部。幅の無い空白 U+200B も折れる所） */
    function isSpace(cp) {
        return cp === 0x20 || cp === 0x09 || cp === 0x3000 || cp === 0x1680 || (cp >= 0x2000 && cp <= 0x2006) || (cp >= 0x2008 && cp <= 0x200b) || cp === 0x205f;
    }

    /** ハイフン（この後で折れる — "1.2.3-beta" → "1.2.3-" / "beta"。語の頭のハイフン "-5" では折らない。U+2011 の折れないハイフンは語の一部） */
    function isHyphen(cp) { return cp === 0x2d || cp === 0x2010 || cp === 0x2013; }

    /**
     * 段落（改行の無い文字）を折り返せる塊に分ける（書記素ごと。画面の折り返しより折れる所を少なめに — 行の数を少なく見積もらない）:
     *  - 空白の並び（その後で折れる）
     *  - 語（全角でない字の並び — ASCII の記号も語の中。"func(x)" の中では折らない。語の途中のハイフンの後では折れる）
     *  - 全角の字・半角カナ・絵文字 1 つ（前後で折れる）。全角の開きの括弧（NO_LINE_END）は次の字と 1 つの塊にする（前では折れる）
     *  - 行の始めに来ない字（、。」・小さいかな・閉じ括弧・句読点・ハイフンなど — NO_LINE_START）は前の塊（空白でない）に付ける
     * [{ text, space（空白の塊か） }]
     */
    function tokens(para) {
        var gs = graphemes(para), out = [], cur = null;
        var flush = function () { if (cur && cur.text) { out.push(cur); } cur = null; };
        for (var i = 0; i < gs.length; i++) {
            var g = gs[i], cp = g.codePointAt(0), ch = String.fromCodePoint(cp);
            if (isSpace(cp) && g.length === 1) {
                if (cur && !cur.space) { flush(); }
                if (!cur) { cur = { text: '', space: true }; }
                cur.text += g;
                continue;
            }
            if (cur && cur.space) { flush(); }
            var wide = isWideCode(cp) || cp > 0xffff || isHalfwidthKana(cp);
            if (NO_LINE_START.indexOf(ch) >= 0) {
                // 前の塊（空白でない）に付ける。無ければ（段落の始め・空白の後）新しい塊
                var to = cur || (out.length && !out[out.length - 1].space ? out[out.length - 1] : null);
                if (to) {
                    to.text += g;
                    if (wide) { to.kind = 'wide'; }
                    to.hy = isHyphen(cp);
                    continue;
                }
                cur = { text: g, space: false, kind: wide ? 'wide' : 'word', hy: false };
                continue;
            }
            if (wide && NO_LINE_END.indexOf(ch) >= 0) {
                // 開きの括弧: ここで折れる（前の塊を閉じる）・次の字は同じ塊に付く
                if (!(cur && cur.kind === 'open')) { flush(); cur = { text: '', space: false, kind: 'open' }; }
                cur.text += g;
                continue;
            }
            if (wide) {
                // 全角の字: 前の塊（開きの括弧なら付ける）と分け、この字で 1 つの塊
                if (!(cur && cur.kind === 'open')) { flush(); cur = { text: '', space: false }; }
                cur.text += g; cur.kind = 'wide'; cur.hy = false;
                continue;
            }
            // 全角でない字: 語の続き（前が全角の字の塊・語の途中のハイフンの後なら、ここで折れる — 新しい語）
            if (cur && (cur.kind === 'wide' || (cur.hy && !isHyphen(cp)))) { flush(); }
            if (!cur) { cur = { text: '', space: false, kind: 'word' }; }
            cur.hy = isHyphen(cp) && cur.text !== '' && cur.kind !== 'open';
            cur.text += g;
            if (cur.kind === 'open') { cur.kind = 'word'; }
        }
        flush();
        return out;
    }

    /**
     * 1 つの塊を幅 maxW で字の途中（書記素の境）で折る（overflow-wrap: anywhere — 1 語が入らないとき）。行の並び [{ text, w }]。
     * custom（measure を渡した）なら行の幅はそのつど行の文字を測る（字の組み合わせで幅の変わる測り方）
     */
    function splitToken(text, maxW, width, custom) {
        var gs = graphemes(text), lines = [], line = '', w = 0;
        for (var i = 0; i < gs.length; i++) {
            var nw = custom ? width(line + gs[i]) : w + width(gs[i]);
            if (line && nw > maxW + 1e-6) { lines.push({ text: line, w: w }); line = ''; nw = width(gs[i]); }
            line += gs[i]; w = nw;
        }
        if (line) { lines.push({ text: line, w: w }); }
        return lines;
    }

    /**
     * 文字を幅 maxW（px — 0 以下・Infinity・無いなら折り返さない）で折り返した行（画面の pre-wrap・overflow-wrap: anywhere と同じ考え）。
     * [{ text, w（行の終わりの空白を除いた幅） }]。空の文字は 1 行（空）。図を並べる側（文字に合わせた大きさ・check のはみ出し）と AI 用の絵
     * （canvas-svg-render の wrapLines）が同じ関数で折る。opts: measure(text) → 幅（px — 1 行の文字の幅の測り方を替える。既定 textWidth）・
     * maxLines（その行の数で止める）
     */
    function wrapLines(text, maxW, px, bold, opts) {
        var o = opts || {};
        var custom = typeof o.measure === 'function';
        var width = custom ? o.measure : function (s) { return textWidth(s, px, bold); };
        var maxLines = typeof o.maxLines === 'number' && o.maxLines > 0 ? o.maxLines : Infinity;
        var paras = String(text === undefined || text === null ? '' : text).replace(/\r\n?/g, '\n').split('\n');
        var out = [];
        var limit = typeof maxW === 'number' && maxW > 0 ? maxW : Infinity;
        for (var p = 0; p < paras.length && out.length < maxLines; p++) {
            var toks = tokens(paras[p]);
            // trail = 行の終わりの空白の幅（pre-wrap では行の終わりの空白ははみ出しても折らない — 数えない）。段落の始めの空白は幅を取る
            var line = '', w = 0, trail = 0, start = true;
            for (var t = 0; t < toks.length && out.length < maxLines; t++) {
                var tk = toks[t], tw = width(tk.text);
                if (tk.space) {
                    if (start && !line) { line = tk.text; w = tw; continue; }
                    if (line) { line += tk.text; trail += tw; }
                    continue;
                }
                start = false;
                if (line && w + trail + tw > limit + 1e-6) { out.push({ text: line, w: w }); line = ''; w = 0; trail = 0; }
                if (!line && tw > limit + 1e-6) {
                    var parts = splitToken(tk.text, limit, width, custom);
                    for (var k = 0; k < parts.length - 1 && out.length < maxLines; k++) { out.push(parts[k]); }
                    line = parts[parts.length - 1].text; w = parts[parts.length - 1].w; trail = 0;
                    continue;
                }
                w = custom ? width(line + tk.text) : w + trail + tw;
                trail = 0;
                line += tk.text;
            }
            if (out.length < maxLines) { out.push({ text: line, w: w }); }
        }
        return out;
    }

    /**
     * 文字の塊の大きさ: { width（いちばん長い行の幅）, height（行の数 × 行の高さ）, lines（行の数）, lineTexts }。opts: px・lineHeight（px。
     * 省けば px × 1.4）・maxWidth（折り返す幅 — 省けば折り返さない）・bold
     */
    function measureText(text, opts) {
        var o = opts || {};
        var px = o.px || 14;
        var lh = o.lineHeight || px * LINE_HEIGHT;
        var lines = wrapLines(text, o.wrap === false ? 0 : o.maxWidth, px, !!o.bold);
        var width = 0;
        lines.forEach(function (l) { if (l.w > width) { width = l.w; } });
        return { width: width, height: lines.length * lh, lines: lines.length, lineTexts: lines.map(function (l) { return l.text; }), lineHeight: lh };
    }

    // ── 図形の文字の箱（正典 canvas-model の shapeGeometry の text — 箱からの余白。null の辺は auto）──

    /**
     * 図形の形 shape・大きさ w × h の文字の入れ物の余白 { l, t, r, b, label }（正典 canvas-model の shapeGeometry(shape, w, h).text・label — 画面・
     * AI 用の絵と同じ関数。写さない）。label: inside（真ん中）/ note（左上から）/ class（3 つの区画）/ lifeline（名前の箱）/ below（箱の下の外）/
     * beside（右の外）
     */
    function shapeTextInsets(shape, w, h) {
        var g = CMx().shapeGeometry(shape, w, h);
        var t = g.text || { l: 8, t: 8, r: 8, b: 8 };
        return { l: t.l, t: t.t, r: t.r, b: t.b, label: g.label || 'inside' };
    }

    // ── item の文字の塊（描かれる所）──

    function num(v, d) { var n = typeof v === 'number' ? v : parseFloat(v); return isFinite(n) ? n : d; }

    /**
     * item の文字の塊の並び（描かれる所 — world）: [{ part, text, box: { x, y, w, h }, px, lineHeight, bold, wrap, align, clip }]
     *  - part: 'body'（付箋・テキスト・図形の中）/ 'name' / 'attributes' / 'operations'（クラス）/ 'label'（フレームの名前・アイコンの名前・図形の下 / 横の名前）
     *  - wrap: 折り返すか（false = 1 行ずつそのまま — フレームの名前・アイコンの名前・実行中の箱の横）・clip: 箱の外を描かないか（付箋・テキスト・クラスの区画）
     *  - box の h が null = 下へ伸びる（図形の下の名前）・w が null = 横へ伸びる（実行中の箱の横の名前）
     * 文字の無い塊も返す（text ''）。知らない種類・画像（アイコンでない）・リンク・ファイルのカードは []（決まった置き方 — 確かめない）
     */
    function itemTextBlocks(it, opts) {
        if (!it || typeof it !== 'object') { return []; }
        var x = num(it.x, 0), y = num(it.y, 0), w = Math.max(0, num(it.w, 0)), h = Math.max(0, num(it.h, 0));
        var text = typeof it.text === 'string' ? it.text : '';
        var lh = function (f) { return f.lineHeight || f.px * LINE_HEIGHT; };
        if (it.type === 'sticky') {
            return [{ part: 'body', text: text, box: { x: x + STICKY_PAD, y: y + STICKY_PAD, w: w - 2 * STICKY_PAD, h: h - 2 * STICKY_PAD }, px: FONT.sticky.px, lineHeight: lh(FONT.sticky), bold: false, wrap: true, align: 'left', clip: true }];
        }
        if (it.type === 'text') {
            return [{ part: 'body', text: text, box: { x: x + TEXT_PAD, y: y + TEXT_PAD, w: w - 2 * TEXT_PAD, h: h - 2 * TEXT_PAD }, px: FONT.text.px, lineHeight: lh(FONT.text), bold: false, wrap: true, align: 'left', clip: true }];
        }
        if (it.type === 'frame') {
            var one = oneLine(text);
            var fw = one ? textWidth(one, FONT.frameLabel.px, true) + 2 * FRAME_LABEL_PAD_X : 0;
            var flh = lh(FONT.frameLabel);
            return [{ part: 'label', text: one, box: { x: x, y: y - FRAME_LABEL_GAP - flh, w: fw, h: flh }, px: FONT.frameLabel.px, lineHeight: flh, bold: true, wrap: false, align: 'left', clip: false }];
        }
        if (it.type === 'image') {
            var isIcon = !!(it.icon && typeof it.icon === 'object' && !Array.isArray(it.icon)) || typeof it.label === 'string';
            if (!isIcon) { return []; }
            var label = typeof it.label === 'string' ? it.label : '';
            var m = measureText(label, { px: FONT.iconLabel.px, lineHeight: FONT.iconLabel.lineHeight, wrap: false });
            return [{ part: 'label', text: label, box: { x: x + w / 2 - m.width / 2, y: y + h + ICON_LABEL_GAP, w: m.width, h: label ? m.height : 0 }, px: FONT.iconLabel.px, lineHeight: FONT.iconLabel.lineHeight, bold: false, wrap: false, align: 'center', clip: false }];
        }
        if (it.type !== 'shape') { return []; }
        var ins = shapeTextInsets(it.shape, w, h);
        if (ins.label === 'class') {
            var secs = classSectionsOf(it);
            var nameM = measureText(secs[0], { px: FONT.className.px, bold: true, maxWidth: w - 2 * CLASS_NAME_PAD.x });
            var nameH = Math.max(1, nameM.lines) * lh(FONT.className) + 2 * CLASS_NAME_PAD.y;
            var rest = Math.max(0, h - nameH), half = rest / 2;
            var sec = function (i, top, part) {
                return { part: part, text: secs[i], box: { x: x + CLASS_SECTION_PAD.x, y: top + CLASS_SECTION_RULE + CLASS_SECTION_PAD.y, w: w - 2 * CLASS_SECTION_PAD.x, h: half - CLASS_SECTION_RULE - 2 * CLASS_SECTION_PAD.y }, px: FONT.classSection.px, lineHeight: lh(FONT.classSection), bold: false, wrap: true, align: 'left', clip: true };
            };
            return [
                { part: 'name', text: secs[0], box: { x: x + CLASS_NAME_PAD.x, y: y + CLASS_NAME_PAD.y, w: w - 2 * CLASS_NAME_PAD.x, h: Math.min(h, nameH) - 2 * CLASS_NAME_PAD.y }, px: FONT.className.px, lineHeight: lh(FONT.className), bold: true, wrap: true, align: 'center', clip: true },
                sec(1, y + nameH, 'attributes'),
                sec(2, y + nameH + half, 'operations')
            ];
        }
        if (ins.label === 'lifeline') {
            var hh = Math.min(CMx().LIFELINE_HEAD, h);
            return [{ part: 'body', text: text, box: { x: x + LIFELINE_LABEL_PAD, y: y, w: w - 2 * LIFELINE_LABEL_PAD, h: hh }, px: FONT.shape.px, lineHeight: lh(FONT.shape), bold: false, wrap: true, align: 'center', clip: false }];
        }
        if (ins.label === 'beside') {
            var bm = measureText(text, { px: FONT.shapeCaption.px, wrap: false });
            return [{ part: 'label', text: text, box: { x: x + ins.l, y: y, w: bm.width, h: Math.max(h, text ? bm.height : 0) }, px: FONT.shapeCaption.px, lineHeight: lh(FONT.shapeCaption), bold: false, wrap: false, align: 'left', clip: false }];
        }
        if (ins.label === 'below') {
            var bw = Math.max(1, w - ins.l - ins.r);
            var blm = measureText(text, { px: FONT.shapeCaption.px, maxWidth: bw });
            return [{ part: 'label', text: text, box: { x: x + ins.l, y: y + ins.t, w: bw, h: text ? blm.height : 0 }, px: FONT.shapeCaption.px, lineHeight: lh(FONT.shapeCaption), bold: false, wrap: true, align: 'center', clip: false }];
        }
        var L = ins.l || 0, T0 = ins.t || 0, R = ins.r || 0, B = ins.b || 0;
        return [{ part: 'body', text: text, box: { x: x + L, y: y + T0, w: Math.max(0, w - L - R), h: Math.max(0, h - T0 - B) }, px: FONT.shape.px, lineHeight: lh(FONT.shape), bold: false, wrap: true, align: ins.label === 'note' ? 'left' : 'center', clip: false }];
    }

    /**
     * 1 行に描く文字（フレームの名前・線のラベル — 画面は white-space: nowrap・SVG の text: 空白・タブ・改行の並びを空白 1 つにまとめ、前後の空白を
     * 落とす）。並べる側・check・AI 用の絵（canvas-svg-render）が同じ関数で測る・描く（ノーブレークスペースはまとめない — CSS と同じ）
     */
    function oneLine(s) { return String(s === undefined || s === null ? '' : s).replace(/[ \t\n\r\f]+/g, ' ').replace(/^ | $/g, ''); }

    /**
     * 文字を箱の外に描く形か（開始・終了・同期バー — 箱の下の外 / 実行中の箱 — 箱の右の外: 正典 canvas-model の shapeGeometry の label）。
     * 文字に合わせて大きさを変えない（並べる側は既定か今の大きさのまま — 中の文字の入れ物が無い）・check の格子は既定の大きさを許す
     */
    function textOutside(shape) {
        var g = CMx().shapeGeometry(shape, 100, 100);
        return !!g && (g.label === 'below' || g.label === 'beside');
    }

    /** クラスの区画の文字 [名前, 属性, 操作]（正典 canvas-model の classSections と同じ読み方 — 名前は text） */
    function classSectionsOf(it) {
        var s = it && Array.isArray(it.sections) ? it.sections : [];
        return [typeof it.text === 'string' ? it.text : '', typeof s[1] === 'string' ? s[1] : '', typeof s[2] === 'string' ? s[2] : ''];
    }

    /**
     * 線のラベルの箱（world）: 線の形 geo（正典 canvas-model の edgeGeometries の 1 つ — mx・my = 真ん中）の 6px 上が字の下の線・真ん中寄せ・
     * 1 行（改行は空白として描く — SVG の text）。縁取りの分（EDGE_LABEL_HALO）広げる。ラベルが無ければ null
     */
    function edgeLabelBox(geo, label) {
        var t = oneLine(label);
        if (!geo || !t) { return null; }
        var px = FONT.edgeLabel.px;
        var w = textWidth(t, px, false);
        var pt = CMx().edgeLabelPoint(geo);
        var base = pt.y;
        // 字の上は字の大きさのおよそ 0.9・下は 0.25（字の線より下に出る分）
        return { x: pt.x - w / 2 - EDGE_LABEL_HALO, y: base - px * 0.9 - EDGE_LABEL_HALO, w: w + 2 * EDGE_LABEL_HALO, h: px * 1.15 + 2 * EDGE_LABEL_HALO };
    }

    var _api = {
        CHAR_EM: CHAR_EM.slice(),
        CHAR_EM_BOLD: CHAR_EM_BOLD.slice(),
        WIDE_EM: WIDE_EM,
        EMOJI_EM: EMOJI_EM,
        OTHER_EM: OTHER_EM,
        SAFETY: SAFETY,
        LINE_HEIGHT: LINE_HEIGHT,
        FONT: JSON.parse(JSON.stringify(FONT)),
        STICKY_PAD: STICKY_PAD,
        TEXT_PAD: TEXT_PAD,
        LIFELINE_LABEL_PAD: LIFELINE_LABEL_PAD,
        FRAME_LABEL_GAP: FRAME_LABEL_GAP,
        FRAME_LABEL_PAD_X: FRAME_LABEL_PAD_X,
        CLASS_NAME_PAD: { x: CLASS_NAME_PAD.x, y: CLASS_NAME_PAD.y },
        CLASS_SECTION_PAD: { x: CLASS_SECTION_PAD.x, y: CLASS_SECTION_PAD.y },
        CLASS_SECTION_RULE: CLASS_SECTION_RULE,
        ICON_LABEL_GAP: ICON_LABEL_GAP,
        isWideCode: isWideCode,
        textWidth: textWidth,
        oneLine: oneLine,
        textOutside: textOutside,
        wrapLines: wrapLines,
        measureText: measureText,
        shapeTextInsets: shapeTextInsets,
        itemTextBlocks: itemTextBlocks,
        edgeLabelBox: edgeLabelBox
    };

    if (typeof module !== 'undefined' && module.exports) { module.exports = _api; }
    if (typeof window !== 'undefined') { window.CanvasTextMetrics = _api; }
})();
