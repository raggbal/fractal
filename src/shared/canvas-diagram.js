// canvas-diagram — AI が渡した「何がどうつながるか」から、キャンバスに綺麗な図を並べる（spec 20261215-2337-canvas-diagram D1 / D3〜D8 / ADR-0023）
//
// 正典: MCP の fractal_diagram（diagram・tidy）と、あとで足す画面の「整える」が同じ関数を通す。DOM に頼らない。
//  - 並べる部品は ELK（elkjs — 段の並べ方・直角の線・入れ子のグループ）。ELK はここで require しない: 呼ぶ側が layout（ELK の layout(graph) と
//    同じ形の関数）を渡す（MCP の bundle にだけ ELK を入れる — 拡張機能・画面の bundle に入れない: ADR-0023 D1）
//  - 見た目の型は canvas-diagram-style.js、文字の幅・文字の箱は canvas-text-metrics.js
//  - item・線・フレームを作る・変えるのは正典 canvas-model.js の関数だけ（placeItem・addEdge・setEdgePoints・setEdgesManual・setFrameStyle・
//    updateItem・applyChange — 写さない: L-20261027-mcp-mirror-drift）。出来た中身は fractal_canvas で同じものを作ったのと同じ形（version・欄）
//
// 流れ: normalizeDiagram（引数を確かめる）→ planDiagram（並べる — 座標は図の外枠の左上が 0,0。格子に乗せる）→ applyPlan（キャンバスに
// 置く — 1 歩）。tidy は今ある item から同じ planner の入力を作り（planTidy）、位置・大きさ・線の通り道を書き直す（applyTidy）。

