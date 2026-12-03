// canvas-render — キャンバスの DOM 描画（spec 20261201-1713-canvas）
//
// canvas.js（操作・状態）から呼ぶ。描画だけを受け持ち、モデルは書き換えない。
//
// 🔴 XSS: 付箋・テキスト・図形・フレームの文字、リンクカードのタイトル・冒頭、矢印のラベルは
//    すべて textContent で入れる（innerHTML を使わない — AC-8）。色は検査した値だけを style に入れる。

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

    /** item の描画に効く値をまとめた文字列（変わっていなければ DOM を触らない） */
    function itemSignature(it, ctx) {
        var s = it.type + '|' + (it.text || '') + '|' + (it.color || '') + '|' + (it.shape || '') + '|' + (it.link || '') + '|' + (it.src || '');
        if (it.type === 'link') {
            var info = ctx.linkInfo[it.link];
            s += '|' + (info ? JSON.stringify(info) : 'pending');
        }
        if (it.type === 'image') { s += '|' + (ctx.imageBaseUri || ''); }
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
        }
    }

    function placeItem(node, it, index) {
        node.style.left = it.x + 'px';
        node.style.top = it.y + 'px';
        node.style.width = it.w + 'px';
        node.style.height = it.h + 'px';
        node.style.zIndex = String(index + 1);
    }

    /**
     * items を描画する（id で既存の要素を使い回す）。
     * @param {HTMLElement} layer .canvas-items
     * @param {object} doc canvas
     * @param {object} ctx { linkInfo, messages, imageBaseUri, selected: {id:true}, editingId }
     * @param {object} cache { id: { el, sig } }（描画のあいだ保持）
     */
    function renderItems(layer, doc, ctx, cache) {
        var seen = Object.create(null);
        var items = doc.items || [];
        for (var i = 0; i < items.length; i++) {
            var it = items[i];
            seen[it.id] = true;
            var entry = cache[it.id];
            if (!entry || entry.type !== it.type) {
                if (entry && entry.el.parentNode) { entry.el.parentNode.removeChild(entry.el); }
                var node = el('div', 'canvas-item canvas-item--' + it.type);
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
            placeItem(entry.el, it, i);
            entry.el.classList.toggle('canvas-item--selected', !!ctx.selected[it.id]);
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

    function center(it) { return { x: it.x + it.w / 2, y: it.y + it.h / 2 }; }

    /** item の中心から (tx, ty) へ向かう線が item の外枠と交わる点 */
    function clipToBox(it, tx, ty) {
        var c = center(it);
        var dx = tx - c.x, dy = ty - c.y;
        if (dx === 0 && dy === 0) { return c; }
        var sx = dx !== 0 ? (it.w / 2) / Math.abs(dx) : Infinity;
        var sy = dy !== 0 ? (it.h / 2) / Math.abs(dy) : Infinity;
        var s = Math.min(sx, sy);
        if (s > 1) { s = 1; }
        return { x: c.x + dx * s, y: c.y + dy * s };
    }

    function edgeEndpoints(a, b) {
        var ca = center(a), cb = center(b);
        var p1 = clipToBox(a, cb.x, cb.y);
        var p2 = clipToBox(b, ca.x, ca.y);
        return { x1: p1.x, y1: p1.y, x2: p2.x, y2: p2.y };
    }

    /** 同じ 2 つの item の間の矢印を曲線に分けるときの 1 段ぶんの膨らみ（world px。曲線の頂点が直線からおよそこれだけ離れる） */
    var EDGE_LANE_STEP = 40;

    /**
     * 1 本の矢印の形（world 座標）。lane = 同じ 2 つの item の間の矢印の束の中の位置（edgeGeometries が決める）。
     *  - lane 0: 中心どうしを結ぶ線を両方の枠で切った直線（1 本だけのときの今までの形）
     *  - lane ≠ 0: 2 次ベジェ。制御点は中心どうしの中点から法線の向きへ 2 × lane × EDGE_LANE_STEP（頂点はその半分ほど）。
     *    法線は id の小さい item → 大きい item の向きで決める（A→B と B→A は反対側に膨らみ、向きを入れ替えても形は同じ）。
     *    端は中心から制御点へ向かう線が枠と交わる点 — 矢じり（SVG の marker の orient）は曲線の接線に沿う
     * @returns {{ x1, y1, x2, y2, cx, cy, curved: boolean, mx, my }} (cx, cy) = 制御点（直線は端の中点）、(mx, my) = 線の真ん中（t = 0.5）
     */
    function edgeGeometry(a, b, lane) {
        if (!lane) {
            var p = edgeEndpoints(a, b);
            var hx = (p.x1 + p.x2) / 2, hy = (p.y1 + p.y2) / 2;
            return { x1: p.x1, y1: p.y1, x2: p.x2, y2: p.y2, cx: hx, cy: hy, curved: false, mx: hx, my: hy };
        }
        var ca = center(a), cb = center(b);
        var lo = String(a.id) <= String(b.id) ? ca : cb, hi = lo === ca ? cb : ca;
        var dx = hi.x - lo.x, dy = hi.y - lo.y, len = Math.sqrt(dx * dx + dy * dy);
        var nx = len > 1e-9 ? -dy / len : 0, ny = len > 1e-9 ? dx / len : -1;
        var off = 2 * lane * EDGE_LANE_STEP;
        var cx = (ca.x + cb.x) / 2 + nx * off, cy = (ca.y + cb.y) / 2 + ny * off;
        var q1 = clipToBox(a, cx, cy), q2 = clipToBox(b, cx, cy);
        return {
            x1: q1.x, y1: q1.y, x2: q2.x, y2: q2.y, cx: cx, cy: cy, curved: true,
            mx: 0.25 * q1.x + 0.5 * cx + 0.25 * q2.x, my: 0.25 * q1.y + 0.5 * cy + 0.25 * q2.y
        };
    }

    /** 同じ 2 つの item を結ぶ矢印の鍵（向きは問わない） */
    function pairKey(a, b) {
        a = String(a); b = String(b);
        return a < b ? a + '\u0000' + b : b + '\u0000' + a;
    }

    /**
     * 描く矢印（両端の item があるもの）の形をまとめて決める。同じ 2 つの item の間の矢印（A→B と B→A・A→B が 2 本 …）は
     * doc.edges の並びの順に lane を振る: n 本なら i − (n − 1) / 2（2 本 = ±0.5、3 本 = −1, 0, +1 — 真ん中は直線）。1 本なら直線。
     * 線・当たり判定・ラベル（renderEdges）、ラベルの編集欄と検索から開いたときの真ん中（edgeMidpoint）、ミニマップは全部これを使う
     * @returns {object} edge id → edgeGeometry の返り値
     */
    function edgeGeometries(doc) {
        var byId = Object.create(null);
        (doc.items || []).forEach(function (it) { byId[it.id] = it; });
        var groups = Object.create(null);
        (doc.edges || []).forEach(function (e) {
            if (!byId[e.from] || !byId[e.to]) { return; }
            var k = pairKey(e.from, e.to);
            (groups[k] || (groups[k] = [])).push(e);
        });
        var out = Object.create(null);
        Object.keys(groups).forEach(function (k) {
            var g = groups[k], n = g.length;
            g.forEach(function (e, i) { out[e.id] = edgeGeometry(byId[e.from], byId[e.to], n > 1 ? i - (n - 1) / 2 : 0); });
        });
        return out;
    }

    /** SVG の path の d（直線は M … L …、曲線は M … Q …） */
    function edgePathD(geo) {
        return geo.curved
            ? 'M' + geo.x1 + ',' + geo.y1 + ' Q' + geo.cx + ',' + geo.cy + ' ' + geo.x2 + ',' + geo.y2
            : 'M' + geo.x1 + ',' + geo.y1 + ' L' + geo.x2 + ',' + geo.y2;
    }

    function setMarker(node, attr, on) {
        if (on) { node.setAttribute(attr, 'url(#canvas-arrow)'); } else { node.removeAttribute(attr); }
    }

    /**
     * edges を描画する（id で既存の要素を使い回す — ダブルクリックの間に要素を作り直すと
     * dblclick の target が消えて「空いた所」に見えるため）。
     * 矢じりは edge の fromEnd / toEnd（正典 CanvasModel.edgeEnds — 欄が無ければ終点だけ）。marker は orient="auto-start-reverse"
     * なので始点の矢じりは from の item の側を向く
     * @param {SVGGElement} group
     */
    function renderEdges(group, doc, ctx) {
        var cache = group.__canvasEdgeCache || (group.__canvasEdgeCache = Object.create(null));
        var geoms = edgeGeometries(doc);
        var seen = Object.create(null);
        (doc.edges || []).forEach(function (e) {
            var geo = geoms[e.id];
            if (!geo) { return; }
            seen[e.id] = true;
            var entry = cache[e.id];
            if (!entry) {
                var g = svgEl('g', { 'class': 'canvas-edge', 'data-edge-id': e.id });
                var hit = svgEl('path', { 'class': 'canvas-edge-hit' });
                var line = svgEl('path', { 'class': 'canvas-edge-line' });
                var t = svgEl('text', { 'class': 'canvas-edge-label', 'text-anchor': 'middle' });
                g.appendChild(hit);
                g.appendChild(line);
                g.appendChild(t);
                group.appendChild(g);
                entry = cache[e.id] = { g: g, hit: hit, line: line, label: t };
            }
            var d = edgePathD(geo);
            entry.hit.setAttribute('d', d);
            entry.line.setAttribute('d', d);
            var ends = window.CanvasModel.edgeEnds(e);
            setMarker(entry.line, 'marker-start', ends.fromEnd === 'arrow');
            setMarker(entry.line, 'marker-end', ends.toEnd === 'arrow');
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

    /** 矢印の線の真ん中（ラベルを描く所 — 束になった矢印は曲線の上）。両端の item が無ければ null */
    function edgeMidpoint(doc, e) {
        if (!e) { return null; }
        var geo = edgeGeometries(doc)[e.id];
        if (!geo) {
            // doc.edges に無い edge（写し）: 両端があれば直線で
            var a = null, b = null;
            (doc.items || []).forEach(function (it) { if (it.id === e.from) { a = it; } if (it.id === e.to) { b = it; } });
            if (!a || !b) { return null; }
            geo = edgeGeometry(a, b, 0);
        }
        return { x: geo.mx, y: geo.my };
    }

    // ── 選択の枠・ハンドル ──

    /**
     * 選んだ item が 1 つならリサイズ（四隅）と矢印のハンドルを出す。
     * ハンドルの大きさは画面上で一定（--canvas-inv-scale）。
     */
    function renderSelectionOverlay(overlay, doc, ctx) {
        while (overlay.firstChild) { overlay.removeChild(overlay.firstChild); }
        var ids = Object.keys(ctx.selected);
        if (ids.length !== 1 || ctx.readOnly || ctx.editingId) { return; }
        var it = null;
        for (var i = 0; i < doc.items.length; i++) { if (doc.items[i].id === ids[0]) { it = doc.items[i]; break; } }
        if (!it) { return; }
        var box = el('div', 'canvas-selection-box');
        box.style.left = it.x + 'px';
        box.style.top = it.y + 'px';
        box.style.width = it.w + 'px';
        box.style.height = it.h + 'px';
        ['nw', 'ne', 'sw', 'se'].forEach(function (dir) {
            var h = el('div', 'canvas-resize-handle canvas-resize-handle--' + dir);
            h.setAttribute('data-dir', dir);
            box.appendChild(h);
        });
        var c = el('div', 'canvas-connect-handle');
        c.setAttribute('data-id', it.id);
        c.setAttribute('title', (ctx.messages && ctx.messages.canvasConnectHint) || 'Drag to connect');
        box.appendChild(c);
        overlay.appendChild(box);
    }

    // ── ミニマップ ──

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
        (doc.items || []).forEach(function (it) {
            if (it.x < minX) { minX = it.x; }
            if (it.y < minY) { minY = it.y; }
            if (it.x + it.w > maxX) { maxX = it.x + it.w; }
            if (it.y + it.h > maxY) { maxY = it.y + it.h; }
        });
        var pad = 20;
        minX -= pad; minY -= pad; maxX += pad; maxY += pad;
        var s = Math.min(W / (maxX - minX), H / (maxY - minY));
        var ox = (W - (maxX - minX) * s) / 2 - minX * s;
        var oy = (H - (maxY - minY) * s) / 2 - minY * s;
        (doc.items || []).forEach(function (it) {
            var hex = colorHex(it.color);
            g.fillStyle = it.type === 'frame' ? 'rgba(128,128,128,0.15)' : (hex || 'rgba(128,128,128,0.6)');
            g.fillRect(it.x * s + ox, it.y * s + oy, Math.max(1, it.w * s), Math.max(1, it.h * s));
        });
        // 矢印（本体と同じ形 — 同じ 2 つの item の間の束は曲線）
        var geoms = edgeGeometries(doc);
        g.lineWidth = 1;
        (doc.edges || []).forEach(function (e) {
            var q = geoms[e.id];
            if (!q) { return; }
            g.strokeStyle = colorHex(e.color) || 'rgba(128,128,128,0.9)';
            g.beginPath();
            g.moveTo(q.x1 * s + ox, q.y1 * s + oy);
            if (q.curved) { g.quadraticCurveTo(q.cx * s + ox, q.cy * s + oy, q.x2 * s + ox, q.y2 * s + oy); }
            else { g.lineTo(q.x2 * s + ox, q.y2 * s + oy); }
            g.stroke();
        });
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
        renderEdges: renderEdges,
        edgeGeometries: edgeGeometries,
        edgePathD: edgePathD,
        edgeMidpoint: edgeMidpoint,
        renderSelectionOverlay: renderSelectionOverlay,
        renderMinimap: renderMinimap,
        svgEl: svgEl
    };
})();
