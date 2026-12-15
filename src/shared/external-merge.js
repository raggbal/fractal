/**
 * 外部変更の 3-way マージ（spec 20261027-1700-mcp-full-ops D3 の拡張機能側 / AC-6）
 *
 * ADRL-0045 の「保留照合（deferred reconcile）」の中で使う。外部（MCP・AI CLI 等）が
 * .out / outline.note / md を書き換えたとき、UI が持っている古い内容で丸ごと上書きしない。
 * UI の内容は「基準（UI が最後に読んだ / 書いた中身）からの変更」として扱い、disk の最新に重ねる。
 *
 * 規則（正典。host の NotesFileManager / md manager と webview の outliner.js / editor.js が同じ関数を呼ぶ）:
 *  - 片方だけが変えたところは、変えた側を取る。両方が同じに変えたらそれ。
 *  - 両方が別の値に変えたところ（本当の衝突）は UI（ours）を取る。ただし本文は消さない:
 *      .out の text / subtext → UI の内容をそのノードに残し、外部の内容は直後の兄弟ノード
 *        （id = 元 id + '-ext' + 内容の hash。同じ衝突を何度通しても 1 つ）に残す。
 *      md の行 → UI の行のあとに外部の行を並べる（両方残す）。
 *  - 片方が消し、もう片方が変えたもの（ノード・項目）は残す（消さない側に倒す）。
 *  - .out のマインドマップの設定（mindmap）はキーごと・その groups / relationships は id ごと、ノードの mindmap（色・形）はキーごと、
 *    ピン留めのタグ（pinnedTags）は集合として、検索のフォーカス（searchFocusMode）は無い = false として（spec 20261216-0102-mcp-remaining-parity D6）。
 *  - 子の並び（rootIds / children / childIds）は、UI の並びを土台に、外部が消したものを消し、
 *    外部が足したものを外部での直前の要素の後ろに入れる。
 *  - .out の columns は列の id ごと・列の選択肢（options）は選択肢の id ごと（mergeColumns）。ノードの columnValues・gantt はキーごと、
 *    gantt.deps と選択肢の列のセル（選択肢の id の並び）は集合として（spec 20261215-2351-mcp-database-gantt D6）。outline.relations（DB リンクのつながり — spec 20261211-1033）は
 *    つながりの id ごと・組は (a, b) の集まり（mergeRelationsData — 片方が消したつながりは消す）。
 *
 * 単一真実の共有方式（whole-word.js / inapp-link-utils.js と同じ UMD）:
 *  - host ts: require('./external-merge')
 *  - webview: notesWebviewContent.ts（本番 inline）+ test/build-standalone-notes.js（ハーネス）で
 *    window.ExternalMerge として outliner-model.js の前に読み込む
 */
