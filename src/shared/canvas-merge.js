// canvas-merge — キャンバス（.canvas）の中身の 3-way（正典。spec 20261215-1541-mcp-canvas-write D4 / D5 — 前は src/sync-merge.ts の中にあった）
//
// 🔴 キャンバスを 3 つで混ぜるのはこの 1 つの関数（mergeCanvasText）だけ（L-20261027-mcp-mirror-drift — 写さない）。呼ぶのは:
//   - 同期（S3・Google Drive — src/sync-merge.ts の mergeFileContents。spec 20261207-1238-s3-sync-merge D2 / ADR-0017）
//   - host の保存の衝突（外が先に書いた — VS Code のキャンバスのエディタ src/canvasProvider.ts・Notes の NotesFileManager.saveCanvasFile。
//     デスクトップ版も同じ host のコード）
//   - 画面（src/webview/canvas.js — 外の変更の取り込み・取り込みを待つ間の保存・undo / redo の 1 歩だけを戻す）
// 読み書きは canvas-model の正典（parseCanvas / fromObject / serializeCanvas）。比べ方・id の並びの 3-way は external-merge の正典
// （deepEqual / mergeIdList）。
//
// 決まり（spec 20261207-1238 D2・20261211-1911 D4・20261211-1333・20261211-1925 — 前の sync-merge.ts と同じ）:
//   - item・線・レイヤーの id ごと。id の無い canvas はファイル名を id にする（opts.id — エディタと同じ）
//   - 同じ item の文字・名前・リンクの先・画像（text・sections・label・link・name・src）の衝突は theirs の item を少しずらした写し
//     （id = 元の id + '-ext' + 中身の hash）に残し、同じ線のラベルの衝突は 2 つを改行で、canvas の題の衝突は「ours / theirs」でつなぐ。
//     位置・色などの衝突は ours。片方が消し、もう片方が変えた item・線は残す
//   - 同じ id の item の種類が違う（片方がアイコンをフレームにした）ときは欄ごとに混ぜず、種類を変えた側を丸ごと取り、もう片方が変えて
//     いればそれを写しに残す
//   - 線の両端（from / fromAnchor / fromPoint / fromOn と to の側の 8 欄）は 1 つのまとまりとして混ぜ、線に付いた端の点と割合（相手の線から
//     求め直すだけの値）は変えたことに数えない（sameEdgeEnds）。曲がり点（points）は変えた側の点をその側の両端と一緒に渡し、正典が混ぜた
//     両端に合わせて直す。両端の動きに付いていっただけの点は変えたことに数えない（sameEdge）
//   - 基準の中身が無い（両方で新しく作った・写しが無い・host が覚えていない）ときは、両方が同じ所だけを基準にする（agreement — 違う所は
//     両方が変えたとみなし、衝突は両方残す。空の基準で混ぜると、両方にある同じ id の theirs の側の変更が黙って消える）
//   - ours / theirs が読めない・この版より新しい version なら null（混ぜない — 呼ぶ側が今までの扱い: 同期 = 競合の写し、host = 読み直し）
//
// 共有の仕方（external-merge.js / canvas-model.js と同じ UMD）:
//   - host ts: require('./shared/canvas-merge')（esbuild がバンドルに畳み込む）
//   - webview: canvas-model.js・external-merge.js の後に読む（window.CanvasMerge）— src/canvasWebviewContent.ts・src/notesWebviewContent.ts
//     （本番 inline）と test/build-standalone-canvas.js・test/build-standalone-notes.js（ハーネス）の 4 か所に要登録
(function (root, factory) {
    var cjs = typeof module !== 'undefined' && module.exports;
    // 依存は初めて使うときに引いて覚える（webview では読み込む順に依らない。window に無ければ CommonJS — host・node の試験。比べるたびに
    // 引き直さない — 1 回の混ぜで何万回も比べる）
    var resolved = null;
    var api = factory(function () {
        if (resolved) { return resolved; }
        var CM = root && root.CanvasModel;
        var EM = root && root.ExternalMerge;
        if ((!CM || !EM) && typeof require === 'function') {
            if (!CM) { CM = require('./canvas-model'); }
            if (!EM) { EM = require('./external-merge'); }
        }
        var d = { CM: CM, EM: EM };
        if (CM && EM) { resolved = d; }
        return d;
    });
    if (cjs) { module.exports = api; }
    if (root) { root.CanvasMerge = api; }
})(typeof window !== 'undefined' ? window : null, function (deps) {
    'use strict';

    function CMod() { return deps().CM; }
    function EMod() { return deps().EM; }

    function isObj(v) { return !!v && typeof v === 'object' && !Array.isArray(v); }

    function eq(a, b) { return EMod().deepEqual(a, b); }

    function clone(v) { return v === undefined ? v : JSON.parse(JSON.stringify(v)); }

    function unionKeys(objs) {
        var seen = Object.create(null);
        var out = [];
        for (var i = 0; i < objs.length; i++) {
            var o = objs[i];
            if (!o) { continue; }
            var ks = Object.keys(o);
            for (var j = 0; j < ks.length; j++) {
                if (!seen[ks[j]]) { seen[ks[j]] = true; out.push(ks[j]); }
            }
        }
        return out;
    }

    // ── 基準の中身が無いとき（両方が同じ所だけを基準にする）──

    /**
     * 両方が同じ値の所（基準の中身が無いときの仮の基準）。オブジェクトは欄ごとに、ほかの値は同じときだけ（違う所は基準に入れない —
     * 3-way では「両方が変えた」になり、衝突の決まりで両方残す）。両方に無い・違えば undefined。
     * .out・outline.note の同期（sync-merge.ts の mergeFileContents）もこれを使う
     */
    function agreement(o, t) {
        if (eq(o, t)) { return clone(o); }
        if (isObj(o) && isObj(t)) {
            var out = {};
            var ks = unionKeys([o, t]);
            for (var i = 0; i < ks.length; i++) {
                var a = agreement(o[ks[i]], t[ks[i]]);
                if (a !== undefined) { out[ks[i]] = a; }
            }
            return out;
        }
        return undefined;
    }

    /** id → 項目（並びの順。同じ id は最初のもの） */
    function byId(list) {
        var m = new Map();
        if (!Array.isArray(list)) { return m; }
        for (var i = 0; i < list.length; i++) {
            var x = list[i];
            if (x && typeof x === 'object' && x.id !== undefined && x.id !== null && !m.has(String(x.id))) { m.set(String(x.id), x); }
        }
        return m;
    }

    function idsOf(list) { return Array.from(byId(list).keys()); }

    /** canvas の仮の基準: 上の欄と、両方にある id の item・線・レイヤーの同じ所（並びは ours） */
    function canvasAgreement(o, t) {
        var base = {};
        var ks = unionKeys([o, t]);
        for (var i = 0; i < ks.length; i++) {
            var k = ks[i];
            if (k === 'items' || k === 'edges' || k === 'layers') { continue; }
            var a = agreement(o[k], t[k]);
            if (a !== undefined) { base[k] = a; }
        }
        ['items', 'edges', 'layers'].forEach(function (list) {
            if (!Array.isArray(o[list]) && !Array.isArray(t[list])) { return; }
            var tm = byId(t[list]);
            var arr = [];
            byId(o[list]).forEach(function (ov, id) {
                var tv = tm.get(id);
                if (!tv) { return; }
                var ag = agreement(ov, tv);
                if (isObj(ag)) { ag.id = ov.id; arr.push(ag); }
            });
            base[list] = arr;
        });
        return base;
    }

    /** 2 つの題の衝突（両方が基準から別の題に変えた）なら「ours / theirs」、そうでなければ null（outline.note の題の同期も使う） */
    function joinedTitle(b, o, t) {
        if (typeof o !== 'string' || typeof t !== 'string' || o === t || eq(o, b) || eq(t, b)) { return null; }
        return o + ' / ' + t;
    }

    // ── canvas（item・線・レイヤーの id ごと）──

    /** 1 つの値の 3-way（external-merge の merge3Value と同じ決まり）。conflict = 両方が別の値に変えた */
    function merge3(b, o, t) {
        if (eq(o, b)) { return { v: t, conflict: false }; }
        if (eq(t, b)) { return { v: o, conflict: false }; }
        if (eq(o, t)) { return { v: o, conflict: false }; }
        return { v: o, conflict: true };
    }

    /**
     * id の並び（items の重なり順・edges・layers）の 3-way。external-merge の mergeIdList（ours の並びを土台に、theirs が消したものを消し、
     * theirs が足したものを theirs での直前の要素の後ろに入れる）の後、keep に無いものを外し、keep の残りを後ろに足す
     */
    function mergeOrder(base, ours, theirs, keep) {
        var order = EMod().mergeIdList(idsOf(base), idsOf(ours), idsOf(theirs)).filter(function (id) { return keep.has(id); });
        var seen = new Set(order);
        keep.forEach(function (_v, id) { if (!seen.has(id)) { seen.add(id); order.push(id); } });
        return order;
    }

    /**
     * id → 項目の 3-way（external-merge の mergeEntries と同じ決まり）。両方にあれば mergeOne で中身を混ぜる。
     * 片方だけにあれば: 基準に無い（足した）か、基準から変えていれば残す。変えていなければ（もう片方が消した）消す。
     * same = 「変えていない」の比べ方（既定は欄がすべて同じ — 線は求め直すだけの値を除いて比べる: sameEdge）。
     * 返り値 { merged: id → 混ぜた項目, removed: id → 混ぜた結果で消えたもの（最後に見た版）}
     */
    function mergeEntriesById(b, o, t, mergeOne, same) {
        var isSame = same || eq;
        var merged = new Map();
        var removed = new Map();
        var ids = [];
        var seen = new Set();
        [b, o, t].forEach(function (m) { m.forEach(function (_v, id) { if (!seen.has(id)) { seen.add(id); ids.push(id); } }); });
        // clashes = 片方が消し、もう片方が変えたので残した数 + 基準に無い同じ id を両方が違う中身で足した数（ours を取った — undo / redo の向き
        // keepOurs が衝突に数える。同期の向きでは数えない — 今までどおり）
        var clashes = 0;
        ids.forEach(function (id) {
            var bv = b.get(id), ov = o.get(id), tv = t.get(id);
            if (ov && tv) {
                if (!bv && !eq(ov, tv)) { clashes++; }
                merged.set(id, bv ? mergeOne(bv, ov, tv, id) : clone(ov));
            } else if (ov) {
                if (!bv || !isSame(ov, bv)) { merged.set(id, clone(ov)); if (bv) { clashes++; } } else { removed.set(id, ov); }
            } else if (tv) {
                if (!bv || !isSame(tv, bv)) { merged.set(id, clone(tv)); if (bv) { clashes++; } } else { removed.set(id, tv); }
            } else if (bv) {
                removed.set(id, bv);
            }
        });
        return { merged: merged, removed: removed, clashes: clashes };
    }

    /**
     * 線の両端の欄（spec 20261211-1333-canvas-line-to-line — 2026-12-11 レビュー）。8 欄を 1 つのまとまりとして混ぜる: 欄ごとに混ぜると、片方の
     * 端の付け替え・向きの反対と、もう片方が変えた（相手の線を動かして書き直した）点が混ざり、線が壊れる（長さ 0・元の位置へ向かう線）
     */
    var EDGE_END_FIELDS = ['from', 'fromAnchor', 'fromPoint', 'fromOn', 'to', 'toAnchor', 'toPoint', 'toOn'];

    /** 2 つの点（{ x, y }）が同じ所か（小数の端数 — 正典は点を小数 6 桁で書く — は同じ） */
    function samePoint(p, q) {
        if (!isObj(p) || !isObj(q) || typeof p.x !== 'number' || typeof p.y !== 'number' || typeof q.x !== 'number' || typeof q.y !== 'number') { return false; }
        return Math.abs(p.x - q.x) <= 1e-3 && Math.abs(p.y - q.y) <= 1e-3;
    }

    /**
     * 線の両端のまとまりが基準 b から変わっていないか（s = ours か theirs の線）: 8 欄が同じ。ただし線に付いた端（知っている形の fromOn / toOn を
     * 持ち item に付かない端 — 正典 isOnEnd）は、相手の線と t のほかの欄（端に付けた印など）が同じで、割合 t か点（fromPoint / toPoint）のどちらかが
     * 同じなら変えていない（どちらも操作が書き直すだけの値 — 相手の線が動いて付いていった点・相手の線の片方の端が動いて決め直した t: spec
     * 20261211-1333-canvas-line-to-line D3。2026-12-11 レビュー（spec 20261211-1925-canvas-line-bend-points）: t を決め直しただけの線を「変えた」と
     * 数えて、片方が消した線が戻っていた）
     */
    function sameEdgeEnds(s, b) {
        var CM = CMod();
        var key = function (e) {
            var out = {};
            EDGE_END_FIELDS.forEach(function (f) { if (e[f] !== undefined) { out[f] = e[f]; } });
            ['from', 'to'].forEach(function (w) { if (CM.isOnEnd(e, w)) { delete out[w + 'Point']; delete out[w + 'On']; } });
            return out;
        };
        if (!eq(key(s), key(b))) { return false; }
        var ends = ['from', 'to'];
        for (var i = 0; i < ends.length; i++) {
            var w = ends[i];
            var so = !!CM.isOnEnd(s, w);
            if (so !== !!CM.isOnEnd(b, w)) { return false; }
            if (!so) { continue; }
            var sOn = Object.assign({}, s[w + 'On']), bOn = Object.assign({}, b[w + 'On']);
            var sameT = eq(sOn.t, bOn.t);
            delete sOn.t;
            delete bOn.t;
            if (!eq(sOn, bOn) || (!sameT && !samePoint(s[w + 'Point'], b[w + 'Point']))) { return false; }
        }
        return true;
    }

    /**
     * 線が基準 b から変わっていないか（a = ours か theirs の線、aDoc = その側の中身・bDoc = 基準の中身 — 片方が消した線を、もう片方が書き直すだけの値で
     * 残さない）: 両端（sameEdgeEnds）・曲がり点（両端の動きに付いていっただけの点は変えていない — 正典 bendPointsFollowed: spec
     * 20261211-1925-canvas-line-bend-points D4）・ほかの欄（同じ）
     */
    function sameEdge(a, b, bDoc, aDoc) {
        var rest = function (e) {
            var o = Object.assign({}, e);
            EDGE_END_FIELDS.forEach(function (f) { delete o[f]; });
            delete o.points;
            return o;
        };
        return eq(rest(a), rest(b)) && sameEdgeEnds(a, b) && !!CMod().bendPointsFollowed(bDoc, b, aDoc, a);
    }

    /** item の中身の欄（衝突したら theirs の item を写しにして両方残す — 文字・クラスの区画・アイコンの名前・リンクの先・ファイルの名前・画像） */
    var ITEM_TEXT_FIELDS = ['text', 'sections', 'label', 'link', 'name', 'src'];
    /** 写しを置く位置のずれ（world px） */
    var COPY_OFFSET = 24;

    /**
     * .canvas の中身（文字列）の 3-way。baseText = null・読めない基準は、両方が同じ所だけを基準にする。opts = parseCanvas の既定値
     * （id = ファイル名 — id の無い canvas を混ぜても id が変わらない）。ours・theirs が読めない / この版より新しい version なら null。
     * 返り値 { text: 正典で書いた中身, conflicts: 同じ所を両方が変えて両方残した数（0 = きれいに混ざった）}
     * how.keepOurs（spec 20261215-1541-mcp-canvas-write D5 — 画面の undo / redo の向き: ours = 今の中身・theirs = その 1 歩の前 / 後・基準 = もう片方）:
     * 同じ所を両方が変えたら ours を取り、写し・つないだ題 / ラベルを作らない（外が後から変えた欄は外の値のまま — 戻さない）。conflicts はそうして
     * 戻せなかった所の数（片方が消し、もう片方が変えたので残した item・線も数える）
     */
    function mergeCanvasText(baseText, oursText, theirsText, opts, how) {
        var CM = CMod();
        var keepOurs = !!(how && how.keepOurs);
        var po = CM.parseCanvas(oursText, opts);
        var pt = CM.parseCanvas(theirsText, opts);
        if (!po.ok || po.readOnly || !pt.ok || pt.readOnly) { return null; }
        var ours = po.canvas;
        var theirs = pt.canvas;
        var pb = baseText !== null && baseText !== undefined ? CM.parseCanvas(baseText, opts) : null;
        var base = pb && pb.ok && !pb.readOnly ? pb.canvas : canvasAgreement(ours, theirs);
        var conflicts = 0;
        /** 欄の 3-way（keepOurs の向きは ours を取った衝突を数える） */
        var field = function (b, o, t) {
            var r = merge3(b, o, t);
            if (keepOurs && r.conflict) { conflicts++; }
            return r;
        };

        // top-level（id・title・知らない欄。version は大きいほう — 書くときに要る version へ上がる）。題の衝突は両方つなぐ（keepOurs は ours）
        var out = {};
        unionKeys([base, ours, theirs]).forEach(function (k) {
            if (k === 'items' || k === 'edges' || k === 'layers' || k === 'version') { return; }
            var title = k === 'title' && !keepOurs ? joinedTitle(base[k], ours[k], theirs[k]) : null;
            if (title !== null) { out[k] = title; conflicts++; return; }
            var r = field(base[k], ours[k], theirs[k]);
            if (r.v !== undefined) { out[k] = clone(r.v); }
        });
        out.version = Math.max(Number(ours.version) || 1, Number(theirs.version) || 1);

        // item
        var copies = [];
        var items = mergeEntriesById(byId(base.items), byId(ours.items), byId(theirs.items), function (bv, ov, tv, id) {
            // 種類が違う（片方が同じ id のまま type を変えた — アイコンの「フレームにする」: spec 20261211-1911-canvas-frame-style-icon-frame D4）:
            // 欄ごとに混ぜない（画像とフレームの欄が混ざった item になる）。type を変えた側（基準の type と違う側。基準の type が分からない — 基準の
            // 中身が無く両方が同じ所だけを基準にした — ときは ours）の item を丸ごと取り、もう片方が基準から何か変えていれば（基準が無いときも）
            // その item を写し（id + '-ext' + 中身の hash・少しずらす — 文字の衝突の写しと同じ）に残す（衝突に数える。消すより残す）
            if (ov.type !== tv.type) {
                // keepOurs: item を 1 つの値として混ぜる（ours が基準から変えていれば ours — 写しは作らない）
                if (keepOurs) { return clone(field(bv, ov, tv).v); }
                var oursWins = bv.type !== ov.type;
                var keep = oursWins ? ov : tv, other = oursWins ? tv : ov;
                if (!eq(other, bv)) {
                    var cp = clone(other);
                    cp.id = id + '-ext' + CM.hashText(JSON.stringify(other));
                    if (typeof cp.x === 'number') { cp.x += COPY_OFFSET; }
                    if (typeof cp.y === 'number') { cp.y += COPY_OFFSET; }
                    copies.push({ afterId: id, item: cp });
                }
                return clone(keep);
            }
            var it = {};
            var textConflict = false;
            unionKeys([bv, ov, tv]).forEach(function (f) {
                var r = field(bv[f], ov[f], tv[f]);
                if (r.conflict && !keepOurs && ITEM_TEXT_FIELDS.indexOf(f) >= 0) { textConflict = true; }
                if (r.v !== undefined) { it[f] = clone(r.v); }
            });
            it.id = ov.id;
            if (textConflict) {
                var copy = clone(tv);
                copy.id = id + '-ext' + CM.hashText(ITEM_TEXT_FIELDS.map(function (f) { return JSON.stringify(tv[f] === undefined ? null : tv[f]); }).join('\u0000'));
                if (typeof copy.x === 'number') { copy.x += COPY_OFFSET; }
                if (typeof copy.y === 'number') { copy.y += COPY_OFFSET; }
                copies.push({ afterId: id, item: copy });
            }
            return it;
        });

        // 線（両端の 8 欄はまとめて — 変えた側のまとまりを取り、両方が変えたら ours: 位置の衝突と同じ。ほかの欄は欄ごと）。曲がり点（points — 始点の側
        // からの並び・位置は両端に結びつく: spec 20261211-1925-canvas-line-bend-points D4 / D5）は変えた側（両端の動きに付いていっただけの点は変えて
        // いない — 正典 bendPointsFollowed。両方が変えたら ours）の点を、その側の両端（pointsEnds — 正典 edgeBendEnds）と一緒に渡し、正典が読むときに
        // 混ぜた両端に合わせて直す（反対にした・同じだけ動いた — 2026-12-11 レビュー: 片方が向きを反対にし、もう片方が点・両端を動かすと、反対の
        // 端と元の並びの点の線になって衝突も 0 だった）
        var baseEdges = byId(base.edges), oursEdges = byId(ours.edges), theirsEdges = byId(theirs.edges);
        var sideDoc = function (e) { return oursEdges.get(String(e.id)) === e ? ours : theirs; };
        var edges = mergeEntriesById(baseEdges, oursEdges, theirsEdges, function (bv, ov, tv) {
            var e = {};
            unionKeys([bv, ov, tv]).forEach(function (f) {
                if (EDGE_END_FIELDS.indexOf(f) >= 0 || f === 'points') { return; }
                var r = field(bv[f], ov[f], tv[f]);
                if (r.conflict && f === 'label' && !keepOurs) {
                    e.label = String(ov.label === undefined || ov.label === null ? '' : ov.label) + '\n' + String(tv.label === undefined || tv.label === null ? '' : tv.label);
                    conflicts++;
                    return;
                }
                if (r.v !== undefined) { e[f] = clone(r.v); }
            });
            var oursEndsSame = sameEdgeEnds(ov, bv);
            if (keepOurs && !oursEndsSame && !sameEdgeEnds(tv, bv) && !sameEdgeEnds(ov, tv)) { conflicts++; }
            var endsFrom = oursEndsSame ? tv : ov;
            EDGE_END_FIELDS.forEach(function (f) { if (endsFrom[f] !== undefined) { e[f] = clone(endsFrom[f]); } });
            var oursPointsFollowed = CM.bendPointsFollowed(base, bv, ours, ov), theirsPointsFollowed = CM.bendPointsFollowed(base, bv, theirs, tv);
            if (keepOurs && !oursPointsFollowed && !theirsPointsFollowed && !eq(ov.points, tv.points)) { conflicts++; }
            var pointsFrom = !oursPointsFollowed || theirsPointsFollowed ? ov : tv;
            if (pointsFrom.points !== undefined) {
                e.points = clone(pointsFrom.points);
                var pe = CM.edgeBendEnds(pointsFrom === ov ? ours : theirs, pointsFrom);
                if (pe) { e.pointsEnds = pe; }
            }
            e.id = ov.id;
            return e;
        }, function (a, b) { return sameEdge(a, b, base, sideDoc(a)); });

        // 残った線が指す item を片方が消していたら、その item も残す（片方が消し、もう片方がそれに線を足した・変えた — 消さない側に倒す）
        edges.merged.forEach(function (e) {
            ['from', 'to'].forEach(function (end) {
                var ref = e[end] === undefined || e[end] === null ? '' : String(e[end]);
                if (ref && !items.merged.has(ref) && items.removed.has(ref)) {
                    items.merged.set(ref, clone(items.removed.get(ref)));
                    items.removed.delete(ref);
                }
            });
        });

        // 重なり順（items の並び）。文字の衝突の写しは元の直後
        var order = mergeOrder(base.items, ours.items, theirs.items, items.merged);
        copies.forEach(function (c) {
            if (items.merged.has(c.item.id) || !items.merged.has(c.afterId)) { return; }
            items.merged.set(c.item.id, c.item);
            order.splice(order.indexOf(c.afterId) + 1, 0, c.item.id);
            conflicts++;
        });
        out.items = order.map(function (id) { return items.merged.get(id); });
        out.edges = mergeOrder(base.edges, ours.edges, theirs.edges, edges.merged).map(function (id) { return edges.merged.get(id); });

        // レイヤー（どれかの版が持っていれば）
        if ([base, ours, theirs].some(function (c) { return Array.isArray(c.layers); })) {
            var layers = mergeEntriesById(byId(base.layers), byId(ours.layers), byId(theirs.layers), function (bv, ov, tv) {
                var l = {};
                unionKeys([bv, ov, tv]).forEach(function (f) {
                    var r = field(bv[f], ov[f], tv[f]);
                    if (r.v !== undefined) { l[f] = clone(r.v); }
                });
                l.id = ov.id;
                return l;
            });
            out.layers = mergeOrder(base.layers, ours.layers, theirs.layers, layers.merged).map(function (id) { return layers.merged.get(id); });
            if (keepOurs) { conflicts += layers.clashes; }
        }
        // keepOurs: 片方が消し、もう片方が変えたので残した item・線（undo で消せなかった・戻せなかった）も数える
        if (keepOurs) { conflicts += items.clashes + edges.clashes; }

        // 正典で整える（線の端が無い item を指す線・重なった id）→ 書き出す
        var normalized = CM.fromObject(out, opts);
        if (!normalized.ok || normalized.readOnly) { return null; }
        return { text: CM.serializeCanvas(normalized.canvas), conflicts: conflicts };
    }

    /**
     * 2 つの中身が同じキャンバスか（書き方 — 字下げ・欄の並び — の違いは同じ。正典 parseCanvas で読んで external-merge の deepEqual で比べる）。
     * 読めない・この版より新しい version は、文字がそのまま同じときだけ同じ。画面の取り込み（混ぜた中身が外の中身と同じなら送り直さない）が使う
     */
    function sameCanvasText(a, b, opts) {
        if (a === b) { return true; }
        if (typeof a !== 'string' || typeof b !== 'string') { return false; }
        var CM = CMod();
        var pa = CM.parseCanvas(a, opts), pb = CM.parseCanvas(b, opts);
        if (!pa.ok || pa.readOnly || !pb.ok || pb.readOnly) { return false; }
        return eq(pa.canvas, pb.canvas);
    }

    /**
     * 画面と host がやり取りした最近の中身（hash → 中身。古いものから捨てる）。保存の衝突・外の変更を混ぜるときの基準を hash（正典
     * canvas-model.hashText — 保存の baseHash と同じ）で引く（spec 20261215-1541-mcp-canvas-write D4 — host は画面に送った / 受けた中身を、画面は
     * 送った / 受けた中身を覚える。見つからなければ null）。limit = 覚える数
     */
    function createRecentTexts(limit) {
        var max = Math.max(1, Math.floor(Number(limit) || 8));
        var list = [];   // { hash, text }（新しいものが後ろ）
        return {
            remember: function (text) {
                if (typeof text !== 'string') { return; }
                var h = CMod().hashText(text);
                for (var i = list.length - 1; i >= 0; i--) { if (list[i].hash === h) { list.splice(i, 1); } }
                list.push({ hash: h, text: text });
                while (list.length > max) { list.shift(); }
            },
            recall: function (hash) {
                if (typeof hash !== 'string' || !hash) { return null; }
                for (var i = list.length - 1; i >= 0; i--) { if (list[i].hash === hash) { return list[i].text; } }
                return null;
            },
            clear: function () { list = []; },
            size: function () { return list.length; }
        };
    }

    return {
        mergeCanvasText: mergeCanvasText,
        sameCanvasText: sameCanvasText,
        createRecentTexts: createRecentTexts,
        // .out・outline.note の同期（sync-merge.ts）も使う — 基準の中身が無いときの仮の基準・題の衝突
        agreement: agreement,
        joinedTitle: joinedTitle,
        ITEM_TEXT_FIELDS: ITEM_TEXT_FIELDS.slice(),
        EDGE_END_FIELDS: EDGE_END_FIELDS.slice()
    };
});
