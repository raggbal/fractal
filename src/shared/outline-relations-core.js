/**
 * outline-relations-core — DB リンク（双方向のつながり）の正典（spec 20261211-1033-db-relations-two-way / ADR-0018）。
 *
 * 純粋な関数だけ（fs を使わない）。host（outline-relations.ts）・webview（outliner.js — window.OutlineRelationsCore）・MCP（bundle）が
 * 同じ関数でつながりを読み、セルの値を引く（L-20261027-mcp-mirror-drift）。3-way で混ぜるのは external-merge.js の mergeRelationsData。
 *
 * outline.relations（note の直下 — D1）:
 *   { version: 1, relations: { <relId>: { a: { outId, columnId }, b: { outId, columnId }, pairs: [{ a: nodeId, b: nodeId, missingSince? }] } } }
 *   - a / b = つながりの両側（.out の id と、その .out の DB リンク列の id）。自分自身とつなぐと a.outId === b.outId（列は 2 本 — D3）
 *   - pairs = つながったノードの組（a 側の .out のノード id・b 側の .out のノード id）。同じ組は 1 つ（(a, b) が鍵）。並びはつないだ順
 *     （セルの chip の順）
 *   - missingSince = どちらかのノードが見つからなくなった時（ISO 8601）。30 日たっても戻らなければ消す・戻れば外す（D5）
 * .out の列: { id, type: 'dblink', name, width, relation: relId, side: 'a' | 'b', hidden? }（セルの値は持たない — D1）。
 * rc.14〜17 の一方向の列 { id, type: 'dblink', name, width, target } + セルの id（node.columnValues）は「古い形」（D7 で移す）。
 * 知らないキー（次の版が足したもの）は捨てない（L-20261203-old-version-drops-unknown-kind）。
 *
 * 単一真実の共有方式（external-merge.js / inapp-link-utils.js と同じ UMD）:
 *  - host ts: require('./outline-relations-core')
 *  - webview: notesWebviewContent.ts / outlinerWebviewContent.ts（本番 inline）+ test/build-standalone-notes.js /
 *    build-standalone-outliner.js（ハーネス）で outliner-model.js の前に読み込む（window.OutlineRelationsCore）
 */