(function () {
    'use strict';

    var CM = typeof module !== 'undefined' && module.exports ? require('./canvas-model.js') : window.CanvasModel;
    var TM = typeof module !== 'undefined' && module.exports ? require('./canvas-text-metrics.js') : window.CanvasTextMetrics;
    var ST = typeof module !== 'undefined' && module.exports ? require('./canvas-diagram-style.js') : window.CanvasDiagramStyle;
    var PAL = typeof module !== 'undefined' && module.exports ? require('./notes-color-palette.js').NOTES_COLOR_PALETTE : window.NOTES_COLOR_PALETTE;
    var CHK = typeof module !== 'undefined' && module.exports ? require('./canvas-diagram-check.js') : window.CanvasDiagramCheck;

    var GRID = ST.GRID;
    var SP = ST.SPACING;
    var SZ = ST.SIZE;

    /** 図の種類（D5）。mindmap = tree の両側・er = class の ER 図 */
    var KINDS = ['flow', 'architecture', 'tree', 'mindmap', 'sequence', 'timeline', 'cards', 'class', 'er'];
    var DIRECTIONS = ['down', 'right', 'up', 'left', 'both'];
    /** 上限（D7: 200 個を 2 秒以内 — それより大きい図は分けてもらう） */
    var MAX_NODES = 500;
    var MAX_EDGES = 1000;
    var MAX_GROUPS = 200;
    var MAX_DEPTH = 8;
    var MAX_LABEL = 2000;
    var MAX_LINES = 200;
    var ID_RE = /^[A-Za-z0-9_.:\-]{1,64}$/;

    /** 種類ごとのノードの type（知らない type は INVALID — 綴りの違いを黙って既定にしない） */
    var NODE_TYPES = {
        flow: ['process', 'decision', 'start', 'end', 'data', 'document', 'database', 'note'],
        architecture: ['service', 'database', 'storage', 'queue', 'user', 'external', 'note'],
        tree: ['node'],
        mindmap: ['node'],
        sequence: ['participant', 'actor'],
        timeline: ['event', 'milestone'],
        cards: ['card', 'note'],
        class: ['class', 'interface', 'abstract', 'enum'],
        er: ['entity']
    };
    /** 種類ごとの線の type */
    var EDGE_TYPES = {
        flow: ['flow'],
        architecture: ['flow', 'async'],
        tree: ['child'],
        mindmap: ['child'],
        sequence: ['call', 'return', 'async', 'self'],
        timeline: [],
        cards: ['link'],
        class: ['association', 'inherit', 'implement', 'compose', 'aggregate', 'depend'],
        er: ['one-to-one', 'one-to-many', 'many-to-many', 'relation']
    };
    var EDGE_STYLES = ['solid', 'dashed', 'dotted'];
    var ARROWS = ['none', 'end', 'start', 'both'];
    var ROLES = ['primary', 'secondary', 'attention', 'neutral', 'group'];

    /** 種類ごとの向きの既定 */
    var DEFAULT_DIRECTION = { flow: 'down', architecture: 'right', tree: 'down', mindmap: 'both', sequence: 'right', timeline: 'right', cards: 'right', class: 'down', er: 'right' };

    // ── 失敗（呼ぶ側が code で ToolError にする）──

    function DiagramError(code, message, details) {
        var e = new Error(message);
        e.name = 'DiagramError';
        e.code = code;
        e.details = details || {};
        return e;
    }
    function invalid(message, details) { return DiagramError('INVALID', message, details); }

    // ── 小さな道具 ──

    function hasOwn(o, k) { return Object.prototype.hasOwnProperty.call(o, k); }
    function str(v) { return typeof v === 'string' ? v : (v === undefined || v === null ? '' : String(v)); }
    function isColorName(v) {
        if (typeof v !== 'string') { return false; }
        if (/^#[0-9a-f]{6}$/i.test(v)) { return true; }
        for (var i = 0; i < PAL.length; i++) { if (PAL[i].name === v) { return true; } }
        return false;
    }
    function clone(o) { return JSON.parse(JSON.stringify(o)); }
    function snap(v) { return ST.snap(v); }
    function stepUp(v) { return ST.stepUp(v); }
    function clamp(v, lo, hi) { return v < lo ? lo : (v > hi ? hi : v); }

    // ═══════════════════════════════════════════════════════════════════════
    // 引数を確かめる（normalizeDiagram）
    // ═══════════════════════════════════════════════════════════════════════

    /**
     * アイコンの指定（ノード・グループの icon）: 探す語（"s3" など — 呼ぶ側がアイコン集から 1 つに決める）→ { query }・{ library, path }（icons が
     * 返した一意の指定）→ { library, path }・allowFalse（グループ）なら false（名前から自動で付けない — ユーザー依頼 2026-12-16）→ false。
     * 無い → null。ほかの形は INVALID（黙って捨てない）
     */
    function iconSpec(v, what, allowFalse) {
        if (v === undefined || v === null) { return null; }
        if (v === false && allowFalse) { return false; }
        if (typeof v === 'string') {
            if (!v.trim() || v.length > 200) { throw invalid(what + ' の icon（探す語）が空か長すぎます'); }
            return { query: v.trim() };
        }
        if (typeof v === 'object' && typeof v.library === 'string' && typeof v.path === 'string' && v.library && v.path) {
            return { library: v.library, path: v.path };
        }
        throw invalid(what + ' の icon は探す語（"s3" など）か { library, path }（fractal_diagram の icons で探した値）' + (allowFalse ? 'か false（名前から自動で付けない）' : '') + 'です');
    }

    /**
     * 図の引数を確かめて整える（知らない種類・type・役割・色・形、無い id を指す線・グループ、id の重なり、グループの輪・深すぎる入れ子は INVALID —
     * 黙って直さない）。返す形: { kind, style, direction, name, nodes: [{ id, label, type, role, color, shape, group, icon, attributes, operations,
     * date, order }], groups: [{ id, label, parent, role, color, icon, depth }], edges: [{ id, from, to, label, type, style, arrow, color, role }] }。
     * グループの icon（角のアイコン — アイコンフレーム: ユーザー依頼 2026-12-16）= { query } | { library, path } | false（自動で付けない）| null（渡していない）
     */
    function normalizeDiagram(spec) {
        var s = spec && typeof spec === 'object' ? spec : {};
        var kind = s.kind === undefined ? 'flow' : s.kind;
        if (KINDS.indexOf(kind) < 0) { throw invalid('kind は ' + KINDS.join(' / ') + ' のどれかです: ' + JSON.stringify(s.kind)); }
        var style = s.style === undefined ? 'standard' : s.style;
        if (ST.THEME_NAMES.indexOf(style) < 0) { throw invalid('style は ' + ST.THEME_NAMES.join(' / ') + ' のどれかです: ' + JSON.stringify(s.style)); }
        var direction = s.direction === undefined ? DEFAULT_DIRECTION[kind] : s.direction;
        if (DIRECTIONS.indexOf(direction) < 0) { throw invalid('direction は ' + DIRECTIONS.join(' / ') + ' のどれかです: ' + JSON.stringify(s.direction)); }
        if (direction === 'both' && kind !== 'mindmap' && kind !== 'tree') { throw invalid('direction: "both"（左右に広げる）は tree / mindmap だけです'); }
        if (kind === 'mindmap' && direction !== 'both' && direction !== 'right' && direction !== 'left') { throw invalid('mindmap の direction は both / right / left です'); }
        if ((kind === 'sequence') && direction !== 'right') { throw invalid('sequence の direction は right だけです（生存線は左から右へ・時間は上から下へ）'); }
        if (kind === 'timeline' && direction !== 'right' && direction !== 'down') { throw invalid('timeline の direction は right / down です'); }
        var name = s.name === undefined ? '' : str(s.name);
        if (name.length > MAX_LABEL) { throw invalid('name は ' + MAX_LABEL + ' 字までです'); }

        var rawNodes = Array.isArray(s.nodes) ? s.nodes : [];
        var rawGroups = Array.isArray(s.groups) ? s.groups : [];
        var rawEdges = Array.isArray(s.edges) ? s.edges : [];
        if (rawNodes.length > MAX_NODES) { throw invalid('nodes は ' + MAX_NODES + ' 個までです（' + rawNodes.length + ' 個 — 図を分けてください）'); }
        if (rawEdges.length > MAX_EDGES) { throw invalid('edges は ' + MAX_EDGES + ' 本までです（' + rawEdges.length + ' 本）'); }
        if (rawGroups.length > MAX_GROUPS) { throw invalid('groups は ' + MAX_GROUPS + ' 個までです'); }

        var used = Object.create(null);
        var takeId = function (v, what) {
            var id = str(v);
            if (!ID_RE.test(id)) { throw invalid(what + ' の id は英数字・_ . : - の 1〜64 字にしてください: ' + JSON.stringify(v)); }
            if (id.indexOf('__') === 0) { throw invalid(what + ' の id の頭の「__」は Fractal が使う名前です（時間の流れの軸の点・実行中の箱など — ぶつかる）。ほかの id にしてください: ' + JSON.stringify(v)); }
            if (used[id]) { throw invalid('id "' + id + '" が 2 回あります（ノード・グループの id は 1 つの図の中で 1 つずつ）'); }
            used[id] = what;
            return id;
        };
        var role = function (v, what) {
            if (v === undefined || v === null) { return null; }
            if (ROLES.indexOf(v) < 0) { throw invalid(what + ' の role は ' + ROLES.join(' / ') + ' のどれかです: ' + JSON.stringify(v)); }
            return v;
        };
        var color = function (v, what) {
            if (v === undefined || v === null) { return null; }
            if (!isColorName(v)) { throw invalid(what + ' の color はキャンバスの色の名前（' + PAL.map(function (p) { return p.name; }).join(' ') + '）か #rrggbb です: ' + JSON.stringify(v)); }
            return v;
        };
        var label = function (v, what) {
            var t = str(v);
            if (t.length > MAX_LABEL) { throw invalid(what + ' の文字は ' + MAX_LABEL + ' 字までです'); }
            return t;
        };
        var lines = function (v, what) {
            if (v === undefined || v === null) { return []; }
            var arr = Array.isArray(v) ? v : String(v).split('\n');
            if (arr.length > MAX_LINES) { throw invalid(what + ' は ' + MAX_LINES + ' 行までです'); }
            return arr.map(function (x) { return label(x, what); });
        };

        var groups = rawGroups.map(function (g, i) {
            if (!g || typeof g !== 'object') { throw invalid('groups[' + i + '] はオブジェクトです'); }
            return {
                id: takeId(g.id, 'groups[' + i + ']'), label: label(g.label, 'groups[' + i + ']'), parent: g.parent === undefined || g.parent === null ? null : str(g.parent),
                role: role(g.role, 'groups[' + i + ']'), color: color(g.color, 'groups[' + i + ']'), icon: iconSpec(g.icon, 'groups[' + i + ']', true), depth: 0, order: i
            };
        });
        var gById = Object.create(null);
        groups.forEach(function (g) { gById[g.id] = g; });
        groups.forEach(function (g) {
            if (g.parent !== null && !gById[g.parent]) { throw invalid('groups の "' + g.id + '" の parent "' + g.parent + '" がありません（groups の id）'); }
            if (g.parent === g.id) { throw invalid('groups の "' + g.id + '" の parent が自分です'); }
        });
        groups.forEach(function (g) {
            var d = 0, p = g.parent, seen = Object.create(null);
            while (p !== null) {
                if (seen[p]) { throw invalid('groups の parent が輪になっています（"' + g.id + '"）'); }
                seen[p] = true;
                d++;
                if (d > MAX_DEPTH) { throw invalid('groups の入れ子は ' + MAX_DEPTH + ' 段までです'); }
                p = gById[p].parent;
            }
            g.depth = d;
        });

        var types = NODE_TYPES[kind];
        var nodes = rawNodes.map(function (n, i) {
            if (!n || typeof n !== 'object') { throw invalid('nodes[' + i + '] はオブジェクトです'); }
            var what = 'nodes[' + i + ']';
            var type = n.type === undefined || n.type === null ? types[0] : n.type;
            if (types.indexOf(type) < 0) { throw invalid(what + ' の type は ' + kind + ' では ' + types.join(' / ') + ' のどれかです: ' + JSON.stringify(n.type)); }
            if (n.shape !== undefined && n.shape !== null && CM.SHAPES.indexOf(n.shape) < 0) { throw invalid(what + ' の shape は ' + CM.SHAPES.join(' / ') + ' のどれかです: ' + JSON.stringify(n.shape)); }
            var grp = n.group === undefined || n.group === null ? null : str(n.group);
            if (grp !== null && !gById[grp]) { throw invalid(what + ' の group "' + grp + '" がありません（groups の id）'); }
            // icon: 探す語（"s3" など — 呼ぶ側が設定のアイコン集から 1 つに決める）か { library, path }（icons が返した一意の指定）
            var icon = iconSpec(n.icon, what, false);
            var parent = n.parent === undefined || n.parent === null ? null : str(n.parent);
            return {
                id: takeId(n.id, what), label: label(n.label, what), type: type, role: role(n.role, what), color: color(n.color, what),
                shape: n.shape === undefined || n.shape === null ? null : n.shape, group: grp, icon: icon, parent: parent,
                attributes: lines(n.attributes, what + '.attributes'), operations: lines(n.operations, what + '.operations'),
                date: label(n.date, what + '.date'), order: i
            };
        });
        var nById = Object.create(null);
        nodes.forEach(function (n) { nById[n.id] = n; });
        var eTypes = EDGE_TYPES[kind];
        var edges = rawEdges.map(function (e, i) {
            if (!e || typeof e !== 'object') { throw invalid('edges[' + i + '] はオブジェクトです'); }
            var what = 'edges[' + i + ']';
            var from = str(e.from), to = str(e.to);
            if (!nById[from] && !gById[from]) { throw invalid(what + ' の from "' + from + '" がありません（nodes か groups の id）'); }
            if (!nById[to] && !gById[to]) { throw invalid(what + ' の to "' + to + '" がありません（nodes か groups の id）'); }
            var type = e.type === undefined || e.type === null ? (eTypes[0] || null) : e.type;
            if (type !== null && eTypes.indexOf(type) < 0) { throw invalid(what + ' の type は ' + kind + ' では ' + (eTypes.length ? eTypes.join(' / ') : '（使えません）') + ' のどれかです: ' + JSON.stringify(e.type)); }
            if (e.style !== undefined && e.style !== null && EDGE_STYLES.indexOf(e.style) < 0) { throw invalid(what + ' の style は ' + EDGE_STYLES.join(' / ') + ' です'); }
            if (e.arrow !== undefined && e.arrow !== null && ARROWS.indexOf(e.arrow) < 0) { throw invalid(what + ' の arrow は ' + ARROWS.join(' / ') + ' です'); }
            if (from === to && !(kind === 'sequence')) { throw invalid(what + ' は from と to が同じです（自分へのループはキャンバスでは引けません）'); }
            if (kind === 'sequence' && (!nById[from] || !nById[to])) { throw invalid(what + ': sequence の線（メッセージ）は nodes（参加者）の間だけです'); }
            return {
                id: 'e' + i, from: from, to: to, label: label(e.label, what), type: type,
                style: e.style === undefined || e.style === null ? null : e.style, arrow: e.arrow === undefined || e.arrow === null ? null : e.arrow,
                color: color(e.color, what), role: role(e.role, what), order: i
            };
        });
        // tree / mindmap: ノードの parent は親から子への線と同じ（edges と一緒に使える）
        if (kind === 'tree' || kind === 'mindmap') {
            nodes.forEach(function (n) {
                if (n.parent === null) { return; }
                if (!nById[n.parent]) { throw invalid('nodes の "' + n.id + '" の parent "' + n.parent + '" がありません'); }
                if (n.parent === n.id) { throw invalid('nodes の "' + n.id + '" の parent が自分です'); }
                edges.push({ id: 'p' + n.order, from: n.parent, to: n.id, label: '', type: 'child', style: null, arrow: null, color: null, role: null, order: edges.length });
            });
        } else {
            nodes.forEach(function (n, i) { if (n.parent !== null) { throw invalid('nodes[' + i + '] の parent は tree / mindmap だけです'); } });
        }
        if (kind === 'sequence' && groups.length) { throw invalid('sequence には groups は使えません'); }
        if (kind === 'timeline' && (groups.length || edges.length)) { throw invalid('timeline には groups・edges は使えません（events は nodes の並びの順）'); }
        if ((kind === 'tree' || kind === 'mindmap') && groups.length) { throw invalid(kind + ' には groups は使えません'); }
        return { kind: kind, style: style, direction: direction, directionGiven: s.direction !== undefined, name: name, nodes: nodes, groups: groups, edges: edges };
    }

    // ═══════════════════════════════════════════════════════════════════════
    // 見た目（item の種類・形・色）
    // ═══════════════════════════════════════════════════════════════════════

    /**
     * ノードの見た目: { type: 'shape' | 'sticky' | 'image', shape, color, role }。icon があればアイコン（image）。shape / color を渡せばそれ
     * （型の色の役割より先）。ほかは種類・type・型（theme）から
     */
    function nodeLook(kind, n, th, ctx) {
        var box = th.box;
        var pick = function (shape, role) { return { type: 'shape', shape: shape, role: role }; };
        var look;
        if (n.icon) { look = { type: 'image', shape: null, role: n.role || null }; }
        else if (kind === 'flow') {
            look = n.type === 'decision' ? pick('flow-decision', 'attention') : (n.type === 'start' || n.type === 'end') ? pick('flow-terminator', 'secondary')
                : n.type === 'data' ? pick('flow-data', 'neutral') : n.type === 'document' ? pick('flow-document', 'neutral')
                    : n.type === 'database' ? pick('flow-database', 'neutral') : n.type === 'note' ? pick('uml-note', null) : pick(box, 'primary');
        } else if (kind === 'architecture') {
            look = n.type === 'database' ? pick('cylinder', 'secondary') : n.type === 'storage' ? pick('flow-document', 'secondary')
                : n.type === 'queue' ? pick('parallelogram', 'secondary') : n.type === 'user' ? pick('uml-actor', 'neutral')
                    : n.type === 'external' ? pick('cloud', 'neutral') : n.type === 'note' ? pick('uml-note', null) : pick(box, 'primary');
        } else if (kind === 'tree' || kind === 'mindmap') {
            var depth = ctx && ctx.depth ? ctx.depth[n.id] || 0 : 0;
            look = pick(kind === 'mindmap' && depth === 0 ? 'rounded' : box, depth === 0 ? 'primary' : (kind === 'tree' ? 'secondary' : null));
            if (kind === 'mindmap' && depth > 0 && ctx && ctx.branch) {
                look.branchColor = th.branches[(ctx.branch[n.id] || 0) % th.branches.length];
            }
        } else if (kind === 'sequence') {
            look = pick('uml-lifeline', n.type === 'actor' ? 'secondary' : 'primary');
        } else if (kind === 'timeline') {
            look = pick(box === 'rect' ? 'rounded' : box, n.type === 'milestone' ? 'attention' : 'primary');
        } else if (kind === 'cards') {
            look = n.type === 'note' ? { type: 'sticky', shape: null, role: null } : pick(box === 'rect' ? 'rounded' : box, 'primary');
        } else if (kind === 'class') {
            look = pick('uml-class', n.type === 'interface' ? 'secondary' : n.type === 'enum' ? 'neutral' : 'primary');
        } else {
            look = pick('uml-class', 'secondary');
        }
        // 渡された形・色・役割（型の決まりより先）。アイコン・付箋は形を持たない
        if (n.shape && look.type === 'shape') { look.shape = n.shape; }
        var role = n.role || look.role;
        var color = n.color || (look.branchColor && !n.role ? look.branchColor : null) || (role ? ST.roleColor(th, role) : null);
        if (!color && look.type === 'shape' && look.shape === 'uml-note') { color = th.name === 'mono' ? 'gray' : 'yellow'; }
        if (!color && look.type === 'sticky') { color = th.name === 'mono' ? 'gray' : 'yellow'; }
        look.role = role || null;
        look.color = color || null;
        return look;
    }

    /** クラス図のノードの名前（interface・abstract・enum は «…» を上に — UML のステレオタイプ） */
    function classTitle(n) {
        var nm = n.label || n.id;
        if (n.type === 'interface') { return '«interface»\n' + nm; }
        if (n.type === 'abstract') { return '«abstract»\n' + nm; }
        if (n.type === 'enum') { return '«enumeration»\n' + nm; }
        return nm;
    }

    // ═══════════════════════════════════════════════════════════════════════
    // 文字に合わせた大きさ（D4 / D6 — 最小・最大・折り返し・16 の倍数）
    // ═══════════════════════════════════════════════════════════════════════

    var BODY = TM.FONT.shape;

    /** 図形 shape の大きさ w × h の文字の入れ物の幅・高さ（形の余白 shapeTextInsets と型の余白 padX / padY の内側） */
    function innerOf(shape, w, h) {
        var ins = TM.shapeTextInsets(shape, w, h);
        return { w: w - (ins.l || 0) - (ins.r || 0) - 2 * SZ.padX, h: h - (ins.t || 0) - (ins.b || 0) - 2 * SZ.padY };
    }

    /** fitShape の高さの上限（world px — これでも文字が入らない形・文字は既定の大きさに戻す: 上限まで伸ばさない） */
    var FIT_MAX_H = 4096;

    /** 刻み（16）の倍数で lo〜hi の中の、ok になるいちばん小さい値（ok は大きいほど通る — 二分探し。hi でも通らなければ null） */
    function smallestStep(lo, hi, ok) {
        var a = Math.ceil(lo / ST.SIZE_STEP - 1e-9), b = Math.floor(hi / ST.SIZE_STEP + 1e-9);
        if (b < a) { return null; }
        if (ok(a * ST.SIZE_STEP)) { return a * ST.SIZE_STEP; }
        if (!ok(b * ST.SIZE_STEP)) { return null; }
        while (b - a > 1) { var mid = (a + b) >> 1; if (ok(mid * ST.SIZE_STEP)) { b = mid; } else { a = mid; } }
        return b * ST.SIZE_STEP;
    }

    /**
     * 図形の文字に合わせた大きさ { w, h, lines }: 幅は文字が 1 行に入る最小（minW 以上・16 の倍数）、maxW でも入らなければ maxW で折り返す。
     * 高さは行の数が入る最小（minH 以上・16 の倍数 — 二分探しで一度に決める。高さで文字の入れ物の幅が変わる形 — ひし形など — も、その高さで
     * 折り返し直して確かめる）。FIT_MAX_H でも入らなければ形の既定の大きさ（上限まで伸ばさない — check の overflow が知らせる）。
     * 文字を箱の外に描く形（開始・終了・同期バー・実行中の箱 — 正典 TM.textOutside）は文字に合わせない: 今の大きさ（opts.keepW・keepH — tidy）か既定。
     * opts: minW・maxW・minH（型の SIZE を上書き）・keepW・keepH
     */
    function fitShape(shape, text, opts) {
        var o = opts || {};
        var def = CM.defaultSize('shape', { shape: shape });
        if (TM.textOutside(shape)) {
            return { w: o.keepW > 0 ? o.keepW : def.w, h: o.keepH > 0 ? o.keepH : def.h, lines: 0, outside: true };
        }
        var minW = o.minW || SZ.minW, maxW = Math.max(minW, o.maxW || SZ.maxW), minH = o.minH || SZ.minH;
        var natural = TM.measureText(text, { px: BODY.px, wrap: false });
        var probeH = Math.max(minH, 64);
        var w = smallestStep(minW, maxW, function (ww) { return innerOf(shape, ww, probeH).w >= natural.width; });
        if (w === null) { w = Math.max(stepUp(minW), ST.SIZE_STEP * Math.floor(maxW / ST.SIZE_STEP + 1e-9)); }
        var lines = function (hh) { var inn = innerOf(shape, w, hh); return inn.w > 0 ? TM.measureText(text, { px: BODY.px, maxWidth: inn.w }) : null; };
        var h = smallestStep(minH, FIT_MAX_H, function (hh) { var inn = innerOf(shape, w, hh), m = lines(hh); return !!m && inn.h >= m.height; });
        if (h === null) { return { w: def.w, h: def.h, lines: (lines(def.h) || { lines: 0 }).lines, fallback: true }; }
        return { w: w, h: h, lines: lines(h).lines };
    }

    /** クラス（uml-class）の大きさ: 名前（13px 太字）・属性・操作（13px — 残りを半分ずつ: canvas.css の flex: 1 1 0）が入る大きさ（16 の倍数） */
    function fitClass(name, attrText, opText, opts) {
        var o = opts || {};
        var minW = o.minW || 160, maxW = o.maxW || 320;
        var nameF = TM.FONT.className, secF = TM.FONT.classSection;
        var padX = TM.CLASS_SECTION_PAD.x, nPadX = TM.CLASS_NAME_PAD.x;
        var wantW = Math.max(TM.measureText(name, { px: nameF.px, bold: true, wrap: false }).width + 2 * nPadX,
            TM.measureText(attrText, { px: secF.px, wrap: false }).width + 2 * padX, TM.measureText(opText, { px: secF.px, wrap: false }).width + 2 * padX) + 8;
        var w = clamp(stepUp(wantW), stepUp(minW), stepUp(maxW));
        var nameM = TM.measureText(name, { px: nameF.px, bold: true, maxWidth: w - 2 * nPadX });
        var nameH = Math.max(1, nameM.lines) * nameF.px * TM.LINE_HEIGHT + 2 * TM.CLASS_NAME_PAD.y;
        var secH = function (t) {
            var m = TM.measureText(t, { px: secF.px, maxWidth: w - 2 * padX });
            return Math.max(1, t ? m.lines : 1) * secF.px * TM.LINE_HEIGHT + 2 * TM.CLASS_SECTION_PAD.y + TM.CLASS_SECTION_RULE;
        };
        var half = Math.max(secH(attrText), secH(opText));
        return { w: w, h: stepUp(nameH + 2 * half + 2) };
    }

    /** 付箋の大きさ（余白 12px — 文字は左上から） */
    function fitSticky(text, opts) {
        var o = opts || {};
        var minW = o.minW || 160, maxW = o.maxW || 240, minH = o.minH || 96;
        var natural = TM.measureText(text, { px: TM.FONT.sticky.px, wrap: false });
        var pad = 2 * TM.STICKY_PAD + 8;
        var w = clamp(stepUp(natural.width + pad), stepUp(minW), stepUp(maxW));
        var m = TM.measureText(text, { px: TM.FONT.sticky.px, maxWidth: w - pad });
        return { w: w, h: Math.max(stepUp(minH), stepUp(m.height + pad)), lines: m.lines };
    }

    /** 判断のひし形を 1 行にする幅の上限（world px — これより広くなる問いは、語の切れ目で 2 行に折って幅を抑える） */
    var DECISION_ONE_LINE_W = 176;
    /** 語の切れ目の無い問いを、幅でそろえて 2 行に折る 1 行のひし形の幅（world px — これまでの短い問いは語の中で折らずに 1 行: 「決済で|きた？」にしない） */
    var DECISION_BALANCED_W = 256;

    /**
     * 判断のひし形の大きさと文字: 1 行で DECISION_ONE_LINE_W までに入ればそのまま。入らなければ、語の切れ目（naturalTwoLines）で 2 行に分けた文字
     * （改行を入れる — 画面はそのまま 2 行に描く: white-space: pre-wrap）の大きさがもっと狭ければそれ（平たい大きなひし形にしない — 2026-12-16 の
     * 見直し）。語の切れ目が無ければ、1 行のひし形が DECISION_BALANCED_W より広いときだけ、ほぼ同じ長さの 2 行に（2 行目に 1〜2 字だけ残さない）。
     * 2 行に入らない長い問いはふつうの折り返し。改行を入れた問いはそのまま。{ size, text }
     */
    function fitDecision(shape, text) {
        var one = fitShape(shape, text);
        var t = str(text);
        if ((one.lines <= 1 && one.w <= DECISION_ONE_LINE_W) || !t || t.indexOf('\n') >= 0) { return { size: one, text: text }; }
        var two = naturalTwoLines(t, BODY.px) || (one.w > DECISION_BALANCED_W ? balancedLines(t, BODY.px, 2) : null);
        if (two && two !== t) {
            var f2 = fitShape(shape, two);
            if (f2.lines <= 2 && f2.w < one.w) { return { size: f2, text: two }; }
        }
        return { size: one, text: text };
    }

    /**
     * 2 行に分ける「語の切れ目」（ひらがなの後に漢字・カタカナ・英数字が続く所 — 「返金は|成功した？」「7日以内に|届いた？」・空白・読点・中黒・
     * スラッシュ・開き括弧の前）のうち、2 行の長さがいちばんそろう所（長い行が短い行の 2.5 倍まで）。無ければ null（幅でそろえて折る）
     */
    function naturalTwoLines(t, px) {
        var gs = Array.from ? Array.from(t) : t.split('');
        var isHira = function (c) { var k = c.codePointAt(0); return k >= 0x3041 && k <= 0x309f; };
        var isWordStart = function (c) { var k = c.codePointAt(0); return (k >= 0x4e00 && k <= 0x9fff) || (k >= 0x30a1 && k <= 0x30fa) || /[A-Za-z0-9]/.test(c); };
        var best = null;
        for (var i = 1; i < gs.length; i++) {
            var a = gs[i - 1], b = gs[i];
            var cut = (isHira(a) && isWordStart(b)) || /[ 、，,・\/]/.test(a) || /[（(「『]/.test(b);
            if (!cut) { continue; }
            var l1 = gs.slice(0, i).join('').replace(/\s+$/, ''), l2 = gs.slice(i).join('').replace(/^\s+/, '');
            if (!l1 || !l2) { continue; }
            var w1 = TM.textWidth(l1, px, false), w2 = TM.textWidth(l2, px, false);
            if (Math.max(w1, w2) > 2.5 * Math.min(w1, w2)) { continue; }
            var d = Math.abs(w1 - w2);
            if (!best || d < best.d) { best = { d: d, text: l1 + '\n' + l2 }; }
        }
        return best ? best.text : null;
    }

    /**
     * 文字を maxLines 行までの、行の長さがほぼそろう所で折る（正典 TM.wrapLines — maxLines 行に入るいちばん狭い幅で折る）。改行を入れた文字・
     * 1 行で済む・折れない文字はそのまま
     */
    function balancedLines(text, px, maxLines) {
        var t = str(text);
        if (!t || t.indexOf('\n') >= 0) { return t; }
        if (maxLines === 2) { var nat = naturalTwoLines(t, px); if (nat) { return nat; } }
        var full = TM.textWidth(t, px, false);
        var lo = Math.ceil(full / maxLines), hi = Math.ceil(full), best = null;
        while (lo <= hi) {
            var mid = (lo + hi) >> 1, ls = TM.wrapLines(t, mid, px, false);
            if (ls.length <= maxLines) { best = ls; hi = mid - 1; } else { lo = mid + 1; }
        }
        if (!best || best.length < 2) { return t; }
        return best.map(function (l) { return l.text.replace(/\s+$/, ''); }).join('\n');
    }

    /**
     * アイコンの名前を 2 行までに折る（12px — 1 行が ICON_LABEL_ONE_LINE より長ければ、2 行に入るいちばん狭い幅で正典 TM.wrapLines で折り、3 行目からは
     * 2 行目へつなぐ）。渡した名前に改行があればそのまま
     */
    var ICON_LABEL_ONE_LINE = 160;
    function iconLabelLines(label) {
        var t = str(label);
        if (!t || t.indexOf('\n') >= 0 || TM.textWidth(t, TM.FONT.iconLabel.px, false) <= ICON_LABEL_ONE_LINE) { return t; }
        return balancedLines(t, TM.FONT.iconLabel.px, 2);
    }

    /**
     * アイコン（image + 名前）の並べる箱: 画像の大きさ iconW × iconH（画面と同じ — 長い辺 64）と下の名前（12px・折り返さない — 名前の帯
     * canvas-model の iconLabelBand）を合わせた箱（16 の倍数）。{ w, h, iconW, iconH }
     */
    function fitIcon(label, iconW, iconH) {
        var f = TM.FONT.iconLabel;
        var m = TM.measureText(label, { px: f.px, lineHeight: f.lineHeight, wrap: false });
        return { w: iconW, h: iconH, labelW: label ? m.width + 8 : 0, labelH: label ? TM.ICON_LABEL_GAP + m.height + 4 : 0 };
    }

    // ═══════════════════════════════════════════════════════════════════════
    // ノードを並べる前の形（見た目・大きさ）
    // ═══════════════════════════════════════════════════════════════════════

    /** tree / mindmap の深さ・枝（根から見た最初の子の番号）。根 = 入る線の無いノード（無ければ最初のノード） */
    function treeInfo(spec) {
        var children = Object.create(null), indeg = Object.create(null);
        spec.nodes.forEach(function (n) { children[n.id] = []; indeg[n.id] = 0; });
        spec.edges.forEach(function (e) { if (children[e.from] && indeg[e.to] !== undefined) { children[e.from].push(e.to); indeg[e.to]++; } });
        var roots = spec.nodes.filter(function (n) { return indeg[n.id] === 0; }).map(function (n) { return n.id; });
        if (!roots.length && spec.nodes.length) { roots = [spec.nodes[0].id]; }
        var depth = Object.create(null), branch = Object.create(null), queue = [];
        roots.forEach(function (r, i) { depth[r] = 0; branch[r] = i; queue.push(r); });
        var bi = 0;
        while (queue.length) {
            var id = queue.shift();
            children[id].forEach(function (c) {
                if (depth[c] !== undefined) { return; }
                depth[c] = depth[id] + 1;
                branch[c] = depth[id] === 0 ? bi++ : branch[id];
                queue.push(c);
            });
        }
        spec.nodes.forEach(function (n) { if (depth[n.id] === undefined) { depth[n.id] = 0; branch[n.id] = bi++; } });
        return { depth: depth, branch: branch, children: children, roots: roots };
    }

    /**
     * ノードごとの見た目と大きさ: { [id]: { id, look, w, h, text, sections, icon, iconLabel } }。icons = { [ノードの id]: { w, h } }（アイコンの画像の
     * 大きさ — 呼ぶ側が集から写した画像の元の大きさから画面と同じに決めたもの）。同じ形のノードは幅・高さを真ん中の値まで広げてそろえる（ばらつきを
     * 減らす — 文字の長いノードはそのまま）
     */
    function prepareNodes(spec, th, opts) {
        var o = opts || {};
        var ctx = spec.kind === 'tree' || spec.kind === 'mindmap' ? treeInfo(spec) : null;
        var out = Object.create(null);
        spec.nodes.forEach(function (n) {
            var look = nodeLook(spec.kind, n, th, ctx);
            var p = { id: n.id, look: look, text: n.label, sections: null, icon: null, w: 0, h: 0 };
            if (look.type === 'image') {
                var sz = o.icons && o.icons[n.id] ? o.icons[n.id] : { w: 64, h: 64 };
                // 長い名前は 2 行まで折る（アイコンの名前は改行のまま描く — 画面の white-space: pre。並べる幅が名前で広がりすぎない）
                p.iconLabel = iconLabelLines(n.label);
                var fi = fitIcon(p.iconLabel, sz.w, sz.h);
                p.w = fi.w; p.h = fi.h; p.labelW = fi.labelW; p.labelH = fi.labelH; p.icon = n.icon;
            } else if (look.type === 'sticky') {
                var fs = fitSticky(n.label); p.w = fs.w; p.h = fs.h;
            } else if (look.shape === 'uml-class') {
                var title = spec.kind === 'class' ? classTitle(n) : (n.label || n.id);
                var attrs = n.attributes.join('\n'), ops = spec.kind === 'class' ? n.operations.join('\n') : '';
                if (spec.kind === 'er') {
                    // ER 図の列は上下 2 つの区画に半分ずつ（キャンバスのクラスの形は属性と操作の区画が同じ高さ — 操作の無い ER の箱の下が空にならない:
                    // 2026-12-16 の見直し）。上から順のまま（キー PK・FK が先なら上の区画）
                    var half = Math.ceil(n.attributes.length / 2);
                    attrs = n.attributes.slice(0, half).join('\n');
                    ops = n.attributes.slice(half).join('\n');
                }
                var fc = fitClass(title, attrs, ops);
                p.w = fc.w; p.h = fc.h; p.text = title; p.sections = [title, attrs, ops];
            } else if (look.shape === 'uml-actor') {
                // 人の形: 名前は箱の下の 1 行（形の余白 — 下の 22px）。1 行に入らない長い名前はふつうの箱にする
                var lw = TM.measureText(n.label, { px: BODY.px, wrap: false }).width;
                if (lw + 8 <= 256 + 48) { p.w = Math.max(64, stepUp(lw + 16 - 48)); p.h = 96; }
                else { look.shape = th.box; var fb = fitShape(look.shape, n.label); p.w = fb.w; p.h = fb.h; }
            } else if (look.shape === 'uml-lifeline') {
                p.w = Math.max(128, stepUp(TM.measureText(n.label, { px: BODY.px, wrap: false }).width + 2 * TM.LIFELINE_LABEL_PAD + 2 * SZ.padX));
                p.w = Math.min(p.w, 256);
                p.h = CM.LIFELINE_HEAD + CM.LIFELINE_MIN_LENGTH;
            } else {
                var mind = spec.kind === 'mindmap' && ctx && ctx.depth[n.id] === 0;
                var decision = look.shape === 'flow-decision' || look.shape === 'diamond';
                var f;
                if (decision) { var fd = fitDecision(look.shape, n.label); f = fd.size; p.text = fd.text; }
                else { f = fitShape(look.shape, n.label, mind ? { minW: 160, minH: 64 } : null); }
                p.w = f.w; p.h = f.h;
                if (f.outside) { captionOf(p, look.shape, n.label); }
            }
            out[n.id] = p;
        });
        harmonize(spec, out);
        return { nodes: out, tree: ctx };
    }

    /**
     * 文字を箱の外に描く形（開始・終了・同期バー）の下の名前の帯: 並べる部品が名前の分も空けるよう、アイコンの名前と同じ形（labelW・labelH）で持つ
     * （名前の箱は正典 TM.itemTextBlocks — 画面・check と同じ所）
     */
    function captionOf(p, shape, label) {
        if (!label) { return; }
        var t = TM.itemTextBlocks({ type: 'shape', shape: shape, x: 0, y: 0, w: p.w, h: p.h, text: label })[0];
        if (!t || t.part !== 'label' || !(t.box.h > 0)) { return; }
        var m = TM.measureText(t.text, { px: t.px, lineHeight: t.lineHeight, maxWidth: t.wrap ? t.box.w : 0 });
        p.labelW = Math.ceil(m.width) + 8;
        p.labelH = Math.ceil(t.box.y - p.h + t.box.h) + 4;
    }

    /** 同じ形（アイコン・クラス・生存線・人の形・文字を箱の外に描く形は除く）のノードの幅・高さを、その形の真ん中の値まで広げる */
    function harmonize(spec, prep) {
        var groups = Object.create(null);
        Object.keys(prep).forEach(function (id) {
            var p = prep[id];
            if (p.look.type === 'image' || p.look.shape === 'uml-class' || p.look.shape === 'uml-lifeline' || p.look.shape === 'uml-actor') { return; }
            if (p.look.type === 'shape' && TM.textOutside(p.look.shape)) { return; }
            var k = p.look.type + ':' + (p.look.shape || '');
            (groups[k] || (groups[k] = [])).push(p);
        });
        var median = function (arr) { var s = arr.slice().sort(function (a, b) { return a - b; }); return s[Math.floor((s.length - 1) / 2)]; };
        Object.keys(groups).forEach(function (k) {
            var list = groups[k];
            if (list.length < 2) { return; }
            var mw = median(list.map(function (p) { return p.w; })), mh = median(list.map(function (p) { return p.h; }));
            // 広げすぎない（文字の少ないノードが大きな空の箱にならない — 幅は 1.6 倍・高さは 1 刻みまで）
            list.forEach(function (p) {
                if (p.w < mw) { p.w = Math.min(mw, stepUp(p.w * 1.6)); }
                if (p.h < mh) { p.h = Math.min(mh, p.h + ST.SIZE_STEP); }
            });
        });
    }

    // ═══════════════════════════════════════════════════════════════════════
    // 線の見た目（矢じり・線の種類・色）
    // ═══════════════════════════════════════════════════════════════════════

    /** ER 図の線の既定のラベル（多重度 — 線のラベルは 1 つなので真ん中に「1 : N」） */
    var ER_LABELS = { 'one-to-one': '1 : 1', 'one-to-many': '1 : N', 'many-to-many': 'N : M', relation: '' };

    /**
     * 線の見た目 { fromEnd, toEnd, style, width, color, label, reverse }。reverse = 並べるときは向きを逆に数える（クラス図の汎化・実現 — 親を上に）
     */
    function edgeLook(kind, e, th) {
        var look = { fromEnd: 'none', toEnd: 'arrow', style: e.style || 'solid', width: th.edge.width, color: e.color || (e.role ? ST.roleColor(th, e.role) : th.edge.color), label: e.label, reverse: false };
        if (kind === 'tree' || kind === 'mindmap') { look.toEnd = 'none'; }
        if (kind === 'architecture' && e.type === 'async') { look.style = e.style || 'dashed'; }
        if (kind === 'cards') { look.toEnd = 'none'; }
        if (kind === 'class') {
            if (e.type === 'inherit') { look.toEnd = 'triangle'; look.reverse = true; }
            else if (e.type === 'implement') { look.toEnd = 'triangle'; look.style = e.style || 'dashed'; look.reverse = true; }
            else if (e.type === 'compose') { look.fromEnd = 'diamond-filled'; look.toEnd = 'none'; }
            else if (e.type === 'aggregate') { look.fromEnd = 'diamond'; look.toEnd = 'none'; }
            else if (e.type === 'depend') { look.style = e.style || 'dashed'; }
            else { look.toEnd = 'none'; }
        }
        if (kind === 'er') {
            look.toEnd = 'none';
            if (!look.label) { look.label = ER_LABELS[e.type] || ''; }
        }
        if (kind === 'sequence') {
            if (e.type === 'return') { look.style = e.style || 'dashed'; }
            // 非同期のメッセージ: 白抜きの矢じり（UML の開いた矢じりに近い形 — 呼び出しの塗った矢じりと見分ける: 2026-12-16 の見直し）
            if (e.type === 'async') { look.toEnd = 'triangle'; }
        }
        // arrow を渡せばそれ（矢じりの形は種類の決まりのまま、付ける端だけ変える）
        if (e.arrow) {
            var head = look.toEnd !== 'none' ? look.toEnd : (look.fromEnd !== 'none' ? look.fromEnd : 'arrow');
            look.fromEnd = e.arrow === 'start' || e.arrow === 'both' ? (look.fromEnd !== 'none' ? look.fromEnd : head) : 'none';
            look.toEnd = e.arrow === 'end' || e.arrow === 'both' ? head : 'none';
        }
        return look;
    }

    // ═══════════════════════════════════════════════════════════════════════
    // 段に並べる（流れ図・構成図・クラス図・ER 図・木 — ELK layered）
    // ═══════════════════════════════════════════════════════════════════════

    var ELK_DIR = { down: 'DOWN', right: 'RIGHT', up: 'UP', left: 'LEFT' };

    function padOpt(t, l, b, r) { return '[top=' + t + ',left=' + l + ',bottom=' + b + ',right=' + r + ']'; }

    /**
     * グループ（フレーム）の内側の上の余白: 角のアイコンを持つグループ（アイコンフレーム — cornerIcon）は SP.iconTop（左上の角の中の 32 × 32 の
     * アイコンに中身が重ならない — ユーザー依頼 2026-12-16）、ほかは SP.group。グループを並べる道（ELK のグループ・カードの列）は全部これを使う
     */
    function groupTop(g) { return g && g.cornerIcon ? Math.max(SP.group, SP.iconTop) : SP.group; }
    /** 図の外枠の内側の上の余白（外枠が角のアイコンを持つ — tidy で並べ直すアイコンフレーム: spec.outerIcon — なら SP.iconTop） */
    function outerTop(spec) { return spec && spec.outerIcon ? Math.max(SP.diagram, SP.iconTop) : SP.diagram; }

    /** ELK layered の設定（間隔は型の SPACING — 格子の倍数） */
    function layeredOptions(dir, hasGroups, extra) {
        var o = {
            'elk.algorithm': 'layered',
            'elk.direction': ELK_DIR[dir] || 'DOWN',
            'elk.edgeRouting': 'ORTHOGONAL',
            'elk.json.edgeCoords': 'ROOT',
            'elk.json.shapeCoords': 'ROOT',
            'elk.padding': padOpt(SP.diagram, SP.diagram, SP.diagram, SP.diagram),
            'elk.spacing.nodeNode': String(SP.node),
            'elk.layered.spacing.nodeNodeBetweenLayers': String(SP.layer),
            'elk.spacing.edgeNode': String(SP.edge),
            'elk.spacing.edgeEdge': String(SP.edgeEdge),
            'elk.layered.spacing.edgeNodeBetweenLayers': String(SP.edge),
            'elk.layered.spacing.edgeEdgeBetweenLayers': String(SP.edgeEdge),
            'elk.spacing.componentComponent': String(SP.layer),
            'elk.spacing.labelNode': '8',
            // 同じ辺に分けて並べる線の口の間（矢じりの幅より広く — 重ならない）
            'elk.spacing.portPort': '24',
            'elk.layered.nodePlacement.strategy': 'BRANDES_KOEPF',
            'elk.layered.nodePlacement.bk.fixedAlignment': 'BALANCED',
            'elk.layered.considerModelOrder.strategy': 'NODES_AND_EDGES',
            // 輪のある図（流れ図の戻り）は、渡した順の深さ優先で戻る線を見つけて逆に数える（MODEL_ORDER は輪の無い「順の逆向き」の線まで逆にする —
            // クラス図の親を上にする向き・グループの外から入る線が崩れた: 2026-12-16 の見本で確かめた）
            'elk.layered.cycleBreaking.strategy': 'DEPTH_FIRST',
            'elk.edgeLabels.placement': 'CENTER',
            'elk.hierarchyHandling': hasGroups ? 'INCLUDE_CHILDREN' : 'SEPARATE_CHILDREN',
            'elk.layered.thoroughness': '7',
            // グループ（フレーム）をまたぐ線を 1 つの口にまとめない（まとめると、入る線が 1 本に重なり、ラベルがどの線のものか分からない — 2026-12-16 の見直し）
            'elk.layered.mergeHierarchyEdges': 'false',
            'elk.randomSeed': '1'
        };
        if (extra) { Object.keys(extra).forEach(function (k) { o[k] = extra[k]; }); }
        return o;
    }

    /** 線のラベルの ELK の大きさ（12px の 1 行 + 縁取り） */
    function elkEdgeLabels(label) {
        var t = TM.oneLine(label);
        if (!t) { return []; }
        return [{ text: t, width: Math.ceil(TM.textWidth(t, TM.FONT.edgeLabel.px, false) + 12), height: 20 }];
    }

    /**
     * ELK の graph を作る: グループ = 子を持つ ELK のノード（箱は枠の上の名前の帯を含む — 上の余白 = 帯 + グループの余白。名前の無いグループは帯なし）、
     * ノード = 大きさの決まった ELK のノード（アイコンは画像の箱と、下の外の名前 — ELK が名前の分も空ける）、線 = 根に置く（INCLUDE_CHILDREN）
     */
    function layeredGraph(spec, prep, dir, rootExtra, decisionSides) {
        var hasGroups = spec.groups.length > 0;
        var root = { id: 'root', layoutOptions: layeredOptions(dir, hasGroups, rootExtra), children: [], edges: [] };
        // 外枠が角のアイコンを持つ（tidy で並べ直すアイコンフレーム）: 中身をアイコンの下から（ユーザー依頼 2026-12-16）
        if (spec.outerIcon) { root.layoutOptions['elk.padding'] = padOpt(outerTop(spec), SP.diagram, SP.diagram, SP.diagram); }
        // グループ（子を持つノード）の中も同じ間隔・並べ方（ELK は子の並べ方を子を持つノード自身の設定で読む — 書かないと既定の狭い間隔になる）
        // （INCLUDE_CHILDREN では、並びの順・輪の切り方などは根の設定だけ — 子を持つノードに書くと ELK が断る。間隔・向き・線の形・ラベルだけを写す）
        var inherited = {};
        Object.keys(root.layoutOptions).forEach(function (k) {
            if (k.indexOf('elk.spacing.') === 0 || k.indexOf('elk.layered.spacing.') === 0 || k === 'elk.direction' || k === 'elk.edgeRouting' || k === 'elk.algorithm' || k === 'elk.edgeLabels.placement') {
                inherited[k] = root.layoutOptions[k];
            }
        });
        var elkNode = Object.create(null);
        var gById = Object.create(null);
        spec.groups.forEach(function (g) { gById[g.id] = g; });
        // グループは、中の最初のもの（ノード・子のグループ）が出てくる所に入れる（並びの順 = 渡した順 — ELK は並びの順を手がかりに段の中を並べる）
        var ensureGroup = function (gid) {
            if (elkNode['g:' + gid]) { return elkNode['g:' + gid]; }
            var g = gById[gid];
            var band = g.label ? SP.labelBand : 0;
            var top = groupTop(g);
            var lw = frameLabelWidth(g.label);
            var lo = {};
            Object.keys(inherited).forEach(function (k) { lo[k] = inherited[k]; });
            lo['elk.padding'] = padOpt(band + top, SP.group, SP.group, SP.group);
            lo['elk.nodeSize.constraints'] = 'MINIMUM_SIZE';
            // 縦（DOWN / UP）では、ELK の layered は中で縦横を入れ替えて並べ、子を持つノード（INCLUDE_CHILDREN）の nodeSize.minimum を入れ替えずに
            // 使う（2026-12-17 に確かめた — 下向きの構成図でグループの幅が名前より狭くなった: (225,112) を渡すと w 112・h 225 で返る）。縦では入れ替えて渡す
            var minW = Math.ceil(lw + 2 * SP.group), minH = band + top + SP.group + 16;
            var vertical = root.layoutOptions['elk.direction'] === 'DOWN' || root.layoutOptions['elk.direction'] === 'UP';
            lo['elk.nodeSize.minimum'] = vertical ? '(' + minH + ',' + minW + ')' : '(' + minW + ',' + minH + ')';
            var node = { id: 'g:' + gid, children: [], edges: [], layoutOptions: lo };
            elkNode['g:' + gid] = node;
            (g.parent ? ensureGroup(g.parent).children : root.children).push(node);
            return node;
        };
        spec.nodes.forEach(function (n) {
            var p = prep.nodes[n.id];
            var node = { id: 'n:' + n.id, width: p.w, height: p.h };
            if (p.labelW) {
                node.labels = [{ text: n.label, width: Math.ceil(p.labelW), height: Math.ceil(p.labelH), layoutOptions: { 'elk.nodeLabels.placement': 'OUTSIDE V_BOTTOM H_CENTER' } }];
            }
            elkNode['n:' + n.id] = node;
            (n.group ? ensureGroup(n.group).children : root.children).push(node);
        });
        spec.groups.forEach(function (g) { ensureGroup(g.id); });   // 中が空のグループ
        var nIds = Object.create(null);
        spec.nodes.forEach(function (n) { nIds[n.id] = true; });
        // 口（ELK の port）: 縁が箱の辺に沿わない形のうち、辺の真ん中だけが縁の上の形（ひし形の頂点・雲・人の形など — portSpanOf が 'center'）は
        // 辺の真ん中に決まった口（FIXED_POS）。辺にまっすぐな所がある形（円柱の横・書類・角の丸い端の上下・アイコンの四方 — 余白 margins）は線ごとに
        // 口を作り、ELK が辺のまっすぐな所に沿って分けて並べる（FIXED_SIDE — 入る線が 1 本にまとまらない・矢じりが重ならない: 2026-12-16 の見直し）。
        // 四角い形は口を作らない（ELK が辺に沿って並べる）。木・マインドマップは全部のノードを辺の真ん中の口に（親から子への線が 1 か所から分かれる）
        var allCenter = spec.kind === 'tree' || spec.kind === 'mindmap';
        var SIDE_NAME = { N: 'NORTH', S: 'SOUTH', E: 'EAST', W: 'WEST' };
        var ports = Object.create(null);
        spec.nodes.forEach(function (n) {
            var p = prep.nodes[n.id];
            var span = allCenter ? 'center' : portSpanOf(p);
            if (!span) { return; }
            var node = elkNode['n:' + n.id], w = p.w, h = p.h;
            if (span === 'center') {
                var mk = function (side, x, y) { return { id: 'n:' + n.id + ':' + side, x: x, y: y, width: 0, height: 0, layoutOptions: { 'elk.port.side': SIDE_NAME[side] } }; };
                node.ports = [mk('N', w / 2, 0), mk('E', w, h / 2), mk('S', w / 2, h), mk('W', 0, h / 2)];
                node.layoutOptions = { 'elk.portConstraints': 'FIXED_POS' };
                ports[n.id] = { decision: p.look.shape === 'flow-decision' || p.look.shape === 'diamond', center: true };
                return;
            }
            node.ports = [];
            node.layoutOptions = {
                'elk.portConstraints': 'FIXED_SIDE',
                'elk.portAlignment.default': 'CENTER',
                'elk.spacing.portPort': '24',
                'elk.spacing.portsSurrounding': padOpt(Math.ceil(span.t), Math.ceil(span.l), Math.ceil(span.b), Math.ceil(span.r))
            };
            ports[n.id] = { decision: false, center: false, node: node, seq: 0 };
        });
        var sides = SIDES[dir] || SIDES.down;
        // 出る口: ふつうは流れの向きの辺（下向きなら下）。判断（ひし形）の枝は decisionSides（1 回目に並べた子の位置から決めた辺 — chooseDecisionSides）。
        // 辺に沿って分ける形は線の端ごとに新しい口
        // グループ（フレーム）に付く線: グループの辺の真ん中に口（ELK の FIXED_RATIO — 大きさが決まってからも辺の割合の所）。同じ辺に何本も付けば
        // 真ん中の両側へ分ける。自分の中のノード・グループとの線は口を作らない（ELK が中へ引く）
        var gPorts = Object.create(null);
        var inside = function (gid, other) {
            var g = nIds[other] ? (spec.nodes.filter(function (n) { return n.id === other; })[0] || {}).group : other;
            for (var k = 0; g && k < 64; k++) { if (g === gid) { return true; } g = gById[g] ? gById[g].parent : null; }
            return false;
        };
        var groupPort = function (gid, side) {
            var node = ensureGroup(gid);
            var bySide = gPorts[gid] || (gPorts[gid] = Object.create(null));
            var list = bySide[side] || (bySide[side] = []);
            var port = { id: 'g:' + gid + ':' + side + ':' + list.length, width: 0, height: 0, layoutOptions: { 'elk.port.side': SIDE_NAME[side] } };
            list.push(port);
            (node.ports || (node.ports = [])).push(port);
            return port.id;
        };
        // 横向き（右・左）だけ: 縦向きでは ELK が上下の辺の口を左の端（名前の帯の所）に寄せてしまう — 縦向きは口を作らず、並べた後に名前を
        // 避けて付け直す（fixGroupEnds）
        var groupPorts = dir === 'right' || dir === 'left';
        var end = function (id, outgoing, eid, other) {
            if (!nIds[id]) {
                if (!groupPorts || inside(other, id)) { return 'g:' + id; }
                // 自分の中のノード・グループとの線: 流れの入る辺（グループから中へ）・出る辺（中からグループへ）の口から中へ引く（口が無いと ELK は
                // 出る辺から出して中をぐるっと回る — 2026-12-16 の見直しの grp-hier）
                if (inside(id, other)) { return groupPort(id, outgoing ? sides.inp : sides.out[0]); }
                return groupPort(id, outgoing ? sides.out[0] : sides.inp);
            }
            var pt = ports[id];
            if (!pt) { return 'n:' + id; }
            var side = !outgoing ? sides.inp : (pt.decision && decisionSides && decisionSides[eid] ? decisionSides[eid] : sides.out[0]);
            if (pt.center) { return 'n:' + id + ':' + side; }
            var pid = 'n:' + id + ':' + side + ':' + (pt.seq++);
            pt.node.ports.push({ id: pid, width: 0, height: 0, layoutOptions: { 'elk.port.side': SIDE_NAME[side] } });
            return pid;
        };
        spec.edges.forEach(function (e) {
            var lk = e.look;
            var s = lk.reverse ? e.to : e.from, t = lk.reverse ? e.from : e.to;
            root.edges.push({ id: 'e:' + e.id, sources: [end(s, true, e.id, t)], targets: [end(t, false, e.id, s)], labels: elkEdgeLabels(lk.label) });
        });
        // グループの口: 辺を決めて（FIXED_SIDE）辺の真ん中へ寄せる（入れ物の大きさは並べてから決まる — 割合・位置では決められない）
        Object.keys(gPorts).forEach(function (gid) {
            var node = elkNode['g:' + gid];
            node.layoutOptions['elk.portConstraints'] = 'FIXED_SIDE';
            node.layoutOptions['elk.portAlignment.default'] = 'CENTER';
            node.layoutOptions['elk.portAlignment.north'] = 'CENTER';
            node.layoutOptions['elk.portAlignment.south'] = 'CENTER';
            node.layoutOptions['elk.portAlignment.east'] = 'CENTER';
            node.layoutOptions['elk.portAlignment.west'] = 'CENTER';
            node.layoutOptions['elk.spacing.portPort'] = '24';
        });
        return root;
    }

    /** 向きごとの入る口・出る口（主の出口・2 本目・3 本目 — 下向きなら下・右・左） */
    var SIDES = { down: { inp: 'N', out: ['S', 'E', 'W'], axis: 'x' }, right: { inp: 'W', out: ['E', 'S', 'N'], axis: 'y' }, up: { inp: 'S', out: ['N', 'E', 'W'], axis: 'x' }, left: { inp: 'E', out: ['W', 'S', 'N'], axis: 'y' } };

    /** 判断の形（ひし形 — 枝ごとに出る辺を変える）か */
    function isDecisionPrep(p) { return !!p && p.look.type === 'shape' && (p.look.shape === 'flow-decision' || p.look.shape === 'diamond'); }

    /** 2 本以上の枝を持つ判断のノードがあるか（あれば 2 回並べる） */
    function hasDecisionBranches(spec, prep) {
        var out = Object.create(null);
        spec.edges.forEach(function (e) { var s = e.look.reverse ? e.to : e.from; out[s] = (out[s] || 0) + 1; });
        return spec.nodes.some(function (n) { return isDecisionPrep(prep.nodes[n.id]) && (out[n.id] || 0) >= 2; });
    }

    /**
     * 判断の枝の出る辺（1 回目 — どの枝も主の出口 — に並べた子の位置から）: 枝が 2 本なら、子が真ん中に近い方を主の出口（下向きなら下）・もう 1 本を
     * 子のいる側の辺（右か左）。3 本以上なら、いちばん左（上）・いちばん右（下）の子を左右（上下）の辺・ほかを主の出口。{ ELK の線の id → 辺 }
     */
    function chooseDecisionSides(spec, prep, got, dir) {
        var sides = SIDES[dir] || SIDES.down;
        var ax = sides.axis;
        var byNode = Object.create(null);
        spec.edges.forEach(function (e) {
            var s = e.look.reverse ? e.to : e.from, t = e.look.reverse ? e.from : e.to;
            if (!isDecisionPrep(prep.nodes[s])) { return; }
            (byNode[s] || (byNode[s] = [])).push({ e: e, t: t });
        });
        var center = function (key) { var b = got.nodes['n:' + key] || got.nodes['g:' + key]; return b ? { x: b.x + b.w / 2, y: b.y + b.h / 2 } : null; };
        var out = Object.create(null);
        Object.keys(byNode).forEach(function (s) {
            var list = byNode[s], c = center(s);
            if (!c || list.length < 2) { return; }
            var withD = list.map(function (x) { var tc = center(x.t); return { e: x.e, d: tc ? tc[ax] - c[ax] : 0 }; });
            withD.sort(function (a, b) { return a.d - b.d; });
            // 横（縦）の辺: 下向き・上向きは x の小さい方 = 左（W）・大きい方 = 右（E）、右向き・左向きは y の小さい方 = 上（N）・大きい方 = 下（S）
            var lowSide = ax === 'x' ? 'W' : 'N', highSide = ax === 'x' ? 'E' : 'S';
            if (withD.length === 2) {
                var mainI = Math.abs(withD[0].d) <= Math.abs(withD[1].d) ? 0 : 1, other = withD[1 - mainI];
                out[withD[mainI].e.id] = sides.out[0];
                out[other.e.id] = other.d >= withD[mainI].d ? highSide : lowSide;
                return;
            }
            withD.forEach(function (x, i) { out[x.e.id] = i === 0 ? lowSide : (i === withD.length - 1 ? highSide : sides.out[0]); });
        });
        return out;
    }

    /** 線を辺の真ん中の口に付ける形か（縁が箱の辺に沿わない形・アイコン — 四角い形は ELK が辺に沿って並べる） */
    function centerPorted(p) {
        if (p.look.type === 'image') { return true; }
        if (p.look.type !== 'shape') { return false; }
        return ['rect', 'rounded', 'flow-process', 'uml-class', 'uml-note', 'uml-component', 'uml-package', 'uml-lifeline'].indexOf(p.look.shape) < 0;
    }

    /**
     * 線の口の置き方: null（四角い形 — ELK が辺に沿って並べる）/ 'center'（辺の真ん中だけが縁の上 — ひし形・雲・人の形・三角・楕円など）/
     * { t, b, l, r }（辺のまっすぐな所に線ごとに口を分けて並べる — ELK の portsSurrounding: 横の辺の上下の端・上下の辺の左右の端から空ける長さ。
     * 形は正典 canvas-model の shapeGeometry と同じ寸法: 円柱の楕円・書類の波・角の丸い端の半円・平行四辺形の傾き）
     */
    function portSpanOf(p) {
        if (!centerPorted(p)) { return null; }
        var w = p.w, h = p.h;
        if (p.look.type === 'image') { return { t: 8, b: 8, l: 8, r: 8 }; }
        switch (p.look.shape) {
            case 'cylinder': case 'flow-database': {
                var ry = Math.max(1, Math.min(h * 0.15, w * 0.25, 18));
                return { t: ry + 4, b: ry + 4, l: w / 2 - w / 6, r: w / 2 - w / 6 };
            }
            case 'flow-document': {
                var a = Math.max(1, Math.min(h * 0.12, 14));
                return { t: 8, b: 2 * a + 4, l: w * 0.4, r: w * 0.4 };
            }
            case 'flow-terminator': return { t: h / 2 - 1, b: h / 2 - 1, l: h / 2, r: h / 2 };
            case 'parallelogram': case 'flow-data': {
                var sk = Math.min(w * 0.25, h * 0.6);
                return { t: h / 2 - 1, b: h / 2 - 1, l: sk + 4, r: sk + 4 };
            }
            case 'hexagon': {
                var k = Math.min(w * 0.25, h * 0.5);
                return { t: h / 2 - 1, b: h / 2 - 1, l: k + 4, r: k + 4 };
            }
            default: return 'center';
        }
    }

    /** ELK の答えの中のノード（ROOT の座標）と線を集める */
    function collectElk(res) {
        var nodes = Object.create(null), edges = Object.create(null);
        var walk = function (n) {
            (n.children || []).forEach(function (c) { nodes[c.id] = { x: c.x || 0, y: c.y || 0, w: c.width || 0, h: c.height || 0 }; walk(c); });
            (n.edges || []).forEach(function (e) { edges[e.id] = e; });
        };
        walk(res);
        return { nodes: nodes, edges: edges, w: res.width || 0, h: res.height || 0 };
    }

    /** 直角の折れ線の点の並びから、同じ点の続きとまっすぐ並んだ真ん中の点を除く */
    function simplify(pts) {
        var a = [];
        pts.forEach(function (p) { var q = a[a.length - 1]; if (!q || Math.abs(q.x - p.x) > 1e-6 || Math.abs(q.y - p.y) > 1e-6) { a.push({ x: p.x, y: p.y }); } });
        var out = [];
        for (var i = 0; i < a.length; i++) {
            var prev = out[out.length - 1], next = a[i + 1];
            if (prev && next && ((Math.abs(prev.x - a[i].x) < 1e-6 && Math.abs(a[i].x - next.x) < 1e-6) || (Math.abs(prev.y - a[i].y) < 1e-6 && Math.abs(a[i].y - next.y) < 1e-6))) { continue; }
            out.push(a[i]);
        }
        return out;
    }

    /**
     * 格子に合わせて動かしたノードに線の端を合わせる: 始点を dS・終点を dE だけ動かし、端の区間の向きを保つように隣の曲がり点を同じ向きに動かす
     * （真ん中の区間はそのまま）。まっすぐな線の両端がずれたら、真ん中で段を付ける
     */
    function shiftEnds(pts, dS, dE) {
        var P = simplify(pts);
        if (P.length < 2) { return P; }
        var n = P.length;
        var vert = function (a, b) { return Math.abs(a.x - b.x) < 1e-6; };
        var origFirstVert = vert(P[0], P[1]), origLastVert = vert(P[n - 2], P[n - 1]);
        var S = { x: P[0].x + dS.x, y: P[0].y + dS.y }, E = { x: P[n - 1].x + dE.x, y: P[n - 1].y + dE.y };
        if (n === 2) {
            if (Math.abs(S.x - E.x) < 1e-6 || Math.abs(S.y - E.y) < 1e-6) { return [S, E]; }
            if (origFirstVert) { var my = (S.y + E.y) / 2; return [S, { x: S.x, y: my }, { x: E.x, y: my }, E]; }
            var mx = (S.x + E.x) / 2;
            return [S, { x: mx, y: S.y }, { x: mx, y: E.y }, E];
        }
        P[0] = S; P[n - 1] = E;
        if (origFirstVert) { P[1] = { x: S.x, y: P[1].y }; } else { P[1] = { x: P[1].x, y: S.y }; }
        if (origLastVert) { P[n - 2] = { x: E.x, y: P[n - 2].y }; } else { P[n - 2] = { x: P[n - 2].x, y: E.y }; }
        return simplify(P);
    }

    /** これより短い段（平行な 2 つの区間の間の短い区間）は消す（world px — 格子に合わせた後の小さな段・ELK のラベルを避けた段） */
    var JOG_MAX = 12;

    /**
     * 直角の折れ線の小さな段を消す: 平行な 2 つの区間を結ぶ短い区間があれば、端（始点・終点）に付いていない方の区間をもう一方の線へ寄せる
     * （両方とも端に付いていれば残す — 口の位置は動かさない）
     */
    function removeJogs(pts, ends) {
        var P = simplify(pts);
        var vert = function (a, b) { return Math.abs(a.x - b.x) < 1e-6; };
        var E = ends || {};
        // 端の点を辺に沿って動かせるか（辺の上に残る — 角から 8px 内側）。動かせる端 = 辺に沿って ELK が口を並べた端（四角い形）
        var slides = function (box, p, along, to) {
            if (!box) { return false; }
            return along === 'x' ? to >= box.x + 8 && to <= box.x + box.w - 8 : to >= box.y + 8 && to <= box.y + box.h - 8;
        };
        for (var guard = 0; guard < 50; guard++) {
            var changed = false;
            for (var k = 1; k + 2 < P.length; k++) {
                var a = P[k - 1], b = P[k], c = P[k + 1], d = P[k + 2];
                var v1 = vert(a, b), v2 = vert(c, d), vm = vert(b, c);
                if (v1 !== v2 || vm === v1) { continue; }
                var len = Math.abs(c.x - b.x) + Math.abs(c.y - b.y);
                if (len >= JOG_MAX || len < 1e-6) { continue; }
                if (k - 1 >= 1) {
                    // 前の区間（始点に付いていない）を次の区間の線へ
                    if (v1) { P[k - 1] = { x: c.x, y: a.y }; P[k] = { x: c.x, y: b.y }; } else { P[k - 1] = { x: a.x, y: c.y }; P[k] = { x: b.x, y: c.y }; }
                } else if (k + 2 <= P.length - 2) {
                    // 次の区間（終点に付いていない）を前の区間の線へ
                    if (v2) { P[k + 1] = { x: b.x, y: c.y }; P[k + 2] = { x: b.x, y: d.y }; } else { P[k + 1] = { x: c.x, y: b.y }; P[k + 2] = { x: d.x, y: b.y }; }
                } else if (E.startFree && slides(E.startBox, a, v1 ? 'x' : 'y', v1 ? c.x : c.y)) {
                    // 両方とも端に付いた区間: 始点を辺に沿って動かせれば、始点の区間を終点の区間の線へ
                    if (v1) { P[k - 1] = { x: c.x, y: a.y }; P[k] = { x: c.x, y: b.y }; } else { P[k - 1] = { x: a.x, y: c.y }; P[k] = { x: b.x, y: c.y }; }
                } else if (E.endFree && slides(E.endBox, d, v2 ? 'x' : 'y', v2 ? b.x : b.y)) {
                    if (v2) { P[k + 1] = { x: b.x, y: c.y }; P[k + 2] = { x: b.x, y: d.y }; } else { P[k + 1] = { x: c.x, y: b.y }; P[k + 2] = { x: d.x, y: b.y }; }
                } else { continue; }
                P = simplify(P);
                changed = true;
                break;
            }
            if (!changed) { break; }
        }
        return P;
    }

    /**
     * グループ（フレーム）に付く線の端を、格子に合わせて外へ広げたフレームの枠へ付け直す（ELK の箱は枠の上の名前の帯を含む — 上の辺の端は名前の
     * 帯の上にある: 帯の下の枠まで伸ばす）。上の辺の端が名前（枠の上の 1 行）の所なら、名前の右へずらす（矢じりが名前に重ならない — 2026-12-16 の
     * 見直し 8）。pts = 始点から終点の直角の折れ線・atStart = 始点の端か・eb = ELK の箱・box = フレームの枠・label = フレームの名前
     */
    function fixGroupEnd(pts, atStart, eb, box, label) {
        if (!eb || !box || pts.length < 2) { return pts; }
        var P = pts.map(function (q) { return { x: q.x, y: q.y }; });
        var i = atStart ? 0 : P.length - 1, j = atStart ? 1 : P.length - 2;
        var p = P[i], q = P[j];
        var near = function (a, b) { return Math.abs(a - b) < 1.5; };
        var vertical = Math.abs(p.x - q.x) < 1e-6;
        if (near(p.x, eb.x)) { p.x = box.x; if (!vertical) { /* 横の端の区間 — 長さが変わるだけ */ } else { q.x = box.x; } }
        else if (near(p.x, eb.x + eb.w)) { p.x = box.x + box.w; if (vertical) { q.x = box.x + box.w; } }
        else if (near(p.y, eb.y + eb.h)) { p.y = box.y + box.h; if (!vertical) { q.y = box.y + box.h; } }
        else if (near(p.y, eb.y)) {
            p.y = box.y;
            if (!vertical) { q.y = box.y; }
            // 名前の右へ（枠の中に収まる所まで）
            var right = box.x + frameLabelWidth(label) + 8;
            if (label && p.x < right && right + 8 <= box.x + box.w - 8) {
                var nx = ST.snapUp(right + 8);
                if (vertical && P.length >= 3) { p.x = nx; q.x = nx; }
                else if (vertical) {
                    // まっすぐな縦の線: 真ん中で横へずらす段を足す
                    var o = P[j], my = ST.snap((o.y + p.y) / 2);
                    var bends = [{ x: o.x, y: my }, { x: nx, y: my }];
                    p.x = nx;
                    P = atStart ? [p].concat(bends.reverse(), [o]) : [o].concat(bends, [p]);
                }
            }
        }
        return simplify(P);
    }

    /**
     * 箱の中の割合（0〜1 に丸める — 線の付く位置）。桁は丸めない（付く位置 × 大きさが線の端の点にぴったり戻る — 端の区間が曲がり点とそろい、
     * 画面の直角の線が段を足さない: canvas-model の manualElbowPort の onPortRay）
     */
    function anchorIn(box, p) {
        return { x: box.w > 0 ? clamp((p.x - box.x) / box.w, 0, 1) : 0.5, y: box.h > 0 ? clamp((p.y - box.y) / box.h, 0, 1) : 0.5 };
    }

    /** 点を整数に（画面でポインタで置く曲がり点と同じ — canvas-model の roundPoint。直角の並びは隣どうしの x か y が同じなので崩れない） */
    function roundPath(pts) {
        return simplify(pts.map(function (q) { return { x: Math.round(q.x), y: Math.round(q.y) }; }));
    }

    /**
     * グループ → 自分の中のノード・グループ（と中 → 自分のグループ）の線が回り込んでいれば、まっすぐに引き直す。縦向きはグループに口を作れない
     * （ELK が上下の辺の口を名前の帯の所へ寄せる）ので、ELK は出る辺から出して中をぐるっと回る（2026-12-16 の見直しの grp-hier の下向き）。
     * 流れの入る辺の枠（中へ — 下向きなら上の枠）から中の item の入る辺へ・中の item の出る辺から出る辺の枠へ、中の item の真ん中の線で引く。
     * 間にノード・ほかのフレーム・フレームの名前があるか、ラベルの箱がそれらに重なるか枠の外に出るなら ELK の線のまま（check が遠回りを返す）
     */
    function straightenOwnEdges(spec, dir, boxes, gLabel, paths) {
        var sides = SIDES[dir];
        if (!sides || !spec.groups.length) { return; }
        var gById = Object.create(null), nGroup = Object.create(null);
        spec.groups.forEach(function (g) { gById[g.id] = g; });
        spec.nodes.forEach(function (n) { nGroup[n.id] = n.group || null; });
        var parentOf = function (id) { return gById[id] ? gById[id].parent : (nGroup[id] === undefined ? null : nGroup[id]); };
        var inside = function (gid, id) {
            for (var p = parentOf(id), k = 0; p && k < 64; p = parentOf(p), k++) { if (p === gid) { return true; } }
            return false;
        };
        var frameLabelBox = function (gid) {
            var b = boxes[gid], t = gLabel[gid] ? TM.itemTextBlocks({ type: 'frame', x: b.x, y: b.y, w: b.w, h: b.h, text: gLabel[gid] })[0] : null;
            return t && t.text ? t.box : null;
        };
        var hits = function (a, b) { return a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h; };
        var len = function (P) { var s = 0; for (var i = 0; i + 1 < P.length; i++) { s += Math.abs(P[i + 1].x - P[i].x) + Math.abs(P[i + 1].y - P[i].y); } return s; };
        // 辺の真ん中の点（side: N / S / E / W）・枠の辺の上で、中の item の真ん中の線の点
        var sidePoint = function (b, side) {
            if (side === 'N') { return { x: b.x + b.w / 2, y: b.y }; }
            if (side === 'S') { return { x: b.x + b.w / 2, y: b.y + b.h }; }
            if (side === 'W') { return { x: b.x, y: b.y + b.h / 2 }; }
            return { x: b.x + b.w, y: b.y + b.h / 2 };
        };
        var onFrame = function (G, side, p) {
            if (side === 'N') { return { x: p.x, y: G.y }; }
            if (side === 'S') { return { x: p.x, y: G.y + G.h }; }
            if (side === 'W') { return { x: G.x, y: p.y }; }
            return { x: G.x + G.w, y: p.y };
        };
        spec.edges.forEach(function (e) {
            var P = paths[e.id];
            if (!P || P.length < 2) { return; }
            var lk = e.look;
            var s = lk.reverse ? e.to : e.from, t = lk.reverse ? e.from : e.to;
            var container, inner, entering;
            if (gLabel[s] !== undefined && inside(s, t)) { container = s; inner = t; entering = true; }
            else if (gLabel[t] !== undefined && inside(t, s)) { container = t; inner = s; entering = false; }
            else { return; }
            var G = boxes[container], X = boxes[inner];
            if (!G || !X) { return; }
            // 中へ: 入る辺の枠 → 中の item の入る辺。外へ: 中の item の出る辺 → 出る辺の枠（ELK の向き — 逆向きの線は最後に入れ替える）
            var side = entering ? sides.inp : sides.out[0];
            var xp = sidePoint(X, side), gp = onFrame(G, side, xp);
            var C = entering ? [gp, xp] : [xp, gp];
            if (lk.reverse) { C.reverse(); }
            if (len(P) <= len(C) + 32) { return; }
            var a = C[0], b = C[1];
            // 間のもの: ノード（端の item は除く）・中の item を囲まないフレーム（端のグループ・中の item の外のグループは通ってよい）・フレームの名前
            var blocked = spec.nodes.some(function (n) { return n.id !== inner && boxes[n.id] && segHitsBox(a, b, boxes[n.id]); }) ||
                spec.groups.some(function (g) {
                    var gb = boxes[g.id];
                    if (!gb) { return false; }
                    var lb = frameLabelBox(g.id);
                    if (lb && segHitsBox(a, b, lb)) { return true; }
                    if (g.id === container || g.id === inner || inside(g.id, inner)) { return false; }
                    return segHitsBox(a, b, gb);
                });
            if (!blocked && TM.oneLine(lk.label)) {
                var L = TM.edgeLabelBox({ mx: (a.x + b.x) / 2, my: (a.y + b.y) / 2 }, lk.label);
                blocked = !L || !(L.x >= G.x && L.y >= G.y && L.x + L.w <= G.x + G.w && L.y + L.h <= G.y + G.h) ||
                    spec.nodes.some(function (n) { return boxes[n.id] && hits(L, boxes[n.id]); }) ||
                    spec.groups.some(function (g) { var lb = boxes[g.id] && frameLabelBox(g.id); return !!lb && hits(L, lb); }) ||
                    (gLabel[inner] !== undefined && hits(L, X));
            }
            // ほかの線との交差を増やさない
            if (!blocked) {
                var others = Object.keys(paths).filter(function (k) { return k !== String(e.id); }).map(function (k) { return paths[k]; });
                blocked = crossings(C, others) > crossings(P, others);
            }
            if (!blocked) { paths[e.id] = roundPath(C); }
        });
    }

    /** 直角の折れ線 P がほかの折れ線（others）と直交して交わる数（端どうしの接しは数えない） */
    function crossings(P, others) {
        var n = 0;
        for (var i = 0; i + 1 < P.length; i++) {
            var p = P[i], q = P[i + 1], pv = Math.abs(p.x - q.x) < 1e-6;
            others.forEach(function (Q) {
                for (var j = 0; j + 1 < Q.length; j++) {
                    var r = Q[j], u = Q[j + 1], qv = Math.abs(r.x - u.x) < 1e-6;
                    if (pv === qv) { continue; }
                    var V = pv ? [p, q] : [r, u], H = pv ? [r, u] : [p, q];
                    var x = V[0].x, y = H[0].y;
                    if (x > Math.min(H[0].x, H[1].x) + 1 && x < Math.max(H[0].x, H[1].x) - 1 && y > Math.min(V[0].y, V[1].y) + 1 && y < Math.max(V[0].y, V[1].y) - 1) { n++; }
                }
            });
        }
        return n;
    }

    /**
     * ELK の答え（collectElk）から、格子に乗せた図の形（plan）を作る。グループの箱は ELK の箱から名前の帯を除いた枠（外へ格子に合わせる）、
     * ノードは左上を格子に合わせ（大きさは 16 の倍数 — 真ん中もそろう）、線は端を合わせる（shiftEnds）。図の外枠 = 根（0, 0 から）
     */
    function planFromElk(spec, prep, th, got, dir) {
        var plan = { kind: spec.kind, style: spec.style, direction: spec.direction, name: spec.name, frame: null, groups: [], nodes: [], edges: [] };
        var boxes = Object.create(null), shift = Object.create(null), gLabel = Object.create(null), paths = Object.create(null);
        spec.groups.slice().sort(function (a, b) { return a.depth - b.depth || a.order - b.order; }).forEach(function (g) {
            var b = got.nodes['g:' + g.id];
            if (!b) { return; }
            var band = g.label ? SP.labelBand : 0;
            var x1 = ST.snapDown(b.x), y1 = ST.snapDown(b.y + band), x2 = ST.snapUp(b.x + b.w), y2 = ST.snapUp(b.y + b.h);
            var box = { x: x1, y: y1, w: x2 - x1, h: y2 - y1 };
            boxes[g.id] = box;
            shift[g.id] = { x: 0, y: 0 };
            gLabel[g.id] = g.label || '';
            plan.groups.push({ key: g.id, x: box.x, y: box.y, w: box.w, h: box.h, text: g.label, color: ST.groupColor(th, g), depth: g.depth, cornerIcon: !!g.cornerIcon });
        });
        spec.nodes.forEach(function (n) {
            var b = got.nodes['n:' + n.id], p = prep.nodes[n.id];
            if (!b) { return; }
            var x = snap(b.x), y = snap(b.y);
            boxes[n.id] = { x: x, y: y, w: p.w, h: p.h };
            shift[n.id] = { x: x - b.x, y: y - b.y };
            plan.nodes.push(planNode(n, p, x, y));
        });
        spec.edges.forEach(function (e) {
            var lk = e.look, ge = got.edges['e:' + e.id];
            var sec = ge && ge.sections && ge.sections[0];
            var pe = { key: e.id, from: e.from, to: e.to, label: lk.label, fromEnd: lk.fromEnd, toEnd: lk.toEnd, style: lk.style, width: lk.width, color: lk.color, route: 'elbow', points: [], fromAnchor: null, toAnchor: null };
            if (sec && sec.startPoint && sec.endPoint) {
                var pts = [sec.startPoint].concat(sec.bendPoints || [], [sec.endPoint]).map(function (q) { return { x: q.x, y: q.y }; });
                if (lk.reverse) { pts.reverse(); }
                var freeEnd = function (key) { var p = prep.nodes[key]; return !p || (!centerPorted(p) && !(spec.kind === 'tree' || spec.kind === 'mindmap')); };
                var moved = shiftEnds(pts, shift[e.from] || { x: 0, y: 0 }, shift[e.to] || { x: 0, y: 0 });
                if (gLabel[e.from] !== undefined) { moved = fixGroupEnd(moved, true, got.nodes['g:' + e.from], boxes[e.from], gLabel[e.from]); }
                if (gLabel[e.to] !== undefined) { moved = fixGroupEnd(moved, false, got.nodes['g:' + e.to], boxes[e.to], gLabel[e.to]); }
                paths[e.id] = roundPath(removeJogs(moved, { startBox: boxes[e.from], endBox: boxes[e.to], startFree: freeEnd(e.from), endFree: freeEnd(e.to) }));
            }
            plan.edges.push(pe);
        });
        straightenOwnEdges(spec, dir, boxes, gLabel, paths);
        plan.edges.forEach(function (pe) {
            var path = paths[pe.key];
            if (!path) { return; }
            pe.fromAnchor = anchorIn(boxes[pe.from], path[0]);
            pe.toAnchor = anchorIn(boxes[pe.to], path[path.length - 1]);
            pe.points = path.slice(1, -1).map(function (q) { return { x: q.x, y: q.y }; });
        });
        var w = ST.snapUp(Math.max(got.w, 2 * SP.diagram + 1)), h = ST.snapUp(Math.max(got.h, 2 * SP.diagram + 1));
        plan.frame = { x: 0, y: 0, w: w, h: h, text: spec.name };
        detourFrameLabels(plan, dir, boxes, gLabel);
        return plan;
    }

    /** フレームの名前を避ける線を試す数の上限（1 つ試すごとに plan を確かめる — scorePlan） */
    var LABEL_DETOUR_MAX = 24;

    /**
     * 縦（下向き・上向き）の図で、フレームの名前（枠の上の帯 — 画面・check と同じ正典 TM.itemTextBlocks）を縦に横切ってそのフレームの中へ入る・
     * 中から出る線を、名前の右を回る形にする（2026-12-17 — 下向きの構成図で、左寄りの中の item へ上から入る線がグループの名前を横切った。縦では
     * 線がいつも枠の上の辺を通る）。名前の外の点 → 名前の上で右へ（名前の右端 + 8）→ 枠の中（枠の上の辺と中の item の間）へ → 元の縦の線へ戻る。
     * 確かめ（check と同じ判定 — planScore）の問題が減るときだけ使う（減らなければ ELK の線のまま — check が返す）
     */
    function detourFrameLabels(plan, dir, boxes, gLabel) {
        if ((dir !== 'down' && dir !== 'up') || !plan.groups.length) { return; }
        var bands = [];
        plan.groups.forEach(function (g) {
            var b = boxes[g.key];
            if (!b || !gLabel[g.key]) { return; }
            var t = TM.itemTextBlocks({ type: 'frame', x: b.x, y: b.y, w: b.w, h: b.h, text: gLabel[g.key] })[0];
            if (t && t.text && t.box) { bands.push({ G: b, L: t.box }); }
        });
        if (!bands.length) { return; }
        var pointOf = function (box, an) { return box && an ? { x: box.x + an.x * box.w, y: box.y + an.y * box.h } : null; };
        var base = null, tries = 0;
        plan.edges.forEach(function (pe) {
            if (tries >= LABEL_DETOUR_MAX || pe.toPoint) { return; }
            var s = pointOf(boxes[pe.from], pe.fromAnchor), e = pointOf(boxes[pe.to], pe.toAnchor);
            if (!s || !e) { return; }
            var P = [s].concat(pe.points.map(function (q) { return { x: q.x, y: q.y }; }), [e]);
            var Q = detourPath(P, bands);
            if (!Q) { return; }
            if (base === null) { base = planScore(plan).problems; }
            tries++;
            var keep = pe.points;
            pe.points = Q.slice(1, -1);
            var now = planScore(plan).problems;
            if (now < base) { base = now; } else { pe.points = keep; }
        });
    }

    /**
     * P（端から端の直角の折れ線）の縦の区間で、フレームの名前の帯（bands の L — 枠 G のすぐ上）を外から枠の中へ横切る最初のものを、名前の右を回る
     * 形にした点の並び（端は動かさない）。回れない（名前の右に枠の中の余地が無い・枠の上の辺と中の点の間が狭い・端のすぐ上が名前）なら null
     */
    function detourPath(P, bands) {
        for (var i = 0; i + 1 < P.length; i++) {
            var a = P[i], b = P[i + 1];
            if (Math.abs(a.x - b.x) > 0.5) { continue; }
            var x = a.x, top = Math.min(a.y, b.y), bot = Math.max(a.y, b.y);
            for (var k = 0; k < bands.length; k++) {
                var L = bands[k].L, G = bands[k].G;
                if (x <= L.x || x >= L.x + L.w || !(top < L.y && bot > G.y + 1)) { continue; }
                var aOut = a.y < b.y;   // a が名前の上（外）・b が枠の中（下向きに入る）。逆なら中から上へ出る
                var O = aOut ? a : b, I = aOut ? b : a;
                var oIsEnd = aOut ? i === 0 : i + 1 === P.length - 1;
                var x2 = ST.snapUp(L.x + L.w + 8);
                if (x2 > G.x + G.w - 8) { return null; }
                var gapIn = I.y - G.y;
                if (gapIn < 16) { return null; }
                var yIn = G.y + Math.max(8, Math.min(24, Math.round(gapIn / 2)));
                var yA = O.y, seq = [];
                if (oIsEnd) {
                    yA = L.y - 12;
                    if (yA - O.y < 8) { return null; }
                    seq.push({ x: x, y: yA });
                }
                seq.push({ x: x2, y: yA }, { x: x2, y: yIn }, { x: x, y: yIn });
                if (!aOut) { seq.reverse(); }
                return roundPath(P.slice(0, i + 1).concat(seq, P.slice(i + 1)));
            }
        }
        return null;
    }

    /** 並べたノード 1 つの plan の形（item を作る欄） */
    function planNode(n, p, x, y) {
        var o = { key: n.id, type: p.look.type, shape: p.look.shape, x: x, y: y, w: p.w, h: p.h, text: p.text, color: p.look.color };
        if (p.sections) { o.sections = p.sections; }
        if (p.icon) { o.icon = p.icon; o.label = p.iconLabel !== undefined ? p.iconLabel : n.label; }
        return o;
    }

    /** 段に並べる（ELK layered）: flow・architecture・class・er・tree（向き 1 つ） */
    /** 判断の枝を横の辺から出すのを試すノードの数の上限（それより大きい図は 1 回で並べる — D7: 200 個を 2 秒以内。枝はどれも主の出口から） */
    var DECISION_SIDES_MAX_NODES = 120;

    /**
     * 段に並べて、向きを渡していない構成図は右向きと下向きの両方を並べ、よい方（planCost — 交差・item を横切る線・遠回り・大きさ・縦横の比）を使う
     * （2026-12-16 の見直し: 構成図は入れ子のグループをまたぐ線が多いと、向きで交差・大きさが大きく変わる）。2 つ目の向きは試し（時間が
     * 足りなければ 1 つ目）
     */
    function planLayeredBest(spec, prep, th, layout) {
        var dir = spec.direction;
        if (spec.kind !== 'architecture') { return planLayered(spec, prep, th, layout, dir); }
        // 試す並べ方: 向き（渡していなければ右・下の両方）× 並べ方の設定（ARCH_VARIANTS — 小さい図だけ全部・大きい図は既定の設定だけ）
        var dirs = spec.directionGiven ? [dir] : [dir, dir === 'down' ? 'right' : 'down'];
        var variants = spec.nodes.length <= ARCH_VARIANT_MAX_NODES ? ARCH_VARIANTS : [ARCH_VARIANTS[0]];
        var tries = [];
        dirs.forEach(function (d, di) { variants.forEach(function (v, vi) { tries.push({ dir: d, extra: v, rank: di * variants.length + vi }); }); });
        var best = null, bestScore = null, bestExtra = null;
        var step = function (i) {
            if (i >= tries.length) { return Promise.resolve(best); }
            var t = tries[i];
            return planLayered(spec, prep, th, layout, t.dir, i > 0, t.extra).then(function (pl) {
                if (pl) {
                    var sc = planScore(pl);
                    if (!best || betterPlan(sc, bestScore, t.dir === dir, best.direction === dir)) { best = pl; bestScore = sc; bestExtra = t.extra; }
                }
                return step(i + 1);
            });
        };
        return step(0).then(function (chosen) {
            // 遠回りの線（図をぐるっと回る線 — 入れ子のグループの外と中を行き来する線に出やすい）が少しあれば、その線を並べる向きだけ逆に数えて
            // もう一度（矢じりの向きはそのまま — クラス図の汎化と同じやり方）。問題が減ればそれを使う
            var det = bestScore && bestScore.detour ? Object.keys(bestScore.detour) : [];
            if (!chosen || !det.length || det.length > 4) { return chosen; }
            var flipped = flipEdges(spec, det);
            return planLayered(flipped, prep, th, layout, chosen.direction, true, bestExtra).then(function (pl) {
                if (!pl) { return chosen; }
                return planScore(pl).problems < bestScore.problems ? pl : chosen;
            });
        });
    }

    /** spec の写し: keys の線を、並べるときだけ逆向きに数える（look.reverse を反対に — 描く向き・矢じりは同じ） */
    function flipEdges(spec, keys) {
        var set = Object.create(null);
        keys.forEach(function (k) { set[k] = true; });
        var out = {};
        Object.keys(spec).forEach(function (k) { out[k] = spec[k]; });
        out.edges = spec.edges.map(function (e) {
            if (!set[e.id]) { return e; }
            var lk = {};
            Object.keys(e.look).forEach(function (k) { lk[k] = e.look[k]; });
            lk.reverse = !e.look.reverse;
            var e2 = {};
            Object.keys(e).forEach(function (k) { e2[k] = e[k]; });
            e2.look = lk;
            return e2;
        });
        return out;
    }

    /**
     * 構成図で試す並べ方の設定（ELK layered の根の設定に足す — 2026-12-16 に見直しの見本（入れ子のグループをまたぐ線の多い構成図）で、交差・item を
     * 横切る線が減った組み合わせ）。1 つ目は既定
     */
    var ARCH_VARIANTS = [
        null,
        { 'elk.layered.cycleBreaking.strategy': 'GREEDY' },
        { 'elk.layered.considerModelOrder.strategy': 'NONE', 'elk.layered.crossingMinimization.greedySwitch.type': 'TWO_SIDED', 'elk.layered.thoroughness': '20' }
    ];
    /** 並べ方の設定を全部試すノードの数の上限（それより大きい図は既定の設定だけ — D7: 200 個を 2 秒以内） */
    var ARCH_VARIANT_MAX_NODES = 80;

    /**
     * 並べ方 a が b よりよいか: 問題（重なり・はみ出し・item を横切る線・交差・遠回り）の少ない方。同じなら、既定の向きでない方は、ずっと小さい
     * （長い辺が 7 割未満）か、既定の向きが細長すぎる（3 : 1 より — 絵にすると文字が小さい）ときだけ。同じ向きどうしは長い辺の短い方
     */
    function betterPlan(a, b, aDefaultDir, bDefaultDir) {
        if (a.problems !== b.problems) { return a.problems < b.problems; }
        if (aDefaultDir === bDefaultDir) { return a.long < b.long; }
        // 細長すぎる = 3 : 1 より細長く、長い辺が絵の上限（2048px）を超える（縮めると文字が読めない）
        var thin = function (x) { return x.ratio > 3 && x.long > PREVIEW_LONG; };
        if (!aDefaultDir) { return a.long < b.long * 0.7 || (thin(b) && a.ratio < b.ratio && a.long <= b.long); }
        return !(b.long < a.long * 0.7 || (thin(a) && b.ratio < a.ratio && b.long <= a.long));
    }
    /** AI 用の絵の長い辺の上限（canvas-png の PREVIEW_MAX_SIDE と同じ — それより長い図は縮めて描く） */
    var PREVIEW_LONG = 2048;

    /** plan のよさ: problems（読めなくする問題は重く・線の交差・遠回りの線 — check と同じ判定）・図の長い辺・縦横の比・線の長さの合計 */
    function planScore(plan) {
        var sc = scorePlan(plan);
        var c = sc.counts;
        var errors = (c.overlap || 0) + (c.overflow || 0) + (c['edge-through-item'] || 0);
        var w = plan.frame.w, h = plan.frame.h, long = Math.max(w, h), short = Math.max(1, Math.min(w, h));
        return { problems: errors * 40 + (c['edge-crossing'] || 0) * 12 + (c['edge-detour'] || 0) * 8, long: long, ratio: long / short, length: sc.length, detour: sc.detour };
    }

    function planLayered(spec, prep, th, layout, dir, optional, rootExtra) {
        var graph = layeredGraph(spec, prep, dir, rootExtra || null);
        var first = optional ? tryLayout(layout, graph) : Promise.resolve(layout(graph));
        var withDir = function (plan) { if (plan) { plan.direction = dir; } return plan; };
        if (!hasDecisionBranches(spec, prep) || spec.nodes.length > DECISION_SIDES_MAX_NODES) {
            return first.then(function (res) { return withDir(res ? planFromElk(spec, prep, th, collectElk(res), dir) : null); });
        }
        // 判断の枝: 1 回目はどの枝も主の出口から並べ、子の位置から枝ごとの辺を決めて 2 回目（枝の線が子の側から出る — はい は下・いいえ は横）。
        // 横から出した枝の線がほかの線と交わったら、その枝は主の出口に戻して 3 回目。いちばん問題の少ない並びを使う（交わらない並びを選ぶ — check と同じ判定）。
        // 2 回目・3 回目は試し（optional — 時間が足りなければ呼ぶ側が飛ばす: そのときは前の並び）
        return first.then(function (r1) {
            if (!r1) { return null; }
            var got1 = collectElk(r1);
            var plan1 = planFromElk(spec, prep, th, got1, dir);
            var sides = chooseDecisionSides(spec, prep, got1, dir);
            return tryLayout(layout, layeredGraph(spec, prep, dir, rootExtra || null, sides)).then(function (r2) {
                if (!r2) { return plan1; }
                var plan2 = planFromElk(spec, prep, th, collectElk(r2), dir);
                var s2 = scorePlan(plan2), s1 = null;
                var sideKeys = Object.keys(sides).filter(function (k) { return sides[k] !== (SIDES[dir] || SIDES.down).out[0]; });
                var bad = sideKeys.filter(function (k) { return s2.crossing[k]; });
                if (!s2.total) { return plan2; }
                if (!bad.length) { s1 = scorePlan(plan1); return s1.total < s2.total ? plan1 : plan2; }
                bad.forEach(function (k) { delete sides[k]; });
                return tryLayout(layout, layeredGraph(spec, prep, dir, rootExtra || null, sides)).then(function (r3) {
                    if (!r3) { s1 = scorePlan(plan1); return s1.total < s2.total ? plan1 : plan2; }
                    var plan3 = planFromElk(spec, prep, th, collectElk(r3), dir);
                    var s3 = scorePlan(plan3);
                    s1 = scorePlan(plan1);
                    var best = [[plan3, s3.total], [plan2, s2.total], [plan1, s1.total]].sort(function (a, b) { return a[1] - b[1]; })[0];
                    return best[0];
                });
            });
        }).then(withDir);
    }

    /**
     * 試しに並べる（向き・判断の枝の出口を比べるため — layout(graph, { optional: true })）。呼ぶ側が時間の上限で飛ばした（失敗の optional）ときは
     * null（試しをやめて前の並びを使う）。ほかの失敗はそのまま
     */
    function tryLayout(layout, graph) {
        return Promise.resolve().then(function () { return layout(graph, { optional: true }); })
            .catch(function (e) { if (e && e.optional) { return null; } throw e; });
    }

    /** plan を空のキャンバスに置いて確かめた問題の数と、交わった線（plan の線の key → true） */
    function scorePlan(plan) {
        var scratch = CM.createCanvas({ id: 'score' });
        // アイコンのノードも置いて数える（中身は使わない — 箱・名前だけ。2026-12-17: 前は写したアイコンを渡さず、アイコンのノードとその線を
        // 飛ばして数えていた — アイコンの図ではフレームの名前を横切る線などが数えに入らなかった）
        var iconItems = Object.create(null);
        plan.nodes.forEach(function (n) { if (n.type === 'image') { iconItems[n.key] = { src: 'images/score.svg', label: n.label || '', icon: { library: 'score', path: 'score.svg' } }; } });
        var res = applyPlan(scratch, plan, { x: 0, y: 0, state: { activeLayer: null, activeLayerChosen: false }, iconItems: iconItems });
        var keyOf = Object.create(null);
        res.edges.forEach(function (e) { keyOf[e.id] = e.key; });
        var r = CHK.checkCanvas(scratch, { maxIssues: 100000 });
        var crossing = Object.create(null), detour = Object.create(null);
        r.issues.forEach(function (i) {
            if (i.kind === 'edge-crossing' || i.kind === 'edge-through-item') { (i.edges || []).forEach(function (id) { if (keyOf[id]) { crossing[keyOf[id]] = true; } }); }
            if (i.kind === 'edge-detour') { (i.edges || []).forEach(function (id) { if (keyOf[id]) { detour[keyOf[id]] = true; } }); }
        });
        // 線の長さの合計（画面と同じ線の形 — 正典 edgeGeometries / edgePathPoints）
        var geos = CM.edgeGeometries(scratch), length = 0;
        scratch.edges.forEach(function (e) {
            var pts = geos[e.id] ? CM.edgePathPoints(geos[e.id], 8) : [];
            for (var k = 0; k + 1 < pts.length; k++) { length += Math.abs(pts[k + 1].x - pts[k].x) + Math.abs(pts[k + 1].y - pts[k].y); }
        });
        return { total: r.total, counts: r.counts, crossing: crossing, detour: detour, length: length };
    }

    // ═══════════════════════════════════════════════════════════════════════
    // マインドマップ（根を真ん中に、枝を左右へ — ELK layered を右向き・左向きの 2 回）
    // ═══════════════════════════════════════════════════════════════════════

    /** plan の中身（ノード・線の点）を dx, dy ずらす */
    function shiftPlan(plan, dx, dy) {
        plan.nodes.forEach(function (n) { n.x += dx; n.y += dy; });
        plan.groups.forEach(function (g) { g.x += dx; g.y += dy; });
        plan.edges.forEach(function (e) {
            e.points.forEach(function (q) { q.x += dx; q.y += dy; });
            if (e.toPoint) { e.toPoint = { x: e.toPoint.x + dx, y: e.toPoint.y + dy }; }
        });
    }

    function planMindmap(spec, prep, th, layout) {
        var info = prep.tree;
        var root = info.roots[0];
        var kids = root ? info.children[root].slice() : [];
        if (!root || kids.length < 2) { return planLayered(spec, prep, th, layout, 'right'); }
        // 振り分け: 根からの 1 回の幅優先で、どのノードも最初に届いた枝だけに入れる（2 つの枝から届くノードを 2 つ作らない — 2026-12-16 の
        // 見直し 4）。木の線 = そのノードに最初に届いた線。ほかの線（枝をまたぐ線・根へ戻る線）は並べた後に足す（自動の直角の線）
        var owner = Object.create(null), via = Object.create(null), queue = [];
        owner[root] = -1;
        kids.forEach(function (k, i) { if (owner[k] === undefined) { owner[k] = i; via[k] = root; queue.push(k); } });
        while (queue.length) {
            var id = queue.shift();
            info.children[id].forEach(function (c) {
                if (owner[c] !== undefined) { return; }
                owner[c] = owner[id]; via[c] = id; queue.push(c);
            });
        }
        // 枝の重さ（その枝の葉の数）で、上から順に右へ半分・残りを左へ
        var leaves = kids.map(function () { return 0; });
        Object.keys(owner).forEach(function (n) {
            if (owner[n] < 0) { return; }
            var hasChild = info.children[n].some(function (c) { return via[c] === n; });
            if (!hasChild) { leaves[owner[n]]++; }
        });
        var total = leaves.reduce(function (x, y) { return x + y; }, 0), acc = 0, right = Object.create(null), nRight = 0;
        kids.forEach(function (k, i) { if (acc < total / 2 || !nRight) { right[i] = true; nRight++; acc += leaves[i]; } });
        if (nRight === kids.length) { delete right[kids.length - 1]; }
        var rIds = [root], lIds = [root];
        spec.nodes.forEach(function (n) {
            if (n.id === root) { return; }
            // 根から届かないノード（別の木）は右へ
            if (owner[n.id] === undefined || right[owner[n.id]]) { rIds.push(n.id); } else { lIds.push(n.id); }
        });
        // 片側の中の線だけで並べる（両端が同じ側 — 根はどちらの側にもある）。両側にまたがる線は並べた後に
        var sideSpec = function (ids, mark) {
            var set = Object.create(null);
            ids.forEach(function (x) { set[x] = true; });
            return {
                kind: spec.kind, style: spec.style, direction: spec.direction, name: spec.name, groups: [],
                nodes: spec.nodes.filter(function (n) { return set[n.id]; }),
                edges: spec.edges.filter(function (e) {
                    if (!set[e.from] || !set[e.to]) { return false; }
                    // 根と根の線は片側だけ（右）に
                    return !(e.from === root && e.to === root) || mark === 'R';
                })
            };
        };
        var rs = sideSpec(rIds, 'R'), ls = sideSpec(lIds, 'L');
        var laid = Object.create(null);
        rs.edges.forEach(function (e) { laid[e.id] = true; });
        ls.edges.forEach(function (e) { laid[e.id] = 'L'; });
        return Promise.all([planLayered(rs, prep, th, layout, 'right'), planLayered(ls, prep, th, layout, 'left')]).then(function (two) {
            var R = two[0], L = two[1];
            var rr = R.nodes.filter(function (n) { return n.key === root; })[0], lr = L.nodes.filter(function (n) { return n.key === root; })[0];
            shiftPlan(L, rr.x - lr.x, rr.y - lr.y);
            var plan = { kind: spec.kind, style: spec.style, direction: spec.direction, name: spec.name, frame: null, groups: [], nodes: R.nodes.slice(), edges: R.edges.concat(L.edges) };
            L.nodes.forEach(function (n) { if (n.key !== root) { plan.nodes.push(n); } });
            // 両側にまたがる線（並べていない線）: 図の上か下の外を回る直角の線（ノードを横切らない方 — 横切る数・長さの少ない方。どちらも横切るなら
            // 画面と同じ自動の形）
            var byKey = Object.create(null);
            plan.nodes.forEach(function (n) { byKey[n.key] = n; });
            var minY = Infinity, maxY = -Infinity;
            plan.nodes.forEach(function (n) { minY = Math.min(minY, n.y); maxY = Math.max(maxY, n.y + n.h); });
            var lane = 0;
            spec.edges.forEach(function (e) {
                if (laid[e.id]) { return; }
                var lk = e.look;
                var pe = { key: e.id, from: e.from, to: e.to, label: lk.label, fromEnd: lk.fromEnd, toEnd: lk.toEnd, style: lk.style, width: lk.width, color: lk.color, route: 'elbow', points: [], fromAnchor: null, toAnchor: null };
                var S = byKey[e.from], T = byKey[e.to];
                if (S && T) {
                    lane++;
                    var top = ST.snapDown(minY - SP.node - (lane - 1) * SP.edgeEdge), bottom = ST.snapUp(maxY + SP.node + (lane - 1) * SP.edgeEdge);
                    var sx = S.x + S.w / 2, tx = T.x + T.w / 2;
                    var cand = [
                        { pts: [{ x: sx, y: S.y }, { x: sx, y: top }, { x: tx, y: top }, { x: tx, y: T.y }], fa: { x: 0.5, y: 0 }, ta: { x: 0.5, y: 0 } },
                        { pts: [{ x: sx, y: S.y + S.h }, { x: sx, y: bottom }, { x: tx, y: bottom }, { x: tx, y: T.y + T.h }], fa: { x: 0.5, y: 1 }, ta: { x: 0.5, y: 1 } }
                    ];
                    var hits = function (pts) {
                        var nHit = 0;
                        plan.nodes.forEach(function (n) {
                            if (n.key === e.from || n.key === e.to) { return; }
                            for (var k = 0; k + 1 < pts.length; k++) { if (segHitsBox(pts[k], pts[k + 1], n)) { nHit++; return; } }
                        });
                        return nHit;
                    };
                    var len = function (pts) { var l = 0; for (var k = 0; k + 1 < pts.length; k++) { l += Math.abs(pts[k + 1].x - pts[k].x) + Math.abs(pts[k + 1].y - pts[k].y); } return l; };
                    cand.forEach(function (c) { c.hits = hits(c.pts); c.len = len(c.pts); });
                    cand.sort(function (a, b) { return a.hits - b.hits || a.len - b.len; });
                    if (!cand[0].hits) {
                        pe.points = cand[0].pts.slice(1, -1);
                        pe.fromAnchor = cand[0].fa; pe.toAnchor = cand[0].ta;
                    }
                }
                plan.edges.push(pe);
            });
            // 線の並びを元の並びに
            var order = Object.create(null);
            spec.edges.forEach(function (e, i) { order[e.id] = i; });
            plan.edges.sort(function (a, b) { return order[a.key] - order[b.key]; });
            return normalizeOrigin(plan, outerTop(spec));
        });
    }

    /** 直角の線分 p-q が箱 b（内側へ 2px 縮めた）の中を通るか */
    function segHitsBox(p, q, b) {
        var x1 = Math.min(p.x, q.x), x2 = Math.max(p.x, q.x), y1 = Math.min(p.y, q.y), y2 = Math.max(p.y, q.y);
        return x2 > b.x + 2 && x1 < b.x + b.w - 2 && y2 > b.y + 2 && y1 < b.y + b.h - 2;
    }

    /** plan の中身の外接矩形を、図の外枠の余白の所（左 SP.diagram・上 top — 省けば SP.diagram: outerTop）へ寄せ、外枠の大きさを決める */
    function normalizeOrigin(plan, top) {
        var b = planBounds(plan);
        if (!b) { plan.frame = { x: 0, y: 0, w: 320, h: 200, text: plan.name }; return plan; }
        shiftPlan(plan, SP.diagram - ST.snapDown(b.minX), (top > 0 ? top : SP.diagram) - ST.snapDown(b.minY));
        var b2 = planBounds(plan);
        plan.frame = { x: 0, y: 0, w: ST.snapUp(b2.maxX + SP.diagram), h: ST.snapUp(b2.maxY + SP.diagram), text: plan.name };
        return plan;
    }

    /** plan のノード・グループ・線の点の外接矩形（無ければ null） */
    function planBounds(plan) {
        var b = null;
        var add = function (x1, y1, x2, y2) {
            if (!b) { b = { minX: x1, minY: y1, maxX: x2, maxY: y2 }; return; }
            b.minX = Math.min(b.minX, x1); b.minY = Math.min(b.minY, y1); b.maxX = Math.max(b.maxX, x2); b.maxY = Math.max(b.maxY, y2);
        };
        plan.groups.forEach(function (g) { add(g.x, g.y - (g.text ? SP.labelBand : 0), g.x + g.w, g.y + g.h); });
        plan.nodes.forEach(function (n) {
            add(n.x, n.y, n.x + n.w, n.y + n.h);
            if (n.type === 'image' && n.label) {
                var m = TM.measureText(n.label, { px: TM.FONT.iconLabel.px, lineHeight: TM.FONT.iconLabel.lineHeight, wrap: false });
                add(n.x + n.w / 2 - m.width / 2, n.y, n.x + n.w / 2 + m.width / 2, n.y + n.h + TM.ICON_LABEL_GAP + m.height + 4);
            } else if (n.type === 'shape' && n.text && TM.textOutside(n.shape)) {
                TM.itemTextBlocks({ type: 'shape', shape: n.shape, x: n.x, y: n.y, w: n.w, h: n.h, text: n.text }).forEach(function (t) {
                    if (t.part === 'label' && t.box.w > 0) { add(t.box.x, t.box.y, t.box.x + t.box.w, t.box.y + (t.box.h || 0)); }
                });
            }
        });
        plan.edges.forEach(function (e) {
            e.points.forEach(function (q) { add(q.x, q.y, q.x, q.y); });
            if (e.toPoint) { add(e.toPoint.x - 8, e.toPoint.y - 8, e.toPoint.x + 8, e.toPoint.y + 8); }
        });
        return b;
    }

    // ═══════════════════════════════════════════════════════════════════════
    // シーケンス図（生存線を左から右へ・メッセージを上から下へ — 今の UML の生存線・実行中の箱・付く位置の線）
    // ═══════════════════════════════════════════════════════════════════════

    /** メッセージの行の高さ・最初のメッセージの名前の箱からの離れ・最後のメッセージの下の点線の長さ・自分へのメッセージの輪の幅（world px — 格子の倍数） */
    var SEQ_ROW = 48;
    var SEQ_TOP = 40;
    var SEQ_BOTTOM = 40;
    var SEQ_SELF_W = 40;
    var SEQ_ACT_W = 16;
    /** 自分へのメッセージの実行中の箱の幅（外の箱より広く — 入れ子が見える） */
    var SEQ_SELF_ACT_W = 24;

    function planSequence(spec, prep, th) {
        var parts = spec.nodes, n = parts.length;
        var plan = { kind: spec.kind, style: spec.style, direction: spec.direction, name: spec.name, frame: null, groups: [], nodes: [], edges: [] };
        if (!n) { plan.frame = { x: 0, y: 0, w: 320, h: 200, text: spec.name }; return plan; }
        var idx = Object.create(null);
        parts.forEach(function (p, i) { idx[p.id] = i; });
        var W = parts.map(function (p) { return prep.nodes[p.id].w; });
        var gap = [];
        for (var i = 0; i + 1 < n; i++) { gap.push(W[i] / 2 + W[i + 1] / 2 + 48); }
        var rightPad = W[n - 1] / 2 + SP.diagram;
        var lblW = function (e) { var t = TM.oneLine(e.look.label); return t ? TM.textWidth(t, TM.FONT.edgeLabel.px, false) + 24 : 0; };
        // 自分へのメッセージの輪の幅: ラベル（輪の縦の区間の真ん中 — 線の長さの真ん中）が実行中の箱に掛からない幅
        var selfW = function (e) { return ST.snapUp(Math.max(SEQ_SELF_W, lblW(e) / 2 + SEQ_ACT_W)); };
        // ラベルが入るように間を広げる（メッセージがまたぐ間の合計が足りなければ、またぐ間に等しく足す）
        spec.edges.forEach(function (e) {
            var a = idx[e.from], b = idx[e.to];
            if (a === b) {
                var need = selfW(e) + lblW(e) / 2 + 16;
                if (a + 1 < n) { gap[a] = Math.max(gap[a], need + W[a + 1] / 2); } else { rightPad = Math.max(rightPad, need + SP.diagram); }
                return;
            }
            var lo = Math.min(a, b), hi = Math.max(a, b), sum = 0;
            for (var k = lo; k < hi; k++) { sum += gap[k]; }
            var want = lblW(e) + 16;
            if (sum < want) { var add = (want - sum) / (hi - lo); for (var k2 = lo; k2 < hi; k2++) { gap[k2] += add; } }
        });
        gap = gap.map(function (g) { return ST.snapUp(g); });
        var cx = [SP.diagram + W[0] / 2];
        for (var j = 1; j < n; j++) { cx.push(cx[j - 1] + gap[j - 1]); }
        // 行（自分へのメッセージは 2 行）
        var rows = [], y = SP.diagram + CM.LIFELINE_HEAD + SEQ_TOP;
        spec.edges.forEach(function (e) { rows.push(y); y += idx[e.from] === idx[e.to] ? 2 * SEQ_ROW : SEQ_ROW; });
        var top = SP.diagram;
        var lastRow = rows.length ? y - SEQ_ROW : top + CM.LIFELINE_HEAD;
        // 生存線の長さの上限（正典 LIFELINE_MAX_LENGTH — 20000px）を超えると、後ろのメッセージが生存線の下の端に重なる: 上限の手前で断る
        var need = lastRow + SEQ_BOTTOM - top;
        if (need > CM.LIFELINE_HEAD + CM.LIFELINE_MAX_LENGTH) {
            var fit = Math.floor((CM.LIFELINE_MAX_LENGTH - SEQ_TOP - SEQ_BOTTOM) / SEQ_ROW);
            throw invalid('メッセージが多すぎて、生存線の長さの上限（' + CM.LIFELINE_MAX_LENGTH + 'px）に入りません（' + spec.edges.length + ' 本 — 1 つの図は約 ' + fit + ' 本まで。自分へのメッセージは 2 本分）。場面ごとの図に分けてください');
        }
        var h = stepUp(CM.clampLifelineHeight(need));
        parts.forEach(function (p, k) {
            var pr = prep.nodes[p.id];
            plan.nodes.push({ key: p.id, type: 'shape', shape: 'uml-lifeline', x: cx[k] - W[k] / 2, y: top, w: W[k], h: h, text: p.label, color: pr.look.color });
        });
        // 実行中の箱: 呼び出し（call）の行の少し上から、それに合う戻り（return — 呼ばれた側から呼んだ側へ・まだ合わせていないもの）の行の少し下まで。
        // 自分へのメッセージは、その行の下に小さな箱（輪の行き先）
        var acts = [];
        var used = Object.create(null);
        spec.edges.forEach(function (e, k) {
            var a = idx[e.from], b = idx[e.to];
            if (a === b) {
                acts.push({ key: '__self' + k, on: e.from, y: rows[k] + 16, h: 32, start: k, self: true });
                return;
            }
            if (e.type !== 'call') { return; }
            for (var r = k + 1; r < spec.edges.length; r++) {
                var q = spec.edges[r];
                if (!used[r] && q.type === 'return' && q.from === e.to && q.to === e.from) {
                    used[r] = true;
                    acts.push({ key: '__act' + k, on: e.to, y: rows[k] - 8, h: Math.max(16, rows[r] - rows[k] + 16), start: k, self: false });
                    return;
                }
            }
        });
        acts.forEach(function (a) {
            var li = idx[a.on], color = prep.nodes[a.on].look.color;
            // 自分へのメッセージの箱は外の実行中の箱より広く（入れ子が見える — 真ん中は生存線の点線のまま: 正典の付く決まり ACTIVATION_ATTACH_TOL。
            // 横にずらすと生存線から外れ、置くときに吸い付き直す・生存線と一緒に動かない）
            var aw = a.self ? SEQ_SELF_ACT_W : SEQ_ACT_W;
            plan.nodes.push({ key: a.key, type: 'shape', shape: 'uml-activation', x: cx[li] - aw / 2, y: a.y, w: aw, h: a.h, text: '', color: color, extra: true });
        });
        // メッセージの端: その行にその生存線の実行中の箱があれば箱の辺（相手の側 — 箱の中へ線が入らない）、無ければ生存線の点線
        var lifeY = top;
        var endOn = function (part, yy, towardRight, notKey) {
            var best = null;
            acts.forEach(function (a) {
                if (a.on !== part || a.key === notKey || a.self) { return; }
                if (yy < a.y - 1e-6 || yy > a.y + a.h + 1e-6) { return; }
                if (!best || a.start > best.start) { best = a; }
            });
            if (best) { return { key: best.key, anchor: { x: towardRight ? 1 : 0, y: (yy - best.y) / best.h } }; }
            return { key: part, anchor: { x: 0.5, y: (yy - lifeY) / h } };
        };
        spec.edges.forEach(function (e, k) {
            var a = idx[e.from], b = idx[e.to], yy = rows[k];
            var pe = { key: e.id, from: e.from, to: e.to, label: e.look.label, fromEnd: e.look.fromEnd, toEnd: e.look.toEnd, style: e.look.style, width: e.look.width, color: e.look.color, route: 'elbow', points: [], fromAnchor: null, toAnchor: null };
            if (a === b) {
                // 自分へのメッセージ: 右へ出て下りて戻る輪（終点はその下の小さな実行中の箱の右の辺 — 同じ item の両端は引けない）
                var sw = selfW(e);
                var f = endOn(e.from, yy, true, '__self' + k);
                pe.from = f.key; pe.fromAnchor = f.anchor;
                pe.to = '__self' + k; pe.toAnchor = { x: 1, y: 0.5 };
                pe.points = [{ x: cx[a] + sw, y: yy }, { x: cx[a] + sw, y: yy + 32 }];
            } else {
                var fe = endOn(e.from, yy, b > a), te = endOn(e.to, yy, a > b);
                pe.from = fe.key; pe.fromAnchor = fe.anchor;
                pe.to = te.key; pe.toAnchor = te.anchor;
            }
            plan.edges.push(pe);
        });
        plan.frame = { x: 0, y: 0, w: ST.snapUp(cx[n - 1] + rightPad), h: ST.snapUp(top + h + SP.diagram), text: spec.name };
        return plan;
    }

    // ═══════════════════════════════════════════════════════════════════════
    // 時間の流れ（軸の上の点・点からカードへの線・日付は線のラベル。カードは軸の両側へ交互に）
    // ═══════════════════════════════════════════════════════════════════════

    var TL_DOT = 16;
    var TL_STEM = 48;

    function planTimeline(spec, prep, th) {
        var evs = spec.nodes, n = evs.length;
        var plan = { kind: spec.kind, style: spec.style, direction: spec.direction, name: spec.name, frame: null, groups: [], nodes: [], edges: [] };
        if (!n) { plan.frame = { x: 0, y: 0, w: 320, h: 200, text: spec.name }; return plan; }
        var cw = 0, ch = 0;
        evs.forEach(function (e) { var p = prep.nodes[e.id]; cw = Math.max(cw, p.w); ch = Math.max(ch, p.h); });
        var down = spec.direction === 'down';
        var dotColor = ST.roleColor(th, 'primary');
        var step = down ? ST.snapUp(Math.max(ch / 2 + 24, 64)) : ST.snapUp(Math.max(cw / 2 + 24, 96));
        // 点からカードへの線: 縦の軸（down）では横の線の上に日付のラベル — ラベルが入る長さ（右向きは縦の線の上 — 決まった長さ）
        var dateW = 0;
        evs.forEach(function (e) { if (e.date) { dateW = Math.max(dateW, TM.textWidth(TM.oneLine(e.date), TM.FONT.edgeLabel.px, false)); } });
        var stem = down ? ST.snapUp(Math.max(TL_STEM, dateW + 32)) : TL_STEM;
        var axis = down ? SP.diagram + cw + stem + TL_DOT / 2 : SP.diagram + ch + stem + TL_DOT / 2;
        evs.forEach(function (ev, i) {
            var p = prep.nodes[ev.id], side = i % 2 === 0 ? -1 : 1;
            var c = SP.diagram + (down ? ch / 2 : cw / 2) + i * step;   // 点の真ん中（軸に沿った位置）
            var dot = { key: '__dot' + i, type: 'shape', shape: 'uml-start', w: TL_DOT, h: TL_DOT, text: '', color: p.look.role === 'attention' ? p.look.color : dotColor, extra: true };
            // カードの幅はそろえ、高さはそれぞれの文字に合わせる（長い文字のカードが 1 つあっても、ほかのカードを大きな空の箱にしない）
            var card = { key: ev.id, type: 'shape', shape: p.look.shape, w: cw, h: p.h, text: ev.label, color: p.look.color };
            if (down) {
                dot.x = axis - TL_DOT / 2; dot.y = c - TL_DOT / 2;
                card.y = c - p.h / 2;
                card.x = side < 0 ? axis - TL_DOT / 2 - stem - cw : axis + TL_DOT / 2 + stem;
            } else {
                dot.x = c - TL_DOT / 2; dot.y = axis - TL_DOT / 2;
                card.x = c - cw / 2;
                card.y = side < 0 ? axis - TL_DOT / 2 - stem - p.h : axis + TL_DOT / 2 + stem;
            }
            plan.nodes.push(dot, card);
            var a1 = down ? { x: side < 0 ? 0 : 1, y: 0.5 } : { x: 0.5, y: side < 0 ? 0 : 1 };
            var a2 = down ? { x: side < 0 ? 1 : 0, y: 0.5 } : { x: 0.5, y: side < 0 ? 1 : 0 };
            plan.edges.push({ key: '__stem' + i, from: dot.key, to: ev.id, label: ev.date || '', fromEnd: 'none', toEnd: 'none', style: 'solid', width: 'thin', color: th.edge.color, route: 'straight', points: [], fromAnchor: a1, toAnchor: a2, extra: true });
            var f = down ? { x: 0.5, y: 1 } : { x: 1, y: 0.5 }, t = down ? { x: 0.5, y: 0 } : { x: 0, y: 0.5 };
            if (i > 0) {
                plan.edges.push({ key: '__axis' + i, from: '__dot' + (i - 1), to: dot.key, label: '', fromEnd: 'none', toEnd: 'none', style: 'solid', width: 'thick', color: th.edge.color, route: 'straight', points: [], fromAnchor: f, toAnchor: t, extra: true });
            }
            if (i === n - 1) {
                // 軸の先の矢じり（最後の点の先の点まで — 時間の向き）
                var tip = down ? { x: dot.x + TL_DOT / 2, y: dot.y + TL_DOT + 40 } : { x: dot.x + TL_DOT + 40, y: dot.y + TL_DOT / 2 };
                plan.edges.push({ key: '__axisEnd', from: dot.key, toPoint: tip, label: '', fromEnd: 'none', toEnd: 'arrow', style: 'solid', width: 'thick', color: th.edge.color, route: 'straight', points: [], fromAnchor: f, toAnchor: null, extra: true });
            }
        });
        return normalizeOrigin(plan);
    }

    // ═══════════════════════════════════════════════════════════════════════
    // カードの並び（同じ大きさのカードを格子に。グループは列のフレーム — 中のカードは縦に）
    // ═══════════════════════════════════════════════════════════════════════

    var CARD_GAP = 24;

    function planCards(spec, prep, th) {
        var plan = { kind: spec.kind, style: spec.style, direction: spec.direction, name: spec.name, frame: null, groups: [], nodes: [], edges: [] };
        var cw = 0, ch = 0;
        spec.nodes.forEach(function (c) { var p = prep.nodes[c.id]; cw = Math.max(cw, p.w); ch = Math.max(ch, p.h); });
        cw = Math.max(cw, 160);
        // カードの幅はそろえ、高さは格子の行ごと（列の中はそれぞれ）の文字に合わせる
        var hOf = function (c) { return Math.max(64, prep.nodes[c.id].h); };
        var card = function (c, x, y, h) {
            var p = prep.nodes[c.id];
            var o = planNode(c, p, x, y);
            o.w = cw; o.h = h;
            return o;
        };
        var x0 = SP.diagram, y0 = SP.diagram;
        var loose = spec.nodes.filter(function (c) { return !c.group; });
        var cursorX = x0, bottom = y0;
        if (loose.length) {
            var cols = spec.direction === 'down' ? 1 : Math.min(loose.length, Math.max(1, Math.round(Math.sqrt(loose.length * 1.6))));
            var rowY = y0;
            for (var r0 = 0; r0 < loose.length; r0 += cols) {
                var row = loose.slice(r0, r0 + cols);
                var rh = 0;
                row.forEach(function (c) { rh = Math.max(rh, hOf(c)); });
                row.forEach(function (c, col) { plan.nodes.push(card(c, x0 + col * (cw + CARD_GAP), rowY, rh)); });
                rowY += rh + CARD_GAP;
            }
            cursorX = x0 + cols * (cw + CARD_GAP) - CARD_GAP + SP.layer;
            bottom = rowY - CARD_GAP;
        }
        // グループ（列）: 中のカードを縦に、子のグループはその下に（入れ子のフレーム）
        var kids = function (gid) { return spec.groups.filter(function (g) { return g.parent === gid; }); };
        var cardsIn = function (gid) { return spec.nodes.filter(function (c) { return c.group === gid; }); };
        var place = function (g, x, y) {
            var band = g.label ? SP.labelBand : 0;
            var top = groupTop(g);
            var innerX = x + SP.group, cy = y + band + top;
            var w = cw;
            cardsIn(g.id).forEach(function (c) { var h = hOf(c); plan.nodes.push(card(c, innerX, cy, h)); cy += h + 16; });
            var any = cardsIn(g.id).length > 0;
            if (any) { cy -= 16; }
            kids(g.id).forEach(function (k) {
                if (any) { cy += CARD_GAP; }
                var r = place(k, innerX, cy);
                w = Math.max(w, r.w);
                cy = r.y2;
                any = true;
            });
            var gw = Math.max(w, frameLabelWidth(g.label)) + 2 * SP.group, gh = cy - y + SP.group;
            if (!any) { gh = band + top + SP.group + 32; }
            var box = { x: x, y: y + band, w: stepUp(gw), h: ST.snapUp(gh - band) };
            plan.groups.push({ key: g.id, x: box.x, y: box.y, w: box.w, h: box.h, text: g.label, color: ST.groupColor(th, g), depth: g.depth, cornerIcon: !!g.cornerIcon });
            return { w: box.w, y2: box.y + box.h };
        };
        var tops = spec.groups.filter(function (g) { return !g.parent; });
        var colBottom = 0;
        tops.forEach(function (g) {
            var r = place(g, cursorX, y0);
            cursorX += r.w + SP.layer;
            bottom = Math.max(bottom, r.y2);
            colBottom = Math.max(colBottom, r.y2);
        });
        // 列（いちばん外のグループ）の高さをそろえる（ボードの形）
        plan.groups.forEach(function (pg) { if (pg.depth === 0 && pg.y + pg.h < colBottom) { pg.h = colBottom - pg.y; } });
        // 線（あれば）: 自動の直角の線（カードの並びは線のためでない — 確かめは check）
        spec.edges.forEach(function (e) {
            plan.edges.push({ key: e.id, from: e.from, to: e.to, label: e.look.label, fromEnd: e.look.fromEnd, toEnd: e.look.toEnd, style: e.look.style, width: e.look.width, color: e.look.color, route: 'elbow', points: [], fromAnchor: null, toAnchor: null });
        });
        if (!spec.nodes.length && !spec.groups.length) { plan.frame = { x: 0, y: 0, w: 320, h: 200, text: spec.name }; return plan; }
        return normalizeOrigin(plan, outerTop(spec));
    }

    // ═══════════════════════════════════════════════════════════════════════
    // 並べる（入口）
    // ═══════════════════════════════════════════════════════════════════════

    /** 外枠・グループのフレームが名前より狭ければ広げる（フレームの名前は枠の上に 1 行 — 枠より長いとはみ出す: check の overflow） */
    function fitFrameLabels(plan) {
        plan.frame.w = Math.max(plan.frame.w, ST.snapUp(frameLabelWidth(plan.frame.text)));
        return plan;
    }

    /** フレームの名前の帯の幅（枠の上の 1 行 — 改行・空白の並びは空白 1 つ: 正典 TM.oneLine。画面・check・AI 用の絵と同じ）+ 少しの余裕 */
    function frameLabelWidth(text) {
        var t = TM.oneLine(text);
        return t ? TM.textWidth(t, TM.FONT.frameLabel.px, true) + 2 * TM.FRAME_LABEL_PAD_X + 8 : 0;
    }

    /**
     * 角のアイコンを付けるグループ（アイコンフレーム — ユーザー依頼 2026-12-16）に印を付ける: cornerIcon（並べるときに内側の上の余白を広げる —
     * groupTop）・iconColor（アイコンのいちばん多い色 #rrggbb — groupColor が color・role の次に使う）。groupIcons = { [グループの id]: { color } }
     * （呼ぶ側がアイコン集から 1 つに決めて読んだアイコン — color は取れなければ null）
     */
    function markGroupIcons(spec, groupIcons) {
        spec.groups.forEach(function (g) {
            var gi = groupIcons && hasOwn(groupIcons, g.id) ? groupIcons[g.id] : null;
            g.cornerIcon = !!gi;
            g.iconColor = gi && typeof gi.color === 'string' && /^#[0-9a-f]{6}$/i.test(gi.color) ? gi.color : null;
        });
    }

    /**
     * 図を並べる: spec（normalizeDiagram の前の引数でよい）→ Promise<plan>。plan の座標は図の外枠の左上が 0, 0（world px — 格子に乗る）。
     * opts: layout（ELK の layout(graph) と同じ形の関数 — 段に並べる種類に要る）・icons（{ [ノードの id]: { w, h } } — アイコンの画像の大きさ）・
     * groupIcons（{ [グループの id]: { color } } — 角のアイコンを付けるグループ: markGroupIcons。plan のそのグループは cornerIcon: true）
     */
    function planDiagram(input, opts) {
        var o = opts || {};
        var spec;
        try { spec = input && input.__normalized ? input : normalizeDiagram(input); } catch (e) { return Promise.reject(e); }
        var p;
        try {
            var th = ST.theme(spec.style);
            markGroupIcons(spec, o.groupIcons);
            var prep = prepareNodes(spec, th, o);
            spec.edges.forEach(function (e) { e.look = edgeLook(spec.kind, e, th); });
            var needsElk = ['flow', 'architecture', 'class', 'er', 'tree', 'mindmap'].indexOf(spec.kind) >= 0 && spec.nodes.length > 0;
            if (needsElk && typeof o.layout !== 'function') { return Promise.reject(DiagramError('FAILED', 'この図の種類を並べる部品（ELK）がありません')); }
            if (spec.kind === 'sequence') { p = Promise.resolve(planSequence(spec, prep, th)); }
            else if (spec.kind === 'timeline') { p = Promise.resolve(planTimeline(spec, prep, th)); }
            else if (spec.kind === 'cards') { p = Promise.resolve(planCards(spec, prep, th)); }
            else if (!spec.nodes.length) {
                p = Promise.resolve({ kind: spec.kind, style: spec.style, direction: spec.direction, name: spec.name, frame: { x: 0, y: 0, w: 320, h: 200, text: spec.name }, groups: [], nodes: [], edges: [] });
            } else if ((spec.kind === 'mindmap' || spec.kind === 'tree') && spec.direction === 'both') { p = planMindmap(spec, prep, th, o.layout); }
            else { p = planLayeredBest(spec, prep, th, o.layout); }
        } catch (e) { return Promise.reject(e); }
        return p.then(function (plan) { return fitFrameLabels(plan); });
    }

    // ═══════════════════════════════════════════════════════════════════════
    // キャンバスに置く（applyPlan — 1 歩。正典 canvas-model の関数だけ）
    // ═══════════════════════════════════════════════════════════════════════

    /** フレームの見た目（型の corner・lineStyle と色）を setFrameStyle の形に */
    function frameStyleOf(look, color) {
        var st = {};
        if (look && look.corner) { st.corner = look.corner; }
        if (look && look.lineStyle) { st.lineStyle = look.lineStyle; }
        if (color) { st.color = color; }
        return st;
    }

    /**
     * アイコンフレームの見た目（ユーザー依頼 2026-12-16 — 画面の「フレームにする」と同じ形: 正典 iconToFrame — 直角・実線・色・角のアイコン
     * { src, library, path }。型が角丸・破線でも）を setFrameStyle の形に。ic = { src, icon: { library, path } }（呼ぶ側が集から写したアイコン）
     */
    function iconFrameStyleOf(color, ic) {
        var icon = { src: ic.src };
        if (ic.icon) { icon.library = ic.icon.library; icon.path = ic.icon.path; }
        var st = { corner: 'square', lineStyle: 'solid', icon: icon };
        if (color) { st.color = color; }
        return st;
    }

    /**
     * plan をキャンバス doc に置く（正典 applyChange の 1 歩 — 増えた item・線は今のレイヤーへ: state = { activeLayer, activeLayerChosen }）。
     * opts: x・y（図の外枠の左上 — world）・state・iconItems（{ [ノードの key]: { src, label, icon } } — 集から写したアイコン）・groupIcons
     * （{ [グループの key]: { src, icon } } — 角のアイコン: plan の cornerIcon のグループをアイコンフレームに — iconFrameStyleOf。無ければ型のフレーム）。
     * 返り値: { frame（外枠の id）, nodes: { key → item の id }, groups: { key → フレームの id }, edges: [{ key, id }], adopted（applyChange の adopted）, skipped }
     */
    function applyPlan(doc, plan, opts) {
        var o = opts || {};
        var ox = snap(o.x || 0), oy = snap(o.y || 0);
        var th = ST.theme(plan.style);
        var out = { frame: null, nodes: {}, groups: {}, edges: [], extras: [], skipped: [] };
        var r = CM.applyChange(doc, function () {
            var f = CM.placeItem(doc, 'frame', { x: ox + plan.frame.x, y: oy + plan.frame.y, w: plan.frame.w, h: plan.frame.h, text: plan.frame.text || '' });
            CM.setFrameStyle(doc, [f.id], frameStyleOf(th.frame, th.frame.color));
            out.frame = f.id;
            plan.groups.slice().sort(function (a, b) { return a.depth - b.depth; }).forEach(function (g) {
                var gi = CM.placeItem(doc, 'frame', { x: ox + g.x, y: oy + g.y, w: g.w, h: g.h, text: g.text || '' });
                var gic = g.cornerIcon && o.groupIcons && hasOwn(o.groupIcons, g.key) ? o.groupIcons[g.key] : null;
                CM.setFrameStyle(doc, [gi.id], gic ? iconFrameStyleOf(g.color, gic) : frameStyleOf(th.group, g.color));
                out.groups[g.key] = gi.id;
            });
            plan.nodes.forEach(function (n) {
                var props = { x: ox + n.x, y: oy + n.y, w: n.w, h: n.h };
                var it;
                if (n.type === 'image') {
                    var ic = o.iconItems && o.iconItems[n.key];
                    if (!ic) { out.skipped.push({ key: n.key, reason: 'icon-missing' }); return; }
                    props.src = ic.src;
                    // 名前はノードの label（無ければ呼ぶ側が集のアイコンの名前を入れてから並べる — 並べた大きさと同じ名前）
                    props.label = n.label || '';
                    if (ic.icon) { props.icon = { library: ic.icon.library, path: ic.icon.path }; }
                    it = CM.placeItem(doc, 'image', props);
                } else if (n.type === 'sticky') {
                    props.text = n.text || '';
                    if (n.color) { props.color = n.color; }
                    it = CM.placeItem(doc, 'sticky', props);
                } else {
                    props.text = n.text || '';
                    props.shape = n.shape || 'rect';
                    if (n.color) { props.color = n.color; }
                    if (n.sections) { props.sections = n.sections.slice(); }
                    it = CM.placeItem(doc, 'shape', props);
                }
                if (n.extra) { out.extras.push(it.id); }
                out.nodes[n.key] = it.id;
            });
            var idOf = function (k) { return out.nodes[k] || out.groups[k] || null; };
            var manual = [];
            plan.edges.forEach(function (e) {
                var from = idOf(e.from), to = e.toPoint ? null : idOf(e.to);
                if (!from || (!to && !e.toPoint)) { out.skipped.push({ key: e.key, reason: 'end-missing' }); return; }
                var props = { route: e.route || 'elbow' };
                if (e.toPoint) { props.toPoint = { x: ox + e.toPoint.x, y: oy + e.toPoint.y }; }
                if (e.label) { props.label = e.label; }
                if (e.color) { props.color = e.color; }
                if (e.fromEnd) { props.fromEnd = e.fromEnd; }
                if (e.toEnd) { props.toEnd = e.toEnd; }
                if (e.style) { props.style = e.style; }
                if (e.width) { props.width = e.width; }
                if (e.fromAnchor) { props.fromAnchor = e.fromAnchor; }
                if (e.toAnchor) { props.toAnchor = e.toAnchor; }
                var made = CM.addEdge(doc, from, to, props);
                if (!made) { out.skipped.push({ key: e.key, reason: 'edge-refused' }); return; }
                if (e.points && e.points.length) {
                    CM.setEdgePoints(doc, made.id, e.points.map(function (q) { return { x: ox + q.x, y: oy + q.y }; }));
                    manual.push(made.id);
                }
                if (e.extra) { out.extras.push(made.id); }
                out.edges.push({ key: e.key, id: made.id });
            });
            if (manual.length) { CM.setEdgesManual(doc, manual, true); }
        }, o.state);
        out.adopted = r.adopted;
        return out;
    }

    /**
     * 空いた所（今の item に重ならない所）: 今の中身（どのレイヤーの item も — 隠したものの上にも置かない）の外接矩形（フレームの名前の帯も）の右へ
     * SP.gap 空けて、上をそろえる。何も無ければ 0, 0。返すのは図の外枠の左上（名前の帯の分は上に空ける）
     */
    function freeSpot(doc) {
        var items = (doc && doc.items) || [];
        var b = null;
        var add = function (x1, y1, x2, y2) {
            if (![x1, y1, x2, y2].every(isFinite)) { return; }
            if (!b) { b = { minX: x1, minY: y1, maxX: x2, maxY: y2 }; return; }
            b.minX = Math.min(b.minX, x1); b.minY = Math.min(b.minY, y1); b.maxX = Math.max(b.maxX, x2); b.maxY = Math.max(b.maxY, y2);
        };
        items.forEach(function (it) {
            if (!it) { return; }
            var x = Number(it.x), y = Number(it.y), w = Number(it.w), h = Number(it.h);
            add(x, y, x + w, y + h);
            TM.itemTextBlocks(it).forEach(function (t) { if (t.text && t.box.w > 0) { add(t.box.x, t.box.y, t.box.x + t.box.w, t.box.y + (t.box.h || 0)); } });
        });
        var geos = CM.edgeGeometries(doc);
        ((doc && doc.edges) || []).forEach(function (e) {
            var g = e && geos[e.id];
            var eb = g ? CM.edgeBounds(g) : null;
            if (eb) { add(eb.minX, eb.minY, eb.maxX, eb.maxY); }
        });
        if (!b) { return { x: 0, y: 0 }; }
        return { x: ST.snapUp(b.maxX + SP.gap), y: ST.snapUp(b.minY + SP.labelBand) };
    }

    // ═══════════════════════════════════════════════════════════════════════
    // 並べ直す・揃える（tidy — 今ある図・指定した item。手で動かした位置は上書き）
    // ═══════════════════════════════════════════════════════════════════════

    /** tidy で並べ直す種類（sequence・timeline は作り直す — diagram） */
    var TIDY_KINDS = ['auto', 'flow', 'architecture', 'tree', 'mindmap', 'class', 'er', 'cards'];

    function itemBox(it) { return { x: Number(it.x) || 0, y: Number(it.y) || 0, w: Math.max(0, Number(it.w) || 0), h: Math.max(0, Number(it.h) || 0) }; }
    function attached(e, which) {
        if (CM.isPointEnd(e, which)) { return ''; }
        var v = e[which];
        return v === undefined || v === null ? '' : String(v);
    }

    /**
     * 並べ直す範囲: frame（フレームの id — その中に収まった item 全部。フレームは外枠として大きさを合わせる）か ids（item の id — フレームは中身ごと）。
     * 非表示・ロックのレイヤーのものも入れる（AI は変えてよい — 2026-12-15 ユーザー確認。レイヤーの表示・ロックは変えない）。
     * { outer（外枠のフレーム | null）, members: [item], groupOf: { id → 中に入れているフレームの id | null } }
     */
    function tidyMembers(doc, opts) {
        var items = (doc.items || []).filter(function (it) { return it && typeof it === 'object'; });
        var byId = Object.create(null);
        items.forEach(function (it) { byId[String(it.id)] = it; });
        var set = Object.create(null), outer = null;
        // フレームの中身は正典 canvas-model の itemsInRect（画面がフレームと一緒に動かす中身・check と同じ決め方 — 写さない）
        var contents = Object.create(null);
        var contentsOf = function (f) {
            var k = String(f.id);
            if (!contents[k]) {
                contents[k] = Object.create(null);
                CM.itemsInRect(doc, itemBox(f), true).forEach(function (id) { if (String(id) !== k) { contents[k][String(id)] = true; } });
            }
            return contents[k];
        };
        var addContents = function (f) { Object.keys(contentsOf(f)).forEach(function (id) { set[id] = true; }); };
        if (opts.frame !== undefined && opts.frame !== null) {
            outer = byId[String(opts.frame)];
            if (!outer) { throw DiagramError('NOT_FOUND', 'frame「' + opts.frame + '」がこのキャンバスにありません（fractal_get の canvas.items の id）'); }
            if (outer.type !== 'frame') { throw invalid('frame は フレームの id です（「' + outer.id + '」は ' + outer.type + '）。item を並べ直すなら ids'); }
            addContents(outer);
        }
        (Array.isArray(opts.ids) ? opts.ids : []).forEach(function (id) {
            var it = byId[String(id)];
            if (!it) { throw DiagramError('NOT_FOUND', 'ids の「' + id + '」がこのキャンバスにありません'); }
            set[String(it.id)] = true;
            if (it.type === 'frame') { addContents(it); }
        });
        if (!outer && !Object.keys(set).length) { throw invalid('tidy には frame（並べ直す図のフレーム）か ids（item の id）が要ります'); }
        var members = items.filter(function (it) { return set[String(it.id)] && it !== outer; });
        if (members.length > MAX_NODES) { throw invalid('並べ直す item は ' + MAX_NODES + ' 個までです（' + members.length + ' 個）'); }
        // 入れ子: いちばん小さい、すっぽり含むフレーム（範囲の中のフレーム）
        var frames = members.filter(function (it) { return it.type === 'frame'; });
        var groupOf = Object.create(null);
        members.forEach(function (it) {
            var b = itemBox(it), best = null, bestArea = Infinity;
            frames.forEach(function (f) {
                if (f === it) { return; }
                var fb = itemBox(f);
                if (contentsOf(f)[String(it.id)] && fb.w * fb.h < bestArea && !(it.type === 'frame' && fb.w * fb.h <= b.w * b.h)) { best = f; bestArea = fb.w * fb.h; }
            });
            groupOf[String(it.id)] = best ? String(best.id) : null;
        });
        return { outer: outer, members: members, groupOf: groupOf, byId: byId };
    }

    /** 今の線の向きの平均から並べる向き（横が長ければ right / left、縦なら down / up） */
    function inferDirection(edges, byId) {
        var dx = 0, dy = 0;
        edges.forEach(function (e) {
            var a = byId[e.from], b = byId[e.to];
            if (!a || !b) { return; }
            var A = itemBox(a), B = itemBox(b);
            dx += (B.x + B.w / 2) - (A.x + A.w / 2);
            dy += (B.y + B.h / 2) - (A.y + A.h / 2);
        });
        if (Math.abs(dx) > Math.abs(dy)) { return dx >= 0 ? 'right' : 'left'; }
        return dy >= 0 ? 'down' : 'up';
    }

    /** 森（どのノードにも入る線が 1 本まで・輪が無い）か */
    function isForest(nodeIds, edges) {
        var indeg = Object.create(null), adj = Object.create(null);
        nodeIds.forEach(function (id) { indeg[id] = 0; adj[id] = []; });
        for (var i = 0; i < edges.length; i++) {
            var e = edges[i];
            indeg[e.to]++;
            if (indeg[e.to] > 1) { return false; }
            adj[e.from].push(e.to);
        }
        var state = Object.create(null);
        var dfs = function (u) {
            state[u] = 1;
            for (var j = 0; j < adj[u].length; j++) {
                var v = adj[u][j];
                if (state[v] === 1) { return false; }
                if (!state[v] && !dfs(v)) { return false; }
            }
            state[u] = 2;
            return true;
        };
        return nodeIds.every(function (id) { return state[id] || dfs(id); });
    }

    /**
     * 並べ直しの計画: 範囲の item から図の入力（ノード・グループ・線 — 今の文字・形・色のまま）を作り、diagram と同じ planner で並べる（大きさは文字に
     * 合わせ直す — 揃える）。opts: frame・ids・kind（auto = 形から決める）・direction（省けば今の線の向き）・layout（ELK）。Promise<{ plan, outer, members,
     * kind, direction, origin, innerEdges, outerEdges }>
     */
    function planTidy(doc, opts) {
        var o = opts || {};
        var m;
        try { m = tidyMembers(doc, o); } catch (e) { return Promise.reject(e); }
        var kind = o.kind === undefined ? 'auto' : o.kind;
        if (TIDY_KINDS.indexOf(kind) < 0) { return Promise.reject(invalid('tidy の kind は ' + TIDY_KINDS.join(' / ') + ' です（sequence・timeline は diagram で作り直す）: ' + JSON.stringify(o.kind))); }
        if (o.direction !== undefined && DIRECTIONS.indexOf(o.direction) < 0) { return Promise.reject(invalid('direction は ' + DIRECTIONS.join(' / ') + ' のどれかです')); }
        var memberSet = Object.create(null);
        m.members.forEach(function (it) { memberSet[String(it.id)] = true; });
        var nodesIt = m.members.filter(function (it) { return it.type !== 'frame'; });
        var framesIt = m.members.filter(function (it) { return it.type === 'frame'; });
        if (nodesIt.some(function (it) { return CM.isLifeline(it) || CM.isActivation(it); })) {
            return Promise.reject(invalid('シーケンス図（生存線）は tidy で並べ直しません — fractal_diagram の diagram（kind: "sequence"）で作り直してください'));
        }
        var inner = [], outerEdges = [], pointEdges = [];
        (doc.edges || []).forEach(function (e) {
            if (!e) { return; }
            var f = attached(e, 'from'), t = attached(e, 'to');
            var fi = f && memberSet[f], ti = t && memberSet[t];
            if (fi && ti) { inner.push(e); return; }
            // 端が点の線（片方だけ範囲の item に付く）: 並べ直した item と一緒に点の端・曲がり点も動かす（線が元の所へ伸びない）
            if ((fi && CM.isPointEnd(e, 'to')) || (ti && CM.isPointEnd(e, 'from'))) { pointEdges.push({ id: String(e.id), member: fi ? f : t, which: fi ? 'to' : 'from' }); return; }
            if (fi || ti) { outerEdges.push(e); }
        });
        // 時間の流れの図（軸の点 = 小さな開始の丸を太い線でつないだもの・軸の先の点の矢じり）は並べ直さない（軸と日付の並びが崩れる —
        // diagram.md の tidy の決まりと同じ: 作り直す）
        var isDot = function (id) { var it = m.byId[id]; return !!it && it.type === 'shape' && it.shape === 'uml-start'; };
        var timeline = inner.some(function (e) { return isDot(attached(e, 'from')) && isDot(attached(e, 'to')) && CM.edgeStroke(e).width === 'thick'; })
            || pointEdges.some(function (pe) { return isDot(pe.member); });
        if (timeline) {
            return Promise.reject(invalid('時間の流れの図（軸の点・軸の線）は tidy で並べ直しません — fractal_diagram の diagram（kind: "timeline"）で作り直してください'));
        }
        var nodeIds = nodesIt.map(function (it) { return String(it.id); });
        var simpleEdges = inner.filter(function (e) { var f = attached(e, 'from'), t = attached(e, 'to'); return m.byId[f].type !== 'frame' && m.byId[t].type !== 'frame'; })
            .map(function (e) { return { from: attached(e, 'from'), to: attached(e, 'to') }; });
        if (kind === 'auto') {
            if (nodesIt.some(function (it) { return CM.isClassShape(it); })) { kind = 'class'; }
            else if (!inner.length) { kind = 'cards'; }
            else if (!framesIt.length && isForest(nodeIds, simpleEdges)) { kind = 'tree'; }
            else if (framesIt.length) { kind = 'architecture'; }
            else { kind = 'flow'; }
        }
        var direction = o.direction || (kind === 'cards' ? 'right' : (kind === 'mindmap' ? 'both' : inferDirection(simpleEdges, m.byId)));
        if (direction === 'both' && kind !== 'tree' && kind !== 'mindmap') { return Promise.reject(invalid('direction: "both" は tree / mindmap だけです')); }
        var th = ST.theme('standard');
        // 図の入力（今の item のまま — 文字・形・色）と、文字に合わせた大きさ
        var depthOf = function (id) { var d = 0, p = m.groupOf[id]; while (p) { d++; p = m.groupOf[p]; } return d; };
        // 向きは今の線の向き（か渡した向き）のまま — 構成図は並べ方の設定・遠回りの線の向きを試す（diagram と同じ planLayeredBest）
        // 角のアイコンを持つフレーム（アイコンフレーム — 外枠も）は、中身をアイコンの下から（diagram と同じ余白 — groupTop / outerTop: ユーザー依頼
        // 2026-12-16。フレームの見た目は変えない）
        var hasCornerIcon = function (f) { return !!CM.frameStyle(f).icon; };
        var spec = { kind: kind, style: 'standard', direction: direction, directionGiven: true, name: m.outer ? str(m.outer.text) : '', nodes: [], groups: [], edges: [], outerIcon: !!m.outer && hasCornerIcon(m.outer), __normalized: true };
        var prep = { nodes: Object.create(null), tree: null };
        framesIt.forEach(function (f, i) {
            spec.groups.push({ id: String(f.id), label: str(f.text), parent: m.groupOf[String(f.id)], role: null, color: null, depth: depthOf(String(f.id)), order: i, cornerIcon: hasCornerIcon(f) });
        });
        nodesIt.forEach(function (it, i) {
            var id = String(it.id);
            var look = { type: it.type === 'sticky' ? 'sticky' : (it.type === 'image' ? 'image' : (it.type === 'shape' ? 'shape' : 'keep')), shape: it.type === 'shape' ? it.shape : null, color: it.color || null, role: null };
            var p = { id: id, look: look, text: str(it.text), sections: null, icon: null, w: Number(it.w) || 0, h: Number(it.h) || 0, keep: false };
            if (it.type === 'shape' && CM.isClassShape(it)) {
                var secs = CM.classSections(it);
                var fc = fitClass(secs[0], secs[1], secs[2]);
                p.w = fc.w; p.h = fc.h;
            } else if (it.type === 'shape' && it.shape !== 'uml-actor') {
                var fs = fitShape(it.shape, str(it.text), { keepW: Number(it.w) || 0, keepH: Number(it.h) || 0 });
                p.w = fs.w; p.h = fs.h;
                // 文字を箱の外に描く形は今の大きさのまま（下の名前は並べる部品に空けてもらう）
                if (fs.outside) { p.keep = true; captionOf(p, it.shape, str(it.text)); }
            } else if (it.type === 'sticky') {
                var fk = fitSticky(str(it.text));
                p.w = fk.w; p.h = fk.h;
            } else if (it.type === 'image') {
                var lab = typeof it.label === 'string' ? it.label : '';
                var fi = fitIcon(lab, p.w, p.h);
                p.labelW = fi.labelW; p.labelH = fi.labelH;
                p.keep = true;
            } else {
                p.keep = true;   // テキスト・リンク・ファイルのカード・人の形・知らない種類は大きさのまま
            }
            if (!p.keep) { p.w = Math.max(p.w, 16); p.h = Math.max(p.h, 16); }
            prep.nodes[id] = p;
            spec.nodes.push({ id: id, label: it.type === 'image' ? str(it.label) : str(it.text), type: null, role: null, color: null, shape: null, group: m.groupOf[id], icon: null, parent: null, attributes: [], operations: [], date: '', order: i });
        });
        // 同じ形のノードの大きさをそろえる（diagram と同じ）
        var harm = Object.create(null);
        Object.keys(prep.nodes).forEach(function (id) { if (!prep.nodes[id].keep) { harm[id] = prep.nodes[id]; } });
        harmonize(spec, harm);
        inner.forEach(function (e, i) {
            var lk = { fromEnd: CM.edgeEnds(e).fromEnd, toEnd: CM.edgeEnds(e).toEnd, style: CM.edgeStroke(e).style, width: CM.edgeStroke(e).width, color: e.color || null, label: str(e.label), reverse: false };
            // クラス図の汎化・実現（終点が白抜きの三角）は親を上に
            if ((kind === 'class' || kind === 'er') && lk.toEnd === 'triangle') { lk.reverse = true; }
            spec.edges.push({ id: String(e.id), from: attached(e, 'from'), to: attached(e, 'to'), label: str(e.label), type: null, style: null, arrow: null, color: null, role: null, order: i, look: lk });
        });
        if (kind === 'tree' || kind === 'mindmap') { prep.tree = treeInfo(spec); }
        var needsElk = kind !== 'cards' && spec.nodes.length > 0;
        if (needsElk && typeof o.layout !== 'function') { return Promise.reject(DiagramError('FAILED', '並べる部品（ELK）がありません')); }
        var p;
        if (kind === 'cards') { p = Promise.resolve(planCards(spec, prep, th)); }
        else if (!spec.nodes.length) { p = Promise.resolve({ kind: kind, style: 'standard', direction: direction, name: spec.name, frame: { x: 0, y: 0, w: 320, h: 200, text: spec.name }, groups: [], nodes: [], edges: [] }); }
        else if ((kind === 'tree' || kind === 'mindmap') && direction === 'both') { p = planMindmap(spec, prep, th, o.layout); }
        else { p = planLayeredBest(spec, prep, th, o.layout); }
        return p.then(function (plan) {
            fitFrameLabels(plan);
            // 置く所: 外枠のフレームならその左上、ids なら今の外接矩形の左上（plan の中身は余白 SP.diagram の所から）
            var origin;
            if (m.outer) { origin = { x: snap(Number(m.outer.x) || 0), y: snap(Number(m.outer.y) || 0) }; }
            else {
                var bx = Infinity, by = Infinity;
                m.members.forEach(function (it) { bx = Math.min(bx, Number(it.x) || 0); by = Math.min(by, Number(it.y) || 0); });
                origin = { x: snap(bx) - SP.diagram, y: snap(by) - SP.diagram };
            }
            var oldPos = Object.create(null);
            m.members.forEach(function (it) { oldPos[String(it.id)] = { x: Number(it.x) || 0, y: Number(it.y) || 0 }; });
            return { plan: plan, outer: m.outer ? String(m.outer.id) : null, members: m.members.map(function (it) { return String(it.id); }), kind: kind, direction: direction, origin: origin, innerEdges: inner.map(function (e) { return String(e.id); }), outerEdges: outerEdges.map(function (e) { return String(e.id); }), pointEdges: pointEdges, oldPos: oldPos };
        });
    }

    /**
     * 並べ直しの計画をキャンバスに当てる（1 歩 — 正典 applyChange）: 範囲の item の位置・大きさ（文字に合わせた大きさ — 大きさを持たない種類はそのまま）、
     * 外枠のフレームの大きさ、範囲の中の線の端（付く位置）・曲がり点（手動の直角の線）、範囲の外とつながる線は自動の形に。返り値: { moved, edges, outer }
     */
    function applyTidy(doc, t, state) {
        var ox = t.origin.x, oy = t.origin.y, plan = t.plan;
        var moved = [], touched = [];
        CM.applyChange(doc, function () {
            if (t.outer) { CM.updateItem(doc, t.outer, { x: ox + plan.frame.x, y: oy + plan.frame.y, w: plan.frame.w, h: plan.frame.h }); }
            plan.groups.forEach(function (g) {
                CM.updateItem(doc, g.key, { x: ox + g.x, y: oy + g.y, w: g.w, h: g.h });
                moved.push(g.key);
            });
            plan.nodes.forEach(function (n) {
                var it = CM.findItem(doc, n.key);
                if (!it) { return; }
                var patch = { x: ox + n.x, y: oy + n.y };
                if (CM.isKnownItemType(it.type) && it.type !== 'image' && it.type !== 'link' && it.type !== 'file' && it.type !== 'text' && !(it.type === 'shape' && it.shape === 'uml-actor')) { patch.w = n.w; patch.h = n.h; }
                CM.updateItem(doc, n.key, patch);
                moved.push(n.key);
            });
            var manual = [], auto = [];
            plan.edges.forEach(function (e) {
                var ed = CM.findEdge(doc, e.key);
                if (!ed) { return; }
                if (e.fromAnchor) { CM.setEdgeEnd(doc, e.key, 'from', { item: e.from, anchor: e.fromAnchor }); }
                if (e.toAnchor) { CM.setEdgeEnd(doc, e.key, 'to', { item: e.to, anchor: e.toAnchor }); }
                CM.updateEdge(doc, e.key, { route: 'elbow' });
                if (e.points && e.points.length) {
                    CM.setEdgePoints(doc, e.key, e.points.map(function (q) { return { x: ox + q.x, y: oy + q.y }; }));
                    manual.push(e.key);
                } else {
                    CM.setEdgePoints(doc, e.key, []);
                    auto.push(e.key);
                }
                touched.push(e.key);
            });
            if (manual.length) { CM.setEdgesManual(doc, manual, true); }
            var toAuto = auto.concat(t.outerEdges || []).filter(function (id) { return CM.isManualEdge(CM.findEdge(doc, id)); });
            if (toAuto.length) { CM.setEdgesManual(doc, toAuto, false); }
            // 端が点の線: 付いた item が動いた分だけ、点の端と曲がり点を動かす
            (t.pointEdges || []).forEach(function (pe) {
                var ed = CM.findEdge(doc, pe.id), it = CM.findItem(doc, pe.member), was = t.oldPos && t.oldPos[pe.member];
                if (!ed || !it || !was) { return; }
                var dx = Number(it.x) - was.x, dy = Number(it.y) - was.y;
                if (!dx && !dy) { return; }
                var pt = ed[pe.which + 'Point'];
                if (pt) { CM.setEdgeEnd(doc, pe.id, pe.which, { point: { x: pt.x + dx, y: pt.y + dy } }); }
                var bends = Array.isArray(ed.points) ? ed.points : [];
                if (bends.length) { CM.setEdgePoints(doc, pe.id, bends.map(function (q) { return { x: q.x + dx, y: q.y + dy }; })); }
                touched.push(pe.id);
            });
        }, state);
        return { moved: moved, edges: touched, outer: t.outer };
    }

    var _api = {
        KINDS: KINDS.slice(),
        TIDY_KINDS: TIDY_KINDS.slice(),
        DIRECTIONS: DIRECTIONS.slice(),
        NODE_TYPES: clone(NODE_TYPES),
        EDGE_TYPES: clone(EDGE_TYPES),
        EDGE_STYLES: EDGE_STYLES.slice(),
        ARROWS: ARROWS.slice(),
        ROLES: ROLES.slice(),
        DEFAULT_DIRECTION: clone(DEFAULT_DIRECTION),
        MAX_NODES: MAX_NODES,
        MAX_EDGES: MAX_EDGES,
        MAX_GROUPS: MAX_GROUPS,
        normalizeDiagram: normalizeDiagram,
        planDiagram: planDiagram,
        applyPlan: applyPlan,
        freeSpot: freeSpot,
        planTidy: planTidy,
        applyTidy: applyTidy,
        fitShape: fitShape,
        fitClass: fitClass,
        fitSticky: fitSticky
    };

    if (typeof module !== 'undefined' && module.exports) { module.exports = _api; }
    if (typeof window !== 'undefined') { window.CanvasDiagram = _api; }
})();
