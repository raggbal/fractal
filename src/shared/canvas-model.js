// canvas-model — キャンバス（.canvas）の正典モデル（spec 20261201-1713-canvas / ADR-0016）
//
// 🔴 canvas の item・edge を作る関数はここ 1 つに限る（L-20261109-new-out-node-format）。
//    host（notes-file-manager / outlinerProvider 相当）・MCP・webview はすべてこのファイルを呼ぶ。
//
// 形（D1）:
//   { version: 1 | 2 | 3, id, title, items: [{ id, type, x, y, w, h, text?, color?, shape?, sections?, link?, src?, name?, size?, layer? }],
//     edges: [{ id, from?, fromAnchor?, fromPoint?, to?, toAnchor?, toPoint?, label?, color?, fromEnd?, toEnd?, style?, width?, route?, layer? }],
//     layers?: [{ id, name, visible, locked }] }
//   - 重なり順は items の並び順（後ろほど手前）。spec 20261207-1141-canvas-layers D6: レイヤーがあればレイヤーの順（layers の並び =
//     奥から手前）が先で、同じレイヤーの中が items の並び。D1: item・線の layer = レイヤーの id（無い・知らない id = 一番奥の既定の
//     レイヤー — 知らない id は残す）。layers・layer を使った canvas は version 2（rc.9 は知らない欄として残す — 下の「── レイヤー ──」）
//   - 表示位置（スクロール・ズーム）はファイルに入れない（webview の状態）
//   - リンクカードは link（fractal://…）だけを持ち、タイトル・冒頭はファイルに持たない（D2）
//   - 画像は src に相対パス（D5）
//   - edge の fromEnd / toEnd は始点（from の側）・終点（to の側）の矢じり（'none' | 'arrow'）。任意の欄（version は 1 のまま —
//     ADR-0016 Consequences）。無い = 最初の版の描き方（始点 'none'・終点 'arrow'）。既定と同じ値は書かない。この版が作る・変えるときは
//     知らない値も書かない（= 既定）— 読んだ知らない値は残す（下の spec 20261207-1140-canvas-lines D1）
//   - spec 20261207-0011-canvas-round2 D1: ファイルのカード { type:'file', src, name, size }（src = canvas からの相対パス — 実体は
//     note の files/。name = 置いたときのファイル名・size = バイト数）。D4: edge の style（'solid'|'dashed'|'dotted'）・
//     width（'thin'|'normal'|'thick'）は fromEnd と同じく任意の欄（既定 'solid' / 'normal' と同じ値は書かない・知らない値は fromEnd と同じ）
//   - D2: file の item か既定でない style / width を使った canvas だけ version 2 で書く（使っていなければ 1 のまま。一度 2 に
//     なったら下げない）。version 2 を知らない版（1.4.3-rc.8 まで）はそれを読み取り専用で開くので、新しい種類・欄が黙って消えない
//   - D2: この版が知らない item の種類・欄は捨てずに残す（読み・書き出し・コピー貼り付け）。知らない種類の item は動かす・消す・
//     重なり順・矢印だけ（中身は変えない）。知らない item・欄は version を変えない（書いた版が決めた version のまま）
//   - spec 20261207-1140-canvas-lines D1: 線の端（始点 = from の側・終点 = to の側）は「item に付く」か「点」のどちらか。
//     付く端 = from / to（item の id）+ 任意の fromAnchor / toAnchor（付く位置 = item の箱の中の割合 { x, y, item }・0〜1。item = 持ち主の
//     item の id — rc.9 の「向きを反対にする」は from / to だけを入れ替えるので、読むときに持ち主の端へ戻す: anchorsSwapped。無い = 中心 —
//     今までの描き方: 中心どうしを結ぶ向きで箱の縁で切る。中心と同じ値は書かない）。点の端 = from / to を持たず fromPoint / toPoint
//     （world 座標 { x, y }）。D6: route = 'elbow'（自動で直角に折れる）| 'curve'（なめらかな曲線）。無い = 'straight'（直線 — 書かない）
//   - D1 の version: 点の端（片方でも）を持つ canvas は 3（rc.9 の normalizeCanvas は端の item が無い線を捨てる — rc.9 では読み取り
//     専用）。付く位置・route だけなら 2（rc.9 は知らない欄を残す）。知っている欄の知らない値（item の shape・線の fromEnd / toEnd /
//     style / width / route、形の違う付く位置・付く位置の知らない欄）も捨てずに残し、描くときは既定で描く（以後は版を上げずに値を足せる）。
//     そのうち rc.9 が既定に直して捨てるもの（shape・fromEnd・toEnd・style・width で rc.9 の一覧 RC9_VALUES に無い値 — この版の一覧に
//     足した値も）を持つ canvas も 3（AC-7: rc.9 で開いても消えない）
//   - D8: item を消すと、それに付いていた線も消す。ただし片方だけ付いていた線（もう片方が点）は、消した側の端をその場の点にして残す
//   - spec 20261207-1142-canvas-shapes-uml D3: 図形の sections = クラスの区画 [名前, 属性, 操作]（名前は text が正典）。sections だけを
//     持つ図形（クラスから形を変えたもの）の canvas は version 2（rc.9 は知らない欄として残す）、新しい shape の値・矢じりの形は 3
//   - spec 20261207-1143-canvas-icon-libraries D2: アイコン = アイコン集から置いた画像 { type:'image', src, label, icon: { library, path } }
//     （label = 下に出す名前・icon = どの集のどのファイルから来たか）。label・icon を持つ canvas は version 2（rc.9 は知らない欄として
//     残し、画像としては見える — IC-AC-2）
//
// 不変条件:
//   - items・edges の id は 1 枚の中で一意（normalize で重複は振り直す）
//   - edge の両端は「存在する item を指す from / to」か「数の x・y を持つ fromPoint / toPoint」（どちらも無い端の edge は捨てる。
//     item を消すと付いていた edge も消す — D8 の線は点にして残す）。from と to は同じ item を指さない（自分へのループは作らない）
//   - この版より新しい version（CURRENT_VERSION より上）は読み取り専用（mutator / serialize が例外を投げる — D9）
//
// 形を変えるときは、足すだけ（古い形もそのまま読める）なら新しい種類・欄を使ったときだけ version を上げる（D2 —
// requiredVersion）。古い形を読み替える必要があるときは UPGRADERS に「旧 version → 次の version」の関数を 1 つ足す（ADR-0016）。

