// canvas-diagram-check — キャンバスの図の見た目の問題を確かめる（spec 20261215-2337-canvas-diagram D3 / D8 / ADR-0023）
//
// 正典: MCP の fractal_diagram の check（と diagram・tidy の返り値の check）・あとで足す画面の「整える」が同じ判定を使う。DOM に頼らない・中身を変えない。
// 見るのは画面に描かれるものだけ（非表示のレイヤーの item・線は数えない — 描かれない。ロックのレイヤーは描かれるので数える）。線の形は正典
// canvas-model の edgeGeometries（画面と同じ形 — 束のずらし・曲がり点・付く位置）、文字の箱は canvas-text-metrics の itemTextBlocks・edgeLabelBox。
//
// 問題の種類（kind）:
//  - overlap（重なり）: 2 つの item（フレームでない）の箱が重なる・線のラベルが item / ほかのラベル / フレームの名前に重なる・フレームの名前が item /
//    ほかの名前に重なる。
//    生存線とその上の実行中の箱、同じ生存線の上の実行中の箱どうしは数えない（そう描く形）
//  - overflow（はみ出し）: 文字が文字の箱に入らない（折り返した行の高さが箱より高い・フレームの名前が枠より長い）・item がフレームの枠をまたぐ
//    （一部だけ中）・フレームどうしが一部だけ重なる
//  - edge-crossing（線の交差）: 2 本の線が交わる（端の item の近くで交わる・触れるだけ・同じ線の上を通るものは数えない）
//  - edge-through-item（item を横切る線）: 線が端の item でない item（フレームでない・実行中の箱でない・生存線は名前の箱だけ）の中や、フレームの名前を通る
//  - edge-detour（遠回りの線）: 線の長さが、両端の item の間の近い所どうしの長さの 2 倍 + DETOUR_SLACK より長い（図をぐるっと回り込む線 — どの線か
//    分かりにくい・交差を生む）
//  - off-grid（格子からのずれ）: item の左上（と付箋・テキスト・図形・フレームの大きさ）が格子（既定 8px）の倍数でない
//  - text-too-small（小さすぎる文字）: 文字に比べて箱がとても大きく、文字が小さく見える（文字の箱の短い辺が字の大きさの 8 倍以上で、文字が箱の 6% 未満）
// severity: error（重なり・はみ出し・item を横切る線 — 読めない・隠れる）/ warning（線の交差・遠回りの線・格子・小さすぎる文字 — 見た目が崩れる）。

