/**
 * outliner-gantt.js — データベースビューのガントチャートの欄（spec 20261210-1832-gantt-in-database-view。
 * もとは 4 つ目の表示モード — spec 20261207-1301-outliner-gantt）
 *
 * - 欄はデータベースビュー（Database Mode）の表の右に出す（model.gantt.show — .out ごとに覚える）。表は Database Mode の表そのもの
 *   （outliner.js の treeEl）で、行 = 表の行（折りたたみ・検索の絞り込み・タスクのフィルタ・スコープは表のとおり）。欄は表の行を
 *   測って同じ高さ・位置にバーを置き、縦のスクロールを表とそろえる。
 * - 開始日・終了日・担当者は Database Mode の列（model.columns / node.columnValues）をそのまま使う。どの列かは model.gantt
 *   （{ start, end, assignee, scale, show } — outliner-model.js の normalizeGanttSettings）。
 * - 依存関係（「A が終わったら B を始める」）は後ろのノードに node.gantt.deps = [前のノードの id, …]。線は直角に折れる線だけ。
 * - 親（子を持つノード）は「自動（子に合わせる — node.gantt.auto）」か「独立（自分の日付 = 枠）」（spec 20261211-1109）。親のバーも
 *   手で動かす: 真ん中 = 子孫と一緒に・端 / Option + ドラッグ = 親だけ（独立になる）。計算は OutlinerModel.GanttCore（保存の書き直しと同じ）。
 *
 * 上半分は DOM を使わない計算（日付・バーの範囲・輪の判定・後ろをずらす）で、module.exports でテストから呼べる。
 * 下半分が描画と操作。操作は 1 回の手振り（ドラッグ）= 1 回の undo（確定の直前に ctx.pushUndo）。
 */