(function () {
    'use strict';

    /**
     * この版が読み書きできるいちばん新しい version（D2: 新しい種類・欄を使った canvas だけ上げて書く — requiredVersion。
     * 3 = 点の端の線・rc.9 が既定に直す知らない値 — spec 20261207-1140-canvas-lines D1）
     */
    var CURRENT_VERSION = 3;
    /** 新しい種類・欄を使っていない canvas の version（古い版でも編集できる形 — D2。新しい canvas もこれ） */
    var BASE_VERSION = 1;
    var ITEM_TYPES = ['sticky', 'text', 'shape', 'frame', 'image', 'link', 'file'];
    /**
     * 図形の形（item type 'shape' の shape — spec 20261207-1142-canvas-shapes-uml D1）。分類（パレット・浮くパネルの「形」の並び）ごと。
     * 基本は接頭辞なし（今までの rect / ellipse / diamond はそのまま）、フローチャートは 'flow-'、UML は 'uml-'。rc.9 が知らない値
     * （RC9_VALUES.shape に無い値）を使う canvas は version 3（requiredVersion — rc.9 は四角に直して捨てるので読み取り専用にする）
     */
    var SHAPE_GROUPS = [
        { id: 'basic', shapes: ['rect', 'rounded', 'ellipse', 'diamond', 'triangle', 'parallelogram', 'hexagon', 'cylinder', 'cloud', 'callout'] },
        { id: 'flowchart', shapes: ['flow-process', 'flow-decision', 'flow-terminator', 'flow-data', 'flow-document', 'flow-database'] },
        { id: 'uml', shapes: ['uml-class', 'uml-interface', 'uml-actor', 'uml-usecase', 'uml-component', 'uml-package', 'uml-note',
            'uml-lifeline', 'uml-activation', 'uml-start', 'uml-end', 'uml-fork'] }
    ];
    var SHAPES = SHAPE_GROUPS.reduce(function (a, g) { return a.concat(g.shapes); }, []);
    /**
     * 形ごとの既定の大きさ・色（無い形は DEFAULTS.shape — 160 × 100・blue）。置く・つなぐときに使う（createItem・webview の置き方）
     */
    var SHAPE_DEFAULTS = {
        triangle: { w: 140, h: 120 },
        cylinder: { w: 120, h: 140 },
        cloud: { w: 180, h: 120 },
        callout: { w: 180, h: 110 },
        'flow-terminator': { w: 160, h: 64 },
        'flow-database': { w: 120, h: 140 },
        'uml-class': { w: 200, h: 150 },
        'uml-interface': { w: 100, h: 100 },
        'uml-actor': { w: 72, h: 120 },
        'uml-usecase': { w: 180, h: 90 },
        'uml-component': { w: 180, h: 100 },
        'uml-package': { w: 220, h: 160 },
        'uml-note': { w: 160, h: 100, color: 'yellow' },
        'uml-lifeline': { w: 120, h: 340 },
        'uml-activation': { w: 16, h: 100 },
        'uml-start': { w: 36, h: 36 },
        'uml-end': { w: 36, h: 36 },
        'uml-fork': { w: 140, h: 10 }
    };
    /**
     * 生存線（uml-lifeline — D4）: 上の名前の箱の高さ（world px。item の h = 名前の箱 + 点線の長さ）と点線の長さの範囲（spec のエッジケース:
     * 40px 〜 20000px）。h はいつもこの範囲に収める（createItem・updateItem）
     */
    var LIFELINE_HEAD = 40;
    var LIFELINE_MIN_LENGTH = 40;
    var LIFELINE_MAX_LENGTH = 20000;
    /** クラス（uml-class — D3）の区画: [名前, 属性, 操作]（sections の欄。名前 = text — 古い版でも名前は見える） */
    var CLASS_SECTIONS = 3;
    /**
     * 実行中の箱（uml-activation — D4）が生存線に付いているとみなす、箱の真ん中の x と点線の x の差（world px — 吸い付いた箱は同じ x。
     * 偶数でない幅の丸めの 0.5px を含む）。生存線を動かすと付いている箱も一緒に動く（webview の movingIds）
     */
    var ACTIVATION_ATTACH_TOL = 1;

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
    // label・icon（spec 20261207-1143-canvas-icon-libraries D2）は rc.9 が知らない欄として後ろに書く所と同じ並び（rc.9 で読んで書いても同じ文字列）
    var ITEM_KEYS = ['id', 'type', 'x', 'y', 'w', 'h', 'text', 'color', 'shape', 'sections', 'link', 'src', 'name', 'size', 'label', 'icon'];
    var EDGE_KEYS = ['id', 'from', 'fromAnchor', 'fromPoint', 'to', 'toAnchor', 'toPoint', 'label', 'color', 'fromEnd', 'toEnd', 'style', 'width', 'route'];
    /**
     * 種類ごとにこの版が知っている欄（createItem が作る欄）。ITEM_KEYS に載っていても、その種類が使わない欄（画像の text・name・size、
     * 付箋の link・src など）は知らない欄として残す（D2: 新しい版がその種類に足した欄を、version を上げなくても消さない）
     */
    var ITEM_COMMON_KEYS = ['id', 'type', 'x', 'y', 'w', 'h', 'color'];
    var KNOWN_ITEM_KEYS = {
        sticky: ITEM_COMMON_KEYS.concat(['text']),
        text: ITEM_COMMON_KEYS.concat(['text']),
        shape: ITEM_COMMON_KEYS.concat(['text', 'shape', 'sections']),
        frame: ITEM_COMMON_KEYS.concat(['text']),
        // spec 20261207-1143-canvas-icon-libraries D2: アイコン（アイコン集から置いた画像）の名前と、どの集のどのファイルから来たか
        image: ITEM_COMMON_KEYS.concat(['src', 'label', 'icon']),
        link: ITEM_COMMON_KEYS.concat(['link']),
        file: ITEM_COMMON_KEYS.concat(['src', 'name', 'size'])
    };

    /**
     * edge の端（fromEnd / toEnd）の形と、欄が無いときの形（= 最初の版の描き方: 終点だけ矢じり）。spec 20261207-1142-canvas-shapes-uml D5:
     * 'triangle' = 白抜きの三角（汎化）・'diamond' = 白抜きのひし形（集約）・'diamond-filled' = 塗りのひし形（コンポジション）。rc.9 が
     * 知らない値（RC9_VALUES.end に無い値）を使う canvas は version 3（rc.9 は既定に直して捨てる）
     */
    var EDGE_ENDS = ['none', 'arrow', 'triangle', 'diamond', 'diamond-filled'];
    var EDGE_END_DEFAULTS = { fromEnd: 'none', toEnd: 'arrow' };

    /** edge の線の種類・太さ（D4）と、欄が無いときの形（= 今までの描き方: 実線・ふつう） */
    var EDGE_STYLES = ['solid', 'dashed', 'dotted'];
    var EDGE_WIDTHS = ['thin', 'normal', 'thick'];
    var EDGE_STROKE_DEFAULTS = { style: 'solid', width: 'normal' };

    /** 線の形（spec 20261207-1140-canvas-lines D6）と、欄が無いときの形（= 今までの描き方: 直線。知らない値も直線で描く） */
    var EDGE_ROUTES = ['straight', 'elbow', 'curve'];
    var EDGE_ROUTE_DEFAULT = 'straight';
    /** D2: 付ける item の中心から幅・高さのこの割合以内で離すと中心に吸い付く（付く位置を書かない） */
    var CENTER_SNAP = 0.2;

    /**
     * 1.4.3-rc.9（version 2 まで書く版）が知っている値（spec 20261207-1140-canvas-lines D1 / AC-7・ADR-0016）。rc.9 はこれに無い値を
     * 既定に直して捨てるので、無い値を使う canvas は version 3 で書く（requiredVersion — rc.9 では読み取り専用）。🔴 この版の一覧
     * （SHAPES・EDGE_ENDS・EDGE_STYLES・EDGE_WIDTHS）に値を足しても、ここは変えない（足した値を使う canvas が version 1 / 2 で書かれ、
     * rc.9 で上書きされて消えるのを防ぐ — L-20261203-old-version-drops-unknown-kind）
     */
    var RC9_VALUES = {
        shape: ['rect', 'ellipse', 'diamond'],
        end: ['none', 'arrow'],
        style: ['solid', 'dashed', 'dotted'],
        width: ['thin', 'normal', 'thick']
    };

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
     * 知っている欄の知らない値か（spec 20261207-1140-canvas-lines D1）: 無い（undefined / null / ''）でも、この版が知っている値（list）
     * でもない値。読み・貼り付けでは捨てずに残し（新しい版が足した値かもしれない）、描くときは既定で描く。この版が書く値（作る・変える）
     * は知っている値だけ
     */
    function isUnknownValue(v, list) {
        return v !== undefined && v !== null && v !== '' && list.indexOf(v) < 0;
    }

    function clamp01(n) { return n < 0 ? 0 : (n > 1 ? 1 : n); }

    /** 点（{ x, y } — x・y が数）。違う形なら null */
    function pointValue(p) {
        if (!p || typeof p !== 'object' || Array.isArray(p)) { return null; }
        var x = num(p.x, NaN), y = num(p.y, NaN);
        return isFinite(x) && isFinite(y) ? { x: x, y: y } : null;
    }

    /** 付く位置（item の箱の中の割合 { x, y } — 0〜1 に丸める）。違う形（知らない値）なら null = 中心として描く（D1） */
    function anchorValue(a) {
        var v = pointValue(a);
        return v ? { x: clamp01(v.x), y: clamp01(v.y) } : null;
    }

    /**
     * 付く位置の欄に書く値（D1 / D2）: 知っている形（x・y が数）は 0〜1 に丸め、item = 持ち主の item の id（itemId — 下の anchorsSwapped）を
     * 書く。中心（既定と同じ — 欄が無いのと同じ描き方）は書かない（undefined）— ただし keepUnknown（読み・貼り付け）では、x・y・item の
     * ほかの欄（新しい版が足した欄）を持つ中心は残す（描くときは中心 — D1「知っている欄の知らない値も捨てずに残す」）。
     * 違う形（知らない値）は keepUnknown のときだけそのまま残し、ほか（作る・変える）は書かない
     */
    function anchorFieldValue(a, keepUnknown, itemId) {
        var v = anchorValue(a);
        if (v) {
            if (v.x === 0.5 && v.y === 0.5 && !(keepUnknown && hasExtraAnchorKeys(a))) { return undefined; }
            var o = clone(a);
            o.x = v.x;
            o.y = v.y;
            if (itemId) { o.item = String(itemId); }
            return o;
        }
        return keepUnknown && a !== undefined && a !== null && a !== '' ? clone(a) : undefined;
    }

    /** 付く位置が x・y・item のほかの欄を持つか（この版が知らない欄 — 新しい版が足したもの） */
    function hasExtraAnchorKeys(a) {
        return Object.keys(a).some(function (k) { return k !== 'x' && k !== 'y' && k !== 'item'; });
    }

    /** 付く位置に書いた持ち主の item の id（item の欄。無い・違う形なら ''） */
    function anchorOwner(a) {
        return a && typeof a === 'object' && !Array.isArray(a) && a.item !== undefined && a.item !== null ? String(a.item) : '';
    }

    /**
     * 付く位置が反対の端の item のものになっているか（spec 20261207-1140-canvas-lines D1 2026-12-07 追記）: rc.9 の「矢印の向きを反対に
     * する」（reverseEdges）は from / to だけを入れ替え、rc.9 が知らない fromAnchor / toAnchor はそのまま残す。付く位置の item（持ち主）が
     * 反対の端を指し、自分の端を指すものが無ければ入れ替わっている — 読む・貼るときに入れ替えて直す。from / to は整えた後の id
     * （点の端・無い item は ''）
     */
    function anchorsSwapped(r, from, to) {
        var fo = anchorOwner(r && r.fromAnchor), tw = anchorOwner(r && r.toAnchor);
        if ((fo && fo === from) || (tw && tw === to)) { return false; }
        return !!((fo && to && fo === to) || (tw && from && tw === from));
    }

    /** 点の端の欄に書く値: x・y を数にした写し（ほかの欄はそのまま）。違う形なら null（その端は無い） */
    function pointFieldValue(p) {
        var v = pointValue(p);
        if (!v) { return null; }
        var o = clone(p);
        o.x = v.x;
        o.y = v.y;
        return o;
    }

    /** item の id の欄（from / to）の文字（無い・空なら ''） */
    function endIdOf(v) { return v === undefined || v === null ? '' : String(v); }

    /** edge の which（'from' | 'to'）の端が点か（item を指さず、数の x・y の点を持つ） */
    function isPointEnd(e, which) {
        return !!e && endIdOf(e[which]) === '' && !!pointValue(e[which + 'Point']);
    }

    /** 線が点の端を持つか（D1: 範囲選択・線ごと動かす・矢印キーで動かすのはこの線） */
    function edgeHasFreeEnd(e) { return isPointEnd(e, 'from') || isPointEnd(e, 'to'); }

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

    // ── 図形の形（spec 20261207-1142-canvas-shapes-uml）──

    /** type（と図形の形 props.shape）の既定の大きさ・色 { w, h, color }（置く・つなぐ — 形ごとの大きさは SHAPE_DEFAULTS） */
    function defaultSize(type, props) {
        var d = DEFAULTS[type] || DEFAULTS.shape;
        var s = type === 'shape' && props && SHAPE_DEFAULTS[props.shape] ? SHAPE_DEFAULTS[props.shape] : null;
        return { w: s ? s.w : d.w, h: s ? s.h : d.h, color: (s && s.color) || d.color };
    }

    /** 生存線か（item type 'shape' の shape 'uml-lifeline' — D4） */
    function isLifeline(it) { return !!it && it.type === 'shape' && it.shape === 'uml-lifeline'; }

    /** 実行中の箱か（uml-activation — D4） */
    function isActivation(it) { return !!it && it.type === 'shape' && it.shape === 'uml-activation'; }

    /** UML のクラスか（uml-class — D3） */
    function isClassShape(it) { return !!it && it.type === 'shape' && it.shape === 'uml-class'; }

    /** 生存線の h の範囲（名前の箱 + 点線の長さ 40〜20000 — D4） */
    function clampLifelineHeight(h) {
        var lo = LIFELINE_HEAD + LIFELINE_MIN_LENGTH, hi = LIFELINE_HEAD + LIFELINE_MAX_LENGTH;
        var n = num(h, lo);
        return n < lo ? lo : (n > hi ? hi : n);
    }

    /** 区画の欄が知っている形（文字の並び）か */
    function isKnownSections(v) {
        return Array.isArray(v) && v.every(function (s) { return typeof s === 'string'; });
    }

    /**
     * sections（クラスの区画 — D3）の欄に書く値。知っている形（文字の並び）なら写し、クラスなら 3 つに満たない分を '' で埋めて
     * 最初（名前）を name（= text）にそろえる（text が名前の正典 — 古い版が名前を変えても名前は text）。無い（undefined / null）なら
     * クラスは [name, '', '']・ほかの形は書かない（undefined）。知らない形の値は undefined（読み・貼り付けは keepUnknownItemValues が残す）
     */
    function sectionsFieldValue(v, name, isClass) {
        if (isKnownSections(v)) {
            var out = v.slice();
            if (isClass) {
                while (out.length < CLASS_SECTIONS) { out.push(''); }
                out[0] = str(name);
            }
            return out;
        }
        if ((v === undefined || v === null) && isClass) { return [str(name), '', '']; }
        return undefined;
    }

    /**
     * クラスの区画の文字 [名前, 属性, 操作]（描く・書く欄 — 名前は text。sections が知らない形・文字でない区画は '' として描く）。
     * クラスでない item にも使える（区画の欄を持たなければ [text, '', '']）
     */
    function classSections(it) {
        var s = it && Array.isArray(it.sections) ? it.sections : [];
        var out = [str(it && it.text)];
        for (var i = 1; i < CLASS_SECTIONS; i++) { out.push(typeof s[i] === 'string' ? s[i] : ''); }
        return out;
    }

    /**
     * クラスの index 番目の区画をこの版が書けるか（setClassSection・webview の書き始め）。名前（0 = text）はいつも書ける。属性・操作は
     * 区画の欄が無い・文字の並びの区画が文字か空のときだけ — 欄が並びでない・その区画が文字でない（新しい版の形 — 描くときは ''）なら
     * 書かない（書くと中身が黙って消え、中の画像も「使っている」から外れる — keepUnknownItemValues が残し listUnknownSrcsLoose が数える形）
     */
    function isEditableClassSection(it, index) {
        var i = Math.floor(num(index, -1));
        if (!isClassShape(it) || i < 0 || i >= CLASS_SECTIONS) { return false; }
        if (i === 0) { return true; }
        var s = it.sections;
        if (s === undefined || s === null) { return true; }
        return Array.isArray(s) && (s[i] === undefined || typeof s[i] === 'string');
    }

    /** 図形の item の欄をそろえる（生存線の h を範囲に・クラスの区画の欄。createItem・updateItem の後） */
    function settleShapeItem(it) {
        if (!it || it.type !== 'shape') { return it; }
        if (it.shape === 'uml-lifeline') { it.h = clampLifelineHeight(it.h); }
        var sv = sectionsFieldValue(it.sections, it.text, it.shape === 'uml-class');
        if (sv !== undefined) { it.sections = sv; }
        return it;
    }

    // ── アイコン（spec 20261207-1143-canvas-icon-libraries D2 / D6）──

    /**
     * アイコンか: アイコン集から置いた画像（image の item で icon がオブジェクト）か、名前（label — 文字）を持つ画像。下に名前を描き、
     * 名前を書ける（webview の startEdit・浮くパネルの「名前を変える」）。icon・label の知らない形（新しい版の形）だけなら今までの画像
     */
    function isIconImage(it) {
        return !!it && it.type === 'image' && (isPlainObject(it.icon) || typeof it.label === 'string');
    }

    /**
     * D6: アイコンの名前は箱の下に描く（webview の .canvas-icon-label — 箱の下 ICON_LABEL_GAP・1 行 ICON_LABEL_LINE・折り返さない。行の数は
     * label の改行の数）。線の端はこの帯の下で切る（下へつないだ線が名前を横切らない — 名前を押せる・書ける）: edgeEnd の band
     */
    var ICON_LABEL_GAP = 4;
    var ICON_LABEL_LINE = 16;
    /** 名前の下と線の端の間のすき間（矢じりの先が名前に触れない） */
    var ICON_LABEL_CLEAR = 4;
    var ICON_LABEL_MAX_LINES = 50;

    /** アイコンの名前の帯の高さ（world px — 箱の下の辺から線の端まで）。名前が空・無いアイコン・アイコンでない item は 0 */
    function iconLabelBand(it) {
        if (!isIconImage(it) || typeof it.label !== 'string' || !it.label) { return 0; }
        var lines = Math.min(ICON_LABEL_MAX_LINES, it.label.split('\n').length);
        return ICON_LABEL_GAP + lines * ICON_LABEL_LINE + ICON_LABEL_CLEAR;
    }

    /**
     * icon の欄に書く値（D2: { library: 集のフォルダの名前, path: 集のフォルダからの相対パス }）。オブジェクトなら写し（この版が知らない欄も残す）、
     * ほかは undefined（作る・変えるでは書かない。読み・貼り付けで知らない形を残すのは keepUnknownItemValues）
     */
    function iconFieldValue(v) {
        return isPlainObject(v) ? clone(v) : undefined;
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
        // 図形は形ごとの既定の大きさ・色（spec 20261207-1142-canvas-shapes-uml — 知らない形は四角の既定）
        var size = type === 'shape' ? defaultSize(type, { shape: SHAPES.indexOf(props.shape) >= 0 ? props.shape : d.shape }) : d;
        var item = {
            id: props.id ? String(props.id) : uniqueId(canvas, 'i'),
            type: type,
            x: num(props.x, 0),
            y: num(props.y, 0),
            w: Math.max(MIN_SIZE, num(props.w, size.w)),
            h: Math.max(MIN_SIZE, num(props.h, size.h))
        };
        if (type === 'sticky' || type === 'text' || type === 'shape' || type === 'frame') {
            item.text = props.text !== undefined ? str(props.text) : d.text;
        }
        if (type === 'sticky' || type === 'shape') {
            item.color = props.color ? str(props.color) : size.color;
        } else if (props.color) {
            item.color = str(props.color);
        }
        if (type === 'shape') {
            item.shape = SHAPES.indexOf(props.shape) >= 0 ? props.shape : d.shape;
            // D3: クラスの区画（[名前, 属性, 操作] — 名前 = text）。ほかの形でも知っている形の sections は残す（形を戻すと区画も戻る）
            var sections = sectionsFieldValue(props.sections, item.text, item.shape === 'uml-class');
            if (sections !== undefined) { item.sections = sections; }
            settleShapeItem(item);
        }
        if (type === 'link') { item.link = str(props.link); }
        if (type === 'image' || type === 'file') { item.src = str(props.src); }
        if (type === 'image') {
            // spec 20261207-1143-canvas-icon-libraries D2: アイコンの名前（label — 下に出す）・どの集のどのファイルから来たか（icon）
            if (typeof props.label === 'string') { item.label = props.label; }
            var icon = iconFieldValue(props.icon);
            if (icon !== undefined) { item.icon = icon; }
        }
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
     * それ以外（既定と同じ・知らない値・無い）は undefined = 欄を書かない（読むときは既定 — 最初の版の描き方）。
     * keepUnknown（読み・貼り付け — spec 20261207-1140-canvas-lines D1）なら知らない値もそのまま残す（描くときは既定）
     */
    function edgeEndValue(key, v, keepUnknown) {
        if (keepUnknown && isUnknownValue(v, EDGE_ENDS)) { return clone(v); }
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
    function edgeStrokeValue(key, v, keepUnknown) {
        var list = key === 'style' ? EDGE_STYLES : EDGE_WIDTHS;
        if (keepUnknown && isUnknownValue(v, list)) { return clone(v); }   // 読み・貼り付けは知らない値も残す（D1 — edgeEndValue と同じ）
        return (list.indexOf(v) >= 0 && v !== EDGE_STROKE_DEFAULTS[key]) ? v : undefined;
    }

    /**
     * edge の route（線の形 — spec 20261207-1140-canvas-lines D6）に書く値: 'elbow' | 'curve' だけ（'straight' は既定 — 書かない）。
     * keepUnknown（読み・貼り付け）なら知らない値も残す（直線で描く — D1）
     */
    function edgeRouteValue(v, keepUnknown) {
        if (keepUnknown && isUnknownValue(v, EDGE_ROUTES)) { return clone(v); }
        return (EDGE_ROUTES.indexOf(v) >= 0 && v !== EDGE_ROUTE_DEFAULT) ? v : undefined;
    }

    /** edge の線の形（欄が無い・知らない値なら 'straight'）。描画とメニューはこれで読む */
    function edgeRoute(e) {
        return e && EDGE_ROUTES.indexOf(e.route) >= 0 ? e.route : EDGE_ROUTE_DEFAULT;
    }

    /** edge の線の形 { style, width }（欄が無い・知らない値なら既定）。描画（線・曲線・矢じり・ミニマップ）とメニューはこれで読む */
    function edgeStroke(e) {
        return {
            style: e && EDGE_STYLES.indexOf(e.style) >= 0 ? e.style : EDGE_STROKE_DEFAULTS.style,
            width: e && EDGE_WIDTHS.indexOf(e.width) >= 0 ? e.width : EDGE_STROKE_DEFAULTS.width
        };
    }

    /**
     * edge を 1 つ作る（canvas には入れない）。from / to = 付ける item の id（null・'' = 点の端 — props.fromPoint / toPoint の { x, y }）。
     * props: label・color・fromEnd・toEnd・style・width・route・fromAnchor / toAnchor（付く端の付く位置 — 0〜1 に丸め、中心は書かない）。
     * 端があるか・item があるかは確かめない（addEdge が確かめる）
     */
    function createEdge(from, to, props, canvas) {
        return buildEdge(from, to, props, canvas, false);
    }

    /** createEdge の中身。keepUnknown = 知らない値も残す（読み・貼り付け — spec 20261207-1140-canvas-lines D1） */
    function buildEdge(from, to, props, canvas, keepUnknown) {
        props = props || {};
        var e = { id: props.id ? String(props.id) : uniqueId(canvas, 'e') };
        setEndFields(e, 'from', from, props.fromAnchor, props.fromPoint, keepUnknown);
        setEndFields(e, 'to', to, props.toAnchor, props.toPoint, keepUnknown);
        if (props.label) { e.label = str(props.label); }
        if (props.color) { e.color = str(props.color); }
        var fromEnd = edgeEndValue('fromEnd', props.fromEnd, keepUnknown), toEnd = edgeEndValue('toEnd', props.toEnd, keepUnknown);
        if (fromEnd !== undefined) { e.fromEnd = fromEnd; }
        if (toEnd !== undefined) { e.toEnd = toEnd; }
        var style = edgeStrokeValue('style', props.style, keepUnknown), width = edgeStrokeValue('width', props.width, keepUnknown);
        if (style !== undefined) { e.style = style; }
        if (width !== undefined) { e.width = width; }
        var route = edgeRouteValue(props.route, keepUnknown);
        if (route !== undefined) { e.route = route; }
        return e;
    }

    /**
     * edge の which（'from' | 'to'）の端の欄: item の id があれば付く端（+ 付く位置。持ち主の item = その id — 貼った線は貼った item に
     * 書き直す）、無ければ点の端（point の形が違えば欄を書かない）
     */
    function setEndFields(e, which, itemId, anchor, point, keepUnknown) {
        var id = endIdOf(itemId);
        if (id) {
            e[which] = id;
            var a = anchorFieldValue(anchor, keepUnknown, id);
            if (a !== undefined) { e[which + 'Anchor'] = a; }
            return;
        }
        var p = pointFieldValue(point);
        if (p) { e[which + 'Point'] = p; }
    }

    // ── version（D2）──

    /**
     * この中身を書くのに要る version:
     *  - 3: 点の端を持つ線（spec 20261207-1140-canvas-lines D1 — rc.9 の normalizeCanvas は端の item が無い線を捨てる）・rc.9 が知らない
     *    値（図形の shape・線の fromEnd / toEnd / style / width — rc.9 は既定に直して捨てる。AC-7）。rc.9 が知っているかは rc.9 の一覧
     *    （RC9_VALUES）で決める（この版の一覧に足した値も 3 — rc.9 は知らない）
     *    spec 20261207-1142-canvas-shapes-uml D1 / D5 の図形の形・矢じりの形（三角・ひし形）も rc.9 の一覧に無いので 3
     *  - 2: file の item・既定でない線の種類 / 太さ（round2 D2）・既定でない route（D1 — rc.9 は知らない欄として残す）・レイヤー
     *    （spec 20261207-1141-canvas-layers D1: canvas の layers・item / 線の layer — rc.9 は知らない欄として残す。rc.8 までは
     *    知らない欄を捨てるので 1 では書かない — rc.8 は version 2 を読み取り専用で開く）・図形の区画の欄 sections（spec
     *    20261207-1142-canvas-shapes-uml D3 — クラスは形が 3 なので、2 になるのはクラスから形を変えた図形・貼った写しだけ）・アイコンの
     *    label・icon（spec 20261207-1143-canvas-icon-libraries D2 — rc.9 は知らない欄として残し、画像としては見える）
     *  - 無ければ BASE_VERSION
     * 知らない item・欄は数えない（書いた版が決めた version のまま — 読んだ version より下げないので残る）
     */
    function requiredVersion(canvas) {
        var items = (canvas && canvas.items) || [], edges = (canvas && canvas.edges) || [];
        var v = canvas && canvas.layers !== undefined ? 2 : BASE_VERSION;
        for (var i = 0; i < items.length; i++) {
            var iv = itemVersion(items[i]);
            if (iv >= 3) { return 3; }
            if (iv > v) { v = iv; }
        }
        for (var j = 0; j < edges.length; j++) {
            var ev = edgeVersion(edges[j]);
            if (ev >= 3) { return 3; }
            if (ev > v) { v = ev; }
        }
        return v;
    }

    /**
     * item 1 つを書くのに要る version（requiredVersion の item の分）: rc.9 が知らない図形の形（spec 20261207-1142-canvas-shapes-uml D1 —
     * rc.9 は四角に直して捨てる）= 3。file の item・レイヤーの layer・クラスの区画の欄 sections（D3 — rc.9 は知らない欄として残す。rc.8 までは
     * 知らない欄を捨てるので 1 では書かない）・画像の label・icon（spec 20261207-1143-canvas-icon-libraries D2 — 同じ）= 2
     */
    function itemVersion(it) {
        if (!it || typeof it !== 'object') { return BASE_VERSION; }
        if (it.type === 'shape' && isUnknownValue(it.shape, RC9_VALUES.shape)) { return 3; }
        if (it.type === 'file' || it.layer !== undefined || (it.type === 'shape' && it.sections !== undefined)) { return 2; }
        if (it.type === 'image' && (it.label !== undefined || it.icon !== undefined)) { return 2; }
        return BASE_VERSION;
    }

    /** 線 1 本を書くのに要る version（requiredVersion の線の分） */
    function edgeVersion(e) {
        if (!e || typeof e !== 'object') { return BASE_VERSION; }
        if (isPointEnd(e, 'from') || isPointEnd(e, 'to')) { return 3; }
        if (isUnknownValue(e.fromEnd, RC9_VALUES.end) || isUnknownValue(e.toEnd, RC9_VALUES.end) ||
            isUnknownValue(e.style, RC9_VALUES.style) || isUnknownValue(e.width, RC9_VALUES.width)) { return 3; }
        // 付く位置は version 3（rc.9 は知らない欄として残すが、rc.9 で向きを反対にすると付く位置が逆の item に付く —
        // 古い版では見るだけにする。ユーザーの方針「新しい機能を使ったキャンバスは古い版では見るだけ」2026-12-07）。
        // 2 の決まり（線の種類・太さ・route・layer）より先に見る（破線で付く位置の線も 3 — spec 20261207-1141-canvas-layers の実装で直した）
        if (anchorValue(e.fromAnchor) || anchorValue(e.toAnchor)) { return 3; }
        if (edgeStrokeValue('style', e.style) || edgeStrokeValue('width', e.width)) { return 2; }
        if (edgeRouteValue(e.route)) { return 2; }
        if (e.layer !== undefined) { return 2; }   // spec 20261207-1141-canvas-layers D1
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
        var layerNums = normalizeLayersField(c);   // spec 20261207-1141-canvas-layers D1（layers は知らない欄として写した後に整える）
        var used = Object.create(null);
        var clamped = [];   // 範囲の外の h を収めた生存線 { it, h: 元の h }（spec 20261207-1142-canvas-shapes-uml D4 — 下で線の端を付け直す）
        (Array.isArray(raw.items) ? raw.items : []).forEach(function (r) {
            // 種類（文字）の無いものは item ではない（捨てる）
            if (!r || typeof r !== 'object' || Array.isArray(r) || typeof r.type !== 'string' || !r.type) { return; }
            var it;
            if (isKnownItemType(r.type)) {
                var props = {};
                for (var k in r) { if (hasOwn(r, k)) { props[k] = r[k]; } }
                if (!props.id || used[String(props.id)]) { props.id = null; }
                it = keepUnknownItemValues(copyExtraKeys(createItem(r.type, props, c), r, KNOWN_ITEM_KEYS[r.type]), r);
                noteClampedLifeline(clamped, it, r);
            } else {
                it = keepUnknownItem(r, c, used);
            }
            while (used[it.id]) { it.id = randomId('i'); }
            used[it.id] = true;
            c.items.push(it);
        });
        var byId = itemMap(c);
        (Array.isArray(raw.edges) ? raw.edges : []).forEach(function (r) {
            if (!r || typeof r !== 'object' || Array.isArray(r)) { return; }
            // 端: 指す item があれば付く端（知らない種類の item でもよい — D2）、無ければ点（spec 20261207-1140-canvas-lines D1）。
            // どちらも無い端・同じ item を指す両端（自分へのループ）の線は捨てる（今までどおり）
            var from = endIdOf(r.from), to = endIdOf(r.to);
            if (!byId[from]) { from = ''; }
            if (!byId[to]) { to = ''; }
            if ((!from && !pointValue(r.fromPoint)) || (!to && !pointValue(r.toPoint)) || (from && from === to)) { return; }
            // rc.9 で向きを反対にした線は付く位置が反対の端に残っている — 持ち主（anchor.item）の端へ戻す（D1 2026-12-07 追記）
            var sw = anchorsSwapped(r, from, to);
            var e = copyExtraKeys(buildEdge(from, to, {
                id: (r.id && !used[String(r.id)]) ? r.id : null, label: r.label, color: r.color, fromEnd: r.fromEnd, toEnd: r.toEnd,
                style: r.style, width: r.width, route: r.route,
                fromAnchor: sw ? r.toAnchor : r.fromAnchor, toAnchor: sw ? r.fromAnchor : r.toAnchor, fromPoint: r.fromPoint, toPoint: r.toPoint
            }, c, true), r, EDGE_KEYS);
            while (used[e.id]) { e.id = randomId('e'); }
            used[e.id] = true;
            c.edges.push(e);
        });
        refitClampedLifelines(c, clamped);
        normalizeLayerRefs(c, layerNums);   // spec 20261207-1141-canvas-layers D1（item・線の layer の null・''・数の id）
        raiseVersion(c, requiredVersion(c));
        return c;
    }

    /**
     * 読む・貼るときに生存線の h を範囲（点線 40〜20000px — settleShapeItem）に収めたか: 元の h（r.h — 数で 0 より大きいもの）と違えば
     * list に覚える（線を足した後に refitClampedLifelines で付け直す）
     */
    function noteClampedLifeline(list, it, r) {
        if (!isLifeline(it)) { return; }
        var h = num(r && r.h, NaN);
        if (isFinite(h) && h > 0 && h !== it.h) { list.push({ it: it, h: h }); }
    }

    /**
     * h を収めた生存線（noteClampedLifeline）に付いた線の端を、元の h での world の高さのまま付け直す（resizeLifeline と同じ決まり — 範囲の
     * 外は端へ。spec 20261207-1142-canvas-shapes-uml D4: 手で直した・外のツールが書いた範囲の外の h でも、開いただけでメッセージが動かない）
     */
    function refitClampedLifelines(canvas, list) {
        list.forEach(function (x) { refitLifelineEnds(canvas, x.it, lifelineEndOffsetsAt(canvas, x.it, x.h)); });
    }

    /**
     * 知っている種類の item の、知っている欄の知らない値を残す（spec 20261207-1140-canvas-lines D1: 図形の shape — createItem は知らない
     * 形を 'rect' にする。描くときは四角）。読み・貼り付けで使う
     */
    function keepUnknownItemValues(it, r) {
        if (it && r && it.type === 'shape' && isUnknownValue(r.shape, SHAPES)) { it.shape = clone(r.shape); }
        // spec 20261207-1142-canvas-shapes-uml D3: 区画の欄の知らない形（文字の並びでない — 新しい版が形を変えたかもしれない）も残す
        //（描くときは文字の区画だけ — classSections）
        if (it && r && it.type === 'shape' && r.sections !== undefined && r.sections !== null && !isKnownSections(r.sections)) {
            it.sections = clone(r.sections);
        }
        // spec 20261207-1143-canvas-icon-libraries D2: アイコンの label（文字でない）・icon（オブジェクトでない）の知らない形も残す（描くときは
        // 今までの画像 — isIconImage）
        if (it && r && it.type === 'image') {
            if (r.label !== undefined && r.label !== null && typeof r.label !== 'string') { it.label = clone(r.label); }
            if (r.icon !== undefined && r.icon !== null && !isPlainObject(r.icon)) { it.icon = clone(r.icon); }
        }
        return it;
    }

    /** id → item（items の id は一意 — normalize の後）。線の端を引く・形を決めるのに使う */
    function itemMap(canvas) {
        var m = Object.create(null);
        ((canvas && canvas.items) || []).forEach(function (it) { if (it && it.id !== undefined && it.id !== null) { m[it.id] = it; } });
        return m;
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
        // file の item = 2（round2 D2）。rc.9 が知らない図形の形 = 3・区画の欄 = 2（spec 20261207-1142-canvas-shapes-uml — itemVersion）
        raiseVersion(canvas, itemVersion(it));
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
            else if (k === 'sections') {
                // D3: 区画の文字の並び（クラスなら名前 = text にそろえる — settleShapeItem）。null は欄を消す（クラスは空の区画に戻る）
                var sv = sectionsFieldValue(v, it.text, it.shape === 'uml-class');
                if (sv !== undefined) { it.sections = sv; } else if (v === null) { delete it.sections; }
            }
            else if (k === 'size') {
                var size = fileSizeValue(v);
                if (size !== undefined) { it.size = size; } else if (v === undefined || v === null) { delete it.size; }
            }
            else if (k === 'icon') {
                // spec 20261207-1143-canvas-icon-libraries D2: どの集のどのファイルから来たか（オブジェクトだけ。null は欄を消す）
                var iv = iconFieldValue(v);
                if (iv !== undefined) { it.icon = iv; } else if (v === undefined || v === null) { delete it.icon; }
            }
            else {
                if (v === undefined || v === null) { delete it[k]; } else { it[k] = str(v); }
            }
        });
        // spec 20261207-1142-canvas-shapes-uml: 生存線の h は範囲に・クラスの区画の名前は text（形を変えた・文字を変えた後も）。要る version へ
        if (known && it.type === 'shape') {
            settleShapeItem(it);
            raiseVersion(canvas, itemVersion(it));
        }
        // spec 20261207-1143-canvas-icon-libraries D2: アイコンの label・icon を書いた画像も要る version へ（2 — rc.8 までは読み取り専用）
        if (known && it.type === 'image') { raiseVersion(canvas, itemVersion(it)); }
        return it;
    }

    /**
     * クラス（uml-class — spec 20261207-1142-canvas-shapes-uml D3）の index 番目の区画（0 = 名前 = text・1 = 属性・2 = 操作）の文字を
     * 変える。区画の欄の 3 つ目より後ろ（新しい版が足した区画）・知らない形のほかの区画はそのまま。変えた item を返す（クラスでない・
     * 書けない区画 — isEditableClassSection — なら何も変えずに null）
     */
    function setClassSection(canvas, id, index, text) {
        assertWritable(canvas);
        var it = findItem(canvas, id);
        var i = Math.floor(num(index, -1));
        if (!isEditableClassSection(it, i)) { return null; }
        if (i === 0) { return updateItem(canvas, id, { text: str(text) }); }
        var s = Array.isArray(it.sections) ? it.sections.slice() : [];
        while (s.length < CLASS_SECTIONS) { s.push(''); }
        s[i] = str(text);
        it.sections = s;
        return updateItem(canvas, id, {});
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

    /**
     * item を消す。付いていた edge も消す（今までどおり）。ただし片方だけ付いていた edge（もう片方が点）は、消す item の側の端を
     * その場の点（今の線の端 — edgeGeometries と同じ形）にして残す（spec 20261207-1140-canvas-lines D8）。
     * opts.keepEdgeIds の線（spec 20261207-1141-canvas-layers D4 / D5 — 非表示・ロックのレイヤーの線。どれかは webview が決める）は
     * 消さず、消す item に付いていた端（両端とも消す item なら両端）をその場の点にして残す（見えない・選べない線を黙って消さない）。点は
     * 画面に描く形（edgeGeometries の visibleOnly — 束のずらしも）の端、描かない線（非表示のレイヤー）は束にしない形の端。
     * 点の端ができたら version 3（D8 と同じ）。消した edge の id を返す
     */
    function removeItems(canvas, ids, opts) {
        assertWritable(canvas);
        var s = toSet(ids), ks = toSet((opts && opts.keepEdgeIds) || []);
        var on = function (e, which) { var id = endIdOf(e[which]); return id !== '' && !!s[id]; };
        // 点にする端の位置は、消す前の形（item がある間）で決める
        var toPoint = [];
        canvas.edges.forEach(function (e) {
            var f = on(e, 'from'), t = on(e, 'to');
            if (ks[e.id] && (f || t)) {
                if (f) { toPoint.push({ e: e, which: 'from', drawn: true }); }
                if (t) { toPoint.push({ e: e, which: 'to', drawn: true }); }
            } else if (f !== t && isPointEnd(e, f ? 'to' : 'from')) { toPoint.push({ e: e, which: f ? 'from' : 'to' }); }
        });
        if (toPoint.length) {
            var byId = itemMap(canvas), drawn = null;
            toPoint.forEach(function (x) {
                if (x.drawn && !drawn) { drawn = edgeGeometries(canvas, { visibleOnly: true }); }
                var g = (x.drawn && drawn[x.e.id]) || edgeShape(byId, x.e, 0);
                if (g) { x.point = x.which === 'from' ? { x: g.x1, y: g.y1 } : { x: g.x2, y: g.y2 }; return; }
                // 形の無い残す線（端の item の位置が数でない など）: 消す item の真ん中を点にする（求められなければ消す）
                var it = x.drawn ? byId[endIdOf(x.e[x.which])] : null;
                var cx = it ? num(it.x, NaN) + num(it.w, 0) / 2 : NaN, cy = it ? num(it.y, NaN) + num(it.h, 0) / 2 : NaN;
                if (isFinite(cx) && isFinite(cy)) { x.point = { x: cx, y: cy }; }
            });
        }
        canvas.items = canvas.items.filter(function (it) { return !s[it.id]; });
        var converted = 0;
        toPoint.forEach(function (x) {
            if (!x.point) { return; }
            delete x.e[x.which];
            delete x.e[x.which + 'Anchor'];
            x.e[x.which + 'Point'] = { x: x.point.x, y: x.point.y };
            converted++;
        });
        // 消した item をまだ指している線（点にしなかった・できなかった端のある線）を消す
        var removedEdges = [];
        canvas.edges = canvas.edges.filter(function (e) {
            if (on(e, 'from') || on(e, 'to')) { removedEdges.push(e.id); return false; }
            return true;
        });
        if (converted) { raiseVersion(canvas, 3); }
        return removedEdges;
    }

    /**
     * 最前面へ（選んだものの相対順は保つ）。重なり順はレイヤーの順が先なので、選んだものはそれぞれのレイヤーの中で一番手前になる
     * （spec 20261207-1141-canvas-layers D6 — items の並びの後ろへ寄せるだけ。書き出しでレイヤーの順に並べ直す）
     */
    function bringToFront(canvas, ids) {
        assertWritable(canvas);
        var s = toSet(ids);
        var keep = [], picked = [];
        canvas.items.forEach(function (it) { (s[it.id] ? picked : keep).push(it); });
        canvas.items = keep.concat(picked);
    }

    /** 最背面へ（それぞれのレイヤーの中で一番奥 — bringToFront と同じ） */
    function sendToBack(canvas, ids) {
        assertWritable(canvas);
        var s = toSet(ids);
        var keep = [], picked = [];
        canvas.items.forEach(function (it) { (s[it.id] ? picked : keep).push(it); });
        canvas.items = picked.concat(keep);
    }

    /**
     * 選んだ item（ids のうち在るもの）がもう一番手前に並んでいる = bringToFront しても何も変わらない（在るものが無いときも true）。
     * レイヤーごとに見る（D6: 選んだものの手前に、同じレイヤーの選んでいない item が無い）
     */
    function isFrontmost(canvas, ids) {
        return isPickedAtEnd(canvas, ids, true);
    }

    /** 選んだ item がもう一番奥に並んでいる = sendToBack しても何も変わらない（レイヤーごと — isFrontmost と同じ） */
    function isBackmost(canvas, ids) {
        return isPickedAtEnd(canvas, ids, false);
    }

    /** 各レイヤーの中で、選んだ item が手前（front）/ 奥の端にまとまっているか */
    function isPickedAtEnd(canvas, ids, front) {
        var s = toSet(ids), items = (canvas && canvas.items) || [], info = layerInfo(canvas);
        var unpicked = Object.create(null);
        for (var n = 0; n < items.length; n++) {
            var it = items[front ? items.length - 1 - n : n];
            if (!it) { continue; }
            var li = layerIndexOf(info, it);
            if (s[it.id]) { if (unpicked[li]) { return false; } } else { unpicked[li] = true; }
        }
        return true;
    }

    // ── edge の操作 ──

    /**
     * edge を足す。from / to = 付ける item の id（null・'' = 点の端 — props.fromPoint / toPoint。spec 20261207-1140-canvas-lines D1）。
     * 付ける item が無い・点の端に点が無い・両端が同じ item（自分へのループ）なら null。要る version まで上げる（既定でない線の種類・
     * 太さ・付く位置・route = 2、点の端 = 3 — requiredVersion）
     */
    function addEdge(canvas, from, to, props) {
        return insertEdge(canvas, from, to, props, false);
    }

    /** addEdge の中身。keepUnknown = 知らない値も残す（貼り付け — D1） */
    function insertEdge(canvas, from, to, props, keepUnknown) {
        assertWritable(canvas);
        props = props || {};
        var f = endIdOf(from), t = endIdOf(to);
        if ((f && !findItem(canvas, f)) || (t && !findItem(canvas, t))) { return null; }
        if ((!f && !pointValue(props.fromPoint)) || (!t && !pointValue(props.toPoint)) || (f && f === t)) { return null; }
        var e = buildEdge(f, t, props, canvas, keepUnknown);
        if (findEdge(canvas, e.id) || findItem(canvas, e.id)) { e.id = uniqueId(canvas, 'e'); }
        canvas.edges.push(e);
        raiseVersion(canvas, edgeVersion(e));
        return e;
    }

    /**
     * 線の端を付け替える（spec 20261207-1140-canvas-lines D5: くっつけ直し・引きはがし）。which = 'from' | 'to'。
     * end = { item: id, anchor? }（その item に付ける — anchor は箱の中の割合。無い・中心なら中心）/ { point: { x, y } }（その場の点）。
     * 付ける item が無い・もう片方の端と同じ item（自分へのループは作らない — 呼ぶ側は点にする）・点の形が違うなら何も変えずに null。
     * 変えた edge を返す。要る version まで上げる（点 = 3・付く位置 = 2）
     */
    function setEdgeEnd(canvas, id, which, end) {
        assertWritable(canvas);
        var e = findEdge(canvas, id);
        if (!e || (which !== 'from' && which !== 'to') || !end || typeof end !== 'object') { return null; }
        var other = which === 'from' ? 'to' : 'from';
        var itemId = endIdOf(end.item);
        if (itemId) {
            if (!findItem(canvas, itemId) || endIdOf(e[other]) === itemId) { return null; }
            e[which] = itemId;
            delete e[which + 'Point'];
            var a = anchorFieldValue(end.anchor, false, itemId);
            if (a !== undefined) { e[which + 'Anchor'] = a; } else { delete e[which + 'Anchor']; }
        } else {
            var p = pointValue(end.point);
            if (!p) { return null; }
            delete e[which];
            delete e[which + 'Anchor'];
            e[which + 'Point'] = { x: p.x, y: p.y };
        }
        raiseVersion(canvas, edgeVersion(e));
        return e;
    }

    /**
     * 線の点の端を dx, dy だけ動かす（spec 20261207-1140-canvas-lines: 線ごと動かす・矢印キー。付いている端は item に付いたまま）。動かした端の数を返す。
     * base（{ 線の id: { from?: { x, y }, to?: { x, y } } } — 動かし始めたときの点）を渡すと、その点から dx, dy の所に置く（ドラッグの間に何度
     * 置き直しても、足した端数が積もらない — spec 20261208-1204-canvas-shift-straighten: Shift で吸い付けた端数のある分だけ動かす）。base に
     * 無い端は今の点から動かす
     */
    function moveEdges(canvas, ids, dx, dy, base) {
        assertWritable(canvas);
        var s = toSet(ids), n = 0;
        dx = num(dx, 0); dy = num(dy, 0);
        canvas.edges.forEach(function (e) {
            if (!s[e.id]) { return; }
            var b = base && hasOwn(base, e.id) ? base[e.id] : null;
            ['from', 'to'].forEach(function (w) {
                if (!isPointEnd(e, w)) { return; }
                var p = e[w + 'Point'], o = b ? pointValue(b[w]) : null;
                p.x = (o ? o.x : num(p.x, 0)) + dx;
                p.y = (o ? o.y : num(p.y, 0)) + dy;
                n++;
            });
        });
        return n;
    }

    /**
     * edge の欄を変える（label / color / fromEnd / toEnd / style / width / route）。端は EDGE_ENDS（'none' | 'arrow' | 'triangle' | 'diamond' |
     * 'diamond-filled' — spec 20261207-1142-canvas-shapes-uml D5）、style は 'solid' | 'dashed' | 'dotted'、
     * width は 'thin' | 'normal' | 'thick'、route は 'straight' | 'elbow' | 'curve'（spec 20261207-1140-canvas-lines D6）— 既定と同じ値・
     * 知らない値・null は欄を消す（= 既定）。既定でない style / width / route で version 2（D2）、rc.9 が知らない矢じりで 3（edgeVersion）。
     * 端の付け替えは setEdgeEnd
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
        if ('route' in patch) {
            var rv = edgeRouteValue(patch.route);
            if (rv) { e.route = rv; raiseVersion(canvas, 2); } else { delete e.route; }
        }
        // 矢じりの三角・ひし形は rc.9 が既定に直して捨てる値 → 3（書き出しの requiredVersion と同じ — 中身の version も今そろえる）
        if ('fromEnd' in patch || 'toEnd' in patch) { raiseVersion(canvas, edgeVersion(e)); }
        return e;
    }

    /**
     * edge の向きを反対にする（from と to を入れ替える。付く位置・点の端も端と一緒に入れ替える。fromEnd / toEnd は「始点の側・
     * 終点の側」のまま — 終点だけ矢じりの A→B は B→A になり、矢じりが A の側へ移る）。入れ替えた数を返す
     */
    function reverseEdges(canvas, ids) {
        assertWritable(canvas);
        var s = toSet(ids), n = 0;
        canvas.edges.forEach(function (e) {
            if (!s[e.id]) { return; }
            swapFields(e, 'from', 'to');
            swapFields(e, 'fromAnchor', 'toAnchor');
            swapFields(e, 'fromPoint', 'toPoint');
            n++;
        });
        return n;
    }

    /** o の欄 a と b を入れ替える（無い欄は無いまま入れ替える） */
    function swapFields(o, a, b) {
        var va = o[a], vb = o[b];
        if (vb === undefined) { delete o[a]; } else { o[a] = vb; }
        if (va === undefined) { delete o[b]; } else { o[b] = va; }
    }

    function removeEdges(canvas, ids) {
        assertWritable(canvas);
        var s = toSet(ids);
        canvas.edges = canvas.edges.filter(function (e) { return !s[e.id]; });
    }

    // ── コピー・貼り付け ──

    /**
     * 選んだ item と、両端がその中にある edge を取り出す（深いコピー）。edgeIds（選んだ線 — spec 20261207-1140-canvas-lines）も入れる:
     * その線の端のうち、取り出さない item に付いていた端は、その場の点（今の線の端 — 画面に描く形: edgeGeometries の visibleOnly。
     * 非表示のレイヤーの線は束に数えない — spec 20261207-1141-canvas-layers。描かない線は束にしない形）にする
     */
    function extractFragment(canvas, ids, edgeIds) {
        var s = toSet(ids), es = toSet(edgeIds || []);
        var items = canvas.items.filter(function (it) { return s[it.id]; }).map(clone);
        var inSet = function (e, which) { var id = endIdOf(e[which]); return id !== '' && !!s[id]; };
        var geoms = null, byId = null;
        var edges = [];
        canvas.edges.forEach(function (e) {
            if (inSet(e, 'from') && inSet(e, 'to')) { edges.push(clone(e)); return; }
            if (!es[e.id]) { return; }
            var c = clone(e);
            ['from', 'to'].forEach(function (w) {
                if (endIdOf(e[w]) === '' || inSet(e, w)) { return; }
                if (!geoms) { geoms = edgeGeometries(canvas, { visibleOnly: true }); byId = itemMap(canvas); }
                var g = geoms[e.id] || edgeShape(byId, e, 0);
                if (!g) { return; }
                delete c[w];
                delete c[w + 'Anchor'];
                c[w + 'Point'] = w === 'from' ? { x: g.x1, y: g.y1 } : { x: g.x2, y: g.y2 };
            });
            edges.push(c);
        });
        return { items: items, edges: edges };
    }

    /**
     * fragment を dx, dy ずらして貼る（id は振り直し、edge の from / to も付け替える。点の端も dx, dy ずらす — spec 20261207-1140-canvas-lines）。
     * 付いていた item が fragment に無い端は、点があれば点に、無ければその線を貼らない。
     * この版が知らない種類の item・知らない欄・知っている欄の知らない値もそのまま貼る（D2 / D1）。貼った item の id を返す。
     * out を渡すと out.edges に貼った線の id を入れる
     */
    function pasteFragment(canvas, fragment, dx, dy, out) {
        assertWritable(canvas);
        var map = Object.create(null);
        var ids = [];
        dx = num(dx, 0); dy = num(dy, 0);
        if (out) { out.edges = []; }
        // 振り直す id は 1 回数えた使用中の id から決める（1 つずつ canvas を数え直さない — 2000 本でも 100ms 以内）
        var used = collectIds(canvas);
        var freshId = function (prefix) {
            var id;
            do { id = randomId(prefix); } while (used[id]);
            used[id] = true;
            return id;
        };
        var clamped = [];   // 範囲の外の h を収めた生存線（normalizeCanvas と同じ — 線を貼った後に端を付け直す）
        ((fragment && fragment.items) || []).forEach(function (r) {
            if (!r || typeof r !== 'object' || typeof r.type !== 'string' || !r.type) { return; }
            var it;
            if (isKnownItemType(r.type)) {
                var props = clone(r);
                props.id = freshId('i');
                props.x = num(r.x, 0) + dx;
                props.y = num(r.y, 0) + dy;
                delete props.index;   // addItem の「並びの位置」— 知らない欄の index（中身）は下の copyExtraKeys で残す
                it = keepUnknownItemValues(copyExtraKeys(addItem(canvas, r.type, props), r, KNOWN_ITEM_KEYS[r.type]), r);
                noteClampedLifeline(clamped, it, r);
            } else {
                it = keepUnknownItem(r, canvas, used);
                it.id = freshId('i');
                it.x += dx;
                it.y += dy;
                canvas.items.push(it);
            }
            used[it.id] = true;
            map[r.id] = it.id;
            ids.push(it.id);
        });
        ((fragment && fragment.edges) || []).forEach(function (r) {
            if (!r || typeof r !== 'object') { return; }
            var f = pastedEnd(r, 'from'), t = pastedEnd(r, 'to');
            if (!f || !t) { return; }
            // rc.9 で向きを反対にした線の写し（rc.9 の clipboard）も付く位置を持ち主の端へ戻す（normalizeCanvas と同じ — D1 2026-12-07 追記）
            var sw = anchorsSwapped(r, endIdOf(r.from), endIdOf(r.to));
            var e = insertEdge(canvas, f.id, t.id, {
                id: freshId('e'),
                label: r.label, color: r.color, fromEnd: r.fromEnd, toEnd: r.toEnd, style: r.style, width: r.width, route: r.route,
                fromAnchor: sw ? r.toAnchor : r.fromAnchor, toAnchor: sw ? r.fromAnchor : r.toAnchor, fromPoint: f.point, toPoint: t.point
            }, true);
            if (e) {
                copyExtraKeys(e, r, EDGE_KEYS);
                if (out) { out.edges.push(e.id); }
            }
        });
        refitClampedLifelines(canvas, clamped);
        return ids;

        /** 貼る線の端: 貼った item（{ id }）/ ずらした点（{ id: null, point }）/ 無い（null） */
        function pastedEnd(r, which) {
            var id = endIdOf(r[which]);
            if (id && map[id]) { return { id: map[id], point: null }; }
            var p = pointValue(r[which + 'Point']);
            return p ? { id: null, point: { x: p.x + dx, y: p.y + dy } } : null;
        }
    }

    // ── レイヤー（spec 20261207-1141-canvas-layers）──
    //   canvas.layers = [{ id, name, visible, locked }]（並び = 奥から手前 — D1）。item・線の layer = レイヤーの id。layer の無いもの・
    //   知らない id（文字でない値も）のものは一番奥のレイヤー（既定のレイヤー — layers が無ければ暗黙の 1 枚: id ''）に入り、知らない id は
    //   書き換えずに残す（読むときに null・'' の layer は欄ごと消し、数の id のレイヤーは同じ文字の id にする — normalizeLayerRefs）。
    //   一番奥のレイヤーの中身には layer を書かない（そこへ移したら消す）。重なり順はレイヤーの順が先、同じレイヤーの
    //   中は items の並び（D6。線は線の並び）。非表示・ロックの効き方（描かない・選ばない・つながない）は webview が layerInfo で読む。
    //   layers・layer を知らない版（rc.9）はそれを知らない欄として残す（version 2 — requiredVersion。LY-AC-4）

    /** layers の 1 枚の書き出しのキー順（この後ろにこの版が知らない欄 — 新しい版が足した欄を残す） */
    var LAYER_KEYS = ['id', 'name', 'visible', 'locked'];

    function isPlainObject(o) { return !!o && typeof o === 'object' && !Array.isArray(o); }

    /**
     * レイヤーの並びを読む形: { list: [{ id, name, hidden, locked, implicit }]（奥から手前）, index: id → list の位置 }。
     * layers が無い・配列でない・使える 1 枚も無いときは暗黙の既定のレイヤー 1 枚（id ''・implicit）。id が文字でない・空・前と同じ 1 枚は
     * 数えない（整えた canvas には無い — normalizeLayersField）。visible === false だけが非表示、locked === true だけがロック（知らない
     * 値は既定 — 表示・ロックなし）。未知の version の中身（読み取り専用）でも投げない
     */
    function layerInfo(canvas) {
        var list = [], index = Object.create(null);
        var ls = canvas && Array.isArray(canvas.layers) ? canvas.layers : [];
        for (var i = 0; i < ls.length; i++) {
            var l = ls[i];
            if (!isPlainObject(l) || typeof l.id !== 'string' || !l.id || index[l.id] !== undefined) { continue; }
            index[l.id] = list.length;
            list.push({ id: l.id, name: str(l.name), hidden: l.visible === false, locked: l.locked === true, implicit: false });
        }
        if (!list.length) { list.push({ id: '', name: '', hidden: false, locked: false, implicit: true }); }
        return { list: list, index: index };
    }

    /** obj（item / 線）のレイヤーの list の位置（layer の無いもの・知らない id は 0 = 既定のレイヤー） */
    function layerIndexOf(info, obj) {
        var id = obj && obj.layer;
        var i = typeof id === 'string' && id ? info.index[id] : undefined;
        return i === undefined ? 0 : i;
    }

    /** obj のレイヤー（layerInfo の list の 1 枚） */
    function layerOf(info, obj) { return info.list[layerIndexOf(info, obj)]; }

    /**
     * 読んだ layers を整える（normalizeCanvas — 中身は知らない欄として写した写し）。配列なら: オブジェクトでない 1 枚は捨て、id が有限の
     * 数なら同じ文字にし（item・線の同じ数の layer も同じ文字にする — normalizeLayerRefs。所属を失わない）、ほかの文字でない・空・前と
     * 同じ id は振り直し（名前・欄は残す）、name が無ければ ''、visible / locked が無ければ既定（true / false）を書く（知らない値は残す —
     * 描くときは既定）。この版が知らない欄は残す。使える 1 枚も無ければ欄ごと消す（= 暗黙の既定のレイヤー）。配列でない値は知らない値と
     * してそのまま残す（レイヤーは暗黙の 1 枚として描く。レイヤーを足すと置き換わる — ensureLayers）。
     * 数から文字にした id の表（'1' → true — normalizeLayerRefs に渡す）を返す
     */
    function normalizeLayersField(c) {
        var nums = Object.create(null);
        if (!Array.isArray(c.layers)) { return nums; }
        var seen = Object.create(null), out = [];
        c.layers.forEach(function (l) {
            if (!isPlainObject(l)) { return; }
            var fromNum = typeof l.id === 'number' && isFinite(l.id);
            var id = typeof l.id === 'string' ? l.id : (fromNum ? String(l.id) : '');
            if (!id || seen[id]) { fromNum = false; do { id = randomId('l'); } while (seen[id]); }
            if (fromNum) { nums[id] = true; }
            seen[id] = true;
            l.id = id;
            if (l.name === undefined || l.name === null) { l.name = ''; }
            if (l.visible === undefined) { l.visible = true; }
            if (l.locked === undefined) { l.locked = false; }
            out.push(ordered(l, LAYER_KEYS));
        });
        if (out.length) { c.layers = out; } else { delete c.layers; }
        return nums;
    }

    /**
     * 読んだ item・線の layer を整える（normalizeCanvas — normalizeLayersField の後）: null・''（= 欄が無いのと同じ — 一番奥のレイヤー）は
     * 欄ごと消し、数から文字にしたレイヤーの id（nums）と同じ数は同じ文字にする。ほかの値（知らない id・形の違う値）は書き換えずに残す
     * （D1 — 一番奥のレイヤーに描く）
     */
    function normalizeLayerRefs(c, nums) {
        c.items.concat(c.edges).forEach(function (o) {
            if (!o || !hasOwn(o, 'layer')) { return; }
            if (o.layer === null || o.layer === '') { delete o.layer; }
            else if (typeof o.layer === 'number' && nums && nums[String(o.layer)]) { o.layer = String(o.layer); }
        });
    }

    /** items をレイヤーの順（奥から手前）に並べた新しい配列（同じレイヤーの中は今の並び — 描く重なり順・Tab の順・書き出しの並び） */
    function layerOrderedItems(canvas) {
        var info = layerInfo(canvas), buckets = [], out = [];
        ((canvas && canvas.items) || []).forEach(function (it) {
            var li = layerIndexOf(info, it);
            (buckets[li] || (buckets[li] = [])).push(it);
        });
        for (var i = 0; i < buckets.length; i++) { if (buckets[i]) { Array.prototype.push.apply(out, buckets[i]); } }
        return out;
    }

    function freshLayerId(canvas) {
        var used = Object.create(null), id;
        (Array.isArray(canvas.layers) ? canvas.layers : []).forEach(function (l) { if (isPlainObject(l) && typeof l.id === 'string') { used[l.id] = true; } });
        do { id = randomId('l'); } while (used[id]);
        return id;
    }

    /** id のレイヤーの canvas.layers の中の位置（'' = 既定のレイヤー = 0。layers が無い・id が無ければ -1） */
    function layerPos(canvas, id) {
        var ls = canvas && Array.isArray(canvas.layers) ? canvas.layers : [];
        if (!ls.length) { return -1; }
        if (id === '' || id === null || id === undefined) { return 0; }
        for (var i = 0; i < ls.length; i++) { if (isPlainObject(ls[i]) && ls[i].id === id) { return i; } }
        return -1;
    }

    function findLayer(canvas, id) { var p = layerPos(canvas, id); return p >= 0 ? canvas.layers[p] : null; }

    /**
     * 暗黙の既定のレイヤー（layers が無い・配列でない・使える 1 枚も無い）を 1 枚の layers にする（名前 = defaultName。item・線は layer を
     * 持たないのでそのまま既定のレイヤーに入る）。レイヤーを変える操作（webview の一覧）の前に呼ぶ。layers を返す。version 2 にする
     */
    function ensureLayers(canvas, defaultName) {
        assertWritable(canvas);
        if (layerInfo(canvas).list[0].implicit) {
            canvas.layers = [{ id: freshLayerId(canvas), name: str(defaultName), visible: true, locked: false }];
        }
        raiseVersion(canvas, 2);
        return canvas.layers;
    }

    /**
     * レイヤーを足す（D2）: opts.above（レイヤーの id — '' = 既定のレイヤー）のすぐ手前、無ければ一番手前へ。名前 = opts.name。
     * 暗黙の既定のレイヤーは先に 1 枚にする（名前 = opts.defaultName — ensureLayers）。足したレイヤー（canvas の中の 1 枚）を返す
     */
    function addLayer(canvas, opts) {
        opts = opts || {};
        var ls = ensureLayers(canvas, opts.defaultName);
        var l = { id: freshLayerId(canvas), name: str(opts.name), visible: true, locked: false };
        var at = ls.length;
        if (opts.above !== undefined && opts.above !== null) {
            var p = layerPos(canvas, opts.above);
            if (p >= 0) { at = p + 1; }
        }
        ls.splice(at, 0, l);
        return l;
    }

    /** レイヤーの名前を変える。変えたレイヤーを返す（無ければ null） */
    function renameLayer(canvas, id, name) {
        assertWritable(canvas);
        var l = findLayer(canvas, id);
        if (l) { l.name = str(name); }
        return l;
    }

    /** レイヤーの表示 / 非表示（D4）。変えたレイヤーを返す（無ければ null） */
    function setLayerVisible(canvas, id, visible) {
        assertWritable(canvas);
        var l = findLayer(canvas, id);
        if (l) { l.visible = !!visible; }
        return l;
    }

    /** レイヤーのロック（D5）。変えたレイヤーを返す（無ければ null） */
    function setLayerLocked(canvas, id, locked) {
        assertWritable(canvas);
        var l = findLayer(canvas, id);
        if (l) { l.locked = !!locked; }
        return l;
    }

    /**
     * レイヤーの並びを変える（D2 — 上ほど手前）: id のレイヤーを canvas.layers の toIndex（0 = 一番奥）へ。一番奥のレイヤーが変わる
     * ときは、layer の無いもの（null・'' も — 無いのと同じ。それまでの既定のレイヤーの中身）にそのレイヤーの id を書き、新しく一番奥に
     * なったレイヤーの中身の layer を消す（中身はレイヤーと一緒に動く）。知らない id・形の違う値（数など）のものは書き換えない（いつも
     * 一番奥のレイヤーに描く — D1。並べ替えで一番奥のレイヤーが変わると、新しい一番奥に描く）。変えたら true
     */
    function moveLayer(canvas, id, toIndex) {
        assertWritable(canvas);
        var ls = canvas.layers, from = layerPos(canvas, id);
        if (from < 0) { return false; }
        var to = Math.max(0, Math.min(ls.length - 1, Math.floor(num(toIndex, from))));
        if (to === from) { return false; }
        var oldBottom = ls[0].id;
        ls.splice(to, 0, ls.splice(from, 1)[0]);
        var bottom = ls[0].id;
        if (bottom !== oldBottom) {
            canvas.items.concat(canvas.edges).forEach(function (o) {
                if (!o || typeof o !== 'object') { return; }
                if (isNoLayer(o.layer)) { o.layer = oldBottom; } else if (o.layer === bottom) { delete o.layer; }
            });
        }
        return true;
    }

    /** layer の値が「レイヤーの欄が無い」と同じか（undefined・null・'' — 一番奥の既定のレイヤー。normalizeLayerRefs が欄ごと消す） */
    function isNoLayer(v) { return v === undefined || v === null || v === ''; }

    /**
     * レイヤーを消す（D2）: 中身（その id の item・線）は 1 つ奥のレイヤーへ（一番奥のレイヤーなら 1 つ手前 — 新しい一番奥）。
     * レイヤーが 1 枚だけ（暗黙の既定のレイヤーも）なら消さない（null）。中身を移したレイヤーを返す
     */
    function removeLayer(canvas, id) {
        assertWritable(canvas);
        var ls = canvas.layers, p = layerPos(canvas, id);
        if (p < 0 || ls.length < 2) { return null; }
        var target = p > 0 ? ls[p - 1] : ls[1];
        var removed = ls.splice(p, 1)[0];
        var toBottom = target === ls[0];
        canvas.items.concat(canvas.edges).forEach(function (o) {
            if (!o || typeof o !== 'object') { return; }
            if (o.layer === removed.id || (toBottom && o.layer === target.id)) {
                if (toBottom) { delete o.layer; } else { o.layer = target.id; }
            }
        });
        return target;
    }

    /**
     * item・線をレイヤーへ移す（D3: 右クリック・浮くパネルの「レイヤーへ移す」/ 新しく置いたものを今選んでいるレイヤーへ）。layerId =
     * レイヤーの id（'' = 既定のレイヤー）。一番奥のレイヤーへは layer を消す。layer の欄がもうその値のもの（もうそのレイヤーにある）は
     * 触らない — 1 つも変わらなければ何も変えずに 0（並びも変えない — undo も積まれない）。描くレイヤーが変わった item は、移した先の
     * レイヤーの一番手前へ（相対順は保つ）、フレームは一番奥へ（置くときと同じ — 中の item に枠の地と破線をかぶせない）。opts.keepOrder
     * なら並びはそのまま。線の並びは変えない（同じ 2 つの間の線の束の順を変えない）。欄を変えたもの（item と線）の数を返す
     * （layerId のレイヤーが無ければ何もしないで 0）
     */
    function moveToLayer(canvas, ids, edgeIds, layerId, opts) {
        assertWritable(canvas);
        var hasLayers = Array.isArray(canvas.layers) && canvas.layers.length > 0;
        var p = hasLayers ? layerPos(canvas, layerId) : (layerId === '' || layerId === null || layerId === undefined ? 0 : -1);
        if (p < 0) { return 0; }
        var lid = p === 0 ? null : canvas.layers[p].id;
        var info = layerInfo(canvas), pi = lid === null ? 0 : info.index[lid];
        var s = toSet(ids || []), es = toSet(edgeIds || []), n = 0, front = [], back = [];
        // 欄を変えたら n に数え、描くレイヤーが変わったら true（知らない id の item を一番奥へ移すときは欄だけ変わる — 並びは変えない）
        var put = function (o) {
            if (lid === null ? o.layer === undefined : o.layer === lid) { return false; }
            var was = layerIndexOf(info, o);
            if (lid === null) { delete o.layer; } else { o.layer = lid; }
            n++;
            return was !== pi;
        };
        canvas.items.forEach(function (it) { if (it && s[it.id] && put(it)) { (it.type === 'frame' ? back : front).push(it.id); } });
        canvas.edges.forEach(function (e) { if (e && es[e.id]) { put(e); } });
        if (!(opts && opts.keepOrder)) {
            if (front.length) { bringToFront(canvas, front); }
            if (back.length) { sendToBack(canvas, back); }
        }
        if (lid !== null && n) { raiseVersion(canvas, 2); }
        return n;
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

    // ── 線の形（spec 20261207-1140-canvas-lines D1 / D6 / D7）──
    //   線の端・折れ線・曲線・同じ 2 つの間の束のずらしを 1 か所で決める。描画（線・当たり判定・矢じり・ラベル）・ミニマップ・
    //   浮くパネルの位置・端の丸・範囲選択・D8 の「その場の点」・コピーの「付いていた端を点に」は全部これを使う（DOM は触らない）。
    //   返す形（world 座標）: { kind: 'line' | 'quad' | 'cubic' | 'poly', x1, y1, x2, y2（端）, mx, my（線の真ん中 — ラベル）,
    //   cx, cy（quad の制御点 — ほかは真ん中）, c1x, c1y, c2x, c2y（cubic の制御点）, pts（poly の点の並び — 端を含む）, curved }

    /**
     * 同じ 2 つの item の間の線を分けるときの 1 段ぶんの離れ（world px。直線は曲線の頂点が直線からおよそこれだけ離れ、折れ線・曲線は
     * これだけ平行にずれる — D7）
     */
    var EDGE_LANE_STEP = 40;
    /** 折れ線が item の縁から出る短い足（world px） */
    var ELBOW_STUB = 20;
    /** 曲線の制御点の長さ（端の向きへ。2 つの端の間の長さの 4 割を、この範囲に収める） */
    var CURVE_HANDLE_MIN = 30;
    var CURVE_HANDLE_MAX = 160;
    /** 辺の外向きの単位ベクトル */
    var SIDE_DIRS = { left: { dx: -1, dy: 0 }, right: { dx: 1, dy: 0 }, top: { dx: 0, dy: -1 }, bottom: { dx: 0, dy: 1 } };

    function boxCenter(it) { return { x: it.x + it.w / 2, y: it.y + it.h / 2 }; }

    /** 付く位置（割合）の world 座標 */
    function anchorPoint(it, a) { return { x: it.x + a.x * it.w, y: it.y + a.y * it.h }; }

    /** item の中心から (tx, ty) へ向かう線が item の外枠と交わる点（今までの描き方 — 付く位置の無い端） */
    function clipToBox(it, tx, ty) {
        var c = boxCenter(it);
        var dx = tx - c.x, dy = ty - c.y;
        if (dx === 0 && dy === 0) { return c; }
        var sx = dx !== 0 ? (it.w / 2) / Math.abs(dx) : Infinity;
        var sy = dy !== 0 ? (it.h / 2) / Math.abs(dy) : Infinity;
        var s = Math.min(sx, sy);
        if (s > 1) { s = 1; }
        return { x: c.x + dx * s, y: c.y + dy * s };
    }

    /**
     * edge の which（'from' | 'to'）の端: { item, anchor }（付く端 — anchor は割合・null = 中心）/ { point }（点の端）/ null（端が無い）。
     * 指す item が無ければ点を見る（整える前の中身でも描ける）
     */
    function edgeEnd(byId, e, which) {
        var id = endIdOf(e[which]);
        var it = id !== '' ? byId[id] : null;
        if (it && isLifeline(it)) { return lifelineEnd(it, anchorValue(e[which + 'Anchor'])); }
        if (it) {
            var end = { item: it, anchor: centerless(anchorValue(e[which + 'Anchor'])), point: null };
            // spec 20261207-1143-canvas-icon-libraries D6: アイコンの端は名前の帯（band）の下で切る（clipEnd・endAnchorPoint・portOf）
            var band = iconLabelBand(it);
            if (band) { end.band = band; }
            return end;
        }
        var p = pointValue(e[which + 'Point']);
        return p ? { item: null, anchor: null, point: p } : null;
    }

    /**
     * 付く位置の無い端の点（clipToBox）: 中心から (tx, ty) へ向かう線が item の箱の縁と交わる点。アイコン（end.band）は箱を下へ名前の帯の分
     * 広げた縁（中心は絵の真ん中のまま — 横へつないだ線は絵の真ん中の高さ）
     */
    function clipEnd(end, tx, ty) {
        if (!end.band) { return clipToBox(end.item, tx, ty); }
        var it = end.item, c = boxCenter(it);
        var dx = tx - c.x, dy = ty - c.y;
        if (dx === 0 && dy === 0) { return c; }
        var sx = dx !== 0 ? (it.w / 2) / Math.abs(dx) : Infinity;
        var sy = dy > 0 ? (it.h / 2 + end.band) / dy : (dy < 0 ? (it.h / 2) / -dy : Infinity);
        var s = Math.min(sx, sy);
        if (s > 1) { s = 1; }
        return { x: c.x + dx * s, y: c.y + dy * s };
    }

    /** 付く端の点（付く位置の割合 — anchorPoint）。アイコンの下の辺に付く端（y = 1）は名前の帯の下 */
    function endAnchorPoint(end) {
        var p = anchorPoint(end.item, end.anchor);
        if (end.band && end.anchor.y >= 1) { p.y += end.band; }
        return p;
    }

    /** 中心の付く位置は「付く位置なし」と同じ（null） */
    function centerless(a) { return a && !(a.x === 0.5 && a.y === 0.5) ? a : null; }

    /**
     * 生存線（spec 20261207-1142-canvas-shapes-uml D4）に付いた端: 縁で切らずに付く位置そのもの（付く位置の無い端 = 真ん中 — 点線の途中）。
     * 点線（名前の箱の下）の高さなら x は点線（0.5）にそろえる（描くだけ — 欄は変えない）。line = 点線の上の端（折れ線・曲線は横へ出る）
     */
    function lifelineEnd(it, a) {
        var an = a ? { x: a.x, y: a.y } : { x: 0.5, y: 0.5 };
        var line = an.y * it.h >= Math.min(LIFELINE_HEAD, it.h);
        if (line) { an.x = 0.5; }
        return { item: it, anchor: an, point: null, lifeline: line ? 'line' : 'head' };
    }

    /** 端の基準の点（付く位置・中心・点）— もう片方の端の向きを決めるのに使う */
    function endRef(end) {
        if (end.point) { return end.point; }
        return end.anchor ? endAnchorPoint(end) : boxCenter(end.item);
    }

    /**
     * 1 本の線の形。lane = 同じ 2 つの item の間の束の中の位置（edgeGeometries が決める — 両端とも item のときだけ。直線・折れ線・曲線の
     * どれも — D7）。loIsA = from の側が id の小さい item（束のずらしの向きを決める — 向きを入れ替えても同じ形）。知らない route は直線（D1）
     */
    function edgeShape(byId, e, lane) {
        var A = edgeEnd(byId, e, 'from'), B = edgeEnd(byId, e, 'to');
        if (!A || !B) { return null; }
        var both = !!(A.item && B.item);
        var ln = both ? (lane || 0) : 0, loIsA = both && String(A.item.id) <= String(B.item.id);
        var route = edgeRoute(e);
        if (route === 'elbow') { return elbowShape(A, B, ln, loIsA); }
        if (route === 'curve') { return curveShape(A, B, ln, loIsA); }
        return straightShape(A, B, ln, loIsA);
    }

    /** 形を逆向きにする（端・折れ線の点・曲線の制御点を入れ替える。真ん中は同じ）— 束の形を id の小さい item から求めたとき */
    function reverseShape(g) {
        if (!g) { return g; }
        var r = {};
        Object.keys(g).forEach(function (k) { r[k] = g[k]; });
        r.x1 = g.x2; r.y1 = g.y2; r.x2 = g.x1; r.y2 = g.y1;
        if (g.pts) { r.pts = g.pts.slice().reverse(); }
        if (g.kind === 'cubic') { r.c1x = g.c2x; r.c1y = g.c2y; r.c2x = g.c1x; r.c2y = g.c1y; }
        return r;
    }

    /** 軸に沿った線分 p → q の向き（ux, uy — 単位）・進む向きの右手の法線（nx, ny = (−uy, ux) — 直線の束と同じ向き）・長さ */
    function segDir(p, q) {
        var dx = q.x - p.x, dy = q.y - p.y, len = Math.abs(dx) + Math.abs(dy);
        var ux = len ? dx / len : 0, uy = len ? dy / len : 0;
        return { ux: ux, uy: uy, nx: -uy, ny: ux, len: len };
    }

    /** 出口 port の点 p を、辺に沿う法線 n の向きへ off ずらした点が、その辺の上（角から 2px 内側）に残るか */
    function slidesOnSide(port, p, n, off) {
        var b = port.box;
        if (!b) { return false; }
        var x = p.x + n.nx * off, y = p.y + n.ny * off;
        if (port.dx !== 0) { return n.nx === 0 && y > b.t + 2 && y < b.b - 2; }
        return n.ny === 0 && x > b.l + 2 && x < b.r - 2;
    }

    /**
     * 折れ線の束のずらし（D7）: 軸に沿った点の並び pts（id の小さい item → 大きい item の向き）を、進む向きの右手へ off だけ平行にずらす。
     * 曲がる所は前後の線分のずらしを足した点（直角のまま）。端は、付く位置の無い端（slide）なら辺に沿ってずらし（辺から外れるときは
     * ずらさない）、ずらさない端（付く位置の端 — 束でもその点）は端の点のまま、端の近くで段を付けて平行な線へ移る
     */
    function offsetElbow(pts, off, sp, ep, slideStart, slideEnd) {
        var n = pts.length;
        if (n < 2 || !off) { return pts; }
        var d = [];
        for (var i = 0; i + 1 < n; i++) { d.push(segDir(pts[i], pts[i + 1])); }
        var out = [];
        var s = pts[0], d0 = d[0];
        if (slideStart && d0.ux * sp.dx + d0.uy * sp.dy > 0.5 && slidesOnSide(sp, s, d0, off)) {
            out.push({ x: s.x + d0.nx * off, y: s.y + d0.ny * off });
        } else {
            var l0 = Math.min(ELBOW_STUB / 2, d0.len / 4), j0 = { x: s.x + d0.ux * l0, y: s.y + d0.uy * l0 };
            out.push({ x: s.x, y: s.y }, j0, { x: j0.x + d0.nx * off, y: j0.y + d0.ny * off });
        }
        for (var k = 1; k + 1 < n; k++) {
            out.push({ x: pts[k].x + off * (d[k - 1].nx + d[k].nx), y: pts[k].y + off * (d[k - 1].ny + d[k].ny) });
        }
        var t = pts[n - 1], dl = d[n - 2];
        if (slideEnd && dl.ux * ep.dx + dl.uy * ep.dy < -0.5 && slidesOnSide(ep, t, dl, off)) {
            out.push({ x: t.x + dl.nx * off, y: t.y + dl.ny * off });
        } else {
            var l1 = Math.min(ELBOW_STUB / 2, dl.len / 4), j1 = { x: t.x - dl.ux * l1, y: t.y - dl.uy * l1 };
            out.push({ x: j1.x + dl.nx * off, y: j1.y + dl.ny * off }, j1, { x: t.x, y: t.y });
        }
        return simplifyPolyline(out);
    }

    /**
     * 直線（今までの形 — 付く位置の無い端は、もう片方の基準の点へ向かう線を箱の縁で切る。付く位置の端はその点）。
     * lane ≠ 0: 2 次ベジェ。制御点は 2 つの基準の点の中点から法線の向きへ 2 × lane × EDGE_LANE_STEP。法線は id の小さい item → 大きい
     * item の向き（loIsA = from の側が小さい）で決める（A→B と B→A は反対側に膨らみ、向きを入れ替えても形は同じ）
     */
    function straightShape(A, B, lane, loIsA) {
        var ra = endRef(A), rb = endRef(B);
        if (!lane) {
            var p1 = A.item && !A.anchor ? clipEnd(A, rb.x, rb.y) : ra;
            var p2 = B.item && !B.anchor ? clipEnd(B, ra.x, ra.y) : rb;
            var hx = (p1.x + p2.x) / 2, hy = (p1.y + p2.y) / 2;
            return { kind: 'line', x1: p1.x, y1: p1.y, x2: p2.x, y2: p2.y, cx: hx, cy: hy, curved: false, mx: hx, my: hy };
        }
        var lo = loIsA ? ra : rb, hi = loIsA ? rb : ra;
        var dx = hi.x - lo.x, dy = hi.y - lo.y, len = Math.sqrt(dx * dx + dy * dy);
        var nx = len > 1e-9 ? -dy / len : 0, ny = len > 1e-9 ? dx / len : -1;
        var off = 2 * lane * EDGE_LANE_STEP;
        var cx = (ra.x + rb.x) / 2 + nx * off, cy = (ra.y + rb.y) / 2 + ny * off;
        var q1 = A.anchor ? ra : clipEnd(A, cx, cy), q2 = B.anchor ? rb : clipEnd(B, cx, cy);
        return {
            kind: 'quad', x1: q1.x, y1: q1.y, x2: q2.x, y2: q2.y, cx: cx, cy: cy, curved: true,
            mx: 0.25 * q1.x + 0.5 * cx + 0.25 * q2.x, my: 0.25 * q1.y + 0.5 * cy + 0.25 * q2.y
        };
    }

    /**
     * 折れ線・曲線の端の出口: { x, y（線の端）, dx, dy（出ていく向き — 軸に沿った単位）, ox, oy（箱の外へ ELBOW_STUB 出た所 —
     * 点の端は (x, y)）, box（item の箱 { l, t, r, b } — 点は null） }。toward = もう片方の端の基準の点。
     *  - 付く位置の無い端: 中心から toward へ向かう直線が箱を出る辺（clipToBox と同じ決め方）の真ん中から、その辺の外向きへ
     *  - 付く位置の端: その点から、いちばん近い辺の外向きへ（近さが同じなら toward に向く辺）
     *  - 点の端: toward へ、横と縦の大きい方の向き
     */
    function portOf(end, toward) {
        var vx, vy;
        if (end.point) {
            vx = toward.x - end.point.x; vy = toward.y - end.point.y;
            var h = Math.abs(vx) >= Math.abs(vy);
            return {
                x: end.point.x, y: end.point.y, dx: h ? (vx < 0 ? -1 : 1) : 0, dy: h ? 0 : (vy < 0 ? -1 : 1),
                ox: end.point.x, oy: end.point.y, box: null
            };
        }
        // spec 20261207-1142-canvas-shapes-uml D4: 生存線の点線の上の端は横へ（もう片方の端の側へ — メッセージは横の線）。箱は数えない
        //（点線は箱の真ん中を通る）。名前の箱の上の端は名前の箱を箱として出口を決める
        if (end.lifeline === 'line') {
            var lp = anchorPoint(end.item, end.anchor), right = toward.x >= lp.x;
            return { x: lp.x, y: lp.y, dx: right ? 1 : -1, dy: 0, ox: lp.x + (right ? ELBOW_STUB : -ELBOW_STUB), oy: lp.y, box: null };
        }
        if (end.lifeline === 'head') {
            var li = end.item, hh = Math.min(LIFELINE_HEAD, li.h);
            return portOf({ item: { x: li.x, y: li.y, w: li.w, h: hh }, anchor: { x: end.anchor.x, y: clamp01(end.anchor.y * li.h / hh) }, point: null }, toward);
        }
        // spec 20261207-1143-canvas-icon-libraries D6: アイコンの箱は下へ名前の帯の分広げる（折れ線・曲線も名前の下から出て、名前を避ける）
        var it = end.item, band = end.band || 0, box = { l: it.x, t: it.y, r: it.x + it.w, b: it.y + it.h + band };
        var side, p;
        if (end.anchor) {
            p = endAnchorPoint(end);
            vx = toward.x - p.x; vy = toward.y - p.y;
            var dist = { right: 1 - end.anchor.x, bottom: 1 - end.anchor.y, left: end.anchor.x, top: end.anchor.y };
            var best = Infinity, mag = Math.abs(vx) + Math.abs(vy) + 1;
            ['right', 'bottom', 'left', 'top'].forEach(function (s) {
                var d = SIDE_DIRS[s], score = dist[s] - 1e-6 * (d.dx * vx + d.dy * vy) / mag;
                if (score < best) { best = score; side = s; }
            });
        } else {
            var c = boxCenter(it);
            vx = toward.x - c.x; vy = toward.y - c.y;
            // 中心から toward へ向かう線が先に出る辺（clipEnd と同じ — 下の辺はアイコンなら名前の帯の分遠い）
            var hh = vy > 0 ? it.h + 2 * band : it.h;
            side = Math.abs(vx) * hh >= Math.abs(vy) * it.w ? (vx < 0 ? 'left' : 'right') : (vy < 0 ? 'top' : 'bottom');
            p = side === 'left' ? { x: box.l, y: c.y } : side === 'right' ? { x: box.r, y: c.y } : side === 'top' ? { x: c.x, y: box.t } : { x: c.x, y: box.b };
        }
        var dir = SIDE_DIRS[side];
        var o = side === 'left' ? { x: box.l - ELBOW_STUB, y: p.y } : side === 'right' ? { x: box.r + ELBOW_STUB, y: p.y }
            : side === 'top' ? { x: p.x, y: box.t - ELBOW_STUB } : { x: p.x, y: box.b + ELBOW_STUB };
        return { x: p.x, y: p.y, dx: dir.dx, dy: dir.dy, ox: o.x, oy: o.y, box: box };
    }

    /** 点の並びから、同じ点の続きと、まっすぐ並んだ真ん中の点を除く（折れ線の曲がる所だけを残す） */
    function simplifyPolyline(pts) {
        var a = [];
        pts.forEach(function (p) {
            var q = a[a.length - 1];
            if (!q || Math.abs(q.x - p.x) > 1e-9 || Math.abs(q.y - p.y) > 1e-9) { a.push({ x: p.x, y: p.y }); }
        });
        var out = [];
        for (var i = 0; i < a.length; i++) {
            var prev = out[out.length - 1], next = a[i + 1];
            if (prev && next && ((Math.abs(prev.x - a[i].x) < 1e-9 && Math.abs(a[i].x - next.x) < 1e-9) ||
                (Math.abs(prev.y - a[i].y) < 1e-9 && Math.abs(a[i].y - next.y) < 1e-9))) { continue; }
            out.push(a[i]);
        }
        return out;
    }

    /** 軸に沿った線分 (p, q) が箱の中（縁から 1px 内側）を通るか */
    function segmentCrossesBox(p, q, b) {
        if (!b) { return false; }
        var x1 = Math.min(p.x, q.x), x2 = Math.max(p.x, q.x), y1 = Math.min(p.y, q.y), y2 = Math.max(p.y, q.y);
        return x2 > b.l + 1 && x1 < b.r - 1 && y2 > b.t + 1 && y1 < b.b - 1;
    }

    /** 折れ線の候補の悪さ: 曲がる数・端で引き返す（出口と逆へ出る / 入口の外から入らない）・箱を通る（端の足は自分の箱を除く）・長さ */
    function elbowScore(pts, sp, ep) {
        var n = pts.length, score = n - 2, len = 0;
        for (var i = 0; i + 1 < n; i++) {
            var p = pts[i], q = pts[i + 1];
            len += Math.abs(q.x - p.x) + Math.abs(q.y - p.y);
            // 始まりの足は始まりの箱から、終わりの足は終わりの箱へ入る（付く位置が箱の中のとき）— それぞれ自分の箱は数えない
            if ((i > 0 && segmentCrossesBox(p, q, sp.box)) || (i + 1 < n - 1 && segmentCrossesBox(p, q, ep.box))) { score += 10; }
        }
        if (n >= 2) {
            var a = pts[0], b = pts[1];
            if ((b.x - a.x) * sp.dx + (b.y - a.y) * sp.dy < -1e-9) { score += 10; }   // 出口と逆へ出る
            var y = pts[n - 2], z = pts[n - 1];
            if ((z.x - y.x) * ep.dx + (z.y - y.y) * ep.dy > 1e-9) { score += 10; }    // 終わりの端へ箱の側から入る
        }
        return score + len * 1e-6;
    }

    /**
     * 折れ線（D6: 自動で直角 — 曲がる所の手動の調整は無い）: 両端の出口（portOf）から箱の外へ短い足を出し、その間を軸に沿った
     * 0〜2 回曲がる候補（真ん中で曲がる Z・L）と、両方の箱の外を回る候補から、曲がる数が少なく・引き返さず・箱を通らないものを選ぶ。
     * lane ≠ 0（同じ 2 つの間の束 — D7）: id の小さい item から求めた形を lane × EDGE_LANE_STEP だけ平行にずらす（offsetElbow — A→B と
     * B→A は反対側へ。向きを入れ替えても同じ形）
     */
    function elbowShape(A, B, lane, loIsA) {
        if (lane && !loIsA) { return reverseShape(elbowShape(B, A, lane, true)); }
        var sp = portOf(A, endRef(B)), ep = portOf(B, endRef(A));
        var S1 = { x: sp.ox, y: sp.oy }, E1 = { x: ep.ox, y: ep.oy };
        var mx = (S1.x + E1.x) / 2, my = (S1.y + E1.y) / 2;
        var cands = [
            [S1, { x: mx, y: S1.y }, { x: mx, y: E1.y }, E1],
            [S1, { x: S1.x, y: my }, { x: E1.x, y: my }, E1],
            [S1, { x: E1.x, y: S1.y }, E1],
            [S1, { x: S1.x, y: E1.y }, E1]
        ];
        var l = Math.min(S1.x, E1.x), r = Math.max(S1.x, E1.x), t = Math.min(S1.y, E1.y), bt = Math.max(S1.y, E1.y);
        [sp.box, ep.box].forEach(function (b) {
            if (!b) { return; }
            l = Math.min(l, b.l); r = Math.max(r, b.r); t = Math.min(t, b.t); bt = Math.max(bt, b.b);
        });
        l -= ELBOW_STUB; r += ELBOW_STUB; t -= ELBOW_STUB; bt += ELBOW_STUB;
        cands.push([S1, { x: S1.x, y: t }, { x: E1.x, y: t }, E1], [S1, { x: S1.x, y: bt }, { x: E1.x, y: bt }, E1],
            [S1, { x: l, y: S1.y }, { x: l, y: E1.y }, E1], [S1, { x: r, y: S1.y }, { x: r, y: E1.y }, E1]);
        var best = null, bestScore = Infinity;
        cands.forEach(function (mid) {
            var pts = simplifyPolyline([{ x: sp.x, y: sp.y }].concat(mid, [{ x: ep.x, y: ep.y }]));
            if (pts.length < 2) { pts = [{ x: sp.x, y: sp.y }, { x: ep.x, y: ep.y }]; }
            var sc = elbowScore(pts, sp, ep);
            if (sc < bestScore - 1e-9) { best = pts; bestScore = sc; }
        });
        if (lane) { best = offsetElbow(best, lane * EDGE_LANE_STEP, sp, ep, !A.anchor, !B.anchor); }
        var m = polylineMidpoint(best);
        var last = best[best.length - 1];
        return { kind: 'poly', pts: best, x1: best[0].x, y1: best[0].y, x2: last.x, y2: last.y, cx: m.x, cy: m.y, curved: false, mx: m.x, my: m.y };
    }

    /** 折れ線の長さの真ん中の点 */
    function polylineMidpoint(pts) {
        var total = 0, i;
        for (i = 0; i + 1 < pts.length; i++) { total += Math.abs(pts[i + 1].x - pts[i].x) + Math.abs(pts[i + 1].y - pts[i].y); }
        var half = total / 2;
        for (i = 0; i + 1 < pts.length; i++) {
            var p = pts[i], q = pts[i + 1], seg = Math.abs(q.x - p.x) + Math.abs(q.y - p.y);
            if (half <= seg && seg > 0) { var k = half / seg; return { x: p.x + (q.x - p.x) * k, y: p.y + (q.y - p.y) * k }; }
            half -= seg;
        }
        return { x: pts[0].x, y: pts[0].y };
    }

    /**
     * 曲線（D6: なめらかな 3 次ベジェ）: 両端の出口（portOf — 折れ線と同じ辺・向き）から、その向きへ制御点を出す（長さは端の間の 4 割を
     * CURVE_HANDLE_MIN〜MAX に収める）。矢じりは曲線の接線に沿う。
     * lane ≠ 0（束 — D7）: id の小さい item から求め、進む向きの右手へ off = lane × EDGE_LANE_STEP ずらす（折れ線・直線の束と同じ向き）:
     * 付く位置の無い端は辺に沿って端を off（制御点も一緒に）、ずらさない端（付く位置・辺から外れる）はそのまま。そのうえで 2 つの制御点を
     * 同じだけ動かし、曲線の真ん中を、真ん中の接線（ずらす前）の右手へ off ずらす（端の向きと真ん中の向きが違う S 字でも真ん中が分かれる）
     */
    function curveShape(A, B, lane, loIsA) {
        if (lane && !loIsA) { return reverseShape(curveShape(B, A, lane, true)); }
        var sp = portOf(A, endRef(B)), ep = portOf(B, endRef(A));
        var dist = Math.sqrt((ep.x - sp.x) * (ep.x - sp.x) + (ep.y - sp.y) * (ep.y - sp.y));
        var k = Math.min(CURVE_HANDLE_MAX, Math.max(CURVE_HANDLE_MIN, dist * 0.4));
        var s = { x: sp.x, y: sp.y }, t = { x: ep.x, y: ep.y };
        var c1x = sp.x + sp.dx * k, c1y = sp.y + sp.dy * k, c2x = ep.x + ep.dx * k, c2y = ep.y + ep.dy * k;
        if (lane) {
            var off = lane * EDGE_LANE_STEP;
            var ns = { nx: -sp.dy, ny: sp.dx }, ne = { nx: ep.dy, ny: -ep.dx };
            var s0 = !A.anchor && slidesOnSide(sp, s, ns, off) ? { x: ns.nx * off, y: ns.ny * off } : { x: 0, y: 0 };
            var s3 = !B.anchor && slidesOnSide(ep, t, ne, off) ? { x: ne.nx * off, y: ne.ny * off } : { x: 0, y: 0 };
            // 真ん中の接線（t = 0.5 — (端の差 + 制御点の差) の向き）の右手の法線。真ん中の動き = (s0 + s3) / 2 + 0.75 × w
            var tx = (ep.x - sp.x) + (c2x - c1x), ty = (ep.y - sp.y) + (c2y - c1y), tl = Math.sqrt(tx * tx + ty * ty);
            var nm = tl > 1e-9 ? { x: -ty / tl, y: tx / tl } : { x: ns.nx, y: ns.ny };
            var wx = (off * nm.x - (s0.x + s3.x) / 2) / 0.75, wy = (off * nm.y - (s0.y + s3.y) / 2) / 0.75;
            s = { x: s.x + s0.x, y: s.y + s0.y };
            t = { x: t.x + s3.x, y: t.y + s3.y };
            c1x += s0.x + wx; c1y += s0.y + wy; c2x += s3.x + wx; c2y += s3.y + wy;
        }
        var mx = (s.x + 3 * c1x + 3 * c2x + t.x) / 8, my = (s.y + 3 * c1y + 3 * c2y + t.y) / 8;
        return { kind: 'cubic', x1: s.x, y1: s.y, x2: t.x, y2: t.y, c1x: c1x, c1y: c1y, c2x: c2x, c2y: c2y, cx: mx, cy: my, curved: true, mx: mx, my: my };
    }

    /**
     * 同じ 2 つの item を同じ付く位置で結ぶ線の束の鍵（向きは問わない。直線・折れ線・曲線を混ぜて 1 つの束 — 並んだ 2 つの間の直線と
     * 曲がらない折れ線のように、形の違う線も重なるので）。束にしない線（点の端・item が無い）は null（D7）
     */
    function laneKey(byId, e) {
        var f = endIdOf(e.from), t = endIdOf(e.to);
        if (f === '' || t === '' || !byId[f] || !byId[t]) { return null; }
        var fa = anchorKey(e.fromAnchor), ta = anchorKey(e.toAnchor);
        return f < t ? f + '\u0000' + fa + '\u0000' + t + '\u0000' + ta : t + '\u0000' + ta + '\u0000' + f + '\u0000' + fa;
    }

    function anchorKey(a) { var v = centerless(anchorValue(a)); return v ? v.x + ',' + v.y : 'c'; }

    /**
     * 描く線（両端があるもの）の形をまとめて決める。同じ 2 つの item を同じ付く位置（両方とも中心も同じ）で結ぶ線（A→B と B→A・
     * A→B が 2 本 … — 直線・折れ線・曲線を混ぜても）は doc.edges の並びの順に lane を振る: n 本なら i − (n − 1) / 2（2 本 = ±0.5、
     * 3 本 = −1, 0, +1 — 真ん中はずらさない）。直線は曲線に分け（今までどおり）、折れ線は平行にずらし、曲線はずらして膨らませる。
     * 1 本ならずらさない（D7: 付く位置が違う・点の端の線はずらさない）
     * opts.visibleOnly（画面の描画 — spec 20261207-1141-canvas-layers D4）: 非表示のレイヤーの線は描かず・束にも数えない（見えている線
     * だけで分ける。端の item は非表示のレイヤーにあっても、その箱へ向けて描く）
     * @returns {object} edge id → 形（上の形）
     */
    function edgeGeometries(doc, opts) {
        var byId = itemMap(doc);
        var groups = Object.create(null), lanes = Object.create(null);
        var edges = (doc && doc.edges) || [];
        if (opts && opts.visibleOnly) {
            var info = layerInfo(doc);
            edges = edges.filter(function (e) { return !!e && !info.list[layerIndexOf(info, e)].hidden; });
        }
        edges.forEach(function (e) {
            if (!e) { return; }
            var k = laneKey(byId, e);
            if (k !== null) { (groups[k] || (groups[k] = [])).push(e.id); }
        });
        Object.keys(groups).forEach(function (k) {
            var g = groups[k], n = g.length;
            if (n > 1) { g.forEach(function (id, i) { lanes[id] = i - (n - 1) / 2; }); }
        });
        var out = Object.create(null);
        edges.forEach(function (e) {
            if (!e) { return; }
            var geo = edgeShape(byId, e, lanes[e.id] || 0);
            if (geo) { out[e.id] = geo; }
        });
        return out;
    }

    /** 1 本の線の形（束のずらしなし — doc.edges に無い線の写しなど）。端が無ければ null */
    function edgeGeometry(doc, e) {
        return e ? edgeShape(itemMap(doc), e, 0) : null;
    }

    /**
     * 線 e の両端の基準の点（world）: 付く位置の点・中心（付く位置の無い端）・生存線の点線の上の付く高さ・点の端の点（無い端は null）。
     * 2 つを結ぶ向きが線の向き（直線 — 付く位置の無い端は、この向きで箱の縁を切る）。折れ線の出口もこの点の高さ（横の辺）・横の位置（縦の
     * 辺）なので、2 つを縦 / 横にそろえると曲がりが無くなる。spec 20261208-1204-canvas-shift-straighten: Shift で動かす item の線を水平 /
     * 垂直にそろえる・Shift で引く線の端の角度を 0°・45°・90° に吸い付ける（webview）
     * @returns {{ from: {x, y} | null, to: {x, y} | null }}
     */
    function edgeEndRefs(doc, e) {
        var byId = itemMap(doc);
        var a = e ? edgeEnd(byId, e, 'from') : null, b = e ? edgeEnd(byId, e, 'to') : null;
        return { from: a ? endRef(a) : null, to: b ? endRef(b) : null };
    }

    /** 形をなぞる点の並び（範囲・範囲選択に使う。曲線は segments 個に分ける） */
    function edgePathPoints(geo, segments) {
        if (!geo) { return []; }
        if (geo.kind === 'poly') { return geo.pts.map(function (p) { return { x: p.x, y: p.y }; }); }
        if (geo.kind !== 'quad' && geo.kind !== 'cubic') { return [{ x: geo.x1, y: geo.y1 }, { x: geo.x2, y: geo.y2 }]; }
        var n = Math.max(2, segments || 16), out = [];
        for (var i = 0; i <= n; i++) {
            var t = i / n, u = 1 - t;
            if (geo.kind === 'quad') {
                out.push({ x: u * u * geo.x1 + 2 * u * t * geo.cx + t * t * geo.x2, y: u * u * geo.y1 + 2 * u * t * geo.cy + t * t * geo.y2 });
            } else {
                out.push({
                    x: u * u * u * geo.x1 + 3 * u * u * t * geo.c1x + 3 * u * t * t * geo.c2x + t * t * t * geo.x2,
                    y: u * u * u * geo.y1 + 3 * u * u * t * geo.c1y + 3 * u * t * t * geo.c2y + t * t * t * geo.y2
                });
            }
        }
        return out;
    }

    /** 形の外接矩形 { minX, minY, maxX, maxY }（形が無ければ null） */
    function edgeBounds(geo) {
        var pts = edgePathPoints(geo, 16);
        if (!pts.length) { return null; }
        var b = { minX: pts[0].x, minY: pts[0].y, maxX: pts[0].x, maxY: pts[0].y };
        pts.forEach(function (p) {
            b.minX = Math.min(b.minX, p.x); b.minY = Math.min(b.minY, p.y);
            b.maxX = Math.max(b.maxX, p.x); b.maxY = Math.max(b.maxY, p.y);
        });
        return b;
    }

    /**
     * rect（{x,y,w,h}・world 座標）に形の全体が収まる、点の端を持つ線の id（範囲選択 — spec 20261207-1140-canvas-lines: 自由な線は
     * 全体が入ると選ぶ。両端とも item に付いた線は今までどおり範囲選択では選ばない）。geoms を渡すと使う（edgeGeometries の返り値）
     */
    function freeEdgesInRect(canvas, rect, geoms) {
        var x1 = Math.min(rect.x, rect.x + rect.w), x2 = Math.max(rect.x, rect.x + rect.w);
        var y1 = Math.min(rect.y, rect.y + rect.h), y2 = Math.max(rect.y, rect.y + rect.h);
        var g = geoms || edgeGeometries(canvas), out = [];
        ((canvas && canvas.edges) || []).forEach(function (e) {
            if (!e || !edgeHasFreeEnd(e) || !g[e.id]) { return; }
            var b = edgeBounds(g[e.id]);
            if (b && b.minX >= x1 && b.maxX <= x2 && b.minY >= y1 && b.maxY <= y2) { out.push(e.id); }
        });
        return out;
    }

    /**
     * item の上の点 (wx, wy) に線の端を付けるときの付く位置（spec 20261207-1140-canvas-lines D2）: 箱の中の割合（0〜1 に丸め、小数 4 桁）。
     * 中心から幅・高さの CENTER_SNAP（20%）以内なら中心 = null（付く位置の欄を書かない — 今までと同じ描き方）
     */
    function anchorAt(it, wx, wy) {
        if (!it) { return null; }
        var ax = it.w > 0 ? clamp01((num(wx, 0) - it.x) / it.w) : 0.5, ay = it.h > 0 ? clamp01((num(wy, 0) - it.y) / it.h) : 0.5;
        // spec 20261207-1142-canvas-shapes-uml D4: 生存線の点線（名前の箱の下）ではいつも点線の上（x = 0.5）の離した高さに付く（中心に
        // 吸い付かない — メッセージは離した高さ）。名前の箱の上では箱の中の離した所（中心にも吸い付かない — 生存線の中心は点線の途中）
        if (isLifeline(it)) {
            var head = Math.min(LIFELINE_HEAD, it.h);
            if (num(wy, 0) - it.y >= head) { ax = 0.5; }
            var lx = Math.round(ax * 10000) / 10000, ly = Math.round(ay * 10000) / 10000;
            // ちょうど真ん中（0.5, 0.5）は「付く位置なし」と同じ欄になる（書かない）— 高さに付いたことを残すため 1 万分の 1 だけずらす（0.03px 程度）
            if (lx === 0.5 && ly === 0.5) { ly = 0.5001; }
            return { x: lx, y: ly };
        }
        if (Math.abs(ax - 0.5) <= CENTER_SNAP + 1e-9 && Math.abs(ay - 0.5) <= CENTER_SNAP + 1e-9) { return null; }
        return { x: Math.round(ax * 10000) / 10000, y: Math.round(ay * 10000) / 10000 };
    }

    // ── 生存線と実行中の箱（spec 20261207-1142-canvas-shapes-uml D4）──
    //   どの実行中の箱がどの生存線に付いているかは欄に書かない（フレームの中身と同じく形で決める — 箱の真ん中の x が点線の x）。
    //   生存線を動かすと付いている箱も一緒に動き（webview の movingIds）、線（メッセージ）の端は付く位置のまま付いていく

    /** 生存線の点線の x（world） */
    function lifelineLineX(it) { return it.x + it.w / 2; }

    /**
     * 実行中の箱 act を吸い付ける生存線: 箱の真ん中の x が点線から tol（world px）以内で、箱の真ん中の y が生存線の縦の範囲にあるもの
     * のうち、点線にいちばん近いもの。吸い付けた x（箱の左上 — 真ん中が点線）と生存線を返す（無ければ null）。opts.canUse(it) が false の
     * 生存線（非表示・ロックのレイヤー — webview が決める）・opts.exclude の id の item は使わない
     */
    function lifelineSnap(canvas, act, tol, opts) {
        if (!act || !canvas) { return null; }
        var cx = act.x + act.w / 2, cy = act.y + act.h / 2, best = null, bestD = Infinity;
        var ex = (opts && opts.exclude) || null, can = opts && typeof opts.canUse === 'function' ? opts.canUse : null;
        (canvas.items || []).forEach(function (it) {
            if (!isLifeline(it) || it === act || (ex && ex[it.id]) || (can && !can(it))) { return; }
            var d = Math.abs(lifelineLineX(it) - cx);
            if (d <= tol && cy >= it.y && cy <= it.y + it.h && d < bestD) { best = it; bestD = d; }
        });
        return best ? { x: Math.round(lifelineLineX(best) - act.w / 2), lifeline: best } : null;
    }

    /** 生存線 id に付いている実行中の箱の id（箱の真ん中の x が点線から ACTIVATION_ATTACH_TOL 以内・真ん中の y が生存線の縦の範囲）。並びの順 */
    function lifelineActivationIds(canvas, id) {
        var l = findItem(canvas, id);
        if (!isLifeline(l)) { return []; }
        var lx = lifelineLineX(l), out = [];
        canvas.items.forEach(function (it) {
            if (!isActivation(it)) { return; }
            var cy = it.y + it.h / 2;
            if (Math.abs(it.x + it.w / 2 - lx) <= ACTIVATION_ATTACH_TOL && cy >= l.y && cy <= l.y + l.h) { out.push(it.id); }
        });
        return out;
    }

    /**
     * 実行中の箱 act が付いている生存線（lifelineActivationIds の逆 — 箱の真ん中の x が点線から ACTIVATION_ATTACH_TOL 以内・真ん中の y が
     * 生存線の縦の範囲。点線にいちばん近いもの）。無ければ null。webview は箱の大きさを変える間、真ん中をこの点線の上に保つ
     */
    function activationLifeline(canvas, act) {
        if (!isActivation(act)) { return null; }
        var s = lifelineSnap(canvas, act, ACTIVATION_ATTACH_TOL);
        return s ? s.lifeline : null;
    }

    /**
     * 生存線 id に付いた線の端の、world の高さと割合の x の一覧（長さを変える前に 1 度とる — resizeLifeline に渡す。付く位置の無い端は
     * 真ん中 — 生存線の描き方: lifelineEnd）。[{ edge, which, ax, wy }]。形の違う付く位置（この版が知らない値 — 描くときは真ん中）の端は
     * 入れない（付け直すとその値が消える — ADR-0016「知っている欄の知らない値も捨てずに残す」。そのまま残す）
     */
    function lifelineEndOffsets(canvas, id) {
        var it = findItem(canvas, id);
        return it ? lifelineEndOffsetsAt(canvas, it, it.h) : [];
    }

    /** lifelineEndOffsets の中身: 生存線 it の高さを h として数える（読む・貼るときに範囲に収める前の h — normalizeCanvas・pasteFragment） */
    function lifelineEndOffsetsAt(canvas, it, h) {
        var out = [];
        canvas.edges.forEach(function (e) {
            ['from', 'to'].forEach(function (w) {
                if (endIdOf(e[w]) !== String(it.id) || isPointEnd(e, w)) { return; }
                var raw = e[w + 'Anchor'], a = anchorValue(raw);
                if (!a && raw !== undefined && raw !== null) { return; }   // 形の違う付く位置は付け直さない（残す）
                if (!a) { a = { x: 0.5, y: 0.5 }; }
                out.push({ edge: e.id, which: w, ax: a.x, wy: it.y + a.y * h });
            });
        });
        return out;
    }

    /**
     * 生存線 it に付いた線の端（offsets — lifelineEndOffsets の形）を world の同じ高さに付け直す（今の h の割合 — 範囲の外は端へ）。今の
     * 付く位置の写しの x・y・item だけを書き換える（付く位置のこの版が知らない欄は残す — ADR-0016。形の違う付く位置は触らない）。
     * resizeLifeline と、読む・貼るときに範囲の外の h を収めたとき（normalizeCanvas・pasteFragment — 開いただけでメッセージが動かない）
     */
    function refitLifelineEnds(canvas, it, offsets) {
        (offsets || []).forEach(function (o) {
            var e = findEdge(canvas, o.edge);
            if (!e || (o.which !== 'from' && o.which !== 'to') || endIdOf(e[o.which]) !== String(it.id) || isPointEnd(e, o.which)) { return; }
            var key = o.which + 'Anchor', cur = e[key];
            if (cur !== undefined && cur !== null && !anchorValue(cur)) { return; }
            var a = cur && typeof cur === 'object' ? clone(cur) : {};
            var y = it.h > 0 ? clamp01((o.wy - it.y) / it.h) : 0.5;
            a.x = o.ax;
            a.y = Math.round(y * 1e6) / 1e6;
            var v = anchorFieldValue(a, true, it.id);
            if (v === undefined) { delete e[key]; } else { e[key] = v; }
            raiseVersion(canvas, edgeVersion(e));
        });
    }

    /**
     * 生存線の位置・大きさを変える（D4: 下の端のドラッグ・四隅の大きさの変更）。h は範囲（点線 40〜20000px）に収める。offsets
     * （lifelineEndOffsets — 変える前の形）の線の端は world の同じ高さに付け直す（長さを変えてもメッセージが動かない。範囲の外になったら
     * 端へ — refitLifelineEnds）。activationIds（付いている実行中の箱 — 変える前に lifelineActivationIds でとる。無ければ今付いているもの）は
     * 新しい点線の上へ横に動かす（幅を変えて点線の x が動いても箱は付いたまま — 続けて生存線を動かすと一緒に動く）。変えた item を返す
     */
    function resizeLifeline(canvas, id, box, offsets, activationIds) {
        assertWritable(canvas);
        var it = findItem(canvas, id);
        if (!isLifeline(it)) { return it ? updateItem(canvas, id, box) : null; }
        var acts = Array.isArray(activationIds) ? activationIds : lifelineActivationIds(canvas, id);
        var lx0 = lifelineLineX(it);
        updateItem(canvas, id, box || {});
        var lx = lifelineLineX(it);
        // 点線の x が動いたときだけ（長さだけを変えたときは箱を触らない — 奇数の幅の丸めで 1px 跳ねない）
        if (lx !== lx0) {
            acts.forEach(function (aid) {
                var a = findItem(canvas, aid);
                if (isActivation(a)) { updateItem(canvas, a.id, { x: Math.round(lx - a.w / 2) }); }
            });
        }
        refitLifelineEnds(canvas, it, offsets);
        return it;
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
     * version は requiredVersion まで上げてから書く（D2: file の item・既定でない線を使った canvas は 2。下げない）。
     * spec 20261207-1141-canvas-layers D6: items はレイヤーの順（奥から手前・同じレイヤーの中は今の並び）に並べ直してから書く — 描く
     * 重なり順は変わらず（並べ直しは canvas にも残す）、layers を知らない版（rc.9）が items の並びで描いても同じ重なりに見える
     */
    function serializeCanvas(canvas) {
        assertWritable(canvas);
        raiseVersion(canvas, requiredVersion(canvas));
        if (Array.isArray(canvas.layers) && canvas.layers.length > 1) { canvas.items = layerOrderedItems(canvas); }
        var c = ordered(canvas, CANVAS_KEYS);
        c.items = canvas.items.map(function (it) { return ordered(it, ITEM_KEYS); });
        c.edges = canvas.edges.map(function (e) { return ordered(e, EDGE_KEYS); });
        if (Array.isArray(canvas.layers)) {
            c.layers = canvas.layers.map(function (l) { return isPlainObject(l) ? ordered(l, LAYER_KEYS) : l; });
        }
        return JSON.stringify(c, null, 2) + '\n';
    }

    function clone(o) { return JSON.parse(JSON.stringify(o)); }

    // ── host 向けの補助 ──

    /**
     * 検索する文字（タイトル・付箋 / テキスト / 図形 / フレームの文字・クラスの属性 / 操作の区画・アイコンの名前・矢印のラベル）を、どこの文字かと一緒に並びの順で返す。
     * [{ id, kind: 'title'|'item'|'edge', text }] — id は item / edge の id（タイトルは null）。
     * 検索の結果から当たった item を選ぶため（host の searchFilesStreaming・CLI の fractal-search が同じ並びで使う）。
     * 未知の version（読み取り専用）の中身も読む（形が今と違う欄は飛ばす）
     */
    function listSearchEntries(canvas) {
        var out = [];
        if (!canvas) { return out; }
        if (canvas.title) { out.push({ id: null, kind: 'title', text: String(canvas.title) }); }
        (Array.isArray(canvas.items) ? canvas.items : []).forEach(function (it) {
            var iid = it && it.id !== undefined && it.id !== null ? String(it.id) : null;
            if (it && typeof it.text === 'string' && it.text) {
                out.push({ id: iid, kind: 'item', text: it.text });
            }
            // spec 20261207-1142-canvas-shapes-uml D3: クラスの属性・操作の区画（名前は text — 上で数えた）。文字の区画だけ。クラスから
            // 形を変えた図形の区画は描かない（クラスに戻すまで見えない）ので数えない — 検索の結果から開いても当たった文字が見えないため
            if (isClassShape(it) && Array.isArray(it.sections)) {
                for (var i = 1; i < it.sections.length; i++) {
                    if (typeof it.sections[i] === 'string' && it.sections[i]) { out.push({ id: iid, kind: 'item', text: it.sections[i] }); }
                }
            }
            // spec 20261207-1143-canvas-icon-libraries D2: アイコンの下に出す名前（label — EC2・S3 などで探せる）
            if (it && it.type === 'image' && typeof it.label === 'string' && it.label) { out.push({ id: iid, kind: 'item', text: it.label }); }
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
    /**
     * spec 20261207-1323-cleanup-reference-safety（CV-2）: 一覧の関数は、この版より新しい形の canvas（items が配列でない・src が文字でない —
     * 未知の version の中身はそのまま返る）でも投げない（数えるのは文字の値だけ。そのほかは呼ぶ側が中身の文字列から拾う）
     */
    function listableItemsOf(canvas) {
        return canvas && Array.isArray(canvas.items) ? canvas.items : [];
    }

    function listLinks(canvas) {
        var seen = Object.create(null), out = [];
        listableItemsOf(canvas).forEach(function (it) {
            if (it && it.type === 'link' && typeof it.link === 'string' && it.link && !seen[it.link]) { seen[it.link] = true; out.push(it.link); }
        });
        return out;
    }

    /** 画像の src（重複なし） */
    function listImageSrcs(canvas) {
        var seen = Object.create(null), out = [];
        listableItemsOf(canvas).forEach(function (it) {
            if (it && it.type === 'image' && typeof it.src === 'string' && it.src && !seen[it.src]) { seen[it.src] = true; out.push(it.src); }
        });
        return out;
    }

    /** file の item（ファイルのカード — round2 D1）の src（重複なし・並び順）。開く・運ぶ・数える前に isSafeFileSrc で確かめる */
    function listFileSrcs(canvas) {
        var seen = Object.create(null), out = [];
        listableItemsOf(canvas).forEach(function (it) {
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
        /** 知っている欄でも、形の決まっていない値（知らない値・付く位置・点 — spec 20261207-1140-canvas-lines D1）の中の src も拾う */
        function addObjectValues(o, keys) {
            if (!o || typeof o !== 'object') { return; }
            keys.forEach(function (k) {
                if (o[k] && typeof o[k] === 'object') {
                    try { parts.push('{' + JSON.stringify(k) + ':' + JSON.stringify(o[k]) + '}'); } catch (e) { /* 数えない */ }
                }
            });
        }
        (Array.isArray(canvas.items) ? canvas.items : []).forEach(function (it) {
            if (it && typeof it === 'object') {
                addExtras(it, isKnownItemType(it.type) ? KNOWN_ITEM_KEYS[it.type] : []);
                // 図形の形・区画の欄の知らない形（spec 20261207-1142-canvas-shapes-uml D3 — 新しい版が区画に画像を足したかもしれない）
                if (it.type === 'shape') { addObjectValues(it, ['shape', 'sections']); }
                // アイコンの label・icon の中（spec 20261207-1143-canvas-icon-libraries D2 — 新しい版が足した欄の src も数える）
                if (it.type === 'image') { addObjectValues(it, ['label', 'icon']); }
            }
        });
        (Array.isArray(canvas.edges) ? canvas.edges : []).forEach(function (e) {
            addExtras(e, EDGE_KEYS);
            addObjectValues(e, ['fromAnchor', 'toAnchor', 'fromPoint', 'toPoint', 'fromEnd', 'toEnd', 'style', 'width', 'route']);
        });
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
        // spec 20261207-1142-canvas-shapes-uml: 図形の分類・形ごとの既定・生存線・クラスの区画・実行中の箱
        SHAPE_GROUPS: SHAPE_GROUPS.map(function (g) { return { id: g.id, shapes: g.shapes.slice() }; }),
        defaultSize: defaultSize,
        LIFELINE_HEAD: LIFELINE_HEAD,
        LIFELINE_MIN_LENGTH: LIFELINE_MIN_LENGTH,
        LIFELINE_MAX_LENGTH: LIFELINE_MAX_LENGTH,
        clampLifelineHeight: clampLifelineHeight,
        isLifeline: isLifeline,
        isActivation: isActivation,
        isClassShape: isClassShape,
        classSections: classSections,
        isEditableClassSection: isEditableClassSection,
        setClassSection: setClassSection,
        lifelineSnap: lifelineSnap,
        lifelineActivationIds: lifelineActivationIds,
        activationLifeline: activationLifeline,
        lifelineEndOffsets: lifelineEndOffsets,
        resizeLifeline: resizeLifeline,
        // spec 20261207-1143-canvas-icon-libraries: アイコン（label・icon を持つ画像）・下の名前の帯の高さ（線の端・下の青丸）
        isIconImage: isIconImage,
        iconLabelBand: iconLabelBand,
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
        // spec 20261207-1141-canvas-layers: レイヤー（並び・非表示・ロック・移す）
        LAYER_KEYS: LAYER_KEYS.slice(),
        layerInfo: layerInfo,
        layerIndexOf: layerIndexOf,
        layerOf: layerOf,
        layerOrderedItems: layerOrderedItems,
        ensureLayers: ensureLayers,
        addLayer: addLayer,
        renameLayer: renameLayer,
        setLayerVisible: setLayerVisible,
        setLayerLocked: setLayerLocked,
        moveLayer: moveLayer,
        removeLayer: removeLayer,
        moveToLayer: moveToLayer,
        EDGE_ENDS: EDGE_ENDS.slice(),
        EDGE_END_DEFAULTS: { fromEnd: EDGE_END_DEFAULTS.fromEnd, toEnd: EDGE_END_DEFAULTS.toEnd },
        edgeEnds: edgeEnds,
        EDGE_STYLES: EDGE_STYLES.slice(),
        EDGE_WIDTHS: EDGE_WIDTHS.slice(),
        EDGE_STROKE_DEFAULTS: { style: EDGE_STROKE_DEFAULTS.style, width: EDGE_STROKE_DEFAULTS.width },
        edgeStroke: edgeStroke,
        // spec 20261207-1140-canvas-lines: 線の端（付く位置・点）・線の形（route）・線の形の幾何
        EDGE_ROUTES: EDGE_ROUTES.slice(),
        EDGE_ROUTE_DEFAULT: EDGE_ROUTE_DEFAULT,
        // rc.9 が知っている値（version 3 の決まり — requiredVersion。写し）
        RC9_VALUES: { shape: RC9_VALUES.shape.slice(), end: RC9_VALUES.end.slice(), style: RC9_VALUES.style.slice(), width: RC9_VALUES.width.slice() },
        CENTER_SNAP: CENTER_SNAP,
        edgeRoute: edgeRoute,
        edgeHasFreeEnd: edgeHasFreeEnd,
        isPointEnd: isPointEnd,
        anchorAt: anchorAt,
        setEdgeEnd: setEdgeEnd,
        moveEdges: moveEdges,
        edgeGeometries: edgeGeometries,
        edgeGeometry: edgeGeometry,
        edgeEndRefs: edgeEndRefs,
        edgePathPoints: edgePathPoints,
        edgeBounds: edgeBounds,
        freeEdgesInRect: freeEdgesInRect,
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
