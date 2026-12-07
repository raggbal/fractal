// canvas-model — キャンバス（.canvas）の正典モデル（spec 20261201-1713-canvas / ADR-0016）
//
// 🔴 canvas の item・edge を作る関数はここ 1 つに限る（L-20261109-new-out-node-format）。
//    host（notes-file-manager / outlinerProvider 相当）・MCP・webview はすべてこのファイルを呼ぶ。
//
// 形（D1）:
//   { version: 1 | 2, id, title, items: [{ id, type, x, y, w, h, text?, color?, shape?, link?, src?, name?, size? }],
//     edges: [{ id, from, to, label?, color?, fromEnd?, toEnd?, style?, width? }] }
//   - 重なり順は items の並び順（後ろほど手前）
//   - 表示位置（スクロール・ズーム）はファイルに入れない（webview の状態）
//   - リンクカードは link（fractal://…）だけを持ち、タイトル・冒頭はファイルに持たない（D2）
//   - 画像は src に相対パス（D5）
//   - edge の fromEnd / toEnd は始点（from の側）・終点（to の側）の矢じり（'none' | 'arrow'）。任意の欄（version は 1 のまま —
//     ADR-0016 Consequences）。無い = 最初の版の描き方（始点 'none'・終点 'arrow'）。既定と同じ値・知らない値は書かない（= 既定）
//   - spec 20261207-0011-canvas-round2 D1: ファイルのカード { type:'file', src, name, size }（src = canvas からの相対パス — 実体は
//     note の files/。name = 置いたときのファイル名・size = バイト数）。D4: edge の style（'solid'|'dashed'|'dotted'）・
//     width（'thin'|'normal'|'thick'）は fromEnd と同じく任意の欄（既定 'solid' / 'normal' と同じ値・知らない値は書かない）
//   - D2: file の item か既定でない style / width を使った canvas だけ version 2 で書く（使っていなければ 1 のまま。一度 2 に
//     なったら下げない）。version 2 を知らない版（1.4.3-rc.8 まで）はそれを読み取り専用で開くので、新しい種類・欄が黙って消えない
//   - D2: この版が知らない item の種類・欄は捨てずに残す（読み・書き出し・コピー貼り付け）。知らない種類の item は動かす・消す・
//     重なり順・矢印だけ（中身は変えない）。知らない item・欄は version を変えない（書いた版が決めた version のまま）
//
// 不変条件:
//   - items・edges の id は 1 枚の中で一意（normalize で重複は振り直す）
//   - edge の from / to は存在する item を指す（item を消すと指していた edge も消す）
//   - この版より新しい version（CURRENT_VERSION より上）は読み取り専用（mutator / serialize が例外を投げる — D9）
//
// 形を変えるときは、足すだけ（古い形もそのまま読める）なら新しい種類・欄を使ったときだけ version を上げる（D2 —
// requiredVersion）。古い形を読み替える必要があるときは UPGRADERS に「旧 version → 次の version」の関数を 1 つ足す（ADR-0016）。