(function () {
    'use strict';

    var CM = typeof module !== 'undefined' && module.exports ? require('./canvas-model.js') : window.CanvasModel;
    var TM = typeof module !== 'undefined' && module.exports ? require('./canvas-text-metrics.js') : window.CanvasTextMetrics;

    var GRID = 8;
    /** 返す問題の数の上限（数は counts に全部） */
    var MAX_ISSUES = 200;
    /** 重なりとみなす最小の重なり（world px — 辺が触れているだけ・端数は数えない） */
    var EPS = 1;
    /** 線が item を横切るとみなす、item の箱の内側の余白（world px — 縁に沿う線・縁で曲がる線は数えない） */
    var THROUGH_INSET = 2;
    /** 線の交差を、端の item の近くでは数えない幅（world px — 同じ item から出る線の分かれ目） */
    var END_CLEAR = 24;
    /** 小さすぎる文字: 文字の箱の短い辺が字の大きさのこの倍数以上で、文字が箱のこの割合より小さい */
    var SMALL_SIDE_EM = 8;
    var SMALL_FILL = 0.06;
    /** AI 用の絵（preview）の長い辺の上限（D7）と、読める字の大きさの目安（絵の中の px） */
    var PREVIEW_MAX = 2048;
    var READABLE_PX = 7;
    /** 遠回りの線: 線の長さが（両端の箱の近い所どうしの直角の長さ）× DETOUR_FACTOR + DETOUR_SLACK を超える（world px — 短い線の回り道は数えない） */
    var DETOUR_FACTOR = 2;
    var DETOUR_SLACK = 480;
    /** 空間の升（world px — 重なり・交差を、近くのものとだけ比べる） */
    var CELL = 256;

    function num(v, d) { var n = typeof v === 'number' ? v : parseFloat(v); return isFinite(n) ? n : d; }
    function boxOf(it) { return { x: num(it.x, 0), y: num(it.y, 0), w: Math.max(0, num(it.w, 0)), h: Math.max(0, num(it.h, 0)) }; }
    function inter(a, b) {
        var w = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x), h = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
        return w > EPS && h > EPS ? { x: Math.max(a.x, b.x), y: Math.max(a.y, b.y), w: w, h: h } : null;
    }
    function contains(outer, inner) {
        return inner.x >= outer.x - 0.5 && inner.y >= outer.y - 0.5 && inner.x + inner.w <= outer.x + outer.w + 0.5 && inner.y + inner.h <= outer.y + outer.h + 0.5;
    }
    function round1(b) { return b ? { x: Math.round(b.x), y: Math.round(b.y), w: Math.round(b.w), h: Math.round(b.h) } : b; }
    function onGrid(v, g) { var r = v / g; return Math.abs(r - Math.round(r)) < 1e-6; }

    /** 升の索引（箱を升に入れ、近い箱だけを引く） */
    function Grid() { this.cells = Object.create(null); }
    Grid.prototype.add = function (b, v) {
        var x1 = Math.floor(b.x / CELL), y1 = Math.floor(b.y / CELL), x2 = Math.floor((b.x + b.w) / CELL), y2 = Math.floor((b.y + b.h) / CELL);
        if ((x2 - x1 + 1) * (y2 - y1 + 1) > 4096) { (this.big || (this.big = [])).push(v); return; }
        for (var i = x1; i <= x2; i++) { for (var j = y1; j <= y2; j++) { var k = i + ',' + j; (this.cells[k] || (this.cells[k] = [])).push(v); } }
    };
    Grid.prototype.near = function (b) {
        var out = [], seen = new Set();
        var x1 = Math.floor(b.x / CELL), y1 = Math.floor(b.y / CELL), x2 = Math.floor((b.x + b.w) / CELL), y2 = Math.floor((b.y + b.h) / CELL);
        var push = function (v) { if (!seen.has(v)) { seen.add(v); out.push(v); } };
        if ((x2 - x1 + 1) * (y2 - y1 + 1) > 4096) { Object.keys(this.cells).forEach(function (k) { this.cells[k].forEach(push); }, this); }
        else { for (var i = x1; i <= x2; i++) { for (var j = y1; j <= y2; j++) { var l = this.cells[i + ',' + j]; if (l) { l.forEach(push); } } } }
        (this.big || []).forEach(push);
        return out;
    };

    /** 線分 p1-p2 と p3-p4 が内側で交わるか（触れるだけ・同じ線の上は false） */
    function segCross(p1, p2, p3, p4) {
        var d = function (a, b, c) { return (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x); };
        var d1 = d(p3, p4, p1), d2 = d(p3, p4, p2), d3 = d(p1, p2, p3), d4 = d(p1, p2, p4);
        var e = 1e-6;
        return ((d1 > e && d2 < -e) || (d1 < -e && d2 > e)) && ((d3 > e && d4 < -e) || (d3 < -e && d4 > e));
    }
    function crossPoint(p1, p2, p3, p4) {
        var a1 = p2.y - p1.y, b1 = p1.x - p2.x, c1 = a1 * p1.x + b1 * p1.y;
        var a2 = p4.y - p3.y, b2 = p3.x - p4.x, c2 = a2 * p3.x + b2 * p3.y;
        var det = a1 * b2 - a2 * b1;
        if (Math.abs(det) < 1e-9) { return { x: p1.x, y: p1.y }; }
        return { x: (b2 * c1 - b1 * c2) / det, y: (a1 * c2 - a2 * c1) / det };
    }
    /** 線分が箱（内側へ inset 縮めた）の中を通るか（Liang–Barsky） */
    function segThroughBox(p, q, b, inset) {
        var x1 = b.x + inset, y1 = b.y + inset, x2 = b.x + b.w - inset, y2 = b.y + b.h - inset;
        if (x2 <= x1 || y2 <= y1) { return false; }
        var t0 = 0, t1 = 1, dx = q.x - p.x, dy = q.y - p.y;
        var clip = function (pp, qq) {
            if (Math.abs(pp) < 1e-12) { return qq >= 0; }
            var r = qq / pp;
            if (pp < 0) { if (r > t1) { return false; } if (r > t0) { t0 = r; } } else { if (r < t0) { return false; } if (r < t1) { t1 = r; } }
            return true;
        };
        if (!clip(-dx, p.x - x1) || !clip(dx, x2 - p.x) || !clip(-dy, p.y - y1) || !clip(dy, y2 - p.y)) { return false; }
        return t1 - t0 > 1e-6;
    }
    function segBox(p, q) { return { x: Math.min(p.x, q.x), y: Math.min(p.y, q.y), w: Math.abs(q.x - p.x), h: Math.abs(q.y - p.y) }; }
    function distToBox(p, b) {
        var dx = Math.max(b.x - p.x, 0, p.x - (b.x + b.w)), dy = Math.max(b.y - p.y, 0, p.y - (b.y + b.h));
        return Math.sqrt(dx * dx + dy * dy);
    }

    /** 線の端が付いている item の id（点の端・線に付く端は ''） */
    function endItem(e, which) {
        if (CM.isPointEnd(e, which)) { return ''; }
        var v = e[which];
        return v === undefined || v === null ? '' : String(v);
    }

    /**
     * 確かめる。opts: frame（フレームの id — その枠と中に収まった item・それに付いた線）/ ids（item の id — フレームは中身ごと）/ grid（既定 8）/
     * maxIssues。どれも無ければキャンバス全体。重なりの相手は描かれる item 全部（範囲の外の item と重なっても数える — 範囲の item が関わる組だけ返す）。
     * 返り値: { ok, issues: [{ kind, severity, message, ids, edges, box }], counts: { kind → 数 }, total, scope: { items, edges, box },
     * preview: { scale, textPx, hint? } }
     */
    function checkCanvas(doc, opts) {
        var o = opts || {};
        var grid = o.grid > 0 ? o.grid : GRID;
        var maxIssues = o.maxIssues > 0 ? o.maxIssues : MAX_ISSUES;
        var items = (doc && Array.isArray(doc.items) ? doc.items : []).filter(function (it) { return it && typeof it === 'object'; });
        var edges = (doc && Array.isArray(doc.edges) ? doc.edges : []).filter(function (e) { return e && typeof e === 'object'; });
        var info = CM.layerInfo(doc);
        var drawn = function (obj) { return !info.list[CM.layerIndexOf(info, obj)].hidden; };
        var vItems = items.filter(drawn), vEdges = edges.filter(drawn);
        var byId = Object.create(null), allById = Object.create(null);
        vItems.forEach(function (it) { byId[String(it.id)] = it; });
        items.forEach(function (it) { allById[String(it.id)] = it; });
        // フレームの中身（正典 canvas-model の itemsInRect — 画面がフレームと一緒に動かす・tidy が並べる中身と同じ決め方。描かれるものだけ）
        var contentsMemo = Object.create(null);
        var contentsOf = function (f) {
            var k = String(f.id);
            if (!contentsMemo[k]) {
                var set = new Set();
                CM.itemsInRect(doc, boxOf(f), true).forEach(function (id) { if (String(id) !== k && byId[String(id)]) { set.add(String(id)); } });
                contentsMemo[k] = set;
            }
            return contentsMemo[k];
        };
        var inFrame = function (f, it) { return f.type === 'frame' && f !== it && contentsOf(f).has(String(it.id)); };

        // ── 範囲（見られなかったもの — 非表示のレイヤー・無い id — は notChecked に。見ていなければ ok にしない）──
        var scope = Object.create(null), any = false;
        var notChecked = { hidden: [], missing: [] };
        var want = function (id) {
            var it = byId[String(id)];
            if (it) { scope[String(it.id)] = true; if (it.type === 'frame') { contentsOf(it).forEach(function (cid) { scope[cid] = true; }); } return; }
            (allById[String(id)] ? notChecked.hidden : notChecked.missing).push(String(id));
        };
        if (o.frame !== undefined && o.frame !== null) { any = true; want(o.frame); }
        if (Array.isArray(o.ids)) { any = true; o.ids.forEach(want); }
        if (!any) { vItems.forEach(function (it) { scope[String(it.id)] = true; }); }
        var inScope = function (id) { return !!scope[String(id)]; };
        var geos = CM.edgeGeometries(doc, { visibleOnly: true });
        var scopeEdges = vEdges.filter(function (e) {
            if (!geos[e.id]) { return false; }
            if (!any) { return true; }
            var f = endItem(e, 'from'), t = endItem(e, 'to');
            if ((f && inScope(f)) || (t && inScope(t))) { return true; }
            // 点の端だけの線: 範囲のフレームの中に収まっているもの
            var eb = CM.edgeBounds(geos[e.id]);
            return !!eb && Object.keys(scope).some(function (id) { var it = byId[id]; return it && it.type === 'frame' && contains(boxOf(it), { x: eb.minX, y: eb.minY, w: eb.maxX - eb.minX, h: eb.maxY - eb.minY }); });
        });
        var scopeEdgeIds = Object.create(null);
        scopeEdges.forEach(function (e) { scopeEdgeIds[String(e.id)] = true; });

        var issues = [], counts = Object.create(null), total = 0;
        var report = function (kind, severity, message, ids, eids, box) {
            counts[kind] = (counts[kind] || 0) + 1;
            total++;
            if (issues.length < maxIssues) { issues.push({ kind: kind, severity: severity, message: message, ids: ids || [], edges: eids || [], box: round1(box) || null }); }
        };
        var nameOf = function (it) {
            var t = typeof it.text === 'string' && it.text ? it.text : (typeof it.label === 'string' ? it.label : '');
            t = t.split('\n')[0];
            return '「' + (t.length > 24 ? t.slice(0, 24) + '…' : t || it.type) + '」(' + it.id + ')';
        };

        // ── 箱（重なりを見る形 — アイコンは名前の帯も）──
        var isAct = function (it) { return CM.isActivation(it); };
        var lifelineOfAct = Object.create(null);
        vItems.forEach(function (it) { if (isAct(it)) { var l = CM.activationLifeline(doc, it); if (l) { lifelineOfAct[String(it.id)] = String(l.id); } } });
        var outsideText = function (it) { return it.type === 'image' || (it.type === 'shape' && TM.textOutside(it.shape)); };
        var stack = function (it) {
            var b = boxOf(it);
            TM.itemTextBlocks(it).forEach(function (t) {
                // 箱の外に描く名前（アイコンの名前・開始 / 終了 / 同期バーの下の名前）も item の一部として重なりを見る
                if (outsideText(it) && t.part === 'label' && t.text && t.box.w > 0 && t.box.h > 0) {
                    // 文字の入れ物でなく描かれる文字の幅（下の名前の入れ物は箱より広い — 真ん中寄せの文字の幅だけ）
                    var tw = t.box.w;
                    if (t.wrap) { tw = Math.min(t.box.w, TM.measureText(t.text, { px: t.px, lineHeight: t.lineHeight, maxWidth: t.box.w }).width); }
                    var tx = t.align === 'center' ? t.box.x + (t.box.w - tw) / 2 : t.box.x;
                    var x1 = Math.min(b.x, tx), x2 = Math.max(b.x + b.w, tx + tw);
                    b = { x: x1, y: b.y, w: x2 - x1, h: Math.max(b.h, t.box.y + t.box.h - b.y) };
                }
            });
            return b;
        };
        var solid = vItems.filter(function (it) { return it.type !== 'frame'; });
        var frames = vItems.filter(function (it) { return it.type === 'frame'; });
        var g = new Grid();
        solid.forEach(function (it) { g.add(stack(it), it); });

        // 1. 重なり（item どうし）
        var pairSeen = new Set();
        solid.forEach(function (a) {
            if (!inScope(a.id)) { return; }
            var ab = stack(a);
            g.near(ab).forEach(function (b) {
                if (a === b) { return; }
                var key = String(a.id) < String(b.id) ? a.id + '\u0000' + b.id : b.id + '\u0000' + a.id;
                if (pairSeen.has(key)) { return; }
                pairSeen.add(key);
                // そう描く形: 生存線とその上の実行中の箱・同じ生存線の上の実行中の箱どうし
                var la = lifelineOfAct[String(a.id)], lb = lifelineOfAct[String(b.id)];
                if ((la && la === String(b.id)) || (lb && lb === String(a.id)) || (la && lb && la === lb)) { return; }
                var x = inter(ab, stack(b));
                if (x) { report('overlap', 'error', nameOf(a) + ' と ' + nameOf(b) + ' が重なっています', [a.id, b.id], [], x); }
            });
        });

        // 2. 線のラベル
        var labels = [];
        vEdges.forEach(function (e) {
            if (!e.label || !geos[e.id]) { return; }
            var lb = TM.edgeLabelBox(geos[e.id], e.label);
            if (lb) { labels.push({ e: e, box: lb }); }
        });
        labels.forEach(function (L, i) {
            var mine = scopeEdgeIds[String(L.e.id)];
            g.near(L.box).forEach(function (it) {
                if (!mine && !inScope(it.id)) { return; }
                // 線の端の生存線（点線の上のラベル — メッセージの線の上）は名前の箱だけを見る
                var b = stack(it);
                if (CM.isLifeline(it)) { b = { x: b.x, y: b.y, w: b.w, h: Math.min(CM.LIFELINE_HEAD, b.h) }; }
                if (isAct(it)) { return; }
                var x = inter(L.box, b);
                if (x) { report('overlap', 'error', '線のラベル「' + L.e.label + '」(' + L.e.id + ') が ' + nameOf(it) + ' に重なっています', [it.id], [L.e.id], x); }
            });
            // フレームの名前（枠の上の 1 行 — 線のラベルが名前を隠す）
            frames.forEach(function (f) {
                if (!mine && !inScope(f.id)) { return; }
                var t = TM.itemTextBlocks(f)[0];
                var x = t && t.text ? inter(L.box, t.box) : null;
                if (x) { report('overlap', 'error', '線のラベル「' + L.e.label + '」(' + L.e.id + ') がフレーム ' + nameOf(f) + ' の名前に重なっています', [f.id], [L.e.id], x); }
            });
            for (var j = i + 1; j < labels.length; j++) {
                var M = labels[j];
                if (!mine && !scopeEdgeIds[String(M.e.id)]) { continue; }
                var y = inter(L.box, M.box);
                if (y) { report('overlap', 'error', '線のラベル「' + L.e.label + '」と「' + M.e.label + '」が重なっています', [], [L.e.id, M.e.id], y); }
            }
        });

        // 3. フレームの名前（枠の上の 1 行）
        var frameLabel = function (f) {
            var t = TM.itemTextBlocks(f)[0];
            return t && t.text ? t : null;
        };
        frames.forEach(function (f) {
            var t = frameLabel(f);
            if (!t) { return; }
            var fb = boxOf(f);
            var mine = inScope(f.id);
            if (mine && t.box.w > fb.w + 0.5) {
                report('overflow', 'error', 'フレーム ' + nameOf(f) + ' の名前が枠より長く、はみ出しています（枠を ' + Math.ceil(t.box.w) + ' 以上に・名前を短く）', [f.id], [], t.box);
            }
            g.near(t.box).forEach(function (it) {
                if (!mine && !inScope(it.id)) { return; }
                var x = inter(t.box, stack(it));
                if (x) { report('overlap', 'error', 'フレーム ' + nameOf(f) + ' の名前が ' + nameOf(it) + ' に重なっています', [f.id, it.id], [], x); }
            });
            frames.forEach(function (h) {
                if (h === f || (!mine && !inScope(h.id))) { return; }
                var hb = boxOf(h);
                // 入れ子（f が h の中 — 正典の中身）なら名前が h の中に収まっていればよい — 枠をまたげば重なり
                if (inFrame(h, f)) {
                    if (inter(t.box, hb) && !contains(hb, t.box)) { report('overflow', 'error', 'フレーム ' + nameOf(f) + ' の名前が外のフレーム ' + nameOf(h) + ' の枠をまたいでいます（外の枠の上の余白を広げる）', [f.id, h.id], [], t.box); }
                    return;
                }
                var x = inter(t.box, hb);
                if (x) { report('overlap', 'error', 'フレーム ' + nameOf(f) + ' の名前がフレーム ' + nameOf(h) + ' に重なっています', [f.id, h.id], [], x); }
            });
        });

        // 4. はみ出し — 文字が箱に入らない
        vItems.forEach(function (it) {
            if (!inScope(it.id) || it.type === 'frame') { return; }
            TM.itemTextBlocks(it).forEach(function (t) {
                if (!t.text || !t.wrap || t.box.h === null || t.box.h === undefined) { return; }
                if (t.part === 'label') { return; }
                var m = TM.measureText(t.text, { px: t.px, lineHeight: t.lineHeight, bold: t.bold, maxWidth: Math.max(1, t.box.w) });
                if (m.height > t.box.h + 1) {
                    report('overflow', 'error', nameOf(it) + ' の文字（' + (t.part === 'body' ? '本文' : t.part) + '）が箱に入りません（約 ' + m.lines + ' 行・高さ ' + Math.ceil(m.height) + ' > ' + Math.floor(Math.max(0, t.box.h)) + '）。箱を大きく（fractal_diagram の tidy）・文字を短く',
                        [it.id], [], t.box);
                }
            });
        });

        // 5. はみ出し — item がフレームの枠をまたぐ・フレームどうしが一部だけ重なる
        frames.forEach(function (f) {
            var fb = boxOf(f);
            solid.forEach(function (it) {
                if (!inScope(it.id) && !inScope(f.id)) { return; }
                var b = boxOf(it);
                if (inter(fb, b) && !inFrame(f, it) && !contains(b, fb)) {
                    report('overflow', 'error', nameOf(it) + ' がフレーム ' + nameOf(f) + ' の枠をまたいでいます（中に入れるか外に出す）', [it.id, f.id], [], inter(fb, b));
                }
            });
            frames.forEach(function (h) {
                if (String(h.id) <= String(f.id) || (!inScope(h.id) && !inScope(f.id))) { return; }
                var hb = boxOf(h);
                if (inter(fb, hb) && !inFrame(f, h) && !inFrame(h, f)) {
                    report('overflow', 'error', 'フレーム ' + nameOf(f) + ' と ' + nameOf(h) + ' が一部だけ重なっています（入れ子にするか離す）', [f.id, h.id], [], inter(fb, hb));
                }
            });
        });

        // ── 線の形（点の並び）──
        var paths = scopeEdges.map(function (e) { return { e: e, pts: CM.edgePathPoints(geos[e.id], 16) }; });
        var allPaths = vEdges.filter(function (e) { return !!geos[e.id]; }).map(function (e) { return { e: e, pts: CM.edgePathPoints(geos[e.id], 16) }; });
        var segGrid = new Grid();
        allPaths.forEach(function (P, pi) {
            for (var k = 0; k + 1 < P.pts.length; k++) { segGrid.add(segBox(P.pts[k], P.pts[k + 1]), { pi: pi, k: k }); }
        });

        // 6. 線の交差
        var crossSeen = new Set();
        var endBoxes = function (e) {
            return ['from', 'to'].map(function (w) { var id = endItem(e, w); return id && byId[id] ? boxOf(byId[id]) : null; }).filter(Boolean);
        };
        allPaths.forEach(function (P, pi) {
            if (!scopeEdgeIds[String(P.e.id)]) { return; }
            var mineEnds = endBoxes(P.e);
            for (var k = 0; k + 1 < P.pts.length; k++) {
                var p1 = P.pts[k], p2 = P.pts[k + 1];
                segGrid.near(segBox(p1, p2)).forEach(function (s) {
                    if (s.pi === pi) { return; }
                    var Q = allPaths[s.pi];
                    var key = pi < s.pi ? pi + ':' + s.pi : s.pi + ':' + pi;
                    if (crossSeen.has(key)) { return; }
                    var p3 = Q.pts[s.k], p4 = Q.pts[s.k + 1];
                    if (!segCross(p1, p2, p3, p4)) { return; }
                    var c = crossPoint(p1, p2, p3, p4);
                    // 同じ item から出る・入る線の分かれ目（端の item の近く）は数えない
                    var near = mineEnds.concat(endBoxes(Q.e)).some(function (b) { return distToBox(c, b) < END_CLEAR; });
                    if (near) { return; }
                    crossSeen.add(key);
                    report('edge-crossing', 'warning', '線 ' + P.e.id + ' と ' + Q.e.id + ' が交わっています（並べ直す — fractal_diagram の tidy・つなぎ方を変える）', [], [P.e.id, Q.e.id], { x: c.x - 4, y: c.y - 4, w: 8, h: 8 });
                });
            }
        });

        // 7. item を横切る線（フレームの名前も）
        var obstacles = new Grid();
        solid.forEach(function (it) {
            if (isAct(it)) { return; }
            var b = boxOf(it);
            if (CM.isLifeline(it)) { b = { x: b.x, y: b.y, w: b.w, h: Math.min(CM.LIFELINE_HEAD, b.h) }; }
            obstacles.add(b, { it: it, box: b, label: false });
        });
        frames.forEach(function (f) { var t = frameLabel(f); if (t) { obstacles.add(t.box, { it: f, box: t.box, label: true }); } });
        paths.forEach(function (P) {
            var f = endItem(P.e, 'from'), t = endItem(P.e, 'to');
            var hit = Object.create(null);
            for (var k = 0; k + 1 < P.pts.length; k++) {
                var p = P.pts[k], q = P.pts[k + 1];
                obstacles.near(segBox(p, q)).forEach(function (ob) {
                    var id = String(ob.it.id);
                    if (hit[id + (ob.label ? ':l' : '')]) { return; }
                    if (!ob.label && (id === f || id === t)) { return; }
                    // 線の端の実行中の箱の生存線（メッセージは自分の生存線の上から出る）は数えない
                    if (!ob.label && (lifelineOfAct[f] === id || lifelineOfAct[t] === id)) { return; }
                    if (segThroughBox(p, q, ob.box, ob.label ? 0 : THROUGH_INSET)) {
                        hit[id + (ob.label ? ':l' : '')] = true;
                        report('edge-through-item', 'error', '線 ' + P.e.id + ' が ' + (ob.label ? 'フレーム ' + nameOf(ob.it) + ' の名前' : nameOf(ob.it)) + ' を横切っています（並べ直す — fractal_diagram の tidy）', [ob.it.id], [P.e.id], ob.box);
                    }
                });
            }
        });

        // 7b. 遠回りの線（両端が item に付く線 — 生存線・実行中の箱のメッセージは数えない）
        paths.forEach(function (P) {
            var f = endItem(P.e, 'from'), t = endItem(P.e, 'to');
            var A = f && byId[f], B = t && byId[t];
            if (!A || !B || CM.isLifeline(A) || CM.isLifeline(B) || isAct(A) || isAct(B)) { return; }
            var len = 0;
            for (var k = 0; k + 1 < P.pts.length; k++) { len += Math.abs(P.pts[k + 1].x - P.pts[k].x) + Math.abs(P.pts[k + 1].y - P.pts[k].y); }
            var a = boxOf(A), b = boxOf(B);
            var gx = Math.max(0, a.x - (b.x + b.w), b.x - (a.x + a.w)), gy = Math.max(0, a.y - (b.y + b.h), b.y - (a.y + a.h));
            var base = gx + gy;
            if (len > base * DETOUR_FACTOR + DETOUR_SLACK) {
                report('edge-detour', 'warning', '線 ' + P.e.id + '（' + nameOf(A) + ' → ' + nameOf(B) + '）が大きく回り込んでいます（長さ約 ' + Math.round(len) + ' — 端の間は約 ' + Math.round(base) + '）。並べ直す（tidy・direction を変える）・グループの分け方を変える',
                    [A.id, B.id], [P.e.id], CM.edgeBounds(geos[P.e.id]) ? (function (eb) { return { x: eb.minX, y: eb.minY, w: eb.maxX - eb.minX, h: eb.maxY - eb.minY }; })(CM.edgeBounds(geos[P.e.id])) : null);
            }
        });

        // 8. 格子からのずれ
        var sized = { sticky: true, text: true, shape: true, frame: true };
        vItems.forEach(function (it) {
            if (!inScope(it.id)) { return; }
            var b = boxOf(it);
            var bad = [];
            // 実行中の箱の x は生存線の点線で決まる（吸い付く）— 見ない
            if (!(isAct(it) && lifelineOfAct[String(it.id)]) && !onGrid(b.x, grid)) { bad.push('x'); }
            if (!onGrid(b.y, grid)) { bad.push('y'); }
            if (sized[it.type]) {
                var def = it.type === 'shape' ? CM.defaultSize('shape', { shape: it.shape }) : null;
                // 文字を箱の外に描く形（開始・終了・同期バー・実行中の箱 — 正典 TM.textOutside。並べる側も既定の大きさのまま）は既定の大きさを許す
                var keepDefault = def && TM.textOutside(it.shape);
                if (!onGrid(b.w, grid) && !(keepDefault && b.w === def.w)) { bad.push('w'); }
                if (!onGrid(b.h, grid) && !(keepDefault && b.h === def.h)) { bad.push('h'); }
            }
            if (bad.length) {
                report('off-grid', 'warning', nameOf(it) + ' の ' + bad.join('・') + ' が ' + grid + 'px の格子に乗っていません（' + bad.map(function (k) { return k + '=' + Math.round(b[k] * 100) / 100; }).join(' ') + '）', [it.id], [], b);
            }
        });

        // 9. 小さすぎる文字（箱に比べて文字がとても小さい）
        vItems.forEach(function (it) {
            if (!inScope(it.id) || it.type === 'frame' || it.type === 'image') { return; }
            if (it.type === 'shape' && (CM.isLifeline(it) || isAct(it) || CM.isClassShape(it))) { return; }
            TM.itemTextBlocks(it).forEach(function (t) {
                if (!t.text || t.part !== 'body' || !t.wrap || !(t.box.w > 0) || !(t.box.h > 0)) { return; }
                if (Math.min(t.box.w, t.box.h) < SMALL_SIDE_EM * t.px) { return; }
                var m = TM.measureText(t.text, { px: t.px, lineHeight: t.lineHeight, bold: t.bold, maxWidth: t.box.w });
                if (m.width * m.height < SMALL_FILL * t.box.w * t.box.h) {
                    report('text-too-small', 'warning', nameOf(it) + ' は箱に比べて文字がとても小さく見えます（箱 ' + Math.round(boxOf(it).w) + '×' + Math.round(boxOf(it).h) + ' に ' + t.px + 'px の文字 — 箱を文字に合わせる: fractal_diagram の tidy）', [it.id], [], boxOf(it));
                }
            });
        });

        // ── 絵（preview）で見たときの字の大きさの目安 ──
        var sb = null, minPx = Infinity;
        vItems.forEach(function (it) {
            if (!inScope(it.id)) { return; }
            var b = boxOf(it);
            sb = sb ? { minX: Math.min(sb.minX, b.x), minY: Math.min(sb.minY, b.y), maxX: Math.max(sb.maxX, b.x + b.w), maxY: Math.max(sb.maxY, b.y + b.h) } : { minX: b.x, minY: b.y, maxX: b.x + b.w, maxY: b.y + b.h };
            TM.itemTextBlocks(it).forEach(function (t) { if (t.text) { minPx = Math.min(minPx, t.px); } });
        });
        var preview = null;
        if (sb) {
            var long = Math.max(sb.maxX - sb.minX, sb.maxY - sb.minY, 1);
            var scale = Math.min(1, PREVIEW_MAX / long);
            preview = { scale: Math.round(scale * 1000) / 1000, textPx: isFinite(minPx) ? Math.round(minPx * scale * 10) / 10 : null };
            if (preview.textPx !== null && preview.textPx < READABLE_PX) {
                preview.hint = '全体を 1 枚の絵（長い辺 ' + PREVIEW_MAX + 'px）にすると文字は約 ' + preview.textPx + 'px — 読むときはフレームか範囲を指定して preview する';
            }
        }
        var box = sb ? { x: sb.minX, y: sb.minY, w: sb.maxX - sb.minX, h: sb.maxY - sb.minY } : null;
        var checkedItems = Object.keys(scope).length;
        var skipped = notChecked.hidden.length + notChecked.missing.length;
        // ok = 問題が 0 件で、何かを見た（描かれる item が 1 つ以上）・頼まれたものを全部見た（非表示のレイヤー・無い id が無い）
        var out = { ok: total === 0 && checkedItems > 0 && !skipped, total: total, counts: {}, issues: issues, scope: { items: checkedItems, edges: scopeEdges.length, box: round1(box) }, preview: preview };
        if (skipped) { out.scope.notChecked = { hidden: notChecked.hidden, missing: notChecked.missing }; }
        if (!checkedItems || skipped) {
            out.reason = !checkedItems && !skipped ? '確かめる item がありません（描かれる item が 0 個）'
                : '見られなかったものがあります（' + [notChecked.hidden.length ? '非表示のレイヤー: ' + notChecked.hidden.join(', ') : '', notChecked.missing.length ? '無い id: ' + notChecked.missing.join(', ') : ''].filter(Boolean).join(' / ') + '）— 確かめていないので ok にしません';
        }
        Object.keys(counts).forEach(function (k) { out.counts[k] = counts[k]; });
        if (total > issues.length) { out.truncated = true; }
        return out;
    }

    var _api = {
        GRID: GRID,
        MAX_ISSUES: MAX_ISSUES,
        KINDS: ['overlap', 'overflow', 'edge-crossing', 'edge-through-item', 'edge-detour', 'off-grid', 'text-too-small'],
        checkCanvas: checkCanvas
    };

    if (typeof module !== 'undefined' && module.exports) { module.exports = _api; }
    if (typeof window !== 'undefined') { window.CanvasDiagramCheck = _api; }
})();
