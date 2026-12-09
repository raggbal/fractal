/**
 * outliner-gantt.js — アウトライナーの Gantt Mode（4 つ目の表示モード。spec 20261207-1301-outliner-gantt）
 *
 * - 行 = 表示中のノード。折りたたみ・検索の絞り込み・タスクのフィルタ・スコープは outliner.js が決めて ctx.rows で渡す
 *   （Database Mode の renderTableMode と同じ並び）。
 * - 開始日・終了日・担当者は Database Mode の列（model.columns / node.columnValues）をそのまま使う。どの列かは model.gantt
 *   （{ start, end, assignee, scale } — outliner-model.js の normalizeGanttSettings）。
 * - 依存関係（「A が終わったら B を始める」）は後ろのノードに node.gantt.deps = [前のノードの id, …]。
 * - 親（日付のある子孫を持つノード）のバーは子の最初と最後から自動で、手では動かさない。子に日付が無ければ自分の日付。
 *
 * 上半分は DOM を使わない計算（日付・バーの範囲・輪の判定・後ろをずらす）で、module.exports でテストから呼べる。
 * 下半分が描画と操作。操作は 1 回の手振り（ドラッグ）= 1 回の undo（確定の直前に ctx.pushUndo）。
 */
// eslint-disable-next-line no-unused-vars
var OutlinerGantt = (function () {
    'use strict';

    // ───────────────────────────── 日付（日の番号 = 1970-01-01 からの日数・UTC） ─────────────────────────────

    var DAY_MS = 86400000;
    var SCALES = ['day', 'week', 'month'];

    function dayFromYMD(y, m, d) {
        var dt = new Date(0);
        dt.setUTCFullYear(y, m - 1, d);   // Date.UTC は 0〜99 年を 1900 年代にするので使わない
        return Math.round(dt.getTime() / DAY_MS);
    }
    function ymdOf(day) {
        var dt = new Date(day * DAY_MS);
        return { y: dt.getUTCFullYear(), m: dt.getUTCMonth() + 1, d: dt.getUTCDate(), wd: dt.getUTCDay() };
    }
    /** 'YYYY-MM-DD' / 'YYYY-MM-DDTHH:MM'（Database Mode の Date / Date & Time の値）→ 日の番号。読めなければ null */
    function parseDay(v) {
        if (typeof v !== 'string') { return null; }
        var m = /^(\d{4})-(\d{2})-(\d{2})(?:T\d{2}:\d{2})?$/.exec(v.trim());
        if (!m) { return null; }
        var y = +m[1], mo = +m[2], d = +m[3];
        if (y < 1 || mo < 1 || mo > 12 || d < 1 || d > 31) { return null; }
        var day = dayFromYMD(y, mo, d);
        var p = ymdOf(day);
        if (p.y !== y || p.m !== mo || p.d !== d) { return null; }   // 2 月 30 日など
        return day;
    }
    function pad2(n) { return (n < 10 ? '0' : '') + n; }
    function formatDay(day) {
        var p = ymdOf(day);
        var ys = String(p.y);
        while (ys.length < 4) { ys = '0' + ys; }
        return ys + '-' + pad2(p.m) + '-' + pad2(p.d);
    }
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
    function columnById(model, id) {
        if (!id || !model || !Array.isArray(model.columns)) { return null; }
        for (var i = 0; i < model.columns.length; i++) {
            if (model.columns[i] && model.columns[i].id === id) { return model.columns[i]; }
        }
        return null;
    }
    function isDateColumn(c) { return !!c && (c.type === 'date' || c.type === 'datetime'); }
    function isAssigneeColumn(c) { return !!c && c.type === 'multiselect'; }
    function roleAccepts(role, c) { return role === 'assignee' ? isAssigneeColumn(c) : isDateColumn(c); }
    function normName(s) { return String(s || '').trim().toLowerCase(); }
    function ganttSettings(model) {
        var g = model && model.gantt;
        return (g && typeof g === 'object' && !Array.isArray(g)) ? g : {};
    }

    /** model.gantt が指す列（書いてある割り当てだけ。無い・形が合わない列は null。開始と終了に同じ列は使わない） */
    function resolveColumns(model) {
        var g = ganttSettings(model);
        var start = columnById(model, g.start);
        var end = columnById(model, g.end);
        var assignee = columnById(model, g.assignee);
        start = isDateColumn(start) ? start : null;
        end = (isDateColumn(end) && end !== start) ? end : null;
        return { start: start, end: end, assignee: isAssigneeColumn(assignee) ? assignee : null };
    }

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
     * Gantt Mode の列の割り当て（D1）を決める。model は書き換えない — 描くだけでは .out を変えない（表示モードのボタンは
     * Mindmap → Gantt → Outliner と順に送るので、通っただけで列が増えては困る）。足すのは materializeColumns
     * （Gantt で初めて日付・依存関係を書く操作の中 = その操作と同じ undo）。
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

    /** ノード自身の開始日・終了日（両方そろって開始 ≤ 終了のときだけ。片方だけ・逆はバーを出さない） */
    function ownDates(node, cols) {
        if (!node || !cols || !cols.start || !cols.end) { return null; }
        var cv = (node.columnValues && typeof node.columnValues === 'object') ? node.columnValues : {};
        var s = parseDay(has(cv, cols.start.id) ? cv[cols.start.id] : null);
        var e = parseDay(has(cv, cols.end.id) ? cv[cols.end.id] : null);
        if (s === null || e === null || s > e) { return null; }
        return { start: s, end: e };
    }
    /** id → 自分の日付（ownDates があるノードだけ） */
    function collectOwnDates(model, cols) {
        var out = dict();
        for (var id in model.nodes) {
            if (!has(model.nodes, id)) { continue; }
            var d = ownDates(model.nodes[id], cols);
            if (d) { out[id] = d; }
        }
        return out;
    }
    function cloneDates(dates) {
        var out = dict();
        for (var id in dates) { if (has(dates, id)) { out[id] = { start: dates[id].start, end: dates[id].end }; } }
        return out;
    }
    /**
     * id → バー { start, end, summary }。日付のある子孫を持つノードは子のバーの最初〜最後（summary = 親のバー・自動）、
     * それ以外は自分の日付（dates）。どちらも無ければ null。
     */
    function computeSpans(model, dates) {
        var spans = dict();
        var visiting = dict();
        function visit(id) {
            if (has(spans, id)) { return spans[id]; }
            var n = nodeOf(model, id);
            if (!n || visiting[id]) { return null; }
            visiting[id] = true;
            var lo = null, hi = null;
            var kids = Array.isArray(n.children) ? n.children : [];
            for (var i = 0; i < kids.length; i++) {
                var s = visit(kids[i]);
                if (!s) { continue; }
                if (lo === null || s.start < lo) { lo = s.start; }
                if (hi === null || s.end > hi) { hi = s.end; }
            }
            var res = null;
            if (lo !== null) { res = { start: lo, end: hi, summary: true }; }
            else if (has(dates, id)) { res = { start: dates[id].start, end: dates[id].end, summary: false }; }
            visiting[id] = false;
            spans[id] = res;
            return res;
        }
        for (var id in model.nodes) { if (has(model.nodes, id)) { visit(id); } }
        return spans;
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
    function ancestorsOrSelf(model, id) {
        var out = [];
        var seen = dict();
        var cur = id;
        while (nodeOf(model, cur) && !seen[cur]) {
            seen[cur] = true;
            out.push(cur);
            cur = model.nodes[cur].parentId;
        }
        return out;
    }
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
    /** id（とその祖先 — 親のバーは子を含む）の前のタスクが終わった次の日（使っている依存関係だけ）。前が無ければ null */
    function earliestStart(model, spans, id, info) {
        info = info || analyzeLinks(model);
        var lo = null;
        var chain = ancestorsOrSelf(model, id);
        for (var i = 0; i < chain.length; i++) {
            var ps = info.preds[chain[i]] || [];
            for (var j = 0; j < ps.length; j++) {
                var sp = spans[ps[j]];
                if (sp && (lo === null || sp.end + 1 > lo)) { lo = sp.end + 1; }
            }
        }
        return lo;
    }
    /**
     * D3: 前のタスクと重なる後ろのタスクを、重ならないように後ろへずらす（前へは戻さない・長さは変えない）。
     * changedIds（日付を変えたノード）から、使っている依存関係をたどった先だけを見る（関係の無い重なりは動かさない）。
     * 位相順に 1 つのノードを 1 回だけ見る（start = max(今の start, 前の end + 1)）。後ろが親のバーなら、その中で自分の日付の
     * バーを出しているノードを全部同じだけずらす（親のバーの自分の日付 = 隠れている列の値は書き換えない）。
     * 変えたノードとその祖先・子孫は押し返さない。dates を書き換え、ずらしたノードの id を返す。info = analyzeLinks（省略可）
     */
    function pushSuccessors(model, dates, changedIds, info) {
        if (!changedIds || !changedIds.length) { return []; }
        info = info || analyzeLinks(model);
        if (!info.valid.length) { return []; }
        var affected = dict();
        var pinned = dict();
        function markChanged(id) { ancestorsOrSelf(model, id).forEach(function (a) { affected[a] = true; }); }
        changedIds.forEach(function (id) {
            if (!nodeOf(model, id)) { return; }
            markChanged(id);
            ancestorsOrSelf(model, id).forEach(function (a) { pinned[a] = true; });
            descendantsOrSelf(model, id).forEach(function (d) { pinned[d] = true; });
        });
        var spans = computeSpans(model, dates);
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
            var any = false;
            for (var i = 0; i < sub.length; i++) {
                var x = sub[i];
                var d = has(dates, x) ? dates[x] : null;
                var sx = spans[x];
                if (!d || !sx || sx.summary || pinned[x]) { continue; }
                dates[x] = { start: d.start + delta, end: d.end + delta };
                moved[x] = true;
                markChanged(x);
                any = true;
            }
            if (any) { spans = computeSpans(model, dates); }
        }
        return Object.keys(moved);
    }
    /** 列に書く値（Date は YYYY-MM-DD、Date & Time は今の時刻を残す — 無ければ 00:00） */
    function valueForColumn(col, day, old) {
        var s = formatDay(day);
        if (!col || col.type !== 'datetime') { return s; }
        var m = (typeof old === 'string') ? /T(\d{2}:\d{2})/.exec(old) : null;
        return s + 'T' + (m ? m[1] : '00:00');
    }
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
        if (!has(dates, nodeId)) { return { ids: [] }; }
        var moved = pushSuccessors(model, dates, [nodeId]);
        for (var i = 0; i < moved.length; i++) { writeDates(model, cols, moved[i], dates[moved[i]]); }
        return { ids: moved, start: s.id, end: e.id };
    }

    // ───────────────────────────── 描画 ─────────────────────────────

    var PX_PER_DAY = { day: 28, week: 12, month: 4 };
    var ROW_H = 28;
    var BAR_H = 16;
    var SUMMARY_H = 8;
    var DRAG_THRESHOLD = 3;
    var DATE_COL_W = 84;
    var ASSIGNEE_COL_W = 96;
    var MIN_LEFT_W = 240;
    var MAX_RANGE_DAYS = { day: 3 * 366, week: 10 * 366, month: 50 * 366 };
    var SVG_NS = 'http://www.w3.org/2000/svg';

    var S = null;              // 今の描画（model / ctx / DOM / 日付）
    var _gesture = null;       // 押している間の操作
    var _docHandlers = null;   // 操作の間だけ document に付けるリスナー
    var _menuEl = null;        // 右クリックのメニュー（document.body の直下）
    var _menuOutside = null;
    var _toastTimer = null;
    var _leftWidth = 420;      // 左の表の幅（この画面を開いている間だけ覚える）
    var _selectedLink = null;  // { from, to }
    // 次の描き直しで面に focus を戻す: Gantt 自身の操作（ドラッグ・名前・目盛り・列・折りたたみ）の描き直しだけ。外からの変更
    // （MCP・S3 同期・ファイル切替）の描き直しでは focus を奪わない（outliner.js の applyExternalUpdate と同じ決まり — focus を
    // 動かすと VS Code がこのパネルを前に出す）
    var _refocusOnRender = false;
    var _shownObserver = null; // 隠れている間に描いたとき、見えるようになるのを待つ（ResizeObserver）
    var _shownRaf = 0;
    var _view = { key: undefined, leftDay: null, top: 0, centerDay: null, notice: false };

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
    function firstLine(text) { return String(text || '').split('\n')[0]; }

    function computeRange(rows, spans, today, scale, minDays) {
        var lo = null, hi = null;
        for (var i = 0; i < rows.length; i++) {
            var s = spans[rows[i].id];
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

    function dedupeRows(rows) {
        var seen = dict();
        var out = [];
        for (var i = 0; i < rows.length; i++) {
            var r = rows[i];
            if (!r || !r.id || seen[r.id]) { continue; }
            seen[r.id] = true;
            out.push(r);
        }
        return out;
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

    /**
     * 描く。outliner.js の renderTree が treeEl を空にしてから呼ぶ。描くだけでは model を書き換えない（列を足すのは
     * 初めて日付を書く操作の中 — materialize）。
     * ctx = { i18n, rows: [{ id, depth, match? }], fileKey, focusedNodeId, setFocusedNodeId, pushUndo, scheduleSync,
     *         rerender, ensureOutlineColumn, toggleCollapse, renameNode, addTask, searching }
     */
    function render(model, treeEl, ctx) {
        endGesture(true);
        closeMenu();
        stopWatchingShown();
        var refocus = _refocusOnRender;
        _refocusOnRender = false;
        ctx = ctx || {};
        if (_view.key !== ctx.fileKey) {   // 別のファイル（初めて開いた）: 今日のあたりから見せる
            _view = { key: ctx.fileKey, leftDay: null, top: 0, centerDay: null, notice: true };
            _selectedLink = null;
        }
        var plan = planColumns(model, { labels: columnLabels(ctx.i18n) });
        var cols = { start: plan.start, end: plan.end, assignee: plan.assignee };
        var scale = (model.gantt && SCALES.indexOf(model.gantt.scale) >= 0) ? model.gantt.scale : 'day';   // 知らない目盛りは日で描く（値は残す）
        var px = PX_PER_DAY[scale];
        var rows = dedupeRows(ctx.rows || []);
        var dates = collectOwnDates(model, cols);
        var spans = computeSpans(model, dates);
        var today = todayDay();
        var leftW = Math.max(MIN_LEFT_W, _leftWidth);
        var avail = Math.max(600, (treeEl.clientWidth || 0) - leftW);   // 隠れている間（幅 0）は 600px として決め、見えたら確かめる
        var range = computeRange(rows, spans, today, scale, Math.ceil(avail / px) + 1);
        var rowIndex = dict();
        rows.forEach(function (r, i) { rowIndex[r.id] = i; });
        S = {
            model: model, treeEl: treeEl, ctx: ctx, i18n: ctx.i18n || {}, plan: plan, cols: cols, scale: scale, px: px,
            rows: rows, rowIndex: rowIndex, dates: dates, spans: spans, today: today, range: range, leftW: leftW,
            linkInfo: analyzeLinks(model),
            selectedId: (ctx.focusedNodeId && has(rowIndex, ctx.focusedNodeId)) ? ctx.focusedNodeId : null,
            els: {}
        };
        if (_selectedLink && !(has(rowIndex, _selectedLink.from) && has(rowIndex, _selectedLink.to)
            && depsOf(model, _selectedLink.to).indexOf(_selectedLink.from) >= 0)) {
            _selectedLink = null;
        }
        buildDom();
        paint(dates);
        restoreScroll();
        if (refocus && docHasFocus()) { focusRoot(); }
    }

    function docHasFocus() {
        try { return document.hasFocus(); } catch (e) { return false; }
    }
    /** focus がこの面（の中）にあるか */
    function rootHasFocus() {
        return !!(S && S.els.root && S.els.root.contains(document.activeElement)) && docHasFocus();
    }
    /** Gantt 自身の操作のあとの描き直し（focus が面にあったら、描き直したあとも面に戻す） */
    function rerenderOwn(keepFocus) {
        if (!S) { return; }
        _refocusOnRender = (keepFocus === undefined) ? rootHasFocus() : !!keepFocus;
        try { S.ctx.rerender(); } finally { _refocusOnRender = false; }
    }
    /**
     * D1: Gantt の列を model に書く（新しい列を足し、model.gantt に列の id）。日付・依存関係を書く操作が、その操作の
     * pushUndo のすぐあとに呼ぶ（undo 1 回で列ごと戻る）。outline の列が無ければそれも（Database Mode と同じ形）
     */
    function materialize() {
        if (!S) { return; }
        if (materializeColumns(S.model, S.plan) && S.ctx.ensureOutlineColumn) { S.ctx.ensureOutlineColumn(); }
        S.plan.pending = {};
        S.plan.adds = [];
    }
    /**
     * 同じ名前の既にある列（値の入っているもの）を使うときは、最初に知らせる（ファイルを開いて初めて描いたとき 1 回 — 列を
     * 取り違えていれば「使う列」で変えられる）
     */
    function showPendingNotice() {
        if (!S || !_view.notice) { return; }
        _view.notice = false;
        var names = [];
        ROLE_KEYS.forEach(function (role) {
            var c = S.cols[role];
            if (!c || !S.plan.pending[role] || S.plan.adds.indexOf(c) >= 0) { return; }
            if (columnHasValues(S.model, c.id)) { names.push(c.name || c.id); }
        });
        if (names.length) {
            showToast(t('outlinerGanttUsingColumns', 'Using the existing columns ({columns}). Change them with Columns.').replace('{columns}', names.join(' / ')));
        }
    }
    function columnHasValues(model, colId) {
        for (var id in model.nodes) {
            if (!has(model.nodes, id)) { continue; }
            var cv = model.nodes[id] && model.nodes[id].columnValues;
            var v = (cv && typeof cv === 'object' && has(cv, colId)) ? cv[colId] : null;
            if (Array.isArray(v) ? v.length > 0 : (v !== null && v !== undefined && v !== '')) { return true; }
        }
        return false;
    }

    function buildDom() {
        var model = S.model;
        var timeW = S.range.days * S.px;
        var root = el('div', 'outliner-gantt' + (S.cols.assignee ? ' has-assignee' : ''));
        root.tabIndex = 0;
        root.setAttribute('data-scale', S.scale);
        root.addEventListener('keydown', onRootKeydown);
        root.addEventListener('dragstart', function (e) { e.preventDefault(); });   // リンク・画像の native の D&D を始めない
        // 「使う列」の面は、その外を押したら閉じる（root の中だけを見る — document にリスナーを残さない）
        root.addEventListener('pointerdown', function (e) {
            var panel = root.querySelector('.outliner-gantt-colmap');
            if (panel && !panel.contains(e.target) && !(e.target.closest && e.target.closest('.outliner-gantt-columns-btn'))) {
                panel.parentNode.removeChild(panel);
            }
        }, true);

        // ── 目盛り・今日・列の割り当て ──
        var tb = el('div', 'outliner-gantt-toolbar');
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
        colsBtn.addEventListener('click', function () { toggleColumnsPanel(colsBtn); });
        tb.appendChild(colsBtn);
        root.appendChild(tb);

        var body = el('div', 'outliner-gantt-body');
        var canvas = el('div', 'outliner-gantt-canvas');
        canvas.style.width = (S.leftW + timeW) + 'px';

        // ── 見出し（左 = 列の名前、右 = 目盛り） ──
        var head = el('div', 'outliner-gantt-head');
        var headLeft = el('div', 'outliner-gantt-head-left');
        headLeft.style.width = S.leftW + 'px';
        [
            ['task', t('outlinerGanttTask', 'Task')],
            ['start', S.cols.start ? S.cols.start.name : ''],
            ['end', S.cols.end ? S.cols.end.name : ''],
            ['assignee', S.cols.assignee ? S.cols.assignee.name : null]
        ].forEach(function (h) {
            if (h[1] === null) { return; }
            var c = el('div', 'outliner-gantt-head-cell outliner-gantt-head-' + h[0]);
            c.textContent = h[1];
            c.title = h[1];
            headLeft.appendChild(c);
        });
        headLeft.appendChild(makeSplitter());
        var headTime = el('div', 'outliner-gantt-head-time');
        headTime.style.width = timeW + 'px';
        buildScaleHeader(headTime);
        head.appendChild(headLeft);
        head.appendChild(headTime);
        canvas.appendChild(head);

        // ── 行（左 = 表、右 = 時間軸） ──
        var main = el('div', 'outliner-gantt-main');
        var left = el('div', 'outliner-gantt-left');
        left.style.width = S.leftW + 'px';
        var time = el('div', 'outliner-gantt-time');
        var timeH = Math.max(1, S.rows.length) * ROW_H;
        time.style.width = timeW + 'px';
        time.style.height = timeH + 'px';
        time.style.setProperty('--outliner-gantt-w', timeW + 'px');   // 線・行の帯の幅と高さ（入れ物は大きさ 0 の層）
        time.style.setProperty('--outliner-gantt-h', timeH + 'px');
        var grid = el('div', 'outliner-gantt-grid');
        buildGrid(grid);
        time.appendChild(grid);
        var lanes = el('div', 'outliner-gantt-lanes');
        var rowEls = [];
        var laneEls = [];
        S.rows.forEach(function (r, i) {
            var node = model.nodes[r.id];
            var rowEl = buildRow(r, node);
            left.appendChild(rowEl);
            rowEls.push(rowEl);
            var lane = el('div', 'outliner-gantt-lane');
            lane.setAttribute('data-gantt-id', r.id);
            lane.style.top = (i * ROW_H) + 'px';
            lanes.appendChild(lane);
            laneEls.push(lane);
        });
        time.appendChild(lanes);
        if (S.today >= S.range.start && S.today <= S.range.end) {
            var todayLine = el('div', 'outliner-gantt-today');
            todayLine.style.left = (xOf(S.today) + Math.floor(S.px / 2) - 1) + 'px';
            todayLine.title = t('outlinerGanttToday', 'Today') + ' ' + formatDay(S.today);
            time.appendChild(todayLine);
        }
        var svg = document.createElementNS(SVG_NS, 'svg');
        svg.setAttribute('class', 'outliner-gantt-links');
        svg.setAttribute('width', String(timeW));
        svg.setAttribute('height', String(Math.max(1, S.rows.length) * ROW_H));
        var defs = document.createElementNS(SVG_NS, 'defs');
        defs.innerHTML = '<marker id="outliner-gantt-arrowhead" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" orient="auto-start-reverse">'
            + '<path class="outliner-gantt-arrowhead" d="M0,0 L8,4 L0,8 z"/></marker>'
            + '<marker id="outliner-gantt-arrowhead-selected" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" orient="auto-start-reverse">'
            + '<path class="outliner-gantt-arrowhead is-selected" d="M0,0 L8,4 L0,8 z"/></marker>'
            + '<marker id="outliner-gantt-arrowhead-invalid" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" orient="auto-start-reverse">'
            + '<path class="outliner-gantt-arrowhead is-invalid" d="M0,0 L8,4 L0,8 z"/></marker>';
        svg.appendChild(defs);
        var linksG = document.createElementNS(SVG_NS, 'g');
        svg.appendChild(linksG);
        time.appendChild(svg);
        var bars = el('div', 'outliner-gantt-bars');
        time.appendChild(bars);
        time.addEventListener('pointerdown', onTimePointerDown);
        time.addEventListener('contextmenu', onTimeContextMenu);
        left.addEventListener('contextmenu', function (e) { e.preventDefault(); });
        // 行（タスク）を足す: outliner の model.addNode と同じ形のノード（スコープ中はスコープのノードの子の末尾）。
        // 検索で絞り込んでいる間は足したノードが見えないので出さない
        if (S.ctx.addTask && !S.ctx.searching) {
            var add = el('button', 'outliner-gantt-add');
            add.type = 'button';
            add.textContent = t('outlinerGanttAddTask', '+ Add task');
            add.addEventListener('click', function () {
                if (!S) { return; }
                S.ctx.pushUndo();
                var id = S.ctx.addTask();
                S.ctx.scheduleSync();
                rerenderOwn();
                if (id) { selectRow(id); beginRename(id); }
            });
            left.appendChild(add);
        }
        left.appendChild(makeSplitter());
        main.appendChild(left);
        main.appendChild(time);
        canvas.appendChild(main);
        if (!S.rows.length) {
            var empty = el('div', 'outliner-gantt-empty');
            empty.textContent = t('outlinerNoItems', 'No items yet');
            canvas.appendChild(empty);
        }
        body.appendChild(canvas);
        body.addEventListener('scroll', function () { rememberScroll(); });
        root.appendChild(body);

        var toast = el('div', 'outliner-gantt-toast');
        toast.setAttribute('role', 'status');
        toast.setAttribute('aria-live', 'polite');
        root.appendChild(toast);

        S.treeEl.appendChild(root);
        S.els = {
            root: root, body: body, canvas: canvas, headLeft: headLeft, left: left, time: time, bars: bars,
            links: linksG, svg: svg, toast: toast, rows: rowEls, lanes: laneEls
        };
    }

    function xOf(day) { return (day - S.range.start) * S.px; }

    function buildScaleHeader(headTime) {
        var r = S.range, px = S.px;
        var top = function (label, from, to) {
            var c = el('div', 'outliner-gantt-tick-top');
            c.style.left = xOf(from) + 'px';
            c.style.width = ((to - from + 1) * px) + 'px';
            // 月（年）の名前は、その月が見えている間は時間軸の左端に残す（左の表の下に隠れない）
            var lab = el('span', 'outliner-gantt-tick-label');
            lab.style.left = S.leftW + 'px';
            lab.textContent = label;
            c.appendChild(lab);
            headTime.appendChild(c);
        };
        var bottom = function (label, from, to, extra) {
            var c = el('div', 'outliner-gantt-tick' + (extra || ''));
            c.style.left = xOf(from) + 'px';
            c.style.width = ((to - from + 1) * px) + 'px';
            c.textContent = label;
            c.setAttribute('data-day', formatDay(from));
            headTime.appendChild(c);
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

    function buildRow(r, node) {
        var row = el('div', 'outliner-gantt-row');
        row.setAttribute('data-gantt-id', r.id);
        if (r.match) { row.classList.add('is-match'); }
        var name = el('div', 'outliner-gantt-cell outliner-gantt-cell-name');
        name.style.paddingLeft = (6 + (r.depth || 0) * 16) + 'px';
        var kids = (node && Array.isArray(node.children)) ? node.children.length : 0;
        var tog = el('span', 'outliner-gantt-toggle');
        if (kids > 0) {
            tog.classList.add(node.collapsed ? 'is-collapsed' : 'is-expanded');
            tog.textContent = node.collapsed ? '\u25B8' : '\u25BE';   // ▸ / ▾
            tog.addEventListener('mousedown', function (e) { e.preventDefault(); });
            tog.addEventListener('click', function (e) {
                e.stopPropagation();
                if (!S || !S.ctx.toggleCollapse) { return; }
                _refocusOnRender = rootHasFocus();   // outliner.js の toggleCollapse が描き直す
                try { S.ctx.toggleCollapse(r.id); } finally { _refocusOnRender = false; }
            });
        }
        name.appendChild(tog);
        if (node && node.checked !== null && node.checked !== undefined) {
            var cb = el('input', 'outliner-gantt-checkbox');
            cb.type = 'checkbox';
            cb.checked = !!node.checked;
            cb.tabIndex = -1;
            cb.addEventListener('change', function () {
                if (!S) { return; }
                S.ctx.pushUndo();
                node.checked = cb.checked;
                S.ctx.scheduleSync();
                rerenderOwn();
            });
            name.appendChild(cb);
            if (node.checked) { row.classList.add('is-done'); }
        }
        var label = el('span', 'outliner-gantt-name');
        var text = firstLine(node && node.text);
        if (typeof OutlinerCell !== 'undefined' && OutlinerCell.renderInlineText) {
            label.innerHTML = OutlinerCell.renderInlineText(text);   // outliner と同じ見た目（escape 済みの HTML）
        } else {
            label.textContent = text;
        }
        label.title = text;
        label.addEventListener('dblclick', function (e) {
            e.preventDefault();
            beginRename(r.id);
        });
        name.appendChild(label);
        row.appendChild(name);
        var sc = el('div', 'outliner-gantt-cell outliner-gantt-cell-date outliner-gantt-cell-start');
        var ec = el('div', 'outliner-gantt-cell outliner-gantt-cell-date outliner-gantt-cell-end');
        row.appendChild(sc);
        row.appendChild(ec);
        if (S.cols.assignee) {
            var ac = el('div', 'outliner-gantt-cell outliner-gantt-cell-assignee');
            assigneeOptions(node).forEach(function (o) {
                var chip = el('span', 'outliner-chip outliner-chip-color-' + (o.color || 'zinc'));
                var cl = el('span', 'outliner-chip-label');
                cl.textContent = o.label || '';
                chip.appendChild(cl);
                ac.appendChild(chip);
            });
            row.appendChild(ac);
        }
        // リンクは開かない（行を選ぶ）。outliner と違う面なのでナビゲーションを止める
        row.addEventListener('click', function (e) {
            var a = e.target.closest && e.target.closest('a');
            if (a) { e.preventDefault(); }
            if (e.target.closest && e.target.closest('.outliner-gantt-toggle, .outliner-gantt-checkbox')) { return; }
            selectRow(r.id);
            try { S.els.root.focus({ preventScroll: true }); } catch (er) { /* noop */ }
        });
        return row;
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

    /** バー・矢印・左の表の日付を dates（操作中は下見の日付）で描き直す */
    function paint(dates, extra) {
        if (!S) { return; }
        extra = extra || {};
        var spans = computeSpans(S.model, dates);
        var bars = S.els.bars;
        bars.innerHTML = '';
        var model = S.model;
        for (var i = 0; i < S.rows.length; i++) {
            var id = S.rows[i].id;
            var sp = spans[id];
            var node = model.nodes[id];
            var rowEl = S.els.rows[i];
            if (rowEl) {
                var cells = rowEl.querySelectorAll('.outliner-gantt-cell-date');
                var raw = (node && node.columnValues) || {};
                var showStart = sp ? formatDay(sp.start) : (S.cols.start && raw[S.cols.start.id]) ? String(raw[S.cols.start.id]).slice(0, 10) : '';
                var showEnd = sp ? formatDay(sp.end) : (S.cols.end && raw[S.cols.end.id]) ? String(raw[S.cols.end.id]).slice(0, 10) : '';
                if (cells[0]) { cells[0].textContent = showStart; }
                if (cells[1]) { cells[1].textContent = showEnd; }
                rowEl.classList.toggle('is-summary', !!(sp && sp.summary));
                rowEl.classList.toggle('is-selected', S.selectedId === id);
            }
            var lane = S.els.lanes[i];
            if (lane) {
                lane.classList.toggle('is-selected', S.selectedId === id);
                lane.classList.toggle('is-creatable', !sp);
            }
            if (!sp) { continue; }
            var bar = el('div', 'outliner-gantt-bar ' + (sp.summary ? 'is-summary' : 'is-task'));
            bar.setAttribute('data-gantt-id', id);
            bar.setAttribute('data-start', formatDay(sp.start));
            bar.setAttribute('data-end', formatDay(sp.end));
            var h = sp.summary ? SUMMARY_H : BAR_H;
            bar.style.left = xOf(sp.start) + 'px';
            bar.style.width = Math.max(2, (sp.end - sp.start + 1) * S.px) + 'px';
            bar.style.top = (i * ROW_H + Math.round((ROW_H - h) / 2)) + 'px';
            bar.title = firstLine(node && node.text) + '  ' + formatDay(sp.start) + ' – ' + formatDay(sp.end)
                + (sp.summary ? '  (' + t('outlinerGanttSummaryHint', 'Set from its children') + ')' : '');
            if (node && node.checked === true) { bar.classList.add('is-done'); }
            if (S.selectedId === id) { bar.classList.add('is-selected'); }
            if (extra.dropTarget === id) { bar.classList.add(extra.dropValid ? 'is-drop-target' : 'is-drop-invalid'); }
            if (!sp.summary) {
                bar.appendChild(el('div', 'outliner-gantt-bar-edge is-start'));
                bar.appendChild(el('div', 'outliner-gantt-bar-edge is-end'));
            }
            var handle = el('div', 'outliner-gantt-link-handle');
            handle.title = t('outlinerGanttLinkHint', 'Drag to another bar: when this one finishes, that one starts');
            bar.appendChild(handle);
            bars.appendChild(bar);
            var who = assigneeOptions(node);
            if (who.length) {
                var tag = el('span', 'outliner-gantt-bar-assignee');
                tag.textContent = who.map(function (o) { return o.label; }).join(' ');
                tag.style.left = (xOf(sp.end + 1) + 16) + 'px';
                tag.style.top = (i * ROW_H) + 'px';
                bars.appendChild(tag);
            }
        }
        paintLinks(spans, extra);
    }

    function linkProblemMessage(why) {
        return why === 'family'
            ? t('outlinerGanttLinkFamilyUnused', 'Not used: a dependency between a task and its parent or child. Right-click to remove it.')
            : t('outlinerGanttLinkCycleUnused', 'Not used: this dependency goes round in a circle. Right-click to remove it.');
    }

    function linkPath(sp, ss, rowP, rowS) {
        var x1 = xOf(sp.end + 1), y1 = rowP * ROW_H + ROW_H / 2;
        var x2 = xOf(ss.start), y2 = rowS * ROW_H + ROW_H / 2;
        var gap = 8;
        if (x2 - gap >= x1 + gap) {
            var mx = x1 + gap;
            return 'M' + x1 + ',' + y1 + ' H' + mx + ' V' + y2 + ' H' + (x2 - 1);
        }
        // 後ろが前の終わりより左（重なっている・すぐ下）: 行のあいだを回り込む
        var midY = (rowS > rowP) ? rowS * ROW_H : (rowS + 1) * ROW_H;
        return 'M' + x1 + ',' + y1 + ' H' + (x1 + gap) + ' V' + midY + ' H' + (x2 - gap) + ' V' + y2 + ' H' + (x2 - 1);
    }

    function paintLinks(spans, extra) {
        var g = S.els.links;
        while (g.firstChild) { g.removeChild(g.firstChild); }
        var links = S.linkInfo.links;
        for (var k = 0; k < links.length; k++) {
            var L = links[k];
            if (!has(S.rowIndex, L.from) || !has(S.rowIndex, L.to)) { continue; }
            var sp = spans[L.from], ss = spans[L.to];
            if (!sp || !ss) { continue; }
            var d = linkPath(sp, ss, S.rowIndex[L.from], S.rowIndex[L.to]);
            var selected = !!(_selectedLink && _selectedLink.from === L.from && _selectedLink.to === L.to);
            var hit = document.createElementNS(SVG_NS, 'path');
            hit.setAttribute('class', 'outliner-gantt-link-hit');
            hit.setAttribute('d', d);
            hit.setAttribute('data-from', L.from);
            hit.setAttribute('data-to', L.to);
            var line = document.createElementNS(SVG_NS, 'path');
            line.setAttribute('class', 'outliner-gantt-link' + (selected ? ' is-selected' : '') + (L.invalid ? ' is-invalid' : ''));
            line.setAttribute('d', d);
            line.setAttribute('data-from', L.from);
            line.setAttribute('data-to', L.to);
            line.setAttribute('marker-end', selected ? 'url(#outliner-gantt-arrowhead-selected)'
                : (L.invalid ? 'url(#outliner-gantt-arrowhead-invalid)' : 'url(#outliner-gantt-arrowhead)'));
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
        }
        if (extra && extra.linkFrom) {
            var p = document.createElementNS(SVG_NS, 'path');
            p.setAttribute('class', 'outliner-gantt-link-preview');
            p.setAttribute('d', 'M' + extra.linkFrom.x + ',' + extra.linkFrom.y + ' L' + extra.linkTo.x + ',' + extra.linkTo.y);
            g.appendChild(p);
        }
    }

    // ───────────────────────────── スクロール ─────────────────────────────

    function rememberScroll() {
        if (!S || !S.els.body) { return; }
        var b = S.els.body;
        // 隠れている間（Notes で md / キャンバスを出している — 大きさ 0）は覚え直さない: scrollLeft は効かず 0 のままなので、
        // 覚えた位置を消してしまう
        if (!b.clientWidth || S.restorePending) { return; }
        _view.leftDay = S.range.start + b.scrollLeft / S.px;
        _view.top = b.scrollTop;
    }
    /**
     * 覚えた位置（無ければ今日を左寄り）へスクロールする。面が隠れている（Notes の outliner は md の updateData を
     * dispatcher より先に受けるので、md から戻るときは隠れたまま描く）ときは、見えて大きさが付いてから戻す。
     */
    function restoreScroll() {
        var b = S.els.body;
        if (!b.clientWidth) {
            S.restorePending = true;
            watchUntilShown();
            return;
        }
        S.restorePending = false;
        var timeView = Math.max(0, b.clientWidth - S.leftW);
        var target;
        if (_view.centerDay !== null) {   // 範囲の外の日（今日）へ: その日を真ん中に
            target = xOf(_view.centerDay) - timeView / 2;
            _view.centerDay = null;
        } else if (_view.leftDay !== null) {
            target = (_view.leftDay - S.range.start) * S.px;
        } else {   // 初めて: 今日（無ければ最初のバー）を左の少し右に
            var first = null;
            for (var i = 0; i < S.rows.length; i++) {
                var sp = S.spans[S.rows[i].id];
                if (sp && (first === null || sp.start < first)) { first = sp.start; }
            }
            var anchor = (S.today >= S.range.start && S.today <= S.range.end) ? S.today : (first !== null ? first : S.range.start);
            target = xOf(anchor) - Math.min(timeView / 4, 7 * S.px);
        }
        b.scrollLeft = Math.max(0, target);
        b.scrollTop = _view.top || 0;
        rememberScroll();
        showPendingNotice();
    }
    function stopWatchingShown() {
        if (_shownObserver) {
            try { _shownObserver.disconnect(); } catch (e) { /* noop */ }
            _shownObserver = null;
        }
        if (_shownRaf) {
            try { cancelAnimationFrame(_shownRaf); } catch (e2) { /* noop */ }
            _shownRaf = 0;
        }
    }
    /** 面に大きさが付くのを 1 回だけ待つ（ResizeObserver。無ければ requestAnimationFrame）。描き直し・destroy でやめる */
    function watchUntilShown() {
        stopWatchingShown();
        var mine = S;
        var b = S.els.body;
        function check() {
            if (S !== mine) { stopWatchingShown(); return true; }
            if (!b.clientWidth) { return false; }
            stopWatchingShown();
            onShown();
            return true;
        }
        if (typeof ResizeObserver === 'function') {
            _shownObserver = new ResizeObserver(function () { check(); });
            _shownObserver.observe(b);
        } else if (typeof requestAnimationFrame === 'function') {
            var poll = function () { _shownRaf = 0; if (!check()) { _shownRaf = requestAnimationFrame(poll); } };
            _shownRaf = requestAnimationFrame(poll);
        }
    }
    /** 隠れている間に描いた面が見えた: 範囲の幅が足りなければ描き直し（そこで位置も戻る）、足りれば位置を戻す */
    function onShown() {
        if (!S) { return; }
        var need = Math.ceil(Math.max(600, (S.treeEl.clientWidth || 0) - S.leftW) / S.px) + 1;
        if (S.range.days < need) { S.ctx.rerender(); return; }
        restoreScroll();
    }
    function scrollToDay(day, center) {
        if (!S) { return; }
        if (day < S.range.start || day > S.range.end) {
            _view.includeDay = day;
            _view.centerDay = day;
            rerenderOwn();
            return;
        }
        var b = S.els.body;
        var timeView = Math.max(0, b.clientWidth - S.leftW);
        b.scrollLeft = Math.max(0, xOf(day) - (center ? timeView / 2 : 0));
        rememberScroll();
    }
    // ───────────────────────────── 目盛り・列の割り当て ─────────────────────────────

    function setScale(sc) {
        if (!S || SCALES.indexOf(sc) < 0 || sc === S.scale) { return; }
        // 左端に見えている日を左端に残す（_view.leftDay — 初めて開いたときも今日を左寄りに見せている）
        rememberScroll();
        if (!S.model.gantt || typeof S.model.gantt !== 'object') { S.model.gantt = {}; }
        if (sc === 'day') { delete S.model.gantt.scale; } else { S.model.gantt.scale = sc; }
        S.ctx.scheduleSync();   // 目盛りは表示の設定（undo の対象にしない — outliner.js の undo が今の値を保つ）
        rerenderOwn();
    }

    function toggleColumnsPanel(btn) {
        if (!S) { return; }
        var existing = S.els.root.querySelector('.outliner-gantt-colmap');
        if (existing) { existing.parentNode.removeChild(existing); return; }
        var panel = el('div', 'outliner-gantt-colmap');
        panel.setAttribute('role', 'dialog');
        var model = S.model;
        var roles = [
            ['start', t('outlinerGanttColStart', 'Start date'), isDateColumn],
            ['end', t('outlinerGanttColEnd', 'End date'), isDateColumn],
            ['assignee', t('outlinerGanttColAssignee', 'Assignee'), isAssigneeColumn]
        ];
        roles.forEach(function (r) {
            var lab = el('label', 'outliner-gantt-colmap-label');
            lab.textContent = r[1];
            var sel = el('select', 'outliner-gantt-colmap-select');
            sel.setAttribute('data-role', r[0]);
            if (r[0] === 'assignee') {
                var none = el('option');
                none.value = '';
                none.textContent = t('outlinerGanttNone', '(None)');
                sel.appendChild(none);
            }
            (model.columns || []).forEach(function (c) {
                if (!c || !r[2](c)) { return; }
                var o = el('option');
                o.value = c.id;
                o.textContent = c.name || c.id;
                sel.appendChild(o);
            });
            var cur = S.cols[r[0]];
            if (cur && S.plan.adds.indexOf(cur) >= 0) {   // まだ無い列（初めて日付を書くときに足す）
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
        panel.addEventListener('keydown', function (e) {
            if (e.key === 'Escape') {
                e.preventDefault();
                e.stopPropagation();
                if (panel.parentNode) { panel.parentNode.removeChild(panel); }
                try { btn.focus(); } catch (er) { /* noop */ }
            }
        });
        S.els.root.appendChild(panel);
        var br = btn.getBoundingClientRect(), rr = S.els.root.getBoundingClientRect();
        panel.style.left = Math.max(0, br.left - rr.left) + 'px';
        panel.style.top = (br.bottom - rr.top + 4) + 'px';
        var firstSel = panel.querySelector('select');
        if (firstSel) { try { firstSel.focus(); } catch (e) { /* noop */ } }
    }

    /** あとから別の列に切り替える（D1）。開始と終了に同じ列を選んだら入れ替える。選べるのは今ある列（と担当者の「なし」） */
    function setColumn(role, colId) {
        if (!S) { return; }
        var model = S.model;
        if (role !== 'assignee' && !colId) { return; }
        if (colId && !columnById(model, colId)) { return; }   // まだ無い列（今の割り当てのまま）
        var cur = S.cols[role] ? S.cols[role].id : null;
        if (cur === colId && !S.plan.pending[role]) { return; }
        S.ctx.pushUndo();
        if (!model.gantt || typeof model.gantt !== 'object' || Array.isArray(model.gantt)) { model.gantt = {}; }
        var g = model.gantt;
        var other = role === 'start' ? 'end' : (role === 'end' ? 'start' : null);
        if (other && S.cols[other] && S.cols[other].id === colId) {
            // 入れ替え: もう片方には今の列（まだ無い列だったら、もう片方は決め直し）
            if (cur && columnById(model, cur)) { g[other] = cur; } else { delete g[other]; }
        }
        g[role] = colId;   // 担当者の「なし」は null（次に開いても足さない）
        S.ctx.scheduleSync();
        rerenderOwn();
    }

    // ───────────────────────────── 選択・キー ─────────────────────────────

    function selectRow(id) {
        if (!S) { return; }
        _selectedLink = null;
        S.selectedId = id;
        if (S.ctx.setFocusedNodeId) { S.ctx.setFocusedNodeId(id); }
        paint(S.dates);
    }
    function selectLink(from, to) {
        if (!S) { return; }
        _selectedLink = { from: from, to: to };
        paint(S.dates);
        var why = linkProblem(S.linkInfo, from, to);
        if (why) { showToast(linkProblemMessage(why)); }   // 使っていない依存関係: わけを知らせる（Delete / 右クリックで外せる）
    }
    /**
     * 行を選んで見える所へ（検索の結果・ノードへのリンクから来たとき — outliner の jumpToAndHighlightNode、undo / redo のあと）。
     * opts.focus = 面に focus も（この webview に focus があるときだけ）。表示中の行でなければ何もしない（畳んだ親は開かない）
     */
    function revealRow(id, opts) {
        if (!S || !has(S.rowIndex, id)) { return false; }
        selectRow(id);
        if (opts && opts.focus && docHasFocus()) { focusRoot(); }
        var b = S.els.body;
        var top = S.rowIndex[id] * ROW_H, head = 44;
        if (top < b.scrollTop) { b.scrollTop = top; }
        else if (top + ROW_H + head > b.scrollTop + b.clientHeight) { b.scrollTop = top + ROW_H + head - b.clientHeight; }
        var sp = S.spans[id];
        if (sp) {
            var view = Math.max(0, b.clientWidth - S.leftW);
            var x0 = xOf(sp.start), x1 = xOf(sp.end + 1);
            if (x1 < b.scrollLeft || x0 > b.scrollLeft + view) { b.scrollLeft = Math.max(0, x0 - Math.min(view / 4, 7 * S.px)); }
        }
        rememberScroll();
        return true;
    }

    /**
     * 行の名前（ノードの本文の 1 行目）をその場で書き換える（ダブルクリック・Enter・F2）。2 行目からは残す。
     * 書いたら outliner と同じ道（ctx.renameNode = model.updateText + ページの H1 の同期）。1 回の書き換え = 1 回の undo
     */
    function beginRename(id) {
        if (!S || !has(S.rowIndex, id) || !S.ctx.renameNode) { return; }
        var rowEl = S.els.rows[S.rowIndex[id]];
        var label = rowEl && rowEl.querySelector('.outliner-gantt-name');
        var node = S.model.nodes[id];
        if (!label || !node || rowEl.querySelector('.outliner-gantt-name-input')) { return; }
        var text = String(node.text || '');
        var nl = text.indexOf('\n');
        var head = nl >= 0 ? text.slice(0, nl) : text;
        var rest = nl >= 0 ? text.slice(nl) : '';
        var input = el('input', 'outliner-gantt-name-input');
        input.type = 'text';
        input.value = head;
        input.spellcheck = false;
        label.style.display = 'none';
        label.parentNode.insertBefore(input, label.nextSibling);
        var done = false;
        var ctx = S.ctx;
        function finish(commit) {
            if (done) { return; }
            done = true;
            // Enter / Esc なら focus は入力欄（面の中）。ほかの所を押した blur なら focus を奪わない（入力欄を外す前に見る）
            var keep = rootHasFocus();
            var v = input.value.replace(/[\r\n]+/g, ' ');
            if (input.parentNode) { input.parentNode.removeChild(input); }
            label.style.display = '';
            if (commit && v !== head && S && S.ctx === ctx) {
                ctx.pushUndo();
                ctx.renameNode(id, v + rest);
                ctx.scheduleSync();
                rerenderOwn(keep);
                return;
            }
            if (S && S.ctx === ctx && keep) { focusRoot(); }
        }
        input.addEventListener('keydown', function (e) {
            e.stopPropagation();   // 文字の欄のキー（Cmd+Z・矢印など）は outliner の document のキーへ流さない
            if (e.isComposing || e.keyCode === 229) { return; }   // IME の変換中の Enter / Esc は IME に任せる
            if (e.key === 'Enter') { e.preventDefault(); finish(true); }
            else if (e.key === 'Escape') { e.preventDefault(); finish(false); }
        });
        input.addEventListener('blur', function () { finish(true); });
        input.addEventListener('mousedown', function (e) { e.stopPropagation(); });
        input.addEventListener('click', function (e) { e.stopPropagation(); });
        input.focus();
        input.select();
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
        if ((e.key === 'Enter' || e.key === 'F2') && plain && !e.shiftKey && S.selectedId && has(S.rowIndex, S.selectedId)) {
            e.preventDefault();
            e.stopPropagation();
            beginRename(S.selectedId);
            return;
        }
        if (e.key === 'Escape' && plain) {
            var panel = S.els.root.querySelector('.outliner-gantt-colmap');
            if (panel || _menuEl || _selectedLink) {
                e.preventDefault();
                e.stopPropagation();
                if (panel) { panel.parentNode.removeChild(panel); }
                closeMenu();
                if (_selectedLink) { _selectedLink = null; paint(S.dates); }
            }
            return;
        }
        if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && plain && !e.shiftKey && S.rows.length) {
            e.preventDefault();
            e.stopPropagation();
            var i = has(S.rowIndex, S.selectedId) ? S.rowIndex[S.selectedId] : -1;
            i = (e.key === 'ArrowDown') ? Math.min(S.rows.length - 1, i + 1) : Math.max(0, i - 1);
            selectRow(S.rows[i].id);
            var b = S.els.body;
            var top = i * ROW_H, head = 44;
            if (top < b.scrollTop) { b.scrollTop = top; }
            else if (top + ROW_H + head > b.scrollTop + b.clientHeight) { b.scrollTop = top + ROW_H + head - b.clientHeight; }
        }
    }

    // ───────────────────────────── 操作（ドラッグ） ─────────────────────────────

    function timeX(clientX) { return clientX - S.els.time.getBoundingClientRect().left; }
    function timeY(clientY) { return clientY - S.els.time.getBoundingClientRect().top; }
    function dayAtX(x) { return S.range.start + Math.floor(x / S.px); }

    function onTimePointerDown(e) {
        if (!S || e.button !== 0) { return; }
        closeMenu();
        var target = e.target;
        var hit = target.closest && target.closest('.outliner-gantt-link-hit');
        if (hit) {
            e.preventDefault();
            focusRoot();
            selectLink(hit.getAttribute('data-from'), hit.getAttribute('data-to'));
            return;
        }
        var bar = target.closest && target.closest('.outliner-gantt-bar');
        var lane = target.closest && target.closest('.outliner-gantt-lane');
        var owner = bar || lane;
        var id = owner ? owner.getAttribute('data-gantt-id') : null;
        if (!id || !has(S.rowIndex, id)) { return; }
        e.preventDefault();   // 文字の選択を始めない
        focusRoot();
        var kind;
        if (bar && target.closest('.outliner-gantt-link-handle')) { kind = 'link'; }
        else if (bar && bar.classList.contains('is-task')) {
            kind = target.closest('.outliner-gantt-bar-edge.is-start') ? 'resize-start'
                : target.closest('.outliner-gantt-bar-edge.is-end') ? 'resize-end' : 'move';
        } else if (bar) { kind = 'select'; }   // 親のバーは手で動かさない
        else { kind = S.spans[id] ? 'select' : 'create'; }
        var x = timeX(e.clientX);
        _gesture = {
            kind: kind, id: id, x0: x, cx0: e.clientX, cy0: e.clientY, day0: dayAtX(x),
            orig: S.dates[id] ? { start: S.dates[id].start, end: S.dates[id].end } : null,
            active: false, preview: null, target: null
        };
        if ((kind === 'move' || kind.indexOf('resize') === 0) && !_gesture.orig) { _gesture.kind = 'select'; }
        // webview の外で離しても pointerup を受け取る（時間軸の要素は操作の間は作り直さない）
        try { S.els.time.setPointerCapture(e.pointerId); } catch (er) { /* noop */ }
        _docHandlers = {
            move: onDocPointerMove,
            up: onDocPointerUp,
            cancel: function () { endGesture(true); paint(S.dates); },
            key: function (ev) {
                if (ev.key === 'Escape') {   // 操作をやめる（元のまま）
                    ev.preventDefault();
                    ev.stopPropagation();
                    endGesture(true);
                    if (S) { paint(S.dates); }
                }
            }
        };
        document.addEventListener('pointermove', _docHandlers.move, true);
        document.addEventListener('pointerup', _docHandlers.up, true);
        document.addEventListener('pointercancel', _docHandlers.cancel, true);
        document.addEventListener('keydown', _docHandlers.key, true);
    }

    function focusRoot() {
        try { S.els.root.focus({ preventScroll: true }); } catch (e) { /* noop */ }
    }

    function endGesture(cancel) {
        if (_docHandlers) {
            document.removeEventListener('pointermove', _docHandlers.move, true);
            document.removeEventListener('pointerup', _docHandlers.up, true);
            document.removeEventListener('pointercancel', _docHandlers.cancel, true);
            document.removeEventListener('keydown', _docHandlers.key, true);
            _docHandlers = null;
        }
        if (S && S.els.root) { S.els.root.classList.remove('is-dragging', 'is-linking'); }
        var g = _gesture;
        _gesture = null;
        return cancel ? null : g;
    }

    function autoScroll(e) {
        var b = S.els.body;
        var r = b.getBoundingClientRect();
        var edge = 28;
        if (e.clientX > r.right - edge) { b.scrollLeft += 12; }
        else if (e.clientX < r.left + S.leftW + edge && b.scrollLeft > 0) { b.scrollLeft -= 12; }
    }

    function onDocPointerMove(e) {
        var g = _gesture;
        if (!S || !g) { return; }
        if (e.buttons === 0) { onDocPointerUp(e); return; }   // 離したのを受け取れなかった（外で離した）: そこで離したとみなす
        if (!g.active) {
            if (Math.abs(e.clientX - g.cx0) < DRAG_THRESHOLD && Math.abs(e.clientY - g.cy0) < DRAG_THRESHOLD) { return; }
            if (g.kind === 'select') { return; }
            g.active = true;
            S.els.root.classList.add(g.kind === 'link' ? 'is-linking' : 'is-dragging');
        }
        e.preventDefault();
        if (S.ctx.markEditing) { S.ctx.markEditing(); }
        autoScroll(e);
        var x = timeX(e.clientX);
        if (g.kind === 'link') {
            var tid = barIdAt(e.clientX, e.clientY);
            var ok = tid && tid !== g.id && !checkLink(S.model, g.id, tid, S.linkInfo);
            var sp = S.spans[g.id];
            paint(S.dates, {
                linkFrom: { x: xOf(sp.end + 1) + 6, y: S.rowIndex[g.id] * ROW_H + ROW_H / 2 },
                linkTo: { x: x, y: timeY(e.clientY) },
                dropTarget: (tid && tid !== g.id) ? tid : null,
                dropValid: !!ok
            });
            g.target = tid;
            return;
        }
        var delta = Math.round((x - g.x0) / S.px);
        var preview = cloneDates(S.dates);
        var o = g.orig;
        var lo = earliestStart(S.model, computeSpans(S.model, preview), g.id, S.linkInfo);   // 使っている依存関係だけ
        var next;
        if (g.kind === 'move') {
            var dd = delta;
            if (lo !== null && o.start + dd < lo) { dd = lo - o.start; }   // 前のタスクの終わりより前へは動かさない
            next = { start: o.start + dd, end: o.end + dd };
        } else if (g.kind === 'resize-start') {
            var s = Math.min(o.start + delta, o.end);   // 終わりを越えたら止める（入れ替えない）
            if (lo !== null && s < lo) { s = Math.min(Math.max(s, lo), o.end); }
            next = { start: s, end: o.end };
        } else if (g.kind === 'resize-end') {
            next = { start: o.start, end: Math.max(o.end + delta, o.start) };   // 始まりを越えたら止める
        } else {   // create
            var a = g.day0, b2 = dayAtX(x);
            next = { start: Math.min(a, b2), end: Math.max(a, b2) };
            if (lo !== null && next.start < lo) { next = { start: lo, end: lo + (next.end - next.start) }; }
        }
        preview[g.id] = next;
        pushSuccessors(S.model, preview, [g.id], S.linkInfo);
        g.preview = preview;
        paint(preview);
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
        if (g.preview) { commitDates(g.preview, g.id); }
        else { paint(S.dates); }
    }

    /** 下見の日付を確定する（変わったノードだけ書く）。1 回の操作 = 1 回の undo */
    function commitDates(preview, focusId) {
        var changed = [];
        for (var id in preview) {
            if (!has(preview, id)) { continue; }
            var a = S.dates[id], b = preview[id];
            if (!a || a.start !== b.start || a.end !== b.end) { changed.push(id); }
        }
        if (!changed.length) { paint(S.dates); return; }
        S.ctx.pushUndo();
        materialize();   // 初めて日付を書く: Gantt の列を足す（同じ undo）
        for (var i = 0; i < changed.length; i++) { writeDates(S.model, S.cols, changed[i], preview[changed[i]]); }
        S.selectedId = focusId;
        if (S.ctx.setFocusedNodeId) { S.ctx.setFocusedNodeId(focusId); }
        S.ctx.scheduleSync();
        rerenderOwn();
    }

    function addLink(from, to) {
        var why = checkLink(S.model, from, to, S.linkInfo);
        if (why === 'cycle' || why === 'family') {
            paint(S.dates);
            showToast(why === 'cycle'
                ? t('outlinerGanttCycle', 'These two cannot be linked: the dependencies would go round in a circle.')
                : t('outlinerGanttFamily', 'A task and its parent or child cannot be linked.'));
            return;
        }
        if (why) { paint(S.dates); return; }   // 自分・もうある
        S.ctx.pushUndo();
        materialize();
        addDep(nodeOf(S.model, to), from);   // 元の並びに足す（次の版の要素・今は無いノードの id は残す）
        // つないだ時点で後ろが前と重なっていたら、重ならないようにずらす（同じ undo の中。足したつながりで読み直す）
        var dates = cloneDates(S.dates);
        var moved = pushSuccessors(S.model, dates, [from]);
        for (var i = 0; i < moved.length; i++) { writeDates(S.model, S.cols, moved[i], dates[moved[i]]); }
        _selectedLink = { from: from, to: to };
        S.ctx.scheduleSync();
        rerenderOwn();
    }

    /** 依存関係を外す（使っていないもの — 親と子のあいだ・輪の上 — も同じ） */
    function removeLink(from, to) {
        if (!S) { return; }
        var node = nodeOf(S.model, to);
        if (!node || depsOf(S.model, to).indexOf(from) < 0) { return; }
        S.ctx.pushUndo();
        removeDep(node, from);   // 元の並びから from だけを除く
        _selectedLink = null;
        S.ctx.scheduleSync();
        rerenderOwn();
    }

    function clearDates(id) {
        if (!S || !S.cols.start || !S.cols.end) { return; }
        var node = nodeOf(S.model, id);
        if (!node) { return; }
        S.ctx.pushUndo();
        materialize();
        if (!node.columnValues || typeof node.columnValues !== 'object') { node.columnValues = {}; }
        node.columnValues[S.cols.start.id] = '';
        node.columnValues[S.cols.end.id] = '';
        S.ctx.scheduleSync();
        rerenderOwn();
    }

    // ───────────────────────────── 右クリック・知らせ ─────────────────────────────

    function onTimeContextMenu(e) {
        if (!S) { return; }
        e.preventDefault();
        var hit = e.target.closest && e.target.closest('.outliner-gantt-link-hit');
        var bar = e.target.closest && e.target.closest('.outliner-gantt-bar.is-task');
        if (hit) {
            var from = hit.getAttribute('data-from'), to = hit.getAttribute('data-to');
            selectLink(from, to);
            openMenu(e.clientX, e.clientY, [[t('outlinerGanttRemoveLink', 'Remove dependency'), function () { removeLink(from, to); }, true]]);
            return;
        }
        if (bar) {
            var id = bar.getAttribute('data-gantt-id');
            selectRow(id);
            openMenu(e.clientX, e.clientY, [[t('outlinerGanttClearDates', 'Clear dates'), function () { clearDates(id); }, true]]);
        }
    }

    function openMenu(x, y, items) {
        closeMenu();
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
    }

    function showToast(msg) {
        if (!S || !S.els.toast) { return; }
        var toast = S.els.toast;
        toast.textContent = msg;
        toast.classList.add('is-visible');
        clearTimeout(_toastTimer);
        _toastTimer = setTimeout(function () { toast.classList.remove('is-visible'); }, 4000);
    }

    // ───────────────────────────── 左の表の幅 ─────────────────────────────

    function makeSplitter() {
        var sp = el('div', 'outliner-gantt-splitter');
        sp.addEventListener('pointerdown', function (e) {
            if (!S || e.button !== 0) { return; }
            e.preventDefault();
            e.stopPropagation();
            var x0 = e.clientX, w0 = S.leftW;
            var maxW = Math.max(MIN_LEFT_W, (S.treeEl.clientWidth || 800) - 120);
            function mv(ev) {
                if (!S) { return; }
                var w = Math.min(maxW, Math.max(MIN_LEFT_W, w0 + ev.clientX - x0));
                _leftWidth = w;
                S.leftW = w;
                S.els.headLeft.style.width = w + 'px';
                S.els.left.style.width = w + 'px';
                S.els.canvas.style.width = (w + S.range.days * S.px) + 'px';
                var labels = S.els.root.querySelectorAll('.outliner-gantt-tick-label');
                for (var i = 0; i < labels.length; i++) { labels[i].style.left = w + 'px'; }
            }
            function up() {
                document.removeEventListener('pointermove', mv, true);
                document.removeEventListener('pointerup', up, true);
                _splitterUp = null;
            }
            _splitterUp = up;
            document.addEventListener('pointermove', mv, true);
            document.addEventListener('pointerup', up, true);
        });
        return sp;
    }
    var _splitterUp = null;

    /** Gantt Mode を離れるとき（setViewMode・renderTree の入口 — L-20261109-view-mode-residue-on-switch）。何度呼んでもよい */
    function destroy() {
        endGesture(true);
        closeMenu();
        stopWatchingShown();
        if (_splitterUp) { _splitterUp(); }
        clearTimeout(_toastTimer);
        _toastTimer = null;
        S = null;
        _selectedLink = null;
        _refocusOnRender = false;
        _view = { key: undefined, leftDay: null, top: 0, centerDay: null, notice: false };
    }

    return {
        render: render,
        destroy: destroy,
        isActive: function () { return !!S; },
        revealRow: revealRow,
        /** 面に focus を（undo / redo のあと — 選ぶ行が無いとき。この webview に focus があるときだけ） */
        focus: function () { if (S && docHasFocus()) { focusRoot(); } },
        ensureColumns: ensureColumns,
        planColumns: planColumns,
        materializeColumns: materializeColumns,
        pushAfterDateEdit: pushAfterDateEdit,
        remapGantt: remapGantt,
        renameDepsIn: renameDepsIn,
        // 計算（テスト用にも公開）
        parseDay: parseDay,
        formatDay: formatDay,
        todayDay: todayDay,
        resolveColumns: resolveColumns,
        collectOwnDates: collectOwnDates,
        computeSpans: computeSpans,
        depsOf: depsOf,
        setDeps: setDeps,
        addDep: addDep,
        removeDep: removeDep,
        analyzeLinks: analyzeLinks,
        checkLink: checkLink,
        pushSuccessors: pushSuccessors,
        earliestStart: earliestStart,
        valueForColumn: valueForColumn,
        COLUMN_NAMES: COLUMN_NAMES,
        COLUMN_IDS: COLUMN_IDS,
        PX_PER_DAY: PX_PER_DAY,
        ROW_H: ROW_H,
        // テスト・調べもの用: 操作の間だけ document に付けるリスナー・見えるのを待つ observer が残っていないか
        _hasDocumentListeners: function () { return !!(_docHandlers || _menuOutside || _splitterUp || _shownObserver || _shownRaf); }
    };
})();

// Node.js module exports（テスト用）
if (typeof module !== 'undefined' && module.exports) {
    module.exports = OutlinerGantt;
}
