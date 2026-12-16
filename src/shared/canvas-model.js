// canvas-model — キャンバス（.canvas）の正典モデル（spec 20261201-1713-canvas / ADR-0016）
//
// 🔴 canvas の item・edge を作る関数はここ 1 つに限る（L-20261109-new-out-node-format）。
//    host（notes-file-manager / outlinerProvider 相当）・MCP・webview はすべてこのファイルを呼ぶ。
//
// 形（D1）:
//   { version: 1 | 2 | 3, id, title, items: [{ id, type, x, y, w, h, text?, color?, shape?, sections?, link?, src?, name?, size?, layer? }],
//     edges: [{ id, from?, fromAnchor?, fromPoint?, to?, toAnchor?, toPoint?, label?, color?, fromEnd?, toEnd?, style?, width?, route?, fromOn?, toOn?, points?, manual?, layer? }],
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
//   - spec 20261211-1333-canvas-line-to-line D1: 線の端の 3 つめの形「線に付く」= fromOn / toOn（{ edge: 相手の線の id, t: 相手の線の形に
//     沿った長さの割合 0〜1 }）。付いた端も今の位置の点（fromPoint / toPoint）を必ず一緒に書く（古い版はつながりの無い点の端として読む —
//     version は 3 のまま）。位置はいつも相手の線から決める（下の「── 線に付く端 ──」）。ファイルのつながりには書いたときの点 x・y も入れる
//     （{ edge, t, x, y } — 古い版での変更を読むときに見分ける。中身のモデルには持たない — 2026-12-11 改め）。spec 20261211-1925-canvas-line-
//     bend-points D6: 相手の線の端（始点・終点 — t が 0 / 1）に吸い付けて付けた端は end: true（{ edge, t, end }）— 相手の線のその端が動けば
//     一緒に動く。途中に付けた端・縮められて端へ寄った端は持たない（今の決まり — 動かなかった端からの距離）
//   - spec 20261211-1925-canvas-line-bend-points D1: 線の曲がり点 points = [{ x, y }, …]（world — 直角の線なら手で決めた角）と manual: true
//     （手動）。manual が無ければ自動（今の描き方 — points があっても使わない。覚えておくだけ）。手動の線は points を通る形（直線 = 折れ線・
//     曲線 = なめらかに通る・直角の線 = 直角に折れる — 下の「── 曲がり点 ──」）。点の無い手動の線は自動の形と同じ。既定と同じ値（空の
//     points・manual: false）は書かない。知らない値・形の違う値は残して自動で描く。version 2（rc.9 は知らない欄として残し、自動の形で描く）
//   - spec 20261211-1911-canvas-frame-style-icon-frame D1: フレームの見た目の欄 corner: 'square'（無い = 角丸）・color（まとめての色 —
//     線はその色・中はその色を薄くした色。色名（パレット）か #rrggbb）・stroke / fill（線だけ・中だけの色 — 色名・#rrggbb・'none' = 線なし /
//     透明。color より先）・lineStyle: 'solid'（無い = 破線）・icon（左上の角の小さなアイコン { src, library?, path? } — アイコンの icon と
//     同じ形 + src = canvas からの相対パス）。どれも無ければ今の見た目（既定と同じ値は書かない）。読み方は frameStyle（知らない値・形の
//     違う値は残し、その欄が無いのと同じに描く）、書き方は setFrameStyle / updateItem（下の「── フレームの見た目 ──」）。color だけは
//     rc.8 も残すので version 1 のまま、ほかの欄を持つ canvas は version 2（rc.9〜rc.17 は知らない欄として残し、今の見た目で描く）
//   - spec 20261208-1235-canvas-as-attachment（2026-12-13 の改め — D1 案 B）: 持ち物の印 attachment: true（top-level・edges の後ろ）=
//     md・ノードが持つキャンバス（台帳に入れない — host はツリーへ自動で足さない）。印は true だけ（ほかの値は読んで残すが、印には数えない）。
//     書くのは host の持ち主が変わる操作だけ（作る・写す・ツリーから移す = 付ける / ツリーへ戻す・移す = 外す — isAttachmentCanvas /
//     setAttachment / setAttachmentText）。version は上げない（rc.9〜rc.17 は知らない欄として残す。rc.7・rc.8 は version 1 のキャンバスを直して
//     書くときに捨てる — その版で直したあとはツリーに出ることがある: spec D11。rc.6 以前はキャンバスを読み書きしない）。印だけの違いの比べ方・
//     保存の中身の印の合わせ方も正典（sameExceptAttachment / matchAttachmentText — host のエディタの保存・外の変更の照合）
//
// 不変条件:
//   - items・edges の id は 1 枚の中で一意（normalize で重複は振り直す）
//   - edge の両端は「存在する item を指す from / to」か「数の x・y を持つ fromPoint / toPoint」（どちらも無い端の edge は捨てる。
//     item を消すと付いていた edge も消す — D8 の線は点にして残す）。from と to は同じ item を指さない（自分へのループは作らない）
//   - 線に付く端（fromOn / toOn — spec 20261211-1333-canvas-line-to-line）も点（fromPoint / toPoint）をいつも持つ（読むときに無ければ
//     相手の線から求める。書き出しの前に今の位置へ書き直す）。線に付いた端の鎖は輪にならない（輪のつながりは点として描く）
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
     * 偶数でない幅の丸めの 0.5px を含む）。生存線を動かすと付いている箱も一緒に動く（movingItemIds）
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

    /**
     * 書き出しのキー順（安定させる — diff を小さく保つ。この版が知らない欄はこの後ろに読んだ順で — D2）。attachment（持ち物の印 — spec
     * 20261208-1235-canvas-as-attachment 2026-12-13 の改め）は edges のすぐ後ろ（rc.9〜rc.17 は知らない欄として edges の後ろに読んだ順で書く —
     * 古い版で読んで書いても同じ文字列。layers など読んだ知らない欄はその後ろ）
     */
    var CANVAS_KEYS = ['version', 'id', 'title', 'items', 'edges', 'attachment'];
    // label・icon（spec 20261207-1143-canvas-icon-libraries D2）は rc.9 が知らない欄として後ろに書く所と同じ並び（rc.9 で読んで書いても同じ文字列）
    // corner・stroke・fill・lineStyle（spec 20261211-1911-canvas-frame-style-icon-frame D1 — フレームの見た目）は icon の後ろ（rc.9 / rc.17 は
    // 知らない欄として icon の後ろ・layer の前に読んだ順で書く — 古い版で読んで書いても同じ文字列）
    var ITEM_KEYS = ['id', 'type', 'x', 'y', 'w', 'h', 'text', 'color', 'shape', 'sections', 'link', 'src', 'name', 'size', 'label', 'icon',
        'corner', 'stroke', 'fill', 'lineStyle'];
    // fromOn / toOn（spec 20261211-1333-canvas-line-to-line D1）は rc.10〜rc.17 が知らない欄として後ろに書く所と同じ並び（route の後ろ・
    // layer などの知らない欄の前 — 古い版で読んで書いても同じ文字列）。points・manual（spec 20261211-1925-canvas-line-bend-points D1 — 曲がり点・
    // 手動）も同じ考えで toOn の後ろ（rc.9 / rc.17 は知らない欄として読んだ順のまま書く）。pointsEnds = 曲がり点を書いたときの両端と点の指紋（ファイル・
    // 中のクリップボードの断片の中だけ — 書き出し・extractFragment が足し、読む・貼るときに使って外す: bendPointsForEnds。中身のモデルには持たない）
    var EDGE_KEYS = ['id', 'from', 'fromAnchor', 'fromPoint', 'to', 'toAnchor', 'toPoint', 'label', 'color', 'fromEnd', 'toEnd', 'style', 'width', 'route', 'fromOn', 'toOn',
        'points', 'manual', 'pointsEnds'];
    /**
     * 種類ごとにこの版が知っている欄（createItem が作る欄）。ITEM_KEYS に載っていても、その種類が使わない欄（画像の text・name・size、
     * 付箋の link・src など）は知らない欄として残す（D2: 新しい版がその種類に足した欄を、version を上げなくても消さない）
     */
    var ITEM_COMMON_KEYS = ['id', 'type', 'x', 'y', 'w', 'h', 'color'];
    var KNOWN_ITEM_KEYS = {
        sticky: ITEM_COMMON_KEYS.concat(['text']),
        text: ITEM_COMMON_KEYS.concat(['text']),
        shape: ITEM_COMMON_KEYS.concat(['text', 'shape', 'sections']),
        // spec 20261211-1911-canvas-frame-style-icon-frame D1: フレームの角・色（まとめて・線・中）・線の種類・角のアイコン
        frame: ITEM_COMMON_KEYS.concat(['text', 'corner', 'stroke', 'fill', 'lineStyle', 'icon']),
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

    /**
     * 線に付く端の欄（fromOn / toOn — spec 20261211-1333-canvas-line-to-line D1）の知っている形: { edge: 相手の線の id（空でない文字。
     * 有限の数は文字にする）, t: 相手の線の形に沿った長さの割合（数 — 0〜1 に丸める）}。違う形なら null（その端は点として描く — 欄は残す）。
     * end = 相手の線の端（始点・終点）に吸い付けて付けた端か（spec 20261211-1925-canvas-line-bend-points D6: end が true で t がちょうど 0 / 1
     * のときだけ — ほかの end の値は知らない値として残すだけ）
     */
    function onValue(v) {
        if (!v || typeof v !== 'object' || Array.isArray(v)) { return null; }
        var id = typeof v.edge === 'string' ? v.edge : (typeof v.edge === 'number' && isFinite(v.edge) ? String(v.edge) : '');
        var t = num(v.t, NaN);
        if (!id || !isFinite(t)) { return null; }
        var tt = clamp01(t);
        return { edge: id, t: tt, end: v.end === true && (tt === 0 || tt === 1) };
    }

    /**
     * 線に付く端の割合の書き方: 0〜1 に収めるだけ（丸めない — 丸めると Shift で角度をそろえて付けた線が少し傾き、折れ線に曲がりが増える:
     * 2026-12-11 レビュー。割合は操作のたびに形から求め直すので、端数は積もらない）
     */
    function roundT(t) { return clamp01(t); }

    /**
     * この版が書いたときの付いた端の点（fromOn / toOn の x・y — spec 20261211-1333-canvas-line-to-line D1 の 2026-12-11 改め）。読むときに
     * fromPoint / toPoint と比べ、古い版（つながりを知らない — 点だけを動かす）が端を動かしたかを見分ける。無い・数でなければ null
     */
    function savedOnPoint(v) {
        return v && typeof v === 'object' && typeof v.x === 'number' && isFinite(v.x) && typeof v.y === 'number' && isFinite(v.y) ? { x: v.x, y: v.y } : null;
    }

    /** 付いた端の点（fromPoint / toPoint）の書き方（小数 6 桁） */
    function roundPos(v) { return Math.round(v * 1e6) / 1e6; }

    /**
     * 線に付く端の欄に書く値: 知っている形は edge・t をそろえた値（keepUnknown — 読み・貼り付け — ならこの版が知らない欄も残す）。違う形は
     * keepUnknown のときだけそのまま残し（新しい版の形かもしれない — 点の端として描く）、ほか（作る・変える）は書かない（undefined）
     */
    function onFieldValue(v, keepUnknown) {
        var o = onValue(v);
        if (o) {
            var out = keepUnknown ? clone(v) : {};
            out.edge = o.edge;
            out.t = roundT(o.t);
            if (o.end) { out.end = true; }   // spec 20261211-1925-canvas-line-bend-points D6（相手の線の端に付けた端）
            return out;
        }
        return keepUnknown && v !== undefined && v !== null && v !== '' ? clone(v) : undefined;
    }

    /** item の id の欄（from / to）の文字（無い・空なら ''） */
    function endIdOf(v) { return v === undefined || v === null ? '' : String(v); }

    /**
     * edge の which の端が線に付く端の形か（item に付かず、知っている形の fromOn / toOn を持つ — spec 20261211-1333-canvas-line-to-line D1）。
     * 相手の線があるか・輪にならないか（付いているとして描くか）は lineResolver の target が決める（無ければ点の端として描く）
     */
    function isOnEnd(e, which) { return !!e && endIdOf(e[which]) === '' && !!onValue(e[which + 'On']); }

    /** 線に付く端の欄（形を問わない）を持つ線がこの中身にあるか（無ければ線に付く端の計算をしない — 今までと同じ速さ） */
    function hasOnFields(doc) {
        var edges = (doc && Array.isArray(doc.edges)) ? doc.edges : [];
        for (var i = 0; i < edges.length; i++) {
            var e = edges[i];
            if (e && typeof e === 'object' && (e.fromOn !== undefined || e.toOn !== undefined)) { return true; }
        }
        return false;
    }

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

    // ── フレームの見た目（spec 20261211-1911-canvas-frame-style-icon-frame）──
    //   D1: corner: 'square'（無い = 角丸）・color（まとめて — 線はその色・中はその色を薄く）・stroke / fill（線だけ・中だけ — 'none' = 線なし /
    //   透明。color より先）・lineStyle: 'solid'（無い = 破線）・icon（左上の角のアイコン { src, library?, path? }）。既定と同じ値（角丸・破線・
    //   既定の色 = 欄が無い）は書かない。読むときは知らない値・形の違う値も残し（keepUnknownItemValues）、その欄が無いのと同じに描く（frameStyle）。
    //   色の欄の値は色名（小文字の英字で始まる英数字と - — パレットにあるかは描く側の canvas-render の colorHex が決め、無ければ既定の色）か
    //   #rrggbb。D4: アイコンからフレームを作る（iconToFrame）

    /** フレームの見た目の欄（updateItem・setFrameStyle が値を確かめて書く — color は ITEM_COMMON_KEYS にもある） */
    var FRAME_STYLE_KEYS = ['corner', 'color', 'stroke', 'fill', 'lineStyle', 'icon'];
    /** 欄が無いのと同じ値（書かない — 読んでも残さない） */
    var FRAME_STYLE_DEFAULTS = { corner: 'round', lineStyle: 'dashed' };
    /** この版が知っている角・線の種類（ほかの値は知らない値 — 残して既定で描く） */
    var FRAME_CORNERS = ['round', 'square'];
    var FRAME_LINE_STYLES = ['dashed', 'solid'];
    /** D4: アイコンから作るフレームの大きさ（world px — 左上はアイコンの箱の左上） */
    var FRAME_FROM_ICON_SIZE = { w: 400, h: 300 };

    /**
     * 色の欄の値（D1）: #rrggbb・色名（小文字の英字で始まる英数字と - の 32 文字まで）・allowNone なら 'none'（線なし / 透明 — stroke・fill だけ。
     * まとめての color には無い）。それ以外（無い・文字でない・知らない書き方）は undefined
     */
    function frameColorValue(v, allowNone) {
        if (typeof v !== 'string') { return undefined; }
        if (v === 'none') { return allowNone ? 'none' : undefined; }
        return /^#[0-9a-f]{6}$/i.test(v) || /^[a-z][a-z0-9-]{0,31}$/.test(v) ? v : undefined;
    }

    /** 角のアイコンの欄が知っている形か（D1: 空でない文字の src を持つオブジェクト — library・path・この版が知らない欄は問わない） */
    function isFrameIcon(v) { return isPlainObject(v) && typeof v.src === 'string' && v.src !== ''; }

    /** 角のアイコンの欄に書く値: src を先頭にした写し（library・path・この版が知らない欄も残す）。知らない形なら undefined */
    function frameIconFieldValue(v) {
        if (!isFrameIcon(v)) { return undefined; }
        var o = { src: v.src };
        Object.keys(v).forEach(function (k) { if (k !== 'src' && k !== '__proto__' && v[k] !== undefined) { o[k] = clone(v[k]); } });
        return o;
    }

    /**
     * フレームの描き方（D1 / D3 — 描画・書き出し・ミニマップ・浮くパネル・右クリックの印はこれで読む）: { corner: 'round' | 'square',
     * lineStyle: 'dashed' | 'solid', stroke・fill: 色の値 | 'none' | null（= 既定の色）, icon: { src, library, path } | null }。
     * stroke / fill は自分の欄が先、無い・知らない値なら color（知っている形のとき）、それも無ければ既定。フレームでなければ既定の形。
     * 色名の形でもこの版のパレットに無い名前（新しい版の色名 — 例 'brown'）は、描く側がその欄が無いのと同じに color の色へ戻す（パレットを
     * 知っているのは描く側 — canvas-render の frameColorHex。color もパレットに無ければ既定の色）
     */
    function frameStyle(it) {
        var st = { corner: 'round', lineStyle: 'dashed', stroke: null, fill: null, icon: null };
        if (!it || it.type !== 'frame') { return st; }
        if (it.corner === 'square') { st.corner = 'square'; }
        if (it.lineStyle === 'solid') { st.lineStyle = 'solid'; }
        var base = frameColorValue(it.color, false) || null;
        var s = frameColorValue(it.stroke, true), f = frameColorValue(it.fill, true);
        st.stroke = s !== undefined ? s : base;
        st.fill = f !== undefined ? f : base;
        if (isFrameIcon(it.icon)) {
            st.icon = { src: it.icon.src, library: typeof it.icon.library === 'string' ? it.icon.library : '', path: typeof it.icon.path === 'string' ? it.icon.path : '' };
        }
        return st;
    }

    /**
     * 欄 k（FRAME_STYLE_KEYS）の今の値 v がこの版の知っている形か（描いている値 — frameStyle が読む形）: 角・線の種類は FRAME_CORNERS /
     * FRAME_LINE_STYLES の値、角のアイコンは src を持つオブジェクト（isFrameIcon）、色は frameColorValue を通る値（stroke / fill は 'none' も）
     */
    function isKnownFrameValue(k, v) {
        if (k === 'corner') { return FRAME_CORNERS.indexOf(v) >= 0; }
        if (k === 'lineStyle') { return FRAME_LINE_STYLES.indexOf(v) >= 0; }
        if (k === 'icon') { return isFrameIcon(v); }
        return frameColorValue(v, k !== 'color') !== undefined;
    }

    /**
     * フレームの見た目の欄 k（FRAME_STYLE_KEYS）に v を書く（updateItem・setFrameStyle・createItem の中身）: null・undefined・''・既定と同じ値
     * （角丸・破線）は欄を消す、知っている値は書く、形の違う値（知らない角・線の種類、色の形でない値、まとめての 'none'、src の無いアイコン）は
     * 何もしない。消すのは今の値がこの版の知っている形のときだけ（isKnownFrameValue — 知らない値・形の違う値は新しい版の値かもしれず、この版は
     * 欄が無いのと同じに描いている。「アイコンを外す」「元に戻す」を描いていない値に黙って効かせない: D1・L-20261203-old-version-drops-unknown-kind
     * — 中の画像も「使っている」のまま: listUnknownSrcsLoose）。変えたら true
     */
    function applyFrameField(it, k, v) {
        var next;   // undefined = 欄を消す
        if (v === undefined || v === null || v === '') { next = undefined; }
        else if (k === 'corner' || k === 'lineStyle') {
            if ((k === 'corner' ? FRAME_CORNERS : FRAME_LINE_STYLES).indexOf(v) < 0) { return false; }
            next = v === FRAME_STYLE_DEFAULTS[k] ? undefined : v;
        } else if (k === 'icon') {
            next = frameIconFieldValue(v);
            if (next === undefined) { return false; }
        } else {
            next = frameColorValue(v, k !== 'color');
            if (next === undefined) { return false; }
        }
        if (next === undefined) {
            if (!hasOwn(it, k) || !isKnownFrameValue(k, it[k])) { return false; }
            delete it[k];
            return true;
        }
        if (JSON.stringify(it[k]) === JSON.stringify(next)) { return false; }
        it[k] = next;
        return true;
    }

    /**
     * フレームの見た目の欄を変える（D2 — 浮くパネル・右クリック。選んだフレームの全部に同じ値 — ids のうちフレームでないものは飛ばす。呼ぶ側の
     * 1 回の undo の中で）。patch: corner（'square' | 'round' | null）・lineStyle（'solid' | 'dashed' | null）・color（色 | null）・stroke / fill
     * （色 | 'none' | null）・icon（{ src, … } | null = アイコンを外す — 画像のファイルは消さない: D5）。null は欄を消す（= 元に戻す — 今の値が
     * この版の知っている形のときだけ。描いていない知らない値・形の違う値は残す: applyFrameField）。形の違う値は書かない。変えたフレームの数を
     * 返す。要る version まで上げる（itemVersion）
     */
    function setFrameStyle(canvas, ids, patch) {
        assertWritable(canvas);
        if (!patch || typeof patch !== 'object') { return 0; }
        var s = toSet(ids || []), n = 0;
        canvas.items.forEach(function (it) {
            if (!it || it.type !== 'frame' || !s[it.id]) { return; }
            var changed = false;
            FRAME_STYLE_KEYS.forEach(function (k) { if (hasOwn(patch, k) && applyFrameField(it, k, patch[k])) { changed = true; } });
            if (changed) { n++; raiseVersion(canvas, itemVersion(it)); }
        });
        return n;
    }

    /** 画像のファイル名（src の最後の段）から拡張子を除いた名前（D4 — 名前の無いアイコンから作るフレームの名前） */
    function iconFileStem(src) {
        var base = srcBaseName(src), dot = base.lastIndexOf('.');
        return dot > 0 ? base.slice(0, dot) : base;
    }

    /**
     * D4: アイコン（isIconImage）を直角・実線のフレームにする（大きなアイコンは残さず、角の小さなアイコンになる — 1 つのフレームの item）。
     * 同じ id・同じ layer に置き換え、そのレイヤーの並びの一番奥に置く（spec 20261212-1730-canvas-zorder-step-frame-fill D4 — 中身を囲む入れ物なので
     * 後ろ: placeAtBack。描くのは D5 の決まり — 同じレイヤーのフレームでない item の下、すっぽり含むフレームの上・一部だけ重なる大きいフレームの上:
     * paintOrderedItems。中の色は不透明（D1）でも中身・外のフレームの中の item を隠さず、外の色つきのフレームにも隠れない）。いくつかをまとめて
     * 変えるときは、手前のものから順に呼ぶと変えたフレームどうしの並びを保つ。付いていた線は id のままフレームに付く — もう片方の端・
     * その線に付いた線もそのまま。呼ぶ側の change が線に付いた端の位置を決め直す）。名前 = アイコンの名前（空なら画像のファイル名から拡張子を
     * 除いたもの — 元のアイコンのファイル（icon.path）の名前が先: images/ の写しの名前は重なると -1 などが付く。無ければ写しの src）、左上 =
     * アイコンの箱の左上、大きさ = FRAME_FROM_ICON_SIZE、角のアイコン = { src, library, path }（アイコンの src と icon の写し — 同じ写しの画像を
     * 指す。写し直さない）、色 = opts.color（画像のいちばん多い色 — webview が求める。色の形でなければ書かない = 既定の色）。アイコンの item の
     * この版が知らない欄（新しい版が足した欄 — 中に画像の src があるかもしれない）は捨てずにフレームへ写す（D2。画像・フレームの知っている欄と
     * 同じ名前のものは写さない — フレームの欄として読まれない）。作ったフレームを返す（アイコンでなければ何もしないで null）
     */
    function iconToFrame(canvas, id, opts) {
        assertWritable(canvas);
        var it = findItem(canvas, id);
        if (!isIconImage(it)) { return null; }
        var label = typeof it.label === 'string' ? it.label : '';
        var icon = { src: str(it.src) };
        if (isPlainObject(it.icon)) {
            Object.keys(it.icon).forEach(function (k) { if (k !== 'src' && k !== '__proto__' && it.icon[k] !== undefined) { icon[k] = clone(it.icon[k]); } });
        }
        var stem = isPlainObject(it.icon) && typeof it.icon.path === 'string' ? iconFileStem(it.icon.path) : '';
        var props = {
            id: it.id, x: it.x, y: it.y, w: FRAME_FROM_ICON_SIZE.w, h: FRAME_FROM_ICON_SIZE.h,
            text: /\S/.test(label) ? label : (stem || iconFileStem(it.src)), corner: 'square', lineStyle: 'solid', icon: icon
        };
        var color = frameColorValue(opts && opts.color, false);
        if (color) { props.color = color; }
        var fr = createItem('frame', props, canvas);
        copyExtraKeys(fr, it, KNOWN_ITEM_KEYS.image.concat(KNOWN_ITEM_KEYS.frame, ['layer']));
        if (it.layer !== undefined) { fr.layer = clone(it.layer); }
        canvas.items[canvas.items.indexOf(it)] = fr;
        placeAtBack(canvas, [fr.id]);   // spec 20261212-1730-canvas-zorder-step-frame-fill D4: そのレイヤーの一番奥（レイヤーはアイコンのまま）
        raiseVersion(canvas, itemVersion(fr));
        return fr;
    }

    // ── 作る ──

    /**
     * 空のキャンバス（D1）。version は BASE_VERSION（新しい種類・欄を使ったときに上がる — D2）。opts.attachment = md・ノードのために作る
     * （持ち物の印を付ける — spec 20261208-1235-canvas-as-attachment 2026-12-13 の改め）
     */
    function createCanvas(opts) {
        opts = opts || {};
        var c = {
            version: BASE_VERSION,
            id: opts.id ? String(opts.id) : randomId('cv'),
            title: str(opts.title),
            items: [],
            edges: []
        };
        if (opts.attachment) { c.attachment = true; }
        return c;
    }

    // ── 持ち物の印（spec 20261208-1235-canvas-as-attachment 2026-12-13 の改め — D1 案 B）──
    //   md・ノードが持つキャンバスは top-level の attachment: true。host はこの印のあるキャンバスをツリーへ自動で足さない（どこからも指されて
    //   いなくても — md のリンクを消した・ノードから外した・別の note へ移した元は印のまま Clean Unused Files の候補）。読むのは isAttachmentCanvas
    //   だけ（true だけが印 — ほかの値は知らない値として normalize が残し、印には数えない）。読み取り専用（この版より新しい version）の中身も
    //   読める（top-level の欄は同じ）。書くのは setAttachment / setAttachmentText だけ（host の持ち主が変わる操作 — エディタの編集では変えない）

    /** 持ち物の印があるか（canvas = parseCanvas の canvas — 読み取り専用の中身でもよい） */
    function isAttachmentCanvas(canvas) {
        return !!canvas && typeof canvas === 'object' && canvas.attachment === true;
    }

    /**
     * 持ち物の印を付ける（on）/ 外す（!on — 知らない値も消す: 持ち主が変わったので前の印は使えない）。変えたら true（mutator — 書けない
     * canvas は例外。version は変えない）
     */
    function setAttachment(canvas, on) {
        assertWritable(canvas);
        if (on) {
            if (canvas.attachment === true) { return false; }
            canvas.attachment = true;
            return true;
        }
        if (!hasOwn(canvas, 'attachment')) { return false; }
        delete canvas.attachment;
        return true;
    }

    /**
     * 中身の文字の持ち物の印を on / off にした文字（正典で読んで書く — host が disk のファイルに印を付ける・外す・保存の中身を disk の印に
     * 合わせるのに使う）。印がもうその形なら文字はそのまま（changed: false — 読み直して書かない）。opts = parseCanvas の既定値（id = ファイル名）。
     * 読めない（壊れた JSON・形の違う JSON）・読み取り専用（この版より新しい version）・空のファイル（isNew）は null（触らない — 呼ぶ側は
     * プロセスの中の印だけで覚える）
     * @returns {{ text: string, changed: boolean } | null}
     */
    function setAttachmentText(text, on, opts) {
        var p = parseCanvas(text, opts);
        if (!p.ok || p.readOnly || p.isNew || !p.canvas) { return null; }
        if (on ? p.canvas.attachment === true : !hasOwn(p.canvas, 'attachment')) { return { text: String(text), changed: false }; }
        setAttachment(p.canvas, !!on);
        return { text: serializeCanvas(p.canvas), changed: true };
    }

    /**
     * 2 つの中身の文字が持ち物の印のほかは同じか（印を外して比べる — setAttachmentText）。host が印だけを書いた・外した（ツリー ⇄ md・ノード —
     * この窓・ほかの窓・ほかのプロセス）変化を、開いているエディタの外の変更・古い編集に数えないために使う（Notes の NotesFileManager と VS Code 単体の
     * canvas のエディタ — 2026-12-13 レビュー）。読めない・この版より新しい version・空のファイルは false（今までどおり外の変更）
     */
    function sameExceptAttachment(a, b) {
        var ra = setAttachmentText(a, false), rb = setAttachmentText(b, false);
        return !!ra && !!rb && ra.text === rb.text;
    }

    /**
     * 保存する中身の文字 text（読んだ形 textCanvas）の持ち物の印を、ref（読んだ形 refCanvas — 今のファイル・文書の中身。空・無い = null）の印に合わせた
     * 文字（印は host の持ち主が変わる操作だけが書く — エディタの保存で消さない・戻さない）。ref に印（true）= 付ける / ref に欄が無い = 外す /
     * ref の欄がこの版の知らない値 = 触らない。もう同じなら text のまま（読み直して書かない）
     */
    function matchAttachmentText(text, textCanvas, refCanvas) {
        if (!refCanvas || !textCanvas) { return text; }
        var hasRef = hasOwn(refCanvas, 'attachment');
        if (hasRef && refCanvas.attachment !== true) { return text; }
        if (hasRef ? textCanvas.attachment === true : !hasOwn(textCanvas, 'attachment')) { return text; }
        var r = setAttachmentText(text, hasRef);
        return r ? r.text : text;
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
        } else if (props.color && (type !== 'frame' || typeof props.color === 'string')) {
            // フレームの文字でない color（新しい版の形かもしれない）は文字にしない — keepUnknownItemValues がそのまま残す
            // （spec 20261211-1911-canvas-frame-style-icon-frame D1）
            item.color = str(props.color);
        }
        if (type === 'frame') {
            // spec 20261211-1911-canvas-frame-style-icon-frame D1: 角・線の色・中の色・線の種類・角のアイコン（知っている値だけ — 既定と同じ値は
            // 書かない。読み・貼り付けの知らない値は keepUnknownItemValues が残す）
            ['corner', 'stroke', 'fill', 'lineStyle', 'icon'].forEach(function (k) { applyFrameField(item, k, props[k]); });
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
        setEndFields(e, 'from', from, props.fromAnchor, props.fromPoint, keepUnknown, props.fromOn);
        setEndFields(e, 'to', to, props.toAnchor, props.toPoint, keepUnknown, props.toOn);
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
        // spec 20261211-1925-canvas-line-bend-points D1: 曲がり点・手動（既定 — 空の点・自動 — は書かない。知らない値は読み・貼り付けだけ残す）
        var pts = bendPointsFieldValue(props.points, keepUnknown);
        if (pts !== undefined) { e.points = pts; }
        var man = manualFieldValue(props.manual, keepUnknown);
        if (man !== undefined) { e.manual = man; }
        return e;
    }

    /**
     * edge の which（'from' | 'to'）の端の欄: item の id があれば付く端（+ 付く位置。持ち主の item = その id — 貼った線は貼った item に
     * 書き直す。線に付く端の欄は書かない — item が先）、無ければ点の端（point の形が違えば欄を書かない）と、線に付く端の欄（on —
     * spec 20261211-1333-canvas-line-to-line D1: { edge, t }。点もいつも一緒に書く — 無ければ呼ぶ側が相手の線から求める）
     */
    function setEndFields(e, which, itemId, anchor, point, keepUnknown, on) {
        var id = endIdOf(itemId);
        if (id) {
            e[which] = id;
            var a = anchorFieldValue(anchor, keepUnknown, id);
            if (a !== undefined) { e[which + 'Anchor'] = a; }
            return;
        }
        var p = pointFieldValue(point);
        if (p) { e[which + 'Point'] = p; }
        var o = onFieldValue(on, keepUnknown);
        if (o !== undefined) { e[which + 'On'] = o; }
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
     *    label・icon（spec 20261207-1143-canvas-icon-libraries D2 — rc.9 は知らない欄として残し、画像としては見える）・フレームの corner・
     *    stroke・fill・lineStyle・icon（spec 20261211-1911-canvas-frame-style-icon-frame D1 — 同じ。フレームの color だけなら 1）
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
        // spec 20261211-1911-canvas-frame-style-icon-frame D1: フレームの角・線 / 中の色・線の種類・角のアイコン = 2（rc.9 は知らない欄として残す。
        // rc.8 までは知らない欄を捨てる）。color だけは 1 のまま（rc.8 も残す — 最初の版から item の color を読み書きする）
        if (it.type === 'frame' && (it.corner !== undefined || it.stroke !== undefined || it.fill !== undefined || it.lineStyle !== undefined || it.icon !== undefined)) { return 2; }
        return BASE_VERSION;
    }

    /** 線 1 本を書くのに要る version（requiredVersion の線の分） */
    function edgeVersion(e) {
        if (!e || typeof e !== 'object') { return BASE_VERSION; }
        // 線に付く端（spec 20261211-1333-canvas-line-to-line D1）はいつも点と一緒 — 点の端と同じ 3（点が欠けた中身でも 3）
        if (isPointEnd(e, 'from') || isPointEnd(e, 'to') || isOnEnd(e, 'from') || isOnEnd(e, 'to')) { return 3; }
        if (isUnknownValue(e.fromEnd, RC9_VALUES.end) || isUnknownValue(e.toEnd, RC9_VALUES.end) ||
            isUnknownValue(e.style, RC9_VALUES.style) || isUnknownValue(e.width, RC9_VALUES.width)) { return 3; }
        // 付く位置は version 3（rc.9 は知らない欄として残すが、rc.9 で向きを反対にすると付く位置が逆の item に付く —
        // 古い版では見るだけにする。ユーザーの方針「新しい機能を使ったキャンバスは古い版では見るだけ」2026-12-07）。
        // 2 の決まり（線の種類・太さ・route・layer）より先に見る（破線で付く位置の線も 3 — spec 20261207-1141-canvas-layers の実装で直した）
        if (anchorValue(e.fromAnchor) || anchorValue(e.toAnchor)) { return 3; }
        if (edgeStrokeValue('style', e.style) || edgeStrokeValue('width', e.width)) { return 2; }
        if (edgeRouteValue(e.route)) { return 2; }
        // spec 20261211-1925-canvas-line-bend-points D1: 曲がり点・手動（rc.9 は知らない欄として残し、自動の形で描く — route と同じ 2。rc.8 までは
        // 知らない欄を捨てるので 1 では書かない。古い版で向きを反対にした・線ごと動かした点は読むときに直す — pointsEnds）
        if (e.points !== undefined || e.manual !== undefined) { return 2; }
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
        // 持ち物の印（spec 20261208-1235-canvas-as-attachment 2026-12-13 の改め）: 知っている欄 — 読んだ値をそのまま残す（true でない値も消さない
        // — 新しい版の形かもしれない。印に数えるのは true だけ: isAttachmentCanvas）。エディタの保存・S3 の 3-way・名前の変更で消えない
        if (raw.attachment !== undefined) { c.attachment = clone(raw.attachment); }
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
        var rawOn = [];   // 線に付く端の欄を持つ線 { e, from, to }（読んだままの値 — 下の settleReadOnEnds が整える）
        var rawBends = [];   // 書いたときの端（pointsEnds）を持つ曲がり点の線 { e, saved }（spec 20261211-1925-canvas-line-bend-points — settleReadBends）
        (Array.isArray(raw.edges) ? raw.edges : []).forEach(function (r) {
            if (!r || typeof r !== 'object' || Array.isArray(r)) { return; }
            // 端: 指す item があれば付く端（知らない種類の item でもよい — D2）、無ければ点（spec 20261207-1140-canvas-lines D1）か線に付く端
            // （spec 20261211-1333-canvas-line-to-line D1 — 点が無ければ相手の線から求める: settleReadOnEnds）。
            // どれも無い端・同じ item を指す両端（自分へのループ）の線は捨てる（今までどおり）
            var from = endIdOf(r.from), to = endIdOf(r.to);
            if (!byId[from]) { from = ''; }
            if (!byId[to]) { to = ''; }
            if ((!from && !pointValue(r.fromPoint) && !onValue(r.fromOn)) || (!to && !pointValue(r.toPoint) && !onValue(r.toOn)) || (from && from === to)) { return; }
            // rc.9 で向きを反対にした線は付く位置が反対の端に残っている — 持ち主（anchor.item）の端へ戻す（D1 2026-12-07 追記）
            var sw = anchorsSwapped(r, from, to);
            var e = copyExtraKeys(buildEdge(from, to, {
                id: (r.id && !used[String(r.id)]) ? r.id : null, label: r.label, color: r.color, fromEnd: r.fromEnd, toEnd: r.toEnd,
                style: r.style, width: r.width, route: r.route,
                fromAnchor: sw ? r.toAnchor : r.fromAnchor, toAnchor: sw ? r.fromAnchor : r.toAnchor, fromPoint: r.fromPoint, toPoint: r.toPoint,
                fromOn: r.fromOn, toOn: r.toOn, points: r.points, manual: r.manual
            }, c, true), r, EDGE_KEYS);
            while (used[e.id]) { e.id = randomId('e'); }
            used[e.id] = true;
            c.edges.push(e);
            if (r.fromOn !== undefined || r.toOn !== undefined) { rawOn.push({ e: e, from: r.fromOn, to: r.toOn }); }
            if (r.pointsEnds !== undefined && e.points !== undefined) { rawBends.push({ e: e, saved: r.pointsEnds }); }
        });
        refitClampedLifelines(c, clamped);
        normalizeLayerRefs(c, layerNums);   // spec 20261207-1141-canvas-layers D1（item・線の layer の null・''・数の id）
        // spec 20261211-1333-canvas-line-to-line: 線に付く端は整えた後の形（生存線の端の付け直し・レイヤー）で決める
        // spec 20261211-1925-canvas-line-bend-points: 古い版で向きを反対にした・線ごと動かした線の曲がり点も直す（pointsEnds — 線ごとに、その線の端が
        // 決まった後。線に付く端があれば相手の線が先の順 — settleReadOnEnds の中で）
        if (rawOn.length) { settleReadOnEnds(c, rawOn, rawBends); }
        else if (rawBends.length) { settleReadBends(c, rawBends); }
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
        // spec 20261211-1911-canvas-frame-style-icon-frame D1: フレームの見た目の欄の知らない値・形（知らない角・線の種類・色の形でない値・src の
        // 無いアイコン・文字でない color — 新しい版の値かもしれない）も残す（描くときはその欄が無いのと同じ — frameStyle）。既定と同じ値（角丸・
        // 破線）と無い値（null・''）は残さない
        if (it && r && it.type === 'frame') {
            ['corner', 'stroke', 'fill', 'lineStyle', 'icon'].forEach(function (k) {
                var v = r[k];
                if (it[k] !== undefined || v === undefined || v === null || v === '' || v === FRAME_STYLE_DEFAULTS[k]) { return; }
                it[k] = clone(v);
            });
            if (r.color !== undefined && r.color !== null && typeof r.color !== 'string') { it.color = clone(r.color); }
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
            // spec 20261211-1911-canvas-frame-style-icon-frame D1: フレームの角・色（まとめて・線・中）・線の種類・角のアイコンは値を確かめて書く
            // （既定と同じ値・null は欄を消す。形の違う値は書かない — setFrameStyle と同じ applyFrameField）
            else if (it.type === 'frame' && FRAME_STYLE_KEYS.indexOf(k) >= 0) { applyFrameField(it, k, v); }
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
        // spec 20261211-1911-canvas-frame-style-icon-frame D1: フレームの見た目の欄を書いたフレームも（color だけなら 1 のまま）
        if (known && it.type === 'frame') { raiseVersion(canvas, itemVersion(it)); }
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
     * 点の端ができたら version 3（D8 と同じ）。消した edge の id を返す。
     * spec 20261211-1333-canvas-line-to-line D5: 消した線に付いていた線の端は、その場の点にする（線は残す — 消す前の位置）
     */
    function removeItems(canvas, ids, opts) {
        assertWritable(canvas);
        var s = toSet(ids), ks = toSet((opts && opts.keepEdgeIds) || []);
        var on = function (e, which) { var id = endIdOf(e[which]); return id !== '' && !!s[id]; };
        // 線に付いた端の消す前の位置（D5 — 消す線に付いていた端を点にする）
        var onPos = hasOnFields(canvas) ? onEndPositions(canvas) : null;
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
            var LR = lineResolver(canvas, { visibleOnly: true });
            toPoint.forEach(function (x) {
                // 残す非表示・ロックの線は画面に描く形（見えている線の束 — 非表示のレイヤーの線は束にしない形）、D8 の線は束にしない形
                var g = x.drawn && LR.edgeById[String(x.e.id)] === x.e ? LR.shape(x.e.id) : edgeShape(LR, x.e, 0);
                if (g) { x.point = x.which === 'from' ? { x: g.x1, y: g.y1 } : { x: g.x2, y: g.y2 }; return; }
                // 形の無い残す線（端の item の位置が数でない など）: 消す item の真ん中を点にする（求められなければ消す）
                var it = x.drawn ? LR.byId[endIdOf(x.e[x.which])] : null;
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
            delete x.e[x.which + 'On'];
            x.e[x.which + 'Point'] = { x: x.point.x, y: x.point.y };
            converted++;
        });
        // 消した item をまだ指している線（点にしなかった・できなかった端のある線）を消す
        var removedEdges = [], gone = Object.create(null);
        canvas.edges = canvas.edges.filter(function (e) {
            if (on(e, 'from') || on(e, 'to')) { removedEdges.push(e.id); gone[String(e.id)] = true; return false; }
            return true;
        });
        if (onPos && removedEdges.length) { detachEndsFrom(canvas, gone, onPos); }
        if (converted) { raiseVersion(canvas, 3); }
        return removedEdges;
    }

    /**
     * 重なり順の操作（最前面へ・1 つ前へ・1 つ後ろへ・最背面へ）が動かす item の id の集まり（toSet と同じ形）: ids のうちフレームでない item。
     * spec 20261212-1730-canvas-zorder-step-frame-fill 2026-12-13 の改め 2: フレームの上下はいつも自動（paintGroups — 入れ子は外が下・一部だけ
     * 重なるフレームは小さい方が上）で、重なり順の操作では動かさない。フレームとほかの item を一緒に選んでいれば、ほかの item だけが動く
     */
    function zOrderSet(canvas, ids) {
        var s = toSet(ids || []);
        ((canvas && canvas.items) || []).forEach(function (it) { if (it && it.type === 'frame' && s[it.id]) { delete s[it.id]; } });
        return s;
    }

    /** 集まり s の item を、それぞれのレイヤーの並びの一番手前（front）/ 奥へ寄せる（寄せたものの相対順は保つ — フレームも動かす） */
    function stackToEnd(canvas, s, front) {
        var keep = [], picked = [];
        canvas.items.forEach(function (it) { (s[it.id] ? picked : keep).push(it); });
        canvas.items = front ? keep.concat(picked) : picked.concat(keep);
    }

    /**
     * 最前面へ（選んだものの相対順は保つ）。重なり順はレイヤーの順が先なので、選んだものはそれぞれのレイヤーの中で一番手前になる
     * （spec 20261207-1141-canvas-layers D6 — items の並びの後ろへ寄せるだけ。書き出しでレイヤーの順に並べ直す）。フレームは動かさない（zOrderSet）
     */
    function bringToFront(canvas, ids) {
        assertWritable(canvas);
        stackToEnd(canvas, zOrderSet(canvas, ids), true);
    }

    /** 最背面へ（それぞれのレイヤーの中で一番奥 — bringToFront と同じ。フレームは動かさない） */
    function sendToBack(canvas, ids) {
        assertWritable(canvas);
        stackToEnd(canvas, zOrderSet(canvas, ids), false);
    }

    /**
     * 置いたもの（ids — フレームも）を、それぞれのレイヤーの並びの一番奥へ（置くときの並び: ツールバーで置くフレーム — round2 から・「フレームに
     * する」— spec 20261212-1730-canvas-zorder-step-frame-fill D4。中身を囲む入れ物なので後ろ — 並びを読む古い版でも中身の下に描かれる）。
     * 重なり順の操作の sendToBack はフレームを動かさない
     */
    function placeAtBack(canvas, ids) {
        assertWritable(canvas);
        stackToEnd(canvas, toSet(ids || []), false);
    }

    /**
     * 選んだ item（ids のうち在るもの）がもう一番手前に並んでいる = bringToFront しても何も変わらない（在るものが無いときも true）。
     * レイヤーごとに見る（D6: 選んだものの手前に、同じレイヤーの選んでいない item が無い）。フレームは数えない（bringToFront が動かさない）
     */
    function isFrontmost(canvas, ids) {
        return isPickedAtEnd(canvas, ids, true);
    }

    /** 選んだ item がもう一番奥に並んでいる = sendToBack しても何も変わらない（レイヤーごと・フレームは数えない — isFrontmost と同じ） */
    function isBackmost(canvas, ids) {
        return isPickedAtEnd(canvas, ids, false);
    }

    /** 各レイヤーの中で、選んだ item（フレームでないもの — zOrderSet）が手前（front）/ 奥の端にまとまっているか */
    function isPickedAtEnd(canvas, ids, front) {
        var s = zOrderSet(canvas, ids), items = (canvas && canvas.items) || [], info = layerInfo(canvas);
        var unpicked = Object.create(null);
        for (var n = 0; n < items.length; n++) {
            var it = items[front ? items.length - 1 - n : n];
            if (!it) { continue; }
            var li = layerIndexOf(info, it);
            if (s[it.id]) { if (unpicked[li]) { return false; } } else { unpicked[li] = true; }
        }
        return true;
    }

    // ── 描く重なり（spec 20261212-1730-canvas-zorder-step-frame-fill D5 — 2026-12-12 レビュー・2026-12-13 の改め 2）──
    //   重なりはレイヤーの順が先（spec 20261207-1141-canvas-layers D6）。同じレイヤーの中では、フレームをいつもフレームでない item の下に描く（フレームは
    //   中身を囲む入れ物 — 中の色は不透明（D1）なので、上に描くと中身・ほかの item を隠す）。フレームどうしの上下はいつも自動（2026-12-13 の改め 2 —
    //   フレームには重なり順の操作が無い）: 面積の大きい方が下 — すっぽり含む外のフレームはいつも内より大きいので入れ子は外が下、入れ子でなく一部だけ
    //   重なるフレームは小さい方が上、同じ面積なら items の並び（frameSlotsInPaintOrder）。フレームでない item どうしは items の並び。描くときだけの
    //   決まりで、中身（items の並び）は書き換えない（今までの canvas — フレームを並びの奥へ置いた・中身より手前に並んだ — も、そのまま中身が見える。
    //   古い版・S3 の 3-way は今までどおり並びを読む）。重なり順の操作（最前面へ・1 つ前へ…）はフレームを動かさず（zOrderSet）、同じレイヤーの
    //   フレームでない item どうし（paintGroups のフレームでない組）の中で見た目が変わるものだけを数える。画面の z-index・ミニマップ・選んだ所の画像・
    //   md の中のキャンバスの絵・当たり判定は paintOrderedItems の順

    /**
     * 同じレイヤーのフレームの canvas.items の中の位置 slots（並びの順）を、描く重なりの順（奥から手前）に並べた新しい配列（2026-12-13 の改め 2）:
     * 箱の面積（幅 × 高さ — 負は 0）の大きい方が奥。すっぽり含む外のフレームは内より面積が大きい（同じ箱どうしは入れ子でない — 同じ面積）ので
     * 入れ子は外が奥、入れ子でなく一部だけ重なるフレームは小さい方が手前、同じ面積なら並びの順。幅か高さが 0 の箱（読み取り専用の中身だけ — 書ける
     * 中身は MIN_SIZE より小さくならない）は面積がどれも 0 なので、幅 + 高さの大きい方を奥にする（すっぽり含む外の方がいつも大きい — 入れ子は外が奥の
     * まま）。並べ替えはフレームの数 n の n log n（前の入れ子の深さは n の 2 乗）
     */
    function frameSlotsInPaintOrder(items, slots) {
        var keys = slots.map(function (k) {
            var w = Math.max(0, num(items[k].w, 0)), h = Math.max(0, num(items[k].h, 0));
            return { k: k, area: w * h, span: w * h > 0 ? 0 : w + h };
        });
        keys.sort(function (a, b) { return (b.area - a.area) || (b.span - a.span) || (a.k - b.k); });
        return keys.map(function (x) { return x.k; });
    }

    /**
     * 描く重なりの組（D5 — 奥から手前の順）: [{ layer: レイヤーの位置, frame: フレームの組か, slots: 組の item の canvas.items の中の位置 }]。
     * レイヤーごとに、フレームの組（slots は描く重なりの順 — frameSlotsInPaintOrder）→ フレームでない item の組（slots は並びの順）。null の item は
     * 入れない。canvas は変えない（読み取り専用の中身でも投げない）
     */
    function paintGroups(canvas) {
        var items = (canvas && canvas.items) || [], info = layerInfo(canvas), byLayer = [], groups = [];
        for (var i = 0; i < items.length; i++) {
            if (!items[i]) { continue; }
            var li = layerIndexOf(info, items[i]);
            (byLayer[li] || (byLayer[li] = [])).push(i);
        }
        byLayer.forEach(function (slots, li) {
            var frames = slots.filter(function (k) { return items[k].type === 'frame'; });
            if (frames.length) { groups.push({ layer: li, frame: true, slots: frameSlotsInPaintOrder(items, frames) }); }
            var rest = slots.filter(function (k) { return items[k].type !== 'frame'; });
            if (rest.length) { groups.push({ layer: li, frame: false, slots: rest }); }
        });
        return groups;
    }

    /**
     * items を描く重なりの順（奥から手前 — D5: レイヤーの順 → フレーム（面積の大きい方から・同じ面積は並び — frameSlotsInPaintOrder）→ フレームで
     * ない item（並び））に並べた新しい配列（null の item は入れない）。画面の z-index・ミニマップ・選んだ所の画像・キャンバスの止まった絵・当たり判定は
     * この順
     */
    function paintOrderedItems(canvas) {
        var items = (canvas && canvas.items) || [], out = [];
        paintGroups(canvas).forEach(function (g) { g.slots.forEach(function (k) { out.push(items[k]); }); });
        return out;
    }

    /**
     * 最前面へ（front）/ 最背面へで見た目が変わるか（D5 — ツールバー・浮くパネル・右クリック・キーの押せる / 押せない）: 選んだフレームでない item
     * （zOrderSet）のどれかの手前（奥）に、同じレイヤーの選んでいないフレームでない item がある。フレーム（上下はいつも自動 — 動かさない）・ほかの
     * レイヤーの item とは並びを変えても上下が変わらないので数えない（並べ方は bringToFront / sendToBack — isFrontmost / isBackmost は並びの判定）
     */
    function canStackToEnd(canvas, ids, front) {
        var s = zOrderSet(canvas, ids), items = (canvas && canvas.items) || [];
        return paintGroups(canvas).some(function (g) {
            if (g.frame) { return false; }
            var other = false;
            for (var n = 0; n < g.slots.length; n++) {
                var it = items[g.slots[front ? g.slots.length - 1 - n : n]];
                if (s[it.id]) { if (other) { return true; } } else { other = true; }
            }
            return false;
        });
    }

    /** 最前面へで見た目が変わるか（D5 — canStackToEnd） */
    function canBringToFront(canvas, ids) { return canStackToEnd(canvas, ids, true); }

    /** 最背面へで見た目が変わるか（D5 — canStackToEnd） */
    function canSendToBack(canvas, ids) { return canStackToEnd(canvas, ids, false); }

    // ── 1 つ前へ / 1 つ後ろへ（spec 20261212-1730-canvas-zorder-step-frame-fill D3）──
    //   描く重なりの組（D5 — paintGroups）のうち、同じレイヤーのフレームでない item どうしの組の中だけで並べ替える（ほかの item は並びの位置も
    //   そのまま — 組の item の位置（slots）の中で入れ替える）。フレームは動かさず、越えるものにも数えない（2026-12-13 の改め 2 — フレームの上下は
    //   いつも自動・いつもフレームでない item の下: zOrderSet）。選んだ item はそれぞれ、自分と重なっている（stackBox — 箱の外に描くアイコンの名前も）
    //   選んでいない item のうち、すぐ前（後ろ）のもの 1 つを越える。重なっていない item は越えても見た目が変わらないので数えない。選んだものどうしの
    //   並びは保つ: 奥の選んだ item が越えて手前の選んだ item を追い越すときは、手前のものも一緒にその先へ押していく（2026-12-12 レビュー: それぞれが
    //   1 つ越える — 前は最初に見つかった越えるものより奥の選んだ item だけが動いた）。越えるもののある選んだ item が 1 つも無ければ何もしない（並びも
    //   変えない — webview の change は undo を積まない）

    /** アイコンの名前の字の大きさ（canvas.css の .canvas-icon-label — 12px） */
    var ICON_LABEL_PX = 12;

    /** 全角の字か（漢字・かな・ハングル・全角の記号 — 字の大きさと同じ幅） */
    function isWideChar(c) {
        return (c >= 0x1100 && c <= 0x115f) || (c >= 0x2e80 && c <= 0xa4cf) || (c >= 0xac00 && c <= 0xd7a3) || (c >= 0xf900 && c <= 0xfaff) ||
            (c >= 0xfe30 && c <= 0xfe4f) || (c >= 0xff00 && c <= 0xff60) || (c >= 0xffe0 && c <= 0xffe6);
    }

    /**
     * 1 行の字の幅の見積もり（world px — 字の大きさ px。全角の字・surrogate の対（絵文字など）は px、ほかは px × 0.55 — 画面で測った幅の少し上）。
     * 重なりの箱（stackBox）だけに使う（描くのは CSS — 字の形で少しずれる）
     */
    function approxLineWidth(line, px) {
        var w = 0;
        for (var i = 0; i < line.length; i++) {
            var c = line.charCodeAt(i);
            if (c >= 0xd800 && c <= 0xdbff) { i++; w += px; continue; }
            w += isWideChar(c) ? px : px * 0.55;
        }
        return w;
    }

    /**
     * 重なりを見る箱（world { x1, y1, x2, y2 }）: item の箱と、箱の外に描くアイコンの名前（2026-12-12 レビュー — 名前だけが重なる item も上下が
     * 見える）。アイコンの名前は箱の下の帯（iconLabelBand の高さ・真ん中寄せ・折り返さない — 幅はいちばん長い行の字の見積もり）。フレーム（名前は
     * 箱の上の 1 行）はここに来ない — 1 つ前へ / 1 つ後ろへで動かさず越えない（2026-12-13 の改め 2）
     */
    function stackBox(it) {
        var x = num(it.x, 0), y = num(it.y, 0), w = Math.max(0, num(it.w, 0)), h = Math.max(0, num(it.h, 0));
        var b = { x1: x, y1: y, x2: x + w, y2: y + h };
        var band = iconLabelBand(it);
        if (band) {
            var lw = 0;
            it.label.split('\n').slice(0, ICON_LABEL_MAX_LINES).forEach(function (ln) { lw = Math.max(lw, approxLineWidth(ln, ICON_LABEL_PX)); });
            b.x1 = Math.min(b.x1, x + w / 2 - lw / 2);
            b.x2 = Math.max(b.x2, x + w / 2 + lw / 2);
            b.y2 = y + h + band;
        }
        return b;
    }

    /** 2 つの箱が重なるか（辺が触れているだけは重ならない — 越えても見た目が変わらない） */
    function stackOverlap(a, b) { return a.x1 < b.x2 && b.x1 < a.x2 && a.y1 < b.y2 && b.y1 < a.y2; }

    /** 重なりを引く升の大きさ（world px）と、升に入れない大きな箱の升の数（それより多く掛かる箱は升の外の一覧 — いつも比べる） */
    var STACK_CELL = 512;
    var STACK_CELL_MAX = 64;

    /** 箱 b の掛かる升の範囲 { x1, y1, x2, y2 }（升の番号） */
    function stackCells(b) {
        return { x1: Math.floor(b.x1 / STACK_CELL), y1: Math.floor(b.y1 / STACK_CELL), x2: Math.floor(b.x2 / STACK_CELL), y2: Math.floor(b.y2 / STACK_CELL) };
    }

    /**
     * 重なりを引く道具（多くの item を選んだときに 1 つずつ全部と比べない — 2000 個でも選ぶたびに判定する）: boxes のうち use(q) の箱を升に入れ、
     * 返す関数 (b, p) は、b と重なる箱のうち位置が p より後ろでいちばん前のものの位置（無ければ -1）
     */
    function stackFinder(boxes, use) {
        var cells = Object.create(null), big = [], all = [];
        for (var q = 0; q < boxes.length; q++) {
            if (!use(q)) { continue; }
            all.push(q);
            var c = stackCells(boxes[q]);
            if ((c.x2 - c.x1 + 1) * (c.y2 - c.y1 + 1) > STACK_CELL_MAX) { big.push(q); continue; }
            for (var cx = c.x1; cx <= c.x2; cx++) {
                for (var cy = c.y1; cy <= c.y2; cy++) { (cells[cx + ',' + cy] || (cells[cx + ',' + cy] = [])).push(q); }
            }
        }
        return function (b, p) {
            var best = -1;
            var check = function (q) { if (q > p && (best < 0 || q < best) && stackOverlap(b, boxes[q])) { best = q; } };
            var c = stackCells(b);
            if ((c.x2 - c.x1 + 1) * (c.y2 - c.y1 + 1) > STACK_CELL_MAX) { all.forEach(check); return best; }
            big.forEach(check);
            for (var cx = c.x1; cx <= c.x2; cx++) {
                for (var cy = c.y1; cy <= c.y2; cy++) { var list = cells[cx + ',' + cy]; if (list) { list.forEach(check); } }
            }
            return best;
        };
    }

    /**
     * 1 つの組の並び seq（奥から手前 — 1 つ後ろへは手前から奥へ並べて渡す）で、選んだ item（s）を 1 つ前へ動かした新しい並び（変わらなければ
     * null）。選んだ item はそれぞれ、自分より手前の、自分と重なる選んでいない item のうちいちばん近いもののすぐ手前へ。選んだものどうしの並びは
     * 保つ（手前の選んだ item は、奥の選んだ item の行き先より奥には残らない — 一緒に押していく）。選んでいない item どうしの並びもそのまま
     */
    function stepSeq(seq, s) {
        var n = seq.length, boxes = seq.map(stackBox), key = [], moved = false, floor = -Infinity;
        var next = stackFinder(boxes, function (q) { return !s[seq[q].id]; });
        for (var p = 0; p < n; p++) {
            if (!s[seq[p].id]) { key.push(p); continue; }
            var t = next(boxes[p], p), dest = p;
            if (t >= 0) { dest = t + 0.5; moved = true; }
            dest = Math.max(dest, floor);
            key.push(dest);
            floor = dest;
        }
        if (!moved) { return null; }
        var order = seq.map(function (it, k) { return k; });
        order.sort(function (a, b) { return key[a] - key[b] || a - b; });
        return order.map(function (k) { return seq[k]; });
    }

    /**
     * 1 つ前へ（dir 1）/ 1 つ後ろへ（dir -1）の並べ替え: 変わる組ごとの { slots: 組の item の canvas.items の中の位置, next: その位置に入れる item の
     * 並び }（変わる組が無ければ空 — 何も変わらない）。フレームの組は見ない（選んだフレームは動かさない — zOrderSet）。canvas は変えない（読み取り
     * 専用の中身でも投げない）
     */
    function stepPlan(canvas, ids, dir) {
        var s = zOrderSet(canvas, ids), items = (canvas && canvas.items) || [], plan = [];
        paintGroups(canvas).forEach(function (g) {
            if (g.frame || !g.slots.some(function (k) { return s[items[k].id]; })) { return; }
            var seq = g.slots.map(function (k) { return items[k]; });
            if (dir < 0) { seq.reverse(); }
            var next = stepSeq(seq, s);
            if (!next) { return; }
            if (dir < 0) { next.reverse(); }
            plan.push({ slots: g.slots, next: next });
        });
        return plan;
    }

    /** stepPlan のとおりに並べ替える（組の item の位置の中で入れ替える — ほかの item の並びの位置は変えない）。変えたら true */
    function stepItems(canvas, ids, dir) {
        assertWritable(canvas);
        var plan = stepPlan(canvas, ids, dir);
        if (!plan.length) { return false; }
        var out = canvas.items.slice();
        plan.forEach(function (p) { p.slots.forEach(function (k, n) { out[k] = p.next[n]; }); });
        canvas.items = out;
        return true;
    }

    /**
     * 1 つ前へ（D3）: 選んだ item（フレームは動かさない — 2026-12-13 の改め 2）がそれぞれ、同じレイヤーのフレームでない item のうち重なっているすぐ前の
     * ものを 1 つ越える。変えたら true（越えるものが無ければ何もしない）
     */
    function bringForward(canvas, ids) { return stepItems(canvas, ids, 1); }

    /** 1 つ後ろへ（D3）: 選んだ item（フレームは動かさない）がそれぞれ、同じレイヤーのフレームでない item のうち重なっているすぐ後ろのものを 1 つ越える。変えたら true */
    function sendBackward(canvas, ids) { return stepItems(canvas, ids, -1); }

    /** 1 つ前へで何かが動くか（越えるものがあるか — ツールバー・浮くパネル・右クリックの押せる / 押せない） */
    function canBringForward(canvas, ids) { return stepPlan(canvas, ids, 1).length > 0; }

    /** 1 つ後ろへで何かが動くか */
    function canSendBackward(canvas, ids) { return stepPlan(canvas, ids, -1).length > 0; }

    // ── edge の操作 ──

    /**
     * edge を足す。from / to = 付ける item の id（null・'' = 点の端 — props.fromPoint / toPoint。spec 20261207-1140-canvas-lines D1）。
     * 線に付く端（spec 20261211-1333-canvas-line-to-line D1）は from / to を null にして props.fromOn / toOn（{ edge, t }）— 点は相手の線から
     * 求めて書く。付ける item・相手の線が無い・点の端に点が無い・両端が同じ item（自分へのループ）なら null。要る version まで上げる
     * （既定でない線の種類・太さ・付く位置・route = 2、点の端・線に付く端 = 3 — requiredVersion）
     */
    function addEdge(canvas, from, to, props) {
        return insertEdge(canvas, from, to, props, false);
    }

    /**
     * addEdge の中身。keepUnknown = 知らない値も残す（貼り付け — D1。線に付く端の相手の線はまだ無くてもよい — 貼り付けが後で付け直す:
     * pasteFragment。そのときは点で描く）
     */
    function insertEdge(canvas, from, to, props, keepUnknown) {
        assertWritable(canvas);
        props = props || {};
        var f = endIdOf(from), t = endIdOf(to);
        if ((f && !findItem(canvas, f)) || (t && !findItem(canvas, t))) { return null; }
        var fOn = !f && onValue(props.fromOn), tOn = !t && onValue(props.toOn);
        if (!keepUnknown && ((fOn && !findEdge(canvas, fOn.edge)) || (tOn && !findEdge(canvas, tOn.edge)))) { return null; }
        if ((!f && !pointValue(props.fromPoint) && !fOn) || (!t && !pointValue(props.toPoint) && !tOn) || (f && f === t)) { return null; }
        var e = buildEdge(f, t, props, canvas, keepUnknown);
        if (findEdge(canvas, e.id) || findItem(canvas, e.id)) { e.id = uniqueId(canvas, 'e'); }
        canvas.edges.push(e);
        if ((fOn || tOn) && !keepUnknown) {
            // 線に付いた端の点は相手の線から（求められなければ足さない）。貼り付けは貼り終えてから（settlePastedOnEnds — 相手の線を後で貼るかもしれない）
            var R = lineResolver(canvas, { visibleOnly: true });
            var ok = ['from', 'to'].every(function (w) {
                if (!isOnEnd(e, w)) { return true; }
                var tg = R.target(e, w), at = tg ? R.pointOn(tg, onValue(e[w + 'On']).t) : null;
                if (at) { writeEndPoint(e, w, at.x, at.y); }
                return !!at;
            });
            if (!ok) { canvas.edges.pop(); return null; }
        }
        raiseVersion(canvas, edgeVersion(e));
        return e;
    }

    /**
     * 線の端を付け替える（spec 20261207-1140-canvas-lines D5: くっつけ直し・引きはがし）。which = 'from' | 'to'。
     * end = { item: id, anchor? }（その item に付ける — anchor は箱の中の割合。無い・中心なら中心）/ { on: { edge, t, end? } }（その線の形の上の
     * 割合 t の所に付ける — spec 20261211-1333-canvas-line-to-line D1 / D2。点は相手の線から求めて一緒に書く。end: true = 相手の線の端に付けた
     * 端 — t がちょうど 0 / 1 のときだけ書く: spec 20261211-1925-canvas-line-bend-points D6）/ { point: { x, y } }（その場の点）。
     * 付ける item が無い・もう片方の端と同じ item（自分へのループは作らない — 呼ぶ側は点にする）・相手の線が無い・自分・輪になる（相手の線が
     * この線に — 間を挟んでも — 付いている）・相手の線の形が無い・点の形が違うなら何も変えずに null。
     * 変えた edge を返す。要る version まで上げる（点・線に付く端 = 3・付く位置 = 2）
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
            delete e[which + 'On'];
            var a = anchorFieldValue(end.anchor, false, itemId);
            if (a !== undefined) { e[which + 'Anchor'] = a; } else { delete e[which + 'Anchor']; }
        } else if (end.on !== undefined && end.on !== null) {
            var o = onValue(end.on), tg = o ? findEdge(canvas, o.edge) : null;
            if (!tg || tg === e || o.edge === String(e.id) || lineDependents(canvas, e.id)[o.edge]) { return null; }
            // 相手の線の形はこの線によらない（輪にならない）— 変える前に求める
            var at = lineResolver(canvas, { visibleOnly: true }).pointOn(tg, o.t);
            if (!at) { return null; }
            delete e[which];
            delete e[which + 'Anchor'];
            e[which + 'On'] = { edge: o.edge, t: roundT(o.t) };
            if (o.end) { e[which + 'On'].end = true; }   // spec 20261211-1925-canvas-line-bend-points D6（相手の線の端に付けた）
            writeEndPoint(e, which, at.x, at.y);
        } else {
            var p = pointValue(end.point);
            if (!p) { return null; }
            delete e[which];
            delete e[which + 'Anchor'];
            delete e[which + 'On'];
            e[which + 'Point'] = { x: p.x, y: p.y };
        }
        raiseVersion(canvas, edgeVersion(e));
        return e;
    }

    /**
     * 線の点の端を dx, dy だけ動かす（spec 20261207-1140-canvas-lines: 線ごと動かす・矢印キー。付いている端は item に付いたまま）。動かした端の数を返す。
     * base（{ 線の id: { from?: { x, y }, to?: { x, y } } } — 動かし始めたときの点）を渡すと、その点から dx, dy の所に置く（ドラッグの間に何度
     * 置き直しても、足した端数が積もらない — spec 20261208-1204-canvas-shift-straighten: Shift で吸い付けた端数のある分だけ動かす）。base に
     * 無い端は今の点から動かす。
     * spec 20261211-1333-canvas-line-to-line D4: 線に付いている端は動かさない（相手の線に沿って滑らせるのは settleLineEnds の slide — 呼ぶ側が
     * 同じ操作の中で呼ぶ）。相手の線が無い・輪のつながり（点として描いていた端）は点として動かし、つながりの欄を消す（D5 — 動かしたら書き直す）
     */
    function moveEdges(canvas, ids, dx, dy, base) {
        assertWritable(canvas);
        var s = toSet(ids), n = 0, R = null;
        dx = num(dx, 0); dy = num(dy, 0);
        canvas.edges.forEach(function (e) {
            if (!s[e.id]) { return; }
            var b = base && hasOwn(base, e.id) ? base[e.id] : null;
            ['from', 'to'].forEach(function (w) {
                if (!isPointEnd(e, w)) { return; }
                if (isOnEnd(e, w)) {
                    if (!R) { R = lineResolver(canvas); }
                    if (R.target(e, w)) { return; }
                    delete e[w + 'On'];
                }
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
     * edge の向きを反対にする（from と to を入れ替える。付く位置・点の端・線に付く端も端と一緒に入れ替える。fromEnd / toEnd は「始点の側・
     * 終点の側」のまま — 終点だけ矢じりの A→B は B→A になり、矢じりが A の側へ移る）。入れ替えた数を返す。
     * spec 20261211-1333-canvas-line-to-line: 反対にした線に付いていた線の端は、反対にした線の上の同じ所のまま（割合は始点から測るので
     * 決め直す — 反対にする前の位置にいちばん近い所）
     */
    function reverseEdges(canvas, ids) {
        assertWritable(canvas);
        var s = toSet(ids), n = 0;
        var pos = hasOnFields(canvas) ? onEndPositions(canvas) : null;
        canvas.edges.forEach(function (e) {
            if (!s[e.id]) { return; }
            swapFields(e, 'from', 'to');
            swapFields(e, 'fromAnchor', 'toAnchor');
            swapFields(e, 'fromPoint', 'toPoint');
            swapFields(e, 'fromOn', 'toOn');
            // spec 20261211-1925-canvas-line-bend-points: 曲がり点は始点の側からの並び — 反対にする（形は同じ）
            if (Array.isArray(e.points)) { e.points = e.points.slice().reverse(); }
            n++;
        });
        if (pos && n) {
            var R = lineResolver(canvas, { visibleOnly: true });
            settleInOrder(R, function (e, w, tg, o) {
                if (!s[tg.id]) { return undefined; }
                // 反対にした線の端は入れ替わっている — 反対にする前のその端の位置
                var was = s[e.id] ? (w === 'from' ? 'to' : 'from') : w, p = pos[String(e.id)] ? pos[String(e.id)][was] : null;
                var g = R.shape(tg.id);
                return p && g ? tableNearest(shapeTable(g), p.x, p.y).t : 1 - o.t;
            });
            refreshLinePoints(canvas, R);
        }
        return n;
    }

    /** o の欄 a と b を入れ替える（無い欄は無いまま入れ替える） */
    function swapFields(o, a, b) {
        var va = o[a], vb = o[b];
        if (vb === undefined) { delete o[a]; } else { o[a] = vb; }
        if (va === undefined) { delete o[b]; } else { o[b] = va; }
    }

    /**
     * 線を消す。spec 20261211-1333-canvas-line-to-line D5: 消す線に付いていた線の端は、その場の点にする（線は残す — item を消したときの
     * 片方だけ付いていた線と同じ。消す前の位置）
     */
    function removeEdges(canvas, ids) {
        assertWritable(canvas);
        var s = toSet(ids);
        var pos = hasOnFields(canvas) ? onEndPositions(canvas) : null, gone = Object.create(null);
        canvas.edges = canvas.edges.filter(function (e) {
            if (!s[e.id]) { return true; }
            gone[String(e.id)] = true;
            return false;
        });
        if (pos) { detachEndsFrom(canvas, gone, pos); }
    }

    // ── コピー・貼り付け ──

    /**
     * 選んだ item と、両端がその中にある edge を取り出す（深いコピー）。edgeIds（選んだ線 — spec 20261207-1140-canvas-lines）も入れる:
     * その線の端のうち、取り出さない item に付いていた端は、その場の点（今の線の端 — 画面に描く形: edgeGeometries の visibleOnly。
     * 非表示のレイヤーの線は束に数えない — spec 20261207-1141-canvas-layers。描かない線は束にしない形）にする。
     * spec 20261211-1333-canvas-line-to-line D5: 線に付いた端は、相手の線も取り出すならつながりのまま（貼るときに新しい id に付け替える —
     * 鎖も）、取り出さないならその場の点（今の位置）にする
     */
    function extractFragment(canvas, ids, edgeIds) {
        var s = toSet(ids), es = toSet(edgeIds || []);
        var items = canvas.items.filter(function (it) { return s[it.id]; }).map(clone);
        var inSet = function (e, which) { var id = endIdOf(e[which]); return id !== '' && !!s[id]; };
        var LR = null;
        // 画面に描く形（見えている線の束 — edgeGeometries の visibleOnly と同じ。非表示のレイヤーの線は束にしない形）を 1 つの道具で
        var prep = function () { if (!LR) { LR = lineResolver(canvas, { visibleOnly: true }); } return LR; };
        var picked = canvas.edges.filter(function (e) { return (inSet(e, 'from') && inSet(e, 'to')) || !!es[e.id]; });
        var inFrag = Object.create(null);
        picked.forEach(function (e) { inFrag[String(e.id)] = true; });
        var edges = picked.map(function (e) {
            var c = clone(e);
            ['from', 'to'].forEach(function (w) {
                if (endIdOf(e[w]) === '') {
                    var o = onValue(e[w + 'On']);
                    if (!o) { return; }
                    var tg = prep().target(e, w), at = tg ? LR.pointOn(tg, o.t) : null;
                    if (at) { writeEndPoint(c, w, at.x, at.y); }   // 今の位置（つながりのままでも — 相手の線を貼らなかったときの点）
                    if (!inFrag[o.edge] && pointValue(c[w + 'Point'])) { delete c[w + 'On']; }
                    return;
                }
                if (inSet(e, w)) { return; }
                var g = prep().edgeById[String(e.id)] === e ? LR.shape(e.id) : edgeShape(LR, e, 0);
                if (!g) { return; }
                delete c[w];
                delete c[w + 'Anchor'];
                c[w + 'Point'] = w === 'from' ? { x: g.x1, y: g.y1 } : { x: g.x2, y: g.y2 };
            });
            // spec 20261211-1925-canvas-line-bend-points D4: 曲がり点の線には写したときの両端（pointsEnds — 端を点に直した後の端。書き出しと同じ形）も
            // 入れる（中のクリップボードの断片を古い版が貼ってこの版で開いた・古い版で動かしてから写した断片をこの版で貼ったときに、点を直す — pasteFragment
            // と読むとき。2026-12-11 レビュー）
            if (Array.isArray(c.points) && c.points.length && bendPointsValue(c.points)) {
                var pe = bendEndsField(prep(), c);
                if (pe) { c.pointsEnds = pe; }
            }
            return c;
        });
        return { items: items, edges: edges };
    }

    /**
     * fragment を dx, dy ずらして貼る（id は振り直し、edge の from / to も付け替える。点の端も dx, dy ずらす — spec 20261207-1140-canvas-lines）。
     * 付いていた item が fragment に無い端は、点があれば点に、無ければその線を貼らない。
     * この版が知らない種類の item・知らない欄・知っている欄の知らない値もそのまま貼る（D2 / D1）。貼った item の id を返す。
     * out を渡すと out.edges に貼った線の id を入れる。
     * spec 20261211-1333-canvas-line-to-line D5: 線に付いた端は、相手の線も貼るならそれに付け替え（新しい id — 鎖も。並びの後ろの線でも）、
     * 貼らないならずらした点にする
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
        // 線の id も先に振り直す（線に付く端の相手の線が並びの後ろにあっても付け替えられる — spec 20261211-1333-canvas-line-to-line D5）
        var frEdges = (fragment && Array.isArray(fragment.edges)) ? fragment.edges : [];
        var edgeMap = Object.create(null), pastedOn = [];
        // spec 20261211-1925-canvas-line-bend-points D4: 断片の曲がり点の線の写したときの両端（pointsEnds）で、古い版が写す前に反対にした・動かした
        // 線の点を直してから（読むときと同じ — bendPointsForEnds。断片の中の item・線で端を求める）、貼り付けのずらし分だけ動かす
        var FR = null;
        var fragmentPoints = function (r) {
            if (r.pointsEnds === undefined || !Array.isArray(r.points) || !r.points.length) { return r.points; }
            if (!FR) { FR = lineResolver({ items: (fragment && Array.isArray(fragment.items)) ? fragment.items : [], edges: frEdges }, null); }
            return bendPointsForEnds(FR, r, r.pointsEnds) || r.points;
        };
        frEdges.forEach(function (r) {
            if (r && typeof r === 'object' && r.id !== undefined && r.id !== null && !edgeMap[String(r.id)]) { edgeMap[String(r.id)] = freshId('e'); }
        });
        frEdges.forEach(function (r) {
            if (!r || typeof r !== 'object') { return; }
            var f = pastedEnd(r, 'from'), t = pastedEnd(r, 'to');
            if (!f || !t) { return; }
            // rc.9 で向きを反対にした線の写し（rc.9 の clipboard）も付く位置を持ち主の端へ戻す（normalizeCanvas と同じ — D1 2026-12-07 追記）
            var sw = anchorsSwapped(r, endIdOf(r.from), endIdOf(r.to));
            var rid = r.id !== undefined && r.id !== null ? edgeMap[String(r.id)] : null;
            var e = insertEdge(canvas, f.id, t.id, {
                id: rid || freshId('e'),   // 振り直した id は使用中の id の表に入れてある（重ならない）
                label: r.label, color: r.color, fromEnd: r.fromEnd, toEnd: r.toEnd, style: r.style, width: r.width, route: r.route,
                fromAnchor: sw ? r.toAnchor : r.fromAnchor, toAnchor: sw ? r.fromAnchor : r.toAnchor, fromPoint: f.point, toPoint: t.point,
                fromOn: f.on, toOn: t.on,
                // spec 20261211-1925-canvas-line-bend-points D4 / D5: 曲がり点も写し、貼り付けのずらし分だけ動かす（両端が同じだけ動く — 知らない形は残すだけ）
                points: shiftedBendPoints(fragmentPoints(r), dx, dy), manual: r.manual
            }, true);
            if (e) {
                copyExtraKeys(e, r, EDGE_KEYS);
                if (out) { out.edges.push(e.id); }
                if (f.on || t.on) { pastedOn.push(e); }
            }
        });
        if (pastedOn.length) { settlePastedOnEnds(canvas, pastedOn, out); }
        refitClampedLifelines(canvas, clamped);
        return ids;

        /**
         * 貼る線の端: 貼った item（{ id }）/ ずらした点（{ id: null, point }）/ 一緒に貼る線に付く端（{ id: null, point, on — 新しい id の
         * 相手の線 }）/ 無い（null）。相手の線を一緒に貼らない線に付く端は、ずらした点（D5）
         */
        function pastedEnd(r, which) {
            var id = endIdOf(r[which]);
            if (id && map[id]) { return { id: map[id], point: null, on: null }; }
            var o = id ? null : onValue(r[which + 'On']), on = null;
            // 書いたときの点（x・y — ファイルの中だけの値）は写さない（貼った線の点は貼った相手の線から求める）
            if (o && edgeMap[o.edge]) { on = clone(r[which + 'On']); on.edge = edgeMap[o.edge]; delete on.x; delete on.y; }
            var p = pointValue(r[which + 'Point']);
            if (on) { return { id: null, point: p ? { x: p.x + dx, y: p.y + dy } : null, on: on }; }
            return p ? { id: null, point: { x: p.x + dx, y: p.y + dy } } : null;
        }
    }

    /**
     * 貼った線（list）の線に付く端の後始末（pasteFragment — D5）: 付け替えた相手の線が貼られなかった（端が無くて貼れなかった）端は、ずらした点に
     * する（点も無い線は貼らなかったことにする — out.edges からも外す。その線に付いた端も同じく直す）。点を今の位置に書き直す
     */
    function settlePastedOnEnds(canvas, list, out) {
        var dropped = Object.create(null);
        for (var guard = 0; guard < 50; guard++) {
            var gone = false;
            list.forEach(function (e) {
                if (dropped[e.id]) { return; }
                ['from', 'to'].forEach(function (w) {
                    var o = isOnEnd(e, w) ? onValue(e[w + 'On']) : null;
                    if (!o || findEdge(canvas, o.edge)) { return; }
                    if (pointValue(e[w + 'Point'])) { delete e[w + 'On']; } else { dropped[e.id] = true; gone = true; }
                });
            });
            if (!gone) {
                // 点を今の位置に（相手の線の形から）。点の無いまま求められない端（相手の線の形が無い）の線も貼らない
                refreshLinePoints(canvas);
                list.forEach(function (e) {
                    if (!dropped[e.id] && (['from', 'to'].some(function (w) { return endIdOf(e[w]) === '' && !pointValue(e[w + 'Point']); }))) { dropped[e.id] = true; gone = true; }
                });
                if (!gone) { break; }
            }
            canvas.edges = canvas.edges.filter(function (e) { return !dropped[e.id]; });
        }
        if (out && out.edges) { out.edges = out.edges.filter(function (id) { return !dropped[id]; }); }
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

    /**
     * items をレイヤーの順（奥から手前）に並べた新しい配列（同じレイヤーの中は今の並び — Tab の順・書き出しの並び。描く重なりは、同じレイヤーの
     * 中でフレームを下にした paintOrderedItems — spec 20261212-1730-canvas-zorder-step-frame-fill D5）
     */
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
            // 置くときの並び（重なり順の操作の bringToFront / sendToBack はフレームを動かさない — spec 20261212-1730 2026-12-13 の改め 2）
            if (front.length) { stackToEnd(canvas, toSet(front), true); }
            if (back.length) { placeAtBack(canvas, back); }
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
    /** 線に付いた端を「相手の線を延ばした形」とみなす角度（toward と相手の線の向きのなす角がこれ以内なら直角に出入りしない — portOf） */
    var ON_PARALLEL_DEG = 15;
    var ON_PARALLEL_COS = Math.cos(ON_PARALLEL_DEG * Math.PI / 180);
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
     * 指す item が無ければ線に付く端（spec 20261211-1333-canvas-line-to-line D1 — 相手の線の形の上の割合 t の所: { point, on: true }。相手の線が
     * 無い・自分・輪なら点の端として描く — R.target）、それも無ければ点を見る（整える前の中身でも描ける）。R = lineResolver
     */
    function edgeEnd(R, e, which) {
        var id = endIdOf(e[which]);
        var it = id !== '' ? R.byId[id] : null;
        if (it && isLifeline(it)) { return lifelineEnd(it, anchorValue(e[which + 'Anchor'])); }
        if (it) {
            var end = { item: it, anchor: centerless(anchorValue(e[which + 'Anchor'])), point: null };
            // spec 20261207-1143-canvas-icon-libraries D6: アイコンの端は名前の帯（band）の下で切る（clipEnd・endAnchorPoint・portOf）
            var band = iconLabelBand(it);
            if (band) { end.band = band; }
            return end;
        }
        var tg = id === '' ? R.target(e, which) : null;
        if (tg) {
            var at = R.pointOn(tg, onValue(e[which + 'On']).t);
            // tan = 付いた所の相手の線の向き（portOf: 折れ線・曲線の端は相手の線と直角に出入りする — 2026-12-12 ユーザー指摘）
            if (at) { return { item: null, anchor: null, point: { x: at.x, y: at.y }, on: true, tan: (at.ux || at.uy) ? { x: at.ux, y: at.uy } : null }; }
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
     * どれも — D7）。loIsA = from の側が id の小さい item（束のずらしの向きを決める — 向きを入れ替えても同じ形）。知らない route は直線（D1）。
     * R = lineResolver（線に付く端は相手の線の形から — spec 20261211-1333-canvas-line-to-line）
     */
    function edgeShape(R, e, lane) {
        var A = edgeEnd(R, e, 'from'), B = edgeEnd(R, e, 'to');
        if (!A || !B) { return null; }
        var both = !!(A.item && B.item);
        var ln = both ? (lane || 0) : 0, loIsA = both && String(A.item.id) <= String(B.item.id);
        var route = edgeRoute(e);
        // spec 20261211-1925-canvas-line-bend-points D1: 手動の線は曲がり点を通る形（束のずらしは使わない — 点の無い手動の線は下の自動の形）
        var bends = drawnBendPoints(e);
        if (bends && bends.length) { return manualShape(route, A, B, bends, ln, loIsA); }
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
        // spec 20261211-1333-canvas-line-to-line（2026-12-12 ユーザー指摘）: 線に付いた端は、相手の線と直角に近い向きで出入りする（縦の線に付けた
        // 横からの線が、相手の線に沿って縦に入って矢じりが相手と同じ向きになっていた）。折れ線は相手の線の法線にいちばん近い軸（同じくらいなら
        // toward の大きい方）・曲線は法線そのもの（cdx / cdy）、どちらも toward の側へ。生存線の点線の上の端（横へ — 下）と同じ考え。toward が
        // 相手の線とほぼ同じ向き（なす角 ON_PARALLEL_DEG 以内 — 線をつないで延ばした形）なら今までどおり点の端
        if (end.point && end.on && end.tan) {
            var ax = end.point.x, ay = end.point.y, ux = end.tan.x, uy = end.tan.y;
            vx = toward.x - ax; vy = toward.y - ay;
            var vl = Math.sqrt(vx * vx + vy * vy);
            if (vl > 1e-9 && Math.abs(vx * ux + vy * uy) / vl < ON_PARALLEL_COS) {
                var nx = -uy, ny = ux;
                if (nx * vx + ny * vy < 0) { nx = -nx; ny = -ny; }
                var horiz = Math.abs(nx) > Math.abs(ny) + 1e-6 ? true : (Math.abs(ny) > Math.abs(nx) + 1e-6 ? false : Math.abs(vx) >= Math.abs(vy));
                var odx = horiz ? (nx < 0 ? -1 : 1) : 0, ody = horiz ? 0 : (ny < 0 ? -1 : 1);
                return { x: ax, y: ay, dx: odx, dy: ody, cdx: nx, cdy: ny, ox: ax + odx * ELBOW_STUB, oy: ay + ody * ELBOW_STUB, box: null };
            }
        }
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
        var best = elbowRoutePts(sp, ep);
        if (lane) { best = offsetElbow(best, lane * EDGE_LANE_STEP, sp, ep, !A.anchor, !B.anchor); }
        var m = polylineMidpoint(best);
        var last = best[best.length - 1];
        return { kind: 'poly', pts: best, x1: best[0].x, y1: best[0].y, x2: last.x, y2: last.y, cx: m.x, cy: m.y, curved: false, mx: m.x, my: m.y };
    }

    /**
     * 2 つの出口（portOf の形 — sp から出て ep へ入る）の間の直角の点の並び（elbowShape の中身 — 手動の直角の線の端の区間の
     * つなぎ直しにも使う: spec 20261211-1925-canvas-line-bend-points D4）。端を含む・曲がる所だけ
     */
    function elbowRoutePts(sp, ep) {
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
        return best;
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
    /** 曲線の端の制御点の向き: 線に付いた端は相手の線の法線（portOf の cdx / cdy — 斜めの相手の線にも直角）、ほかは出口の向き */
    function curveDx(p) { return p.cdx !== undefined ? p.cdx : p.dx; }
    function curveDy(p) { return p.cdy !== undefined ? p.cdy : p.dy; }

    function curveShape(A, B, lane, loIsA) {
        if (lane && !loIsA) { return reverseShape(curveShape(B, A, lane, true)); }
        var sp = portOf(A, endRef(B)), ep = portOf(B, endRef(A));
        var dist = Math.sqrt((ep.x - sp.x) * (ep.x - sp.x) + (ep.y - sp.y) * (ep.y - sp.y));
        var k = Math.min(CURVE_HANDLE_MAX, Math.max(CURVE_HANDLE_MIN, dist * 0.4));
        var s = { x: sp.x, y: sp.y }, t = { x: ep.x, y: ep.y };
        var c1x = sp.x + curveDx(sp) * k, c1y = sp.y + curveDy(sp) * k, c2x = ep.x + curveDx(ep) * k, c2y = ep.y + curveDy(ep) * k;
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
     * spec 20261211-1333-canvas-line-to-line D1: 線に付いた端は相手の線の形（束のずらしも — 描いた線の上）の割合 t の所（鎖もたどる。相手の線が
     * 非表示のレイヤーにあっても、その形の上 — 束にしない形）
     * @returns {object} edge id → 形（上の形）
     */
    function edgeGeometries(doc, opts) {
        var R = lineResolver(doc, opts);
        var out = Object.create(null);
        if (!hasOnFields(doc)) {
            // 線に付く端の無い中身（今までの canvas）: 形を覚えずにそのまま求める（鎖が無い — 今までと同じ速さ）
            var lanes = R.lanes();
            R.list.forEach(function (e) {
                if (!e) { return; }
                var g0 = edgeShape(R, e, lanes[String(e.id)] || 0);
                if (g0) { out[e.id] = g0; }
            });
            return out;
        }
        R.list.forEach(function (e) {
            if (!e) { return; }
            // 同じ id の 2 本目（整える前の中身）は、その線の形を束のずらしなしで（id の表は 1 本目）
            var geo = R.edgeById[String(e.id)] === e ? R.shape(e.id) : edgeShape(R, e, 0);
            if (geo) { out[e.id] = geo; }
        });
        return out;
    }

    /**
     * 1 本の線の形（束のずらしなし — doc.edges に無い線の写しなど）。端が無ければ null。線に付いた端の相手の線は描く形（見えている線の
     * 束 — edgeGeometries の visibleOnly と同じ）
     */
    function edgeGeometry(doc, e) {
        return e ? edgeShape(lineResolver(doc, { visibleOnly: true }), e, 0) : null;
    }

    /**
     * 線 e の両端の基準の点（world）: 付く位置の点・中心（付く位置の無い端）・生存線の点線の上の付く高さ・点の端の点（無い端は null）。
     * 2 つを結ぶ向きが線の向き（直線 — 付く位置の無い端は、この向きで箱の縁を切る）。折れ線の出口もこの点の高さ（横の辺）・横の位置（縦の
     * 辺）なので、2 つを縦 / 横にそろえると曲がりが無くなる。spec 20261208-1204-canvas-shift-straighten: Shift で動かす item の線を水平 /
     * 垂直にそろえる・Shift で引く線の端の角度を 0°・45°・90° に吸い付ける（webview）
     * @returns {{ from: {x, y} | null, to: {x, y} | null }}
     */
    function edgeEndRefs(doc, e) {
        var R = e ? lineResolver(doc, { visibleOnly: true }) : null;
        var a = e ? edgeEnd(R, e, 'from') : null, b = e ? edgeEnd(R, e, 'to') : null;
        return { from: a ? endRef(a) : null, to: b ? endRef(b) : null };
    }

    /**
     * 線 e の which の端から見た隣の点（world）: 手動の線（曲がり点が 1 つ以上 — spec 20261211-1925-canvas-line-bend-points D3）は隣の曲がり点
     * （始点なら points の最初・終点なら最後 — 見えている端の区間の向き）、ほかはもう片方の端の基準の点（edgeEndRefs）。spec
     * 20261208-1204-canvas-shift-straighten の Shift（item を動かして線を水平 / 垂直にそろえる・端の丸の角度・線に付けるときの半直線）の基準
     * （2026-12-11 レビュー: 手動の線でも、もう片方の端を基準にしていて、見えている区間がまっすぐにならなかった）。無ければ null
     */
    function edgeEndNeighbor(doc, e, which) {
        var pts = e ? drawnBendPoints(e) : null;
        if (pts && pts.length) { var p = which === 'to' ? pts[pts.length - 1] : pts[0]; return { x: p.x, y: p.y }; }
        var refs = edgeEndRefs(doc, e);
        return which === 'to' ? refs.from : refs.to;
    }

    /** 形をなぞる点の並び（範囲・範囲選択に使う。曲線は segments 個に分ける） */
    function edgePathPoints(geo, segments) {
        if (!geo) { return []; }
        if (geo.kind === 'poly') { return geo.pts.map(function (p) { return { x: p.x, y: p.y }; }); }
        if (geo.kind === 'spline') { return splinePathPoints(geo, segments); }   // spec 20261211-1925-canvas-line-bend-points（手動の曲線）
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

    // ── 線に付く端（spec 20261211-1333-canvas-line-to-line）──
    //   D1: 線の端の 3 つめの形 = fromOn / toOn（{ edge: 相手の線の id, t: 相手の線の形に沿った長さの割合 0〜1 }）+ 今の位置の点（fromPoint /
    //   toPoint — いつも一緒に書く。古い版（rc.10〜rc.17）はつながりの無い点の端として読み、知らない欄の fromOn / toOn を残す）。位置はいつも
    //   相手の線の形（描く形 — 束のずらし・曲線・折れ線も。鎖もたどる）から決め、点は読む・操作の後・書き出しの前に今の位置へ書き直す
    //   （refreshLinePoints — つながりが勝つ）。相手の線が無い・自分・輪（相手の線がこの線に — 間を挟んでも — 付いている。強連結成分で決める —
    //   並びによらない）は、その端を点として描き、欄は残す（D5 — 次にその端を動かしたときに書き直す）。item に付いた端は item が先（古い版で
    //   その端を item に付け直した — 残ったつながりは読むときに外す: normalizeCanvas）
    //   D3: 1 回の操作の前に captureLineEnds、後に settleLineEnds — 相手の線の両端の基準の点（端の item の付く位置・中心 / 点 / 線に付いた端の
    //   位置）の片方だけが動いたら、付いた端は動かなかった端からの線に沿った距離のまま（新しい長さより遠ければ動いた端へ）。両方動いた・どちらも
    //   動かない（形だけが変わった）なら割合のまま。相手の線から先に決める（鎖 — 依存の順）
    //   D4: 付いた線を動かす（ドラッグ・矢印キー）は settleLineEnds の slide — 付いた端を「動かし始めた所 + 動き」にいちばん近い相手の線の上へ
    //   （まっすぐな相手の線なら動きのうち相手の線の向きの分だけ — 平行な 2 本の間の線は向きを変えずに滑る）
    //   D1 の改め（2026-12-11 レビュー）: 書き出す付いた端のつながりには、書いたときの点（x・y — fromPoint / toPoint と同じ値）も入れる（中身の
    //   モデルには持たない — 読むときに使って外す）。読むとき（settleReadOnEnds）: 点が x・y と違う = この版の外（古い版）で端を動かした → 点が
    //   勝つ（相手の線の上（LINE_STAY_PX 以内）なら付いたままその所・離れていれば外して点の端）。同じで相手の線の上の割合の所と違う = 相手の線が
    //   この版の外で変わった → 点にいちばん近い相手の線の上の所（古い版で見えていた所のまま付く — 伸ばした生存線でもメッセージは傾かない）。
    //   x・y が無い（手で書いた中身など）は今までどおり割合が勝つ。操作で輪がほどけた端は描いていた所に残す（settleLineEnds の drawn）

    /** 曲線を長さの表にするときの分け方（線に付く端の割合 t = 形に沿った長さの割合。点は曲線の上で求め直す — tablePointAt） */
    var CURVE_TABLE_SEGMENTS = 64;
    /** 端の基準の点が動いたとみなす差（world px — 浮動小数の端数は動いていない） */
    var LINE_END_MOVE_EPS = 1e-6;
    /** 読んだ点がその位置にあるとみなす差（world px — この版は点を小数 6 桁で書く。古い版で向きを反対にした線を見分ける — settleReadOnEnds） */
    var LINE_POINT_EPS = 1e-3;
    /**
     * 外で動いた・輪がほどけた付いた端を、相手の線に付いたままにする近さ（world px — 線の太さほど。古い版で線に沿って動かしたときの手の
     * ぶれ・端数は付いたまま、それより離した端は外す）
     */
    var LINE_STAY_PX = 2;
    /** 線に付く端の鎖をたどる深さの上限（それより深い端は点として描く — 呼び出しの深さの守り） */
    var MAX_LINE_CHAIN = 2000;

    function sq(v) { return v * v; }

    /**
     * 線の形を決める道具（1 回の描画・操作の間だけ使う — 中身を変えたら作り直す）。items（byId）・線（edgeById — 同じ id は 1 本目）・束のずらし
     * （opts.visibleOnly なら見えている線だけで分ける — edgeGeometries と同じ）・線に付く端の輪（遅れて 1 度だけ）を求め、線の形は求めた順に
     * 覚える。
     *  - target(e, which): 線 e の which の端が付いている相手の線（item に付いた端・形の違う欄・相手の線が無い・自分・輪なら null — 点として描く）
     *  - shape(id): 線の形（edgeShape — 線に付いた端は相手の線の形から）。pointOn(相手の線, t): その線の割合 t の点と向き { x, y, ux, uy }
     *  - lineState(id): 線の両端の基準の点と長さ { rf, rt, len }（D3 の「端が動いたか」— captureLineEnds / settleLineEnds）
     *  - order(): 線に付く端を持つ線を、相手の線が先の順に（D3 の鎖）
     * 🔴 shape は覚えるので、線に付く端の割合を変えるときは order の順に変え、変える前にその線の形を求めない（settleInOrder）
     */
    function lineResolver(doc, opts) {
        var byId = itemMap(doc);
        var all = doc && Array.isArray(doc.edges) ? doc.edges : [];
        var edgeById = null;   // id → 線（同じ id は 1 本目）— 使うときに 1 度だけ（線に付く端の無い中身の描画では作らない）
        var edgeMap = function () {
            if (edgeById) { return edgeById; }
            edgeById = Object.create(null);
            all.forEach(function (e) {
                if (e && typeof e === 'object' && e.id !== undefined && e.id !== null) {
                    var k = String(e.id);
                    if (!edgeById[k]) { edgeById[k] = e; }
                }
            });
            return edgeById;
        };
        var list = all;
        if (opts && opts.visibleOnly) {
            var info = layerInfo(doc);
            list = all.filter(function (e) { return !!e && !info.list[layerIndexOf(info, e)].hidden; });
        }
        var lanes = null;   // 束のずらし — 形を求めるときに 1 度だけ（target だけを見る使い方では求めない）
        var cyc = null, memo = Object.create(null), busy = Object.create(null), depth = 0;
        var R = { byId: byId, list: list, all: all };
        Object.defineProperty(R, 'edgeById', { get: edgeMap });
        R.lanes = function () { if (!lanes) { lanes = laneMap(byId, list); } return lanes; };
        R.target = function (e, which) {
            if (!e || typeof e !== 'object' || endIdOf(e[which]) !== '') { return null; }
            var o = onValue(e[which + 'On']);
            if (!o) { return null; }
            var tg = edgeMap()[o.edge];
            var self = e.id !== undefined && e.id !== null ? String(e.id) : null;
            if (!tg || tg === e || self === o.edge) { return null; }
            if (!cyc) { cyc = onCycleComponents(all, edgeMap()); }
            var ce = self !== null ? cyc[self] : undefined;
            return ce !== undefined && ce === cyc[o.edge] ? null : tg;
        };
        var compute = function (k, e) {
            busy[k] = true;
            depth++;
            var g = null;
            try { g = edgeShape(R, e, R.lanes()[k] || 0); } finally { busy[k] = false; depth--; }
            memo[k] = g;
            return g;
        };
        /**
         * 線 root の相手の線（鎖の先まで）のうちまだ求めていない形を、相手の線が先の順に求めて覚える（深い鎖でも呼び出しを深くしない —
         * 求める線の相手の線はもう覚えてある）。輪の端は R.target が数えないので終わる
         */
        var prefetch = function (root) {
            var seen = Object.create(null), stack = [{ e: root, i: 0, d: null }];
            seen[String(root.id)] = true;
            while (stack.length) {
                var top = stack[stack.length - 1];
                if (!top.d) {
                    top.d = [];
                    ['from', 'to'].forEach(function (w) { var tg = R.target(top.e, w); if (tg && !(String(tg.id) in memo)) { top.d.push(tg); } });
                }
                if (top.i < top.d.length) {
                    var n = top.d[top.i++], nk = String(n.id);
                    if (!seen[nk]) { seen[nk] = true; stack.push({ e: n, i: 0, d: null }); }
                    continue;
                }
                stack.pop();
                var tk = String(top.e.id);
                if (top.e !== root && !(tk in memo) && edgeMap()[tk] === top.e) { compute(tk, top.e); }
            }
        };
        R.shape = function (id) {
            var k = String(id);
            if (k in memo) { return memo[k]; }
            var e = edgeMap()[k];
            if (!e || busy[k] || depth > MAX_LINE_CHAIN) { return null; }
            if (e.fromOn !== undefined || e.toOn !== undefined) { prefetch(e); }
            return compute(k, e);
        };
        R.pointOn = function (tg, t) {
            var g = tg ? R.shape(tg.id) : null;
            return g ? tablePointAt(shapeTable(g), t) : null;
        };
        var states = Object.create(null);
        R.lineState = function (id) {
            var k = String(id);
            if (k in states) { return states[k]; }
            var e = edgeMap()[k], g = e ? R.shape(k) : null, st = null;
            if (g) {
                var A = edgeEnd(R, e, 'from'), B = edgeEnd(R, e, 'to');
                var rf = A ? endRef(A) : null, rt = B ? endRef(B) : null;
                st = { rf: rf ? { x: rf.x, y: rf.y } : null, rt: rt ? { x: rt.x, y: rt.y } : null, len: shapeTable(g).len };
            }
            states[k] = st;
            return st;
        };
        R.order = function () { return lineDependencyOrder(R); };
        return R;
    }

    /** 束のずらし（lanes — 線の id → 束の中の位置）。edges = 束に数える線（見えている線 — edgeGeometries の visibleOnly） */
    function laneMap(byId, edges) {
        var groups = Object.create(null), lanes = Object.create(null);
        edges.forEach(function (e) {
            if (!e || typeof e !== 'object') { return; }
            var k = laneKey(byId, e);
            if (k !== null) { (groups[k] || (groups[k] = [])).push(String(e.id)); }
        });
        Object.keys(groups).forEach(function (k) {
            var g = groups[k], n = g.length;
            if (n > 1) { g.forEach(function (id, i) { lanes[id] = i - (n - 1) / 2; }); }
        });
        return lanes;
    }

    /**
     * 線に付く端の輪（D2 / D5）: 線 → 付いている相手の線（item に付かない端の、形の合う fromOn / toOn で、相手の線がある・自分でないもの）の
     * 依存の強連結成分のうち 2 本以上のもの。線の id → 成分の番号（輪に入らない線は入れない）。同じ成分の線へのつながりは輪 — 点として描く
     * （どちらが先に並んでいても同じ — 並びによらない）。Tarjan（呼び出しの深さを使わない形）
     */
    function onCycleComponents(all, edgeById) {
        var succ = Object.create(null), nodes = [];
        all.forEach(function (e) {
            if (!e || typeof e !== 'object' || e.id === undefined || e.id === null) { return; }
            var k = String(e.id);
            if (edgeById[k] !== e) { return; }
            ['from', 'to'].forEach(function (w) {
                if (endIdOf(e[w]) !== '') { return; }
                var o = onValue(e[w + 'On']);
                if (!o || o.edge === k || !edgeById[o.edge]) { return; }
                if (!succ[k]) { succ[k] = []; nodes.push(k); }
                succ[k].push(o.edge);
            });
        });
        var comp = Object.create(null);
        // 輪は相手の線もつながりを持つときだけ（鎖が無ければ輪も無い — 数えない）
        if (!nodes.some(function (k) { return succ[k].some(function (t) { return !!succ[t]; }); })) { return comp; }
        var index = 0, idx = Object.create(null), low = Object.create(null), onStack = Object.create(null), stack = [], cc = 0;
        nodes.forEach(function (start) {
            if (idx[start] !== undefined) { return; }
            idx[start] = low[start] = index++;
            stack.push(start);
            onStack[start] = true;
            var work = [{ v: start, i: 0 }];
            while (work.length) {
                var top = work[work.length - 1], v = top.v, ss = succ[v] || [];
                if (top.i < ss.length) {
                    var w = ss[top.i++];
                    if (idx[w] === undefined) {
                        idx[w] = low[w] = index++;
                        stack.push(w);
                        onStack[w] = true;
                        work.push({ v: w, i: 0 });
                    } else if (onStack[w] && idx[w] < low[v]) { low[v] = idx[w]; }
                    continue;
                }
                work.pop();
                if (work.length) { var p = work[work.length - 1].v; if (low[v] < low[p]) { low[p] = low[v]; } }
                if (low[v] === idx[v]) {
                    var members = [], x;
                    do { x = stack.pop(); onStack[x] = false; members.push(x); } while (x !== v);
                    if (members.length > 1) { members.forEach(function (m) { comp[m] = cc; }); cc++; }
                }
            }
        });
        return comp;
    }

    /** 線に付く端を持つ線（R.target が線を返す端があるもの）を、相手の線が先の順に（深さ優先の帰りがけ — 輪の端は数えない） */
    function lineDependencyOrder(R) {
        var order = [], mark = Object.create(null);
        var deps = function (e) {
            var out = [];
            ['from', 'to'].forEach(function (w) { var tg = R.target(e, w); if (tg) { out.push(tg); } });
            return out;
        };
        R.all.forEach(function (root) {
            if (!root || typeof root !== 'object' || root.id === undefined || root.id === null) { return; }
            var rk = String(root.id);
            if (R.edgeById[rk] !== root || mark[rk]) { return; }
            mark[rk] = 1;
            var stack = [{ e: root, k: rk, i: 0, d: deps(root) }];
            while (stack.length) {
                var top = stack[stack.length - 1];
                if (top.i < top.d.length) {
                    var n = top.d[top.i++], nk = String(n.id);
                    if (!mark[nk]) { mark[nk] = 1; stack.push({ e: n, k: nk, i: 0, d: deps(n) }); }
                    continue;
                }
                stack.pop();
                mark[top.k] = 2;
                if (top.d.length) { order.push(top.e); }
            }
        });
        return order;
    }

    // ── 形に沿った長さ（線に付く端の割合 t — D1）──

    /** 2 次 / 3 次ベジェの点（u = 0〜1） */
    function curvePoint(g, u) {
        if (g.kind === 'spline') { var sp = splineAt(g, u); return cubicPoint(sp.s, sp.t); }   // 手動の曲線（区間ごとの 3 次ベジェ）
        var v = 1 - u;
        if (g.kind === 'quad') {
            return { x: v * v * g.x1 + 2 * v * u * g.cx + u * u * g.x2, y: v * v * g.y1 + 2 * v * u * g.cy + u * u * g.y2 };
        }
        return {
            x: v * v * v * g.x1 + 3 * v * v * u * g.c1x + 3 * v * u * u * g.c2x + u * u * u * g.x2,
            y: v * v * v * g.y1 + 3 * v * v * u * g.c1y + 3 * v * u * u * g.c2y + u * u * u * g.y2
        };
    }

    /** ベジェの接線（微分 — 長さは単位でない） */
    function curveTangent(g, u) {
        if (g.kind === 'spline') { var sp = splineAt(g, u); return cubicTangent(sp.s, sp.t); }
        var v = 1 - u;
        if (g.kind === 'quad') {
            return { x: 2 * v * (g.cx - g.x1) + 2 * u * (g.x2 - g.cx), y: 2 * v * (g.cy - g.y1) + 2 * u * (g.y2 - g.cy) };
        }
        return {
            x: 3 * v * v * (g.c1x - g.x1) + 6 * v * u * (g.c2x - g.c1x) + 3 * u * u * (g.x2 - g.c2x),
            y: 3 * v * v * (g.c1y - g.y1) + 6 * v * u * (g.c2y - g.c1y) + 3 * u * u * (g.y2 - g.c2y)
        };
    }

    /** 形の長さの表（同じ形のオブジェクトには 1 度だけ作る）: { geo, pts, cum（始まりからの長さ）, len, us（曲線の媒介変数 — 曲線だけ） } */
    var _shapeTables = typeof WeakMap === 'function' ? new WeakMap() : null;
    function shapeTable(geo) {
        var hit = _shapeTables ? _shapeTables.get(geo) : null;
        if (hit) { return hit; }
        var pts, us = null;
        if (geo.kind === 'quad' || geo.kind === 'cubic') {
            pts = [];
            us = [];
            for (var i = 0; i <= CURVE_TABLE_SEGMENTS; i++) {
                var u = i / CURVE_TABLE_SEGMENTS;
                us.push(u);
                pts.push(curvePoint(geo, u));
            }
        } else if (geo.kind === 'spline' && Array.isArray(geo.segs) && geo.segs.length) {
            // spec 20261211-1925-canvas-line-bend-points: 手動の曲線 — 区間ごとに同じ数に分ける（媒介変数は全体で 0〜1 の等間隔 — tableLengthAt）
            var per = Math.max(8, Math.ceil(CURVE_TABLE_SEGMENTS / geo.segs.length)), total = per * geo.segs.length;
            pts = [];
            us = [];
            for (var k = 0; k <= total; k++) {
                var uk = k / total;
                us.push(uk);
                pts.push(curvePoint(geo, uk));
            }
        } else if (geo.kind === 'poly' && Array.isArray(geo.pts) && geo.pts.length >= 2) {
            pts = geo.pts.map(function (p) { return { x: p.x, y: p.y }; });
        } else {
            pts = [{ x: geo.x1, y: geo.y1 }, { x: geo.x2, y: geo.y2 }];
        }
        var cum = [0];
        for (var j = 1; j < pts.length; j++) { cum.push(cum[j - 1] + Math.sqrt(sq(pts[j].x - pts[j - 1].x) + sq(pts[j].y - pts[j - 1].y))); }
        var tab = { geo: geo, pts: pts, cum: cum, len: cum[cum.length - 1], us: us };
        if (_shapeTables) { _shapeTables.set(geo, tab); }
        return tab;
    }

    /** 長さ s（0〜len）の入る区間の番号（cum[i] ≤ s ≤ cum[i + 1] — 0〜pts.length − 2） */
    function tableSegment(tab, s) {
        var cum = tab.cum, lo = 0, hi = cum.length - 2;
        while (lo < hi) {
            var mid = (lo + hi + 1) >> 1;
            if (cum[mid] <= s) { lo = mid; } else { hi = mid - 1; }
        }
        return lo < 0 ? 0 : lo;
    }

    /** 曲線の媒介変数 u の所の、始まりからの長さ（表の区間の中は弦の長さで割り振る — tablePointAt の逆） */
    function tableLengthAt(tab, u) {
        var n = tab.us.length - 1, j = Math.min(n - 1, Math.max(0, Math.floor(u * n)));
        var du = tab.us[j + 1] - tab.us[j];
        return tab.cum[j] + (du > 0 ? (u - tab.us[j]) / du : 0) * (tab.cum[j + 1] - tab.cum[j]);
    }

    /** 形の割合 t（長さの割合）の点と、そこの進む向き（単位）: { x, y, ux, uy }。長さ 0 の形は始まりの点（向き 0） */
    function tablePointAt(tab, t) {
        var pts = tab.pts;
        if (pts.length < 2 || !(tab.len > 0)) { return { x: pts[0].x, y: pts[0].y, ux: 0, uy: 0 }; }
        var s = clamp01(num(t, 0)) * tab.len, i = tableSegment(tab, s);
        var seg = tab.cum[i + 1] - tab.cum[i], f = seg > 0 ? (s - tab.cum[i]) / seg : 0;
        var a = pts[i], b = pts[i + 1], dx = b.x - a.x, dy = b.y - a.y;
        if (tab.us) {
            var u = tab.us[i] + (tab.us[i + 1] - tab.us[i]) * f;
            var p = curvePoint(tab.geo, u), d = curveTangent(tab.geo, u), dl = Math.sqrt(d.x * d.x + d.y * d.y);
            if (!(dl > 1e-12)) { d = { x: dx, y: dy }; dl = Math.sqrt(dx * dx + dy * dy); }
            return { x: p.x, y: p.y, ux: dl > 0 ? d.x / dl : 0, uy: dl > 0 ? d.y / dl : 0 };
        }
        return { x: a.x + dx * f, y: a.y + dy * f, ux: seg > 0 ? dx / seg : 0, uy: seg > 0 ? dy / seg : 0 };
    }

    /** 曲線の [lo, hi] の中で点 (px, py) にいちばん近い媒介変数（黄金分割で詰める。u0 = 弦から求めた初めの値 — それより遠くはしない） */
    function refineCurveNearest(g, px, py, lo, hi, u0) {
        var d2 = function (u) { var p = curvePoint(g, u); return sq(p.x - px) + sq(p.y - py); };
        var r = 0.6180339887498949, a = lo, b = hi;
        var c = b - r * (b - a), d = a + r * (b - a), fc = d2(c), fd = d2(d);
        for (var k = 0; k < 40; k++) {
            if (fc < fd) { b = d; d = c; fd = fc; c = b - r * (b - a); fc = d2(c); } else { a = c; c = d; fc = fd; d = a + r * (b - a); fd = d2(d); }
        }
        var best = (a + b) / 2, fb = d2(best);
        [u0, lo, hi].forEach(function (u) { var fu = d2(u); if (fu < fb) { fb = fu; best = u; } });
        return best;
    }

    /** 点 (px, py) にいちばん近い形の上の点: { t（長さの割合）, x, y, dist } */
    function tableNearest(tab, px, py) {
        var pts = tab.pts, best = null;
        for (var i = 0; i + 1 < pts.length; i++) {
            var a = pts[i], b = pts[i + 1], dx = b.x - a.x, dy = b.y - a.y, l2 = dx * dx + dy * dy;
            var f = l2 > 0 ? ((px - a.x) * dx + (py - a.y) * dy) / l2 : 0;
            f = f < 0 ? 0 : (f > 1 ? 1 : f);
            var x = a.x + dx * f, y = a.y + dy * f, dd = sq(px - x) + sq(py - y);
            if (!best || dd < best.dd - 1e-12) { best = { i: i, f: f, x: x, y: y, dd: dd }; }
        }
        if (!best) { return { t: 0, x: pts[0].x, y: pts[0].y, dist: Math.sqrt(sq(px - pts[0].x) + sq(py - pts[0].y)) }; }
        if (tab.us) {
            var n = tab.us.length - 1, u0 = tab.us[best.i] + (tab.us[best.i + 1] - tab.us[best.i]) * best.f;
            var u = refineCurveNearest(tab.geo, px, py, tab.us[Math.max(0, best.i - 1)], tab.us[Math.min(n, best.i + 2)], u0);
            var p = curvePoint(tab.geo, u);
            return { t: tab.len > 0 ? clamp01(tableLengthAt(tab, u) / tab.len) : 0, x: p.x, y: p.y, dist: Math.sqrt(sq(p.x - px) + sq(p.y - py)) };
        }
        var s = tab.cum[best.i] + (tab.cum[best.i + 1] - tab.cum[best.i]) * best.f;
        return { t: tab.len > 0 ? clamp01(s / tab.len) : 0, x: best.x, y: best.y, dist: Math.sqrt(best.dd) };
    }

    /**
     * 点 (ox, oy) から向き (ux, uy) へ伸ばした半直線と形の交わる所（D2 の Shift — 角度をそろえた向きの直線が相手の線と交わる所）:
     * [{ t, x, y, along（半直線の上の長さ） }]。曲線は弦で見つけて曲線の上で詰める（二分法）
     */
    function tableRayHits(tab, ox, oy, ux, uy) {
        var pts = tab.pts, out = [];
        var cross = function (ax, ay, bx, by) { return ax * by - ay * bx; };
        var side = function (p) { return cross(p.x - ox, p.y - oy, ux, uy); };
        for (var i = 0; i + 1 < pts.length; i++) {
            var a = pts[i], b = pts[i + 1], ex = b.x - a.x, ey = b.y - a.y;
            var den = cross(ux, uy, ex, ey);
            if (Math.abs(den) < 1e-12) { continue; }   // 平行（重なる線は交わる所が 1 つに決まらない — 付けない）
            var lam = cross(a.x - ox, a.y - oy, ex, ey) / den, mu = cross(a.x - ox, a.y - oy, ux, uy) / den;
            if (lam < -1e-9 || mu < -1e-9 || mu > 1 + 1e-9) { continue; }
            mu = mu < 0 ? 0 : (mu > 1 ? 1 : mu);
            var hx = a.x + ex * mu, hy = a.y + ey * mu, s = tab.cum[i] + (tab.cum[i + 1] - tab.cum[i]) * mu;
            if (tab.us) {
                // 曲線の上で詰める: 半直線の両側に分かれる媒介変数の間を二分（分かれていなければ弦の所のまま）
                var lo = tab.us[i], hi = tab.us[i + 1], slo = side(curvePoint(tab.geo, lo)), shi = side(curvePoint(tab.geo, hi));
                if (slo === 0 || shi === 0 || (slo < 0) !== (shi < 0)) {
                    for (var k = 0; k < 50 && slo !== 0 && shi !== 0; k++) {
                        var mid = (lo + hi) / 2, sm = side(curvePoint(tab.geo, mid));
                        if (sm === 0) { lo = hi = mid; break; }
                        if ((sm < 0) === (slo < 0)) { lo = mid; slo = sm; } else { hi = mid; shi = sm; }
                    }
                    var u = slo === 0 ? lo : (shi === 0 ? hi : (lo + hi) / 2), p = curvePoint(tab.geo, u);
                    hx = p.x; hy = p.y; s = tableLengthAt(tab, u);
                    lam = (hx - ox) * ux + (hy - oy) * uy;
                    if (lam < -1e-9) { continue; }
                }
            }
            var t = tab.len > 0 ? clamp01(s / tab.len) : 0;
            if (out.some(function (h) { return Math.abs(h.x - hx) < 1e-9 && Math.abs(h.y - hy) < 1e-9; })) { continue; }   // 折れ目の重なり
            out.push({ t: t, x: hx, y: hy, along: lam });
        }
        return out;
    }

    /** 形の長さ（world px — 線に付く端の割合の分母） */
    function edgeShapeLength(geo) { return geo ? shapeTable(geo).len : 0; }

    /** 形の割合 t（長さの割合 — D1）の点と進む向き { x, y, ux, uy }（形が無ければ null） */
    function edgeShapePointAt(geo, t) { return geo ? tablePointAt(shapeTable(geo), t) : null; }

    /** 点 (x, y) にいちばん近い形の上の点 { t, x, y, dist }（形が無ければ null — D2 の吸い付き・D4 の滑り） */
    function edgeShapeNearest(geo, x, y) { return geo ? tableNearest(shapeTable(geo), num(x, 0), num(y, 0)) : null; }

    /** (ox, oy) から (ux, uy) の向きの半直線と形の交わる所 [{ t, x, y, along }]（向きは単位にする。D2 の Shift） */
    function edgeShapeRayHits(geo, ox, oy, ux, uy) {
        var l = Math.sqrt(sq(num(ux, 0)) + sq(num(uy, 0)));
        return geo && l > 0 ? tableRayHits(shapeTable(geo), num(ox, 0), num(oy, 0), ux / l, uy / l) : [];
    }

    // ── 線に付く端の操作（D1 / D3 / D4 / D5）──

    /** 2 つの点が LINE_POINT_EPS のうちにあるか */
    function nearPt(p, q) { return !!p && !!q && Math.abs(p.x - q.x) <= LINE_POINT_EPS && Math.abs(p.y - q.y) <= LINE_POINT_EPS; }

    /** 端の基準の点が動いたか（片方だけ無いのも動いた） */
    function endMoved(p, q) {
        if (!p || !q) { return !!p !== !!q; }
        return Math.abs(p.x - q.x) > LINE_END_MOVE_EPS || Math.abs(p.y - q.y) > LINE_END_MOVE_EPS;
    }

    /**
     * D3: 相手の線の前（b — lineState）と後（a）の両端の基準の点から、付いた端の割合 t0 を決め直す。片方の端だけが動いたら、動かなかった端から
     * の形に沿った距離のまま（新しい長さより遠ければ動いた端 — 0 / 1）。両方動いた（同じだけでも違うようにでも）・どちらも動かない（形だけが
     * 変わった — 線の形・束）なら割合のまま
     */
    function followT(t0, b, a) {
        if (!b || !a) { return t0; }
        var mf = endMoved(b.rf, a.rf), mt = endMoved(b.rt, a.rt);
        if (mf === mt || !(a.len > 1e-9)) { return t0; }
        if (!mf) { return Math.min(t0 * b.len, a.len) / a.len; }            // 始点が動かない — 始点からの距離
        return 1 - Math.min((1 - t0) * b.len, a.len) / a.len;              // 終点が動かない — 終点からの距離
    }

    /** keep（線の id → true（両端）| { from?, to? }）が線 id の which の端を持つか */
    function keepsEnd(keep, id, which) {
        var k = keep ? keep[id] : null;
        return k === true || !!(k && typeof k === 'object' && k[which]);
    }

    /**
     * 線に付いた端の点（fromPoint / toPoint）を今の位置に書き直す（D1 — 付いた端はいつも今の位置の点も持つ。相手の線に付いている端だけ — 相手の
     * 線が無い・輪の端は読んだ点のまま描く）。点のこの版が知らない欄は残す。書き直した端の数を返す
     */
    function refreshLinePoints(doc, R) {
        if (!doc || !hasOnFields(doc)) { return 0; }
        R = R || lineResolver(doc, { visibleOnly: true });
        var n = 0;
        R.all.forEach(function (e) {
            if (!e || typeof e !== 'object') { return; }
            ['from', 'to'].forEach(function (w) {
                var tg = R.target(e, w);
                var at = tg ? R.pointOn(tg, onValue(e[w + 'On']).t) : null;
                if (!at) { return; }
                if (writeEndPoint(e, w, at.x, at.y)) { n++; }
            });
        });
        return n;
    }

    /** 線 e の which の端の点を (x, y)（小数 6 桁）にする。点のこの版が知らない欄は残す。変えたら true */
    function writeEndPoint(e, which, x, y) {
        var rx = roundPos(x), ry = roundPos(y), cur = e[which + 'Point'];
        if (isPlainObject(cur)) {
            if (cur.x === rx && cur.y === ry) { return false; }
            cur.x = rx;
            cur.y = ry;
            return true;
        }
        e[which + 'Point'] = { x: rx, y: ry };
        return true;
    }

    /**
     * 線に付いた端の割合を、相手の線が先の順（R.order — 鎖）に決め直す。decide(e, which, 相手の線, 今の { edge, t }) が数を返したら、その割合に
     * する（undefined なら変えない。{ detach: true } ならつながりを外して今の点の端にする — 点はそのまま。{ t, end: true } ならその割合にして相手の
     * 線の端に付けた印も付ける — t が 0 / 1 のときだけ）。after(e) があれば、線 e の両端を決めた後・e の形を後ろの線のために求める前に呼ぶ
     * （曲がり点の決め直し — spec 20261211-1925-canvas-line-bend-points D4）。変えた端の数を返す。R は決め直す前に作ったもの（決め直した線の形は、
     * その線の後ろの線を決めるときに求める）
     */
    function settleInOrder(R, decide, after) {
        var n = 0;
        R.order().forEach(function (e) {
            ['from', 'to'].forEach(function (w) {
                var tg = R.target(e, w);
                if (!tg) { return; }
                var o = onValue(e[w + 'On']), t = decide(e, w, tg, o), mark = false;
                // 外す: 描く点はこの端の点（fromPoint / toPoint）— 後ろの線はこの線の形をまだ求めていない（order の順）ので、点の端として求める
                if (t && typeof t === 'object' && t.detach && pointValue(e[w + 'Point'])) { delete e[w + 'On']; n++; return; }
                if (t && typeof t === 'object' && typeof t.t === 'number') { mark = t.end === true; t = t.t; }
                if (typeof t !== 'number' || !isFinite(t)) { return; }
                t = roundT(t);
                // 変わった端だけ書く（同じ割合は触らない — 写しで決め直す端の丸のドラッグは、付いていない線を写さない: webview の edgeEndPreview）。
                // 相手の線の端に付けた印（end — spec 20261211-1925-canvas-line-bend-points D6）は、端（0 / 1）から離れたら外す（途中に付いた端になる）
                if (Math.abs(t - o.t) > 1e-12) {
                    e[w + 'On'].t = t;
                    if (t !== 0 && t !== 1) { delete e[w + 'On'].end; }
                    n++;
                }
                if (mark && (t === 0 || t === 1) && e[w + 'On'].end !== true) { e[w + 'On'].end = true; n++; }
            });
            if (after) { after(e); }
        });
        return n;
    }

    /**
     * D3 の前: 1 回の操作の前の、線に付いた端の様子（settleLineEnds に渡す）。線に付いた端（点として描いている端も）が無ければ null。
     * { lines: { 相手の線の id: { rf, rt（両端の基準の点）, len（形に沿った長さ）} }, ends: { 線の id: { from?: { edge, t, x, y, end? }, to?: … } } }
     * （end = 相手の線の端に付けた印 — spec 20261211-1925-canvas-line-bend-points D6）。
     * 点として描いているつながり（輪・相手の線が無い — D5）は { edge, t, x, y（描いている点）, drawn: true }（操作で輪がほどけても、描いていた
     * 所に残す — settleLineEnds。2026-12-11 レビュー: 触っていない端が飛んでいた）
     */
    function captureLineEnds(doc) {
        if (!doc) { return null; }
        // spec 20261211-1925-canvas-line-bend-points D4: 曲がり点を持つ線の両端と点（bends — settleBends）
        var bends = captureBends(doc);
        if (!hasOnFields(doc)) { return bends ? { lines: Object.create(null), ends: Object.create(null), bends: bends } : null; }
        var R = lineResolver(doc, { visibleOnly: true });
        var lines = Object.create(null), ends = Object.create(null), any = false;
        R.all.forEach(function (e) {
            if (!e || typeof e !== 'object') { return; }
            ['from', 'to'].forEach(function (w) {
                var tg = R.target(e, w);
                if (!tg) {
                    var od = isOnEnd(e, w) ? onValue(e[w + 'On']) : null, pd = od ? pointValue(e[w + 'Point']) : null;
                    if (pd) { (ends[String(e.id)] || (ends[String(e.id)] = {}))[w] = { edge: od.edge, t: od.t, x: pd.x, y: pd.y, drawn: true }; any = true; }
                    return;
                }
                var tid = String(tg.id), o = onValue(e[w + 'On']);
                if (!(tid in lines)) { lines[tid] = R.lineState(tid); }
                var at = lines[tid] ? R.pointOn(tg, o.t) : null;
                if (!at) { return; }
                var k = String(e.id), be = { edge: tid, t: o.t, x: at.x, y: at.y };
                // spec 20261211-1925-canvas-line-bend-points D6: 相手の線の端に付けた印（ドラッグの途中で端から離れて戻ったら付け直す — settleLineEnds）
                if (o.end) { be.end = true; }
                (ends[k] || (ends[k] = {}))[w] = be;
                any = true;
            });
        });
        if (!any && !bends) { return null; }
        var out = { lines: lines, ends: ends };
        if (bends) { out.bends = bends; }
        return out;
    }

    /**
     * D3 / D4 の後: 1 回の操作（の今）の後に、線に付いた端の割合を base（captureLineEnds — 操作の前）と比べて決め直し、点を今の位置に書き直す
     * （D1）。相手の線が先の順（鎖 — 相手の線の端が決まってからその線の形を比べる）。opts:
     *  - keep: 線の id → true | { from?, to? }（この操作が決めた端 — 決め直さない。端の丸のドラッグの端など）
     *  - slide: 線の id → { dx, dy }（D4: その線の付いた端を、base の位置 + (dx, dy) にいちばん近い相手の線の上へ — 付いた線を動かす）
     *  - restart: ドラッグの途中（base は動かし始めたとき）— どの端も base の割合から決め直す（無ければ、操作が割合を変えた端はそのまま）。
     *    点（fromPoint / toPoint）は書き直さない（描くのは割合から — 書き出し・離したときの snapshot で書き直す: serializeCanvas）
     *  - points: restart でも点を今の位置に書き直す（矢印キー — 離したときの snapshot が無い。中身の点を古いままにしない）
     * base に無い端（この操作で付けた）・相手の線が base と違う端はそのまま。base で点として描いていた端（drawn — 輪など）の相手の線が、この
     * 操作で決まるようになった（輪がほどけた）ら、描いていた所に残す: その所が相手の線の上（LINE_STAY_PX 以内）なら付いたまま、離れていれば
     * 外して点の端（D5 — 触っていない端を飛ばさない）。決め直した端の数を返す
     */
    function settleLineEnds(doc, base, opts) {
        if (!doc) { return 0; }
        opts = opts || {};
        var bends = base && base.bends ? base.bends : null;
        // spec 20261211-1925-canvas-line-bend-points D4: 曲がり点は線ごとに、その線の端が決まってから（settleBendOf）
        if (!hasOnFields(doc)) { return bends ? settleBends(doc, bends, opts) : 0; }
        var R = lineResolver(doc, { visibleOnly: true });
        var keep = opts.keep || null, slide = opts.slide || null, nb = 0;
        // 曲がり点の決め直しは、その線の形を R が覚える前に（R は形を覚える — 点を動かす前の形で後ろの線を決めない）: 線に付く端の無い線を先に、
        // 付いた端を持つ線は相手の線が先の順（settleInOrder の after — その線の両端を決めた直後）。2026-12-11 レビュー: 前は全部の線の端を決めて
        // 点の位置を書き直してから曲がり点を doc の並びの順に動かしていたので、手動の線に付いた線の割合・点が古い形で決まり、鎖の後ろの線の
        // 曲がり点が置いていかれた（並びの順で結果が変わった）
        if (bends) {
            Object.keys(bends).forEach(function (eid) {
                var e = R.edgeById[eid];
                if (e && !R.target(e, 'from') && !R.target(e, 'to') && settleBendOf(R, e, bends[eid], opts)) { nb++; }
            });
        }
        var afterLine = bends ? function (e) {
            var eid = String(e.id);
            if (bends[eid] && R.edgeById[eid] === e && settleBendOf(R, e, bends[eid], opts)) { nb++; }
        } : null;
        var n = base ? settleInOrder(R, function (e, w, tg, o) {
            var eid = String(e.id), tid = String(tg.id), b = base.ends[eid] ? base.ends[eid][w] : null;
            if (!b || b.edge !== tid || keepsEnd(keep, eid, w)) { return undefined; }
            if (b.drawn) {
                if (!opts.restart && Math.abs(b.t - o.t) > 1e-12) { return undefined; }   // この操作が割合を変えた
                var gd = R.shape(tid), q = gd ? tableNearest(shapeTable(gd), b.x, b.y) : null;
                return q && q.dist <= LINE_STAY_PX ? q.t : { detach: true };
            }
            var sl = slide ? slide[eid] : null;
            if (sl) {
                var g = R.shape(tid);
                if (!g) { return undefined; }
                var ts = tableNearest(shapeTable(g), b.x + num(sl.dx, 0), b.y + num(sl.dy, 0)).t;
                // D6: ドラッグの途中（restart — 動かし始めから決め直す）で端から離れて、また動かし始めの端（0 / 1）へ戻したら印も戻す（2026-12-11
                // レビュー: 途中で外した印が戻らず、最後の位置が同じでも道すじで結果が変わった）
                return opts.restart && b.end && ts === b.t ? { t: ts, end: true } : ts;
            }
            if (!opts.restart && Math.abs(b.t - o.t) > 1e-12) { return undefined; }   // この操作が割合を変えた
            // spec 20261211-1925-canvas-line-bend-points D6: 相手の線の端に付けた端は、その端についていく（割合 0 / 1 のまま — 伸ばす・縮める・
            // 向きを変えるのどれでも）。途中に付けた端・縮められて端へ寄った端（end を持たない）は今の決まり。restart は動かし始めの印で決める
            if (opts.restart ? b.end : o.end) { return opts.restart && !o.end ? { t: b.t, end: true } : undefined; }
            return followT(b.t, base.lines[tid], R.lineState(tid));
        }, afterLine) : 0;
        // R はそのまま使える（決め直した・外した線・曲がり点を動かした線の形は、決めた後に初めて求める — settleInOrder の順）
        if (!opts.restart || opts.points) { refreshLinePoints(doc, R); }
        return n + nb;
    }

    /**
     * 線 id に（間を挟んでも）付いている線の id（自分も入れる）: id → true。端を動かしている線の吸い付く先から外す（輪にしない — D2）。
     * 形の合う fromOn / toOn の欄（item に付いた端は数えない）でたどる — 輪・相手の線が無いつながりも数える（付けると輪になる）
     */
    function lineDependents(doc, id) {
        var all = doc && Array.isArray(doc.edges) ? doc.edges : [];
        var rev = Object.create(null);
        all.forEach(function (e) {
            if (!e || typeof e !== 'object' || e.id === undefined || e.id === null) { return; }
            ['from', 'to'].forEach(function (w) {
                if (endIdOf(e[w]) !== '') { return; }
                var o = onValue(e[w + 'On']);
                if (o) { (rev[o.edge] || (rev[o.edge] = [])).push(String(e.id)); }
            });
        });
        var start = String(id), out = Object.create(null), stack = [start];
        out[start] = true;
        while (stack.length) {
            (rev[stack.pop()] || []).forEach(function (d) { if (!out[d]) { out[d] = true; stack.push(d); } });
        }
        return out;
    }

    /** 線 e の両端が付いている相手の線の id（{ from, to } — 付いていない・相手の線が無い・輪の端は null）。doc = e のある中身 */
    function lineEndTargets(doc, e) {
        var R = lineResolver(doc);
        var f = e ? R.target(e, 'from') : null, t = e ? R.target(e, 'to') : null;
        return { from: f ? String(f.id) : null, to: t ? String(t.id) : null };
    }

    /**
     * 読んだ・貼った中身の線に付く端を整える（normalizeCanvas — D1 / D5。rawOn = [{ e: 整えた線, from, to: 読んだままの fromOn / toOn }]）:
     *  1. 古い版（rc.10〜rc.17）で向きを反対にした線: from / to・付く位置・点だけが入れ替わり、知らない欄の fromOn / toOn は元の端に残る
     *     （L-20261203-old-version-drops-unknown-kind — rc.9 の付く位置と同じ）。つながりの位置が反対の端の点にあり、自分の端の点に無ければ
     *     fromOn と toOn を入れ替えて直す（反対の端が item に付いていれば入れ替えない）
     *  2. item に付いた端のつながりは外す（item が先 — 古い版でその端を item に付け直した。残すと item を消したときに古いつながりが戻る）
     *  3. この版が書いたときの点（つながりの x・y — D1 の 2026-12-11 改め）を持つ端は、この版の外での変更を見分ける（相手の線が先の順 — 鎖）:
     *     点が x・y と違う = 外（古い版）でこの端を動かした（付いた線を動かす・端の丸で外す・貼った写し — 古い版は点だけを動かす）→ 点が勝つ
     *     （相手の線の上 — LINE_STAY_PX 以内 — ならそのいちばん近い所に付いたまま、離れていれば外して点の端）。同じで、相手の線の上の割合の所と
     *     違う = 外で相手の線が変わった（伸ばした・向きを反対にした・動かした）→ 点にいちばん近い相手の線の上の所（古い版で見えていた所のまま —
     *     伸ばした生存線の線でもメッセージは傾かない）。x・y は読んだら外す（中身のモデルには持たない — serializeCanvas が今の点で書く）
     *  4. 点の無い付いた端は相手の線から点を求める（求められない端の線は、端の無い線として捨てる — 今までの決まり）
     *  5. 点を今の位置に書き直す（つながりが勝つ — x・y の無い端は割合のまま）
     */
    function settleReadOnEnds(c, rawOn, rawBends) {
        var R = lineResolver(c, { visibleOnly: true });
        // つながりの位置: この版が書いた点（x・y — 古い版が相手の線を変えても動かない）、無ければ相手の線の上の割合の所
        var posOf = function (v, e) {
            var o = onValue(v), s = o ? savedOnPoint(v) : null, tg = o && !s ? R.edgeById[o.edge] : null;
            if (s) { return s; }
            return tg && tg !== e && o.edge !== String(e.id) ? R.pointOn(tg, o.t) : null;
        };
        var swapped = [];
        rawOn.forEach(function (x) {
            var e = x.e, oF = onValue(x.from), oT = onValue(x.to);
            if (!oF && !oT) { return; }
            var fItem = endIdOf(e.from) !== '', tItem = endIdOf(e.to) !== '';
            var PF = pointValue(e.fromPoint), PT = pointValue(e.toPoint);
            var QF = oF ? posOf(x.from, e) : null, QT = oT ? posOf(x.to, e) : null;
            var fOther = !!(QF && !tItem && PT && nearPt(QF, PT) && !(PF && nearPt(QF, PF)));
            var tOther = !!(QT && !fItem && PF && nearPt(QT, PF) && !(PT && nearPt(QT, PT)));
            if ((!oF || fOther) && (!oT || tOther)) { swapped.push(x); }
        });
        rawOn.forEach(function (x) {
            var sw = swapped.indexOf(x) >= 0;
            setReadOnField(x.e, 'from', sw ? x.to : x.from);
            setReadOnField(x.e, 'to', sw ? x.from : x.to);
        });
        // 3: この版の外での変更（x・y を持つ端だけ）
        R = lineResolver(c, { visibleOnly: true });
        // spec 20261211-1925-canvas-line-bend-points: 古い版での変更で曲がり点を直す線（rawBends — pointsEnds）は、その線の端が決まってから・その線の
        // 形で後ろの線の端を決める前に直す（相手の線を持たない線は先に。持つ線は相手の線が先の順 — settleInOrder の after）
        var bendOf = null;
        if (rawBends && rawBends.length) {
            bendOf = Object.create(null);
            rawBends.forEach(function (x) { bendOf[String(x.e.id)] = x; });
            rawBends.forEach(function (x) {
                if (R.target(x.e, 'from') || R.target(x.e, 'to')) { return; }
                var fixed = bendPointsForEnds(R, x.e, x.saved);
                if (fixed) { x.e.points = fixed; }
            });
        }
        settleInOrder(R, function (e, w, tg, o) {
            var s = savedOnPoint(e[w + 'On']), p = pointValue(e[w + 'Point']);
            var g = s && p ? R.shape(String(tg.id)) : null;
            if (!g) { return undefined; }
            var tab = shapeTable(g);
            if (!nearPt(p, s)) {
                var q = tableNearest(tab, p.x, p.y);
                return q.dist <= LINE_STAY_PX ? q.t : { detach: true };
            }
            return nearPt(tablePointAt(tab, o.t), p) ? undefined : tableNearest(tab, p.x, p.y).t;
        }, bendOf ? function (e) {
            var x = bendOf[String(e.id)];
            if (!x || x.e !== e) { return; }
            var fixed = bendPointsForEnds(R, e, x.saved);
            if (fixed) { e.points = fixed; }
        } : null);
        c.edges.forEach(function (e) { stripSavedOnPoint(e, 'from'); stripSavedOnPoint(e, 'to'); });
        // 4: 点の無い付いた端（手で書いた中身など）— 鎖の相手も点が無いかもしれないので、捨てる線が無くなるまで
        for (var guard = 0; guard < 50; guard++) {
            R = lineResolver(c, { visibleOnly: true });
            var dropped = false;
            c.edges = c.edges.filter(function (e) {
                var ok = ['from', 'to'].every(function (w) {
                    if (endIdOf(e[w]) !== '' || pointValue(e[w + 'Point'])) { return true; }
                    var tg = R.target(e, w), at = tg ? R.pointOn(tg, onValue(e[w + 'On']).t) : null;
                    if (!at) { return false; }
                    e[w + 'Point'] = { x: roundPos(at.x), y: roundPos(at.y) };
                    return true;
                });
                if (!ok) { dropped = true; }
                return ok;
            });
            if (!dropped) { break; }
        }
        refreshLinePoints(c, lineResolver(c, { visibleOnly: true }));
    }

    /** 読んだ線の which の端のつながりの欄を書く（item に付いた端は書かない — 古いつながり。形の違う値も残す — 点として描く） */
    function setReadOnField(e, which, v) {
        var o = endIdOf(e[which]) !== '' ? undefined : onFieldValue(v, true);
        if (o === undefined) { delete e[which + 'On']; } else { e[which + 'On'] = o; }
    }

    /** 線 e の which の端の知っている形のつながりから、書いたときの点（x・y — savedOnPoint）を外す（中身のモデルには持たない） */
    function stripSavedOnPoint(e, which) {
        var o = e ? e[which + 'On'] : null;
        if (onValue(o)) { delete o.x; delete o.y; }
    }

    /**
     * 書き出す線 e の which の端のつながり（相手の線に付いている端だけ — serializeCanvas）: edge・t の後ろに、書いたときの点（x・y = 今の
     * fromPoint / toPoint — D1 の 2026-12-11 改め。読むときに古い版の変更を見分ける）、その後ろにこの版が知らない欄。元の欄は変えない
     */
    function savedOnField(e, which) {
        var on = e[which + 'On'], p = pointValue(e[which + 'Point']), o = onValue(on);
        if (!o || !p) { return on; }
        var out = { edge: on.edge, t: on.t, x: p.x, y: p.y };
        Object.keys(on).forEach(function (k) { if (!(k in out) && k !== '__proto__') { out[k] = clone(on[k]); } });
        return out;
    }

    /**
     * 線に付いた端の今の位置（相手の線に付いている端だけ — { 線の id: { from?: { x, y }, to?: … } }）。消す・反対にする操作の前にとる
     * （D5: 消した線に付いていた端はその場の点に）
     */
    function onEndPositions(doc) {
        var out = Object.create(null);
        if (!hasOnFields(doc)) { return out; }
        var R = lineResolver(doc, { visibleOnly: true });
        R.all.forEach(function (e) {
            if (!e || typeof e !== 'object') { return; }
            ['from', 'to'].forEach(function (w) {
                var tg = R.target(e, w), at = tg ? R.pointOn(tg, onValue(e[w + 'On']).t) : null;
                if (at) { (out[String(e.id)] || (out[String(e.id)] = {}))[w] = { x: at.x, y: at.y }; }
            });
        });
        return out;
    }

    /**
     * D5: 消した線（removed — 線の id → true）に付いていた端を、その場の点にする（pos = onEndPositions — 消す前の位置。無ければ読んだ点のまま）。
     * つながりの欄を消す（次からは点の端 — 今までの点の端と同じ）。点にした端の数を返す（点がどこにも無い端はつながりの欄を残す — 読み直すと
     * 端の無い線として捨てる: normalizeCanvas）
     */
    function detachEndsFrom(canvas, removed, pos) {
        var n = 0;
        canvas.edges.forEach(function (e) {
            if (!e || typeof e !== 'object') { return; }
            ['from', 'to'].forEach(function (w) {
                if (endIdOf(e[w]) !== '') { return; }
                var o = onValue(e[w + 'On']);
                if (!o || !removed[o.edge]) { return; }
                var p = pos && pos[String(e.id)] ? pos[String(e.id)][w] : null;
                if (p) { writeEndPoint(e, w, p.x, p.y); }
                if (!pointValue(e[w + 'Point'])) { return; }
                delete e[w + 'On'];
                n++;
            });
        });
        return n;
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

    // ── 曲がり点（spec 20261211-1925-canvas-line-bend-points）──
    //   D1: 線の points（曲がり点の world 座標の並び — 始点の側から）と manual: true（手動）。手動の線は点を通る形: 直線 = 端と点を結ぶ折れ線・
    //   曲線 = 点をなめらかに通る曲線（区間ごとの 3 次ベジェ — kind 'spline'。両端の向きは自動の曲線と同じ出口 portOf・点では 2 階微分まで
    //   つながる）・直角の線 = 点（手で決めた角）を直角に通り、端と最初 / 最後の点の間は直角でつなぎ直す（D4）。点の無い手動の線と自動の線は
    //   今の形（1px も変わらない — 自動の線の points は覚えておくだけ）。
    //   D2: 手動にしたとき覚えた点が無ければ今の自動の形から点を作る（直角 = 今の角・曲線 = 曲線の上の点 1 つ — その点で割った自動の曲線と
    //   同じ形になる所: curveSplitParam・直線 = 点なし — setEdgeManual）。
    //   D4: 1 回の操作の前後で、両端が同じだけ動いたら点も一緒に・片方の端だけなら点はその場（captureBends / settleBendOf — 線に付く端の
    //   決め直しと同じ口 captureLineEnds / settleLineEnds。線ごとに、その線の端が決まってから — 相手の線が先の順）。古い版（点を知らない — 端だけを
    //   動かす・反対にする）での変更は、書き出しが足す pointsEnds（書いたときの両端と点の指紋 — ファイル・中のクリップボードの断片の中だけ）で
    //   読む・貼るときに直す（bendPointsForEnds）

    /** 描く曲がり点の上限（これより多い手動の線は自動の形で描く — 欄は残す。ふつうの図で届かない数） */
    var MAX_BEND_POINTS = 2000;
    /** 手動の曲線の両端の制御点の長さの下限（端の区間の半分まで — 点が端から遠い・両端が近いときも、端の向きから急に曲がらない） */
    var BEND_HANDLE_MIN = CURVE_HANDLE_MIN / 2;
    /** D2: 自動の曲線を手動にするときに点を探す所（曲線の媒介変数 — 端の近くは細かく: curveBendPoint） */
    var CURVE_BEND_GRID = [0.02, 0.04, 0.06, 0.08, 0.11, 0.15, 0.2, 0.25, 0.3, 0.35, 0.4, 0.45, 0.5, 0.55, 0.6, 0.65, 0.7, 0.75, 0.8, 0.85, 0.89, 0.92, 0.94, 0.96, 0.98];

    /** points の知っている形（{ x, y } の並び — x・y が数）なら x・y だけの写し、違う形なら null */
    function bendPointsValue(v) {
        if (!Array.isArray(v)) { return null; }
        var out = [];
        for (var i = 0; i < v.length; i++) {
            var p = pointValue(v[i]);
            if (!p) { return null; }
            out.push(p);
        }
        return out;
    }

    /**
     * points の欄に書く値: 知っている形は点ごとに x・y を数にした写し（点のこの版が知らない欄は残す）。空の並び（既定 — 点なし）は書かない
     * （undefined）。違う形は keepUnknown（読み・貼り付け）のときだけそのまま残す（自動で描く — D1）
     */
    function bendPointsFieldValue(v, keepUnknown) {
        var pts = bendPointsValue(v);
        if (pts) {
            if (!pts.length) { return undefined; }
            return v.map(function (p, i) { var o = clone(p); o.x = pts[i].x; o.y = pts[i].y; return o; });
        }
        return keepUnknown && v !== undefined && v !== null && v !== '' ? clone(v) : undefined;
    }

    /** manual の欄に書く値: true だけ（false・無い = 自動 — 書かない）。知らない値は keepUnknown のときだけ残す（自動で描く） */
    function manualFieldValue(v, keepUnknown) {
        if (v === true) { return true; }
        if (v === undefined || v === null || v === false) { return undefined; }
        return keepUnknown ? clone(v) : undefined;
    }

    /**
     * 手動の線の描く曲がり点（manual が true の線の points — 無い = 点なし []）。自動の線・points の形が違う・MAX_BEND_POINTS より多い線は
     * null（自動の形で描く）
     */
    function drawnBendPoints(e) {
        if (!e || typeof e !== 'object' || e.manual !== true) { return null; }
        if (e.points === undefined || e.points === null) { return []; }
        var pts = bendPointsValue(e.points);
        return pts && pts.length <= MAX_BEND_POINTS ? pts : null;
    }

    /** 手動の線か（曲がり点の丸を出す線 — manual が true で points が知っている形） */
    function isManualEdge(e) { return !!drawnBendPoints(e); }

    /** 曲がり点を持つ線がこの中身にあるか（無ければ曲がり点の決め直しをしない — 今までと同じ速さ） */
    function hasBendFields(doc) {
        var edges = (doc && Array.isArray(doc.edges)) ? doc.edges : [];
        for (var i = 0; i < edges.length; i++) {
            var e = edges[i];
            if (e && typeof e === 'object' && Array.isArray(e.points) && e.points.length) { return true; }
        }
        return false;
    }

    /** points を (dx, dy) ずらした写し（小数 6 桁 — 点のこの版が知らない欄は残す）。違う形は写しをそのまま返す（残すだけ） */
    function shiftedBendPoints(v, dx, dy) {
        var pts = bendPointsValue(v);
        if (!pts || !pts.length) { return v === undefined ? v : clone(v); }
        dx = num(dx, 0); dy = num(dy, 0);
        if (!dx && !dy) { return clone(v); }
        return v.map(function (p, i) { var o = clone(p); o.x = roundPos(pts[i].x + dx); o.y = roundPos(pts[i].y + dy); return o; });
    }

    /**
     * 手動の線の形（曲がり点が 1 つ以上 — 点の無い手動の線は自動の形: edgeShape）。A, B = edgeEnd の端。lane・loIsA = 束の中の位置
     * （edgeShape と同じ — 直角の線・曲線は、付く位置の無い端を自動の束と同じだけ辺に沿ってずらす: 束の線を手動にしても端が動かない・
     * 重ならない。直線は端を隣の点へ向けて切るのでずらさない）
     */
    function manualShape(route, A, B, pts, lane, loIsA) {
        var off = lane ? lane * EDGE_LANE_STEP * (loIsA ? 1 : -1) : 0;
        if (route === 'elbow') { return manualElbowShape(A, B, pts, off); }
        if (route === 'curve') { return manualCurveShape(A, B, pts, off); }
        return polyGeo([manualEndPoint(A, pts[0])].concat(pts.map(function (p) { return { x: p.x, y: p.y }; }), [manualEndPoint(B, pts[pts.length - 1])]));
    }

    /** 手動の直線の端: 付く位置の無い item の端は隣の点へ向かう線を箱の縁で切った所、ほか（付く位置・生存線・点・線に付く端）はその点 */
    function manualEndPoint(end, toward) {
        return end.item && !end.anchor ? clipEnd(end, toward.x, toward.y) : endRef(end);
    }

    /** 点の並びの形（kind 'poly' — 真ん中は長さの真ん中。斜めの区間も長さで） */
    function polyGeo(path) {
        var m = pathMidpoint(path), last = path[path.length - 1];
        return { kind: 'poly', pts: path, x1: path[0].x, y1: path[0].y, x2: last.x, y2: last.y, cx: m.x, cy: m.y, curved: false, mx: m.x, my: m.y };
    }

    /** 折れ線（斜めの区間も）の長さの真ん中の点 */
    function pathMidpoint(pts) {
        var total = 0, i;
        for (i = 0; i + 1 < pts.length; i++) { total += Math.sqrt(sq(pts[i + 1].x - pts[i].x) + sq(pts[i + 1].y - pts[i].y)); }
        var half = total / 2;
        for (i = 0; i + 1 < pts.length; i++) {
            var p = pts[i], q = pts[i + 1], seg = Math.sqrt(sq(q.x - p.x) + sq(q.y - p.y));
            if (half <= seg && seg > 0) { var k = half / seg; return { x: p.x + (q.x - p.x) * k, y: p.y + (q.y - p.y) * k }; }
            half -= seg;
        }
        return { x: pts[0].x, y: pts[0].y };
    }

    /**
     * 手動の曲線（D1）: 端・曲がり点・端をなめらかに通る 3 次ベジェの並び（kind 'spline' — segs）。区間の長さ（弦）を媒介変数にした 3 次の
     * スプライン（点で 2 階微分までつながる — 中の点の向きは 3 重対角の式で決める）。両端の向きは自動の曲線と同じ出口（manualCurvePort —
     * もう片方の端へ向けた portOf。隣の点が出口の後ろなら隣の点へ向けた出口）。両端の制御点の長さは、自動の曲線の長さ（端どうしの長さの 4 割を
     * CURVE_HANDLE_MIN〜MAX に。束の線は自動の束と同じだけ傾ける）を、端の区間の長さの全体（区間の長さの和）に対する割合で分けた長さ
     * （BEND_HANDLE_MIN 以上・区間の半分まで）— 自動の曲線の上の点 1 つで割った形と同じか近い（D2: 手動にしても見た目が変わらない — 左右が同じ
     * 形ならぴったり・ほかは curveBendPoint が探した点で数 px 以内）。真ん中（ラベル）は媒介変数（区間の長さの和）の真ん中 — 自動の曲線を
     * ぴったり割った形なら自動の曲線のラベルと同じ所
     * 2026-12-11 レビュー: 前は出口を隣の点へ向けて選び直し・制御点を区間ごとの長さで決めていたので、手動にすると形が跳んだ（束・点の端で
     * 100px を超える・付く位置の線で 27px）
     */
    function manualCurveShape(A, B, pts, off) {
        var sp0 = manualCurvePort(A, B, pts[0]), ep0 = manualCurvePort(B, A, pts[pts.length - 1]);
        var sp = lanePort(sp0, !A.anchor, off, true), ep = lanePort(ep0, !B.anchor, off, false);
        var nodes = [{ x: sp.x, y: sp.y }].concat(pts.map(function (p) { return { x: p.x, y: p.y }; }), [{ x: ep.x, y: ep.y }]);
        var n = nodes.length - 1, h = [], total = 0, i;
        for (i = 0; i < n; i++) { h.push(Math.max(1e-9, Math.sqrt(sq(nodes[i + 1].x - nodes[i].x) + sq(nodes[i + 1].y - nodes[i].y)))); total += h[i]; }
        // 両端の制御点: 自動の曲線（curveShape）と同じ向き・長さ（端どうしの長さの 4 割を範囲に。束の線は自動の束と同じだけ傾ける — curveBundleTilt）を、
        // 端の区間の長さの全体に対する割合で縮めたもの（BEND_HANDLE_MIN 以上・区間の半分まで）
        var k = Math.min(CURVE_HANDLE_MAX, Math.max(CURVE_HANDLE_MIN, 0.4 * Math.sqrt(sq(ep0.x - sp0.x) + sq(ep0.y - sp0.y))));
        var w = curveBundleTilt(sp0, ep0, sp, ep, k, off);
        var handle = function (vx, vy, len) {
            var l = Math.sqrt(vx * vx + vy * vy), want = Math.min(0.5 * len, Math.max(Math.min(BEND_HANDLE_MIN, 0.5 * len), l * len / total));
            return l > 1e-9 ? { x: vx * want / l, y: vy * want / l } : { x: 0, y: 0 };
        };
        var vs = handle(curveDx(sp0) * k + w.x, curveDy(sp0) * k + w.y, h[0]), ve = handle(curveDx(ep0) * k + w.x, curveDy(ep0) * k + w.y, h[n - 1]);
        // 端の微分（媒介変数 = 区間の長さ — 制御点 = 端 + 微分 × 長さ / 3）
        var m = [];
        m[0] = { x: vs.x * 3 / h[0], y: vs.y * 3 / h[0] };
        m[n] = { x: -ve.x * 3 / h[n - 1], y: -ve.y * 3 / h[n - 1] };
        if (n >= 2) { solveSplineTangents(nodes, h, m); }
        var segs = [];
        for (i = 0; i < n; i++) {
            var a = nodes[i], b = nodes[i + 1], f = h[i] / 3;
            segs.push({ x1: a.x, y1: a.y, c1x: a.x + m[i].x * f, c1y: a.y + m[i].y * f, c2x: b.x - m[i + 1].x * f, c2y: b.y - m[i + 1].y * f, x2: b.x, y2: b.y });
        }
        var g = { kind: 'spline', segs: segs, x1: nodes[0].x, y1: nodes[0].y, x2: ep.x, y2: ep.y, curved: true };
        // 真ん中: 媒介変数（区間の長さの和）の真ん中の区間とその中の所
        var half = total / 2, j = 0;
        while (j < n - 1 && half > h[j]) { half -= h[j]; j++; }
        var mid = cubicPoint(segs[j], Math.min(1, Math.max(0, half / h[j])));
        g.mx = g.cx = mid.x;
        g.my = g.cy = mid.y;
        return g;
    }

    /**
     * 手動の曲線の端 end の出口（D1: 自動の曲線と同じ出口 — もう片方の端 other の基準の点へ向けた portOf）。隣の点 adj がその出口の後ろ（出口の
     * 向きと逆の側 — 箱の中・反対の側）にあるときだけ、隣の点へ向けた出口（手で後ろへ引いた点には、その点の側から出る）
     */
    function manualCurvePort(end, other, adj) {
        var p = portOf(end, endRef(other));
        return (adj.x - p.x) * p.dx + (adj.y - p.y) * p.dy < 0 ? portOf(end, adj) : p;
    }

    /**
     * 束の曲線（off ≠ 0 — 符号つき: manualShape）の両端の制御点に足す傾き（自動の束の曲線 curveShape の w と同じ式 — 真ん中を真ん中の接線の右手へ
     * off ずらすぶんから、端を辺に沿ってずらしたぶん（lanePort の sp − sp0・ep − ep0）を引いたもの）。手動の束の線も自動の束と同じだけ端で開く
     * （手動にしても形が跳ばない・重ならない）。束でなければ 0
     */
    function curveBundleTilt(sp0, ep0, sp, ep, k, off) {
        if (!off) { return { x: 0, y: 0 }; }
        var tx = (ep0.x - sp0.x) + ((ep0.x + ep0.dx * k) - (sp0.x + sp0.dx * k)), ty = (ep0.y - sp0.y) + ((ep0.y + ep0.dy * k) - (sp0.y + sp0.dy * k));
        var tl = Math.sqrt(tx * tx + ty * ty), nm = tl > 1e-9 ? { x: -ty / tl, y: tx / tl } : { x: -sp0.dy, y: sp0.dx };
        var sx = (sp.x - sp0.x) + (ep.x - ep0.x), sy = (sp.y - sp0.y) + (ep.y - ep0.y);
        return { x: (off * nm.x - sx / 2) / 0.75, y: (off * nm.y - sy / 2) / 0.75 };
    }

    /**
     * D2: 自動の曲線 g（線 e の今の形 — 3 次 / 2 次ベジェ）を手動にするときの点 1 つ: 曲線の上の点のうち、そこを通る手動の曲線
     * （manualCurveShape — 弦の長さを媒介変数にしたスプライン）が g といちばん近い所。まず curveSplitParam の所（左右が同じ形・多くの曲線は
     * ここでぴったり同じ）、離れていれば曲線の上を探す（CURVE_BEND_GRID の 25 か所 + 黄金分割で詰める — 近さは 2 つの形の両方向の離れの最大:
     * pathGap）。2026-12-11 レビュー: 媒介変数の真ん中の点では、付く位置から外へ回り込む曲線などで最大 27px 離れた（区間の媒介変数の幅を
     * そろえれば点 1 つでぴったりになるが、点の間の長さが違う手動の曲線が大きくふくらむ・輪になるので採らない — 探した所で数 px 以内）
     */
    function curveBendPoint(R, e, g) {
        var A = edgeEnd(R, e, 'from'), B = edgeEnd(R, e, 'to');
        var t0 = curveSplitParam(g);
        if (!A || !B) { return curvePoint(g, t0); }
        var both = !!(A.item && B.item), lane = both ? (R.lanes()[String(e.id)] || 0) : 0;
        var off = lane ? lane * EDGE_LANE_STEP * (String(A.item.id) <= String(B.item.id) ? 1 : -1) : 0;
        // 近さ = 2 つの形の離れ（両方向 — 細かくなぞった折れ線への近さの最大。同じ形なら折れ線の弦の分だけ: 0.2px 未満）
        var fine = edgePathPoints(g, 96), coarse = edgePathPoints(g, 12);
        var gapAt = function (t) {
            var m = manualCurveShape(A, B, [curvePoint(g, t)], off);
            return Math.max(pathGap(splinePathPoints(m, 24), fine), pathGap(coarse, splinePathPoints(m, 48)));
        };
        var bestT = t0, best = gapAt(t0);
        if (best > 0.2) {
            // 探す所: 端の近くは細かく（外へ回り込む曲線は端の近くの点がいちばん近いことが多い）
            var grid = CURVE_BEND_GRID, gi = -1;
            for (var n = 0; n < grid.length; n++) { var dn = gapAt(grid[n]); if (dn < best) { best = dn; bestT = grid[n]; gi = n; } }
            // 詰める（いちばん近かった所の前後の探す所の間を黄金分割で）
            var lo = gi > 0 ? grid[gi - 1] : Math.max(0.005, bestT - 0.02), hi = gi >= 0 && gi + 1 < grid.length ? grid[gi + 1] : Math.min(0.995, bestT + 0.02), r = 0.6180339887498949;
            var c = hi - r * (hi - lo), d2 = lo + r * (hi - lo), fc = gapAt(c), fd = gapAt(d2);
            for (var k = 0; k < 10; k++) {
                if (fc < fd) { hi = d2; d2 = c; fd = fc; c = hi - r * (hi - lo); fc = gapAt(c); } else { lo = c; c = d2; fc = fd; d2 = lo + r * (hi - lo); fd = gapAt(d2); }
            }
            if (fc < best) { best = fc; bestT = c; }
            if (fd < best) { best = fd; bestT = d2; }
        }
        return curvePoint(g, bestT);
    }

    /**
     * 点の並び P（形をなぞった点 — 始まりから順に）の、折れ線 Q（同じ向きになぞった点）への近さの最大（world px）。どちらも同じ端から同じ端へ
     * 進むので、近い区間は前の点の近い区間のあたりだけを見る（点の数 × 数区間）
     */
    function pathGap(P, Q) {
        var mx = 0, j = 0, last = Q.length - 2;
        if (last < 0) { return Infinity; }
        for (var i = 0; i < P.length; i++) {
            var p = P[i], bd = Infinity, bj = j, lo = Math.max(0, j - 8), hi = Math.min(last, j + 24);
            for (var s = lo; s <= hi; s++) {
                var a = Q[s], b = Q[s + 1], dx = b.x - a.x, dy = b.y - a.y, l2 = dx * dx + dy * dy;
                var f = l2 > 0 ? ((p.x - a.x) * dx + (p.y - a.y) * dy) / l2 : 0;
                f = f < 0 ? 0 : (f > 1 ? 1 : f);
                var d = sq(p.x - a.x - dx * f) + sq(p.y - a.y - dy * f);
                if (d < bd) { bd = d; bj = s; }
            }
            j = bj;
            if (bd > mx) { mx = bd; }
        }
        return Math.sqrt(mx);
    }

    /**
     * 自動の曲線（g — 3 次 / 2 次ベジェ）の上の、その点までの弦の長さと残りの弦の長さの比が媒介変数 t と同じ所（t = |C(t) − 始点| /
     * (|C(t) − 始点| + |終点 − C(t)|) の 0 と 1 のほかの解のうち真ん中にいちばん近いもの — 左右が同じ形なら 0.5）。弦の長さを媒介変数にした
     * 手動の曲線（manualCurveShape）は、この点で割った自動の曲線とぴったり同じになる（端の向きが自動と同じとき）。解が無ければ 0.5
     */
    function curveSplitParam(g) {
        var f = function (t) {
            var p = curvePoint(g, t), a = Math.sqrt(sq(p.x - g.x1) + sq(p.y - g.y1)), b = Math.sqrt(sq(g.x2 - p.x) + sq(g.y2 - p.y));
            return a + b > 1e-9 ? a / (a + b) - t : 0;
        };
        var N = 64, best = 0.5, bestGap = Infinity, pt = 1 / N, pf = f(pt);
        var take = function (t) { if (Math.abs(t - 0.5) < bestGap) { bestGap = Math.abs(t - 0.5); best = t; } };
        if (pf === 0) { take(pt); }
        for (var i = 2; i < N; i++) {
            var t = i / N, ft = f(t);
            if (ft === 0) { take(t); }
            else if (pf !== 0 && (pf < 0) !== (ft < 0)) {
                var lo = pt, hi = t, flo = pf;
                for (var k = 0; k < 60; k++) {
                    var mid = (lo + hi) / 2, fm = f(mid);
                    if (fm === 0) { lo = hi = mid; break; }
                    if ((fm < 0) === (flo < 0)) { lo = mid; flo = fm; } else { hi = mid; }
                }
                take((lo + hi) / 2);
            }
            pt = t;
            pf = ft;
        }
        return best;
    }

    /**
     * 中の点の微分（m[1]〜m[n-1]）を求める（m[0]・m[n] は端の向き — 与える）。点 i で 2 階微分が等しい式
     * h[i]·m[i-1] + 2(h[i-1]+h[i])·m[i] + h[i-1]·m[i+1] = 3(h[i]·(N[i]-N[i-1])/h[i-1] + h[i-1]·(N[i+1]-N[i])/h[i]) を 3 重対角のまま解く
     * （対角が優位 — ピボットなしで安定。点の数だけの 1 回の往復）
     */
    function solveSplineTangents(N, h, m) {
        var n = N.length - 1, k = n - 1, cp = [], px = [], py = [], j;
        for (j = 0; j < k; j++) {
            var i = j + 1, a = h[i], b = 2 * (h[i - 1] + h[i]), c = h[i - 1];
            var rx = 3 * (h[i] * (N[i].x - N[i - 1].x) / h[i - 1] + h[i - 1] * (N[i + 1].x - N[i].x) / h[i]);
            var ry = 3 * (h[i] * (N[i].y - N[i - 1].y) / h[i - 1] + h[i - 1] * (N[i + 1].y - N[i].y) / h[i]);
            if (j === 0) { rx -= a * m[0].x; ry -= a * m[0].y; }
            if (j === k - 1) { rx -= c * m[n].x; ry -= c * m[n].y; }
            var den = j === 0 ? b : b - a * cp[j - 1];
            cp.push(c / den);
            px.push((rx - (j === 0 ? 0 : a * px[j - 1])) / den);
            py.push((ry - (j === 0 ? 0 : a * py[j - 1])) / den);
        }
        for (j = k - 1; j >= 0; j--) {
            var last = j === k - 1;
            m[j + 1] = { x: px[j] - (last ? 0 : cp[j] * m[j + 2].x), y: py[j] - (last ? 0 : cp[j] * m[j + 2].y) };
        }
    }

    /** 手動の曲線の媒介変数 u（全体で 0〜1 — 区間ごとに同じ幅）の区間と、その中の媒介変数 */
    function splineAt(g, u) {
        var ns = g.segs.length, f = clamp01(num(u, 0)) * ns, i = Math.min(ns - 1, Math.floor(f));
        return { s: g.segs[i], t: f - i };
    }

    /** 3 次ベジェの区間 s（{ x1, y1, c1x, c1y, c2x, c2y, x2, y2 }）の点・接線（微分） */
    function cubicPoint(s, t) {
        var v = 1 - t;
        return {
            x: v * v * v * s.x1 + 3 * v * v * t * s.c1x + 3 * v * t * t * s.c2x + t * t * t * s.x2,
            y: v * v * v * s.y1 + 3 * v * v * t * s.c1y + 3 * v * t * t * s.c2y + t * t * t * s.y2
        };
    }

    function cubicTangent(s, t) {
        var v = 1 - t;
        return {
            x: 3 * v * v * (s.c1x - s.x1) + 6 * v * t * (s.c2x - s.c1x) + 3 * t * t * (s.x2 - s.c2x),
            y: 3 * v * v * (s.c1y - s.y1) + 6 * v * t * (s.c2y - s.c1y) + 3 * t * t * (s.y2 - s.c2y)
        };
    }

    /** 手動の曲線をなぞる点（区間ごとに分ける — 全体でおよそ segments 個・区間ごとに 2 つ以上） */
    function splinePathPoints(geo, segments) {
        var ns = geo.segs.length, per = Math.max(2, Math.ceil(Math.max(2, segments || 16) / ns)), out = [];
        geo.segs.forEach(function (s, i) {
            for (var k = i ? 1 : 0; k <= per; k++) { out.push(cubicPoint(s, k / per)); }
        });
        return out;
    }

    /**
     * 手動の直角の線（D1 / D4）: 端の出口（manualElbowPort — 自動の折れ線と同じ出口から最初 / 最後の角へそのまま結べればその出口、結べなければ
     * 角の向きの辺）から角（曲がり点）を順に直角に通る点の並び。端と最初 / 最後の角が出口の向きの上・出口の辺に沿った所にそろっていれば
     * そのまま、ずれていれば（端だけが動いた — D4）直角につなぎ直す（自動の折れ線と同じ選び方 — elbowRoutePts。角の側は次の区間と逆向きに
     * 入らない・前の区間と逆向きに出ない）。角どうしがずれていれば（手で書いた中身）来た向きと直角に曲がる 1 つの角を足す。同じ点の続き・
     * まっすぐ並んだ点は描かない（simplifyPolyline — 丸めずに）
     */
    function manualElbowShape(A, B, pts, off) {
        var first = pts[0], last = pts[pts.length - 1];
        var sp = manualElbowPort(A, B, first, off, true), ep = manualElbowPort(B, A, last, off, false);
        var path = [{ x: sp.x, y: sp.y }], i;
        if (onPortRay(sp, first) || alongPortSide(sp, first)) { path.push({ x: first.x, y: first.y }); }
        else {
            var lead = axisDir(first, pts.length > 1 ? pts[1] : ep);
            var r1 = elbowRoutePts(sp, pointPort(first, { dx: -lead.dx, dy: -lead.dy }));
            for (i = 1; i < r1.length; i++) { path.push(r1[i]); }
        }
        for (i = 1; i < pts.length; i++) { joinCorner(path, pts[i], sp); }
        if (onPortRay(ep, last) || alongPortSide(ep, last)) { path.push({ x: ep.x, y: ep.y }); }
        else {
            var r2 = elbowRoutePts(pointPort(last, pathHeading(path, sp)), ep);
            for (i = 1; i < r2.length; i++) { path.push(r2[i]); }
        }
        var simple = simplifyPolyline(path);
        if (simple.length < 2) { simple = [{ x: sp.x, y: sp.y }, { x: ep.x, y: ep.y }]; }
        return polyGeo(simple);
    }

    /**
     * 手動の直角の線の端 end の出口（束のずらしも — lanePort）: 自動の折れ線と同じ出口（もう片方の端 other の基準の点へ向けた portOf）から角
     * corner へそのまま結べる（角が出口の向きの上か、出口の辺に沿った所 — 自動の折れ線を手動にしたときの角はいつもこれ）ならその出口、
     * 結べなければ角へ向けた出口（手で動かした角 — つなぎ直す）。2026-12-11 レビュー: 前はいつも角へ向けた出口で、図形が近いと自動の
     * 折れ線（辺に沿って出る）を手動にしたときに別の辺から出直していた
     */
    function manualElbowPort(end, other, corner, off, isStart) {
        var p = lanePort(portOf(end, endRef(other)), !end.anchor, off, isStart);
        if (onPortRay(p, corner) || alongPortSide(p, corner)) { return p; }
        return lanePort(portOf(end, corner), !end.anchor, off, isStart);
    }

    /** 角 P が出口 pt の辺に沿った所（辺の線の上 — 出口から辺に沿って結んでも箱の中を通らない）か。箱の無い出口（点の端・生存線）は false */
    function alongPortSide(pt, P) {
        if (!pt.box) { return false; }
        return pt.dx !== 0 ? Math.abs(P.x - pt.x) <= 1e-6 : Math.abs(P.y - pt.y) <= 1e-6;
    }

    /**
     * 束の線（off ≠ 0 — manualShape）の出口を、自動の束と同じく辺に沿って off ずらした出口（付く位置の無い端で、ずらしても辺の上に残るとき
     * だけ — slidesOnSide。始点は出ていく向きの右手・終点は入ってくる向きの右手 — curveShape・offsetElbow と同じ）。ずらさなければ pt のまま
     */
    function lanePort(pt, can, off, isStart) {
        if (!off || !can || !pt.box) { return pt; }
        var n = isStart ? { nx: -pt.dy, ny: pt.dx } : { nx: pt.dy, ny: -pt.dx };
        if (!slidesOnSide(pt, { x: pt.x, y: pt.y }, n, off)) { return pt; }
        return { x: pt.x + n.nx * off, y: pt.y + n.ny * off, dx: pt.dx, dy: pt.dy, ox: pt.ox + n.nx * off, oy: pt.oy + n.ny * off, box: pt.box };
    }

    /** 点 P が出口 pt の向き（dx, dy）の上（前 — 出口の点を含む）にそろっているか */
    function onPortRay(pt, P) {
        var vx = P.x - pt.x, vy = P.y - pt.y;
        if (pt.dx !== 0) { return Math.abs(vy) <= 1e-6 && vx * pt.dx >= -1e-6; }
        return Math.abs(vx) <= 1e-6 && vy * pt.dy >= -1e-6;
    }

    /** 角 P を出口の形にしたもの（向き d — 足はなし・箱なし）— elbowRoutePts で角へつなぐ・角から出る */
    function pointPort(P, d) { return { x: P.x, y: P.y, dx: d.dx, dy: d.dy, ox: P.x, oy: P.y, box: null }; }

    /** P から Q への横か縦（大きいほう）の向き（同じ点なら右） */
    function axisDir(P, Q) {
        var vx = Q.x - P.x, vy = Q.y - P.y;
        if (Math.abs(vx) >= Math.abs(vy)) { return { dx: vx < 0 ? -1 : 1, dy: 0 }; }
        return { dx: 0, dy: vy < 0 ? -1 : 1 };
    }

    /** 点の並びの最後の区間の向き（長さ 0 の区間は飛ばす。無ければ出口 sp の向き） */
    function pathHeading(path, sp) {
        for (var i = path.length - 1; i > 0; i--) {
            var a = path[i - 1], b = path[i];
            if (Math.abs(b.x - a.x) > 1e-9 || Math.abs(b.y - a.y) > 1e-9) { return axisDir(a, b); }
        }
        return { dx: sp.dx, dy: sp.dy };
    }

    /** 角 C を並びに足す（前の点とずれていれば、来た向きと直角に曲がる角を 1 つ挟む） */
    function joinCorner(path, C, sp) {
        var P = path[path.length - 1];
        if (Math.abs(P.x - C.x) > 1e-6 && Math.abs(P.y - C.y) > 1e-6) {
            var hd = pathHeading(path, sp);
            path.push(hd.dx !== 0 ? { x: P.x, y: C.y } : { x: C.x, y: P.y });
        }
        path.push({ x: C.x, y: C.y });
    }

    /**
     * D2: 手動にしたとき覚えた点が無い線の、今の自動の形（描いている形 — 束のずらしも）から作る曲がり点: 直角の線 = 今の角（端を除く折れ目）・
     * 曲線 = 曲線の上の点 1 つ（curveBendPoint — そこを通る手動の曲線がいちばん近い所。左右が同じ形なら真ん中でぴったり同じ）・直線 = 点なし
     * （点の無い手動の線は自動の形 — 見た目は変わらない）
     */
    function autoBendPoints(R, e) {
        var g = R.edgeById[String(e.id)] === e ? R.shape(e.id) : edgeShape(R, e, 0);
        if (!g) { return []; }
        var route = edgeRoute(e);
        if (route === 'elbow' && g.kind === 'poly') {
            return g.pts.slice(1, -1).map(function (p) { return { x: roundPos(p.x), y: roundPos(p.y) }; });
        }
        if (route === 'curve' && (g.kind === 'cubic' || g.kind === 'quad')) {
            var c = curveBendPoint(R, e, g);
            return [{ x: roundPos(c.x), y: roundPos(c.y) }];
        }
        return [];
    }

    /**
     * 線の形の決め方を変える（D2 — 浮くパネル・右クリックの「形: 自動 / 手動」）。on = true（手動）: 覚えた点（points）があればそれに戻す、
     * 無ければ今の自動の形から作る（autoBendPoints）。on = false（自動）: 手動で描いている線（isManualEdge）の manual を消す（点は覚えたまま —
     * 自動の形で描く。知らない値の manual・形の違う points の線は自動で描いているので変えない — 新しい版の値を消さない）。points が知らない形
     * （新しい版の形）の線は手動にしない（null — 上書きして消さない）。変えた線（変わらなければそのまま）を返す。要る version まで上げる
     */
    function setEdgeManual(canvas, id, on) {
        assertWritable(canvas);
        var e = findEdge(canvas, id);
        if (!e) { return null; }
        return setEdgesManual(canvas, [e.id], on)[0] || null;
    }

    /**
     * 線（ids）をまとめて手動 / 自動にする（setEdgeManual と同じ決まり — 浮くパネル・右クリックで選んだ線全部。1 回の操作）。手動にする線の点は、
     * 変える前の今の形から 1 つの道具で全部求めてから書く（線ごとに道具を作り直さない — 2000 本でも線の数に比例。手動にしてもほかの線の
     * 自動の形・束のずらしは変わらない）。中身の線の並びの順に、線ごとの setEdgeManual の返り値（無い線は入れない）を返す
     */
    function setEdgesManual(canvas, ids, on) {
        assertWritable(canvas);
        var s = toSet(ids), list = canvas.edges.filter(function (e) { return !!e && typeof e === 'object' && !!s[e.id]; });
        var R = null, auto = [];
        if (on) {
            list.forEach(function (e, i) {
                if (drawnBendPoints(e)) { return; }
                var kept = e.points === undefined || e.points === null ? [] : bendPointsValue(e.points);
                if (kept && !kept.length) {
                    if (!R) { R = lineResolver(canvas, { visibleOnly: true }); }
                    auto[i] = autoBendPoints(R, e);
                }
            });
        }
        return list.map(function (e, i) {
            if (!on) {
                if (isManualEdge(e)) { delete e.manual; }
                return e;
            }
            if (drawnBendPoints(e)) { return e; }   // もう手動
            if (e.points !== undefined && e.points !== null) {
                var kept = bendPointsValue(e.points);
                if (!kept || kept.length > MAX_BEND_POINTS) { return null; }
                if (!kept.length) { delete e.points; }
            }
            if (e.points === undefined || e.points === null) {
                var pts = auto[i] || [];
                if (pts.length) { e.points = pts; } else { delete e.points; }
            }
            e.manual = true;
            raiseVersion(canvas, edgeVersion(e));
            return e;
        });
    }

    /**
     * 線の曲がり点を points（{ x, y } の並び — 始点の側から）にする（D3 の足す・動かす・消す・「形を元に戻す」= 空の並び — 欄を消す）。
     * 形が違う・MAX_BEND_POINTS より多いなら何も変えずに null。変えた線を返す。要る version まで上げる
     */
    function setEdgePoints(canvas, id, points) {
        assertWritable(canvas);
        var e = findEdge(canvas, id);
        if (!e) { return null; }
        var pts = bendPointsValue(points);
        if (!pts || pts.length > MAX_BEND_POINTS) { return null; }
        // 渡された点の、この版が知らない欄（新しい版が点に足した欄）は残す（x・y は数にそろえる — 2026-12-11 レビュー: 動かした点も、触っていない
        // 点も、知らない欄が消えていた。webview は元の点を写して x・y だけ変えて渡す）
        if (pts.length) { e.points = bendPointsFieldValue(points, false); } else { delete e.points; }
        raiseVersion(canvas, edgeVersion(e));
        return e;
    }

    /**
     * D3: 手動の線を選んだときの丸（webview が描く — geo = 描いている形）。{ elbow, bends: [{ x, y, index }]（曲がり点の白い丸 — 直線・曲線だけ。
     * index = points の位置）, mids: [{ x, y, index, axis? }]（区間の真ん中の青い点 — 直線・曲線は index = 足す所の points の位置、直角の線は
     * index = 描いている形の区間の番号・axis = 'h'（横の区間）| 'v'（縦）— elbowSegmentPoints。len = 区間の端どうしの長さ）}。手動でない線は丸なし
     */
    function edgeBendHandles(geo, e) {
        var out = { elbow: false, bends: [], mids: [] };
        var pts = geo ? drawnBendPoints(e) : null;
        if (!pts) { return out; }
        var i;
        if (edgeRoute(e) === 'elbow') {
            out.elbow = true;
            var gp = geo.kind === 'poly' && Array.isArray(geo.pts) ? geo.pts : [{ x: geo.x1, y: geo.y1 }, { x: geo.x2, y: geo.y2 }];
            for (i = 0; i + 1 < gp.length; i++) {
                var a = gp[i], b = gp[i + 1];
                out.mids.push({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, index: i, axis: Math.abs(a.y - b.y) <= 1e-6 && Math.abs(a.x - b.x) > 1e-9 ? 'h' : 'v', len: dist2(a, b) });
            }
            return out;
        }
        out.bends = pts.map(function (p, j) { return { x: p.x, y: p.y, index: j }; });
        if (!pts.length) { out.mids.push({ x: geo.mx, y: geo.my, index: 0, len: edgeShapeLength(geo) }); return out; }
        if (geo.kind === 'spline') {
            geo.segs.forEach(function (s, j) { var c = cubicPoint(s, 0.5); out.mids.push({ x: c.x, y: c.y, index: j, len: dist2({ x: s.x1, y: s.y1 }, { x: s.x2, y: s.y2 }) }); });
        } else if (geo.kind === 'poly') {
            for (i = 0; i + 1 < geo.pts.length; i++) {
                out.mids.push({ x: (geo.pts[i].x + geo.pts[i + 1].x) / 2, y: (geo.pts[i].y + geo.pts[i + 1].y) / 2, index: i, len: dist2(geo.pts[i], geo.pts[i + 1]) });
            }
        }
        return out;
    }

    /** 2 つの点の間の長さ */
    function dist2(a, b) { return Math.sqrt(sq(b.x - a.x) + sq(b.y - a.y)); }

    /**
     * D3: 直角の線の区間 k（描いている形 pts — 端を含む — の k 番目と k + 1 番目の間）を、区間と直角の向きへ (dx, dy) のうちその向きの分だけ
     * 平行に動かした後の角（曲がり点 — 端を除く）。直角は保ち、隣の区間が伸び縮みする。端に付いた区間は、端から ELBOW_STUB（区間の長さの
     * 半分まで — 両端なら 3 分の 1）出た所に段を足して動かす（端は動かない — 端と動かした区間を直角につなぐ）。区間が無い・区間と直角の向きに
     * 動いていない（区間に沿ってだけ動かした — 形は変わらない。点を焼き込まない・undo を積まない: 2026-12-11 レビュー）なら null
     */
    function elbowSegmentPoints(pts, k, dx, dy) {
        var n = Array.isArray(pts) ? pts.length : 0;
        if (n < 2 || !(k >= 0 && k <= n - 2) || Math.floor(k) !== k) { return null; }
        var a = pts[k], b = pts[k + 1];
        var horiz = Math.abs(a.y - b.y) <= 1e-6 && Math.abs(a.x - b.x) > 1e-9;
        var d = horiz ? { x: 0, y: num(dy, 0) } : { x: num(dx, 0), y: 0 };
        if (!d.x && !d.y) { return null; }
        var len = Math.sqrt(sq(b.x - a.x) + sq(b.y - a.y)), ux = len > 0 ? (b.x - a.x) / len : 0, uy = len > 0 ? (b.y - a.y) / len : 0;
        var stub = Math.min(ELBOW_STUB, len / (n === 2 ? 3 : 2));
        var mv = function (p) { return { x: roundPos(p.x + d.x), y: roundPos(p.y + d.y) }; };
        var out = [], i;
        for (i = 1; i < k; i++) { out.push({ x: pts[i].x, y: pts[i].y }); }
        if (k === 0) {
            var t0 = { x: a.x + ux * stub, y: a.y + uy * stub };
            out.push({ x: roundPos(t0.x), y: roundPos(t0.y) }, mv(t0));
        } else {
            out.push(mv(a));
        }
        if (k + 1 === n - 1) {
            var t1 = { x: b.x - ux * stub, y: b.y - uy * stub };
            out.push(mv(t1), { x: roundPos(t1.x), y: roundPos(t1.y) });
        } else {
            out.push(mv(b));
        }
        for (i = k + 2; i < n - 1; i++) { out.push({ x: pts[i].x, y: pts[i].y }); }
        return out;
    }

    /**
     * D4 の前: 曲がり点を持つ線（自動の線の覚えた点も）の、1 回の操作の前の両端の基準の点と点（settleBends に渡す — captureLineEnds の bends）。
     * { 線の id: { rf, rt, points } }。無ければ null
     */
    function captureBends(doc) {
        if (!hasBendFields(doc)) { return null; }
        var R = lineResolver(doc, { visibleOnly: true }), out = Object.create(null), any = false;
        R.all.forEach(function (e) {
            if (!e || typeof e !== 'object' || e.id === undefined || e.id === null || !Array.isArray(e.points) || !e.points.length) { return; }
            if (R.edgeById[String(e.id)] !== e || !bendPointsValue(e.points)) { return; }
            var A = edgeEnd(R, e, 'from'), B = edgeEnd(R, e, 'to'), rf = A ? endRef(A) : null, rt = B ? endRef(B) : null;
            out[String(e.id)] = { rf: rf ? { x: rf.x, y: rf.y } : null, rt: rt ? { x: rt.x, y: rt.y } : null, points: clone(e.points) };
            any = true;
        });
        return any ? out : null;
    }

    /**
     * D4 の後（線に付く端の無い中身 — settleLineEnds）: base（captureBends）の線の曲がり点を決め直す（settleBendOf — どの線も相手の線を持たない
     * ので並びの順でよい）。変えた線の数を返す
     */
    function settleBends(doc, bends, opts) {
        var R = lineResolver(doc, { visibleOnly: true }), n = 0;
        Object.keys(bends).forEach(function (eid) {
            var e = R.edgeById[eid];
            if (e && settleBendOf(R, e, bends[eid], opts)) { n++; }
        });
        return n;
    }

    /**
     * D4 の後: 線 e（base の様子 b — captureBends）の曲がり点を、両端が同じだけ動いていればその分だけ動かし、片方の端だけ・違うように動いた・
     * どちらも動かなければそのまま（restart なら base の点に戻す）。R = 今の中身の道具（e の端の位置 — 線に付いた端は相手の線の今の形の上。
     * 呼ぶ側は e の端を決めた後・e の形を R に覚えさせる前に呼ぶ: settleLineEnds）。opts.slide（動かした線 — 線ごとドラッグ・矢印キー）の線の
     * うち、ポインタと一緒に動く点の端（線にも item にも付いていない端）を持つ線は、点もポインタと一緒に（その分だけ — 片方の端が item に
     * 付いていても: 動かしたのは線）。両端とも item・線に付いた線は、slide でも両端の動きで決める（線に付いた端は相手の線に沿って滑る —
     * ポインタの動きと違う。2026-12-11 レビュー: 点だけがポインタと一緒に動いて形が崩れた）。opts.keep の線の id → true / { points: true } と、
     * restart でないときにこの操作が点を変えた線（足す・動かす・消す・反対にする）はそのまま。点を変えたら true
     */
    function settleBendOf(R, e, b, opts) {
        var eid = String(e.id), keep = opts.keep || null, slide = opts.slide || null;
        if (!b || keepsEnd(keep, eid, 'points')) { return false; }
        if (!opts.restart && JSON.stringify(e.points) !== JSON.stringify(b.points)) { return false; }   // この操作が点を変えた
        var sl = slide ? slide[eid] : null, dx = 0, dy = 0;
        if (sl && (freePointEnd(R, e, 'from') || freePointEnd(R, e, 'to'))) {
            dx = num(sl.dx, 0);
            dy = num(sl.dy, 0);
        } else {
            var A = edgeEnd(R, e, 'from'), B = edgeEnd(R, e, 'to'), rf = A ? endRef(A) : null, rt = B ? endRef(B) : null;
            if (rf && rt && b.rf && b.rt) {
                var fx = rf.x - b.rf.x, fy = rf.y - b.rf.y, tx = rt.x - b.rt.x, ty = rt.y - b.rt.y;
                if (Math.abs(fx - tx) <= LINE_END_MOVE_EPS && Math.abs(fy - ty) <= LINE_END_MOVE_EPS) { dx = (fx + tx) / 2; dy = (fy + ty) / 2; }
            }
        }
        var next = shiftedBendPoints(b.points, dx, dy);
        if (JSON.stringify(e.points) === JSON.stringify(next)) { return false; }
        e.points = next;
        return true;
    }

    /** 線 e の which の端が、ポインタと一緒に動く点の端か（item にも、相手の線にも付いていない点 — 相手の線が無い・輪のつながりは点として動く） */
    function freePointEnd(R, e, which) { return isPointEnd(e, which) && !R.target(e, which); }

    /**
     * 書き出す線・写す断片の線の pointsEnds（曲がり点を書いたときの両端の基準の点 — item に付く端は item の id も — と、そのときの点の指紋 hash —
     * bendPointsHash）。端が無ければ null
     */
    function bendEndsField(R, e) {
        var A = edgeEnd(R, e, 'from'), B = edgeEnd(R, e, 'to');
        if (!A || !B) { return null; }
        var sig = function (end, which) {
            var r = endRef(end), o = { x: roundPos(r.x), y: roundPos(r.y) };
            if (end.item) { o.item = endIdOf(e[which]); }
            return o;
        };
        var out = { from: sig(A, 'from'), to: sig(B, 'to') }, pts = bendPointsValue(e.points);
        if (pts) { out.hash = bendPointsHash(pts); }
        return out;
    }

    /**
     * 曲がり点の並びの指紋（pointsEnds.hash — 2026-12-11 レビュー）: 読むときに今の points がこれと同じ（= 古い版は点に触っていない — 古い版は
     * points を知らない欄として残すだけ）ときだけ、両端の変化で点を直す。外の道具が点も一緒に直した（図を丸ごとずらした・向きを反対にして点も
     * 反対にした）ときは直さない（2 回直さない）
     */
    function bendPointsHash(pts) {
        return hashText(pts.map(function (p) { return roundPos(p.x) + ',' + roundPos(p.y); }).join(';'));
    }

    /**
     * 線 e（R の中身の線・断片の線）の曲がり点を、書いたときの両端（saved — pointsEnds）と今の両端で直した並び（直さないなら null）: 古い版（点を
     * 知らない）で
     *  - 向きを反対にした（両端が入れ替わった — item の端は item の id・点の端は位置で見る。点の並びは元の向きのまま）→ 点の並びを反対に
     *  - 両端が同じだけ動いた（線ごと動かした・両端の図形を一緒に動かした・写して貼った）→ 点も同じだけ（D4 と同じ）
     * 片方の端だけ動いたなら点はそのまま（D4）。見分けられない（入れ替えて動かした点の端など）・点が書いたときと違う（hash — 外で点も直した）
     * ときもそのまま
     */
    function bendPointsForEnds(R, e, saved) {
        var pts = bendPointsValue(e.points);
        if (!pts || !pts.length || !isPlainObject(saved)) { return null; }
        if (typeof saved.hash === 'string' && saved.hash !== bendPointsHash(pts)) { return null; }
        var sf = savedBendEnd(saved.from), st = savedBendEnd(saved.to);
        var A = edgeEnd(R, e, 'from'), B = edgeEnd(R, e, 'to');
        if (!sf || !st || !A || !B) { return null; }
        var cf = endRef(A), ct = endRef(B), fid = A.item ? endIdOf(e.from) : '', tid = B.item ? endIdOf(e.to) : '';
        var same = function (sv, ref, id) { return sv.item ? sv.item === id : (!id && nearPt(sv, ref)); };
        var out = null;
        if (!(same(sf, cf, fid) && same(st, ct, tid)) && same(sf, ct, tid) && same(st, cf, fid)) {
            out = e.points.slice().reverse();
            var tmp = sf; sf = st; st = tmp;
        }
        var dfx = cf.x - sf.x, dfy = cf.y - sf.y, dtx = ct.x - st.x, dty = ct.y - st.y;
        if (Math.abs(dfx - dtx) <= LINE_POINT_EPS && Math.abs(dfy - dty) <= LINE_POINT_EPS && (Math.abs(dfx) > LINE_POINT_EPS || Math.abs(dfy) > LINE_POINT_EPS)) {
            out = shiftedBendPoints(out || e.points, (dfx + dtx) / 2, (dfy + dty) / 2);
        }
        return out;
    }

    /**
     * 読んだ線の曲がり点を直す（normalizeCanvas — 線に付く端の無い中身。list = [{ e, saved: pointsEnds }] — bendPointsForEnds）。線に付く端の
     * ある中身は settleReadOnEnds が線ごとに、その線の端を決めた後に直す（相手の線が先の順 — 直す前の形で付いた端を決めない）
     */
    function settleReadBends(c, list) {
        var R = lineResolver(c, { visibleOnly: true });
        list.forEach(function (x) {
            var fixed = bendPointsForEnds(R, x.e, x.saved);
            if (fixed) { x.e.points = fixed; }
        });
    }

    /**
     * 線 e（中身 doc の線）の曲がり点を書いたときの両端（pointsEnds の形 — bendEndsField。書き出しと同じ値）。曲がり点が無い・違う形・端が無ければ
     * null。S3 同期の 3-way（s3-sync-merge）が、points を取った側の両端として混ぜた線に付ける（読むときに混ぜた両端に合わせて点を直す —
     * 反対にした・同じだけ動いた: bendPointsForEnds）
     */
    function edgeBendEnds(doc, e) {
        if (!e || typeof e !== 'object' || !Array.isArray(e.points) || !e.points.length || !bendPointsValue(e.points)) { return null; }
        return bendEndsField(lineResolver(doc, { visibleOnly: true }), e);
    }

    /**
     * 線の曲がり点が、前（beforeDoc の beforeEdge）から後（afterDoc の afterEdge）へ「両端に付いていっただけ」か（同じ並び・両端の基準の点が同じだけ
     * 動いて点もその分だけ動いた・向きを反対にして（両端が入れ替わって）点の並びも反対になった — D4 と反対にする操作が書き直すだけの値。S3 同期の
     * 3-way が「点を変えていない」と数える: 片方が消した線を、もう片方が両端の図形を動かしただけで戻さない・片方が向きを反対にし、もう片方が点を
     * 動かしたら、動かした点を反対にした線に付ける）
     */
    function bendPointsFollowed(beforeDoc, beforeEdge, afterDoc, afterEdge) {
        var bp = beforeEdge ? beforeEdge.points : undefined, ap = afterEdge ? afterEdge.points : undefined;
        if (JSON.stringify(bp === undefined ? null : bp) === JSON.stringify(ap === undefined ? null : ap)) { return true; }
        var b = bendPointsValue(bp), a = bendPointsValue(ap);
        if (!b || !a || !b.length || b.length !== a.length) { return false; }
        var rb = edgeEndRefs(beforeDoc, beforeEdge), ra = edgeEndRefs(afterDoc, afterEdge);
        if (!rb.from || !rb.to || !ra.from || !ra.to) { return false; }
        var near = function (p, q) { return Math.abs(p.x - q.x) <= LINE_POINT_EPS && Math.abs(p.y - q.y) <= LINE_POINT_EPS; };
        // 向きを反対にした（両端が入れ替わり、点の並びも反対 — 形は同じ）
        if (near(ra.from, rb.to) && near(ra.to, rb.from) && !(near(ra.from, rb.from) && near(ra.to, rb.to)) &&
            b.every(function (p, i) { return near(p, a[a.length - 1 - i]); })) { return true; }
        var fx = ra.from.x - rb.from.x, fy = ra.from.y - rb.from.y, tx = ra.to.x - rb.to.x, ty = ra.to.y - rb.to.y;
        if (Math.abs(fx - tx) > LINE_POINT_EPS || Math.abs(fy - ty) > LINE_POINT_EPS) { return false; }
        var dx = (fx + tx) / 2, dy = (fy + ty) / 2;
        return b.every(function (p, i) { return near({ x: p.x + dx, y: p.y + dy }, a[i]); });
    }

    /** pointsEnds の 1 つの端 { x, y, item? }（x・y が数。item は文字）。違う形なら null */
    function savedBendEnd(v) {
        var p = pointValue(v);
        if (!p) { return null; }
        if (v.item !== undefined && v.item !== null && v.item !== '') { p.item = String(v.item); }
        return p;
    }

    // ── 生存線と実行中の箱（spec 20261207-1142-canvas-shapes-uml D4）──
    //   どの実行中の箱がどの生存線に付いているかは欄に書かない（フレームの中身と同じく形で決める — 箱の真ん中の x が点線の x）。
    //   生存線を動かすと付いている箱も一緒に動き（movingItemIds）、線（メッセージ）の端は付く位置のまま付いていく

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

    // ── 画面の 1 歩（spec 20261215-1541-mcp-canvas-write D1 / ADR-0022）──
    //   webview（canvas.js）の change（今のレイヤーへ入れる・線の端の決め直し）・movingIds（フレームの中身・生存線の実行中の箱）・
    //   pickableIds（非表示・ロックのレイヤー）・activeLayerIndex（新しく置くものの行き先）の中身。画面も MCP の fractal_canvas もここを通す
    //   （写さない — L-20261027-mcp-mirror-drift）。選んでいるもの・今のレイヤーの状態（state = { activeLayer, activeLayerChosen } — 画面は S、
    //   MCP は 1 回の呼び出しの間の状態）は呼ぶ側が持って渡す（ファイルには入れない）

    /**
     * obj（item / 線）を選べる・動かせる・つなげるか: そのレイヤーが表示でロックなし（spec 20261207-1141-canvas-layers D4 / D5。
     * info = layerInfo(canvas)）。layer の無いもの・知らない id のものは一番奥のレイヤー（layerOf）
     */
    function isPickable(info, obj) {
        var l = layerOf(info, obj);
        return !l.hidden && !l.locked;
    }

    /**
     * ids（item の id / isEdge なら線の id）のうち、在って選べるもの（isPickable — 範囲選択・フレームと一緒に動かすもの・生存線と一緒に
     * 動く実行中の箱）。並びは ids のまま。空なら ids をそのまま返す
     */
    function pickableIds(canvas, ids, isEdge) {
        if (!ids || !ids.length) { return ids; }
        var info = layerInfo(canvas), map = Object.create(null);
        ((isEdge ? canvas.edges : canvas.items) || []).forEach(function (o) { if (o) { map[o.id] = o; } });
        return ids.filter(function (id) { var o = map[id]; return !!o && isPickable(info, o); });
    }

    /**
     * 今選んでいるレイヤーの info.list の位置（新しく置くものの行き先 — spec 20261207-1141-canvas-layers D3）。state.activeLayer が無い
     * （初め・消した・undo で無くなった・外の変更）とき、また選んだ後に非表示・ロックになったときは、表示でロックの無いいちばん手前の
     * レイヤー（無ければいちばん手前）にして state に覚える — 隠した・ロックしたレイヤーへ、関係の無い置き方で置いて表示・ロック解除に
     * 戻さない。非表示・ロックのレイヤーをわざわざ選んだとき（state.activeLayerChosen）だけは、そのレイヤーのまま（置くときに表示・
     * ロック解除に戻す — adoptNewIntoLayer）。state は書き換える（activeLayer・activeLayerChosen）。無ければ覚えない
     */
    function activeLayerIndex(info, state) {
        var st = state || {};
        var i = st.activeLayer === null || st.activeLayer === undefined ? undefined : (st.activeLayer === '' ? (info.list[0].implicit ? 0 : undefined) : info.index[st.activeLayer]);
        if (i !== undefined) {
            var cur = info.list[i];
            if (!cur.hidden && !cur.locked) { st.activeLayerChosen = false; }   // 使えるレイヤー（わざわざ選んだ印は要らない）
            else if (!st.activeLayerChosen) { i = undefined; }
        }
        if (i === undefined) {
            i = info.list.length - 1;
            for (var k = info.list.length - 1; k >= 0; k--) { if (!info.list[k].hidden && !info.list[k].locked) { i = k; break; } }
            st.activeLayer = info.list[i].id;
            st.activeLayerChosen = false;
        }
        return i;
    }

    /** 今の item・線の id（1 歩の前 — 増えたものを見分ける: adoptNewIntoLayer） */
    function itemEdgeIdSet(canvas) {
        var s = Object.create(null);
        canvas.items.forEach(function (it) { if (it) { s[it.id] = true; } });
        canvas.edges.forEach(function (e) { if (e) { s[e.id] = true; } });
        return s;
    }

    /**
     * known（itemEdgeIdSet — 1 歩の前）に無い item・線（この 1 歩で増えたもの — 置く・貼る・つなぐ・線を引く）を今選んでいるレイヤー
     * （activeLayerIndex）へ入れる（並びはそのまま — 足した所。spec 20261207-1141-canvas-layers D3）。そのレイヤーが非表示・ロック（わざわざ
     * 選んだとき・表示でロックの無いレイヤーが 1 枚も無いとき）なら表示・ロック解除に戻す（置いたものが見えない・選べないままにしない）。
     * レイヤーが 1 枚（暗黙の既定のレイヤーも）なら、貼ったものが持ってきた layer を消すだけ（今までの形のまま — version も上げない）。
     * 増えたものが無ければ null。ほかは { layer（info.list の 1 枚 — 戻す前の hidden・locked）, index, ids, edgeIds, shown, unlocked }
     * （shown / unlocked = 表示・ロック解除に戻した — 画面は知らせる）
     */
    function adoptNewIntoLayer(canvas, known, state) {
        var ids = [], eids = [];
        canvas.items.forEach(function (it) { if (it && !known[it.id]) { ids.push(it.id); } });
        canvas.edges.forEach(function (e) { if (e && !known[e.id]) { eids.push(e.id); } });
        if (!ids.length && !eids.length) { return null; }
        var info = layerInfo(canvas), ai = activeLayerIndex(info, state), ly = info.list[ai];
        var out = { layer: ly, index: ai, ids: ids, edgeIds: eids, shown: false, unlocked: false };
        if (!ly.implicit && (ly.hidden || ly.locked)) {
            setLayerVisible(canvas, ly.id, true);
            setLayerLocked(canvas, ly.id, false);
            // 使えるレイヤーになった（undo でまた非表示・ロックに戻ったら、行き先は選び直す — activeLayerIndex）
            if (state) { state.activeLayerChosen = false; }
            out.shown = ly.hidden;
            out.unlocked = ly.locked;
        }
        moveToLayer(canvas, ids, eids, ly.id, { keepOrder: true });
        return out;
    }

    /**
     * 画面の 1 歩（canvas.js の change の中身 — undo・描き直し・保存は呼ぶ側）: fn で canvas を変え、この 1 歩で増えた item・線を今選んでいる
     * レイヤーへ入れ（adoptNewIntoLayer — state は activeLayerIndex の状態）、線に付いた端をこの 1 歩の前と後の相手の線の両端で決め直す
     * （settleLineEnds — spec 20261211-1333-canvas-line-to-line D3。この 1 歩が決めた端はそのまま）。
     * @returns {{ value: *, adopted: object|null }} value = fn の返り値・adopted = adoptNewIntoLayer の返り値
     */
    function applyChange(canvas, fn, state) {
        var known = itemEdgeIdSet(canvas);
        var lineBase = captureLineEnds(canvas);
        var value = fn();
        var adopted = adoptNewIntoLayer(canvas, known, state);
        settleLineEnds(canvas, lineBase);
        return { value: value, adopted: adopted };
    }

    /**
     * 動かす item（canvas.js のポインタ・矢印キーで動かすもの — beginMove・beginDragMove が使う）: ids（選んだ item）+ 選んだフレームの中に収まっているもの
     * + 選んだ生存線の点線の上の実行中の箱（spec 20261207-1142-canvas-shapes-uml D4 — 線の端は付く位置のまま付いていく）。非表示・ロックの
     * レイヤーのものはフレーム・生存線と一緒にも動かさない（pickableIds — spec 20261207-1141-canvas-layers D4 / D5）。並びは ids が先
     */
    function movingItemIds(canvas, ids) {
        var set = {}, picked = Object.create(null);
        (ids || []).forEach(function (id) { set[id] = true; picked[id] = true; });
        canvas.items.filter(function (it) { return picked[it.id]; }).forEach(function (f) {
            if (isLifeline(f)) { pickableIds(canvas, lifelineActivationIds(canvas, f.id), false).forEach(function (id) { set[id] = true; }); }
            if (f.type !== 'frame') { return; }
            pickableIds(canvas, itemsInRect(canvas, { x: f.x, y: f.y, w: f.w, h: f.h }, true), false).forEach(function (id) { set[id] = true; });
        });
        return Object.keys(set);
    }

    /**
     * 動かす線（canvas.js の movingEdgeIds の中身 — spec 20261207-1140-canvas-lines）: edgeIds（選んだ線）のうち点の端を持つもの + 選んだ
     * フレーム（itemIds のうちのフレーム）の中に全体が収まっている自由な線（画面に描く形 — edgeGeometries の visibleOnly。非表示・ロックの
     * レイヤーの線は入れない）。動くのは点の端だけ（付いた端は item に付いたまま — item と一緒に動く）。geoms = 今の中身の edgeGeometries
     * （visibleOnly — 揃える・等間隔でまとまりごとに呼ぶとき、1 回だけ求めて渡す。省けばここで求める）
     */
    function movingEdgeIds(canvas, itemIds, edgeIds, geoms) {
        var set = {}, es = toSet(edgeIds || []), is = toSet(itemIds || []);
        canvas.edges.filter(function (e) { return es[e.id]; }).filter(function (e) { return edgeHasFreeEnd(e); }).forEach(function (e) { set[e.id] = true; });
        var frames = canvas.items.filter(function (f) { return is[f.id] && f.type === 'frame'; });
        if (frames.length) {
            geoms = geoms || edgeGeometries(canvas, { visibleOnly: true });
            frames.forEach(function (f) {
                pickableIds(canvas, freeEdgesInRect(canvas, { x: f.x, y: f.y, w: f.w, h: f.h }, geoms), true).forEach(function (id) { set[id] = true; });
            });
        }
        return Object.keys(set);
    }

    // ── 画面の操作の手順（spec 20261215-1541-mcp-canvas-write D1 / ADR-0022 — 2026-12-15 の 2 回目の切り出し）──
    //   canvas.js の操作（置く・矢印キー / ドラッグで動かす・大きさを変える・消す・写す・重なり順・レイヤーへ移す・レイヤーの一覧・アイコンを
    //   フレームに・画像の大きさ・揃える・等間隔）のうち doc を変える部分。画面（canvas.js — DOM・選択・知らせ・undo・保存は画面に残す）も MCP の fractal_canvas
    //   （引数を読んでここを呼ぶだけ）も同じ関数を通す（写さない — L-20261027-mcp-mirror-drift。前は fractal_canvas が正典の関数の呼び出しの
    //   並びを自分で持っていた）。1 歩にまとめるもの（置く・消す・写す・重なり順・レイヤー・アイコン）は呼ぶ側が applyChange（画面は change）の
    //   中で呼ぶ。動かす・大きさを変えるは、画面ではドラッグ・押し続けの途中に何度も呼ぶ（begin* が始めた所を持ち、そこから決め直す）。
    //   今選んでいるレイヤーの状態（state = { activeLayer, activeLayerChosen }）は呼ぶ側が持って渡す（applyChange と同じ）

    /** 実行中の箱を生存線の点線に吸い付ける近さ（画面の px — 画面は倍率で割った world px、MCP は倍率 100% の world px — spec 20261207-1142-canvas-shapes-uml D4） */
    var ACTIVATION_SNAP_PX = 20;
    /** 貼り付けのずらし（world px — 画面は 20 × 同じ中身を貼った回数・MCP の copy の既定） */
    var PASTE_OFFSET = 20;
    /** 画像の item の大きさ（imageItemSize）: 長い辺がこれより大きい画像は縮め、IMAGE_MIN_SIDE より小さい画像は広げる（world px） */
    var IMAGE_MAX_SIDE = 480;
    var IMAGE_MIN_SIDE = 64;
    /** レイヤーの既定の名前の形（{n} = 奥からの番号）。画面は表示の言語の形（canvasLayerDefaultName）を渡す。MCP は言語が分からないのでこれ */
    var LAYER_NAME_TEMPLATE = 'Layer {n}';
    /** 重なり順の操作（最前面へ・1 つ前へ・1 つ後ろへ・最背面へ — spec 20261212-1730-canvas-zorder-step-frame-fill D2 / D3） */
    var Z_ORDER_OPS = ['front', 'forward', 'backward', 'back'];

    /**
     * 画像の item の大きさ（元の大きさ nw × nh — 画面は読み込んだ画像の naturalWidth / naturalHeight、MCP は画像のファイルの頭から読んだ大きさ —
     * notes-canvas-host の imageNaturalSize）: 長い辺が IMAGE_MAX_SIDE より大きい画像は長い辺をそれに、IMAGE_MIN_SIDE より小さい画像は長い辺を
     * それにする（縦横比は保つ・MIN_SIZE より小さくしない）。元の大きさが分からなければ（0）既定の大きさ（DEFAULTS.image）。貼った画像（data）・
     * 画像のファイルのパス・MCP の place の共通
     */
    function imageItemSize(nw, nh) {
        var w = DEFAULTS.image.w, h = DEFAULTS.image.h;
        if (nw > 0 && nh > 0) {
            var side = Math.max(nw, nh);
            var k = side > IMAGE_MAX_SIDE ? IMAGE_MAX_SIDE / side : (side < IMAGE_MIN_SIDE ? IMAGE_MIN_SIDE / side : 1);
            w = Math.max(MIN_SIZE, Math.round(nw * k)); h = Math.max(MIN_SIZE, Math.round(nh * k));
        }
        return { w: w, h: h };
    }

    /** 置くアイコンの大きさ（長い辺の world px — spec 20261207-1143-canvas-icon-libraries D2） */
    var ICON_ITEM_SIZE = 64;
    /** アイコンの item の短い辺の最小（world px） */
    var ICON_MIN_SIDE = 16;

    /**
     * 置くアイコンの item の大きさ（画面のアイコンの一覧から置く・MCP の fractal_diagram の place-icon の共通 — spec 20261215-2337-canvas-diagram D10）:
     * 長い辺を ICON_ITEM_SIZE に（縦横比は元の大きさ nw × nh — 画面は見本の画像の naturalWidth / naturalHeight、MCP は写した画像の頭から読んだ
     * 大きさ）。元の大きさが分からなければ（0）正方形
     */
    function iconItemSize(nw, nh) {
        if (!(nw > 0 && nh > 0)) { return { w: ICON_ITEM_SIZE, h: ICON_ITEM_SIZE }; }
        var k = ICON_ITEM_SIZE / Math.max(nw, nh);
        return { w: Math.max(ICON_MIN_SIDE, Math.round(nw * k)), h: Math.max(ICON_MIN_SIDE, Math.round(nh * k)) };
    }

    // ── アイコンの探し方（spec 20261207-1143-canvas-icon-libraries D4 — 画面のアイコンの一覧の検索欄・MCP の fractal_diagram の icons と node.icon の共通。
    //    spec 20261215-2337-canvas-diagram で canvas.js から切り出した）──

    /**
     * 名前の頭文字で探すとき（Simple Queue Service → sqs）に外す語（配布元の名前・つなぎの語 — Amazon / AWS などを外した頭文字と、付けた
     * 頭文字の両方を検索に足す）
     */
    var ICON_NAME_VENDOR_WORDS = { amazon: 1, aws: 1, azure: 1, microsoft: 1, google: 1, gcp: 1, oci: 1, oracle: 1 };
    var ICON_NAME_STOP_WORDS = { and: 1, for: 1, of: 1, the: 1, on: 1, with: 1, to: 1, a: 1, an: 1, in: 1 };
    /** 頭文字にならないよく使う略称（名前の中にこの語が続いていれば、検索に略称を足す — S3 / EC2 / SSM / MSK / GCE / GKE / AKS / VNet） */
    var ICON_NAME_ALIASES = [
        [/\bsimple storage service\b/i, 's3'],
        [/\belastic compute cloud\b/i, 'ec2'],
        [/\bsystems manager\b/i, 'ssm'],
        [/\bmanaged streaming for (?:apache )?kafka\b/i, 'msk'],
        [/\bcompute engine\b/i, 'gce'],
        [/\bkubernetes engine\b/i, 'gke'],
        [/\bkubernetes services?\b/i, 'aks'],
        [/\bvirtual networks?\b/i, 'vnet']
    ];

    /** 文字の一致に使う形（全角・半角をそろえ、大文字小文字を区別しない） */
    function searchFold(s) {
        var t = str(s);
        try { t = t.normalize('NFKC'); } catch (e) { /* noop */ }
        return t.toLowerCase();
    }

    /**
     * 検索に足す語（名前に略称の無いアイコンも略称で探せる — Amazon Simple Queue Service → sqs）: 名前の語の頭文字（配布元の名前・つなぎの語を
     * 外したものと、配布元の名前を残したもの — AWS Identity and Access Management → iam・aiam）と、頭文字にならないよく使う略称
     * （ICON_NAME_ALIASES — Simple Storage Service → s3）。空白区切りの文字
     */
    function iconSearchExtras(name) {
        var bare = '', withVendor = '';
        str(name).split(/[^A-Za-z0-9]+/).forEach(function (w) {
            var lw = w.toLowerCase();
            if (!lw || ICON_NAME_STOP_WORDS[lw]) { return; }
            withVendor += lw.charAt(0);
            if (!ICON_NAME_VENDOR_WORDS[lw]) { bare += lw.charAt(0); }
        });
        var out = [];
        if (bare.length >= 2) { out.push(bare); }
        if (withVendor.length >= 2 && withVendor !== bare) { out.push(withVendor); }
        ICON_NAME_ALIASES.forEach(function (a) { if (a[0].test(str(name))) { out.push(a[1]); } });
        return out.join(' ');
    }

    /** アイコン 1 つの検索に当てる文字（名前・分類・集の名前・頭文字と略称 — 画面の一覧と同じ） */
    function iconSearchText(name, category, libraryName) {
        return searchFold(str(name) + '\n' + str(category) + '\n' + str(libraryName) + '\n' + iconSearchExtras(name));
    }

    /** 検索欄の文字 → 語（空白で区切る） */
    function iconSearchTerms(query) {
        return searchFold(query).split(/\s+/).filter(function (x) { return !!x; });
    }

    /** 語が全部、検索に当てる文字に含まれるか（語が無ければ true） */
    function iconMatches(hay, terms) {
        for (var i = 0; i < terms.length; i++) { if (hay.indexOf(terms[i]) < 0) { return false; } }
        return true;
    }

    /**
     * 探した語 query にそのものが当たるアイコンか（候補を 1 つに絞る — MCP の node.icon）: 名前・配布元の名前を外した名前・頭文字・略称のどれかが
     * query と同じ（大文字小文字・全角半角を問わない）
     */
    function iconExactMatch(name, query) {
        var q = searchFold(query).trim();
        if (!q) { return false; }
        var n = searchFold(name).trim();
        if (n === q) { return true; }
        var bare = n.split(/[^a-z0-9]+/).filter(function (w) { return w && !ICON_NAME_VENDOR_WORDS[w]; }).join(' ');
        if (bare === q || bare.replace(/\s+/g, '') === q.replace(/\s+/g, '')) { return true; }
        return iconSearchExtras(name).split(' ').some(function (t) { return !!t && t === q; });
    }

    /**
     * 実行中の箱 it を、近くの生存線の点線（tol world px 以内 — 省けば ACTIVATION_SNAP_PX。正典 lifelineSnap）に吸い付ける（D4 — 置く・つなぐ・
     * 1 つだけ動かすドラッグ）。非表示・ロックのレイヤーの生存線には付けない（isPickable）。箱は点線の上に描く: 同じレイヤーで生存線より奥に
     * あれば手前へ出す（呼ぶ側と同じ 1 歩のうち — 点線の当たる所が箱を覆わない）。変えたら true
     */
    function snapActivation(canvas, it, tol) {
        if (!isActivation(it)) { return false; }
        var info = layerInfo(canvas);
        var sn = lifelineSnap(canvas, it, typeof tol === 'number' ? tol : ACTIVATION_SNAP_PX, { canUse: function (l) { return isPickable(info, l); } });
        if (!sn) { return false; }
        var changed = false;
        if (sn.x !== it.x) { updateItem(canvas, it.id, { x: sn.x }); changed = true; }
        if (layerIndexOf(info, it) === layerIndexOf(info, sn.lifeline) && canvas.items.indexOf(it) < canvas.items.indexOf(sn.lifeline)) {
            bringToFront(canvas, [it.id]);
            changed = true;
        }
        return changed;
    }

    /**
     * 置く（canvas.js の placeNewItem（ダブルクリック・ツールバー・つなぐ候補の図形）・createConnected・MCP の add / place の 1 歩の中身）: type の
     * item を props（x・y = 左上 — 真ん中に置く計算は呼ぶ側）で足し、フレームはそのレイヤーの並びの一番奥へ（placeAtBack — round2 から）、実行中の
     * 箱は近くの生存線の点線に吸い付く（snapActivation — opts.snapTol）。今のレイヤーへ入れるのは呼ぶ側の applyChange（adoptNewIntoLayer）。
     * 足した item を返す
     */
    function placeItem(canvas, type, props, opts) {
        var created = addItem(canvas, type, props);
        if (type === 'frame') { placeAtBack(canvas, [created.id]); }
        snapActivation(canvas, created, opts && typeof opts.snapTol === 'number' ? opts.snapTol : ACTIVATION_SNAP_PX);
        return created;
    }

    /** 線 e の which（'from' | 'to'）の端が付いている item の id（点の端・線に付く端・無い端は ''） */
    function attachedItemId(e, which) {
        var v = e && e[which];
        return isPointEnd(e, which) || v === undefined || v === null || v === '' ? '' : String(v);
    }

    /** ids（消す item）に付いた線のうち、非表示・ロックのレイヤーにあるもの（isPickable でない — 選べない・見えない）の id */
    function unpickableEdgesOn(canvas, ids) {
        var s = toSet(ids || []), info = layerInfo(canvas), out = [];
        canvas.edges.forEach(function (e) {
            if (!e || isPickable(info, e)) { return; }
            var f = attachedItemId(e, 'from'), t = attachedItemId(e, 'to');
            if ((f && s[f]) || (t && s[t])) { out.push(e.id); }
        });
        return out;
    }

    /**
     * 消す（canvas.js の deleteSelection — Delete・Cmd+X・浮くパネル・ツールバー・線のメニュー、MCP の remove の 1 歩の中身）: 線 edgeIds を消し、
     * item ids を消す（付いていた線も消える。片方が点の線は消す側の端をその場の点にして残す — removeItems）。消す item に付いた非表示・ロックの
     * レイヤーの線は消さず、消す item に付いていた端をその場の点にして残す（見えない・選べない線を黙って消さない — spec 20261207-1141-canvas-layers
     * D4 / D5: unpickableEdgesOn → removeItems の keepEdgeIds）。画像・ファイルの実体は消さない（Clean Unused Files に任せる）。
     * { kept: 残した線の id }（画面は本数を知らせる）を返す
     */
    function removeSelection(canvas, ids, edgeIds) {
        var kept = ids && ids.length ? unpickableEdgesOn(canvas, ids) : [];
        if (edgeIds && edgeIds.length) { removeEdges(canvas, edgeIds); }
        if (ids && ids.length) { removeItems(canvas, ids, { keepEdgeIds: kept }); }
        return { kept: kept };
    }

    /**
     * 写す（canvas.js の copySelection（Cmd+C・Cmd+X）・MCP の copy）: 選んだ item ids と線 edgeIds の断片（extractFragment — 選んだ線の、写さない
     * item に付いた端はその場の点）。両端とも選んだ item に付いた線のうち、非表示・ロックのレイヤーの線は写さない（選べない・見えないものを貼り付けで
     * 今のレイヤーに出さない — spec 20261207-1141-canvas-layers D4 / D5）。貼るのは pasteFragment（画面は PASTE_OFFSET × 貼った回数ずらす）
     */
    function copyFragment(canvas, ids, edgeIds) {
        var frag = extractFragment(canvas, ids, edgeIds);
        var info = layerInfo(canvas), byId = Object.create(null);
        canvas.edges.forEach(function (e) { if (e) { byId[e.id] = e; } });
        frag.edges = frag.edges.filter(function (fe) { var e = byId[fe.id]; return !!e && isPickable(info, e); });
        return frag;
    }

    /** 動かす線 ids の、線に付いた端の滑り（settleLineEnds の slide — 線の id → { dx, dy }。線が無ければ null） */
    function slideOf(ids, dx, dy) {
        if (!ids || !ids.length) { return null; }
        var out = {};
        ids.forEach(function (id) { out[id] = { dx: dx, dy: dy }; });
        return out;
    }

    /**
     * 矢印キー（canvas.js の moveByKey）・MCP の move で動かすのを始める: 動かす item（movingItemIds — 選んだもの + 選んだフレームの中に収まって
     * いるもの・生存線の点線の上の実行中の箱）と線（movingEdgeIds — 点の端を持つ選んだ線・選んだフレームの中の自由な線）、線に付いた端の様子
     * （captureLineEnds — 動かすたびにここから決め直す）。{ items, edges, lineBase, total: { dx, dy } }（moveBy に渡す — 押し続けはこれを持って
     * 続ける。押し続けの間は最初に決めたものだけを動かす — 動いたフレームに入った item を巻き込まない）
     */
    function beginMove(canvas, ids, edgeIds) {
        return { items: movingItemIds(canvas, ids), edges: movingEdgeIds(canvas, ids, edgeIds), lineBase: captureLineEnds(canvas), total: { dx: 0, dy: 0 } };
    }

    /**
     * beginMove で始めたものを dx, dy だけ動かす（矢印キーの 1 回分・押し続けの続き）: item は moveItems、線の点の端は moveEdges（付いた端は item と
     * 一緒に）。線に付いた端は、動かした線の端は相手の線に沿って滑り（slide — spec 20261211-1333-canvas-line-to-line D4）、ほかは相手の線の両端の
     * 動きで（D3）— どちらも始めた所（lineBase）から決め直し、点も今の位置に書き直す（points — 離したときの snapshot が無い）
     */
    function moveBy(canvas, mv, dx, dy) {
        moveItems(canvas, mv.items, dx, dy);
        if (mv.edges.length) { moveEdges(canvas, mv.edges, dx, dy); }
        mv.total = { dx: mv.total.dx + dx, dy: mv.total.dy + dy };
        if (mv.lineBase) { settleLineEnds(canvas, mv.lineBase, { restart: true, points: true, slide: slideOf(mv.edges, mv.total.dx, mv.total.dy) }); }
    }

    /** 動かす（beginMove + moveBy — 矢印キーの 1 回目・MCP の move）。beginMove の返り値（押し続けの続きに使う）を返す */
    function moveSelection(canvas, ids, edgeIds, dx, dy) {
        var mv = beginMove(canvas, ids, edgeIds);
        moveBy(canvas, mv, dx, dy);
        return mv;
    }

    /**
     * ポインタで動かす（canvas.js の move のドラッグ）を始める: 動かす item・線（beginMove と同じ — movingItemIds / movingEdgeIds）、item の始めた
     * 所（orig）・線の点の端の始めた所（edgeBase — moveEdges の base）、実行中の箱 1 つだけを動かすなら吸い付ける箱（snapAct）。線に付いた端の
     * 様子（lineBase）は、画面が動かし始めたとき（しきい値を越えたとき）に captureLineEnds で入れる。{ ids, edgeIds, orig, edgeBase, snapAct,
     * applied }（dragMoveTo に渡す）
     */
    function beginDragMove(canvas, ids, edgeIds) {
        var d = { ids: movingItemIds(canvas, ids), edgeIds: movingEdgeIds(canvas, ids, edgeIds), orig: {}, edgeBase: {}, snapAct: null, applied: { dx: 0, dy: 0 } };
        d.ids.forEach(function (id) {
            var m = findItem(canvas, id);
            if (m) { d.orig[id] = { x: m.x, y: m.y }; }
        });
        d.edgeIds.forEach(function (id) {
            var e = findEdge(canvas, id);
            if (!e) { return; }
            var b = {};
            ['from', 'to'].forEach(function (w) {
                if (isPointEnd(e, w)) { b[w] = { x: Number(e[w + 'Point'].x), y: Number(e[w + 'Point'].y) }; }
            });
            d.edgeBase[id] = b;
        });
        var only = d.ids.length === 1 ? findItem(canvas, d.ids[0]) : null;
        d.snapAct = isActivation(only) ? only.id : null;
        return d;
    }

    /**
     * beginDragMove で始めたものを、始めた所から dx, dy の所へ（ドラッグのポインタが動くたび — 端数が積もらない）: item は orig + (dx, dy)、実行中の
     * 箱 1 つだけなら近くの生存線の点線へ吸い付け（snapActivation — opts.snapTol）、線の点の端は edgeBase から（動かす分が変わったときだけ）、線に
     * 付いた端は d.lineBase（画面が動かし始めたときに入れたもの）から決め直す（滑り — slide・相手の線の両端の動き）。動かした item の id の表
     * （id → true — 画面が描き直す）を返す
     */
    function dragMoveTo(canvas, d, dx, dy, opts) {
        var moved = {};
        d.ids.forEach(function (id) {
            var o = d.orig[id];
            if (o) { updateItem(canvas, id, { x: o.x + dx, y: o.y + dy }); moved[id] = true; }
        });
        if (d.snapAct) { snapActivation(canvas, findItem(canvas, d.snapAct), opts && typeof opts.snapTol === 'number' ? opts.snapTol : ACTIVATION_SNAP_PX); }
        if (d.edgeIds && d.edgeIds.length && (dx !== d.applied.dx || dy !== d.applied.dy)) {
            moveEdges(canvas, d.edgeIds, dx, dy, d.edgeBase);
            d.applied = { dx: dx, dy: dy };
        }
        if (d.lineBase) { settleLineEnds(canvas, d.lineBase, { restart: true, slide: slideOf(d.edgeIds, dx, dy) }); }
        return moved;
    }

    /**
     * 大きさを変えるときの最小の大きさ（world px — 画面の四隅のハンドルと同じ。元の大きさがもっと小さい形 — 同期バー・実行中の箱 — は元の大きさ
     * まで: 20px に跳ねない）
     */
    var RESIZE_MIN_SIDE = 20;

    /** orig（beginResize の始めた所の箱）から変えられる最小の大きさ { w, h }（RESIZE_MIN_SIDE — 元がもっと小さければ元の大きさ） */
    function resizeMinSize(orig) {
        return { w: Math.min(RESIZE_MIN_SIDE, orig.w), h: Math.min(RESIZE_MIN_SIDE, orig.h) };
    }

    /**
     * 四隅のハンドルのドラッグの箱（canvas.js の resize — dir = 'n' / 's' / 'e' / 'w' の組・rdx, rdy = 押した所からの world の動き）: 動かす辺だけを
     * 動かし（反対の辺はそのまま）、最小の大きさ（resizeMinSize）より小さくしない。整数に丸める（resizeTo に渡す箱）
     */
    function dragResizeBox(orig, dir, rdx, rdy) {
        var mn = resizeMinSize(orig), d = String(dir || '');
        var x = orig.x, y = orig.y, w = orig.w, h = orig.h;
        if (d.indexOf('e') >= 0) { w = Math.max(mn.w, orig.w + rdx); }
        if (d.indexOf('s') >= 0) { h = Math.max(mn.h, orig.h + rdy); }
        if (d.indexOf('w') >= 0) { w = Math.max(mn.w, orig.w - rdx); x = orig.x + orig.w - w; }
        if (d.indexOf('n') >= 0) { h = Math.max(mn.h, orig.h - rdy); y = orig.y + orig.h - h; }
        return { x: Math.round(x), y: Math.round(y), w: Math.round(w), h: Math.round(h) };
    }

    /**
     * 渡された箱（MCP の resize — x・y は左上・w・h は大きさ）を、画面のハンドルで作れる箱にする（2026-12-15 レビュー 6）: 最小の大きさ
     * （resizeMinSize）より小さくせず、整数に丸める（左上はそのまま）。resizeTo に渡す
     */
    function fitResizeBox(orig, box) {
        var mn = resizeMinSize(orig);
        return { x: Math.round(box.x), y: Math.round(box.y), w: Math.round(Math.max(mn.w, box.w)), h: Math.round(Math.max(mn.h, box.h)) };
    }

    /** world の点を、画面でポインタで置く点に（整数に丸める — 曲がり点を置く・動かす。Shift で揃えた点は画面がそのまま使う） */
    function roundPoint(p) {
        return { x: Math.round(num(p && p.x, 0)), y: Math.round(num(p && p.y, 0)) };
    }

    /**
     * 大きさを変える（canvas.js の四隅のハンドル・生存線の下の端のハンドルのドラッグ・MCP の resize）のを始める: 始めた所の箱（orig）、生存線なら
     * 付いた線の端の高さ（ends — lifelineEndOffsets。resizeLifeline に渡す）と一緒に動かす実行中の箱（acts — 選べるもの: pickableIds）、点線に付いた
     * 実行中の箱ならその生存線（lineOf — activationLifeline）、線に付いた端の様子（lineBase — captureLineEnds）。{ id, orig, ends, acts, lineOf,
     * lineBase }（resizeTo に渡す）。item が無ければ null
     */
    function beginResize(canvas, id) {
        var it = findItem(canvas, id);
        if (!it) { return null; }
        var life = isLifeline(it), onLine = activationLifeline(canvas, it);
        return {
            id: it.id, orig: { x: it.x, y: it.y, w: it.w, h: it.h },
            ends: life ? lifelineEndOffsets(canvas, it.id) : null,
            acts: life ? pickableIds(canvas, lifelineActivationIds(canvas, it.id), false) : null,
            lineOf: onLine ? onLine.id : null,
            lineBase: captureLineEnds(canvas)
        };
    }

    /**
     * beginResize で始めたものを box（{ x, y, w, h } — 画面はポインタから求めて丸めた箱、MCP は渡された箱）にする（ドラッグのたび — 始めた所から）:
     * 生存線は点線の長さを範囲に収め（clampLifelineHeight — opts.keepBottom なら下の端をそのままにして上の端を合わせる: 上の辺を動かすハンドル）、
     * 付いた線の端は world の同じ高さ・付いている実行中の箱は点線の上のまま（resizeLifeline）。点線に付いた実行中の箱は真ん中を点線の上に（幅は
     * 左右に同じだけ — 幅が変わらない間は x も元のまま: 奇数の幅の丸めで 1px 跳ねない）。ほかは updateItem。線に付いた端は始めた所（lineBase）から
     * 決め直す
     */
    function resizeTo(canvas, rs, box, opts) {
        if (rs.ends) {
            var h = clampLifelineHeight(box.h);
            var y = opts && opts.keepBottom ? Math.round(rs.orig.y + rs.orig.h - h) : box.y;
            resizeLifeline(canvas, rs.id, { x: box.x, y: y, w: box.w, h: h }, rs.ends, rs.acts || []);
        } else if (rs.lineOf && findItem(canvas, rs.lineOf)) {
            var line = findItem(canvas, rs.lineOf);
            var ax = box.w === rs.orig.w ? rs.orig.x : Math.round(line.x + line.w / 2 - box.w / 2);
            updateItem(canvas, rs.id, { x: ax, y: box.y, w: box.w, h: box.h });
        } else {
            updateItem(canvas, rs.id, { x: box.x, y: box.y, w: box.w, h: box.h });
        }
        if (rs.lineBase) { settleLineEnds(canvas, rs.lineBase, { restart: true }); }
    }

    /**
     * 重なり順の操作が効く item の id（ids のうち在って、フレームでないもの — フレームの上下はいつも自動: spec 20261212-1730-canvas-zorder-step-frame-fill
     * 2026-12-13 の改め 2。フレームとほかの item を一緒に選んでいれば、ほかの item だけが動く）。並びは ids のまま
     */
    function zOrderTargetIds(canvas, ids) {
        var m = itemMap(canvas);
        return (ids || []).filter(function (id) { var it = m[id]; return !!it && it.type !== 'frame'; });
    }

    /** ids（zOrderTargetIds）に op（Z_ORDER_OPS）をすると見た目の重なりが変わるか（変わらなければ画面は押せない・何もしない — undo を積まない） */
    function zOrderChanges(canvas, op, ids) {
        if (!ids || !ids.length) { return false; }
        if (op === 'front') { return canBringToFront(canvas, ids); }
        if (op === 'forward') { return canBringForward(canvas, ids); }
        if (op === 'backward') { return canSendBackward(canvas, ids); }
        return op === 'back' ? canSendToBack(canvas, ids) : false;
    }

    /** ids（zOrderTargetIds）に重なり順の op をする（canvas.js の runZOrder・MCP の order の 1 歩の中身）。知らない op は何もしない */
    function applyZOrder(canvas, op, ids) {
        if (op === 'front') { bringToFront(canvas, ids); }
        else if (op === 'forward') { bringForward(canvas, ids); }
        else if (op === 'backward') { sendBackward(canvas, ids); }
        else if (op === 'back') { sendToBack(canvas, ids); }
    }

    /**
     * レイヤーへ移す（canvas.js の moveSelectionToLayer — 右クリック・浮くパネル、MCP の to-layer の 1 歩の中身）: 選んだ item ids・線 edgeIds と、
     * 両端とも移す item に付いた線（選べるもの — 範囲選択・Cmd+A は付いた線を選ばない。写す extractFragment と同じ決まり。非表示・ロックの
     * レイヤーの線は動かさない）を moveToLayer（item は移した先の一番手前へ・フレームは一番奥へ・もうそのレイヤーにあるものはそのまま）。
     * { count: 欄を変えた数, edgeIds: 移した線 } を返す
     */
    function moveSelectionToLayer(canvas, ids, edgeIds, layerId) {
        var moving = toSet(ids || []), picked = toSet(edgeIds || []), info = layerInfo(canvas), eids = (edgeIds || []).slice();
        canvas.edges.forEach(function (e) {
            if (!e || picked[e.id] || !isPickable(info, e)) { return; }
            var f = attachedItemId(e, 'from'), t = attachedItemId(e, 'to');
            if (f && t && moving[f] && moving[t]) { eids.push(e.id); }
        });
        return { count: moveToLayer(canvas, ids || [], eids, layerId), edgeIds: eids };
    }

    /**
     * アイコンをフレームにする（canvas.js の finishIconFrames — 右クリック・浮くパネルの「フレームにする」、MCP の icon-to-frame の 1 歩の中身）: ids の
     * アイコン（isIconImage でないものはしない）を手前のものから順に iconToFrame（直角・実線・400 × 300・角のアイコン・同じ id。作ったフレームは
     * そのレイヤーの一番奥 — 手前から順に変えると、変えたフレームどうしは元のアイコンの並びのまま: VPC の上に subnet）。色は colorOf(item)（画面 =
     * その画像のいちばん多い色・MCP = 渡された color。無い・色の形でなければ既定の色）。フレームにした id（ids の並び）を返す
     */
    function iconsToFrames(canvas, ids, colorOf) {
        var pos = {};
        canvas.items.forEach(function (it, i) { if (it) { pos[it.id] = i; } });
        var list = (ids || []).slice().sort(function (a, b) { return (pos[b] === undefined ? -1 : pos[b]) - (pos[a] === undefined ? -1 : pos[a]); });
        var done = list.filter(function (id) {
            var it = findItem(canvas, id);
            if (!isIconImage(it)) { return false; }
            var hex = typeof colorOf === 'function' ? colorOf(it) : null;
            return !!iconToFrame(canvas, id, hex ? { color: hex } : null);
        });
        return (ids || []).filter(function (id) { return done.indexOf(id) >= 0; });
    }

    // 揃える・等間隔（2026-12-15 ユーザー依頼 — 複数を選んだときの浮くパネル: canvas.js の alignSelection / distributeSelection、MCP の align /
    // distribute の 1 歩の中身。呼ぶ側の applyChange の中で呼ぶ）: 基準は選んだもの全体の範囲（PowerPoint・draw.io と同じ）。揃えるまとまり
    // （arrangeUnits）ごとに同じだけ動かす — フレームは中に収まっているものごと・生存線は点線の上の実行中の箱ごと（今の「動かす」と同じ
    // movingItemIds / movingEdgeIds — 選んでいない中身は選べるものだけ）、フレームとその中身を一緒に選んだらフレームごと 1 つ。線に付いた端・曲がり点は
    // 動かすのと同じく決め直す（settleLineEnds — 線は付いていく）。動く分は整数（画面のドラッグ・矢印キーと同じ — 真ん中にそろえたずれは 0.5px まで・
    // 等間隔の隙間の違いは 1px まで）。画面は今の選択（選べるものだけ）、MCP は渡された ids（非表示・ロックのレイヤーのものも — ユーザー確認 2026-12-15）

    /** 揃える辺（左・左右中央・右・上・上下中央・下 — 浮くパネルの並び。MCP の align の edge） */
    var ALIGN_EDGES = ['left', 'hcenter', 'right', 'top', 'vcenter', 'bottom'];
    /** 等間隔にする向き（左右・上下 — MCP の distribute の axis） */
    var DISTRIBUTE_AXES = ['horizontal', 'vertical'];
    /** 揃えるのに要るまとまりの数（2 つから）と、等間隔に要る数（3 つから — 両端の 2 つは動かさない） */
    var ALIGN_MIN_UNITS = 2;
    var DISTRIBUTE_MIN_UNITS = 3;

    /**
     * 揃える・等間隔にするまとまり: ids（在るもの — 同じ id は 1 つ）を、ほかの選んだ item が一緒に動かすもの（選んだフレームの中に収まっている item —
     * 入れ子のフレームの中も・選んだ生存線の点線の上の実行中の箱）はそのまとまりに入れて分ける。先頭（揃える箱 — 入れ子なら外のフレーム）は運ぶもの
     * から選ぶ: フレームは面積の大きい方から → 生存線 → ほか（同じなら canvas.items の並び — ids の並びによらない）。選んだ item が 2 つの
     * まとまりのどちらにも入る（一部だけ重なる 2 つのフレームの重なりの中）ときは先のまとまりへ。
     * [{ id: 先頭の id, index: 先頭の canvas.items の位置, box: { x, y, w, h }（先頭の箱 — 揃える基準）, members: まとまりの選んだ item の id }]
     * （一緒に動かす選んでいない中身・フレームの中の自由な線は arrangeMoving）。canvas は変えない（読み取り専用の中身でも投げない — 画面はボタンを
     * 出すかをこれで決める）
     */
    function arrangeUnits(canvas, ids) {
        var items = (canvas && canvas.items) || [], pos = Object.create(null), sel = Object.create(null), list = [];
        items.forEach(function (it, i) { if (it && pos[it.id] === undefined) { pos[it.id] = i; } });
        (ids || []).forEach(function (id) {
            if (pos[id] === undefined || sel[id]) { return; }
            sel[id] = true;
            list.push(items[pos[id]]);
        });
        var rank = function (it) { return it.type === 'frame' ? 0 : (isLifeline(it) ? 1 : 2); };
        var area = function (it) { return Math.max(0, num(it.w, 0)) * Math.max(0, num(it.h, 0)); };
        list.sort(function (a, b) { return (rank(a) - rank(b)) || (rank(a) === 0 ? area(b) - area(a) : 0) || (pos[a.id] - pos[b.id]); });
        var taken = Object.create(null), units = [];
        list.forEach(function (head) {
            if (taken[head.id]) { return; }
            var members = [head.id];
            taken[head.id] = true;
            for (var k = 0; k < members.length; k++) {
                // 選んだものは非表示・ロックのレイヤーのものも入れる（MCP の ids — 画面は選べるものだけを選ぶ）。選んでいない中身は arrangeMoving
                var m = items[pos[members[k]]];
                var carried = m.type === 'frame' ? itemsInRect(canvas, { x: m.x, y: m.y, w: m.w, h: m.h }, true) : (isLifeline(m) ? lifelineActivationIds(canvas, m.id) : []);
                carried.forEach(function (cid) { if (sel[cid] && !taken[cid]) { taken[cid] = true; members.push(cid); } });
            }
            units.push({ id: head.id, index: pos[head.id], box: { x: num(head.x, 0), y: num(head.y, 0), w: Math.max(0, num(head.w, 0)), h: Math.max(0, num(head.h, 0)) }, members: members });
        });
        return units;
    }

    /**
     * まとまり（arrangeUnits）ごとに一緒に動かすもの（今の「動かす」と同じ: items = movingItemIds（まとまりの選んだもの + 選んだフレームの中に
     * 収まっている選べるもの・生存線の点線の上の選べる実行中の箱）、edges = movingEdgeIds（選んだフレームの中に収まっている自由な線））を u.items /
     * u.edges に入れる。前のまとまりに入ったものは入れない（同じものを 2 回動かさない）。どれも動かす前の中身で決める（線の形は 1 回だけ求める）
     */
    function arrangeMoving(canvas, units) {
        var takenItems = Object.create(null), takenEdges = Object.create(null), frames = Object.create(null), geoms = null;
        canvas.items.forEach(function (it) { if (it && it.type === 'frame') { frames[it.id] = true; } });
        var fresh = function (taken) { return function (id) { if (taken[id]) { return false; } taken[id] = true; return true; }; };
        units.forEach(function (u) {
            u.items = movingItemIds(canvas, u.members).filter(fresh(takenItems));
            var framed = u.members.some(function (id) { return frames[id]; });
            if (framed && !geoms) { geoms = edgeGeometries(canvas, { visibleOnly: true }); }
            u.edges = framed ? movingEdgeIds(canvas, u.members, [], geoms).filter(fresh(takenEdges)) : [];
        });
        return units;
    }

    /** まとまりの箱の全体の範囲 { x1, y1, x2, y2 }（無ければ null） */
    function unitsRange(units) {
        var r = null;
        units.forEach(function (u) {
            var b = u.box;
            if (!r) { r = { x1: b.x, y1: b.y, x2: b.x + b.w, y2: b.y + b.h }; return; }
            r.x1 = Math.min(r.x1, b.x); r.y1 = Math.min(r.y1, b.y);
            r.x2 = Math.max(r.x2, b.x + b.w); r.y2 = Math.max(r.y2, b.y + b.h);
        });
        return r;
    }

    /** 動く分（world px）を整数に（画面のドラッグ・矢印キーと同じく整数の動き。-0・数でないものは 0） */
    function arrangeStep(v) {
        var n = Math.round(v);
        return isFinite(n) && n !== 0 ? n : 0;
    }

    /**
     * 揃える・等間隔の 1 歩の中身: plan（[{ unit, dx, dy }]）の動くまとまりを、一緒に動かすものごと（arrangeMoving）動かし（moveItems / moveEdges）、
     * 線に付いた端・曲がり点を動かす前から決め直す（矢印キーで動かすのと同じ settleLineEnds — 一緒に動かした自由な線の線に付いた端は相手の線に沿って
     * 滑る）。{ units: まとまりの数, changed, moved: [{ id: 先頭, dx, dy, items, edges }]（動いたまとまり） } を返す
     */
    function applyArrangePlan(canvas, units, plan) {
        var moving = plan.filter(function (p) { return p.dx !== 0 || p.dy !== 0; });
        if (moving.length) {
            arrangeMoving(canvas, units);
            var base = captureLineEnds(canvas), slide = null;
            moving.forEach(function (p) {
                moveItems(canvas, p.unit.items, p.dx, p.dy);
                if (!p.unit.edges.length) { return; }
                moveEdges(canvas, p.unit.edges, p.dx, p.dy);
                slide = slide || {};
                p.unit.edges.forEach(function (id) { slide[id] = { dx: p.dx, dy: p.dy }; });
            });
            if (base) { settleLineEnds(canvas, base, { restart: true, points: true, slide: slide }); }
        }
        return {
            units: units.length, changed: moving.length > 0,
            moved: moving.map(function (p) { return { id: p.unit.id, dx: p.dx, dy: p.dy, items: p.unit.items.slice(), edges: p.unit.edges.slice() }; })
        };
    }

    /**
     * 揃える（浮くパネルの左揃え・左右中央揃え・右揃え・上揃え・上下中央揃え・下揃え、MCP の align）: まとまり（arrangeUnits — 2 つから）の箱を、
     * 全部のまとまりの範囲の左端・真ん中・右端（edge = left / hcenter / right）か上端・真ん中・下端（top / vcenter / bottom）にそろえる。まとまりが
     * 1 つ・知らない edge なら何も変えない。applyArrangePlan の返り値
     */
    function alignItems(canvas, ids, edge) {
        assertWritable(canvas);
        var units = arrangeUnits(canvas, ids);
        if (ALIGN_EDGES.indexOf(edge) < 0 || units.length < ALIGN_MIN_UNITS) { return applyArrangePlan(canvas, units, []); }
        var r = unitsRange(units);
        return applyArrangePlan(canvas, units, units.map(function (u) {
            var b = u.box, dx = 0, dy = 0;
            if (edge === 'left') { dx = r.x1 - b.x; }
            else if (edge === 'hcenter') { dx = (r.x1 + r.x2) / 2 - (b.x + b.w / 2); }
            else if (edge === 'right') { dx = r.x2 - (b.x + b.w); }
            else if (edge === 'top') { dy = r.y1 - b.y; }
            else if (edge === 'vcenter') { dy = (r.y1 + r.y2) / 2 - (b.y + b.h / 2); }
            else { dy = r.y2 - (b.y + b.h); }
            return { unit: u, dx: arrangeStep(dx), dy: arrangeStep(dy) };
        }));
    }

    /**
     * 等間隔（浮くパネルの左右に等間隔・上下に等間隔、MCP の distribute）: まとまり（3 つから）を axis（horizontal / vertical）の位置の順（左端 / 上端
     * — 同じなら右端 / 下端・canvas.items の並び）に並べ、両端の 2 つは動かさず、間の隙間（箱と箱のあいだ — 重なっていれば負）を同じにする。
     * まとまりが 2 つまで・知らない axis なら何も変えない。applyArrangePlan の返り値
     */
    function distributeItems(canvas, ids, axis) {
        assertWritable(canvas);
        var units = arrangeUnits(canvas, ids);
        if (DISTRIBUTE_AXES.indexOf(axis) < 0 || units.length < DISTRIBUTE_MIN_UNITS) { return applyArrangePlan(canvas, units, []); }
        var hz = axis === 'horizontal';
        var at = function (u) { return hz ? u.box.x : u.box.y; }, len = function (u) { return hz ? u.box.w : u.box.h; };
        var order = units.slice().sort(function (a, b) { return (at(a) - at(b)) || (at(a) + len(a) - at(b) - len(b)) || (a.index - b.index); });
        var first = order[0], last = order[order.length - 1], inner = 0, k;
        for (k = 1; k < order.length - 1; k++) { inner += len(order[k]); }
        var gap = (at(last) - (at(first) + len(first)) - inner) / (order.length - 1);
        var cur = at(first) + len(first), plan = [];
        for (k = 1; k < order.length - 1; k++) {
            var u = order[k], d = arrangeStep(cur + gap - at(u));
            plan.push({ unit: u, dx: hz ? d : 0, dy: hz ? 0 : d });
            cur += gap + len(u);
        }
        return applyArrangePlan(canvas, units, plan);
    }

    // レイヤーの一覧（画面の右の一覧 — canvas.js の layerOp・addLayerFromPanel・toggleLayerVisible / Locked・deleteLayer・並べ替え・名前の変更、
    // MCP の add-layer / update-layer / remove-layer。どれも呼ぶ側の applyChange の中で呼ぶ 1 歩の中身。template = 既定の名前の形）

    /** レイヤーの既定の名前（template の {n} を n に — 省けば LAYER_NAME_TEMPLATE。画面は表示の言語の形を渡す） */
    function defaultLayerName(n, template) {
        return String(template || LAYER_NAME_TEMPLATE).replace('{n}', String(n));
    }

    /** 一覧・メニュー・知らせに出すレイヤーの名前（名前が空なら既定の名前 — n = 奥からの順） */
    function layerDisplayName(l, index, template) {
        return l && l.name ? l.name : defaultLayerName(index + 1, template);
    }

    /**
     * 新しいレイヤーの名前（既定の名前 — n は今の枚数 + 1 から、出ている名前と重ならない数。一覧の「+」・MCP の add-layer で name を省いたとき）。
     * info = layerInfo
     */
    function nextLayerName(info, template) {
        var used = Object.create(null);
        info.list.forEach(function (l, i) { used[layerDisplayName(l, i, template)] = true; });
        var n = info.list.length + 1;
        // 出ている名前は枚数だけ — 枚数の 2 倍 + 1 までに空いた数がある（{n} の無い形でも止まる）
        while (used[defaultLayerName(n, template)] && n <= 2 * info.list.length + 1) { n++; }
        return defaultLayerName(n, template);
    }

    /**
     * 今選んでいるレイヤーにする（一覧で名前を押す・MCP の op の layer — 新しく置くものの行き先。ファイルは変えない）。id = レイヤーの id
     * （'' = 一番奥）。非表示・ロックのレイヤーをわざわざ選んだら、そのまま（置くときに表示・ロック解除に戻す — activeLayerIndex /
     * adoptNewIntoLayer）。選んだレイヤー（info.list の 1 枚）を返す（無ければ何もしないで null）
     */
    function chooseActiveLayer(info, state, id) {
        var i = id === '' ? 0 : info.index[id];
        if (i === undefined) { return null; }
        var l = info.list[i];
        state.activeLayer = l.id;
        state.activeLayerChosen = !!(l.hidden || l.locked);
        return l;
    }

    /**
     * 一覧の操作の 1 歩の中身（canvas.js の layerOp の中）: 暗黙の既定のレイヤーを先に 1 枚にしてから（ensureLayers — 名前は既定の名前の 1 枚目。
     * そのとき今選んでいるレイヤーが暗黙の既定のレイヤーなら、その 1 枚にする）fn。fn の返り値を返す
     */
    function layerListChange(canvas, state, fn, template) {
        var implicit = layerInfo(canvas).list[0].implicit;
        ensureLayers(canvas, defaultLayerName(1, template));
        if (implicit && state && (state.activeLayer === '' || state.activeLayer === null)) { state.activeLayer = canvas.layers[0].id; }
        return fn();
    }

    /**
     * 一覧の「+」（MCP の add-layer）: opts.above（レイヤーの id — '' = 一番奥。省けば今選んでいるレイヤー — activeLayerIndex）のすぐ手前に、名前
     * opts.name（空なら nextLayerName — opts.template）のレイヤーを足し、足したレイヤーを今選んでいるレイヤーにする（その後に置くものの行き先）。
     * 足したレイヤー（canvas の中の 1 枚）を返す
     */
    function addLayerOnList(canvas, state, opts) {
        opts = opts || {};
        var info = layerInfo(canvas), tpl = opts.template;
        var name = typeof opts.name === 'string' && opts.name ? opts.name : nextLayerName(info, tpl);
        var above = opts.above !== undefined && opts.above !== null ? opts.above : info.list[activeLayerIndex(info, state)].id;
        return layerListChange(canvas, state, function () {
            var l = addLayer(canvas, { name: name, above: above, defaultName: defaultLayerName(1, tpl) });
            state.activeLayer = l.id;
            state.activeLayerChosen = false;
            return l;
        }, tpl);
    }

    /** 一覧の id（'' = 一番奥）のレイヤー（layerInfo の list の 1 枚）。無ければ null */
    function listLayer(canvas, id) {
        var info = layerInfo(canvas), i = id === '' ? 0 : info.index[id];
        return i === undefined ? null : info.list[i];
    }

    /**
     * 一覧の目・鍵で id のレイヤーを変えるとき: 今選んでいるレイヤーなら、わざわざ選んだ印を外す（隠した・ロックしたレイヤーへ、関係の無い置き方で
     * 置いて表示・ロック解除に戻さない — 行き先は表示でロックの無いいちばん手前へ: activeLayerIndex）。setLayerVisibleOnList / LockedOnList の
     * 始めにする。画面は書いている文字を決める（commitEdit — 描き直しが行き先を選び直す）前にも呼ぶ（今までの順）。id のレイヤーを返す（無ければ null）
     */
    function releaseChosenLayer(canvas, state, id) {
        var l = listLayer(canvas, id);
        if (l && state && state.activeLayer === l.id) { state.activeLayerChosen = false; }
        return l;
    }

    /** 一覧の目（MCP の update-layer の visible）: id のレイヤーを表示 / 非表示にする（先に releaseChosenLayer）。変えたレイヤーを返す */
    function setLayerVisibleOnList(canvas, state, id, visible, template) {
        if (!releaseChosenLayer(canvas, state, id)) { return null; }
        return layerListChange(canvas, state, function () { return setLayerVisible(canvas, id, visible); }, template);
    }

    /** 一覧の鍵（MCP の update-layer の locked）: id のレイヤーをロック / 解除する（先に releaseChosenLayer）。変えたレイヤーを返す */
    function setLayerLockedOnList(canvas, state, id, locked, template) {
        if (!releaseChosenLayer(canvas, state, id)) { return null; }
        return layerListChange(canvas, state, function () { return setLayerLocked(canvas, id, locked); }, template);
    }

    /** 一覧の名前の変更（MCP の update-layer の name）。変えたレイヤーを返す */
    function renameLayerOnList(canvas, state, id, name, template) {
        return layerListChange(canvas, state, function () { return renameLayer(canvas, id, name); }, template);
    }

    /** 一覧の並べ替え（Alt+↑↓・ドラッグ・MCP の update-layer の index — 0 = 一番奥）。変えたら true */
    function moveLayerOnList(canvas, state, id, toIndex, template) {
        return layerListChange(canvas, state, function () { return moveLayer(canvas, id, toIndex); }, template);
    }

    /**
     * 一覧の「レイヤーを消す」（MCP の remove-layer — 中身は 1 つ奥のレイヤーへ: removeLayer。1 枚だけなら消さない — 呼ぶ側が先に確かめる）。
     * 今選んでいたレイヤーなら、中身を移したレイヤーを今選んでいるレイヤーにする。中身を移したレイヤーを返す
     */
    function removeLayerOnList(canvas, state, id, template) {
        return layerListChange(canvas, state, function () {
            var t = removeLayer(canvas, id);
            if (t && state && layerInfo(canvas).index[state.activeLayer] === undefined) { state.activeLayer = t.id; state.activeLayerChosen = false; }
            return t;
        }, template);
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
        // spec 20261211-1333-canvas-line-to-line D1: 線に付いた端の点は今の位置で書く（古い版はこの点を点の端として描く）。相手の線に付いている
        // 端のつながりには、書いたときの点も入れる（x・y — 読むときに古い版での変更を見分ける: settleReadOnEnds。2026-12-11 改め）
        var LR = hasOnFields(canvas) ? lineResolver(canvas, { visibleOnly: true }) : null;
        if (LR) { refreshLinePoints(canvas, LR); }
        raiseVersion(canvas, requiredVersion(canvas));
        if (Array.isArray(canvas.layers) && canvas.layers.length > 1) { canvas.items = layerOrderedItems(canvas); }
        var c = ordered(canvas, CANVAS_KEYS);
        c.items = canvas.items.map(function (it) { return ordered(it, ITEM_KEYS); });
        var BR = null;   // spec 20261211-1925-canvas-line-bend-points: 曲がり点の線の書いたときの両端（pointsEnds）を求める道具 — 曲がり点の線があるときだけ
        c.edges = canvas.edges.map(function (e) {
            var src = e;
            if (e && typeof e === 'object' && Array.isArray(e.points) && e.points.length && bendPointsValue(e.points)) {
                if (!BR) { BR = LR || lineResolver(canvas, { visibleOnly: true }); }
                var pe = bendEndsField(BR, e);
                if (pe) { src = {}; Object.keys(e).forEach(function (k) { if (k !== '__proto__') { src[k] = e[k]; } }); src.pointsEnds = pe; }
            }
            var o = ordered(src, EDGE_KEYS);
            if (LR && e && typeof e === 'object') {
                ['from', 'to'].forEach(function (w) { if (LR.target(e, w)) { o[w + 'On'] = savedOnField(e, w); } });
            }
            return o;
        });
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

    /**
     * 画像の src（重複なし）。spec 20261211-1911-canvas-frame-style-icon-frame D5: フレームの角のアイコンの icon.src も（画像と同じく
     * Clean Unused Files・移動 / 削除の後始末が使用中に数え、canvas の複製・別の note への移動で一緒に写す — rewriteImageSrcs も書き換える）
     */
    function listImageSrcs(canvas) {
        var seen = Object.create(null), out = [];
        listableItemsOf(canvas).forEach(function (it) {
            if (it && it.type === 'image' && typeof it.src === 'string' && it.src && !seen[it.src]) { seen[it.src] = true; out.push(it.src); }
            if (it && it.type === 'frame' && isFrameIcon(it.icon) && !seen[it.icon.src]) { seen[it.icon.src] = true; out.push(it.icon.src); }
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
                // spec 20261211-1911-canvas-frame-style-icon-frame D1: フレームの見た目の欄の知らない形（オブジェクト）の中と、角のアイコンのこの版が
                // 知らない欄の中（角のアイコンの src は listImageSrcs — ここに入れると、複製で名前を変えるときに「知らない欄の画像」として断ってしまう）。
                // 知らない形の角のアイコン（src の無いもの）は中を全部
                if (it.type === 'frame') {
                    addObjectValues(it, ['color', 'corner', 'stroke', 'fill', 'lineStyle']);
                    if (isFrameIcon(it.icon)) { addExtras(it.icon, ['src', 'library', 'path']); } else { addObjectValues(it, ['icon']); }
                }
            }
        });
        (Array.isArray(canvas.edges) ? canvas.edges : []).forEach(function (e) {
            addExtras(e, EDGE_KEYS);
            addObjectValues(e, ['fromAnchor', 'toAnchor', 'fromPoint', 'toPoint', 'fromEnd', 'toEnd', 'style', 'width', 'route', 'fromOn', 'toOn', 'points', 'manual']);
        });
        addExtras(canvas, CANVAS_KEYS);
        // 持ち物の印（spec 20261208-1235-canvas-as-attachment 2026-12-13 の改め）は知っている欄だが、true でない形（新しい版の形かもしれない）の中も拾う
        addObjectValues(canvas, ['attachment']);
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
            // spec 20261211-1911-canvas-frame-style-icon-frame D5: フレームの角のアイコンも（同じ写しを指すアイコンと同じ名前へ）
            if (it && it.type === 'frame' && isFrameIcon(it.icon) && Object.prototype.hasOwnProperty.call(map, it.icon.src)) {
                it.icon.src = String(map[it.icon.src]); n++;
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

    // ── 描く形と色（spec 20261215-2337-canvas-diagram D2）──
    //   画面の描画（webview の canvas-render.js — 図形の svg・形の見本・ミニマップ・md の中の止まった絵）と plugin の AI 用の絵（src/shared/
    //   canvas-svg-render.js → resvg の PNG）が同じ形・線・矢じり・色・文字の置き場を使うよう、DOM に頼らない計算をここに置く（写しを作らない —
    //   L-20261027-mcp-mirror-drift）。画面の見た目はここの値で決まる（変えると画面・md の中の絵・AI 用の絵が一緒に変わる）:
    //   - 図形の形と文字の入れ物（shapeGeometry — spec 20261207-1142-canvas-shapes-uml D1 / D3 / D4。座標は item の箱の中 w × h の world px）
    //   - 矢じりの形（headMarker / headMarkerId — 同 D5）・線の path（edgePathD — 正典 edgeGeometries の形から）・線のラベルの位置（edgeLabelPoint）・
    //     線の太さと破線の間隔（EDGE_STROKE_PX / edgeDashArray — canvas.css の .canvas-edge と同じ値）
    //   - 色: パレットの名前 / #rgb / #rrggbb を検査した hex にする（paletteHex — それ以外は null: 描く値に入れない）・フレームの線と中の色（frameColorHex —
    //     spec 20261211-1911-canvas-frame-style-icon-frame D1）・地の色と混ぜた不透明な色（mixHex / frameFillMix / frameDefaultFillMix — spec
    //     20261212-1730-canvas-zorder-step-frame-fill D1。CSS の color-mix(in srgb) と同じ式）
    //   - ファイルのカードの種類とアイコン（fileKindOf / fileIcon — spec 20261207-0011-canvas-round2 D1）・リンクカードの種類の名前（linkKindLabel /
    //     linkKindOfUrl）
    //   - SVG の文字に入れる値（xmlSafe / escXmlText / escXmlAttr / svgNum）と、埋め込む画像の href の形（isSafeImageHref — base64 の画像の data URL
    //     だけ）・文字を書記素に分ける（graphemeSpans — 絵文字・結合文字を割らない）

    /** path の d・points に書く数（小数 2 桁 — 画面の svg・見本・ミニマップ・md の中の絵・AI 用の絵で同じ丸め） */
    function pathNum(n) { return Math.round(n * 100) / 100; }

    /** 角を丸めた四角の path（r = 0 なら角のある四角） */
    function roundRectD(x, y, w, h, r) {
        r = Math.max(0, Math.min(r, w / 2, h / 2));
        if (!r) { return 'M' + pathNum(x) + ',' + pathNum(y) + 'H' + pathNum(x + w) + 'V' + pathNum(y + h) + 'H' + pathNum(x) + 'Z'; }
        var a = 'A' + pathNum(r) + ',' + pathNum(r) + ' 0 0 1 ';
        return 'M' + pathNum(x + r) + ',' + pathNum(y) + 'H' + pathNum(x + w - r) + a + pathNum(x + w) + ',' + pathNum(y + r) +
            'V' + pathNum(y + h - r) + a + pathNum(x + w - r) + ',' + pathNum(y + h) + 'H' + pathNum(x + r) + a + pathNum(x) + ',' + pathNum(y + h - r) +
            'V' + pathNum(y + r) + a + pathNum(x + r) + ',' + pathNum(y) + 'Z';
    }

    function ellipseD(cx, cy, rx, ry) {
        rx = Math.max(0.5, rx); ry = Math.max(0.5, ry);
        var a = 'A' + pathNum(rx) + ',' + pathNum(ry) + ' 0 1 0 ';
        return 'M' + pathNum(cx - rx) + ',' + pathNum(cy) + a + pathNum(cx + rx) + ',' + pathNum(cy) + a + pathNum(cx - rx) + ',' + pathNum(cy) + 'Z';
    }

    function polyD(pts, open) {
        return pts.map(function (p, i) { return (i ? 'L' : 'M') + pathNum(p[0]) + ',' + pathNum(p[1]); }).join('') + (open ? '' : 'Z');
    }

    /** 閉じた多角形の形（本体の svg は polygon で描く — d はミニマップ・見本の Path2D / path 用） */
    function polyShape(pts, kind) {
        return { d: polyD(pts), points: pts.map(function (p) { return pathNum(p[0]) + ',' + pathNum(p[1]); }).join(' '), kind: kind || 'body' };
    }

    /** 雲の形（100 × 60 の枠の中の 3 次ベジェ — 箱に合わせて伸ばす） */
    var CLOUD_PATH = [[25, 55], ['C', 10, 55, 4, 41, 15, 34], ['C', 7, 21, 21, 10, 33, 15], ['C', 38, 3, 58, 2, 63, 14],
        ['C', 75, 5, 93, 14, 87, 28], ['C', 99, 32, 97, 53, 83, 55]];

    function cloudD(L, T, W, H) {
        var X = function (x) { return pathNum(L + (x - 4) / 92 * W); }, Y = function (y) { return pathNum(T + (y - 4) / 53 * H); };
        var d = 'M' + X(CLOUD_PATH[0][0]) + ',' + Y(CLOUD_PATH[0][1]);
        for (var i = 1; i < CLOUD_PATH.length; i++) {
            var c = CLOUD_PATH[i];
            d += 'C' + X(c[1]) + ',' + Y(c[2]) + ' ' + X(c[3]) + ',' + Y(c[4]) + ' ' + X(c[5]) + ',' + Y(c[6]);
        }
        return d + 'Z';
    }

    /**
     * 図形の形の描き方: { paths: [{ d, kind }], text: { l, t, r, b }（文字の入れ物の箱からの余白。null の辺は auto）, label }
     *  kind: 'body'（地の色 + 縁）/ 'line'（縁だけ）/ 'dash'（点線）/ 'solid'（item の色で塗る）
     *  label: 'inside'（真ん中）/ 'note'（左上から）/ 'class'（3 つの区画 — 文字の入れ物は箱いっぱい）/ 'lifeline'（名前の箱）/
     *         'below'（箱の下の外）/ 'beside'（箱の右の外）
     * 知らない形（新しい版が足した形 — 値は残す）は四角（D1 エッジケース）。opts.icon = 見本（文字の場所を空けない）
     */
    function shapeGeometry(shape, w, h, opts) {
        var icon = !!(opts && opts.icon);
        var L = 1, T = 1, W = Math.max(1, w - 2), H = Math.max(1, h - 2), R = L + W, B = T + H, cx = w / 2, cy = h / 2;
        var P = function (d, kind) { return { d: d, kind: kind || 'body' }; };
        var pad = { l: 8, t: 8, r: 8, b: 8 };
        switch (shape) {
            case 'rounded':
                return { paths: [P(roundRectD(L, T, W, H, Math.min(18, Math.min(W, H) / 3)))], text: { l: 10, t: 8, r: 10, b: 8 }, label: 'inside' };
            case 'ellipse':
                return { paths: [P(ellipseD(cx, cy, W / 2, H / 2))], text: pad, label: 'inside' };
            case 'uml-usecase':
                return { paths: [P(ellipseD(cx, cy, W / 2, H / 2))], text: { l: w * 0.14, t: h * 0.14, r: w * 0.14, b: h * 0.14 }, label: 'inside' };
            case 'diamond':
                return { paths: [polyShape([[cx, T], [R, cy], [cx, B], [L, cy]])], text: pad, label: 'inside' };
            case 'flow-decision':
                return { paths: [polyShape([[cx, T], [R, cy], [cx, B], [L, cy]])], text: { l: w * 0.2, t: h * 0.22, r: w * 0.2, b: h * 0.22 }, label: 'inside' };
            case 'triangle':
                return { paths: [polyShape([[cx, T], [R, B], [L, B]])], text: { l: w * 0.22, t: h * 0.42, r: w * 0.22, b: 6 }, label: 'inside' };
            case 'parallelogram': case 'flow-data': {
                var sk = Math.min(W * 0.25, H * 0.6);
                return { paths: [polyShape([[L + sk, T], [R, T], [R - sk, B], [L, B]])], text: { l: sk + 4, t: 6, r: sk + 4, b: 6 }, label: 'inside' };
            }
            case 'hexagon': {
                var k = Math.min(W * 0.25, H * 0.5);
                return { paths: [polyShape([[L + k, T], [R - k, T], [R, cy], [R - k, B], [L + k, B], [L, cy]])], text: { l: k, t: 6, r: k, b: 6 }, label: 'inside' };
            }
            case 'cylinder': case 'flow-database': {
                var ry = Math.max(1, Math.min(H * 0.15, W * 0.25, 18)), rx = W / 2, ar = 'A' + pathNum(rx) + ',' + pathNum(ry) + ' 0 0 ';
                return {
                    paths: [
                        P('M' + pathNum(L) + ',' + pathNum(T + ry) + ar + '1 ' + pathNum(R) + ',' + pathNum(T + ry) + 'V' + pathNum(B - ry) + ar + '1 ' + pathNum(L) + ',' + pathNum(B - ry) + 'Z'),
                        P('M' + pathNum(L) + ',' + pathNum(T + ry) + ar + '0 ' + pathNum(R) + ',' + pathNum(T + ry), 'line')
                    ],
                    text: { l: 6, t: 2 * ry + 6, r: 6, b: ry + 4 }, label: 'inside'
                };
            }
            case 'cloud':
                return { paths: [P(cloudD(L, T, W, H))], text: { l: w * 0.18, t: h * 0.3, r: w * 0.18, b: h * 0.16 }, label: 'inside' };
            case 'callout': {
                var bb = T + H * 0.78, cr = Math.max(0, Math.min(10, W / 6, (bb - T) / 4)), ca = 'A' + pathNum(cr) + ',' + pathNum(cr) + ' 0 0 1 ';
                var d = 'M' + pathNum(L + cr) + ',' + pathNum(T) + 'H' + pathNum(R - cr) + ca + pathNum(R) + ',' + pathNum(T + cr) + 'V' + pathNum(bb - cr) + ca + pathNum(R - cr) + ',' + pathNum(bb) +
                    'H' + pathNum(L + W * 0.38) + 'L' + pathNum(L + W * 0.16) + ',' + pathNum(B) + 'L' + pathNum(L + W * 0.22) + ',' + pathNum(bb) +
                    'H' + pathNum(L + cr) + ca + pathNum(L) + ',' + pathNum(bb - cr) + 'V' + pathNum(T + cr) + ca + pathNum(L + cr) + ',' + pathNum(T) + 'Z';
                return { paths: [P(d)], text: { l: 8, t: 6, r: 8, b: h - bb + 6 }, label: 'inside' };
            }
            case 'flow-process':
                return { paths: [P(roundRectD(L, T, W, H, 0))], text: pad, label: 'inside' };
            case 'flow-terminator':
                return { paths: [P(roundRectD(L, T, W, H, H / 2))], text: { l: Math.min(W / 2, H * 0.4), t: 6, r: Math.min(W / 2, H * 0.4), b: 6 }, label: 'inside' };
            case 'flow-document': {
                var a = Math.max(1, Math.min(H * 0.12, 14));
                var dd = 'M' + pathNum(L) + ',' + pathNum(T) + 'H' + pathNum(R) + 'V' + pathNum(B - a) +
                    'C' + pathNum(L + W * 0.75) + ',' + pathNum(B - a * 2.4) + ' ' + pathNum(L + W * 0.25) + ',' + pathNum(B + a * 0.3) + ' ' + pathNum(L) + ',' + pathNum(B - a) + 'Z';
                return { paths: [P(dd)], text: { l: 8, t: 8, r: 8, b: a * 2 + 4 }, label: 'inside' };
            }
            case 'uml-class':
                return { paths: [P(roundRectD(L, T, W, H, 0))], text: { l: 0, t: 0, r: 0, b: 0 }, label: 'class' };
            case 'uml-interface': {
                var ir = icon ? Math.min(W, H) / 2 : Math.max(3, Math.min(W, H * 0.62) / 2);
                var icy = icon ? cy : T + ir;
                return { paths: [P(ellipseD(cx, icy, ir, ir))], text: { l: 2, t: T + 2 * ir + 4, r: 2, b: 0 }, label: 'inside' };
            }
            case 'uml-actor': {
                var fh = icon ? H : Math.max(16, H - 22), s = fh / 100;
                if (60 * s > W) { s = W / 60; fh = 100 * s; }
                var ox = cx - 30 * s, oy = T;
                var X = function (x) { return ox + x * s; }, Y = function (y) { return oy + y * s; };
                return {
                    paths: [
                        P(ellipseD(X(30), Y(12), 10 * s, 10 * s)),
                        P(polyD([[X(30), Y(22)], [X(30), Y(60)]], true) + polyD([[X(8), Y(36)], [X(52), Y(36)]], true) +
                            polyD([[X(10), Y(96)], [X(30), Y(60)], [X(50), Y(96)]], true), 'line')
                    ],
                    text: { l: -24, t: oy + fh + 2, r: -24, b: 0 }, label: 'inside'
                };
            }
            case 'uml-component': {
                var paths = [P(roundRectD(L, T, W, H, 0))];
                if (W >= 40 && H >= 26) {
                    var bx = R - 24, by = T + 6;
                    paths.push(P(roundRectD(bx, by, 16, 14, 0)), P(roundRectD(bx - 4, by + 3, 8, 3, 0)), P(roundRectD(bx - 4, by + 8, 8, 3, 0)));
                }
                return { paths: paths, text: { l: 10, t: 10, r: 10, b: 10 }, label: 'inside' };
            }
            case 'uml-package': {
                var tw = Math.min(W * 0.4, 90), th = Math.max(1, Math.min(18, H * 0.25));
                return {
                    paths: [P(polyD([[L, T + th], [L, T], [L + tw, T], [L + tw, T + th]])), P(roundRectD(L, T + th, W, H - th, 0))],
                    text: { l: 8, t: th + 8, r: 8, b: 8 }, label: 'inside'
                };
            }
            case 'uml-note': {
                var f = Math.max(1, Math.min(16, W / 4, H / 4));
                return {
                    paths: [polyShape([[L, T], [R - f, T], [R, T + f], [R, B], [L, B]]), P(polyD([[R - f, T], [R - f, T + f], [R, T + f]], true), 'line')],
                    text: { l: 10, t: 8, r: f + 4, b: 8 }, label: 'note'
                };
            }
            case 'uml-lifeline': {
                var hh = Math.min(opts && opts.lifelineHead ? opts.lifelineHead : LIFELINE_HEAD, h);
                return {
                    paths: [P(roundRectD(L, T, W, Math.max(1, hh - 2), 2)), P('M' + pathNum(cx) + ',' + pathNum(hh) + 'V' + pathNum(B), 'dash')],
                    // 文字の入れ物 = 名前の箱いっぱい（押す・線を落とす所 — canvas.css。文字の余白は CSS の padding）
                    text: { l: 0, t: 0, r: 0, b: h - hh }, label: 'lifeline'
                };
            }
            case 'uml-activation':
                return { paths: [P(roundRectD(L, T, W, H, 0))], text: { l: w + 6, t: 0, r: null, b: null }, label: 'beside' };
            case 'uml-start':
                return { paths: [P(ellipseD(cx, cy, Math.min(W, H) / 2, Math.min(W, H) / 2), 'solid')], text: { l: -40, t: h + 4, r: -40, b: null }, label: 'below' };
            case 'uml-end': {
                var er = Math.min(W, H) / 2;
                return {
                    paths: [P(ellipseD(cx, cy, er, er)), P(ellipseD(cx, cy, er * 0.58, er * 0.58), 'solid')],
                    text: { l: -40, t: h + 4, r: -40, b: null }, label: 'below'
                };
            }
            case 'uml-fork':
                return { paths: [P(roundRectD(L, T, W, H, Math.min(2, H / 2)), 'solid')], text: { l: -40, t: h + 4, r: -40, b: null }, label: 'below' };
            default:
                // rect と知らない形: 角を少し丸めた四角（今までの四角と同じ見た目）
                return { paths: [P(roundRectD(L, T, W, H, 4))], text: pad, label: 'inside' };
        }
    }

    /**
     * 線の矢じり（spec 20261207-1142-canvas-shapes-uml D5 — 正典 EDGE_ENDS の 'none' のほか）の marker の形。viewBox の中の d・先の点（refX / refY —
     * 線の端に来る点）・線の太さごとの markerWidth / markerHeight（markerUnits = strokeWidth なので、太い線は小さく・細い線は大きくして、矢じりが
     * 太さほどには大きく / 小さくならないようにする）。hollow = 白抜き（地の色で塗って下の線を隠し、縁は線の色 1.2）・ほかは線の色で塗る。
     * 画面の id は prefix（ふつう）/ prefix-thin / prefix-thick（矢印は今までの canvas-arrow*）
     */
    var HEAD_MARKERS = {
        arrow: { prefix: 'canvas-arrow', viewBox: '0 0 10 10', refX: '9', refY: '5', d: 'M0,0 L10,5 L0,10 z', hollow: false,
            size: { thin: ['10', '10'], normal: ['8', '8'], thick: ['5', '5'] } },
        triangle: { prefix: 'canvas-head-triangle', viewBox: '0 0 12 12', refX: '11', refY: '6', d: 'M1,1 L11,6 L1,11 z', hollow: true,
            size: { thin: ['13', '13'], normal: ['10', '10'], thick: ['6.5', '6.5'] } },
        diamond: { prefix: 'canvas-head-diamond', viewBox: '0 0 20 10', refX: '19', refY: '5', d: 'M1,5 L10,1 L19,5 L10,9 z', hollow: true,
            size: { thin: ['20', '10'], normal: ['16', '8'], thick: ['10', '5'] } },
        'diamond-filled': { prefix: 'canvas-head-diamond-filled', viewBox: '0 0 20 10', refX: '19', refY: '5', d: 'M1,5 L10,1 L19,5 L10,9 z', hollow: false,
            size: { thin: ['20', '10'], normal: ['16', '8'], thick: ['10', '5'] } }
    };
    var HEAD_MARKER_KINDS = Object.keys(HEAD_MARKERS);
    /** 白抜きの矢じりの縁の太さ（marker の viewBox の単位 — canvas.css の .canvas-head-hollow の stroke-width） */
    var HEAD_HOLLOW_STROKE = 1.2;

    /** 矢じりの形 kind の marker の形（写し — 知らない形は矢印。正典 edgeEnds は知らない値を既定に直して渡す） */
    function headMarker(kind) {
        var k = hasOwn(HEAD_MARKERS, kind) ? HEAD_MARKERS[kind] : HEAD_MARKERS.arrow;
        return { prefix: k.prefix, viewBox: k.viewBox, refX: k.refX, refY: k.refY, d: k.d, hollow: k.hollow,
            size: { thin: k.size.thin.slice(), normal: k.size.normal.slice(), thick: k.size.thick.slice() } };
    }

    /** 画面の矢じりの marker の id（形 kind × 線の太さ width — 'thin' / 'thick' のほかは ふつう） */
    function headMarkerId(kind, width) {
        var k = hasOwn(HEAD_MARKERS, kind) ? HEAD_MARKERS[kind] : HEAD_MARKERS.arrow;
        return width === 'thin' || width === 'thick' ? k.prefix + '-' + width : k.prefix;
    }

    /** SVG の path の d（直線は M … L …、束の曲線は M … Q …、曲線は M … C …、折れ線は M … L … L …、手動の曲線は C の並び）— 正典 edgeGeometries の形 */
    function edgePathD(geo) {
        if (geo.kind === 'poly' && geo.pts && geo.pts.length) {
            return geo.pts.map(function (p, i) { return (i ? 'L' : 'M') + p.x + ',' + p.y; }).join(' ');
        }
        if (geo.kind === 'cubic') {
            return 'M' + geo.x1 + ',' + geo.y1 + ' C' + geo.c1x + ',' + geo.c1y + ' ' + geo.c2x + ',' + geo.c2y + ' ' + geo.x2 + ',' + geo.y2;
        }
        // spec 20261211-1925-canvas-line-bend-points: 手動の曲線（曲がり点をなめらかに通る 3 次ベジェの並び — kind 'spline'）
        if (geo.kind === 'spline' && geo.segs && geo.segs.length) {
            return 'M' + geo.x1 + ',' + geo.y1 + geo.segs.map(function (s) {
                return ' C' + s.c1x + ',' + s.c1y + ' ' + s.c2x + ',' + s.c2y + ' ' + s.x2 + ',' + s.y2;
            }).join('');
        }
        return geo.curved
            ? 'M' + geo.x1 + ',' + geo.y1 + ' Q' + geo.cx + ',' + geo.cy + ' ' + geo.x2 + ',' + geo.y2
            : 'M' + geo.x1 + ',' + geo.y1 + ' L' + geo.x2 + ',' + geo.y2;
    }

    /** 線のラベルの基準線を線の真ん中から上げる量（world px — ラベルは線のすぐ上・真ん中寄せ） */
    var EDGE_LABEL_LIFT = 6;

    /** 線のラベルを描く点（真ん中寄せの文字の基準線の真ん中 — 線の真ん中 mx, my の EDGE_LABEL_LIFT 上。束・曲線・折れ線は線の上の真ん中） */
    function edgeLabelPoint(geo) {
        return geo ? { x: geo.mx, y: geo.my - EDGE_LABEL_LIFT } : null;
    }

    /** 線の太さ（world px — canvas.css の .canvas-edge[data-width] の stroke-width と同じ値） */
    var EDGE_STROKE_PX = { thin: 1, normal: 2, thick: 4 };
    /** 破線・点線の間隔（canvas.css の .canvas-edge[data-style][data-width] の stroke-dasharray と同じ値 — 点線は長さ 0 の線 + 丸い端） */
    var EDGE_DASH = { dashed: { thin: '6 4', normal: '8 6', thick: '14 9' }, dotted: { thin: '0 4', normal: '0 6', thick: '0 10' } };

    /** 線の種類 style・太さ width の stroke-dasharray（実線は ''） */
    function edgeDashArray(style, width) {
        var d = hasOwn(EDGE_DASH, style) ? EDGE_DASH[style] : null;
        if (!d) { return ''; }
        return hasOwn(d, width) ? d[width] : d.normal;
    }

    /** 0〜255 を 2 桁の 16 進に */
    function hex2(n) {
        var v = Math.max(0, Math.min(255, Math.round(n)));
        return (v < 16 ? '0' : '') + v.toString(16);
    }

    /** #rgb / #rrggbb の成分 { r, g, b }（0〜255。形が違えば null） */
    function hexRgb(hex) {
        var m = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(String(hex || ''));
        if (!m) { return null; }
        var h = m[1].length === 3 ? m[1].replace(/(.)/g, '$1$1') : m[1];
        return { r: parseInt(h.slice(0, 2), 16), g: parseInt(h.slice(2, 4), 16), b: parseInt(h.slice(4, 6), 16) };
    }

    /**
     * 色の欄の値（色名 — palette の name / #rgb / #rrggbb）を描く hex にする。それ以外（パレットに無い名前・CSS の式など）は null（描く値に入れない —
     * 呼ぶ側は既定の色で描く）。palette = [{ name, hex }]（画面の NOTES_COLOR_PALETTE — 20 色）
     */
    function paletteHex(color, palette) {
        if (!color) { return null; }
        var c = String(color);
        if (/^#[0-9a-f]{3}([0-9a-f]{3})?$/i.test(c)) { return c; }
        var p = Array.isArray(palette) ? palette : [];
        for (var i = 0; i < p.length; i++) { if (p[i] && p[i].name === c) { return p[i].hex; } }
        return null;
    }

    /** 色（hex）を地の色（{ r, g, b }）と pct % で混ぜた不透明な色（#rrggbb — CSS の color-mix(in srgb, 色 pct%, 地) と同じ式）。形が違えば null */
    function mixHex(hex, bg, pct) {
        var c = hexRgb(hex);
        if (!c || !bg) { return null; }
        var a = pct / 100;
        var mix = function (x, y) { return Math.round(x * a + y * (1 - a)); };
        return '#' + hex2(mix(c.r, bg.r)) + hex2(mix(c.g, bg.g)) + hex2(mix(c.b, bg.b));
    }

    /**
     * spec 20261212-1730-canvas-zorder-step-frame-fill D1（20261211-1911 D3 の改め）: フレームの中の「薄くした色」= 色を地の色と 12% で混ぜた
     * 不透明な色（重なったフレームは手前のフレームの色だけが見え、混ざらない。白とは混ぜない — 暗いテーマでも地の色と混ぜる）
     */
    var FRAME_TINT_PERCENT = 12;
    /**
     * spec 20261212-1730 の 2026-12-13 の改め（D1）: 色を選んでいない（既定の）フレームの中も不透明 — 今までの既定の薄い灰色（#7f7f7f の 4% —
     * 地の色の上に重ねたのと同じ見た目）を地の色と混ぜた色。画面は canvas.css の .canvas-item--frame（同じ値の color-mix）
     */
    var FRAME_DEFAULT_TINT = '#7f7f7f';
    var FRAME_DEFAULT_TINT_PERCENT = 4;

    /** フレームの中の色: 色（hex）を地の色（{ r, g, b }）と pct %（省略 = FRAME_TINT_PERCENT）で混ぜた不透明な色（#rrggbb）。形が違えば null */
    function frameFillMix(hex, bg, pct) {
        return mixHex(hex, bg, typeof pct === 'number' ? pct : FRAME_TINT_PERCENT);
    }

    /** 既定のフレーム（中の色を選んでいない）の中の色 = 既定の薄い灰色を地の色（{ r, g, b }）と混ぜた不透明な色（#rrggbb） */
    function frameDefaultFillMix(bg) {
        return mixHex(FRAME_DEFAULT_TINT, bg, FRAME_DEFAULT_TINT_PERCENT);
    }

    /**
     * spec 20261211-1911-canvas-frame-style-icon-frame D1: フレームの線・中の描く色（v = frameStyle の stroke / fill）。'none' は 'none'（線なし /
     * 透明）、hex にできれば hex。色名の形でもこのパレットに無い名前（新しい版の色名）は、その欄が無いのと同じにまとめての color の色（frameStyle の
     * 決まり — 知らない値は color へ）、それもパレットに無ければ null（= 既定の色）。palette = paletteHex と同じ
     */
    function frameColorHex(v, it, palette) {
        if (v === 'none') { return 'none'; }
        return paletteHex(v, palette) || (it ? paletteHex(frameColorValue(it.color, false), palette) : null);
    }

    // ── アイコンのいちばん多い色（spec 20261211-1911-canvas-frame-style-icon-frame D4 — アイコンフレームの色）──
    //   正典: 画面の「フレームにする」（canvas-render.js の imageDominantColor — 画像を描いて画素を読む所だけが画面に残る）と、MCP の fractal_diagram の
    //   グループのアイコンフレーム（ユーザー依頼 2026-12-16）が同じ決まりを使う（ADR-0022 — canvas-render.js から切り出した。写さない）。
    //   画素: 白・透明・灰色に近い色（黒も）を除き、近い色をまとめた（成分ごとに 16 段）中でいちばん画素の多いまとまりの平均の色。白に近い淡い色
    //   （DOMINANT_PALE_LUMINANCE — 白の地で線・中の 12% が見えない）は、ほかの色の画素が十分あればそちらのまとまりを選ぶ（淡い色しか無いときだけ
    //   淡い色）。色の画素が少なすぎる（白黒・灰色だけのアイコン）なら null（= 既定の色）。画素を読めない SVG（画面で読み込めない・canvas が汚れた・
    //   MCP — 画像を描かない）は中の fill / stroke / stop-color の色を数える（書かれた回数 — 面積は分からない。淡い色は同じく後回し）

    /** 数える画像の大きさ（長い辺の画素 — 小さなアイコンは元の大きさのまま。画面が描く canvas の大きさ） */
    var DOMINANT_SAMPLE_PX = 64;
    /** これより透明な画素は数えない（縁のなめらかにした所 — 色が背景の透明と混ざる） */
    var DOMINANT_MIN_ALPHA = 200;
    /** いちばん大きい成分といちばん小さい成分の差がこれより小さい = 灰色に近い（白・黒も） */
    var DOMINANT_MIN_CHROMA = 40;
    /** どの成分もこれ以上 = 白に近い */
    var DOMINANT_WHITE_MIN = 225;
    /** 色の画素が不透明な画素のこの割合より少なければ「色が取れない」（灰色のアイコンの小さな色の点・縁の端数） */
    var DOMINANT_MIN_SHARE = 0.02;
    /**
     * 相対輝度（WCAG — 0〜1）がこれより大きい色 = 白に近い淡い色（白の地とのコントラストが 1.6 : 1 に届かない — 明るいテーマで線も中の 12% も
     * ほとんど見えない。例 Azure の #c8e6fb・#50e6ff。AWS のアイコン 1842 件の色はどれも 0.3 以下で変わらない — 2026-12-11 に数えた）。ほかの色の
     * 画素が DOMINANT_MIN_SHARE あればそちらを選ぶ
     */
    var DOMINANT_PALE_LUMINANCE = 0.6;

    /** 白・灰色（黒も）に近くない色か（0〜255 の成分） */
    function isColorfulRgb(r, g, b) {
        var mx = Math.max(r, g, b), mn = Math.min(r, g, b);
        return mx - mn >= DOMINANT_MIN_CHROMA && mn < DOMINANT_WHITE_MIN;
    }

    /** 白に近い淡い色か（0〜255 の成分 — 相対輝度が DOMINANT_PALE_LUMINANCE より大きい） */
    function isPaleRgb(r, g, b) {
        var lin = function (v) { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
        return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b) > DOMINANT_PALE_LUMINANCE;
    }

    /**
     * 画素（RGBA の並び — getImageData の data）でいちばん多い色 '#rrggbb'（白・透明・灰色に近い色を除く。淡い色はほかの色の画素が十分あれば
     * 後回し — まとまりの淡さはまとまりの真ん中の色で決める）。取れなければ null
     */
    function dominantColorOfPixels(data) {
        var buckets = Object.create(null), opaque = 0, colorful = 0, strong = 0, best = null, bestStrong = null;
        for (var i = 0; i + 3 < data.length; i += 4) {
            if (data[i + 3] < DOMINANT_MIN_ALPHA) { continue; }
            opaque++;
            var r = data[i], g = data[i + 1], b = data[i + 2];
            if (!isColorfulRgb(r, g, b)) { continue; }
            colorful++;
            var k = ((r >> 4) << 8) | ((g >> 4) << 4) | (b >> 4);
            var c = buckets[k] || (buckets[k] = { n: 0, r: 0, g: 0, b: 0, pale: isPaleRgb(((r >> 4) << 4) + 8, ((g >> 4) << 4) + 8, ((b >> 4) << 4) + 8) });
            c.n++; c.r += r; c.g += g; c.b += b;
            if (!best || c.n > best.n) { best = c; }
            if (!c.pale) {
                strong++;
                if (!bestStrong || c.n > bestStrong.n) { bestStrong = c; }
            }
        }
        var min = Math.max(1, opaque * DOMINANT_MIN_SHARE);
        if (!best || colorful < min) { return null; }
        var pick = bestStrong && strong >= min ? bestStrong : best;
        return '#' + hex2(pick.r / pick.n) + hex2(pick.g / pick.n) + hex2(pick.b / pick.n);
    }

    /** 色の成分の数（SVG・CSS の書き方 — 符号・小数・指数） */
    var SVG_COLOR_NUM = '[-+]?(?:\\d+(?:\\.\\d*)?|\\.\\d+)(?:e[-+]?\\d+)?%?';
    var SVG_RGB_RE = new RegExp('^rgba?\\(\\s*(' + SVG_COLOR_NUM + ')\\s*(?:,\\s*|\\s+)(' + SVG_COLOR_NUM + ')\\s*(?:,\\s*|\\s+)(' + SVG_COLOR_NUM +
        ')\\s*(?:[,/]\\s*(' + SVG_COLOR_NUM + ')\\s*)?\\)$', 'i');

    /**
     * SVG の中の色の書き方（#rgb・#rrggbb・rgb() / rgba() — 成分は数か %、, か空白で区切り、透明度は , か / の後の数か %）→ { hex: '#rrggbb', a: 0〜1 }。
     * 読めない・透明（a が 0.001 以下）は null。画面の書き出しの色の読み方（canvas-render の parseCssColor）と同じ値（成分は 0〜255 に丸める —
     * DOM に頼らない: MCP でも同じ）
     */
    function parseSvgColor(v) {
        var s = String(v || '').trim(), r, g, b, a = 1, m;
        var rgb = hexRgb(s);
        if (rgb) { r = rgb.r; g = rgb.g; b = rgb.b; }
        else if ((m = SVG_RGB_RE.exec(s))) {
            var ch = function (t) { var n = parseFloat(t); return /%$/.test(t) ? n * 2.55 : n; };
            r = ch(m[1]); g = ch(m[2]); b = ch(m[3]);
            if (m[4] !== undefined) { a = /%$/.test(m[4]) ? parseFloat(m[4]) / 100 : parseFloat(m[4]); }
        } else { return null; }
        if (![r, g, b, a].every(isFinite) || !(a > 0.001)) { return null; }
        return { hex: '#' + hex2(r) + hex2(g) + hex2(b), a: Math.round(Math.min(1, a) * 1000) / 1000 };
    }

    /**
     * SVG の文字の中の色（fill / stroke / stop-color の #hex・rgb()）でいちばん多く書かれている色 '#rrggbb'（白・透明・灰色に近い色を除く。淡い色は
     * ほかの色があれば後回し）。無ければ null
     */
    function svgDominantColor(text) {
        var counts = Object.create(null), best = null, bestStrong = null, m;
        var re = /(?:fill|stroke|stop-color)\s*[:=]\s*["']?\s*(#[0-9a-f]{6}\b|#[0-9a-f]{3}\b|rgba?\([^)]*\))/gi;
        var s = String(text || '');
        while ((m = re.exec(s)) !== null) {
            var c = parseSvgColor(m[1]);
            if (!c || c.a < 0.5) { continue; }
            var r = parseInt(c.hex.slice(1, 3), 16), g = parseInt(c.hex.slice(3, 5), 16), b = parseInt(c.hex.slice(5, 7), 16);
            if (!isColorfulRgb(r, g, b)) { continue; }
            counts[c.hex] = (counts[c.hex] || 0) + 1;
            if (!best || counts[c.hex] > counts[best]) { best = c.hex; }
            if (!isPaleRgb(r, g, b) && (!bestStrong || counts[c.hex] > counts[bestStrong])) { bestStrong = c.hex; }
        }
        return bestStrong || best;
    }

    /** 拡張子 → ファイルのカードのアイコンの種類（無い・知らない拡張子は 'file'） */
    var FILE_KIND_BY_EXT = {
        pdf: 'pdf',
        doc: 'doc', docx: 'doc', odt: 'doc', rtf: 'doc', pages: 'doc',
        xls: 'sheet', xlsx: 'sheet', xlsm: 'sheet', csv: 'sheet', tsv: 'sheet', ods: 'sheet', numbers: 'sheet',
        ppt: 'slides', pptx: 'slides', odp: 'slides', key: 'slides',
        zip: 'archive', gz: 'archive', tgz: 'archive', tar: 'archive', '7z': 'archive', rar: 'archive', bz2: 'archive', xz: 'archive',
        mp3: 'audio', wav: 'audio', m4a: 'audio', aac: 'audio', flac: 'audio', ogg: 'audio',
        mp4: 'video', mov: 'video', m4v: 'video', avi: 'video', mkv: 'video', webm: 'video',
        png: 'image', jpg: 'image', jpeg: 'image', gif: 'image', webp: 'image', svg: 'image', bmp: 'image', heic: 'image', tif: 'image', tiff: 'image', avif: 'image',
        txt: 'text', md: 'text', markdown: 'text', log: 'text',
        json: 'code', js: 'code', ts: 'code', html: 'code', htm: 'code', css: 'code', xml: 'code', yml: 'code', yaml: 'code', py: 'code', sh: 'code', sql: 'code'
    };

    /** アイコン（Lucide の outline と同じ描き方: 24 の枠・線 2・丸い端 — webview の canvas.js の ICONS と同じ形）。[tag, attrs] の並び */
    var FILE_PAGE = [['path', { d: 'M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z' }], ['path', { d: 'M14 2v4a2 2 0 0 0 2 2h4' }]];
    var FILE_LINES = [['path', { d: 'M10 9H8' }], ['path', { d: 'M16 13H8' }], ['path', { d: 'M16 17H8' }]];
    var FILE_ICONS = {
        file: FILE_PAGE,
        pdf: FILE_PAGE.concat(FILE_LINES),
        doc: FILE_PAGE.concat(FILE_LINES),
        text: FILE_PAGE.concat(FILE_LINES),
        sheet: FILE_PAGE.concat([['path', { d: 'M8 13h2' }], ['path', { d: 'M14 13h2' }], ['path', { d: 'M8 17h2' }], ['path', { d: 'M14 17h2' }]]),
        slides: [['path', { d: 'M2 3h20' }], ['path', { d: 'M21 3v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V3' }], ['path', { d: 'm7 21 5-5 5 5' }]],
        archive: FILE_PAGE.concat([['path', { d: 'M10 7h1' }], ['path', { d: 'M10 10h1' }], ['path', { d: 'M10 13h1' }], ['rect', { x: '9', y: '16', width: '3', height: '3', rx: '1' }]]),
        audio: [['path', { d: 'M9 18V5l12-2v13' }], ['circle', { cx: '6', cy: '18', r: '3' }], ['circle', { cx: '18', cy: '16', r: '3' }]],
        video: [['path', { d: 'm16 13 5.223 3.482a.5.5 0 0 0 .777-.416V7.87a.5.5 0 0 0-.752-.432L16 10.5' }], ['rect', { x: '2', y: '6', width: '14', height: '12', rx: '2' }]],
        image: [['rect', { x: '3', y: '3', width: '18', height: '18', rx: '2' }], ['circle', { cx: '9', cy: '9', r: '2' }], ['path', { d: 'm21 15-3.086-3.086a2 2 0 0 0-2.828 0L6 21' }]],
        code: FILE_PAGE.concat([['path', { d: 'm10 13-2 2 2 2' }], ['path', { d: 'm14 17 2-2-2-2' }]])
    };

    /** ファイル名の拡張子（小文字・点なし。無ければ ''。先頭の点だけの名前 .env は拡張子なし） */
    function fileExtOf(name) {
        var base = srcBaseName(name);
        var dot = base.lastIndexOf('.');
        return dot > 0 && dot < base.length - 1 ? base.slice(dot + 1).toLowerCase() : '';
    }

    /** ファイル名 → アイコンの種類（FILE_ICONS のキー） */
    function fileKindOf(name) {
        var ext = fileExtOf(name);
        return hasOwn(FILE_KIND_BY_EXT, ext) ? FILE_KIND_BY_EXT[ext] : 'file';
    }

    /** アイコンの種類 kind の形（写し — [tag, attrs] の並び。知らない種類は 'file'） */
    function fileIcon(kind) {
        return (hasOwn(FILE_ICONS, kind) ? FILE_ICONS[kind] : FILE_ICONS.file).map(function (p) { return [p[0], clone(p[1])]; });
    }

    /** バイト数を人の読む大きさに（1024 区切り。1 KB からは小数 1 桁）。数でなければ '' */
    function formatFileSize(bytes) {
        var n = typeof bytes === 'number' ? bytes : NaN;
        if (!isFinite(n) || n < 0) { return ''; }
        if (n < 1024) { return Math.floor(n) + ' B'; }
        var units = ['KB', 'MB', 'GB', 'TB'], v = n / 1024, i = 0;
        while (v >= 1024 && i < units.length - 1) { v /= 1024; i++; }
        return v.toFixed(1) + ' ' + units[i];
    }

    /** リンクカードの種類の名前（msgs = webview の i18n の表 — 無いキーは英語） */
    function linkKindLabel(kind, msgs) {
        msgs = msgs || {};
        if (kind === 'md') { return msgs.canvasLinkKindMd || 'Markdown'; }
        if (kind === 'out') { return msgs.canvasLinkKindOut || 'Outliner'; }
        if (kind === 'node') { return msgs.canvasLinkKindNode || 'Node'; }
        if (kind === 'page') { return msgs.canvasLinkKindPage || 'Page'; }
        if (kind === 'file') { return msgs.canvasLinkKindFile || 'File'; }
        if (kind === 'canvas') { return msgs.canvasLinkKindCanvas || 'Canvas'; }
        return msgs.canvasLinkKindLink || 'Link';
    }

    /** リンクカードの種類（fractal:// の形から — 題を引けないとき。解けなければ ''） */
    function linkKindOfUrl(url) {
        var u = str(url);
        if (!/^fractal:\/\/note\//.test(u)) { return ''; }
        if (/\/page\/[^/?]+$/.test(u)) { return 'page'; }
        var m = /^fractal:\/\/note\/[^/]+\/(md|file|canvas)\/[^/?]+$/.exec(u);
        if (m) { return m[1]; }
        if (/^fractal:\/\/note\/[^/]+\/[^/]+\/[^/?]+$/.test(u)) { return 'node'; }
        return /^fractal:\/\/note\/[^/]+\/[^/?]+$/.test(u) ? 'out' : '';
    }

    /** XML の文字にできないもの（制御文字・対になっていないサロゲート・U+FFFE / U+FFFF）を落とす */
    function xmlSafe(v) {
        var s = String(v === undefined || v === null ? '' : v);
        if (!/[\x00-\x08\x0B\x0C\x0E-\x1F\uD800-\uDFFF\uFFFE\uFFFF]/.test(s)) { return s; }
        var out = '';
        for (var i = 0; i < s.length; i++) {
            var c = s.charCodeAt(i);
            if (c >= 0xD800 && c <= 0xDBFF) {
                var d = s.charCodeAt(i + 1);
                if (d >= 0xDC00 && d <= 0xDFFF) { out += s.charAt(i) + s.charAt(i + 1); i++; }
                continue;
            }
            if (c >= 0xDC00 && c <= 0xDFFF) { continue; }
            if ((c < 0x20 && c !== 0x09 && c !== 0x0A && c !== 0x0D) || c === 0xFFFE || c === 0xFFFF) { continue; }
            out += s.charAt(i);
        }
        return out;
    }

    /** SVG（XML）の文字の中身に入れる形（XML にできない文字を落として & < > をエスケープ） */
    function escXmlText(v) { return xmlSafe(v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'); }
    /** SVG（XML）の属性の値に入れる形（" もエスケープ・タブと改行は空白に） */
    function escXmlAttr(v) { return escXmlText(v).replace(/"/g, '&quot;').replace(/[\t\n\r]/g, ' '); }

    /** 数を SVG に書く形（小数 2 桁・-0 は 0・数でなければ 0） */
    function svgNum(n) {
        var v = Math.round(Number(n) * 100) / 100;
        return isFinite(v) && v !== 0 ? String(v) : '0';
    }

    /**
     * 埋め込む画像の href の形（全体 — base64 の画像の data URL だけ。属性のまま href="…" に入れる — 引用符・< を通さない）。中身から来る値・host の
     * 返事は描く前にこれで確かめる（保存した SVG はブラウザで開くと script が動く文書）
     */
    var SAFE_IMAGE_HREF = /^data:image\/[a-z0-9.+-]+;base64,[A-Za-z0-9+\/]*={0,2}$/i;
    function isSafeImageHref(v) { return typeof v === 'string' && SAFE_IMAGE_HREF.test(v); }

    var _graphemeSegmenter = null;

    /** 文字を書記素（絵文字・結合文字を割らない）ごとに: [{ i, j, s }]（Intl.Segmenter が無ければコードポイントごと） */
    function graphemeSpans(text) {
        var out = [];
        var t = str(text);
        if (_graphemeSegmenter === null) {
            try { _graphemeSegmenter = typeof Intl !== 'undefined' && typeof Intl.Segmenter === 'function' ? new Intl.Segmenter(undefined, { granularity: 'grapheme' }) : false; } catch (e) { _graphemeSegmenter = false; }
        }
        if (_graphemeSegmenter) {
            var it = _graphemeSegmenter.segment(t)[Symbol.iterator]();
            for (var r = it.next(); !r.done; r = it.next()) { out.push({ i: r.value.index, j: r.value.index + r.value.segment.length, s: r.value.segment }); }
            return out;
        }
        for (var i = 0; i < t.length; i++) {
            var c = t.charCodeAt(i), n = c >= 0xD800 && c <= 0xDBFF && i + 1 < t.length ? 2 : 1;
            out.push({ i: i, j: i + n, s: t.substr(i, n) });
            i += n - 1;
        }
        return out;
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
        // spec 20261211-1911-canvas-frame-style-icon-frame: フレームの見た目（読む・書く — D1 / D2）・アイコンからフレームを作る（D4）
        FRAME_FROM_ICON_SIZE: { w: FRAME_FROM_ICON_SIZE.w, h: FRAME_FROM_ICON_SIZE.h },
        frameStyle: frameStyle,
        frameColorValue: frameColorValue,
        setFrameStyle: setFrameStyle,
        iconToFrame: iconToFrame,
        DEFAULTS: DEFAULTS,
        UPGRADERS: UPGRADERS,
        createCanvas: createCanvas,
        // spec 20261208-1235-canvas-as-attachment（2026-12-13 の改め）: 持ち物の印（md・ノードのキャンバス — ツリーへ自動で足さない）
        isAttachmentCanvas: isAttachmentCanvas,
        setAttachment: setAttachment,
        setAttachmentText: setAttachmentText,
        sameExceptAttachment: sameExceptAttachment,
        matchAttachmentText: matchAttachmentText,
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
        // 重なり順の操作（最前面へ・最背面へ・1 つ前へ・1 つ後ろへ と押せるか）はフレームを動かさない（spec 20261212-1730-canvas-zorder-step-frame-fill
        // 2026-12-13 の改め 2）。置いたフレームをレイヤーの一番奥へ並べるのは placeAtBack
        bringToFront: bringToFront,
        sendToBack: sendToBack,
        placeAtBack: placeAtBack,
        isFrontmost: isFrontmost,
        isBackmost: isBackmost,
        // spec 20261212-1730-canvas-zorder-step-frame-fill D3: 1 つ前へ / 1 つ後ろへ（重なっている item だけを数える・同じレイヤーのフレームでない item の中）
        bringForward: bringForward,
        sendBackward: sendBackward,
        canBringForward: canBringForward,
        canSendBackward: canSendBackward,
        // D5（2026-12-12 レビュー・2026-12-13 の改め 2）: 描く重なり（同じレイヤーではフレームがいつも下・フレームどうしは面積の大きい方が下 — 入れ子は
        // 外が下・一部だけ重なるフレームは小さい方が上。中身の並びは変えない）と、最前面へ / 最背面へで見た目が変わるか
        paintGroups: paintGroups,
        paintOrderedItems: paintOrderedItems,
        canBringToFront: canBringToFront,
        canSendToBack: canSendToBack,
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
        // spec 20261215-1541-mcp-canvas-write D1: 画面の 1 歩（canvas.js の change・movingIds・pickableIds・activeLayerIndex の中身 — MCP の
        // fractal_canvas も同じ関数を通す）
        isPickable: isPickable,
        pickableIds: pickableIds,
        activeLayerIndex: activeLayerIndex,
        adoptNewIntoLayer: adoptNewIntoLayer,
        applyChange: applyChange,
        movingItemIds: movingItemIds,
        movingEdgeIds: movingEdgeIds,
        // spec 20261215-1541-mcp-canvas-write D1（2026-12-15 の 2 回目）: 画面の操作の手順の doc を変える部分（canvas.js の placeNewItem・moveByKey・
        // 動かすドラッグ・大きさを変えるドラッグ・deleteSelection・copySelection・runZOrder・moveSelectionToLayer・finishIconFrames・レイヤーの一覧・
        // 画像の大きさ — MCP の fractal_canvas も同じ関数を呼ぶ）
        ACTIVATION_SNAP_PX: ACTIVATION_SNAP_PX,
        PASTE_OFFSET: PASTE_OFFSET,
        IMAGE_MAX_SIDE: IMAGE_MAX_SIDE,
        IMAGE_MIN_SIDE: IMAGE_MIN_SIDE,
        LAYER_NAME_TEMPLATE: LAYER_NAME_TEMPLATE,
        Z_ORDER_OPS: Z_ORDER_OPS.slice(),
        imageItemSize: imageItemSize,
        // spec 20261215-2337-canvas-diagram D10: 置くアイコンの大きさ（画面のアイコンの一覧・MCP の place-icon の共通）
        ICON_ITEM_SIZE: ICON_ITEM_SIZE,
        iconItemSize: iconItemSize,
        // アイコンの探し方（画面のアイコンの一覧・MCP の fractal_diagram の共通 — canvas.js から切り出した）
        searchFold: searchFold,
        iconSearchExtras: iconSearchExtras,
        iconSearchText: iconSearchText,
        iconSearchTerms: iconSearchTerms,
        iconMatches: iconMatches,
        iconExactMatch: iconExactMatch,
        snapActivation: snapActivation,
        placeItem: placeItem,
        attachedItemId: attachedItemId,
        unpickableEdgesOn: unpickableEdgesOn,
        removeSelection: removeSelection,
        copyFragment: copyFragment,
        beginMove: beginMove,
        moveBy: moveBy,
        moveSelection: moveSelection,
        beginDragMove: beginDragMove,
        dragMoveTo: dragMoveTo,
        beginResize: beginResize,
        resizeTo: resizeTo,
        RESIZE_MIN_SIDE: RESIZE_MIN_SIDE,
        resizeMinSize: resizeMinSize,
        dragResizeBox: dragResizeBox,
        fitResizeBox: fitResizeBox,
        roundPoint: roundPoint,
        zOrderTargetIds: zOrderTargetIds,
        zOrderChanges: zOrderChanges,
        applyZOrder: applyZOrder,
        moveSelectionToLayer: moveSelectionToLayer,
        iconsToFrames: iconsToFrames,
        // 揃える・等間隔（2026-12-15 — 浮くパネル・MCP の align / distribute）
        ALIGN_EDGES: ALIGN_EDGES.slice(),
        DISTRIBUTE_AXES: DISTRIBUTE_AXES.slice(),
        ALIGN_MIN_UNITS: ALIGN_MIN_UNITS,
        DISTRIBUTE_MIN_UNITS: DISTRIBUTE_MIN_UNITS,
        arrangeUnits: arrangeUnits,
        alignItems: alignItems,
        distributeItems: distributeItems,
        defaultLayerName: defaultLayerName,
        layerDisplayName: layerDisplayName,
        nextLayerName: nextLayerName,
        chooseActiveLayer: chooseActiveLayer,
        layerListChange: layerListChange,
        addLayerOnList: addLayerOnList,
        releaseChosenLayer: releaseChosenLayer,
        setLayerVisibleOnList: setLayerVisibleOnList,
        setLayerLockedOnList: setLayerLockedOnList,
        renameLayerOnList: renameLayerOnList,
        moveLayerOnList: moveLayerOnList,
        removeLayerOnList: removeLayerOnList,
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
        // spec 20261211-1333-canvas-line-to-line: 線に付く端（fromOn / toOn）・操作の前後で決め直す（D3 / D4）・形の上の点
        isOnEnd: isOnEnd,
        captureLineEnds: captureLineEnds,
        settleLineEnds: settleLineEnds,
        lineDependents: lineDependents,
        lineEndTargets: lineEndTargets,
        edgeShapeLength: edgeShapeLength,
        edgeShapePointAt: edgeShapePointAt,
        edgeShapeNearest: edgeShapeNearest,
        edgeShapeRayHits: edgeShapeRayHits,
        // spec 20261211-1925-canvas-line-bend-points: 曲がり点（手動の線）— 形の決め方・点・丸・直角の線の区間の平行な移動
        MAX_BEND_POINTS: MAX_BEND_POINTS,
        isManualEdge: isManualEdge,
        setEdgeManual: setEdgeManual,
        setEdgesManual: setEdgesManual,
        setEdgePoints: setEdgePoints,
        edgeBendHandles: edgeBendHandles,
        elbowSegmentPoints: elbowSegmentPoints,
        edgeBendEnds: edgeBendEnds,
        bendPointsFollowed: bendPointsFollowed,
        edgeEndNeighbor: edgeEndNeighbor,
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
        rewriteFileSrcs: rewriteFileSrcs,
        // spec 20261215-2337-canvas-diagram D2: 描く形と色（画面の canvas-render・md の中の絵・AI 用の絵 canvas-svg-render が同じ計算を使う — DOM に頼らない）
        shapeGeometry: shapeGeometry,
        HEAD_MARKER_KINDS: HEAD_MARKER_KINDS.slice(),
        HEAD_HOLLOW_STROKE: HEAD_HOLLOW_STROKE,
        headMarker: headMarker,
        headMarkerId: headMarkerId,
        edgePathD: edgePathD,
        EDGE_LABEL_LIFT: EDGE_LABEL_LIFT,
        edgeLabelPoint: edgeLabelPoint,
        EDGE_STROKE_PX: { thin: EDGE_STROKE_PX.thin, normal: EDGE_STROKE_PX.normal, thick: EDGE_STROKE_PX.thick },
        edgeDashArray: edgeDashArray,
        hex2: hex2,
        hexRgb: hexRgb,
        paletteHex: paletteHex,
        mixHex: mixHex,
        FRAME_TINT_PERCENT: FRAME_TINT_PERCENT,
        FRAME_DEFAULT_TINT: FRAME_DEFAULT_TINT,
        FRAME_DEFAULT_TINT_PERCENT: FRAME_DEFAULT_TINT_PERCENT,
        frameFillMix: frameFillMix,
        frameDefaultFillMix: frameDefaultFillMix,
        frameColorHex: frameColorHex,
        // spec 20261211-1911-canvas-frame-style-icon-frame D4: アイコンのいちばん多い色（画面の「フレームにする」と MCP のグループのアイコンフレーム）
        DOMINANT_SAMPLE_PX: DOMINANT_SAMPLE_PX,
        dominantColorOfPixels: dominantColorOfPixels,
        svgDominantColor: svgDominantColor,
        srcBaseName: srcBaseName,
        fileExtOf: fileExtOf,
        fileKindOf: fileKindOf,
        fileIcon: fileIcon,
        formatFileSize: formatFileSize,
        linkKindLabel: linkKindLabel,
        linkKindOfUrl: linkKindOfUrl,
        xmlSafe: xmlSafe,
        escXmlText: escXmlText,
        escXmlAttr: escXmlAttr,
        svgNum: svgNum,
        isSafeImageHref: isSafeImageHref,
        graphemeSpans: graphemeSpans
    };

    // CommonJS + global 両対応（webview では window.CanvasModel として使用）
    if (typeof module !== 'undefined' && module.exports) {
        module.exports = _api;
    }
    if (typeof window !== 'undefined') {
        window.CanvasModel = _api;
    }
})();
