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
     * 図の引数を確かめて整える（知らない種類・type・役割・色・形、無い id を指す線・グループ、id の重なり、グループの輪・深すぎる入れ子は INVALID —
     * 黙って直さない）。返す形: { kind, style, direction, name, nodes: [{ id, label, type, role, color, shape, group, icon, attributes, operations,
     * date, order }], groups: [{ id, label, parent, role, color, depth }], edges: [{ id, from, to, label, type, style, arrow, color, role }] }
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
                role: role(g.role, 'groups[' + i + ']'), color: color(g.color, 'groups[' + i + ']'), depth: 0, order: i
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
            var icon = null;
            if (n.icon !== undefined && n.icon !== null) {
                if (typeof n.icon === 'string') {
                    if (!n.icon.trim() || n.icon.length > 200) { throw invalid(what + ' の icon（探す語）が空か長すぎます'); }
                    icon = { query: n.icon.trim() };
                } else if (typeof n.icon === 'object' && typeof n.icon.library === 'string' && typeof n.icon.path === 'string' && n.icon.library && n.icon.path) {
                    icon = { library: n.icon.library, path: n.icon.path };
                } else {
                    throw invalid(what + ' の icon は探す語（"s3" など）か { library, path }（fractal_diagram の icons で探した値）です');
                }
            }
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
        return { kind: kind, style: style, direction: direction, name: name, nodes: nodes, groups: groups, edges: edges };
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

    /**
     * 図形の文字に合わせた大きさ { w, h, lines }: 幅は文字が 1 行に入る最小（minW 以上・16 の倍数）、maxW でも入らなければ maxW で折り返す。
     * 高さは行の数が入る最小（minH 以上・16 の倍数）。opts: minW・maxW・minH（型の SIZE を上書き）
     */
    function fitShape(shape, text, opts) {
        var o = opts || {};
        var minW = o.minW || SZ.minW, maxW = Math.max(minW, o.maxW || SZ.maxW), minH = o.minH || SZ.minH;
        var natural = TM.measureText(text, { px: BODY.px, wrap: false });
        var probeH = Math.max(minH, 64);
        var w = stepUp(minW);
        while (w < maxW && innerOf(shape, w, probeH).w < natural.width) { w += ST.SIZE_STEP; }
        w = Math.min(w, stepUp(maxW));
        var h = stepUp(minH), guard = 0;
        var m = TM.measureText(text, { px: BODY.px, maxWidth: Math.max(1, innerOf(shape, w, h).w) });
        // 高さで横の余白が変わる形（流れ図のひし形・円柱など）もあるので、決めた高さで折り返し直して確かめる
        while (innerOf(shape, w, h).h < m.height && guard++ < 400) {
            h += ST.SIZE_STEP;
            m = TM.measureText(text, { px: BODY.px, maxWidth: Math.max(1, innerOf(shape, w, h).w) });
        }
        return { w: w, h: h, lines: m.lines };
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
                var fi = fitIcon(n.label, sz.w, sz.h);
                p.w = fi.w; p.h = fi.h; p.labelW = fi.labelW; p.labelH = fi.labelH; p.icon = n.icon;
            } else if (look.type === 'sticky') {
                var fs = fitSticky(n.label); p.w = fs.w; p.h = fs.h;
            } else if (look.shape === 'uml-class') {
                var title = spec.kind === 'class' ? classTitle(n) : (n.label || n.id);
                var attrs = n.attributes.join('\n'), ops = spec.kind === 'class' ? n.operations.join('\n') : '';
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
                var f = fitShape(look.shape, n.label, mind ? { minW: 160, minH: 64 } : null);
                p.w = f.w; p.h = f.h;
            }
            out[n.id] = p;
        });
        harmonize(spec, out);
        return { nodes: out, tree: ctx };
    }

    /** 同じ形（アイコン・クラス・生存線・人の形は除く）のノードの幅・高さを、その形の真ん中の値まで広げる */
    function harmonize(spec, prep) {
        var groups = Object.create(null);
        Object.keys(prep).forEach(function (id) {
            var p = prep[id];
            if (p.look.type === 'image' || p.look.shape === 'uml-class' || p.look.shape === 'uml-lifeline' || p.look.shape === 'uml-actor') { return; }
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
            'elk.layered.nodePlacement.strategy': 'BRANDES_KOEPF',
            'elk.layered.nodePlacement.bk.fixedAlignment': 'BALANCED',
            'elk.layered.considerModelOrder.strategy': 'NODES_AND_EDGES',
            // 輪のある図（流れ図の戻り）は、渡した順の深さ優先で戻る線を見つけて逆に数える（MODEL_ORDER は輪の無い「順の逆向き」の線まで逆にする —
            // クラス図の親を上にする向き・グループの外から入る線が崩れた: 2026-12-16 の見本で確かめた）
            'elk.layered.cycleBreaking.strategy': 'DEPTH_FIRST',
            'elk.edgeLabels.placement': 'CENTER',
            'elk.hierarchyHandling': hasGroups ? 'INCLUDE_CHILDREN' : 'SEPARATE_CHILDREN',
            'elk.layered.thoroughness': '7',
            'elk.randomSeed': '1'
        };
        if (extra) { Object.keys(extra).forEach(function (k) { o[k] = extra[k]; }); }
        return o;
    }

    /** 線のラベルの ELK の大きさ（12px の 1 行 + 縁取り） */
    function elkEdgeLabels(label) {
        if (!label) { return []; }
        var t = String(label).replace(/\s*\n\s*/g, ' ');
        return [{ text: t, width: Math.ceil(TM.textWidth(t, TM.FONT.edgeLabel.px, false) + 12), height: 20 }];
    }

    /**
     * ELK の graph を作る: グループ = 子を持つ ELK のノード（箱は枠の上の名前の帯を含む — 上の余白 = 帯 + グループの余白。名前の無いグループは帯なし）、
     * ノード = 大きさの決まった ELK のノード（アイコンは画像の箱と、下の外の名前 — ELK が名前の分も空ける）、線 = 根に置く（INCLUDE_CHILDREN）
     */
    function layeredGraph(spec, prep, dir, rootExtra, decisionSides) {
        var hasGroups = spec.groups.length > 0;
        var root = { id: 'root', layoutOptions: layeredOptions(dir, hasGroups, rootExtra), children: [], edges: [] };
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
            var lw = g.label ? TM.textWidth(g.label.split('\n')[0], TM.FONT.frameLabel.px, true) + 2 * TM.FRAME_LABEL_PAD_X + 8 : 0;
            var lo = {};
            Object.keys(inherited).forEach(function (k) { lo[k] = inherited[k]; });
            lo['elk.padding'] = padOpt(band + SP.group, SP.group, SP.group, SP.group);
            lo['elk.nodeSize.constraints'] = 'MINIMUM_SIZE';
            lo['elk.nodeSize.minimum'] = '(' + Math.ceil(lw + 2 * SP.group) + ',' + (band + 2 * SP.group + 16) + ')';
            var node = { id: 'g:' + gid, children: [], edges: [], layoutOptions: lo };
            elkNode['g:' + gid] = node;
            (g.parent ? ensureGroup(g.parent).children : root.children).push(node);
            return node;
        };
        spec.nodes.forEach(function (n) {
            var p = prep.nodes[n.id];
            var node = { id: 'n:' + n.id, width: p.w, height: p.h };
            if (p.look.type === 'image' && p.labelW) {
                node.labels = [{ text: n.label, width: Math.ceil(p.labelW), height: Math.ceil(p.labelH), layoutOptions: { 'elk.nodeLabels.placement': 'OUTSIDE V_BOTTOM H_CENTER' } }];
            }
            elkNode['n:' + n.id] = node;
            (n.group ? ensureGroup(n.group).children : root.children).push(node);
        });
        spec.groups.forEach(function (g) { ensureGroup(g.id); });   // 中が空のグループ
        var nIds = Object.create(null);
        spec.nodes.forEach(function (n) { nIds[n.id] = true; });
        // 縁が四角でない形（ひし形・角の丸い端・平行四辺形・円柱・雲・人の形・アイコンなど）は、辺の真ん中（形の縁の上）に決まった口（ELK の port —
        // FIXED_POS）を作り、線をそこへ付ける（箱の縁の、形の外の所から線が出ない）。四角い形は ELK が辺に沿って並べる
        // 木・マインドマップは全部のノードを辺の真ん中の口に（親から子への線が 1 か所から分かれる — 組織図の形）
        var allCenter = spec.kind === 'tree' || spec.kind === 'mindmap';
        var ports = Object.create(null);
        spec.nodes.forEach(function (n) {
            var p = prep.nodes[n.id];
            if (!allCenter && !centerPorted(p)) { return; }
            var node = elkNode['n:' + n.id], w = p.w, h = p.h;
            var mk = function (side, x, y) { return { id: 'n:' + n.id + ':' + side, x: x, y: y, width: 0, height: 0, layoutOptions: { 'elk.port.side': { N: 'NORTH', S: 'SOUTH', E: 'EAST', W: 'WEST' }[side] } }; };
            node.ports = [mk('N', w / 2, 0), mk('E', w, h / 2), mk('S', w / 2, h), mk('W', 0, h / 2)];
            node.layoutOptions = { 'elk.portConstraints': 'FIXED_POS' };
            ports[n.id] = { decision: p.look.shape === 'flow-decision' || p.look.shape === 'diamond', out: 0 };
        });
        var sides = SIDES[dir] || SIDES.down;
        // 出る口: ふつうは流れの向きの辺（下向きなら下）。判断（ひし形）の枝は decisionSides（1 回目に並べた子の位置から決めた辺 — chooseDecisionSides）
        var end = function (id, outgoing, eid) {
            if (!nIds[id]) { return 'g:' + id; }
            var pt = ports[id];
            if (!pt) { return 'n:' + id; }
            if (!outgoing) { return 'n:' + id + ':' + sides.inp; }
            var k = pt.decision && decisionSides && decisionSides[eid] ? decisionSides[eid] : sides.out[0];
            return 'n:' + id + ':' + k;
        };
        spec.edges.forEach(function (e) {
            var lk = e.look;
            var s = lk.reverse ? e.to : e.from, t = lk.reverse ? e.from : e.to;
            root.edges.push({ id: 'e:' + e.id, sources: [end(s, true, e.id)], targets: [end(t, false, e.id)], labels: elkEdgeLabels(lk.label) });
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

    /** 線を辺の真ん中の口に付ける形か（縁が箱の辺に沿わない形・アイコン） */
    function centerPorted(p) {
        if (p.look.type === 'image') { return true; }
        if (p.look.type !== 'shape') { return false; }
        return ['rect', 'rounded', 'flow-process', 'uml-class', 'uml-note', 'uml-component', 'uml-package', 'uml-lifeline'].indexOf(p.look.shape) < 0;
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
     * ELK の答え（collectElk）から、格子に乗せた図の形（plan）を作る。グループの箱は ELK の箱から名前の帯を除いた枠（外へ格子に合わせる）、
     * ノードは左上を格子に合わせ（大きさは 16 の倍数 — 真ん中もそろう）、線は端を合わせる（shiftEnds）。図の外枠 = 根（0, 0 から）
     */
    function planFromElk(spec, prep, th, got) {
        var plan = { kind: spec.kind, style: spec.style, direction: spec.direction, name: spec.name, frame: null, groups: [], nodes: [], edges: [] };
        var boxes = Object.create(null), shift = Object.create(null);
        spec.groups.slice().sort(function (a, b) { return a.depth - b.depth || a.order - b.order; }).forEach(function (g) {
            var b = got.nodes['g:' + g.id];
            if (!b) { return; }
            var band = g.label ? SP.labelBand : 0;
            var x1 = ST.snapDown(b.x), y1 = ST.snapDown(b.y + band), x2 = ST.snapUp(b.x + b.w), y2 = ST.snapUp(b.y + b.h);
            var box = { x: x1, y: y1, w: x2 - x1, h: y2 - y1 };
            boxes[g.id] = box;
            shift[g.id] = { x: 0, y: 0 };
            plan.groups.push({ key: g.id, x: box.x, y: box.y, w: box.w, h: box.h, text: g.label, color: ST.groupColor(th, g), depth: g.depth });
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
                var path = roundPath(removeJogs(shiftEnds(pts, shift[e.from] || { x: 0, y: 0 }, shift[e.to] || { x: 0, y: 0 }),
                    { startBox: boxes[e.from], endBox: boxes[e.to], startFree: freeEnd(e.from), endFree: freeEnd(e.to) }));
                pe.fromAnchor = anchorIn(boxes[e.from], path[0]);
                pe.toAnchor = anchorIn(boxes[e.to], path[path.length - 1]);
                pe.points = path.slice(1, -1).map(function (q) { return { x: q.x, y: q.y }; });
            }
            plan.edges.push(pe);
        });
        var w = ST.snapUp(Math.max(got.w, 2 * SP.diagram + 1)), h = ST.snapUp(Math.max(got.h, 2 * SP.diagram + 1));
        plan.frame = { x: 0, y: 0, w: w, h: h, text: spec.name };
        return plan;
    }

    /** 並べたノード 1 つの plan の形（item を作る欄） */
    function planNode(n, p, x, y) {
        var o = { key: n.id, type: p.look.type, shape: p.look.shape, x: x, y: y, w: p.w, h: p.h, text: p.text, color: p.look.color };
        if (p.sections) { o.sections = p.sections; }
        if (p.icon) { o.icon = p.icon; o.label = n.label; }
        return o;
    }

    /** 段に並べる（ELK layered）: flow・architecture・class・er・tree（向き 1 つ） */
    /** 判断の枝を横の辺から出すのを試すノードの数の上限（それより大きい図は 1 回で並べる — D7: 200 個を 2 秒以内。枝はどれも主の出口から） */
    var DECISION_SIDES_MAX_NODES = 120;

    function planLayered(spec, prep, th, layout, dir) {
        var graph = layeredGraph(spec, prep, dir);
        if (!hasDecisionBranches(spec, prep) || spec.nodes.length > DECISION_SIDES_MAX_NODES) {
            return Promise.resolve(layout(graph)).then(function (res) { return planFromElk(spec, prep, th, collectElk(res)); });
        }
        // 判断の枝: 1 回目はどの枝も主の出口から並べ、子の位置から枝ごとの辺を決めて 2 回目（枝の線が子の側から出る — はい は下・いいえ は横）。
        // 横から出した枝の線がほかの線と交わったら、その枝は主の出口に戻して 3 回目。いちばん問題の少ない並びを使う（交わらない並びを選ぶ — check と同じ判定）
        return Promise.resolve(layout(graph)).then(function (r1) {
            var got1 = collectElk(r1);
            var plan1 = planFromElk(spec, prep, th, got1);
            var sides = chooseDecisionSides(spec, prep, got1, dir);
            return Promise.resolve(layout(layeredGraph(spec, prep, dir, null, sides))).then(function (r2) {
                var plan2 = planFromElk(spec, prep, th, collectElk(r2));
                var s2 = scorePlan(plan2), s1 = null;
                var sideKeys = Object.keys(sides).filter(function (k) { return sides[k] !== (SIDES[dir] || SIDES.down).out[0]; });
                var bad = sideKeys.filter(function (k) { return s2.crossing[k]; });
                if (!s2.total) { return plan2; }
                if (!bad.length) { s1 = scorePlan(plan1); return s1.total < s2.total ? plan1 : plan2; }
                bad.forEach(function (k) { delete sides[k]; });
                return Promise.resolve(layout(layeredGraph(spec, prep, dir, null, sides))).then(function (r3) {
                    var plan3 = planFromElk(spec, prep, th, collectElk(r3));
                    var s3 = scorePlan(plan3);
                    s1 = scorePlan(plan1);
                    var best = [[plan3, s3.total], [plan2, s2.total], [plan1, s1.total]].sort(function (a, b) { return a[1] - b[1]; })[0];
                    return best[0];
                });
            });
        });
    }

    /** plan を空のキャンバスに置いて確かめた問題の数と、交わった線（plan の線の key → true） */
    function scorePlan(plan) {
        var scratch = CM.createCanvas({ id: 'score' });
        var res = applyPlan(scratch, plan, { x: 0, y: 0, state: { activeLayer: null, activeLayerChosen: false } });
        var keyOf = Object.create(null);
        res.edges.forEach(function (e) { keyOf[e.id] = e.key; });
        var r = CHK.checkCanvas(scratch, { maxIssues: 100000 });
        var crossing = Object.create(null);
        r.issues.forEach(function (i) { if (i.kind === 'edge-crossing' || i.kind === 'edge-through-item') { (i.edges || []).forEach(function (id) { if (keyOf[id]) { crossing[keyOf[id]] = true; } }); } });
        return { total: r.total, crossing: crossing };
    }

    // ═══════════════════════════════════════════════════════════════════════
    // マインドマップ（根を真ん中に、枝を左右へ — ELK layered を右向き・左向きの 2 回）
    // ═══════════════════════════════════════════════════════════════════════

    /** spec の一部（ids のノードと、その間の線） */
    function subSpec(spec, ids) {
        var s = Object.create(null);
        ids.forEach(function (id) { s[id] = true; });
        return {
            kind: spec.kind, style: spec.style, direction: spec.direction, name: spec.name, groups: [],
            nodes: spec.nodes.filter(function (n) { return s[n.id]; }), edges: spec.edges.filter(function (e) { return s[e.from] && s[e.to]; })
        };
    }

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
        // 枝の重さ（その下の葉の数）で、上から順に右へ半分・残りを左へ
        var leaves = function (id, seen) {
            if (seen[id]) { return 0; }
            seen[id] = true;
            var c = info.children[id];
            if (!c.length) { return 1; }
            return c.reduce(function (a, k) { return a + leaves(k, seen); }, 0);
        };
        var weight = kids.map(function (k) { return leaves(k, Object.create(null)); });
        var total = weight.reduce(function (a, b) { return a + b; }, 0), acc = 0, right = [], left = [];
        kids.forEach(function (k, i) { if (acc < total / 2 || !right.length) { right.push(k); acc += weight[i]; } else { left.push(k); } });
        if (!left.length) { left.push(right.pop()); }
        var collect = function (starts) {
            var out = [root], seen = Object.create(null);
            seen[root] = true;
            var stack = starts.slice();
            while (stack.length) {
                var id = stack.shift();
                if (seen[id]) { continue; }
                seen[id] = true;
                out.push(id);
                Array.prototype.push.apply(stack, info.children[id]);
            }
            return out;
        };
        var rIds = collect(right), lIds = collect(left);
        // どちらの枝にも入らないノード（根から届かない — 別の木）は右へ
        var inAny = Object.create(null);
        rIds.concat(lIds).forEach(function (id) { inAny[id] = true; });
        spec.nodes.forEach(function (n) { if (!inAny[n.id]) { rIds.push(n.id); } });
        var rs = subSpec(spec, rIds), ls = subSpec(spec, lIds);
        return Promise.all([planLayered(rs, prep, th, layout, 'right'), planLayered(ls, prep, th, layout, 'left')]).then(function (two) {
            var R = two[0], L = two[1];
            var rr = R.nodes.filter(function (n) { return n.key === root; })[0], lr = L.nodes.filter(function (n) { return n.key === root; })[0];
            shiftPlan(L, rr.x - lr.x, rr.y - lr.y);
            var plan = { kind: spec.kind, style: spec.style, direction: spec.direction, name: spec.name, frame: null, groups: [], nodes: R.nodes.slice(), edges: R.edges.concat(L.edges) };
            L.nodes.forEach(function (n) { if (n.key !== root) { plan.nodes.push(n); } });
            // 線の並びを元の並びに
            var order = Object.create(null);
            spec.edges.forEach(function (e, i) { order[e.id] = i; });
            plan.edges.sort(function (a, b) { return order[a.key] - order[b.key]; });
            return normalizeOrigin(plan);
        });
    }

    /** plan の中身の外接矩形を、図の外枠の余白の所（SP.diagram）へ寄せ、外枠の大きさを決める */
    function normalizeOrigin(plan) {
        var b = planBounds(plan);
        if (!b) { plan.frame = { x: 0, y: 0, w: 320, h: 200, text: plan.name }; return plan; }
        shiftPlan(plan, SP.diagram - ST.snapDown(b.minX), SP.diagram - ST.snapDown(b.minY));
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
        var lblW = function (e) { return e.look.label ? TM.textWidth(String(e.look.label).replace(/\s*\n\s*/g, ' '), TM.FONT.edgeLabel.px, false) + 24 : 0; };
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
        var h = stepUp(CM.clampLifelineHeight(lastRow + SEQ_BOTTOM - top));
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
            plan.nodes.push({ key: a.key, type: 'shape', shape: 'uml-activation', x: cx[li] - SEQ_ACT_W / 2, y: a.y, w: SEQ_ACT_W, h: a.h, text: '', color: color, extra: true });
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
        evs.forEach(function (e) { if (e.date) { dateW = Math.max(dateW, TM.textWidth(e.date, TM.FONT.edgeLabel.px, false)); } });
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
            var innerX = x + SP.group, cy = y + band + SP.group;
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
            var gw = Math.max(w, TM.textWidth(g.label, TM.FONT.frameLabel.px, true) + 8) + 2 * SP.group, gh = cy - y + SP.group;
            if (!any) { gh = band + 2 * SP.group + 32; }
            var box = { x: x, y: y + band, w: stepUp(gw), h: ST.snapUp(gh - band) };
            plan.groups.push({ key: g.id, x: box.x, y: box.y, w: box.w, h: box.h, text: g.label, color: ST.groupColor(th, g), depth: g.depth });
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
        return normalizeOrigin(plan);
    }

    // ═══════════════════════════════════════════════════════════════════════
    // 並べる（入口）
    // ═══════════════════════════════════════════════════════════════════════

    /** 外枠・グループのフレームが名前より狭ければ広げる（フレームの名前は枠の上に 1 行 — 枠より長いとはみ出す: check の overflow） */
    function fitFrameLabels(plan) {
        var lw = function (t) { return t ? TM.textWidth(t.split('\n')[0], TM.FONT.frameLabel.px, true) + 2 * TM.FRAME_LABEL_PAD_X + 8 : 0; };
        plan.frame.w = Math.max(plan.frame.w, ST.snapUp(lw(plan.frame.text)));
        return plan;
    }

    /**
     * 図を並べる: spec（normalizeDiagram の前の引数でよい）→ Promise<plan>。plan の座標は図の外枠の左上が 0, 0（world px — 格子に乗る）。
     * opts: layout（ELK の layout(graph) と同じ形の関数 — 段に並べる種類に要る）・icons（{ [ノードの id]: { w, h } } — アイコンの画像の大きさ）
     */
    function planDiagram(input, opts) {
        var o = opts || {};
        var spec;
        try { spec = input && input.__normalized ? input : normalizeDiagram(input); } catch (e) { return Promise.reject(e); }
        var th = ST.theme(spec.style);
        var prep = prepareNodes(spec, th, o);
        spec.edges.forEach(function (e) { e.look = edgeLook(spec.kind, e, th); });
        var needsElk = ['flow', 'architecture', 'class', 'er', 'tree', 'mindmap'].indexOf(spec.kind) >= 0 && spec.nodes.length > 0;
        if (needsElk && typeof o.layout !== 'function') { return Promise.reject(DiagramError('FAILED', 'この図の種類を並べる部品（ELK）がありません')); }
        var p;
        if (spec.kind === 'sequence') { p = Promise.resolve(planSequence(spec, prep, th)); }
        else if (spec.kind === 'timeline') { p = Promise.resolve(planTimeline(spec, prep, th)); }
        else if (spec.kind === 'cards') { p = Promise.resolve(planCards(spec, prep, th)); }
        else if (!spec.nodes.length) {
            p = Promise.resolve({ kind: spec.kind, style: spec.style, direction: spec.direction, name: spec.name, frame: { x: 0, y: 0, w: 320, h: 200, text: spec.name }, groups: [], nodes: [], edges: [] });
        } else if ((spec.kind === 'mindmap' || spec.kind === 'tree') && spec.direction === 'both') { p = planMindmap(spec, prep, th, o.layout); }
        else { p = planLayered(spec, prep, th, o.layout, spec.direction); }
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
     * plan をキャンバス doc に置く（正典 applyChange の 1 歩 — 増えた item・線は今のレイヤーへ: state = { activeLayer, activeLayerChosen }）。
     * opts: x・y（図の外枠の左上 — world）・state・iconItems（{ [ノードの key]: { src, label, icon } } — 集から写したアイコン）。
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
                CM.setFrameStyle(doc, [gi.id], frameStyleOf(th.group, g.color));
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
    function boxIn(outer, inner) { return inner.x >= outer.x - 0.5 && inner.y >= outer.y - 0.5 && inner.x + inner.w <= outer.x + outer.w + 0.5 && inner.y + inner.h <= outer.y + outer.h + 0.5; }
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
        var addContents = function (f) {
            var fb = itemBox(f);
            items.forEach(function (it) { if (it !== f && boxIn(fb, itemBox(it))) { set[String(it.id)] = true; } });
        };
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
                if (boxIn(fb, b) && fb.w * fb.h < bestArea && !(it.type === 'frame' && fb.w * fb.h <= b.w * b.h)) { best = f; bestArea = fb.w * fb.h; }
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
        var inner = [], outerEdges = [];
        (doc.edges || []).forEach(function (e) {
            if (!e) { return; }
            var f = attached(e, 'from'), t = attached(e, 'to');
            var fi = f && memberSet[f], ti = t && memberSet[t];
            if (fi && ti) { inner.push(e); } else if (fi || ti) { outerEdges.push(e); }
        });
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
        var spec = { kind: kind, style: 'standard', direction: direction, name: m.outer ? str(m.outer.text) : '', nodes: [], groups: [], edges: [], __normalized: true };
        var prep = { nodes: Object.create(null), tree: null };
        framesIt.forEach(function (f, i) {
            spec.groups.push({ id: String(f.id), label: str(f.text), parent: m.groupOf[String(f.id)], role: null, color: null, depth: depthOf(String(f.id)), order: i });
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
                var fs = fitShape(it.shape, str(it.text));
                p.w = fs.w; p.h = fs.h;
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
        else { p = planLayered(spec, prep, th, o.layout, direction); }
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
            return { plan: plan, outer: m.outer ? String(m.outer.id) : null, members: m.members.map(function (it) { return String(it.id); }), kind: kind, direction: direction, origin: origin, innerEdges: inner.map(function (e) { return String(e.id); }), outerEdges: outerEdges.map(function (e) { return String(e.id); }) };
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
