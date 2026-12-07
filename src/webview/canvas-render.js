// canvas-render — キャンバスの DOM 描画（spec 20261201-1713-canvas）
//
// canvas.js（操作・状態）から呼ぶ。描画だけを受け持ち、モデルは書き換えない。
//
// 🔴 XSS: 付箋・テキスト・図形・フレームの文字、リンクカードのタイトル・冒頭、矢印のラベル、ファイルのカードの名前、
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

    /** item の描画に効く値をまとめた文字列（変わっていなければ DOM を触らない） */
    function itemSignature(it, ctx) {
        var s = it.type + '|' + (it.text || '') + '|' + (it.color || '') + '|' + (it.shape || '') + '|' + (it.link || '') + '|' + (it.src || '');
        if (it.type === 'link') {
            var info = ctx.linkInfo[it.link];
            s += '|' + (info ? JSON.stringify(info) : 'pending');
        }
        if (it.type === 'image') { s += '|' + (ctx.imageBaseUri || ''); }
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
            var svg = svgEl('svg', { 'class': 'canvas-shape-svg', viewBox: '0 0 100 100', preserveAspectRatio: 'none' });
            var shapeEl;
            if (it.shape === 'ellipse') { shapeEl = svgEl('ellipse', { cx: 50, cy: 50, rx: 49, ry: 49 }); }
            else if (it.shape === 'diamond') { shapeEl = svgEl('polygon', { points: '50,1 99,50 50,99 1,50' }); }
            else { shapeEl = svgEl('rect', { x: 1, y: 1, width: 98, height: 98, rx: 4, ry: 4 }); }
            shapeEl.setAttribute('class', 'canvas-shape-path');
            shapeEl.setAttribute('vector-effect', 'non-scaling-stroke');
            svg.appendChild(shapeEl);
            node.appendChild(svg);
            var st = el('div', 'canvas-item-text');
            st.textContent = it.text || '';
            node.appendChild(st);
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
     * markerWidth を小さく・細い線は大きくして、矢じりが太さほどには大きく / 小さくならないようにする。'canvas-arrow'（ふつう）は
     * canvas.js の buildDom が作る。細い・太いは最初に描くときにその隣へ足す（ensureArrowMarkers）
     */
    var ARROW_MARKERS = {
        thin: { id: 'canvas-arrow-thin', size: '10' },
        normal: { id: 'canvas-arrow', size: '8' },
        thick: { id: 'canvas-arrow-thick', size: '5' }
    };

    function ensureArrowMarkers(svg) {
        if (!svg || svg.__canvasArrowMarkers) { return; }
        var defs = svg.querySelector('defs');
        if (!defs) { defs = svgEl('defs'); svg.insertBefore(defs, svg.firstChild); }
        ['thin', 'thick'].forEach(function (w) {
            var m = ARROW_MARKERS[w];
            if (svg.querySelector('#' + m.id)) { return; }
            var mk = svgEl('marker', { id: m.id, viewBox: '0 0 10 10', refX: '9', refY: '5', markerWidth: m.size, markerHeight: m.size, orient: 'auto-start-reverse' });
            mk.appendChild(svgEl('path', { d: 'M0,0 L10,5 L0,10 z', 'class': 'canvas-arrow-head' }));
            defs.appendChild(mk);
        });
        svg.__canvasArrowMarkers = true;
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
            var markerId = (ARROW_MARKERS[stroke.width] || ARROW_MARKERS.normal).id;
            setMarker(entry.line, 'marker-start', ends.fromEnd === 'arrow', markerId);
            setMarker(entry.line, 'marker-end', ends.toEnd === 'arrow', markerId);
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
        // 知らない種類の item は大きさを変えない（中身を変えない — round2 D2。動かす・つなぐはできる）
        if (isKnownType(it.type)) {
            ['nw', 'ne', 'sw', 'se'].forEach(function (dir) {
                var h = el('div', 'canvas-resize-handle canvas-resize-handle--' + dir);
                h.setAttribute('data-dir', dir);
                box.appendChild(h);
            });
        }
        var hint = (ctx.messages && ctx.messages.canvasConnectHint) || 'Drag to connect, or click to add a connected item';
        CONNECT_SIDES.forEach(function (side) {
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
        formatFileSize: formatFileSize
    };
})();
