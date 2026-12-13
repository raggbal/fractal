// canvas-render — キャンバスの DOM 描画（spec 20261201-1713-canvas）
//
// canvas.js（操作・状態）から呼ぶ。描画だけを受け持ち、モデルは書き換えない。
//
// 🔴 XSS: 付箋・テキスト・図形・フレームの文字、リンクカードのタイトル・冒頭、矢印のラベル、ファイルのカードの名前、アイコンの名前、
//    知らない種類の名前はすべて textContent で入れる（innerHTML を使わない — AC-8）。色は検査した値だけを style に入れる。

(function () {
    'use strict';

    var SVG_NS = 'http://www.w3.org/2000/svg';

    var FALLBACK_PALETTE = [
        { name: 'yellow', hex: '#eab308' }, { name: 'orange', hex: '#f97316' },
        { name: 'red', hex: '#ef4444' }, { name: 'pink', hex: '#ec4899' },
        { name: 'purple', hex: '#a855f7' }, { name: 'blue', hex: '#3b82f6' },
        { name: 'cyan', hex: '#06b6d4' }, { name: 'green', hex: '#22c55e' },
        { name: 'gray', hex: '#6b7280' }
    ];

    function palette() {
        var p = (typeof window !== 'undefined' && window.NOTES_COLOR_PALETTE) || null;
        return Array.isArray(p) && p.length ? p : FALLBACK_PALETTE;
    }

    /** 色名（パレット）か #rgb / #rrggbb を hex にする。それ以外は null（style に入れない） */
    function colorHex(color) {
        if (!color) { return null; }
        var c = String(color);
        if (/^#[0-9a-f]{3}([0-9a-f]{3})?$/i.test(c)) { return c; }
        var p = palette();
        for (var i = 0; i < p.length; i++) { if (p[i].name === c) { return p[i].hex; } }
        return null;
    }

    function el(tag, cls) {
        var e = document.createElement(tag);
        if (cls) { e.className = cls; }
        return e;
    }

    function svgEl(tag, attrs) {
        var e = document.createElementNS(SVG_NS, tag);
        if (attrs) { for (var k in attrs) { e.setAttribute(k, attrs[k]); } }
        return e;
    }

    /**
     * 画像の src（相対パス）を表示用の URL にする。スキーム付き・絶対パス・`..` で外へ出るものは表示しない
     * （D5: src は note の中の相対パス。Notes の webview は home の下も読めるので、`../../Pictures/x.png` を通さない）
     */
    function resolveImageSrc(src, baseUri) {
        if (!src) { return ''; }
        var s = String(src);
        if (/^[a-z][a-z0-9+.-]*:/i.test(s) || s.charAt(0) === '/' || s.charAt(0) === '\\') { return ''; }
        if (s.split(/[\\/]/).some(function (seg) { return seg === '..'; })) { return ''; }
        var rel = s.split('/').map(function (seg) { return encodeURIComponent(seg); }).join('/');
        if (!baseUri) { return rel; }
        return String(baseUri).replace(/\/+$/, '') + '/' + rel;
    }

    // ── item ──

    function linkKindLabel(kind, msgs) {
        if (kind === 'md') { return msgs.canvasLinkKindMd || 'Markdown'; }
        if (kind === 'out') { return msgs.canvasLinkKindOut || 'Outliner'; }
        if (kind === 'node') { return msgs.canvasLinkKindNode || 'Node'; }
        if (kind === 'page') { return msgs.canvasLinkKindPage || 'Page'; }
        if (kind === 'file') { return msgs.canvasLinkKindFile || 'File'; }
        if (kind === 'canvas') { return msgs.canvasLinkKindCanvas || 'Canvas'; }
        return msgs.canvasLinkKindLink || 'Link';
    }

    // ── ファイルのカード（spec 20261207-0011-canvas-round2 D1 / D3）──

    /** 拡張子 → アイコンの種類（無い・知らない拡張子は 'file'） */
    var FILE_KIND_BY_EXT = {
        pdf: 'pdf',
        doc: 'doc', docx: 'doc', odt: 'doc', rtf: 'doc', pages: 'doc',
        xls: 'sheet', xlsx: 'sheet', xlsm: 'sheet', csv: 'sheet', tsv: 'sheet', ods: 'sheet', numbers: 'sheet',
        ppt: 'slides', pptx: 'slides', odp: 'slides', key: 'slides',
        zip: 'archive', gz: 'archive', tgz: 'archive', tar: 'archive', '7z': 'archive', rar: 'archive', bz2: 'archive', xz: 'archive',
        mp3: 'audio', wav: 'audio', m4a: 'audio', aac: 'audio', flac: 'audio', ogg: 'audio',
        mp4: 'video', mov: 'video', m4v: 'video', avi: 'video', mkv: 'video', webm: 'video',
        png: 'image', jpg: 'image', jpeg: 'image', gif: 'image', webp: 'image', svg: 'image', bmp: 'image', heic: 'image', tif: 'image', tiff: 'image', avif: 'image',
        txt: 'text', md: 'text', markdown: 'text', log: 'text',
        json: 'code', js: 'code', ts: 'code', html: 'code', htm: 'code', css: 'code', xml: 'code', yml: 'code', yaml: 'code', py: 'code', sh: 'code', sql: 'code'
    };

    /** アイコン（Lucide の outline と同じ描き方: 24 の枠・線 2・丸い端 — canvas.js の ICONS と同じ形）。[tag, attrs] の並び */
    var FILE_PAGE = [['path', { d: 'M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z' }], ['path', { d: 'M14 2v4a2 2 0 0 0 2 2h4' }]];
    var FILE_LINES = [['path', { d: 'M10 9H8' }], ['path', { d: 'M16 13H8' }], ['path', { d: 'M16 17H8' }]];
    var FILE_ICONS = {
        file: FILE_PAGE,
        pdf: FILE_PAGE.concat(FILE_LINES),
        doc: FILE_PAGE.concat(FILE_LINES),
        text: FILE_PAGE.concat(FILE_LINES),
        sheet: FILE_PAGE.concat([['path', { d: 'M8 13h2' }], ['path', { d: 'M14 13h2' }], ['path', { d: 'M8 17h2' }], ['path', { d: 'M14 17h2' }]]),
        slides: [['path', { d: 'M2 3h20' }], ['path', { d: 'M21 3v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V3' }], ['path', { d: 'm7 21 5-5 5 5' }]],
        archive: FILE_PAGE.concat([['path', { d: 'M10 7h1' }], ['path', { d: 'M10 10h1' }], ['path', { d: 'M10 13h1' }], ['rect', { x: '9', y: '16', width: '3', height: '3', rx: '1' }]]),
        audio: [['path', { d: 'M9 18V5l12-2v13' }], ['circle', { cx: '6', cy: '18', r: '3' }], ['circle', { cx: '18', cy: '16', r: '3' }]],
        video: [['path', { d: 'm16 13 5.223 3.482a.5.5 0 0 0 .777-.416V7.87a.5.5 0 0 0-.752-.432L16 10.5' }], ['rect', { x: '2', y: '6', width: '14', height: '12', rx: '2' }]],
        image: [['rect', { x: '3', y: '3', width: '18', height: '18', rx: '2' }], ['circle', { cx: '9', cy: '9', r: '2' }], ['path', { d: 'm21 15-3.086-3.086a2 2 0 0 0-2.828 0L6 21' }]],
        code: FILE_PAGE.concat([['path', { d: 'm10 13-2 2 2 2' }], ['path', { d: 'm14 17 2-2-2-2' }]])
    };

    /** パス・ファイル名の最後の段 */
    function baseNameOf(p) {
        var parts = String(p || '').split(/[\\/]/);
        return parts[parts.length - 1] || '';
    }

    /** ファイル名の拡張子（小文字・点なし。無ければ ''。先頭の点だけの名前 .env は拡張子なし） */
    function fileExtOf(name) {
        var base = baseNameOf(name);
        var dot = base.lastIndexOf('.');
        return dot > 0 && dot < base.length - 1 ? base.slice(dot + 1).toLowerCase() : '';
    }

    /** ファイル名 → アイコンの種類（FILE_ICONS のキー） */
    function fileKindOf(name) {
        var ext = fileExtOf(name);
        return Object.prototype.hasOwnProperty.call(FILE_KIND_BY_EXT, ext) ? FILE_KIND_BY_EXT[ext] : 'file';
    }

    /** バイト数を人の読む大きさに（1024 区切り。1 KB からは小数 1 桁）。数でなければ '' */
    function formatFileSize(bytes) {
        var n = typeof bytes === 'number' ? bytes : NaN;
        if (!isFinite(n) || n < 0) { return ''; }
        if (n < 1024) { return Math.floor(n) + ' B'; }
        var units = ['KB', 'MB', 'GB', 'TB'], v = n / 1024, i = 0;
        while (v >= 1024 && i < units.length - 1) { v /= 1024; i++; }
        return v.toFixed(1) + ' ' + units[i];
    }

    function fileIconSvg(kind) {
        var svg = svgEl('svg', {
            'class': 'canvas-file-icon-svg', viewBox: '0 0 24 24', width: '24', height: '24', fill: 'none',
            stroke: 'currentColor', 'stroke-width': '2', 'stroke-linecap': 'round', 'stroke-linejoin': 'round',
            'aria-hidden': 'true', focusable: 'false'
        });
        (FILE_ICONS[kind] || FILE_ICONS.file).forEach(function (p) { svg.appendChild(svgEl(p[0], p[1])); });
        return svg;
    }

    /** この版が知っている item の種類か（知らない種類は「この版では表示できません」の枠 — round2 D2） */
    function isKnownType(type) {
        var M = window.CanvasModel;
        return !M || typeof M.isKnownItemType !== 'function' || M.isKnownItemType(type);
    }

    // ── 図形の形（spec 20261207-1142-canvas-shapes-uml D1 / D3 / D4）──
    //   形ごとの描き方を 1 か所で決める（本体の svg・パレット / 浮くパネルの見本・ミニマップが使う）。座標は item の箱（w × h の world px）。
    //   線の太さの半分（1px）内側に描く。文字の入れ物の位置（text: 箱からの余白 — 'below' / 'beside' は箱の外）も形ごと

    function r2(n) { return Math.round(n * 100) / 100; }

    /** 角を丸めた四角の path（r = 0 なら角のある四角） */
    function roundRectD(x, y, w, h, r) {
        r = Math.max(0, Math.min(r, w / 2, h / 2));
        if (!r) { return 'M' + r2(x) + ',' + r2(y) + 'H' + r2(x + w) + 'V' + r2(y + h) + 'H' + r2(x) + 'Z'; }
        var a = 'A' + r2(r) + ',' + r2(r) + ' 0 0 1 ';
        return 'M' + r2(x + r) + ',' + r2(y) + 'H' + r2(x + w - r) + a + r2(x + w) + ',' + r2(y + r) +
            'V' + r2(y + h - r) + a + r2(x + w - r) + ',' + r2(y + h) + 'H' + r2(x + r) + a + r2(x) + ',' + r2(y + h - r) +
            'V' + r2(y + r) + a + r2(x + r) + ',' + r2(y) + 'Z';
    }

    function ellipseD(cx, cy, rx, ry) {
        rx = Math.max(0.5, rx); ry = Math.max(0.5, ry);
        var a = 'A' + r2(rx) + ',' + r2(ry) + ' 0 1 0 ';
        return 'M' + r2(cx - rx) + ',' + r2(cy) + a + r2(cx + rx) + ',' + r2(cy) + a + r2(cx - rx) + ',' + r2(cy) + 'Z';
    }

    function polyD(pts, open) {
        return pts.map(function (p, i) { return (i ? 'L' : 'M') + r2(p[0]) + ',' + r2(p[1]); }).join('') + (open ? '' : 'Z');
    }

    /** 閉じた多角形の形（本体の svg は polygon で描く — d はミニマップ・見本の Path2D / path 用） */
    function polyShape(pts, kind) {
        return { d: polyD(pts), points: pts.map(function (p) { return r2(p[0]) + ',' + r2(p[1]); }).join(' '), kind: kind || 'body' };
    }

    /** 雲の形（100 × 60 の枠の中の 3 次ベジェ — 箱に合わせて伸ばす） */
    var CLOUD_PATH = [[25, 55], ['C', 10, 55, 4, 41, 15, 34], ['C', 7, 21, 21, 10, 33, 15], ['C', 38, 3, 58, 2, 63, 14],
        ['C', 75, 5, 93, 14, 87, 28], ['C', 99, 32, 97, 53, 83, 55]];

    function cloudD(L, T, W, H) {
        var X = function (x) { return r2(L + (x - 4) / 92 * W); }, Y = function (y) { return r2(T + (y - 4) / 53 * H); };
        var d = 'M' + X(CLOUD_PATH[0][0]) + ',' + Y(CLOUD_PATH[0][1]);
        for (var i = 1; i < CLOUD_PATH.length; i++) {
            var c = CLOUD_PATH[i];
            d += 'C' + X(c[1]) + ',' + Y(c[2]) + ' ' + X(c[3]) + ',' + Y(c[4]) + ' ' + X(c[5]) + ',' + Y(c[6]);
        }
        return d + 'Z';
    }

    /**
     * 図形の形の描き方: { paths: [{ d, kind }], text: { l, t, r, b }（文字の入れ物の箱からの余白。null の辺は auto）, label }
     *  kind: 'body'（地の色 + 縁）/ 'line'（縁だけ）/ 'dash'（点線）/ 'solid'（item の色で塗る）
     *  label: 'inside'（真ん中）/ 'note'（左上から）/ 'class'（3 つの区画 — 文字の入れ物は箱いっぱい）/ 'lifeline'（名前の箱）/
     *         'below'（箱の下の外）/ 'beside'（箱の右の外）
     * 知らない形（新しい版が足した形 — 値は残す）は四角（D1 エッジケース）。opts.icon = 見本（文字の場所を空けない）
     */
    function shapeGeometry(shape, w, h, opts) {
        var icon = !!(opts && opts.icon);
        var L = 1, T = 1, W = Math.max(1, w - 2), H = Math.max(1, h - 2), R = L + W, B = T + H, cx = w / 2, cy = h / 2;
        var P = function (d, kind) { return { d: d, kind: kind || 'body' }; };
        var pad = { l: 8, t: 8, r: 8, b: 8 };
        switch (shape) {
            case 'rounded':
                return { paths: [P(roundRectD(L, T, W, H, Math.min(18, Math.min(W, H) / 3)))], text: { l: 10, t: 8, r: 10, b: 8 }, label: 'inside' };
            case 'ellipse':
                return { paths: [P(ellipseD(cx, cy, W / 2, H / 2))], text: pad, label: 'inside' };
            case 'uml-usecase':
                return { paths: [P(ellipseD(cx, cy, W / 2, H / 2))], text: { l: w * 0.14, t: h * 0.14, r: w * 0.14, b: h * 0.14 }, label: 'inside' };
            case 'diamond':
                return { paths: [polyShape([[cx, T], [R, cy], [cx, B], [L, cy]])], text: pad, label: 'inside' };
            case 'flow-decision':
                return { paths: [polyShape([[cx, T], [R, cy], [cx, B], [L, cy]])], text: { l: w * 0.2, t: h * 0.22, r: w * 0.2, b: h * 0.22 }, label: 'inside' };
            case 'triangle':
                return { paths: [polyShape([[cx, T], [R, B], [L, B]])], text: { l: w * 0.22, t: h * 0.42, r: w * 0.22, b: 6 }, label: 'inside' };
            case 'parallelogram': case 'flow-data': {
                var sk = Math.min(W * 0.25, H * 0.6);
                return { paths: [polyShape([[L + sk, T], [R, T], [R - sk, B], [L, B]])], text: { l: sk + 4, t: 6, r: sk + 4, b: 6 }, label: 'inside' };
            }
            case 'hexagon': {
                var k = Math.min(W * 0.25, H * 0.5);
                return { paths: [polyShape([[L + k, T], [R - k, T], [R, cy], [R - k, B], [L + k, B], [L, cy]])], text: { l: k, t: 6, r: k, b: 6 }, label: 'inside' };
            }
            case 'cylinder': case 'flow-database': {
                var ry = Math.max(1, Math.min(H * 0.15, W * 0.25, 18)), rx = W / 2, ar = 'A' + r2(rx) + ',' + r2(ry) + ' 0 0 ';
                return {
                    paths: [
                        P('M' + r2(L) + ',' + r2(T + ry) + ar + '1 ' + r2(R) + ',' + r2(T + ry) + 'V' + r2(B - ry) + ar + '1 ' + r2(L) + ',' + r2(B - ry) + 'Z'),
                        P('M' + r2(L) + ',' + r2(T + ry) + ar + '0 ' + r2(R) + ',' + r2(T + ry), 'line')
                    ],
                    text: { l: 6, t: 2 * ry + 6, r: 6, b: ry + 4 }, label: 'inside'
                };
            }
            case 'cloud':
                return { paths: [P(cloudD(L, T, W, H))], text: { l: w * 0.18, t: h * 0.3, r: w * 0.18, b: h * 0.16 }, label: 'inside' };
            case 'callout': {
                var bb = T + H * 0.78, cr = Math.max(0, Math.min(10, W / 6, (bb - T) / 4)), ca = 'A' + r2(cr) + ',' + r2(cr) + ' 0 0 1 ';
                var d = 'M' + r2(L + cr) + ',' + r2(T) + 'H' + r2(R - cr) + ca + r2(R) + ',' + r2(T + cr) + 'V' + r2(bb - cr) + ca + r2(R - cr) + ',' + r2(bb) +
                    'H' + r2(L + W * 0.38) + 'L' + r2(L + W * 0.16) + ',' + r2(B) + 'L' + r2(L + W * 0.22) + ',' + r2(bb) +
                    'H' + r2(L + cr) + ca + r2(L) + ',' + r2(bb - cr) + 'V' + r2(T + cr) + ca + r2(L + cr) + ',' + r2(T) + 'Z';
                return { paths: [P(d)], text: { l: 8, t: 6, r: 8, b: h - bb + 6 }, label: 'inside' };
            }
            case 'flow-process':
                return { paths: [P(roundRectD(L, T, W, H, 0))], text: pad, label: 'inside' };
            case 'flow-terminator':
                return { paths: [P(roundRectD(L, T, W, H, H / 2))], text: { l: Math.min(W / 2, H * 0.4), t: 6, r: Math.min(W / 2, H * 0.4), b: 6 }, label: 'inside' };
            case 'flow-document': {
                var a = Math.max(1, Math.min(H * 0.12, 14));
                var dd = 'M' + r2(L) + ',' + r2(T) + 'H' + r2(R) + 'V' + r2(B - a) +
                    'C' + r2(L + W * 0.75) + ',' + r2(B - a * 2.4) + ' ' + r2(L + W * 0.25) + ',' + r2(B + a * 0.3) + ' ' + r2(L) + ',' + r2(B - a) + 'Z';
                return { paths: [P(dd)], text: { l: 8, t: 8, r: 8, b: a * 2 + 4 }, label: 'inside' };
            }
            case 'uml-class':
                return { paths: [P(roundRectD(L, T, W, H, 0))], text: { l: 0, t: 0, r: 0, b: 0 }, label: 'class' };
            case 'uml-interface': {
                var ir = icon ? Math.min(W, H) / 2 : Math.max(3, Math.min(W, H * 0.62) / 2);
                var icy = icon ? cy : T + ir;
                return { paths: [P(ellipseD(cx, icy, ir, ir))], text: { l: 2, t: T + 2 * ir + 4, r: 2, b: 0 }, label: 'inside' };
            }
            case 'uml-actor': {
                var fh = icon ? H : Math.max(16, H - 22), s = fh / 100;
                if (60 * s > W) { s = W / 60; fh = 100 * s; }
                var ox = cx - 30 * s, oy = T;
                var X = function (x) { return ox + x * s; }, Y = function (y) { return oy + y * s; };
                return {
                    paths: [
                        P(ellipseD(X(30), Y(12), 10 * s, 10 * s)),
                        P(polyD([[X(30), Y(22)], [X(30), Y(60)]], true) + polyD([[X(8), Y(36)], [X(52), Y(36)]], true) +
                            polyD([[X(10), Y(96)], [X(30), Y(60)], [X(50), Y(96)]], true), 'line')
                    ],
                    text: { l: -24, t: oy + fh + 2, r: -24, b: 0 }, label: 'inside'
                };
            }
            case 'uml-component': {
                var paths = [P(roundRectD(L, T, W, H, 0))];
                if (W >= 40 && H >= 26) {
                    var bx = R - 24, by = T + 6;
                    paths.push(P(roundRectD(bx, by, 16, 14, 0)), P(roundRectD(bx - 4, by + 3, 8, 3, 0)), P(roundRectD(bx - 4, by + 8, 8, 3, 0)));
                }
                return { paths: paths, text: { l: 10, t: 10, r: 10, b: 10 }, label: 'inside' };
            }
            case 'uml-package': {
                var tw = Math.min(W * 0.4, 90), th = Math.max(1, Math.min(18, H * 0.25));
                return {
                    paths: [P(polyD([[L, T + th], [L, T], [L + tw, T], [L + tw, T + th]])), P(roundRectD(L, T + th, W, H - th, 0))],
                    text: { l: 8, t: th + 8, r: 8, b: 8 }, label: 'inside'
                };
            }
            case 'uml-note': {
                var f = Math.max(1, Math.min(16, W / 4, H / 4));
                return {
                    paths: [polyShape([[L, T], [R - f, T], [R, T + f], [R, B], [L, B]]), P(polyD([[R - f, T], [R - f, T + f], [R, T + f]], true), 'line')],
                    text: { l: 10, t: 8, r: f + 4, b: 8 }, label: 'note'
                };
            }
            case 'uml-lifeline': {
                var hh = Math.min(opts && opts.lifelineHead ? opts.lifelineHead : lifelineHead(), h);
                return {
                    paths: [P(roundRectD(L, T, W, Math.max(1, hh - 2), 2)), P('M' + r2(cx) + ',' + r2(hh) + 'V' + r2(B), 'dash')],
                    // 文字の入れ物 = 名前の箱いっぱい（押す・線を落とす所 — canvas.css。文字の余白は CSS の padding）
                    text: { l: 0, t: 0, r: 0, b: h - hh }, label: 'lifeline'
                };
            }
            case 'uml-activation':
                return { paths: [P(roundRectD(L, T, W, H, 0))], text: { l: w + 6, t: 0, r: null, b: null }, label: 'beside' };
            case 'uml-start':
                return { paths: [P(ellipseD(cx, cy, Math.min(W, H) / 2, Math.min(W, H) / 2), 'solid')], text: { l: -40, t: h + 4, r: -40, b: null }, label: 'below' };
            case 'uml-end': {
                var er = Math.min(W, H) / 2;
                return {
                    paths: [P(ellipseD(cx, cy, er, er)), P(ellipseD(cx, cy, er * 0.58, er * 0.58), 'solid')],
                    text: { l: -40, t: h + 4, r: -40, b: null }, label: 'below'
                };
            }
            case 'uml-fork':
                return { paths: [P(roundRectD(L, T, W, H, Math.min(2, H / 2)), 'solid')], text: { l: -40, t: h + 4, r: -40, b: null }, label: 'below' };
            default:
                // rect と知らない形: 角を少し丸めた四角（今までの四角と同じ見た目）
                return { paths: [P(roundRectD(L, T, W, H, 4))], text: pad, label: 'inside' };
        }
    }

    /** 生存線の名前の箱の高さ（正典 CanvasModel.LIFELINE_HEAD） */
    function lifelineHead() {
        var M = window.CanvasModel;
        return M && typeof M.LIFELINE_HEAD === 'number' ? M.LIFELINE_HEAD : 40;
    }

    var SHAPE_PATH_CLASS = {
        body: 'canvas-shape-path', line: 'canvas-shape-path canvas-shape-path--line',
        dash: 'canvas-shape-path canvas-shape-path--line canvas-shape-path--dash', solid: 'canvas-shape-path canvas-shape-path--solid'
    };

    /** svg の中を形の path で描き直す（大きさが変わったら — placeItem） */
    function drawShapePaths(svg, geo, w, h) {
        while (svg.firstChild) { svg.removeChild(svg.firstChild); }
        svg.setAttribute('viewBox', '0 0 ' + r2(Math.max(1, w)) + ' ' + r2(Math.max(1, h)));
        geo.paths.forEach(function (p) {
            var cls = SHAPE_PATH_CLASS[p.kind] || SHAPE_PATH_CLASS.body;
            var node = p.points ? svgEl('polygon', { points: p.points, 'class': cls, 'vector-effect': 'non-scaling-stroke' })
                : svgEl('path', { d: p.d, 'class': cls, 'vector-effect': 'non-scaling-stroke' });
            svg.appendChild(node);
        });
    }

    /** 文字の入れ物の位置（形の余白 — null の辺は auto） */
    function placeShapeLabel(area, text) {
        var t = text || { l: 8, t: 8, r: 8, b: 8 };
        ['l', 't', 'r', 'b'].forEach(function (k) {
            var prop = { l: 'left', t: 'top', r: 'right', b: 'bottom' }[k];
            area.style[prop] = t[k] === null || t[k] === undefined ? 'auto' : r2(t[k]) + 'px';
        });
    }

    /** 図形の item の形・文字の入れ物の位置・生存線の当たる所を、今の大きさに合わせる（形・大きさが変わったときだけ） */
    function fitShape(node, it) {
        var key = String(it.shape) + '|' + it.w + '|' + it.h;
        if (node.__shapeKey === key) { return; }
        var svg = node.querySelector(':scope > .canvas-shape-svg');
        if (!svg) { return; }
        var geo = shapeGeometry(it.shape, it.w, it.h);
        drawShapePaths(svg, geo, it.w, it.h);
        var area = node.querySelector(':scope > .canvas-shape-label');
        if (area) { placeShapeLabel(area, geo.text); }
        var hit = node.querySelector(':scope > .canvas-lifeline-hit');
        if (hit) { hit.style.top = Math.min(lifelineHead(), it.h) + 'px'; }
        node.__shapeKey = key;
    }

    /** 形の見本の箱（パレット・浮くパネル・つなぐ候補の icon — 24 の枠の中の大きさ） */
    var SHAPE_ICON_BOX = {
        rect: [20, 15], rounded: [20, 15], ellipse: [20, 15], diamond: [20, 18], triangle: [20, 17], parallelogram: [21, 13], hexagon: [21, 16],
        cylinder: [15, 19], cloud: [22, 15], callout: [20, 17], 'flow-process': [20, 15], 'flow-decision': [21, 17], 'flow-terminator': [21, 11],
        'flow-data': [21, 13], 'flow-document': [19, 17], 'flow-database': [15, 19], 'uml-class': [18, 19], 'uml-interface': [14, 14],
        'uml-actor': [12, 21], 'uml-usecase': [21, 13], 'uml-component': [21, 16], 'uml-package': [21, 17], 'uml-note': [17, 19],
        'uml-lifeline': [12, 21], 'uml-activation': [7, 19], 'uml-start': [13, 13], 'uml-end': [15, 15], 'uml-fork': [20, 5]
    };

    /** 形の見本の svg（icon — 線は currentColor。'body' は薄く塗る・'solid' は塗る）。クラスは区画の 2 本の線も */
    function shapeIconSvg(shape, size) {
        var px = String(size || 16);
        var svg = svgEl('svg', {
            'class': 'canvas-icon canvas-shape-icon', viewBox: '0 0 24 24', width: px, height: px, fill: 'none',
            stroke: 'currentColor', 'stroke-width': '1.5', 'stroke-linecap': 'round', 'stroke-linejoin': 'round',
            'aria-hidden': 'true', focusable: 'false', 'data-shape': String(shape)
        });
        var box = SHAPE_ICON_BOX[shape] || SHAPE_ICON_BOX.rect, bw = box[0], bh = box[1];
        var g = svgEl('g', { transform: 'translate(' + r2((24 - bw) / 2) + ',' + r2((24 - bh) / 2) + ')' });
        var geo = shapeGeometry(shape, bw, bh, { icon: true, lifelineHead: bh * 0.32 });
        geo.paths.forEach(function (p) {
            var path = svgEl('path', { d: p.d, 'class': 'canvas-shape-icon-' + p.kind });
            if (p.kind === 'dash') { path.setAttribute('stroke-dasharray', '2 2'); }
            g.appendChild(path);
        });
        if (shape === 'uml-class') {
            g.appendChild(svgEl('path', { d: 'M1,' + r2(bh * 0.34) + 'H' + (bw - 1) + 'M1,' + r2(bh * 0.66) + 'H' + (bw - 1), 'class': 'canvas-shape-icon-line' }));
        }
        svg.appendChild(g);
        return svg;
    }

    /** item の描画に効く値をまとめた文字列（変わっていなければ DOM を触らない） */
    function itemSignature(it, ctx) {
        var s = it.type + '|' + (it.text || '') + '|' + (it.color || '') + '|' + (it.shape || '') + '|' + (it.link || '') + '|' + (it.src || '');
        // クラスの区画（spec 20261207-1142-canvas-shapes-uml D3）
        if (it.type === 'shape' && it.sections !== undefined) { s += '|' + JSON.stringify(it.sections); }
        if (it.type === 'link') {
            var info = ctx.linkInfo[it.link];
            s += '|' + (info ? JSON.stringify(info) : 'pending');
        }
        if (it.type === 'image') {
            s += '|' + (ctx.imageBaseUri || '');
            // アイコンの名前（spec 20261207-1143-canvas-icon-libraries D2 — label が変わったら・アイコンになったら描き直す）
            var M0 = window.CanvasModel;
            if (M0 && typeof M0.isIconImage === 'function' && M0.isIconImage(it)) { s += '|icon|' + (typeof it.label === 'string' ? it.label : ''); }
        }
        if (it.type === 'file') {
            var finfo = ctx.fileInfo ? ctx.fileInfo[it.src] : null;
            s += '|' + (it.name || '') + '|' + (it.size === undefined ? '' : it.size) + '|' + (finfo ? JSON.stringify(finfo) : 'pending');
        }
        // spec 20261211-1911-canvas-frame-style-icon-frame D3: フレームの角・色（線・中）・線の種類・角のアイコン（画像の基点が変われば角のアイコンも）
        if (it.type === 'frame') {
            s += '|' + JSON.stringify([it.corner, it.stroke, it.fill, it.lineStyle, it.icon, typeof it.color === 'string' ? null : it.color]) + '|' + (ctx.imageBaseUri || '');
        }
        return s;
    }

    /** #rgb / #rrggbb の成分 { r, g, b }（0〜255。形が違えば null） */
    function hexRgb(hex) {
        var m = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(String(hex || ''));
        if (!m) { return null; }
        var h = m[1].length === 3 ? m[1].replace(/(.)/g, '$1$1') : m[1];
        return { r: parseInt(h.slice(0, 2), 16), g: parseInt(h.slice(2, 4), 16), b: parseInt(h.slice(4, 6), 16) };
    }

    /**
     * spec 20261212-1730-canvas-zorder-step-frame-fill D1（20261211-1911 D3 の改め）: フレームの中の「薄くした色」= 色を地の色と 12% で混ぜた
     * 不透明な色（重なったフレームは手前のフレームの色だけが見え、混ざらない。白とは混ぜない — 暗いテーマでも地の色と混ぜる）
     */
    var FRAME_TINT_PERCENT = 12;

    /**
     * spec 20261212-1730 の 2026-12-13 の改め（D1）: 色を選んでいない（既定の）フレームの中も不透明 — 今までの既定の薄い灰色（#7f7f7f の 4% —
     * 地の色の上に重ねたのと同じ見た目）を地の色と混ぜた色。重ねても混ざらない（中の点の模様は隠れる — Miro のフレームと同じ）。画面は canvas.css の
     * .canvas-item--frame（同じ値の color-mix — 欄の無いフレームには印を付けない）、ミニマップ・md の中の絵はここの値で数える（frameDefaultFillMix）
     */
    var FRAME_DEFAULT_TINT = '#7f7f7f';
    var FRAME_DEFAULT_TINT_PERCENT = 4;

    /**
     * D1: 画面のフレームの中の色（CSS — canvas.css の .canvas-root の --canvas-bg = canvas の地の色と混ぜる color-mix。テーマを変えると地の色と
     * 一緒に変わる。選んだ所の画像は書き出しの見た目 — 地を白にした計算済みの色: canvas.js の withExportLook）。hex = 検査した色（frameColorHex）。
     * .canvas-root の外で描くとき（--canvas-bg が無い）も、テーマの canvas の地の色（--fr-color-bg-canvas — 暗いテーマでも明るい既定の色と混ぜない。
     * 2026-12-12 レビュー）
     */
    function frameFillCss(hex) {
        return 'color-mix(in srgb, ' + hex + ' ' + FRAME_TINT_PERCENT + '%, var(--canvas-bg, var(--fr-color-bg-canvas, #f6f7f9)))';
    }

    /**
     * D1: 色（hex）を地の色（{ r, g, b }）と pct %（省略 = FRAME_TINT_PERCENT）で混ぜた不透明な色（#rrggbb — CSS の color-mix in srgb と同じ式）。
     * 形が違えば null
     */
    function frameFillMix(hex, bg, pct) {
        var c = hexRgb(hex);
        if (!c || !bg) { return null; }
        var a = (typeof pct === 'number' ? pct : FRAME_TINT_PERCENT) / 100;
        var mix = function (x, y) { return Math.round(x * a + y * (1 - a)); };
        return '#' + hex2(mix(c.r, bg.r)) + hex2(mix(c.g, bg.g)) + hex2(mix(c.b, bg.b));
    }

    /** 2026-12-13 の改め: 既定のフレーム（中の色を選んでいない）の中の色 = 既定の薄い灰色を地の色（{ r, g, b }）と混ぜた不透明な色（#rrggbb） */
    function frameDefaultFillMix(bg) {
        return frameFillMix(FRAME_DEFAULT_TINT, bg, FRAME_DEFAULT_TINT_PERCENT);
    }

    /**
     * spec 20261211-1911-canvas-frame-style-icon-frame D1: フレームの線・中の描く色（v = 正典 CanvasModel.frameStyle の stroke / fill）。'none' は
     * 'none'（線なし / 透明）、hex にできれば hex。色名の形でもこの版のパレットに無い名前（新しい版の色名）は、その欄が無いのと同じにまとめての
     * color の色（frameStyle の決まり — 知らない値は color へ）、それもパレットに無ければ null（= 既定の色）。描画・ミニマップ・浮くパネルの色の丸・
     * 「ほかの色…」の始めの色で同じ
     */
    function frameColorHex(v, it) {
        if (v === 'none') { return 'none'; }
        var M0 = window.CanvasModel;
        return colorHex(v) || (it && M0 && typeof M0.frameColorValue === 'function' ? colorHex(M0.frameColorValue(it.color, false)) : null);
    }

    /**
     * spec 20261211-1911-canvas-frame-style-icon-frame D3: フレームの見た目（読み方は正典 CanvasModel.frameStyle）— 角（data-frame-corner）・
     * 線の種類（data-frame-line）・線の色（data-frame-stroke + --canvas-frame-stroke / 線なし = 'none'）・中の色（data-frame-fill +
     * --canvas-frame-fill = 色を地の色と 12% で混ぜた不透明な色 — frameFillCss。spec 20261212-1730 D1 / 透明 = 'none'）・左上の角のアイコン（.canvas-frame-badge — 32 × 32 の world の
     * 枠の中の img。フレームの一部 — canvas.css: 押すとフレームを選ぶ）。色はパレットの名前・#rrggbb を検査した hex だけ（frameColorHex — パレットに
     * 無い名前はその欄が無いのと同じに color の色、それも無ければ既定の色）。欄の無いフレームには何も付けない（今の見た目のまま — canvas.css の既定）
     */
    function applyFrameLook(node, it, ctx) {
        ['data-frame-corner', 'data-frame-line', 'data-frame-stroke', 'data-frame-fill'].forEach(function (a) { node.removeAttribute(a); });
        node.style.removeProperty('--canvas-frame-stroke');
        node.style.removeProperty('--canvas-frame-fill');
        var M0 = window.CanvasModel;
        var st = M0 && typeof M0.frameStyle === 'function' ? M0.frameStyle(it) : null;
        if (!st) { return; }
        if (st.corner === 'square') { node.setAttribute('data-frame-corner', 'square'); }
        if (st.lineStyle === 'solid') { node.setAttribute('data-frame-line', 'solid'); }
        var sh = frameColorHex(st.stroke, it);
        if (sh === 'none') { node.setAttribute('data-frame-stroke', 'none'); }
        else if (sh) { node.setAttribute('data-frame-stroke', 'color'); node.style.setProperty('--canvas-frame-stroke', sh); }
        var fh = frameColorHex(st.fill, it);
        if (fh === 'none') { node.setAttribute('data-frame-fill', 'none'); }
        else if (fh) { node.setAttribute('data-frame-fill', 'color'); node.style.setProperty('--canvas-frame-fill', frameFillCss(fh)); }
        var url = st.icon ? resolveImageSrc(st.icon.src, ctx.imageBaseUri) : '';
        if (url) {
            var badge = el('div', 'canvas-frame-badge');
            var img = el('img', 'canvas-frame-badge-img');
            img.setAttribute('draggable', 'false');
            img.setAttribute('alt', '');
            // 書き出し（exportImg）が埋め込む画像を引く src（item の src ではなく角のアイコンの src — D5）
            img.setAttribute('data-canvas-src', st.icon.src);
            img.src = url;
            badge.appendChild(img);
            node.appendChild(badge);
        }
    }

    function buildItemContent(node, it, ctx) {
        while (node.firstChild) { node.removeChild(node.firstChild); }
        var msgs = ctx.messages || {};
        var hex = colorHex(it.color);
        if (hex) { node.style.setProperty('--canvas-item-color', hex); }
        else { node.style.removeProperty('--canvas-item-color'); }
        node.classList.remove('canvas-item--missing', 'canvas-item--pending');

        if (it.type === 'sticky' || it.type === 'text') {
            var t = el('div', 'canvas-item-text');
            t.textContent = it.text || '';
            node.appendChild(t);
        } else if (it.type === 'shape') {
            // spec 20261207-1142-canvas-shapes-uml: 形ごとの描き方（shapeGeometry — item の大きさの座標。大きさが変わったら placeItem の
            // fitShape が描き直す）。文字の入れ物（.canvas-shape-label）の中に文字（.canvas-item-text — 書く欄）
            var geo = shapeGeometry(it.shape, it.w, it.h);
            var svg = svgEl('svg', { 'class': 'canvas-shape-svg', preserveAspectRatio: 'none' });
            drawShapePaths(svg, geo, it.w, it.h);
            node.appendChild(svg);
            var area = el('div', 'canvas-shape-label canvas-shape-label--' + geo.label);
            placeShapeLabel(area, geo.text);
            if (geo.label === 'class') {
                // D3: 3 つの区画（名前 / 属性 / 操作）。区画ごとに書く（data-section — canvas.js の startEdit）。名前 = text
                var M0 = window.CanvasModel;
                var secs = M0 && typeof M0.classSections === 'function' ? M0.classSections(it) : [it.text || '', '', ''];
                var names = [msgs.canvasClassName || 'Class name', msgs.canvasClassAttributes || 'Attributes', msgs.canvasClassOperations || 'Operations'];
                secs.forEach(function (txt, i) {
                    var sec = el('div', 'canvas-item-text canvas-class-section canvas-class-section--' + i);
                    sec.setAttribute('data-section', String(i));
                    sec.setAttribute('aria-label', names[i]);
                    sec.textContent = txt;
                    area.appendChild(sec);
                });
            } else {
                var st = el('div', 'canvas-item-text');
                st.textContent = it.text || '';
                area.appendChild(st);
            }
            node.appendChild(area);
            if (it.shape === 'uml-lifeline') {
                // D4: 点線の上の当たる所（生存線の箱の中の何も無い所は下へ通す — canvas.css。線を落とす・押す先）
                var hit = el('div', 'canvas-lifeline-hit');
                hit.style.top = Math.min(lifelineHead(), it.h) + 'px';
                node.appendChild(hit);
            }
            node.__shapeKey = String(it.shape) + '|' + it.w + '|' + it.h;
        } else if (it.type === 'frame') {
            var label = el('div', 'canvas-frame-label canvas-item-text');
            label.textContent = it.text || '';
            node.appendChild(label);
            applyFrameLook(node, it, ctx);   // spec 20261211-1911-canvas-frame-style-icon-frame D3
        } else if (it.type === 'image') {
            var url = resolveImageSrc(it.src, ctx.imageBaseUri);
            if (url) {
                var img = el('img', 'canvas-image');
                img.setAttribute('draggable', 'false');
                img.setAttribute('alt', '');
                img.src = url;
                node.appendChild(img);
            } else {
                var ph = el('div', 'canvas-image-missing');
                ph.textContent = msgs.canvasImageMissing || 'Image not available';
                node.appendChild(ph);
            }
            // spec 20261207-1143-canvas-icon-libraries D2 / D6: アイコン（アイコン集から置いた画像）は箱の下に名前（label — 書ける欄:
            // canvas.js の startEdit が .canvas-item-text を書く）。画像の箱は枠・地なし（canvas.css の .canvas-item--icon）
            var MI = window.CanvasModel;
            var isIcon = !!(MI && typeof MI.isIconImage === 'function' && MI.isIconImage(it));
            node.classList.toggle('canvas-item--icon', isIcon);
            if (isIcon) {
                var lab = el('div', 'canvas-item-text canvas-icon-label');
                lab.textContent = typeof it.label === 'string' ? it.label : '';
                node.appendChild(lab);
            }
        } else if (it.type === 'link') {
            var info = ctx.linkInfo[it.link];
            var kind = el('div', 'canvas-link-kind');
            var title = el('div', 'canvas-link-title');
            var excerpt = el('div', 'canvas-link-excerpt');
            if (!info) {
                node.classList.add('canvas-item--pending');
                kind.textContent = linkKindLabel('', msgs);
                title.textContent = it.link || '';
            } else if (info.missing) {
                node.classList.add('canvas-item--missing');
                kind.textContent = linkKindLabel(info.kind, msgs);
                title.textContent = msgs.canvasLinkNotFound || 'Not found';
                excerpt.textContent = it.link || '';
            } else {
                kind.textContent = linkKindLabel(info.kind, msgs);
                title.textContent = info.title || it.link || '';
                excerpt.textContent = info.excerpt || '';
            }
            node.appendChild(kind);
            node.appendChild(title);
            node.appendChild(excerpt);
        } else if (it.type === 'file') {
            // ファイルのカード（round2 D1）: 拡張子のアイコン・名前・大きさ。実体が無い（host が missing と答えた）なら「見つかりません」
            // アイコン・拡張子・大きさは開く実体（src の最後の段・host が数えた大きさ）から。中身の name・size は外から来た canvas で
            // 偽れる（名前は PDF・開くのは .command）ので、name は表示の名前だけ。name と拡張子が違えば実体の名前も出す
            var finfo = ctx.fileInfo ? ctx.fileInfo[it.src] : null;
            var srcName = baseNameOf(it.src);
            var fname = it.name || srcName;
            var kindName = srcName || fname;
            var fkind = fileKindOf(kindName);
            var nameDiffers = !!(it.name && srcName && fileExtOf(it.name) !== fileExtOf(srcName));
            node.setAttribute('data-file-kind', fkind);
            var icon = el('div', 'canvas-file-icon');
            icon.appendChild(fileIconSvg(fkind));
            var fbody = el('div', 'canvas-file-body');
            var fnameEl = el('div', 'canvas-file-name');
            fnameEl.textContent = fname;
            fnameEl.setAttribute('title', nameDiffers ? fname + ' (' + srcName + ')' : fname);
            var meta = el('div', 'canvas-file-meta');
            if (finfo && finfo.missing) {
                node.classList.add('canvas-item--missing');
                meta.textContent = msgs.canvasFileMissing || 'File not found';
            } else {
                var ext = fileExtOf(kindName);
                var size = formatFileSize(finfo && typeof finfo.size === 'number' ? finfo.size : it.size);
                meta.textContent = [ext ? ext.toUpperCase() : '', size, nameDiffers ? srcName : ''].filter(function (x) { return !!x; }).join(' · ');
            }
            fbody.appendChild(fnameEl);
            fbody.appendChild(meta);
            node.appendChild(icon);
            node.appendChild(fbody);
        } else if (!isKnownType(it.type)) {
            // 新しい版が足した種類（round2 D2）: 中身は残して枠だけ描く（動かす・消すはできる）
            var ul = el('div', 'canvas-unknown-label');
            ul.textContent = msgs.canvasItemUnsupported || 'This version cannot show this item';
            var ut = el('div', 'canvas-unknown-type');
            ut.textContent = String(it.type || '');
            node.appendChild(ul);
            node.appendChild(ut);
        }
    }

    /**
     * 重なり順の z-index の帯（spec 20261207-1141-canvas-layers D6）: レイヤー k（0 = 一番奥）の item は k × LAYER_Z_BAND + 並び + 1、
     * その線（レイヤーごとの svg — canvas.js）は (k + 1) × LAYER_Z_BAND。レイヤーが 1 枚なら今までと同じ（item = 並び + 1・線 = 100000）
     */
    var LAYER_Z_BAND = 100000;

    /** 位置・大きさ・重なり（z = renderItems が決めた z-index） */
    function placeItem(node, it, z) {
        node.style.left = it.x + 'px';
        node.style.top = it.y + 'px';
        node.style.width = it.w + 'px';
        node.style.height = it.h + 'px';
        node.style.zIndex = String(z);
        // 図形の形は大きさに合わせて描き直す（大きさを変えている途中も — spec 20261207-1142-canvas-shapes-uml。文字の欄は触らない）
        if (it.type === 'shape') { fitShape(node, it); }
    }

    /**
     * items を描画する（id で既存の要素を使い回す）。
     * spec 20261207-1141-canvas-layers: 重なり = レイヤーの順が先（z-index の帯 — LAYER_Z_BAND。entry.z に覚える — 動かしている間の placeItem）。
     * 同じレイヤーの中は描く重なりの順（spec 20261212-1730-canvas-zorder-step-frame-fill D5 — 正典 CanvasModel.paintOrderedItems: フレームはいつも
     * フレームでない item の下・フレームどうしはいつも自動（面積の大きい方が下 — 入れ子は外が下・一部だけ重なるフレームは小さい方が上・同じ面積は
     * 並び — 2026-12-13 の改め 2）・ほかは items の並び。中身の並びは変えない）。非表示のレイヤーの item は描かない
     * （display: none — 当たらない・印も付かない。要素は残して、表示に戻したときに作り直さない）。ロックのレイヤーの item は描くがポインタを受けない
     * （canvas.css — 下の item・何も無い所に当たる）
     * @param {HTMLElement} layer .canvas-items
     * @param {object} doc canvas
     * @param {object} ctx { linkInfo, messages, imageBaseUri, selected: {id:true}, editingId }
     * @param {object} cache { id: { el, sig, z } }（描画のあいだ保持）
     */
    function renderItems(layer, doc, ctx, cache) {
        var seen = Object.create(null);
        var items = doc.items || [];
        var M = window.CanvasModel, info = M.layerInfo(doc), ranks = [], zOf = Object.create(null);
        M.paintOrderedItems(doc).forEach(function (p) {
            var pl = M.layerIndexOf(info, p);
            ranks[pl] = (ranks[pl] || 0) + 1;
            zOf[p.id] = pl * LAYER_Z_BAND + ranks[pl];
        });
        for (var i = 0; i < items.length; i++) {
            var it = items[i];
            var li = M.layerIndexOf(info, it), ly = info.list[li];
            seen[it.id] = true;
            var entry = cache[it.id];
            if (!entry || entry.type !== it.type) {
                if (entry && entry.el.parentNode) { entry.el.parentNode.removeChild(entry.el); }
                // 知らない種類の名前（ファイルの中身から来る文字）は class に入れない（data-type だけ）
                var node = el('div', 'canvas-item canvas-item--' + (isKnownType(it.type) ? it.type : 'unknown'));
                node.setAttribute('data-id', it.id);
                node.setAttribute('data-type', it.type);
                layer.appendChild(node);
                entry = cache[it.id] = { el: node, sig: null, type: it.type };
            }
            if (it.type === 'shape') { entry.el.setAttribute('data-shape', it.shape || 'rect'); }
            if (ctx.editingId !== it.id) {
                var sig = itemSignature(it, ctx);
                if (sig !== entry.sig) { buildItemContent(entry.el, it, ctx); entry.sig = sig; }
            }
            entry.z = zOf[it.id] !== undefined ? zOf[it.id] : li * LAYER_Z_BAND + 1;
            placeItem(entry.el, it, entry.z);
            entry.el.classList.toggle('canvas-item--selected', !!ctx.selected[it.id]);
            entry.el.classList.toggle('canvas-item--hidden', ly.hidden);
            entry.el.classList.toggle('canvas-item--locked', ly.locked && !ly.hidden);
        }
        Object.keys(cache).forEach(function (id) {
            if (!seen[id]) {
                var e = cache[id];
                if (e.el.parentNode) { e.el.parentNode.removeChild(e.el); }
                delete cache[id];
            }
        });
    }

    // ── edge ──

    /**
     * 描く線（両端があるもの）の形をまとめて決める（正典 CanvasModel.edgeGeometries — 線の端・付く位置・点・直線 / 折れ線 / 曲線・
     * 同じ 2 つの間の束のずらし。spec 20261207-1140-canvas-lines D1 / D6 / D7）。線・当たり判定・ラベル（renderEdges）、
     * ラベルの編集欄と検索から開いたときの真ん中（edgeMidpoint）、端の丸、ミニマップは全部これを使う。
     * 非表示のレイヤーの線は描かない・束にも数えない（spec 20261207-1141-canvas-layers D4 — 形が無い = 当たらない・範囲選択に入らない）
     * @returns {object} edge id → 形 { kind: 'line'|'quad'|'cubic'|'poly', x1, y1, x2, y2, mx, my, cx, cy, c1x…, pts, curved }
     */
    function edgeGeometries(doc) {
        return window.CanvasModel.edgeGeometries(doc, { visibleOnly: true });
    }

    /** SVG の path の d（直線は M … L …、束の曲線は M … Q …、曲線は M … C …、折れ線は M … L … L …） */
    function edgePathD(geo) {
        if (geo.kind === 'poly' && geo.pts && geo.pts.length) {
            return geo.pts.map(function (p, i) { return (i ? 'L' : 'M') + p.x + ',' + p.y; }).join(' ');
        }
        if (geo.kind === 'cubic') {
            return 'M' + geo.x1 + ',' + geo.y1 + ' C' + geo.c1x + ',' + geo.c1y + ' ' + geo.c2x + ',' + geo.c2y + ' ' + geo.x2 + ',' + geo.y2;
        }
        // spec 20261211-1925-canvas-line-bend-points: 手動の曲線（曲がり点をなめらかに通る 3 次ベジェの並び — 正典 CanvasModel の kind 'spline'）
        if (geo.kind === 'spline' && geo.segs && geo.segs.length) {
            return 'M' + geo.x1 + ',' + geo.y1 + geo.segs.map(function (s) {
                return ' C' + s.c1x + ',' + s.c1y + ' ' + s.c2x + ',' + s.c2y + ' ' + s.x2 + ',' + s.y2;
            }).join('');
        }
        return geo.curved
            ? 'M' + geo.x1 + ',' + geo.y1 + ' Q' + geo.cx + ',' + geo.cy + ' ' + geo.x2 + ',' + geo.y2
            : 'M' + geo.x1 + ',' + geo.y1 + ' L' + geo.x2 + ',' + geo.y2;
    }

    /**
     * 線の太さ（round2 D4）ごとの矢じりの marker。marker の大きさは線の太さに比例する（markerUnits = strokeWidth）ので、太い線は
     * markerWidth を小さく・細い線は大きくして、矢じりが太さほどには大きく / 小さくならないようにする。'canvas-arrow'（矢印・ふつう）は
     * canvas.js の buildDom が作る。ほかは最初に描くときにその隣へ足す（ensureArrowMarkers）。
     * 矢じりの形（spec 20261207-1142-canvas-shapes-uml D5 — 正典 CanvasModel.EDGE_ENDS の 'none' のほか）ごとの marker。id は
     * prefix（ふつう）/ prefix-thin / prefix-thick（矢印は今までの canvas-arrow*）。白抜き（三角・ひし形）は地の色で塗って線を隠し、縁は
     * 線の色（context-stroke）。先の点（refX）が線の端 — どの線の形（直線・折れ線・曲線）でも端の向き（orient）に沿う
     */
    var HEAD_MARKERS = {
        arrow: { prefix: 'canvas-arrow', viewBox: '0 0 10 10', refX: '9', refY: '5', d: 'M0,0 L10,5 L0,10 z', cls: 'canvas-arrow-head',
            size: { thin: ['10', '10'], normal: ['8', '8'], thick: ['5', '5'] } },
        triangle: { prefix: 'canvas-head-triangle', viewBox: '0 0 12 12', refX: '11', refY: '6', d: 'M1,1 L11,6 L1,11 z', cls: 'canvas-head-hollow',
            size: { thin: ['13', '13'], normal: ['10', '10'], thick: ['6.5', '6.5'] } },
        diamond: { prefix: 'canvas-head-diamond', viewBox: '0 0 20 10', refX: '19', refY: '5', d: 'M1,5 L10,1 L19,5 L10,9 z', cls: 'canvas-head-hollow',
            size: { thin: ['20', '10'], normal: ['16', '8'], thick: ['10', '5'] } },
        'diamond-filled': { prefix: 'canvas-head-diamond-filled', viewBox: '0 0 20 10', refX: '19', refY: '5', d: 'M1,5 L10,1 L19,5 L10,9 z', cls: 'canvas-arrow-head',
            size: { thin: ['20', '10'], normal: ['16', '8'], thick: ['10', '5'] } }
    };

    /** 矢じりの形 kind・線の太さ width の marker の id（知らない形は矢印 — 正典 edgeEnds は知らない値を既定に直して渡す） */
    function headMarkerId(kind, width) {
        var k = HEAD_MARKERS[kind] || HEAD_MARKERS.arrow;
        return width === 'thin' || width === 'thick' ? k.prefix + '-' + width : k.prefix;
    }

    function ensureArrowMarkers(svg) {
        if (!svg || svg.__canvasArrowMarkers) { return; }
        var defs = svg.querySelector('defs');
        if (!defs) { defs = svgEl('defs'); svg.insertBefore(defs, svg.firstChild); }
        Object.keys(HEAD_MARKERS).forEach(function (kind) {
            var m = HEAD_MARKERS[kind];
            ['thin', 'normal', 'thick'].forEach(function (w) {
                var id = headMarkerId(kind, w);
                if (svg.querySelector('#' + id)) { return; }
                var mk = svgEl('marker', { id: id, viewBox: m.viewBox, refX: m.refX, refY: m.refY, markerWidth: m.size[w][0], markerHeight: m.size[w][1], orient: 'auto-start-reverse' });
                mk.appendChild(svgEl('path', { d: m.d, 'class': m.cls }));
                defs.appendChild(mk);
            });
        });
        svg.__canvasArrowMarkers = true;
    }

    /** 矢じりの見本の svg（線と、始点 which = 'from' なら左・終点なら右の矢じり — 浮くパネル・右クリックのメニュー） */
    function headIconSvg(kind, which) {
        var svg = svgEl('svg', {
            'class': 'canvas-icon canvas-head-icon', viewBox: '0 0 24 24', width: '16', height: '16', fill: 'none',
            stroke: 'currentColor', 'stroke-width': '1.75', 'stroke-linecap': 'round', 'stroke-linejoin': 'round',
            'aria-hidden': 'true', focusable: 'false', 'data-head': String(kind)
        });
        var g = svgEl('g', which === 'from' ? { transform: 'translate(24,0) scale(-1,1)' } : {});
        var tip = 21, base = kind === 'none' ? tip : (kind === 'arrow' || kind === 'triangle' ? tip - 7 : tip - 11);
        g.appendChild(svgEl('path', { d: 'M3,12H' + (kind === 'arrow' || kind === 'none' ? tip : base) }));
        if (kind === 'arrow') { g.appendChild(svgEl('path', { d: 'M15,7 L21,12 L15,17' })); }
        else if (kind === 'triangle') { g.appendChild(svgEl('path', { d: 'M14,7 L21,12 L14,17 Z' })); }
        else if (kind === 'diamond' || kind === 'diamond-filled') {
            g.appendChild(svgEl('path', { d: 'M10,12 L15.5,8 L21,12 L15.5,16 Z', 'class': kind === 'diamond-filled' ? 'canvas-icon-solid' : '' }));
        }
        svg.appendChild(g);
        return svg;
    }

    /** 線の種類・太さ（正典 CanvasModel.edgeStroke。欄が無い・知らない値は実線・ふつう） */
    function edgeStrokeOf(e) {
        var M = window.CanvasModel;
        return M && typeof M.edgeStroke === 'function' ? M.edgeStroke(e) : { style: 'solid', width: 'normal' };
    }

    function setMarker(node, attr, on, markerId) {
        if (on) { node.setAttribute(attr, 'url(#' + (markerId || 'canvas-arrow') + ')'); } else { node.removeAttribute(attr); }
    }

    /**
     * edges を描画する（id で既存の要素を使い回す — ダブルクリックの間に要素を作り直すと
     * dblclick の target が消えて「空いた所」に見えるため）。
     * 矢じりは edge の fromEnd / toEnd（正典 CanvasModel.edgeEnds — 欄が無ければ終点だけ）。marker は orient="auto-start-reverse"
     * なので始点の矢じりは from の item の側を向く。
     * 線の種類・太さ（round2 D4 — 正典 CanvasModel.edgeStroke）は g の data-style / data-width（破線・点線の間隔と太さは
     * canvas.css）と、太さごとの矢じりの marker（ensureArrowMarkers）。直線も曲線も折れ線も同じ path なので同じ見え方になる。
     * 線の形（spec 20261207-1140-canvas-lines D6 — 正典 CanvasModel.edgeRoute）は data-route、点の端を持つ線は data-free="1"
     * spec 20261207-1141-canvas-layers D6: groups = レイヤーごとの g（0 = 一番奥 — その svg の z-index の帯は canvas.js）。線はその
     * レイヤーの g に入れ（g の中は doc.edges の並び）、非表示のレイヤーの線は描かない（edgeGeometries）、ロックのレイヤーの線は
     * canvas-edge--locked（当たらない — canvas.css）。g 1 つ（今までの呼び方）なら全部そこへ
     * @param {SVGGElement|SVGGElement[]} groups
     */
    function renderEdges(groups, doc, ctx) {
        var list = Array.isArray(groups) ? groups : [groups];
        var group0 = list[0];
        var cache = group0.__canvasEdgeCache || (group0.__canvasEdgeCache = Object.create(null));
        var geoms = edgeGeometries(doc);
        var seen = Object.create(null);
        var info = window.CanvasModel.layerInfo(doc), prev = [];
        ensureArrowMarkers(group0.ownerSVGElement);
        (doc.edges || []).forEach(function (e) {
            var geo = geoms[e.id];
            if (!geo) { return; }
            seen[e.id] = true;
            var li = window.CanvasModel.layerIndexOf(info, e), gi = Math.min(li, list.length - 1), group = list[gi];
            var entry = cache[e.id];
            if (!entry) {
                var g = svgEl('g', { 'class': 'canvas-edge', 'data-edge-id': e.id });
                var hit = svgEl('path', { 'class': 'canvas-edge-hit' });
                var line = svgEl('path', { 'class': 'canvas-edge-line' });
                var t = svgEl('text', { 'class': 'canvas-edge-label', 'text-anchor': 'middle' });
                g.appendChild(hit);
                g.appendChild(line);
                g.appendChild(t);
                entry = cache[e.id] = { g: g, hit: hit, line: line, label: t };
            }
            // そのレイヤーの g の、前の線のすぐ後ろへ（並んでいれば DOM は触らない — 新しい線・レイヤーを移った線だけ動く）
            var next = prev[gi] ? prev[gi].nextSibling : group.firstChild;
            if (entry.g !== next) { group.insertBefore(entry.g, next); }
            prev[gi] = entry.g;
            entry.g.classList.toggle('canvas-edge--locked', info.list[li].locked);
            var d = edgePathD(geo);
            entry.hit.setAttribute('d', d);
            entry.line.setAttribute('d', d);
            var ends = window.CanvasModel.edgeEnds(e);
            var stroke = edgeStrokeOf(e);
            // 矢じりの形（矢印・白抜きの三角・白抜き / 塗りのひし形 — spec 20261207-1142-canvas-shapes-uml D5）× 線の太さの marker
            setMarker(entry.line, 'marker-start', ends.fromEnd !== 'none', headMarkerId(ends.fromEnd, stroke.width));
            setMarker(entry.line, 'marker-end', ends.toEnd !== 'none', headMarkerId(ends.toEnd, stroke.width));
            entry.g.setAttribute('data-from-end', ends.fromEnd);
            entry.g.setAttribute('data-to-end', ends.toEnd);
            entry.g.setAttribute('data-style', stroke.style);
            entry.g.setAttribute('data-width', stroke.width);
            entry.g.setAttribute('data-route', window.CanvasModel.edgeRoute(e));
            if (window.CanvasModel.edgeHasFreeEnd(e)) { entry.g.setAttribute('data-free', '1'); } else { entry.g.removeAttribute('data-free'); }
            var hex = colorHex(e.color);
            entry.line.style.stroke = hex || '';
            entry.g.classList.toggle('canvas-edge--selected', !!ctx.selectedEdges[e.id]);
            var showLabel = !!e.label && ctx.editingEdgeId !== e.id;
            entry.label.textContent = showLabel ? e.label : '';
            entry.label.setAttribute('x', String(geo.mx));
            entry.label.setAttribute('y', String(geo.my - 6));
        });
        Object.keys(cache).forEach(function (id) {
            if (!seen[id]) {
                var en = cache[id];
                if (en.g.parentNode) { en.g.parentNode.removeChild(en.g); }
                delete cache[id];
            }
        });
    }

    /** 線の真ん中（ラベルを描く所 — 束になった線・曲線・折れ線は線の上）。両端が無ければ null */
    function edgeMidpoint(doc, e) {
        if (!e) { return null; }
        var geo = edgeGeometries(doc)[e.id];
        // doc.edges に無い edge（写し）: 束のずらしなしの形で
        if (!geo) { geo = window.CanvasModel.edgeGeometry(doc, e); }
        return geo ? { x: geo.mx, y: geo.my } : null;
    }

    // ── 選択の枠・ハンドル ──

    /**
     * つなぐハンドル（青丸）を出す辺（round2 D12: 上下左右の 4 つ — 右は今までの場所のまま）。どれからドラッグしても同じ
     * （item の上で離す = つなぐ・何も無い所 = 候補）、クリックだけならその向きに足す候補（D13 — canvas.js の HANDLE_DIRS）
     */
    var CONNECT_SIDES = ['top', 'right', 'bottom', 'left'];

    /**
     * 選んだ線が 1 本だけ（item は選んでいない）なら、その両端に丸を出す（spec 20261207-1140-canvas-lines D5: ドラッグで付け直し・
     * 引きはがし — canvas.js の 'edge-end'）。付いている端（item・線 — spec 20261211-1333-canvas-line-to-line）は塗った丸、点の端は白い丸。
     * 位置は線の端（正典 edgeGeometries の形）。
     * 線を引くモード（ctx.lineMode — D4）の間は出さない（引いたばかりの線の端から次の線を引くと、前の線の端を動かしてしまう）。
     * ctx.hideEdgeEnd = { id, which }（canvas.js — 端の丸を線に吸い付けている間）の端の丸は出さない（付く所の小さな丸を隠さない —
     * spec 20261211-1333-canvas-line-to-line D6）
     */
    function renderEdgeEndHandles(overlay, doc, ctx) {
        var eids = Object.keys(ctx.selectedEdges || {});
        if (eids.length !== 1 || ctx.editingEdgeId || ctx.lineMode) { return; }
        var e = null;
        for (var i = 0; i < (doc.edges || []).length; i++) { if (doc.edges[i].id === eids[0]) { e = doc.edges[i]; break; } }
        var geo = e ? edgeGeometries(doc)[e.id] : null;
        if (!geo) { return; }
        renderEdgeBendHandles(overlay, e, geo, ctx);   // spec 20261211-1925-canvas-line-bend-points D3（端の丸より奥 — 先に置く）
        var hint = (ctx.messages && ctx.messages.canvasEdgeEndHint) || 'Drag onto an item or a line to attach, or onto empty space to detach (hold Option (Alt) to skip lines)';
        var M = window.CanvasModel;
        // spec 20261211-1333-canvas-line-to-line D6: 線に付いた端も付いている端（塗った丸）— 相手の線が無い・輪の端は点の端（白い丸 — 点として描く）
        var onT = M.lineEndTargets ? M.lineEndTargets(doc, e) : { from: null, to: null };
        var hide = ctx.hideEdgeEnd && String(ctx.hideEdgeEnd.id) === String(e.id) ? ctx.hideEdgeEnd.which : null;
        [['from', geo.x1, geo.y1], ['to', geo.x2, geo.y2]].forEach(function (p) {
            if (p[0] === hide) { return; }
            var attached = !M.isPointEnd(e, p[0]) || !!onT[p[0]];
            var h = el('div', 'canvas-edge-handle canvas-edge-handle--' + p[0] + (attached ? ' canvas-edge-handle--attached' : ''));
            h.setAttribute('data-edge-id', e.id);
            h.setAttribute('data-end', p[0]);
            h.setAttribute('title', hint);
            h.style.left = p[1] + 'px';
            h.style.top = p[2] + 'px';
            overlay.appendChild(h);
        });
    }

    /** spec 20261211-1925-canvas-line-bend-points D3: 区間の真ん中の青い点を出す区間の画面の長さの下限（px — 短い区間の点は端・曲がり点の丸に重なる） */
    var BEND_MID_MIN_PX = 24;

    /**
     * spec 20261211-1925-canvas-line-bend-points D3: 手動の線を 1 本だけ選んでいるとき（renderEdgeEndHandles — 読み取り専用・線を引くモード・
     * ラベルの編集の間は出さない）、曲がり点の白い丸（.canvas-edge-bend — data-index = points の位置。直線・曲線だけ）と区間の真ん中の小さな
     * 青い点（.canvas-edge-bend-mid — data-index = 足す所の points の位置 / 直角の線は描いている形の区間の番号・data-axis = 'h' | 'v'）を出す
     * （位置・どれを出すかは正典 CanvasModel.edgeBendHandles）。自動の線には出さない。画面で BEND_MID_MIN_PX より短い区間の青い点は出さない
     * （ctx.viewScale = 今の倍率）。ctx.hideBendMids = true（曲がり点・区間をドラッグしている間 — 動かしている形の青い点は出さない）
     */
    function renderEdgeBendHandles(overlay, e, geo, ctx) {
        var M = window.CanvasModel;
        if (!M || typeof M.edgeBendHandles !== 'function' || !M.isManualEdge(e)) { return; }
        var hs = M.edgeBendHandles(geo, e), msgs = ctx.messages || {};
        var minLen = BEND_MID_MIN_PX / (ctx.viewScale > 0 ? ctx.viewScale : 1);
        var pointHint = msgs.canvasEdgeBendPointHint || 'Drag to move the bend point (hold Shift to snap to 0°, 45° or 90°). Double-click to delete it';
        var addHint = msgs.canvasEdgeBendAddHint || 'Drag to add a bend point';
        var segHint = msgs.canvasEdgeSegmentHint || 'Drag to move this segment in parallel';
        if (!ctx.hideBendMids) {
            hs.mids.forEach(function (m) {
                if (!(m.len >= minLen)) { return; }
                var d = el('div', 'canvas-edge-bend-mid' + (hs.elbow ? ' canvas-edge-bend-mid--segment' : ''));
                d.setAttribute('data-edge-id', e.id);
                d.setAttribute('data-index', String(m.index));
                if (m.axis) { d.setAttribute('data-axis', m.axis); }
                d.setAttribute('title', hs.elbow ? segHint : addHint);
                d.style.left = m.x + 'px';
                d.style.top = m.y + 'px';
                overlay.appendChild(d);
            });
        }
        hs.bends.forEach(function (b) {
            var c = el('div', 'canvas-edge-bend');
            c.setAttribute('data-edge-id', e.id);
            c.setAttribute('data-index', String(b.index));
            c.setAttribute('title', pointHint);
            c.style.left = b.x + 'px';
            c.style.top = b.y + 'px';
            overlay.appendChild(c);
        });
    }

    /**
     * 選んだ item が 1 つならリサイズ（四隅）と矢印のハンドル（上下左右 — CONNECT_SIDES）を出す。線を 1 本だけ選んでいれば
     * その両端の丸（renderEdgeEndHandles）。ハンドルの大きさは画面上で一定（--canvas-inv-scale）。
     */
    function renderSelectionOverlay(overlay, doc, ctx) {
        while (overlay.firstChild) { overlay.removeChild(overlay.firstChild); }
        var ids = Object.keys(ctx.selected);
        if (ctx.readOnly || ctx.editingId) { return; }
        if (!ids.length) { renderEdgeEndHandles(overlay, doc, ctx); return; }
        if (ids.length !== 1) { return; }
        var it = null;
        for (var i = 0; i < doc.items.length; i++) { if (doc.items[i].id === ids[0]) { it = doc.items[i]; break; } }
        if (!it) { return; }
        var box = el('div', 'canvas-selection-box');
        box.style.left = it.x + 'px';
        box.style.top = it.y + 'px';
        box.style.width = it.w + 'px';
        box.style.height = it.h + 'px';
        // spec 20261207-1143-canvas-icon-libraries D6: アイコンの下の青丸は名前の帯の下（名前を隠さない・名前を押して線を引き始めない —
        // 帯の高さは線の端と同じ正典 CanvasModel.iconLabelBand）
        var MB = window.CanvasModel;
        var band = MB && typeof MB.iconLabelBand === 'function' ? MB.iconLabelBand(it) : 0;
        if (band) {
            box.classList.add('canvas-selection-box--icon');
            box.style.setProperty('--canvas-icon-band', band + 'px');
        }
        // 知らない種類の item は大きさを変えない（中身を変えない — round2 D2。動かす・つなぐはできる）
        if (isKnownType(it.type)) {
            ['nw', 'ne', 'sw', 'se'].forEach(function (dir) {
                var h = el('div', 'canvas-resize-handle canvas-resize-handle--' + dir);
                h.setAttribute('data-dir', dir);
                box.appendChild(h);
            });
        }
        var hint = (ctx.messages && ctx.messages.canvasConnectHint) || 'Drag to connect, or click to add a connected item';
        // spec 20261207-1142-canvas-shapes-uml D4: 生存線は下の端に長さのハンドル（下の青丸の代わり — メッセージは横から付ける）
        var lifeline = it.type === 'shape' && it.shape === 'uml-lifeline';
        if (lifeline) {
            var lh = el('div', 'canvas-lifeline-handle');
            lh.setAttribute('data-id', it.id);
            lh.setAttribute('title', (ctx.messages && ctx.messages.canvasLifelineLengthHint) || 'Drag to change the length of the lifeline');
            box.appendChild(lh);
        }
        CONNECT_SIDES.forEach(function (side) {
            if (lifeline && side === 'bottom') { return; }
            var c = el('div', 'canvas-connect-handle canvas-connect-handle--' + side);
            c.setAttribute('data-id', it.id);
            c.setAttribute('data-side', side);
            c.setAttribute('title', hint);
            box.appendChild(c);
        });
        overlay.appendChild(box);
    }

    // ── ミニマップ ──

    /** ミニマップの線の太さ・破線（canvas の px。本体の 1 / 2 / 4 と同じ並び — round2 D4） */
    var MINIMAP_LINE_WIDTH = { thin: 0.5, normal: 1, thick: 2 };
    var MINIMAP_LINE_DASH = { solid: [], dashed: [4, 3], dotted: [1, 2] };
    /** ミニマップの既定のフレーム（線の色を選んでいない）の縁の色（2026-12-13 レビュー — 明るい・暗いテーマのどちらの地でも見える中くらいの灰色） */
    var MINIMAP_FRAME_STROKE = 'rgba(128,128,128,0.6)';

    /**
     * ミニマップの図形の形の Path2D（item ごとに覚える — 形・大きさが変わったときだけその item の分を作り直す。ミニマップはパン・ズーム・
     * ドラッグの 1 フレームごとに描くので、大きさがばらばらの 2000 個でも描くたびに全部を作り直さない。item が無くなれば一緒に消える —
     * WeakMap。形・大きさごとの共有の表は、種類が上限を超えると毎回全部作り直していた）
     */
    var _miniShapePaths = typeof WeakMap === 'function' ? new WeakMap() : null;

    function minimapShapePaths(it) {
        var key = String(it.shape) + '|' + it.w + '|' + it.h;
        var hit = _miniShapePaths ? _miniShapePaths.get(it) : null;
        if (hit && hit.key === key) { return hit.paths; }
        var paths = shapeGeometry(it.shape, it.w, it.h).paths.map(function (p) { return { path: new Path2D(p.d), kind: p.kind }; });
        if (_miniShapePaths) { _miniShapePaths.set(it, { key: key, paths: paths }); }
        return paths;
    }

    /** ミニマップに図形を 1 つ形のまま描く（塗る形は塗り、線だけ・点線は線で）。描けたら true */
    function minimapShape(g, it, s, ox, oy, hex) {
        var paths;
        try { paths = minimapShapePaths(it); } catch (e) { return false; }
        g.save();
        g.translate(it.x * s + ox, it.y * s + oy);
        g.scale(s, s);
        g.strokeStyle = hex || 'rgba(128,128,128,0.9)';
        g.lineWidth = 1.5 / s;
        paths.forEach(function (p) {
            if (p.kind === 'line' || p.kind === 'dash') { g.stroke(p.path); } else { g.fill(p.path); }
        });
        g.restore();
        return true;
    }

    /**
     * spec 20261212-1730-canvas-zorder-step-frame-fill D1: ミニマップの地の色 { r, g, b }（画面で描いた所の下に見えている色 — 描く canvas から外の
     * 要素へ背景の色を重ねて、不透明になるまで。テーマの色のまま。読めない・どれも透明なら白の上）
     */
    function minimapBackground(cv) {
        var layers = [];
        for (var n = cv; n && n.nodeType === 1; n = n.parentElement) {
            var c = null;
            try { c = parseCssColor(getComputedStyle(n).backgroundColor); } catch (e) { c = null; }
            if (!c) { continue; }
            layers.push(c);
            if (c.a >= 1) { break; }
        }
        var out = { r: 255, g: 255, b: 255 };
        for (var i = layers.length - 1; i >= 0; i--) {
            var rgb = hexRgb(layers[i].hex), a = layers[i].a;
            if (rgb) { out = { r: rgb.r * a + out.r * (1 - a), g: rgb.g * a + out.g * (1 - a), b: rgb.b * a + out.b * (1 - a) }; }
        }
        return out;
    }

    /**
     * ミニマップを描く。返り値は描画に使った変換（クリック位置 → world 座標に使う）
     * @param {HTMLCanvasElement} cv
     * @param {object} viewRect world 座標の見えている範囲 {x,y,w,h}
     */
    function renderMinimap(cv, doc, viewRect) {
        var W = cv.width, H = cv.height;
        var g = cv.getContext && cv.getContext('2d');
        if (!g) { return null; }
        g.clearRect(0, 0, W, H);
        var minX = viewRect.x, minY = viewRect.y, maxX = viewRect.x + viewRect.w, maxY = viewRect.y + viewRect.h;
        // spec 20261207-1141-canvas-layers: 非表示のレイヤーの item は描かず範囲にも入れない（線は edgeGeometries が除く）。
        // 重なりは本体と同じ描く重なりの順（レイヤーの順 → 同じレイヤーの中はフレームが下 — spec 20261212-1730-canvas-zorder-step-frame-fill D5）
        var M = window.CanvasModel, info = M.layerInfo(doc);
        var items = M.paintOrderedItems(doc).filter(function (it) { return !!it && !M.layerOf(info, it).hidden; });
        items.forEach(function (it) {
            if (it.x < minX) { minX = it.x; }
            if (it.y < minY) { minY = it.y; }
            if (it.x + it.w > maxX) { maxX = it.x + it.w; }
            if (it.y + it.h > maxY) { maxY = it.y + it.h; }
        });
        // 線（自由な線・折れ線は item の外へ出る — spec 20261207-1140-canvas-lines）も入る範囲
        var geoms = edgeGeometries(doc);
        Object.keys(geoms).forEach(function (id) {
            var b = window.CanvasModel.edgeBounds(geoms[id]);
            if (!b) { return; }
            if (b.minX < minX) { minX = b.minX; }
            if (b.minY < minY) { minY = b.minY; }
            if (b.maxX > maxX) { maxX = b.maxX; }
            if (b.maxY > maxY) { maxY = b.maxY; }
        });
        var pad = 20;
        minX -= pad; minY -= pad; maxX += pad; maxY += pad;
        var s = Math.min(W / (maxX - minX), H / (maxY - minY));
        var ox = (W - (maxX - minX) * s) / 2 - minX * s;
        var oy = (H - (maxY - minY) * s) / 2 - minY * s;
        var bg = null;   // ミニマップの地の色（中の色が不透明なフレームがあるときだけ読む — minimapBackground）
        items.forEach(function (it) {
            var hex = colorHex(it.color);
            // spec 20261212-1730-canvas-zorder-step-frame-fill D1: フレームの中の色は画面と同じ — 色をミニマップの地の色と 12% で混ぜた不透明な色（重なった
            // フレームは手前の色だけ）。2026-12-13 の改め: 色を選んでいない既定のフレームも画面と同じ不透明な色（既定の薄い灰色をミニマップの地の色と
            // 混ぜた色 — frameDefaultFillMix）。透明（fill: 'none'）のフレームだけ今までの薄い灰色（下が見える）
            var fh = it.type === 'frame' && typeof M.frameStyle === 'function' ? frameColorHex(M.frameStyle(it).fill, it) : null;
            var frameFill = it.type !== 'frame' || fh === 'none' ? null
                : (fh ? frameFillMix(fh, bg || (bg = minimapBackground(cv))) : frameDefaultFillMix(bg || (bg = minimapBackground(cv))));
            g.fillStyle = it.type === 'frame' ? (frameFill || 'rgba(128,128,128,0.15)') : (hex || 'rgba(128,128,128,0.6)');
            // 図形は形のまま（spec 20261207-1142-canvas-shapes-uml — 本体と同じ shapeGeometry。Path2D が無い環境・小さすぎる図形は四角）
            if (it.type === 'shape' && typeof Path2D === 'function' && it.w * s >= 3 && it.h * s >= 3 && minimapShape(g, it, s, ox, oy, hex)) { return; }
            g.fillRect(it.x * s + ox, it.y * s + oy, Math.max(1, it.w * s), Math.max(1, it.h * s));
            // 2026-12-13 レビュー（推奨で実装 — spec 20261212-1730 D1 の末尾）: フレームの縁も画面と同じく描く（中の色は上のまま画面と同じ色。既定のフレームの
            // 中の色は地の色とほとんど同じなので、縁が無いとミニマップから見えなくなる）。線の色 = フレームの線の色（frameColorHex — まとめての色も）、
            // 既定 = 中くらいの灰色（明るい・暗いテーマのどちらの地でも見える）、線なし（stroke: 'none'）= 描かない（画面と同じ）
            if (it.type === 'frame') {
                var sh = typeof M.frameStyle === 'function' ? frameColorHex(M.frameStyle(it).stroke, it) : null;
                if (sh !== 'none') {
                    g.lineWidth = 1;
                    g.strokeStyle = sh || MINIMAP_FRAME_STROKE;
                    g.strokeRect(Math.round(it.x * s + ox) + 0.5, Math.round(it.y * s + oy) + 0.5,
                        Math.max(1, Math.round(it.w * s) - 1), Math.max(1, Math.round(it.h * s) - 1));
                }
            }
        });
        // 矢印（本体と同じ形 — 同じ 2 つの item の間の束は曲線・折れ線・曲線・自由な線。線の種類・太さも本体と同じ向き — round2 D4）
        (doc.edges || []).forEach(function (e) {
            var q = geoms[e.id];
            if (!q) { return; }
            var st = edgeStrokeOf(e);
            g.lineWidth = MINIMAP_LINE_WIDTH[st.width] || 1;
            if (g.setLineDash) { g.setLineDash(MINIMAP_LINE_DASH[st.style] || []); }
            g.strokeStyle = colorHex(e.color) || 'rgba(128,128,128,0.9)';
            g.beginPath();
            g.moveTo(q.x1 * s + ox, q.y1 * s + oy);
            if (q.kind === 'poly') { q.pts.slice(1).forEach(function (p) { g.lineTo(p.x * s + ox, p.y * s + oy); }); }
            else if (q.kind === 'cubic') { g.bezierCurveTo(q.c1x * s + ox, q.c1y * s + oy, q.c2x * s + ox, q.c2y * s + oy, q.x2 * s + ox, q.y2 * s + oy); }
            else if (q.kind === 'spline' && q.segs) {
                // 手動の曲線（spec 20261211-1925-canvas-line-bend-points — 本体と同じ形）
                q.segs.forEach(function (sg) { g.bezierCurveTo(sg.c1x * s + ox, sg.c1y * s + oy, sg.c2x * s + ox, sg.c2y * s + oy, sg.x2 * s + ox, sg.y2 * s + oy); });
            }
            else if (q.curved) { g.quadraticCurveTo(q.cx * s + ox, q.cy * s + oy, q.x2 * s + ox, q.y2 * s + oy); }
            else { g.lineTo(q.x2 * s + ox, q.y2 * s + oy); }
            g.stroke();
        });
        if (g.setLineDash) { g.setLineDash([]); }
        g.strokeStyle = 'rgba(59,130,246,0.9)';
        g.lineWidth = 1.5;
        g.strokeRect(viewRect.x * s + ox, viewRect.y * s + oy, viewRect.w * s, viewRect.h * s);
        return { scale: s, ox: ox, oy: oy };
    }

    // ── アイコンのいちばん多い色（spec 20261211-1911-canvas-frame-style-icon-frame D4 — 「フレームにする」の色）──
    //   host が読んだ画像（data URL — 同じ origin なので canvas が汚れず画素を読める。webview の画像の URL は別 origin で読めない）を小さな canvas に
    //   描いて数える: 白・透明・灰色に近い色（黒も）を除き、近い色をまとめた（成分ごとに 16 段）中でいちばん画素の多いまとまりの平均の色。白に近い
    //   淡い色（DOMINANT_PALE_LUMINANCE — 白の地で線・中の 12% が見えない）は、ほかの色の画素が十分あればそちらのまとまりを選ぶ（淡い色しか無い
    //   ときだけ淡い色）。色の画素が少なすぎる（白黒・灰色だけのアイコン）なら null（= 既定の色）。画素を読めない SVG（読み込めない・canvas が
    //   汚れた）は中の fill / stroke / stop-color の色を数える（書かれた回数 — 面積は分からない。淡い色は同じく後回し）

    /** 数える画像の大きさ（長い辺の画素 — 小さなアイコンは元の大きさのまま） */
    var DOMINANT_SAMPLE_PX = 64;
    /** これより透明な画素は数えない（縁のなめらかにした所 — 色が背景の透明と混ざる） */
    var DOMINANT_MIN_ALPHA = 200;
    /** いちばん大きい成分といちばん小さい成分の差がこれより小さい = 灰色に近い（白・黒も） */
    var DOMINANT_MIN_CHROMA = 40;
    /** どの成分もこれ以上 = 白に近い */
    var DOMINANT_WHITE_MIN = 225;
    /** 色の画素が不透明な画素のこの割合より少なければ「色が取れない」（灰色のアイコンの小さな色の点・縁の端数） */
    var DOMINANT_MIN_SHARE = 0.02;
    /**
     * 相対輝度（WCAG — 0〜1）がこれより大きい色 = 白に近い淡い色（白の地とのコントラストが 1.6 : 1 に届かない — 明るいテーマで線も中の 12% も
     * ほとんど見えない。例 Azure の #c8e6fb・#50e6ff。AWS のアイコン 1842 件の色はどれも 0.3 以下で変わらない — 2026-12-11 に数えた）。ほかの色の
     * 画素が DOMINANT_MIN_SHARE あればそちらを選ぶ
     */
    var DOMINANT_PALE_LUMINANCE = 0.6;

    /** 白・灰色（黒も）に近くない色か（0〜255 の成分） */
    function isColorfulRgb(r, g, b) {
        var mx = Math.max(r, g, b), mn = Math.min(r, g, b);
        return mx - mn >= DOMINANT_MIN_CHROMA && mn < DOMINANT_WHITE_MIN;
    }

    /** 白に近い淡い色か（0〜255 の成分 — 相対輝度が DOMINANT_PALE_LUMINANCE より大きい） */
    function isPaleRgb(r, g, b) {
        var lin = function (v) { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
        return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b) > DOMINANT_PALE_LUMINANCE;
    }

    /**
     * 画素（RGBA の並び — getImageData の data）でいちばん多い色 '#rrggbb'（白・透明・灰色に近い色を除く。淡い色はほかの色の画素が十分あれば
     * 後回し — まとまりの淡さはまとまりの真ん中の色で決める）。取れなければ null
     */
    function dominantColorOfPixels(data) {
        var buckets = Object.create(null), opaque = 0, colorful = 0, strong = 0, best = null, bestStrong = null;
        for (var i = 0; i + 3 < data.length; i += 4) {
            if (data[i + 3] < DOMINANT_MIN_ALPHA) { continue; }
            opaque++;
            var r = data[i], g = data[i + 1], b = data[i + 2];
            if (!isColorfulRgb(r, g, b)) { continue; }
            colorful++;
            var k = ((r >> 4) << 8) | ((g >> 4) << 4) | (b >> 4);
            var c = buckets[k] || (buckets[k] = { n: 0, r: 0, g: 0, b: 0, pale: isPaleRgb(((r >> 4) << 4) + 8, ((g >> 4) << 4) + 8, ((b >> 4) << 4) + 8) });
            c.n++; c.r += r; c.g += g; c.b += b;
            if (!best || c.n > best.n) { best = c; }
            if (!c.pale) {
                strong++;
                if (!bestStrong || c.n > bestStrong.n) { bestStrong = c; }
            }
        }
        var min = Math.max(1, opaque * DOMINANT_MIN_SHARE);
        if (!best || colorful < min) { return null; }
        var pick = bestStrong && strong >= min ? bestStrong : best;
        return '#' + hex2(pick.r / pick.n) + hex2(pick.g / pick.n) + hex2(pick.b / pick.n);
    }

    /**
     * SVG の文字の中の色（fill / stroke / stop-color の #hex・rgb()）でいちばん多く書かれている色（白・透明・灰色に近い色を除く。淡い色はほかの
     * 色があれば後回し）。無ければ null
     */
    function svgDominantColor(text) {
        var counts = Object.create(null), best = null, bestStrong = null, m;
        var re = /(?:fill|stroke|stop-color)\s*[:=]\s*["']?\s*(#[0-9a-f]{6}\b|#[0-9a-f]{3}\b|rgba?\([^)]*\))/gi;
        var s = String(text || '');
        while ((m = re.exec(s)) !== null) {
            var c = parseCssColor(m[1]);
            if (!c || c.a < 0.5) { continue; }
            var r = parseInt(c.hex.slice(1, 3), 16), g = parseInt(c.hex.slice(3, 5), 16), b = parseInt(c.hex.slice(5, 7), 16);
            if (!isColorfulRgb(r, g, b)) { continue; }
            counts[c.hex] = (counts[c.hex] || 0) + 1;
            if (!best || counts[c.hex] > counts[best]) { best = c.hex; }
            if (!isPaleRgb(r, g, b) && (!bestStrong || counts[c.hex] > counts[bestStrong])) { bestStrong = c.hex; }
        }
        return bestStrong || best;
    }

    /**
     * 画像（data URL）のいちばん多い色 '#rrggbb' | null（Promise — 失敗しても reject しない）。SVG は画素を読めなければ中の色を数える
     */
    function imageDominantColor(dataUrl) {
        return new Promise(function (resolve) {
            var url = String(dataUrl || '');
            if (!/^data:image\/[a-z0-9.+-]+;base64,/i.test(url)) { resolve(null); return; }
            var svgText = null, sm = /^data:image\/svg\+xml;base64,(.*)$/i.exec(url);
            if (sm) { try { svgText = atob(sm[1]); } catch (e) { svgText = null; } }
            var fallback = function () { resolve(svgText !== null ? svgDominantColor(svgText) : null); };
            var img = new Image();
            img.onload = function () {
                try {
                    var nw = img.naturalWidth || DOMINANT_SAMPLE_PX, nh = img.naturalHeight || DOMINANT_SAMPLE_PX;
                    var k = Math.min(1, DOMINANT_SAMPLE_PX / Math.max(nw, nh));
                    var w = Math.max(1, Math.round(nw * k)), h = Math.max(1, Math.round(nh * k));
                    var cv = document.createElement('canvas');
                    cv.width = w; cv.height = h;
                    var g = cv.getContext('2d', { willReadFrequently: true });
                    if (!g) { fallback(); return; }
                    g.drawImage(img, 0, 0, w, h);
                    resolve(dominantColorOfPixels(g.getImageData(0, 0, w, h).data));
                } catch (e) { fallback(); }   // canvas が汚れた（読めない）など
            };
            img.onerror = fallback;
            img.src = url;
        });
    }

    // ── 書き出し（spec 20261208-1211-canvas-selection-image D5）──
    //   画面に描いた item・線の DOM（renderItems / renderEdges が描いたもの）を、計算済みの見た目のまま純粋な SVG に描き直す
    //   （foreignObject を使わない — 保存した SVG をほかのアプリでも開ける）。白地・明るいテーマ・選んだ印なしの見た目にするのは
    //   呼ぶ側（canvas.js の withExportLook — 読む間だけ root を明るいテーマにする）。
    //   箱 = 地の色・縁（実線 / 破線 / 点線・辺ごとの太さと色・角の丸み）・影・overflow の切り抜き・不透明度。文字 = 画面の行のまま
    //   （Range で 1 文字ずつの位置を読み、行ごとの text。省略記号・行数の制限も）。画像 = host が読んだ data URL（読めなければ枠だけ）。
    //   図形・ファイルのアイコン・線 = svg の中身を計算済みの塗り・線で写す（矢じりは線の色ごとの marker — SVG 1.1 の orient="auto"）。
    //   🔴 XSS / 壊れた XML: 文字は全部エスケープし、XML に入れられない文字を落とす（item の文字・id はファイルの中身 — 外から作れる）。
    //   path の d・points などは数と記号だけのものを写す

    var EXPORT_BG = '#ffffff';
    var EXPORT_SAFE_GEO = /^[0-9eE+\-.,\s%MmLlHhVvCcSsQqTtAaZz]*$/;
    var EXPORT_SAFE_TRANSFORM = /^[A-Za-z0-9\s(),.+\-]*$/;
    /**
     * 埋め込む画像の href の形（全体 — base64 の文字だけ。属性のまま xlink:href="…" に入れる — 引用符・< を通さない）。CanvasRender.exportSvg は
     * 公開の口なので、呼ぶ側（canvas.js の EXPORT_DATA_URL_RE）の検査に頼らずここでも確かめる（保存した SVG はブラウザで開くと script が動く文書）
     */
    var EXPORT_IMAGE_HREF = /^data:image\/[a-z0-9.+-]+;base64,[A-Za-z0-9+\/]*={0,2}$/i;

    /** XML の文字にできないもの（制御文字・対になっていないサロゲート・U+FFFE / U+FFFF）を落とす */
    function xmlSafe(v) {
        var s = String(v === undefined || v === null ? '' : v);
        if (!/[\x00-\x08\x0B\x0C\x0E-\x1F\uD800-\uDFFF\uFFFE\uFFFF]/.test(s)) { return s; }
        var out = '';
        for (var i = 0; i < s.length; i++) {
            var c = s.charCodeAt(i);
            if (c >= 0xD800 && c <= 0xDBFF) {
                var d = s.charCodeAt(i + 1);
                if (d >= 0xDC00 && d <= 0xDFFF) { out += s.charAt(i) + s.charAt(i + 1); i++; }
                continue;
            }
            if (c >= 0xDC00 && c <= 0xDFFF) { continue; }
            if ((c < 0x20 && c !== 0x09 && c !== 0x0A && c !== 0x0D) || c === 0xFFFE || c === 0xFFFF) { continue; }
            out += s.charAt(i);
        }
        return out;
    }

    function escText(v) { return xmlSafe(v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'); }
    function escAttr(v) { return escText(v).replace(/"/g, '&quot;').replace(/[\t\n\r]/g, ' '); }

    /** 数を SVG に書く形（小数 2 桁・-0 は 0・数でなければ 0） */
    function fx(n) {
        var v = Math.round(Number(n) * 100) / 100;
        return isFinite(v) && v !== 0 ? String(v) : '0';
    }

    function pxOf(v) { var n = parseFloat(v); return isFinite(n) ? n : 0; }

    /** CSS の長さ（px か % — % は base に対して） */
    function lenOf(v, base) {
        var s = String(v || '');
        var n = parseFloat(s);
        if (!isFinite(n)) { return 0; }
        return /%$/.test(s) ? n / 100 * base : n;
    }

    var _exportColorCtx = null;

    /** 0〜255 を 2 桁の 16 進に */
    function hex2(n) {
        var v = Math.max(0, Math.min(255, Math.round(n)));
        return (v < 16 ? '0' : '') + v.toString(16);
    }

    function alphaOf(v) {
        if (v === undefined || v === null || v === '') { return 1; }
        var s = String(v);
        var n = parseFloat(s);
        if (!isFinite(n)) { return 1; }
        return /%$/.test(s) ? n / 100 : n;
    }

    /**
     * 計算済みの色（rgb() / rgba() / color(srgb …) / #hex、ほかは 1 画素に塗って読む）→ { hex: '#rrggbb', a: 0〜1 }。
     * 透明・none・読めない色は null（塗らない）
     */
    function parseCssColor(v) {
        var s = String(v || '').trim();
        if (!s || s === 'none' || s === 'transparent' || /^url\(/i.test(s) || /^context-/i.test(s)) { return null; }
        var r, g, b, a = 1, m;
        if ((m = /^rgba?\(\s*([-\d.]+)[\s,]+([-\d.]+)[\s,]+([-\d.]+)(?:\s*[,/]\s*([\d.]+%?))?\s*\)$/i.exec(s))) {
            r = +m[1]; g = +m[2]; b = +m[3]; a = alphaOf(m[4]);
        } else if ((m = /^color\(\s*srgb\s+([-\d.e]+)\s+([-\d.e]+)\s+([-\d.e]+)(?:\s*\/\s*([\d.]+%?))?\s*\)$/i.exec(s))) {
            r = +m[1] * 255; g = +m[2] * 255; b = +m[3] * 255; a = alphaOf(m[4]);
        } else if ((m = /^#([0-9a-f]{3,8})$/i.exec(s))) {
            var h = m[1];
            if (h.length === 3 || h.length === 4) { h = h.split('').map(function (c) { return c + c; }).join(''); }
            r = parseInt(h.slice(0, 2), 16); g = parseInt(h.slice(2, 4), 16); b = parseInt(h.slice(4, 6), 16);
            a = h.length === 8 ? parseInt(h.slice(6, 8), 16) / 255 : 1;
        } else {
            // ほかの色の書き方（oklch など）: 1 画素に塗って読む（sRGB の canvas）
            try {
                if (!_exportColorCtx) {
                    var cv = document.createElement('canvas');
                    cv.width = 1; cv.height = 1;
                    _exportColorCtx = cv.getContext('2d', { willReadFrequently: true });
                }
                var x = _exportColorCtx;
                if (!x) { return null; }
                x.clearRect(0, 0, 1, 1);
                x.fillStyle = 'rgba(0, 0, 0, 0)';
                x.fillStyle = s;
                x.fillRect(0, 0, 1, 1);
                var px = x.getImageData(0, 0, 1, 1).data;
                r = px[0]; g = px[1]; b = px[2]; a = px[3] / 255;
            } catch (e) { return null; }
        }
        if (![r, g, b, a].every(isFinite) || !(a > 0.001)) { return null; }
        return { hex: '#' + hex2(r) + hex2(g) + hex2(b), a: Math.round(Math.min(1, a) * 1000) / 1000 };
    }

    /** 塗り / 線の属性（a < 1 なら opacity も） */
    function paintOf(kind, c) {
        if (!c) { return ' ' + kind + '="none"'; }
        return ' ' + kind + '="' + c.hex + '"' + (c.a < 1 ? ' ' + kind + '-opacity="' + c.a + '"' : '');
    }

    /** 角ごとの丸み（{ x, y } の 4 つ — 左上・右上・右下・左下）。辺より長ければ全部を同じ割合で縮める（CSS の決まり） */
    function cornerRadii(cs, r) {
        var out = ['TopLeft', 'TopRight', 'BottomRight', 'BottomLeft'].map(function (n) {
            var v = String(cs['border' + n + 'Radius'] || '0').trim().split(/\s+/);
            var cx = Math.max(0, lenOf(v[0], r.w)), cy = Math.max(0, lenOf(v.length > 1 ? v[1] : v[0], r.h));
            return cx > 0 && cy > 0 ? { x: cx, y: cy } : { x: 0, y: 0 };
        });
        return fitRadii(out, r.w, r.h);
    }

    /** 角の丸み（4 つ）が w × h の辺より長ければ、全部を同じ割合で縮める（CSS の決まり — cornerRadii・影の path） */
    function fitRadii(out, w, h) {
        var lim = function (len, a, b) { return a + b > 0 ? len / (a + b) : Infinity; };
        var f = Math.min(1, lim(w, out[0].x, out[1].x), lim(w, out[3].x, out[2].x), lim(h, out[0].y, out[3].y), lim(h, out[1].y, out[2].y));
        if (f < 1) { out.forEach(function (c) { c.x *= f; c.y *= f; }); }
        return out;
    }

    /** 縁の内側の丸み（外の丸み − 縁の太さ） */
    function innerRadii(c, bt, br, bb, bl) {
        var k = function (o, w, h) { var x = Math.max(0, o.x - w), y = Math.max(0, o.y - h); return x > 0 && y > 0 ? { x: x, y: y } : { x: 0, y: 0 }; };
        return [k(c[0], bl, bt), k(c[1], br, bt), k(c[2], br, bb), k(c[3], bl, bb)];
    }

    /** 角ごとに丸めた四角の path（c が無い・どの角も 0 なら角のある四角） */
    function roundedRectPath(x, y, w, h, c) {
        if (!(w > 0) || !(h > 0)) { return ''; }
        if (!c || c.every(function (k) { return !k.x; })) {
            return 'M' + fx(x) + ',' + fx(y) + 'H' + fx(x + w) + 'V' + fx(y + h) + 'H' + fx(x) + 'Z';
        }
        var tl = c[0], tr = c[1], br = c[2], bl = c[3];
        var arc = function (k, ex, ey) { return k.x ? 'A' + fx(k.x) + ',' + fx(k.y) + ' 0 0 1 ' + fx(ex) + ',' + fx(ey) : ''; };
        return 'M' + fx(x + tl.x) + ',' + fx(y) +
            'H' + fx(x + w - tr.x) + arc(tr, x + w, y + tr.y) +
            'V' + fx(y + h - br.y) + arc(br, x + w - br.x, y + h) +
            'H' + fx(x + bl.x) + arc(bl, x, y + h - bl.y) +
            'V' + fx(y + tl.y) + arc(tl, x + tl.x, y) + 'Z';
    }

    /**
     * 書き出しの途中の状態: out = 本体の部品・defs = clipPath / filter / marker・bounds = 描いたものの world の範囲・
     * wr = .canvas-world の client の左上（client → world の変換）・scale = 表示の倍率・shadowPaths = 影を filter でなく path で描く（PDF —
     * exportShadowPaths）
     */
    function newExportCtx(o) {
        return {
            out: [], defs: [], seq: 0, bounds: null, clip: null, markers: {}, metrics: {}, mctx: null, missing: 0,
            prefix: 'fx' + Math.random().toString(36).slice(2, 7) + '-',
            wr: o.world.getBoundingClientRect(), scale: o.scale > 0 ? o.scale : 1,
            imageHref: typeof o.imageHref === 'function' ? o.imageHref : function () { return null; },
            frameColor: parseCssColor(o.frameColor) || { hex: '#d1d1d6', a: 1 },
            shadowPaths: o.shadows === 'paths'
        };
    }

    /** client の矩形 → world の矩形 { x, y, w, h } */
    function toWorldRect(X, r) {
        return { x: (r.left - X.wr.left) / X.scale, y: (r.top - X.wr.top) / X.scale, w: r.width / X.scale, h: r.height / X.scale };
    }

    /** 描いたものの範囲に足す（overflow で切る箱の中なら、その箱で切った分だけ — 切られて見えない文字の行で範囲を広げない） */
    function addBounds(X, x, y, w, h) {
        if (![x, y, w, h].every(isFinite)) { return; }
        var c = X.clip;
        if (c) {
            var x1 = Math.min(x + w, c.x + c.w), y1 = Math.min(y + h, c.y + c.h);
            x = Math.max(x, c.x); y = Math.max(y, c.y);
            w = x1 - x; h = y1 - y;
            if (w < 0 || h < 0) { return; }
        }
        var b = X.bounds;
        if (!b) { X.bounds = { minX: x, minY: y, maxX: x + w, maxY: y + h }; return; }
        b.minX = Math.min(b.minX, x); b.minY = Math.min(b.minY, y);
        b.maxX = Math.max(b.maxX, x + w); b.maxY = Math.max(b.maxY, y + h);
    }

    function nextId(X, kind) { return X.prefix + kind + (X.seq++); }

    /** 計算済みの box-shadow（色が先 — Chromium の形）→ [{ dx, dy, blur, color }]。inset は描かない */
    function parseShadows(v) {
        var s = String(v || '').trim();
        if (!s || s === 'none') { return []; }
        var parts = [], depth = 0, cur = '';
        for (var i = 0; i < s.length; i++) {
            var ch = s.charAt(i);
            if (ch === '(') { depth++; } else if (ch === ')') { depth--; }
            if (ch === ',' && !depth) { parts.push(cur); cur = ''; } else { cur += ch; }
        }
        parts.push(cur);
        var out = [];
        parts.forEach(function (p) {
            p = p.trim();
            if (!p || /\binset\b/i.test(p)) { return; }
            var cm = /(rgba?\([^)]*\)|color\([^)]*\)|#[0-9a-f]{3,8}\b)/i.exec(p);
            var col = parseCssColor(cm ? cm[1] : 'rgb(0, 0, 0)');
            if (!col) { return; }
            var lens = (cm ? p.replace(cm[1], ' ') : p).trim().split(/\s+/).map(pxOf);
            out.push({ dx: lens[0] || 0, dy: lens[1] || 0, blur: Math.max(0, lens[2] || 0), color: col });
        });
        return out;
    }

    /** 影の filter（SVG 1.1 の部品だけ — ほかのアプリでも出る）。CSS と同じく最初の影がいちばん上 */
    function shadowFilter(X, shadows, r) {
        var m = 0;
        shadows.forEach(function (s) { m = Math.max(m, Math.abs(s.dx) + Math.abs(s.dy) + s.blur * 2); });
        var id = nextId(X, 'f');
        var f = '<filter id="' + id + '" filterUnits="userSpaceOnUse" x="' + fx(r.x - m) + '" y="' + fx(r.y - m) + '" width="' + fx(r.w + 2 * m) +
            '" height="' + fx(r.h + 2 * m) + '" color-interpolation-filters="sRGB">';
        shadows.forEach(function (s, i) {
            f += '<feGaussianBlur in="SourceAlpha" stdDeviation="' + fx(s.blur / 2) + '" result="b' + i + '"/>' +
                '<feOffset in="b' + i + '" dx="' + fx(s.dx) + '" dy="' + fx(s.dy) + '" result="o' + i + '"/>' +
                '<feFlood flood-color="' + s.color.hex + '" flood-opacity="' + s.color.a + '" result="k' + i + '"/>' +
                '<feComposite in="k' + i + '" in2="o' + i + '" operator="in" result="s' + i + '"/>';
        });
        f += '<feMerge>';
        for (var j = shadows.length - 1; j >= 0; j--) { f += '<feMergeNode in="s' + j + '"/>'; }
        X.defs.push(f + '</feMerge></filter>');
        return id;
    }

    /** 影のぼかしを近似する段（正規分布の 1/8・3/8・5/8・7/8 の分位点 — 標準偏差の倍数。exportShadowPaths） */
    var SHADOW_PATH_STEPS = [-1.15, -0.32, 0.32, 1.15];

    /**
     * 影を filter（ぼかし）を使わずに、半透明の角丸の四角の path を重ねて描く（spec 20261213-2155-canvas-export-whole D9 — PDF: Chromium の印刷は
     * filter を画像にする（付箋 1 枚に画像 2 つ）。path ならベクターのまま・印刷も速い）。ぼかし（標準偏差 = blur / 2 — shadowFilter と同じ）の
     * 濃さの変わり方を、分位点（SHADOW_PATH_STEPS）だけ広げた / 縮めた四角 4 枚で近似する（全部が重なる所の濃さ = 影の色の濃さ。ぼかしの無い影は
     * 1 枚）。角の丸みも同じだけ広げる / 縮める。CSS と同じく最初の影がいちばん上
     */
    function exportShadowPaths(X, shadows, r, radii) {
        for (var i = shadows.length - 1; i >= 0; i--) {
            var s = shadows[i], sd = s.blur / 2;
            var steps = sd > 0 ? SHADOW_PATH_STEPS : [0];
            var op = Math.round((1 - Math.pow(1 - s.color.a, 1 / steps.length)) * 1000) / 1000;
            if (!(op > 0)) { continue; }
            steps.forEach(function (z) {
                var d = z * sd, w = r.w + 2 * d, h = r.h + 2 * d;
                if (!(w > 0) || !(h > 0)) { return; }
                var k = fitRadii(radii.map(function (c) {
                    var x = Math.max(0, c.x + d), y = Math.max(0, c.y + d);
                    return x > 0 && y > 0 ? { x: x, y: y } : { x: 0, y: 0 };
                }), w, h);
                var p = roundedRectPath(r.x + s.dx - d, r.y + s.dy - d, w, h, k);
                if (p) { X.out.push('<path d="' + p + '" fill="' + s.color.hex + '" fill-opacity="' + op + '"/>'); }
            });
        }
    }

    /** 箱の縁（辺ごと { w, style, color }）を描く。4 辺が同じなら 1 つの輪（破線・点線は真ん中の線）、違えば辺ごとの台形で切った輪 */
    function exportBorders(X, r, radii, sides) {
        var t = sides[0], rt = sides[1], b = sides[2], l = sides[3];
        var same = sides.every(function (s) { return !!s.color && s.w === t.w && s.style === t.style && s.color.hex === t.color.hex && s.color.a === t.color.a; });
        if (same && (t.style === 'dashed' || t.style === 'dotted')) {
            var hw = t.w / 2;
            var mid = roundedRectPath(r.x + hw, r.y + hw, r.w - t.w, r.h - t.w, radii.map(function (c) {
                var x = Math.max(0, c.x - hw), y = Math.max(0, c.y - hw);
                return x > 0 && y > 0 ? { x: x, y: y } : { x: 0, y: 0 };
            }));
            if (!mid) { return; }
            var dash = t.style === 'dashed' ? fx(t.w * 3) + ' ' + fx(t.w * 3) : '0 ' + fx(t.w * 2);
            X.out.push('<path d="' + mid + '" fill="none"' + paintOf('stroke', t.color) + ' stroke-width="' + fx(t.w) + '" stroke-dasharray="' + dash + '"' +
                (t.style === 'dotted' ? ' stroke-linecap="round"' : '') + '/>');
            return;
        }
        var outer = roundedRectPath(r.x, r.y, r.w, r.h, radii);
        var inner = roundedRectPath(r.x + l.w, r.y + t.w, r.w - l.w - rt.w, r.h - t.w - b.w, innerRadii(radii, t.w, rt.w, b.w, l.w));
        var ring = outer + inner;
        if (same) { X.out.push('<path d="' + ring + '" fill-rule="evenodd"' + paintOf('fill', t.color) + '/>'); return; }
        var x0 = r.x, y0 = r.y, x1 = r.x + r.w, y1 = r.y + r.h, ix0 = x0 + l.w, iy0 = y0 + t.w, ix1 = x1 - rt.w, iy1 = y1 - b.w;
        var polys = [
            [[x0, y0], [x1, y0], [ix1, iy0], [ix0, iy0]],
            [[x1, y0], [x1, y1], [ix1, iy1], [ix1, iy0]],
            [[x1, y1], [x0, y1], [ix0, iy1], [ix1, iy1]],
            [[x0, y1], [x0, y0], [ix0, iy0], [ix0, iy1]]
        ];
        // 細い辺を先に（角で重なる所は太い辺が上 — リンクカードの左の太い縁）
        [0, 1, 2, 3].sort(function (p, q) { return sides[p].w - sides[q].w; }).forEach(function (i) {
            var s = sides[i];
            if (!s.color || !(s.w > 0)) { return; }
            var cid = nextId(X, 'c');
            X.defs.push('<clipPath id="' + cid + '"><polygon points="' + polys[i].map(function (p) { return fx(p[0]) + ',' + fx(p[1]); }).join(' ') + '"/></clipPath>');
            X.out.push('<path d="' + ring + '" fill-rule="evenodd" clip-path="url(#' + cid + ')"' + paintOf('fill', s.color) + '/>');
        });
    }

    /** 箱（HTML の要素）の影・地の色・縁。描くものが無ければ何もしない。範囲は呼ぶ側（文字・item の箱）が数える */
    function exportBox(X, r, cs) {
        if (!(r.w > 0) || !(r.h > 0)) { return; }
        var bg = parseCssColor(cs.backgroundColor);
        var sides = ['Top', 'Right', 'Bottom', 'Left'].map(function (s) {
            var st = cs['border' + s + 'Style'], w = pxOf(cs['border' + s + 'Width']);
            var col = st === 'none' || st === 'hidden' || !(w > 0) ? null : parseCssColor(cs['border' + s + 'Color']);
            return { w: col ? w : 0, style: st, color: col };
        });
        var shadows = parseShadows(cs.boxShadow);
        var bordered = sides.some(function (s) { return !!s.color; });
        if (!bg && !bordered && !shadows.length) { return; }
        var radii = cornerRadii(cs, r);
        var outer = roundedRectPath(r.x, r.y, r.w, r.h, radii);
        if (shadows.length && X.shadowPaths) { exportShadowPaths(X, shadows, r, radii); }
        else if (shadows.length) { X.out.push('<path d="' + outer + '" fill="#000000" filter="url(#' + shadowFilter(X, shadows, r) + ')"/>'); }
        if (bg) { X.out.push('<path d="' + outer + '"' + paintOf('fill', bg) + '/>'); }
        if (bordered) { exportBorders(X, r, radii, sides); }
    }

    /** overflow で切る要素の切り抜き（縁の内側 — 内側の丸み）。id を返す */
    function exportClip(X, r, cs) {
        var bt = pxOf(cs.borderTopWidth), br = pxOf(cs.borderRightWidth), bb = pxOf(cs.borderBottomWidth), bl = pxOf(cs.borderLeftWidth);
        var w = Math.max(0, r.w - bl - br), h = Math.max(0, r.h - bt - bb);
        var d = roundedRectPath(r.x + bl, r.y + bt, w, h, innerRadii(cornerRadii(cs, r), bt, br, bb, bl));
        var id = nextId(X, 'c');
        X.defs.push('<clipPath id="' + id + '">' + (d ? '<path d="' + d + '"/>' : '<rect x="0" y="0" width="0" height="0"/>') + '</clipPath>');
        return id;
    }

    var _graphemeSegmenter = null;

    /** 文字を書記素（絵文字・結合文字を割らない）ごとに: [{ i, j, s }]（Intl.Segmenter が無ければコードポイントごと） */
    function graphemesOf(text) {
        var out = [];
        if (_graphemeSegmenter === null) {
            try { _graphemeSegmenter = typeof Intl !== 'undefined' && typeof Intl.Segmenter === 'function' ? new Intl.Segmenter(undefined, { granularity: 'grapheme' }) : false; } catch (e) { _graphemeSegmenter = false; }
        }
        if (_graphemeSegmenter) {
            var it = _graphemeSegmenter.segment(text)[Symbol.iterator]();
            for (var r = it.next(); !r.done; r = it.next()) { out.push({ i: r.value.index, j: r.value.index + r.value.segment.length, s: r.value.segment }); }
            return out;
        }
        for (var i = 0; i < text.length; i++) {
            var c = text.charCodeAt(i), n = c >= 0xD800 && c <= 0xDBFF && i + 1 < text.length ? 2 : 1;
            out.push({ i: i, j: i + n, s: text.substr(i, n) });
            i += n - 1;
        }
        return out;
    }

    /**
     * 文字の書き方の属性と、行の上端から基準線までの割合（ratio — 1 行の文字の箱の高さに対して。font の ascent / (ascent + descent)）・
     * 省略記号の幅。同じ書き方は 1 回だけ測る
     */
    function exportFont(X, cs) {
        var key = cs.fontStyle + '|' + cs.fontWeight + '|' + cs.fontSize + '|' + cs.fontFamily + '|' + cs.letterSpacing;
        if (X.metrics[key]) { return X.metrics[key]; }
        var size = pxOf(cs.fontSize), ratio = 0.8, ell = size;
        try {
            var ctx = X.mctx || (X.mctx = document.createElement('canvas').getContext('2d'));
            if (ctx) {
                ctx.font = (cs.fontStyle || 'normal') + ' ' + (cs.fontWeight || '400') + ' ' + cs.fontSize + ' ' + cs.fontFamily;
                var m = ctx.measureText('Hg');
                var a = m.fontBoundingBoxAscent, d = m.fontBoundingBoxDescent;
                if (isFinite(a) && isFinite(d) && a + d > 0) { ratio = a / (a + d); }
                ell = ctx.measureText('…').width;
            }
        } catch (e) { /* 既定の割合のまま */ }
        var ls = cs.letterSpacing === 'normal' ? 0 : pxOf(cs.letterSpacing);
        var w = String(cs.fontWeight || '400');
        var attrs = ' font-family="' + escAttr(cs.fontFamily) + '" font-size="' + fx(size) + '"' +
            (w !== '400' && w !== 'normal' ? ' font-weight="' + escAttr(w) + '"' : '') +
            (cs.fontStyle && cs.fontStyle !== 'normal' ? ' font-style="' + escAttr(cs.fontStyle) + '"' : '') +
            (ls ? ' letter-spacing="' + fx(ls) + '"' : '');
        var css = (cs.fontStyle || 'normal') + ' ' + (cs.fontWeight || '400') + ' ' + cs.fontSize + ' ' + cs.fontFamily;
        return (X.metrics[key] = { ratio: ratio, ellipsis: ell + ls, attrs: attrs, css: css, spacing: ls });
    }

    /** font で測った文字の幅（字間を足す）— 画面で省略して隠した文字の位置は当てにならない（0 幅の箱のことがある）ので、省略する行はこれで詰める */
    function measureWidth(X, font, str) {
        var ctx = X.mctx;
        if (!ctx) { return str.length * 8; }
        if (ctx.font !== font.css) { ctx.font = font.css; }
        return ctx.measureText(str).width + font.spacing * Array.from(str).length;
    }

    /** 文字の箱（内容の右の端 — 省略記号を入れる所）: client の矩形から縁・余白を除く */
    function contentRight(X, el, cs) {
        var r = toWorldRect(X, el.getBoundingClientRect());
        return r.x + r.w - pxOf(cs.borderRightWidth) - pxOf(cs.paddingRight);
    }

    /**
     * 文字の node を画面の行のまま text にする: 1 書記素ずつの位置（Range — 画面に描いた行の折り返し・中央寄せ・字間のまま）を行に
     * まとめ、行ごとに 1 つの text（基準線 = 行の文字の箱の上端 + 高さ × ratio）。text-align が中央・右の行は真ん中・右の端を基準に
     * （ほかの font で開いてもずれない）。1 行で省略（text-overflow: ellipsis）・行数の制限（-webkit-line-clamp）は画面と同じく … を付ける
     */
    function exportTextNode(X, node) {
        var text = node.nodeValue;
        var el = node.parentElement;
        if (!text || !el) { return; }
        var cs = getComputedStyle(el);
        if (cs.visibility === 'hidden') { return; }
        var color = parseCssColor(cs.color);
        if (!color) { return; }
        var keepBreaks = /^(pre|pre-wrap|pre-line|break-spaces)$/.test(cs.whiteSpace);
        var range = document.createRange();
        var lines = [], cur = null, forceNew = false;
        // 横書きの行は上から順に並ぶ — 切り抜き（overflow）の下の端より下に来た字からは見えないので測らない（長い文の残りを 1 字ずつ測らない）
        var clipBottom = X.clip && /^horizontal/.test(cs.writingMode || 'horizontal-tb') ? X.clip.y + X.clip.h : Infinity;
        var gs = graphemesOf(text);
        for (var gi = 0; gi < gs.length; gi++) {
            var g = gs[gi];
            if (keepBreaks && /^[\r\n]+$/.test(g.s)) { forceNew = true; continue; }
            range.setStart(node, g.i);
            range.setEnd(node, g.j);
            var rs = range.getClientRects();
            if (!rs.length) { continue; }
            var w = toWorldRect(X, rs[rs.length - 1]);
            if (!(w.h > 0)) { continue; }
            if (w.y >= clipBottom) { break; }
            var overlap = cur ? Math.min(cur.top + cur.h, w.y + w.h) - Math.max(cur.top, w.y) : 0;
            if (!cur || forceNew || overlap < Math.min(cur.h, w.h) * 0.5) {
                cur = { top: w.y, h: w.h, glyphs: [] };
                lines.push(cur);
                forceNew = false;
            }
            cur.glyphs.push({ s: g.s, x: w.x, r: w.x + w.w, space: /^\s+$/.test(g.s), tab: g.s.indexOf('\t') >= 0 });
        }
        if (!lines.length) { return; }
        var font = exportFont(X, cs);
        var ta = String(cs.textAlign || '');
        var anchor = /center/.test(ta) ? 'middle' : (/right|end/.test(ta) ? 'end' : 'start');
        var clamp = parseInt(cs.webkitLineClamp || cs.getPropertyValue('-webkit-line-clamp'), 10);
        var oneLineEllipsis = cs.textOverflow === 'ellipsis' && /^(nowrap|pre)$/.test(cs.whiteSpace) && cs.overflowX !== 'visible';
        // 1 行で省略している（はみ出している）か: 要素の中身の幅で見る（省略で隠した文字の箱の位置は当てにならない）
        var overflowing = oneLineEllipsis && el.scrollWidth > el.clientWidth + 0.5;
        var limitRight = oneLineEllipsis || clamp > 0 ? contentRight(X, el, cs) : Infinity;
        if (clamp > 0 && lines.length > clamp) {
            lines = lines.slice(0, clamp);
            lines[clamp - 1].clamped = true;
        }
        var upper = cs.textTransform === 'uppercase', lower = cs.textTransform === 'lowercase';
        lines.forEach(function (ln) {
            var gl = ln.glyphs, end = gl.length, start = 0;
            while (end > 0 && gl[end - 1].space) { end--; }   // 行の末の空白は描かない（pre-wrap ではみ出してぶら下がる）
            if (anchor !== 'start') { while (start < end && gl[start].space) { start++; } }
            if (start >= end) { return; }
            var cl = X.clip;
            if (cl && (ln.top >= cl.y + cl.h || ln.top + ln.h <= cl.y)) { return; }   // 切られて見えない行（はみ出した文字）は描かない
            var parts = gl.slice(start, end);
            var cut = ln.clamped || (oneLineEllipsis && (overflowing || parts[parts.length - 1].r > limitRight + 0.5));
            var str = '', left = parts[0].x, right = parts[0].x, chunks = null;
            var cased = function (t) { return upper ? t.toUpperCase() : (lower ? t.toLowerCase() : t); };
            if (cut) {
                // 省略記号が入る所まで（行の頭から font で測って詰める）+ …
                var avail = limitRight - font.ellipsis - left, acc = 0;
                for (var k = 0; k < parts.length; k++) {
                    var mw = measureWidth(X, font, parts[k].s);
                    if (acc + mw > avail + 0.01) { break; }
                    acc += mw;
                    str += parts[k].s;
                }
                str = str.replace(/\s+$/, '') + '…';
                right = Math.min(limitRight, left + acc + font.ellipsis);
            } else {
                for (var i = 0; i < parts.length; i++) {
                    str += parts[i].s;
                    right = Math.max(right, parts[i].r);
                }
                if (parts.some(function (p) { return p.tab; })) {
                    // タブ（pre-wrap の文字 — 画面は tab-size の幅）は SVG では空白 1 つ分になる → タブの所で区切り、続きの字を画面の位置から
                    // 書く（区切った塊ごとの tspan x — 行の揃え方に依らず画面の位置。タブそのものは描かない）
                    chunks = [];
                    var chunk = null;
                    parts.forEach(function (p) {
                        if (p.tab) { chunk = null; return; }
                        if (!chunk) { chunk = { x: p.x, s: '' }; chunks.push(chunk); }
                        chunk.s += p.s;
                    });
                }
            }
            var y = fx(ln.top + ln.h * font.ratio);
            if (chunks) {
                X.out.push('<text y="' + y + '"' + font.attrs + paintOf('fill', color) + ' xml:space="preserve">' + chunks.map(function (c) {
                    return '<tspan x="' + fx(c.x) + '">' + escText(cased(c.s)) + '</tspan>';
                }).join('') + '</text>');
            } else {
                var x = anchor === 'middle' ? (left + right) / 2 : (anchor === 'end' ? right : left);
                X.out.push('<text x="' + fx(x) + '" y="' + y + '"' + font.attrs + paintOf('fill', color) +
                    (anchor !== 'start' ? ' text-anchor="' + anchor + '"' : '') + ' xml:space="preserve">' + escText(cased(str)) + '</text>');
            }
            addBounds(X, left, ln.top, right - left, ln.h);
        });
    }

    /**
     * 画像の要素（img）: host が読んだ data URL を埋め込む（object-fit の contain = meet・cover = slice — 箱で切る）。
     * 読めなかった画像は箱の枠だけ（D3 のエッジケース — 書き出しは続ける。数は X.missing）。埋め込む画像は item の src、img に
     * data-canvas-src があればその src（フレームの角のアイコン — spec 20261211-1911-canvas-frame-style-icon-frame D5）
     */
    function exportImg(X, img, cs, it) {
        var r = toWorldRect(X, img.getBoundingClientRect());
        if (!(r.w > 0) || !(r.h > 0)) { return; }
        addBounds(X, r.x, r.y, r.w, r.h);
        var own = img.getAttribute('data-canvas-src');
        var href = own !== null ? X.imageHref(own) : (it ? X.imageHref(it.src) : null);
        if (typeof href !== 'string' || !EXPORT_IMAGE_HREF.test(href)) {
            X.missing++;
            X.out.push('<rect x="' + fx(r.x + 0.5) + '" y="' + fx(r.y + 0.5) + '" width="' + fx(Math.max(0, r.w - 1)) + '" height="' + fx(Math.max(0, r.h - 1)) +
                '" fill="none"' + paintOf('stroke', X.frameColor) + ' stroke-width="1"/>');
            return;
        }
        var fit = cs.objectFit;
        var par = fit === 'cover' ? 'xMidYMid slice' : (fit === 'fill' ? 'none' : 'xMidYMid meet');
        var geo = ' x="' + fx(r.x) + '" y="' + fx(r.y) + '" width="' + fx(r.w) + '" height="' + fx(r.h) + '"';
        var tag = '<image' + geo + ' preserveAspectRatio="' + par + '" xlink:href="' + href + '"/>';
        if (fit === 'cover') {
            var cid = nextId(X, 'c');
            X.defs.push('<clipPath id="' + cid + '"><rect' + geo + '/></clipPath>');
            tag = '<g clip-path="url(#' + cid + ')">' + tag + '</g>';
        }
        X.out.push(tag);
    }

    /** marker の中の塗り・線（context-stroke = 線の色。ほかは計算済みの色） */
    function markerPaint(v, lineColor) {
        if (/^context-stroke$/i.test(String(v || '').trim())) { return lineColor; }
        return parseCssColor(v);
    }

    /**
     * 線の矢じり（marker-start / marker-end の計算済みの値 url(#id)）を、線の色ごとの marker にする（SVG 1.1: orient="auto" —
     * 始点の auto-start-reverse は中身を ref の点で 180° 回す）。id を返す（無い・読めない marker は null）
     */
    function exportMarker(X, value, which, lineColor) {
        var m = /url\(\s*["']?[^"')#]*#([^"')\s]+)["']?\s*\)/.exec(String(value || ''));
        var mk = m ? document.getElementById(m[1]) : null;
        if (!mk || mk.localName !== 'marker') { return null; }
        var col = lineColor || { hex: '#000000', a: 1 };
        var key = m[1] + '|' + col.hex + '|' + col.a + '|' + which;
        if (X.markers[key]) { return X.markers[key]; }
        var num = function (a, d) { var v = mk.getAttribute(a); return v !== null && /^-?[\d.]+$/.test(v.trim()) ? v.trim() : d; };
        var refX = num('refX', '0'), refY = num('refY', '0');
        var vb = mk.getAttribute('viewBox');
        var orient = String(mk.getAttribute('orient') || '0').trim();
        var units = mk.getAttribute('markerUnits') === 'userSpaceOnUse' ? 'userSpaceOnUse' : 'strokeWidth';
        var inner = '';
        Array.prototype.forEach.call(mk.children, function (p) {
            var geo = EXPORT_SHAPE_ATTRS[p.localName];
            if (!geo) { return; }
            var pcs = getComputedStyle(p);
            var f = markerPaint(pcs.fill, col), s = markerPaint(pcs.stroke, col), sw = pxOf(pcs.strokeWidth);
            if (!f && !(s && sw > 0)) { return; }
            inner += '<' + p.localName + geoAttrs(p, geo) + paintOf('fill', f) +
                (s && sw > 0 ? paintOf('stroke', s) + ' stroke-width="' + fx(sw) + '"' + (pcs.strokeLinejoin && pcs.strokeLinejoin !== 'miter' ? ' stroke-linejoin="' + escAttr(pcs.strokeLinejoin) + '"' : '') : '') + '/>';
        });
        if (!inner) { return null; }
        if (orient === 'auto-start-reverse') {
            if (which === 'start') { inner = '<g transform="rotate(180 ' + refX + ' ' + refY + ')">' + inner + '</g>'; }
            orient = 'auto';
        } else if (orient !== 'auto' && !/^-?[\d.]+(deg)?$/.test(orient)) { orient = 'auto'; }
        var id = nextId(X, 'm');
        X.defs.push('<marker id="' + id + '"' + (vb && EXPORT_SAFE_GEO.test(vb) ? ' viewBox="' + vb + '"' : '') + ' refX="' + refX + '" refY="' + refY +
            '" markerWidth="' + num('markerWidth', '3') + '" markerHeight="' + num('markerHeight', '3') + '" orient="' + orient + '" markerUnits="' + units +
            '" overflow="visible">' + inner + '</marker>');
        X.markers[key] = id;
        return id;
    }

    /** svg の形の要素ごとに写す形の属性（数と記号だけのもの — EXPORT_SAFE_GEO） */
    var EXPORT_SHAPE_ATTRS = {
        path: ['d'], polygon: ['points'], polyline: ['points'], circle: ['cx', 'cy', 'r'], ellipse: ['cx', 'cy', 'rx', 'ry'],
        rect: ['x', 'y', 'width', 'height', 'rx', 'ry'], line: ['x1', 'y1', 'x2', 'y2']
    };

    function geoAttrs(n, names) {
        var s = '';
        names.forEach(function (a) {
            var v = n.getAttribute(a);
            if (v !== null && v !== '' && EXPORT_SAFE_GEO.test(v)) { s += ' ' + a + '="' + v.replace(/\s+/g, ' ').trim() + '"'; }
        });
        return s;
    }

    /** svg の中の文字（線のラベル）: 縁取り（paint-order: stroke — 下に線の色で太く）を先に、上に塗りの文字 */
    function exportSvgText(X, n, cs) {
        var str = n.textContent || '';
        if (!/\S/.test(str)) { return; }
        var x = n.getAttribute('x'), y = n.getAttribute('y');
        if (!/^-?[\d.eE+-]+$/.test(String(x)) || !/^-?[\d.eE+-]+$/.test(String(y))) { return; }
        var fill = parseCssColor(cs.fill), stroke = parseCssColor(cs.stroke), sw = pxOf(cs.strokeWidth);
        var anchor = cs.textAnchor === 'middle' || cs.textAnchor === 'end' ? cs.textAnchor : 'start';
        var base = ' x="' + fx(x) + '" y="' + fx(y) + '"' + exportFont(X, cs).attrs + (anchor !== 'start' ? ' text-anchor="' + anchor + '"' : '') + ' xml:space="preserve"';
        if (stroke && sw > 0) {
            X.out.push('<text' + base + paintOf('fill', stroke) + paintOf('stroke', stroke) + ' stroke-width="' + fx(sw) + '" stroke-linejoin="round">' + escText(str) + '</text>');
        }
        if (fill) { X.out.push('<text' + base + paintOf('fill', fill) + '>' + escText(str) + '</text>'); }
        var br = n.getBoundingClientRect();
        if (br.width || br.height) { var w = toWorldRect(X, br); addBounds(X, w.x - sw / 2, w.y - sw / 2, w.w + sw, w.h + sw); }
    }

    /**
     * svg の中の 1 つの要素を写す（g は transform ごと中へ・形は計算済みの塗り・線・破線・端・矢じり・不透明度で・文字は exportSvgText）。
     * t.scale = この svg の中の 1 単位が world の何 px か（vector-effect: non-scaling-stroke の線の太さを戻す）
     */
    function exportSvgNode(X, n, t) {
        if (!n || n.nodeType !== 1) { return; }
        var tag = n.localName;
        if (tag !== 'g' && tag !== 'text' && !EXPORT_SHAPE_ATTRS[tag]) { return; }   // defs・marker・foreignObject・script などは写さない
        var cs = getComputedStyle(n);
        if (cs.display === 'none' || cs.visibility === 'hidden') { return; }
        var op = parseFloat(cs.opacity);
        if (isFinite(op) && op <= 0) { return; }
        var opAttr = isFinite(op) && op < 1 ? ' opacity="' + fx(op) + '"' : '';
        if (tag === 'g') {
            var tr = n.getAttribute('transform');
            X.out.push('<g' + (tr && EXPORT_SAFE_TRANSFORM.test(tr) ? ' transform="' + tr + '"' : '') + opAttr + '>');
            for (var c = n.firstElementChild; c; c = c.nextElementSibling) { exportSvgNode(X, c, t); }
            X.out.push('</g>');
            return;
        }
        if (tag === 'text') { exportSvgText(X, n, cs); return; }
        var fill = parseCssColor(cs.fill), stroke = parseCssColor(cs.stroke), sw = pxOf(cs.strokeWidth);
        if (cs.vectorEffect === 'non-scaling-stroke' && t.scale > 0) { sw = sw / t.scale; }
        if (!(sw > 0)) { stroke = null; }
        if (!fill && !stroke) { return; }   // 当たり判定だけの透明な線（canvas-edge-hit）など
        var s = '<' + tag + geoAttrs(n, EXPORT_SHAPE_ATTRS[tag]) + paintOf('fill', fill) + (fill && cs.fillRule === 'evenodd' ? ' fill-rule="evenodd"' : '');
        if (stroke) {
            s += paintOf('stroke', stroke) + ' stroke-width="' + fx(sw) + '"';
            var dash = String(cs.strokeDasharray || 'none');
            if (dash !== 'none') {
                var ds = (dash.match(/[\d.]+/g) || []).map(function (v) { return fx(cs.vectorEffect === 'non-scaling-stroke' && t.scale > 0 ? parseFloat(v) / t.scale : parseFloat(v)); });
                if (ds.length) { s += ' stroke-dasharray="' + ds.join(' ') + '"'; }
            }
            if (cs.strokeLinecap && cs.strokeLinecap !== 'butt') { s += ' stroke-linecap="' + escAttr(cs.strokeLinecap) + '"'; }
            if (cs.strokeLinejoin && cs.strokeLinejoin !== 'miter') { s += ' stroke-linejoin="' + escAttr(cs.strokeLinejoin) + '"'; }
        }
        var mPad = 0;
        if (stroke && (tag === 'path' || tag === 'line' || tag === 'polyline' || tag === 'polygon')) {
            [['start', cs.markerStart], ['end', cs.markerEnd]].forEach(function (mv) {
                var id = mv[1] && mv[1] !== 'none' ? exportMarker(X, mv[1], mv[0], stroke) : null;
                if (id) {
                    s += ' marker-' + mv[0] + '="url(#' + id + ')"';
                    mPad = Math.max(mPad, 10 * sw);   // 矢じりの幅（marker の大きさ × 線の太さ — 範囲に入れる目安。半分を四方へ）
                }
            });
        }
        X.out.push(s + opAttr + '/>');
        var br = n.getBoundingClientRect();
        if (br.width || br.height) {
            var w = toWorldRect(X, br), pad = (stroke ? sw * t.scale / 2 : 0) + mPad * t.scale / 2;
            addBounds(X, w.x - pad, w.y - pad, w.w + 2 * pad, w.h + 2 * pad);
        }
    }

    /**
     * インラインの svg（図形の形・ファイルのアイコン）: viewBox と preserveAspectRatio から world への変換を求め、中身を写す。
     * overflow が見える svg の外へはみ出た線もそのまま（図形の縁の線）
     */
    function exportInlineSvg(X, svg) {
        var r = toWorldRect(X, svg.getBoundingClientRect());
        var sx = 1, sy = 1, tx = r.x, ty = r.y;
        var vb = svg.viewBox && svg.viewBox.baseVal;
        if (vb && vb.width > 0 && vb.height > 0) {
            sx = r.w / vb.width; sy = r.h / vb.height;
            var par = svg.preserveAspectRatio && svg.preserveAspectRatio.baseVal;
            var align = par ? par.align : 6;   // 1 = none、2〜10 = xMinYMin 〜 xMaxYMax（6 = xMidYMid）
            if (align !== 1) {
                var k = par && par.meetOrSlice === 2 ? Math.max(sx, sy) : Math.min(sx, sy);
                var ax = (align - 2) % 3, ay = Math.floor((align - 2) / 3);
                tx += (r.w - vb.width * k) * ax / 2;
                ty += (r.h - vb.height * k) * ay / 2;
                sx = sy = k;
            }
            tx -= vb.x * sx;
            ty -= vb.y * sy;
        }
        if (!isFinite(sx) || !isFinite(sy) || !(sx > 0) || !(sy > 0)) { return; }
        X.out.push('<g transform="matrix(' + fx(sx) + ' 0 0 ' + fx(sy) + ' ' + fx(tx) + ' ' + fx(ty) + ')">');
        var t = { scale: Math.sqrt(sx * sy) };
        for (var c = svg.firstElementChild; c; c = c.nextElementSibling) { exportSvgNode(X, c, t); }
        X.out.push('</g>');
    }

    /** HTML の要素（item とその中）を写す: 箱（影・地・縁）→ overflow の切り抜きの中に子（文字・画像・svg・子の要素）。不透明度は g */
    function exportHtml(X, node, it) {
        if (node.nodeType === 3) { exportTextNode(X, node); return; }
        if (node.nodeType !== 1) { return; }
        if (node.namespaceURI === SVG_NS) {
            if (node.localName === 'svg' && getComputedStyle(node).display !== 'none') { exportInlineSvg(X, node); }
            return;
        }
        var cs = getComputedStyle(node);
        if (cs.display === 'none') { return; }
        if (node.localName === 'img') { if (cs.visibility !== 'hidden') { exportImg(X, node, cs, it); } return; }
        var op = parseFloat(cs.opacity);
        if (isFinite(op) && op <= 0) { return; }
        var r = toWorldRect(X, node.getBoundingClientRect());
        var open = 0, outerClip = X.clip;
        if (isFinite(op) && op < 1) { X.out.push('<g opacity="' + fx(op) + '">'); open++; }
        if (cs.visibility !== 'hidden') { exportBox(X, r, cs); }
        if (cs.overflowX !== 'visible' || cs.overflowY !== 'visible') {
            X.out.push('<g clip-path="url(#' + exportClip(X, r, cs) + ')">');
            open++;
            // 子の範囲はこの箱の縁の内側で切る（外の箱の切り抜きとも重ねる）
            var bl = pxOf(cs.borderLeftWidth), bt = pxOf(cs.borderTopWidth);
            var inner = { x: r.x + bl, y: r.y + bt, w: Math.max(0, r.w - bl - pxOf(cs.borderRightWidth)), h: Math.max(0, r.h - bt - pxOf(cs.borderBottomWidth)) };
            if (outerClip) {
                var ix = Math.max(inner.x, outerClip.x), iy = Math.max(inner.y, outerClip.y);
                inner = { x: ix, y: iy, w: Math.max(0, Math.min(inner.x + inner.w, outerClip.x + outerClip.w) - ix), h: Math.max(0, Math.min(inner.y + inner.h, outerClip.y + outerClip.h) - iy) };
            }
            X.clip = inner;
        }
        for (var c = node.firstChild; c; c = c.nextSibling) { exportHtml(X, c, it); }
        X.clip = outerClip;
        while (open-- > 0) { X.out.push('</g>'); }
    }

    /** 線（renderEdges が描いた g.canvas-edge）を写す。線の svg（.canvas-edges）は world の原点に置いてある — その位置へ */
    function exportEdgeEl(X, g) {
        var svg = g.ownerSVGElement;
        var r = svg ? toWorldRect(X, svg.getBoundingClientRect()) : { x: 0, y: 0 };
        var moved = Math.abs(r.x) > 0.01 || Math.abs(r.y) > 0.01;
        if (moved) { X.out.push('<g transform="translate(' + fx(r.x) + ',' + fx(r.y) + ')">'); }
        exportSvgNode(X, g, { scale: 1 });
        if (moved) { X.out.push('</g>'); }
    }

    /**
     * 選んだもの（items — 正典の重なり順に並べ直す・edges）を SVG の部品にする（spec 20261208-1211-canvas-selection-image D1 / D3 / D5）。
     * 重なりは画面と同じ: レイヤーごとに、そのレイヤーの item（描く重なりの順 — フレームが下: spec 20261212-1730-canvas-zorder-step-frame-fill D5 の
     * paintOrderedItems）→ そのレイヤーの線。範囲は item の箱・はみ出した文字（フレームの
     * 名前・アイコンの名前）・線（矢じり・ラベル）を合わせ、まわりに pad（world px — 整数にそろえる）。影は範囲に入れない（余白に出る）
     * @param {object} o { doc, itemIds, edgeIds, itemEl(id) → 画面の item の要素, edgeEl(id) → 画面の線の g, world: .canvas-world,
     *                     scale: 表示の倍率, imageHref(src) → data URL | null, frameColor: 読めない画像の枠の色, pad,
     *                     shadows: 'paths' = 影を filter でなく半透明の path で（PDF — spec 20261213-2155-canvas-export-whole D9。既定は filter） }
     * @returns {{ x, y, width, height, defs, body, missingImages }} | null（描くものが無い）
     */
    function exportSvg(o) {
        var M = window.CanvasModel, doc = o.doc, info = M.layerInfo(doc);
        var X = newExportCtx(o);
        var want = Object.create(null), wantE = Object.create(null);
        (o.itemIds || []).forEach(function (id) { want[id] = true; });
        (o.edgeIds || []).forEach(function (id) { wantE[id] = true; });
        var slots = [];
        var slot = function (k) { return slots[k] || (slots[k] = { items: [], edges: [] }); };
        M.paintOrderedItems(doc).forEach(function (it) { if (it && want[it.id]) { slot(M.layerIndexOf(info, it)).items.push(it); } });
        (doc.edges || []).forEach(function (e) { if (e && wantE[e.id]) { slot(M.layerIndexOf(info, e)).edges.push(e); } });
        slots.forEach(function (L) {
            if (!L) { return; }
            L.items.forEach(function (it) {
                var el = o.itemEl(it.id);
                if (!el) { return; }
                X.out.push('<g data-item-id="' + escAttr(it.id) + '">');
                addBounds(X, Number(it.x), Number(it.y), Number(it.w), Number(it.h));
                exportHtml(X, el, it);
                X.out.push('</g>');
            });
            L.edges.forEach(function (e) {
                var g = o.edgeEl(e.id);
                if (!g) { return; }
                X.out.push('<g data-edge-id="' + escAttr(e.id) + '">');
                exportEdgeEl(X, g);
                X.out.push('</g>');
            });
        });
        if (!X.bounds) { return null; }
        var pad = typeof o.pad === 'number' ? o.pad : 16;
        var x0 = Math.floor(X.bounds.minX) - pad, y0 = Math.floor(X.bounds.minY) - pad;
        var x1 = Math.ceil(X.bounds.maxX) + pad, y1 = Math.ceil(X.bounds.maxY) + pad;
        return { x: x0, y: y0, width: Math.max(1, x1 - x0), height: Math.max(1, y1 - y0), defs: X.defs.join(''), body: X.out.join(''), missingImages: X.missing };
    }

    /** exportSvg の部品を 1 つの SVG の文書にする（白地 — D2）。width / height = 画素の大きさ（保存は world の大きさ・PNG は倍率を掛けた大きさ） */
    function exportSvgString(part, width, height) {
        var vb = part.x + ' ' + part.y + ' ' + part.width + ' ' + part.height;
        return '<svg xmlns="' + SVG_NS + '" xmlns:xlink="http://www.w3.org/1999/xlink" version="1.1" width="' + Math.max(1, Math.round(width)) +
            '" height="' + Math.max(1, Math.round(height)) + '" viewBox="' + vb + '">' +
            (part.defs ? '<defs>' + part.defs + '</defs>' : '') +
            '<rect x="' + part.x + '" y="' + part.y + '" width="' + part.width + '" height="' + part.height + '" fill="' + EXPORT_BG + '"/>' +
            part.body + '</svg>';
    }

    /** 文字（UTF-8）を base64 に（大きな SVG でも btoa に渡せる大きさに分けて） */
    function utf8Base64(s) {
        var bytes = new TextEncoder().encode(s), bin = '';
        for (var i = 0; i < bytes.length; i += 0x8000) { bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000)); }
        return btoa(bin);
    }

    /** data URL（base64）→ Blob（toBlob の無い canvas の代わり） */
    function dataUrlToBlob(url) {
        var m = /^data:([^;,]+);base64,(.*)$/.exec(String(url || ''));
        if (!m) { throw new Error('not a base64 data URL'); }
        var bin = atob(m[2]), bytes = new Uint8Array(bin.length);
        for (var i = 0; i < bin.length; i++) { bytes[i] = bin.charCodeAt(i); }
        return new Blob([bytes], { type: m[1] });
    }

    /** Blob → data URL（host へ送る PNG） */
    function blobToDataUrl(blob) {
        return new Promise(function (resolve, reject) {
            var fr = new FileReader();
            fr.onload = function () { resolve(String(fr.result || '')); };
            fr.onerror = function () { reject(fr.error || new Error('png read failed')); };
            fr.readAsDataURL(blob);
        });
    }

    /**
     * SVG の文書を width × height の PNG（Blob — webview のクリップボードへそのまま渡せる）にする（白地）。SVG は data: URL の img で読む（blob: URL
     * の SVG は canvas を汚して書き出せない — Chromium）。中の画像（data URL）が描けるのを待ってから描く（decode）。失敗は reject
     */
    function rasterizeSvgBlob(svgText, width, height) {
        return new Promise(function (resolve, reject) {
            var img = new Image();
            var draw = function () {
                try {
                    var c = document.createElement('canvas');
                    c.width = width; c.height = height;
                    var g = c.getContext('2d');
                    if (!g) { reject(new Error('no 2d context')); return; }
                    g.fillStyle = EXPORT_BG;
                    g.fillRect(0, 0, width, height);
                    g.drawImage(img, 0, 0, width, height);
                    if (typeof c.toBlob !== 'function') { resolve(dataUrlToBlob(c.toDataURL('image/png'))); return; }
                    c.toBlob(function (blob) {
                        if (!blob) { reject(new Error('png encode failed')); return; }
                        resolve(blob);
                    }, 'image/png');
                } catch (e) { reject(e); }
            };
            img.onload = function () {
                if (typeof img.decode === 'function') { img.decode().then(draw, draw); } else { draw(); }
            };
            img.onerror = function () { reject(new Error('svg load failed')); };
            try { img.src = 'data:image/svg+xml;base64,' + utf8Base64(svgText); } catch (e) { reject(e); }
        });
    }

    /** rasterizeSvgBlob の PNG を data URL で */
    function rasterizeSvg(svgText, width, height) {
        return rasterizeSvgBlob(svgText, width, height).then(blobToDataUrl);
    }

    /** 画面の線の g（renderEdges の覚え — 書き出し・選んだ印を外すとき） */
    function edgeElementOf(group0, id) {
        var cache = group0 && group0.__canvasEdgeCache;
        return cache && cache[id] ? cache[id].g : null;
    }

    // ── spec 20261208-1235-canvas-as-attachment D10: キャンバスの止まった絵（md の中のキャンバス）──
    //   正典 canvas-model の中身（parseCanvas の canvas）から直接 SVG の文字を作る。exportSvg（選んだ所の画像）は画面の要素から写すが、md の中には
    //   描いた画面が無いので、ここは model から描く。重なり（描く重なりの順 — 正典 paintOrderedItems: レイヤーの順 → 同じレイヤーの中はフレームが下。
    //   線はそのレイヤーの item の後 — exportSvg と同じ）・形
    //   （shapeGeometry）・線（正典 edgeGeometries / edgePathD・矢じり・線の種類と太さ）・色（colorHex / frameColorHex — 検査した値だけ）・フレームの
    //   見た目（正典 frameStyle）は画面と同じ。文字は foreignObject の中の XHTML（折り返し・大きさは canvas.css と同じ値）。非表示のレイヤーは描かない。
    //   地は白（選んだ所の画像の書き出しと同じ — EXPORT_BG）。画像は opts.imageHref(src) の data URL（base64 の画像の形だけ — EXPORT_IMAGE_HREF）。
    //   🔴 XSS: 文字・名前・ラベル・URL は escText / escAttr を通す。色は検査した値だけ。返す SVG は CSS の背景の画像として使う（script は動かない）

    var STATIC_FONT = "-apple-system, BlinkMacSystemFont, 'Segoe UI', 'Hiragino Sans', 'Hiragino Kaku Gothic ProN', 'Noto Sans CJK JP', 'Noto Sans JP', 'Yu Gothic UI', Meiryo, sans-serif";
    var STATIC_C = {
        text: '#1f2328', text2: '#52525b', text3: '#64646c', border: 'rgba(0,0,0,0.12)', borderStrong: 'rgba(0,0,0,0.3)',
        accent: '#3b82f6', edge: '#64748b', danger: '#ef4444', card: '#ffffff', subtle: 'rgba(0,0,0,0.03)',
        // 既定のフレームの中（spec 20261212-1730 の 2026-12-13 の改め — 画面と同じ不透明な色: 既定の薄い灰色を白の地と混ぜた色）
        frameBg: frameDefaultFillMix({ r: 255, g: 255, b: 255 }) || '#fafafa'
    };
    var STATIC_EDGE_WIDTH = { thin: 1, normal: 2, thick: 4 };
    var STATIC_EDGE_DASH = { dashed: { thin: '6 4', normal: '8 6', thick: '14 9' }, dotted: { thin: '0 4', normal: '0 6', thick: '0 10' } };
    var STATIC_FILE_COLOR = { pdf: '#dc2626', doc: '#2563eb', sheet: '#16a34a', slides: '#ea580c' };
    var STATIC_ITEM_DEFAULT_COLOR = { sticky: '#eab308', shape: '#3b82f6' };
    /** 線の色・矢じりの塗りに使える形（検査した hex か、ここで決めた既定の色だけ） */
    var STATIC_SAFE_PAINT = /^(#[0-9a-f]{3}([0-9a-f]{3})?|rgba\(\d+,\d+,\d+,(0|1|0?\.\d+)\)|none)$/i;

    /** 色（hex）を白と pct % で混ぜた不透明な色（canvas.css の color-mix(in srgb, 色 pct%, #fff) と同じ式）。形が違えば null */
    function staticMix(hex, pct) {
        var c = hexRgb(hex);
        if (!c) { return null; }
        var a = pct / 100;
        var m = function (v) { return Math.round(v * a + 255 * (1 - a)); };
        return '#' + hex2(m(c.r)) + hex2(m(c.g)) + hex2(m(c.b));
    }

    function staticPaint(v, fallback) {
        var s = String(v || '');
        return STATIC_SAFE_PAINT.test(s) ? s : fallback;
    }

    /** 文字の箱（foreignObject の中の XHTML の div — 折り返しは CSS）。css は呼ぶ側が決めた値だけ（文字は escText） */
    function staticTextBox(x, y, w, h, text, css) {
        if (text === undefined || text === null || text === '') { return ''; }
        return '<foreignObject x="' + fx(x) + '" y="' + fx(y) + '" width="' + fx(Math.max(1, w)) + '" height="' + fx(Math.max(1, h)) + '">' +
            '<div xmlns="http://www.w3.org/1999/xhtml" style="' + escAttr('box-sizing:border-box;width:100%;height:100%;margin:0;overflow:hidden;' +
            'white-space:pre-wrap;overflow-wrap:anywhere;font-family:' + STATIC_FONT + ';font-size:14px;line-height:1.4;color:' + STATIC_C.text + ';' + (css || '')) + '">' +
            escText(text) + '</div></foreignObject>';
    }

    function staticRect(x, y, w, h, attrs) {
        return '<rect x="' + fx(x) + '" y="' + fx(y) + '" width="' + fx(Math.max(0, w)) + '" height="' + fx(Math.max(0, h)) + '"' + (attrs || '') + '/>';
    }

    /** 画像の要素（href は base64 の画像の data URL だけ — 違えば ''） */
    function staticImage(href, x, y, w, h) {
        if (!href || !EXPORT_IMAGE_HREF.test(String(href))) { return ''; }
        return '<image x="' + fx(x) + '" y="' + fx(y) + '" width="' + fx(Math.max(1, w)) + '" height="' + fx(Math.max(1, h)) +
            '" preserveAspectRatio="xMidYMid meet" xlink:href="' + href + '" href="' + href + '"/>';
    }

    /** 範囲を広げる */
    function staticGrow(X, x, y, w, h) {
        if (!isFinite(x) || !isFinite(y) || !isFinite(w) || !isFinite(h)) { return; }
        var b = X.bounds;
        if (!b) { X.bounds = { minX: x, minY: y, maxX: x + w, maxY: y + h }; return; }
        b.minX = Math.min(b.minX, x); b.minY = Math.min(b.minY, y);
        b.maxX = Math.max(b.maxX, x + w); b.maxY = Math.max(b.maxY, y + h);
    }

    /** リンクカードの種類（fractal:// の形から — 解けなければ ''） */
    function staticLinkKind(url) {
        var u = String(url || '');
        if (!/^fractal:\/\/note\//.test(u)) { return ''; }
        if (/\/page\/[^/?]+$/.test(u)) { return 'page'; }
        var m = /^fractal:\/\/note\/[^/]+\/(md|file|canvas)\/[^/?]+$/.exec(u);
        if (m) { return m[1]; }
        if (/^fractal:\/\/note\/[^/]+\/[^/]+\/[^/?]+$/.test(u)) { return 'node'; }
        return /^fractal:\/\/note\/[^/]+\/[^/?]+$/.test(u) ? 'out' : '';
    }

    function staticShape(X, it) {
        var M = window.CanvasModel;
        var hex = colorHex(it.color) || STATIC_ITEM_DEFAULT_COLOR.shape;
        var body = staticMix(hex, 22) || '#ffffff';
        var geo = shapeGeometry(it.shape, it.w, it.h);
        var s = '<g transform="translate(' + fx(it.x) + ',' + fx(it.y) + ')">';
        geo.paths.forEach(function (p) {
            var paint = p.kind === 'solid' ? ' fill="' + hex + '"' : (p.kind === 'line' || p.kind === 'dash' ? ' fill="none"' : ' fill="' + body + '"');
            var stroke = ' stroke="' + hex + '" stroke-width="' + (p.kind === 'dash' ? '1.5" stroke-dasharray="6 5' : '2') + '"';
            s += p.points ? '<polygon points="' + escAttr(p.points) + '"' + paint + stroke + '/>' : '<path d="' + escAttr(p.d) + '"' + paint + stroke + '/>';
        });
        var t = geo.text || { l: 8, t: 8, r: 8, b: 8 };
        var L = t.l === null || t.l === undefined ? 0 : t.l, T = t.t === null || t.t === undefined ? 0 : t.t;
        if (geo.label === 'class') {
            var secs = M && typeof M.classSections === 'function' ? M.classSections(it) : [it.text || '', '', ''];
            var nameH = Math.min(it.h, 32);
            s += staticTextBox(0, 0, it.w, nameH, secs[0], 'padding:6px 8px;font-size:13px;font-weight:600;text-align:center;');
            var rest = Math.max(0, it.h - nameH), half = rest / 2;
            [1, 2].forEach(function (i) {
                var y0 = nameH + (i - 1) * half;
                s += '<path d="M1,' + fx(y0) + 'H' + fx(Math.max(1, it.w - 1)) + '" stroke="' + hex + '" stroke-width="1.5" fill="none"/>';
                s += staticTextBox(0, y0, it.w, half, secs[i], 'padding:4px 8px;font-size:13px;text-align:left;');
            });
        } else if (geo.label === 'below') {
            s += staticTextBox(L, it.h + 4, Math.max(1, it.w - L - (t.r || 0)), 40, it.text, 'font-size:12px;text-align:center;color:' + STATIC_C.text2 + ';');
            staticGrow(X, it.x + L, it.y + it.h, Math.max(1, it.w - L - (t.r || 0)), 44);
        } else if (geo.label === 'beside') {
            s += staticTextBox(L, 0, 240, Math.max(it.h, 20), it.text, 'font-size:12px;white-space:pre;text-align:left;color:' + STATIC_C.text2 + ';');
            staticGrow(X, it.x + L, it.y, 240, Math.max(it.h, 20));
        } else {
            var R = t.r === null || t.r === undefined ? 0 : t.r, B = t.b === null || t.b === undefined ? 0 : t.b;
            var aw = Math.max(1, it.w - L - R), ah = Math.max(1, it.h - T - B);
            var top = geo.label === 'note';
            s += staticTextBox(L, T, aw, ah, it.text, 'display:flex;align-items:' + (top ? 'flex-start' : 'center') + ';justify-content:' + (top ? 'flex-start' : 'center') +
                ';text-align:' + (top ? 'left' : 'center') + ';');
        }
        return s + '</g>';
    }

    function staticFrame(X, it) {
        var M = window.CanvasModel;
        var st = M && typeof M.frameStyle === 'function' ? M.frameStyle(it) : { corner: 'round', lineStyle: 'dashed', stroke: null, fill: null, icon: null };
        var sh = frameColorHex(st.stroke, it), fh = frameColorHex(st.fill, it);
        var stroke = sh === 'none' ? 'none' : (sh || STATIC_C.borderStrong);
        var fill = fh === 'none' ? 'none' : (fh ? (frameFillMix(fh, { r: 255, g: 255, b: 255 }) || STATIC_C.frameBg) : STATIC_C.frameBg);
        var rx = st.corner === 'square' ? 0 : 6;
        var s = staticRect(it.x + 0.75, it.y + 0.75, it.w - 1.5, it.h - 1.5, ' rx="' + rx + '" fill="' + staticPaint(fill, STATIC_C.frameBg) + '" stroke="' +
            staticPaint(stroke, STATIC_C.borderStrong) + '" stroke-width="1.5"' + (st.lineStyle === 'solid' ? '' : ' stroke-dasharray="6 4"'));
        if (st.icon && X.imageHref) {
            var side = Math.min(32, it.w, it.h);
            s += staticImage(X.imageHref(st.icon.src), it.x, it.y, side, side);
        }
        if (it.text) {
            s += staticTextBox(it.x, it.y - 22, Math.max(it.w, 40), 20, it.text, 'padding:0 2px;font-size:13px;font-weight:600;white-space:nowrap;text-overflow:ellipsis;color:' + STATIC_C.text2 + ';');
            staticGrow(X, it.x, it.y - 22, Math.max(it.w, 40), 22);
        }
        return s;
    }

    function staticImageItem(X, it) {
        var M = window.CanvasModel;
        var isIcon = !!(M && typeof M.isIconImage === 'function' && M.isIconImage(it));
        var href = X.imageHref ? X.imageHref(it.src) : null;
        var s = '';
        if (!isIcon) { s += staticRect(it.x, it.y, it.w, it.h, ' rx="4" fill="' + STATIC_C.subtle + '"'); }
        var img = staticImage(href, it.x, it.y, it.w, it.h);
        if (img) { s += img; } else {
            s += staticRect(it.x, it.y, it.w, it.h, ' rx="4" fill="' + STATIC_C.subtle + '" stroke="' + STATIC_C.border + '"');
            s += staticTextBox(it.x, it.y, it.w, it.h, X.msgs.canvasImageMissing || 'Image not available', 'padding:8px;font-size:12px;color:' + STATIC_C.text3 + ';');
        }
        if (isIcon && typeof it.label === 'string' && it.label) {
            var lines = Math.min(50, it.label.split('\n').length);
            var lw = Math.max(it.w, 160);
            s += staticTextBox(it.x + it.w / 2 - lw / 2, it.y + it.h + 4, lw, lines * 16 + 2, it.label, 'font-size:12px;line-height:16px;white-space:pre;text-align:center;');
            staticGrow(X, it.x + it.w / 2 - lw / 2, it.y + it.h, lw, lines * 16 + 6);
        }
        return s;
    }

    function staticLink(X, it) {
        var info = X.linkInfo ? X.linkInfo[it.link] : null;
        var kind = (info && info.kind) || staticLinkKind(it.link);
        var missing = !!(info && info.missing);
        var title = info ? (missing ? (X.msgs.canvasLinkNotFound || 'Not found') : (info.title || it.link || '')) : (it.link || '');
        var s = staticRect(it.x + 0.5, it.y + 0.5, it.w - 1, it.h - 1, ' rx="6" fill="' + STATIC_C.card + '" stroke="' + STATIC_C.border + '"');
        s += staticRect(it.x, it.y, 4, it.h, ' fill="' + (missing ? STATIC_C.danger : STATIC_C.accent) + '"');
        s += staticTextBox(it.x + 16, it.y + 10, it.w - 28, 16, linkKindLabel(kind, X.msgs), 'font-size:11px;line-height:16px;white-space:nowrap;text-transform:uppercase;letter-spacing:0.04em;color:' + STATIC_C.text3 + ';');
        s += staticTextBox(it.x + 16, it.y + 30, it.w - 28, 22, title, 'font-size:14px;line-height:20px;font-weight:600;white-space:nowrap;text-overflow:ellipsis;color:' + (missing ? STATIC_C.danger : STATIC_C.text) + ';');
        var excerpt = info && !missing ? info.excerpt : (missing ? it.link : '');
        if (excerpt) {
            s += staticTextBox(it.x + 16, it.y + 56, it.w - 28, Math.max(0, it.h - 64), excerpt, 'font-size:12px;line-height:1.4;color:' + STATIC_C.text2 + ';');
        }
        return s;
    }

    function staticFile(X, it) {
        var srcName = baseNameOf(it.src);
        var fname = it.name || srcName;
        var kindName = srcName || fname;
        var fkind = fileKindOf(kindName);
        var color = STATIC_FILE_COLOR[fkind] || STATIC_C.text2;
        var s = staticRect(it.x + 0.5, it.y + 0.5, it.w - 1, it.h - 1, ' rx="6" fill="' + STATIC_C.card + '" stroke="' + STATIC_C.border + '"');
        var iy = it.y + Math.max(0, (it.h - 24) / 2);
        s += '<g transform="translate(' + fx(it.x + 12) + ',' + fx(iy) + ')" fill="none" stroke="' + color + '" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round">';
        (FILE_ICONS[fkind] || FILE_ICONS.file).forEach(function (p) {
            var a = p[1], attrs = '';
            Object.keys(a).forEach(function (k) { attrs += ' ' + k + '="' + escAttr(a[k]) + '"'; });
            s += '<' + p[0] + attrs + '/>';
        });
        s += '</g>';
        var ext = fileExtOf(kindName);
        var meta = [ext ? ext.toUpperCase() : '', formatFileSize(it.size)].filter(function (x) { return !!x; }).join(' · ');
        var tx = it.x + 46, tw = Math.max(1, it.w - 58);
        s += staticTextBox(tx, it.y + Math.max(0, it.h / 2 - 19), tw, 20, fname, 'font-size:13px;line-height:18px;font-weight:600;white-space:nowrap;text-overflow:ellipsis;');
        s += staticTextBox(tx, it.y + Math.max(0, it.h / 2 + 1), tw, 18, meta, 'font-size:11px;line-height:16px;white-space:nowrap;color:' + STATIC_C.text3 + ';');
        return s;
    }

    function staticItem(X, it) {
        if (it.type === 'sticky') {
            var sh = colorHex(it.color) || STATIC_ITEM_DEFAULT_COLOR.sticky;
            return staticRect(it.x, it.y, it.w, it.h, ' rx="2" fill="' + (staticMix(sh, 32) || '#fef3c7') + '"') +
                staticTextBox(it.x + 12, it.y + 12, it.w - 24, it.h - 24, it.text, '');
        }
        if (it.type === 'text') { return staticTextBox(it.x + 4, it.y + 4, it.w - 8, it.h - 8, it.text, 'font-size:16px;'); }
        if (it.type === 'shape') { return staticShape(X, it); }
        if (it.type === 'frame') { return staticFrame(X, it); }
        if (it.type === 'image') { return staticImageItem(X, it); }
        if (it.type === 'link') { return staticLink(X, it); }
        if (it.type === 'file') { return staticFile(X, it); }
        // この版が知らない種類（新しい版が足したもの）: 枠と「この版では表示できません」（画面と同じ）
        return staticRect(it.x + 0.75, it.y + 0.75, it.w - 1.5, it.h - 1.5, ' rx="6" fill="' + STATIC_C.subtle + '" stroke="' + STATIC_C.borderStrong +
            '" stroke-width="1.5" stroke-dasharray="6 4"') +
            staticTextBox(it.x + 6, it.y + 6, it.w - 12, it.h - 12, X.msgs.canvasItemUnsupported || 'This version cannot show this item',
                'display:flex;align-items:center;justify-content:center;text-align:center;font-size:12px;color:' + STATIC_C.text3 + ';');
    }

    /** 矢じりの marker（形 × 太さ × 色 — 色ごとに 1 つ。白抜きは白で塗って縁は線の色）。id を返す */
    function staticMarker(X, kind, width, color) {
        var m = HEAD_MARKERS[kind] || HEAD_MARKERS.arrow;
        var w = width === 'thin' || width === 'thick' ? width : 'normal';
        var key = kind + '|' + w + '|' + color;
        if (X.markers[key]) { return X.markers[key]; }
        var id = 'm' + (X.seq++);
        var hollow = m.cls === 'canvas-head-hollow';
        X.defs.push('<marker id="' + id + '" viewBox="' + m.viewBox + '" refX="' + m.refX + '" refY="' + m.refY + '" markerWidth="' + m.size[w][0] +
            '" markerHeight="' + m.size[w][1] + '" orient="auto-start-reverse"><path d="' + m.d + '" fill="' + (hollow ? '#ffffff' : color) + '"' +
            (hollow ? ' stroke="' + color + '" stroke-width="1.2"' : '') + '/></marker>');
        X.markers[key] = id;
        return id;
    }

    function staticEdge(X, e, geo) {
        var M = window.CanvasModel;
        var ends = M.edgeEnds(e);
        var stroke = edgeStrokeOf(e);
        var color = colorHex(e.color) || STATIC_C.edge;
        var sw = STATIC_EDGE_WIDTH[stroke.width] || 2;
        var dash = STATIC_EDGE_DASH[stroke.style] ? STATIC_EDGE_DASH[stroke.style][stroke.width] || STATIC_EDGE_DASH[stroke.style].normal : '';
        var s = '<path d="' + escAttr(edgePathD(geo)) + '" fill="none" stroke="' + color + '" stroke-width="' + sw + '"' +
            (dash ? ' stroke-dasharray="' + dash + '"' : '') + (stroke.style === 'dotted' ? ' stroke-linecap="round"' : '') +
            (ends.fromEnd !== 'none' ? ' marker-start="url(#' + staticMarker(X, ends.fromEnd, stroke.width, color) + ')"' : '') +
            (ends.toEnd !== 'none' ? ' marker-end="url(#' + staticMarker(X, ends.toEnd, stroke.width, color) + ')"' : '') + '/>';
        if (e.label) {
            s += '<text x="' + fx(geo.mx) + '" y="' + fx(geo.my - 6) + '" text-anchor="middle" font-size="12" font-family="' + escAttr(STATIC_FONT) +
                '" fill="#18181b" stroke="#ffffff" stroke-width="4" paint-order="stroke">' + escText(e.label) + '</text>';
            staticGrow(X, geo.mx - 120, geo.my - 22, 240, 20);
        }
        var b = typeof M.edgeBounds === 'function' ? M.edgeBounds(geo) : null;
        if (b) { staticGrow(X, b.minX - sw * 4, b.minY - sw * 4, (b.maxX - b.minX) + sw * 8, (b.maxY - b.minY) + sw * 8); }
        return s;
    }

    /**
     * D10: キャンバスの中身（doc）の止まった絵の SVG の文字。
     * @param {object} doc canvas（正典 CanvasModel.parseCanvas の canvas）
     * @param {object} [opts] { imageHref(src) → data URL | null, linkInfo: { url → { kind, title, excerpt, missing } }, messages, pad }
     * @returns {{ svg: string, width: number, height: number }|null} 見えるものが無ければ null（空のキャンバス — 呼ぶ側が「空のキャンバス」と出す）
     */
    function renderStaticSvg(doc, opts) {
        var M = window.CanvasModel;
        if (!M || !doc) { return null; }
        var o = opts || {};
        var X = {
            out: [], defs: [], markers: Object.create(null), seq: 0, bounds: null,
            imageHref: typeof o.imageHref === 'function' ? o.imageHref : null, linkInfo: o.linkInfo || null, msgs: o.messages || {}
        };
        var info = M.layerInfo(doc);
        var geoms = M.edgeGeometries(doc, { visibleOnly: true });
        var slots = [];
        var slot = function (k) { return slots[k] || (slots[k] = { items: [], edges: [] }); };
        // 重なりは画面と同じ描く重なりの順（spec 20261212-1730-canvas-zorder-step-frame-fill D5 — 正典 paintOrderedItems: レイヤーの順 → 同じレイヤーの
        // 中はフレームが下・フレームどうしは外が下・一部だけ重なるフレームは小さい方が上。2026-12-13: 前は並びの順（layerOrderedItems）で、並びで中身より
        // 後ろの不透明なフレーム — 既定の色のフレームも不透明になった — が絵の中身を隠した）
        (typeof M.paintOrderedItems === 'function' ? M.paintOrderedItems(doc) : M.layerOrderedItems(doc)).forEach(function (it) {
            if (!it) { return; }
            var li = M.layerIndexOf(info, it);
            if (info.list[li] && info.list[li].hidden) { return; }
            slot(li).items.push(it);
        });
        (doc.edges || []).forEach(function (e) { if (e && geoms[e.id]) { slot(M.layerIndexOf(info, e)).edges.push(e); } });
        slots.forEach(function (L) {
            if (!L) { return; }
            L.items.forEach(function (it) {
                var x = Number(it.x), y = Number(it.y), w = Number(it.w), h = Number(it.h);
                if (!isFinite(x) || !isFinite(y) || !isFinite(w) || !isFinite(h)) { return; }
                staticGrow(X, x, y, w, h);
                X.out.push(staticItem(X, it));
            });
            L.edges.forEach(function (e) { X.out.push(staticEdge(X, e, geoms[e.id])); });
        });
        if (!X.bounds) { return null; }
        var pad = typeof o.pad === 'number' ? o.pad : 16;
        var x0 = Math.floor(X.bounds.minX) - pad, y0 = Math.floor(X.bounds.minY) - pad;
        var width = Math.max(1, Math.ceil(X.bounds.maxX) + pad - x0), height = Math.max(1, Math.ceil(X.bounds.maxY) + pad - y0);
        var svg = '<svg xmlns="' + SVG_NS + '" xmlns:xlink="http://www.w3.org/1999/xlink" version="1.1" width="' + width + '" height="' + height +
            '" viewBox="' + x0 + ' ' + y0 + ' ' + width + ' ' + height + '">' + (X.defs.length ? '<defs>' + X.defs.join('') + '</defs>' : '') +
            '<rect x="' + x0 + '" y="' + y0 + '" width="' + width + '" height="' + height + '" fill="' + EXPORT_BG + '"/>' + X.out.join('') + '</svg>';
        return { svg: svg, width: width, height: height };
    }

    window.CanvasRender = {
        SVG_NS: SVG_NS,
        palette: palette,
        colorHex: colorHex,
        resolveImageSrc: resolveImageSrc,
        renderItems: renderItems,
        placeItem: placeItem,
        LAYER_Z_BAND: LAYER_Z_BAND,   // spec 20261207-1141-canvas-layers D6（レイヤーの svg・選択の枠の z-index — canvas.js）
        renderEdges: renderEdges,
        edgeGeometries: edgeGeometries,
        edgePathD: edgePathD,
        edgeMidpoint: edgeMidpoint,
        renderSelectionOverlay: renderSelectionOverlay,
        CONNECT_SIDES: CONNECT_SIDES.slice(),
        renderMinimap: renderMinimap,
        svgEl: svgEl,
        fileKindOf: fileKindOf,
        formatFileSize: formatFileSize,
        // spec 20261207-1142-canvas-shapes-uml: 図形の形の描き方・形 / 矢じりの見本・矢じりの marker の id
        shapeGeometry: shapeGeometry,
        shapeIconSvg: shapeIconSvg,
        headIconSvg: headIconSvg,
        headMarkerId: headMarkerId,
        // spec 20261208-1211-canvas-selection-image D5: 選んだものの書き出し（純粋な SVG・PNG）
        EXPORT_BG: EXPORT_BG,
        exportSvg: exportSvg,
        exportSvgString: exportSvgString,
        rasterizeSvg: rasterizeSvg,
        rasterizeSvgBlob: rasterizeSvgBlob,
        blobToDataUrl: blobToDataUrl,
        edgeElementOf: edgeElementOf,
        parseCssColor: parseCssColor,
        // spec 20261211-1911-canvas-frame-style-icon-frame D1: フレームの線・中の描く色（パレットに無い色名は color へ）。D4: アイコンのいちばん多い色（「フレームにする」）
        frameColorHex: frameColorHex,
        imageDominantColor: imageDominantColor,
        dominantColorOfPixels: dominantColorOfPixels,
        svgDominantColor: svgDominantColor,
        // spec 20261208-1235-canvas-as-attachment D10: キャンバスの止まった絵（md の中 — model から直接描く）
        renderStaticSvg: renderStaticSvg
    };
})();
