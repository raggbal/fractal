/**
 * OutlinerModel — アウトライナのデータモデル
 *
 * ツリー構造の CRUD 操作、タグ解析、シリアライズを担当。
 * DOM非依存の純粋ロジック。
 */

// eslint-disable-next-line no-unused-vars
var OutlinerModel = (function() {
    'use strict';

    /** ノードID生成 (ファイル内一意) */
    function generateNodeId() {
        // 短いランダムID (衝突確率は2万ノード程度なら無視できる)
        return 'n' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
    }

    /**
     * spec 20261208-1235-canvas-as-attachment D5: ノードのキャンバスの id（= note の直下の `<id>.canvas` のファイル名）。
     * 形はツリーの新規のキャンバスと同じ（NotesFileManager.generateOutlineId: base36 の時刻 + 乱数 — host の isNewCanvasId が受ける形）
     */
    function generateCanvasId() {
        return Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
    }

    /**
     * spec 20261208-1235 D5: ノードのキャンバスの id（欄 canvasId）。無い・形の違う値は null（読む側はこれだけを使う —
     * host の canvas-attachment.nodeCanvasIdOf と同じ決まり: 1 段の名前。`/`・`\`・`.`/`..`・先頭の `.` は不可）
     */
    function canvasIdOf(node) {
        var v = node && typeof node === 'object' ? node.canvasId : null;
        if (typeof v !== 'string' || !v || v.length > 200) { return null; }
        if (/[\/\\\0\r\n]/.test(v) || v === '.' || v === '..' || v.charAt(0) === '.') { return null; }
        return v;
    }

    /** pageId生成 (グローバル一意 UUID v4) */
    function generatePageId() {
        // crypto.randomUUID が利用可能ならそれを使用、なければフォールバック
        if (typeof crypto !== 'undefined' && crypto.randomUUID) {
            return crypto.randomUUID();
        }
        // UUID v4 フォールバック
        return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, function(c) {
            var r = Math.random() * 16 | 0;
            var v = c === 'x' ? r : (r & 0x3 | 0x8);
            return v.toString(16);
        });
    }

    // --- Mindmap 設定の正規化 (mindmap-model.js と同じ既定値。load-order 非依存にするため
    //     outliner-model.js 内に自己完結で持つ。値の正典は design/system/data-model.md §2) ---
    var MINDMAP_DEFAULTS = {
        layout: 'right', linkStyle: 'curved', linkColor: null, linkWidth: 2,
        siblingSpacing: 16, levelSpacing: 80
    };
    function normalizeMindmapSettings(s) {
        s = (s && typeof s === 'object') ? s : {};
        return {
            layout: s.layout || MINDMAP_DEFAULTS.layout,
            linkStyle: s.linkStyle || MINDMAP_DEFAULTS.linkStyle,
            linkColor: (s.linkColor !== undefined) ? s.linkColor : MINDMAP_DEFAULTS.linkColor,
            linkWidth: (typeof s.linkWidth === 'number') ? s.linkWidth : MINDMAP_DEFAULTS.linkWidth,
            siblingSpacing: (typeof s.siblingSpacing === 'number') ? s.siblingSpacing : MINDMAP_DEFAULTS.siblingSpacing,
            levelSpacing: (typeof s.levelSpacing === 'number') ? s.levelSpacing : MINDMAP_DEFAULTS.levelSpacing,
            groups: Array.isArray(s.groups) ? s.groups.slice() : [],
            relationships: Array.isArray(s.relationships) ? s.relationships.slice() : []
        };
    }
    function isDefaultMindmapSettings(s) {
        if (!s) { return true; }
        return s.layout === MINDMAP_DEFAULTS.layout &&
            s.linkStyle === MINDMAP_DEFAULTS.linkStyle &&
            (s.linkColor === null || s.linkColor === undefined) &&
            s.linkWidth === MINDMAP_DEFAULTS.linkWidth &&
            s.siblingSpacing === MINDMAP_DEFAULTS.siblingSpacing &&
            s.levelSpacing === MINDMAP_DEFAULTS.levelSpacing &&
            (!s.groups || s.groups.length === 0) &&
            (!s.relationships || s.relationships.length === 0);
    }

    /** タグ解析: text内の #tag / @tag を抽出 */
    function parseTags(text) {
        var tags = [];
        // インラインコード内のタグは除外
        var cleaned = text.replace(/`[^`]*`/g, '');
        // URL内のタグは除外（https://example.com/@user 等）
        cleaned = cleaned.replace(/https?:\/\/\S+/g, '');
        var regex = /(?<![&#\w\p{L}])([#@][\w\p{L}][\w\p{L}-]*)/gu;
        var match;
        while ((match = regex.exec(cleaned)) !== null) {
            tags.push(match[1]);
        }
        return tags;
    }

    /**
     * @constructor
     * @param {Object} data - JSON からパースしたデータ
     */
    /**
     * 表示モードの値をそろえる: 'database'（と旧 'table'）→ 'database'、'mindmap' → 'mindmap'、それ以外・無し → 'outliner'。
     * 旧 'gantt'（1.4.3-rc.13・rc.14 の 4 つ目のモード）は 'database'（ガントチャートはデータベースビューの右の欄 —
     * spec 20261210-1832 D1。表示の印 gantt.show は Model が読むときに付ける）。'table' と同じく読むときだけ受ける（ADRL-0140）
     */
    function normalizeViewMode(v) {
        if (v === 'database' || v === 'table' || v === 'gantt') { return 'database'; }
        if (v === 'mindmap') { return 'mindmap'; }
        return 'outliner';
    }

    // --- ガントチャート（spec 20261207-1301-outliner-gantt / 20261210-1832-gantt-in-database-view）の設定 ---
    //   { start: 列 id, end: 列 id, assignee: 列 id | null（「なし」を選んだ）, scale: 'week' | 'month', show: true }。どれも省略できる。
    //   show = データベースビューの右にガントチャートの欄を出す（.out ごとに覚える。出さないときは書かない）。
    //   scale の既定 'day' は書かない。知らないキー（次の版が足したもの）は捨てずに残す（L-20261203-old-version-drops-unknown-kind）。
    //   知っているキーに知らない値（次の版の目盛り 'quarter' 等の文字）が入っていても残す（描くときだけ日として扱う — 同じ失敗）。
    function normalizeGanttSettings(s) {
        var out = {};
        if (!s || typeof s !== 'object' || Array.isArray(s)) { return out; }
        for (var k in s) {
            if (!Object.prototype.hasOwnProperty.call(s, k)) { continue; }
            var v = s[k];
            if (k === 'start' || k === 'end') {
                if (typeof v === 'string' && v) { out[k] = v; }
            } else if (k === 'assignee') {
                if ((typeof v === 'string' && v) || v === null) { out[k] = v; }
            } else if (k === 'scale') {
                if (typeof v === 'string' && v && v !== 'day') { out[k] = v; }
            } else if (k === 'show') {
                // 出さない（false・無し）は書かない。true 以外の値（次の版の形）は残すが、出すのは true のときだけ
                if (v !== false && v !== undefined && v !== null) { out[k] = JSON.parse(JSON.stringify(v)); }
            } else if (v !== undefined) {
                out[k] = JSON.parse(JSON.stringify(v));
            }
        }
        return out;
    }

    // --- ガントチャートの日付の計算（spec 20261207-1301 / 20261210-1832 / 20261211-1109-gantt-parent-frame） ---
    //   画面（outliner-gantt.js・outliner.js の表の日付のセル）と MCP（outdoc.ts — serialize を通る）が使う正典。写しを作らない
    //   （L-20261027-mcp-mirror-drift）。DOM を使わない。日の番号 = 1970-01-01 からの日数（UTC）。
    //   開始日・終了日は Database Mode の列（model.gantt.start / end が指す Date / Date & Time の列）の値。
    //   親（子を持つノード）は「自動（子に合わせる）」か「独立」（D1）:
    //     node.gantt.auto === true → 自動 / 印が無く、開始日・終了日のセルの両方に値がある → 独立 / それ以外 → 自動
    //     （逆さ・読めない形の値でも独立 — 保存の書き直しで黙って消さない。そういう枠は描けないのでバーは出さない）
    //   バー（computeSpans の spans[id]）:
    //     葉:       { start, end, summary: false }（自分の日付。片方だけ・逆さ・読めない日付はバーなし = null）
    //     自動の親: { start, end, summary: true }（子の最初〜最後。独立の子は「枠と、その中の子の範囲」の両方を数える。
    //               折りたたんだ・絞り込みで隠れた子も数える。子に日付が無ければ null）
    //     独立の親: { start, end, summary: true, independent: true, childSpan: { start, end } | null }（start / end = 枠 =
    //               自分の日付。childSpan = 子の最初〜最後 — 枠からのはみ出しを知らせる。子に日付が無ければ null。
    //               枠が逆さ・読めない形なら null — 葉の逆さの日付と同じ）
    var GanttCore = (function () {
        var DAY_MS = 86400000;
        function hasOwn(o, k) { return !!o && Object.prototype.hasOwnProperty.call(o, k); }
        /** id → 値 の表（'constructor' のような id でも Object.prototype の値に当たらない） */
        function dict() { return Object.create(null); }
        function nodeOf(model, id) { return (model && typeof id === 'string' && hasOwn(model.nodes, id)) ? model.nodes[id] : null; }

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
        /** 列に書く値（Date は YYYY-MM-DD、Date & Time は今の時刻を残す — 無ければ 00:00） */
        function valueForColumn(col, day, old) {
            var s = formatDay(day);
            if (!col || col.type !== 'datetime') { return s; }
            var m = (typeof old === 'string') ? /T(\d{2}:\d{2})/.exec(old) : null;
            return s + 'T' + (m ? m[1] : '00:00');
        }

        function columnById(model, id) {
            if (!id || !model || !Array.isArray(model.columns)) { return null; }
            for (var i = 0; i < model.columns.length; i++) {
                if (model.columns[i] && model.columns[i].id === id) { return model.columns[i]; }
            }
            return null;
        }
        function isDateColumn(c) { return !!c && (c.type === 'date' || c.type === 'datetime'); }
        function isAssigneeColumn(c) { return !!c && c.type === 'multiselect'; }
        /** model.gantt が指す列（書いてある割り当てだけ。無い・形が合わない列は null。開始と終了に同じ列は使わない） */
        function resolveColumns(model) {
            var g = (model && model.gantt && typeof model.gantt === 'object' && !Array.isArray(model.gantt)) ? model.gantt : {};
            var start = columnById(model, g.start);
            var end = columnById(model, g.end);
            var assignee = columnById(model, g.assignee);
            start = isDateColumn(start) ? start : null;
            end = (isDateColumn(end) && end !== start) ? end : null;
            return { start: start, end: end, assignee: isAssigneeColumn(assignee) ? assignee : null };
        }

        /** ノード自身の開始日・終了日（両方そろって開始 ≤ 終了のときだけ。片方だけ・逆はバーを出さない） */
        function ownDates(node, cols) {
            if (!node || !cols || !cols.start || !cols.end) { return null; }
            var cv = (node.columnValues && typeof node.columnValues === 'object') ? node.columnValues : {};
            var s = parseDay(hasOwn(cv, cols.start.id) ? cv[cols.start.id] : null);
            var e = parseDay(hasOwn(cv, cols.end.id) ? cv[cols.end.id] : null);
            if (s === null || e === null || s > e) { return null; }
            return { start: s, end: e };
        }
        /** id → 自分の日付（ownDates があるノードだけ） */
        function collectOwnDates(model, cols) {
            var out = dict();
            for (var id in model.nodes) {
                if (!hasOwn(model.nodes, id)) { continue; }
                var d = ownDates(model.nodes[id], cols);
                if (d) { out[id] = d; }
            }
            return out;
        }

        /** 自動の印（node.gantt.auto === true — 自動のときだけ書く） */
        function isAutoMarked(node) {
            var g = node && node.gantt;
            return !!(g && typeof g === 'object' && !Array.isArray(g) && g.auto === true);
        }
        /** 印を付ける・外す（node.gantt のほかのキー — deps・次の版のキー — は残す。空になれば node.gantt ごと消す）。変えたら true */
        function setAutoMark(node, on) {
            if (!node) { return false; }
            var g = node.gantt;
            var ok = !!(g && typeof g === 'object' && !Array.isArray(g));
            if (on) {
                if (ok && g.auto === true) { return false; }
                if (!ok) { node.gantt = g = {}; }
                g.auto = true;
                return true;
            }
            if (!ok || !hasOwn(g, 'auto')) { return false; }
            delete g.auto;
            if (Object.keys(g).length === 0) { delete node.gantt; }
            return true;
        }
        /** 子（今ある子ノード）がいるか */
        function hasKids(model, id) {
            var n = nodeOf(model, id);
            var kids = (n && Array.isArray(n.children)) ? n.children : [];
            for (var i = 0; i < kids.length; i++) {
                if (typeof kids[i] === 'string' && kids[i] !== id && hasOwn(model.nodes, kids[i])) { return true; }
            }
            return false;
        }
        /** その列のセルに値が入っているか（空・空白だけ・null は無い。逆さ・読めない形の日付も「ある」） */
        function hasCellValue(node, col) {
            var cv = (node && col && node.columnValues && typeof node.columnValues === 'object') ? node.columnValues : null;
            if (!cv || !hasOwn(cv, col.id)) { return false; }
            var v = cv[col.id];
            if (v === null || v === undefined) { return false; }
            return (typeof v === 'string') ? v.trim() !== '' : true;
        }
        /**
         * 親（子を持つノード）の状態（D1）: id → 'auto' | 'independent'（子のいないノードは入れない）。
         * 独立 = 印が無く、開始日・終了日のセルの両方に値がある（D1「両方あれば独立」— 先に引いた大日程・これまで隠れていた値を守る。
         * 逆さ・読めない形の値でも独立にし、保存の書き直しで子の最初〜最後に変えない）。印は自分の日付より強い（自動の親は保存のたびに
         * 子の最初〜最後を書くので、印が無いと次に開いたとき独立に見える）。
         * dates = collectOwnDates（読める自分の日付。操作の下見で枠を決めた親も独立に数える）、cols = 開始日・終了日の列（省略 =
         * model.gantt の割り当て — resolveColumns。ガントチャートは描くのに使う列を渡す）
         */
        function parentModes(model, dates, cols) {
            cols = cols || resolveColumns(model);
            var modes = dict();
            for (var id in model.nodes) {
                if (!hasOwn(model.nodes, id) || !hasKids(model, id)) { continue; }
                var n = model.nodes[id];
                var own = hasOwn(dates, id) || (hasCellValue(n, cols.start) && hasCellValue(n, cols.end));
                modes[id] = (!isAutoMarked(n) && own) ? 'independent' : 'auto';
            }
            return modes;
        }
        /** 祖先の範囲に数える所（独立の親は枠と、その中の子の範囲の両方 — D4。それ以外はバー） */
        function extentOf(sp) {
            if (!sp) { return null; }
            var c = sp.childSpan;
            if (!c) { return sp; }
            return { start: Math.min(sp.start, c.start), end: Math.max(sp.end, c.end) };
        }
        /** 1 つのノードのバーを、子のバー（spans — もう計算してある）から決める（computeSpans・updateSpansUp の 1 歩） */
        function spanOf(model, spans, dates, modes, id) {
            var n = nodeOf(model, id);
            if (!n) { return null; }
            var kids = Array.isArray(n.children) ? n.children : [];
            var lo = null, hi = null, any = false;
            for (var i = 0; i < kids.length; i++) {
                var k = kids[i];
                if (typeof k !== 'string' || k === id || !hasOwn(model.nodes, k)) { continue; }
                any = true;
                var x = extentOf(hasOwn(spans, k) ? spans[k] : null);
                if (!x) { continue; }
                if (lo === null || x.start < lo) { lo = x.start; }
                if (hi === null || x.end > hi) { hi = x.end; }
            }
            var own = hasOwn(dates, id) ? dates[id] : null;
            if (!any) { return own ? { start: own.start, end: own.end, summary: false } : null; }
            var mode = (modes && hasOwn(modes, id)) ? modes[id] : ((!isAutoMarked(n) && own) ? 'independent' : 'auto');
            if (mode === 'independent') {
                // 独立の親の枠 = 自分の日付。逆さ・読めない形の枠は描けない（バーなし — 葉の逆さの日付と同じ。値はそのまま守る）
                return own ? { start: own.start, end: own.end, summary: true, independent: true, childSpan: lo !== null ? { start: lo, end: hi } : null } : null;
            }
            return lo !== null ? { start: lo, end: hi, summary: true } : null;
        }
        /**
         * id → バー（上の決まり）。dates = 自分の日付（操作中は下見の日付）、modes = parentModes（省略 = model と dates から）。
         * 子から親の順にたどる（深い木 — 何万段の鎖 — でもあふれないように、再帰でなく手で積む。保存の道も通る — applyAutoParents）
         */
        function computeSpans(model, dates, modes) {
            modes = modes || parentModes(model, dates);
            var spans = dict();
            var state = dict();   // id → 1 = 子をたどっている途中（親子の輪はそこで止める）/ 2 = 済み
            for (var root in model.nodes) {
                if (!hasOwn(model.nodes, root) || state[root] || !nodeOf(model, root)) { continue; }
                var stack = [root], pos = [0];
                state[root] = 1;
                while (stack.length) {
                    var top = stack.length - 1;
                    var id = stack[top];
                    var n = model.nodes[id];
                    var kids = Array.isArray(n.children) ? n.children : [];
                    var p = pos[top];
                    if (p < kids.length) {
                        pos[top] = p + 1;
                        var k = kids[p];
                        if (typeof k === 'string' && k !== id && !state[k] && nodeOf(model, k)) {
                            state[k] = 1;
                            stack.push(k);
                            pos.push(0);
                        }
                        continue;
                    }
                    stack.pop();
                    pos.pop();
                    state[id] = 2;
                    spans[id] = spanOf(model, spans, dates, modes, id);
                }
            }
            return spans;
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
        /** x の日付を変えたあと、x と祖先のバーを子から計算し直す（computeSpans と同じ 1 歩 — spanOf）。祖先の数 × 子の数だけ */
        function updateSpansUp(model, spans, dates, x, modes) {
            var chain = ancestorsOrSelf(model, x);
            for (var i = 0; i < chain.length; i++) { spans[chain[i]] = spanOf(model, spans, dates, modes, chain[i]); }
        }

        function writeDay(node, col, day) {
            if (!node.columnValues || typeof node.columnValues !== 'object' || Array.isArray(node.columnValues)) { node.columnValues = {}; }
            var cv = node.columnValues;
            var old = hasOwn(cv, col.id) ? cv[col.id] : undefined;
            var v = valueForColumn(col, day, old);
            if (old === v) { return false; }
            cv[col.id] = v;
            return true;
        }
        function clearDay(node, col) {
            var cv = node.columnValues;
            if (!cv || typeof cv !== 'object' || !hasOwn(cv, col.id) || cv[col.id] === '' || cv[col.id] === null || cv[col.id] === undefined) { return false; }
            cv[col.id] = '';
            return true;
        }
        /**
         * 保存のときに自動の親の日付を子から書き直す（D1。serialize が呼ぶ — 画面の保存・undo の snapshot・MCP の outdoc.ts が同じ道）:
         *  - 自動の親で子の範囲がある: 印（gantt.auto = true）と、開始日・終了日に子の最初〜最後
         *  - 印のある親で子に日付が無い: 開始日・終了日を空に（印は残す — 自動のまま）
         *  - 印があるのに子がいない（子を全部消した・外へ移した）: 印を外す（日付はそのまま = 最後の日付が自分の日付）
         *  - 独立の親（逆さ・読めない形の枠も — 値を守る）・葉・印の無い自動の親で子に日付が無いもの（片方だけの日付）: 触らない
         * ガントチャートの開始日・終了日の列（model.gantt.start / end が今ある Date の列）が無い .out は何もしない（欄を隠していても、
         * 割り当てがあれば書き直す — D1）。何度回しても同じ（自動の親の値は子だけから決まる）。model を書き換え、変えたら true
         */
        function applyAutoParents(model) {
            if (!model || !model.nodes || !model.gantt) { return false; }
            var cols = resolveColumns(model);
            if (!cols.start || !cols.end) { return false; }
            var dates = collectOwnDates(model, cols);
            var modes = parentModes(model, dates, cols);
            var spans = computeSpans(model, dates, modes);
            var changed = false;
            for (var id in model.nodes) {
                if (!hasOwn(model.nodes, id)) { continue; }
                var n = model.nodes[id];
                if (!n || typeof n !== 'object') { continue; }
                if (!hasOwn(modes, id)) {
                    if (isAutoMarked(n) && setAutoMark(n, false)) { changed = true; }
                    continue;
                }
                if (modes[id] !== 'auto') { continue; }
                var sp = spans[id];
                if (sp) {
                    if (setAutoMark(n, true)) { changed = true; }
                    if (writeDay(n, cols.start, sp.start)) { changed = true; }
                    if (writeDay(n, cols.end, sp.end)) { changed = true; }
                } else if (isAutoMarked(n)) {
                    if (clearDay(n, cols.start)) { changed = true; }
                    if (clearDay(n, cols.end)) { changed = true; }
                }
            }
            return changed;
        }

        /**
         * 表のセル・MCP（fractal_get）が親の日付を出すための計算（1 回分 — 列・親の状態・バー。呼ぶ側が持ち回す）。
         * ガントの開始日・終了日の列の割り当てが無ければ cols = null
         */
        function viewOf(model) {
            var cols = resolveColumns(model);
            if (!cols.start || !cols.end) { return { cols: null, modes: dict(), spans: dict() }; }
            var dates = collectOwnDates(model, cols);
            var modes = parentModes(model, dates, cols);
            return { cols: cols, modes: modes, spans: computeSpans(model, dates, modes) };
        }
        /**
         * 親の開始日・終了日として出す値（D1 — 表の日付のセル・MCP の fractal_get が同じものを出す。保存の前でも保存と同じ値）:
         * 自動の親 = 子の最初〜最後（computed: true。子に日付が無く印があれば空）・独立の親 = 自分の値（mode: 'independent'）。
         * 子のいないノード・印の無い自動の親で子に日付が無いもの（保存しても変えない）・ガントの列が無いときは null（自分の値のまま）
         * view = viewOf(model)
         */
        function parentDates(model, view, id) {
            if (!view || !view.cols || !hasOwn(view.modes, id)) { return null; }
            var n = nodeOf(model, id);
            var cv = (n && n.columnValues && typeof n.columnValues === 'object') ? n.columnValues : {};
            var own = function (col) {
                var x = hasOwn(cv, col.id) ? cv[col.id] : '';
                return (typeof x === 'string') ? x : ((x === null || x === undefined) ? '' : String(x));
            };
            var s = own(view.cols.start), e = own(view.cols.end);
            if (view.modes[id] === 'independent') { return { start: s, end: e, mode: 'independent', computed: false }; }
            var sp = view.spans[id];
            if (sp) {
                return { start: valueForColumn(view.cols.start, sp.start, s), end: valueForColumn(view.cols.end, sp.end, e), mode: 'auto', computed: true };
            }
            if (isAutoMarked(n)) { return { start: '', end: '', mode: 'auto', computed: true }; }
            return null;
        }

        /** nodes（id → ノード）の id のノードに、その nodes にある子がいるか */
        function hasKidsIn(nodes, id) { return hasKids({ nodes: nodes }, id); }
        /**
         * 3-way の合成のあと（src/shared/external-merge.js の mergeOutData が最後に呼ぶ — 画面の外の変更の取り込み・host の保存の前の
         * 照合・S3 の同期が同じ道）: 保存の書き直しで入った値（自動の親の日付・子がいなくなって外した印 — D1）を、ユーザーの編集と同じに
         * 扱わない。ours・theirs の片方だけが印（gantt.auto）を持つノードで、合成結果に印が無いもの（片方が印を外した）:
         *  - 外した側でそのノードに子がいなかった（子がいないので外した）のに、合成結果には子がいる → 印を残す（自動のまま。日付は次の
         *    保存で子から）— 黙って独立（📌）にしない
         *  - それ以外（外した側が独立にした — 端のドラッグ・表で打った・「この日付で独立させる」）→ ガントの開始日・終了日の列の値は
         *    外した側の値（ユーザーが決めた枠。もう片方の保存の書き直しで入った子の最初〜最後は、衝突しても勝たない）
         * merged = 合成した .out のデータ（nodes・columns・gantt — 書き換える）、oursNodes / theirsNodes = 両側の nodes（id → ノード）。
         * ガントの列の割り当てが無い・印の食い違うノードが無ければ何もしない。変えたら true
         */
        function reconcileMerged(merged, oursNodes, theirsNodes) {
            if (!merged || !merged.nodes || typeof merged.nodes !== 'object') { return false; }
            oursNodes = (oursNodes && typeof oursNodes === 'object') ? oursNodes : {};
            theirsNodes = (theirsNodes && typeof theirsNodes === 'object') ? theirsNodes : {};
            var cols = resolveColumns(merged);
            if (!cols.start || !cols.end) { return false; }
            var changed = false;
            for (var id in merged.nodes) {
                if (!hasOwn(merged.nodes, id)) { continue; }
                var n = merged.nodes[id];
                var o = hasOwn(oursNodes, id) ? oursNodes[id] : null;
                var t = hasOwn(theirsNodes, id) ? theirsNodes[id] : null;
                if (!n || typeof n !== 'object' || !o || !t || isAutoMarked(o) === isAutoMarked(t) || isAutoMarked(n)) { continue; }
                var oursRemoved = !isAutoMarked(o);
                var side = oursRemoved ? o : t;
                if (!hasKidsIn(oursRemoved ? oursNodes : theirsNodes, id) && hasKids(merged, id)) {
                    if (setAutoMark(n, true)) { changed = true; }
                    continue;
                }
                var scv = (side.columnValues && typeof side.columnValues === 'object') ? side.columnValues : {};
                [cols.start, cols.end].forEach(function (col) {
                    var sv = hasOwn(scv, col.id) ? scv[col.id] : undefined;
                    var mcv = (n.columnValues && typeof n.columnValues === 'object' && !Array.isArray(n.columnValues)) ? n.columnValues : null;
                    var mv = (mcv && hasOwn(mcv, col.id)) ? mcv[col.id] : undefined;
                    if (JSON.stringify(sv) === JSON.stringify(mv)) { return; }
                    if (sv === undefined) { delete mcv[col.id]; }
                    else {
                        if (!mcv) { n.columnValues = mcv = {}; }
                        mcv[col.id] = JSON.parse(JSON.stringify(sv));
                    }
                    changed = true;
                });
            }
            return changed;
        }

        return {
            DAY_MS: DAY_MS,
            dayFromYMD: dayFromYMD,
            ymdOf: ymdOf,
            parseDay: parseDay,
            formatDay: formatDay,
            valueForColumn: valueForColumn,
            columnById: columnById,
            isDateColumn: isDateColumn,
            isAssigneeColumn: isAssigneeColumn,
            resolveColumns: resolveColumns,
            ownDates: ownDates,
            collectOwnDates: collectOwnDates,
            isAutoMarked: isAutoMarked,
            setAutoMark: setAutoMark,
            hasKids: hasKids,
            hasCellValue: hasCellValue,
            parentModes: parentModes,
            extentOf: extentOf,
            spanOf: spanOf,
            computeSpans: computeSpans,
            updateSpansUp: updateSpansUp,
            ancestorsOrSelf: ancestorsOrSelf,
            applyAutoParents: applyAutoParents,
            viewOf: viewOf,
            parentDates: parentDates,
            reconcileMerged: reconcileMerged
        };
    })();

    // --- Database Mode の列・セル・選択肢（spec 20261215-2351-mcp-database-gantt D1 / ADR-0022） ---
    //   画面（outliner.js の表 — 列の追加・名前・幅・並べ替え・隠す・消す、セルの値・消す・貼る、選択肢を作る・消す）と MCP（fractal_database）が
    //   同じ関数で model を変える正典。DOM を使わない。model = OutlinerModel（か同じ形の { columns, nodes }）。どの関数も model を直接書き換える。
    //   undo の snapshot など「変える直前にすること」は deps.beforeChange（変えるときだけ 1 回呼ぶ — 画面は saveSnapshot を渡す）。
    //   ガントの開始日・終了日の列の日付を書いたあとの「後ろのタスクを押す」は deps.pushAfterDateEdit（outliner-gantt.js の pushAfterDateEdit —
    //   このファイルはガントの欄より先に読むので、関数を渡してもらう）。列の形:
    //     { id, type: 'outliner' | 'text' | 'multiselect' | 'date' | 'datetime' | 'dblink', name, width, options?: [{ id, label, color }], hidden?（DB リンク列だけ） }
    //   セルの値（node.columnValues[列の id]）: text・date（YYYY-MM-DD）・datetime（YYYY-MM-DDTHH:MM）は文字、multiselect は選択肢の id の並び
    var DatabaseCore = (function () {
        var DEFAULT_OUTLINER_COL_WIDTH = 320;
        var DEFAULT_OTHER_COL_WIDTH = 200;
        var MIN_COLUMN_WIDTH = 120;
        var OUTLINE_COLUMN_ID = 'col_outliner';
        /** 「列を追加」で選べる種類（DB リンクはつながりを作る別の道 — outline-relations） */
        var ADDABLE_TYPES = ['text', 'multiselect', 'date', 'datetime'];
        /** 選択肢の色（作った順に回す — 画面の chip の色 outliner-chip-color-*） */
        var OPTION_PALETTE = ['red', 'orange', 'yellow', 'green', 'blue', 'purple', 'pink', 'zinc'];

        function hasOwn(o, k) { return !!o && Object.prototype.hasOwnProperty.call(o, k); }
        function nodeOf(model, id) { return (model && typeof id === 'string' && model.nodes && hasOwn(model.nodes, id)) ? model.nodes[id] : null; }
        function before(deps) { if (deps && typeof deps.beforeChange === 'function') { deps.beforeChange(); } }
        function columnById(model, colId) {
            var cols = (model && Array.isArray(model.columns)) ? model.columns : [];
            for (var i = 0; i < cols.length; i++) { if (cols[i] && cols[i].id === colId) { return cols[i]; } }
            return null;
        }
        function columnIndexOf(model, colId) {
            var cols = (model && Array.isArray(model.columns)) ? model.columns : [];
            for (var i = 0; i < cols.length; i++) { if (cols[i] && cols[i].id === colId) { return i; } }
            return -1;
        }
        function newColumnId() { return 'col_' + Math.random().toString(36).slice(2, 10); }
        function newOptionId() { return 'opt_' + Math.random().toString(36).slice(2, 10); }

        // ── 列 ──

        /** 列定義が空でも outline の列だけはいつもある・いつも先頭・幅は最小 120（足りなければ既定の幅）。表を描くたび・列を足したあと */
        function ensureColumnsForTable(model) {
            if (!model.columns || !Array.isArray(model.columns) || model.columns.length === 0) {
                model.columns = [{ id: OUTLINE_COLUMN_ID, type: 'outliner', name: 'Outline', width: DEFAULT_OUTLINER_COL_WIDTH }];
            }
            var hasOutliner = model.columns.some(function (c) { return c.type === 'outliner'; });
            if (!hasOutliner) {
                model.columns.unshift({ id: OUTLINE_COLUMN_ID, type: 'outliner', name: 'Outline', width: DEFAULT_OUTLINER_COL_WIDTH });
            }
            model.columns.sort(function (a, b) {
                if (a.type === 'outliner' && b.type !== 'outliner') return -1;
                if (a.type !== 'outliner' && b.type === 'outliner') return 1;
                return 0;
            });
            for (var i = 0; i < model.columns.length; i++) {
                var col = model.columns[i];
                if (typeof col.width !== 'number' || col.width < MIN_COLUMN_WIDTH) {
                    col.width = (col.type === 'outliner') ? DEFAULT_OUTLINER_COL_WIDTH : DEFAULT_OTHER_COL_WIDTH;
                }
            }
        }

        /** 隠した列か（表に描かない）。隠せるのは DB リンク列だけ（spec 20261211-1033 D3） */
        function isHiddenColumn(c) { return !!c && c.type === 'dblink' && !!c.hidden; }
        /** 表に描く列（隠した列を除く — 列の並び・幅・セルの隣はこの並びで数える） */
        function visibleColumns(model) {
            var cols = (model && model.columns) || [];
            var out = [];
            for (var i = 0; i < cols.length; i++) { if (!isHiddenColumn(cols[i])) { out.push(cols[i]); } }
            return out;
        }

        /**
         * 「列を追加」（DB リンク以外）: { id: 'col_…', type, name, width: 200, options: []（選択肢の列だけ）} を insertAtIndex（0〜列の数）に、
         * 無ければ末尾に足し、outline の列を先頭にそろえる（ensureColumnsForTable）。spec = { type, name, insertAtIndex?, id? }。足した列を返す
         */
        function addColumn(model, spec, deps) {
            spec = spec || {};
            var newCol = { id: spec.id || newColumnId(), type: spec.type, name: spec.name, width: DEFAULT_OTHER_COL_WIDTH };
            if (spec.type === 'multiselect') { newCol.options = []; }
            before(deps);
            model.columns = (model.columns || []).slice();
            var at = (typeof spec.insertAtIndex === 'number') ? spec.insertAtIndex : -1;
            if (at >= 0 && at <= model.columns.length) { model.columns.splice(at, 0, newCol); } else { model.columns.push(newCol); }
            ensureColumnsForTable(model);
            return newCol;
        }

        /**
         * 列をまとめて足す（DB リンク列 — つながりを作った・足し直す・ほかの画面から渡された。画面の dbRelAddColumns の model の所）。もうある id の列は
         * 足さない。atIndex（0〜列の数）か末尾。足した列（写し）を返す（無ければ []）
         */
        function insertColumns(model, cols, atIndex) {
            var list = (cols || []).filter(function (c) { return c && typeof c.id === 'string' && c.id && !columnById(model, c.id); });
            if (!list.length) { return []; }
            ensureColumnsForTable(model);
            model.columns = model.columns.slice();
            var at = (typeof atIndex === 'number' && atIndex >= 0 && atIndex <= model.columns.length) ? atIndex : model.columns.length;
            var added = [];
            for (var i = 0; i < list.length; i++) {
                var c = JSON.parse(JSON.stringify(list[i]));
                model.columns.splice(at + i, 0, c);
                added.push(c);
            }
            ensureColumnsForTable(model);
            return added;
        }

        /** 列の名前を変える（前後の空白を除く。空なら変えずに false — 画面の「Rename column」） */
        function renameColumn(model, colId, name, deps) {
            var col = columnById(model, colId);
            var v = String(name == null ? '' : name).trim();
            if (!col || !v) { return false; }
            before(deps);
            col.name = v;
            return true;
        }

        /** 列の幅（最小 120 — 画面の列の境目のドラッグ）。幅が変わったら true */
        function setColumnWidth(model, colId, width) {
            var col = columnById(model, colId);
            if (!col || typeof width !== 'number' || !isFinite(width)) { return false; }
            var w = Math.max(MIN_COLUMN_WIDTH, width);
            if (col.width === w) { return false; }
            col.width = w;
            return true;
        }

        /** 見出しの D&D で並べ替えられるか（outline の列は動かさない・outline の列には落とさない・自分には落とさない） */
        function canMoveColumn(model, srcId, destId) {
            var src = columnById(model, srcId), dest = columnById(model, destId);
            return !!(src && dest && srcId !== destId && src.type !== 'outliner' && dest.type !== 'outliner');
        }
        /**
         * 見出しの D&D（srcId の列を destId の列の所へ — 左から右へ落とすと dest の後ろ・右から左へ落とすと dest の前）。outline の列を先頭に
         * そろえる。動かしたら true
         */
        function moveColumn(model, srcId, destId, deps) {
            if (!canMoveColumn(model, srcId, destId)) { return false; }
            before(deps);
            var cols = model.columns;
            var srcIdx = columnIndexOf(model, srcId), destIdx = columnIndexOf(model, destId);
            var moved = cols.splice(srcIdx, 1)[0];
            cols.splice(destIdx, 0, moved);
            ensureColumnsForTable(model);
            return true;
        }

        /** 隠す / 出すを変えられるか（DB リンク列で、今と違うとき — D3） */
        function canSetColumnHidden(model, colId, hidden) {
            var col = columnById(model, colId);
            return !!(col && col.type === 'dblink' && !!col.hidden !== !!hidden);
        }
        /** DB リンク列を隠す・出す（hidden は欄が無い = 出す）。変えたら true */
        function setColumnHidden(model, colId, hidden, deps) {
            if (!canSetColumnHidden(model, colId, hidden)) { return false; }
            before(deps);
            var col = columnById(model, colId);
            if (hidden) { col.hidden = true; } else { delete col.hidden; }
            return true;
        }

        /**
         * ガントチャートの欄を出している間（ganttShown — 画面は今の表示、MCP は model.gantt.show）、欄が使っている開始日・終了日の列か
         * （消せない — spec 20261210-1832 D2。担当者の列はいつでも消せる。欄を隠せばふつうの列）
         */
        function isGanttProtectedColumn(model, colId, ganttShown) {
            if (!ganttShown) { return false; }
            var r = GanttCore.resolveColumns(model);
            return !!((r.start && r.start.id === colId) || (r.end && r.end.id === colId));
        }
        /** 列を消せるか（ある・outline の列でない・ガントの欄が使う開始日・終了日の列でない。opts.ganttShown = 欄を出しているか） */
        function canRemoveColumn(model, colId, opts) {
            var col = columnById(model, colId);
            return !!(col && col.type !== 'outliner' && !isGanttProtectedColumn(model, colId, !!(opts && opts.ganttShown)));
        }
        /** 列を消す（列の定義と、どのノードの値も — 1 回の操作）。消したら true（決まりは canRemoveColumn — 呼ぶ側が先に確かめる） */
        function removeColumn(model, colId, deps) {
            if (!columnById(model, colId)) { return false; }
            before(deps);
            model.columns = model.columns.filter(function (c) { return c.id !== colId; });
            for (var nid in model.nodes) {
                if (hasOwn(model.nodes, nid) && model.nodes[nid] && model.nodes[nid].columnValues) {
                    delete model.nodes[nid].columnValues[colId];
                }
            }
            return true;
        }
        /**
         * DB リンク列を消す（つながりごと消した列・ほかの画面から消された列 — 画面の dbRelRemoveColumns の model の所）。entries = [{ id, relation,
         * side? }] — 消すのはその id の DB リンク列で、つながり（と side）が合うものだけ（同じ id のほかの種類の列・別のつながりの列は残す）。
         * 列の値（columnValues）も消す。消した列の id → true の表を返す（無ければ空）
         */
        function removeRelationColumns(model, entries) {
            var want = Object.create(null);
            (entries || []).forEach(function (e) {
                if (e && typeof e.id === 'string' && e.id && typeof e.relation === 'string' && e.relation) { want[e.id] = e; }
            });
            var rm = Object.create(null);
            (model.columns || []).forEach(function (c) {
                var w = c ? want[c.id] : null;
                if (w && c.type === 'dblink' && c.relation === w.relation && (!w.side || c.side === w.side)) { rm[c.id] = true; }
            });
            var before0 = (model.columns || []).length;
            model.columns = (model.columns || []).filter(function (c) { return !(c && rm[c.id]); });
            if (model.columns.length !== before0) {
                for (var nid in model.nodes) {
                    var cv = hasOwn(model.nodes, nid) && model.nodes[nid] ? model.nodes[nid].columnValues : null;
                    if (cv) { for (var cid in rm) { if (hasOwn(cv, cid)) { delete cv[cid]; } } }
                }
            }
            return rm;
        }

        // ── セル ──

        /** node.columnValues[colId]（無ければ既定 — 選択肢・DB リンクは []、ほかは ''） */
        function getCellValue(model, nodeId, colId, colType) {
            var isArr = (colType === 'multiselect' || colType === 'dblink');
            var node = nodeOf(model, nodeId);
            if (!node || !node.columnValues) { return isArr ? [] : ''; }
            var v = node.columnValues[colId];
            if (v === undefined || v === null) { return isArr ? [] : ''; }
            return v;
        }
        /** node.columnValues[colId] に値を書く */
        function setCellValue(model, nodeId, colId, value) {
            var node = nodeOf(model, nodeId);
            if (!node) { return; }
            if (!node.columnValues) { node.columnValues = {}; }
            node.columnValues[colId] = value;
        }

        // ── 選択肢（タグ） ──

        function ensureColumnOptions(col) { if (!col.options) { col.options = []; } }
        /**
         * タグの形にそろえる: 頭に # / @ が無ければ # を付け、中の空白（全角も）は - に（検索は空白で語を分けるので、"#AWS Service" は
         * #AWS と Service の AND になって効かない）
         */
        function normalizeTagLabel(label) {
            var s = (label || '').trim();
            if (!s) { return s; }
            s = s.replace(/[\s　]+/g, '-');
            var first = s.charAt(0);
            if (first === '#' || first === '@') { return s; }
            return '#' + s;
        }
        /** 名前が同じ選択肢（タグの形にそろえて・大文字小文字を区別しない）。無ければ null */
        function findOptionByLabel(col, label) {
            ensureColumnOptions(col);
            var norm = normalizeTagLabel(label).toLowerCase();
            for (var i = 0; i < col.options.length; i++) {
                if (normalizeTagLabel(col.options[i].label).toLowerCase() === norm) { return col.options[i]; }
            }
            return null;
        }
        function findOptionById(col, optId) {
            var list = (col && Array.isArray(col.options)) ? col.options : [];
            for (var i = 0; i < list.length; i++) { if (list[i] && list[i].id === optId) { return list[i]; } }
            return null;
        }
        /** 選択肢を作る（同じ名前があればそれを返す）。色は作った順に OPTION_PALETTE を回す（今の選択肢の数 % 8） */
        function createOption(col, label) {
            ensureColumnOptions(col);
            var existing = findOptionByLabel(col, label);
            if (existing) { return existing; }
            var newOpt = { id: newOptionId(), label: normalizeTagLabel(label), color: OPTION_PALETTE[col.options.length % OPTION_PALETTE.length] };
            col.options.push(newOpt);
            return newOpt;
        }
        /** 選択肢を列から消し、どのセルの値からもその id を外す */
        function deleteOption(model, col, optId) {
            ensureColumnOptions(col);
            col.options = col.options.filter(function (o) { return o.id !== optId; });
            for (var nid in model.nodes) {
                var n = hasOwn(model.nodes, nid) ? model.nodes[nid] : null;
                if (n && n.columnValues && Array.isArray(n.columnValues[col.id])) {
                    n.columnValues[col.id] = n.columnValues[col.id].filter(function (id) { return id !== optId; });
                }
            }
        }
        /**
         * 選択肢の名前（タグの形にそろえる）・色（OPTION_PALETTE のどれか）を変える（MCP の update-option — 画面には名前・色を変える口が無い。
         * 形は作るときと同じ決まり）。{ ok: true, changed } / { ok: false, error: 'not-found' | 'empty' | 'duplicate' | 'color' }
         */
        function updateOption(col, optId, patch) {
            var opt = findOptionById(col, optId);
            if (!opt) { return { ok: false, error: 'not-found' }; }
            patch = patch || {};
            var label = null, color = null;
            if (patch.label !== undefined) {
                label = normalizeTagLabel(String(patch.label));
                if (!label) { return { ok: false, error: 'empty' }; }
                var same = findOptionByLabel(col, label);
                if (same && same !== opt) { return { ok: false, error: 'duplicate' }; }
            }
            if (patch.color !== undefined) {
                if (OPTION_PALETTE.indexOf(patch.color) < 0) { return { ok: false, error: 'color' }; }
                color = patch.color;
            }
            var changed = false;
            if (label !== null && opt.label !== label) { opt.label = label; changed = true; }
            if (color !== null && opt.color !== color) { opt.color = color; changed = true; }
            return { ok: true, changed: changed };
        }
        /** 選択肢のセルに貼った文字を語に分ける（空白・「,」「、」「，」で区切る — 空の語は捨てる）。画面の貼り付けと MCP の set-cell / assign の文字の値 */
        function splitOptionText(text) {
            var toks = String(text == null ? '' : text).split(/[\s,、，]+/);
            var out = [];
            for (var i = 0; i < toks.length; i++) { if (toks[i]) { out.push(toks[i]); } }
            return out;
        }
        /** 貼った文字 → 選択肢の id（splitOptionText の語を名前で今ある選択肢に合わせる。合わない語は捨てる。重複なし） */
        function optionIdsFromText(col, text) {
            var toks = splitOptionText(text);
            var ids = [];
            for (var i = 0; i < toks.length; i++) {
                var opt = findOptionByLabel(col, toks[i]);
                if (opt && ids.indexOf(opt.id) < 0) { ids.push(opt.id); }
            }
            return ids;
        }
        /** セルの選択肢の付け外し（一覧の項目を押す） */
        function toggleCellOption(model, nodeId, colId, optId) {
            var arr = (getCellValue(model, nodeId, colId, 'multiselect') || []).slice();
            var idx = arr.indexOf(optId);
            if (idx >= 0) { arr.splice(idx, 1); } else { arr.push(optId); }
            setCellValue(model, nodeId, colId, arr);
        }
        /** セルに選択肢を足す（もうあれば何もしない — 一覧の「+ Create」で作った選択肢）。足したら true */
        function addCellOption(model, nodeId, colId, optId) {
            var arr = (getCellValue(model, nodeId, colId, 'multiselect') || []).slice();
            if (arr.indexOf(optId) >= 0) { return false; }
            arr.push(optId);
            setCellValue(model, nodeId, colId, arr);
            return true;
        }
        /** セルから選択肢を外す（chip の ×）。外したら true */
        function removeCellOption(model, nodeId, colId, optId, deps) {
            var arr = (getCellValue(model, nodeId, colId, 'multiselect') || []).slice();
            var idx = arr.indexOf(optId);
            if (idx < 0) { return false; }
            before(deps);
            arr.splice(idx, 1);
            setCellValue(model, nodeId, colId, arr);
            return true;
        }

        // ── 日付のセルの文字 ──

        /** 全角の数字を半角に */
        function toHalfWidthDigits(s) {
            return String(s || '').replace(/[０-９]/g, function (ch) { return String.fromCharCode(ch.charCodeAt(0) - 0xFEE0); });
        }
        /**
         * 日付のセルの文字 → 保存する値（数字だけを読む: 年 4 桁・月 2 桁・日 2 桁・Date & Time は続けて時 2 桁・分 2 桁）。空なら ''、途中・
         * 正しくない日付（2 月 30 日・25 時）なら null（保存しない）。Date & Time で時刻が無ければ 00:00。値は YYYY-MM-DD / YYYY-MM-DDTHH:MM
         */
        function parseDateText(txt, isDateTime) {
            var dg = String(txt || '').replace(/[^0-9]/g, '');
            if (!dg) { return ''; }
            if (dg.length < 8) { return null; }
            var y = +dg.slice(0, 4), mo = +dg.slice(4, 6), d = +dg.slice(6, 8);
            if (y < 1 || mo < 1 || mo > 12 || d < 1) { return null; }
            var dim = new Date(y, mo, 0).getDate();
            if (d > dim) { return null; }
            var date = dg.slice(0, 4) + '-' + dg.slice(4, 6) + '-' + dg.slice(6, 8);
            if (!isDateTime) { return date; }
            if (dg.length === 8) { return date + 'T00:00'; }
            if (dg.length < 12) { return null; }
            var h = +dg.slice(8, 10), mi = +dg.slice(10, 12);
            if (h > 23 || mi > 59) { return null; }
            return date + 'T' + dg.slice(8, 10) + ':' + dg.slice(10, 12);
        }
        /** 貼った文字 → 日付の値（全角の数字も。数字の無い文字は読まない = null — 消さない） */
        function parseDatePaste(txt, isDateTime) {
            var s = toHalfWidthDigits(txt);
            if (!/[0-9]/.test(s)) { return null; }
            return parseDateText(s, isDateTime);
        }

        // ── ガントの開始日・終了日の列の親の日付（spec 20261211-1109-gantt-parent-frame D1 / D2 / D3） ──
        //    view = GanttCore.viewOf(model)（画面は描くたびに 1 回作って持ち回す — 日付を書いたら作り直す）

        /** その列がガントの開始日（'start'）・終了日（'end'）の列か（どちらでもなければ null） */
        function ganttDateRole(view, col) {
            if (!view || !view.cols || !col) { return null; }
            return (col.id === view.cols.start.id) ? 'start' : ((col.id === view.cols.end.id) ? 'end' : null);
        }
        /**
         * 親のガントの日付のセルに出す値: 自動の親 = 子の最初〜最後（auto: true）・独立の親 = 自分の値（開始日は pin: true）。ガントの列でない・
         * 親でない・印の無い自動の親で子に日付が無い（保存しても変えない）ときは null（自分の値をそのまま出す）
         */
        function ganttDateCellView(model, view, nodeId, col) {
            var which = ganttDateRole(view, col);
            var pd = which ? GanttCore.parentDates(model, view, nodeId) : null;
            if (!pd) { return null; }
            return { value: pd[which], auto: pd.mode === 'auto', pin: pd.mode === 'independent' && which === 'start' };
        }
        /** 親のガントの開始日・終了日のセルか（打っている途中は書かない — 確定してから独立にする） */
        function isGanttParentDateCell(view, nodeId, col) {
            return !!(ganttDateRole(view, col) && view.modes && hasOwn(view.modes, nodeId));
        }
        /**
         * 表で親の開始日・終了日を打った・選んだ・貼った（後ろを押す前 — D3）: その親を独立にする。印を外し、打った日付・もう片方は今の値（自動なら
         * 子から計算した値）のまま。逆さになるときは今の長さを保ってもう片方を動かす。空にした: 独立の親は自動に戻す（印を付け、開始日・終了日に
         * 子の最初〜最後。子に日付が無ければ空）。自動の親は何もしない（自分の値を出している — 印の無い自動の親で子に日付が無い — ならその値を
         * 消す）。ガントの列でない・親でなければ false（呼ぶ側がふつうに書く）
         */
        function writeGanttParentDate(model, view, node, col, value) {
            var C = GanttCore;
            var which = ganttDateRole(view, col);
            if (!which || !node || !hasOwn(view.modes, node.id)) { return false; }
            if (!value) {
                if (view.modes[node.id] === 'independent') {
                    var modes = Object.create(null);
                    for (var mk in view.modes) { modes[mk] = view.modes[mk]; }
                    modes[node.id] = 'auto';
                    var dates = C.collectOwnDates(model, view.cols);
                    delete dates[node.id];
                    var sp = C.computeSpans(model, dates, modes)[node.id];
                    C.setAutoMark(node, true);
                    [['start', view.cols.start], ['end', view.cols.end]].forEach(function (rc) {
                        var old = getCellValue(model, node.id, rc[1].id, rc[1].type) || '';
                        var nv = sp ? C.valueForColumn(rc[1], sp[rc[0]], old) : '';
                        if (nv !== old) { setCellValue(model, node.id, rc[1].id, nv); }
                    });
                } else if (!ganttDateCellView(model, view, node.id, col)) {
                    setCellValue(model, node.id, col.id, '');
                }
                return true;
            }
            var otherCol = (which === 'start') ? view.cols.end : view.cols.start;
            var curView = ganttDateCellView(model, view, node.id, col);
            var cur = curView ? curView.value : (getCellValue(model, node.id, col.id, col.type) || '');
            var otherView = ganttDateCellView(model, view, node.id, otherCol);
            var otherVal = otherView ? otherView.value : (getCellValue(model, node.id, otherCol.id, otherCol.type) || '');
            var mine = C.parseDay(value), other = C.parseDay(otherVal);
            if (mine !== null && other !== null && (which === 'start' ? mine > other : mine < other)) {
                var a = C.parseDay(cur);
                var len = (a !== null) ? Math.abs(other - a) : 0;
                otherVal = C.valueForColumn(otherCol, (which === 'start') ? mine + len : mine - len, otherVal);
            }
            C.setAutoMark(node, false);
            setCellValue(model, node.id, col.id, value);
            if (otherVal !== (getCellValue(model, node.id, otherCol.id, otherCol.type) || '')) { setCellValue(model, node.id, otherCol.id, otherVal); }
            return true;
        }

        // ── セルを書く・空にする（表の打つ・選ぶ・貼る・Delete と MCP の set-cell / clear-cell — outline の列・DB リンク列は別の道） ──

        /** 表のそのセルに出ている値（日付は親の日付 — ganttDateCellView — を出す。ほかは保存した値） */
        function shownCellValue(model, view, nodeId, col) {
            if (col.type === 'date' || col.type === 'datetime') {
                var gv = ganttDateCellView(model, view, nodeId, col);
                return gv ? gv.value : (getCellValue(model, nodeId, col.id, col.type) || '');
            }
            return getCellValue(model, nodeId, col.id, col.type);
        }
        function sameCellValue(a, b) {
            if (Array.isArray(a) || Array.isArray(b)) { return JSON.stringify(a || []) === JSON.stringify(b || []); }
            return (a || '') === (b || '');
        }
        /**
         * セルに値を書く（文字・日付・選択肢の id の並び）。出ている値と同じなら何もしない。日付: ガントの開始日・終了日の列の親なら独立にし
         * （writeGanttParentDate）、書いたあと deps.pushAfterDateEdit で後ろのタスクを押す（画面の日付のセルの確定・貼り付けと同じ）。
         * deps = { view（GanttCore.viewOf — 省略 = 作る）, pushAfterDateEdit, beforeChange }。
         * { changed, pushed: pushAfterDateEdit の返り値（日付の列で押す関数を渡したときだけ）| null }
         */
        function writeCell(model, nodeId, colId, value, deps) {
            deps = deps || {};
            var col = columnById(model, colId);
            var node = nodeOf(model, nodeId);
            if (!col || !node || col.type === 'outliner' || col.type === 'dblink') { return { changed: false, pushed: null }; }
            var isDate = (col.type === 'date' || col.type === 'datetime');
            var view = isDate ? (deps.view || GanttCore.viewOf(model)) : null;
            if (isDate && (value === null || value === undefined)) { return { changed: false, pushed: null }; }
            if (sameCellValue(shownCellValue(model, view, nodeId, col), value)) { return { changed: false, pushed: null }; }
            before(deps);
            if (!isDate) {
                setCellValue(model, nodeId, colId, Array.isArray(value) ? value.slice() : value);
                return { changed: true, pushed: null };
            }
            if (!writeGanttParentDate(model, view, node, col, value)) { setCellValue(model, nodeId, colId, value); }
            var pushed = (typeof deps.pushAfterDateEdit === 'function') ? deps.pushAfterDateEdit(model, nodeId, colId) : null;
            return { changed: true, pushed: pushed };
        }
        /**
         * セルを空にする（Delete — 選択肢は []・ほかは ''）。空なら何もしない。日付: 自動の親のガントの日付（子から）は消すものが無い（何もしない）・
         * 独立の親のガントの日付を消すと自動に戻す（子に合わせる — writeGanttParentDate）、そのときは後ろのタスクも押す（deps.pushAfterDateEdit）。
         * deps は writeCell と同じ。{ changed, pushed, viaParent（親の日付の決まりで書いた）}
         */
        function clearCell(model, nodeId, colId, deps) {
            deps = deps || {};
            var col = columnById(model, colId);
            var node = nodeOf(model, nodeId);
            var none = { changed: false, pushed: null, viaParent: false };
            if (!col || !node || col.type === 'outliner' || col.type === 'dblink') { return none; }
            var isDate = (col.type === 'date' || col.type === 'datetime');
            var view = isDate ? (deps.view || GanttCore.viewOf(model)) : null;
            var gcv = isDate ? ganttDateCellView(model, view, nodeId, col) : null;
            if (gcv && gcv.auto) { return none; }
            var cur = getCellValue(model, nodeId, colId, col.type);
            var isArr = (col.type === 'multiselect');
            if (isArr ? !(cur && cur.length) : !cur) { return none; }
            before(deps);
            if (isDate && writeGanttParentDate(model, view, node, col, '')) {
                var pushed = (typeof deps.pushAfterDateEdit === 'function') ? deps.pushAfterDateEdit(model, nodeId, colId) : null;
                return { changed: true, pushed: pushed, viaParent: true };
            }
            setCellValue(model, nodeId, colId, isArr ? [] : '');
            return { changed: true, pushed: null, viaParent: false };
        }

        return {
            DEFAULT_OUTLINER_COL_WIDTH: DEFAULT_OUTLINER_COL_WIDTH,
            DEFAULT_OTHER_COL_WIDTH: DEFAULT_OTHER_COL_WIDTH,
            MIN_COLUMN_WIDTH: MIN_COLUMN_WIDTH,
            OUTLINE_COLUMN_ID: OUTLINE_COLUMN_ID,
            ADDABLE_TYPES: ADDABLE_TYPES,
            OPTION_PALETTE: OPTION_PALETTE,
            columnById: columnById,
            columnIndexOf: columnIndexOf,
            newColumnId: newColumnId,
            newOptionId: newOptionId,
            ensureColumnsForTable: ensureColumnsForTable,
            isHiddenColumn: isHiddenColumn,
            visibleColumns: visibleColumns,
            addColumn: addColumn,
            insertColumns: insertColumns,
            renameColumn: renameColumn,
            setColumnWidth: setColumnWidth,
            canMoveColumn: canMoveColumn,
            moveColumn: moveColumn,
            canSetColumnHidden: canSetColumnHidden,
            setColumnHidden: setColumnHidden,
            isGanttProtectedColumn: isGanttProtectedColumn,
            canRemoveColumn: canRemoveColumn,
            removeColumn: removeColumn,
            removeRelationColumns: removeRelationColumns,
            getCellValue: getCellValue,
            setCellValue: setCellValue,
            ensureColumnOptions: ensureColumnOptions,
            normalizeTagLabel: normalizeTagLabel,
            findOptionByLabel: findOptionByLabel,
            findOptionById: findOptionById,
            createOption: createOption,
            deleteOption: deleteOption,
            updateOption: updateOption,
            splitOptionText: splitOptionText,
            optionIdsFromText: optionIdsFromText,
            toggleCellOption: toggleCellOption,
            addCellOption: addCellOption,
            removeCellOption: removeCellOption,
            toHalfWidthDigits: toHalfWidthDigits,
            parseDateText: parseDateText,
            parseDatePaste: parseDatePaste,
            ganttDateRole: ganttDateRole,
            ganttDateCellView: ganttDateCellView,
            isGanttParentDateCell: isGanttParentDateCell,
            writeGanttParentDate: writeGanttParentDate,
            shownCellValue: shownCellValue,
            writeCell: writeCell,
            clearCell: clearCell
        };
    })();

    function Model(data) {
        data = data || {};
        this.version = data.version || 1;
        this.title = (data.title !== undefined) ? data.title : '';
        this.rootIds = data.rootIds || [];
        this.nodes = {};
        // Phase F2: table editor 列定義 (存在時のみ反映)
        this.columns = (data.columns && Array.isArray(data.columns)) ? data.columns.slice() : [];
        // タスクモード: ルート node に自動 checkbox 付与 + 完了タスク filter
        this.taskMode = !!data.taskMode;
        // taskScope: タスクモードで checkbox を付与する範囲。
        //   'top' = トップレベル(root)のみ / 'all' = 全 node。
        //   不正値・欠落は 'top' (旧 .out 後方互換・NFR-TS-02)。
        this.taskScope = (data.taskScope === 'all') ? 'all' : 'top';
        // タスクモード時のフィルタ: 'active' (未完了のみ) | 'all'
        // デフォルトは 'all' (フィルタなし)。taskMode 有効化で 'active' に切替。
        this.taskFilter = (data.taskFilter === 'active') ? 'active' : 'all';

        // Mindmap Mode (sprint 20260701-122355): 表示モード + mindmap 設定。
        //   viewMode: 'outliner' | 'database' | 'mindmap'（画面の呼び方 Outliner / Database / Mindmap と同じ）。無ければ 'outliner'。
        //   1.4.2-rc.4 より前は Database を 'table' と保存していた — 読むときは 'database' にそろえ、書くときは 'database'。
        //   mindmap : MindmapSettings (mindmap-model.js の defaultMindmapSettings)。
        // どちらも全 optional。旧ファイルを壊さず、全デフォルト時は serialize で省略する。
        this.viewMode = normalizeViewMode(data.viewMode);
        this.mindmap = normalizeMindmapSettings(data.mindmap);
        // ガントチャート: 列の割り当て・目盛り・欄を出すか（無ければ {} = 欄を出したときに列を足して決める）
        this.gantt = normalizeGanttSettings(data.gantt);
        // rc.13・rc.14 の viewMode 'gantt' は「データベースビュー + ガントチャートの欄」として開く（保存すると database + show になる。
        // 日付・依存関係・列の割り当てはそのまま — spec 20261210-1832 D1）
        if (data.viewMode === 'gantt') { this.gantt.show = true; }

        // nodes のマップ化
        if (data.nodes) {
            if (Array.isArray(data.nodes)) {
                // 旧形式: 配列
                for (var i = 0; i < data.nodes.length; i++) {
                    var n = data.nodes[i];
                    this.nodes[n.id] = n;
                }
            } else {
                // 新形式: オブジェクトマップ
                for (var id in data.nodes) {
                    if (data.nodes.hasOwnProperty(id)) {
                        this.nodes[id] = data.nodes[id];
                    }
                }
            }
        }

        // 各ノードの children が未設定の場合のフォールバック
        this._ensureChildren();
    }

    Model.prototype._ensureChildren = function() {
        // subtext デフォルト設定 + 旧形式データ検出
        for (var id in this.nodes) {
            if (!this.nodes[id].children) {
                console.error('[OutlinerModel] 旧形式データ検出: ノード ' + id + ' に children プロパティがありません。データ形式が古いためサポートされません。');
                this.nodes[id].children = [];
            }
            if (this.nodes[id].subtext === undefined) {
                this.nodes[id].subtext = '';
            }
            if (!this.nodes[id].images) {
                this.nodes[id].images = [];
            }
            // tags は text から常に再計算する（text が単一真実）。
            // 保存値頼みだと、tags フィールドを持たない旧 .out や外部編集で
            // stale になった node の #tag がサジェスト/検索に出ない
            // （TASK-03: 未編集 node のタグ欠落バグの修正）。
            this.nodes[id].tags = parseTags(this.nodes[id].text || '');
        }
    };

    // --- CRUD ---

    Model.prototype.getNode = function(nodeId) {
        return this.nodes[nodeId] || null;
    };

    // FR-TH-05/06: pageId に紐づく page node を返す（無ければ null）。
    // sidepanel md の H1 編集 → 呼び出し元 node の text 反映で、
    // 「今開いている md（basename=pageId）が現 .out の node 由来か」の構造逆引きに使う（ADRL-0001）。
    Model.prototype.findNodeByPageId = function(pageId) {
        if (!pageId) { return null; }
        for (var id in this.nodes) {
            var n = this.nodes[id];
            if (n && n.isPage && n.pageId === pageId) { return n; }
        }
        return null;
    };

    Model.prototype.addNode = function(parentId, afterId, text) {
        var id = generateNodeId();
        text = text || '';
        var isRoot = (parentId === null || parentId === undefined);
        var node = {
            id: id,
            parentId: parentId || null,
            children: [],
            text: text,
            tags: parseTags(text),
            isPage: false,
            pageId: null,
            collapsed: false,
            // タスクモード ON のとき root node に自動 checkbox 付与 (子は付与しない)
            checked: (this.taskMode && (this.taskScope === 'all' || isRoot)) ? false : null,
            subtext: '',
            images: [],
            filePath: null
        };

        this.nodes[id] = node;

        if (parentId === null || parentId === undefined) {
            // ルートノード
            var idx = afterId ? this.rootIds.indexOf(afterId) + 1 : this.rootIds.length;
            if (idx < 0) { idx = this.rootIds.length; }
            this.rootIds.splice(idx, 0, id);
        } else {
            var parent = this.nodes[parentId];
            if (parent) {
                var cidx = afterId ? parent.children.indexOf(afterId) + 1 : parent.children.length;
                if (cidx < 0) { cidx = parent.children.length; }
                parent.children.splice(cidx, 0, id);
            }
        }

        return node;
    };

    /** 指定親の子リスト先頭にノードを追加 */
    Model.prototype.addNodeAtStart = function(parentId, text) {
        var id = generateNodeId();
        text = text || '';
        var isRoot = (parentId === null || parentId === undefined);
        var node = {
            id: id,
            parentId: parentId || null,
            children: [],
            text: text,
            tags: parseTags(text),
            isPage: false,
            pageId: null,
            collapsed: false,
            checked: (this.taskMode && (this.taskScope === 'all' || isRoot)) ? false : null,
            subtext: '',
            images: [],
            filePath: null
        };
        this.nodes[id] = node;
        if (parentId === null || parentId === undefined) {
            this.rootIds.unshift(id);
        } else {
            var parent = this.nodes[parentId];
            if (parent) {
                parent.children.unshift(id);
            }
        }
        return node;
    };

    /**
     * beforeId の直前（同じ index 位置）に新ノードを挿入する。
     * mindmap の「兄（上）を追加」用。beforeId が先頭なら先頭に入る。
     * beforeId が見つからなければ末尾に追加（フォールバック）。
     */
    Model.prototype.addNodeBefore = function(parentId, beforeId, text) {
        var id = generateNodeId();
        text = text || '';
        var isRoot = (parentId === null || parentId === undefined);
        var node = {
            id: id,
            parentId: parentId || null,
            children: [],
            text: text,
            tags: parseTags(text),
            isPage: false,
            pageId: null,
            collapsed: false,
            checked: (this.taskMode && (this.taskScope === 'all' || isRoot)) ? false : null,
            subtext: '',
            images: [],
            filePath: null
        };
        this.nodes[id] = node;
        var siblings = (parentId === null || parentId === undefined)
            ? this.rootIds
            : (this.nodes[parentId] ? this.nodes[parentId].children : null);
        if (!siblings) { return node; }
        var idx = beforeId ? siblings.indexOf(beforeId) : -1;
        if (idx < 0) { idx = siblings.length; } // 見つからなければ末尾
        siblings.splice(idx, 0, id);
        return node;
    };

    Model.prototype.removeNode = function(nodeId) {
        var node = this.nodes[nodeId];
        if (!node) { return; }

        // 再帰的に子ノードも削除
        var children = (node.children || []).slice();
        for (var i = 0; i < children.length; i++) {
            this.removeNode(children[i]);
        }

        // 親の children / rootIds から除去
        if (node.parentId && this.nodes[node.parentId]) {
            var parent = this.nodes[node.parentId];
            var idx = parent.children.indexOf(nodeId);
            if (idx >= 0) { parent.children.splice(idx, 1); }
        } else {
            var ridx = this.rootIds.indexOf(nodeId);
            if (ridx >= 0) { this.rootIds.splice(ridx, 1); }
        }

        delete this.nodes[nodeId];
    };

    Model.prototype.updateText = function(nodeId, text) {
        var node = this.nodes[nodeId];
        if (!node) { return { triggerMakePage: false, node: node }; }
        node.text = text;
        node.tags = parseTags(text);
        return { triggerMakePage: false, node: node };
    };

    Model.prototype.updateSubtext = function(nodeId, subtext) {
        var node = this.nodes[nodeId];
        if (!node) { return; }
        node.subtext = subtext || '';
    };

    // --- 画像操作 ---

    Model.prototype.addImage = function(nodeId, imagePath) {
        var node = this.nodes[nodeId];
        if (node) {
            if (!node.images) { node.images = []; }
            node.images.push(imagePath);
        }
    };

    Model.prototype.removeImage = function(nodeId, index) {
        var node = this.nodes[nodeId];
        if (node && node.images && index >= 0 && index < node.images.length) {
            node.images.splice(index, 1);
        }
    };

    Model.prototype.moveImage = function(nodeId, fromIndex, toIndex) {
        var node = this.nodes[nodeId];
        if (node && node.images && fromIndex >= 0 && fromIndex < node.images.length) {
            var img = node.images.splice(fromIndex, 1)[0];
            if (toIndex > fromIndex) { toIndex--; }
            node.images.splice(toIndex, 0, img);
        }
    };

    /**
     * @page トリガー検出 (Space/Enter 確定時に呼び出す)
     * テキスト末尾が "@page" で終わる場合のみ発動。
     * 入力途中の "@pageview" 等を誤検出しない。
     */
    Model.prototype.checkPageTrigger = function(nodeId) {
        var node = this.nodes[nodeId];
        // spec 20261208-1235 D5: キャンバスのあるノードはページにしない（1 つのノードにはどちらか 1 つ — 文字の @page は残る）
        if (!node || node.isPage || canvasIdOf(node)) { return false; }
        // 末尾が @page (前にスペースか行頭)
        if (/(?:^|\s)@page\s*$/.test(node.text)) {
            node.text = node.text.replace(/\s*@page\s*$/, '').trim();
            node.tags = parseTags(node.text);
            return true;
        }
        return false;
    };

    // --- ツリー操作 ---

    /** ノードの兄弟リストと位置を返す */
    Model.prototype._getSiblingInfo = function(nodeId) {
        var node = this.nodes[nodeId];
        if (!node) { return null; }
        var siblings;
        if (node.parentId && this.nodes[node.parentId]) {
            siblings = this.nodes[node.parentId].children;
        } else {
            siblings = this.rootIds;
        }
        var index = siblings.indexOf(nodeId);
        return { siblings: siblings, index: index };
    };

    /** インデント: 前の兄弟の子に移動 */
    Model.prototype.indentNode = function(nodeId) {
        var info = this._getSiblingInfo(nodeId);
        if (!info || info.index <= 0) { return false; }

        var prevSiblingId = info.siblings[info.index - 1];
        var prevSibling = this.nodes[prevSiblingId];
        if (!prevSibling) { return false; }

        // 元の場所から除去
        info.siblings.splice(info.index, 1);

        // 前の兄弟の子の末尾に追加
        var node = this.nodes[nodeId];
        node.parentId = prevSiblingId;
        prevSibling.children.push(nodeId);

        // 折りたたみ解除
        prevSibling.collapsed = false;

        return true;
    };

    /** アウトデント: 親の兄弟に移動 */
    Model.prototype.outdentNode = function(nodeId, excludeFromGrab) {
        var node = this.nodes[nodeId];
        if (!node || !node.parentId) { return false; }

        var parent = this.nodes[node.parentId];
        if (!parent) { return false; }

        var childIdx = parent.children.indexOf(nodeId);
        if (childIdx < 0) { return false; }

        // 後続兄弟を自分の子に移動（excludeFromGrab に含まれるものは親に残す）
        var followingSiblings = parent.children.splice(childIdx + 1);
        var remaining = [];
        for (var i = 0; i < followingSiblings.length; i++) {
            if (excludeFromGrab && excludeFromGrab.has(followingSiblings[i])) {
                remaining.push(followingSiblings[i]);
            } else {
                node.children.push(followingSiblings[i]);
                this.nodes[followingSiblings[i]].parentId = nodeId;
            }
        }
        // excludeされたノードを親に戻す
        for (var j = 0; j < remaining.length; j++) {
            parent.children.push(remaining[j]);
        }

        // 元の親の children から除去
        var myIdx = parent.children.indexOf(nodeId);
        if (myIdx >= 0) { parent.children.splice(myIdx, 1); }

        // 祖父の children (or rootIds) で親の直後に挿入
        var grandparentId = parent.parentId;
        node.parentId = grandparentId;
        if (grandparentId && this.nodes[grandparentId]) {
            var grandparent = this.nodes[grandparentId];
            var parentIdx = grandparent.children.indexOf(parent.id);
            grandparent.children.splice(parentIdx + 1, 0, nodeId);
        } else {
            var rootIdx = this.rootIds.indexOf(parent.id);
            this.rootIds.splice(rootIdx + 1, 0, nodeId);
        }

        return true;
    };

    /** ノードを上に移動 */
    Model.prototype.moveUp = function(nodeId) {
        var info = this._getSiblingInfo(nodeId);
        if (!info || info.index <= 0) { return false; }
        // swap
        var temp = info.siblings[info.index - 1];
        info.siblings[info.index - 1] = info.siblings[info.index];
        info.siblings[info.index] = temp;
        return true;
    };

    /** ノードを下に移動 */
    Model.prototype.moveDown = function(nodeId) {
        var info = this._getSiblingInfo(nodeId);
        if (!info || info.index >= info.siblings.length - 1) { return false; }
        // swap
        var temp = info.siblings[info.index + 1];
        info.siblings[info.index + 1] = info.siblings[info.index];
        info.siblings[info.index] = temp;
        return true;
    };

    /** ノードを任意の位置に移動（D&D用） */
    Model.prototype.moveNode = function(nodeId, newParentId, afterId) {
        var node = this.nodes[nodeId];
        if (!node) { return false; }

        // 元の場所から除去
        var oldSiblings = node.parentId ? this.nodes[node.parentId].children : this.rootIds;
        var oldIdx = oldSiblings.indexOf(nodeId);
        if (oldIdx >= 0) { oldSiblings.splice(oldIdx, 1); }

        // 新しい親の子リストに挿入
        node.parentId = newParentId || null;
        var newSiblings = newParentId ? this.nodes[newParentId].children : this.rootIds;
        if (afterId) {
            var afterIdx = newSiblings.indexOf(afterId);
            if (afterIdx >= 0) {
                newSiblings.splice(afterIdx + 1, 0, nodeId);
            } else {
                newSiblings.push(nodeId);
            }
        } else {
            // afterId=null → 先頭に挿入
            newSiblings.unshift(nodeId);
        }

        return true;
    };

    /** nodeIdがpotentialAncestorIdの子孫かどうか判定（循環参照防止用） */
    Model.prototype.isDescendant = function(nodeId, potentialAncestorId) {
        var current = nodeId;
        while (current) {
            if (current === potentialAncestorId) { return true; }
            var n = this.nodes[current];
            current = n ? n.parentId : null;
        }
        return false;
    };

    // --- ページ操作 ---

    /** pageId生成のプロキシ（outliner.jsからアクセス用） */
    Model.prototype.generatePageId = function() {
        return generatePageId();
    };

    Model.prototype.makePage = function(nodeId) {
        var node = this.nodes[nodeId];
        // spec 20261208-1235 D5: キャンバスのあるノードはページにしない（1 つのノードにはページかキャンバスのどちらか 1 つ）
        if (!node || node.isPage || canvasIdOf(node)) { return null; }
        var pageId = generatePageId();
        node.isPage = true;
        node.pageId = pageId;
        return pageId;
    };

    Model.prototype.removePage = function(nodeId) {
        var node = this.nodes[nodeId];
        if (!node) { return null; }
        var oldPageId = node.pageId;
        node.isPage = false;
        node.pageId = null;
        return oldPageId;
    };

    // --- キャンバス操作（spec 20261208-1235-canvas-as-attachment D5 / D6）---
    //   欄は canvasId（ページ isPage / pageId とは別 — 古い版は知らない欄として残し、ページとして <pageId>.md を開こうとしない）。
    //   1 つのノードにはページかキャンバスのどちらか 1 つ。キャンバスの実体（note の直下の <canvasId>.canvas）は host が作る（makeCanvas の
    //   message — makePage → createPageMdFile と同じ順）。外す（removeCanvas）はノードから外すだけ（ファイルは残す — 掃除の候補）

    /** ノードのキャンバスの id（無ければ null） */
    Model.prototype.getCanvasId = function(nodeId) {
        return canvasIdOf(this.nodes[nodeId]);
    };

    /** ノードにキャンバスを付ける（新しい id を返す）。ページ・キャンバスがもうあるノードには付けない（null） */
    Model.prototype.makeCanvas = function(nodeId) {
        var node = this.nodes[nodeId];
        if (!node || node.isPage || node.pageId || canvasIdOf(node)) { return null; }
        var canvasId = generateCanvasId();
        node.canvasId = canvasId;
        return canvasId;
    };

    /** ノードからキャンバスを外す（欄を消す — 古い版の .out と同じ形に戻る）。外した id を返す（無ければ null） */
    Model.prototype.removeCanvas = function(nodeId) {
        var node = this.nodes[nodeId];
        if (!node) { return null; }
        var old = canvasIdOf(node);
        if (Object.prototype.hasOwnProperty.call(node, 'canvasId')) { delete node.canvasId; }
        return old;
    };

    /** canvasId のキャンバスを持つノード（無ければ null） */
    Model.prototype.findNodeByCanvasId = function(canvasId) {
        if (!canvasId) { return null; }
        for (var id in this.nodes) {
            var n = this.nodes[id];
            if (n && canvasIdOf(n) === canvasId) { return n; }
        }
        return null;
    };

    /**
     * @canvas トリガー検出（Space/Enter 確定時に呼ぶ — @page と同じ打ち方）。テキスト末尾が "@canvas" のときだけ発動し、
     * その文字を外して true（呼ぶ側が makeCanvas する）。ページ・キャンバスのあるノードでは発動しない（文字は残る）
     */
    Model.prototype.checkCanvasTrigger = function(nodeId) {
        var node = this.nodes[nodeId];
        if (!node || node.isPage || node.pageId || canvasIdOf(node)) { return false; }
        if (/(?:^|\s)@canvas\s*$/.test(node.text)) {
            node.text = node.text.replace(/\s*@canvas\s*$/, '').trim();
            node.tags = parseTags(node.text);
            return true;
        }
        return false;
    };

    // --- クエリ ---

    Model.prototype.getChildren = function(nodeId) {
        var node = this.nodes[nodeId];
        if (!node) { return []; }
        var self = this;
        return (node.children || []).map(function(id) { return self.nodes[id]; }).filter(Boolean);
    };

    Model.prototype.getParent = function(nodeId) {
        var node = this.nodes[nodeId];
        if (!node || !node.parentId) { return null; }
        return this.nodes[node.parentId] || null;
    };

    Model.prototype.getDescendantIds = function(nodeId) {
        var result = [];
        var node = this.nodes[nodeId];
        if (!node) { return result; }
        var stack = (node.children || []).slice();
        while (stack.length > 0) {
            var id = stack.pop();
            result.push(id);
            var child = this.nodes[id];
            if (child && child.children) {
                for (var i = child.children.length - 1; i >= 0; i--) {
                    stack.push(child.children[i]);
                }
            }
        }
        return result;
    };

    /** DFS順でフラット化したノードIDリストを返す (表示順) */
    Model.prototype.getFlattenedIds = function(skipCollapsed) {
        var result = [];
        var self = this;
        function walk(ids) {
            for (var i = 0; i < ids.length; i++) {
                var id = ids[i];
                result.push(id);
                var node = self.nodes[id];
                if (node && node.children && node.children.length > 0) {
                    if (skipCollapsed && node.collapsed) { continue; }
                    walk(node.children);
                }
            }
        }
        walk(this.rootIds);
        return result;
    };

    /** ノードの深さ(0-based)を返す */
    Model.prototype.getDepth = function(nodeId) {
        var depth = 0;
        var node = this.nodes[nodeId];
        while (node && node.parentId) {
            depth++;
            node = this.nodes[node.parentId];
        }
        return depth;
    };

    /** 前のvisibleノードIDを返す */
    Model.prototype.getPreviousVisibleId = function(nodeId) {
        var flat = this.getFlattenedIds(true);
        var idx = flat.indexOf(nodeId);
        return idx > 0 ? flat[idx - 1] : null;
    };

    /** 次のvisibleノードIDを返す */
    Model.prototype.getNextVisibleId = function(nodeId) {
        var flat = this.getFlattenedIds(true);
        var idx = flat.indexOf(nodeId);
        return (idx >= 0 && idx < flat.length - 1) ? flat[idx + 1] : null;
    };

    // --- シリアライズ ---

    Model.prototype.serialize = function() {
        // spec 20261211-1109 D1: 自動の親の日付を子から書き直してから書く（画面の保存・undo の snapshot・MCP が同じ道。
        // 自動の親の無い .out・ガントを使わない .out は何も変えない。開いただけ・描いただけでは保存しないので書かない）
        GanttCore.applyAutoParents(this);
        var data = {
            version: this.version,
            rootIds: this.rootIds.slice(),
            nodes: JSON.parse(JSON.stringify(this.nodes))
        };
        if (this.title) {
            data.title = this.title;
        }
        // Phase F2: table editor 列定義 (存在時のみ)
        if (this.columns && Array.isArray(this.columns) && this.columns.length > 0) {
            data.columns = JSON.parse(JSON.stringify(this.columns));
        }
        if (this.taskMode) {
            data.taskMode = true;
        }
        // taskScope は 'all' のときのみ persist ('top' 既定は省略 = 旧 .out byte 互換・NFR-TS-02)。
        // taskMode 条件の外に置く: OFF 後も次回 ON のデフォルトとして 'all' を残す (FR-TS-02)。
        if (this.taskScope === 'all') {
            data.taskScope = 'all';
        }
        // taskFilter は 'active' 時のみ persist (デフォルト 'all' は省略)
        if (this.taskFilter === 'active') {
            data.taskFilter = 'active';
        }
        // Mindmap Mode: viewMode は 'outliner' 以外のときのみ出力 (旧 .out 非破壊)。
        if (this.viewMode && this.viewMode !== 'outliner') {
            data.viewMode = this.viewMode;
        }
        // mindmap 設定は全デフォルトでないときのみ出力 (.out を無駄に肥大させない)。
        if (!isDefaultMindmapSettings(this.mindmap)) {
            data.mindmap = JSON.parse(JSON.stringify(this.mindmap));
        }
        // ガントチャートの設定は何か入っているときだけ出力（ガントを使わない .out は今までと同じ形）
        var gantt = normalizeGanttSettings(this.gantt);
        if (Object.keys(gantt).length > 0) {
            data.gantt = gantt;
        }
        return data;
    };

    // Static methods
    Model.generatePageId = generatePageId;
    Model.generateCanvasId = generateCanvasId;
    Model.canvasIdOf = canvasIdOf;
    Model.generateNodeId = generateNodeId;
    Model.parseTags = parseTags;

    Model.normalizeViewMode = normalizeViewMode;
    Model.normalizeGanttSettings = normalizeGanttSettings;
    // ガントチャートの日付・親の状態・バーの計算の正典（outliner-gantt.js・outliner.js の表が使う — spec 20261211-1109）
    Model.GanttCore = GanttCore;
    // Database Mode の列・セル・選択肢の正典（outliner.js の表と MCP の fractal_database — spec 20261215-2351-mcp-database-gantt D1）
    Model.DatabaseCore = DatabaseCore;
    return Model;
})();

// Node.js module exports (テスト用)
if (typeof module !== 'undefined' && module.exports) {
    module.exports = OutlinerModel;
}
