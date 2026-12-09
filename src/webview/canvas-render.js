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
        return s;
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
     * spec 20261207-1141-canvas-layers: 重なり = レイヤーの順が先、同じレイヤーの中は items の並び（z-index の帯 — LAYER_Z_BAND。
     * entry.z に覚える — 動かしている間の placeItem）。非表示のレイヤーの item は描かない（display: none — 当たらない・印も付かない。
     * 要素は残して、表示に戻したときに作り直さない）。ロックのレイヤーの item は描くがポインタを受けない（canvas.css — 下の item・
     * 何も無い所に当たる）
     * @param {HTMLElement} layer .canvas-items
     * @param {object} doc canvas
     * @param {object} ctx { linkInfo, messages, imageBaseUri, selected: {id:true}, editingId }
     * @param {object} cache { id: { el, sig, z } }（描画のあいだ保持）
     */
    function renderItems(layer, doc, ctx, cache) {
        var seen = Object.create(null);
        var items = doc.items || [];
        var M = window.CanvasModel, info = M.layerInfo(doc), ranks = [];
        for (var i = 0; i < items.length; i++) {
            var it = items[i];
            var li = M.layerIndexOf(info, it), ly = info.list[li];
            ranks[li] = (ranks[li] || 0) + 1;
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
            entry.z = li * LAYER_Z_BAND + ranks[li];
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
     * 引きはがし — canvas.js の 'edge-end'）。付いている端は塗った丸、点の端は白い丸。位置は線の端（正典 edgeGeometries の形）。
     * 線を引くモード（ctx.lineMode — D4）の間は出さない（引いたばかりの線の端から次の線を引くと、前の線の端を動かしてしまう）
     */
    function renderEdgeEndHandles(overlay, doc, ctx) {
        var eids = Object.keys(ctx.selectedEdges || {});
        if (eids.length !== 1 || ctx.editingEdgeId || ctx.lineMode) { return; }
        var e = null;
        for (var i = 0; i < (doc.edges || []).length; i++) { if (doc.edges[i].id === eids[0]) { e = doc.edges[i]; break; } }
        var geo = e ? edgeGeometries(doc)[e.id] : null;
        if (!geo) { return; }
        var hint = (ctx.messages && ctx.messages.canvasEdgeEndHint) || 'Drag onto an item to attach, or onto empty space to detach';
        var M = window.CanvasModel;
        [['from', geo.x1, geo.y1], ['to', geo.x2, geo.y2]].forEach(function (p) {
            var attached = !M.isPointEnd(e, p[0]);
            var h = el('div', 'canvas-edge-handle canvas-edge-handle--' + p[0] + (attached ? ' canvas-edge-handle--attached' : ''));
            h.setAttribute('data-edge-id', e.id);
            h.setAttribute('data-end', p[0]);
            h.setAttribute('title', hint);
            h.style.left = p[1] + 'px';
            h.style.top = p[2] + 'px';
            overlay.appendChild(h);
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
        // 重なりは本体と同じレイヤーの順
        var M = window.CanvasModel, info = M.layerInfo(doc);
        var items = M.layerOrderedItems(doc).filter(function (it) { return !!it && !M.layerOf(info, it).hidden; });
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
        items.forEach(function (it) {
            var hex = colorHex(it.color);
            g.fillStyle = it.type === 'frame' ? 'rgba(128,128,128,0.15)' : (hex || 'rgba(128,128,128,0.6)');
            // 図形は形のまま（spec 20261207-1142-canvas-shapes-uml — 本体と同じ shapeGeometry。Path2D が無い環境・小さすぎる図形は四角）
            if (it.type === 'shape' && typeof Path2D === 'function' && it.w * s >= 3 && it.h * s >= 3 && minimapShape(g, it, s, ox, oy, hex)) { return; }
            g.fillRect(it.x * s + ox, it.y * s + oy, Math.max(1, it.w * s), Math.max(1, it.h * s));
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
        headMarkerId: headMarkerId
    };
})();