(function (root, factory) {
    var api = factory();
    if (typeof module !== 'undefined' && module.exports) {
        module.exports = api;
    }
    if (root) {
        root.ExternalMerge = api;
    }
})(typeof window !== 'undefined' ? window : null, function () {
    'use strict';

    // ── 比較 ──

    function isPlainObject(v) {
        return v !== null && typeof v === 'object' && !Array.isArray(v);
    }

    /** 「無い」と同じ扱いの値（serialize の既定値の省略・'' / [] / false の表記差を同じとみなす） */
    function isEmptyish(v) {
        if (v === undefined || v === null || v === '' || v === false) { return true; }
        if (Array.isArray(v)) { return v.length === 0; }
        if (isPlainObject(v)) { return Object.keys(v).length === 0; }
        return false;
    }

    function deepEqual(a, b) {
        if (a === b) { return true; }
        if (isEmptyish(a) && isEmptyish(b)) { return true; }
        if (Array.isArray(a) || Array.isArray(b)) {
            if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) { return false; }
            for (var i = 0; i < a.length; i++) {
                if (!deepEqual(a[i], b[i])) { return false; }
            }
            return true;
        }
        if (isPlainObject(a) && isPlainObject(b)) {
            var keys = unionKeys([a, b]);
            for (var k = 0; k < keys.length; k++) {
                if (!deepEqual(a[keys[k]], b[keys[k]])) { return false; }
            }
            return true;
        }
        return false;
    }

    function unionKeys(objs) {
        var seen = {};
        var out = [];
        for (var i = 0; i < objs.length; i++) {
            var o = objs[i];
            if (!isPlainObject(o)) { continue; }
            for (var k in o) {
                if (Object.prototype.hasOwnProperty.call(o, k) && !seen[k]) {
                    seen[k] = true;
                    out.push(k);
                }
            }
        }
        return out;
    }

    function clone(v) {
        return v === undefined ? undefined : JSON.parse(JSON.stringify(v));
    }

    /** 1 つの値の 3-way。conflict = 両方が別の値に変えた */
    function merge3Value(b, o, t) {
        if (deepEqual(o, b)) { return { v: t, conflict: false }; }
        if (deepEqual(t, b)) { return { v: o, conflict: false }; }
        if (deepEqual(o, t)) { return { v: o, conflict: false }; }
        return { v: o, conflict: true };
    }

    /** 文字列の短い hash（衝突コピーの id を決めるため。暗号用途ではない） */
    function shortHash(s) {
        var h = 5381;
        for (var i = 0; i < s.length; i++) {
            h = ((h << 5) + h + s.charCodeAt(i)) | 0;
        }
        return (h >>> 0).toString(36);
    }

    // ── id の並び ──

    /**
     * id 配列の 3-way。UI（ours）の並びを土台に、外部（theirs）が消したものを消し、
     * 外部が足したものを外部での直前の要素の後ろに入れる。
     */
    function mergeIdList(base, ours, theirs) {
        base = Array.isArray(base) ? base : [];
        ours = Array.isArray(ours) ? ours : [];
        theirs = Array.isArray(theirs) ? theirs : [];
        if (deepEqual(ours, base)) { return theirs.slice(); }
        if (deepEqual(theirs, base)) { return ours.slice(); }
        var inBase = toSet(base);
        var inTheirs = toSet(theirs);
        var inOurs = toSet(ours);
        var result = [];
        for (var i = 0; i < ours.length; i++) {
            var id = ours[i];
            if (inBase[id] && !inTheirs[id]) { continue; } // 外部が消した
            result.push(id);
        }
        for (var j = 0; j < theirs.length; j++) {
            var tid = theirs[j];
            if (inBase[tid] || inOurs[tid]) { continue; } // 外部が足したものだけ
            var pos = 0;
            for (var k = j - 1; k >= 0; k--) {
                var idx = result.indexOf(theirs[k]);
                if (idx !== -1) { pos = idx + 1; break; }
            }
            result.splice(pos, 0, tid);
        }
        return result;
    }

    function toSet(arr) {
        var s = {};
        for (var i = 0; i < arr.length; i++) { s[arr[i]] = true; }
        return s;
    }

    // ── 木（.out の nodes / outline.note の items）共通 ──

    /**
     * id → 項目 の map の 3-way（項目そのものの扱い）。
     * mergeEntry(b, o, t) が両方にある項目の中身を合成する。
     */
    function mergeEntries(bMap, oMap, tMap, mergeEntry) {
        bMap = isPlainObject(bMap) ? bMap : {};
        oMap = isPlainObject(oMap) ? oMap : {};
        tMap = isPlainObject(tMap) ? tMap : {};
        var out = {};
        var ids = unionKeys([bMap, oMap, tMap]);
        for (var i = 0; i < ids.length; i++) {
            var id = ids[i];
            var inB = Object.prototype.hasOwnProperty.call(bMap, id);
            var inO = Object.prototype.hasOwnProperty.call(oMap, id);
            var inT = Object.prototype.hasOwnProperty.call(tMap, id);
            if (inO && inT) {
                out[id] = inB ? mergeEntry(bMap[id], oMap[id], tMap[id], id) : clone(oMap[id]);
            } else if (inO) {
                // 外部が消した（または UI だけが足した）。UI が変えていれば残す
                if (!inB || !deepEqual(oMap[id], bMap[id])) { out[id] = clone(oMap[id]); }
            } else if (inT) {
                // UI が消した（または外部だけが足した）。外部が変えていれば残す
                if (!inB || !deepEqual(tMap[id], bMap[id])) { out[id] = clone(tMap[id]); }
            }
        }
        return out;
    }

    // ── .out ──

    var OUT_TEXT_FIELDS = ['text', 'subtext'];

    /** 集合の 3-way（並びは ours を土台に theirs が足したものを後ろへ）: どちらかが足したものは足し、どちらかが消したものは消す */
    function mergeSetList(b, o, t) {
        b = Array.isArray(b) ? b : []; o = Array.isArray(o) ? o : []; t = Array.isArray(t) ? t : [];
        var inList = function (list, v) { for (var i = 0; i < list.length; i++) { if (deepEqual(list[i], v)) { return true; } } return false; };
        var out = [];
        o.forEach(function (v) { if (!(inList(b, v) && !inList(t, v)) && !inList(out, v)) { out.push(v); } });
        t.forEach(function (v) { if (!inList(b, v) && !inList(out, v)) { out.push(v); } });
        return out;
    }
    /**
     * ノードの columnValues（列の値）と gantt（Gantt の依存関係 — spec 20261207-1301）の 3-way: 両方が変えたときは丸ごとで
     * なくキーごと（同じノードの別の列・別の前のタスクを両側で変えても、片方が黙って消えない）。gantt.deps は集合として混ぜる。
     * 選択肢の列（setKeys — その .out の multiselect の列の id）のセルの値（選択肢の id の並び）も集合として混ぜる（画面で「進行中」を付けた
     * セルに AI が担当者を足しても — 同じセルの別の選択肢を両側で付け外ししても — 片方が消えない: spec 20261215-2351-mcp-database-gantt D6）。
     * 同じキーを両方が別の値に変えたら ours（ほかの欄と同じ）。片方だけが変えた・形が object でないときは今までどおり丸ごと
     */
    function mergeNodeObjectField(name, b, o, t, setKeys) {
        return mergeObjectByKey(b, o, t, function (k, bk, ok, tk) {
            var deps = name === 'gantt' && k === 'deps';
            var cells = name === 'columnValues' && !!setKeys && Object.prototype.hasOwnProperty.call(setKeys, k);
            var lists = (deps || cells) && [bk, ok, tk].every(function (x) { return x === undefined || x === null || Array.isArray(x); });
            if (!lists) { return merge3Value(bk, ok, tk).v; }
            var v = mergeSetList(bk, ok, tk);
            if (cells) { return v; }   // 空にしたセルは []（画面の Delete と同じ形）
            return v.length ? v : undefined;
        });
    }

    /** base / ours / theirs のどれかで選択肢（multiselect）の列の id（セルの値を集合として混ぜる列） */
    function multiselectColumnIds(lists) {
        var out = Object.create(null);
        for (var i = 0; i < lists.length; i++) {
            var cols = Array.isArray(lists[i]) ? lists[i] : [];
            for (var j = 0; j < cols.length; j++) {
                var c = cols[j];
                if (isPlainObject(c) && c.type === 'multiselect' && typeof c.id === 'string' && c.id) { out[c.id] = true; }
            }
        }
        return out;
    }
    /**
     * object の欄の 3-way をキーごとに（ノードの columnValues / gantt・top-level の gantt — 設定）。両方が変えたときだけキーごと
     * （同じキーを両方が別の値に変えたら ours）。片方だけが変えた・形が object でないときは丸ごと（merge3Value と同じ）。
     * 欄が無い（Gantt は依存関係が空になると node.gantt ごと消す）= 空の object として混ぜる。何も残らなければ undefined。
     * mergeKey(k, b, o, t) = キーごとの混ぜ方（省略 = merge3Value）
     */
    function mergeObjectByKey(b, o, t, mergeKey) {
        var r = merge3Value(b, o, t);
        var objOrNone = function (x) { return x === undefined || x === null || isPlainObject(x); };
        if (!r.conflict || !objOrNone(b) || !objOrNone(o) || !objOrNone(t)) { return r.v; }
        var bo = isPlainObject(b) ? b : {}, oo = isPlainObject(o) ? o : {}, to = isPlainObject(t) ? t : {};
        var out = {};
        var keys = unionKeys([bo, oo, to]);
        for (var i = 0; i < keys.length; i++) {
            var k = keys[i];
            var v = mergeKey ? mergeKey(k, bo[k], oo[k], to[k]) : merge3Value(bo[k], oo[k], to[k]).v;
            if (v !== undefined) { out[k] = clone(v); }
        }
        return (Object.keys(out).length || isPlainObject(o)) ? out : undefined;
    }

    // ── マインドマップの設定・ピン留めのタグ（spec 20261216-0102-mcp-remaining-parity D6 — 画面で開いている .out に AI の plugin が
    //    fractal_outliner で書いても、画面の編集も AI の書き込みも消えない） ──

    /**
     * id を持つ object の並び（マインドマップの groups / relationships）の 3-way。片方だけが変えた・同じに変えた → それ。両方が別に変えた →
     * id ごと（並びは mergeIdList — UI の並びを土台に外が足した・消したもの。同じ id のものは欄ごと merge3Value — 同じ欄を両方が別の値に →
     * ours。片方が消し、もう片方が変えたものは残す — mergeEntries）。無い = 空の並び。id の無い・重なる並びは丸ごとの 3-way
     */
    function mergeIdItems(b, o, t) {
        var r = merge3Value(b, o, t);
        if (!r.conflict) { return r.v; }
        var asMap = function (list) {
            var m = {};
            var ids = [];
            if (list === undefined || list === null) { return { m: m, ids: ids }; }
            if (!Array.isArray(list)) { return null; }
            for (var i = 0; i < list.length; i++) {
                var it = list[i];
                if (!isPlainObject(it) || typeof it.id !== 'string' || !it.id || Object.prototype.hasOwnProperty.call(m, it.id)) { return null; }
                m[it.id] = it;
                ids.push(it.id);
            }
            return { m: m, ids: ids };
        };
        var bm = asMap(b), om = asMap(o), tm = asMap(t);
        if (!bm || !om || !tm) { return r.v; }
        var entries = mergeEntries(bm.m, om.m, tm.m, function (bi, oi, ti) {
            var item = {};
            var keys = unionKeys([bi, oi, ti]);
            for (var i = 0; i < keys.length; i++) {
                var v = merge3Value(bi[keys[i]], oi[keys[i]], ti[keys[i]]).v;
                if (v !== undefined) { item[keys[i]] = clone(v); }
            }
            return item;
        });
        var order = mergeIdList(bm.ids, om.ids, tm.ids);
        var out = [];
        var placed = {};
        for (var j = 0; j < order.length; j++) {
            if (Object.prototype.hasOwnProperty.call(entries, order[j]) && !placed[order[j]]) { out.push(entries[order[j]]); placed[order[j]] = true; }
        }
        // 並びから外れたが残したもの（片方が消し、もう片方が変えた）は後ろへ
        Object.keys(entries).forEach(function (id) { if (!placed[id]) { out.push(entries[id]); } });
        return out;
    }

    /** マインドマップの設定（top-level の mindmap）: レイアウト・線の欄はキーごと、groups / relationships は id ごと（mergeIdItems） */
    function mergeMindmapSettings(b, o, t) {
        return mergeObjectByKey(b, o, t, function (k, bk, ok, tk) {
            return (k === 'groups' || k === 'relationships') ? mergeIdItems(bk, ok, tk) : merge3Value(bk, ok, tk).v;
        });
    }

    /** ノードのマインドマップの欄（node.mindmap — fill / stroke / shape / x / y）。無い = 全部 null（画面の normalizeNodeMindmap が消す形） */
    var NODE_MINDMAP_KEYS = ['fill', 'stroke', 'shape', 'x', 'y'];
    function mergeNodeMindmap(b, o, t) {
        var r = merge3Value(b, o, t);
        if (!r.conflict) { return r.v; }
        var objOrNone = function (x) { return x === undefined || x === null || isPlainObject(x); };
        if (!objOrNone(b) || !objOrNone(o) || !objOrNone(t)) { return r.v; }
        var full = function (x) {
            var m = isPlainObject(x) ? clone(x) : {};
            for (var i = 0; i < NODE_MINDMAP_KEYS.length; i++) { if (m[NODE_MINDMAP_KEYS[i]] === undefined) { m[NODE_MINDMAP_KEYS[i]] = null; } }
            return m;
        };
        var merged = mergeObjectByKey(full(b), full(o), full(t));
        if (!isPlainObject(merged)) { return merged; }
        var empty = Object.keys(merged).every(function (k) { return merged[k] === null || merged[k] === undefined; });
        return empty ? undefined : merged;
    }

    /** ピン留めのタグ（pinnedTags）: 両方が変えたら集合として（mergeSetList — 足したタグは両方残す・外したタグは外す）。空になれば欄ごと無し */
    function mergePinnedTags(b, o, t) {
        var r = merge3Value(b, o, t);
        if (!r.conflict) { return r.v; }
        var lists = [b, o, t].every(function (x) { return x === undefined || x === null || Array.isArray(x); });
        if (!lists) { return r.v; }
        var v = mergeSetList(b, o, t);
        return v.length ? v : undefined;
    }

    /**
     * .out データ（parse 済み object）の 3-way マージ。
     * @returns {{ data: object, conflicts: string[] }} conflicts = 本文が衝突したノード id
     */
    function mergeOutData(base, ours, theirs) {
        base = isPlainObject(base) ? base : {};
        ours = isPlainObject(ours) ? ours : {};
        theirs = isPlainObject(theirs) ? theirs : {};
        var conflicts = [];
        var conflictCopies = [];
        var out = {};

        // top-level（title / taskMode / viewMode / columns / pageDir ...）
        var keys = unionKeys([base, ours, theirs]);
        for (var i = 0; i < keys.length; i++) {
            var k = keys[i];
            if (k === 'nodes' || k === 'rootIds') { continue; }
            if (k === 'columns') {
                // spec 20261211-1033-db-relations-two-way: 列は id ごと（DB リンクの逆向きの列を外で足した・消した間に、画面で列の幅・名前を
                // 変えても、片方が黙って消えない。両方が同じ列の同じ欄を別の値にしたら ours）
                var cv = mergeColumns(base[k], ours[k], theirs[k]);
                if (cv !== undefined) { out[k] = clone(cv); }
                continue;
            }
            if (k === 'gantt') {
                // ガントチャートの設定（列の割り当て start / end / assignee・目盛り scale・欄を出すか show — spec 20261210-1832）は
                // キーごと: 片方が欄を出した・隠しただけ、もう片方が「使う列」で終了日を替えた、が衝突して片方が黙って消えない
                var gv = mergeObjectByKey(base[k], ours[k], theirs[k]);
                if (gv !== undefined) { out[k] = clone(gv); }
                continue;
            }
            if (k === 'mindmap' || k === 'pinnedTags') {
                // spec 20261216-0102 D6: マインドマップの設定はキーごと（groups / relationships は id ごと）・ピン留めのタグは集合として（画面で
                // レイアウトを変えた・タグを足した間に、AI がグループ・関係線・タグを足しても片方が黙って消えない）
                var sv = k === 'mindmap' ? mergeMindmapSettings(base[k], ours[k], theirs[k]) : mergePinnedTags(base[k], ours[k], theirs[k]);
                if (sv !== undefined) { out[k] = clone(sv); }
                continue;
            }
            if (k === 'searchFocusMode') {
                // spec 20261216-0102 D6: 画面の保存はいつも true / false を書く（無い = false）。無いと false を同じに見る（画面が触らずに false を
                // 書いただけで、AI の true に勝たない）
                out[k] = merge3Value(base[k] === true, ours[k] === true, theirs[k] === true).v;
                continue;
            }
            var r = merge3Value(base[k], ours[k], theirs[k]);
            if (r.v !== undefined) { out[k] = clone(r.v); }
        }

        var bNodes = toNodeMap(base.nodes);
        var oNodes = toNodeMap(ours.nodes);
        var tNodes = toNodeMap(theirs.nodes);
        var setKeys = multiselectColumnIds([base.columns, ours.columns, theirs.columns]);
        var nodes = mergeEntries(bNodes, oNodes, tNodes, function (b, o, t, id) {
            var node = {};
            var fields = unionKeys([b, o, t]);
            var textConflict = false;
            for (var f = 0; f < fields.length; f++) {
                var name = fields[f];
                var v;
                if (name === 'mindmap') {
                    // spec 20261216-0102 D6: ノードのマインドマップの色・形はキーごと（画面で色を付けた間に AI が形を変えても両方残る）
                    v = mergeNodeMindmap(b[name], o[name], t[name]);
                } else if (name === 'children') {
                    v = mergeIdList(b.children, o.children, t.children);
                } else if (name === 'columnValues' || name === 'gantt') {
                    v = mergeNodeObjectField(name, b[name], o[name], t[name], setKeys);
                } else {
                    var mr = merge3Value(b[name], o[name], t[name]);
                    v = mr.v;
                    if (mr.conflict && OUT_TEXT_FIELDS.indexOf(name) !== -1) { textConflict = true; }
                }
                if (v !== undefined) { node[name] = clone(v); }
            }
            if (textConflict) {
                conflicts.push(id);
                conflictCopies.push({ id: id, theirs: t });
            }
            return node;
        });

        // 消された親の下に残ったノード（どちらかが変えた）→ 親も残す
        resurrectAncestors(nodes, [oNodes, tNodes, bNodes], 'parentId');

        var rootIds = mergeIdList(base.rootIds, ours.rootIds, theirs.rootIds);
        normalizeOutTree(nodes, rootIds);

        // 本文の衝突: 外部の内容を直後の兄弟に残す（id は内容で決める = 何度通しても 1 つ）
        for (var c = 0; c < conflictCopies.length; c++) {
            var cc = conflictCopies[c];
            var src = nodes[cc.id];
            if (!src) { continue; }
            var t = cc.theirs || {};
            var copyId = cc.id + '-ext' + shortHash(String(t.text || '') + '\u0000' + String(t.subtext || ''));
            if (nodes[copyId]) { continue; }
            nodes[copyId] = {
                id: copyId,
                parentId: src.parentId === undefined ? null : src.parentId,
                children: [],
                text: t.text || '',
                subtext: t.subtext || '',
                tags: Array.isArray(t.tags) ? t.tags.slice() : [],
            };
            var list = src.parentId && nodes[src.parentId] ? nodes[src.parentId].children : rootIds;
            var at = list.indexOf(cc.id);
            list.splice(at === -1 ? list.length : at + 1, 0, copyId);
        }

        out.rootIds = rootIds;
        out.nodes = nodes;
        // spec 20261211-1109-gantt-parent-frame: 保存の書き直しで入った値（自動の親の日付・子がいなくなって外した印）をユーザーの
        // 編集と同じに扱わない（正典 OutlinerModel.GanttCore.reconcileMerged — 画面・host・S3 の同期がここを通る）
        var gc = ganttCore();
        if (gc && gc.reconcileMerged) { gc.reconcileMerged(out, oNodes, tNodes); }
        return { data: out, conflicts: conflicts };
    }

    /**
     * ガントチャートの計算の正典（src/webview/outliner-model.js の OutlinerModel.GanttCore）。webview ではこのファイルのあとに読む
     * outliner-model.js の global（呼ぶときにはある）、host（esbuild が束ねる）・unit テストでは require。無ければ null（照合しない）
     */
    var ganttCoreCached = null;
    function ganttCore() {
        if (ganttCoreCached) { return ganttCoreCached; }
        /* global OutlinerModel */
        if (typeof OutlinerModel !== 'undefined' && OutlinerModel && OutlinerModel.GanttCore) {
            ganttCoreCached = OutlinerModel.GanttCore;
        } else if (typeof require === 'function') {
            try { ganttCoreCached = require('../webview/outliner-model.js').GanttCore || null; } catch (e) { ganttCoreCached = null; }
        }
        return ganttCoreCached;
    }

    /** 列の並び（id のある object の配列）か。違えば null（id の無い列・同じ id が 2 つ — 丸ごとの 3-way に任せる） */
    function columnMap(list) {
        if (list === undefined || list === null) { return { ids: [], map: {} }; }
        if (!Array.isArray(list)) { return null; }
        var ids = [];
        var map = {};
        for (var i = 0; i < list.length; i++) {
            var c = list[i];
            if (!isPlainObject(c) || typeof c.id !== 'string' || !c.id || Object.prototype.hasOwnProperty.call(map, c.id)) { return null; }
            ids.push(c.id);
            map[c.id] = c;
        }
        return { ids: ids, map: map };
    }

    /**
     * .out の columns（Database Mode の列）の 3-way（spec 20261211-1033-db-relations-two-way）。片方だけが変えた・同じに変えた → それ
     * （今までどおり）。両方が別に変えた → 列の id ごと: 並びは mergeIdList（UI の並びを土台に外が足した・消したもの）、同じ列の欄は
     * merge3Value（同じ欄を両方が別の値に → ours）。片方が消し、もう片方が変えた列は残す（ほかの欄と同じ — 消さない側）
     */
    function mergeColumns(b, o, t) {
        // 同じ列の選択肢（options — 選択肢の列）を両方が変えたら、選択肢も id ごと（画面で選択肢を作った間に AI が別の選択肢を足しても・
        // 名前を変えても、片方が黙って消えない — その選択肢を指すセルの値が宙に浮かない。spec 20261215-2351-mcp-database-gantt D6）
        return mergeListById(b, o, t, function (name, bv, ov, tv) {
            return name === 'options' ? mergeListById(bv, ov, tv, null) : merge3Value(bv, ov, tv).v;
        });
    }

    /**
     * id のある object の並び（.out の列・列の選択肢）の 3-way。片方だけが変えた・同じに変えた → それ。両方が別に変えた → id ごと: 並びは
     * mergeIdList（UI の並びを土台に外が足した・消したもの）、同じ id の欄は mergeField(欄の名前, b, o, t)（省略 = merge3Value — 同じ欄を
     * 両方が別の値に → ours）。片方が消し、もう片方が変えたものは残す（ほかの欄と同じ — 消さない側）。id の無い・重なる並びは丸ごとの 3-way
     */
    function mergeListById(b, o, t, mergeField) {
        var r = merge3Value(b, o, t);
        if (!r.conflict) { return r.v; }
        var bm = columnMap(b), om = columnMap(o), tm = columnMap(t);
        if (!bm || !om || !tm) { return r.v; }
        var entries = mergeEntries(bm.map, om.map, tm.map, function (bc, oc, tc) {
            var col = {};
            var fields = unionKeys([bc, oc, tc]);
            for (var f = 0; f < fields.length; f++) {
                var name = fields[f];
                var v = mergeField ? mergeField(name, bc[name], oc[name], tc[name]) : merge3Value(bc[name], oc[name], tc[name]).v;
                if (v !== undefined) { col[name] = clone(v); }
            }
            return col;
        });
        var order = mergeIdList(bm.ids, om.ids, tm.ids);
        var out = [];
        var placed = {};
        for (var i = 0; i < order.length; i++) {
            if (Object.prototype.hasOwnProperty.call(entries, order[i]) && !placed[order[i]]) { placed[order[i]] = true; out.push(entries[order[i]]); }
        }
        // 並びから外れたが残すもの（片方が消し、もう片方が変えた）は末尾へ
        var rest = unionKeys([entries]);
        for (var j = 0; j < rest.length; j++) {
            if (!placed[rest[j]]) { placed[rest[j]] = true; out.push(entries[rest[j]]); }
        }
        return out;
    }

    // ── outline.relations（DB リンクのつながり — spec 20261211-1033-db-relations-two-way D1 / D8） ──

    function relPairKey(p) { return String(p.a) + '\u0000' + String(p.b); }

    /** 組の missingSince の 3-way: 片方だけが変えた → それ。両方が別に変えた → どちらかが外した（ノードが戻った）なら外す、
     *  両方が付けたなら遅いほう（消すまでの 30 日を短くしない） */
    function mergeMissingSince(b, o, t) {
        var r = merge3Value(b, o, t);
        if (!r.conflict) { return r.v; }
        if (!o || !t) { return undefined; }
        return String(o) > String(t) ? o : t;
    }

    /**
     * 組の並びの 3-way（組 = (a, b) が鍵の集まり）。両方にある組は残し、片方が足した組は足し、片方が外した組は外す。
     * 並びは ours の順に theirs が足したものを後ろへ。同じ組の欄（missingSince ほか）は 1 つずつ混ぜる
     */
    function mergePairs(bp, op, tp) {
        var toMap = function (list) {
            var m = {};
            (Array.isArray(list) ? list : []).forEach(function (p) {
                if (isPlainObject(p) && typeof p.a === 'string' && typeof p.b === 'string') {
                    var k = relPairKey(p);
                    if (!Object.prototype.hasOwnProperty.call(m, k)) { m[k] = p; }
                }
            });
            return m;
        };
        var B = toMap(bp), O = toMap(op), T = toMap(tp);
        var has = function (m, k) { return Object.prototype.hasOwnProperty.call(m, k); };
        var out = [];
        var done = {};
        var mergedPair = function (k) {
            var bb = has(B, k) ? B[k] : {}, oo = O[k], tt = T[k];
            var p = {};
            var fields = unionKeys([bb, oo, tt]);
            for (var f = 0; f < fields.length; f++) {
                var name = fields[f];
                var v = name === 'missingSince' ? mergeMissingSince(bb[name], oo[name], tt[name]) : merge3Value(bb[name], oo[name], tt[name]).v;
                if (v !== undefined) { p[name] = clone(v); }
            }
            p.a = oo.a; p.b = oo.b;
            return p;
        };
        (Array.isArray(op) ? op : []).forEach(function (p) {
            if (!isPlainObject(p) || typeof p.a !== 'string' || typeof p.b !== 'string') { return; }
            var k = relPairKey(p);
            if (done[k]) { return; }
            done[k] = true;
            if (has(T, k)) { out.push(mergedPair(k)); return; }
            if (!has(B, k)) { out.push(clone(O[k])); }   // ours が足した（theirs が外したものは外す）
        });
        (Array.isArray(tp) ? tp : []).forEach(function (p) {
            if (!isPlainObject(p) || typeof p.a !== 'string' || typeof p.b !== 'string') { return; }
            var k = relPairKey(p);
            if (done[k]) { return; }
            done[k] = true;
            if (!has(B, k)) { out.push(clone(T[k])); }   // theirs が足した（ours が外したものは外す）
        });
        return out;
    }

    /** 1 つのつながりの 3-way（両側の定義は欄ごと・組は mergePairs）。base に無い（両方で作った）ときは base を空として混ぜる */
    function mergeRelationEntry(b, o, t) {
        b = isPlainObject(b) ? b : {};
        var rel = {};
        var fields = unionKeys([b, o, t]);
        for (var f = 0; f < fields.length; f++) {
            var name = fields[f];
            var v = name === 'pairs' ? mergePairs(b.pairs, o.pairs, t.pairs) : merge3Value(b[name], o[name], t[name]).v;
            if (v !== undefined) { rel[name] = clone(v); }
        }
        if (!Array.isArray(rel.pairs)) { rel.pairs = []; }
        return rel;
    }

    /**
     * outline.relations の 3-way（S3 の同期・外からの変更・画面からの書き込みが同時になったとき）。つながりは id ごと、組は (a, b) の
     * 集まりとして混ぜる（2 つの画面で同時につないでも両方の組が残る — DBR-AC-3）。
     * 片方がつながりを消し（列を消した — 確かめたうえでの操作 — D4）、もう片方がその組を変えた → 消す（消したつながりの組だけを残すと、
     * 列の無いつながりが残り、開いたときに列を足し直してしまう）。base に無いつながり（両方で作った）は組を合わせる。
     * @returns {object} 合成した中身
     */
    function mergeRelationsData(base, ours, theirs) {
        base = isPlainObject(base) ? base : {};
        ours = isPlainObject(ours) ? ours : {};
        theirs = isPlainObject(theirs) ? theirs : {};
        var out = {};
        var keys = unionKeys([base, ours, theirs]);
        for (var i = 0; i < keys.length; i++) {
            var k = keys[i];
            if (k === 'relations') { continue; }
            var r = merge3Value(base[k], ours[k], theirs[k]);
            if (r.v !== undefined) { out[k] = clone(r.v); }
        }
        var bR = isPlainObject(base.relations) ? base.relations : {};
        var oR = isPlainObject(ours.relations) ? ours.relations : {};
        var tR = isPlainObject(theirs.relations) ? theirs.relations : {};
        var relations = {};
        var ids = unionKeys([oR, tR, bR]);
        for (var j = 0; j < ids.length; j++) {
            var id = ids[j];
            var inB = Object.prototype.hasOwnProperty.call(bR, id);
            var inO = Object.prototype.hasOwnProperty.call(oR, id) && isPlainObject(oR[id]);
            var inT = Object.prototype.hasOwnProperty.call(tR, id) && isPlainObject(tR[id]);
            if (inO && inT) {
                relations[id] = mergeRelationEntry(inB ? bR[id] : null, oR[id], tR[id]);
            } else if (inO && !inB) {
                relations[id] = clone(oR[id]);   // ours が作った
            } else if (inT && !inB) {
                relations[id] = clone(tR[id]);   // theirs が作った
            }
            // base にあり片方が消した → 消す（D4）
        }
        out.relations = relations;
        if (out.version === undefined) { out.version = 1; }
        return out;
    }

    function toNodeMap(nodes) {
        if (Array.isArray(nodes)) {
            var m = {};
            for (var i = 0; i < nodes.length; i++) {
                if (nodes[i] && nodes[i].id) { m[nodes[i].id] = nodes[i]; }
            }
            return m;
        }
        return isPlainObject(nodes) ? nodes : {};
    }

    /** 残ったノードの親が消えていたら、どこかの版から親を戻す（子を宙に浮かせない） */
    function resurrectAncestors(map, sources, parentKey) {
        var ids = Object.keys(map);
        for (var i = 0; i < ids.length; i++) {
            var cur = map[ids[i]];
            var guard = 0;
            while (cur && cur[parentKey] && !map[cur[parentKey]] && guard++ < 1000) {
                var pid = cur[parentKey];
                var found = null;
                for (var s = 0; s < sources.length; s++) {
                    if (sources[s][pid]) { found = sources[s][pid]; break; }
                }
                if (!found) { break; }
                map[pid] = clone(found);
                cur = map[pid];
            }
        }
    }

    /**
     * .out の木を整える: 各ノードはちょうど 1 つの並び（rootIds か親の children）にだけ入る。
     * parentId（3-way 済み）を正とし、並びにいないものは末尾に足し、いないはずの所からは外す。
     */
    function normalizeOutTree(nodes, rootIds) {
        var id;
        // 親が無い・循環 → root へ
        for (id in nodes) {
            if (!Object.prototype.hasOwnProperty.call(nodes, id)) { continue; }
            var n = nodes[id];
            if (n.parentId && !nodes[n.parentId]) { n.parentId = null; }
        }
        for (id in nodes) {
            if (!Object.prototype.hasOwnProperty.call(nodes, id)) { continue; }
            var seen = {};
            var cur = nodes[id];
            while (cur && cur.parentId) {
                if (seen[cur.id]) { nodes[id].parentId = null; break; }
                seen[cur.id] = true;
                cur = nodes[cur.parentId];
            }
        }
        var placed = {};
        var filterList = function (list, ownerId) {
            var res = [];
            for (var i = 0; i < list.length; i++) {
                var cid = list[i];
                var node = nodes[cid];
                if (!node || placed[cid]) { continue; }
                var pid = node.parentId || null;
                if (pid !== ownerId) { continue; }
                placed[cid] = true;
                res.push(cid);
            }
            return res;
        };
        var newRoot = filterList(rootIds, null);
        rootIds.length = 0;
        Array.prototype.push.apply(rootIds, newRoot);
        for (id in nodes) {
            if (!Object.prototype.hasOwnProperty.call(nodes, id)) { continue; }
            nodes[id].children = filterList(Array.isArray(nodes[id].children) ? nodes[id].children : [], id);
        }
        for (id in nodes) {
            if (!Object.prototype.hasOwnProperty.call(nodes, id) || placed[id]) { continue; }
            var p = nodes[id].parentId;
            if (p && nodes[p]) { nodes[p].children.push(id); } else { nodes[id].parentId = null; rootIds.push(id); }
            placed[id] = true;
        }
    }

    /** JSON 文字列どうしの .out マージ。theirs が読めなければ null（呼び出し側は従来どおり） */
    function mergeOutJson(baseStr, oursStr, theirsStr) {
        var t = safeParse(theirsStr);
        var o = safeParse(oursStr);
        if (!t || !o) { return null; }
        var b = safeParse(baseStr) || {};
        var r = mergeOutData(b, o, t);
        return { json: JSON.stringify(r.data, null, 2), data: r.data, conflicts: r.conflicts };
    }

    function safeParse(s) {
        if (typeof s !== 'string') { return null; }
        try {
            var v = JSON.parse(s);
            return isPlainObject(v) ? v : null;
        } catch (e) {
            return null;
        }
    }

    /** 2 つの .out データが中身として同じか（表記差・既定値の省略は同じとみなす） */
    function sameOutData(a, b) {
        return deepEqual(a, b);
    }

    // ── outline.note ──

    /**
     * outline.note 構造の 3-way マージ。UI が触っていない項目（外部が足した md 等）は落とさない。
     * @returns {object} 合成した構造
     */
    function mergeNoteStructure(base, ours, theirs) {
        base = isPlainObject(base) ? base : {};
        ours = isPlainObject(ours) ? ours : {};
        theirs = isPlainObject(theirs) ? theirs : {};
        var out = {};
        var keys = unionKeys([base, ours, theirs]);
        for (var i = 0; i < keys.length; i++) {
            var k = keys[i];
            if (k === 'items' || k === 'rootIds') { continue; }
            var r = merge3Value(base[k], ours[k], theirs[k]);
            if (r.v !== undefined) { out[k] = clone(r.v); }
        }
        var bItems = isPlainObject(base.items) ? base.items : {};
        var oItems = isPlainObject(ours.items) ? ours.items : {};
        var tItems = isPlainObject(theirs.items) ? theirs.items : {};
        var items = mergeEntries(bItems, oItems, tItems, function (b, o, t) {
            var item = {};
            var fields = unionKeys([b, o, t]);
            for (var f = 0; f < fields.length; f++) {
                var name = fields[f];
                var v = name === 'childIds'
                    ? mergeIdList(b.childIds, o.childIds, t.childIds)
                    : merge3Value(b[name], o[name], t[name]).v;
                if (v !== undefined) { item[name] = clone(v); }
            }
            return item;
        });
        var rootIds = mergeIdList(base.rootIds, ours.rootIds, theirs.rootIds);

        // 各項目の親（どの並びに入るか）を 3-way で決める
        var parentOf = function (s) {
            var m = {};
            var sItems = isPlainObject(s.items) ? s.items : {};
            (Array.isArray(s.rootIds) ? s.rootIds : []).forEach(function (id) { if (!(id in m)) { m[id] = null; } });
            Object.keys(sItems).forEach(function (fid) {
                var it = sItems[fid];
                if (it && it.type === 'folder' && Array.isArray(it.childIds)) {
                    it.childIds.forEach(function (cid) { if (!(cid in m)) { m[cid] = fid; } });
                }
            });
            return m;
        };
        var pB = parentOf(base);
        var pO = parentOf(ours);
        var pT = parentOf(theirs);
        var wantParent = {};
        Object.keys(items).forEach(function (id) {
            var b = id in pB ? pB[id] : undefined;
            var o = id in pO ? pO[id] : undefined;
            var t = id in pT ? pT[id] : undefined;
            var p;
            if (o === undefined) { p = t; } else if (t === undefined) { p = o; } else { p = (o === b) ? t : o; }
            if (p === undefined) { p = null; }
            if (p !== null && !(items[p] && items[p].type === 'folder')) { p = null; }
            wantParent[id] = p;
        });
        // 循環（フォルダが自分の子孫に入る）→ root へ
        Object.keys(wantParent).forEach(function (id) {
            var seen = {};
            var cur = id;
            while (cur !== null && cur !== undefined) {
                if (seen[cur]) { wantParent[id] = null; break; }
                seen[cur] = true;
                cur = wantParent[cur];
            }
        });
        var placed = {};
        var filterList = function (list, owner) {
            var res = [];
            for (var j = 0; j < list.length; j++) {
                var cid = list[j];
                if (!items[cid] || placed[cid] || wantParent[cid] !== owner) { continue; }
                placed[cid] = true;
                res.push(cid);
            }
            return res;
        };
        rootIds = filterList(rootIds, null);
        Object.keys(items).forEach(function (id) {
            if (items[id].type === 'folder') {
                items[id].childIds = filterList(Array.isArray(items[id].childIds) ? items[id].childIds : [], id);
            }
        });
        Object.keys(items).forEach(function (id) {
            if (placed[id]) { return; }
            var p = wantParent[id];
            if (p !== null && items[p] && items[p].type === 'folder') { items[p].childIds.push(id); } else { rootIds.push(id); }
            placed[id] = true;
        });
        out.rootIds = rootIds;
        out.items = items;
        return out;
    }

    // ── md（行単位の diff3） ──

    var LCS_CELL_LIMIT = 4000000;

    /** a の各行が b のどの行に対応するか（LCS）。対応なしは -1 */
    function lcsMatch(a, b) {
        var m = new Array(a.length);
        for (var x = 0; x < a.length; x++) { m[x] = -1; }
        var pre = 0;
        while (pre < a.length && pre < b.length && a[pre] === b[pre]) { m[pre] = pre; pre++; }
        var suf = 0;
        while (suf < a.length - pre && suf < b.length - pre && a[a.length - 1 - suf] === b[b.length - 1 - suf]) {
            m[a.length - 1 - suf] = b.length - 1 - suf;
            suf++;
        }
        var a0 = pre, n = a.length - suf - pre;
        var b0 = pre, mm = b.length - suf - pre;
        if (n <= 0 || mm <= 0 || n * mm > LCS_CELL_LIMIT) { return m; }
        var w = mm + 1;
        var L = new Uint32Array((n + 1) * w);
        for (var i = n - 1; i >= 0; i--) {
            for (var j = mm - 1; j >= 0; j--) {
                L[i * w + j] = (a[a0 + i] === b[b0 + j])
                    ? L[(i + 1) * w + j + 1] + 1
                    : Math.max(L[(i + 1) * w + j], L[i * w + j + 1]);
            }
        }
        var ii = 0, jj = 0;
        while (ii < n && jj < mm) {
            if (a[a0 + ii] === b[b0 + jj]) { m[a0 + ii] = b0 + jj; ii++; jj++; }
            else if (L[(ii + 1) * w + jj] >= L[ii * w + jj + 1]) { ii++; }
            else { jj++; }
        }
        return m;
    }

    function sameLines(x, y) {
        if (x.length !== y.length) { return false; }
        for (var i = 0; i < x.length; i++) { if (x[i] !== y[i]) { return false; } }
        return true;
    }

    /**
     * 行単位の 3-way マージ（diff3）。改行は LF に揃えてから比べる。
     * 衝突した塊は UI（ours）の行のあとに外部（theirs）の行を並べる（両方残す）。
     * @returns {{ text: string, conflicts: number }}
     */
    function mergeText(base, ours, theirs) {
        var norm = function (s) { return String(s == null ? '' : s).replace(/\r\n/g, '\n'); };
        var bs = norm(base), os = norm(ours), ts = norm(theirs);
        if (os === bs || os === ts) { return { text: ts, conflicts: 0 }; }
        if (ts === bs) { return { text: os, conflicts: 0 }; }
        var o = bs.split('\n'), a = os.split('\n'), b = ts.split('\n');
        var mA = lcsMatch(o, a), mB = lcsMatch(o, b);
        var out = [];
        var conflicts = 0;
        var io = 0, ia = 0, ib = 0;
        for (;;) {
            while (io < o.length && mA[io] === ia && mB[io] === ib) {
                out.push(o[io]); io++; ia++; ib++;
            }
            var jx = io;
            while (jx < o.length && !(mA[jx] !== -1 && mB[jx] !== -1)) { jx++; }
            var ea = jx < o.length ? mA[jx] : a.length;
            var eb = jx < o.length ? mB[jx] : b.length;
            var oc = o.slice(io, jx), ac = a.slice(ia, ea), bc = b.slice(ib, eb);
            if (oc.length || ac.length || bc.length) {
                if (sameLines(ac, oc)) { Array.prototype.push.apply(out, bc); }
                else if (sameLines(bc, oc)) { Array.prototype.push.apply(out, ac); }
                else if (sameLines(ac, bc)) { Array.prototype.push.apply(out, ac); }
                else {
                    conflicts++;
                    Array.prototype.push.apply(out, ac);
                    Array.prototype.push.apply(out, bc);
                }
            }
            if (jx >= o.length) { break; }
            io = jx; ia = ea; ib = eb;
        }
        return { text: out.join('\n'), conflicts: conflicts };
    }

    return {
        mergeOutData: mergeOutData,
        mergeOutJson: mergeOutJson,
        sameOutData: sameOutData,
        mergeNoteStructure: mergeNoteStructure,
        mergeRelationsData: mergeRelationsData,
        mergeColumns: mergeColumns,
        mergeText: mergeText,
        mergeIdList: mergeIdList,
        deepEqual: deepEqual,
    };
});