// eslint-disable-next-line no-unused-vars
var OutlinerGantt = (function () {
    'use strict';

    // ───────────────────────────── 日付（日の番号 = 1970-01-01 からの日数・UTC） ─────────────────────────────
    // 日付・列・親の状態・バーの範囲の計算は OutlinerModel.GanttCore（outliner-model.js）が正典（保存の書き直し・MCP と同じもの —
    // spec 20261211-1109 D1 / L-20261027-mcp-mirror-drift）。ここでは呼ぶだけで写しを作らない

    var Core = (typeof OutlinerModel !== 'undefined' && OutlinerModel && OutlinerModel.GanttCore)
        ? OutlinerModel.GanttCore
        : ((typeof require === 'function') ? require('./outliner-model.js').GanttCore : null);   // Node（unit テスト）
    if (!Core) { throw new Error('outliner-gantt.js: outliner-model.js (OutlinerModel.GanttCore) must be loaded first'); }
    var SCALES = ['day', 'week', 'month'];

    var dayFromYMD = Core.dayFromYMD;
    var ymdOf = Core.ymdOf;
    var parseDay = Core.parseDay;
    var formatDay = Core.formatDay;
    /** 今日（端末の暦の日付） */
    function todayDay() {
        var n = new Date();
        return dayFromYMD(n.getFullYear(), n.getMonth() + 1, n.getDate());
    }
    function weekStart(day) { return day - ((ymdOf(day).wd + 6) % 7); }   // 月曜はじまり
    function monthStart(day) { var p = ymdOf(day); return dayFromYMD(p.y, p.m, 1); }
    function addMonths(day, k) { var p = ymdOf(day); return dayFromYMD(p.y, p.m + k, 1); }

    // ───────────────────────────── 列（どの列を開始日・終了日・担当者にするか） ─────────────────────────────

    /**
     * 同じ列とみなす名前（D1「同じ名前の列があればそれを使う」）: UI の 7 つの言語の列の名前（i18n の outlinerGanttColStart /
     * End / Assignee）だけ。'Start' / 'End' / 'Fin' のような広い名前は、別の目的で作った列（契約の End 等）にも当たるので数えない
     * （unit テストが 7 言語の値と照らし合わせる）
     */
    var COLUMN_NAMES = {
        start: ['Start date', '開始日', '开始日期', '開始日期', '시작일', 'Fecha de inicio', 'Date de début'],
        end: ['End date', '終了日', '结束日期', '結束日期', '종료일', 'Fecha de fin', 'Date de fin'],
        assignee: ['Assignee', '担当者', '负责人', '負責人', '담당자', 'Responsable']
    };
    /**
     * 足す列の id は決まった値（ランダムにしない）。同期の前に 2 台がそれぞれ Gantt で日付を書いても同じ id の列になり、
     * 3-way merge で片方の columns だけが残っても、もう片方の値（columnValues）が指す列の定義が消えない
     */
    var COLUMN_IDS = { start: 'col_gantt_start', end: 'col_gantt_end', assignee: 'col_gantt_assignee' };
    var COLUMN_TYPES = { start: 'date', end: 'date', assignee: 'multiselect' };
    var COLUMN_WIDTHS = { start: 140, end: 140, assignee: 160 };
    var DEFAULT_LABELS = { start: 'Start date', end: 'End date', assignee: 'Assignee' };
    var ROLE_KEYS = ['start', 'end', 'assignee'];

    function has(o, k) { return !!o && Object.prototype.hasOwnProperty.call(o, k); }
    /** id → 値 の表（'constructor' のような id でも Object.prototype の値に当たらない） */
    function dict() { return Object.create(null); }
    /** model.nodes[id]（その object 自身のキーのときだけ） */
    function nodeOf(model, id) { return (model && typeof id === 'string' && has(model.nodes, id)) ? model.nodes[id] : null; }
    var columnById = Core.columnById;
    var isDateColumn = Core.isDateColumn;
    var isAssigneeColumn = Core.isAssigneeColumn;
    function roleAccepts(role, c) { return role === 'assignee' ? isAssigneeColumn(c) : isDateColumn(c); }
    function normName(s) { return String(s || '').trim().toLowerCase(); }
    function ganttSettings(model) {
        var g = model && model.gantt;
        return (g && typeof g === 'object' && !Array.isArray(g)) ? g : {};
    }

    /** model.gantt が指す列（書いてある割り当てだけ。無い・形が合わない列は null。開始と終了に同じ列は使わない — 正典） */
    var resolveColumns = Core.resolveColumns;

    function uniqueColumnName(model, name, extra) {
        var used = dict();
        ((model && model.columns) || []).concat(extra || []).forEach(function (c) { if (c) { used[normName(c.name)] = true; } });
        if (!used[normName(name)]) { return name; }
        for (var n = 2; n < 1000; n++) {
            if (!used[normName(name + ' ' + n)]) { return name + ' ' + n; }
        }
        return name;
    }
    function freeColumnId(model, base, extra) {
        function taken(id) {
            if (columnById(model, id)) { return true; }
            for (var i = 0; i < (extra || []).length; i++) { if (extra[i].id === id) { return true; } }
            return false;
        }
        if (!taken(base)) { return base; }
        for (var n = 2; n < 1000; n++) { if (!taken(base + '_' + n)) { return base + '_' + n; } }
        return base + '_' + Date.now().toString(36);
    }

    /**
     * ガントチャートの列の割り当て（D1）を決める。model は書き換えない。足すのは materializeColumns（欄を出す操作 —
     * prepareColumns。spec 20261210-1832 D1 — と、日付・依存関係を書く操作の中 = その操作と同じ undo）。
     *   1. model.gantt[役] が合う形の列を指していれば、それ（決めてある）
     *   2. 担当者: null（「なし」を選んだ）か、指していた列が無い・形が違う（Database Mode で消した・変えた）→ なし（足し直さない）
     *   3. それ以外: 前に Gantt が足した列（COLUMN_IDS）→ 同じ名前（opts.labels と COLUMN_NAMES）の合う列 → 新しい列（adds）
     * 戻り値 { start, end, assignee: 列 | null, pending: { 役: true（model.gantt にまだ書いていない） }, adds: [新しい列] }
     * opts = { labels: { start, end, assignee }（新しい列の名前 = 今の UI の言語） }
     */
    function planColumns(model, opts) {
        opts = opts || {};
        var labels = opts.labels || {};
        var cols = (model && Array.isArray(model.columns)) ? model.columns : [];
        var g = ganttSettings(model);
        var plan = { start: null, end: null, assignee: null, pending: {}, adds: [] };
        var used = dict();   // 列 id → もう役に使っている
        ROLE_KEYS.forEach(function (role) {
            var c = columnById(model, g[role]);
            if (c && roleAccepts(role, c) && !used[c.id]) { plan[role] = c; used[c.id] = true; }
        });
        ROLE_KEYS.forEach(function (role) {
            if (plan[role]) { return; }
            if (role === 'assignee' && (g.assignee === null || typeof g.assignee === 'string')) { return; }
            var label = labels[role] || DEFAULT_LABELS[role];
            var found = null;
            var own = columnById(model, COLUMN_IDS[role]);
            if (own && roleAccepts(role, own) && !used[own.id]) { found = own; }
            var wanted = [label].concat(COLUMN_NAMES[role]).map(normName);
            for (var i = 0; i < cols.length && !found; i++) {
                var c = cols[i];
                if (c && roleAccepts(role, c) && !used[c.id] && wanted.indexOf(normName(c.name)) >= 0) { found = c; }
            }
            if (!found) {
                found = {
                    id: freeColumnId(model, COLUMN_IDS[role], plan.adds),
                    type: COLUMN_TYPES[role],
                    name: uniqueColumnName(model, label, plan.adds),
                    width: COLUMN_WIDTHS[role]
                };
                if (role === 'assignee') { found.options = []; }
                plan.adds.push(found);
            }
            plan[role] = found;
            used[found.id] = true;
            plan.pending[role] = true;
        });
        return plan;
    }
    /** planColumns の割り当てを model に書く（新しい列は columns の末尾、model.gantt に列の id）。変えたら true */
    function materializeColumns(model, plan) {
        if (!model || !plan) { return false; }
        var changed = false;
        if (!Array.isArray(model.columns)) { model.columns = []; }
        if (!model.gantt || typeof model.gantt !== 'object' || Array.isArray(model.gantt)) { model.gantt = {}; }
        for (var i = 0; i < plan.adds.length; i++) {
            if (!columnById(model, plan.adds[i].id)) {
                model.columns.push(JSON.parse(JSON.stringify(plan.adds[i])));
                changed = true;
            }
        }
        ROLE_KEYS.forEach(function (role) {
            if (plan.pending[role] && plan[role] && model.gantt[role] !== plan[role].id) {
                model.gantt[role] = plan[role].id;
                changed = true;
            }
        });
        return changed;
    }
    /** 割り当てを決めて書く（planColumns + materializeColumns）。変えたら true */
    function ensureColumns(model, opts) {
        return materializeColumns(model, planColumns(model, opts));
    }

    // ───────────────────────────── バーの範囲 ─────────────────────────────
    //
    // 親（子を持つノード）は「自動（子に合わせる）」か「独立」（spec 20261211-1109 D1）。決まりとバーの形は OutlinerModel.GanttCore
    // （parentModes / computeSpans — 保存の書き直しと同じ計算）:
    //   葉 { start, end, summary: false } / 自動の親 { start, end, summary: true }（子の最初〜最後）/
    //   独立の親 { start, end, summary: true, independent: true, childSpan }（start / end = 枠、childSpan = 子の最初〜最後）

    /** ノード自身の開始日・終了日（両方そろって開始 ≤ 終了のときだけ。片方だけ・逆はバーを出さない） */
    var ownDates = Core.ownDates;
    /** id → 自分の日付（ownDates があるノードだけ） */
    var collectOwnDates = Core.collectOwnDates;
    /** 親の状態 id → 'auto' | 'independent'（子のいないノードは入れない） */
    var parentModes = Core.parentModes;
    var isAutoMarked = Core.isAutoMarked;
    function cloneDates(dates) {
        var out = dict();
        for (var id in dates) { if (has(dates, id)) { out[id] = { start: dates[id].start, end: dates[id].end }; } }
        return out;
    }
    function cloneModes(modes) {
        var out = dict();
        for (var id in modes) { if (has(modes, id)) { out[id] = modes[id]; } }
        return out;
    }
    /** id → バー（上の形）。dates = 自分の日付（操作中は下見の日付）、modes = 親の状態（省略 = model と dates から） */
    function computeSpans(model, dates, modes) {
        return Core.computeSpans(model, dates, modes);
    }

    // ───────────────────────────── 依存関係 ─────────────────────────────

    /** 前のノードの id（node.gantt.deps を読むとき — 無いノード・自分・重なり・文字でない要素は落とす。書くときは落とさない） */
    function depsOf(model, id) {
        var n = nodeOf(model, id);
        var g = n && n.gantt;
        if (!g || typeof g !== 'object' || !Array.isArray(g.deps)) { return []; }
        var out = [];
        for (var i = 0; i < g.deps.length; i++) {
            var d = g.deps[i];
            if (typeof d === 'string' && d !== id && nodeOf(model, d) && out.indexOf(d) < 0) { out.push(d); }
        }
        return out;
    }
    function rawDeps(node) {
        var g = node && node.gantt;
        return (g && typeof g === 'object' && !Array.isArray(g) && Array.isArray(g.deps)) ? g.deps.slice() : [];
    }
    /** node.gantt.deps をそのまま書く（空なら消す。node.gantt のほかのキーは残す） */
    function setDeps(node, deps) {
        if (!node) { return; }
        if (deps && deps.length) {
            if (!node.gantt || typeof node.gantt !== 'object' || Array.isArray(node.gantt)) { node.gantt = {}; }
            node.gantt.deps = deps.slice();
            return;
        }
        if (node.gantt && typeof node.gantt === 'object') {
            delete node.gantt.deps;
            if (Object.keys(node.gantt).length === 0) { delete node.gantt; }
        }
    }
    /** 元の deps の並びに from を 1 つ足す（ほかの要素 — 次の版が入れた object・今は無いノードの id — はそのまま） */
    function addDep(node, from) {
        if (!node) { return; }
        var raw = rawDeps(node);
        if (raw.indexOf(from) < 0) { raw.push(from); }
        setDeps(node, raw);
    }
    /** 元の deps の並びから from だけを除く（ほかの要素はそのまま） */
    function removeDep(node, from) {
        if (!node || !rawDeps(node).length) { return; }
        setDeps(node, rawDeps(node).filter(function (d) { return d !== from; }));
    }
    /**
     * 貼り付けたノードの node.gantt の写し（outliner.js の pasteNodesFromText — 切り取り・複製で id が変わる）。
     * deps の中の map にある id は新しい id に付け替え、map に無い id は keepOthers のときだけ残す（同じファイル: 前のタスクは
     * そのまま / 別のファイル: 貼った中どうしだけ）。文字でない要素（次の版の形）はそのまま。何も残らなければ null
     */
    function remapGantt(gantt, map, keepOthers) {
        if (!gantt || typeof gantt !== 'object' || Array.isArray(gantt)) { return null; }
        var out = JSON.parse(JSON.stringify(gantt));
        if (Array.isArray(out.deps)) {
            var deps = [];
            out.deps.forEach(function (d) {
                if (typeof d !== 'string') { deps.push(d); return; }
                var v = has(map, d) ? map[d] : (keepOthers ? d : null);
                if (v !== null && deps.indexOf(v) < 0) { deps.push(v); }
            });
            if (deps.length) { out.deps = deps; } else { delete out.deps; }
        }
        return Object.keys(out).length ? out : null;
    }
    /** ノードの deps の中の map にある id を付け替える（切り取って貼った = 移したノードを指す依存関係を残す）。変えたら true */
    function renameDepsIn(node, map) {
        var raw = rawDeps(node);
        var changed = false;
        var deps = [];
        raw.forEach(function (d) {
            var v = (typeof d === 'string' && has(map, d)) ? map[d] : d;
            if (v !== d) { changed = true; }
            if (typeof v !== 'string' || deps.indexOf(v) < 0) { deps.push(v); }
        });
        if (changed) { setDeps(node, deps); }
        return changed;
    }
    function allLinks(model) {
        var out = [];
        for (var id in model.nodes) {
            if (!has(model.nodes, id)) { continue; }
            var deps = depsOf(model, id);
            for (var i = 0; i < deps.length; i++) { out.push({ from: deps[i], to: id }); }
        }
        return out;
    }
    var ancestorsOrSelf = Core.ancestorsOrSelf;
    function descendantsOrSelf(model, id) {
        var out = [id];
        var seen = dict();
        seen[id] = true;
        var stack = [id];
        while (stack.length) {
            var n = nodeOf(model, stack.pop());
            var kids = (n && Array.isArray(n.children)) ? n.children : [];
            for (var i = 0; i < kids.length; i++) {
                var k = kids[i];
                if (typeof k === 'string' && !seen[k] && nodeOf(model, k)) { seen[k] = true; out.push(k); stack.push(k); }
            }
        }
        return out;
    }
    function isFamily(model, a, b) {
        return ancestorsOrSelf(model, a).indexOf(b) >= 0 || ancestorsOrSelf(model, b).indexOf(a) >= 0;
    }

    /** 強連結成分の番号（Tarjan。深い木でもあふれないように、再帰でなく手で積む） */
    function strongComponents(adj) {
        var N = adj.length;
        var idx = new Array(N), low = new Array(N), onStack = new Array(N), comp = new Array(N);
        var counter = 0, compCount = 0, stack = [];
        for (var s = 0; s < N; s++) {
            if (idx[s] !== undefined) { continue; }
            var work = [s], pos = [0];
            idx[s] = low[s] = counter++;
            stack.push(s);
            onStack[s] = true;
            while (work.length) {
                var v = work[work.length - 1];
                var p = pos[pos.length - 1];
                if (p < adj[v].length) {
                    pos[pos.length - 1] = p + 1;
                    var w = adj[v][p];
                    if (idx[w] === undefined) {
                        idx[w] = low[w] = counter++;
                        stack.push(w);
                        onStack[w] = true;
                        work.push(w);
                        pos.push(0);
                    } else if (onStack[w] && idx[w] < low[v]) {
                        low[v] = idx[w];
                    }
                    continue;
                }
                work.pop();
                pos.pop();
                if (work.length) {
                    var u = work[work.length - 1];
                    if (low[v] < low[u]) { low[u] = low[v]; }
                }
                if (low[v] === idx[v]) {
                    var x;
                    do { x = stack.pop(); onStack[x] = false; comp[x] = compCount; } while (x !== v);
                    compCount++;
                }
            }
        }
        return comp;
    }

    /**
     * 依存関係を予定の計算に使えるかを、今の木の形で決める（読むたびに — つないだあとで Tab で子にした・Mindmap / MCP で
     * 動かした・2 台で逆向きを足して 3-way merge で両方残った、でも使えなくなる）。後ろをずらす・前より前に置かせない・
     * 輪の判定・画面（使っていない矢印）がこれを使う。
     *   頂点はノードごとに 2 つ: D(x) =「x と子孫をずらす」、U(x) =「x のバーの範囲が変わる」。
     *   木の形: D(x) → D(子)、D(x) → U(x)、U(x) → U(親)。つながり f → t: U(f) → D(t)（f が変わると t をずらす）。
     *   - family: f と t が祖先と子孫（親のバーは子を含むので必ず重なる。木の形だけで輪になる）→ 使わない。グラフにも入れない
     *     （入れると、同じ親子を通る兄弟どうしの正しいつながりまで輪に入る）
     *   - cycle: U(f) と D(t) が同じ強連結成分（f を変えると巡って f がまた変わる = 押し続ける）→ 使わない
     * 使うつながりだけのグラフには輪が無い（木の形だけでは輪にならない）ので、位相順（order）に 1 回ずつ見れば収まる。
     * 戻り値 { links: [{ from, to, invalid: null | 'family' | 'cycle' }], valid, order: [ノード id（D の位相順）], byKey, ... }
     */
    function analyzeLinks(model) {
        var ids = [];
        var index = dict();
        for (var id in model.nodes) { if (has(model.nodes, id)) { index[id] = ids.length; ids.push(id); } }
        var n = ids.length;
        var tree = new Array(2 * n);
        var i, k;
        for (i = 0; i < 2 * n; i++) { tree[i] = []; }
        for (i = 0; i < n; i++) {
            var node = model.nodes[ids[i]];
            var kids = (node && Array.isArray(node.children)) ? node.children : [];
            for (k = 0; k < kids.length; k++) {
                if (typeof kids[k] === 'string' && has(index, kids[k]) && kids[k] !== ids[i]) { tree[i].push(index[kids[k]]); }
            }
            tree[i].push(n + i);
            var p = node && node.parentId;
            if (typeof p === 'string' && has(index, p) && p !== ids[i]) { tree[n + i].push(n + index[p]); }
        }
        var links = allLinks(model).map(function (L) { return { from: L.from, to: L.to, invalid: null }; });
        var all = tree.map(function (a) { return a.slice(); });
        for (k = 0; k < links.length; k++) {
            if (isFamily(model, links[k].from, links[k].to)) { links[k].invalid = 'family'; continue; }
            all[n + index[links[k].from]].push(index[links[k].to]);
        }
        var comp = strongComponents(all);
        var valid = [];
        var adj = tree;   // 木の形 + 使うつながり（輪の判定と位相順に使う）
        for (k = 0; k < links.length; k++) {
            var L = links[k];
            if (L.invalid) { continue; }
            if (comp[n + index[L.from]] === comp[index[L.to]]) { L.invalid = 'cycle'; continue; }
            valid.push(L);
            adj[n + index[L.from]].push(index[L.to]);
        }
        // 位相順（Kahn）。壊れた木（親子の輪）で残った頂点は最後に入れる（そこを通る依存関係は上で cycle になる）
        var indeg = new Array(2 * n);
        for (i = 0; i < 2 * n; i++) { indeg[i] = 0; }
        for (i = 0; i < 2 * n; i++) { for (k = 0; k < adj[i].length; k++) { indeg[adj[i][k]]++; } }
        var queue = [];
        for (i = 0; i < 2 * n; i++) { if (indeg[i] === 0) { queue.push(i); } }
        var order = [];
        var placed = new Array(n);
        for (var q = 0; q < queue.length; q++) {
            var v = queue[q];
            if (v < n) { order.push(ids[v]); placed[v] = true; }
            for (k = 0; k < adj[v].length; k++) {
                if (--indeg[adj[v][k]] === 0) { queue.push(adj[v][k]); }
            }
        }
        for (i = 0; i < n; i++) { if (!placed[i]) { order.push(ids[i]); } }
        var byKey = dict();
        var preds = dict();
        links.forEach(function (L2) { byKey[L2.from + '\u0000' + L2.to] = L2; });
        valid.forEach(function (L3) { (preds[L3.to] || (preds[L3.to] = [])).push(L3.from); });
        return { links: links, valid: valid, order: order, byKey: byKey, preds: preds, index: index, adj: adj, n: n };
    }
    /** そのつながりが使えないわけ（null = 使っている / 'family' / 'cycle'） */
    function linkProblem(info, from, to) {
        var L = info && info.byKey[from + '\u0000' + to];
        return L ? L.invalid : null;
    }
    /**
     * from → to（from が終わったら to を始める）をつないでよいか。
     * null = よい / 'self' / 'missing' / 'exists'（もうある）/ 'family'（親と子 — 親のバーは子を含むので必ず重なる）/
     * 'cycle'（輪になる: to をずらすと、使っている依存関係と親子をたどって from のバーまで変わる）。
     * 輪の判定は使っている依存関係だけで見る（使っていないものは予定の計算にも入らない）。info = analyzeLinks（省略可）
     */
    function checkLink(model, from, to, info) {
        if (!nodeOf(model, from) || !nodeOf(model, to)) { return 'missing'; }
        if (from === to) { return 'self'; }
        if (isFamily(model, from, to)) { return 'family'; }
        if (depsOf(model, to).indexOf(from) >= 0) { return 'exists'; }
        if (!info || !has(info.index, from) || !has(info.index, to)) { info = analyzeLinks(model); }
        var start = info.index[to], goal = info.n + info.index[from];
        var seen = new Array(info.adj.length);
        var stack = [start];
        seen[start] = true;
        while (stack.length) {
            var v = stack.pop();
            if (v === goal) { return 'cycle'; }
            var a = info.adj[v];
            for (var k = 0; k < a.length; k++) {
                if (!seen[a[k]]) { seen[a[k]] = true; stack.push(a[k]); }
            }
        }
        return null;
    }
    /**
     * 祖先（chain[c] — c > 0）の前のタスクが、その子孫の置き場所を縛るか: 自動の親（バー = 子の最初〜最後 — 子が前へ出れば親のバーも
     * 前へ出る）だけ。独立の親（枠）の前のタスクは、その枠だけが待つ（子が枠から前へはみ出しても前のタスクとは比べない — ⚠ で知らせる。
     * pushSuccessors が後ろの独立の親を枠で比べるのと同じ — spec 20261211-1109 D4）。枠の読めない独立の親（バーなし）も縛らない
     */
    function ancestorBinds(sp) { return !!(sp && sp.summary && !sp.independent); }
    /**
     * id の前のタスクが終わった次の日（使っている依存関係だけ。id 自身と、id を含む自動の祖先の前のタスク — ancestorBinds）。
     * 前が無ければ null
     */
    function earliestStart(model, spans, id, info) {
        info = info || analyzeLinks(model);
        var lo = null;
        var chain = ancestorsOrSelf(model, id);
        for (var i = 0; i < chain.length; i++) {
            if (i > 0 && !ancestorBinds(spans[chain[i]])) { continue; }
            var ps = info.preds[chain[i]] || [];
            for (var j = 0; j < ps.length; j++) {
                var sp = spans[ps[j]];
                if (sp && (lo === null || sp.end + 1 > lo)) { lo = sp.end + 1; }
            }
        }
        return lo;
    }
    /**
     * 親のバーの真ん中のドラッグで一緒に動くもの（spec 20261211-1109 D3）: 子孫の日付を持つノード（葉・独立の子孫の枠）と、
     * 親が独立なら自分の枠。自動の親（子から）は入れない — 子が動けばついてくる
     */
    function groupItems(model, id, spans) {
        var out = [];
        var sub = descendantsOrSelf(model, id);
        for (var i = 0; i < sub.length; i++) {
            var sx = spans[sub[i]];
            if (sx && !(sx.summary && !sx.independent)) { out.push(sub[i]); }
        }
        return out;
    }
    /**
     * まとまり（root と子孫 — items が一緒に動く）をずらすとき、まとまりの外の前のタスクの終わりより前へ行かない一番小さいずらし方
     * （日数。D4 — 中のつながりは一緒に動くので数えない。前のタスクは item 自身と、item を含む自動の祖先のもの — earliestStart と同じ
     * ancestorBinds。独立の祖先の前のタスクはその枠だけが待つ）。もう前のタスクに食い込んでいる item は、前へのずらしを止めるだけで
     * 後ろへのずらしを強いない（0 まで — 今より悪くしない。少し動かしただけで何日も飛ばない）。前が無ければ null
     */
    function groupMinDelta(model, spans, root, items, info) {
        info = info || analyzeLinks(model);
        var inGroup = dict();
        descendantsOrSelf(model, root).forEach(function (x) { inGroup[x] = true; });
        var min = null;
        for (var i = 0; i < items.length; i++) {
            var sx = spans[items[i]];
            if (!sx) { continue; }
            var chain = ancestorsOrSelf(model, items[i]);
            for (var c = 0; c < chain.length; c++) {
                if (c > 0 && !ancestorBinds(spans[chain[c]])) { continue; }
                var ps = info.preds[chain[c]] || [];
                for (var j = 0; j < ps.length; j++) {
                    var sp = spans[ps[j]];
                    if (inGroup[ps[j]] || !sp) { continue; }
                    var need = Math.min(0, sp.end + 1 - sx.start);
                    if (min === null || need > min) { min = need; }
                }
            }
        }
        return min;
    }
    /** いちばん近い独立の祖先の枠（id 自身は数えない — 子のバーの吸い付く先・行の薄い帯）。無ければ null */
    function nearestFrame(model, spans, id) {
        var chain = ancestorsOrSelf(model, id);
        for (var i = 1; i < chain.length; i++) {
            var sp = spans[chain[i]];
            if (sp && sp.independent) { return { id: chain[i], start: sp.start, end: sp.end }; }
        }
        return null;
    }
    /** 独立の親の子が枠からはみ出している日数（前 + 後ろ。余裕は数えない — D2）。はみ出しが無い・独立でなければ 0 */
    function overflowDays(sp) {
        var c = sp && sp.independent ? sp.childSpan : null;
        if (!c) { return 0; }
        return Math.max(0, sp.start - c.start) + Math.max(0, c.end - sp.end);
    }
    /**
     * D3: 前のタスクと重なる後ろのタスクを、重ならないように後ろへずらす（前へは戻さない・長さは変えない）。
     * changedIds（日付を変えたノード）から、使っている依存関係をたどった先だけを見る（関係の無い重なりは動かさない）。
     * 位相順に 1 つのノードを 1 回だけ見る（start = max(今の start, 前の end + 1)）。
     * 前・後ろのバー（spec 20261211-1109 D4）: 独立の親は枠（子が枠からはみ出しても、それだけでは後ろを押さない — 枠は子では
     * 変わらない。その上の自動の親は子の範囲で変わる）、自動の親は子の最初〜最後（今までどおり）。後ろを押すときは、そのまとまりの
     * 日付を持つノード（葉・独立の子孫の枠・後ろが独立の親なら自分の枠）を全部同じだけずらす。自動の親の自分の値（保存のときに
     * 子から書き直す）は書かない。
     * 変えたノードとその祖先・子孫は押し返さない。dates を書き換え、ずらしたノードの id を返す。info = analyzeLinks、modes = 親の状態
     * （どちらも省略可。操作の下見で状態を変えた親 — 端のドラッグで独立にする — は modes に入れて渡す）
     */
    function pushSuccessors(model, dates, changedIds, info, modes) {
        if (!changedIds || !changedIds.length) { return []; }
        info = info || analyzeLinks(model);
        if (!info.valid.length) { return []; }
        modes = modes || parentModes(model, dates);
        var affected = dict();
        var pinned = dict();
        // 日付が変わったノードと、そのせいでバーが変わりうる祖先（自動の親。独立の親の枠は子では変わらない）
        function markChanged(id) {
            var chain = ancestorsOrSelf(model, id);
            for (var c = 0; c < chain.length; c++) {
                if (c === 0 || modes[chain[c]] !== 'independent') { affected[chain[c]] = true; }
            }
        }
        changedIds.forEach(function (id) {
            if (!nodeOf(model, id)) { return; }
            markChanged(id);
            ancestorsOrSelf(model, id).forEach(function (a) { pinned[a] = true; });
            descendantsOrSelf(model, id).forEach(function (d) { pinned[d] = true; });
        });
        var spans = computeSpans(model, dates, modes);
        var moved = dict();
        for (var o = 0; o < info.order.length; o++) {
            var t = info.order[o];
            var ps = info.preds[t];
            if (!ps || pinned[t]) { continue; }
            var lo = null;
            for (var j = 0; j < ps.length; j++) {
                var sp = spans[ps[j]];
                if (affected[ps[j]] && sp && (lo === null || sp.end + 1 > lo)) { lo = sp.end + 1; }
            }
            var ss = spans[t];
            if (lo === null || !ss || ss.start >= lo) { continue; }
            var delta = lo - ss.start;
            var sub = descendantsOrSelf(model, t);
            var shifted = [];
            for (var i = 0; i < sub.length; i++) {
                var x = sub[i];
                var d = has(dates, x) ? dates[x] : null;
                var sx = spans[x];
                if (!d || !sx || pinned[x] || (sx.summary && !sx.independent)) { continue; }
                dates[x] = { start: d.start + delta, end: d.end + delta };
                moved[x] = true;
                markChanged(x);
                shifted.push(x);
            }
            // ずらしたノードと、その祖先のバーだけを計算し直す（全部のノードを計算し直すと、長い鎖で「ずらす数 × ノード数」になる）
            for (var j2 = 0; j2 < shifted.length; j2++) { updateSpansUp(model, spans, dates, shifted[j2], modes); }
        }
        return Object.keys(moved);
    }
    /**
     * x の日付を変えたあと、x と祖先のバーを子から計算し直す（computeSpans と同じ 1 歩 — OutlinerModel.GanttCore.spanOf）。
     * 祖先の数 × 子の数だけ
     */
    function updateSpansUp(model, spans, dates, x, modes) {
        Core.updateSpansUp(model, spans, dates, x, modes);
    }
    /** 列に書く値（Date は YYYY-MM-DD、Date & Time は今の時刻を残す — 無ければ 00:00） */
    var valueForColumn = Core.valueForColumn;
    function writeDates(model, cols, id, d) {
        var n = nodeOf(model, id);
        if (!n || !cols.start || !cols.end || !d) { return; }
        if (!n.columnValues || typeof n.columnValues !== 'object') { n.columnValues = {}; }
        n.columnValues[cols.start.id] = valueForColumn(cols.start, d.start, n.columnValues[cols.start.id]);
        n.columnValues[cols.end.id] = valueForColumn(cols.end, d.end, n.columnValues[cols.end.id]);
    }
    /**
     * D3 を Database Mode の日付の書き換えにも（outliner.js の Date のセルの保存・貼り付けが、同じ undo の中で呼ぶ）。
     * colId が Gantt の開始日・終了日の列（model にある列）なら、nodeId の後ろのタスクを重ならないようにずらして列に書く。
     * 戻り値 { ids: ずらしたノード, start, end: 列 id }
     */
    function pushAfterDateEdit(model, nodeId, colId) {
        if (!model || !nodeOf(model, nodeId)) { return { ids: [] }; }
        var plan = planColumns(model);
        var s = plan.start, e = plan.end;
        if (!s || !e || !columnById(model, s.id) || !columnById(model, e.id) || (colId !== s.id && colId !== e.id)) { return { ids: [] }; }
        var cols = { start: s, end: e };
        var dates = collectOwnDates(model, cols);
        // 親は自分の日付がそろっていなくてもバー（子から）が変わりうる（表で独立の親の日付を消して自動に戻した — spec 20261211-1109 D3）
        if (!has(dates, nodeId) && !Core.hasKids(model, nodeId)) { return { ids: [] }; }
        var moved = pushSuccessors(model, dates, [nodeId], null, parentModes(model, dates, cols));
        for (var i = 0; i < moved.length; i++) { writeDates(model, cols, moved[i], dates[moved[i]]); }
        return { ids: moved, start: s.id, end: e.id };
    }

    /** 値の入っているノードがある列か */
    function columnHasValues(model, colId) {
        for (var id in model.nodes) {
            if (!has(model.nodes, id)) { continue; }
            var cv = model.nodes[id] && model.nodes[id].columnValues;
            var v = (cv && typeof cv === 'object' && has(cv, colId)) ? cv[colId] : null;
            if (Array.isArray(v) ? v.length > 0 : (v !== null && v !== undefined && v !== '')) { return true; }
        }
        return false;
    }
    /**
     * 欄を出すとき（spec 20261210-1832 D1）: 割り当てを決めて書く（planColumns + materializeColumns — 開始日・終了日・担当者の列を
     * 表に足す。同じ名前の列があればそれを使う）。outliner.js の renderTableMode が表を描く前に呼ぶ（欄を出す操作の中なら同じ undo）。
     * 戻り値 { changed: model を変えたか, reused: [新しく使う、値の入っている既にある列の名前] }（知らせる — 取り違えていれば
     * 「使う列」で変えられる）
     */
    function prepareColumns(model, opts) {
        var plan = planColumns(model, opts);
        var reused = [];
        ROLE_KEYS.forEach(function (role) {
            var c = plan[role];
            if (!c || !plan.pending[role] || plan.adds.indexOf(c) >= 0) { return; }
            if (columnHasValues(model, c.id)) { reused.push(c.name || c.id); }
        });
        return { changed: materializeColumns(model, plan), reused: reused };
    }

    // ───────────────────────────── 操作（欄の操作が model を変える所 — 正典。spec 20261215-2351-mcp-database-gantt D1） ─────────────────────────────
    //
    // 欄のドラッグ・右クリック・「使う列」・目盛りと、MCP の fractal_database が同じ関数で model を変える（写しを作らない — L-20261027-mcp-mirror-drift）。
    // st = stateOf(model) — 列の割り当て・自分の日付・親の状態・バー・依存関係（欄は描くたびに作り、S に持つ）。hooks = { beforeChange（変える直前に
    // 1 回 — 画面は undo の 1 歩）, ensureOutlineColumn（列を足したら outline の列を先頭に — 画面は Database Mode の ensureColumnsForTable）}。
    // DOM・描き直し・知らせは呼ぶ側（下の描画と操作）。

    function beforeChange(hooks) { if (hooks && typeof hooks.beforeChange === 'function') { hooks.beforeChange(); } }

    /**
     * 欄が使う状態（描く render と同じ計算）: plan = 列の割り当て（planColumns — まだ無い列も）・cols・dates（自分の日付）・modes（親の状態）・
     * spans（バー）・linkInfo（依存関係 — analyzeLinks）。opts = planColumns の opts（新しい列の名前）
     */
    function stateOf(model, opts) {
        var plan = planColumns(model, opts);
        var cols = { start: plan.start, end: plan.end, assignee: plan.assignee };
        var dates = collectOwnDates(model, cols);
        var modes = parentModes(model, dates, cols);
        return { plan: plan, cols: cols, dates: dates, modes: modes, spans: computeSpans(model, dates, modes), linkInfo: analyzeLinks(model) };
    }
    /** 列を model に書く（新しい列を足し、model.gantt に列の id）。日付・依存関係を書く操作の中（beforeChange のすぐあと） */
    function materializeState(model, st, hooks) {
        if (materializeColumns(model, st.plan) && hooks && typeof hooks.ensureOutlineColumn === 'function') { hooks.ensureOutlineColumn(); }
        st.plan.pending = {};
        st.plan.adds = [];
    }
    /** バーを dd 日ずらした範囲（前のタスクの終わり lo より前へは行かない — 詰める。lo = null なら詰めない） */
    function shiftRange(o, dd, lo) {
        if (lo !== null && lo !== undefined && o.start + dd < lo) { dd = lo - o.start; }
        return { start: o.start + dd, end: o.end + dd };
    }
    /** バー 1 本（葉の日付）を range にした下見: 後ろのタスクも押した日付。{ preview, modes } */
    function previewDates(model, st, id, range) {
        var preview = cloneDates(st.dates);
        preview[id] = range;
        pushSuccessors(model, preview, [id], st.linkInfo, st.modes);
        return { preview: preview, modes: st.modes };
    }
    /** 親の枠を range にした下見（親だけ — 子は動かない。独立になる — spec 20261211-1109 D3）。{ preview, modes } */
    function previewFrame(model, st, id, range) {
        var modes = cloneModes(st.modes);
        modes[id] = 'independent';
        var preview = cloneDates(st.dates);
        preview[id] = range;
        pushSuccessors(model, preview, [id], st.linkInfo, modes);
        return { preview: preview, modes: modes };
    }
    /**
     * 親のバーの真ん中のドラッグ: 日付のある子孫（独立の子孫の枠も）と一緒に dd 日ずらした下見（状態は変えない）。まとまりの外の前のタスクの
     * 終わりより前へは動かさない（dd を詰める — D4）。{ preview, modes, items（一緒に動いたもの）, delta（詰めたあとの日数）}
     */
    function previewGroup(model, st, id, dd) {
        var items = groupItems(model, id, st.spans);
        var min = groupMinDelta(model, st.spans, id, items, st.linkInfo);
        if (min !== null && dd < min) { dd = min; }
        var preview = cloneDates(st.dates);
        for (var i = 0; i < items.length; i++) {
            var d0 = st.dates[items[i]];
            preview[items[i]] = { start: d0.start + dd, end: d0.end + dd };
        }
        pushSuccessors(model, preview, items.length ? items : [id], st.linkInfo, st.modes);
        return { preview: preview, modes: st.modes, items: items, delta: dd };
    }
    /**
     * 下見の日付を確定する（変わったノードだけ書く）。opts.independent = 親の枠を決めた（その親を独立に — 印を外し、枠を自分の日付に）・
     * opts.orig = 掴んだときのバー（同じなら何もしない — 状態も変えない）。変えたら true
     */
    function commitPreview(model, st, preview, opts, hooks) {
        var changed = [];
        for (var id in preview) {
            if (!has(preview, id)) { continue; }
            var a = st.dates[id], b = preview[id];
            if (!a || a.start !== b.start || a.end !== b.end) { changed.push(id); }
        }
        var indep = (opts && opts.independent) ? opts.independent : null;
        if (indep) {
            var f = preview[indep], o = opts.orig;
            if (!f || (o && f.start === o.start && f.end === o.end)) { return false; }
            if (changed.indexOf(indep) < 0) { changed.push(indep); }   // 自動の親の自分の値が今の枠と同じでも、枠として書く（印を外す）
        }
        if (!changed.length) { return false; }
        beforeChange(hooks);
        materializeState(model, st, hooks);
        if (indep) { Core.setAutoMark(nodeOf(model, indep), false); }
        for (var i = 0; i < changed.length; i++) { writeDates(model, st.cols, changed[i], preview[changed[i]]); }
        return true;
    }
    /** pushSuccessors の結果を列に書く（dates = 下見の日付） */
    function writeMovedDates(model, st, moved, dates) {
        for (var i = 0; i < moved.length; i++) { writeDates(model, st.cols, moved[i], dates[moved[i]]); }
    }
    /**
     * 独立の親を自動に戻す（子に合わせる）: 印を付け、自分の日付を捨てて子の最初〜最後（子に日付が無ければ空）。バーが伸びたら後ろを押す。
     * 独立の親でなければ何もしない。変えたら true
     */
    function fitToChildrenOp(model, st, id, hooks) {
        if (!st.cols.start || !st.cols.end) { return false; }
        var node = nodeOf(model, id);
        if (!node || st.modes[id] !== 'independent') { return false; }
        var modes = cloneModes(st.modes);
        modes[id] = 'auto';
        var dates = cloneDates(st.dates);
        delete dates[id];
        var sp = computeSpans(model, dates, modes)[id];
        var moved = pushSuccessors(model, dates, [id], st.linkInfo, modes);
        beforeChange(hooks);
        materializeState(model, st, hooks);
        Core.setAutoMark(node, true);
        if (sp) { writeDates(model, st.cols, id, sp); }
        else {
            if (!node.columnValues || typeof node.columnValues !== 'object') { node.columnValues = {}; }
            node.columnValues[st.cols.start.id] = '';
            node.columnValues[st.cols.end.id] = '';
        }
        writeMovedDates(model, st, moved, dates);
        return true;
    }
    /** 自動の親を今の日付（子の最初〜最後）で独立させる（「この日付で独立させる」）。自動の親で子に日付があるときだけ。変えたら true */
    function makeIndependentOp(model, st, id, hooks) {
        if (!st.cols.start || !st.cols.end) { return false; }
        var node = nodeOf(model, id);
        var sp = st.spans[id];
        if (!node || !sp || st.modes[id] !== 'auto') { return false; }
        beforeChange(hooks);
        materializeState(model, st, hooks);
        Core.setAutoMark(node, false);
        writeDates(model, st.cols, id, sp);
        return true;
    }
    /**
     * ⚠ の「枠を子に合わせて広げる」（独立のまま）: 枠 = 枠と子の範囲を合わせた範囲。前のタスクの終わりより前へは広げない（行ける所まで —
     * clamped。今の枠の頭より後ろへは縮めない）。枠の終わりが延びたら後ろを押す。
     * { applicable（子がはみ出した独立の親か）, changed, clamped, frame（広げた枠 — 日の番号）}
     */
    function widenFrameOp(model, st, id, hooks) {
        var sp = st.spans[id];
        if (!sp || !sp.independent || !sp.childSpan) { return { applicable: false, changed: false, clamped: false, frame: null }; }
        var f = { start: Math.min(sp.start, sp.childSpan.start), end: Math.max(sp.end, sp.childSpan.end) };
        var lo = earliestStart(model, st.spans, id, st.linkInfo);
        var clamped = lo !== null && f.start < sp.start && f.start < lo;
        if (clamped) { f.start = Math.min(lo, sp.start); }
        if (f.start === sp.start && f.end === sp.end) { return { applicable: true, changed: false, clamped: clamped, frame: f }; }
        var dates = cloneDates(st.dates);
        dates[id] = f;
        var moved = pushSuccessors(model, dates, [id], st.linkInfo, st.modes);
        beforeChange(hooks);
        materializeState(model, st, hooks);
        writeDates(model, st.cols, id, f);
        writeMovedDates(model, st, moved, dates);
        return { applicable: true, changed: true, clamped: clamped, frame: f };
    }
    /**
     * 子の「開始日を親の開始日に合わせる」（which = 'start'）・「終了日を親の終了日に合わせる」（'end'）: その端だけ動かす（逆になるときは長さを
     * 保って動かす）。前のタスクの終わりより前へは行かない（行ける所まで — clamped）。後ろは押す。自分の日付を持つバー（葉・独立の親の枠）で、
     * 親にバーがあるときだけ。{ applicable, changed, clamped, next（動かした先 — 日の番号）}
     */
    function alignToParentOp(model, st, id, which, hooks) {
        var node = nodeOf(model, id);
        var psp = (node && node.parentId) ? st.spans[node.parentId] : null;
        var sp = st.spans[id];
        if (!node || !sp || !psp || (sp.summary && !sp.independent)) { return { applicable: false, changed: false, clamped: false, next: null }; }
        var len = sp.end - sp.start;
        var next;
        if (which === 'start') {
            next = { start: psp.start, end: sp.end };
            if (next.start > next.end) { next.end = next.start + len; }
        } else {
            next = { start: sp.start, end: psp.end };
            if (next.end < next.start) { next.start = next.end - len; }
        }
        var lo = earliestStart(model, st.spans, id, st.linkInfo);
        var clamped = false;
        if (lo !== null && next.start < lo) {
            clamped = true;
            if (which === 'start' && lo <= next.end) { next.start = lo; }
            else { next = { start: lo, end: lo + (next.end - next.start) }; }
        }
        if (next.start === sp.start && next.end === sp.end) { return { applicable: true, changed: false, clamped: clamped, next: next }; }
        var dates = cloneDates(st.dates);
        dates[id] = next;
        var moved = pushSuccessors(model, dates, [id], st.linkInfo, st.modes);
        beforeChange(hooks);
        materializeState(model, st, hooks);
        writeDates(model, st.cols, id, next);
        writeMovedDates(model, st, moved, dates);
        return { applicable: true, changed: true, clamped: clamped, next: next };
    }
    /**
     * 依存関係をつなぐ（from が終わったら to を始める）。輪・親と子・自分・もうある・無いノードは断る（why — checkLink）。つないだ時点で後ろが
     * 前と重なっていたら、重ならないようにずらす（足したつながりで読み直す）。{ ok, why（断ったわけ — ok なら null）, moved（ずらしたノード）}
     */
    function addLinkOp(model, st, from, to, hooks) {
        var why = checkLink(model, from, to, st.linkInfo);
        if (why) { return { ok: false, why: why, moved: [] }; }
        beforeChange(hooks);
        materializeState(model, st, hooks);
        addDep(nodeOf(model, to), from);   // 元の並びに足す（次の版の要素・今は無いノードの id は残す）
        var dates = cloneDates(st.dates);
        var moved = pushSuccessors(model, dates, [from], null, st.modes);
        writeMovedDates(model, st, moved, dates);
        return { ok: true, why: null, moved: moved };
    }
    /** 依存関係を外す（使っていないもの — 親と子のあいだ・輪の上 — も同じ）。外したら true */
    function removeLinkOp(model, from, to, hooks) {
        var node = nodeOf(model, to);
        if (!node || depsOf(model, to).indexOf(from) < 0) { return false; }
        beforeChange(hooks);
        removeDep(node, from);   // 元の並びから from だけを除く
        return true;
    }
    /**
     * バーの日付を消す（葉 — 右クリックの「日付を消す」・選んで Delete — D8）。ノードは残す。依存関係は消さない（日付の無い間は線を描かない）。
     * ガントの開始日・終了日の列が無ければ何もしない。変えたら true
     */
    function clearDatesOp(model, st, id, hooks) {
        if (!st.cols.start || !st.cols.end) { return false; }
        var node = nodeOf(model, id);
        if (!node) { return false; }
        beforeChange(hooks);
        materializeState(model, st, hooks);
        if (!node.columnValues || typeof node.columnValues !== 'object') { node.columnValues = {}; }
        node.columnValues[st.cols.start.id] = '';
        node.columnValues[st.cols.end.id] = '';
        return true;
    }
    /**
     * 使う列を替える（「使う列」— D1）。開始と終了に同じ列を選んだら入れ替える。選べるのは今ある・その役に合う形の列（開始日・終了日 = Date /
     * Date & Time、担当者 = 選択肢）と、担当者の「なし」（colId = null — 次に欄を出しても足さない）。変えたら true
     */
    function setColumnOp(model, st, role, colId, hooks) {
        if (ROLE_KEYS.indexOf(role) < 0) { return false; }
        if (role !== 'assignee' && !colId) { return false; }
        if (colId) {
            var c = columnById(model, colId);
            if (!c || !roleAccepts(role, c)) { return false; }   // まだ無い列・形の合わない列（今の割り当てのまま）
        }
        var cur = st.cols[role] ? st.cols[role].id : null;
        if (cur === colId && !st.plan.pending[role]) { return false; }
        beforeChange(hooks);
        if (!model.gantt || typeof model.gantt !== 'object' || Array.isArray(model.gantt)) { model.gantt = {}; }
        var g = model.gantt;
        var other = role === 'start' ? 'end' : (role === 'end' ? 'start' : null);
        if (other && st.cols[other] && st.cols[other].id === colId) {
            // 入れ替え: もう片方には今の列（まだ無い列だったら、もう片方は決め直し）
            if (cur && columnById(model, cur)) { g[other] = cur; } else { delete g[other]; }
        }
        g[role] = colId || null;   // 担当者の「なし」は null
        return true;
    }
    /** 今の目盛り（知らない目盛り — 次の版の 'quarter' 等 — は日として描く。値は残す） */
    function scaleOf(model) {
        return (model && model.gantt && SCALES.indexOf(model.gantt.scale) >= 0) ? model.gantt.scale : 'day';
    }
    /** 目盛り（日・週・月 — 日は書かない）。表示の設定（undo の対象にしない）。変えたら true */
    function setScaleOp(model, sc) {
        if (SCALES.indexOf(sc) < 0 || sc === scaleOf(model)) { return false; }
        if (!model.gantt || typeof model.gantt !== 'object') { model.gantt = {}; }
        if (sc === 'day') { delete model.gantt.scale; } else { model.gantt.scale = sc; }
        return true;
    }
    /** ガントチャートの欄を出す印（model.gantt.show — 出さないときは書かない）。変えたら true。列は欄を描く前に足す（prepareColumns） */
    function setShownOp(model, on, hooks) {
        on = !!on;
        var cur = !!(model.gantt && typeof model.gantt === 'object' && model.gantt.show === true);
        if (cur === on) { return false; }
        beforeChange(hooks);
        if (!model.gantt || typeof model.gantt !== 'object' || Array.isArray(model.gantt)) { model.gantt = {}; }
        if (on) { model.gantt.show = true; } else { delete model.gantt.show; }
        return true;
    }

    /**
     * 操作の正典の一覧（下の描画と操作 — 画面 — はこの表を通して呼ぶ。MCP の fractal_database も同じ表。試験は画面がこの表の関数を呼ぶことを
     * 数える）
     */
    var OPS = {
        stateOf: stateOf,
        materialize: materializeState,
        shiftRange: shiftRange,
        previewDates: previewDates,
        previewFrame: previewFrame,
        previewGroup: previewGroup,
        commitPreview: commitPreview,
        fitToChildren: fitToChildrenOp,
        makeIndependent: makeIndependentOp,
        widenFrame: widenFrameOp,
        alignToParent: alignToParentOp,
        addLink: addLinkOp,
        removeLink: removeLinkOp,
        clearDates: clearDatesOp,
        setColumn: setColumnOp,
        scaleOf: scaleOf,
        setScale: setScaleOp,
        setShown: setShownOp
    };

    // ───────────────────────────── 描画（データベースビューの表の右の欄 — spec 20261210-1832） ─────────────────────────────
    //
    // 表（outliner.js の treeEl = データベースビューの表の格子。列幅の D&D・列の追加・Tab のインデント・ノードの D&D はそのまま）を
    // このモジュールの入れ物で包み、右にガントチャートの欄を出す（D2 — 別の表は作らない）:
    //   .outliner-gantt-split（表があった場所）
    //     .outliner-gantt-toolbar（目盛り・今日・使う列）
    //     .outliner-gantt-split-main
    //       treeEl（表そのもの。欄を出している間は表が縦横にスクロールする）
    //       .outliner-gantt（欄: 境目 .outliner-gantt-splitter + 縦横にスクロールする .outliner-gantt-body + 知らせ）
    // 欄の行は表の行（outline の列のセル）を測って同じ高さ・位置に置く（D3 — 折り返し・畳む・開く・列の幅は ResizeObserver で
    // 測り直す）。縦のスクロールは表と欄でそろえる。欄を外す（destroy — データベースビュー以外を描く・欄を隠す・ファイル切替）と
    // 表を元の場所へ戻す（L-20261109-view-mode-residue-on-switch）。

    var PX_PER_DAY = { day: 28, week: 12, month: 4 };
    var HEAD_H = 44;           // 目盛りの見出しの高さ（表の見出しの行も CSS で同じ高さにする — outliner-gantt.css）
    var TICK_H = 22;           // 目盛りの下の段（日・週・月）
    var BAR_H = 18;            // バーの高さ（親のバーも同じ — D7）
    var SUMMARY_NOTCH = 6;     // 親のバーの両端の下向きの三角の幅と高さ（D7。細いバーではバーの幅の半分まで — 両端の三角が重ならない）
    var DRAG_THRESHOLD = 3;
    // 依存関係の線（D5 の改め）: ARROW_LEN = 矢じりの長さ。┗→ は後ろの頭の ARROW_LEN 手前で前のバーから降りる（矢じりが入る長さ）。
    // LINK_GAP = 使えない向き（後ろが前の頭より左）の折れ線だけが使う、前の終わりから右へ出る長さ・後ろの頭の手前で曲がる長さ
    var LINK_GAP = 12;
    var ARROW_LEN = 8;
    var MIN_LEFT_W = 160;      // 表の欄の最小の幅
    var MIN_PANE_W = 200;      // ガントチャートの欄の最小の幅
    var MAX_RANGE_DAYS = { day: 3 * 366, week: 10 * 366, month: 50 * 366 };
    var SVG_NS = 'http://www.w3.org/2000/svg';

    var S = null;              // 今の描画（model / ctx / 測った行 / 日付 / DOM）
    var _shell = null;         // 表を包んだ入れ物（欄を出している間は同じ要素 — 欄の focus・スクロールを描き直しで失わない）
    var _gesture = null;       // 押している間の操作
    var _docHandlers = null;   // 操作の間だけ document に付けるリスナー
    var _menuEl = null;        // 右クリックのメニュー（document.body の直下）
    var _menuOutside = null;
    var _menuTarget = null;    // メニューの相手 { kind: 'bar', id } / { kind: 'link', from, to }（描き直しても相手が残ればメニューも残す）
    var _toastTimer = null;
    var _leftWidth = null;     // 表の欄の幅（境目をドラッグした値。この画面を開いている間だけ覚える。null = 表の幅に合わせる）
    var _selectedLink = null;  // { from, to }
    var _refreshRaf = 0;
    var _refreshAfterGesture = false;
    var _geoDirty = false;     // 表の行・見出し・入れ物の大きさが変わった（ResizeObserver）— 次の描き直しの確認で測り直す
    var _timeDownHandled = false;   // 時間軸の pointerdown で操作を始めた（続く mousedown の既定の動き = 文字の選択・focus を止める）
    var _splitterUp = null;
    // 見ている所（欄を隠して出し直しても、md から戻っても同じ所）。ファイルごとに覚える（Notes のタブで行き来しても同じ所 —
    // 初めてのファイルは今日のあたりから）。_view = 今のファイル、_views = ほかのファイル（新しい順に VIEW_MEMORY まで）
    var _view = { key: undefined, leftDay: null, top: 0, centerDay: null, includeDay: null };
    var _views = Object.create(null);
    var _viewKeys = [];
    var VIEW_MEMORY = 32;

    function el(tag, cls) {
        var e = document.createElement(tag);
        if (cls) { e.className = cls; }
        return e;
    }
    function t(key, fallback) {
        var m = (S && S.i18n) || {};
        return (typeof m[key] === 'string' && m[key]) ? m[key] : fallback;
    }
    function monthName(m) {
        var list = String(t('outlinerGanttMonthNames', 'Jan,Feb,Mar,Apr,May,Jun,Jul,Aug,Sep,Oct,Nov,Dec')).split(',');
        return (list.length === 12 && list[m - 1]) ? list[m - 1].trim() : String(m);
    }
    function monthYearLabel(y, m) {
        return t('outlinerGanttMonthYear', '{month} {year}').replace('{month}', monthName(m)).replace('{year}', String(y));
    }
    /** 週の目盛り（その週の月曜の日付）。月と日の並びは言語に合わせる（fr / es は日/月） */
    function weekLabel(p) {
        return t('outlinerGanttWeekLabel', '{m}/{d}').replace('{m}', String(p.m)).replace('{d}', String(p.d));
    }
    function firstLine(text) {
        var s = String(text || '');
        var nl = s.indexOf('\n');
        return nl >= 0 ? s.slice(0, nl) : s;
    }
    // バーの文字・title に使う 1 行目の長さの上限（バーの文字はそれより先は見えない）。下の正規表現は閉じない [ が並ぶと文字数の
    // 2 乗の時間がかかるので、短くしてから当てる（受け取った .out の中身だけで画面が止まらない）
    var LABEL_MAX = 300;
    /** バーの文字の元: 本文の 1 行目の先頭 LABEL_MAX 文字（サロゲートペアの途中で切らない） */
    function labelSource(text) {
        var s = firstLine(text);
        if (s.length <= LABEL_MAX) { return s; }
        var cut = LABEL_MAX;
        var c = s.charCodeAt(cut - 1);
        if (c >= 0xD800 && c <= 0xDBFF) { cut--; }
        return s.slice(0, cut);
    }
    /**
     * バーに出す文字（D4）: ノードの本文の 1 行目（先頭 LABEL_MAX 文字）から、書式の印（**・*・~~・`）・リンクの [文字](URL) の URL・
     * 文字色の span を外した文字。textContent で入れる（HTML として読まない）
     */
    function labelText(text) {
        return labelFromSource(labelSource(text));
    }
    function labelFromSource(src) {
        var s = src;
        if (typeof window !== 'undefined' && window.InlineColor && window.InlineColor.stripColorSpan) {
            s = window.InlineColor.stripColorSpan(s);
        }
        s = s.replace(/!?\[([^\]]*)\]\((?:[^()\s]|\([^()]*\))*\)/g, '$1');
        if (typeof OutlinerCell !== 'undefined' && OutlinerCell.stripInlineMarkers) { s = OutlinerCell.stripInlineMarkers(s); }
        return s;
    }

    function computeRange(rows, spans, today, scale, minDays) {
        var lo = null, hi = null;
        for (var i = 0; i < rows.length; i++) {
            // 独立の親は枠と子の範囲の両方（子を畳んでいても、はみ出した所の線・赤を時間軸の外で切らない — Core.extentOf）
            var s = Core.extentOf(spans[rows[i].id]);
            if (!s) { continue; }
            if (lo === null || s.start < lo) { lo = s.start; }
            if (hi === null || s.end > hi) { hi = s.end; }
        }
        if (lo === null) { lo = today; hi = today; }
        else if (today >= lo - 366 && today <= hi + 366) { lo = Math.min(lo, today); hi = Math.max(hi, today); }   // 今日が近ければ入れる
        if (_view.includeDay !== undefined && _view.includeDay !== null) {
            lo = Math.min(lo, _view.includeDay); hi = Math.max(hi, _view.includeDay);
        }
        var pad = { day: [7, 21], week: [14, 84], month: [31, 183] }[scale];
        var start = lo - pad[0];
        var end = hi + pad[1];
        if (end - start + 1 < minDays) { end = start + minDays - 1; }
        if (end - start + 1 > MAX_RANGE_DAYS[scale]) { end = start + MAX_RANGE_DAYS[scale] - 1; }
        if (scale === 'week') { start = weekStart(start); end = weekStart(end) + 6; }
        if (scale === 'month') { start = monthStart(start); end = addMonths(end, 1) - 1; }
        return { start: start, end: end, days: end - start + 1 };
    }

    /** 新しい列の名前（今の UI の言語） */
    function columnLabels(i18n) {
        i18n = i18n || {};
        return {
            start: i18n.outlinerGanttColStart || DEFAULT_LABELS.start,
            end: i18n.outlinerGanttColEnd || DEFAULT_LABELS.end,
            assignee: i18n.outlinerGanttColAssignee || DEFAULT_LABELS.assignee
        };
    }

    // ───────────────────────────── 入れ物（表を包む・戻す） ─────────────────────────────

    function absDiff(a, b) { return Math.abs((a || 0) - (b || 0)); }

    /** 表を入れ物で包む（もう包んでいればそのまま）。表のあった場所に入れ物を置き、表を左に・欄を右に並べる */
    function ensureShell(treeEl) {
        if (_shell && _shell.treeEl === treeEl && treeEl.parentNode === _shell.main) { return _shell; }
        if (_shell) { unwrap(); }
        var home = treeEl.parentNode;
        if (!home) { return null; }
        // 外側（.outliner-scroll-content）のスクロールは止める（CSS）。今のスクロールの位置は表へ移す（だいたい同じ行が見える）
        var outerTop = home.scrollTop || 0;
        var tableTop = treeEl.offsetTop || 0;
        var split = el('div', 'outliner-gantt-split');
        var bar = el('div', 'outliner-gantt-toolbar');
        var main = el('div', 'outliner-gantt-split-main');
        var pane = el('div', 'outliner-gantt');
        pane.tabIndex = 0;
        var splitter = el('div', 'outliner-gantt-splitter');
        var body = el('div', 'outliner-gantt-body');
        var toast = el('div', 'outliner-gantt-toast');
        toast.setAttribute('role', 'status');
        toast.setAttribute('aria-live', 'polite');
        pane.appendChild(splitter);
        pane.appendChild(body);
        pane.appendChild(toast);
        home.insertBefore(split, treeEl);
        split.appendChild(bar);
        split.appendChild(main);
        main.appendChild(treeEl);
        main.appendChild(pane);
        if (home.scrollTop) { home.scrollTop = 0; }
        if (home.scrollLeft) { home.scrollLeft = 0; }
        var sh = {
            treeEl: treeEl, home: home, split: split, bar: bar, main: main, pane: pane, splitter: splitter, body: body, toast: toast,
            justWrapped: true, ro: null, observed: [], toolbarBuilt: false
        };
        sh.onTreeScroll = function () {
            if (_shell !== sh) { return; }
            if (absDiff(body.scrollTop, treeEl.scrollTop) > 0.5) { body.scrollTop = treeEl.scrollTop; }
            rememberScroll();
        };
        sh.onBodyScroll = function () {
            if (_shell !== sh) { return; }
            if (absDiff(treeEl.scrollTop, body.scrollTop) > 0.5) { treeEl.scrollTop = body.scrollTop; }
            rememberScroll();
        };
        treeEl.addEventListener('scroll', sh.onTreeScroll);
        body.addEventListener('scroll', sh.onBodyScroll);
        pane.addEventListener('keydown', onRootKeydown);
        pane.addEventListener('dragstart', function (e) { e.preventDefault(); });   // リンク・画像の native の D&D を始めない
        // 「使う列」の面は、その外を押したら閉じる（入れ物の中だけを見る — document にリスナーを残さない）
        split.addEventListener('pointerdown', function (e) {
            var panel = split.querySelector('.outliner-gantt-colmap');
            if (panel && !panel.contains(e.target) && !(e.target.closest && e.target.closest('.outliner-gantt-columns-btn'))) {
                panel.parentNode.removeChild(panel);
            }
        }, true);
        splitter.addEventListener('pointerdown', onSplitterDown);
        if (typeof ResizeObserver === 'function') {
            // 大きさが変わった（行の折り返し・subtext の全文 ⇄ 1 行・列の幅・ウィンドウの幅）: 次の画面の更新で測り直す
            sh.ro = new ResizeObserver(function () { _geoDirty = true; requestRefresh(); });
            sh.ro.observe(split);
            sh.ro.observe(body);
        }
        _shell = sh;
        // 表の位置: 外側で見ていた所のあたり（表の上の見出しの分を引く）
        var top = Math.max(0, outerTop - tableTop);
        if (top) { treeEl.scrollTop = top; }
        return sh;
    }

    /** 表を元の場所へ戻し、入れ物を外す（destroy から） */
    function unwrap() {
        var sh = _shell;
        _shell = null;
        if (!sh) { return; }
        sh.treeEl.removeEventListener('scroll', sh.onTreeScroll);
        sh.body.removeEventListener('scroll', sh.onBodyScroll);
        if (sh.ro) { try { sh.ro.disconnect(); } catch (e) { /* noop */ } sh.ro = null; }
        var top = sh.treeEl.scrollTop || 0;
        var parent = sh.split.parentNode;
        if (parent) {
            parent.insertBefore(sh.treeEl, sh.split);
            parent.removeChild(sh.split);
            // 外側のスクロールへ戻す（だいたい同じ行が見える）。外側がスクロールの入れ物のときだけ（overflow: hidden の入れ物を
            // 動かすと、上の見出しの行が見えなくなる）
            var ov = '';
            try { ov = getComputedStyle(parent).overflowY; } catch (e3) { /* noop */ }
            if (top && (ov === 'auto' || ov === 'scroll')) {
                try { parent.scrollTop = top + (sh.treeEl.offsetTop || 0); } catch (e2) { /* noop */ }
            }
        } else if (sh.treeEl.parentNode === sh.main && sh.home) {
            sh.home.appendChild(sh.treeEl);
        }
        sh.treeEl.scrollTop = 0;
        sh.treeEl.scrollLeft = 0;
    }

    /** 測る対象（表の見出し・行のセル）を付け直す（行が替わったら — 描くたび） */
    function observeTable() {
        var sh = _shell;
        if (!sh || !sh.ro) { return; }
        for (var i = 0; i < sh.observed.length; i++) { try { sh.ro.unobserve(sh.observed[i]); } catch (e) { /* noop */ } }
        sh.observed = [];
        var list = (S.ctx.tableRows ? S.ctx.tableRows() : []).map(function (r) { return r.el; });
        var head = S.ctx.tableHeader ? S.ctx.tableHeader() : null;
        if (head) { list.push(head); }
        for (var k = 0; k < list.length; k++) { sh.ro.observe(list[k]); sh.observed.push(list[k]); }
    }

    // ───────────────────────────── 測る ─────────────────────────────

    /**
     * 表の行の位置と高さ（表の中身の上端から。見出しの行を含む座標 — 欄の中身も同じ座標で描くので、縦のスクロールが同じ値ならそろう）
     */
    function measureTable() {
        var tEl = S.treeEl;
        var head = S.ctx.tableHeader ? S.ctx.tableHeader() : null;
        var headerH = head ? head.getBoundingClientRect().height : HEAD_H;
        var tr = tEl.getBoundingClientRect();
        var origin = tr.top + tEl.clientTop - tEl.scrollTop;
        var list = S.ctx.tableRows ? S.ctx.tableRows() : [];
        var rows = [];
        for (var i = 0; i < list.length; i++) {
            var r = list[i].el.getBoundingClientRect();
            rows.push({ id: list[i].id, top: Math.round((r.top - origin) * 100) / 100, height: Math.max(1, Math.round(r.height * 100) / 100) });
        }
        if (!headerH) { headerH = HEAD_H; }
        return { headerH: headerH, rows: rows, contentH: Math.max(tEl.scrollHeight, tEl.clientHeight, headerH) };
    }

    /**
     * 欄を作り直すかを決める印: 行の並び・欄に関わる値（日付・依存関係・担当者・済み・親子）・設定・今日。行の位置と高さ
     * （geoSignature — 変われば relayout で置き直す）とバーの文字（refreshLabels — 変わったバーの文字だけ書き換える）は別に比べる
     * （表で 1 文字打つ・行を選ぶ・折り返すたびに欄を作り直さない）
     */
    function dataSignature(model, rowIds) {
        var parts = [todayDay(), JSON.stringify(model.gantt || null)];
        var plan = planColumns(model, { labels: columnLabels(S.i18n) });
        var ids = [plan.start && plan.start.id, plan.end && plan.end.id, plan.assignee && plan.assignee.id];
        parts.push(ids.join(','));
        if (plan.assignee) { parts.push(JSON.stringify(plan.assignee.options || [])); }
        parts.push(rowIds.join(','));
        var dcols = { start: plan.start, end: plan.end };
        // 親の状態は正典（Core.parentModes — 描く render と同じ列・同じ決まり。写しを作らない — L-20261027-mcp-mirror-drift）
        var modes = (dcols.start && dcols.end) ? parentModes(model, collectOwnDates(model, dcols), dcols) : dict();
        for (var id in model.nodes) {
            if (!has(model.nodes, id)) { continue; }
            var n = model.nodes[id];
            var cv = (n && n.columnValues) || {};
            // 自動の親（spec 20261211-1109 D1）の自分の値は描くのに使わない（子から計算する）。保存のときの書き直し（印・子の最初〜
            // 最後）では状態が変わらないので、その書き直しで欄を作り直さない
            var autoParent = modes[id] === 'auto';
            parts.push(id, n && n.parentId, n && Array.isArray(n.children) ? n.children.join(',') : '', n && n.checked,
                autoParent ? '\u0002A' : (ids[0] ? cv[ids[0]] : ''), autoParent ? '' : (ids[1] ? cv[ids[1]] : ''),
                ids[2] ? JSON.stringify(cv[ids[2]] || null) : '', JSON.stringify(rawDeps(n)));
        }
        return parts.join('\u0001');
    }
    /** 行の位置と高さ・見出しの高さ・中身の高さの印 */
    function geoSignature(geo) {
        var parts = [geo.headerH, geo.contentH];
        for (var i = 0; i < geo.rows.length; i++) { parts.push(geo.rows[i].top, geo.rows[i].height); }
        return parts.join(',');
    }
    function rowIdsOf(list) {
        var out = [];
        for (var i = 0; i < list.length; i++) { out.push(list[i].id); }
        return out;
    }

    /**
     * 描くファイルが変わったら、今のファイルの見ている所を覚えて、そのファイルで覚えた所（無ければ今日のあたり・一番上）にする。
     * 変わったら true
     */
    function switchView(key) {
        if (_view.key === key) { return false; }
        if (_view.key !== undefined) { storeView(_view); }
        var saved = (key !== undefined) ? _views[String(key)] : null;
        _view = {
            key: key, leftDay: saved ? saved.leftDay : null, top: saved ? saved.top : 0, tableLeft: saved ? saved.tableLeft : 0,
            centerDay: null, includeDay: saved ? saved.includeDay : null
        };
        _selectedLink = null;
        return true;
    }
    function storeView(v) {
        var k = String(v.key);
        _views[k] = { leftDay: v.leftDay, top: v.top || 0, tableLeft: v.tableLeft || 0, includeDay: v.includeDay };
        var at = _viewKeys.indexOf(k);
        if (at >= 0) { _viewKeys.splice(at, 1); }
        _viewKeys.push(k);
        while (_viewKeys.length > VIEW_MEMORY) { delete _views[_viewKeys.shift()]; }
    }

    // ───────────────────────────── 描く ─────────────────────────────

    /**
     * 描く（outliner.js の renderTableMode が表を描いたあと — 毎回）。表を包んで（初めてなら）右に欄を描く。
     * 描くだけでは model を書き換えない（列を足すのは renderTableMode の前の prepareColumns・日付を書く操作）。
     * ctx = { i18n, fileKey, getModel, getFocusedNodeId, setFocusedNodeId, tableRows, tableHeader, pushUndo, scheduleSync,
     *         markEditing, rerender, ensureOutlineColumn, editRow }
     */
    function render(model, treeEl, ctx) {
        endGesture(true);
        cancelRefresh();
        ctx = ctx || {};
        var newFile = switchView(ctx.fileKey);
        var sh = ensureShell(treeEl);
        if (!sh) { closeMenu(); S = null; return; }
        // 欄を出した（入れ物を今作った）ときは、外側で見ていた縦の位置を表へ移したまま（ensureShell）。欄を出したまま別のファイルに
        // 替わったときは、そのファイルで覚えた所（初めては一番上・左の端）— 前のファイルの位置を持ち込まない（Notes のタブは
        // このあと、タブが覚えた表の位置に戻す — getMainScrollEl）
        var justWrapped = sh.justWrapped;
        sh.justWrapped = false;
        if (newFile && !justWrapped) {
            if (absDiff(treeEl.scrollTop, _view.top) > 0.5) { treeEl.scrollTop = _view.top || 0; }
            if (absDiff(treeEl.scrollLeft, _view.tableLeft) > 0.5) { treeEl.scrollLeft = _view.tableLeft || 0; }
        }
        S = {
            model: model, treeEl: treeEl, ctx: ctx, i18n: ctx.i18n || {}, els: { shell: sh, pane: sh.pane, body: sh.body, toast: sh.toast },
            rows: [], rowIndex: dict(), headerH: HEAD_H, contentH: HEAD_H, range: null, pendingShow: false, dataSig: null, geoSig: null,
            justWrapped: justWrapped,
            // バーの文字（id → 元の 1 行目・外した文字）、行の帯・バーの要素（id → [要素] — 選んだ色・文字だけを付け替える）、
            // 線の要素（つながりごと）。paint はこれを使い回して変わった所だけ書く
            labelSrc: dict(), labels: dict(), laneEls: dict(), barEls: dict(), linkMap: null, paintedSpans: null
        };
        // 列の割り当て・自分の日付・親の状態（自動・独立 — spec 20261211-1109 D1。描くのと同じ列で）・バー・依存関係は、操作が使うのと同じ正典
        // （stateOf — MCP の fractal_database も同じ — spec 20261215-2351-mcp-database-gantt D1）
        var st = OPS.stateOf(model, { labels: columnLabels(S.i18n) });
        S.plan = st.plan;
        S.cols = st.cols;
        S.scale = OPS.scaleOf(model);   // 知らない目盛りは日で描く（値は残す）
        S.px = PX_PER_DAY[S.scale];
        S.dates = st.dates;
        S.modes = st.modes;
        S.spans = st.spans;
        S.today = todayDay();
        S.linkInfo = st.linkInfo;
        sh.pane.setAttribute('data-scale', S.scale);
        applyLeftWidth();
        ensureToolbar();
        if (!sh.main.clientWidth) {
            // 隠れている（Notes で md / キャンバスを出している）: 測れないので、見えたら描き直す（ResizeObserver → requestRefresh）。
            // 見張り直す: 隠れてから同じ画面の更新のうちに見えると、大きさは前に知らせた値と同じで知らせが来ない（見張り始めは
            // 大きさ 0 から数えるので、見えたら必ず来る）
            S.pendingShow = true;
            closeMenu();
            sh.body.innerHTML = '';
            if (sh.ro) {
                try { sh.ro.unobserve(sh.split); sh.ro.observe(sh.split); } catch (e) { /* noop */ }
            }
            return;
        }
        var geo = measureTable();
        S.headerH = geo.headerH;
        S.contentH = geo.contentH;
        S.rows = geo.rows;
        S.rows.forEach(function (r, i) { if (!has(S.rowIndex, r.id)) { S.rowIndex[r.id] = i; } });
        var fid = ctx.getFocusedNodeId ? ctx.getFocusedNodeId() : null;
        S.selectedId = (fid && has(S.rowIndex, fid)) ? fid : null;
        if (_selectedLink && !(has(S.rowIndex, _selectedLink.from) && has(S.rowIndex, _selectedLink.to)
            && depsOf(model, _selectedLink.to).indexOf(_selectedLink.from) >= 0)) {
            _selectedLink = null;
        }
        var avail = Math.max(MIN_PANE_W, sh.body.clientWidth || 0);
        S.range = computeRange(S.rows, S.spans, S.today, S.scale, Math.ceil(avail / S.px) + 1);
        buildCanvas();
        paint(S.dates);
        restoreScroll();
        observeTable();
        S.dataSig = dataSignature(model, rowIdsOf(S.rows));
        S.geoSig = geoSignature(geo);
        _geoDirty = false;
        // 右クリックのメニュー・「使う列」の面は、描き直しても相手が残っていれば残す（外の変更・行の高さの変化で閉じない）
        if (_menuEl && !menuTargetAlive()) { closeMenu(); }
        refreshColumnsPanel();
    }

    /**
     * 次の画面の更新で、欄を表に合わせる（表のセルの編集・折り返し・幅の変化 — outliner.js の scheduleSyncToHost と observer）。
     * 変わった分だけ直す: 行の並び・欄に関わる値 → 作り直す（render）/ 行の位置と高さ → 置き直す（relayout）/ 文字 → そのバーの文字だけ
     */
    function requestRefresh() {
        if (!S || _refreshRaf) { return; }
        if (typeof requestAnimationFrame !== 'function') { refreshNow(); return; }
        _refreshRaf = requestAnimationFrame(function () { _refreshRaf = 0; refreshNow(); });
    }
    function cancelRefresh() {
        if (_refreshRaf) { try { cancelAnimationFrame(_refreshRaf); } catch (e) { /* noop */ } _refreshRaf = 0; }
    }
    function refreshNow() {
        if (!S || !_shell) { return; }
        if (_gesture) { _refreshAfterGesture = true; return; }   // ドラッグの途中は描き直さない（離してから）
        var model = (S.ctx.getModel && S.ctx.getModel()) || S.model;
        if (!model) { return; }
        if (S.pendingShow || model !== S.model) { render(model, S.treeEl, S.ctx); return; }
        if (!_shell.main.clientWidth) { return; }
        // 表の欄の幅（境目を動かしていなければ列の幅の合計 — 列の幅の D&D・列を足す・ウィンドウの幅にすぐ合わせる）
        applyLeftWidth();
        var list = S.ctx.tableRows ? S.ctx.tableRows() : [];
        if (dataSignature(model, rowIdsOf(list)) !== S.dataSig) { render(model, S.treeEl, S.ctx); return; }
        // 時間軸が欄の幅に足りなくなった（欄を広げた・見えるようになった）
        if (S.range && S.range.days * S.px < _shell.body.clientWidth) { render(model, S.treeEl, S.ctx); return; }
        if (_geoDirty) {
            _geoDirty = false;
            var geo = measureTable();
            if (absDiff(geo.headerH, S.headerH) > 0.5) { render(model, S.treeEl, S.ctx); return; }   // 目盛りの見出しの高さから作り直す
            if (geoSignature(geo) !== S.geoSig) { relayout(geo); }
        }
        refreshLabels();
    }

    /**
     * 行の位置と高さだけが変わった（折り返し・subtext の全文 ⇄ 1 行・列の幅 — 行の並びと値は同じ）: 行の帯・バー・線を置き直す。
     * 欄の中身（目盛り・格子）は作り直さず、右クリックのメニュー・「使う列」の面・選んだ行はそのまま
     */
    function relayout(geo) {
        var old = S.rows;
        S.contentH = geo.contentH;
        S.rows = geo.rows;   // 同じ id が同じ順（dataSignature が同じ）なので rowIndex はそのまま
        var hpx = S.contentH + 'px';
        S.els.canvas.style.height = hpx;
        S.els.time.style.height = hpx;
        S.els.time.style.setProperty('--outliner-gantt-h', hpx);
        S.els.svg.setAttribute('height', String(Math.max(1, S.contentH)));
        if (S.els.todayLine) { S.els.todayLine.style.height = Math.max(0, S.contentH - S.headerH) + 'px'; }
        // 行の帯は、位置・高さが変わった行だけ直す。バーと線は paint が前の要素を使い回し、縦の位置・形が変わった所だけ書く
        for (var i = 0; i < S.rows.length; i++) {
            var row = S.rows[i];
            var was = old[i];
            if (was && was.top === row.top && was.height === row.height) { continue; }
            var lane = S.els.lanes[i];
            if (lane) {
                lane.style.top = row.top + 'px';
                lane.style.height = row.height + 'px';
            }
        }
        paint(S.dates);
        // 縦のスクロールは表の scroll のイベントでそろう（ここで scrollTop を読むと、直したばかりの欄をその場で組み直させて重い）
        S.geoSig = geoSignature(geo);
    }

    /** 本文が変わった行のバーの文字と title だけを書き換える（表で打った名前 — 欄は作り直さない） */
    function refreshLabels() {
        for (var i = 0; i < S.rows.length; i++) {
            var id = S.rows[i].id;
            var n = nodeOf(S.model, id);
            var src = labelSource(n && n.text);
            if (S.labelSrc[id] === src) { continue; }
            S.labelSrc[id] = src;
            S.labels[id] = labelFromSource(src);
            var bars = S.barEls[id] || [];
            for (var k = 0; k < bars.length; k++) {
                var g = bars[k].__g;
                if (g.label !== S.labels[id]) { g.name.textContent = S.labels[id]; g.label = S.labels[id]; }
                var sp = S.paintedSpans && S.paintedSpans[id];
                var title = sp ? barTitle(id, sp) : null;
                if (title !== null && g.title !== title) { bars[k].title = title; g.title = title; }
            }
        }
    }
    /** バーの文字（id ごとに 1 回だけ作る — title と中の文字で使い回す） */
    function labelOf(id) {
        var n = nodeOf(S.model, id);
        var src = labelSource(n && n.text);
        if (S.labelSrc[id] !== src) {
            S.labelSrc[id] = src;
            S.labels[id] = labelFromSource(src);
        }
        return S.labels[id];
    }
    function barTitle(id, sp) {
        var s = labelOf(id) + '  ' + formatDay(sp.start) + ' – ' + formatDay(sp.end);
        if (!sp.summary) { return s; }
        // 親のバー（spec 20261211-1109 D2 / D3）: 自動か独立か・動かし方（Option はここで案内する近道）
        s += '  (' + (sp.independent ? t('outlinerGanttIndependentHint', 'its own dates') : t('outlinerGanttSummaryHint', 'set from its children')) + ')';
        return s + '\n' + t('outlinerGanttParentDragHint', 'Drag: move it with its children · drag an end: set its own dates · Option (Alt) + drag: move only this bar');
    }

    /** 表の欄の幅（境目のドラッグ — 無ければ表の幅に合わせ、入れ物の 6 割まで）。欄の最小の幅を残す */
    function applyLeftWidth() {
        var sh = _shell;
        if (!sh) { return; }
        var total = sh.split.clientWidth || 0;
        var w = _leftWidth;
        if (w === null || w === undefined) {
            var natural = 0;
            // 隠した列（DB リンク列の「表示しない」— spec 20261211-1033 D3）は表に描かないので数えない
            ((S && S.model && S.model.columns) || []).forEach(function (c) { natural += (c && typeof c.width === 'number' && !(c.type === 'dblink' && c.hidden)) ? c.width : 0; });
            // 表の縦のスクロールバーの分も（表の幅ちょうどにすると横のスクロールが出る）
            if (S && S.treeEl) { natural += Math.max(0, (S.treeEl.offsetWidth || 0) - (S.treeEl.clientWidth || 0)) + 1; }
            if (!natural) { natural = 480; }
            w = Math.min(natural, Math.max(MIN_LEFT_W, Math.round(total * 0.6)));
        }
        if (total) { w = Math.min(w, Math.max(MIN_LEFT_W, total - MIN_PANE_W)); }
        w = Math.max(MIN_LEFT_W, Math.round(w));
        if (sh.leftW === w) { return; }
        sh.split.style.setProperty('--outliner-gantt-left-w', w + 'px');
        sh.leftW = w;
    }

    /**
     * 目盛り・今日・使う列のボタン。入れ物ごとに 1 回だけ作り、描くたびには今の目盛りの印だけを付け替える（作り直すと、開いている
     * 「使う列」の面の位置・押しているボタンを失う）
     */
    function ensureToolbar() {
        var sh = _shell;
        if (!sh.toolbarBuilt) {
            sh.toolbarBuilt = true;
            buildToolbar();
        }
        var btns = sh.bar.querySelectorAll('.outliner-gantt-scale-btn');
        for (var i = 0; i < btns.length; i++) {
            var on = btns[i].getAttribute('data-scale') === S.scale;
            btns[i].classList.toggle('is-active', on);
            btns[i].setAttribute('aria-pressed', on ? 'true' : 'false');
        }
    }
    function buildToolbar() {
        var sh = _shell;
        var tb = sh.bar;
        tb.innerHTML = '';
        var seg = el('div', 'outliner-gantt-scale');
        seg.setAttribute('role', 'group');
        var scaleLabels = {
            day: t('outlinerGanttScaleDay', 'Day'),
            week: t('outlinerGanttScaleWeek', 'Week'),
            month: t('outlinerGanttScaleMonth', 'Month')
        };
        SCALES.forEach(function (sc) {
            var b = el('button', 'outliner-gantt-scale-btn' + (sc === S.scale ? ' is-active' : ''));
            b.type = 'button';
            b.setAttribute('data-scale', sc);
            b.setAttribute('aria-pressed', sc === S.scale ? 'true' : 'false');
            b.textContent = scaleLabels[sc];
            b.addEventListener('click', function () { setScale(sc); });
            seg.appendChild(b);
        });
        tb.appendChild(seg);
        var todayBtn = el('button', 'outliner-gantt-tool-btn outliner-gantt-today-btn');
        todayBtn.type = 'button';
        todayBtn.textContent = t('outlinerGanttToday', 'Today');
        todayBtn.addEventListener('click', function () { scrollToDay(S.today, true); });
        tb.appendChild(todayBtn);
        var colsBtn = el('button', 'outliner-gantt-tool-btn outliner-gantt-columns-btn');
        colsBtn.type = 'button';
        colsBtn.textContent = t('outlinerGanttColumns', 'Columns');
        colsBtn.setAttribute('aria-haspopup', 'dialog');
        colsBtn.addEventListener('click', function () { toggleColumnsPanel(); });
        tb.appendChild(colsBtn);
    }

    function buildCanvas() {
        var body = S.els.body;
        var timeW = S.range.days * S.px;
        body.innerHTML = '';
        var canvas = el('div', 'outliner-gantt-canvas');
        canvas.style.width = timeW + 'px';
        canvas.style.height = S.contentH + 'px';
        // ── 時間軸（表の中身と同じ座標: 上端 = 表の見出しの上端。行の帯・バー・線は表の行と同じ y） ──
        var time = el('div', 'outliner-gantt-time');
        time.style.width = timeW + 'px';
        time.style.height = S.contentH + 'px';
        time.style.setProperty('--outliner-gantt-w', timeW + 'px');   // 線・行の帯の幅と高さ（入れ物は大きさ 0 の層）
        time.style.setProperty('--outliner-gantt-h', S.contentH + 'px');
        var grid = el('div', 'outliner-gantt-grid');
        buildGrid(grid);
        time.appendChild(grid);
        var lanes = el('div', 'outliner-gantt-lanes');
        var laneEls = [];
        S.rows.forEach(function (r) {
            var lane = el('div', 'outliner-gantt-lane');
            lane.setAttribute('data-gantt-id', r.id);
            lane.style.top = r.top + 'px';
            lane.style.height = r.height + 'px';
            lanes.appendChild(lane);
            laneEls.push(lane);
            (S.laneEls[r.id] || (S.laneEls[r.id] = [])).push(lane);
        });
        time.appendChild(lanes);
        S.els.todayLine = null;
        if (S.today >= S.range.start && S.today <= S.range.end) {
            var todayLine = el('div', 'outliner-gantt-today');
            todayLine.style.left = (xOf(S.today) + Math.floor(S.px / 2) - 1) + 'px';
            todayLine.style.top = S.headerH + 'px';
            todayLine.style.height = Math.max(0, S.contentH - S.headerH) + 'px';
            todayLine.title = t('outlinerGanttToday', 'Today') + ' ' + formatDay(S.today);
            time.appendChild(todayLine);
            S.els.todayLine = todayLine;
        }
        var svg = document.createElementNS(SVG_NS, 'svg');
        svg.setAttribute('class', 'outliner-gantt-links');
        svg.setAttribute('width', String(timeW));
        svg.setAttribute('height', String(Math.max(1, S.contentH)));
        var defs = document.createElementNS(SVG_NS, 'defs');
        // 矢じりは線の太さで大きさを変えない（userSpaceOnUse）。先端 = 線の終わり（後ろのバーの左端）
        var marker = function (id, cls) {
            return '<marker id="' + id + '" viewBox="0 0 8 8" refX="8" refY="4" markerUnits="userSpaceOnUse" markerWidth="' + ARROW_LEN
                + '" markerHeight="' + ARROW_LEN + '" orient="auto">' + '<path class="outliner-gantt-arrowhead' + cls + '" d="M0,0 L8,4 L0,8 z"/></marker>';
        };
        defs.innerHTML = marker('outliner-gantt-arrowhead', '') + marker('outliner-gantt-arrowhead-selected', ' is-selected')
            + marker('outliner-gantt-arrowhead-invalid', ' is-invalid');
        svg.appendChild(defs);
        var linksG = document.createElementNS(SVG_NS, 'g');
        svg.appendChild(linksG);
        time.appendChild(svg);
        var bars = el('div', 'outliner-gantt-bars');
        time.appendChild(bars);
        time.addEventListener('pointerdown', onTimePointerDown);
        // 文字の選択・focus の移動を止めるのは、続く mousedown で（pointerdown で止めると互換の mousedown が出ず、document の
        // mousedown で外側の押下を見て閉じる表の列のメニュー・一覧などが、欄を押しても閉じない）
        time.addEventListener('mousedown', function (e) {
            if (_timeDownHandled) { _timeDownHandled = false; e.preventDefault(); }
        });
        time.addEventListener('contextmenu', onTimeContextMenu);
        canvas.appendChild(time);
        // ── 見出し（目盛り。表の見出しの行と同じ高さ・縦のスクロールで上に残る） ──
        var head = el('div', 'outliner-gantt-head');
        head.style.width = timeW + 'px';
        head.style.height = S.headerH + 'px';
        buildScaleHeader(head);
        canvas.appendChild(head);
        if (!S.rows.length) {
            var empty = el('div', 'outliner-gantt-empty');
            empty.textContent = t('outlinerNoItems', 'No items yet');
            empty.style.top = S.headerH + 'px';
            canvas.appendChild(empty);
        }
        body.appendChild(canvas);
        S.els.canvas = canvas;
        S.els.head = head;
        S.els.time = time;
        S.els.bars = bars;
        S.els.links = linksG;
        S.els.svg = svg;
        S.els.lanes = laneEls;
    }

    function xOf(day) { return (day - S.range.start) * S.px; }

    function buildScaleHeader(headEl) {
        var r = S.range, px = S.px;
        var topH = Math.max(TICK_H, S.headerH - TICK_H);
        var top = function (label, from, to) {
            var c = el('div', 'outliner-gantt-tick-top');
            c.style.left = xOf(from) + 'px';
            c.style.width = ((to - from + 1) * px) + 'px';
            c.style.height = topH + 'px';
            c.style.lineHeight = topH + 'px';
            // 月（年）の名前は、その月が見えている間は欄の左端に残す
            var lab = el('span', 'outliner-gantt-tick-label');
            lab.textContent = label;
            c.appendChild(lab);
            headEl.appendChild(c);
        };
        var bottom = function (label, from, to, extra) {
            var c = el('div', 'outliner-gantt-tick' + (extra || ''));
            c.style.left = xOf(from) + 'px';
            c.style.width = ((to - from + 1) * px) + 'px';
            c.style.top = topH + 'px';
            c.textContent = label;
            c.setAttribute('data-day', formatDay(from));
            headEl.appendChild(c);
        };
        var d, p, next;
        if (S.scale === 'month') {
            // 上 = 年、下 = 月
            for (d = r.start; d <= r.end; d = next) {
                p = ymdOf(d);
                next = Math.min(dayFromYMD(p.y + 1, 1, 1), r.end + 1);
                top(String(p.y), d, next - 1);
            }
            for (d = r.start; d <= r.end; d = next) {
                p = ymdOf(d);
                next = Math.min(addMonths(d, 1), r.end + 1);
                bottom(monthName(p.m), d, next - 1, (S.today >= d && S.today < next) ? ' is-today' : '');
            }
            return;
        }
        // 上 = 月（日・週）
        for (d = r.start; d <= r.end; d = next) {
            p = ymdOf(d);
            next = Math.min(addMonths(d, 1), r.end + 1);
            top(monthYearLabel(p.y, p.m), d, next - 1);
        }
        if (S.scale === 'week') {
            for (d = r.start; d <= r.end; d += 7) {
                p = ymdOf(d);
                bottom(weekLabel(p), d, Math.min(d + 6, r.end), (S.today >= d && S.today < d + 7) ? ' is-today' : '');
            }
            return;
        }
        for (d = r.start; d <= r.end; d++) {
            p = ymdOf(d);
            var cls = ((p.wd === 0 || p.wd === 6) ? ' is-weekend' : '') + (d === S.today ? ' is-today' : '');
            bottom(String(p.d), d, d, cls);
        }
    }

    function buildGrid(grid) {
        var r = S.range, d, next;
        var line = function (day, strong) {
            var g = el('div', 'outliner-gantt-gridline' + (strong ? ' is-strong' : ''));
            g.style.left = xOf(day) + 'px';
            grid.appendChild(g);
        };
        if (S.scale === 'day') {
            for (d = r.start; d <= r.end; d++) {
                var p = ymdOf(d);
                if (p.wd === 6 || p.wd === 0) {
                    var w = el('div', 'outliner-gantt-weekend');
                    w.style.left = xOf(d) + 'px';
                    w.style.width = S.px + 'px';
                    grid.appendChild(w);
                }
                line(d, p.d === 1);
            }
            return;
        }
        if (S.scale === 'week') {
            for (d = r.start; d <= r.end; d += 7) { line(d, ymdOf(d).d <= 7); }
            return;
        }
        for (d = r.start; d <= r.end; d = next) {
            next = addMonths(d, 1);
            line(d, ymdOf(d).m === 1);
        }
    }

    function assigneeOptions(node) {
        var col = S.cols.assignee;
        if (!col || !node || !node.columnValues) { return []; }
        var ids = node.columnValues[col.id];
        if (!Array.isArray(ids)) { return []; }
        var out = [];
        ids.forEach(function (id) {
            for (var i = 0; i < (col.options || []).length; i++) {
                if (col.options[i] && col.options[i].id === id) { out.push(col.options[i]); return; }
            }
        });
        return out;
    }

    /** バーの要素（中の文字・両端・つなぐ取っ手）。位置・印・文字は updateBar。親のバーも端で伸ばせる（spec 20261211-1109 D3） */
    function createBar(id, summary) {
        var bar = el('div', 'outliner-gantt-bar ' + (summary ? 'is-summary' : 'is-task'));
        bar.setAttribute('data-gantt-id', id);
        // D4: ノードの文字をバーの中に（入りきらなければバーの右へはみ出す）。担当者はそのあとに。どちらも textContent
        var lab = el('span', 'outliner-gantt-bar-label');
        var name = el('span', 'outliner-gantt-bar-text');
        lab.appendChild(name);
        bar.appendChild(lab);
        bar.appendChild(el('div', 'outliner-gantt-bar-edge is-start'));
        bar.appendChild(el('div', 'outliner-gantt-bar-edge is-end'));
        var handle = el('div', 'outliner-gantt-link-handle');
        handle.title = t('outlinerGanttLinkHint', 'Drag to another bar: when this one finishes, that one starts');
        bar.appendChild(handle);
        bar.__g = { summary: !!summary, lab: lab, name: name, who: null, pin: null, kids: null, warn: null };
        return bar;
    }
    /**
     * バーの箱（時間軸の座標。行の真ん中に BAR_H — 親のバーも同じ高さ — D7）。依存関係の線（linkPath）もこの箱の辺から出す
     * （描いたバーと線の出る所が食い違わない）
     */
    function barBox(sp, row) {
        var left = xOf(sp.start);
        var width = Math.max(2, (sp.end - sp.start + 1) * S.px);
        var top = row.top + (row.height - BAR_H) / 2;
        return { left: left, width: width, right: left + width, top: top, bottom: top + BAR_H };
    }
    /** 要素の style の値を、変わったときだけ書く（g = バーの覚え書き・key = 覚える名前） */
    function setStyle(g, key, elm, prop, v) {
        if (g[key] !== v) { elm.style[prop] = v; g[key] = v; }
    }
    /**
     * 独立の親の印（spec 20261211-1109 D2）: 📌（文字の頭）・子の範囲（子の最初〜最後 — バーの下の辺に沿った細い線。枠からはみ出した
     * 所は前・後ろとも赤）・はみ出しがあればバーの右に ⚠（押すとメニュー）。独立でなければ外す
     */
    function updateFrameMarks(bar, id, sp, box) {
        var g = bar.__g;
        var indep = !!sp.independent;
        if (g.indep !== indep) { bar.classList.toggle('is-independent', indep); g.indep = indep; }
        if (indep && !g.pin) {
            g.pin = el('span', 'outliner-gantt-bar-pin');
            g.pin.textContent = '\uD83D\uDCCC';
            g.pin.setAttribute('aria-hidden', 'true');
            g.lab.insertBefore(g.pin, g.name);
        } else if (!indep && g.pin) {
            g.lab.removeChild(g.pin);
            g.pin = null;
        }
        var cs = indep ? sp.childSpan : null;
        if (cs) {
            if (!g.kids) {
                g.kids = el('div', 'outliner-gantt-kids');
                g.kidsBefore = el('div', 'outliner-gantt-kids-over is-before');
                g.kidsAfter = el('div', 'outliner-gantt-kids-over is-after');
                g.kids.appendChild(g.kidsBefore);
                g.kids.appendChild(g.kidsAfter);
                bar.appendChild(g.kids);
                g.kl = g.kw = g.kb = g.ka = null;
            }
            setStyle(g, 'kl', g.kids, 'left', (xOf(cs.start) - box.left) + 'px');
            setStyle(g, 'kw', g.kids, 'width', ((cs.end - cs.start + 1) * S.px) + 'px');
            setStyle(g, 'kb', g.kidsBefore, 'width', (Math.max(0, sp.start - cs.start) * S.px) + 'px');
            setStyle(g, 'ka', g.kidsAfter, 'width', (Math.max(0, cs.end - sp.end) * S.px) + 'px');
            var ds = formatDay(cs.start), de = formatDay(cs.end);
            if (g.kds !== ds) { g.kids.setAttribute('data-start', ds); g.kds = ds; }
            if (g.kde !== de) { g.kids.setAttribute('data-end', de); g.kde = de; }
        } else if (g.kids) {
            bar.removeChild(g.kids);
            g.kids = g.kidsBefore = g.kidsAfter = null;
            g.kds = g.kde = null;
        }
        var over = overflowDays(sp);
        if (over > 0) {
            if (!g.warn) {
                g.warn = el('span', 'outliner-gantt-warn');
                g.warn.setAttribute('data-gantt-id', id);
                g.warn.setAttribute('role', 'button');
                g.warn.textContent = '\u26A0';
                bar.appendChild(g.warn);
                g.warnTitle = null;
            }
            var wt = t('outlinerGanttOverflow', 'Its children run {days} days outside this frame ({start} – {end}). Click for options.')
                .replace('{days}', String(over)).replace('{start}', formatDay(cs.start)).replace('{end}', formatDay(cs.end));
            if (g.warnTitle !== wt) { g.warn.title = wt; g.warn.setAttribute('aria-label', wt); g.warnTitle = wt; }
        } else if (g.warn) {
            bar.removeChild(g.warn);
            g.warn = null;
            g.warnTitle = null;
        }
    }
    /** バーを今の範囲・行・印に合わせる（変わった所だけ書く — ドラッグの下見で全部のバーを作り直さない） */
    function updateBar(bar, id, sp, row, extra) {
        var g = bar.__g;
        var node = nodeOf(S.model, id);
        var box = barBox(sp, row);
        var left = box.left + 'px';
        var width = box.width + 'px';
        var top = box.top + 'px';
        if (g.left !== left) { bar.style.left = left; g.left = left; }
        if (g.width !== width) { bar.style.width = width; g.width = width; }
        if (g.top !== top) { bar.style.top = top; g.top = top; }
        if (g.summary) {
            // 親のバーの両端の三角（D7）: 細いバー（月の目盛りの 1 日など）では幅の半分まで（両端の三角が重ならない）
            var notch = Math.max(1, Math.min(SUMMARY_NOTCH, Math.floor(box.width / 2))) + 'px';
            if (g.notch !== notch) { bar.style.setProperty('--outliner-gantt-notch', notch); g.notch = notch; }
            updateFrameMarks(bar, id, sp, box);
        }
        var ds = formatDay(sp.start), de = formatDay(sp.end);
        if (g.ds !== ds) { bar.setAttribute('data-start', ds); g.ds = ds; }
        if (g.de !== de) { bar.setAttribute('data-end', de); g.de = de; }
        var title = barTitle(id, sp);
        if (g.title !== title) { bar.title = title; g.title = title; }
        var label = labelOf(id);
        if (g.label !== label) { g.name.textContent = label; g.label = label; }
        var who = assigneeOptions(node).map(function (o) { return o.label || ''; }).join(' ');
        if (g.whoText !== who) {
            if (who && !g.who) { g.who = el('span', 'outliner-gantt-bar-assignee'); g.lab.appendChild(g.who); }
            if (g.who) {
                if (who) { g.who.textContent = who; }
                else { g.lab.removeChild(g.who); g.who = null; }
            }
            g.whoText = who;
        }
        bar.classList.toggle('is-done', !!(node && node.checked === true));
        bar.classList.toggle('is-selected', S.selectedId === id);
        bar.classList.toggle('is-drop-target', extra.dropTarget === id && !!extra.dropValid);
        bar.classList.toggle('is-drop-invalid', extra.dropTarget === id && !extra.dropValid);
    }
    /**
     * 行の薄い帯（spec 20261211-1109 D2）: 独立の親の子孫の行に、いちばん近い独立の親の枠（バーを引く場所の目安）。frame = null で外す
     */
    function updateBand(lane, frame) {
        var b = lane.__band || null;
        if (!frame) {
            if (b) { lane.removeChild(b); lane.__band = null; }
            return;
        }
        if (!b) {
            b = lane.__band = el('div', 'outliner-gantt-band');
            b.__l = b.__w = null;
            lane.appendChild(b);
        }
        var l = xOf(frame.start) + 'px', w = ((frame.end - frame.start + 1) * S.px) + 'px';
        if (b.__l !== l) { b.style.left = l; b.__l = l; }
        if (b.__w !== w) { b.style.width = w; b.__w = w; }
        var ds = formatDay(frame.start), de = formatDay(frame.end);
        if (b.__ds !== ds) { b.setAttribute('data-start', ds); b.__ds = ds; }
        if (b.__de !== de) { b.setAttribute('data-end', de); b.__de = de; }
    }

    /**
     * バーと矢印を dates（操作中は下見の日付）に合わせる。行の帯の選んだ色も。前に描いたバー・線の要素は使い回し、変わった所だけ
     * 書く（ドラッグの下見・行の置き直し）。行を選ぶだけ・文字だけが変わったときは呼ばない（markSelection / refreshLabels）。
     * extra.modes = 下見の親の状態（端のドラッグで独立にする — 省略 = 今の状態）、extra.tipText = 操作中の日付の後ろに足す文字
     */
    function paint(dates, extra) {
        if (!S || !S.els.bars) { return; }
        extra = extra || {};
        var spans = computeSpans(S.model, dates, extra.modes || S.modes);
        S.paintedSpans = spans;
        var prev = S.barEls;
        var next = dict();
        var seen = dict();
        var frag = null;
        var tipRow = null, tipSpan = null;
        var frames = dict();   // id → いちばん近い独立の祖先の枠（薄い帯 — 同じ祖先を何度もたどらない）
        for (var i = 0; i < S.rows.length; i++) {
            var row = S.rows[i];
            var id = row.id;
            var sp = spans[id];
            var lane = S.els.lanes[i];
            if (lane) {
                lane.classList.toggle('is-selected', S.selectedId === id);
                lane.classList.toggle('is-creatable', !sp);
                updateBand(lane, frameAbove(spans, frames, id));
            }
            var k = seen[id] || 0;
            seen[id] = k + 1;
            var bar = (prev[id] && prev[id][k]) || null;
            if (bar) { prev[id][k] = null; }   // 使った（残りは最後に外す）
            if (bar && (!sp || bar.__g.summary !== !!sp.summary)) { bar.parentNode.removeChild(bar); bar = null; }
            if (!sp) { continue; }
            if (!bar) {
                bar = createBar(id, sp.summary);
                (frag || (frag = document.createDocumentFragment())).appendChild(bar);
            }
            updateBar(bar, id, sp, row, extra);
            (next[id] || (next[id] = [])).push(bar);
            if (extra.tipId === id && !tipRow) { tipRow = row; tipSpan = sp; }
        }
        for (var pid in prev) {
            var left = prev[pid];
            for (var j = 0; j < left.length; j++) { if (left[j] && left[j].parentNode) { left[j].parentNode.removeChild(left[j]); } }
        }
        if (frag) { S.els.bars.appendChild(frag); }
        S.barEls = next;
        // 操作中の日付（表の日付のセルは離したときに変わる）。親の真ん中のドラッグは「+N 日・M 件」も
        var tip = S.els.tip;
        if (tipRow) {
            if (!tip) { tip = S.els.tip = el('div', 'outliner-gantt-drag-tip'); S.els.bars.appendChild(tip); }
            tip.textContent = formatDay(tipSpan.start) + ' – ' + formatDay(tipSpan.end) + (extra.tipText ? '  ' + extra.tipText : '');
            tip.style.left = xOf(tipSpan.start) + 'px';
            tip.style.top = Math.max(S.headerH, tipRow.top - 18) + 'px';
        } else if (tip) {
            if (tip.parentNode) { tip.parentNode.removeChild(tip); }
            S.els.tip = null;
        }
        paintLinks(spans, extra);
    }
    /** id の行の薄い帯に出す枠: 親から上へたどって最初の独立の親の枠（frames = 覚え書き。たどった祖先にも入れる） */
    function frameAbove(spans, frames, id) {
        var n = nodeOf(S.model, id);
        var path = [];
        var cur = n ? n.parentId : null;
        var found = null;
        var guard = 0;
        while (cur && nodeOf(S.model, cur) && guard++ < 10000) {
            if (has(frames, cur)) { found = frames[cur]; break; }
            path.push(cur);
            var sp = spans[cur];
            if (sp && sp.independent) { found = sp; break; }
            cur = S.model.nodes[cur].parentId;
        }
        // frames[a] = a の行から見た枠ではなく「a か、その上の最初の独立の親」の枠（子の行が使う）
        for (var i = 0; i < path.length; i++) { frames[path[i]] = found; }
        return found;
    }

    /** 選んだ行を付け替える（前の行と今の行の帯・バーの印だけ — 全部のバーを作り直さない） */
    function markSelection(next) {
        var prev = S.selectedId;
        S.selectedId = next;
        if (prev === next) { return; }
        toggleSelected(prev, false);
        toggleSelected(next, true);
    }
    function toggleSelected(id, on) {
        if (!id) { return; }
        var list = (S.laneEls[id] || []).concat(S.barEls[id] || []);
        for (var i = 0; i < list.length; i++) { list[i].classList.toggle('is-selected', on); }
    }

    function linkProblemMessage(why) {
        return why === 'family'
            ? t('outlinerGanttLinkFamilyUnused', 'Not used: a dependency between a task and its parent or child. Right-click to remove it.')
            : t('outlinerGanttLinkCycleUnused', 'Not used: this dependency goes round in a circle. Right-click to remove it.');
    }

    /**
     * 依存関係の線（D5 の改め — 2026-12-10）: 直角に折れる線だけ（曲線は使わない）。後ろのバーの左端（後ろの頭）へ → で入る。
     *  - 後ろが前の頭から ARROW_LEN 以上あとに始まる（翌日 = 前の終わりと後ろの頭が同じ x・何日もあと・前と重なっていても前の頭より
     *    右）: ┗→ の 2 本だけ。前のバーの下の辺（後ろの行が上なら上の辺 — ┏→）の「後ろの頭の ARROW_LEN 手前」から縦に後ろの行の
     *    真ん中まで → 右へ後ろの頭まで（横の線 = ARROW_LEN 以上・矢じりが入る。左へ戻る線は無い）。降りる所は前のバーの中に収める:
     *    後ろが前の終わりより後に始まるなら、前の終わりの ARROW_LEN 手前（翌日の線と同じ所 — 角の丸み・親のバーの三角に掛からない）。
     *    矢じりより細いバー（月の目盛りの 1 日）はバーの真ん中から
     *  - 後ろが前の頭より左（ARROW_LEN 未満あと）に始まる（使えない・日付が食い違った依存関係）だけ: 前の終わりから右へ少し →
     *    後ろの行との境目まで縦 → 後ろの頭の少し手前まで左 → 後ろの行の真ん中まで縦 → 右へ後ろの頭まで
     * rp / rs = 前・後ろの行（表の行を測った top / height）
     */
    function linkPath(sp, ss, rp, rs) {
        var a = barBox(sp, rp);
        var x2 = xOf(ss.start), y2 = rs.top + rs.height / 2;
        if (x2 >= a.left + ARROW_LEN || x2 >= a.right) {
            var lo = a.left, hi = a.right - ARROW_LEN;
            if (hi < lo) { lo = hi = a.left + a.width / 2; }
            var x = Math.min(Math.max(x2 - ARROW_LEN, lo), hi);
            var y1 = (rs.top < rp.top) ? a.top : a.bottom;
            return 'M' + x + ',' + y1 + ' V' + y2 + ' H' + x2;
        }
        var x1 = a.right, ym = rp.top + rp.height / 2;
        var g = LINK_GAP;
        // 後ろの行が下なら後ろの行の上の境目、上なら後ろの行の下の境目を通る（行の真ん中のバーに線が重ならない）
        var midY = (rs.top > rp.top) ? rs.top : (rs.top + rs.height);
        return 'M' + x1 + ',' + ym + ' H' + (x1 + g) + ' V' + midY + ' H' + (x2 - g) + ' V' + y2 + ' H' + x2;
    }

    /**
     * 依存関係の線を描く。前に描いた線（つながりごと — S.linkMap）の要素は使い回し、形・選んだ印が変わった所だけ書く
     * （ドラッグの下見・行の置き直し・矢印を選ぶ）
     */
    function paintLinks(spans, extra) {
        var g = S.els.links;
        var prev = S.linkMap || dict();
        var next = dict();
        var links = S.linkInfo.links;
        for (var k = 0; k < links.length; k++) {
            var L = links[k];
            if (!has(S.rowIndex, L.from) || !has(S.rowIndex, L.to)) { continue; }
            var sp = spans[L.from], ss = spans[L.to];
            if (!sp || !ss) { continue; }
            var key = L.from + '\u0000' + L.to;
            var d = linkPath(sp, ss, S.rows[S.rowIndex[L.from]], S.rows[S.rowIndex[L.to]]);
            var selected = !!(_selectedLink && _selectedLink.from === L.from && _selectedLink.to === L.to);
            var cls = 'outliner-gantt-link' + (selected ? ' is-selected' : '') + (L.invalid ? ' is-invalid' : '');
            var marker = selected ? 'url(#outliner-gantt-arrowhead-selected)'
                : (L.invalid ? 'url(#outliner-gantt-arrowhead-invalid)' : 'url(#outliner-gantt-arrowhead)');
            var e = prev[key] || null;
            if (e) { delete prev[key]; }
            if (e && e.invalid !== L.invalid) { g.removeChild(e.line); g.removeChild(e.hit); e = null; }
            if (!e) {
                var hit = document.createElementNS(SVG_NS, 'path');
                hit.setAttribute('class', 'outliner-gantt-link-hit');
                hit.setAttribute('data-from', L.from);
                hit.setAttribute('data-to', L.to);
                var line = document.createElementNS(SVG_NS, 'path');
                line.setAttribute('data-from', L.from);
                line.setAttribute('data-to', L.to);
                if (L.invalid) {
                    // 使っていない依存関係（親と子のあいだ・輪の上 — 予定の計算に入れない）: 赤い破線と、わけの説明（右クリックで外せる）
                    line.setAttribute('data-invalid', L.invalid);
                    hit.setAttribute('data-invalid', L.invalid);
                    var tip = document.createElementNS(SVG_NS, 'title');
                    tip.textContent = linkProblemMessage(L.invalid);
                    hit.appendChild(tip);
                }
                g.appendChild(line);
                g.appendChild(hit);
                e = { line: line, hit: hit, invalid: L.invalid, d: null, cls: null, marker: null };
            }
            if (e.d !== d) { e.line.setAttribute('d', d); e.hit.setAttribute('d', d); e.d = d; }
            if (e.cls !== cls) { e.line.setAttribute('class', cls); e.cls = cls; }
            if (e.marker !== marker) { e.line.setAttribute('marker-end', marker); e.marker = marker; }
            next[key] = e;
        }
        for (var gone in prev) {
            if (prev[gone].line.parentNode) { g.removeChild(prev[gone].line); }
            if (prev[gone].hit.parentNode) { g.removeChild(prev[gone].hit); }
        }
        S.linkMap = next;
        // つないでいる途中の線も直角（バーの右端から右へ少し → 押している所の高さ → 横へ）。いちばん上に
        var p = S.els.linkPreview;
        if (extra && extra.linkFrom) {
            if (!p) { p = S.els.linkPreview = document.createElementNS(SVG_NS, 'path'); p.setAttribute('class', 'outliner-gantt-link-preview'); }
            p.setAttribute('d', 'M' + extra.linkFrom.x + ',' + extra.linkFrom.y + ' H' + (extra.linkFrom.x + LINK_GAP)
                + ' V' + extra.linkTo.y + ' H' + extra.linkTo.x);
            if (p.parentNode !== g || g.lastChild !== p) { g.appendChild(p); }
        } else if (p) {
            if (p.parentNode) { p.parentNode.removeChild(p); }
            S.els.linkPreview = null;
        }
    }

    // ───────────────────────────── スクロール ─────────────────────────────

    function rememberScroll() {
        if (!S || !S.els.body || !S.range) { return; }
        var b = S.els.body;
        // 隠れている間（Notes で md / キャンバスを出している — 大きさ 0）は覚え直さない: scrollLeft は効かず 0 のままなので、
        // 覚えた位置を消してしまう
        if (!b.clientWidth || S.pendingShow) { return; }
        _view.leftDay = S.range.start + b.scrollLeft / S.px;
        _view.top = S.treeEl.scrollTop;
        _view.tableLeft = S.treeEl.scrollLeft;
    }
    /** 覚えた位置（無ければ今日を左寄り）へ横にスクロールし、縦は表の位置にそろえる */
    function restoreScroll() {
        var b = S.els.body;
        var view = Math.max(0, b.clientWidth);
        var target;
        if (_view.centerDay !== null && _view.centerDay !== undefined) {   // 範囲の外の日（今日）へ: その日を真ん中に
            target = xOf(_view.centerDay) - view / 2;
            _view.centerDay = null;
        } else if (_view.leftDay !== null && _view.leftDay !== undefined) {
            target = (_view.leftDay - S.range.start) * S.px;
        } else {   // 初めて: 今日（無ければ最初のバー）を左の少し右に
            var first = null;
            for (var i = 0; i < S.rows.length; i++) {
                var sp = S.spans[S.rows[i].id];
                if (sp && (first === null || sp.start < first)) { first = sp.start; }
            }
            var anchor = (S.today >= S.range.start && S.today <= S.range.end) ? S.today : (first !== null ? first : S.range.start);
            target = xOf(anchor) - Math.min(view / 4, 7 * S.px);
        }
        b.scrollLeft = Math.max(0, target);
        // 縦: 表の位置（md から戻ったなどで表が 0 に戻っていれば、覚えた位置。欄を出し直したときは外側で見ていた所を移した位置のまま）
        var tEl = S.treeEl;
        if (!tEl.scrollTop && _view.top && !S.justWrapped) { tEl.scrollTop = _view.top; }
        if (absDiff(b.scrollTop, tEl.scrollTop) > 0.5) { b.scrollTop = tEl.scrollTop; }
        rememberScroll();
    }
    /** 欄だけ描き直す（目盛り・今日へ — 表は変わらない） */
    function renderPaneOnly() {
        if (!S) { return; }
        render(S.model, S.treeEl, S.ctx);
    }
    function scrollToDay(day, center) {
        if (!S || !S.range) { return; }
        if (day < S.range.start || day > S.range.end) {
            _view.includeDay = day;
            _view.centerDay = day;
            renderPaneOnly();
            return;
        }
        var b = S.els.body;
        b.scrollLeft = Math.max(0, xOf(day) - (center ? b.clientWidth / 2 : 0));
        rememberScroll();
    }

    // ───────────────────────────── 目盛り・列の割り当て ─────────────────────────────

    function setScale(sc) {
        if (!S || SCALES.indexOf(sc) < 0 || sc === S.scale) { return; }
        // 左端に見えている日を左端に残す（_view.leftDay — 初めて開いたときも今日を左寄りに見せている）
        rememberScroll();
        OPS.setScale(S.model, sc);
        S.ctx.scheduleSync();   // 目盛りは表示の設定（undo の対象にしない — outliner.js の undo が今の値を保つ）
        renderPaneOnly();
    }

    function columnsButton() {
        return _shell ? _shell.bar.querySelector('.outliner-gantt-columns-btn') : null;
    }
    function columnsPanel() {
        return _shell ? _shell.split.querySelector('.outliner-gantt-colmap') : null;
    }
    /** 「使う列」の面を閉じる（refocus = 「使う列」のボタンへ focus を戻す） */
    function closeColumnsPanel(refocus) {
        var panel = columnsPanel();
        if (!panel) { return; }
        var had = panel.contains(document.activeElement);
        panel.parentNode.removeChild(panel);
        var btn = columnsButton();
        if (refocus && had && btn) { try { btn.focus({ preventScroll: true }); } catch (er) { /* noop */ } }
    }
    var COLUMN_ROLES = [
        ['start', 'outlinerGanttColStart', 'Start date', isDateColumn],
        ['end', 'outlinerGanttColEnd', 'End date', isDateColumn],
        ['assignee', 'outlinerGanttColAssignee', 'Assignee', isAssigneeColumn]
    ];
    /** 面の中身（役ごとの選べる列と今の列）の印 — 描き直しで変わっていなければ面に触らない */
    function columnsPanelKey() {
        return JSON.stringify(COLUMN_ROLES.map(function (r) {
            var cur = S.cols[r[0]];
            var opts = (S.model.columns || []).filter(function (c) { return c && r[3](c); }).map(function (c) { return [c.id, c.name || '']; });
            return [opts, cur ? cur.id : '', cur && S.plan.adds.indexOf(cur) >= 0 ? cur.name : null];
        }));
    }
    function fillColumnsPanel(panel) {
        panel.innerHTML = '';
        var model = S.model;
        COLUMN_ROLES.forEach(function (r) {
            var lab = el('label', 'outliner-gantt-colmap-label');
            lab.textContent = t(r[1], r[2]);
            var sel = el('select', 'outliner-gantt-colmap-select');
            sel.setAttribute('data-role', r[0]);
            if (r[0] === 'assignee') {
                var none = el('option');
                none.value = '';
                none.textContent = t('outlinerGanttNone', '(None)');
                sel.appendChild(none);
            }
            (model.columns || []).forEach(function (c) {
                if (!c || !r[3](c)) { return; }
                var o = el('option');
                o.value = c.id;
                o.textContent = c.name || c.id;
                sel.appendChild(o);
            });
            var cur = S.cols[r[0]];
            if (cur && S.plan.adds.indexOf(cur) >= 0) {   // まだ無い列（日付を書くときに足す）
                var nw = el('option');
                nw.value = cur.id;
                nw.textContent = cur.name;
                sel.appendChild(nw);
            }
            sel.value = cur ? cur.id : '';
            sel.addEventListener('change', function () { setColumn(r[0], sel.value || null); });
            lab.appendChild(sel);
            panel.appendChild(lab);
        });
        panel.__key = columnsPanelKey();
    }
    /** 面を「使う列」のボタンの下に置く。入れ物（overflow: hidden — 表の幅の分だけ右に寄る）の右の端からはみ出さない */
    function placeColumnsPanel(panel) {
        var btn = columnsButton();
        if (!btn || !_shell) { return; }
        var split = _shell.split;
        var br = btn.getBoundingClientRect(), rr = split.getBoundingClientRect();
        var maxLeft = split.clientWidth - panel.offsetWidth - 4;
        panel.style.left = Math.max(0, Math.min(br.left - rr.left, maxLeft)) + 'px';
        panel.style.top = (br.bottom - rr.top + 4) + 'px';
    }
    function toggleColumnsPanel() {
        if (!S || !_shell) { return; }
        if (columnsPanel()) { closeColumnsPanel(false); return; }
        var panel = el('div', 'outliner-gantt-colmap');
        panel.setAttribute('role', 'dialog');
        fillColumnsPanel(panel);
        panel.addEventListener('keydown', function (e) {
            if (e.key === 'Escape') {
                e.preventDefault();
                e.stopPropagation();
                closeColumnsPanel(true);
            }
        });
        _shell.split.appendChild(panel);
        placeColumnsPanel(panel);
        var firstSel = panel.querySelector('select');
        if (firstSel) { try { firstSel.focus(); } catch (e) { /* noop */ } }
    }
    /**
     * 描き直したあと、開いている「使う列」の面を合わせる（外の変更・行の高さの変化で閉じない）: 選べる列・今の列が変わっていれば
     * 中身を作り直し（focus は同じ役の select へ）、ボタンの下へ置き直す
     */
    function refreshColumnsPanel() {
        var panel = columnsPanel();
        if (!panel || !S) { return; }
        if (panel.__key !== columnsPanelKey()) {
            var ae = document.activeElement;
            var role = (ae && panel.contains(ae) && ae.getAttribute) ? ae.getAttribute('data-role') : null;
            fillColumnsPanel(panel);
            var again = role ? panel.querySelector('select[data-role="' + role + '"]') : null;
            if (again) { try { again.focus({ preventScroll: true }); } catch (e) { /* noop */ } }
        }
        placeColumnsPanel(panel);
    }

    /** あとから別の列に切り替える（D1）。開始と終了に同じ列を選んだら入れ替える。選べるのは今ある列（と担当者の「なし」） */
    function setColumn(role, colId) {
        if (!S) { return; }
        // model を変えるのは正典 setColumnOp（MCP の fractal_database の gantt と同じ）。まだ無い列は今の割り当てのまま
        if (!OPS.setColumn(S.model, S, role, colId, uiHooks())) { return; }
        closeColumnsPanel(true);   // 選んだら閉じる（focus は「使う列」のボタンへ）
        S.ctx.scheduleSync();
        S.ctx.rerender();
    }

    // ───────────────────────────── 選択・キー ─────────────────────────────

    function docHasFocus() {
        try { return document.hasFocus(); } catch (e) { return false; }
    }
    /** focus がこの欄（の中）にあるか */
    function paneHasFocus() {
        return !!(S && _shell && _shell.pane.contains(document.activeElement)) && docHasFocus();
    }
    function focusRoot() {
        if (!_shell) { return; }
        try { _shell.pane.focus({ preventScroll: true }); } catch (e) { /* noop */ }
    }

    /** 矢印だけを描き直す（選んだ矢印が変わった — バーは作り直さない） */
    function repaintLinks() {
        if (S && S.els.links && S.paintedSpans) { paintLinks(S.paintedSpans, {}); }
    }
    function selectRow(id) {
        if (!S) { return; }
        var hadLink = !!_selectedLink;
        _selectedLink = null;
        markSelection(id);
        if (S.ctx.setFocusedNodeId) { S.ctx.setFocusedNodeId(id); }   // 表の行にも focus の色（setFocusedNode → setSelectedRow — もう選んである）
        if (hadLink) { repaintLinks(); }
    }
    function selectLink(from, to) {
        if (!S) { return; }
        _selectedLink = { from: from, to: to };
        repaintLinks();
        var why = linkProblem(S.linkInfo, from, to);
        if (why) { showToast(linkProblemMessage(why)); }   // 使っていない依存関係: わけを知らせる（Delete / 右クリックで外せる）
    }
    /** 表で行を選んだ（outliner.js の setFocusedNode）: 欄の行の帯・バーも選んだ色に（その 2 行の印だけを付け替える） */
    function setSelectedRow(id) {
        if (!S || !S.els.bars) { return; }
        var next = (id && has(S.rowIndex, id)) ? id : null;
        if (next === S.selectedId) { return; }
        markSelection(next);
    }
    /** 縦（表のスクロール — 欄もそろう）と横（バー）に、その行を見える所へ */
    function scrollRowIntoView(id, opts) {
        var i = S.rowIndex[id];
        var row = S.rows[i];
        var b = S.els.body, tEl = S.treeEl;
        if (row && !(opts && opts.horizontalOnly)) {
            var head = S.headerH;
            if (row.top - head < tEl.scrollTop) { tEl.scrollTop = Math.max(0, row.top - head); }
            else if (row.top + row.height > tEl.scrollTop + tEl.clientHeight) { tEl.scrollTop = row.top + row.height - tEl.clientHeight; }
            if (absDiff(b.scrollTop, tEl.scrollTop) > 0.5) { b.scrollTop = tEl.scrollTop; }
        }
        var sp = S.spans[id];
        if (sp) {
            var view = b.clientWidth;
            var x0 = xOf(sp.start), x1 = xOf(sp.end + 1);
            if (x1 < b.scrollLeft || x0 > b.scrollLeft + view) { b.scrollLeft = Math.max(0, x0 - Math.min(view / 4, 7 * S.px)); }
        }
        rememberScroll();
    }
    /**
     * 行を選んで見える所へ（undo / redo のあと・ノードへのリンクから来たとき）。opts.focus = 欄に focus も（この webview に focus が
     * あるときだけ）、opts.horizontalOnly = 縦は動かさない（表が動かす）。表示中の行でなければ何もしない（畳んだ親は開かない）
     */
    function revealRow(id, opts) {
        if (!S || !S.range || !has(S.rowIndex, id)) { return false; }
        selectRow(id);
        if (opts && opts.focus && docHasFocus()) { focusRoot(); }
        scrollRowIntoView(id, opts);
        return true;
    }

    function onRootKeydown(e) {
        if (!S || _gesture) { return; }
        if (e.isComposing || e.keyCode === 229) { return; }
        var tag = e.target && e.target.tagName;
        if (tag === 'SELECT' || tag === 'INPUT' || tag === 'BUTTON') { return; }
        var plain = !e.metaKey && !e.ctrlKey && !e.altKey;
        if ((e.key === 'Delete' || e.key === 'Backspace') && plain && _selectedLink) {
            e.preventDefault();
            e.stopPropagation();
            removeLink(_selectedLink.from, _selectedLink.to);
            return;
        }
        if ((e.key === 'Delete' || e.key === 'Backspace') && plain) {
            // D8: 選んだバーの開始日・終了日を空にする（バーが消える。ノードは消さない・undo 1 回 — 右クリックの「日付を消す」と
            // 同じ clearDates）。依存関係は残す（日付の無い間は描かず、日付が戻るとまた描く）。親のバーは下のとおり（自動の親は消さない）。
            // キーを止めるのはバーを選んでいるときだけ。バーを選んでいなければ外へ通す（L-20261202-key-routing-across-panes）
            var sel = S.selectedId;
            var sp = (sel && has(S.rowIndex, sel)) ? S.spans[sel] : null;
            if (!sp) { return; }
            e.preventDefault();
            e.stopPropagation();
            // 親のバー（spec 20261211-1109 D3）: 独立なら自動に戻す（子に合わせる）。自動の親は何もしない（キーは止める）
            if (!sp.summary) { clearDates(sel); }
            else if (sp.independent) { fitToChildren(sel); }
            return;
        }
        if ((e.key === 'Enter' || e.key === 'F2') && plain && !e.shiftKey && S.selectedId && has(S.rowIndex, S.selectedId)) {
            // 名前を書き換える = 表のその行の outline の列を編集する（表の編集と同じ道）
            e.preventDefault();
            e.stopPropagation();
            if (S.ctx.editRow) { S.ctx.editRow(S.selectedId); }
            return;
        }
        if (e.key === 'Escape' && plain) {
            var panel = columnsPanel();
            if (panel || _menuEl || _selectedLink) {
                e.preventDefault();
                e.stopPropagation();
                if (panel) { closeColumnsPanel(false); }
                closeMenu();
                if (_selectedLink) { _selectedLink = null; repaintLinks(); }
            }
            return;
        }
        if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && plain && !e.shiftKey && S.rows.length) {
            e.preventDefault();
            e.stopPropagation();
            var i = has(S.rowIndex, S.selectedId) ? S.rowIndex[S.selectedId] : -1;
            i = (e.key === 'ArrowDown') ? Math.min(S.rows.length - 1, i + 1) : Math.max(0, i - 1);
            selectRow(S.rows[i].id);
            scrollRowIntoView(S.rows[i].id);
        }
    }

    // ───────────────────────────── 操作（ドラッグ） ─────────────────────────────

    function timeX(clientX) { return clientX - S.els.time.getBoundingClientRect().left; }
    function timeY(clientY) { return clientY - S.els.time.getBoundingClientRect().top; }
    function dayAtX(x) { return S.range.start + Math.floor(x / S.px); }

    function onTimePointerDown(e) {
        _timeDownHandled = false;
        if (!S || e.button !== 0) { return; }
        closeMenu();
        var target = e.target;
        var hit = target.closest && target.closest('.outliner-gantt-link-hit');
        if (hit) {
            _timeDownHandled = true;   // 文字の選択・focus の移動は続く mousedown で止める（pointerdown では止めない — 互換の mousedown を出す）
            focusRoot();
            selectLink(hit.getAttribute('data-from'), hit.getAttribute('data-to'));
            return;
        }
        var warn = target.closest && target.closest('.outliner-gantt-warn');
        if (warn) {
            // ⚠（独立の親の枠から子がはみ出している — spec 20261211-1109 D2 / D3）: 押すとメニュー（子に合わせる・枠を広げる）
            var wid = warn.getAttribute('data-gantt-id');
            if (!wid || !has(S.rowIndex, wid)) { return; }
            _timeDownHandled = true;
            focusRoot();
            selectRow(wid);
            var wr = warn.getBoundingClientRect();
            openWarnMenu(wid, wr.left, wr.bottom + 2);
            return;
        }
        var bar = target.closest && target.closest('.outliner-gantt-bar');
        var lane = target.closest && target.closest('.outliner-gantt-lane');
        var owner = bar || lane;
        var id = owner ? owner.getAttribute('data-gantt-id') : null;
        if (!id || !has(S.rowIndex, id)) { return; }
        _timeDownHandled = true;   // 同上（文字の選択を始めない）
        focusRoot();
        var sp = S.spans[id];
        var kind;
        if (bar && target.closest('.outliner-gantt-link-handle')) { kind = 'link'; }
        else if (bar) {
            // 親のバーも動かせる（spec 20261211-1109 D3: 真ん中 = 子孫と一緒に・端 / Option + ドラッグ = 親だけ → 独立）
            kind = target.closest('.outliner-gantt-bar-edge.is-start') ? 'resize-start'
                : target.closest('.outliner-gantt-bar-edge.is-end') ? 'resize-end' : 'move';
        } else { kind = sp ? 'select' : 'create'; }
        var x = timeX(e.clientX);
        _gesture = {
            kind: kind, id: id, x0: x, cx0: e.clientX, cy0: e.clientY, day0: dayAtX(x),
            // 親（子を持つノード）。掴んだときのバー（葉 = 自分の日付・親 = 見えているバー — 独立は枠、自動は子の最初〜最後）
            isParent: has(S.modes, id),
            orig: (bar && sp) ? { start: sp.start, end: sp.end } : (S.dates[id] ? { start: S.dates[id].start, end: S.dates[id].end } : null),
            alt: !!e.altKey, lastX: e.clientX, lastY: e.clientY,
            active: false, preview: null, modes: null, op: null, target: null
        };
        if ((kind === 'move' || kind.indexOf('resize') === 0) && !_gesture.orig) { _gesture.kind = 'select'; }
        // webview の外で離しても pointerup を受け取る（時間軸の要素は操作の間は作り直さない）
        try { S.els.time.setPointerCapture(e.pointerId); } catch (er) { /* noop */ }
        _docHandlers = {
            move: onDocPointerMove,
            up: onDocPointerUp,
            cancel: function () { endGesture(true); if (S) { paint(S.dates); } },
            key: function (ev) {
                if (ev.key === 'Escape' && ev.type === 'keydown') {   // 操作をやめる（元のまま）
                    ev.preventDefault();
                    ev.stopPropagation();
                    endGesture(true);
                    if (S) { paint(S.dates); }
                    return;
                }
                // Option（Alt）を押した・離した: 押している間は親だけ動かす・吸い付かない（下見を今の位置で作り直す。キーは止めない）
                if (ev.key === 'Alt' && _gesture && _gesture.active && _gesture.alt !== (ev.type === 'keydown')) {
                    _gesture.alt = (ev.type === 'keydown');
                    updatePreview(_gesture.lastX, _gesture.lastY);
                }
            }
        };
        document.addEventListener('pointermove', _docHandlers.move, true);
        document.addEventListener('pointerup', _docHandlers.up, true);
        document.addEventListener('pointercancel', _docHandlers.cancel, true);
        document.addEventListener('keydown', _docHandlers.key, true);
        document.addEventListener('keyup', _docHandlers.key, true);
    }

    function endGesture(cancel) {
        if (_docHandlers) {
            document.removeEventListener('pointermove', _docHandlers.move, true);
            document.removeEventListener('pointerup', _docHandlers.up, true);
            document.removeEventListener('pointercancel', _docHandlers.cancel, true);
            document.removeEventListener('keydown', _docHandlers.key, true);
            document.removeEventListener('keyup', _docHandlers.key, true);
            _docHandlers = null;
        }
        if (_shell) { _shell.pane.classList.remove('is-dragging', 'is-linking'); }
        var g = _gesture;
        _gesture = null;
        if (_refreshAfterGesture) {   // 操作の途中に頼まれた描き直し
            _refreshAfterGesture = false;
            requestRefresh();
        }
        return cancel ? null : g;
    }

    function autoScroll(e) {
        var b = S.els.body;
        var r = b.getBoundingClientRect();
        var edge = 28;
        if (e.clientX > r.right - edge) { b.scrollLeft += 12; }
        else if (e.clientX < r.left + edge && b.scrollLeft > 0) { b.scrollLeft -= 12; }
    }

    function onDocPointerMove(e) {
        var g = _gesture;
        if (!S || !g) { return; }
        if (e.buttons === 0) { onDocPointerUp(e); return; }   // 離したのを受け取れなかった（外で離した）: そこで離したとみなす
        if (!g.active) {
            if (Math.abs(e.clientX - g.cx0) < DRAG_THRESHOLD && Math.abs(e.clientY - g.cy0) < DRAG_THRESHOLD) { return; }
            if (g.kind === 'select') { return; }
            g.active = true;
            _shell.pane.classList.add(g.kind === 'link' ? 'is-linking' : 'is-dragging');
        }
        e.preventDefault();
        if (S.ctx.markEditing) { S.ctx.markEditing(); }
        autoScroll(e);
        g.alt = !!e.altKey;
        updatePreview(e.clientX, e.clientY);
    }

    // 子のバーを、いちばん近い独立の親の枠の端に吸い付かせる距離（spec 20261211-1109 D3 — 日の幅より狭い週・月の目盛りで効く）
    var SNAP_PX = 6;
    /** 真ん中のドラッグ（長さはそのまま）: 頭が枠の頭に・終わりが枠の終わりに SNAP_PX 以内なら、その日に合わせたずらし方 */
    function snapShift(o, raw, frame, dd) {
        if (Math.abs(raw - (frame.start - o.start) * S.px) <= SNAP_PX) { return frame.start - o.start; }
        if (Math.abs(raw - (frame.end - o.end) * S.px) <= SNAP_PX) { return frame.end - o.end; }
        return dd;
    }
    /**
     * 掴んでいるバー（葉・親の枠）の下見の範囲。o = 掴んだときのバー、delta = ずらした日数（丸めた）、raw = ずらした px（丸めない —
     * 吸い付き）、lo = 前のタスクの終わりの次の日（これより前へは行かない）、frame = 吸い付く枠（null = 吸い付かない）
     */
    function nextRange(g, o, delta, raw, lo, frame, x) {
        if (g.kind === 'move') {
            var dd = frame ? snapShift(o, raw, frame, delta) : delta;
            return OPS.shiftRange(o, dd, lo);   // 前のタスクの終わりより前へは動かさない（正典 — MCP の set-dates の days と同じ）
        }
        if (g.kind === 'resize-start') {
            var s = o.start + delta;
            if (frame && Math.abs(raw - (frame.start - o.start) * S.px) <= SNAP_PX) { s = frame.start; }
            s = Math.min(s, o.end);   // 終わりを越えたら止める（入れ替えない）
            if (lo !== null && s < lo) { s = Math.min(Math.max(s, lo), o.end); }
            return { start: s, end: o.end };
        }
        if (g.kind === 'resize-end') {
            var en = o.end + delta;
            if (frame && Math.abs(raw - (frame.end - o.end) * S.px) <= SNAP_PX) { en = frame.end; }
            return { start: o.start, end: Math.max(en, o.start) };   // 始まりを越えたら止める
        }
        // create
        var a = g.day0, b2 = dayAtX(x);
        var next = { start: Math.min(a, b2), end: Math.max(a, b2) };
        if (lo !== null && next.start < lo) { next = { start: lo, end: lo + (next.end - next.start) }; }
        return next;
    }
    /** 「+N 日・M 件」（親の真ん中のドラッグ — 一緒に動く子孫の数） */
    function groupTipText(days, count) {
        return t('outlinerGanttGroupMoveTip', '{days} days · {count} tasks')
            .replace('{days}', (days > 0 ? '+' : (days < 0 ? '-' : '\u00B1')) + Math.abs(days)).replace('{count}', String(count));
    }
    /** 押している所（画面の座標）で下見を作り直す（動いたとき・Option を押した / 離したとき） */
    function updatePreview(clientX, clientY) {
        var g = _gesture;
        if (!S || !g || !g.active) { return; }
        g.lastX = clientX;
        g.lastY = clientY;
        var x = timeX(clientX);
        if (g.kind === 'link') {
            var tid = barIdAt(clientX, clientY);
            var ok = tid && tid !== g.id && !checkLink(S.model, g.id, tid, S.linkInfo);
            var sp = S.spans[g.id];
            var row = S.rows[S.rowIndex[g.id]];
            paint(S.dates, {
                linkFrom: { x: xOf(sp.end + 1) + 6, y: row.top + row.height / 2 },
                linkTo: { x: x, y: timeY(clientY) },
                dropTarget: (tid && tid !== g.id) ? tid : null,
                dropValid: !!ok
            });
            g.target = tid;
            return;
        }
        var raw = x - g.x0;
        var delta = Math.round(raw / S.px);
        var o = g.orig;
        // 吸い付く先: いちばん近い独立の親の枠（Option を押している間は吸い付かない）
        var frame = g.alt ? null : nearestFrame(S.model, S.spans, g.id);
        var tipText = null;
        // 下見（後ろのタスクを押した日付）は正典の previewGroup / previewFrame / previewDates（MCP の set-dates と同じ — spec 20261215-2351 D1）。
        // ここで決めるのは手振りの量（何日・どこへ — 吸い付き・前のタスクの終わりまで）だけ
        var r;
        if (g.isParent && g.kind === 'move' && !g.alt) {
            // 親のバーの真ん中: 日付のある子孫（独立の子孫の枠も）と一緒に同じ日数（状態は変えない — 自動の親は子が動くので親も動く）。
            // まとまりの外の前のタスクの終わりより前へは動かさない（中のつながりは一緒に動く — D4）
            g.op = 'group';
            r = OPS.previewGroup(S.model, S, g.id, frame ? snapShift(o, raw, frame, delta) : delta);
            g.items = r.items;
            g.delta = r.delta;
            tipText = groupTipText(r.delta, r.items.filter(function (it) { return it !== g.id; }).length);
        } else if (g.isParent) {
            // 親の端・Option + ドラッグ・日付の無い親の行に引く: 親だけ（子は動かない）→ 独立（D3）
            g.op = 'frame';
            r = OPS.previewFrame(S.model, S, g.id, nextRange(g, o, delta, raw, earliestStart(S.model, S.spans, g.id, S.linkInfo), frame, x));
        } else {
            g.op = 'dates';
            r = OPS.previewDates(S.model, S, g.id, nextRange(g, o, delta, raw, earliestStart(S.model, S.spans, g.id, S.linkInfo), frame, x));
        }
        g.preview = r.preview;
        g.modes = r.modes;
        paint(r.preview, { tipId: g.id, tipText: tipText, modes: r.modes });
    }

    function barIdAt(clientX, clientY) {
        var hitEl = document.elementFromPoint(clientX, clientY);
        var bar = hitEl && hitEl.closest ? hitEl.closest('.outliner-gantt-bar') : null;
        return (bar && S.els.time.contains(bar)) ? bar.getAttribute('data-gantt-id') : null;
    }

    function onDocPointerUp(e) {
        var g = endGesture(false);
        if (!S || !g) { return; }
        if (!g.active) {   // ただのクリック = 行を選ぶ
            selectRow(g.id);
            return;
        }
        e.preventDefault();
        if (g.kind === 'link') {
            var target = barIdAt(e.clientX, e.clientY) || g.target;
            if (target && target !== g.id) { addLink(g.id, target); }
            else { paint(S.dates); }
            return;
        }
        if (!g.preview) { paint(S.dates); return; }
        // 親の枠を決めた（端・Option + ドラッグ・日付の無い親の行に引いた）: 独立にする。掴んだときのバーと同じなら何もしない
        if (g.op === 'frame') { commitDates(g.preview, g.id, { independent: g.id, orig: g.kind === 'create' ? null : g.orig }); }
        else { commitDates(g.preview, g.id); }
    }

    /**
     * 操作の hooks（正典の操作に渡す）: 変える直前に undo の 1 歩（1 回の操作 = 1 回の undo）・列を足したら outline の列も Database Mode と
     * 同じ形に（materialize — 欄を出している間は列はもうある — 出したときに足した。念のため同じ道を残す）
     */
    function uiHooks() {
        return {
            beforeChange: function () { S.ctx.pushUndo(); },
            ensureOutlineColumn: S.ctx.ensureOutlineColumn ? function () { S.ctx.ensureOutlineColumn(); } : null
        };
    }

    /**
     * 下見の日付を確定する（変わったノードだけ書く — 正典 commitPreview）。1 回の操作 = 1 回の undo。
     * opts.independent = 親の枠を決めた（端・Option + ドラッグ・引いた — spec 20261211-1109 D3）: その親を独立に（印を外し、枠を
     * 自分の日付に）。opts.orig = 掴んだときのバー（同じなら何もしない — 状態も変えない）
     */
    function commitDates(preview, focusId, opts) {
        if (!OPS.commitPreview(S.model, S, preview, opts, uiHooks())) { paint(S.dates); return; }
        finishEdit(focusId);
    }
    /** 書いたあと: その行を選び、保存して描き直す（表の日付のセルも。欄も一緒に描き直す。欄の focus はそのまま） */
    function finishEdit(focusId) {
        S.selectedId = focusId;
        if (S.ctx.setFocusedNodeId) { S.ctx.setFocusedNodeId(focusId); }
        S.ctx.scheduleSync();
        S.ctx.rerender();
    }

    // ───────────────────────────── 親の状態を変える操作（spec 20261211-1109 D3。どれも 1 回の undo） ─────────────────────────────

    /**
     * 独立の親を自動に戻す（子に合わせる — 親の右クリック・⚠・子の「親を子に合わせる」・選んで Delete）: 印を付け、自分の日付を
     * 捨てて子の最初〜最後（子に日付が無ければ空）。バーが伸びたら後ろを押す（model を変えるのは正典 fitToChildrenOp — MCP と同じ）
     */
    function fitToChildren(id) {
        if (!S) { return; }
        if (OPS.fitToChildren(S.model, S, id, uiHooks())) { finishEdit(id); }
    }
    /** 自動の親を今の日付（子の最初〜最後）で独立させる（親の右クリック「この日付で独立させる」— 正典 makeIndependentOp） */
    function makeIndependent(id) {
        if (!S) { return; }
        if (OPS.makeIndependent(S.model, S, id, uiHooks())) { finishEdit(id); }
    }
    /**
     * ⚠ の「枠を子に合わせて広げる」（独立のまま）: 枠 = 枠と子の範囲を合わせた範囲。枠の終わりが延びたら後ろを押す。前のタスクの終わりより
     * 前へは広げない（枠の端のドラッグ・子の「合わせる」と同じ — earliestStart）。行ける所まで広げて知らせる（正典 widenFrameOp）
     */
    function widenFrame(id) {
        if (!S) { return; }
        var r = OPS.widenFrame(S.model, S, id, uiHooks());
        if (r.changed) { finishEdit(id); }
        if (r.clamped) { showToast(widenClampedMessage(r.frame)); }
    }
    function widenClampedMessage(f) {
        return t('outlinerGanttWidenClamped', 'It cannot start before its predecessor ends, so the frame was widened only back to {date}.')
            .replace('{date}', formatDay(f.start));
    }
    /**
     * 子の右クリック「開始日を親の開始日に合わせる」「終了日を親の終了日に合わせる」: その端だけ動かす（開始日と終了日が逆になる
     * ときは長さを保って動かす）。前のタスクの終わりより前へは行かない — 行けないときは行ける所まで動かして知らせる。後ろは押す
     * （正典 alignToParentOp）
     */
    function alignToParent(id, which) {
        if (!S) { return; }
        var r = OPS.alignToParent(S.model, S, id, which, uiHooks());
        if (r.changed) { finishEdit(id); }
        if (r.clamped) { showToast(alignClampedMessage(r.next)); }
    }
    function alignClampedMessage(next) {
        return t('outlinerGanttAlignClamped', 'It cannot start before its predecessor ends, so it was moved only as far as {date}.')
            .replace('{date}', formatDay(next.start));
    }

    /** 依存関係をつなぐ（正典 addLinkOp — 輪・親と子は断って知らせる。つないだ時点で後ろが前と重なっていたら、同じ undo の中でずらす） */
    function addLink(from, to) {
        var r = OPS.addLink(S.model, S, from, to, uiHooks());
        if (!r.ok) {
            paint(S.dates);
            if (r.why === 'cycle' || r.why === 'family') {
                showToast(r.why === 'cycle'
                    ? t('outlinerGanttCycle', 'These two cannot be linked: the dependencies would go round in a circle.')
                    : t('outlinerGanttFamily', 'A task and its parent or child cannot be linked.'));
            }
            return;   // 自分・もうある: 何もしない
        }
        _selectedLink = { from: from, to: to };
        S.ctx.scheduleSync();
        S.ctx.rerender();
    }

    /** 依存関係を外す（使っていないもの — 親と子のあいだ・輪の上 — も同じ。正典 removeLinkOp） */
    function removeLink(from, to) {
        if (!S) { return; }
        if (!OPS.removeLink(S.model, from, to, uiHooks())) { return; }
        _selectedLink = null;
        S.ctx.scheduleSync();
        S.ctx.rerender();
    }

    /**
     * バーの日付を消す（右クリックの「日付を消す」・バーを選んで Delete — D8）。ノードは残し、1 回の undo。依存関係（node.gantt.deps と、
     * ほかのノードの deps のこのノード）は消さない — 日付の無い間は線を描かず、日付が戻るとまた描く（正典 clearDatesOp）
     */
    function clearDates(id) {
        if (!S) { return; }
        if (!OPS.clearDates(S.model, S, id, uiHooks())) { return; }
        S.ctx.scheduleSync();
        S.ctx.rerender();
    }

    // ───────────────────────────── 右クリック・知らせ ─────────────────────────────

    function onTimeContextMenu(e) {
        if (!S) { return; }
        e.preventDefault();
        var hit = e.target.closest && e.target.closest('.outliner-gantt-link-hit');
        var warn = e.target.closest && e.target.closest('.outliner-gantt-warn');
        var bar = e.target.closest && e.target.closest('.outliner-gantt-bar');
        if (hit) {
            var from = hit.getAttribute('data-from'), to = hit.getAttribute('data-to');
            focusRoot();
            selectLink(from, to);
            openMenu(e.clientX, e.clientY, [[t('outlinerGanttRemoveLink', 'Remove dependency'), function () { removeLink(from, to); }, true]],
                { kind: 'link', from: from, to: to });
            return;
        }
        if (warn) {
            var wid = warn.getAttribute('data-gantt-id');
            if (!wid || !has(S.rowIndex, wid)) { return; }
            focusRoot();
            selectRow(wid);
            openWarnMenu(wid, e.clientX, e.clientY);
            return;
        }
        if (bar) {
            var id = bar.getAttribute('data-gantt-id');
            var items = barMenuItems(id);
            if (!items.length) { return; }
            focusRoot();
            selectRow(id);
            openMenu(e.clientX, e.clientY, items, { kind: 'bar', id: id });
        }
    }
    /**
     * バーの右クリックの項目（spec 20261211-1109 D3）:
     *  - 独立の親: 子に合わせる（子に日付が無ければ「日付を消す」— 同じく自動に戻る）/ 自動の親: この日付で独立させる
     *  - 子（葉・独立の親の枠）: 開始日を親の開始日に合わせる・終了日を親の終了日に合わせる・親を子に合わせる（親が独立のとき）
     *  - 葉: 日付を消す
     */
    function barMenuItems(id) {
        var sp = S.spans[id];
        if (!sp || !has(S.rowIndex, id)) { return []; }
        var items = [];
        if (sp.summary && sp.independent && sp.childSpan) {
            items.push([t('outlinerGanttFitToChildren', 'Fit to its children'), function () { fitToChildren(id); }]);
        } else if (sp.summary && !sp.independent) {
            items.push([t('outlinerGanttMakeIndependent', 'Keep these dates (independent of its children)'), function () { makeIndependent(id); }]);
        }
        var node = nodeOf(S.model, id);
        var pid = node ? node.parentId : null;
        var psp = (pid && has(S.spans, pid)) ? S.spans[pid] : null;
        // 端を合わせるのは自分の日付を持つバー（葉・独立の親の枠）だけ。自動の親（子から）は子を動かす
        if (psp && psp.summary && (!sp.summary || sp.independent)) {
            items.push([t('outlinerGanttAlignStart', 'Align the start with its parent\'s start'), function () { alignToParent(id, 'start'); }]);
            items.push([t('outlinerGanttAlignEnd', 'Align the end with its parent\'s end'), function () { alignToParent(id, 'end'); }]);
        }
        if (psp && psp.independent && psp.childSpan) {
            items.push([t('outlinerGanttFitParent', 'Fit the parent to its children'), function () { fitToChildren(pid); }]);
        }
        if (!sp.summary) {
            items.push([t('outlinerGanttClearDates', 'Clear dates'), function () { clearDates(id); }, true]);
        } else if (sp.independent && !sp.childSpan) {
            items.push([t('outlinerGanttClearDates', 'Clear dates'), function () { fitToChildren(id); }, true]);
        }
        return items;
    }
    /** ⚠ のメニュー（子が枠からはみ出している独立の親）: 子に合わせる・枠を子に合わせて広げる（独立のまま） */
    function openWarnMenu(id, x, y) {
        openMenu(x, y, [
            [t('outlinerGanttFitToChildren', 'Fit to its children'), function () { fitToChildren(id); }],
            [t('outlinerGanttWidenFrame', 'Widen this frame to its children (stays independent)'), function () { widenFrame(id); }]
        ], { kind: 'warn', id: id });
    }

    /** メニューの相手がまだあるか（描き直したあと。無ければメニューを閉じる — 押しても何も起きないメニューを残さない） */
    function menuTargetAlive() {
        var m = _menuTarget;
        if (!m || !S) { return false; }
        if (m.kind === 'link') {
            return has(S.rowIndex, m.from) && has(S.rowIndex, m.to) && depsOf(S.model, m.to).indexOf(m.from) >= 0;
        }
        var sp = S.spans[m.id];
        if (m.kind === 'warn') { return has(S.rowIndex, m.id) && overflowDays(sp) > 0; }
        return has(S.rowIndex, m.id) && !!sp;
    }

    function openMenu(x, y, items, target) {
        closeMenu();
        _menuTarget = target || null;
        var menu = el('div', 'outliner-context-menu outliner-gantt-menu');
        items.forEach(function (it) {
            var item = el('div', 'outliner-context-menu-item' + (it[2] ? ' danger' : ''));
            var label = el('span', 'context-menu-label');
            label.textContent = it[0];
            item.appendChild(label);
            item.addEventListener('mousedown', function (ev) { ev.preventDefault(); });
            item.addEventListener('click', function (ev) {
                ev.stopPropagation();
                closeMenu();
                it[1]();
            });
            menu.appendChild(item);
        });
        menu.addEventListener('contextmenu', function (ev) { ev.preventDefault(); });
        document.body.appendChild(menu);
        if (window.__menuPlacement && window.__menuPlacement.place) { window.__menuPlacement.place(menu, { x: x, y: y }); }
        else { menu.style.left = x + 'px'; menu.style.top = y + 'px'; }
        _menuEl = menu;
        _menuOutside = function (ev) { if (_menuEl && !_menuEl.contains(ev.target)) { closeMenu(); } };
        setTimeout(function () { if (_menuEl === menu) { document.addEventListener('mousedown', _menuOutside, true); } }, 0);
    }
    function closeMenu() {
        if (_menuOutside) { document.removeEventListener('mousedown', _menuOutside, true); _menuOutside = null; }
        if (_menuEl && _menuEl.parentNode) { _menuEl.parentNode.removeChild(_menuEl); }
        _menuEl = null;
        _menuTarget = null;
    }

    function showToast(msg) {
        if (!_shell || !_shell.toast) { return; }
        var toast = _shell.toast;
        toast.textContent = msg;
        toast.classList.add('is-visible');
        clearTimeout(_toastTimer);
        _toastTimer = setTimeout(function () { toast.classList.remove('is-visible'); }, 4000);
    }

    // ───────────────────────────── 表と欄の境目（D3） ─────────────────────────────

    function onSplitterDown(e) {
        if (!S || !_shell || e.button !== 0) { return; }
        e.preventDefault();
        e.stopPropagation();
        if (_splitterUp) { _splitterUp(); }   // 前のドラッグの残り（離したのを受け取れなかった）を片付ける
        var sh = _shell;
        var x0 = e.clientX, w0 = sh.leftW || MIN_LEFT_W;
        var total = sh.split.clientWidth || 800;
        var maxW = Math.max(MIN_LEFT_W, total - MIN_PANE_W);
        sh.pane.classList.add('is-resizing');
        // webview（iframe）の外で離しても pointerup を受け取る。受け取れなかったら、次の動き（ボタンが離れている）で離したとみなす
        try { sh.splitter.setPointerCapture(e.pointerId); } catch (er) { /* noop */ }
        function mv(ev) {
            if (_shell !== sh) { return; }
            if (ev.buttons === 0) { up(); return; }
            var w = Math.min(maxW, Math.max(MIN_LEFT_W, w0 + ev.clientX - x0));
            _leftWidth = w;
            sh.leftW = w;
            sh.split.style.setProperty('--outliner-gantt-left-w', w + 'px');
        }
        function up() {
            if (_splitterUp !== up) { return; }
            document.removeEventListener('pointermove', mv, true);
            document.removeEventListener('pointerup', up, true);
            document.removeEventListener('pointercancel', up, true);
            _splitterUp = null;
            sh.pane.classList.remove('is-resizing');
            requestRefresh();   // 欄が広がったら時間軸を足す
        }
        _splitterUp = up;
        document.addEventListener('pointermove', mv, true);
        document.addEventListener('pointerup', up, true);
        document.addEventListener('pointercancel', up, true);
    }

    /**
     * 欄を外す（データベースビュー以外を描く・欄を隠す・ファイルを切り替えて隠す .out になった — outliner.js の renderTree の入口・
     * setViewMode。L-20261109-view-mode-residue-on-switch）。表を元の場所へ戻す。何度呼んでもよい
     */
    function destroy() {
        endGesture(true);
        closeMenu();
        cancelRefresh();
        _refreshAfterGesture = false;
        _geoDirty = false;
        _timeDownHandled = false;
        if (_splitterUp) { _splitterUp(); }
        clearTimeout(_toastTimer);
        _toastTimer = null;
        unwrap();
        S = null;
        _selectedLink = null;
    }

    return {
        render: render,
        destroy: destroy,
        isActive: function () { return !!S; },
        requestRefresh: requestRefresh,
        setSelectedRow: setSelectedRow,
        revealRow: revealRow,
        notify: function (msg) { showToast(msg); },
        hasFocus: paneHasFocus,
        /** 欄に focus を（undo / redo のあと — 選ぶ行が無いとき。この webview に focus があるときだけ） */
        focus: function () { if (S && docHasFocus()) { focusRoot(); } },
        ensureColumns: ensureColumns,
        prepareColumns: prepareColumns,
        planColumns: planColumns,
        materializeColumns: materializeColumns,
        columnLabels: columnLabels,
        pushAfterDateEdit: pushAfterDateEdit,
        remapGantt: remapGantt,
        renameDepsIn: renameDepsIn,
        // 欄の操作が model を変える所の正典（画面のドラッグ・右クリック・「使う列」・目盛りと MCP の fractal_database — spec 20261215-2351 D1）
        ops: OPS,
        SCALES: SCALES,
        ROLE_KEYS: ROLE_KEYS,
        // 計算（テスト用にも公開）
        parseDay: parseDay,
        formatDay: formatDay,
        todayDay: todayDay,
        resolveColumns: resolveColumns,
        collectOwnDates: collectOwnDates,
        computeSpans: computeSpans,
        parentModes: parentModes,
        groupItems: groupItems,
        groupMinDelta: groupMinDelta,
        nearestFrame: nearestFrame,
        overflowDays: overflowDays,
        depsOf: depsOf,
        setDeps: setDeps,
        addDep: addDep,
        removeDep: removeDep,
        analyzeLinks: analyzeLinks,
        checkLink: checkLink,
        pushSuccessors: pushSuccessors,
        earliestStart: earliestStart,
        updateSpansUp: updateSpansUp,
        valueForColumn: valueForColumn,
        labelText: labelText,
        COLUMN_NAMES: COLUMN_NAMES,
        COLUMN_IDS: COLUMN_IDS,
        PX_PER_DAY: PX_PER_DAY,
        LINK_GAP: LINK_GAP,
        ARROW_LEN: ARROW_LEN,
        // テスト・調べもの用: 操作の間だけ document に付けるリスナー・表を包んだ入れ物（と observer）が残っていないか
        _hasDocumentListeners: function () { return !!(_docHandlers || _menuOutside || _splitterUp); },
        _hasShell: function () { return !!_shell; }
    };
})();

// Node.js module exports（テスト用）
if (typeof module !== 'undefined' && module.exports) {
    module.exports = OutlinerGantt;
}