(function (root, factory) {
    var api = factory();
    if (typeof module !== 'undefined' && module.exports) {
        module.exports = api;
    }
    if (root) {
        root.OutlineRelationsCore = api;
    }
})(typeof window !== 'undefined' ? window : null, function () {
    'use strict';

    var VERSION = 1;
    /** 見つからない組を消すまでの長さ（D5: 30 日） */
    var MISSING_PRUNE_MS = 30 * 24 * 60 * 60 * 1000;
    /** id の長さの上限（.out の id・列の id・ノードの id・つながりの id） */
    var MAX_ID_LEN = 256;
    /** 1 つのつながりの組の数の上限（webview の不具合・外から来た中身で host を止めない） */
    var MAX_PAIRS = 500000;

    function isPlainObject(v) {
        return v !== null && typeof v === 'object' && !Array.isArray(v);
    }

    function clone(v) {
        return v === undefined ? undefined : JSON.parse(JSON.stringify(v));
    }

    function hasOwn(o, k) {
        return Object.prototype.hasOwnProperty.call(o, k);
    }

    /** つながり・列・.out・ノードの id として使える文字か（空でない・長すぎない・パスの区切りや NUL を含まない・'.' '..' でない） */
    function isSafeId(s) {
        return typeof s === 'string' && s.length > 0 && s.length <= MAX_ID_LEN && !/[\/\\\u0000]/.test(s) && s !== '.' && s !== '..';
    }

    function isSide(s) { return s === 'a' || s === 'b'; }
    function otherSide(s) { return s === 'a' ? 'b' : 'a'; }

    /** 組の鍵（a 側のノード id と b 側のノード id） */
    function pairKey(a, b) { return String(a) + '\u0000' + String(b); }

    function emptyData() { return { version: VERSION, relations: {} }; }

    function isValidIsoTime(s) {
        return typeof s === 'string' && s.length > 0 && s.length <= 64 && !isNaN(Date.parse(s));
    }

    // ── 読む（形を確かめて整える） ──

    /** つながりの片側 { outId, columnId, ...知らないキー }。形が違えば null */
    function normalizeSide(raw) {
        if (!isPlainObject(raw) || !isSafeId(raw.outId) || !isSafeId(raw.columnId)) { return null; }
        var out = {};
        for (var k in raw) { if (hasOwn(raw, k)) { out[k] = clone(raw[k]); } }
        return out;
    }

    /** 組 { a, b, missingSince?, ...知らないキー }。a・b が id でなければ null。missingSince が時刻でなければ外す */
    function normalizePair(raw) {
        if (!isPlainObject(raw) || !isSafeId(raw.a) || !isSafeId(raw.b)) { return null; }
        var out = {};
        for (var k in raw) {
            if (!hasOwn(raw, k)) { continue; }
            if (k === 'missingSince' && !isValidIsoTime(raw[k])) { continue; }
            out[k] = clone(raw[k]);
        }
        return out;
    }

    /** 1 つのつながり。両側の形が違う・組の形が違う → null（中身ごと「読めない」— 黙って組を落として書き戻さない）。同じ組は 1 つに */
    function normalizeRelation(raw) {
        if (!isPlainObject(raw)) { return null; }
        var a = normalizeSide(raw.a);
        var b = normalizeSide(raw.b);
        if (!a || !b) { return null; }
        var pairs = [];
        if (raw.pairs !== undefined) {
            if (!Array.isArray(raw.pairs) || raw.pairs.length > MAX_PAIRS) { return null; }
            var seen = Object.create(null);
            for (var i = 0; i < raw.pairs.length; i++) {
                var p = normalizePair(raw.pairs[i]);
                if (!p) { return null; }
                var key = pairKey(p.a, p.b);
                if (seen[key]) { continue; }
                seen[key] = true;
                pairs.push(p);
            }
        }
        var out = {};
        for (var k in raw) {
            if (!hasOwn(raw, k) || k === 'a' || k === 'b' || k === 'pairs') { continue; }
            out[k] = clone(raw[k]);
        }
        out.a = a;
        out.b = b;
        out.pairs = pairs;
        return out;
    }

    /**
     * outline.relations の中身（JSON.parse 済み）を確かめて整える。
     * { ok: true, data } / { ok: false, error: 'not-an-object' | 'unknown-version' | 'invalid-relations' | 'invalid-relation' }
     * （この版より新しい version・形の違うもの = 読めない。書き戻さない — 中間のファイルが壊れたときと同じ扱い）
     */
    function normalizeData(raw) {
        if (!isPlainObject(raw)) { return { ok: false, error: 'not-an-object' }; }
        if (raw.version !== undefined && raw.version !== VERSION) { return { ok: false, error: 'unknown-version' }; }
        if (raw.relations !== undefined && !isPlainObject(raw.relations)) { return { ok: false, error: 'invalid-relations' }; }
        var data = {};
        for (var k in raw) {
            if (!hasOwn(raw, k) || k === 'version' || k === 'relations') { continue; }
            data[k] = clone(raw[k]);
        }
        data.version = VERSION;
        data.relations = {};
        var rels = raw.relations || {};
        for (var id in rels) {
            if (!hasOwn(rels, id)) { continue; }
            if (!isSafeId(id)) { return { ok: false, error: 'invalid-relation' }; }
            var r = normalizeRelation(rels[id]);
            if (!r) { return { ok: false, error: 'invalid-relation' }; }
            data.relations[id] = r;
        }
        return { ok: true, data: data };
    }

    // ── 引く ──

    /** outId の .out が片側（どちらでも）になっているつながりの id（中身の順） */
    function relationsTouching(data, outId) {
        var out = [];
        if (!data || !isPlainObject(data.relations)) { return out; }
        for (var id in data.relations) {
            if (!hasOwn(data.relations, id)) { continue; }
            var r = data.relations[id];
            if (r && r.a && r.b && (r.a.outId === outId || r.b.outId === outId)) { out.push(id); }
        }
        return out;
    }

    /** 古い形（rc.14〜17 の一方向の列 — target とセルの id）の DB リンク列か */
    function isLegacyColumn(col) {
        return isPlainObject(col) && col.type === 'dblink' && typeof col.target === 'string' && !!col.target && !col.relation;
    }

    /**
     * 列の状態: 'none'（DB リンク列でない）/ 'legacy'（古い形 — 移す前）/ 'pending'（つながりをまだ読んでいない — data が null）/
     * 'connected'（つながりの side 側の列 — outId の .out の列 id がつながりの片側と同じ）/ 'disconnected'（つながりの切れた列 —
     * つながりが無い・別の .out の列を指している — D6 の写し・消したつながり）
     */
    function columnState(col, outId, data) {
        if (!isPlainObject(col) || col.type !== 'dblink') { return 'none'; }
        if (isLegacyColumn(col)) { return 'legacy'; }
        if (!data) { return 'pending'; }
        var rel = (typeof col.relation === 'string' && isPlainObject(data.relations) && hasOwn(data.relations, col.relation)) ? data.relations[col.relation] : null;
        if (!rel || !isSide(col.side)) { return 'disconnected'; }
        var s = rel[col.side];
        if (!s || s.outId !== outId || s.columnId !== col.id) { return 'disconnected'; }
        return 'connected';
    }

    /**
     * side 側の列のセルの値: { [side 側のノード id]: [相手側のノード id, …] }（組の順・重複なし）。
     * pairs は { a, b } の object でも [a, b] の配列（webview へ送る形）でもよい
     */
    function valuesForSide(rel, side) {
        var out = Object.create(null);
        if (!rel || !Array.isArray(rel.pairs) || !isSide(side)) { return out; }
        var o = otherSide(side);
        var seen = Object.create(null);
        for (var i = 0; i < rel.pairs.length; i++) {
            var p = rel.pairs[i];
            var mine = Array.isArray(p) ? (side === 'a' ? p[0] : p[1]) : (p ? p[side] : undefined);
            var theirs = Array.isArray(p) ? (o === 'a' ? p[0] : p[1]) : (p ? p[o] : undefined);
            if (typeof mine !== 'string' || typeof theirs !== 'string') { continue; }
            var key = pairKey(mine, theirs);
            if (seen[key]) { continue; }
            seen[key] = true;
            (out[mine] || (out[mine] = [])).push(theirs);
        }
        return out;
    }

    /** side 側のノード nodeId と相手側のノード otherId の組を { a, b } に（列の向きから組の向きへ） */
    function pairFromCell(side, nodeId, otherId) {
        return side === 'a' ? { a: nodeId, b: otherId } : { a: otherId, b: nodeId };
    }

    // ── 画面と MCP の操作（spec 20261215-2351-mcp-database-gantt D1 — webview の outliner.js と MCP の fractal_database が同じ関数） ──

    /** 新しいつながり・列の id（「列を追加」の DB リンク・MCP の link-column）: 前置き + 乱数 8 文字 + 時刻の下 4 桁 */
    function newId(prefix) {
        return String(prefix || '') + Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);
    }

    /**
     * つながりを作ったあと、頼んだ .out（A）に足す列（D3）: A の列（side 'a'）と、自分自身とつないだら逆向きの列（side 'b' — 同じ名前）。
     * 相手の .out（B）の逆向きの列は host（outline-relations-host の createRelationReply）が足す。
     * o = { relId, columnId, reverseColumnId, name, self, width }
     */
    function columnsForNewRelation(o) {
        var cols = [{ id: o.columnId, type: 'dblink', name: o.name, width: o.width, relation: o.relId, side: 'a' }];
        if (o.self) { cols.push({ id: o.reverseColumnId, type: 'dblink', name: o.name, width: o.width, relation: o.relId, side: 'b' }); }
        return cols;
    }

    /**
     * セルの相手を ids にする付け外し（その順に — 画面の貼り付け・Delete・MCP の set-cell / clear-cell）。relId / side = 列のつながりと向き、
     * nodeId = 行のノード、all = 今のセルの相手（組の順）、hidden = 画面に出ていない組の相手（{ id: true } — 外さない・足さない。貼り付けは
     * 見えないものを黙って外さない。Delete・切り取りは渡さない = 全部外す）。足す・外す組を返す（並びだけが違うときは、残す組を外して ids の
     * 順に足し直す — セルの chip の順 = 組の順）。外す組は後ろの chip から積む（undo は invertOps が列を逆にたどる = 外した順の逆に足し直す —
     * 元の chip の並びに戻る）。変わらなければ []
     */
    function cellEditOps(relId, side, nodeId, all, ids, hidden) {
        hidden = hidden || Object.create(null);
        var cur = (all || []).filter(function (id) { return !hidden[id]; });
        var want = [];
        var wantSet = Object.create(null);
        var i;
        for (i = 0; i < (ids || []).length; i++) {
            if (typeof ids[i] === 'string' && ids[i] && !wantSet[ids[i]] && !hidden[ids[i]]) { wantSet[ids[i]] = true; want.push(ids[i]); }
        }
        var kept = cur.filter(function (id) { return wantSet[id]; });
        var keptSet = Object.create(null);
        kept.forEach(function (id) { keptSet[id] = true; });
        // 残す組の並びが ids の並びのとおりか（足す組は後ろに付くので、ids の先頭から残す組が同じ順で並んでいればよい）
        var inOrder = true;
        var wantKept = want.filter(function (id) { return keptSet[id]; });
        for (i = 0; i < wantKept.length; i++) { if (wantKept[i] !== kept[i]) { inOrder = false; break; } }
        if (inOrder) {
            var firstNew = -1;
            for (i = 0; i < want.length; i++) { if (!keptSet[want[i]]) { firstNew = i; break; } }
            if (firstNew >= 0) { for (i = firstNew; i < want.length; i++) { if (keptSet[want[i]]) { inOrder = false; break; } } }
        }
        var ops = [];
        var pr;
        for (i = cur.length - 1; i >= 0; i--) {
            if (wantSet[cur[i]] && inOrder) { continue; }
            pr = pairFromCell(side, nodeId, cur[i]);
            ops.push({ op: 'remove', rel: relId, a: pr.a, b: pr.b });
        }
        for (i = 0; i < want.length; i++) {
            if (inOrder && keptSet[want[i]]) { continue; }
            pr = pairFromCell(side, nodeId, want[i]);
            ops.push({ op: 'add', rel: relId, a: pr.a, b: pr.b });
        }
        return ops;
    }

    // ── 書く（data を書き換える — 呼ぶ側は写しを渡す） ──

    /**
     * 組の付け外し: ops = [{ op: 'add' | 'remove', rel, a, b }]。opts.allowOut = この .out が片側のつながりだけ書ける
     * （webview から来た頼みで、ほかの .out どうしのつながりを書かない）。
     * つなぎ直した組（もう一度 add — ノードはある）は missingSince を外す。
     * { changed: 変えた数, rejected: [{ op, reason }] }
     */
    function applyOps(data, ops, opts) {
        var res = { changed: 0, rejected: [] };
        if (!data || !isPlainObject(data.relations) || !Array.isArray(ops)) { return res; }
        var allowOut = opts && typeof opts.allowOut === 'string' ? opts.allowOut : null;
        // つながりごとに 1 回だけ組の表を作り、最後に並べ直す（組が多い・ops が多いときに 1 つずつ splice しない）。
        //   live[key] = 組（外したものは null）/ pos[key] = 並びの中のその組の場所（外して足し直したものは末尾へ）
        var work = Object.create(null);
        function workOf(relId, rel) {
            var w = work[relId];
            if (!w) {
                w = work[relId] = { rel: rel, order: [], live: Object.create(null), pos: Object.create(null), size: 0 };
                for (var i = 0; i < rel.pairs.length; i++) {
                    var k = pairKey(rel.pairs[i].a, rel.pairs[i].b);
                    if (w.live[k]) { continue; }
                    w.pos[k] = w.order.length;
                    w.order.push(k);
                    w.live[k] = rel.pairs[i];
                    w.size++;
                }
            }
            return w;
        }
        for (var i = 0; i < ops.length; i++) {
            var op = ops[i];
            if (!isPlainObject(op) || (op.op !== 'add' && op.op !== 'remove') || typeof op.rel !== 'string') { res.rejected.push({ op: op, reason: 'invalid' }); continue; }
            var rel = hasOwn(data.relations, op.rel) ? data.relations[op.rel] : null;
            if (!rel) { res.rejected.push({ op: op, reason: 'no-relation' }); continue; }
            if (allowOut !== null && rel.a.outId !== allowOut && rel.b.outId !== allowOut) { res.rejected.push({ op: op, reason: 'not-a-side' }); continue; }
            if (!isSafeId(op.a) || !isSafeId(op.b)) { res.rejected.push({ op: op, reason: 'invalid' }); continue; }
            if (!Array.isArray(rel.pairs)) { rel.pairs = []; }
            var w = workOf(op.rel, rel);
            var key = pairKey(op.a, op.b);
            var cur = w.live[key];
            if (op.op === 'add') {
                if (cur) {
                    if (cur.missingSince !== undefined) { delete cur.missingSince; res.changed++; }
                    continue;
                }
                if (w.size >= MAX_PAIRS) { res.rejected.push({ op: op, reason: 'too-many' }); continue; }
                w.pos[key] = w.order.length;
                w.order.push(key);
                w.live[key] = { a: op.a, b: op.b };
                w.size++;
                res.changed++;
            } else {
                if (!cur) { continue; }
                w.live[key] = null;
                w.size--;
                res.changed++;
            }
        }
        for (var relId in work) {
            var ww = work[relId];
            var next = [];
            for (var j = 0; j < ww.order.length; j++) {
                var kk = ww.order[j];
                if (ww.pos[kk] === j && ww.live[kk]) { next.push(ww.live[kk]); }
            }
            ww.rel.pairs = next;
        }
        return res;
    }

    /**
     * ops を戻す ops — undo で使う。後ろの付け外しから順に add ⇄ remove にする（列を逆にたどる）。1 回の操作の中で同じ組を外して足し直す
     * こともある（貼り付けで並びが変わる・残す組より前に足す — webview の dbRelSetCellIds）ので、元の順のままだと「足す（もうある = 何もしない）
     * → 外す」になって前からあった組まで消える。逆にたどれば、外した組を外したのと逆の順に足し直す（dbRelSetCellIds は外す組を後ろから
     * 積むので、足し直す順 = 元の chip の並び）。複数の操作を戻すときは呼ぶ側が新しい操作から順に
     */
    function invertOps(ops) {
        var out = [];
        var list = Array.isArray(ops) ? ops : [];
        for (var i = list.length - 1; i >= 0; i--) {
            var op = list[i];
            if (!op) { continue; }
            out.push({ op: op.op === 'add' ? 'remove' : 'add', rel: op.rel, a: op.a, b: op.b });
        }
        return out;
    }

    /**
     * 同じファイルへの貼り付け（Cmd+V・Duplicate — 画面の dbRelRemapPasted・MCP の fractal_modify duplicate。spec 20261216-0102 D1）で、貼った
     * ノード（idMap = 元の id → 貼ったノードの id）の組を新しい id へ移す付け外し: 切り取り（移動）= 前の id の組を外して新しい id の組を足す /
     * 写し = 新しい id の組を足す。見るのは outId の .out が片側のつながりの、その側のノード（自分自身とのつながりは両側）。外す組は後ろから
     * （undo = invertOps が逆にたどって元の順に足し直す）、足す組は前から。relations = { relId: { a: { outId }, b: { outId }, pairs: [{ a, b }] } }
     */
    function remapPastedOps(relations, outId, idMap, isCut) {
        if (!isPlainObject(relations) || !idMap) { return []; }
        var changes = [];
        for (var relId in relations) {
            if (!hasOwn(relations, relId)) { continue; }
            var r = relations[relId];
            if (!r || !r.a || !r.b) { continue; }
            var mapA = r.a.outId === outId;
            var mapB = r.b.outId === outId;
            if (!mapA && !mapB) { continue; }
            var pairs = r.pairs || [];
            for (var i = 0; i < pairs.length; i++) {
                var p = pairs[i];
                if (!p) { continue; }
                var na = (mapA && hasOwn(idMap, p.a)) ? idMap[p.a] : p.a;
                var nb = (mapB && hasOwn(idMap, p.b)) ? idMap[p.b] : p.b;
                if (na === p.a && nb === p.b) { continue; }
                changes.push({ rel: relId, a: p.a, b: p.b, na: na, nb: nb });
            }
        }
        var ops = [];
        var j;
        if (isCut) { for (j = changes.length - 1; j >= 0; j--) { ops.push({ op: 'remove', rel: changes[j].rel, a: changes[j].a, b: changes[j].b }); } }
        for (j = 0; j < changes.length; j++) { ops.push({ op: 'add', rel: changes[j].rel, a: changes[j].na, b: changes[j].nb }); }
        return ops;
    }

    /**
     * つながりを作る（組は空 — pairs を渡せば、作ったときだけ足す）。'created' / 'exists'（同じ両側のものが既にある — 何度通しても 1 つ。
     * 組は足さない: D7 で前に移したつながりを、保存されなかった古い形の .out を開き直して移し直しても、その間に外した組を戻さない。2 つの
     * 画面で同時に移したときは先に移した側が同じ組を入れている）/ 'conflict'（同じ id で両側が違う — 作らない）
     */
    function createRelation(data, relId, a, b, pairs) {
        if (!data || !isPlainObject(data.relations) || !isSafeId(relId)) { return 'conflict'; }
        var sa = normalizeSide(a);
        var sb = normalizeSide(b);
        if (!sa || !sb) { return 'conflict'; }
        var cur = hasOwn(data.relations, relId) ? data.relations[relId] : null;
        if (cur) {
            if (cur.a.outId !== sa.outId || cur.a.columnId !== sa.columnId || cur.b.outId !== sb.outId || cur.b.columnId !== sb.columnId) { return 'conflict'; }
            return 'exists';
        }
        data.relations[relId] = { a: sa, b: sb, pairs: [] };
        if (Array.isArray(pairs) && pairs.length) {
            var ops = [];
            for (var i = 0; i < pairs.length; i++) { ops.push({ op: 'add', rel: relId, a: pairs[i].a, b: pairs[i].b }); }
            applyOps(data, ops);
        }
        return 'created';
    }

    /** つながりを消す（組も全部 — D4）。消したら true */
    function deleteRelation(data, relId) {
        if (!data || !isPlainObject(data.relations) || !hasOwn(data.relations, relId)) { return false; }
        delete data.relations[relId];
        return true;
    }

    /**
     * 見つからない組の印（D5）。nodeSetOf(outId) = その .out のノード（has(id) を持つもの）/ null（.out が無い — どのノードも無い）/
     * undefined（読めない・分からない — その組は触らない）。opts.relIds = この中のつながりだけ（省略 = 全部）。
     * - どちらかのノードが無い組: missingSince が無ければ今の時刻を付け、付けてから 30 日（MISSING_PRUNE_MS）たっていれば消す
     * - 両方のノードがある組: missingSince を外す（戻った）
     * { changed, marked, unmarked, pruned }
     */
    function markMissing(data, nodeSetOf, nowMs, opts) {
        var res = { changed: false, marked: 0, unmarked: 0, pruned: 0 };
        if (!data || !isPlainObject(data.relations) || typeof nodeSetOf !== 'function') { return res; }
        var now = typeof nowMs === 'number' ? nowMs : Date.now();
        var only = (opts && Array.isArray(opts.relIds)) ? opts.relIds : null;
        var nowIso = new Date(now).toISOString();
        for (var id in data.relations) {
            if (!hasOwn(data.relations, id) || (only && only.indexOf(id) < 0)) { continue; }
            var rel = data.relations[id];
            var sa = nodeSetOf(rel.a.outId);
            var sb = nodeSetOf(rel.b.outId);
            if (sa === undefined || sb === undefined) { continue; }
            var keep = [];
            for (var i = 0; i < rel.pairs.length; i++) {
                var p = rel.pairs[i];
                var missing = (sa === null || !sa.has(p.a)) || (sb === null || !sb.has(p.b));
                if (missing) {
                    if (p.missingSince === undefined) {
                        p.missingSince = nowIso;
                        res.marked++;
                    } else if (now - Date.parse(p.missingSince) >= MISSING_PRUNE_MS) {
                        res.pruned++;
                        continue;
                    }
                } else if (p.missingSince !== undefined) {
                    delete p.missingSince;
                    res.unmarked++;
                }
                keep.push(p);
            }
            rel.pairs = keep;
        }
        res.changed = (res.marked + res.unmarked + res.pruned) > 0;
        return res;
    }

    /**
     * 今見つからない組（Clean Unused Files — 見つからなくなってからの長さに関わらず）。nodeSetOf は markMissing と同じ
     * （undefined の .out が片側のつながりは出さない — 読めないものは「無い」と言わない）。
     * [{ relId, pairs: [{ a, b, missingSince? }] }]（見つからない組のあるつながりだけ）
     */
    function danglingPairs(data, nodeSetOf) {
        var out = [];
        if (!data || !isPlainObject(data.relations) || typeof nodeSetOf !== 'function') { return out; }
        for (var id in data.relations) {
            if (!hasOwn(data.relations, id)) { continue; }
            var rel = data.relations[id];
            var sa = nodeSetOf(rel.a.outId);
            var sb = nodeSetOf(rel.b.outId);
            if (sa === undefined || sb === undefined) { continue; }
            var list = [];
            for (var i = 0; i < rel.pairs.length; i++) {
                var p = rel.pairs[i];
                if ((sa === null || !sa.has(p.a)) || (sb === null || !sb.has(p.b))) { list.push(clone(p)); }
            }
            if (list.length) { out.push({ relId: id, pairs: list }); }
        }
        return out;
    }

    // ── 古い形の列を移す（D7） ──

    /** 2 つの 32 bit の hash（djb2・FNV-1a）を 36 進でつないだもの（同じ入力なら どの機械でも同じ — 暗号用途ではない） */
    function stableHash(s) {
        var h1 = 5381;
        var h2 = 0x811c9dc5;
        for (var i = 0; i < s.length; i++) {
            var c = s.charCodeAt(i);
            h1 = ((h1 << 5) + h1 + c) | 0;
            h2 = Math.imul(h2 ^ c, 0x01000193) | 0;
        }
        return (h1 >>> 0).toString(36) + (h2 >>> 0).toString(36);
    }

    /**
     * 古い形の列から作るつながりの id・相手側の列の id（.out の id と列の id で決める — 2 つの画面・2 台の機械で同時に移しても
     * 同じつながり・同じ列になり、混ぜると 1 つになる。途中で止まって開き直しても 2 つ目を作らない）
     */
    function legacyRelationIdOf(outId, colId) { return 'rel_m' + stableHash(String(outId) + '/' + String(colId)); }
    function legacyReverseColumnIdOf(outId, colId) { return 'col_m' + stableHash(String(outId) + '/' + String(colId) + '/reverse'); }

    /**
     * 古い形の列のセル（node.columnValues[colId] = [相手のノード id, …]）→ 組 [{ a: この .out のノード, b: 相手のノード }]
     * （ノードの並び・セルの中の順。重複なし・id でないものは捨てる）
     */
    function legacyPairsOf(outData, colId) {
        var out = [];
        var nodes = outData && isPlainObject(outData.nodes) ? outData.nodes : {};
        var seen = Object.create(null);
        for (var nid in nodes) {
            if (!hasOwn(nodes, nid) || !isSafeId(nid)) { continue; }
            var n = nodes[nid];
            var v = n && isPlainObject(n.columnValues) ? n.columnValues[colId] : undefined;
            if (!Array.isArray(v)) { continue; }
            for (var i = 0; i < v.length; i++) {
                if (!isSafeId(v[i])) { continue; }
                var key = pairKey(nid, v[i]);
                if (seen[key]) { continue; }
                seen[key] = true;
                out.push({ a: nid, b: v[i] });
            }
        }
        return out;
    }

    return {
        VERSION: VERSION,
        MISSING_PRUNE_MS: MISSING_PRUNE_MS,
        MAX_PAIRS: MAX_PAIRS,
        isSafeId: isSafeId,
        isSide: isSide,
        otherSide: otherSide,
        pairKey: pairKey,
        emptyData: emptyData,
        normalizeData: normalizeData,
        relationsTouching: relationsTouching,
        isLegacyColumn: isLegacyColumn,
        columnState: columnState,
        valuesForSide: valuesForSide,
        pairFromCell: pairFromCell,
        newId: newId,
        columnsForNewRelation: columnsForNewRelation,
        cellEditOps: cellEditOps,
        applyOps: applyOps,
        invertOps: invertOps,
        createRelation: createRelation,
        deleteRelation: deleteRelation,
        markMissing: markMissing,
        danglingPairs: danglingPairs,
        legacyRelationIdOf: legacyRelationIdOf,
        legacyReverseColumnIdOf: legacyReverseColumnIdOf,
        legacyPairsOf: legacyPairsOf,
        remapPastedOps: remapPastedOps,
    };
});