(function () {
    'use strict';

    /** この版が読み書きできるいちばん新しい version（D2: 新しい種類・欄を使った canvas だけこれで書く） */
    var CURRENT_VERSION = 2;
    /** 新しい種類・欄を使っていない canvas の version（古い版でも編集できる形 — D2。新しい canvas もこれ） */
    var BASE_VERSION = 1;
    var ITEM_TYPES = ['sticky', 'text', 'shape', 'frame', 'image', 'link', 'file'];
    var SHAPES = ['rect', 'ellipse', 'diamond'];

    /** type ごとの既定の大きさ・色 */
    var DEFAULTS = {
        sticky: { w: 160, h: 120, color: 'yellow', text: '' },
        text:   { w: 200, h: 40, text: '' },
        shape:  { w: 160, h: 100, color: 'blue', shape: 'rect', text: '' },
        frame:  { w: 480, h: 320, text: 'Frame' },
        image:  { w: 240, h: 180, src: '' },
        link:   { w: 260, h: 104, link: '' },
        file:   { w: 240, h: 64, src: '', name: '' }
    };

    /** 書き出しのキー順（安定させる — diff を小さく保つ。この版が知らない欄はこの後ろに読んだ順で — D2） */
    var CANVAS_KEYS = ['version', 'id', 'title', 'items', 'edges'];
    var ITEM_KEYS = ['id', 'type', 'x', 'y', 'w', 'h', 'text', 'color', 'shape', 'link', 'src', 'name', 'size'];
    var EDGE_KEYS = ['id', 'from', 'to', 'label', 'color', 'fromEnd', 'toEnd', 'style', 'width'];
    /**
     * 種類ごとにこの版が知っている欄（createItem が作る欄）。ITEM_KEYS に載っていても、その種類が使わない欄（画像の text・name・size、
     * 付箋の link・src など）は知らない欄として残す（D2: 新しい版がその種類に足した欄を、version を上げなくても消さない）
     */
    var ITEM_COMMON_KEYS = ['id', 'type', 'x', 'y', 'w', 'h', 'color'];
    var KNOWN_ITEM_KEYS = {
        sticky: ITEM_COMMON_KEYS.concat(['text']),
        text: ITEM_COMMON_KEYS.concat(['text']),
        shape: ITEM_COMMON_KEYS.concat(['text', 'shape']),
        frame: ITEM_COMMON_KEYS.concat(['text']),
        image: ITEM_COMMON_KEYS.concat(['src']),
        link: ITEM_COMMON_KEYS.concat(['link']),
        file: ITEM_COMMON_KEYS.concat(['src', 'name', 'size'])
    };

    /** edge の端（fromEnd / toEnd）の形と、欄が無いときの形（= 最初の版の描き方: 終点だけ矢じり） */
    var EDGE_ENDS = ['none', 'arrow'];
    var EDGE_END_DEFAULTS = { fromEnd: 'none', toEnd: 'arrow' };

    /** edge の線の種類・太さ（D4）と、欄が無いときの形（= 今までの描き方: 実線・ふつう） */
    var EDGE_STYLES = ['solid', 'dashed', 'dotted'];
    var EDGE_WIDTHS = ['thin', 'normal', 'thick'];
    var EDGE_STROKE_DEFAULTS = { style: 'solid', width: 'normal' };

    /** version → 次の version の形へ読み替える関数（いまは無い。BASE_VERSION より古い形だけを読み替える） */
    var UPGRADERS = {
        // 例: 0: function (c) { c.version = 1; ...; return c; }
    };

    var MIN_SIZE = 8;
    /** 知らない種類の item の位置・大きさが数でないときに描く枠の大きさ */
    var UNKNOWN_ITEM_SIZE = { w: 160, h: 100 };

    // ── id ──

    function randomId(prefix) {
        var s = '';
        try {
            if (typeof crypto !== 'undefined' && crypto.getRandomValues) {
                var a = new Uint8Array(8);
                crypto.getRandomValues(a);
                for (var i = 0; i < a.length; i++) { s += (a[i] % 36).toString(36); }
            }
        } catch (e) { s = ''; }
        if (!s) { s = Math.random().toString(36).slice(2, 10); }
        return (prefix || '') + Date.now().toString(36) + s;
    }

    /** canvas 内（items と edges の両方）で未使用の id を返す */
    function uniqueId(canvas, prefix) {
        var used = collectIds(canvas);
        var id;
        do { id = randomId(prefix); } while (used[id]);
        return id;
    }

    function collectIds(canvas) {
        var used = Object.create(null);
        if (!canvas) { return used; }
        (canvas.items || []).forEach(function (it) { used[it.id] = true; });
        (canvas.edges || []).forEach(function (e) { used[e.id] = true; });
        return used;
    }

    // ── 値の整え ──

    function num(v, fallback) {
        var n = typeof v === 'number' ? v : parseFloat(v);
        return isFinite(n) ? n : fallback;
    }

    function str(v) {
        return typeof v === 'string' ? v : (v === undefined || v === null ? '' : String(v));
    }

    function hasOwn(o, k) { return Object.prototype.hasOwnProperty.call(o, k); }

    /** この版が知っている item の種類か（知らない種類は中身を残すだけ — D2） */
    function isKnownItemType(type) { return ITEM_TYPES.indexOf(type) >= 0; }

    /**
     * src の欄のうち、この版が知らない欄（known に無いもの）を dst へ写す（深いコピー）。D2: 新しい版が足した欄を
     * 読み・書き出し・コピー貼り付けで捨てない。__proto__ は写さない（prototype を差し替えない）
     */
    function copyExtraKeys(dst, src, known) {
        if (!src || typeof src !== 'object') { return dst; }
        Object.keys(src).forEach(function (k) {
            if (known.indexOf(k) >= 0 || k === '__proto__' || src[k] === undefined) { return; }
            dst[k] = clone(src[k]);
        });
        return dst;
    }

    /** ファイルの大きさ（バイト数）。0 以上の数でなければ undefined（欄を書かない） */
    function fileSizeValue(v) {
        var n = typeof v === 'number' ? v : (typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN);
        return isFinite(n) && n >= 0 ? Math.floor(n) : undefined;
    }

    /** src の最後の段（ファイルのカードの name が無いときの名前） */
    function srcBaseName(src) {
        var parts = str(src).split(/[\\/]/);
        return parts[parts.length - 1] || '';
    }

    // ── 作る ──

    /** 空のキャンバス（D1）。version は BASE_VERSION（新しい種類・欄を使ったときに上がる — D2） */
    function createCanvas(opts) {
        opts = opts || {};
        return {
            version: BASE_VERSION,
            id: opts.id ? String(opts.id) : randomId('cv'),
            title: str(opts.title),
            items: [],
            edges: []
        };
    }

    /**
     * item を 1 つ作る（canvas には入れない）。type ごとの既定値で欄を埋める。
     * canvas を渡すとその中で一意な id を振る。
     */
    function createItem(type, props, canvas) {
        if (ITEM_TYPES.indexOf(type) < 0) { throw new Error('canvas: unknown item type: ' + type); }
        props = props || {};
        var d = DEFAULTS[type];
        var item = {
            id: props.id ? String(props.id) : uniqueId(canvas, 'i'),
            type: type,
            x: num(props.x, 0),
            y: num(props.y, 0),
            w: Math.max(MIN_SIZE, num(props.w, d.w)),
            h: Math.max(MIN_SIZE, num(props.h, d.h))
        };
        if (type === 'sticky' || type === 'text' || type === 'shape' || type === 'frame') {
            item.text = props.text !== undefined ? str(props.text) : d.text;
        }
        if (type === 'sticky' || type === 'shape') {
            item.color = props.color ? str(props.color) : d.color;
        } else if (props.color) {
            item.color = str(props.color);
        }
        if (type === 'shape') {
            item.shape = SHAPES.indexOf(props.shape) >= 0 ? props.shape : d.shape;
        }
        if (type === 'link') { item.link = str(props.link); }
        if (type === 'image' || type === 'file') { item.src = str(props.src); }
        if (type === 'file') {
            // D1: name = 置いたときのファイル名（無ければ src の最後の段）・size = バイト数（分からなければ書かない）
            item.name = str(props.name) || srcBaseName(item.src);
            var size = fileSizeValue(props.size);
            if (size !== undefined) { item.size = size; }
        }
        return item;
    }

    /**
     * この版が知らない種類の item を残す形にする（D2）: 中身はそのまま（深いコピー）。id は canvas の中で空いたもの
     * （無い・使われている・used にあれば振り直す）。位置・大きさは数にする（描く枠と動かすため。数でなければ既定）
     */
    function keepUnknownItem(r, canvas, used) {
        var it = clone(r);
        var id = (r.id !== undefined && r.id !== null && r.id !== '') ? String(r.id) : '';
        it.id = (id && !(used && used[id]) && !findItem(canvas, id)) ? id : uniqueId(canvas, 'i');
        it.x = num(it.x, 0);
        it.y = num(it.y, 0);
        var w = num(it.w, NaN), h = num(it.h, NaN);
        it.w = w > 0 ? w : UNKNOWN_ITEM_SIZE.w;
        it.h = h > 0 ? h : UNKNOWN_ITEM_SIZE.h;
        return it;
    }

    /**
     * edge の端の欄（fromEnd / toEnd）に書く値。知っている値で既定と違うときだけその値、
     * それ以外（既定と同じ・知らない値・無い）は undefined = 欄を書かない（読むときは既定 — 最初の版の描き方）
     */
    function edgeEndValue(key, v) {
        return (EDGE_ENDS.indexOf(v) >= 0 && v !== EDGE_END_DEFAULTS[key]) ? v : undefined;
    }

    /** edge の両端の形 { fromEnd, toEnd }（欄が無い・知らない値なら既定）。描画とツールバーはこれで読む */
    function edgeEnds(e) {
        return {
            fromEnd: e && EDGE_ENDS.indexOf(e.fromEnd) >= 0 ? e.fromEnd : EDGE_END_DEFAULTS.fromEnd,
            toEnd: e && EDGE_ENDS.indexOf(e.toEnd) >= 0 ? e.toEnd : EDGE_END_DEFAULTS.toEnd
        };
    }

    /**
     * edge の線の欄（style / width — D4）に書く値。知っている値で既定と違うときだけその値、それ以外（既定と同じ・知らない値・無い）は
     * undefined = 欄を書かない（読むときは既定 — 実線・ふつう。fromEnd / toEnd と同じ決まり）
     */
    function edgeStrokeValue(key, v) {
        var list = key === 'style' ? EDGE_STYLES : EDGE_WIDTHS;
        return (list.indexOf(v) >= 0 && v !== EDGE_STROKE_DEFAULTS[key]) ? v : undefined;
    }

    /** edge の線の形 { style, width }（欄が無い・知らない値なら既定）。描画（線・曲線・矢じり・ミニマップ）とメニューはこれで読む */
    function edgeStroke(e) {
        return {
            style: e && EDGE_STYLES.indexOf(e.style) >= 0 ? e.style : EDGE_STROKE_DEFAULTS.style,
            width: e && EDGE_WIDTHS.indexOf(e.width) >= 0 ? e.width : EDGE_STROKE_DEFAULTS.width
        };
    }

    function createEdge(from, to, props, canvas) {
        props = props || {};
        var e = { id: props.id ? String(props.id) : uniqueId(canvas, 'e'), from: String(from), to: String(to) };
        if (props.label) { e.label = str(props.label); }
        if (props.color) { e.color = str(props.color); }
        var fromEnd = edgeEndValue('fromEnd', props.fromEnd), toEnd = edgeEndValue('toEnd', props.toEnd);
        if (fromEnd) { e.fromEnd = fromEnd; }
        if (toEnd) { e.toEnd = toEnd; }
        var style = edgeStrokeValue('style', props.style), width = edgeStrokeValue('width', props.width);
        if (style) { e.style = style; }
        if (width) { e.width = width; }
        return e;
    }

    // ── version（D2）──

    /**
     * この中身を書くのに要る version: file の item・既定でない線の種類 / 太さのどれかがあれば 2、無ければ BASE_VERSION。
     * 知らない item・欄は数えない（書いた版が決めた version のまま — 読んだ version より下げないので残る）
     */
    function requiredVersion(canvas) {
        var items = (canvas && canvas.items) || [], edges = (canvas && canvas.edges) || [];
        for (var i = 0; i < items.length; i++) { if (items[i] && items[i].type === 'file') { return 2; } }
        for (var j = 0; j < edges.length; j++) {
            var e = edges[j];
            if (e && (edgeStrokeValue('style', e.style) || edgeStrokeValue('width', e.width))) { return 2; }
        }
        return BASE_VERSION;
    }

    /** canvas の version を少なくとも v にする（下げない — 新しい種類・欄を使うのをやめても上げたまま） */
    function raiseVersion(canvas, v) {
        if (canvas && !(canvas.version >= v)) { canvas.version = v; }
    }

    // ── 読む ──

    /**
     * ファイルの中身（文字列）を読む。
     * @param {object} [opts] { id, title } — 空のファイル・id の無い v1 の中身に使う既定値（呼ぶ側はファイル名を渡す。
     *   In-App リンクの canvasId = ファイル名なので、中身の id もそれに揃える — D4）
     * @returns {{ ok: boolean, canvas: object|null, readOnly: boolean, error?: string, isNew?: boolean }}
     *   - 空文字 / 空白だけ: 新しい空のキャンバス（ok, isNew）
     *   - JSON が壊れている / 形が違う: ok=false, readOnly=true, error='invalid-json'|'invalid-shape'
     *   - この版より新しい version（CURRENT_VERSION より上）: ok=true, readOnly=true, error='unknown-version'（中身はそのまま返す）
     *   - BASE_VERSION〜CURRENT_VERSION: 書ける（version は読んだまま。新しい種類・欄があれば上げる — D2）
     */
    function parseCanvas(text, opts) {
        if (text === undefined || text === null || /^\s*$/.test(String(text))) {
            return { ok: true, canvas: createCanvas(opts), readOnly: false, isNew: true };
        }
        var raw;
        try {
            raw = JSON.parse(String(text));
        } catch (e) {
            return { ok: false, canvas: null, readOnly: true, error: 'invalid-json' };
        }
        return fromObject(raw, opts);
    }

    /** オブジェクト（JSON.parse 済み）を読む。parseCanvas と同じ返り値（opts も同じ） */
    function fromObject(raw, opts) {
        if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
            return { ok: false, canvas: null, readOnly: true, error: 'invalid-shape' };
        }
        var v = raw.version;
        if (typeof v !== 'number' || !isFinite(v) || Math.floor(v) !== v || v < 0) {
            // version が無い JSON（Obsidian の JSON Canvas など）は開けない（ADR-0016）
            return { ok: false, canvas: null, readOnly: true, error: 'invalid-shape' };
        }
        if (v > CURRENT_VERSION) {
            return { ok: true, canvas: raw, readOnly: true, error: 'unknown-version' };
        }
        var c = upgradeCanvas(raw);
        if (!c) {
            return { ok: true, canvas: raw, readOnly: true, error: 'unknown-version' };
        }
        if (!Array.isArray(c.items) && c.items !== undefined) {
            return { ok: false, canvas: null, readOnly: true, error: 'invalid-shape' };
        }
        if (!Array.isArray(c.edges) && c.edges !== undefined) {
            return { ok: false, canvas: null, readOnly: true, error: 'invalid-shape' };
        }
        return { ok: true, canvas: normalizeCanvas(c, opts), readOnly: false };
    }

    /**
     * BASE_VERSION より古い version を BASE_VERSION の形へ読み替える。BASE_VERSION〜CURRENT_VERSION はそのまま（version 2 は
     * version 1 に欄・種類を足しただけ — D2）。読み替えられなければ null。（UPGRADERS[v] は v の形を v+1 の形にして返す）
     */
    function upgradeCanvas(raw) {
        var c = raw;
        var guard = 0;
        while (c && c.version < BASE_VERSION) {
            var up = UPGRADERS[c.version];
            if (typeof up !== 'function' || guard++ > 100) { return null; }
            c = up(c);
        }
        return c && c.version >= BASE_VERSION && c.version <= CURRENT_VERSION ? c : null;
    }

    /**
     * 書ける形に整える（欠けた欄の既定値・id の重複の振り直し・宙に浮いた edge の除去）。この版が知らない種類の item・知らない欄は
     * 捨てずに残す（D2）。version は読んだまま（BASE_VERSION〜CURRENT_VERSION の外なら BASE_VERSION）で、新しい種類・欄があれば上げる。
     * 新しいオブジェクトを返す（引数は書き換えない）。id が無ければ opts.id（ファイル名）、それも無ければ乱数。
     */
    function normalizeCanvas(raw, opts) {
        var rv = raw.version;
        var c = {
            version: (typeof rv === 'number' && Math.floor(rv) === rv && rv >= BASE_VERSION && rv <= CURRENT_VERSION) ? rv : BASE_VERSION,
            id: raw.id ? String(raw.id) : (opts && opts.id ? String(opts.id) : randomId('cv')),
            title: str(raw.title),
            items: [],
            edges: []
        };
        copyExtraKeys(c, raw, CANVAS_KEYS);
        var used = Object.create(null);
        (Array.isArray(raw.items) ? raw.items : []).forEach(function (r) {
            // 種類（文字）の無いものは item ではない（捨てる）
            if (!r || typeof r !== 'object' || Array.isArray(r) || typeof r.type !== 'string' || !r.type) { return; }
            var it;
            if (isKnownItemType(r.type)) {
                var props = {};
                for (var k in r) { if (hasOwn(r, k)) { props[k] = r[k]; } }
                if (!props.id || used[String(props.id)]) { props.id = null; }
                it = copyExtraKeys(createItem(r.type, props, c), r, KNOWN_ITEM_KEYS[r.type]);
            } else {
                it = keepUnknownItem(r, c, used);
            }
            while (used[it.id]) { it.id = randomId('i'); }
            used[it.id] = true;
            c.items.push(it);
        });
        (Array.isArray(raw.edges) ? raw.edges : []).forEach(function (r) {
            if (!r || typeof r !== 'object') { return; }
            var from = str(r.from), to = str(r.to);
            // 知らない種類の item を指す矢印も残す（両端があれば描く — D2）
            if (!findItem(c, from) || !findItem(c, to) || from === to) { return; }
            var e = copyExtraKeys(createEdge(from, to, {
                id: (r.id && !used[String(r.id)]) ? r.id : null, label: r.label, color: r.color, fromEnd: r.fromEnd, toEnd: r.toEnd,
                style: r.style, width: r.width
            }, c), r, EDGE_KEYS);
            while (used[e.id]) { e.id = randomId('e'); }
            used[e.id] = true;
            c.edges.push(e);
        });
        raiseVersion(c, requiredVersion(c));
        return c;
    }

    // ── 書き込みの可否 ──

    /** 書けるか: version が BASE_VERSION〜CURRENT_VERSION の整数で、items・edges が配列（この版より新しい version は読み取り専用 — D9） */
    function isWritable(canvas) {
        var v = canvas && canvas.version;
        return !!canvas && typeof v === 'number' && Math.floor(v) === v && v >= BASE_VERSION && v <= CURRENT_VERSION
            && Array.isArray(canvas.items) && Array.isArray(canvas.edges);
    }

    function assertWritable(canvas) {
        if (!isWritable(canvas)) {
            throw new Error('canvas: read-only (version ' + (canvas && canvas.version) + ')');
        }
    }

    // ── 探す ──

    function findItem(canvas, id) {
        var items = canvas.items || [];
        for (var i = 0; i < items.length; i++) { if (items[i].id === id) { return items[i]; } }
        return null;
    }

    function findEdge(canvas, id) {
        var edges = canvas.edges || [];
        for (var i = 0; i < edges.length; i++) { if (edges[i].id === id) { return edges[i]; } }
        return null;
    }

    function toSet(ids) {
        var s = Object.create(null);
        (Array.isArray(ids) ? ids : [ids]).forEach(function (id) { s[id] = true; });
        return s;
    }

    // ── item の操作 ──

    /** item を足す（props.index があればその位置へ、無ければ最前面）。足した item を返す。file の item は version 2 にする（D2） */
    function addItem(canvas, type, props) {
        assertWritable(canvas);
        var it = createItem(type, props, canvas);
        if (findItem(canvas, it.id)) { it.id = uniqueId(canvas, 'i'); }
        var idx = props && typeof props.index === 'number' ? Math.max(0, Math.min(canvas.items.length, props.index)) : canvas.items.length;
        canvas.items.splice(idx, 0, it);
        if (type === 'file') { raiseVersion(canvas, 2); }
        return it;
    }

    /**
     * item の欄を変える（id / type は変えない）。変えた item を返す（無ければ null）。
     * この版が知らない種類の item は位置（x / y）だけ変える（中身・大きさは変えない — D2）
     */
    function updateItem(canvas, id, patch) {
        assertWritable(canvas);
        var it = findItem(canvas, id);
        if (!it || !patch) { return it; }
        var known = isKnownItemType(it.type);
        Object.keys(patch).forEach(function (k) {
            if (k === 'id' || k === 'type') { return; }
            var v = patch[k];
            if (k === 'x' || k === 'y') { it[k] = num(v, it[k]); }
            // 知らない種類の item・その種類が持たない欄（新しい版が足した欄 — D2）は変えない
            else if (!known || KNOWN_ITEM_KEYS[it.type].indexOf(k) < 0) { return; }
            else if (k === 'w' || k === 'h') { it[k] = Math.max(MIN_SIZE, num(v, it[k])); }
            else if (k === 'shape') { if (SHAPES.indexOf(v) >= 0) { it.shape = v; } }
            else if (k === 'size') {
                var size = fileSizeValue(v);
                if (size !== undefined) { it.size = size; } else if (v === undefined || v === null) { delete it.size; }
            }
            else {
                if (v === undefined || v === null) { delete it[k]; } else { it[k] = str(v); }
            }
        });
        return it;
    }

    /** item を dx, dy だけ動かす */
    function moveItems(canvas, ids, dx, dy) {
        assertWritable(canvas);
        var s = toSet(ids);
        dx = num(dx, 0); dy = num(dy, 0);
        canvas.items.forEach(function (it) {
            if (s[it.id]) { it.x += dx; it.y += dy; }
        });
    }

    /** item を消す。指していた edge も消す。消した edge の id を返す */
    function removeItems(canvas, ids) {
        assertWritable(canvas);
        var s = toSet(ids);
        canvas.items = canvas.items.filter(function (it) { return !s[it.id]; });
        var removedEdges = [];
        canvas.edges = canvas.edges.filter(function (e) {
            if (s[e.from] || s[e.to]) { removedEdges.push(e.id); return false; }
            return true;
        });
        return removedEdges;
    }

    /** 最前面へ（選んだものの相対順は保つ） */
    function bringToFront(canvas, ids) {
        assertWritable(canvas);
        var s = toSet(ids);
        var keep = [], picked = [];
        canvas.items.forEach(function (it) { (s[it.id] ? picked : keep).push(it); });
        canvas.items = keep.concat(picked);
    }

    /** 最背面へ */
    function sendToBack(canvas, ids) {
        assertWritable(canvas);
        var s = toSet(ids);
        var keep = [], picked = [];
        canvas.items.forEach(function (it) { (s[it.id] ? picked : keep).push(it); });
        canvas.items = picked.concat(keep);
    }

    /** 選んだ item（ids のうち在るもの）がもう一番手前に並んでいる = bringToFront しても何も変わらない（在るものが無いときも true） */
    function isFrontmost(canvas, ids) {
        var s = toSet(ids), items = (canvas && canvas.items) || [];
        var k = items.filter(function (it) { return s[it.id]; }).length;
        for (var i = items.length - k; i < items.length; i++) { if (!s[items[i].id]) { return false; } }
        return true;
    }

    /** 選んだ item がもう一番奥に並んでいる = sendToBack しても何も変わらない */
    function isBackmost(canvas, ids) {
        var s = toSet(ids), items = (canvas && canvas.items) || [];
        var k = items.filter(function (it) { return s[it.id]; }).length;
        for (var i = 0; i < k; i++) { if (!s[items[i].id]) { return false; } }
        return true;
    }

    // ── edge の操作 ──

    /** edge を足す。from / to が無い・同じなら null。既定でない線の種類・太さなら version 2 にする（D2） */
    function addEdge(canvas, from, to, props) {
        assertWritable(canvas);
        if (from === to || !findItem(canvas, from) || !findItem(canvas, to)) { return null; }
        var e = createEdge(from, to, props, canvas);
        if (findEdge(canvas, e.id) || findItem(canvas, e.id)) { e.id = uniqueId(canvas, 'e'); }
        canvas.edges.push(e);
        if (e.style || e.width) { raiseVersion(canvas, 2); }
        return e;
    }

    /**
     * edge の欄を変える（label / color / fromEnd / toEnd / style / width）。端は 'none' | 'arrow'、style は 'solid' | 'dashed' | 'dotted'、
     * width は 'thin' | 'normal' | 'thick' — 既定と同じ値・知らない値・null は欄を消す（= 既定）。既定でない style / width で version 2（D2）
     */
    function updateEdge(canvas, id, patch) {
        assertWritable(canvas);
        var e = findEdge(canvas, id);
        if (!e || !patch) { return e; }
        ['label', 'color'].forEach(function (k) {
            if (!(k in patch)) { return; }
            var v = patch[k];
            if (v === undefined || v === null || v === '') { delete e[k]; } else { e[k] = str(v); }
        });
        ['fromEnd', 'toEnd'].forEach(function (k) {
            if (!(k in patch)) { return; }
            var v = edgeEndValue(k, patch[k]);
            if (v) { e[k] = v; } else { delete e[k]; }
        });
        ['style', 'width'].forEach(function (k) {
            if (!(k in patch)) { return; }
            var v = edgeStrokeValue(k, patch[k]);
            if (v) { e[k] = v; raiseVersion(canvas, 2); } else { delete e[k]; }
        });
        return e;
    }

    /**
     * edge の向きを反対にする（from と to を入れ替える。fromEnd / toEnd は「始点の側・終点の側」のまま —
     * 終点だけ矢じりの A→B は B→A になり、矢じりが A の側へ移る）。入れ替えた数を返す
     */
    function reverseEdges(canvas, ids) {
        assertWritable(canvas);
        var s = toSet(ids), n = 0;
        canvas.edges.forEach(function (e) {
            if (!s[e.id]) { return; }
            var f = e.from;
            e.from = e.to;
            e.to = f;
            n++;
        });
        return n;
    }

    function removeEdges(canvas, ids) {
        assertWritable(canvas);
        var s = toSet(ids);
        canvas.edges = canvas.edges.filter(function (e) { return !s[e.id]; });
    }

    // ── コピー・貼り付け ──

    /** 選んだ item と、両端がその中にある edge を取り出す（深いコピー） */
    function extractFragment(canvas, ids) {
        var s = toSet(ids);
        var items = canvas.items.filter(function (it) { return s[it.id]; }).map(clone);
        var edges = canvas.edges.filter(function (e) { return s[e.from] && s[e.to]; }).map(clone);
        return { items: items, edges: edges };
    }

    /**
     * fragment を dx, dy ずらして貼る（id は振り直し、edge の from / to も付け替える）。
     * この版が知らない種類の item・知らない欄もそのまま貼る（D2）。貼った item の id を返す。
     */
    function pasteFragment(canvas, fragment, dx, dy) {
        assertWritable(canvas);
        var map = Object.create(null);
        var ids = [];
        ((fragment && fragment.items) || []).forEach(function (r) {
            if (!r || typeof r !== 'object' || typeof r.type !== 'string' || !r.type) { return; }
            var it;
            if (isKnownItemType(r.type)) {
                var props = clone(r);
                props.id = null;
                props.x = num(r.x, 0) + num(dx, 0);
                props.y = num(r.y, 0) + num(dy, 0);
                delete props.index;   // addItem の「並びの位置」— 知らない欄の index（中身）は下の copyExtraKeys で残す
                it = copyExtraKeys(addItem(canvas, r.type, props), r, KNOWN_ITEM_KEYS[r.type]);
            } else {
                it = keepUnknownItem(r, canvas, null);
                it.id = uniqueId(canvas, 'i');
                it.x += num(dx, 0);
                it.y += num(dy, 0);
                canvas.items.push(it);
            }
            map[r.id] = it.id;
            ids.push(it.id);
        });
        ((fragment && fragment.edges) || []).forEach(function (r) {
            if (!r || !map[r.from] || !map[r.to]) { return; }
            var e = addEdge(canvas, map[r.from], map[r.to], {
                label: r.label, color: r.color, fromEnd: r.fromEnd, toEnd: r.toEnd, style: r.style, width: r.width
            });
            if (e) { copyExtraKeys(e, r, EDGE_KEYS); }
        });
        return ids;
    }

    // ── 幾何 ──

    /** rect（{x,y,w,h}・world 座標）に掛かる item の id。contain=true なら中に収まるものだけ */
    function itemsInRect(canvas, rect, contain) {
        var x1 = Math.min(rect.x, rect.x + rect.w), x2 = Math.max(rect.x, rect.x + rect.w);
        var y1 = Math.min(rect.y, rect.y + rect.h), y2 = Math.max(rect.y, rect.y + rect.h);
        var out = [];
        canvas.items.forEach(function (it) {
            var hit = contain
                ? (it.x >= x1 && it.y >= y1 && it.x + it.w <= x2 && it.y + it.h <= y2)
                : (it.x < x2 && it.x + it.w > x1 && it.y < y2 && it.y + it.h > y1);
            if (hit) { out.push(it.id); }
        });
        return out;
    }

    /** item 全体の外接矩形。0 件なら null */
    function getBounds(canvas, ids) {
        var s = ids ? toSet(ids) : null;
        var b = null;
        (canvas.items || []).forEach(function (it) {
            if (s && !s[it.id]) { return; }
            if (!b) { b = { minX: it.x, minY: it.y, maxX: it.x + it.w, maxY: it.y + it.h }; return; }
            b.minX = Math.min(b.minX, it.x); b.minY = Math.min(b.minY, it.y);
            b.maxX = Math.max(b.maxX, it.x + it.w); b.maxY = Math.max(b.maxY, it.y + it.h);
        });
        return b;
    }

    // ── 書き出し ──

    /** keys の順に欄を並べ、その後ろにこの版が知らない欄を元の順で（D2: 捨てない。__proto__ は書かない） */
    function ordered(obj, keys) {
        var o = {};
        keys.forEach(function (k) { if (obj[k] !== undefined) { o[k] = obj[k]; } });
        Object.keys(obj).forEach(function (k) {
            if (keys.indexOf(k) < 0 && k !== '__proto__' && obj[k] !== undefined) { o[k] = obj[k]; }
        });
        return o;
    }

    /**
     * 安定したキー順・2 スペースの JSON（末尾に改行）。この版より新しい version は書き出さない。
     * version は requiredVersion まで上げてから書く（D2: file の item・既定でない線を使った canvas は 2。下げない）
     */
    function serializeCanvas(canvas) {
        assertWritable(canvas);
        raiseVersion(canvas, requiredVersion(canvas));
        var c = ordered(canvas, CANVAS_KEYS);
        c.items = canvas.items.map(function (it) { return ordered(it, ITEM_KEYS); });
        c.edges = canvas.edges.map(function (e) { return ordered(e, EDGE_KEYS); });
        return JSON.stringify(c, null, 2) + '\n';
    }

    function clone(o) { return JSON.parse(JSON.stringify(o)); }

    // ── host 向けの補助 ──

    /**
     * 検索する文字（タイトル・付箋 / テキスト / 図形 / フレームの文字・矢印のラベル）を、どこの文字かと一緒に並びの順で返す。
     * [{ id, kind: 'title'|'item'|'edge', text }] — id は item / edge の id（タイトルは null）。
     * 検索の結果から当たった item を選ぶため（host の searchFilesStreaming・CLI の fractal-search が同じ並びで使う）。
     * 未知の version（読み取り専用）の中身も読む（形が今と違う欄は飛ばす）
     */
    function listSearchEntries(canvas) {
        var out = [];
        if (!canvas) { return out; }
        if (canvas.title) { out.push({ id: null, kind: 'title', text: String(canvas.title) }); }
        (Array.isArray(canvas.items) ? canvas.items : []).forEach(function (it) {
            if (it && typeof it.text === 'string' && it.text) {
                out.push({ id: it.id !== undefined && it.id !== null ? String(it.id) : null, kind: 'item', text: it.text });
            }
        });
        (Array.isArray(canvas.edges) ? canvas.edges : []).forEach(function (e) {
            if (e && typeof e.label === 'string' && e.label) {
                out.push({ id: e.id !== undefined && e.id !== null ? String(e.id) : null, kind: 'edge', text: e.label });
            }
        });
        return out;
    }

    /** 検索用の文字列（listSearchEntries の文字）を改行区切りで */
    function extractSearchText(canvas) {
        return listSearchEntries(canvas).map(function (e) { return e.text; }).join('\n');
    }

    /** リンクカードの link（重複なし・並び順） */
    function listLinks(canvas) {
        var seen = Object.create(null), out = [];
        ((canvas && canvas.items) || []).forEach(function (it) {
            if (it && it.type === 'link' && it.link && !seen[it.link]) { seen[it.link] = true; out.push(it.link); }
        });
        return out;
    }

    /** 画像の src（重複なし） */
    function listImageSrcs(canvas) {
        var seen = Object.create(null), out = [];
        ((canvas && canvas.items) || []).forEach(function (it) {
            if (it && it.type === 'image' && it.src && !seen[it.src]) { seen[it.src] = true; out.push(it.src); }
        });
        return out;
    }

    /** file の item（ファイルのカード — round2 D1）の src（重複なし・並び順）。開く・運ぶ・数える前に isSafeFileSrc で確かめる */
    function listFileSrcs(canvas) {
        var seen = Object.create(null), out = [];
        ((canvas && canvas.items) || []).forEach(function (it) {
            if (it && it.type === 'file' && typeof it.src === 'string' && it.src && !seen[it.src]) { seen[it.src] = true; out.push(it.src); }
        });
        return out;
    }

    /**
     * file の item の src として開く・運ぶ・数えるか（round2 D3・エッジケース「src に `..` が入っていたら開かない・数えない」）:
     * canvas からの相対パスで、スキーム（file: など）・絶対パス・ドライブ・`..` の段・空の段・制御文字を含まないもの。
     * 中身（ファイル・貼った clip）から来る値なので、host はこれを通った上で note の files/ の中かを確かめてから使う
     */
    function isSafeFileSrc(src) {
        if (typeof src !== 'string' || !src || /[\x00-\x1f\x7f]/.test(src)) { return false; }
        if (/^[a-z][a-z0-9+.-]*:/i.test(src) || /^[\\/]/.test(src)) { return false; }
        return src.split(/[\\/]/).every(function (seg) { return seg !== '' && seg !== '..'; });
    }

    /**
     * 読めない canvas（壊れた JSON）・未知の version の中身から、画像・ファイル（file の item）の src らしい文字列を拾う（重複なし）。
     * JSON として読まずに `"src": "…"` を全部拾う — 多めに数える側（消しすぎない）。
     * host が「ほかの canvas がまだ使っている画像・ファイル」を数えるときに使う（D6: 開けない canvas の画像・ファイルを消さない）。
     */
    function listImageSrcsLoose(text) {
        var seen = Object.create(null), out = [];
        var re = /"src"\s*:\s*"((?:[^"\\]|\\.)*)"/g;
        var s = String(text || ''), m;
        while ((m = re.exec(s)) !== null) {
            var v;
            try { v = JSON.parse('"' + m[1] + '"'); } catch (e) { v = m[1]; }
            if (typeof v === 'string' && v && !seen[v]) { seen[v] = true; out.push(v); }
        }
        return out;
    }

    /**
     * 書ける canvas の、この版が知らない部分（知らない種類の item まるごと・知っている種類の item / 矢印 / canvas の知らない欄）にある
     * src らしい文字列（listImageSrcsLoose と同じく "src" を深さに関係なく全部拾う。重複なし）。知っている画像・ファイルのカードの src は
     * 入れない（listImageSrcs / listFileSrcs）。D2: 新しい版が version を上げずに足した種類・欄が指す画像・ファイルを、Clean Unused Files・
     * 移動の後始末が「未使用」にしない・canvas を運ぶときに置いていかない（多めに数える側 — L-20261202-new-file-kind-sites）
     */
    function listUnknownSrcsLoose(canvas) {
        if (!canvas || typeof canvas !== 'object') { return []; }
        var parts = [];
        function addExtras(o, known) {
            if (!o || typeof o !== 'object') { return; }
            Object.keys(o).forEach(function (k) {
                if (known.indexOf(k) >= 0 || o[k] === undefined) { return; }
                try { parts.push('{' + JSON.stringify(k) + ':' + JSON.stringify(o[k]) + '}'); } catch (e) { /* 循環など — 数えない */ }
            });
        }
        (Array.isArray(canvas.items) ? canvas.items : []).forEach(function (it) {
            if (it && typeof it === 'object') { addExtras(it, isKnownItemType(it.type) ? KNOWN_ITEM_KEYS[it.type] : []); }
        });
        (Array.isArray(canvas.edges) ? canvas.edges : []).forEach(function (e) { addExtras(e, EDGE_KEYS); });
        addExtras(canvas, CANVAS_KEYS);
        return parts.length ? listImageSrcsLoose(parts.join(',')) : [];
    }

    /**
     * 中身の指紋（保存の楽観ロック — webview が「どの中身を元に編集したか」を host に伝える）。
     * 改行は \n にそろえてから数える（VS Code の文書は改行を文書の形に直すため — JSON としては同じ中身）。
     * cyrb53（53bit）。衝突は実用上起きない大きさ。
     */
    function hashText(text) {
        var s = String(text === undefined || text === null ? '' : text).replace(/\r\n?/g, '\n');
        var h1 = 0xdeadbeef, h2 = 0x41c6ce57;
        for (var i = 0; i < s.length; i++) {
            var ch = s.charCodeAt(i);
            h1 = Math.imul(h1 ^ ch, 2654435761);
            h2 = Math.imul(h2 ^ ch, 1597334677);
        }
        h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
        h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
        return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
    }

    /** 画像の src を書き換える（map: 旧 src → 新 src）。書き換えた数を返す（移動・複製で名前が変わったとき） */
    function rewriteImageSrcs(canvas, map) {
        var n = 0;
        ((canvas && canvas.items) || []).forEach(function (it) {
            if (it && it.type === 'image' && it.src && Object.prototype.hasOwnProperty.call(map, it.src)) {
                it.src = String(map[it.src]); n++;
            }
        });
        return n;
    }

    /** file の item の src を書き換える（map: 旧 src → 新 src。name・size は変えない）。書き換えた数を返す（移動・複製 — round2 D10） */
    function rewriteFileSrcs(canvas, map) {
        var n = 0;
        ((canvas && canvas.items) || []).forEach(function (it) {
            if (it && it.type === 'file' && it.src && Object.prototype.hasOwnProperty.call(map, it.src)) {
                it.src = String(map[it.src]); n++;
            }
        });
        return n;
    }

    var _api = {
        CURRENT_VERSION: CURRENT_VERSION,
        BASE_VERSION: BASE_VERSION,
        ITEM_TYPES: ITEM_TYPES.slice(),
        SHAPES: SHAPES.slice(),
        DEFAULTS: DEFAULTS,
        UPGRADERS: UPGRADERS,
        createCanvas: createCanvas,
        createItem: createItem,
        createEdge: createEdge,
        parseCanvas: parseCanvas,
        fromObject: fromObject,
        upgradeCanvas: upgradeCanvas,
        normalizeCanvas: normalizeCanvas,
        requiredVersion: requiredVersion,
        isKnownItemType: isKnownItemType,
        isWritable: isWritable,
        uniqueId: uniqueId,
        findItem: findItem,
        findEdge: findEdge,
        addItem: addItem,
        updateItem: updateItem,
        moveItems: moveItems,
        removeItems: removeItems,
        bringToFront: bringToFront,
        sendToBack: sendToBack,
        isFrontmost: isFrontmost,
        isBackmost: isBackmost,
        EDGE_ENDS: EDGE_ENDS.slice(),
        EDGE_END_DEFAULTS: { fromEnd: EDGE_END_DEFAULTS.fromEnd, toEnd: EDGE_END_DEFAULTS.toEnd },
        edgeEnds: edgeEnds,
        EDGE_STYLES: EDGE_STYLES.slice(),
        EDGE_WIDTHS: EDGE_WIDTHS.slice(),
        EDGE_STROKE_DEFAULTS: { style: EDGE_STROKE_DEFAULTS.style, width: EDGE_STROKE_DEFAULTS.width },
        edgeStroke: edgeStroke,
        addEdge: addEdge,
        updateEdge: updateEdge,
        reverseEdges: reverseEdges,
        removeEdges: removeEdges,
        extractFragment: extractFragment,
        pasteFragment: pasteFragment,
        itemsInRect: itemsInRect,
        getBounds: getBounds,
        serializeCanvas: serializeCanvas,
        clone: clone,
        listSearchEntries: listSearchEntries,
        extractSearchText: extractSearchText,
        listLinks: listLinks,
        listImageSrcs: listImageSrcs,
        listFileSrcs: listFileSrcs,
        isSafeFileSrc: isSafeFileSrc,
        listImageSrcsLoose: listImageSrcsLoose,
        listUnknownSrcsLoose: listUnknownSrcsLoose,
        hashText: hashText,
        rewriteImageSrcs: rewriteImageSrcs,
        rewriteFileSrcs: rewriteFileSrcs
    };

    // CommonJS + global 両対応（webview では window.CanvasModel として使用）
    if (typeof module !== 'undefined' && module.exports) {
        module.exports = _api;
    }
    if (typeof window !== 'undefined') {
        window.CanvasModel = _api;
    }
})();
