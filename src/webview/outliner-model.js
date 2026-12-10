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
        if (!node || node.isPage) { return false; }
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
        if (!node || node.isPage) { return null; }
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
    Model.generateNodeId = generateNodeId;
    Model.parseTags = parseTags;

    Model.normalizeViewMode = normalizeViewMode;
    Model.normalizeGanttSettings = normalizeGanttSettings;
    return Model;
})();

// Node.js module exports (テスト用)
if (typeof module !== 'undefined' && module.exports) {
    module.exports = OutlinerModel;
}
